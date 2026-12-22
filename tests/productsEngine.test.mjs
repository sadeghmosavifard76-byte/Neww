import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProduct,
  normalizeProductText,
  splitMultiProductText,
  suggestFuzzyMerges,
  suggestModelNames,
  resolveCatalogCostAtDate,
  resolveOrderCatalogAndProfit,
  buildProductStats,
  clearProductStatsCache,
} from '../web/src/modules/productsEngine.js';
import {
  upsertCatalogItem,
  addCostHistoryEntry,
  addPriceHistoryEntry,
  mergeCatalogItems,
  deactivateCatalogItem,
  migrateCatalogItems,
  validateUniqueProductCode,
  resolveCatalogDefaultCostForOrder,
  logCatalogCostOverride,
  previewBulkSupplierCostPct,
  applyBulkSupplierCostPct,
  getLastBulkUpdateInfo,
  undoLastBulkUpdate,
  importCatalogSeed,
} from '../web/src/modules/productsCatalog.js';
import {
  filterPublicProductCatalog,
  sanitizeOrderForRole,
  getAllowedRouteRoles,
} from '../server/permissions.mjs';
import { Calc } from '../web/src/core/accountingEngine.js';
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

test('parseProduct: generic, factory code, model+variants, bag, and Arabic/Persian normalization', () => {
  const g1 = parseProduct('مشکی سایز 38');
  assert.equal(g1.kind, 'generic');
  assert.equal(g1.color, 'مشکی');
  assert.equal(g1.size, '38');
  assert.equal(g1.displayName, 'کفش مشکی سایز ۳۸');
  assert.equal(g1.key, 'generic:کفش');

  const g2 = parseProduct('سایز ۳۹');
  assert.equal(g2.kind, 'generic');
  assert.equal(g2.size, '39');
  assert.equal(g2.displayName, 'کفش سایز ۳۹');

  const c1 = parseProduct('151 f');
  const c2 = parseProduct('151f');
  const c3 = parseProduct('151 F مشکی 38');
  assert.equal(c1.kind, 'code');
  assert.equal(c1.key, 'code:151');
  assert.equal(c1.sellerMark, 'f');
  assert.equal(c2.key, 'code:151');
  assert.equal(c2.sellerMark, 'f');
  assert.equal(c3.key, 'code:151');
  assert.equal(c3.sellerMark, 'f');
  assert.equal(c3.color, 'مشکی');
  assert.equal(c3.size, '38');

  const m1 = parseProduct('بوفالو مشکی 38');
  const m2 = parseProduct('بوفالو مشکی سایز 39');
  assert.equal(m1.kind, 'model');
  assert.equal(m1.key, 'model:بوفالو');
  assert.equal(m2.key, 'model:بوفالو');
  assert.equal(m1.size, '38');
  assert.equal(m2.size, '39');

  const echo = parseProduct('اكو عسلي سايز ۴۰');
  assert.equal(echo.kind, 'model');
  assert.equal(echo.key, 'model:اکو');
  assert.equal(echo.color, 'عسلی');
  assert.equal(echo.size, '40');

  const bag = parseProduct('کیف طوسی');
  assert.equal(bag.kind, 'bag');
  assert.equal(bag.key, 'bag:کیف');
  assert.equal(bag.color, 'طوسی');
  assert.equal(bag.displayName, 'کیف طوسی');

  assert.equal(normalizeProductText('كفش‌ عسلي\u200C ۴۲'), 'کفش عسلی 42');
  assert.deepEqual(splitMultiProductText('بوفالو مشکی 38 + اکو عسلی 40'), ['بوفالو مشکی 38', 'اکو عسلی 40']);
});

