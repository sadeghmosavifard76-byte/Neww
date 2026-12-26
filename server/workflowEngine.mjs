/**
 * موتور گردش‌کار ۹‌مرحله‌ای سفارش‌ها («بسته‌بندی و ارسال» هوشمند)
 * -------------------------------------------------------------------------
 * - بدون وابستگی خارجی (Zero dependencies)
 * - کنترل کامل مراحل، مالکیت فروشنده، قفل خوش‌بینانه wfVersion،
 *   تاریخچه‌ی تغییرناپذیر (append-only)، زمان‌بندی SLA و اعلان عمومی فقط‌محصول
 * - سازگار با سفارش‌های قدیمی (بدون تغییر مخرب داده)
 */

import crypto from 'node:crypto';

export const WORKFLOW_STAGES = Object.freeze({
  on_hold_deposit: Object.freeze({
    key: 'on_hold_deposit',
    label: 'کنارگذاشته / منتظر تسویه',
    tab: 'review',
    tone: 'gold',
    order: 0,
  }),
  awaiting_warehouse: Object.freeze({
    key: 'awaiting_warehouse',
    label: 'منتظر بررسی انبار',
    tab: 'review',
    tone: 'warn',
    order: 1,
  }),
  awaiting_accounting_review: Object.freeze({
    key: 'awaiting_accounting_review',
    label: 'در انتظار تأیید مالی',
    tab: 'review',
    tone: 'gold',
    order: 2,
  }),
  ready_to_pack: Object.freeze({
    key: 'ready_to_pack',
    label: 'صف بسته‌بندی و ارسال',
    tab: 'pack',
    tone: 'info',
    order: 3,
  }),
  with_seller: Object.freeze({
    key: 'with_seller',
    label: 'نزد فروشنده',
    tab: 'reply',
    tone: 'bad',
    order: 4,
  }),
  awaiting_seller_reply: Object.freeze({
    key: 'awaiting_seller_reply',
    label: 'منتظر پاسخ فروشنده',
    tab: 'reply',
    tone: 'warn',
    order: 5,
  }),
  pending_accounting_approval: Object.freeze({
    key: 'pending_accounting_approval',
    label: 'منتظر تأیید حسابدار (تغییر/لغو)',
    tab: 'review',
    tone: 'gold',
    order: 6,
  }),
  awaiting_warehouse_recheck: Object.freeze({
    key: 'awaiting_warehouse_recheck',
    label: 'منتظر بررسی مجدد انبار',
    tab: 'review',
    tone: 'info',
    order: 7,
  }),
  shipped_awaiting_close: Object.freeze({
    key: 'shipped_awaiting_close',
    label: 'ارسال‌شده / پیگیری پس از فروش',
    tab: 'shipped',
    tone: 'ok',
    order: 8,
  }),
  closed: Object.freeze({
    key: 'closed',
    label: 'بسته‌شده',
    tab: 'shipped',
    tone: 'muted',
    order: 9,
  }),
});

export const WORKFLOW_STAGE_KEYS = Object.freeze(Object.keys(WORKFLOW_STAGES));

/** کلیدهای ماتریس دسترسی مرحله‌ای قابل ویرایش توسط مدیر */
export const STAGE_ACCESS_KEYS = Object.freeze([
  'stage_0_create',
  'stage_1_warehouse',
  'stage_2_accounting',
  'stage_3_shipping',
  'stage_3_post_address',
  'stage_4_after_sales',
]);

export const WORKFLOW_REJECT_REASONS = Object.freeze([
  'خرابی یا زدگی کالا',
  'ناموجود در انبار',
  'نیاز به تعویض رنگ یا سایز',
  'عدم تطابق با سفارش',
  'تأخیر در تأمین کالا',
  'سایر موارد',
]);

export const DEFAULT_SLA_CONFIG = Object.freeze({
  awaiting_warehouse: 24,
  awaiting_accounting_review: 12,
  with_seller: 24,
  awaiting_seller_reply: 24,
  pending_accounting_approval: 12,
  awaiting_warehouse_recheck: 24,
  shipped_awaiting_close: 168,
});

export const DEFAULT_AUTOCLOSE_CONFIG = Object.freeze({
  enabled: true, // وقتی WORKFLOW_AUTOCLOSE=1 باشد این شرط فعال می‌شود؛ در غیر این صورت زمان‌بند اصلاً اجرا نمی‌شود
  scope: 'current_year', // 'current_year' | 'post_rollout' | 'all_years' | 'since_date'
  days: 7,
  sinceDate: '', // YYYY/MM/DD (شمسی) برای حالت since_date
  rolloutAt: 0,
});

export const DEFAULT_REMINDER_CONFIG = Object.freeze({
  appIntervalMinutes: 10,
  baleIntervalMinutes: 60,
  quietStartHour: 22,
  quietEndHour: 8,
});

const SELLER_CODE_MAP = Object.freeze({
  F: 'فرشته',
  B: 'بهار',
  K: 'بنفشه',
  FB: 'فرشته + بهار',
});

const UNASSIGNED_NAMES = new Set(['', 'نامشخص', 'unknown', '-', '—', 'null', 'undefined']);

const PACKER_HIDDEN_FINANCIAL_KEYS = Object.freeze([
  'deposit',
  'depositAmount',
  'paid',
  'paidAmount',
  'remaining',
  'balance',
  'netClaim',
  'net_claim',
  'discount',
  'discountAmount',
  'shippingCost',
  'postageCost',
  'postagePaidBySupplier',
  'paymentMethod',
  'paymentStatus',
  'payStatus',
  'payMethod',
  'platform',
  'platformName',
  'paymentPlatform',
  'snappPay',
  'accounting',
  'buyCost',
  'buy',
  'profit',
  'netProfit',
  'grossProfit',
  'marginBp',
  'costOverride',
  'costSource',
  'costFromDate',
  'returns',
  'installments',
  'platformFee',
  'platformReceivable',
]);

const PACKER_HIDDEN_INLINE_DOC_KEYS = Object.freeze([
  'receipt',
  'receiptUrl',
  'receiptImg',
  'receiptImage',
  'paymentReceipt',
  'snap',
  'snapUrl',
  'invoice',
  'invoiceUrl',
  'invoiceNumber',
]);

const PACKER_HIDDEN_HISTORY_FIELD_RE =
  /تلفن|شماره|موبایل|تلفن همراه|آدرس|کد\s*پستی|پستی|بیعانه|پرداخت|روش\s*پرداخت|پلتفرم|اسنپ|خالص\s*طلب|مانده|تخفیف|سود|خرید|هزینه\s*پست|پست/i;

const PHONE_PII_RE = /(?:\+?[9۹٩][8۸٨][\s\-]*|[0۰٠])[9۹٩][\d۰-۹٠-٩][\d۰-۹٠-٩\s\-]{8,12}/g;
const LANDLINE_PII_RE = /(?:\+?[9۹٩][8۸٨][\s\-]*|[0۰٠])[1-8۱-۸١-٨][\d۰-۹٠-٩][\s\-]?[\d۰-۹٠-٩]{7,8}/g;
const POSTAL_PII_RE = /(?:^|[^\d۰-۹٠-٩])([\d۰-۹٠-٩]{5}[\s\-]?[\d۰-۹٠-٩]{5})(?=[^\d۰-۹٠-٩]|$)/g;
const PLATFORM_PII_RE = /اسنپ[\s‌\-]*پی|snapp\s*pay|دیجی[\s‌\-]*پی|digi\s*pay|تارا|ازکی[\s‌\-]*وام/gi;

/** پالایش الگوهای شماره تماس، کد پستی و نام پلتفرم پرداخت از متن‌های آزاد برای بسته‌بند */
export function redactCustomerPiiForPacker(raw) {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw !== 'string') return raw;
  if (!raw.trim()) return raw;
  return raw
    .replace(PHONE_PII_RE, '***')
    .replace(LANDLINE_PII_RE, '***')
    .replace(POSTAL_PII_RE, (m, g1) => m.replace(g1, '***'))
    .replace(PLATFORM_PII_RE, '***');
}

export const PACKER_ALLOWED_ATTACHMENT_KINDS = new Set([
  'product_photo',
  'freight_receipt',
  'delivery_proof',
  'invoice',
]);

export const PACKER_VIEW_ATTACHMENT_KINDS = new Set([
  'product_photo',
  'freight_receipt',
  'delivery_proof',
  'invoice',
]);

export const ALL_ATTACHMENT_KINDS = Object.freeze([
  'product_photo',
  'payment_receipt',
  'invoice',
  'freight_receipt',
  'delivery_proof',
]);

