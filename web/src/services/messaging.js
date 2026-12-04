/**
 * مرکز پیام یکپارچه (پیامک، واتساپ، تلگرام، بله، ایتا) + ارسال نوبتی انبوه
 */

import { safeUrl } from '../core/security.js';
import { toIntlPhone, formatToman, faNumber } from '../core/jalali.js';

export const MESSENGERS = Object.freeze([
  { id: 'sms', label: 'پیامک', icon: '💬' },
  { id: 'whatsapp', label: 'واتساپ', icon: '🟢' },
  { id: 'telegram', label: 'تلگرام', icon: '✈️' },
  { id: 'bale', label: 'بله', icon: '💚' },
  { id: 'eitaa', label: 'ایتا', icon: '🟠' },
]);

/**
 * جایگذاری متغیرهای قالب پیام با اطلاعات سفارش/مشتری
 */
export function renderTemplate(templateBody, context = {}) {
  const vars = {
    '{name}': context.customerName || context.name || 'مشتری گرامی',
    '{code}': context.code ? `#${faNumber(context.code)}` : '—',
    '{product}': context.product || 'محصول چرم طبیعی',
    '{barcode}': context.barcode || '—',
    '{amount}': context.amount ? formatToman(context.amount) : '—',
    '{city}': context.city || '—',
  };
  let output = String(templateBody || '');
  for (const [key, val] of Object.entries(vars)) {
    output = output.split(key).join(val);
  }
  return output;
}

/**
 * ساخت لینک ایمن پیام‌رسان
 */
export function buildMessengerUrl(channel, phone, text) {
  const intl = toIntlPhone(phone);
  const encoded = encodeURIComponent(text || '');
  switch (channel) {
    case 'sms':
      return safeUrl(`sms:+${intl}?body=${encoded}`);
    case 'whatsapp':
      return safeUrl(`https://wa.me/${intl}?text=${encoded}`);
    case 'telegram':
      return safeUrl(`https://t.me/+${intl}`);
    case 'bale':
      return safeUrl(`https://web.bale.ai/`);
    case 'eitaa':
      return safeUrl(`https://web.eitaa.com/`);
    default:
      return '#';
  }
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    return true;
  } catch {
    return false;
  }
}
