/**
 * موتور خالص تشخیص محصول، محاسبه‌ی قیمت خرید carry-forward و آمار فروش/سود محصولات
 * بدون وابستگی به DOM — کاملاً قابل تست واحد در Node.js
 */
import { toLatinDigits, toFaDigits, faNumber, toJalaliISO } from '../core/jalali.js';
import { Calc, Money, detectProductCategory } from '../core/accountingEngine.js';
import { normalizeSupplierName } from '../core/crmEngine.js';

export const DEFAULT_COLORS = Object.freeze([
  'مشکی', 'طوسی', 'عسلی', 'قهوه‌ای', 'قهوه ای', 'شکلاتی', 'کرم', 'سفید',
  'قرمز', 'سرمه‌ای', 'سرمه ای', 'بژ', 'زرشکی', 'خاکی', 'مسی', 'سماقی',
  'سبز', 'آبی', 'مدادی', 'نقره‌ای', 'نقره ای', 'طلایی', 'صورتی', 'بنفش',
  'یاسی', 'شتری', 'نسکافه‌ای', 'نسکافه ای', 'ذغالی', 'زغالی', 'زیتونی',
  'یشمی', 'کالباسی', 'گلبهی', 'خردلی', 'نارنجی', 'زرد', 'دودی', 'آلبالویی',
  'بادمجانی', 'کاراملی', 'ماشی', 'پلنگی', 'مارون', 'کله غازی', 'آبی کاربنی',
  'فیلی', 'نباتی', 'استخوانی', 'شیری', 'صدفی', 'آجری', 'چرم طبیعی',
]);

export const KNOWN_MODELS = Object.freeze([
  'پاراد زیپی', 'بوت اکو', 'نیم بوت', 'نیم‌بوت',
  'اکو', 'بوفالو', 'نسیم', 'نهال', 'پانیذ', 'الیسا', 'رونیا', 'الیزابت',
  'شهرزاد', 'هانا', 'دلتا', 'گیلانه', 'روژان', 'سارا', 'اکیپ', 'رستا',
  'ویولت', 'ستی', 'سایه', 'لادن', 'واران', 'دلسا', 'رز', 'صبا', 'بوت',
  'پاراد', 'ونوس', 'دیانا', 'مهرسا', 'آوا', 'نگین', 'تیام', 'باران',
  'بهار', 'ترمه', 'پرنیا', 'مهسا', 'آدرینا', 'آروشا', 'درسا', 'سوگند',
  'نادیا', 'کیمیا', 'یلدا', 'ملیکا', 'آیلین', 'آنا', 'النا', 'هلیا',
  'فلورا', 'لورا', 'کارن', 'تارا', 'رویا', 'مینا', 'نسترن', 'آیدا',
  'آرتا', 'آریا', 'ماکان', 'آرش', 'رادین', 'دانیال', 'پدرام', 'فرهاد',
  'کالج', 'لوفر', 'دربی', 'آکسفورد', 'کتونی', 'اسنیکر', 'صندل', 'مجلسی',
  'راحتی', 'طبی', 'کلاسیک', 'ورزشی', 'کتانی', 'مکاسین', 'پوتین', 'چکمه',
]);

const STOP_WORDS = new Set([
  'سایز', 'کد', 'محصول', 'رنگ', 'چرم', 'چرمی', 'طبیعی', 'مدل', 'جفت', 'عدد',
  'زنانه', 'مردانه', 'بچگانه', 'دخترانه', 'پسرانه', 'کفش', 'نو', 'جدید', 'اصل',
  'تک', 'یک', 'و', 'با', 'بدون', 'ارسال', 'پست', 'سفارش', 'رایگان', 'هدیه',
  'سایزهای', 'رنگهای', 'موجود', 'فوری', 'ویژه', 'فروش', 'خالص',
]);

