/**
 * موتور خالص تشخیص محصول، محاسبه‌ی قیمت خرید carry-forward و آمار فروش/سود محصولات
 * بدون وابستگی به DOM — کاملاً قابل تست واحد در Node.js
 */
import { toLatinDigits, toFaDigits, faNumber, toJalaliISO } from '../core/jalali.js';
import { Calc, Money, detectProductCategory } from '../core/accountingEngine.js';
import { normalizeSupplierName } from '../core/crmEngine.js';
import { deriveOrderLines } from '../core/orderLines.js';

export const DEFAULT_COLORS = Object.freeze([
  'مشکی', 'طوسی', 'عسلی', 'قهوه‌ای', 'قهوه ای', 'شکلاتی', 'کرم', 'سفید',
  'قرمز', 'سرمه‌ای', 'سرمه ای', 'سورمه‌ای', 'سورمه ای', 'بژ', 'زرشکی', 'خاکی', 'مسی', 'سماقی',
  'سبز', 'آبی', 'مدادی', 'نقره‌ای', 'نقره ای', 'طلایی', 'صورتی', 'بنفش',
  'یاسی', 'شتری', 'نسکافه‌ای', 'نسکافه ای', 'ذغالی', 'زغالی', 'زیتونی',
  'یشمی', 'کالباسی', 'گلبهی', 'خردلی', 'نارنجی', 'زرد', 'دودی', 'آلبالویی',
  'بادمجانی', 'کاراملی', 'ماشی', 'پلنگی', 'مارون', 'کله غازی', 'آبی کاربنی',
  'فیلی', 'نباتی', 'استخوانی', 'شیری', 'صدفی', 'آجری', 'چرم طبیعی',
]);

export const TYPE_WORDS = Object.freeze([
  'نیم بوت', 'نیم‌بوت', 'کیف پول', 'جاکارتی',
  'بوت', 'کتونی', 'کتانی', 'اسنیکر', 'صندل', 'کالج', 'لوفر', 'دربی',
  'آکسفورد', 'مجلسی', 'راحتی', 'طبی', 'کلاسیک', 'ورزشی', 'مکاسین',
  'پوتین', 'چکمه', 'کفش', 'کیف', 'کوله', 'دوشی', 'کمربند', 'اکسسوری',
]);

export const ATTR_WORDS = Object.freeze([
  'زیره سفید', 'کفی اضافه', 'کفی اضاف',
  'زیپی', 'زیپ', 'ویزون', 'لیزار', 'لزار', 'کرو', 'فلوتر', 'ساعتی',
  'بندی', 'کشی', 'چوب', 'سنگی', 'پیازی', 'زیره', 'کفی', 'اضافه', 'اضاف',
  'استاندارد', 'ساده',
]);

export const SELLER_MARK_NAMES = Object.freeze({
  f: 'فرشته',
  b: 'بهار',
  k: 'بنفشه',
});

export const REVIEW_TOKENS = Object.freeze([
  'همین', 'تیم', 'هر دو', 'هردو', 'تمام', 'کفی', 'اضافه', 'اضاف', 'زیره', 'ساده', 'کالج',
]);

export const KNOWN_MODELS = Object.freeze([
  'هزاربند', 'هزار بند',
  'اکو', 'بوفالو', 'نسیم', 'نهال', 'پانیذ', 'الیسا', 'رونیا', 'الیزابت',
  'شهرزاد', 'هانا', 'دلتا', 'گیلانه', 'روژان', 'سارا', 'اکیپ', 'رستا',
  'ویولت', 'ستی', 'سایه', 'لادن', 'واران', 'دلسا', 'رز', 'صبا',
  'پاراد', 'ونوس', 'دیانا', 'مهرسا', 'آوا', 'نگین', 'تیام', 'باران',
  'بهار', 'ترمه', 'پرنیا', 'مهسا', 'آدرینا', 'آروشا', 'درسا', 'سوگند',
  'نادیا', 'کیمیا', 'یلدا', 'ملیکا', 'آیلین', 'آنا', 'النا', 'هلیا',
  'فلورا', 'لورا', 'کارن', 'تارا', 'رویا', 'مینا', 'نسترن', 'آیدا',
  'آرتا', 'آریا', 'ماکان', 'آرش', 'رادین', 'دانیال', 'پدرام', 'فرهاد',
]);

const TYPE_WORD_SET = new Set(TYPE_WORDS);
const ATTR_WORD_SET = new Set(ATTR_WORDS);
const REVIEW_TOKEN_SET = new Set(REVIEW_TOKENS);

const STOP_WORDS = new Set([
  'سایز', 'کد', 'محصول', 'رنگ', 'چرم', 'چرمی', 'طبیعی', 'مدل', 'جفت', 'عدد',
  'زنانه', 'مردانه', 'بچگانه', 'دخترانه', 'پسرانه', 'کفش', 'نو', 'جدید', 'اصل',
  'تک', 'یک', 'و', 'با', 'بدون', 'ارسال', 'پست', 'سفارش', 'رایگان', 'هدیه',
  'سایزهای', 'رنگهای', 'موجود', 'فوری', 'ویژه', 'فروش', 'خالص',
]);

const BAG_WORDS = ['کیف پول', 'جاکارتی', 'کیف', 'کوله', 'دوشی'];
const GENERIC_NON_MODEL = new Set(['کفش', 'محصول چرمی', 'محصول', 'چرم', 'چرمی', 'کفش چرمی', 'کفش زنانه', 'کفش مردانه']);

const SUSPICIOUS_MIN_TOMAN = 50_000;
const UNIT_PRICE_MIN_TOMAN = 500_000;
const HIGH_VALUE_TOMAN = 5_000_000;
const MIN_MARGIN_WARN_BP = 1500; // 15%

const statsCache = new Map();
const MAX_CACHE_ENTRIES = 12;

export function fmtShortMoney(n, masked = false, approx = false) {
  if (masked) return Money.format(n, { masked: true });
  const num = Number(n) || 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  const prefix = approx ? '≈ ' : '';
  const trimDec = (v) =>
    toFaDigits(
      v
        .replace(/\.0+$/, '')
        .replace(/(\.\d*[1-9])0+$/, '$1')
        .replace('.', '٫')
    );
  if (abs >= 1_000_000_000) {
    return `${prefix}${sign}${trimDec((abs / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2))} میلیارد`;
  }
  if (abs >= 1_000_000) {
    return `${prefix}${sign}${trimDec((abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2))} میلیون`;
  }
  if (abs >= 10_000) {
    return `${prefix}${sign}${faNumber(Math.round(abs / 1_000))} هزار`;
  }
  return `${prefix}${sign}${faNumber(Math.round(abs))} تومان`;
}

