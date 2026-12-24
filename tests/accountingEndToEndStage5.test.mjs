import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};

import {
  Calc,
  Ledger,
  AccountingRepository,
} from '../web/src/core/accountingEngine.js';
import { calculateOrderPaymentStatus } from '../web/src/core/paymentStatus.js';
import { syncOrderFinFromOrderLines } from '../web/src/core/orderLines.js';

test('پرامپت ۲ مرحله ۵: آزمون جامع انتها به انتها (۳ محصول، تخفیف اشتراکی، مرجوعی جزئی، بیعانه، ماه بسته، تراز دفتر کل)', () => {
  const repo = new AccountingRepository({ fresh: true });
  const accData = repo.getData();

  // ۱) سفارش سه‌محصولی با تخفیف اشتراکی اسنپ‌پی (P=5M, D=1M, s=50%, کارمزد=10%)
  const platformConfigs = [
    { key: 'snap', label: 'اسنپ‌پی', isInstallment: true, feeBp: 1000, feeSchedule: [{ from: '1405/01/01', to: '', feeBp: 1000 }] },
  ];
  const orderSd = {
    id: 'ord_e2e_1',
    oc: 7001,
    date: '1405/04/10',
    paymentMethod: 'snappay',
    grossPrice: 5_000_000,
    amount: 5_000_000,
    amountToman: 5_000_000,
    discountAmount: 1_000_000,
    discountMode: 'plan',
    discountPlanId: 'sd_1',
    platformDiscountShareBp: 5000,
    deposit: 0,
    lines: [
      { lineId: 'ord_e2e_1_ln_1', name: 'کفش ۱', qty: 1, unitPrice: 2_500_000, buyPrice: 1_200_000, color: 'مشکی', size: '42', supplier: 'الف', sourcing: 'supplier' },
      { lineId: 'ord_e2e_1_ln_2', name: 'کمربند ۲', qty: 1, unitPrice: 1_500_000, buyPrice: 600_000, color: 'عسلی', size: '110', supplier: 'ب', sourcing: 'supplier' },
      { lineId: 'ord_e2e_1_ln_3', name: 'جاکلیدی انبار', qty: 1, unitPrice: 1_000_000, buyPrice: 200_000, color: 'قهوه‌ای', supplier: 'انبار خودمان', sourcing: 'warehouse' },
    ],
    accounting: { buyCost: 2_000_000, shipCost: 85_000, packCost: 45_000, otherCost: 0 },
  };
  syncOrderFinFromOrderLines({ order: orderSd, accRepo: repo, orderDate: orderSd.date, shipCost: 85_000, actor: 'تست' });
  const fin1 = repo.getData().orderFin[orderSd.id];

  // بررسی calculateOrderPaymentStatus با تخفیف اشتراکی
  const paySt = calculateOrderPaymentStatus(orderSd, {}, fin1, { platformConfigs });
  assert.equal(paySt.payable, 4_000_000, 'پرداخت مشتری = P - D');
  assert.equal(paySt.platformFee, 450_000, 'کارمزد ۱۰٪ از مبنای ۴,۵۰۰,۰۰۰');
  assert.equal(paySt.platformNetExpected, 4_050_000, 'تسویه با ما = ۴,۵۰۰,۰۰۰ - ۴۵۰,۰۰۰');
  assert.equal(paySt.remaining, 0, 'مشتری پلتفرمی بدهکار نیست');

  // بررسی Calc.calculateOrderFinancial با تخفیف اشتراکی
  const calc1 = Calc.calculateOrderFinancial(orderSd, { pct: { vat: 0, tax: 0 } }, fin1, {}, 5500, { platformConfigs });
  assert.equal(calc1.gross, 5_000_000, 'قیمت اصلی کالا نباید بازنویسی شود');
  assert.equal(calc1.netSales, 4_500_000, 'مبنای تسویه و کارمزد = P - D + D*s');
  assert.equal(calc1.scheduleFee, 450_000);
  assert.equal(calc1.commission, 450_000);

  // بررسی عدم تداخل platformDiscount (پس از فروش) با تخفیف اشتراکی
  const finWithPostDisc = { ...fin1, platformDiscount: 50_000 };
  const calcWithPost = Calc.calculateOrderFinancial(orderSd, { pct: { vat: 0, tax: 0 } }, finWithPostDisc, {}, 5500, { platformConfigs });
  assert.equal(calcWithPost.commission, 400_000, 'کسر تخفیف پس از فروش جداگانه روی کارمزد اعمال می‌شود');

  // بررسی مرجوعی جزئی (۵۰٪ از قیمت اصلی) با تفکیک صریح مبنای ناخالص و مبلغ واقعی برگشتی به مشتری
  const orderHalfRet = { ...orderSd, returns: [{ refundAmount: 2_000_000, grossReturned: 2_500_000, basis: 'gross' }] };
  const calcRet = Calc.calculateOrderFinancial(orderHalfRet, { pct: { vat: 0, tax: 0 } }, fin1, {}, 5500, { platformConfigs });
  assert.equal(calcRet.netSales, 2_250_000, 'مبنا در مرجوعی ۵۰٪ باید نصف شود');
  assert.equal(calcRet.commission, 225_000, 'کارمزد در مرجوعی ۵۰٪ باید نصف شود');
  assert.equal(calcRet.customerRefundAmount, 2_000_000, 'مبلغ واقعی برگشتی به مشتری در مرجوعی ۵۰٪ باید ۲,۰۰۰,۰۰۰ باشد');

  // ۲) سفارش نقدی با بیعانه و عدم دوباره‌شماری تراکنش نقدی در syncOrdersCashTxns
  const cashOrd = {
    id: 'ord_e2e_cash',
    oc: 7002,
    date: '1405/04/12',
    paymentMethod: 'card',
    amount: 2_000_000,
    amountToman: 2_000_000,
    deposit: 500_000,
    lines: [{ lineId: 'ord_e2e_cash_ln_1', name: 'کیف دستی', qty: 1, unitPrice: 2_000_000, buyPrice: 900_000, sourcing: 'warehouse' }],
    accounting: { buyCost: 900_000, shipCost: 50_000, packCost: 30_000, otherCost: 0 },
  };
  syncOrderFinFromOrderLines({ order: cashOrd, accRepo: repo, orderDate: cashOrd.date, actor: 'تست' });
  repo.syncOrdersCashTxns([orderSd, cashOrd], { ord_e2e_cash: { depositOnly: true } }, { actor: 'تست' });
  const txCount1 = (repo.getData().cashTxns || []).length;
  repo.syncOrdersCashTxns([orderSd, cashOrd], { ord_e2e_cash: { depositOnly: true } }, { actor: 'تست' });
  const txCount2 = (repo.getData().cashTxns || []).length;
  assert.equal(txCount1, txCount2, 'بازسازی مجدد تراکنش‌های نقدی نباید رکورد تکراری بسازد');

  // ۳) بستن ماه اول و ثبت سند تعدیل فقط در ماه باز
  repo.closePeriod('1405/01', 'ادمین', { isAdmin: true, permissions: ['acc.close'] });
  repo.recordOrderPeriodAdjustment({
    orderId: 'ord_closed_e2e',
    orderDate: '1405/01/12',
    effectiveDate: '1405/04/20',
    reason: 'اصلاح هزینه ارسال ماه بسته',
    deltaSales: 0,
    deltaCommission: 0,
    deltaBuy: 0,
    deltaShip: 30_000,
    deltaRefund: 0,
    actor: 'ادمین',
  });
  const m1 = Calc.calculatePeriodSummary({ orders: [], accData: repo.getData(), omMap: {}, cxMap: {}, filters: { startDate: '1405/01/01', endDate: '1405/01/31' } });
  const m4 = Calc.calculatePeriodSummary({ orders: [orderSd, cashOrd], accData: repo.getData(), omMap: {}, cxMap: {}, filters: { startDate: '1405/04/01', endDate: '1405/04/31' } });
  assert.equal(m1.priorPeriodOrderAdjProfit, 0);
  assert.equal(m4.priorPeriodOrderAdjProfit, -30_000);

  // ۴) کنترل تراز کامل دفتر کل (بدهکار === بستانکار)
  const entries = Ledger.buildAutoEntries(m4, repo.getData());
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, `ترازنامه آزمایشی باید متوازن باشد (بدهکار: ${tb.totalDebit}، بستانکار: ${tb.totalCredit})`);
  assert.equal(tb.totalDebit, tb.totalCredit);
  const acc103 = tb.accounts.find((a) => a.code === '103');
  assert.ok(acc103, 'حساب ۱۰۳ (مطالبات پلتفرم‌ها) باید در دفتر کل ثبت شده باشد');
});
