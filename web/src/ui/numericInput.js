/**
 * ابزار مشترک پذیرش ارقام فارسی و عربی (۰-۹ / ٠-٩) در تمام فیلدهای عددی، مبلغ، تلفن و کدها
 * - تبدیل لحظه‌ای هنگام تایپ (`input`) و چسباندن (`paste`) با حفظ مکان نشانگر (cursor)
 * - تبدیل ممیز فارسی (`٫`) به `.` و حذف جداکننده‌های هزارگان (`٬`، `،`، `,`، فاصله) و حروف
 * - اعتبارسنجی `data-min` / `data-max` / `data-step` در جاوااسکریپت (بدون تضعیف قوانین قبلی)
 * - سازگار با CSP سخت‌گیرانه (بدون اسکریپت یا style inline) و نمایشگر ۳۶۰px RTL
 */

import { toLatinDigits } from '../core/jalali.js';

const PERSIAN_THOUSANDS_RE = /[\u066C\u060C,\s\u00A0\u200C]+/g;

/**
 * پاک‌سازی رشته عددی: تبدیل ارقام فارسی/عربی به لاتین، اصلاح ممیز فارسی و حذف کاراکترهای غیرمجاز
 */
export function normalizeNumericString(raw, { allowDecimal = true, allowNegative = false, truncateAtDot = false } = {}) {
  let s = toLatinDigits(String(raw ?? ''))
    .replace(/\u066B/g, '.')        // ممیز عربی/فارسی (٫)
    .replace(/\u2212/g, '-')        // علامت منفی یونیکد (−)
    .replace(PERSIAN_THOUSANDS_RE, '');

  // اگر فقط یک «.» نیست و کاربر ممکن است جداکننده هزارگان با ویرگول فارسی/انگلیسی وارد کرده باشد، حذف شده‌اند.
  if (truncateAtDot && !allowDecimal) {
    const di = s.indexOf('.');
    if (di >= 0) s = s.slice(0, di);
  }
  let out = '';
  let hasDot = false;
  let hasSign = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch >= '0' && ch <= '9') {
      out += ch;
    } else if (ch === '-' && allowNegative && !hasSign && out.length === 0) {
      out += '-';
      hasSign = true;
    } else if (ch === '.' && allowDecimal && !hasDot) {
      out += '.';
      hasDot = true;
    }
  }
  return out;
}

/**
 * تبدیل هر رشته یا عنصر input دارای ارقام فارسی/عربی/جداکننده هزارگان به عدد واقعی
 */
