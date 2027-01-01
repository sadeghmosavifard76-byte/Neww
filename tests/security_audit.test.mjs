import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

import {
  esc,
  safeUrl,
  safeImageDataUrl,
  sanitizeCsvCell,
  safeJsonParse,
  sessionStore,
} from '../web/src/core/security.js';
import { displayJalali } from '../web/src/core/jalali.js';
import { store } from '../web/src/core/store.js';
import { buildOrdersTsvString } from '../web/src/services/importExport.js';
import { buildSellerLinkUrl } from '../web/src/modules/ordersLinkModal.js';
import { getSupabaseConfig, extractCustomersFromTables } from '../server/supabaseCustomers.mjs';

function startTestServer(envOverrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-sec-'));
  const port = 33000 + Math.floor(Math.random() * 15000);
  const child = spawn(process.execPath, [path.resolve('server/server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminTestPassword!99',
      STAFF_EMAIL: 'staff@test.local',
      STAFF_PASSWORD: 'StaffTestPassword!99',
      VIEWER_EMAIL: 'viewer@test.local',
      VIEWER_PASSWORD: 'ViewerTestPassword!99',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
    child.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code})`));
    });
  });

  return {
    baseUrl,
    tmpDir,
    ready,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('XSS escaping neutralizes HTML markup and attribute breakouts', () => {
  const sample = `"><img src=x onerror=alert(1)><script>x</script>'/\``;
  const escaped = esc(sample);
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped.includes("'"), false);
  assert.equal(escaped.includes('`'), false);
});

test('safeUrl blocks dangerous schemes and embedded credentials while permitting safe links', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('  JaVaScRiPt:alert(1)'), '#');
  assert.equal(safeUrl('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(safeUrl('https://user:pass@example.com/path'), '#');
  assert.equal(safeUrl('https://tracking.post.ir/?id=12345'), 'https://tracking.post.ir/?id=12345');
  assert.equal(safeUrl('tel:+989121234567'), 'tel:+989121234567');
});

test('safeImageDataUrl allows raster base64 images and rejects SVG and non-image URLs', () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(safeImageDataUrl(validPng), validPng);
  assert.equal(safeImageDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), '');
  assert.equal(safeImageDataUrl('javascript:alert(1)'), '');
  assert.equal(safeImageDataUrl('https://evil.example/a.png'), '');
});

test('CSV and TSV export neutralize formula injection prefixes including control chars and pipe', () => {
  assert.equal(sanitizeCsvCell('=CMD()'), `"'=CMD()"`);
  assert.equal(sanitizeCsvCell('+1+2'), `"'+1+2"`);
  assert.equal(sanitizeCsvCell('-SUM(A1:A2)'), `"'-SUM(A1:A2)"`);
  assert.equal(sanitizeCsvCell('@HYPERLINK("x")'), `"'@HYPERLINK(""x"")"`);
  assert.equal(sanitizeCsvCell('|calc'), `"'|calc"`);
  assert.equal(sanitizeCsvCell('\u0000=1+1'), `"'=1+1"`);

  const tsv = buildOrdersTsvString([
    {
      code: 1001,
      date: '1405-01-01',
      customerName: '=HYPERLINK("https://example.com")',
      phone: '09120000001',
      city: '|تهران',
      product: '+نیم‌بوت',
      color: '-مشکی',
      size: '@42',
      amount: 1000000,
      seller: 'سارا',
      supplier: 'کارگاه',
      status: 'pending',
    },
  ]);
  assert.ok(tsv.includes("'=HYPERLINK"));
  assert.ok(tsv.includes("'|تهران"));
  assert.ok(tsv.includes("'+نیم‌بوت"));
  assert.ok(tsv.includes("'-مشکی"));
  assert.ok(tsv.includes("'@42"));
});

test('safeJsonParse strips __proto__, constructor, and prototype keys', () => {
  const parsed = safeJsonParse('{"ok":1,"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"x":1}}', {});
  assert.equal(parsed.ok, 1);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'prototype'), false);
});