/** نرمال‌سازی متن فارسی/لاتین محصول: ی/ک، ارقام، حذف ZWNJ و فاصله اضافه */
export function normalizeProductText(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw);
  s = s
    .replace(/ي/g, 'ی')
    .replace(/ى/g, 'ی')
    .replace(/ئ/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/[\u200C\u200B\u200D\uFEFF]/g, ' ');
  s = toLatinDigits(s).toLowerCase();
  s = s.replace(/[،,؛;|()[\]{}]+/g, ' ');
  s = s.replace(/[-_]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/** نرمال‌سازی تاریخ شمسی به YYYY/MM/DD لاتین برای مقایسه‌ی امن رشته‌ای */
export function normalizeJalaliDate(raw) {
  if (!raw) return '';
  const s = toLatinDigits(String(raw)).trim().replace(/-/g, '/');
  const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  const y = m[1];
  const mo = String(Number(m[2])).padStart(2, '0');
  const d = String(Number(m[3])).padStart(2, '0');
  return `${y}/${mo}/${d}`;
}

export function extractSize(normText) {
  if (!normText) return { size: '', rest: '' };
  if (/تک\s*سایز/.test(normText)) {
    return { size: 'تک‌سایز', rest: normText.replace(/تک\s*سایز/g, ' ').replace(/\s+/g, ' ').trim() };
  }
  // اولویت با الگوی صریح «سایز 38»
  let m = normText.match(/(?:سایز|size|sz)\s*[:.]?\s*(3[4-9]|4[0-6])(?!\d)/i);
  if (m) {
    const rest = normText.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    return { size: m[1], rest };
  }
  // عدد 34 تا 46 مستقل (و نه چسبیده به کد کارخانه‌ای مثل 151f)
  m = normText.match(/(?:^|\s)(3[4-9]|4[0-6])(?=\s|$)/);
  if (m) {
    const start = normText.indexOf(m[0]);
    const rest = (normText.slice(0, start) + ' ' + normText.slice(start + m[0].length)).replace(/\s+/g, ' ').trim();
    return { size: m[1], rest };
  }
  return { size: '', rest: normText };
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canonicalizeColorName(canonical) {
  return canonical === 'قهوه ای' ? 'قهوه‌ای'
    : canonical === 'سرمه ای' || canonical === 'سورمه ای' || canonical === 'سورمه‌ای' ? 'سرمه‌ای'
    : canonical === 'نسکافه ای' ? 'نسکافه‌ای'
    : canonical === 'نقره ای' ? 'نقره‌ای'
    : canonical === 'زغالی' ? 'ذغالی'
    : canonical;
}

function buildColorEntries(extraColors = []) {
  const seen = new Set();
  const list = [];
  for (const raw of [...DEFAULT_COLORS, ...(Array.isArray(extraColors) ? extraColors : [])]) {
    const n = normalizeProductText(raw);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    list.push(n);
  }
  // رنگ‌های طولانی‌تر اول بررسی شوند («آبی کاربنی» قبل از «آبی»)
  return list
    .sort((a, b) => b.length - a.length)
    .map((c) => ({
      canonical: canonicalizeColorName(c.replace(/\s+/g, ' ').trim()),
      rx: new RegExp(`(?:^|\\s)(${escapeRegex(c)})(?=\\s|$)`),
    }));
}

const DEFAULT_COLOR_ENTRIES = buildColorEntries([]);
const extraColorEntriesCache = new Map();

function getColorEntries(extraColors = []) {
  if (!Array.isArray(extraColors) || extraColors.length === 0) return DEFAULT_COLOR_ENTRIES;
  const cacheKey = extraColors.join('\u0001');
  let entries = extraColorEntriesCache.get(cacheKey);
  if (!entries) {
    entries = buildColorEntries(extraColors);
    if (extraColorEntriesCache.size > 24) extraColorEntriesCache.clear();
    extraColorEntriesCache.set(cacheKey, entries);
  }
  return entries;
}

export function extractColor(normText, extraColors = []) {
  if (!normText) return { color: '', rest: '' };
  const entries = getColorEntries(extraColors);
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (e.rx.test(normText)) {
      const rest = normText.replace(e.rx, ' ').replace(/\s+/g, ' ').trim();
      return { color: e.canonical, rest };
    }
  }
  return { color: '', rest: normText };
}

const ATTR_ENTRIES = [...ATTR_WORDS]
  .sort((a, b) => b.length - a.length)
  .map((attr) => {
    const escAttr = escapeRegex(attr);
    return {
      attr,
      testRx: new RegExp(`(?:^|\\s)(${escAttr})(?=\\s|$)`),
      replaceRx: new RegExp(`(?:^|\\s)(${escAttr})(?=\\s|$)`, 'g'),
    };
  });

function extractAttrs(normText) {
  let rest = normText;
  const attrs = [];
  for (let i = 0; i < ATTR_ENTRIES.length; i += 1) {
    const e = ATTR_ENTRIES[i];
    if (e.testRx.test(rest)) {
      attrs.push(e.attr);
      rest = rest.replace(e.replaceRx, ' ').replace(/\s+/g, ' ').trim();
    }
  }
  return { attrs, rest };
}

const TYPE_ENTRIES = [...TYPE_WORDS]
  .sort((a, b) => b.length - a.length)
  .map((tw) => {
    const mapped =
      (tw === 'نیم‌بوت' || tw === 'نیم بوت' || tw === 'پوتین' || tw === 'چکمه') ? 'بوت'
        : (tw === 'کتانی' || tw === 'اسنیکر' || tw === 'ورزشی') ? 'کتونی'
        : (tw === 'کوله' || tw === 'دوشی') ? 'کیف'
        : tw === 'جاکارتی' ? 'کیف پول'
        : tw;
    return { mapped, rx: new RegExp(`(?:^|\\s)${escapeRegex(tw)}(?=\\s|$)`) };
  });

const BAG_WORD_RX_LIST = BAG_WORDS.map((bw) => new RegExp(`(?:^|\\s)${escapeRegex(bw)}(?=\\s|$)`));

function detectTypeWord(normText) {
  for (let i = 0; i < TYPE_ENTRIES.length; i += 1) {
    if (TYPE_ENTRIES[i].rx.test(normText)) return TYPE_ENTRIES[i].mapped;
  }
  return '';
}

function normalizeCompoundKey(s) {
  return normalizeProductText(s).replace(/\s+/g, '');
}

function buildSortedModelEntries(extraModels = []) {
  const seen = new Set();
  const list = [];
  for (const raw of [...KNOWN_MODELS, ...(Array.isArray(extraModels) ? extraModels : [])]) {
    const m = normalizeProductText(raw);
    if (!m || TYPE_WORD_SET.has(m) || ATTR_WORD_SET.has(m) || seen.has(m)) continue;
    seen.add(m);
    list.push(m);
  }
  return list
    .sort((a, b) => b.length - a.length)
    .map((m) => ({
      m,
      canonical: m === 'هزار بند' ? 'هزاربند' : m,
      rx: new RegExp(`(?:^|\\s)${escapeRegex(m)}(?=\\s|$)`),
      compact: normalizeCompoundKey(m),
    }));
}

const DEFAULT_MODEL_ENTRIES = buildSortedModelEntries([]);
const extraModelEntriesCache = new Map();

function getModelEntries(extraModels = []) {
  if (!Array.isArray(extraModels) || extraModels.length === 0) return DEFAULT_MODEL_ENTRIES;
  const cacheKey = extraModels.join('\u0001');
  let entries = extraModelEntriesCache.get(cacheKey);
  if (!entries) {
    entries = buildSortedModelEntries(extraModels);
    if (extraModelEntriesCache.size > 24) extraModelEntriesCache.clear();
    extraModelEntriesCache.set(cacheKey, entries);
  }
  return entries;
}

export function extractCode(normText) {
  if (!normText) return { code: '', sellerMark: '', rest: '' };
  // ۱) الگوی صریح «کد 35» یا «کد 800 f» — عدد بعد از «کد» هرگز سایز حساب نمی‌شود
  let m = normText.match(/(?:^|\s)کد\s*[:.]?\s*(\d{2,5})\s*([fbk])?(?=\s|$)/i);
  if (m) {
    const code = m[1];
    const sellerMark = (m[2] || '').toLowerCase();
    const rest = normText.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    return { code, sellerMark, rest };
  }
  // ۲) نوع چسبیده به کد مثل «بوت1010» یا «کفش1020»
  m = normText.match(/(?:^|\s)(بوت|کفش|کتونی|کتانی|صندل|کالج|کیف)(\d{3,5})\s*([fbk])?(?=\s|$)/i);
  if (m) {
    const code = m[2];
    const sellerMark = (m[3] || '').toLowerCase();
    const rest = normText.replace(m[0], ` ${m[1]} `).replace(/\s+/g, ' ').trim();
    return { code, sellerMark, rest };
  }
  // ۳) الگوی کارخانه‌ای مثل 151 f / 151f / 151 b / 151 k
  m = normText.match(/(?:^|\s)(\d{2,5})\s*([fbk])(?=\s|$)/i);
  if (m) {
    const code = m[1];
    const sellerMark = m[2].toLowerCase();
    const rest = normText.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    return { code, sellerMark, rest };
  }
  return { code: '', sellerMark: '', rest: normText };
}

/** تقسیم سفارش‌های چندمحصولی (/، +، ،، ;، خط جدید، و « و » قبل از واژه‌ی نوع) */
export function splitMultiProductText(rawText) {
  const s = String(rawText ?? '').trim();
  if (!s) return [];
  const parts = s
    .split(/\s*(?:\/|\+|؛|;|،|\r?\n)+\s*|\s+و\s+(?=(?:کفش|بوت|نیم[\s‌]?بوت|کتونی|کتانی|صندل|کالج|لوفر|کیف|کمربند|اکسسوری|کد|\d{2,4}\s*[fbk]\b))|\s+و\s+/i)
    .map((x) => x.trim())
    .filter(Boolean);
  return parts.length > 1 ? parts : [s];
}

function cleanRemainingTokens(normText) {
  return normText
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !STOP_WORDS.has(t) && !/^\d+$/.test(t));
}

function setFirstIndex(map, key, idx) {
  if (key && !map.has(key)) map.set(key, idx);
}

