import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  deriveCustomRules,
  filterPublicSnapshotForRole,
  filterPrivateSnapshotForRole,
  sanitizeParcelForRole,
  sanitizeLinkOrderForRole,
  sanitizeOrdersMetaForRole,
} from '../server/permissions.mjs';
import { redactCustomerPiiForPacker, stripOrderForPacker } from '../server/workflowEngine.mjs';
import { createChatAttachmentStore } from '../server/chatAttachments.mjs';
import { createSupervisor } from '../server/aiSupervisor.mjs';
import { mapPresetToServerRole } from '../web/src/modules/serverUsersPanel.js';
import { runUnifiedSearch } from '../web/src/ui/globalSearch.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@p1.test', password: 'Owner-P1-Pass-2026-xK9' };
const STRONG = 'Sample-P1-Pass-1234-ab';
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'p1-sec-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(dataDir) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000',
    LINK_RATE_MAX: '100000',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/v1/health`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error(`server failed: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: {
        'content-type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status, json };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, call, stop };
}

test('Stage 1: packer with customRules including priv.view/orders.contact/customers.view stays strictly locked', () => {
  const packerWithEscalatedCustom = {
    role: 'packer',
    name: 'انباردار',
    customRules: deriveCustomRules({
      keys: ['priv.view', 'orders.view', 'orders.contact', 'customers.view', 'crm.view', 'parcels.view', 'chat.use', 'accounting.view'],
    }),
  };

  const pub = {
    orders: [{
      id: 'o1',
      customerName: 'علی رضایی',
      city: 'تهران',
      phone: '09123456789',
      address: 'تهران خیابان ولیعصر پلاک ۵۰',
      postalCode: '1415512345',
      amount: 3200000,
      amountToman: 3200000,
      paymentMethod: 'snapppay',
      platform: 'اسنپ‌پی',
      netClaim: 2900000,
      note: 'تماس با 09123456789 کد پستی 1415512345 پرداخت با اسنپ‌پی',
      history: [
        { field: 'شماره تماس', from: '09120000000', to: '09123456789' },
        { field: 'روش پرداخت', from: 'کارت', to: 'اسنپ‌پی' },
        { field: 'وضعیت', from: 'جدید', to: 'آماده ارسال با 09121112233' },
      ],
    }],
    parcels: [{
      id: 'p1',
      barcode: '123456789012',
      phone: '09123456789',
      address: 'تهران خیابان ولیعصر',
      postageCost: 85000,
      postagePaidBySupplier: false,
      note: 'گیرنده 09123456789',
    }],
    linkOrders: [{
      id: 'l1',
      phone: '09123456789',
      address: 'تهران پلاک ۱۰',
      amount: 3200000,
      paymentMethod: 'snapppay',
      platform: 'اسنپ‌پی',
      deposit: 500000,
      hideReceiptsFromPacker: true,
      receipt: 'secret-receipt',
    }],
    ordersMeta: {
      edits: {
        o1: { phone: '09123456789', address: 'آدرس مخفی', note: 'شماره 09123456789' },
      },
    },
  };

  const outPub = filterPublicSnapshotForRole(pub, packerWithEscalatedCustom);
  const o = outPub.orders[0];
  assert.equal(o.customerName, 'علی رضایی');
  assert.equal(o.city, 'تهران');
  assert.equal(o.amount, 3200000);
  assert.equal(o.phone, '***');
  assert.equal(o.address, '***');
  assert.equal(o.postalCode, '***');
  assert.equal(o.paymentMethod, undefined);
  assert.equal(o.platform, undefined);
  assert.equal(o.netClaim, undefined);
  assert.ok(!o.note.includes('09123456789'));
  assert.ok(!o.note.includes('1415512345'));
  assert.ok(!o.note.includes('اسنپ‌پی'));
  assert.equal(o.history.length, 1);
  assert.ok(!o.history[0].to.includes('09121112233'));

  const p = outPub.parcels[0];
  assert.equal(p.phone, '***');
  assert.equal(p.address, '***');
  assert.equal(p.postageCost, undefined);
  assert.ok(!p.note.includes('09123456789'));

  const l = outPub.linkOrders[0];
  assert.equal(l.phone, '***');
  assert.equal(l.address, '***');
  assert.equal(l.amount, 3200000);
  assert.equal(l.paymentMethod, undefined);
  assert.equal(l.platform, undefined);
  assert.equal(l.deposit, undefined);
  assert.equal(l.receipt, undefined);

  assert.equal(outPub.ordersMeta.edits.o1.phone, '***');
  assert.equal(outPub.ordersMeta.edits.o1.address, '***');
  assert.ok(!outPub.ordersMeta.edits.o1.note.includes('09123456789'));

  // بخش خصوصی: customers / calls / crmData / accData / supportChat همه حذف می‌شوند حتی با customRules
  const priv = {
    customers: [{ id: 'c1', phone: '09123456789' }],
    calls: [{ id: 'call1', phone: '09123456789' }],
    crmData: { pbxCalls: [{ id: 'x' }] },
    accData: { accounts: [{ id: 'a1' }] },
    supportChat: { messages: [{ id: 's1', body: 'آدرس مشتری 09123456789' }] },
    teamChat: {
      channels: [{ id: 'ch_general', name: 'عمومی' }, { id: 'ch_support', name: 'پشتیبانی' }],
      messages: [
        { id: 'm1', channelId: 'ch_support', body: 'شماره مشتری 09123456789' },
        { id: 'm2', channelId: 'ch_general', body: 'تماس 09123456789', link: { type: 'customer', phone: '09123456789', subtitle: '09123456789 · تهران' } },
      ],
    },
  };
  const outPriv = filterPrivateSnapshotForRole(priv, packerWithEscalatedCustom);
  assert.equal(outPriv.customers, undefined);
  assert.equal(outPriv.calls, undefined);
  assert.equal(outPriv.crmData, undefined);
  assert.equal(outPriv.accData, undefined);
  assert.equal(outPriv.supportChat, undefined);
  assert.equal(outPriv.teamChat.channels.length, 1);
  assert.equal(outPriv.teamChat.channels[0].id, 'ch_general');
  assert.equal(outPriv.teamChat.messages.length, 1);
  assert.ok(!outPriv.teamChat.messages[0].body.includes('09123456789'));
  assert.equal(outPriv.teamChat.messages[0].link.phone, undefined);
  assert.equal(outPriv.teamChat.messages[0].link.subtitle, undefined);

  // بررسی مستقیم sanitize توابع مستقل
  assert.equal(sanitizeParcelForRole(pub.parcels[0], packerWithEscalatedCustom).phone, '***');
  assert.equal(sanitizeLinkOrderForRole(pub.linkOrders[0], packerWithEscalatedCustom).address, '***');
  assert.equal(sanitizeOrdersMetaForRole(pub.ordersMeta, packerWithEscalatedCustom).edits.o1.phone, '***');
});

