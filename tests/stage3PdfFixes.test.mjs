import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';

import { dmThreadIdFor } from '../server/chatSecurity.mjs';
import { decodeChatAttachmentInput } from '../server/chatAttachments.mjs';
import { computeStaffManagementReport } from '../server/staffAnalytics.mjs';
import { highlightMentionsHtml, filterTeamChatMessages, renderAttachmentBubbleHtml } from '../web/src/ui/teamChatRich.js';
import { getAllowedAnalyticsTabs } from '../web/src/modules/analyticsHub.js';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startStage3Server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-s3-'));
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'Admin-S3-Password!2026',
    ACCOUNTANT_EMAIL: 'accountant@test.local',
    ACCOUNTANT_PASSWORD: 'Acc-S3-Password!2026',
    STAFF_EMAIL: 'staff@test.local',
    STAFF_PASSWORD: 'Staff-S3-Password!2026',
    VIEWER_EMAIL: 'viewer@test.local',
    VIEWER_PASSWORD: 'Viewer-S3-Password!2026',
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
    if (i === 99) throw new Error('Stage 3 server startup timeout');
  }
  return {
    baseUrl,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function apiReq(baseUrl, pathname, { method = 'GET', token = '', body } = {}) {
  const headers = {
    'X-Requested-With': 'EmperorLeatherApp',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

async function createAndLoginUser(baseUrl, adminTok, { email, name, role = 'staff', permissions = null, password = 'User-Pass!2026' }) {
  const created = await apiReq(baseUrl, '/api/v1/admin/users', {
    method: 'POST',
    token: adminTok,
    body: { email, name, role },
  });
  assert.equal(created.status, 201, `create ${email}: ${created.text}`);
  const userId = created.json.user.id;
  const inviteToken = created.json.invite.token;
  const acc = await apiReq(baseUrl, '/api/v1/auth/invite/accept', {
    method: 'POST',
    body: { token: inviteToken, password },
  });
  assert.equal(acc.status, 200, `accept ${email}: ${acc.text}`);
  if (permissions) {
    const patched = await apiReq(baseUrl, `/api/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      token: adminTok,
      body: { permissions, sections: ['o', 'p', 'w', 'priv', 'v2', 'w1'] },
    });
    assert.equal(patched.status, 200, `patch perms ${email}: ${patched.text}`);
  }
  const login = await apiReq(baseUrl, '/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.status, 200);
  return { token: login.json.accessToken, user: login.json.user };
}

// 1x1 valid PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Stage 3 (#2, #4, #8): Live server enforces private DMs, supervisor audit log, attachment safety, and staff report RBAC', async () => {
  const srv = await startStage3Server();
  try {
    const adminLogin = await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'Admin-S3-Password!2026' },
    });
    const adminTok = adminLogin.json.accessToken;
    const adminName = adminLogin.json.user.name;

    const accTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'accountant@test.local', password: 'Acc-S3-Password!2026' },
    })).json.accessToken;
    const viewerTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'viewer@test.local', password: 'Viewer-S3-Password!2026' },
    })).json.accessToken;

    const bahar = await createAndLoginUser(srv.baseUrl, adminTok, {
      email: 'bahar@test.local',
      name: 'بهار',
      role: 'staff',
      permissions: ['orders.view', 'chat.use'],
    });
    const sara = await createAndLoginUser(srv.baseUrl, adminTok, {
      email: 'sara@test.local',
      name: 'سارا',
      role: 'staff',
      permissions: ['orders.view', 'chat.use'],
    });
    const nazir = await createAndLoginUser(srv.baseUrl, adminTok, {
      email: 'nazir@test.local',
      name: 'ناظر',
      role: 'staff',
      permissions: ['orders.view', 'chat.use', 'chat.supervise'],
    });

    // ---- #2: Private DM between admin and بهار ----
    const dmPut = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: adminTok,
      body: {
        expectedRev: 1,
        publicPart: {
          orders: [
            { id: 'o1', oc: 101, seller: 'بهار', phone: '09121112233', product: 'بوت', amount: 3000000, date: '1405/09/29', barcode: '123' },
            { id: 'o2', oc: 102, seller: 'بهار', phone: '09121112233', product: 'بوت', amount: 3000000, date: '1405/09/29', barcode: '' },
          ],
        },
        privatePart: {
          calls: [{ id: 'c1', operator: 'بهار', phone: '09121112233', result: '', date: '1405/09/29', createdAt: Date.now() }],
          crmData: { promises: [{ id: 'pr1', operator: 'بهار', dueDate: '1405/09/20', done: false }] },
          teamChat: {
            channels: [{ id: 'ch_general', name: 'عمومی' }],
            messages: [{ id: 'm1', channelId: 'ch_general', sender: adminName, body: 'پیام عمومی' }],
            dms: [{ id: 'dm_secret_1', peer: 'بهار', sender: adminName, body: 'پیام بسیار محرمانه برای بهار' }],
            tasks: [
              { id: 't1', assignee: 'بهار', title: 'کار ۱', done: false },
              { id: 't2', assignee: 'بهار', title: 'کار ۲', done: false },
            ],
          },
        },
      },
    });
    assert.equal(dmPut.status, 200);

    // 3rd user سارا MUST NOT see the DM in snapshot
    const saraSnap = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: sara.token });
    assert.equal(saraSnap.status, 200);
    assert.equal(saraSnap.text.includes('محرمانه برای بهار'), false, '3rd user must NEVER see private DM in snapshot');

    // Participant بهار MUST see the DM
    const baharSnap = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: bahar.token });
    assert.equal(baharSnap.status, 200);
    assert.ok(baharSnap.text.includes('محرمانه برای بهار'), 'DM recipient must see private DM');

    // Direct thread endpoint: 3rd user سارا gets 403 even with exact threadId
    const tid = dmThreadIdFor(adminName, 'بهار');
    const saraDm = await apiReq(srv.baseUrl, `/api/v1/chat/dm/${encodeURIComponent(tid)}`, { token: sara.token });
    assert.equal(saraDm.status, 403, '3rd user must get 403 on direct DM thread read');

    // Participant بهار gets 200
    const baharDm = await apiReq(srv.baseUrl, `/api/v1/chat/dm/${encodeURIComponent(tid)}`, { token: bahar.token });
    assert.equal(baharDm.status, 200);
    assert.equal(baharDm.json.messages.length, 1);

    // Supervisor ناظر gets 200 AND triggers audit log entry
    const nazirDm = await apiReq(srv.baseUrl, `/api/v1/chat/dm/${encodeURIComponent(tid)}`, { token: nazir.token });
    assert.equal(nazirDm.status, 200);
    assert.equal(nazirDm.json.supervised, true);

    const auditRes = await apiReq(srv.baseUrl, '/api/v1/admin/audit?event=dm_supervise_view', { token: adminTok });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.json.items.some((e) => e.actor === 'nazir@test.local' && e.target === tid));

    // ---- #4: Attachment security & DM scoping ----
    const badSvg = await apiReq(srv.baseUrl, '/api/v1/chat/attachments', {
      method: 'POST',
      token: adminTok,
      body: { fileName: 'evil.svg', dataBase64: Buffer.from('<svg onload=alert(1)></svg>').toString('base64'), scope: 'channel' },
    });
    assert.equal(badSvg.status, 400, 'SVG upload must be rejected');

    const fakeJpg = await apiReq(srv.baseUrl, '/api/v1/chat/attachments', {
      method: 'POST',
      token: adminTok,
      body: { fileName: 'fake.jpg', dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64'), scope: 'channel' },
    });
    assert.equal(fakeJpg.status, 400, 'fake JPG with script payload must be rejected');

    const fakeExe = await apiReq(srv.baseUrl, '/api/v1/chat/attachments', {
      method: 'POST',
      token: adminTok,
      body: { fileName: 'photo.jpg', dataBase64: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]).toString('base64'), scope: 'channel' },
    });
    assert.equal(fakeExe.status, 400, 'MZ executable disguised as JPG must be rejected');

    const goodPng = await apiReq(srv.baseUrl, '/api/v1/chat/attachments', {
      method: 'POST',
      token: adminTok,
      body: { fileName: 'receipt.png', dataBase64: TINY_PNG_B64, scope: 'dm', peer: 'بهار' },
    });
    assert.equal(goodPng.status, 201, `valid PNG failed: ${goodPng.text}`);
    const attUrl = goodPng.json.attachment.url;

    // 3rd user سارا CANNOT download private DM attachment
    const saraDl = await apiReq(srv.baseUrl, attUrl, { token: sara.token });
    assert.equal(saraDl.status, 403, '3rd user must get 403 on private DM attachment');

    // Recipient بهار CAN download with hardened headers
    const baharDl = await apiReq(srv.baseUrl, attUrl, { token: bahar.token });
    assert.equal(baharDl.status, 200);
    assert.equal(baharDl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(baharDl.headers.get('content-security-policy'), "default-src 'none'");
    assert.equal(baharDl.headers.get('cache-control'), 'private, no-store');

    // ---- #8: Staff management report RBAC ----
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/analytics/staff-report', { token: bahar.token })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/analytics/staff-report', { token: sara.token })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/analytics/staff-report', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/analytics/staff-report', { token: viewerTok })).status, 403);

    const mgrRpt = await apiReq(srv.baseUrl, '/api/v1/analytics/staff-report', { token: adminTok });
    assert.equal(mgrRpt.status, 200);
    assert.ok(mgrRpt.json.report.formulas.taskCompletion);
    const baharRow = mgrRpt.json.report.staff.find((r) => r.name === 'بهار');
    assert.ok(baharRow, 'report must include بهار');
    assert.equal(baharRow.tasks.total, 2);
    assert.equal(baharRow.tasks.completionPct, 0);
    assert.equal(baharRow.calls.noResult, 1);
    assert.equal(baharRow.orders.duplicateCount, 1);
    assert.ok(mgrRpt.json.report.alerts.length >= 3, 'alerts must catch low tasks, no-result call, duplicate order, barcode mismatch');
  } finally {
    await srv.stop();
  }
});

test('Stage 3 unit: decodeChatAttachmentInput blocks oversized files and unsafe extensions', () => {
  const bigBuf = Buffer.alloc(6 * 1024 * 1024, 0xff);
  bigBuf[0] = 0xff; bigBuf[1] = 0xd8; bigBuf[2] = 0xff; bigBuf[3] = 0xe0;
  const bigRes = decodeChatAttachmentInput({ fileName: 'huge.jpg', dataBase64: bigBuf.toString('base64') });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.status, 413);

  const shRes = decodeChatAttachmentInput({ fileName: 'run.sh', dataBase64: Buffer.from('#!/bin/sh\nrm -rf /').toString('base64') });
  assert.equal(shRes.ok, false);
  assert.equal(shRes.status, 400);
});

test('Stage 3 unit: rich chat helpers escape XSS, filter messages, and gate analytics tab', () => {
  const safe = highlightMentionsHtml('<img src=x onerror=alert(1)> سلام @بهار', ['بهار']);
  assert.equal(safe.includes('<img'), false, 'HTML must be escaped before mention highlight');
  assert.ok(safe.includes('tc-mention'));

  const attHtml = renderAttachmentBubbleHtml({ kind: 'image', url: '/api/v1/chat/attachments/att_123', fileName: 'a.png', size: 2048 });
  assert.ok(attHtml.includes('data-auth-load'));
  assert.equal(attHtml.includes('src="/api/v1/chat/attachments'), false, 'no direct unauthenticated img src');

  const found = filterTeamChatMessages([
    { sender: 'بهار', body: 'رسید ارسال شد', attachment: { fileName: 'invoice.pdf' } },
    { sender: 'سارا', body: 'سلام' },
  ], 'invoice');
  assert.equal(found.length, 1);

  const staffTabs = getAllowedAnalyticsTabs({ role: 'staff', permissions: ['analytics.view'] });
  assert.equal(staffTabs.some((t) => t.id === 'staff_mgr'), false);
  const staffMgrTabs = getAllowedAnalyticsTabs({ role: 'staff', permissions: ['analytics.view', 'analytics.staff'] });
  assert.equal(staffMgrTabs.some((t) => t.id === 'staff_mgr'), true);
  const adminTabs = getAllowedAnalyticsTabs({ role: 'admin', isAdmin: true, permissions: ['*'] });
  assert.equal(adminTabs.some((t) => t.id === 'staff_mgr'), true);

  // Pure rule-based staff report check
  const rpt = computeStaffManagementReport({
    publicPart: { orders: [] },
    privatePart: {
      teamChat: { tasks: [{ id: 't1', assignee: 'علی', done: true }, { id: 't2', assignee: 'علی', done: false }] },
      calls: [{ id: 'c1', operator: 'علی', result: 'پاسخ داد', date: '1405/09/29', createdAt: Date.now() }],
      crmData: { promises: [], pbxCalls: [] },
    },
  });
  const ali = rpt.staff.find((s) => s.name === 'علی');
  assert.equal(ali.tasks.completionPct, 50);
  assert.equal(ali.calls.answerRatePct, 100);

  // CSP hygiene: zero inline styles in new/touched Stage 3 JS modules
  for (const f of [
    'web/src/modules/teamChat.js',
    'web/src/ui/teamChatRich.js',
    'web/src/services/chatMedia.js',
    'web/src/modules/staffReportPanel.js',
    'web/src/modules/analyticsHub.js',
  ]) {
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(/\bstyle\s*=\s*["'`]/.test(src), false, `${f} must not contain inline style=`);
    assert.equal(/<style[\s>]/i.test(src), false, `${f} must not inject <style> tags`);
  }
});