/**
 * ساخت ایندکس O(1) از کاتالوگ برای جستجوی دقیقاً هم‌ارز با پیمایش خطی
 * (با حفظ اولویت اولین آیتم فعال مطابق) + مرتب‌سازی یک‌باره تاریخچه قیمت خرید/فروش
 */
export function buildCatalogIndex(catalog = []) {
  const items = Array.isArray(catalog) ? catalog : [];
  const byName = new Map();
  const byKeyPart = new Map();
  const byAliasNorm = new Map();
  const byExactKey = new Map();
  const byAliasExact = new Map();
  const sortedCostHistoryByItem = new WeakMap();
  const sortedPriceHistoryByItem = new WeakMap();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || item.active === false) continue;
    const itemName = normalizeProductText(item.name);
    const itemKeyPart = normalizeProductText(String(item.key || '').replace(/^(model|code|generic|bag):/, ''));
    setFirstIndex(byName, itemName, i);
    setFirstIndex(byKeyPart, itemKeyPart, i);
    setFirstIndex(byExactKey, item.key || '', i);
    if (Array.isArray(item.aliases)) {
      for (let j = 0; j < item.aliases.length; j += 1) {
        const rawAlias = item.aliases[j];
        setFirstIndex(byAliasNorm, normalizeProductText(rawAlias), i);
        setFirstIndex(byAliasExact, rawAlias, i);
      }
    }
    if (Array.isArray(item.costHistory) && item.costHistory.length) {
      const sortedCost = item.costHistory
        .filter((r) => r && Number.isFinite(Number(r.cost)) && Number(r.cost) >= 0)
        .map((r) => ({
          ...r,
          fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
          cost: Money.roundMoney(r.cost),
        }))
        .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));
      sortedCostHistoryByItem.set(item, sortedCost);
    }
    if (Array.isArray(item.priceHistory) && item.priceHistory.length) {
      const sortedPrice = item.priceHistory
        .filter((r) => r && Number.isFinite(Number(r.price)) && Number(r.price) >= 0)
        .map((r) => ({
          ...r,
          fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
          price: Money.roundMoney(r.price),
        }))
        .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));
      sortedPriceHistoryByItem.set(item, sortedPrice);
    }
  }

  return {
    items,
    byName,
    byKeyPart,
    byAliasNorm,
    byExactKey,
    byAliasExact,
    sortedCostHistoryByItem,
    sortedPriceHistoryByItem,
  };
}

function findCatalogByAliasOrKey(normRaw, normCandidate, catalog = [], catalogIndex = null) {
  if (catalogIndex && catalogIndex.items.length) {
    let bestIdx = Infinity;
    const check = (map, k) => {
      if (!k) return;
      const idx = map.get(k);
      if (idx !== undefined && idx < bestIdx) bestIdx = idx;
    };
    if (normCandidate) {
      check(catalogIndex.byName, normCandidate);
      check(catalogIndex.byKeyPart, normCandidate);
      check(catalogIndex.byAliasNorm, normCandidate);
    }
    if (normRaw) {
      check(catalogIndex.byName, normRaw);
      check(catalogIndex.byAliasNorm, normRaw);
    }
    return bestIdx === Infinity ? null : catalogIndex.items[bestIdx];
  }
  if (!Array.isArray(catalog) || !catalog.length) return null;
  for (const item of catalog) {
    if (!item || item.active === false) continue;
    const itemName = normalizeProductText(item.name);
    const itemKeyPart = normalizeProductText(String(item.key || '').replace(/^(model|code|generic|bag):/, ''));
    const aliases = Array.isArray(item.aliases) ? item.aliases.map((a) => normalizeProductText(a)) : [];
    if (normCandidate && (normCandidate === itemName || normCandidate === itemKeyPart || aliases.includes(normCandidate))) {
      return item;
    }
    if (normRaw && (normRaw === itemName || aliases.includes(normRaw))) {
      return item;
    }
  }
  return null;
}

/**
 * تشخیص ساختاریافته‌ی یک محصول از متن آزاد سفارش
 * @returns {{ kind: 'model'|'code'|'generic'|'bag'|'unknown', modelName: string, code: string, color: string, size: string, category: string, key: string, displayName: string, raw: string }}
 */