test('catalog carry-forward costHistory, merge/aliases, deactivate, bulk supplier update, and audit log', () => {
  const accData = makeAccData();
  const item = upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو', category: 'کفش', supplier: 'همراه چرم' }, { actor: 'تست', accDataOverride: accData });
  assert.equal(item.active, true);

  addCostHistoryEntry(item.id, { cost: 350000, from: '1405/01/01', actor: 'تست', accDataOverride: accData });
  addCostHistoryEntry(item.id, { cost: 400000, from: '1405/03/01', actor: 'تست', accDataOverride: accData });

  assert.equal(resolveCatalogCostAtDate(item, '1404/12/29'), null);
  assert.equal(resolveCatalogCostAtDate(item, '1405/01/15')?.cost, 350000);
  assert.equal(resolveCatalogCostAtDate(item, '1405/02/29')?.cost, 350000);
  assert.equal(resolveCatalogCostAtDate(item, '1405/03/01')?.cost, 400000);
  assert.equal(resolveCatalogCostAtDate(item, '1405/09/10')?.cost, 400000);

  // Merge typo alias
  const typo = upsertCatalogItem({ key: 'model:بوفلو', name: 'بوفلو', category: 'کفش' }, { actor: 'تست', accDataOverride: accData });
  mergeCatalogItems(item.key, [typo.key], { actor: 'تست', accDataOverride: accData });
  assert.equal(typo.active, false);
  const parsedTypo = parseProduct('بوفلو مشکی 39', { catalog: accData.productCatalog });
  assert.equal(parsedTypo.key, 'model:بوفالو');

  // Bulk supplier % preview + apply
  const preview = previewBulkSupplierCostPct('همراه چرم', 10, '1405/04/01', accData);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].prevCost, 400000);
  assert.equal(preview[0].nextCost, 440000);
  const applied = applyBulkSupplierCostPct('همراه چرم', 10, '1405/04/01', { actor: 'تست', accDataOverride: accData });
  assert.equal(applied.count, 1);
  // Historical date remains unchanged!
  assert.equal(resolveCatalogCostAtDate(item, '1405/03/15')?.cost, 400000);
  assert.equal(resolveCatalogCostAtDate(item, '1405/04/01')?.cost, 440000);

  // Deactivate (never delete)
  const extra = upsertCatalogItem({ key: 'model:تستی', name: 'تستی' }, { actor: 'تست', accDataOverride: accData });
  deactivateCatalogItem(extra.id, { actor: 'تست', accDataOverride: accData });
  assert.equal(extra.active, false);
  assert.ok(accData.productCatalog.some((x) => x.id === extra.id));

  // Audit entries recorded
  const actions = accData.audit.map((a) => a.action);
  assert.ok(actions.includes('cost_change'));
  assert.ok(actions.includes('merge'));
  assert.ok(actions.includes('deactivate'));
});

test('order profit precedence: manual override > catalog carry-forward > missing; and reverts cleanly', () => {
  const accData = makeAccData();
  const item = upsertCatalogItem({ key: 'model:اکو', name: 'اکو', category: 'کفش' }, { actor: 'تست', accDataOverride: accData });
  addCostHistoryEntry(item.id, { cost: 300000, from: '1405/01/01', actor: 'تست', accDataOverride: accData });
  addCostHistoryEntry(item.id, { cost: 380000, from: '1405/05/01', actor: 'تست', accDataOverride: accData });

  const oldOrder = { id: 'o-old', date: '1405/02/10', product: 'اکو عسلی 39', amount: 600000, status: 'delivered', paymentMethod: 'card' };
  const newOrder = { id: 'o-new', date: '1405/06/10', product: 'اکو مشکی 40', amount: 650000, status: 'delivered', paymentMethod: 'card' };
  const missingOrder = { id: 'o-miss', date: '1405/06/10', product: 'صبا کرم 38', amount: 500000, status: 'delivered', paymentMethod: 'card' };

  const rOld = resolveOrderCatalogAndProfit(oldOrder, { catalog: accData.productCatalog, accData });
  const rNew = resolveOrderCatalogAndProfit(newOrder, { catalog: accData.productCatalog, accData });
  const rMiss = resolveOrderCatalogAndProfit(missingOrder, { catalog: accData.productCatalog, accData });
  assert.equal(rOld.effectiveCost, 300000);
  assert.equal(rOld.grossProfit, 300000);
  assert.equal(rNew.effectiveCost, 380000);
  assert.equal(rNew.grossProfit, 270000);
  assert.equal(rMiss.costKnown, false);
  assert.equal(rMiss.grossProfit, null);

  // Manual orderFin.buy overrides catalog cost for ONLY that order
  accData.orderFin['o-new'] = { orderId: 'o-new', buy: 420000 };
  const rNewManual = resolveOrderCatalogAndProfit(newOrder, { catalog: accData.productCatalog, accData });
  assert.equal(rNewManual.costSource, 'manual');
  assert.equal(rNewManual.effectiveCost, 420000);
  assert.equal(rNewManual.grossProfit, 230000);

  // Revert back to default catalog cost
  delete accData.orderFin['o-new'];
  const rNewReverted = resolveOrderCatalogAndProfit(newOrder, { catalog: accData.productCatalog, accData });
  assert.equal(rNewReverted.costSource, 'catalog');
  assert.equal(rNewReverted.effectiveCost, 380000);

  // Adding a cost entry from today does NOT alter oldOrder profit
  addCostHistoryEntry(item.id, { cost: 450000, from: '1405/09/01', actor: 'تست', accDataOverride: accData });
  const rOldStill = resolveOrderCatalogAndProfit(oldOrder, { catalog: accData.productCatalog, accData });
  assert.equal(rOldStill.effectiveCost, 300000);
  assert.equal(rOldStill.grossProfit, 300000);
});

