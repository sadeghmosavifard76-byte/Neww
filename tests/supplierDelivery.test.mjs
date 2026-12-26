/**
 * تست‌های جامع گام ۶ — تفکیک بدهی تأمین‌کننده (سفارش‌شده در برابر تحویل‌شده / قابل تسویه) و انبار خودمان
 *
 * اجرا: node --test tests/supplierDelivery.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  Calc,
  Ledger,
  Reports,
  SupplierDelivery,
  accRepo,
  ConflictError,
  PeriodLockedError,
  migrateAccData,
  createDefaultSettings,
} from '../web/src/core/accountingEngine.js';

function createFreshSupplierEnv(extra = {}) {
  accRepo.importSnapshot(
    migrateAccData({
      schemaVersion: 6,
      settings: {
        ...createDefaultSettings(),
        taxEnabled: false,
        posFeeBp: 0,
      },
      accounts: [
        { id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 500_000_000, openingDate: '1404/01/01' },
      ],
      suppliers: [
        { id: 'sup_kargah_1', name: 'کارگاه تبریز', phone: '09121112233', openingBalance: 0 },
        { id: 'sup_kargah_2', name: 'تولیدی مشهد', phone: '09152223344', openingBalance: 0 },
      ],
      ...extra,
    })
  );
  return accRepo.getData();
}

test('گام ۶ — سناریوی کلیدی ۱۰۰۰ جفت سفارش و تحویل ۳۰۰ جفت: تعهد کلی ۱ میلیارد، قابل تسویه دقیقاً ۳۰۰ میلیون (۳۰٪)، در انتظار ۷۰۰ میلیون', () => {
  createFreshSupplierEnv();

  const orders = [
    {
      id: 'ord_bulk_1000',
      oc: '9001',
      date: '1404/02/01',
      customerName: 'فروشگاه عمده',
      product: 'بوت چرم تبریز',
      amount: 1_500_000_000,
      paymentMethod: 'کارت‌به‌کارت',
      supplier: 'کارگاه تبریز',
      status: 'pending',
    },
  ];

  // ثبت خط سفارش به تعداد ۱,۰۰۰ جفت × ۱,۰۰۰,۰۰۰ تومان = ۱,۰۰۰,۰۰۰,۰۰۰ تومان
  accRepo.saveOrderFin(
    'ord_bulk_1000',
    '1404/02/01',
    {
      buy: 1_000_000_000,
      supplierId: 'sup_kargah_1',
      sourcing: 'supplier',
      lines: [
        {
          lineId: 'ln_1000',
          supplierId: 'sup_kargah_1',
          sourcing: 'supplier',
          product: 'بوت چرم تبریز',
          qty: 1000,
          unitBuyPrice: 1_000_000,
        },
      ],
    },
    { actor: 'مدیر' }
  );

  // ۱. پیش از تحویل: تعهد کلی ۱ میلیارد، قابل تسویه صفر!
  let ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), {});
  let sup = ledgers.find((s) => s.id === 'sup_kargah_1');
  assert.equal(sup.totalOrdered, 1_000_000_000, 'تعهد کلی باید ۱ میلیارد باشد');
  assert.equal(sup.totalDelivered, 0, 'پیش از تحویل، مبلغ تحویل‌شده باید صفر باشد');
  assert.equal(sup.pendingDelivery, 1_000_000_000, 'در انتظار تحویل باید ۱ میلیارد باشد');
  assert.equal(sup.dueBalance, 0, 'پیش از تحویل، بدهی قابل تسویه باید دقیقاً صفر باشد');

  // ۲. ثبت تحویل جزئی ۳۰۰ جفت به انبار با چند مدرک تصویری
  accRepo.saveSupplierDelivery(
    {
      supplierId: 'sup_kargah_1',
      deliveredAt: '1404/02/05',
      mode: 'freight',
      trackingCode: 'BAR-300',
      lines: [
        {
          orderId: 'ord_bulk_1000',
          lineId: 'ln_1000',
          name: 'بوت چرم تبریز',
          qtyDelivered: 300,
          unitBuyPrice: 1_000_000,
        },
      ],
      attachments: [
        { kind: 'invoice', imageId: 'img_inv_1', caption: 'فاکتور کارگاه' },
        { kind: 'waybill', imageId: 'img_wb_1', caption: 'بارنامه' },
        { kind: 'photo', imageId: 'img_box_1', caption: 'عکس کارتن‌ها' },
      ],
      note: 'پارت اول تحویل ۳۰۰ جفت',
    },
    { actor: 'انباردار' }
  );

  ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), {});
  sup = ledgers.find((s) => s.id === 'sup_kargah_1');
  assert.equal(sup.totalOrdered, 1_000_000_000);
  assert.equal(sup.totalDelivered, 300_000_000, 'تحویل‌شده باید دقیقاً ۳۰۰ میلیون (۳۰٪) باشد');
  assert.equal(sup.pendingDelivery, 700_000_000, 'در انتظار تحویل باید دقیقاً ۷۰۰ میلیون باشد');
  assert.equal(sup.dueBalance, 300_000_000, 'بدهی قابل تسویه باید دقیقاً ۳۰۰ میلیون باشد');
  assert.equal(sup.pendingDeliveryLines[0].pendingQty, 700, 'تعداد منتظر تحویل باید دقیقاً ۷۰۰ جفت باشد');

  // ۳. بررسی برابری دقیق با حساب ۲۰۱ ترازنامه آزمایشی
  const accData = accRepo.getData();
  const summary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1404/01/01', endDate: '1404/12/29' },
  });
  const entries = Ledger.buildAutoEntries(summary, accData);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, 'ترازنامه باید تراز باشد');
  const acc201 = tb.accounts.find((a) => a.code === '201');
  assert.equal(-(acc201?.balance || 0), 300_000_000, 'حساب ۲۰۱ فقط باید ۳۰۰ میلیون بخش تحویل‌شده را نشان دهد (نه ۱ میلیارد سفارش)');
});

test('گام ۶ — تحویل گروهی چندسفارشی + اعتبارسنجی عکس (رد SVG/dataURL) + اختلاف فاکتور با تقسیم تناسبی باقی‌مانده روی ردیف آخر', () => {
  createFreshSupplierEnv();

  // رد کردن تصویر SVG یا dataURL در ضمائم تحویل
  assert.throws(
    () =>
      accRepo.saveSupplierDelivery(
        {
          supplierId: 'sup_kargah_1',
          deliveredAt: '1404/02/10',
          lines: [{ orderId: 'o1', lineId: 'l1', qtyDelivered: 1, unitBuyPrice: 500_000 }],
          attachments: [{ kind: 'invoice', imageId: 'data:image/svg+xml;base64,PHN2Zz4=' }],
        },
        { actor: 'مدیر' }
      ),
    /photoStore|SVG/i
  );

  // ۳ سفارش مختلف در یک رسید تحویل گروهی با مبلغ ثبت‌شده ۳ × ۱,۰۰۰,۰۰۰ = ۳,۰۰۰,۰۰۰ و مبلغ فاکتور ۳,۰۰۱,۰۰۰ (اختلاف +۱,۰۰۰ که بر ۳ بخش‌پذیر نیست!)
  const orders = ['o1', 'o2', 'o3'].map((id, idx) => ({
    id,
    oc: String(801 + idx),
    date: '1404/02/08',
    customerName: `مشتری ${idx + 1}`,
    product: `کفش مدل ${idx + 1}`,
    amount: 1_800_000,
    paymentMethod: 'نقد',
    supplier: 'کارگاه تبریز',
  }));
  for (const o of orders) {
    accRepo.saveOrderFin(o.id, o.date, { buy: 1_000_000, supplierId: 'sup_kargah_1', sourcing: 'supplier' }, { actor: 'مدیر' });
  }

  const deliv = accRepo.saveSupplierDelivery(
    {
      supplierId: 'sup_kargah_1',
      deliveredAt: '1404/02/10',
      mode: 'warehouse',
      lines: [
        { orderId: 'o1', lineId: 'o1_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 },
        { orderId: 'o2', lineId: 'o2_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 },
        { orderId: 'o3', lineId: 'o3_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 },
      ],
      invoiceAmount: 3_001_000,
      invoiceVarianceBasis: 'invoice',
      attachments: [{ kind: 'invoice', imageId: 'rcp_photo_123' }],
    },
    { actor: 'حسابدار' }
  );

  assert.equal(deliv.recordedTotal, 3_000_000);
  assert.equal(deliv.invoiceAmount, 3_001_000);
  assert.equal(deliv.invoiceVariance, 1_000);
  assert.equal(deliv.payableTotal, 3_001_000);
  // جمع ردیف‌های تخصیص‌یافته باید دقیقاً برابر 3,001,000 باشد و باقی‌مانده روی ردیف آخر بنشیند
  const lineSum = deliv.lines.reduce((s, l) => s + l.payableAmount, 0);
  assert.equal(lineSum, 3_001_000);
  assert.equal(deliv.lines[0].payableAmount, 1_000_333);
  assert.equal(deliv.lines[1].payableAmount, 1_000_333);
  assert.equal(deliv.lines[2].payableAmount, 1_000_334, 'باقی‌مانده تقسیم باید روی ردیف آخر قرار گیرد');

  // تصمیم اختلاف فاکتور در لاگ ممیزی ثبت شده باشد
  const auditEntry = accRepo.getData().audit.find((a) => a.entity === 'supplierDelivery' && a.entityId === deliv.id);
  assert.equal(auditEntry.action, 'delivery_with_variance_decision');
  assert.equal(auditEntry.after.varianceDecision.chosenBasis, 'invoice');

  // بدهی قابل تسویه دقیقاً ۳,۰۰۱,۰۰۰ است
  const sup = Reports.computeSupplierLedgers(orders, accRepo.getData(), {}).find((s) => s.id === 'sup_kargah_1');
  assert.equal(sup.dueBalance, 3_001_000);
});

test('گام ۶ — ثبت خودکار بدهی با بارکد (مسیر ۱) + ایدمپوتنسی ثبت مجدد بارکد + مرجوعی بعد تحویل + اعلان تجمیعی روزانه', () => {
  createFreshSupplierEnv();

  const order = {
    id: 'ord_bc_1',
    oc: '910',
    date: '1404/03/01',
    customerName: 'سارا',
    product: 'کیف چرم',
    amount: 2_500_000,
    paymentMethod: 'نقد',
    supplier: 'تولیدی مشهد',
  };
  accRepo.saveOrderFin(order.id, order.date, { buy: 1_200_000, supplierId: 'sup_kargah_2', sourcing: 'supplier' }, { actor: 'مدیر' });

  // پیش از بارکد: قابل تسویه صفر
  let sup = Reports.computeSupplierLedgers([order], accRepo.getData(), {}).find((s) => s.id === 'sup_kargah_2');
  assert.equal(sup.dueBalance, 0);

  // ثبت بارکد روی سفارش -> به‌طور خودکار قابل تسویه می‌شود
  const shippedOrder = { ...order, barcode: '123456789012345678901234', shipStatus: 'shipped', parcel: { barcode: '123456789012345678901234', date: '1404/03/02' } };
  const firstRes = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: '123456789012345678901234',
    shippedDate: '1404/03/02',
    order: shippedOrder,
    actor: 'بسته‌بندی',
  });
  assert.equal(firstRes.updated, true);

  // ثبت مجدد همان بارکد باید ایدمپوتنت باشد و دوباره‌شماری نکند
  const secondRes = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: '123456789012345678901234',
    shippedDate: '1404/03/02',
    order: shippedOrder,
    actor: 'بسته‌بندی',
  });
  assert.equal(secondRes.alreadyDue, true);

  sup = Reports.computeSupplierLedgers([shippedOrder], accRepo.getData(), {}).find((s) => s.id === 'sup_kargah_2');
  assert.equal(sup.totalDelivered, 1_200_000);
  assert.equal(sup.dueBalance, 1_200_000, 'ثبت مجدد بارکد هرگز نباید بدهی را ۲ برابر کند');

  // اعلان تجمیعی روزانه باید دقیقاً یک نوتیفیکیشن برای تولیدی مشهد در ۱۴۰۴/۰۳/۰۲ تولید کند
  const notifs = Reports.buildDailySupplierNotifications([shippedOrder], accRepo.getData(), {}, { date: '1404/03/02' });
  assert.equal(notifs.length, 1);
  assert.equal(notifs[0].supplierId, 'sup_kargah_2');
  assert.equal(notifs[0].amount, 1_200_000);

  // مرجوعی به تأمین‌کننده بعد از تحویل -> بدهی قابل تسویه باید به صفر برگردد
  accRepo.recordSupplierReturnAfterDelivery(order.id, { returnDate: '1404/03/05', reason: 'ایراد دوخت', actor: 'مدیر' });
  sup = Reports.computeSupplierLedgers([shippedOrder], accRepo.getData(), {}).find((s) => s.id === 'sup_kargah_2');
  assert.equal(sup.totalReturnedAfterDelivery, 1_200_000);
  assert.equal(sup.dueBalance, 0, 'پس از مرجوعی کامل به تأمین‌کننده، مانده قابل تسویه باید صفر شود');
});

test('گام ۶ — تسویه جزئی و تخصیص FIFO روی چند رسید تحویل + تفکیک کامل انبار خودمان از بدهی تأمین‌کننده', () => {
  createFreshSupplierEnv();

  const orders = [
    { id: 'o_d1', oc: '951', date: '1404/04/01', customerName: 'الف', product: 'کفش ۱', amount: 2_000_000, paymentMethod: 'نقد', supplier: 'کارگاه تبریز' },
    { id: 'o_d2', oc: '952', date: '1404/04/02', customerName: 'ب', product: 'کفش ۲', amount: 3_000_000, paymentMethod: 'نقد', supplier: 'کارگاه تبریز' },
    // سفارش از انبار خودمان: هرگز نباید بدهی تأمین‌کننده ایجاد کند!
    { id: 'o_wh1', oc: '953', date: '1404/04/03', customerName: 'ج', product: 'کمربند چرم', amount: 1_500_000, paymentMethod: 'نقد', supplier: 'انبار خودمان' },
  ];

  accRepo.saveOrderFin('o_d1', '1404/04/01', { buy: 1_000_000, supplierId: 'sup_kargah_1', sourcing: 'supplier' }, { actor: 'مدیر' });
  accRepo.saveOrderFin('o_d2', '1404/04/02', { buy: 1_500_000, supplierId: 'sup_kargah_1', sourcing: 'supplier' }, { actor: 'مدیر' });
  accRepo.saveOrderFin('o_wh1', '1404/04/03', { buy: 600_000, sourcing: 'warehouse' }, { actor: 'مدیر' });

  // خرید عمده انبار خودمان با پرداخت نقدی -> موجودی انبار زیاد می‌شود و بدهی تأمین‌کننده ایجاد نمی‌شود
  accRepo.saveSupplierPurchase(
    {
      supplierId: 'sup_kargah_1',
      items: [{ name: 'کمربند چرم', qty: 10, unitCost: 600_000 }],
      paidNow: true,
      paidFromAccountId: 'acc_bank_1',
      date: '1404/04/01',
    },
    { actor: 'مدیر' }
  );

  // دو رسید تحویل در دو تاریخ مختلف
  const d1 = accRepo.saveSupplierDelivery(
    {
      supplierId: 'sup_kargah_1',
      deliveredAt: '1404/04/02',
      lines: [{ orderId: 'o_d1', lineId: 'o_d1_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 }],
    },
    { actor: 'انباردار' }
  );
  const d2 = accRepo.saveSupplierDelivery(
    {
      supplierId: 'sup_kargah_1',
      deliveredAt: '1404/04/04',
      lines: [{ orderId: 'o_d2', lineId: 'o_d2_ln_1', qtyDelivered: 1, unitBuyPrice: 1_500_000 }],
    },
    { actor: 'انباردار' }
  );

  // جمع قابل تسویه فقط ۲,۵۰۰,۰۰۰ است (سفارش انبار خودمان o_wh1 شامل نیست)
  let ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), {});
  let sup = ledgers.find((s) => s.id === 'sup_kargah_1');
  assert.equal(sup.dueBalance, 2_500_000);
  assert.equal(ledgers.some((s) => s.name === 'انبار خودمان'), false, 'انبار خودمان نباید به‌عنوان تأمین‌کننده بدهکار نمایش داده شود');

  // تخصیص خودکار FIFO برای پرداخت جزئی ۱,۶۰۰,۰۰۰ (۱,۰۰۰,۰۰۰ روی d1 کامل + ۶۰۰,۰۰۰ روی d2 جزئی)
  const fifo = SupplierDelivery.allocateSupplierPaymentFIFO(1_600_000, sup.unpaidDeliveries);
  assert.equal(fifo.allocations.length, 2);
  assert.equal(fifo.allocations[0].deliveryId, d1.id);
  assert.equal(fifo.allocations[0].amount, 1_000_000);
  assert.equal(fifo.allocations[1].deliveryId, d2.id);
  assert.equal(fifo.allocations[1].amount, 600_000);

  accRepo.addPayment(
    {
      kind: 'supplier',
      supplierId: 'sup_kargah_1',
      from: 'acc_bank_1',
      amount: 1_600_000,
      date: '1404/04/05',
      method: 'کارت‌به‌کارت',
      receiptImageId: 'rcp_sup_pay_1',
      allocations: fifo.allocations,
    },
    'مدیر'
  );

  sup = Reports.computeSupplierLedgers(orders, accRepo.getData(), {}).find((s) => s.id === 'sup_kargah_1');
  assert.equal(sup.totalPaid, 1_600_000);
  assert.equal(sup.dueBalance, 900_000, 'مانده قابل تسویه باید دقیقاً ۹۰۰,۰۰۰ تومان باشد');
  assert.equal(sup.unpaidDeliveries.length, 1, 'رسید اول کامل تسویه شده و فقط رسید دوم باز است');
  assert.equal(sup.unpaidDeliveries[0].id, d2.id);
  assert.equal(sup.unpaidDeliveries[0].settlementStatus, 'partial');
  assert.equal(sup.unpaidDeliveries[0].remainingAmount, 900_000);

  // بررسی ConflictError و PeriodLockedError
  assert.throws(
    () =>
      accRepo.saveSupplierDelivery(
        {
          id: d1.id,
          supplierId: 'sup_kargah_1',
          deliveredAt: '1404/04/02',
          lines: [{ orderId: 'o_d1', lineId: 'o_d1_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 }],
        },
        { expectedVersion: 999, actor: 'مدیر' }
      ),
    ConflictError
  );

  accRepo.closePeriod('1404/04', 'مدیر', { role: 'admin' });
  assert.throws(
    () =>
      accRepo.saveSupplierDelivery(
        {
          supplierId: 'sup_kargah_1',
          deliveredAt: '1404/04/15',
          lines: [{ orderId: 'o_d1', lineId: 'o_d1_ln_1', qtyDelivered: 1, unitBuyPrice: 1_000_000 }],
        },
        { actor: 'مدیر' }
      ),
    PeriodLockedError
  );
});


test('Next10 Bug 5: customer refund metadata must not be counted as a return to the supplier', () => {
  createFreshSupplierEnv();
  const order = {
    id: 'ord_customer_return_only',
    code: 9901,
    date: '1405/01/10',
    customerName: 'مشتری مرجوعی',
    product: 'کیف چرم',
    amount: 1500000,
    supplier: 'کارگاه تبریز',
    lines: [{
      lineId: 'ln_customer_return_only',
      name: 'کیف چرم',
      qty: 1,
      sourcing: 'supplier',
      supplierId: 'sup_kargah_1',
      buyPrice: 500000,
    }],
    returns: [{ id: 'ret_customer', refundAmount: 1500000, returnedToSupplier: false }],
  };
  accRepo.saveOrderFin(order.id, order.date, {
    buy: 500000,
    supplierId: 'sup_kargah_1',
    sourcing: 'supplier',
    lines: [{
      lineId: 'ln_customer_return_only',
      name: 'کیف چرم',
      qty: 1,
      sourcing: 'supplier',
      supplierId: 'sup_kargah_1',
      buyPrice: 500000,
    }],
  }, { actor: 'مدیر' });
  accRepo.saveSupplierDelivery({
    supplierId: 'sup_kargah_1',
    deliveredAt: '1405/01/11',
    lines: [{ orderId: order.id, lineId: 'ln_customer_return_only', qtyDelivered: 1, unitBuyPrice: 500000 }],
  }, { actor: 'انباردار' });

  const omMap = { [order.id]: { type: 'return', returnAmount: 1500000, returnReason: 'مرجوعی مشتری' } };
  const ledger = SupplierDelivery.computeSupplierLedgersV6([order], accRepo.getData(), omMap)
    .find((item) => item.id === 'sup_kargah_1');
  assert.ok(ledger);
  assert.equal(ledger.totalReturnedAfterDelivery, 0, 'Customer refund must not reduce supplier debt');
  assert.equal(ledger.returnCount, 0, 'Customer refund must not increase supplier-return count');
  assert.equal(ledger.dueBalance, 500000, 'Supplier debt remains payable until an explicit supplier return is recorded');
});

test('Next10 Bug 5: turning paidNow off reverses the prior supplier-purchase cash transaction', () => {
  createFreshSupplierEnv();
  const first = accRepo.saveSupplierPurchase({
    supplierId: 'sup_kargah_1',
    items: [{ name: 'کمربند چرم', qty: 2, unitCost: 600000 }],
    paidNow: true,
    paidFromAccountId: 'acc_bank_1',
    date: '1405/01/12',
  }, { actor: 'مدیر' });

  const before = accRepo.getData().cashTxns.find(
    (txn) => txn.source?.type === 'supplier_payment' && txn.source?.id === `purchase_${first.id}` && !txn.deletedAt
  );
  assert.ok(before, 'Initial paidNow purchase must create an active cash transaction');

  accRepo.saveSupplierPurchase({
    id: first.id,
    supplierId: 'sup_kargah_1',
    items: [{ name: 'کمربند چرم', qty: 2, unitCost: 600000 }],
    paidNow: false,
    date: '1405/01/12',
  }, { expectedVersion: first.version, actor: 'مدیر' });

  const after = accRepo.getData().cashTxns.find(
    (txn) => txn.source?.type === 'supplier_payment' && txn.source?.id === `purchase_${first.id}`
  );
  assert.ok(after, 'Reversed transaction must remain in the audit history');
  assert.ok(after.deletedAt, 'Turning paidNow off must mark the previous cash transaction reversed');
  assert.equal(after.status, 'reversed');
});

test('Next10 Bug 5: inbound dispatch receive calculation uses the real customer-return map', () => {
  const modalSource = fs.readFileSync(path.join(process.cwd(), 'web/src/modules/supplierDispatchModal.js'), 'utf8');
  const callerSource = fs.readFileSync(path.join(process.cwd(), 'web/src/modules/accountingTabs/suppliersTab.js'), 'utf8');
  assert.match(modalSource, /omMap\s*=\s*\{\}/);
  assert.match(modalSource, /computeOrderLinesDeliveryState\(ord,\s*fin,\s*activeDeliveries,\s*omMap\)/);
  assert.match(callerSource, /openDispatchReceiveCheckModal\(\{[\s\S]{0,400}omMap,/);
});
