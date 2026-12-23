import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Lightweight localStorage mock for pure Node tests
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};

import {
  computeOrderShipmentCoverage,
  renderOrderProductsListHtml,
} from '../web/src/core/orderLines.js';
import {
  Money,
  Calc,
  AccountingRepository,
  computeSharedDiscountBreakdown,
  computeSharedDiscountReturnBreakdown,
  computeOrderAdjustmentDelta,
  clearAccountingCache,
} from '../web/src/core/accountingEngine.js';
import { mapRowsToDraftOrders } from '../web/src/services/xlsxService.js';

test('پرامپت ۱ (۱ و ۲): نمایش مشترک فهرست محصولات برای سفارش تک‌محصولی و چندمحصولی در packing و orders', () => {
  const singleOrder = {
    id: 'ord_single_1',
    product: 'کفش کالج',
    color: 'مشکی',
    size: '42',
    amount: 2_000_000,
    shipStatus: 'unshipped',
  };
  const view = renderOrderProductsListHtml(singleOrder, { compact: true, showSummaryHeader: true, showBarcode: false });
  assert.match(view.headerHtml, /۱ محصول/);
  assert.match(view.headerHtml, /۰ از ۱ ارسال‌شده/);
  assert.match(view.listHtml, /کفش کالج/);
  assert.match(view.listHtml, /مشکی/);
  assert.match(view.listHtml, /منتظر بسته/);

  const packingSrc = fs.readFileSync('web/src/modules/packing.js', 'utf8');
  const ordersSrc = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  assert.match(packingSrc, /renderOrderProductsListHtml/);
  assert.match(ordersSrc, /renderOrderProductsListHtml/);
  assert.doesNotMatch(packingSrc, /ordLines\.length > 1\s*\?\s*`<div class="stack gap-xs small pk-lines-list">/);
});

test('پرامپت ۱ (۳): سفارش قدیمی ارسال‌شده بدون بارکد فقط هنگام نمایش ارسال‌شده می‌شود و داده تغییر نمی‌کند', () => {
  const legacyShipped = {
    id: 'ord_leg_ship',
    product: 'بوت مردانه',
    status: 'shipped',
    shipStatus: 'shipped',
    amount: 3_000_000,
  };
  const cov = computeOrderShipmentCoverage(legacyShipped);
  assert.equal(cov.status, 'shipped');
  assert.equal(cov.legacyShippedFallback, true);
  assert.equal(legacyShipped.barcode, undefined, 'نباید داده اصلی تغییر کند');
  assert.equal(legacyShipped.parcels, undefined, 'نباید مرسوله جعلی ساخته شود');

  const partial = {
    id: 'ord_part_1',
    lines: [
      { lineId: 'ord_part_1_ln_1', name: 'کفش', qty: 1, unitPrice: 1_000_000 },
      { lineId: 'ord_part_1_ln_2', name: 'کمربند', qty: 1, unitPrice: 500_000 },
    ],
    parcels: [{ id: 'p1', barcode: '123456789012345678901234', lineIds: ['ord_part_1_ln_1'] }],
    status: 'shipped',
  };
  assert.equal(computeOrderShipmentCoverage(partial).status, 'partial');
});

test('پرامپت ۲ (۱): Money.parseToman هزارگان را درست می‌خواند، سازگاری اعشار پیش‌فرض حفظ شده و strictInt اعشار را رد می‌کند', () => {
  assert.equal(Money.parseToman('1.250.000').value, 1_250_000);
  assert.equal(Money.parseToman('۱۲۰.۰۰۰').value, 120_000);
  assert.equal(Money.parseToman('1,250,000').value, 1_250_000);
  assert.deepEqual(Money.parseToman('1500.5'), { ok: true, value: 1501 });
  assert.equal(Money.parseToman('1500.5', { strictInt: true }).ok, false);
  assert.equal(Money.parseToman('12.34', { strictInt: true }).ok, false);
});

test('پرامپت ۲ (۱): onPersistError در AccountingRepository هنگام QuotaExceededError فعال می‌شود', () => {
  const origSetItem = globalThis.localStorage.setItem;
  const repo = new AccountingRepository({ fresh: true });
  let caughtErr = null;
  repo.onPersistError((err) => {
    caughtErr = err;
  });
  globalThis.localStorage.setItem = () => {
    const e = new Error('Quota exceeded');
    e.name = 'QuotaExceededError';
    throw e;
  };
  try {
    repo.saveSharedDiscountPlan({ name: 'تست', platform: 'snappay', platformShareBp: 5000 }, 'ادمین');
    assert.ok(caughtErr, 'باید callback خطای ذخیره اجرا شود');
    assert.equal(caughtErr.name, 'QuotaExceededError');
  } finally {
    globalThis.localStorage.setItem = origSetItem;
  }
});

test('پرامپت ۲ (۱): فیلتر supplierCharges با شناسه و نام نرمال‌شده تأمین‌کننده کار می‌کند', () => {
  const accData = {
    suppliers: [{ id: 'sup_tabriz', name: 'تولیدی تبریز' }],
    supplierCharges: [
      { id: 'ch1', date: '1405/04/10', supplierId: 'sup_tabriz', supplierName: '', totalCost: 200_000, supplierShare: 100_000 },
      { id: 'ch2', date: '1405/04/11', supplierId: 'sup_other', supplierName: 'سایر', totalCost: 500_000, supplierShare: 0 },
    ],
    expenses: [],
    orderFin: {},
    discountBatches: [],
    priorPeriodOrderAdjustments: [],
  };
  const byName = Calc.calculatePeriodSummary({
    orders: [],
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/04/01', endDate: '1405/04/31', supplier: 'تولیدی تبریز' },
  });
  assert.equal(byName.supplierChargesCostTotal, 200_000);
  assert.equal(byName.supplierChargesShareTotal, 100_000);

  const byId = Calc.calculatePeriodSummary({
    orders: [],
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/04/01', endDate: '1405/04/31', supplier: 'sup_tabriz' },
  });
  assert.equal(byId.supplierChargesCostTotal, 200_000);
  assert.equal(byId.supplierChargesShareTotal, 100_000);
});

test('پرامپت ۲ (۲): ایمپورت اکسل روش پرداخت را می‌خواند و در صورت نبود، card پیش‌فرض نمی‌گذارد', () => {
  const rowsNoPay = [
    ['نام مشتری', 'موبایل', 'شهر', 'محصول', 'مبلغ'],
    ['علی رضایی', '09120001122', 'تهران', 'کفش چرم', '2500000'],
  ];
  const dNoPay = mapRowsToDraftOrders(rowsNoPay);
  assert.equal(dNoPay[0].paymentMethod, '');

  const rowsWithPay = [
    ['نام مشتری', 'موبایل', 'شهر', 'محصول', 'مبلغ', 'روش پرداخت'],
    ['رضا کریمی', '09120003344', 'شیراز', 'کیف چرم', '1800000', 'اسنپ‌پی'],
  ];
  const dWithPay = mapRowsToDraftOrders(rowsWithPay);
  assert.equal(dWithPay[0].paymentMethod, 'snappay');
});

test('پرامپت ۲ (۳): سند تعدیل ماه مالی بسته ایدمپوتنت است و فقط در ماه باز مؤثر اعمال می‌شود', () => {
  const repo = new AccountingRepository({ fresh: true });
  repo.closePeriod('1405/01', 'ادمین', { isAdmin: true, permissions: ['acc.close'] });
  assert.equal(repo.isPeriodClosed('1405/01/15'), true);

  assert.throws(() => {
    repo.recordOrderPeriodAdjustment({
      orderId: 'ord_closed_1',
      orderDate: '1405/01/15',
      effectiveDate: '1405/02/10',
      reason: '',
      deltaSales: 500_000,
    });
  }, /دلیل/);

  const delta = computeOrderAdjustmentDelta(
    { sales: 2_000_000, commission: 200_000, buy: 1_000_000, ship: 50_000, refund: 0 },
    { sales: 2_500_000, commission: 250_000, buy: 1_000_000, ship: 50_000, refund: 0 }
  );
  assert.equal(delta.deltaProfit, 450_000);

  const adj1 = repo.recordOrderPeriodAdjustment({
    orderId: 'ord_closed_1',
    orderDate: '1405/01/15',
    effectiveDate: '1405/02/10',
    reason: 'اصلاح قیمت پس از بستن ماه',
    ...delta,
    actor: 'ادمین',
  });
  const adj2 = repo.recordOrderPeriodAdjustment({
    orderId: 'ord_closed_1',
    orderDate: '1405/01/15',
    effectiveDate: '1405/02/10',
    reason: 'اصلاح قیمت پس از بستن ماه',
    ...delta,
    actor: 'ادمین',
  });
  assert.equal(adj1.id, adj2.id, 'تکرار بدون تغییر نباید سند تعدیل تکراری بسازد');

  const closedSum = Calc.calculatePeriodSummary({
    orders: [],
    accData: repo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/01/31' },
  });
  const openSum = Calc.calculatePeriodSummary({
    orders: [],
    accData: repo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/02/01', endDate: '1405/02/31' },
  });
  assert.equal(closedSum.priorPeriodOrderAdjProfit, 0, 'اعداد ماه بسته نباید تغییر کنند');
  assert.equal(openSum.priorPeriodOrderAdjProfit, 450_000, 'تعدیل باید فقط در ماه باز جاری لحاظ شود');
});

test('پرامپت ۲ (۴): تخفیف اشتراکی با فرمول دقیق عدد صحیح و بازگشت نسبتی بدون اختلاف تراز', () => {
  const b = computeSharedDiscountBreakdown({
    grossPrice: 5_000_000,
    discountAmount: 1_000_000,
    platformShareBp: 5000, // 50%
    commissionRateBp: 1000, // 10%
  });
  assert.equal(b.customerPays, 4_000_000);
  assert.equal(b.platformShare, 500_000);
  assert.equal(b.sellerShare, 500_000);
  assert.equal(b.settlementBase, 4_500_000);
  assert.equal(b.commission, 450_000);
  assert.equal(b.settlementAmount, 4_050_000);

  const retHalf = computeSharedDiscountReturnBreakdown(b, 5000);
  assert.equal(retHalf.grossReturned, 2_500_000);
  assert.equal(retHalf.customerRefund, 2_000_000);
  assert.equal(retHalf.platformShareReturned, 250_000);
  assert.equal(retHalf.settlementBaseReversed, 2_250_000);
  assert.equal(retHalf.commissionReversed, 225_000);
  assert.equal(retHalf.settlementReversed, 2_025_000);

  const repo = new AccountingRepository({ fresh: true });
  const plan = repo.saveSharedDiscountPlan({
    name: 'کمپین بهاره اسنپ‌پی',
    platform: 'snappay',
    platformShareBp: 5000,
    startDate: '1405/01/01',
    endDate: '1405/01/31',
  });
  assert.equal(repo.getActiveSharedDiscountPlansForOrder('snappay', '1405/01/15').length, 1);
  assert.equal(repo.getActiveSharedDiscountPlansForOrder('snappay', '1405/02/01').length, 0);
  assert.equal(repo.getActiveSharedDiscountPlansForOrder('torobpay', '1405/01/15').length, 0);
  assert.equal(repo.deleteSharedDiscountPlan(plan.id), true);
  assert.equal(repo.getActiveSharedDiscountPlansForOrder('snappay', '1405/01/15').length, 0);
});

test('پرامپت ۳ (۱ تا ۴): بررسی قراردادهای PBX، صف تماس، contacts، telefonchy، app و پاک‌سازی کش', () => {
  const crmSrc = fs.readFileSync('web/src/modules/crm.js', 'utf8');
  assert.match(crmSrc, /const makePbxKey =/);
  assert.match(crmSrc, /pagehide/);
  assert.match(crmSrc, /visibilitychange/);

  const contactsSrc = fs.readFileSync('web/src/modules/contacts.js', 'utf8');
  assert.equal((contactsSrc.match(/tabBodyEl\?\.addEventListener\('click'/g) || []).length, 1);
  assert.match(contactsSrc, /let queueSearchTimer = null;/);

  const tfSrc = fs.readFileSync('web/src/modules/telefonchyCallModal.js', 'utf8');
  assert.match(tfSrc, /if \(isAdmin\) \{\s*apiJson\('\/telefonchy\/config'\)/);

  const appSrc = fs.readFileSync('web/src/app.js', 'utf8');
  assert.match(appSrc, /'همگام‌سازی نام اپراتور با حساب کاربری', \['settings'\]/);
  assert.match(appSrc, /onPersistError/);

  assert.doesNotThrow(() => clearAccountingCache());
});
