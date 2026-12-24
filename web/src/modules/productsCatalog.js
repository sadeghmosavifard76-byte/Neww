/**
 * لایه کاتالوگ محصولات — ذخیره صرفاً داخل accData.productCatalog (بدون هیچ کلید سطح‌بالای جدید)
 * شامل: تاریخچه قیمت خرید/فروش carry-forward، ویرایش کامل با کد یکتا، ادغام (aliases)،
 * غیرفعال‌سازی، تغییر گروهی تعمیم‌یافته (خرید/فروش، درصد/مبلغ ثابت) با پیش‌نمایش و Undo،
 * و ثبت اختلاف قیمت خرید دستی در لاگ ممیزی.
 */
import { cleanText } from '../core/security.js';
import { toJalaliISO } from '../core/jalali.js';
import { accRepo, Money } from '../core/accountingEngine.js';
import {
  normalizeJalaliDate,
  normalizeProductText,
  resolveCatalogCostAtDate,
  resolveCatalogPriceAtDate,
  resolveCatalogItem,
  clearProductStatsCache,
  parseProduct,
} from './productsEngine.js';
import { ensureProductVariantDefaults, syncProductVariants } from './productsVariants.js';

const ACC_STORAGE_KEY = 'emperor_acc_v6';

let catalogVersion = 0;

export function getCatalogVersion() {
  return catalogVersion;
}

function makeCatalogId() {
  if (globalThis.crypto?.randomUUID) return `prod_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  return `prod_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** مهاجرت ایمن و ایدمپوتنت آیتم‌های کاتالوگ بدون حذف هیچ فیلد قبلی */
export function migrateCatalogItems(catalog) {
  if (!Array.isArray(catalog)) return [];
  let changed = false;
  for (let i = 0; i < catalog.length; i += 1) {
    const it = catalog[i];
    if (!it || typeof it !== 'object') continue;
    if (!Array.isArray(it.aliases)) { it.aliases = []; changed = true; }
    if (!Array.isArray(it.costHistory)) { it.costHistory = []; changed = true; }
    if (!Array.isArray(it.priceHistory)) { it.priceHistory = []; changed = true; }
    if (it.active === undefined) { it.active = true; changed = true; }
    if (it.code === undefined) { it.code = ''; changed = true; }
    if (it.supplier === undefined) { it.supplier = ''; changed = true; }
    if (it.note === undefined) { it.note = ''; changed = true; }
    if (ensureProductVariantDefaults(it)) changed = true;
  }
  if (changed) catalogVersion += 1;
  return catalog;
}

const FORBIDDEN_SEED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
let lastPersistError = null;
let persistErrorHandler = null;

export function getLastPersistError() {
  return lastPersistError;
}

export function setPersistErrorHandler(fn) {
  persistErrorHandler = typeof fn === 'function' ? fn : null;
}

function isQuotaExceededError(err) {
  return Boolean(
    err && (
      err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014
    )
  );
}

function hasUnsafeSeedKey(val) {
  const s = String(val || '').trim();
  if (!s) return false;
  if (FORBIDDEN_SEED_KEYS.has(s)) return true;
  return s.split(/[.:/]/).some((part) => FORBIDDEN_SEED_KEYS.has(part));
}

function hasUnsafeOwnKeysDeep(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  const ownKeys = Object.getOwnPropertyNames(value);
  for (const k of ownKeys) {
    if (FORBIDDEN_SEED_KEYS.has(k)) return true;
    const child = value[k];
    if (child && typeof child === 'object' && hasUnsafeOwnKeysDeep(child, seen)) {
      return true;
    }
  }
  return false;
}

export function persistAccData(accData, auditEntry = null) {
  if (!accData || typeof accData !== 'object') {
    return { ok: false, quotaExceeded: false, error: null };
  }
  if (auditEntry) {
    if (!Array.isArray(accData.audit)) accData.audit = [];
    accData.audit.unshift({
      id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      by: cleanText(auditEntry.by || 'کاربر', 60) || 'کاربر',
      action: auditEntry.action,
      entity: auditEntry.entity || 'productCatalog',
      entityId: cleanText(auditEntry.entityId || '', 80),
      before: auditEntry.before ? JSON.parse(JSON.stringify(auditEntry.before)) : null,
      after: auditEntry.after ? JSON.parse(JSON.stringify(auditEntry.after)) : null,
    });
  }
  let result = { ok: true, quotaExceeded: false, error: null };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACC_STORAGE_KEY, JSON.stringify(accData));
    }
    lastPersistError = null;
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    lastPersistError = { quotaExceeded, error: err, at: Date.now(), key: ACC_STORAGE_KEY };
    result = { ok: false, quotaExceeded, error: err };
    console.warn(
      quotaExceeded
        ? 'ذخیره کاتالوگ محصولات انجام نشد: حافظه محلی مرورگر پر شده است (QuotaExceededError).'
        : 'خطا در ذخیره کاتالوگ محصولات در حافظه محلی.',
      err?.message || err
    );
    if (persistErrorHandler) {
      try { persistErrorHandler(lastPersistError); } catch { /* خطای هندلر نباید جریان را بشکند */ }
    }
  }
  if (accRepo && typeof accRepo.version === 'number') {
    accRepo.version += 1;
  }
  catalogVersion += 1;
  clearProductStatsCache();
  return result;
}

