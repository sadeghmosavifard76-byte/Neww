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

// ───────────── بخش ۱: ماژول accounts.mjs با ساعت ساختگی ─────────────
test('سیاست رمز عبور', () => {
  assert.ok(checkPasswordPolicy('short1', 'a@b.cc'));
  assert.ok(checkPasswordPolicy('onlyletters-nodigit', 'a@b.cc'));
  assert.ok(checkPasswordPolicy('password1', 'a@b.cc'));
  assert.ok(checkPasswordPolicy('ahmadreza-1234567', 'ahmadreza@b.cc'));
  assert.equal(checkPasswordPolicy(STRONG, 'a@b.cc'), '');
});

test('دعوت‌نامه ۲۴ ساعته منقضی می‌شود و بعد از استفاده باطل است', async () => {
  let t = 1_000_000;
  const store = createAccountsStore({ dataDir: tmp(), now: () => t });
  const a = store.createUser({ email: 'x@example.test', name: 'ایکس', role: 'staff' });
  assert.ok(a.ok);
  t += 24 * 3600_000 + 1;
  const late = await store.acceptToken(a.invite.token, STRONG);
  assert.equal(late.ok, false);
  const re = store.reissueInvite(a.user.id);
  assert.ok(re.ok);
  const ok = await store.acceptToken(re.invite.token, STRONG);
  assert.equal(ok.ok, true);
  const again = await store.acceptToken(re.invite.token, STRONG);
  assert.equal(again.ok, false, 'توکن یک‌بارمصرف است');
});

test('نشست منقضی می‌شود', async () => {
  let t = 5_000_000;
  const store = createAccountsStore({ dataDir: tmp(), now: () => t, sessionTtlMs: 60_000 });
  const c = store.createUser({ email: 'y@example.test', name: 'وای', role: 'viewer' });
  await store.acceptToken(c.invite.token, STRONG);
  const s = store.createSession(c.user.id);
  assert.ok(store.validateSession(s.id, c.user.id));
  t += 61_000;
  assert.equal(store.validateSession(s.id, c.user.id), null);
});

test('نوشتن اتمی و بازیابی از نسخه‌ی .bak وقتی فایل اصلی خراب شود', async () => {
  const dir = tmp();
  const s1 = createAccountsStore({ dataDir: dir });
  s1.createUser({ email: 'a1@example.test', name: 'اول', role: 'staff' });
  s1.createUser({ email: 'a2@example.test', name: 'دوم', role: 'staff' });
  fs.writeFileSync(path.join(dir, 'accounts', 'users.json'), '{ خراب');
  const s2 = createAccountsStore({ dataDir: dir });
  assert.ok(s2.listUsers().length >= 1, 'از نسخه‌ی پشتیبان بازیابی شد');
  assert.ok(fs.readdirSync(path.join(dir, 'accounts')).some((f) => f.includes('.corrupt.')), 'فایل خراب نگه داشته شد');
});

test('هم‌زمانی: ۲۰ ایجاد هم‌زمان با ایمیل‌های متفاوت و ۱۰ ایجاد با یک ایمیل', async () => {
  const store = createAccountsStore({ dataDir: tmp() });
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() =>
    store.createUser({ email: `u${i}@example.test`, name: `کاربر ${i}`, role: 'staff' }))));
  assert.equal(many.filter((r) => r.ok).length, 20);
  const same = await Promise.all(Array.from({ length: 10 }, () => Promise.resolve().then(() =>
    store.createUser({ email: 'same@example.test', name: 'همسان', role: 'staff' }))));
  assert.equal(same.filter((r) => r.ok).length, 1);
  assert.equal(store.listUsers().length, 21);
});