function normText(v) {
  return String(v || '')
    .replace(/\u064a/g, '\u06cc')
    .replace(/\u0643/g, '\u06a9')
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[\u200c\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

function cleanStr(v, max = 500) {
  return String(v ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim()
    .slice(0, max);
}

function eventId(prefix = 'wfe') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function personMatchesExact(a, b) {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const tx = x.split(' ').filter(Boolean);
  const ty = y.split(' ').filter(Boolean);
  const [short, long] = tx.length <= ty.length ? [tx, ty] : [ty, tx];
  if (short.some((t) => t.length < 2)) return false;
  const set = new Set(long);
  return short.every((t) => set.has(t));
}

export function expandSellerCode(raw) {
  const s = cleanStr(raw, 80);
  if (!s) return '';
  if (s.length <= 2) {
    const mapped = SELLER_CODE_MAP[s.toUpperCase()];
    if (mapped) return mapped;
  }
  return s;
}

export function getOrderOwnerTokens(order) {
  if (!order || typeof order !== 'object') return [];
  const raw = expandSellerCode(order.seller || '');
  if (!raw) return [];
  const parts = raw
    .split(/[+،,|/]|\s+و\s+/)
    .map((p) => normText(p))
    .filter((p) => p && !UNASSIGNED_NAMES.has(p));
  return Array.from(new Set(parts));
}

export function hasExplicitOrderOwner(order) {
  if (!order || typeof order !== 'object') return false;
  if (order.sellerUserId && String(order.sellerUserId).trim()) return true;
  if (Array.isArray(order.sellerUserIds) && order.sellerUserIds.some((x) => String(x || '').trim())) return true;
  return getOrderOwnerTokens(order).length > 0;
}

export function isUnassignedOrder(order) {
  return !hasExplicitOrderOwner(order);
}

export function isOrderOwnedByUser(order, user) {
  if (!order || !user || typeof user !== 'object') return false;
  const uid = String(user.uid || user.id || '').trim();
  if (uid && order.sellerUserId && String(order.sellerUserId).trim() === uid) return true;
  if (uid && Array.isArray(order.sellerUserIds) && order.sellerUserIds.some((x) => String(x || '').trim() === uid)) {
    return true;
  }
  const userName = normText(user.name || '');
  if (!userName) return false;
  const owners = getOrderOwnerTokens(order);
  return owners.some((owner) => personMatchesExact(owner, userName));
}

export function resolveEffectiveWorkflowRole(user) {
  if (!user || typeof user !== 'object') return 'guest';
  const r = String(user.role || '').trim().toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'accountant') return 'accountant';
  if (r === 'packer') return 'packer';
  if (r === 'viewer') return 'viewer';
  const roleKey = String(user.roleKey || user.perms?.roleKey || '').trim().toLowerCase();
  if (roleKey === 'packer') return 'packer';
  if (r === 'staff' || r === 'operator') return 'seller';
  return 'guest';
}

export function isPackerUser(user) {
  return resolveEffectiveWorkflowRole(user) === 'packer';
}

export function isSellerUser(user) {
  return resolveEffectiveWorkflowRole(user) === 'seller';
}

export function canSeeAllOrders(user) {
  const wfRole = resolveEffectiveWorkflowRole(user);
  if (wfRole === 'admin' || wfRole === 'accountant' || wfRole === 'packer') return true;
  const keys = Array.isArray(user?.perms?.keys)
    ? user.perms.keys
    : Array.isArray(user?.permissions)
      ? user.permissions
      : [];
  return keys.includes('*') || keys.includes('orders.view_all');
}

/** دسترسی‌های مرحله‌ای پیش‌فرض هر نقش (قابل ویرایش توسط مدیر در پنل تنظیمات) */
export function getDefaultStageAccessForUser(user) {
  const wfRole = resolveEffectiveWorkflowRole(user);
  if (wfRole === 'admin') {
    return Object.freeze([...STAGE_ACCESS_KEYS]);
  }
  if (wfRole === 'accountant') {
    return Object.freeze(['stage_2_accounting', 'stage_4_after_sales']);
  }
  if (wfRole === 'packer') {
    return Object.freeze(['stage_1_warehouse', 'stage_3_shipping']);
  }
  if (wfRole === 'seller') {
    return Object.freeze(['stage_0_create', 'stage_4_after_sales']);
  }
  return Object.freeze([]);
}

/** استخراج مراحل مجاز یک کاربر از ماتریس مدیر (یا پیش‌فرض نقش اگر هنوز ذخیره نشده باشد) */
export function getUserStageAccess(user, stageAccessMap = null) {
  if (!user || typeof user !== 'object') return new Set();
  if (resolveEffectiveWorkflowRole(user) === 'admin') return new Set(STAGE_ACCESS_KEYS);
  const uid = String(user.uid || user.id || '').trim();
  const email = String(user.email || '').trim().toLowerCase();
  if (stageAccessMap && typeof stageAccessMap === 'object') {
    const custom = (uid && Array.isArray(stageAccessMap[uid]) ? stageAccessMap[uid] : null)
      || (email && Array.isArray(stageAccessMap[email]) ? stageAccessMap[email] : null);
    if (custom) {
      return new Set(custom.filter((k) => STAGE_ACCESS_KEYS.includes(k)));
    }
  }
  return new Set(getDefaultStageAccessForUser(user));
}

export function userHasStageKey(user, stageKey, stageAccessMap = null) {
  return getUserStageAccess(user, stageAccessMap).has(stageKey);
}

/** تبدیل یک مرحله گردش‌کار به کلید مجوز مرحله‌ای متناظر */
export function mapWorkflowStageToAccessKey(stage) {
  if (stage === 'awaiting_warehouse' || stage === 'awaiting_warehouse_recheck') return 'stage_1_warehouse';
  if (stage === 'awaiting_accounting_review' || stage === 'pending_accounting_approval') return 'stage_2_accounting';
  if (stage === 'ready_to_pack') return 'stage_3_shipping';
  if (stage === 'shipped_awaiting_close' || stage === 'closed') return 'stage_4_after_sales';
  return 'stage_0_create';
}

export function isOrderVisibleToUser(order, user, stageAccessMap = null) {
  if (!order || !user) return false;
  const wfRole = resolveEffectiveWorkflowRole(user);
  if (wfRole === 'admin' || wfRole === 'accountant' || wfRole === 'packer') return true;
  if (canSeeAllOrders(user)) return true;
  if (wfRole === 'viewer') return true;
  if (wfRole === 'seller') {
    if (hasExplicitOrderOwner(order) && isOrderOwnedByUser(order, user)) return true;
    // اگر مدیر دسترسی صریح یکی از مراحل انبار/حسابداری/ارسال/آدرس را به این کاربر داده، پرونده‌های همان مرحله را می‌بیند
    if (stageAccessMap && order.workflow?.stage) {
      const needKey = mapWorkflowStageToAccessKey(order.workflow.stage);
      if (
        ['stage_1_warehouse', 'stage_2_accounting', 'stage_3_shipping', 'stage_4_after_sales'].includes(needKey) &&
        userHasStageKey(user, needKey, stageAccessMap)
      ) {
        return true;
      }
      if (order.workflow.stage === 'ready_to_pack' && userHasStageKey(user, 'stage_3_post_address', stageAccessMap)) {
        return true;
      }
    }
    if (hasExplicitOrderOwner(order)) return false;
    // سفارش بدون فروشنده که وارد گردش‌کار شده فقط برای مدیر و حسابدار دیده می‌شود
    if (order.workflow && typeof order.workflow === 'object') {
      return false;
    }
    return true;
  }
  return false;
}

function isOrderFullyCoveredByParcels(order) {
  if (!order || typeof order !== 'object') return false;
  const lines = Array.isArray(order.lines) ? order.lines.filter((l) => l && l.lineId) : [];
  const parcels = Array.isArray(order.parcels) ? order.parcels.filter((p) => p && p.barcode) : [];
  if (lines.length > 1) {
    if (!parcels.length) return false;
    const covered = new Set();
    for (const p of parcels) {
      for (const lid of Array.isArray(p.lineIds) ? p.lineIds : []) covered.add(String(lid));
    }
    if (!covered.size) return false;
    return lines.every((ln) => covered.has(String(ln.lineId)));
  }
  return (
    order.shipStatus === 'shipped' ||
    order.status === 'shipped' ||
    Boolean(order.barcode || order.parcel?.barcode || parcels.length > 0)
  );
}

export function deriveWorkflowStage(order) {
  if (!order || typeof order !== 'object') return 'awaiting_warehouse';
  const cur = order.workflow?.stage;
  if (cur && WORKFLOW_STAGES[cur]) return cur;
  if (order.archived || order.status === 'cancelled' || order.status === 'delivered') return 'closed';
  if (order.shipStatus === 'partial') return 'ready_to_pack';
  if (isOrderFullyCoveredByParcels(order)) {
    return 'shipped_awaiting_close';
  }
  if (order.packed || order.status === 'packing') return 'ready_to_pack';
  return 'awaiting_warehouse';
}

/** محاسبه واحد و سرورمحور جمع ردیف‌ها، مبلغ نهایی و مانده سفارش */
export function computeOrderTotalsServer(order = {}) {
  const lines = Array.isArray(order.lines) ? order.lines.filter((l) => l && typeof l === 'object' && !l.cancelled) : [];
  let subtotal = 0;
  if (lines.length > 0) {
    for (const ln of lines) {
      const qty = Math.max(0, Number(ln.qty ?? ln.quantity ?? 1) || 0);
      const unit = Math.max(0, Number(ln.unitPrice ?? ln.price ?? 0) || 0);
      subtotal += Math.round(qty * unit);
    }
  } else {
    const qty = Math.max(1, Number(order.qty ?? order.quantity ?? 1) || 1);
    const unit = Number(order.unitPrice ?? 0) || 0;
    const rawTotal = Number(order.amountToman ?? order.amount ?? 0) || 0;
    subtotal = unit > 0 ? Math.round(qty * unit) : Math.max(0, Math.round(rawTotal));
  }
  const discount = Math.max(0, Math.round(Number(order.discountAmount ?? order.discount ?? 0) || 0));
  const finalAmount = Math.max(0, subtotal - discount);
  const paid = Math.max(0, Math.round(Number(order.paidAmount ?? order.depositAmount ?? order.deposit ?? 0) || 0));
  const remaining = Math.max(0, finalAmount - paid);
  return { subtotal, discount, finalAmount, paid, remaining };
}

export function ensureOrderWorkflow(order, now = Date.now()) {
  const prev = order?.workflow && typeof order.workflow === 'object' ? order.workflow : {};
  const stage = deriveWorkflowStage(order);
  const wfVersion = Number.isInteger(prev.wfVersion) && prev.wfVersion >= 1 ? prev.wfVersion : 1;
  const stageEnteredAt =
    Number.isFinite(Number(prev.stageEnteredAt)) && Number(prev.stageEnteredAt) > 0
      ? Number(prev.stageEnteredAt)
      : Number(order?.updatedAt || order?.createdAt || now);
  const allEvents = Array.isArray(prev.events) ? prev.events : [];
  const prevArchive = Array.isArray(prev.eventsArchive) ? prev.eventsArchive : [];
  // تاریخچه کاملاً ماندگار (Append-only): موارد قدیمی‌تر از ۵۰۰ در آرشیو نگهداری می‌شوند و هرگز حذف نمی‌شوند
  let events = allEvents;
  let eventsArchive = prevArchive;
  if (allEvents.length > 500) {
    const overflow = allEvents.slice(0, allEvents.length - 500);
    events = allEvents.slice(-500);
    eventsArchive = [...prevArchive, ...overflow];
  }
  const prevAfter = prev.after_sales && typeof prev.after_sales === 'object' ? prev.after_sales : null;
  return {
    stage,
    wfVersion,
    stageEnteredAt,
    followUpDate: cleanStr(prev.followUpDate || '', 20),
    rejectReason: cleanStr(prev.rejectReason || '', 120),
    returnTo: WORKFLOW_STAGES[prev.returnTo] ? prev.returnTo : '',
    proposedChange: prev.proposedChange && typeof prev.proposedChange === 'object' ? { ...prev.proposedChange } : null,
    freightInfo: prev.freightInfo && typeof prev.freightInfo === 'object' ? { ...prev.freightInfo } : null,
    broadcast: prev.broadcast && typeof prev.broadcast === 'object' ? { ...prev.broadcast } : null,
    takeoverRequest:
      prev.takeoverRequest && typeof prev.takeoverRequest === 'object' ? { ...prev.takeoverRequest } : null,
    after_sales: prevAfter
      ? {
          satisfaction: cleanStr(prevAfter.satisfaction || '', 30),
          rating: Number.isFinite(Number(prevAfter.rating)) ? Math.max(0, Math.min(5, Math.round(Number(prevAfter.rating)))) : 0,
          note: cleanStr(prevAfter.note || '', 500),
          updatedAt: Number(prevAfter.updatedAt || 0),
          updatedBy: cleanStr(prevAfter.updatedBy || '', 80),
          exchange: prevAfter.exchange && typeof prevAfter.exchange === 'object' ? { ...prevAfter.exchange } : null,
        }
      : null,
    events,
    ...(eventsArchive.length ? { eventsArchive } : {}),
  };
}

export function sanitizeSlaConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, defVal] of Object.entries(DEFAULT_SLA_CONFIG)) {
    const n = Number(src[k]);
    out[k] = Number.isFinite(n) && n >= 1 && n <= 720 ? Math.round(n) : defVal;
  }
  return out;
}

