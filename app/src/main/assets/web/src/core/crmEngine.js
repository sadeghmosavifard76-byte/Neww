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

import { cleanText, sanitizeCsvCell, safeJsonParse } from './security.js';
import {
  toLatinDigits,
  faNumber,
  formatToman,
  normalizePersian,
  toJalaliISO,
  daysUntilJalaliBirthday,
} from './jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { calculateCustomerTier } from './tiers.js';
import { APP_CONFIG } from '../../config/app.config.js';
import { calculateOrderPaymentStatus, calculateCustomerPaymentTotals } from './paymentStatus.js';

const CRM_KEYS = Object.freeze({
  crm: 'emperor_crm_v4',
  rem: 'emperor_rem_v4',
  cx: 'emperor_cx_v4',
  om: 'emperor_om_v4',
  calls: 'emperor_calls_v4',
  cd: 'emperor_cd_v4',
  codes: 'emperor_codes_v4',
  uiDetails: 'emperor_profile_details_v4',
});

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

const NO_ANSWER_REGEX = /(جواب\s*نداد|برنداشت|خاموش|قطع\s*کرد|مشکل\s*اتصال)/;

/* ---------- نرمال‌سازی شماره موبایل و تاریخ شمسی ---------- */

/**
 * تبدیل هر فرمت شماره موبایل ایران به کلید یکتای 989xxxxxxxxx
 */
