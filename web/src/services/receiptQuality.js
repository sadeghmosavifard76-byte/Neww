/**
 * تمیزسازی نام گیرنده و تشخیص کیفیت خوانش ردیف‌های رسید پستی
 *
 * - حذف کلمات اضافه از روی ثابت قابل ویرایش RECEIPT_NAME_STOP_WORDS
 * - یکسان‌سازی حروف فارسی/عربی (ی/ي، ک/ك، ه/ة، ا/آ)، نیم‌فاصله و ارقام
 * - نگهداری همزمان نام اصلی (originalName) و نام تمیزشده (cleanName)
 * - برچسب‌گذاری وضعیت خوانش هر ردیف به «مطمئن» یا «مشکوک»
 */

import { toLatinDigits } from '../core/jalali.js';

/**
 * فهرست قابل ویرایش کلمه‌های اضافه که از نام گیرنده کنار گذاشته می‌شوند.
 */
export const RECEIPT_NAME_STOP_WORDS = [
  'فروشگاه',
  'چرم',
  'آقای',
  'خانم',
  'اقایی',
  'فرستنده',
  'گیرنده',
  'پیشتاز',
  'عادی',
  'شرکت',
];

export const RECEIPT_ROW_STATUS = Object.freeze({
  CONFIDENT: 'مطمئن',
  SUSPICIOUS: 'مشکوک',
});

const EDGE_PUNCT_RE = /^[:\-–—_،,./\\()[\]«»"'؛]+|[:\-–—_،,./\\()[\]«»"'؛]+$/g;
const DIGIT_INSIDE_LETTERS_RE =
  /(?:\p{L}[0-9\u06F0-\u06F9\u0660-\u0669]|[0-9\u06F0-\u06F9\u0660-\u0669]\p{L})/u;
const SINGLE_LETTER_BETWEEN_SPACES_RE = /\s\p{L}(?=\s)/u;
const EDGE_SINGLE_LETTER_RE = /(?:^\p{L}\s|\s\p{L}$)/u;
const PERSIAN_TWO_LETTER_TOKEN_RE = /^[\u0621-\u064A\u067E\u0686\u0698\u06A9\u06AF\u06CC]{2}$/;

/** پسوندهای چسبان فارسی که به صورت جداشده نشانهٔ فاصلهٔ بی‌جا وسط کلمه‌اند */
const DETACHED_BOUND_SUFFIXES = new Set([
  'یان',
  'یی',
  'ئی',
  'های',
  'ترین',
  'گری',
]);

/** واژه‌های دوحرفی معتبر که در نام‌های فارسی می‌توانند مستقل ظاهر شوند */
const VALID_NAME_TWO_LETTER_ANY = new Set([
  'ال',
  'طه',
  'گل',
  'نو',
  'فر',
  'بو',
  'بن',
  'دل',
  'سر',
  'زر',
  'پر',
  'حق',
  'شب',
  'شه',
  'بی',
  'پو',
]);

/** واژه‌های دوحرفی معتبر که در ابتدای نام ترکیبی فارسی می‌آیند (مثل مه لقا، ام البنین، به‌آفرین) */
const VALID_NAME_TWO_LETTER_START = new Set([
  'ام',
  'مه',
  'به',
  'اب',
]);

/** واژه‌های دوحرفی معتبر که در نام شهرهای ترکیبی ایران می‌آیند (مثل آب سرد، سر پل ذهاب، پل دختر) */
const VALID_CITY_TWO_LETTER_ANY = new Set([
  'قم',
  'بم',
  'ری',
  'جم',
  'گز',
  'ون',
  'بن',
  'دز',
  'چم',
  'پل',
  'ده',
  'اب',
  'نو',
  'سر',
  'گل',
  'دو',
  'سه',
  'در',
  'بر',
  'به',
  'نی',
]);

/**
 * یکسان‌سازی کاراکترهای فارسی/عربی (ی/ي، ک/ك، ه/ة، ا/آ)، نیم‌فاصله و ارقام
 * (علامت  برای تشخیص ردیف مشکوک دست‌نخورده حفظ می‌شود)
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeReceiptText(text) {
  return toLatinDigits(text)
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[ةۀ]/g, 'ه')
    .replace(/[آأإٱ]/g, 'ا')
    .replace(/[\u0640\u064B-\u065F\u0670]/g, '')
    .replace(/[\u200c\u200d\u200e\u200f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * تمیز کردن نام گیرنده با حفظ همزمان نام اصلی و نام تمیزشده
 * @param {unknown} rawName
 * @param {{ stopWords?: string[] }} [options]
 * @returns {{ original: string, cleaned: string }}
 */
export function cleanReceiptName(rawName, options = {}) {
  const original = String(rawName ?? '').trim();
  const stopList = Array.isArray(options.stopWords) ? options.stopWords : RECEIPT_NAME_STOP_WORDS;
  const stopSet = new Set(stopList.map((w) => normalizeReceiptText(w)).filter(Boolean));

  const normalized = normalizeReceiptText(original);
  if (!normalized) {
    return { original, cleaned: '' };
  }

  const kept = [];
  for (const rawToken of normalized.split(' ')) {
    const token = rawToken.replace(EDGE_PUNCT_RE, '').trim();
    if (!token) continue;
    if (stopSet.has(token)) continue;
    kept.push(token);
  }

  return {
    original,
    cleaned: kept.join(' ').trim(),
  };
}

function hasMisplacedWordSpace(normalizedText, { isCity = false } = {}) {
  if (!normalizedText) return false;
  if (EDGE_SINGLE_LETTER_RE.test(normalizedText)) return true;

  const tokens = normalizedText.split(' ').filter(Boolean);
  if (tokens.length < 2) return false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i].replace(EDGE_PUNCT_RE, '');
    if (!token) continue;

    if (i > 0 && DETACHED_BOUND_SUFFIXES.has(token)) {
      return true;
    }

    if (PERSIAN_TWO_LETTER_TOKEN_RE.test(token)) {
      if (isCity) {
        if (!VALID_CITY_TWO_LETTER_ANY.has(token)) return true;
      } else {
        const allowed =
          VALID_NAME_TWO_LETTER_ANY.has(token) ||
          (i === 0 && VALID_NAME_TWO_LETTER_START.has(token));
        if (!allowed) return true;
      }
    }
  }

  return false;
}

