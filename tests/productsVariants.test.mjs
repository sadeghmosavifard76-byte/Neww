import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_COLORS,
  DEFAULT_SIZES,
  DEFAULT_LOW_STOCK_THRESHOLD,
  supplierPanelAdapter,
  ensureProductVariantDefaults,
  buildVariantCombinations,
  syncProductVariants,
  generateUniqueBarcode,
  validateUniqueBarcode,
  getTotalProductStock,
  getLowStockVariants,
  matchesProductSearch,
} from '../web/src/modules/productsVariants.js';
import {
  upsertCatalogItem,
  migrateCatalogItems,
} from '../web/src/modules/productsCatalog.js';
import {
  updateProductVariantConfig,
  adjustVariantStock,
  updateVariantBarcode,
  updateProductSourceSettings,
} from '../web/src/modules/productsVariantsStore.js';
import { filterPublicProductCatalog } from '../server/permissions.mjs';
import { renderProductsView, resetProductsUiState } from '../web/src/modules/products.js';

function makeAccData() {
  return {
    settings: { pct: { card: 0, cash: 0, snap: 1100, torob: 700, digi: 800, other: 0 } },
    orderFin: {},
    suppliers: [],
    platformConfigs: [],
    platformSales: [],
    audit: [],
    productCatalog: [],
  };
}

test('Stage B: defaults, safe migration, and all 5 variant modes (none/color/size/both/custom)', () => {
  assert.ok(DEFAULT_COLORS.includes('مشکی'));
  assert.deepEqual(DEFAULT_SIZES, ['34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46']);

  const legacy = { id: 'p_old', key: 'model:قدیمی', name: 'قدیمی' };
  migrateCatalogItems([legacy]);
  assert.equal(legacy.variantConfig.mode, 'none');
  assert.deepEqual(legacy.variants, []);
  assert.equal(legacy.lowStockThreshold, DEFAULT_LOW_STOCK_THRESHOLD);
  assert.equal(legacy.source, 'manual');
  assert.equal(legacy.supplierRef, '');
  assert.equal(legacy.externalId, '');
  assert.equal(legacy.lastSyncAt, null);

  assert.equal(buildVariantCombinations({ mode: 'none' }).length, 1);
  assert.equal(buildVariantCombinations({ mode: 'color', colors: ['مشکی', 'عسلی'] }).length, 2);
  assert.equal(buildVariantCombinations({ mode: 'size', sizes: ['38', '39', '40'] }).length, 3);
  assert.equal(buildVariantCombinations({ mode: 'both', colors: ['مشکی', 'طوسی'], sizes: ['38', '39'] }).length, 4);
  const custom = buildVariantCombinations({ mode: 'custom', customLabel: 'بند', customValues: ['کوتاه', 'بلند'] });
  assert.equal(custom.length, 2);
  assert.equal(custom[0].label, 'بند: کوتاه');
});

test('Stage B: sync preserves existing stock/barcode and generates unique barcodes for new variants', () => {
  const accData = makeAccData();
  const item = upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو', code: 'BF10' }, { actor: 'مدیر', accDataOverride: accData });

  updateProductVariantConfig(item.id, {
    mode: 'both',
    colors: ['مشکی'],
    sizes: ['38', '39'],
  }, { actor: 'مدیر', accDataOverride: accData });

  assert.equal(item.variants.length, 2);
  const v38 = item.variants.find((v) => v.size === '38');
  const v39 = item.variants.find((v) => v.size === '39');
  assert.ok(v38.barcode && v39.barcode);
  assert.notEqual(v38.barcode, v39.barcode);

  // Set stock on 38
  const stockRes = adjustVariantStock(item.id, v38.id, { nextStock: 7, actor: 'مدیر', accDataOverride: accData });
  assert.equal(stockRes.ok, true);
  assert.equal(stockRes.lowStock, false);

  // Add size 40 — stock and barcode for 38 must stay intact
  const oldBc38 = v38.barcode;
  updateProductVariantConfig(item.id, {
    mode: 'both',
    colors: ['مشکی'],
    sizes: ['38', '39', '40'],
  }, { actor: 'مدیر', accDataOverride: accData });

  assert.equal(item.variants.length, 3);
  const v38After = item.variants.find((v) => v.size === '38');
  const v40 = item.variants.find((v) => v.size === '40');
  assert.equal(v38After.stock, 7);
  assert.equal(v38After.barcode, oldBc38);
  assert.ok(v40.barcode && v40.barcode !== oldBc38);
  assert.equal(getTotalProductStock(item), 7);
});

test('Stage B: negative stock blocked unless explicitly confirmed, low-stock alert, and audit logs', () => {
  const accData = makeAccData();
  const item = upsertCatalogItem({ key: 'model:اکو', name: 'اکو' }, { actor: 'مدیر', accDataOverride: accData });
  updateProductVariantConfig(item.id, { mode: 'color', colors: ['مشکی'], lowStockThreshold: 3 }, { actor: 'مدیر', accDataOverride: accData });
  const v = item.variants[0];

  adjustVariantStock(item.id, v.id, { nextStock: 2, actor: 'مدیر', accDataOverride: accData });
  const alerts = getLowStockVariants(accData.productCatalog);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].stock, 2);

  // Block negative stock by default
  const blocked = adjustVariantStock(item.id, v.id, { delta: -5, allowNegative: false, actor: 'مدیر', accDataOverride: accData });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsConfirmNegative, true);
  assert.equal(v.stock, 2);

  // Allow negative when explicitly confirmed
  const confirmed = adjustVariantStock(item.id, v.id, { delta: -5, allowNegative: true, note: 'پیش‌فروش', actor: 'مدیر', accDataOverride: accData });
  assert.equal(confirmed.ok, true);
  assert.equal(v.stock, -3);

  // Audit entries recorded
  const actions = accData.audit.map((a) => a.action);
  assert.ok(actions.includes('variants_update'));
  assert.ok(actions.includes('stock_adjust'));
});