test('Stage 1: chatAttachments blocks packer from downloading supportChat attachments', () => {
  const dir = tmp();
  try {
    const store = createChatAttachmentStore({ dataDir: dir });
    const savedSupport = store.saveAttachment({
      dataBase64: TINY_PNG_B64,
      fileName: 'support-receipt.png',
      scope: 'channel',
      channelId: 'ch_support',
      user: { name: 'ادمین', email: 'a@b.c' },
    });
    assert.equal(savedSupport.ok, true);
    const packerRes = store.getAttachmentForUser(savedSupport.attachment.id, { role: 'packer', name: 'بسته‌بند' });
    assert.equal(packerRes.ok, false);
    assert.equal(packerRes.status, 403);

    const savedTeam = store.saveAttachment({
      dataBase64: TINY_PNG_B64,
      fileName: 'box.png',
      scope: 'channel',
      channelId: 'ch_general',
      user: { name: 'ادمین', email: 'a@b.c' },
    });
    assert.equal(savedTeam.ok, true);
    const packerOk = store.getAttachmentForUser(savedTeam.attachment.id, { role: 'packer', name: 'بسته‌بند' });
    assert.equal(packerOk.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 1: UI role map sends real packer role and globalSearch strips postageCost & order notes for packer', () => {
  assert.equal(mapPresetToServerRole('packer'), 'packer');

  const res = runUnifiedSearch(
    'محرمانه',
    {
      role: { role: 'packer', roleKey: 'packer', isAdmin: false, permissions: ['orders.view', 'parcels.view', 'packing.view'] },
      state: {
        orders: [{ id: 'o1', oc: 10, customerName: 'زهرا', city: 'شیراز', product: 'کیف', amount: 1500000, note: 'یادداشت محرمانه 09123456789' }],
        parcels: [{ id: 'p1', barcode: '12345678', name: 'زهرا', city: 'شیراز', postageCost: 92000 }],
      },
    },
    { filter: 'all' }
  );
  assert.equal(res.some((r) => r.type === 'note'), false);

  const pRes = runUnifiedSearch(
    '12345678',
    {
      role: { role: 'packer', roleKey: 'packer', isAdmin: false, permissions: ['orders.view', 'parcels.view', 'packing.view'] },
      state: {
        orders: [],
        parcels: [{ id: 'p1', barcode: '12345678', name: 'زهرا', city: 'شیراز', postageCost: 92000 }],
      },
    },
    { filter: 'parcel' }
  );
  assert.equal(pRes.length, 1);
  assert.ok(!String(pRes[0].subtitle || '').includes('پست'));
});

test('Stage 1: server live/events hides supportChat and redacts phone numbers for packer', async () => {
  const dir = tmp();
  const s = await startServer(dir);
  try {
    const loginAdmin = await s.call('POST', '/api/v1/auth/login', { body: OWNER });
    const adminTok = loginAdmin.json.accessToken;
    const c = await s.call('POST', '/api/v1/admin/users', { token: adminTok, body: { email: 'pk1@p1.test', name: 'بسته‌بند اول', role: 'packer' } });
    assert.equal(c.status, 201);
    const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password: STRONG } });
    const packerTok = a.json.accessToken;

    const before = await s.call('GET', '/api/v1/live/events?after=0&wait=0', { token: packerTok });
    assert.equal(before.status, 200);
    const startSeq = before.json.seq;

    // انتشار یک پیام پشتیبانی و یک پیام عمومی حاوی شماره تلفن
    const put = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: adminTok,
      body: {
        privatePart: {
          teamChat: {
            channels: [{ id: 'ch_support', name: 'پشتیبانی' }, { id: 'ch_general', name: 'عمومی' }],
            messages: [
              { id: 'ms1', channelId: 'ch_support', sender: 'ادمین', body: 'آدرس مشتری 09129998877', createdAt: Date.now() },
              { id: 'mg1', channelId: 'ch_general', sender: 'ادمین', body: 'پیگیری سفارش 09129998877', createdAt: Date.now() },
            ],
          },
        },
      },
    });
    assert.equal(put.status, 200);

    const evs = await s.call('GET', `/api/v1/live/events?after=${startSeq}&wait=0`, { token: packerTok });
    assert.equal(evs.status, 200);
    const chatEvs = (evs.json.items || []).filter((e) => e.type === 'chat');
    assert.ok(chatEvs.every((e) => e.chat.channelId !== 'ch_support'));
    assert.ok(chatEvs.every((e) => !String(e.chat.preview || '').includes('09129998877')));
  } finally {
    await s.stop();
  }
});

