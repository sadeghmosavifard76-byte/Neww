import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('سرویس‌ورکر: نسخه‌بندی‌شده، بدون کش API، بدون vendor، بدون no-store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-'));
  const port = 3990 + Math.floor(Math.random() * 9);
  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminSecret!2026', JWT_SECRET: 'x'.repeat(32) },
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(`http://127.0.0.1:${port}/sw.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(res.headers.get('cache-control'), /no-cache/);
    assert.equal(res.headers.get('service-worker-allowed'), '/');
    const body = await res.text();
    assert.match(body, /const BUILD = "[0-9a-f]{16}"/);
    const list = JSON.parse(body.match(/const PRECACHE = (\[.*\]);/)[1]);
    assert.ok(list.includes('/index.html'));
    assert.ok(list.includes('/src/app.js'));
    assert.ok(list.some((u) => u.startsWith('/styles/')));
    assert.ok(!list.some((u) => u.startsWith('/vendor/')), 'vendor نباید پیش‌ذخیره شود');
    assert.ok(body.includes("p.startsWith('/api/')"), 'API نباید از کش بیاید');
    const again = await (await fetch(`http://127.0.0.1:${port}/sw.js`)).text();
    assert.equal(again, body, 'نسخه بدون تغییر فایل ثابت است');
    for (const u of list) {
      const r = await fetch(`http://127.0.0.1:${port}${u}`);
      assert.equal(r.status, 200, u);
    }
  } finally {
    child.kill();
  }
});
