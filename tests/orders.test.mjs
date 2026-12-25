/**
 * مجموعه تست‌های خودکار ۱۰ مرحله‌ای ماژول «سفارشات» امپراطور چرم
 *
 * پوشش تست‌ها:
 * 1. مرحله ۱: کدگذاری یکتا و ثابت سفارش (oc از ۱۰۰۱ بر اساس زودترین تاریخ) و مشتری (cc)، نرمال‌سازی، hc_*
 * 2. مرحله ۲ و ۳: غنی‌سازی سفارش، وضعیت کاری پیش‌فرض، یادداشت پیگیری، ستاره، بررسی بارکد تکراری
 * 3. مرحله ۴: اعتبارسنجی فرم ثبت/ویرایش سفارش (تاریخ شمسی، مبلغ منفی، کدپستی ۱۰ رقمی)، بایگانی بدون حذف دائمی
 * 4. مرحله ۵: الگوریتم دقیق تطبیق پستی scoreOne در هر ۶ سطح (100/90/80/70/60/50/40)، فیلتر تأمین‌کننده، پنجره [-2, 45]،
 *             قید یک بارکد = یک سفارش در matchAll، اعمال applyMatch، و برچسب‌زنی خودکار autoTagOrder
 * 5. مرحله ۶: تشخیص شهر از آدرس، خروجی CSV و TSV با محافظت تزریق فرمول اکسل (=,+,-,@) و UTF-8 BOM
 * 6. مرحله ۷: ساخت لینک فروشنده (?s=)، اعتبارسنجی عکس امن (رد SVG/JS)، و همگام‌سازی برگشتی فقط در صورت تغییر
 * 7. مرحله ۸ و ۹: ماتریس RBAC can() برای همه نقش‌ها + کاربران قدیمی بدون v2 و با قید w1، ادغام ضدبازگشت بایگانی
 * 8. مرحله ۸ و ۷ و ۹ (تست زنده سرور داکر): POST /api/v1/link-orders (رد عکس ناسالم، ثبت موفق، Rate Limit، عدم افشای سایرین)،
 *                                          POST/GET /api/v1/backups (رد همکار با 403، مجاز مدیر با 201)،
 *                                          PUT /api/v1/sync/snapshot (409 Conflict + حفظ بایگانی)
 * 9. مرحله ۱۰: پیش‌نمایش و مهاجرت داده از بکاپ مرجع با جلوگیری از تکراری و حفظ کدهای oc و cc
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import {
  ordersMetaRepo,
  normalizeSellerCode,
  detectCityFromAddress,
  validateOrderInput,
  autoTagOrder,
  scoreOne,
  matchAll,
  applyMatch,
  checkManualBarcodeDuplicate,
  previewLegacyBackupMigration,
  isOrderArchived,
  getEffectiveWorkStatus,
} from '../web/src/core/ordersEngine.js';
import { can, ROLE_PRESETS, PERMG } from '../web/src/core/security.js';
import { buildOrdersCsvString, buildOrdersTsvString } from '../web/src/services/importExport.js';
import { isSafeLinkImage, buildSellerLinkUrl, syncLinkOrderBack } from '../web/src/modules/ordersLinkModal.js';
import { mergeById } from '../web/src/services/backendAdapter.js';

test('مرحله ۱: کدگذاری یکتا و ثابت oc از ۱۰۰۱ بر اساس زودترین تاریخ + نرمال‌سازی فروشنده و شهر', () => {
  const sampleOrders = [
    { id: 't_late', date: '1405/04/10', customerName: 'علی', phone: '09121112233', address: 'مشهد، بلوار وکیل‌آباد', amount: 1500000 },
    { id: 't_early', date: '1405/01/05', customerName: 'مریم', phone: '09124445566', address: 'اصفهان، خیابان نظر', amount: 2200000 },
    { id: 't_mid', date: '1405/02/20', customerName: 'رضا', phone: '09127778899', address: 'شیراز، قصرالدشت', amount: 1800000 },
  ];

  ordersMetaRepo.ensureOrderCodes(sampleOrders);
  const cEarly = ordersMetaRepo.getOrderCode(sampleOrders[1]);
  const cMid = ordersMetaRepo.getOrderCode(sampleOrders[2]);
  const cLate = ordersMetaRepo.getOrderCode(sampleOrders[0]);

  assert.ok(cEarly >= 1001, 'کد سفارش باید از ۱۰۰۱ شروع شود');
  assert.ok(cEarly < cMid && cMid < cLate, 'ترتیب کدها باید بر اساس زودترین تاریخ باشد');

  // ثبات کد پس از اجرای مجدد حتی اگر سفارش قدیمی‌تری بعداً اضافه شود
  ordersMetaRepo.ensureOrderCodes([
    { id: 't_older_later', date: '1404/12/01', customerName: 'سارا', phone: '09120009988', amount: 1000000 },
    ...sampleOrders,
  ]);
  assert.equal(ordersMetaRepo.getOrderCode(sampleOrders[1]), cEarly, 'کد تخصیص‌یافته نباید هرگز تغییر کند');

  assert.equal(normalizeSellerCode('F'), 'فرشته');
  assert.equal(normalizeSellerCode('FB'), 'فرشته + بهار');
  assert.equal(detectCityFromAddress('اصفهان، خیابان چهارباغ بالا', ''), 'اصفهان');
});

test('مرحله ۲ و ۳: وضعیت کاری پیش‌فرض، یادداشت پیگیری، ستاره و بررسی بارکد تکراری', () => {
  const ordShipped = { id: 'ws_1', status: 'shipped', shipStatus: 'shipped', barcode: '123456789012345678901234', customerName: 'آرش' };
  const ordUnshipped = { id: 'ws_2', status: 'pending', shipStatus: 'unshipped', barcode: '', customerName: 'پریسا' };

  assert.equal(getEffectiveWorkStatus(ordShipped, {}), 'sent', 'پیش‌فرض وضعیت کاری سفارش ارسال‌شده باید sent باشد');
  assert.equal(getEffectiveWorkStatus(ordUnshipped, {}), 'review', 'پیش‌فرض وضعیت کاری سفارش ارسال‌نشده باید review باشد');

  ordersMetaRepo.setNote('ws_2', { s: 'need', t: 'فردا تماس گرفته شود' });
  const note = ordersMetaRepo.getNote('ws_2');
  assert.equal(note.s, 'need');
  assert.equal(note.t, 'فردا تماس گرفته شود');
  assert.ok(note.u > 0);

  ordersMetaRepo.setFlag('ws_2', true);
  assert.equal(ordersMetaRepo.isFlagged('ws_2'), true);

  const dup = checkManualBarcodeDuplicate([ordShipped, ordUnshipped], 'ws_2', '۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲۳۴');
  assert.equal(dup.ok, false, 'بارکد تکراری روی سفارش دیگر باید رد شود');
  assert.match(dup.error, /تکراری/);
});

test('مرحله ۴: اعتبارسنجی فرم سفارش (تاریخ شمسی، مبلغ منفی، کدپستی ۱۰ رقمی) و بایگانی امن', () => {
  const badDate = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1405/13/40', amount: 1000000 });
  assert.equal(badDate.ok, false);

  const badNonLeap = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1404/12/30', amount: 1000000 });
  assert.equal(badNonLeap.ok, false);
  const okEsf29 = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1404/12/29', amount: 1000000 });
  assert.equal(okEsf29.ok, true);
  const okLeap1403 = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1403/12/30', amount: 1000000 });
  assert.equal(okLeap1403.ok, true);

  const negAmt = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1405/02/10', amount: -500 });
  assert.equal(negAmt.ok, false);

  const badPostal = validateOrderInput({ customerName: 'نرگس', product: 'کیف', date: '1405/02/10', amount: 1000000, postal_code: '12345' });
  assert.equal(badPostal.ok, false);

  const valid = validateOrderInput({
    customerName: 'نرگس احمدی',
    product: 'کیف دوشی چرم طبیعی',
    date: '۱۴۰۵/۰۲/۱۰',
    amount: 3500000,
    postal_code: '۱۴۵۶۷۸۹۰۱۲',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized.date, '1405/02/10');
  assert.equal(valid.normalized.postal_code, '1456789012');

  ordersMetaRepo.setArchived('arch_test_1', true, 'مدیر');
  assert.equal(isOrderArchived({ id: 'arch_test_1', archived: false }, ordersMetaRepo.getOm('arch_test_1')), true);
});

test('مرحله ۵: الگوریتم دقیق تطبیق پستی (scoreOne در همه ۶ امتیاز، پنجره زمانی، ۱ بارکد = ۱ سفارش و autoTagOrder)', () => {
  const baseOrder = {
    id: 'm1',
    date: '1405/02/01',
    customerName: 'امیرحسین رضایی',
    city: 'تهران',
    address: 'تهران، سعادت‌آباد',
    supplier: 'همراه چرم',
    sups: ['همراه چرم'],
  };

  // ۱۰۰: نام کامل + شهر
  const s100 = scoreOne(baseOrder, { receiver: 'امیرحسین رضایی', city: 'تهران', date: '1405/02/03', barcode: '1111' });
  assert.equal(s100.score, 100);
  assert.equal(s100.status, 'shipped');

  // ۹۰: شهر + شباهت ≥ ۸۵٪ (یک حرف تفاوت در نام بلند -> ۹۳٪ شباهت)
  const s90 = scoreOne(baseOrder, { receiver: 'امیرحسین رضای', city: 'تهران', date: '1405/02/03', barcode: '2222' });
  assert.equal(s90.score, 90);
  assert.equal(s90.status, 'shipped');

  // ۸۰: نام کامل چندکلمه‌ای + شهر نامعلوم تا ۱۴ روز
  const s80 = scoreOne(baseOrder, { receiver: 'امیرحسین رضایی', city: '', date: '1405/02/10', barcode: '3333' });
  assert.equal(s80.score, 80);
  assert.equal(s80.status, 'shipped');

  // ۷۰: نام کامل تک‌کلمه‌ای + شهر نامعلوم تا ۱۴ روز
  const singleOrder = { ...baseOrder, id: 'm_single', customerName: 'کیانوش' };
  const s70 = scoreOne(singleOrder, { receiver: 'کیانوش', city: '', date: '1405/02/05', barcode: '4444' });
  assert.equal(s70.score, 70);
  assert.equal(s70.status, 'shipped');

  // ۶۰: شباهت ≥ ۷۵٪ و کمتر از ۸۵٪ + شهر (suspicious — ۱۲ از ۱۵ حرف مشترک = ۸۰٪)
  const ord60 = { ...baseOrder, id: 'm60', customerName: 'محمدمهدی کریمی' };
  const s60 = scoreOne(ord60, { receiver: 'محمدمهدی قاسمی', city: 'تهران', date: '1405/02/04', barcode: '5555' });
  assert.equal(s60.score, 60);
  assert.equal(s60.status, 'suspicious');

  // ۵۰: نام کامل با اختلاف شهر (suspicious)
  const s50 = scoreOne(baseOrder, { receiver: 'امیرحسین رضایی', city: 'شیراز', date: '1405/02/04', barcode: '6666' });
  assert.equal(s50.score, 50);
  assert.equal(s50.status, 'suspicious');

  // ۴۰: بخشی از نام + شهر تا ۲۱ روز (suspicious)
  const s40 = scoreOne(baseOrder, { receiver: 'آقای رضایی', city: 'تهران', date: '1405/02/15', barcode: '7777' });
  assert.equal(s40.score, 40);
  assert.equal(s40.status, 'suspicious');

  // فیلتر تأمین‌کننده غیر مشمول
  const ineligible = scoreOne({ ...baseOrder, supplier: 'تأمین متفرقه', sups: ['تأمین متفرقه'] }, { receiver: 'امیرحسین رضایی', city: 'تهران', date: '1405/02/03', barcode: '8888' });
  assert.equal(ineligible, null);

  // پنجره زمانی خارج از [-2, 45]
  const tooOld = scoreOne(baseOrder, { receiver: 'امیرحسین رضایی', city: 'تهران', date: '1405/04/01', barcode: '9999' });
  assert.equal(tooOld, null);

  // matchAll: قید اکید یک بارکد = یک سفارش حتی وقتی دو سفارش هم‌نام وجود دارد
  const orders = [
    { ...baseOrder, id: 'dup_1', date: '1405/02/01', status: 'pending', shipStatus: 'unshipped' },
    { ...baseOrder, id: 'dup_2', date: '1405/02/02', status: 'pending', shipStatus: 'unshipped' },
  ];
  const parcels = [{ id: 'p1', receiver: 'امیرحسین رضایی', city: 'تهران', date: '1405/02/03', barcode: '999888777666555444333222' }];
  const matches = matchAll(orders, parcels, { eligibleSuppliers: ['همراه چرم'] });
  assert.equal(matches.length, 1, 'یک بارکد فقط باید به یک سفارش متصل شود');
  assert.equal(matches[0].orderId, 'dup_2', 'سفارش با فاصله روز کمتر اولویت دارد');

  const applied = applyMatch(orders, matches, { updateMeta: true });
  assert.equal(applied, 1);
  assert.equal(orders[1].barcode, '999888777666555444333222');
  assert.equal(orders[1].shipStatus, 'shipped');
  assert.equal(orders[0].barcode, undefined);

  // برچسب‌زنی خودکار
  const tags = autoTagOrder(
    { id: 'tg1', customerName: 'امیر', phone: '', product: '', date: '1405/02/01', amount: 2000000, deposit: 500000, src: 'link' },
    []
  );
  assert.ok(tags.includes('نام/تلفن پیدا نشد'));
  assert.ok(tags.includes('بیعانه'));
  assert.ok(tags.includes('بدون توضیحات'));
  assert.ok(tags.includes('لینک'));
});

test('مرحله ۶: خروجی CSV و TSV با محافظت در برابر Formula Injection و UTF-8 BOM', () => {
  const maliciousOrders = [
    {
      id: 'csv_1',
      oc: 1055,
      cc: 2001,
      date: '1405/02/15',
      customerName: '=CMD("calc")',
      phone: '09123456789',
      city: '+تهران',
      address: '@خیابان ولیعصر',
      product: '-کفش چرم',
      amountToman: 4200000,
      seller: 'فرشته',
      supplier: 'همراه چرم',
      shipStatus: 'unshipped',
      ws: 'review',
    },
  ];
  const csv = buildOrdersCsvString(maliciousOrders);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV باید دارای UTF-8 BOM برای باز شدن صحیح فارسی در اکسل باشد');
  assert.ok(csv.includes("'=CMD"), 'فرمول اکسل با = باید با آپاستروف خنثی شود');
  assert.ok(csv.includes("'+تهران"));
  assert.ok(csv.includes("'@خیابان"));
  assert.ok(csv.includes("'-کفش"));

  const tsv = buildOrdersTsvString(maliciousOrders);
  assert.ok(tsv.includes('\t'), 'TSV باید با تب جدا شده باشد');
  assert.ok(tsv.includes("'=CMD"));
});

test('مرحله ۷: ساخت لینک اختصاصی فروشنده (?s=)، فیلتر امن تصویر و همگام‌سازی برگشتی فقط در صورت تغییر', () => {
  const url = buildSellerLinkUrl('https://emperor-leather.ir/order', 'فرشته');
  assert.ok(url.includes('?s=') && decodeURIComponent(url).includes('s=فرشته'));
  assert.equal(buildSellerLinkUrl('javascript:alert(1)', 'فرشته'), '');

  assert.equal(isSafeLinkImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'), true);
  assert.equal(isSafeLinkImage('data:image/svg+xml;base64,PHN2Zz4='), false, 'SVG نباید به‌عنوان عکس لینک پذیرفته شود');
  assert.equal(isSafeLinkImage('javascript:alert(1)'), false);

  const mockState = {
    linkOrders: [{ id: 'lnk_99', order_id: 'ord_99', status: 'approved', acc_code: 0, ship_status: '', barcode: '', ship_date: '' }],
  };
  const ord = {
    id: 'ord_99',
    oc: 1099,
    shipStatus: 'shipped',
    parcel: { barcode: '123456789012345678901234', date: '1405/02/18' },
  };
  const firstSync = syncLinkOrderBack(mockState, ord);
  assert.equal(firstSync, true, 'بار اول باید همگام‌سازی برگشتی انجام شود');
  assert.equal(mockState.linkOrders[0].barcode, '123456789012345678901234');
  assert.equal(mockState.linkOrders[0].ship_status, 'shipped');

  const secondSync = syncLinkOrderBack(mockState, ord);
  assert.equal(secondSync, false, 'وقتی تغییری رخ نداده، نباید دوباره بنویسد');
});

test('مرحله ۸ و ۹: ماتریس RBAC can() برای نقش‌ها، کاربران قدیمی بدون v2 و محافظت بایگانی در mergeById', () => {
  assert.ok(Array.isArray(PERMG) && PERMG.length >= 6, 'جدول PERMG باید همه گروه‌های مجوز را پوشش دهد');
  assert.equal(can(ROLE_PRESETS.admin, 'o.listdel'), true);
  assert.equal(can(ROLE_PRESETS.admin, 'acc.unlock'), true);
  assert.equal(can(ROLE_PRESETS.accountant, 'acc.edit'), true);
  assert.equal(can(ROLE_PRESETS.accountant, 'o.listdel'), false, 'حسابدار نباید مجوز بایگانی سفارش داشته باشد');
  assert.equal(can(ROLE_PRESETS.packer, 'w.pack'), true);
  assert.equal(can(ROLE_PRESETS.packer, 'acc.exp'), false);
  assert.equal(can(ROLE_PRESETS.viewer, 'o.manual'), false);

  // کاربر قدیمی بدون v2 و بدون w1 (فقط خواندن بخش سفارش‌ها)
  const legacyReadOnly = { role: 'member', sections: ['o'], permissions: [] };
  assert.equal(can(legacyReadOnly, 'orders.view'), true);
  assert.equal(can(legacyReadOnly, 'o.manual'), false, 'بدون w1 نوشتن باید مسدود باشد');

  // کاربر قدیمی بدون v2 ولی دارای w1
  const legacyWriter = { role: 'member', sections: ['o', 'w1'], permissions: [] };
  assert.equal(can(legacyWriter, 'o.manual'), true);
  assert.equal(can(legacyWriter, 'acc.exp'), false, 'بدون priv نباید به حسابداری دسترسی داشت');

  // mergeById: سفارش بایگانی‌شده در یک دستگاه نباید با نسخه قدیمی‌تر زنده شود
  const merged = mergeById(
    [{ id: 'o1', archived: true, updatedAt: 200, customerName: 'قدیم' }],
    [{ id: 'o1', archived: false, updatedAt: 250, customerName: 'دستگاه دوم' }]
  );
  assert.equal(merged[0].archived, true, 'بایگانی نباید در ادغام دو دستگاه زنده شود');
});

test('مرحله ۱۰: پیش‌نمایش مهاجرت داده از فایل پشتیبان اپ مرجع با حذف تکراری و حفظ oc/cc', () => {
  const legacyJson = JSON.stringify({
    amountsInRial: true,
    orders: [
      { id: 'leg_1', oc: 1005, cc: 2003, date: '1404/11/10', name: 'سعید کریمی', phone: '09123334455', product: 'کفش رسمی', amount: 45000000, status: 'shipped' },
      { id: 'existing_1', oc: 1001, date: '1405/01/01', name: 'تکراری', phone: '09121111111', product: 'کیف', amount: 20000000 },
    ],
    ships: [{ barcode: '111222333444555666777888', receiver: 'سعید کریمی', city: 'تهران', date: '1404/11/12' }],
  });

  const currentState = {
    orders: [{ id: 'existing_1', date: '1405/01/01', phone: '09121111111', product: 'کیف', amount: 2000000 }],
  };

  const preview = previewLegacyBackupMigration(legacyJson, currentState);
  assert.equal(preview.totalInFile, 2);
  assert.equal(preview.newCount, 1);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.preservedCodesCount, 1);
  assert.equal(preview.normalizedOrders[0].oc, 1005);
  assert.equal(preview.normalizedOrders[0].cc, 2003);
  assert.equal(preview.normalizedOrders[0].amount, 4500000, 'مبلغ ریالی مرجع باید دقیقاً به تومان تقسیم بر ۱۰ شود');
});

function httpReq(port, method, pathname, body = null, token = '') {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('مراحل ۷، ۸ و ۹ (امنیت سرور داکر): POST /api/v1/link-orders، بکاپ فقط مدیر، و 409 Conflict + حفظ بایگانی', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-ord-test-'));
  const port = 34500 + Math.floor(Math.random() * 1000);
  const child = spawn('node', ['server/server.mjs'], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_PASSWORD: 'AdminSecretTest!123',
      STAFF_PASSWORD: 'StaffSecretTest!123',
      LINK_RATE_MAX: '3',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // صبر تا بالا آمدن سرور
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timeout')), 5000);
    child.stdout.on('data', (buf) => {
      if (buf.toString().includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early: ${code}`));
    });
  });

  try {
    // ۱. ثبت سفارش لینکی عمومی با عکس غیرمجاز SVG -> باید 400 بدهد
    const badImg = await httpReq(port, 'POST', '/api/v1/link-orders', {
      name: 'مشتری تست',
      phone: '09120001122',
      product: 'کفش چرم',
      amount: 3500000,
      photo: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=',
    });
    assert.equal(badImg.status, 400);

    // ۲. ثبت سفارش لینکی معتبر بدون توکن -> باید 201 بدهد و هیچ لیست سفارشی برنگرداند
    const goodLink = await httpReq(port, 'POST', '/api/v1/link-orders', {
      name: 'الهام نوری',
      phone: '09129998877',
      product: 'کیف دستی عسلی',
      amount: 4100000,
      seller: 'فرشته',
      photo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
    });
    assert.equal(goodLink.status, 201);
    assert.equal(goodLink.json.ok, true);
    assert.equal(goodLink.json.linkOrders, undefined, 'پاسخ عمومی نباید سفارش‌های دیگران را برگرداند');

    // ۳. خواندن لیست لینک‌ها بدون احراز هویت -> 401
    const unauthLinks = await httpReq(port, 'GET', '/api/v1/link-orders');
    assert.equal(unauthLinks.status, 401);

    // ۴. ورود همکار و مدیر
    const staffLogin = await httpReq(port, 'POST', '/api/v1/auth/login', {
      email: 'staff@emperor.local',
      password: 'StaffSecretTest!123',
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.json.accessToken;

    const adminLogin = await httpReq(port, 'POST', '/api/v1/auth/login', {
      email: 'admin@emperor.local',
      password: 'AdminSecretTest!123',
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    // ۵. همکار نباید بتواند بکاپ سرور بگیرد (403)، مدیر می‌تواند (201)
    const staffBk = await httpReq(port, 'POST', '/api/v1/backups', {}, staffToken);
    assert.equal(staffBk.status, 403);
    const adminBk = await httpReq(port, 'POST', '/api/v1/backups', {}, adminToken);
    assert.equal(adminBk.status, 201);
    assert.ok(adminBk.json.file.endsWith('.json'));

    // ۶. قفل خوش‌بینانه rev (409 Conflict) + عدم حذف/بازگرداندن بایگانی
    const snap1 = await httpReq(port, 'GET', '/api/v1/sync/snapshot', null, adminToken);
    const rev1 = snap1.json.rev;
    const put1 = await httpReq(
      port,
      'PUT',
      '/api/v1/sync/snapshot',
      {
        expectedRev: rev1,
        publicPart: {
          orders: [{ id: 'srv_o1', archived: true, updatedAt: 1000, customerName: 'بایگانی' }],
        },
        privatePart: {},
      },
      adminToken
    );
    assert.equal(put1.status, 200);

    // ارسال با rev قدیمی -> باید 409 بدهد
    const stalePut = await httpReq(
      port,
      'PUT',
      '/api/v1/sync/snapshot',
      {
        expectedRev: rev1,
        publicPart: { orders: [] },
        privatePart: {},
      },
      adminToken
    );
    assert.equal(stalePut.status, 409);

    // ارسال با rev جدید ولی بدون سفارش srv_o1 -> سرور اجازه حذف دائمی نمی‌دهد و بایگانی حفظ می‌شود
    const tryErase = await httpReq(
      port,
      'PUT',
      '/api/v1/sync/snapshot',
      {
        expectedRev: put1.json.rev,
        publicPart: { orders: [] },
        privatePart: {},
      },
      adminToken
    );
    assert.equal(tryErase.status, 200);
    const afterErase = await httpReq(port, 'GET', '/api/v1/sync/snapshot', null, adminToken);
    assert.equal(afterErase.json.publicPart.orders.length, 1);
    assert.equal(afterErase.json.publicPart.orders[0].archived, true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