export function loadCatalog(accDataOverride = null) {
  const accData = accDataOverride || accRepo.getData();
  if (!accData || typeof accData !== 'object') return [];
  if (!Array.isArray(accData.productCatalog)) {
    accData.productCatalog = [];
  }
  return migrateCatalogItems(accData.productCatalog);
}

/** نرمال‌سازی کد محصول برای بررسی یکتا بودن */
export function normalizeProductCode(raw) {
  return normalizeProductText(cleanText(raw || '', 60)).replace(/\s+/g, '');
}

/** اعتبارسنجی یکتا بودن کد محصول در کل کاتالوگ (شامل غیرفعال‌ها نیست مگر تداخل فعال/نامشخص) */
export function validateUniqueProductCode(catalog, rawCode, excludeId = null) {
  const codeNorm = normalizeProductCode(rawCode);
  if (!codeNorm) return { ok: true, code: '' };
  const conflict = (catalog || []).find((x) => {
    if (!x || x.id === excludeId) return false;
    return normalizeProductCode(x.code || '') === codeNorm;
  });
  if (conflict) {
    return {
      ok: false,
      error: `کد محصول «${cleanText(rawCode, 40)}» قبلاً برای «${cleanText(conflict.name, 80)}» ثبت شده است.`,
      conflictId: conflict.id,
    };
  }
  return { ok: true, code: cleanText(rawCode, 40) };
}

export function validatePriceInput(raw, { required = true, allowZero = false } = {}) {
  const str = String(raw ?? '').trim();
  if (!str) {
    if (required) return { ok: false, error: 'مبلغ را وارد کنید.' };
    return { ok: true, value: null };
  }
  const parsed = Money.parseToman(str, { allowNegative: false });
  if (!parsed.ok) return parsed;
  if (!allowZero && parsed.value <= 0) {
    return { ok: false, error: 'مبلغ باید عدد صحیح بزرگ‌تر از صفر تومان باشد.' };
  }
  return { ok: true, value: parsed.value };
}

function sortHistory(arr) {
  return [...arr].sort((a, b) => (normalizeJalaliDate(a.from) || '').localeCompare(normalizeJalaliDate(b.from) || ''));
}

export function getCostDiffPreview(item, newCost, fromDate = '') {
  const refDate = normalizeJalaliDate(fromDate) || normalizeJalaliDate(toJalaliISO());
  const prev = resolveCatalogCostAtDate(item, refDate);
  const nextVal = Money.roundMoney(newCost);
  if (!prev) {
    return { prevCost: null, prevFrom: '', nextCost: nextVal, delta: null, deltaPct: null, isBackdated: false };
  }
  const delta = nextVal - prev.cost;
  const deltaPct = prev.cost > 0 ? Math.round((delta / prev.cost) * 100) : null;
  const today = normalizeJalaliDate(toJalaliISO());
  return {
    prevCost: prev.cost,
    prevFrom: prev.from,
    nextCost: nextVal,
    delta,
    deltaPct,
    isBackdated: Boolean(refDate && today && refDate < today),
  };
}

