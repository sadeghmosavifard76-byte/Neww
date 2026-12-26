/**
 * Tests for Top 10 Fixes — Group C (Bugs 8, 9):
 *  - Bug 8a: server/server.mjs login_fail_burst threshold must be reachable under default MAX_LOGIN_BACKOFF_MS (2500ms).
 *  - Bug 8b: server/aiSupervisor.mjs default aiDataLevel must be 'masked' (not 'full') for new installs,
 *            while preserving any explicitly saved admin setting (e.g. 'full').
 *  - Bug 9: server/productPhotos.mjs getPhotoFile (and HTTP /file & /zip endpoints) must strip EXIF/GPS
 *           from delivered JPEG copies (including quality=original), while keeping original file untouched on disk.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

import { createSupervisor } from '../server/aiSupervisor.mjs';
import { createProductPhotoStore } from '../server/productPhotos.mjs';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy`);
}

function makeMinimalJpegWithGps() {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const gpsPayload = Buffer.from('Exif\0\0GPS_LAT_35_6892_LON_51_3890');
  const app1Len = gpsPayload.length + 2;
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff]), gpsPayload]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x77, 0x88]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sos, eoi]);
}

async function startTempServer(prefix, extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminCred = { email: 'grpc.admin@example.test', pass: 'GroupC#2026!9' };

  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'groupc-test-secret-0123456789abcdef',
      ADMIN_EMAIL: adminCred.email,
      ADMIN_PASSWORD: adminCred.pass,
      DISABLE_LOGIN_BACKOFF: '1',
      ...extraEnv,
    },
    stdio: 'ignore',
  });

  await waitForHealth(baseUrl);
  return {
    dataDir,
    baseUrl,
    adminCred,
    close() {
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('Bug 8a: login_fail_burst alert fires after repeated failed logins under default MAX_LOGIN_BACKOFF_MS', { timeout: 30000 }, async () => {
  const server = await startTempServer('emperor-grp-c8a-');
  try {
    // 6 consecutive failed logins (backoff schedule: 0, 150, 300, 600, 1200, 2400)
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: server.adminCred.email, password: `WrongPass!${i}` }),
      });
      assert.equal(res.status, 401);
    }

    // Give async triggerUrgentSecurityAlert a moment to persist inbox entry
    await new Promise((r) => setTimeout(r, 250));

    const supPath = path.join(server.dataDir, 'supervisor.json');
    assert.ok(fs.existsSync(supPath), 'supervisor.json must exist');
    const supState = JSON.parse(fs.readFileSync(supPath, 'utf8'));
    const burstAlerts = (supState.inbox || []).filter(
      (item) => item && (item.dedupeKey === 'urgent:login_fail_burst' || /تلاش‌های ناموفق/.test(item.title || ''))
    );
    assert.ok(burstAlerts.length >= 1, 'Expected login_fail_burst alert to fire after repeated failed logins');
  } finally {
    server.close();
  }
});

test('Bug 8b: aiSupervisor defaults aiDataLevel to masked on new installs while preserving saved full setting', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-grp-c8b-'));
  try {
    const sentBodies = [];
    const audits = [];
    const db = {
      publicPart: {
        orders: [{ id: 'ord_1', code: 1001, customerName: 'علی رضایی', phone: '09123456789', address: 'تهران، خیابان ولیعصر، پلاک ۱۰', amount: 500000, status: 'pending' }],
      },
      privatePart: {},
    };
    const supFresh = createSupervisor({
      dataDir: tmpDir,
      readDb: () => db,
      writeDbAtomic: () => {},
      auditLog: { query: () => ({ items: [] }), append: (e) => audits.push(e) },
      env: { GEMINI_API_KEY: 'test-key-secret' },
      fetchImpl: async (_url, opts) => {
        sentBodies.push(String(opts.body || ''));
        return {
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: 'پاسخ' }] } }] }),
        };
      },
    });

    const ov = await supFresh.handle('GET', '/overview', new URLSearchParams(), {}, 'owner');
    assert.equal(ov.body.settings.aiDataLevel, 'masked', 'New install overview must default to masked');

    const r = await supFresh.askAssistant({ question: 'وضعیت سفارش 1001؟', actor: 'owner', role: 'owner' });
    assert.equal(r.ok, true);
    assert.equal(r.aiDataLevel, 'masked', 'Assistant must default to masked');
    assert.equal(sentBodies[0].includes('09123456789'), false, 'Default masked request must not send full phone');
    assert.equal(sentBodies[0].includes('0912•••789'), true, 'Default masked request must mask phone');

    // Verify invalid level in saved settings falls back to masked (not full)
    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-grp-c8b-bad-'));
    try {
      fs.writeFileSync(
        path.join(badDir, 'supervisor.json'),
        JSON.stringify({ version: 2, settings: { aiDataLevel: 'invalid_level' } }),
        'utf8'
      );
      const supBad = createSupervisor({
        dataDir: badDir,
        readDb: () => db,
        writeDbAtomic: () => {},
        auditLog: { query: () => ({ items: [] }), append: () => {} },
        env: { GEMINI_API_KEY: 'test-key-secret' },
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: 'پاسخ' }] } }] }),
        }),
      });
      const rBad = await supBad.askAssistant({ question: 'وضعیت سفارش 1001؟', actor: 'owner', role: 'owner' });
      assert.equal(rBad.aiDataLevel, 'masked', 'Invalid aiDataLevel fallback must be masked');
    } finally {
      fs.rmSync(badDir, { recursive: true, force: true });
    }

    // Verify previously saved admin setting 'full' is preserved untouched
    const savedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-grp-c8b-saved-'));
    try {
      fs.writeFileSync(
        path.join(savedDir, 'supervisor.json'),
        JSON.stringify({ version: 2, settings: { aiDataLevel: 'full' } }),
        'utf8'
      );
      const supSaved = createSupervisor({
        dataDir: savedDir,
        readDb: () => db,
        writeDbAtomic: () => {},
        auditLog: { query: () => ({ items: [] }), append: () => {} },
        env: { GEMINI_API_KEY: 'test-key-secret' },
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: 'پاسخ' }] } }] }),
        }),
      });
      const ovSaved = await supSaved.handle('GET', '/overview', new URLSearchParams(), {}, 'owner');
      assert.equal(ovSaved.body.settings.aiDataLevel, 'full', 'Saved admin aiDataLevel=full must be preserved');
    } finally {
      fs.rmSync(savedDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Bug 9: productPhotos strips EXIF GPS on delivered original JPEG copies (getPhotoFile, HTTP /file, and ZIP) while keeping original on disk', { timeout: 30000 }, async () => {
  const gpsBytes = Buffer.from('GPS_LAT_35_6892_LON_51_3890');
  const jpgWithGps = makeMinimalJpegWithGps();
  assert.ok(jpgWithGps.includes(gpsBytes));

  // 1) Direct store check
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-grp-c9-store-'));
  try {
    const pStore = createProductPhotoStore({ dataDir: storeDir });
    const added = pStore.addPhoto({
      productKey: 'gps-bag',
      productName: 'کیف GPS',
      productCode: 'GP1',
      fileName: 'shot.jpg',
      dataBase64: jpgWithGps.toString('base64'),
      user: { name: 'مدیر' },
    });
    assert.equal(added.ok, true);

    const fileRes = pStore.getPhotoFile(added.photo.id, 'original');
    assert.equal(fileRes.ok, true);
    const deliveredBuf = fileRes.buffer || fs.readFileSync(fileRes.filePath);
    assert.equal(deliveredBuf.includes(gpsBytes), false, 'getPhotoFile(original) must strip EXIF GPS from delivered JPEG');
    assert.equal(fileRes.size, deliveredBuf.length, 'size must match stripped buffer length');

    // Original file on disk stays untouched
    const diskBuf = fs.readFileSync(fileRes.filePath);
    assert.equal(diskBuf.includes(gpsBytes), true, 'Stored original on disk should remain intact byte-for-byte');

    // ZIP download must also contain GPS-free JPEG
    const zipRes = pStore.buildProductZip('gps-bag', 'original');
    assert.equal(zipRes.ok, true);
    assert.equal(zipRes.buffer.includes(gpsBytes), false, 'ZIP export must not contain EXIF GPS');
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }

  // 2) Full HTTP API check
  const server = await startTempServer('emperor-grp-c9-http-');
  try {
    const loginRes = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: server.adminCred.email, password: server.adminCred.pass }),
    });
    const { accessToken: token } = await loginRes.json();

    const upRes = await fetch(`${server.baseUrl}/api/v1/products/photos`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-requested-with': 'EmperorLeatherApp',
      },
      body: JSON.stringify({
        productKey: 'gps-http',
        productName: 'کیف تست',
        fileName: 'orig-gps.jpg',
        dataBase64: jpgWithGps.toString('base64'),
      }),
    });
    assert.equal(upRes.status, 201);
    const { photo } = await upRes.json();

    const dlRes = await fetch(`${server.baseUrl}/api/v1/products/photos/${photo.id}/file?quality=original&download=1`, {
      headers: { authorization: `Bearer ${token}`, 'x-requested-with': 'EmperorLeatherApp' },
    });
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.includes(gpsBytes), false, 'HTTP download of quality=original must strip EXIF GPS');
    assert.equal(Number(dlRes.headers.get('content-length')), dlBuf.length, 'Content-Length must match stripped JPEG size');
  } finally {
    server.close();
  }
});