export function sanitizeAutoCloseConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowedScopes = new Set(['current_year', 'post_rollout', 'all_years', 'since_date']);
  const scope = allowedScopes.has(String(src.scope || '')) ? String(src.scope) : DEFAULT_AUTOCLOSE_CONFIG.scope;
  const nDays = Number(src.days);
  const days = Number.isFinite(nDays) && nDays >= 1 && nDays <= 90 ? Math.round(nDays) : DEFAULT_AUTOCLOSE_CONFIG.days;
  const sinceDate = cleanStr(src.sinceDate || '', 20).replace(/-/g, '/');
  const rolloutAt = Number.isFinite(Number(src.rolloutAt)) && Number(src.rolloutAt) > 0 ? Number(src.rolloutAt) : 0;
  return {
    enabled: src.enabled !== false,
    scope,
    days,
    sinceDate: /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(sinceDate) ? sinceDate : '',
    rolloutAt,
  };
}

export function sanitizeReminderConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clamp = (v, min, max, def) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : def;
  };
  return {
    appIntervalMinutes: clamp(src.appIntervalMinutes, 5, 240, DEFAULT_REMINDER_CONFIG.appIntervalMinutes),
    baleIntervalMinutes: clamp(src.baleIntervalMinutes, 10, 720, DEFAULT_REMINDER_CONFIG.baleIntervalMinutes),
    quietStartHour: clamp(src.quietStartHour, 0, 23, DEFAULT_REMINDER_CONFIG.quietStartHour),
    quietEndHour: clamp(src.quietEndHour, 0, 23, DEFAULT_REMINDER_CONFIG.quietEndHour),
  };
}

export function getCurrentJalaliYear(nowMs = Date.now()) {
  try {
    const fmt = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric', timeZone: 'Asia/Tehran' });
    const y = Number(fmt.formatToParts(new Date(nowMs)).find((p) => p.type === 'year')?.value || 0);
    if (y > 1300 && y < 1550) return y;
  } catch { /* fallback */ }
  return 1405;
}

/** تشخیص مشمول‌بودن سفارش برای بستن خودکار (پیش‌فرض: ارسال کاملِ سال جاری، بدون لغو/تعویض) */
export function isAutoCloseCandidate(order, autoCloseRaw = DEFAULT_AUTOCLOSE_CONFIG, nowMs = Date.now()) {
  if (!order || typeof order !== 'object' || order.archived) return false;
  if (order.status === 'cancelled') return false;
  const wf = ensureOrderWorkflow(order, nowMs);
  if (wf.stage !== 'shipped_awaiting_close') return false;
  if (wf.proposedChange?.cancelRequested) return false;
  const exStatus = wf.after_sales?.exchange?.status;
  if (exStatus && exStatus !== 'reshipped' && exStatus !== 'cancelled') return false;
  if (!isOrderFullyCoveredByParcels(order)) return false;

  const cfg = sanitizeAutoCloseConfig(autoCloseRaw);
  if (!cfg.enabled) return false;

  const dispatchedAt = Number(wf.freightInfo?.dispatchedAt || 0);
  const ageRef = dispatchedAt > 0 ? dispatchedAt : Number(wf.stageEnteredAt || 0);
  if (!ageRef || nowMs - ageRef < cfg.days * 86_400_000) return false;

  if (cfg.scope === 'all_years') return true;
  if (cfg.scope === 'post_rollout') {
    if (!cfg.rolloutAt) return false;
    return dispatchedAt > 0 && dispatchedAt >= cfg.rolloutAt;
  }
  if (cfg.scope === 'since_date') {
    if (!cfg.sinceDate) return false;
    const minMs = parseJalaliDateToUtcMs(cfg.sinceDate);
    if (!minMs) return false;
    const orderRefMs = dispatchedAt || Number(order.createdAt || 0) || parseJalaliDateToUtcMs(order.date || '');
    return orderRefMs >= minMs;
  }
  // پیش‌فرض: فقط سفارش‌های سال جاری (امسال — ۱۴۰۵)
  const curYear = getCurrentJalaliYear(nowMs);
  const dateStr = cleanStr(wf.freightInfo?.shipDate || order.date || order.parcel?.date || '', 20).replace(/-/g, '/');
  const m = dateStr.match(/^(\d{4})\/\d{1,2}\/\d{1,2}/);
  if (m) return Number(m[1]) === curYear;
  const refTs = dispatchedAt || Number(order.createdAt || 0) || Number(wf.stageEnteredAt || 0);
  return refTs > 0 && getCurrentJalaliYear(refTs) === curYear;
}

export function isQuietHourTehran(nowMs = Date.now(), reminderCfg = DEFAULT_REMINDER_CONFIG) {
  const cfg = sanitizeReminderConfig(reminderCfg);
  const tehranHour = new Date(Number(nowMs) + 210 * 60_000).getUTCHours();
  const s = cfg.quietStartHour;
  const e = cfg.quietEndHour;
  if (s === e) return false;
  if (s > e) return tehranHour >= s || tehranHour < e;
  return tehranHour >= s && tehranHour < e;
}

function parseJalaliDateToUtcMs(jDate) {
  const s = cleanStr(jDate, 20).replace(/-/g, '/');
  const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return 0;
  // تبدیل تقریبی امن تاریخ شمسی به میلادی (دقت روز) بدون وابستگی خارجی
  let jy = Number(m[1]);
  let jm = Number(m[2]);
  let jd = Number(m[3]);
  if (jy < 1300 || jy > 1550 || jm < 1 || jm > 12 || jd < 1 || jd > 31) return 0;
  jy -= 979;
  jm -= 1;
  jd -= 1;
  let jDayNo = 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4);
  for (let i = 0; i < jm; i += 1) jDayNo += i < 6 ? 31 : 30;
  jDayNo += jd;
  let gDayNo = jDayNo + 79;
  let gy = 1600 + 400 * Math.floor(gDayNo / 146097);
  gDayNo %= 146097;
  let leap = true;
  if (gDayNo >= 36525) {
    gDayNo -= 1;
    gy += 100 * Math.floor(gDayNo / 36524);
    gDayNo %= 36524;
    if (gDayNo >= 365) gDayNo += 1;
    else leap = false;
  }
  gy += 4 * Math.floor(gDayNo / 1461);
  gDayNo %= 1461;
  if (gDayNo >= 366) {
    leap = false;
    gDayNo -= 1;
    gy += Math.floor(gDayNo / 365);
    gDayNo %= 365;
  }
  const gDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  while (gm < 12 && gDayNo >= gDays[gm]) {
    gDayNo -= gDays[gm];
    gm += 1;
  }
  return Date.UTC(gy, gm, gDayNo + 1, 20, 29, 59);
}

