/**
 * تست‌های کامل انتقال اطلاعات از نسخه قدیمی (full-transfer.json)
 * بدون هیچ داده واقعی مشتری (فقط داده‌های ساختگی استاندارد)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

// شبیه‌سازی localStorage برای محیط Node
function installMockLocalStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem(k) {
      return map.has(String(k)) ? map.get(String(k)) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    get length() {
      return map.size;
    },
  };
  return map;
}

installMockLocalStorage();

const { store } = await import('../web/src/core/store.js');
const { crmRepo, toCanonicalPhone } = await import('../web/src/core/crmEngine.js');
const {
  ordersMetaRepo,
  previewLegacyBackupMigration,
  previewLegacyBackupMigrationAsync,
  commitLegacyBackupMigration,
  rollbackLegacyBackupMigration,
  countLegacyArchiveItems,
} = await import('../web/src/core/ordersEngine.js');

function resetEnvironment() {
  globalThis.localStorage.clear();
  crmRepo.importSnapshot(
    { crm: {}, rem: [], cx: {}, om: {}, cd: {}, codes: { customers: {}, orders: {} }, pbxCalls: [] },
    { merge: false }
  );
  ordersMetaRepo.importSnapshot(
    { om: {}, notes: {}, flags: {}, pk: {}, codes: { customers: {}, orders: {}, nextCustomer: 1001, nextOrder: 1001 } },
    { merge: false }
  );
  // خالی کردن داده‌های نمونه برای شمارش دقیق در تست
  store.update((s) => {
    s.orders = [];
    s.customers = [];
    s.parcels = [];
    s.calls = [];
    s.templates = [];
    s.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
    s.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
  }, 'reset-test');
  return { store };
}

function buildSyntheticFullTransfer() {
  return {
    amountsInRial: true,
    orders: [
      {
        id: 'leg_ord_1',
        oc: 2045,
        cc: 3010,
        date: '1404/11/10',
        name: 'سارا محمدی',
        phone: '989123456789',
        city: 'تهران',
        product: 'کفش چرم کلاسیک',
        color: 'مشکی',
        size: '39',
        amount: 45000000, // ۴۵٬۰۰۰٬۰۰۰ ریال = ۴٬۵۰۰٬۰۰۰ تومان
        dep: 15000000, // ۱۵٬۰۰۰٬۰۰۰ ریال = ۱٬۵۰۰٬۰۰۰ تومان
        paymentMethod: 'card',
        seller: 'مریم',
        supplier: 'کارگاه الف',
        status: 'delivered',
      },
      {
        // همان روز، همان مشتری (با فرمت 09... و ارقام فارسی)، همان محصول و مبلغ ولی id متفاوت:
        // قانون جدید ۳: نباید حذف شود! باید وارد شود و برچسب «احتمال تکراری» بخورد.
        id: 'leg_ord_1_diff_id',
        date: '۱۴۰۴/۱۱/۱۰',
        name: 'سارا محمدی',
        phone: '۰۹۱۲۳۴۵۶۷۸۹',
        city: 'تهران',
        product: 'کفش چرم کلاسیک',
        amount: 45000000,
      },
      {
        // تکراری واقعی: id دقیقاً یکسان با سفارش اول -> باید رد شود و در notImported با نام، تاریخ، مبلغ و دلیل بیاید
        id: 'leg_ord_1',
        date: '1404/11/10',
        name: 'سارا محمدی',
        phone: '09123456789',
        city: 'تهران',
        product: 'کفش چرم کلاسیک',
        amount: 45000000,
      },
      {
        id: 'leg_ord_2',
        oc: 2046,
        cc: 3011,
        date: '1404/11/12',
        customerName: 'امیر رضایی',
        phone: '+989351112233',
        city: 'اصفهان',
        product: 'کیف اداری چرم',
        amount: 62000000,
        deposit: 20000000,
        status: 'pending',
      },
      {
        // سفارش نامعتبر (مبلغ منفی) -> باید در گزارش ردشده‌ها بیاید
        id: 'leg_ord_bad_neg',
        date: '1404/11/13',
        name: 'مورد خطادار',
        phone: '09120000000',
        product: 'کمربند چرم',
        amount: -50000,
      },
      {
        // سفارش نامعتبر (خالی) -> باید در گزارش ردشده‌ها بیاید
        id: 'leg_ord_empty',
        date: '1404/11/14',
      },
    ],
    ships: [
      {
        id: 'sh_1',
        date: '1404/11/11',
        receiver: 'سارا محمدی',
        city: 'تهران',
        barcode: '123456789012345678901234',
        orderId: 'leg_ord_1',
      },
      {
        // بارکد تکراری با ارقام فارسی
        date: '1404/11/11',
        receiver: 'سارا محمدی',
        barcode: '۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲۳۴',
      },
      {
        // مرسوله بدون بارکد -> باید رد شود و دلیل داشته باشد
        date: '1404/11/12',
        receiver: 'بدون بارکد',
        barcode: '',
      },
    ],
    om: {
      leg_ord_1: {
        dep: 15000000, // ریال -> باید ۱٬۵۰۰٬۰۰۰ تومان شود
        orderCost: 22000000, // ریال -> باید ۲٬۲۰۰٬۰۰۰ تومان شود
        ws: 'تکمیل',
      },
    },
    notes: {
      leg_ord_1: [{ text: 'بسته‌بندی هدیه انجام شود', at: '1404/11/10' }],
    },
    flags: {
      leg_ord_2: { urgent: true },
    },
    pk: {
      leg_ord_1: { packed: true },
    },
    codes: {
      o: { leg_ord_1: 2045, leg_ord_2: 2046 },
      no: 2047,
    },
    calls: [
      {
        id: 'call_leg_1',
        date: '1404/11/10',
        time: '14:30',
        operator: 'مریم',
        customerName: 'سارا محمدی',
        phone: '989123456789',
        topic: 'پیگیری سایز',
        result: 'تایید سایز ۳۹',
        direction: 'outbound',
        missed: false,
        summary: 'مشتری سایز ۳۹ را تایید کرد',
        product: 'کفش چرم کلاسیک',
        followUpDone: true,
        legacy: { rawId: 77, ext: '101' },
      },
      {
        // تماس تکراری با شماره 09...
        date: '1404/11/10',
        time: '14:30',
        operator: 'مریم',
        customerName: 'سارا محمدی',
        phone: '09123456789',
        topic: 'پیگیری سایز',
        direction: 'outbound',
        summary: 'مشتری سایز ۳۹ را تایید کرد',
      },
      {
        id: 'call_leg_2',
        date: '1404/11/12',
        time: '11:05',
        operator: 'نگار',
        customerName: 'امیر رضایی',
        phone: '00989351112233',
        topic: 'تماس ورودی بی‌پاسخ',
        result: '',
        direction: 'inbound',
        missed: true,
        summary: 'نیاز به تماس مجدد',
        product: 'کیف اداری چرم',
        followUpDone: false,
        legacy: { src: 'pbx-old' },
      },
      {
        // تماس نامعتبر (بدون شماره و نام و خلاصه) -> باید رد شود
        date: '1404/11/12',
      },
    ],
    crmData: {
      crm: {
        '09123456789': { bday: '06-15', birthYear: '1371', n: 'سارا محمدی' },
        invalid_phone: { bday: '01-01' }, // شماره نامعتبر -> باید رد شود
      },
      cx: {
        '989351112233': { name: 'امیر رضایی', city: 'اصفهان', tags: ['VIP'] },
      },
      cd: {
        '9809123456789': { col: 'مشکی', sz: '39', sty: 'کلاسیک', notes: 'علاقه‌مند به چرم طبیعی' },
      },
      rem: [
        {
          id: 'rem_leg_1',
          ph: '09123456789',
          nm: 'سارا محمدی',
          tp: 'پیگیری رضایت',
          dt: '1404/11/20',
          done: false,
        },
        {
          // یادآوری نامعتبر (خالی)
          id: '',
        },
      ],
      om: {
        leg_ord_2: { dep: 20000000, newPrice: 60000000, ws: 'در انتظار دوخت' },
      },
      codes: {
        customers: {
          '09123456789': 3010,
          '989351112233': 3011,
        },
        orders: {
          leg_ord_1: 2045,
        },
      },
      pbxCalls: [
        {
          id: 'pbx_1',
          phone: '09123456789',
          extPhone: 'داخلی ۱۰۱ (مریم)',
          direction: 'in',
          date: '1404/11/10',
          time: '10:15',
          durationSec: 185,
          missed: false,
          legacy: { callUid: 'ast-991' },
        },
        {
          // تکراری نسبت به pbx_1 با شماره 989...
          phone: '989123456789',
          extPhone: 'داخلی ۱۰۱ (مریم)',
          direction: 'in',
          date: '1404/11/10',
          time: '10:15',
          durationSec: 185,
          missed: false,
        },
        {
          // رکورد خالی -> باید رد شود
          durationSec: 0,
        },
      ],
    },
    unmapped: {
      sv: [{ id: 'sv_1', name: 'تأمین‌کننده قدیم' }],
      rf: { refA: 'اینستاگرام' },
      groups: [{ id: 'g1', title: 'مشتریان تهران' }],
      tpl: [
        { id: 'tpl_old_1', title: 'ارسال کد رهگیری', body: 'سلام {name}، کد رهگیری شما: {barcode}' },
      ],
      acc: { note: 'دفتر قدیم' },
      settings: { legacyTheme: 'gold' },
      log: [{ at: '1404/11/01', msg: 'شروع ثبت' }],
    },
  };
}

test('toCanonicalPhone normalizes 09, 989, +989, 00989, 9809, and Persian digits identically', () => {
  const variants = [
    '09123456789',
    '989123456789',
    '+989123456789',
    '00989123456789',
    '9809123456789',
    '۰۹۱۲-۳۴۵-۶۷۸۹',
  ];
  for (const v of variants) {
    assert.equal(toCanonicalPhone(v), '989123456789', `failed for ${v}`);
  }
});

test('previewLegacyBackupMigration is read-only, converts Rial->Toman, counts all categories, and reports rejected items with Persian reasons', () => {
  const ctx = resetEnvironment();
  const payload = buildSyntheticFullTransfer();
  const beforeJson = JSON.stringify(ctx.store.getState());
  const beforeCrmJson = JSON.stringify(crmRepo.getData());

  const preview = previewLegacyBackupMigration(payload, ctx.store.getState());

  // پیش‌نمایش نباید هیچ تغییری روی state یا crmRepo بدهد
  assert.equal(JSON.stringify(ctx.store.getState()), beforeJson);
  assert.equal(JSON.stringify(crmRepo.getData()), beforeCrmJson);

  assert.equal(preview.amountsInRial, true);
  assert.equal(preview.categories.orders.inFile, 6);
  // سه سفارش جدید وارد می‌شوند: leg_ord_1، leg_ord_1_diff_id (با برچسب احتمال تکراری)، و leg_ord_2
  assert.equal(preview.categories.orders.newCount, 3);
  assert.equal(preview.categories.orders.duplicateCount, 1); // فقط leg_ord_1 با id تکراری
  assert.equal(preview.categories.orders.rejectedCount, 2);
  assert.equal(preview.categories.orders.suspectDuplicateCount, 1);
  assert.equal(preview.suspectDuplicateOrdersCount, 1);

  // سفارش با id متفاوت ولی محتوای یکسان حذف نشده و برچسب «احتمال تکراری» خورده است
  const o1Diff = preview.normalizedOrders.find((o) => o.id === 'leg_ord_1_diff_id');
  assert.ok(o1Diff, 'سفارش با id متفاوت و محتوای مشابه نباید حذف شود');
  assert.ok(o1Diff.tags.includes('احتمال تکراری'), 'سفارش مشابه با id متفاوت باید برچسب احتمال تکراری داشته باشد');

  // فهرست کامل موارد واردنشده (notImported) شامل نام مشتری، تاریخ، مبلغ و دلیل است
  const dupOrderEntry = preview.notImported.find((x) => x.category === 'orders' && x.kind === 'duplicate');
  assert.ok(dupOrderEntry);
  assert.equal(dupOrderEntry.id, 'leg_ord_1');
  assert.equal(dupOrderEntry.customerName, 'سارا محمدی');
  assert.equal(dupOrderEntry.date, '1404/11/10');
  assert.equal(dupOrderEntry.amount, 4500000);
  assert.ok(dupOrderEntry.reason.includes('شناسه'));

  // تبدیل ریال به تومان (تقسیم بر ۱۰) برای amount و dep/deposit
  const o1 = preview.normalizedOrders.find((o) => o.id === 'leg_ord_1');
  const o2 = preview.normalizedOrders.find((o) => o.id === 'leg_ord_2');
  assert.equal(o1.amount, 4500000);
  assert.equal(o1.amountRial, 45000000);
  assert.equal(o1.deposit, 1500000);
  assert.equal(o2.amount, 6200000);
  assert.equal(o2.deposit, 2000000);

  // تبدیل ریال به تومان در om سطح بالا و crmData.om
  assert.equal(preview.rawOm.leg_ord_1.dep, 1500000);
  assert.equal(preview.rawOm.leg_ord_1.orderCost, 2200000);
  assert.equal(preview.normalizedCrmData.om.leg_ord_2.dep, 2000000);
  assert.equal(preview.normalizedCrmData.om.leg_ord_2.newPrice, 6000000);

  // شمارش مرسوله‌ها و تماس‌ها
  assert.equal(preview.categories.ships.newCount, 1);
  assert.equal(preview.categories.ships.duplicateCount, 1);
  assert.equal(preview.categories.ships.rejectedCount, 1);

  assert.equal(preview.categories.calls.inFile, 4);
  assert.equal(preview.categories.calls.newCount, 2);
  assert.equal(preview.categories.calls.duplicateCount, 1);
  assert.equal(preview.categories.calls.rejectedCount, 1);

  // تماس‌های خط (pbxCalls) و نگاشت extPhone -> extName + حفظ legacy
  assert.equal(preview.categories.crmData.parts.pbxCalls.newCount, 1);
  assert.equal(preview.categories.crmData.parts.pbxCalls.duplicateCount, 1);
  assert.equal(preview.categories.crmData.parts.pbxCalls.rejectedCount, 1);
  const pbx0 = preview.normalizedCrmData.pbxCalls[0];
  assert.equal(pbx0.phone, '989123456789');
  assert.equal(pbx0.extName, 'داخلی ۱۰۱ (مریم)');
  assert.equal(pbx0.extPhone, 'داخلی ۱۰۱ (مریم)');
  assert.deepEqual(pbx0.legacy, { callUid: 'ast-991' });

  // داده‌های unmapped و قالب‌های استخراج‌شده
  assert.equal(preview.categories.unmapped.buckets.length, 7);
  assert.equal(preview.categories.templates.newCount, 1);

  // هیچ مورد ردشده‌ای بی‌دلیل نیست
  assert.ok(preview.rejected.length >= 6);
  for (const r of preview.rejected) {
    assert.ok(r.category && r.reason && r.reason.length > 4, `missing reason: ${JSON.stringify(r)}`);
  }
});

test('async chunked preview + commit imports everything, produces accurate Before/After report, is strictly idempotent, and supports 100% rollback', async () => {
  const ctx = resetEnvironment();
  const payload = buildSyntheticFullTransfer();

  const previewProgressEvents = [];
  const preview1 = await previewLegacyBackupMigrationAsync(payload, ctx.store.getState(), {
    chunkSize: 1,
    onProgress: (p) => previewProgressEvents.push(p),
  });
  assert.ok(previewProgressEvents.length >= 3);
  assert.equal(previewProgressEvents[previewProgressEvents.length - 1].pct, 100);
  assert.equal(preview1.hasAnyImportable, true);

  const commitProgressEvents = [];
  let pushCalled = false;
  const report1 = await commitLegacyBackupMigration(preview1, ctx, {
    chunkSize: 1,
    fileName: 'full-transfer.json',
    onProgress: (p) => commitProgressEvents.push(p),
    autoPush: true,
    pushFn: async () => {
      pushCalled = true;
      return { ok: true, message: 'همگام‌سازی فشرده انجام شد.' };
    },
  });

  assert.equal(pushCalled, true);
  assert.equal(report1.pushStatus.ok, true);
  assert.equal(report1.suspectDuplicateOrdersCount, 1);
  assert.ok(commitProgressEvents.some((e) => e.stage === 'snapshot'));
  assert.equal(commitProgressEvents[commitProgressEvents.length - 1].pct, 100);

  // بررسی ذخیره در store (هر ۳ سفارش با id متفاوت وارد شده‌اند، حتی ۲ سفارش مشابه)
  const stAfter = ctx.store.getState();
  assert.equal(stAfter.orders.length, 3);
  assert.equal(stAfter.customers.length, 2);
  assert.equal(stAfter.parcels.length, 1);
  assert.equal(stAfter.calls.length, 2);
  assert.equal(stAfter.templates.length, 1);
  assert.equal(countLegacyArchiveItems(stAfter.legacyArchive), 7);
  assert.deepEqual(stAfter.legacyArchive.buckets.sv, [{ id: 'sv_1', name: 'تأمین‌کننده قدیم' }]);
  assert.deepEqual(stAfter.legacyArchive.buckets.settings, { legacyTheme: 'gold' });
  assert.ok(stAfter.orders.find((o) => o.id === 'leg_ord_1_diff_id')?.tags?.includes('احتمال تکراری'));

  // بررسی فیلدهای calls (حفظ product و legacy و followUpDone)
  const importedCall1 = stAfter.calls.find((c) => c.id === 'call_leg_1');
  assert.ok(importedCall1);
  assert.equal(importedCall1.product, 'کفش چرم کلاسیک');
  assert.equal(importedCall1.followUpDone, true);
  assert.deepEqual(importedCall1.legacy, { rawId: 77, ext: '101' });

  // بررسی داده‌های CRM
  const crmAfter = crmRepo.getData();
  assert.equal(crmAfter.crm['989123456789']?.bday, '06-15');
  assert.equal(crmAfter.cx['989351112233']?.city, 'اصفهان');
  assert.equal(crmAfter.cd['989123456789']?.col, 'مشکی');
  assert.equal(crmAfter.rem.length, 1);
  assert.equal(crmAfter.om.leg_ord_2?.dep, 2000000);
  assert.equal(crmAfter.codes.customers['989123456789'], 3010);
  assert.equal(crmAfter.pbxCalls.length, 1);
  assert.equal(crmAfter.pbxCalls[0].extName, 'داخلی ۱۰۱ (مریم)');

  // بررسی گزارش قبل و بعد و «در فایل / وارد شد / رد شد / کل در برنامه»
  const ordRow = report1.rows.find((r) => r.key === 'orders');
  assert.equal(ordRow.inFile, 6);
  assert.equal(ordRow.before, 0);
  assert.equal(ordRow.after, 3);
  assert.equal(ordRow.added, 3);
  assert.equal(ordRow.skippedTotal, 3); // 1 duplicate id + 2 rejected
  const callsRow = report1.rows.find((r) => r.key === 'calls');
  assert.equal(callsRow.before, 0);
  assert.equal(callsRow.after, 2);
  const pbxRow = report1.rows.find((r) => r.key === 'crm.pbxCalls');
  assert.equal(pbxRow.before, 0);
  assert.equal(pbxRow.after, 1);
  const archRow = report1.rows.find((r) => r.key === 'legacyArchive');
  assert.equal(archRow.before, 0);
  assert.equal(archRow.after, 7);

  // اجرای مجدد (Idempotency): نباید هیچ رکورد جدیدی بسازد (با id)
  const preview2 = await previewLegacyBackupMigrationAsync(payload, ctx.store.getState(), { chunkSize: 1 });
  assert.equal(preview2.hasAnyImportable, false);
  assert.equal(preview2.totals.newCount, 0);
  assert.equal(preview2.categories.orders.newCount, 0);
  assert.equal(preview2.categories.ships.newCount, 0);
  assert.equal(preview2.categories.calls.newCount, 0);
  assert.equal(preview2.categories.crmData.newCount, 0);
  assert.equal(preview2.categories.unmapped.newCount, 0);
  assert.equal(preview2.categories.templates.newCount, 0);

  const report2 = await commitLegacyBackupMigration(preview2, ctx, { chunkSize: 1 });
  assert.equal(report2.importedOrders, 0);
  assert.equal(report2.importedShips, 0);
  assert.equal(report2.importedCalls, 0);
  assert.equal(report2.importedArchive, 0);
  assert.equal(ctx.store.getState().orders.length, 3);
  assert.equal(ctx.store.getState().calls.length, 2);
  assert.equal(crmRepo.getData().pbxCalls.length, 1);

  // بررسی بازگردانی کامل (Rollback) به وضعیت دقیق پیش از انتقال
  const ctxClean = resetEnvironment();
  const prevClean = await previewLegacyBackupMigrationAsync(payload, ctxClean.store.getState());
  await commitLegacyBackupMigration(prevClean, ctxClean);
  assert.equal(ctxClean.store.getState().orders.length, 3);
  assert.equal(crmRepo.getData().pbxCalls.length, 1);

  const rolledBack = await rollbackLegacyBackupMigration(ctxClean);
  assert.equal(rolledBack, true);
  assert.equal(ctxClean.store.getState().orders.length, 0);
  assert.equal(ctxClean.store.getState().customers.length, 0);
  assert.equal(ctxClean.store.getState().parcels.length, 0);
  assert.equal(ctxClean.store.getState().calls.length, 0);
  assert.equal(ctxClean.store.getState().templates.length, 0);
  assert.equal(countLegacyArchiveItems(ctxClean.store.getState().legacyArchive), 0);
  assert.equal(Object.keys(crmRepo.getData().crm).length, 0);
  assert.equal(crmRepo.getData().pbxCalls.length, 0);
  assert.equal(Object.keys(ordersMetaRepo.exportSnapshot().om || {}).length, 0);
});
