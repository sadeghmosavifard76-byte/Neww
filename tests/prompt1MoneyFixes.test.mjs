/**
 * تست‌های TDD پرامپت ۱ — اصلاح ۵ باگ فوری مالی
 * (همه‌ی داده‌ها ساختگی هستند)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
  key: (i) => Array.from(memStorage.keys())[i] || null,
  get length() { return memStorage.size; },
};

const { accRepo, Ledger } = await import('../web/src/core/accountingEngine.js');
const {
  toIntToman,
  ensurePayrollState,
  createMonthlyPayslip,
} = await import('../web/src/core/payrollEngine.js');

function resetAccRepo() {
  const data = accRepo.getData();
  const accId = data.accounts?.[0]?.id || 'main_bank';
  return { accId, data };
}

test('Prompt 1.1: جلوگیری از دوباره‌شماری اقساط در computeOrderCashTxns و ثبت pos_fee اضافه در حالت net', () => {
  const { accId } = resetAccRepo();
  const orderId = 'ord_p1_inst_double';
  const order = {
    id: orderId,
    code: 9501,
    oc: '9501',
    date: '1404/07/01',
    customerName: 'مشتری تست ۱',
    product: 'کیف چرم',
    amount: 1_000_000,
    amountToman: 1_000_000,
    deposit: 200_000,
    paymentMethod: 'card',
    status: 'shipped',
  };

  accRepo.saveOrderInstallments(orderId, order.date, [
    { id: 'inst_a', dueDate: '1404/07/10', amount: 400_000 },
    { id: 'inst_b', dueDate: '1404/07/20', amount: 400_000 },
  ], { order, om: { depositOnly: false }, actor: 'تست' });

  accRepo.recordInstallmentPayment(orderId, 'inst_a', {
    amount: 400_000,
    accountId: accId,
    paidAt: '1404/07/10',
    order,
    actor: 'تست',
  });
  accRepo.recordInstallmentPayment(orderId, 'inst_b', {
    amount: 400_000,
    accountId: accId,
    paidAt: '1404/07/20',
    order,
    actor: 'تست',
  });

  accRepo.rebuildCashTxnsForOrder(orderId, { order, omMap: { [orderId]: { depositOnly: false } }, actor: 'تست' });
  const txns = (accRepo.getData().cashTxns || []).filter(
    (t) =>
      !t.deletedAt &&
      t.direction === 'in' &&
      (t.source?.id === orderId || String(t.source?.id || '').startsWith(`${orderId}:`))
  );
  const netIn = txns.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  assert.ok(netIn <= 1_000_000, `خالص ورودی نباید بیشتر از ۱٬۰۰۰٬۰۰۰ باشد؛ مقدار فعلی: ${netIn}`);

  // بررسی حالت net وقتی کارمزد از cashBaseGross بیشتر باشد -> باید pos_fee خروجی ثبت شود
  const testOrder2 = { ...order, id: 'ord_p1_posfee', amount: 1_000_000, amountToman: 1_000_000, deposit: 0, paymentMethod: 'card' };
  const fakeAccData = {
    settings: { ...accRepo.getData().settings, posFeeMode: 'net', pct: { ...(accRepo.getData().settings?.pct || {}), card: 200 } },
    accounts: [{ id: accId, type: 'bank', isDefault: true }],
    orderFin: { ord_p1_posfee: { cashAccountId: accId } },
    cashTxns: [
      {
        id: 'tx_inst_full',
        direction: 'in',
        amount: 995_000,
        source: { type: 'installment', id: 'ord_p1_posfee:inst_1:1' },
        deletedAt: null,
      },
    ],
  };
  const desired = Ledger.computeOrderCashTxns(testOrder2, fakeAccData, {}, { actor: 'تست' });
  const feeTxn = desired.find((t) => t.source?.type === 'pos_fee' && t.direction === 'out');
  assert.ok(feeTxn && feeTxn.amount === 5_000, `مابه‌التفاوت کارمزد در حالت net باید ۵٬۰۰۰ pos_fee خروجی ثبت شود؛ مقدار فعلی: ${feeTxn?.amount}`);
});

test('Prompt 1.2: saveOrderInstallments حفظ سابقه پرداخت/فیش، جلوگیری از کاهش مبلغ زیر پرداخت‌شده و عدم تکرار شناسه تراکنش', () => {
  const { accId } = resetAccRepo();
  const orderId = 'ord_p1_inst_keep';
  const order = {
    id: orderId,
    code: 9502,
    oc: '9502',
    date: '1404/07/01',
    customerName: 'مشتری تست ۲',
    product: 'کفش چرم',
    amount: 500_000,
    amountToman: 500_000,
    deposit: 0,
    paymentMethod: 'card',
    status: 'pending',
  };

  accRepo.saveOrderInstallments(orderId, order.date, [
    { id: 'inst_k1', dueDate: '1404/07/15', amount: 500_000 },
  ], { order, om: {}, actor: 'تست' });

  accRepo.recordInstallmentPayment(orderId, 'inst_k1', {
    amount: 300_000,
    accountId: accId,
    paidAt: '1404/07/10',
    receiptImageId: 'img_r1',
    receiptText: 'متن رسید ۱',
    order,
    actor: 'تست',
  });

  // تلاش برای کاهش مبلغ قسط به کمتر از ۳۰۰٬۰۰۰ باید خطا بدهد
  assert.throws(
    () => accRepo.saveOrderInstallments(orderId, order.date, [
      { id: 'inst_k1', dueDate: '1404/07/15', amount: 200_000, paidAmount: 200_000 },
    ], { order, om: {}, actor: 'تست' }),
    /کمتر از مبلغ دریافت|دریافت/
  );

  // ذخیره دوباره برنامه بدون ارسال paymentHistory/accountId/receipt* باید آن‌ها را حفظ کند
  accRepo.saveOrderInstallments(orderId, order.date, [
    { id: 'inst_k1', dueDate: '1404/07/18', amount: 500_000, paidAmount: 300_000 },
  ], { order, om: {}, actor: 'تست' });

  const afterSave = accRepo.getData().orderFin[orderId].installments[0];
  assert.equal(afterSave.paymentHistory?.length, 1, 'paymentHistory نباید پاک شود');
  assert.equal(afterSave.accountId, accId, 'accountId نباید پاک شود');
  assert.equal(afterSave.receiptImageId, 'img_r1', 'receiptImageId نباید پاک شود');
  assert.equal(afterSave.receiptText, 'متن رسید ۱', 'receiptText نباید پاک شود');

  // دریافت ۲۰۰٬۰۰۰ باقی‌مانده باید تراکنش دوم بسازد (جمع ۵۰۰٬۰۰۰)
  accRepo.recordInstallmentPayment(orderId, 'inst_k1', {
    amount: 200_000,
    accountId: accId,
    paidAt: '1404/07/18',
    order,
    actor: 'تست',
  });

  const instTxns = (accRepo.getData().cashTxns || []).filter(
    (t) => !t.deletedAt && t.source?.type === 'installment' && String(t.source?.id || '').startsWith(`${orderId}:inst_k1:`)
  );
  assert.equal(instTxns.length, 2, 'باید دو تراکنش مجزا ثبت شده باشد');
  assert.equal(instTxns.reduce((s, t) => s + t.amount, 0), 500_000);
});

test('Prompt 1.3: createMonthlyPayslip نباید روی فیش paid همان پرسنل و ماه فیش دوم بسازد', () => {
  const st = ensurePayrollState({});
  st.staff.push({
    id: 'st_p1_1',
    name: 'کارمند تست',
    roleTitle: 'فروشنده',
    baseSalary: 10_000_000,
    payday: 1,
    holidayShift: 'prev',
    active: true,
  });
  st.payslips.push({
    id: 'slip_paid_1',
    staffId: 'st_p1_1',
    ym: '1404/07',
    status: 'paid',
    netPay: 10_000_000,
    paidAmount: 10_000_000,
  });

  assert.throws(
    () => createMonthlyPayslip(st, { staffId: 'st_p1_1', ym: '1404/07', actor: 'تست' }),
    /پرداخت/
  );
});

test('Prompt 1.4: toIntToman رشته‌های دارای نقطه، ویرگول و ارقام فارسی را درست می‌خواند', () => {
  assert.equal(toIntToman('120.000'), 120000);
  assert.equal(toIntToman('1.250.000'), 1250000);
  assert.equal(toIntToman('۱۲,۰۰۰'), 12000);
  assert.equal(toIntToman('۱٬۲۵۰٬۰۰۰'), 1250000);
  assert.equal(toIntToman(45000), 45000);
});

test('Prompt 1.5: saveSupplierCharge در ویرایش باید تراکنش بانک موجود را هم به‌روز کند', () => {
  const { accId } = resetAccRepo();
  const created = accRepo.saveSupplierCharge({
    supplierId: 'sup_p1_1',
    supplierName: 'کارگاه تست',
    orderId: 'ord_p1_chg',
    orderCode: '9505',
    reason: 'shipping',
    totalCost: 100_000,
    shareMode: 'supplier_all',
    payFromAccountId: accId,
    date: '1404/07/05',
    note: 'ارسال اولیه',
  }, { actor: 'تست' });

  const edited = accRepo.saveSupplierCharge({
    id: created.id,
    supplierId: 'sup_p1_1',
    supplierName: 'کارگاه تست',
    orderId: 'ord_p1_chg',
    orderCode: '9505',
    reason: 'shipping',
    totalCost: 175_000,
    shareMode: 'supplier_all',
    payFromAccountId: accId,
    date: '1404/07/06',
    note: 'مبلغ اصلاح‌شده',
  }, { actor: 'تست' });

  const matchingTxns = (accRepo.getData().cashTxns || []).filter(
    (t) => !t.deletedAt && t.source?.type === 'supplier_charge' && t.source?.id === edited.id
  );
  assert.equal(matchingTxns.length, 1);
  assert.equal(matchingTxns[0].amount, 175_000, 'مبلغ تراکنش بانک باید پس از ویرایش به‌روز شود');
  assert.equal(matchingTxns[0].date, '1404/07/06', 'تاریخ تراکنش بانک باید پس از ویرایش به‌روز شود');
});