export function computeOverdueInfo(order, slaConfig = DEFAULT_SLA_CONFIG, now = Date.now()) {
  const wf = ensureOrderWorkflow(order, now);
  const stage = wf.stage;
  if (stage === 'closed' || stage === 'ready_to_pack' || stage === 'on_hold_deposit' || stage === 'shipped_awaiting_close') {
    return { overdue: false, ageHours: 0, limitHours: 0, remainingHours: null };
  }
  const sla = sanitizeSlaConfig(slaConfig);
  const limitHours = sla[stage] || 24;
  const ageMs = Math.max(0, now - wf.stageEnteredAt);
  const ageHours = Math.round((ageMs / 3600_000) * 10) / 10;

  if (stage === 'awaiting_seller_reply' && wf.followUpDate) {
    const dueMs = parseJalaliDateToUtcMs(wf.followUpDate);
    if (dueMs > 0) {
      const overdue = now > dueMs;
      return {
        overdue,
        ageHours,
        limitHours,
        dueDate: wf.followUpDate,
        remainingHours: Math.round(((dueMs - now) / 3600_000) * 10) / 10,
      };
    }
  }
  const overdue = ageMs > limitHours * 3600_000;
  return {
    overdue,
    ageHours,
    limitHours,
    remainingHours: Math.round(((limitHours * 3600_000 - ageMs) / 3600_000) * 10) / 10,
  };
}

/** ساخت پیام اعلان عمومی فقط‌محصول برای همه‌ی فروشنده‌ها (بدون هیچ اطلاعات مشتری یا مالی) */
export function buildProductOnlyBroadcast(order, { reason = '', note = '', followUpDate = '', photoIds = [], fromStage = '', toStage = '', actor = '', now = Date.now() } = {}) {
  const safePhotos = (Array.isArray(photoIds) ? photoIds : [])
    .filter((att) => att && typeof att === 'object' && att.kind === 'product_photo' && /^wfa_[a-f0-9]{24}$/.test(String(att.id || '')))
    .map((att) => ({
      id: String(att.id),
      kind: 'product_photo',
      fileName: cleanStr(att.fileName || 'photo', 120),
      mime: cleanStr(att.mime || 'image/jpeg', 60),
      url: `/api/v1/workflow/attachments/${att.id}`,
    }));

  return {
    id: eventId('wfb'),
    orderId: String(order.id || ''),
    oc: order.oc || order.code || '',
    product: cleanStr(order.product || 'محصول نامشخص', 160),
    color: cleanStr(order.color || '', 60),
    size: cleanStr(order.size || '', 40),
    qty: Math.max(1, Number(order.qty || order.quantity || 1) || 1),
    reason: cleanStr(reason, 120),
    note: cleanStr(note, 500),
    followUpDate: cleanStr(followUpDate, 20),
    responsibleSeller: cleanStr(order.seller || 'نامشخص', 80),
    photos: safePhotos,
    fromStage,
    toStage,
    by: cleanStr(actor, 80),
    at: now,
    active: true,
  };
}

function sanitizeAttachmentsInput(list, allowedKinds = ALL_ATTACHMENT_KINDS) {
  if (!Array.isArray(list)) return [];
  const allowed = new Set(allowedKinds);
  return list
    .filter((a) => a && typeof a === 'object' && /^wfa_[a-f0-9]{24}$/.test(String(a.id || '')) && allowed.has(String(a.kind || '')))
    .slice(0, 10)
    .map((a) => ({
      id: String(a.id),
      kind: String(a.kind),
      fileName: cleanStr(a.fileName || 'file', 120),
      mime: cleanStr(a.mime || '', 80),
      size: Math.max(0, Number(a.size) || 0),
      hideFromPacker: Boolean(a.hideFromPacker),
      url: `/api/v1/workflow/attachments/${a.id}`,
    }));
}

function sanitizeWorkflowForPacker(wf) {
  if (!wf || typeof wf !== 'object') return undefined;
  const filterAtts = (arr) =>
    (Array.isArray(arr) ? arr : []).filter(
      (a) => a && PACKER_VIEW_ATTACHMENT_KINDS.has(a.kind) && a.hideFromPacker !== true
    );

  const cleanEvents = (Array.isArray(wf.events) ? wf.events : []).map((ev) => ({
    id: ev.id,
    at: ev.at,
    actor: ev.actor,
    actorRole: ev.actorRole,
    action: ev.action,
    fromStage: ev.fromStage,
    toStage: ev.toStage,
    reason: redactCustomerPiiForPacker(ev.reason || ''),
    note:
      ev.action === 'seller_propose_change' || ev.action === 'accountant_approve'
        ? ''
        : redactCustomerPiiForPacker(ev.note || ''),
    followUpDate: ev.followUpDate || '',
    attachments: filterAtts(ev.attachments),
  }));

  const cleanProposed = wf.proposedChange
    ? {
        product: wf.proposedChange.product || '',
        color: wf.proposedChange.color || '',
        size: wf.proposedChange.size || '',
        cancelRequested: Boolean(wf.proposedChange.cancelRequested),
      }
    : null;

  const cleanBroadcast = wf.broadcast && typeof wf.broadcast === 'object'
    ? {
        ...wf.broadcast,
        reason: redactCustomerPiiForPacker(wf.broadcast.reason || ''),
        note: redactCustomerPiiForPacker(wf.broadcast.note || ''),
      }
    : null;

  const cleanFreight = wf.freightInfo && typeof wf.freightInfo === 'object'
    ? Object.fromEntries(
        Object.entries(wf.freightInfo).map(([k, v]) => [
          k,
          typeof v === 'string' ? redactCustomerPiiForPacker(v) : v,
        ])
      )
    : null;

  return {
    stage: wf.stage,
    wfVersion: wf.wfVersion,
    stageEnteredAt: wf.stageEnteredAt,
    followUpDate: wf.followUpDate || '',
    rejectReason: redactCustomerPiiForPacker(wf.rejectReason || ''),
    returnTo: wf.returnTo || '',
    proposedChange: cleanProposed,
    freightInfo: cleanFreight,
    broadcast: cleanBroadcast,
    after_sales: wf.after_sales
      ? {
          satisfaction: wf.after_sales.satisfaction || '',
          rating: wf.after_sales.rating || 0,
          exchange: wf.after_sales.exchange
            ? {
                status: wf.after_sales.exchange.status || '',
                targetProduct: wf.after_sales.exchange.targetProduct || '',
                targetColor: wf.after_sales.exchange.targetColor || '',
                targetSize: wf.after_sales.exchange.targetSize || '',
                barcode: wf.after_sales.exchange.barcode || '',
              }
            : null,
        }
      : null,
    events: cleanEvents,
  };
}

/** حذف کامل اطلاعات ممنوع مالی/پلتفرم/تماس مشتری برای نقش بسته‌بندی (مبلغ سفارش، نام مشتری، شهر و رسیدهای غیرمخفی مجازند) */
export function stripOrderForPacker(order) {
  if (!order || typeof order !== 'object') return order;
  const copy = { ...order };
  for (const k of PACKER_HIDDEN_FINANCIAL_KEYS) {
    if (k in copy) delete copy[k];
  }
  if (copy.hideReceiptsFromPacker === true) {
    for (const k of PACKER_HIDDEN_INLINE_DOC_KEYS) {
      if (k in copy) delete copy[k];
    }
  }
  if (typeof copy.note === 'string') copy.note = redactCustomerPiiForPacker(copy.note);
  if (typeof copy.notes === 'string') copy.notes = redactCustomerPiiForPacker(copy.notes);
  if (copy.manualNote && typeof copy.manualNote === 'object' && typeof copy.manualNote.t === 'string') {
    copy.manualNote = { ...copy.manualNote, t: redactCustomerPiiForPacker(copy.manualNote.t) };
  }
  if (copy.workflow) {
    copy.workflow = sanitizeWorkflowForPacker(copy.workflow);
  }
  if (copy.parcel && typeof copy.parcel === 'object') {
    const pCopy = { ...copy.parcel };
    delete pCopy.postageCost;
    delete pCopy.postagePaidBySupplier;
    delete pCopy.phone;
    delete pCopy.address;
    delete pCopy.postalCode;
    delete pCopy.postal_code;
    delete pCopy.supplierId;
    copy.parcel = pCopy;
  }
  if (Array.isArray(copy.lines)) {
    copy.lines = copy.lines.map((ln) => {
      if (!ln || typeof ln !== 'object') return ln;
      const lCopy = { ...ln };
      delete lCopy.buyPrice;
      delete lCopy.unitBuyPrice;
      delete lCopy.supplierId;
      // نام تأمین‌کننده هر ردیف (بدون شماره/آدرس/مالی) برای بسته‌بند/انباردار قابل مشاهده است
      delete lCopy.payableStatus;
      delete lCopy.dueBarcode;
      delete lCopy.dueAt;
      delete lCopy.dueCarrierId;
      return lCopy;
    });
  }
  if (Array.isArray(copy.parcels)) {
    copy.parcels = copy.parcels.map((prc) => {
      if (!prc || typeof prc !== 'object') return prc;
      const pCopy = { ...prc };
      delete pCopy.postageCost;
      delete pCopy.postagePaidBySupplier;
      delete pCopy.phone;
      delete pCopy.displayPhone;
      delete pCopy.address;
      delete pCopy.postalCode;
      delete pCopy.postal_code;
      delete pCopy.supplierId;
      if (typeof pCopy.note === 'string') pCopy.note = redactCustomerPiiForPacker(pCopy.note);
      if (typeof pCopy.receiver === 'string') pCopy.receiver = redactCustomerPiiForPacker(pCopy.receiver);
      return pCopy;
    });
  }
  if (Array.isArray(copy.history)) {
    copy.history = copy.history
      .filter((h) => h && !PACKER_HIDDEN_HISTORY_FIELD_RE.test(String(h.field || '')))
      .map((h) => ({
        ...h,
        field: redactCustomerPiiForPacker(h.field),
        from: typeof h.from === 'string' ? redactCustomerPiiForPacker(h.from) : h.from,
        to: typeof h.to === 'string' ? redactCustomerPiiForPacker(h.to) : h.to,
      }));
  }
  return copy;
}

