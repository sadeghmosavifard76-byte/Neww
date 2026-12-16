import test from 'node:test';
import assert from 'node:assert/strict';

import {
  accRepo,
  SupplierDelivery,
  SupplierDispatch,
  clearAccountingCache,
} from '../web/src/core/accountingEngine.js';
import { generatePersianPdfBytes } from '../web/src/services/pdfExportService.js';

function resetRepoWithSampleOrders() {
  clearAccountingCache();
  const base = accRepo.exportSnapshot();
  accRepo.importSnapshot(
    {
      ...base,
      suppliers: [
        { id: 'sup_1', name: 'کارگاه تبریز چرم', phone: '09141112233', openingBalance: 0, version: 1 },
      ],
      orderFin: {
        ord_1: {
          orderId: 'ord_1',
          buy: 1_200_000,
          supplierId: 'sup_1',
          sourcing: 'supplier',
          lines: [{ lineId: 'ord_1_ln_1', name: 'نیم‌بوت چرم', qty: 2, sourcing: 'supplier', supplierId: 'sup_1', buyPrice: 600_000 }],
          version: 1,
        },
        ord_2: {
          orderId: 'ord_2',
          buy: 500_000,
          supplierId: 'sup_1',
          sourcing: 'supplier',
          lines: [{ lineId: 'ord_2_ln_1', name: 'نیم‌بوت چرم', qty: 1, sourcing: 'supplier', supplierId: 'sup_1', buyPrice: 500_000 }],
          version: 1,
        },
        ord_wh: {
          orderId: 'ord_wh',
          buy: 400_000,
          sourcing: 'warehouse',
          lines: [{ lineId: 'ord_wh_ln_1', name: 'کفش انبار خودمان', qty: 1, sourcing: 'warehouse', buyPrice: 400_000 }],
          version: 1,
        },
      },
      supplierDeliveries: [],
      supplierDispatches: [],
      payments: [],
      cashTxns: [],
      audit: [],
    },
    { keepLocal: false }
  );

  const orders = [
    {
      id: 'ord_1',
      code: 401,
      oc: 401,
      date: '1405/03/10',
      customerName: 'علی رضایی',
      phone: '09120001122',
      city: 'تهران',
      address: 'خیابان ولیعصر، پلاک ۱۰',
      postal_code: '1234567890',
      product: 'نیم‌بوت چرم',
      color: 'عسلی',
      size: '42',
      amount: 3_450_000, // قیمت فروش مشتری — هرگز نباید در لیست تأمین‌کننده نشت کند
      supplier: 'کارگاه تبریز چرم',
    },
    {
      id: 'ord_2',
      code: 402,
      oc: 402,
      date: '1405/03/11',
      customerName: '=CMD("calc")',
      phone: '09130004455',
      city: 'اصفهان',
      address: 'چهارباغ <script>alert(1)</script>',
      postal_code: '8145611111',
      product: 'نیم‌بوت چرم',
      color: 'عسلی',
      size: '42',
      amount: 2_990_000, // قیمت فروش مشتری
      supplier: 'کارگاه تبریز چرم',
    },
    {
      id: 'ord_wh',
      code: 403,
      oc: 403,
      date: '1405/03/11',
      customerName: 'سارا محمدی',
      phone: '09150007788',
      city: 'مشهد',
      product: 'کفش انبار خودمان',
      color: 'مشکی',
      size: '39',
      amount: 1_800_000,
      supplier: 'انبار خودمان',
    },
  ];
  return orders;
}

