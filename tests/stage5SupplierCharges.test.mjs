import test from 'node:test';
import assert from 'node:assert/strict';

import {
  accRepo,
  Calc,
  Ledger,
  Reports,
  SupplierDispatch,
  computeBalancesFromCashTxns,
  migrateAccData,
} from '../web/src/core/accountingEngine.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

globalThis.localStorage = globalThis.localStorage || createMemoryStorage();

function buildBaseDataset() {
  const date = '1405/08/10';
  const orders = [
    {
      id: 'ord_ch_1',
      code: '701',
      date,
      customerName: 'مشتری آزمایشی',
      phone: '09120000001',
      product: 'کفش دربی چرم',
      amount: 5000000,
      supplier: 'کارگاه مرکزی',
      paymentMethod: 'نقدی',
      status: 'delivered',
      archived: false,
      parcel: { barcode: 'BC-701', sentAt: date },
    },
    {
      id: 'ord_ch_2',
      code: '702',
      date,
      customerName: 'مشتری لغوشده',
      phone: '09120000002',
      product: 'بوت چرم',
      amount: 4000000,
      supplier: 'کارگاه مرکزی',
      paymentMethod: 'نقدی',
      status: 'cancelled',
      archived: false,
    },
  ];
  const omMap = { ord_ch_2: { cancelled: true } };
  const seed = migrateAccData(
    {
      schemaVersion: 5,
      accounts: [
        { id: 'acc_cash', name: 'صندوق', kind: 'cash', openingBalance: 1000000, openingDate: '1405/08/01', active: true },
        { id: 'acc_bank', name: 'بانک ملت', kind: 'bank', openingBalance: 10000000, openingDate: '1405/08/01', active: true },
      ],
      suppliers: [
        { id: 'sup_c', name: 'کارگاه مرکزی', phone: '09120000099', openingBalance: 500000 },
      ],
      orderFin: {
        ord_ch_1: { orderId: 'ord_ch_1', supplierId: 'sup_c', buy: 3000000, ship: 0, pack: 0, other: 0 },
        ord_ch_2: { orderId: 'ord_ch_2', supplierId: 'sup_c', buy: 2500000, ship: 0, pack: 0, other: 0 },
      },
      supplierCharges: [],
      payments: [],
      expenses: [],
      cashTxns: [],
      periods: {},
    },
    { orders, omMap }
  );
  return { orders, seed, date, omMap };
}

test('Stage 5: supplierCharges adjusts supplier dueBalance, net profit (without double counting), bank balance, and Account 201 trial parity', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    const { orders, seed, date, omMap } = buildBaseDataset();
    accRepo.importSnapshot(seed);

  const summaryBefore = Calc.calculatePeriodSummary({ orders, accData: accRepo.getData(), omMap, cxMap: {}, filters: { month: '1405/08' } });
  const ledgersBefore = Reports.computeSupplierLedgers(orders, accRepo.getData(), omMap);
  const supBefore = ledgersBefore.find((s) => s.id === 'sup_c');
  // Opening 500,000 + Delivered 3,000,000 = 3,500,000
  assert.equal(supBefore.dueBalance, 3500000);
  assert.equal(supBefore.cancelledOrdersCount, 1);

  // ۱) هزینه ارسال ۲۰۰۰۰۰ تومانی با تقسیم نصف (۵۰٪ -> ۱۰۰۰۰۰ سهم تأمین‌کننده)
  const chHalf = accRepo.saveSupplierCharge(
    {
      supplierId: 'sup_c',
      orderId: 'ord_ch_1',
      orderCode: '701',
      reason: 'shipping',
      totalCost: 200000,
      shareMode: 'half',
      payFromAccountId: 'acc_bank',
      date,
      note: 'کرایه پیک مجدد',
    },
    { actor: 'مدیر' }
  );
  assert.equal(chHalf.supplierShare, 100000);
  assert.equal(chHalf.totalCost, 200000);

  // ۲) جریمه‌ی تأخیر خالص ۱۵۰۰۰۰ تومانی بدون خروج نقد از حساب (totalCost = 0)
  const chFine = accRepo.saveSupplierCharge(
    {
      supplierId: 'sup_c',
      reason: 'delay_fine',
      totalCost: 0,
      shareMode: 'custom',
      supplierShare: 150000,
      date,
      note: 'جریمه تأخیر ۳ روزه',
    },
    { actor: 'مدیر' }
  );
  assert.equal(chFine.totalCost, 0);
  assert.equal(chFine.supplierShare, 150000);
  assert.equal(chFine.payFromAccountId, '');

  const dataAfter = accRepo.getData();
  const ledgersAfter = Reports.computeSupplierLedgers(orders, dataAfter, omMap);
  const supAfter = ledgersAfter.find((s) => s.id === 'sup_c');
  // 3,500,000 - (100,000 + 150,000) = 3,250,000
  assert.equal(supAfter.totalSupplierChargesShare, 250000);
  assert.equal(supAfter.totalSupplierChargesCost, 200000);
  assert.equal(supAfter.dueBalance, 3250000);

  // سود: + (100,000 - 200,000) + (150,000 - 0) = +50,000 بدون دوباره‌شماری
  const summaryAfter = Calc.calculatePeriodSummary({ orders, accData: dataAfter, omMap, cxMap: {}, filters: { month: '1405/08' } });
  assert.equal(summaryAfter.supplierChargesNetImpact, 50000);
  assert.equal(summaryAfter.finalProfit - summaryBefore.finalProfit, 50000);
  assert.equal(summaryAfter.expensesTotal, 0); // هزینه اضافی تکراری ساخته نشده

  // موجودی بانک: ۱۰۰۰۰۰۰۰ اولیه + ۵۰۰۰۰۰۰ فروش نقدی ord_ch_1 − ۲۰۰۰۰۰ هزینه = ۱۴۸۰۰۰۰۰
  const balances = computeBalancesFromCashTxns(dataAfter);
  const bank = balances.find((b) => b.id === 'acc_bank');
  assert.equal(bank.computedBalance, 14800000);
  const chTxns = dataAfter.cashTxns.filter((t) => t.source?.type === 'supplier_charge' && !t.deletedAt);
  assert.equal(chTxns.length, 1);

  // ترازنامه آزمایشی و برابری دقیق حساب ۲۰۱ با جمع مانده تأمین‌کننده‌ها و ۱۰۱+۱۰۲ با cashTxns
  const entries = Ledger.buildAutoEntries(summaryAfter, dataAfter);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, 'Trial balance must stay balanced');
  const acc201 = tb.accounts.find((a) => a.code === '201');
  const payableCreditMinusDebit = (acc201?.credit || 0) - (acc201?.debit || 0);
  const sumSuppliersDue = ledgersAfter.reduce((s, x) => s + x.dueBalance, 0);
  assert.equal(payableCreditMinusDebit, sumSuppliersDue);

  const acc101_102 = tb.accounts
    .filter((a) => a.code === '101' || a.code === '102')
    .reduce((s, a) => s + (a.debit - a.credit), 0);
  const cashSum = balances.reduce((s, b) => s + b.computedBalance, 0);
  assert.equal(acc101_102, cashSum);
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});

