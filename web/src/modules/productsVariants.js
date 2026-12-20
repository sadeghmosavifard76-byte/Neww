/**
 * موتور خالص تنوع محصول (رنگ/سایز/سفارشی)، موجودی، هشدار کمبود، بارکد یکتا و آداپتور امن تأمین‌کننده
 * بدون وابستگی به DOM و بدون هیچ درخواست شبکه خارجی — کاملاً قابل تست واحد در Node.js
 */
import { cleanText } from '../core/security.js';
import { toLatinDigits } from '../core/jalali.js';
import { DEFAULT_COLORS, normalizeProductText } from './productsEngine.js';

export { DEFAULT_COLORS };

export const VARIANT_MODES = Object.freeze(['none', 'color', 'size', 'both', 'custom']);
export const DEFAULT_SIZES = Object.freeze([
  '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46',
]);
export const DEFAULT_LOW_STOCK_THRESHOLD = 3;
export const PRODUCT_SOURCES = Object.freeze(['manual', 'linked']);

export const VARIANT_MODE_LABELS = Object.freeze({
  none: 'بدون تنوع (تک‌محصول)',
  color: 'فقط رنگ',
  size: 'فقط سایز',
  both: 'رنگ و سایز',
  custom: 'ویژگی سفارشی',
});

/** آداپتور امن و خالی برای اتصال آینده به پنل تأمین‌کننده (بدون هیچ فراخوانی شبکه) */
export const supplierPanelAdapter = Object.freeze({
  canSync: false,
  statusLabel: 'اتصال به پنل تأمین‌کننده (به‌زودی)',
  fetchProduct() {
    return {
      ok: false,
      stub: true,
      message: 'اتصال به پنل تأمین‌کننده (به‌زودی)',
    };
  },
});