test('Stage 1: aiSupervisor verifyMonitorKey handles corrupt hash safely and redactCustomerPiiForPacker covers Persian digits', () => {
  const dir = tmp();
  try {
    const sup = createSupervisor({ dataDir: dir, readDb: () => ({}), writeDbAtomic: () => {}, auditLog: { append: () => {} } });
    fs.writeFileSync(path.join(dir, 'supervisor-secrets.json'), JSON.stringify({ monitorKeyHash: 'not-valid-hex' }));
    assert.equal(sup.verifyMonitorKey('mon_0000000000000000000000000000'), false);
    const red = redactCustomerPiiForPacker('موبایل ۰۹۱۲۳۴۵۶۷۸۹ کد پستی ۱۴۱۵۵۱۲۳۴۵ اسنپ‌پی');
    assert.ok(!red.includes('۰۹۱۲۳۴۵۶۷۸۹'));
    assert.ok(!red.includes('۱۴۱۵۵۱۲۳۴۵'));
    assert.ok(!red.includes('اسنپ‌پی'));
    const sOrd = stripOrderForPacker({ id: 'x', amount: 1000, netClaim: 500, paymentMethod: 'snapppay', platform: 'SnappPay' });
    assert.equal(sOrd.amount, 1000);
    assert.equal(sOrd.netClaim, undefined);
    assert.equal(sOrd.paymentMethod, undefined);
    assert.equal(sOrd.platform, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
