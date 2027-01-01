import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { filterRowsByOperator } from '../server/permissions.mjs';
import { computeStaffManagementReport } from '../server/staffAnalytics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@g10a.test', password: 'Owner-G10A-Pass-2026-xK9' };
const STRONG = 'Sample-G10A-Pass-1234-ab';
const CDR_SECRET = 'cdr-secret-g10a-test-key-2026';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'g10a-'));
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
    ACCOUNTANT_EMAIL: '',
    ACCOUNTANT_PASSWORD: '',
    STAFF_EMAIL: '',
    STAFF_PASSWORD: '',
    VIEWER_EMAIL: '',
    VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    CDR_WEBHOOK_SECRET: CDR_SECRET,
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
    if (i === 99) throw new Error(`server failed to start: ${out}`);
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
  return { base, dataDir, call, stop };
}

async function loginApi(s, email, password) {
  const r = await s.call('POST', '/api/v1/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

async function makeUser(s, adminTok, { email, name, role, permissions }) {
  const c = await s.call('POST', '/api/v1/admin/users', { token: adminTok, body: { email, name, role } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  if (Array.isArray(permissions)) {
    const p = await s.call('PATCH', `/api/v1/admin/users/${encodeURIComponent(c.json.user.id)}`, {
      token: adminTok,
      body: { permissions },
    });
    assert.equal(p.status, 200, JSON.stringify(p.json));
  }
  const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password: STRONG } });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return { id: c.json.user.id, token: a.json.accessToken, name, email, password: STRONG };
}

test('Bug 1: staff sync with customRules preserves colleague promises/crmData and persists customers.edit delta', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const staffA = await makeUser(s, admin.accessToken, {
      email: 'a1@g10a.test',
      name: 'علی رضایی',
      role: 'staff',
      permissions: ['orders.view', 'orders.create', 'crm.view', 'crm.create', 'customers.view', 'customers.edit'],
    });
    const staffB = await makeUser(s, admin.accessToken, {
      email: 'b1@g10a.test',
      name: 'سارا محمدی',
      role: 'staff',
      permissions: ['orders.view', 'crm.view', 'crm.create'],
    });

    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: { schemaVersion: 5, orders: [] },
        privatePart: {
          customers: [
            { id: 'c1', name: 'مشتری اول', phone: '09120001111', updatedAt: 100 },
            { id: 'c2', name: 'مشتری دوم', phone: '09120002222', updatedAt: 100 },
          ],
          crmData: {
            promises: [
              { id: 'p1', operator: staffA.name, note: 'وعده علی', done: false, updatedAt: 100 },
              { id: 'p2', operator: staffB.name, note: 'وعده سارا', done: false, updatedAt: 100 },
            ],
            om: { o1: { tag: 'vip' } },
            codes: { customers: { c1: 1001 }, nextCustomerCode: 1002 },
            pbxCalls: [{ id: 'pbx1', op: staffB.name, operator: staffB.name, phone: '989121112233' }],
          },
        },
      },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    const syncRes = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: staffA.token,
      body: {
        expectedRev: seed.json.rev,
        delta: true,
        privatePart: {
          customers: [{ id: 'c1', name: 'مشتری اول ویرایش‌شده', phone: '09120001111', updatedAt: 200 }],
          crmData: {
            promises: [{ id: 'p1', operator: staffA.name, note: 'وعده علی آپدیت', done: true, updatedAt: 200 }],
          },
        },
      },
    });
    assert.equal(syncRes.status, 200, JSON.stringify(syncRes.json));

    const after = await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken });
    assert.equal(after.status, 200);
    const crm = after.json.privatePart?.crmData || {};
    const pIds = (crm.promises || []).map((p) => p?.id).sort();
    assert.deepEqual(pIds, ['p1', 'p2'], 'both p1 and colleague promise p2 must survive staff sync');
    assert.equal(crm.promises.find((p) => p.id === 'p2')?.note, 'وعده سارا');
    assert.equal(crm.promises.find((p) => p.id === 'p1')?.done, true);
    assert.deepEqual(crm.om, { o1: { tag: 'vip' } }, 'crmData.om must survive');
    assert.equal(crm.codes?.customers?.c1, 1001, 'crmData.codes must survive');
    assert.equal(crm.pbxCalls?.length, 1, 'crmData.pbxCalls must survive');

    const custs = after.json.privatePart?.customers || [];
    assert.equal(custs.length, 2, 'existing customer c2 must survive delta edit');
    assert.equal(custs.find((c) => c.id === 'c1')?.name, 'مشتری اول ویرایش‌شده', 'customers.edit change must be persisted');
  } finally {
    await s.stop();
  }
});

