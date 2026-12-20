/**
 * تست‌های مرحله ۲ — رفع باگ‌های پولی حسابداری:
 * 1. softDeletePayment و restorePayment + Undo: بازمحاسبه دقیق supplierPaid / supplierPayableStatus
 * 2. تخصیص ترتیبی پرداخت جزئی در مودال تسویه و addPayment (تیک supplierPaid فقط وقتی کل مبلغ پرداخت شد)
 * 3. سفارش پرداخت‌شده با تیک قدیمی که بعد کنسل/مرجوع شده -> طلب ما از تأمین‌کننده (computeSupplierLedgersV6 + دفتر روزنامه)
 * 4. مانده منفی تأمین‌کننده + پرداخت برگشتی تأمین‌کننده (supplier_refund)
 * 5. رسید تحویل کالای مرجوعی/کنسلی نباید «تسویه‌نشده» بماند یا در FIFO انتخاب شود
 * 6. recordSupplierReturnAfterDelivery و وجود دکمه در جزئیات سفارش و صورت‌حساب
 * 7. برابری دقیق مانده حساب ۲۰۱ (بدهی تأمین‌کنندگان) در دفتر روزنامه با جمع dueBalance تأمین‌کننده‌ها
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  accRepo,
  Calc,
  Ledger,
  Reports,
  SupplierDelivery,
  SupplierDispatch,
} from '../web/src/core/accountingEngine.js';

function readText(relPath) {
  return fs.readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
}

test('Stage2-1 & 2) Partial supplier payment, sequential allocation, softDeletePayment, Undo, and restorePayment recalculate orderFin state', () => {
  const prevSnap = accRepo.exportSnapshot();
  const orders = [
    {
      id: 's2_o1',
      code: 9001,
      date: '1405/06/01',
      amount: 3000000,
      paymentMethod: 'cash',
      product: 'کیف چرم',
      supplier: 'کارگاه الف',
      parcel: { barcode: '111122223333444455556666', date: '1405/06/02' },
    },
    {
      id: 's2_o2',
      code: 9002,
      date: '1405/06/03',
      amount: 2500000,
      paymentMethod: 'cash',
      product: 'کمربند چرم',
      supplier: 'کارگاه الف',
      parcel: { barcode: '222233334444555566667777', date: '1405/06/04' },
    },
  ];
  const omMap = {};

  try {
    const sup = accRepo.saveSupplier({ name: 'کارگاه الف', openingBalance: 0 }, 'تست');
    const accId = accRepo.getData().accounts.find((a) => !a.deletedAt)?.id || 'acc_bank_main';

    accRepo.saveOrderFin('s2_o1', '1405/06/01', { buy: 1000000, supplierId: sup.id, supplierPayableStatus: 'due', supplierDueAt: '1405/06/02' }, { actor: 'تست' });
    accRepo.saveOrderFin('s2_o2', '1405/06/03', { buy: 800000, supplierId: sup.id, supplierPayableStatus: 'due', supplierDueAt: '1405/06/04' }, { actor: 'تست' });

    // پرداخت ۱,۴۰۰,۰۰۰ برای دو سفارش (جمع ۱,۸۰۰,۰۰۰): اولی کامل ۱,۰۰۰,۰۰۰ و دومی جزئی ۴۰۰,۰۰۰
    let ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), omMap);
    let supL = ledgers.find((s) => s.id === sup.id);
    const fifo = SupplierDelivery.allocateSupplierOrdersFIFO(1400000, supL.unpaidOrders);
    assert.equal(fifo.allocations.length, 2);
    assert.equal(fifo.allocations[0].amount, 1000000);
    assert.equal(fifo.allocations[1].amount, 400000);

    // تست ضد over-allocate حتی در addPayment مستقیم با ورودی بزرگ‌تر از مبلغ پرداختی
    const pay1 = accRepo.addPayment({
      kind: 'supplier',
      supplierId: sup.id,
      from: accId,
      amount: 1400000,
      date: '1405/06/05',
      allocations: [
        { orderId: 's2_o1', amount: 1000000 },
        { orderId: 's2_o2', amount: 800000 }, // باید خودکار به ۴۰۰,۰۰۰ محدود شود
      ],
    }, 'تست');

    assert.equal(pay1.allocations[1].amount, 400000);
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPaid, true, 'First order is fully paid');
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPayableStatus, 'paid');
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, false, 'Second order is partial, must NOT be marked paid');
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaidAmount, 400000);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPayableStatus, 'due');

    ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), omMap);
    supL = ledgers.find((s) => s.id === sup.id);
    assert.equal(supL.dueBalance, 400000);
    assert.equal(supL.unpaidOrders.length, 1);
    assert.equal(supL.unpaidOrders[0].remainingAmount, 400000);
    assert.equal(supL.unpaidOrders[0].settlementStatus, 'partial');

    // پرداخت ۴۰۰,۰۰۰ باقی‌مانده -> تسویه کامل دومی
    const pay2 = accRepo.addPayment({
      kind: 'supplier',
      supplierId: sup.id,
      from: accId,
      amount: 400000,
      date: '1405/06/06',
      allocations: [{ orderId: 's2_o2', amount: 400000 }],
    }, 'تست');
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, true);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPayableStatus, 'paid');

    // حذف نرم pay2 -> دومی باید از paid به due برگردد
    accRepo.softDeletePayment(pay2.id, 'تست');
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, false);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaidAmount, 400000);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPayableStatus, 'due');
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPaid, true);

    // Undo حذف نرم -> دوباره هر دو paid می‌شوند
    const undone = accRepo.undoLast('تست');
    assert.ok(undone);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, true);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPayableStatus, 'paid');

    // حذف نرم pay1 و بعد بازگردانی با restorePayment
    accRepo.softDeletePayment(pay1.id, 'تست');
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPaid, false);
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPayableStatus, 'due');
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, false);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaidAmount, 400000);

    accRepo.restorePayment(pay1.id, 'تست');
    assert.equal(accRepo.getData().orderFin.s2_o1.supplierPaid, true);
    assert.equal(accRepo.getData().orderFin.s2_o2.supplierPaid, true);
  } finally {
    accRepo.importSnapshot(prevSnap, { keepLocal: false });
  }
});

test('Stage2-3, 4 & 7) Cancelled legacy-paid order creates supplier credit, supplier_refund clears it, and Account 201 equals sum of supplier dueBalance', () => {
  const prevSnap = accRepo.exportSnapshot();
  const orders = [
    {
      id: 's2_c1',
      code: 9101,
      date: '1405/06/01',
      amount: 4000000,
      paymentMethod: 'cash',
      product: 'پالتو چرم',
      supplier: 'کارگاه ب',
      status: 'cancelled',
    },
    {
      id: 's2_d1',
      code: 9102,
      date: '1405/06/02',
      amount: 5000000,
      paymentMethod: 'cash',
      product: 'کت چرم',
      supplier: 'کارگاه ج',
      parcel: { barcode: '333344445555666677778888', date: '1405/06/03' },
    },
  ];
  const omMap = { s2_c1: { cancelled: true } };

  try {
    const supB = accRepo.saveSupplier({ name: 'کارگاه ب', openingBalance: 0 }, 'تست');
    const supC = accRepo.saveSupplier({ name: 'کارگاه ج', openingBalance: 500000 }, 'تست');
    const accId = accRepo.getData().accounts.find((a) => !a.deletedAt)?.id || 'acc_bank_main';

    // سفارش s2_c1 با تیک قدیمی پرداخت شده ولی کنسل شده -> باید طلب ما ۱,۵۰۰,۰۰۰ باشد (dueBalance = -1,500,000)
    accRepo.saveOrderFin('s2_c1', '1405/06/01', { buy: 1500000, supplierId: supB.id, supplierPaid: true }, { actor: 'تست' });
    // سفارش s2_d1 تحویل‌شده بدون پرداخت با خرید ۲,۰۰۰,۰۰۰ و مانده اول ۵۰۰,۰۰۰ -> بدهی ۲,۵۰۰,۰۰۰
    accRepo.saveOrderFin('s2_d1', '1405/06/02', { buy: 2000000, supplierId: supC.id }, { actor: 'تست' });

    let data = accRepo.getData();
    let ledgers = Reports.computeSupplierLedgers(orders, data, omMap);
    let ledgerB = ledgers.find((s) => s.id === supB.id);
    let ledgerC = ledgers.find((s) => s.id === supC.id);
    assert.equal(ledgerB.dueBalance, -1500000, 'Cancelled order with legacy supplierPaid must create negative dueBalance (our credit)');
    assert.equal(ledgerC.dueBalance, 2500000);

    // بررسی برابری حساب ۲۰۱ در دفتر روزنامه با جمع dueBalance تأمین‌کننده‌ها
    const checkParity201 = () => {
      const snap = accRepo.getData();
      const sups = Reports.computeSupplierLedgers(orders, snap, omMap);
      const sumDue = sups.reduce((a, s) => a + s.dueBalance, 0);
      const summary = Calc.calculatePeriodSummary({ orders, accData: snap, omMap, cxMap: {}, filters: { startDate: '1405/01/01', endDate: '1405/12/29' } });
      const entries = Ledger.buildAutoEntries(summary, snap);
      const tb = Ledger.computeTrialBalance(entries);
      assert.equal(tb.balanced, true, 'Trial balance must always stay balanced');
      const row201 = tb.accounts.find((a) => a.key === 'payable_supplier');
      const bal201 = row201 ? row201.credit - row201.debit : 0;
      assert.equal(bal201, sumDue, `Account 201 (${bal201}) must strictly equal sum(supplier.dueBalance) (${sumDue})`);
    };

    checkParity201();

    // دریافت ۶۰۰,۰۰۰ تومان وجه نقد از کارگاه ب بابت طلب ما (supplier_refund)
    const balBefore = Reports.computeAccountBalances(orders, accRepo.getData(), omMap).find((a) => a.id === accId).computedBalance;
    const refundPay = accRepo.addPayment({
      kind: 'supplier_refund',
      supplierId: supB.id,
      to: accId,
      amount: 600000,
      date: '1405/06/10',
      note: 'برگشت وجه بابت سفارش لغوشده',
    }, 'تست');
    const balAfter = Reports.computeAccountBalances(orders, accRepo.getData(), omMap).find((a) => a.id === accId).computedBalance;
    assert.equal(balAfter, balBefore + 600000, 'supplier_refund must add cash inflow to selected account');

    ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), omMap);
    ledgerB = ledgers.find((s) => s.id === supB.id);
    assert.equal(ledgerB.totalReceivedFromSupplier, 600000);
    assert.equal(ledgerB.dueBalance, -900000);
    checkParity201();

    // حذف نرم دریافت وجه و بررسی بازگشت بدهی/طلب و حساب ۲۰۱
    accRepo.softDeletePayment(refundPay.id, 'تست');
    ledgers = Reports.computeSupplierLedgers(orders, accRepo.getData(), omMap);
    assert.equal(ledgers.find((s) => s.id === supB.id).dueBalance, -1500000);
    checkParity201();

    accRepo.restorePayment(refundPay.id, 'تست');
    checkParity201();
  } finally {
    accRepo.importSnapshot(prevSnap, { keepLocal: false });
  }
});

test('Stage2-5, 6 & 7) Returned delivery receipt is marked returned, excluded from unpaidDeliveries & FIFO, and Account 201 stays exact', () => {
  const prevSnap = accRepo.exportSnapshot();
  const orders = [
    {
      id: 's2_r1',
      code: 9201,
      date: '1405/06/01',
      amount: 3500000,
      paymentMethod: 'cash',
      product: 'کفش چرم مردانه',
      supplier: 'کارگاه د',
    },
    {
      id: 's2_r2',
      code: 9202,
      date: '1405/06/02',
      amount: 2800000,
      paymentMethod: 'cash',
      product: 'کفش چرم زنانه',
      supplier: 'کارگاه د',
    },
  ];
  const omMap = {};

  try {
    const sup = accRepo.saveSupplier({ name: 'کارگاه د', openingBalance: 0 }, 'تست');
    accRepo.saveOrderFin('s2_r1', '1405/06/01', { buy: 1200000, supplierId: sup.id }, { actor: 'تست' });
    accRepo.saveOrderFin('s2_r2', '1405/06/02', { buy: 900000, supplierId: sup.id }, { actor: 'تست' });

    const deliv1 = accRepo.saveSupplierDelivery({
      supplierId: sup.id,
      deliveredAt: '1405/06/03',
      mode: 'warehouse',
      lines: [{ orderId: 's2_r1', lineId: 's2_r1_ln_1', name: 'کفش چرم مردانه', qtyDelivered: 1, unitBuyPrice: 1200000 }],
    }, { actor: 'تست' });

    const deliv2 = accRepo.saveSupplierDelivery({
      supplierId: sup.id,
      deliveredAt: '1405/06/04',
      mode: 'warehouse',
      lines: [{ orderId: 's2_r2', lineId: 's2_r2_ln_1', name: 'کفش چرم زنانه', qtyDelivered: 1, unitBuyPrice: 900000 }],
    }, { actor: 'تست' });

    // برگشت به تأمین‌کننده برای سفارش اول (s2_r1)
    accRepo.recordSupplierReturnAfterDelivery('s2_r1', {
      lineId: 's2_r1_ln_1',
      returnDate: '1405/06/05',
      reason: 'ایراد دوخت',
      actor: 'تست',
    });

    const data = accRepo.getData();
    const ledgers = Reports.computeSupplierLedgers(orders, data, omMap);
    const supL = ledgers.find((s) => s.id === sup.id);
    assert.equal(supL.dueBalance, 900000, 'Returned delivery must reduce dueBalance to only deliv2');

    const d1State = supL.deliveries.find((d) => d.id === deliv1.id);
    const d2State = supL.deliveries.find((d) => d.id === deliv2.id);
    assert.equal(d1State.settlementStatus, 'returned');
    assert.equal(d1State.remainingAmount, 0);
    assert.equal(d2State.settlementStatus, 'unpaid');
    assert.equal(d2State.remainingAmount, 900000);

    // رسید برگشتی نباید در unpaidDeliveries یا FIFO بیاید
    assert.equal(supL.unpaidDeliveries.length, 1);
    assert.equal(supL.unpaidDeliveries[0].id, deliv2.id);
    const fifo = SupplierDelivery.allocateSupplierPaymentFIFO(1500000, supL.deliveries);
    assert.equal(fifo.allocations.length, 1);
    assert.equal(fifo.allocations[0].deliveryId, deliv2.id);
    assert.equal(fifo.allocations[0].amount, 900000);

    const st = SupplierDispatch.buildSupplierStatementData(supL, data);
    assert.equal(st.deliveries.find((d) => d.id === deliv1.id).settlementStatus, 'returned');

    // برابری حساب ۲۰۱ با جمع مانده همه‌ی تأمین‌کننده‌ها
    const sumAllDue = ledgers.reduce((a, s) => a + s.dueBalance, 0);
    const summary = Calc.calculatePeriodSummary({ orders, accData: data, omMap, cxMap: {}, filters: { startDate: '1405/01/01', endDate: '1405/12/29' } });
    const entries = Ledger.buildAutoEntries(summary, data);
    const tb = Ledger.computeTrialBalance(entries);
    const row201 = tb.accounts.find((a) => a.key === 'payable_supplier');
    assert.equal(row201.credit - row201.debit, sumAllDue);
  } finally {
    accRepo.importSnapshot(prevSnap, { keepLocal: false });
  }
});

test('Stage2-UI) Return-to-Supplier and Receive-Money controls exist in UI modules', () => {
  const orderModal = readText('web/src/modules/ordersDetailModal.js');
  const delivModal = readText('web/src/modules/supplierDeliveryModal.js');
  const bankModals = readText('web/src/modules/accountingBankModals.js');
  const subTabs = readText('web/src/modules/accountingTabs/suppliersTab.js');

  assert.match(orderModal, /data-od-sup-return/);
  assert.match(orderModal, /recordSupplierReturnAfterDelivery/);
  assert.match(delivModal, /data-st-sup-return-oid/);
  assert.match(delivModal, /recordSupplierReturnAfterDelivery/);
  assert.match(bankModals, /openSupplierReceiveMoneyModal/);
  assert.match(bankModals, /supplier_refund/);
  assert.match(subTabs, /data-sup-refund/);
  assert.match(subTabs, /طلب ما از تأمین‌کنندگان/);
});
