import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { mergeById, DockerRestAdapter } from '../web/src/services/backendAdapter.js';
import {
  mergeCustomersWithReport,
  mergeCustomersByIdentity,
  planCustomersForConflictRetry,
  rememberServerCustomers,
  getKnownServerCustomers,
  _clearKnownServerCustomersForTest,
} from '../web/src/services/customerSyncDedupe.js';
import { validCustomerCode, normalizeName, toCanonicalPhone, resolveOrderCustomer } from '../web/src/core/customerIdentity.js';
import { store } from '../web/src/core/store.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const deletedKeys = [];
  return {
    map,
    deletedKeys,
    getItem(k) {
      return map.has(String(k)) ? map.get(String(k)) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      deletedKeys.push(String(k));
      map.delete(String(k));
    },
    clear() {
      deletedKeys.push('*CLEAR*');
      map.clear();
    },
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
  };
}

function serverMergeRowsByIdDelta(prevArr = [], incArr = []) {
  const map = new Map();
  for (const row of prevArr) if (row && row.id) map.set(row.id, structuredClone(row));
  for (const row of incArr) {
    if (!row || !row.id) continue;
    const prev = map.get(row.id);
    if (!prev) {
      map.set(row.id, structuredClone(row));
    } else {
      map.set(row.id, { ...prev, ...structuredClone(row) });
    }
  }
  return Array.from(map.values());
}

function ackFor(accepted = [], conflicted = [], rejected = []) {
  return {
    acceptedIds: accepted,
    conflictedIds: conflicted,
    rejectedIds: rejected,
    acceptedCount: accepted.length,
    conflictedCount: conflicted.length,
    rejectedCount: rejected.length,
  };
}

test('T1 (F-01): same code + different name/phone produces code_collision and keeps both rows without merge/drop', () => {
  const remote = [{ id: 'c_srv_1', code: 1001, name: 'مشتری تست الف', phone: '09000000001', updatedAt: 100 }];
  const local = [{ id: 'c_loc_1', code: 1001, name: 'مشتری تست ب', phone: '09000000002', updatedAt: 200 }];

  const { customers, conflicts } = mergeCustomersWithReport(local, remote);
  assert.equal(customers.length, 2);
  assert.deepEqual(customers.map((c) => c.id).sort(), ['c_loc_1', 'c_srv_1']);
  assert.equal(customers.find((c) => c.id === 'c_srv_1').code, 1001);
  assert.equal(customers.find((c) => c.id === 'c_loc_1').code, 1001);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].reason, 'code_collision');
});

test('T2 (F-01): same phone + different name remain two independent identities without conflict or merge', () => {
  const remote = [{ id: 'c_srv_p1', code: 1001, name: 'مشتری تست الف', phone: '09000000001', updatedAt: 100 }];
  const local = [{ id: 'c_loc_p2', code: 1002, name: 'مشتری تست ب', phone: '09000000001', updatedAt: 100 }];

  const { customers, conflicts } = mergeCustomersWithReport(local, remote);
  assert.equal(customers.length, 2);
  assert.equal(conflicts.length, 0);
});

test('T3 (F-01/F-02): same name+phone + different id produces candidate_conflict without changing id or code', () => {
  const remote = [{ id: 'c_srv_1', code: 1001, name: 'مشتري تست یک', phone: '+989000000001', updatedAt: 100 }];
  const local = [{ id: 'c_loc_1', code: 0, name: 'مشتری\u200cتست یک', phone: '09000000001', updatedAt: 150 }];

  const { customers, conflicts } = mergeCustomersWithReport(local, remote);
  assert.equal(customers.length, 2);
  const s = customers.find((c) => c.id === 'c_srv_1');
  const l = customers.find((c) => c.id === 'c_loc_1');
  assert.equal(s.code, 1001);
  assert.equal(l.code, 0);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].reason, 'candidate_conflict');
});

