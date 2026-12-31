/**
 * سرویس کلاینت آمادست (فقط ظاهر/ارتباط با API سرور با توکن نشست در حافظه)
 * - هیچ توکن یا کلید API در کلاینت ذخیره یا چاپ نمی‌شود.
 * - تمام درخواست‌ها با هدر Authorization (توکن ورود از sessionStore) ارسال می‌شوند.
 */

import { sessionStore } from '../core/security.js';
import { formatCodeFa } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

export const AMADAST_STATUS_META = Object.freeze({
  sent: Object.freeze({ key: 'sent', label: 'ارسال‌شده', tone: 'info' }),
  tracked: Object.freeze({ key: 'tracked', label: 'کد رهگیری ثبت شد', tone: 'ok' }),
  invalid: Object.freeze({ key: 'invalid', label: 'اطلاعات ناقص است', tone: 'warn' }),
  error: Object.freeze({ key: 'error', label: 'خطا در ارسال به آمادست', tone: 'bad' }),
});

const SELLER_APPROVED_STAGES = new Set([
  'awaiting_warehouse',
  'awaiting_accounting_review',
  'ready_to_pack',
  'awaiting_warehouse_recheck',
  'shipped_awaiting_close',
  'closed',
]);

const NOT_APPROVED_STAGES = new Set([
  'on_hold_deposit',
  'with_seller',
  'awaiting_seller_reply',
  'pending_accounting_approval',
]);

/** بررسی اینکه آیا سفارش توسط فروشنده تأیید شده است یا خیر */
export function isOrderSellerApproved(order) {
  if (!order || typeof order !== 'object') return false;
  if (order.archived) return false;
  const st = String(order.status || '').trim().toLowerCase();
  if (st === 'cancelled' || st === 'canceled' || st === 'rejected' || st === 'draft') return false;
  if (order.sellerApproved === false) return false;

  const wfStage = String(order.workflow?.stage || '').trim();
  if (wfStage) {
    if (NOT_APPROVED_STAGES.has(wfStage)) return false;
    if (SELLER_APPROVED_STAGES.has(wfStage)) return true;
  }

  if (order.sellerApproved === true || Boolean(order.approvedAt)) return true;
  if (order.src === 'link' || Boolean(order.link_id)) return true;
  if (st === 'shipped' || st === 'delivered' || st === 'approved') return true;
  const ws = String(order.ws || '').trim().toLowerCase();
  if (ws === 'sent' || ws === 'transit' || ws === 'partial') return true;
  return false;
}

/** دکمه «ارسال به آمادست» فقط وقتی configured=true باشد، سفارش تایید فروشنده داشته باشد و order.amadast.id نباشد */
export function canSendOrderToAmadast(order, configured) {
  if (!configured) return false;
  if (!order || !String(order.id || '').trim()) return false;
  if (String(order.amadast?.id || '').trim()) return false;
  return isOrderSellerApproved(order);
}