test('گام ۷: رسید تحویل چندخطی جزئی، رد SVG، پیوند به جزئیات سفارش، و صورت‌حساب CSV/PDF با کنترل دسترسی', async () => {
  const orders = resetRepoWithSampleOrders();

  // ۱) رد ضمیمه SVG و data:URL
  assert.throws(() => {
    accRepo.saveSupplierDelivery(
      {
        supplierId: 'sup_1',
        deliveredAt: '1405/03/12',
        lines: [{ orderId: 'ord_1', lineId: 'ord_1_ln_1', name: 'نیم‌بوت چرم', qtyDelivered: 1, unitBuyPrice: 600_000 }],
        attachments: [{ kind: 'invoice', imageId: 'data:image/svg+xml,<svg></svg>' }],
      },
      { actor: 'حسابدار' }
    );
  });

  // ۲) ثبت تحویل جزئی (۱ از ۲ عدد از ord_1) با ۲ عکس معتبر photoStore
  const deliv = accRepo.saveSupplierDelivery(
    {
      supplierId: 'sup_1',
      deliveredAt: '1405/03/12',
      mode: 'freight',
      carrierId: 'tipax',
      trackingCode: 'TPX-998877',
      lines: [{ orderId: 'ord_1', lineId: 'ord_1_ln_1', name: 'نیم‌بوت چرم', qtyDelivered: 1, unitBuyPrice: 600_000 }],
      invoiceAmount: 650_000,
      invoiceVarianceBasis: 'invoice',
      attachments: [
        { kind: 'invoice', imageId: 'rcpt_photo_1', caption: 'فاکتور کارگاه' },
        { kind: 'waybill', imageId: 'rcpt_photo_2', caption: 'بارنامه تیپاکس' },
      ],
      note: 'تحویل پارت اول',
      checkedBy: 'انباردار',
    },
    { actor: 'انباردار' }
  );

  assert.equal(deliv.recordedTotal, 600_000);
  assert.equal(deliv.invoiceVariance, 50_000);
  assert.equal(deliv.payableTotal, 650_000);
  assert.equal(deliv.attachments.length, 2);

  const accData = accRepo.getData();
  const states = SupplierDelivery.computeOrderLinesDeliveryState(orders[0], accData.orderFin.ord_1, accData.supplierDeliveries, {});
  assert.equal(states.length, 1);
  assert.equal(states[0].deliveredQty, 1);
  assert.equal(states[0].pendingQty, 1);
  assert.deepEqual(states[0].deliveryIds, [deliv.id]);

  // ۳) صورت‌حساب تأمین‌کننده: اعداد دقیق، CSV امن و RBAC مخفی‌سازی قیمت
  const ledgers = SupplierDelivery.computeSupplierLedgersV6(orders, accData, {});
  const supLedger = ledgers.find((s) => s.id === 'sup_1');
  assert.ok(supLedger);
  const stmt = SupplierDispatch.buildSupplierStatementData(supLedger, accData);
  assert.equal(stmt.totalOrdered, 1_700_000);
  assert.equal(stmt.totalDelivered, 650_000);
  assert.equal(stmt.pendingDelivery, 1_100_000);
  assert.equal(stmt.dueBalance, 650_000);
  assert.equal(stmt.deliveries.length, 1);

  const csvFull = SupplierDispatch.buildSupplierStatementCsv(stmt, { canSeePrices: true });
  assert.ok(csvFull.includes('650000'));
  const csvNoPrice = SupplierDispatch.buildSupplierStatementCsv(stmt, { canSeePrices: false });
  assert.equal(csvNoPrice.includes('650000'), false, 'اپراتور انبار نباید مبالغ مالی را در CSV ببیند');

  // ۴) تولید PDF واقعی با pdf-lib
  const pdfBytes = await generatePersianPdfBytes({
    title: 'صورت‌حساب تأمین‌کننده',
    rows: [{ text: 'تأمین‌کننده: کارگاه تبریز چرم' }],
  });
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(pdfBytes.slice(0, 4)), '%PDF');
  assert.equal(SupplierDispatch.sanitizeFileName('../../evil/file:name?.csv'), 'evil-file-name-.csv');
});

