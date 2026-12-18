import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');

function walkStaticImportGraph(entryFile) {
  const visited = new Set();
  const queue = [path.resolve(entryFile)];
  const staticImportRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(staticImportRe)) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      if (fs.existsSync(target)) queue.push(target);
    }
  }

  let totalBytes = 0;
  for (const f of visited) totalBytes += fs.statSync(f).size;
  return { files: Array.from(visited), totalBytes };
}

function createFakeIndexedDb({ failWrites = false } = {}) {
  const stores = new Map([
    ['snapshots', new Map()],
    ['kv', new Map()],
  ]);
  let writeCount = 0;

  const makeDb = () => ({
    objectStoreNames: {
      contains: (name) => stores.has(name),
    },
    createObjectStore: (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    transaction: (storeName) => {
      const map = stores.get(storeName);
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: () => ({
          put: (record) => {
            writeCount += 1;
            queueMicrotask(() => {
              if (failWrites) {
                tx.error = new Error('Simulated QuotaExceededError');
                tx.onerror?.();
              } else {
                map.set(record.key, record);
                tx.oncomplete?.();
              }
            });
          },
          get: (key) => {
            const req = { result: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              req.result = map.get(key) || null;
              req.onsuccess?.();
            });
            return req;
          },
          getAll: () => {
            const req = { result: [], onsuccess: null, onerror: null };
            queueMicrotask(() => {
              req.result = Array.from(map.values());
              req.onsuccess?.();
            });
            return req;
          },
        }),
      };
      return tx;
    },
  });

  return {
    stores,
    getWriteCount: () => writeCount,
    api: {
      open: () => {
        const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = makeDb();
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}

function createFakeLocalStorage({ failSet = false } = {}) {
  const data = new Map();
  return {
    data,
    api: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => {
        if (failSet) throw new Error('Simulated localStorage QuotaExceededError');
        data.set(k, String(v));
      },
      removeItem: (k) => data.delete(k),
      clear: () => data.clear(),
    },
  };
}

async function startTempServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-perf-sync-'));
  const port = 34000 + Math.floor(Math.random() * 10000);
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'AdminPassword123!',
    STAFF_EMAIL: 'staff@test.local',
    STAFF_PASSWORD: 'StaffPassword123!',
  };
  const proc = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/v1/health`);
      if (r.ok) break;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    baseUrl,
    stop: () => {
      proc.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function loginAs(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.accessToken;
}

test('Static startup graph: app.js & backendAdapter.js lazy-load all pages, modals, heavy engines, and pdfjs', () => {
  const appPath = path.join(WEB_DIR, 'src', 'app.js');
  const appSrc = fs.readFileSync(appPath, 'utf8');
  const adapterSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'services', 'backendAdapter.js'), 'utf8');

  // Dynamic import() for all 9 pages
  for (const page of ['today', 'orders', 'packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'tools']) {
    assert.ok(appSrc.includes(`import('./modules/${page}.js')`), `app.js must dynamically import ${page}.js`);
    assert.equal(
      new RegExp(`^\\s*import\\s+[\\s\\S]*?from\\s+['"]\\.\\/modules\\/${page}\\.js['"]`, 'm').test(appSrc),
      false,
      `app.js must NOT statically import ${page}.js`
    );
  }

  // Heavy engines & pdfjs must NOT be in static startup graph
  const graph = walkStaticImportGraph(appPath);
  const relFiles = graph.files.map((f) => path.relative(WEB_DIR, f).replace(/\\/g, '/'));
  for (const forbidden of [
    'src/modules/orders.js',
    'src/modules/accounting.js',
    'src/modules/tools.js',
    'src/modules/crm.js',
    'src/modules/customers.js',
    'src/modules/parcels.js',
    'src/core/ordersEngine.js',
    'src/core/accountingEngine.js',
    'src/core/crmEngine.js',
    'src/services/pdfReceiptService.js',
    'vendor/pdfjs/pdf.min.js',
  ]) {
    assert.equal(relFiles.includes(forbidden), false, `Startup static graph must not contain ${forbidden}`);
  }

  // backendAdapter must NOT statically import heavy engines
  assert.equal(adapterSrc.includes("from '../core/ordersEngine.js'"), false);
  assert.equal(adapterSrc.includes("from '../core/accountingEngine.js'"), false);
  assert.equal(adapterSrc.includes("from '../core/crmEngine.js'"), false);

  // Initial static JS graph is slim (< 185 KB؛ سقف از ۱۸۰ به ۱۸۵ رفت چون تنظیمات تم به store/app اضافه شد؛ موتور تم خودش تنبل است)
  assert.ok(graph.totalBytes < 185_000, `Expected startup static JS < 185KB, got ${graph.totalBytes} bytes`);
});

