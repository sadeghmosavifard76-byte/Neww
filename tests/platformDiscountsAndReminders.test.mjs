import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccountingRepository,
  Calc,
  Ledger,
  Reports,
  PlatformDiscounts,
  Reminders,
} from '../web/src/core/accountingEngine.js';
import { calculateOrderPaymentStatus } from '../web/src/core/paymentStatus.js';

function createSamplePlatformOrders() {
  return [
    {
      id: 'ord_snap_1',
      code: '1001',
      date: '1405/01/10',
      customerName: 'علی رضایی',
      phone: '09121111111',
      amount: 1_000_000,
      paymentMethod: 'snap',
      status: 'sent',
    },
    {
      id: 'ord_snap_2',
      code: '1002',
      date: '1405/01/12',
      customerName: 'سارا محمدی',
      phone: '09122222222',
      amount: 2_000_000,
      paymentMethod: 'snap',
      status: 'sent',
    },
    {
      id: 'ord_snap_3',
      code: '1003',
      date: '1405/01/15',
      customerName: 'زهرا کریمی',
      phone: '09123333333',
      amount: 500_000,
      paymentMethod: 'snap',
      status: 'sent',
    },
  ];
}

function seedRepoWithOrders(repo, orders, { extraFin = {} } = {}) {
  for (const o of orders) {
    repo.saveOrderFin(
      o.id,
      o.date,
      {
        buy: Math.round((Number(o.amount) || 0) * 0.4),
        payChannel: o.paymentMethod || 'cash',
        ...(extraFin[o.id] || {}),
      },
      { actor: 'تست' }
    );
  }
}

test('Step 9.1: splitDiscountAmount distributes integer Tomans cleanly with remainder on last row', () => {
  const rows = [
    { orderId: 'o1', gross: 1_000_000 },
    { orderId: 'o2', gross: 1_000_000 },
    { orderId: 'o3', gross: 1_000_000 },
  ];
  const equalRes = PlatformDiscounts.splitDiscountAmount(100_000, rows, { mode: 'equal' });
  assert.equal(equalRes.reduce((s, r) => s + r.amount, 0), 100_000);
  assert.deepEqual(
    equalRes.map((r) => r.amount),
    [33_333, 33_333, 33_334]
  );

  const propRows = [
    { orderId: 'a', gross: 1_000_000 },
    { orderId: 'b', gross: 2_000_000 },
    { orderId: 'c', gross: 500_000 },
  ];
  const propRes = PlatformDiscounts.splitDiscountAmount(350_000, propRows, { mode: 'proportional' });
  assert.equal(propRes.reduce((s, r) => s + r.amount, 0), 350_000);
  assert.equal(propRes.every((r) => Number.isInteger(r.amount) && r.amount >= 0), true);
  assert.equal(propRes[1].amount > propRes[0].amount && propRes[0].amount > propRes[2].amount, true);
});

test('Step 9.2: parseDiscountImportTextOrRows and matchDiscountRefsToOrders resolve refs, Rial->Toman, duplicates, and unmatched refs', () => {
  const text = [
    'SNP-991, 250000',
    'SNP-991, 150000', // duplicate ref
    '1002\t500000',
    'UNKNOWN-404, 100000',
    'BADROW, -50',
  ].join('\n');

  const parsed = PlatformDiscounts.parseDiscountImportTextOrRows(text, { isRial: true });
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.entries[0].amount, 25_000); // Rial -> Toman
  assert.equal(parsed.entries[1].amount, 50_000);
  assert.equal(parsed.duplicateRefs.length, 1);
  assert.equal(parsed.invalidRows.length, 1);

  const orders = createSamplePlatformOrders();
  const repo = new AccountingRepository({ fresh: true });
  seedRepoWithOrders(repo, orders, {
    extraFin: {
      ord_snap_1: { platformOrderRef: 'SNP-991' },
    },
  });

  const matched = PlatformDiscounts.matchDiscountRefsToOrders(parsed.entries, {
    orders,
    accData: repo.getData(),
    platform: 'snap',
  });
  assert.equal(matched.matched.length, 2);
  assert.equal(matched.matched[0].order.id, 'ord_snap_1');
  assert.equal(matched.matched[1].order.id, 'ord_snap_2');
  assert.equal(matched.unmatched.length, 1);
  assert.equal(matched.unmatched[0].ref, 'UNKNOWN-404');
});