test('Stage 5: duplicate guard, void/restore/undo, statement CSV & migration safety', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    const { orders, seed, date, omMap } = buildBaseDataset();
    accRepo.importSnapshot(seed);

  const first = accRepo.saveSupplierCharge(
    {
      supplierId: 'sup_c',
      orderId: 'ord_ch_2',
      orderCode: '702',
      reason: 'cancellation',
      totalCost: 120000,
      shareMode: 'all',
      payFromAccountId: 'acc_bank',
      date,
      note: 'هزینه کنسلی سفارش ۷۰۲',
    },
    { actor: 'مدیر' }
  );

  // ثبت تکراری روی همان سفارش و دلیل باید مسدود شود مگر با allowDuplicate
  assert.throws(
    () =>
      accRepo.saveSupplierCharge(
        {
          supplierId: 'sup_c',
          orderId: 'ord_ch_2',
          orderCode: '702',
          reason: 'cancellation',
          totalCost: 120000,
          shareMode: 'all',
          payFromAccountId: 'acc_bank',
          date,
        },
        { actor: 'مدیر' }
      ),
    (err) => err?.code === 'DUPLICATE_SUPPLIER_CHARGE' && err?.existingCharge?.id === first.id
  );

  // ابطال و بازگردانی + چک مانده بانک و بدهی تأمین‌کننده
  accRepo.voidSupplierCharge(first.id, { reason: 'اشتباه ثبت', actor: 'مدیر' });
  let cur = accRepo.getData();
  let ledgers = Reports.computeSupplierLedgers(orders, cur, omMap);
  assert.equal(ledgers.find((s) => s.id === 'sup_c').dueBalance, 3500000);
  assert.equal(computeBalancesFromCashTxns(cur).find((b) => b.id === 'acc_bank').computedBalance, 15000000);

  // بازگردانی با Undo
  assert.equal(accRepo.canUndo(), true);
  accRepo.undoLast();
  cur = accRepo.getData();
  ledgers = Reports.computeSupplierLedgers(orders, cur, omMap);
  assert.equal(ledgers.find((s) => s.id === 'sup_c').dueBalance, 3380000);
  assert.equal(computeBalancesFromCashTxns(cur).find((b) => b.id === 'acc_bank').computedBalance, 14880000);

  // خروجی صورت‌حساب و CSV شامل کسر/جریمه و تعداد کنسلی است
  const st = SupplierDispatch.buildSupplierStatementData(ledgers.find((s) => s.id === 'sup_c'), cur);
  assert.equal(st.totalSupplierChargesShare, 120000);
  assert.equal(st.cancelledOrdersCount, 1);
  const csv = SupplierDispatch.buildSupplierStatementCsv(st, { canSeePrices: true });
  assert.match(csv, /کنسلی سفارش/);
  assert.match(csv, /702/);

  // مهاجرت داده‌ی قدیمی بدون supplierCharges بدون خطا انجام می‌شود
  const migratedOld = migrateAccData({
    schemaVersion: 5,
    accounts: seed.accounts,
    suppliers: seed.suppliers,
  });
  assert.equal(Array.isArray(migratedOld.supplierCharges), true);
  assert.equal(migratedOld.supplierCharges.length, 0);
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});
