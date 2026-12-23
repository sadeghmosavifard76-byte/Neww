/**
 * تست‌های جامع مرحله ۳ — اتصال سفارش چندمحصولی و چندبارکدی به حسابداری
 *
 * اجرا: node --test tests/stage3AccountingLines.test.mjs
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
import {
  normalizeOrderFinV6,
} from '../web/src/core/accountingModelV6.js';
import {
  computeOrderLinesDeliveryState,
} from '../web/src/core/supplierDelivery.js';
import {
  buildOrderFinLinesPatch,
  computeOrderLinesProfitBreakdown,
} from '../web/src/core/orderLines.js';

const BC1 = '111111111111111111111111';
const BC2 = '222222222222222222222222';
const BC3 = '333333333333333333333333';

function createFreshEnv() {
  accRepo.importSnapshot(
    migrateAccData({
      schemaVersion: 6,
      settings: {
        ...createDefaultSettings(),
        taxEnabled: false,
        posFeeBp: 0,
      },
      accounts: [
        { id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 100_000_000, openingDate: '1404/01/01' },
      ],
      suppliers: [
        { id: 'sup_1', name: 'کارگاه تبریز', phone: '09120000001', openingBalance: 0 },
        { id: 'sup_2', name: 'تولیدی مشهد', phone: '09150000002', openingBalance: 0 },
      ],
    })
  );
  return accRepo.getData();
}

function makeThreeLineOrder() {
  return {
    id: 'ord_mp_3',
    oc: '5001',
    date: '1404/05/01',
    customerName: 'مریم رضایی',
    product: 'سفارش چندمحصولی',
    amount: 4_500_000,
    paymentMethod: 'کارت‌به‌کارت',
    status: 'approved',
    lines: [
      {
        lineId: 'ord_mp_3_ln_1',
        name: 'کفش تبریز',
        qty: 1,
        unitPrice: 2_000_000,
        buyPrice: 1_200_000,
        sourcing: 'supplier',
        supplierId: 'sup_1',
        supplier: 'کارگاه تبریز',
      },
      {
        lineId: 'ord_mp_3_ln_2',
        name: 'کیف مشهد',
        qty: 2,
        unitPrice: 800_000,
        buyPrice: 450_000,
        sourcing: 'supplier',
        supplierId: 'sup_2',
        supplier: 'تولیدی مشهد',
      },
      {
        lineId: 'ord_mp_3_ln_3',
        name: 'کمربند انبار',
        qty: 1,
        unitPrice: 900_000,
        buyPrice: 300_000,
        sourcing: 'warehouse',
        supplierId: '',
        supplier: 'انبار خودمان',
      },
    ],
    parcels: [],
  };
}

function seedThreeLineOrderFin(order) {
  accRepo.saveOrderFin(
    order.id,
    order.date,
    {
      buy: 2_400_000,
      supplierId: '',
      sourcing: 'supplier',
      lines: order.lines.map((l) => ({
        lineId: l.lineId,
        name: l.name,
        qty: l.qty,
        unitPrice: l.unitPrice,
        buyPrice: l.buyPrice,
        sourcing: l.sourcing,
        supplierId: l.supplierId || null,
      })),
    },
    { actor: 'مدیر' }
  );
}

test('Stage 3.1: ثبت بارکد خط اول فقط همان خط را due می‌کند، خط دوم و انبار بدهی نمی‌سازند و ثبت مجدد ایدمپوتنت است', () => {
  createFreshEnv();
  const order = makeThreeLineOrder();
  seedThreeLineOrderFin(order);

  // قبل از ثبت بارکد: هیچ تأمین‌کننده‌ای بدهی قابل تسویه ندارد
  let ledgers = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgers.find((s) => s.id === 'sup_1').dueBalance, 0);
  assert.equal(ledgers.find((s) => s.id === 'sup_2').dueBalance, 0);

  // بسته ۱ فقط برای خط ۱ (کارگاه تبریز)
  order.parcels = [
    { id: 'prc_1', barcode: BC1, carrierId: 'post', supplierId: 'sup_1', date: '1404/05/02', lineIds: ['ord_mp_3_ln_1'] },
  ];
  order.shipStatus = 'partial';

  const res1 = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC1,
    carrierId: 'post',
    shippedDate: '1404/05/02',
    lineIds: ['ord_mp_3_ln_1'],
    order,
    actor: 'بسته‌بندی',
  });
  assert.equal(res1.updated, true);
  assert.equal(res1.alreadyDue, false);

  const fin = res1.orderFin;
  const ln1 = fin.lines.find((l) => l.lineId === 'ord_mp_3_ln_1');
  const ln2 = fin.lines.find((l) => l.lineId === 'ord_mp_3_ln_2');
  const ln3 = fin.lines.find((l) => l.lineId === 'ord_mp_3_ln_3');

  assert.equal(ln1.payableStatus, 'due');
  assert.equal(ln1.dueBarcode, BC1);
  assert.equal(ln1.dueAt, '1404/05/02');
  assert.notEqual(ln2.payableStatus, 'due', 'خط ۲ هنوز نباید بدهکار شود');
  assert.equal(ln2.dueBarcode || '', '');
  assert.notEqual(ln3.payableStatus, 'due', 'خط انبار هرگز نباید بدهی بسازد');
  assert.notEqual(fin.fulfillmentStatus, 'shipped', 'تا وقتی همه خطوط ارسال نشده‌اند نباید shipped شود');

  // بررسی state خطوط از طریق supplierDelivery
  const lineStates = computeOrderLinesDeliveryState(order, fin, []);
  const s1 = lineStates.find((x) => x.lineId === 'ord_mp_3_ln_1');
  const s2 = lineStates.find((x) => x.lineId === 'ord_mp_3_ln_2');
  assert.equal(s1.netDueAmount, 1_200_000);
  assert.equal(s2.deliveryState, 'ordered');
  assert.equal(s2.netDueAmount, 0);

  // بدهی در دفتر کل تأمین‌کنندگان
  ledgers = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgers.find((s) => s.id === 'sup_1').dueBalance, 1_200_000);
  assert.equal(ledgers.find((s) => s.id === 'sup_2').dueBalance, 0);

  // ثبت مجدد همان بارکد روی خط ۱ باید ایدمپوتنت باشد
  const resDup = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC1,
    carrierId: 'post',
    shippedDate: '1404/05/02',
    lineIds: ['ord_mp_3_ln_1'],
    order,
    actor: 'بسته‌بندی',
  });
  assert.equal(resDup.updated, false);
  assert.equal(resDup.alreadyDue, true);

  ledgers = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgers.find((s) => s.id === 'sup_1').dueBalance, 1_200_000);
});

test('Stage 3.2: دو بارکد برای دو تأمین‌کننده روی یک سفارش -> دو بدهی مجزا و خط انبار بدون بدهی', () => {
  createFreshEnv();
  const order = makeThreeLineOrder();
  seedThreeLineOrderFin(order);

  // بسته ۱ برای خط ۱
  order.parcels = [
    { id: 'prc_1', barcode: BC1, carrierId: 'post', supplierId: 'sup_1', date: '1404/05/02', lineIds: ['ord_mp_3_ln_1'] },
  ];
  accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC1,
    carrierId: 'post',
    shippedDate: '1404/05/02',
    lineIds: ['ord_mp_3_ln_1'],
    order,
    actor: 'بسته‌بندی',
  });

  // بسته ۲ برای خط ۲ (تولیدی مشهد)
  order.parcels.push({
    id: 'prc_2',
    barcode: BC2,
    carrierId: 'tipax',
    supplierId: 'sup_2',
    date: '1404/05/04',
    lineIds: ['ord_mp_3_ln_2'],
  });
  const res2 = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC2,
    carrierId: 'tipax',
    shippedDate: '1404/05/04',
    lineIds: ['ord_mp_3_ln_2'],
    order,
    actor: 'بسته‌بندی',
  });
  assert.equal(res2.updated, true);
  assert.equal(res2.orderFin.lastDueBarcode, BC2);
  assert.notEqual(res2.orderFin.fulfillmentStatus, 'shipped', 'خط ۳ (انبار) هنوز بارکد ندارد');

  // بررسی تفکیک بدهی هر دو تأمین‌کننده
  const lineStates = computeOrderLinesDeliveryState(order, res2.orderFin, []);
  const s1 = lineStates.find((x) => x.lineId === 'ord_mp_3_ln_1');
  const s2 = lineStates.find((x) => x.lineId === 'ord_mp_3_ln_2');
  assert.equal(s1.supplierId, 'sup_1');
  assert.equal(s1.netDueAmount, 1_200_000);
  assert.equal(s1.deliveredAt, '1404/05/02');
  assert.equal(s2.supplierId, 'sup_2');
  assert.equal(s2.netDueAmount, 900_000); // 2 × 450,000
  assert.equal(s2.deliveredAt, '1404/05/04');

  const ledgers = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgers.find((s) => s.id === 'sup_1').dueBalance, 1_200_000);
  assert.equal(ledgers.find((s) => s.id === 'sup_2').dueBalance, 900_000);
  assert.equal(ledgers.some((s) => s.name === 'انبار خودمان'), false);

  // ارسال بسته ۳ برای خط انبار -> بدهی نباید تغییر کند ولی وضعیت سفارش shipped می‌شود
  order.parcels.push({
    id: 'prc_3',
    barcode: BC3,
    carrierId: 'post',
    supplierId: '',
    date: '1404/05/05',
    lineIds: ['ord_mp_3_ln_3'],
  });
  const res3 = accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC3,
    carrierId: 'post',
    shippedDate: '1404/05/05',
    lineIds: ['ord_mp_3_ln_3'],
    order,
    actor: 'بسته‌بندی',
  });
  assert.equal(res3.orderFin.fulfillmentStatus, 'shipped');
  const ledgersAfter = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgersAfter.find((s) => s.id === 'sup_1').dueBalance, 1_200_000);
  assert.equal(ledgersAfter.find((s) => s.id === 'sup_2').dueBalance, 900_000);
});

test('Stage 3.3: دو بسته روی یک سفارش دو بدهی هزینه ارسال پستی مجزا ایجاد می‌کنند', () => {
  createFreshEnv();

  const p1 = accRepo.upsertSupplierPostagePayable({
    parcelId: 'prc_1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 65_000,
    date: '1404/05/02',
    postagePaidBySupplier: false,
    orderId: 'ord_mp_3',
  });
  const p2 = accRepo.upsertSupplierPostagePayable({
    parcelId: 'prc_2',
    barcode: BC2,
    supplierId: 'sup_1',
    amount: 85_000,
    date: '1404/05/04',
    postagePaidBySupplier: false,
    orderId: 'ord_mp_3',
  });
  assert.equal(p1.action, 'created');
  assert.equal(p2.action, 'created');
  assert.notEqual(p1.entry.id, p2.entry.id);

  const payables = accRepo.getData().supplierPostagePayables.filter((x) => !x.deletedAt);
  assert.equal(payables.length, 2);
  assert.equal(payables.reduce((s, x) => s + x.amount, 0), 150_000);

  const ledgers = Reports.computeSupplierLedgers([], accRepo.getData(), {});
  const sup1 = ledgers.find((s) => s.id === 'sup_1');
  assert.equal(sup1.totalPostagePayable, 150_000);
  assert.equal(sup1.postageParcelsCount, 2);
});

test('Stage 3.4: مرجوعی جزئی یک خط فقط بدهی همان خط را صفر می‌کند و سایر خطوط دست‌نخورده می‌مانند', () => {
  createFreshEnv();
  const order = makeThreeLineOrder();
  seedThreeLineOrderFin(order);

  order.parcels = [
    { id: 'prc_1', barcode: BC1, carrierId: 'post', supplierId: 'sup_1', date: '1404/05/02', lineIds: ['ord_mp_3_ln_1'] },
    { id: 'prc_2', barcode: BC2, carrierId: 'tipax', supplierId: 'sup_2', date: '1404/05/04', lineIds: ['ord_mp_3_ln_2'] },
  ];
  accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC1, shippedDate: '1404/05/02', lineIds: ['ord_mp_3_ln_1'], order, actor: 'بسته‌بندی',
  });
  accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: BC2, shippedDate: '1404/05/04', lineIds: ['ord_mp_3_ln_2'], order, actor: 'بسته‌بندی',
  });

  // مرجوعی کامل فقط خط ۱ (کفش تبریز)
  const afterRet = accRepo.recordSupplierReturnAfterDelivery(order.id, {
    lineId: 'ord_mp_3_ln_1',
    returnDate: '1404/05/07',
    reason: 'ایراد رنگ',
    actor: 'مدیر',
  });
  assert.equal(afterRet.returnedToSupplierAt || '', '', 'وقتی فقط یک خط مرجوع شده نباید کل سفارش مرجوع علامت بخورد');
  assert.equal(afterRet.lines.find((l) => l.lineId === 'ord_mp_3_ln_1').deliveryState, 'returned_to_supplier');
  assert.equal(afterRet.lines.find((l) => l.lineId === 'ord_mp_3_ln_1').returnedQty, 1);
  assert.equal(afterRet.lines.find((l) => l.lineId === 'ord_mp_3_ln_2').returnedQty || 0, 0);

  const ledgers = Reports.computeSupplierLedgers([order], accRepo.getData(), {});
  assert.equal(ledgers.find((s) => s.id === 'sup_1').dueBalance, 0, 'بدهی خط مرجوعی باید صفر شود');
  assert.equal(ledgers.find((s) => s.id === 'sup_1').totalReturnedAfterDelivery, 1_200_000);
  assert.equal(ledgers.find((s) => s.id === 'sup_2').dueBalance, 900_000, 'بدهی خط دوم نباید تغییر کند');
});

test('Stage 3.5: سود سفارش = جمع (فروش - خرید) خطوط و سازگاری عقب‌رو برای سفارش قدیمی', () => {
  const order = makeThreeLineOrder();
  const breakdown = computeOrderLinesProfitBreakdown(order, null);
  assert.equal(breakdown.totalSale, 4_500_000);
  assert.equal(breakdown.totalBuy, 2_400_000);
  assert.equal(breakdown.totalProfit, 2_100_000);
  assert.equal(breakdown.bySupplier.length, 3);
  assert.equal(breakdown.bySupplier.find((x) => x.supplierId === 'sup_1').profit, 800_000);
  assert.equal(breakdown.bySupplier.find((x) => x.supplierId === 'sup_2').profit, 700_000); // 1.6m - 0.9m
  assert.equal(breakdown.byProduct.length, 3);

  // سفارش قدیمی تک‌محصولی بدون آرایه lines و parcels
  const legacyOrder = {
    id: 'ord_leg_1',
    oc: '1001',
    date: '1404/05/03',
    product: 'کیف کلاسیک',
    amount: 1_500_000,
    supplierId: 'sup_1',
    supplier: 'کارگاه تبریز',
    barcode: '999999999999999999999999',
    parcel: { barcode: '999999999999999999999999', date: '1404/05/04' },
  };
  const legacyFin = normalizeOrderFinV6(legacyOrder.id, { orderId: legacyOrder.id, buy: 900_000, supplierId: 'sup_1' }, legacyOrder);
  const legacyStates = computeOrderLinesDeliveryState(legacyOrder, legacyFin, []);
  assert.equal(legacyStates.length, 1);
  assert.equal(legacyStates[0].netDueAmount, 900_000);

  const legacyProfit = computeOrderLinesProfitBreakdown(legacyOrder, legacyFin);
  assert.equal(legacyProfit.totalSale, 1_500_000);
  assert.equal(legacyProfit.totalBuy, 900_000);
  assert.equal(legacyProfit.totalProfit, 600_000);
});

test('Stage 3.6: تراز دفتر کل (sum debit === sum credit) با سفارش‌های قدیمی، چندمحصولی، چندبارکدی و هزینه ارسال', () => {
  createFreshEnv();
  const legacyOrder = {
    id: 'ord_leg_bal',
    oc: '1002',
    date: '1404/05/01',
    customerName: 'علی',
    product: 'کفش کلاسیک',
    amount: 1_500_000,
    paymentMethod: 'نقد',
    supplier: 'کارگاه تبریز',
    supplierId: 'sup_1',
    barcode: '888888888888888888888888',
    parcel: { barcode: '888888888888888888888888', date: '1404/05/02' },
    status: 'shipped',
  };
  accRepo.saveOrderFin(legacyOrder.id, legacyOrder.date, { buy: 900_000, supplierId: 'sup_1', sourcing: 'supplier' }, { actor: 'مدیر' });

  const mpOrder = makeThreeLineOrder();
  seedThreeLineOrderFin(mpOrder);
  mpOrder.parcels = [
    { id: 'prc_1', barcode: BC1, carrierId: 'post', supplierId: 'sup_1', date: '1404/05/02', lineIds: ['ord_mp_3_ln_1'] },
    { id: 'prc_2', barcode: BC2, carrierId: 'tipax', supplierId: 'sup_2', date: '1404/05/04', lineIds: ['ord_mp_3_ln_2'] },
  ];
  accRepo.registerOrderBarcodeDelivery(mpOrder.id, { barcode: BC1, shippedDate: '1404/05/02', lineIds: ['ord_mp_3_ln_1'], order: mpOrder });
  accRepo.registerOrderBarcodeDelivery(mpOrder.id, { barcode: BC2, shippedDate: '1404/05/04', lineIds: ['ord_mp_3_ln_2'], order: mpOrder });

  accRepo.upsertSupplierPostagePayable({
    parcelId: 'prc_1', barcode: BC1, supplierId: 'sup_1', amount: 60_000, date: '1404/05/02', postagePaidBySupplier: false, orderId: mpOrder.id,
  });
  accRepo.upsertSupplierPostagePayable({
    parcelId: 'prc_2', barcode: BC2, supplierId: 'sup_2', amount: 75_000, date: '1404/05/04', postagePaidBySupplier: false, orderId: mpOrder.id,
  });

  // گزارش ماه نمونه برای فقط سفارش قدیمی نباید تغییر کند
  const legacyOnlySummary = Calc.calculatePeriodSummary({
    orders: [legacyOrder],
    accData: accRepo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1404/05/01', endDate: '1404/05/31' },
  });
  assert.equal(legacyOnlySummary.netSales, 1_500_000);

  // بررسی تراز کل دفتر با تمام سفارش‌ها و ۲ هزینه ارسال پستی
  const accData = accRepo.getData();
  const fullSummary = Calc.calculatePeriodSummary({
    orders: [legacyOrder, mpOrder],
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1404/05/01', endDate: '1404/05/31' },
  });
  const entries = Ledger.buildAutoEntries(fullSummary, accData);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true, 'جمع بدهکار باید دقیقاً برابر جمع بستانکار باشد');
  assert.equal(tb.totalDebit, tb.totalCredit);
});

test('Stage 3.7: ویرایش سفارش از طریق buildOrderFinLinesPatch فیلدهای پرداخت/بارکد خطوط را حفظ می‌کند', () => {
  const prevFin = {
    buy: 1_200_000,
    supplierId: 'sup_1',
    lines: [
      {
        lineId: 'ord_e_ln_1',
        name: 'کفش چرم',
        qty: 1,
        sourcing: 'supplier',
        supplierId: 'sup_1',
        buyPrice: 1_200_000,
        unitPrice: 2_000_000,
        payableStatus: 'due',
        dueBarcode: BC1,
        dueAt: '1404/05/02',
        dueCarrierId: 'post',
        deliveryState: 'shipped_by_supplier',
      },
    ],
  };
  const updatedLines = [
    {
      lineId: 'ord_e_ln_1',
      name: 'کفش چرم مشکی',
      qty: 1,
      sourcing: 'supplier',
      supplierId: 'sup_1',
      buyPrice: 1_200_000,
      unitPrice: 2_100_000,
    },
  ];
  const patch = buildOrderFinLinesPatch('ord_e', updatedLines, prevFin);
  assert.equal(patch.lines[0].payableStatus, 'due');
  assert.equal(patch.lines[0].dueBarcode, BC1);
  assert.equal(patch.lines[0].dueAt, '1404/05/02');
  assert.equal(patch.lines[0].dueCarrierId, 'post');
  assert.equal(patch.lines[0].unitPrice, 2_100_000);
});
