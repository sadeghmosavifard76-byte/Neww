import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

import {
  esc,
  safeUrl,
  safeImageDataUrl,
  sanitizeCsvCell,
  safeJsonParse,
  sessionStore,
} from '../web/src/core/security.js';
import { store } from '../web/src/core/store.js';
import { buildOrdersTsvString } from '../web/src/services/importExport.js';
import { buildSellerLinkUrl } from '../web/src/modules/ordersLinkModal.js';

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
    assert.equal(putRes.status, 200);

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