export function parseProduct(rawText, { colorsList = [], knownModels = [], catalog = [], catalogIndex = null } = {}) {
  const raw = String(rawText ?? '').trim();
  if (!raw) {
    return {
      kind: 'unknown',
      modelName: '',
      code: '',
      color: '',
      size: '',
      category: 'سایر محصولات',
      key: 'generic:نامشخص',
      displayName: 'محصول نامشخص',
      raw: '',
    };
  }

  let norm = normalizeProductText(raw);
  const { code, sellerMark, rest: afterCode } = extractCode(norm);
  const { size, rest: afterSize } = extractSize(afterCode);

  const isBag = BAG_WORD_RX_LIST.some((rx) => rx.test(afterSize));
  const { color, rest: afterColor } = extractColor(afterSize, colorsList);
  const { attrs, rest: afterAttrs } = extractAttrs(afterColor);
  const detectedType = detectTypeWord(afterSize);

  const modelEntries = getModelEntries(knownModels);

  // ۱) بررسی تطابق مستقیم با کاتالوگ (برای aliasهای ادغام‌شده)
  const remainingTokens = cleanRemainingTokens(afterAttrs);
  const remainingPhrase = remainingTokens.join(' ').trim();
  const catDirect = findCatalogByAliasOrKey(norm, code ? `code:${code}` : remainingPhrase, catalog, catalogIndex);
  if (catDirect) {
    const catKey = catDirect.key || `model:${normalizeProductText(catDirect.name)}`;
    const kind = catKey.startsWith('code:') ? 'code' : catKey.startsWith('bag:') ? 'bag' : catKey.startsWith('generic:') ? 'generic' : 'model';
    return {
      kind,
      modelName: kind === 'model' ? catDirect.name : '',
      code: catDirect.code || code || '',
      sellerMark,
      color,
      size,
      attrs,
      category: catDirect.category || detectProductCategory(catDirect.name || raw),
      key: catKey,
      displayName: catDirect.name,
      raw,
    };
  }

  // ۲) کد کارخانه‌ای → محصول مستقل (کلید بدون نشانه‌ی فروشنده f/b/k)
  if (code) {
    const catCode = findCatalogByAliasOrKey(norm, code, catalog, catalogIndex);
    const label = catCode?.name || `کد ${code}`;
    return {
      kind: 'code',
      modelName: '',
      code,
      sellerMark,
      sellerMarkName: sellerMark ? SELLER_MARK_NAMES[sellerMark] || '' : '',
      color,
      size,
      attrs,
      category: catCode?.category || (isBag ? 'کیف' : detectedType || detectProductCategory(raw) || 'کفش'),
      key: catCode?.key || `code:${code}`,
      displayName: label,
      raw,
    };
  }

  // ۳) کیف: اگر بعد از «کیف» نام مدل فارسی غیررنگ و غیرویژگی باشد → model:کیف <نام>
  if (isBag) {
    const isWallet = /کیف\s*پول|جاکارتی/.test(afterSize);
    const base = isWallet ? 'کیف پول' : 'کیف';
    const bagModelTokens = remainingTokens.filter(
      (t) => t.length >= 2 && !TYPE_WORD_SET.has(t) && !ATTR_WORD_SET.has(t) && !REVIEW_TOKEN_SET.has(t) && !GENERIC_NON_MODEL.has(t)
    );
    if (bagModelTokens.length > 0) {
      const mName = `${base} ${bagModelTokens.join(' ')}`.trim();
      const catBag = findCatalogByAliasOrKey(norm, mName, catalog, catalogIndex);
      return {
        kind: 'model',
        modelName: catBag?.name || mName,
        code: '',
        sellerMark,
        color,
        size,
        attrs,
        category: catBag?.category || base,
        key: catBag?.key || `model:${normalizeProductText(mName)}`,
        displayName: catBag?.name || mName,
        raw,
      };
    }
    const parts = [base, color].filter(Boolean);
    return {
      kind: 'bag',
      modelName: '',
      code: '',
      sellerMark,
      color,
      size,
      attrs,
      category: base,
      key: `bag:${base}`,
      displayName: parts.join(' '),
      raw,
    };
  }

  // ۴) تطابق با نام مدل شناخته‌شده (با یکسان‌سازی فاصله/نیم‌فاصله مثل «هزار بند» = «هزاربند»)
  const searchPool = remainingPhrase || afterAttrs;
  const searchCompact = normalizeCompoundKey(searchPool);
  let matchedModel = '';
  for (let i = 0; i < modelEntries.length; i += 1) {
    const e = modelEntries[i];
    if (e.rx.test(searchPool) || (e.compact.length >= 5 && searchCompact.includes(e.compact))) {
      matchedModel = e.canonical;
      break;
    }
  }

  if (matchedModel) {
    const catModel = findCatalogByAliasOrKey(norm, matchedModel, catalog, catalogIndex);
    return {
      kind: 'model',
      modelName: catModel?.name || matchedModel,
      code: '',
      sellerMark,
      color,
      size,
      attrs,
      category: catModel?.category || detectedType || detectProductCategory(matchedModel) || 'کفش',
      key: catModel?.key || `model:${normalizeProductText(matchedModel)}`,
      displayName: catModel?.name || matchedModel,
      raw,
    };
  }

  // ۵) بررسی توکن‌های مشکوک (قاعده‌ی ۵: «همین، تیم، هر دو، تمام، کفی، اضافه، زیره، ساده، کالج»)
  const rawAfterAll = cleanRemainingTokens(afterColor).filter((t) => !TYPE_WORD_SET.has(t) && !GENERIC_NON_MODEL.has(t));
  const hasHarDo = /(?:^|\s)هر\s*دو(?=\s|$)/.test(rawAfterAll.join(' '));
  const explicitBadSet = new Set(['همین', 'تیم', 'هردو']);
  const explicitBadReview = rawAfterAll.filter((t, idx, arr) =>
    explicitBadSet.has(t) ||
    (hasHarDo && ((t === 'هر' && arr[idx + 1] === 'دو') || (t === 'دو' && arr[idx - 1] === 'هر')))
  );
  const reviewHits = rawAfterAll.filter((t) => REVIEW_TOKEN_SET.has(t) || explicitBadReview.includes(t));
  const nonTypeTokens = remainingTokens.filter(
    (t, idx, arr) =>
      t.length >= 2 &&
      !TYPE_WORD_SET.has(t) &&
      !ATTR_WORD_SET.has(t) &&
      !GENERIC_NON_MODEL.has(t) &&
      !REVIEW_TOKEN_SET.has(t) &&
      !explicitBadSet.has(t) &&
      !(hasHarDo && ((t === 'هر' && arr[idx + 1] === 'دو') || (t === 'دو' && arr[idx - 1] === 'هر')))
  );
  // «ساده» و ویژگی‌های تنها بدون نوع/سایز/مدل → نیاز به بررسی، اما همراه رنگ مثل «عسلی ساده» → generic
  if (nonTypeTokens.length === 0 && explicitBadReview.length > 0) {
    const label = explicitBadReview.join(' ');
    return {
      kind: 'review',
      reviewReason: `عبارت نامشخص («${label}») مدل معتبر نیست`,
      modelName: '',
      code: '',
      sellerMark,
      color,
      size,
      attrs,
      category: detectedType || 'کفش',
      key: `review:${normalizeProductText(label)}`,
      displayName: label,
      raw,
    };
  }
  if (nonTypeTokens.length === 0 && !color && !size && reviewHits.length > 0) {
    const label = reviewHits.join(' ');
    return {
      kind: 'review',
      reviewReason: `ویژگی یا عبارت بدون نام محصول («${label}»)`,
      modelName: '',
      code: '',
      sellerMark,
      color,
      size,
      attrs,
      category: detectedType || 'کفش',
      key: `review:${normalizeProductText(label)}`,
      displayName: label,
      raw,
    };
  }

  // ۶) اگر واژه‌ی باقی‌مانده‌ی معنادار غیراز نوع/ویژگی/بررسی هست → مدل پیشنهادی
  if (nonTypeTokens.length > 0) {
    const cand = nonTypeTokens.join(' ');
    const catCand = findCatalogByAliasOrKey(norm, cand, catalog, catalogIndex);
    if (catCand) {
      return {
        kind: 'model',
        modelName: catCand.name,
        code: '',
        sellerMark,
        color,
        size,
        attrs,
        category: catCand.category || detectedType || detectProductCategory(catCand.name),
        key: catCand.key || `model:${normalizeProductText(catCand.name)}`,
        displayName: catCand.name,
        raw,
      };
    }
    return {
      kind: 'model',
      modelName: cand,
      code: '',
      sellerMark,
      color,
      size,
      attrs,
      category: detectedType || (detectProductCategory(cand) === 'سایر محصولات' ? 'کفش' : detectProductCategory(cand)),
      key: `model:${cand}`,
      displayName: cand,
      raw,
    };
  }

  // ۷) عمومی / بدون مدل (کلید generic:<نوع>)
  const genericType = detectedType || 'کفش';
  const sizeFa = size ? toFaDigits(size) : '';
  const gParts = [genericType];
  if (color) gParts.push(color);
  if (sizeFa) gParts.push(sizeFa === 'تک‌سایز' ? 'تک‌سایز' : `سایز ${sizeFa}`);
  const displayName = gParts.length > 1 ? gParts.join(' ') : `${genericType} (بدون مدل)`;
  return {
    kind: 'generic',
    modelName: '',
    code: '',
    sellerMark,
    color,
    size,
    attrs,
    category: genericType,
    key: `generic:${genericType}`,
    displayName,
    raw,
  };
}

const SUGGESTION_STOPWORDS = new Set([
  'هر دو', 'هردو', 'هر', 'دو', 'همین', 'این', 'آن', 'اون', 'یکی', 'دوتا', 'دو تا',
  'سه تا', 'سه', 'همه', 'تمام', 'چیز', 'مورد', 'فقط', 'همون', 'کفی', 'اضافه', 'اضاف', 'زیره', 'ساده', 'اچ',
]);

/** کشف خودکار نام‌های جدید پیشنهادی مدل از سفارش‌ها (تکرار >= minCount) */
export function suggestModelNames(orders, { minCount = 5, colorsList = [], knownModels = [], ignoredNames = [] } = {}) {
  const knownSet = new Set([...KNOWN_MODELS, ...(knownModels || [])].map((m) => normalizeProductText(m)));
  const ignoredSet = new Set((ignoredNames || []).map((m) => normalizeProductText(m)).filter(Boolean));
  const counts = new Map();
  for (const o of orders || []) {
    if (!o || o.archived || !o.product) continue;
    const p = parseProduct(o.product, { colorsList, knownModels });
    if (p.kind !== 'model' || !p.modelName) continue;
    const nm = normalizeProductText(p.modelName);
    if (!nm || nm.length < 3 || knownSet.has(nm) || ignoredSet.has(nm) || SUGGESTION_STOPWORDS.has(nm)) continue;
    counts.set(nm, (counts.get(nm) || 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, cnt]) => cnt >= minCount)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ key: `model:${name}`, name, count }));
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j += 1) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i += 1) {
      const tmp = dp[i];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[a.length];
}

/** پیشنهاد ادغام نام‌های مشابه/غلط املایی (هرگز خودکار ادغام نمی‌کند) */
export function suggestFuzzyMerges(items = []) {
  const candidates = (items || [])
    .filter((x) => x && x.active !== false && String(x.key || '').startsWith('model:'))
    .map((x) => ({
      key: x.key,
      name: x.name || x.displayName || String(x.key).replace(/^model:/, ''),
      norm: normalizeProductText(x.name || x.displayName || String(x.key).replace(/^model:/, '')),
      qty: Number(x.qty || 0),
    }))
    .filter((x) => x.norm.length >= 3);

  const pairs = [];
  const seen = new Set();
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i];
      const b = candidates[j];
      if (a.key === b.key || a.norm === b.norm) continue;
      if (Math.abs(a.norm.length - b.norm.length) > 2) continue;
      const dist = levenshtein(a.norm, b.norm);
      const maxDist = Math.min(a.norm.length, b.norm.length) >= 5 ? 2 : 1;
      const containsTypo = (a.norm.length >= 4 && b.norm.length >= 4) && (a.norm === `و${b.norm}` || b.norm === `و${a.norm}`);
      if ((dist > 0 && dist <= maxDist) || containsTypo) {
        const pairKey = [a.key, b.key].sort().join('||');
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        // آیتم پرتعدادتر به‌عنوان مقصد پیشنهادی
        const [target, source] = a.qty >= b.qty ? [a, b] : [b, a];
        pairs.push({
          targetKey: target.key,
          targetName: target.name,
          targetQty: target.qty,
          sourceKey: source.key,
          sourceName: source.name,
          sourceQty: source.qty,
          distance: dist,
        });
      }
    }
  }
  return pairs.sort((a, b) => a.distance - b.distance || (b.targetQty + b.sourceQty) - (a.targetQty + a.sourceQty));
}