/** ساخت یا به‌روزرسانی کامل آیتم در کاتالوگ (بدون حذف؛ فقط غیرفعال؛ اعتبارسنجی کد یکتا) */
export function upsertCatalogItem(input, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const name = cleanText(input?.name || '', 120);
  if (!name) throw new Error('نام محصول الزامی است.');

  const cleanCode = cleanText(input?.code ?? '', 40);
  const key = cleanText(input?.key || '', 140)
    || (cleanCode ? `code:${normalizeProductCode(cleanCode)}` : `model:${normalizeProductText(name)}`);

  const existingIdx = catalog.findIndex((x) => (input?.id && x.id === input.id) || (!input?.id && x.key === key));
  const cur = existingIdx >= 0 ? catalog[existingIdx] : null;

  // بررسی یکتا بودن کد محصول اگر مقدار جدید وارد شده باشد
  const nextCode = input?.code !== undefined ? cleanCode : (cur?.code || '');
  if (nextCode) {
    const codeCheck = validateUniqueProductCode(catalog, nextCode, cur?.id || null);
    if (!codeCheck.ok) throw new Error(codeCheck.error);
  }

  const before = cur ? JSON.parse(JSON.stringify(cur)) : null;
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  const now = Date.now();

  if (existingIdx >= 0) {
    const next = {
      ...cur,
      name,
      category: input.category !== undefined ? (cleanText(input.category, 60) || 'کفش') : (cur.category || 'کفش'),
      code: nextCode,
      supplier: input.supplier !== undefined ? cleanText(input.supplier, 80) : (cur.supplier || ''),
      note: input.note !== undefined ? cleanText(input.note, 400) : (cur.note || ''),
      active: input.active !== undefined ? Boolean(input.active) : cur.active !== false,
      aliases: Array.isArray(input.aliases)
        ? [...new Set(input.aliases.map((a) => cleanText(a, 120)).filter(Boolean))]
        : (cur.aliases || []),
      costHistory: Array.isArray(input.costHistory) ? sortHistory(input.costHistory) : (cur.costHistory || []),
      priceHistory: Array.isArray(input.priceHistory) ? sortHistory(input.priceHistory) : (cur.priceHistory || []),
      updatedAt: now,
      updatedBy: safeActor,
    };
    catalog[existingIdx] = next;
    persistAccData(accData, { by: safeActor, action: 'update', entity: 'productCatalog', entityId: next.id, before, after: next });
    return next;
  }

  const created = {
    id: makeCatalogId(),
    key,
    name,
    aliases: Array.isArray(input.aliases) ? [...new Set(input.aliases.map((a) => cleanText(a, 120)).filter(Boolean))] : [],
    category: cleanText(input.category || 'کفش', 60) || 'کفش',
    code: nextCode,
    supplier: cleanText(input.supplier || '', 80),
    note: cleanText(input.note || '', 400),
    active: input.active !== false,
    costHistory: Array.isArray(input.costHistory) ? sortHistory(input.costHistory) : [],
    priceHistory: Array.isArray(input.priceHistory) ? sortHistory(input.priceHistory) : [],
    createdAt: now,
    updatedAt: now,
    updatedBy: safeActor,
  };
  catalog.push(created);
  persistAccData(accData, { by: safeActor, action: 'create', entity: 'productCatalog', entityId: created.id, before: null, after: created });
  return created;
}

/** یافتن قیمت خرید پیش‌فرض کاتالوگ برای یک سفارش در تاریخ همان سفارش (A1) */
export function resolveCatalogDefaultCostForOrder(order, accDataOverride = null) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  if (!order || !order.product) {
    return { item: null, cost: null, from: '', found: false, warning: 'برای این محصول قیمت خریدی در کاتالوگ ثبت نشده است.' };
  }
  const parsed = parseProduct(order.product, { catalog });
  const item = resolveCatalogItem(parsed, catalog);
  if (!item) {
    return { item: null, cost: null, from: '', found: false, warning: 'این محصول هنوز در کاتالوگ ثبت نشده است.' };
  }
  const refDate = normalizeJalaliDate(order.date) || normalizeJalaliDate(toJalaliISO());
  const costObj = resolveCatalogCostAtDate(item, refDate);
  if (!costObj) {
    return {
      item,
      cost: null,
      from: '',
      found: false,
      warning: `برای «${item.name}» در تاریخ ${refDate} قیمت خریدی در کاتالوگ ثبت نشده است.`,
    };
  }
  return { item, cost: costObj.cost, from: costObj.from, found: true, warning: '' };
}

/** ثبت اختلاف قیمت خرید دستی نسبت به قیمت کاتالوگ در لاگ ممیزی (A1) */
export function logCatalogCostOverride({
  orderId = '',
  orderCode = '',
  productName = '',
  orderDate = '',
  catalogCost = null,
  catalogFrom = '',
  manualCost = 0,
  actor = 'کاربر',
  accDataOverride = null,
} = {}) {
  if (catalogCost === null || catalogCost === undefined || !Number.isFinite(Number(catalogCost))) return null;
  const catVal = Money.roundMoney(catalogCost);
  const manVal = Money.roundMoney(manualCost);
  if (catVal === manVal) return null;
  const accData = accDataOverride || accRepo.getData();
  const delta = manVal - catVal;
  const deltaPct = catVal > 0 ? Math.round((delta / catVal) * 100) : null;
  persistAccData(accData, {
    by: cleanText(actor || 'کاربر', 60),
    action: 'cost_override',
    entity: 'orderFin',
    entityId: cleanText(orderId || orderCode || '', 80),
    before: { product: cleanText(productName, 120), orderDate: cleanText(orderDate, 20), catalogCost: catVal, catalogFrom: cleanText(catalogFrom, 20) },
    after: { orderCode: cleanText(orderCode, 40), manualCost: manVal, delta, deltaPct },
  });
  return { catalogCost: catVal, manualCost: manVal, delta, deltaPct };
}