function makeVariantId() {
  if (globalThis.crypto?.randomUUID) return `var_${globalThis.crypto.randomUUID().slice(0, 10)}`;
  return `var_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** نرمال‌سازی بارکد برای جستجو و بررسی یکتا بودن */
export function normalizeBarcode(raw) {
  if (raw === null || raw === undefined) return '';
  return toLatinDigits(cleanText(String(raw), 60))
    .replace(/\s+/g, '')
    .toUpperCase()
    .slice(0, 40);
}

/** تولید فهرست پاک‌سازی‌شده و بدون تکرار مقادیر تنوع */
export function cleanAttributeList(list, maxItems = 40, maxLen = 40) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const val = cleanText(String(raw || ''), maxLen);
    if (!val) continue;
    const norm = normalizeProductText(val);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** اعتبارسنجی عدد صحیح موجودی */
export function parseStockInt(raw) {
  const s = toLatinDigits(String(raw ?? '')).trim().replace(/[,٬\s]/g, '');
  if (!s || !/^-?\d+$/.test(s)) return { ok: false, error: 'موجودی باید یک عدد صحیح باشد.' };
  const val = Number(s);
  if (!Number.isSafeInteger(val) || Math.abs(val) > 1_000_000) {
    return { ok: false, error: 'مقدار موجودی خارج از محدوده مجاز است.' };
  }
  return { ok: true, value: val };
}

/** مهاجرت ایمن و ایدمپوتنت فیلدهای مرحله B روی هر آیتم کاتالوگ */
export function ensureProductVariantDefaults(item) {
  if (!item || typeof item !== 'object') return false;
  let changed = false;

  if (!item.variantConfig || typeof item.variantConfig !== 'object') {
    item.variantConfig = {
      mode: 'none',
      colors: [],
      sizes: [],
      customLabel: '',
      customValues: [],
    };
    changed = true;
  } else {
    const vc = item.variantConfig;
    if (!VARIANT_MODES.includes(vc.mode)) { vc.mode = 'none'; changed = true; }
    if (!Array.isArray(vc.colors)) { vc.colors = []; changed = true; }
    if (!Array.isArray(vc.sizes)) { vc.sizes = []; changed = true; }
    if (typeof vc.customLabel !== 'string') { vc.customLabel = ''; changed = true; }
    if (!Array.isArray(vc.customValues)) { vc.customValues = []; changed = true; }
  }

  if (!Array.isArray(item.variants)) {
    item.variants = [];
    changed = true;
  }

  const thr = Number(item.lowStockThreshold);
  if (!Number.isInteger(thr) || thr < 0) {
    item.lowStockThreshold = DEFAULT_LOW_STOCK_THRESHOLD;
    changed = true;
  }

  if (!PRODUCT_SOURCES.includes(item.source)) {
    item.source = 'manual';
    changed = true;
  }
  if (typeof item.supplierRef !== 'string') { item.supplierRef = ''; changed = true; }
  if (typeof item.externalId !== 'string') { item.externalId = ''; changed = true; }
  if (item.lastSyncAt === undefined) { item.lastSyncAt = null; changed = true; }

  return changed;
}

/** جمع‌آوری تمام بارکدهای استفاده‌شده در کل کاتالوگ (برای یکتا بودن) */
function collectAllBarcodes(catalog, { excludeItemId = null, excludeVariantId = null } = {}) {
  const map = new Map();
  for (const it of catalog || []) {
    if (!it || typeof it !== 'object') continue;
    if (it.barcode && it.id !== excludeItemId) {
      const n = normalizeBarcode(it.barcode);
      if (n) map.set(n, { itemId: it.id, itemName: it.name || '', variantId: null, label: '' });
    }
    if (Array.isArray(it.variants)) {
      for (const v of it.variants) {
        if (!v || !v.barcode) continue;
        if (it.id === excludeItemId && v.id === excludeVariantId) continue;
        const n = normalizeBarcode(v.barcode);
        if (n) map.set(n, { itemId: it.id, itemName: it.name || '', variantId: v.id, label: v.label || '' });
      }
    }
  }
  return map;
}

/** اعتبارسنجی یکتا بودن بارکد در سطح کل کاتالوگ و تمام تنوع‌ها */
export function validateUniqueBarcode(catalog, rawBarcode, opts = {}) {
  const norm = normalizeBarcode(rawBarcode);
  if (!norm) return { ok: true, barcode: '' };
  if (norm.length < 3) {
    return { ok: false, error: 'بارکد باید حداقل ۳ کاراکتر باشد.' };
  }
  const used = collectAllBarcodes(catalog, opts);
  const hit = used.get(norm);
  if (hit) {
    const where = hit.label ? `«${hit.itemName} - ${hit.label}»` : `«${hit.itemName}»`;
    return {
      ok: false,
      error: `بارکد «${norm}» قبلاً برای ${where} ثبت شده است.`,
      conflict: hit,
    };
  }
  return { ok: true, barcode: norm };
}

/** تولید بارکد یکتای خوانا برای هر محصول یا تنوع */
export function generateUniqueBarcode(catalog, item, seqHint = 1, extraUsed = null) {
  const rawBase = normalizeBarcode(item?.code || '')
    || normalizeBarcode(String(item?.id || 'PRD').replace(/^prod_/i, '').slice(0, 6))
    || 'PRD';
  const safeBase = rawBase.replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'PRD';
  const used = collectAllBarcodes(catalog);
  if (extraUsed) {
    for (const k of extraUsed) used.set(k, { itemId: item?.id || '' });
  }

  let n = Math.max(1, Number(seqHint) || 1);
  for (let i = 0; i < 9999; i += 1) {
    const candidate = `EMP-${safeBase}-${String(n).padStart(3, '0')}`;
    if (!used.has(candidate)) {
      if (extraUsed) extraUsed.add(candidate);
      return candidate;
    }
    n += 1;
  }
  return `EMP-${safeBase}-${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

/** کلید ترکیبی نرمال‌شده برای حفظ موجودی و بارکد هنگام بازسازی تنوع‌ها */
function variantComboKey(v) {
  return [
    normalizeProductText(v?.color || ''),
    normalizeProductText(v?.size || ''),
    normalizeProductText(v?.customValue || ''),
  ].join('|');
}

/** ساخت آرایه ترکیب‌های تنوع بر اساس پیکربندی */
export function buildVariantCombinations(config = {}) {
  const mode = VARIANT_MODES.includes(config.mode) ? config.mode : 'none';
  const colors = cleanAttributeList(config.colors, 30, 30);
  const sizes = cleanAttributeList(config.sizes, 20, 20);
  const customLabel = cleanText(config.customLabel || '', 30) || 'ویژگی';
  const customValues = cleanAttributeList(config.customValues, 30, 40);

  if (mode === 'color' && colors.length) {
    return colors.map((color) => ({ label: color, color, size: '', customValue: '' }));
  }
  if (mode === 'size' && sizes.length) {
    return sizes.map((size) => ({ label: `سایز ${size}`, color: '', size, customValue: '' }));
  }
  if (mode === 'both' && colors.length && sizes.length) {
    const rows = [];
    for (const color of colors) {
      for (const size of sizes) {
        rows.push({ label: `${color} / ${size}`, color, size, customValue: '' });
      }
    }
    return rows;
  }
  if (mode === 'custom' && customValues.length) {
    return customValues.map((cv) => ({ label: `${customLabel}: ${cv}`, color: '', size: '', customValue: cv }));
  }
  return [{ label: 'پیش‌فرض', color: '', size: '', customValue: '' }];
}

/** همگام‌سازی ترکیب‌های تنوع با حفظ موجودی و بارکد ترکیب‌های قبلی و تولید بارکد خودکار برای جدیدها */
export function syncProductVariants(catalog, item, config) {
  ensureProductVariantDefaults(item);
  const safeMode = VARIANT_MODES.includes(config?.mode) ? config.mode : 'none';
  const nextConfig = {
    mode: safeMode,
    colors: cleanAttributeList(config?.colors, 30, 30),
    sizes: cleanAttributeList(config?.sizes, 20, 20),
    customLabel: cleanText(config?.customLabel || '', 30),
    customValues: cleanAttributeList(config?.customValues, 30, 40),
  };

  const existingByKey = new Map();
  for (const v of item.variants || []) {
    if (v && typeof v === 'object') existingByKey.set(variantComboKey(v), v);
  }

  const combos = buildVariantCombinations(nextConfig);
  const reserved = new Set();
  const nextVariants = combos.map((combo, idx) => {
    const prev = existingByKey.get(variantComboKey(combo));
    if (prev) {
      const bc = prev.barcode ? normalizeBarcode(prev.barcode) : generateUniqueBarcode(catalog, item, idx + 1, reserved);
      reserved.add(bc);
      return {
        id: prev.id || makeVariantId(),
        label: combo.label,
        color: combo.color,
        size: combo.size,
        customValue: combo.customValue,
        stock: Number.isInteger(prev.stock) ? prev.stock : 0,
        barcode: bc,
        active: prev.active !== false,
      };
    }
    const bc = generateUniqueBarcode(catalog, item, idx + 1, reserved);
    return {
      id: makeVariantId(),
      label: combo.label,
      color: combo.color,
      size: combo.size,
      customValue: combo.customValue,
      stock: 0,
      barcode: bc,
      active: true,
    };
  });

  item.variantConfig = nextConfig;
  item.variants = nextVariants;
  return { variantConfig: nextConfig, variants: nextVariants };
}

/** مجموع موجودی کل محصول (اگر تنوعی ساخته نشده باشد null برمی‌گرداند) */
export function getTotalProductStock(item) {
  if (!item || !Array.isArray(item.variants) || !item.variants.length) return null;
  let total = 0;
  for (const v of item.variants) {
    if (!v || v.active === false) continue;
    total += Number.isInteger(v.stock) ? v.stock : 0;
  }
  return total;
}

/** یافتن تمام تنوع‌های با موجودی کمتر یا مساوی آستانه هشدار */
export function getLowStockVariants(catalog) {
  const alerts = [];
  for (const item of catalog || []) {
    if (!item || item.active === false || !Array.isArray(item.variants)) continue;
    const threshold = Number.isInteger(item.lowStockThreshold) && item.lowStockThreshold >= 0
      ? item.lowStockThreshold
      : DEFAULT_LOW_STOCK_THRESHOLD;
    for (const v of item.variants) {
      if (!v || v.active === false) continue;
      const stock = Number.isInteger(v.stock) ? v.stock : 0;
      if (stock <= threshold) {
        alerts.push({
          itemId: item.id,
          itemKey: item.key,
          itemName: item.name || '',
          variantId: v.id,
          label: v.label || 'پیش‌فرض',
          barcode: v.barcode || '',
          stock,
          threshold,
        });
      }
    }
  }
  return alerts.sort((a, b) => a.stock - b.stock);
}

/** جستجوی فارسی/نرمال‌شده محصول بر اساس نام، کد، دسته، تأمین‌کننده و بارکد/برچسب تنوع‌ها */
export function matchesProductSearch(prodStat, catalogItem, rawQuery) {
  const qRaw = String(rawQuery || '').trim();
  if (!qRaw) return true;
  const qNorm = normalizeProductText(qRaw);
  const qBc = normalizeBarcode(qRaw);

  const hay = normalizeProductText([
    prodStat?.name || '',
    prodStat?.code || '',
    prodStat?.category || '',
    catalogItem?.name || '',
    catalogItem?.code || '',
    catalogItem?.supplier || '',
    ...(catalogItem?.variants || []).map((v) => `${v.label || ''} ${v.barcode || ''}`),
  ].join(' '));

  if (qNorm && hay.includes(qNorm)) return true;
  if (qBc && qBc.length >= 2) {
    if (normalizeBarcode(catalogItem?.code || prodStat?.code || '').includes(qBc)) return true;
    if ((catalogItem?.variants || []).some((v) => normalizeBarcode(v?.barcode || '').includes(qBc))) return true;
  }
  return false;
}