function isOnlyDigits(text) {
  const compact = toLatinDigits(text).replace(/[\s\-–—_./،,()[\]:؛]+/g, '');
  return Boolean(compact) && /^\d+$/.test(compact);
}

/**
 * بررسی و برچسب‌گذاری وضعیت خوانش هر ردیف رسید پستی («مطمئن» یا «مشکوک»)
 * @param {{ name?: string, originalName?: string, cleanName?: string, city?: string }} row
 * @param {{ stopWords?: string[] }} [options]
 * @returns {{ originalName: string, cleanName: string, status: 'مطمئن'|'مشکوک', reasons: string[] }}
 */
export function classifyReceiptRow(row = {}, options = {}) {
  const rawName = String(row.originalName ?? row.name ?? '').trim();
  const { original, cleaned } =
    row.originalName !== undefined && row.cleanName !== undefined
      ? { original: String(row.originalName).trim(), cleaned: String(row.cleanName).trim() }
      : cleanReceiptName(rawName, options);

  const rawCity = String(row.city ?? '').trim();
  const effectiveCity = rawCity === '—' ? '' : rawCity;
  const normOriginal = normalizeReceiptText(original);
  const normCity = normalizeReceiptText(effectiveCity);

  const reasons = [];

  // ۱. علامت ناشناخته \uFFFD
  if (/\uFFFD/.test(original) || /\uFFFD/.test(cleaned) || /\uFFFD/.test(effectiveCity)) {
    reasons.push('وجود علامت ناشناخته (\uFFFD)');
  }

  // ۲. رقم وسط حروف (مثل چالو8)
  if (
    DIGIT_INSIDE_LETTERS_RE.test(original) ||
    DIGIT_INSIDE_LETTERS_RE.test(cleaned) ||
    DIGIT_INSIDE_LETTERS_RE.test(effectiveCity)
  ) {
    reasons.push('وجود رقم وسط حروف');
  }

  // ۳. اسمی که فقط عدد است
  if (isOnlyDigits(cleaned) || isOnlyDigits(original)) {
    reasons.push('نام فقط عدد است');
  }

  // ۴. حرف تکی بین دو فاصله
  if (
    SINGLE_LETTER_BETWEEN_SPACES_RE.test(normOriginal) ||
    SINGLE_LETTER_BETWEEN_SPACES_RE.test(cleaned) ||
    SINGLE_LETTER_BETWEEN_SPACES_RE.test(normCity)
  ) {
    reasons.push('وجود حرف تکی بین دو فاصله');
  }

  // ۵. فاصلهٔ بی‌جا وسط کلمه
  if (
    hasMisplacedWordSpace(cleaned, { isCity: false }) ||
    hasMisplacedWordSpace(normCity, { isCity: true })
  ) {
    reasons.push('فاصلهٔ بی‌جا وسط کلمه');
  }

  // نام خالی پس از تمیزسازی
  if (!cleaned && !reasons.length) {
    reasons.push('نام گیرنده خالی است');
  }

  return {
    originalName: original,
    cleanName: cleaned,
    status: reasons.length ? RECEIPT_ROW_STATUS.SUSPICIOUS : RECEIPT_ROW_STATUS.CONFIDENT,
    reasons,
  };
}
