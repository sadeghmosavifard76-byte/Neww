/**
 * آزمون‌های جامع یکپارچه‌سازی تأمین‌کنندگان (۱۱ تست اجباری)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
  SUPPLIER_SELF_ID,
  normalizeSupplierKey,
  makeDeterministicSupplierId,
  seedSupplierDirectory,
  upsertDirectorySupplier,
  syncLegacySuppliersList,
  mergeSupplierDirectories,
  resolveSupplier,
  lookupCatalogSupplier,
  findLegacyIncludesMerges,
  findDuplicateAccountingSuppliers,
  buildLegacyOrderSupplierPlan,
  applyLegacyOrderSupplierPlan,
  rollbackLegacyOrderSupplierFix,
} from '../web/src/core/supplierDirectory.js';
import { normalizeSupplierName } from '../web/src/core/crmEngine.js';
import {
  AccountingRepository,
  createDefaultSettings,
  migrateAccData,
} from '../web/src/core/accountingEngine.js';
import { computeSupplierLedgersV6 } from '../web/src/core/supplierDelivery.js';
import { ordersMetaRepo } from '../web/src/core/ordersEngine.js';
import { doesSupplierMatchOrder, resolveParcelSupplierLabel } from '../web/src/modules/parcels.js';
import {
  buildAccountingPdfReportData,
  renderAccountingReportInnerHtml,
} from '../web/src/modules/accountingPdfReport.js';

function createFreshAccRepo() {
  globalThis.localStorage.clear();
  const repo = new AccountingRepository({ fresh: true });
  const d = repo.getData();
  d.settings = createDefaultSettings();
  d.suppliers = [];
  d.supplierDeliveries = [];
  d.supplierCharges = [];
  d.supplierPostagePayables = [];
  d.payments = [];
  d.cashTxns = [];
  d.expenses = [];
  d.accounts = [{ id: 'acc_bank', name: 'بانک تست', type: 'bank', openingBalance: 5_000_000, active: true }];
  d.closedPeriods = [];
  d.audit = [];
  return repo;
}

const BC_A = '111122223333444455556666';
const BC_B = '777788889999000011112222';
const BC_C = '333344445555666677778888';

test('۱) تأمین‌کننده جدید از سفارش، حسابداری و تنظیمات در همه‌جا دیده می‌شود', () => {
  const repo = createFreshAccRepo();
  let dir = [];

  // از سفارش
  const rOrd = upsertDirectorySupplier(dir, { name: 'چرم پارس', now: 100 });
  assert.equal(rOrd.ok, true);
  dir = rOrd.directory;

  // از حسابداری (با همان شناسه مشترک)
  const rAccDir = upsertDirectorySupplier(dir, { name: 'کفش تبریز نوین', now: 200 });
  assert.equal(rAccDir.ok, true);
  dir = rAccDir.directory;
  const savedAcc = repo.saveSupplier({ id: rAccDir.entry.id, name: rAccDir.entry.name, openingBalance: 0 }, 'admin');
  assert.equal(savedAcc.id, rAccDir.entry.id);

  // از تنظیمات
  const rSet = upsertDirectorySupplier(dir, { name: 'تولیدی آریا', now: 300 });
  assert.equal(rSet.ok, true);
  dir = rSet.directory;

  const seeded = seedSupplierDirectory({
    currentDirectory: dir,
    accSuppliers: repo.getData().suppliers,
    listsSuppliers: syncLegacySuppliersList(dir),
  });
  const names = seeded.directory.filter((e) => e.active).map((e) => e.name);
  assert.ok(names.includes('چرم پارس'));
  assert.ok(names.includes('کفش تبریز نوین'));
  assert.ok(names.includes('تولیدی آریا'));
  assert.deepEqual(syncLegacySuppliersList(seeded.directory), names);
});

test('۲) «تأمین تهران» بدون حساب حسابداری در گزارش تأمین‌کنندگان و PDF دیده می‌شود', () => {
  const repo = createFreshAccRepo();
  const orders = [
    {
      id: 'ord_th_1',
      oc: 901,
      date: '1405/10/05',
      customerName: 'مشتری تهران',
      product: 'کیف چرمی',
      amount: 1_200_000,
      supplier: 'تأمین تهران',
      lines: [{ lineId: 'ln1', name: 'کیف چرمی', qty: 1, unitPrice: 1_200_000, buyPrice: 700_000, supplier: 'تأمین تهران' }],
    },
  ];
  const accData = migrateAccData({
    ...repo.getData(),
    suppliers: [], // بدون حساب حسابداری
    supplierDirectory: [
      { id: makeDeterministicSupplierId('تأمین تهران'), name: 'تأمین تهران', aliases: [], active: true, createdAt: 100, updatedAt: 100 },
    ],
  });

  const ledgers = computeSupplierLedgersV6(orders, accData);
  const hit = ledgers.find((s) => s.name === 'تأمین تهران');
  assert.ok(hit, 'تأمین تهران باید در گزارش تأمین‌کنندگان حضور داشته باشد');
  assert.equal(hit.ordersCount, 1);

  const report = buildAccountingPdfReportData({
    accData,
    orders,
    role: { isAdmin: true, role: 'admin' },
    range: { startIso: '1405/10/01', endIso: '1405/10/30', label: 'دی ۱۴۰۵' },
  });
  const html = renderAccountingReportInnerHtml(report);
  assert.ok(html.includes('تأمین تهران'), 'نام «تأمین تهران» باید در خروجی HTML/PDF باشد');
});

test('۳) «چرم تهرانی» در «تأمین تهران» ادغام نمی‌شود و املای فارسی/عربی تکراری می‌سازد نه دو رکورد', () => {
  assert.equal(normalizeSupplierName('چرم تهرانی'), 'چرم تهرانی');
  assert.equal(normalizeSupplierName('تأمین تهران'), 'تأمین تهران');
  assert.notEqual(normalizeSupplierKey('چرم تهرانی'), normalizeSupplierKey('تأمین تهران'));

  let dir = [];
  const a1 = upsertDirectorySupplier(dir, { name: 'تأمین تهران', now: 100 });
  assert.equal(a1.ok, true);
  dir = a1.directory;

  const a2 = upsertDirectorySupplier(dir, { name: 'چرم تهرانی', now: 101 });
  assert.equal(a2.ok, true);
  assert.notEqual(a2.entry.id, a1.entry.id);
  dir = a2.directory;

  // املای عربی/نیم‌فاصله همان نام باید تکراری رد شود
  const dup = upsertDirectorySupplier(dir, { name: 'تأمين\u200cتهران', now: 102 });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'duplicate');

  // در حسابداری نیز املای عربی/فارسی نباید رکورد تکراری بسازد
  const repo = createFreshAccRepo();
  repo.saveSupplier({ name: 'چرم کاسپین', openingBalance: 0 }, 'admin');
  assert.throws(() => {
    repo.saveSupplier({ name: 'چرم كاسپین', openingBalance: 0 }, 'admin');
  }, /قبلاً/);
});

test('۴) تغییر نام (نام قبلی در aliases) و غیرفعال‌سازی، سوابق قدیمی را حفظ و قابل حل می‌کند', () => {
  const repo = createFreshAccRepo();
  const s1 = repo.saveSupplier({ name: 'کارگاه قدیمی البرز', openingBalance: 250_000 }, 'admin');
  let dir = [{ id: s1.id, name: s1.name, aliases: [], active: true, createdAt: 10, updatedAt: 10 }];

  const renamedAcc = repo.renameSupplier(s1.id, 'برند جدید البرز', 'admin');
  assert.equal(renamedAcc.name, 'برند جدید البرز');
  assert.ok(renamedAcc.aliases.includes('کارگاه قدیمی البرز'));

  const rDir = upsertDirectorySupplier(dir, { id: s1.id, name: 'برند جدید البرز', now: 50 });
  assert.equal(rDir.ok, true);
  dir = rDir.directory;
  assert.ok(dir[0].aliases.includes('کارگاه قدیمی البرز'));

  // سفارش و مرسوله قدیمی با نام قدیم همچنان به همین تأمین‌کننده می‌رسند
  const resolvedOld = resolveSupplier('کارگاه قدیمی البرز', dir, repo.getData().suppliers);
  assert.equal(resolvedOld?.id, s1.id);
  assert.equal(resolvedOld?.name, 'برند جدید البرز');

  // غیرفعال‌سازی نباید حذف کند و نباید با seed دوباره فعال شود
  repo.setSupplierActive(s1.id, false, 'admin');
  const deactDir = upsertDirectorySupplier(dir, { id: s1.id, active: false, now: 100 }).directory;
  const seeded = seedSupplierDirectory({
    currentDirectory: deactDir,
    accSuppliers: repo.getData().suppliers,
    listsSuppliers: ['برند جدید البرز'],
    orders: [{ id: 'o1', supplier: 'کارگاه قدیمی البرز' }],
  });
  const entry = seeded.directory.find((e) => e.id === s1.id);
  assert.equal(entry.active, false);
  assert.equal(resolveParcelSupplierLabel({ supplierId: s1.id }, seeded.directory), 'برند جدید البرز (غیرفعال)');
});

test('۵) بدهی پست معلق (postagePending) فقط یک سند قطعی می‌سازد، روی دو دستگاه حسابدار تکرار نمی‌شود، ابطال‌شده دوباره ساخته نمی‌شود و دوره بسته معلق می‌ماند', () => {
  const repoA = createFreshAccRepo();
  const s1 = repoA.saveSupplier({ id: 'sup_p1', name: 'همراه چرم', openingBalance: 0 }, 'admin');
  const parcels = [
    {
      id: 'prc_1',
      barcode: BC_A,
      supplierId: s1.id,
      postageCost: 65_000,
      date: '1405/10/10',
      postagePending: true,
    },
  ];
  const detId = repoA.makeDeterministicPostagePayableId(BC_A);

  // دستگاه حسابدار ۱
  const res1 = repoA.reconcilePendingPostageParcels(parcels, { actor: 'حسابدار ۱', directory: [{ id: s1.id, name: s1.name, active: true }] });
  assert.equal(res1.created.length, 1);
  assert.equal(res1.created[0].id, detId);
  assert.ok(res1.convertedParcelIds.includes('prc_1'));

  // دستگاه حسابدار ۲ روی همان لیست مرسوله (شبیه‌سازی همگام‌سازی همزمان)
  const res2 = repoA.reconcilePendingPostageParcels(parcels, { actor: 'حسابدار ۲', directory: [{ id: s1.id, name: s1.name, active: true }] });
  assert.equal(res2.created.length, 0);
  assert.equal(repoA.getData().supplierPostagePayables.length, 1);
  assert.equal(repoA.getData().supplierPostagePayables[0].id, detId);

  // اگر سند قبلاً ابطال/حذف شده باشد، دوباره ساخته نمی‌شود
  const pRow = repoA.getData().supplierPostagePayables[0];
  pRow.deletedAt = '1405/10/12';
  pRow.postageReversalReason = 'ابطال دستی تست';
  const res3 = repoA.reconcilePendingPostageParcels(parcels, { actor: 'حسابدار ۱' });
  assert.equal(res3.created.length, 0);
  assert.equal(repoA.getData().supplierPostagePayables.length, 1);
  assert.ok(res3.skippedExisting.includes('prc_1'));

  // دوره بسته: همچنان postagePending می‌ماند و هشدار می‌دهد
  repoA.getData().periods = { '1405/09': { key: '1405/09', closedAt: Date.now(), closedBy: 'admin', reopenReason: '' } };
  const closedParcels = [
    { id: 'prc_closed', barcode: BC_B, supplierId: s1.id, postageCost: 40_000, date: '1405/09/15', postagePending: true },
  ];
  const resClosed = repoA.reconcilePendingPostageParcels(closedParcels, { actor: 'حسابدار ۱' });
  assert.equal(resClosed.created.length, 0);
  assert.equal(resClosed.convertedParcelIds.length, 0);
  assert.equal(resClosed.skippedClosedPeriod.length, 1);
  assert.equal(resClosed.warnings.length, 1);
  assert.match(resClosed.warnings[0], /دوره/);

  // بررسی محافظت از فیلدهای مرسوله هنگام همگام‌سازی بسته‌بند در سرور
  const serverSrc = fs.readFileSync(path.resolve('server/server.mjs'), 'utf8');
  assert.ok(serverSrc.includes('preserveProtectedParcelFieldsForPacker'));
  assert.ok(serverSrc.includes("'supplierId'") && serverSrc.includes("'postageCost'"));
});

test('۶) ارسال خودمان (self) و انبار خودمان هرگز بدهی پست نمی‌سازند', () => {
  const repo = createFreshAccRepo();
  const parcels = [
    { id: 'p_self', barcode: BC_A, supplierId: SUPPLIER_SELF_ID, postageCost: 50_000, date: '1405/10/10', postagePending: true },
    { id: 'p_wh', barcode: BC_B, supplierId: 'انبار خودمان', postageCost: 50_000, date: '1405/10/10', postagePending: true },
  ];
  const res = repo.reconcilePendingPostageParcels(parcels, { actor: 'admin' });
  assert.equal(res.created.length, 0);
  assert.equal(repo.getData().supplierPostagePayables.length, 0);
});

test('۷) بدهی پست تسویه‌شده قابل تغییر یا ابطال نیست', () => {
  const repo = createFreshAccRepo();
  const s1 = repo.saveSupplier({ id: 'sup_settle', name: 'تولیدی نگین', openingBalance: 0 }, 'admin');
  const resUp = repo.upsertSupplierPostagePayable({
    id: repo.makeDeterministicPostagePayableId(BC_C),
    supplierId: s1.id,
    barcode: BC_C,
    amount: 70_000,
    date: '1405/10/10',
    actor: 'admin',
  });
  assert.ok(resUp?.entry);
  const payRow = resUp.entry;
  // ثبت پرداخت تخصیص‌یافته به این بدهی پست (تسویه واقعی)
  repo.getData().payments.push({
    id: 'pay_settle_1',
    kind: 'supplier',
    supplierId: s1.id,
    accountId: 'acc_bank',
    amount: 70_000,
    date: '1405/10/11',
    allocations: [{ postagePayableId: payRow.id, amount: 70_000 }],
    deletedAt: null,
  });

  assert.throws(() => {
    repo.upsertSupplierPostagePayable({
      supplierId: s1.id,
      barcode: BC_C,
      amount: 95_000,
      date: '1405/10/10',
      actor: 'admin',
    });
  }, /تسویه|پرداخت/);

  assert.throws(() => {
    repo.reverseSupplierPostagePayable({ barcode: BC_C, reason: 'تست' }, { actor: 'admin' });
  }, /تسویه|پرداخت/);
});

test('۸) ثبت سفارش جدید تأمین‌کننده را از کاتالوگ می‌گیرد و پیش‌فرض اول لیست ندارد', () => {
  const catalog = [{ name: 'کفش لوفر چرم', supplier: 'چرم مشهد ویژه', active: true }];
  const hit = lookupCatalogSupplier('کفش لوفر چرم', catalog, [], []);
  assert.equal(hit?.name, 'چرم مشهد ویژه');
  const miss = lookupCatalogSupplier('محصول ناموجود در کاتالوگ', catalog, [], []);
  assert.equal(miss, null);

  const ordersSrc = fs.readFileSync(path.resolve('web/src/modules/orders.js'), 'utf8');
  assert.ok(!ordersSrc.includes('sups: [state.lists.suppliers[0]'), 'orders.js نباید پیش‌فرض اول لیست را روی سفارش جدید بگذارد');
  assert.ok(!ordersSrc.includes('parseSuppliersList(d.supplier, s.lists.suppliers[0])'), 'ورود اکسل نباید پیش‌فرض اول لیست را بگذارد');

  const regSrc = fs.readFileSync(path.resolve('web/src/modules/orderRegisterPage.js'), 'utf8');
  assert.ok(regSrc.includes('lookupCatalogSupplier'));
});

test('۹) matchEligibleSuppliers روی ریلود و دستگاه قدیمی حفظ می‌شود و مجوزهای سرور قفل است', () => {
  ordersMetaRepo.setMatchEligibleSuppliers(['چرم پارس'], { updatedAt: 5000 });
  const snap = ordersMetaRepo.exportSnapshot();
  assert.deepEqual(snap.matchEligibleSuppliers, ['چرم پارس']);
  assert.equal(snap.matchEligibleExplicit, true);
  assert.equal(snap.matchEligibleUpdatedAt, 5000);

  // شبیه‌سازی همگام‌سازی یک دستگاه قدیمی‌تر که فیلد صریح ندارد
  ordersMetaRepo.importSnapshot({ matchEligibleSuppliers: ['تأمین قدیمی'] });
  assert.deepEqual(ordersMetaRepo.getMatchEligibleSuppliers(), ['چرم پارس']);

  // بررسی صریح قفل مجوز در سرور
  const serverSrc = fs.readFileSync(path.resolve('server/server.mjs'), 'utf8');
  assert.ok(serverSrc.includes('matchEligibleSuppliers'), 'سرور باید matchEligibleSuppliers را کنترل کند');
  assert.ok(serverSrc.includes('mergeSupplierDirectorySecurely'), 'سرور باید دایرکتوری تأمین‌کنندگان را امن ادغام کند');
  assert.ok(serverSrc.includes('canManageSuppliers'), 'حسابدار باید بتواند دایرکتوری را همگام کند');

  // بررسی ادغام دایرکتوری بر اساس updatedAt (جدیدتر برنده می‌شود)
  const merged = mergeSupplierDirectories(
    [{ id: 's1', name: 'قدیمی', aliases: [], active: true, createdAt: 10, updatedAt: 100 }],
    [{ id: 's1', name: 'جدید', aliases: [], active: false, createdAt: 10, updatedAt: 200 }]
  );
  assert.equal(merged[0].name, 'جدید');
  assert.equal(merged[0].active, false);
  assert.ok(merged[0].aliases.includes('قدیمی'));
});

test('۱۰) مانده تأمین‌کنندگان قدیمی تغییر نمی‌کند و گزارش ادغام‌های قدیمی و حساب‌های تکراری تولید می‌شود', () => {
  const legacyAcc = migrateAccData({
    settings: createDefaultSettings(),
    suppliers: [
      { id: 'sup_old_1', name: 'تأمین تهران', openingBalance: 300_000, deletedAt: null },
      { id: 'sup_old_2', name: 'تامين تهران', openingBalance: 100_000, deletedAt: null }, // تکراری برای گزارش
      { id: 'sup_old_3', name: 'چرم تهرانی', openingBalance: 50_000, deletedAt: null },
    ],
    supplierDeliveries: [],
    supplierCharges: [],
    supplierPostagePayables: [],
    payments: [],
  });
  const legacyLedgers = computeSupplierLedgersV6([], legacyAcc);
  const byId = Object.fromEntries(legacyLedgers.map((l) => [l.id, l.currentBalance ?? l.balance]));
  assert.equal(byId.sup_old_1, 300_000);
  assert.equal(byId.sup_old_2, 100_000);
  assert.equal(byId.sup_old_3, 50_000);

  const dups = findDuplicateAccountingSuppliers(legacyAcc.suppliers);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].items.length, 2);

  const legacyMerges = findLegacyIncludesMerges(['چرم تهرانی', 'کارگاه مرکزی', 'پخش تبریز']);
  assert.ok(legacyMerges.some((m) => m.name === 'چرم تهرانی' && m.legacyMergedInto === 'تأمین تهران'));
  assert.ok(legacyMerges.some((m) => m.name === 'پخش تبریز' && m.legacyMergedInto === 'تأمین تبریز'));

  // تست ابزار اصلاح دستی سفارش‌های قدیمی (حذف سفارش قفل‌شده + برگشت)
  const orders = [
    { id: 'ord_free', code: 10, product: 'کفش دربی', supplier: 'نامشخص', sups: ['نامشخص'], lines: [{ lineId: 'l1', name: 'کفش دربی', supplier: 'نامشخص' }] },
    { id: 'ord_lock', code: 11, product: 'کفش دربی', supplier: 'کارگاه مرکزی', sups: ['کارگاه مرکزی'], lines: [] },
  ];
  const accForPlan = {
    supplierDeliveries: [{ id: 'del_1', orderIds: ['ord_lock'], lines: [] }],
    supplierDispatches: [],
    payments: [],
    orderFin: {},
  };
  const plan = buildLegacyOrderSupplierPlan({
    orders,
    accData: accForPlan,
    catalog: [{ name: 'کفش دربی', supplier: 'چرم تهرانی', active: true }],
    directory: [{ id: 'sup_old_3', name: 'چرم تهرانی', aliases: [], active: true }],
  });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].orderId, 'ord_free');
  assert.equal(plan.items[0].suggestedSupplier, 'چرم تهرانی');
  assert.equal(plan.skippedLocked.length, 1);
  assert.equal(plan.skippedLocked[0].orderId, 'ord_lock');

  const applied = applyLegacyOrderSupplierPlan(orders, [{ orderId: 'ord_free', newSupplier: 'چرم تهرانی', newSupplierId: 'sup_old_3' }]);
  assert.equal(applied.batch.count, 1);
  assert.equal(orders[0].supplier, 'چرم تهرانی');
  const restored = rollbackLegacyOrderSupplierFix(orders, applied.batch);
  assert.equal(restored, 1);
  assert.equal(orders[0].supplier, 'نامشخص');
});

test('۱۱) بررسی ساختاری رسید پستی، انتخابگر ردیفی، تطابق چندتأمین‌کننده‌ای و مرسوله‌های قدیمی بدون سند', () => {
  const parcelsSrc = fs.readFileSync(path.resolve('web/src/modules/parcels.js'), 'utf8');
  assert.ok(parcelsSrc.includes('data-rcp-sup'), 'باید انتخابگر تأمین‌کننده هر ردیف وجود داشته باشد');
  assert.ok(parcelsSrc.includes('rcp-one-sup'), 'باید انتخابگر تأمین‌کننده تکی وجود داشته باشد');
  assert.ok(parcelsSrc.includes('postagePending'), 'مرسوله‌های غیرحسابدار باید postagePending داشته باشند');

  // سفارش چندتأمین‌کننده‌ای
  const multiOrd = {
    id: 'ord_multi',
    lines: [
      { lineId: 'l1', supplier: 'تأمین الف', supplierId: 'sup_a', sourcing: 'supplier' },
      { lineId: 'l2', supplier: 'تأمین ب', supplierId: 'sup_b', sourcing: 'supplier' },
    ],
  };
  const sups = [
    { id: 'sup_a', name: 'تأمین الف', active: true },
    { id: 'sup_b', name: 'تأمین ب', active: true },
    { id: 'sup_c', name: 'تأمین ج', active: true },
  ];
  assert.equal(doesSupplierMatchOrder('sup_a', multiOrd, sups), true);
  assert.equal(doesSupplierMatchOrder('sup_b', multiOrd, sups), true);
  assert.equal(doesSupplierMatchOrder('sup_c', multiOrd, sups), false);

  // شناسایی مرسوله‌های قدیمی با هزینه پست بدون سند (فقط گزارش)
  const repoLegacy = createFreshAccRepo();
  const legacyMissing = repoLegacy.findLegacyPostageParcelsWithoutPayable(
    [
      { id: 'lp1', barcode: BC_A, supplierId: 'sup_a', postageCost: 45_000, date: '1405/08/10' },
      { id: 'lp2', barcode: BC_B, supplierId: SUPPLIER_SELF_ID, postageCost: 45_000, date: '1405/08/10' },
      { id: 'lp3', barcode: BC_C, supplierId: 'sup_a', postageCost: 45_000, date: '1405/08/10', postagePending: true },
    ],
    sups
  );
  assert.equal(legacyMissing.length, 1);
  assert.equal(legacyMissing[0].parcelId, 'lp1');
});

test('resolveSupplier: دو شناسه با نام یکسان ambiguous می‌شود', async () => {
  const { resolveSupplier } = await import('../web/src/core/supplierDirectory.js');
  const dir = [
    { id: 'sup-A', name: 'تامین نمونه', active: true },
    { id: 'sup-B', name: 'تامین نمونه', active: true },
  ];
  const r = resolveSupplier('تامین نمونه', dir, []);
  assert.equal(r.ambiguous, true);
  assert.deepEqual(r.candidateIds.sort(), ['sup-A', 'sup-B']);
});
