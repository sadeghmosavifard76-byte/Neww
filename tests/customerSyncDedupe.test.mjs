import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { mergeById, DockerRestAdapter } from '../web/src/services/backendAdapter.js';
import {
  mergeCustomersByIdentity,
  filterCustomersAgainstServer,
  rememberServerCustomers,
  getKnownServerCustomers,
  _clearKnownServerCustomersForTest,
} from '../web/src/services/customerSyncDedupe.js';
import { normalizeName } from '../web/src/core/customerIdentity.js';
import { toCanonicalPhone } from '../web/src/core/crmEngine.js';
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
      const pt = Number(prev.updatedAt || 0);
      const it = Number(row.updatedAt || 0);
      map.set(row.id, it >= pt ? { ...prev, ...structuredClone(row) } : prev);
    }
  }
  return Array.from(map.values());
}

test('mergeById with matchCustomerIdentity maps local clones by code or phone+name onto server id', () => {
  const remote = [
    { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', notes: 'server-1', updatedAt: 100 },
    { id: 'c_srv_2', code: 1002, name: 'مشتري تست دو', phone: '+989000000002', notes: 'server-2', updatedAt: 200 },
  ];
  const local = [
    { id: 'c_loc_code_dup', code: '۱۰۰۱', name: 'نام متفاوت موقت', phone: '09009999999', notes: 'local-newer', updatedAt: 150 },
    { id: 'c_loc_pn_dup', code: 0, name: 'مشتری\u200cتست دو', phone: '989000000002', notes: 'local-older', updatedAt: 120 },
    { id: 'c_loc_new', code: 1003, name: 'مشتری تست سه', phone: '09000000003', notes: 'brand-new', updatedAt: 300 },
  ];

  const merged = mergeById(local, remote, {
    matchCustomerIdentity: true,
    normalizeName,
    toCanonicalPhone,
  });

  assert.equal(merged.length, 3);
  const byId = new Map(merged.map((c) => [c.id, c]));
  assert.ok(byId.has('c_srv_1'));
  assert.ok(byId.has('c_srv_2'));
  assert.ok(byId.has('c_loc_new'));
  assert.ok(!byId.has('c_loc_code_dup'));
  assert.ok(!byId.has('c_loc_pn_dup'));
  assert.equal(byId.get('c_srv_1').code, 1001);
  assert.equal(byId.get('c_srv_1').notes, 'local-newer');
  assert.equal(byId.get('c_srv_2').notes, 'server-2');
});

test('mergeById ignores invalid codes (< 1001) and keeps 2-arg behavior for non-customer arrays', () => {
  const remote = [{ id: 'c_srv_1', code: 1000, name: 'مشتری الف', phone: '09000000011', updatedAt: 100 }];
  const local = [{ id: 'c_loc_1', code: 1000, name: 'مشتری ب', phone: '09000000012', updatedAt: 100 }];
  const mergedCust = mergeById(local, remote, {
    matchCustomerIdentity: true,
    normalizeName,
    toCanonicalPhone,
  });
  assert.equal(mergedCust.length, 2);

  // 2-arg legacy mode only merges by exact id
  const ordersMerged = mergeById(
    [{ id: 'o_1', code: 1001, updatedAt: 10 }],
    [{ id: 'o_2', code: 1001, updatedAt: 20 }]
  );
  assert.equal(ordersMerged.length, 2);
});

test('mergeCustomersByIdentity handles Persian/Arabic chars, ZWNJ, phones, and archive/restore semantics', () => {
  const remote = [
    { id: 'c_srv_arch', code: 1005, name: 'كاربر تست پنج', phone: '00989000000005', archived: true, archivedAt: 100, updatedAt: 120 },
  ];
  const local = [
    { id: 'c_loc_arch', code: 0, name: 'کاربر\u200cتست پنج', phone: '09000000005', archived: false, restoredAt: 200, updatedAt: 180 },
  ];

  const merged = mergeCustomersByIdentity(local, remote);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'c_srv_arch');
  assert.equal(merged[0].code, 1005);
  assert.equal(merged[0].archived, false);
  assert.equal(merged[0].restoredAt, 200);
});

