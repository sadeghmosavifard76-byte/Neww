/**
 * هسته کلاینت گردش‌کار ۹‌مرحله‌ای سفارش‌ها («بسته‌بندی و ارسال» هوشمند)
 * بدون وابستگی خارجی؛ تمام درخواست‌ها با Bearer توکن نشست در حافظه ارسال می‌شوند.
 */

import { sessionStore, safeUrl } from './security.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

let boundWorkflowStore = null;

export function setWorkflowApiStore(store) {
  boundWorkflowStore = store || null;
}

function buildWorkflowUrl(path, store = boundWorkflowStore) {
  const raw = String(path || '');
  const base = resolveServerApiBase(store);
  if (raw.startsWith('/api/v1/')) {
    return `${base}${raw.slice('/api/v1'.length)}`;
  }
  if (raw.startsWith('/')) {
    return `${base}${raw}`;
  }
  return `${base}/${raw}`;
}

export const WORKFLOW_STAGES = Object.freeze({
  on_hold_deposit: Object.freeze({ key: 'on_hold_deposit', label: 'کنارگذاشته / منتظر تسویه', tab: 'review', tone: 'gold', order: 0 }),
  awaiting_warehouse: Object.freeze({ key: 'awaiting_warehouse', label: 'منتظر بررسی انبار', tab: 'review', tone: 'warn', order: 1 }),
  awaiting_accounting_review: Object.freeze({ key: 'awaiting_accounting_review', label: 'در انتظار تأیید مالی', tab: 'review', tone: 'gold', order: 2 }),
  ready_to_pack: Object.freeze({ key: 'ready_to_pack', label: 'صف بسته‌بندی و ارسال', tab: 'pack', tone: 'info', order: 3 }),
  with_seller: Object.freeze({ key: 'with_seller', label: 'نزد فروشنده', tab: 'reply', tone: 'bad', order: 4 }),
  awaiting_seller_reply: Object.freeze({ key: 'awaiting_seller_reply', label: 'منتظر پاسخ فروشنده', tab: 'reply', tone: 'warn', order: 5 }),
  pending_accounting_approval: Object.freeze({ key: 'pending_accounting_approval', label: 'منتظر تأیید حسابدار (تغییر/لغو)', tab: 'review', tone: 'gold', order: 6 }),
  awaiting_warehouse_recheck: Object.freeze({ key: 'awaiting_warehouse_recheck', label: 'منتظر بررسی مجدد انبار', tab: 'review', tone: 'info', order: 7 }),
  shipped_awaiting_close: Object.freeze({ key: 'shipped_awaiting_close', label: 'ارسال‌شده / پیگیری پس از فروش', tab: 'shipped', tone: 'ok', order: 8 }),
  closed: Object.freeze({ key: 'closed', label: 'بسته‌شده', tab: 'shipped', tone: 'muted', order: 9 }),
});

export const STAGE_ACCESS_LABELS = Object.freeze({
  stage_0_create: 'مرحله ۰: ثبت و پیگیری سفارش',
  stage_1_warehouse: 'مرحله ۱: بررسی موجودی انبار',
  stage_2_accounting: 'مرحله ۲: بررسی و تأیید مالی',
  stage_3_shipping: 'مرحله ۳: بسته‌بندی و ارسال',
  stage_3_post_address: 'مرحله ۳: ثبت آدرس پستی',
  stage_4_after_sales: 'مرحله ۴: پیگیری پس از فروش و تعویض',
});

export const AUTOCLOSE_SCOPE_LABELS = Object.freeze({
  current_year: 'فقط سفارش‌های ارسال‌کامل سال جاری (۱۴۰۵)',
  post_rollout: 'فقط سفارش‌هایی که بعد از این تغییر ارسال شوند',
  all_years: 'همه سال‌ها (ارسال کامل بدون لغو/تعویض)',
  since_date: 'از تاریخ شمسی دلخواه به بعد',
});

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

export const SLA_LABELS = Object.freeze({
  awaiting_warehouse: 'منتظر بررسی انبار (ساعت)',
  awaiting_accounting_review: 'در انتظار تأیید مالی (ساعت)',
  with_seller: 'نزد فروشنده (ساعت)',
  awaiting_seller_reply: 'منتظر پاسخ فروشنده (ساعت)',
  pending_accounting_approval: 'منتظر تأیید حسابدار — تغییر/لغو (ساعت)',
  awaiting_warehouse_recheck: 'بررسی مجدد انبار (ساعت)',
  shipped_awaiting_close: 'ارسال‌شده تا بستن نهایی (ساعت)',
});