/** استخراج فهرست یکتای خطاهای فارسی از پاسخ سرور یا رکورد آمادست */
export function normalizeAmadastErrors(payload) {
  const out = [];
  const seen = new Set();
  const add = (val) => {
    const s = String(val ?? '').trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  if (Array.isArray(payload?.errors)) {
    for (const item of payload.errors) {
      if (item && typeof item === 'object') add(item.message || item.error || item.label);
      else add(item);
    }
  }
  if (!out.length && typeof payload?.error === 'string') add(payload.error);
  return out;
}

/** تبدیل فیلد order.amadast به مدل نمایشی فارسی */
export function getAmadastStatusView(amadast) {
  if (!amadast || typeof amadast !== 'object') return null;
  const rawStatus = String(amadast.status || '').trim().toLowerCase();
  const id = String(amadast.id || '').trim();
  const trackingCode = String(
    amadast.courierTrackingCode || amadast.trackingCode || amadast.postCode || amadast.barcode || ''
  ).trim();
  const courierName = String(
    amadast.courierName || amadast.courier || amadast.carrierName || amadast.carrier || ''
  ).trim();
  const errors = normalizeAmadastErrors(amadast);

  let key = rawStatus;
  if (!AMADAST_STATUS_META[key]) {
    if (trackingCode) key = 'tracked';
    else if (errors.length) key = 'invalid';
    else if (id) key = 'sent';
    else return null;
  }

  const meta = AMADAST_STATUS_META[key];
  return {
    key,
    label: meta.label,
    tone: meta.tone,
    id,
    sentAt: amadast.sentAt || null,
    trackingCode,
    courierName,
    errors,
  };
}

/** متن استاندارد اعلان زنده برای رویداد kind: 'amadast_tracking' */
export function formatAmadastTrackingNotification(event) {
  const rawCode = event?.oc ?? event?.orderCode ?? event?.code ?? event?.orderNumber ?? event?.orderId ?? '';
  const codeStr = String(rawCode || '').trim();
  const displayCode = codeStr
    ? (/^\d+$/.test(codeStr) ? formatCodeFa(codeStr) : codeStr)
    : 'نامشخص';
  return `کد رهگیری سفارش ${displayCode} ثبت شد`;
}

function getAuthHeaders(extra = {}) {
  const token = sessionStore.getToken?.() || '';
  return {
    'X-Requested-With': 'EmperorLeatherApp',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

/** سازنده کلاینت آمادست (قابل تزریق fetch برای تست ساختگی) */
export function createAmadastClient({ store = null, fetchFn = globalThis.fetch, getBaseUrl } = {}) {
  const baseUrl = () => {
    if (typeof getBaseUrl === 'function') return String(getBaseUrl() || '').replace(/\/+$/, '');
    return String(resolveServerApiBase(store) || '').replace(/\/+$/, '');
  };

  async function requestJson(path, { method = 'GET', body } = {}) {
    if (typeof fetchFn !== 'function') {
      return { ok: false, status: 0, data: { error: 'امکان برقراری ارتباط با سرور وجود ندارد.' } };
    }
    const headers = getAuthHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {});
    try {
      const res = await fetchFn(`${baseUrl()}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (res.status === 401) {
        return { ok: false, status: 401, data: { error: 'نشست شما منقضی شده است؛ دوباره وارد شوید.' } };
      }
      return { ok: Boolean(res.ok && data?.ok !== false), status: res.status, data };
    } catch {
      return { ok: false, status: 0, data: { error: 'ارتباط با سرور آمادست برقرار نشد.' } };
    }
  }

  return Object.freeze({
    async getStatus() {
      const res = await requestJson('/amadast/status', { method: 'GET' });
      if (!res.ok) return { ok: false, configured: false, error: res.data?.error || '' };
      return { ok: true, configured: Boolean(res.data?.configured) };
    },

    async sendOrder(orderId) {
      const cleanId = String(orderId || '').trim();
      if (!cleanId) {
        return { ok: false, amadast: null, error: 'شناسه سفارش معتبر نیست.', errors: ['شناسه سفارش معتبر نیست.'] };
      }
      const res = await requestJson(`/amadast/orders/${encodeURIComponent(cleanId)}/send`, {
        method: 'POST',
        body: {},
      });
      const amadast = res.data?.amadast && typeof res.data.amadast === 'object' ? res.data.amadast : null;
      if (!res.ok) {
        const errors = normalizeAmadastErrors({
          error: res.data?.error,
          errors: res.data?.errors || amadast?.errors,
        });
        const fallbackErr = errors[0] || 'ارسال سفارش به آمادست ناموفق بود.';
        return {
          ok: false,
          amadast: amadast || { status: errors.length ? 'invalid' : 'error', errors },
          error: fallbackErr,
          errors: errors.length ? errors : [fallbackErr],
        };
      }
      return {
        ok: true,
        amadast: amadast || { status: 'sent', sentAt: Date.now(), errors: [] },
        error: '',
        errors: normalizeAmadastErrors(amadast),
      };
    },

    async syncTracking() {
      const res = await requestJson('/amadast/sync', { method: 'POST', body: {} });
      if (!res.ok) {
        return {
          ok: false,
          updated: 0,
          checked: 0,
          error: String(res.data?.error || 'بروزرسانی رهگیری آمادست ناموفق بود.'),
        };
      }
      return {
        ok: true,
        updated: Math.max(0, Number(res.data?.updated) || 0),
        checked: Math.max(0, Number(res.data?.checked) || 0),
        error: '',
      };
    },
  });
}

export function getAmadastClient(store) {
  return createAmadastClient({ store });
}
