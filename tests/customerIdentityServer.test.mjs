import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@wf.test', password: 'Owner-WF-Pass-2026-xK9' };
const ACC = { email: 'acc@wf.test', password: 'Acc-WF-Pass-2026-mP2' };
const STRONG = 'Sample-WF-Pass-1234-ab';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-test-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(dataDir) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    ACCOUNTANT_EMAIL: ACC.email,
    ACCOUNTANT_PASSWORD: ACC.password,
    STAFF_EMAIL: '',
    STAFF_PASSWORD: '',
    VIEWER_EMAIL: '',
    VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000',
    LINK_RATE_MAX: '100000',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/v1/health`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error(`server failed to start: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: {
        'content-type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status, json, headers: r.headers };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, call, stop };
}

async function login(s, email, password) {
  const r = await s.call('POST', '/api/v1/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}


test('سرور واقعی: مشتری هم‌کد در یک ارسال و ارسال دوباره قرنطینه می‌شود', async () => {
  const s = await startServer(tmp());
  try {
    const { accessToken: token } = await login(s, OWNER.email, OWNER.password);
    const c = (id) => ({ id, code: 1001, phone: '09120000001', name: 'نمونه الف' });
    const push = async () => {
      const cur = await s.call('GET', '/api/v1/sync/snapshot', { token });
      const r = await s.call('PUT', '/api/v1/sync/snapshot', { token, body: { expectedRev: cur.json.rev, publicPart: {}, privatePart: { customers: [c('a'), c('b')] } } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return (await s.call('GET', '/api/v1/sync/snapshot', { token })).json.privatePart;
    };
    await push();
    const after = await push();
    assert.deepEqual(after.customers.map((x) => x.id), ['a']);
    assert.equal(after.customerConflicts.length, 1);
  } finally {
    await s.stop();
  }
});

test('T12 & T22: سرور واقعی acknowledgement بدون PII (accepted/conflicted/rejected) برمی‌گرداند و CSP / X-Frame-Options دست‌نخورده می‌ماند', async () => {
  const s = await startServer(tmp());
  try {
    const { accessToken: ownerToken } = await login(s, OWNER.email, OWNER.password);
    const { accessToken: accToken } = await login(s, ACC.email, ACC.password);

    // T12: owner sends valid customer 'a' + colliding duplicate 'b' -> accepted: ['a'], conflicted: ['b'], zero PII
    const cur1 = await s.call('GET', '/api/v1/sync/snapshot', { token: ownerToken });
    const putOwner = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: ownerToken,
      body: {
        expectedRev: cur1.json.rev,
        publicPart: {},
        privatePart: {
          customers: [
            { id: 'a', code: 1001, phone: '09000000001', name: 'مشتری تست الف', city: 'تهران' },
            { id: 'b', code: 1001, phone: '09000000002', name: 'مشتری تست ب', city: 'مشهد' },
          ],
        },
      },
    });
    assert.equal(putOwner.status, 200);
    assert.deepEqual(putOwner.json.customerSync, {
      acceptedIds: ['a'],
      conflictedIds: ['b'],
      rejectedIds: [],
      acceptedCount: 1,
      conflictedCount: 1,
      rejectedCount: 0,
    });
    const ackJson = JSON.stringify(putOwner.json.customerSync);
    assert.doesNotMatch(ackJson, /0900000000|مشتری/);

    // T12: accountant trying to write customers -> rejectedIds populated, server data unchanged
    const cur2 = await s.call('GET', '/api/v1/sync/snapshot', { token: accToken });
    const putAcc = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: accToken,
      body: {
        expectedRev: cur2.json.rev,
        publicPart: {},
        privatePart: {
          customers: [{ id: 'a', code: 1001, phone: '09000000001', name: 'مشتری تست الف', city: 'شیراز' }],
        },
      },
    });
    assert.equal(putAcc.status, 200);
    assert.deepEqual(putAcc.json.customerSync?.rejectedIds, ['a']);
    assert.equal(putAcc.json.customerSync?.acceptedCount, 0);

    // Real-server city edit check (Prompt 0 end-to-end)
    const cur3 = await s.call('GET', '/api/v1/sync/snapshot', { token: ownerToken });
    const putEdit = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: ownerToken,
      body: {
        expectedRev: cur3.json.rev,
        delta: true,
        publicPart: {},
        privatePart: {
          customers: [{ id: 'a', code: 1001, phone: '09000000001', name: 'مشتری تست الف', city: 'اصفهان' }],
        },
      },
    });
    assert.equal(putEdit.status, 200);
    assert.deepEqual(putEdit.json.customerSync?.acceptedIds, ['a']);
    const afterEdit = await s.call('GET', '/api/v1/sync/snapshot', { token: ownerToken });
    assert.equal(afterEdit.json.privatePart.customers.find((x) => x.id === 'a')?.city, 'اصفهان');

    // T22: verify X-Frame-Options: SAMEORIGIN on API and frame-ancestors 'self' on HTML response
    const apiHealth = await fetch(`${s.base}/api/v1/health`);
    assert.equal(apiHealth.headers.get('x-frame-options'), 'SAMEORIGIN');
    const htmlRes = await fetch(`${s.base}/`);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors\s+'self'/);
  } finally {
    await s.stop();
  }
});