export function resolveCatalogItem(parsedOrKey, catalog = [], catalogIndex = null) {
  if (catalogIndex && catalogIndex.items.length) {
    const key = typeof parsedOrKey === 'string' ? parsedOrKey : parsedOrKey?.key || '';
    const nameNorm = typeof parsedOrKey === 'string'
      ? normalizeProductText(parsedOrKey.replace(/^(model|code|generic|bag):/, ''))
      : normalizeProductText(parsedOrKey?.displayName || parsedOrKey?.modelName || parsedOrKey?.code || '');
    if (!key && !nameNorm) return null;

    let bestIdx = Infinity;
    const check = (map, k) => {
      if (!k) return;
      const idx = map.get(k);
      if (idx !== undefined && idx < bestIdx) bestIdx = idx;
    };
    if (key) {
      check(catalogIndex.byExactKey, key);
      check(catalogIndex.byAliasExact, key);
    }
    if (nameNorm) {
      check(catalogIndex.byName, nameNorm);
      check(catalogIndex.byAliasNorm, nameNorm);
    }
    return bestIdx === Infinity ? null : catalogIndex.items[bestIdx];
  }
  if (!Array.isArray(catalog) || !catalog.length) return null;
  const key = typeof parsedOrKey === 'string' ? parsedOrKey : parsedOrKey?.key || '';
  const nameNorm = typeof parsedOrKey === 'string'
    ? normalizeProductText(parsedOrKey.replace(/^(model|code|generic|bag):/, ''))
    : normalizeProductText(parsedOrKey?.displayName || parsedOrKey?.modelName || parsedOrKey?.code || '');
  if (!key && !nameNorm) return null;

  for (const item of catalog) {
    if (!item || item.active === false) continue;
    if (key && item.key === key) return item;
    if (nameNorm && normalizeProductText(item.name) === nameNorm) return item;
    if (Array.isArray(item.aliases)) {
      if (item.aliases.some((a) => normalizeProductText(a) === nameNorm || (key && a === key))) {
        return item;
      }
    }
  }
  return null;
}

/**
 * قیمت خرید carry-forward در تاریخ سفارش:
 * آخرین ردیف costHistory که `from <= orderDate` باشد.
 */
export function resolveCatalogCostAtDate(catalogItem, jalaliDate, catalogIndex = null) {
  if (!catalogItem || !Array.isArray(catalogItem.costHistory) || !catalogItem.costHistory.length) {
    return null;
  }
  const target = normalizeJalaliDate(jalaliDate) || '9999/99/99';
  const sorted = catalogIndex?.sortedCostHistoryByItem?.get(catalogItem)
    || catalogItem.costHistory
      .filter((r) => r && Number.isFinite(Number(r.cost)) && Number(r.cost) >= 0)
      .map((r) => ({
        ...r,
        fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
        cost: Money.roundMoney(r.cost),
      }))
      .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));

  let match = null;
  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i];
    if (row.fromNorm <= target) match = row;
    else break;
  }
  if (!match) return null;
  return { cost: match.cost, from: match.fromNorm, by: match.by || '', note: match.note || '' };
}

/** قیمت فروش carry-forward در تاریخ سفارش */
export function resolveCatalogPriceAtDate(catalogItem, jalaliDate, catalogIndex = null) {
  if (!catalogItem || !Array.isArray(catalogItem.priceHistory) || !catalogItem.priceHistory.length) {
    return null;
  }
  const target = normalizeJalaliDate(jalaliDate) || '9999/99/99';
  const sorted = catalogIndex?.sortedPriceHistoryByItem?.get(catalogItem)
    || catalogItem.priceHistory
      .filter((r) => r && Number.isFinite(Number(r.price)) && Number(r.price) >= 0)
      .map((r) => ({
        ...r,
        fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
        price: Money.roundMoney(r.price),
      }))
      .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));

  let match = null;
  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i];
    if (row.fromNorm <= target) match = row;
    else break;
  }
  if (!match) return null;
  return { price: match.price, from: match.fromNorm, by: match.by || '', note: match.note || '' };
}

/** آیا سفارش در بازه‌ی «فروش خالص» حسابداری قرار دارد؟ (دقیقاً هم‌قاعده با Calc.calculateOrderFinancial) */
export function isOrderEligibleForNetSales(order, om = null) {
  if (!order || order.archived === true) return false;
  if (om?.cancelled || order.status === 'cancelled' || order.status === 'canceled') return false;
  if (om?.depositOnly) return false;
  return true;
}

/** محاسبه‌ی دقیق یک سفارش: محصول تشخیص‌داده‌شده، قیمت فروش/خرید مؤثر، منبع و سود سفارش */
export function resolveOrderCatalogAndProfit(order, {
  catalog = [],
  accData = null,
  omMap = null,
  settings = null,
  autoApproxBp = 5500,
  colorsList = [],
  knownModels = [],
  parsed = null,
} = {}) {
  const om = omMap?.[order.id] || {};
  const fin = accData?.orderFin?.[order.id] || null;
  const effSettings = settings || accData?.settings || {};
  const calc = Calc.calculateOrderFinancial(order, effSettings, fin, om, autoApproxBp, accData);
  const p = parsed || parseProduct(order.product, { colorsList, knownModels, catalog });
  const catItem = resolveCatalogItem(p, catalog);

  const hasPriceOverride = order.priceOverride !== undefined && order.priceOverride !== null && order.priceOverride !== '' && Number.isFinite(Number(order.priceOverride));
  const rawSale = hasPriceOverride ? Money.roundMoney(order.priceOverride) : calc.netSales;
  const saleSource = hasPriceOverride ? 'manual' : 'order';

  const hasOrderCostOverride = order.costOverride !== undefined && order.costOverride !== null && order.costOverride !== '' && Number.isFinite(Number(order.costOverride));
  const hasFinBuy = Boolean(fin && (Number(fin.buy) > 0 || fin.isGiftZero));
  const hasLegacyBuy = Number(order.accounting?.buyCost) > 0;
  const catCost = resolveCatalogCostAtDate(catItem, order.date);

  let effectiveCost = null;
  let costSource = 'missing';
  let costFromDate = '';

  if (hasOrderCostOverride) {
    effectiveCost = Money.roundMoney(order.costOverride);
    costSource = 'manual';
  } else if (hasFinBuy) {
    effectiveCost = Money.roundMoney(fin.isGiftZero ? 0 : fin.buy);
    costSource = 'manual';
  } else if (hasLegacyBuy) {
    effectiveCost = Money.roundMoney(order.accounting.buyCost);
    costSource = 'manual';
  } else if (catCost !== null) {
    effectiveCost = catCost.cost;
    costSource = 'catalog';
    costFromDate = catCost.from;
  }

  const extraCosts = calc.commission + calc.ship + calc.pack + calc.other;
  const costKnown = effectiveCost !== null;
  const grossProfit = costKnown ? rawSale - effectiveCost : null;
  const netProfit = costKnown ? rawSale - effectiveCost - extraCosts : null;
  const marginBp = costKnown && rawSale > 0 ? Math.round(((rawSale - effectiveCost) / rawSale) * 10000) : null;
  const belowCost = costKnown && rawSale > 0 && rawSale < effectiveCost;
  const lowMargin = costKnown && rawSale > 0 && !belowCost && marginBp < MIN_MARGIN_WARN_BP;
  const rawAmt = Money.roundMoney(order.amount || 0);
  const suspicious = rawAmt <= 0 || rawAmt < SUSPICIOUS_MIN_TOMAN;
  const highValue = rawAmt > HIGH_VALUE_TOMAN;

  return {
    parsed: p,
    catalogItem: catItem,
    calc,
    payKey: calc.payKey,
    effectiveSale: rawSale,
    saleSource,
    effectiveCost,
    costSource,
    costFromDate,
    costKnown,
    extraCosts,
    grossProfit,
    netProfit,
    marginBp,
    belowCost,
    lowMargin,
    suspicious,
    highValue,
  };
}

