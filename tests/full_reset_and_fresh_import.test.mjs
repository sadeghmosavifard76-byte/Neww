import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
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
  };
}

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();

const { store } = await import('../web/src/core/store.js');
const { crmRepo } = await import('../web/src/core/crmEngine.js');
const {
  ordersMetaRepo,
  previewLegacyBackupMigrationAsync,
  commitLegacyBackupMigration,
  computeOrdersImportSummary,
} = await import('../web/src/core/ordersEngine.js');
const { sessionStore } = await import('../web/src/core/security.js');
const { DockerRestAdapter } = await import('../web/src/services/backendAdapter.js');
const {
  downloadPreResetBackup,
  isValidWipeConfirmation,
  executeFullWipe,
} = await import('../web/src/core/fullReset.js');

async function waitForHealth(baseUrl, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not become healthy in time');
}

test('تأیید دو مرحله‌ای پاک‌سازی فقط کلمهٔ دقیق «پاک» را می‌پذیرد', () => {
  assert.equal(isValidWipeConfirmation('پاک'), true);
  assert.equal(isValidWipeConfirmation('  پاک  '), true);
  assert.equal(isValidWipeConfirmation(''), false);
  assert.equal(isValidWipeConfirmation('حذف'), false);
  assert.equal(isValidWipeConfirmation('پاک کن'), false);
  assert.equal(isValidWipeConfirmation('pak'), false);
});

test('پشتیبان پیش از پاک‌سازی و پاک‌سازی کامل محلی همهٔ داده‌ها را خالی و تنظیمات را حفظ می‌کند', async () => {
  store.update((s) => {
    s.settings.operatorName = 'مدیر فروشگاه';
    s.settings.backendMode = 'local';
    s.orders = [
      { id: 'ord_old_1', code: 1001, date: '1404/01/10', customerName: 'علی', phone: '09121112233', amount: 500000, status: 'pending', shipStatus: 'unshipped' },
    ];
    s.parcels = [{ id: 'prc_1', barcode: '123456789012345678901234', name: 'علی', date: '1404/01/11' }];
    s.linkOrders = [{ id: 'lnk_1', customerName: 'مریم' }];
    s.customers = [{ id: 'cus_1', code: 1001, name: 'علی', phone: '09121112233' }];
    s.calls = [{ id: 'cl_1', customerName: 'علی', phone: '09121112233', date: '1404/01/10', summary: 'پیگیری' }];
    s.legacyArchive = { importedAt: Date.now(), sources: ['old.json'], buckets: { extra: [1, 2] } };
  }, 'seed');

  crmRepo.importSnapshot(
    {
      crm: { '09121112233': { mmdd: '01/15', full: '1370/01/15' } },
      rem: [{ id: 'rem_1', phone: '09121112233', date: '1404/02/01', text: 'تماس با مشتری', done: false }],
      cx: { '09121112233': { note: 'مشتری ویژه' } },
      om: { ord_old_1: { ws: 'review' } },
      cd: { '09121112233': { size: '42' } },
      codes: { customers: { '09121112233': 1001 }, orders: { ord_old_1: 1001 }, nextCustomerCode: 1002, nextOrderCode: 1002 },
      pbxCalls: [{ id: 'pbx_1', phone: '09121112233', date: '1404/01/10' }],
    },
    { merge: false }
  );
  ordersMetaRepo.importSnapshot(
    {
      om: { ord_old_1: { ws: 'review' } },
      notes: { ord_old_1: { t: 'یادداشت' } },
      flags: { ord_old_1: true },
      codes: { o: { ord_old_1: 1001 }, no: 1002 },
    },
    { merge: false }
  );

  // مرحله ۱: دانلود فایل پشتیبان JSON پیش از پاک‌سازی
  let downloadedFile = null;
  const bk = await downloadPreResetBackup(store, {
    downloadFn: (fileName, content, mime) => {
      downloadedFile = { fileName, content, mime };
    },
  });
  assert.ok(downloadedFile, 'باید فایل پشتیبان دانلود شود');
  assert.match(downloadedFile.fileName, /\.json$/);
  const parsedBk = JSON.parse(downloadedFile.content);
  assert.equal(parsedBk.orders.length, 1);
  assert.equal(parsedBk.customers.length, 1);
  assert.equal(parsedBk.crmData.rem.length, 1);
  assert.equal(parsedBk.ordersMeta.codes.orderCodes.ord_old_1, 1001);
  assert.ok(bk.bytes > 100);

  // مرحله ۳: پاک‌سازی کامل محلی
  const wipeRes = await executeFullWipe({ storeInstance: store });
  assert.equal(wipeRes.localWiped, true);
  assert.equal(wipeRes.serverWipe.attempted, false);

  const after = store.getState();
  assert.equal(after.orders.length, 0);
  assert.equal(after.parcels.length, 0);
  assert.equal(after.linkOrders.length, 0);
  assert.equal(after.customers.length, 0);
  assert.equal(after.calls.length, 0);
  assert.deepEqual(after.legacyArchive.buckets, {});
  assert.equal(after.counters.nextCustomerCode, 1001);
  assert.equal(after.counters.nextOrderCode, 1001);
  // تنظیمات و قالب‌ها نباید پاک شوند
  assert.equal(after.settings.operatorName, 'مدیر فروشگاه');
  assert.ok(after.lists.sellers.length > 0);
  assert.ok(after.templates.length > 0);

  const crmAfter = crmRepo.getData();
  assert.equal(crmAfter.rem.length, 0);
  assert.equal(Object.keys(crmAfter.crm).length, 0);
  assert.equal(Object.keys(crmAfter.codes.customers).length, 0);
  assert.equal(crmAfter.pbxCalls.length, 0);

  const metaAfter = ordersMetaRepo.exportSnapshot();
  assert.equal(Object.keys(metaAfter.om).length, 0);
  assert.equal(Object.keys(metaAfter.codes.orderCodes).length, 0);
});