test('buildSellerLinkUrl enforces HTTPS (except localhost) and blocks credentials/scripts', () => {
  assert.equal(buildSellerLinkUrl('javascript:alert(1)', 'سارا'), '');
  assert.equal(buildSellerLinkUrl('http://shop.example.ir/form', 'سارا'), '');
  assert.equal(buildSellerLinkUrl('https://user:pass@shop.example.ir/form', 'سارا'), '');
  assert.ok(buildSellerLinkUrl('https://shop.example.ir/form', 'سارا').startsWith('https://shop.example.ir/form?s='));
  assert.ok(buildSellerLinkUrl('http://localhost:3000/form', 'سارا').startsWith('http://localhost:3000/form?s='));
});

test('store.getRoleState binds strictly to authenticated session role and ignores local tampering', () => {
  const prevRole = store.getState().settings.activeRoleKey;
  try {
    store.update((s) => {
      s.settings.activeRoleKey = 'admin';
    });
    sessionStore.set({
      accessToken: 'tok_test',
      user: { email: 'staff@test.local', role: 'staff' },
      expiresIn: 3600,
    });
    const roleState = store.getRoleState();
    assert.equal(roleState.isAdmin, false);
    assert.equal(roleState.role, 'operator');
  } finally {
    sessionStore.clear();
    store.update((s) => {
      s.settings.activeRoleKey = prevRole;
    });
  }
});

test('server.mjs security hardening: headers, no wildcard CORS, 128-bit link IDs, JWT alg check, prototype pollution and RBAC guard', async () => {
  const srv = startTestServer({ ALLOWED_ORIGINS: '*,https://trusted.emperor.ir' });
  await srv.ready;

  try {
    // 1. Security headers + wildcard CORS blocked + trusted origin allowed
    const hUntrusted = await fetch(`${srv.baseUrl}/api/v1/health`, {
      headers: { Origin: 'https://untrusted.example' },
    });
    assert.equal(hUntrusted.status, 200);
    assert.equal(hUntrusted.headers.get('access-control-allow-origin'), null);
    assert.equal(hUntrusted.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(hUntrusted.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(hUntrusted.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(hUntrusted.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.ok(hUntrusted.headers.get('permissions-policy')?.includes('camera=(self)'));
    assert.equal(hUntrusted.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");

    const hTrusted = await fetch(`${srv.baseUrl}/api/v1/health`, {
      headers: { Origin: 'https://trusted.emperor.ir' },
    });
    assert.equal(hTrusted.headers.get('access-control-allow-origin'), 'https://trusted.emperor.ir');

    // 2. Reject alg:none JWT token
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const algNoneBody = Buffer.from(JSON.stringify({ email: 'admin@test.local', role: 'admin', exp: 9999999999 })).toString('base64url');
    const forgedRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${algNoneHeader}.${algNoneBody}.` },
    });
    assert.equal(forgedRes.status, 401);

    // 3. Public link-order rejects SVG and issues unpredictable 128-bit ID on valid raster order
    const svgRes = await fetch(`${srv.baseUrl}/api/v1/link-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'علی',
        phone: '09121112233',
        product: 'کفش چرم',
        amount: 2500000,
        photo: 'data:image/svg+xml;base64,PHN2Zy8+',
      }),
    });
    assert.equal(svgRes.status, 400);

    const okLinkRes = await fetch(`${srv.baseUrl}/api/v1/link-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'علی',
        phone: '09121112233',
        product: 'کفش چرم',
        amount: 2500000,
      }),
    });
    assert.equal(okLinkRes.status, 201);
    const okLinkData = await okLinkRes.json();
    assert.match(okLinkData.id, /^lnk_[0-9a-f]{32}$/);

    // 4. Staff login -> PUT snapshot strips __proto__ and blocks restricted keys (users/roles/settings)
    const loginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@test.local', password: 'StaffTestPassword!99' }),
    });
    assert.equal(loginRes.status, 200);
    const { accessToken: staffToken } = await loginRes.json();

    const snapBefore = await (await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    })).json();

    const putRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        expectedRev: snapBefore.rev,
        publicPart: {
          orders: [],
          users: [{ email: 'attacker@evil.local', role: 'admin' }],
          roles: { staff: 'admin' },
          settings: { activeRoleKey: 'admin' },
          '__proto__': { polluted: true },
        },
        privatePart: {
          expenses: [{ id: 'exp_injected', amount: 1 }],
        },
      }),
    });
    assert.equal(putRes.status, 403);
    assert.equal((await putRes.json()).code, 'ACCOUNTING_FORBIDDEN');

    const safePutRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        expectedRev: snapBefore.rev,
        publicPart: {
          orders: [],
          users: [{ email: 'attacker@evil.local', role: 'admin' }],
          roles: { staff: 'admin' },
          settings: { activeRoleKey: 'admin' },
          '__proto__': { polluted: true },
        },
      }),
    });
    assert.equal(safePutRes.status, 200);

    // Admin inspects persisted snapshot: no users/roles/settings injected, no privatePart overwritten
    const adminLogin = await (await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'AdminTestPassword!99' }),
    })).json();

    const snapAfter = await (await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${adminLogin.accessToken}` },
    })).json();
    assert.equal(snapAfter.publicPart.users, undefined);
    assert.equal(snapAfter.publicPart.roles, undefined);
    assert.equal(snapAfter.publicPart.settings, undefined);
    assert.equal(snapAfter.privatePart.expenses, undefined);

    // 5. Oversized login body rejected with 413
    const hugeRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(5000) }),
    });
    assert.equal(hugeRes.status, 413);
  } finally {
    await srv.stop();
  }
});