// ───────────── بخش ۲: سرور واقعی ─────────────
test('سناریوی کامل: مالک، کارمند، دعوت، نقش‌ها، غیرفعال‌سازی، نشست‌ها، رمز', async (t) => {
  const dir = tmp();
  const s = await startServer(dir);
  t.after(() => s.stop());

  // ۱) ورود مالک با اطلاعات قبلی
  const tok = await ownerToken(s);
  const me = await s.call('GET', '/api/v1/auth/me', { token: tok });
  assert.equal(me.json.user.role, 'admin');

  // ۲) ایجاد کارمند + لینک دعوت؛ مسیرهای مدیریتی فقط برای مالک
  const noAuth = await s.call('GET', '/api/v1/admin/users');
  assert.equal(noAuth.status, 401);
  const c = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'Sara@Example.test', name: 'سارا', title: 'فروش', role: 'staff' } });
  assert.equal(c.status, 201);
  assert.equal(c.json.user.email, 'sara@example.test');
  assert.equal(c.json.user.status, 'invited');
  assert.match(c.json.invite.path, /^\/#\/invite\//);
  const raw = c.json.invite.token;

  // لیست کاربران، توکن و هش رمز را افشا نمی‌کند
  const list = await s.call('GET', '/api/v1/admin/users', { token: tok });
  assert.ok(!JSON.stringify(list.json).includes(raw));
  assert.ok(!JSON.stringify(list.json).includes('scrypt$'));

  // توکن خام در هیچ فایلی روی دیسک نیست؛ فقط هش آن
  for (const f of fs.readdirSync(path.join(dir, 'accounts'))) {
    assert.ok(!fs.readFileSync(path.join(dir, 'accounts', f), 'utf8').includes(raw), `${f} توکن خام دارد`);
  }

  // قبل از پذیرش دعوت، ورود ممکن نیست
  assert.equal((await login(s, 'sara@example.test', STRONG)).status, 401);

  // ۳) رمز ضعیف رد می‌شود؛ رمز قوی پذیرفته؛ توکن یک‌بارمصرف
  const weak = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: raw, password: 'weak' } });
  assert.equal(weak.status, 400);
  const acc = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: raw, password: STRONG } });
  assert.equal(acc.status, 200);
  const saraTok = acc.json.accessToken;
  assert.equal(acc.json.user.role, 'staff');
  const reuse = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: raw, password: STRONG } });
  assert.equal(reuse.status, 400);

  // ۴) ورود با ایمیل و رمز اختصاصی؛ خطای ورود عمومی و یکسان
  const ok = await login(s, 'sara@example.test', STRONG);
  assert.equal(ok.status, 200);
  const wrongPw = await login(s, 'sara@example.test', 'Wrong-Pass-9999');
  const noUser = await login(s, 'nobody@example.test', 'Wrong-Pass-9999');
  assert.equal(wrongPw.status, 401);
  assert.equal(noUser.status, 401);
  assert.equal(wrongPw.json.error, noUser.json.error);

  // ۵) کنترل دسترسی سمت سرور: کارمند به مسیرهای مدیریتی و پشتیبان دسترسی ندارد
  assert.equal((await s.call('GET', '/api/v1/admin/users', { token: saraTok })).status, 403);
  assert.equal((await s.call('POST', '/api/v1/admin/users', { token: saraTok, body: { email: 'z@example.test', name: 'ز', role: 'staff' } })).status, 403);
  assert.equal((await s.call('GET', '/api/v1/backups', { token: saraTok })).status, 403);

  // ۶) نقش‌ها: بیننده نمی‌تواند snapshot را بنویسد؛ کارمند می‌تواند
  const viewer = await makeActiveUser(s, tok, { email: 'view@example.test', role: 'viewer', name: 'بیننده' });
  assert.equal((await s.call('GET', '/api/v1/sync/snapshot', { token: viewer.token })).status, 200);
  assert.equal((await s.call('PUT', '/api/v1/sync/snapshot', { token: viewer.token, body: { publicPart: {}, privatePart: {} } })).status, 403);
  const put = await s.call('PUT', '/api/v1/sync/snapshot', { token: saraTok, body: { publicPart: {}, privatePart: {} } });
  assert.notEqual(put.status, 403);
  assert.notEqual(put.status, 401);

  // ۷) نقش از ذخیره‌گاه می‌آید: دستکاری payload توکن (بدون کلید) رد می‌شود
  const [h, , sig] = saraTok.split('.');
  const forgedBody = Buffer.from(JSON.stringify({ email: 'sara@example.test', role: 'admin', uid: c.json.user.id, sid: 'x', exp: 9999999999 })).toString('base64url');
  assert.equal((await s.call('GET', '/api/v1/admin/users', { token: `${h}.${forgedBody}.${sig}` })).status, 401);

  // ۸) ایمیل رزرو و نقش مدیر
  assert.equal((await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: OWNER.email, name: 'x', role: 'staff' } })).status, 409);
  assert.equal((await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: STAFF_ENV.email, name: 'x', role: 'staff' } })).status, 409);
  assert.equal((await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'adm@example.test', name: 'x', role: 'admin' } })).status, 400);
  assert.equal((await s.call('PATCH', `/api/v1/admin/users/${c.json.user.id}`, { token: tok, body: { role: 'admin' } })).status, 400);

  // ۹) غیرفعال‌سازی: نشست فعلی فوراً باطل و ورود مجدد بسته
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: saraTok })).status, 200);
  assert.equal((await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/disable`, { token: tok })).status, 200);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: saraTok })).status, 401);
  assert.equal((await login(s, 'sara@example.test', STRONG)).status, 401);

  // فعال‌سازی دوباره: ورود تازه کار می‌کند ولی توکن قدیمی همچنان باطل است
  assert.equal((await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/enable`, { token: tok })).status, 200);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: saraTok })).status, 401);
  const again = await login(s, 'sara@example.test', STRONG);
  assert.equal(again.status, 200);

  // ۱۰) لغو نشست‌ها توسط مالک
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: again.json.accessToken })).status, 200);
  const rv = await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/revoke-sessions`, { token: tok });
  assert.equal(rv.status, 200);
  assert.ok(rv.json.revoked >= 1);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: again.json.accessToken })).status, 401);

  // ۱۱) مسدود کردن
  assert.equal((await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/block`, { token: tok })).status, 200);
  assert.equal((await login(s, 'sara@example.test', STRONG)).status, 401);
  assert.equal((await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/reset-link`, { token: tok })).status, 409);
  await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/enable`, { token: tok });

  // ۱۲) تغییر رمز: رمز فعلی لازم است؛ پس از تغییر رمز قبلی کار نمی‌کند و نشست‌های قبلی باطل‌اند
  const l2 = await login(s, 'sara@example.test', STRONG);
  const wrongOld = await s.call('POST', '/api/v1/auth/password/change', { token: l2.json.accessToken, body: { oldPassword: 'Nope-Nope-1234', newPassword: 'Brand-New-Pass-5678' } });
  assert.equal(wrongOld.status, 400);
  const chg = await s.call('POST', '/api/v1/auth/password/change', { token: l2.json.accessToken, body: { oldPassword: STRONG, newPassword: 'Brand-New-Pass-5678' } });
  assert.equal(chg.status, 200);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: l2.json.accessToken })).status, 401, 'توکن قبلی باطل');
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: chg.json.accessToken })).status, 200, 'توکن تازه معتبر');
  assert.equal((await login(s, 'sara@example.test', STRONG)).status, 401);
  assert.equal((await login(s, 'sara@example.test', 'Brand-New-Pass-5678')).status, 200);

  // ۱۳) بازنشانی رمز با لینک مدیر
  const rs = await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/reset-link`, { token: tok });
  assert.equal(rs.status, 200);
  const rsAcc = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: rs.json.invite.token, password: 'After-Reset-Pass-4321' } });
  assert.equal(rsAcc.status, 200);
  assert.equal((await login(s, 'sara@example.test', 'Brand-New-Pass-5678')).status, 401);
  assert.equal((await login(s, 'sara@example.test', 'After-Reset-Pass-4321')).status, 200);

  // ۱۴) خروج: نشست در سرور باطل می‌شود
  const l3 = await login(s, 'sara@example.test', 'After-Reset-Pass-4321');
  assert.equal((await s.call('POST', '/api/v1/auth/logout', { token: l3.json.accessToken })).status, 200);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: l3.json.accessToken })).status, 401);

  // خروجی سرور رمز یا توکن خام نداشته باشد
  const out = s.getOutput();
  for (const secret of [STRONG, raw, 'Brand-New-Pass-5678', 'After-Reset-Pass-4321']) assert.ok(!out.includes(secret));
});

test('حساب‌های محیطی (ADMIN و STAFF) بدون تغییر کار می‌کنند و کنار کاربران جدید می‌مانند', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  const staff = await login(s, STAFF_ENV.email, STAFF_ENV.password);
  assert.equal(staff.status, 200);
  assert.equal(staff.json.user.role, 'staff');
  assert.equal((await s.call('GET', '/api/v1/admin/users', { token: staff.json.accessToken })).status, 403);
  assert.equal((await s.call('GET', '/api/v1/sync/snapshot', { token: staff.json.accessToken })).status, 200);
  const tok = await ownerToken(s);
  await makeActiveUser(s, tok, { email: 'new1@example.test' });
  assert.equal((await login(s, STAFF_ENV.email, STAFF_ENV.password)).status, 200);
  const ch = await s.call('POST', '/api/v1/auth/password/change', { token: staff.json.accessToken, body: { oldPassword: 'a', newPassword: 'b' } });
  assert.equal(ch.status, 400);
  assert.equal(ch.json.code, 'env_account');
  assert.equal((await s.call('POST', '/api/v1/auth/logout', { token: staff.json.accessToken })).status, 200);
});

test('مالک را نمی‌شود با شناسه‌ی ساختگی حذف یا تنزل داد', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  const tok = await ownerToken(s);
  for (const id of ['usr_000000000000000000000000', 'admin', OWNER.email, '../x']) {
    const r = await s.call('POST', `/api/v1/admin/users/${encodeURIComponent(id)}/delete`, { token: tok });
    assert.equal(r.status, 404);
  }
  assert.equal((await login(s, OWNER.email, OWNER.password)).status, 200);
});

test('حذف کاربر: ورود بسته، دعوت باطل، ایمیل قابل استفاده‌ی دوباره نیست و سابقه می‌ماند', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  const tok = await ownerToken(s);
  const u = await makeActiveUser(s, tok, { email: 'del@example.test' });
  assert.equal((await s.call('POST', `/api/v1/admin/users/${u.id}/delete`, { token: tok })).status, 200);
  assert.equal((await login(s, 'del@example.test', STRONG)).status, 401);
  assert.equal((await s.call('GET', '/api/v1/auth/me', { token: u.token })).status, 401);
  const again = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'del@example.test', name: 'دوباره', role: 'staff' } });
  assert.equal(again.status, 409);
  const raw = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'accounts', 'users.json'), 'utf8'));
  assert.equal(raw.users.find((x) => x.id === u.id).status, 'deleted', 'سابقه‌ی کاربر حفظ شد');
});

test('دعوت‌نامه: ارسال مجدد توکن قبلی را باطل می‌کند و مالک می‌تواند لغوش کند', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  const tok = await ownerToken(s);
  const c = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'inv@example.test', name: 'دعوتی', role: 'viewer' } });
  const first = c.json.invite.token;
  const re = await s.call('POST', `/api/v1/admin/users/${c.json.user.id}/invite`, { token: tok });
  assert.equal(re.status, 200);
  assert.equal((await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: first, password: STRONG } })).status, 400);
  const second = re.json.invite;
  const rev = await s.call('POST', `/api/v1/admin/invites/${second.inviteId}/revoke`, { token: tok });
  assert.equal(rev.status, 200);
  assert.equal((await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: second.token, password: STRONG } })).status, 400);
  assert.equal((await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: 'x'.repeat(43), password: STRONG } })).status, 400);
});

test('دو پذیرش هم‌زمان با یک توکن: فقط یکی موفق می‌شود', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  const tok = await ownerToken(s);
  const c = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'race@example.test', name: 'رقابت', role: 'staff' } });
  const body = { token: c.json.invite.token, password: STRONG };
  const rs = await Promise.all(Array.from({ length: 6 }, () => s.call('POST', '/api/v1/auth/invite/accept', { body })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
});

test('محدودیت تلاش: توکن دعوت نامعتبر بارها → ۴۲۹', async (t) => {
  const s = await startServer(tmp());
  t.after(() => s.stop());
  let last = 0;
  for (let i = 0; i < 30; i += 1) {
    last = (await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: `bad-${i}-`.padEnd(40, 'x'), password: STRONG } })).status;
    if (last === 429) break;
  }
  assert.equal(last, 429);
});

test('پایداری: بعد از راه‌اندازی دوباره سرور، کاربر، رمز و دعوت‌ها می‌مانند', async (t) => {
  const dir = tmp();
  let s = await startServer(dir);
  const tok = await ownerToken(s);
  await makeActiveUser(s, tok, { email: 'keep@example.test' });
  const pending = await s.call('POST', '/api/v1/admin/users', { token: tok, body: { email: 'pending@example.test', name: 'منتظر', role: 'viewer' } });
  await s.stop();
  s = await startServer(dir);
  t.after(() => s.stop());
  assert.equal((await login(s, 'keep@example.test', STRONG)).status, 200);
  const acc = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: pending.json.invite.token, password: STRONG } });
  assert.equal(acc.status, 200);
});

test('فایل‌های حساب‌ها در مسیر عمومی وب نیستند و مجوز 600 دارند', async (t) => {
  const dir = tmp();
  const s = await startServer(dir);
  t.after(() => s.stop());
  const tok = await ownerToken(s);
  await makeActiveUser(s, tok, { email: 'perm@example.test' });
  for (const p of ['/accounts/users.json', '/data/accounts/users.json', '/users.json', '/../accounts/users.json']) {
    const r = await fetch(s.base + p);
    const txt = await r.text();
    assert.ok(!txt.includes('perm@example.test'), `${p} فایل کاربران را نشان داد`);
  }
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(dir, 'accounts', 'users.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  }
});
