import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  AUDIT_RULES,
  runAccountingAudit,
  runAccountingAuditAsync,
  getCachedAccountingAudit,
  syncReportDismissState,
  clearAccountingAuditCache,
  dismissAuditFinding,
  restoreAuditFinding,
} from '../web/src/modules/accountingAudit.js';
import { AUDIT_PAGE_SIZE, renderAccountingAuditPanel } from '../web/src/modules/accountingAuditPanel.js';
import { accRepo } from '../web/src/core/accountingEngine.js';
import { getCatalogVersion } from '../web/src/modules/productsCatalog.js';
import {
  buildCatalogIndex,
  parseProduct,
  resolveCatalogItem,
  resolveCatalogCostAtDate,
  resolveCatalogPriceAtDate,
} from '../web/src/modules/productsEngine.js';

function buildFixture() {
  const colors = ['مشکی', 'عسلی', 'قهوه‌ای', 'طوسی', 'کرم', 'زرشکی', 'سرمه‌ای', 'سفید'];
  const sizes = ['37', '38', '39', '40', '41', '42', '43'];
  const models = [
    'بوفالو', 'نسیم', 'نهال', 'پانیذ', 'الیسا', 'رونیا', 'شهرزاد', 'هانا', 'دلتا', 'گیلانه',
    'روژان', 'سارا', 'کد 151 f', 'کد 204 b', 'کتونی ویولت', 'کیف دوشی مشکی', 'بوت هانا',
    'کالج رستا', 'مدل ناشناخته ایکس', 'کفش چرمی ساده',
  ];

  const catalog = models.slice(0, 14).map((name, i) => ({
    id: 'cat_' + i,
    key: name.startsWith('کد ') ? 'code:' + name.replace(/\D+/g, '') : 'model:' + name.replace(/^(کتونی|بوت|کالج)\s+/, ''),
    name,
    category: name.includes('کیف') ? 'کیف' : 'کفش',
    active: true,
    aliases: ['آلیاس ' + i, name + ' قدیمی'],
    costHistory: i < 11 ? [
      { from: '1404/01/01', cost: 400000 + i * 25000 },
      { from: '1404/08/01', cost: 480000 + i * 30000 },
      { from: i % 3 === 0 ? '1405/01/01' : '1405/07/15', cost: 520000 + i * 35000 },
    ] : [],
    priceHistory: i < 12 ? [
      { from: '1404/06/01', price: 890000 + i * 45000 },
      { from: '1405/06/01', price: 980000 + i * 50000 },
    ] : [],
    lowStockThreshold: 3,
    variants: [
      { id: 'v1', label: 'مشکی 38', stock: i === 2 ? -1 : i % 4 === 0 ? 2 : 10, active: true },
      { id: 'v2', label: 'عسلی 39', stock: i === 5 ? 0 : 8, active: true },
    ],
  }));

  for (let i = 14; i < 60; i += 1) {
    catalog.push({
      id: 'cat_' + i,
      key: 'model:مدل_' + i,
      name: 'مدل_' + i,
      category: 'کفش',
      active: true,
      aliases: ['قدیم_' + i],
      costHistory: [
        { from: '1404/05/01', cost: 500000 + i * 5000 },
        { from: '1405/03/01', cost: 550000 + i * 5000 },
      ],
      priceHistory: [{ from: '1405/03/01', price: 950000 + i * 8000 }],
      lowStockThreshold: 3,
      variants: [{ id: 'v1', label: 'مشکی 40', stock: i % 9 === 0 ? 1 : 6, active: true }],
    });
  }

  const orders = [];
  const orderFin = {};
  const statuses = ['delivered', 'shipped', 'completed', 'paid', 'pending', 'cancelled'];
  for (let i = 0; i < 1650; i += 1) {
    const m = models[i % models.length];
    const c = colors[i % colors.length];
    const sz = sizes[i % sizes.length];
    const day = String((i % 28) + 1).padStart(2, '0');
    const mo = String((i % 9) + 1).padStart(2, '0');
    const st = i % 25 === 0 ? 'cancelled' : statuses[i % 5];
    const amt = i % 17 === 0 ? 35000 : i % 31 === 0 ? 6200000 : i % 11 === 0 ? 450000 : 850000 + (i % 10) * 90000;
    const dupGroup = i % 80 === 0 || i % 80 === 1 ? 1 : 0;
    const id = 'ord_' + i;
    orders.push({
      id,
      code: String(1000 + i),
      product: `${m} ${c} سایز ${sz}`,
      amount: dupGroup ? 950000 : amt,
      deposit: i % 13 === 0 ? 200000 : 0,
      date: dupGroup ? '1405/05/10' : `1405/${mo}/${day}`,
      status: dupGroup ? 'delivered' : st,
      paymentStatus: i % 19 === 0 ? 'unpaid' : 'paid',
      phone: dupGroup ? '09120000001' : `0912${String(1000000 + i)}`,
      customerName: 'مشتری ' + i,
    });
    if (i % 3 === 0) {
      orderFin[id] = { buy: i % 9 === 0 ? 900000 : 480000 + (i % 5) * 40000 };
    }
  }

  return { orders, accData: { productCatalog: catalog, orderFin, auditSettings: {} } };
}

