import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIT_RULES,
  DEFAULT_AUDIT_THRESHOLDS,
  createDefaultAuditSettings,
  normalizeAuditSettings,
  runAccountingAudit,
  clearAccountingAuditCache,
  saveAuditSettings,
  resetAuditSettings,
  dismissAuditFinding,
  restoreAuditFinding,
} from '../web/src/modules/accountingAudit.js';
import { renderAccountingAuditPanel } from '../web/src/modules/accountingAuditPanel.js';
import { upsertCatalogItem, addCostHistoryEntry, addPriceHistoryEntry } from '../web/src/modules/productsCatalog.js';
import { updateProductVariantConfig, adjustVariantStock } from '../web/src/modules/productsVariantsStore.js';
import { resolveAccountingTabTarget, ACC_INNER_TABS } from '../web/src/modules/accounting.js';

function makeBaseAccData() {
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

test('Stage C: exactly 12 independent rules detect every anomaly accurately', () => {
  clearAccountingAuditCache();
  const accData = makeBaseAccData();

  // Product 1: has stale cost & no price (triggers missing_price_catalog + stale_catalog_cost)
  const pOld = upsertCatalogItem({ key: 'model:قدیمی', name: 'قدیمی' }, { actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(pOld.id, { cost: 400000, from: '1404/01/01', actor: 'مدیر', accDataOverride: accData });

  // Product 2: active with no cost & no price, low-stock & negative-stock variants
  const pVar = upsertCatalogItem({ key: 'model:بوفالو', name: 'بوفالو' }, { actor: 'مدیر', accDataOverride: accData });
  updateProductVariantConfig(pVar.id, { mode: 'color', colors: ['مشکی', 'عسلی'], lowStockThreshold: 3 }, { actor: 'مدیر', accDataOverride: accData });
  adjustVariantStock(pVar.id, pVar.variants[0].id, { nextStock: 2, actor: 'مدیر', accDataOverride: accData });
  adjustVariantStock(pVar.id, pVar.variants[1].id, { nextStock: -1, allowNegative: true, actor: 'مدیر', accDataOverride: accData });

  // Product 3: fresh catalog cost for override comparison
  const pRef = upsertCatalogItem({ key: 'model:اکو', name: 'اکو' }, { actor: 'مدیر', accDataOverride: accData });
  addCostHistoryEntry(pRef.id, { cost: 300000, from: '1405/08/01', actor: 'مدیر', accDataOverride: accData });
  addPriceHistoryEntry(pRef.id, { price: 700000, from: '1405/08/01', actor: 'مدیر', accDataOverride: accData });

  const orders = [
    // 1. missing_buy_cost (shipped, unknown product)
    { id: 'o1', code: 1001, date: '1405/09/01', product: 'ناشناخته', amount: 600000, status: 'delivered', phone: '09120000001' },
    // 2. negative_profit (amt 500k, manual buy 650k)
    { id: 'o2', code: 1002, date: '1405/09/02', product: 'ناشناخته', amount: 500000, status: 'delivered', phone: '09120000002' },
    // 3. low_margin (amt 600k, manual buy 550k => ~8%)
    { id: 'o3', code: 1003, date: '1405/09/03', product: 'ناشناخته', amount: 600000, status: 'delivered', phone: '09120000003' },
    // 4. suspicious_amount (amt 20k < 50k)
    { id: 'o4', code: 1004, date: '1405/09/04', product: 'ناشناخته', amount: 20000, status: 'delivered', phone: '09120000004' },
    // 5. catalog_cost_override (اکو catalog cost 300k, manual 450k => +50% diff)
    { id: 'o5', code: 1005, date: '1405/09/05', product: 'اکو مشکی 39', amount: 900000, status: 'delivered', phone: '09120000005' },
    // 6. duplicate_orders (same phone + amount + date)
    { id: 'o6', code: 1006, date: '1405/09/06', product: 'اکو مشکی 40', amount: 700000, status: 'delivered', phone: '09121112233' },
    { id: 'o7', code: 1007, date: '1405/09/06', product: 'اکو مشکی 40', amount: 700000, status: 'delivered', phone: '09121112233' },
    // 12. unsettled_old_orders (delivered 60 days ago with deposit remaining)
    { id: 'o8', code: 1008, date: '1405/07/01', product: 'اکو مشکی 38', amount: 800000, deposit: 300000, status: 'delivered', phone: '09129998877' },
  ];
  accData.orderFin.o2 = { orderId: 'o2', buy: 650000 };
  accData.orderFin.o3 = { orderId: 'o3', buy: 550000 };
  accData.orderFin.o5 = { orderId: 'o5', buy: 450000 };

  assert.equal(AUDIT_RULES.length, 12);
  const res = runAccountingAudit({ orders, accData, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  const triggered = new Set(res.activeFindings.map((f) => f.ruleId));

  for (const r of AUDIT_RULES) {
    assert.ok(triggered.has(r.id), `Expected rule "${r.id}" to trigger`);
  }

  // Cached return matches exact same object reference for identical inputs
  const resCached = runAccountingAudit({ orders, accData, todayIso: '1405/09/15', rev: 1, catalogVersion: 1 });
  assert.equal(resCached, res);
});

test('Stage C: dismiss hides finding until underlying data changes (fingerprint), and restore re-opens it', () => {
  clearAccountingAuditCache();
  const accData = makeBaseAccData();
  const orders = [
    { id: 'dx1', code: 2001, date: '1405/09/01', product: 'ناشناخته', amount: 300000, status: 'delivered', phone: '09120000099' },
  ];

  const r1 = runAccountingAudit({ orders, accData, todayIso: '1405/09/15', rev: 1 });
  const target = r1.activeFindings.find((f) => f.ruleId === 'missing_buy_cost');
  assert.ok(target);

  // Dismiss finding
  const d = dismissAuditFinding(accData, target, { actor: 'حسابدار', note: 'بررسی شد' });
  assert.equal(d.ok, true);
  assert.ok(accData.audit.some((a) => a.action === 'audit_dismiss'));

  // Re-run with unchanged data -> hidden from active, present in dismissed
  const r2 = runAccountingAudit({ orders, accData, todayIso: '1405/09/15', rev: 1 });
  assert.equal(r2.activeFindings.some((f) => f.id === target.id), false);
  assert.equal(r2.dismissedFindings.some((f) => f.id === target.id), true);

  // Underlying order amount changes -> fingerprint changes -> automatically re-surfaces!
  orders[0].amount = 450000;
  const r3 = runAccountingAudit({ orders, accData, todayIso: '1405/09/15', rev: 2 });
  const reappeared = r3.activeFindings.find((f) => f.id === target.id);
  assert.ok(reappeared);
  assert.equal(reappeared.reappearedAfterChange, true);

  // Restore manually logs audit_restore
  const rst = restoreAuditFinding(accData, target.id, { actor: 'مدیر' });
  assert.equal(rst.ok, true);
  assert.ok(accData.audit.some((a) => a.action === 'audit_restore'));
});

test('Stage C: admin-only threshold & rule settings, validation, reset, and accounting tab wiring', () => {
  const accData = makeBaseAccData();

  // Non-admin blocked from editing and resetting
  const blockedSave = saveAuditSettings(accData, { thresholds: { lowMarginPct: 25 } }, { actor: 'حسابدار', isAdmin: false });
  assert.equal(blockedSave.ok, false);
  const blockedReset = resetAuditSettings(accData, { actor: 'حسابدار', isAdmin: false });
  assert.equal(blockedReset.ok, false);

  // Admin validation rejects max < min
  const badRange = saveAuditSettings(accData, { thresholds: { minOrderAmount: 900000, maxOrderAmount: 500000 } }, { actor: 'مدیر', isAdmin: true });
  assert.equal(badRange.ok, false);

  // Admin saves valid threshold and disables one rule
  const saved = saveAuditSettings(accData, {
    thresholds: { lowMarginPct: 22, staleCostDays: 90 },
    enabledRules: { missing_price_catalog: false },
  }, { actor: 'مدیر', isAdmin: true });
  assert.equal(saved.ok, true);
  assert.equal(accData.auditSettings.thresholds.lowMarginPct, 22);
  assert.equal(accData.auditSettings.enabledRules.missing_price_catalog, false);
  assert.ok(accData.audit.some((a) => a.action === 'audit_settings_update'));

  // Reset restores defaults
  const reset = resetAuditSettings(accData, { actor: 'مدیر', isAdmin: true });
  assert.equal(reset.ok, true);
  assert.equal(accData.auditSettings.thresholds.lowMarginPct, DEFAULT_AUDIT_THRESHOLDS.lowMarginPct);
  assert.equal(accData.auditSettings.enabledRules.missing_price_catalog, true);

  // Normalization safety on malformed data
  const norm = normalizeAuditSettings({ thresholds: { lowMarginPct: 'abc' }, enabledRules: { low_margin: 'yes' } });
  assert.deepEqual(norm.thresholds, createDefaultAuditSettings().thresholds);
  assert.equal(norm.enabledRules.low_margin, true);

  // Accounting tab integration preserves 5 main tabs while wiring more:audit
  assert.ok(ACC_INNER_TABS.more.some((t) => t.id === 'audit'));
  assert.deepEqual(resolveAccountingTabTarget('audit'), { subTab: 'more', innerKey: 'moreTab', innerVal: 'audit' });
  assert.deepEqual(resolveAccountingTabTarget('more:audit'), { subTab: 'more', innerKey: 'moreTab', innerVal: 'audit' });

  // Panel renders cleanly with zero inline styles for both admin and accountant
  const makeContainer = () => ({ innerHTML: '', querySelector: () => null, querySelectorAll: () => [] });
  const cAdmin = makeContainer();
  renderAccountingAuditPanel(cAdmin, {
    ctx: {},
    state: { orders: [], rev: 1 },
    accData,
    omMap: {},
    role: { role: 'admin', isAdmin: true, permissions: ['*'] },
    actor: 'مدیر',
  });
  assert.ok(cAdmin.innerHTML.includes('id="aud-settings-form"'));
  assert.equal(cAdmin.innerHTML.includes('style='), false);

  const cAcc = makeContainer();
  renderAccountingAuditPanel(cAcc, {
    ctx: {},
    state: { orders: [], rev: 1 },
    accData,
    omMap: {},
    role: { role: 'accountant', isAdmin: false, permissions: ['accounting.view'] },
    actor: 'حسابدار',
  });
  assert.equal(cAcc.innerHTML.includes('id="aud-settings-form"'), false);
  assert.ok(cAcc.innerHTML.includes('فقط برای مدیر کل مجاز است'));
});
