/**
 * موتور یکپارچه CRM، پروفایل مشتری، باشگاه مشتریان، سلیقه‌ها و صف تماس روزانه
 *
 * پیاده‌سازی دقیق مشخصات ۱۵بخشی امپراطور چرم:
 * - کلید یکتا: موبایل نرمال‌شده 989xxxxxxxxx (نمایش: 09xxxxxxxxx)
 * - ادغام چندمنبعی بدون جدول ایزوله: سفارش‌ها، دفترچه پایه، CX، تولد CR، یادآوری RM،
 *   تماس‌ها CALLS، کارت سلیقه و پرسشنامه CD، متای سفارش OM و کدهای ماندگار CODES
 * - محاسبه زنده (بدون ذخیره دستی): سگمنت‌ها، امتیاز باشگاه، ریزش، یادداشت هوشمند و صف تماس روزانه
 * - ذخیره جداگانه در localStorage (کلیدهای crm، rem، cx، om، calls، cd، codes، tpl) + همگام با store
 */

import { cleanText, sanitizeCsvCell, safeJsonParse, uid } from './security.js';
import {
  toLatinDigits,
  faNumber,
  formatCodeFa,
  formatJalaliDateTimeFa,
  formatToman,
  normalizePersian,
  toJalaliISO,
  jalaliToGregorian,
} from './jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { calculateCustomerTier, getTierRank } from './tiers.js';
import { APP_CONFIG } from '../../config/app.config.js';
import { calculateOrderPaymentStatus } from './paymentStatus.js';
import { resolveCallTargetInfo } from './callTarget.js';
import { deriveOrderLines } from './orderLines.js';

export { resolveCallTargetInfo };

const CRM_KEYS = Object.freeze({
  crm: 'emperor_crm_v4',
  rem: 'emperor_rem_v4',
  cx: 'emperor_cx_v4',
  om: 'emperor_om_v4',
  calls: 'emperor_calls_v4',
  cd: 'emperor_cd_v4',
  codes: 'emperor_codes_v4',
  uiDetails: 'emperor_profile_details_v4',
  promises: 'emperor_promises_v1',
  dailyHandled: 'emperor_daily_handled_v1',
});

export const DEFAULT_PROMISE_HOURS = 24;
export const PROMISE_TYPES = Object.freeze([
  { key: 'callback', label: '📞 تماس پیگیری' },
  { key: 'send_photo', label: '📸 ارسال عکس/نمونه' },
  { key: 'price_quote', label: '💰 اعلام قیمت/موجودی' },
  { key: 'ship_tracking', label: '📦 پیگیری ارسال/کد رهگیری' },
  { key: 'follow_up', label: '🤝 پیگیری قرار/وعده' },
  { key: 'other', label: '📝 سایر' },
]);
export const PROMISE_CHANNELS = Object.freeze([
  { key: 'phone', label: 'تلفن' },
  { key: 'whatsapp', label: 'واتساپ' },
  { key: 'sms', label: 'پیامک' },
  { key: 'bale', label: 'بله' },
  { key: 'telegram', label: 'تلگرام' },
  { key: 'in_person', label: 'حضوری' },
]);

/** کلید منسوخ CRM که هیچ بخشی از برنامه آن را نمی‌خواند یا نمی‌نویسد */
export const DEAD_CRM_LS_KEYS = Object.freeze(['emperor_tpl_v4']);

const SOURCE_FLAGS = Object.freeze([
  { bit: 1, label: 'دفترچه کل' },
  { bit: 2, label: 'دفترچه تولد' },
  { bit: 4, label: 'تولد تا ۴ آذر' },
  { bit: 8, label: 'فرم تماس' },
  { bit: 16, label: 'فرم معرفی‌نامه' },
]);

export const CALL_TOPICS = Object.freeze([
  'سوال درباره محصول',
  'پیگیری سفارش و ارسال',
  'ثبت سفارش جدید',
  'مرجوعی',
  'تعویض',
  'شکایت و انتقاد',
  'قیمت و موجودی',
  'سایر',
  'پیگیری پس از خرید',
  'تماس تولد و آشنایی',
  'پیگیری سرنخ',
  'پیگیری ریزش',
]);

export const CALL_RESULTS = Object.freeze([
  'پاسخ داده شد',
  'نیاز به پیگیری',
  'سفارش ثبت شد',
  'ارجاع داده شد',
  'بی‌پاسخ',
]);

export const OM_PAYMENT_LABELS = Object.freeze({
  cash: 'نقد / کارت / پوز',
  snappay: 'اسنپ‌پی',
  digipay: 'دیجی‌پی',
  torobpay: 'ترب‌پی',
  other: 'سایر',
  unset: 'ثبت‌نشده',
});

export const TASTE_FIELDS = Object.freeze([
  { key: 'favProduct', label: 'محصول مورد علاقه', placeholder: 'مثلاً نیم‌بوت، دربی، کیف دوشی' },
  { key: 'style', label: 'سبک پوشش', placeholder: 'رسمی، کژوال، کلاسیک' },
  { key: 'color', label: 'رنگ محبوب', placeholder: 'مشکی، عسلی، قهوه‌ای شکلاتی' },
  { key: 'criteria', label: 'معیار خرید', placeholder: 'راحتی، چرم طبیعی، زیره ضدلغزش' },
  { key: 'reason', label: 'دلیل خرید', placeholder: 'استفاده روزمره، هدیه، محل کار' },
  { key: 'budget', label: 'بودجه تقریبی', placeholder: 'مثلاً ۴ تا ۶ میلیون' },
  { key: 'excludes', label: 'حذفی‌ها (چه چیزی نمی‌خواهد)', placeholder: 'مثلاً پاشنه بلند، نوک‌تیز، ورنی' },
  { key: 'source', label: 'نحوه آشنایی', placeholder: 'اینستاگرام، معرفی دوستان، گوگل' },
]);

const COLOR_DICT = [
  'مشکی', 'سیاه', 'قهوه‌ای شکلاتی', 'قهوه ای', 'قهوه‌ای', 'عسلی', 'شتری',
  'زرشکی', 'سرمه‌ای', 'سرمه ای', 'سفید', 'کرم', 'طوسی', 'خاکستری', 'سبز', 'زیتونی', 'قرمز', 'نخودی',
];

const COLOR_DICT_NORM = Object.freeze(
  COLOR_DICT.map((c) => [
    normalizePersian(c),
    c === 'قهوه ای' ? 'قهوه‌ای' : c === 'سرمه ای' ? 'سرمه‌ای' : c,
  ])
);

const NO_ANSWER_REGEX = /(جواب\s*نداد|برنداشت|خاموش|قطع\s*کرد|مشکل\s*اتصال)/;
const CANON_09_RE = /^09\d{9}$/;
const CANON_989_RE = /^989\d{9}$/;

/* ---------- نرمال‌سازی شماره موبایل و تاریخ شمسی ---------- */

/**
 * تبدیل هر فرمت شماره موبایل ایران به کلید یکتای 989xxxxxxxxx
 */
const PHONE_CACHE = new Map();
export function toCanonicalPhone(raw) {
  if (typeof raw === 'string') {
    if (!raw) return '';
    const hit = PHONE_CACHE.get(raw);
    if (hit !== undefined) return hit;
    let val;
    if (raw.length === 11 && CANON_09_RE.test(raw)) val = `98${raw.slice(1)}`;
    else if (raw.length === 12 && CANON_989_RE.test(raw)) val = raw;
    else val = computeCanonicalPhone(raw);
    if (PHONE_CACHE.size > 50000) PHONE_CACHE.clear();
    PHONE_CACHE.set(raw, val);
    return val;
  }
  return computeCanonicalPhone(raw);
}

function computeCanonicalPhone(raw) {
  let d = toLatinDigits(String(raw || '')).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0098')) d = d.slice(2);
  if (d.startsWith('9809') && d.length === 13) d = `98${d.slice(3)}`;
  else if (d.startsWith('09') && d.length === 11) d = `98${d.slice(1)}`;
  else if (d.startsWith('9') && d.length === 10) d = `98${d}`;
  return CANON_989_RE.test(d) ? d : '';
}

/**
 * نرمال‌سازی یک رکورد تماس مرکز تلفن (PBX) مطابق اسکیمای createSeedCrmData
 * ورودی‌های قدیمی ممکن است extPhone و legacy داشته باشند که حفظ می‌شوند.
 */
export function normalizePbxCallRecord(c) {
  if (!c || typeof c !== 'object') return null;
  const canonPhone = toCanonicalPhone(c.phone);
  const rawDigits = toLatinDigits(String(c.phone || '')).replace(/\D/g, '');
  const phone = canonPhone || rawDigits;
  const date = toLatinDigits(String(c.date || '')).trim().replace(/-/g, '/');
  const time = cleanText(toLatinDigits(String(c.time || '')).trim(), 16);
  const direction = c.direction === 'outbound' ? 'outbound' : 'inbound';
  const durationSec = Number.isFinite(Number(c.durationSec)) ? Math.max(0, Math.round(Number(c.durationSec))) : 0;
  const missed = typeof c.missed === 'boolean' ? c.missed : direction === 'inbound' && durationSec === 0;
  const extPhone = cleanText(c.extPhone || '', 60);
  const extName = cleanText(c.extName || extPhone || '', 60);
  const out = {
    id: cleanText(c.id || '', 120),
    phone,
    date,
    time,
    direction,
    durationSec,
    missed,
    extName,
  };
  if (extPhone) out.extPhone = extPhone;
  if (c.legacy !== undefined) out.legacy = c.legacy;
  if (c.via === 'telefonchy') out.via = 'telefonchy';
  if (typeof c.op === 'string' && c.op) out.op = c.op.slice(0, 60);
  return out;
}

export function normalizePromiseRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawCust = String(raw.customerId || raw.phone || '').trim();
  const canon = toCanonicalPhone(rawCust);
  const customerId = canon || cleanText(rawCust, 60);
  if (!customerId) return null;
  const createdAt =
    Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0
      ? Math.round(Number(raw.createdAt))
      : Date.now();
  const dueAt =
    Number.isFinite(Number(raw.dueAt)) && Number(raw.dueAt) > 0
      ? Math.round(Number(raw.dueAt))
      : createdAt + DEFAULT_PROMISE_HOURS * 3600 * 1000;
  const doneAt =
    Number.isFinite(Number(raw.doneAt)) && Number(raw.doneAt) > 0
      ? Math.round(Number(raw.doneAt))
      : null;
  return {
    id: cleanText(raw.id || uid('prm'), 80),
    customerId,
    channel: cleanText(raw.channel || 'phone', 30) || 'phone',
    type: cleanText(raw.type || 'callback', 40) || 'callback',
    text: cleanText(raw.text || '', 300),
    createdAt,
    dueAt,
    doneAt,
    byUser: cleanText(raw.byUser || '', 60),
  };
}

export function isPromiseOverdue(promise, nowMs = Date.now()) {
  if (!promise || promise.doneAt) return false;
  const due = Number(promise.dueAt || 0);
  return Number.isFinite(due) && due > 0 && due <= nowMs;
}

export function isPromiseDueToday(promise, nowMs = Date.now()) {
  if (!promise || promise.doneAt) return false;
  const due = Number(promise.dueAt || 0);
  if (!Number.isFinite(due) || due <= 0) return false;
  if (due <= nowMs) return true;
  return toJalaliISO(new Date(due)) === toJalaliISO(new Date(nowMs));
}

export function pbxCallCompositeKey(c) {
  if (!c || typeof c !== 'object') return '';
  const canon = toCanonicalPhone(c.phone) || toLatinDigits(String(c.phone || '')).replace(/\D/g, '');
  const date = toLatinDigits(String(c.date || '')).trim().replace(/-/g, '/');
  const time = toLatinDigits(String(c.time || '')).trim();
  const dir = c.direction === 'outbound' ? 'outbound' : 'inbound';
  const dur = Math.max(0, Math.round(Number(c.durationSec) || 0));
  const ext = normalizePersian(c.extName || c.extPhone || '');
  return `${canon}|${date}|${time}|${dir}|${dur}|${ext}`;
}

export function reminderCompositeKey(r) {
  if (!r || typeof r !== 'object') return '';
  const canon = toCanonicalPhone(r.phone) || toLatinDigits(String(r.phone || '')).replace(/\D/g, '');
  const date = toLatinDigits(String(r.date || '')).trim().replace(/-/g, '/');
  const text = normalizePersian(r.text || '').slice(0, 80);
  return `${canon}|${date}|${text}`;
}

/**
 * نمایش استاندارد 09xxxxxxxxx برای خوانایی
 */
export function isMaskedPhoneValue(raw) {
  const s = String(raw || '').trim();
  return Boolean(s && /[*•]/.test(s));
}

export function formatDisplayPhone(canonOrRaw) {
  const rawStr = String(canonOrRaw || '').trim();
  if (isMaskedPhoneValue(rawStr)) return rawStr;
  if (typeof canonOrRaw === 'string' && canonOrRaw.length === 12 && CANON_989_RE.test(canonOrRaw)) {
    return `0${canonOrRaw.slice(2)}`;
  }
  const c = toCanonicalPhone(canonOrRaw);
  if (c) return `0${c.slice(2)}`;
  const d = toLatinDigits(rawStr).replace(/\D/g, '');
  return d || '—';
}

export function formatCallPhoneDisplay(rawPhone) {
  const rawStr = String(rawPhone || '').trim();
  if (!rawStr) return 'شماره دریافت نشد';
  if (isMaskedPhoneValue(rawStr)) return rawStr;
  const formatted = formatDisplayPhone(rawStr);
  return formatted && formatted !== '—' ? formatted : 'شماره دریافت نشد';
}

/**
 * نرمال‌سازی ورودی تولد (۲ یا ۳ بخش با ارقام فارسی/لاتین)
 * خروجی: { mmdd: '09/14', full: '1374/09/14' | '', birthYear: 1374 | null }
 */
const EMPTY_BIRTHDAY = Object.freeze({ mmdd: '', full: '', birthYear: null });
const BIRTHDAY_PARSE_CACHE = new Map();

export function parseBirthdayInput(raw) {
  if (!raw) return { mmdd: '', full: '', birthYear: null };
  const key = typeof raw === 'string' ? raw : null;
  if (key !== null) {
    const hit = BIRTHDAY_PARSE_CACHE.get(key);
    if (hit !== undefined) return { mmdd: hit.mmdd, full: hit.full, birthYear: hit.birthYear };
  }
  const clean = toLatinDigits(String(raw)).trim().replace(/[-.\s]+/g, '/');
  if (!clean) return { mmdd: '', full: '', birthYear: null };
  const parts = clean.split('/').filter(Boolean).map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return { mmdd: '', full: '', birthYear: null };

  let y = null;
  let m = 0;
  let d = 0;
  if (parts.length === 3) {
    if (parts[0] >= 1250 && parts[0] <= 1450) {
      [y, m, d] = parts;
    } else if (parts[2] >= 1250 && parts[2] <= 1450) {
      [d, m, y] = parts;
    } else {
      return { mmdd: '', full: '', birthYear: null };
    }
  } else if (parts.length === 2) {
    [m, d] = parts;
  } else {
    return { mmdd: '', full: '', birthYear: null };
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) return { mmdd: '', full: '', birthYear: null };
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  const res = {
    mmdd: `${mm}/${dd}`,
    full: y ? `${y}/${mm}/${dd}` : '',
    birthYear: y,
  };
  if (key !== null) {
    if (BIRTHDAY_PARSE_CACHE.size > 4000) BIRTHDAY_PARSE_CACHE.clear();
    BIRTHDAY_PARSE_CACHE.set(key, res);
    return { mmdd: res.mmdd, full: res.full, birthYear: res.birthYear };
  }
  return res;
}

/**
 * تبدیل تاریخ شمسی (YYYY/MM/DD) به عدد تقریبی روز برای محاسبه فاصله روزها
 */
const ORDINAL_DAYS_CACHE = new Map();

function jalaliToOrdinalDays(iso) {
  const key = typeof iso === 'string' ? iso : String(iso || '');
  if (!key) return null;
  if (ORDINAL_DAYS_CACHE.has(key)) return ORDINAL_DAYS_CACHE.get(key);
  const clean = toLatinDigits(key).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  let res = null;
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const monthDays = mo <= 6 ? (mo - 1) * 31 : 6 * 31 + (mo - 7) * 30;
    res = y * 365 + Math.floor(y / 4) + monthDays + d;
  }
  if (ORDINAL_DAYS_CACHE.size > 10000) ORDINAL_DAYS_CACHE.clear();
  ORDINAL_DAYS_CACHE.set(key, res);
  return res;
}

/** اپراتور تماس خط: ثبت‌شده روی تماس، وگرنه پیش‌فرض (فعلاً همه‌ی تماس‌ها را «منصوری» انجام می‌دهد). */
export const DEFAULT_PBX_OPERATOR = 'منصوری';
export function pbxCallOperator(call) {
  return (call && call.op) || DEFAULT_PBX_OPERATOR;
}

export function daysBetweenJalali(fromIso, toIso = toJalaliISO()) {
  const a = jalaliToOrdinalDays(fromIso);
  const b = jalaliToOrdinalDays(toIso);
  if (a === null || b === null) return null;
  return b - a;
}

