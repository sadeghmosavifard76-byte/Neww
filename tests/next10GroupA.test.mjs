import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Bug 1: register form rejects overpayment but accepts an exact payment', async () => {
  const { validateRegisterPayment } = await import('../web/src/modules/orderRegisterPage.js');
  assert.equal(typeof validateRegisterPayment, 'function', 'register payment guard must be exported and wired');
  const source = fs.readFileSync('web/src/modules/orderRegisterPage.js', 'utf8');
  assert.match(source, /validateRegisterPayment\(totals\)/);
  assert.deepEqual(validateRegisterPayment({ paid: 900, finalAmount: 800 }), {
    ok: false,
    error: 'مبلغ پرداختی نمی‌تواند بیشتر از مبلغ نهایی سفارش باشد.',
  });
  assert.equal(validateRegisterPayment({ paid: 800, finalAmount: 800 }).ok, true);
});

test('Bug 2: discounted card sale uses customer-payable base and cancellation reverses linked installments', async () => {
  const { Ledger, createDefaultSettings } = await import('../web/src/core/accountingEngine.js');
  const order = {
    id: 'ord_next10_cash',
    date: '1405/01/01',
    amount: 5_000_000,
    amountToman: 5_000_000,
    grossPrice: 5_000_000,
    discountAmount: 1_000_000,
    paymentMethod: 'card',
    status: 'pending',
    deposit: 0,
  };
  const accData = {
    settings: { ...createDefaultSettings(), posFeeMode: 'net' },
    orderFin: {},
    cashTxns: [],
    accounts: [{ id: 'cash', kind: 'cash' }],
  };
  const desired = Ledger.computeOrderCashTxns(order, accData, {});
  const cashSale = desired.find((txn) => txn.source?.type === 'cash_sale');
  assert.equal(cashSale?.amount, 3_960_000, '4,000,000 customer payable less 1% fee');

  const separateFeeTxns = Ledger.computeOrderCashTxns(order, {
    ...accData,
    settings: { ...accData.settings, posFeeMode: 'separate' },
  }, {});
  assert.equal(separateFeeTxns.find((txn) => txn.source?.type === 'cash_sale')?.amount, 4_000_000);
  assert.equal(separateFeeTxns.find((txn) => txn.source?.type === 'pos_fee')?.amount, 40_000);

  const priorTxns = [
    { id: 'inst-1', source: { type: 'installment', id: 'ord_next10_cash:inst-1:1' }, direction: 'in', amount: 200_000, status: 'confirmed', deletedAt: null },
    { id: 'inst-other', source: { type: 'installment', id: 'ord_next10_cash_2:inst-1:1' }, direction: 'in', amount: 300_000, status: 'confirmed', deletedAt: null },
  ];
  const rebuilt = Ledger.rebuildCashTxnsForOrder('ord_next10_cash', {
    order: { ...order, status: 'cancelled' },
    accData: { ...accData, cashTxns: priorTxns },
  });
  const ownInstallment = rebuilt.cashTxns.find((txn) => txn.id === 'inst-1');
  const otherInstallment = rebuilt.cashTxns.find((txn) => txn.id === 'inst-other');
  assert.ok(ownInstallment.deletedAt, 'cancelled order installment must be reversed');
  assert.equal(ownInstallment.status, 'reversed');
  assert.equal(otherInstallment.deletedAt, null, 'other order installment must remain untouched');

  const activeRebuild = Ledger.rebuildCashTxnsForOrder('ord_next10_cash', {
    order,
    accData: { ...accData, cashTxns: priorTxns },
  });
  assert.equal(activeRebuild.cashTxns.find((txn) => txn.id === 'inst-1').deletedAt, null, 'normal edits must not reverse installments');

  const reversedTxn = { ...ownInstallment, deletedAt: 123, status: 'reversed' };
  const restored = Ledger.rebuildCashTxnsForOrder('ord_next10_cash', {
    order,
    accData: {
      ...accData,
      cashTxns: [reversedTxn],
      orderFin: {
        [order.id]: {
          installments: [{ id: 'inst-1', cashTxnId: 'inst-1', paymentHistory: [{ cashTxnId: 'inst-1' }] }],
        },
      },
    },
    restoreInstallments: true,
  });
  assert.equal(restored.cashTxns[0].deletedAt, null, 'restoring an archived order reactivates its recorded installment payment');
  assert.equal(restored.cashTxns[0].status, 'confirmed');
});

