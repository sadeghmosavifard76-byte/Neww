/**
 * موتور خالص شرکت‌های حمل‌ونقل و لینک رهگیری چندرسانه‌ای (گام ۱۲)
 *
 * - بدون وابستگی به DOM یا window (قابل استفاده و تست کامل در Node و مرورگر)
 * - پشتیبانی از پست پیشتاز، تیپاکس، چاپار، ماهکس، اسنپ‌باکس، سایر و شرکت‌های سفارشی کاربر
 * - اعتبارسنجی سختگیرانه آدرس‌های رهگیری (فقط https:// — جلوگیری از javascript:/http:/data:)
 * - حفظ سازگاری کامل با سفارش‌ها و مرسوله‌های قدیمی فاقد carrierId (پیش‌فرض: 'post')
 */

import { cleanText, safeUrl } from './security.js';
import { toLatinDigits } from './jalali.js';

export const DEFAULT_CARRIERS = Object.freeze([
  {
    id: 'post',
    label: 'پست جمهوری اسلامی',
    shortLabel: 'پست',
    icon: '📮',
    trackUrlTemplate: 'https://tracking.post.ir/?id={code}',
    codePattern: '^\\d{24}$',
    codeHint: '۲۴ رقم عددی (پست پیشتاز)',
    directGet: true,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'tipax',
    label: 'تیپاکس',
    shortLabel: 'تیپاکس',
    icon: '🚚',
    trackUrlTemplate: 'https://tipaxco.com/tracking',
    codePattern: '^[A-Za-z0-9-]{6,32}$',
    codeHint: 'کد رهگیری یا شماره قرارداد تیپاکس',
    directGet: false,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'chapar',
    label: 'چاپار',
    shortLabel: 'چاپار',
    icon: '📦',
    trackUrlTemplate: 'https://www.chaparnet.com/track',
    codePattern: '^\\d{8,20}$',
    codeHint: 'شماره بارنامه ۱۴ رقمی چاپار',
    directGet: false,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'mahex',
    label: 'ماهکس',
    shortLabel: 'ماهکس',
    icon: '✈️',
    trackUrlTemplate: 'https://mahex.com/tracking',
    codePattern: '^[A-Za-z0-9-]{6,25}$',
    codeHint: 'شماره بارنامه ماهکس',
    directGet: false,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'snapbox',
    label: 'اسنپ‌باکس / پیک',
    shortLabel: 'اسنپ‌باکس',
    icon: '🛵',
    trackUrlTemplate: 'https://snapp-box.com',
    codePattern: '',
    codeHint: 'کد رهگیری یا شماره سفارش پیک',
    directGet: false,
    enabled: true,
    builtIn: true,
  },
  {
    id: 'other',
    label: 'سایر / باربری',
    shortLabel: 'باربری',
    icon: '🚛',
    trackUrlTemplate: '',
    codePattern: '',
    codeHint: 'شماره بارنامه باربری یا متفرقه',
    directGet: false,
    enabled: true,
    builtIn: true,
  },
]);

const BUILTIN_MAP = new Map(DEFAULT_CARRIERS.map((c) => [c.id, c]));

/**
 * اعتبارسنجی الگوی آدرس رهگیری (فقط https:// امن یا رشته خالی مجاز است)
 */
export function validateTrackingTemplate(template) {
  const raw = String(template ?? '').trim();
  if (!raw) return { ok: true, template: '' };
  if (/[\u0000-\u001F\u007F"'<>`\s]/.test(raw)) {
    return { ok: false, error: 'الگوی آدرس رهگیری نباید شامل فاصله یا کاراکترهای غیرمجاز باشد.' };
  }
  if (!/^https:\/\//i.test(raw)) {
    return { ok: false, error: 'آدرس رهگیری باید حتماً با https:// شروع شود.' };
  }
  try {
    const sample = raw.replace(/\{code\}/gi, '1234567890');
    const parsed = new URL(sample);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'فقط پروتکل امن HTTPS مجاز است.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'نام کاربری یا رمز در آدرس مجاز نیست.' };
    }
    return { ok: true, template: raw };
  } catch {
    return { ok: false, error: 'فرمت آدرس رهگیری معتبر نیست.' };
  }
}

