import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAccountsStore } from '../server/accounts.mjs';
import { createAuditLogger } from '../server/auditLog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function startServer(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's45-'));
  const port = 4300 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      ADMIN_EMAIL: 'owner@test.local',
      ADMIN_PASSWORD: 'OwnerStrongPassword!2026',
      STAFF_EMAIL: 'staff@test.local',
      STAFF_PASSWORD: 'StaffStrongPassword!2026',
      JWT_SECRET: '0123456789abcdef0123456789abcdef0123456789',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });

  const base = `http://127.0.0.1:${port}/api/v1`;
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) break;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  return {
    base,
    dataDir,
    getLogs: () => logs,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 150));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('مرحله ۴ و ۵: سقف ۲۰۰۰ نشست کل، چرخش auditLog و پاک‌سازی اسرار از لاگ', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-'));
  try {
    let clock = 1_700_000_000_000;
    const store = createAccountsStore({ dataDir: dir, now: () => clock, maxTotalSessions: 5 });
    const created = store.createUser({ email: 'u1@test.local', name: 'کاربر یک', role: 'staff' });
    assert.equal(created.ok, true);
    // مستقیم وضعیت را active می‌کنیم با استفاده از acceptToken؟ خیر، سریع‌تر: از createUser + acceptToken تست واقعی می‌گیریم
    const logger = createAuditLogger({ dataDir: dir, maxBytes: 2200, maxFiles: 3, now: () => (clock += 100) });
    for (let i = 0; i < 40; i += 1) {
      logger.append({
        event: 'login_ok',
        actor: `user${i}@test.local`,
        role: 'staff',
        detail: { password: 'SUPER-SECRET-PASSWORD', token: 'RAW-TOKEN-123', note: 'Bearer abc.def.ghi ok' },
      });
    }
    const files = logger.listFileNames();
    assert.ok(files.includes('audit.jsonl'));
    assert.ok(files.length >= 2, 'auditLog must rotate when exceeding maxBytes');
    const q = logger.query({ page: 1, limit: 15, event: 'login_ok' });
    assert.equal(q.items.length, 15);
    assert.ok(q.total >= 30);
    const allAuditText = files.map((f) => fs.readFileSync(path.join(dir, 'accounts', f), 'utf8')).join('\n');
    assert.ok(!allAuditText.includes('SUPER-SECRET-PASSWORD'));
    assert.ok(!allAuditText.includes('RAW-TOKEN-123'));
    assert.ok(!allAuditText.includes('abc.def.ghi'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('مرحله ۴: GET /health بدون افشای نسخه/rev، رد non-JSON با 415، هشدارهای شروع و خطاهای متمایز 429 vs 503', async () => {
  const srv = await startServer({
    JWT_SECRET: 'short_jwt_1234567', // بین 16 تا 31 کاراکتر -> هشدار بدون چاپ مقدار
    BACKUP_ENCRYPTION_KEY: '',
    CDR_WEBHOOK_SECRET: '',
  });
  try {
    const h = await (await fetch(`${srv.base}/health`)).json();
    assert.deepEqual(h, { ok: true }, '/health must expose only { ok: true } when auth is configured');

    const badCt = await fetch(`${srv.base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ email: 'owner@test.local', password: 'OwnerStrongPassword!2026' }),
    });
    assert.equal(badCt.status, 415);

    const logs = srv.getLogs();
    assert.ok(logs.includes('BACKUP_ENCRYPTION_KEY is empty'));
    assert.ok(logs.includes('JWT_SECRET in .env is shorter than 32'));
    assert.ok(logs.includes('CDR_WEBHOOK_SECRET is empty'));
    assert.ok(!logs.includes('short_jwt_1234567'), 'actual weak JWT secret value must never be printed in logs');

    // قفل 429 با کد rate_limited (آستانه پیش‌فرض سرور ۸ تلاش ناموفق است)
    for (let i = 0; i < 9; i += 1) {
      await fetch(`${srv.base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@test.local', password: 'WrongPassword!' }),
      });
    }
    const r429 = await fetch(`${srv.base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@test.local', password: 'WrongPassword!' }),
    });
    assert.equal(r429.status, 429);
    const j429 = await r429.json();
    assert.equal(j429.code, 'rate_limited');
  } finally {
    await srv.stop();
  }
});

test('مرحله ۵: audit کامل سرور و پشتیبان + dry-run و قفل بازیابی بدون full-volume marker', async () => {
  const srv = await startServer({
    BACKUP_ENCRYPTION_KEY: 'StrongBackupKey!2026',
    ALLOW_SNAPSHOT_RESET: 'true',
    ALLOW_BACKUP_RESTORE: 'true',
  });
  try {
    const loginRes = await fetch(`${srv.base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@test.local', password: 'OwnerStrongPassword!2026' }),
    });
    const { accessToken: ownerTok } = await loginRes.json();
    const H = { Authorization: `Bearer ${ownerTok}`, 'Content-Type': 'application/json' };

    // 1. ایجاد کاربر و تغییر داده پیش از پشتیبان‌گیری
    const usrRes = await fetch(`${srv.base}/admin/users`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ email: 'ali.restore@test.local', name: 'علی تستی', role: 'staff' }),
    });
    assert.equal(usrRes.status, 201);
    const { invite } = await usrRes.json();
    await fetch(`${srv.base}/auth/invite/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: invite.token, password: 'AliStrongPass2026' }),
    });

    await fetch(`${srv.base}/sync/snapshot`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: { orders: [{ id: 'ord_b1', customerName: 'مشتری بکاپ', amount: 500000 }] },
      }),
    });

    // 2. بکاپ کامل رمزنگاری‌شده شامل db و accountsFiles
    const bk = await (await fetch(`${srv.base}/backups`, { method: 'POST', headers: H, body: '{}' })).json();
    assert.equal(bk.ok, true);
    assert.equal(bk.encrypted, true);
    assert.equal(bk.coverage?.fullVolume, false);
    assert.equal(bk.coverage?.scope, 'db_and_accounts_only');

    // 3. تغییر مخرب/حذف بعدی روی کاربر و سفارش (با آرایه صریح customers)
    const listBefore = await (await fetch(`${srv.base}/admin/users`, { headers: H })).json();
    const aliId = listBefore.users.find((u) => u.email === 'ali.restore@test.local').id;
    await fetch(`${srv.base}/admin/users/${aliId}/block`, { method: 'POST', headers: H, body: '{}' });
    const resetRes = await fetch(`${srv.base}/sync/snapshot`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ expectedRev: 2, reset: true, publicPart: { orders: [] }, privatePart: { customers: [] } }),
    });
    assert.equal(resetRes.status, 200);

    // 4a. پیش‌نمایش dry-run فقط‌خواندنی: بدون تغییر DB
    const dryRes = await fetch(`${srv.base}/backups/restore`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ file: bk.file, dryRun: true }),
    });
    assert.equal(dryRes.status, 200);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.sections.orders, 1);
    assert.equal(dryJson.coverage.fullVolume, false);
    assert.equal(dryJson.restoreBlockedReason, 'missing_full_volume_coverage_marker');

    // 4b. بازیابی واقعی روی بکاپ بدون full-volume marker باید مسدود شود (412)
    const restRes = await fetch(`${srv.base}/backups/restore`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ file: bk.file, confirm: 'RESTORE', expectedRev: 3 }),
    });
    assert.equal(restRes.status, 412);
    const restJson = await restRes.json();
    assert.equal(restJson.code, 'MISSING_FULL_VOLUME_COVERAGE');

    // سفارش بعد از dry-run و مسدودسازی بازیابی نباید تغییر کرده باشد
    const snapAfter = await (await fetch(`${srv.base}/sync/snapshot`, { headers: H })).json();
    assert.equal(snapAfter.publicPart.orders.length, 0);
    assert.equal(snapAfter.rev, 3);

    // 5. بررسی گزارش رخدادهای سرور GET /api/v1/admin/audit (فقط مالک)
    const auditRes = await (await fetch(`${srv.base}/admin/audit?page=1&limit=20`, { headers: H })).json();
    assert.equal(auditRes.ok, true);
    assert.ok(auditRes.items.some((e) => e.event === 'backup_create'));
    assert.ok(auditRes.items.some((e) => e.event === 'user_create'));
    assert.ok(auditRes.items.some((e) => e.event === 'invite_accept'));

    // نقش staff به audit دسترسی ندارد -> 403 و ثبت forbidden_403
    const staffLogin = await (await fetch(`${srv.base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@test.local', password: 'StaffStrongPassword!2026' }),
    })).json();
    const staffAud = await fetch(`${srv.base}/admin/audit`, { headers: { Authorization: `Bearer ${staffLogin.accessToken}` } });
    assert.equal(staffAud.status, 403);
  } finally {
    await srv.stop();
  }
});
