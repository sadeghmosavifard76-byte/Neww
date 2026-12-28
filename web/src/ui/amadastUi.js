/**
 * اجزای رابط کاربری مشترک آمادست (Lazy-loaded)
 * - نمایش وضعیت: «ارسال‌شده»، «کد رهگیری ثبت شد» (کد پست + نام پیک)، یا خطای ناقص بودن اطلاعات
 * - دکمه «ارسال به آمادست» فقط وقتی configured=true باشد و order.amadast.id وجود نداشته باشد
 * - بدون ذخیره/چاپ هیچ توکن یا کلیدی در کلاینت
 */

import { esc } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import {
  canSendOrderToAmadast,
  getAmadastStatusView,
  getAmadastClient,
} from '../services/amadastApi.js';
import { showToast } from './feedback.js';

/** رندر وضعیت آمادست یک سفارش (برچسب + کد رهگیری/پیک + خطاهای فارسی) */
export function renderAmadastStatusHtml(amadast) {
  const view = getAmadastStatusView(amadast);
  if (!view) return '';

  const trackingHtml = view.key === 'tracked' && (view.trackingCode || view.courierName)
    ? `<div class="amadast-track-meta">
        ${view.trackingCode ? `<span>کد پست: <bdi dir="ltr" class="mono">${esc(view.trackingCode)}</bdi></span>` : ''}
        ${view.courierName ? `<span>پیک: <strong>${esc(view.courierName)}</strong></span>` : ''}
      </div>`
    : '';

  const errorsHtml = (view.key === 'invalid' || view.key === 'error') && view.errors.length
    ? `<ul class="amadast-err-list">${view.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`
    : '';

  return `
    <div class="amadast-status-box amadast-${esc(view.key)}">
      <div class="amadast-status-head">
        <span class="pill pill-${esc(view.tone)}">${esc(view.label)}</span>
        ${view.id ? `<span class="small muted mono ltr">#${esc(view.id)}</span>` : ''}
      </div>
      ${trackingHtml}
      ${errorsHtml}
    </div>
  `;
}

/** رندر دکمه «ارسال به آمادست» فقط در صورت مجاز بودن */
export function renderAmadastSendButtonHtml(order, configured, { btnClass = 'btn btn-sm btn-gold', attr = 'data-amadast-send' } = {}) {
  if (!canSendOrderToAmadast(order, configured)) return '';
  return `<button type="button" class="${esc(btnClass)}" ${attr}="${esc(order.id)}">ارسال به آمادست</button>`;
}

/** ارسال یک سفارش به آمادست و ثبت وضعیت برگشتی در store */
export async function executeSendOrderToAmadast(ctx, orderId, { client } = {}) {
  const api = client || getAmadastClient(ctx?.store);
  const res = await api.sendOrder(orderId);
  if (res.amadast && ctx?.store?.update) {
    ctx.store.update((s) => {
      const target = (s.orders || []).find((o) => o && o.id === orderId);
      if (target) target.amadast = res.amadast;
    }, res.ok ? 'ارسال سفارش به آمادست' : 'ثبت خطای ارسال آمادست');
  }
  if (res.ok) {
    const view = getAmadastStatusView(res.amadast);
    showToast(view?.label || 'سفارش به آمادست ارسال شد.', 'ok');
  } else {
    showToast(res.error || 'ارسال سفارش به آمادست ناموفق بود.', 'bad');
  }
  return res;
}

/** فراخوانی sync آمادست و نمایش نتیجه فارسی */
export async function executeSyncAmadastTracking(ctx, { client } = {}) {
  const api = client || getAmadastClient(ctx?.store);
  const res = await api.syncTracking();
  if (!res.ok) {
    showToast(res.error || 'بروزرسانی رهگیری آمادست ناموفق بود.', 'bad');
    return res;
  }
  showToast(
    `بررسی انجام شد: ${faNumber(res.checked)} سفارش بررسی، ${faNumber(res.updated)} مورد بروزرسانی شد.`,
    'ok'
  );
  return res;
}