/** افزودن ردیف جدید به تاریخچه قیمت خرید (carry-forward) */
export function addCostHistoryEntry(itemOrKey, { cost, from = '', note = '', actor = 'کاربر', accDataOverride = null, skipPersist = false } = {}) {
  const check = validatePriceInput(cost, { required: true, allowZero: false });
  if (!check.ok) throw new Error(check.error);

  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const key = typeof itemOrKey === 'string' ? itemOrKey : itemOrKey?.key || itemOrKey?.id;
  let idx = catalog.findIndex((x) => x.id === key || x.key === key);

  if (idx < 0) {
    const inferredName = typeof itemOrKey === 'object' && itemOrKey?.name
      ? itemOrKey.name
      : String(key || '').replace(/^(model|code|generic|bag):/, '');
    const created = upsertCatalogItem({
      key: String(key || '').includes(':') ? key : `model:${normalizeProductText(inferredName)}`,
      name: inferredName || 'محصول جدید',
      category: typeof itemOrKey === 'object' ? itemOrKey.category : 'کفش',
      code: typeof itemOrKey === 'object' ? itemOrKey.code : '',
      supplier: typeof itemOrKey === 'object' ? itemOrKey.supplier : '',
    }, { actor, accDataOverride: accData });
    idx = catalog.findIndex((x) => x.id === created.id);
  }

  const target = catalog[idx];
  const fromNorm = normalizeJalaliDate(from) || normalizeJalaliDate(toJalaliISO());
  const before = JSON.parse(JSON.stringify({ costHistory: target.costHistory }));
  const prevAtDate = resolveCatalogCostAtDate(target, fromNorm);
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';

  const nextEntry = {
    from: fromNorm,
    cost: check.value,
    by: safeActor,
    note: cleanText(note || '', 240),
    at: Date.now(),
  };

  const hist = Array.isArray(target.costHistory) ? [...target.costHistory] : [];
  const sameDateIdx = hist.findIndex((h) => normalizeJalaliDate(h.from) === fromNorm);
  if (sameDateIdx >= 0) hist[sameDateIdx] = nextEntry;
  else hist.push(nextEntry);

  target.costHistory = sortHistory(hist);
  target.updatedAt = Date.now();
  target.updatedBy = safeActor;

  if (!skipPersist) {
    persistAccData(accData, {
      by: safeActor,
      action: 'cost_change',
      entity: 'productCatalog',
      entityId: target.id,
      before: { ...before, prevCost: prevAtDate?.cost ?? null, name: target.name },
      after: { from: fromNorm, cost: check.value, name: target.name, note: nextEntry.note },
    });
  }
  return { item: target, entry: nextEntry, prev: prevAtDate };
}

/** افزودن ردیف جدید به تاریخچه قیمت فروش */
export function addPriceHistoryEntry(itemOrKey, { price, from = '', note = '', actor = 'کاربر', accDataOverride = null, skipPersist = false } = {}) {
  const check = validatePriceInput(price, { required: true, allowZero: false });
  if (!check.ok) throw new Error(check.error);

  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const key = typeof itemOrKey === 'string' ? itemOrKey : itemOrKey?.key || itemOrKey?.id;
  const idx = catalog.findIndex((x) => x.id === key || x.key === key);
  if (idx < 0) throw new Error('محصول در کاتالوگ پیدا نشد.');

  const target = catalog[idx];
  const fromNorm = normalizeJalaliDate(from) || normalizeJalaliDate(toJalaliISO());
  const prevAtDate = resolveCatalogPriceAtDate(target, fromNorm);
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  const hist = Array.isArray(target.priceHistory) ? [...target.priceHistory] : [];
  const nextEntry = { from: fromNorm, price: check.value, by: safeActor, note: cleanText(note || '', 240), at: Date.now() };
  const sameIdx = hist.findIndex((h) => normalizeJalaliDate(h.from) === fromNorm);
  if (sameIdx >= 0) hist[sameIdx] = nextEntry;
  else hist.push(nextEntry);

  target.priceHistory = sortHistory(hist);
  target.updatedAt = Date.now();
  target.updatedBy = safeActor;

  if (!skipPersist) {
    persistAccData(accData, {
      by: safeActor,
      action: 'price_change',
      entity: 'productCatalog',
      entityId: target.id,
      before: { name: target.name, prevPrice: prevAtDate?.price ?? null },
      after: { from: fromNorm, price: check.value, name: target.name },
    });
  }
  return { item: target, entry: nextEntry, prev: prevAtDate };
}

