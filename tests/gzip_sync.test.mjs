import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

test('sync accepts gzip bodies, rejects bad gzip, returns gzip on GET', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gz-'));
  const port = 3961;
  const srv = spawn('node', ['server/server.mjs'], {
    env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir, ADMIN_PASSWORD: 'adm-test-1', JWT_SECRET: 'z'.repeat(40) },
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 1200));
    const base = `http://127.0.0.1:${port}/api/v1`;
    const login = await (await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@emperor.local', password: 'adm-test-1' }),
    })).json();
    const H = { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' };
    const cur = await (await fetch(`${base}/sync/snapshot`, { headers: H })).json();
    const big = { publicPart: { orders: Array.from({ length: 3000 }, (_, i) => ({ id: `o${i}`, name: 'x'.repeat(40) })) }, privatePart: {}, expectedRev: cur.rev };
    const gz = zlib.gzipSync(JSON.stringify(big));
    const ok = await fetch(`${base}/sync/snapshot`, { method: 'PUT', headers: { ...H, 'Content-Encoding': 'gzip' }, body: gz });
    assert.equal(ok.status, 200);
    const bad = await fetch(`${base}/sync/snapshot`, { method: 'PUT', headers: { ...H, 'Content-Encoding': 'gzip' }, body: Buffer.from('not gzip') });
    assert.equal(bad.status, 400);
    const bomb = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024, 32));
    const tooBig = await fetch(`${base}/sync/snapshot`, { method: 'PUT', headers: { ...H, 'Content-Encoding': 'gzip' }, body: bomb });
    assert.equal(tooBig.status, 413);
    const got = await fetch(`${base}/sync/snapshot`, { headers: { ...H, 'Accept-Encoding': 'gzip' } });
    assert.equal(got.status, 200);
    const j = await got.json();
    assert.equal(j.publicPart.orders.length, 3000);
  } finally {
    srv.kill();
  }
});