const BAG_WORDS = ['کیف پول', 'جاکارتی', 'کیف', 'کوله', 'دوشی'];
const GENERIC_NON_MODEL = new Set(['کفش', 'محصول چرمی', 'محصول', 'چرم', 'چرمی', 'کفش چرمی', 'کفش زنانه', 'کفش مردانه']);

const SUSPICIOUS_MIN_TOMAN = 50_000;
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

function buildColorList(extraColors = []) {
  const seen = new Set();
  const list = [];
  for (const raw of [...DEFAULT_COLORS, ...(Array.isArray(extraColors) ? extraColors : [])]) {
    const n = normalizeProductText(raw);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    list.push(n);
  }
  // رنگ‌های طولانی‌تر اول بررسی شوند («آبی کاربنی» قبل از «آبی»)
  return list.sort((a, b) => b.length - a.length);
}

export function extractColor(normText, extraColors = []) {
  if (!normText) return { color: '', rest: '' };
  const colors = buildColorList(extraColors);
  for (const c of colors) {
    const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`(?:^|\\s)(${escaped})(?=\\s|$)`);
    const m = normText.match(rx);
    if (m) {
      const canonical = c.replace(/\s+/g, ' ').trim();
      const rest = normText.replace(rx, ' ').replace(/\s+/g, ' ').trim();
      return { color: canonical === 'قهوه ای' ? 'قهوه‌ای' : canonical === 'سرمه ای' ? 'سرمه‌ای' : canonical === 'نسکافه ای' ? 'نسکافه‌ای' : canonical === 'نقره ای' ? 'نقره‌ای' : canonical === 'زغالی' ? 'ذغالی' : canonical, rest };
    }
  }
  return { color: '', rest: normText };
}

export function extractCode(normText) {
  if (!normText) return { code: '', rest: '' };
  // الگوی کارخانه‌ای مثل 151 f / 151f / 151 F
  let m = normText.match(/(?:^|\s)(\d{2,4})\s*f(?=\s|$)/i);
  if (m) {
    const code = `${m[1]}f`;
    const rest = normText.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    return { code, rest };
  }
  // الگوی «کد 800»
  m = normText.match(/(?:^|\s)کد\s*[:.]?\s*(\d{2,5}[a-z]?)(?=\s|$)/i);
  if (m) {
    const code = m[1].toLowerCase();
    const rest = normText.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    return { code, rest };
  }
  return { code: '', rest: normText };
}

