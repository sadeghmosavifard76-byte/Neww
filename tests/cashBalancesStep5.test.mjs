/**
 * تست‌های جامع گام ۵ — دفتر دقیق نقدینگی و گردش واقعی حساب‌ها (Cash Ledger + Running Balance + Anomalies + Trial Balance Parity)
 *
 * اجرا: node --test tests/cashBalancesStep5.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Calc,
  Ledger,
  Reports,
  accRepo,
  migrateAccData,
  createDefaultSettings,
} from '../web/src/core/accountingEngine.js';

function createFreshAccState(overrides = {}) {
  const { settings: settingsOverride, accounts: accountsOverride, ...rest } = overrides;
  accRepo.importSnapshot(
    migrateAccData({
      schemaVersion: 6,
      settings: {
        ...createDefaultSettings(),
        pct: { ...createDefaultSettings().pct, cash: 0, vat: 0, tax: 0 },
        posFeeMode: 'net',
        defaultAccountByChannel: {
          cash: 'acc_cash_1',
          pos: 'acc_bank_1',
          card: 'acc_bank_1',
          deposit: 'acc_bank_1',
          snap: 'acc_bank_1',
          digi: 'acc_bank_1',
          torob: 'acc_bank_1',
        },
        ...(settingsOverride || {}),
      },
      accounts: accountsOverride || [
        { id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 10_000_000, openingDate: '1404/01/01', active: true },
        { id: 'acc_cash_1', name: 'صندوق فروشگاه', kind: 'cash', openingBalance: 2_000_000, openingDate: '1404/01/01', active: true },
      ],
      platformConfigs: [
        {
          id: 'plat_snap',
          key: 'snap',
          label: 'اسنپ‌پی',
          isInstallment: true,
          feeBp: 1100,
          feeSchedule: [{ id: 'fs_snap', fromDate: '1404/01/01', toDate: null, feeBp: 1100, note: '۱۱٪' }],
          settleCycle: 'weekly',
          defaultAccountId: 'acc_bank_1',
          active: true,
        },
      ],
      ...rest,
    })
  );
  return accRepo.getData();
}

test('گام ۵ — سناریوی کامل: فروش نقدی ۳م + بیعانه ۱م + تسویه اسنپ‌پی ۴.۴۵م + هزینه ۵۰۰هـ + برداشت مالک ۱م + انتقال ۲م', () => {
  createFreshAccState();
  // موجودی اولیه: بانک ملت = 10,000,000 | صندوق = 2,000,000 | جمع = 12,000,000

  const orders = [
    // ۱. فروش نقدی ۳,۰۰۰,۰۰۰ تومان به صندوق
    {
      id: 'ord_cash_1',
      oc: '501',
      date: '1404/02/05',
      customerName: 'علی رضایی',
      product: 'کفش دربی مشکی',
      amount: 3_000_000,
      paymentMethod: 'نقد',
      supplier: 'انبار خودمان',
      status: 'pending',
    },
    // ۲. سفارش ۵,۰۰۰,۰۰۰ با بیعانه ۱,۰۰۰,۰۰۰ به بانک ملت
    {
      id: 'ord_dep_1',
      oc: '502',
      date: '1404/02/06',
      customerName: 'مریم شریفی',
      product: 'بوت چرم',
      amount: 5_000_000,
      deposit: 1_000_000,
      paymentMethod: 'کارت‌به‌کارت',
      supplier: 'انبار خودمان',
      status: 'pending',
    },
    // ۳. فروش اسنپ‌پی ۵,۰۰۰,۰۰۰ (نباید تا زمان تسویه وارد نقدی شود)
    {
      id: 'ord_snap_1',
      oc: '503',
      date: '1404/02/06',
      customerName: 'سینا محمدی',
      product: 'کفش لوفر',
      amount: 5_000_000,
      paymentMethod: 'snap',
      supplier: 'انبار خودمان',
      status: 'pending',
    },
  ];

  const omMap = {
    ord_dep_1: { depositOnly: true },
  };

  // ذخیره orderFin برای حساب نقدی و همگام‌سازی سفارش‌ها
  accRepo.saveOrderFin('ord_cash_1', '1404/02/05', { buy: 0, sourcing: 'warehouse', cashAccountId: 'acc_cash_1' }, { actor: 'مدیر' });
  accRepo.saveOrderFin('ord_dep_1', '1404/02/06', { buy: 0, sourcing: 'warehouse', cashAccountId: 'acc_bank_1' }, { actor: 'مدیر' });
  accRepo.saveOrderFin('ord_snap_1', '1404/02/06', { buy: 0, sourcing: 'warehouse' }, { actor: 'مدیر' });
  accRepo.syncOrdersCashTxns(orders, omMap, { actor: 'مدیر' });

  // اطمینان از اینکه فروش اسنپ‌پی هیچ cash_sale تولید نکرده است
  const afterSyncTxns = accRepo.getData().cashTxns.filter((t) => !t.deletedAt && t.status === 'confirmed');
  assert.equal(afterSyncTxns.some((t) => t.source?.id === 'ord_snap_1'), false, 'فروش پلتفرمی نباید تراکنش فروش نقدی بسازد');

  // ۴. تسویه تأییدشده اسنپ‌پی به مبلغ ۴,۴۵۰,۰۰۰ به بانک ملت
  const st = accRepo.saveSettlement(
    {
      platform: 'snap',
      kind: 'weekly',
      amount: 4_450_000,
      receivedDate: '1404/02/08',
      accountId: 'acc_bank_1',
      allocations: [{ orderId: 'ord_snap_1', amount: 4_450_000 }],
      note: 'تسویه هفتگی اسنپ‌پی',
    },
    { actor: 'مدیر' }
  );
  accRepo.confirmSettlement(st.id, { actor: 'مدیر' });

  // ۵. هزینه ۵۰۰,۰۰۰ از صندوق
  accRepo.saveExpense(
    {
      title: 'بسته‌بندی و کارتن',
      amount: 500_000,
      date: '1404/02/09',
      type: 'pack',
      accountId: 'acc_cash_1',
    },
    { actor: 'مدیر' }
  );

  // ۶. برداشت مالک ۱,۰۰۰,۰۰۰ از بانک ملت
  accRepo.addPayment(
    {
      kind: 'owner_draw',
      from: 'acc_bank_1',
      amount: 1_000_000,
      date: '1404/02/10',
      note: 'برداشت شخصی مالک',
    },
    'مدیر'
  );

  // ۷. انتقال ۲,۰۰۰,۰۰۰ از بانک ملت به صندوق
  accRepo.addPayment(
    {
      kind: 'transfer',
      from: 'acc_bank_1',
      to: 'acc_cash_1',
      amount: 2_000_000,
      date: '1404/02/11',
      note: 'شارژ صندوق',
    },
    'مدیر'
  );

  const accData = accRepo.getData();
  const balances = Reports.computeAccountBalances(orders, accData, omMap);
  const bank = balances.find((a) => a.id === 'acc_bank_1');
  const cash = balances.find((a) => a.id === 'acc_cash_1');

  // بانک ملت: 10,000,000 + 1,000,000 (بیعانه) + 4,450,000 (تسویه اسنپ) - 1,000,000 (مالک) - 2,000,000 (انتقال) = 12,450,000
  assert.equal(bank.computedBalance, 12_450_000, 'موجودی بانک ملت باید دقیقاً ۱۲,۴۵۰,۰۰۰ باشد');
  // صندوق: 2,000,000 + 3,000,000 (فروش نقدی) - 500,000 (هزینه) + 2,000,000 (انتقال) = 6,500,000
  assert.equal(cash.computedBalance, 6_500_000, 'موجودی صندوق باید دقیقاً ۶,۵۰۰,۰۰۰ باشد');
  // کل نقدینگی = 18,950,000 (جمع اولیه 12م + 3م + 1م + 4.45م - 0.5م - 1م = 18.95م؛ انتقال خنثی است)
  assert.equal(bank.computedBalance + cash.computedBalance, 18_950_000);

  // بررسی برابری با دفتر روزنامه و ترازنامه آزمایشی: (101 + 102) === مجموع computedBalance حساب‌ها
  const summary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap,
    cxMap: {},
    filters: { startDate: '1404/01/01', endDate: '1404/12/29' },
  });
  const entries = Ledger.buildAutoEntries(summary, accData);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, 'ترازنامه آزمایشی باید کاملاً تراز باشد');
  const acc101 = tb.accounts.find((a) => a.code === '101');
  const acc102 = tb.accounts.find((a) => a.code === '102');
  assert.equal(
    (acc101?.balance || 0) + (acc102?.balance || 0),
    bank.computedBalance + cash.computedBalance,
    'جمع مانده ۱۰۱ و ۱۰۲ در ترازنامه باید دقیقاً برابر جمع موجودی حساب‌های نقد و بانک باشد'
  );
});

test('گام ۵ — کارمزد پوز در هر دو حالت net و separate دقیقاً موجودی نهایی یکسان می‌دهد', () => {
  const order = {
    id: 'ord_pos_1',
    oc: '601',
    date: '1404/03/01',
    customerName: 'کاوه',
    product: 'کفش چرم',
    amount: 2_000_000,
    paymentMethod: 'پوز',
    supplier: 'انبار خودمان',
  };

  // حالت net: 2,000,000 - 1% (20,000) = 1,980,000 یک ردیف ورودی
  createFreshAccState({
    accounts: [{ id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 0, openingDate: '1404/01/01' }],
    settings: {
      pct: { ...createDefaultSettings().pct, cash: 100, vat: 0, tax: 0 },
      posFeeMode: 'net',
      defaultAccountByChannel: { pos: 'acc_bank_1', cash: 'acc_bank_1' },
    },
  });
  accRepo.rebuildCashTxnsForOrder(order.id, { order, omMap: {}, actor: 'مدیر' });
  const netTxns = accRepo.getData().cashTxns.filter((t) => !t.deletedAt && t.status === 'confirmed');
  const netBal = Reports.computeAccountBalances([order], accRepo.getData(), {})[0].computedBalance;
  assert.equal(netTxns.length, 1);
  assert.equal(netBal, 1_980_000);

  // حالت separate: +2,000,000 فروش + -20,000 کارمزد پوز = 1,980,000
  createFreshAccState({
    accounts: [{ id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 0, openingDate: '1404/01/01' }],
    settings: {
      pct: { ...createDefaultSettings().pct, cash: 100, vat: 0, tax: 0 },
      posFeeMode: 'separate',
      defaultAccountByChannel: { pos: 'acc_bank_1', cash: 'acc_bank_1' },
    },
  });
  accRepo.rebuildCashTxnsForOrder(order.id, { order, omMap: {}, actor: 'مدیر' });
  const sepTxns = accRepo.getData().cashTxns.filter((t) => !t.deletedAt && t.status === 'confirmed');
  const sepBal = Reports.computeAccountBalances([order], accRepo.getData(), {})[0].computedBalance;
  assert.equal(sepTxns.length, 2);
  assert.equal(sepTxns.some((t) => t.source?.type === 'pos_fee' && t.direction === 'out' && t.amount === 20_000), true);
  assert.equal(sepBal, 1_980_000);
});

test('گام ۵ — ویرایش مبلغ سفارش، تغییر روش پرداخت به اسنپ‌پی، مرجوعی نقدی، چک وصول/برگشتی و ایدمپوتنسی بازسازی', () => {
  createFreshAccState({
    accounts: [{ id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 5_000_000, openingDate: '1404/01/01' }],
    settings: { defaultAccountByChannel: { cash: 'acc_bank_1', card: 'acc_bank_1', pos: 'acc_bank_1' } },
  });

  // فروش هوایی (بدون تأمین‌کننده و بدون انبار) ۲,۰۰۰,۰۰۰
  const order = {
    id: 'ord_air_1',
    oc: '701',
    date: '1404/03/05',
    customerName: 'مشتری هوایی',
    product: 'ارسال مستقیم',
    amount: 2_000_000,
    paymentMethod: 'کارت‌به‌کارت',
    supplier: '',
  };
  accRepo.rebuildCashTxnsForOrder(order.id, { order, omMap: {}, actor: 'مدیر' });
  // فراخوانی مجدد باید کاملاً ایدمپوتنت باشد
  const again = accRepo.rebuildCashTxnsForOrder(order.id, { order, omMap: {}, actor: 'مدیر' });
  assert.equal(again.changed, false);
  assert.equal(Reports.computeAccountBalances([order], accRepo.getData(), {})[0].computedBalance, 7_000_000);

  // ویرایش مبلغ سفارش از ۲م به ۲.۵م
  const edited = { ...order, amount: 2_500_000 };
  accRepo.rebuildCashTxnsForOrder(edited.id, { order: edited, omMap: {}, actor: 'مدیر' });
  assert.equal(Reports.computeAccountBalances([edited], accRepo.getData(), {})[0].computedBalance, 7_500_000);

  // ثبت بازپرداخت نقدی ۱,۰۰۰,۰۰۰ برای مرجوعی
  accRepo.saveOrderFin(edited.id, edited.date, { cashRefundAmount: 1_000_000, cashRefundAccountId: 'acc_bank_1', refundDate: '1404/03/06' }, { actor: 'مدیر' });
  accRepo.rebuildCashTxnsForOrder(edited.id, { order: edited, omMap: { [edited.id]: { type: 'return', returnAmount: 1_000_000 } }, actor: 'مدیر' });
  assert.equal(Reports.computeAccountBalances([edited], accRepo.getData(), {})[0].computedBalance, 6_500_000);

  // تغییر روش پرداخت به اسنپ‌پی -> تراکنش نقدی فروش برگشت (reversed) می‌شود
  const switchedToSnap = { ...edited, paymentMethod: 'snap' };
  accRepo.saveOrderFin(edited.id, edited.date, { cashRefundAmount: 0 }, { actor: 'مدیر' });
  accRepo.rebuildCashTxnsForOrder(switchedToSnap.id, { order: switchedToSnap, omMap: {}, actor: 'مدیر' });
  assert.equal(Reports.computeAccountBalances([switchedToSnap], accRepo.getData(), {})[0].computedBalance, 5_000_000);

  // چک دریافتی: تا وقتی pending است اثر ندارد؛ وقتی cleared شد به حساب اضافه می‌شود؛ اگر برگشتی شد کسر/برگشت می‌شود
  const chq = accRepo.saveCheque(
    {
      dir: 'in',
      no: '123456',
      bank: 'ملت',
      amount: 1_500_000,
      due: '1404/03/20',
      partyName: 'مشتری عمده',
      accountId: 'acc_bank_1',
    },
    'مدیر'
  );
  assert.equal(Reports.computeAccountBalances([switchedToSnap], accRepo.getData(), {})[0].computedBalance, 5_000_000);

  accRepo.updateChequeStatus(chq.id, 'cleared', 'مدیر');
  assert.equal(Reports.computeAccountBalances([switchedToSnap], accRepo.getData(), {})[0].computedBalance, 6_500_000);

  accRepo.updateChequeStatus(chq.id, 'bounced', 'مدیر');
  assert.equal(Reports.computeAccountBalances([switchedToSnap], accRepo.getData(), {})[0].computedBalance, 5_000_000);
});

test('گام ۵ — دفتر ریز گردش (Running Balance) و شناسایی خودکار ناهنجاری‌های نقدینگی', () => {
  createFreshAccState({
    accounts: [{ id: 'acc_cash_1', name: 'صندوق', kind: 'cash', openingBalance: 1_000_000, openingDate: '1404/01/01' }],
  });

  // واریز دستی ۵۰۰,۰۰۰
  accRepo.addCashTxn(
    {
      accountId: 'acc_cash_1',
      direction: 'in',
      amount: 500_000,
      date: '1404/04/01',
      source: { type: 'manual', id: '' },
      note: 'واریز روز اول',
    },
    { actor: 'مدیر' }
  );
  // دو برداشت یکسانِ مشکوک به تکراری در همان روز (که همچنین مانده را منفی می‌کند!)
  accRepo.addCashTxn(
    {
      accountId: 'acc_cash_1',
      direction: 'out',
      amount: 900_000,
      date: '1404/04/02',
      source: { type: 'manual', id: '' },
      note: 'برداشت تکراری ۱',
    },
    { actor: 'مدیر' }
  );
  accRepo.addCashTxn(
    {
      accountId: 'acc_cash_1',
      direction: 'out',
      amount: 900_000,
      date: '1404/04/02',
      source: { type: 'manual', id: '' },
      note: 'برداشت تکراری ۲',
    },
    { actor: 'مدیر' }
  );
  // یک تسویه پیش‌نویس با تصویر رسید (بدون تراکنش تأییدشده -> ناهنجاری receipt_without_txn)
  accRepo.saveSettlement(
    {
      platform: 'snap',
      kind: 'weekly',
      amount: 700_000,
      receivedDate: '1404/04/03',
      accountId: 'acc_cash_1',
      status: 'draft',
      receiptImageId: 'rcp_test_001',
      note: 'تسویه پیش‌نویس با عکس',
    },
    { actor: 'مدیر' }
  );

  const accData = accRepo.getData();
  const ledger = Reports.computeCashLedger(accData, { accountId: 'acc_cash_1' });
  assert.equal(ledger.rows.length, 3);
  assert.equal(ledger.totalIn, 500_000);
  assert.equal(ledger.totalOut, 1_800_000);
  assert.equal(ledger.netDelta, -1_300_000);

  // ردیف‌ها نزولی‌اند (جدیدترین اول) اما balanceBefore/balanceAfter روی کل تاریخچه زمانی محاسبه شده‌اند
  const oldest = ledger.rows[ledger.rows.length - 1];
  const newest = ledger.rows[0];
  assert.equal(oldest.balanceBefore, 1_000_000);
  assert.equal(oldest.balanceAfter, 1_500_000);
  assert.equal(newest.balanceAfter, -300_000);

  // فیلتر کردن نباید balanceBefore/balanceAfter واقعی را خراب کند
  const filtered = Reports.computeCashLedger(accData, { accountId: 'acc_cash_1', fromDate: '1404/04/02' });
  assert.equal(filtered.rows.length, 2);
  assert.equal(filtered.rows[0].balanceAfter, -300_000);

  // شناسایی هر ۳ نوع ناهنجاری
  const balances = Reports.computeAccountBalances([], accData, {});
  const anomalies = Reports.detectCashAnomalies(accData, balances);
  assert.equal(anomalies.some((a) => a.kind === 'negative_balance'), true, 'باید موجودی منفی را شناسایی کند');
  assert.equal(anomalies.some((a) => a.kind === 'suspected_duplicate'), true, 'باید تراکنش مشکوک به تکرار را شناسایی کند');
  assert.equal(anomalies.some((a) => a.kind === 'receipt_without_txn'), true, 'باید رسید بدون تراکنش تأییدشده را شناسایی کند');
});
