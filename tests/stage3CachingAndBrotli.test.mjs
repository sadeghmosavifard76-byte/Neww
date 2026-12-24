import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

function httpGetRaw(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
  });
}

function httpPostJson(url, bodyObj, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const req = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

test('Stage 3: Brotli static/JSON compression and immutable ?v= caching headers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epanel-stage3-'));
  const port = 18000 + Math.floor(Math.random() * 10000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminPw = 'S3cure!Stage3Test#2026';

  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: tmpDir,
      ADMIN_PASSWORD: adminPw,
      STAFF_PASSWORD: 'Staff!Stage3Test#2026',
      VIEWER_PASSWORD: 'Viewer!Stage3Test#2026',
      JWT_SECRET: 'stage3-test-jwt-secret-key-0123456789abcdef',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timeout')), 8000);
      child.stdout.on('data', (buf) => {
        if (String(buf).includes('listening')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    // 1. HTML stays no-cache and supports Brotli
    const htmlRes = await httpGetRaw(`${baseUrl}/`, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['cache-control'], 'no-cache');
    assert.equal(htmlRes.headers['content-encoding'], 'br');
    const htmlText = zlib.brotliDecompressSync(htmlRes.body).toString('utf8');
    assert.match(htmlText, /app\.js\?v=9\.3/);

    // 2. Versioned JS gets immutable cache + Brotli
    const jsImm = await httpGetRaw(`${baseUrl}/src/app.js?v=9.3`, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(jsImm.status, 200);
    assert.equal(jsImm.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(jsImm.headers['content-encoding'], 'br');
    assert.ok(jsImm.body.length < fs.statSync('web/src/app.js').size / 2, 'Brotli JS should shrink >50%');

    // 3. Unversioned JS stays no-cache and falls back to gzip when br is omitted
    const jsGz = await httpGetRaw(`${baseUrl}/src/app.js`, { 'Accept-Encoding': 'gzip' });
    assert.equal(jsGz.status, 200);
    assert.equal(jsGz.headers['cache-control'], 'no-cache');
    assert.equal(jsGz.headers['content-encoding'], 'gzip');
    assert.ok(zlib.gunzipSync(jsGz.body).toString('utf8').length > 10000);

    // 4. Versioned CSS gets immutable cache + Brotli
    const cssImm = await httpGetRaw(`${baseUrl}/styles/components.css?v=9.3`, { 'Accept-Encoding': 'br' });
    assert.equal(cssImm.status, 200);
    assert.equal(cssImm.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(cssImm.headers['content-encoding'], 'br');
    assert.ok(cssImm.body.length < 60000, `components.css brotli should be < 60KB, got ${cssImm.body.length}`);

    // 5. Large API JSON keeps no-store and negotiates Brotli
    const loginRes = await httpPostJson(`${baseUrl}/api/v1/auth/login`, {
      email: 'admin@emperor.local',
      password: adminPw,
    });
    assert.equal(loginRes.status, 200);
    const loginJson = JSON.parse(loginRes.body.toString('utf8'));
    const token = loginJson.accessToken;
    assert.ok(token, `Expected accessToken in login response, got: ${Object.keys(loginJson).join(',')}`);
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'EmperorLeatherApp',
    };

    const curRes = await httpGetRaw(`${baseUrl}/api/v1/sync/snapshot`, authHeaders);
    assert.equal(curRes.status, 200);
    const curJson = JSON.parse(curRes.body.toString('utf8'));

    // Seed enough data via PUT /api/v1/sync/snapshot to exceed 2048B threshold
    const bigOrders = Array.from({ length: 40 }, (_, i) => ({
      id: `o_br_${i}`,
      orderCode: String(1000 + i),
      customerName: `مشتری تستی شماره ${i} برای فشرده‌سازی بروتلی`,
      phone: `0912000${String(i).padStart(4, '0')}`,
      amount: 1_500_000,
      status: 'pending',
    }));
    const putReq = await new Promise((resolve, reject) => {
      const data = Buffer.from(
        JSON.stringify({ publicPart: { orders: bigOrders }, privatePart: {}, expectedRev: curJson.rev }),
        'utf8'
      );
      const r = http.request(`${baseUrl}/api/v1/sync/snapshot`, {
        method: 'PUT',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'Content-Length': data.length,
        },
      }, (res) => {
        const ch = [];
        res.on('data', (c) => ch.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(ch) }));
      });
      r.on('error', reject);
      r.write(data);
      r.end();
    });
    assert.equal(putReq.status, 200);

    const apiBr = await httpGetRaw(`${baseUrl}/api/v1/sync/snapshot`, {
      ...authHeaders,
      'Accept-Encoding': 'br, gzip',
    });
    assert.equal(apiBr.status, 200);
    assert.equal(apiBr.headers['cache-control'], 'no-store');
    assert.equal(apiBr.headers['content-encoding'], 'br');
    const apiJson = JSON.parse(zlib.brotliDecompressSync(apiBr.body).toString('utf8'));
    assert.equal(apiJson.publicPart.orders.length, 40);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 3: accountingSubTabs split into 5 lazy-loaded modules with thin facade', () => {
  const facadeStat = fs.statSync('web/src/modules/accountingSubTabs.js');
  assert.ok(facadeStat.size < 2000, `Expected thin facade < 2KB, got ${facadeStat.size}`);

  const expectedTabs = ['receivablesTab.js', 'suppliersTab.js', 'bankChequeTab.js', 'ledgerTab.js', 'reportsAuditTab.js', 'shared.js'];
  for (const f of expectedTabs) {
    const p = path.join('web/src/modules/accountingTabs', f);
    assert.ok(fs.existsSync(p), `Missing split tab module: ${p}`);
  }

  const accSrc = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
  assert.match(accSrc, /import\('\.\/accountingTabs\/receivablesTab\.js'\)/);
  assert.match(accSrc, /import\('\.\/accountingTabs\/suppliersTab\.js'\)/);
  assert.match(accSrc, /import\('\.\/accountingTabs\/bankChequeTab\.js'\)/);
  assert.match(accSrc, /import\('\.\/accountingTabs\/ledgerTab\.js'\)/);
  assert.match(accSrc, /import\('\.\/accountingTabs\/reportsAuditTab\.js'\)/);
  assert.ok(!accSrc.includes("from './accountingSubTabs.js'"), 'accounting.js must not statically import full facade');
});