test('Bug 2: closed order rejects seller financial overrides and new seller order clamps paidAmount/deposit', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const seller = await makeUser(s, admin.accessToken, {
      email: 'seller2@g10a.test',
      name: 'فروشنده دوم',
      role: 'staff',
    });

    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            {
              id: 'ord_closed_1',
              oc: 3001,
              customerName: 'مشتری تست',
              phone: '09123334455',
              seller: seller.name,
              sellerUserId: seller.id,
              product: 'کفش چرم',
              amount: 2000000,
              amountToman: 2000000,
              grossPrice: 2000000,
              amountRial: 20000000,
              discountAmount: 100000,
              paidAmount: 500000,
              deposit: 500000,
              remaining: 1400000,
              paymentMethod: 'card',
              discountMode: 'manual',
              discountPlanId: 'plan_1',
              platformDiscountShareBp: 500,
              notes: 'یادداشت قبلی',
              workflow: { stage: 'closed', wfVersion: 2, stageEnteredAt: 100, events: [] },
            },
          ],
        },
      },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    const tamper = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: seller.token,
      body: {
        expectedRev: seed.json.rev,
        delta: true,
        publicPart: {
          orders: [
            {
              id: 'ord_closed_1',
              oc: 3001,
              customerName: 'مشتری هک‌شده',
              paidAmount: 999999,
              deposit: 999999,
              remaining: 0,
              grossPrice: 1,
              amountRial: 10,
              paymentMethod: 'cash',
              discountMode: 'platform',
              discountPlanId: 'plan_evil',
              platformDiscountShareBp: 9999,
              notes: 'یادداشت جدید مجاز',
            },
            {
              id: 'ord_new_seller_1',
              customerName: 'مشتری جدید',
              phone: '09124445566',
              product: 'کمربند چرم',
              lines: [{ lineId: 'l1', name: 'کمربند چرم', qty: 1, unitPrice: 1000000 }],
              discountAmount: 100000,
              paidAmount: 9999999,
              deposit: 8888888,
            },
          ],
        },
      },
    });
    assert.equal(tamper.status, 200, JSON.stringify(tamper.json));

    const after = await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken });
    const closedOrd = after.json.publicPart.orders.find((o) => o.id === 'ord_closed_1');
    assert.equal(closedOrd.paidAmount, 500000, 'closed order paidAmount must not change');
    assert.equal(closedOrd.deposit, 500000, 'closed order deposit must not change');
    assert.equal(closedOrd.remaining, 1400000, 'closed order remaining must not change');
    assert.equal(closedOrd.grossPrice, 2000000, 'closed order grossPrice must not change');
    assert.equal(closedOrd.amountRial, 20000000, 'closed order amountRial must not change');
    assert.equal(closedOrd.paymentMethod, 'card', 'closed order paymentMethod must not change');
    assert.equal(closedOrd.discountMode, 'manual', 'closed order discountMode must not change');
    assert.equal(closedOrd.discountPlanId, 'plan_1', 'closed order discountPlanId must not change');
    assert.equal(closedOrd.platformDiscountShareBp, 500, 'closed order platformDiscountShareBp must not change');
    assert.equal(closedOrd.customerName, 'مشتری تست', 'closed order customerName must not change');
    assert.equal(closedOrd.notes, 'یادداشت جدید مجاز', 'allowed note field should still update');

    const newOrd = after.json.publicPart.orders.find((o) => o.id === 'ord_new_seller_1');
    assert.ok(newOrd, 'new seller order should be created');
    assert.equal(newOrd.paidAmount, 900000, 'new seller paidAmount must be clamped to finalAmount (900000)');
    assert.equal(newOrd.deposit, 900000, 'new seller deposit must be clamped to finalAmount (900000)');
    assert.equal(newOrd.remaining, 0, 'new seller remaining must be 0 when paidAmount equals finalAmount');
  } finally {
    await s.stop();
  }
});