test('T4 & T5 (F-02): same name+phone + different code keeps both codes unchanged and legacy order still resolves', () => {
  const remote = [{ id: 'c_srv_1001', code: 1001, name: 'مشتری تست پنج', phone: '09000000005', updatedAt: 100 }];
  const local = [{ id: 'c_loc_2002', code: 2002, name: 'مشتری تست پنج', phone: '09000000005', updatedAt: 200 }];

  const { customers, conflicts } = mergeCustomersWithReport(local, remote);
  assert.equal(customers.length, 2);
  assert.equal(customers.find((c) => c.id === 'c_srv_1001').code, 1001);
  assert.equal(customers.find((c) => c.id === 'c_loc_2002').code, 2002);
  assert.equal(conflicts[0].reason, 'candidate_conflict');

  const resolved = resolveOrderCustomer({ customerCode: 2002, phone: '09000000005' }, customers);
  assert.equal(resolved.conflict, null);
  assert.equal(resolved.customer?.id, 'c_loc_2002');
});

test('T6 (F-05): mergeCustomersByIdentity(local, []) preserves local array identically without dedupe or dropping', () => {
  const local = [
    { id: 'c_1', code: 1001, name: 'تست الف', phone: '09000000001' },
    { id: 'c_1', code: 1001, name: 'تست الف', phone: '09000000001' },
    { id: '', code: 0, name: 'بدون شناسه', phone: '' },
  ];
  const merged = mergeCustomersByIdentity(local, []);
  assert.deepEqual(merged, local);
});

test('F-01 validation: missing id rows and internal duplicate ids are preserved and reported as conflicts', () => {
  const remote = [
    { id: 'c_srv_1', code: 1001, name: 'مشتری یک', phone: '09000000001' },
    { id: 'c_srv_1', code: 1001, name: 'مشتری یک تکراری', phone: '09000000001' },
  ];
  const local = [
    { code: 1009, name: 'مشتری بدون آیدی', phone: '09000000009' },
  ];
  const { customers, conflicts } = mergeCustomersWithReport(local, remote);
  assert.equal(customers.length, 3);
  assert.deepEqual(conflicts.map((c) => c.reason).sort(), ['internal_duplicate_id', 'missing_id']);
});

test('mergeById only merges exact same id and never remaps different ids by code or phone+name', () => {
  const merged = mergeById(
    [{ id: 'c_loc', code: 1001, name: 'الف', phone: '09000000001', updatedAt: 10 }],
    [{ id: 'c_srv', code: 1001, name: 'ب', phone: '09000000002', updatedAt: 20 }]
  );
  assert.equal(merged.length, 2);
});

test('T14 (F-06): canonical validCustomerCode normalizes Persian, Arabic, Latin digits and rejects invalid inputs', () => {
  assert.equal(validCustomerCode('۱۰۰۱'), 1001);
  assert.equal(validCustomerCode('١٠٠١'), 1001);
  assert.equal(validCustomerCode(' 1001 '), 1001);
  assert.equal(validCustomerCode(1001), 1001);
  assert.equal(validCustomerCode('1000'), 0);
  assert.equal(validCustomerCode('0'), 0);
  assert.equal(validCustomerCode(''), 0);
  assert.equal(validCustomerCode(null), 0);
  assert.equal(validCustomerCode('1001.5'), 0);
  assert.equal(validCustomerCode('abc'), 0);
  assert.equal(normalizeName('مشتري\u200cتست ١'), 'مشتری تست 1');
  assert.equal(toCanonicalPhone('+98 900 000 0001'), '989000000001');
  assert.equal(toCanonicalPhone('00989000000001'), '989000000001');
});