function getDateBoundsForRange(rangeKey, todayIso, customFrom = '', customTo = '') {
  const today = normalizeJalaliDate(todayIso) || normalizeJalaliDate(toJalaliISO()) || '1405/01/01';
  const [y, m, d] = today.split('/').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  if (rangeKey === 'custom' && (customFrom || customTo)) {
    return {
      from: normalizeJalaliDate(customFrom) || '0000/00/00',
      to: normalizeJalaliDate(customTo) || '9999/99/99',
      prevFrom: '',
      prevTo: '',
      label: `${customFrom || 'ابتدا'} تا ${customTo || 'امروز'}`,
    };
  }
  if (rangeKey === 'today') {
    const prev = shiftJalaliDaysApprox(y, m, d, -1);
    return { from: today, to: today, prevFrom: prev, prevTo: prev, label: 'امروز' };
  }
  if (rangeKey === '7d') {
    const from = shiftJalaliDaysApprox(y, m, d, -6);
    const prevTo = shiftJalaliDaysApprox(y, m, d, -7);
    const prevFrom = shiftJalaliDaysApprox(y, m, d, -13);
    return { from, to: today, prevFrom, prevTo, label: '۷ روز اخیر' };
  }
  if (rangeKey === 'this_month') {
    const from = `${y}/${pad(m)}/01`;
    const to = `${y}/${pad(m)}/31`;
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    return {
      from,
      to,
      prevFrom: `${py}/${pad(pm)}/01`,
      prevTo: `${py}/${pad(pm)}/31`,
      label: 'این ماه',
    };
  }
  if (rangeKey === 'last_month') {
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    const ppm = pm === 1 ? 12 : pm - 1;
    const ppy = pm === 1 ? py - 1 : py;
    return {
      from: `${py}/${pad(pm)}/01`,
      to: `${py}/${pad(pm)}/31`,
      prevFrom: `${ppy}/${pad(ppm)}/01`,
      prevTo: `${ppy}/${pad(ppm)}/31`,
      label: 'ماه قبل',
    };
  }
  if (rangeKey === 'this_year') {
    return {
      from: `${y}/01/01`,
      to: `${y}/12/30`,
      prevFrom: `${y - 1}/01/01`,
      prevTo: `${y - 1}/12/30`,
      label: 'امسال',
    };
  }
  return { from: '0000/00/00', to: '9999/99/99', prevFrom: '', prevTo: '', label: 'همه تاریخ‌ها' };
}

function shiftJalaliDaysApprox(y, m, d, deltaDays) {
  let ny = y;
  let nm = m;
  let nd = d + deltaDays;
  const maxD = (mm) => (mm <= 6 ? 31 : mm <= 11 ? 30 : 29);
  while (nd < 1) {
    nm -= 1;
    if (nm < 1) { nm = 12; ny -= 1; }
    nd += maxD(nm);
  }
  while (nd > maxD(nm)) {
    nd -= maxD(nm);
    nm += 1;
    if (nm > 12) { nm = 1; ny += 1; }
  }
  return `${ny}/${String(nm).padStart(2, '0')}/${String(nd).padStart(2, '0')}`;
}

export function clearProductStatsCache() {
  statsCache.clear();
}

function bumpMap(obj, key, delta = 1) {
  const k = String(key || 'نامشخص').trim() || 'نامشخص';
  obj[k] = (obj[k] || 0) + delta;
}

/**
 * ساخت آمار کامل محصولات، سود دقیق به‌ازای سفارش، مقایسه‌ی دوره‌ی قبل و هشدارها
 */
