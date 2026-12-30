/**
 * موتور هسته حسابداری «امپراطور چرم» (Pure Zero-DOM Core + Persistent Repository)
 *
 * ماژول‌های داخلی خالص (Pure):
 * - Money       : اعداد صحیح تومان، بیس‌پوینت (۲٫۵٪ = ۲۵۰)، گردکردن مرکزی بدون خطای جمع
 * - Dates       : اعتبارسنجی تاریخ شمسی (ماه ۱-۱۲، روز مطابق طول ماه)، شمارش عددی ماه‌ها و نسبت روزانه
 * - Validator   : اعتبارسنجی مبلغ، درصد، تصویر base64 ایمن، ۴ رقم آخر کارت
 * - Calc        : فرمول دقیق سود سفارش، مرجوعی/تعویض/کنسلی/بیعانه، تکرار هزینه، پورسانت، سربه‌سر و پیش‌بینی
 * - Ledger      : سند خودکار و دستی دوطرفه (تراز اجباری)، ترازنامه آزمایشی و گردش حساب
 * - Reports     : سودآوری به تفکیک فروشنده/دسته/تأمین‌کننده/پرداخت/شهر/محصول/رنگ و سایز، سن مطالبات، LTV
 * - BackupCrypto: بکاپ JSON نسخه‌دار با امضای SHA-256 و رمزنگاری اختیاری AES-GCM
 * - accRepo     : مخزن با UUID، قفل دوره، حذف نرم + سطل بازیافت، همزمانی نسخه‌ای، لاگ ممیزی فقط‌افزودنی و Undo
 */

import {
  cleanText,
  safeJsonParse,
  sanitizeCsvCell,
  sha256Hex,
  hasPermission,
  uid,
} from './security.js';
import {
  DELEGATION_ALLOWED_ACTIONS,
  DELEGATION_ACTION_LABELS,
  DELEGATION_HIGH_PRIV_BLACKLIST,
  canDelegated,
  sanitizeDelegatedRecordForAssignee,
  normalizeIdentityToken,
} from './delegationSecurity.js';
import { APP_CONFIG } from '../../config/app.config.js';
import { toLatinDigits, faNumber, faOrderCode, formatToman, toJalaliISO, normalizePersian, jalaliToGregorian } from './jalali.js';
import { crmRepo, registerAccountingDataProvider, orderAmountToman, detectPaymentMethod, normalizeSupplierName, daysBetweenJalali, toCanonicalPhone, formatDisplayPhone, detectColorAndSize } from './crmEngine.js';
import { calculateOrderPaymentStatus } from './paymentStatus.js';
import { Reconcile } from './platformReconcile.js';
import { SupplierDelivery } from './supplierDelivery.js';
import { deriveOrderLines } from './orderLines.js';
import {
  normalizeSupplierKey,
  cleanSupplierDisplayName,
  isNonSupplierLabel,
  makeDeterministicSupplierId,
  resolveSupplier,
} from './supplierDirectory.js';
import {
  SupplierDispatch,
  DISPATCH_STATUSES,
  DISPATCH_TO_US_SUBMODES,
  findAlreadyDispatchedLineConflicts,
} from './supplierDispatch.js';
import {
  PlatformDiscounts,
  computeDiscountBatchSignature,
} from './platformDiscounts.js';
import {
  Reminders,
  parseStrictJalali,
  addJalaliDays as addJalaliDaysExact,
} from './reminders.js';
import { buildDataVersionKey } from './versionedCache.js';
import {
  ACC_SCHEMA_VERSION,
  ACCOUNT_KINDS,
  ACCOUNT_KIND_LABELS,
  IRANIAN_BANK_PRESETS,
  DEFAULT_ACCOUNT_CHANNELS,
  V6_ARRAY_ENTITY_KEYS,
  CASH_TXN_SOURCE_TYPES,
  SUPPLIER_CHARGE_REASONS,
  SUPPLIER_CHARGE_REASON_LABELS,
  SUPPLIER_CHARGE_SHARE_MODES,
  SUPPLIER_CHARGE_STATUSES,
  SETTLE_CYCLES,
  MATCH_STATUSES,
  SUPPLIER_PAYABLE_STATUSES,
  FULFILLMENT_STATUSES,
  SOURCING_MODES,
  DELIVERY_STATES,
  buildCashTxnIdempotencyKey,
  resolveDefaultAccountId,
  resolveChannelAccountId,
  resolvePlatformDefaultAccountId,
  getInstallmentPlatformKeys,
  normalizeChannelKey,
  validateStrictIntToman,
  validateStrictBp,
  validateSupplierChargeV6,
  Fees,
  getLatestScheduleFeeBp,
  createDefaultPlatformConfigs,
  normalizeOrderFinV6,
  upsertIdempotentCashTxn,
  migrateAccData,
  computeBalancesFromCashTxns,
  computeReceivableBatches,
} from './accountingModelV6.js';

export {
  ACC_SCHEMA_VERSION,
  ACCOUNT_KINDS,
  ACCOUNT_KIND_LABELS,
  IRANIAN_BANK_PRESETS,
  DEFAULT_ACCOUNT_CHANNELS,
  V6_ARRAY_ENTITY_KEYS,
  CASH_TXN_SOURCE_TYPES,
  SUPPLIER_CHARGE_REASONS,
  SUPPLIER_CHARGE_REASON_LABELS,
  SUPPLIER_CHARGE_SHARE_MODES,
  SUPPLIER_CHARGE_STATUSES,
  SETTLE_CYCLES,
  MATCH_STATUSES,
  SUPPLIER_PAYABLE_STATUSES,
  FULFILLMENT_STATUSES,
  SOURCING_MODES,
  DELIVERY_STATES,
  buildCashTxnIdempotencyKey,
  resolveDefaultAccountId,
  resolveChannelAccountId,
  resolvePlatformDefaultAccountId,
  getInstallmentPlatformKeys,
  normalizeChannelKey,
  validateStrictIntToman,
  validateStrictBp,
  validateSupplierChargeV6,
  Fees,
  getLatestScheduleFeeBp,
  createDefaultPlatformConfigs,
  normalizeOrderFinV6,
  migrateAccData,
  computeBalancesFromCashTxns,
  computeReceivableBatches,
  Reconcile,
  SupplierDelivery,
  SupplierDispatch,
  PlatformDiscounts,
  Reminders,
  DELEGATION_ALLOWED_ACTIONS,
  DELEGATION_ACTION_LABELS,
  DELEGATION_HIGH_PRIV_BLACKLIST,
  canDelegated,
  sanitizeDelegatedRecordForAssignee,
};

export const Delegations = Object.freeze({
  ALLOWED_ACTIONS: DELEGATION_ALLOWED_ACTIONS,
  ACTION_LABELS: DELEGATION_ACTION_LABELS,
  HIGH_PRIV_BLACKLIST: DELEGATION_HIGH_PRIV_BLACKLIST,
  canDelegated,
  sanitizeRecord: sanitizeDelegatedRecordForAssignee,
  isExpired(d, now = Date.now()) {
    const exp = Number(d?.expiresAt || 0);
    return exp > 0 && exp <= now;
  },
  remainingHours(d, now = Date.now()) {
    const exp = Number(d?.expiresAt || 0);
    if (!exp || exp <= now) return 0;
    return Math.max(1, Math.ceil((exp - now) / 3_600_000));
  },
});

const ACC_LEGACY_STORAGE_KEY_V5 = 'emperor_acc_v5';
const ACC_STORAGE_KEY = 'emperor_acc_v6';
const MAX_SAFE_TOMAN = 50_000_000_000; // سقف منطقی ۵۰ میلیارد تومان برای هر ردیف
const MAX_RECEIPT_BYTES = 1_500_000; // ۱.۵ مگابایت

/* ============================================================================
 * ۱. ثابت‌ها و دسته‌بندی‌ها
 * ============================================================================ */

export const PAYMENT_METHOD_KEYS = Object.freeze([
  { key: 'cash', label: 'نقد / کارت / پوز' },
  { key: 'snap', label: 'اسنپ‌پی' },
  { key: 'digi', label: 'دیجی‌پی' },
  { key: 'torob', label: 'ترب‌پی' },
  { key: 'other', label: 'سایر' },
]);

const INSTALLMENT_PLATFORMS = Object.freeze(['snap', 'digi', 'torob']);

export const EXPENSE_CATEGORIES = Object.freeze([
  { key: 'pack', label: 'بسته‌بندی', icon: '📦' },
  { key: 'gift', label: 'هدیه و اشانتیون', icon: '🎁' },
  { key: 'transport', label: 'حمل‌ونقل و پیک', icon: '🚚' },
  { key: 'ads', label: 'تبلیغات و بازاریابی', icon: '📣' },
  { key: 'pay', label: 'حقوق و دستمزد پرسنل', icon: '👥' },
  { key: 'rent', label: 'اجاره و قبوض', icon: '🏢' },
  { key: 'internet', label: 'اینترنت، نرم‌افزار و سرور', icon: '🌐' },
  { key: 'photo', label: 'عکاسی، مدل و تولید محتوا', icon: '📸' },
  { key: 'bankfee', label: 'کارمزد بانکی و شاپرک', icon: '🏦' },
  { key: 'repair', label: 'تعمیرات و نگهداری', icon: '🛠️' },
  { key: 'consulting', label: 'حسابداری، حقوقی و مشاوره', icon: '⚖️' },
  { key: 'oth', label: 'سایر هزینه‌ها', icon: '🧾' },
]);

export const RETURN_REASONS = Object.freeze([
  'نامناسب بودن سایز',
  'عدم تطابق رنگ با انتظار',
  'ایراد کیفی یا دوخت',
  'انصراف مشتری',
  'تأخیر در ارسال',
  'آسیب در حمل‌ونقل',
  'سایر دلایل',
]);

export const CHART_OF_ACCOUNTS = Object.freeze([
  { code: '101', key: 'cash', label: 'صندوق نقدی', type: 'asset' },
  { code: '102', key: 'bank', label: 'حساب‌های بانکی', type: 'asset' },
  { code: '103', key: 'receivable_platform', label: 'مطالبات پلتفرم‌های اقساطی', type: 'asset' },
  { code: '104', key: 'inventory', label: 'موجودی کالا', type: 'asset' },
  { code: '105', key: 'cheque_in', label: 'اسناد دریافتنی (چک‌ها)', type: 'asset' },
  { code: '201', key: 'payable_supplier', label: 'بدهی به تأمین‌کنندگان', type: 'liability' },
  { code: '202', key: 'deposits', label: 'پیش‌دریافت و بیعانه مشتریان', type: 'liability' },
  { code: '203', key: 'cheque_out', label: 'اسناد پرداختنی (چک‌ها)', type: 'liability' },
  { code: '204', key: 'tax_payable', label: 'مالیات پرداختنی', type: 'liability' },
  { code: '301', key: 'equity', label: 'سرمایه مالک', type: 'equity' },
  { code: '302', key: 'drawings', label: 'برداشت شخصی مالک', type: 'equity' },
  { code: '401', key: 'sales', label: 'درآمد فروش کالا', type: 'revenue' },
  { code: '402', key: 'returns', label: 'برگشت از فروش و تعویض', type: 'contra_revenue' },
  { code: '501', key: 'cogs', label: 'بهای تمام‌شده کالای فروش‌رفته', type: 'expense' },
  { code: '502', key: 'commission', label: 'هزینه کمیسیون پلتفرم‌ها و درگاه', type: 'expense' },
  { code: '503', key: 'tax', label: 'مالیات و ارزش افزوده', type: 'expense' },
  { code: '504', key: 'opex', label: 'هزینه‌های عملیاتی و متفرقه', type: 'expense' },
]);

export const PRODUCT_CATEGORIES = Object.freeze([
  { key: 'کیف پول', rx: /کیف\s*پول|جاکارتی/ },
  { key: 'کیف', rx: /کیف|کوله|دوشی|اداری/ },
  { key: 'کمربند', rx: /کمربند/ },
  { key: 'بوت', rx: /بوت|نیم[\s‌]*بوت|چکمه/ },
  { key: 'کتونی', rx: /کتونی|اسنیکر|ورزشی/ },
  { key: 'صندل', rx: /صندل|دمپایی/ },
  { key: 'کفش', rx: /کفش|لوفر|دربی|آکسفورد|کالج|مجلسی/ },
]);

export function detectProductCategory(productName) {
  const norm = normalizePersian(productName || '');
  for (const cat of PRODUCT_CATEGORIES) {
    if (cat.rx.test(norm)) return cat.key;
  }
  return 'سایر محصولات';
}

function newUuid() {
  if (globalThis.crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback RFC4122-v4 using getRandomValues
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ============================================================================
 * ۲. ماژول خالص پول و بیس‌پوینت (Money)
 * ============================================================================ */

export const Money = Object.freeze({
  /** گردکردن مرکزی عدد صحیح تومان (نصف به بالا برای اعداد مثبت) */
  roundMoney(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n);
  },

  /** تبدیل ورودی کاربر (ارقام فارسی/عربی + جداکننده هزارگان) به عدد صحیح تومان */
  parseToman(raw, { allowNegative = false, max = MAX_SAFE_TOMAN, strictInt = false } = {}) {
    if (raw === '' || raw === null || raw === undefined) return { ok: true, value: 0 };
    let latin = toLatinDigits(String(raw)).replace(/[,٬،/\s_]/g, '').trim();
    if (!latin) return { ok: true, value: 0 };
    if (/^-?\d{1,3}(\.\d{3})+$/.test(latin)) latin = latin.replace(/\./g, '');
    if (strictInt && !/^-?\d+$/.test(latin)) {
      return { ok: false, error: 'مبلغ باید عدد صحیح تومان بدون اعشار باشد.' };
    }
    if (!/^-?\d+(\.\d+)?$/.test(latin)) {
      return { ok: false, error: 'مبلغ باید یک عدد معتبر باشد.' };
    }
    const num = Math.round(Number(latin));
    if (!Number.isSafeInteger(num)) {
      return { ok: false, error: 'مبلغ خارج از محدوده مجاز است.' };
    }
    if (!allowNegative && num < 0) {
      return { ok: false, error: 'مبلغ نمی‌تواند منفی باشد.' };
    }
    if (Math.abs(num) > max) {
      return { ok: false, error: 'مبلغ از سقف منطقی مجاز بیشتر است.' };
    }
    return { ok: true, value: num };
  },

  /** تبدیل درصد (مثلاً 2.5، 2,5 یا ۲٫۵) به بیس‌پوینت عدد صحیح (250) */
  pctToBp(rawPct) {
    const latin = toLatinDigits(String(rawPct ?? '0'))
      .replace(/[%\s]/g, '')
      .replace(/[٫,،٬]/g, '.')
      .trim();
    if (!latin) return { ok: true, value: 0 };
    if (!/^\d+(\.\d+)?$/.test(latin)) {
      return { ok: false, error: 'درصد باید بین ۰ تا ۱۰۰ باشد.' };
    }
    const num = Number(latin);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      return { ok: false, error: 'درصد باید بین ۰ تا ۱۰۰ باشد.' };
    }
    return { ok: true, value: Math.round(num * 100) };
  },

  bpToPct(bp) {
    return (Number(bp) || 0) / 100;
  },

  /** اعمال بیس‌پوینت (۱۰۰۰۰ = ۱۰۰٪) با گردکردن مرکزی صحیح */
  applyBp(tomanInt, bp) {
    const base = Math.trunc(Number(tomanInt) || 0);
    const rate = Math.trunc(Number(bp) || 0);
    if (base === 0 || rate === 0) return 0;
    return Money.roundMoney((base * rate) / 10000);
  },

  /** نمایش مبلغ تومان فارسی (با پشتیبانی حالت نمایش عمومی 🙈) */
  format(tomanInt, { masked = false, unit = true, approx = false } = {}) {
    if (masked) return '••••••';
    const n = Money.roundMoney(tomanInt);
    const sign = n < 0 ? '−' : '';
    const absStr = Math.abs(n).toLocaleString('en-US');
    const prefix = approx ? '≈ ' : '';
    return `${prefix}${sign}${faNumber(absStr)}${unit ? ' تومان' : ''}`;
  },

  formatPctFromBp(bp) {
    const pct = Money.bpToPct(bp);
    const str = Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
    return `${faNumber(str)}٪`;
  },
});

/* ============================================================================
 * ۳. ماژول خالص تاریخ شمسی (Dates)
 * ============================================================================ */

const PARSE_CACHE = new Map();
const EPOCH_DAY_CACHE = new Map();
export const Dates = Object.freeze({
  isJalaliLeap(jy) {
    const r = ((Number(jy) % 33) + 33) % 33;
    return [1, 5, 9, 13, 17, 22, 26, 30].includes(r);
  },

  daysInMonth(jy, jm) {
    if (jm < 1 || jm > 12) return 0;
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    return Dates.isJalaliLeap(jy) ? 30 : 29;
  },

  /** اعتبارسنجی دقیق تاریخ شمسی YYYY/MM/DD */
  parseJalali(raw) {
    const key = typeof raw === 'string' ? raw : null;
    if (key !== null && PARSE_CACHE.has(key)) return PARSE_CACHE.get(key);
    const out = Dates.parseJalaliRaw(raw);
    if (key !== null) {
      if (PARSE_CACHE.size > 30000) PARSE_CACHE.clear();
      PARSE_CACHE.set(key, out);
    }
    return out;
  },

  parseJalaliRaw(raw) {
    const s = toLatinDigits(String(raw || '')).trim().replace(/-/g, '/');
    const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y < 1300 || y > 1500 || mo < 1 || mo > 12) return null;
    const maxD = Dates.daysInMonth(y, mo);
    if (d < 1 || d > maxD) return null;
    const iso = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
    return { y, m: mo, d, ym: `${y}/${String(mo).padStart(2, '0')}`, iso };
  },

  isValidJalaliDate(raw) {
    return Dates.parseJalali(raw) !== null;
  },

  /** تبدیل YYYY/MM به عدد صحیح برای مقایسه دقیق ریاضی (نه رشته‌ای!) */
  ymToInt(ym) {
    const s = toLatinDigits(String(ym || '')).trim().replace(/-/g, '/');
    const m = s.match(/^(\d{4})\/(\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    return y * 12 + (mo - 1);
  },

  intToYm(n) {
    const y = Math.floor(n / 12);
    const mo = (n % 12) + 1;
    return `${y}/${String(mo).padStart(2, '0')}`;
  },

  compareYM(a, b) {
    const ia = Dates.ymToInt(a);
    const ib = Dates.ymToInt(b);
    if (ia === null || ib === null) return 0;
    return ia - ib;
  },

  monthsBetweenYM(startYm, endYm) {
    const a = Dates.ymToInt(startYm);
    const b = Dates.ymToInt(endYm);
    if (a === null || b === null) return null;
    return b - a;
  },

  shiftYM(ym, deltaMonths) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return ym;
    return Dates.intToYm(idx + deltaMonths);
  },

  monthStart(ym) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return '';
    return `${Dates.intToYm(idx)}/01`;
  },

  monthEnd(ym) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return '';
    const norm = Dates.intToYm(idx);
    const [y, m] = norm.split('/').map(Number);
    return `${norm}/${String(Dates.daysInMonth(y, m)).padStart(2, '0')}`;
  },

  /** تبدیل تاریخ شمسی به شماره روز مطلق میلادی جهت محاسبه دقیق روزهای بازه */
  toEpochDay(isoJalali) {
    const key = typeof isoJalali === 'string' ? isoJalali : null;
    if (key !== null && EPOCH_DAY_CACHE.has(key)) return EPOCH_DAY_CACHE.get(key);
    const p = Dates.parseJalali(isoJalali);
    let out = null;
    if (p) {
      const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
      out = Math.floor(Date.UTC(gy, gm - 1, gd) / 86400000);
    }
    if (key !== null) {
      if (EPOCH_DAY_CACHE.size > 20000) EPOCH_DAY_CACHE.clear();
      EPOCH_DAY_CACHE.set(key, out);
    }
    return out;
  },

  isDateInRange(dateIso, startIso, endIso) {
    const d = Dates.toEpochDay(dateIso);
    if (d === null) return false;
    const s = startIso ? Dates.toEpochDay(startIso) : null;
    const e = endIso ? Dates.toEpochDay(endIso) : null;
    if (s !== null && d < s) return false;
    if (e !== null && d > e) return false;
    return true;
  },

  /** محاسبه تعداد روز همپوشانی یک ماه شمسی با بازه [startIso, endIso] */
  overlapDaysInMonth(ym, startIso, endIso) {
    const ms = Dates.toEpochDay(Dates.monthStart(ym));
    const me = Dates.toEpochDay(Dates.monthEnd(ym));
    const rs = Dates.toEpochDay(startIso);
    const re = Dates.toEpochDay(endIso);
    if (ms === null || me === null || rs === null || re === null) return { overlap: 0, totalDays: 30 };
    const totalDays = me - ms + 1;
    const from = Math.max(ms, rs);
    const to = Math.min(me, re);
    return { overlap: to >= from ? to - from + 1 : 0, totalDays };
  },

  listMonthsBetween(startIso, endIso) {
    const ps = Dates.parseJalali(startIso);
    const pe = Dates.parseJalali(endIso);
    if (!ps || !pe) return [];
    const a = Dates.ymToInt(ps.ym);
    const b = Dates.ymToInt(pe.ym);
    if (a === null || b === null || b < a) return [];
    const out = [];
    for (let i = a; i <= b; i += 1) out.push(Dates.intToYm(i));
    return out;
  },
});

/* ============================================================================
 * ۴. ماژول اعتبارسنجی امنیتی (Validator)
 * ============================================================================ */

export const Validator = Object.freeze({
  validateReceiptDataUrl(dataUrl) {
    if (!dataUrl) return { ok: true, value: '' };
    const s = String(dataUrl).trim();
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) {
      return { ok: false, error: 'فقط تصویر JPG، PNG یا WebP معتبر مجاز است.' };
    }
    const approxBytes = Math.floor((s.length * 3) / 4);
    if (approxBytes > MAX_RECEIPT_BYTES) {
      return { ok: false, error: 'حجم تصویر رسید بیش از حد مجاز (۱.۵ مگابایت) است.' };
    }
    return { ok: true, value: s };
  },

  /** استخراج ایمن فقط ۴ رقم آخر کارت (هرگز شماره ۱۶ رقمی کامل ذخیره نمی‌شود) */
  extractLast4Card(raw) {
    const digits = toLatinDigits(String(raw || '')).replace(/\D/g, '');
    if (!digits) return '';
    return digits.slice(-4);
  },

  normalizePayMethod(rawPay) {
    const p = String(rawPay || '').toLowerCase().trim();
    if (p === 'snap' || p === 'snappay') return 'snap';
    if (p === 'digi' || p === 'digipay') return 'digi';
    if (p === 'torob' || p === 'torobpay') return 'torob';
    if (p === 'cash' || p === 'card' || p === 'gateway' || p === 'deposit') return 'cash';
    if (p === 'other') return 'other';
    const detected = detectPaymentMethod(rawPay, 'cash');
    if (detected === 'snappay') return 'snap';
    if (detected === 'digipay') return 'digi';
    if (detected === 'torobpay') return 'torob';
    if (detected === 'cash') return 'cash';
    return 'other';
  },

  validateStrictIntToman,
  validateStrictBp,

  validatePlatformConfig(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات پلتفرم نامعتبر است.' };
    const key = normalizeChannelKey(input.key);
    if (!key || !/^[a-z0-9_-]{2,32}$/.test(key)) return { ok: false, error: 'کلید پلتفرم معتبر نیست.' };
    const label = cleanText(input.label, 60);
    if (!label) return { ok: false, error: 'نام نمایشی پلتفرم الزامی است.' };
    const feeCheck = validateStrictBp(input.feeBp, { fieldLabel: 'کارمزد پلتفرم' });
    if (!feeCheck.ok) return feeCheck;
    const settleCycle = SETTLE_CYCLES.includes(input.settleCycle) ? input.settleCycle : 'weekly';
    return { ok: true, value: { key, label, feeBp: feeCheck.value, settleCycle } };
  },

  validatePlatformSale(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'ردیف فروش پلتفرم نامعتبر است.' };
    const platform = normalizeChannelKey(input.platform);
    const ref = cleanText(input.platformOrderRef, 120);
    if (!ref) return { ok: false, error: 'کد سفارش/رهگیری پلتفرم الزامی است.' };
    const parsedDate = Dates.parseJalali(input.saleDate);
    if (!parsedDate) return { ok: false, error: 'تاریخ فروش شمسی پلتفرم معتبر نیست.' };
    const gross = validateStrictIntToman(input.grossAmount, { allowZero: false, fieldLabel: 'مبلغ ناخالص فروش پلتفرم' });
    if (!gross.ok) return gross;
    const fee = validateStrictIntToman(input.feeAmount ?? 0, { allowZero: true, fieldLabel: 'کارمزد پلتفرم' });
    if (!fee.ok) return fee;
    if (fee.value > gross.value) return { ok: false, error: 'کارمزد پلتفرم نمی‌تواند بیشتر از مبلغ فروش باشد.' };
    const netRaw = input.netAmount !== undefined && input.netAmount !== null && input.netAmount !== ''
      ? input.netAmount
      : gross.value - fee.value;
    const net = validateStrictIntToman(netRaw, { allowZero: true, fieldLabel: 'مبلغ خالص پلتفرم' });
    if (!net.ok) return net;
    const matchStatus = MATCH_STATUSES.includes(input.matchStatus) ? input.matchStatus : 'unmatched';
    return {
      ok: true,
      value: {
        platform,
        platformOrderRef: ref,
        saleDate: parsedDate.iso,
        grossAmount: gross.value,
        feeAmount: fee.value,
        netAmount: net.value,
        matchStatus,
      },
    };
  },

  validateSettlement(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات تسویه پلتفرم نامعتبر است.' };
    const platform = normalizeChannelKey(input.platform);
    const kind = ['weekly', 'monthly', 'manual'].includes(input.kind) ? input.kind : 'manual';
    const parsedDate = Dates.parseJalali(input.receivedDate);
    if (!parsedDate) return { ok: false, error: 'تاریخ دریافت تسویه معتبر نیست.' };
    const amt = validateStrictIntToman(input.amount, { allowZero: false, fieldLabel: 'مبلغ تسویه' });
    if (!amt.ok) return amt;
    const allocations = Array.isArray(input.allocations) ? input.allocations : [];
    let allocSum = 0;
    const cleanAllocs = [];
    for (const a of allocations) {
      const aAmt = validateStrictIntToman(a?.amount, { allowZero: false, fieldLabel: 'مبلغ تخصیص تسویه' });
      if (!aAmt.ok) return aAmt;
      allocSum += aAmt.value;
      cleanAllocs.push({
        platformSaleId: cleanText(a?.platformSaleId || '', 80) || null,
        orderId: cleanText(a?.orderId || '', 80) || null,
        amount: aAmt.value,
      });
    }
    if (allocSum > amt.value) {
      return { ok: false, error: 'مجموع تخصیص‌های تسویه نمی‌تواند بیشتر از مبلغ کل واریزی باشد.' };
    }
    return {
      ok: true,
      value: {
        platform,
        kind,
        receivedDate: parsedDate.iso,
        amount: amt.value,
        allocations: cleanAllocs,
        unallocatedAmount: amt.value - allocSum,
      },
    };
  },

  validateCashTxn(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات تراکنش حساب نامعتبر است.' };
    const accountId = cleanText(input.accountId, 60);
    if (!accountId) return { ok: false, error: 'حساب مقصد/مبدأ تراکنش الزامی است.' };
    const direction = input.direction === 'in' || input.direction === 'out' ? input.direction : '';
    if (!direction) return { ok: false, error: 'جهت تراکنش باید ورودی (in) یا خروجی (out) باشد.' };
    const parsedDate = Dates.parseJalali(input.date);
    if (!parsedDate) return { ok: false, error: 'تاریخ شمسی تراکنش معتبر نیست.' };
    const amt = validateStrictIntToman(input.amount, { allowZero: false, fieldLabel: 'مبلغ تراکنش' });
    if (!amt.ok) return amt;
    const srcType = CASH_TXN_SOURCE_TYPES.includes(input.source?.type) ? input.source.type : 'manual';
    const srcId = cleanText(input.source?.id || '', 120);
    const status = input.status === 'draft' ? 'draft' : 'confirmed';
    return {
      ok: true,
      value: {
        accountId,
        direction,
        amount: amt.value,
        date: parsedDate.iso,
        source: { type: srcType, id: srcId },
        status,
      },
    };
  },

  validateSupplierPurchase(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات خرید انبار نامعتبر است.' };
    const parsedDate = Dates.parseJalali(input.date);
    if (!parsedDate) return { ok: false, error: 'تاریخ خرید انبار معتبر نیست.' };
    if (!Array.isArray(input.items) || input.items.length === 0) {
      return { ok: false, error: 'حداقل یک قلم کالا برای خرید انبار الزامی است.' };
    }
    const items = [];
    let total = 0;
    for (const it of input.items) {
      const name = cleanText(it?.name, 100);
      if (!name) return { ok: false, error: 'نام کالا در ردیف خرید انبار الزامی است.' };
      const qtyCheck = validateStrictIntToman(it?.qty, { allowZero: false, max: 1_000_000, fieldLabel: 'تعداد کالا' });
      if (!qtyCheck.ok) return qtyCheck;
      const costCheck = validateStrictIntToman(it?.unitCost, { allowZero: false, fieldLabel: 'قیمت واحد خرید' });
      if (!costCheck.ok) return costCheck;
      const lineTotal = qtyCheck.value * costCheck.value;
      if (!Number.isSafeInteger(lineTotal) || lineTotal > MAX_SAFE_TOMAN) {
        return { ok: false, error: 'جمع ردیف خرید از سقف مجاز بیشتر است.' };
      }
      total += lineTotal;
      items.push({
        warehouseItemId: cleanText(it?.warehouseItemId || '', 60) || null,
        sku: cleanText(it?.sku || '', 40),
        name,
        color: cleanText(it?.color || '', 40),
        size: cleanText(it?.size || '', 20),
        qty: qtyCheck.value,
        unitCost: costCheck.value,
      });
    }
    if (total > MAX_SAFE_TOMAN) return { ok: false, error: 'جمع کل خرید انبار از سقف مجاز بیشتر است.' };
    return { ok: true, value: { date: parsedDate.iso, items, total } };
  },

  validateSupplierDispatch(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات لیست ارسال تأمین‌کننده نامعتبر است.' };
    const supplierId = cleanText(input.supplierId, 80);
    if (!supplierId) return { ok: false, error: 'انتخاب تأمین‌کننده الزامی است.' };
    const orderIds = Array.isArray(input.orderIds)
      ? Array.from(new Set(input.orderIds.map((x) => cleanText(x, 80)).filter(Boolean)))
      : [];
    const lineIds = Array.isArray(input.lineIds)
      ? Array.from(new Set(input.lineIds.map((x) => cleanText(x, 80)).filter(Boolean)))
      : [];
    if (!orderIds.length && !lineIds.length) {
      return { ok: false, error: 'حداقل یک سفارش یا ردیف کالا برای ارسال به تأمین‌کننده لازم است.' };
    }
    const mode = input.mode === 'detailed' ? 'detailed' : 'summary';
    const deliveryMode = input.deliveryMode === 'to_us' ? 'to_us' : 'supplier_ships';
    const toUsSubMode = DISPATCH_TO_US_SUBMODES.includes(input.toUsSubMode)
      ? input.toUsSubMode
      : 'warehouse_dropoff';
    const includeCustomerPii = mode === 'detailed' && Boolean(input.includeCustomerPii);
    const rawPii = input.customerPiiFields && typeof input.customerPiiFields === 'object' ? input.customerPiiFields : {};
    const customerPiiFields = {
      name: includeCustomerPii && rawPii.name !== false,
      city: includeCustomerPii && rawPii.city !== false,
      address: includeCustomerPii && Boolean(rawPii.address),
      postalCode: includeCustomerPii && Boolean(rawPii.postalCode),
      phone: includeCustomerPii && Boolean(rawPii.phone),
    };
    const includeBuyPrice = Boolean(input.includeBuyPrice);
    const carrierId = cleanText(input.carrierId || '', 40);
    const trackingCode = cleanText(toLatinDigits(String(input.trackingCode || '')).trim(), 80);
    const overrideDuplicateReason = cleanText(input.overrideDuplicateReason || input.overrideReason || '', 240);
    return {
      ok: true,
      value: {
        supplierId,
        orderIds,
        lineIds,
        mode,
        deliveryMode,
        toUsSubMode,
        includeCustomerPii,
        customerPiiFields,
        includeBuyPrice,
        carrierId,
        trackingCode,
        overrideDuplicateReason,
      },
    };
  },

  validateDiscountBatch(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات دسته تخفیف پلتفرم نامعتبر است.' };
    const platform = normalizeChannelKey(input.platform);
    const totalCheck = validateStrictIntToman(input.totalAmount, { allowZero: false, fieldLabel: 'مبلغ کل تخفیف' });
    if (!totalCheck.ok) return totalCheck;
    if (input.fromDate && !Dates.isValidJalaliDate(input.fromDate)) {
      return { ok: false, error: 'تاریخ شروع بازه تخفیف معتبر نیست.' };
    }
    if (input.toDate && !Dates.isValidJalaliDate(input.toDate)) {
      return { ok: false, error: 'تاریخ پایان بازه تخفیف معتبر نیست.' };
    }
    const adjustments = Array.isArray(input.adjustments) ? input.adjustments : [];
    for (const adj of adjustments) {
      const aCheck = validateStrictIntToman(adj?.amount, { allowZero: false, fieldLabel: 'مبلغ تخفیف سفارش' });
      if (!aCheck.ok) return aCheck;
    }
    return { ok: true, value: { platform, totalAmount: totalCheck.value } };
  },

  validateReminder(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات یادآور نامعتبر است.' };
    const title = cleanText(input.title, 140);
    if (!title) return { ok: false, error: 'عنوان یادآور الزامی است.' };
    const parsedDue = Dates.parseJalali(input.dueAt);
    if (!parsedDue) return { ok: false, error: 'تاریخ سررسید یادآور معتبر نیست.' };
    const allowedTypes = ['installment', 'supplier_settle', 'platform_settlement', 'cheque_due', 'follow_up', 'custom'];
    const type = allowedTypes.includes(input.type) ? input.type : 'custom';
    return { ok: true, value: { title, dueAt: parsedDue.iso, type } };
  },

  validateDelegation(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'اطلاعات واگذاری نامعتبر است.' };
    const assigneeId = cleanText(input.assigneeId, 80);
    if (!assigneeId) return { ok: false, error: 'انتخاب همکار برای واگذاری الزامی است.' };
    const refType = cleanText(input.scope?.refType, 40);
    const refId = cleanText(input.scope?.refId, 80);
    if (!refType || !refId) return { ok: false, error: 'محدوده رکورد واگذاری (refType و refId) الزامی است.' };
    const allowedRefTypes = new Set(['installment', 'order_installment', 'reminder', 'order', 'supplier_dispatch']);
    if (!allowedRefTypes.has(refType)) {
      return { ok: false, error: 'نوع رکورد واگذاری پشتیبانی نمی‌شود.' };
    }
    const rawScopeActions = input.scope?.actions;
    const rawActions = Array.isArray(rawScopeActions)
      ? rawScopeActions.map((a) => cleanText(a, 40)).filter(Boolean)
      : [];
    if (!rawActions.length) return { ok: false, error: 'حداقل یک اکشن مجاز برای واگذاری الزامی است.' };
    const blacklist = new Set(DELEGATION_HIGH_PRIV_BLACKLIST);
    const whitelist = new Set(DELEGATION_ALLOWED_ACTIONS);
    for (const a of rawActions) {
      if (blacklist.has(a) || !whitelist.has(a)) {
        return { ok: false, error: `اکشن «${a}» خارج از محدوده مجاز تفویض کار است.` };
      }
    }
    const actions = Array.from(new Set(rawActions));
    return { ok: true, value: { assigneeId, scope: { refType, refId, actions } } };
  },
});

/* ============================================================================
 * ۵. تنظیمات و داده‌های پایه حسابداری
 * ============================================================================ */

export function createDefaultSettings() {
  return {
    v: ACC_SCHEMA_VERSION,
    fyStart: '01/01',
    pct: {
      snap: 1100,  // ۱۱٪ (پیش‌فرض نسخه ۶)
      digi: 550,   // ۵.۵٪
      torob: 400,  // ۴٪
      cash: 100,   // ۱٪ کارمزد درگاه/پوز
      other: 0,
      vat: 0,      // ارزش افزوده جداگانه (اختیاری)
      tax: 0,      // مالیات حدودی
    },
    taxOn: 'profit',         // 'sales' | 'profit'
    bpApprox: 0,             // بیس‌پوینت بهای خرید تقریبی (۰ = خودکار از سفارش‌های کامل ≥۱۰)
    eShip: 135000,           // ارسال + بسته‌بندی تقریبی هر سفارش (تومان)
    commission: {
      defaultBp: 500,        // ۵٪
      floor: 0,
      cap: 0,                // ۰ = بدون سقف
      bySeller: {},          // { 'فرشته': 600, 'بنفشه': 500 }
    },
    commissionOn: 'sales',   // 'sales' | 'profit'
    minMarginBp: 1800,       // حداقل حاشیه سود مجاز ۱۸٪ برای هشدار
    returnRateWarnBp: 1000,  // آستانه هشدار نرخ مرجوعی ۱۰٪
    idleLockMinutes: 15,     // قفل خودکار بی‌کاری بخش حسابداری (۰ = خاموش)
    defaultAccounts: {
      cash: '',
      snap: '',
      digi: '',
      torob: '',
      supplier: '',
      expense: '',
    },
    categoryBudgets: {
      ads: 8000000,
      pay: 18000000,
      rent: 12000000,
      pack: 4000000,
    },
  };
}

function createSeedAccountingData() {
  const today = toJalaliISO();
  const curYm = today.slice(0, 7);
  const prevYm = Dates.shiftYM(curYm, -1);

  const seedRaw = {
    schemaVersion: ACC_SCHEMA_VERSION,
    settings: createDefaultSettings(),
    orderFin: {
      ord_1000: {
        orderId: 'ord_1000',
        buy: 1600000,
        ship: 75000,
        pack: 40000,
        other: 0,
        supplierId: 'sup_central',
        buyDate: `${prevYm}/10`,
        supplierPaid: true,
        settleStatus: 'settled',
        settledAmount: 2950000,
        settledAt: `${prevYm}/12`,
        realFee: 29500,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 86400000 * 50,
        updatedBy: 'سیستم',
      },
      ord_1001: {
        orderId: 'ord_1001',
        buy: 2650000,
        ship: 85000,
        pack: 45000,
        other: 0,
        supplierId: 'sup_central',
        buyDate: today,
        supplierPaid: true,
        settleStatus: 'settled',
        settledAmount: 4850000,
        settledAt: today,
        realFee: 48500,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 86400000,
        updatedBy: 'سیستم',
      },
      ord_1002: {
        orderId: 'ord_1002',
        buy: 2100000,
        ship: 90000,
        pack: 50000,
        other: 0,
        supplierId: 'sup_tabriz',
        buyDate: today,
        supplierPaid: false,
        settleStatus: 'pending',
        settledAmount: 0,
        settledAt: '',
        realFee: 0,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 3600000 * 6,
        updatedBy: 'سیستم',
      },
      ord_1003: {
        orderId: 'ord_1003',
        buy: 0, // عمداً ناقص برای نمایش هشدار تکمیل قیمت خرید
        ship: 0,
        pack: 0,
        other: 0,
        supplierId: 'sup_mashhad',
        buyDate: today,
        supplierPaid: false,
        settleStatus: 'pending',
        settledAmount: 0,
        settledAt: '',
        realFee: 0,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 3600000 * 2,
        updatedBy: 'سیستم',
      },
    },
    expenses: [
      {
        id: newUuid(),
        type: 'pack',
        amount: 1200000,
        date: `${curYm}/02`,
        note: 'خرید جعبه کادویی چرم و ساک دستی ماهانه',
        payMethod: 'cash',
        accountId: 'acc_seed_bank',
        receiptImg: '',
        recur: { every: 'monthly', until: '', skip: [] },
        deletedAt: null,
        version: 1,
        updatedAt: Date.now() - 86400000 * 5,
        updatedBy: 'سیستم',
      },
      {
        id: newUuid(),
        type: 'ads',
        amount: 2400000,
        date: `${curYm}/05`,
        note: 'کمپین تبلیغات اینستاگرام فصل پاییز',
        payMethod: 'cash',
        accountId: 'acc_seed_bank',
        receiptImg: '',
        recur: { every: 'none', until: '', skip: [] },
        deletedAt: null,
        version: 1,
        updatedAt: Date.now() - 86400000 * 3,
        updatedBy: 'سیستم',
      },
    ],
    suppliers: [
      { id: 'sup_central', name: 'کارگاه مرکزی', phone: '09121110001', openingBalance: 0, deletedAt: null, version: 1 },
      { id: 'sup_tabriz', name: 'تأمین تبریز', phone: '09141110002', openingBalance: 3500000, deletedAt: null, version: 1 },
      { id: 'sup_mashhad', name: 'تأمین مشهد', phone: '09151110003', openingBalance: 1800000, deletedAt: null, version: 1 },
    ],
    accounts: [
      { id: 'acc_seed_cash', name: 'صندوق نقدی فروشگاه', kind: 'cash', bankName: '', last4: '', ownerName: 'فروشگاه', openingBalance: 4500000, openingDate: `${prevYm}/01`, currency: 'toman', active: true, sortOrder: 10, note: '', reconciledBalance: null, reconciledAt: '' },
      { id: 'acc_seed_bank', name: 'کارت اصلی فروش (ملت)', kind: 'bank', bankName: 'ملت', last4: '4821', ownerName: 'فروشگاه', openingBalance: 24000000, openingDate: `${prevYm}/01`, currency: 'toman', active: true, sortOrder: 20, note: '', reconciledBalance: null, reconciledAt: '' },
      { id: 'acc_seed_wallet', name: 'کیف پول اسنپ‌پی', kind: 'platform_wallet', bankName: '', last4: '', ownerName: 'فروشگاه', openingBalance: 0, openingDate: `${prevYm}/01`, currency: 'toman', active: true, sortOrder: 30, note: '', reconciledBalance: null, reconciledAt: '' },
    ],
    payments: [], // { id, kind:'supplier|owner_draw|owner_invest|transfer|petty', from, to, supplierId, amount, date, method, note, allocations:[{orderId,amount}], deletedAt, version }
    cheques: [
      {
        id: newUuid(),
        dir: 'out',
        no: '458912',
        bank: 'ملت',
        amount: 4200000,
        due: `${curYm}/28`,
        status: 'pending', // pending | cleared | bounced
        partyName: 'تأمین تبریز',
        note: 'چک تسویه سفارش‌های چرم فلوتر',
        deletedAt: null,
        version: 1,
      },
    ],
    journal: [], // سندهای دستی (سندهای خودکار در لحظه تولید می‌شوند)
    inventory: [
      { id: 'inv_1', sku: 'DRB-BRN-42', name: 'کفش دربی چرم گاوی', color: 'قهوه‌ای شکلاتی', size: '42', qty: 6, avgCost: 2650000, minQty: 3, lastMovedDate: today, version: 1 },
      { id: 'inv_2', sku: 'BAG-HNY-OS', name: 'کیف دوشی چرم فلوتر', color: 'عسلی', size: 'تک‌سایز', qty: 2, avgCost: 2100000, minQty: 3, lastMovedDate: today, version: 1 },
      { id: 'inv_3', sku: 'BOT-BLK-43', name: 'نیم‌بوت هورس واکسی', color: 'مشکی', size: '43', qty: 4, avgCost: 3500000, minQty: 2, lastMovedDate: `${prevYm}/05`, version: 1 },
    ],
    periods: {}, // { '1405/08': { key:'1405/08', closedAt, closedBy, reopenReason } }
    audit: [
      {
        id: newUuid(),
        at: Date.now(),
        by: 'سیستم',
        action: 'init',
        entity: 'accounting',
        entityId: 'v6',
        before: null,
        after: { version: ACC_SCHEMA_VERSION },
      },
    ],
  };
  return migrateAccData(seedRaw, { defaultSettings: createDefaultSettings() });
}

function createEmptyAccountingData() {
  const openingDate = `${toJalaliISO().slice(0, 7)}/01`;
  const account = (id, name, kind, sortOrder) => ({
    id, name, kind, bankName: '', last4: '', ownerName: 'فروشگاه', openingBalance: 0, openingDate,
    currency: 'toman', active: true, sortOrder, note: '', reconciledBalance: null, reconciledAt: '',
  });
  return migrateAccData(
    {
      schemaVersion: ACC_SCHEMA_VERSION,
      settings: createDefaultSettings(),
      orderFin: {}, expenses: [], suppliers: [],
      accounts: [
        account('acc_seed_cash', 'صندوق نقدی', 'cash', 10),
        account('acc_seed_bank', 'حساب بانکی اصلی', 'bank', 20),
        account('acc_seed_wallet', 'کیف پول پلتفرم', 'platform_wallet', 30),
      ],
      payments: [], cheques: [], journal: [], inventory: [], periods: {},
      audit: [{ id: newUuid(), at: Date.now(), by: 'سیستم', action: 'init', entity: 'accounting', entityId: 'v6', before: null, after: { version: ACC_SCHEMA_VERSION } }],
    },
    { defaultSettings: createDefaultSettings() }
  );
}

function createBaseAccountingData() {
  return APP_CONFIG.features.enableSampleDataOnEmpty ? createSeedAccountingData() : createEmptyAccountingData();
}

/* ============================================================================
 * ۶. ماژول محاسبات خالص حسابداری (Calc)
 * ============================================================================ */

const EMPTY_ACC_OM = Object.freeze({});
const EMPTY_ACC_FIN = Object.freeze({});

const _commCache = new Map();

export const Calc = Object.freeze({
  /** محاسبه خودکار نسبت بهای خرید تقریبی (بیس‌پوینت) از سفارش‌های کامل (حداقل ۱۰ سفارش) */
  computeAutoApproxBuyBp(orders, orderFinMap, omMap) {
    let salesSum = 0;
    let buySum = 0;
    let count = 0;
    for (let i = 0; i < orders.length; i += 1) {
      const o = orders[i];
      if (o.archived) continue;
      const om = omMap?.[o.id] || EMPTY_ACC_OM;
      if (om.cancelled || o.status === 'cancelled' || om.depositOnly) continue;
      const fin = orderFinMap?.[o.id];
      const buy = Money.roundMoney(fin?.buy ?? o.accounting?.buyCost ?? 0);
      const gross = orderAmountToman(o);
      if (buy > 0 && gross > 0) {
        salesSum += gross;
        buySum += buy;
        count += 1;
      }
    }
    if (count < 10 || salesSum <= 0) return 5500; // پیش‌فرض ۵۵٪ وقتی کمتر از ۱۰ سفارش کامل داریم
    return Math.min(9500, Math.max(1000, Math.round((buySum / salesSum) * 10000)));
  },

  /**
   * فرمول دقیق سود یک سفارش (مطابق بخش ۴-۳ و گام ۲ کارمزدهای بازه‌ای)
   * تمام خروجی‌ها عدد صحیح تومان هستند تا مجموع ردیف‌ها دقیقاً برابر سود کل باشد.
   */
  calculateOrderFinancial(order, settings, orderFin, om = EMPTY_ACC_OM, autoApproxBp = 5500, extraCtx = null) {
    const gross = Money.roundMoney(orderAmountToman(order));
    const cancelled = Boolean(om.cancelled || order.status === 'cancelled' || order.status === 'canceled');
    const depositOnly = Boolean(om.depositOnly);
    const payKey = normalizeChannelKey(orderFin?.payChannel || om.payment || order.paymentMethod);

    // مرجوعی یا تعویض دقیقاً طبق بخش ۴-۳ (و پشتیبانی از مرجوعی‌های جزئی ثبت‌شده روی order.returns)
    let returnAmount = 0;
    if (!cancelled) {
      const orderReturnsSum = Array.isArray(order.returns)
        ? order.returns.reduce((acc, ret) => acc + Money.roundMoney(ret?.refundAmount || 0), 0)
        : 0;
      if (om.type === 'return') {
        const omRet = Money.roundMoney(Number(om.returnAmount) > 0 ? om.returnAmount : gross);
        returnAmount = orderReturnsSum > 0 ? Math.min(gross, Math.max(omRet, orderReturnsSum)) : omRet;
      } else if (om.type === 'exchange') {
        const oldVal = Money.roundMoney(Number(om.returnAmount) > 0 ? om.returnAmount : gross);
        const newVal = Money.roundMoney(Number(om.newPrice) || 0);
        returnAmount = oldVal - newVal;
      } else if (orderReturnsSum > 0) {
        returnAmount = Math.min(gross, orderReturnsSum);
      }
    }

    // گام ۲ و ۳: یافتن ردیف واقعی platformSales (در صورت تطبیق) قبل از محاسبه وضعیت پرداخت
    let matchedSale = null;
    if (extraCtx?.platformSalesByOrderId instanceof Map) {
      matchedSale = extraCtx.platformSalesByOrderId.get(order.id) || null;
    } else if (Array.isArray(extraCtx?.platformSales)) {
      matchedSale = extraCtx.platformSales.find((ps) => ps && !ps.deletedAt && ps.matchedOrderId === order.id && ps.matchStatus !== 'ignored') || null;
    }

    const payStatus = calculateOrderPaymentStatus(order, om, orderFin, {
      platformConfigs: extraCtx?.platformConfigs || null,
      settings,
      platformSale: matchedSale,
    });
    const depositToman = payStatus.deposit;

    if (cancelled) {
      return {
        orderId: order.id,
        order,
        payKey,
        cancelled: true,
        depositOnly: false,
        missingBuy: false,
        isEstimated: false,
        isEstimatedFee: false,
        feeWarning: '',
        feeBp: 0,
        scheduleFee: 0,
        realFeeUsed: false,
        feeVariance: 0,
        gross: 0,
        cancelledGross: gross,
        returnAmount: 0,
        netSales: 0,
        depositToman: 0,
        paidAmount: 0,
        remainingDeposit: 0,
        paymentStatus: payStatus,
        commission: 0,
        baseCommission: 0,
        platformDiscount: 0,
        priorPeriodDiscount: 0,
        buy: 0,
        ship: 0,
        pack: 0,
        other: 0,
        prevCost: 0,
        totalCosts: 0,
        vat: 0,
        tax: 0,
        profit: 0,
        marginBp: 0,
        fin: orderFin || null,
        om,
      };
    }

    if (depositOnly) {
      return {
        orderId: order.id,
        order,
        payKey,
        cancelled: false,
        depositOnly: true,
        missingBuy: false,
        isEstimated: false,
        isEstimatedFee: false,
        feeWarning: '',
        feeBp: 0,
        scheduleFee: 0,
        realFeeUsed: false,
        feeVariance: 0,
        gross,
        cancelledGross: 0,
        returnAmount: 0,
        netSales: 0,
        depositToman,
        paidAmount: payStatus.paid,
        remainingDeposit: payStatus.remaining,
        paymentStatus: payStatus,
        commission: 0,
        baseCommission: 0,
        platformDiscount: 0,
        priorPeriodDiscount: 0,
        buy: 0,
        ship: 0,
        pack: 0,
        other: 0,
        prevCost: 0,
        totalCosts: 0,
        vat: 0,
        tax: 0,
        profit: 0,
        marginBp: 0,
        fin: orderFin || null,
        om,
      };
    }

    const sharedDiscountAmount = Math.max(
      0,
      Math.min(gross, Money.roundMoney(order.discountAmount ?? orderFin?.discountAmount ?? 0))
    );
    const sharedDiscountShareBp = sharedDiscountAmount > 0
      ? Math.max(0, Math.min(10000, Math.trunc(Number(order.platformDiscountShareBp ?? orderFin?.platformDiscountShareBp ?? 0) || 0)))
      : 0;
    let sharedDiscountInfo = null;
    let sharedDiscountReturnInfo = null;
    let customerRefundAmount = returnAmount;
    let grossReturnedAmount = returnAmount;
    let netSales = gross - returnAmount;
    if (sharedDiscountAmount > 0 && gross > 0) {
      const feePreview = Fees.resolveFeeBp(payKey, order.date, extraCtx?.platformConfigs || null, settings);
      sharedDiscountInfo = computeSharedDiscountBreakdown({
        grossPrice: gross,
        discountAmount: sharedDiscountAmount,
        platformShareBp: sharedDiscountShareBp,
        commissionRateBp: feePreview.feeBp,
      });
      if (returnAmount > 0) {
        const retItems = Array.isArray(order.returns) ? order.returns : [];
        const hasExplicitGrossItem = retItems.some(
          (rt) => rt && (rt.basis === 'gross' || Number(rt.grossReturned) > 0)
        );
        const explicitGrossSum = hasExplicitGrossItem
          ? retItems.reduce((acc, rt) => acc + Money.roundMoney(rt?.grossReturned || rt?.refundAmount || 0), 0)
          : 0;
        const isGrossBasis = om.returnAmountBasis === 'gross' || orderFin?.returnAmountBasis === 'gross' || hasExplicitGrossItem;
        const basisAmount = hasExplicitGrossItem && explicitGrossSum > 0 ? explicitGrossSum : returnAmount;
        let retRatioBp = 0;
        if (isGrossBasis) {
          retRatioBp = Math.min(10000, Math.round((Math.min(gross, basisAmount) / gross) * 10000));
        } else if (sharedDiscountInfo.customerPays > 0) {
          retRatioBp = returnAmount >= sharedDiscountInfo.customerPays
            ? 10000
            : Math.min(10000, Math.round((returnAmount / sharedDiscountInfo.customerPays) * 10000));
        } else {
          retRatioBp = 10000;
        }
        sharedDiscountReturnInfo = computeSharedDiscountReturnBreakdown(sharedDiscountInfo, retRatioBp);
        customerRefundAmount = isGrossBasis
          ? sharedDiscountReturnInfo.customerRefund
          : Math.min(sharedDiscountInfo.customerPays, returnAmount);
        grossReturnedAmount = sharedDiscountReturnInfo.grossReturned;
        netSales = Math.max(0, sharedDiscountInfo.settlementBase - sharedDiscountReturnInfo.settlementBaseReversed);
      } else {
        customerRefundAmount = 0;
        grossReturnedAmount = 0;
        netSales = sharedDiscountInfo.settlementBase;
      }
    }
    // گام ۲: خواندن کارمزد از جدول بازه‌ای بر اساس تاریخ فروش سفارش (نه تاریخ امروز/تسویه)
    const feeResolved = Fees.resolveFeeBp(payKey, order.date, extraCtx?.platformConfigs || null, settings);
    const payBp = feeResolved.feeBp;
    const scheduleFee = Money.applyBp(netSales, payBp);

    // گام ۲ و ۳: کارمزد واقعی ردیف platformSales (در صورت تطبیق) بر کارمزد بازه‌ای مقدم است
    const hasRealPlatformFee = Boolean(matchedSale && Number.isFinite(Number(matchedSale.feeAmount)) && Number(matchedSale.feeAmount) >= 0);
    const baseCommission = hasRealPlatformFee ? Money.roundMoney(matchedSale.feeAmount) : scheduleFee;
    const platformDiscount = Math.max(0, Money.roundMoney(orderFin?.platformDiscount || 0));
    const priorPeriodDiscount = Math.max(0, Money.roundMoney(orderFin?.priorPeriodDiscount || 0));
    const commission = baseCommission - platformDiscount;
    const feeVariance = hasRealPlatformFee ? baseCommission - scheduleFee : 0;
    const isEstimatedFee = hasRealPlatformFee ? false : Boolean(feeResolved.isEstimatedFee);
    const feeWarning = hasRealPlatformFee ? '' : (feeResolved.warning || '');

    const hasFinRecord = Boolean(orderFin && orderFin.buy !== undefined && orderFin.buy !== null);
    const rawBuy = hasFinRecord ? Money.roundMoney(orderFin.buy) : Money.roundMoney(order.accounting?.buyCost ?? 0);
    const isGiftZero = Boolean(orderFin?.isGiftZero);
    const missingBuy = rawBuy <= 0 && !isGiftZero;

    let buy = rawBuy;
    let ship = Money.roundMoney(orderFin?.ship ?? order.accounting?.shipCost ?? 0);
    let pack = Money.roundMoney(orderFin?.pack ?? order.accounting?.packCost ?? 0);
    const other = Money.roundMoney(orderFin?.other ?? order.accounting?.otherCost ?? 0);
    const prevCost = Money.roundMoney(om.orderCost || 0);
    let isEstimated = false;

    if (missingBuy) {
      const approxBp = Number(settings?.bpApprox) > 0 ? Number(settings.bpApprox) : autoApproxBp;
      buy = Money.applyBp(Math.max(0, netSales), approxBp);
      if (ship === 0 && pack === 0) {
        ship = Money.roundMoney(settings?.eShip || 0);
      }
      isEstimated = true;
    }

    const totalCosts = buy + ship + pack + other + prevCost;
    const vat = Money.applyBp(Math.max(0, netSales), Number(settings?.pct?.vat || 0));
    const taxBp = Number(settings?.pct?.tax || 0);
    const taxBase =
      settings?.taxOn === 'sales'
        ? Math.max(0, netSales)
        : Math.max(0, netSales - commission - totalCosts);
    const tax = Money.applyBp(taxBase, taxBp);
    const profit = netSales - commission - tax - vat - totalCosts;
    const marginBp = netSales > 0 ? Math.round((profit / netSales) * 10000) : 0;

    return {
      orderId: order.id,
      order,
      payKey,
      cancelled: false,
      depositOnly: false,
      missingBuy,
      isEstimated,
      isEstimatedFee,
      feeWarning,
      feeBp: payBp,
      scheduleFee,
      realFeeUsed: hasRealPlatformFee,
      feeVariance,
      gross,
      cancelledGross: 0,
      returnAmount,
      customerRefundAmount,
      grossReturnedAmount,
      sharedDiscountBreakdown: sharedDiscountInfo,
      sharedDiscountReturnBreakdown: sharedDiscountReturnInfo,
      netSales,
      depositToman,
      paidAmount: payStatus.paid,
      remainingDeposit: payStatus.remaining,
      paymentStatus: payStatus,
      commission,
      baseCommission,
      platformDiscount,
      priorPeriodDiscount,
      buy,
      ship,
      pack,
      other,
      prevCost,
      totalCosts,
      vat,
      tax,
      profit,
      marginBp,
      fin: orderFin || null,
      om,
    };
  },

  /** پیش‌نمایش اثر تغییر جدول بازه‌ای کارمزد یک پلتفرم/کانال روی سود و مطالبات قبل از ذخیره (گام ۲) */
  previewFeeScheduleImpact(orders, accData, omMap, platformKey, candidateSchedule) {
    const key = normalizeChannelKey(platformKey);
    const activeOrders = (orders || []).filter((o) => o && !o.archived);
    const autoBp = Calc.computeAutoApproxBuyBp(activeOrders, accData?.orderFin, omMap);
    const psMap = new Map();
    for (const ps of accData?.platformSales || []) {
      if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') {
        psMap.set(ps.matchedOrderId, ps);
      }
    }
    const oldCfgs = accData?.platformConfigs || [];
    const candidateCfgs = oldCfgs.map((c) =>
      c && !c.deletedAt && normalizeChannelKey(c.key) === key
        ? { ...c, feeSchedule: candidateSchedule, feeBp: getLatestScheduleFeeBp(candidateSchedule, c.feeBp) }
        : c
    );
    if (!candidateCfgs.some((c) => c && !c.deletedAt && normalizeChannelKey(c.key) === key)) {
      candidateCfgs.push({
        id: `preview_${key}`,
        key,
        label: key,
        feeSchedule: candidateSchedule,
        feeBp: getLatestScheduleFeeBp(candidateSchedule, 0),
        deletedAt: null,
      });
    }

    let affectedOrdersCount = 0;
    let changedOrdersCount = 0;
    let oldCommission = 0;
    let newCommission = 0;
    let oldProfit = 0;
    let newProfit = 0;
    let oldReceivable = 0;
    let newReceivable = 0;
    const isInstallment = getInstallmentPlatformKeys(accData).includes(key);

    for (const o of activeOrders) {
      const om = omMap?.[o.id] || EMPTY_ACC_OM;
      const fin = accData?.orderFin?.[o.id] || EMPTY_ACC_FIN;
      const oKey = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
      if (oKey !== key) continue;
      const before = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp, {
        platformConfigs: oldCfgs,
        platformSalesByOrderId: psMap,
      });
      if (before.cancelled || before.depositOnly) continue;
      const after = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp, {
        platformConfigs: candidateCfgs,
        platformSalesByOrderId: psMap,
      });
      affectedOrdersCount += 1;
      if (before.commission !== after.commission) changedOrdersCount += 1;
      oldCommission += before.commission;
      newCommission += after.commission;
      oldProfit += before.profit;
      newProfit += after.profit;
      if (isInstallment) {
        oldReceivable += Math.max(0, before.netSales - before.commission);
        newReceivable += Math.max(0, after.netSales - after.commission);
      }
    }

    return {
      platformKey: key,
      affectedOrdersCount,
      changedOrdersCount,
      oldCommission,
      newCommission,
      commissionDelta: newCommission - oldCommission,
      oldProfit,
      newProfit,
      profitDelta: newProfit - oldProfit,
      oldReceivable,
      newReceivable,
      receivableDelta: newReceivable - oldReceivable,
    };
  },

  /**
   * گسترش هزینه‌های متفرقه در بازه [startIso, endIso] با محاسبه عددی واقعی ماه‌ها
   * و پشتیبانی از تکرار (monthly / quarterly / yearly)، تاریخ پایان، استثنای ماهانه (skip[])
   * و محاسبه به نسبت روز هنگام فیلتر بازه کوتاه‌تر از یک ماه.
   */
  expandExpensesForRange(expenses, startIso, endIso) {
    const months = Dates.listMonthsBetween(startIso, endIso);
    if (!months.length) return { items: [], total: 0, byCategory: {} };

    const list = expenses || [];
    const items = [];
    const byCategory = {};
    let total = 0;
    const singleMonth = months.length === 1 ? months[0] : null;
    const singleMonthInt = singleMonth ? Dates.ymToInt(singleMonth) : null;
    const singleMonthOverlap = singleMonth ? Dates.overlapDaysInMonth(singleMonth, startIso, endIso) : null;
    const startEpoch = Dates.toEpochDay(startIso);
    const endEpoch = Dates.toEpochDay(endIso);

    for (let i = 0; i < list.length; i += 1) {
      const exp = list[i];
      if (!exp || exp.deletedAt) continue;
      const parsed = Dates.parseJalali(exp.date);
      if (!parsed) continue;
      const recurEvery = exp.recur?.every || (exp.recurring ? 'monthly' : 'none');

      if (recurEvery === 'none') {
        const dEpoch = Dates.toEpochDay(parsed.iso);
        if (dEpoch !== null && (startEpoch === null || dEpoch >= startEpoch) && (endEpoch === null || dEpoch <= endEpoch)) {
          const amt = Money.roundMoney(exp.amount);
          items.push({ ...exp, effectiveDate: parsed.iso, effectiveYm: parsed.ym, effectiveAmount: amt, prorated: false });
          total += amt;
          byCategory[exp.type] = (byCategory[exp.type] || 0) + amt;
        }
        continue;
      }

      const step = recurEvery === 'yearly' ? 12 : recurEvery === 'quarterly' ? 3 : 1;
      const startYmInt = Dates.ymToInt(parsed.ym);
      const untilParsed = exp.recur?.until ? Dates.parseJalali(exp.recur.until) : null;
      const untilYmInt = untilParsed ? Dates.ymToInt(untilParsed.ym) : null;
      const skipArr = Array.isArray(exp.recur?.skip) && exp.recur.skip.length > 0 ? exp.recur.skip : null;
      const skipSet = skipArr ? new Set(skipArr) : null;

      if (singleMonth) {
        if (singleMonthInt === null || singleMonthInt < startYmInt) continue;
        if (untilYmInt !== null && singleMonthInt > untilYmInt) continue;
        if ((singleMonthInt - startYmInt) % step !== 0) continue;
        if (skipSet && skipSet.has(singleMonth)) continue;
        const { overlap, totalDays } = singleMonthOverlap;
        if (overlap <= 0) continue;
        const baseAmt = Money.roundMoney(exp.amount);
        const prorated = overlap < totalDays;
        const effAmt = prorated ? Money.roundMoney((baseAmt * overlap) / totalDays) : baseAmt;
        items.push({
          ...exp,
          effectiveDate: `${singleMonth}/${String(Math.min(parsed.d, totalDays)).padStart(2, '0')}`,
          effectiveYm: singleMonth,
          effectiveAmount: effAmt,
          prorated,
          overlapDays: overlap,
          monthDays: totalDays,
        });
        total += effAmt;
        byCategory[exp.type] = (byCategory[exp.type] || 0) + effAmt;
        continue;
      }

      for (let mi = 0; mi < months.length; mi += 1) {
        const ym = months[mi];
        const curInt = Dates.ymToInt(ym);
        if (curInt === null || curInt < startYmInt) continue;
        if (untilYmInt !== null && curInt > untilYmInt) continue;
        if ((curInt - startYmInt) % step !== 0) continue;
        if (skipSet && skipSet.has(ym)) continue;

        const { overlap, totalDays } = Dates.overlapDaysInMonth(ym, startIso, endIso);
        if (overlap <= 0) continue;

        const baseAmt = Money.roundMoney(exp.amount);
        const prorated = overlap < totalDays;
        const effAmt = prorated ? Money.roundMoney((baseAmt * overlap) / totalDays) : baseAmt;
        items.push({
          ...exp,
          effectiveDate: `${ym}/${String(Math.min(parsed.d, Dates.daysInMonth(Number(ym.slice(0, 4)), Number(ym.slice(5, 7))))).padStart(2, '0')}`,
          effectiveYm: ym,
          effectiveAmount: effAmt,
          prorated,
          overlapDays: overlap,
          monthDays: totalDays,
        });
        total += effAmt;
        byCategory[exp.type] = (byCategory[exp.type] || 0) + effAmt;
      }
    }

    return { items, total, byCategory };
  },

  /** محاسبه هزینه‌های دستی ثبت‌شده برای مشتریان (CX.costs) در بازه */
  sumCustomerCostsInRange(cxMap, startIso, endIso) {
    let total = 0;
    const byCustomer = {};
    for (const [phone, cx] of Object.entries(cxMap || {})) {
      if (!Array.isArray(cx?.expenses)) continue;
      for (const item of cx.expenses) {
        if (!item?.date || Dates.isDateInRange(item.date, startIso, endIso)) {
          const amt = Money.roundMoney(item.amount);
          total += amt;
          byCustomer[phone] = (byCustomer[phone] || 0) + amt;
        }
      }
    }
    return { total, byCustomer };
  },

  /**
   * خلاصه کامل مالی دوره (تضمین مطلق: جمع سود تک‌تک سفارش‌ها == ordersProfit)
   */
  calculatePeriodSummary({ orders, accData, omMap, cxMap, filters = {}, _precomputed = null }) {
    const today = toJalaliISO();
    const month = filters.month || today.slice(0, 7);
    const startIso = filters.startDate && Dates.isValidJalaliDate(filters.startDate)
      ? Dates.parseJalali(filters.startDate).iso
      : Dates.monthStart(month);
    const endIso = filters.endDate && Dates.isValidJalaliDate(filters.endDate)
      ? Dates.parseJalali(filters.endDate).iso
      : Dates.monthEnd(month);

    const activeOrders = _precomputed?.activeOrders ?? (orders || []).filter((o) => !o.archived);
    const autoApproxBp = _precomputed?.autoApproxBp ?? Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);

    const startEpoch = startIso ? Dates.toEpochDay(startIso) : null;
    const endEpoch = endIso ? Dates.toEpochDay(endIso) : null;
    const sellerFilterNorm = filters.seller ? normalizePersian(filters.seller) : '';
    const candidateOrders = _precomputed?.candidateOrders ?? activeOrders;
    const skipDateCheck = Boolean(_precomputed?.skipDateCheck);

    const rows = [];
    let orderCount = 0;
    let grossSales = 0;
    let totalReturns = 0;
    let netSales = 0;
    let totalCommission = 0;
    let totalBuy = 0;
    let totalShipPack = 0;
    let totalOtherOrderCosts = 0;
    let totalTax = 0;
    let totalVat = 0;
    let ordersProfit = 0;
    let confirmedProfit = 0;
    let estimatedProfit = 0;
    let estimatedCount = 0;
    let missingBuyCount = 0;
    let cancelledCount = 0;
    let cancelledGross = 0;
    let openDepositsCount = 0;
    let openDepositsTotal = 0;
    let returnCount = 0;
    let exchangeCount = 0;

    const finByOrderId = _precomputed?.finByOrderId || null;
    const calcExtraCtx = !finByOrderId
      ? {
          platformConfigs: accData?.platformConfigs || null,
          platformSalesByOrderId: (() => {
            const m = new Map();
            for (const ps of accData?.platformSales || []) {
              if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') m.set(ps.matchedOrderId, ps);
            }
            return m;
          })(),
        }
      : null;
    for (let i = 0; i < candidateOrders.length; i += 1) {
      const o = candidateOrders[i];
      if (!skipDateCheck) {
        const d = Dates.toEpochDay(o.date);
        if (d === null || (startEpoch !== null && d < startEpoch) || (endEpoch !== null && d > endEpoch)) continue;
      }
      if (sellerFilterNorm && !normalizePersian(o.seller || '').includes(sellerFilterNorm)) continue;
      if (filters.category && detectProductCategory(o.product) !== filters.category) continue;
      const fin = accData.orderFin?.[o.id];
      if (filters.supplier) {
        const filterResolved = resolveSupplier(filters.supplier, accData.supplierDirectory || [], accData.suppliers || []);
        const targetKeys = new Set([normalizeSupplierKey(filters.supplier)]);
        const targetIds = new Set([String(filters.supplier)]);
        if (filterResolved && !filterResolved.isSelf && !filterResolved.isWarehouse) {
          targetIds.add(String(filterResolved.id));
          targetKeys.add(normalizeSupplierKey(filterResolved.name));
          for (const al of filterResolved.aliases || []) targetKeys.add(normalizeSupplierKey(al));
        }
        const matchSupRef = (sId, sName) => {
          if (sId && targetIds.has(String(sId))) return true;
          const k = normalizeSupplierKey(sName);
          if (k && targetKeys.has(k)) return true;
          const r = resolveSupplier({ supplierId: sId || '', supplier: sName || '' }, accData.supplierDirectory || [], accData.suppliers || []);
          return Boolean(r && !r.isSelf && !r.isWarehouse && targetIds.has(String(r.id)));
        };
        const ordLines = deriveOrderLines(o, fin);
        const lineMatch = ordLines.some((ln) => matchSupRef(ln.supplierId, ln.supplier));
        if (!matchSupRef(fin?.supplierId || o.supplierId || '', o.supplier || '') && !lineMatch) continue;
      }
      const r = finByOrderId?.get(o.id) || Calc.calculateOrderFinancial(o, accData.settings, fin, omMap?.[o.id] || {}, autoApproxBp, calcExtraCtx);
      if (filters.payMethod && r.payKey !== filters.payMethod) continue;

      rows.push(r);
      if (r.cancelled) {
        cancelledCount += 1;
        cancelledGross += r.cancelledGross;
        continue;
      }
      if (r.depositOnly) {
        openDepositsCount += 1;
        openDepositsTotal += r.depositToman;
        continue;
      }
      orderCount += 1;
      grossSales += r.gross;
      totalReturns += r.returnAmount;
      netSales += r.netSales;
      totalCommission += r.commission;
      totalBuy += r.buy;
      totalShipPack += r.ship + r.pack;
      totalOtherOrderCosts += r.other + r.prevCost;
      totalTax += r.tax;
      totalVat += r.vat;
      ordersProfit += r.profit;
      if (r.isEstimated) {
        estimatedProfit += r.profit;
        estimatedCount += 1;
      } else {
        confirmedProfit += r.profit;
      }
      if (r.missingBuy) missingBuyCount += 1;
      if (r.om?.type === 'return') returnCount += 1;
      if (r.om?.type === 'exchange') exchangeCount += 1;
    }

    const expExpanded = Calc.expandExpensesForRange(accData.expenses, startIso, endIso);
    const cxCosts = Calc.sumCustomerCostsInRange(cxMap, startIso, endIso);
    const openDiscountsTotal = rows.reduce((s, r) => s + Math.max(0, Money.roundMoney(r.platformDiscount || 0)), 0);
    let priorPeriodDiscountsTotal = 0;
    for (const batch of accData.discountBatches || []) {
      if (!batch || batch.deletedAt || batch.status !== 'applied' || !batch.isPriorPeriodAdjustment) continue;
      if (filters.payMethod && normalizeChannelKey(batch.platform) !== normalizeChannelKey(filters.payMethod)) continue;
      const adjDate = batch.adjustmentDate || batch.effectiveDate || '';
      if (adjDate && Dates.isDateInRange(adjDate, startIso, endIso)) {
        priorPeriodDiscountsTotal += Money.roundMoney(batch.totalAmount || 0);
      }
    }
    const effectiveOrdersProfit = ordersProfit + priorPeriodDiscountsTotal;
    const supNameById = new Map();
    for (const sp of accData.suppliers || []) {
      if (sp?.id) supNameById.set(sp.id, normalizeSupplierName(sp.name || ''));
    }
    let supplierChargesCostTotal = 0;
    let supplierChargesShareTotal = 0;
    for (const ch of accData.supplierCharges || []) {
      if (!ch || ch.deletedAt || ch.status === 'voided') continue;
      if (filters.supplier) {
        const filterResolved = resolveSupplier(filters.supplier, accData.supplierDirectory || [], accData.suppliers || []);
        const targetKeys = new Set([normalizeSupplierKey(filters.supplier)]);
        const targetIds = new Set([String(filters.supplier)]);
        if (filterResolved && !filterResolved.isSelf && !filterResolved.isWarehouse) {
          targetIds.add(String(filterResolved.id));
          targetKeys.add(normalizeSupplierKey(filterResolved.name));
          for (const al of filterResolved.aliases || []) targetKeys.add(normalizeSupplierKey(al));
        }
        const mappedFromFilter = supNameById.get(filters.supplier) || '';
        if (mappedFromFilter) targetKeys.add(normalizeSupplierKey(mappedFromFilter));
        const chSupKey = normalizeSupplierKey(ch.supplierName || supNameById.get(ch.supplierId) || '');
        const chResolved = resolveSupplier({ supplierId: ch.supplierId || '', supplier: ch.supplierName || '' }, accData.supplierDirectory || [], accData.suppliers || []);
        const matched =
          (ch.supplierId && targetIds.has(String(ch.supplierId))) ||
          (chSupKey && targetKeys.has(chSupKey)) ||
          Boolean(chResolved && !chResolved.isSelf && !chResolved.isWarehouse && targetIds.has(String(chResolved.id)));
        if (!matched) continue;
      }
      if (!Dates.isDateInRange(ch.date, startIso, endIso)) continue;
      supplierChargesCostTotal += Math.max(0, Money.roundMoney(ch.totalCost || 0));
      supplierChargesShareTotal += Math.max(0, Money.roundMoney(ch.supplierShare || 0));
    }
    let priorPeriodOrderAdjSales = 0;
    let priorPeriodOrderAdjCommission = 0;
    let priorPeriodOrderAdjBuy = 0;
    let priorPeriodOrderAdjShip = 0;
    let priorPeriodOrderAdjRefund = 0;
    let priorPeriodOrderAdjProfit = 0;
    for (const adj of accData.priorPeriodOrderAdjustments || []) {
      if (!adj || adj.deletedAt || !adj.isPriorPeriodAdjustment) continue;
      if (adj.effectiveDate && Dates.isDateInRange(adj.effectiveDate, startIso, endIso)) {
        priorPeriodOrderAdjSales += Money.roundMoney(adj.deltaSales || 0);
        priorPeriodOrderAdjCommission += Money.roundMoney(adj.deltaCommission || 0);
        priorPeriodOrderAdjBuy += Money.roundMoney(adj.deltaBuy || 0);
        priorPeriodOrderAdjShip += Money.roundMoney(adj.deltaShip || 0);
        priorPeriodOrderAdjRefund += Money.roundMoney(adj.deltaRefund || 0);
        priorPeriodOrderAdjProfit += Money.roundMoney(adj.deltaProfit || 0);
      }
    }
    const supplierChargesNetImpact = supplierChargesShareTotal - supplierChargesCostTotal;
    const finalProfit =
      effectiveOrdersProfit -
      expExpanded.total -
      cxCosts.total +
      supplierChargesNetImpact +
      priorPeriodOrderAdjProfit;
    const adjustedTotalCommission = totalCommission - priorPeriodDiscountsTotal;
    const marginBp = netSales > 0 ? Math.round((finalProfit / netSales) * 10000) : 0;

    // نقطه سربه‌سر (Break-even): هزینه‌های ثابت ÷ نسبت حاشیه ناخالص
    const contributionMargin = netSales - adjustedTotalCommission - totalBuy - totalShipPack - totalOtherOrderCosts;
    const contributionRatio = netSales > 0 ? contributionMargin / netSales : 0;
    const fixedCosts = expExpanded.total + cxCosts.total;
    const breakEvenSales = contributionRatio > 0.01 ? Money.roundMoney(fixedCosts / contributionRatio) : 0;

    // پیش‌بینی ماه جاری بر اساس میانگین روزانه
    const todayIso = toJalaliISO();
    const todayP = Dates.parseJalali(todayIso);
    const rangeStartP = Dates.parseJalali(startIso);
    let forecastSales = netSales;
    let forecastProfit = finalProfit;
    if (todayP && rangeStartP && todayP.ym === rangeStartP.ym && todayP.d > 0) {
      const monthTotalDays = Dates.daysInMonth(todayP.y, todayP.m);
      forecastSales = Money.roundMoney((netSales / todayP.d) * monthTotalDays);
      forecastProfit = Money.roundMoney((effectiveOrdersProfit / todayP.d) * monthTotalDays) - fixedCosts + supplierChargesNetImpact;
    }

    return {
      startIso,
      endIso,
      month,
      autoApproxBp,
      rows,
      orderCount,
      grossSales,
      totalReturns,
      netSales,
      totalCommission: adjustedTotalCommission,
      totalBuy,
      totalShipPack,
      totalOtherOrderCosts,
      totalTax,
      totalVat,
      ordersProfit: effectiveOrdersProfit,
      confirmedProfit,
      estimatedProfit,
      estimatedCount,
      missingBuyCount,
      cancelledCount,
      cancelledGross,
      openDepositsCount,
      openDepositsTotal,
      returnCount,
      exchangeCount,
      expensesTotal: expExpanded.total,
      expensesByCategory: expExpanded.byCategory,
      expenseItems: expExpanded.items,
      customerCostsTotal: cxCosts.total,
      customerCostsByPhone: cxCosts.byCustomer,
      supplierChargesCostTotal,
      supplierChargesShareTotal,
      supplierChargesNetImpact,
      platformDiscountsTotal: openDiscountsTotal + priorPeriodDiscountsTotal,
      priorPeriodDiscountsTotal,
      priorPeriodOrderAdjSales,
      priorPeriodOrderAdjCommission,
      priorPeriodOrderAdjBuy,
      priorPeriodOrderAdjShip,
      priorPeriodOrderAdjRefund,
      priorPeriodOrderAdjProfit,
      finalProfit,
      marginBp,
      breakEvenSales,
      forecastSales,
      forecastProfit,
    };
  },

  /** محاسبه پورسانت فروشنده‌ها (پشتیبانی از نرخ اختصاصی، کف، سقف، فروشندگان ترکیبی و کش نسخه+بازه) */
  calculateSellerCommissions(rows, settings, { cacheKey = '' } = {}) {
    if (cacheKey && _commCache.has(cacheKey)) {
      return _commCache.get(cacheKey);
    }
    const cfg = settings?.commission || { defaultBp: 500, floor: 0, cap: 0, bySeller: {} };
    const onProfit = settings?.commissionOn === 'profit';
    const defaultBp = cfg.defaultBp ?? 500;
    const bySellerCfg = cfg.bySeller || {};
    const bySeller = new Map();
    const list = Array.isArray(rows) ? rows : [];

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.cancelled || r.depositOnly) continue;
      const rawSeller = cleanText(r.order?.seller || 'نامشخص', 80);
      const parts = rawSeller.split(/[+،,]/);
      let validCount = 0;
      for (let p = 0; p < parts.length; p += 1) {
        const t = parts[p].trim();
        if (t) parts[validCount++] = t;
      }
      if (validCount === 0) {
        parts[0] = 'نامشخص';
        validCount = 1;
      }
      const shareBase = onProfit ? Math.max(0, r.profit) : Math.max(0, r.netSales);
      const perSellerBase = Money.roundMoney(shareBase / validCount);
      const perSellerSales = Money.roundMoney(r.netSales / validCount);
      const perSellerProfit = Money.roundMoney(r.profit / validCount);

      for (let p = 0; p < validCount; p += 1) {
        const sName = parts[p];
        let entry = bySeller.get(sName);
        if (!entry) {
          entry = { seller: sName, orders: 0, sales: 0, profit: 0, base: 0, rateBp: bySellerCfg[sName] ?? defaultBp };
          bySeller.set(sName, entry);
        }
        entry.orders += 1;
        entry.sales += perSellerSales;
        entry.profit += perSellerProfit;
        entry.base += perSellerBase;
      }
    }

    const result = Array.from(bySeller.values())
      .map((s) => {
        let comm = Money.applyBp(s.base, s.rateBp);
        if (cfg.floor > 0 && s.orders > 0) comm = Math.max(comm, Money.roundMoney(cfg.floor));
        if (cfg.cap > 0) comm = Math.min(comm, Money.roundMoney(cfg.cap));
        return { ...s, commission: comm };
      })
      .sort((a, b) => b.commission - a.commission);

    if (cacheKey) {
      setBoundedMap(_commCache, cacheKey, result, 32);
    }
    return result;
  },

  /** محاسبه غیرمسدودکننده پورسانت در تکه‌های ۲۰۰ سفارشی (بدون حلقه تودرتوی سنگین) */
  async calculateSellerCommissionsChunked(
    rows,
    settings,
    { chunkSize = 200, cacheKey = '', onProgress = null, yieldFn = null } = {}
  ) {
    if (cacheKey && _commCache.has(cacheKey)) {
      const cached = _commCache.get(cacheKey);
      if (typeof onProgress === 'function') onProgress(rows?.length || 0, rows?.length || 0);
      return cached;
    }
    const list = Array.isArray(rows) ? rows : [];
    const safeChunk = Math.max(50, Math.min(1000, Math.floor(Number(chunkSize) || 200)));
    const cfg = settings?.commission || { defaultBp: 500, floor: 0, cap: 0, bySeller: {} };
    const onProfit = settings?.commissionOn === 'profit';
    const defaultBp = cfg.defaultBp ?? 500;
    const bySellerCfg = cfg.bySeller || {};
    const bySeller = new Map();
    const doYield =
      typeof yieldFn === 'function'
        ? yieldFn
        : () =>
            new Promise((resolve) => {
              if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(() => resolve(), { timeout: 60 });
              } else {
                setTimeout(resolve, 0);
              }
            });

    for (let start = 0; start < list.length; start += safeChunk) {
      const end = Math.min(start + safeChunk, list.length);
      for (let i = start; i < end; i += 1) {
        const r = list[i];
        if (!r || r.cancelled || r.depositOnly) continue;
        const rawSeller = cleanText(r.order?.seller || 'نامشخص', 80);
        const parts = rawSeller.split(/[+،,]/);
        let validCount = 0;
        for (let p = 0; p < parts.length; p += 1) {
          const t = parts[p].trim();
          if (t) parts[validCount++] = t;
        }
        if (validCount === 0) {
          parts[0] = 'نامشخص';
          validCount = 1;
        }
        const shareBase = onProfit ? Math.max(0, r.profit) : Math.max(0, r.netSales);
        const perSellerBase = Money.roundMoney(shareBase / validCount);
        const perSellerSales = Money.roundMoney(r.netSales / validCount);
        const perSellerProfit = Money.roundMoney(r.profit / validCount);

        for (let p = 0; p < validCount; p += 1) {
          const sName = parts[p];
          let entry = bySeller.get(sName);
          if (!entry) {
            entry = { seller: sName, orders: 0, sales: 0, profit: 0, base: 0, rateBp: bySellerCfg[sName] ?? defaultBp };
            bySeller.set(sName, entry);
          }
          entry.orders += 1;
          entry.sales += perSellerSales;
          entry.profit += perSellerProfit;
          entry.base += perSellerBase;
        }
      }
      if (typeof onProgress === 'function') onProgress(end, list.length);
      if (end < list.length) await doYield();
    }

    const result = Array.from(bySeller.values())
      .map((s) => {
        let comm = Money.applyBp(s.base, s.rateBp);
        if (cfg.floor > 0 && s.orders > 0) comm = Math.max(comm, Money.roundMoney(cfg.floor));
        if (cfg.cap > 0) comm = Math.min(comm, Money.roundMoney(cfg.cap));
        return { ...s, commission: comm };
      })
      .sort((a, b) => b.commission - a.commission);

    if (cacheKey) {
      setBoundedMap(_commCache, cacheKey, result, 32);
    }
    return result;
  },

  clearCommissionCache() {
    _commCache.clear();
  },

  /**
   * محاسبه سود خالص ماهانه برای N ماه شمسی (پیش‌فرض ۱۲ ماه)
   * فرمول پایه: Σ(فروش − خرید − مرجوعی و هزینه‌های سفارش) − Σ(هزینه‌های متفرقه و مشتری)
   * با کلید جداگانه deductCommission برای کسر اختیاری پورسانت فروشندگان
   */
  calculateMonthlyNetProfit(
    orders,
    accData,
    omMap = {},
    cxMap = {},
    { anchorYm = toJalaliISO().slice(0, 7), monthsCount = 12, deductCommission = false, _precomputed = null } = {}
  ) {
    const activeOrders = _precomputed?.activeOrders ?? (orders || []).filter((o) => !o.archived);
    const autoApproxBp = _precomputed?.autoApproxBp ?? Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);
    const targetYms = [];
    for (let i = monthsCount - 1; i >= 0; i -= 1) {
      targetYms.push(Dates.shiftYM(anchorYm, -i));
    }

    let ordersByYm = _precomputed?.ordersByYm || null;
    if (!ordersByYm) {
      ordersByYm = new Map();
      for (const ym of targetYms) ordersByYm.set(ym, []);
      for (let i = 0; i < activeOrders.length; i += 1) {
        const o = activeOrders[i];
        const parsed = Dates.parseJalali(o.date);
        if (!parsed) continue;
        const bucket = ordersByYm.get(parsed.ym);
        if (bucket) bucket.push(o);
      }
    }

    const months = [];
    let totalNetProfit = 0;
    const finByOrderId = _precomputed?.finByOrderId || null;
    for (let i = 0; i < targetYms.length; i += 1) {
      const ym = targetYms[i];
      const bucket = ordersByYm.get(ym) || [];
      const s = Calc.calculatePeriodSummary({
        orders: bucket,
        accData,
        omMap,
        cxMap,
        filters: { month: ym },
        _precomputed: { activeOrders, autoApproxBp, candidateOrders: bucket, skipDateCheck: true, finByOrderId },
      });
      const sellerComms = Calc.calculateSellerCommissions(s.rows, accData.settings || {});
      let sellerCommission = 0;
      for (let j = 0; j < sellerComms.length; j += 1) sellerCommission += sellerComms[j].commission;

      let confirmedCount = 0;
      let confirmedProfitSum = 0;
      for (let j = 0; j < s.rows.length; j += 1) {
        const r = s.rows[j];
        if (!r.cancelled && !r.depositOnly && !r.missingBuy) {
          confirmedCount += 1;
          confirmedProfitSum += r.profit;
        }
      }
      const avgProfitConfirmed =
        confirmedCount > 0 ? Money.roundMoney(confirmedProfitSum / confirmedCount) : 0;

      const netProfit = deductCommission ? s.finalProfit - sellerCommission : s.finalProfit;
      totalNetProfit += netProfit;
      months.push({
        ym,
        sales: s.netSales,
        grossSales: s.grossSales,
        buy: s.totalBuy,
        returns: s.totalReturns,
        expenses: s.expensesTotal + s.customerCostsTotal,
        sellerCommission,
        gatewayCommission: s.totalCommission,
        baseProfit: s.finalProfit,
        profit: netProfit,
        netProfit,
        missingBuyCount: s.missingBuyCount,
        confirmedCount,
        avgProfitConfirmed,
        isApprox: s.estimatedCount > 0 || s.missingBuyCount > 0,
      });
    }
    const currentMonth = months[months.length - 1] || null;
    return {
      months,
      currentMonth,
      totalNetProfit,
      deductCommission: Boolean(deductCommission),
      approxLabel: 'سود تقریبی است',
    };
  },

  /**
   * سودآوری در ۵ بُعد: فروشنده (seller)، تأمین‌کننده (supplier)، محصول (product)،
   * روش پرداخت (payMethod) و ماه (month)
   * تضمین ریاضی: جمع ستون سود در هر بُعد دقیقاً برابر جمع سود سفارش‌های فعال است.
   */
  buildProfitBreakdown(rows, dimension = 'seller') {
    const payLabelMap = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
    const map = new Map();
    let totalProfit = 0;
    let totalSales = 0;
    let totalBuy = 0;

    for (const r of rows || []) {
      if (r.cancelled || r.depositOnly) continue;
      let key = 'نامشخص';
      if (dimension === 'seller') key = cleanText(r.order?.seller, 80) || 'نامشخص';
      else if (dimension === 'supplier') key = normalizeSupplierName(r.order?.supplier);
      else if (dimension === 'product') key = cleanText(r.order?.product, 90) || 'نامشخص';
      else if (dimension === 'payMethod') key = payLabelMap[r.payKey] || r.payKey || 'سایر';
      else if (dimension === 'month') key = String(r.order?.date || '').slice(0, 7) || 'نامشخص';

      if (!map.has(key)) {
        map.set(key, {
          key,
          label: key,
          orders: 0,
          sales: 0,
          buy: 0,
          totalCosts: 0,
          returns: 0,
          profit: 0,
          orderIds: [],
        });
      }
      const g = map.get(key);
      g.orders += 1;
      g.sales += r.netSales;
      g.buy += r.buy;
      g.totalCosts += r.totalCosts;
      g.returns += Math.max(0, r.returnAmount);
      g.profit += r.profit;
      g.orderIds.push(r.orderId);

      totalProfit += r.profit;
      totalSales += r.netSales;
      totalBuy += r.buy;
    }

    const items = Array.from(map.values()).map((g) => ({
      ...g,
      marginBp: g.sales > 0 ? Math.round((g.profit / g.sales) * 10000) : 0,
      marginPct: g.sales > 0 ? Math.round((g.profit / g.sales) * 1000) / 10 : 0,
    }));

    return {
      dimension,
      items,
      totals: {
        orders: items.reduce((a, x) => a + x.orders, 0),
        sales: totalSales,
        buy: totalBuy,
        profit: totalProfit,
        marginBp: totalSales > 0 ? Math.round((totalProfit / totalSales) * 10000) : 0,
      },
    };
  },

  /** تفکیک فروش و سفارش‌ها به تفکیک روش پرداخت با لیست سفارش‌ها برای کلیک و مشاهده */
  buildPaymentMethodSplit(rows) {
    const payLabelMap = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
    const map = new Map();
    let totalSales = 0;

    for (const r of rows || []) {
      if (r.cancelled || r.depositOnly) continue;
      const pk = r.payKey || 'other';
      if (!map.has(pk)) {
        map.set(pk, {
          payKey: pk,
          label: payLabelMap[pk] || pk,
          ordersCount: 0,
          sales: 0,
          profit: 0,
          rows: [],
        });
      }
      const g = map.get(pk);
      g.ordersCount += 1;
      g.sales += r.netSales;
      g.profit += r.profit;
      g.rows.push(r);
      totalSales += r.netSales;
    }

    return Array.from(map.values())
      .map((g) => ({
        ...g,
        sharePct: totalSales > 0 ? Math.round((g.sales / totalSales) * 100) : 0,
      }))
      .sort((a, b) => b.sales - a.sales);
  },

  /** گزارش مرجوعی‌ها بر اساس دلیل (پشتیبانی از order.returns و om.type='return') */
  buildReturnReasonsReport(orders, accData, omMap = {}) {
    const map = new Map();
    const addEntry = (reason, refund, restocked, orderId) => {
      const k = cleanText(reason, 80) || 'ثبت‌نشده';
      if (!map.has(k)) {
        map.set(k, { reason: k, count: 0, refundAmount: 0, restockedCount: 0, orderIds: [] });
      }
      const g = map.get(k);
      g.count += 1;
      g.refundAmount += Money.roundMoney(refund);
      if (restocked) g.restockedCount += 1;
      if (orderId && !g.orderIds.includes(orderId)) g.orderIds.push(orderId);
    };

    for (const o of (orders || []).filter((x) => !x.archived)) {
      const om = omMap?.[o.id] || {};
      const fin = accData?.orderFin?.[o.id] || {};
      if (Array.isArray(o.returns) && o.returns.length > 0) {
        for (const ret of o.returns) {
          addEntry(ret.reason || fin.returnReason || 'سایر دلایل', ret.refundAmount || 0, Boolean(ret.restock || ret.restocked), o.id);
        }
      } else if (om.type === 'return' || om.type === 'exchange') {
        const amt = Money.roundMoney(Number(om.returnAmount) > 0 ? om.returnAmount : orderAmountToman(o));
        addEntry(fin.returnReason || om.returnReason || 'ثبت‌نشده', amt, false, o.id);
      }
    }

    return Array.from(map.values()).sort((a, b) => b.count - a.count || b.refundAmount - a.refundAmount);
  },
});

/* ============================================================================
 * ۷. ماژول دفتر روزنامه دوطرفه و ترازنامه آزمایشی (Ledger)
 * ============================================================================ */

export const Ledger = Object.freeze({
  validateEntry(entry) {
    if (!entry || !Dates.isValidJalaliDate(entry.date)) {
      return { ok: false, error: 'تاریخ سند شمسی معتبر نیست.' };
    }
    if (!Array.isArray(entry.lines) || entry.lines.length < 2 || entry.lines.length > 100) {
      return { ok: false, error: 'هر سند باید بین ۲ تا ۱۰۰ ردیف داشته باشد.' };
    }

    // Manual journals must use the controlled chart of accounts. A balanced
    // journal with a typo/unknown account is still an invalid accounting entry.
    const validAccounts = new Set(CHART_OF_ACCOUNTS.map((account) => account.key));
    let debit = 0;
    let credit = 0;
    for (let index = 0; index < entry.lines.length; index += 1) {
      const ln = entry.lines[index];
      if (!ln || typeof ln !== 'object' || Array.isArray(ln)) {
        return { ok: false, error: `ردیف ${index + 1} سند معتبر نیست.` };
      }
      if (typeof ln.account !== 'string' || !validAccounts.has(ln.account)) {
        return { ok: false, error: `کد حساب ردیف ${index + 1} در سرفصل‌های حسابداری تعریف نشده است.` };
      }

      // Do not round or coerce journal values here. Rounding floats silently
      // changes the user's input and can make an invalid source look balanced.
      const d = ln.debit === undefined || ln.debit === null ? 0 : ln.debit;
      const c = ln.credit === undefined || ln.credit === null ? 0 : ln.credit;
      if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0 || d > MAX_SAFE_TOMAN || c > MAX_SAFE_TOMAN) {
        return { ok: false, error: `مبلغ ردیف ${index + 1} باید عدد صحیح تومان و در محدوده مجاز باشد.` };
      }
      if ((d > 0 && c > 0) || (d === 0 && c === 0)) {
        return { ok: false, error: `ردیف ${index + 1} باید فقط یک طرف (بدهکار یا بستانکار) با مبلغ مثبت داشته باشد.` };
      }
      debit += d;
      credit += c;
      if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit)) {
        return { ok: false, error: 'جمع مبالغ سند از محدوده عددی امن بیشتر است.' };
      }
    }
    if (debit <= 0 || debit !== credit) {
      return {
        ok: false,
        error: `سند تراز نیست! جمع بدهکار (${faNumber(debit.toLocaleString('en-US'))}) با بستانکار (${faNumber(credit.toLocaleString('en-US'))}) برابر نیست.`,
      };
    }
    return { ok: true, debit, credit };
  },

  /**
   * محاسبه‌ی خالص تراکنش‌های نقدی (`cashTxns`) متناظر با یک سفارش (گام ۵)
   * - فروش نقدی/کارتی/پوز/هوایی: ورودی به حساب انتخابی (یا حساب پیش‌فرض کانال cash)؛
   *   کارمزد پوز طبق `settings.posFeeMode` به‌صورت خالص ('net') یا خروجی جدا ('separate').
   * - بیعانه‌ی مشتری: ورودی با source.type='deposit' (پیش‌دریافت 202 تا زمان تسویه).
   * - فروش پلتفرمی (اسنپ/دیجی/ترب): هیچ cash_sale تولید نمی‌کند؛ پول فقط با تأیید تسویه (گام ۴) وارد حساب می‌شود.
   * - مرجوعی با بازپرداخت نقدی: خروجی با source.type='refund'.
   * - سفارش کنسل‌شده یا آرشیو: هیچ تراکنش فعالی ندارد (تراکنش‌های قبلی برگشت می‌خورند).
   */
  computeOrderCashTxns(order, accData, omMap = {}, { actor = 'سیستم', now = Date.now(), platformSalesByOrderId = null } = {}) {
    if (!order || !order.id || order.archived) return [];
    const om = omMap?.[order.id] || {};
    const fin = accData?.orderFin?.[order.id] || {};
    if (om.cancelled || order.status === 'cancelled' || order.status === 'canceled') return [];

    const installmentKeys = new Set(getInstallmentPlatformKeys(accData));
    const r = Calc.calculateOrderFinancial(order, accData?.settings || createDefaultSettings(), fin, om, 5500, {
      platformConfigs: accData?.platformConfigs || null,
      platformSalesByOrderId: platformSalesByOrderId || undefined,
      platformSales: platformSalesByOrderId ? null : (accData?.platformSales || null),
    });
    if (r.cancelled) return [];

    const oDate = Dates.parseJalali(order.date)?.iso || toJalaliISO();
    const cashAccId = cleanText(fin.cashAccountId || resolveChannelAccountId(accData, 'cash'), 60);
    if (!cashAccId) return [];

    const codeLabel = `#${faOrderCode(order.code, order.id)}`;
    const desired = [];

    const makeTxn = (type, direction, amount, accountId, note, extra = {}) => ({
      accountId,
      direction,
      amount: Money.roundMoney(amount),
      date: extra.date || oDate,
      source: { type, id: order.id },
      idempotencyKey: buildCashTxnIdempotencyKey({ type, id: order.id }),
      note: cleanText(note, 240),
      receiptImageId: cleanText(extra.receiptImageId || '', 120),
      receiptText: cleanText(extra.receiptText || '', 500),
      status: 'confirmed',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    });

    const isPlatformSale = installmentKeys.has(r.payKey);

    // ۱) بیعانه‌ی صرف (سفارش هنوز تسویه نشده)
    if (r.depositOnly) {
      if (r.depositToman > 0) {
        desired.push(
          makeTxn('deposit', 'in', r.depositToman, cashAccId, `دریافت بیعانه سفارش ${codeLabel} (${order.customerName || 'مشتری'})`, {
            receiptImageId: fin.depositReceiptImageId || '',
            receiptText: fin.depositReceiptText || '',
          })
        );
      }
      return desired;
    }

    // ۲) فروش پلتفرمی (اسنپ/دیجی/ترب): ورود نقد فقط با تأیید تسویه پلتفرم، نه در لحظه فروش
    if (isPlatformSale) {
      return desired;
    }

    // ۳) فروش نقدی / کارت / پوز / فروش هوایی (بدون انبار یا تأمین‌کننده)
    const posFeeMode = accData?.settings?.posFeeMode === 'separate' ? 'separate' : 'net';
    const cashSaleCeiling = r.sharedDiscountBreakdown
      ? Math.max(0, Money.roundMoney(r.sharedDiscountBreakdown.customerPays))
      : r.gross;
    const depositPaid = Math.min(cashSaleCeiling, Math.max(0, Money.roundMoney(r.depositToman || 0)));
    const remainingOpen = Math.max(0, Money.roundMoney(r.remainingDeposit || 0));
    const explicitRefund = Math.max(0, Money.roundMoney(fin.cashRefundAmount || 0));
    const returnRefund = explicitRefund > 0
      ? explicitRefund
      : r.sharedDiscountBreakdown
        ? Math.max(0, Money.roundMoney(r.customerRefundAmount || 0))
        : Math.max(0, Money.roundMoney(r.returnAmount || 0));

    // اگر مشتری بیعانه داده و هنوز مانده دارد، فقط بیعانه وارد حساب شده است
    if (depositPaid > 0 && remainingOpen > 0) {
      desired.push(
        makeTxn('deposit', 'in', depositPaid, cashAccId, `بیعانه سفارش ${codeLabel} (${order.customerName || 'مشتری'})`, {
          receiptImageId: fin.depositReceiptImageId || '',
          receiptText: fin.depositReceiptText || '',
        })
      );
      return desired;
    }

    // اگر بیعانه داده و بقیه‌اش هم تسویه شده، بیعانه + مانده هر دو ثبت می‌شوند
    if (depositPaid > 0) {
      desired.push(
        makeTxn('deposit', 'in', depositPaid, cashAccId, `بیعانه سفارش ${codeLabel} (${order.customerName || 'مشتری'})`, {
          receiptImageId: fin.depositReceiptImageId || '',
          receiptText: fin.depositReceiptText || '',
        })
      );
    }

    const installmentPaid = (Array.isArray(accData?.cashTxns) ? accData.cashTxns : []).reduce((sum, t) => {
      if (!t || t.deletedAt || t.direction !== 'in') return sum;
      if (t.source?.type !== 'installment') return sum;
      if (!String(t.source?.id || '').startsWith(`${order.id}:`)) return sum;
      return sum + Math.max(0, Money.roundMoney(t.amount || 0));
    }, 0);

    const cashBaseGross = Math.max(0, cashSaleCeiling - depositPaid - installmentPaid);
    if (posFeeMode === 'separate') {
      if (cashBaseGross > 0) {
        desired.push(makeTxn('cash_sale', 'in', cashBaseGross, cashAccId, `فروش نقدی/کارت سفارش ${codeLabel} — ${order.product || ''}`));
      }
      if (r.commission > 0) {
        desired.push(makeTxn('pos_fee', 'out', r.commission, cashAccId, `کارمزد پوز/شاپرک سفارش ${codeLabel}`));
      }
    } else {
      const netCashIn = Math.max(0, cashBaseGross - r.commission);
      if (netCashIn > 0) {
        desired.push(makeTxn('cash_sale', 'in', netCashIn, cashAccId, `فروش نقدی/کارت سفارش ${codeLabel} — ${order.product || ''}`));
      }
      const excessFee = Math.max(0, r.commission - cashBaseGross);
      if (excessFee > 0) {
        desired.push(makeTxn('pos_fee', 'out', excessFee, cashAccId, `کارمزد پوز/شاپرک سفارش ${codeLabel}`));
      }
    }

    // ۴) بازپرداخت نقدی مرجوعی (خروجی جداگانه از حساب تا گردش دقیق دیده شود)
    if (returnRefund > 0) {
      const refAccId = cleanText(fin.cashRefundAccountId || cashAccId, 60);
      desired.push(
        makeTxn('refund', 'out', returnRefund, refAccId, `بازپرداخت نقدی مرجوعی سفارش ${codeLabel}`, {
          date: Dates.parseJalali(fin.refundDate)?.iso || oDate,
        })
      );
    }

    return desired;
  },

  /**
   * بازسازی ایدمپوتنت تراکنش‌های نقدی یک سفارش (reverse + re-post، هرگز تکراری نمی‌سازد) — گام ۵ بند ۱
   */
  rebuildCashTxnsForOrder(orderId, {
    order = null,
    accData = null,
    omMap = {},
    actor = 'سیستم',
    now = Date.now(),
    restoreInstallments = false,
  } = {}) {
    const cleanOid = cleanText(orderId || order?.id || '', 80);
    const list = Array.isArray(accData?.cashTxns) ? accData.cashTxns.map((t) => ({ ...t })) : [];
    if (!cleanOid) return { cashTxns: list, changed: false, reversedCount: 0, postedCount: 0 };

    const orderSourceTypes = new Set(['cash_sale', 'deposit', 'pos_fee', 'refund']);
    const shouldReverseInstallments = Boolean(
      order &&
      (order.archived || order.status === 'cancelled' || order.status === 'canceled' || omMap?.[cleanOid]?.cancelled)
    );
    const installmentPaymentTxnIds = new Set(
      (accData?.orderFin?.[cleanOid]?.installments || [])
        .flatMap((inst) => [
          inst?.cashTxnId,
          ...(Array.isArray(inst?.paymentHistory) ? inst.paymentHistory.map((payment) => payment?.cashTxnId) : []),
        ])
        .filter((id) => typeof id === 'string' && id)
    );
    const shouldRestoreInstallments = Boolean(
      restoreInstallments &&
      order &&
      !order.archived &&
      order.status !== 'cancelled' &&
      order.status !== 'canceled' &&
      !omMap?.[cleanOid]?.cancelled
    );
    const desired = order ? Ledger.computeOrderCashTxns(order, accData, omMap, { actor, now }) : [];
    const desiredByKey = new Map(desired.map((d) => [d.idempotencyKey, d]));

    let changed = false;
    let reversedCount = 0;
    let postedCount = 0;
    const matchedKeys = new Set();

    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      if (!t || !t.source) continue;

      // پرداخت اقساط در رکورد مستقل با شناسه‌ی orderId:installmentId:sequence ثبت می‌شود.
      // فقط هنگام لغو/بایگانی سفارش همان اقساط برگشت می‌خورند؛ ویرایش عادی نباید آن‌ها را حذف کند.
      if (
        t.source.type === 'installment' &&
        String(t.source.id || '').startsWith(`${cleanOid}:`)
      ) {
        if (shouldReverseInstallments && !t.deletedAt) {
          list[i] = {
            ...t,
            deletedAt: now,
            status: 'reversed',
            version: (t.version || 1) + 1,
            updatedAt: now,
            updatedBy: cleanText(actor, 60),
          };
          changed = true;
          reversedCount += 1;
        } else if (
          shouldRestoreInstallments &&
          t.deletedAt &&
          t.status === 'reversed' &&
          installmentPaymentTxnIds.has(t.id)
        ) {
          list[i] = {
            ...t,
            deletedAt: null,
            status: 'confirmed',
            version: (t.version || 1) + 1,
            updatedAt: now,
            updatedBy: cleanText(actor, 60),
          };
          changed = true;
          postedCount += 1;
        }
        continue;
      }

      if (!orderSourceTypes.has(t.source.type) || t.source.id !== cleanOid) continue;
      const key = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
      const want = desiredByKey.get(key);

      if (!want) {
        if (!t.deletedAt) {
          list[i] = {
            ...t,
            deletedAt: now,
            status: 'reversed',
            version: (t.version || 1) + 1,
            updatedAt: now,
            updatedBy: cleanText(actor, 60),
          };
          changed = true;
          reversedCount += 1;
        }
        continue;
      }

      matchedKeys.add(key);
      const isIdentical =
        !t.deletedAt &&
        t.status === 'confirmed' &&
        t.accountId === want.accountId &&
        t.direction === want.direction &&
        Money.roundMoney(t.amount) === Money.roundMoney(want.amount) &&
        t.date === want.date &&
        t.receiptImageId === want.receiptImageId &&
        t.receiptText === want.receiptText;

      if (!isIdentical) {
        // اگر قبلاً فعال بوده و مبلغ/حساب/تاریخ عوض شده، اصلاح بدون تکرار انجام می‌شود
        if (!t.deletedAt) reversedCount += 1;
        list[i] = {
          ...t,
          ...want,
          id: t.id,
          createdAt: t.createdAt || now,
          deletedAt: null,
          status: 'confirmed',
          version: (t.version || 1) + 1,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
        changed = true;
        postedCount += 1;
      }
    }

    for (const want of desired) {
      if (matchedKeys.has(want.idempotencyKey)) continue;
      list.unshift({
        ...want,
        id: newUuid(),
      });
      changed = true;
      postedCount += 1;
    }

    return { cashTxns: list, changed, reversedCount, postedCount };
  },

  /**
   * تولید خودکار سندهای دوطرفه از سفارش‌ها، تحویل‌های تأمین‌کننده، تسویه‌ها، هزینه‌ها و cashTxns (همیشه تراز)
   *
   * قوانین کلیدی نسخه ۶ (گام‌های ۳، ۴، ۵ و ۶):
   * - حساب 103 (مطالبات پلتفرم‌ها) === Reports.computeReceivables.totals.netPlatformBalance
   * - مجموع حساب‌های 101 + 102 (صندوق + بانک) === مجموع موجودی محاسبه‌شده حساب‌ها از cashTxns
   * - مانده بستانکار حساب 201 (بدهی تأمین‌کنندگان) === مجموع مانده قابل تسویه همه‌ی تأمین‌کنندگان
   * - بهای تمام‌شده تأمین‌کننده فقط در لحظه تحویل/بارکد شناسایی می‌شود (Delivery-Triggered COGS Recognition)؛
   *   ثبت سفارش از تأمین‌کننده تا پیش از تحویل تعهد غیرسندی است و حساب 201 را بستانکار نمی‌کند.
   */
  buildAutoEntries(summary, accData) {
    const entries = [];
    const installmentKeys = new Set(getInstallmentPlatformKeys(accData));
    const accKindMap = new Map((accData?.accounts || []).map((a) => [a.id, a.kind]));
    const ledgerCashOrBank = (accId) => (accKindMap.get(accId) === 'cash' ? 'cash' : 'bank');

    // ایندکس تراکنش‌های نقدی فعال بر اساس کلید ایدمپوتنسی برای تطابق ۱۰۰٪ دفتر کل (101+102) با cashTxns
    const activeCashTxns = (accData?.cashTxns || []).filter((t) => t && !t.deletedAt && t.status === 'confirmed');
    const cashTxnByKey = new Map();
    for (const t of activeCashTxns) {
      const k = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
      if (k && !cashTxnByKey.has(k)) cashTxnByKey.set(k, t);
    }

    // ۰) سند مانده اولیه حساب‌های نقدی/بانکی (برای تراز کامل 101+102 با موجودی واقعی حساب‌ها)
    for (const acc of (accData?.accounts || []).filter((a) => a && !a.deletedAt)) {
      const openBal = Money.roundMoney(acc.openingBalance || 0);
      if (openBal === 0) continue;
      const openDate = Dates.parseJalali(acc.openingDate)?.iso || summary.startIso || toJalaliISO();
      if (summary.endIso && openDate > summary.endIso) continue;
      const lAcc = ledgerCashOrBank(acc.id);
      entries.push({
        id: `auto_open_acc_${acc.id}`,
        date: openDate,
        desc: `مانده اولیه حساب «${acc.name}»`,
        auto: true,
        ref: { type: 'opening_account', id: acc.id },
        lines:
          openBal > 0
            ? [
                { account: lAcc, debit: openBal, credit: 0 },
                { account: 'equity', debit: 0, credit: openBal },
              ]
            : [
                { account: 'equity', debit: Math.abs(openBal), credit: 0 },
                { account: lAcc, debit: 0, credit: Math.abs(openBal) },
              ],
      });
    }

    // ۰-ب) سند مانده اولیه تأمین‌کنندگان (تطابق 201 با مانده قابل تسویه)
    for (const sup of (accData?.suppliers || []).filter((s) => s && !s.deletedAt)) {
      const openBal = Money.roundMoney(sup.openingBalance || 0);
      if (openBal === 0) continue;
      entries.push({
        id: `auto_open_sup_${sup.id}`,
        date: summary.startIso || toJalaliISO(),
        desc: `مانده بدهی اولیه تأمین‌کننده «${sup.name}»`,
        auto: true,
        ref: { type: 'opening_supplier', id: sup.id },
        lines:
          openBal > 0
            ? [
                { account: 'equity', debit: openBal, credit: 0 },
                { account: 'payable_supplier', debit: 0, credit: openBal },
              ]
            : [
                { account: 'payable_supplier', debit: Math.abs(openBal), credit: 0 },
                { account: 'equity', debit: 0, credit: Math.abs(openBal) },
              ],
      });
    }

    // شناسه‌ی سفارش‌هایی که از طریق تسویه‌های تأییدشده‌ی v6 پوشش داده شده‌اند
    const confirmedSettlements = (accData?.settlements || []).filter((s) => s && !s.deletedAt && s.status === 'confirmed');
    const v6AllocatedOrderIds = new Set();
    for (const st of confirmedSettlements) {
      for (const al of st.allocations || []) {
        if (al?.orderId) v6AllocatedOrderIds.add(al.orderId);
      }
    }

    const activeDeliveries = (accData?.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
    const deliveriesById = new Map(activeDeliveries.map((d) => [d.id, d]));
    const activeSupplierPayments = (accData?.payments || []).filter((p) => p && !p.deletedAt && p.kind === 'supplier');
    const paidOrderIdsViaPayments = new Set();
    for (const p of activeSupplierPayments) {
      for (const al of p.allocations || []) {
        if (al?.orderId) paidOrderIdsViaPayments.add(al.orderId);
        if (al?.deliveryId) {
          const deliv = deliveriesById.get(al.deliveryId);
          for (const dl of deliv?.lines || []) if (dl?.orderId) paidOrderIdsViaPayments.add(dl.orderId);
          for (const oid of deliv?.orderIds || []) if (oid) paidOrderIdsViaPayments.add(oid);
        }
      }
    }

    const defaultCashLedger = ledgerCashOrBank(resolveChannelAccountId(accData, 'cash'));
    const bookedCashTxnKeys = new Set();

    for (const r of summary.rows) {
      if (r.cancelled) {
        if (!r.depositOnly && r.fin?.supplierPaid && !paidOrderIdsViaPayments.has(r.orderId)) {
          const lineStates = SupplierDelivery.computeOrderLinesDeliveryState(r.order, r.fin, activeDeliveries, r.om);
          const cancelLines = [];
          for (const ln of lineStates) {
            if (ln.isWarehouse) continue;
            if (ln.orderedAmount <= 0 && !ln.supplierId && !r.order?.supplier) continue;
            const legacyPaidAmt = ln.orderedAmount > 0
              ? ln.orderedAmount
              : Math.max(0, Money.roundMoney(r.fin?.buy ?? r.order?.accounting?.buyCost ?? 0));
            if (legacyPaidAmt > 0) {
              cancelLines.push({ account: 'payable_supplier', debit: legacyPaidAmt, credit: 0 });
              cancelLines.push({ account: 'equity', debit: 0, credit: legacyPaidAmt });
            }
          }
          if (cancelLines.length >= 2) {
            entries.push({
              id: `auto_ord_cancel_paid_${r.orderId}`,
              date: r.order.date,
              desc: `طلب از تأمین‌کننده بابت سفارش لغوشده #${r.order.code || r.orderId}`,
              auto: true,
              ref: { type: 'order_cancelled_paid', id: r.orderId },
              lines: cancelLines,
            });
          }
        }
        continue;
      }

      const depTxn = cashTxnByKey.get(`deposit:${r.orderId}`);
      const cashSaleTxn = cashTxnByKey.get(`cash_sale:${r.orderId}`);
      const posFeeTxn = cashTxnByKey.get(`pos_fee:${r.orderId}`);
      const refundTxn = cashTxnByKey.get(`refund:${r.orderId}`);

      if (r.depositOnly) {
        const depAmt = depTxn ? Money.roundMoney(depTxn.amount) : r.depositToman;
        if (depAmt > 0) {
          if (depTxn) bookedCashTxnKeys.add(depTxn.idempotencyKey || `deposit:${r.orderId}`);
          entries.push({
            id: `auto_dep_${r.orderId}`,
            date: depTxn?.date || r.order.date,
            desc: `دریافت بیعانه سفارش #${r.order.code || r.orderId} (${r.order.customerName})`,
            auto: true,
            ref: { type: 'deposit', id: r.orderId },
            lines: [
              { account: depTxn ? ledgerCashOrBank(depTxn.accountId) : defaultCashLedger, debit: depAmt, credit: 0 },
              { account: 'deposits', debit: 0, credit: depAmt },
            ],
          });
        }
        continue;
      }

      const isPlatformSale = installmentKeys.has(r.payKey);
      const lines = [];

      if (isPlatformSale) {
        // فروش پلتفرمی همیشه بدهکار 103 (مطالبات پلتفرم‌ها) + بدهکار 502 (کمیسیون پایه قبل تخفیف) و بستانکار 401 (فروش)
        const baseComm = Math.max(0, Money.roundMoney(r.baseCommission ?? r.commission));
        const netReceivable = Math.max(0, r.netSales - baseComm);
        if (netReceivable > 0) lines.push({ account: 'receivable_platform', debit: netReceivable, credit: 0 });
        if (baseComm > 0) lines.push({ account: 'commission', debit: baseComm, credit: 0 });
        if (r.returnAmount > 0) lines.push({ account: 'returns', debit: r.returnAmount, credit: 0 });
        const totalCreditSales = netReceivable + baseComm + Math.max(0, r.returnAmount);
        if (totalCreditSales > 0) lines.push({ account: 'sales', debit: 0, credit: totalCreditSales });
      } else {
        // فروش نقدی/کارتی/پوز/هوایی: اگر cashTxn واقعی ثبت شده دقیقاً از حساب همان تراکنش ثبت شود
        const hasCashTxnsForOrder = Boolean(cashSaleTxn || depTxn || posFeeTxn || refundTxn);
        if (hasCashTxnsForOrder) {
          let debitTotal = 0;
          let creditTotal = 0;
          if (depTxn) {
            bookedCashTxnKeys.add(depTxn.idempotencyKey || `deposit:${r.orderId}`);
            const amt = Money.roundMoney(depTxn.amount);
            lines.push({ account: ledgerCashOrBank(depTxn.accountId), debit: amt, credit: 0 });
            debitTotal += amt;
          }
          if (cashSaleTxn) {
            bookedCashTxnKeys.add(cashSaleTxn.idempotencyKey || `cash_sale:${r.orderId}`);
            const amt = Money.roundMoney(cashSaleTxn.amount);
            lines.push({ account: ledgerCashOrBank(cashSaleTxn.accountId), debit: amt, credit: 0 });
            debitTotal += amt;
          }
          if (posFeeTxn) {
            bookedCashTxnKeys.add(posFeeTxn.idempotencyKey || `pos_fee:${r.orderId}`);
            const amt = Money.roundMoney(posFeeTxn.amount);
            lines.push({ account: 'commission', debit: amt, credit: 0 });
            lines.push({ account: ledgerCashOrBank(posFeeTxn.accountId), debit: 0, credit: amt });
            debitTotal += amt;
            creditTotal += amt;
          } else if (r.commission > 0) {
            lines.push({ account: 'commission', debit: r.commission, credit: 0 });
            debitTotal += r.commission;
          }
          if (refundTxn) {
            bookedCashTxnKeys.add(refundTxn.idempotencyKey || `refund:${r.orderId}`);
            const amt = Money.roundMoney(refundTxn.amount);
            lines.push({ account: 'returns', debit: amt, credit: 0 });
            lines.push({ account: ledgerCashOrBank(refundTxn.accountId), debit: 0, credit: amt });
            debitTotal += amt;
            creditTotal += amt;
          }
          const salesCredit = debitTotal - creditTotal;
          if (salesCredit > 0) {
            lines.push({ account: 'sales', debit: 0, credit: salesCredit });
          } else if (salesCredit < 0) {
            lines.push({ account: 'sales', debit: Math.abs(salesCredit), credit: 0 });
          }
        } else {
          // سازگاری با داده‌های تست قدیمی که cashTxns برای سفارش نساخته‌اند
          const netReceivable = Math.max(0, r.netSales - r.commission);
          if (netReceivable > 0) lines.push({ account: defaultCashLedger, debit: netReceivable, credit: 0 });
          if (r.commission > 0) lines.push({ account: 'commission', debit: r.commission, credit: 0 });
          if (r.returnAmount > 0) lines.push({ account: 'returns', debit: r.returnAmount, credit: 0 });
          const totalCreditSales = netReceivable + r.commission + Math.max(0, r.returnAmount);
          if (totalCreditSales > 0) lines.push({ account: 'sales', debit: 0, credit: totalCreditSales });
        }
      }

      // گام ۶: شناخت بهای تمام‌شده و بدهی تأمین‌کننده (حساب 201) فقط در رویداد تحویل/بارکد؛
      // خطوط انبار خودمان (sourcing='warehouse') فقط 104 (موجودی کالا) را بستانکار می‌کنند و هرگز 201 را لمس نمی‌کنند.
      const lineStates = SupplierDelivery.computeOrderLinesDeliveryState(r.order, r.fin, activeDeliveries, r.om);
      for (const ln of lineStates) {
        if (ln.isWarehouse) {
          if (ln.orderedAmount > 0) {
            lines.push({ account: 'cogs', debit: ln.orderedAmount, credit: 0 });
            lines.push({ account: 'inventory', debit: 0, credit: ln.orderedAmount });
          }
          continue;
        }
        // خط تأمین‌کننده: فقط بخش تحویل‌شده (بارکددار یا دارای رسید تحویل) حساب 201 را بستانکار می‌کند
        if (ln.deliveredPayableAmount > 0) {
          lines.push({ account: 'cogs', debit: ln.deliveredPayableAmount, credit: 0 });
          lines.push({ account: 'payable_supplier', debit: 0, credit: ln.deliveredPayableAmount });
        }
        if (ln.returnedAfterDeliveryAmount > 0) {
          lines.push({ account: 'payable_supplier', debit: ln.returnedAfterDeliveryAmount, credit: 0 });
          lines.push({ account: 'cogs', debit: 0, credit: ln.returnedAfterDeliveryAmount });
        }
        // سازگاری با سفارش‌های legacy که تیک supplierPaid خورده‌اند ولی سند payment جدا ندارند (حتی پس از مرجوعی کامل)
        const legacyPaidAmt = ln.orderedAmount > 0
          ? ln.orderedAmount
          : Math.max(0, Money.roundMoney(r.fin?.buy ?? r.order?.accounting?.buyCost ?? 0));
        if (
          r.fin?.supplierPaid &&
          !paidOrderIdsViaPayments.has(r.orderId) &&
          legacyPaidAmt > 0 &&
          (ln.orderedAmount > 0 || ln.supplierId || r.order?.supplier)
        ) {
          lines.push({ account: 'payable_supplier', debit: legacyPaidAmt, credit: 0 });
          lines.push({ account: 'equity', debit: 0, credit: legacyPaidAmt });
        }
      }

      if (r.tax + r.vat > 0) {
        lines.push({ account: 'tax', debit: r.tax + r.vat, credit: 0 });
        lines.push({ account: 'tax_payable', debit: 0, credit: r.tax + r.vat });
      }
      if (lines.length >= 2) {
        entries.push({
          id: `auto_ord_${r.orderId}`,
          date: r.order.date,
          desc: `فروش سفارش #${r.order.code || r.orderId} — ${r.order.product}`,
          auto: true,
          ref: { type: 'order', id: r.orderId },
          lines,
        });
      }

      // تسویه پلتفرمی legacy (بدون رکورد v6 settlement)
      if (isPlatformSale && r.fin?.settleStatus === 'settled' && !v6AllocatedOrderIds.has(r.orderId)) {
        const settledAt = r.fin.settledAt || r.order.date;
        if (Dates.isDateInRange(settledAt, summary.startIso, summary.endIso)) {
          const legacyTxn = cashTxnByKey.get(`settlement:legacy_ord_${r.orderId}`);
          if (legacyTxn) bookedCashTxnKeys.add(legacyTxn.idempotencyKey || `settlement:legacy_ord_${r.orderId}`);
          const baseComm = Math.max(0, Money.roundMoney(r.baseCommission ?? r.commission));
          const netReceivable = Math.max(0, r.netSales - baseComm);
          const settledAmt = Money.roundMoney(r.fin.settledAmount || 0) > 0
            ? Money.roundMoney(r.fin.settledAmount)
            : netReceivable;
          const feeDiff = netReceivable - settledAmt;
          const settleLines = [];
          if (settledAmt > 0) {
            settleLines.push({
              account: legacyTxn ? ledgerCashOrBank(legacyTxn.accountId) : 'bank',
              debit: settledAmt,
              credit: 0,
            });
          }
          if (feeDiff > 0) settleLines.push({ account: 'commission', debit: feeDiff, credit: 0 });
          if (feeDiff < 0) settleLines.push({ account: 'commission', debit: 0, credit: Math.abs(feeDiff) });
          if (netReceivable > 0) settleLines.push({ account: 'receivable_platform', debit: 0, credit: netReceivable });
          if (settleLines.length >= 2) {
            entries.push({
              id: `auto_settle_ord_${r.orderId}`,
              date: settledAt,
              desc: `تسویه پلتفرم سفارش #${r.order.code || r.orderId}`,
              auto: true,
              ref: { type: 'settlement_order', id: r.orderId },
              lines: settleLines,
            });
          }
        }
      }
    }

    // گام ۹: سند خودکار دسته‌های تخفیف پلتفرم اعمال‌شده (بدهکار ۱۰۳ مطالبات/بستانکاری پلتفرم، بستانکار ۵۰۲ کاهنده کمیسیون)
    for (const batch of accData?.discountBatches || []) {
      if (!batch || batch.deletedAt || batch.status !== 'applied') continue;
      const effDate = batch.isPriorPeriodAdjustment
        ? batch.adjustmentDate || batch.effectiveDate
        : batch.effectiveDate || batch.toDate || batch.appliedDate || '';
      if (!effDate || !Dates.isDateInRange(effDate, summary.startIso, summary.endIso)) continue;
      const discAmt = Money.roundMoney(batch.totalAmount || 0);
      if (discAmt <= 0) continue;
      entries.push({
        id: `auto_disc_${batch.id}`,
        date: effDate,
        desc: `تخفیف پلتفرم (${batch.platform})${batch.isPriorPeriodAdjustment ? ' [تعدیل ماه قبل]' : ''}: ${batch.reason || ''}`,
        auto: true,
        ref: { type: 'discountBatch', id: batch.id },
        lines: [
          { account: 'receivable_platform', debit: discAmt, credit: 0 },
          { account: 'commission', debit: 0, credit: discAmt },
        ],
      });
    }

    // گام ۳ و ۴: سند تسویه‌های تأییدشده‌ی پلتفرم (بدهکار بانک/صندوق، بستانکار 103)
    for (const st of confirmedSettlements) {
      if (!Dates.isDateInRange(st.receivedDate, summary.startIso, summary.endIso)) continue;
      const amt = Money.roundMoney(st.amount);
      if (amt <= 0) continue;
      bookedCashTxnKeys.add(`settlement:${st.id}`);
      entries.push({
        id: `auto_stl_${st.id}`,
        date: st.receivedDate,
        desc: `تسویه پلتفرم (${st.platform}): ${st.note || (st.kind === 'monthly' ? 'ماهانه' : st.kind === 'weekly' ? 'هفتگی' : 'دستی')}`,
        auto: true,
        ref: { type: 'settlement', id: st.id },
        lines: [
          { account: ledgerCashOrBank(st.accountId), debit: amt, credit: 0 },
          { account: 'receivable_platform', debit: 0, credit: amt },
        ],
      });
    }

    for (const ex of summary.expenseItems) {
      if (ex.effectiveAmount <= 0) continue;
      bookedCashTxnKeys.add(`expense:${ex.id}`);
      entries.push({
        id: `auto_exp_${ex.id}_${ex.effectiveYm}`,
        date: ex.effectiveDate,
        desc: `هزینه: ${ex.note || ex.type}`,
        auto: true,
        ref: { type: 'expense', id: ex.id },
        lines: [
          { account: 'opex', debit: ex.effectiveAmount, credit: 0 },
          { account: ledgerCashOrBank(ex.accountId), debit: 0, credit: ex.effectiveAmount },
        ],
      });
    }

    for (const p of (accData.payments || []).filter((x) => !x.deletedAt)) {
      if (!Dates.isDateInRange(p.date, summary.startIso, summary.endIso)) continue;
      const amt = Money.roundMoney(p.amount);
      if (amt <= 0) continue;
      if (p.kind === 'transfer') {
        bookedCashTxnKeys.add(`transfer:${p.id}:out`);
        bookedCashTxnKeys.add(`transfer:${p.id}:in`);
      } else if (p.kind === 'supplier') {
        bookedCashTxnKeys.add(`supplier_payment:${p.id}`);
      } else if (p.kind === 'supplier_refund') {
        bookedCashTxnKeys.add(`supplier_refund:${p.id}`);
      } else {
        bookedCashTxnKeys.add(`owner:${p.id}`);
      }
      const srcAcc = ledgerCashOrBank(p.from || resolveChannelAccountId(accData, 'cash'));
      const dstAcc = p.kind === 'supplier'
        ? 'payable_supplier'
        : p.kind === 'owner_draw'
          ? 'drawings'
          : ledgerCashOrBank(p.to || resolveChannelAccountId(accData, 'cash'));
      const lines =
        p.kind === 'owner_invest'
          ? [
              { account: dstAcc, debit: amt, credit: 0 },
              { account: 'equity', debit: 0, credit: amt },
            ]
          : p.kind === 'supplier_refund'
            ? [
                { account: dstAcc, debit: amt, credit: 0 },
                { account: 'payable_supplier', debit: 0, credit: amt },
              ]
            : [
                { account: dstAcc, debit: amt, credit: 0 },
                { account: srcAcc, debit: 0, credit: amt },
              ];
      entries.push({
        id: `auto_pay_${p.id}`,
        date: p.date,
        desc: `پرداخت / جابه‌جایی: ${p.note || p.kind}`,
        auto: true,
        ref: { type: 'payment', id: p.id },
        lines,
      });
    }

    // هزینه و جریمه‌های تأمین‌کننده (`supplierCharges`) — سند دوطرفه متوازن بدون دوباره‌شماری
    for (const ch of accData?.supplierCharges || []) {
      if (!ch || ch.deletedAt || ch.status === 'voided') continue;
      if (!Dates.isDateInRange(ch.date, summary.startIso, summary.endIso)) continue;
      const totalCost = Math.max(0, Money.roundMoney(ch.totalCost || 0));
      const share = Math.max(0, Money.roundMoney(ch.supplierShare || 0));
      if (totalCost === 0 && share === 0) continue;

      const cTxn = cashTxnByKey.get(`supplier_charge:${ch.id}`);
      if (cTxn) bookedCashTxnKeys.add(cTxn.idempotencyKey || `supplier_charge:${ch.id}`);
      const chargeLines = [];
      if (totalCost > 0) {
        const creditAcc = cTxn ? ledgerCashOrBank(cTxn.accountId) : 'equity';
        if (share > 0) chargeLines.push({ account: 'payable_supplier', debit: share, credit: 0 });
        if (totalCost > share) chargeLines.push({ account: 'opex', debit: totalCost - share, credit: 0 });
        chargeLines.push({ account: creditAcc, debit: 0, credit: totalCost });
        if (share > totalCost) chargeLines.push({ account: 'cogs', debit: 0, credit: share - totalCost });
      } else if (share > 0) {
        chargeLines.push({ account: 'payable_supplier', debit: share, credit: 0 });
        chargeLines.push({ account: 'cogs', debit: 0, credit: share });
      }
      if (chargeLines.length >= 2) {
        const rLbl = SUPPLIER_CHARGE_REASON_LABELS[ch.reason] || ch.reason || 'کسر از تأمین‌کننده';
        entries.push({
          id: `auto_sup_chg_${ch.id}`,
          date: ch.date,
          desc: `${rLbl}${ch.orderCode || ch.orderId ? ` (#${ch.orderCode || ch.orderId})` : ''}${ch.note ? ` · ${ch.note}` : ''}`,
          auto: true,
          ref: { type: 'supplierCharge', id: ch.id },
          lines: chargeLines,
        });
      }
    }

    // بدهی هزینه ارسال پستی مرسوله‌ها (`supplierPostagePayables`) — سند دوطرفه متوازن برای تساوی حساب 201
    for (const pp of accData?.supplierPostagePayables || []) {
      if (!pp || pp.deletedAt || !pp.supplierId || pp.supplierId === 'self') continue;
      if (!Dates.isDateInRange(pp.date, summary.startIso, summary.endIso)) continue;
      const amt = Math.max(0, Money.roundMoney(pp.amount || 0));
      if (amt <= 0) continue;
      entries.push({
        id: `auto_sup_post_${pp.id}`,
        date: pp.date,
        desc: `هزینه ارسال پستی مرسوله (${pp.barcode || pp.parcelId || ''})${pp.note ? ` · ${pp.note}` : ''}`,
        auto: true,
        ref: { type: 'supplierPostagePayable', id: pp.id },
        lines: [
          { account: 'opex', debit: amt, credit: 0 },
          { account: 'payable_supplier', debit: 0, credit: amt },
        ],
      });
    }

    // گام ۵: هر تراکنش نقدی تأییدشده‌ی باقی‌مانده (واریز/برداشت دستی، چک وصول‌شده، خرید انبار نقدی، یا تراکنش سفارش)
    // که هنوز سندش ثبت نشده، یک سند دوطرفه‌ی تراز دریافت می‌کند تا جمع 101+102 دقیقاً با cashTxns برابر بماند.
    const seenExtraKeys = new Set();
    for (const t of activeCashTxns) {
      if (!Dates.isDateInRange(t.date, summary.startIso, summary.endIso)) continue;
      const key = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source) || t.id;
      if (bookedCashTxnKeys.has(key) || seenExtraKeys.has(key)) continue;
      seenExtraKeys.add(key);
      const amt = Money.roundMoney(t.amount);
      if (amt <= 0) continue;
      const lAcc = ledgerCashOrBank(t.accountId);
      const srcType = t.source?.type || 'manual';
      let counterAcc = 'equity';
      if (srcType === 'supplier_payment') counterAcc = String(t.source?.id || '').startsWith('purchase_') ? 'inventory' : 'payable_supplier';
      else if (srcType === 'supplier_refund') counterAcc = 'payable_supplier';
      else if (srcType === 'supplier_charge') counterAcc = 'opex';
      else if (srcType === 'expense') counterAcc = 'opex';
      else if (srcType === 'owner' && t.direction === 'out') counterAcc = 'drawings';
      else if (srcType === 'deposit' || srcType === 'installment') counterAcc = 'deposits';
      else if (srcType === 'cash_sale') counterAcc = 'sales';
      else if (srcType === 'pos_fee') counterAcc = 'commission';
      else if (srcType === 'refund') counterAcc = 'returns';
      else if (srcType === 'manual' && t.direction === 'out') counterAcc = 'drawings';

      entries.push({
        id: `auto_ctx_${t.id}`,
        date: t.date,
        desc: t.note || `تراکنش حساب (${srcType})`,
        auto: true,
        ref: { type: 'cashTxn', id: t.id },
        lines:
          t.direction === 'in'
            ? [
                { account: lAcc, debit: amt, credit: 0 },
                { account: counterAcc, debit: 0, credit: amt },
              ]
            : [
                { account: counterAcc, debit: amt, credit: 0 },
                { account: lAcc, debit: 0, credit: amt },
              ],
      });
    }

    const manual = (accData.journal || []).filter(
      (j) => !j.deletedAt && Dates.isDateInRange(j.date, summary.startIso, summary.endIso)
    );
    return [...manual, ...entries].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  },

  computeTrialBalance(entries) {
    const map = new Map(CHART_OF_ACCOUNTS.map((a) => [a.key, { ...a, debit: 0, credit: 0, balance: 0 }]));
    let totalDebit = 0;
    let totalCredit = 0;
    for (const e of entries) {
      for (const ln of e.lines || []) {
        const d = Money.roundMoney(ln.debit || 0);
        const c = Money.roundMoney(ln.credit || 0);
        totalDebit += d;
        totalCredit += c;
        if (!map.has(ln.account)) {
          map.set(ln.account, { code: '999', key: ln.account, label: ln.account, type: 'other', debit: 0, credit: 0, balance: 0 });
        }
        const row = map.get(ln.account);
        row.debit += d;
        row.credit += c;
        row.balance = row.debit - row.credit;
      }
    }
    return {
      accounts: Array.from(map.values()).filter((a) => a.debit > 0 || a.credit > 0),
      totalDebit,
      totalCredit,
      balanced: totalDebit === totalCredit,
    };
  },
});

/* ============================================================================
 * ۸. ماژول گزارش‌ها، تحلیل‌ها، مطالبات، تأمین‌کننده‌ها و هشدارها (Reports)
 * ============================================================================ */

export const Reports = Object.freeze({
  groupBreakdown(rows, keyFn) {
    const map = new Map();
    for (const r of rows) {
      if (r.cancelled || r.depositOnly) continue;
      const k = keyFn(r) || 'نامشخص';
      if (!map.has(k)) {
        map.set(k, { label: k, orders: 0, sales: 0, profit: 0, returns: 0, returnCount: 0 });
      }
      const g = map.get(k);
      g.orders += 1;
      g.sales += r.netSales;
      g.profit += r.profit;
      g.returns += Math.max(0, r.returnAmount);
      if (r.om?.type === 'return' || r.om?.type === 'exchange') g.returnCount += 1;
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        marginBp: g.sales > 0 ? Math.round((g.profit / g.sales) * 10000) : 0,
        returnRateBp: g.orders > 0 ? Math.round((g.returnCount / g.orders) * 10000) : 0,
      }))
      .sort((a, b) => b.profit - a.profit);
  },

  groupBreakdownByLines(rows, linesFn, keyFn) {
    const map = new Map();
    const allocInt = (total, weights) => {
      const n = weights.length;
      if (n === 0) return [];
      const target = Math.round(total || 0);
      const sumW = weights.reduce((s, w) => s + w, 0);
      const normW = sumW > 0 ? weights : weights.map(() => 1);
      const denom = sumW > 0 ? sumW : n;
      const raw = normW.map((w) => (target * w) / denom);
      const out = raw.map((v) => Math.trunc(v));
      let rem = target - out.reduce((s, v) => s + v, 0);
      if (rem !== 0) {
        const ranked = raw
          .map((v, i) => ({ i, frac: Math.abs(v - out[i]) }))
          .sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.i - b.i));
        const step = rem > 0 ? 1 : -1;
        for (let k = 0; k < Math.abs(rem); k += 1) {
          out[ranked[k % n].i] += step;
        }
      }
      return out;
    };

    for (const r of rows) {
      if (r.cancelled || r.depositOnly) continue;
      const lines = linesFn(r);
      const list = Array.isArray(lines) && lines.length ? lines : [null];
      const weights = list.map((ln) => {
        if (!ln) return 1;
        const w = (Number(ln.qty) || 1) * Math.max(0, Number(ln.unitPrice ?? ln.buyPrice ?? 0));
        return w > 0 ? w : (Number(ln.qty) || 1);
      });
      const salesShares = allocInt(r.netSales, weights);
      const profitShares = allocInt(r.profit, weights);
      const retShares = allocInt(Math.max(0, r.returnAmount), weights);
      const seenOrderKey = new Set();
      for (let i = 0; i < list.length; i += 1) {
        const ln = list[i];
        const k = keyFn(r, ln, list.length > 1) || 'نامشخص';
        if (!map.has(k)) {
          map.set(k, { label: k, orders: 0, sales: 0, profit: 0, returns: 0, returnCount: 0 });
        }
        const g = map.get(k);
        if (!seenOrderKey.has(k)) {
          seenOrderKey.add(k);
          g.orders += 1;
          if (r.om?.type === 'return' || r.om?.type === 'exchange') g.returnCount += 1;
        }
        g.sales += salesShares[i];
        g.profit += profitShares[i];
        g.returns += retShares[i];
      }
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        marginBp: g.sales > 0 ? Math.round((g.profit / g.sales) * 10000) : 0,
        returnRateBp: g.orders > 0 ? Math.round((g.returnCount / g.orders) * 10000) : 0,
      }))
      .sort((a, b) => b.profit - a.profit);
  },

  computeMonthlyTrend(orders, accData, omMap, cxMap, anchorYm, monthsCount = 6) {
    const series = [];
    for (let i = monthsCount - 1; i >= 0; i -= 1) {
      const ym = Dates.shiftYM(anchorYm, -i);
      const s = Calc.calculatePeriodSummary({ orders, accData, omMap, cxMap, filters: { month: ym } });
      series.push({
        ym,
        sales: s.netSales,
        profit: s.finalProfit,
        expenses: s.expensesTotal + s.customerCostsTotal,
      });
    }
    return series;
  },

  computeReceivables(orders, accData, omMap, _precomputed = null) {
    const today = toJalaliISO();
    const active = _precomputed?.activeOrders ?? (orders || []).filter((o) => !o.archived);
    const autoBp = _precomputed?.autoApproxBp ?? Calc.computeAutoApproxBuyBp(active, accData.orderFin, omMap);
    const pending = [];
    const settled = [];
    const deposits = [];
    const aging = { d0_7: 0, d8_30: 0, d31_plus: 0, count0_7: 0, count8_30: 0, count31_plus: 0 };

    const finByOrderId = _precomputed?.finByOrderId || null;
    const installmentKeys = new Set(getInstallmentPlatformKeys(accData));

    const platformSalesByOrderId = new Map();
    for (const ps of accData?.platformSales || []) {
      if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') {
        platformSalesByOrderId.set(ps.matchedOrderId, ps);
      }
    }

    const calcExtraCtx = !finByOrderId
      ? {
          platformConfigs: accData?.platformConfigs || null,
          platformSalesByOrderId,
        }
      : null;

    // جمع‌بندی تسویه‌های v6 (تأییدشده و پیش‌نویس) و تخصیص‌های هر سفارش
    const allSettlements = (accData?.settlements || []).filter((s) => s && !s.deletedAt && s.status !== 'cancelled');
    const confirmedByPlat = new Map();
    const draftByPlat = new Map();
    const settlementsByPlat = new Map();
    const allocatedByOrderId = new Map();
    const lastSettleDateByPlat = new Map();

    for (const st of allSettlements) {
      const pk = normalizeChannelKey(st.platform);
      if (!settlementsByPlat.has(pk)) settlementsByPlat.set(pk, []);
      settlementsByPlat.get(pk).push(st);
      const amt = Money.roundMoney(st.amount || 0);
      if (st.status === 'confirmed') {
        confirmedByPlat.set(pk, (confirmedByPlat.get(pk) || 0) + amt);
        const curLast = lastSettleDateByPlat.get(pk) || '';
        if (st.receivedDate && st.receivedDate > curLast) {
          lastSettleDateByPlat.set(pk, st.receivedDate);
        }
        for (const al of st.allocations || []) {
          if (al?.orderId && Money.roundMoney(al.amount) > 0) {
            allocatedByOrderId.set(al.orderId, (allocatedByOrderId.get(al.orderId) || 0) + Money.roundMoney(al.amount));
          }
        }
      } else if (st.status === 'draft') {
        draftByPlat.set(pk, (draftByPlat.get(pk) || 0) + amt);
      }
    }

    // آماده‌سازی ساختار تفکیکی هر پلتفرم
    const platMap = new Map();
    const ensurePlatBucket = (key) => {
      const k = normalizeChannelKey(key);
      if (!platMap.has(k)) {
        const cfg = (accData?.platformConfigs || []).find((p) => p && !p.deletedAt && normalizeChannelKey(p.key) === k);
        const fallbackLabel = PAYMENT_METHOD_KEYS.find((x) => x.key === k)?.label || k;
        platMap.set(k, {
          platform: k,
          label: cfg?.label || fallbackLabel,
          settleCycle: cfg?.settleCycle || 'weekly',
          defaultAccountId: cfg?.defaultAccountId || resolvePlatformDefaultAccountId(accData, k),
          feeBp: cfg ? getLatestScheduleFeeBp(cfg.feeSchedule, cfg.feeBp) : Number(accData?.settings?.pct?.[k] || 0),
          ordersCount: 0,
          grossOrderSales: 0,
          totalFee: 0,
          netSales: 0,
          confirmedSettled: confirmedByPlat.get(k) || 0,
          legacySettled: 0,
          draftSettled: draftByPlat.get(k) || 0,
          remaining: 0,
          prepaymentFromPlatform: 0,
          lastSettlementDate: lastSettleDateByPlat.get(k) || '',
          nextExpectedSettlementDate: '',
          aging: { d0_7: 0, d8_30: 0, d31_plus: 0, count0_7: 0, count8_30: 0, count31_plus: 0 },
          orders: [],
          settlements: (settlementsByPlat.get(k) || []).sort((a, b) => String(b.receivedDate || '').localeCompare(String(a.receivedDate || ''))),
          totalFeeVariance: 0,
        });
      }
      return platMap.get(k);
    };

    // اطمینان از نمایش همه‌ی پلتفرم‌های اقساطی فعال
    for (const k of installmentKeys) {
      ensurePlatBucket(k);
    }
    for (const k of settlementsByPlat.keys()) {
      ensurePlatBucket(k);
    }

    const addDaysToJalali = (isoDate, deltaDays) => {
      const parsed = Dates.parseJalali(isoDate);
      if (!parsed) return '';
      const [gy, gm, gd] = jalaliToGregorian(parsed.y, parsed.m, parsed.d);
      const dt = new Date(Date.UTC(gy, gm - 1, gd + deltaDays));
      return toJalaliISO(dt);
    };

    const ageCache = new Map();
    const getAgeDays = (dStr) => {
      const key = String(dStr || '');
      let v = ageCache.get(key);
      if (v === undefined) {
        v = Math.max(0, daysBetweenJalali(key, today) ?? 0);
        if (ageCache.size < 10000) ageCache.set(key, v);
      }
      return v;
    };

    for (let i = 0; i < active.length; i += 1) {
      const o = active[i];
      const om = omMap?.[o.id] || EMPTY_ACC_OM;
      const fin = accData.orderFin?.[o.id] || EMPTY_ACC_FIN;
      const r = finByOrderId?.get(o.id) || Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp, calcExtraCtx);
      if (r.cancelled) continue;

      // گام ۳: فقط بیعانه‌های مانده‌دار مشتریان (هرگز سفارش پلتفرمی بدون depositOnly در لیست بدهکاران مشتری نیاید)
      if (r.depositOnly || r.remainingDeposit > 0) {
        deposits.push({
          orderId: o.id,
          code: o.code,
          date: o.date,
          customerName: o.customerName,
          phone: o.phone,
          product: o.product,
          gross: r.gross,
          deposit: r.depositToman,
          paid: r.paidAmount ?? r.depositToman,
          remaining: r.remainingDeposit,
          depositOnly: r.depositOnly,
          paymentStatus: r.paymentStatus,
        });
        if (r.depositOnly) continue;
      }

      if (!installmentKeys.has(r.payKey)) continue;

      const bucket = ensurePlatBucket(r.payKey);
      const matchedSale = platformSalesByOrderId.get(o.id) || null;
      const baseComm = Math.max(0, Money.roundMoney(r.baseCommission ?? r.commission));
      const baseExpectedNet = Math.max(0, r.netSales - baseComm);
      const orderDiscountTotal = Math.max(0, Money.roundMoney((r.platformDiscount || 0) + (r.priorPeriodDiscount || 0)));
      const expectedNet = baseExpectedNet + orderDiscountTotal;
      const ageDays = getAgeDays(o.date);
      const v6Allocated = allocatedByOrderId.get(o.id) || 0;
      const isLegacySettled = fin.settleStatus === 'settled' && v6Allocated === 0;
      const effectiveSettledOnOrder = v6Allocated > 0
        ? v6Allocated
        : isLegacySettled
          ? (Money.roundMoney(fin.settledAmount || 0) > 0 ? Money.roundMoney(fin.settledAmount) : baseExpectedNet)
          : 0;
      const remainingOrderNet = Math.max(0, expectedNet - effectiveSettledOnOrder);
      const orderStatus = remainingOrderNet <= 0 && (isLegacySettled || v6Allocated > 0)
        ? 'settled'
        : effectiveSettledOnOrder > 0
          ? 'partial'
          : 'pending';

      const legacyFeeVar = isLegacySettled && Money.roundMoney(fin.realFee || 0) > 0
        ? Money.roundMoney(fin.realFee) - r.scheduleFee
        : 0;
      const feeVariance = r.realFeeUsed ? r.feeVariance : legacyFeeVar;
      const grossVariance = matchedSale ? Money.roundMoney(matchedSale.grossAmount) - r.netSales : 0;
      const settledCreditRefund = (isLegacySettled || v6Allocated > 0) && orderDiscountTotal > 0
        ? Math.min(remainingOrderNet, orderDiscountTotal)
        : 0;

      const item = {
        orderId: o.id,
        code: o.code,
        date: o.date,
        customerName: o.customerName,
        phone: o.phone || '',
        product: o.product || '',
        payKey: r.payKey,
        platformLabel: bucket.label,
        netSales: r.netSales,
        platformGross: matchedSale ? Money.roundMoney(matchedSale.grossAmount) : r.netSales,
        grossVariance,
        estimatedFee: baseComm - orderDiscountTotal,
        baseFee: baseComm,
        platformDiscount: orderDiscountTotal,
        settledCreditRefund,
        scheduleFee: r.scheduleFee,
        isEstimatedFee: r.isEstimatedFee,
        realFeeUsed: r.realFeeUsed,
        expectedNet,
        allocatedAmount: effectiveSettledOnOrder,
        remainingOrderNet,
        status: orderStatus,
        settledAmount: effectiveSettledOnOrder,
        settledAt: fin.settledAt || '',
        realFee: r.realFeeUsed ? baseComm : Money.roundMoney(fin.realFee || 0),
        feeVariance,
        ageDays,
        platformSaleId: matchedSale?.id || null,
        platformOrderRef: matchedSale?.platformOrderRef || fin.platformOrderRef || '',
      };

      bucket.ordersCount += 1;
      bucket.grossOrderSales += r.netSales;
      bucket.totalFee += baseComm - orderDiscountTotal;
      bucket.platformDiscountsTotal = (bucket.platformDiscountsTotal || 0) + orderDiscountTotal;
      bucket.settledCreditRefundTotal = (bucket.settledCreditRefundTotal || 0) + settledCreditRefund;
      bucket.netSales += expectedNet;
      bucket.totalFeeVariance += feeVariance;
      bucket.orders.push(item);

      if (isLegacySettled) {
        bucket.legacySettled += effectiveSettledOnOrder;
        if (fin.settledAt && fin.settledAt > bucket.lastSettlementDate) {
          bucket.lastSettlementDate = fin.settledAt;
        }
        if (remainingOrderNet > 0) pending.push(item);
        else settled.push(item);
      } else if (orderStatus === 'settled') {
        settled.push(item);
      } else {
        pending.push(item);
        const ageAmt = remainingOrderNet;
        if (ageDays <= 7) {
          aging.d0_7 += ageAmt;
          aging.count0_7 += 1;
          bucket.aging.d0_7 += ageAmt;
          bucket.aging.count0_7 += 1;
        } else if (ageDays <= 30) {
          aging.d8_30 += ageAmt;
          aging.count8_30 += 1;
          bucket.aging.d8_30 += ageAmt;
          bucket.aging.count8_30 += 1;
        } else {
          aging.d31_plus += ageAmt;
          aging.count31_plus += 1;
          bucket.aging.d31_plus += ageAmt;
          bucket.aging.count31_plus += 1;
        }
      }
    }

    // نهایی‌سازی مانده‌ی هر پلتفرم: مجموع خالص فروش‌ها (شامل تخفیف دریافتی) − مجموع تسویه‌های تأییدشده
    const platforms = [];
    for (const b of platMap.values()) {
      const totalConfirmed = b.confirmedSettled + b.legacySettled;
      b.confirmedSettled = totalConfirmed;
      b.remaining = b.netSales - totalConfirmed;
      b.prepaymentFromPlatform = Math.max(0, totalConfirmed - b.netSales);
      b.platformDiscountsTotal = b.platformDiscountsTotal || 0;
      b.settledCreditRefundTotal = b.settledCreditRefundTotal || 0;
      b.orders.sort((a, b2) => String(b2.date || '').localeCompare(String(a.date || '')));

      const cycleDays = b.settleCycle === 'monthly' ? 30 : 7;
      const anchorDate =
        b.lastSettlementDate ||
        (b.orders.length > 0 ? b.orders[b.orders.length - 1].date : '');
      b.nextExpectedSettlementDate = anchorDate && b.remaining > 0 ? addDaysToJalali(anchorDate, cycleDays) : '';
      platforms.push(b);
    }

    const grossOrderSales = platforms.reduce((a, p) => a + p.grossOrderSales, 0);
    const totalFee = platforms.reduce((a, p) => a + p.totalFee, 0);
    const netReceivableFromSales = platforms.reduce((a, p) => a + p.netSales, 0);
    const confirmedSettled = platforms.reduce((a, p) => a + p.confirmedSettled, 0);
    const draftSettled = platforms.reduce((a, p) => a + p.draftSettled, 0);
    const netPlatformBalance = netReceivableFromSales - confirmedSettled;
    const platformRemaining = Math.max(0, netPlatformBalance);
    const customerDepositsTotal = deposits.reduce((a, d) => a + Math.max(0, Money.roundMoney(d.remaining || 0)), 0);
    const totalFeeVariance = platforms.reduce((a, p) => a + p.totalFeeVariance, 0);
    const platformDiscountsTotal = platforms.reduce((a, p) => a + (p.platformDiscountsTotal || 0), 0);
    const settledCreditRefundTotal = platforms.reduce((a, p) => a + (p.settledCreditRefundTotal || 0), 0);

    return {
      // ساختار سه‌بخشی جدید نسخه ۶ (گام ۳، ۴ و ۹)
      platforms,
      customerDeposits: deposits,
      totals: {
        grossOrderSales,
        totalFee,
        netReceivableFromSales,
        confirmedSettled,
        draftSettled,
        platformRemaining,
        netPlatformBalance,
        prepaymentFromPlatforms: Math.max(0, confirmedSettled - netReceivableFromSales),
        customerDepositsTotal,
        totalFeeVariance,
        platformDiscountsTotal,
        settledCreditRefundTotal,
        aging,
      },
      // فیلدهای سازگار با کدها و تست‌های قبلی
      pending: pending.sort((a, b) => b.ageDays - a.ageDays),
      settled: settled.sort((a, b) => String(b.settledAt).localeCompare(String(a.settledAt))),
      deposits,
      aging,
      totalPending: platformRemaining,
      totalFeeVariance,
    };
  },

  computeSupplierLedgers(orders, accData, omMap, _precomputed = null) {
    const activeOrders = _precomputed?.activeOrders ?? (orders || []).filter((o) => o && !o.archived);
    const finByOrderId = _precomputed?.finByOrderId || null;
    const autoBp = _precomputed?.autoApproxBp ?? Calc.computeAutoApproxBuyBp(activeOrders, accData?.orderFin, omMap);
    let supCalcCtx = null;
    if (!finByOrderId) {
      const psByOrderId = new Map();
      for (const ps of accData?.platformSales || []) {
        if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') {
          psByOrderId.set(ps.matchedOrderId, ps);
        }
      }
      supCalcCtx = {
        platformConfigs: accData?.platformConfigs || null,
        platformSalesByOrderId: psByOrderId,
      };
    }
    return SupplierDelivery.computeSupplierLedgersV6(activeOrders, accData, omMap, {
      calcOrderProfitFn: (o, fin, om) =>
        (finByOrderId?.get(o.id)
          || Calc.calculateOrderFinancial(o, accData?.settings || createDefaultSettings(), fin, om, autoBp, supCalcCtx)).profit,
    });
  },

  /** گزارش تعهد باز تأمین‌کنندگان (سفارش داده‌شده و هنوز تحویل‌نگرفته) — گام ۶ */
  computeOpenCommitments(orders, accData, omMap) {
    const ledgers = Reports.computeSupplierLedgers(orders, accData, omMap);
    return SupplierDelivery.computeOpenCommitmentReport(ledgers);
  },

  /** اعلان‌های روزانه‌ی تجمیع‌شده‌ی قابل تسویه شدن با تأمین‌کننده (ایدمپوتنت) — گام ۶ */
  buildDailySupplierNotifications(orders, accData, omMap, opts = {}) {
    return SupplierDelivery.buildDailySupplierDueNotifications(orders, accData, omMap, opts);
  },

  computeAccountBalances(orders, accData, omMap) {
    if (!accData || typeof accData !== 'object') return [];
    const normalized = Array.isArray(accData.cashTxns)
      ? accData
      : migrateAccData(accData, { orders: orders || [], omMap: omMap || {} });
    return computeBalancesFromCashTxns(normalized);
  },

  /**
   * گردش ریز تراکنش‌های حساب‌ها با محاسبه دقیق «موجودی پیش و پس از هر تراکنش» (Running Balance) — گام ۵ بند ۲
   */
  computeCashLedger(accData, { accountId = 'all', sourceType = 'all', fromDate = '', toDate = '', search = '' } = {}) {
    const accounts = (accData?.accounts || []).filter((a) => a && !a.deletedAt);
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const runningByAcc = new Map(accounts.map((a) => [a.id, Money.roundMoney(a.openingBalance || 0)]));

    // مرتب‌سازی صعودی زمانی برای محاسبه‌ی دقیق مانده قبل و بعد هر تراکنش
    const activeTxns = (accData?.cashTxns || [])
      .filter((t) => t && !t.deletedAt && t.status === 'confirmed')
      .map((t, idx) => ({ t, idx }));

    // حذف کلیدهای ایدمپوتنسی تکراری (دفاع در عمق)
    const seen = new Set();
    const deduped = [];
    for (const item of activeTxns) {
      const k = item.t.idempotencyKey || buildCashTxnIdempotencyKey(item.t.source);
      if (k) {
        if (seen.has(k)) continue;
        seen.add(k);
      }
      deduped.push(item);
    }

    deduped.sort((a, b) => {
      const cmp = String(a.t.date || '').localeCompare(String(b.t.date || ''));
      if (cmp !== 0) return cmp;
      const ca = Number(a.t.createdAt || 0);
      const cb = Number(b.t.createdAt || 0);
      if (ca !== cb) return ca - cb;
      return a.idx - b.idx;
    });

    const enriched = [];
    for (const { t } of deduped) {
      if (!accMap.has(t.accountId)) continue;
      const amt = Money.roundMoney(t.amount);
      if (amt <= 0) continue;
      const before = runningByAcc.get(t.accountId) || 0;
      const after = t.direction === 'in' ? before + amt : before - amt;
      runningByAcc.set(t.accountId, after);
      enriched.push({
        ...t,
        accountName: accMap.get(t.accountId)?.name || t.accountId,
        accountKind: accMap.get(t.accountId)?.kind || 'bank',
        sourceType: t.source?.type || 'manual',
        sourceId: t.source?.id || '',
        balanceBefore: before,
        balanceAfter: after,
      });
    }

    const q = normalizePersian(search || '');
    const filtered = enriched
      .filter((row) => {
        if (accountId && accountId !== 'all' && row.accountId !== accountId) return false;
        if (sourceType && sourceType !== 'all' && row.sourceType !== sourceType) return false;
        if ((fromDate || toDate) && !Dates.isDateInRange(row.date, fromDate || '1300/01/01', toDate || '1499/12/30')) {
          return false;
        }
        if (q) {
          const hay = normalizePersian(`${row.accountName} ${row.note || ''} ${row.receiptText || ''} ${row.sourceType} ${row.date}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .reverse(); // جدیدترین بالا

    return {
      rows: filtered,
      totalIn: filtered.reduce((a, r) => a + (r.direction === 'in' ? r.amount : 0), 0),
      totalOut: filtered.reduce((a, r) => a + (r.direction === 'out' ? r.amount : 0), 0),
      netDelta: filtered.reduce((a, r) => a + (r.direction === 'in' ? r.amount : -r.amount), 0),
    };
  },

  /**
   * هشدارهای ایمن دفتر نقدینگی (گام ۵ بند ۳):
   * 1) موجودی منفی حساب
   * 2) تراکنش مشکوک تکراری (همان حساب/جهت/مبلغ/تاریخ/نوع منبع)
   * 3) رسید دارای تصویر یا متن بدون تراکنش تأییدشده‌ی متناظر
   */
  detectCashAnomalies(accData, accountBalances = null) {
    const balances = accountBalances || computeBalancesFromCashTxns(accData || {});
    const anomalies = [];

    // ۱) موجودی منفی
    for (const acc of balances) {
      if (acc.active === false) continue;
      if (acc.computedBalance < 0) {
        anomalies.push({
          kind: 'negative_balance',
          level: 'bad',
          accountId: acc.id,
          text: `موجودی حساب «${acc.name}» منفی است (${faNumber(acc.computedBalance)} تومان).`,
        });
      }
    }

    // ۲) تراکنش دوبار ثبت‌شده‌ی مشکوک
    const activeTxns = (accData?.cashTxns || []).filter((t) => t && !t.deletedAt && t.status === 'confirmed');
    const sigMap = new Map();
    for (const t of activeTxns) {
      const sig = `${t.accountId}|${t.direction}|${Money.roundMoney(t.amount)}|${t.date}|${t.source?.type || 'manual'}`;
      if (!sigMap.has(sig)) sigMap.set(sig, []);
      sigMap.get(sig).push(t);
    }
    for (const group of sigMap.values()) {
      if (group.length >= 2) {
        const sample = group[0];
        const accName = balances.find((b) => b.id === sample.accountId)?.name || sample.accountId;
        anomalies.push({
          kind: 'suspected_duplicate',
          level: 'warn',
          txnIds: group.map((x) => x.id),
          accountId: sample.accountId,
          text: `تراکنش تکراری مشکوک در «${accName}»: ${faNumber(group.length)} بار مبلغ ${faNumber(sample.amount)} تومان در تاریخ ${sample.date}.`,
        });
      }
    }

    // ۳) رسید بدون تراکنش تأییدشده (تسویه پیش‌نویس دارای رسید، یا تسویه/هزینه با رسید بدون cashTxn فعال)
    const activeKeys = new Set(activeTxns.map((t) => t.idempotencyKey || buildCashTxnIdempotencyKey(t.source)));
    for (const st of (accData?.settlements || []).filter((s) => s && !s.deletedAt)) {
      const hasReceipt = Boolean(st.receiptImageId || st.receiptText);
      if (!hasReceipt) continue;
      const key = buildCashTxnIdempotencyKey({ type: 'settlement', id: st.id });
      if (st.status !== 'confirmed' || !activeKeys.has(key)) {
        anomalies.push({
          kind: 'receipt_without_txn',
          level: 'warn',
          entity: 'settlement',
          entityId: st.id,
          text: `رسید تسویه پلتفرم (${st.platform} · ${faNumber(st.amount)} تومان در ${st.receivedDate}) هنوز تراکنش نقدی تأییدشده ندارد.`,
        });
      }
    }
    for (const ex of (accData?.expenses || []).filter((e) => e && !e.deletedAt)) {
      if (!ex.receiptImg) continue;
      const key = buildCashTxnIdempotencyKey({ type: 'expense', id: ex.id });
      if (!activeKeys.has(key)) {
        anomalies.push({
          kind: 'receipt_without_txn',
          level: 'warn',
          entity: 'expense',
          entityId: ex.id,
          text: `رسید هزینه «${ex.note || ex.type}» (${faNumber(ex.amount)} تومان) بدون تراکنش نقدی ثبت شده است.`,
        });
      }
    }

    return anomalies;
  },

  computeReceivableBatches(accData, { startDate = '', endDate = '' } = {}) {
    return computeReceivableBatches(accData, {
      startDate,
      endDate,
      isInRangeFn: Dates.isDateInRange,
    });
  },

  computeCustomerLtv(orders, accData, omMap, cxMap, _precomputed = null) {
    const activeOrders = _precomputed?.activeOrders ?? (orders || []).filter((o) => !o.archived);
    const autoBp = _precomputed?.autoApproxBp ?? Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);
    const map = new Map();

    const finByOrderId = _precomputed?.finByOrderId || null;
    for (const o of activeOrders) {
      const phone = toCanonicalPhone(o.phone) || o.phone || o.customerName;
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id] || {};
      const r = finByOrderId?.get(o.id) || Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp);
      if (r.cancelled || r.depositOnly) continue;
      if (!map.has(phone)) {
        map.set(phone, {
          phone,
          displayPhone: formatDisplayPhone(phone),
          name: o.customerName || 'مشتری',
          orders: 0,
          netSales: 0,
          ordersProfit: 0,
          cxCosts: 0,
        });
      }
      const c = map.get(phone);
      c.orders += 1;
      c.netSales += r.netSales;
      c.ordersProfit += r.profit;
    }

    for (const [phone, cx] of Object.entries(cxMap || {})) {
      const totalCx = (cx.expenses || []).reduce((acc, x) => acc + Money.roundMoney(x.amount), 0);
      if (map.has(phone)) {
        map.get(phone).cxCosts += totalCx;
        if (cx.name) map.get(phone).name = cx.name;
      }
    }

    for (const exp of (accData.expenses || []).filter((x) => !x.deletedAt && x.customerPhone)) {
      const cPhone = toCanonicalPhone(exp.customerPhone);
      if (cPhone && map.has(cPhone)) {
        map.get(cPhone).cxCosts += Money.roundMoney(exp.amount);
      }
    }

    return Array.from(map.values())
      .map((c) => ({ ...c, netLtv: c.ordersProfit - c.cxCosts }))
      .sort((a, b) => b.netLtv - a.netLtv);
  },

  /** تحلیل کوتاه هوشمند + لیست هشدارهای عملیاتی حسابداری (بخش ۴-۱۱ و ۴-۱۳) */
  buildAlertsAndInsights(summary, accData, receivables, ltvList) {
    const today = toJalaliISO();
    const alerts = [];
    const insights = [];

    // ۱. سفارش بدون قیمت خرید بیش از ۳ روز
    const oldMissing = summary.rows.filter(
      (r) => r.missingBuy && (daysBetweenJalali(r.order.date, today) ?? 0) >= 3
    );
    if (oldMissing.length > 0) {
      alerts.push({ level: 'warn', text: `${faNumber(oldMissing.length)} سفارش بیش از ۳ روز است که قیمت خرید ندارند.` });
    }

    // ۲. سفارش‌های زیان‌ده یا حاشیه زیر حداقل مجاز
    const lossOrders = summary.rows.filter((r) => !r.cancelled && !r.depositOnly && r.profit < 0);
    if (lossOrders.length > 0) {
      alerts.push({ level: 'bad', text: `${faNumber(lossOrders.length)} سفارش در این دوره زیان‌ده هستند!` });
    }

    // ۳. مطالبات معوق (> ۱۴ روز)
    const overdueRec = receivables.pending.filter((x) => x.ageDays >= 14);
    if (overdueRec.length > 0) {
      alerts.push({ level: 'warn', text: `${faNumber(overdueRec.length)} مطالبه اقساطی بیش از ۱۴ روز تسویه نشده است.` });
    }

    // ۴. چک نزدیک سررسید (تا ۷ روز آینده)
    const dueCheques = (accData.cheques || []).filter((c) => {
      if (c.deletedAt || c.status !== 'pending') return false;
      const diff = daysBetweenJalali(today, c.due);
      return diff !== null && diff <= 7;
    });
    if (dueCheques.length > 0) {
      alerts.push({ level: 'bad', text: `${faNumber(dueCheques.length)} چک در ۷ روز آینده سررسید دارد.` });
    }

    // ۵. عبور از بودجه ماهانه دسته‌ها
    const budgets = accData.settings.categoryBudgets || {};
    for (const [catKey, limit] of Object.entries(budgets)) {
      const spent = summary.expensesByCategory[catKey] || 0;
      if (limit > 0 && spent > limit) {
        const label = EXPENSE_CATEGORIES.find((c) => c.key === catKey)?.label || catKey;
        alerts.push({ level: 'warn', text: `هزینه «${label}» از بودجه ماهانه عبور کرده است.` });
      }
    }

    // ۶. یادآوری بستن ماه در روزهای پایانی ماه
    const tp = Dates.parseJalali(today);
    if (tp && tp.d >= 27 && !accData.periods?.[tp.ym]?.closedAt) {
      alerts.push({ level: 'info', text: `روزهای پایانی ماه ${faNumber(tp.ym)} است؛ پس از کنترل، ماه را ببندید.` });
    }

    // بینش‌های متنی
    if (summary.netSales > 0) {
      const commShareBp = Math.round((summary.totalCommission / summary.netSales) * 10000);
      const taxShareBp = Math.round(((summary.totalTax + summary.totalVat) / summary.netSales) * 10000);
      insights.push(`سهم کمیسیون پلتفرم‌ها و درگاه ${Money.formatPctFromBp(commShareBp)} و سهم مالیات ${Money.formatPctFromBp(taxShareBp)} از فروش خالص است.`);
    }
    const byCat = Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product));
    if (byCat.length >= 2) {
      const best = [...byCat].sort((a, b) => b.marginBp - a.marginBp)[0];
      const worst = [...byCat].sort((a, b) => a.marginBp - b.marginBp)[0];
      insights.push(`بهترین حاشیه سود: «${best.label}» (${Money.formatPctFromBp(best.marginBp)}) · ضعیف‌ترین: «${worst.label}» (${Money.formatPctFromBp(worst.marginBp)}).`);
    }
    if (lossOrders.length > 0) {
      insights.push(`سفارش‌های زیان‌ده: ${lossOrders.slice(0, 3).map((x) => `#${faOrderCode(x.order.code, x.orderId)}`).join('، ')} نیاز به بررسی قیمت‌گذاری یا هزینه ارسال دارند.`);
    }
    const costHeavyCustomers = (ltvList || []).filter((c) => c.cxCosts > c.ordersProfit && c.cxCosts > 0);
    if (costHeavyCustomers.length > 0) {
      insights.push(`هشدار هزینه مشتری: برای ${faNumber(costHeavyCustomers.length)} مشتری (مثل ${costHeavyCustomers[0].name}) هزینه ما از سود سفارش‌هایش بیشتر شده است.`);
    }
    if (accData?.settings?.minMarginBp && summary.marginBp < accData.settings.minMarginBp && summary.netSales > 0) {
      insights.push(`حاشیه سود نهایی (${Money.formatPctFromBp(summary.marginBp)}) کمتر از حداقل هدف تعیین‌شده (${Money.formatPctFromBp(accData.settings.minMarginBp)}) است.`);
    }

    return { alerts, insights };
  },
});

/* ============================================================================
 * ۹. پشتیبان امضادار (SHA-256) و رمزنگاری اختیاری (AES-GCM)
 * ============================================================================ */

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export const BackupCrypto = Object.freeze({
  async createSignedBackup(accData, password = '') {
    const payload = {
      v: 2,
      exportedAt: new Date().toISOString(),
      data: accData,
    };
    const canonical = JSON.stringify(payload.data);
    const checksum = await sha256Hex(canonical);
    const signed = { ...payload, checksum };

    if (!password) {
      return JSON.stringify(signed, null, 2);
    }

    // رمزنگاری اختیاری AES-GCM با PBKDF2 از WebCrypto
    if (!globalThis.crypto?.subtle) {
      throw new Error('مرورگر در این محیط از رمزنگاری WebCrypto پشتیبانی نمی‌کند.');
    }
    const enc = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      keyMat,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(JSON.stringify(signed)));
    return JSON.stringify(
      {
        v: 2,
        encrypted: true,
        alg: 'AES-GCM',
        kdf: 'PBKDF2-SHA256',
        salt: bytesToB64(salt),
        iv: bytesToB64(iv),
        ciphertext: bytesToB64(new Uint8Array(cipherBuf)),
      },
      null,
      2
    );
  },

  async verifyAndParseBackup(rawJson, password = '') {
    const parsed = safeJsonParse(rawJson, null);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('فایل JSON معتبر نیست.');
    }

    let envelope = parsed;
    if (parsed.encrypted) {
      if (!password) throw new Error('این فایل پشتیبان رمزگذاری شده است؛ گذرواژه را وارد کنید.');
      if (!globalThis.crypto?.subtle) throw new Error('WebCrypto در این محیط فعال نیست.');
      try {
        const enc = new TextEncoder();
        const salt = b64ToBytes(parsed.salt);
        const iv = b64ToBytes(parsed.iv);
        const cipher = b64ToBytes(parsed.ciphertext);
        const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
        const aesKey = await crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
          keyMat,
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt']
        );
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipher);
        envelope = safeJsonParse(new TextDecoder().decode(plainBuf), null);
      } catch {
        throw new Error('گذرواژه نادرست است یا فایل رمزگذاری‌شده آسیب دیده است.');
      }
    }

    if (!envelope || envelope.v !== 2 || !envelope.data || typeof envelope.checksum !== 'string') {
      throw new Error('نسخه یا ساختار فایل پشتیبان حسابداری نامعتبر است.');
    }

    const expectedChecksum = await sha256Hex(JSON.stringify(envelope.data));
    if (expectedChecksum !== envelope.checksum) {
      throw new Error('امضای صحت داده (SHA-256 Checksum) مطابقت ندارد! فایل دستکاری یا خراب شده است.');
    }

    const d = envelope.data;
    if (!d.settings || !Array.isArray(d.expenses) || typeof d.orderFin !== 'object') {
      throw new Error('ساختار داده‌های داخلی فایل پشتیبان ناقص است.');
    }

    return {
      data: migrateAccData(d, { defaultSettings: createDefaultSettings() }),
      exportedAt: envelope.exportedAt,
      preview: {
        schemaVersion: Number(d.schemaVersion || d.settings?.v || 5),
        orderFinCount: Object.keys(d.orderFin || {}).length,
        expensesCount: (d.expenses || []).filter((e) => !e.deletedAt).length,
        suppliersCount: (d.suppliers || []).length,
        chequesCount: (d.cheques || []).length,
        journalCount: (d.journal || []).length,
        periodsCount: Object.keys(d.periods || {}).length,
        platformSalesCount: (d.platformSales || []).filter((x) => !x.deletedAt).length,
        settlementsCount: (d.settlements || []).filter((x) => !x.deletedAt).length,
        cashTxnsCount: (d.cashTxns || []).filter((x) => !x.deletedAt).length,
      },
    };
  },
});

/* ============================================================================
 * ۱۰. خروجی CSV امن ضد تزریق فرمول
 * ============================================================================ */

export function buildSafeCsv(headers, rows) {
  const headLine = headers.map(sanitizeCsvCell).join(',');
  const bodyLines = rows.map((r) => r.map(sanitizeCsvCell).join(','));
  return '\uFEFF' + [headLine, ...bodyLines].join('\r\n');
}

/* ============================================================================
 * ۱۱. مخزن حسابداری با همزمانی نسخه‌ای، قفل دوره، لاگ فقط‌افزودنی و Undo
 * ============================================================================ */

export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class PeriodLockedError extends Error {
  constructor(ym) {
    super(`دوره مالی ${faNumber(ym)} بسته شده است و امکان ویرایش یا حذف ندارد.`);
    this.name = 'PeriodLockedError';
    this.periodKey = ym;
  }
}

export class AccountingRepository {
  #data;
  #listeners = new Set();
  #persistErrorListeners = new Set();
  #lastPersistError = null;
  #undoStack = [];
  version = 0;

  constructor({ fresh = false } = {}) {
    this.#data = fresh ? createSeedAccountingData() : this.#load();
  }

  onPersistError(fn) {
    if (typeof fn !== 'function') return () => {};
    this.#persistErrorListeners.add(fn);
    return () => this.#persistErrorListeners.delete(fn);
  }

  getLastPersistError() {
    return this.#lastPersistError;
  }

  #load() {
    try {
      const raw = localStorage.getItem(ACC_STORAGE_KEY) || localStorage.getItem(ACC_LEGACY_STORAGE_KEY_V5);
      if (!raw) {
        const seed = createBaseAccountingData();
        this.#persist(seed);
        return seed;
      }
      const parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
        const seed = createBaseAccountingData();
        this.#persist(seed);
        return seed;
      }
      const def = createDefaultSettings();
      const migrated = migrateAccData(
        {
          ...createBaseAccountingData(),
          ...parsed,
          settings: {
            ...def,
            ...(parsed.settings || {}),
            pct: { ...def.pct, ...(parsed.settings?.pct || {}) },
            commission: { ...def.commission, ...(parsed.settings?.commission || {}) },
            categoryBudgets: { ...def.categoryBudgets, ...(parsed.settings?.categoryBudgets || {}) },
          },
          audit: Array.isArray(parsed.audit) ? parsed.audit : [],
        },
        { defaultSettings: def }
      );
      if (Number(parsed.schemaVersion || 0) < ACC_SCHEMA_VERSION) {
        this.#persist(migrated);
      }
      return migrated;
    } catch {
      return createBaseAccountingData();
    }
  }

  #persist(d) {
    try {
      localStorage.setItem(ACC_STORAGE_KEY, JSON.stringify(d));
      this.#lastPersistError = null;
    } catch (err) {
      this.#lastPersistError = err || new Error('خطا در ذخیره‌سازی اطلاعات حسابداری (حافظه مرورگر پر است)');
      for (const fn of this.#persistErrorListeners) {
        try { fn(this.#lastPersistError); } catch { /* ignore listener error */ }
      }
    }
  }

  #emit() {
    this.version += 1;
    for (const fn of this.#listeners) fn(this.#data);
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  getData() {
    return this.#data;
  }

  /** دسترسی خواندنی به لاگ ممیزی فقط‌افزودنی */
  getAuditLog() {
    return this.#data.audit.map((x) => Object.freeze({ ...x }));
  }

  #appendAudit({ by, action, entity, entityId, before, after, reason }) {
    const cleanReason = reason ? cleanText(reason, 200) : '';
    this.#data.audit.unshift({
      id: newUuid(),
      at: Date.now(),
      by: cleanText(by || 'کاربر', 60),
      action,
      entity,
      entityId: String(entityId || ''),
      before: before ? JSON.parse(JSON.stringify(before)) : null,
      after: after ? JSON.parse(JSON.stringify(after)) : null,
      ...(cleanReason ? { reason: cleanReason } : {}),
    });
  }

  #pushUndo(label, undoFn, affectedDates = null) {
    const dates = Array.isArray(affectedDates)
      ? affectedDates.map((d) => String(d || '').slice(0, 7)).filter((ym) => ym.length === 7)
      : [];
    this.#undoStack.push({ label, undoFn, affectedYms: dates });
    if (this.#undoStack.length > 20) this.#undoStack.shift();
  }

  #collectClosedYmsDiff(beforeData, afterData) {
    const closedYms = new Set(
      Object.keys(beforeData?.periods || {}).filter((ym) => beforeData.periods[ym]?.closedAt)
    );
    if (!closedYms.size) return null;
    const hitYm = (val) => {
      const ym = String(val || '').slice(0, 7);
      return ym.length === 7 && closedYms.has(ym) ? ym : null;
    };
    const dateFieldsByList = [
      ['expenses', ['date']],
      ['cashTxns', ['date']],
      ['cheques', ['due']],
      ['journal', ['date']],
      ['payments', ['date']],
      ['supplierDeliveries', ['date', 'dueDate']],
      ['supplierCharges', ['date']],
      ['shippingDebts', ['date']],
      ['platformSales', ['saleDate', 'date']],
      ['settlements', ['settledAt', 'date', 'periodEnd']],
      ['discountBatches', ['date', 'appliedAt']],
    ];
    for (const [key, fields] of dateFieldsByList) {
      const bMap = new Map((beforeData?.[key] || []).filter((x) => x && x.id).map((x) => [x.id, x]));
      const aMap = new Map((afterData?.[key] || []).filter((x) => x && x.id).map((x) => [x.id, x]));
      const ids = new Set([...bMap.keys(), ...aMap.keys()]);
      for (const id of ids) {
        const b = bMap.get(id);
        const a = aMap.get(id);
        if (JSON.stringify(b) === JSON.stringify(a)) continue;
        for (const f of fields) {
          const hit = hitYm(b?.[f]) || hitYm(a?.[f]);
          if (hit) return hit;
        }
      }
    }
    const bOf = beforeData?.orderFin || {};
    const aOf = afterData?.orderFin || {};
    const ofIds = new Set([...Object.keys(bOf), ...Object.keys(aOf)]);
    for (const id of ofIds) {
      const b = bOf[id];
      const a = aOf[id];
      if (JSON.stringify(b) === JSON.stringify(a)) continue;
      for (const f of ['buyDate', 'settledAt', 'refundDate', 'returnedToSupplierAt']) {
        const hit = hitYm(b?.[f]) || hitYm(a?.[f]);
        if (hit) return hit;
      }
    }
    return null;
  }

  canUndo() {
    return this.#undoStack.length > 0;
  }

  getLastUndoLabel() {
    return this.#undoStack[this.#undoStack.length - 1]?.label || '';
  }

  undoLast(actor = 'کاربر') {
    const top = this.#undoStack[this.#undoStack.length - 1];
    if (!top) return null;

    // پیش‌بررسی ماه‌های بسته‌ی ثبت‌شده روی خود عملیات (بدون خروج از استک)
    if (Array.isArray(top.affectedYms) && top.affectedYms.length > 0) {
      for (const ym of top.affectedYms) {
        this.assertPeriodOpen(ym);
      }
    }

    const hasClosedPeriod = Object.values(this.#data.periods || {}).some((p) => p?.closedAt);
    const snapshot = hasClosedPeriod ? JSON.parse(JSON.stringify(this.#data)) : null;

    top.undoFn();

    if (snapshot) {
      const blockedYm = this.#collectClosedYmsDiff(snapshot, this.#data);
      if (blockedYm) {
        this.#data = snapshot;
        throw new PeriodLockedError(blockedYm);
      }
    }

    this.#undoStack.pop();
    this.#appendAudit({ by: actor, action: 'undo', entity: 'undo', entityId: '', before: null, after: { label: top.label } });
    this.#persist(this.#data);
    this.#emit();
    return top.label;
  }

  isPeriodClosed(dateOrYm) {
    const ym = String(dateOrYm || '').slice(0, 7);
    return Boolean(this.#data.periods?.[ym]?.closedAt);
  }

  assertPeriodOpen(dateOrYm) {
    const ym = String(dateOrYm || '').slice(0, 7);
    if (this.isPeriodClosed(ym)) {
      throw new PeriodLockedError(ym);
    }
  }

  closePeriod(ym, actor, roleState) {
    if (!hasPermission(roleState, 'acc.close')) throw new Error('مجوز بستن ماه ندارید.');
    if (Dates.ymToInt(ym) === null) throw new Error('ماه انتخاب‌شده معتبر نیست.');
    const before = this.#data.periods[ym] || null;
    this.#data.periods[ym] = { key: ym, closedAt: Date.now(), closedBy: actor, reopenReason: '' };
    this.#appendAudit({ by: actor, action: 'close_period', entity: 'period', entityId: ym, before, after: this.#data.periods[ym] });
    this.#persist(this.#data);
    this.#emit();
  }

  reopenPeriod(ym, reason, actor, roleState) {
    if (!hasPermission(roleState, 'acc.unlock')) {
      throw new Error('فقط سرپرست با مجوز بازکردن دوره (acc.unlock) می‌تواند ماه بسته‌شده را باز کند.');
    }
    const cleanReason = cleanText(reason, 200);
    if (cleanReason.length < 4) {
      throw new Error('برای باز کردن ماه بسته‌شده، ثبت دلیل الزامی است.');
    }
    const before = this.#data.periods[ym] || null;
    this.#data.periods[ym] = { key: ym, closedAt: null, closedBy: '', reopenReason: cleanReason, reopenedAt: Date.now(), reopenedBy: actor };
    this.#appendAudit({ by: actor, action: 'reopen_period', entity: 'period', entityId: ym, before, after: this.#data.periods[ym] });
    this.#persist(this.#data);
    this.#emit();
  }

  /** ذخیره اعداد مالی سفارش با بررسی قفل ماه و تداخل نسخه (Optimistic Concurrency) */
  saveOrderFin(orderId, orderDate, patch, { expectedVersion = null, actor = 'کاربر' } = {}) {
    this.assertPeriodOpen(orderDate);
    const prev = this.#data.orderFin[orderId] || null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این سفارش همزمان از دستگاه یا تب دیگری ویرایش شده است. صفحه را تازه‌سازی کنید تا داده‌ای از بین نرود.');
    }
    const next = normalizeOrderFinV6(orderId, {
      orderId,
      buy: Money.roundMoney(patch.buy ?? prev?.buy ?? 0),
      ship: Money.roundMoney(patch.ship ?? prev?.ship ?? 0),
      pack: Money.roundMoney(patch.pack ?? prev?.pack ?? 0),
      other: Money.roundMoney(patch.other ?? prev?.other ?? 0),
      isGiftZero: Boolean(patch.isGiftZero ?? prev?.isGiftZero ?? false),
      supplierId: cleanText(patch.supplierId ?? prev?.supplierId ?? '', 60),
      buyDate: patch.buyDate ?? prev?.buyDate ?? orderDate,
      supplierPaid: Boolean(patch.supplierPaid ?? prev?.supplierPaid ?? false),
      settleStatus: patch.settleStatus ?? prev?.settleStatus ?? 'pending',
      settledAmount: Money.roundMoney(patch.settledAmount ?? prev?.settledAmount ?? 0),
      settledAt: patch.settledAt ?? prev?.settledAt ?? '',
      realFee: Money.roundMoney(patch.realFee ?? prev?.realFee ?? 0),
      returnReason: cleanText(patch.returnReason ?? prev?.returnReason ?? '', 80),
      payChannel: patch.payChannel ?? prev?.payChannel,
      sourcing: patch.sourcing ?? prev?.sourcing,
      lines: patch.lines !== undefined ? patch.lines : prev?.lines,
      supplierPayableStatus: patch.supplierPayableStatus ?? prev?.supplierPayableStatus,
      supplierDueAt: patch.supplierDueAt ?? prev?.supplierDueAt,
      fulfillmentStatus: patch.fulfillmentStatus ?? prev?.fulfillmentStatus,
      cashAccountId: patch.cashAccountId !== undefined ? cleanText(patch.cashAccountId, 60) : (prev?.cashAccountId || ''),
      cashRefundAmount: patch.cashRefundAmount !== undefined ? Money.roundMoney(patch.cashRefundAmount) : (prev?.cashRefundAmount || 0),
      cashRefundAccountId: patch.cashRefundAccountId !== undefined ? cleanText(patch.cashRefundAccountId, 60) : (prev?.cashRefundAccountId || ''),
      refundDate: patch.refundDate !== undefined ? cleanText(patch.refundDate, 20) : (prev?.refundDate || ''),
      depositReceiptImageId: patch.depositReceiptImageId !== undefined ? cleanText(patch.depositReceiptImageId, 120) : (prev?.depositReceiptImageId || ''),
      depositReceiptText: patch.depositReceiptText !== undefined ? cleanText(patch.depositReceiptText, 500) : (prev?.depositReceiptText || ''),
      returnedToSupplierAt: patch.returnedToSupplierAt !== undefined ? cleanText(patch.returnedToSupplierAt, 20) : (prev?.returnedToSupplierAt || ''),
      platformDiscount: patch.platformDiscount !== undefined ? Math.max(0, Money.roundMoney(patch.platformDiscount)) : Math.max(0, Money.roundMoney(prev?.platformDiscount || 0)),
      priorPeriodDiscount: patch.priorPeriodDiscount !== undefined ? Math.max(0, Money.roundMoney(patch.priorPeriodDiscount)) : Math.max(0, Money.roundMoney(prev?.priorPeriodDiscount || 0)),
      discountBatchIds: Array.isArray(patch.discountBatchIds) ? patch.discountBatchIds : (Array.isArray(prev?.discountBatchIds) ? prev.discountBatchIds : []),
      platformOrderRef: cleanText(patch.platformOrderRef ?? prev?.platformOrderRef ?? '', 80),
      installments: Array.isArray(patch.installments) ? patch.installments : (Array.isArray(prev?.installments) ? prev.installments : undefined),
      version: (prev?.version || 0) + 1,
      updatedAt: Date.now(),
      updatedBy: actor,
    });
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    this.#data.orderFin[orderId] = next;
    this.#pushUndo(
      `ویرایش مالی سفارش #${orderId}`,
      () => {
        if (prevCopy) this.#data.orderFin[orderId] = prevCopy;
        else delete this.#data.orderFin[orderId];
      },
      [orderDate, prevCopy?.buyDate, prevCopy?.settledAt, next?.buyDate, next?.settledAt]
    );
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'orderFin', entityId: orderId, before: prevCopy, after: next });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  /** ثبت یا ویرایش هزینه متفرقه (با همگام‌سازی خودکار و ایدمپوتنت cashTxns) */
  saveExpense(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const parsedDate = Dates.parseJalali(input.date);
    if (!parsedDate) throw new Error('تاریخ شمسی هزینه معتبر نیست.');
    this.assertPeriodOpen(parsedDate.iso);

    const amtCheck = Money.parseToman(input.amount);
    if (!amtCheck.ok || amtCheck.value <= 0) throw new Error(amtCheck.error || 'مبلغ هزینه باید مثبت باشد.');

    const imgCheck = Validator.validateReceiptDataUrl(input.receiptImg);
    if (!imgCheck.ok) throw new Error(imgCheck.error);

    const existingIdx = input.id ? this.#data.expenses.findIndex((e) => e.id === input.id) : -1;
    const prev = existingIdx >= 0 ? this.#data.expenses[existingIdx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این هزینه همزمان در جای دیگری تغییر کرده است.');
    }

    const defaultAccId = resolveChannelAccountId(this.#data, 'expense');
    const record = {
      id: prev?.id || newUuid(),
      type: EXPENSE_CATEGORIES.some((c) => c.key === input.type) ? input.type : 'oth',
      title: cleanText(input.title || input.note, 120),
      amount: amtCheck.value,
      date: parsedDate.iso,
      note: cleanText(input.note || input.title, 220),
      payMethod: Validator.normalizePayMethod(input.payMethod || 'cash'),
      accountId: cleanText(input.accountId || defaultAccId, 60),
      customerPhone: toCanonicalPhone(input.customerPhone) || '',
      orderId: cleanText(input.orderId || '', 60),
      receiptImg: imgCheck.value,
      recur: {
        every: ['none', 'monthly', 'quarterly', 'yearly'].includes(input.recur?.every) ? input.recur.every : 'none',
        until: input.recur?.until && Dates.isValidJalaliDate(input.recur.until) ? Dates.parseJalali(input.recur.until).iso : '',
        skip: Array.isArray(input.recur?.skip) ? input.recur.skip : prev?.recur?.skip || [],
      },
      deletedAt: null,
      version: (prev?.version || 0) + 1,
      updatedAt: Date.now(),
      updatedBy: actor,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    if (existingIdx >= 0) {
      this.#data.expenses[existingIdx] = record;
    } else {
      this.#data.expenses.unshift(record);
    }

    // همگام‌سازی دفتر تراکنش نقدی (ایدمپوتنت بر پایه expense:<id>)
    this.#data.cashTxns = upsertIdempotentCashTxn(
      this.#data.cashTxns,
      {
        accountId: record.accountId,
        direction: 'out',
        amount: record.amount,
        date: record.date,
        source: { type: 'expense', id: record.id },
        note: record.note || record.title || `هزینه ${record.type}`,
        receiptImageId: '',
        receiptText: '',
        status: 'confirmed',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        updatedBy: actor,
        deletedAt: null,
      },
      { updateExisting: true }
    ).list;

    this.#pushUndo(
      prev ? 'ویرایش هزینه' : 'ثبت هزینه جدید',
      () => {
        const i = this.#data.expenses.findIndex((e) => e.id === record.id);
        if (prevCopy && i >= 0) this.#data.expenses[i] = prevCopy;
        else if (!prevCopy && i >= 0) this.#data.expenses.splice(i, 1);
        this.#data.cashTxns = prevTxnsCopy;
      },
      [record.date, prevCopy?.date]
    );
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'expense', entityId: record.id, before: prevCopy, after: record });
    this.#persist(this.#data);
    this.#emit();
    return record;
  }

  /** استثنا کردن یک ماه خاص برای هزینه تکراری */
  skipExpenseMonth(expenseId, ym, actor = 'کاربر') {
    this.assertPeriodOpen(ym);
    const target = this.#data.expenses.find((e) => e.id === expenseId);
    if (!target) return;
    const before = JSON.parse(JSON.stringify(target));
    const set = new Set(target.recur?.skip || []);
    set.add(ym);
    target.recur = { ...(target.recur || { every: 'monthly', until: '' }), skip: Array.from(set) };
    target.version = (target.version || 1) + 1;
    this.#appendAudit({ by: actor, action: 'skip_month', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  /** حذف نرم هزینه (ارسال به سطل بازیافت + همگام‌سازی cashTxns) */
  softDeleteExpense(expenseId, actor = 'کاربر') {
    const target = this.#data.expenses.find((e) => e.id === expenseId && !e.deletedAt);
    if (!target) return;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    const delAt = Date.now();
    target.deletedAt = delAt;
    target.version = (target.version || 1) + 1;
    const linkedTxn = (this.#data.cashTxns || []).find((t) => t.idempotencyKey === `expense:${expenseId}`);
    if (linkedTxn) {
      linkedTxn.deletedAt = delAt;
      linkedTxn.version = (linkedTxn.version || 1) + 1;
    }
    this.#pushUndo(
      'حذف هزینه',
      () => {
        const e = this.#data.expenses.find((x) => x.id === expenseId);
        if (e) e.deletedAt = null;
        const tx = (this.#data.cashTxns || []).find((t) => t.idempotencyKey === `expense:${expenseId}`);
        if (tx) tx.deletedAt = null;
      },
      [target.date, linkedTxn?.date]
    );
    this.#appendAudit({ by: actor, action: 'soft_delete', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  restoreExpense(expenseId, actor = 'کاربر') {
    const target = this.#data.expenses.find((e) => e.id === expenseId && e.deletedAt);
    if (!target) return;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = null;
    target.version = (target.version || 1) + 1;
    const linkedTxn = (this.#data.cashTxns || []).find((t) => t.idempotencyKey === `expense:${expenseId}`);
    if (linkedTxn) {
      linkedTxn.deletedAt = null;
      linkedTxn.version = (linkedTxn.version || 1) + 1;
    }
    this.#appendAudit({ by: actor, action: 'restore', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  /** تسویه گروهی مطالبات پلتفرم اقساطی (تخصیص نسبتی با جمع دقیق) */
  settleBatchOrders(orderIds, { settledTotal, settledAt, realFeeTotal, expectedByOrderId = null, orders = null, actor = 'کاربر' }) {
    const parsed = Dates.parseJalali(settledAt);
    if (!parsed) throw new Error('تاریخ تسویه معتبر نیست.');
    this.assertPeriodOpen(parsed.iso);
    if (!orderIds.length) throw new Error('هیچ سفارشی انتخاب نشده است.');

    const allocateProportional = (total, weights) => {
      const n = weights.length;
      if (n === 0) return [];
      const target = Money.roundMoney(total);
      const weightSum = weights.reduce((s, w) => s + w, 0);
      const normWeights = weightSum > 0 ? weights : weights.map(() => 1);
      const denom = weightSum > 0 ? weightSum : n;
      const raw = normWeights.map((w) => (target * w) / denom);
      const shares = raw.map((v) => Math.trunc(v));
      const remainder = target - shares.reduce((s, v) => s + v, 0);
      if (remainder !== 0) {
        const ranked = raw
          .map((v, i) => ({ i, frac: Math.abs(v - shares[i]) }))
          .sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.i - b.i));
        const step = remainder > 0 ? 1 : -1;
        const count = Math.abs(remainder);
        for (let k = 0; k < count; k += 1) {
          shares[ranked[k % n].i] += step;
        }
      }
      return shares;
    };

    const orderById = Array.isArray(orders) ? new Map(orders.filter((o) => o && o.id).map((o) => [o.id, o])) : null;
    const weights = orderIds.map((id) => {
      if (expectedByOrderId) {
        const rawW = expectedByOrderId instanceof Map ? expectedByOrderId.get(id) : expectedByOrderId[id];
        if (rawW !== undefined && rawW !== null) return Math.max(0, Number(rawW) || 0);
      }
      const ord = orderById?.get(id);
      if (ord) {
        const ow = Number(ord.expectedNet ?? ord.amount ?? ord.amountToman ?? ord.total ?? 0);
        if (ow > 0) return ow;
      }
      const prevFin = this.#data.orderFin[id];
      if (prevFin) {
        const fw = Number(prevFin.expectedNet ?? prevFin.expectedAmount ?? prevFin.netSales ?? prevFin.amount ?? 0);
        if (fw > 0) return fw;
      }
      return 0;
    });

    const settledShares = allocateProportional(settledTotal, weights);
    const feeShares = allocateProportional(realFeeTotal, weights);

    for (let i = 0; i < orderIds.length; i += 1) {
      const id = orderIds[i];
      const prev = this.#data.orderFin[id] || { orderId: id, buy: 0, ship: 0, pack: 0, other: 0, version: 0 };
      const before = JSON.parse(JSON.stringify(prev));
      this.#data.orderFin[id] = {
        ...prev,
        settleStatus: 'settled',
        settledAmount: settledShares[i],
        settledAt: parsed.iso,
        realFee: feeShares[i],
        version: (prev.version || 0) + 1,
        updatedAt: Date.now(),
        updatedBy: actor,
      };
      this.#appendAudit({ by: actor, action: 'settle', entity: 'orderFin', entityId: id, before, after: this.#data.orderFin[id] });
    }
    this.#persist(this.#data);
    this.#emit();
  }

  saveSupplier(input, actor = 'کاربر') {
    const name = cleanSupplierDisplayName(input.name);
    if (!name) throw new Error('نام تأمین‌کننده الزامی است.');
    if (isNonSupplierLabel(name)) {
      throw new Error('«انبار» و «ارسال خودمان» تأمین‌کننده محسوب نمی‌شوند.');
    }
    const key = normalizeSupplierKey(name);
    const dup = (this.#data.suppliers || []).find((s) => {
      if (!s) return false;
      if (input.id && String(s.id) === String(input.id)) return false;
      if (normalizeSupplierKey(s.name) === key) return true;
      return Array.isArray(s.aliases) && s.aliases.some((a) => normalizeSupplierKey(a) === key);
    });
    if (dup && !input.allowDuplicate) {
      throw new Error(
        dup.deletedAt
          ? `تأمین‌کننده «${dup.name}» قبلاً ثبت شده ولی غیرفعال است. می‌توانید آن را دوباره فعال کنید.`
          : `تأمین‌کننده «${dup.name}» قبلاً ثبت شده است.`
      );
    }
    const bal = Money.parseToman(input.openingBalance || 0, { allowNegative: true });
    if (!bal.ok) throw new Error(bal.error);
    const now = Date.now();
    const rec = {
      id: cleanText(input.id || newUuid(), 80),
      name,
      aliases: Array.isArray(input.aliases) ? input.aliases.map(cleanSupplierDisplayName).filter(Boolean) : [],
      phone: cleanText(input.phone, 20),
      openingBalance: bal.value,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    this.#data.suppliers.push(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'supplier', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** ساخت رکورد حسابداری با همان شناسه دایرکتوری و مانده صفر (فقط وقتی مدیر ثبت کند یا سند مالی لازم شود) */
  ensureSupplierAccountFromDirectory(dirEntry, actor = 'کاربر') {
    if (!dirEntry || !dirEntry.name || isNonSupplierLabel(dirEntry.name)) return null;
    const id = cleanText(dirEntry.id || makeDeterministicSupplierId(dirEntry.name), 80);
    const existing = (this.#data.suppliers || []).find((s) => s && String(s.id) === id);
    if (existing) return existing;
    const resolved = resolveSupplier({ supplierId: id, supplier: dirEntry.name }, [], this.#data.suppliers || []);
    if (resolved && resolved.hasAccount) {
      const byRes = (this.#data.suppliers || []).find((s) => s && String(s.id) === resolved.id);
      if (byRes) return byRes;
    }
    return this.saveSupplier(
      { id, name: dirEntry.name, aliases: dirEntry.aliases || [], openingBalance: 0, phone: '' },
      actor
    );
  }

  /** تغییر نام تأمین‌کننده با نگه‌داشتن نام قبلی در aliases و بدون بازنویسی سوابق تاریخی */
  renameSupplier(supplierId, nextRawName, actor = 'کاربر') {
    const id = String(supplierId || '');
    const sup = (this.#data.suppliers || []).find((s) => s && String(s.id) === id);
    if (!sup) throw new Error('تأمین‌کننده در حسابداری پیدا نشد.');
    const nextName = cleanSupplierDisplayName(nextRawName);
    if (!nextName) throw new Error('نام جدید الزامی است.');
    if (isNonSupplierLabel(nextName)) throw new Error('این نام تأمین‌کننده معتبر نیست.');
    const nextKey = normalizeSupplierKey(nextName);
    const dup = (this.#data.suppliers || []).find(
      (s) =>
        s &&
        String(s.id) !== id &&
        (normalizeSupplierKey(s.name) === nextKey ||
          (Array.isArray(s.aliases) && s.aliases.some((a) => normalizeSupplierKey(a) === nextKey)))
    );
    if (dup) throw new Error(`نام «${nextName}» قبلاً برای «${dup.name}» ثبت شده است.`);
    const before = JSON.parse(JSON.stringify(sup));
    const oldName = sup.name;
    const aliases = Array.isArray(sup.aliases) ? [...sup.aliases] : [];
    if (normalizeSupplierKey(oldName) !== nextKey && !aliases.some((a) => normalizeSupplierKey(a) === normalizeSupplierKey(oldName))) {
      aliases.push(oldName);
    }
    sup.name = nextName;
    sup.aliases = aliases.filter((a) => normalizeSupplierKey(a) !== nextKey);
    sup.updatedAt = Date.now();
    sup.version = (sup.version || 1) + 1;
    this.#appendAudit({ by: actor, action: 'rename', entity: 'supplier', entityId: sup.id, before, after: sup });
    this.#persist(this.#data);
    this.#emit();
    return sup;
  }

  /** فعال/غیرفعال‌سازی نرم تأمین‌کننده بدون حذف سوابق قبلی */
  setSupplierActive(supplierId, active, actor = 'کاربر') {
    const id = String(supplierId || '');
    const sup = (this.#data.suppliers || []).find((s) => s && String(s.id) === id);
    if (!sup) throw new Error('تأمین‌کننده در حسابداری پیدا نشد.');
    const before = JSON.parse(JSON.stringify(sup));
    const now = Date.now();
    sup.deletedAt = active ? null : now;
    sup.updatedAt = now;
    sup.version = (sup.version || 1) + 1;
    this.#appendAudit({
      by: actor,
      action: active ? 'restore' : 'deactivate',
      entity: 'supplier',
      entityId: sup.id,
      before,
      after: sup,
    });
    this.#persist(this.#data);
    this.#emit();
    return sup;
  }

  #collectPaymentTouchedOrderIds(payment) {
    const touched = new Set();
    if (!payment || !Array.isArray(payment.allocations)) return touched;
    const activeDeliveries = (this.#data.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
    const delivsById = new Map(activeDeliveries.map((d) => [d.id, d]));
    for (const al of payment.allocations) {
      if (al?.orderId) touched.add(al.orderId);
      if (al?.deliveryId) {
        const deliv = delivsById.get(al.deliveryId);
        for (const dl of deliv?.lines || []) if (dl?.orderId) touched.add(dl.orderId);
        for (const oid of deliv?.orderIds || []) if (oid) touched.add(oid);
      }
    }
    return touched;
  }

  #recalcSupplierOrderPayableStates(orderIds) {
    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') return;
    const targets = orderIds instanceof Set ? orderIds : new Set(Array.from(orderIds || []).filter(Boolean));
    if (targets.size === 0) return;

    const activeDeliveries = (this.#data.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
    const delivsById = new Map(activeDeliveries.map((d) => [d.id, d]));
    const activeSupplierPayments = (this.#data.payments || []).filter((p) => p && !p.deletedAt && p.kind === 'supplier');

    const paidByOrder = new Map();
    for (const p of activeSupplierPayments) {
      for (const al of p.allocations || []) {
        const amt = Math.max(0, Money.roundMoney(al?.amount || 0));
        if (amt <= 0) continue;
        if (al.orderId) {
          paidByOrder.set(al.orderId, (paidByOrder.get(al.orderId) || 0) + amt);
        } else if (al.deliveryId) {
          const deliv = delivsById.get(al.deliveryId);
          if (!deliv) continue;
          const dLines = Array.isArray(deliv.lines) ? deliv.lines : [];
          if (dLines.length) {
            const totalW = dLines.reduce(
              (a, l) => a + Math.max(0, Money.roundMoney(l.payableAmount ?? l.recordedAmount ?? 0)),
              0
            );
            let rem = amt;
            dLines.forEach((dl, idx) => {
              if (!dl?.orderId) return;
              let share;
              if (idx === dLines.length - 1) share = Math.max(0, rem);
              else if (totalW > 0) {
                share = Math.floor(
                  (amt * Math.max(0, Money.roundMoney(dl.payableAmount ?? dl.recordedAmount ?? 0))) / totalW
                );
              } else {
                share = Math.floor(amt / dLines.length);
              }
              rem -= share;
              if (share > 0) paidByOrder.set(dl.orderId, (paidByOrder.get(dl.orderId) || 0) + share);
            });
          } else if (Array.isArray(deliv.orderIds) && deliv.orderIds.length) {
            const each = Math.floor(amt / deliv.orderIds.length);
            let rem = amt;
            deliv.orderIds.forEach((oid, idx) => {
              const share = idx === deliv.orderIds.length - 1 ? Math.max(0, rem) : each;
              rem -= share;
              if (share > 0) paidByOrder.set(oid, (paidByOrder.get(oid) || 0) + share);
            });
          }
        }
      }
    }

    const delivOrderIds = new Set();
    for (const d of activeDeliveries) {
      for (const dl of d.lines || []) if (dl?.orderId) delivOrderIds.add(dl.orderId);
      for (const oid of d.orderIds || []) if (oid) delivOrderIds.add(oid);
    }

    const ctxHelpers = getAccountingContextHelpers();
    const omMap = ctxHelpers.omMap || {};

    for (const oid of targets) {
      const fin = this.#data.orderFin[oid];
      if (!fin) continue;
      const om = omMap[oid] || {};
      const wasDue = Boolean(
        fin.hadDueTrigger ||
        fin.lastDueBarcode ||
        fin.supplierDueAt ||
        delivOrderIds.has(oid) ||
        fin.supplierPayableStatus === 'due'
      );
      if (wasDue) fin.hadDueTrigger = true;

      const lines = SupplierDelivery.computeOrderLinesDeliveryState({ id: oid }, fin, activeDeliveries, om);
      const netPayable = lines
        .filter((l) => !l.isWarehouse)
        .reduce(
          (a, l) => a + Math.max(0, l.netDueAmount > 0 ? l.netDueAmount : l.orderedAmount - l.returnedAfterDeliveryAmount),
          0
        );

      const paidAmt = paidByOrder.get(oid) || 0;
      const isFullyPaid = netPayable > 0 ? paidAmt >= netPayable : false;
      const hasDueTrigger = Boolean(wasDue);
      fin.supplierPaidAmount = paidAmt;
      fin.supplierPaid = isFullyPaid;
      fin.supplierPayableStatus = isFullyPaid ? 'paid' : hasDueTrigger ? 'due' : 'not_due';
      fin.version = (fin.version || 0) + 1;
      fin.updatedAt = Date.now();
    }
  }

  addPayment(input, actor = 'کاربر') {
    const parsed = Dates.parseJalali(input.date);
    if (!parsed) throw new Error('تاریخ پرداخت معتبر نیست.');
    this.assertPeriodOpen(parsed.iso);
    const amt = Money.parseToman(input.amount);
    if (!amt.ok || amt.value <= 0) throw new Error(amt.error || 'مبلغ پرداخت باید مثبت باشد.');
    const kind = input.kind || 'supplier'; // supplier | supplier_refund | owner_draw | owner_invest | transfer | petty
    const defaultAccId = resolveChannelAccountId(this.#data, kind === 'supplier' ? 'supplier' : 'cash');

    // پخش مرتب تخصیص‌ها تا هرگز از مبلغ واقعی پرداخت بیشتر ثبت نشود
    const rawAllocs = Array.isArray(input.allocations) ? input.allocations : [];
    const safeAllocs = [];
    let remAlloc = amt.value;
    for (const al of rawAllocs) {
      if (remAlloc <= 0) break;
      if (!al || (!al.orderId && !al.deliveryId && !al.postagePayableId)) continue;
      const rawVal = Math.max(0, Money.roundMoney(al.amount || 0));
      const take = rawVal > 0 ? Math.min(remAlloc, rawVal) : 0;
      if (take <= 0) continue;
      remAlloc -= take;
      safeAllocs.push({
        ...(al.deliveryId ? { deliveryId: cleanText(al.deliveryId, 80) } : {}),
        ...(al.postagePayableId ? { postagePayableId: cleanText(al.postagePayableId, 80) } : {}),
        ...(al.orderId ? { orderId: cleanText(al.orderId, 80) } : {}),
        ...(al.lineId ? { lineId: cleanText(al.lineId, 80) } : {}),
        amount: take,
      });
    }

    const rec = {
      id: newUuid(),
      kind,
      from: cleanText(kind === 'supplier_refund' ? '' : (input.from || defaultAccId), 60),
      to: cleanText(kind === 'supplier_refund' ? (input.to || defaultAccId) : (input.to || ''), 60),
      supplierId: cleanText(input.supplierId || '', 60),
      amount: amt.value,
      date: parsed.iso,
      method: cleanText(input.method || 'کارت‌به‌کارت', 40),
      note: cleanText(input.note, 180),
      receiptImageId: cleanText(input.receiptImageId || '', 120),
      receiptText: cleanText(input.receiptText || '', 500),
      allocations: safeAllocs,
      deletedAt: null,
      version: 1,
    };
    this.#data.payments.unshift(rec);
    const touchedOrders = this.#collectPaymentTouchedOrderIds(rec);
    if (rec.kind === 'supplier' && touchedOrders.size > 0) {
      this.#recalcSupplierOrderPayableStates(touchedOrders);
    }

    // ثبت خودکار و ایدمپوتنت تراکنش نقدی در cashTxns
    const now = Date.now();
    if (rec.kind === 'transfer') {
      if (rec.from) {
        this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
          accountId: rec.from,
          direction: 'out',
          amount: rec.amount,
          date: rec.date,
          source: { type: 'transfer', id: `${rec.id}:out` },
          note: rec.note || 'انتقال بین حساب‌ها (خروج)',
          receiptImageId: rec.receiptImageId,
          receiptText: rec.receiptText,
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        }).list;
      }
      const toAcc = rec.to || defaultAccId;
      if (toAcc) {
        this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
          accountId: toAcc,
          direction: 'in',
          amount: rec.amount,
          date: rec.date,
          source: { type: 'transfer', id: `${rec.id}:in` },
          note: rec.note || 'انتقال بین حساب‌ها (ورود)',
          receiptImageId: rec.receiptImageId,
          receiptText: rec.receiptText,
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        }).list;
      }
    } else if (rec.kind === 'owner_invest') {
      this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
        accountId: rec.to || defaultAccId,
        direction: 'in',
        amount: rec.amount,
        date: rec.date,
        source: { type: 'owner', id: rec.id },
        note: rec.note || 'آورده مالک',
        receiptImageId: rec.receiptImageId,
        receiptText: rec.receiptText,
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    } else if (rec.kind === 'supplier_refund') {
      this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
        accountId: rec.to || defaultAccId,
        direction: 'in',
        amount: rec.amount,
        date: rec.date,
        source: { type: 'supplier_refund', id: rec.id },
        note: rec.note || 'دریافت وجه از تأمین‌کننده',
        receiptImageId: rec.receiptImageId,
        receiptText: rec.receiptText,
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    } else {
      this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
        accountId: rec.from || defaultAccId,
        direction: 'out',
        amount: rec.amount,
        date: rec.date,
        source: { type: rec.kind === 'supplier' ? 'supplier_payment' : 'owner', id: rec.id },
        note: rec.note || (rec.kind === 'supplier' ? 'پرداخت به تأمین‌کننده' : 'برداشت'),
        receiptImageId: rec.receiptImageId,
        receiptText: rec.receiptText,
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    }

    this.#appendAudit({ by: actor, action: 'create', entity: 'payment', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** حذف نرم پرداخت/انتقال و برگشت دقیق تراکنش‌های نقدی مرتبط + بازمحاسبه وضعیت سفارش‌های تأمین‌کننده (گام ۵ / مرحله ۲) */
  softDeletePayment(paymentId, actor = 'کاربر') {
    const p = (this.#data.payments || []).find((x) => x.id === paymentId && !x.deletedAt);
    if (!p) return null;
    this.assertPeriodOpen(p.date);
    const before = JSON.parse(JSON.stringify(p));
    const prevTxns = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const touchedOrders = this.#collectPaymentTouchedOrderIds(p);
    const prevOrderFinSnap = {};
    for (const oid of touchedOrders) {
      if (this.#data.orderFin?.[oid]) {
        prevOrderFinSnap[oid] = JSON.parse(JSON.stringify(this.#data.orderFin[oid]));
      }
    }

    const now = Date.now();
    p.deletedAt = now;
    p.version = (p.version || 1) + 1;
    const keys = new Set(
      p.kind === 'transfer'
        ? [`transfer:${p.id}:out`, `transfer:${p.id}:in`]
        : [
            p.kind === 'supplier'
              ? `supplier_payment:${p.id}`
              : p.kind === 'supplier_refund'
                ? `supplier_refund:${p.id}`
                : `owner:${p.id}`,
          ]
    );
    for (const t of this.#data.cashTxns || []) {
      const k = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
      if (keys.has(k) && !t.deletedAt) {
        t.deletedAt = now;
        t.status = 'reversed';
        t.version = (t.version || 1) + 1;
      }
    }
    if (p.kind === 'supplier' && touchedOrders.size > 0) {
      this.#recalcSupplierOrderPayableStates(touchedOrders);
    }
    this.#pushUndo('حذف پرداخت / انتقال', () => {
      Object.assign(p, before);
      this.#data.cashTxns = prevTxns;
      for (const [oid, prevFin] of Object.entries(prevOrderFinSnap)) {
        this.#data.orderFin[oid] = prevFin;
      }
      if (p.kind === 'supplier' && touchedOrders.size > 0) {
        this.#recalcSupplierOrderPayableStates(touchedOrders);
      }
    });
    this.#appendAudit({ by: actor, action: 'soft_delete', entity: 'payment', entityId: p.id, before, after: p });
    this.#persist(this.#data);
    this.#emit();
    return p;
  }

  restorePayment(paymentId, actor = 'کاربر') {
    const p = (this.#data.payments || []).find((x) => x.id === paymentId && x.deletedAt);
    if (!p) return null;
    this.assertPeriodOpen(p.date);
    const before = JSON.parse(JSON.stringify(p));
    p.deletedAt = null;
    p.version = (p.version || 1) + 1;
    const keys = new Set(
      p.kind === 'transfer'
        ? [`transfer:${p.id}:out`, `transfer:${p.id}:in`]
        : [
            p.kind === 'supplier'
              ? `supplier_payment:${p.id}`
              : p.kind === 'supplier_refund'
                ? `supplier_refund:${p.id}`
                : `owner:${p.id}`,
          ]
    );
    for (const t of this.#data.cashTxns || []) {
      const k = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
      if (keys.has(k) && t.deletedAt) {
        t.deletedAt = null;
        t.status = 'confirmed';
        t.version = (t.version || 1) + 1;
      }
    }
    if (p.kind === 'supplier') {
      const touchedOrders = this.#collectPaymentTouchedOrderIds(p);
      if (touchedOrders.size > 0) this.#recalcSupplierOrderPayableStates(touchedOrders);
    }
    this.#appendAudit({ by: actor, action: 'restore', entity: 'payment', entityId: p.id, before, after: p });
    this.#persist(this.#data);
    this.#emit();
    return p;
  }

  saveAccount(input, optsOrActor = 'کاربر') {
    const opts = typeof optsOrActor === 'object' && optsOrActor !== null
      ? optsOrActor
      : { actor: optsOrActor };
    const actor = cleanText(opts.actor || 'کاربر', 60);
    const expectedVersion = opts.expectedVersion ?? null;

    const name = cleanText(input?.name, 70);
    if (!name) throw new Error('نام حساب الزامی است.');
    const bal = validateStrictIntToman(input?.openingBalance ?? 0, {
      allowZero: true,
      allowNegative: true,
      fieldLabel: 'مانده اولیه حساب',
    });
    if (!bal.ok) throw new Error(bal.error);

    const rawOpenDate = cleanText(input?.openingDate || '', 20);
    let openingDate = '';
    if (rawOpenDate) {
      const parsedOpen = Dates.parseJalali(rawOpenDate);
      if (!parsedOpen) throw new Error('تاریخ افتتاح/مانده اولیه حساب معتبر نیست.');
      openingDate = parsedOpen.iso;
    } else {
      openingDate = toJalaliISO();
    }

    const existingIdx = input?.id ? this.#data.accounts.findIndex((a) => a.id === input.id) : -1;
    const prev = existingIdx >= 0 ? this.#data.accounts[existingIdx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این حساب همزمان در جای دیگری ویرایش شده است.');
    }

    const now = Date.now();
    const kind = ACCOUNT_KINDS.includes(input?.kind) ? input.kind : (prev?.kind || 'bank');
    const rec = {
      id: prev?.id || newUuid(),
      name,
      kind,
      bankName: cleanText(input?.bankName ?? prev?.bankName ?? '', 50),
      last4: Validator.extractLast4Card(input?.last4 ?? prev?.last4 ?? ''),
      ownerName: cleanText(input?.ownerName ?? prev?.ownerName ?? '', 70),
      openingBalance: bal.value,
      openingDate: openingDate || prev?.openingDate || toJalaliISO(),
      currency: 'toman',
      active: input?.active !== undefined ? Boolean(input.active) : (prev ? prev.active !== false : true),
      sortOrder: Number.isFinite(Number(input?.sortOrder))
        ? Math.trunc(Number(input.sortOrder))
        : (prev?.sortOrder ?? (this.#data.accounts.length + 1) * 10),
      note: cleanText(input?.note ?? prev?.note ?? '', 200),
      reconciledBalance: prev?.reconciledBalance ?? null,
      reconciledAt: prev?.reconciledAt || '',
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: actor,
      deletedAt: null,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (existingIdx >= 0) this.#data.accounts[existingIdx] = rec;
    else this.#data.accounts.push(rec);

    this.#pushUndo(prev ? `ویرایش حساب ${rec.name}` : `افزودن حساب ${rec.name}`, () => {
      const i = this.#data.accounts.findIndex((a) => a.id === rec.id);
      if (prevCopy && i >= 0) this.#data.accounts[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.accounts.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'account', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** بررسی وجود تراکنش ثبت‌شده روی یک حساب برای جلوگیری از حذف حساب دارای سابقه */
  accountHasTransactions(accountId) {
    const hasTxn = (this.#data.cashTxns || []).some((t) => t && !t.deletedAt && t.accountId === accountId);
    if (hasTxn) return true;
    const hasPay = (this.#data.payments || []).some((p) => p && !p.deletedAt && (p.from === accountId || p.to === accountId));
    if (hasPay) return true;
    const hasExp = (this.#data.expenses || []).some((e) => e && !e.deletedAt && e.accountId === accountId);
    return hasExp;
  }

  /** غیرفعال‌سازی یا حذف امن حساب (اگر تراکنش دارد فقط غیرفعال می‌شود + امکان انتقال مانده به حساب دیگر) */
  deactivateAccount(accountId, { transferToAccountId = '', hardDeleteIfEmpty = false, actor = 'کاربر' } = {}) {
    const acc = this.#data.accounts.find((a) => a.id === accountId && !a.deletedAt);
    if (!acc) throw new Error('حساب یافت نشد.');

    const hasTxns = this.accountHasTransactions(accountId);
    const balances = computeBalancesFromCashTxns(this.#data);
    const currentBal = balances.find((b) => b.id === accountId)?.computedBalance ?? 0;

    if (transferToAccountId && currentBal > 0) {
      if (transferToAccountId === accountId) {
        throw new Error('حساب مقصد انتقال نمی‌تواند همان حساب باشد.');
      }
      const dst = this.#data.accounts.find((a) => a.id === transferToAccountId && !a.deletedAt && a.active !== false);
      if (!dst) throw new Error('حساب مقصد انتقال یافت نشد یا غیرفعال است.');
      this.addPayment(
        {
          kind: 'transfer',
          from: accountId,
          to: transferToAccountId,
          amount: currentBal,
          date: toJalaliISO(),
          method: 'انتقال مانده پیش از غیرفعال‌سازی',
          note: `انتقال خودکار مانده حساب «${acc.name}» به «${dst.name}»`,
        },
        actor
      );
    }

    const before = JSON.parse(JSON.stringify(acc));
    const now = Date.now();
    const canDelete = hardDeleteIfEmpty && !hasTxns && !this.accountHasTransactions(accountId);
    if (canDelete) {
      acc.deletedAt = now;
      acc.active = false;
    } else {
      acc.active = false;
    }
    acc.version = (acc.version || 1) + 1;
    acc.updatedAt = now;
    acc.updatedBy = cleanText(actor, 60);

    // اگر این حساب در defaultAccounts بود، به یک حساب فعال دیگر هدایت شود
    const fallbackActive = resolveDefaultAccountId(this.#data, 'bank');
    if (this.#data.settings?.defaultAccounts) {
      for (const ch of Object.keys(this.#data.settings.defaultAccounts)) {
        if (this.#data.settings.defaultAccounts[ch] === accountId) {
          this.#data.settings.defaultAccounts[ch] = transferToAccountId || fallbackActive;
        }
      }
    }

    this.#pushUndo(canDelete ? `حذف حساب ${acc.name}` : `غیرفعال‌سازی حساب ${acc.name}`, () => {
      Object.assign(acc, before);
    });
    this.#appendAudit({
      by: actor,
      action: canDelete ? 'soft_delete' : 'deactivate',
      entity: 'account',
      entityId: accountId,
      before,
      after: acc,
    });
    this.#persist(this.#data);
    this.#emit();
    return { account: acc, deleted: canDelete, transferredAmount: transferToAccountId && currentBal > 0 ? currentBal : 0 };
  }

  reactivateAccount(accountId, actor = 'کاربر') {
    const acc = this.#data.accounts.find((a) => a.id === accountId && !a.deletedAt);
    if (!acc) throw new Error('حساب یافت نشد.');
    const before = JSON.parse(JSON.stringify(acc));
    acc.active = true;
    acc.version = (acc.version || 1) + 1;
    acc.updatedAt = Date.now();
    acc.updatedBy = cleanText(actor, 60);
    this.#appendAudit({ by: actor, action: 'reactivate', entity: 'account', entityId: accountId, before, after: acc });
    this.#persist(this.#data);
    this.#emit();
    return acc;
  }

  reconcileAccount(accountId, actualBalance, actor = 'کاربر') {
    const acc = this.#data.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('حساب یافت نشد.');
    const parsed = Money.parseToman(actualBalance, { allowNegative: true });
    if (!parsed.ok) throw new Error(parsed.error);
    const before = JSON.parse(JSON.stringify(acc));
    acc.reconciledBalance = parsed.value;
    acc.reconciledAt = toJalaliISO();
    this.#appendAudit({ by: actor, action: 'reconcile', entity: 'account', entityId: accountId, before, after: acc });
    this.#persist(this.#data);
    this.#emit();
  }

  saveCheque(input, actor = 'کاربر') {
    const parsed = Dates.parseJalali(input.due);
    if (!parsed) throw new Error('تاریخ سررسید چک معتبر نیست.');
    const amt = Money.parseToman(input.amount);
    if (!amt.ok || amt.value <= 0) throw new Error(amt.error || 'مبلغ چک باید مثبت باشد.');
    const status = ['pending', 'cleared', 'bounced'].includes(input.status) ? input.status : 'pending';
    if (status === 'cleared') {
      this.assertPeriodOpen(parsed.iso);
    }
    const rec = {
      id: newUuid(),
      dir: input.dir === 'in' ? 'in' : 'out',
      no: cleanText(input.no, 30),
      bank: cleanText(input.bank, 50),
      amount: amt.value,
      due: parsed.iso,
      status,
      partyName: cleanText(input.partyName, 80),
      accountId: cleanText(input.accountId || resolveDefaultAccountId(this.#data, 'bank'), 60),
      note: cleanText(input.note, 150),
      deletedAt: null,
      version: 1,
    };
    this.#data.cheques.unshift(rec);
    if (rec.status === 'cleared') {
      const now = Date.now();
      this.#data.cashTxns = upsertIdempotentCashTxn(
        this.#data.cashTxns,
        {
          accountId: rec.accountId,
          direction: rec.dir === 'in' ? 'in' : 'out',
          amount: rec.amount,
          date: rec.due,
          source: { type: 'cheque', id: rec.id },
          note: `وصول چک ${rec.no || ''} (${rec.partyName || ''})`.trim(),
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        },
        { updateExisting: true }
      ).list;
    }
    this.#appendAudit({ by: actor, action: 'create', entity: 'cheque', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  updateChequeStatus(chequeId, status, optsOrActor = 'کاربر') {
    const ch = this.#data.cheques.find((c) => c.id === chequeId && !c.deletedAt);
    if (!ch) return;
    const opts = typeof optsOrActor === 'object' && optsOrActor !== null ? optsOrActor : { actor: optsOrActor };
    const actor = cleanText(opts.actor || 'کاربر', 60);
    const idemKey = buildCashTxnIdempotencyKey({ type: 'cheque', id: ch.id });
    const existingActiveTxns = (this.#data.cashTxns || []).filter((t) => {
      const k = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
      return k === idemKey && !t.deletedAt;
    });
    for (const t of existingActiveTxns) {
      if (t.date) this.assertPeriodOpen(t.date);
    }
    const clearDate = status === 'cleared'
      ? (Dates.parseJalali(opts.clearedAt || ch.due)?.iso || toJalaliISO())
      : null;
    if (status === 'cleared') {
      this.assertPeriodOpen(clearDate);
    } else if (existingActiveTxns.length === 0 && ch.due) {
      this.assertPeriodOpen(ch.due);
    }

    const before = JSON.parse(JSON.stringify(ch));
    const prevTxns = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const now = Date.now();
    ch.status = status;
    if (opts.accountId) ch.accountId = cleanText(opts.accountId, 60);
    ch.version = (ch.version || 1) + 1;

    if (status === 'cleared') {
      const targetAcc = ch.accountId || resolveDefaultAccountId(this.#data, 'bank');
      this.#data.cashTxns = upsertIdempotentCashTxn(
        this.#data.cashTxns,
        {
          accountId: targetAcc,
          direction: ch.dir === 'in' ? 'in' : 'out',
          amount: ch.amount,
          date: clearDate,
          source: { type: 'cheque', id: ch.id },
          note: `وصول چک ${ch.no || ''} (${ch.partyName || ''})`.trim(),
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        },
        { updateExisting: true }
      ).list;
    } else {
      // اگر چک برگشت خورد یا دوباره در جریان شد، تراکنش وصول آن برگشت می‌خورد
      for (const t of this.#data.cashTxns || []) {
        const k = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
        if (k === idemKey && !t.deletedAt) {
          t.deletedAt = now;
          t.status = 'reversed';
          t.version = (t.version || 1) + 1;
        }
      }
    }

    const affectedDates = [
      ...existingActiveTxns.map((t) => t.date),
      clearDate || ch.due,
    ].filter(Boolean);
    this.#pushUndo(
      'تغییر وضعیت چک',
      () => {
        const cur = this.#data.cheques.find((c) => c.id === chequeId);
        if (cur) Object.assign(cur, before);
        this.#data.cashTxns = prevTxns;
      },
      affectedDates
    );
    this.#appendAudit({ by: actor, action: 'status_change', entity: 'cheque', entityId: chequeId, before, after: ch });
    this.#persist(this.#data);
    this.#emit();
  }

  addManualJournal(entry, actor = 'کاربر') {
    const check = Ledger.validateEntry(entry);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(entry.date);
    const rec = {
      id: newUuid(),
      date: Dates.parseJalali(entry.date).iso,
      desc: cleanText(entry.desc || 'سند دستی حسابداری', 200),
      lines: entry.lines.map((l) => ({
        account: l.account,
        debit: Money.roundMoney(l.debit || 0),
        credit: Money.roundMoney(l.credit || 0),
      })),
      auto: false,
      ref: { type: 'manual', id: '' },
      createdBy: actor,
      deletedAt: null,
      version: 1,
    };
    this.#data.journal.unshift(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'journal', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  adjustInventory(itemInput, actor = 'کاربر') {
    const name = cleanText(itemInput.name, 80);
    if (!name) throw new Error('نام کالا الزامی است.');
    const delta = Math.trunc(Number(toLatinDigits(String(itemInput.qtyDelta ?? 0))) || 0);
    const unitCost = Money.parseToman(itemInput.unitCost || 0);
    if (!unitCost.ok) throw new Error(unitCost.error);

    let item = this.#data.inventory.find((x) => x.id === itemInput.id || (x.sku && x.sku === itemInput.sku));
    const before = item ? JSON.parse(JSON.stringify(item)) : null;
    if (!item) {
      item = {
        id: newUuid(),
        sku: cleanText(itemInput.sku || `SKU-${Math.floor(1000 + Math.random() * 9000)}`, 30),
        name,
        color: cleanText(itemInput.color, 30),
        size: cleanText(itemInput.size, 20),
        qty: Math.max(0, delta),
        avgCost: unitCost.value,
        minQty: Math.max(0, Number(itemInput.minQty) || 2),
        lastMovedDate: toJalaliISO(),
        version: 1,
      };
      this.#data.inventory.unshift(item);
    } else {
      // محاسبه میانگین موزون هنگام ورود خرید جدید
      if (delta > 0 && unitCost.value > 0) {
        const prevVal = item.qty * item.avgCost;
        const addVal = delta * unitCost.value;
        const nextQty = item.qty + delta;
        item.avgCost = nextQty > 0 ? Money.roundMoney((prevVal + addVal) / nextQty) : item.avgCost;
        item.qty = nextQty;
      } else {
        item.qty = Math.max(0, item.qty + delta);
      }
      item.lastMovedDate = toJalaliISO();
      item.version = (item.version || 1) + 1;
    }
    this.#appendAudit({ by: actor, action: before ? 'adjust' : 'create', entity: 'inventory', entityId: item.id, before, after: item });
    this.#persist(this.#data);
    this.#emit();
    return item;
  }

  updateSettings(patch, actor = 'کاربر') {
    const before = JSON.parse(JSON.stringify(this.#data.settings));
    const nextDefaultAccounts = {
      ...(this.#data.settings.defaultAccounts || {}),
      ...(patch.defaultAccounts || {}),
    };
    this.#data.settings = {
      ...this.#data.settings,
      ...patch,
      pct: { ...this.#data.settings.pct, ...(patch.pct || {}) },
      defaultAccounts: nextDefaultAccounts,
      commission: {
        ...this.#data.settings.commission,
        ...(patch.commission || {}),
        bySeller: { ...(this.#data.settings.commission?.bySeller || {}), ...(patch.commission?.bySeller || {}) },
      },
      categoryBudgets: {
        ...(this.#data.settings.categoryBudgets || {}),
        ...(patch.categoryBudgets || {}),
      },
    };
    // همگام‌سازی حساب پیش‌فرض کانال‌ها با platformConfigs
    if (patch.defaultAccounts && Array.isArray(this.#data.platformConfigs)) {
      for (const cfg of this.#data.platformConfigs) {
        if (!cfg || cfg.deletedAt) continue;
        if (nextDefaultAccounts[cfg.key]) {
          cfg.defaultAccountId = nextDefaultAccounts[cfg.key];
        }
      }
    }
    this.#appendAudit({ by: actor, action: 'update_settings', entity: 'settings', entityId: 'acc', before, after: this.#data.settings });
    this.#persist(this.#data);
    this.#emit();
  }

  /* ------------------------------------------------------------------------
   * متدهای مخزن نسخه ۶ (Schema v6): platformConfigs, feeSchedule, platformSales,
   * settlements, cashTxns, supplierPurchases, supplierDispatches,
   * discountBatches, reminders, delegations
   * ------------------------------------------------------------------------ */

  savePlatformConfig(input, { expectedVersion = null, actor = 'کاربر', role = null } = {}) {
    const check = Validator.validatePlatformConfig(input);
    if (!check.ok) throw new Error(check.error);
    const list = this.#data.platformConfigs || [];
    const idx = input.id
      ? list.findIndex((p) => p.id === input.id)
      : list.findIndex((p) => !p.deletedAt && p.key === check.value.key);
    const prev = idx >= 0 ? list[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('تنظیمات این پلتفرم همزمان در جای دیگری ویرایش شده است.');
    }

    let feeSchedule;
    if (Array.isArray(input.feeSchedule) && input.feeSchedule.length > 0) {
      const fsCheck = Fees.validateFeeSchedule(input.feeSchedule);
      if (!fsCheck.ok) throw new Error(fsCheck.error);
      const closedHits = Fees.findClosedMonthsIntersectingChange(prev?.feeSchedule || [], fsCheck.value, this.#data.periods);
      if (closedHits.length > 0 && !hasPermission(role, 'acc.unlock')) {
        throw new PeriodLockedError(`تغییر بازه‌ی کارمزد با ماه بسته‌شده‌ی ${closedHits.join('، ')} تداخل دارد. برای تغییر به مجوز بازگشایی دوره (acc.unlock) نیاز است.`);
      }
      feeSchedule = fsCheck.value;
    } else if (Array.isArray(prev?.feeSchedule) && prev.feeSchedule.length > 0) {
      const prevLatestBp = getLatestScheduleFeeBp(prev.feeSchedule, prev.feeBp);
      if (check.value.feeBp !== prevLatestBp) {
        const todayIso = toJalaliISO();
        const todayDay = Dates.toEpochDay(todayIso);
        const shiftJalaliDays = (iso, delta) => {
          const p = Dates.parseJalali(iso);
          if (!p) return iso;
          const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
          return toJalaliISO(new Date(Date.UTC(gy, gm - 1, gd + delta)));
        };
        const yesterdayIso = shiftJalaliDays(todayIso, -1);
        const cloned = prev.feeSchedule.map((r) => ({ ...r }));
        const openIdx = cloned.findIndex((r) => !r.toDate);
        if (openIdx >= 0) {
          const openRange = cloned[openIdx];
          const openFromDay = Dates.toEpochDay(openRange.fromDate);
          if (openFromDay !== null && todayDay !== null && todayDay <= openFromDay) {
            cloned[openIdx] = {
              ...openRange,
              feeBp: check.value.feeBp,
              note: openRange.note || 'به‌روزرسانی نرخ کارمزد',
            };
          } else {
            cloned[openIdx] = { ...openRange, toDate: yesterdayIso };
            cloned.push({
              id: `fs_${check.value.key}_${todayIso.replace(/\//g, '')}_${newUuid().slice(0, 6)}`,
              fromDate: todayIso,
              toDate: null,
              feeBp: check.value.feeBp,
              note: 'به‌روزرسانی نرخ کارمزد',
            });
          }
        } else {
          const sorted = [...cloned].sort((a, b) => (Dates.toEpochDay(a.toDate) ?? -Infinity) - (Dates.toEpochDay(b.toDate) ?? -Infinity));
          const lastEndDay = Dates.toEpochDay(sorted[sorted.length - 1]?.toDate);
          if (lastEndDay === null || (todayDay !== null && todayDay > lastEndDay)) {
            cloned.push({
              id: `fs_${check.value.key}_${todayIso.replace(/\//g, '')}_${newUuid().slice(0, 6)}`,
              fromDate: todayIso,
              toDate: null,
              feeBp: check.value.feeBp,
              note: 'به‌روزرسانی نرخ کارمزد',
            });
          }
        }
        feeSchedule = cloned;
      } else {
        feeSchedule = prev.feeSchedule;
      }
    } else {
      feeSchedule = [
        {
          id: `fs_${check.value.key}_init`,
          fromDate: '1400/01/01',
          toDate: null,
          feeBp: check.value.feeBp,
          note: 'بازه پیش‌فرض',
        },
      ];
    }

    const latestBp = Array.isArray(input.feeSchedule) && input.feeSchedule.length > 0
      ? getLatestScheduleFeeBp(feeSchedule, check.value.feeBp)
      : check.value.feeBp;
    const now = Date.now();
    const defaultAccId = cleanText(input.defaultAccountId || prev?.defaultAccountId || resolveChannelAccountId(this.#data, check.value.key), 60);
    const isInstallment = input.isInstallment !== undefined
      ? Boolean(input.isInstallment)
      : (prev?.isInstallment !== undefined ? Boolean(prev.isInstallment) : (check.value.key !== 'cash' && check.value.key !== 'other'));
    const rec = {
      id: prev?.id || newUuid(),
      key: check.value.key,
      label: check.value.label,
      isInstallment,
      feeBp: latestBp,
      feeSchedule,
      settleCycle: check.value.settleCycle,
      defaultAccountId: defaultAccId,
      active: input.active !== undefined ? Boolean(input.active) : (prev ? prev.active !== false : true),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (!Array.isArray(this.#data.platformConfigs)) this.#data.platformConfigs = [];
    if (idx >= 0) this.#data.platformConfigs[idx] = rec;
    else this.#data.platformConfigs.push(rec);

    // همگام‌سازی نرخ و حساب پیش‌فرض در settings برای سازگاری
    if (['snap', 'digi', 'torob', 'cash', 'other'].includes(rec.key) && this.#data.settings?.pct) {
      this.#data.settings.pct[rec.key] = rec.feeBp;
    }
    if (rec.defaultAccountId && this.#data.settings?.defaultAccounts && Object.prototype.hasOwnProperty.call(this.#data.settings.defaultAccounts, rec.key)) {
      this.#data.settings.defaultAccounts[rec.key] = rec.defaultAccountId;
    }

    this.#pushUndo(prev ? `ویرایش پلتفرم ${rec.label}` : `افزودن پلتفرم ${rec.label}`, () => {
      const i = this.#data.platformConfigs.findIndex((p) => p.id === rec.id);
      if (prevCopy && i >= 0) this.#data.platformConfigs[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.platformConfigs.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'platformConfig', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** ذخیره جدول بازه‌ای کارمزد یک پلتفرم/کانال با اعتبارسنجی هم‌پوشانی و قفل دوره (گام ۲) */
  savePlatformFeeSchedule(platformKey, feeSchedule, { expectedVersion = null, actor = 'کاربر', role = null } = {}) {
    const key = normalizeChannelKey(platformKey);
    const fsCheck = Fees.validateFeeSchedule(feeSchedule);
    if (!fsCheck.ok) throw new Error(fsCheck.error);

    if (!Array.isArray(this.#data.platformConfigs)) this.#data.platformConfigs = [];
    const idx = this.#data.platformConfigs.findIndex((p) => p && !p.deletedAt && normalizeChannelKey(p.key) === key);
    const prev = idx >= 0 ? this.#data.platformConfigs[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('جدول کارمزد این پلتفرم همزمان در جای دیگری ویرایش شده است.');
    }

    const closedHits = Fees.findClosedMonthsIntersectingChange(prev?.feeSchedule || [], fsCheck.value, this.#data.periods);
    if (closedHits.length > 0 && !hasPermission(role, 'acc.unlock')) {
      throw new PeriodLockedError(`تغییر بازه‌ی کارمزد شامل ماه بسته‌شده‌ی ${closedHits.join('، ')} است و بدون مجوز بازگشایی دوره (acc.unlock) مجاز نیست.`);
    }

    const now = Date.now();
    const latestBp = getLatestScheduleFeeBp(fsCheck.value, prev?.feeBp ?? 0);
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const rec = prev
      ? {
          ...prev,
          feeSchedule: fsCheck.value,
          feeBp: latestBp,
          version: (prev.version || 1) + 1,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        }
      : {
          id: newUuid(),
          key,
          label: key === 'cash' ? 'نقد / کارت / پوز' : key,
          isInstallment: key !== 'cash' && key !== 'other',
          feeBp: latestBp,
          feeSchedule: fsCheck.value,
          settleCycle: 'weekly',
          defaultAccountId: resolveChannelAccountId(this.#data, key),
          active: true,
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        };

    if (idx >= 0) this.#data.platformConfigs[idx] = rec;
    else this.#data.platformConfigs.push(rec);

    if (['snap', 'digi', 'torob', 'cash', 'other'].includes(key) && this.#data.settings?.pct) {
      this.#data.settings.pct[key] = latestBp;
    }

    this.#pushUndo(`تغییر جدول کارمزد ${rec.label}`, () => {
      const i = this.#data.platformConfigs.findIndex((p) => p.id === rec.id);
      if (prevCopy && i >= 0) this.#data.platformConfigs[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.platformConfigs.splice(i, 1);
    });
    this.#appendAudit({
      by: actor,
      action: 'update_fee_schedule',
      entity: 'platformConfig',
      entityId: rec.id,
      before: prevCopy,
      after: rec,
    });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  softDeletePlatformConfig(id, actor = 'کاربر') {
    const target = (this.#data.platformConfigs || []).find((p) => p.id === id && !p.deletedAt);
    if (!target) return null;
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = Date.now();
    target.active = false;
    target.version = (target.version || 1) + 1;
    target.updatedAt = Date.now();
    target.updatedBy = cleanText(actor, 60);
    this.#pushUndo(`حذف پلتفرم ${target.label}`, () => {
      target.deletedAt = null;
      target.active = before.active;
    });
    this.#appendAudit({ by: actor, action: 'soft_delete', entity: 'platformConfig', entityId: id, before, after: target });
    this.#persist(this.#data);
    this.#emit();
    return target;
  }

  importPlatformSales(rows, { platform = '', importBatchId = '', actor = 'کاربر' } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error('هیچ ردیف فروشی برای ورود ارسال نشده است.');
    }
    const batchId = cleanText(importBatchId || newUuid(), 80);
    if (!Array.isArray(this.#data.platformSales)) this.#data.platformSales = [];
    const prevSnapshot = JSON.parse(JSON.stringify(this.#data.platformSales));

    const inserted = [];
    const skipped = [];
    const now = Date.now();

    for (const rawRow of rows) {
      const candidate = { ...rawRow, platform: rawRow?.platform || platform };
      const check = Validator.validatePlatformSale(candidate);
      if (!check.ok) throw new Error(check.error);
      this.assertPeriodOpen(check.value.saleDate);

      // جلوگیری از ورود تکراری ردیف با همان پلتفرم و platformOrderRef
      const dup = this.#data.platformSales.find(
        (s) => !s.deletedAt && s.platform === check.value.platform && s.platformOrderRef === check.value.platformOrderRef
      );
      if (dup) {
        skipped.push({ platformOrderRef: check.value.platformOrderRef, existingId: dup.id });
        continue;
      }

      const rec = {
        id: newUuid(),
        platform: check.value.platform,
        platformOrderRef: check.value.platformOrderRef,
        saleDate: check.value.saleDate,
        grossAmount: check.value.grossAmount,
        feeAmount: check.value.feeAmount,
        netAmount: check.value.netAmount,
        customerRef: cleanText(rawRow?.customerRef || '', 120),
        raw: rawRow?.raw && typeof rawRow.raw === 'object' ? rawRow.raw : null,
        importBatchId: batchId,
        matchedOrderId: cleanText(rawRow?.matchedOrderId || '', 80) || null,
        matchStatus: check.value.matchStatus,
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
        deletedAt: null,
      };
      this.#data.platformSales.unshift(rec);
      inserted.push(rec);
    }

    if (inserted.length > 0) {
      this.#pushUndo(`ورود ${faNumber(inserted.length)} فروش پلتفرم`, () => {
        this.#data.platformSales = prevSnapshot;
      });
      this.#appendAudit({
        by: actor,
        action: 'import',
        entity: 'platformSale',
        entityId: batchId,
        before: null,
        after: { insertedCount: inserted.length, skippedCount: skipped.length, batchId },
      });
      this.#persist(this.#data);
      this.#emit();
    }

    return { importBatchId: batchId, inserted, skipped };
  }

  /**
   * ذخیره/به‌روزرسانی ردیف‌های تطبیق‌یافته فروش پلتفرم پس از تأیید صریح کاربر (گام ۴)
   * تکراری‌ها (همان platform + platformOrderRef) دوباره شمرده نمی‌شوند؛
   * برای ردیف‌های متصل به سفارش، platformOrderRef و realFee روی orderFin نیز ثبت می‌شود.
   */
  applyMatchedPlatformSales(rows, { platform = '', importBatchId = '', actor = 'کاربر' } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error('هیچ ردیف فروشی برای ثبت ارسال نشده است.');
    }
    const batchId = cleanText(importBatchId || newUuid(), 80);
    if (!Array.isArray(this.#data.platformSales)) this.#data.platformSales = [];
    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};

    const prevSalesSnap = JSON.parse(JSON.stringify(this.#data.platformSales));
    const prevOrderFinSnap = JSON.parse(JSON.stringify(this.#data.orderFin));

    const inserted = [];
    const updated = [];
    const skipped = [];
    const now = Date.now();

    for (const rawRow of rows) {
      const candidate = { ...rawRow, platform: rawRow?.platform || platform };
      const check = Validator.validatePlatformSale(candidate);
      if (!check.ok) throw new Error(check.error);
      this.assertPeriodOpen(check.value.saleDate);

      const matchedOrderId = cleanText(rawRow?.matchedOrderId || '', 80) || null;
      const existing = this.#data.platformSales.find(
        (s) => !s.deletedAt && s.platform === check.value.platform && s.platformOrderRef === check.value.platformOrderRef
      );

      if (existing) {
        // اگر ردیف قبلاً ثبت شده ولی اکنون به سفارش متصل شده یا وضعیتش تغییر کرده، به‌روزرسانی امن انجام بده (بدون ایجاد تکراری)
        const changedMatch = (matchedOrderId && existing.matchedOrderId !== matchedOrderId) ||
          (rawRow?.matchStatus && existing.matchStatus !== check.value.matchStatus);
        if (!changedMatch) {
          skipped.push({ platformOrderRef: check.value.platformOrderRef, existingId: existing.id });
          continue;
        }
        existing.matchedOrderId = matchedOrderId || existing.matchedOrderId;
        existing.matchStatus = check.value.matchStatus;
        existing.version = (existing.version || 1) + 1;
        existing.updatedAt = now;
        existing.updatedBy = cleanText(actor, 60);
        updated.push(existing);
      } else {
        const rec = {
          id: newUuid(),
          platform: check.value.platform,
          platformOrderRef: check.value.platformOrderRef,
          saleDate: check.value.saleDate,
          grossAmount: check.value.grossAmount,
          feeAmount: check.value.feeAmount,
          netAmount: check.value.netAmount,
          customerRef: cleanText(rawRow?.customerRef || '', 120),
          raw: rawRow?.raw && typeof rawRow.raw === 'object' ? rawRow.raw : null,
          importBatchId: batchId,
          matchedOrderId,
          matchStatus: check.value.matchStatus,
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        };
        this.#data.platformSales.unshift(rec);
        inserted.push(rec);
      }

      // ثبت کد سفارش پلتفرم و کارمزد واقعی روی orderFin سفارش متصل‌شده (برای تطبیق سطح ۱ در دفعات بعد)
      if (matchedOrderId) {
        const prevFin = this.#data.orderFin[matchedOrderId] || { orderId: matchedOrderId };
        this.#data.orderFin[matchedOrderId] = {
          ...prevFin,
          orderId: matchedOrderId,
          payChannel: prevFin.payChannel || check.value.platform,
          platformOrderRef: check.value.platformOrderRef,
          realFee: check.value.feeAmount,
          version: (prevFin.version || 0) + 1,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
      }
    }

    if (inserted.length > 0 || updated.length > 0) {
      this.#pushUndo(`ثبت تطبیق ${faNumber(inserted.length + updated.length)} فروش پلتفرم`, () => {
        this.#data.platformSales = prevSalesSnap;
        this.#data.orderFin = prevOrderFinSnap;
      });
      this.#appendAudit({
        by: actor,
        action: 'reconcile_import',
        entity: 'platformSale',
        entityId: batchId,
        before: null,
        after: {
          platform: normalizeChannelKey(platform),
          insertedCount: inserted.length,
          updatedCount: updated.length,
          skippedCount: skipped.length,
          batchId,
        },
      });
      this.#persist(this.#data);
      this.#emit();
    }

    return { importBatchId: batchId, inserted, updated, skipped };
  }

  /** اتصال دستی یا نادیده‌گرفتن یک ردیف platformSale */
  updatePlatformSaleMatch(saleId, { matchedOrderId = null, matchStatus = '' } = {}, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const idx = (this.#data.platformSales || []).findIndex((s) => s.id === saleId && !s.deletedAt);
    if (idx < 0) throw new Error('ردیف فروش پلتفرم یافت نشد.');
    const prev = this.#data.platformSales[idx];
    this.assertPeriodOpen(prev.saleDate);
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      throw new ConflictError('این ردیف فروش همزمان در دستگاه دیگری تغییر کرده است.');
    }

    const before = JSON.parse(JSON.stringify(prev));
    const prevOrderFinSnap = JSON.parse(JSON.stringify(this.#data.orderFin || {}));
    const now = Date.now();
    const cleanOrderId = cleanText(matchedOrderId || '', 80) || null;
    const nextStatus = MATCH_STATUSES.includes(matchStatus)
      ? matchStatus
      : cleanOrderId
        ? 'matched'
        : 'unmatched_platform';

    const updated = {
      ...prev,
      matchedOrderId: cleanOrderId,
      matchStatus: nextStatus,
      version: (prev.version || 1) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.platformSales[idx] = updated;

    if (cleanOrderId) {
      if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};
      const pf = this.#data.orderFin[cleanOrderId] || { orderId: cleanOrderId };
      this.#data.orderFin[cleanOrderId] = {
        ...pf,
        orderId: cleanOrderId,
        payChannel: pf.payChannel || prev.platform,
        platformOrderRef: prev.platformOrderRef,
        realFee: prev.feeAmount,
        version: (pf.version || 0) + 1,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
      };
    }

    this.#pushUndo('اصلاح تطبیق فروش پلتفرم', () => {
      this.#data.platformSales[idx] = before;
      this.#data.orderFin = prevOrderFinSnap;
    });
    this.#appendAudit({ by: actor, action: 'match_update', entity: 'platformSale', entityId: updated.id, before, after: updated });
    this.#persist(this.#data);
    this.#emit();
    return updated;
  }

  /** ذخیره نگاشت ستون‌های فایل اکسل یک پلتفرم برای استفاده‌ی خودکار در دفعات بعد */
  savePlatformColumnMapping(platformKey, mapping, { actor = 'کاربر' } = {}) {
    const key = normalizeChannelKey(platformKey);
    if (!this.#data.settings.platformColumnMappings || typeof this.#data.settings.platformColumnMappings !== 'object') {
      this.#data.settings.platformColumnMappings = {};
    }
    const cleanMap = {};
    for (const field of ['platformOrderRef', 'saleDate', 'grossAmount', 'feeAmount', 'netAmount', 'customerName', 'customerPhone']) {
      cleanMap[field] = cleanText(mapping?.[field] || '', 80);
    }
    this.#data.settings.platformColumnMappings[key] = cleanMap;
    this.#appendAudit({ by: actor, action: 'save_col_mapping', entity: 'settings', entityId: key, before: null, after: cleanMap });
    this.#persist(this.#data);
    this.#emit();
    return cleanMap;
  }

  saveSettlement(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = Validator.validateSettlement(input);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(check.value.receivedDate);

    if (!Array.isArray(this.#data.settlements)) this.#data.settlements = [];
    const idx = input.id ? this.#data.settlements.findIndex((s) => s.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.settlements[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این تسویه همزمان در دستگاه دیگری ویرایش شده است.');
    }

    const now = Date.now();
    const accountId = cleanText(
      input.accountId || prev?.accountId || resolvePlatformDefaultAccountId(this.#data, check.value.platform),
      60
    );
    const rec = {
      id: prev?.id || newUuid(),
      platform: check.value.platform,
      kind: check.value.kind,
      receivedDate: check.value.receivedDate,
      amount: check.value.amount,
      accountId,
      receiptImageId: cleanText(input.receiptImageId ?? prev?.receiptImageId ?? '', 120),
      receiptText: cleanText(input.receiptText ?? prev?.receiptText ?? '', 500),
      status: prev?.status === 'confirmed' ? 'confirmed' : 'draft',
      allocations: check.value.allocations,
      unallocatedAmount: check.value.unallocatedAmount,
      note: cleanText(input.note ?? prev?.note ?? '', 240),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    if (idx >= 0) this.#data.settlements[idx] = rec;
    else this.#data.settlements.unshift(rec);

    // اگر تسویه قبلاً تأیید شده و اکنون مبلغ/حساب آن اصلاح شد، تراکنش نقدی متناظر به‌صورت ایدمپوتنت اصلاح می‌شود (هرگز دوبرابر نمی‌شود)
    if (rec.status === 'confirmed') {
      this.#data.cashTxns = upsertIdempotentCashTxn(
        this.#data.cashTxns,
        {
          accountId: rec.accountId,
          direction: 'in',
          amount: rec.amount,
          date: rec.receivedDate,
          source: { type: 'settlement', id: rec.id },
          note: rec.note || `تسویه پلتفرم ${rec.platform}`,
          receiptImageId: rec.receiptImageId,
          receiptText: rec.receiptText,
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        },
        { updateExisting: true }
      ).list;
    }

    this.#pushUndo(prev ? 'ویرایش تسویه پلتفرم' : 'ثبت پیش‌نویس تسویه پلتفرم', () => {
      const i = this.#data.settlements.findIndex((s) => s.id === rec.id);
      if (prevCopy && i >= 0) this.#data.settlements[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.settlements.splice(i, 1);
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'settlement', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  confirmSettlement(settlementId, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const idx = (this.#data.settlements || []).findIndex((s) => s.id === settlementId && !s.deletedAt);
    if (idx < 0) throw new Error('رکورد تسویه یافت نشد.');
    const prev = this.#data.settlements[idx];
    this.assertPeriodOpen(prev.receivedDate);
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      throw new ConflictError('این تسویه همزمان در جای دیگری تغییر کرده است.');
    }

    // ایدمپوتنت واقعی: اگر قبلاً تأیید شده، هیچ تراکنش جدیدی نساز و موجودی را دوبرابر نکن
    const idemKey = buildCashTxnIdempotencyKey({ type: 'settlement', id: prev.id });
    if (prev.status === 'confirmed') {
      const existingTxn = (this.#data.cashTxns || []).find(
        (t) => !t.deletedAt && (t.idempotencyKey === idemKey || buildCashTxnIdempotencyKey(t.source) === idemKey)
      );
      if (existingTxn) {
        return { settlement: prev, cashTxn: existingTxn, alreadyConfirmed: true };
      }
    }

    const before = JSON.parse(JSON.stringify(prev));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const prevOrderFinSnap = JSON.parse(JSON.stringify(this.#data.orderFin || {}));
    const now = Date.now();
    const targetAcc = prev.accountId || resolvePlatformDefaultAccountId(this.#data, prev.platform);
    const updated = {
      ...prev,
      accountId: targetAcc,
      status: 'confirmed',
      version: (prev.version || 1) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.settlements[idx] = updated;

    // فقط در لحظه تأیید، تراکنش نقدی ورودی ایدمپوتنت ساخته می‌شود (تأیید مجدد دوباره‌شماری نمی‌کند)
    const txnRes = upsertIdempotentCashTxn(
      this.#data.cashTxns,
      {
        accountId: targetAcc,
        direction: 'in',
        amount: updated.amount,
        date: updated.receivedDate,
        source: { type: 'settlement', id: updated.id },
        note: updated.note || `تسویه پلتفرم ${updated.platform}`,
        receiptImageId: updated.receiptImageId || '',
        receiptText: updated.receiptText || '',
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
        deletedAt: null,
      },
      { updateExisting: true }
    );
    this.#data.cashTxns = txnRes.list;

    // همگام‌سازی وضعیت سفارش‌های تخصیص‌داده‌شده در orderFin (در صورت تسویه کامل سفارش)
    this.#syncOrderFinFromSettlements(updated.allocations, updated.receivedDate, actor, now);

    this.#pushUndo('تأیید تسویه پلتفرم', () => {
      this.#data.settlements[idx] = before;
      this.#data.cashTxns = prevTxnsCopy;
      this.#data.orderFin = prevOrderFinSnap;
    });
    this.#appendAudit({ by: actor, action: 'confirm', entity: 'settlement', entityId: updated.id, before, after: updated });
    this.#persist(this.#data);
    this.#emit();
    return { settlement: updated, cashTxn: txnRes.record, alreadyConfirmed: false };
  }

  /**
   * لغو تسویه پلتفرم (حذف نرم تسویه + برگشت دقیق تراکنش نقدی مرتبط بدون باقی‌گذاشتن اثر تکراری)
   */
  cancelSettlement(settlementId, { reason = '', expectedVersion = null, actor = 'کاربر' } = {}) {
    const idx = (this.#data.settlements || []).findIndex((s) => s.id === settlementId && !s.deletedAt);
    if (idx < 0) throw new Error('رکورد تسویه یافت نشد.');
    const prev = this.#data.settlements[idx];
    this.assertPeriodOpen(prev.receivedDate);
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      throw new ConflictError('این تسویه همزمان در دستگاه دیگری تغییر کرده است.');
    }

    const before = JSON.parse(JSON.stringify(prev));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const prevOrderFinSnap = JSON.parse(JSON.stringify(this.#data.orderFin || {}));
    const now = Date.now();

    const cancelled = {
      ...prev,
      status: 'cancelled',
      cancelReason: cleanText(reason || '', 200),
      deletedAt: now,
      version: (prev.version || 1) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.settlements[idx] = cancelled;

    // حذف نرم تراکنش نقدی متناظر تا موجودی حساب دقیقاً به حالت قبل برگردد
    const idemKey = buildCashTxnIdempotencyKey({ type: 'settlement', id: prev.id });
    for (const txn of this.#data.cashTxns || []) {
      const k = txn.idempotencyKey || buildCashTxnIdempotencyKey(txn.source);
      if (k === idemKey && !txn.deletedAt) {
        txn.deletedAt = now;
        txn.status = 'cancelled';
        txn.version = (txn.version || 1) + 1;
        txn.updatedAt = now;
        txn.updatedBy = cleanText(actor, 60);
      }
    }

    // بازمحاسبه وضعیت orderFin برای سفارش‌های تخصیص‌داده‌شده در این تسویه
    this.#syncOrderFinFromSettlements(prev.allocations, '', actor, now);

    this.#pushUndo('لغو تسویه پلتفرم', () => {
      this.#data.settlements[idx] = before;
      this.#data.cashTxns = prevTxnsCopy;
      this.#data.orderFin = prevOrderFinSnap;
    });
    this.#appendAudit({ by: actor, action: 'cancel', entity: 'settlement', entityId: cancelled.id, before, after: cancelled });
    this.#persist(this.#data);
    this.#emit();
    return cancelled;
  }

  #syncOrderFinFromSettlements(touchedAllocs, latestDate, actor, now) {
    const orderIds = new Set((touchedAllocs || []).map((a) => a?.orderId).filter(Boolean));
    if (!orderIds.size) return;
    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};

    // جمع تخصیص‌های تأییدشده‌ی فعال برای هر سفارش
    const allocTotals = new Map();
    const lastDateByOrd = new Map();
    for (const st of this.#data.settlements || []) {
      if (!st || st.deletedAt || st.status !== 'confirmed') continue;
      for (const al of st.allocations || []) {
        if (!al?.orderId || !orderIds.has(al.orderId)) continue;
        allocTotals.set(al.orderId, (allocTotals.get(al.orderId) || 0) + Money.roundMoney(al.amount));
        if (st.receivedDate && st.receivedDate > (lastDateByOrd.get(al.orderId) || '')) {
          lastDateByOrd.set(al.orderId, st.receivedDate);
        }
      }
    }

    for (const oid of orderIds) {
      const prev = this.#data.orderFin[oid] || { orderId: oid };
      const sumAlloc = allocTotals.get(oid) || 0;
      const allocMeta = (touchedAllocs || []).find((a) => a?.orderId === oid);
      const isFullyCovered = sumAlloc > 0 && (allocMeta?.fullySettled === true || (allocMeta?.expectedNet > 0 && sumAlloc >= allocMeta.expectedNet));
      this.#data.orderFin[oid] = {
        ...prev,
        orderId: oid,
        settledAmount: sumAlloc,
        settledAt: sumAlloc > 0 ? (lastDateByOrd.get(oid) || latestDate || prev.settledAt || '') : '',
        settleStatus: isFullyCovered ? 'settled' : 'pending',
        version: (prev.version || 0) + 1,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
      };
    }
  }

  addCashTxn(input, { actor = 'کاربر' } = {}) {
    const check = Validator.validateCashTxn(input);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(check.value.date);

    const now = Date.now();
    const srcId = check.value.source.id || newUuid();
    const source = { type: check.value.source.type, id: srcId };
    const idemKey = buildCashTxnIdempotencyKey(source);

    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const res = upsertIdempotentCashTxn(
      this.#data.cashTxns,
      {
        id: newUuid(),
        accountId: check.value.accountId,
        direction: check.value.direction,
        amount: check.value.amount,
        date: check.value.date,
        source,
        idempotencyKey: idemKey,
        note: cleanText(input.note || '', 240),
        receiptImageId: cleanText(input.receiptImageId || '', 120),
        receiptText: cleanText(input.receiptText || '', 500),
        status: check.value.status,
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
        deletedAt: null,
      },
      { updateExisting: false }
    );
    if (res.existed) {
      return res.record;
    }

    this.#data.cashTxns = res.list;
    this.#pushUndo('ثبت تراکنش حساب', () => {
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({ by: actor, action: 'create', entity: 'cashTxn', entityId: res.record.id, before: null, after: res.record });
    this.#persist(this.#data);
    this.#emit();
    return res.record;
  }

  /** حذف نرم یک تراکنش نقدی دستی (با کنترل قفل دوره، لاگ و Undo) — گام ۵ */
  softDeleteCashTxn(txnId, actor = 'کاربر') {
    const target = (this.#data.cashTxns || []).find((t) => t.id === txnId && !t.deletedAt);
    if (!target) return null;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = Date.now();
    target.status = 'reversed';
    target.version = (target.version || 1) + 1;
    target.updatedAt = Date.now();
    target.updatedBy = cleanText(actor, 60);
    this.#pushUndo('حذف تراکنش حساب', () => {
      Object.assign(target, before);
    });
    this.#appendAudit({ by: actor, action: 'soft_delete', entity: 'cashTxn', entityId: txnId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
    return target;
  }

  restoreCashTxn(txnId, actor = 'کاربر') {
    const target = (this.#data.cashTxns || []).find((t) => t.id === txnId && t.deletedAt);
    if (!target) return null;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = null;
    target.status = 'confirmed';
    target.version = (target.version || 1) + 1;
    target.updatedAt = Date.now();
    target.updatedBy = cleanText(actor, 60);
    this.#appendAudit({ by: actor, action: 'restore', entity: 'cashTxn', entityId: txnId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
    return target;
  }

  /**
   * بازسازی ایدمپوتنت تراکنش‌های نقدی یک سفارش (reverse + re-post، هرگز تکراری نمی‌شود) — گام ۵ بند ۱
   */
  rebuildCashTxnsForOrder(orderId, { order = null, omMap = {}, actor = 'سیستم', silent = false, restoreInstallments = false } = {}) {
    const res = Ledger.rebuildCashTxnsForOrder(orderId, {
      order,
      accData: this.#data,
      omMap,
      actor,
      restoreInstallments,
      now: Date.now(),
    });
    if (!res.changed) return res;
    this.#data.cashTxns = res.cashTxns;
    if (!silent) {
      this.#appendAudit({
        by: actor,
        action: 'rebuild_order_cash_txns',
        entity: 'order',
        entityId: orderId,
        before: null,
        after: { reversedCount: res.reversedCount, postedCount: res.postedCount },
      });
    }
    this.#persist(this.#data);
    this.#emit();
    return res;
  }

  /** همگام‌سازی دسته‌ای و ایدمپوتنت تراکنش‌های نقدی سفارش‌ها — گام ۵ */
  syncOrdersCashTxns(orders, omMap = {}, { actor = 'سیستم' } = {}) {
    let totalReversed = 0;
    let totalPosted = 0;
    let anyChanged = false;
    const now = Date.now();
    let workingData = this.#data;
    for (const o of orders || []) {
      if (!o?.id) continue;
      const res = Ledger.rebuildCashTxnsForOrder(o.id, { order: o, accData: workingData, omMap, actor, now });
      if (res.changed) {
        workingData = { ...workingData, cashTxns: res.cashTxns };
        totalReversed += res.reversedCount;
        totalPosted += res.postedCount;
        anyChanged = true;
      }
    }
    if (anyChanged) {
      this.#data.cashTxns = workingData.cashTxns;
      this.#persist(this.#data);
      this.#emit();
    }
    return { changed: anyChanged, totalReversed, totalPosted };
  }

  /* ================= گام ۶: رسید تحویل تأمین‌کننده (supplierDeliveries) و رویداد بارکد ================= */

  /**
   * ثبت یا ویرایش رسید تحویل تأمین‌کننده (تکی یا گروهی، تحویل جزئی، چند عکس، مدیریت اختلاف فاکتور)
   * کنترل‌های الزامی: اعتبارسنجی سخت‌گیرانه اعداد صحیح، قفل دوره، ConflictError، audit تصمیم اختلاف و Undo
   */
  saveSupplierDelivery(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = SupplierDelivery.validateSupplierDelivery(input);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(check.value.deliveredAt);

    if (!Array.isArray(this.#data.supplierDeliveries)) this.#data.supplierDeliveries = [];
    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};

    const idx = input.id ? this.#data.supplierDeliveries.findIndex((d) => d.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.supplierDeliveries[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این رسید تحویل همزمان در دستگاه دیگری ویرایش شده است.');
    }

    const now = Date.now();
    const rec = {
      id: prev?.id || newUuid(),
      ...check.value,
      checkedBy: check.value.checkedBy || cleanText(actor, 60),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const prevOrderFinSnap = JSON.parse(JSON.stringify(this.#data.orderFin));

    if (idx >= 0) this.#data.supplierDeliveries[idx] = rec;
    else this.#data.supplierDeliveries.unshift(rec);

    // به‌روزرسانی وضعیت orderFin برای سفارش‌های تحویل‌گرفته‌شده (سررسید بدهی در لحظه تحویل)
    for (const ln of rec.lines) {
      const pf = this.#data.orderFin[ln.orderId] || { orderId: ln.orderId, buy: ln.recordedAmount };
      this.#data.orderFin[ln.orderId] = normalizeOrderFinV6(ln.orderId, {
        ...pf,
        supplierId: pf.supplierId || rec.supplierId,
        supplierPayableStatus: pf.supplierPaid ? 'paid' : 'due',
        supplierDueAt: pf.supplierDueAt || rec.deliveredAt,
        version: (pf.version || 0) + 1,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
      });
    }

    this.#pushUndo(prev ? 'ویرایش رسید تحویل تأمین‌کننده' : 'ثبت رسید تحویل تأمین‌کننده', () => {
      const i = this.#data.supplierDeliveries.findIndex((d) => d.id === rec.id);
      if (prevCopy && i >= 0) this.#data.supplierDeliveries[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.supplierDeliveries.splice(i, 1);
      this.#data.orderFin = prevOrderFinSnap;
    });

    this.#appendAudit({
      by: actor,
      action: rec.invoiceVariance !== 0 ? 'delivery_with_variance_decision' : (prev ? 'update' : 'create'),
      entity: 'supplierDelivery',
      entityId: rec.id,
      before: prevCopy,
      after: {
        ...rec,
        varianceDecision:
          rec.invoiceVariance !== 0
            ? {
                recordedTotal: rec.recordedTotal,
                invoiceAmount: rec.invoiceAmount,
                variance: rec.invoiceVariance,
                chosenBasis: rec.invoiceVarianceBasis,
                payableTotal: rec.payableTotal,
              }
            : null,
      },
    });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  softDeleteSupplierDelivery(deliveryId, { reason = '', expectedVersion = null, actor = 'کاربر' } = {}) {
    const idx = (this.#data.supplierDeliveries || []).findIndex((d) => d.id === deliveryId && !d.deletedAt);
    if (idx < 0) throw new Error('رسید تحویل یافت نشد.');
    const prev = this.#data.supplierDeliveries[idx];
    this.assertPeriodOpen(prev.deliveredAt);
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      throw new ConflictError('این رسید تحویل همزمان در دستگاه دیگری تغییر کرده است.');
    }
    // رسیدی که بخشی از آن پرداخت شده، حذف نمی‌شود؛ ابتدا باید پرداخت مربوط برگردانده شود
    const hasActivePayment = (this.#data.payments || []).some(
      (pay) => pay && !pay.deletedAt && pay.kind === 'supplier' &&
        (pay.allocations || []).some((al) => al?.deliveryId === deliveryId && Number(al.amount) > 0)
    );
    if (hasActivePayment) {
      throw new Error('برای این رسید پرداخت ثبت شده است؛ ابتدا پرداخت مربوط را برگردانید، سپس رسید را حذف کنید.');
    }
    const before = JSON.parse(JSON.stringify(prev));
    const now = Date.now();
    this.#data.supplierDeliveries[idx] = {
      ...prev,
      deletedAt: now,
      deleteReason: cleanText(reason, 200),
      version: (prev.version || 1) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#pushUndo('حذف رسید تحویل تأمین‌کننده', () => {
      this.#data.supplierDeliveries[idx] = before;
    });
    this.#appendAudit({
      by: actor,
      action: 'soft_delete',
      entity: 'supplierDelivery',
      entityId: deliveryId,
      before,
      after: this.#data.supplierDeliveries[idx],
    });
    this.#persist(this.#data);
    this.#emit();
    return this.#data.supplierDeliveries[idx];
  }

  /**
   * ثبت خودکار و ایدمپوتنت تحویل به محض ثبت بارکد روی سفارش (گام ۶ مسیر ۱)
   * ثبت مجدد بارکد روی همان سفارش هرگز بدهی را دوباره‌شماری نمی‌کند.
   */
  registerOrderBarcodeDelivery(orderId, { barcode = '', carrierId = '', shippedDate = '', lineIds = null, order = null, actor = 'سیستم', replaceExisting = false } = {}) {
    const cleanOid = cleanText(orderId || order?.id || '', 80);
    const cleanBc = cleanText(toLatinDigits(String(barcode || order?.parcel?.barcode || order?.barcode || '')).trim(), 80);
    if (!cleanOid || !cleanBc) return { updated: false, alreadyDue: false };

    const dueDate = Dates.parseJalali(shippedDate || order?.parcel?.date || toJalaliISO())?.iso || toJalaliISO();
    const resolvedCarrier = cleanText(carrierId || '', 60);
    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};
    const prev = this.#data.orderFin[cleanOid] || null;
    const baseFin = normalizeOrderFinV6(cleanOid, prev || { orderId: cleanOid }, order);

    // تعیین خطوط هدف: lineIds صریح ← بسته متناظر در order.parcels ← همه خطوط (سازگاری با سفارش قدیمی)
    let targetLineIds = Array.isArray(lineIds) && lineIds.length
      ? lineIds.map((id) => cleanText(id, 80)).filter(Boolean)
      : null;
    if (!targetLineIds && Array.isArray(order?.parcels) && order.parcels.length > 0) {
      const matchedPrc = order.parcels.find((p) => p && cleanText(toLatinDigits(String(p.barcode || '')).trim(), 80) === cleanBc);
      if (matchedPrc && Array.isArray(matchedPrc.lineIds) && matchedPrc.lineIds.length) {
        targetLineIds = matchedPrc.lineIds.map((id) => cleanText(id, 80)).filter(Boolean);
      }
    }
    const isLineScoped = Boolean(targetLineIds && targetLineIds.length > 0);
    const targetSet = isLineScoped
      ? new Set(targetLineIds)
      : new Set((baseFin.lines || []).map((l) => l.lineId));

    // ایدمپوتنسی خط‌محور و سازگار عقب‌رو
    if (!isLineScoped && prev && prev.lastDueBarcode === cleanBc && (prev.supplierPayableStatus === 'due' || prev.supplierPayableStatus === 'paid')) {
      return { updated: false, alreadyDue: true, orderFin: prev };
    }
    const targetSupplierLines = (baseFin.lines || []).filter((l) => targetSet.has(l.lineId) && l.sourcing !== 'warehouse');
    if (
      isLineScoped &&
      prev &&
      !replaceExisting &&
      targetSupplierLines.length > 0 &&
      targetSupplierLines.every((l) => l.dueBarcode === cleanBc && (l.payableStatus === 'due' || l.payableStatus === 'paid'))
    ) {
      return { updated: false, alreadyDue: true, orderFin: prev };
    }

    const before = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const now = Date.now();
    const nextLines = (baseFin.lines || []).map((ln) => {
      if (!targetSet.has(ln.lineId)) return ln;
      if (ln.sourcing === 'warehouse') {
        return {
          ...ln,
          dueBarcode: replaceExisting ? cleanBc : (ln.dueBarcode || cleanBc),
          dueAt: ln.dueAt || dueDate,
          dueCarrierId: resolvedCarrier || ln.dueCarrierId || '',
        };
      }
      const nextPayStatus = prev?.supplierPaid || ln.payableStatus === 'paid' ? 'paid' : 'due';
      return {
        ...ln,
        payableStatus: nextPayStatus,
        dueBarcode: cleanBc,
        dueAt: ln.dueAt || dueDate,
        dueCarrierId: resolvedCarrier || ln.dueCarrierId || '',
        deliveryState: ln.deliveryState || 'shipped_by_supplier',
      };
    });

    // مشتق‌سازی وضعیت سطح سفارش از وضعیت خطوط (خطوط انبار بدهی نمی‌سازند)
    const supplierLines = nextLines.filter((l) => l.sourcing !== 'warehouse');
    let derivedPayableStatus = prev?.supplierPaid ? 'paid' : 'due';
    if (supplierLines.length > 0) {
      const anyDue = supplierLines.some((l) => l.payableStatus === 'due');
      const allPaid = supplierLines.every((l) => l.payableStatus === 'paid');
      derivedPayableStatus = prev?.supplierPaid || allPaid ? 'paid' : anyDue ? 'due' : 'not_due';
    } else if (nextLines.length > 0) {
      derivedPayableStatus = 'not_due';
    }

    // وضعیت ارسال سطح سفارش فقط وقتی همه‌ی خطوط دارای بارکد باشند `shipped` می‌شود
    const allLinesShipped = nextLines.length > 0 && nextLines.every((l) => {
      if (l.dueBarcode) return true;
      if (Array.isArray(order?.parcels) && order.parcels.length > 0) {
        return order.parcels.some((p) => p?.barcode && Array.isArray(p.lineIds) && p.lineIds.includes(l.lineId));
      }
      return !isLineScoped;
    });

    const next = normalizeOrderFinV6(
      cleanOid,
      {
        ...(prev || { orderId: cleanOid }),
        lines: nextLines,
        supplierPayableStatus: derivedPayableStatus,
        supplierDueAt: derivedPayableStatus === 'due' || derivedPayableStatus === 'paid' ? (prev?.supplierDueAt || dueDate) : (prev?.supplierDueAt || ''),
        fulfillmentStatus: allLinesShipped ? 'shipped' : (prev?.fulfillmentStatus === 'shipped' ? 'shipped' : 'packed'),
        lastDueBarcode: cleanBc,
        lastDueCarrierId: resolvedCarrier || prev?.lastDueCarrierId || '',
        version: (prev?.version || 0) + 1,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
      },
      order
    );
    this.#data.orderFin[cleanOid] = next;
    this.#appendAudit({
      by: actor,
      action: 'barcode_due',
      entity: 'orderFin',
      entityId: cleanOid,
      before,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return { updated: true, alreadyDue: false, orderFin: next };
  }

  /**
   * واگرد بدهی تأمین‌کننده هنگام «واگرد» یا «جداسازی» بارکد یک بسته.
   * فقط خطوطی که دقیقاً با همین بارکد `due` شده‌اند (و هنوز `paid` نشده‌اند) به `not_due` برمی‌گردند.
   */
  revertOrderBarcodeDelivery(orderId, { barcode = '', lineIds = null, order = null, actor = 'سیستم' } = {}) {
    const cleanOid = cleanText(orderId || order?.id || '', 80);
    const cleanBc = cleanText(toLatinDigits(String(barcode || '')).trim(), 80);
    if (!cleanOid || !cleanBc) return { updated: false };
    const prev = this.#data.orderFin?.[cleanOid];
    if (!prev) return { updated: false };

    const baseFin = normalizeOrderFinV6(cleanOid, prev, order);
    const targetSet = Array.isArray(lineIds) && lineIds.length
      ? new Set(lineIds.map((id) => cleanText(id, 80)).filter(Boolean))
      : null;

    let changed = false;
    const nextLines = (baseFin.lines || []).map((ln) => {
      const bcMatch = cleanText(toLatinDigits(String(ln.dueBarcode || '')).trim(), 80) === cleanBc;
      const lineMatch = !targetSet || targetSet.has(ln.lineId);
      if (!bcMatch || !lineMatch) return ln;
      if (ln.payableStatus === 'paid') return ln;
      changed = true;
      const copy = { ...ln };
      if (copy.sourcing !== 'warehouse') {
        copy.payableStatus = 'not_due';
        if (copy.deliveryState === 'shipped_by_supplier') copy.deliveryState = 'ordered';
      }
      delete copy.dueBarcode;
      delete copy.dueAt;
      delete copy.dueCarrierId;
      return copy;
    });

    if (!changed) return { updated: false, orderFin: prev };

    const before = JSON.parse(JSON.stringify(prev));
    const supplierLines = nextLines.filter((l) => l.sourcing !== 'warehouse');
    let derivedPayableStatus = 'not_due';
    if (supplierLines.length > 0) {
      const anyDue = supplierLines.some((l) => l.payableStatus === 'due');
      const allPaid = supplierLines.every((l) => l.payableStatus === 'paid');
      derivedPayableStatus = prev.supplierPaid || allPaid ? 'paid' : anyDue ? 'due' : 'not_due';
    }
    const remainingBcLine = nextLines.find((l) => l.dueBarcode);
    const allLinesShipped = nextLines.length > 0 && nextLines.every((l) => Boolean(l.dueBarcode));
    const anyLineShipped = nextLines.some((l) => Boolean(l.dueBarcode));
    const nextFulfillment = allLinesShipped
      ? 'shipped'
      : anyLineShipped
        ? 'packed'
        : prev.fulfillmentStatus === 'cancelled'
          ? 'cancelled'
          : 'pending';

    const next = normalizeOrderFinV6(
      cleanOid,
      {
        ...prev,
        lines: nextLines,
        supplierPayableStatus: derivedPayableStatus,
        supplierDueAt: derivedPayableStatus === 'due' || derivedPayableStatus === 'paid' ? (prev.supplierDueAt || '') : '',
        lastDueBarcode: remainingBcLine?.dueBarcode || '',
        fulfillmentStatus: nextFulfillment,
        version: (prev.version || 0) + 1,
        updatedAt: Date.now(),
        updatedBy: cleanText(actor, 60),
      },
      order
    );
    this.#data.orderFin[cleanOid] = next;
    this.#appendAudit({
      by: actor,
      action: 'barcode_due_reverted',
      entity: 'orderFin',
      entityId: cleanOid,
      before,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return { updated: true, orderFin: next };
  }

  /**
   * ثبت مرجوعی به تأمین‌کننده یا کنسلی بعد از تحویل -> اصلاح دقیق بدهی تأمین‌کننده + لاگ ممیزی (گام ۶)
   */
  recordSupplierReturnAfterDelivery(orderId, { lineId = '', returnedQty = null, returnDate = '', reason = '', actor = 'کاربر' } = {}) {
    const cleanOid = cleanText(orderId || '', 80);
    if (!cleanOid) throw new Error('شناسه سفارش الزامی است.');
    const rDate = Dates.parseJalali(returnDate || toJalaliISO())?.iso || toJalaliISO();
    this.assertPeriodOpen(rDate);

    if (!this.#data.orderFin || typeof this.#data.orderFin !== 'object') this.#data.orderFin = {};
    const prev = this.#data.orderFin[cleanOid] ? normalizeOrderFinV6(cleanOid, this.#data.orderFin[cleanOid]) : normalizeOrderFinV6(cleanOid, {});
    const before = JSON.parse(JSON.stringify(prev));
    const targetLineId = cleanText(lineId || prev.lines?.[0]?.lineId || `${cleanOid}_ln_1`, 80);

    const nextLines = (prev.lines || []).map((ln) => {
      if (ln.lineId !== targetLineId) return ln;
      const qtyToRet = returnedQty === null || returnedQty === undefined
        ? ln.qty
        : Math.max(0, Math.min(ln.qty, Math.trunc(Number(toLatinDigits(String(returnedQty))))));
      return {
        ...ln,
        returnedQty: qtyToRet,
        deliveryState: qtyToRet >= ln.qty ? 'returned_to_supplier' : ln.deliveryState,
      };
    });

    const allReturned = nextLines.length > 0 && nextLines.every((l) => (l.returnedQty || 0) >= (l.qty || 1));
    const now = Date.now();
    const next = {
      ...prev,
      lines: nextLines,
      returnedToSupplierAt: allReturned ? rDate : prev.returnedToSupplierAt || '',
      returnReason: cleanText(reason || prev.returnReason || 'مرجوعی به تأمین‌کننده', 120),
      version: (prev.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.orderFin[cleanOid] = next;
    this.#pushUndo('مرجوعی به تأمین‌کننده', () => {
      this.#data.orderFin[cleanOid] = before;
    });
    this.#appendAudit({
      by: actor,
      action: 'supplier_return_after_delivery',
      entity: 'orderFin',
      entityId: cleanOid,
      before,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  /** جستجوی کسر/جریمه تکراری برای جلوگیری از ثبت دوباره‌ی همان هزینه */
  findDuplicateSupplierCharge({ supplierId = '', orderId = '', reason = '', excludeId = '' } = {}) {
    const oid = cleanText(orderId || '', 80);
    if (!oid) return null;
    const sid = cleanText(supplierId || '', 80);
    const rsn = reason ? cleanText(reason, 40) : '';
    const list = Array.isArray(this.#data.supplierCharges) ? this.#data.supplierCharges : [];
    return (
      list.find(
        (c) =>
          c &&
          !c.deletedAt &&
          c.status !== 'voided' &&
          (!excludeId || c.id !== excludeId) &&
          c.orderId === oid &&
          (!sid || c.supplierId === sid) &&
          (!rsn || c.reason === rsn)
      ) || null
    );
  }

  /** ثبت یا ویرایش هزینه و جریمه‌ی تأمین‌کننده با ثبت یکباره‌ی خروج وجه در حساب و امکان ابطال/Undo */
  saveSupplierCharge(input, { expectedVersion = null, allowDuplicate = false, actor = 'کاربر' } = {}) {
    const check = validateSupplierChargeV6(input);
    if (!check.ok) throw new Error(check.error);
    const v = check.value;
    this.assertPeriodOpen(v.date);

    if (!Array.isArray(this.#data.supplierCharges)) this.#data.supplierCharges = [];
    const idx = input?.id ? this.#data.supplierCharges.findIndex((c) => c.id === input.id && !c.deletedAt) : -1;
    const prev = idx >= 0 ? this.#data.supplierCharges[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این هزینه همزمان در جای دیگری ویرایش شده است.');
    }

    if (!prev && !allowDuplicate && v.orderId) {
      const dup = this.findDuplicateSupplierCharge({
        supplierId: v.supplierId,
        orderId: v.orderId,
        reason: v.reason,
      });
      if (dup) {
        const err = new Error('این هزینه قبلاً برای این سفارش ثبت شده است.');
        err.code = 'DUPLICATE_SUPPLIER_CHARGE';
        err.existingCharge = dup;
        throw err;
      }
    }

    const effPayAccId =
      v.totalCost > 0
        ? cleanText(v.payFromAccountId || resolveChannelAccountId(this.#data, 'supplier') || resolveDefaultAccountId(this.#data, 'bank'), 60)
        : '';
    if (v.totalCost > 0 && !effPayAccId) {
      throw new Error('حساب پرداخت برای ثبت خروج وجه الزامی است.');
    }

    const supObj = (this.#data.suppliers || []).find((s) => s.id === v.supplierId);
    const now = Date.now();
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));

    const rec = {
      id: prev?.id || newUuid(),
      supplierId: v.supplierId,
      supplierName: v.supplierName || supObj?.name || prev?.supplierName || '',
      orderId: v.orderId,
      orderCode: v.orderCode,
      reason: v.reason,
      totalCost: v.totalCost,
      shareMode: v.shareMode,
      supplierShare: v.supplierShare,
      payFromAccountId: effPayAccId,
      date: v.date,
      note: v.note,
      receiptImageId: v.receiptImageId,
      status: prev?.status === 'voided' ? 'voided' : v.status,
      voidReason: prev?.voidReason || '',
      voidedAt: prev?.voidedAt ?? null,
      voidedBy: prev?.voidedBy || '',
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    if (idx >= 0) this.#data.supplierCharges[idx] = rec;
    else this.#data.supplierCharges.unshift(rec);

    const rLbl = SUPPLIER_CHARGE_REASON_LABELS[rec.reason] || 'کسر از تأمین‌کننده';
    const txnNote = `${rLbl}${rec.supplierName ? ` · ${rec.supplierName}` : ''}${rec.orderCode ? ` (#${rec.orderCode})` : ''}`;

    if (rec.status !== 'voided' && rec.totalCost > 0 && effPayAccId) {
      this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
        accountId: effPayAccId,
        direction: 'out',
        amount: rec.totalCost,
        date: rec.date,
        source: { type: 'supplier_charge', id: rec.id },
        note: rec.note ? `${txnNote} — ${rec.note}` : txnNote,
        receiptImageId: rec.receiptImageId,
        receiptText: '',
        status: 'confirmed',
        version: 1,
        createdAt: rec.createdAt,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
        deletedAt: null,
      }, { updateExisting: true }).list;
    } else {
      const txnKey = `supplier_charge:${rec.id}`;
      for (const t of this.#data.cashTxns || []) {
        if ((t.idempotencyKey || buildCashTxnIdempotencyKey(t.source)) === txnKey && !t.deletedAt) {
          t.deletedAt = now;
          t.status = 'reversed';
          t.version = (t.version || 1) + 1;
        }
      }
    }

    this.#pushUndo(prev ? 'ویرایش کسر/جریمه تأمین‌کننده' : 'ثبت کسر/جریمه تأمین‌کننده', () => {
      const i = this.#data.supplierCharges.findIndex((c) => c.id === rec.id);
      if (prevCopy && i >= 0) this.#data.supplierCharges[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.supplierCharges.splice(i, 1);
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({
      by: actor,
      action: prev ? 'update' : 'create',
      entity: 'supplierCharge',
      entityId: rec.id,
      before: prevCopy,
      after: rec,
    });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** باطل کردن کسر/جریمه‌ی تأمین‌کننده و برگشت تراکنش نقدی مرتبط */
  voidSupplierCharge(chargeId, { reason = 'ابطال کسر/جریمه تأمین‌کننده', actor = 'کاربر' } = {}) {
    if (!Array.isArray(this.#data.supplierCharges)) return null;
    const ch = this.#data.supplierCharges.find((c) => c && c.id === chargeId && !c.deletedAt);
    if (!ch || ch.status === 'voided') return ch || null;
    this.assertPeriodOpen(ch.date);

    const before = JSON.parse(JSON.stringify(ch));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const now = Date.now();
    ch.status = 'voided';
    ch.voidReason = cleanText(reason || 'ابطال', 200);
    ch.voidedAt = now;
    ch.voidedBy = cleanText(actor, 60);
    ch.updatedAt = now;
    ch.updatedBy = cleanText(actor, 60);
    ch.version = (ch.version || 1) + 1;

    const txnKey = `supplier_charge:${ch.id}`;
    for (const t of this.#data.cashTxns || []) {
      if ((t.idempotencyKey || buildCashTxnIdempotencyKey(t.source)) === txnKey && !t.deletedAt) {
        t.deletedAt = now;
        t.status = 'reversed';
        t.version = (t.version || 1) + 1;
      }
    }

    this.#pushUndo('ابطال کسر/جریمه تأمین‌کننده', () => {
      Object.assign(ch, before);
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'void',
      entity: 'supplierCharge',
      entityId: ch.id,
      before,
      after: ch,
    });
    this.#persist(this.#data);
    this.#emit();
    return ch;
  }

  /** بازگردانی کسر/جریمه‌ی باطل‌شده به وضعیت ثبت‌شده */
  restoreSupplierCharge(chargeId, { actor = 'کاربر' } = {}) {
    if (!Array.isArray(this.#data.supplierCharges)) return null;
    const ch = this.#data.supplierCharges.find((c) => c && c.id === chargeId && !c.deletedAt && c.status === 'voided');
    if (!ch) return null;
    this.assertPeriodOpen(ch.date);

    const before = JSON.parse(JSON.stringify(ch));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const now = Date.now();
    ch.status = 'recorded';
    ch.voidReason = '';
    ch.voidedAt = null;
    ch.voidedBy = '';
    ch.updatedAt = now;
    ch.updatedBy = cleanText(actor, 60);
    ch.version = (ch.version || 1) + 1;

    if (ch.totalCost > 0 && ch.payFromAccountId) {
      const txnKey = `supplier_charge:${ch.id}`;
      let restored = false;
      for (const t of this.#data.cashTxns || []) {
        if ((t.idempotencyKey || buildCashTxnIdempotencyKey(t.source)) === txnKey) {
          t.deletedAt = null;
          t.status = 'confirmed';
          t.version = (t.version || 1) + 1;
          restored = true;
        }
      }
      if (!restored) {
        const rLbl = SUPPLIER_CHARGE_REASON_LABELS[ch.reason] || 'کسر از تأمین‌کننده';
        this.#data.cashTxns = upsertIdempotentCashTxn(this.#data.cashTxns, {
          accountId: ch.payFromAccountId,
          direction: 'out',
          amount: ch.totalCost,
          date: ch.date,
          source: { type: 'supplier_charge', id: ch.id },
          note: `${rLbl}${ch.supplierName ? ` · ${ch.supplierName}` : ''}`,
          receiptImageId: ch.receiptImageId || '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: ch.createdAt || now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        }).list;
      }
    }

    this.#pushUndo('بازگردانی کسر/جریمه تأمین‌کننده', () => {
      Object.assign(ch, before);
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'restore',
      entity: 'supplierCharge',
      entityId: ch.id,
      before,
      after: ch,
    });
    this.#persist(this.#data);
    this.#emit();
    return ch;
  }

  /* ---- بدهی هزینه ارسال پستی مرسوله‌ها (`supplierPostagePayables`) ---- */

  #normalizePostageBarcode(raw) {
    return cleanText(toLatinDigits(String(raw || '')).replace(/\s+/g, ''), 80);
  }

  getSupplierPostagePayableByBarcode(barcode) {
    const cleanBc = this.#normalizePostageBarcode(barcode);
    if (!cleanBc) return null;
    const list = Array.isArray(this.#data.supplierPostagePayables) ? this.#data.supplierPostagePayables : [];
    return list.find((pp) => pp && !pp.deletedAt && this.#normalizePostageBarcode(pp.barcode) === cleanBc) || null;
  }

  getPostagePayablePaidAmount(postagePayableId) {
    const pid = cleanText(postagePayableId || '', 80);
    if (!pid) return 0;
    let total = 0;
    for (const p of this.#data.payments || []) {
      if (!p || p.deletedAt || p.kind !== 'supplier') continue;
      for (const al of p.allocations || []) {
        if (al?.postagePayableId === pid) {
          total += Math.max(0, Money.roundMoney(al.amount || 0));
        }
      }
    }
    return total;
  }

  /**
   * ثبت، به‌روزرسانی یا برگشت ایدمپوتنت بدهی هزینه ارسال پستی بر اساس بارکد نرمال‌شده.
   * اگر `supplierId` خالی یا `'self'` باشد یا `postagePaidBySupplier === true` یا مبلغ صفر باشد،
   * هیچ بدهی ساخته نمی‌شود (و اگر بدهی پرداخت‌نشده قبلی وجود داشت، برگشت/حذف نرم می‌شود).
   */
  upsertSupplierPostagePayable(
    {
      parcelId = '',
      barcode = '',
      supplierId = null,
      amount = 0,
      date = '',
      postagePaidBySupplier = false,
      orderId = '',
      note = '',
      id: inputIdOverride = '',
    } = {},
    { expectedVersion = null, actor = 'کاربر' } = {}
  ) {
    const cleanBc = this.#normalizePostageBarcode(barcode);
    if (!cleanBc) throw new Error('بارکد مرسوله برای ثبت بدهی هزینه ارسال الزامی است.');

    if (!Array.isArray(this.#data.supplierPostagePayables)) {
      this.#data.supplierPostagePayables = [];
    }

    const cleanSupId = supplierId === null || supplierId === undefined ? '' : cleanText(String(supplierId), 80);
    const cleanParcelId = cleanText(parcelId || '', 80);
    const cleanOrderId = cleanText(orderId || '', 80);
    const cleanNote = cleanText(note || '', 200);
    const parsedAmt = Money.parseToman(amount === '' || amount === null || amount === undefined ? 0 : amount);
    if (!parsedAmt.ok || parsedAmt.value < 0) {
      throw new Error(parsedAmt.error || 'مبلغ هزینه ارسال باید عدد صحیح نامنفی به تومان باشد.');
    }
    const amt = parsedAmt.value;
    const paidBySup = Boolean(postagePaidBySupplier);
    const shouldExist = Boolean(cleanSupId && cleanSupId !== 'self' && !paidBySup && amt > 0);

    const prevIdx = this.#data.supplierPostagePayables.findIndex(
      (pp) => pp && !pp.deletedAt && this.#normalizePostageBarcode(pp.barcode) === cleanBc
    );
    const prev = prevIdx >= 0 ? this.#data.supplierPostagePayables[prevIdx] : null;

    if (!shouldExist) {
      if (!prev) return { entry: null, action: 'none' };
      if (expectedVersion !== null && prev.version !== expectedVersion) {
        throw new ConflictError('این ردیف هزینه ارسال همزمان در جای دیگری ویرایش شده است.');
      }
      const paidAmt = this.getPostagePayablePaidAmount(prev.id);
      if (paidAmt > 0) {
        throw new Error('این هزینه ارسال پرداخت/تسویه شده است و بدون لغو پرداخت قابل تغییر یا حذف نیست.');
      }
      this.assertPeriodOpen(prev.date);
      const before = JSON.parse(JSON.stringify(prev));
      const now = Date.now();
      prev.deletedAt = now;
      prev.updatedAt = now;
      prev.updatedBy = cleanText(actor, 60);
      prev.version = (prev.version || 1) + 1;
      const after = JSON.parse(JSON.stringify(prev));
      this.#pushUndo('برگشت بدهی هزینه ارسال پستی', () => {
        Object.assign(prev, before);
      });
      this.#appendAudit({
        by: actor,
        action: 'reverse',
        entity: 'supplierPostagePayable',
        entityId: prev.id,
        before,
        after,
      });
      this.#persist(this.#data);
      this.#emit();
      return { entry: prev, action: 'reversed' };
    }

    const parsedDate = Dates.parseJalali(date || toJalaliISO());
    if (!parsedDate) throw new Error('تاریخ هزینه ارسال معتبر نیست.');
    this.assertPeriodOpen(parsedDate.iso);

    if (prev) {
      if (expectedVersion !== null && prev.version !== expectedVersion) {
        throw new ConflictError('این ردیف هزینه ارسال همزمان در جای دیگری ویرایش شده است.');
      }
      const nextDate = parsedDate.iso;
      const nextParcelId = cleanParcelId || prev.parcelId || '';
      const nextOrderId = cleanOrderId || prev.orderId || '';
      const nextNote = cleanNote !== '' ? cleanNote : (prev.note || '');
      const financialChanged =
        prev.supplierId !== cleanSupId ||
        Math.round(Number(prev.amount || 0)) !== amt ||
        prev.date !== nextDate;

      if (!financialChanged && prev.parcelId === nextParcelId && prev.orderId === nextOrderId && prev.note === nextNote) {
        return { entry: prev, action: 'unchanged' };
      }

      if (financialChanged) {
        const paidAmt = this.getPostagePayablePaidAmount(prev.id);
        if (paidAmt > 0) {
          throw new Error('این هزینه ارسال پرداخت/تسویه شده است و بدون لغو پرداخت قابل تغییر نیست.');
        }
        if (prev.date !== nextDate) this.assertPeriodOpen(prev.date);
      }

      const before = JSON.parse(JSON.stringify(prev));
      const now = Date.now();
      const updated = {
        ...prev,
        supplierId: cleanSupId,
        parcelId: nextParcelId,
        barcode: cleanBc,
        amount: amt,
        date: nextDate,
        orderId: nextOrderId,
        note: nextNote,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
        version: (prev.version || 1) + 1,
      };
      this.#data.supplierPostagePayables[prevIdx] = updated;
      this.#pushUndo('ویرایش بدهی هزینه ارسال پستی', () => {
        const i = this.#data.supplierPostagePayables.findIndex((x) => x.id === updated.id);
        if (i >= 0) this.#data.supplierPostagePayables[i] = before;
      });
      this.#appendAudit({
        by: actor,
        action: 'update',
        entity: 'supplierPostagePayable',
        entityId: updated.id,
        before,
        after: updated,
      });
      this.#persist(this.#data);
      this.#emit();
      return { entry: updated, action: 'updated' };
    }

    const now = Date.now();
    const rec = {
      id: cleanText(inputIdOverride || newUuid(), 80),
      supplierId: cleanSupId,
      parcelId: cleanParcelId,
      barcode: cleanBc,
      amount: amt,
      date: parsedDate.iso,
      orderId: cleanOrderId,
      note: cleanNote,
      deletedAt: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.supplierPostagePayables.unshift(rec);
    this.#pushUndo('ثبت بدهی هزینه ارسال پستی', () => {
      const i = this.#data.supplierPostagePayables.findIndex((x) => x.id === rec.id);
      if (i >= 0) this.#data.supplierPostagePayables.splice(i, 1);
    });
    this.#appendAudit({
      by: actor,
      action: 'create',
      entity: 'supplierPostagePayable',
      entityId: rec.id,
      before: null,
      after: rec,
    });
    this.#persist(this.#data);
    this.#emit();
    return { entry: rec, action: 'created' };
  }

  /** شناسه قطعی بدهی پست بر اساس بارکد (ضد تکرار حتی بین دو دستگاه حسابدار) */
  makeDeterministicPostagePayableId(barcode) {
    const cleanBc = this.#normalizePostageBarcode(barcode);
    return cleanBc ? `pp_bc_${cleanBc}` : '';
  }

  /** بررسی وجود هرگونه بدهی پست (حتی برگشت‌خورده/حذف‌نرم‌شده) برای یک بارکد */
  getAnySupplierPostagePayableByBarcode(barcode) {
    const cleanBc = this.#normalizePostageBarcode(barcode);
    if (!cleanBc) return null;
    const list = Array.isArray(this.#data.supplierPostagePayables) ? this.#data.supplierPostagePayables : [];
    return list.find((pp) => pp && this.#normalizePostageBarcode(pp.barcode) === cleanBc) || null;
  }

  /**
   * تبدیل مرسوله‌های `postagePending: true` (ثبت‌شده توسط operator/packer) به بدهی پستی
   * روی دستگاه مدیر یا حسابدار:
   * - فقط `postagePending === true`
   * - شناسه قطعی بر اساس بارکد (بدون تکرار حتی با دو دستگاه حسابدار)
   * - اگر هر بدهی (حتی برگشت‌خورده) برای آن بارکد باشد، دوباره ساخته نمی‌شود
   * - اگر دوره بسته باشد، pending می‌ماند و هشدار برمی‌گرداند
   */
  reconcilePendingPostageParcels(parcels = [], { actor = 'مدیر', directory = [] } = {}) {
    const created = [];
    const convertedParcelIds = [];
    const skippedExisting = [];
    const skippedNonSupplier = [];
    const skippedClosedPeriod = [];
    const warnings = [];

    if (!Array.isArray(this.#data.supplierPostagePayables)) {
      this.#data.supplierPostagePayables = [];
    }

    for (const p of Array.isArray(parcels) ? parcels : []) {
      if (!p || p.postagePending !== true || p.deletedAt) continue;
      const cleanBc = this.#normalizePostageBarcode(p.barcode);
      if (!cleanBc) continue;
      const amt = Math.round(Number(p.postageCost || 0));
      const supId = String(p.supplierId || '').trim();
      const resolvedSup = resolveSupplier({ supplierId: supId }, directory, this.#data.suppliers || []);
      if (!supId || supId === 'self' || resolvedSup?.isSelf || resolvedSup?.isWarehouse || p.postagePaidBySupplier || amt <= 0) {
        skippedNonSupplier.push(p.id);
        convertedParcelIds.push(p.id);
        continue;
      }
      // اگر برای این بارکد قبلاً بدهی (حتی برگشت‌خورده) وجود دارد، دوباره نساز
      const anyExisting = this.getAnySupplierPostagePayableByBarcode(cleanBc);
      if (anyExisting) {
        skippedExisting.push(p.id);
        convertedParcelIds.push(p.id);
        continue;
      }
      const detId = this.makeDeterministicPostagePayableId(cleanBc);
      if (this.#data.supplierPostagePayables.some((x) => x && x.id === detId)) {
        skippedExisting.push(p.id);
        convertedParcelIds.push(p.id);
        continue;
      }
      const pDate = p.date || toJalaliISO();
      try {
        this.assertPeriodOpen(pDate);
      } catch (err) {
        skippedClosedPeriod.push({ parcelId: p.id, barcode: cleanBc, date: pDate, reason: err?.message || 'دوره بسته است' });
        warnings.push(`مرسوله ${cleanBc} در دوره بسته (${pDate}) است و در حالت انتظار باقی ماند.`);
        continue;
      }
      const finalSupId = resolvedSup && !resolvedSup.isSelf && !resolvedSup.isWarehouse ? resolvedSup.id : supId;
      const now = Date.now();
      const rec = {
        id: detId,
        supplierId: finalSupId,
        parcelId: cleanText(p.id || '', 80),
        barcode: cleanBc,
        amount: amt,
        date: pDate,
        orderId: cleanText(p.orderId || '', 80),
        note: cleanText(`ثبت خودکار از رسید در انتظار (${p.postageCreatedBy || 'کاربر'})`, 200),
        deletedAt: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: cleanText(actor, 60),
      };
      this.#data.supplierPostagePayables.unshift(rec);
      this.#appendAudit({ by: actor, action: 'create', entity: 'supplierPostagePayable', entityId: rec.id, before: null, after: rec });
      created.push(rec);
      convertedParcelIds.push(p.id);
    }

    if (created.length > 0) {
      this.#persist(this.#data);
      this.#emit();
    }
    return { created, convertedParcelIds, skippedExisting, skippedNonSupplier, skippedClosedPeriod, warnings };
  }

  /** گزارش مرسوله‌های قدیمیِ دارای هزینه پستی ولی بدون بدهی (صرفاً گزارش برای تأیید تک‌به‌تک مدیر) */
  findLegacyPostageParcelsWithoutPayable(parcels = [], directory = []) {
    const report = [];
    for (const p of Array.isArray(parcels) ? parcels : []) {
      if (!p || p.deletedAt || p.postagePending === true) continue;
      if (p.postagePaidBySupplier) continue;
      const amt = Math.round(Number(p.postageCost || 0));
      if (amt <= 0) continue;
      const supId = String(p.supplierId || '').trim();
      if (!supId || supId === 'self') continue;
      const resolvedSup = resolveSupplier({ supplierId: supId }, directory, this.#data.suppliers || []);
      if (resolvedSup?.isSelf || resolvedSup?.isWarehouse) continue;
      if (this.getAnySupplierPostagePayableByBarcode(p.barcode)) continue;
      report.push({
        parcelId: p.id,
        barcode: p.barcode,
        date: p.date || '',
        supplierId: supId,
        supplierName: resolvedSup?.name || supId,
        amount: amt,
        orderId: p.orderId || '',
      });
    }
    return report;
  }

  /** برگشت/حذف نرم بدهی هزینه ارسال یک مرسوله (با بررسی قفل دوره، تسویه‌نشدن و دلیل اختیاری/اجباری) */
  reverseSupplierPostagePayable(
    { parcelId = '', barcode = '', expectedVersion = null, reason = '', requireReason = false } = {},
    { actor = 'کاربر' } = {}
  ) {
    if (!Array.isArray(this.#data.supplierPostagePayables)) {
      return { reversed: false, entry: null };
    }
    const cleanReason = cleanText(reason || '', 200);
    if (requireReason && !cleanReason) {
      throw new Error('ثبت دلیل برای حذف دستی بدهی هزینه ارسال الزامی است.');
    }
    const cleanBc = this.#normalizePostageBarcode(barcode);
    const cleanParcelId = cleanText(parcelId || '', 80);
    const entry = this.#data.supplierPostagePayables.find(
      (pp) =>
        pp &&
        !pp.deletedAt &&
        ((cleanBc && this.#normalizePostageBarcode(pp.barcode) === cleanBc) ||
          (cleanParcelId && pp.parcelId === cleanParcelId))
    );
    if (!entry) return { reversed: false, entry: null };
    if (expectedVersion !== null && entry.version !== expectedVersion) {
      throw new ConflictError('این ردیف هزینه ارسال همزمان در جای دیگری ویرایش شده است.');
    }
    const paidAmt = this.getPostagePayablePaidAmount(entry.id);
    if (paidAmt > 0) {
      throw new Error('این هزینه ارسال پرداخت/تسویه شده است و بدون لغو پرداخت قابل حذف نیست.');
    }
    this.assertPeriodOpen(entry.date);

    const before = JSON.parse(JSON.stringify(entry));
    const now = Date.now();
    entry.deletedAt = now;
    entry.updatedAt = now;
    entry.updatedBy = cleanText(actor, 60);
    entry.version = (entry.version || 1) + 1;
    if (cleanReason) {
      entry.reversalReason = cleanReason;
      entry.note = cleanText(`${entry.note ? `${entry.note} · ` : ''}${cleanReason}`, 200);
    }
    const after = JSON.parse(JSON.stringify(entry));

    this.#pushUndo('حذف بدهی هزینه ارسال پستی', () => {
      Object.assign(entry, before);
    });
    this.#appendAudit({
      by: actor,
      action: 'delete',
      entity: 'supplierPostagePayable',
      entityId: entry.id,
      before,
      after,
      ...(cleanReason ? { reason: cleanReason } : {}),
    });
    this.#persist(this.#data);
    this.#emit();
    return { reversed: true, entry };
  }

  saveSupplierPurchase(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = Validator.validateSupplierPurchase(input);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(check.value.date);

    if (!Array.isArray(this.#data.supplierPurchases)) this.#data.supplierPurchases = [];
    const idx = input.id ? this.#data.supplierPurchases.findIndex((p) => p.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.supplierPurchases[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این خرید انبار همزمان در دستگاه دیگری ویرایش شده است.');
    }

    const now = Date.now();
    const paidNow = Boolean(input.paidNow);
    const paidFromAccountId = paidNow
      ? cleanText(input.paidFromAccountId || resolveDefaultAccountId(this.#data, 'bank'), 60)
      : '';

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const prevInvCopy = JSON.parse(JSON.stringify(this.#data.inventory || []));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));

    // به‌روزرسانی میانگین موزون انبار فقط در ثبت جدید خرید عمده
    const linkedItems = check.value.items.map((it) => {
      if (prev) return it;
      let inv = this.#data.inventory.find(
        (x) => (it.warehouseItemId && x.id === it.warehouseItemId) || (it.sku && x.sku === it.sku)
      );
      if (!inv) {
        inv = {
          id: newUuid(),
          sku: it.sku || `SKU-${Math.floor(1000 + Math.random() * 9000)}`,
          name: it.name,
          color: it.color,
          size: it.size,
          qty: it.qty,
          avgCost: it.unitCost,
          minQty: 2,
          lastMovedDate: check.value.date,
          version: 1,
        };
        this.#data.inventory.unshift(inv);
      } else {
        const prevVal = inv.qty * inv.avgCost;
        const addVal = it.qty * it.unitCost;
        const nextQty = inv.qty + it.qty;
        inv.avgCost = nextQty > 0 ? Money.roundMoney((prevVal + addVal) / nextQty) : inv.avgCost;
        inv.qty = nextQty;
        inv.lastMovedDate = check.value.date;
        inv.version = (inv.version || 1) + 1;
      }
      return { ...it, warehouseItemId: inv.id, sku: inv.sku };
    });

    const rec = {
      id: prev?.id || newUuid(),
      date: check.value.date,
      supplierName: cleanText(input.supplierName || '', 80) || null,
      items: linkedItems,
      total: check.value.total,
      paidFromAccountId: paidFromAccountId || null,
      paidNow,
      note: cleanText(input.note || '', 220),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    if (idx >= 0) this.#data.supplierPurchases[idx] = rec;
    else this.#data.supplierPurchases.unshift(rec);

    if (paidNow && paidFromAccountId) {
      this.#data.cashTxns = upsertIdempotentCashTxn(
        this.#data.cashTxns,
        {
          accountId: paidFromAccountId,
          direction: 'out',
          amount: rec.total,
          date: rec.date,
          source: { type: 'supplier_payment', id: `purchase_${rec.id}` },
          note: `خرید عمده انبار${rec.supplierName ? ` از ${rec.supplierName}` : ''}`,
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        },
        { updateExisting: true }
      ).list;
    } else {
      // If the paid-now flag is switched off, reverse the original idempotent
      // cash entry instead of leaving a stale bank/cash outflow behind.
      const sourceId = `purchase_${rec.id}`;
      this.#data.cashTxns = (this.#data.cashTxns || []).map((txn) => {
        if (!txn || txn.source?.type !== 'supplier_payment' || txn.source?.id !== sourceId || txn.deletedAt) {
          return txn;
        }
        return {
          ...txn,
          deletedAt: now,
          status: 'reversed',
          version: (txn.version || 1) + 1,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
      });
    }

    this.#pushUndo(prev ? 'ویرایش خرید انبار' : 'ثبت خرید عمده انبار', () => {
      const i = this.#data.supplierPurchases.findIndex((p) => p.id === rec.id);
      if (prevCopy && i >= 0) this.#data.supplierPurchases[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.supplierPurchases.splice(i, 1);
      this.#data.inventory = prevInvCopy;
      this.#data.cashTxns = prevTxnsCopy;
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'supplierPurchase', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  saveSupplierDispatch(
    input,
    { expectedVersion = null, actor = 'کاربر', allowDuplicateOverride = false, overrideReason = '' } = {}
  ) {
    const check = Validator.validateSupplierDispatch(input);
    if (!check.ok) throw new Error(check.error);
    if (!Array.isArray(this.#data.supplierDispatches)) this.#data.supplierDispatches = [];
    const idx = input.id ? this.#data.supplierDispatches.findIndex((d) => d.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.supplierDispatches[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این لیست ارسال به تأمین‌کننده همزمان تغییر کرده است.');
    }

    const effectiveStatus = DISPATCH_STATUSES.includes(input.status)
      ? input.status
      : (prev?.status || 'sent');

    // جلوگیری از ارسال تکراری خط کالا در چند لیست فعال، مگر با تأیید و دلیل مشخص در ممیزی
    const duplicateConflicts = effectiveStatus === 'cancelled'
      ? []
      : findAlreadyDispatchedLineConflicts(check.value.lineIds, this.#data.supplierDispatches, prev?.id || '');
    const effOverrideReason = cleanText(
      overrideReason || check.value.overrideDuplicateReason || prev?.overrideDuplicateReason || '',
      240
    );
    const hasOverride = Boolean(allowDuplicateOverride || input.allowDuplicateOverride);
    if (duplicateConflicts.length > 0 && !prev) {
      if (!hasOverride) {
        throw new Error(
          `${faNumber(duplicateConflicts.length)} خط انتخاب‌شده قبلاً در لیست ارسال دیگری ثبت شده است؛ برای ارسال مجدد، تأیید ارسال تکراری و ذکر دلیل الزامی است.`
        );
      }
      if (!effOverrideReason) {
        throw new Error('برای ارسال مجدد اقلام قبلاً ارسال‌شده، ذکر دلیل اجباری است.');
      }
    }

    const now = Date.now();
    const sentAtVal = cleanText(input.sentAt || prev?.sentAt || toJalaliISO(), 30);
    const rec = {
      id: prev?.id || newUuid(),
      supplierId: check.value.supplierId,
      orderIds: check.value.orderIds,
      lineIds: check.value.lineIds,
      mode: check.value.mode,
      includeCustomerPii: check.value.includeCustomerPii,
      customerPiiFields: check.value.customerPiiFields,
      includeBuyPrice: check.value.includeBuyPrice,
      deliveryMode: check.value.deliveryMode,
      toUsSubMode: check.value.toUsSubMode,
      carrierId: check.value.carrierId,
      trackingCode: check.value.trackingCode,
      sentAt: sentAtVal,
      sentBy: cleanText(input.sentBy || prev?.sentBy || actor, 60),
      status: effectiveStatus,
      receivedAt: cleanText(input.receivedAt ?? prev?.receivedAt ?? '', 30),
      checkedAt: cleanText(input.checkedAt ?? prev?.checkedAt ?? '', 30),
      checkedBy: cleanText(input.checkedBy ?? prev?.checkedBy ?? '', 60),
      shippedAt: cleanText(input.shippedAt ?? prev?.shippedAt ?? '', 30),
      checkResult: input.checkResult ?? prev?.checkResult ?? null,
      overrideDuplicateReason: duplicateConflicts.length > 0 ? effOverrideReason : (prev?.overrideDuplicateReason || ''),
      note: cleanText(input.note ?? prev?.note ?? '', 240),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (idx >= 0) this.#data.supplierDispatches[idx] = rec;
    else this.#data.supplierDispatches.unshift(rec);

    this.#pushUndo('ثبت لیست ارسال به تأمین‌کننده', () => {
      const i = this.#data.supplierDispatches.findIndex((d) => d.id === rec.id);
      if (prevCopy && i >= 0) this.#data.supplierDispatches[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.supplierDispatches.splice(i, 1);
    });

    if (duplicateConflicts.length > 0 && effOverrideReason) {
      this.#appendAudit({
        by: actor,
        action: 'duplicate_override',
        entity: 'supplierDispatch',
        entityId: rec.id,
        before: { conflictLineIds: duplicateConflicts.map((c) => c.lineId) },
        after: { reason: effOverrideReason, lineIds: rec.lineIds },
      });
    } else {
      this.#appendAudit({
        by: actor,
        action: prev ? 'update' : 'create',
        entity: 'supplierDispatch',
        entityId: rec.id,
        before: prevCopy,
        after: rec,
      });
    }
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  updateSupplierDispatchStatus(
    dispatchId,
    nextStatus,
    details = {},
    { expectedVersion = null, actor = 'کاربر' } = {}
  ) {
    if (!DISPATCH_STATUSES.includes(nextStatus)) {
      throw new Error('وضعیت لیست ارسال معتبر نیست.');
    }
    if (!Array.isArray(this.#data.supplierDispatches)) this.#data.supplierDispatches = [];
    const idx = this.#data.supplierDispatches.findIndex((d) => d.id === dispatchId && !d.deletedAt);
    if (idx < 0) throw new Error('لیست ارسال موردنظر یافت نشد.');
    const prev = this.#data.supplierDispatches[idx];
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      throw new ConflictError('این لیست ارسال همزمان در جای دیگری تغییر کرده است.');
    }
    const prevCopy = JSON.parse(JSON.stringify(prev));
    const today = toJalaliISO();
    const now = Date.now();
    const updated = {
      ...prev,
      status: nextStatus,
      sentAt: nextStatus === 'sent' && !prev.sentAt ? today : prev.sentAt,
      receivedAt:
        (nextStatus === 'received_pending_check' || nextStatus === 'checked')
          ? cleanText(details.receivedAt || prev.receivedAt || today, 30)
          : prev.receivedAt,
      checkedAt:
        nextStatus === 'checked' ? cleanText(details.checkedAt || today, 30) : prev.checkedAt,
      checkedBy:
        nextStatus === 'checked' ? cleanText(details.checkedBy || actor, 60) : prev.checkedBy,
      shippedAt:
        nextStatus === 'shipped' ? cleanText(details.shippedAt || today, 30) : prev.shippedAt,
      carrierId: details.carrierId !== undefined ? cleanText(details.carrierId, 40) : (prev.carrierId || ''),
      trackingCode: details.trackingCode !== undefined
        ? cleanText(toLatinDigits(String(details.trackingCode || '')).trim(), 80)
        : (prev.trackingCode || ''),
      note: details.note !== undefined ? cleanText(details.note, 240) : prev.note,
      version: (prev.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.supplierDispatches[idx] = updated;
    this.#pushUndo('تغییر وضعیت لیست ارسال تأمین‌کننده', () => {
      const i = this.#data.supplierDispatches.findIndex((d) => d.id === updated.id);
      if (i >= 0) this.#data.supplierDispatches[i] = prevCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'status_change',
      entity: 'supplierDispatch',
      entityId: updated.id,
      before: { status: prevCopy.status },
      after: { status: updated.status, note: updated.note },
    });
    this.#persist(this.#data);
    this.#emit();
    return updated;
  }

  /**
   * ثبت «دریافت و کنترل شد» برای لیست‌های ارسال به ما (`to_us`)
   * با ثبت نتیجه کنترل کیفی/تعداد (discrepancyNote) و امکان ایجاد خودکار رسید تحویل به انبار
   */
  receiveAndCheckSupplierDispatch(
    dispatchId,
    {
      ok = true,
      qtyMismatch = false,
      discrepancyNote = '',
      receivedAt = '',
      createWarehouseDelivery = false,
      deliveryInput = null,
    } = {},
    { actor = 'کاربر' } = {}
  ) {
    if (!Array.isArray(this.#data.supplierDispatches)) this.#data.supplierDispatches = [];
    const idx = this.#data.supplierDispatches.findIndex((d) => d.id === dispatchId && !d.deletedAt);
    if (idx < 0) throw new Error('لیست ارسال موردنظر یافت نشد.');
    const prev = this.#data.supplierDispatches[idx];
    const prevCopy = JSON.parse(JSON.stringify(prev));
    const prevDeliveriesCopy = JSON.parse(JSON.stringify(this.#data.supplierDeliveries || []));

    const today = toJalaliISO();
    const parsedRec = receivedAt ? Dates.parseJalali(receivedAt) : Dates.parseJalali(today);
    if (!parsedRec) throw new Error('تاریخ دریافت معتبر نیست.');

    const cleanNote = cleanText(discrepancyNote || '', 260);
    if ((!ok || qtyMismatch) && !cleanNote) {
      throw new Error('در صورت وجود مغایرت تعداد یا کیفیت، ثبت شرح مغایرت الزامی است.');
    }

    let createdDelivery = null;
    if (createWarehouseDelivery && deliveryInput && Array.isArray(deliveryInput.lines) && deliveryInput.lines.length) {
      createdDelivery = this.saveSupplierDelivery(
        {
          ...deliveryInput,
          supplierId: deliveryInput.supplierId || prev.supplierId,
          deliveredAt: deliveryInput.deliveredAt || parsedRec.iso,
          mode: deliveryInput.mode || (prev.toUsSubMode === 'post_to_us' ? 'post' : 'warehouse'),
          carrierId: deliveryInput.carrierId || prev.carrierId || '',
          trackingCode: deliveryInput.trackingCode || prev.trackingCode || '',
          checkedBy: deliveryInput.checkedBy || actor,
          checkStatus: ok && !qtyMismatch ? 'ok' : 'discrepancy',
          discrepancyNote: cleanNote,
        },
        { actor }
      );
    }

    const curIdx = this.#data.supplierDispatches.findIndex((d) => d.id === dispatchId);
    const now = Date.now();
    const updated = {
      ...this.#data.supplierDispatches[curIdx],
      status: 'checked',
      receivedAt: prev.receivedAt || parsedRec.iso,
      checkedAt: parsedRec.iso,
      checkedBy: cleanText(actor, 60),
      checkResult: {
        ok: Boolean(ok && !qtyMismatch),
        qtyMismatch: Boolean(qtyMismatch),
        discrepancyNote: cleanNote,
        checkedAt: parsedRec.iso,
        checkedBy: cleanText(actor, 60),
        deliveryId: createdDelivery?.id || null,
      },
      version: (this.#data.supplierDispatches[curIdx].version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.supplierDispatches[curIdx] = updated;

    this.#pushUndo('دریافت و کنترل لیست ارسال تأمین‌کننده', () => {
      const i = this.#data.supplierDispatches.findIndex((d) => d.id === updated.id);
      if (i >= 0) this.#data.supplierDispatches[i] = prevCopy;
      this.#data.supplierDeliveries = prevDeliveriesCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'receive_and_check',
      entity: 'supplierDispatch',
      entityId: updated.id,
      before: { status: prevCopy.status },
      after: { status: updated.status, checkResult: updated.checkResult },
    });
    this.#persist(this.#data);
    this.#emit();
    return { dispatch: updated, delivery: createdDelivery };
  }

  softDeleteSupplierDispatch(dispatchId, { reason = '', actor = 'کاربر' } = {}) {
    if (!Array.isArray(this.#data.supplierDispatches)) return;
    const idx = this.#data.supplierDispatches.findIndex((d) => d.id === dispatchId && !d.deletedAt);
    if (idx < 0) return;
    const prevCopy = JSON.parse(JSON.stringify(this.#data.supplierDispatches[idx]));
    const now = Date.now();
    this.#data.supplierDispatches[idx] = {
      ...prevCopy,
      status: 'cancelled',
      deletedAt: now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#pushUndo('حذف لیست ارسال تأمین‌کننده', () => {
      const i = this.#data.supplierDispatches.findIndex((d) => d.id === prevCopy.id);
      if (i >= 0) this.#data.supplierDispatches[i] = prevCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'soft_delete',
      entity: 'supplierDispatch',
      entityId: prevCopy.id,
      before: prevCopy,
      after: { deletedAt: now, reason: cleanText(reason, 180) },
    });
    this.#persist(this.#data);
    this.#emit();
  }

  saveDiscountBatch(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = Validator.validateDiscountBatch(input);
    if (!check.ok) throw new Error(check.error);
    if (input.fromDate) this.assertPeriodOpen(input.fromDate);
    if (!Array.isArray(this.#data.discountBatches)) this.#data.discountBatches = [];
    const idx = input.id ? this.#data.discountBatches.findIndex((b) => b.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.discountBatches[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این دسته تخفیف همزمان در جای دیگری ویرایش شده است.');
    }
    const now = Date.now();
    const rec = {
      id: prev?.id || newUuid(),
      platform: check.value.platform,
      mode: input.mode === 'by_ref' ? 'by_ref' : 'bulk',
      fromDate: input.fromDate ? Dates.parseJalali(input.fromDate).iso : '',
      toDate: input.toDate ? Dates.parseJalali(input.toDate).iso : '',
      totalAmount: check.value.totalAmount,
      splitMode: ['proportional', 'equal', 'selected'].includes(input.splitMode) ? input.splitMode : 'proportional',
      adjustments: Array.isArray(input.adjustments) ? input.adjustments : [],
      status: input.status === 'applied' ? 'applied' : (prev?.status || 'draft'),
      reason: cleanText(input.reason ?? prev?.reason ?? '', 220),
      signature: cleanText(input.signature ?? prev?.signature ?? '', 400),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (idx >= 0) this.#data.discountBatches[idx] = rec;
    else this.#data.discountBatches.unshift(rec);
    this.#pushUndo('ثبت دسته تخفیف پلتفرم', () => {
      const i = this.#data.discountBatches.findIndex((b) => b.id === rec.id);
      if (prevCopy && i >= 0) this.#data.discountBatches[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.discountBatches.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'discountBatch', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /**
   * تأیید و اعمال قطعی دسته تخفیف پلتفرم (گام ۹):
   * - بررسی مجوز و جلوگیری از اعمال دوباره همان دسته یا همان امضا
   * - کنترل قفل ماه بسته (مسدود یا تعدیل ماه جاری با تاریخ باز، یا بازکردن با acc.unlock)
   * - درج سهم هر سفارش روی orderFin (بدون تغییر مبلغ اصلی فروش) و نگهداری بستانکاری برای سفارش‌های تسویه‌شده
   * - قابلیت Undo کامل و لاگ ممیزی فقط‌افزودنی
   */
  applyDiscountBatch(
    previewOrInput,
    { role = null, reason = '', closedPeriodMode = 'block', adjustmentDate = '', actor = 'کاربر', orders = null } = {}
  ) {
    if (role && !role.isAdmin && !hasPermission(role, 'acc.edit') && !hasPermission(role, 'acc.settle')) {
      throw new Error('شما مجوز ثبت یا اعمال تخفیف پلتفرم را ندارید.');
    }
    const cleanReason = cleanText(reason || previewOrInput?.reason || '', 220);
    if (cleanReason.length < 3) {
      throw new Error('ثبت دلیل/توضیح برای اعمال دسته تخفیف پلتفرم الزامی است.');
    }
    const adjustments = Array.isArray(previewOrInput?.adjustments) ? previewOrInput.adjustments : [];
    if (!adjustments.length) {
      throw new Error('هیچ ردیف تعدیلی برای اعمال وجود ندارد.');
    }

    const totalSum = adjustments.reduce((s, a) => s + Money.roundMoney(a?.amount || 0), 0);
    const check = Validator.validateDiscountBatch({
      platform: previewOrInput.platform,
      totalAmount: totalSum,
      fromDate: previewOrInput.fromDate || '',
      toDate: previewOrInput.toDate || '',
      adjustments,
    });
    if (!check.ok) throw new Error(check.error);

    if (!Array.isArray(this.#data.discountBatches)) this.#data.discountBatches = [];

    // جلوگیری از اعمال دوباره همان دسته (بر اساس id یا امضای محتوا)
    if (previewOrInput.id) {
      const existingById = this.#data.discountBatches.find((b) => b && !b.deletedAt && b.id === previewOrInput.id);
      if (existingById && existingById.status === 'applied') {
        throw new Error('این دسته تخفیف قبلاً اعمال شده است و امکان اعمال مجدد آن وجود ندارد.');
      }
    }

    const sig = cleanText(
      previewOrInput.signature ||
        computeDiscountBatchSignature({
          platform: check.value.platform,
          mode: previewOrInput.mode || 'bulk',
          fromDate: previewOrInput.fromDate || '',
          toDate: previewOrInput.toDate || '',
          adjustments,
        }),
      400
    );
    const duplicateApplied = this.#data.discountBatches.find(
      (b) => b && !b.deletedAt && b.status === 'applied' && b.signature && b.signature === sig
    );
    if (duplicateApplied) {
      throw new Error('این دسته تخفیف دقیقاً با همین سفارش‌ها و مبالغ قبلاً اعمال شده است.');
    }

    // بررسی قفل دوره ماه‌ها
    const orderById = new Map((orders || []).map((o) => [o.id, o]));
    const closedMonths = new Set();
    let latestOrderDate = previewOrInput.toDate || '';
    for (const adj of adjustments) {
      const ordDate = adj.orderDate || orderById.get(adj.orderId)?.date || previewOrInput.toDate || previewOrInput.fromDate || '';
      if (ordDate && (!latestOrderDate || ordDate > latestOrderDate)) latestOrderDate = ordDate;
      if (ordDate && this.isPeriodClosed(ordDate)) {
        const p = Dates.parseJalali(ordDate);
        if (p?.ym) closedMonths.add(p.ym);
      }
    }

    let isPriorPeriodAdjustment = false;
    let effectiveAdjDate = '';
    if (closedMonths.size > 0) {
      if (closedPeriodMode === 'current_month_adjustment') {
        const rawAdjDate = adjustmentDate || previewOrInput.adjustmentDate || toJalaliISO();
        const parsedAdj = Dates.parseJalali(rawAdjDate);
        if (!parsedAdj) throw new Error('تاریخ تعدیل ماه جاری معتبر نیست.');
        this.assertPeriodOpen(parsedAdj.iso);
        isPriorPeriodAdjustment = true;
        effectiveAdjDate = parsedAdj.iso;
      } else {
        throw new Error(
          `ماه بسته است (${Array.from(closedMonths).map((m) => faNumber(m)).join('، ')})؛ برای اعمال یا ابتدا دوره را با مجوز سرپرست (acc.unlock) باز کنید یا گزینه «ثبت به‌عنوان تعدیل ماه جاری» را انتخاب نمایید.`
        );
      }
    } else if (previewOrInput.toDate) {
      this.assertPeriodOpen(previewOrInput.toDate);
    }

    const now = Date.now();
    const todayIso = toJalaliISO();
    const effectiveDate = isPriorPeriodAdjustment ? effectiveAdjDate : (latestOrderDate || todayIso);
    const prevFinMapCopy = JSON.parse(JSON.stringify(this.#data.orderFin || {}));
    const prevBatchesCopy = JSON.parse(JSON.stringify(this.#data.discountBatches || []));

    const existingIdx = previewOrInput.id ? this.#data.discountBatches.findIndex((b) => b.id === previewOrInput.id) : -1;
    const prevBatch = existingIdx >= 0 ? this.#data.discountBatches[existingIdx] : null;
    const batchId = prevBatch?.id || newUuid();

    let settledCreditTotal = 0;
    const normalizedAdjustments = adjustments.map((a) => {
      const oid = cleanText(a.orderId, 80);
      const amt = Money.roundMoney(a.amount || 0);
      const existingFin = this.#data.orderFin?.[oid] || null;
      const isSettled = Boolean(a.settledAtApply || a.isSettled || existingFin?.settleStatus === 'settled');
      if (isSettled) settledCreditTotal += amt;

      const ord = orderById.get(oid) || null;
      const baseFin = normalizeOrderFinV6(oid, existingFin || { buy: 0, payChannel: check.value.platform }, ord);
      if (isPriorPeriodAdjustment) {
        baseFin.priorPeriodDiscount = Math.max(0, Money.roundMoney(baseFin.priorPeriodDiscount || 0)) + amt;
      } else {
        baseFin.platformDiscount = Math.max(0, Money.roundMoney(baseFin.platformDiscount || 0)) + amt;
      }
      baseFin.discountBatchIds = Array.from(new Set([...(baseFin.discountBatchIds || []), batchId]));
      baseFin.version = (existingFin?.version || 0) + 1;
      baseFin.updatedAt = now;
      baseFin.updatedBy = cleanText(actor, 60);
      this.#data.orderFin[oid] = baseFin;

      return {
        orderId: oid,
        code: cleanText(a.code || ord?.code || '', 40),
        ref: cleanText(a.ref || baseFin.platformOrderRef || '', 80),
        amount: amt,
        orderDate: cleanText(a.orderDate || ord?.date || '', 20),
        settledAtApply: isSettled,
        settlementCreditAmount: isSettled ? amt : 0,
      };
    });

    const rec = {
      id: batchId,
      platform: check.value.platform,
      mode: previewOrInput.mode === 'by_ref' ? 'by_ref' : 'bulk',
      fromDate: previewOrInput.fromDate ? Dates.parseJalali(previewOrInput.fromDate)?.iso || '' : '',
      toDate: previewOrInput.toDate ? Dates.parseJalali(previewOrInput.toDate)?.iso || '' : '',
      totalAmount: totalSum,
      settledCreditTotal,
      splitMode: ['proportional', 'equal', 'selected'].includes(previewOrInput.splitMode)
        ? previewOrInput.splitMode
        : 'proportional',
      adjustments: normalizedAdjustments,
      status: 'applied',
      reason: cleanReason,
      signature: sig,
      isPriorPeriodAdjustment,
      adjustmentDate: effectiveAdjDate,
      adjustmentYm: effectiveAdjDate ? effectiveAdjDate.slice(0, 7) : '',
      closedSourceMonths: Array.from(closedMonths),
      effectiveDate,
      appliedDate: todayIso,
      appliedAt: now,
      appliedBy: cleanText(actor, 60),
      version: (prevBatch?.version || 0) + 1,
      createdAt: prevBatch?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };

    if (existingIdx >= 0) this.#data.discountBatches[existingIdx] = rec;
    else this.#data.discountBatches.unshift(rec);

    this.#pushUndo('اعمال دسته تخفیف پلتفرم', () => {
      this.#data.orderFin = prevFinMapCopy;
      this.#data.discountBatches = prevBatchesCopy;
    });

    this.#appendAudit({
      by: actor,
      action: 'apply_discount_batch',
      entity: 'discountBatch',
      entityId: rec.id,
      before: prevBatch || null,
      after: rec,
    });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  /** لغو/بازگردانی کامل یک دسته تخفیف پلتفرم اعمال‌شده (Undo دائمی با لاگ ممیزی) */
  revertDiscountBatch(batchId, { role = null, reason = '', actor = 'کاربر' } = {}) {
    if (role && !role.isAdmin && !hasPermission(role, 'acc.edit') && !hasPermission(role, 'acc.settle')) {
      throw new Error('شما مجوز لغو دسته تخفیف پلتفرم را ندارید.');
    }
    const idx = (this.#data.discountBatches || []).findIndex((b) => b && !b.deletedAt && b.id === batchId);
    if (idx < 0) throw new Error('دسته تخفیف مورد نظر یافت نشد.');
    const prev = this.#data.discountBatches[idx];
    if (prev.status !== 'applied') {
      throw new Error('این دسته تخفیف در حال حاضر در وضعیت اعمال‌شده نیست.');
    }
    if (prev.effectiveDate && this.isPeriodClosed(prev.effectiveDate)) {
      throw new Error('دوره مربوط به سند این تخفیف بسته است و امکان لغو مستقیم آن وجود ندارد.');
    }

    const now = Date.now();
    const prevFinMapCopy = JSON.parse(JSON.stringify(this.#data.orderFin || {}));
    const prevBatchCopy = JSON.parse(JSON.stringify(prev));

    for (const adj of prev.adjustments || []) {
      const fin = this.#data.orderFin?.[adj.orderId];
      if (!fin) continue;
      const amt = Money.roundMoney(adj.amount || 0);
      if (prev.isPriorPeriodAdjustment) {
        fin.priorPeriodDiscount = Math.max(0, Money.roundMoney(fin.priorPeriodDiscount || 0) - amt);
      } else {
        fin.platformDiscount = Math.max(0, Money.roundMoney(fin.platformDiscount || 0) - amt);
      }
      fin.discountBatchIds = (fin.discountBatchIds || []).filter((id) => id !== prev.id);
      fin.version = (fin.version || 0) + 1;
      fin.updatedAt = now;
      fin.updatedBy = cleanText(actor, 60);
    }

    const updated = {
      ...prev,
      status: 'reverted',
      revertReason: cleanText(reason || 'لغو توسط کاربر', 200),
      revertedAt: now,
      revertedBy: cleanText(actor, 60),
      version: (prev.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.discountBatches[idx] = updated;

    this.#pushUndo('بازگردانی لغو دسته تخفیف پلتفرم', () => {
      this.#data.orderFin = prevFinMapCopy;
      const i = this.#data.discountBatches.findIndex((b) => b.id === prevBatchCopy.id);
      if (i >= 0) this.#data.discountBatches[i] = prevBatchCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'revert_discount_batch',
      entity: 'discountBatch',
      entityId: updated.id,
      before: prevBatchCopy,
      after: updated,
    });
    this.#persist(this.#data);
    this.#emit();
    return updated;
  }

  /** ذخیره برنامه اقساط روی orderFin (با اعتبارسنجی تاریخ شمسی و عدم تجاوز از مانده سفارش) */
  saveOrderInstallments(orderId, orderDate, installments = [], { order = null, om = null, actor = 'کاربر' } = {}) {
    if (!orderId) throw new Error('شناسه سفارش الزامی است.');
    const prev = this.#data.orderFin[orderId] || null;
    const prevById = new Map(
      (Array.isArray(prev?.installments) ? prev.installments : [])
        .filter((it) => it && it.id)
        .map((it) => [String(it.id), it])
    );
    const list = Array.isArray(installments) ? installments : [];
    const normalized = list.map((inst, idx) => {
      const pDue = parseStrictJalali(inst?.dueDate);
      if (!pDue) throw new Error(`تاریخ سررسید قسط ${faNumber(idx + 1)} معتبر نیست.`);
      const amtCheck = validateStrictIntToman(inst?.amount, { allowZero: false, fieldLabel: `مبلغ قسط ${faNumber(idx + 1)}` });
      if (!amtCheck.ok) throw new Error(amtCheck.error);
      const instId = cleanText(inst?.id || `inst_${idx + 1}`, 60);
      const prevInst = prevById.get(instId) || null;
      const prevPaid = prevInst
        ? Math.max(0, Money.roundMoney(prevInst.paidAmount ?? (prevInst.status === 'paid' ? prevInst.amount : 0)))
        : 0;
      if (amtCheck.value < prevPaid) {
        throw new Error(`مبلغ قسط ${faNumber(idx + 1)} نمی‌تواند کمتر از مبلغ دریافت‌شده (${formatToman(prevPaid)}) باشد.`);
      }
      const rawPaid = Math.max(
        prevPaid,
        Math.max(0, Money.roundMoney(inst?.paidAmount ?? (inst?.status === 'paid' ? amtCheck.value : 0)))
      );
      const paidAmt = Math.min(amtCheck.value, rawPaid);
      const preservedHistory = Array.isArray(inst?.paymentHistory) && inst.paymentHistory.length
        ? inst.paymentHistory
        : (Array.isArray(prevInst?.paymentHistory) ? prevInst.paymentHistory : undefined);
      const preservedAccountId = cleanText(inst?.accountId || prevInst?.accountId || '', 60);
      const preservedReceiptImageId = cleanText(inst?.receiptImageId || prevInst?.receiptImageId || '', 120);
      const preservedReceiptText = cleanText(inst?.receiptText || prevInst?.receiptText || '', 400);
      return {
        id: instId,
        dueDate: pDue.iso,
        amount: amtCheck.value,
        paidAmount: paidAmt,
        status: paidAmt >= amtCheck.value ? 'paid' : (paidAmt > 0 ? 'partial' : (['pending', 'late', 'paid', 'partial', 'cancelled'].includes(inst?.status) ? inst.status : 'pending')),
        paidAt: cleanText(inst?.paidAt || prevInst?.paidAt || '', 20),
        cashTxnId: cleanText(inst?.cashTxnId || prevInst?.cashTxnId || '', 80),
        note: cleanText(inst?.note ?? prevInst?.note ?? '', 160),
        ...(preservedAccountId ? { accountId: preservedAccountId } : {}),
        ...(preservedReceiptImageId ? { receiptImageId: preservedReceiptImageId } : {}),
        ...(preservedReceiptText ? { receiptText: preservedReceiptText } : {}),
        ...(preservedHistory ? { paymentHistory: preservedHistory } : {}),
      };
    });

    if (order) {
      const payCheck = calculateOrderPaymentStatus(order, om || {}, { ...(this.#data.orderFin?.[orderId] || {}), installments: [] });
      const totalPlanned = normalized.reduce((s, it) => s + it.amount, 0);
      if (payCheck.payable > 0 && totalPlanned + payCheck.deposit > payCheck.payable) {
        throw new Error('مجموع اقساط و بیعانه نمی‌تواند بیشتر از مبلغ قابل پرداخت سفارش باشد.');
      }
    }

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    const base = normalizeOrderFinV6(orderId, prev || { buy: 0 }, order);
    const next = {
      ...base,
      installments: normalized,
      version: (prev?.version || 0) + 1,
      updatedAt: Date.now(),
      updatedBy: cleanText(actor, 60),
    };
    this.#data.orderFin[orderId] = next;

    this.#pushUndo('ذخیره برنامه اقساط سفارش', () => {
      if (prevCopy) this.#data.orderFin[orderId] = prevCopy;
      else delete this.#data.orderFin[orderId];
    });
    this.#appendAudit({
      by: actor,
      action: 'save_installments',
      entity: 'orderFin',
      entityId: orderId,
      before: prevCopy?.installments || [],
      after: normalized,
    });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  /**
   * ثبت دریافت کامل یا جزئی یک قسط سفارش:
   * - ایجاد تراکنش نقدی ورودی (cashTxn) با منبع installment
   * - پشتیبانی از پرداخت جزئی قسط (به‌روزرسانی paidAmount و حفظ مانده)
   * - همگام‌سازی خودکار یادآور قسط در صورت تسویه کامل قسط
   */
  recordInstallmentPayment(
    orderId,
    installmentId,
    { amount, accountId = '', paidAt = toJalaliISO(), receiptImageId = '', receiptText = '', note = '', order = null, actor = 'کاربر' } = {}
  ) {
    const fin = this.#data.orderFin?.[orderId];
    if (!fin || !Array.isArray(fin.installments)) {
      throw new Error('برنامه اقساط برای این سفارش یافت نشد.');
    }
    const instIdx = fin.installments.findIndex((x) => x.id === installmentId);
    if (instIdx < 0) throw new Error('قسط مورد نظر یافت نشد.');

    const inst = fin.installments[instIdx];
    const totalAmt = Math.max(0, Money.roundMoney(inst.amount || 0));
    const alreadyPaid = Math.max(0, Money.roundMoney(inst.paidAmount ?? (inst.status === 'paid' ? totalAmt : 0)));
    const remainingInst = Math.max(0, totalAmt - alreadyPaid);
    if (remainingInst <= 0 || inst.status === 'paid') {
      throw new Error('این قسط قبلاً به‌طور کامل پرداخت شده است.');
    }

    const pDate = parseStrictJalali(paidAt || toJalaliISO());
    if (!pDate) throw new Error('تاریخ دریافت قسط معتبر نیست.');
    this.assertPeriodOpen(pDate.iso);

    const amtCheck = validateStrictIntToman(amount ?? remainingInst, { allowZero: false, fieldLabel: 'مبلغ دریافتی قسط' });
    if (!amtCheck.ok) throw new Error(amtCheck.error);
    if (amtCheck.value > remainingInst) {
      throw new Error(`مبلغ دریافتی نمی‌تواند بیشتر از مانده این قسط (${formatToman(remainingInst)}) باشد.`);
    }

    const targetAccId = cleanText(accountId || resolveChannelAccountId(this.#data, 'cash') || resolveDefaultAccountId(this.#data), 60);
    if (!targetAccId) throw new Error('حساب مقصد واریز قسط مشخص نیست.');

    const now = Date.now();
    const prevFinCopy = JSON.parse(JSON.stringify(fin));
    const prevTxnsCopy = JSON.parse(JSON.stringify(this.#data.cashTxns || []));
    const prevRemsCopy = JSON.parse(JSON.stringify(this.#data.reminders || []));

    const usedSourceIds = new Set(
      (Array.isArray(this.#data.cashTxns) ? this.#data.cashTxns : [])
        .map((t) => (t?.source?.type === 'installment' ? String(t.source.id || '') : ''))
        .filter(Boolean)
    );
    let paymentSeq = (Array.isArray(inst.paymentHistory) ? inst.paymentHistory.length : 0) + 1;
    while (usedSourceIds.has(`${orderId}:${installmentId}:${paymentSeq}`)) {
      paymentSeq += 1;
    }
    const txnRes = upsertIdempotentCashTxn(this.#data.cashTxns, {
      accountId: targetAccId,
      direction: 'in',
      amount: amtCheck.value,
      date: pDate.iso,
      source: { type: 'installment', id: `${orderId}:${installmentId}:${paymentSeq}` },
      note: cleanText(note || `دریافت قسط سفارش #${order?.code || orderId}`, 220),
      receiptImageId: cleanText(receiptImageId || '', 120),
      receiptText: cleanText(receiptText || '', 400),
      status: 'confirmed',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    });
    this.#data.cashTxns = txnRes.list;

    const newPaidAmt = alreadyPaid + amtCheck.value;
    const isFullyPaid = newPaidAmt >= totalAmt;
    const updatedInst = {
      ...inst,
      paidAmount: newPaidAmt,
      status: isFullyPaid ? 'paid' : 'partial',
      paidAt: pDate.iso,
      cashTxnId: txnRes.record.id,
      accountId: targetAccId,
      receiptImageId: cleanText(receiptImageId || inst.receiptImageId || '', 120),
      receiptText: cleanText(receiptText || inst.receiptText || '', 400),
      note: cleanText(note || inst.note || '', 160),
      paymentHistory: [
        ...(Array.isArray(inst.paymentHistory) ? inst.paymentHistory : []),
        { amount: amtCheck.value, date: pDate.iso, accountId: targetAccId, cashTxnId: txnRes.record.id, at: now, by: actor },
      ],
    };

    const nextInstallments = [...fin.installments];
    nextInstallments[instIdx] = updatedInst;
    this.#data.orderFin[orderId] = {
      ...fin,
      installments: nextInstallments,
      version: (fin.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };

    if (isFullyPaid) {
      const autoId = `auto_inst_${orderId}_${installmentId}`;
      if (!Array.isArray(this.#data.reminders)) this.#data.reminders = [];
      const rIdx = this.#data.reminders.findIndex((r) => r && (r.sourceAutoId === autoId || r.id === autoId));
      if (rIdx >= 0) {
        this.#data.reminders[rIdx] = {
          ...this.#data.reminders[rIdx],
          status: 'done',
          doneAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
      } else {
        this.#data.reminders.unshift({
          id: newUuid(),
          sourceAutoId: autoId,
          type: 'installment',
          refType: 'order_installment',
          refId: `${orderId}:${installmentId}`,
          title: `قسط سفارش #${order?.code || orderId}`,
          dueAt: inst.dueDate,
          status: 'done',
          doneAt: now,
          createdBy: cleanText(actor, 60),
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
          deletedAt: null,
        });
      }
    }

    this.#pushUndo('ثبت دریافت قسط مشتری', () => {
      this.#data.orderFin[orderId] = prevFinCopy;
      this.#data.cashTxns = prevTxnsCopy;
      this.#data.reminders = prevRemsCopy;
    });
    this.#appendAudit({
      by: actor,
      action: 'record_installment_payment',
      entity: 'orderFin',
      entityId: `${orderId}:${installmentId}`,
      before: inst,
      after: updatedInst,
    });
    this.#persist(this.#data);
    this.#emit();
    return { installment: updatedInst, cashTxn: txnRes.record };
  }

  saveReminder(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = Validator.validateReminder(input);
    if (!check.ok) throw new Error(check.error);
    if (!Array.isArray(this.#data.reminders)) this.#data.reminders = [];
    const autoId = cleanText(input.sourceAutoId || (String(input.id || '').startsWith('auto_') ? input.id : ''), 100);
    const idx = input.id
      ? this.#data.reminders.findIndex((r) => r.id === input.id || (autoId && r.sourceAutoId === autoId))
      : autoId
        ? this.#data.reminders.findIndex((r) => r.sourceAutoId === autoId)
        : -1;
    const prev = idx >= 0 ? this.#data.reminders[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این یادآور همزمان در جای دیگری ویرایش شده است.');
    }
    const now = Date.now();
    const rec = {
      id: prev?.id || newUuid(),
      sourceAutoId: autoId || prev?.sourceAutoId || '',
      type: check.value.type,
      refType: cleanText(input.refType ?? prev?.refType ?? '', 40),
      refId: cleanText(input.refId ?? prev?.refId ?? '', 80),
      orderId: cleanText(input.orderId ?? prev?.orderId ?? '', 80),
      orderCode: cleanText(input.orderCode ?? prev?.orderCode ?? '', 40),
      customerName: cleanText(input.customerName ?? prev?.customerName ?? '', 80),
      customerPhone: cleanText(input.customerPhone ?? prev?.customerPhone ?? '', 30),
      title: check.value.title,
      detail: cleanText(input.detail ?? prev?.detail ?? '', 300),
      dueAt: check.value.dueAt,
      remindBeforeDays: Array.isArray(input.remindBeforeDays) ? input.remindBeforeDays.map((d) => Math.max(0, Math.trunc(Number(d) || 0))) : (prev?.remindBeforeDays || [0]),
      status: ['open', 'done', 'snoozed', 'cancelled'].includes(input.status) ? input.status : (prev?.status || 'open'),
      assigneeId: cleanText(input.assigneeId ?? prev?.assigneeId ?? '', 80),
      createdBy: prev?.createdBy || cleanText(actor, 60),
      snoozedUntil: cleanText(input.snoozedUntil ?? prev?.snoozedUntil ?? '', 30),
      note: cleanText(input.note ?? prev?.note ?? '', 300),
      followUps: Array.isArray(input.followUps) ? input.followUps : (Array.isArray(prev?.followUps) ? prev.followUps : []),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (idx >= 0) this.#data.reminders[idx] = rec;
    else this.#data.reminders.unshift(rec);
    this.#pushUndo('ثبت یادآور مالی', () => {
      const i = this.#data.reminders.findIndex((r) => r.id === rec.id);
      if (prevCopy && i >= 0) this.#data.reminders[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.reminders.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'reminder', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  snoozeReminder(remPayload, snoozeDaysOrDate, { todayIso = toJalaliISO(), actor = 'کاربر' } = {}) {
    if (!remPayload) throw new Error('اطلاعات یادآور نامعتبر است.');
    let untilIso = '';
    if (typeof snoozeDaysOrDate === 'number') {
      untilIso = addJalaliDaysExact(todayIso, Math.max(1, Math.trunc(snoozeDaysOrDate)));
    } else {
      const parsed = parseStrictJalali(snoozeDaysOrDate);
      if (!parsed) throw new Error('تاریخ تعویق معتبر نیست.');
      untilIso = parsed.iso;
    }
    return this.saveReminder(
      {
        ...remPayload,
        id: remPayload.persistedId || (String(remPayload.id || '').startsWith('auto_') ? '' : remPayload.id),
        sourceAutoId: remPayload.sourceAuto ? remPayload.id : remPayload.sourceAutoId,
        status: 'snoozed',
        snoozedUntil: untilIso,
      },
      { actor }
    );
  }

  completeReminder(remPayload, { note = '', actor = 'کاربر' } = {}) {
    if (!remPayload) throw new Error('اطلاعات یادآور نامعتبر است.');
    return this.saveReminder(
      {
        ...remPayload,
        id: remPayload.persistedId || (String(remPayload.id || '').startsWith('auto_') ? '' : remPayload.id),
        sourceAutoId: remPayload.sourceAuto ? remPayload.id : remPayload.sourceAutoId,
        status: 'done',
        note: cleanText(note || remPayload.note || '', 300),
      },
      { actor }
    );
  }

  cancelReminder(remPayload, { reason = '', actor = 'کاربر' } = {}) {
    if (!remPayload) throw new Error('اطلاعات یادآور نامعتبر است.');
    return this.saveReminder(
      {
        ...remPayload,
        id: remPayload.persistedId || (String(remPayload.id || '').startsWith('auto_') ? '' : remPayload.id),
        sourceAutoId: remPayload.sourceAuto ? remPayload.id : remPayload.sourceAutoId,
        status: 'cancelled',
        note: cleanText(reason || remPayload.note || '', 300),
      },
      { actor }
    );
  }

  recordReminderFollowUp(remPayload, { note = '', result = '', nextDate = '', actor = 'کاربر' } = {}) {
    if (!remPayload) throw new Error('اطلاعات یادآور نامعتبر است.');
    const cleanNote = cleanText(note, 300);
    if (!cleanNote) throw new Error('ثبت یادداشت پیگیری الزامی است.');
    const entry = {
      id: newUuid(),
      at: Date.now(),
      date: toJalaliISO(),
      by: cleanText(actor, 60),
      result: cleanText(result || 'پیگیری انجام شد', 60),
      note: cleanNote,
    };
    const nextFollowUps = [entry, ...(Array.isArray(remPayload.followUps) ? remPayload.followUps : [])];
    const nextDue = nextDate && parseStrictJalali(nextDate) ? parseStrictJalali(nextDate).iso : remPayload.dueAt;
    return this.saveReminder(
      {
        ...remPayload,
        id: remPayload.persistedId || (String(remPayload.id || '').startsWith('auto_') ? '' : remPayload.id),
        sourceAutoId: remPayload.sourceAuto ? remPayload.id : remPayload.sourceAutoId,
        dueAt: nextDue,
        status: nextDate ? 'snoozed' : remPayload.status === 'snoozed' ? 'snoozed' : 'open',
        snoozedUntil: nextDate ? nextDue : remPayload.snoozedUntil || '',
        note: cleanNote,
        followUps: nextFollowUps,
      },
      { actor }
    );
  }

  saveDelegation(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const check = Validator.validateDelegation(input);
    if (!check.ok) throw new Error(check.error);
    if (!Array.isArray(this.#data.delegations)) this.#data.delegations = [];
    const idx = input.id ? this.#data.delegations.findIndex((d) => d.id === input.id) : -1;
    const prev = idx >= 0 ? this.#data.delegations[idx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این واگذاری همزمان در جای دیگری ویرایش شده است.');
    }
    const now = Date.now();
    const rec = {
      id: prev?.id || newUuid(),
      taskId: cleanText(input.taskId ?? prev?.taskId ?? '', 80),
      title: cleanText(input.title ?? prev?.title ?? '', 160),
      note: cleanText(input.note ?? prev?.note ?? '', 300),
      dueDate: cleanText(input.dueDate ?? prev?.dueDate ?? '', 20),
      assigneeId: check.value.assigneeId,
      assigneeName: cleanText(input.assigneeName ?? prev?.assigneeName ?? check.value.assigneeId, 80),
      assigneeEmail: cleanText(input.assigneeEmail ?? prev?.assigneeEmail ?? '', 120),
      grantedBy: cleanText(input.grantedBy ?? prev?.grantedBy ?? actor, 80),
      orderId: cleanText(input.orderId ?? prev?.orderId ?? '', 80),
      installmentId: cleanText(input.installmentId ?? prev?.installmentId ?? '', 80),
      reminderId: cleanText(input.reminderId ?? prev?.reminderId ?? '', 80),
      supplierId: cleanText(input.supplierId ?? prev?.supplierId ?? '', 80),
      scope: check.value.scope,
      expiresAt: Number(input.expiresAt ?? prev?.expiresAt ?? (now + 72 * 3_600_000)) || 0,
      status: ['pending_approval', 'active', 'revoked', 'expired', 'completed'].includes(input.status)
        ? input.status
        : (prev?.status || 'pending_approval'),
      pendingSubmission: input.pendingSubmission !== undefined ? input.pendingSubmission : (prev?.pendingSubmission || null),
      approvedBy: cleanText(input.approvedBy ?? prev?.approvedBy ?? '', 80),
      approvedAt: Number(input.approvedAt ?? prev?.approvedAt ?? 0) || 0,
      revokedBy: cleanText(input.revokedBy ?? prev?.revokedBy ?? '', 80),
      revokedAt: Number(input.revokedAt ?? prev?.revokedAt ?? 0) || 0,
      revokeReason: cleanText(input.revokeReason ?? prev?.revokeReason ?? '', 200),
      completedAt: Number(input.completedAt ?? prev?.completedAt ?? 0) || 0,
      resultNote: cleanText(input.resultNote ?? prev?.resultNote ?? '', 300),
      resultType: cleanText(input.resultType ?? prev?.resultType ?? '', 40),
      version: (prev?.version || 0) + 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      deletedAt: null,
    };
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (idx >= 0) this.#data.delegations[idx] = rec;
    else this.#data.delegations.unshift(rec);
    this.#pushUndo('ثبت واگذاری کار', () => {
      const i = this.#data.delegations.findIndex((d) => d.id === rec.id);
      if (prevCopy && i >= 0) this.#data.delegations[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.delegations.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'delegation', entityId: rec.id, before: prevCopy, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  createDelegationProposal(input, { roleState = null, actor = 'کاربر', requireApproval = false } = {}) {
    const now = Date.now();
    const canAutoActivate = !requireApproval && Boolean(
      roleState?.isAdmin || roleState?.role === 'admin' || hasPermission(roleState, 'acc.edit') || roleState?.permissions?.includes('*')
    );
    const ttlHours = Math.max(1, Math.min(720, Number(input?.ttlHours || 72) || 72));
    const expiresAt = Number(input?.expiresAt || 0) || (now + ttlHours * 3_600_000);
    const status = canAutoActivate ? 'active' : 'pending_approval';
    return this.saveDelegation(
      {
        ...input,
        status,
        expiresAt,
        grantedBy: actor,
        approvedBy: canAutoActivate ? actor : '',
        approvedAt: canAutoActivate ? now : 0,
      },
      { actor }
    );
  }

  approveDelegation(delegationId, { roleState = null, actor = 'مدیر', ttlHours = null } = {}) {
    const canApprove = Boolean(
      roleState?.isAdmin || roleState?.role === 'admin' || hasPermission(roleState, 'acc.edit') || roleState?.permissions?.includes('*')
    );
    if (!canApprove) {
      throw new Error('فقط مدیر یا حسابدار مجاز به تأیید دسترسی موقت واگذاری است.');
    }
    const idx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId && !d.deletedAt);
    if (idx < 0) throw new Error('واگذاری مورد نظر یافت نشد.');
    const cur = this.#data.delegations[idx];
    if (cur.status === 'revoked' || cur.status === 'completed') {
      throw new Error('امکان تأیید مجدد واگذاری لغوشده یا تکمیل‌شده وجود ندارد.');
    }
    const now = Date.now();
    const nextExp = ttlHours ? now + Math.max(1, Number(ttlHours)) * 3_600_000 : (cur.expiresAt > now ? cur.expiresAt : now + 72 * 3_600_000);
    return this.saveDelegation(
      {
        ...cur,
        status: 'active',
        expiresAt: nextExp,
        approvedBy: actor,
        approvedAt: now,
      },
      { expectedVersion: cur.version, actor }
    );
  }

  revokeDelegation(delegationId, { reason = '', roleState = null, actor = 'مدیر' } = {}) {
    const idx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId && !d.deletedAt);
    if (idx < 0) throw new Error('واگذاری مورد نظر یافت نشد.');
    const cur = this.#data.delegations[idx];
    const canRevoke = Boolean(
      !roleState ||
      roleState?.isAdmin ||
      roleState?.role === 'admin' ||
      hasPermission(roleState, 'acc.edit') ||
      roleState?.permissions?.includes('*') ||
      normalizeIdentityToken(cur.grantedBy) === normalizeIdentityToken(actor)
    );
    if (!canRevoke) {
      throw new Error('شما مجوز لغو این واگذاری را ندارید.');
    }
    const now = Date.now();
    const prevCopy = JSON.parse(JSON.stringify(cur));
    const next = {
      ...cur,
      status: 'revoked',
      revokedBy: cleanText(actor, 80),
      revokedAt: now,
      revokeReason: cleanText(reason || 'لغو دستی', 200),
      version: (cur.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.delegations[idx] = next;
    this.#appendAudit({ by: actor, action: 'revoke_delegation', entity: 'delegation', entityId: next.id, before: prevCopy, after: next });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  expireDueDelegations({ now = Date.now(), actor = 'سیستم' } = {}) {
    if (!Array.isArray(this.#data.delegations) || !this.#data.delegations.length) return 0;
    let changed = 0;
    for (let i = 0; i < this.#data.delegations.length; i += 1) {
      const d = this.#data.delegations[i];
      if (!d || d.deletedAt) continue;
      if ((d.status === 'active' || d.status === 'pending_approval') && Number(d.expiresAt || 0) > 0 && Number(d.expiresAt) <= now) {
        const prevCopy = JSON.parse(JSON.stringify(d));
        const next = {
          ...d,
          status: 'expired',
          version: (d.version || 0) + 1,
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
        this.#data.delegations[i] = next;
        this.#appendAudit({ by: actor, action: 'expire_delegation', entity: 'delegation', entityId: next.id, before: prevCopy, after: next });
        changed += 1;
      }
    }
    if (changed > 0) {
      this.#persist(this.#data);
      this.#emit();
    }
    return changed;
  }

  getScopedRecordForDelegation(delegationId, { roleState = null, actorUser = null, orders = [], now = Date.now() } = {}) {
    const d = (this.#data.delegations || []).find((x) => x.id === delegationId && !x.deletedAt);
    if (!d) throw new Error('واگذاری مورد نظر یافت نشد.');
    const refType = String(d.scope?.refType || '');
    const refId = String(d.scope?.refId || '');
    const scopeActions = Array.isArray(d.scope?.actions) ? d.scope.actions : [];
    const allowed = scopeActions.some((act) => canDelegated(roleState, d, act, { refType, refId }, { now, actorUser }));
    if (!allowed) {
      throw new Error('دسترسی به این رکورد در قالب تفویض کار منقضی، لغو یا خارج از محدوده مجاز است.');
    }

    let raw = null;
    if (refType === 'installment' || refType === 'order_installment') {
      const parts = refId.includes(':') ? refId.split(':') : [d.orderId || '', refId];
      const targetOrderId = cleanText(d.orderId || parts[0], 80);
      const targetInstId = cleanText(d.installmentId || parts[1] || refId, 80);
      const orderObj = (Array.isArray(orders) ? orders : []).find((o) => String(o.id) === targetOrderId) || null;
      const fin = this.#data.orderFin?.[targetOrderId];
      const inst = Array.isArray(fin?.installments) ? fin.installments.find((x) => x.id === targetInstId) : null;
      if (inst) {
        raw = {
          ...inst,
          refType,
          refId,
          orderId: targetOrderId,
          orderCode: orderObj?.oc || orderObj?.code || '',
          installmentId: inst.id,
          customerName: orderObj?.customerName || d.title || '',
          customerPhone: orderObj?.displayPhone || orderObj?.phone || '',
          title: d.title || `قسط سفارش #${orderObj?.oc || orderObj?.code || targetOrderId}`,
        };
      } else if (orderObj) {
        raw = {
          id: targetInstId,
          refType,
          refId,
          orderId: targetOrderId,
          orderCode: orderObj.oc || orderObj.code || '',
          installmentId: targetInstId,
          customerName: orderObj.customerName || '',
          customerPhone: orderObj.displayPhone || orderObj.phone || '',
          title: d.title || `پیگیری پرداخت سفارش #${orderObj.oc || orderObj.code || targetOrderId}`,
          amount: Math.max(0, Math.round(Number(orderObj.amount ?? 0))),
          paidAmount: Math.max(0, Math.round(Number(orderObj.deposit ?? 0))),
          dueDate: d.dueDate || orderObj.date || '',
        };
      }
    } else if (refType === 'reminder') {
      raw = (this.#data.reminders || []).find((r) => !r.deletedAt && (r.id === refId || r.sourceAutoId === refId)) || null;
    } else if (refType === 'order') {
      raw = (Array.isArray(orders) ? orders : []).find((o) => String(o.id) === refId || String(o.oc || o.code) === refId) || null;
    } else if (refType === 'supplier_dispatch') {
      raw = (this.#data.supplierDispatches || []).find((s) => !s.deletedAt && s.id === refId) || null;
    }
    if (!raw) throw new Error('رکورد متصل به این واگذاری یافت نشد.');
    return {
      delegation: JSON.parse(JSON.stringify(d)),
      record: sanitizeDelegatedRecordForAssignee(raw, refType),
    };
  }

  /**
   * ثبت نتیجه یا رسید پرداخت توسط همکار روی کار واگذارشده:
   * هرگز مستقیم روی حساب بانکی، دفتر کل یا مبالغ مالی اصلی نمی‌نویسد؛
   * خروجی به‌صورت pending_accountant ذخیره می‌شود تا حسابدار تأیید نهایی کند.
   */
  submitDelegatedResult(
    delegationId,
    payload = {},
    { roleState = null, actorUser = null, actor = 'همکار', now = Date.now() } = {}
  ) {
    const idx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId && !d.deletedAt);
    if (idx < 0) throw new Error('واگذاری مورد نظر یافت نشد.');
    const cur = this.#data.delegations[idx];
    const refType = String(cur.scope?.refType || '');
    const refId = String(cur.scope?.refId || '');
    const reqAction = payload.resultType === 'payment_receipt'
      ? 'record_payment_receipt'
      : refType === 'supplier_dispatch' && payload.resultType === 'supplier_dispatch'
        ? 'confirm_supplier_dispatch'
        : 'record_followup';

    const allowed = canDelegated(roleState, cur, reqAction, { refType, refId }, { now, actorUser });
    if (!allowed) {
      throw new Error('این واگذاری منقضی شده یا مجوز ثبت این نتیجه برای شما فعال نیست.');
    }

    const cleanNote = cleanText(payload.note || '', 300);
    const amountVal = payload.amount !== undefined && payload.amount !== null && payload.amount !== ''
      ? Math.max(0, Money.roundMoney(payload.amount))
      : 0;
    const receiptImageId = cleanText(payload.receiptImageId || '', 120);
    const receiptText = cleanText(payload.receiptText || '', 400);
    if (reqAction === 'record_payment_receipt' && amountVal <= 0 && !receiptImageId && !receiptText) {
      throw new Error('برای ثبت رسید پرداخت، حداقل مبلغ یا تصویر/کد پیگیری رسید را وارد کنید.');
    }
    if (reqAction !== 'record_payment_receipt' && !cleanNote && !receiptImageId) {
      throw new Error('ثبت شرح نتیجه پیگیری الزامی است.');
    }

    const paidAtRaw = cleanText(payload.paidAt || toJalaliISO(), 20);
    const parsedPaid = parseStrictJalali(paidAtRaw);
    const paidAt = parsedPaid ? parsedPaid.iso : toJalaliISO();

    const prevCopy = JSON.parse(JSON.stringify(cur));
    const submission = {
      id: newUuid(),
      type: cleanText(payload.resultType || (reqAction === 'record_payment_receipt' ? 'payment_receipt' : 'followup'), 40),
      action: reqAction,
      amount: amountVal,
      paidAt,
      accountHint: cleanText(payload.accountHint || '', 80),
      receiptImageId,
      receiptText,
      note: cleanNote,
      nextDate: cleanText(payload.nextDate || '', 20),
      submittedBy: cleanText(actor, 80),
      submittedAt: now,
      approvalStatus: 'pending_accountant',
      reviewedBy: '',
      reviewedAt: 0,
      rejectReason: '',
    };

    const next = {
      ...cur,
      pendingSubmission: submission,
      resultNote: cleanNote,
      resultType: submission.type,
      version: (cur.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.delegations[idx] = next;
    this.#appendAudit({
      by: actor,
      action: 'submit_delegated_result',
      entity: 'delegation',
      entityId: next.id,
      before: prevCopy,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  approveDelegatedSubmission(
    delegationId,
    { accountId = '', orders = [], roleState = null, actor = 'حسابدار', now = Date.now() } = {}
  ) {
    const canApprove = Boolean(
      !roleState ||
      roleState?.isAdmin ||
      roleState?.role === 'admin' ||
      hasPermission(roleState, 'acc.edit') ||
      roleState?.permissions?.includes('*')
    );
    if (!canApprove) {
      throw new Error('فقط حسابدار یا مدیر مجاز به تأیید نهایی نتیجه تفویض کار است.');
    }
    const idx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId && !d.deletedAt);
    if (idx < 0) throw new Error('واگذاری مورد نظر یافت نشد.');
    const cur = this.#data.delegations[idx];
    const sub = cur.pendingSubmission;
    if (!sub || sub.approvalStatus !== 'pending_accountant') {
      throw new Error('رسید یا نتیجه منتظر تأییدی برای این واگذاری وجود ندارد.');
    }

    const refType = String(cur.scope?.refType || '');
    const refId = String(cur.scope?.refId || '');
    let appliedCashTxn = null;

    if ((refType === 'installment' || refType === 'order_installment') && sub.type === 'payment_receipt' && sub.amount > 0) {
      const parts = refId.includes(':') ? refId.split(':') : [cur.orderId || '', refId];
      const targetOrderId = cleanText(cur.orderId || parts[0], 80);
      const targetInstId = cleanText(cur.installmentId || parts[1] || refId, 80);
      const orderObj = (Array.isArray(orders) ? orders : []).find((o) => String(o.id) === targetOrderId) || null;
      const fin = this.#data.orderFin?.[targetOrderId];
      if (fin && Array.isArray(fin.installments) && fin.installments.some((x) => x.id === targetInstId)) {
        const payRes = this.recordInstallmentPayment(targetOrderId, targetInstId, {
          amount: sub.amount,
          accountId: accountId || resolveChannelAccountId(this.#data, 'cash') || resolveDefaultAccountId(this.#data),
          paidAt: sub.paidAt || toJalaliISO(),
          receiptImageId: sub.receiptImageId || '',
          receiptText: sub.receiptText || '',
          note: `${sub.note || 'تأیید وصول همکار'} (توسط ${sub.submittedBy})`,
          order: orderObj,
          actor,
        });
        appliedCashTxn = payRes?.cashTxn || null;
      }
    } else if (refType === 'reminder') {
      const rem = (this.#data.reminders || []).find((r) => !r.deletedAt && (r.id === refId || r.sourceAutoId === refId));
      if (rem) {
        if (sub.nextDate) {
          this.recordReminderFollowUp(rem, {
            note: `${sub.note || 'پیگیری همکار'} (${sub.submittedBy})`,
            result: 'تأیید حسابدار',
            nextDate: sub.nextDate,
            actor,
          });
        } else {
          this.completeReminder(rem, {
            note: `${sub.note || 'تأیید حسابدار'} (${sub.submittedBy})`,
            actor,
          });
        }
      }
    } else if (refType === 'supplier_dispatch' && Array.isArray(this.#data.supplierDispatches)) {
      const dIdx = this.#data.supplierDispatches.findIndex((s) => !s.deletedAt && s.id === refId);
      if (dIdx >= 0) {
        const prevDisp = this.#data.supplierDispatches[dIdx];
        this.#data.supplierDispatches[dIdx] = {
          ...prevDisp,
          note: cleanText(`${prevDisp.note ? `${prevDisp.note} | ` : ''}${sub.note || 'تأیید ارسال'} (${sub.submittedBy})`, 260),
          updatedAt: now,
          updatedBy: cleanText(actor, 60),
        };
      }
    }

    const latestIdx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId);
    const latest = latestIdx >= 0 ? this.#data.delegations[latestIdx] : cur;
    const prevCopy = JSON.parse(JSON.stringify(latest));
    const next = {
      ...latest,
      status: 'completed',
      completedAt: now,
      pendingSubmission: {
        ...sub,
        approvalStatus: 'approved',
        reviewedBy: cleanText(actor, 80),
        reviewedAt: now,
        appliedCashTxnId: appliedCashTxn?.id || '',
      },
      version: (latest.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.delegations[latestIdx >= 0 ? latestIdx : idx] = next;
    this.#appendAudit({
      by: actor,
      action: 'approve_delegated_submission',
      entity: 'delegation',
      entityId: next.id,
      before: prevCopy,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return { delegation: next, cashTxn: appliedCashTxn };
  }

  rejectDelegatedSubmission(delegationId, { reason = '', roleState = null, actor = 'حسابدار', now = Date.now() } = {}) {
    const canApprove = Boolean(
      !roleState ||
      roleState?.isAdmin ||
      roleState?.role === 'admin' ||
      hasPermission(roleState, 'acc.edit') ||
      roleState?.permissions?.includes('*')
    );
    if (!canApprove) {
      throw new Error('فقط حسابدار یا مدیر مجاز به رد نتیجه تفویض کار است.');
    }
    const idx = (this.#data.delegations || []).findIndex((d) => d.id === delegationId && !d.deletedAt);
    if (idx < 0) throw new Error('واگذاری مورد نظر یافت نشد.');
    const cur = this.#data.delegations[idx];
    const sub = cur.pendingSubmission;
    if (!sub || sub.approvalStatus !== 'pending_accountant') {
      throw new Error('نتیجه منتظر تأییدی برای رد کردن یافت نشد.');
    }
    const prevCopy = JSON.parse(JSON.stringify(cur));
    const next = {
      ...cur,
      pendingSubmission: {
        ...sub,
        approvalStatus: 'rejected',
        reviewedBy: cleanText(actor, 80),
        reviewedAt: now,
        rejectReason: cleanText(reason || 'نیاز به بررسی مجدد', 200),
      },
      version: (cur.version || 0) + 1,
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
    };
    this.#data.delegations[idx] = next;
    this.#appendAudit({
      by: actor,
      action: 'reject_delegated_submission',
      entity: 'delegation',
      entityId: next.id,
      before: prevCopy,
      after: next,
    });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  listPendingDelegatedApprovals() {
    const list = Array.isArray(this.#data.delegations) ? this.#data.delegations : [];
    const pendingSubmissions = [];
    const pendingAccessApprovals = [];
    for (const d of list) {
      if (!d || d.deletedAt) continue;
      if (d.status === 'pending_approval') pendingAccessApprovals.push(d);
      if (d.pendingSubmission?.approvalStatus === 'pending_accountant') pendingSubmissions.push(d);
    }
    return { pendingSubmissions, pendingAccessApprovals };
  }

  replaceFromVerifiedBackup(verifiedData, actor = 'کاربر') {
    const prevAudit = [...this.#data.audit];
    const incomingAudit = Array.isArray(verifiedData.audit) ? verifiedData.audit : [];
    const mergedAuditMap = new Map(prevAudit.map((a) => [a.id, a]));
    for (const a of incomingAudit) {
      if (a?.id && !mergedAuditMap.has(a.id)) mergedAuditMap.set(a.id, a);
    }
    const migrated = migrateAccData(
      {
        ...createBaseAccountingData(),
        ...verifiedData,
        audit: Array.from(mergedAuditMap.values()).sort((a, b) => (b.at || 0) - (a.at || 0)),
      },
      { defaultSettings: createDefaultSettings(), actor }
    );
    this.#data = migrated;
    this.#appendAudit({ by: actor, action: 'restore_backup', entity: 'accounting', entityId: 'full', before: null, after: { restoredAt: Date.now(), schemaVersion: ACC_SCHEMA_VERSION } });
    this.#persist(this.#data);
    this.#emit();
  }

  mutateWithAudit(mutatorFn, { actor = 'کاربر', entity = 'extension', entityId = '', action = 'update', before = null, after = null } = {}) {
    const draft = JSON.parse(JSON.stringify(this.#data));
    const next = mutatorFn(draft);
    if (!next || typeof next !== 'object') return this.#data;
    this.#data = next;
    this.#appendAudit({ by: actor, action, entity, entityId, before, after });
    this.#persist(this.#data);
    this.#emit();
    return this.#data;
  }

  exportSnapshot() {
    return JSON.parse(JSON.stringify(this.#data));
  }

  importSnapshot(snap, { keepLocal = false } = {}) {
    if (!snap || typeof snap !== 'object') return;
    const normalizedSnap = migrateAccData(snap, { defaultSettings: createDefaultSettings() });

    // ادغام فقط‌افزودنی لاگ ممیزی
    const auditMap = new Map((this.#data.audit || []).map((a) => [a.id, a]));
    for (const a of normalizedSnap.audit || []) {
      if (a?.id && !auditMap.has(a.id)) auditMap.set(a.id, a);
    }
    const mergedAudit = Array.from(auditMap.values()).sort((a, b) => (b.at || 0) - (a.at || 0));

    if (!keepLocal) {
      this.#data = {
        ...this.#data,
        ...normalizedSnap,
        schemaVersion: ACC_SCHEMA_VERSION,
        audit: mergedAudit,
      };
    } else {
      const mergeList = (localArr = [], remoteArr = []) => {
        const map = new Map();
        for (const item of localArr) {
          if (item?.id) map.set(item.id, item);
        }
        for (const item of remoteArr) {
          if (!item?.id) continue;
          const prev = map.get(item.id);
          if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0) || (item.version || 0) > (prev.version || 0)) {
            map.set(item.id, item);
          }
        }
        return Array.from(map.values());
      };

      const mergedOrderFin = { ...(this.#data.orderFin || {}) };
      for (const [k, v] of Object.entries(normalizedSnap.orderFin || {})) {
        const prev = mergedOrderFin[k];
        if (!prev || (v?.updatedAt || 0) >= (prev?.updatedAt || 0) || (v?.version || 0) > (prev?.version || 0)) {
          mergedOrderFin[k] = v;
        }
      }

      const mergedV6Lists = {};
      for (const key of V6_ARRAY_ENTITY_KEYS) {
        mergedV6Lists[key] = mergeList(this.#data[key], normalizedSnap[key]);
      }

      this.#data = {
        ...this.#data,
        ...normalizedSnap,
        schemaVersion: ACC_SCHEMA_VERSION,
        orderFin: mergedOrderFin,
        expenses: mergeList(this.#data.expenses, normalizedSnap.expenses),
        suppliers: mergeList(this.#data.suppliers, normalizedSnap.suppliers),
        accounts: mergeList(this.#data.accounts, normalizedSnap.accounts),
        payments: mergeList(this.#data.payments, normalizedSnap.payments),
        cheques: mergeList(this.#data.cheques, normalizedSnap.cheques),
        journal: mergeList(this.#data.journal, normalizedSnap.journal),
        inventory: mergeList(this.#data.inventory, normalizedSnap.inventory),
        ...mergedV6Lists,
        periods: { ...(this.#data.periods || {}), ...(normalizedSnap.periods || {}) },
        audit: mergedAudit,
      };
    }
    this.#persist(this.#data);
    this.#emit();
  }

  /**
   * ثبت سند تعدیل اختلاف مالی برای سفارش متعلق به ماه مالی بسته (در ماه باز فعلی)
   * - بدون تغییر دادن اعداد ماه بسته
   * - یکتا/ایدمپوتنت نسبت به آخرین وضعیت ثبت‌شده همان سفارش
   */
  recordOrderPeriodAdjustment({
    orderId,
    orderDate,
    effectiveDate = '',
    reason = '',
    deltaSales = 0,
    deltaCommission = 0,
    deltaBuy = 0,
    deltaShip = 0,
    deltaRefund = 0,
    signature = '',
    actor = 'کاربر',
  } = {}) {
    const cleanReason = cleanText(reason, 240);
    if (!cleanReason) {
      throw new Error('ثبت دلیل/توضیح برای سند تعدیل ماه بسته الزامی است.');
    }
    const dSales = Money.roundMoney(deltaSales);
    const dComm = Money.roundMoney(deltaCommission);
    const dBuy = Money.roundMoney(deltaBuy);
    const dShip = Money.roundMoney(deltaShip);
    const dRefund = Money.roundMoney(deltaRefund);
    const dProfit = dSales - dComm - dBuy - dShip - dRefund;

    if (dSales === 0 && dComm === 0 && dBuy === 0 && dShip === 0 && dRefund === 0) {
      return null;
    }

    if (!Array.isArray(this.#data.priorPeriodOrderAdjustments)) {
      this.#data.priorPeriodOrderAdjustments = [];
    }

    const effDateRaw = Dates.parseJalali(effectiveDate || toJalaliISO())?.iso || toJalaliISO();
    if (this.isPeriodClosed(effDateRaw)) {
      throw new PeriodLockedError(`تاریخ مؤثر سند تعدیل (${effDateRaw}) در یک ماه مالی بسته است.`);
    }

    const normOrderDate = Dates.parseJalali(orderDate || '')?.iso || '';
    const adjSig =
      signature ||
      `${cleanText(orderId, 80)}|${normOrderDate}|${dSales}|${dComm}|${dBuy}|${dShip}|${dRefund}|${cleanReason}`;
    const existing = this.#data.priorPeriodOrderAdjustments.find(
      (a) => a && !a.deletedAt && a.signature === adjSig
    );
    if (existing) {
      return existing;
    }

    const rec = {
      id: uid('ppadj'),
      isPriorPeriodAdjustment: true,
      orderId: cleanText(orderId, 80),
      orderDate: normOrderDate,
      effectiveDate: effDateRaw,
      reason: cleanReason,
      deltaSales: dSales,
      deltaCommission: dComm,
      deltaBuy: dBuy,
      deltaShip: dShip,
      deltaRefund: dRefund,
      deltaProfit: dProfit,
      signature: adjSig,
      actor: cleanText(actor, 60),
      createdAt: Date.now(),
    };
    this.#data.priorPeriodOrderAdjustments.unshift(rec);
    this.#appendAudit({
      by: actor,
      action: 'prior_period_order_adjustment',
      entity: 'order',
      entityId: rec.orderId,
      before: null,
      after: rec,
    });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  listSharedDiscountPlans({ includeDeleted = false } = {}) {
    const list = Array.isArray(this.#data.sharedDiscountPlans) ? this.#data.sharedDiscountPlans : [];
    return includeDeleted ? [...list] : list.filter((p) => p && !p.deletedAt);
  }

  saveSharedDiscountPlan(planInput = {}, actor = 'کاربر') {
    const name = cleanText(planInput.name || '', 100);
    if (!name) throw new Error('نام طرح تخفیف اشتراکی الزامی است.');
    const platform = normalizeChannelKey(planInput.platform || '');
    if (!platform) throw new Error('پلتفرم طرح تخفیف اشتراکی الزامی است.');
    const shareBp = Math.max(0, Math.min(10000, Math.trunc(Number(planInput.platformShareBp ?? 0))));
    const startDate = Dates.parseJalali(planInput.startDate || '')?.iso || '';
    const endDate = Dates.parseJalali(planInput.endDate || '')?.iso || '';
    if (startDate && endDate && startDate > endDate) {
      throw new Error('تاریخ شروع طرح نمی‌تواند بعد از تاریخ پایان باشد.');
    }
    if (!Array.isArray(this.#data.sharedDiscountPlans)) {
      this.#data.sharedDiscountPlans = [];
    }
    const now = Date.now();
    const id = cleanText(planInput.id || '', 80) || uid('sdplan');
    const idx = this.#data.sharedDiscountPlans.findIndex((p) => p?.id === id);
    const rec = {
      id,
      name,
      platform,
      platformShareBp: shareBp,
      startDate,
      endDate,
      active: planInput.active !== false,
      note: cleanText(planInput.note || '', 200),
      updatedAt: now,
      updatedBy: cleanText(actor, 60),
      createdAt: idx >= 0 ? this.#data.sharedDiscountPlans[idx].createdAt || now : now,
    };
    if (idx >= 0) this.#data.sharedDiscountPlans[idx] = rec;
    else this.#data.sharedDiscountPlans.unshift(rec);
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  deleteSharedDiscountPlan(planId, actor = 'کاربر') {
    const list = Array.isArray(this.#data.sharedDiscountPlans) ? this.#data.sharedDiscountPlans : [];
    const idx = list.findIndex((p) => p?.id === planId && !p.deletedAt);
    if (idx < 0) return false;
    list[idx] = { ...list[idx], deletedAt: Date.now(), deletedBy: cleanText(actor, 60) };
    this.#persist(this.#data);
    this.#emit();
    return true;
  }

  getActiveSharedDiscountPlansForOrder(platform, orderDate) {
    const platKey = normalizeChannelKey(platform || '');
    const ordD = Dates.parseJalali(orderDate || '')?.iso || '';
    return this.listSharedDiscountPlans().filter((p) => {
      if (!p.active) return false;
      if (platKey && p.platform !== platKey) return false;
      if (ordD) {
        if (p.startDate && ordD < p.startDate) return false;
        if (p.endDate && ordD > p.endDate) return false;
      }
      return true;
    });
  }
}

/**
 * محاسبه دقیق تخفیف اشتراکی با عدد صحیح تومان و بیس‌پوینت (Money.applyBp)
 * - پرداخت مشتری = P - D
 * - سهم پلتفرم = D * s
 * - مبنای تسویه و کارمزد = P - D + (D * s)
 * - کارمزد = مبنا * درصد کارمزد
 * - تسویه با ما = مبنا - کارمزد
 * کاملاً مستقل از سازوکار platformDiscount (تخفیف پس از فروش روی کارمزد)
 */
export function computeSharedDiscountBreakdown({
  grossPrice = 0,
  discountAmount = 0,
  platformShareBp = 0,
  commissionRateBp = 0,
} = {}) {
  const P = Math.max(0, Money.roundMoney(grossPrice));
  const D = Math.max(0, Math.min(P, Money.roundMoney(discountAmount)));
  const sBp = Math.max(0, Math.min(10000, Math.trunc(Number(platformShareBp) || 0)));
  const cBp = Math.max(0, Math.min(10000, Math.trunc(Number(commissionRateBp) || 0)));
  const customerPays = P - D;
  const platformShare = Money.applyBp(D, sBp);
  const sellerShare = D - platformShare;
  const settlementBase = customerPays + platformShare;
  const commission = Money.applyBp(settlementBase, cBp);
  const settlementAmount = settlementBase - commission;
  return {
    grossPrice: P,
    discountAmount: D,
    platformShareBp: sBp,
    commissionRateBp: cBp,
    customerPays,
    platformShare,
    sellerShare,
    settlementBase,
    commission,
    settlementAmount,
  };
}

/**
 * بازگرداندن سهم‌های تخفیف اشتراکی در مرجوعی کامل/جزئی با عدد صحیح بدون اختلاف تراز
 */
export function computeSharedDiscountReturnBreakdown(breakdown, returnRatioBp = 10000) {
  const rBp = Math.max(0, Math.min(10000, Math.trunc(Number(returnRatioBp) || 0)));
  const grossReturned = Money.applyBp(breakdown?.grossPrice || 0, rBp);
  const discountReturned = Money.applyBp(breakdown?.discountAmount || 0, rBp);
  const customerRefund = grossReturned - discountReturned;
  const platformShareReturned = Money.applyBp(breakdown?.platformShare || 0, rBp);
  const sellerShareReturned = discountReturned - platformShareReturned;
  const settlementBaseReversed = customerRefund + platformShareReturned;
  const commissionReversed = Money.applyBp(breakdown?.commission || 0, rBp);
  const settlementReversed = settlementBaseReversed - commissionReversed;
  return {
    returnRatioBp: rBp,
    grossReturned,
    discountReturned,
    customerRefund,
    platformShareReturned,
    sellerShareReturned,
    settlementBaseReversed,
    commissionReversed,
    settlementReversed,
  };
}

/**
 * محاسبه اختلاف مالی برای پیش‌نمایش سند تعدیل ماه مالی بسته
 */
export function computeOrderAdjustmentDelta(prev = {}, next = {}) {
  const deltaSales = Money.roundMoney((next.sales || 0) - (prev.sales || 0));
  const deltaCommission = Money.roundMoney((next.commission || 0) - (prev.commission || 0));
  const deltaBuy = Money.roundMoney((next.buy || 0) - (prev.buy || 0));
  const deltaShip = Money.roundMoney((next.ship || 0) - (prev.ship || 0));
  const deltaRefund = Money.roundMoney((next.refund || 0) - (prev.refund || 0));
  const deltaProfit = deltaSales - deltaCommission - deltaBuy - deltaShip - deltaRefund;
  return {
    deltaSales,
    deltaCommission,
    deltaBuy,
    deltaShip,
    deltaRefund,
    deltaProfit,
    hasChange: deltaSales !== 0 || deltaCommission !== 0 || deltaBuy !== 0 || deltaShip !== 0 || deltaRefund !== 0,
  };
}

export const accRepo = new AccountingRepository();

registerAccountingDataProvider(() => ({ data: accRepo.getData(), version: accRepo.version }));

export function getAccountingContextHelpers() {
  const crmData = crmRepo.getData();
  return {
    omMap: crmData.om || {},
    cxMap: crmData.cx || {},
  };
}

/* ============================================================================
 * ۱۲. کش هوشمند محاسبات سنگین حسابداری بر اساس rev و بازه تاریخ
 * ============================================================================ */

const PAY_LABEL_MAP = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));

function createEmptyAccCache() {
  return {
    baseKey: '',
    activeOrders: null,
    autoApproxBp: 5500,
    ordersByYm: null,
    finByOrderId: null,
    sellersList: null,
    suppliersList: null,
    receivables: null,
    ltvList: null,
    supplierLedgers: null,
    accountBalances: null,
    returnReasons: null,
    summaryMap: new Map(),
    monthlyMap: new Map(),
    alertsMap: new Map(),
    ledgerMap: new Map(),
    summaryExtrasMap: new Map(),
    reportsMap: new Map(),
  };
}

let ACC_BUNDLE_CACHE = createEmptyAccCache();
let ACC_CACHE_HITS = 0;
let ACC_CACHE_MISSES = 0;

export function clearAccountingCache() {
  ACC_BUNDLE_CACHE = createEmptyAccCache();
  ACC_CACHE_HITS = 0;
  ACC_CACHE_MISSES = 0;
  PARSE_CACHE.clear();
  EPOCH_DAY_CACHE.clear();
  Calc.clearCommissionCache();
}

function setBoundedMap(map, key, val, limit = 24) {
  if (map.size >= limit && !map.has(key)) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(key, val);
  return val;
}

function buildAccountingBaseKey({ orders, rev, accData }) {
  const len = Array.isArray(orders) ? orders.length : 0;
  const finCount = accData?.orderFin ? Object.keys(accData.orderFin).length : 0;
  const expCount = Array.isArray(accData?.expenses) ? accData.expenses.length : 0;
  const payCount = Array.isArray(accData?.payments) ? accData.payments.length : 0;
  const chqCount = Array.isArray(accData?.cheques) ? accData.cheques.length : 0;
  const accCount = Array.isArray(accData?.accounts) ? accData.accounts.length : 0;
  const supCount = Array.isArray(accData?.suppliers) ? accData.suppliers.length : 0;
  const jrnCount = Array.isArray(accData?.journal) ? accData.journal.length : 0;
  const v6Counts = V6_ARRAY_ENTITY_KEYS.map((k) => (Array.isArray(accData?.[k]) ? accData[k].length : 0));
  const feeSig = Array.isArray(accData?.platformConfigs)
    ? accData.platformConfigs.map((c) => `${c?.key}:${Array.isArray(c?.feeSchedule) ? c.feeSchedule.length : 0}:${c?.feeBp ?? ''}`).join(',')
    : '';
  return buildDataVersionKey([
    rev ?? '',
    len,
    accRepo.version,
    crmRepo.version,
    accData?.schemaVersion ?? '',
    accData?.updatedAt ?? '',
    finCount,
    expCount,
    payCount,
    chqCount,
    accCount,
    supCount,
    jrnCount,
    feeSig,
    ...v6Counts,
    toJalaliISO(),
  ]);
}

function ensureAccountingBase({ orders, rev, accData, omMap }) {
  const baseKey = buildAccountingBaseKey({ orders, rev, accData });
  if (ACC_BUNDLE_CACHE.baseKey === baseKey && ACC_BUNDLE_CACHE.activeOrders) {
    ACC_CACHE_HITS += 1;
    return ACC_BUNDLE_CACHE;
  }
  ACC_CACHE_MISSES += 1;

  const activeOrders = [];
  const ordersByYm = new Map();
  const sellersSet = new Set();
  const suppliersSet = new Set();
  const orderFinMap = accData.orderFin || EMPTY_ACC_FIN;
  let bpSalesSum = 0;
  let bpBuySum = 0;
  let bpCount = 0;
  const srcOrders = orders || [];

  for (let i = 0; i < srcOrders.length; i += 1) {
    const o = srcOrders[i];
    if (!o || o.archived) continue;
    activeOrders.push(o);
    const parsed = Dates.parseJalali(o.date);
    if (parsed) {
      let bucket = ordersByYm.get(parsed.ym);
      if (!bucket) {
        bucket = [];
        ordersByYm.set(parsed.ym, bucket);
      }
      bucket.push(o);
    }
    if (o.seller) sellersSet.add(o.seller);
    const derivedSupLines = deriveOrderLines(o, orderFinMap[o.id] || null);
    for (const ln of derivedSupLines) {
      if (ln.supplier) suppliersSet.add(normalizeSupplierName(ln.supplier));
    }
    if (!derivedSupLines.some((ln) => ln.supplier) && o.supplier) {
      suppliersSet.add(normalizeSupplierName(o.supplier));
    }

    const om = omMap?.[o.id] || EMPTY_ACC_OM;
    if (!om.cancelled && o.status !== 'cancelled' && !om.depositOnly) {
      const fin = orderFinMap[o.id];
      const buy = Money.roundMoney(fin?.buy ?? o.accounting?.buyCost ?? 0);
      const gross = orderAmountToman(o);
      if (buy > 0 && gross > 0) {
        bpSalesSum += gross;
        bpBuySum += buy;
        bpCount += 1;
      }
    }
  }

  const autoApproxBp =
    bpCount < 10 || bpSalesSum <= 0
      ? 5500
      : Math.min(9500, Math.max(1000, Math.round((bpBuySum / bpSalesSum) * 10000)));
  const psByOrderId = new Map();
  for (const ps of accData.platformSales || []) {
    if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') {
      psByOrderId.set(ps.matchedOrderId, ps);
    }
  }
  const baseCalcCtx = {
    platformConfigs: accData.platformConfigs || null,
    platformSalesByOrderId: psByOrderId,
  };
  const finByOrderId = new Map();
  for (let i = 0; i < activeOrders.length; i += 1) {
    const o = activeOrders[i];
    const fin = orderFinMap[o.id];
    const om = omMap?.[o.id] || EMPTY_ACC_OM;
    finByOrderId.set(o.id, Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoApproxBp, baseCalcCtx));
  }

  ACC_BUNDLE_CACHE = {
    ...createEmptyAccCache(),
    baseKey,
    activeOrders,
    autoApproxBp,
    ordersByYm,
    finByOrderId,
    sellersList: Array.from(sellersSet),
    suppliersList: Array.from(suppliersSet),
  };
  return ACC_BUNDLE_CACHE;
}

function applyDeductCommissionToggle(monthlyBase, deductCommission) {
  if (!deductCommission) return monthlyBase;
  let totalNetProfit = 0;
  const months = monthlyBase.months.map((m) => {
    const netProfit = m.baseProfit - m.sellerCommission;
    totalNetProfit += netProfit;
    return { ...m, profit: netProfit, netProfit };
  });
  return {
    months,
    currentMonth: months[months.length - 1] || null,
    totalNetProfit,
    deductCommission: true,
    approxLabel: monthlyBase.approxLabel,
  };
}

/**
 * دریافت نتایج کش‌شده محاسبات حسابداری برای یک بازه تاریخ و rev.
 * محاسبه‌های سنگین فقط یک‌بار به ازای هر شماره‌ی نسخه‌ی داده (rev + accRepo.version + crmRepo.version)
 * محاسبه می‌شوند و با جابه‌جایی بین تب‌ها یا فیلترهای قبلی دوباره اجرا نمی‌شوند.
 */
export function getCachedAccountingBundle({
  orders,
  rev,
  accData,
  omMap,
  cxMap,
  filters = {},
  anchorYm,
  deductCommission = false,
  includeMonthly = false,
  includeReceivables = false,
  includeLtv = false,
  includeAlerts = false,
  includeSuppliers = false,
  includeAccountBalances = false,
  includeLedger = false,
  includeReports = false,
  includeSummaryExtras = false,
  breakdownDim = '',
}) {
  const base = ensureAccountingBase({ orders, rev, accData, omMap });
  const pre = {
    activeOrders: base.activeOrders,
    autoApproxBp: base.autoApproxBp,
    ordersByYm: base.ordersByYm,
    finByOrderId: base.finByOrderId,
  };

  const filterKey = [
    filters.month || '',
    filters.startDate || '',
    filters.endDate || '',
    filters.seller || '',
    filters.category || '',
    filters.supplier || '',
    filters.payMethod || '',
  ].join('|');

  let summary = base.summaryMap.get(filterKey);
  if (!summary) {
    const isSingleMonthOnly =
      !filters.startDate &&
      !filters.endDate &&
      Boolean(filters.month);
    const monthBucket = isSingleMonthOnly ? (base.ordersByYm.get(filters.month) || []) : null;
    summary = Calc.calculatePeriodSummary({
      orders: monthBucket || base.activeOrders,
      accData,
      omMap,
      cxMap,
      filters,
      _precomputed: monthBucket
        ? { activeOrders: base.activeOrders, autoApproxBp: base.autoApproxBp, candidateOrders: monthBucket, skipDateCheck: true, finByOrderId: base.finByOrderId }
        : { activeOrders: base.activeOrders, autoApproxBp: base.autoApproxBp, finByOrderId: base.finByOrderId },
    });
    setBoundedMap(base.summaryMap, filterKey, summary, 24);
  }

  let receivables = base.receivables;
  if ((includeReceivables || includeAlerts) && !receivables) {
    receivables = Reports.computeReceivables(base.activeOrders, accData, omMap, pre);
    base.receivables = receivables;
  }

  let ltvList = base.ltvList;
  if ((includeLtv || includeAlerts || includeReports) && !ltvList) {
    ltvList = Reports.computeCustomerLtv(base.activeOrders, accData, omMap, cxMap, pre);
    base.ltvList = ltvList;
  }

  let alertsAndInsights = null;
  if (includeAlerts) {
    alertsAndInsights = base.alertsMap.get(filterKey);
    if (!alertsAndInsights) {
      alertsAndInsights = setBoundedMap(
        base.alertsMap,
        filterKey,
        Reports.buildAlertsAndInsights(summary, accData, receivables, ltvList),
        24
      );
    }
  }

  let supplierLedgers = base.supplierLedgers;
  if (includeSuppliers && !supplierLedgers) {
    supplierLedgers = Reports.computeSupplierLedgers(base.activeOrders, accData, omMap, pre);
    base.supplierLedgers = supplierLedgers;
  }

  let accountBalances = base.accountBalances;
  if (includeAccountBalances && !accountBalances) {
    accountBalances = Reports.computeAccountBalances(base.activeOrders, accData, omMap);
    base.accountBalances = accountBalances;
  }

  let returnReasons = base.returnReasons;
  if (includeReports && !returnReasons) {
    returnReasons = Calc.buildReturnReasonsReport(base.activeOrders, accData, omMap);
    base.returnReasons = returnReasons;
  }

  let ledgerData = null;
  if (includeLedger) {
    ledgerData = base.ledgerMap.get(filterKey);
    if (!ledgerData) {
      const entries = Ledger.buildAutoEntries(summary, accData);
      const trialBalance = Ledger.computeTrialBalance(entries);
      ledgerData = setBoundedMap(base.ledgerMap, filterKey, { entries, trialBalance }, 16);
    }
  }

  const commCfg = accData?.settings?.commission || {};
  const commCfgKey = `${accData?.settings?.commissionOn || 'sales'}|${commCfg.defaultBp ?? 500}|${commCfg.floor ?? 0}|${commCfg.cap ?? 0}|${Object.keys(commCfg.bySeller || {}).sort().map((k) => `${k}:${commCfg.bySeller[k]}`).join(',')}`;
  const commCacheKey = `${base.baseKey}|${filterKey}|${summary?.startIso || ''}|${summary?.endIso || ''}|${commCfgKey}`;

  let summaryExtras = null;
  let profitBreakdown = null;
  if (includeSummaryExtras || breakdownDim) {
    summaryExtras = base.summaryExtrasMap.get(filterKey);
    if (!summaryExtras) {
      const paySplit = Calc.buildPaymentMethodSplit(summary.rows);
      const sellerCommissions = Calc.calculateSellerCommissions(summary.rows, accData.settings, { cacheKey: commCacheKey });
      const totalSellerComm = sellerCommissions.reduce((acc, c) => acc + c.commission, 0);
      summaryExtras = setBoundedMap(
        base.summaryExtrasMap,
        filterKey,
        {
          paySplit,
          sellerCommissions,
          totalSellerComm,
          breakdowns: new Map(),
        },
        24
      );
    }
    if (breakdownDim) {
      profitBreakdown = summaryExtras.breakdowns.get(breakdownDim);
      if (!profitBreakdown) {
        profitBreakdown = Calc.buildProfitBreakdown(summary.rows, breakdownDim);
        summaryExtras.breakdowns.set(breakdownDim, profitBreakdown);
      }
    }
  }

  let reportsGroups = null;
  if (includeReports) {
    reportsGroups = base.reportsMap.get(filterKey);
    if (!reportsGroups) {
      const commissions = summaryExtras?.sellerCommissions
        || Calc.calculateSellerCommissions(summary.rows, accData.settings, { cacheKey: commCacheKey });
      reportsGroups = setBoundedMap(
        base.reportsMap,
        filterKey,
        {
          bySeller: Reports.groupBreakdown(summary.rows, (r) => r.order.seller || 'نامشخص'),
          byCat: Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product)),
          bySup: Reports.groupBreakdownByLines(
            summary.rows,
            (r) => deriveOrderLines(r.order, accData.orderFin?.[r.order.id] || null),
            (r, ln, isMulti) => normalizeSupplierName(ln?.supplier || (isMulti ? '' : r.order.supplier))
          ),
          byPay: Reports.groupBreakdown(summary.rows, (r) => PAY_LABEL_MAP[r.payKey] || r.payKey),
          byCity: Reports.groupBreakdown(summary.rows, (r) => r.order.city || 'نامشخص'),
          byProd: Reports.groupBreakdown(summary.rows, (r) => r.order.product || 'نامشخص').slice(0, 15),
          byColorSize: Reports.groupBreakdownByLines(
            summary.rows,
            (r) => deriveOrderLines(r.order, accData.orderFin?.[r.order.id] || null),
            (r, ln, isMulti) => {
              const cs = detectColorAndSize(
                ln?.name || r.order.product,
                ln?.color || (isMulti ? '' : r.order.color),
                ln?.size || (isMulti ? '' : r.order.size)
              );
              return `${cs.color || 'نامشخص'} · سایز ${cs.size || '—'}`;
            }
          ).slice(0, 15),
          commissions,
          commCacheKey,
        },
        16
      );
    }
  }

  let monthly12 = null;
  let prevSummary = null;
  let yoySummary = null;

  if (includeMonthly) {
    const effAnchor = anchorYm || summary.month || toJalaliISO().slice(0, 7);
    let mEntry = base.monthlyMap.get(effAnchor);
    if (!mEntry) {
      const monthly12Base = Calc.calculateMonthlyNetProfit(base.activeOrders, accData, omMap, cxMap, {
        anchorYm: effAnchor,
        monthsCount: 12,
        deductCommission: false,
        _precomputed: pre,
      });
      const prevYm = Dates.shiftYM(effAnchor, -1);
      const yoyYm = Dates.shiftYM(effAnchor, -12);
      const getMonthSummaryCached = (ym) => {
        const mk = `${ym}||||||`;
        let hit = base.summaryMap.get(mk);
        if (!hit) {
          const bucket = base.ordersByYm.get(ym) || [];
          hit = Calc.calculatePeriodSummary({
            orders: bucket,
            accData,
            omMap,
            cxMap,
            filters: { month: ym },
            _precomputed: { activeOrders: base.activeOrders, autoApproxBp: base.autoApproxBp, candidateOrders: bucket, skipDateCheck: true, finByOrderId: base.finByOrderId },
          });
          setBoundedMap(base.summaryMap, mk, hit, 24);
        }
        return hit;
      };
      mEntry = {
        monthly12Base,
        monthly12WithComm: null,
        prevSummary: getMonthSummaryCached(prevYm),
        yoySummary: getMonthSummaryCached(yoyYm),
      };
      setBoundedMap(base.monthlyMap, effAnchor, mEntry, 12);
    }
    if (deductCommission) {
      if (!mEntry.monthly12WithComm) {
        mEntry.monthly12WithComm = applyDeductCommissionToggle(mEntry.monthly12Base, true);
      }
      monthly12 = mEntry.monthly12WithComm;
    } else {
      monthly12 = mEntry.monthly12Base;
    }
    prevSummary = mEntry.prevSummary;
    yoySummary = mEntry.yoySummary;
  }

  return {
    summary,
    receivables,
    ltvList,
    alertsAndInsights,
    supplierLedgers,
    accountBalances,
    returnReasons,
    ledgerData,
    summaryExtras,
    profitBreakdown,
    reportsGroups,
    monthly12,
    prevSummary,
    yoySummary,
    sellersList: base.sellersList,
    suppliersList: base.suppliersList,
    autoApproxBp: base.autoApproxBp,
    activeOrders: base.activeOrders,
  };
}

