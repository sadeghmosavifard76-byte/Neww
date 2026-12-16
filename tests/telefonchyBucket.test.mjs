import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAllCustomerProfiles, buildDailyCallQueue, crmRepo, normalizePbxCallRecord } from '../web/src/core/crmEngine.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('تماس ورودی تلفنچی در دسته‌ی «ورودی از تلفنچی» می‌آید و برچسب via حفظ می‌شود', () => {
  const norm = normalizePbxCallRecord({ id: 'x1', phone: '989121110000', date: '1405/09/25', time: '10:00:00', direction: 'inbound', durationSec: 30, missed: false, via: 'telefonchy' });
  assert.equal(norm.via, 'telefonchy');
  assert.equal(normalizePbxCallRecord({ id: 'x2', phone: '989121110000', date: '1405/09/25', direction: 'inbound', via: 'evil' }).via, undefined);

  const today = toJalaliISO();
  const snap = crmRepo.exportSnapshot();
  crmRepo.importSnapshot({ ...snap, pbxCalls: [
    { id: 't1', phone: '989121110000', date: today, time: '10:00:00', direction: 'inbound', durationSec: 30, missed: false, extName: '1', via: 'telefonchy' },
    { id: 't2', phone: '989122220000', date: today, time: '11:00:00', direction: 'inbound', durationSec: 30, missed: false, extName: '1' },
  ] }, { merge: false });
  const state = { settings: {}, customers: [], calls: [], orders: [
    { id: 'o1', phone: '09121110000', customerName: 'الف', date: today, amount: 1, status: 'shipped', archived: false },
    { id: 'o2', phone: '09122220000', customerName: 'ب', date: today, amount: 1, status: 'shipped', archived: false },
  ] };
  const q = buildDailyCallQueue(buildAllCustomerProfiles(state));
  const rows = q.telefonchy_in.map((r) => r.phone);
  assert.deepEqual(rows, ['989121110000']);
  crmRepo.importSnapshot(snap, { merge: false });
});

test('پراکسی تلفنچی: بدون توکن ۴۱۲ و بدون ورود ۴۰۱ می‌دهد و توکن هرگز برنمی‌گردد', async () => {
  const { spawn } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-'));
  const port = 3950 + Math.floor(Math.random() * 40);
  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminSecret!2026', JWT_SECRET: 'x'.repeat(32), CDR_WEBHOOK_SECRET: '' },
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const base = `http://127.0.0.1:${port}/api/v1`;
    assert.equal((await fetch(`${base}/telefonchy/call?call_id=abc.123`)).status, 401);
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' }, body: JSON.stringify({ email: 'admin@test.local', password: 'AdminSecret!2026' }) });
    const { accessToken: token } = await login.json();
    const H = { Authorization: `Bearer ${token}`, 'X-Requested-With': 'EmperorLeatherApp' };
    assert.equal((await fetch(`${base}/telefonchy/call?call_id=abc.123`, { headers: H })).status, 412);
    assert.equal((await fetch(`${base}/telefonchy/call?call_id=../x`, { headers: H })).status, 400);
    const put = await fetch(`${base}/telefonchy/config`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'SECRET-TOKEN-VALUE' }) });
    assert.equal(put.status, 200);
    const cfg = await (await fetch(`${base}/telefonchy/config`, { headers: H })).text();
    assert.ok(!cfg.includes('SECRET-TOKEN-VALUE'));
    assert.ok(cfg.includes('"configured":true'));
  } finally {
    child.kill();
  }
});
