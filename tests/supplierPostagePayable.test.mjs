/**
 * تست جامع انتساب تأمین‌کننده و بدهی هزینه ارسال پستی مرسوله‌ها (`supplierPostagePayables`)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// شبیه‌سازی ساده localStorage برای AccountingRepository در محیط Node
if (!globalThis.localStorage) {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    clear: () => mem.clear(),
  };
}

import {
  AccountingRepository,
  Calc,
  Ledger,
  ConflictError,
  PeriodLockedError,
  createDefaultSettings,
  migrateAccData,
} from '../web/src/core/accountingEngine.js';
import {
  computeSupplierLedgersV6,
  allocateSupplierPaymentFIFO,
} from '../web/src/core/supplierDelivery.js';
import {
  buildSupplierStatementData,
  buildSupplierStatementCsv,
} from '../web/src/core/supplierDispatch.js';
import {
  extractPostageFromText,
  parsePostalReceiptText,
} from '../web/src/services/importExport.js';
import {
  PARCEL_SUPPLIER_SELF,
  resolveParcelSupplierLabel,
  validatePostageInput,
  doesSupplierMatchOrder,
  getParcelsSearchData,
} from '../web/src/modules/parcels.js';
import {
  UNIFIED_SEARCH_FILTERS,
  runUnifiedSearch,
} from '../web/src/ui/globalSearch.js';

function createFreshRepo() {
  globalThis.localStorage.clear();
  const repo = new AccountingRepository({ fresh: true });
  const d = repo.getData();
  d.settings = createDefaultSettings();
  d.suppliers = [
    { id: 'sup_1', name: 'همراه چرم', active: true, openingBalance: 0, deletedAt: null },
    { id: 'sup_2', name: 'تولیدی نگین', active: true, openingBalance: 0, deletedAt: null },
  ];
  d.supplierDeliveries = [];
  d.supplierCharges = [];
  d.supplierPostagePayables = [];
  d.payments = [];
  d.cashTxns = [];
  d.expenses = [];
  d.accounts = [{ id: 'acc_bank', name: 'بانک', type: 'bank', openingBalance: 5000000, active: true }];
  d.closedPeriods = [];
  d.audit = [];
  return repo;
}

const BC1 = '123456789012345678901234';
const BC2 = '987654321098765432109876';
const BC_FA_SPACED = '۱۲۳۴ ۵۶۷۸ ۹۰۱۲ ۳۴۵۶ ۷۸۹۰ ۱۲۳۴';

test('استخراج غیرحدسی هزینه ارسال از متن رسید (تومان، ریال، بدون واحد، و ناموجود)', () => {
  const rToman = extractPostageFromText('علی رضایی | تهران | 123456789012345678901234 | کرایه: 65,000 تومان');
  assert.equal(rToman.postageUnit, 'toman');
  assert.equal(rToman.postageCost, '65000');

  const rRial = extractPostageFromText('مریم احمدی | شیراز | 987654321098765432109876 | هزینه پست 750,000 ریال');
  assert.equal(rRial.postageUnit, 'rial');
  assert.equal(rRial.postageCost, '75000');

  const rUnitless = extractPostageFromText('سارا کریمی | تبریز | 111122223333444455556666 | کرایه 85000');
  assert.equal(rUnitless.postageRaw, '85000');
  assert.equal(rUnitless.postageUnit, '');
  assert.equal(rUnitless.postageCost, '');

  const rMissing = extractPostageFromText('رضا موسوی | اصفهان | 222233334444555566667777');
  assert.equal(rMissing.postageRaw, '');
  assert.equal(rMissing.postageUnit, '');
  assert.equal(rMissing.postageCost, '');

  const parsedRows = parsePostalReceiptText(
    'علی رضایی | تهران | 123456789012345678901234 | 55,000 تومان\nمریم احمدی | شیراز | 987654321098765432109876',
    []
  );
  assert.equal(parsedRows.length, 2);
  assert.equal(parsedRows[0].postageCost, '55000');
  assert.equal(parsedRows[0].postageUnit, 'toman');
  assert.equal(parsedRows[1].postageCost, '');
  assert.equal(parsedRows[1].postageRaw, '');
});

test('اعتبارسنجی هزینه ارسال، تطابق تأمین‌کننده و برچسب‌گذاری مرسوله‌های قدیمی', () => {
  assert.equal(validatePostageInput('').ok, false);
  assert.equal(validatePostageInput('').missing, true);
  assert.equal(validatePostageInput('0').ok, true);
  assert.equal(validatePostageInput('۰').value, 0);
  assert.equal(validatePostageInput('65,000').value, 65000);
  assert.equal(validatePostageInput('-100').ok, false);
  assert.equal(validatePostageInput('12.5').ok, false);

  const suppliers = [{ id: 'sup_1', name: 'همراه چرم' }, { id: 'sup_2', name: 'تولیدی نگین' }];
  assert.equal(resolveParcelSupplierLabel({ supplierId: null }, suppliers), 'نامشخص');
  assert.equal(resolveParcelSupplierLabel({ supplierId: PARCEL_SUPPLIER_SELF }, suppliers), 'ارسال خودمان');
  assert.equal(resolveParcelSupplierLabel({ supplierId: 'sup_1' }, suppliers), 'همراه چرم');

  assert.equal(doesSupplierMatchOrder('sup_1', { supplierId: 'sup_1' }, suppliers), true);
  assert.equal(doesSupplierMatchOrder('sup_1', { supplierId: 'sup_2' }, suppliers), false);
  assert.equal(doesSupplierMatchOrder('sup_1', { supplier: 'تولیدی نگین' }, suppliers), false);
  assert.equal(doesSupplierMatchOrder(PARCEL_SUPPLIER_SELF, { supplierId: 'sup_2' }, suppliers), true);

  const idx = getParcelsSearchData(
    [{ id: 'p1', barcode: BC1, name: 'علی', city: 'تهران', supplierId: 'sup_1' }],
    1,
    suppliers
  );
  assert.ok(idx.hays[0].includes('همراه چرم'));
});

test('قوانین بدهی هزینه ارسال: تأمین‌کننده، خودمان، ارسال با تأمین‌کننده، و مرسوله بدون سفارش', () => {
  const repo = createFreshRepo();

  // ۱) ارسال با خود تأمین‌کننده -> بدهی نباید ثبت شود
  const resPaidBySup = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 70000,
    date: '1405/03/10',
    postagePaidBySupplier: true,
    orderId: 'o1',
  });
  assert.equal(resPaidBySup.action, 'none');
  assert.equal(repo.getSupplierPostagePayableByBarcode(BC1), null);

  // ۲) ارسال توسط خودمان -> هرگز بدهی تأمین‌کننده ساخته نمی‌شود
  const resSelf = repo.upsertSupplierPostagePayable({
    parcelId: 'p2',
    barcode: BC2,
    supplierId: PARCEL_SUPPLIER_SELF,
    amount: 80000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
  });
  assert.equal(resSelf.action, 'none');

  // ۳) مرسوله بدون سفارش (آزاد) با تأمین‌کننده مشخص و عدم پرداخت توسط تأمین‌کننده -> بدهی ثبت می‌شود
  const resUnmatched = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 65000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
    orderId: '',
  });
  assert.equal(resUnmatched.action, 'created');
  assert.equal(resUnmatched.entry.amount, 65000);

  // بررسی اینکه هزینه ارسال بدهی را افزایش می‌دهد ولی در totalDelivered و totalSupplierChargesShare نمی‌آید
  const ledgers = computeSupplierLedgersV6([], repo.getData());
  const sup1 = ledgers.find((s) => s.id === 'sup_1');
  assert.equal(sup1.totalPostagePayable, 65000);
  assert.equal(sup1.postageParcelsCount, 1);
  assert.equal(sup1.totalDelivered, 0);
  assert.equal(sup1.totalSupplierChargesShare, 0);
  assert.equal(sup1.dueBalance, 65000);

  // بررسی عدم بدهی عطف‌به‌ماسق برای مرسوله قدیمی
  const sup2 = ledgers.find((s) => s.id === 'sup_2');
  assert.equal(sup2.totalPostagePayable, 0);
  assert.equal(sup2.dueBalance, 0);
});

test('ایدمپوتنسی بر اساس بارکد نرمال‌شده، ویرایش، تغییر به خودمان، حذف نرم و کنترل نسخه همزمان', () => {
  const repo = createFreshRepo();

  const c1 = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 50000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
  });
  assert.equal(c1.action, 'created');

  // ورود مجدد با ارقام فارسی و فاصله -> هیچ ردیف تکراری ساخته نمی‌شود
  const c2 = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC_FA_SPACED,
    supplierId: 'sup_1',
    amount: 50000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
  });
  assert.equal(c2.action, 'unchanged');
  assert.equal(repo.getData().supplierPostagePayables.filter((x) => !x.deletedAt).length, 1);

  // ویرایش مبلغ -> update می‌شود
  const u1 = repo.upsertSupplierPostagePayable(
    {
      parcelId: 'p1',
      barcode: BC1,
      supplierId: 'sup_1',
      amount: 72000,
      date: '1405/03/11',
      postagePaidBySupplier: false,
    },
    { expectedVersion: c1.entry.version }
  );
  assert.equal(u1.action, 'updated');
  assert.equal(u1.entry.amount, 72000);

  // نسخه قدیمی -> ConflictError
  assert.throws(
    () =>
      repo.upsertSupplierPostagePayable(
        {
          parcelId: 'p1',
          barcode: BC1,
          supplierId: 'sup_1',
          amount: 90000,
          date: '1405/03/11',
          postagePaidBySupplier: false,
        },
        { expectedVersion: 1 }
      ),
    ConflictError
  );

  // تغییر به «ارسال خودمان» -> بدهی پرداخت‌نشده قبلی برگشت/حذف نرم می‌شود
  const rev = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: PARCEL_SUPPLIER_SELF,
    amount: 72000,
    date: '1405/03/11',
    postagePaidBySupplier: false,
  });
  assert.equal(rev.action, 'reversed');
  assert.equal(repo.getSupplierPostagePayableByBarcode(BC1), null);
});

test('تسویه FIFO ترکیبی تحویل + هزینه ارسال و قفل ویرایش/حذف روی ردیف تسویه‌شده', () => {
  const repo = createFreshRepo();

  // یک رسید تحویل قدیمی‌تر و یک بدهی هزینه ارسال جدیدتر
  repo.getData().supplierDeliveries.push({
    id: 'del_1',
    supplierId: 'sup_1',
    orderId: 'ord_1',
    barcode: BC2,
    deliveredAt: '1405/03/05',
    lines: [
      {
        orderId: 'ord_1',
        lineId: 'ln_1',
        qtyDelivered: 1,
        unitBuyPrice: 200000,
        payableAmount: 200000,
      },
    ],
    deletedAt: null,
  });
  const pp = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 60000,
    date: '1405/03/08',
    postagePaidBySupplier: false,
  }).entry;

  const testOrders = [{ id: 'ord_1', status: 'shipped', barcode: BC2, amount: 400000, buy: 200000, supplierId: 'sup_1', date: '1405/03/05' }];
  repo.getData().orderFin = {
    ord_1: {
      orderId: 'ord_1',
      buy: 200000,
      supplierId: 'sup_1',
      purchaseLines: [
        {
          id: 'ln_1',
          name: 'کیف چرم',
          qty: 1,
          unitBuyPrice: 200000,
          sourcing: 'supplier',
          supplierId: 'sup_1',
        },
      ],
    },
  };
  const before = computeSupplierLedgersV6(testOrders, repo.getData()).find((s) => s.id === 'sup_1');
  assert.equal(before.dueBalance, 260000);
  assert.equal(before.unpaidPostageEntries.length, 1);

  // تخصیص FIFO با پرداخت ۲۳۰,۰۰۰ تومان -> ۲۰۰,۰۰۰ تحویل + ۳۰,۰۰۰ هزینه ارسال
  const fifo = allocateSupplierPaymentFIFO(230000, before.unpaidDeliveries, before.unpaidPostageEntries);
  assert.equal(fifo.allocatedTotal, 230000);
  assert.equal(fifo.unallocatedAmount, 0);
  assert.equal(fifo.allocations.length, 2);
  assert.equal(fifo.allocations[0].deliveryId, 'del_1');
  assert.equal(fifo.allocations[0].amount, 200000);
  assert.equal(fifo.allocations[1].postagePayableId, pp.id);
  assert.equal(fifo.allocations[1].amount, 30000);

  repo.addPayment({
    kind: 'supplier',
    supplierId: 'sup_1',
    date: '1405/03/12',
    amount: 230000,
    accountId: 'acc_bank',
    allocations: fifo.allocations,
  });

  const after = computeSupplierLedgersV6(testOrders, repo.getData()).find((s) => s.id === 'sup_1');
  assert.equal(after.dueBalance, 30000);
  assert.equal(after.postageEntries[0].paidAllocated, 30000);
  assert.equal(after.postageEntries[0].remainingAmount, 30000);
  assert.equal(after.postageEntries[0].settlementStatus, 'partial');

  // ردیف دارای پرداخت نباید بی‌صدا ویرایش یا حذف شود
  assert.throws(
    () =>
      repo.upsertSupplierPostagePayable({
        parcelId: 'p1',
        barcode: BC1,
        supplierId: 'sup_1',
        amount: 95000,
        date: '1405/03/08',
        postagePaidBySupplier: false,
      }),
    /پرداخت|تسویه/
  );
  assert.throws(
    () => repo.reverseSupplierPostagePayable({ parcelId: 'p1', barcode: BC1 }),
    /پرداخت|تسویه/
  );
});

test('رعایت دوره حسابداری بسته، سند متوازن دفتر کل و عدم دوباره‌شماری با shipCost سفارش', () => {
  const repo = createFreshRepo();
  const pp = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 65000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
  }).entry;

  const sampleOrders = [
    {
      id: 'ord_1',
      code: '1001',
      date: '1405/03/09',
      amount: 1000000,
      buy: 500000,
      shipCost: 50000,
      status: 'delivered',
      supplierId: 'sup_1',
      supplier: 'همراه چرم',
    },
  ];
  const summary = Calc.calculatePeriodSummary({
    orders: sampleOrders,
    accData: repo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/03/01', endDate: '1405/03/31' },
  });
  const journal = Ledger.buildAutoEntries(summary, repo.getData());
  const tb = Ledger.computeTrialBalance(journal);
  assert.equal(tb.balanced, true);
  const acc201 = tb.accounts.find((r) => r.code === '201' || r.key === 'payable_supplier');
  const supPostEntry = journal.find((e) => e.ref?.type === 'supplierPostagePayable' && e.ref?.id === pp.id);
  assert.ok(supPostEntry, 'سند دوطرفه برای هزینه ارسال پستی باید ثبت شود');
  assert.equal(acc201.credit - acc201.debit, 65000);

  // بستن دوره ۱۴۰۵/۰۳ -> ثبت/ویرایش/برگشت در این دوره باید خطای PeriodLockedError بدهد
  repo.closePeriod('1405/03', 'مدیر', { isAdmin: true, permissions: ['*'] });
  assert.throws(
    () =>
      repo.upsertSupplierPostagePayable({
        parcelId: 'p9',
        barcode: BC2,
        supplierId: 'sup_1',
        amount: 40000,
        date: '1405/03/20',
        postagePaidBySupplier: false,
      }),
    PeriodLockedError
  );
  assert.throws(
    () =>
      repo.upsertSupplierPostagePayable({
        parcelId: 'p1',
        barcode: BC1,
        supplierId: 'sup_1',
        amount: 65000,
        date: '1405/04/02',
        postagePaidBySupplier: false,
      }),
    PeriodLockedError
  );
  assert.throws(
    () => repo.reverseSupplierPostagePayable({ parcelId: 'p1', barcode: BC1 }),
    PeriodLockedError
  );
});

test('صورت‌حساب تأمین‌کننده، CSV، پشتیبان‌گیری/بازیابی v6 و جستجوی سراسری با مالک مرسوله', () => {
  const repo = createFreshRepo();
  repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 55000,
    date: '1405/03/15',
    postagePaidBySupplier: false,
  });

  // پشتیبان/مهاجرت v6
  const cloned = migrateAccData(JSON.parse(JSON.stringify(repo.getData())));
  assert.equal(cloned.supplierPostagePayables.length, 1);
  assert.equal(cloned.supplierPostagePayables[0].amount, 55000);

  const ledger = computeSupplierLedgersV6([], cloned).find((s) => s.id === 'sup_1');
  const stmt = buildSupplierStatementData(ledger, cloned);
  assert.equal(stmt.totalPostagePayable, 55000);
  assert.equal(stmt.postageParcelsCount, 1);
  assert.equal(stmt.postageEntries.length, 1);
  const csv = buildSupplierStatementCsv(stmt, { canSeePrices: true });
  assert.ok(csv.includes('هزینه ارسال پستی'));
  assert.ok(csv.includes(BC1));

  // جستجوی سراسری: بر اساس نام تأمین‌کننده و بارکد
  assert.ok(UNIFIED_SEARCH_FILTERS.some((f) => f.key === 'parcel'));
  const searchState = {
    parcels: [
      { id: 'p1', barcode: BC1, name: 'رضا نوری', city: 'تهران', date: '1405/03/15', supplierId: 'sup_1', postageCost: 55000 },
      { id: 'p2', barcode: BC2, name: 'سارا راد', city: 'مشهد', date: '1405/03/15', supplierId: PARCEL_SUPPLIER_SELF, postageCost: 40000 },
    ],
    suppliers: cloned.suppliers,
  };
  const bySup = runUnifiedSearch('همراه چرم', { state: searchState, role: { isAdmin: true, permissions: ['*'] } });
  assert.equal(bySup.length, 1);
  assert.equal(bySup[0].type, 'parcel');
  assert.ok(bySup[0].parentTitle.includes('همراه چرم'));

  const byBc = runUnifiedSearch(BC2, { state: searchState, role: { isAdmin: false, permissions: ['parcels.view'] } });
  assert.equal(byBc.length, 1);
  assert.ok(byBc[0].parentTitle.includes('ارسال خودمان'));

  const blocked = runUnifiedSearch('همراه چرم', { state: searchState, role: { isAdmin: false, permissions: ['orders.view'] } });
  assert.equal(blocked.length, 0);
});

test('ورود رسید پستی فقط یک فایل می‌پذیرد و انتخاب پیش‌فرض کل فایل با امکان تغییر اختیاری هر ردیف دارد', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync('web/src/modules/parcels.js', 'utf8');
  assert.match(src, /id="rcp-file"[^>]*>/);
  assert.equal(/id="rcp-file"[^>]*\bmultiple\b/.test(src), false, 'ورودی فایل رسید نباید multiple باشد');
  assert.equal(src.includes('id="rcp-supplier"'), true, 'یک انتخابگر تأمین‌کننده پیش‌فرض برای کل فایل باید وجود داشته باشد');
  assert.equal(src.includes('data-rcp-sup='), true, 'امکان تغییر اختیاری تأمین‌کننده هر ردیف باید وجود داشته باشد');
});

test('حریم خصوصی نقش بسته‌بند: ماسک‌کردن شماره/آدرس/کدپستی در سفارش، مرسوله، لینک‌سفارش و هشدار تصویر پیوست', async () => {
  const perm = await import('../server/permissions.mjs');
  const packerRules = perm.deriveCustomRules({
    keys: ['orders.view', 'orders.edit', 'accounting.view', 'packing.view', 'packing.update', 'w.pack', 'parcels.view'],
  });
  const packerUser = { role: 'staff', customRules: packerRules };
  const mask = perm.getMaskOptionsForRole(packerUser);
  assert.equal(mask.maskPhone, true);
  assert.equal(mask.maskAddress, true);

  const rawOrd = {
    id: 'o1',
    amount: 2500000,
    phone: '09121234567',
    address: 'تهران، ولیعصر',
    postal_code: '1234567890',
    parcel: { phone: '09121234567', address: 'تهران', barcode: BC1 },
    receiptUrl: 'https://example.com/r.png',
  };
  const safeOrd = perm.sanitizeOrderForRole(rawOrd, packerUser);
  assert.equal(safeOrd.amount, 2500000, 'بسته‌بند باید مبلغ را ببیند');
  assert.equal(safeOrd.phone, '***');
  assert.equal(safeOrd.address, '***');
  assert.equal(safeOrd.postal_code, '***');
  assert.equal(safeOrd.parcel.phone, '***');
  assert.equal(safeOrd.containsCustomerDetails, true);

  const safePub = perm.filterPublicSnapshotForRole(
    { orders: [rawOrd], ordersMeta: { edits: { o1: { phone: '09121234567', postalCode: '1234567890' } } } },
    packerUser
  );
  assert.equal(safePub.ordersMeta.edits.o1.phone, '***');
  assert.equal(safePub.ordersMeta.edits.o1.postalCode, '***');
});

test('پشتیبانی ویس/عکس چت، حفظ چت پشتیبانی در chatHub، باربری ورودی و قیمت پیش‌فرض سفارش', async () => {
  const fs = await import('node:fs');
  const serverSrc = fs.readFileSync('server/server.mjs', 'utf8');
  assert.ok(serverSrc.includes('microphone=(self)'), 'Permissions-Policy باید microphone=(self) داشته باشد');
  assert.equal(serverSrc.includes('microphone=()'), false);

  const manifestSrc = fs.readFileSync('app/src/main/AndroidManifest.xml', 'utf8');
  assert.ok(manifestSrc.includes('android.permission.RECORD_AUDIO'));
  assert.ok(manifestSrc.includes('android.permission.CAMERA'));

  const wvSrc = fs.readFileSync('app/src/main/java/com/example/ui/EmperorWebView.kt', 'utf8');
  assert.ok(wvSrc.includes('override fun onPermissionRequest'));
  assert.ok(wvSrc.includes('ACTION_IMAGE_CAPTURE'));

  const chatHub = await import('../web/src/modules/chatHub.js');
  assert.ok(chatHub.CHAT_HUB_TABS.some((t) => t.id === 'support'));
  assert.ok(chatHub.CHAT_HUB_TABS.some((t) => t.id === 'team'));

  const sd = await import('../web/src/core/supplierDispatch.js');
  assert.ok(sd.DISPATCH_TO_US_SUBMODES.includes('freight_to_us'));
  assert.equal(sd.isInboundSupplierFreight({ deliveryMode: 'to_us', toUsSubMode: 'freight_to_us' }), true);
  assert.equal(sd.isInboundSupplierFreight({ deliveryMode: 'supplier_ships' }), false);

  const ordersMod = await import('../web/src/modules/orders.js');
  const prices = ordersMod.resolveDefaultProductPrices('بوت چرم مردانه', {
    catalog: [{ name: 'بوت چرم مردانه', active: true, priceHistory: [{ from: '1405/01/01', price: 1200000 }] }],
    orders: [
      { id: 'o1', product: 'بوت چرم مردانه', date: '1405/02/01', amountToman: 2900000 },
      { id: 'o2', product: 'بوت چرم مردانه', date: '1405/03/01', amountToman: 3200000 },
    ],
    orderFinMap: {},
  });
  assert.equal(prices.buyPrice, null);
  assert.equal(prices.salePrice, 3200000);

  const ordersSrc = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  assert.match(ordersSrc, /<select[^>]*id="of-suppliers"/);
  assert.match(ordersSrc, /<select[^>]*id="of-color"/);
  assert.match(ordersSrc, /<select[^>]*id="of-size"/);
});

test('مرحله ۱۰: برابری حساب 201 با جمع بدهی تأمین‌کنندگان، بقای پست در مرجوعی، حذف دستی با دلیل اجباری و پیشنهاد غیرخودکار مبلغ پست', async () => {
  const repo = createFreshRepo();
  const pp1 = repo.upsertSupplierPostagePayable({
    parcelId: 'p1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 65000,
    date: '1405/03/10',
    postagePaidBySupplier: false,
    orderId: 'ord_r1',
  }).entry;
  repo.upsertSupplierPostagePayable({
    parcelId: 'p2',
    barcode: BC2,
    supplierId: 'sup_2',
    amount: 45000,
    date: '1405/03/12',
    postagePaidBySupplier: false,
  });

  // مرجوعی سفارش بعد از ثبت هزینه پست نباید بدهی پست را حذف کند
  const returnedOrders = [
    {
      id: 'ord_r1',
      code: '1009',
      date: '1405/03/10',
      amount: 900000,
      buy: 450000,
      status: 'returned',
      barcode: BC1,
      supplierId: 'sup_1',
      supplier: 'همراه چرم',
    },
  ];
  const ledgers = computeSupplierLedgersV6(returnedOrders, repo.getData());
  const totalSupplierPayable = ledgers.reduce((acc, s) => acc + Math.round(Number(s.dueBalance) || 0), 0);
  assert.equal(totalSupplierPayable, 110000);
  assert.equal(ledgers.find((s) => s.id === 'sup_1').totalPostagePayable, 65000);

  // تطابق دقیق دفتر کل حساب 201 با جمع بدهی همه تأمین‌کنندگان
  const summary = Calc.calculatePeriodSummary({
    orders: returnedOrders,
    accData: repo.getData(),
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/03/01', endDate: '1405/03/31' },
  });
  const journal = Ledger.buildAutoEntries(summary, repo.getData());
  const tb = Ledger.computeTrialBalance(journal);
  assert.equal(tb.balanced, true);
  const acc201 = tb.accounts.find((r) => r.code === '201' || r.key === 'payable_supplier');
  assert.equal(acc201.credit - acc201.debit, totalSupplierPayable);

  // حذف دستی بدون دلیل در حالت requireReason باید رد شود
  assert.throws(
    () => repo.reverseSupplierPostagePayable({ parcelId: 'p1', barcode: BC1, requireReason: true, reason: '   ' }),
    /دلیل/
  );

  // حذف دستی با دلیل معتبر ثبت و در audit log ذخیره می‌شود
  const rev = repo.reverseSupplierPostagePayable(
    { parcelId: 'p1', barcode: BC1, expectedVersion: pp1.version, reason: 'توافق با تأمین‌کننده بابت کسر پست', requireReason: true },
    { actor: 'مدیر تست' }
  );
  assert.equal(rev.reversed, true);
  const lastAudit = repo.getData().audit.find((a) => a.entity === 'supplierPostagePayable' && a.action === 'delete' && a.entityId === pp1.id);
  assert.ok(lastAudit);
  assert.equal(lastAudit.reason, 'توافق با تأمین‌کننده بابت کسر پست');

  // بررسی UI در parcels.js: عدم پیش‌پر خودکار هزینه پست و وجود کنترل حذف دستی با دلیل
  const fs = await import('node:fs');
  const parcelsSrc = fs.readFileSync('web/src/modules/parcels.js', 'utf8');
  assert.ok(parcelsSrc.includes('data-rcp-apply-sug'), 'مبلغ استخراج‌شده باید فقط به‌عنوان پیشنهاد قابل کلیک نمایش داده شود');
  assert.ok(parcelsSrc.includes('id="pe-rev-reason"'));
  assert.ok(parcelsSrc.includes('id="pe-rev-btn"'));
  assert.ok(parcelsSrc.includes('requireReason: true'));
});

test('R3 Step B: صورت‌حساب و آمار تأمین‌کننده (buildSupplierStatementData) بارکدها و مبلغ پست را شامل می‌شود', () => {
  const repo = createFreshRepo();
  repo.upsertSupplierPostagePayable({
    parcelId: 'p_stat_1',
    barcode: BC1,
    supplierId: 'sup_1',
    amount: 72000,
    date: '1405/04/05',
    postagePaidBySupplier: false,
    orderId: 'ord_stat_1',
  });
  repo.upsertSupplierPostagePayable({
    parcelId: 'p_stat_2',
    barcode: BC2,
    supplierId: 'sup_1',
    amount: 58000,
    date: '1405/04/06',
    postagePaidBySupplier: false,
  });
  const orders = [
    {
      id: 'ord_stat_1',
      code: '1050',
      date: '1405/04/05',
      amount: 1200000,
      buy: 600000,
      status: 'shipped',
      barcode: BC1,
      supplierId: 'sup_1',
      supplier: 'همراه چرم',
    },
  ];
  const ledgers = computeSupplierLedgersV6(orders, repo.getData());
  const sup1 = ledgers.find((s) => s.id === 'sup_1');
  assert.ok(sup1, 'sup_1 ledger must exist');
  const stmt = buildSupplierStatementData(sup1, repo.getData());
  assert.equal(stmt.postageParcelsCount, 2);
  assert.equal(stmt.totalPostagePayable, 130000);
  assert.ok(stmt.postageEntries.some((e) => e.barcode === BC1 && e.amount === 72000));
  assert.ok(stmt.postageEntries.some((e) => e.barcode === BC2 && e.amount === 58000));
});

test('R2 Step B: راهنمای ساده فارسی تفاوت priv.view و orders.contact و قفل سخت بسته‌بند در تنظیمات نقش‌ها نمایش داده می‌شود', async () => {
  const fs = await import('node:fs');
  const toolsSrc = fs.readFileSync('web/src/modules/tools.js', 'utf8');
  assert.match(toolsSrc, /priv\.view/);
  assert.match(toolsSrc, /orders\.contact/);
  assert.match(toolsSrc, /قفل سخت/);
  assert.match(toolsSrc, /بسته‌بند/);
});