export const ACTION_LABELS = Object.freeze({
  order_created: 'ثبت سفارش جدید',
  hold_deposit: 'کنارگذاشتن برای تسویه (بیعانه)',
  release_deposit_hold: 'تکمیل تسویه → ارسال به انبار',
  warehouse_approve: 'تأیید انبار → در انتظار تأیید مالی',
  warehouse_reject: 'عدم تأیید انبار → نزد فروشنده',
  warehouse_note: 'یادداشت / تأخیر انبار → منتظر پاسخ فروشنده',
  accountant_verify_order: 'تأیید مالی → صف بسته‌بندی و ارسال',
  seller_reply: 'پاسخ فروشنده',
  seller_propose_change: 'پیشنهاد جایگزینی / اختلاف قیمت → منتظر تأیید حسابدار',
  seller_request_cancel: 'درخواست لغو سفارش → منتظر تأیید حسابدار',
  accountant_approve: 'تأیید تغییر / لغو توسط حسابدار',
  accountant_return: 'برگشت به فروشنده توسط حسابدار',
  dispatch_ship: 'ثبت ارسال / بارنامه',
  accountant_close: 'بستن نهایی پرونده',
  auto_close: 'بستن خودکار توسط سیستم',
  reopen_order: 'بازگشایی پرونده بسته‌شده',
  after_sales_update: 'ثبت نتیجه پیگیری / رضایت مشتری',
  exchange_request: 'ثبت درخواست تعویض',
  exchange_warehouse_check: 'بررسی انبار برای تعویض',
  exchange_accounting_approve: 'تأیید مالی مابه‌التفاوت تعویض',
  exchange_reship: 'ثبت بارکد ارسال مجدد تعویض',
  reassign_owner: 'تغییر فروشنده مسئول',
  takeover_request: 'درخواست پیگیری («من پیگیری می‌کنم»)',
  takeover_approved: 'تأیید واگذاری مسئولیت',
  takeover_rejected: 'رد درخواست پیگیری',
  add_note: 'یادداشت پرونده',
});

export const ROLE_LABELS_FA = Object.freeze({
  admin: 'مدیر',
  accountant: 'حسابدار',
  packer: 'مسئول انبار/بسته‌بندی',
  seller: 'فروشنده',
  viewer: 'مشاهده‌گر',
});

export const ATTACHMENT_KIND_LABELS = Object.freeze({
  product_photo: 'عکس محصول',
  payment_receipt: 'رسید پرداخت',
  invoice: 'فاکتور',
  freight_receipt: 'رسید بارنامه/ارسال',
  delivery_proof: 'تأیید تحویل',
});

/** رابط آماده برای اتصال آینده به سرویس پیامک خودکار (فعلاً غیرفعال — «به‌زودی») */
export const smsProviderAdapter = Object.freeze({
  enabled: false,
  providerName: 'به‌زودی',
  async sendSms(/* { phone, text, orderId } */) {
    return { ok: false, error: 'ارسال خودکار پیامک هنوز فعال نشده است (به‌زودی).' };
  },
});

export function resolveClientWorkflowRole(roleState) {
  if (!roleState || typeof roleState !== 'object') return 'guest';
  const r = String(roleState.role || '').trim().toLowerCase();
  if (r === 'admin' || roleState.isAdmin || roleState.permissions?.includes?.('*')) return 'admin';
  if (r === 'accountant') return 'accountant';
  if (r === 'packer' || String(roleState.roleKey || '').trim().toLowerCase() === 'packer') return 'packer';
  if (r === 'viewer') return 'viewer';
  if (r === 'staff' || r === 'operator') return 'seller';
  return 'guest';
}

export function isClientPackerRole(roleState) {
  return resolveClientWorkflowRole(roleState) === 'packer';
}

export function deriveWorkflowStage(order) {
  if (!order || typeof order !== 'object') return 'awaiting_warehouse';
  const cur = order.workflow?.stage;
  if (cur && WORKFLOW_STAGES[cur]) return cur;
  if (order.archived || order.status === 'cancelled' || order.status === 'delivered') return 'closed';
  if (
    order.shipStatus === 'shipped' ||
    order.status === 'shipped' ||
    Boolean(order.barcode || order.parcel?.barcode)
  ) {
    return 'shipped_awaiting_close';
  }
  if (order.packed || order.status === 'packing') return 'ready_to_pack';
  return 'awaiting_warehouse';
}

export function getWorkflowTabForOrder(order) {
  const stage = deriveWorkflowStage(order);
  return WORKFLOW_STAGES[stage]?.tab || 'review';
}

export function formatDurationHoursFa(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h < 0) return '—';
  if (h < 1) return `${Math.max(1, Math.round(h * 60)).toLocaleString('fa-IR')} دقیقه`;
  if (h < 24) return `${Math.round(h).toLocaleString('fa-IR')} ساعت`;
  let days = Math.floor(h / 24);
  let rem = Math.round(h % 24);
  if (rem === 24) {
    days += 1;
    rem = 0;
  }
  return rem > 0
    ? `${days.toLocaleString('fa-IR')} روز و ${rem.toLocaleString('fa-IR')} ساعت`
    : `${days.toLocaleString('fa-IR')} روز`;
}