test('Stage B: unique barcode check across products/variants and normalized Persian/barcode search', () => {
  const accData = makeAccData();
  const p1 = upsertCatalogItem({ key: 'model:رونیا', name: 'رونیا', code: 'RN1', supplier: 'همراه چرم' }, { actor: 'مدیر', accDataOverride: accData });
  const p2 = upsertCatalogItem({ key: 'model:صبا', name: 'صبا', code: 'SB2' }, { actor: 'مدیر', accDataOverride: accData });
  updateProductVariantConfig(p1.id, { mode: 'color', colors: ['مشکی'] }, { actor: 'مدیر', accDataOverride: accData });
  updateProductVariantConfig(p2.id, { mode: 'color', colors: ['عسلی'] }, { actor: 'مدیر', accDataOverride: accData });

  const bc1 = p1.variants[0].barcode;
  const dup = updateVariantBarcode(p2.id, p2.variants[0].id, bc1, { actor: 'مدیر', accDataOverride: accData });
  assert.equal(dup.ok, false);
  assert.ok(dup.error.includes('قبلاً'));

  const okEdit = updateVariantBarcode(p2.id, p2.variants[0].id, '  sb-9901  ', { actor: 'مدیر', accDataOverride: accData });
  assert.equal(okEdit.ok, true);
  assert.equal(okEdit.barcode, 'SB-9901');

  const chk = validateUniqueBarcode(accData.productCatalog, 'sb-9901', { excludeItemId: p2.id, excludeVariantId: p2.variants[0].id });
  assert.equal(chk.ok, true);
  const autoBc = generateUniqueBarcode(accData.productCatalog, p2, 1);
  assert.ok(autoBc.startsWith('EMP-'));

  assert.equal(matchesProductSearch({ name: 'صبا', code: 'SB2', category: 'کفش' }, p2, 'sb-9901'), true);
  assert.equal(matchesProductSearch({ name: 'رونیا', code: 'RN1', category: 'کفش' }, p1, 'رونيا'), true);
  assert.equal(matchesProductSearch({ name: 'رونیا', code: 'RN1', category: 'کفش' }, p1, 'مشكي'), true);
  assert.equal(matchesProductSearch({ name: 'صبا', code: 'SB2', category: 'کفش' }, p2, 'رونیا'), false);
});

test('Stage B: supplier adapter stub has zero network calls and public projection hides private fields', () => {
  assert.equal(supplierPanelAdapter.canSync, false);
  assert.equal(supplierPanelAdapter.statusLabel, 'اتصال به پنل تأمین‌کننده (به‌زودی)');
  const stubRes = supplierPanelAdapter.fetchProduct();
  assert.equal(stubRes.ok, false);
  assert.equal(stubRes.stub, true);

  const accData = makeAccData();
  const p = upsertCatalogItem({ key: 'model:تست', name: 'تست منبع' }, { actor: 'مدیر', accDataOverride: accData });
  ensureProductVariantDefaults(p);
  const upd = updateProductSourceSettings(p.id, {
    source: 'linked',
    supplierRef: 'sup-77',
    externalId: 'ext-88',
    lowStockThreshold: 5,
  }, { actor: 'مدیر', accDataOverride: accData });
  assert.equal(upd.ok, true);
  assert.equal(p.source, 'linked');
  assert.equal(p.supplierRef, 'sup-77');
  assert.equal(p.externalId, 'ext-88');
  assert.equal(p.lowStockThreshold, 5);

  const pub = filterPublicProductCatalog([p]);
  assert.equal('supplierRef' in pub[0], false);
  assert.equal('externalId' in pub[0], false);
  assert.equal('lastSyncAt' in pub[0], false);
  assert.equal('variants' in pub[0], false);
});

test('Stage B: renderProductsView list tab renders cleanly without ReferenceError', () => {
  resetProductsUiState();
  const root = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const ctx = {
    store: {
      getState: () => ({
        orders: [
          { id: 'o1', date: '1405/08/01', product: 'بوفالو مشکی 38', amount: 650000, status: 'delivered', paymentMethod: 'card' },
        ],
        lists: { colors: [] },
        settings: { operatorName: 'مدیر' },
        rev: 1,
      }),
      getRoleState: () => ({ role: 'admin', isAdmin: true, permissions: ['*'] }),
    },
    actions: {},
  };

  renderProductsView(root, ctx);
  // Also confirm syncProductVariants works cleanly standalone
  const sample = { id: 'sx1', key: 'model:بوفالو', name: 'بوفالو' };
  const built = syncProductVariants([sample], sample, { mode: 'color', colors: ['مشکی'] });
  assert.equal(built.variants.length, 1);
  assert.ok(root.innerHTML.includes('data-prod-tab="stats"'));
});