test('T8 & T9 (F-03): planCustomersForConflictRetry sends edited/newer same-id rows and skips unchanged/stale rows', () => {
  const srvRows = [
    { id: 'c_unchanged', code: 1001, name: 'تست یک', phone: '09000000001', city: 'تهران', updatedAt: 500 },
    { id: 'c_newer_ts', code: 1002, name: 'تست دو', phone: '09000000002', city: 'تهران', updatedAt: 500 },
    { id: 'c_edit_no_ts', code: 1003, name: 'تست سه', phone: '09000000003', city: 'تهران' },
    { id: 'c_stale_same', code: 1004, name: 'تست چهار', phone: '09000000004', city: 'مشهد', updatedAt: 800 },
  ];
  _clearKnownServerCustomersForTest();
  const base = 'https://retry-plan.example.test/api/v1';
  rememberServerCustomers(base, srvRows);
  const known = getKnownServerCustomers(base);

  const localRows = [
    { id: 'c_unchanged', code: 1001, name: 'تست یک', phone: '09000000001', city: 'تهران', updatedAt: 500 },
    { id: 'c_newer_ts', code: 1002, name: 'تست دو', phone: '09000000002', city: 'شیراز', updatedAt: 700 },
    { id: 'c_edit_no_ts', code: 1003, name: 'تست سه', phone: '09000000003', city: 'تبریز' },
    { id: 'c_stale_same', code: 1004, name: 'تست چهار', phone: '09000000004', city: 'مشهد', updatedAt: 300 },
    { id: 'c_new_1', code: 1005, name: 'تست پنج', phone: '09000000005', city: 'رشت', updatedAt: 900 },
  ];

  const { toSend, skippedStaleIds } = planCustomersForConflictRetry(localRows, known);
  assert.deepEqual(toSend.map((c) => c.id), ['c_newer_ts', 'c_edit_no_ts', 'c_new_1']);
  assert.deepEqual(skippedStaleIds, ['c_unchanged', 'c_stale_same']);
  _clearKnownServerCustomersForTest();
});

test('T7 (F-05): partial, omitted, and empty customers snapshots leave local customers untouched', async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevCustomers = structuredClone(store.getState().customers || []);
  globalThis.localStorage = createMemoryStorage();
  _clearKnownServerCustomersForTest();
  const baseUrl = 'https://partial.example.test/api/v1';
  let mode = 'partial';

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Map(),
    text: async () => JSON.stringify(
      mode === 'partial'
        ? { rev: 2, updatedAt: 2000, partial: true, sections: ['orders'], publicPart: { orders: [] }, privatePart: {} }
        : { rev: 3, updatedAt: 3000, delta: false, partial: false, publicPart: { orders: [] }, privatePart: { customers: [] } }
    ),
  });

  try {
    store.update((s) => {
      s.customers = [{ id: 'c_keep', code: 1001, name: 'مشتری محفوظ', phone: '09000000001' }];
    }, '', ['customers']);

    const adapter = new DockerRestAdapter(baseUrl);
    await adapter.pullSection(['orders'], { force: true });
    assert.deepEqual(store.getState().customers.map((c) => c.id), ['c_keep']);

    mode = 'empty_full';
    await adapter.pull({ forceFull: true });
    assert.deepEqual(store.getState().customers.map((c) => c.id), ['c_keep']);
  } finally {
    store.update((s) => { s.customers = prevCustomers; }, '', ['customers']);
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    _clearKnownServerCustomersForTest();
  }
});

