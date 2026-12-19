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


const SECRET = 'live-secret-for-tests-0123456789';

test('دسترسی دقیق هر کاربر در سرور اعمال می‌شود و چت با نام حساب ثبت می‌شود', async () => {
  const s = await startServer(tmp(), { CDR_WEBHOOK_SECRET: SECRET });
  try {
    const tok = await ownerToken(s);
    // مدیر یک سفارش و یک مشتری روی سرور می‌گذارد
    const put = await s.call('PUT', '/api/v1/sync/snapshot', { token: tok, body: {
      publicPart: { orders: [{ id: 'o1', phone: '09121234567', customerName: 'الف', address: 'تهران', date: '1405/09/01', amount: 5000000, status: 'pending', buyCost: 100 }] },
      privatePart: { customers: [{ id: 'c1', name: 'الف' }], teamChat: { messages: [] } },
    } });
    assert.equal(put.status, 200, JSON.stringify(put.json));

    const packer = await makeActiveUser(s, tok, { email: 'packer@example.test', name: 'مسئول بسته‌بندی' });
    // پیش از تعیین دسترسی: الگوی ثابت کارمند، مشتریان را می‌بیند
    const g0 = await s.call('GET', '/api/v1/sync/snapshot', { token: packer.token });
    assert.ok(g0.json.privatePart.customers, 'الگوی ثابت کارمند مشتریان را می‌بیند');

    const patch = await s.call('PATCH', `/api/v1/admin/users/${packer.id}`, { token: tok, body: {
      permissions: ['today.view', 'orders.view', 'packing.view', 'packing.update', 'w.pack', 'chat.use'],
      sections: ['o', 'w', 'v2', 'w1'], roleKey: 'packer',
    } });
    assert.equal(patch.status, 200, JSON.stringify(patch.json));
    assert.deepEqual(patch.json.user.permissions.includes('packing.view'), true);

    // نشست قبلی بسته شده و باید دوباره وارد شود
    const old = await s.call('GET', '/api/v1/sync/snapshot', { token: packer.token });
    assert.equal(old.status, 401);
    const re = await login(s, 'packer@example.test', STRONG);
    assert.equal(re.status, 200);
    assert.equal(re.json.user.roleKey, 'packer');
    assert.ok(re.json.user.permissions.includes('w.pack'));

    const g1 = await s.call('GET', '/api/v1/sync/snapshot', { token: re.json.accessToken });
    assert.equal(g1.status, 200);
    const o = g1.json.publicPart.orders[0];
    assert.equal(o.phone, '***', 'شماره مشتری برای مسئول بسته‌بندی پوشیده است');
    assert.equal(o.address, '***');
    assert.equal(o.buyCost, undefined, 'قیمت خرید حذف می‌شود');
    assert.equal(g1.json.privatePart.customers, undefined, 'مشتریان بسته است');
    assert.equal(g1.json.privatePart.accData, undefined);

    // چت: فرستنده را سرور از روی حساب تعیین می‌کند
    const chat = await s.call('PUT', '/api/v1/sync/snapshot', { token: re.json.accessToken, body: {
      expectedRev: g1.json.rev,
      privatePart: { teamChat: { messages: [{ id: 'm1', channelId: 'ch_general', sender: 'مدیر', body: 'سلام', createdAt: Date.now() }] } },
    } });
    assert.equal(chat.status, 200, JSON.stringify(chat.json));
    const adminView = await s.call('GET', '/api/v1/sync/snapshot', { token: tok });
    const m = adminView.json.privatePart.teamChat.messages.find((x) => x.id === 'm1');
    assert.equal(m.sender, 'مسئول بسته‌بندی', 'جعل نام فرستنده ممکن نیست');
  } finally { await s.stop(); }
});

test('تماس زنده: ringing → lookup → گزارش سریع → ack', async () => {
  const s = await startServer(tmp(), { CDR_WEBHOOK_SECRET: SECRET });
  try {
    const tok = await ownerToken(s);
    await s.call('PUT', '/api/v1/sync/snapshot', { token: tok, body: {
      publicPart: { orders: [{ id: 'o1', phone: '09121234567', customerName: 'علی رضایی', date: '1405/09/01', amount: 5000000, status: 'delivered', product: 'کیف' }] },
    } });
    const hook = (b) => s.call('POST', `/api/v1/cdr/telefonchy/${SECRET}`, { body: b });
    await hook({ event: 'ringing', unique_id: '1766000000.1', type: 'inbound', src: '989121234567', dst: '1001', did: '' });
    const ev = await s.call('GET', '/api/v1/live/events?after=0', { token: tok });
    assert.equal(ev.status, 200);
    assert.equal(ev.json.items[0].type, 'ringing');
    assert.equal(ev.json.active.length, 1);
    assert.equal(ev.json.active[0].phone, '989121234567');

    const lk = await s.call('GET', '/api/v1/live/lookup?phone=09121234567', { token: tok });
    assert.equal(lk.json.found, true);
    assert.equal(lk.json.name, 'علی رضایی');
    assert.equal(lk.json.orderCount, 1);

    const rep = await s.call('POST', '/api/v1/live/report', { token: tok, body: { phone: '09121234567', name: 'علی', topic: 'پیگیری ارسال', result: 'پاسخ داد', summary: 'ارسال شد', followUpDays: 3 } });
    assert.equal(rep.status, 200);
    const list = await s.call('GET', '/api/v1/live/reports', { token: tok });
    assert.equal(list.json.items.length, 1);
    const ack = await s.call('POST', '/api/v1/live/reports/ack', { token: tok, body: { ids: [list.json.items[0].id] } });
    assert.equal(ack.json.left, 0);

    await hook({ event: 'hangup', unique_id: '1766000000.1', type: 'inbound', src: '989121234567', dst: '1001', disposition: 'ANSWERED', billsec: 30, duration: 35 });
    const ev2 = await s.call('GET', `/api/v1/live/events?after=${ev.json.seq}`, { token: tok });
    assert.equal(ev2.json.items[0].type, 'ended');
    assert.equal(ev2.json.active.length, 0);

    const anon = await s.call('GET', '/api/v1/live/events');
    assert.equal(anon.status, 401);
  } finally { await s.stop(); }
});