/** ادغام چند محصول/نام در یک محصول هدف (نام‌های دیگر می‌شوند aliases) */
export function mergeCatalogItems(targetKeyOrName, sourceKeysOrNames, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const tKey = cleanText(targetKeyOrName || '', 140);
  if (!tKey) throw new Error('محصول مقصد نامعتبر است.');

  let target = catalog.find((x) => x.id === tKey || x.key === tKey);
  if (!target) {
    const cleanName = tKey.replace(/^(model|code|generic|bag):/, '');
    target = upsertCatalogItem({
      key: tKey.includes(':') ? tKey : `model:${normalizeProductText(cleanName)}`,
      name: cleanName,
    }, { actor, accDataOverride: accData });
  }

  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  const aliasSet = new Set([...(target.aliases || [])]);
  const mergedNames = [];
  for (const rawSrc of sourceKeysOrNames || []) {
    const sKey = cleanText(rawSrc || '', 140);
    if (!sKey || sKey === target.key || sKey === target.id) continue;
    const srcIdx = catalog.findIndex((x) => x.id === sKey || x.key === sKey);
    if (srcIdx >= 0) {
      const src = catalog[srcIdx];
      aliasSet.add(src.name);
      aliasSet.add(src.key);
      for (const a of src.aliases || []) aliasSet.add(a);
      mergedNames.push(src.name);
      src.active = false;
      src.mergedInto = target.key;
      src.updatedAt = Date.now();
      src.updatedBy = safeActor;
    } else {
      const cleanAlias = sKey.replace(/^(model|code|generic|bag):/, '');
      if (cleanAlias) {
        aliasSet.add(cleanAlias);
        mergedNames.push(cleanAlias);
      }
    }
  }

  const beforeAliases = [...(target.aliases || [])];
  target.aliases = [...aliasSet].filter((a) => a && normalizeProductText(a) !== normalizeProductText(target.name));
  target.updatedAt = Date.now();
  target.updatedBy = safeActor;

  persistAccData(accData, {
    by: safeActor,
    action: 'merge',
    entity: 'productCatalog',
    entityId: target.id,
    before: { name: target.name, aliases: beforeAliases },
    after: { name: target.name, merged: mergedNames, aliases: target.aliases },
  });
  return target;
}

/** غیرفعال‌سازی محصول (حذف فیزیکی ممنوع است) */
export function deactivateCatalogItem(idOrKey, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const item = catalog.find((x) => x.id === idOrKey || x.key === idOrKey);
  if (!item) return null;
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  item.active = false;
  item.updatedAt = Date.now();
  item.updatedBy = safeActor;
  persistAccData(accData, {
    by: safeActor,
    action: 'deactivate',
    entity: 'productCatalog',
    entityId: item.id,
    before: { name: item.name, active: true },
    after: { name: item.name, active: false },
  });
  return item;
}

function normalizeBulkOptions(arg1, arg2, arg3, arg4) {
  if (arg1 && typeof arg1 === 'object' && !Array.isArray(arg1)) {
    const scope = ['supplier', 'category', 'selected'].includes(arg1.scope) ? arg1.scope : 'supplier';
    const target = ['cost', 'price', 'both'].includes(arg1.target) ? arg1.target : 'cost';
    const mode = ['pct', 'fixed'].includes(arg1.mode) ? arg1.mode : 'pct';
    const val = Number(arg1.value ?? arg1.pct);
    return {
      scope,
      supplier: cleanText(arg1.supplier || '', 80),
      category: cleanText(arg1.category || '', 60),
      productIds: Array.isArray(arg1.productIds) ? arg1.productIds.map((x) => String(x)).filter(Boolean) : [],
      target,
      mode,
      value: val,
      fromDate: normalizeJalaliDate(arg1.fromDate || '') || normalizeJalaliDate(toJalaliISO()),
      note: cleanText(arg1.note || '', 240),
      actor: cleanText(arg1.actor || arg4?.actor || 'کاربر', 60) || 'کاربر',
      accDataOverride: arg1.accDataOverride || arg4?.accDataOverride || null,
    };
  }
  return {
    scope: 'supplier',
    supplier: cleanText(arg1 || '', 80),
    category: '',
    productIds: [],
    target: 'cost',
    mode: 'pct',
    value: Number(arg2),
    fromDate: normalizeJalaliDate(arg3 || '') || normalizeJalaliDate(toJalaliISO()),
    note: cleanText(arg4?.note || '', 240),
    actor: cleanText(arg4?.actor || 'کاربر', 60) || 'کاربر',
    accDataOverride: arg4?.accDataOverride || null,
  };
}