export const ACCOUNTING_VISIBLE_STAGES = Object.freeze(new Set([
  'awaiting_accounting_review',
  'pending_accounting_approval',
  'awaiting_warehouse_recheck',
  'ready_to_pack',
  'shipped_awaiting_close',
  'closed',
]));

export function isAccountingStageOrLater(stage) {
  return ACCOUNTING_VISIBLE_STAGES.has(String(stage || ''));
}

const SELLER_HIDDEN_COST_KEYS = Object.freeze([
  'accounting',
  'buyCost',
  'buy',
  'cost',
  'profit',
  'netProfit',
  'grossProfit',
  'marginBp',
  'costOverride',
  'costSource',
  'costFromDate',
  'platformFee',
  'platformPct',
  'platformReceivable',
]);

const DOSSIER_FINANCIAL_KEYS = Object.freeze([
  ...PACKER_HIDDEN_FINANCIAL_KEYS,
  ...PACKER_HIDDEN_INLINE_DOC_KEYS,
  'amount',
  'amountToman',
  'price',
  'unitPrice',
  'total',
  'totalAmount',
  'finalAmount',
  'subtotal',
  'cost',
  'platformPct',
]);

function stripSellerCostMeta(wf) {
  if (!wf || typeof wf !== 'object') return wf;
  const cleanEvents = (Array.isArray(wf.events) ? wf.events : []).map((ev) => {
    if (!ev || typeof ev !== 'object' || !ev.meta) return ev;
    const m = { ...ev.meta };
    for (const k of ['buyCost', 'buy', 'cost', 'profit', 'netProfit', 'grossProfit', 'marginBp', 'platformFee', 'platformPct', 'platformReceivable']) {
      delete m[k];
    }
    return { ...ev, meta: m };
  });
  return { ...wf, events: cleanEvents };
}

function stripWorkflowReceiptsForHiddenStage(wf) {
  if (!wf || typeof wf !== 'object') return wf;
  const filterAtts = (arr) =>
    (Array.isArray(arr) ? arr : []).filter((a) => a && a.kind !== 'payment_receipt' && a.kind !== 'invoice');
  const cleanEvents = (Array.isArray(wf.events) ? wf.events : []).map((ev) => ({
    ...ev,
    attachments: filterAtts(ev.attachments),
    meta: ev.meta ? Object.fromEntries(Object.entries(ev.meta).filter(([k]) => !['priceDiff', 'newAmount', 'postageCost', 'buyCost', 'profit', 'platformFee'].includes(k))) : undefined,
  }));
  const cleanProposed = wf.proposedChange
    ? {
        product: wf.proposedChange.product || '',
        color: wf.proposedChange.color || '',
        size: wf.proposedChange.size || '',
        cancelRequested: Boolean(wf.proposedChange.cancelRequested),
      }
    : null;
  return { ...wf, proposedChange: cleanProposed, events: cleanEvents };
}

/** پالایش سخت‌گیرانه پرونده سفارش بر اساس نقش و مرحله (سمت سرور) */
export function redactOrderForWorkflowDossier(order, wfRole, { canPostAddr = false } = {}) {
  if (!order || typeof order !== 'object') return order;
  const role = String(wfRole || '').trim().toLowerCase();
  const wf = ensureOrderWorkflow(order);

  if (role === 'admin') {
    return { ...order, workflow: wf };
  }

  if (role === 'seller') {
    const copy = { ...order, workflow: stripSellerCostMeta(wf) };
    for (const k of SELLER_HIDDEN_COST_KEYS) {
      if (k in copy) delete copy[k];
    }
    if (Array.isArray(copy.lines)) {
      copy.lines = copy.lines.map((ln) => {
        if (!ln || typeof ln !== 'object') return ln;
        const lCopy = { ...ln };
        for (const k of ['buyPrice', 'unitBuyPrice', 'cost', 'buyCost', 'profit', 'netProfit', 'grossProfit', 'marginBp', 'payableStatus', 'dueBarcode', 'dueAt', 'dueCarrierId']) {
          delete lCopy[k];
        }
        return lCopy;
      });
    }
    return copy;
  }

  if (role === 'packer') {
    const base = stripOrderForPacker({ ...order, workflow: wf });
    for (const k of DOSSIER_FINANCIAL_KEYS) {
      if (k in base) delete base[k];
    }
    if (Array.isArray(base.lines)) {
      base.lines = base.lines.map((ln) => {
        if (!ln || typeof ln !== 'object') return ln;
        const lCopy = { ...ln };
        for (const k of ['unitPrice', 'price', 'total', 'subtotal', 'discount', 'discountAmount', 'buyPrice', 'unitBuyPrice', 'cost', 'buyCost', 'profit']) {
          delete lCopy[k];
        }
        return lCopy;
      });
    }
    if (base.workflow && typeof base.workflow === 'object') {
      base.workflow = {
        ...base.workflow,
        freightInfo: base.workflow.freightInfo
          ? Object.fromEntries(Object.entries(base.workflow.freightInfo).filter(([k]) => k !== 'postageCost'))
          : null,
        events: (Array.isArray(base.workflow.events) ? base.workflow.events : []).map((ev) => ({
          ...ev,
          attachments: (Array.isArray(ev.attachments) ? ev.attachments : []).filter(
            (a) => a && a.kind !== 'payment_receipt' && a.hideFromPacker !== true
          ),
        })),
      };
    }
    return {
      ...base,
      phone: '***',
      displayPhone: '***',
      address: canPostAddr ? (order.address || '***') : '***',
      postalCode: canPostAddr ? (order.postalCode || '***') : '***',
      postal_code: canPostAddr ? (order.postal_code || '***') : '***',
    };
  }

  if (role === 'accountant') {
    if (isAccountingStageOrLater(wf.stage)) {
      return { ...order, workflow: wf };
    }
    const copy = { ...order, workflow: stripWorkflowReceiptsForHiddenStage(wf) };
    for (const k of DOSSIER_FINANCIAL_KEYS) {
      if (k in copy) delete copy[k];
    }
    if (Array.isArray(copy.lines)) {
      copy.lines = copy.lines.map((ln) => {
        if (!ln || typeof ln !== 'object') return ln;
        const lCopy = { ...ln };
        for (const k of ['unitPrice', 'price', 'total', 'subtotal', 'discount', 'discountAmount', 'buyPrice', 'unitBuyPrice', 'cost', 'buyCost', 'profit', 'netProfit', 'grossProfit', 'marginBp']) {
          delete lCopy[k];
        }
        return lCopy;
      });
    }
    return copy;
  }

  return order;
}