export function parseNumericInput(
  rawOrEl,
  { fallback = NaN, allowDecimal = true, allowNegative = true } = {}
) {
  const raw = rawOrEl && typeof rawOrEl === 'object' && 'value' in rawOrEl ? rawOrEl.value : rawOrEl;
  const clean = normalizeNumericString(raw, { allowDecimal, allowNegative });
  if (!clean || clean === '-' || clean === '.') return fallback;
  const n = Number(clean);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * اعتبارسنجی محدوده `min`/`max` پس از تبدیل `type="number"` به `type="text"`
 */
export function validateNumericBounds(rawOrEl, { min = null, max = null, allowDecimal = true, allowNegative = true } = {}) {
  const raw = rawOrEl && typeof rawOrEl === 'object' && 'value' in rawOrEl ? rawOrEl.value : rawOrEl;
  const clean = normalizeNumericString(raw, { allowDecimal, allowNegative });
  if (!clean) return { ok: true, value: null, error: '' };
  const n = Number(clean);
  if (!Number.isFinite(n)) return { ok: false, value: null, error: 'مقدار عددی معتبر نیست.' };
  const minN = min !== null && min !== '' && Number.isFinite(Number(min)) ? Number(min) : null;
  const maxN = max !== null && max !== '' && Number.isFinite(Number(max)) ? Number(max) : null;
  if (minN !== null && n < minN) return { ok: false, value: n, error: `مقدار نباید کمتر از ${minN} باشد.` };
  if (maxN !== null && n > maxN) return { ok: false, value: n, error: `مقدار نباید بیشتر از ${maxN} باشد.` };
  return { ok: true, value: n, error: '' };
}

/**
 * محاسبه مکان جدید نشانگر (cursor) پس از تبدیل ارقام و حذف کاراکترهای غیرمجاز
 */
export function computePreservedCaret(rawBeforeCaret, normalizedValue, options = {}) {
  const normPrefix = options.digitsOnly
    ? toLatinDigits(String(rawBeforeCaret ?? '')).replace(/[^\d+]/g, '')
    : normalizeNumericString(rawBeforeCaret, options);
  return Math.min(normPrefix.length, normalizedValue.length);
}

function applyBoundsValidity(input, opts) {
  const min = input.dataset?.min ?? input.getAttribute?.('min') ?? null;
  const max = input.dataset?.max ?? input.getAttribute?.('max') ?? null;
  if (min === null && max === null) return;
  const res = validateNumericBounds(input.value, { min, max, ...opts });
  if (typeof input.setCustomValidity === 'function') {
    input.setCustomValidity(res.ok ? '' : res.error);
  }
  if (typeof input.setAttribute === 'function') {
    if (res.ok) input.removeAttribute?.('aria-invalid');
    else input.setAttribute('aria-invalid', 'true');
  }
}

function handleFieldNormalize(input, { digitsOnly = false, allowDecimal = false, allowNegative = false } = {}) {
  const prev = String(input.value ?? '');
  const caret = typeof input.selectionStart === 'number' ? input.selectionStart : prev.length;
  const beforeCaret = prev.slice(0, caret);

  const next = digitsOnly
    ? toLatinDigits(prev).replace(/[^\d+]/g, '')
    : normalizeNumericString(prev, { allowDecimal, allowNegative });

  if (next !== prev) {
    input.value = next;
    if (typeof input.setSelectionRange === 'function') {
      const nextCaret = computePreservedCaret(beforeCaret, next, { digitsOnly, allowDecimal, allowNegative });
      try {
        input.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // برخی مرورگرها روی inputهای غیرمتنی setSelectionRange ندارند
      }
    }
  }
  if (!digitsOnly) {
    applyBoundsValidity(input, { allowDecimal, allowNegative });
  }
}

/**
 * فعال‌سازی خودکار پذیرش ارقام فارسی/عربی روی تمام فیلدهای عددی، مبلغ، تلفن و کدها درون container
 */
export function enhanceNumericInputs(container) {
  if (!container?.querySelectorAll) return 0;
  let count = 0;

  const bind = (input, opts) => {
    if (input.dataset?.numEnhanced === '1') return;
    if (input.dataset) input.dataset.numEnhanced = '1';
    count += 1;

    input.addEventListener('input', () => handleFieldNormalize(input, opts));
    input.addEventListener('paste', (ev) => {
      const pasted = ev.clipboardData?.getData?.('text');
      if (typeof pasted !== 'string') return;
      ev.preventDefault();
      const cur = String(input.value ?? '');
      const start = typeof input.selectionStart === 'number' ? input.selectionStart : cur.length;
      const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
      const combined = cur.slice(0, start) + pasted + cur.slice(end);
      const before = cur.slice(0, start) + pasted;
      const next = opts.digitsOnly
        ? toLatinDigits(combined).replace(/[^\d+]/g, '')
        : normalizeNumericString(combined, opts);
      input.value = next;
      if (typeof input.setSelectionRange === 'function') {
        const nextCaret = computePreservedCaret(before, next, opts);
        try {
          input.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // ignore
        }
      }
      if (!opts.digitsOnly) applyBoundsValidity(input, opts);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (!opts.digitsOnly) {
      input.addEventListener('blur', () => applyBoundsValidity(input, opts));
    }
  };

  container.querySelectorAll('input[data-numeric]').forEach((input) => {
    const mode = input.dataset?.numeric || '';
    const step = input.dataset?.step || input.getAttribute?.('step') || '';
    const allowDecimal = mode === 'decimal' || step.includes('.');
    bind(input, { digitsOnly: false, allowDecimal, allowNegative: true, truncateAtDot: mode === 'int' && !allowDecimal });
  });

  container.querySelectorAll('input[data-digits-only], input[type="tel"]').forEach((input) => {
    bind(input, { digitsOnly: true, allowDecimal: false, allowNegative: false });
  });

  // فیلدهای مبلغ: تبدیل فوری ارقام فارسی/عربی پیش از فرمت هزارگان attachTomanFormatter
  container.querySelectorAll('input[data-toman-input]').forEach((input) => {
    if (input.dataset?.numEnhanced === '1') return;
    if (input.dataset) input.dataset.numEnhanced = '1';
    count += 1;
    input.addEventListener('paste', (ev) => {
      const pasted = ev.clipboardData?.getData?.('text');
      if (typeof pasted !== 'string') return;
      ev.preventDefault();
      const cur = String(input.value ?? '');
      const start = typeof input.selectionStart === 'number' ? input.selectionStart : cur.length;
      const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
      const cleaned = normalizeNumericString(pasted, { allowDecimal: false, allowNegative: true });
      input.value = cur.slice(0, start) + cleaned + cur.slice(end);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });

  return count;
}