function computeBulkAdjustedValue(prevVal, mode, value) {
  if (mode === 'fixed') {
    const delta = Money.roundMoney(value);
    return Math.max(1, Money.roundMoney(prevVal + delta));
  }
  return Math.max(1, Money.roundMoney(prevVal * (1 + value / 100)));
}

/**
 * پیش‌نمایش تغییر گروهی تعمیم‌یافته:
 * - امضای جدید: previewBulkSupplierCostPct({ scope, supplier, category, productIds, target, mode, value, fromDate, accDataOverride })
 * - امضای قبلی: previewBulkSupplierCostPct(supplierName, pct, fromDate, accDataOverride)
 */
export function previewBulkSupplierCostPct(arg1, arg2 = 0, arg3 = '', arg4 = null) {
  const isObj = Boolean(arg1 && typeof arg1 === 'object' && !Array.isArray(arg1));
  const opts = isObj
    ? normalizeBulkOptions(arg1)
    : normalizeBulkOptions(arg1, arg2, arg3, { accDataOverride: arg4 });

  if (!Number.isFinite(opts.value) || opts.value === 0) return [];
  if (opts.mode === 'pct' && opts.value <= -100) return [];

  const catalog = loadCatalog(opts.accDataOverride);
  const normSup = normalizeProductText(opts.supplier);
  const normCat = normalizeProductText(opts.category);
  const idSet = new Set(opts.productIds);

  if (opts.scope === 'supplier' && !normSup) return [];
  if (opts.scope === 'category' && !normCat) return [];
  if (opts.scope === 'selected' && idSet.size === 0) return [];

  const rows = [];
  for (const item of catalog) {
    if (!item || item.active === false) continue;
    if (opts.scope === 'supplier' && normalizeProductText(item.supplier || '') !== normSup) continue;
    if (opts.scope === 'category' && normalizeProductText(item.category || '') !== normCat) continue;
    if (opts.scope === 'selected' && !idSet.has(item.id) && !idSet.has(item.key)) continue;

    let prevCost = null;
    let prevFrom = '';
    let nextCost = null;
    let deltaPct = null;
    if (opts.target === 'cost' || opts.target === 'both') {
      const c = resolveCatalogCostAtDate(item, opts.fromDate);
      if (c && c.cost > 0) {
        prevCost = c.cost;
        prevFrom = c.from;
        nextCost = computeBulkAdjustedValue(c.cost, opts.mode, opts.value);
        deltaPct = Math.round(((nextCost - c.cost) / c.cost) * 100);
      }
    }

    let prevPrice = null;
    let prevPriceFrom = '';
    let nextPrice = null;
    let priceDeltaPct = null;
    if (opts.target === 'price' || opts.target === 'both') {
      const p = resolveCatalogPriceAtDate(item, opts.fromDate);
      if (p && p.price > 0) {
        prevPrice = p.price;
        prevPriceFrom = p.from;
        nextPrice = computeBulkAdjustedValue(p.price, opts.mode, opts.value);
        priceDeltaPct = Math.round(((nextPrice - p.price) / p.price) * 100);
      }
    }

    if (nextCost === null && nextPrice === null) continue;
    rows.push({
      id: item.id,
      key: item.key,
      name: item.name,
      category: item.category || '',
      supplier: item.supplier || '',
      prevCost,
      prevFrom,
      nextCost,
      deltaPct,
      prevPrice,
      prevPriceFrom,
      nextPrice,
      priceDeltaPct,
      from: opts.fromDate,
    });
  }
  return rows;
}

/**
 * اعمال تغییر گروهی تعمیم‌یافته با ذخیره وضعیت قبلی در audit برای Undo
 * - امضای جدید: applyBulkSupplierCostPct({ scope, supplier, category, productIds, target, mode, value, fromDate, note, actor, accDataOverride })
 * - امضای قبلی: applyBulkSupplierCostPct(supplierName, pct, fromDate, { actor, note, accDataOverride })
 */