test('T8, T9, T10, T11, T13 (F-03/F-04): 409 -> pull -> push preserves both sides, keeps dirty on conflict/omitted ack, caches only acceptedIds', async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevCustomers = structuredClone(store.getState().customers || []);
  const storage = createMemoryStorage({ emperor_offline_marker: 'preserve-me' });
  globalThis.localStorage = storage;
  _clearKnownServerCustomersForTest();

  const baseUrl = 'https://sync-f04.example.test/api/v1';
  const serverState = {
    rev: 5,
    updatedAt: 5000,
    publicPart: { schemaVersion: 5, orders: [], parcels: [], linkOrders: [], lists: {}, templates: [] },
    privatePart: {
      customers: [
        { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', city: 'تهران', updatedAt: 1000 },
        { id: 'c_srv_2', code: 1002, name: 'مشتری تست دو', phone: '09000000002', city: 'مشهد', updatedAt: 1000 },
      ],
      calls: [],
      expenses: [],
    },
  };

  const sentPuts = [];
  let forceConflict = true;
  let ackMode = 'partial_conflict'; // 'partial_conflict' | 'omit_ack'

  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const u = String(url);
    const makeRes = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: new Map(), text: async () => JSON.stringify(body) });

    if (method === 'GET' && u.includes('/sync/snapshot')) {
      return makeRes(200, {
        rev: serverState.rev,
        updatedAt: serverState.updatedAt,
        delta: false,
        partial: false,
        publicPart: structuredClone(serverState.publicPart),
        privatePart: structuredClone(serverState.privatePart),
      });
    }
    if (method === 'PUT' && u.includes('/sync/snapshot')) {
      const payload = JSON.parse(String(init.body || '{}'));
      sentPuts.push(payload);
      if (forceConflict) {
        forceConflict = false;
        // Simulate another device adding c_srv_3 before conflict
        serverState.privatePart.customers.push({
          id: 'c_srv_3', code: 1003, name: 'مشتری دستگاه دیگر', phone: '09000000003', city: 'کرج', updatedAt: 1800,
        });
        serverState.rev = 6;
        return makeRes(409, { error: 'conflict', serverRev: serverState.rev });
      }
      const inc = payload.privatePart?.customers || [];
      const accepted = inc.filter((c) => c.id !== 'c_conflicted').map((c) => c.id);
      const conflicted = inc.filter((c) => c.id === 'c_conflicted').map((c) => c.id);
      const toMerge = inc.filter((c) => c.id !== 'c_conflicted');
      serverState.privatePart.customers = payload.delta
        ? serverMergeRowsByIdDelta(serverState.privatePart.customers, toMerge)
        : structuredClone(toMerge);
      serverState.rev += 1;
      serverState.updatedAt += 1000;
      return makeRes(200, {
        rev: serverState.rev,
        updatedAt: serverState.updatedAt,
        ...(ackMode === 'omit_ack' ? {} : { customerSync: ackFor(accepted, conflicted, []) }),
      });
    }
    return makeRes(404, { error: 'not found' });
  };

  try {
    store.update((s) => {
      s.customers = [
        { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', city: 'شیراز', updatedAt: 2000 },
        { id: 'c_srv_2', code: 1002, name: 'مشتری تست دو', phone: '09000000002', city: 'مشهد', updatedAt: 1000 },
        { id: 'c_conflicted', code: 1001, name: 'نام متعارض', phone: '09009999999', updatedAt: 2100 },
      ];
    }, '', ['customers']);

    const adapter = new DockerRestAdapter(baseUrl);
    const r1 = await adapter.push(3);
    assert.equal(r1.ok, true);
    assert.equal(r1.resolvedConflict, true);
    assert.equal(sentPuts[1].delta, true);

    // T8 & T9: retry sent newer edit c_srv_1 and conflict candidate c_conflicted, skipped unchanged c_srv_2 & c_srv_3
    const retryIds = sentPuts[1].privatePart.customers.map((c) => c.id).sort();
    assert.deepEqual(retryIds, ['c_conflicted', 'c_srv_1']);

    // T10: both server-side c_srv_3 and local edit c_srv_1.city='شیراز' preserved
    assert.equal(serverState.privatePart.customers.find((c) => c.id === 'c_srv_1')?.city, 'شیراز');
    assert.ok(serverState.privatePart.customers.find((c) => c.id === 'c_srv_3'));

    // T11 & T13: customers stays dirty because c_conflicted was conflicted, and knownServer cache does NOT include c_conflicted
    assert.ok(store.getDirtySections().includes('customers'));
    const knownAfterConflict = getKnownServerCustomers(baseUrl).map((c) => c.id);
    assert.ok(knownAfterConflict.includes('c_srv_1'));
    assert.ok(!knownAfterConflict.includes('c_conflicted'));

    // T11: omitted customerSync ack MUST also keep customers dirty
    ackMode = 'omit_ack';
    store.update((s) => {
      s.customers = s.customers.filter((c) => c.id !== 'c_conflicted');
    }, '', ['customers']);
    await adapter.push(3);
    assert.ok(store.getDirtySections().includes('customers'));

    // localStorage untouched
    assert.equal(storage.deletedKeys.length, 0);
    assert.equal(storage.getItem('emperor_offline_marker'), 'preserve-me');
  } finally {
    store.update((s) => { s.customers = prevCustomers; }, '', ['customers']);
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    _clearKnownServerCustomersForTest();
  }
});