test('server.mjs Prompt 2 verification: viewer RBAC 403, missing expectedRev 409, corrupt DB 503, 50 wrong-password lockout, and bulk link-order rate limit', async () => {
  const srv = startTestServer({ LINK_RATE_MAX: '5', API_RATE_MAX: '400' });
  await srv.ready;

  try {
    // 1. Admin seeds public + private data (including an XSS string to confirm escaping on output)
    const adminLoginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'AdminTestPassword!99' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const { accessToken: adminToken } = await adminLoginRes.json();

    const seedPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: {
          orders: [{ id: 'ord_xss', customerName: '<img src=x onerror=alert(1)>', product: 'کیف چرم' }],
        },
        privatePart: {
          accData: { expenses: [{ id: 'exp_1', amount: 9000000, note: 'محرمانه مدیر' }] },
        },
      }),
    });
    assert.equal(seedPut.status, 200);
    const seeded = await seedPut.json();
    assert.equal(seeded.rev, 2);

    // 2. PUT without expectedRev on rev > 1 must be rejected with 409 Conflict
    const noRevPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ publicPart: { orders: [] } }),
    });
    assert.equal(noRevPut.status, 409);

    // 3. Read-only viewer role: GET allowed (publicPart only, privatePart empty), PUT & backups rejected with 403
    const viewerLoginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@test.local', password: 'ViewerTestPassword!99' }),
    });
    assert.equal(viewerLoginRes.status, 200);
    const { accessToken: viewerToken, user: viewerUser } = await viewerLoginRes.json();
    assert.equal(viewerUser.role, 'viewer');
    assert.equal(viewerUser.hasPrivateAccess, false);

    const viewerSnapRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerSnapRes.status, 200);
    const viewerSnap = await viewerSnapRes.json();
    assert.equal(viewerSnap.publicPart.orders.length, 1);
    assert.deepEqual(viewerSnap.privatePart, {});
    assert.equal(esc(viewerSnap.publicPart.orders[0].customerName).includes('<img'), false);

    const viewerPutRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ expectedRev: viewerSnap.rev, publicPart: { orders: [] } }),
    });
    assert.equal(viewerPutRes.status, 403);

    const viewerBackupPost = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerBackupPost.status, 403);

    const viewerBackupGet = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerBackupGet.status, 403);

    // 4. Bulk fake link-orders flood must hit 429 rate-limit
    const linkStatuses = [];
    for (let i = 0; i < 8; i += 1) {
      const r = await fetch(`${srv.baseUrl}/api/v1/link-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `تست ${i}`,
          phone: '09120000001',
          product: 'کمربند چرم',
          amount: 500000,
        }),
      });
      linkStatuses.push(r.status);
    }
    assert.equal(linkStatuses.filter((s) => s === 201).length, 5);
    assert.equal(linkStatuses.filter((s) => s === 429).length, 3);

    // 5. Corrupt db.json returns 503 and never wipes or overwrites the file
    const dbPath = path.join(srv.tmpDir, 'db.json');
    const corruptPayload = '{corrupt_json_backup_check';
    fs.writeFileSync(dbPath, corruptPayload, 'utf8');

    const corruptGet = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(corruptGet.status, 503);

    const corruptPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ expectedRev: 2, publicPart: { orders: [] } }),
    });
    assert.equal(corruptPut.status, 503);
    assert.equal(fs.readFileSync(dbPath, 'utf8'), corruptPayload);

    // 6. 50 wrong password attempts trigger 429 lockout after 8 fails
    const loginStatuses = [];
    for (let i = 0; i < 50; i += 1) {
      const r = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@test.local', password: `WrongPass_${i}` }),
      });
      loginStatuses.push(r.status);
    }
    assert.equal(loginStatuses.slice(0, 8).every((s) => s === 401), true);
    assert.equal(loginStatuses.slice(8).every((s) => s === 429), true);
  } finally {
    await srv.stop();
  }
});

test('displayJalali neutralizes HTML/XSS payloads while preserving Jalali dates', () => {
  assert.equal(displayJalali('1405/09/20'), '۱۴۰۵/۰۹/۲۰');
  assert.equal(displayJalali(''), '—');
  const injected = displayJalali(`<img src=x onerror="alert(1)">'`);
  assert.equal(injected.includes('<'), false);
  assert.equal(injected.includes('>'), false);
  assert.equal(injected.includes('"'), false);
  assert.equal(injected.includes("'"), false);
  assert.ok(injected.includes('&lt;img'));
  assert.ok(injected.includes('&#39;'));
});