export function addDaysToJalali(iso, addDays) {
  const clean = toLatinDigits(String(iso || toJalaliISO())).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return toJalaliISO();
  let y = Number(m[1]);
  let mo = Number(m[2]);
  let d = Number(m[3]) + Number(addDays || 0);
  const maxD = (month) => (month <= 6 ? 31 : month <= 11 ? 30 : 29);
  while (d > maxD(mo)) {
    d -= maxD(mo);
    mo += 1;
    if (mo > 12) {
      mo = 1;
      y += 1;
    }
  }
  while (d < 1) {
    mo -= 1;
    if (mo < 1) {
      mo = 12;
      y -= 1;
    }
    d += maxD(mo);
  }
  return `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}

/**
 * تبدیل مبلغ ذخیره (پشتیبانی خودکار از تومان و ریال)
 * اگر سفارش فیلد amountRial داشته باشد تقسیم بر ۱۰ می‌شود.
 */
export function orderAmountToman(order) {
  if (Number(order?.amountRial) > 0) return Math.round(Number(order.amountRial) / 10);
  return Number(order?.amount) || 0;
}

/**
 * تشخیص خودکار روش پرداخت از متن آزاد
 */
const PAYMENT_FAST_MAP = Object.freeze({
  cash: 'cash',
  card: 'cash',
  gateway: 'cash',
  snap: 'snappay',
  snappay: 'snappay',
  digi: 'digipay',
  digipay: 'digipay',
  torob: 'torobpay',
  torobpay: 'torobpay',
});
const PAYMENT_DETECT_CACHE = new Map();

export function detectPaymentMethod(text, fallback = 'unset') {
  if (!text) return fallback;
  if (typeof text === 'string') {
    const fast = PAYMENT_FAST_MAP[text];
    if (fast) return fast;
    const cacheKey = `${fallback}|${text}`;
    const hit = PAYMENT_DETECT_CACHE.get(cacheKey);
    if (hit !== undefined) return hit;
    const norm = normalizePersian(text);
    let res;
    if (!norm) res = fallback;
    else if (norm.includes('اسنپ') || norm.includes('snapp') || /\bsnap\b/.test(norm)) res = 'snappay';
    else if (norm.includes('دیجی') || norm.includes('digi')) res = 'digipay';
    else if (norm.includes('ترب') || norm.includes('torob')) res = 'torobpay';
    else if (norm.includes('نقد') || norm.includes('کارت') || norm.includes('پوز') || norm.includes('درگاه') || norm === 'card' || norm === 'cash' || norm === 'gateway') res = 'cash';
    else res = fallback === 'unset' ? 'other' : fallback;
    if (PAYMENT_DETECT_CACHE.size > 4000) PAYMENT_DETECT_CACHE.clear();
    PAYMENT_DETECT_CACHE.set(cacheKey, res);
    return res;
  }
  const norm = normalizePersian(text);
  if (!norm) return fallback;
  if (norm.includes('اسنپ') || norm.includes('snapp') || /\bsnap\b/.test(norm)) return 'snappay';
  if (norm.includes('دیجی') || norm.includes('digi')) return 'digipay';
  if (norm.includes('ترب') || norm.includes('torob')) return 'torobpay';
  if (norm.includes('نقد') || norm.includes('کارت') || norm.includes('پوز') || norm.includes('درگاه') || norm === 'card' || norm === 'cash' || norm === 'gateway') {
    return 'cash';
  }
  return fallback === 'unset' ? 'other' : fallback;
}

const PRODUCT_CS_CACHE = new Map();
const SIZE_RE = /(?:سایز|size|\b)(3[4-9]|4[0-6])\b/i;

/**
 * ردیاب خودکار رنگ و سایز (۳۴ تا ۴۶) از روی نام محصول
 */
export function detectColorAndSize(productName, explicitColor = '', explicitSize = '') {
  let color = cleanText(explicitColor, 30);
  let size = cleanText(explicitSize, 20);
  if (color && size) return { color, size };
  if (!productName) return { color, size };

  const pKey = typeof productName === 'string' ? productName : String(productName);
  let cached = PRODUCT_CS_CACHE.get(pKey);
  if (!cached) {
    let pColor = '';
    const norm = normalizePersian(pKey);
    for (let i = 0; i < COLOR_DICT_NORM.length; i += 1) {
      if (norm.includes(COLOR_DICT_NORM[i][0])) {
        pColor = COLOR_DICT_NORM[i][1];
        break;
      }
    }
    let pSize = '';
    const latin = toLatinDigits(pKey);
    const sm = latin.match(SIZE_RE);
    if (sm) pSize = sm[1];
    cached = { color: pColor, size: pSize };
    if (PRODUCT_CS_CACHE.size > 4000) PRODUCT_CS_CACHE.clear();
    PRODUCT_CS_CACHE.set(pKey, cached);
  }
  return { color: color || cached.color, size: size || cached.size };
}

const SUPPLIER_NAME_CACHE = new Map();

/**
 * نرمال‌سازی نام تأمین‌کننده‌های هم‌معنی
 */
export function normalizeSupplierName(name) {
  if (!name) return 'نامشخص';
  const raw = String(name);
  const hit = SUPPLIER_NAME_CACHE.get(raw);
  if (hit !== undefined) return hit;
  const cleaned = cleanText(
    raw
      .replace(/\u064a/g, '\u06cc')
      .replace(/\u0643/g, '\u06a9')
      .replace(/[\u200c]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    50
  );
  const res = cleaned && normalizePersian(cleaned) ? cleaned : 'نامشخص';
  if (SUPPLIER_NAME_CACHE.size > 2000) SUPPLIER_NAME_CACHE.clear();
  SUPPLIER_NAME_CACHE.set(raw, res);
  return res;
}

/* ---------- مخزن داده‌های تخصصی CRM با کلیدهای جداگانه ---------- */

function readLs(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

let _lastWriteLsError = null;

function writeLs(key, value) {
  if (!globalThis.localStorage) return true;
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    _lastWriteLsError = {
      key: String(key || ''),
      message: String(err?.message || err?.name || 'QuotaExceededError'),
      at: Date.now(),
    };
    return false;
  }
}

function createSeedCrmData() {
  if (!APP_CONFIG.features.enableSampleDataOnEmpty) {
    return {
      crm: {},
      rem: [],
      cx: {},
      om: {},
      cd: {},
      codes: { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 },
      pbxCalls: [],
      promises: [],
      dailyHandled: {},
    };
  }
  const today = toJalaliISO();
  const in4Days = addDaysToJalali(today, 4);
  const yesterday = addDaysToJalali(today, -1);
  const ago10 = addDaysToJalali(today, -10);
  const ago75 = addDaysToJalali(today, -75);

  return {
    crm: {
      '989123456789': { mmdd: today.slice(5), full: `1371/${today.slice(5)}` },
      '989351122334': { mmdd: in4Days.slice(5), full: `1374/${in4Days.slice(5)}` },
      '989198765432': { mmdd: '10/18', full: '1369/10/18' },
    },
    rem: [
      {
        id: 'rem_1',
        phone: '989351122334',
        date: today,
        text: 'هماهنگی تسویه بیعانه کیف فلوتر عسلی پیش از تحویل به پست',
        done: false,
      },
      {
        id: 'rem_2',
        phone: '989198765432',
        date: yesterday,
        text: 'تماس پیگیری رضایت سایز ۴۳ نیم‌بوت هورس و پیشنهاد واکس بی‌رنگ',
        done: false,
      },
    ],
    cx: {
      '989123456789': {
        name: 'امیرحسین رضایی',
        city: 'تهران',
        instagram: 'amir.rezaei_style',
        note: 'مشتری وفادار و خوش‌حساب، ارسال حتماً با جعبه کادویی انجام شود.',
        expenses: [
          { id: 'cxe_1', title: 'ارسال هدیه کرم چرم بی‌رنگ', date: ago10, amount: 280000 },
        ],
        del: false,
      },
      '989351122334': {
        name: 'مریم کاظمی',
        city: 'اصفهان',
        instagram: 'maryam.kz',
        note: 'عاشق چرم فلوتر عسلی و کارهای مینیمال',
        expenses: [],
        del: false,
      },
      '989127778899': {
        name: 'پریسا نوری',
        city: 'تهران',
        instagram: 'parisa.noori',
        note: 'فرم پرسشنامه سایت را پر کرده؛ دنبال کیف دوشی چرم طبیعی برای هدیه است.',
        expenses: [],
        del: false,
      },
    },
    om: {
      ord_1001: {
        payment: 'cash',
        type: 'none',
        returnAmount: 0,
        oldProduct: '',
        newProduct: '',
        newPrice: 0,
        orderCost: 130000,
        cancelled: false,
        depositOnly: false,
      },
      ord_1002: {
        payment: 'snappay',
        type: 'none',
        returnAmount: 0,
        oldProduct: '',
        newProduct: '',
        newPrice: 0,
        orderCost: 140000,
        cancelled: false,
        depositOnly: true,
      },
    },
    cd: {
      '989123456789': {
        sourceMask: 1 | 2 | 8,
        taste: {
          favProduct: 'کفش دربی، آکسفورد',
          style: 'رسمی و اداری',
          color: 'قهوه‌ای شکلاتی، مشکی',
          criteria: 'زیره TPU ضدلغزش، دوام بالا',
          reason: 'استفاده روزانه محیط کار',
          budget: '۵ تا ۷ میلیون',
          excludes: 'ورنی / نوک‌تیز و پاشنه بلند',
          source: 'اینستاگرام',
        },
        notes: [
          { date: ago10, text: 'از کیفیت چرم گاوی قبلی بسیار راضی بود و رنگ قهوه‌ای شکلاتی را پسندید.' },
        ],
        feedback: 'بسته‌بندی جعبه چرمی عالی بود.',
        nextCall: addDaysToJalali(today, 14),
        questionnaire: { interest: 'کفش رسمی چرم گاوی', color: 'قهوه‌ای شکلاتی', budget: '۵ تا ۷ میلیون' },
        referredBy: '',
        referralsCount: 2,
        altPhones: [],
      },
      '989351122334': {
        sourceMask: 1 | 2 | 16,
        taste: {
          favProduct: 'کیف دوشی، لوفر',
          style: 'اسمارت‌کژوال',
          color: 'عسلی، شتری',
          criteria: 'چرم فلوتر بدون خط‌وخش، وزن سبک',
          reason: 'ست کردن با مانتو پاییزی',
          budget: '۳ تا ۵ میلیون',
          excludes: 'چرم خشک و سگک بزرگ',
          source: 'معرفی دوستان',
        },
        notes: [
          { date: ago75, text: 'بسیار دقیق روی رنگ عسلی گرم؛ عکس در نور طبیعی خواست.' },
        ],
        feedback: '',
        nextCall: today,
        questionnaire: null,
        referredBy: 'امیرحسین رضایی',
        referralsCount: 0,
        altPhones: [],
      },
      '989127778899': {
        sourceMask: 8 | 16,
        taste: {
          favProduct: 'کیف دوشی چرم طبیعی',
          style: 'کلاسیک',
          color: 'زرشکی، مشکی',
          criteria: 'آستر پارچه‌ای مقاوم',
          reason: 'هدیه سالگرد',
          budget: '۴ تا ۵ میلیون',
          excludes: 'کیف خیلی بزرگ',
          source: 'فرم پرسشنامه سایت',
        },
        notes: [
          { date: yesterday, text: 'جواب نداد — تماس مجدد عصر گرفته شود.' },
        ],
        feedback: 'پیشنهاد کرد رنگ زرشکی بیشتر تولید شود.',
        nextCall: today,
        questionnaire: { interest: 'کیف دوشی کلاسیک', color: 'زرشکی', budget: '۴ تا ۵ میلیون' },
        referredBy: 'مریم کاظمی',
        referralsCount: 0,
        altPhones: [],
      },
    },
    codes: {
      customers: {
        '989123456789': 1001,
        '989351122334': 1002,
        '989198765432': 1003,
        '989127778899': 1004,
      },
      orders: {},
      nextCustomerCode: 1005,
      nextOrderCode: 1001,
    },
    pbxCalls: [
      {
        id: 'pbx_seed_1',
        phone: '989127778899',
        date: yesterday,
        time: '16:40',
        direction: 'inbound',
        durationSec: 0,
        missed: true,
        extName: 'داخلی ۱۰۲ (فروش)',
      },
      {
        id: 'pbx_seed_2',
        phone: '989123456789',
        date: ago10,
        time: '12:15',
        direction: 'outbound',
        durationSec: 185,
        missed: false,
        extName: 'داخلی ۱۰۱ (فرشته)',
      },
    ],
    promises: [],
    dailyHandled: {},
  };
}

export class CrmRepository {
  #data;
  #listeners = new Set();
  #usedCustCodes = null;
  version = 0;
  saveErrorCount = 0;
  lastSaveError = null;
  lastSaveOkAt = 0;

  constructor() {
    this.#data = this.#load();
  }

  #getUsedCustCodes() {
    if (!this.#usedCustCodes) {
      this.#usedCustCodes = new Set();
      const customers = this.#data?.codes?.customers || {};
      for (const n of Object.values(customers)) {
        const num = Number(n);
        if (Number.isInteger(num) && num >= 1001) this.#usedCustCodes.add(num);
      }
    }
    return this.#usedCustCodes;
  }

  #load() {
    const seed = createSeedCrmData();
    const hasExisting = Boolean(globalThis.localStorage?.getItem(CRM_KEYS.codes));
    if (!hasExisting) {
      this.#persistAll(seed);
      return seed;
    }
    const rawPromises = readLs(CRM_KEYS.promises, seed.promises);
    const rawHandled = readLs(CRM_KEYS.dailyHandled, {});
    return {
      crm: readLs(CRM_KEYS.crm, seed.crm),
      rem: readLs(CRM_KEYS.rem, seed.rem),
      cx: readLs(CRM_KEYS.cx, seed.cx),
      om: readLs(CRM_KEYS.om, seed.om),
      cd: readLs(CRM_KEYS.cd, seed.cd),
      codes: readLs(CRM_KEYS.codes, seed.codes),
      pbxCalls: readLs(CRM_KEYS.calls, seed.pbxCalls),
      promises: Array.isArray(rawPromises) ? rawPromises.map(normalizePromiseRecord).filter(Boolean) : [],
      dailyHandled: rawHandled && typeof rawHandled === 'object' && !Array.isArray(rawHandled) ? rawHandled : {},
    };
  }

  #persistAll(d) {
    const entries = [
      [CRM_KEYS.crm, d.crm],
      [CRM_KEYS.rem, d.rem],
      [CRM_KEYS.cx, d.cx],
      [CRM_KEYS.om, d.om],
      [CRM_KEYS.cd, d.cd],
      [CRM_KEYS.codes, d.codes],
      [CRM_KEYS.calls, d.pbxCalls],
      [CRM_KEYS.promises, Array.isArray(d.promises) ? d.promises : []],
      [CRM_KEYS.dailyHandled, d.dailyHandled && typeof d.dailyHandled === 'object' ? d.dailyHandled : {}],
    ];
    const ls = globalThis.localStorage;
    if (!ls) {
      this.lastSaveOkAt = Date.now();
      return [];
    }

    const prevMap = new Map();
    for (const [key] of entries) {
      try {
        prevMap.set(key, ls.getItem(key));
      } catch {
        prevMap.set(key, undefined);
      }
    }

    const writtenKeys = [];
    const failedKeys = [];
    const rollbackFailedKeys = [];
    let firstErr = null;

    for (const [key, val] of entries) {
      const ok = writeLs(key, val);
      if (ok) {
        writtenKeys.push(key);
        continue;
      }
      failedKeys.push(key);
      firstErr = _lastWriteLsError || { key, message: 'QuotaExceededError', at: Date.now() };
      // اتمی‌سازی ساده: برگرداندن کلیدهای قبلاً نوشته‌شده در همین فراخوانی
      for (let i = writtenKeys.length - 1; i >= 0; i -= 1) {
        const wk = writtenKeys[i];
        const prev = prevMap.get(wk);
        if (prev === undefined) continue;
        try {
          if (prev === null) ls.removeItem(wk);
          else ls.setItem(wk, prev);
        } catch {
          rollbackFailedKeys.push(wk);
        }
      }
      break;
    }

    if (failedKeys.length > 0) {
      const at = Date.now();
      this.saveErrorCount += 1;
      this.lastSaveError = {
        key: firstErr?.key || failedKeys[0],
        failedKeys,
        rollbackFailedKeys,
        message: firstErr?.message || 'QuotaExceededError',
        at,
      };
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('crm-storage-error', {
            detail: {
              ...this.lastSaveError,
              saveErrorCount: this.saveErrorCount,
            },
          }));
        } catch { /* ignore event errors */ }
      }
      return failedKeys;
    }

    this.lastSaveOkAt = Date.now();
    return [];
  }

  getStorageHealth() {
    return {
      saveErrorCount: this.saveErrorCount,
      lastSaveError: this.lastSaveError ? { ...this.lastSaveError } : null,
      lastSaveOkAt: this.lastSaveOkAt,
    };
  }

  getData() {
    return this.#data;
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #emit() {
    for (const fn of this.#listeners) fn(this.#data);
  }

  mutate(fn) {
    fn(this.#data);
    this.#usedCustCodes = null;
    const failedKeys = this.#persistAll(this.#data);
    if (failedKeys.length === 0) {
      this.version += 1;
    }
    this.#emit();
    return failedKeys.length === 0;
  }

  exportSnapshot() {
    return JSON.parse(JSON.stringify(this.#data));
  }

  importSnapshot(snap, { merge = true } = {}) {
    if (!snap || typeof snap !== 'object') return;
    this.mutate((d) => {
      if (!merge) {
        const clone = (v, fb) => (v !== undefined ? JSON.parse(JSON.stringify(v)) : fb);
        d.crm = clone(snap.crm, {});
        d.rem = Array.isArray(snap.rem) ? clone(snap.rem, []) : [];
        d.cx = clone(snap.cx, {});
        d.om = clone(snap.om, {});
        d.cd = clone(snap.cd, {});
        d.codes = snap.codes && typeof snap.codes === 'object'
          ? clone(snap.codes, { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 })
          : { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 };
        d.pbxCalls = Array.isArray(snap.pbxCalls) ? clone(snap.pbxCalls, []) : [];
        d.promises = Array.isArray(snap.promises) ? snap.promises.map(normalizePromiseRecord).filter(Boolean) : [];
        d.dailyHandled =
          snap.dailyHandled && typeof snap.dailyHandled === 'object' && !Array.isArray(snap.dailyHandled)
            ? clone(snap.dailyHandled, {})
            : {};
        return;
      }

      // 1) crm (تولدها با کلید شماره نرمال‌شده)
      if (snap.crm && typeof snap.crm === 'object') {
        for (const [rawKey, val] of Object.entries(snap.crm)) {
          if (!val || typeof val !== 'object') continue;
          const phone = toCanonicalPhone(rawKey) || rawKey;
          if (!phone) continue;
          const cur = d.crm[phone] || {};
          d.crm[phone] = {
            ...val,
            ...cur,
            mmdd: cur.mmdd || val.mmdd || '',
            full: cur.full || val.full || '',
          };
        }
      }

      // 2) rem (یادآوری‌ها با حذف تکراری پایدار)
      if (Array.isArray(snap.rem)) {
        const byId = new Map();
        const byComp = new Set();
        for (const r of d.rem || []) {
          if (!r || typeof r !== 'object') continue;
          if (r.id) byId.set(r.id, r);
          const ck = reminderCompositeKey(r);
          if (ck) byComp.add(ck);
        }
        const nextRem = Array.isArray(d.rem) ? [...d.rem] : [];
        for (const raw of snap.rem) {
          if (!raw || typeof raw !== 'object') continue;
          const normPhone = toCanonicalPhone(raw.phone) || toLatinDigits(String(raw.phone || '')).replace(/\D/g, '');
          const normRec = {
            ...raw,
            phone: normPhone || raw.phone || '',
            date: toLatinDigits(String(raw.date || '')).trim().replace(/-/g, '/'),
            text: cleanText(raw.text || '', 400),
            done: Boolean(raw.done),
          };
          const ck = reminderCompositeKey(normRec);
          if (normRec.id && byId.has(normRec.id)) {
            const idx = nextRem.findIndex((x) => x.id === normRec.id);
            if (idx >= 0) nextRem[idx] = { ...normRec, ...nextRem[idx] };
            continue;
          }
          if (ck && byComp.has(ck)) continue;
          if (normRec.id) byId.set(normRec.id, normRec);
          if (ck) byComp.add(ck);
          nextRem.push(normRec);
        }
        d.rem = nextRem;
      }

      // 3) cx (اطلاعات دستی پروفایل مشتری با ادغام غیرمخرب)
      if (snap.cx && typeof snap.cx === 'object') {
        for (const [rawKey, val] of Object.entries(snap.cx)) {
          if (!val || typeof val !== 'object') continue;
          const phone = toCanonicalPhone(rawKey) || rawKey;
          if (!phone) continue;
          const cur = d.cx[phone];
          if (!cur || typeof cur !== 'object') {
            d.cx[phone] = {
              ...val,
              expenses: Array.isArray(val.expenses) ? [...val.expenses] : [],
              del: Boolean(val.del),
            };
          } else {
            const curExp = Array.isArray(cur.expenses) ? cur.expenses : [];
            const incExp = Array.isArray(val.expenses) ? val.expenses : [];
            const seenExp = new Set(
              curExp.map((e) => e?.id || `${e?.date || ''}|${normalizePersian(e?.title || '')}|${Number(e?.amount) || 0}`)
            );
            const mergedExp = [...curExp];
            for (const e of incExp) {
              if (!e || typeof e !== 'object') continue;
              const ek = e.id || `${e.date || ''}|${normalizePersian(e.title || '')}|${Number(e.amount) || 0}`;
              if (!seenExp.has(ek)) {
                seenExp.add(ek);
                mergedExp.push(e);
              }
            }
            d.cx[phone] = {
              ...val,
              ...cur,
              name: cur.name || val.name || '',
              city: cur.city || val.city || '',
              instagram: cur.instagram || val.instagram || '',
              note: cur.note || val.note || '',
              expenses: mergedExp,
              del: Boolean(cur.del),
            };
          }
        }
      }

      // 4) om (متادیتای سفارش‌ها)
      if (snap.om && typeof snap.om === 'object') {
        for (const [oid, val] of Object.entries(snap.om)) {
          if (!oid || !val || typeof val !== 'object') continue;
          d.om[oid] = { ...val, ...(d.om[oid] || {}) };
        }
      }

      // 5) cd (سلیقه، یادداشت کارشناس و پرسشنامه با ادغام غیرمخرب)
      if (snap.cd && typeof snap.cd === 'object') {
        for (const [rawKey, val] of Object.entries(snap.cd)) {
          if (!val || typeof val !== 'object') continue;
          const phone = toCanonicalPhone(rawKey) || rawKey;
          if (!phone) continue;
          const cur = d.cd[phone];
          if (!cur || typeof cur !== 'object') {
            d.cd[phone] = { ...val };
          } else {
            const curTaste = cur.taste && typeof cur.taste === 'object' ? cur.taste : {};
            const incTaste = val.taste && typeof val.taste === 'object' ? val.taste : {};
            const mergedTaste = { ...incTaste, ...curTaste };
            for (const f of TASTE_FIELDS) {
              if (curTaste[f.key] && incTaste[f.key] && curTaste[f.key] !== incTaste[f.key]) {
                const a = splitTasteValues(curTaste[f.key], f.key === 'excludes');
                const b = splitTasteValues(incTaste[f.key], f.key === 'excludes');
                mergedTaste[f.key] = Array.from(new Set([...a, ...b])).join('، ');
              } else {
                mergedTaste[f.key] = curTaste[f.key] || incTaste[f.key] || '';
              }
            }
            const curNotes = Array.isArray(cur.notes) ? cur.notes : [];
            const incNotes = Array.isArray(val.notes) ? val.notes : [];
            const seenNotes = new Set(
              curNotes.map((n) => `${n?.date || ''}|${normalizePersian(n?.text || '').slice(0, 40)}`)
            );
            const mergedNotes = [...curNotes];
            for (const n of incNotes) {
              if (!n || typeof n !== 'object') continue;
              const nk = `${n.date || ''}|${normalizePersian(n.text || '').slice(0, 40)}`;
              if (!seenNotes.has(nk)) {
                seenNotes.add(nk);
                mergedNotes.push(n);
              }
            }
            const curAlt = Array.isArray(cur.altPhones) ? cur.altPhones : [];
            const incAlt = Array.isArray(val.altPhones) ? val.altPhones : [];
            d.cd[phone] = {
              ...val,
              ...cur,
              sourceMask: (Number(cur.sourceMask) || 0) | (Number(val.sourceMask) || 0),
              taste: mergedTaste,
              notes: mergedNotes,
              feedback: cur.feedback || val.feedback || '',
              nextCall: cur.nextCall || val.nextCall || '',
              questionnaire: cur.questionnaire || val.questionnaire || null,
              referredBy: cur.referredBy || val.referredBy || '',
              referralsCount: Math.max(Number(cur.referralsCount) || 0, Number(val.referralsCount) || 0),
              altPhones: Array.from(new Set([...curAlt, ...incAlt].filter(Boolean))),
            };
          }
        }
      }

      // 6) codes (کد مشتریان و سفارش‌ها با یکسان‌سازی شماره و بدون برخورد کد)
      if (snap.codes && typeof snap.codes === 'object') {
        const curCust = { ...(d.codes?.customers || {}) };
        const usedCustCodes = new Set(Object.values(curCust).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1001));
        const incCust = snap.codes.customers || snap.codes.c || {};
        let maxCust = Math.max(1000, (Number(d.codes?.nextCustomerCode) || 1001) - 1, (Number(snap.codes.nextCustomerCode || snap.codes.nc) || 1001) - 1);
        for (const [rawKey, rawCode] of Object.entries(incCust)) {
          const phone = toCanonicalPhone(rawKey) || rawKey;
          const code = Number(rawCode);
          if (!phone || !Number.isInteger(code) || code < 1001) continue;
          if (!curCust[phone] && !usedCustCodes.has(code)) {
            curCust[phone] = code;
            usedCustCodes.add(code);
          }
          if (code > maxCust) maxCust = code;
        }
        const curOrd = { ...(d.codes?.orders || {}) };
        const incOrd = snap.codes.orders || snap.codes.o || {};
        let maxOrd = Math.max(1000, (Number(d.codes?.nextOrderCode) || 1001) - 1, (Number(snap.codes.nextOrderCode || snap.codes.no) || 1001) - 1);
        for (const [oid, rawCode] of Object.entries(incOrd)) {
          const code = Number(rawCode);
          if (!oid || !Number.isInteger(code) || code < 1001) continue;
          if (!curOrd[oid]) curOrd[oid] = code;
          if (code > maxOrd) maxOrd = code;
        }
        d.codes = {
          customers: curCust,
          orders: curOrd,
          nextCustomerCode: maxCust + 1,
          nextOrderCode: maxOrd + 1,
        };
      }

      // 7) pbxCalls (نرمال‌سازی extPhone -> extName و حفظ legacy بدون تکرار)
      if (Array.isArray(snap.pbxCalls)) {
        const byId = new Set();
        const byComp = new Set();
        const nextPbx = [];
        for (const existing of d.pbxCalls || []) {
          if (!existing || typeof existing !== 'object') continue;
          nextPbx.push(existing);
          if (existing.id) byId.add(existing.id);
          const ck = pbxCallCompositeKey(existing);
          if (ck) byComp.add(ck);
        }
        for (const raw of snap.pbxCalls) {
          const norm = normalizePbxCallRecord(raw);
          if (!norm) continue;
          if (!norm.id && !norm.phone && !norm.date) continue;
          const ck = pbxCallCompositeKey(norm);
          if ((norm.id && byId.has(norm.id)) || (ck && byComp.has(ck))) continue;
          if (norm.id) byId.add(norm.id);
          if (ck) byComp.add(ck);
          nextPbx.push(norm);
        }
        d.pbxCalls = nextPbx;
      }

      // 8) promises[] (وعده‌های مشتری — با حفظ سازگاری کامل با اسنپ‌شات‌های قدیمی بدون promises)
      if (Array.isArray(snap.promises)) {
        const byId = new Map();
        for (const existing of d.promises || []) {
          const norm = normalizePromiseRecord(existing);
          if (norm) byId.set(norm.id, norm);
        }
        for (const raw of snap.promises) {
          const norm = normalizePromiseRecord(raw);
          if (!norm) continue;
          const prev = byId.get(norm.id);
          if (!prev) {
            byId.set(norm.id, norm);
          } else {
            byId.set(norm.id, {
              ...norm,
              ...prev,
              doneAt: prev.doneAt || norm.doneAt || null,
              dueAt: Math.max(Number(prev.dueAt) || 0, Number(norm.dueAt) || 0) || prev.dueAt,
            });
          }
        }
        d.promises = Array.from(byId.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      } else if (!Array.isArray(d.promises)) {
        d.promises = [];
      }

      // 9) dailyHandled (تاریخچه رسیدگی روزانه در صف اپراتور)
      if (snap.dailyHandled && typeof snap.dailyHandled === 'object' && !Array.isArray(snap.dailyHandled)) {
        const todayIso = toJalaliISO();
        const prevMap = d.dailyHandled && typeof d.dailyHandled === 'object' ? d.dailyHandled : {};
        const nextHandled = {};
        for (const [dayKey, dayEntries] of Object.entries({ ...snap.dailyHandled, ...prevMap })) {
          const diff = daysBetweenJalali(dayKey, todayIso);
          if (diff === null || diff > 2 || diff < -1) continue;
          if (!dayEntries || typeof dayEntries !== 'object') continue;
          nextHandled[dayKey] = { ...(snap.dailyHandled[dayKey] || {}), ...(prevMap[dayKey] || {}) };
        }
        d.dailyHandled = nextHandled;
      } else if (!d.dailyHandled || typeof d.dailyHandled !== 'object') {
        d.dailyHandled = {};
      }
    });
  }

  setCustomerCodesBatch(pairs = []) {
    if (!Array.isArray(pairs) || !pairs.length) return 0;
    const customers = this.#data.codes.customers || {};
    const used = this.#getUsedCustCodes();
    let maxNext = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001);
    let added = 0;
    for (const [rawPhone, desiredCode] of pairs) {
      const canonPhone = toCanonicalPhone(rawPhone);
      const code = Number(desiredCode);
      if (!canonPhone || !Number.isInteger(code) || code < 1001) continue;
      if (customers[canonPhone] || used.has(code)) continue;
      customers[canonPhone] = code;
      used.add(code);
      if (code >= maxNext) maxNext = code + 1;
      added += 1;
    }
    if (added > 0) {
      this.#data.codes.customers = customers;
      this.#data.codes.nextCustomerCode = maxNext;
      this.version += 1;
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return added;
  }

  ensureCustomerCodesBatch(entries = []) {
    if (!entries) return 0;
    const customers = this.#data.codes.customers || (this.#data.codes.customers = {});
    let used = null;
    let next = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001);
    let added = 0;
    for (const entry of entries) {
      if (!entry) continue;
      const canonPhone = entry[0];
      if (!canonPhone || customers[canonPhone]) continue;
      if (!used) used = this.#getUsedCustCodes();
      let assigned = null;
      const pref = Number(entry[1]);
      if (Number.isInteger(pref) && pref >= 1001 && !used.has(pref)) {
        assigned = pref;
      } else {
        while (used.has(next)) next += 1;
        assigned = next;
      }
      customers[canonPhone] = assigned;
      used.add(assigned);
      if (assigned + 1 > next) next = assigned + 1;
      added += 1;
    }
    if (added > 0) {
      this.#data.codes.nextCustomerCode = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001, next);
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return added;
  }

  ensureCustomerCode(canonPhone, preferredCode = null) {
    if (!canonPhone) return null;
    const customers = this.#data.codes.customers;
    if (!customers[canonPhone]) {
      const used = this.#getUsedCustCodes();
      let assigned = null;
      const pref = Number(preferredCode);
      if (Number.isInteger(pref) && pref >= 1001 && !used.has(pref)) {
        assigned = pref;
      } else {
        let next = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001);
        while (used.has(next)) next += 1;
        assigned = next;
      }
      customers[canonPhone] = assigned;
      used.add(assigned);
      this.#data.codes.nextCustomerCode = Math.max(
        1001,
        Number(this.#data.codes.nextCustomerCode) || 1001,
        assigned + 1
      );
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return customers[canonPhone];
  }

  setCustomerCode(canonPhone, desiredCode) {
    const code = Number(desiredCode);
    if (!canonPhone || !Number.isInteger(code) || code < 1001) return null;
    const conflict = Object.entries(this.#data.codes.customers).find(
      ([ph, c]) => Number(c) === code && ph !== canonPhone
    );
    if (conflict) return null;
    const prev = Number(this.#data.codes.customers[canonPhone]);
    this.#data.codes.customers[canonPhone] = code;
    if (this.#usedCustCodes) {
      if (Number.isInteger(prev) && prev >= 1001) this.#usedCustCodes.delete(prev);
      this.#usedCustCodes.add(code);
    }
    if (code >= (Number(this.#data.codes.nextCustomerCode) || 1001)) {
      this.#data.codes.nextCustomerCode = code + 1;
    }
    writeLs(CRM_KEYS.codes, this.#data.codes);
    return code;
  }

  findPhoneByCustomerCode(customerCode) {
    const code = Number(customerCode);
    if (!Number.isInteger(code) || code < 1001) return '';
    const entry = Object.entries(this.#data.codes.customers).find(([, c]) => Number(c) === code);
    return entry ? entry[0] : '';
  }

  ensureOrderCodes(orders, { deferPersist = false } = {}) {
    const orderCodes = this.#data.codes.orders;
    const missing = [];
    let needSeq = false;
    for (let i = 0; i < orders.length; i += 1) {
      const o = orders[i];
      if (o?.id && !orderCodes[o.id]) {
        missing.push(o);
        if (!(Number(o.code) >= 1001)) needSeq = true;
      }
    }
    if (missing.length === 0) return false;

    let next = Math.max(1001, Number(this.#data.codes.nextOrderCode) || 1001);
    if (!needSeq) {
      for (let i = 0; i < missing.length; i += 1) {
        const o = missing[i];
        const c = Number(o.code);
        orderCodes[o.id] = c;
        if (c + 1 > next) next = c + 1;
      }
    } else {
      missing.sort((a, b) => {
        const ad = a.date || '';
        const bd = b.date || '';
        return ad < bd ? -1 : ad > bd ? 1 : 0;
      });
      for (let i = 0; i < missing.length; i += 1) {
        const o = missing[i];
        if (orderCodes[o.id]) continue;
        const c = Number(o.code) >= 1001 ? Number(o.code) : next;
        orderCodes[o.id] = c;
        next = Math.max(next + 1, c + 1);
      }
    }
    this.#data.codes.nextOrderCode = next;
    this.version += 1;
    if (!deferPersist) {
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return true;
  }

  flushCodes() {
    writeLs(CRM_KEYS.codes, this.#data.codes);
  }

  getDetailsOpenState() {
    return readLs(CRM_KEYS.uiDetails, { orders: true, taste: true });
  }

  setDetailOpenState(sectionKey, isOpen) {
    const cur = this.getDetailsOpenState();
    cur[sectionKey] = Boolean(isOpen);
    writeLs(CRM_KEYS.uiDetails, cur);
  }

  /**
   * شناسایی رکوردهای کاملاً خالی در مخزن CRM (بدون دست زدن به هیچ مشتری، تولد، یادداشت، تماس یا کد)
   */
  inspectLowRiskBloat() {
    const d = this.#data || {};
    const emptyCrmKeys = Object.entries(d.crm || {})
      .filter(([, v]) => !v || (typeof v === 'object' && !v.mmdd && !v.full))
      .map(([k]) => k);
    const emptyCxKeys = Object.entries(d.cx || {})
      .filter(([, v]) => {
        if (!v || typeof v !== 'object') return true;
        return (
          !v.name &&
          !v.city &&
          !v.instagram &&
          !v.note &&
          !v.del &&
          (!Array.isArray(v.expenses) || v.expenses.length === 0)
        );
      })
      .map(([k]) => k);
    const emptyOmKeys = Object.entries(d.om || {})
      .filter(([, v]) => {
        if (!v || typeof v !== 'object') return true;
        return Object.entries(v).every(([ek, ev]) => ek === 'u' || ev === '' || ev === null || ev === undefined);
      })
      .map(([k]) => k);
    const emptyCdKeys = Object.entries(d.cd || {})
      .filter(([, v]) => {
        if (!v || typeof v !== 'object') return true;
        const hasTaste = v.taste && typeof v.taste === 'object' && Object.values(v.taste).some((tv) => Boolean(tv));
        return (
          !Number(v.sourceMask) &&
          !v.feedback &&
          !v.nextCall &&
          !v.questionnaire &&
          !v.referredBy &&
          !(Number(v.referralsCount) > 0) &&
          (!Array.isArray(v.notes) || v.notes.length === 0) &&
          (!Array.isArray(v.altPhones) || v.altPhones.length === 0) &&
          !hasTaste
        );
      })
      .map(([k]) => k);

    const estBytes =
      emptyCrmKeys.reduce((s, k) => s + k.length + JSON.stringify(d.crm[k] ?? null).length + 4, 0) +
      emptyCxKeys.reduce((s, k) => s + k.length + JSON.stringify(d.cx[k] ?? null).length + 4, 0) +
      emptyOmKeys.reduce((s, k) => s + k.length + JSON.stringify(d.om[k] ?? null).length + 4, 0) +
      emptyCdKeys.reduce((s, k) => s + k.length + JSON.stringify(d.cd[k] ?? null).length + 4, 0);

    return {
      emptyCrmCount: emptyCrmKeys.length,
      emptyCxCount: emptyCxKeys.length,
      emptyOmCount: emptyOmKeys.length,
      emptyCdCount: emptyCdKeys.length,
      totalCount: emptyCrmKeys.length + emptyCxKeys.length + emptyOmKeys.length + emptyCdKeys.length,
      estimatedBytes: estBytes,
      keys: { emptyCrmKeys, emptyCxKeys, emptyOmKeys, emptyCdKeys },
    };
  }

  /**
   * پاک‌سازی ایمن رکوردهای کاملاً خالی در CRM (فقط ریسک کم)
   */
  pruneLowRiskBloat() {
    const info = this.inspectLowRiskBloat();
    if (info.totalCount === 0) return { removedCount: 0, freedBytes: 0 };
    const beforeBytes = JSON.stringify(this.#data).length;
    this.mutate((d) => {
      for (const k of info.keys.emptyCrmKeys) delete d.crm[k];
      for (const k of info.keys.emptyCxKeys) delete d.cx[k];
      for (const k of info.keys.emptyOmKeys) delete d.om[k];
      for (const k of info.keys.emptyCdKeys) delete d.cd[k];
    });
    const afterBytes = JSON.stringify(this.#data).length;
    return {
      removedCount: info.totalCount,
      freedBytes: Math.max(0, beforeBytes - afterBytes),
    };
  }
}

export const crmRepo = new CrmRepository();

/* ---------- تقسیم مقادیر سلیقه ---------- */

export function splitTasteValues(raw, isExcludes = false) {
  const s = String(raw || '').trim();
  if (!s) return [];
  const sep = isExcludes ? /[،,;؛/]+|\s+و\s+/ : /[،,;؛]+/;
  return Array.from(
    new Set(
      s
        .split(sep)
        .map((x) => x.trim())
        .filter(Boolean)
    )
  );
}

/* ---------- ساخت پروفایل یکپارچه برای کل مشتریان و مخاطبان ---------- */

let PROFILES_MEMO = { key: '', value: null };

let accountingDataProvider = null;

export function registerAccountingDataProvider(fn) {
  accountingDataProvider = typeof fn === 'function' ? fn : null;
  PROFILES_MEMO = { key: '', value: null };
}

function resolveAccountingContext(appState) {
  if (appState?.accounting) {
    return { data: appState.accounting, version: appState.accounting.version || 0 };
  }
  const snap = accountingDataProvider ? accountingDataProvider() : null;
  return snap?.data
    ? { data: snap.data, version: `p${snap.version || 0}` }
    : { data: null, version: 0 };
}

function profilesKey(appState) {
  return [
    appState.rev,
    appState.updatedAt,
    (appState.orders || []).length,
    (appState.customers || []).length,
    (appState.calls || []).length,
    appState?.settings?.lapsedBuyerDays,
    resolveAccountingContext(appState).version,
    crmRepo.version,
    toJalaliISO(),
  ].join('|');
}

export function buildAllCustomerProfiles(appState) {
  if (PROFILES_MEMO.value && PROFILES_MEMO.key === profilesKey(appState)) return PROFILES_MEMO.value;
  const value = buildAllCustomerProfilesUncached(appState);
  // ensureOrderCodes داخل ساخت ممکن است نسخه را عوض کند، پس کلید بعد از ساخت محاسبه می‌شود
  PROFILES_MEMO = { key: profilesKey(appState), value };
  return value;
}

export function getAmbiguousCustomerOrders(appState) {
  return buildAllCustomerProfiles(appState).ambiguousOrders || EMPTY_ARR;
}

const EMPTY_OBJ = Object.freeze({});
const EMPTY_ARR = Object.freeze([]);
const DEFAULT_OM_MERGED = Object.freeze({ payment: 'unset', type: 'none', orderCost: 0, cancelled: false });
const EMPTY_TASTE = Object.freeze({
  favProduct: '',
  style: '',
  color: '',
  criteria: '',
  reason: '',
  budget: '',
  excludes: '',
  source: '',
});

const TAG_GOLD = Object.freeze({ key: 'Gold', label: 'Gold', tone: 'gold' });
const TAG_PRO = Object.freeze({ key: 'Pro', label: 'Pro', tone: 'info' });
const TAG_VIP = Object.freeze({ key: 'VIP', label: 'VIP', tone: 'muted' });
const TAG_PHONE_LEAD = Object.freeze({ key: 'phone_lead', label: 'سرنخ (فقط شماره)', tone: 'muted' });
const TAG_CONTACT = Object.freeze({ key: 'contact', label: 'مخاطب (غیرخریدار)', tone: 'info' });
const TAG_BIG_SPENDER = Object.freeze({ key: 'big_spender', label: 'پرخرید', tone: 'gold' });
const TAG_LOYAL = Object.freeze({ key: 'loyal', label: 'وفادار', tone: 'ok' });
const TAG_NEW = Object.freeze({ key: 'new', label: 'جدید', tone: 'ok' });
const TAG_CHURN = Object.freeze({ key: 'churn', label: 'در خطر ریزش', tone: 'bad' });
const TAG_LAPSED = Object.freeze({ key: 'lapsed_buyer', label: 'خریدار قدیمی', tone: 'warn' });
const TAG_RET_EX = Object.freeze({ key: 'ret_ex', label: 'مرجوعی / تعویض', tone: 'warn' });
const TAG_SALES_LEAD = Object.freeze({ key: 'sales_lead', label: 'سرنخ فروش', tone: 'gold' });
const TAG_QUEST = Object.freeze({ key: 'questionnaire', label: 'پرسشنامه', tone: 'info' });
const TAG_REFERRED = Object.freeze({ key: 'referred', label: 'معرفی‌شده', tone: 'info' });

class CustomerProfile {
  constructor() {
    this.phone = '';
    this.displayPhone = '';
    this.code = null;
    this.name = '';
    this.hasRealName = false;
    this.city = '';
    this.instagram = '';
    this.note = '';
    this.birthday = EMPTY_BIRTHDAY;
    this.daysToBirthday = null;
    this.age = null;
    this.birthdayCalledRecently = false;
    this.sourceMask = 0;
    this.sources = EMPTY_ARR;
    this.orders = EMPTY_ARR;
    this.orderCount = 0;
    this.lastOrderDate = '';
    this.daysSinceLastOrder = null;
    this.avgGapDays = null;
    this.grossSales = 0;
    this.totalReturns = 0;
    this.returnCount = 0;
    this.exchangeCount = 0;
    this.cancelCount = 0;
    this.netSales = 0;
    this.orderCostsTotal = 0;
    this.manualExpenses = EMPTY_ARR;
    this.manualCostsTotal = 0;
    this.totalCosts = 0;
    this.netValue = 0;
    this.paymentTotals = null;
    this.totalDeposit = 0;
    this.totalPaid = 0;
    this.totalRemaining = 0;
    this.openBalanceOrdersCount = 0;
    this.successfulCount = 0;
    this.pointsEligibleAmount = 0;
    this.points = 0;
    this.tier = 'none';
    this.tierInfo = null;
    this.nextTier = null;
    this.taste = EMPTY_TASTE;
    this.hasTaste = false;
    this.expertNotes = EMPTY_ARR;
    this.feedback = '';
    this.nextCall = '';
    this.questionnaire = null;
    this.hasQuestionnaire = false;
    this.referredBy = '';
    this.referralsCount = 0;
    this.hasReferral = false;
    this.hasNoAnswerNote = false;
    this.calls = EMPTY_ARR;
    this.callsStats = null;
    this.pbxCalls = EMPTY_ARR;
    this.reminders = EMPTY_ARR;
    this.openReminders = EMPTY_ARR;
    this.promises = EMPTY_ARR;
    this.openPromises = EMPTY_ARR;
    this.overduePromises = EMPTY_ARR;
    this.tags = EMPTY_ARR;
    this.isBuyer = false;
    this.isPhoneOnlyLead = false;
    this.isChurnRisk = false;
    this.isLapsedBuyer = false;
    this._codeStr = '';
    this._todayRef = '';
    this._searchHayCache = undefined;
    this._crmCardHayCache = undefined;
    this._smartNoteCache = undefined;
    this._lapsedSubCache = undefined;
    this._orderCodesSetCache = undefined;
    this._orderInsightsCache = undefined;
  }

  _ensureOrderInsights() {
    if (this._orderInsightsCache !== undefined) return this._orderInsightsCache;
    const ords = this.orders;
    const len = ords ? ords.length : 0;
    if (len === 0) {
      this._orderInsightsCache = { topProducts: [], topColors: [], topSizes: [], dominantPayment: 'unset' };
      return this._orderInsightsCache;
    }
    const productCounts = new Map();
    const colorCounts = new Map();
    const sizeCounts = new Map();
    const paymentCounts = new Map();
    for (let i = 0; i < len; i += 1) {
      const o = ords[i];
      if (o.om?.cancelled || o.status === 'cancelled') continue;
      const oLines = deriveOrderLines(o);
      const isMulti = oLines.length > 1;
      for (const ln of oLines) {
        const qty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
        const pName = cleanProductCached(ln.name || (isMulti ? '' : o.product));
        if (pName) productCounts.set(pName, (productCounts.get(pName) || 0) + qty);
        const cs = detectColorAndSize(
          ln.name || (isMulti ? '' : o.product),
          ln.color || (isMulti ? '' : o.color),
          ln.size || (isMulti ? '' : o.size)
        );
        if (cs.color) colorCounts.set(cs.color, (colorCounts.get(cs.color) || 0) + qty);
        if (cs.size) sizeCounts.set(cs.size, (sizeCounts.get(cs.size) || 0) + qty);
      }
      const pm = o.om?.payment || 'unset';
      if (pm !== 'unset') paymentCounts.set(pm, (paymentCounts.get(pm) || 0) + 1);
    }
    this._orderInsightsCache = {
      topProducts: mapToSortedEntries(productCounts),
      topColors: mapToSortedEntries(colorCounts),
      topSizes: mapToSortedEntries(sizeCounts),
      dominantPayment: mapDominantKey(paymentCounts),
    };
    return this._orderInsightsCache;
  }

  get topProducts() {
    return this._ensureOrderInsights().topProducts;
  }

  get topColors() {
    return this._ensureOrderInsights().topColors;
  }

  get topSizes() {
    return this._ensureOrderInsights().topSizes;
  }

  get dominantPayment() {
    return this._ensureOrderInsights().dominantPayment;
  }

  get _searchHay() {
    if (this._searchHayCache !== undefined) return this._searchHayCache;
    let prodStr = '';
    const tp = this.topProducts;
    for (let i = 0; i < tp.length; i += 1) {
      if (i > 0) prodStr += ' ';
      prodStr += tp[i][0];
    }
    const val = normalizePersian(
      `${this.name} ${this.displayPhone} ${this.phone} ${this.city} ${this.instagram} ${this.lastOrderDate} ${prodStr}`
    );
    this._searchHayCache = val;
    return val;
  }

  get _crmCardHay() {
    if (this._crmCardHayCache !== undefined) return this._crmCardHayCache;
    let noteStr = '';
    for (let i = 0; i < this.expertNotes.length; i += 1) {
      if (i > 0) noteStr += ' ';
      noteStr += this.expertNotes[i].text || '';
    }
    const t = this.taste;
    const val = normalizePersian(
      `${this.name} ${this.displayPhone} ${this.city} ${t.favProduct} ${t.style} ${t.color} ${t.criteria} ${t.reason} ${t.budget} ${t.excludes} ${t.source} ${this.note} ${this.feedback} ${noteStr}`
    );
    this._crmCardHayCache = val;
    return val;
  }

  get _orderCodesSet() {
    if (this._orderCodesSetCache !== undefined) return this._orderCodesSetCache;
    if (!this.orders || this.orders.length === 0) {
      this._orderCodesSetCache = null;
      return null;
    }
    const s = new Set();
    for (let i = 0; i < this.orders.length; i += 1) {
      s.add(String(this.orders[i].stableCode));
    }
    this._orderCodesSetCache = s;
    return s;
  }

  get smartNote() {
    if (this._smartNoteCache !== undefined) return this._smartNoteCache;
    const val = buildSmartNote(this, this._todayRef);
    this._smartNoteCache = val;
    return val;
  }

  get lapsedSubtitle() {
    if (!this.isLapsedBuyer) return '';
    if (this._lapsedSubCache !== undefined) return this._lapsedSubCache;
    const val = `${faNumber(this.orderCount)} بار خرید کرده، ${faNumber(this.daysSinceLastOrder)} روز است نیامده`;
    this._lapsedSubCache = val;
    return val;
  }
}

const ZERO_PAYMENT_TOTALS = Object.freeze({
  totalPayable: 0,
  totalDeposit: 0,
  totalPaid: 0,
  totalRemaining: 0,
  openBalanceOrdersCount: 0,
  openBalanceOrders: EMPTY_ARR,
  totalPlatformReceivable: 0,
  platformPendingOrdersCount: 0,
  settlementStatus: 'none',
  settlementLabel: 'بدون سفارش',
  settlementTone: 'muted',
});
const ZERO_TIER_INFO = calculateCustomerTier({ orderCount: 0, totalAmount: 0 });
const ZERO_CALLS_STATS = Object.freeze({ total: 0, answered: 0, missed: 0, lastCall: null });

function groupByPhoneAndCollect(list, phoneSet) {
  const m = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const x = list[i];
    const p = toCanonicalPhone(x.phone);
    if (!p) continue;
    phoneSet.add(p);
    const a = m.get(p);
    if (a) a.push(x);
    else m.set(p, [x]);
  }
  return m;
}

const CLEAN_PROD_CACHE = new Map();
function cleanProductCached(raw) {
  if (!raw) return '';
  if (typeof raw !== 'string') return cleanText(raw, 90);
  const hit = CLEAN_PROD_CACHE.get(raw);
  if (hit !== undefined) return hit;
  const val = cleanText(raw, 90);
  if (CLEAN_PROD_CACHE.size > 4000) CLEAN_PROD_CACHE.clear();
  CLEAN_PROD_CACHE.set(raw, val);
  return val;
}

function mapToSortedEntries(map) {
  const sz = map.size;
  if (sz === 0) return [];
  if (sz === 1) {
    return [map.entries().next().value];
  }
  if (sz === 2) {
    const it = map.entries();
    const a = it.next().value;
    const b = it.next().value;
    return b[1] > a[1] ? [b, a] : [a, b];
  }
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}

function mapDominantKey(map) {
  if (map.size === 0) return 'unset';
  let bestKey = 'unset';
  let bestVal = -1;
  for (const [k, v] of map) {
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  return bestKey;
}

function buildAllCustomerProfilesUncached(appState) {
  const data = crmRepo.getData();
  const accounting = resolveAccountingContext(appState).data;
  const rawOrders = appState.orders || EMPTY_ARR;
  const orders = [];
  for (let i = 0; i < rawOrders.length; i += 1) {
    if (!rawOrders[i].archived) orders.push(rawOrders[i]);
  }
  const rawCustomers = appState.customers || EMPTY_ARR;
  const appCalls = appState.calls || EMPTY_ARR;
  const orderCodesChanged = crmRepo.ensureOrderCodes(orders, { deferPersist: true });

  // گروه‌بندی مشتریان بر اساس customerId پایدار (fallback شماره فقط برای سفارش قدیمی تک‌مالک)
  const phoneSet = new Set();
  const dirListByPhone = new Map();
  const dirCountByPhone = new Map();
  const profileEntries = [];
  const entryById = new Map();
  const entryByRec = new Map();
  const entryByPhone = new Map();
  const ambiguousOrders = [];

  for (let i = 0; i < rawCustomers.length; i += 1) {
    const c = rawCustomers[i];
    if (!c || c.archived) continue;
    const p = toCanonicalPhone(c.phone);
    if (p) {
      phoneSet.add(p);
      dirCountByPhone.set(p, (dirCountByPhone.get(p) || 0) + 1);
      const list = dirListByPhone.get(p);
      if (list) list.push(c);
      else dirListByPhone.set(p, [c]);
    }
  }

  for (let i = 0; i < rawCustomers.length; i += 1) {
    const c = rawCustomers[i];
    if (!c || c.archived) continue;
    const cid = String(c.id || '').trim();
    const p = toCanonicalPhone(c.phone);
    const isSharedPhone = Boolean(p) && (dirCountByPhone.get(p) || 0) > 1;
    const entry = {
      key: cid ? `id_${cid}` : `idx_${i}`,
      id: cid,
      dirRec: c,
      phone: p,
      isSharedPhone,
      orders: [],
    };
    profileEntries.push(entry);
    entryByRec.set(c, entry);
    if (cid && !entryById.has(cid)) entryById.set(cid, entry);
  }

  const getOrCreateLegacyPhoneEntry = (p) => {
    let entry = entryByPhone.get(p);
    if (!entry) {
      entry = { key: `ph_${p}`, id: '', dirRec: null, phone: p, isSharedPhone: false, orders: [] };
      entryByPhone.set(p, entry);
      profileEntries.push(entry);
    }
    return entry;
  };

  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    const cid = String(o.customerId || '').trim();
    const p = toCanonicalPhone(o.phone);
    if (cid) {
      const hit = entryById.get(cid);
      if (hit) hit.orders.push(o);
      else ambiguousOrders.push({ order: o, reason: 'missing_customer_id', customerId: cid, phone: p });
      continue;
    }
    if (p) {
      phoneSet.add(p);
      const owners = dirListByPhone.get(p);
      if (owners && owners.length === 1) {
        const oid = String(owners[0].id || '').trim();
        const hit = (oid ? entryById.get(oid) : null) || entryByRec.get(owners[0]);
        if (hit) hit.orders.push(o);
        else ambiguousOrders.push({ order: o, reason: 'missing_customer_id', phone: p });
      } else if (owners && owners.length > 1) {
        ambiguousOrders.push({ order: o, reason: 'ambiguous_phone', phone: p, candidateIds: owners.map((x) => x.id) });
      } else {
        getOrCreateLegacyPhoneEntry(p).orders.push(o);
      }
    } else {
      ambiguousOrders.push({ order: o, reason: 'missing_identity' });
    }
  }

  const callsByPhone = groupByPhoneAndCollect(appCalls, phoneSet);
  const pbxByPhone = groupByPhoneAndCollect(data.pbxCalls || EMPTY_ARR, phoneSet);
  const remByPhone = groupByPhoneAndCollect(data.rem || EMPTY_ARR, phoneSet);
  const promisesByPhone = new Map();
  for (let i = 0; i < (data.promises || EMPTY_ARR).length; i += 1) {
    const rawPr = data.promises[i];
    if (!rawPr) continue;
    const p = toCanonicalPhone(rawPr.customerId || rawPr.phone);
    if (!p) continue;
    phoneSet.add(p);
    const list = promisesByPhone.get(p);
    if (list) list.push(rawPr);
    else promisesByPhone.set(p, [rawPr]);
  }

  const cxKeys = Object.keys(data.cx || EMPTY_OBJ);
  for (let i = 0; i < cxKeys.length; i += 1) {
    const c = toCanonicalPhone(cxKeys[i]);
    if (c) phoneSet.add(c);
  }
  const crmKeys = Object.keys(data.crm || EMPTY_OBJ);
  for (let i = 0; i < crmKeys.length; i += 1) {
    const c = toCanonicalPhone(crmKeys[i]);
    if (c) phoneSet.add(c);
  }
  const cdKeys = Object.keys(data.cd || EMPTY_OBJ);
  for (let i = 0; i < cdKeys.length; i += 1) {
    const c = toCanonicalPhone(cdKeys[i]);
    if (c) phoneSet.add(c);
  }

  for (const p of phoneSet) {
    if (!dirListByPhone.has(p) && !entryByPhone.has(p)) {
      getOrCreateLegacyPhoneEntry(p);
    }
  }

  const today = toJalaliISO();
  const curJalaliYear = Number(today.slice(0, 4)) || 1405;
  const todayM = Number(today.slice(5, 7)) || 1;
  const todayD = Number(today.slice(8, 10)) || 1;
  const todayDoy = todayM <= 6 ? (todayM - 1) * 31 + todayD : 186 + (todayM - 7) * 30 + todayD;
  const lapsedDays = Math.max(1, Number(appState?.settings?.lapsedBuyerDays) || 60);
  const profiles = [];
  const codeRequests = [];
  const omMap = data.om || EMPTY_OBJ;
  const orderCodesMap = data.codes.orders;
  const custCodesMap = data.codes.customers;

  for (let ei = 0; ei < profileEntries.length; ei += 1) {
    const entry = profileEntries[ei];
    const { dirRec, phone, isSharedPhone } = entry;
    const usePhoneMeta = Boolean(phone) && !isSharedPhone;
    const cx = usePhoneMeta ? (data.cx[phone] || EMPTY_OBJ) : EMPTY_OBJ;
    const cr = usePhoneMeta ? (data.crm[phone] || EMPTY_OBJ) : EMPTY_OBJ;
    const cd = usePhoneMeta ? (data.cd[phone] || EMPTY_OBJ) : EMPTY_OBJ;

    // سفارش‌های این مشتری (مرتب جدیدترین اول)
    const rawMyOrders = entry.orders;
    const myOrders = rawMyOrders.length > 1 ? rawMyOrders.slice() : (rawMyOrders.length ? rawMyOrders : EMPTY_ARR);
    if (myOrders.length > 1) {
      myOrders.sort((a, b) => {
        const ad = a.date || '';
        const bd = b.date || '';
        return bd > ad ? 1 : bd < ad ? -1 : 0;
      });
    }

    // حذف نرم مشتری فقط اگر سفارش نداشته باشد
    if (cx.del && myOrders.length === 0) continue;

    const rawMyCalls = usePhoneMeta ? callsByPhone.get(phone) : undefined;
    const myCalls = rawMyCalls ? (rawMyCalls.length > 1 ? rawMyCalls.slice() : rawMyCalls) : EMPTY_ARR;
    if (myCalls.length > 1) {
      myCalls.sort((a, b) => {
        const ak = `${a.date || ''} ${a.time || ''}`;
        const bk = `${b.date || ''} ${b.time || ''}`;
        return bk > ak ? 1 : bk < ak ? -1 : 0;
      });
    }

    const pbxSrc = usePhoneMeta ? pbxByPhone.get(phone) : undefined;
    let myPbx = EMPTY_ARR;
    if (pbxSrc || myCalls.length > 0) {
      const pbxArr = [];
      const seenPbxIds = new Set();
      if (pbxSrc) {
        for (let j = 0; j < pbxSrc.length; j += 1) {
          const x = pbxSrc[j];
          if (!seenPbxIds.has(x.id)) {
            seenPbxIds.add(x.id);
            pbxArr.push(x);
          }
        }
      }
      for (let j = 0; j < myCalls.length; j += 1) {
        const c = myCalls[j];
        if ((c.topic === 'تماس خط تلفن (PBX)' || c.direction === 'inbound') && !seenPbxIds.has(c.id)) {
          seenPbxIds.add(c.id);
          pbxArr.push({
            id: c.id,
            phone,
            date: c.date,
            time: c.time || '',
            direction: c.direction || 'inbound',
            durationSec: Number(c.durationSec) || 0,
            missed: Boolean(c.missed),
            op: c.op || c.operator || '',
            extPhone: c.extPhone || c.ext || '',
            extName: c.extName || c.operator || c.op || '',
          });
        }
      }
      if (pbxArr.length > 1) {
        pbxArr.sort((a, b) => {
          const ak = `${a.date || ''} ${a.time || ''}`;
          const bk = `${b.date || ''} ${b.time || ''}`;
          return bk > ak ? 1 : bk < ak ? -1 : 0;
        });
        if (pbxArr.length > 25) pbxArr.length = 25;
      }
      if (pbxArr.length > 0) myPbx = pbxArr;
    }

    const rawMyRems = usePhoneMeta ? remByPhone.get(phone) : undefined;
    const myReminders = rawMyRems ? (rawMyRems.length > 1 ? rawMyRems.slice() : rawMyRems) : EMPTY_ARR;
    if (myReminders.length > 1) {
      myReminders.sort((a, b) => {
        const ad = a.date || '';
        const bd = b.date || '';
        return ad < bd ? -1 : ad > bd ? 1 : 0;
      });
    }

    // اولویت نام: دستی CX > دفترچه پایه > آخرین سفارش
    const latestOrder = myOrders[0] || null;
    const rawName = cleanText(cx.name, 80) || cleanText(dirRec?.name, 80) || cleanText(latestOrder?.customerName, 80);
    const name = rawName || 'بدون نام';
    const hasRealName = Boolean(rawName);
    const city = cleanText(cx.city, 50) || cleanText(dirRec?.city, 50) || cleanText(latestOrder?.city, 50) || '';
    const instagram = cx.instagram ? cleanText(cx.instagram, 50).replace(/^@+/, '') : '';

    // تولد و سن
    const rawBday = cr.full || cr.mmdd || dirRec?.birthday || '';
    const bParsed = rawBday ? parseBirthdayInput(rawBday) : EMPTY_BIRTHDAY;
    let daysToBirthday = null;
    if (bParsed.mmdd) {
      const bm = (bParsed.mmdd.charCodeAt(0) - 48) * 10 + (bParsed.mmdd.charCodeAt(1) - 48);
      const bd = (bParsed.mmdd.charCodeAt(3) - 48) * 10 + (bParsed.mmdd.charCodeAt(4) - 48);
      const bDoy = bm <= 6 ? (bm - 1) * 31 + bd : 186 + (bm - 7) * 30 + bd;
      const diff = bDoy - todayDoy;
      daysToBirthday = diff >= 0 ? diff : diff + 365;
    }
    const age = bParsed.birthYear ? Math.max(1, curJalaliYear - bParsed.birthYear) : null;

    // محاسبات مالی و سابقه خرید
    let grossSales = 0;
    let totalReturns = 0;
    let returnCount = 0;
    let exchangeCount = 0;
    let cancelCount = 0;
    let orderCostsTotal = 0;
    let successfulCount = 0;
    let pointsEligibleAmount = 0;
    let tierOrderCount = 0;
    let tierTotalAmount = 0;

    const myOrderLen = myOrders.length;
    const orderSummaries = myOrderLen > 0 ? new Array(myOrderLen) : EMPTY_ARR;
    const nonCancelOrders = myOrderLen > 0 ? [] : EMPTY_ARR;
    let totalPayable = 0;
    let totalDeposit = 0;
    let totalPaid = 0;
    let totalRemaining = 0;
    let totalPlatformReceivable = 0;
    let platformPendingOrdersCount = 0;
    let openBalanceOrdersCount = 0;
    let openBalanceOrders = EMPTY_ARR;

    for (let oi = 0; oi < myOrderLen; oi += 1) {
      const o = myOrders[oi];
      const om = omMap[o.id] || EMPTY_OBJ;
      const amount = orderAmountToman(o);
      const isCancelled = Boolean(om.cancelled) || o.status === 'cancelled';
      const payMethod = om.payment && om.payment !== 'unset'
        ? om.payment
        : detectPaymentMethod(o.paymentMethod || o.notes || '', 'unset');
      const ordCost =
        om.orderCost !== undefined && om.orderCost !== ''
          ? Number(om.orderCost) || 0
          : o.accounting
            ? (Number(o.accounting.shipCost) || 0) +
              (Number(o.accounting.packCost) || 0) +
              (Number(o.accounting.otherCost) || 0)
            : 0;
      const type = om.type || (o.status === 'exchange' ? 'exchange' : 'none');
      let returned = 0;
      let exchangeSummary = '';

      if (isCancelled) {
        cancelCount += 1;
      } else {
        grossSales += amount;
        orderCostsTotal += ordCost;
        if (om.ws !== 'cancelled') {
          tierOrderCount += 1;
          tierTotalAmount += Math.max(0, Math.round(amount));
        }

        if (type === 'return') {
          returnCount += 1;
          returned = Number(om.returnAmount) > 0 ? Number(om.returnAmount) : amount;
          totalReturns += returned;
        } else if (type === 'exchange') {
          exchangeCount += 1;
          const oldP = cleanText(om.oldProduct || o.product, 80);
          const newP = cleanText(om.newProduct || o.product, 80);
          const newPrice = Number(om.newPrice) > 0 ? Number(om.newPrice) : amount;
          returned =
            om.returnAmount !== undefined && om.returnAmount !== '' && Number(om.returnAmount) !== 0
              ? Number(om.returnAmount)
              : amount - newPrice;
          if (returned > 0) totalReturns += returned;
          const diffSign = returned >= 0 ? `−${formatToman(returned)}` : `+${formatToman(Math.abs(returned))}`;
          exchangeSummary = `تعویض: ${oldP} ← ${newP} (${diffSign})`;
        }

        // خرید موفق برای باشگاه مشتریان
        const isShippedOrHist =
          o.status === 'shipped' || o.status === 'delivered' || o.status === 'exchange' || o.status === 'hist';
        if (isShippedOrHist && !om.depositOnly && type !== 'return' && amount > 0) {
          successfulCount += 1;
          pointsEligibleAmount += Math.max(0, amount - Math.max(0, returned));
        }
      }

      const omMerged = om === EMPTY_OBJ
        ? (payMethod === 'unset' && type === 'none' && ordCost === 0 && !isCancelled
            ? DEFAULT_OM_MERGED
            : { payment: payMethod, type, orderCost: ordCost, cancelled: isCancelled })
        : { ...om, payment: payMethod, type, orderCost: ordCost, cancelled: isCancelled };
      const stableCode = orderCodesMap[o.id] || o.code || 1001;
      const ordFinRec = accounting?.orderFin?.[o.id] || null;
      const isSimpleCashOrUnset =
        !ordFinRec &&
        (payMethod === 'unset' || payMethod === 'cash' || payMethod === 'other') &&
        (!o.paymentMethod || o.paymentMethod === 'cash' || o.paymentMethod === 'other' || o.paymentMethod === 'unset');
      const payment =
        om === EMPTY_OBJ &&
        isSimpleCashOrUnset &&
        !isCancelled &&
        o.status !== 'canceled' &&
        type === 'none' &&
        !(o.returns && o.returns.length) &&
        !(o.depositRial > 0) &&
        !(o.depositToman > 0) &&
        !(Number(o.deposit) > 0)
          ? {
              gross: amount,
              payable: amount,
              deposit: 0,
              paid: amount,
              remaining: 0,
              returnAmount: 0,
              depositOnly: false,
              cancelled: false,
              hasDeposit: false,
              hasRemaining: false,
              isPlatform: false,
              platformKey: '',
              platformLabel: '',
              platformFee: 0,
              platformNetExpected: 0,
              platformReceivable: 0,
              status: 'settled',
              label: 'تسویه‌شده',
              tone: 'ok',
            }
          : null;
      const summaryOrd = {
        ...o,
        stableCode,
        amountToman: amount,
        om: omMerged,
        payment,
        returned,
        exchangeSummary,
        unshipped: !isCancelled && (o.status === 'pending' || o.status === 'packing'),
      };
      const payOpts = accounting?.platformConfigs || accounting?.settings
        ? { platformConfigs: accounting?.platformConfigs || null, settings: accounting?.settings || null }
        : null;
      const resolvedPay = payment || calculateOrderPaymentStatus(summaryOrd, omMerged, ordFinRec, payOpts);
      if (!payment) summaryOrd.payment = resolvedPay;
      orderSummaries[oi] = summaryOrd;
      if (!isCancelled) nonCancelOrders.push(summaryOrd);
      if (!resolvedPay.cancelled) {
        totalPayable += resolvedPay.payable;
        totalDeposit += resolvedPay.deposit;
        totalPaid += resolvedPay.paid;
        totalRemaining += resolvedPay.remaining;
        totalPlatformReceivable += resolvedPay.platformReceivable || 0;
        if (resolvedPay.status === 'platform_pending') platformPendingOrdersCount += 1;
        if (resolvedPay.hasRemaining) {
          openBalanceOrdersCount += 1;
          if (openBalanceOrders === EMPTY_ARR) openBalanceOrders = [];
          openBalanceOrders.push({
            orderId: o.id,
            code: stableCode || '',
            product: o.product || '',
            ...resolvedPay,
          });
        }
      }
    }

    const paymentTotals = myOrderLen === 0
      ? ZERO_PAYMENT_TOTALS
      : (() => {
          const settlementStatus =
            totalRemaining > 0
              ? totalPaid > 0
                ? 'partial'
                : 'unpaid'
              : totalPayable > 0
                ? 'settled'
                : 'none';
          return {
            totalPayable,
            totalDeposit,
            totalPaid,
            totalRemaining,
            openBalanceOrdersCount,
            openBalanceOrders,
            totalPlatformReceivable,
            platformPendingOrdersCount,
            settlementStatus,
            settlementLabel:
              settlementStatus === 'partial'
                ? 'دارای مانده بیعانه'
                : settlementStatus === 'unpaid'
                  ? 'در انتظار تسویه'
                  : settlementStatus === 'settled'
                    ? 'تسویه‌شده'
                    : 'بدون سفارش',
            settlementTone:
              settlementStatus === 'partial'
                ? 'warn'
                : settlementStatus === 'unpaid'
                  ? 'bad'
                  : settlementStatus === 'settled'
                    ? 'ok'
                    : 'muted',
          };
        })();

    const manualExpenses = Array.isArray(cx.expenses) && cx.expenses.length > 0 ? cx.expenses : EMPTY_ARR;
    let manualCostsTotal = 0;
    for (let i = 0; i < manualExpenses.length; i += 1) {
      manualCostsTotal += Number(manualExpenses[i].amount) || 0;
    }
    const netSales = Math.max(0, grossSales - totalReturns);
    const totalCosts = orderCostsTotal + manualCostsTotal;
    const netValue = netSales - totalCosts;

    // امتیاز و سطح باشگاه مشتریان از طریق تابع مشترک و یکتای tiers.js
    // هر سفارش ثبت‌شده و غیرلغوشده = ۵ امتیاز + هر ۱ میلیون تومان = ۱ امتیاز (floor)
    const tierInfo = tierOrderCount === 0
      ? ZERO_TIER_INFO
      : calculateCustomerTier({ orderCount: tierOrderCount, totalAmount: tierTotalAmount });
    const points = tierInfo.points;
    const tier = tierInfo.tier;
    const nextTier = tierInfo.nextTier;
    successfulCount = tierInfo.orderCount;
    pointsEligibleAmount = tierInfo.totalAmount;

    // فاصله زمانی بین خریدها
    const orderCount = nonCancelOrders.length;
    const lastOrderDate = nonCancelOrders[0]?.date || '';
    const daysSinceLastOrder = lastOrderDate ? daysBetweenJalali(lastOrderDate, today) : null;

    let avgGapDays = null;
    if (orderCount >= 2) {
      let gapSum = 0;
      let gapCnt = 0;
      for (let i = orderCount - 2; i >= 0; i -= 1) {
        const g = daysBetweenJalali(nonCancelOrders[i + 1].date, nonCancelOrders[i].date);
        if (g !== null && g >= 0) {
          gapSum += g;
          gapCnt += 1;
        }
      }
      if (gapCnt > 0) {
        avgGapDays = Math.max(1, Math.round(gapSum / gapCnt));
      }
    }

    // منابع اطلاعات (بیت‌ماسک)
    let sourceMask = Number(cd.sourceMask) || 0;
    if (dirRec) sourceMask |= 1;
    if (bParsed.mmdd) sourceMask |= 2;
    let sources = EMPTY_ARR;
    if (sourceMask !== 0 || orderCount > 0) {
      sources = [];
      if (sourceMask !== 0) {
        for (let i = 0; i < SOURCE_FLAGS.length; i += 1) {
          if ((sourceMask & SOURCE_FLAGS[i].bit) !== 0) sources.push(SOURCE_FLAGS[i].label);
        }
      }
      if (orderCount > 0) sources.push('سفارش‌ها');
    }

    // سلیقه‌ها
    let taste;
    let hasTaste;
    if (!cd.taste && !dirRec?.favoriteStyle && !dirRec?.favoriteColor) {
      taste = EMPTY_TASTE;
      hasTaste = false;
    } else {
      taste = {
        favProduct: cleanText(cd.taste?.favProduct, 120),
        style: cleanText(cd.taste?.style || dirRec?.favoriteStyle, 100),
        color: cleanText(cd.taste?.color || dirRec?.favoriteColor, 100),
        criteria: cleanText(cd.taste?.criteria, 120),
        reason: cleanText(cd.taste?.reason, 120),
        budget: cleanText(cd.taste?.budget, 80),
        excludes: cleanText(cd.taste?.excludes, 150),
        source: cleanText(cd.taste?.source, 80),
      };
      hasTaste = Boolean(
        taste.favProduct || taste.style || taste.color || taste.criteria || taste.reason || taste.budget || taste.excludes || taste.source
      );
    }

    // آمار تماس‌ها + بررسی تماس تولد در ۳۰ روز اخیر + بی‌پاسخ در یک عبور
    let birthdayCalledRecently = false;
    let callsAnswered = 0;
    let callsMissed = 0;
    let hasMissedCallResult = false;
    for (let i = 0; i < myCalls.length; i += 1) {
      const c = myCalls[i];
      if (!birthdayCalledRecently && c.topic === 'تماس تولد و آشنایی') {
        const d = daysBetweenJalali(c.date, today);
        if (d !== null && d >= 0 && d <= 30) birthdayCalledRecently = true;
      }
      if (c.result === 'پاسخ داده شد' || c.result === 'سفارش ثبت شد') callsAnswered += 1;
      if (c.result === 'بی‌پاسخ' || c.missed) callsMissed += 1;
      if (c.result === 'بی‌پاسخ') hasMissedCallResult = true;
    }
    const callsStats = myCalls.length === 0
      ? ZERO_CALLS_STATS
      : {
          total: myCalls.length,
          answered: callsAnswered,
          missed: callsMissed,
          lastCall: myCalls[0] || null,
        };

    const expertNotes = Array.isArray(cd.notes) ? cd.notes : [];
    let hasNoAnswerNote = hasMissedCallResult;
    if (!hasNoAnswerNote && (cx.note || expertNotes.length > 0)) {
      if (cx.note && NO_ANSWER_REGEX.test(cx.note)) {
        hasNoAnswerNote = true;
      } else {
        for (let i = 0; i < expertNotes.length; i += 1) {
          if (expertNotes[i].text && NO_ANSWER_REGEX.test(expertNotes[i].text)) {
            hasNoAnswerNote = true;
            break;
          }
        }
      }
    }

    let preferredCode = Number(dirRec?.code) >= 1001 ? Number(dirRec.code) : null;
    if (!preferredCode) {
      for (let i = 0; i < myOrders.length; i += 1) {
        const ccNum = Number(myOrders[i].customerCode);
        if (ccNum >= 1001) {
          preferredCode = ccNum;
          break;
        }
      }
    }
    const code = (dirRec && Number(dirRec.code) >= 1001)
      ? Number(dirRec.code)
      : (usePhoneMeta ? (custCodesMap[phone] || null) : null);
    if (!code && usePhoneMeta) codeRequests.push([phone, preferredCode]);
    const hasQuestionnaire = Boolean(cd.questionnaire && Object.values(cd.questionnaire).some(Boolean));
    const hasReferral = Boolean(cd.referredBy || (sourceMask & 16));
    const displayPhone = phone ? `0${phone.slice(2)}` : '';
    const noteText = cx.note || dirRec?.notes ? cleanText(cx.note || dirRec?.notes || '', 500) : '';
    const feedbackText = cd.feedback ? cleanText(cd.feedback, 300) : '';
    const openReminders = myReminders.length > 0 ? myReminders.filter((r) => !r.done) : EMPTY_ARR;

    const profileObj = new CustomerProfile();
    profileObj.id = entry.id || '';
    profileObj.customerId = entry.id || '';
    profileObj.sharedPhone = isSharedPhone;
    profileObj.phone = phone;
    profileObj.displayPhone = displayPhone;
    profileObj.code = code;
    profileObj.name = name;
    profileObj.hasRealName = hasRealName;
    if (city) profileObj.city = city;
    if (instagram) profileObj.instagram = instagram;
    if (noteText) profileObj.note = noteText;
    profileObj.birthday = bParsed;
    profileObj.daysToBirthday = daysToBirthday;
    profileObj.age = age;
    profileObj.birthdayCalledRecently = birthdayCalledRecently;
    profileObj.sourceMask = sourceMask;
    profileObj.sources = sources;
    profileObj.orders = orderSummaries;
    profileObj.orderCount = orderCount;
    profileObj.lastOrderDate = lastOrderDate;
    profileObj.daysSinceLastOrder = daysSinceLastOrder;
    profileObj.avgGapDays = avgGapDays;
    profileObj.grossSales = grossSales;
    profileObj.totalReturns = totalReturns;
    profileObj.returnCount = returnCount;
    profileObj.exchangeCount = exchangeCount;
    profileObj.cancelCount = cancelCount;
    profileObj.netSales = netSales;
    profileObj.orderCostsTotal = orderCostsTotal;
    profileObj.manualExpenses = manualExpenses.length ? manualExpenses : EMPTY_ARR;
    profileObj.manualCostsTotal = manualCostsTotal;
    profileObj.totalCosts = totalCosts;
    profileObj.netValue = netValue;
    profileObj.paymentTotals = paymentTotals;
    profileObj.totalDeposit = paymentTotals.totalDeposit;
    profileObj.totalPaid = paymentTotals.totalPaid;
    profileObj.totalRemaining = paymentTotals.totalRemaining;
    profileObj.openBalanceOrdersCount = paymentTotals.openBalanceOrdersCount;
    profileObj.successfulCount = successfulCount;
    profileObj.pointsEligibleAmount = pointsEligibleAmount;
    profileObj.points = points;
    profileObj.tier = tier;
    profileObj.tierInfo = tierInfo;
    profileObj.nextTier = nextTier;
    profileObj.taste = taste;
    profileObj.hasTaste = hasTaste;
    profileObj.rawRecordCount = dirCountByPhone.get(phone) || 0;
    profileObj.expertNotes = expertNotes.length ? expertNotes : EMPTY_ARR;
    if (feedbackText) profileObj.feedback = feedbackText;
    if (cd.nextCall) profileObj.nextCall = cleanText(cd.nextCall, 20);
    if (cd.questionnaire) profileObj.questionnaire = cd.questionnaire;
    profileObj.hasQuestionnaire = hasQuestionnaire;
    if (cd.referredBy) profileObj.referredBy = cleanText(cd.referredBy, 80);
    profileObj.referralsCount = Number(cd.referralsCount) || 0;
    profileObj.hasReferral = hasReferral;
    profileObj.hasNoAnswerNote = hasNoAnswerNote;
    profileObj.calls = myCalls.length ? myCalls : EMPTY_ARR;
    profileObj.callsStats = callsStats;
    profileObj.pbxCalls = myPbx.length ? myPbx : EMPTY_ARR;
    profileObj.reminders = myReminders.length ? myReminders : EMPTY_ARR;
    profileObj.openReminders = openReminders;
    const rawMyPromises = usePhoneMeta ? promisesByPhone.get(phone) : undefined;
    const myPromises = rawMyPromises ? rawMyPromises.slice().sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0)) : EMPTY_ARR;
    const openProm = myPromises.length > 0 ? myPromises.filter((pr) => !pr.doneAt) : EMPTY_ARR;
    const nowMs = Date.now();
    const overdueProm = openProm.length > 0 ? openProm.filter((pr) => isPromiseOverdue(pr, nowMs)) : EMPTY_ARR;
    profileObj.promises = myPromises;
    profileObj.openPromises = openProm;
    profileObj.overduePromises = overdueProm;
    profileObj.isBuyer = orderCount > 0;
    profileObj._codeStr = code ? String(code) : '';
    profileObj._todayRef = today;
    profiles.push(profileObj);
  }

  if (codeRequests.length > 0) {
    crmRepo.ensureCustomerCodesBatch(codeRequests);
    for (let i = 0; i < profiles.length; i += 1) {
      const p = profiles[i];
      if (!p.code && p.phone && !p.sharedPhone) {
        p.code = custCodesMap[p.phone] || null;
        p._codeStr = p.code ? String(p.code) : '';
      }
    }
  } else if (orderCodesChanged) {
    crmRepo.flushCodes();
  }

  // محاسبه آستانه ۲۰٪ بالای مشتریان چندسفارشه (برچسب «پرخرید»)
  const multiOrderSales = [];
  for (let i = 0; i < profiles.length; i += 1) {
    if (profiles[i].orderCount > 1) multiOrderSales.push(profiles[i].netSales);
  }
  multiOrderSales.sort((a, b) => b - a);
  const bigSpenderThreshold =
    multiOrderSales.length >= 5
      ? multiOrderSales[Math.max(0, Math.floor(multiOrderSales.length * 0.2) - 1)]
      : Infinity;

  // محاسبه برچسب‌های خودکار
  for (let i = 0; i < profiles.length; i += 1) {
    const p = profiles[i];
    const tags = [];
    if (p.isBuyer && p.tier !== 'none') {
      tags.push(p.tier === 'Gold' ? TAG_GOLD : p.tier === 'Pro' ? TAG_PRO : TAG_VIP);
    }

    const isPhoneOnly = !p.isBuyer && !p.hasRealName && !p.birthday.mmdd && !p.city && !p.hasQuestionnaire && !p.hasReferral;
    p.isPhoneOnlyLead = isPhoneOnly;

    if (isPhoneOnly) {
      tags.push(TAG_PHONE_LEAD);
    } else if (!p.isBuyer) {
      tags.push(TAG_CONTACT);
    }

    if (p.orderCount > 1 && p.netSales >= bigSpenderThreshold) {
      tags.push(TAG_BIG_SPENDER);
    }
    if (p.orderCount >= 3) {
      tags.push(TAG_LOYAL);
    }
    if (p.orderCount === 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder <= 30) {
      tags.push(TAG_NEW);
    }

    const churnLimit = Math.max(60, Math.round((p.avgGapDays || 40) * 1.5));
    if (p.orderCount > 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > churnLimit) {
      p.isChurnRisk = true;
      tags.push(TAG_CHURN);
    }

    // «خریدار قدیمی»: دقیقاً حداقل ۲ خرید غیرکنسلی و بیش از lapsedBuyerDays روز از آخرین خرید گذشته
    if (p.orderCount >= 2 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > lapsedDays) {
      p.isLapsedBuyer = true;
      tags.push(TAG_LAPSED);
    }

    if (p.returnCount > 0 || p.exchangeCount > 0) {
      tags.push(TAG_RET_EX);
    }
    if (!p.isBuyer && (p.hasQuestionnaire || p.hasReferral)) {
      tags.push(TAG_SALES_LEAD);
    }
    if (p.hasQuestionnaire) {
      tags.push(TAG_QUEST);
    }
    if (p.hasReferral) {
      tags.push(TAG_REFERRED);
    }

    p.tags = tags;
  }

  profiles.ambiguousOrders = ambiguousOrders;
  return profiles;
}

function buildSmartNote(p, today) {
  const sentences = [];
  if (p.orderCount > 0) {
    const avg = Math.round(p.netSales / p.orderCount);
    sentences.push(
      `تاکنون ${faNumber(p.orderCount)} خرید موفق به مجموع خالص ${formatToman(p.netSales)} (میانگین هر سفارش ${formatToman(avg)}) داشته است.`
    );
    if (p.topProducts[0]) {
      sentences.push(`محصول پرتکرار: «${p.topProducts[0][0]}» (${faNumber(p.topProducts[0][1])} بار).`);
    }
    if (p.topColors[0] || p.topSizes[0]) {
      const bits = [];
      if (p.topColors[0]) bits.push(`رنگ ${p.topColors[0][0]}`);
      if (p.topSizes[0]) bits.push(`سایز ${faNumber(p.topSizes[0][0])}`);
      sentences.push(`ذائقه‌ی خرید ثبت‌شده: ${bits.join(' و ')}.`);
    }
    if (p.dominantPayment !== 'unset') {
      sentences.push(`روش پرداخت غالب: ${OM_PAYMENT_LABELS[p.dominantPayment] || p.dominantPayment}.`);
    }
    if (p.avgGapDays !== null && p.daysSinceLastOrder !== null) {
      if (p.daysSinceLastOrder > p.avgGapDays) {
        const overdue = p.daysSinceLastOrder - p.avgGapDays;
        sentences.push(`الان از موعد معمول خریدش ${faNumber(overdue)} روز گذشته (وقت پیگیری است).`);
      } else {
        const nextDate = addDaysToJalali(p.lastOrderDate || today, p.avgGapDays);
        sentences.push(`هر حدود ${faNumber(p.avgGapDays)} روز یک‌بار خرید می‌کند؛ خرید بعدی حدود ${nextDate}.`);
      }
    }
  } else {
    sentences.push('هنوز سفارشی ثبت نکرده و در وضعیت مخاطب/سرنخ است.');
  }

  if (p.totalRemaining > 0) {
    sentences.push(
      `💳 مانده قابل دریافت: ${formatToman(p.totalRemaining)} (از ${faNumber(p.openBalanceOrdersCount)} سفارش بیعانه‌دار · جمع بیعانه پرداختی: ${formatToman(p.totalDeposit)}).`
    );
  }
  if (p.returnCount > 0 || p.exchangeCount > 0) {
    sentences.push(`سابقه ${faNumber(p.returnCount)} مرجوعی و ${faNumber(p.exchangeCount)} تعویض دارد.`);
  }
  if (p.totalCosts > p.netSales && p.totalCosts > 0) {
    sentences.push('⚠️ هشدار سودآوری: هزینه‌های ثبت‌شده برای این مشتری از فروش خالص او بیشتر است.');
  }
  if (p.hasQuestionnaire) {
    const q = p.questionnaire;
    sentences.push(
      `خلاصه پرسشنامه: علاقه به ${q.interest || '—'}، رنگ ${q.color || '—'}، بودجه ${q.budget || '—'}.`
    );
  }
  if (p.referralsCount > 0) {
    sentences.push(`تاکنون ${faNumber(p.referralsCount)} نفر را به فروشگاه معرفی کرده است.`);
  }
  if (p.callsStats.total > 0) {
    sentences.push(
      `مجموعاً ${faNumber(p.callsStats.total)} تماس ثبت شده؛ آخرین موضوع: «${p.callsStats.lastCall?.topic || '—'}».`
    );
  }
  return sentences.join(' ');
}

/* ---------- ساخت صف تماس روزانه اپراتور (۸ قانون دقیق بخش ۸) ---------- */

const PROFILE_SEARCH_INDEX_CACHE = new WeakMap();

export function getProfileSearchIndex(profiles) {
  if (!Array.isArray(profiles)) {
    return { byPhone: new Map(), byCode: new Map() };
  }
  const cached = PROFILE_SEARCH_INDEX_CACHE.get(profiles);
  if (cached) return cached;
  const byPhone = new Map();
  const byCode = new Map();
  for (let i = 0; i < profiles.length; i += 1) {
    const p = profiles[i];
    if (p.phone) byPhone.set(p.phone, p);
    if (p._codeStr) byCode.set(p._codeStr, p);
    else if (p.code) byCode.set(String(p.code), p);
  }
  const idx = { byPhone, byCode };
  PROFILE_SEARCH_INDEX_CACHE.set(profiles, idx);
  return idx;
}

const CALL_QUEUE_CACHE = new WeakMap();

export function buildDailyCallQueue(profiles, opts = {}) {
  const today = opts.todayIso || toJalaliISO();
  if (Array.isArray(profiles)) {
    const hit = CALL_QUEUE_CACHE.get(profiles);
    if (hit && hit.today === today && hit.ver === crmRepo.version) {
      return hit.value;
    }
  }
  const buckets = {
    birthday: [],
    reminder: [],
    unshipped: [],
    churn: [],
    lapsed: [],
    post_purchase: [],
    lead: [],
    retry: [],
    pbx_missed: [],
    telefonchy_in: [],
  };

  for (const p of profiles) {
    // 1. تولد ظرف ۷ روز بدون تماس تبریک در ۳۰ روز اخیر
    if (p.daysToBirthday !== null && p.daysToBirthday <= 7 && !p.birthdayCalledRecently) {
      buckets.birthday.push({
        type: 'birthday',
        phone: p.phone,
        name: p.name,
        reason: p.daysToBirthday === 0 ? 'امروز تولد مشتری است!' : `${faNumber(p.daysToBirthday)} روز تا تولد (${p.birthday.mmdd})`,
        suggestedTopic: 'تماس تولد و آشنایی',
        profile: p,
      });
    }

    // 2. یادآوری‌های سررسید یا عقب‌افتاده
    for (const r of p.openReminders) {
      const diff = daysBetweenJalali(r.date, today);
      if (diff !== null && diff >= 0) {
        buckets.reminder.push({
          type: 'reminder',
          reminderId: r.id,
          phone: p.phone,
          name: p.name,
          reason: diff === 0 ? `یادآوری امروز: ${r.text}` : `عقب‌افتاده (${faNumber(diff)} روز): ${r.text}`,
          suggestedTopic: 'پیگیری سفارش و ارسال',
          sortMs: jalaliDateTimeToTimestamp(r.date, r.time || ''),
          profile: p,
        });
      }
    }

    // 3. سفارش ارسال‌نشده ≥ ۷ روز بدون یادداشت و بدون تماس در ۷ روز اخیر (فقط ۱ ردیف برای هر شماره)
    const oldUnshipped = p.orders.find((o) => {
      if (!o.unshipped || cleanText(o.notes, 5)) return false;
      const ageDays = daysBetweenJalali(o.date, today);
      return ageDays !== null && ageDays >= 7;
    });
    const calledLast7 = p.calls.some((c) => {
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (oldUnshipped && !calledLast7) {
      buckets.unshipped.push({
        type: 'unshipped',
        phone: p.phone,
        name: p.name,
        reason: `سفارش #${formatCodeFa(oldUnshipped.stableCode)} بیش از ۷ روز ارسال‌نشده و بدون یادداشت`,
        suggestedTopic: 'پیگیری سفارش و ارسال',
        sortMs: jalaliDateTimeToTimestamp(oldUnshipped.date, oldUnshipped.time || ''),
        profile: p,
      });
    }

    // 4. در خطر ریزش، بدون تماس در ۳۰ روز اخیر و بدون یادآوری باز
    const calledLast30 = p.calls.some((c) => {
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 30;
    });
    if (p.isChurnRisk && !calledLast30 && p.openReminders.length === 0) {
      buckets.churn.push({
        type: 'churn',
        phone: p.phone,
        name: p.name,
        reason: `${faNumber(p.daysSinceLastOrder)} روز از آخرین خرید گذشته · خالص ${formatToman(p.netSales)}`,
        suggestedTopic: 'پیگیری ریزش',
        netSales: p.netSales,
        profile: p,
      });
    }

    // ۴.۵ خریداران قدیمی (حداقل ۲ خرید و بیش از آستانه روز بدون خرید) بدون تماس در ۳۰ روز اخیر و بدون یادآوری باز
    if (p.isLapsedBuyer && !calledLast30 && p.openReminders.length === 0) {
      buckets.lapsed.push({
        type: 'lapsed',
        phone: p.phone,
        name: p.name,
        reason: p.lapsedSubtitle || `${faNumber(p.orderCount)} بار خرید کرده، ${faNumber(p.daysSinceLastOrder)} روز است نیامده`,
        suggestedTopic: 'پیگیری ریزش',
        netSales: p.netSales,
        profile: p,
      });
    }

    // 5. پس از خرید: ارسال ۳ تا ۱۴ روز پیش و هنوز هیچ تماسی ثبت نشده
    if (p.calls.length === 0) {
      const recentShipped = p.orders.find((o) => {
        if (o.om.cancelled || (o.status !== 'shipped' && o.status !== 'delivered')) return false;
        const d = daysBetweenJalali(o.date, today);
        return d !== null && d >= 3 && d <= 14;
      });
      if (recentShipped) {
        buckets.post_purchase.push({
          type: 'post_purchase',
          phone: p.phone,
          name: p.name,
          reason: `ارسال سفارش #${formatCodeFa(recentShipped.stableCode)} (${recentShipped.product}) بدون تماس نظرسنجی`,
          suggestedTopic: 'پیگیری پس از خرید',
          sortMs: jalaliDateTimeToTimestamp(recentShipped.date, recentShipped.time || ''),
          profile: p,
        });
      }
    }

    // 6. سرنخ: غیرخریدار با پرسشنامه یا معرفی و بدون تماس (همراه بودجه)
    if (!p.isBuyer && (p.hasQuestionnaire || p.hasReferral) && p.calls.length === 0) {
      const budget = p.taste.budget || p.questionnaire?.budget || '';
      buckets.lead.push({
        type: 'lead',
        phone: p.phone,
        name: p.name,
        reason: `سرنخ ${p.hasQuestionnaire ? 'پرسشنامه' : 'معرفی‌شده'}${budget ? ` · بودجه: ${budget}` : ''}`,
        suggestedTopic: 'پیگیری سرنخ',
        profile: p,
      });
    }

    // 7. تماس مجدد: آخرین نتیجه «بی‌پاسخ» و مربوط به امروز نیست
    const lastCall = p.calls[0];
    if (lastCall && lastCall.result === 'بی‌پاسخ' && lastCall.date !== today) {
      buckets.retry.push({
        type: 'retry',
        phone: p.phone,
        name: p.name,
        reason: `تماس قبلی در ${formatJalaliDateTimeFa(lastCall.date)} بی‌پاسخ مانده است`,
        suggestedTopic: lastCall.topic || 'پیگیری سفارش و ارسال',
        sortMs: Number(lastCall.ts) || jalaliDateTimeToTimestamp(lastCall.date, lastCall.time || ''),
        callTarget: resolveCallTargetInfo(lastCall),
        profile: p,
      });
    }

    // 8. تماس از دست رفته خط (PBX): ورودی بی‌پاسخ ظرف ۷ روز اخیر که بعدش پاسخ/لاگ دستی نداشته
    const latestMissedPbx = p.pbxCalls.find((c) => {
      if (!c.missed || c.direction !== 'inbound') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (latestMissedPbx && String(p.phone || '').replace(/\D/g, '').length >= 10) {
      const stamp = `${latestMissedPbx.date || ''} ${latestMissedPbx.time || ''}`;
      const answeredLater =
        p.pbxCalls.some((c) => (!c.missed || c.direction === 'outbound') && `${c.date || ''} ${c.time || ''}` > stamp) ||
        p.calls.some((c) => c.topic !== 'تماس خط تلفن (PBX)' && `${c.date || ''} ${c.time || ''}` >= stamp);
      if (!answeredLater) {
        buckets.pbx_missed.push({
          type: 'pbx_missed',
          phone: p.phone,
          name: p.name,
          reason: `تماس ورودی بی‌پاسخ خط (${formatJalaliDateTimeFa(latestMissedPbx.date, latestMissedPbx.time || '')})${latestMissedPbx.via === 'telefonchy' ? ' · ورودی از طریق تلفنچی' : ''}`,
          suggestedTopic: 'سوال درباره محصول',
          sortMs: Number(latestMissedPbx.ts) || jalaliDateTimeToTimestamp(latestMissedPbx.date, latestMissedPbx.time || ''),
          callTarget: resolveCallTargetInfo(latestMissedPbx),
          profile: p,
        });
      }
    }
  }


  // ورودی از طریق تلفنچی: تماس‌های ورودی پاسخ‌داده‌شده ظرف ۷ روز اخیر که بعدش پیگیری دستی ثبت نشده
  for (const p of profiles) {
    const lastTf = p.pbxCalls.find((c) => {
      if (c.via !== 'telefonchy' || c.direction !== 'inbound' || c.missed) return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (!lastTf) continue;
    const stamp = `${lastTf.date || ''} ${lastTf.time || ''}`;
    const followed = p.calls.some((c) => c.topic !== 'تماس خط تلفن (PBX)' && `${c.date || ''} ${c.time || ''}` >= stamp);
    if (followed) continue;
    buckets.telefonchy_in.push({
      type: 'telefonchy_in',
      phone: p.phone,
      name: p.name,
      reason: `ورودی از طریق تلفنچی (${formatJalaliDateTimeFa(lastTf.date, lastTf.time || '')})`,
      suggestedTopic: 'پیگیری تماس ورودی',
      sortMs: Number(lastTf.ts) || jalaliDateTimeToTimestamp(lastTf.date, lastTf.time || ''),
      callTarget: resolveCallTargetInfo(lastTf),
      profile: p,
    });
  }


  // تماس ورودی بی‌پاسخ از شماره‌های ناشناس (مشتری ثبت‌نشده): بدون این بخش هرگز دیده نمی‌شدند
  {
    const known = new Set();
    for (const p of profiles) known.add(p.phone);
    const all = crmRepo.getData().pbxCalls || [];
    const byPhone = new Map();
    for (const c of all) {
      if (!c || !c.phone) continue;
      const canon = toCanonicalPhone(c.phone) || String(c.phone);
      if (known.has(canon)) continue;
      // شماره‌ی داخلی/نامعتبر (کمتر از ۱۰ رقم) مشتری یا سرنخ نیست
      if (String(canon).replace(/\D/g, '').length < 10) continue;
      let arr = byPhone.get(canon);
      if (!arr) byPhone.set(canon, (arr = []));
      arr.push(c);
    }
    for (const [canon, arr] of byPhone) {
      const sorted = arr.slice().sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
      const lastMissed = sorted.find((c) => {
        if (!c.missed || c.direction !== 'inbound') return false;
        const d = daysBetweenJalali(c.date, today);
        return d !== null && d >= 0 && d <= 7;
      });
      if (!lastMissed) continue;
      const stamp = `${lastMissed.date || ''} ${lastMissed.time || ''}`;
      if (sorted.some((c) => (!c.missed || c.direction === 'outbound') && `${c.date || ''} ${c.time || ''}` > stamp)) continue;
      buckets.pbx_missed.push({
        type: 'pbx_missed',
        phone: canon,
        name: 'شماره ناشناس',
        reason: `تماس ورودی بی‌پاسخ از شماره‌ی ثبت‌نشده (${formatJalaliDateTimeFa(lastMissed.date, lastMissed.time || '')})${lastMissed.via === 'telefonchy' ? ' · ورودی از طریق تلفنچی' : ''}`,
        suggestedTopic: 'سوال درباره محصول',
        sortMs: Number(lastMissed.ts) || jalaliDateTimeToTimestamp(lastMissed.date, lastMissed.time || ''),
        callTarget: resolveCallTargetInfo(lastMissed),
        profile: null,
      });
    }
  }

  buckets.churn.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  buckets.lapsed.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  if (Array.isArray(profiles)) {
    CALL_QUEUE_CACHE.set(profiles, { today, ver: crmRepo.version, value: buckets });
  }
  return buckets;
}

/* ---------- وعده‌های مشتری و صف یکپارچه‌ی بدون تکرار اپراتور (مرحله ۹) ---------- */

export function addCustomerPromise({
  customerId,
  channel = 'phone',
  type = 'callback',
  text = '',
  dueAt = null,
  dueHours = DEFAULT_PROMISE_HOURS,
  byUser = '',
} = {}) {
  const canon = toCanonicalPhone(customerId) || cleanText(customerId || '', 60);
  if (!canon) return null;
  const now = Date.now();
  const hrs = Math.max(1, Number(dueHours) || DEFAULT_PROMISE_HOURS);
  const rec = normalizePromiseRecord({
    id: uid('prm'),
    customerId: canon,
    channel,
    type,
    text,
    createdAt: now,
    dueAt: Number(dueAt) > 0 ? Number(dueAt) : now + hrs * 3600 * 1000,
    doneAt: null,
    byUser,
  });
  if (!rec) return null;
  crmRepo.mutate((d) => {
    d.promises = Array.isArray(d.promises) ? d.promises : [];
    d.promises.unshift(rec);
  });
  return rec;
}

export function completeCustomerPromise(promiseId, { byUser = '' } = {}) {
  if (!promiseId) return false;
  let updated = false;
  crmRepo.mutate((d) => {
    d.promises = Array.isArray(d.promises) ? d.promises : [];
    const target = d.promises.find((p) => p && p.id === promiseId);
    if (target && !target.doneAt) {
      target.doneAt = Date.now();
      if (byUser && !target.completedBy) target.completedBy = cleanText(byUser, 60);
      updated = true;
    }
  });
  return updated;
}

export function snoozeCustomerPromise(promiseId, hours = DEFAULT_PROMISE_HOURS) {
  if (!promiseId) return false;
  let updated = false;
  const hrs = Math.max(1, Number(hours) || DEFAULT_PROMISE_HOURS);
  crmRepo.mutate((d) => {
    d.promises = Array.isArray(d.promises) ? d.promises : [];
    const target = d.promises.find((p) => p && p.id === promiseId);
    if (target && !target.doneAt) {
      const base = Math.max(Date.now(), Number(target.dueAt) || Date.now());
      target.dueAt = base + hrs * 3600 * 1000;
      updated = true;
    }
  });
  return updated;
}

export function markQueueCustomerHandled(phoneOrId, { outcome = 'answered', byUser = '', todayIso = toJalaliISO() } = {}) {
  const canon = toCanonicalPhone(phoneOrId) || cleanText(phoneOrId || '', 60);
  if (!canon) return false;
  const now = Date.now();
  crmRepo.mutate((d) => {
    const map = d.dailyHandled && typeof d.dailyHandled === 'object' ? { ...d.dailyHandled } : {};
    // نگهداری حداکثر ۲ روز اخیر
    for (const dayKey of Object.keys(map)) {
      const diff = daysBetweenJalali(dayKey, todayIso);
      if (diff === null || diff > 2 || diff < -1) delete map[dayKey];
    }
    const dayMap = map[todayIso] && typeof map[todayIso] === 'object' ? { ...map[todayIso] } : {};
    dayMap[canon] = { at: now, outcome: cleanText(outcome, 30), byUser: cleanText(byUser, 60) };
    map[todayIso] = dayMap;
    d.dailyHandled = map;
  });
  return true;
}

export function isCustomerHandledToday(phoneOrId, crmData = crmRepo.getData(), todayIso = toJalaliISO()) {
  const canon = toCanonicalPhone(phoneOrId) || cleanText(phoneOrId || '', 60);
  if (!canon) return null;
  const entry = crmData?.dailyHandled?.[todayIso]?.[canon];
  return entry && typeof entry === 'object' ? entry : null;
}

const UNIFIED_REASON_META = Object.freeze({
  promise_overdue: { key: 'promise_overdue', bucket: 'reminder', label: '🤝 وعده موعدرسیده', tone: 'bad', priority: 1, isTodayTask: true },
  promise_today: { key: 'promise_today', bucket: 'reminder', label: '🤝 وعده امروز', tone: 'warn', priority: 3, isTodayTask: true },
  unanswered_msg: { key: 'unanswered_msg', bucket: 'reminder', label: '💬 پیام بی‌جواب', tone: 'bad', priority: 2, isTodayTask: true },
  reminder: { key: 'reminder', bucket: 'reminder', label: '🔔 یادآوری', tone: 'warn', priority: 3, isTodayTask: true },
  pbx_missed: { key: 'pbx_missed', bucket: 'pbx_missed', label: '📵 تماس از دست رفته (مشتری زنگ زد)', tone: 'bad', priority: 4, isTodayTask: true },
  birthday: { key: 'birthday', bucket: 'birthday', label: '🎂 تولد', tone: 'gold', priority: 5, isTodayTask: false },
  unshipped: { key: 'unshipped', bucket: 'unshipped', label: '📦 ارسال‌نشده دیرکرده', tone: 'info', priority: 6, isTodayTask: false },
  retry: { key: 'retry', bucket: 'retry', label: '🔁 مشتری جواب نداد (دوباره زنگ بزن)', tone: 'warn', priority: 7, isTodayTask: false },
  balance_due: { key: 'balance_due', bucket: 'unshipped', label: '💳 بیعانه / مانده', tone: 'warn', priority: 8, isTodayTask: false },
  post_purchase: { key: 'post_purchase', bucket: 'post_purchase', label: '✨ پس از خرید', tone: 'ok', priority: 9, isTodayTask: false },
  feedback: { key: 'feedback', bucket: 'post_purchase', label: '💡 پیشنهاد و انتقاد', tone: 'info', priority: 10, isTodayTask: false },
  churn: { key: 'churn', bucket: 'churn', label: '⚠️ ریزش', tone: 'bad', priority: 11, isTodayTask: false },
  lapsed: { key: 'lapsed', bucket: 'lapsed', label: '🕰️ مشتری قدیمی', tone: 'warn', priority: 12, isTodayTask: false },
  lead: { key: 'lead', bucket: 'lead', label: '🎯 سرنخ', tone: 'gold', priority: 13, isTodayTask: false },
});

const TODAY_REASONS_STORAGE_KEY = 'emperor_today_reasons_v1';
export const TODAY_REASON_OPTIONS = Object.freeze(
  Object.values(UNIFIED_REASON_META).map((m) => ({
    key: m.key,
    label: m.label,
    defaultEnabled: Boolean(m.isTodayTask),
  }))
);
export const DEFAULT_TODAY_REASON_KEYS = Object.freeze(
  TODAY_REASON_OPTIONS.filter((o) => o.defaultEnabled).map((o) => o.key)
);
const VALID_TODAY_REASON_SET = new Set(TODAY_REASON_OPTIONS.map((o) => o.key));

export function getTodayReasonSettings() {
  try {
    const raw = globalThis.localStorage?.getItem(TODAY_REASONS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_TODAY_REASON_KEYS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TODAY_REASON_KEYS];
    return parsed.filter((k) => VALID_TODAY_REASON_SET.has(k));
  } catch {
    return [...DEFAULT_TODAY_REASON_KEYS];
  }
}

export function saveTodayReasonSettings(keys) {
  const clean = Array.from(new Set((Array.isArray(keys) ? keys : []).filter((k) => VALID_TODAY_REASON_SET.has(k))));
  try {
    globalThis.localStorage?.setItem(TODAY_REASONS_STORAGE_KEY, JSON.stringify(clean));
  } catch { /* ignore */ }
  return clean;
}

export function resetTodayReasonSettings() {
  try {
    globalThis.localStorage?.removeItem(TODAY_REASONS_STORAGE_KEY);
  } catch { /* ignore */ }
  return [...DEFAULT_TODAY_REASON_KEYS];
}

export const CALL_ORDER_SORT_OPTIONS = Object.freeze([
  Object.freeze({ key: 'oldest', label: 'قدیمی‌ترین اول' }),
  Object.freeze({ key: 'newest', label: 'جدیدترین اول' }),
  Object.freeze({ key: 'tier', label: 'سطح مشتری (VIP اول)' }),
  Object.freeze({ key: 'spent', label: 'بیشترین خرید اول' }),
  Object.freeze({ key: 'name', label: 'نام الفبایی' }),
]);

export const CALL_ORDER_TIEBREAK_OPTIONS = Object.freeze([
  Object.freeze({ key: 'tier', label: 'سطح مشتری' }),
  Object.freeze({ key: 'spent', label: 'جمع خرید' }),
  Object.freeze({ key: 'oldest', label: 'قدیمی‌ترین' }),
]);

export const CALL_ORDER_CATEGORIES = Object.freeze([
  Object.freeze({ key: 'promise_overdue', label: 'وعده موعدرسیده', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'unanswered_msg', label: 'پیام بی‌جواب', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'promise_today', label: 'وعده امروز', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'reminder', label: 'یادآوری امروز', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'pbx_missed', label: 'تماس از دست رفته (مشتری زنگ زد)', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'retry', label: 'مشتری جواب نداد (دوباره زنگ بزن)', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'birthday', label: 'تولد', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'unshipped', label: 'ارسال‌نشده دیرکرده', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'balance_due', label: 'بیعانه / مانده', defaultSort: 'spent', defaultEnabled: true }),
  Object.freeze({ key: 'post_purchase', label: 'پس از خرید', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'feedback', label: 'پیشنهاد و انتقاد', defaultSort: 'oldest', defaultEnabled: true }),
  Object.freeze({ key: 'churn', label: 'ریزش', defaultSort: 'spent', defaultEnabled: true }),
  Object.freeze({ key: 'lapsed', label: 'مشتری قدیمی', defaultSort: 'spent', defaultEnabled: true }),
  Object.freeze({ key: 'lead', label: 'سرنخ', defaultSort: 'oldest', defaultEnabled: true }),
]);

const VALID_CALL_ORDER_SORTS = new Set(CALL_ORDER_SORT_OPTIONS.map((o) => o.key));
const VALID_CALL_ORDER_TIEBREAKS = new Set(CALL_ORDER_TIEBREAK_OPTIONS.map((o) => o.key));
const CALL_ORDER_CAT_MAP = new Map(CALL_ORDER_CATEGORIES.map((c) => [c.key, c]));

export const DEFAULT_CALL_ORDER_CONFIG = Object.freeze({
  version: 1,
  categories: Object.freeze(
    CALL_ORDER_CATEGORIES.map((c) =>
      Object.freeze({ key: c.key, enabled: c.defaultEnabled, sort: c.defaultSort })
    )
  ),
  tieBreak: Object.freeze(['tier', 'spent', 'oldest']),
});

export function cloneDefaultCallOrderConfig() {
  return {
    version: 1,
    categories: DEFAULT_CALL_ORDER_CONFIG.categories.map((c) => ({ ...c })),
    tieBreak: [...DEFAULT_CALL_ORDER_CONFIG.tieBreak],
  };
}

/**
 * تبدیل تاریخ و ساعت شمسی (مثل 1405/09/29 و 10:04) به timestamp میلی‌ثانیه.
 * مقدار خالی یا نامعتبر -> 0 (تا در مرتب‌سازی به انتهای دسته برود).
 */
export function jalaliDateTimeToTimestamp(dateStr, timeStr = '') {
  const rd = toLatinDigits(String(dateStr ?? '')).trim().replace(/-/g, '/');
  const dm = rd.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!dm) return 0;
  const jy = Number(dm[1]);
  const jm = Number(dm[2]);
  const jd = Number(dm[3]);
  if (!jy || jm < 1 || jm > 12 || jd < 1 || jd > 31) return 0;
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  const tm = toLatinDigits(String(timeStr ?? '')).trim().match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  const hh = tm ? Math.min(23, Math.max(0, Number(tm[1]))) : 0;
  const mm = tm ? Math.min(59, Math.max(0, Number(tm[2]))) : 0;
  const ss = tm && tm[3] !== undefined ? Math.min(59, Math.max(0, Number(tm[3]))) : 0;
  const dt = new Date(gy, gm - 1, gd, hh, mm, ss, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export function sanitizeCallOrderConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneDefaultCallOrderConfig();
  }
  const seen = new Set();
  const categories = [];
  if (Array.isArray(raw.categories)) {
    for (let i = 0; i < raw.categories.length; i += 1) {
      const item = raw.categories[i];
      if (!item || typeof item !== 'object') continue;
      const key = String(item.key || '');
      const meta = CALL_ORDER_CAT_MAP.get(key);
      if (!meta || seen.has(key)) continue;
      seen.add(key);
      categories.push({
        key,
        enabled: typeof item.enabled === 'boolean' ? item.enabled : meta.defaultEnabled,
        sort: VALID_CALL_ORDER_SORTS.has(item.sort) ? item.sort : meta.defaultSort,
      });
    }
  }
  for (let i = 0; i < CALL_ORDER_CATEGORIES.length; i += 1) {
    const meta = CALL_ORDER_CATEGORIES[i];
    if (!seen.has(meta.key)) {
      categories.push({
        key: meta.key,
        enabled: meta.defaultEnabled,
        sort: meta.defaultSort,
      });
    }
  }
  const tieSeen = new Set();
  const tieBreak = [];
  if (Array.isArray(raw.tieBreak)) {
    for (let i = 0; i < raw.tieBreak.length; i += 1) {
      const k = String(raw.tieBreak[i] || '');
      if (!VALID_CALL_ORDER_TIEBREAKS.has(k) || tieSeen.has(k)) continue;
      tieSeen.add(k);
      tieBreak.push(k);
    }
  }
  for (let i = 0; i < DEFAULT_CALL_ORDER_CONFIG.tieBreak.length; i += 1) {
    const k = DEFAULT_CALL_ORDER_CONFIG.tieBreak[i];
    if (!tieSeen.has(k)) tieBreak.push(k);
  }
  return { version: 1, categories, tieBreak };
}

export function getEffectiveCallOrderConfig(appState = {}) {
  return sanitizeCallOrderConfig(appState?.settings?.callOrder);
}

export function describeCallOrderSummary(config) {
  const cfg = sanitizeCallOrderConfig(config);
  const enabled = cfg.categories.filter((c) => c.enabled);
  if (!enabled.length) return 'همه‌ی دسته‌ها در فهرست فرعی «بقیه» قرار گرفته‌اند.';
  const topNames = enabled.slice(0, 4).map((c) => {
    const label = CALL_ORDER_CAT_MAP.get(c.key)?.label || c.key;
    return label.replace(' (ورودی)', '').replace(' امروز', '');
  });
  const firstSort = enabled[0]?.sort || 'oldest';
  const sortHint =
    firstSort === 'oldest'
      ? 'قدیمی‌تر اول'
      : firstSort === 'newest'
        ? 'جدیدتر اول'
        : firstSort === 'tier'
          ? 'VIP اول'
          : firstSort === 'spent'
            ? 'بیشترین خرید'
            : 'الفبایی';
  return `به ترتیب: ${topNames.join(' ← ')}${enabled.length > 4 ? ' ← …' : ''} (${sortHint})`;
}

export function getQueueItemTierRank(profileOrItem) {
  const p = profileOrItem?.profile || profileOrItem;
  if (!p) return -1;
  const rawRank = p?.tierInfo?.rank ?? p?.tierInfo?.level;
  if (typeof rawRank === 'number' && Number.isFinite(rawRank)) return rawRank;
  const id = p?.tierInfo?.id || p?.tierInfo?.key || p?.tierInfo?.label || p?.tier || '';
  if (!id) return -1;
  return getTierRank(id);
}

function compareTimestamps(aMs, bMs, direction = 'oldest') {
  const aValid = Number(aMs) > 0;
  const bValid = Number(bMs) > 0;
  if (aValid !== bValid) return aValid ? -1 : 1; // مقدار خالی همیشه انتهای دسته
  if (!aValid && !bValid) return 0;
  return direction === 'newest' ? Number(bMs) - Number(aMs) : Number(aMs) - Number(bMs);
}

function compareBySortMode(mode, a, b) {
  if (mode === 'oldest') return compareTimestamps(a.orderSortMs, b.orderSortMs, 'oldest');
  if (mode === 'newest') return compareTimestamps(a.orderSortMs, b.orderSortMs, 'newest');
  if (mode === 'tier') return getQueueItemTierRank(b) - getQueueItemTierRank(a);
  if (mode === 'spent') return (Number(b.netSales) || 0) - (Number(a.netSales) || 0);
  if (mode === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
  return 0;
}

function resolveCanonicalOrderKey(reasonKey) {
  if (reasonKey === 'telefonchy_in') return 'pbx_missed';
  return CALL_ORDER_CAT_MAP.has(reasonKey) ? reasonKey : reasonKey;
}

function buildCallOrderMaps(config) {
  const cfg = sanitizeCallOrderConfig(config);
  const rankMap = new Map();
  const enabledMap = new Map();
  const sortMap = new Map();
  for (let i = 0; i < cfg.categories.length; i += 1) {
    const c = cfg.categories[i];
    rankMap.set(c.key, i);
    enabledMap.set(c.key, Boolean(c.enabled));
    sortMap.set(c.key, c.sort);
  }
  return { cfg, rankMap, enabledMap, sortMap };
}

function annotateItemForCallOrder(item, { rankMap, enabledMap }) {
  const reasons = Array.isArray(item.reasons) ? item.reasons : [];
  let bestEnabled = null;
  let bestEnabledRank = Infinity;
  let bestAny = null;
  let bestAnyRank = Infinity;

  for (let i = 0; i < reasons.length; i += 1) {
    const r = reasons[i];
    const key = resolveCanonicalOrderKey(r.key);
    const rank = rankMap.has(key) ? rankMap.get(key) : 900;
    const isEnabled = enabledMap.has(key) ? enabledMap.get(key) : true;
    const rMs = Number(r.sortMs) > 0 ? Number(r.sortMs) : 0;

    if (
      !bestAny ||
      rank < bestAnyRank ||
      (rank === bestAnyRank && compareTimestamps(rMs, Number(bestAny.sortMs) || 0, 'oldest') < 0)
    ) {
      bestAny = r;
      bestAnyRank = rank;
    }
    if (isEnabled) {
      if (
        !bestEnabled ||
        rank < bestEnabledRank ||
        (rank === bestEnabledRank && compareTimestamps(rMs, Number(bestEnabled.sortMs) || 0, 'oldest') < 0)
      ) {
        bestEnabled = r;
        bestEnabledRank = rank;
      }
    }
  }

  const chosen = bestEnabled || bestAny || item.primaryReason || null;
  const chosenKey = chosen ? resolveCanonicalOrderKey(chosen.key) : '';
  const chosenRank = bestEnabled ? bestEnabledRank : 1000 + (bestAnyRank < Infinity ? bestAnyRank : 900);
  const chosenSortMs = Number(chosen?.sortMs) > 0 ? Number(chosen.sortMs) : 0;
  return {
    ...item,
    orderCategoryKey: chosenKey,
    orderRank: chosenRank,
    orderSortMs: chosenSortMs,
    orderDisabled: !bestEnabled && reasons.length > 0,
  };
}

export function compareQueueItemsByCallOrder(a, b, config) {
  const { cfg, sortMap } = buildCallOrderMaps(config);
  const aDis = Boolean(a.orderDisabled);
  const bDis = Boolean(b.orderDisabled);
  if (aDis !== bDis) return aDis ? 1 : -1;
  if (a.orderRank !== b.orderRank) return a.orderRank - b.orderRank;

  const innerSort = sortMap.get(a.orderCategoryKey) || 'oldest';
  const innerCmp = compareBySortMode(innerSort, a, b);
  if (innerCmp !== 0) return innerCmp;

  for (let i = 0; i < cfg.tieBreak.length; i += 1) {
    const tbCmp = compareBySortMode(cfg.tieBreak[i], a, b);
    if (tbCmp !== 0) return tbCmp;
  }

  const nameCmp = String(a.name || '').localeCompare(String(b.name || ''), 'fa');
  if (nameCmp !== 0) return nameCmp;
  return String(a.phone || '').localeCompare(String(b.phone || ''));
}

export function sortQueueItemsByCallOrder(items = [], config) {
  const maps = buildCallOrderMaps(config);
  const annotated = (Array.isArray(items) ? items : []).map((it) => annotateItemForCallOrder(it, maps));
  annotated.sort((a, b) => compareQueueItemsByCallOrder(a, b, maps.cfg));
  return annotated;
}

/**
 * صف یکپارچه‌ی «مشتری و تماس» (هر شماره حداکثر یک ردیف)
 * ترکیب وعده‌های باز، پیام‌های بی‌جواب پشتیبانی، یادآوری‌ها، تماس بی‌پاسخ تلفنچی،
 * تولدها، ارسال‌نشده‌های دیرکرده، بیعانه/مانده، پس از خرید، پیشنهاد/انتقاد، ریزش و سرنخ‌ها
 */
export function buildUnifiedContactQueue(profiles, appState = {}, opts = {}) {
  const crmData = opts.crmData || crmRepo.getData();
  const today = opts.todayIso || toJalaliISO();
  const nowMs = Number(opts.nowMs) > 0 ? Number(opts.nowMs) : Date.now();
  const enabledTodaySet = new Set(
    Array.isArray(opts.todayReasonKeys) ? opts.todayReasonKeys : getTodayReasonSettings()
  );
  const callOrder = sanitizeCallOrderConfig(opts.callOrder ?? appState?.settings?.callOrder);
  const callOrderMaps = buildCallOrderMaps(callOrder);
  const handledMap = crmData?.dailyHandled?.[today] || {};
  const list = Array.isArray(profiles) ? profiles : [];

  const buckets = buildDailyCallQueue(list, { todayIso: today });
  const byPhone = new Map();

  const ensureEntry = (phone, profile, fallbackName = 'شماره ناشناس') => {
    let entry = byPhone.get(phone);
    if (!entry) {
      entry = {
        phone,
        displayPhone: profile?.displayPhone || formatDisplayPhone(phone),
        name: profile?.name || fallbackName,
        profile: profile || null,
        reasons: [],
        reasonKeys: new Set(),
        vias: new Set(),
        isTelefonchy: false,
        hasOverduePromise: false,
        hasTodayTask: false,
        priority: 99,
        primaryReason: null,
        callTarget: null,
        latestEventMs: 0,
      };
      byPhone.set(phone, entry);
    }
    return entry;
  };

  const addReason = (entry, typeKey, text, { isTodayTask = false, suggestedTopic = '', eventMs = 0, sortMs = 0, metaOverride = null } = {}) => {
    const meta = metaOverride || UNIFIED_REASON_META[typeKey] || { key: typeKey, bucket: typeKey, label: typeKey, tone: 'info', priority: 20 };
    const effectiveSortMs = Number(sortMs) > 0 ? Number(sortMs) : Number(eventMs) > 0 ? Number(eventMs) : 0;
    entry.reasons.push({
      key: meta.key,
      bucket: meta.bucket,
      label: meta.label,
      tone: meta.tone,
      text,
      suggestedTopic: suggestedTopic || 'پیگیری سفارش و ارسال',
      priority: meta.priority,
      sortMs: effectiveSortMs,
    });
    entry.reasonKeys.add(meta.key);
    entry.reasonKeys.add(meta.bucket);
    if (enabledTodaySet.has(meta.key)) entry.hasTodayTask = true;
    if (eventMs > entry.latestEventMs) entry.latestEventMs = eventMs;
    if (meta.priority < entry.priority) {
      entry.priority = meta.priority;
      entry.primaryReason = {
        key: meta.key,
        bucket: meta.bucket,
        label: meta.label,
        tone: meta.tone,
        text,
        suggestedTopic: suggestedTopic || 'پیگیری سفارش و ارسال',
      };
    }
  };

  // ۱) شاخص پیام‌های بی‌جواب پشتیبانی به تفکیک شماره
  const unansweredByPhone = new Map();
  for (const th of appState?.supportChat?.threads || []) {
    if (!th || th.resolved) continue;
    const msgs = Array.isArray(th.messages) ? th.messages : [];
    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg && lastMsg.senderRole && lastMsg.senderRole !== 'customer' && lastMsg.from !== 'customer') continue;
    const p = toCanonicalPhone(th.customerPhone || th.phone);
    if (!p) continue;
    const prev = unansweredByPhone.get(p);
    const ts = Number(lastMsg?.at || th.updatedAt || th.createdAt || 0);
    if (!prev || ts > prev.ts) {
      unansweredByPhone.set(p, {
        text: cleanText(lastMsg?.text || th.subject || 'پیام مشتری در انتظار پاسخ', 110),
        ts,
      });
    }
  }

  // ۲) افزودن ردیف‌های صف ۸گانه بدون تکرار
  for (const [bucketKey, rows] of Object.entries(buckets)) {
    for (const r of rows || []) {
      const canon = toCanonicalPhone(r.phone) || r.phone;
      if (!canon) continue;
      const entry = ensureEntry(canon, r.profile, r.name || 'شماره ناشناس');
      if (r.callTarget && (!entry.callTarget || (!entry.callTarget.known && r.callTarget.known))) {
        entry.callTarget = r.callTarget;
      }
      if (bucketKey === 'telefonchy_in') {
        entry.isTelefonchy = true;
        entry.vias.add('telefonchy');
        if (!entry.reasons.length) {
          addReason(entry, 'pbx_missed', r.reason, {
            isTodayTask: String(r.reason || '').includes(today),
            suggestedTopic: r.suggestedTopic,
            sortMs: Number(r.sortMs) || 0,
            metaOverride: { key: 'telefonchy_in', bucket: 'pbx_missed', label: '📞 ورودی از تلفنچی', tone: 'info', priority: 6 },
          });
        }
        continue;
      }
      if (bucketKey === 'pbx_missed' && String(r.reason || '').includes('تلفنچی')) {
        entry.isTelefonchy = true;
        entry.vias.add('telefonchy');
      }
      if (bucketKey === 'unshipped' || bucketKey === 'post_purchase') {
        entry.vias.add('orders');
      } else {
        entry.vias.add('crm');
      }
      const isBdayToday = bucketKey === 'birthday' && r.profile?.daysToBirthday === 0;
      const isMissedToday = bucketKey === 'pbx_missed' && String(r.reason || '').includes(today);
      const isRemToday = bucketKey === 'reminder';
      const isUnshipped = bucketKey === 'unshipped';
      addReason(entry, bucketKey, r.reason, {
        isTodayTask: isBdayToday || isMissedToday || isRemToday || isUnshipped,
        suggestedTopic: r.suggestedTopic,
        sortMs: Number(r.sortMs) || 0,
      });
    }
  }

  // ۳) وعده‌های باز (موعدرسیده قرمز یا امروز)، پیام‌های بی‌جواب، بیعانه/مانده، پیشنهاد/انتقاد، و برچسب منبع تلفنچی
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    const hasRecentTf = p.pbxCalls.some((c) => {
      if (c.via !== 'telefonchy') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    const openProms = p.openPromises || EMPTY_ARR;
    const unans = unansweredByPhone.get(p.phone);
    const hasUnpaid = p.totalRemaining > 0 && p.openBalanceOrdersCount > 0;
    const hasFeedback = Boolean(p.feedback) && !p.calls.some((c) => {
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 14;
    });

    const entry = byPhone.get(p.phone);
    if (!entry && !openProms.length && !unans && !hasUnpaid && !hasFeedback) continue;
    const target = entry || ensureEntry(p.phone, p, p.name);
    if (hasRecentTf) {
      target.isTelefonchy = true;
      target.vias.add('telefonchy');
    }

    for (let j = 0; j < openProms.length; j += 1) {
      const pr = openProms[j];
      if (isPromiseOverdue(pr, nowMs)) {
        target.hasOverduePromise = true;
        addReason(target, 'promise_overdue', `وعده موعدرسیده: ${pr.text || 'تماس و پیگیری'}`, {
          isTodayTask: true,
          suggestedTopic: 'پیگیری سفارش و ارسال',
          eventMs: Number(pr.dueAt || pr.createdAt || 0),
        });
      } else if (isPromiseDueToday(pr, nowMs)) {
        addReason(target, 'promise_today', `وعده امروز: ${pr.text || 'تماس و پیگیری'}`, {
          isTodayTask: true,
          suggestedTopic: 'پیگیری سفارش و ارسال',
          eventMs: Number(pr.createdAt || 0),
          sortMs: Number(pr.dueAt || pr.createdAt || 0),
        });
      }
    }

    if (unans) {
      target.vias.add('support_chat');
      addReason(target, 'unanswered_msg', `پیام پشتیبانی: ${unans.text}`, {
        isTodayTask: true,
        suggestedTopic: 'پاسخ پیام پشتیبانی',
        eventMs: unans.ts,
      });
    }

    if (hasUnpaid) {
      target.vias.add('orders');
      addReason(
        target,
        'balance_due',
        `مانده بیعانه ${formatToman(p.totalRemaining)} (${faNumber(p.openBalanceOrdersCount)} سفارش)`,
        { isTodayTask: false, suggestedTopic: 'پیگیری سفارش و ارسال' }
      );
    }

    if (hasFeedback) {
      target.vias.add('crm');
      addReason(target, 'feedback', `پیشنهاد/انتقاد: ${p.feedback.slice(0, 75)}`, {
        isTodayTask: false,
        suggestedTopic: 'پیگیری پس از خرید',
      });
    }
  }

  // ۴) حذف مواردی که امروز نتیجه تماسشان ثبت شده (مگر رویداد جدیدتر بعد از ثبت)
  const items = [];
  let todayTaskCount = 0;
  let overduePromiseCount = 0;
  const bucketCounts = {
    all: 0,
    pbx_missed: 0,
    reminder: 0,
    unshipped: 0,
    birthday: 0,
    post_purchase: 0,
    lapsed: 0,
    churn: 0,
    retry: 0,
    lead: 0,
  };
  const viaCounts = {
    all: 0,
    telefonchy: 0,
    orders: 0,
    support_chat: 0,
    crm: 0,
  };

  for (const entry of byPhone.values()) {
    if (!entry.reasons.length || !entry.primaryReason) continue;
    const handled = handledMap[entry.phone];
    if (handled && handled.at && entry.latestEventMs <= Number(handled.at)) {
      continue;
    }
    const viaArr = Array.from(entry.vias);
    if (!viaArr.length) viaArr.push('crm');
    const finalItem = {
      ...entry,
      reasonKeys: Array.from(entry.reasonKeys),
      vias: viaArr,
      netSales: entry.profile?.netSales || 0,
    };
    items.push(finalItem);
    bucketCounts.all += 1;
    viaCounts.all += 1;
    for (const k of finalItem.reasonKeys) {
      if (k in bucketCounts && k !== 'all') bucketCounts[k] += 1;
    }
    for (const v of viaArr) {
      if (v in viaCounts) viaCounts[v] += 1;
    }
    if (finalItem.hasTodayTask) todayTaskCount += 1;
    if (finalItem.hasOverduePromise) overduePromiseCount += 1;
  }

  let disabledCount = 0;
  for (let i = 0; i < items.length; i += 1) {
    items[i] = annotateItemForCallOrder(items[i], callOrderMaps);
    if (items[i].orderDisabled) disabledCount += 1;
  }

  items.sort((a, b) => compareQueueItemsByCallOrder(a, b, callOrder));

  return {
    items,
    todayTaskCount,
    overduePromiseCount,
    bucketCounts,
    viaCounts,
    callOrder,
    disabledCount,
  };
}

export function countTodayOperatorTasks(profiles, appState = {}, opts = {}) {
  const crmData = opts.crmData || crmRepo.getData();
  const today = opts.todayIso || toJalaliISO();
  const nowMs = Number(opts.nowMs) > 0 ? Number(opts.nowMs) : Date.now();
  const unified = buildUnifiedContactQueue(profiles, appState, { crmData, todayIso: today, nowMs });
  const count = unified.todayTaskCount;
  return {
    count,
    overduePromiseCount: unified.overduePromiseCount,
    badgeText: count > 99 ? '۹۹+' : faNumber(count),
  };
}

/* ---------- جمع‌آوری آمار سلیقه‌ها و پیشنهادهای datalist (۲۵ مورد) ---------- */

const TASTE_ANALYTICS_CACHE = new WeakMap();

export function collectTasteAnalytics(profiles) {
  if (Array.isArray(profiles) && TASTE_ANALYTICS_CACHE.has(profiles)) {
    return TASTE_ANALYTICS_CACHE.get(profiles);
  }
  const byField = {};
  for (const f of TASTE_FIELDS) {
    const counts = new Map();
    for (const p of profiles) {
      const vals = splitTasteValues(p.taste[f.key], f.key === 'excludes');
      for (const v of vals) {
        counts.set(v, (counts.get(v) || 0) + 1);
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    byField[f.key] = {
      top25: sorted.slice(0, 25).map(([val]) => val),
      top24Chips: sorted.slice(0, 24).map(([val, count]) => ({ val, count })),
    };
  }
  let withTasteCount = 0;
  let buyerWithoutTasteCount = 0;
  for (let i = 0; i < profiles.length; i += 1) {
    const p = profiles[i];
    if (p.hasTaste) withTasteCount += 1;
    else if (p.isBuyer) buyerWithoutTasteCount += 1;
  }
  const result = { byField, withTasteCount, buyerWithoutTasteCount };
  if (Array.isArray(profiles)) TASTE_ANALYTICS_CACHE.set(profiles, result);
  return result;
}

/* ---------- اکسپورت و ایمپورت ۱۸ ستونی CRM (بخش ۱۱) ---------- */

const CRM_CSV_HEADERS = [
  'نام', 'تلفن', 'تولد', 'شهر', 'سابقه خرید', 'محصول خریداری شده', 'آخرین خرید',
  'نحوه آشنایی', 'محصول مورد علاقه', 'سبک', 'رنگ', 'معیار خرید', 'دلیل خرید',
  'بودجه', 'حذفی‌ها', 'تماس بعدی', 'پیشنهاد و انتقاد', 'یادداشت کارشناس',
];

export function exportCrm18Csv(profiles) {
  const rows = profiles.map((p) =>
    [
      p.name,
      p.displayPhone,
      p.birthday.full || p.birthday.mmdd || '',
      p.city,
      p.orderCount > 0 ? `${p.orderCount} سفارش (${p.netSales} تومان)` : 'بدون خرید',
      p.topProducts.map(([n, c]) => `${n}${c > 1 ? ` ×${c}` : ''}`).join('، '),
      p.lastOrderDate,
      p.taste.source,
      p.taste.favProduct,
      p.taste.style,
      p.taste.color,
      p.taste.criteria,
      p.taste.reason,
      p.taste.budget,
      p.taste.excludes,
      p.nextCall,
      p.feedback,
      p.expertNotes.map((n) => `${n.date ? `[${n.date}] ` : ''}${n.text}`).join(' | ') || p.note,
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );
  const csv = '\uFEFF' + [CRM_CSV_HEADERS.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
  downloadBlob(`emperor-crm-${toJalaliISO().replace(/\//g, '-')}.csv`, csv, 'text/csv;charset=utf-8');
}

export function downloadCrmEmptyTemplate() {
  const csv = '\uFEFF' + CRM_CSV_HEADERS.map(sanitizeCsvCell).join(',') + '\r\n';
  downloadBlob('emperor-crm-template-18col.csv', csv, 'text/csv;charset=utf-8');
}

/**
 * تشخیص خودکار ۱۸ سرستون CRM با regex فارسی روی ابتدای عنوان ستون (بخش ۱۱)
 */
export function mapRowsToCrmImport(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(String(h || '').trim()));
  const col = (rx) => headers.findIndex((h) => rx.test(h));

  const idx = {
    name: col(/^نام/),
    phone: col(/^(تلفن|موبایل|همراه|شماره)/),
    birthday: col(/^تولد/),
    city: col(/^شهر/),
    source: col(/^(نحوه|اشنا|آشنا)/),
    favProduct: col(/^محصول.*علاق|^علاق/),
    style: col(/^سبک/),
    color: col(/^رنگ/),
    criteria: col(/^(معیار|مهم)/),
    reason: col(/^(دلیل|منظور)/),
    budget: col(/^بودجه/),
    excludes: col(/^حذف/),
    nextCall: col(/^تماس\s*بعد/),
    feedback: col(/^(پیشنهاد|انتقاد|نظر)/),
    note: col(/^(یادداشت|توضیح|گزارش)/),
  };

  const drafts = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const get = (k) => (idx[k] >= 0 ? cleanText(r[idx[k]], 300) : '');
    const phone = toCanonicalPhone(get('phone') || r[1] || r[0]);
    if (!phone) continue;
    drafts.push({
      phone,
      displayPhone: formatDisplayPhone(phone),
      name: get('name') || cleanText(r[0], 80),
      birthday: get('birthday'),
      city: get('city'),
      taste: {
        source: get('source'),
        favProduct: get('favProduct'),
        style: get('style'),
        color: get('color'),
        criteria: get('criteria'),
        reason: get('reason'),
        budget: get('budget'),
        excludes: get('excludes'),
      },
      nextCall: get('nextCall'),
      feedback: get('feedback'),
      note: get('note'),
    });
  }
  return drafts;
}

/**
 * ادغام غیرمخرب ردیف‌های ایمپورت‌شده CRM (بدون پاک کردن داده‌های قبلی و با حذف یادداشت تکراری ۲۲ کاراکتری)
 */
export function commitCrmImport(drafts) {
  let mergedCount = 0;
  const today = toJalaliISO();
  crmRepo.mutate((d) => {
    for (const item of drafts) {
      const p = item.phone;
      if (!p) continue;
      crmRepo.ensureCustomerCode(p);

      // CX (بدون پاک کردن مقادیر موجود)
      const curCx = d.cx[p] || { name: '', city: '', instagram: '', note: '', expenses: [], del: false };
      if (!curCx.name && item.name) curCx.name = item.name;
      if (!curCx.city && item.city) curCx.city = item.city;
      curCx.del = false;
      d.cx[p] = curCx;

      // Birthday
      if (item.birthday) {
        const bp = parseBirthdayInput(item.birthday);
        if (bp.mmdd) {
          d.crm[p] = {
            mmdd: bp.mmdd,
            full: bp.full || d.crm[p]?.full || '',
          };
        }
      }

      // CD (سلیقه و یادداشت کارشناس با deduplication بر اساس ۲۲ کاراکتر اول)
      const curCd = d.cd[p] || { sourceMask: 8, taste: {}, notes: [], feedback: '', nextCall: '' };
      curCd.sourceMask = (curCd.sourceMask || 0) | 8;
      curCd.taste = curCd.taste || {};
      for (const f of TASTE_FIELDS) {
        const incoming = item.taste[f.key];
        if (!incoming) continue;
        const existingVals = splitTasteValues(curCd.taste[f.key], f.key === 'excludes');
        const newVals = splitTasteValues(incoming, f.key === 'excludes');
        curCd.taste[f.key] = Array.from(new Set([...existingVals, ...newVals])).join('، ');
      }
      if (item.nextCall && !curCd.nextCall) curCd.nextCall = item.nextCall;
      if (item.feedback && !curCd.feedback) curCd.feedback = item.feedback;

      if (item.note) {
        curCd.notes = Array.isArray(curCd.notes) ? curCd.notes : [];
        const sig = normalizePersian(item.note).slice(0, 22);
        const dup = curCd.notes.some((n) => normalizePersian(n.text || '').slice(0, 22) === sig);
        if (!dup) {
          curCd.notes.unshift({ date: today, text: item.note });
        }
      }
      d.cd[p] = curCd;
      mergedCount += 1;
    }
  });
  return mergedCount;
}