test('پاک‌سازی سرور (فقط مدیر با expectedRev) + بارگذاری تازه تکه‌تکه full-transfer.json و ارسال خودکار به سرور', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-full-reset-'));
  const port = 3967;
  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATA_DIR: dir,
      ADMIN_EMAIL: 'admin@emperor.local',
      ADMIN_PASSWORD: 'AdminStrong#2026',
      STAFF_EMAIL: 'staff@emperor.local',
      STAFF_PASSWORD: 'StaffStrong#2026',
      JWT_SECRET: 'k'.repeat(48),
      ALLOW_SNAPSHOT_RESET: 'true',
    },
    stdio: 'ignore',
  });

  try {
    const base = `http://127.0.0.1:${port}/api/v1`;
    await waitForHealth(base);

    const loginAs = async (email, password) => {
      const r = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      return r.json();
    };

    const adminAuth = await loginAs('admin@emperor.local', 'AdminStrong#2026');
    const staffAuth = await loginAs('staff@emperor.local', 'StaffStrong#2026');

    const adminHeaders = {
      Authorization: `Bearer ${adminAuth.accessToken}`,
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
    };
    const staffHeaders = {
      Authorization: `Bearer ${staffAuth.accessToken}`,
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
    };

    // بذرگذاری داده‌های قدیمی روی سرور
    const snap0 = await (await fetch(`${base}/sync/snapshot`, { headers: adminHeaders })).json();
    const seedRes = await fetch(`${base}/sync/snapshot`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        expectedRev: snap0.rev,
        publicPart: {
          orders: [
            { id: 'srv_old_1', code: 1001, customerName: 'قدیمی ۱', amount: 1000000, date: '1403/10/01' },
            { id: 'srv_old_2', code: 1002, customerName: 'قدیمی ۲', amount: 2000000, date: '1403/10/02' },
          ],
          parcels: [{ id: 'srv_prc_1', barcode: '999988887777666655554444' }],
        },
        privatePart: {
          customers: [{ id: 'srv_cus_1', name: 'قدیمی ۱', phone: '09120000001' }],
          calls: [{ id: 'srv_cl_1', customerName: 'قدیمی ۱', date: '1403/10/01' }],
          crmData: { rem: [{ id: 'srv_rem_1', text: 'قدیمی' }] },
        },
      }),
    });
    assert.equal(seedRes.status, 200);
    const seedJson = await seedRes.json();

    // ۱) نقش غیرمدیر نباید اجازهٔ reset: true روی سرور داشته باشد
    const staffResetRes = await fetch(`${base}/sync/snapshot`, {
      method: 'PUT',
      headers: staffHeaders,
      body: JSON.stringify({
        reset: true,
        expectedRev: seedJson.rev,
        publicPart: { orders: [], parcels: [], linkOrders: [] },
        privatePart: { customers: [], calls: [] },
      }),
    });
    assert.equal(staffResetRes.status, 403);

    // ۲) مدیر با expectedRev نادرست باید 409 بگیرد
    const staleResetRes = await fetch(`${base}/sync/snapshot`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        reset: true,
        expectedRev: seedJson.rev - 1,
        publicPart: { orders: [], parcels: [], linkOrders: [] },
        privatePart: { customers: [], calls: [] },
      }),
    });
    assert.equal(staleResetRes.status, 409);

    // بکاپ معتبر پیش از پاک‌سازی سرور (الزام جدید fail-closed)
    const preBk = await fetch(`${base}/backups`, { method: 'POST', headers: adminHeaders, body: '{}' });
    assert.equal(preBk.status, 201);

    // ۳) اجرای executeFullWipe با DockerRestAdapter و نقش admin
    store.update((s) => {
      s.settings.backendMode = 'rest';
      s.settings.domesticBaseUrl = base;
    }, 'set-rest');
    sessionStore.set({
      accessToken: adminAuth.accessToken,
      user: adminAuth.user,
      expiresIn: adminAuth.expiresInSec,
    });
    const adapter = new DockerRestAdapter(base);

    const wipeRes = await executeFullWipe({
      storeInstance: store,
      adapter,
      session: sessionStore,
    });
    assert.equal(wipeRes.localWiped, true);
    assert.equal(wipeRes.serverWipe.attempted, true);
    assert.equal(wipeRes.serverWipe.ok, true);

    // بررسی خالی شدن کامل سرور پس از reset
    const afterResetSnap = await (await fetch(`${base}/sync/snapshot`, { headers: adminHeaders })).json();
    assert.equal(afterResetSnap.publicPart.orders.length, 0);
    assert.equal(afterResetSnap.publicPart.parcels.length, 0);
    assert.equal(afterResetSnap.privatePart.customers.length, 0);
    assert.equal(afterResetSnap.privatePart.calls.length, 0);
    assert.equal(afterResetSnap.privatePart.crmData.rem.length, 0);

    // ۴) ساخت فایل full-transfer.json شبیه‌سازی‌شده با amountsInRial=true و بیش از ۱۰۰۰ سفارش (ارسال‌شده + ارسال‌نشده + مشکوک)
    const TOTAL_ORDERS = 1100;
    const UNSHIPPED_COUNT = 120;
    const SUSPICIOUS_COUNT = 23;
    const AMOUNT_RIAL_EACH = 20_000_000; // = ۲,۰۰۰,۰۰۰ تومان هر سفارش
    const syntheticOrders = [];
    for (let i = 0; i < TOTAL_ORDERS; i += 1) {
      const status =
        i < UNSHIPPED_COUNT
          ? 'unshipped'
          : i < UNSHIPPED_COUNT + SUSPICIOUS_COUNT
            ? 'suspicious'
            : 'shipped';
      syntheticOrders.push({
        id: `ft_ord_${i + 1}`,
        oc: 1001 + i,
        cc: 1001 + (i % 400),
        date: `1404/01/${String((i % 28) + 1).padStart(2, '0')}`,
        name: `مشتری ${i + 1}`,
        phone: `0912${String(1000000 + (i % 400)).slice(0, 7)}`,
        address: 'تهران - ولیعصر',
        product: 'کفش چرم طبیعی',
        amount: AMOUNT_RIAL_EACH,
        status,
        ...(status === 'shipped' ? { parcel: { barcode: `1000000000000000000${String(10000 + i)}` } } : {}),
      });
    }
    const fullTransferPayload = {
      amountsInRial: true,
      orders: syntheticOrders,
      ships: [],
      calls: [{ id: 'ft_cl_1', phone: '09121000000', date: '1404/01/05', summary: 'تماس پیگیری' }],
      crmData: {
        crm: { '09121000000': { mmdd: '03/10', full: '1368/03/10' } },
        rem: [{ id: 'ft_rem_1', phone: '09121000000', date: '1404/02/10', text: 'یادآور تست' }],
      },
    };

    // ۵) پیش‌نمایش تکه‌تکه روی اپ خالی: نباید هیچ تکراری نشان دهد و باید درصد پیشرفت بدهد
    const previewPcts = [];
    const preview = await previewLegacyBackupMigrationAsync(
      JSON.stringify(fullTransferPayload),
      store.getState(),
      {
        chunkSize: 250,
        onProgress: (p) => previewPcts.push(p.pct),
      }
    );
    assert.equal(preview.amountsInRial, true);
    assert.equal(preview.isFreshApp, true);
    assert.equal(preview.duplicateCount, 0);
    assert.equal(preview.totals.duplicateCount, 0);
    assert.equal(preview.newCount, TOTAL_ORDERS);
    assert.ok(previewPcts.length >= 4, 'باید پیشرفت تکه‌تکه گزارش شود');
    assert.equal(previewPcts[previewPcts.length - 1], 100);

    // ۶) ورود نهایی تکه‌تکه + ارسال خودکار به سرور + بررسی آمارها
    const commitPcts = [];
    const report = await commitLegacyBackupMigration(
      preview,
      { store },
      {
        chunkSize: 250,
        fileName: 'full-transfer.json',
        autoPush: true,
        pushFn: () => adapter.push(3, { forceFull: true }),
        onProgress: (p) => commitPcts.push(p.pct),
      }
    );

    assert.equal(report.importedOrders, TOTAL_ORDERS);
    assert.equal(report.verification.totalOrders, TOTAL_ORDERS);
    assert.equal(report.verification.totalSalesToman, TOTAL_ORDERS * (AMOUNT_RIAL_EACH / 10));
    assert.equal(report.verification.unshippedCount, UNSHIPPED_COUNT);
    assert.equal(report.verification.suspiciousCount, SUSPICIOUS_COUNT);
    assert.equal(report.verification.waitingShipmentCount, UNSHIPPED_COUNT + SUSPICIOUS_COUNT);
    assert.equal(report.pushStatus.attempted, true);
    assert.equal(report.pushStatus.ok, true);
    assert.ok(commitPcts.length >= 6);
    assert.equal(commitPcts[commitPcts.length - 1], 100);

    // بررسی مستقیم محاسبه‌گر خلاصه و سرور پس از ارسال خودکار
    const checkSummary = computeOrdersImportSummary(store.getState().orders);
    assert.deepEqual(checkSummary, report.verification);

    const serverAfterImport = await (await fetch(`${base}/sync/snapshot`, { headers: adminHeaders })).json();
    assert.equal(serverAfterImport.publicPart.orders.length, TOTAL_ORDERS);
  } finally {
    sessionStore.clear();
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('رابط کاربری دکمه «پاک‌سازی کامل و بارگذاری تازه» و صفحه بررسی نتیجه به‌درستی در بخش پشتیبان و سرور سیم‌کشی شده‌اند', () => {
  const toolsSrc = fs.readFileSync('web/src/modules/tools.js', 'utf8');
  const dbSrc = fs.readFileSync('web/src/modules/dataBackup.js', 'utf8');

  assert.equal(toolsSrc.includes('id="tools-full-reset-btn"'), false, 'نباید دکمه پاک‌سازی کامل در tools.js تکرار شود');
  assert.match(dbSrc, /id="tools-full-reset-btn"/);
  assert.match(dbSrc, /پاک‌سازی کامل و بارگذاری تازه/);
  assert.match(dbSrc, /id="wipe-confirm-input"/);
  assert.match(dbSrc, /id="wipe-exec-btn"/);
  assert.match(dbSrc, /openDataBackupCard\('migration',\s*\{\s*freshStart:\s*true\s*\}\)/);

  assert.match(dbSrc, /id="legacy-mig-verify-grid"/);
  assert.match(dbSrc, /id="legacy-mig-retry-push"/);
  assert.match(dbSrc, /ارسال شد/);
  assert.match(dbSrc, /hideDupUi/);
  assert.equal(/style="[^"]+"/.test(toolsSrc), false, 'نباید inline style در tools.js وجود داشته باشد');
  assert.equal(/style="[^"]+"/.test(dbSrc), false, 'نباید inline style در dataBackup.js وجود داشته باشد');
});