test('MemorySessionStore auto-expires token, clears user, notifies listeners, and scrubs legacy localStorage keys', async () => {
  const prevStorage = globalThis.localStorage;
  const map = new Map([['emperor_token', 'leaked_old_token'], ['accessToken', 'leaked_2']]);
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };

  const reasons = [];
  const off = sessionStore.onExpired((r) => reasons.push(r));
  try {
    sessionStore.set({
      accessToken: 'short_lived_tok',
      user: { email: 'admin@test.local', role: 'admin' },
      expiresIn: 0.08,
    });
    assert.equal(map.has('emperor_token'), false);
    assert.equal(map.has('accessToken'), false);
    assert.equal(sessionStore.isAuthenticated(), true);
    assert.equal(sessionStore.getUser()?.role, 'admin');

    await new Promise((r) => setTimeout(r, 140));

    assert.equal(sessionStore.isAuthenticated(), false);
    assert.equal(sessionStore.getToken(), null);
    assert.equal(sessionStore.getUser(), null);
    assert.deepEqual(reasons, ['expired']);
  } finally {
    off();
    sessionStore.clear();
    globalThis.localStorage = prevStorage;
  }
});

test('server.mjs rejects weak/default ADMIN_PASSWORD and closes login with 503', async () => {
  const srv = startTestServer({ ADMIN_PASSWORD: 'admin123', STAFF_PASSWORD: '', VIEWER_PASSWORD: '' });
  await srv.ready;
  try {
    const health = await (await fetch(`${srv.baseUrl}/api/v1/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.authConfigured, false);

    const loginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'admin123' }),
    });
    assert.equal(loginRes.status, 503);
  } finally {
    await srv.stop();
  }
});

test('server.mjs scrypt pre-hash auth, encrypted backups, admin-only download, path traversal blocks, and /api/ai 404', async () => {
  const rawAdminPass = 'EmperorStrong#2026';
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(rawAdminPass, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  const preHashed = `scrypt$${saltHex}$${hashHex}`;

  const srv = startTestServer({ ADMIN_PASSWORD: preHashed });
  await srv.ready;
  try {
    // 1. Pre-hashed scrypt password works for admin login
    const adminLoginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: rawAdminPass }),
    });
    assert.equal(adminLoginRes.status, 200);
    const { accessToken: adminToken } = await adminLoginRes.json();

    const staffLoginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@test.local', password: 'StaffTestPassword!99' }),
    });
    const { accessToken: staffToken } = await staffLoginRes.json();

    // Seed sensitive customer data
    await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: { orders: [{ id: 'ord_secret', customerName: 'زهرا محمدی محرمانه', phone: '09123456789' }] },
        privatePart: {},
      }),
    });

    // 2. Create AES-256-GCM encrypted backup on server
    const backupRes = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ encrypt: true, passphrase: 'BackupSecretKey!2026' }),
    });
    assert.equal(backupRes.status, 201);
    const backupJson = await backupRes.json();
    assert.equal(backupJson.encrypted, true);
    assert.match(backupJson.file, /^backup_[A-Za-z0-9_-]+\.json\.enc$/);

    // 3. Admin can download backup and ciphertext does not expose customer PII in plaintext
    const dlAdmin = await fetch(`${srv.baseUrl}/api/v1/backups/${encodeURIComponent(backupJson.file)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(dlAdmin.status, 200);
    const encBody = await dlAdmin.text();
    const encParsed = JSON.parse(encBody);
    assert.equal(encParsed.alg, 'aes-256-gcm');
    assert.equal(encBody.includes('زهرا محمدی'), false);
    assert.equal(encBody.includes('09123456789'), false);

    // 3b. Admin can decrypt encrypted backup with the right passphrase; wrong passphrase returns 400; non-admin returns 403
    const decOk = await fetch(`${srv.baseUrl}/api/v1/backups/decrypt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ file: backupJson.file, passphrase: 'BackupSecretKey!2026' }),
    });
    assert.equal(decOk.status, 200);
    const decJson = await decOk.json();
    assert.equal(decJson.data.db.publicPart.orders[0].customerName, 'زهرا محمدی محرمانه');

    const decWrong = await fetch(`${srv.baseUrl}/api/v1/backups/decrypt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ file: backupJson.file, passphrase: 'WrongPassphrase!999' }),
    });
    assert.equal(decWrong.status, 400);

    const decStaff = await fetch(`${srv.baseUrl}/api/v1/backups/decrypt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
      body: JSON.stringify({ file: backupJson.file, passphrase: 'BackupSecretKey!2026' }),
    });
    assert.equal(decStaff.status, 403);

    // 4. Non-admin download rejected with 403
    const dlStaff = await fetch(`${srv.baseUrl}/api/v1/backups/${encodeURIComponent(backupJson.file)}`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(dlStaff.status, 403);

    // 5. Path traversal on backups & static dotfiles blocked
    const travRes = await fetch(`${srv.baseUrl}/api/v1/backups/..%2Fdb.json`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(travRes.status, 400);

    const envRes = await fetch(`${srv.baseUrl}/.env`);
    assert.equal(envRes.status, 403);

    // 6. Unknown /api/ai/* route returns 404 JSON (never falls through to index.html)
    const aiRes = await fetch(`${srv.baseUrl}/api/ai/chat`, { method: 'POST' });
    assert.equal(aiRes.status, 404);
    assert.ok(aiRes.headers.get('content-type')?.includes('application/json'));
  } finally {
    await srv.stop();
  }
});

test('15-stage security audit: logout token revocation, untrusted Origin block, malformed Host safety, backslash traversal block', async () => {
  const srv = startTestServer({ ALLOWED_ORIGINS: 'https://trusted.emperor.ir' });
  await srv.ready;

  try {
    // 1. Login & verify token works, then POST /api/v1/auth/logout immediately revokes token
    const loginRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'AdminTestPassword!99' }),
    });
    assert.equal(loginRes.status, 200);
    const { accessToken } = await loginRes.json();

    const beforeLogout = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(beforeLogout.status, 200);

    const logoutRes = await fetch(`${srv.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(afterLogout.status, 401, 'Revoked token must be rejected immediately');

    // 2. Fresh login + untrusted cross-origin Origin on state-changing PUT is blocked with 403
    const login2 = await (await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'AdminTestPassword!99' }),
    })).json();

    const evilOriginPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login2.accessToken}`,
        Origin: 'https://evil.attacker.example',
      },
      body: JSON.stringify({ expectedRev: 1, publicPart: { orders: [] } }),
    });
    assert.equal(evilOriginPut.status, 403, 'Untrusted cross-origin mutation must be blocked with 403');

    const trustedOriginPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login2.accessToken}`,
        Origin: 'https://trusted.emperor.ir',
      },
      body: JSON.stringify({ expectedRev: 1, publicPart: { orders: [] } }),
    });
    assert.equal(trustedOriginPut.status, 200, 'Trusted Origin mutation must succeed');

    // 3. Unknown email login fails cleanly with 401 (constant-time path)
    const unknownEmailRes = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@test.local', password: 'SomePassword!99' }),
    });
    assert.equal(unknownEmailRes.status, 401);

    // 4. Malformed Host header does not crash server with 500
    const { port } = new URL(srv.baseUrl);
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: Number(port),
          path: '/api/v1/health',
          method: 'GET',
          headers: { Host: 'bad host:invalid:99999' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHostStatus, 200, 'Malformed Host header must not trigger 500 error');

    // 5. Backslash and trailing-dot static path traversal blocked with 403
    const backslashRes = await fetch(`${srv.baseUrl}/%5c..%5cserver/server.mjs`);
    assert.equal(backslashRes.status, 403);
    const dotRes = await fetch(`${srv.baseUrl}/.git/config`);
    assert.equal(dotRes.status, 403);
  } finally {
    await srv.stop();
  }
});