function stripTimestamps(report) {
  return {
    findings: report.findings,
    activeFindings: report.activeFindings,
    dismissedFindings: report.dismissedFindings,
    bySeverity: report.bySeverity,
    byRule: report.byRule,
    totalActive: report.totalActive,
    totalDismissed: report.totalDismissed,
    enabledCount: report.enabledCount,
    rulesCount: report.rulesCount,
    today: report.today,
  };
}

test('catalogIndex produces 100% identical results to linear parse/resolve/cost/price lookups', () => {
  const { orders, accData } = buildFixture();
  const catalog = accData.productCatalog;
  // Add an intentional alias collision to verify first-match precedence parity
  catalog.push({
    id: 'cat_collision',
    key: 'model:برخورد',
    name: 'برخورد',
    active: true,
    aliases: [catalog[0].name, 'آلیاس 0'],
    costHistory: [{ from: '1404/01/01', cost: 123000 }],
    priceHistory: [{ from: '1404/01/01', price: 456000 }],
  });
  const catalogIndex = buildCatalogIndex(catalog);

  for (let i = 0; i < 400; i += 1) {
    const o = orders[i];
    const pLinear = parseProduct(o.product, { catalog });
    const pIndexed = parseProduct(o.product, { catalog, catalogIndex });
    assert.deepEqual(pIndexed, pLinear);

    const cLinear = resolveCatalogItem(pLinear, catalog);
    const cIndexed = resolveCatalogItem(pIndexed, catalog, catalogIndex);
    assert.equal(cIndexed, cLinear);

    assert.deepEqual(
      resolveCatalogCostAtDate(cIndexed, o.date, catalogIndex),
      resolveCatalogCostAtDate(cLinear, o.date)
    );
    assert.deepEqual(
      resolveCatalogPriceAtDate(cIndexed, o.date, catalogIndex),
      resolveCatalogPriceAtDate(cLinear, o.date)
    );
  }
});

test('all 12 rules match identically between sync and chunked async execution on 1,650 orders', async () => {
  const { orders, accData } = buildFixture();
  clearAccountingAuditCache();

  const syncReport = runAccountingAudit({
    orders,
    accData,
    omMap: {},
    todayIso: '1405/09/15',
    rev: 1,
    catalogVersion: 1,
  });

  // Expected exact baseline counts from unoptimized measurement
  assert.equal(AUDIT_RULES.length, 12);
  assert.equal(syncReport.findings.length, 1105);
  assert.equal(syncReport.totalActive, 1105);
  assert.deepEqual(syncReport.bySeverity, { critical: 185, high: 449, medium: 419, low: 52 });
  assert.deepEqual(syncReport.byRule, {
    missing_buy_cost: 317,
    negative_profit: 184,
    low_margin: 60,
    suspicious_amount: 139,
    catalog_cost_override: 210,
    duplicate_orders: 1,
    missing_cost_catalog: 3,
    missing_price_catalog: 2,
    low_stock_variant: 10,
    negative_stock_variant: 1,
    stale_catalog_cost: 50,
    unsettled_old_orders: 128,
  });

  clearAccountingAuditCache();
  const asyncReport = await runAccountingAuditAsync({
    orders,
    accData,
    omMap: {},
    todayIso: '1405/09/15',
    rev: 1,
    catalogVersion: 1,
  }, { preferWorker: false, chunkSize: 150 });

  assert.deepEqual(stripTimestamps(asyncReport), stripTimestamps(syncReport));
});