test('AppStore: debounced IndexedDB writes under emperor_leather_big, one-time localStorage migration, and visible Persian error reporting', async () => {
  const { AppStore, STORAGE_KEY, LIVE_STATE_KV_KEY, PERSIST_DEBOUNCE_MS } = await import('../web/src/core/store.js');
  assert.equal(LIVE_STATE_KV_KEY, 'emperor_leather_big');
  assert.equal(PERSIST_DEBOUNCE_MS, 400);

  const prevIdb = globalThis.indexedDB;
  const prevLs = globalThis.localStorage;

  try {
    // 1) Coalescing debounced writes into IndexedDB
    const fakeIdb = createFakeIndexedDb();
    const fakeLs = createFakeLocalStorage();
    globalThis.indexedDB = fakeIdb.api;
    globalThis.localStorage = fakeLs.api;

    const s1 = new AppStore({ debounceMs: 50, autoHydrate: false });
    for (let i = 0; i < 8; i++) {
      s1.update((st) => {
        st.orders.push({ id: `ord_perf_${i}`, code: 2000 + i, customerName: 'تست', amount: 1000, updatedAt: Date.now() });
      }, '', ['orders']);
    }
    // Debounced: zero immediate writes
    assert.equal(fakeIdb.getWriteCount(), 0);
    await new Promise((r) => setTimeout(r, 90));
    await s1.flushPersistence();
    assert.equal(fakeIdb.getWriteCount(), 1, '8 rapid updates must coalesce into 1 IndexedDB write');
    assert.ok(fakeIdb.stores.get('kv').has('emperor_leather_big'));
    assert.equal(fakeLs.data.has(STORAGE_KEY), false, 'Legacy bulky localStorage key should not be written when IDB succeeds');
    assert.deepEqual(s1.getDirtySections().includes('orders'), true);

    // 2) One-time migration from localStorage keeps whichever has newer updatedAt
    const legacyStateNewer = {
      schemaVersion: 5,
      rev: 9,
      updatedAt: Date.now() + 50_000,
      orders: [{ id: 'ord_legacy_new', code: 3001, customerName: 'مشتری لوکال جدیدتر', amount: 500000 }],
      customers: [],
      calls: [],
    };
    fakeLs.api.setItem(STORAGE_KEY, JSON.stringify(legacyStateNewer));

    const s2 = new AppStore({ debounceMs: 50, autoHydrate: false });
    await s2.hydrateFromIndexedDb();
    assert.ok(s2.getState().orders.some((o) => o.id === 'ord_legacy_new'), 'Newer localStorage state must win during migration');
    assert.equal(fakeLs.data.has(STORAGE_KEY), false, 'Legacy localStorage key must be cleared after one-time migration to IDB');
    const migratedPayload = JSON.parse(fakeIdb.stores.get('kv').get('emperor_leather_big').payload);
    assert.ok(migratedPayload.orders.some((o) => o.id === 'ord_legacy_new'));

    // 3) Failure reporting: NEVER fail silently when both IDB & localStorage fail
    const failingIdb = createFakeIndexedDb({ failWrites: true });
    const failingLs = createFakeLocalStorage({ failSet: true });
    globalThis.indexedDB = failingIdb.api;
    globalThis.localStorage = failingLs.api;

    const errors = [];
    const s3 = new AppStore({ debounceMs: 20, autoHydrate: false });
    s3.onPersistError((msg) => errors.push(msg));
    s3.update((st) => {
      st.orders.push({ id: 'ord_fail', code: 4001, customerName: 'خطا', amount: 100 });
    });
    const ok = await s3.flushPersistence();
    assert.equal(ok, false);
    assert.ok(errors.length >= 1, 'Storage failure must notify error listener');
    assert.ok(errors[0].includes('خطا در ذخیره'), `Expected Persian error message, got: ${errors[0]}`);
  } finally {
    globalThis.indexedDB = prevIdb;
    globalThis.localStorage = prevLs;
  }
});

