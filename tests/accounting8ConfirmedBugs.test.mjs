import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseAmount, toJalaliISO } from '../web/src/core/jalali.js';
import {
  CASH_TXN_SOURCE_TYPES,
  Money,
  Ledger,
  Reports,
  AccountingRepository,
  getCachedAccountingBundle,
  clearAccountingCache,
} from '../web/src/core/accountingEngine.js';

function createMemoryRepo() {
  return new AccountingRepository();
}

function seedInstallmentOrder(repo, { amount = 1000000, instAmount = 500000 } = {}) {
  const today = toJalaliISO();
  const order = {
    id: 'ord_inst_bug',
    code: 1050,
    customerName: 'مشتری تست',
    phone: '09120000001',
    amount,
    deposit: Math.max(0, amount - instAmount),
    paymentMethod: 'deposit',
    date: today,
    status: 'approved',
  };
  const om = { payment: 'deposit', depositOnly: true };
  repo.saveOrderInstallments(
    order.id,
    order.date,
    [{ id: 'inst_1', dueDate: today, amount: instAmount }],
    { order, om }
  );
  return { order, today };
}

test('Bug 1: parseAmount and Money.parseToman treat dot/comma/slash thousands separators properly while preserving decimals like 1500.5', () => {
  assert.equal(parseAmount('120.000'), 120000);
  assert.equal(parseAmount('۱۲۰.۰۰۰'), 120000);
  assert.equal(parseAmount('1.250.000'), 1250000);
  assert.equal(parseAmount('1/250/000'), 1250000);
  assert.equal(parseAmount('1,250,000'), 1250000);
  assert.equal(parseAmount('1٬250٬000'), 1250000);
  assert.equal(parseAmount('1500.5'), 1501);
  assert.equal(parseAmount('1234.567'), 1235);

  assert.deepEqual(Money.parseToman('120.000'), { ok: true, value: 120000 });
  assert.deepEqual(Money.parseToman('۱۲۰.۰۰۰'), { ok: true, value: 120000 });
  assert.deepEqual(Money.parseToman('1.250.000'), { ok: true, value: 1250000 });
  assert.deepEqual(Money.parseToman('1/250/000'), { ok: true, value: 1250000 });
  assert.deepEqual(Money.parseToman('1,250,000'), { ok: true, value: 1250000 });
  assert.deepEqual(Money.parseToman('1٬250٬000'), { ok: true, value: 1250000 });
  assert.deepEqual(Money.parseToman('1500.5'), { ok: true, value: 1501 });
});

test('Bug 2: Money.pctToBp parses comma, Arabic comma, and Persian decimal separator as decimals', () => {
  assert.deepEqual(Money.pctToBp('2,5'), { ok: true, value: 250 });
  assert.deepEqual(Money.pctToBp('۲،۵'), { ok: true, value: 250 });
  assert.deepEqual(Money.pctToBp('۲٫۵'), { ok: true, value: 250 });
  assert.deepEqual(Money.pctToBp('2.5%'), { ok: true, value: 250 });
  assert.deepEqual(Money.pctToBp('12٫5'), { ok: true, value: 1250 });
});

test('Bug 3: CASH_TXN_SOURCE_TYPES includes installment and auto-ledger posts it to deposits account', () => {
  assert.equal(CASH_TXN_SOURCE_TYPES.includes('installment'), true);
  const repo = createMemoryRepo();
  const { order, today } = seedInstallmentOrder(repo);
  repo.recordInstallmentPayment(order.id, 'inst_1', {
    amount: 200000,
    paidAt: today,
    order,
  }, 'tester');

  const data = repo.getData();
  const txn = data.cashTxns.find((t) => t.amount === 200000);
  assert.ok(txn);
  assert.equal(txn.source.type, 'installment');

  const entries = Ledger.buildAutoEntries({ rows: [], netSales: 0, expenseItems: [] }, data);
  const instEntry = entries.find((e) => e.ref?.type === 'cashTxn' && e.ref?.id === txn.id);
  assert.ok(instEntry, 'expected auto-ledger entry for installment cash txn');
  const depositsLine = (instEntry.lines || []).find((l) => l.account === 'deposits');
  assert.ok(depositsLine, 'installment entry should credit deposits account');
  assert.equal(depositsLine.credit, 200000);
});

