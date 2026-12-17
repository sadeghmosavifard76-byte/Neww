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

test('وبهوک تلفنچی: hangup ثبت می‌شود، ringing نادیده، قالب تخت و dst با پیش‌شماره‌ی خط', async () => {
  const { spawn } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfw-'));
  const port = 3990 + Math.floor(Math.random() * 9);
  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminSecret!2026', JWT_SECRET: 'x'.repeat(32), CDR_WEBHOOK_SECRET: 'sec-sec-sec-sec-1' },
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const u = `http://127.0.0.1:${port}/api/v1/cdr/telefonchy/sec-sec-sec-sec-1`;
    const post = (b) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    const base = { src: '09120000001', did: '982100000000', trunk_number: '02100000000', cuid: '1797400000.1', unique_id: '1797400000.1', type: 'incoming' };
    assert.equal((await post({ ...base, event: 'ringing' })).stored, false);
    const ans = await post({ ...base, event: 'hangup', dst: '98210000000009120000002', disposition: 'ANSWERED', duration: 83, wait: 20, billsec: 63 });
    assert.equal(ans.stored, true);
    assert.equal((await post({ ...base, unique_id: '1797400100.2', cuid: '1797400100.2', event: 'hangup', dst: '982100000000', disposition: 'NO ANSWER', duration: 20, wait: 20 })).stored, true);
    assert.equal((await post({ ...base, event: 'hangup', dst: '98210000000009120000002', disposition: 'ANSWERED', duration: 83, wait: 20, billsec: 63 })).stored, false);
    const db = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
    const calls = db.privatePart.crmData.pbxCalls;
    assert.equal(calls.length, 2);
    const a = calls.find((c) => c.id === '1797400000.1');
    assert.deepEqual([a.phone, a.direction, a.missed, a.durationSec, a.extName, a.via], ['989120000001', 'inbound', false, 63, '09120000002', 'telefonchy']);
    assert.equal(calls.find((c) => c.id === '1797400100.2').missed, true);
  } finally {
    child.kill();
  }
});

test('پراکسی صوتی تلفنچی: ضبط مکالمه با file_id و cuid، صندوق صوتی فقط با file_id، خطای JSON در 200، دانلود و عدم نشت توکن در 401', async () => {
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  const seenRequests = [];
  let force401 = false;
  let forceJsonAudio = false;

  const mockTf = http.createServer((req, res) => {
    seenRequests.push({ url: req.url, token: req.headers['webservice-token'] });
    if (force401) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ message: 'invalid SECRET-LIVE-TOKEN' }));
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/webservice/v1/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        data: {
          cuid: '1797400000.9',
          file_id: 'rec_555',
          src: '09120000001',
          dst: '09120000002',
          disposition: 'ANSWERED',
          voicemail: { file_id: 'vm_777' },
        },
      }));
    }
    if (u.pathname === '/webservice/v1/calls/record' || u.pathname === '/webservice/v1/calls/voicemail/voice') {
      if (forceJsonAudio) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'no file' }));
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      return res.end(Buffer.from('ID3_FAKE_MP3_' + u.pathname));
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((r) => mockTf.listen(0, '127.0.0.1', r));
  const tfPort = mockTf.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfp-'));
  const port = 4020 + Math.floor(Math.random() * 60);
  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: String(port),
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminSecret!2026',
      JWT_SECRET: 'x'.repeat(32),
      TELEFONCHY_BASE_URL: `http://127.0.0.1:${tfPort}/webservice/v1`,
    },
    stdio: 'ignore',
  });

  try {
    await new Promise((r) => setTimeout(r, 1400));
    const base = `http://127.0.0.1:${port}/api/v1`;
    const login = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'AdminSecret!2026' }),
    });
    const { accessToken: token } = await login.json();
    const H = { Authorization: `Bearer ${token}`, 'X-Requested-With': 'EmperorLeatherApp' };

    await fetch(`${base}/telefonchy/config`, {
      method: 'PUT',
      headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'SECRET-LIVE-TOKEN' }),
    });

    // 1. Call recording audio (?download=1) -> must call /calls/record?file_id=rec_555&cuid=1797400000.9
    const recRes = await fetch(`${base}/telefonchy/audio?call_id=1797400000.9&kind=call&download=1`, { headers: H });
    assert.equal(recRes.status, 200);
    assert.match(recRes.headers.get('content-disposition') || '', /attachment;/);
    const recBuf = await recRes.text();
    assert.ok(recBuf.includes('/calls/record'));

    // 2. Voicemail audio -> must call /calls/voicemail/voice?file_id=vm_777 WITHOUT cuid
    const vmRes = await fetch(`${base}/telefonchy/audio?call_id=1797400000.9&kind=voicemail`, { headers: H });
    assert.equal(vmRes.status, 200);
    const vmReq = seenRequests.find((r) => r.url.startsWith('/webservice/v1/calls/voicemail/voice'));
    assert.ok(vmReq, 'voicemail endpoint must be called');
    assert.ok(vmReq.url.includes('file_id=vm_777'));
    assert.ok(!vmReq.url.includes('cuid='), 'voicemail must NOT send cuid query parameter');

    // 3. HTTP 200 JSON disguised as audio -> converted to 404
    forceJsonAudio = true;
    const fakeJsonRes = await fetch(`${base}/telefonchy/audio?call_id=1797400000.9&kind=call`, { headers: H });
    assert.equal(fakeJsonRes.status, 404);
    forceJsonAudio = false;

    // 4. Upstream 401 -> server returns 502 (not 401 logout) and never leaks token
    force401 = true;
    const errRes = await fetch(`${base}/telefonchy/call?call_id=1797400000.9`, { headers: H });
    assert.equal(errRes.status, 502);
    const errText = await errRes.text();
    assert.ok(!errText.includes('SECRET-LIVE-TOKEN'));
  } finally {
    child.kill();
    mockTf.close();
  }
});