test('15-stage security audit: Supabase SSRF bypass blocking and unicode/JSONB prototype pollution protection', () => {
  const blockedUrls = [
    'https://127.0.0.2',
    'https://0.0.0.0',
    'https://10.0.0.5',
    'https://172.16.0.1',
    'https://192.168.1.10',
    'https://100.64.0.1',
    'https://169.254.169.254',
    'https://[::ffff:169.254.169.254]',
    'https://[::ffff:127.0.0.1]',
    'https://[::ffff:10.0.0.1]',
    'https://[::]',
    'https://service.internal',
    'https://printer.local',
    'https://2130706433',
    'https://0x7f000001',
    'http://myshop.supabase.co',
    'https://user:pass@myshop.supabase.co',
  ];
  for (const url of blockedUrls) {
    const cfg = getSupabaseConfig({ SUPABASE_URL: url, SUPABASE_ANON_KEY: 'test-key' });
    assert.equal(cfg.configured, false, `SSRF URL must be blocked: ${url}`);
  }

  const okCfg = getSupabaseConfig({ SUPABASE_URL: 'https://myshop.supabase.co', SUPABASE_ANON_KEY: 'test-key' });
  assert.equal(okCfg.configured, true, 'Valid HTTPS Supabase URL must be allowed');

  // Prototype pollution via JSONB string in Supabase table extraction
  const res = extractCustomersFromTables({
    app_state: [
      {
        id: 'row1',
        data: '{"__proto__":{"supaPolluted":true},"crm":{"__proto__":{"crmPolluted":true},"989120000001":{"name":"علی تستی"}}}',
      },
    ],
  });
  assert.equal(({}).supaPolluted, undefined);
  assert.equal(({}).crmPolluted, undefined);
  assert.equal(res.customers.length, 1);

  // Unicode-escaped __proto__ key stripped by client safeJsonParse
  const parsed = safeJsonParse('{"\\u005f\\u005fproto\\u005f\\u005f":{"uPolluted":true},"ok":42}', {});
  assert.equal(parsed.ok, 42);
  assert.equal(({}).uPolluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), false);
});



