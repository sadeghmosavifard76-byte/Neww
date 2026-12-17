// دکمه‌های ارتباط با مشتری؛ یک شکل و یک ترتیب برای همه‌ی صفحات
// تماس، پیامک، واتساپ، کپی تلفن (و اختیاری کپی آدرس)
import { esc, safeUrl } from '../core/security.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { showToast } from './feedback.js';

let installed = false;
function installCopyHandler() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('click', async (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-copy]') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const val = btn.getAttribute('data-copy') || '';
    if (!val) {
      showToast('مقداری برای کپی ثبت نشده است.', 'warn');
      return;
    }
    const ok = await copyToClipboard(val);
    showToast(ok ? `${btn.getAttribute('data-copy-label') || 'متن'} کپی شد.` : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
  });
}
installCopyHandler();

/**
 * @param {object} o
 * @param {string} o.phone شماره
 * @param {string} [o.name] نام مشتری
 * @param {boolean} [o.canMessage] اجازه‌ی پیامک و واتساپ
 * @param {string} [o.address] اگر داده شود، «کپی آدرس» هم می‌آید
 * @param {boolean} [o.compact] فقط آیکن (برای کارت‌ها و جدول‌ها)
 * @param {boolean} [o.primaryCall] دکمه‌ی تماس پررنگ باشد
 */
export function contactActionsHtml({ phone, name = '', canMessage = true, address = '', compact = false, primaryCall = false } = {}) {
  const ph = String(phone || '').trim();
  if (!ph || !/\d/.test(ph)) return '';
  const addr = String(address || '').trim();
  const safeAddr = addr && addr !== '***' ? addr : '';
  const hello = `سلام ${name || 'مشتری'} عزیز 🌹`;
  const cls = compact ? 'oc-mini-btn' : 'btn btn-sm';
  const lbl = (icon, text) => (compact ? icon : `${icon} ${text}`);
  const aria = (text) => `aria-label="${text}" title="${text}"`;
  const logAttrs = (channel, body) =>
    `data-log-phone="${esc(ph)}" data-log-name="${esc(name)}" data-log-channel="${channel}" data-log-body="${esc(body)}"`;
  const parts = [];
  parts.push(`<a class="${cls}${primaryCall && !compact ? ' btn-primary' : ''}" href="${safeUrl(`tel:${ph}`)}" ${aria('تماس')}>${lbl('📞', 'تماس')}</a>`);
  if (canMessage) {
    parts.push(
      `<a class="${cls}" ${logAttrs('sms', '')} href="${safeUrl(buildMessengerUrl('sms', ph, ''))}" ${aria('پیامک')}>${lbl('📩', 'پیامک')}</a>`
    );
    parts.push(
      `<a class="${cls}" ${logAttrs('whatsapp', hello)} href="${safeUrl(buildMessengerUrl('whatsapp', ph, hello))}" target="_blank" rel="noopener noreferrer" ${aria('واتساپ')}>${lbl('🟢', 'واتساپ')}</a>`
    );
  }
  parts.push(`<button type="button" class="${cls}" data-copy="${esc(ph)}" data-copy-label="تلفن" ${aria('کپی تلفن')}>${lbl('📋', 'کپی تلفن')}</button>`);
  if (safeAddr) {
    parts.push(`<button type="button" class="${cls}" data-copy="${esc(safeAddr)}" data-copy-label="آدرس" ${aria('کپی آدرس')}>${lbl('📋', 'کپی آدرس')}</button>`);
  }
  return parts.join('');
}