/**
 * استخراج کد رهگیری تمیز از لینک اسکن‌شده یا متن ورودی و تبدیل ارقام فارسی/عربی به انگلیسی
 */
export function extractTrackingCodeFromUrl(rawText) {
  let s = toLatinDigits(String(rawText ?? ''))
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const qCode =
        u.searchParams.get('id') ||
        u.searchParams.get('code') ||
        u.searchParams.get('tracking') ||
        u.searchParams.get('barcode') ||
        u.searchParams.get('waybill');
      if (qCode) s = qCode.trim();
    } catch {
      // ignore URL parse error and clean directly
    }
  }
  return s.replace(/^https?:\/\/tracking\.post\.ir\/\?id=/i, '').trim();
}

export function normalizeTrackingCode(rawCode, carrierId = '') {
  const extracted = extractTrackingCodeFromUrl(rawCode);
  if (!extracted) return '';
  const cleaned = extracted.replace(/[^\w-]/g, '').trim();
  if (carrierId === 'post') {
    const digitsOnly = cleaned.replace(/\D/g, '');
    return digitsOnly || cleaned;
  }
  return cleaned;
}

function resolveRawCarriersInput(customOrSettings) {
  if (Array.isArray(customOrSettings)) return customOrSettings;
  if (customOrSettings && typeof customOrSettings === 'object') {
    if (Array.isArray(customOrSettings.carriers)) return customOrSettings.carriers;
    if (Array.isArray(customOrSettings.settings?.carriers)) return customOrSettings.settings.carriers;
  }
  return [];
}

/**
 * فهرست یکپارچه شرکت‌های حمل (پیش‌فرض + سفارشی کاربر)
 */
export function getCarriersList(customOrSettings = null) {
  const customList = resolveRawCarriersInput(customOrSettings);
  const customMap = new Map();
  for (const c of customList) {
    if (!c || typeof c !== 'object') continue;
    const id = cleanText(c.id || '', 40).replace(/[^a-zA-Z0-9_-]/g, '');
    if (id) customMap.set(id, c);
  }

  const out = DEFAULT_CARRIERS.map((def) => {
    const ov = customMap.get(def.id);
    if (!ov) return { ...def };
    customMap.delete(def.id);
    const tplCheck = ov.trackUrlTemplate !== undefined ? validateTrackingTemplate(ov.trackUrlTemplate) : { ok: true, template: def.trackUrlTemplate };
    const trackUrlTemplate = tplCheck.ok ? tplCheck.template : def.trackUrlTemplate;
    return {
      ...def,
      label: cleanText(ov.label || def.label, 60) || def.label,
      shortLabel: cleanText(ov.shortLabel || ov.label || def.shortLabel, 30) || def.shortLabel,
      icon: cleanText(ov.icon || def.icon, 8) || def.icon,
      trackUrlTemplate,
      codeHint: cleanText(ov.codeHint ?? def.codeHint, 100),
      directGet: /\{code\}/i.test(trackUrlTemplate),
      enabled: ov.enabled !== false,
      builtIn: true,
    };
  });

  for (const [id, c] of customMap.entries()) {
    const label = cleanText(c.label || '', 60);
    if (!label) continue;
    const tplCheck = validateTrackingTemplate(c.trackUrlTemplate || '');
    const trackUrlTemplate = tplCheck.ok ? tplCheck.template : '';
    out.push({
      id,
      label,
      shortLabel: cleanText(c.shortLabel || label, 30) || label,
      icon: cleanText(c.icon || '🚚', 8) || '🚚',
      trackUrlTemplate,
      codePattern: cleanText(c.codePattern || '', 80),
      codeHint: cleanText(c.codeHint || 'کد رهگیری مرسوله', 100),
      directGet: /\{code\}/i.test(trackUrlTemplate),
      enabled: c.enabled !== false,
      builtIn: false,
    });
  }

  return out;
}