test('Bug 3: return limit subtracts prior refunds and blocks cancelled orders', async () => {
  const { calculateRefundLimit } = await import('../web/src/modules/ordersDetailModal.js');
  assert.equal(typeof calculateRefundLimit, 'function', 'refund limit helper must be available to UI and tests');
  const order = {
    id: 'ord_refund',
    amountToman: 5_000_000,
    discountAmount: 1_000_000,
    returns: [{ refundAmount: 1_500_000 }],
    status: 'pending',
  };
  const limit = calculateRefundLimit(order, { returnAmount: 1_500_000 });
  assert.equal(limit.maxCustomerRefund, 4_000_000);
  assert.equal(limit.totalRefunded, 1_500_000);
  assert.equal(limit.remainingRefundable, 2_500_000);
  assert.equal(limit.isCancelled, false);

  const cancelled = calculateRefundLimit({ ...order, status: 'cancelled' }, { returnAmount: 1_500_000 });
  assert.equal(cancelled.isCancelled, true);
  assert.equal(cancelled.remainingRefundable, 2_500_000);
});

test('Bug 3: return UI permissions match server sync rules for admin, seller stages, and accountant', async () => {
  const { canPersistOrderReturn } = await import('../web/src/modules/ordersDetailModal.js');
  const admin = { role: 'admin', isAdmin: true, permissions: ['*'] };
  const seller = { role: 'staff', permissions: ['orders.edit', 'o.edit'] };
  const accountant = { role: 'accountant', permissions: ['accounting.view'] };
  const accountantWithOrderEdit = { role: 'accountant', permissions: ['accounting.view', 'orders.edit'] };
  const packer = { role: 'packer', permissions: ['w.pack', 'packing.update'] };

  assert.equal(canPersistOrderReturn(admin, { workflow: { stage: 'shipped_awaiting_close' } }), true);
  assert.equal(canPersistOrderReturn(seller, { workflow: { stage: 'awaiting_warehouse' } }), true);
  assert.equal(canPersistOrderReturn(seller, { workflow: { stage: 'shipped_awaiting_close' } }), false);
  assert.equal(canPersistOrderReturn(accountant, { workflow: { stage: 'shipped_awaiting_close' } }), false);
  assert.equal(canPersistOrderReturn(accountantWithOrderEdit, { workflow: { stage: 'shipped_awaiting_close' } }), true);
  assert.equal(canPersistOrderReturn(packer, { workflow: { stage: 'awaiting_warehouse' } }), false);
});

test('Bug 3: return submission rebuilds cash transactions exactly once only for an open period', () => {
  const js = fs.readFileSync('web/src/modules/ordersDetailModal.js', 'utf8');
  assert.match(js, /calculateRefundLimit\(o,\s*crmOm\)/);
  assert.match(js, /rebuildCashTxnsForOrder\(o\.id/);
  assert.match(js, /isPeriodClosed\(o\.date\)/);
  const start = js.indexOf("body.querySelector('#od-return-form')");
  const end = js.indexOf('const curAccAfterRet', start);
  const handler = js.slice(start, end);
  assert.equal((handler.match(/rebuildCashTxnsForOrder\(o\.id/g) || []).length, 1, 'open-period refund rebuild must run exactly once');
  assert.match(handler, /latestRefundLimit\.isCancelled/);
  assert.ok((js.match(/rebuildCashTxnsForOrder\(o\.id/g) || []).length >= 4, 'refund, cancellation, archive, and restore paths must rebuild');
  assert.match(js, /restoreInstallments:\s*true/);
});