export function applyBulkSupplierCostPct(arg1, arg2 = 0, arg3 = '', arg4 = {}) {
  const opts = normalizeBulkOptions(arg1, arg2, arg3, arg4);
  const accData = opts.accDataOverride || accRepo.getData();
  const preview = previewBulkSupplierCostPct({ ...opts, accDataOverride: accData });
  if (!preview.length) return { count: 0, rows: [] };

  const catalog = loadCatalog(accData);
  const beforeSnapshots = [];
  const valTxt = opts.mode === 'pct'
    ? `${opts.value > 0 ? '+' : ''}${opts.value}٪`
    : `${opts.value > 0 ? '+' : ''}${Money.roundMoney(opts.value)} تومان`;
  const scopeLabel = opts.scope === 'supplier' ? opts.supplier : opts.scope === 'category' ? `دسته ${opts.category}` : `${preview.length} محصول منتخب`;
  const defaultNote = opts.note || `تغییر گروهی ${scopeLabel} (${valTxt})`;

  for (const row of preview) {
    const item = catalog.find((x) => x.id === row.id);
    if (!item) continue;
    beforeSnapshots.push({
      id: item.id,
      name: item.name,
      costHistory: JSON.parse(JSON.stringify(item.costHistory || [])),
      priceHistory: JSON.parse(JSON.stringify(item.priceHistory || [])),
    });
    if (row.nextCost !== null) {
      addCostHistoryEntry(item.id, { cost: row.nextCost, from: row.from, note: defaultNote, actor: opts.actor, accDataOverride: accData, skipPersist: true });
    }
    if (row.nextPrice !== null) {
      addPriceHistoryEntry(item.id, { price: row.nextPrice, from: row.from, note: defaultNote, actor: opts.actor, accDataOverride: accData, skipPersist: true });
    }
  }

  persistAccData(accData, {
    by: opts.actor,
    action: 'bulk_price_update',
    entity: 'productCatalog',
    entityId: `bulk_${Date.now().toString(36)}`,
    before: { items: beforeSnapshots },
    after: {
      scope: opts.scope,
      supplier: opts.supplier,
      category: opts.category,
      target: opts.target,
      mode: opts.mode,
      value: opts.value,
      fromDate: opts.fromDate,
      count: beforeSnapshots.length,
      summary: defaultNote,
    },
  });
  return { count: beforeSnapshots.length, rows: preview };
}

/** بررسی وجود آخرین تغییر گروهی قابل بازگردانی (Undo) */
export function getLastBulkUpdateInfo(accDataOverride = null) {
  const accData = accDataOverride || accRepo.getData();
  const audit = Array.isArray(accData?.audit) ? accData.audit : [];
  const lastBulk = audit.find((e) => e && (e.action === 'bulk_price_update' || e.action === 'bulk_price_undo'));
  if (!lastBulk || lastBulk.action !== 'bulk_price_update') return null;
  if (!Array.isArray(lastBulk.before?.items) || !lastBulk.before.items.length) return null;
  return {
    auditId: lastBulk.id,
    at: lastBulk.at,
    by: lastBulk.by,
    count: lastBulk.before.items.length,
    summary: lastBulk.after?.summary || 'آخرین تغییر گروهی قیمت',
    items: lastBulk.before.items,
  };
}

