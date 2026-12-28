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
