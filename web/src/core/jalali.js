/** ابزارهای بومی فارسی: اعداد، تومان، موبایل، بارکد پست و تقویم شمسی */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function toLatinDigits(input) {
  const t = String(input ?? '');
  if (!/[۰-۹٠-٩]/.test(t)) return t;
  return t
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

const FA_FMT = new Intl.NumberFormat('fa-IR');
export function faNumber(num) {
  if (typeof num === 'number') return Number.isFinite(num) ? FA_FMT.format(num) : '۰';
  const n = Number(toLatinDigits(num).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? FA_FMT.format(n) : '۰';
}

export function formatToman(amount) {
  return `${faNumber(Math.round(Number(amount) || 0))} تومان`;
}

export function toFaDigits(input) {
  return toLatinDigits(input).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}

/**
 * نمایش کد مشتری یا شماره سفارش با ارقام فارسی و بدون جداکننده هزارگان (مثل «۱۰۰۱»)
 */
export function formatCodeFa(val) {
  if (val === undefined || val === null) return '';
  const s = toLatinDigits(String(val)).trim();
  if (!s) return '';
  return s.replace(/[,٬]/g, '').replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}

/**
 * نمایش شماره تماس با ارقام فارسی، حفظ صفر اول و بدون جداکننده هزارگان (مثل «۰۹۱۲ ۳۴۵ ۶۷۸۹»)
 * برای طول‌های غیرمعمول، همان رشته را با ارقام فارسی و بدون گروه‌بندی برمی‌گرداند.
 */
export function formatPhoneFa(raw) {
  if (raw === undefined || raw === null) return '';
  const s = toLatinDigits(String(raw)).trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (!digits) return toFaDigits(s);
  if (digits.length === 11 && digits.startsWith('09')) {
    return `${toFaDigits(digits.slice(0, 4))} ${toFaDigits(digits.slice(4, 7))} ${toFaDigits(digits.slice(7))}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `${toFaDigits(digits.slice(0, 3))} ${toFaDigits(digits.slice(3, 7))} ${toFaDigits(digits.slice(7))}`;
  }
  if (digits.length === 10 && digits.startsWith('9')) {
    const withZero = `0${digits}`;
    return `${toFaDigits(withZero.slice(0, 4))} ${toFaDigits(withZero.slice(4, 7))} ${toFaDigits(withZero.slice(7))}`;
  }
  return toFaDigits(digits);
}

export function formatJalaliDateTimeFa(dateStr, timeStr = '') {
  const rd = toLatinDigits(dateStr ?? '').trim().replace(/-/g, '/');
  const dm = rd.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  const d = dm ? `${toFaDigits(dm[1])}/${toFaDigits(dm[2].padStart(2, '0'))}/${toFaDigits(dm[3].padStart(2, '0'))}` : (rd ? toFaDigits(rd) : '');
  const tm = toLatinDigits(timeStr ?? '').trim().match(/^(\d{1,2}):(\d{1,2})(?::\d{1,2})?$/);
  const t = tm ? `${toFaDigits(tm[1].padStart(2, '0'))}:${toFaDigits(tm[2].padStart(2, '0'))}` : '';
  return d && t ? `${d} ساعت ${t}` : d || (t ? `ساعت ${t}` : '');
}

/**
 * نمایش کد سفارش: بدون جداکننده‌ی هزارگان؛ اگر کد نبود و به شناسه‌ی داخلی برگشتیم،
 * ارقام تصادفی شناسه نباید به‌صورت یک «شماره‌ی سفارش» ساختگی نشان داده شود. خروجی همیشه HTML-امن است.
 */
export function faOrderCode(code, id) {
  const hasCode = code !== undefined && code !== null && String(code).trim() !== '';
  if (hasCode) return formatCodeFa(code);
  const raw = String(id ?? '').trim();
  if (!raw) return '—';
  const m = /^[A-Za-z]+_(\d{1,9})$/.exec(raw);
  if (m) return formatCodeFa(m[1]);
  if (/^\d{1,9}$/.test(raw)) return formatCodeFa(raw);
  const short = raw.length > 8 ? `…${raw.slice(-6)}` : raw;
  return short.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function parseAmount(val) {
  let c = toLatinDigits(val).replace(/[,٬،/\s_]|[^\d.-]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+$/.test(c)) c = c.replace(/\./g, '');
  const n = Number(c);
  return !Number.isFinite(n) || n > 1e13 ? 0 : Math.max(0, Math.round(n));
}

export function normalizePhone(raw) {
  let digits = toLatinDigits(raw).replace(/\D/g, '');
  if (digits.startsWith('0098')) digits = digits.slice(4);
  else if (digits.startsWith('98') && digits.length >= 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('9')) digits = `0${digits}`;
  return digits;
}

export function toIntlPhone(raw) {
  const local = normalizePhone(raw);
  return local.length === 11 && local.startsWith('09') ? `98${local.slice(1)}` : local;
}

export function normalizePersian(text) {
  return toLatinDigits(text)
    .replace(/[يئ]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[\u200c\u200d\u064B-\u065F\u0670]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function validateIranPostBarcode(code) {
  const normalized = toLatinDigits(code).replace(/\D/g, '');
  if (!normalized) return { valid: false, normalized: '', reason: 'کد رهگیری خالی است' };
  if (normalized.length !== 24) {
    return {
      valid: false,
      normalized,
      reason: `کد پست باید ۲۴ رقم باشد (فعلی: ${faNumber(normalized.length)} رقم)`,
    };
  }
  if (/^(\d)\1+$/.test(normalized) || /^0{12}/.test(normalized)) {
    return { valid: false, normalized, reason: 'کد پست ساختگی یا نامعتبر به نظر می‌رسد (صفرهای ابتدایی/ارقام تکراری)' };
  }
  return { valid: true, normalized, reason: 'معتبر' };
}

let JALALI_ISO_FMT = null;
let JALALI_LONG_FMT = null;
const JALALI_ISO_CACHE = new Map();
let TODAY_LONG_KEY = -1;
let TODAY_LONG_VAL = '';

function localDayKey(d) {
  const t = d.getTime();
  return Number.isFinite(t) ? d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate() : null;
}

export function toJalaliISO(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const key = localDayKey(d);
  if (key !== null && JALALI_ISO_CACHE.has(key)) return JALALI_ISO_CACHE.get(key);
  let res;
  try {
    if (!JALALI_ISO_FMT) {
      JALALI_ISO_FMT = new Intl.DateTimeFormat('en-u-ca-persian', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    }
    const parts = JALALI_ISO_FMT.formatToParts(d);
    let y = '1405';
    let m = '01';
    let day = '01';
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      if (p.type === 'year') y = p.value;
      else if (p.type === 'month') m = p.value;
      else if (p.type === 'day') day = p.value;
    }
    res = `${y}/${m.padStart(2, '0')}/${day.padStart(2, '0')}`;
  } catch {
    res = d.toISOString().slice(0, 10).replace(/-/g, '/');
  }
  if (key !== null) {
    if (JALALI_ISO_CACHE.size > 400) JALALI_ISO_CACHE.clear();
    JALALI_ISO_CACHE.set(key, res);
  }
  return res;
}

const JALALI_HTML_ESCAPE = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
});

export function displayJalali(jalaliIso) {
  if (!jalaliIso) return '—';
  return String(jalaliIso)
    .replace(/\d/g, (d) => FA_DIGITS[Number(d)])
    .replace(/[&<>"'`]/g, (ch) => JALALI_HTML_ESCAPE[ch]);
}

export function todayLongPersian() {
  const now = new Date();
  const key = localDayKey(now);
  if (key !== null && key === TODAY_LONG_KEY && TODAY_LONG_VAL) return TODAY_LONG_VAL;
  let val;
  try {
    if (!JALALI_LONG_FMT) {
      JALALI_LONG_FMT = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
    }
    val = JALALI_LONG_FMT.format(now);
  } catch {
    val = displayJalali(toJalaliISO(now));
  }
  if (key !== null) {
    TODAY_LONG_KEY = key;
    TODAY_LONG_VAL = val;
  }
  return val;
}

export function daysUntilJalaliBirthday(birthJalali) {
  const norm = toLatinDigits(birthJalali).replace(/-/g, '/').trim();
  const match = norm.match(/(?:\d{4}\/)?(\d{1,2})\/(\d{1,2})/);
  if (!match) return null;
  const bm = Number(match[1]);
  const bd = Number(match[2]);
  if (bm < 1 || bm > 12 || bd < 1 || bd > 31) return null;

  const [, tm, td] = toJalaliISO().split('/').map(Number);
  const toDayOfYear = (m, d) => (m <= 6 ? (m - 1) * 31 + d : 186 + (m - 7) * 30 + d);
  const diff = toDayOfYear(bm, bd) - toDayOfYear(tm, td);
  return diff >= 0 ? diff : diff + 365;
}

export function jalaliToGregorian(jy, jm, jd) {
  let y = Number(jy);
  const m = Number(jm);
  const d = Number(jd);
  let gy;
  if (y > 979) {
    gy = 1600;
    y -= 979;
  } else {
    gy = 621;
  }
  let days =
    365 * y +
    Math.floor(y / 33) * 8 +
    Math.floor(((y % 33) + 3) / 4) +
    78 +
    d +
    (m < 7 ? (m - 1) * 31 : (m - 7) * 30 + 186);
  gy += 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const salA = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm;
  for (gm = 0; gm < 13; gm++) {
    const v = salA[gm];
    if (gd <= v) break;
    gd -= v;
  }
  return [gy, gm, gd];
}