test('گام ۸: لیست ارسال بدون قیمت فروش مشتری، پیش‌فرض خاموش حریم خصوصی، جلوگیری از ارسال تکراری با ممیزی و جریان کامل to_us', async () => {
  const orders = resetRepoWithSampleOrders();
  const ordersById = new Map(orders.map((o) => [o.id, o]));
  const accData = accRepo.getData();

  // ۱) فقط خطوط تأمین‌کننده انتخاب می‌شوند (انبار خودمان حذف است)
  const eligible = SupplierDispatch.collectDispatchEligibleLines(orders, accData, {}, { supplierId: 'sup_1' });
  assert.equal(eligible.length, 2);
  assert.equal(eligible.some((l) => l.orderId === 'ord_wh'), false, 'کالای انبار خودمان نباید در لیست ارسال تأمین‌کننده بیاید');

  // ۲) حالت خلاصه: تجمیع (نام+رنگ+سایز)، صفر کد سفارش، صفر مشخصات مشتری و صفر قیمت فروش
  const summaryItems = SupplierDispatch.buildDispatchSummaryItems(eligible, {
    includeBuyPrice: false,
    canSeeBuyPrice: true,
  });
  assert.equal(summaryItems.length, 1);
  assert.equal(summaryItems[0].qty, 3);
  assert.equal('orderCode' in summaryItems[0], false);
  assert.equal('customerName' in summaryItems[0], false);
  assert.equal('unitBuyPrice' in summaryItems[0], false);

  const summaryText = SupplierDispatch.formatDispatchShareText({
    supplierName: 'کارگاه تبریز چرم',
    mode: 'summary',
    deliveryMode: 'supplier_ships',
    summaryItems,
  });
  assert.equal(summaryText.includes('3450000'), false);
  assert.equal(summaryText.includes('3,450,000'), false);
  assert.equal(summaryText.includes('علی رضایی'), false);

  // ۳) حالت جزئیات: PII پیش‌فرض خاموش + هرگز بدون قیمت فروش + خنثی‌سازی فرمول CSV
  const detailedDefault = SupplierDispatch.buildDispatchDetailedRows(eligible, ordersById, {});
  assert.equal(detailedDefault.length, 2);
  assert.equal('customerName' in detailedDefault[0], false);
  assert.equal('address' in detailedDefault[0], false);
  assert.equal('phone' in detailedDefault[0], false);
  assert.equal('unitBuyPrice' in detailedDefault[0], false);

  const detailedWithPii = SupplierDispatch.buildDispatchDetailedRows(eligible, ordersById, {
    includeCustomerPii: true,
    customerPiiFields: { name: true, city: true, address: true, postalCode: false, phone: true },
    canViewCustomerPii: true,
    includeBuyPrice: true,
    canSeeBuyPrice: false, // بدون مجوز acc.supplier نباید قیمت خرید هم نشان داده شود
  });
  assert.equal(detailedWithPii[0].customerName, 'علی رضایی');
  assert.equal('postalCode' in detailedWithPii[0], false);
  assert.equal('unitBuyPrice' in detailedWithPii[0], false);

  const csvOut = SupplierDispatch.buildDispatchCsv({
    mode: 'detailed',
    detailedRows: detailedWithPii,
    includeCustomerPii: true,
    includeBuyPrice: false,
  });
  assert.equal(csvOut.includes('3450000'), false, 'قیمت فروش مشتری هرگز نباید در CSV باشد');
  // sanitizeCsvCell جلوی فرمول اکسل `=CMD(...)` را با پیشوند `'=CMD...` می‌گیرد
  assert.ok(csvOut.includes("'=CMD"), 'فرمول اکسل باید خنثی شده باشد');

  const waUrl = SupplierDispatch.buildDispatchWhatsAppUrl('09141112233', summaryText);
  assert.ok(waUrl.startsWith('https://wa.me/989141112233?text='));

  // ۴) ثبت لیست ارسال + جلوگیری از ارسال تکراری + Override با دلیل و ثبت ممیزی
  const d1 = accRepo.saveSupplierDispatch(
    {
      supplierId: 'sup_1',
      orderIds: ['ord_1', 'ord_2'],
      lineIds: ['ord_1_ln_1', 'ord_2_ln_1'],
      mode: 'summary',
      deliveryMode: 'to_us',
      toUsSubMode: 'post_to_us',
      status: 'sent',
      note: 'ارسال سریع با پست پیشتاز',
    },
    { actor: 'اپراتور' }
  );
  assert.equal(d1.status, 'sent');
  assert.equal(d1.deliveryMode, 'to_us');

  // بدون تأیید تکراری باید خطا دهد
  assert.throws(() => {
    accRepo.saveSupplierDispatch(
      {
        supplierId: 'sup_1',
        orderIds: ['ord_1'],
        lineIds: ['ord_1_ln_1'],
        mode: 'summary',
        deliveryMode: 'supplier_ships',
        status: 'sent',
      },
      { actor: 'اپراتور' }
    );
  });

  // با allowDuplicateOverride ولی بدون دلیل هم باید خطا دهد
  assert.throws(() => {
    accRepo.saveSupplierDispatch(
      {
        supplierId: 'sup_1',
        orderIds: ['ord_1'],
        lineIds: ['ord_1_ln_1'],
        mode: 'summary',
        deliveryMode: 'supplier_ships',
        status: 'sent',
      },
      { actor: 'اپراتور', allowDuplicateOverride: true, overrideReason: '' }
    );
  });

  // با دلیل معتبر باید ثبت و در audit لاگ شود
  const dOverride = accRepo.saveSupplierDispatch(
    {
      supplierId: 'sup_1',
      orderIds: ['ord_1'],
      lineIds: ['ord_1_ln_1'],
      mode: 'summary',
      deliveryMode: 'supplier_ships',
      status: 'sent',
    },
    { actor: 'مدیر', allowDuplicateOverride: true, overrideReason: 'ارسال مجدد اصلاحی' }
  );
  assert.equal(dOverride.overrideDuplicateReason, 'ارسال مجدد اصلاحی');
  const dupAudit = accRepo.getData().audit.find((a) => a.entity === 'supplierDispatch' && a.action === 'duplicate_override');
  assert.ok(dupAudit, 'ارسال مجدد تکراری باید در لاگ ممیزی ثبت شود');

  // ۵) جریان کامل «ارسال به ما» -> دریافت و کنترل شد + ایجاد رسید تحویل انبار -> ارسال نهایی
  const checkRes = accRepo.receiveAndCheckSupplierDispatch(
    d1.id,
    {
      ok: false,
      qtyMismatch: true,
      discrepancyNote: 'یک عدد خط دوخت جزئی داشت ولی قابل تحویل است',
      receivedAt: '1405/03/14',
      createWarehouseDelivery: true,
      deliveryInput: {
        supplierId: 'sup_1',
        deliveredAt: '1405/03/14',
        mode: 'post',
        lines: [{ orderId: 'ord_2', lineId: 'ord_2_ln_1', name: 'نیم‌بوت چرم', qtyDelivered: 1, unitBuyPrice: 500_000 }],
      },
    },
    { actor: 'انباردار' }
  );
  assert.equal(checkRes.dispatch.status, 'checked');
  assert.equal(checkRes.dispatch.checkResult.qtyMismatch, true);
  assert.ok(checkRes.delivery?.id);

  const shippedDisp = accRepo.updateSupplierDispatchStatus(d1.id, 'shipped', {}, { actor: 'بسته‌بندی' });
  assert.equal(shippedDisp.status, 'shipped');
});