/** برگشت (Undo) آخرین تغییر گروهی قیمت به وضعیت قبلی با ثبت لاگ */
export function undoLastBulkUpdate({ actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const info = getLastBulkUpdateInfo(accData);
  if (!info) return { ok: false, count: 0, error: 'تغییر گروهی قابل برگشتی وجود ندارد.' };

  const catalog = loadCatalog(accData);
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  let restored = 0;
  for (const snap of info.items) {
    const item = catalog.find((x) => x.id === snap.id);
    if (!item) continue;
    item.costHistory = Array.isArray(snap.costHistory) ? JSON.parse(JSON.stringify(snap.costHistory)) : [];
    item.priceHistory = Array.isArray(snap.priceHistory) ? JSON.parse(JSON.stringify(snap.priceHistory)) : [];
    item.updatedAt = Date.now();
    item.updatedBy = safeActor;
    restored += 1;
  }

  persistAccData(accData, {
    by: safeActor,
    action: 'bulk_price_undo',
    entity: 'productCatalog',
    entityId: info.auditId,
    before: { summary: info.summary, count: info.count },
    after: { restored },
  });
  return { ok: true, count: restored, summary: info.summary };
}

/** پیشنهاد خودکار کاتالوگ اولیه از سفارش‌ها (فقط پیش‌نمایش، بدون نوشتن خودکار) */
export function buildInitialCatalogSuggestions(orders, { colorsList = [], existingCatalog = [] } = {}) {
  const existingKeys = new Set((existingCatalog || []).filter((x) => x && x.active !== false).map((x) => x.key));
  const counts = new Map();
  for (const o of orders || []) {
    if (!o || o.archived || !o.product) continue;
    const p = parseProduct(o.product, { colorsList, catalog: existingCatalog });
    if (p.kind === 'generic' || p.kind === 'unknown') continue;
    if (existingKeys.has(p.key)) continue;
    const cur = counts.get(p.key) || {
      key: p.key,
      name: p.displayName,
      code: p.code || '',
      category: p.category || 'کفش',
      supplier: o.supplier || '',
      count: 0,
    };
    cur.count += 1;
    if (!cur.supplier && o.supplier) cur.supplier = o.supplier;
    counts.set(p.key, cur);
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count);
}

/**
 * ورود کاتالوگ اولیه از فایل JSON (مثل Emperor_productCatalog_seed.json):
 * - با key موجود تکراری ایجاد نمی‌کند
 * - costHistory عمداً خالی می‌ماند تا قیمت خرید نامشخص حدس زده نشود
 * - از syncProductVariants برای تولید خودکار بارکد تنوع‌ها استفاده می‌کند
 * - در audit ثبت می‌شود
 */
export function importCatalogSeed(seedItems, { actor = 'کاربر', accDataOverride = null } = {}) {
  if (!Array.isArray(seedItems)) {
    throw new Error('فرمت فایل کاتالوگ نامعتبر است (باید آرایه‌ی JSON باشد).');
  }
  const accData = accDataOverride || accRepo.getData();
  const catalog = Array.isArray(accData.productCatalog) ? [...accData.productCatalog] : [];
  const existingKeys = new Set(catalog.map((x) => x?.key).filter(Boolean));
  let added = 0;
  let skipped = 0;
  const now = Date.now();

  for (const raw of seedItems) {
    if (!raw || typeof raw !== 'object') {
      skipped += 1;
      continue;
    }
    const key = cleanText(raw.key || '', 120);
    const name = cleanText(raw.name || '', 120);
    const rawId = cleanText(raw.id || '', 80);
    const rawVariantConfig = raw.variantConfig && typeof raw.variantConfig === 'object' ? raw.variantConfig : undefined;
    if (
      !key ||
      !name ||
      existingKeys.has(key) ||
      hasUnsafeSeedKey(key) ||
      hasUnsafeSeedKey(rawId) ||
      hasUnsafeOwnKeysDeep(rawVariantConfig)
    ) {
      skipped += 1;
      continue;
    }
    existingKeys.add(key);
    const safeActor = cleanText(actor, 60);
    const priceHistory = Array.isArray(raw.priceHistory)
      ? raw.priceHistory
          .map((p) => {
            if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
            if (p.price === '' || p.price === null || p.price === undefined) return null;
            const numPrice = Number(p.price);
            if (!Number.isFinite(numPrice) || numPrice < 0) return null;
            const normFrom = normalizeJalaliDate(p.from || '');
            if (!normFrom || !/^\d{4}\/\d{2}\/\d{2}$/.test(normFrom)) return null;
            return {
              price: Math.round(numPrice),
              from: normFrom,
              note: cleanText(p.note || '', 200),
              by: cleanText(p.by || safeActor, 60),
            };
          })
          .filter(Boolean)
      : [];
    const item = {
      id: rawId || `cat_${now.toString(36)}_${added}_${Math.random().toString(36).slice(2, 6)}`,
      key,
      name,
      aliases: Array.isArray(raw.aliases) ? raw.aliases.map((a) => cleanText(a, 100)).filter(Boolean) : [],
      category: cleanText(raw.category || 'کفش', 60),
      code: cleanText(raw.code || '', 40),
      supplier: cleanText(raw.supplier || '', 100),
      note: cleanText(raw.note || '', 300),
      active: raw.active !== false,
      costHistory: [], // عمداً خالی — قیمت خرید حدس زده نمی‌شود
      priceHistory,
      variantConfig: rawVariantConfig,
      variants: [],
      createdAt: now,
      updatedAt: now,
      updatedBy: safeActor,
    };
    ensureProductVariantDefaults(item);
    if (item.variantConfig) {
      try {
        syncProductVariants(catalog, item, item.variantConfig);
      } catch {
        // در صورت ناقص بودن variantConfig، آیتم بدون تنوع ذخیره می‌شود
      }
    }
    catalog.push(item);
    added += 1;
  }

  accData.productCatalog = catalog;
  persistAccData(accData, {
    by: actor,
    action: 'import_seed',
    entity: 'productCatalog',
    entityId: 'seed',
    before: { count: catalog.length - added },
    after: { added, skipped, total: catalog.length },
  });
  return { added, skipped, total: catalog.length };
}

