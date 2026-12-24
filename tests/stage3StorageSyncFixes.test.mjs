import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { writeChangedChunks, chunkKeyFor } from '../web/src/core/chunkedStorage.js';
import { mergeById } from '../web/src/services/backendAdapter.js';
import { EMPTY_CRM_SNAPSHOT } from '../web/src/core/fullReset.js';

function createFakeIdb(initial = {}) {
  const data = new Map(Object.entries(initial));
  const db = {
    transaction(_storeName, _mode) {
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        _pending: 0,
        _scheduled: false,
        _maybeComplete() {
          if (tx._pending === 0 && !tx._scheduled) {
            tx._scheduled = true;
            queueMicrotask(() => {
              tx._scheduled = false;
              if (tx._pending === 0) tx.oncomplete?.();
            });
          }
        },
        objectStore() {
          return {
            get(key) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              tx._pending += 1;
              queueMicrotask(() => {
                req.result = data.has(key) ? structuredClone(data.get(key)) : undefined;
                req.onsuccess?.({ target: req });
                tx._pending -= 1;
                tx._maybeComplete();
              });
              return req;
            },
            put(val) {
              data.set(val.key, structuredClone(val));
              tx._maybeComplete();
              return { onsuccess: null, onerror: null };
            },
          };
        },
      };
      queueMicrotask(() => tx._maybeComplete());
      return tx;
    },
  };
  return { db, data };
}

test('Stage 3: writeChangedChunks merges orders moved to history/archived when deferred chunks are not loaded', async () => {
  const { db, data } = createFakeIdb({
    [chunkKeyFor('orders_history')]: {
      key: chunkKeyFor('orders_history'),
      data: [{ id: 'old_h', status: 'delivered', amount: 100 }],
    },
    [chunkKeyFor('orders_archived')]: {
      key: chunkKeyFor('orders_archived'),
      data: [{ id: 'old_a', status: 'delivered', archived: true }],
    },
  });

  const state = {
    schemaVersion: 5,
    rev: 2,
    updatedAt: 1000,
    orders: [
      { id: 'p1', status: 'pending', amount: 200 },
      { id: 'moved_h', status: 'delivered', amount: 300 },
      { id: 'moved_a', status: 'pending', archived: true, amount: 400 },
    ],
    linkOrders: [],
    customers: [],
    calls: [],
    parcels: [],
    expenses: [],
    teamChat: { tasks: [] },
    supportChat: { threads: [] },
  };

  await writeChangedChunks(db, 'kv', 'live_state', state, ['orders'], {
    loadedDeferred: new Set(),
  });

  const pending = data.get(chunkKeyFor('orders_pending')).data.map((o) => o.id);
  const history = data.get(chunkKeyFor('orders_history')).data.map((o) => o.id).sort();
  const archived = data.get(chunkKeyFor('orders_archived')).data.map((o) => o.id).sort();

  assert.deepEqual(pending, ['p1']);
  assert.deepEqual(history, ['moved_h', 'old_h']);
  assert.deepEqual(archived, ['moved_a', 'old_a']);
});

test('Stage 3: mergeById honors explicit restoredAt and clears archived flag', () => {
  const local = [{ id: 'o1', archived: true, archivedAt: 100, updatedAt: 150 }];
  const remote = [{ id: 'o1', archived: false, restoredAt: 200, updatedAt: 180 }];
  const merged = mergeById(local, remote);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].archived, false);
  assert.equal(merged[0].restoredAt, 200);

  const localRestored = [{ id: 'o2', archived: false, restoredAt: 300, updatedAt: 300 }];
  const remoteStaleArch = [{ id: 'o2', archived: true, archivedAt: 100, updatedAt: 350 }];
  const merged2 = mergeById(localRestored, remoteStaleArch);
  assert.equal(merged2[0].archived, true); // remote updatedAt 350 > restoredAt 300

  const localNewerRestore = [{ id: 'o3', archived: false, restoredAt: 500, updatedAt: 400 }];
  const remoteOlderArch = [{ id: 'o3', archived: true, archivedAt: 200, updatedAt: 450 }];
  const merged3 = mergeById(localNewerRestore, remoteOlderArch);
  assert.equal(merged3[0].archived, false);
  assert.equal(merged3[0].restoredAt, 500);
});

test('Stage 3: EMPTY_CRM_SNAPSHOT includes promises and dailyHandled', () => {
  assert.deepEqual(EMPTY_CRM_SNAPSHOT.promises, []);
  assert.deepEqual(EMPTY_CRM_SNAPSHOT.dailyHandled, {});
});

test('Stage 3 & 4 source guards: store, backendAdapter, dataBackup, fullReset, dataHygiene, liveCalls', () => {
  const storeSrc = fs.readFileSync(path.resolve('web/src/core/store.js'), 'utf8');
  assert.match(storeSrc, /if \(result === true\)/);
  assert.match(storeSrc, /deleteKvRecord\('chunk:meta'\)/);

  const adapterSrc = fs.readFileSync(path.resolve('web/src/services/backendAdapter.js'), 'utf8');
  assert.match(adapterSrc, /if \(!data\?\.partial\) \{\s*writeRev/);
  assert.match(adapterSrc, /store\.clearDirtySections\?\.\(pushedDirty\)/);
  assert.match(adapterSrc, /fullSync: !data\?\.delta && !data\?\.partial/);

  const backupSrc = fs.readFileSync(path.resolve('web/src/modules/dataBackup.js'), 'utf8');
  assert.match(backupSrc, /#bk-dl-json[\s\S]{0,120}ensureAllLoaded/);
  assert.match(backupSrc, /o\.restoredAt = now/);
  assert.match(backupSrc, /c\.restoredAt = now/);

  const resetSrc = fs.readFileSync(path.resolve('web/src/core/fullReset.js'), 'utf8');
  assert.match(resetSrc, /downloadPreResetBackup[\s\S]{0,160}ensureAllLoaded/);
  assert.match(resetSrc, /accData: accRepo\.exportSnapshot\(\)/);
  assert.match(resetSrc, /wipeAccounting/);

  const hygieneSrc = fs.readFileSync(path.resolve('web/src/core/dataHygiene.js'), 'utf8');
  assert.match(hygieneSrc, /indexeddb-chunked/);
  assert.match(hygieneSrc, /dirtySections\.length \? dirtySections : null/);
  assert.match(hygieneSrc, /flushPersistence/);

  const liveCallsSrc = fs.readFileSync(path.resolve('web/src/services/liveCalls.js'), 'utf8');
  assert.match(liveCallsSrc, /sessionStore\.clear\('unauthorized'\)/);
  assert.match(liveCallsSrc, /running = false;\s*hideBanner\(\);\s*return;/);
});
