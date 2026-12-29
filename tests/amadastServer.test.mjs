import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function start() {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-amd-'));
    const port = 34000 + Math.floor(Math.random() * 10000);
    const child = spawn(process.execPath, ['server/server.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: tmp,
        ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminSecret!2026',
        STAFF_EMAIL: 'staff@test.local', STAFF_PASSWORD: 'StaffSecret!2026',
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long', AMADAST_TOKEN: '', AMADAST_STORE_ID: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const t = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('start timeout')); }, 8000);
    child.stdout.on('data', (b) => {
      if (b.toString('utf8').includes('listening on')) {
        clearTimeout(t);
        resolve({ base: `http://127.0.0.1:${port}`, close: () => new Promise((d) => { child.once('exit', () => { fs.rmSync(tmp, { recursive: true, force: true }); d(); }); child.kill('SIGTERM'); }) });
      }
    });
  });
}
async function api(base, p, { method = 'GET', token = '', body = null } = {}) {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body !== null ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

test('amadast routes: auth required, unconfigured is safe', async () => {
  const srv = await start();
  try {
    assert.equal((await api(srv.base, '/api/v1/amadast/status')).status, 401);
    assert.equal((await api(srv.base, '/api/v1/amadast/sync', { method: 'POST', body: {} })).status, 401);
    const login = await api(srv.base, '/api/v1/auth/login', { method: 'POST', body: { email: 'admin@test.local', password: 'AdminSecret!2026' } });
    const token = login.json.accessToken;
    const st = await api(srv.base, '/api/v1/amadast/status', { token });
    assert.equal(st.status, 200);
    assert.equal(st.json.configured, false);
    assert.ok(!JSON.stringify(st.json).includes('token'));
    const send = await api(srv.base, '/api/v1/amadast/orders/nope/send', { method: 'POST', token, body: {} });
    assert.equal(send.status, 503);
    const sync = await api(srv.base, '/api/v1/amadast/sync', { method: 'POST', token, body: {} });
    assert.equal(sync.status, 503);
  } finally { await srv.close(); }
});

test('client gate: off by default; with MIN_CLIENT_PROTOCOL old clients get 426', async () => {
  // پیش‌فرض خاموش: سرور بدون هدر هم جواب می‌دهد (تست اول همین را پوشش می‌دهد)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-gate-'));
  const port = 44000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: tmp,
      ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminSecret!2026',
      JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long', MIN_CLIENT_PROTOCOL: '2', APK_DOWNLOAD_URL: 'https://example.test/app.apk' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout')), 8000); child.stdout.on('data', (b) => { if (b.toString().includes('listening on')) { clearTimeout(t); res(); } }); });
  const base = `http://127.0.0.1:${port}`;
  try {
    const login = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: 'admin@test.local', password: 'AdminSecret!2026' } });
    assert.equal(login.status, 200);
    const token = login.json.accessToken;
    const old = await api(base, '/api/v1/sync/snapshot', { token });
    assert.equal(old.status, 426);
    assert.equal(old.json.code, 'client_outdated');
    assert.equal(old.json.downloadUrl, 'https://example.test/app.apk');
    const r = await fetch(base + '/api/v1/sync/snapshot', { headers: { Authorization: `Bearer ${token}`, 'X-Emperor-Client': '2' } });
    assert.notEqual(r.status, 426);
    const me = await api(base, '/api/v1/auth/me', { token });
    assert.notEqual(me.status, 426);
    const opt = await fetch(base + '/api/v1/sync/snapshot', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://appassets.androidplatform.net',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'authorization,x-emperor-client',
      },
    });
    assert.equal(opt.status, 204);
    assert.match(opt.headers.get('access-control-allow-headers') || '', /X-Emperor-Client/i);
  } finally {
    await new Promise((d) => { child.once('exit', () => { fs.rmSync(tmp, { recursive: true, force: true }); d(); }); child.kill('SIGTERM'); });
  }
});