/** بررسی مجاز بودن انتقال وضعیت و اعمال آن به‌صورت اتمیک با تاریخچه تغییرناپذیر */
export function applyWorkflowTransition(
  order,
  payload = {},
  user = {},
  { now = Date.now(), verifiedAttachments = [], stageAccessMap = null } = {}
) {
  if (!order || typeof order !== 'object') {
    return { ok: false, status: 404, error: 'سفارش یافت نشد.' };
  }
  const isSystem = user?.role === 'system';
  const wfRole = isSystem ? 'system' : resolveEffectiveWorkflowRole(user);
  if (!isSystem && (wfRole === 'guest' || wfRole === 'viewer')) {
    return { ok: false, status: 403, error: 'نقش شما اجازه تغییر وضعیت این پرونده را ندارد.' };
  }
  const hasStage = (key) => isSystem || wfRole === 'admin' || userHasStageKey(user, key, stageAccessMap);

  const wf = ensureOrderWorkflow(order, now);
  const expectedVer = payload.expectedWfVersion;
  if (expectedVer !== undefined && expectedVer !== null && expectedVer !== '') {
    const n = Number(expectedVer);
    if (!Number.isInteger(n) || n !== wf.wfVersion) {
      return {
        ok: false,
        status: 409,
        code: 'WF_CONFLICT',
        serverWfVersion: wf.wfVersion,
        error: 'این پرونده هم‌زمان توسط همکار دیگری تغییر کرده است. ابتدا نسخه جدید را دریافت کنید.',
      };
    }
  }

  const action = cleanStr(payload.action || '', 60);
  const note = cleanStr(payload.note || '', 1000);
  const reason = cleanStr(payload.reason || '', 120);
  const followUpDate = cleanStr(payload.followUpDate || '', 20);
  const isOwner = isOrderOwnedByUser(order, user);
  const fromStage = wf.stage;
  const actionStageKey = ({
    warehouse_approve: 'stage_1_warehouse',
    warehouse_reject: 'stage_1_warehouse',
    accountant_verify_order: 'stage_2_accounting',
    accountant_return: 'stage_2_accounting',
    dispatch_ship: 'stage_3_shipping',
    reopen_order: 'stage_4_after_sales',
    after_sales_update: 'stage_4_after_sales',
    exchange_request: 'stage_4_after_sales',
    exchange_warehouse_check: 'stage_1_warehouse',
    exchange_accounting_approve: 'stage_2_accounting',
    exchange_reship: 'stage_3_shipping',
  })[action];
  const sellerHasExactStageAction = Boolean(
    wfRole === 'seller' &&
    actionStageKey &&
    mapWorkflowStageToAccessKey(fromStage) === actionStageKey &&
    hasStage(actionStageKey)
  );

  // مالکیت سفارش برای همه مراحل حفظ می‌شود؛ دسترسی مدیر فقط همان اکشنِ همان مرحله را باز می‌کند.
  if (wfRole === 'seller' && !isOwner && !sellerHasExactStageAction) {
    return { ok: false, status: 403, error: 'این سفارش متعلق به شما نیست یا دسترسی مرحله‌ای لازم برای این اقدام را ندارید.' };
  }

  const allowedAttKinds =
    wfRole === 'packer' ? Array.from(PACKER_ALLOWED_ATTACHMENT_KINDS) : ALL_ATTACHMENT_KINDS;
  const safeAtts = sanitizeAttachmentsInput(verifiedAttachments, allowedAttKinds);

  let toStage = fromStage;
  let broadcast = wf.broadcast;
  let proposedChange = wf.proposedChange;
  let freightInfo = wf.freightInfo;
  let afterSales = wf.after_sales ? { ...wf.after_sales } : null;
  let nextFollowUp = wf.followUpDate;
  let nextRejectReason = wf.rejectReason;
  let nextReturnTo = wf.returnTo || '';
  const meta = {};
  const orderPatch = {};

  switch (action) {
    case 'warehouse_approve': {
      if (wfRole !== 'packer' && wfRole !== 'admin' && !hasStage('stage_1_warehouse')) {
        return { ok: false, status: 403, error: 'فقط مسئول انبار یا مدیر می‌تواند کالا را تأیید کند.' };
      }
      if (!['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'تأیید انبار فقط در مرحله «منتظر بررسی انبار» مجاز است.' };
      }
      // تا پیش از تأیید مالی، سفارش به ready_to_pack نمی‌رود و packed=true نمی‌شود
      toStage = 'awaiting_accounting_review';
      nextRejectReason = '';
      nextFollowUp = '';
      nextReturnTo = '';
      if (broadcast) broadcast = { ...broadcast, active: false };
      break;
    }

    case 'warehouse_reject': {
      if (wfRole !== 'packer' && wfRole !== 'admin' && !hasStage('stage_1_warehouse')) {
        return { ok: false, status: 403, error: 'فقط مسئول انبار یا مدیر می‌تواند عدم تأیید ثبت کند.' };
      }
      if (!['awaiting_warehouse', 'ready_to_pack', 'awaiting_warehouse_recheck'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'ثبت مشکل انبار در این مرحله مجاز نیست.' };
      }
      if (!reason && !note) {
        return { ok: false, status: 400, error: 'لطفاً دلیل یا توضیح مشکل کالا را وارد کنید.' };
      }
      toStage = 'with_seller';
      nextReturnTo = 'awaiting_warehouse_recheck';
      nextRejectReason = reason || 'مشکل کالا در انبار';
      orderPatch.status = 'pending';
      orderPatch.packed = false;
      broadcast = buildProductOnlyBroadcast(order, {
        reason: nextRejectReason,
        note,
        photoIds: safeAtts,
        fromStage,
        toStage,
        actor: user.name || user.email,
        now,
      });
      break;
    }

    case 'warehouse_note': {
      if (wfRole !== 'packer' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'فقط مسئول انبار یا مدیر می‌تواند یادداشت تاخیر/بررسی ثبت کند.' };
      }
      if (!['awaiting_warehouse', 'ready_to_pack', 'awaiting_warehouse_recheck', 'awaiting_seller_reply'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'ثبت یادداشت انبار در این مرحله مجاز نیست.' };
      }
      if (!note) {
        return { ok: false, status: 400, error: 'متن یادداشت الزامی است.' };
      }
      toStage = 'awaiting_seller_reply';
      nextFollowUp = followUpDate || '';
      broadcast = buildProductOnlyBroadcast(order, {
        reason: reason || 'یادداشت انبار',
        note,
        followUpDate: nextFollowUp,
        photoIds: safeAtts,
        fromStage,
        toStage,
        actor: user.name || user.email,
        now,
      });
      break;
    }

    case 'seller_reply': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'ثبت پاسخ فروشنده در نقش شما مجاز نیست.' };
      }
      if (!['with_seller', 'awaiting_seller_reply'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'پاسخ فروشنده فقط در مرحله «نزد فروشنده» یا «منتظر پاسخ» مجاز است.' };
      }
      if (!note) {
        return { ok: false, status: 400, error: 'لطفاً نتیجه هماهنگی با مشتری را بنویسید.' };
      }
      // برگشت به همان مرحله‌ای که پرونده را برگردانده بود (حسابداری یا بازبینی انبار)
      toStage =
        wf.returnTo === 'awaiting_accounting_review' || wf.returnTo === 'pending_accounting_approval'
          ? wf.returnTo
          : 'awaiting_warehouse_recheck';
      nextReturnTo = '';
      nextFollowUp = '';
      if (broadcast) broadcast = { ...broadcast, active: false };
      break;
    }

    case 'seller_propose_change': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'ثبت تغییر مدل یا اختلاف قیمت در نقش شما مجاز نیست.' };
      }
      if (!['with_seller', 'awaiting_seller_reply'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'پیشنهاد جایگزینی در این مرحله مجاز نیست.' };
      }
      const ch = payload.proposedChange && typeof payload.proposedChange === 'object' ? payload.proposedChange : {};
      const nextProd = cleanStr(ch.product || order.product, 160);
      const nextColor = cleanStr(ch.color ?? order.color, 60);
      const nextSize = cleanStr(ch.size ?? order.size, 40);
      const rawDiff = Number.isFinite(Number(ch.priceDiff)) ? Math.round(Number(ch.priceDiff)) : 0;
      const rawKind = cleanStr(ch.diffKind || '', 20);
      const diffKind =
        rawKind === 'refund' || rawKind === 'extra' || rawKind === 'none'
          ? rawKind
          : rawDiff < 0
            ? 'refund'
            : rawDiff > 0
              ? 'extra'
              : 'none';
      const priceDiff =
        diffKind === 'refund'
          ? -Math.abs(rawDiff)
          : diffKind === 'extra'
            ? Math.abs(rawDiff)
            : 0;
      if (!note && !nextProd) {
        return { ok: false, status: 400, error: 'مشخصات مدل جایگزین یا توضیح الزامی است.' };
      }
      proposedChange = {
        product: nextProd,
        color: nextColor,
        size: nextSize,
        priceDiff,
        diffKind,
        note,
        cancelRequested: false,
        proposedBy: cleanStr(user.name || user.email, 80),
        proposedAt: now,
        receiptIds: safeAtts.filter((a) => a.kind === 'payment_receipt').map((a) => a.id),
        invoiceIds: safeAtts.filter((a) => a.kind === 'invoice').map((a) => a.id),
      };
      toStage = 'pending_accounting_approval';
      nextFollowUp = '';
      if (broadcast) broadcast = { ...broadcast, active: false };
      meta.proposedChange = proposedChange;
      break;
    }

    case 'seller_request_cancel': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'درخواست لغو در نقش شما مجاز نیست.' };
      }
      if (!['with_seller', 'awaiting_seller_reply'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'درخواست لغو فقط در مرحله «نزد فروشنده» یا «منتظر پاسخ» مجاز است.' };
      }
      if (!note && !reason) {
        return { ok: false, status: 400, error: 'علت لغو سفارش را وارد کنید.' };
      }
      proposedChange = {
        cancelRequested: true,
        reason: reason || 'درخواست لغو توسط مشتری',
        note,
        proposedBy: cleanStr(user.name || user.email, 80),
        proposedAt: now,
      };
      toStage = 'pending_accounting_approval';
      nextFollowUp = '';
      if (broadcast) broadcast = { ...broadcast, active: false };
      meta.cancelRequested = true;
      break;
    }

    case 'accountant_approve': {
      if (wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'فقط حسابدار یا مدیر مجاز به تأیید مالی/تغییر است.' };
      }
      if (fromStage !== 'pending_accounting_approval') {
        return { ok: false, status: 400, error: 'این سفارش در مرحله «منتظر تأیید حسابدار» نیست.' };
      }
      if (proposedChange?.cancelRequested) {
        toStage = 'closed';
        orderPatch.status = 'cancelled';
        orderPatch.packed = false;
        meta.cancelled = true;
      } else {
        if (proposedChange) {
          if (proposedChange.product) orderPatch.product = proposedChange.product;
          if (proposedChange.color !== undefined) orderPatch.color = proposedChange.color;
          if (proposedChange.size !== undefined) orderPatch.size = proposedChange.size;
          if (Number.isFinite(Number(proposedChange.priceDiff)) && Number(proposedChange.priceDiff) !== 0) {
            const priceDiff = Math.round(Number(proposedChange.priceDiff));
            const baseAmt = Number(order.amountToman ?? order.amount ?? 0) || 0;
            const nextAmt = Math.max(0, baseAmt + priceDiff);
            const activeLines = Array.isArray(order.lines)
              ? order.lines.filter((line) => line && typeof line === 'object' && !line.cancelled)
              : [];

            if (activeLines.length > 1) {
              return {
                ok: false,
                status: 400,
                error: 'سفارش چندقلمی است؛ برای اعمال اختلاف قیمت باید قلم مربوط مشخص شود. لطفاً ابتدا قلم را مشخص کنید.',
              };
            }
            if (activeLines.length === 1) {
              const currentTotals = computeOrderTotalsServer(order);
              if (currentTotals.subtotal !== baseAmt) {
                return {
                  ok: false,
                  status: 409,
                  error: 'جمع اقلام با مبلغ ناخالص سفارش برابر نیست؛ ابتدا مغایرت اقلام را بررسی کنید.',
                };
              }
              const line = activeLines[0];
              const qty = Math.max(0, Number(line.qty ?? line.quantity ?? 1) || 0);
              const currentUnit = Math.max(0, Number(line.unitPrice ?? line.price ?? 0) || 0);
              if (!Number.isSafeInteger(qty) || qty <= 0 || priceDiff % qty !== 0) {
                return {
                  ok: false,
                  status: 400,
                  error: 'اختلاف قیمت با تعداد قلم قابل تقسیم دقیق نیست؛ لطفاً مبلغ یا تعداد را اصلاح کنید.',
                };
              }
              const nextUnit = currentUnit + priceDiff / qty;
              if (!Number.isSafeInteger(nextUnit) || nextUnit < 0) {
                return { ok: false, status: 400, error: 'مبلغ جدید قلم نمی‌تواند منفی یا خارج از محدوده مجاز باشد.' };
              }
              orderPatch.lines = order.lines.map((item) => item === line ? { ...item, unitPrice: nextUnit } : item);
              const nextLineSubtotal = computeOrderTotalsServer({ ...order, lines: orderPatch.lines }).subtotal;
              if (nextLineSubtotal !== nextAmt) {
                return { ok: false, status: 409, error: 'مبلغ جدید اقلام با مبلغ سفارش همخوانی ندارد؛ ثبت تغییر متوقف شد.' };
              }
            }
            if ('grossPrice' in order) orderPatch.grossPrice = nextAmt;
            if ('amountToman' in order) orderPatch.amountToman = nextAmt;
            if ('amount' in order) orderPatch.amount = nextAmt;
            meta.priceDiff = priceDiff;
            meta.newAmount = nextAmt;
          }
        }
        toStage = 'awaiting_warehouse_recheck';
      }
      proposedChange = null;
      nextRejectReason = '';
      break;
    }

    case 'hold_deposit': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'اجازه کنارگذاشتن سفارش برای تسویه ندارید.' };
      }
      if (!['awaiting_warehouse', 'with_seller', 'awaiting_seller_reply'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'انتقال به «منتظر تسویه» فقط پیش از تأیید نهایی مجاز است.' };
      }
      toStage = 'on_hold_deposit';
      orderPatch.status = 'pending';
      orderPatch.packed = false;
      break;
    }

    case 'release_deposit_hold': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'اجازه ارسال سفارش از «منتظر تسویه» به انبار ندارید.' };
      }
      if (fromStage !== 'on_hold_deposit') {
        return { ok: false, status: 400, error: 'این سفارش در وضعیت «کنارگذاشته / منتظر تسویه» نیست.' };
      }
      toStage = 'awaiting_warehouse';
      break;
    }

    case 'accountant_verify_order': {
      if (wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_2_accounting')) {
        return { ok: false, status: 403, error: 'فقط حسابدار یا مدیر مجاز به تأیید مالی اولیه سفارش است.' };
      }
      if (fromStage !== 'awaiting_accounting_review') {
        return { ok: false, status: 400, error: 'این سفارش در مرحله «در انتظار تأیید مالی» نیست.' };
      }
      toStage = 'ready_to_pack';
      nextRejectReason = '';
      nextReturnTo = '';
      orderPatch.status = 'packing';
      orderPatch.packed = true;
      break;
    }

    case 'accountant_return': {
      if (wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_2_accounting')) {
        return { ok: false, status: 403, error: 'فقط حسابدار یا مدیر می‌تواند پرونده را برگرداند.' };
      }
      if (!['awaiting_accounting_review', 'pending_accounting_approval', 'awaiting_warehouse_recheck', 'shipped_awaiting_close'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'برگرداندن پرونده در این مرحله مجاز نیست.' };
      }
      if (!note) {
        return { ok: false, status: 400, error: 'لطفاً دلیل برگشت به فروشنده را بنویسید.' };
      }
      toStage = 'with_seller';
      nextReturnTo = fromStage === 'awaiting_accounting_review' ? 'awaiting_accounting_review' : 'pending_accounting_approval';
      nextRejectReason = note.slice(0, 120);
      orderPatch.packed = false;
      if (order.status === 'packing') orderPatch.status = 'pending';
      break;
    }

    case 'dispatch_ship': {
      if (wfRole !== 'packer' && wfRole !== 'admin' && !hasStage('stage_3_shipping')) {
        return { ok: false, status: 403, error: 'فقط مسئول بسته‌بندی/ارسال یا مدیر می‌تواند ارسال را ثبت کند.' };
      }
      // جلوگیری کامل از دورزدن حسابداری: ارسال فقط از مرحله ready_to_pack مجاز است
      if (fromStage !== 'ready_to_pack') {
        return { ok: false, status: 400, error: 'ثبت ارسال فقط پس از تأیید انبار و تأیید مالی (صف بسته‌بندی) مجاز است.' };
      }
      const barcode = cleanStr(payload.barcode || '', 60);
      const carrierId = cleanStr(payload.carrierId || 'post', 40) || 'post';
      const freightName = cleanStr(payload.freightName || '', 120);
      const freightWaybill = cleanStr(payload.freightWaybill || '', 80);
      const shipDate = cleanStr(payload.shipDate || '', 20);
      const hasReceipt = safeAtts.some((a) => a.kind === 'freight_receipt' || a.kind === 'delivery_proof');
      if (!barcode && !freightWaybill && !hasReceipt) {
        return { ok: false, status: 400, error: 'کد رهگیری، شماره بارنامه یا تصویر رسید ارسال الزامی است.' };
      }
      const lineIdsInput = Array.isArray(payload.lineIds) ? payload.lineIds.map((x) => String(x)).filter(Boolean) : [];
      const orderLines = Array.isArray(order.lines) ? order.lines.filter((l) => l && l.lineId) : [];
      let nextParcels = Array.isArray(order.parcels) ? order.parcels.map((p) => ({ ...p })) : [];
      if (barcode && orderLines.length > 0 && lineIdsInput.length > 0) {
        const existingIdx = nextParcels.findIndex((p) => p && String(p.barcode || '') === barcode);
        if (existingIdx >= 0) {
          const prevIds = Array.isArray(nextParcels[existingIdx].lineIds) ? nextParcels[existingIdx].lineIds.map(String) : [];
          nextParcels[existingIdx].lineIds = [...new Set([...prevIds, ...lineIdsInput])];
          nextParcels[existingIdx].date = shipDate || nextParcels[existingIdx].date || '';
          nextParcels[existingIdx].carrierId = carrierId;
        } else {
          nextParcels.push({
            id: cleanStr(payload.parcelId || `${order.id}_prc_${now}_${Math.random().toString(36).slice(2, 6)}`, 80),
            barcode,
            carrierId,
            date: shipDate || '',
            lineIds: [...new Set(lineIdsInput)],
          });
        }
        orderPatch.parcels = nextParcels;
      }
      const simulatedOrder = {
        ...order,
        ...orderPatch,
        parcels: nextParcels,
        barcode: barcode || order.barcode || '',
      };
      const isFullShip =
        payload.isPartial === true
          ? false
          : orderLines.length > 1
            ? isOrderFullyCoveredByParcels(simulatedOrder)
            : true;
      toStage = isFullShip ? 'shipped_awaiting_close' : 'ready_to_pack';
      // هزینه پست اختیاری: مقدار خالی هرگز هزینه قبلی ذخیره‌شده را پاک نمی‌کند
      const rawPostage = payload.postageCost;
      const hasPostageInput = rawPostage !== undefined && rawPostage !== null && String(rawPostage).trim() !== '';
      const parsedPostage = hasPostageInput && Number.isFinite(Number(rawPostage)) && Number(rawPostage) >= 0
        ? Math.round(Number(rawPostage))
        : null;
      if (parsedPostage !== null) {
        orderPatch.shippingCost = parsedPostage;
        orderPatch.postageCost = parsedPostage;
      }
      freightInfo = {
        carrierId,
        barcode,
        freightName,
        freightWaybill,
        shipDate,
        receiptIds: safeAtts.filter((a) => a.kind === 'freight_receipt' || a.kind === 'delivery_proof').map((a) => a.id),
        invoiceIds: safeAtts.filter((a) => a.kind === 'invoice').map((a) => a.id),
        dispatchedAt: now,
        dispatchedBy: cleanStr(user.name || user.email, 80),
        ...(parsedPostage !== null ? { postageCost: parsedPostage } : (wf.freightInfo?.postageCost !== undefined ? { postageCost: wf.freightInfo.postageCost } : {})),
      };
      if (barcode) {
        orderPatch.barcode = barcode;
        orderPatch.carrierId = carrierId;
        orderPatch.parcel = {
          ...(order.parcel && typeof order.parcel === 'object' ? order.parcel : {}),
          receiver: order.customerName || '',
          city: order.city || '',
          date: shipDate || order.parcel?.date || '',
          barcode,
          carrierId,
          ...(parsedPostage !== null ? { postageCost: parsedPostage } : {}),
        };
      }
      orderPatch.status = isFullShip ? 'shipped' : 'packing';
      orderPatch.shipStatus = isFullShip ? 'shipped' : 'partial';
      orderPatch.packed = isFullShip;
      if (isFullShip && broadcast) broadcast = { ...broadcast, active: false };
      meta.carrierId = carrierId;
      meta.barcode = barcode;
      meta.freightWaybill = freightWaybill;
      if (parsedPostage !== null) meta.postageCost = parsedPostage;
      break;
    }

    case 'accountant_close': {
      if (wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'فقط حسابدار یا مدیر مجاز به بستن نهایی پرونده است.' };
      }
      if (fromStage === 'closed') {
        return { ok: false, status: 400, error: 'این پرونده قبلاً بسته شده است.' };
      }
      if (fromStage !== 'shipped_awaiting_close') {
        return { ok: false, status: 400, error: 'بستن نهایی پرونده فقط پس از ثبت ارسال مجاز است.' };
      }
      toStage = 'closed';
      if (order.status !== 'cancelled') orderPatch.status = 'delivered';
      if (broadcast) broadcast = { ...broadcast, active: false };
      break;
    }

    case 'auto_close': {
      if (!isSystem) {
        return { ok: false, status: 403, error: 'بستن خودکار فقط توسط سیستم مجاز است.' };
      }
      if (fromStage !== 'shipped_awaiting_close') {
        return { ok: false, status: 400, error: 'سفارش برای بستن خودکار مناسب نیست.' };
      }
      toStage = 'closed';
      if (order.status !== 'cancelled') orderPatch.status = 'delivered';
      if (broadcast) broadcast = { ...broadcast, active: false };
      meta.autoClosed = true;
      break;
    }

    case 'reopen_order': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_4_after_sales')) {
        return { ok: false, status: 403, error: 'اجازه بازگشایی پرونده بسته‌شده را ندارید.' };
      }
      if (fromStage !== 'closed') {
        return { ok: false, status: 400, error: 'فقط پرونده‌های بسته‌شده قابل بازگشایی هستند.' };
      }
      if (!note) return { ok: false, status: 400, error: 'لطفاً علت بازگشایی پرونده را بنویسید.' };
      toStage = 'shipped_awaiting_close';
      if (order.status === 'delivered') orderPatch.status = 'shipped';
      afterSales = {
        ...(afterSales || { satisfaction: '', rating: 0, note: '', updatedAt: 0, updatedBy: '', exchange: null }),
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
        reopenedAt: now,
        reopenReason: note,
      };
      break;
    }

    case 'after_sales_update': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_4_after_sales')) {
        return { ok: false, status: 403, error: 'اجازه ثبت پیگیری پس از فروش را ندارید.' };
      }
      if (!['shipped_awaiting_close', 'closed'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'ثبت رضایت مشتری فقط پس از ارسال سفارش مجاز است.' };
      }
      const sat = cleanStr(payload.satisfaction || '', 30);
      const rating = Number.isFinite(Number(payload.rating)) ? Math.max(0, Math.min(5, Math.round(Number(payload.rating)))) : 0;
      afterSales = {
        ...(afterSales || { exchange: null }),
        satisfaction: sat,
        rating,
        note: note || afterSales?.note || '',
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
      };
      meta.satisfaction = sat;
      meta.rating = rating;
      break;
    }

    case 'exchange_request': {
      if (wfRole !== 'seller' && wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_4_after_sales')) {
        return { ok: false, status: 403, error: 'اجازه ثبت درخواست تعویض را ندارید.' };
      }
      if (!['shipped_awaiting_close', 'closed'].includes(fromStage)) {
        return { ok: false, status: 400, error: 'درخواست تعویض فقط برای سفارش‌های ارسال‌شده مجاز است.' };
      }
      const ex = payload.exchange && typeof payload.exchange === 'object' ? payload.exchange : {};
      const priceDiff = Number.isFinite(Number(ex.priceDiff)) ? Math.round(Number(ex.priceDiff)) : 0;
      toStage = 'shipped_awaiting_close';
      if (order.status === 'delivered') orderPatch.status = 'shipped';
      afterSales = {
        ...(afterSales || { satisfaction: '', rating: 0, note: '' }),
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
        exchange: {
          status: 'requested',
          reason: reason || cleanStr(ex.reason || 'درخواست تعویض', 120),
          targetProduct: cleanStr(ex.targetProduct || order.product || '', 160),
          targetColor: cleanStr(ex.targetColor || '', 60),
          targetSize: cleanStr(ex.targetSize || '', 40),
          priceDiff,
          barcode: '',
          requestedAt: now,
          requestedBy: cleanStr(user.name || user.email, 80),
        },
      };
      break;
    }

    case 'exchange_warehouse_check': {
      if (wfRole !== 'packer' && wfRole !== 'admin' && !hasStage('stage_1_warehouse')) {
        return { ok: false, status: 403, error: 'فقط مسئول انبار یا مدیر می‌تواند کالای تعویضی را بررسی کند.' };
      }
      if (!afterSales?.exchange || afterSales.exchange.status !== 'requested') {
        return { ok: false, status: 400, error: 'درخواست تعویض فعالی برای بررسی وجود ندارد.' };
      }
      afterSales = {
        ...afterSales,
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
        exchange: {
          ...afterSales.exchange,
          status: afterSales.exchange.priceDiff !== 0 ? 'warehouse_checked' : 'accounting_approved',
          warehouseCheckedAt: now,
          warehouseCheckedBy: cleanStr(user.name || user.email, 80),
        },
      };
      break;
    }

    case 'exchange_accounting_approve': {
      if (wfRole !== 'accountant' && wfRole !== 'admin' && !hasStage('stage_2_accounting')) {
        return { ok: false, status: 403, error: 'فقط حسابدار یا مدیر می‌تواند مابه‌التفاوت تعویض را تأیید کند.' };
      }
      if (!afterSales?.exchange || afterSales.exchange.status !== 'warehouse_checked') {
        return { ok: false, status: 400, error: 'درخواست تعویض هنوز در انبار بررسی نشده است.' };
      }
      afterSales = {
        ...afterSales,
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
        exchange: {
          ...afterSales.exchange,
          status: 'accounting_approved',
          accountingApprovedAt: now,
          accountingApprovedBy: cleanStr(user.name || user.email, 80),
        },
      };
      break;
    }

    case 'exchange_reship': {
      if (wfRole !== 'packer' && wfRole !== 'admin' && !hasStage('stage_3_shipping')) {
        return { ok: false, status: 403, error: 'فقط مسئول ارسال یا مدیر می‌تواند ارسال مجدد تعویض را ثبت کند.' };
      }
      if (!afterSales?.exchange || afterSales.exchange.status !== 'accounting_approved') {
        return { ok: false, status: 400, error: 'درخواست تعویض هنوز تأیید نهایی نشده است.' };
      }
      const exBarcode = cleanStr(payload.barcode || '', 60);
      if (!exBarcode) return { ok: false, status: 400, error: 'بارکد ارسال مجدد تعویض الزامی است.' };
      afterSales = {
        ...afterSales,
        updatedAt: now,
        updatedBy: cleanStr(user.name || user.email, 80),
        exchange: {
          ...afterSales.exchange,
          status: 'reshipped',
          barcode: exBarcode,
          reshippedAt: now,
          reshippedBy: cleanStr(user.name || user.email, 80),
        },
      };
      meta.exchangeBarcode = exBarcode;
      break;
    }

    case 'reassign_owner': {
      if (wfRole !== 'accountant' && wfRole !== 'admin') {
        return { ok: false, status: 403, error: 'فقط مدیر یا حسابدار می‌تواند فروشنده مسئول را تغییر دهد.' };
      }
      const nextSeller = cleanStr(payload.seller || '', 80);
      const nextSellerUserId = cleanStr(payload.sellerUserId || '', 80);
      if (!nextSeller && !nextSellerUserId) {
        return { ok: false, status: 400, error: 'نام فروشنده جدید الزامی است.' };
      }
      meta.fromSeller = order.seller || 'نامشخص';
      meta.toSeller = nextSeller || nextSellerUserId;
      if (nextSeller) orderPatch.seller = nextSeller;
      orderPatch.sellerUserId = nextSellerUserId;
      break;
    }

    case 'add_note': {
      if (!note) return { ok: false, status: 400, error: 'متن یادداشت نمی‌تواند خالی باشد.' };
      break;
    }

    default:
      return { ok: false, status: 400, error: 'عملیات گردش‌کار نامعتبر است.' };
  }

  const ev = {
    id: eventId('wfe'),
    at: now,
    actor: isSystem ? 'سیستم' : cleanStr(user.name || user.email || 'کاربر', 80),
    actorId: isSystem ? 'system' : cleanStr(user.uid || user.id || '', 80),
    actorRole: wfRole,
    action,
    fromStage,
    toStage,
    reason,
    note,
    followUpDate: action === 'warehouse_note' ? nextFollowUp : '',
    attachments: safeAtts,
    ...(Object.keys(meta).length ? { meta } : {}),
  };

  // تاریخچه تغییرناپذیر با آرشیو بدون حذف رویدادهای قدیمی‌تر از ۵۰۰
  const combinedEvents = [...wf.events, ev];
  const prevArchive = Array.isArray(wf.eventsArchive) ? wf.eventsArchive : [];
  let nextEvents = combinedEvents;
  let nextArchive = prevArchive;
  if (combinedEvents.length > 500) {
    nextArchive = [...prevArchive, ...combinedEvents.slice(0, combinedEvents.length - 500)];
    nextEvents = combinedEvents.slice(-500);
  }

  const nextWf = {
    ...wf,
    stage: toStage,
    wfVersion: wf.wfVersion + 1,
    stageEnteredAt: toStage !== fromStage ? now : wf.stageEnteredAt,
    followUpDate: nextFollowUp,
    rejectReason: nextRejectReason,
    returnTo: nextReturnTo,
    proposedChange,
    freightInfo,
    broadcast,
    after_sales: afterSales,
    events: nextEvents,
    ...(nextArchive.length ? { eventsArchive: nextArchive } : {}),
  };

  const nextOrder = {
    ...order,
    ...orderPatch,
    updatedAt: now,
    workflow: nextWf,
  };

  return {
    ok: true,
    order: nextOrder,
    event: ev,
    fromStage,
    toStage,
    broadcastCreated: Boolean(broadcast && (action === 'warehouse_reject' || action === 'warehouse_note')),
  };
}