test('Server sync API: per-section lazy pull, sinceRev short-circuit, RBAC gating, delta push without archiving untouched orders, 409 conflict & gzip', async () => {
  const srv = await startTempServer();
  try {
    const adminToken = await loginAs(srv.baseUrl, 'admin@test.local', 'AdminPassword123!');
    const staffToken = await loginAs(srv.baseUrl, 'staff@test.local', 'StaffPassword123!');

    // Seed initial snapshot
    const initPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: {
          orders: [
            { id: 'ord_a', code: 1001, customerName: 'علی', amount: 100000, updatedAt: 1000 },
            { id: 'ord_b', code: 1002, customerName: 'زهرا', amount: 200000, updatedAt: 2000 },
          ],
          parcels: [{ id: 'prc_a', barcode: '123456', updatedAt: 1500 }],
        },
        privatePart: {
          customers: [{ id: 'cus_a', name: 'علی', phone: '09121112233', updatedAt: 1000 }],
          calls: [{ id: 'call_a', customerName: 'علی', phone: '09121112233', updatedAt: 1200 }],
          expenses: [{ id: 'exp_a', amount: 500000, note: 'محرمانه مالی', updatedAt: 1300 }],
          accData: { accounts: [{ id: 'acc_a', name: 'بانک محرمانه', balance: 99000000 }] },
        },
      }),
    });
    assert.equal(initPut.status, 200);
    const initJson = await initPut.json();
    assert.equal(initJson.rev, 2);

    // 1) sinceRev unchanged short-circuit
    const unchangedRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot?sinceRev=2`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(unchangedRes.status, 200);
    const unchangedJson = await unchangedRes.json();
    assert.equal(unchangedJson.unchanged, true);
    assert.equal(unchangedJson.rev, 2);
    assert.equal(unchangedJson.publicPart, undefined);

    // 2) Per-section pull returns only requested section
    const ordOnlyRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot?sections=orders`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(ordOnlyRes.status, 200);
    const ordOnly = await ordOnlyRes.json();
    assert.equal(ordOnly.partial, true);
    assert.equal(ordOnly.publicPart.orders.length, 2);
    assert.equal(ordOnly.publicPart.parcels, undefined);
    assert.deepEqual(ordOnly.privatePart, {});

    // 3) RBAC check: staff requesting restricted financial sections (accData, expenses) never receives them
    const staffRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot?sections=orders,customers,calls,accData,expenses`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffRes.status, 200);
    const staffJson = await staffRes.json();
    assert.equal(staffJson.publicPart.orders.length, 2);
    assert.equal(staffJson.privatePart.customers.length, 1);
    assert.equal(staffJson.privatePart.calls.length, 1);
    assert.equal(staffJson.privatePart.accData, undefined, 'Staff must NEVER receive accData even when requested explicitly');
    assert.equal(staffJson.privatePart.expenses, undefined, 'Staff must NEVER receive expenses even when requested explicitly');

    // 4) Delta push adds/updates 1 order without archiving untouched orders & supports gzip
    const deltaBody = JSON.stringify({
      delta: true,
      expectedRev: 2,
      publicPart: {
        orders: [{ id: 'ord_c', code: 1003, customerName: 'رضا', amount: 350000, updatedAt: 3000 }],
      },
      privatePart: {},
    });
    const gzDelta = zlib.gzipSync(Buffer.from(deltaBody, 'utf8'));
    const deltaPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        Authorization: `Bearer ${adminToken}`,
      },
      body: gzDelta,
    });
    assert.equal(deltaPut.status, 200);
    const deltaPutJson = await deltaPut.json();
    assert.equal(deltaPutJson.rev, 3);
    assert.equal(deltaPutJson.delta, true);

    // Verify all 3 orders exist and untouched orders were NOT archived
    const verifyRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot?sections=orders,customers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.publicPart.orders.length, 3);
    const ordA = verifyJson.publicPart.orders.find((o) => o.id === 'ord_a');
    assert.ok(ordA && !ordA.archived, 'Delta push must keep untouched orders active (not archived)');
    assert.equal(verifyJson.privatePart.customers.length, 1, 'Untouched private sections must stay intact on delta push');

    // 5) Stale expectedRev on delta push still returns 409 Conflict
    const conflictRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        delta: true,
        expectedRev: 2,
        publicPart: { orders: [{ id: 'ord_d', code: 1004, updatedAt: 4000 }] },
      }),
    });
    assert.equal(conflictRes.status, 409);
  } finally {
    srv.stop();
  }
});

test('Long lists & tab analytics: debounced search, pagination, and lazy sub-tab computation in orders/customers/crm', () => {
  const ordersSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'modules', 'orders.js'), 'utf8');
  const customersSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'modules', 'customers.js'), 'utf8');
  const crmSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'modules', 'crm.js'), 'utf8');

  // orders.js: PAGE_SIZE=40 + debounced #q search
  assert.ok(ordersSrc.includes('const PAGE_SIZE = 40;'));
  assert.ok(ordersSrc.includes('clearTimeout(ordersSearchTimer)'));

  // customers.js & contacts.js: call analytics gated inside stats tabs only, no static supabaseSyncModal import
  const contactsSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'modules', 'contacts.js'), 'utf8');
  assert.ok(contactsSrc.includes("if (activeTab === 'stats' || activeTab === 'sales_impact' || activeTab === 'calls_stats')"));
  assert.equal(customersSrc.includes("from './supabaseSyncModal.js'"), false);
  assert.equal(contactsSrc.includes("from './supabaseSyncModal.js'"), false);

  // crm.js + contacts.js: lazy analytics per tab, pagination limits + Load More buttons, debounced cards search
  assert.ok(contactsSrc.includes("activeTab === 'stats' || activeTab === 'sales_impact'"));
  assert.ok(contactsSrc.includes('crm-queue-more'));
  assert.ok(contactsSrc.includes('crm-calls-more'));
  assert.ok(crmSrc.includes('id="crm-cards-more"'));
  assert.ok(crmSrc.includes('clearTimeout(crmCardsSearchTimer)'));
});

test('Server response cache isolates admin vs staff roles, invalidates immediately on PUT, and supports sinceUpdatedAt delta pull', async () => {
  const srv = await startTempServer();
  try {
    const adminToken = await loginAs(srv.baseUrl, 'admin@test.local', 'AdminPassword123!');
    const staffToken = await loginAs(srv.baseUrl, 'staff@test.local', 'StaffPassword123!');

    const baseTs = 1_700_000_000_000;
    const seedRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: {
          orders: [
            { id: 'ord_1', code: 1, customerName: 'مشتری اول', amount: 100000, updatedAt: baseTs },
            { id: 'ord_2', code: 2, customerName: 'مشتری دوم', amount: 200000, updatedAt: baseTs + 1000 },
          ],
        },
        privatePart: {
          customers: [{ id: 'cus_secret', name: 'اطلاعات خصوصی', phone: '09120000001', updatedAt: baseTs }],
          expenses: [{ id: 'exp_secret', amount: 12000000, note: 'هزینه محرمانه', updatedAt: baseTs }],
          accData: { accounts: [{ id: 'acc_secret', name: 'حساب مخفی', balance: 88000000 }] },
        },
      }),
    });
    assert.equal(seedRes.status, 200);

    // Warm admin cache with full snapshot + gzip
    const adminGet1 = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'Accept-Encoding': 'gzip' },
    });
    assert.equal(adminGet1.status, 200);
    const adminData1 = await adminGet1.json();
    assert.equal(adminData1.privatePart.customers.length, 1);
    assert.equal(adminData1.privatePart.expenses.length, 1);

    // Staff requesting the exact same URL immediately after admin must NEVER receive cached admin financial privatePart
    const staffGet = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${staffToken}`, 'Accept-Encoding': 'gzip' },
    });
    assert.equal(staffGet.status, 200);
    const staffData = await staffGet.json();
    assert.equal(staffData.publicPart.orders.length, 2);
    assert.equal(staffData.privatePart.expenses, undefined, 'Cached admin snapshot must NEVER leak expenses to staff');
    assert.equal(staffData.privatePart.accData, undefined, 'Cached admin snapshot must NEVER leak accData to staff');

    // Delta PUT updates only 1 order; cache must invalidate immediately
    const deltaTs = baseTs + 60_000;
    const deltaPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        delta: true,
        expectedRev: 2,
        publicPart: {
          orders: [{ id: 'ord_3', code: 3, customerName: 'مشتری سوم', amount: 300000, updatedAt: deltaTs }],
        },
      }),
    });
    assert.equal(deltaPut.status, 200);

    // Pulling with sinceUpdatedAt returns ONLY the newly changed order (1 item, not all 3)
    const deltaGet = await fetch(
      `${srv.baseUrl}/api/v1/sync/snapshot?sections=orders&sinceUpdatedAt=${deltaTs - 5000}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(deltaGet.status, 200);
    const deltaJson = await deltaGet.json();
    assert.equal(deltaJson.rev, 3);
    assert.equal(deltaJson.publicPart.orders.length, 1);
    assert.equal(deltaJson.publicPart.orders[0].id, 'ord_3');

    // Full pull after PUT reflects updated rev=3 (cache invalidated)
    const adminGet2 = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const adminData2 = await adminGet2.json();
    assert.equal(adminData2.rev, 3);
    assert.equal(adminData2.publicPart.orders.length, 3);
  } finally {
    srv.stop();
  }
});

test('Client DockerRestAdapter sends sinceUpdatedAt on repeat pulls and avoids dirtying all sections on incoming delta', async () => {
  const prevLs = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const fakeLs = createFakeLocalStorage();
  globalThis.localStorage = fakeLs.api;

  try {
    const { DockerRestAdapter } = await import('../web/src/services/backendAdapter.js');
    const { sessionStore } = await import('../web/src/core/security.js');
    const { store } = await import('../web/src/core/store.js');

    sessionStore.set({
      accessToken: 'tok_delta_test',
      user: { email: 'admin@test.local', name: 'مدیر', role: 'admin' },
      expiresIn: 3600,
    });

    const requestedUrls = [];
    let callNum = 0;
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      callNum += 1;
      const body =
        callNum === 1
          ? {
              rev: 10,
              updatedAt: 1_700_000_010_000,
              partial: true,
              publicPart: {
                orders: [{ id: 'ord_init', code: 501, customerName: 'اولیه', amount: 100000, updatedAt: 1_700_000_010_000 }],
              },
              privatePart: {},
            }
          : {
              rev: 11,
              updatedAt: 1_700_000_090_000,
              partial: true,
              publicPart: {
                orders: [{ id: 'ord_delta', code: 502, customerName: 'دلتا', amount: 200000, updatedAt: 1_700_000_090_000 }],
              },
              privatePart: {},
            };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      };
    };

    const adapter = new DockerRestAdapter('http://delta-test.local/api/v1');

    // 1st pull for orders (initial): no sinceUpdatedAt yet
    const r1 = await adapter.pullSection('orders');
    assert.equal(r1.ok, true);
    assert.equal(requestedUrls[0].includes('sinceUpdatedAt='), false);

    // Clear dirty sections to verify incoming delta pull does NOT mark '*' dirty
    store.clearDirtySections();

    // 2nd pull for orders: MUST include sinceUpdatedAt so server returns tiny delta
    const r2 = await adapter.pullSection('orders');
    assert.equal(r2.ok, true);
    assert.ok(requestedUrls[1].includes('sinceUpdatedAt='), `Expected sinceUpdatedAt in 2nd pull URL, got ${requestedUrls[1]}`);
    assert.ok(requestedUrls[1].includes('sinceRev=10'), `Expected sinceRev=10 in 2nd pull URL, got ${requestedUrls[1]}`);

    // Incoming server pull must NOT mark '*' or 'orders' dirty for re-push
    const dirty = store.getDirtySections();
    assert.equal(dirty.includes('*'), false, 'Incoming sync pull must never mark wildcard * dirty');
    assert.equal(dirty.includes('orders'), false, 'Incoming sync pull must not re-mark pulled section dirty');

    sessionStore.clear();
  } finally {
    globalThis.localStorage = prevLs;
    globalThis.fetch = prevFetch;
  }
});
