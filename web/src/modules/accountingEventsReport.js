/**
 * گزارش رویدادهای سامانه و حسابداری (Lazy-loaded)
 * - کاملاً کلاینت‌ساید و آفلاین (به جز خواندن اختیاری لاگ حسابرسی سرور فقط برای مالک از /api/v1/admin/audit)
 * - بدون کتابخانه یا فونت خارجی (CDN)
 * - کنترل دسترسی (RBAC): حسابدار فقط «سفارش‌ها» و «مالی» را می‌بیند؛ مالک/مدیر همه دسته‌ها را می‌بیند.
 * - هیچ توکن، رمز یا مقدار حساس در خروجی HTML/PDF/JSON قرار نمی‌گیرد.
 * - مقادیر نامعلوم با «ثبت نشده» نمایش داده می‌شوند؛ هیچ داده ساختگی تولید نمی‌شود.
 */

import { esc, sessionStore } from '../core/security.js';
import { faNumber, jalaliToGregorian, toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { Dates, Money } from '../core/accountingEngine.js';

const UNRECORDED = 'ثبت نشده';
const TEHRAN_TZ = 'Asia/Tehran';
export const MISSING_AUDIT_WARNING = 'لاگ حسابرسی برای این بازه موجود نیست';
export const EVENTS_REPORT_SCHEMA = 'emperor.events_report.v1';
export const MAX_TIMELINE_PER_CATEGORY = 12;
export const MAX_HIGHLIGHTS = 8;
export const MAX_DETAILED_PDF_PAGES = 12;

export const EVENT_CATEGORIES = Object.freeze([
  { key: 'orders', label: 'سفارش‌ها' },
  { key: 'finance', label: 'مالی' },
  { key: 'crm', label: 'مشتری و تماس' },
  { key: 'shipping', label: 'ارسال' },
  { key: 'team', label: 'تیم' },
  { key: 'security', label: 'سیستم و امنیت' },
]);

const CATEGORY_LABEL_MAP = Object.freeze(
  Object.fromEntries(EVENT_CATEGORIES.map((c) => [c.key, c.label]))
);

const ACCOUNTANT_ALLOWED_CATEGORIES = new Set(['orders', 'finance']);

const ORDER_STATUS_LABELS = Object.freeze({
  pending: 'در انتظار آماده‌سازی',
  packing: 'در حال بسته‌بندی',
  shipped: 'ارسال‌شده',
  delivered: 'تحویل‌شده',
  exchange: 'تعویض سایز/مدل',
  cancelled: 'کنسل / مرجوعی',
  approved: 'تأییدشده',
  confirmed: 'تأییدشده',
});

const SENSITIVE_KEY_RE = /(pass(word|phrase)?|secret|token|jwt|auth(orization)?|cookie|cipher(text)?|salt|api[_-]?key|private[_-]?key|session[_-]?id)/i;

const SERVER_EVENT_LABELS = Object.freeze({
  login_ok: { title: 'ورود موفق به سامانه', cat: 'security', sev: 'info' },
  login_fail: { title: 'ورود ناموفق به سامانه', cat: 'security', sev: 'high' },
  login_pending: { title: 'درخواست ورود در انتظار تأیید دستگاه', cat: 'security', sev: 'warn' },
  logout: { title: 'خروج از سامانه', cat: 'security', sev: 'info' },
  password_change: { title: 'تغییر رمز عبور', cat: 'security', sev: 'warn' },
  session_approved: { title: 'تأیید نشست/دستگاه جدید', cat: 'security', sev: 'info' },
  session_denied: { title: 'رد درخواست نشست جدید', cat: 'security', sev: 'high' },
  session_revoke: { title: 'لغو نشست کاربر', cat: 'security', sev: 'warn' },
  invite_revoke: { title: 'لغو دعوت‌نامه', cat: 'team', sev: 'warn' },
  user_create: { title: 'ایجاد کاربر جدید', cat: 'team', sev: 'info' },
  forbidden_403: { title: 'تلاش دسترسی غیرمجاز (۴۰۳)', cat: 'security', sev: 'high' },
  dm_forbidden: { title: 'دسترسی غیرمجاز به پیام خصوصی', cat: 'security', sev: 'high' },
  dm_attachment_forbidden: { title: 'دسترسی غیرمجاز به پیوست پیام', cat: 'security', sev: 'high' },
  wf_attachment_forbidden: { title: 'دسترسی غیرمجاز به پیوست گردش کار', cat: 'security', sev: 'high' },
  backup_download: { title: 'دانلود فایل پشتیبان', cat: 'security', sev: 'warn' },
  backup_cleanup: { title: 'پاک‌سازی پشتیبان‌های قدیمی', cat: 'security', sev: 'warn' },
  backup_decrypt: { title: 'رمزگشایی فایل پشتیبان', cat: 'security', sev: 'high' },
  financial_op: { title: 'عملیات مالی سرور', cat: 'finance', sev: 'warn' },
  workflow_settings_update: { title: 'تغییر تنظیمات گردش کار', cat: 'team', sev: 'info' },
  workflow_takeover_request: { title: 'درخواست تحویل گرفتن سفارش', cat: 'orders', sev: 'info' },
  workflow_takeover_approved: { title: 'تأیید تحویل گرفتن سفارش', cat: 'orders', sev: 'info' },
  workflow_takeover_rejected: { title: 'رد تحویل گرفتن سفارش', cat: 'orders', sev: 'warn' },
  bale_link_code_issued: { title: 'صدور کد اتصال بله', cat: 'team', sev: 'info' },
  bale_link_revoked: { title: 'لغو اتصال بله', cat: 'team', sev: 'warn' },
  ai_supervisor_fix: { title: 'اعمال اصلاح ناظر هوشمند', cat: 'security', sev: 'warn' },
  ai_supervisor_undo: { title: 'بازگردانی اصلاح ناظر هوشمند', cat: 'security', sev: 'warn' },
  ai_supervisor_ui_audit: { title: 'اجرای ممیزی رابط کاربری', cat: 'security', sev: 'info' },
  ai_supervisor_monitor_key: { title: 'مدیریت کلید پایش', cat: 'security', sev: 'warn' },
  ai_supervisor_secrets: { title: 'به‌روزرسانی کلیدهای محرمانه', cat: 'security', sev: 'high' },
  ai_supervisor_settings: { title: 'تغییر تنظیمات ناظر هوشمند', cat: 'security', sev: 'info' },
});

const LOCAL_ACC_AUDIT_LABELS = Object.freeze({
  create: 'ثبت',
  update: 'ویرایش',
  soft_delete: 'حذف نرم',
  restore: 'بازیابی',
  close_period: 'بستن دوره مالی',
  reopen_period: 'بازگشایی دوره مالی',
  reconcile: 'مغایرت‌گیری حساب',
  confirm: 'تأیید',
  cancel: 'لغو',
  status_change: 'تغییر وضعیت',
  settle: 'تسویه',
  undo: 'لغو آخرین عملیات',
  adjust: 'تعدیل موجودی',
  update_settings: 'تغییر تنظیمات مالی',
  pay: 'پرداخت',
});

const LOCAL_ACC_ENTITY_LABELS = Object.freeze({
  expense: 'هزینه',
  cashTxn: 'تراکنش نقدی',
  payment: 'پرداخت',
  cheque: 'چک',
  settlement: 'تسویه پلتفرم',
  journal: 'سند روزنامه',
  period: 'دوره مالی',
  orderFin: 'حساب سفارش',
  order: 'سفارش',
  supplier: 'تأمین‌کننده',
  supplierDelivery: 'تحویل تأمین‌کننده',
  supplierDispatch: 'ارسال به تأمین‌کننده',
  supplierPurchase: 'خرید از تأمین‌کننده',
  supplierCharge: 'کسر/جریمه تأمین‌کننده',
  supplierPostagePayable: 'بدهی پست تأمین‌کننده',
  account: 'حساب بانکی/صندوق',
  inventory: 'انبار',
  payroll_slip: 'فیش حقوق',
  payroll_payment: 'پرداخت حقوق',
  payroll_staff: 'پرونده پرسنل',
  payroll_revision: 'حکم حقوقی',
  settings: 'تنظیمات',
  undo: 'عملیات',
});

// --- ابزارهای زمان تهران و شمسی ---

let TEHRAN_J_FMT = null;
let TEHRAN_HM_FMT = null;
let TEHRAN_G_FMT = null;

function getTehranDateParts(ms) {
  const d = new Date(ms);
  try {
    if (!TEHRAN_G_FMT) {
      TEHRAN_G_FMT = new Intl.DateTimeFormat('en-GB', {
        timeZone: TEHRAN_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    }
    const parts = TEHRAN_G_FMT.formatToParts(d);
    const out = {};
    for (const p of parts) {
      if (p.type !== 'literal') out[p.type] = Number(p.value);
    }
    if (out.hour === 24) out.hour = 0;
    return out;
  } catch {
    // Fallback offset +03:30 (ایران بدون تغییر ساعت تابستانی)
    const t = new Date(ms + 210 * 60_000);
    return {
      year: t.getUTCFullYear(),
      month: t.getUTCMonth() + 1,
      day: t.getUTCDate(),
      hour: t.getUTCHours(),
      minute: t.getUTCMinutes(),
      second: t.getUTCSeconds(),
    };
  }
}

export function getTehranJalaliIso(ms = Date.now()) {
  const d = new Date(ms);
  try {
    if (!TEHRAN_J_FMT) {
      TEHRAN_J_FMT = new Intl.DateTimeFormat('en-u-ca-persian', {
        timeZone: TEHRAN_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    }
    const parts = TEHRAN_J_FMT.formatToParts(d);
    let y = '';
    let m = '';
    let day = '';
    for (const p of parts) {
      if (p.type === 'year') y = p.value;
      else if (p.type === 'month') m = p.value;
      else if (p.type === 'day') day = p.value;
    }
    if (y && m && day) {
      return `${y.padStart(4, '0')}/${m.padStart(2, '0')}/${day.padStart(2, '0')}`;
    }
  } catch {
    // fallback below
  }
  const shifted = new Date(ms + 210 * 60_000);
  return toJalaliISO(shifted);
}

export function getTehranTimeStr(ms) {
  if (!Number.isFinite(Number(ms))) return '';
  try {
    if (!TEHRAN_HM_FMT) {
      TEHRAN_HM_FMT = new Intl.DateTimeFormat('en-GB', {
        timeZone: TEHRAN_TZ,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
    const s = TEHRAN_HM_FMT.format(new Date(Number(ms)));
    return s.startsWith('24:') ? `00:${s.slice(3)}` : s;
  } catch {
    const p = getTehranDateParts(Number(ms));
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  }
}

export function getTehranOffsetMsAt(utcMs) {
  const wholeSecMs = Math.floor(utcMs / 1000) * 1000;
  const p = getTehranDateParts(wholeSecMs);
  const asUtc = Date.UTC(p.year, (p.month || 1) - 1, p.day || 1, p.hour || 0, p.minute || 0, p.second || 0);
  return asUtc - wholeSecMs;
}

export function tehranDayBoundsFromJalali(jalaliIso) {
  const parsed = Dates.parseJalali(toLatinDigits(String(jalaliIso || '')).trim());
  if (!parsed) return null;
  const [gy, gm, gd] = jalaliToGregorian(parsed.y, parsed.m, parsed.d);
  const naiveStart = Date.UTC(gy, gm - 1, gd, 0, 0, 0, 0);
  const off1 = getTehranOffsetMsAt(naiveStart);
  const startMs = naiveStart - off1;
  const off2 = getTehranOffsetMsAt(startMs);
  const exactStart = naiveStart - off2;
  const naiveEnd = Date.UTC(gy, gm - 1, gd, 23, 59, 59, 999);
  const offEnd = getTehranOffsetMsAt(naiveEnd - off2);
  const exactEnd = naiveEnd - offEnd;
  return { startMs: exactStart, endMs: exactEnd, iso: parsed.iso };
}

function tehranDateTimeToMs(jalaliIso, timeStr = '12:00') {
  const parsed = Dates.parseJalali(toLatinDigits(String(jalaliIso || '')).trim());
  if (!parsed) return null;
  const [gy, gm, gd] = jalaliToGregorian(parsed.y, parsed.m, parsed.d);
  const tm = toLatinDigits(String(timeStr || '')).trim().match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  const hh = tm ? Math.min(23, Math.max(0, Number(tm[1]))) : 12;
  const mm = tm ? Math.min(59, Math.max(0, Number(tm[2]))) : 0;
  const ss = tm && tm[3] ? Math.min(59, Math.max(0, Number(tm[3]))) : 0;
  const naive = Date.UTC(gy, gm - 1, gd, hh, mm, ss, 0);
  const off = getTehranOffsetMsAt(naive - 210 * 60_000);
  return naive - off;
}

function shiftIsoByDays(jalaliIso, deltaDays) {
  const parsed = Dates.parseJalali(toLatinDigits(String(jalaliIso || '')).trim());
  if (!parsed) return '';
  const [gy, gm, gd] = jalaliToGregorian(parsed.y, parsed.m, parsed.d);
  const target = Date.UTC(gy, gm - 1, gd, 12, 0, 0) + Math.round(Number(deltaDays) || 0) * 86_400_000;
  return getTehranJalaliIso(target);
}

function listJalaliDays(startIso, endIso, maxDays = 62) {
  const out = [];
  let cur = startIso;
  let guard = 0;
  while (cur && cur <= endIso && guard < maxDays) {
    out.push(cur);
    cur = shiftIsoByDays(cur, 1);
    guard += 1;
  }
  return out;
}

function parseAnyTs(rawVal, fallbackDateIso = '', fallbackTime = '12:00') {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 946_684_800_000) {
    return Math.round(rawVal);
  }
  if (typeof rawVal === 'string' && rawVal.trim()) {
    const s = toLatinDigits(rawVal.trim());
    if (/^\d{13}$/.test(s)) return Number(s);
    if (/^\d{10}$/.test(s)) return Number(s) * 1000;
    const jMatch = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}:\d{1,2}(?::\d{1,2})?))?/);
    if (jMatch) {
      const jy = Number(jMatch[1]);
      if (jy >= 1300 && jy <= 1600) {
        return tehranDateTimeToMs(`${jy}/${jMatch[2]}/${jMatch[3]}`, jMatch[4] || fallbackTime);
      }
    }
    const parsedIso = Date.parse(s);
    if (Number.isFinite(parsedIso) && parsedIso > 946_684_800_000) {
      return Math.round(parsedIso);
    }
  }
  if (fallbackDateIso) {
    return tehranDateTimeToMs(fallbackDateIso, fallbackTime);
  }
  return null;
}

function scrubText(raw, maxLen = 140) {
  const s = String(raw ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [حذف‌شده]')
    .replace(/\b(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, '[توکن]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return UNRECORDED;
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function scrubObject(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return scrubText(val, 240);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (depth > 4) return '[خلاصه‌شده]';
  if (Array.isArray(val)) return val.map((item) => scrubObject(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      out[k] = scrubObject(v, depth + 1);
    }
    return out;
  }
  return String(val);
}

function fmtToman(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return UNRECORDED;
  const rounded = Money.roundMoney(n);
  const sign = rounded < 0 ? '−' : '';
  return `${sign}${faNumber(Math.abs(rounded).toLocaleString('en-US'))} تومان`;
}

function fmtCount(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return UNRECORDED;
  return faNumber(Math.round(n).toLocaleString('en-US'));
}

function getAllowedCategories(role) {
  if (!role || typeof role !== 'object') return new Set();
  const r = String(role.role || '').trim().toLowerCase();
  if (role.isAdmin || r === 'admin') {
    return new Set(EVENT_CATEGORIES.map((c) => c.key));
  }
  if (r === 'accountant') {
    return new Set(ACCOUNTANT_ALLOWED_CATEGORIES);
  }
  return new Set();
}

export function isOwnerOrAdminRole(role) {
  if (!role || typeof role !== 'object') return false;
  return Boolean(role.isAdmin || String(role.role || '').trim().toLowerCase() === 'admin');
}

function normalizeRoleScope(role) {
  if (isOwnerOrAdminRole(role)) return 'admin';
  if (String(role?.role || '').trim().toLowerCase() === 'accountant') return 'accountant';
  return 'restricted';
}

function resolveRangeBounds(range) {
  const sBounds = tehranDayBoundsFromJalali(range?.startIso);
  const eBounds = tehranDayBoundsFromJalali(range?.endIso);
  const startMs = Number.isFinite(Number(range?.startMs)) ? Number(range.startMs) : sBounds?.startMs;
  const endMs = Number.isFinite(Number(range?.endMs)) ? Number(range.endMs) : eBounds?.endMs;
  const startIso = sBounds?.iso || range?.startIso || '';
  const endIso = eBounds?.iso || range?.endIso || '';
  return {
    key: range?.key || 'custom',
    label: range?.label || 'بازه انتخابی',
    startIso,
    endIso,
    startMs,
    endMs,
  };
}

/**
 * دریافت رخدادهای حسابرسی امنیتی و مالی از سرور — منحصراً برای مالک/مدیر
 */
export async function fetchAdminAuditEvents(range, role, { fetchImpl = globalThis.fetch, baseUrl = '', token = '' } = {}) {
  if (!isOwnerOrAdminRole(role)) {
    return { status: 'skipped_rbac', items: [] };
  }
  const authToken = token || sessionStore.getToken?.() || '';
  if (!authToken || typeof fetchImpl !== 'function') {
    return { status: 'unavailable', items: [] };
  }
  const bounds = resolveRangeBounds(range);
  if (!Number.isFinite(bounds.startMs) || !Number.isFinite(bounds.endMs)) {
    return { status: 'unavailable', items: [] };
  }
  const all = [];
  const prefix = baseUrl ? String(baseUrl).replace(/\/$/, '') : '';
  try {
    let page = 1;
    let totalPages = 1;
    const maxPages = 5;
    while (page <= totalPages && page <= maxPages) {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '200',
        since: String(Math.floor(bounds.startMs)),
        until: String(Math.ceil(bounds.endMs)),
      });
      const resp = await fetchImpl(`${prefix}/api/v1/admin/audit?${qs.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!resp.ok) {
        return { status: resp.status === 401 || resp.status === 403 ? 'forbidden' : 'error', items: [] };
      }
      const payload = await resp.json();
      const batch = Array.isArray(payload?.items) ? payload.items : [];
      all.push(...batch);
      totalPages = Math.max(1, Number(payload?.totalPages) || 1);
      if (batch.length < 200) break;
      page += 1;
    }
    return { status: all.length > 0 ? 'ok' : 'empty', items: all };
  } catch {
    return { status: 'error', items: [] };
  }
}

function collectNormalizedEventsAndMetrics(bounds, allowedCats, inputs = {}) {
  const orders = Array.isArray(inputs.orders) ? inputs.orders : [];
  const accData = inputs.accData && typeof inputs.accData === 'object' ? inputs.accData : {};
  const crmData = inputs.crmData && typeof inputs.crmData === 'object' ? inputs.crmData : {};
  const customers = Array.isArray(inputs.customers) ? inputs.customers : [];
  const callsList = Array.isArray(inputs.calls) ? inputs.calls : [];
  const parcelsList = Array.isArray(inputs.parcels) ? inputs.parcels : [];
  const localAuditLog = Array.isArray(inputs.auditLog) ? inputs.auditLog : [];
  const serverAuditItems = Array.isArray(inputs.serverAuditItems) ? inputs.serverAuditItems : [];
  const isOwner = Boolean(inputs.isOwner);

  const events = [];
  const metrics = {
    newOrders: 0,
    approvedOrders: 0,
    cancelledOrders: 0,
    totalReceived: 0,
    totalPaid: 0,
    newCustomers: 0,
    callsCount: 0,
  };

  const inRange = (ts) => Number.isFinite(ts) && ts >= bounds.startMs && ts <= bounds.endMs;

  const pushEvent = ({ ts, category, actor, title, amount = undefined, status = undefined, severity = 'info', source = 'local' }) => {
    if (!allowedCats.has(category)) return;
    if (!inRange(ts)) return;
    const dateIso = getTehranJalaliIso(ts);
    const timeStr = getTehranTimeStr(ts);
    const hour = Number(String(timeStr).slice(0, 2));
    const evt = {
      ts,
      dateIso,
      timeStr: timeStr || UNRECORDED,
      hour: Number.isFinite(hour) ? hour : 0,
      category,
      categoryLabel: CATEGORY_LABEL_MAP[category] || category,
      actor: scrubText(actor, 60),
      title: scrubText(title, 150),
      severity,
      source,
    };
    if (amount !== undefined && amount !== null && Number.isFinite(Number(amount))) {
      evt.amount = Money.roundMoney(Number(amount));
    }
    if (status !== undefined && status !== null && String(status).trim() !== '') {
      evt.status = scrubText(status, 40);
    }
    events.push(evt);
  };

  // ۱) سفارش‌ها + تغییر وضعیت + لغو + ارسال‌های مرسوله
  const seenShipmentKeys = new Set();
  for (const o of orders) {
    if (!o || typeof o !== 'object') continue;
    const code = o.oc ? `#${toLatinDigits(o.oc)}` : (o.id ? String(o.id).slice(-6) : UNRECORDED);
    const amt = Number(o.amountRial) > 0 ? Math.round(Number(o.amountRial) / 10) : Number(o.amount);
    const seller = o.seller || o.createdBy || UNRECORDED;
    const statusKey = String(o.status || '').toLowerCase();
    const statusLabel = ORDER_STATUS_LABELS[statusKey] || o.status || UNRECORDED;

    const orderTs = parseAnyTs(o.createdAt, o.date, o.time || '10:00');
    if (inRange(orderTs)) {
      metrics.newOrders += 1;
      if (statusKey === 'cancelled') metrics.cancelledOrders += 1;
      else if (['packing', 'shipped', 'delivered', 'approved', 'confirmed'].includes(statusKey)) {
        metrics.approvedOrders += 1;
      }
      pushEvent({
        ts: orderTs,
        category: 'orders',
        actor: seller,
        title: `سفارش ${code}${o.customerName ? ` — ${o.customerName}` : ''}`,
        amount: Number.isFinite(amt) ? amt : undefined,
        status: statusLabel,
        severity: statusKey === 'cancelled' ? 'high' : 'info',
        source: 'orders',
      });
    }

    // تاریخچه وضعیت / لغو سفارش در صورت وجود
    const hist = Array.isArray(o.statusHistory)
      ? o.statusHistory
      : (Array.isArray(o.history) ? o.history : (Array.isArray(o.workflow?.events) ? o.workflow.events : []));
    for (const h of hist) {
      if (!h || typeof h !== 'object') continue;
      const hTs = parseAnyTs(h.at ?? h.ts ?? h.createdAt, h.date, h.time || '12:00');
      if (!inRange(hTs)) continue;
      const hSt = String(h.status || h.to || h.action || '').toLowerCase();
      const hLabel = ORDER_STATUS_LABELS[hSt] || h.label || h.status || h.action || UNRECORDED;
      if (hSt === 'cancelled' && hTs !== orderTs) metrics.cancelledOrders += 1;
      if (['approved', 'confirmed', 'packing', 'shipped', 'delivered'].includes(hSt) && hTs !== orderTs) {
        metrics.approvedOrders += 1;
      }
      pushEvent({
        ts: hTs,
        category: 'orders',
        actor: h.by || h.actor || seller,
        title: `تغییر وضعیت سفارش ${code}: ${hLabel}`,
        status: hLabel,
        severity: hSt === 'cancelled' || /cancel|delete/.test(hSt) ? 'high' : 'info',
        source: 'orders.history',
      });
    }

    // اگر cancelledAt خارج از تاریخ ثبت داشت
    if (statusKey === 'cancelled' && o.cancelledAt) {
      const cTs = parseAnyTs(o.cancelledAt);
      if (inRange(cTs) && cTs !== orderTs) {
        pushEvent({
          ts: cTs,
          category: 'orders',
          actor: o.cancelledBy || seller,
          title: `لغو سفارش ${code}${o.cancelReason ? ` (${o.cancelReason})` : ''}`,
          amount: Number.isFinite(amt) ? amt : undefined,
          status: 'لغوشده',
          severity: 'high',
          source: 'orders.cancel',
        });
      }
    }

    // ارسال / بارکدهای سفارش
    if (allowedCats.has('shipping')) {
      const orderParcels = Array.isArray(o.parcels) && o.parcels.length
        ? o.parcels
        : (o.parcel?.barcode || o.barcode ? [{ barcode: o.parcel?.barcode || o.barcode, date: o.shippedDate || o.parcel?.date, at: o.parcel?.at || o.shippedAt }] : []);
      for (const pr of orderParcels) {
        if (!pr || typeof pr !== 'object') continue;
        const bc = String(pr.barcode || '').trim();
        const sTs = parseAnyTs(pr.at ?? pr.createdAt ?? pr.sentAt, pr.date || o.shippedDate, '14:00');
        if (!inRange(sTs)) continue;
        const key = `${o.id || code}|${bc}|${getTehranJalaliIso(sTs)}`;
        if (seenShipmentKeys.has(key)) continue;
        seenShipmentKeys.add(key);
        pushEvent({
          ts: sTs,
          category: 'shipping',
          actor: pr.by || o.packer || seller,
          title: `ثبت ارسال سفارش ${code}${bc ? ` — بارکد ${bc}` : ''}`,
          status: pr.status || 'ارسال‌شده',
          severity: 'info',
          source: 'orders.parcel',
        });
      }
    }
  }

  // ۲) داده‌های مالی (accRepo)
  const cashTxns = Array.isArray(accData.cashTxns) ? accData.cashTxns : [];
  for (const t of cashTxns) {
    if (!t || typeof t !== 'object') continue;
    const isDeleted = Boolean(t.deletedAt);
    const tTs = parseAnyTs(isDeleted ? t.deletedAt : (t.createdAt ?? t.at), t.date, t.time || '11:00');
    if (!inRange(tTs)) continue;
    const amt = Number(t.amount);
    const isIn = t.direction === 'in';
    if (!isDeleted && t.status !== 'void' && t.status !== 'cancelled' && Number.isFinite(amt)) {
      if (isIn) metrics.totalReceived += Money.roundMoney(amt);
      else metrics.totalPaid += Money.roundMoney(amt);
    }
    const kindLbl = isDeleted ? 'حذف تراکنش نقدی' : (isIn ? 'دریافت وجه' : 'پرداخت وجه');
    pushEvent({
      ts: tTs,
      category: 'finance',
      actor: t.by || t.actor || t.partyName || UNRECORDED,
      title: `${kindLbl}${t.note ? ` — ${t.note}` : (t.partyName ? ` (${t.partyName})` : '')}`,
      amount: Number.isFinite(amt) ? amt : undefined,
      status: isDeleted ? 'حذف‌شده' : (t.status === 'confirmed' ? 'تأییدشده' : (t.status || UNRECORDED)),
      severity: isDeleted ? 'high' : (Number.isFinite(amt) && amt >= 5_000_000 ? 'warn' : 'info'),
      source: 'acc.cashTxns',
    });
  }

  const expenses = Array.isArray(accData.expenses) ? accData.expenses : [];
  for (const ex of expenses) {
    if (!ex || typeof ex !== 'object') continue;
    const isDeleted = Boolean(ex.deletedAt);
    const eTs = parseAnyTs(isDeleted ? ex.deletedAt : (ex.createdAt ?? ex.at), ex.date, '13:00');
    if (!inRange(eTs)) continue;
    const amt = Number(ex.amount);
    pushEvent({
      ts: eTs,
      category: 'finance',
      actor: ex.by || ex.actor || UNRECORDED,
      title: `${isDeleted ? 'حذف هزینه' : 'ثبت هزینه'}${ex.note ? ` — ${ex.note}` : (ex.category ? ` (${ex.category})` : '')}`,
      amount: Number.isFinite(amt) ? amt : undefined,
      status: isDeleted ? 'حذف‌شده' : 'ثبت‌شده',
      severity: isDeleted ? 'high' : 'info',
      source: 'acc.expenses',
    });
  }

  const cheques = Array.isArray(accData.cheques) ? accData.cheques : [];
  for (const ch of cheques) {
    if (!ch || typeof ch !== 'object') continue;
    const chTs = parseAnyTs(ch.updatedAt ?? ch.createdAt ?? ch.at, ch.date || ch.due, '12:30');
    if (!inRange(chTs)) continue;
    const dirLbl = ch.dir === 'in' ? 'چک دریافتی' : 'چک پرداختی';
    pushEvent({
      ts: chTs,
      category: 'finance',
      actor: ch.by || ch.party || ch.payee || UNRECORDED,
      title: `${dirLbl}${ch.serial ? ` شماره ${ch.serial}` : ''}${ch.party ? ` — ${ch.party}` : ''}`,
      amount: Number.isFinite(Number(ch.amount)) ? Number(ch.amount) : undefined,
      status: ch.deletedAt ? 'حذف‌شده' : (ch.status || UNRECORDED),
      severity: ch.deletedAt || ch.status === 'bounced' ? 'high' : 'info',
      source: 'acc.cheques',
    });
  }

  const settlements = Array.isArray(accData.settlements) ? accData.settlements : [];
  for (const st of settlements) {
    if (!st || typeof st !== 'object') continue;
    const stTs = parseAnyTs(st.updatedAt ?? st.createdAt, st.receivedDate || st.settledAt || st.date, '15:00');
    if (!inRange(stTs)) continue;
    pushEvent({
      ts: stTs,
      category: 'finance',
      actor: st.by || st.platformName || st.platformKey || UNRECORDED,
      title: `تسویه پلتفرم${st.platformName ? ` ${st.platformName}` : ''}`,
      amount: Number.isFinite(Number(st.netAmount ?? st.amount)) ? Number(st.netAmount ?? st.amount) : undefined,
      status: st.status === 'cancelled' ? 'لغوشده' : (st.status || 'ثبت‌شده'),
      severity: st.status === 'cancelled' ? 'high' : 'info',
      source: 'acc.settlements',
    });
  }

  const payslips = Array.isArray(accData.payroll?.payslips) ? accData.payroll.payslips : [];
  for (const ps of payslips) {
    if (!ps || typeof ps !== 'object') continue;
    const pTs = parseAnyTs(ps.paidAt ?? ps.updatedAt ?? ps.createdAt, ps.payDate || ps.date, '16:00');
    if (!inRange(pTs)) continue;
    pushEvent({
      ts: pTs,
      category: 'finance',
      actor: ps.staffName || ps.by || UNRECORDED,
      title: `فیش حقوق${ps.staffName ? ` — ${ps.staffName}` : ''}${ps.ym ? ` (${ps.ym})` : ''}`,
      amount: Number.isFinite(Number(ps.paidAmount || ps.netPayable)) ? Number(ps.paidAmount || ps.netPayable) : undefined,
      status: ps.status || UNRECORDED,
      severity: 'info',
      source: 'acc.payroll',
    });
  }

  const journals = Array.isArray(accData.journal) ? accData.journal : [];
  for (const j of journals) {
    if (!j || typeof j !== 'object') continue;
    const jTs = parseAnyTs(j.createdAt ?? j.at, j.date, '17:00');
    if (!inRange(jTs)) continue;
    pushEvent({
      ts: jTs,
      category: 'finance',
      actor: j.by || j.actor || UNRECORDED,
      title: `سند روزنامه${j.desc || j.note ? ` — ${j.desc || j.note}` : ''}`,
      amount: Number.isFinite(Number(j.amount ?? j.total)) ? Number(j.amount ?? j.total) : undefined,
      status: j.status || 'ثبت‌شده',
      severity: 'info',
      source: 'acc.journal',
    });
  }

  const periods = accData.periods && typeof accData.periods === 'object' ? accData.periods : {};
  for (const [ym, p] of Object.entries(periods)) {
    if (!p || typeof p !== 'object') continue;
    if (p.closedAt && inRange(Number(p.closedAt))) {
      pushEvent({
        ts: Number(p.closedAt),
        category: 'finance',
        actor: p.closedBy || UNRECORDED,
        title: `بستن دوره مالی ${ym}`,
        status: 'بسته‌شده',
        severity: 'warn',
        source: 'acc.periods',
      });
    }
    if (p.reopenedAt && inRange(Number(p.reopenedAt))) {
      pushEvent({
        ts: Number(p.reopenedAt),
        category: 'finance',
        actor: p.reopenedBy || UNRECORDED,
        title: `بازگشایی دوره مالی ${ym}${p.reopenReason ? ` (${p.reopenReason})` : ''}`,
        status: 'بازگشایی‌شده',
        severity: 'high',
        source: 'acc.periods',
      });
    }
  }

  const accAudit = Array.isArray(accData.audit) ? accData.audit : [];
  for (const a of accAudit) {
    if (!a || typeof a !== 'object') continue;
    if (a.action === 'init') continue;
    const aTs = parseAnyTs(a.at ?? a.ts);
    if (!inRange(aTs)) continue;
    const actLbl = LOCAL_ACC_AUDIT_LABELS[a.action] || a.action || UNRECORDED;
    const entLbl = LOCAL_ACC_ENTITY_LABELS[a.entity] || a.entity || '';
    const isDanger = a.action === 'soft_delete' || a.action === 'cancel' || a.action === 'reopen_period' || a.action === 'undo';
    pushEvent({
      ts: aTs,
      category: a.entity === 'order' ? 'orders' : (a.entity === 'supplierDispatch' || a.entity === 'supplierDelivery' ? 'shipping' : 'finance'),
      actor: a.by || a.actor || UNRECORDED,
      title: `${actLbl} ${entLbl}`.trim(),
      status: actLbl,
      severity: isDanger ? 'high' : 'info',
      source: 'acc.audit',
    });
  }

  // ۳) ارسال تأمین‌کنندگان و مرسوله‌های مستقل
  if (allowedCats.has('shipping')) {
    const dispatches = Array.isArray(accData.supplierDispatches) ? accData.supplierDispatches : [];
    for (const dp of dispatches) {
      if (!dp || typeof dp !== 'object') continue;
      const dTs = parseAnyTs(dp.createdAt ?? dp.at, dp.date, '14:30');
      if (!inRange(dTs)) continue;
      pushEvent({
        ts: dTs,
        category: 'shipping',
        actor: dp.by || dp.supplierName || UNRECORDED,
        title: `ارسال سفارش به تأمین‌کننده${dp.supplierName ? ` (${dp.supplierName})` : ''}`,
        status: dp.deletedAt ? 'حذف‌شده' : (dp.status || 'ثبت‌شده'),
        severity: dp.deletedAt ? 'high' : 'info',
        source: 'acc.supplierDispatches',
      });
    }
    const deliveries = Array.isArray(accData.supplierDeliveries) ? accData.supplierDeliveries : [];
    for (const dl of deliveries) {
      if (!dl || typeof dl !== 'object') continue;
      const dTs = parseAnyTs(dl.createdAt ?? dl.at, dl.date, '15:30');
      if (!inRange(dTs)) continue;
      pushEvent({
        ts: dTs,
        category: 'shipping',
        actor: dl.by || dl.supplierName || UNRECORDED,
        title: `تحویل کالا از تأمین‌کننده${dl.supplierName ? ` (${dl.supplierName})` : ''}`,
        status: dl.status || 'ثبت‌شده',
        severity: 'info',
        source: 'acc.supplierDeliveries',
      });
    }
    for (const p of parcelsList) {
      if (!p || typeof p !== 'object') continue;
      const pTs = parseAnyTs(p.createdAt ?? p.at, p.date, '14:15');
      if (!inRange(pTs)) continue;
      const key = `parcel|${p.barcode || p.id || ''}|${getTehranJalaliIso(pTs)}`;
      if (seenShipmentKeys.has(key)) continue;
      seenShipmentKeys.add(key);
      pushEvent({
        ts: pTs,
        category: 'shipping',
        actor: p.by || p.carrier || UNRECORDED,
        title: `مرسوله${p.barcode ? ` ${p.barcode}` : ''}${p.customerName ? ` — ${p.customerName}` : ''}`,
        status: p.status || 'ثبت‌شده',
        severity: 'info',
        source: 'state.parcels',
      });
    }
  }

  // ۴) مشتری جدید و تماس‌ها (CRM)
  const seenCustKeys = new Set();
  const cxSources = [...customers];
  if (crmData.cx && typeof crmData.cx === 'object') {
    for (const [phone, val] of Object.entries(crmData.cx)) {
      if (val && typeof val === 'object') cxSources.push({ ...val, phone: val.phone || phone });
    }
  }
  for (const c of cxSources) {
    if (!c || typeof c !== 'object') continue;
    const cTs = parseAnyTs(c.createdAt, c.firstDate || c.createdDate, '11:30');
    if (!inRange(cTs)) continue;
    const cKey = String(c.phone || c.id || c.code || '').trim();
    if (cKey && seenCustKeys.has(cKey)) continue;
    if (cKey) seenCustKeys.add(cKey);
    metrics.newCustomers += 1;
    pushEvent({
      ts: cTs,
      category: 'crm',
      actor: c.createdBy || c.seller || UNRECORDED,
      title: `مشتری جدید: ${c.name || c.customerName || UNRECORDED}`,
      status: 'ثبت‌شده',
      severity: 'info',
      source: 'crm.customer',
    });
  }

  const seenCallKeys = new Set();
  const allCalls = [
    ...(Array.isArray(crmData.calls) ? crmData.calls : []),
    ...callsList,
  ];
  for (const cl of allCalls) {
    if (!cl || typeof cl !== 'object') continue;
    const clTs = parseAnyTs(cl.at ?? cl.ts ?? cl.createdAt, cl.date, cl.time || '12:00');
    if (!inRange(clTs)) continue;
    const key = cl.id ? `id:${cl.id}` : `${cl.phone || ''}|${cl.date || ''}|${cl.time || ''}|${cl.direction || ''}`;
    if (seenCallKeys.has(key)) continue;
    seenCallKeys.add(key);
    metrics.callsCount += 1;
    const dirLbl = cl.direction === 'outbound' ? 'تماس خروجی' : 'تماس ورودی';
    const resLbl = cl.missed ? 'بی‌پاسخ' : (cl.result || 'ثبت‌شده');
    pushEvent({
      ts: clTs,
      category: 'crm',
      actor: cl.extName || cl.op || cl.by || UNRECORDED,
      title: `${dirLbl}${cl.topic ? ` — ${cl.topic}` : ''}`,
      status: resLbl,
      severity: cl.missed ? 'warn' : 'info',
      source: 'crm.calls',
    });
  }

  // ۵) گزارش محلی تیم (auditLog)
  if (allowedCats.has('team')) {
    for (const lg of localAuditLog) {
      if (!lg || typeof lg !== 'object') continue;
      const lTs = parseAnyTs(lg.at ?? lg.ts, lg.date, lg.time || '12:00');
      if (!inRange(lTs)) continue;
      const text = lg.action || lg.message || lg.msg || lg.label || '';
      if (!text) continue;
      pushEvent({
        ts: lTs,
        category: 'team',
        actor: lg.by || lg.user || lg.actor || UNRECORDED,
        title: String(text),
        status: lg.status || 'ثبت‌شده',
        severity: /حذف|لغو|خطا/.test(String(text)) ? 'high' : 'info',
        source: 'local.auditLog',
      });
    }
  }

  // ۶) رخدادهای سرور (فقط مالک/مدیر)
  if (isOwner) {
    for (const srv of serverAuditItems) {
      if (!srv || typeof srv !== 'object') continue;
      const sTs = parseAnyTs(srv.at ?? srv.ts);
      if (!inRange(sTs)) continue;
      const meta = SERVER_EVENT_LABELS[srv.event] || { title: srv.event || 'رویداد سرور', cat: 'security', sev: 'info' };
      const targetStr = srv.target ? ` — ${srv.target}` : '';
      pushEvent({
        ts: sTs,
        category: meta.cat,
        actor: srv.actor || srv.role || UNRECORDED,
        title: `${meta.title}${targetStr}`,
        amount: Number.isFinite(Number(srv.detail?.amount)) ? Number(srv.detail.amount) : undefined,
        status: srv.status || 'ثبت‌شده',
        severity: meta.sev,
        source: 'server.audit',
      });
    }
  }

  events.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.title.localeCompare(b.title);
  });

  metrics.totalReceived = Money.roundMoney(metrics.totalReceived);
  metrics.totalPaid = Money.roundMoney(metrics.totalPaid);

  return { events, metrics };
}

function buildHighlights(events) {
  const score = (e) => {
    if (e.source === 'server.audit' && e.severity === 'high') return 1_000_000_000;
    if (e.severity === 'high' && /حذف|لغو|بازگشایی|ورود ناموفق|غیرمجاز|bounced/.test(`${e.title} ${e.status || ''}`)) {
      return 500_000_000 + (Number(e.amount) || 0);
    }
    if (e.severity === 'high') return 300_000_000 + (Number(e.amount) || 0);
    if (e.category === 'finance' && Number(e.amount) > 0) return Number(e.amount);
    if (e.severity === 'warn') return 1_000_000 + (Number(e.amount) || 0);
    return 0;
  };
  return events
    .filter((e) => score(e) > 0)
    .sort((a, b) => score(b) - score(a) || b.ts - a.ts)
    .slice(0, MAX_HIGHLIGHTS);
}

function buildActorSummary(events) {
  const map = new Map();
  for (const e of events) {
    const actor = e.actor || UNRECORDED;
    if (!map.has(actor)) {
      map.set(actor, {
        actor,
        total: 0,
        orders: 0,
        finance: 0,
        crm: 0,
        shipping: 0,
        team: 0,
        security: 0,
        totalAmount: 0,
      });
    }
    const row = map.get(actor);
    row.total += 1;
    if (row[e.category] !== undefined) row[e.category] += 1;
    if (Number.isFinite(Number(e.amount))) row.totalAmount += Money.roundMoney(Number(e.amount));
  }
  return [...map.values()].sort((a, b) => b.total - a.total || b.totalAmount - a.totalAmount);
}

function buildTimelineByCategory(events, allowedCats) {
  const groups = [];
  for (const cat of EVENT_CATEGORIES) {
    if (!allowedCats.has(cat.key)) continue;
    const catEvents = events
      .filter((e) => e.category === cat.key)
      .sort((a, b) => a.hour - b.hour || a.ts - b.ts);
    if (!catEvents.length) continue;
    const visible = catEvents.slice(0, MAX_TIMELINE_PER_CATEGORY);
    const overflowCount = Math.max(0, catEvents.length - visible.length);
    groups.push({
      category: cat.key,
      label: cat.label,
      total: catEvents.length,
      items: visible,
      overflowCount,
      overflowLabel: overflowCount > 0 ? `… و ${faNumber(overflowCount)} مورد دیگر` : '',
    });
  }
  return groups;
}

/**
 * تابع خالص ساخت داده گزارش رویدادها (بدون هیچ وابستگی به DOM یا شبکه)
 */
export function buildEventsReportData(range, role, inputs = {}) {
  const allowedCats = getAllowedCategories(role);
  const roleScope = normalizeRoleScope(role);
  const isOwner = roleScope === 'admin';
  const bounds = resolveRangeBounds(range);
  if (!bounds.startIso || !bounds.endIso || !Number.isFinite(bounds.startMs) || !Number.isFinite(bounds.endMs)) {
    throw new Error('بازه گزارش رویدادها معتبر نیست.');
  }

  const generatedAt = inputs.generatedAt || `${getTehranJalaliIso()} · ${getTehranTimeStr(Date.now())}`;
  const detailed = Boolean(inputs.detailed);

  if (!allowedCats.size) {
    return {
      allowed: false,
      brand: 'امپراطور چرم',
      title: 'گزارش رویدادهای سامانه',
      range: bounds,
      roleScope,
      generatedAt,
      isSingleDay: bounds.startIso === bounds.endIso,
      detailed: false,
      allowedCategories: [],
      auditWarning: '',
      events: [],
      categoryCounts: {},
      metrics: null,
      actorSummary: [],
      highlights: [],
      timelineByCategory: [],
      dailySeries: [],
      previousPeriod: null,
      detailedDays: [],
    };
  }

  const { events, metrics } = collectNormalizedEventsAndMetrics(bounds, allowedCats, { ...inputs, isOwner });

  const categoryCounts = {};
  for (const cat of EVENT_CATEGORIES) {
    if (allowedCats.has(cat.key)) categoryCounts[cat.key] = 0;
  }
  for (const e of events) {
    if (categoryCounts[e.category] !== undefined) categoryCounts[e.category] += 1;
  }

  // هشدار نبود لاگ حسابرسی سرور فقط برای مالک
  let auditWarning = '';
  if (isOwner) {
    const srvStatus = String(inputs.serverAuditStatus || '');
    const srvItems = Array.isArray(inputs.serverAuditItems) ? inputs.serverAuditItems : [];
    const todayIso = getTehranJalaliIso();
    const isOldRange = bounds.endIso < todayIso;
    if (srvStatus === 'error' || srvStatus === 'unavailable' || srvStatus === 'forbidden') {
      auditWarning = MISSING_AUDIT_WARNING;
    } else if (srvStatus === 'empty' && (isOldRange || srvItems.length === 0)) {
      auditWarning = MISSING_AUDIT_WARNING;
    } else if (!srvStatus && srvItems.length === 0 && isOldRange) {
      auditWarning = MISSING_AUDIT_WARNING;
    }
  }

  const isSingleDay = bounds.startIso === bounds.endIso;
  const actorSummary = buildActorSummary(events);
  const highlights = buildHighlights(events);
  const timelineByCategory = buildTimelineByCategory(events, allowedCats);

  let dailySeries = [];
  let previousPeriod = null;
  let detailedDays = [];

  if (!isSingleDay) {
    const days = listJalaliDays(bounds.startIso, bounds.endIso);
    const byDay = new Map();
    for (const d of days) {
      byDay.set(d, {
        dateIso: d,
        total: 0,
        orders: 0,
        finance: 0,
        crm: 0,
        shipping: 0,
        team: 0,
        security: 0,
        received: 0,
        paid: 0,
      });
    }
    for (const e of events) {
      const bucket = byDay.get(e.dateIso);
      if (!bucket) continue;
      bucket.total += 1;
      if (bucket[e.category] !== undefined) bucket[e.category] += 1;
      if (e.source === 'acc.cashTxns' && Number.isFinite(Number(e.amount)) && e.status !== 'حذف‌شده') {
        if (String(e.title).startsWith('دریافت')) bucket.received += Number(e.amount);
        else if (String(e.title).startsWith('پرداخت')) bucket.paid += Number(e.amount);
      }
    }
    dailySeries = [...byDay.values()];

    // محاسبه دوره قبل با همان طول برای مقایسه
    const spanDays = Math.max(1, days.length);
    const prevEndIso = shiftIsoByDays(bounds.startIso, -1);
    const prevStartIso = shiftIsoByDays(prevEndIso, -(spanDays - 1));
    const prevBounds = resolveRangeBounds({
      key: 'previous',
      label: 'دوره قبل',
      startIso: prevStartIso,
      endIso: prevEndIso,
    });
    const prevRes = collectNormalizedEventsAndMetrics(prevBounds, allowedCats, { ...inputs, isOwner });
    previousPeriod = {
      range: prevBounds,
      totalEvents: prevRes.events.length,
      metrics: prevRes.metrics,
      deltas: {
        events: events.length - prevRes.events.length,
        newOrders: metrics.newOrders - prevRes.metrics.newOrders,
        cancelledOrders: metrics.cancelledOrders - prevRes.metrics.cancelledOrders,
        totalReceived: Money.roundMoney(metrics.totalReceived - prevRes.metrics.totalReceived),
        totalPaid: Money.roundMoney(metrics.totalPaid - prevRes.metrics.totalPaid),
        newCustomers: metrics.newCustomers - prevRes.metrics.newCustomers,
        callsCount: metrics.callsCount - prevRes.metrics.callsCount,
      },
    };

    if (detailed) {
      // سقف جزئیات روزانه متناسب با سقف ۱۲ صفحه PDF
      const maxDetailDays = MAX_DETAILED_PDF_PAGES - 1;
      detailedDays = days.slice(0, maxDetailDays).map((d) => {
        const dayEvents = events.filter((e) => e.dateIso === d);
        return {
          dateIso: d,
          total: dayEvents.length,
          groups: buildTimelineByCategory(dayEvents, allowedCats),
        };
      });
    }
  }

  return {
    allowed: true,
    brand: 'امپراطور چرم',
    title: 'گزارش رویدادهای سامانه',
    range: bounds,
    roleScope,
    generatedAt,
    isSingleDay,
    detailed,
    allowedCategories: EVENT_CATEGORIES.filter((c) => allowedCats.has(c.key)),
    auditWarning,
    events,
    categoryCounts,
    metrics,
    actorSummary,
    highlights,
    timelineByCategory,
    dailySeries,
    previousPeriod,
    detailedDays,
  };
}

// --- رندر HTML آفلاین و امن ---

function formatDelta(val, isMoney = false) {
  const n = Number(val) || 0;
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  const abs = Math.abs(n);
  return isMoney ? `${sign}${fmtToman(abs)}` : `${sign}${faNumber(abs)}`;
}

function renderDailyChartHtml(dailySeries) {
  if (!Array.isArray(dailySeries) || !dailySeries.length) return '';
  const maxVal = Math.max(1, ...dailySeries.map((d) => d.total || 0));
  return `<div class="rpt-bar-chart" role="img" aria-label="نمودار روزانه رویدادها">
    ${dailySeries
      .map((d) => {
        const pct = Math.round(((d.total || 0) / maxVal) * 100);
        const dayLbl = String(d.dateIso || '').slice(5);
        return `<div class="rpt-bar-col">
          <span class="rpt-bar-val">${faNumber(d.total || 0)}</span>
          <div class="rpt-bar-track"><div class="rpt-bar-fill" style="height:${pct}%"></div></div>
          <span class="rpt-bar-lbl ltr">${esc(dayLbl)}</span>
        </div>`;
      })
      .join('')}
  </div>`;
}

export function renderEventsReportInnerHtml(data) {
  if (!data || !data.allowed) {
    return `<div class="rpt-doc" dir="rtl"><p class="rpt-empty-note">شما اجازه مشاهده گزارش رویدادها را ندارید.</p></div>`;
  }

  const m = data.metrics || {};
  const catCardsHtml = data.allowedCategories
    .map((c) => `<div class="rpt-kpi">
      <span class="rpt-kpi-lbl">${esc(c.label)}</span>
      <strong class="rpt-kpi-val">${fmtCount(data.categoryCounts[c.key] ?? 0)} رویداد</strong>
    </div>`)
    .join('');

  const keyMetricsList = [
    { label: 'سفارش جدید', value: fmtCount(m.newOrders) },
    { label: 'سفارش تأییدشده', value: fmtCount(m.approvedOrders) },
    { label: 'سفارش لغوشده', value: fmtCount(m.cancelledOrders) },
    { label: 'دریافتی', value: fmtToman(m.totalReceived) },
    { label: 'پرداختی', value: fmtToman(m.totalPaid) },
  ];
  if (data.roleScope === 'admin') {
    keyMetricsList.push({ label: 'مشتری جدید', value: fmtCount(m.newCustomers) });
    keyMetricsList.push({ label: 'تماس ثبت‌شده', value: fmtCount(m.callsCount) });
  }

  const warnHtml = data.auditWarning
    ? `<div class="rpt-warn" role="alert">⚠️ ${esc(data.auditWarning)}</div>`
    : '';

  const actorsHtml = data.actorSummary.length
    ? `<table class="rpt-tbl">
        <thead><tr>
          <th>همکار / منبع</th>
          <th class="num">کل رویداد</th>
          ${data.allowedCategories.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}
          <th class="num">جمع مبلغ</th>
        </tr></thead>
        <tbody>
          ${data.actorSummary
            .slice(0, 12)
            .map((a) => `<tr>
              <td>${esc(a.actor)}</td>
              <td class="num">${fmtCount(a.total)}</td>
              ${data.allowedCategories.map((c) => `<td class="num">${fmtCount(a[c.key] ?? 0)}</td>`).join('')}
              <td class="num">${a.totalAmount > 0 ? esc(fmtToman(a.totalAmount)) : UNRECORDED}</td>
            </tr>`)
            .join('')}
        </tbody>
      </table>`
    : '<p class="rpt-empty-note">موردی ثبت نشده است.</p>';

  const highlightsHtml = data.highlights.length
    ? `<table class="rpt-tbl">
        <thead><tr><th>ساعت</th><th>دسته</th><th>شرح</th><th>همکار</th><th class="num">مبلغ / وضعیت</th></tr></thead>
        <tbody>
          ${data.highlights
            .map((h) => `<tr>
              <td class="ltr nowrap">${esc(h.timeStr || UNRECORDED)}</td>
              <td>${esc(h.categoryLabel)}</td>
              <td>${esc(h.title)}</td>
              <td>${esc(h.actor)}</td>
              <td class="num">${h.amount !== undefined ? esc(fmtToman(h.amount)) : esc(h.status || UNRECORDED)}</td>
            </tr>`)
            .join('')}
        </tbody>
      </table>`
    : '<p class="rpt-empty-note">مورد مهم یا غیرعادی در این بازه ثبت نشده است.</p>';

  const page2Html = data.isSingleDay
    ? `<section class="rpt-sec rpt-page-break">
        <h2>خط زمانی رویدادها (به ترتیب ساعت و دسته)</h2>
        ${data.timelineByCategory.length
          ? data.timelineByCategory
              .map((g) => `<div class="rpt-tl-group">
                <h3>${esc(g.label)} (${fmtCount(g.total)})</h3>
                <table class="rpt-tbl">
                  <thead><tr><th>ساعت</th><th>شرح</th><th>همکار</th><th>وضعیت</th><th class="num">مبلغ</th></tr></thead>
                  <tbody>
                    ${g.items
                      .map((ev) => `<tr>
                        <td class="ltr nowrap">${esc(ev.timeStr || UNRECORDED)}</td>
                        <td>${esc(ev.title)}</td>
                        <td>${esc(ev.actor)}</td>
                        <td>${esc(ev.status || UNRECORDED)}</td>
                        <td class="num">${ev.amount !== undefined ? esc(fmtToman(ev.amount)) : '—'}</td>
                      </tr>`)
                      .join('')}
                    ${g.overflowCount > 0 ? `<tr class="rpt-subrow"><td colspan="5">${esc(g.overflowLabel)}</td></tr>` : ''}
                  </tbody>
                </table>
              </div>`)
              .join('')
          : '<p class="rpt-empty-note">هیچ رویدادی در این روز ثبت نشده است.</p>'}
      </section>`
    : `<section class="rpt-sec">
        <h2>نمودار روزانه و مقایسه با دوره قبل</h2>
        ${renderDailyChartHtml(data.dailySeries)}
        ${data.previousPeriod
          ? `<table class="rpt-tbl mt-1">
              <thead><tr><th>شاخص</th><th class="num">دوره فعلی</th><th class="num">دوره قبل</th><th class="num">تغییر</th></tr></thead>
              <tbody>
                <tr><td>کل رویدادها</td><td class="num">${fmtCount(data.events.length)}</td><td class="num">${fmtCount(data.previousPeriod.totalEvents)}</td><td class="num ltr">${esc(formatDelta(data.previousPeriod.deltas.events))}</td></tr>
                <tr><td>سفارش جدید</td><td class="num">${fmtCount(m.newOrders)}</td><td class="num">${fmtCount(data.previousPeriod.metrics.newOrders)}</td><td class="num ltr">${esc(formatDelta(data.previousPeriod.deltas.newOrders))}</td></tr>
                <tr><td>سفارش لغوشده</td><td class="num">${fmtCount(m.cancelledOrders)}</td><td class="num">${fmtCount(data.previousPeriod.metrics.cancelledOrders)}</td><td class="num ltr">${esc(formatDelta(data.previousPeriod.deltas.cancelledOrders))}</td></tr>
                <tr><td>دریافتی</td><td class="num">${esc(fmtToman(m.totalReceived))}</td><td class="num">${esc(fmtToman(data.previousPeriod.metrics.totalReceived))}</td><td class="num ltr">${esc(formatDelta(data.previousPeriod.deltas.totalReceived, true))}</td></tr>
                <tr><td>پرداختی</td><td class="num">${esc(fmtToman(m.totalPaid))}</td><td class="num">${esc(fmtToman(data.previousPeriod.metrics.totalPaid))}</td><td class="num ltr">${esc(formatDelta(data.previousPeriod.deltas.totalPaid, true))}</td></tr>
              </tbody>
            </table>`
          : ''}
      </section>
      <section class="rpt-sec">
        <h2>خلاصه روزانه (یک ردیف برای هر روز)</h2>
        <table class="rpt-tbl">
          <thead><tr>
            <th>تاریخ</th>
            <th class="num">کل</th>
            ${data.allowedCategories.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}
            <th class="num">دریافتی</th>
            <th class="num">پرداختی</th>
          </tr></thead>
          <tbody>
            ${data.dailySeries
              .map((d) => `<tr>
                <td class="ltr nowrap">${esc(d.dateIso)}</td>
                <td class="num">${fmtCount(d.total)}</td>
                ${data.allowedCategories.map((c) => `<td class="num">${fmtCount(d[c.key] ?? 0)}</td>`).join('')}
                <td class="num">${esc(fmtToman(d.received))}</td>
                <td class="num">${esc(fmtToman(d.paid))}</td>
              </tr>`)
              .join('')}
          </tbody>
        </table>
      </section>
      ${data.detailed && data.detailedDays.length
        ? data.detailedDays
            .map((dd) => `<section class="rpt-sec rpt-page-break">
              <h2>جزئیات روز ${esc(dd.dateIso)} (${fmtCount(dd.total)} رویداد)</h2>
              ${dd.groups.length
                ? dd.groups
                    .map((g) => `<div class="rpt-tl-group">
                      <h3>${esc(g.label)} (${fmtCount(g.total)})</h3>
                      <table class="rpt-tbl">
                        <thead><tr><th>ساعت</th><th>شرح</th><th>همکار</th><th>وضعیت</th><th class="num">مبلغ</th></tr></thead>
                        <tbody>
                          ${g.items
                            .map((ev) => `<tr>
                              <td class="ltr nowrap">${esc(ev.timeStr || UNRECORDED)}</td>
                              <td>${esc(ev.title)}</td>
                              <td>${esc(ev.actor)}</td>
                              <td>${esc(ev.status || UNRECORDED)}</td>
                              <td class="num">${ev.amount !== undefined ? esc(fmtToman(ev.amount)) : '—'}</td>
                            </tr>`)
                            .join('')}
                          ${g.overflowCount > 0 ? `<tr class="rpt-subrow"><td colspan="5">${esc(g.overflowLabel)}</td></tr>` : ''}
                        </tbody>
                      </table>
                    </div>`)
                    .join('')
                : '<p class="rpt-empty-note">رویدادی در این روز ثبت نشده است.</p>'}
            </section>`)
            .join('')
        : ''}`;

  return `
    <div class="rpt-doc" dir="rtl">
      <header class="rpt-header">
        <div>
          <h1>${esc(data.brand)}</h1>
          <p class="rpt-subtitle">${esc(data.title)} (${data.roleScope === 'accountant' ? 'نمای حسابدار: سفارش‌ها و مالی' : 'نمای کامل مدیر/مالک'})</p>
        </div>
        <div class="rpt-meta">
          <div>بازه: ${esc(data.range.label)}</div>
          <div class="ltr">${esc(data.range.startIso)} تا ${esc(data.range.endIso)}</div>
          <div>زمان ساخت: ${esc(data.generatedAt)}</div>
        </div>
      </header>
      ${warnHtml}
      <section class="rpt-sec">
        <h2>شمارنده دسته‌ها</h2>
        <div class="rpt-kpi-grid">${catCardsHtml}</div>
      </section>
      <section class="rpt-sec">
        <h2>اعداد کلیدی</h2>
        <div class="rpt-kpi-grid">
          ${keyMetricsList
            .map((k) => `<div class="rpt-kpi"><span class="rpt-kpi-lbl">${esc(k.label)}</span><strong class="rpt-kpi-val">${esc(k.value)}</strong></div>`)
            .join('')}
        </div>
      </section>
      <section class="rpt-sec">
        <h2>کارکرد هر همکار</h2>
        ${actorsHtml}
      </section>
      <section class="rpt-sec">
        <h2>موارد مهم (حداکثر ۸ مورد)</h2>
        ${highlightsHtml}
      </section>
      ${page2Html}
      <footer class="rpt-footer">
        <span>ساخته‌شده به‌صورت محلی در سامانه ${esc(data.brand)} · واحد مبالغ: تومان · فاقد توکن و اطلاعات حساس</span>
      </footer>
    </div>
  `;
}

export function buildStandaloneEventsReportHtml(data) {
  const inner = renderEventsReportInnerHtml(data);
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(data.title)} — ${esc(data.range.startIso)} تا ${esc(data.range.endIso)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 10mm 14mm 10mm;
    @bottom-center {
      content: "صفحه " counter(page) " از " counter(pages);
      font-family: 'Vazirmatn', Tahoma, sans-serif;
      font-size: 9pt;
      color: #5b4d4f;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #f5f2ed; color: #1f1619; font-family: 'Vazirmatn', Tahoma, system-ui, sans-serif; font-size: 11px; line-height: 1.5; direction: rtl; }
  .rpt-doc { max-width: 210mm; margin: 0 auto; background: #ffffff; padding: 12mm 10mm; border-radius: 6px; }
  .rpt-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding-bottom: 10px; margin-bottom: 12px; border-bottom: 2px solid #54061a; }
  .rpt-header h1 { margin: 0; font-size: 19px; color: #54061a; }
  .rpt-subtitle { margin: 2px 0 0; font-size: 11.5px; color: #6b5358; }
  .rpt-meta { text-align: left; font-size: 9.5px; color: #4e4346; }
  .rpt-warn { background: #fff3cd; border: 1px solid #e0b84e; color: #664d03; padding: 8px 10px; border-radius: 4px; margin: 10px 0; font-weight: 700; }
  .rpt-sec { margin-top: 12px; }
  .rpt-sec h2 { margin: 0 0 6px; font-size: 12.5px; color: #54061a; border-right: 3px solid #c9a14e; padding-right: 8px; }
  .rpt-tl-group h3 { margin: 8px 0 4px; font-size: 11px; color: #54061a; }
  .rpt-kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .rpt-kpi { border: 1px solid #dfd3c3; border-radius: 5px; padding: 6px 8px; background: #fbf8f3; break-inside: avoid; }
  .rpt-kpi-lbl { display: block; font-size: 9.5px; color: #6b5358; }
  .rpt-kpi-val { display: block; font-size: 11.5px; color: #1f1619; margin-top: 2px; }
  .rpt-tbl { width: 100%; border-collapse: collapse; font-size: 9.5px; }
  .rpt-tbl thead { display: table-header-group; }
  .rpt-tbl th, .rpt-tbl td { border: 1px solid #d9cec0; padding: 4px 5px; text-align: right; vertical-align: top; }
  .rpt-tbl th { background: #54061a; color: #fffdf8; font-weight: 700; }
  .rpt-tbl tr { break-inside: avoid; page-break-inside: avoid; }
  .rpt-subrow td { background: #f8f2e8; font-weight: 700; text-align: center; }
  .rpt-bar-chart { display: flex; align-items: flex-end; gap: 4px; height: 110px; padding: 8px; background: #fbf8f3; border: 1px solid #dfd3c3; border-radius: 5px; margin-bottom: 8px; }
  .rpt-bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; justify-content: flex-end; }
  .rpt-bar-track { width: 100%; flex: 1; display: flex; align-items: flex-end; }
  .rpt-bar-fill { width: 100%; background: #54061a; border-radius: 2px 2px 0 0; min-height: 2px; }
  .rpt-bar-val { font-size: 8px; color: #4e4346; }
  .rpt-bar-lbl { font-size: 8px; color: #6b5358; margin-top: 2px; }
  .num { text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ltr { direction: ltr; text-align: left; }
  .nowrap { white-space: nowrap; }
  .mt-1 { margin-top: 8px; }
  .rpt-empty-note { text-align: center; color: #7a6b6e; padding: 8px; }
  .rpt-footer { margin-top: 14px; padding-top: 6px; border-top: 1px solid #dfd3c3; font-size: 9px; color: #7a6b6e; text-align: center; }
  .rpt-page-break { break-before: page; page-break-before: always; }
  @media print {
    body { background: #ffffff; padding: 0; }
    .rpt-doc { max-width: none; padding: 0; border-radius: 0; }
  }
</style>
</head>
<body>
${inner}
</body>
</html>`;
}

// --- تولید PDF واقعی با Vazirmatn و pdfExportService ---

export async function ensureVazirmatnFontReady() {
  if (typeof document === 'undefined' || !document.fonts) return false;
  try {
    const hasLoaded = [...document.fonts].some(
      (f) => f.family.replace(/["']/g, '') === 'Vazirmatn' && f.status === 'loaded'
    );
    if (!hasLoaded && typeof FontFace === 'function') {
      const arabicUrl = new URL('../../assets/fonts/vazirmatn-arabic.woff2', import.meta.url).href;
      const latinUrl = new URL('../../assets/fonts/vazirmatn-latin.woff2', import.meta.url).href;
      const fAr = new FontFace('Vazirmatn', `url(${arabicUrl}) format('woff2')`, { weight: '400 700' });
      const fLa = new FontFace('Vazirmatn', `url(${latinUrl}) format('woff2')`, { weight: '400 700' });
      const settled = await Promise.allSettled([fAr.load(), fLa.load()]);
      for (const s of settled) {
        if (s.status === 'fulfilled') document.fonts.add(s.value);
      }
    }
    await document.fonts.ready;
    return true;
  } catch {
    return false;
  }
}

export function buildEventsReportPdfRows(data) {
  const rows = [];
  if (!data?.allowed) {
    rows.push({ text: 'شما اجازه مشاهده این گزارش را ندارید.', warn: true });
    return rows;
  }
  if (data.auditWarning) {
    rows.push({ text: `هشدار: ${data.auditWarning}`, warn: true });
  }

  // صفحه ۱: کارت‌های دسته‌ها + اعداد کلیدی + کارکرد همکار + ۸ مورد مهم
  rows.push({
    kpiCards: data.allowedCategories.map((c) => ({
      label: c.label,
      value: `${fmtCount(data.categoryCounts[c.key] ?? 0)} رویداد`,
    })),
    cols: Math.min(4, Math.max(2, data.allowedCategories.length)),
  });

  const m = data.metrics || {};
  const metricCards = [
    { label: 'سفارش جدید', value: fmtCount(m.newOrders) },
    { label: 'تأییدشده', value: fmtCount(m.approvedOrders) },
    { label: 'لغوشده', value: fmtCount(m.cancelledOrders), tone: m.cancelledOrders > 0 ? 'bad' : '' },
    { label: 'دریافتی', value: fmtToman(m.totalReceived), tone: 'ok' },
    { label: 'پرداختی', value: fmtToman(m.totalPaid) },
  ];
  if (data.roleScope === 'admin') {
    metricCards.push({ label: 'مشتری جدید', value: fmtCount(m.newCustomers) });
    metricCards.push({ label: 'تماس ثبت‌شده', value: fmtCount(m.callsCount) });
  }
  rows.push({ kpiCards: metricCards, cols: 4 });

  if (data.isSingleDay) {
    rows.push({ text: 'کارکرد هر همکار', heading: true, divider: true });
    const topActors = data.actorSummary.slice(0, 6);
    if (topActors.length) {
      for (const a of topActors) {
        const amtTxt = a.totalAmount > 0 ? ` | مبلغ: ${fmtToman(a.totalAmount)}` : '';
        rows.push({ text: `${a.actor}: ${fmtCount(a.total)} رویداد${amtTxt}` });
      }
    } else {
      rows.push({ text: 'موردی ثبت نشده است.', muted: true });
    }

    rows.push({ text: `موارد مهم (حداکثر ${faNumber(MAX_HIGHLIGHTS)} مورد)`, heading: true, divider: true });
    if (data.highlights.length) {
      for (const h of data.highlights.slice(0, MAX_HIGHLIGHTS)) {
        const tail = h.amount !== undefined ? fmtToman(h.amount) : (h.status || UNRECORDED);
        rows.push({ text: `[${h.timeStr}] ${h.categoryLabel} — ${h.title} (${h.actor}) | ${tail}` });
      }
    } else {
      rows.push({ text: 'مورد مهم یا غیرعادی ثبت نشده است.', muted: true });
    }

    // صفحه ۲: خط زمانی مرتب‌شده بر اساس ساعت و دسته
    rows.push({ pageBreak: true });
    rows.push({ text: 'خط زمانی رویدادها (به ترتیب ساعت و دسته)', heading: true });
    if (data.timelineByCategory.length) {
      for (const g of data.timelineByCategory) {
        rows.push({ text: `${g.label} (${fmtCount(g.total)})`, heading: true, divider: true });
        for (const ev of g.items.slice(0, MAX_TIMELINE_PER_CATEGORY)) {
          const tail = ev.amount !== undefined ? ` | ${fmtToman(ev.amount)}` : '';
          rows.push({ text: `${ev.timeStr} | ${ev.title} (${ev.actor}) — ${ev.status || UNRECORDED}${tail}` });
        }
        if (g.overflowCount > 0) {
          rows.push({ text: g.overflowLabel, muted: true });
        }
      }
    } else {
      rows.push({ text: 'هیچ رویدادی در این روز ثبت نشده است.', muted: true });
    }
  } else {
    rows.push({ text: 'نمودار روزانه رویدادها', heading: true, divider: true });
    rows.push({
      barChart: data.dailySeries.map((d) => ({
        label: String(d.dateIso || '').slice(5),
        value: d.total || 0,
      })),
    });
    if (data.previousPeriod) {
      const p = data.previousPeriod;
      rows.push({ text: `مقایسه با دوره قبل (${p.range.startIso} تا ${p.range.endIso})`, heading: true, divider: true });
      rows.push({ text: `کل رویدادها: ${fmtCount(data.events.length)} (دوره قبل: ${fmtCount(p.totalEvents)} | تغییر: ${formatDelta(p.deltas.events)})` });
      rows.push({ text: `سفارش جدید: ${fmtCount(m.newOrders)} (تغییر: ${formatDelta(p.deltas.newOrders)}) | لغوشده: ${fmtCount(m.cancelledOrders)} (تغییر: ${formatDelta(p.deltas.cancelledOrders)})` });
      rows.push({ text: `دریافتی: ${fmtToman(m.totalReceived)} (تغییر: ${formatDelta(p.deltas.totalReceived, true)}) | پرداختی: ${fmtToman(m.totalPaid)} (تغییر: ${formatDelta(p.deltas.totalPaid, true)})` });
    }
    rows.push({ text: 'خلاصه روزانه (یک ردیف برای هر روز)', heading: true, divider: true });
    for (const d of data.dailySeries) {
      rows.push({ text: `${d.dateIso} | کل: ${fmtCount(d.total)} | سفارش: ${fmtCount(d.orders)} | مالی: ${fmtCount(d.finance)} | دریافتی: ${fmtToman(d.received)} | پرداختی: ${fmtToman(d.paid)}` });
    }
    if (data.detailed && data.detailedDays.length) {
      for (const dd of data.detailedDays) {
        rows.push({ pageBreak: true });
        rows.push({ text: `جزئیات روز ${dd.dateIso} (${fmtCount(dd.total)} رویداد)`, heading: true });
        for (const g of dd.groups) {
          rows.push({ text: `${g.label} (${fmtCount(g.total)})`, heading: true, divider: true });
          for (const ev of g.items.slice(0, MAX_TIMELINE_PER_CATEGORY)) {
            rows.push({ text: `${ev.timeStr} | ${ev.title} (${ev.actor})` });
          }
          if (g.overflowCount > 0) rows.push({ text: g.overflowLabel, muted: true });
        }
      }
    }
  }

  return rows;
}

export async function generateEventsReportPdfBytes(data) {
  await ensureVazirmatnFontReady();
  const { generatePersianPdfBytes } = await import('../services/pdfExportService.js');
  const maxPages = data.isSingleDay ? 2 : (data.detailed ? MAX_DETAILED_PDF_PAGES : 4);
  return generatePersianPdfBytes({
    title: `${data.brand} — ${data.title}`,
    subtitle: `${data.range.label}: ${data.range.startIso} تا ${data.range.endIso}`,
    rows: buildEventsReportPdfRows(data),
    footer: `زمان ساخت: ${data.generatedAt} · واحد: تومان · فاقد توکن و اطلاعات حساس`,
    compact: true,
    maxPages,
  });
}

// --- خروجی JSON به همراه sha256 ---

async function computeSha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function buildEventsReportJsonExport(data) {
  const cleanEvents = (Array.isArray(data?.events) ? data.events : []).map((ev) => scrubObject({
    ts: ev.ts,
    dateIso: ev.dateIso,
    timeStr: ev.timeStr,
    category: ev.category,
    categoryLabel: ev.categoryLabel,
    actor: ev.actor,
    title: ev.title,
    ...(ev.amount !== undefined ? { amount: ev.amount } : {}),
    ...(ev.status !== undefined ? { status: ev.status } : {}),
    severity: ev.severity,
  }));

  const payload = {
    schema: EVENTS_REPORT_SCHEMA,
    generatedAt: data?.generatedAt || `${getTehranJalaliIso()} · ${getTehranTimeStr(Date.now())}`,
    range: {
      key: data?.range?.key || 'custom',
      label: data?.range?.label || '',
      startIso: data?.range?.startIso || '',
      endIso: data?.range?.endIso || '',
      startMs: data?.range?.startMs ?? null,
      endMs: data?.range?.endMs ?? null,
      timezone: TEHRAN_TZ,
    },
    roleScope: data?.roleScope || 'restricted',
    ...(data?.auditWarning ? { warning: data.auditWarning } : {}),
    summary: {
      totalEvents: cleanEvents.length,
      categoryCounts: scrubObject(data?.categoryCounts || {}),
      metrics: scrubObject(data?.metrics || null),
    },
    events: cleanEvents,
  };

  const canonical = JSON.stringify(payload);
  const sha256 = await computeSha256Hex(canonical);
  return { ...payload, sha256 };
}