test('Bug 3: packer cannot read/write supportChat or ch_support, and packer parcels updates are persisted', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const packer = await makeUser(s, admin.accessToken, {
      email: 'packer3@g10a.test',
      name: 'مسئول بسته',
      role: 'packer',
    });

    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            { id: 'ord_p1', oc: 4001, customerName: 'خریدار', phone: '09127778899', product: 'کیف', amount: 1500000 },
          ],
          parcels: [{ id: 'prc_1', barcode: '123456789012345678901234', orderId: 'ord_p1', carrierId: 'post' }],
        },
        privatePart: {
          supportChat: { messages: [{ id: 'sm_1', sender: 'مدیر', body: 'پیام محرمانه پشتیبانی' }] },
          teamChat: {
            channels: [
              { id: 'ch_general', name: 'عمومی' },
              { id: 'ch_support', name: 'پشتیبانی' },
            ],
            messages: [
              { id: 'tm_1', channelId: 'ch_general', sender: 'مدیر', body: 'سلام تیم' },
              { id: 'tm_sup', channelId: 'ch_support', sender: 'مدیر', body: 'فقط پشتیبانی' },
            ],
          },
        },
      },
    });
    assert.equal(seed.status, 200);

    // 1) Snapshot requested with supportChat must NOT expose supportChat to packer
    const pSnap = await s.call('GET', '/api/v1/sync/snapshot?sections=orders,parcels,teamChat,supportChat', { token: packer.token });
    assert.equal(pSnap.status, 200);
    assert.equal('supportChat' in (pSnap.json.privatePart || {}), false, 'packer snapshot must not contain supportChat');

    // 2) Direct API write to supportChat by packer must be rejected (403)
    const writeSup = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: packer.token,
      body: {
        expectedRev: seed.json.rev,
        delta: true,
        privatePart: {
          supportChat: { messages: [{ id: 'sm_evil', sender: packer.name, body: 'نفوذ به پشتیبانی' }] },
        },
      },
    });
    assert.equal(writeSup.status, 403, `expected 403 for packer writing supportChat, got ${writeSup.status}`);

    // 3) Direct API write to ch_support inside teamChat by packer must be rejected (403)
    const writeChSup = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: packer.token,
      body: {
        expectedRev: seed.json.rev,
        delta: true,
        privatePart: {
          teamChat: { messages: [{ id: 'tm_evil', channelId: 'ch_support', sender: packer.name, body: 'نفوذ به کانال پشتیبانی' }] },
        },
      },
    });
    assert.equal(writeChSup.status, 403, `expected 403 for packer writing ch_support, got ${writeChSup.status}`);

    // 4) Packer parcels update MUST be persisted without overwriting orders
    const pParcel = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: packer.token,
      body: {
        expectedRev: seed.json.rev,
        delta: true,
        publicPart: {
          orders: [{ id: 'ord_p1', customerName: 'نباید عوض شود', amount: 1 }],
          parcels: [{ id: 'prc_2', barcode: '999999999999999999999999', orderId: 'ord_p1', carrierId: 'post' }],
        },
      },
    });
    assert.equal(pParcel.status, 200, JSON.stringify(pParcel.json));

    const after = await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken });
    const parcelIds = (after.json.publicPart.parcels || []).map((p) => p.id).sort();
    assert.deepEqual(parcelIds, ['prc_1', 'prc_2'], 'packer parcel addition must be saved');
    assert.equal(after.json.publicPart.orders[0].amount, 1500000, 'packer must not overwrite orders');
  } finally {
    await s.stop();
  }
});