export function computeClientOverdueInfo(order, slaConfig = DEFAULT_SLA_CONFIG, now = Date.now()) {
  const stage = deriveWorkflowStage(order);
  if (stage === 'closed' || stage === 'ready_to_pack' || stage === 'on_hold_deposit' || stage === 'shipped_awaiting_close') {
    return { overdue: false, ageHours: 0, limitHours: 0 };
  }
  const entered = Number(order?.workflow?.stageEnteredAt || order?.updatedAt || order?.createdAt || now);
  const ageHours = Math.max(0, (now - entered) / 3600_000);
  const limitHours = Number(slaConfig?.[stage]) || DEFAULT_SLA_CONFIG[stage] || 24;
  return {
    overdue: ageHours > limitHours,
    ageHours: Math.round(ageHours * 10) / 10,
    limitHours,
  };
}

/** متن آماده برای ارسال دستی واتساپ/پیامک (بدون لینک عمومی عکس) */
export function buildCustomerFollowupText(order, { reason = '', note = '', followUpDate = '' } = {}) {
  const name = String(order?.customerName || 'مشتری گرامی').trim();
  const product = String(order?.product || 'سفارش شما').trim();
  const code = order?.oc || order?.code ? `#${order.oc || order.code}` : '';
  const parts = [
    `سلام ${name} عزیز، از فروشگاه امپراطور چرم پیام می‌دهیم.`,
    `در خصوص سفارش ${code} (${product}):`,
  ];
  if (reason) parts.push(`موضوع: ${reason}`);
  if (note) parts.push(note);
  if (followUpDate) parts.push(`زمان پیگیری/ارسال پیشنهادی: ${followUpDate}`);
  parts.push('لطفاً نتیجه و نظر خود را برای ما ارسال بفرمایید. سپاس از همراهی شما.');
  return parts.join('\n');
}

export function buildWhatsappHref(phone, text) {
  const digits = String(phone || '').replace(/\D+/g, '');
  if (!digits || digits.length < 10) return '#';
  const intl = digits.startsWith('98')
    ? digits
    : digits.startsWith('0')
      ? `98${digits.slice(1)}`
      : `98${digits}`;
  return safeUrl(`https://wa.me/${intl}?text=${encodeURIComponent(String(text || ''))}`);
}

export function buildSmsHref(phone, text) {
  const digits = String(phone || '').replace(/\D+/g, '');
  if (!digits || digits.length < 10) return '#';
  return safeUrl(`sms:${digits}?body=${encodeURIComponent(String(text || ''))}`);
}

function getAuthHeaders(extra = {}) {
  const tok = sessionStore.getToken();
  return {
    'X-Requested-With': 'EmperorLeatherApp',
    ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
    ...extra,
  };
}

async function apiJson(path, { method = 'GET', body, store = boundWorkflowStore } = {}) {
  const headers = getAuthHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {});
  const res = await fetch(buildWorkflowUrl(path, store), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, data: json };
}

export const workflowApi = Object.freeze({
  getOverview: (store) => apiJson('/api/v1/workflow/overview', { store }),
  getMyTasks: (store) => apiJson('/api/v1/workflow/my-tasks', { store }),
  getBroadcasts: (store) => apiJson('/api/v1/workflow/broadcasts', { store }),
  getOrder: (orderId, store) => apiJson(`/api/v1/workflow/orders/${encodeURIComponent(orderId)}`, { store }),
  transition: (orderId, payload, store) =>
    apiJson(`/api/v1/workflow/orders/${encodeURIComponent(orderId)}/transition`, {
      method: 'POST',
      body: payload,
      store,
    }),
  requestTakeover: (orderId, note = '', store) =>
    apiJson(`/api/v1/workflow/orders/${encodeURIComponent(orderId)}/takeover-request`, {
      method: 'POST',
      body: { note },
      store,
    }),
  decideTakeover: (orderId, approve, note = '', store) =>
    apiJson(`/api/v1/workflow/orders/${encodeURIComponent(orderId)}/takeover-decide`, {
      method: 'POST',
      body: { approve: Boolean(approve), note },
      store,
    }),
  uploadAttachment: ({ orderId, kind, fileName, dataBase64, hideFromPacker = false }, store) =>
    apiJson('/api/v1/workflow/attachments', {
      method: 'POST',
      body: { orderId, kind, fileName, dataBase64, hideFromPacker: Boolean(hideFromPacker) },
      store,
    }),
  getSettings: (store) => apiJson('/api/v1/workflow/settings', { store }),
  saveSettings: (payload, store) =>
    apiJson('/api/v1/workflow/settings', {
      method: 'PUT',
      body: payload && (payload.sla || payload.autoClose || payload.reminders || payload.stageAccess)
        ? payload
        : { sla: payload },
      store,
    }),
  async fetchAttachmentBlob(url, store = boundWorkflowStore) {
    if (!url || !String(url).startsWith('/api/v1/workflow/attachments/')) {
      throw new Error('مسیر پیوست نامعتبر است.');
    }
    const res = await fetch(buildWorkflowUrl(url, store), { headers: getAuthHeaders() });
    if (!res.ok) throw new Error('دریافت فایل ممکن نشد.');
    return res.blob();
  },
});

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('خواندن فایل ناموفق بود.'));
    reader.readAsDataURL(file);
  });
}