test('buildProductStats: reconciliation with accounting net sales, exclusions, pending toggle, suspicious amounts, and fuzzy merges', () => {
  clearProductStatsCache();
  const accData = makeAccData();
  const buffalo = upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو', category: 'کفش' }, { actor: 'تست', accDataOverride: accData });
  addCostHistoryEntry(buffalo.id, { cost: 300000, from: '1405/01/01', actor: 'تست', accDataOverride: accData });
  const echo = upsertCatalogItem({ key: 'model:اکو', name: 'اکو', category: 'کفش' }, { actor: 'تست', accDataOverride: accData });
  addCostHistoryEntry(echo.id, { cost: 400000, from: '1405/01/01', actor: 'تست', accDataOverride: accData });

  const syntheticOrders = [
    { id: '1', date: '1405/08/02', customerName: 'مشتری ۱', phone: '09120000001', product: 'بوفالو مشکی 38', amount: 600000, status: 'delivered', paymentMethod: 'card', seller: 'سارا', supplier: 'همراه چرم', city: 'تهران' },
    { id: '2', date: '1405/08/04', customerName: 'مشتری ۲', phone: '09120000002', product: 'بوفالو عسلی سایز 39', amount: 650000, status: 'shipped', paymentMethod: 'card', seller: 'سارا', supplier: 'همراه چرم', city: 'مشهد' },
    { id: '3', date: '1405/08/05', customerName: 'مشتری ۳', phone: '09120000003', product: 'اکو مشکی 40', amount: 800000, status: 'delivered', paymentMethod: 'snap', seller: 'مریم', supplier: 'سورتیک', city: 'تهران' },
    { id: '4', date: '1405/08/06', customerName: 'مشتری ۴', phone: '09120000004', product: '151 f مشکی 38', amount: 500000, status: 'shipped', paymentMethod: 'card', seller: 'مریم', supplier: 'چرم سام', city: 'شیراز' },
    { id: '5', date: '1405/08/07', customerName: 'مشتری ۵', phone: '09120000005', product: '151f طوسی 39', amount: 550000, status: 'delivered', paymentMethod: 'card', seller: 'سارا', supplier: 'چرم سام', city: 'تهران' },
    { id: '6', date: '1405/08/08', customerName: 'مشتری ۶', phone: '09120000006', product: 'مشکی سایز 38', amount: 450000, status: 'delivered', paymentMethod: 'cash', seller: 'سارا', supplier: 'انبار', city: 'تبریز' },
    { id: '7', date: '1405/08/09', customerName: 'مشتری ۷', phone: '09120000007', product: 'کیف طوسی', amount: 700000, status: 'delivered', paymentMethod: 'card', seller: 'مریم', supplier: 'انبار', city: 'اصفهان' },
    // Excluded: cancelled, archived, depositOnly, suspicious zero/low
    { id: '8', date: '1405/08/10', customerName: 'لغو', phone: '09120000008', product: 'بوفالو مشکی 38', amount: 600000, status: 'cancelled', paymentMethod: 'card' },
    { id: '9', date: '1405/08/11', customerName: 'آرشیو', phone: '09120000009', product: 'اکو مشکی 40', amount: 800000, status: 'delivered', archived: true, paymentMethod: 'card' },
    { id: '10', date: '1405/08/12', customerName: 'بیعانه', phone: '09120000010', product: 'اکو مشکی 40', amount: 200000, status: 'delivered', paymentMethod: 'deposit' },
    { id: '11', date: '1405/08/13', customerName: 'صفر', phone: '09120000011', product: 'بوفالو مشکی 38', amount: 0, status: 'delivered', paymentMethod: 'card' },
    { id: '12', date: '1405/08/14', customerName: 'کم', phone: '09120000012', product: 'بوفالو مشکی 38', amount: 25000, status: 'delivered', paymentMethod: 'card' },
    // Pending order (excluded by default, included with toggle)
    { id: '13', date: '1405/08/15', customerName: 'در انتظار', phone: '09120000013', product: 'بوفالو مشکی 38', amount: 600000, status: 'pending', paymentMethod: 'card' },
    // High value (>5M): kept and flagged
    { id: '14', date: '1405/08/16', customerName: 'عمده', phone: '09120000014', product: 'کیف مشکی', amount: 6000000, status: 'delivered', paymentMethod: 'card' },
  ];
  const omMap = { '10': { depositOnly: true } };

  const stats = buildProductStats(syntheticOrders, {
    range: 'this_month',
    todayIso: '1405/08/20',
    catalog: accData.productCatalog,
    omMap,
    accData,
    includePending: false,
    rev: 1,
    catalogVersion: 1,
  });

  // Reference accounting net sales over the exact same definite eligible orders (excluding suspicious <50k for product sales comparison)
  const expectedEligible = syntheticOrders.filter((o) =>
    !o.archived &&
    o.status !== 'cancelled' &&
    !omMap[o.id]?.depositOnly &&
    o.status !== 'pending' &&
    o.amount >= 50000
  );
  const accNetSales = expectedEligible.reduce((sum, o) => {
    const f = Calc.calculateOrderFinancial(o, accData.settings, accData.orderFin[o.id], omMap[o.id] || {}, 5500, accData);
    return sum + f.netSales;
  }, 0);

  assert.equal(stats.totals.qty, expectedEligible.length);
  assert.equal(stats.totals.qty, 8);
  assert.equal(stats.totals.revenue, accNetSales);
  assert.equal(stats.totals.revenue, 10250000);
  assert.equal(stats.invariants.qtyMatches, true);
  assert.equal(stats.invariants.revMatches, true);
  assert.equal(stats.suspiciousOrders.length, 2);
  assert.equal(stats.highValueOrders.length, 1);
  assert.equal(stats.pendingOrdersCount, 1);

  // Gross profit check: 2 buffalo (600k+650k - 2*300k = 650k) + 1 echo (800k - 400k = 400k) = 1,050,000
  assert.equal(stats.totals.ordersWithCostCount, 3);
  assert.equal(stats.totals.grossProfitKnown, 1050000);

  // Pending toggle adds order #13
  const statsWithPending = buildProductStats(syntheticOrders, {
    range: 'this_month',
    todayIso: '1405/08/20',
    catalog: accData.productCatalog,
    omMap,
    accData,
    includePending: true,
    rev: 1,
    catalogVersion: 1,
  });
  assert.equal(statsWithPending.totals.qty, 9);
  assert.equal(statsWithPending.totals.revenue, 10850000);

  // Fuzzy merge suggestions
  const merges = suggestFuzzyMerges([
    { key: 'model:بوفالو', name: 'بوفالو', qty: 20 },
    { key: 'model:بوفلو', name: 'بوفلو', qty: 3 },
    { key: 'model:رونیا', name: 'رونیا', qty: 10 },
    { key: 'model:ورونیا', name: 'ورونیا', qty: 2 },
  ]);
  assert.equal(merges.length, 2);

  // Auto-discover model names appearing >=5 times
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, product: `آلما مشکی ${37 + (i % 3)}` }));
  const suggested = suggestModelNames(many, { minCount: 5 });
  assert.equal(suggested.length, 1);
  assert.equal(suggested[0].name, 'آلما');
});

