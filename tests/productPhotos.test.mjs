import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';

import {
  MAX_PHOTOS_PER_PRODUCT,
  stripJpegMetadata,
  decodeProductPhotoBase64,
  buildZipStoreBuffer,
  canProductPhoto,
} from '../server/productPhotos.mjs';

function makeMinimalJpeg({ withExifGps = false, markerByte = 0x11 } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])]; // SOI
  if (withExifGps) {
    const gpsPayload = Buffer.from('Exif\0\0GPS_LAT_35_LON_51', 'ascii');
    const app1 = Buffer.alloc(4 + gpsPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1; // APP1 EXIF/GPS
    app1.writeUInt16BE(2 + gpsPayload.length, 2);
    gpsPayload.copy(app1, 4);
    parts.push(app1);

    const iptcPayload = Buffer.from('Photoshop 3.0 IPTC', 'ascii');
    const app13 = Buffer.alloc(4 + iptcPayload.length);
    app13[0] = 0xff;
    app13[1] = 0xed; // APP13
    app13.writeUInt16BE(2 + iptcPayload.length, 2);
    iptcPayload.copy(app13, 4);
    parts.push(app13);
  }
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x04, markerByte, 0x22, 0xff, 0xd9]);
  parts.push(app0, sos);
  return Buffer.concat(parts);
}

function makeMinimalPng() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-pph-'));
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'Admin-PPH-Password!2026',
    ACCOUNTANT_EMAIL: 'accountant@test.local',
    ACCOUNTANT_PASSWORD: 'Acc-PPH-Password!2026',
    STAFF_EMAIL: 'staff@test.local',
    STAFF_PASSWORD: 'Staff-PPH-Password!2026',
    VIEWER_EMAIL: 'viewer@test.local',
    VIEWER_PASSWORD: 'Viewer-PPH-Password!2026',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    API_RATE_MAX: '100000',
  };
  const child = spawn(process.execPath, [path.resolve('server/server.mjs')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${baseUrl}/api/v1/health`);
      if (r.ok) break;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error('Product photos test server startup timeout');
  }
  return {
    baseUrl,
    dir,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(baseUrl, email, password) {
  const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.status}`);
  const j = await r.json();
  return j.accessToken || j.token;
}

test('stripJpegMetadata removes EXIF/GPS (APP1) and IPTC (APP13) while keeping SOI and pixel stream', () => {
  const withGps = makeMinimalJpeg({ withExifGps: true });
  assert.ok(withGps.includes(Buffer.from('GPS_LAT_35_LON_51')));
  const stripped = stripJpegMetadata(withGps);
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  assert.ok(!stripped.includes(Buffer.from('GPS_LAT_35_LON_51')), 'GPS/APP1 metadata must be removed');
  assert.ok(!stripped.includes(Buffer.from('Photoshop 3.0 IPTC')), 'APP13 metadata must be removed');
  assert.ok(stripped.includes(Buffer.from([0xff, 0xda, 0x00, 0x04, 0x11, 0x22, 0xff, 0xd9])), 'SOS pixel stream must stay intact');
});

test('decodeProductPhotoBase64 rejects SVG, fake JPG with script, EXE, and accepts valid images', () => {
  const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  assert.equal(decodeProductPhotoBase64(svgB64, 'bad.svg').ok, false);
  assert.equal(decodeProductPhotoBase64(svgB64, 'fake.jpg').ok, false);

  const htmlB64 = Buffer.from('<!doctype html><html><script>x()</script></html>').toString('base64');
  assert.equal(decodeProductPhotoBase64(htmlB64, 'sneaky.png').ok, false);

  const exeB64 = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]).toString('base64');
  assert.equal(decodeProductPhotoBase64(exeB64, 'malware.jpg').ok, false);

  const jpgRes = decodeProductPhotoBase64(makeMinimalJpeg({ withExifGps: true }).toString('base64'), 'shoe.jpg', { stripGps: true });
  assert.equal(jpgRes.ok, true);
  assert.ok(!jpgRes.buffer.includes(Buffer.from('GPS_LAT_35_LON_51')));

  const pngRes = decodeProductPhotoBase64(makeMinimalPng().toString('base64'), '../traversal/boot.png');
  assert.equal(pngRes.ok, true);
  assert.equal(pngRes.displayName, 'boot.png');
});

