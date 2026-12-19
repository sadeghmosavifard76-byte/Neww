/**
 * مرکز پیام یکپارچه (پیامک، واتساپ، تلگرام، بله، ایتا) + ارسال نوبتی انبوه
 */

import { safeUrl, uid } from '../core/security.js';
import { toIntlPhone, formatToman, faNumber, formatCodeFa, toJalaliISO } from '../core/jalali.js';
import { store } from '../core/store.js';
import { getCarrierById, buildTrackingUrl, resolveOrderCarrierId } from '../core/carriers.js';

function toCanonicalPhone(raw) {
  const intl = toIntlPhone(raw);
  return intl && /^989\d{9}$/.test(intl) ? intl : '';
}

export const MESSENGERS = Object.freeze([
  { id: 'sms', label: 'پیامک', icon: '💬' },
  { id: 'whatsapp', label: 'واتساپ', icon: '🟢' },
  { id: 'telegram', label: 'تلگرام', icon: '✈️' },
  { id: 'bale', label: 'بله', icon: '💚' },
  { id: 'eitaa', label: 'ایتا', icon: '🟠' },
  { id: 'rubika', label: 'روبیکا', icon: '🟣' },
  { id: 'instagram', label: 'اینستاگرام', icon: '📷' },
]);

/**
 * جایگذاری متغیرهای قالب پیام با اطلاعات سفارش/مشتری
 */
export function renderTemplate(templateBody, context = {}) {
  const name = context.customerName || context.name || 'مشتری گرامی';
  const code = context.code ? `#${formatCodeFa(context.code)}` : '—';
  const product = context.product || 'محصول چرم طبیعی';
  const barcode = context.barcode || '—';
  const amount = context.amount ? formatToman(context.amount) : '—';
  const city = context.city || '—';
  const date = context.date || '—';
  const tier = context.tier && context.tier !== 'none' ? context.tier : 'بدون سطح';
  const points = context.points ?? '۰';
  const nextGap = context.nextGap || '—';

  const customCarriers = context.carriers || store.getState()?.settings?.carriers || null;
  const carrierId = context.carrierId || resolveOrderCarrierId(context);
  const carrierObj = getCarrierById(carrierId, customCarriers);
  const carrierName = context.carrier || carrierObj.label || 'پست جمهوری اسلامی';
  const trackInfo = context.barcode ? buildTrackingUrl(carrierId, context.barcode, customCarriers) : null;
  const trackUrl = context.trackUrl || trackInfo?.url || '—';

  const vars = {
    '{name}': name,
    '{نام}': name,
    '{code}': code,
    '{کد}': code,
    '{product}': product,
    '{محصول}': product,
    '{barcode}': barcode,
    '{بارکد}': barcode,
    '{carrier}': carrierName,
    '{شرکت}': carrierName,
    '{trackUrl}': trackUrl,
    '{لینک}': trackUrl,
    '{amount}': amount,
    '{مبلغ}': amount,
    '{city}': city,
    '{شهر}': city,
    '{date}': date,
    '{تاریخ}': date,
    '{tier}': tier,
    '{سطح}': tier,
    '{points}': String(points),
    '{امتیاز}': String(points),
    '{nextGap}': nextGap,
    '{فاصله}': nextGap,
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
    case 'rubika':
      return safeUrl(`https://web.rubika.ir/`);
    case 'instagram':
      return safeUrl(`https://www.instagram.com/`);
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


/**
 * ثبت پیام ارسال‌شده در سابقه‌ی همان مشتری (با جلوگیری از ثبت تکراری)
 */
export function logOutgoingMessage({ phone, name = '', channel = 'sms', body = '', orderId = '', extra = {} }) {
  const canon = toCanonicalPhone(phone) || String(phone || '');
  if (!canon) return false;
  const now = Date.now();
  const recent = (store.getState().messages || []).slice(0, 30);
  if (recent.some((m) => toCanonicalPhone(m.phone) === canon && String(m.body || '') === String(body) && now - (m.at || 0) < 20 * 60 * 1000)) {
    return false;
  }
  const actor = store.getState().settings.operatorName || 'کاربر';
  store.update((s) => {
    if (!Array.isArray(s.messages)) s.messages = [];
    s.messages.unshift({
      id: uid('msg'),
      phone: canon,
      customerName: name,
      orderId,
      channel,
      body,
      date: toJalaliISO(),
      at: now,
      by: actor,
      ...extra,
    });
  }, `ارسال پیام (${channel}) به ${name || canon}`);
  return true;
}

/** هر لینک پیام با data-log-phone هنگام کلیک در سابقه مشتری ثبت می‌شود */
export function installMessageLinkLogger() {
  document.addEventListener(
    'click',
    (e) => {
      const a = e.target instanceof Element ? e.target.closest('a[data-log-phone]') : null;
      if (!a) return;
      logOutgoingMessage({
        phone: a.dataset.logPhone,
        name: a.dataset.logName || '',
        channel: a.dataset.logChannel || 'sms',
        body: a.dataset.logBody || '',
      });
    },
    true
  );
}