export function getEnabledCarriers(customOrSettings = null) {
  return getCarriersList(customOrSettings).filter((c) => c.enabled !== false);
}

/**
 * واکشی شرکت حمل بر اساس شناسه (سفارش‌های قدیمی بدون carrierId به 'post' نگاشت می‌شوند)
 */
export function getCarrierById(carrierId, customOrSettings = null) {
  const list = getCarriersList(customOrSettings);
  const key = String(carrierId || '').trim();
  if (key) {
    const found = list.find((c) => c.id === key);
    if (found) return found;
  }
  return list.find((c) => c.id === 'post') || DEFAULT_CARRIERS[0];
}

/**
 * ساخت لینک ایمن رهگیری بر اساس شرکت ارسال و کد مرسوله
 */
export function buildTrackingUrl(carrierId, code, customOrSettings = null) {
  const carrier = getCarrierById(carrierId, customOrSettings);
  const normalizedCode = normalizeTrackingCode(code, carrier.id);
  const tpl = String(carrier.trackUrlTemplate || '').trim();

  if (!tpl || !validateTrackingTemplate(tpl).ok) {
    return {
      url: '',
      href: '#',
      isDirectCodeLink: false,
      copyRequired: Boolean(normalizedCode),
      carrier,
      normalizedCode,
    };
  }

  const hasPlaceholder = /\{code\}/i.test(tpl);
  const rawUrl = hasPlaceholder
    ? tpl.replace(/\{code\}/gi, encodeURIComponent(normalizedCode))
    : tpl;

  const validated = safeUrl(rawUrl);
  if (!validated || validated === '#' || !/^https:\/\//i.test(validated)) {
    return {
      url: '',
      href: '#',
      isDirectCodeLink: false,
      copyRequired: Boolean(normalizedCode),
      carrier,
      normalizedCode,
    };
  }

  return {
    url: validated,
    href: validated,
    isDirectCodeLink: hasPlaceholder,
    copyRequired: !hasPlaceholder && Boolean(normalizedCode),
    carrier,
    normalizedCode,
  };
}

export function getTrackingHref(carrierId, code, customOrSettings = null) {
  return buildTrackingUrl(carrierId, code, customOrSettings).url;
}

/**
 * حدس هوشمند شرکت ارسال بر اساس الگوی کد رهگیری (فقط پیشنهاد، بدون اجبار)
 */
export function guessCarrierByCode(rawCode) {
  const clean = normalizeTrackingCode(rawCode);
  if (!clean) return '';
  if (/^\d{24}$/.test(clean)) return 'post';
  if (/^\d{14}$/.test(clean)) return 'chapar';
  if (/[A-Za-z]/.test(clean) && /^[A-Za-z0-9-]{6,32}$/.test(clean)) return 'tipax';
  return '';
}

/**
 * اعتبارسنجی غیرمسدودکننده کد رهگیری نسبت به الگوی شرکت انتخاب‌شده
 */
export function validateCarrierCode(carrierId, rawCode, customOrSettings = null) {
  const carrier = getCarrierById(carrierId, customOrSettings);
  const clean = normalizeTrackingCode(rawCode, carrier.id);
  if (!clean) return { ok: true, code: '', warning: '', carrier };
  if (carrier.codePattern) {
    try {
      const re = new RegExp(carrier.codePattern);
      if (!re.test(clean)) {
        return {
          ok: true,
          code: clean,
          warning: `فرمت معمول ${carrier.shortLabel || carrier.label} (${carrier.codeHint || carrier.codePattern}) با مقدار فعلی متفاوت است؛ در صورت اطمینان قابل ثبت است.`,
          carrier,
        };
      }
    } catch {
      // ignore malformed custom regex
    }
  }
  return { ok: true, code: clean, warning: '', carrier };
}

export function resolveOrderCarrierId(order) {
  return String(order?.parcel?.carrierId || order?.carrierId || 'post').trim() || 'post';
}

export function isBuiltInCarrierId(id) {
  return BUILTIN_MAP.has(String(id || '').trim());
}