test('buildZipStoreBuffer creates valid ZIP archive headers and entry count', () => {
  const zip = buildZipStoreBuffer([
    { name: 'B100-1.jpg', data: makeMinimalJpeg({ markerByte: 0x01 }) },
    { name: 'B100-2.png', data: makeMinimalPng() },
  ]);
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'Local file header signature');
  assert.ok(zip.includes(Buffer.from('B100-1.jpg')));
  assert.ok(zip.includes(Buffer.from('B100-2.png')));
  // EOCD is last 22 bytes
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50, 'EOCD signature');
  assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 2, 'ZIP entry count must be 2');
});

test('canProductPhoto enforces granular view/edit/delete permissions', () => {
  assert.equal(canProductPhoto({ role: 'admin' }, 'delete'), true);
  assert.equal(canProductPhoto({ role: 'accountant' }, 'edit'), true);
  assert.equal(canProductPhoto({ role: 'staff' }, 'view'), true);
  assert.equal(canProductPhoto({ role: 'staff' }, 'edit'), false);
  assert.equal(canProductPhoto({ role: 'staff' }, 'delete'), false);
  assert.equal(canProductPhoto({ role: 'staff', customRules: { orders: { view: true } }, perms: { keys: ['products.photos.edit'] } }, 'edit'), true);
  assert.equal(canProductPhoto({ role: 'staff', customRules: { orders: { view: true } }, perms: { keys: ['products.photos.edit'] } }, 'delete'), false);
  assert.equal(canProductPhoto({ role: 'viewer' }, 'edit'), false);
});