test('RBAC: user without accounting.view is blocked from Products view and sees ZERO money or price data', () => {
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
          { id: 'r1', date: '1405/08/01', product: 'بوفالو مشکی 38', amount: 1234567, status: 'delivered', paymentMethod: 'card' },
        ],
        lists: { colors: [] },
        settings: { operatorName: 'اپراتور' },
        rev: 1,
      }),
      getRoleState: () => ({ role: 'operator', isAdmin: false, permissions: ['orders.view'] }),
    },
    actions: {},
  };

  renderProductsView(root, ctx);
  assert.equal(root.innerHTML.includes('data-prod-tab="pricing"'), false, 'Pricing tab must not be rendered without accounting.view');
  assert.equal(root.innerHTML.includes('درآمد'), false, 'Revenue label must not be rendered without accounting.view');
  assert.equal(root.innerHTML.includes('میانگین قیمت'), false, 'Average price must not be rendered without accounting.view');
  assert.equal(root.innerHTML.includes('۱٬۲۳۴٬۵۶۷'), false, 'Exact order amount must not leak into DOM');
  assert.equal(root.innerHTML.includes('1234567'), false, 'Raw order amount must not leak into DOM');
});

test('Stage A1: default catalog cost by order date, soft warning when missing, and audit log on manual override', () => {
  const accData = makeAccData();
  const item = upsertCatalogItem({ key: 'model:رونیا', name: 'رونیا', category: 'کفش' }, { actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(item.id, { cost: 310000, from: '1405/02/01', actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(item.id, { cost: 360000, from: '1405/05/01', actor: 'مدیر', accDataOverride: accData });

  const oldHit = resolveCatalogDefaultCostForOrder({ id: 'a1', date: '1405/03/10', product: 'رونیا مشکی 39' }, accData);
  assert.equal(oldHit.found, true);
  assert.equal(oldHit.cost, 310000);
  assert.equal(oldHit.from, '1405/02/01');

  const newHit = resolveCatalogDefaultCostForOrder({ id: 'a2', date: '1405/06/10', product: 'رونیا عسلی 40' }, accData);
  assert.equal(newHit.found, true);
  assert.equal(newHit.cost, 360000);

  const missingHit = resolveCatalogDefaultCostForOrder({ id: 'a3', date: '1405/01/15', product: 'رونیا مشکی 38' }, accData);
  assert.equal(missingHit.found, false);
  assert.equal(missingHit.cost, null);
  assert.ok(missingHit.warning.includes('رونیا'));

  const unknownHit = resolveCatalogDefaultCostForOrder({ id: 'a4', date: '1405/06/10', product: 'مدل ناشناخته' }, accData);
  assert.equal(unknownHit.found, false);
  assert.ok(unknownHit.warning.length > 0);

  // Manual override equal to catalog produces no audit entry
  const noDiff = logCatalogCostOverride({
    orderId: 'a2',
    productName: 'رونیا',
    catalogCost: 360000,
    manualCost: 360000,
    actor: 'حسابدار',
    accDataOverride: accData,
  });
  assert.equal(noDiff, null);

  // Changed manual cost logs delta and deltaPct in audit
  const diff = logCatalogCostOverride({
    orderId: 'a2',
    orderCode: '1002',
    productName: 'رونیا عسلی 40',
    orderDate: '1405/06/10',
    catalogCost: 360000,
    manualCost: 396000,
    actor: 'حسابدار',
    accDataOverride: accData,
  });
  assert.equal(diff.delta, 36000);
  assert.equal(diff.deltaPct, 10);
  const ovEntry = accData.audit.find((e) => e.action === 'cost_override');
  assert.ok(ovEntry);
  assert.equal(ovEntry.before.catalogCost, 360000);
  assert.equal(ovEntry.after.manualCost, 396000);
});

test('Stage A2: generalized bulk update (supplier/category/selected, cost/price/both, pct/fixed) and Undo', () => {
  const accData = makeAccData();
  const p1 = upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو', category: 'کفش', supplier: 'تأمین الف' }, { actor: 'مدیر', accDataOverride: accData });
  const p2 = upsertCatalogItem({ key: 'model:اکو', name: 'اکو', category: 'کفش', supplier: 'تأمین ب' }, { actor: 'مدیر', accDataOverride: accData });
  const p3 = upsertCatalogItem({ key: 'bag:کیف', name: 'کیف', category: 'کیف', supplier: 'تأمین الف' }, { actor: 'مدیر', accDataOverride: accData });

  addCostHistoryEntry(p1.id, { cost: 400000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });
  addPriceHistoryEntry(p1.id, { price: 700000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(p2.id, { cost: 500000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });
  addPriceHistoryEntry(p2.id, { price: 900000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(p3.id, { cost: 300000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });
  addPriceHistoryEntry(p3.id, { price: 550000, from: '1405/01/01', actor: 'مدیر', accDataOverride: accData });

  // Preview by category, target=both, mode=fixed
  const catPreview = previewBulkSupplierCostPct({
    scope: 'category',
    category: 'کفش',
    target: 'both',
    mode: 'fixed',
    value: 50000,
    fromDate: '1405/06/01',
    accDataOverride: accData,
  });
  assert.equal(catPreview.length, 2);
  assert.equal(catPreview.find((r) => r.id === p1.id).nextCost, 450000);
  assert.equal(catPreview.find((r) => r.id === p1.id).nextPrice, 750000);

  // Apply by selected IDs, target=price, mode=pct
  const applied = applyBulkSupplierCostPct({
    scope: 'selected',
    productIds: [p1.id, p3.id],
    target: 'price',
    mode: 'pct',
    value: 10,
    fromDate: '1405/06/01',
    actor: 'مدیر',
    accDataOverride: accData,
  });
  assert.equal(applied.count, 2);
  assert.equal(p1.priceHistory[p1.priceHistory.length - 1].price, 770000);
  assert.equal(p3.priceHistory[p3.priceHistory.length - 1].price, 605000);
  assert.equal(p2.priceHistory[p2.priceHistory.length - 1].price, 900000);

  // Undo restores exact prior state and logs bulk_price_undo
  const info = getLastBulkUpdateInfo(accData);
  assert.ok(info);
  assert.equal(info.count, 2);
  const undone = undoLastBulkUpdate({ actor: 'مدیر', accDataOverride: accData });
  assert.equal(undone.ok, true);
  assert.equal(undone.count, 2);
  assert.equal(p1.priceHistory.length, 1);
  assert.equal(p1.priceHistory[0].price, 700000);
  assert.equal(getLastBulkUpdateInfo(accData), null);
  assert.ok(accData.audit.some((e) => e.action === 'bulk_price_undo'));
});

test('Stage A3: full product edit, unique code validation, and safe migration', () => {
  const accData = makeAccData();
  const itemA = upsertCatalogItem(
    { key: 'code:151f', name: 'مدل ۱۵۱', code: '151 F', category: 'کفش', supplier: 'چرم سام', note: 'پرفروش' },
    { actor: 'مدیر', accDataOverride: accData }
  );
  addCostHistoryEntry(itemA.id, { cost: 420000, from: '1405/02/01', actor: 'مدیر', accDataOverride: accData });

  const dupCheck = validateUniqueProductCode(accData.productCatalog, '151f', null);
  assert.equal(dupCheck.ok, false);
  assert.ok(dupCheck.error.includes('قبلاً'));

  assert.throws(() => {
    upsertCatalogItem({ key: 'model:جدید', name: 'جدید', code: '151 F' }, { actor: 'مدیر', accDataOverride: accData });
  }, /قبلاً/);

  // Editing same item keeps code allowed and preserves costHistory
  const updated = upsertCatalogItem(
    { id: itemA.id, key: itemA.key, name: 'مدل ۱۵۱ چرم', code: '151 F', category: 'کفش', supplier: 'چرم نو', note: 'به‌روز شده', active: false },
    { actor: 'مدیر', accDataOverride: accData }
  );
  assert.equal(updated.name, 'مدل ۱۵۱ چرم');
  assert.equal(updated.supplier, 'چرم نو');
  assert.equal(updated.active, false);
  assert.equal(updated.costHistory.length, 1);

  // Safe migration adds missing fields without destroying legacy records
  const migrated = migrateCatalogItems([{ id: 'legacy1', key: 'model:قدیمی', name: 'قدیمی' }]);
  assert.equal(migrated[0].active, true);
  assert.equal(migrated[0].code, '');
  assert.deepEqual(migrated[0].costHistory, []);
  assert.deepEqual(migrated[0].priceHistory, []);
});

test('Server RBAC: public catalog projection strips cost/profit/supplier, order sanitizer strips costOverride, route roles enforced', () => {
  const routes = getAllowedRouteRoles();
  assert.deepEqual(routes['GET:/api/v1/products'], ['admin', 'accountant']);
  assert.deepEqual(routes['GET:/api/v1/products/public'], ['admin', 'accountant', 'staff', 'packer', 'viewer']);

  const pub = filterPublicProductCatalog([
    {
      id: 'p1',
      key: 'model:بوفالو',
      name: 'بوفالو',
      code: '151F',
      category: 'کفش',
      supplier: 'تأمین محرمانه',
      note: 'حاشیه سود بالا',
      active: true,
      costHistory: [{ cost: 300000, from: '1405/01/01' }],
      priceHistory: [{ price: 650000, from: '1405/01/01' }],
    },
  ]);
  assert.equal(pub.length, 1);
  assert.equal(pub[0].name, 'بوفالو');
  assert.equal(pub[0].salePrice, 650000);
  assert.equal('costHistory' in pub[0], false);
  assert.equal('supplier' in pub[0], false);
  assert.equal('note' in pub[0], false);

  const sanitizedOrder = sanitizeOrderForRole(
    {
      id: 'o1',
      product: 'بوفالو مشکی 38',
      amount: 650000,
      buy: 300000,
      costOverride: 320000,
      costSource: 'manual',
      costFromDate: '1405/01/01',
      grossProfit: 330000,
      marginBp: 5077,
    },
    'staff'
  );
  assert.equal('buy' in sanitizedOrder, false);
  assert.equal('costOverride' in sanitizedOrder, false);
  assert.equal('costSource' in sanitizedOrder, false);
  assert.equal('grossProfit' in sanitizedOrder, false);
  assert.equal('marginBp' in sanitizedOrder, false);
  assert.equal(sanitizedOrder.amount, 650000);
});

test('Products v29 rules: all 11 parsing cases, variantSales, cleanUnitPriceMedian, and importCatalogSeed', () => {
  // 1) بوت مشکی ۴۰ -> generic:بوت
  const r1 = parseProduct('بوت مشکی ۴۰');
  assert.equal(r1.kind, 'generic');
  assert.equal(r1.key, 'generic:بوت');
  assert.equal(r1.color, 'مشکی');
  assert.equal(r1.size, '40');

  // 2) کتونی / صندل -> generic (نه مدل)
  const r2a = parseProduct('کتونی مشکی ۳۸');
  const r2b = parseProduct('صندل کرم ۳۹');
  assert.equal(r2a.kind, 'generic');
  assert.equal(r2a.key, 'generic:کتونی');
  assert.equal(r2b.kind, 'generic');
  assert.equal(r2b.key, 'generic:صندل');

  // 3) کیف اناهیتا مشکی کرو -> model:کیف اناهیتا
  const r3 = parseProduct('کیف اناهیتا مشکی کرو');
  assert.equal(r3.kind, 'model');
  assert.equal(r3.key, 'model:کیف اناهیتا');
  assert.equal(r3.color, 'مشکی');
  assert.ok(r3.attrs.includes('کرو'));

  // 4) 151 f / 149 b / 150 k -> code بدون نشانه فروشنده
  const r4a = parseProduct('151 f');
  const r4b = parseProduct('149 b');
  const r4c = parseProduct('150 k');
  assert.equal(r4a.key, 'code:151');
  assert.equal(r4a.sellerMark, 'f');
  assert.equal(r4b.key, 'code:149');
  assert.equal(r4b.sellerMark, 'b');
  assert.equal(r4c.key, 'code:150');
  assert.equal(r4c.sellerMark, 'k');

  // 5) بوت1010 سماقی سایز 41 -> code:1010
  const r5 = parseProduct('بوت1010 سماقی سایز 41');
  assert.equal(r5.kind, 'code');
  assert.equal(r5.code, '1010');
  assert.equal(r5.key, 'code:1010');
  assert.equal(r5.color, 'سماقی');
  assert.equal(r5.size, '41');

  // 6) عبارات نامشخص -> review
  for (const txt of ['تیم مشکی 39', 'همین', 'هر دو']) {
    const r6 = parseProduct(txt);
    assert.equal(r6.kind, 'review', `Expected review for "${txt}"`);
    assert.ok(r6.reviewReason);
  }

  // 7) رنگ/سایز تنها + نرمال‌سازی سرمه‌ای -> generic:کفش
  const r7a = parseProduct('سورمه ای سایز ۴۱');
  const r7b = parseProduct('عسلی ساده');
  assert.equal(r7a.kind, 'generic');
  assert.equal(r7a.key, 'generic:کفش');
  assert.equal(r7a.color, 'سرمه‌ای');
  assert.equal(r7a.size, '41');
  assert.equal(r7b.kind, 'generic');
  assert.equal(r7b.key, 'generic:کفش');
  assert.equal(r7b.color, 'عسلی');

  // 8) پاراد زیپی مشکی ۳۹ -> model:پاراد + attr زیپی
  const r8 = parseProduct('پاراد زیپی مشکی ۳۹');
  assert.equal(r8.kind, 'model');
  assert.equal(r8.key, 'model:پاراد');
  assert.ok(r8.attrs.includes('زیپی'));

  // 9) هزار بند == هزاربند
  const r9a = parseProduct('هزار بند مشکی 38');
  const r9b = parseProduct('هزاربند عسلی 39');
  assert.equal(r9a.key, 'model:هزاربند');
  assert.equal(r9b.key, 'model:هزاربند');

  // 10) کد ۳۵ ... سایز ۳۹ -> code 35 و size 39 (نه 35)
  const r10 = parseProduct('کد ۳۵ مشکی زیره سفید سایز ۳۹');
  assert.equal(r10.kind, 'code');
  assert.equal(r10.code, '35');
  assert.equal(r10.key, 'code:35');
  assert.equal(r10.size, '39');
  assert.equal(r10.color, 'مشکی');

  // 11) split multi-product
  assert.deepEqual(
    splitMultiProductText('کفش رستا مسکی ۳۹ / کیف مشکی فلوتر'),
    ['کفش رستا مسکی ۳۹', 'کیف مشکی فلوتر']
  );

  // buildProductStats: variantSales, reviewProducts, and outlier-filtered cleanUnitPriceMedian
  clearProductStatsCache();
  const accData = makeAccData();
  const orders = [
    { id: 'v1', date: '1405/08/01', product: 'بوفالو مشکی 38', amount: 1200000, status: 'delivered', paymentMethod: 'card' },
    { id: 'v2', date: '1405/08/02', product: 'بوفالو مشکی 38', amount: 1250000, status: 'delivered', paymentMethod: 'card' },
    { id: 'v3', date: '1405/08/03', product: 'بوفالو عسلی 39', amount: 1300000, status: 'delivered', paymentMethod: 'card' },
    // outlier > 3x median (excluded from cleanUnitPriceMedian)
    { id: 'v4', date: '1405/08/04', product: 'بوفالو مشکی 40', amount: 9000000, status: 'delivered', paymentMethod: 'card' },
    // below 500k (excluded from cleanUnitPriceMedian)
    { id: 'v5', date: '1405/08/05', product: 'بوفالو مشکی 39', amount: 250000, status: 'delivered', paymentMethod: 'card' },
    // multi-product order (excluded from cleanUnitPriceMedian)
    { id: 'v6', date: '1405/08/06', product: 'بوفالو مشکی 38 / کیف مشکی', amount: 2400000, status: 'delivered', paymentMethod: 'card' },
    // review item
    { id: 'v7', date: '1405/08/07', product: 'همین', amount: 800000, status: 'delivered', paymentMethod: 'card' },
    // generic item display name
    { id: 'v8', date: '1405/08/08', product: 'بوت مشکی 40', amount: 1500000, status: 'delivered', paymentMethod: 'card' },
  ];
  const st = buildProductStats(orders, { range: 'this_month', todayIso: '1405/08/20', accData, rev: 9, catalogVersion: 0 });
  const buf = st.products.find((p) => p.key === 'model:بوفالو');
  assert.ok(buf);
  // v6 contains 'کیف' (multi-product) so it is NOT counted under model:بوفالو and does not pollute cleanUnitPriceMedian
  assert.equal(buf.byVariant['مشکی|38'], 2);
  assert.equal(buf.variantSales[0].color, 'مشکی');
  assert.equal(buf.variantSales[0].size, '38');
  assert.equal(buf.variantSales[0].qty, 2);
  assert.equal(buf.cleanUnitPriceCount, 3); // v1, v2, v3 (excludes v4 >3x, v5 <500k, v6 multi)
  assert.equal(buf.cleanUnitPriceMedian, 1250000);
  assert.equal(st.reviewProducts.length, 1);
  assert.equal(st.reviewProducts[0].key, 'review:همین');
  const genBoot = st.genericProducts.find((p) => p.key === 'generic:بوت');
  assert.ok(genBoot);
  assert.equal(genBoot.name, 'بوت (بدون مدل)');

  // importCatalogSeed: deduplicates by key, leaves costHistory empty, generates barcodes, records audit
  upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو', category: 'کفش' }, { actor: 'مدیر', accDataOverride: accData });
  const seedRes = importCatalogSeed(
    [
      { key: 'model:بوفالو', name: 'بوفالو تکراری', category: 'کفش' },
      {
        key: 'model:اناهیتا',
        name: 'اناهیتا',
        code: 'ANH',
        category: 'کیف',
        costHistory: [{ cost: 999999, from: '1405/01/01' }], // must be ignored!
        variantConfig: { mode: 'color', colors: ['مشکی', 'کرم'] },
      },
      { key: '', name: 'نامعتبر' },
    ],
    { actor: 'مدیر', accDataOverride: accData }
  );
  assert.equal(seedRes.added, 1);
  assert.equal(seedRes.skipped, 2);
  const anh = accData.productCatalog.find((x) => x.key === 'model:اناهیتا');
  assert.ok(anh);
  assert.deepEqual(anh.costHistory, []);
  assert.equal(anh.variants.length, 2);
  assert.ok(anh.variants.every((v) => v.barcode && v.barcode.length >= 3));
  assert.ok(accData.audit.some((a) => a.action === 'import_seed'));
});