export function buildProductStats(orders, {
  range = 'this_month',
  rangeFrom = '',
  rangeTo = '',
  todayIso = '',
  catalog = [],
  omMap = null,
  accData = null,
  includePending = false,
  paymentMethod = 'all',
  colorsList = [],
  knownModels = [],
  rev = 0,
  catalogVersion = 0,
} = {}) {
  const list = Array.isArray(orders) ? orders : [];
  const today = normalizeJalaliDate(todayIso) || normalizeJalaliDate(toJalaliISO()) || '1405/01/01';
  const cacheKey = `${list.length}|${rev}|${range}|${rangeFrom}|${rangeTo}|${today}|${includePending ? 1 : 0}|${paymentMethod}|${catalogVersion}`;
  if (statsCache.has(cacheKey)) {
    return statsCache.get(cacheKey);
  }

  const bounds = getDateBoundsForRange(range, today, rangeFrom, rangeTo);
  const autoApproxBp = accData?.orderFin
    ? Calc.computeAutoApproxBuyBp(list, accData.orderFin, omMap || {})
    : 5500;
  const settings = accData?.settings || {};
  const slowCutoff = shiftJalaliDaysApprox(...today.split('/').map(Number), -90);

  const prodMap = new Map();
  const prevQtyByKey = new Map();
  const prevRevByKey = new Map();
  const recent90QtyByKey = new Map();
  const monthlyMap = new Map();
  const suspiciousOrders = [];
  const highValueOrders = [];

  let totalQty = 0;
  let totalRev = 0;
  let totalCogsKnown = 0;
  let totalSalesWithCost = 0;
  let totalGrossProfitKnown = 0;
  let totalNetProfitKnown = 0;
  let ordersWithCostCount = 0;
  let ordersMissingCostCount = 0;
  let pendingOrdersCount = 0;
  let belowCostOrdersCount = 0;

  let prevTotalQty = 0;
  let prevTotalRev = 0;

  for (let i = 0; i < list.length; i += 1) {
    const o = list[i];
    if (!o || typeof o !== 'object') continue;
    const om = omMap?.[o.id] || null;
    if (!isOrderEligibleForNetSales(o, om)) continue;

    const dNorm = normalizeJalaliDate(o.date);
    const payKey = Calc.calculateOrderFinancial(o, settings, accData?.orderFin?.[o.id] || null, om || {}, autoApproxBp, accData).payKey;
    if (paymentMethod && paymentMethod !== 'all' && payKey !== paymentMethod) continue;

    const isPending = o.status === 'pending' || o.status === 'packing';
    const rawAmt = Money.roundMoney(o.amount || 0);
    const inRange = (!dNorm && range === 'all') || (dNorm && dNorm >= bounds.from && dNorm <= bounds.to);
    const inPrev = Boolean(bounds.prevFrom && dNorm && dNorm >= bounds.prevFrom && dNorm <= bounds.prevTo);

    if (inRange && isPending) {
      pendingOrdersCount += 1;
      if (!includePending) continue;
    }
    if (inPrev && isPending && !includePending) continue;

    // مبلغ صفر یا خیلی کم: کنار گذاشتن از آمار فروش و گزارش در مرتب‌سازی
    if (rawAmt <= 0 || rawAmt < SUSPICIOUS_MIN_TOMAN) {
      if (inRange) {
        suspiciousOrders.push({
          id: o.id,
          code: o.code || o.id,
          date: dNorm || o.date || '',
          product: o.product || '',
          amount: rawAmt,
          customerName: o.customerName || '',
          reason: rawAmt <= 0 ? 'مبلغ صفر' : 'مبلغ زیر ۵۰ هزار',
        });
      }
      continue;
    }

    const res = resolveOrderCatalogAndProfit(o, {
      catalog,
      accData,
      omMap,
      settings,
      autoApproxBp,
      colorsList,
      knownModels,
    });
    const p = res.parsed;
    const groupKey = p.key;

    const allocateIntByWeights = (totalInt, weights) => {
      const target = Money.roundMoney(totalInt || 0);
      const n = weights.length;
      if (n === 0) return [];
      const sumW = weights.reduce((s, w) => s + Math.max(0, Number(w) || 0), 0);
      if (sumW <= 0) {
        const base = Math.trunc(target / n);
        const rem = target - base * n;
        return weights.map((_, idx) => base + (idx < Math.abs(rem) ? Math.sign(rem) : 0));
      }
      const raw = weights.map((w) => (target * Math.max(0, Number(w) || 0)) / sumW);
      const floored = raw.map((v) => Math.trunc(v));
      let diff = target - floored.reduce((s, v) => s + v, 0);
      const orderIdx = raw
        .map((v, idx) => ({ idx, frac: Math.abs(v - floored[idx]) }))
        .sort((a, b) => b.frac - a.frac);
      for (let k = 0; k < Math.abs(diff); k += 1) {
        floored[orderIdx[k % n].idx] += Math.sign(diff);
      }
      return floored;
    };

    const ordLines = deriveOrderLines(o, accData?.orderFin?.[o.id] || null);
    const itemsToRecord = [];
    if (ordLines.length > 1) {
      const rawLineSales = ordLines.map((ln) => {
        const lnQty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
        return lnQty * Math.max(0, Money.roundMoney(ln.unitPrice || 0));
      });
      const lineSalesAlloc = allocateIntByWeights(res.effectiveSale, rawLineSales);
      const lineExtraAlloc = allocateIntByWeights(res.extraCosts, lineSalesAlloc);
      const lineParsedList = ordLines.map((ln) => {
        const lp = parseProduct(ln.name || o.product, { colorsList, knownModels, catalog });
        const lCat = resolveCatalogItem(lp, catalog);
        return { lp, lCat };
      });
      const explicitLineCosts = ordLines.map((ln, idx) => {
        const lnQty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
        const bp = Money.roundMoney(ln.buyPrice || 0);
        if (bp > 0) return lnQty * bp;
        const cc = resolveCatalogCostAtDate(lineParsedList[idx].lCat, o.date);
        return cc !== null ? lnQty * cc.cost : null;
      });
      const allLinesHaveCost = explicitLineCosts.every((c) => c !== null);
      const fallbackCostsAlloc = !allLinesHaveCost && res.costKnown
        ? allocateIntByWeights(res.effectiveCost, lineSalesAlloc)
        : null;

      for (let li = 0; li < ordLines.length; li += 1) {
        const ln = ordLines[li];
        const lnQty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
        const { lp, lCat } = lineParsedList[li];
        const lSale = lineSalesAlloc[li];
        const lExtra = lineExtraAlloc[li];
        const lCostKnown = allLinesHaveCost || Boolean(fallbackCostsAlloc);
        const lCost = allLinesHaveCost
          ? explicitLineCosts[li]
          : fallbackCostsAlloc
            ? fallbackCostsAlloc[li]
            : null;
        const lGrossProfit = lCostKnown ? lSale - lCost : null;
        const lNetProfit = lCostKnown ? lSale - lCost - lExtra : null;
        const lMarginBp = lCostKnown && lSale > 0 ? Math.round(((lSale - lCost) / lSale) * 10000) : null;
        itemsToRecord.push({
          parsed: lp,
          catItem: lCat,
          groupKey: lp.key,
          qty: lnQty,
          sale: lSale,
          cost: lCost,
          costKnown: lCostKnown,
          grossProfit: lGrossProfit,
          netProfit: lNetProfit,
          belowCost: lCostKnown && lSale > 0 && lSale < lCost,
          lowMargin: lCostKnown && lSale > 0 && lSale >= lCost && lMarginBp < MIN_MARGIN_WARN_BP,
          unitPrice: Money.roundMoney(ln.unitPrice || 0),
          color: ln.color || 'نامشخص',
          size: ln.size || 'نامشخص',
          supplier: normalizeSupplierName(ln.supplier || lCat?.supplier || '') || 'نامشخص',
          label: ln.name || o.product || '',
          isSingleOrderUnit: Money.roundMoney(ln.unitPrice || 0) >= UNIT_PRICE_MIN_TOMAN,
        });
      }
    } else {
      const ln0 = ordLines[0];
      const lnQty = Math.max(1, Math.trunc(Number(ln0?.qty) || 1));
      itemsToRecord.push({
        parsed: p,
        catItem: res.catalogItem,
        groupKey,
        qty: 1,
        variantQty: lnQty,
        sale: res.effectiveSale,
        cost: res.effectiveCost,
        costKnown: res.costKnown,
        grossProfit: res.grossProfit,
        netProfit: res.netProfit,
        belowCost: res.belowCost,
        lowMargin: res.lowMargin,
        unitPrice: res.effectiveSale,
        color: ln0?.color || p.color || o.color || 'نامشخص',
        size: ln0?.size || p.size || o.size || 'نامشخص',
        supplier: normalizeSupplierName(ln0?.supplier || o.supplier || res.catalogItem?.supplier || '') || 'نامشخص',
        label: o.product || '',
        isSingleOrderUnit: res.effectiveSale >= UNIT_PRICE_MIN_TOMAN && splitMultiProductText(o.product).length === 1,
      });
    }

    if (dNorm && dNorm >= slowCutoff && (!isPending || includePending)) {
      for (const it of itemsToRecord) {
        recent90QtyByKey.set(it.groupKey, (recent90QtyByKey.get(it.groupKey) || 0) + it.qty);
      }
    }

    if (inPrev) {
      for (const it of itemsToRecord) {
        prevTotalQty += it.qty;
        prevTotalRev += it.sale;
        prevQtyByKey.set(it.groupKey, (prevQtyByKey.get(it.groupKey) || 0) + it.qty);
        prevRevByKey.set(it.groupKey, (prevRevByKey.get(it.groupKey) || 0) + it.sale);
      }
    }

    if (!inRange) continue;

    if (res.highValue) {
      highValueOrders.push({
        id: o.id,
        code: o.code || o.id,
        date: dNorm || o.date || '',
        product: o.product || '',
        amount: rawAmt,
        key: groupKey,
      });
    }

    const ym = dNorm ? dNorm.slice(0, 7) : 'نامشخص';
    if (!monthlyMap.has(ym)) {
      monthlyMap.set(ym, { ym, qty: 0, revenue: 0, cogs: 0, grossProfit: 0, netProfit: 0 });
    }
    const mEntry = monthlyMap.get(ym);

    totalRev += res.effectiveSale;
    mEntry.revenue += res.effectiveSale;
    if (res.costKnown) {
      ordersWithCostCount += 1;
      if (res.belowCost) belowCostOrdersCount += 1;
    } else {
      ordersMissingCostCount += 1;
    }

    for (const it of itemsToRecord) {
      totalQty += it.qty;
      mEntry.qty += it.qty;
      if (it.costKnown) {
        totalCogsKnown += it.cost;
        totalSalesWithCost += it.sale;
        totalGrossProfitKnown += it.grossProfit;
        totalNetProfitKnown += it.netProfit;
        mEntry.cogs += it.cost;
        mEntry.grossProfit += it.grossProfit;
        mEntry.netProfit += it.netProfit;
      }

      let entry = prodMap.get(it.groupKey);
      if (!entry) {
        const catItem = it.catItem;
        const ip = it.parsed;
        const latestCostObj = resolveCatalogCostAtDate(catItem, today);
        entry = {
          key: it.groupKey,
          kind: ip.kind,
          name: catItem?.name || (ip.kind === 'generic' ? `${ip.category || 'کفش'} (بدون مدل)` : ip.kind === 'bag' ? ip.key.replace(/^bag:/, '') : ip.displayName),
          code: catItem?.code || ip.code || '',
          category: catItem?.category || ip.category || 'سایر محصولات',
          reviewReason: ip.reviewReason || '',
          catalogId: catItem?.id || null,
          hasCatalogItem: Boolean(catItem),
          currentCost: latestCostObj ? latestCostObj.cost : null,
          currentCostFrom: latestCostObj ? latestCostObj.from : '',
          qty: 0,
          revenue: 0,
          minPrice: Infinity,
          maxPrice: -Infinity,
          lastPrice: 0,
          lastDate: '',
          firstDate: '',
          cogs: 0,
          salesWithCost: 0,
          grossProfit: 0,
          netProfit: 0,
          costKnownOrders: 0,
          missingCostOrders: 0,
          belowCostCount: 0,
          lowMarginCount: 0,
          shippedCount: 0,
          deliveredCount: 0,
          pendingCount: 0,
          byColor: {},
          bySize: {},
          byVariant: {},
          unitPricesRaw: [],
          bySeller: {},
          bySupplier: {},
          byCity: {},
          byMonth: {},
          sampleOrders: [],
        };
        prodMap.set(it.groupKey, entry);
      }

      entry.qty += it.qty;
      entry.revenue += it.sale;
      if (it.sale < entry.minPrice) entry.minPrice = it.sale;
      if (it.sale > entry.maxPrice) entry.maxPrice = it.sale;
      if (!entry.firstDate || (dNorm && dNorm < entry.firstDate)) entry.firstDate = dNorm;
      if (!entry.lastDate || (dNorm && dNorm >= entry.lastDate)) {
        entry.lastDate = dNorm;
        entry.lastPrice = it.sale;
      }

      if (it.costKnown) {
        entry.cogs += it.cost;
        entry.salesWithCost += it.sale;
        entry.grossProfit += it.grossProfit;
        entry.netProfit += it.netProfit;
        entry.costKnownOrders += 1;
        if (it.belowCost) entry.belowCostCount += 1;
        if (it.lowMargin) entry.lowMarginCount += 1;
      } else {
        entry.missingCostOrders += 1;
      }

      if (o.status === 'delivered') entry.deliveredCount += 1;
      else if (o.status === 'shipped' || o.shipStatus === 'shipped') entry.shippedCount += 1;
      else if (isPending) entry.pendingCount += 1;

      const vQty = it.variantQty ?? it.qty;
      bumpMap(entry.byColor, it.color, vQty);
      bumpMap(entry.bySize, it.size, vQty);
      bumpMap(entry.byVariant, `${it.color}|${it.size}`, vQty);
      bumpMap(entry.bySupplier, it.supplier, vQty);
      if (it.isSingleOrderUnit) {
        entry.unitPricesRaw.push(it.unitPrice);
      }
      bumpMap(entry.bySeller, o.seller || 'نامشخص');
      bumpMap(entry.byCity, o.city || 'نامشخص');
      bumpMap(entry.byMonth, ym, it.qty);

      if (entry.sampleOrders.length < 30) {
        entry.sampleOrders.push({
          id: o.id,
          code: o.code || o.id,
          date: dNorm || o.date || '',
          customerName: o.customerName || '',
          product: it.label,
          amount: it.sale,
          cost: it.cost,
          costSource: res.costSource,
          profit: it.netProfit,
          belowCost: it.belowCost,
        });
      }
    }
  }

  const allProducts = Array.from(prodMap.values()).map((e) => {
    const prevQty = prevQtyByKey.get(e.key) || 0;
    const prevRev = prevRevByKey.get(e.key) || 0;
    const growthPct = prevQty > 0 ? Math.round(((e.qty - prevQty) / prevQty) * 100) : (e.qty >= 2 ? 100 : 0);
    const hasCost = e.costKnownOrders > 0;
    const marginBp = hasCost && e.salesWithCost > 0
      ? Math.round((e.grossProfit / e.salesWithCost) * 10000)
      : null;
    // محاسبه‌ی قیمت واحد تمیز (سفارش تک‌قلمی >= 500k و بدون پرت >3x یا <1/3 میانه)
    const rawPrices = (e.unitPricesRaw || []).slice().sort((a, b) => a - b);
    let cleanPrices = [];
    let medianPrice = 0;
    if (rawPrices.length > 0) {
      const mid = Math.floor(rawPrices.length / 2);
      medianPrice = rawPrices.length % 2 === 1 ? rawPrices[mid] : Money.roundMoney((rawPrices[mid - 1] + rawPrices[mid]) / 2);
      cleanPrices = rawPrices.filter((pr) => pr >= medianPrice / 3 && pr <= medianPrice * 3);
    }
    const cleanMedian = cleanPrices.length > 0
      ? cleanPrices[Math.floor(cleanPrices.length / 2)]
      : 0;
    const variantSales = Object.entries(e.byVariant || {})
      .map(([k, qty]) => {
        const [color, size] = k.split('|');
        return { color, size, qty };
      })
      .sort((a, b) => b.qty - a.qty);
    return {
      ...e,
      minPrice: e.minPrice === Infinity ? 0 : e.minPrice,
      maxPrice: e.maxPrice === -Infinity ? 0 : e.maxPrice,
      avgPrice: e.qty > 0 ? Money.roundMoney(e.revenue / e.qty) : 0,
      cleanUnitPriceMedian: cleanMedian,
      cleanUnitPriceCount: cleanPrices.length,
      cleanUnitPriceMin: cleanPrices.length ? cleanPrices[0] : 0,
      cleanUnitPriceMax: cleanPrices.length ? cleanPrices[cleanPrices.length - 1] : 0,
      variantSales,
      prevQty,
      prevRev,
      growthPct,
      recent90Qty: recent90QtyByKey.get(e.key) || 0,
      hasCost,
      marginBp,
      shippedRatePct: e.qty > 0 ? Math.round(((e.shippedCount + e.deliveredCount) / e.qty) * 100) : 0,
      deliveredRatePct: e.qty > 0 ? Math.round((e.deliveredCount / e.qty) * 100) : 0,
      pendingRatePct: e.qty > 0 ? Math.round((e.pendingCount / e.qty) * 100) : 0,
      profitKnown: hasCost ? e.netProfit : null,
      grossProfitKnown: hasCost ? e.grossProfit : null,
      cogsKnown: hasCost ? e.cogs : null,
    };
  });

  const nonGeneric = allProducts.filter((p) => p.kind !== 'generic' && p.kind !== 'review');
  const genericProducts = allProducts.filter((p) => p.kind === 'generic');
  const reviewProducts = allProducts.filter((p) => p.kind === 'review');

  const topByQty = [...nonGeneric].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 10);
  const topByRev = [...nonGeneric].sort((a, b) => b.revenue - a.revenue || b.qty - a.qty).slice(0, 10);
  const growing = [...nonGeneric].filter((p) => p.qty >= 2 && p.growthPct > 0).sort((a, b) => b.growthPct - a.growthPct || b.qty - a.qty).slice(0, 8);
  const declining = [...nonGeneric].filter((p) => p.prevQty >= 2 && p.growthPct < 0).sort((a, b) => a.growthPct - b.growthPct).slice(0, 8);
  const slowMovers = [...nonGeneric].filter((p) => p.recent90Qty < 3).sort((a, b) => a.recent90Qty - b.recent90Qty || a.qty - b.qty).slice(0, 15);

  const monthlyTrend = Array.from(monthlyMap.values())
    .filter((m) => m.ym !== 'نامشخص')
    .sort((a, b) => a.ym.localeCompare(b.ym));

  // تحلیل هوشمند قاعده‌محور کوتاه فارسی
  const insights = [];
  if (topByQty.length > 0 && totalQty > 0) {
    const top = topByQty[0];
    const pct = Math.round((top.qty / totalQty) * 100);
    const sizeEntries = Object.entries(top.bySize).filter(([k]) => k !== 'نامشخص').sort((a, b) => b[1] - a[1]);
    const sizeTxt = sizeEntries.length ? `؛ سایز ${toFaDigits(sizeEntries[0][0])} پرفروش‌ترین سایز آن است.` : '.';
    insights.push(`«${top.name}» ${faNumber(pct)}٪ از فروش ${bounds.label} را تشکیل می‌دهد${sizeTxt}`);
  }
  if (genericProducts.length > 0 && totalQty > 0) {
    const gQty = genericProducts.reduce((a, p) => a + p.qty, 0);
    insights.push(`${faNumber(gQty)} سفارش (${faNumber(Math.round((gQty / totalQty) * 100))}٪) بدون نام مدل هستند — از تب مرتب‌سازی قابل دسته‌بندی‌اند.`);
  }
  if (belowCostOrdersCount > 0) {
    insights.push(`هشدار: ${faNumber(belowCostOrdersCount)} سفارش پایین‌تر از قیمت خرید فروخته شده‌اند.`);
  }

  const prevQtyDeltaPct = prevTotalQty > 0 ? Math.round(((totalQty - prevTotalQty) / prevTotalQty) * 100) : null;
  const prevRevDeltaPct = prevTotalRev > 0 ? Math.round(((totalRev - prevTotalRev) / prevTotalRev) * 100) : null;

  const result = {
    range,
    rangeLabel: bounds.label,
    bounds,
    products: nonGeneric,
    genericProducts,
    reviewProducts,
    allProducts,
    suspiciousOrders,
    highValueOrders,
    pendingOrdersCount,
    totals: {
      qty: totalQty,
      revenue: totalRev,
      activeProducts: nonGeneric.length,
      avgPrice: totalQty > 0 ? Money.roundMoney(totalRev / totalQty) : 0,
      cogsKnown: totalCogsKnown,
      salesWithCost: totalSalesWithCost,
      grossProfitKnown: totalGrossProfitKnown,
      netProfitKnown: totalNetProfitKnown,
      marginBpKnown: totalSalesWithCost > 0 ? Math.round((totalGrossProfitKnown / totalSalesWithCost) * 10000) : null,
      ordersWithCostCount,
      ordersMissingCostCount,
      belowCostOrdersCount,
    },
    prevTotals: {
      qty: prevTotalQty,
      revenue: prevTotalRev,
      qtyDeltaPct: prevQtyDeltaPct,
      revDeltaPct: prevRevDeltaPct,
    },
    monthlyTrend,
    topByQty,
    topByRev,
    growing,
    declining,
    slowMovers,
    insights,
    invariants: {
      sumProductQty: allProducts.reduce((a, p) => a + p.qty, 0),
      sumProductRev: allProducts.reduce((a, p) => a + p.revenue, 0),
      qtyMatches: allProducts.reduce((a, p) => a + p.qty, 0) === totalQty,
      revMatches: allProducts.reduce((a, p) => a + p.revenue, 0) === totalRev,
    },
  };

  if (statsCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = statsCache.keys().next().value;
    statsCache.delete(firstKey);
  }
  statsCache.set(cacheKey, result);
  return result;
}
