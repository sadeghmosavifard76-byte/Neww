import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CrmRepository } from '../web/src/core/crmEngine.js';
import {
  CRM_STORAGE_ALERT_COOLDOWN_MS,
  shouldShowCrmStorageAlert,
} from '../web/src/ui/crmStorageAlert.js';
import {
  ENC_FULL_BACKUP_FORMAT,
  ENC_FULL_BACKUP_VERSION,
  ENC_FULL_BACKUP_KDF,
  ENC_FULL_BACKUP_ITERATIONS,
  encryptBackupJson,
  decryptBackupJson,
  isEncryptedFullBackupEnvelope,
} from '../web/src/services/backupCrypto.js';
import { parseBackupJson } from '../web/src/services/importExport.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMockLocalStorage({ initial = {}, failKey = '', failOnRollbackKey = '' } = {}) {
  const map = new Map(Object.entries(initial));
  let rollbackPhase = false;
  return {
    map,
    setRollbackPhase(v) { rollbackPhase = v; },
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (rollbackPhase && failOnRollbackKey && k === failOnRollbackKey) {
        const err = new Error('RollbackFailed');
        err.name = 'QuotaExceededError';
        throw err;
      }
      if (!rollbackPhase && failKey && k === failKey) {
        rollbackPhase = true;
        const err = new Error('QuotaExceededError: storage full');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test('Task 1: CrmRepository atomic rollback, version guard, saveErrorCount, crm-storage-error event & normal flow', () => {
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;
  const events = [];

  try {
    // Seed valid initial localStorage state
    const initial = {
      emperor_crm_v4: JSON.stringify({ '989120000001': { bd: '1370/01/01' } }),
      emperor_rem_v4: JSON.stringify([{ id: 'r_init', text: 'قدیمی' }]),
      emperor_cx_v4: JSON.stringify({ old: true }),
      emperor_om_v4: JSON.stringify({}),
      emperor_cd_v4: JSON.stringify({}),
      emperor_codes_v4: JSON.stringify({ customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 }),
      emperor_calls_v4: JSON.stringify([]),
      emperor_promises_v1: JSON.stringify([]),
      emperor_daily_handled_v1: JSON.stringify({}),
    };

    const mockWin = new EventTarget();
    mockWin.addEventListener('crm-storage-error', (e) => events.push(e.detail));
    globalThis.window = mockWin;

    // 1) Normal save succeeds, increments version, updates lastSaveOkAt
    const okLs = makeMockLocalStorage({ initial });
    globalThis.localStorage = okLs;
    const repoOk = new CrmRepository();
    let emitted = 0;
    repoOk.subscribe(() => { emitted += 1; });
    const okRes = repoOk.mutate((d) => {
      d.rem.push({ id: 'r_new', text: 'جدید' });
    });
    assert.equal(okRes, true);
    assert.equal(repoOk.version, 1);
    assert.equal(emitted, 1);
    assert.equal(repoOk.getStorageHealth().saveErrorCount, 0);
    assert.ok(repoOk.getStorageHealth().lastSaveOkAt > 0);
    assert.equal(events.length, 0);
    assert.ok(okLs.map.get('emperor_rem_v4').includes('r_new'));

    // 2) QuotaExceededError on 3rd key (emperor_cx_v4): rollback keys 1 & 2, version unchanged, event dispatched, subscriber still notified
    const failLs = makeMockLocalStorage({ initial, failKey: 'emperor_cx_v4' });
    globalThis.localStorage = failLs;
    const repoFail = new CrmRepository();
    let failEmitted = 0;
    repoFail.subscribe(() => { failEmitted += 1; });

    const failRes = repoFail.mutate((d) => {
      d.crm['989129999999'] = { bd: '1380/05/05' };
      d.rem.push({ id: 'r_should_rollback', text: 'نباید بماند' });
      d.cx['989129999999'] = { name: 'خطا' };
    });

    assert.equal(failRes, false);
    assert.equal(repoFail.version, 0, 'version must NOT increment on storage failure');
    assert.equal(failEmitted, 1, 'in-memory subscriber #emit must still run');
    // Rollback restored keys 1 & 2 verbatim
    assert.equal(failLs.map.get('emperor_crm_v4'), initial.emperor_crm_v4);
    assert.equal(failLs.map.get('emperor_rem_v4'), initial.emperor_rem_v4);
    assert.equal(failLs.map.get('emperor_cx_v4'), initial.emperor_cx_v4);
    // Health counters & event
    const h = repoFail.getStorageHealth();
    assert.equal(h.saveErrorCount, 1);
    assert.equal(h.lastSaveError.key, 'emperor_cx_v4');
    assert.deepEqual(h.lastSaveError.failedKeys, ['emperor_cx_v4']);
    assert.deepEqual(h.lastSaveError.rollbackFailedKeys, []);
    assert.equal(events.length, 1);
    assert.equal(events[0].key, 'emperor_cx_v4');
    assert.equal(events[0].saveErrorCount, 1);

    // 3) Rollback failure itself is recorded cleanly in rollbackFailedKeys
    const rbFailLs = makeMockLocalStorage({ initial, failKey: 'emperor_cx_v4', failOnRollbackKey: 'emperor_rem_v4' });
    globalThis.localStorage = rbFailLs;
    const repoRb = new CrmRepository();
    repoRb.mutate((d) => { d.rem.push({ id: 'r_x' }); });
    assert.deepEqual(repoRb.getStorageHealth().lastSaveError.rollbackFailedKeys, ['emperor_rem_v4']);
    assert.equal(repoRb.version, 0);

    // 4) Toast alert 30s deduplication window
    assert.equal(CRM_STORAGE_ALERT_COOLDOWN_MS, 30_000);
    assert.equal(shouldShowCrmStorageAlert(1000, 0), true);
    assert.equal(shouldShowCrmStorageAlert(10_000, 1000), false);
    assert.equal(shouldShowCrmStorageAlert(30_999, 1000), false);
    assert.equal(shouldShowCrmStorageAlert(31_000, 1000), true);
  } finally {
    globalThis.localStorage = prevLs;
    globalThis.window = prevWin;
  }
});

test('Task 2: backupCrypto AES-GCM 256 / PBKDF2-SHA256 round-trip, tamper/wrong-pass, unique salt/iv, envelope hygiene & legacy parse', async () => {
  const sample = JSON.stringify({
    orders: [{ id: 'ord_1', customerName: 'مریم رضایی', phone: '09123456789', amountToman: 1250000 }],
    customers: [{ id: 'c_1', name: 'مریم رضایی', phone: '09123456789' }],
    calls: [{ id: 'cl_1', note: 'تماس آزمایشی' }],
    crmData: { crm: { '989123456789': { bd: '1375/03/12' } }, rem: [] },
    ordersMeta: { notes: { ord_1: 'یادداشت ساختگی' } },
  });
  const password = 'Test-Strong-Passphrase-2026!';

  // 1) Reject passwords shorter than 8 chars
  await assert.rejects(() => encryptBackupJson(sample, '1234567'), /حداقل ۸ نویسه/);

  // 2) Encrypt twice -> unique salt and iv every time
  const env1 = await encryptBackupJson(sample, password);
  const env2 = await encryptBackupJson(sample, password);
  assert.notEqual(env1.salt, env2.salt, 'Each encryption must generate a fresh random salt');
  assert.notEqual(env1.iv, env2.iv, 'Each encryption must generate a fresh random iv');

  // 3) Exact envelope schema & NO password leakage
  assert.deepEqual(Object.keys(env1).sort(), ['data', 'format', 'iterations', 'iv', 'kdf', 'salt', 'version']);
  assert.equal(env1.format, ENC_FULL_BACKUP_FORMAT);
  assert.equal(env1.version, ENC_FULL_BACKUP_VERSION);
  assert.equal(env1.kdf, ENC_FULL_BACKUP_KDF);
  assert.equal(env1.iterations, ENC_FULL_BACKUP_ITERATIONS);
  assert.equal(isEncryptedFullBackupEnvelope(env1), true);
  assert.equal(JSON.stringify(env1).includes(password), false, 'Envelope must NEVER contain password');
  assert.equal(JSON.stringify(env1).includes('مریم رضایی'), false, 'Plaintext must be encrypted');

  // 4) Round-trip decrypt matches verbatim
  const decrypted = await decryptBackupJson(env1, password);
  assert.equal(decrypted, sample);
  const parsedDecrypted = parseBackupJson(decrypted);
  assert.equal(parsedDecrypted.orders.length, 1);
  assert.equal(parsedDecrypted.crmData.crm['989123456789'].bd, '1375/03/12');

  // 5) Wrong password -> clear Persian error
  await assert.rejects(
    () => decryptBackupJson(env1, 'Wrong-Passphrase-9999!'),
    /گذرواژه اشتباه است یا فایل آسیب دیده است/
  );

  // 6) Flip 1 byte in `data` -> clear Persian error
  const rawBytes = Buffer.from(env1.data, 'base64');
  rawBytes[Math.floor(rawBytes.length / 2)] ^= 0x01;
  const tampered = { ...env1, data: rawBytes.toString('base64') };
  await assert.rejects(
    () => decryptBackupJson(tampered, password),
    /گذرواژه اشتباه است یا فایل آسیب دیده است/
  );

  // 7) Legacy unencrypted backup (no crmData, no backupMeta) & v2 backup still parse cleanly
  const legacyParsed = parseBackupJson(JSON.stringify({ orders: [{ id: 'old_1', product: 'کیف چرم' }] }));
  assert.equal(legacyParsed.orders[0].id, 'old_1');
  const v2Parsed = parseBackupJson(sample);
  assert.equal(v2Parsed.orders[0].id, 'ord_1');
  assert.ok(v2Parsed.crmData);

  // 8) Server-encrypted backup format keeps existing parseBackupJson error message
  assert.throws(
    () => parseBackupJson(JSON.stringify({ format: 'emperor-enc-backup-v1' })),
    /AES-256-GCM/
  );
});

test('Startup budget: backupCrypto.js & crmStorageAlert.js stay lazy-loaded and static graph < 185KB', () => {
  const visited = new Set();
  const queue = [path.join(ROOT, 'web/src/app.js')];
  const re = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  while (queue.length) {
    const f = queue.shift();
    if (visited.has(f) || !fs.existsSync(f)) continue;
    visited.add(f);
    const c = fs.readFileSync(f, 'utf8');
    for (const m of c.matchAll(re)) {
      if (!m[1].startsWith('.')) continue;
      const t = path.resolve(path.dirname(f), m[1]);
      if (fs.existsSync(t)) queue.push(t);
    }
  }
  const rel = [...visited].map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));
  assert.equal(rel.includes('web/src/services/backupCrypto.js'), false);
  assert.equal(rel.includes('web/src/ui/crmStorageAlert.js'), false);
  const totalBytes = [...visited].reduce((sum, f) => sum + fs.statSync(f).size, 0);
  assert.ok(totalBytes < 185_000, `Expected startup static JS < 185000, got ${totalBytes}`);
});
