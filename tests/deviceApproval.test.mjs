// مرحله‌ی A — حساب‌های مستقل، دعوت‌نامه، نشست‌ها (با node:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAccountsStore, checkPasswordPolicy } from '../server/accounts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@example.test', password: 'Owner-Pass-2026-xK9' };
const STAFF_ENV = { email: 'staff-env@example.test', password: 'Staff-Env-Pass-2026-q7' };
const STRONG = 'Sample-Pass-1234-ab';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'accA-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

async function startServer(dataDir, extraEnv = {}) {
  const port = await freePort();
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email, ADMIN_PASSWORD: OWNER.password,
    STAFF_EMAIL: STAFF_ENV.email, STAFF_PASSWORD: STAFF_ENV.password,
    ACCOUNTANT_EMAIL: '', ACCOUNTANT_PASSWORD: '', VIEWER_EMAIL: '', VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'), ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000', LINK_RATE_MAX: '100000', ...extraEnv,
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`${base}/api/v1/health`); if (r.ok) break; } catch { /* هنوز بالا نیامده */ }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error(`server did not start: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { /* بدنه‌ی خالی */ }
    return { status: r.status, json, headers: r.headers };
  };
  const stop = () => new Promise((res) => { child.once('exit', res); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 2000); });
  return { base, call, stop, dataDir, getOutput: () => out };
}

const login = (s, email, password) => s.call('POST', '/api/v1/auth/login', { body: { email, password } });
async function ownerToken(s) {
  const r = await login(s, OWNER.email, OWNER.password);
  assert.equal(r.status, 200);
  return r.json.accessToken;
}
async function makeActiveUser(s, tok, { email, role = 'staff', name = 'کارمند آزمایشی', password = STRONG }) {
  const c = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email, name, title: 'تست', role } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password } });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return { id: c.json.user.id, token: a.json.accessToken, invite: c.json.invite };
}


test('دستگاه سوم: ورود در انتظار تأیید می‌ماند تا یکی از دو نشست یا مدیر تأیید کند', async () => {
  const s = await startServer(tmp(), { SESSION_APPROVAL: '1' });
  try {
    const tok = await ownerToken(s);
    const u = await makeActiveUser(s, tok, { email: 'dev3@example.test' }); // نشست ۱
    const l2 = await login(s, 'dev3@example.test', STRONG); // نشست ۲
    assert.equal(l2.status, 200);
    const l3 = await login(s, 'dev3@example.test', STRONG);
    assert.equal(l3.status, 202);
    assert.equal(l3.json.pending, true);
    assert.equal(l3.json.accessToken, undefined, 'پیش از تأیید نباید توکن بدهد');
    const { requestId, secret } = l3.json;
    const bad = await s.call('GET', `/api/v1/auth/login/status?id=${requestId}&secret=wrong`);
    assert.equal(bad.status, 404);
    const st = await s.call('GET', `/api/v1/auth/login/status?id=${requestId}&secret=${secret}`);
    assert.equal(st.json.status, 'pending');
    // کاربر دیگر نمی‌تواند تأیید کند
    const other = await makeActiveUser(s, tok, { email: 'other@example.test', name: 'دیگر' });
    const list = await s.call('GET', '/api/v1/auth/session-requests', { token: other.token });
    assert.equal(list.json.requests.length, 0);
    assert.equal((await s.call('POST', `/api/v1/auth/session-requests/${requestId}/approve`, { token: other.token })).status, 404);
    // نشست خود کاربر می‌بیند و تأیید می‌کند
    const mine = await s.call('GET', '/api/v1/auth/session-requests', { token: l2.json.accessToken });
    assert.equal(mine.json.requests.length, 1);
    const ok = await s.call('POST', `/api/v1/auth/session-requests/${requestId}/approve`, { token: l2.json.accessToken });
    assert.equal(ok.status, 200);
    const done = await s.call('GET', `/api/v1/auth/login/status?id=${requestId}&secret=${secret}`);
    assert.equal(done.json.status, 'approved');
    assert.ok(done.json.accessToken);
    const again = await s.call('GET', `/api/v1/auth/login/status?id=${requestId}&secret=${secret}`);
    assert.equal(again.status, 404, 'توکن فقط یک بار تحویل داده می‌شود');
    // مدیر هم می‌تواند رد کند
    const l4 = await login(s, 'dev3@example.test', STRONG);
    assert.equal(l4.status, 202);
    const adminList = await s.call('GET', '/api/v1/auth/session-requests', { token: tok });
    assert.equal(adminList.json.requests.length, 1);
    await s.call('POST', `/api/v1/auth/session-requests/${l4.json.requestId}/deny`, { token: tok });
    const den = await s.call('GET', `/api/v1/auth/login/status?id=${l4.json.requestId}&secret=${l4.json.secret}`);
    assert.equal(den.json.status, 'denied');
    // تأیید با کد
    const l5 = await login(s, 'dev3@example.test', STRONG);
    assert.equal(l5.status, 202);
    const lst = await s.call('GET', '/api/v1/auth/session-requests', { token: tok });
    const code = lst.json.requests[0].code;
    assert.match(code, /^\d{6}$/);
    const wrong = await s.call('POST', '/api/v1/auth/login/code', { body: { id: l5.json.requestId, secret: l5.json.secret, code: '000000' } });
    assert.equal(wrong.status, 400);
    const right = await s.call('POST', '/api/v1/auth/login/code', { body: { id: l5.json.requestId, secret: l5.json.secret, code } });
    assert.equal(right.status, 200);
    const fin = await s.call('GET', `/api/v1/auth/login/status?id=${l5.json.requestId}&secret=${l5.json.secret}`);
    assert.ok(fin.json.accessToken);
    assert.equal(u.id.length > 0, true);
  } finally { await s.stop(); }
});