test('Bug 4: commCacheKey uses base.baseKey (never undefined) and clearAccountingCache resets commission cache', () => {
  const src = fs.readFileSync(path.resolve('web/src/core/accountingEngine.js'), 'utf8');
  assert.equal(src.includes('${base.baseKey}|${filterKey}'), true, 'commCacheKey must use base.baseKey');
  assert.equal(src.includes('${base.key}|${filterKey}'), false, 'commCacheKey must not use base.key');

  clearAccountingCache();
  const today = toJalaliISO();
  const orders = [{ id: 'o1', code: 1, product: 'کیف', seller: 'علی', amount: 1000000, date: today, status: 'approved' }];
  const accData = createMemoryRepo().getData();
  const b1 = getCachedAccountingBundle({ orders, rev: 1, accData, includeReports: true });
  assert.ok(b1.reportsGroups?.commCacheKey);
  assert.equal(b1.reportsGroups.commCacheKey.startsWith('undefined|'), false);

  const clearFnMatch = src.match(/export function clearAccountingCache\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(clearFnMatch);
  assert.equal(/clearCommissionCache|_commCache\.clear/.test(clearFnMatch[0]), true, 'clearAccountingCache must clear commission cache');
});

test('Bug 5: buildAlertsAndInsights warns when marginBp < accData.settings.minMarginBp and stays silent when >=', () => {
  const baseAcc = {
    settings: { minMarginBp: 1800, lowStockDays: 7 },
    orderFin: {},
    expenses: [],
    payments: [],
    cheques: [],
  };
  const lowRes = Reports.buildAlertsAndInsights(
    { netSales: 1000000, marginBp: 1200, rows: [] },
    baseAcc,
    { pending: [] },
    []
  );
  assert.equal(lowRes.insights.some((msg) => msg.includes('حاشیه سود نهایی')), true);

  const eqRes = Reports.buildAlertsAndInsights(
    { netSales: 1000000, marginBp: 1800, rows: [] },
    baseAcc,
    { pending: [] },
    []
  );
  assert.equal(eqRes.insights.some((msg) => msg.includes('حاشیه سود نهایی')), false);

  const highRes = Reports.buildAlertsAndInsights(
    { netSales: 1000000, marginBp: 2500, rows: [] },
    baseAcc,
    { pending: [] },
    []
  );
  assert.equal(highRes.insights.some((msg) => msg.includes('حاشیه سود نهایی')), false);
});

test('Bug 6: receivablesTab.js and suppliersTab.js import ../delegationModal.js and renderSuppliersTab destructures ctx', () => {
  const recSrc = fs.readFileSync(path.resolve('web/src/modules/accountingTabs/receivablesTab.js'), 'utf8');
  const supSrc = fs.readFileSync(path.resolve('web/src/modules/accountingTabs/suppliersTab.js'), 'utf8');

  assert.equal(recSrc.includes("import('../delegationModal.js')"), true);
  assert.equal(recSrc.includes("import('./delegationModal.js')"), false);

  assert.equal(supSrc.includes("import('../delegationModal.js')"), true);
  assert.equal(supSrc.includes("import('./delegationModal.js')"), false);

  const supHead = supSrc.match(/export function renderSuppliersTab\([\s\S]*?const \{([^}]+)\} = shared;/);
  assert.ok(supHead);
  assert.equal(/\bctx\b/.test(supHead[1]), true, 'renderSuppliersTab must destructure ctx from shared');
});

test('Bug 7: recordInstallmentPayment throws clean Persian error (not ReferenceError) when amount exceeds remaining installment', () => {
  const repo = createMemoryRepo();
  const { order, today } = seedInstallmentOrder(repo, { amount: 1000000, instAmount: 500000 });

  assert.throws(
    () => repo.recordInstallmentPayment(order.id, 'inst_1', {
      amount: 600000,
      paidAt: today,
      order,
    }, 'tester'),
    (err) => {
      assert.equal(err instanceof ReferenceError, false, `must not throw ReferenceError: ${err?.message}`);
      assert.match(err.message, /مبلغ دریافتی نمی‌تواند بیشتر از مانده این قسط/);
      return true;
    }
  );
});

test('Bug 8: payrollTab.js and commitmentsTab.js use openAccountingFormDialog helper instead of unsupported bodyHtml/confirmText/onConfirm on openDialog', () => {
  const payrollSrc = fs.readFileSync(path.resolve('web/src/modules/accountingTabs/payrollTab.js'), 'utf8');
  const commitSrc = fs.readFileSync(path.resolve('web/src/modules/accountingTabs/commitmentsTab.js'), 'utf8');
  const sharedSrc = fs.readFileSync(path.resolve('web/src/modules/accountingTabs/shared.js'), 'utf8');

  assert.equal(sharedSrc.includes('export function openAccountingFormDialog'), true);
  assert.equal(/bodyHtml\s*:/.test(payrollSrc) && payrollSrc.includes('openDialog({'), false);
  assert.equal(/bodyHtml\s*:/.test(commitSrc) && commitSrc.includes('openDialog({'), false);
  assert.equal(payrollSrc.includes('openAccountingFormDialog('), true);
  assert.equal(commitSrc.includes('openAccountingFormDialog('), true);
});