test('Step 9.3: applyDiscountBatch updates commission, receivable, profit, balanced trial balance, and account 103 === receivables', () => {
  const repo = new AccountingRepository({ fresh: true });
  const orders = createSamplePlatformOrders();
  seedRepoWithOrders(repo, orders);

  const beforeSnap = repo.getData();
  const beforeSummary = Calc.calculatePeriodSummary({
    orders,
    accData: beforeSnap,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  const beforeRec = Reports.computeReceivables(orders, beforeSnap, {});
  assert.ok(beforeSummary.totalCommission > 140_000);

  const preview = PlatformDiscounts.previewDiscountBatch({
    mode: 'bulk',
    platform: 'snap',
    fromDate: '1405/01/01',
    toDate: '1405/01/31',
    totalAmount: 140_000,
    splitMode: 'proportional',
    orders,
    accData: beforeSnap,
    isPeriodClosedFn: (d) => repo.isPeriodClosed(d),
  });
  assert.equal(preview.totals.totalDiscount, 140_000);
  assert.equal(preview.rows.length, 3);
  assert.equal(
    preview.rows.reduce((s, r) => s + r.commissionAfter, 0),
    beforeSummary.totalCommission - 140_000
  );

  const batch = repo.applyDiscountBatch(preview, {
    reason: 'تخفیف ماهانه کارمزد اسنپ‌پی فروردین',
    orders,
    actor: 'حسابدار',
  });
  assert.equal(batch.status, 'applied');

  const snap = repo.getData();
  const afterSummary = Calc.calculatePeriodSummary({
    orders,
    accData: snap,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  assert.equal(afterSummary.platformDiscountsTotal, 140_000);
  assert.equal(afterSummary.totalCommission, beforeSummary.totalCommission - 140_000);
  assert.equal(afterSummary.ordersProfit, beforeSummary.ordersProfit + 140_000);

  const afterRec = Reports.computeReceivables(orders, snap, {});
  assert.equal(afterRec.totals.netPlatformBalance, beforeRec.totals.netPlatformBalance + 140_000);

  const entries = Ledger.buildAutoEntries(afterSummary, snap);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, 'Trial balance must stay balanced');
  assert.equal(tb.totalDebit, tb.totalCredit);
  const acc103 = tb.accounts.find((a) => a.code === '103');
  assert.equal(acc103.balance, afterRec.totals.netPlatformBalance, 'Account 103 balance must equal netPlatformBalance');
});

test('Step 9.4: closed month blocks direct apply unless current_month_adjustment is selected, preserving closed month report', () => {
  const repo = new AccountingRepository({ fresh: true });
  const orders = createSamplePlatformOrders();
  seedRepoWithOrders(repo, orders);

  const closedSummaryBefore = Calc.calculatePeriodSummary({
    orders,
    accData: repo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  repo.closePeriod('1405/01', 'مدیر', { isAdmin: true, permissions: ['*'] });

  const preview = PlatformDiscounts.previewDiscountBatch({
    mode: 'bulk',
    platform: 'snap',
    fromDate: '1405/01/01',
    toDate: '1405/01/31',
    totalAmount: 70_000,
    splitMode: 'proportional',
    orders,
    accData: repo.getData(),
    isPeriodClosedFn: (d) => repo.isPeriodClosed(d),
  });
  assert.equal(preview.closedMonths.includes('1405/01'), true);

  assert.throws(
    () =>
      repo.applyDiscountBatch(preview, {
        reason: 'تست دوره بسته',
        closedPeriodMode: 'block',
        orders,
      }),
    /بسته است/
  );

  const batch = repo.applyDiscountBatch(preview, {
    reason: 'تعدیل تخفیف فروردین در اردیبهشت',
    closedPeriodMode: 'current_month_adjustment',
    adjustmentDate: '1405/02/05',
    orders,
  });
  assert.equal(batch.isPriorPeriodAdjustment, true);
  assert.equal(batch.adjustmentDate, '1405/02/05');

  const snap = repo.getData();
  const closedSummaryAfter = Calc.calculatePeriodSummary({
    orders,
    accData: snap,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  assert.equal(closedSummaryAfter.ordersProfit, closedSummaryBefore.ordersProfit, 'Closed month profit must remain frozen');

  const openMonthSummary = Calc.calculatePeriodSummary({
    orders,
    accData: snap,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/02/01', endDate: '1405/02/31' },
  });
  assert.equal(openMonthSummary.priorPeriodDiscountsTotal, 70_000);
  assert.equal(openMonthSummary.ordersProfit, 70_000);

  const tb = Ledger.computeTrialBalance(Ledger.buildAutoEntries(openMonthSummary, snap));
  assert.equal(tb.balanced, true);
});

test('Step 9.5 & 9.6: settled order discount generates credit refund without inflating bank 102, prevents double-apply, and revertDiscountBatch + undo cleanly reverse', () => {
  const repo = new AccountingRepository({ fresh: true });
  const orders = createSamplePlatformOrders();
  seedRepoWithOrders(repo, orders);

  const bankAccId = repo.getData().accounts[0].id;
  const rec0 = Reports.computeReceivables(orders, repo.getData(), {});
  const platSnap0 = rec0.platforms.find((p) => p.platform === 'snap');
  const ord1Rec = platSnap0.orders.find((o) => o.orderId === 'ord_snap_1');
  const fullNet1 = ord1Rec.remainingOrderNet;

  const st = repo.saveSettlement({
    platform: 'snap',
    kind: 'weekly',
    receivedDate: '1405/01/25',
    amount: fullNet1,
    accountId: bankAccId,
    allocations: [{ orderId: 'ord_snap_1', amount: fullNet1 }],
    note: 'تسویه کامل اولیه',
  });
  repo.confirmSettlement(st.id);

  const snap0 = repo.getData();
  const summary0 = Calc.calculatePeriodSummary({
    orders,
    accData: snap0,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  const tbBefore = Ledger.computeTrialBalance(Ledger.buildAutoEntries(summary0, snap0));
  const bank102Before = tbBefore.accounts.find((a) => a.code === '102')?.balance || 0;

  const preview = PlatformDiscounts.previewDiscountBatch({
    mode: 'bulk',
    platform: 'snap',
    fromDate: '1405/01/01',
    toDate: '1405/01/31',
    totalAmount: 100_000,
    splitMode: 'selected',
    selectedOrderIds: ['ord_snap_1'],
    orders,
    accData: snap0,
    isPeriodClosedFn: (d) => repo.isPeriodClosed(d),
  });
  assert.equal(preview.totals.settledCreditTotal, 100_000);

  const batch = repo.applyDiscountBatch(preview, {
    reason: 'تخفیف پس از تسویه سفارش ۱۰۰۱',
    orders,
  });
  assert.equal(batch.settledCreditTotal, 100_000);

  const snapAfter = repo.getData();
  const recAfter = Reports.computeReceivables(orders, snapAfter, {});
  assert.equal(recAfter.totals.settledCreditRefundTotal, 100_000);

  const summaryAfter = Calc.calculatePeriodSummary({
    orders,
    accData: snapAfter,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  const tbAfter = Ledger.computeTrialBalance(Ledger.buildAutoEntries(summaryAfter, snapAfter));
  const bank102After = tbAfter.accounts.find((a) => a.code === '102')?.balance || 0;
  assert.equal(bank102After, bank102Before, 'Bank 102 must NOT inflate before actual cash receipt');
  assert.equal(tbAfter.accounts.find((a) => a.code === '103').balance, recAfter.totals.netPlatformBalance);

  // Double-apply prevention (by ID and by identical signature)
  assert.throws(
    () => repo.applyDiscountBatch({ ...preview, id: batch.id }, { reason: 'تکراری', orders }),
    /قبلاً اعمال شده/
  );
  assert.throws(
    () => repo.applyDiscountBatch({ ...preview }, { reason: 'تکراری امضا', orders }),
    /قبلاً اعمال شده/
  );

  // Undo apply restores clean state
  repo.undoLast();
  assert.equal((repo.getData().discountBatches || []).filter((b) => b.status === 'applied').length, 0);

  // Re-apply then revert via revertDiscountBatch
  const batch2 = repo.applyDiscountBatch(preview, { reason: 'اعمال مجدد برای تست لغو', orders });
  const reverted = repo.revertDiscountBatch(batch2.id, { reason: 'اشتباه کاربری' });
  assert.equal(reverted.status, 'reverted');
  assert.equal(repo.getData().orderFin.ord_snap_1.platformDiscount, 0);

  const snapRev = repo.getData();
  const summaryRev = Calc.calculatePeriodSummary({
    orders,
    accData: snapRev,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  const tbReverted = Ledger.computeTrialBalance(Ledger.buildAutoEntries(summaryRev, snapRev));
  assert.equal(tbReverted.balanced, true);
  assert.equal(
    tbReverted.accounts.find((a) => a.code === '103').balance,
    Reports.computeReceivables(orders, snapRev, {}).totals.netPlatformBalance
  );
});

test('Step 10.1: Jalali calendar arithmetic handles Esfand 29/30 leap vs non-leap and 31-day Shahrivar->Mehr clamp', () => {
  assert.equal(Reminders.addJalaliDays('1405/12/29', 1), '1406/01/01'); // 1405 non-leap year
  assert.equal(Reminders.addJalaliDays('1403/12/29', 1), '1403/12/30'); // 1403 leap year
  assert.equal(Reminders.addJalaliDays('1403/12/30', 1), '1404/01/01');
  assert.equal(Reminders.addJalaliDays('1405/06/31', 1), '1405/07/01');
  assert.equal(Reminders.addJalaliMonths('1405/06/31', 1), '1405/07/30');
  assert.equal(Reminders.addJalaliMonths('1405/11/30', 1), '1405/12/29');

  const schedule = Reminders.buildInstallmentSchedule({
    payableRemaining: 1_000_000,
    count: 3,
    startDate: '1405/06/31',
    intervalDays: 0,
    intervalMonths: 1,
  });
  assert.equal(schedule.length, 3);
  assert.equal(schedule.reduce((s, it) => s + it.amount, 0), 1_000_000);
  assert.deepEqual(
    schedule.map((it) => it.dueDate),
    ['1405/06/31', '1405/07/30', '1405/08/30']
  );
});

test('Step 10.2 & 10.3: computeDue catches simultaneous multi-source reminders, applies snooze suppression, and updates partial installment payment cleanly', () => {
  const repo = new AccountingRepository({ fresh: true });
  const orders = [
    {
      id: 'ord_dep_1',
      code: '2001',
      date: '1405/01/01',
      customerName: 'مهدی حسینی',
      phone: '09124444444',
      amount: 1_500_000,
      deposit: 500_000,
      paymentMethod: 'deposit',
      status: 'sent',
    },
    {
      id: 'ord_dep_stale',
      code: '2002',
      date: '1405/01/01',
      customerName: 'نرگس راد',
      phone: '09125555555',
      amount: 800_000,
      deposit: 200_000,
      paymentMethod: 'deposit',
      status: 'sent',
    },
  ];
  const omMap = {
    ord_dep_1: { payment: 'deposit', depositOnly: true },
    ord_dep_stale: { payment: 'deposit', depositOnly: true },
  };

  repo.saveOrderInstallments(
    'ord_dep_1',
    orders[0].date,
    [
      { id: 'inst_1', dueDate: '1405/01/15', amount: 500_000 },
      { id: 'inst_2', dueDate: '1405/02/15', amount: 500_000 },
    ],
    { order: orders[0], om: omMap.ord_dep_1 }
  );

  // Add cheque due & supplier delivery with open balance
  repo.saveCheque({
    no: 'CHK-77',
    dir: 'out',
    partyName: 'تامین چرم تبریز',
    amount: 400_000,
    due: '1405/01/15',
    status: 'pending',
  });
  const sup = repo.saveSupplier({ name: 'چرم پارس' });
  repo.saveSupplierDelivery({
    supplierId: sup.id,
    deliveredAt: '1405/01/15',
    mode: 'courier',
    lines: [
      {
        orderId: 'ord_dep_1',
        name: 'کفش چرم',
        qtyDelivered: 1,
        unitBuyPrice: 300_000,
      },
    ],
  });

  const dueRes = Reminders.computeDue('1405/01/15', {
    accData: repo.getData(),
    orders,
    omMap,
  });

  const all = [...dueRes.overdue, ...dueRes.today, ...dueRes.upcoming];
  assert.ok(all.some((r) => r.type === 'installment' && r.orderId === 'ord_dep_1' && r.bucket === 'today'));
  assert.ok(all.some((r) => r.type === 'follow_up' && r.orderId === 'ord_dep_stale' && r.bucket === 'overdue'));
  assert.ok(all.some((r) => r.type === 'cheque_due' && r.bucket === 'today'));
  assert.ok(all.some((r) => r.type === 'supplier_settle' && r.bucket === 'today'));

  // Snooze installment 1 until 1405/01/20 -> suppressed on 1405/01/15, wakes up on 1405/01/20
  const instRem = dueRes.today.find((r) => r.type === 'installment' && r.installmentId === 'inst_1');
  repo.snoozeReminder(instRem, '1405/01/20', { todayIso: '1405/01/15', actor: 'اپراتور' });

  const whileSnoozed = Reminders.computeDue('1405/01/15', { accData: repo.getData(), orders, omMap });
  assert.equal(
    [...whileSnoozed.overdue, ...whileSnoozed.today, ...whileSnoozed.upcoming].some((r) => r.id === instRem.id),
    false,
    'Snoozed reminder must stay suppressed before snoozedUntil'
  );

  const afterWake = Reminders.computeDue('1405/01/20', { accData: repo.getData(), orders, omMap });
  assert.equal(
    afterWake.today.some((r) => r.id === instRem.id),
    true,
    'Snoozed reminder must reappear in today when today === snoozedUntil'
  );
  const afterWakeOverdue = Reminders.computeDue('1405/01/21', { accData: repo.getData(), orders, omMap });
  assert.equal(
    afterWakeOverdue.overdue.some((r) => r.id === instRem.id),
    true,
    'Snoozed reminder must become overdue after snoozedUntil passes'
  );

  // Partial payment of inst_1 (200,000 out of 500,000) keeps installment & reminder open with updated remainder
  const partPay = repo.recordInstallmentPayment('ord_dep_1', 'inst_1', {
    amount: 200_000,
    paidAt: '1405/01/16',
    order: orders[0],
  });
  assert.equal(partPay.installment.status, 'partial');
  assert.equal(partPay.installment.paidAmount, 200_000);

  const payStatusMid = calculateOrderPaymentStatus(orders[0], omMap.ord_dep_1, repo.getData().orderFin.ord_dep_1);
  assert.equal(payStatusMid.paid, 700_000); // 500k deposit + 200k installment
  assert.equal(payStatusMid.remaining, 800_000);

  // Full remaining payment of inst_1 (300,000) completes installment and removes its open reminder
  const fullPay = repo.recordInstallmentPayment('ord_dep_1', 'inst_1', {
    amount: 300_000,
    paidAt: '1405/01/17',
    order: orders[0],
  });
  assert.equal(fullPay.installment.status, 'paid');

  const dueAfterFull = Reminders.computeDue('1405/01/20', { accData: repo.getData(), orders, omMap });
  assert.equal(
    [...dueAfterFull.overdue, ...dueAfterFull.today].some((r) => r.installmentId === 'inst_1'),
    false,
    'Paid installment must no longer appear as due'
  );
});

test('Step 10.4: sanitizeReminderForRole hides financial/profit/supplier/cheque details from staff while keeping contact & installment info', () => {
  const instRem = {
    id: 'auto_inst_1',
    type: 'installment',
    title: 'قسط سفارش #2001',
    dueAt: '1405/01/15',
    customerName: 'مهدی حسینی',
    customerPhone: '09124444444',
    orderCode: '2001',
    amount: 500_000,
    remaining: 300_000,
    profit: 450_000,
    buy: 600_000,
    bankBalance: 12_000_000,
  };
  const staffRole = { isAdmin: false, permissions: ['orders.view', 'crm.create'] };
  const adminRole = { isAdmin: true, permissions: ['*'] };

  const sanitizedStaff = Reminders.sanitizeReminderForRole(instRem, staffRole);
  assert.equal(sanitizedStaff.customerName, 'مهدی حسینی');
  assert.equal(sanitizedStaff.customerPhone, '09124444444');
  assert.equal(sanitizedStaff.orderCode, '2001');
  assert.equal(sanitizedStaff.amount, 500_000);
  assert.equal(sanitizedStaff.remaining, 300_000);
  assert.equal('profit' in sanitizedStaff, false);
  assert.equal('buy' in sanitizedStaff, false);
  assert.equal('bankBalance' in sanitizedStaff, false);

  // Sensitive finance reminder types are completely hidden from ordinary staff
  assert.equal(Reminders.sanitizeReminderForRole({ id: 'sup1', type: 'supplier_settle' }, staffRole), null);
  assert.equal(Reminders.sanitizeReminderForRole({ id: 'chk1', type: 'cheque_due' }, staffRole), null);

  const sanitizedAdmin = Reminders.sanitizeReminderForRole(instRem, adminRole);
  assert.equal(sanitizedAdmin.profit, 450_000);
});