test('filterCustomersAgainstServer strips duplicates and stale rows in both newOnly and queue modes', () => {
  const server = [
    { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', updatedAt: 200 },
    { id: 'c_srv_2', code: 1002, name: 'مشتری تست دو', phone: '09000000002', updatedAt: 200 },
  ];
  const local = [
    { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', updatedAt: 200 }, // unchanged same id
    { id: 'c_srv_2', code: 1002, name: 'مشتری تست دو', phone: '09000000002', notes: 'edited', updatedAt: 250 }, // newer same id
    { id: 'c_dup_code', code: 1001, name: 'کپی کد', phone: '09009999991', updatedAt: 999 }, // clone by code
    { id: 'c_dup_pn', code: 0, name: 'مشتري تست دو', phone: '+989000000002', updatedAt: 999 }, // clone by phone+name
    { id: 'c_new_1', code: 1003, name: 'مشتری تست سه', phone: '09000000003', updatedAt: 300 },
    { id: 'c_new_1_dup', code: 1003, name: 'مشتری تست سه', phone: '09000000003', updatedAt: 310 }, // dup inside outbound list
  ];

  const onlyNew = filterCustomersAgainstServer(local, server, { newOnly: true });
  assert.deepEqual(onlyNew.map((c) => c.id), ['c_new_1']);

  const queueFiltered = filterCustomersAgainstServer(local, server, { newOnly: false });
  assert.deepEqual(queueFiltered.map((c) => c.id), ['c_srv_2', 'c_new_1']);
});

test('DockerRestAdapter: 409 -> pull -> push keeps customer count constant across two sync rounds without deleting localStorage', async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const storage = createMemoryStorage({
    'emperor_offline_marker': 'preserve-me',
  });
  globalThis.localStorage = storage;
  _clearKnownServerCustomersForTest();

  const baseUrl = 'https://sync.example.test/api/v1';
  const serverState = {
    rev: 5,
    updatedAt: 5000,
    publicPart: {
      schemaVersion: 5,
      orders: [],
      parcels: [],
      linkOrders: [],
      lists: {},
      templates: [],
    },
    privatePart: {
      customers: [
        { id: 'c_srv_1', code: 1001, name: 'مشتری تست یک', phone: '09000000001', updatedAt: 1000 },
        { id: 'c_srv_2', code: 1002, name: 'مشتری تست دو', phone: '09000000002', updatedAt: 1000 },
      ],
      calls: [],
      expenses: [],
    },
  };

  const sentPutPayloads = [];
  let forceFirstConflict = true;

  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const u = String(url);
    const makeRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Map(),
      text: async () => JSON.stringify(body),
    });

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
      sentPutPayloads.push(payload);
      if (forceFirstConflict) {
        forceFirstConflict = false;
        return makeRes(409, { error: 'conflict', serverRev: serverState.rev });
      }
      if (payload.delta) {
        if (Array.isArray(payload.privatePart?.customers)) {
          serverState.privatePart.customers = serverMergeRowsByIdDelta(
            serverState.privatePart.customers,
            payload.privatePart.customers
          );
        }
      } else if (Array.isArray(payload.privatePart?.customers)) {
        serverState.privatePart.customers = structuredClone(payload.privatePart.customers);
      }
      serverState.rev += 1;
      serverState.updatedAt += 1000;
      return makeRes(200, { rev: serverState.rev, updatedAt: serverState.updatedAt });
    }

    return makeRes(404, { error: 'not found' });
  };

  try {
    // Seed local store with 2 duplicate rows (different IDs) + 1 genuinely new row
    store.update((s) => {
      s.customers = [
        { id: 'c_loc_dup_code', code: 1001, name: 'کپی کد محلی', phone: '09009999991', updatedAt: 900 },
        { id: 'c_loc_dup_pn', code: 0, name: 'مشتري تست دو', phone: '+989000000002', updatedAt: 900 },
        { id: 'c_loc_new', code: 1003, name: 'مشتری تست سه', phone: '09000000003', updatedAt: 2000 },
      ];
    }, '', ['customers']);

    const adapter = new DockerRestAdapter(baseUrl);

    // Round 1: push hits 409 -> pulls full server snapshot -> retries PUT with delta:true and ONLY c_loc_new
    const r1 = await adapter.push(3);
    assert.equal(r1.ok, true);
    assert.equal(r1.resolvedConflict, true);
    assert.equal(sentPutPayloads.length, 2);

    const retryPayload = sentPutPayloads[1];
    assert.equal(retryPayload.delta, true);
    assert.deepEqual(
      (retryPayload.privatePart?.customers || []).map((c) => c.id),
      ['c_loc_new']
    );
    assert.equal(serverState.privatePart.customers.length, 3);
    assert.equal(store.getState().customers.length, 3);

    // Round 2: introduce another local duplicate clone and run pull + push again
    store.update((s) => {
      s.customers = [
        ...s.customers,
        { id: 'c_loc_dup_round2', code: 1002, name: 'کپی دور دوم', phone: '09008888882', updatedAt: 1500 },
      ];
    }, '', ['customers']);

    await adapter.pull({ forceFull: true });
    assert.equal(store.getState().customers.length, 3);

    // Re-dirty customers and push in delta mode (queue filter must drop all already-known rows)
    store.update((s) => {
      s.customers = [...s.customers];
    }, '', ['customers']);
    const r2 = await adapter.push(3);
    assert.equal(r2.ok, true);
    assert.equal(serverState.privatePart.customers.length, 3);
    assert.equal(store.getState().customers.length, 3);

    // Round 2: if a PUT is sent, it must only contain the mapped server row c_srv_2 (updatedAt 1500 > 1000),
    // never the duplicate local id c_loc_dup_round2 and never the whole customer list
    if (sentPutPayloads.length >= 3) {
      const round2Payload = sentPutPayloads[2];
      assert.equal(round2Payload.delta, true);
      assert.deepEqual(
        (round2Payload.privatePart?.customers || []).map((c) => c.id),
        ['c_srv_2']
      );
    }

    // Round 3: introduce an older duplicate clone (updatedAt 500 < 1500); pull maps it without changing updatedAt,
    // so delta push must omit privatePart.customers completely
    store.update((s) => {
      s.customers = [
        ...s.customers,
        { id: 'c_loc_dup_round3', code: 1002, name: 'کپی قدیمی دور سوم', phone: '09008888883', updatedAt: 500 },
      ];
    }, '', ['customers']);
    await adapter.pull({ forceFull: true });
    assert.equal(store.getState().customers.length, 3);
    store.update((s) => {
      s.customers = [...s.customers];
    }, '', ['customers']);
    const r3 = await adapter.push(3);
    assert.equal(r3.ok, true);
    assert.equal(serverState.privatePart.customers.length, 3);
    assert.equal(store.getState().customers.length, 3);
    if (sentPutPayloads.length >= 4) {
      assert.equal(sentPutPayloads[3].privatePart?.customers, undefined);
    }

    // localStorage keys must not have been deleted
    assert.equal(storage.deletedKeys.length, 0);
    assert.equal(storage.getItem('emperor_offline_marker'), 'preserve-me');

    // knownServerCustomers tracks the 3 server IDs
    const knownIds = getKnownServerCustomers(baseUrl).map((c) => c.id).sort();
    assert.deepEqual(knownIds, ['c_loc_new', 'c_srv_1', 'c_srv_2']);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
    _clearKnownServerCustomersForTest();
  }
});

test('rememberServerCustomers merges incremental deltas without dropping previously known rows', () => {
  _clearKnownServerCustomersForTest();
  const base = 'https://merge.example.test/api/v1';
  rememberServerCustomers(base, [
    { id: 'c_srv_1', code: 1001, name: 'مشتری یک', phone: '09000000001', updatedAt: 100 },
  ]);
  rememberServerCustomers(
    base,
    [{ id: 'c_srv_2', code: 1002, name: 'مشتری دو', phone: '09000000002', updatedAt: 200 }],
    { merge: true }
  );
  assert.deepEqual(
    getKnownServerCustomers(base).map((c) => c.id).sort(),
    ['c_srv_1', 'c_srv_2']
  );
  _clearKnownServerCustomersForTest();
});

test('Static startup JS graph from web/src/app.js stays under 185,000 bytes and excludes customerSyncDedupe.js', () => {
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
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      walk(path.resolve(path.dirname(norm), spec));
    }
  }

  walk(entry);
  assert.equal(seen.has(path.resolve('web/src/services/customerSyncDedupe.js')), false);
  assert.ok(total < 185000, `Expected static startup JS < 185000 bytes, got ${total}`);
});
