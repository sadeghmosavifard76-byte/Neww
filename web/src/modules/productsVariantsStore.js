/**
 * توابع ذخیره و لاگ ممیزی (Audit) مرحله B — تنوع، موجودی، بارکد یکتا و تنظیمات منبع تأمین‌کننده
 * تمام داده‌ها صرفاً در accData.productCatalog ذخیره می‌شوند (بدون کلید سطح‌بالای جدید).
 */
import { cleanText } from '../core/security.js';
import { accRepo } from '../core/accountingEngine.js';
import { loadCatalog, persistAccData } from './productsCatalog.js';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  PRODUCT_SOURCES,
  ensureProductVariantDefaults,
  syncProductVariants,
  validateUniqueBarcode,
  parseStockInt,
} from './productsVariants.js';

function findCatalogItem(catalog, itemId) {
  return (catalog || []).find((x) => x && (x.id === itemId || x.key === itemId)) || null;
}

/** ذخیره پیکربندی تنوع محصول و تولید/همگام‌سازی ترکیب‌ها با حفظ موجودی و بارکد قبلی */
export function updateProductVariantConfig(itemId, config, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const item = findCatalogItem(catalog, itemId);
  if (!item) throw new Error('محصول در کاتالوگ پیدا نشد.');

  ensureProductVariantDefaults(item);
  const before = {
    variantConfig: JSON.parse(JSON.stringify(item.variantConfig)),
    variantsCount: item.variants.length,
  };
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  const res = syncProductVariants(catalog, item, config);

  if (config?.lowStockThreshold !== undefined) {
    const thrCheck = parseStockInt(config.lowStockThreshold);
    if (!thrCheck.ok || thrCheck.value < 0) {
      throw new Error('آستانه هشدار کمبود باید عدد صحیح نامنفی باشد.');
    }
    item.lowStockThreshold = thrCheck.value;
  }

  item.updatedAt = Date.now();
  item.updatedBy = safeActor;

  persistAccData(accData, {
    by: safeActor,
    action: 'variants_update',
    entity: 'productCatalog',
    entityId: item.id,
    before,
    after: {
      variantConfig: res.variantConfig,
      variantsCount: res.variants.length,
      lowStockThreshold: item.lowStockThreshold,
    },
  });
  return item;
}

/** تغییر موجودی یک ترکیب (موجودی منفی مسدود می‌شود مگر کاربر صریحاً تأیید کند) */
export function adjustVariantStock(itemId, variantId, {
  nextStock = undefined,
  delta = undefined,
  allowNegative = false,
  note = '',
  actor = 'کاربر',
  accDataOverride = null,
} = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const item = findCatalogItem(catalog, itemId);
  if (!item) return { ok: false, error: 'محصول در کاتالوگ پیدا نشد.' };

  ensureProductVariantDefaults(item);
  const variant = item.variants.find((v) => v && v.id === variantId);
  if (!variant) return { ok: false, error: 'ترکیب تنوع مورد نظر پیدا نشد.' };

  const prevStock = Number.isInteger(variant.stock) ? variant.stock : 0;
  let computed = prevStock;

  if (nextStock !== undefined) {
    const parsed = parseStockInt(nextStock);
    if (!parsed.ok) return parsed;
    computed = parsed.value;
  } else if (delta !== undefined) {
    const parsedDelta = parseStockInt(delta);
    if (!parsedDelta.ok) return parsedDelta;
    computed = prevStock + parsedDelta.value;
  }

  if (computed < 0 && !allowNegative) {
    return {
      ok: false,
      needsConfirmNegative: true,
      nextStock: computed,
      error: 'موجودی نمی‌تواند منفی شود. برای ثبت موجودی منفی باید تأیید صریح بدهید.',
    };
  }

  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  variant.stock = computed;
  item.updatedAt = Date.now();
  item.updatedBy = safeActor;

  const threshold = Number.isInteger(item.lowStockThreshold) ? item.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD;
  persistAccData(accData, {
    by: safeActor,
    action: 'stock_adjust',
    entity: 'productCatalog',
    entityId: item.id,
    before: { variantId: variant.id, label: variant.label, stock: prevStock },
    after: {
      variantId: variant.id,
      label: variant.label,
      stock: computed,
      delta: computed - prevStock,
      allowNegative: Boolean(allowNegative && computed < 0),
      note: cleanText(note || '', 160),
    },
  });

  return {
    ok: true,
    variant,
    prevStock,
    stock: computed,
    lowStock: computed <= threshold,
    threshold,
  };
}

/** ویرایش بارکد یک تنوع با بررسی یکتا بودن در کل کاتالوگ و ثبت در لاگ ممیزی */
export function updateVariantBarcode(itemId, variantId, rawBarcode, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const item = findCatalogItem(catalog, itemId);
  if (!item) return { ok: false, error: 'محصول در کاتالوگ پیدا نشد.' };

  ensureProductVariantDefaults(item);
  const variant = item.variants.find((v) => v && v.id === variantId);
  if (!variant) return { ok: false, error: 'ترکیب تنوع مورد نظر پیدا نشد.' };

  const check = validateUniqueBarcode(catalog, rawBarcode, {
    excludeItemId: item.id,
    excludeVariantId: variant.id,
  });
  if (!check.ok) return check;

  const prevBarcode = variant.barcode || '';
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  variant.barcode = check.barcode;
  item.updatedAt = Date.now();
  item.updatedBy = safeActor;

  persistAccData(accData, {
    by: safeActor,
    action: 'barcode_update',
    entity: 'productCatalog',
    entityId: item.id,
    before: { variantId: variant.id, label: variant.label, barcode: prevBarcode },
    after: { variantId: variant.id, label: variant.label, barcode: check.barcode },
  });

  return { ok: true, barcode: check.barcode, variant };
}

/** به‌روزرسانی منبع محصول (manual/linked با فیلدهای آماده) و آستانه هشدار موجودی */
export function updateProductSourceSettings(itemId, {
  source = 'manual',
  supplierRef = '',
  externalId = '',
  lowStockThreshold = undefined,
} = {}, { actor = 'کاربر', accDataOverride = null } = {}) {
  const accData = accDataOverride || accRepo.getData();
  const catalog = loadCatalog(accData);
  const item = findCatalogItem(catalog, itemId);
  if (!item) return { ok: false, error: 'محصول در کاتالوگ پیدا نشد.' };

  ensureProductVariantDefaults(item);
  const safeSource = PRODUCT_SOURCES.includes(source) ? source : 'manual';
  const before = {
    source: item.source,
    supplierRef: item.supplierRef,
    externalId: item.externalId,
    lowStockThreshold: item.lowStockThreshold,
  };

  if (lowStockThreshold !== undefined) {
    const thr = parseStockInt(lowStockThreshold);
    if (!thr.ok || thr.value < 0) {
      return { ok: false, error: 'آستانه هشدار کمبود باید عدد صحیح نامنفی باشد.' };
    }
    item.lowStockThreshold = thr.value;
  }

  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  item.source = safeSource;
  item.supplierRef = cleanText(supplierRef || '', 80);
  item.externalId = cleanText(externalId || '', 80);
  item.updatedAt = Date.now();
  item.updatedBy = safeActor;

  persistAccData(accData, {
    by: safeActor,
    action: 'source_update',
    entity: 'productCatalog',
    entityId: item.id,
    before,
    after: {
      source: item.source,
      supplierRef: item.supplierRef,
      externalId: item.externalId,
      lowStockThreshold: item.lowStockThreshold,
    },
  });

  return { ok: true, item };
}