test('Prompt 0 regression: editing existing customer city reaches server on both delta push and forceFull push', async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevCustomers = structuredClone(store.getState().customers || []);
  globalThis.localStorage = createMemoryStorage();
  _clearKnownServerCustomersForTest();

  const baseUrl = 'https://city-edit.example.test/api/v1';
  const serverState = {
    rev: 1,
    updatedAt: 1000,
    publicPart: { schemaVersion: 5, orders: [], parcels: [], linkOrders: [], lists: {}, templates: [] },
    privatePart: {
      customers: [
        { id: 'c_srv_edit_1', code: 1001, name: 'مشتری تست ویرایش', phone: '09000000011', city: 'تهران' },
        { id: 'c_srv_edit_2', code: 1002, name: 'مشتری تست دوم', phone: '09000000012', city: 'مشهد' },
      ],
      calls: [],
      expenses: [],
    },
  };

  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const makeRes = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: new Map(), text: async () => JSON.stringify(body) });
    if (method === 'GET') {
      return makeRes(200, {
        rev: serverState.rev, updatedAt: serverState.updatedAt, delta: false, partial: false,
        publicPart: structuredClone(serverState.publicPart), privatePart: structuredClone(serverState.privatePart),
      });
    }
    const payload = JSON.parse(String(init.body || '{}'));
    const inc = payload.privatePart?.customers || [];
    serverState.privatePart.customers = payload.delta
      ? serverMergeRowsByIdDelta(serverState.privatePart.customers, inc)
      : structuredClone(inc);
    serverState.rev += 1;
    serverState.updatedAt += 1000;
    return makeRes(200, {
      rev: serverState.rev,
      updatedAt: serverState.updatedAt,
      customerSync: ackFor(inc.map((c) => c.id), [], []),
    });
  };

  try {
    store.update((s) => { s.customers = []; }, '', ['customers']);
    const adapter = new DockerRestAdapter(baseUrl);
    await adapter.pull({ forceFull: true });

    store.update((s) => {
      s.customers = s.customers.map((c) => (c.id === 'c_srv_edit_1' ? { ...c, city: 'شیراز' } : c));
    }, '', ['customers']);
    const deltaRes = await adapter.push(3);
    assert.equal(deltaRes.delta, true);
    assert.equal(serverState.privatePart.customers.find((c) => c.id === 'c_srv_edit_1')?.city, 'شیراز');
    assert.equal(store.getDirtySections().includes('customers'), false);

    store.update((s) => {
      s.customers = s.customers.map((c) => (c.id === 'c_srv_edit_1' ? { ...c, city: 'اصفهان' } : c));
    }, '', ['customers']);
    const fullRes = await adapter.push(3, { forceFull: true });
    assert.equal(fullRes.delta, false);
    assert.equal(serverState.privatePart.customers.find((c) => c.id === 'c_srv_edit_1')?.city, 'اصفهان');
    assert.equal(store.getDirtySections().includes('customers'), false);
  } finally {
    store.update((s) => { s.customers = prevCustomers; }, '', ['customers']);
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    _clearKnownServerCustomersForTest();
  }
});

test('Static startup JS graph from web/src/app.js stays under 185,000 bytes, keeps customerSyncDedupe.js lazy, and adds no static customerIdentity import in store/backendAdapter', () => {
  const entry = path.resolve('web/src/app.js');
  const seen = new Set();
  const re = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let total = 0;

  function walk(file) {
    const norm = path.normalize(file);
    if (seen.has(norm) || !fs.existsSync(norm)) return;
    seen.add(norm);
    const src = fs.readFileSync(norm, 'utf8');
    total += Buffer.byteLength(src, 'utf8');
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(src))) {
      if (!m[1].startsWith('.')) continue;
      walk(path.resolve(path.dirname(norm), m[1]));
    }
  }

  walk(entry);
  assert.equal(seen.has(path.resolve('web/src/services/customerSyncDedupe.js')), false);
  assert.ok(total < 185000, `Expected static startup JS < 185000 bytes, got ${total}`);

  for (const f of ['web/src/core/store.js', 'web/src/services/backendAdapter.js']) {
    const src = fs.readFileSync(path.resolve(f), 'utf8');
    assert.doesNotMatch(src, /import\s+[^;]*customerIdentity\.js/);
  }
});
