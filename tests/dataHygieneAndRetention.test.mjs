/**
 * تست‌های پاک‌سازی امن داده‌های اضافی، سقف اسنپ‌شات/لاگ و نگه‌داری ۳۰ روزه پشتیبان‌های سرور
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
    _map: map,
  };
}

globalThis.localStorage = makeMockStorage();

const { store, MAX_SNAPSHOTS, AUDIT_LOG_MAX } = await import('../web/src/core/store.js');
const { ordersMetaRepo } = await import('../web/src/core/ordersEngine.js');
const { crmRepo } = await import('../web/src/core/crmEngine.js');
const {
  previewSafeDataCleanup,
  commitSafeDataCleanup,
  rollbackSafeDataCleanup,
  PRE_CLEANUP_SNAPSHOT_KEY,
} = await import('../web/src/core/dataHygiene.js');

function httpReq(port, method, urlPath, body = null, token = '') {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(raw);
        } catch {
          // non-json
        }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitForServer(port, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await httpReq(port, 'GET', '/api/v1/health');
      if (res.status === 200) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Server did not start in time');
}

test('۱. سقف ۱۰ اسنپ‌شات محلی، سقف ۱۰۰ لاگ فعالیت و نبود هزینه دمو در استیت تازه', async () => {
  assert.equal(MAX_SNAPSHOTS, 10);
  assert.equal(AUDIT_LOG_MAX, 100);

  // استیت تازه بدون داده دمو نباید هزینه آزمایشی exp_1 بسازد
  store.replaceAll({ orders: [], customers: [], calls: [], parcels: [], expenses: [] }, '');
  assert.equal(store.getState().expenses.length, 0);

  // ساخت ۱۵۰ لاگ فعالیت باید به سقف ۱۰۰ محدود شود
  for (let i = 0; i < 120; i += 1) {
    store.update(() => {}, `فعالیت تست ${i}`, ['auditLog']);
  }
  assert.equal(store.getState().auditLog.length, 100);

  // ذخیره ۱۵ اسنپ‌شات (به همراه نسخه محافظت‌شده pre-legacy-migration) باید روی ۱۰ متوقف شود
  await store.saveSnapshot('pre-legacy-migration');
  for (let i = 1; i <= 14; i += 1) {
    await store.saveSnapshot(`daily-${String(i).padStart(2, '0')}`);
    await new Promise((r) => setTimeout(r, 2));
  }
  const snaps = await store.listSnapshots();
  assert.ok(snaps.length <= 10, `expected <= 10 snapshots, got ${snaps.length}`);
  assert.ok(
    snaps.some((s) => s.key === 'snap_pre-legacy-migration'),
    'protected pre-legacy-migration snapshot must be preserved'
  );
});

test('۲. پیش‌نمایش بدون تغییر، پشتیبان‌گیری اجباری، پاک‌سازی فقط موارد کم‌ریسک و بازگشت کامل', async () => {
  globalThis.localStorage.clear();

  // قرار دادن داده‌های واقعی مشتری + بایگانی + legacyArchive + موارد اضافی کم‌ریسک
  const realOrder = {
    id: 'ord_real_901',
    code: 2001,
    customerCode: 3001,
    customerName: 'سارا محمدی',
    phone: '09121112233',
    product: 'کیف چرم دست‌دوز',
    amount: 4500000,
    date: '1405/08/10',
    archived: false,
    tags: ['بیعانه', 'بیعانه', '   '],
  };
  const archivedOrder = {
    id: 'ord_arch_902',
    code: 2002,
    customerCode: 3001,
    customerName: 'سارا محمدی',
    phone: '09121112233',
    product: 'کمربند چرم',
    amount: 950000,
    date: '1405/08/11',
    archived: true,
    tags: [],
  };
  const realCustomer = {
    id: 'cus_real_1',
    code: 3001,
    name: 'سارا محمدی',
    phone: '09121112233',
    city: 'تهران',
    archived: false,
  };
  const realCall = {
    id: 'call_real_1',
    date: '1405/08/12',
    customerName: 'سارا محمدی',
    phone: '09121112233',
    summary: 'پیگیری سایز',
  };

  store.replaceAll(
    {
      orders: [realOrder, archivedOrder],
      customers: [realCustomer],
      calls: [realCall],
      parcels: [],
      expenses: [],
      lists: {
        sellers: ['فرشته', 'فرشته', ''],
        suppliers: ['کارگاه مرکزی'],
        colors: ['مشکی', 'عسلی', 'مشکی'],
        sizes: ['40'],
        callResults: ['پاسخ داد'],
        callTopics: ['پیگیری ارسال'],
      },
      legacyArchive: {
        importedAt: Date.now(),
        sources: ['full-transfer.json'],
        buckets: { tpl: { entries: [{ id: 'old_1', text: 'قالب قدیمی' }] } },
      },
      auditLog: Array.from({ length: 165 }, (_, i) => ({
        id: `log_${i}`,
        at: Date.now() - i * 1000,
        actor: 'مدیر',
        action: `رویداد ${i}`,
      })),
    },
    ''
  );

  // افزودن کلیدهای منسوخ localStorage
  globalThis.localStorage.setItem('hc_extra', JSON.stringify([{ dead: 1 }]));
  globalThis.localStorage.setItem('hc_ships', JSON.stringify([{ dead: 2 }]));
  globalThis.localStorage.setItem('hc_log', JSON.stringify([{ dead: 3 }]));
  globalThis.localStorage.setItem('hc_tpl', JSON.stringify([{ dead: 4 }]));
  globalThis.localStorage.setItem('emperor_tpl_v4', JSON.stringify([{ dead: 5 }]));

  // افزودن ورودی‌های خالی و واقعی در ordersMetaRepo و crmRepo
  ordersMetaRepo.importSnapshot(
    {
      flags: { ord_real_901: true, ord_dead_false: false },
      notes: {
        ord_real_901: { s: 'need', t: 'تماس با مشتری انجام شود', u: 10 },
        ord_empty_note: { s: '', t: '   ', u: 11 },
      },
      om: {
        ord_real_901: { ws: 'transit', u: 12 },
        ord_empty_om: { u: 13 },
      },
      edits: { ord_empty_edits: [] },
      pk: {},
      codes: { orderCodes: { ord_real_901: 2001 }, nextOc: 2002 },
    },
    { merge: false }
  );

  crmRepo.importSnapshot(
    {
      crm: { '989121112233': { mmdd: '05/12', full: '1372/05/12' }, '989120000000': { mmdd: '', full: '' } },
      rem: [],
      cx: { '989121112233': { name: 'سارا محمدی', city: 'تهران' }, '989120000001': { name: '', city: '' } },
      om: { ord_empty_crm_om: { u: 55 } },
      cd: { '989120000002': { sourceMask: 0, notes: [], taste: {} } },
      codes: { customers: { '989121112233': 3001 }, orders: {}, nextCustomerCode: 3002, nextOrderCode: 1001 },
      pbxCalls: [],
    },
    { merge: false }
  );

  // گام ۱: پیش‌نمایش باید کاملاً خواندنی باشد و هیچ چیز را پاک نکند
  const preview = await previewSafeDataCleanup({ store, ordersMetaRepo, crmRepo });
  assert.equal(preview.hasCleanableItems, true);
  assert.equal(store.getState().auditLog.length, 165);
  assert.ok(globalThis.localStorage.getItem('hc_extra') !== null);
  assert.equal(preview.before.ordersCount, 2);
  assert.equal(preview.after.ordersCount, 2);
  assert.equal(preview.before.customersCount, 1);
  assert.equal(preview.before.callsCount, 1);

  const reportArchive = preview.reportOnlyItems.find((r) => r.key === 'legacyArchive');
  assert.equal(reportArchive?.risk, 'زیاد');
  assert.equal(reportArchive?.count, 1);

  // گام ۲: اجرای پاک‌سازی پس از تأیید — ابتدا پشتیبان کامل می‌گیرد
  let downloadedBackupCalled = false;
  const result = await commitSafeDataCleanup(
    { store, ordersMetaRepo, crmRepo },
    {
      downloadBackup: true,
      exportBackupFn: () => {
        downloadedBackupCalled = true;
      },
    }
  );
  assert.equal(result.ok, true);
  assert.equal(result.backupKey, PRE_CLEANUP_SNAPSHOT_KEY);
  assert.equal(downloadedBackupCalled, true);
  assert.ok(result.totalRemoved > 0);
  assert.ok(result.totalFreedBytes > 0);

  // بررسی ذخیره شدن اسنپ‌شات برگشت
  const snapsAfter = await store.listSnapshots();
  assert.ok(snapsAfter.some((s) => s.key === PRE_CLEANUP_SNAPSHOT_KEY));

  // موارد کم‌ریسک پاک شده‌اند
  assert.ok(store.getState().auditLog.length <= 100);
  assert.equal(globalThis.localStorage.getItem('hc_extra'), null);
  assert.equal(globalThis.localStorage.getItem('hc_ships'), null);
  assert.equal(globalThis.localStorage.getItem('hc_log'), null);
  assert.equal(globalThis.localStorage.getItem('hc_tpl'), null);
  assert.equal(globalThis.localStorage.getItem('emperor_tpl_v4'), null);
  assert.equal(ordersMetaRepo.inspectLowRiskBloat(store.getState().orders).totalCount, 0);
  assert.equal(crmRepo.inspectLowRiskBloat().totalCount, 0);
  assert.deepEqual(store.getState().lists.sellers, ['فرشته']);
  assert.deepEqual(store.getState().lists.colors, ['مشکی', 'عسلی']);
  assert.deepEqual(store.getState().orders.find((o) => o.id === 'ord_real_901')?.tags, ['بیعانه']);

  // داده‌های واقعی مشتری، سفارش، بایگانی، تماس، یادداشت و legacyArchive ۱۰۰٪ دست‌نخورده‌اند
  assert.equal(store.getState().orders.length, 2);
  assert.equal(store.getState().customers.length, 1);
  assert.equal(store.getState().calls.length, 1);
  assert.ok(store.getState().legacyArchive?.buckets?.tpl);
  assert.equal(ordersMetaRepo.isFlagged('ord_real_901'), true);
  assert.equal(ordersMetaRepo.getNote('ord_real_901').t, 'تماس با مشتری انجام شود');
  assert.equal(crmRepo.getData().crm['989121112233']?.mmdd, '05/12');
  assert.equal(crmRepo.getData().cx['989121112233']?.name, 'سارا محمدی');

  // گام ۳: بازگشت کامل به قبل از پاک‌سازی
  const rolledBack = await rollbackSafeDataCleanup({ store, crmRepo, ordersMetaRepo });
  assert.equal(rolledBack, true);
  assert.equal(store.getState().orders.length, 2);
  assert.equal(ordersMetaRepo.getNote('ord_real_901').t, 'تماس با مشتری انجام شود');
});

test('۳. سرور: حذف تکراری پشتیبان با SHA-256، پاک‌سازی ۳۰ روزه، حذف tmp سرگردان و RBAC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-retention-'));
  const backupsDir = path.join(tmpDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  // ایجاد ۲ فایل پشتیبان قدیمی‌تر از ۳۵ روز و ۱ فایل tmp قدیمی‌تر از ۲ ساعت
  const oldMs = Date.now() - 35 * 86_400_000;
  const oldBackup1 = path.join(backupsDir, 'backup_2025-01-01T10-00-00_rev1.json');
  const oldAuto1 = path.join(backupsDir, 'auto_2025-01-02.json');
  const staleTmp = path.join(backupsDir, 'backup_crash.json.tmp.999');
  fs.writeFileSync(
    oldBackup1,
    JSON.stringify({ createdAt: oldMs, db: { rev: 1, publicPart: { orders: [{ id: 'old_ord_1' }] } } }),
    'utf8'
  );
  fs.writeFileSync(oldAuto1, JSON.stringify({ rev: 1 }), 'utf8');
  fs.writeFileSync(staleTmp, 'partial', 'utf8');
  fs.utimesSync(oldBackup1, new Date(oldMs), new Date(oldMs));
  fs.utimesSync(oldAuto1, new Date(oldMs), new Date(oldMs));
  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
  fs.utimesSync(staleTmp, twoHoursAgo, twoHoursAgo);

  const port = 34000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_PASSWORD: 'AdminRetention!123',
      STAFF_PASSWORD: 'StaffRetention!123',
      BACKUP_RETENTION_DAYS: '30',
    },
    stdio: 'pipe',
  });

  try {
    await waitForServer(port);

    // روی startup: فایل tmp سرگردان پاک شده و از ۲ پشتیبان منقضی دقیقاً ۱ مورد جدیدتر به‌عنوان آخرین نسخه امن حفظ شده است
    assert.equal(fs.existsSync(staleTmp), false, 'stale .tmp. file should be cleaned on startup');
    const remainingAtStart = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.json'));
    assert.equal(remainingAtStart.length, 1, 'must always keep at least 1 newest backup even if all are old');

    const adminLogin = await httpReq(port, 'POST', '/api/v1/auth/login', {
      email: 'admin@emperor.local',
      password: 'AdminRetention!123',
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const staffLogin = await httpReq(port, 'POST', '/api/v1/auth/login', {
      email: 'staff@emperor.local',
      password: 'StaffRetention!123',
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.json.accessToken;

    // RBAC: همکار مجاز به پاک‌سازی پشتیبان‌های سرور نیست
    const staffClean = await httpReq(port, 'POST', '/api/v1/backups/cleanup', {}, staffToken);
    assert.equal(staffClean.status, 403);

    // اولین POST /api/v1/backups یک فایل تازه می‌سازد (و فایل منقضی قبلی همزمان پاک می‌شود)
    const bk1 = await httpReq(port, 'POST', '/api/v1/backups', {}, adminToken);
    assert.equal(bk1.status, 201);
    assert.equal(bk1.json.deduplicated, false);

    // دومین POST /api/v1/backups بدون تغییر داده نباید فایل تکراری بسازد
    const bk2 = await httpReq(port, 'POST', '/api/v1/backups', {}, adminToken);
    assert.equal(bk2.status, 201);
    assert.equal(bk2.json.deduplicated, true);
    assert.equal(bk2.json.file, bk1.json.file);

    const filesAfterDedup = fs.readdirSync(backupsDir).filter((f) => f.startsWith('backup_'));
    assert.equal(filesAfterDedup.length, 1, 'duplicate consecutive backup must not create extra file');

    // ساخت یک فایل منقضی جدید و فراخوانی POST /api/v1/backups/cleanup توسط مدیر
    const oldExtra = path.join(backupsDir, 'backup_2024-05-05T00-00-00_rev0.json');
    fs.writeFileSync(oldExtra, JSON.stringify({ createdAt: oldMs, db: { rev: 0 } }), 'utf8');
    fs.utimesSync(oldExtra, new Date(oldMs), new Date(oldMs));

    const adminClean = await httpReq(port, 'POST', '/api/v1/backups/cleanup', {}, adminToken);
    assert.equal(adminClean.status, 200);
    assert.equal(adminClean.json.ok, true);
    assert.equal(adminClean.json.removedCount, 1);
    assert.equal(fs.existsSync(oldExtra), false);
    assert.ok(adminClean.json.keptCount >= 1);

    // بررسی فیلد retentionDays در GET /api/v1/backups
    const listRes = await httpReq(port, 'GET', '/api/v1/backups', null, adminToken);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.retentionDays, 30);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