test('audit cache hits reuse reference and invalidate cleanly on data, orderFin, rev, or catalogVersion changes', () => {
  const { orders, accData } = buildFixture();
  clearAccountingAuditCache();

  const r1 = runAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  const r2 = getCachedAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  assert.equal(r2, r1);

  // orderFin key count change invalidates cache even without rev bump
  accData.orderFin.ord_1 = { buy: 100000 };
  const r3 = getCachedAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  assert.equal(r3, null);

  // Fresh run computes new result & updates cache
  const r4 = runAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  assert.notEqual(r4, r1);

  // catalogVersion bump invalidates cache
  assert.equal(
    getCachedAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 2 }),
    null
  );

  // New orders array ref invalidates cache
  assert.equal(
    getCachedAccountingAudit({ orders: orders.slice(), accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 }),
    null
  );
});

test('syncReportDismissState updates counts in place without recomputing full audit', () => {
  const { orders, accData } = buildFixture();
  clearAccountingAuditCache();
  const report = runAccountingAudit({ orders, accData, omMap: {}, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  const target = report.activeFindings[0];
  const initialActive = report.totalActive;
  const initialRuleCount = report.byRule[target.ruleId];

  const d = dismissAuditFinding(accData, target, { actor: 'مدیر' });
  assert.equal(d.ok, true);
  const t0 = performance.now();
  syncReportDismissState(report, accData.auditSettings);
  const dt = performance.now() - t0;

  assert.equal(report.totalActive, initialActive - 1);
  assert.equal(report.totalDismissed, 1);
  assert.equal(report.byRule[target.ruleId], initialRuleCount - 1);
  assert.equal(target.isDismissed, true);
  assert.ok(dt < 25, `Expected syncReportDismissState under 25ms, got ${dt}ms`);

  const rst = restoreAuditFinding(accData, target.id, { actor: 'مدیر' });
  assert.equal(rst.ok, true);
  syncReportDismissState(report, accData.auditSettings);
  assert.equal(report.totalActive, initialActive);
  assert.equal(report.totalDismissed, 0);
  assert.equal(target.isDismissed, false);
});

test('accountingAuditPanel shows immediate loading on cold cache, renders 30 cards + lazy footer on warm cache, and wires dataWorker', () => {
  assert.equal(AUDIT_PAGE_SIZE, 30);

  const workerSrc = fs.readFileSync(new URL('../web/src/workers/dataWorker.js', import.meta.url), 'utf8');
  assert.ok(workerSrc.includes("type === 'runAccountingAudit'"));

  const { orders, accData } = buildFixture();
  const makeContainer = () => ({
    innerHTML: '',
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  // Cold cache -> immediate loading state, zero inline styles
  clearAccountingAuditCache();
  const cCold = makeContainer();
  renderAccountingAuditPanel(cCold, {
    ctx: {},
    state: { orders, rev: 10 },
    accData,
    omMap: {},
    role: { role: 'admin', isAdmin: true, permissions: ['*'] },
    actor: 'مدیر',
  });
  assert.ok(cCold.innerHTML.includes('audit-loading'));
  assert.equal(cCold.innerHTML.includes('style='), false);
  assert.equal((cCold.innerHTML.match(/data-aud-card="/g) || []).length, 0);

  // Warm cache -> renders only 30 cards + load more footer
  runAccountingAudit({
    orders,
    accData,
    omMap: {},
    rev: 10,
    catalogVersion: getCatalogVersion(),
    accVersion: accRepo.version,
  });
  const cWarm = makeContainer();
  renderAccountingAuditPanel(cWarm, {
    ctx: {},
    state: { orders, rev: 10 },
    accData,
    omMap: {},
    role: { role: 'admin', isAdmin: true, permissions: ['*'] },
    actor: 'مدیر',
  });
  assert.equal((cWarm.innerHTML.match(/data-aud-card="/g) || []).length, 30);
  assert.ok(cWarm.innerHTML.includes('id="aud-load-more"'));
  assert.equal(cWarm.innerHTML.includes('style='), false);
});
