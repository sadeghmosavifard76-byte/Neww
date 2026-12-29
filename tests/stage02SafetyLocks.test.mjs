import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();

const { store } = await import('../web/src/core/store.js');
const { sessionStore } = await import('../web/src/core/security.js');
const { executeFullWipe } = await import('../web/src/core/fullReset.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@safety.test', password: 'OwnerSafety!2026-xK9' };

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(extraEnv = {}, { dataDir: existingDir = null, keepDataDir = false } = {}) {
  const dataDir = existingDir || fs.mkdtempSync(path.join(os.tmpdir(), 's02-safety-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      WEB_ROOT: path.join(ROOT, 'web'),
      ADMIN_EMAIL: OWNER.email,
      ADMIN_PASSWORD: OWNER.password,
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
      API_RATE_MAX: '100000',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}/api/v1`;
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 79) throw new Error(`server failed to start: ${out}`);
  }
  const call = async (method, urlPath, { token, body } = {}) => {
    const r = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status, json, headers: r.headers };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      if (!keepDataDir) {
        try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, origin, dataDir, call, stop };
}

async function login(s, email, password) {
  const r = await s.call('POST', '/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.accessToken;
}

test('T15, T16, T17 & T22: reset fail-closed without flag (423), collaborator admin with sid blocked (403), missing expectedRev on rev=1 rejected (400), CSP intact', async () => {
  const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 's02-safety-t16-'));
  let srvLocked = null;
  let srvFlagged = null;
  try {
    srvLocked = await startServer({}, { dataDir: sharedDir, keepDataDir: true }); // no ALLOW_SNAPSHOT_RESET, no ALLOW_BACKUP_RESTORE
    const ownerTok = await login(srvLocked, OWNER.email, OWNER.password);

    // Seed a customer on rev=1 -> rev=2
    const seed = await srvLocked.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { expectedRev: 1, publicPart: { orders: [] }, privatePart: { customers: [{ id: 'c_keep', code: 1001, name: 'تست', phone: '09000000001' }] } },
    });
    assert.equal(seed.status, 200);

    // T15: reset without ALLOW_SNAPSHOT_RESET=true -> 423 and DB untouched
    const lockedReset = await srvLocked.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { reset: true, expectedRev: seed.json.rev, publicPart: { orders: [] }, privatePart: { customers: [] } },
    });
    assert.equal(lockedReset.status, 423);
    assert.equal(lockedReset.json.code, 'RESET_LOCKED');
    const afterLocked = await srvLocked.call('GET', '/sync/snapshot', { token: ownerTok });
    assert.equal(afterLocked.json.privatePart.customers.length, 1);

    // Restore without ALLOW_BACKUP_RESTORE=true -> 423
    const lockedRestore = await srvLocked.call('POST', '/backups/restore', {
      token: ownerTok,
      body: { file: 'backup_fake.json' },
    });
    assert.equal(lockedRestore.status, 423);
    assert.equal(lockedRestore.json.code, 'RESTORE_LOCKED');

    // T22: CSP and X-Frame-Options unchanged
    const health = await fetch(`${srvLocked.base}/health`);
    assert.equal(health.headers.get('x-frame-options'), 'SAMEORIGIN');
    const html = await fetch(`${srvLocked.origin}/`);
    assert.match(html.headers.get('content-security-policy') || '', /frame-ancestors\s+'self'/);

    // T16 setup: API refuses creating admin collaborators directly (400), so create staff collaborator,
    // accept invite, then elevate its test users.json role to 'admin' and restart with flags ON.
    const rejectAdminApi = await srvLocked.call('POST', '/admin/users', {
      token: ownerTok,
      body: { email: 'collab.admin@safety.test', name: 'مدیر همکار', role: 'admin' },
    });
    assert.equal(rejectAdminApi.status, 400);

    const createCollab = await srvLocked.call('POST', '/admin/users', {
      token: ownerTok,
      body: { email: 'collab.admin@safety.test', name: 'مدیر همکار', role: 'staff' },
    });
    assert.equal(createCollab.status, 201);
    const accept = await srvLocked.call('POST', '/auth/invite/accept', {
      body: { token: createCollab.json.invite.token, password: 'CollabStrong!2026-zQ7' },
    });
    assert.equal(accept.status, 200);

    await srvLocked.stop();
    srvLocked = null;

    // Locate users.json in isolated test dataDir and set collaborator role to 'admin'
    const usersPath = [
      path.join(sharedDir, 'accounts', 'users.json'),
      path.join(sharedDir, 'users.json'),
    ].find((p) => fs.existsSync(p));
    assert.ok(usersPath, 'users.json should exist in temp dataDir');
    const usersRaw = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
    const list = Array.isArray(usersRaw) ? usersRaw : usersRaw.users;
    const collabRec = list.find((u) => u.email === 'collab.admin@safety.test');
    assert.ok(collabRec, 'collaborator record should exist');
    collabRec.role = 'admin';
    fs.writeFileSync(usersPath, JSON.stringify(usersRaw, null, 2), 'utf8');

    // Restart against same dataDir with reset & restore flags ON to prove 403 owner check (not 423 flag check)
    srvFlagged = await startServer(
      { ALLOW_SNAPSHOT_RESET: 'true', ALLOW_BACKUP_RESTORE: 'true' },
      { dataDir: sharedDir, keepDataDir: true }
    );
    const collabTok = await login(srvFlagged, 'collab.admin@safety.test', 'CollabStrong!2026-zQ7');
    const collabReset = await srvFlagged.call('PUT', '/sync/snapshot', {
      token: collabTok,
      body: { reset: true, expectedRev: seed.json.rev, publicPart: { orders: [] }, privatePart: { customers: [] } },
    });
    assert.equal(collabReset.status, 403);
    const collabRestore = await srvFlagged.call('POST', '/backups/restore', {
      token: collabTok,
      body: { file: 'backup_fake.json', confirm: 'RESTORE', expectedRev: seed.json.rev },
    });
    assert.equal(collabRestore.status, 403);
  } finally {
    if (srvLocked) await srvLocked.stop();
    if (srvFlagged) await srvFlagged.stop();
    try { fs.rmSync(sharedDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // T17: fresh server at rev=1 with ALLOW_SNAPSHOT_RESET=true -> missing expectedRev MUST be rejected (400)
  const srvRev1 = await startServer({ ALLOW_SNAPSHOT_RESET: 'true' });
  try {
    const ownerTok = await login(srvRev1, OWNER.email, OWNER.password);
    const noExpected = await srvRev1.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { reset: true, publicPart: { orders: [] }, privatePart: { customers: [] } },
    });
    assert.equal(noExpected.status, 400);
    assert.equal(noExpected.json.code, 'EXPECTED_REV_REQUIRED');

    // Missing customers array MUST be rejected (400) instead of turning into []
    const noCustomers = await srvRev1.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { reset: true, expectedRev: 1, publicPart: { orders: [] }, privatePart: {} },
    });
    assert.equal(noCustomers.status, 400);
    assert.equal(noCustomers.json.code, 'INVALID_RESET_PAYLOAD');

    // Without backup proof on disk -> 412 BACKUP_REQUIRED
    const noBackup = await srvRev1.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { reset: true, expectedRev: 1, publicPart: { orders: [] }, privatePart: { customers: [] } },
    });
    assert.equal(noBackup.status, 412);
    assert.equal(noBackup.json.code, 'BACKUP_REQUIRED');
  } finally {
    await srvRev1.stop();
  }
});

test('T18, T19 & T20: restore dry-run does zero writes, missing full-volume marker blocks restore, revision moves forward-only with rollback backup, and mid-flight failure rolls back', async () => {
  const srv = await startServer({ ALLOW_BACKUP_RESTORE: 'true', ALLOW_SNAPSHOT_RESET: 'true' });
  try {
    const ownerTok = await login(srv, OWNER.email, OWNER.password);
    await srv.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { expectedRev: 1, publicPart: { orders: [{ id: 'ord_v2', amount: 100 }] }, privatePart: { customers: [{ id: 'c1', code: 1001, name: 'اول' }] } },
    });

    // Advance DB rev to 3
    await srv.call('PUT', '/sync/snapshot', {
      token: ownerTok,
      body: { expectedRev: 2, publicPart: { orders: [{ id: 'ord_v3', amount: 200 }] }, privatePart: { customers: [{ id: 'c1', code: 1001, name: 'دوم' }] } },
    });

    const bkDir = path.join(srv.dataDir, 'backups');
    fs.mkdirSync(bkDir, { recursive: true });

    // T18: backup without fullVolume marker -> dry-run returns metadata with zero writes
    const regularBk = await srv.call('POST', '/backups', { token: ownerTok, body: {} });
    assert.equal(regularBk.status, 201);
    assert.equal(regularBk.json.coverage.fullVolume, false);
    const revBeforeDry = (await srv.call('GET', '/sync/snapshot', { token: ownerTok })).json.rev;
    const dry = await srv.call('POST', '/backups/restore', {
      token: ownerTok,
      body: { file: regularBk.json.file, dryRun: true },
    });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.dryRun, true);
    assert.equal((await srv.call('GET', '/sync/snapshot', { token: ownerTok })).json.rev, revBeforeDry);

    // T19: real restore on backup without full-volume marker -> 412 blocked
    const blocked = await srv.call('POST', '/backups/restore', {
      token: ownerTok,
      body: { file: regularBk.json.file, confirm: 'RESTORE', expectedRev: revBeforeDry },
    });
    assert.equal(blocked.status, 412);
    assert.equal(blocked.json.code, 'MISSING_FULL_VOLUME_COVERAGE');

    // T20: valid full-volume marked backup with older rev=1 -> restored rev MUST be currentRev + 1 (4), never moving backwards
    const fullBkFile = 'backup_synthetic_full_rev1.json';
    fs.writeFileSync(
      path.join(bkDir, fullBkFile),
      JSON.stringify({
        createdAt: Date.now(),
        coverage: { scope: 'full_volume', fullVolume: true, includes: ['db', 'accountsFiles'] },
        db: {
          rev: 1,
          publicPart: { orders: [{ id: 'ord_restored', amount: 500 }] },
          privatePart: { customers: [{ id: 'c_restored', code: 1001, name: 'بازیابی‌شده' }] },
        },
        accountsFiles: {},
      }),
      'utf8'
    );
    const okRestore = await srv.call('POST', '/backups/restore', {
      token: ownerTok,
      body: { file: fullBkFile, confirm: 'RESTORE', expectedRev: 3 },
    });
    assert.equal(okRestore.status, 200);
    assert.equal(okRestore.json.rev, 4);
    assert.equal(okRestore.json.previousRev, 3);
    assert.ok(okRestore.json.rollbackFile);
    assert.equal(fs.existsSync(path.join(bkDir, okRestore.json.rollbackFile)), true);

    const snapAfter = await srv.call('GET', '/sync/snapshot', { token: ownerTok });
    assert.equal(snapAfter.json.rev, 4);
    assert.equal(snapAfter.json.publicPart.orders[0].id, 'ord_restored');

    // T20 rollback check: bad account filename/path traversal or corrupt hash fails cleanly with DB untouched
    const badHashFile = 'backup_synthetic_badhash.json';
    fs.writeFileSync(
      path.join(bkDir, badHashFile),
      JSON.stringify({
        createdAt: Date.now(),
        contentHash: 'deadbeef',
        coverage: { scope: 'full_volume', fullVolume: true, includes: ['db', 'accountsFiles'] },
        db: { rev: 1, publicPart: { orders: [] }, privatePart: { customers: [] } },
        accountsFiles: {},
      }),
      'utf8'
    );
    const badRes = await srv.call('POST', '/backups/restore', {
      token: ownerTok,
      body: { file: badHashFile, confirm: 'RESTORE', expectedRev: 4 },
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.json.code, 'HASH_MISMATCH');
    const snapStill = await srv.call('GET', '/sync/snapshot', { token: ownerTok });
    assert.equal(snapStill.json.rev, 4);
    assert.equal(snapStill.json.publicPart.orders[0].id, 'ord_restored');
  } finally {
    await srv.stop();
  }
});

test('T21: executeFullWipe returns ok:false and leaves local data untouched when server reset fails (423 or HTTP 200 ok:false)', async () => {
  const prevFetch = globalThis.fetch;
  const prevCustomers = structuredClone(store.getState().customers || []);
  const prevOrders = structuredClone(store.getState().orders || []);
  const prevSettings = structuredClone(store.getState().settings || {});

  try {
    store.update((s) => {
      s.settings = { ...s.settings, backendMode: 'rest', domesticBaseUrl: 'http://127.0.0.1:9998/api/v1' };
      s.customers = [{ id: 'c_keep_wipe', code: 1001, name: 'مشتری محفوظ', phone: '09000000001' }];
      s.orders = [{ id: 'o_keep_wipe', code: 1001, amount: 100000 }];
    }, '', ['customers', 'orders']);

    sessionStore.set({
      accessToken: 'tok_test_owner',
      user: { id: 'owner_1', email: OWNER.email, role: 'admin' },
      expiresIn: 3600,
    });

    // Case A: Server returns HTTP 423 RESET_LOCKED
    globalThis.fetch = async (_url, init = {}) => {
      if (String(init.method || 'GET').toUpperCase() === 'PUT') {
        return { ok: false, status: 423, json: async () => ({ error: 'locked', code: 'RESET_LOCKED' }) };
      }
      return { ok: true, status: 200, json: async () => ({ rev: 5 }) };
    };
    const fakeAdapter = { baseUrl: 'http://127.0.0.1:9998/api/v1', healthCheck: async () => ({ ok: true }) };
    const r423 = await executeFullWipe({ storeInstance: store, adapter: fakeAdapter, session: sessionStore });
    assert.equal(r423.ok, false);
    assert.equal(r423.localWiped, false);
    assert.equal(store.getState().customers.length, 1);
    assert.equal(store.getState().orders.length, 1);

    // Case B: Server returns HTTP 200 with body { ok: false }
    globalThis.fetch = async (_url, init = {}) => {
      if (String(init.method || 'GET').toUpperCase() === 'PUT') {
        return { ok: true, status: 200, json: async () => ({ ok: false, error: 'reset rejected' }) };
      }
      return { ok: true, status: 200, json: async () => ({ rev: 5 }) };
    };
    const r200False = await executeFullWipe({ storeInstance: store, adapter: fakeAdapter, session: sessionStore });
    assert.equal(r200False.ok, false);
    assert.equal(r200False.localWiped, false);
    assert.equal(store.getState().customers.length, 1);
    assert.equal(store.getState().orders.length, 1);

    // Case C: Collaborator admin with sid MUST be refused before wiping local data
    sessionStore.set({
      accessToken: 'tok_test_collab',
      user: { id: 'u_collab', email: 'c@test.local', role: 'admin', sid: 'sess_123' },
      expiresIn: 3600,
    });
    const rCollab = await executeFullWipe({ storeInstance: store, adapter: fakeAdapter, session: sessionStore });
    assert.equal(rCollab.ok, false);
    assert.equal(rCollab.localWiped, false);
    assert.equal(rCollab.serverWipe.skippedReason, 'not_owner');
    assert.equal(store.getState().customers.length, 1);
  } finally {
    sessionStore.clear();
    globalThis.fetch = prevFetch;
    store.update((s) => {
      s.customers = prevCustomers;
      s.orders = prevOrders;
      s.settings = prevSettings;
    }, '', ['customers', 'orders']);
  }
});