test('Bug 4: CDR calls write both op and operator, stay hidden from other staff, and attribute in staffAnalytics', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const staffA = await makeUser(s, admin.accessToken, {
      email: 'opA@g10a.test',
      name: 'اپراتور الف',
      role: 'staff',
    });
    const staffB = await makeUser(s, admin.accessToken, {
      email: 'opB@g10a.test',
      name: 'اپراتور ب',
      role: 'staff',
    });

    // Configure Telefonchy extension -> staffA
    const cfgRes = await s.call('PUT', '/api/v1/telefonchy/config', {
      token: admin.accessToken,
      body: {
        defaultOperator: staffA.name,
        operators: { '2191001122': staffA.name },
      },
    });
    assert.equal(cfgRes.status, 200, JSON.stringify(cfgRes.json));

    const cdrRes = await s.call('POST', `/api/v1/cdr/telefonchy/${encodeURIComponent(CDR_SECRET)}`, {
      body: {
        event: 'hangup',
        unique_id: 'cdr_test_opA_1',
        src: '09129998877',
        dst: '2191001122',
        direction: 'inbound',
        disposition: 'ANSWERED',
        duration: 45,
        billsec: 40,
        wait: 5,
      },
    });
    assert.equal(cdrRes.status, 200, JSON.stringify(cdrRes.json));
    assert.equal(cdrRes.json.stored, true);

    const adminSnap = await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken });
    const storedCall = (adminSnap.json.privatePart?.crmData?.pbxCalls || []).find((c) => c.id === 'cdr_test_opA_1');
    assert.ok(storedCall, 'CDR call must be stored');
    assert.equal(storedCall.op, staffA.name);
    assert.equal(storedCall.operator, staffA.name, 'ingestCdrCall must set call.operator as well as call.op');

    const snapB = await s.call('GET', '/api/v1/sync/snapshot', { token: staffB.token });
    const pbxB = snapB.json.privatePart?.crmData?.pbxCalls || [];
    assert.equal(pbxB.some((c) => c.id === 'cdr_test_opA_1'), false, 'staff B must not see staff A CDR call');

    // Legacy call having only .op must also be filtered correctly & attributed in staffAnalytics
    const legacyRows = [{ id: 'legacy_opA', op: staffA.name, at: Date.now() }];
    assert.equal(filterRowsByOperator(legacyRows, { role: 'staff', name: staffB.name }).length, 0);
    assert.equal(filterRowsByOperator(legacyRows, { role: 'staff', name: staffA.name }).length, 1);

    const report = computeStaffManagementReport(
      {
        publicPart: { orders: [] },
        privatePart: {
          calls: [{ id: 'mc1', op: staffA.name, result: 'پاسخ داده شد', createdAt: Date.now() }],
          crmData: { pbxCalls: legacyRows, promises: [{ id: 'pr1', op: staffA.name, done: false }] },
        },
      },
      {
        accountsUsers: [{ id: staffA.id, email: staffA.email, name: staffA.name, role: 'staff' }],
        period: 'month',
      }
    );
    const rowA = (report.staff || []).find((r) => r.name === staffA.name);
    assert.ok(rowA, 'staffAnalytics report should include operator A');
    assert.ok((rowA.calls?.total || 0) >= 2, `expected >= 2 calls attributed via .op fallback, got ${JSON.stringify(rowA.calls)}`);
    assert.equal(rowA.promises?.open, 1, 'promise attributed via .op fallback must be counted');
  } finally {
    await s.stop();
  }
});