test('Product photos API enforces auth, RBAC, max-10 cap, GPS stripping, reorder/cover, replace, delete, ZIP, and private disk storage', async () => {
  const srv = await startTestServer();
  try {
    const adminToken = await login(srv.baseUrl, 'admin@test.local', 'Admin-PPH-Password!2026');
    const staffToken = await login(srv.baseUrl, 'staff@test.local', 'Staff-PPH-Password!2026');
    const viewerToken = await login(srv.baseUrl, 'viewer@test.local', 'Viewer-PPH-Password!2026');

    const authHeaders = (tok) => ({
      Authorization: `Bearer ${tok}`,
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
    });

    // Unauthenticated access blocked
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos?productKey=boot-1`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/covers`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/stats`)).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/zip?productKey=boot-1`)).status, 401);

    // Non-admin/non-editor cannot upload or read stats
    const jpgGpsB64 = makeMinimalJpeg({ withExifGps: true, markerByte: 0x33 }).toString('base64');
    const jpgCleanB64 = makeMinimalJpeg({ withExifGps: false, markerByte: 0x44 }).toString('base64');
    const payload1 = {
      productKey: 'boot-1',
      productName: 'بوت کلاسیک',
      productCode: 'BT101',
      fileName: 'my-camera-shot.jpg',
      dataBase64: jpgGpsB64,
      variants: { thumb: jpgGpsB64, low: jpgGpsB64, medium: jpgGpsB64, high: jpgGpsB64 },
    };

    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos`, {
      method: 'POST', headers: authHeaders(staffToken), body: JSON.stringify(payload1),
    })).status, 403);
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos`, {
      method: 'POST', headers: authHeaders(viewerToken), body: JSON.stringify(payload1),
    })).status, 403);
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/stats`, {
      headers: authHeaders(staffToken),
    })).status, 403);

    // Reject SVG disguised as JPG
    const svgRes = await fetch(`${srv.baseUrl}/api/v1/products/photos`, {
      method: 'POST',
      headers: authHeaders(adminToken),
      body: JSON.stringify({
        productKey: 'boot-1',
        fileName: 'evil.jpg',
        dataBase64: Buffer.from('<svg onload=alert(1)></svg>').toString('base64'),
      }),
    });
    assert.equal(svgRes.status, 400);

    // Upload 10 valid photos
    const uploadedIds = [];
    for (let i = 0; i < MAX_PHOTOS_PER_PRODUCT; i += 1) {
      const r = await fetch(`${srv.baseUrl}/api/v1/products/photos`, {
        method: 'POST',
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          ...payload1,
          fileName: `shot-${i + 1}.jpg`,
        }),
      });
      assert.equal(r.status, 201, `Upload #${i + 1} failed`);
      const j = await r.json();
      assert.equal(j.photo.isCover, i === 0);
      uploadedIds.push(j.photo.id);
    }

    // 11th photo MUST be rejected with Persian message
    const overRes = await fetch(`${srv.baseUrl}/api/v1/products/photos`, {
      method: 'POST',
      headers: authHeaders(adminToken),
      body: JSON.stringify(payload1),
    });
    assert.equal(overRes.status, 400);
    const overJson = await overRes.json();
    assert.match(overJson.error, /۱۰ عکس/);

    // Verify stored outside web root with random UUID filenames (never original filename on disk)
    const diskDir = path.join(srv.dir, 'product_photos');
    const diskFiles = fs.readdirSync(diskDir);
    assert.ok(diskFiles.every((f) => !f.includes('shot-1')));
    assert.ok(diskFiles.some((f) => /^[0-9a-f-]{36}\.jpg$/i.test(f)));

    // Verify GPS stripped on display variant download + strict security headers
    const dlRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/${uploadedIds[0]}/file?quality=medium&download=1`, {
      headers: { Authorization: `Bearer ${staffToken}`, 'X-Requested-With': 'EmperorLeatherApp' },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlRes.headers.get('content-security-policy'), "default-src 'none'");
    assert.equal(dlRes.headers.get('cache-control'), 'private, no-store');
    assert.match(dlRes.headers.get('content-disposition') || '', /BT101-1\.jpg/);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(!dlBuf.includes(Buffer.from('GPS_LAT_35_LON_51')), 'Served medium variant must not carry GPS metadata');

    // Reorder + change cover
    const reorderRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/reorder`, {
      method: 'POST',
      headers: authHeaders(adminToken),
      body: JSON.stringify({
        productKey: 'boot-1',
        orderedIds: [uploadedIds[1], uploadedIds[0], ...uploadedIds.slice(2)],
        coverId: uploadedIds[1],
      }),
    });
    assert.equal(reorderRes.status, 200);
    const reorderJson = await reorderRes.json();
    assert.equal(reorderJson.photos[0].id, uploadedIds[1]);
    assert.equal(reorderJson.photos[0].isCover, true);

    // Replace photo
    const repRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/${uploadedIds[0]}/replace`, {
      method: 'PUT',
      headers: authHeaders(adminToken),
      body: JSON.stringify({ fileName: 'replaced.jpg', dataBase64: jpgCleanB64, variants: { thumb: jpgCleanB64 } }),
    });
    assert.equal(repRes.status, 200);
    const repJson = await repRes.json();
    assert.equal(repJson.photo.fileName, 'replaced.jpg');

    // ZIP download
    const zipRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/zip?productKey=boot-1&quality=low`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Requested-With': 'EmperorLeatherApp' },
    });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);

    // Staff cannot delete photo
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/${uploadedIds[9]}`, {
      method: 'DELETE', headers: authHeaders(staffToken),
    })).status, 403);

    // Admin deletes 10th photo -> list drops to 9
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/products/photos/${uploadedIds[9]}`, {
      method: 'DELETE', headers: authHeaders(adminToken),
    })).status, 200);

    const statsRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/stats`, {
      headers: authHeaders(adminToken),
    });
    assert.equal(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.stats.productsCount, 1);
    assert.equal(statsJson.stats.photosCount, 9);
    assert.ok(statsJson.stats.totalBytes > 0);

    // Verify covers map
    const coversRes = await fetch(`${srv.baseUrl}/api/v1/products/photos/covers`, {
      headers: authHeaders(viewerToken),
    });
    assert.equal(coversRes.status, 200);
    const coversJson = await coversRes.json();
    assert.equal(coversJson.covers['boot-1'].count, 9);
    assert.equal(coversJson.covers['boot-1'].coverId, uploadedIds[1]);
  } finally {
    await srv.stop();
  }
});

test('Product photo UI modules obey CSP and iframe hygiene (no inline style, no native confirm/alert)', () => {
  for (const rel of ['web/src/modules/productPhotosPanel.js', 'web/src/services/productPhotosApi.js']) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(!/style\s*=\s*["']/.test(src), `${rel} must not contain inline style=`);
    assert.ok(!/<style\b/i.test(src), `${rel} must not contain <style>`);
    assert.ok(!/\b(window|globalThis)\.confirm\b|\bwindow\.alert\b/.test(src), `${rel} must not call native confirm/alert`);
  }
});