/** تقسیم سفارش‌های چندمحصولی (+، خط جدید، یا « و ») */
export function splitMultiProductText(rawText) {
  const s = String(rawText ?? '').trim();
  if (!s) return [];
  const parts = s
    .split(/\s*\+\s*|\r?\n+|\s+و\s+/)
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

function findCatalogByAliasOrKey(normRaw, normCandidate, catalog = []) {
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
export function parseProduct(rawText, { colorsList = [], knownModels = [], catalog = [] } = {}) {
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
  const { code, rest: afterCode } = extractCode(norm);
  const { size, rest: afterSize } = extractSize(afterCode);

  const isBag = BAG_WORDS.some((bw) => new RegExp(`(?:^|\\s)${bw}(?=\\s|$)`).test(afterSize));
  const { color, rest: afterColor } = extractColor(afterSize, colorsList);

  const allModels = [...KNOWN_MODELS, ...(Array.isArray(knownModels) ? knownModels : [])]
    .map((m) => normalizeProductText(m))
    .filter(Boolean);
  // مدل‌های چندکلمه‌ای طولانی‌تر اول بررسی شوند
  const sortedModels = [...new Set(allModels)].sort((a, b) => b.length - a.length);

  // ۱) بررسی تطابق مستقیم با کاتالوگ (برای aliasهای ادغام‌شده)
  const remainingTokens = cleanRemainingTokens(afterColor);
  const remainingPhrase = remainingTokens.join(' ').trim();
  const catDirect = findCatalogByAliasOrKey(norm, code ? `code:${code}` : remainingPhrase, catalog);
  if (catDirect) {
    const catKey = catDirect.key || `model:${normalizeProductText(catDirect.name)}`;
    const kind = catKey.startsWith('code:') ? 'code' : catKey.startsWith('bag:') ? 'bag' : catKey.startsWith('generic:') ? 'generic' : 'model';
    return {
      kind,
      modelName: kind === 'model' ? catDirect.name : '',
      code: catDirect.code || code || '',
      color,
      size,
      category: catDirect.category || detectProductCategory(catDirect.name || raw),
      key: catKey,
      displayName: catDirect.name,
      raw,
    };
  }

  // ۲) کد کارخانه‌ای → محصول مستقل
  if (code) {
    const catCode = findCatalogByAliasOrKey(norm, code, catalog);
    const label = catCode?.name || (code.endsWith('f') ? `${code.slice(0, -1)} f` : `کد ${code}`);
    return {
      kind: 'code',
      modelName: '',
      code,
      color,
      size,
      category: catCode?.category || (isBag ? 'کیف' : detectProductCategory(raw) || 'کفش'),
      key: catCode?.key || `code:${code}`,
      displayName: label,
      raw,
    };
  }

  // ۳) کیف
  if (isBag && !remainingTokens.some((t) => sortedModels.includes(t))) {
    const isWallet = /کیف\s*پول|جاکارتی/.test(afterSize);
    const base = isWallet ? 'کیف پول' : 'کیف';
    const parts = [base, color].filter(Boolean);
    return {
      kind: 'bag',
      modelName: '',
      code: '',
      color,
      size,
      category: isWallet ? 'کیف پول' : 'کیف',
      key: `bag:${base}`,
      displayName: parts.join(' '),
      raw,
    };
  }

  // ۴) تطابق با نام مدل شناخته‌شده (ابتدا درون عبارت باقی‌مانده، سپس در کل متن بعد از سایز)
  const searchPool = remainingPhrase || afterColor;
  let matchedModel = '';
  for (const m of sortedModels) {
    if (!m) continue;
    const escaped = m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`).test(searchPool)) {
      matchedModel = m;
      break;
    }
  }
  if (!matchedModel && afterColor && color === 'سماقی') {
    // «سماقی» وقتی کنار یک نام مدل باشد رنگ حساب می‌شود؛ اگر مدلی نبود باز هم رنگ است
  }

  if (matchedModel) {
    const catModel = findCatalogByAliasOrKey(norm, matchedModel, catalog);
    return {
      kind: 'model',
      modelName: catModel?.name || matchedModel,
      code: '',
      color,
      size,
      category: catModel?.category || detectProductCategory(matchedModel) || 'کفش',
      key: catModel?.key || `model:${matchedModel}`,
      displayName: catModel?.name || matchedModel,
      raw,
    };
  }

  // ۵) اگر واژه‌ی باقی‌مانده‌ی معنادار هست (نه فقط «کفش»/«محصول چرمی») → مدل پیشنهادی
  const meaningful = remainingTokens.filter((t) => t.length >= 2 && !GENERIC_NON_MODEL.has(t));
  if (meaningful.length > 0) {
    const cand = meaningful.join(' ');
    const catCand = findCatalogByAliasOrKey(norm, cand, catalog);
    if (catCand) {
      return {
        kind: 'model',
        modelName: catCand.name,
        code: '',
        color,
        size,
        category: catCand.category || detectProductCategory(catCand.name),
        key: catCand.key || `model:${normalizeProductText(catCand.name)}`,
        displayName: catCand.name,
        raw,
      };
    }
    return {
      kind: 'model',
      modelName: cand,
      code: '',
      color,
      size,
      category: isBag ? 'کیف' : detectProductCategory(cand) === 'سایر محصولات' ? 'کفش' : detectProductCategory(cand),
      key: `model:${cand}`,
      displayName: cand,
      raw,
    };
  }

  // ۶) عمومی / گنگ
  const sizeFa = size ? toFaDigits(size) : '';
  const gParts = ['کفش'];
  if (color) gParts.push(color);
  if (sizeFa) gParts.push(sizeFa === 'تک‌سایز' ? 'تک‌سایز' : `سایز ${sizeFa}`);
  const displayName = gParts.length > 1 ? gParts.join(' ') : 'کفش بدون مدل';
  return {
    kind: 'generic',
    modelName: '',
    code: '',
    color,
    size,
    category: 'کفش',
    key: 'generic:کفش',
    displayName,
    raw,
  };
}

/** کشف خودکار نام‌های جدید پیشنهادی مدل از سفارش‌ها (تکرار >= minCount) */
export function suggestModelNames(orders, { minCount = 5, colorsList = [], knownModels = [] } = {}) {
  const knownSet = new Set([...KNOWN_MODELS, ...(knownModels || [])].map((m) => normalizeProductText(m)));
  const counts = new Map();
  for (const o of orders || []) {
    if (!o || o.archived || !o.product) continue;
    const p = parseProduct(o.product, { colorsList, knownModels });
    if (p.kind !== 'model' || !p.modelName) continue;
    const nm = normalizeProductText(p.modelName);
    if (!nm || knownSet.has(nm)) continue;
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

export function resolveCatalogItem(parsedOrKey, catalog = []) {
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
export function resolveCatalogCostAtDate(catalogItem, jalaliDate) {
  if (!catalogItem || !Array.isArray(catalogItem.costHistory) || !catalogItem.costHistory.length) {
    return null;
  }
  const target = normalizeJalaliDate(jalaliDate) || '9999/99/99';
  const sorted = catalogItem.costHistory
    .filter((r) => r && Number.isFinite(Number(r.cost)) && Number(r.cost) >= 0)
    .map((r) => ({
      ...r,
      fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
      cost: Money.roundMoney(r.cost),
    }))
    .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));

  let match = null;
  for (const row of sorted) {
    if (row.fromNorm <= target) match = row;
    else break;
  }
  if (!match) return null;
  return { cost: match.cost, from: match.fromNorm, by: match.by || '', note: match.note || '' };
}

/** قیمت فروش carry-forward در تاریخ سفارش */
export function resolveCatalogPriceAtDate(catalogItem, jalaliDate) {
  if (!catalogItem || !Array.isArray(catalogItem.priceHistory) || !catalogItem.priceHistory.length) {
    return null;
  }
  const target = normalizeJalaliDate(jalaliDate) || '9999/99/99';
  const sorted = catalogItem.priceHistory
    .filter((r) => r && Number.isFinite(Number(r.price)) && Number(r.price) >= 0)
    .map((r) => ({
      ...r,
      fromNorm: normalizeJalaliDate(r.from) || '0000/00/00',
      price: Money.roundMoney(r.price),
    }))
    .sort((a, b) => a.fromNorm.localeCompare(b.fromNorm));

  let match = null;
  for (const row of sorted) {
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

    if (dNorm && dNorm >= slowCutoff && (!isPending || includePending)) {
      recent90QtyByKey.set(groupKey, (recent90QtyByKey.get(groupKey) || 0) + 1);
    }

    if (inPrev) {
      prevTotalQty += 1;
      prevTotalRev += res.effectiveSale;
      prevQtyByKey.set(groupKey, (prevQtyByKey.get(groupKey) || 0) + 1);
      prevRevByKey.set(groupKey, (prevRevByKey.get(groupKey) || 0) + res.effectiveSale);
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

    totalQty += 1;
    totalRev += res.effectiveSale;
    if (res.costKnown) {
      totalCogsKnown += res.effectiveCost;
      totalSalesWithCost += res.effectiveSale;
      totalGrossProfitKnown += res.grossProfit;
      totalNetProfitKnown += res.netProfit;
      ordersWithCostCount += 1;
      if (res.belowCost) belowCostOrdersCount += 1;
    } else {
      ordersMissingCostCount += 1;
    }

    const ym = dNorm ? dNorm.slice(0, 7) : 'نامشخص';
    if (!monthlyMap.has(ym)) {
      monthlyMap.set(ym, { ym, qty: 0, revenue: 0, cogs: 0, grossProfit: 0, netProfit: 0 });
    }
    const mEntry = monthlyMap.get(ym);
    mEntry.qty += 1;
    mEntry.revenue += res.effectiveSale;
    if (res.costKnown) {
      mEntry.cogs += res.effectiveCost;
      mEntry.grossProfit += res.grossProfit;
      mEntry.netProfit += res.netProfit;
    }

    let entry = prodMap.get(groupKey);
    if (!entry) {
      const catItem = res.catalogItem;
      const latestCostObj = resolveCatalogCostAtDate(catItem, today);
      entry = {
        key: groupKey,
        kind: p.kind,
        name: catItem?.name || (p.kind === 'generic' ? 'کفش بدون مدل (گنگ)' : p.kind === 'bag' ? p.key.replace(/^bag:/, '') : p.displayName),
        code: catItem?.code || p.code || '',
        category: catItem?.category || p.category || 'سایر محصولات',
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
        bySeller: {},
        bySupplier: {},
        byCity: {},
        byMonth: {},
        sampleOrders: [],
      };
      prodMap.set(groupKey, entry);
    }

    entry.qty += 1;
    entry.revenue += res.effectiveSale;
    if (res.effectiveSale < entry.minPrice) entry.minPrice = res.effectiveSale;
    if (res.effectiveSale > entry.maxPrice) entry.maxPrice = res.effectiveSale;
    if (!entry.firstDate || (dNorm && dNorm < entry.firstDate)) entry.firstDate = dNorm;
    if (!entry.lastDate || (dNorm && dNorm >= entry.lastDate)) {
      entry.lastDate = dNorm;
      entry.lastPrice = res.effectiveSale;
    }

    if (res.costKnown) {
      entry.cogs += res.effectiveCost;
      entry.salesWithCost += res.effectiveSale;
      entry.grossProfit += res.grossProfit;
      entry.netProfit += res.netProfit;
      entry.costKnownOrders += 1;
      if (res.belowCost) entry.belowCostCount += 1;
      if (res.lowMargin) entry.lowMarginCount += 1;
    } else {
      entry.missingCostOrders += 1;
    }

    if (o.status === 'delivered') entry.deliveredCount += 1;
    else if (o.status === 'shipped' || o.shipStatus === 'shipped') entry.shippedCount += 1;
    else if (isPending) entry.pendingCount += 1;

    bumpMap(entry.byColor, p.color || o.color || 'نامشخص');
    bumpMap(entry.bySize, p.size || o.size || 'نامشخص');
    bumpMap(entry.bySeller, o.seller || 'نامشخص');
    bumpMap(entry.bySupplier, normalizeSupplierName(o.supplier || res.catalogItem?.supplier || '') || 'نامشخص');
    bumpMap(entry.byCity, o.city || 'نامشخص');
    bumpMap(entry.byMonth, ym);

    if (entry.sampleOrders.length < 30) {
      entry.sampleOrders.push({
        id: o.id,
        code: o.code || o.id,
        date: dNorm || o.date || '',
        customerName: o.customerName || '',
        product: o.product || '',
        amount: res.effectiveSale,
        cost: res.effectiveCost,
        costSource: res.costSource,
        profit: res.netProfit,
        belowCost: res.belowCost,
      });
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
    return {
      ...e,
      minPrice: e.minPrice === Infinity ? 0 : e.minPrice,
      maxPrice: e.maxPrice === -Infinity ? 0 : e.maxPrice,
      avgPrice: e.qty > 0 ? Money.roundMoney(e.revenue / e.qty) : 0,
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

  const nonGeneric = allProducts.filter((p) => p.kind !== 'generic');
  const genericProducts = allProducts.filter((p) => p.kind === 'generic');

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