const PHONE_CACHE = new Map();
export function toCanonicalPhone(raw) {
  const key = typeof raw === 'string' ? raw : null;
  if (key !== null) {
    const hit = PHONE_CACHE.get(key);
    if (hit !== undefined) return hit;
    const val = computeCanonicalPhone(key);
    if (PHONE_CACHE.size > 50000) PHONE_CACHE.clear();
    PHONE_CACHE.set(key, val);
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
  return /^989\d{9}$/.test(d) ? d : '';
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
  return out;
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
export function formatDisplayPhone(canonOrRaw) {
  const c = toCanonicalPhone(canonOrRaw);
  if (c) return `0${c.slice(2)}`;
  const d = toLatinDigits(String(canonOrRaw || '')).replace(/\D/g, '');
  return d || '—';
}

/**
 * نرمال‌سازی ورودی تولد (۲ یا ۳ بخش با ارقام فارسی/لاتین)
 * خروجی: { mmdd: '09/14', full: '1374/09/14' | '', birthYear: 1374 | null }
 */
export function parseBirthdayInput(raw) {
  const clean = toLatinDigits(String(raw || '')).trim().replace(/[-.\s]+/g, '/');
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
  return {
    mmdd: `${mm}/${dd}`,
    full: y ? `${y}/${mm}/${dd}` : '',
    birthYear: y,
  };
}

/**
 * تبدیل تاریخ شمسی (YYYY/MM/DD) به عدد تقریبی روز برای محاسبه فاصله روزها
 */
function jalaliToOrdinalDays(iso) {
  const clean = toLatinDigits(String(iso || '')).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const monthDays = mo <= 6 ? (mo - 1) * 31 : 6 * 31 + (mo - 7) * 30;
  return y * 365 + Math.floor(y / 4) + monthDays + d;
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
export function detectPaymentMethod(text, fallback = 'unset') {
  const norm = normalizePersian(text || '');
  if (!norm) return fallback;
  if (norm.includes('اسنپ') || norm.includes('snapp')) return 'snappay';
  if (norm.includes('دیجی') || norm.includes('digi')) return 'digipay';
  if (norm.includes('ترب') || norm.includes('torob')) return 'torobpay';
  if (norm.includes('نقد') || norm.includes('کارت') || norm.includes('پوز') || norm.includes('درگاه') || norm === 'card' || norm === 'cash' || norm === 'gateway') {
    return 'cash';
  }
  return fallback === 'unset' ? 'other' : fallback;
}

/**
 * ردیاب خودکار رنگ و سایز (۳۴ تا ۴۶) از روی نام محصول
 */
export function detectColorAndSize(productName, explicitColor = '', explicitSize = '') {
  const norm = normalizePersian(productName || '');
  let color = cleanText(explicitColor, 30);
  if (!color) {
    for (const c of COLOR_DICT) {
      if (norm.includes(normalizePersian(c))) {
        color = c === 'قهوه ای' ? 'قهوه‌ای' : c === 'سرمه ای' ? 'سرمه‌ای' : c;
        break;
      }
    }
  }
  let size = cleanText(explicitSize, 20);
  if (!size) {
    const latin = toLatinDigits(String(productName || ''));
    const sm = latin.match(/(?:سایز|size|\b)(3[4-9]|4[0-6])\b/i);
    if (sm) size = sm[1];
  }
  return { color, size };
}

/**
 * نرمال‌سازی نام تأمین‌کننده‌های هم‌معنی
 */
export function normalizeSupplierName(name) {
  const n = normalizePersian(name || '');
  if (!n) return 'نامشخص';
  if (n.includes('مرکز') || n.includes('اصلی')) return 'کارگاه مرکزی';
  if (n.includes('تبریز')) return 'تأمین تبریز';
  if (n.includes('مشهد')) return 'تأمین مشهد';
  if (n.includes('تهران')) return 'تأمین تهران';
  return cleanText(name, 50);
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

function writeLs(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // quota fallback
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
  };
}

class CrmRepository {
  #data;
  #listeners = new Set();
  version = 0;

  constructor() {
    this.#data = this.#load();
  }

  #load() {
    const seed = createSeedCrmData();
    const hasExisting = Boolean(globalThis.localStorage?.getItem(CRM_KEYS.codes));
    if (!hasExisting) {
      this.#persistAll(seed);
      return seed;
    }
    return {
      crm: readLs(CRM_KEYS.crm, seed.crm),
      rem: readLs(CRM_KEYS.rem, seed.rem),
      cx: readLs(CRM_KEYS.cx, seed.cx),
      om: readLs(CRM_KEYS.om, seed.om),
      cd: readLs(CRM_KEYS.cd, seed.cd),
      codes: readLs(CRM_KEYS.codes, seed.codes),
      pbxCalls: readLs(CRM_KEYS.calls, seed.pbxCalls),
    };
  }

  #persistAll(d) {
    writeLs(CRM_KEYS.crm, d.crm);
    writeLs(CRM_KEYS.rem, d.rem);
    writeLs(CRM_KEYS.cx, d.cx);
    writeLs(CRM_KEYS.om, d.om);
    writeLs(CRM_KEYS.cd, d.cd);
    writeLs(CRM_KEYS.codes, d.codes);
    writeLs(CRM_KEYS.calls, d.pbxCalls);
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
    this.version += 1;
    this.#persistAll(this.#data);
    this.#emit();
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
    });
  }

  setCustomerCodesBatch(pairs = []) {
    if (!Array.isArray(pairs) || !pairs.length) return 0;
    const customers = this.#data.codes.customers || {};
    const used = new Set(Object.values(customers).map((n) => Number(n)));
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

  ensureCustomerCode(canonPhone, preferredCode = null) {
    if (!canonPhone) return null;
    if (!this.#data.codes.customers[canonPhone]) {
      const used = new Set(Object.values(this.#data.codes.customers).map((n) => Number(n)));
      let assigned = null;
      const pref = Number(preferredCode);
      if (Number.isInteger(pref) && pref >= 1001 && !used.has(pref)) {
        assigned = pref;
      } else {
        let next = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001);
        while (used.has(next)) next += 1;
        assigned = next;
      }
      this.#data.codes.customers[canonPhone] = assigned;
      this.#data.codes.nextCustomerCode = Math.max(
        1001,
        Number(this.#data.codes.nextCustomerCode) || 1001,
        assigned + 1
      );
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return this.#data.codes.customers[canonPhone];
  }

  setCustomerCode(canonPhone, desiredCode) {
    const code = Number(desiredCode);
    if (!canonPhone || !Number.isInteger(code) || code < 1001) return null;
    const conflict = Object.entries(this.#data.codes.customers).find(
      ([ph, c]) => Number(c) === code && ph !== canonPhone
    );
    if (conflict) return null;
    this.#data.codes.customers[canonPhone] = code;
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

  ensureOrderCodes(orders) {
    let changed = false;
    const sorted = [...orders].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    for (const o of sorted) {
      if (!o.id) continue;
      if (!this.#data.codes.orders[o.id]) {
        const next = Math.max(1001, Number(this.#data.codes.nextOrderCode) || 1001);
        this.#data.codes.orders[o.id] = Number(o.code) >= 1001 ? Number(o.code) : next;
        this.#data.codes.nextOrderCode = Math.max(next + 1, this.#data.codes.orders[o.id] + 1);
        changed = true;
      }
    }
    if (changed) {
      this.version += 1;
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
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

function profilesKey(appState) {
  return [
    appState.rev,
    appState.updatedAt,
    (appState.orders || []).length,
    (appState.customers || []).length,
    (appState.calls || []).length,
    appState?.settings?.lapsedBuyerDays,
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

function groupByPhone(list) {
  const m = new Map();
  for (const x of list) {
    const p = toCanonicalPhone(x.phone);
    if (!p) continue;
    const a = m.get(p);
    if (a) a.push(x);
    else m.set(p, [x]);
  }
  return m;
}

function buildAllCustomerProfilesUncached(appState) {
  const data = crmRepo.getData();
  const orders = (appState.orders || []).filter((o) => !o.archived);
  const baseDir = (appState.customers || []).filter((c) => !c.archived);
  const appCalls = appState.calls || [];
  crmRepo.ensureOrderCodes(orders);

  // جمع‌آوری کل شماره‌های یکتای نرمال‌شده از همه منابع
  const phoneSet = new Set();
  for (const o of orders) {
    const p = toCanonicalPhone(o.phone);
    if (p) phoneSet.add(p);
  }
  for (const c of baseDir) {
    const p = toCanonicalPhone(c.phone);
    if (p) phoneSet.add(p);
  }
  Object.keys(data.cx || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  Object.keys(data.crm || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  Object.keys(data.cd || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  for (const r of data.rem || []) {
    const c = toCanonicalPhone(r.phone);
    if (c) phoneSet.add(c);
  }
  for (const cl of appCalls) {
    const c = toCanonicalPhone(cl.phone);
    if (c) phoneSet.add(c);
  }
  for (const cl of data.pbxCalls || []) {
    const c = toCanonicalPhone(cl.phone);
    if (c) phoneSet.add(c);
  }

  const today = toJalaliISO();
  const curJalaliYear = Number(today.slice(0, 4)) || 1405;
  const lapsedDays = Math.max(1, Number(appState?.settings?.lapsedBuyerDays) || 60);
  const profiles = [];
  const dirByPhone = new Map();
  for (const c of baseDir) {
    const p = toCanonicalPhone(c.phone);
    if (p && !dirByPhone.has(p)) dirByPhone.set(p, c);
  }
  const ordersByPhone = groupByPhone(orders);
  const callsByPhone = groupByPhone(appCalls);
  const pbxByPhone = groupByPhone(data.pbxCalls || []);
  const remByPhone = groupByPhone(data.rem || []);

  for (const phone of phoneSet) {
    const cx = data.cx[phone] || {};
    const cr = data.crm[phone] || {};
    const cd = data.cd[phone] || {};
    const dirRec = dirByPhone.get(phone) || null;

    // سفارش‌های این شماره (مرتب جدیدترین اول)
    const myOrders = [...(ordersByPhone.get(phone) || [])]
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    // حذف نرم مشتری فقط اگر سفارش نداشته باشد
    if (cx.del && myOrders.length === 0) continue;

    const myCalls = [...(callsByPhone.get(phone) || [])]
      .sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));

    const myPbx = [
      ...(pbxByPhone.get(phone) || []),
      ...myCalls
        .filter((c) => c.topic === 'تماس خط تلفن (PBX)' || c.direction === 'inbound')
        .map((c) => ({
          id: c.id,
          phone,
          date: c.date,
          time: c.time || '',
          direction: c.direction || 'inbound',
          durationSec: Number(c.durationSec) || 0,
          missed: Boolean(c.missed),
          extName: c.operator || 'خط فروش',
        })),
    ]
      .filter((v, idx, arr) => arr.findIndex((x) => x.id === v.id) === idx)
      .sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`))
      .slice(0, 25);

    const myReminders = [...(remByPhone.get(phone) || [])]
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    // اولویت نام: دستی CX > دفترچه پایه > آخرین سفارش
    const latestOrder = myOrders[0] || null;
    const rawName = cleanText(cx.name, 80) || cleanText(dirRec?.name, 80) || cleanText(latestOrder?.customerName, 80);
    const name = rawName || 'بدون نام';
    const hasRealName = Boolean(rawName);
    const city = cleanText(cx.city, 50) || cleanText(dirRec?.city, 50) || cleanText(latestOrder?.city, 50) || '';
    const instagram = cleanText(cx.instagram, 50).replace(/^@+/, '');

    // تولد و سن
    const bParsed = parseBirthdayInput(cr.full || cr.mmdd || dirRec?.birthday || '');
    const daysToBirthday = bParsed.mmdd ? daysUntilJalaliBirthday(bParsed.mmdd) : null;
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

    const productCounts = new Map();
    const colorCounts = new Map();
    const sizeCounts = new Map();
    const paymentCounts = new Map();
    const orderSummaries = [];

    for (const o of myOrders) {
      const om = data.om[o.id] || {};
      const amount = orderAmountToman(o);
      const isCancelled = Boolean(om.cancelled) || o.status === 'cancelled';
      const payMethod = om.payment && om.payment !== 'unset'
        ? om.payment
        : detectPaymentMethod(o.paymentMethod || o.notes || '', 'unset');
      const ordCost =
        om.orderCost !== undefined && om.orderCost !== ''
          ? Number(om.orderCost) || 0
          : (Number(o.accounting?.shipCost) || 0) +
            (Number(o.accounting?.packCost) || 0) +
            (Number(o.accounting?.otherCost) || 0);
      const type = om.type || (o.status === 'exchange' ? 'exchange' : 'none');
      let returned = 0;
      let exchangeSummary = '';

      if (isCancelled) {
        cancelCount += 1;
      } else {
        grossSales += amount;
        orderCostsTotal += ordCost;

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

        const pName = cleanText(o.product, 90);
        if (pName) productCounts.set(pName, (productCounts.get(pName) || 0) + 1);
        const cs = detectColorAndSize(o.product, o.color, o.size);
        if (cs.color) colorCounts.set(cs.color, (colorCounts.get(cs.color) || 0) + 1);
        if (cs.size) sizeCounts.set(cs.size, (sizeCounts.get(cs.size) || 0) + 1);
        if (payMethod !== 'unset') paymentCounts.set(payMethod, (paymentCounts.get(payMethod) || 0) + 1);
      }

      const omMerged = { ...om, payment: payMethod, type, orderCost: ordCost, cancelled: isCancelled };
      const payment = calculateOrderPaymentStatus(o, omMerged);

      orderSummaries.push({
        ...o,
        stableCode: data.codes.orders[o.id] || o.code || 1001,
        amountToman: amount,
        om: omMerged,
        payment,
        returned,
        exchangeSummary,
        unshipped: !isCancelled && (o.status === 'pending' || o.status === 'packing'),
      });
    }

    const paymentTotals = calculateCustomerPaymentTotals(orderSummaries, data.om);

    const manualExpenses = Array.isArray(cx.expenses) ? cx.expenses : [];
    const manualCostsTotal = manualExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const netSales = Math.max(0, grossSales - totalReturns);
    const totalCosts = orderCostsTotal + manualCostsTotal;
    const netValue = netSales - totalCosts;

    // امتیاز و سطح باشگاه مشتریان از طریق تابع مشترک و یکتای tiers.js
    // هر سفارش ثبت‌شده و غیرلغوشده = ۵ امتیاز + هر ۱ میلیون تومان = ۱ امتیاز (floor)
    const nonCancelOrders = orderSummaries.filter((o) => !o.om.cancelled);
    const tierInfo = calculateCustomerTier(nonCancelOrders);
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
    if (nonCancelOrders.length >= 2) {
      const asc = [...nonCancelOrders].reverse();
      const gaps = [];
      for (let i = 1; i < asc.length; i += 1) {
        const g = daysBetweenJalali(asc[i - 1].date, asc[i].date);
        if (g !== null && g >= 0) gaps.push(g);
      }
      if (gaps.length) {
        avgGapDays = Math.max(1, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length));
      }
    }

    // منابع اطلاعات (بیت‌ماسک)
    let sourceMask = Number(cd.sourceMask) || 0;
    if (dirRec) sourceMask |= 1;
    if (bParsed.mmdd) sourceMask |= 2;
    const sources = SOURCE_FLAGS.filter((f) => (sourceMask & f.bit) !== 0).map((f) => f.label);
    if (orderCount > 0) sources.push('سفارش‌ها');

    // سلیقه‌ها
    const taste = {
      favProduct: cleanText(cd.taste?.favProduct, 120),
      style: cleanText(cd.taste?.style || dirRec?.favoriteStyle, 100),
      color: cleanText(cd.taste?.color || dirRec?.favoriteColor, 100),
      criteria: cleanText(cd.taste?.criteria, 120),
      reason: cleanText(cd.taste?.reason, 120),
      budget: cleanText(cd.taste?.budget, 80),
      excludes: cleanText(cd.taste?.excludes, 150),
      source: cleanText(cd.taste?.source, 80),
    };
    const hasTaste = Object.values(taste).some((v) => Boolean(v));

    // تماس تبریک تولد در ۳۰ روز اخیر
    const birthdayCalledRecently = myCalls.some((c) => {
      if (c.topic !== 'تماس تولد و آشنایی') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 30;
    });

    // آمار تماس‌ها
    const callsStats = {
      total: myCalls.length,
      answered: myCalls.filter((c) => c.result === 'پاسخ داده شد' || c.result === 'سفارش ثبت شد').length,
      missed: myCalls.filter((c) => c.result === 'بی‌پاسخ' || c.missed).length,
      lastCall: myCalls[0] || null,
    };

    const expertNotes = Array.isArray(cd.notes) ? cd.notes : [];
    const allNoteText = [cx.note || '', ...expertNotes.map((n) => n.text || '')].join(' ');
    const hasNoAnswerNote = NO_ANSWER_REGEX.test(allNoteText) || myCalls.some((c) => c.result === 'بی‌پاسخ');

    const preferredCode =
      Number(dirRec?.code) >= 1001
        ? Number(dirRec.code)
        : Number(myOrders.find((o) => Number(o.customerCode) >= 1001)?.customerCode) || null;
    const code = crmRepo.ensureCustomerCode(phone, preferredCode);
    const hasQuestionnaire = Boolean(cd.questionnaire && Object.values(cd.questionnaire).some(Boolean));
    const hasReferral = Boolean(cd.referredBy || (sourceMask & 16));

    profiles.push({
      phone,
      displayPhone: formatDisplayPhone(phone),
      code,
      name,
      hasRealName,
      city,
      instagram,
      note: cleanText(cx.note || dirRec?.notes || '', 500),
      birthday: bParsed,
      daysToBirthday,
      age,
      birthdayCalledRecently,
      sourceMask,
      sources,
      orders: orderSummaries,
      orderCount,
      lastOrderDate,
      daysSinceLastOrder,
      avgGapDays,
      grossSales,
      totalReturns,
      returnCount,
      exchangeCount,
      cancelCount,
      netSales,
      orderCostsTotal,
      manualExpenses,
      manualCostsTotal,
      totalCosts,
      netValue,
      paymentTotals,
      totalDeposit: paymentTotals.totalDeposit,
      totalPaid: paymentTotals.totalPaid,
      totalRemaining: paymentTotals.totalRemaining,
      openBalanceOrdersCount: paymentTotals.openBalanceOrdersCount,
      successfulCount,
      pointsEligibleAmount,
      points,
      tier,
      tierInfo,
      nextTier,
      topProducts: Array.from(productCounts.entries()).sort((a, b) => b[1] - a[1]),
      topColors: Array.from(colorCounts.entries()).sort((a, b) => b[1] - a[1]),
      topSizes: Array.from(sizeCounts.entries()).sort((a, b) => b[1] - a[1]),
      dominantPayment: Array.from(paymentCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unset',
      taste,
      hasTaste,
      expertNotes,
      feedback: cleanText(cd.feedback, 300),
      nextCall: cleanText(cd.nextCall, 20),
      questionnaire: cd.questionnaire || null,
      hasQuestionnaire,
      referredBy: cleanText(cd.referredBy, 80),
      referralsCount: Number(cd.referralsCount) || 0,
      hasReferral,
      hasNoAnswerNote,
      calls: myCalls,
      callsStats,
      pbxCalls: myPbx,
      reminders: myReminders,
      openReminders: myReminders.filter((r) => !r.done),
      tags: [],
      smartNote: '',
      isBuyer: orderCount > 0,
      isPhoneOnlyLead: false,
      isChurnRisk: false,
      isLapsedBuyer: false,
      lapsedSubtitle: '',
    });
  }

  // محاسبه آستانه ۲۰٪ بالای مشتریان چندسفارشه (برچسب «پرخرید»)
  const multiOrderSales = profiles
    .filter((p) => p.orderCount > 1)
    .map((p) => p.netSales)
    .sort((a, b) => b - a);
  const bigSpenderThreshold =
    multiOrderSales.length >= 5
      ? multiOrderSales[Math.max(0, Math.floor(multiOrderSales.length * 0.2) - 1)]
      : Infinity;

  // محاسبه برچسب‌های خودکار و یادداشت هوشمند
  for (const p of profiles) {
    const tags = [];
    if (p.isBuyer) {
      tags.push({ key: p.tier, label: p.tier, tone: p.tier === 'Gold' ? 'gold' : p.tier === 'Pro' ? 'info' : 'muted' });
    }

    const isPhoneOnly = !p.isBuyer && !p.hasRealName && !p.birthday.mmdd && !p.city && !p.hasQuestionnaire && !p.hasReferral;
    p.isPhoneOnlyLead = isPhoneOnly;

    if (isPhoneOnly) {
      tags.push({ key: 'phone_lead', label: 'سرنخ (فقط شماره)', tone: 'muted' });
    } else if (!p.isBuyer) {
      tags.push({ key: 'contact', label: 'مخاطب (غیرخریدار)', tone: 'info' });
    }

    if (p.orderCount > 1 && p.netSales >= bigSpenderThreshold) {
      tags.push({ key: 'big_spender', label: 'پرخرید', tone: 'gold' });
    }
    if (p.orderCount >= 3) {
      tags.push({ key: 'loyal', label: 'وفادار', tone: 'ok' });
    }
    if (p.orderCount === 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder <= 30) {
      tags.push({ key: 'new', label: 'جدید', tone: 'ok' });
    }

    const churnLimit = Math.max(60, Math.round((p.avgGapDays || 40) * 1.5));
    if (p.orderCount > 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > churnLimit) {
      p.isChurnRisk = true;
      tags.push({ key: 'churn', label: 'در خطر ریزش', tone: 'bad' });
    }

    // «خریدار قدیمی»: دقیقاً حداقل ۲ خرید غیرکنسلی و بیش از lapsedBuyerDays روز از آخرین خرید گذشته
    if (p.orderCount >= 2 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > lapsedDays) {
      p.isLapsedBuyer = true;
      p.lapsedSubtitle = `${faNumber(p.orderCount)} بار خرید کرده، ${faNumber(p.daysSinceLastOrder)} روز است نیامده`;
      tags.push({ key: 'lapsed_buyer', label: 'خریدار قدیمی', tone: 'warn' });
    }

    if (p.returnCount > 0 || p.exchangeCount > 0) {
      tags.push({ key: 'ret_ex', label: 'مرجوعی / تعویض', tone: 'warn' });
    }
    if (!p.isBuyer && (p.hasQuestionnaire || p.hasReferral)) {
      tags.push({ key: 'sales_lead', label: 'سرنخ فروش', tone: 'gold' });
    }
    if (p.hasQuestionnaire) {
      tags.push({ key: 'questionnaire', label: 'پرسشنامه', tone: 'info' });
    }
    if (p.hasReferral) {
      tags.push({ key: 'referred', label: 'معرفی‌شده', tone: 'info' });
    }

    p.tags = tags;
    p.smartNote = buildSmartNote(p, today);
  }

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

export function buildDailyCallQueue(profiles) {
  const today = toJalaliISO();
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
        reason: `سفارش #${faNumber(oldUnshipped.stableCode)} بیش از ۷ روز ارسال‌نشده و بدون یادداشت`,
        suggestedTopic: 'پیگیری سفارش و ارسال',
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
          reason: `ارسال سفارش #${faNumber(recentShipped.stableCode)} (${recentShipped.product}) بدون تماس نظرسنجی`,
          suggestedTopic: 'پیگیری پس از خرید',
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
        reason: `تماس قبلی در ${lastCall.date} بی‌پاسخ مانده است`,
        suggestedTopic: lastCall.topic || 'پیگیری سفارش و ارسال',
        profile: p,
      });
    }

    // 8. تماس از دست رفته خط (PBX): ورودی بی‌پاسخ ظرف ۷ روز اخیر که بعدش پاسخ/لاگ دستی نداشته
    const latestMissedPbx = p.pbxCalls.find((c) => {
      if (!c.missed || c.direction !== 'inbound') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (latestMissedPbx) {
      const stamp = `${latestMissedPbx.date || ''} ${latestMissedPbx.time || ''}`;
      const answeredLater =
        p.pbxCalls.some((c) => !c.missed && `${c.date || ''} ${c.time || ''}` > stamp) ||
        p.calls.some((c) => c.topic !== 'تماس خط تلفن (PBX)' && `${c.date || ''} ${c.time || ''}` >= stamp);
      if (!answeredLater) {
        buckets.pbx_missed.push({
          type: 'pbx_missed',
          phone: p.phone,
          name: p.name,
          reason: `تماس ورودی بی‌پاسخ خط (${latestMissedPbx.date} ${latestMissedPbx.time || ''})`,
          suggestedTopic: 'سوال درباره محصول',
          profile: p,
        });
      }
    }
  }

  buckets.churn.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  buckets.lapsed.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  return buckets;
}

/* ---------- جمع‌آوری آمار سلیقه‌ها و پیشنهادهای datalist (۲۵ مورد) ---------- */

export function collectTasteAnalytics(profiles) {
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
  const withTasteCount = profiles.filter((p) => p.hasTaste).length;
  const buyerWithoutTasteCount = profiles.filter((p) => p.isBuyer && !p.hasTaste).length;
  return { byField, withTasteCount, buyerWithoutTasteCount };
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
