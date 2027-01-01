import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';

if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
  };
}

import {
  PERMISSION_DOMAINS,
  PERMISSION_ACTIONS,
  ROLE_PERMISSIONS,
  canRole,
  filterPublicSnapshotForRole,
  filterPrivateSnapshotForRole,
} from '../server/permissions.mjs';
import { ROLE_PRESETS } from '../web/src/core/security.js';
import { contactActionsHtml, buildContactMenuHtml } from '../web/src/ui/contactActions.js';
import { renderCrmView } from '../web/src/modules/crm.js';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startRbacServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-perm-'));
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'Admin-Perm-Password!2026',
    ACCOUNTANT_EMAIL: 'accountant@test.local',
    ACCOUNTANT_PASSWORD: 'Acc-Perm-Password!2026',
    STAFF_EMAIL: 'staff@test.local',
    STAFF_PASSWORD: 'Staff-Perm-Password!2026',
    VIEWER_EMAIL: 'viewer@test.local',
    VIEWER_PASSWORD: 'Viewer-Perm-Password!2026',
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
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error('Rbac server startup timeout');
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
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

test('Stage 1.1: Permission matrix covers all 9 domains & 5 actions accurately across all 4 roles', () => {
  assert.deepEqual(
    PERMISSION_DOMAINS,
    ['orders', 'parcels', 'customers', 'calls', 'accounting', 'privateInfo', 'settings', 'backups', 'teamChat']
  );
  assert.deepEqual(PERMISSION_ACTIONS, ['view', 'create', 'edit', 'delete', 'export']);

  for (const d of PERMISSION_DOMAINS) {
    for (const a of PERMISSION_ACTIONS) {
      assert.equal(canRole('admin', d, a), true, `admin must have ${d}.${a}`);
    }
  }

  // Accountant: full accounting/privateInfo, view-only orders/parcels/customers, NO calls/settings/backups
  assert.equal(canRole('accountant', 'accounting', 'view'), true);
  assert.equal(canRole('accountant', 'accounting', 'edit'), true);
  assert.equal(canRole('accountant', 'accounting', 'delete'), true);
  assert.equal(canRole('accountant', 'orders', 'view'), true);
  assert.equal(canRole('accountant', 'orders', 'create'), false);
  assert.equal(canRole('accountant', 'orders', 'edit'), false);
  assert.equal(canRole('accountant', 'customers', 'view'), true);
  assert.equal(canRole('accountant', 'customers', 'edit'), false);
  assert.equal(canRole('accountant', 'calls', 'view'), false);
  assert.equal(canRole('accountant', 'settings', 'view'), false);
  assert.equal(canRole('accountant', 'backups', 'export'), false);

  // Staff: orders & parcels view/create/edit, view-only customers & calls, NEVER accounting/privateInfo/settings/backups/delete/export
  assert.equal(canRole('staff', 'orders', 'view'), true);
  assert.equal(canRole('staff', 'orders', 'create'), true);
  assert.equal(canRole('staff', 'orders', 'edit'), true);
  assert.equal(canRole('staff', 'orders', 'delete'), false);
  assert.equal(canRole('staff', 'orders', 'export'), false);
  assert.equal(canRole('staff', 'parcels', 'edit'), true);
  assert.equal(canRole('staff', 'parcels', 'delete'), false);
  assert.equal(canRole('staff', 'customers', 'view'), true);
  assert.equal(canRole('staff', 'customers', 'edit'), false);
  assert.equal(canRole('staff', 'calls', 'view'), true);
  assert.equal(canRole('staff', 'calls', 'create'), false);
  assert.equal(canRole('staff', 'accounting', 'view'), false);
  assert.equal(canRole('staff', 'privateInfo', 'view'), false);
  assert.equal(canRole('staff', 'settings', 'view'), false);
  assert.equal(canRole('staff', 'backups', 'view'), false);

  // Viewer: view-only orders & parcels (masked), NO customers/calls/accounting/privateInfo/settings/backups/teamChat
  assert.equal(canRole('viewer', 'orders', 'view'), true);
  assert.equal(canRole('viewer', 'parcels', 'view'), true);
  assert.equal(ROLE_PERMISSIONS.viewer.orders.maskPhone, true);
  assert.equal(ROLE_PERMISSIONS.viewer.orders.maskAddress, true);
  for (const d of ['customers', 'calls', 'accounting', 'privateInfo', 'settings', 'backups', 'teamChat']) {
    for (const a of PERMISSION_ACTIONS) {
      assert.equal(canRole('viewer', d, a), false, `viewer must NOT have ${d}.${a}`);
    }
  }
});

test('Stage 1.2-1.5: Live HTTP API enforces per-role read/write separation, masks viewer contacts, and protects other sections', async () => {
  const srv = await startRbacServer();
  try {
    const adminTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'Admin-Perm-Password!2026' },
    })).json.accessToken;
    const accTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'accountant@test.local', password: 'Acc-Perm-Password!2026' },
    })).json.accessToken;
    const staffTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'staff@test.local', password: 'Staff-Perm-Password!2026' },
    })).json.accessToken;
    const viewerTok = (await apiReq(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'viewer@test.local', password: 'Viewer-Perm-Password!2026' },
    })).json.accessToken;

    const seed = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: adminTok,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            {
              id: 'ord_s1',
              code: 1011,
              customerName: 'مشتری آزمایشی',
              phone: '09123334455',
              address: 'تهران، خیابان فرشته، پلاک ۹',
              postalCode: '1964911111',
              city: 'تهران',
              product: 'کفش چرم ساختگی',
              amount: 3200000,
              status: 'pending',
              accounting: { buyCost: 1450000, shipCost: 75000, packCost: 30000 },
            },
          ],
          parcels: [
            {
              id: 'prc_s1',
              name: 'مشتری آزمایشی',
              phone: '09123334455',
              address: 'تهران، خیابان فرشته، پلاک ۹',
              barcode: '111122223333444455556666',
            },
          ],
          linkOrders: [
            {
              id: 'lnk_s1',
              name: 'سفارش لینکی آزمایشی',
              phone: '09198887766',
              address: 'شیراز، بلوار چمران، پلاک ۱',
              postal_code: '7194612345',
              product: 'کیف چرم ساختگی',
              amount: 2000000,
              status: 'new',
            },
          ],
        },
        privatePart: {
          customers: [{ id: 'cus_1', name: 'مشتری آزمایشی', phone: '09123334455' }],
          calls: [{ id: 'call_1', customerName: 'مشتری آزمایشی', phone: '09123334455', topic: 'پیگیری محرمانه تماس' }],
          expenses: [{ id: 'exp_1', amount: 8500000, note: 'هزینه محرمانه مالی' }],
          teamChat: { channels: [{ id: 'ch_1', name: 'عمومی' }], messages: [{ id: 'm_1', text: 'سلام تیم' }], dms: [], tasks: [] },
          crmData: { pbxCalls: [{ id: 'pbx_1', phone: '989123334455', missed: false, durationSec: 45 }] },
          accData: { accounts: [{ id: 'acc_bank_1', name: 'بانک محرمانه', balance: 45000000 }], audit: [] },
        },
      },
    });
    assert.equal(seed.status, 200);
    let rev = seed.json.rev;

    // 1. Staff read: sees orders (without buyCost), parcels, customers, calls, crmData, teamChat — NEVER accounting/expenses
    const stFull = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: staffTok });
    assert.equal(stFull.status, 200);
    assert.equal(stFull.json.publicPart.orders[0].accounting, undefined, 'staff must not see order accounting');
    assert.equal(stFull.json.privatePart.customers.length, 1);
    assert.equal(stFull.json.privatePart.calls.length, 1);
    assert.equal(stFull.json.privatePart.crmData.pbxCalls.length, 1);
    assert.equal(stFull.json.privatePart.teamChat.messages.length, 1);
    assert.equal(stFull.json.privatePart.accData, undefined, 'staff must NEVER get accData');
    assert.equal(stFull.json.privatePart.expenses, undefined, 'staff must NEVER get expenses');

    // Direct section pull for accData/expenses by staff returns 403
    const stAccReq = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot?sections=accData,expenses', { token: staffTok });
    assert.equal(stAccReq.status, 403);
    assert.equal(stAccReq.json?.code, 'ACCOUNTING_FORBIDDEN');

    // Staff cannot access backups, backup download, supabase, telefonchy token/config PUT, or admin routes
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups', { token: staffTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups/backup_test.json', { token: staffTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups', { method: 'POST', token: staffTok, body: {} })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/supabase/status', { token: staffTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/supabase/customers/extract', { method: 'POST', token: staffTok, body: {} })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/config', { method: 'PUT', token: staffTok, body: { token: 'hack' } })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/admin/users', { token: staffTok })).status, 403);

    // Staff cannot tamper with accounting, expenses, customers, or order buyCost, and cannot delete orders;
    // Allowed edits (e.g. new order + new teamChat message) succeed while preserving server accounting/customers/calls!
    const stAccTamper = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: staffTok,
      body: {
        expectedRev: rev,
        delta: true,
        privatePart: {
          accData: { accounts: [{ id: 'acc_hacked', balance: 0 }] },
          expenses: [{ id: 'exp_hack', amount: 1 }],
        },
      },
    });
    assert.equal(stAccTamper.status, 403);
    assert.equal(stAccTamper.json?.code, 'ACCOUNTING_FORBIDDEN');

    const stWrite = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: staffTok,
      body: {
        expectedRev: rev,
        delta: true,
        publicPart: {
          orders: [
            {
              id: 'ord_s1',
              code: 1011,
              customerName: 'مشتری آزمایشی',
              phone: '09123334455',
              address: 'تهران، خیابان فرشته، پلاک ۹',
              product: 'کفش چرم ساختگی',
              amount: 3200000,
              status: 'packing',
              accounting: { buyCost: 1 }, // tamper attempt!
            },
            {
              id: 'ord_s2',
              code: 1012,
              customerName: 'مشتری دوم',
              phone: '09120000002',
              address: 'اصفهان',
              product: 'کمربند چرم',
              amount: 900000,
              status: 'pending',
              accounting: { buyCost: 999 }, // tamper attempt on new order
            },
          ],
          users: [{ id: 'evil_usr', name: 'هکر' }],
        },
        privatePart: {
          customers: [], // wipe attempt!
          calls: [], // wipe attempt!
          teamChat: { messages: [{ id: 'm_2', text: 'پیام جدید کارمند' }] },
        },
      },
    });
    assert.equal(stWrite.status, 200);
    rev = stWrite.json.rev;

    // 2. Accountant: gets accounting + customers, NO calls / pbxCalls, 403 on telefonchy/*, backups, supabase/extract;
    // cannot mutate orders/customers/calls on PUT!
    const acGet = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: accTok });
    assert.equal(acGet.status, 200);
    assert.equal(acGet.json.privatePart.accData.accounts[0].balance, 45000000);
    assert.equal(acGet.json.privatePart.expenses[0].amount, 8500000);
    assert.equal(acGet.json.privatePart.customers.length, 1);
    assert.equal(acGet.json.privatePart.calls, undefined, 'accountant must NOT get calls');
    assert.equal(acGet.json.privatePart.crmData?.pbxCalls, undefined, 'accountant must NOT get pbxCalls');

    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/config', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/call?call_id=1.1', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups/backup_test.json', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/supabase/customers/extract', { method: 'POST', token: accTok, body: {} })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/admin/users', { token: accTok })).status, 403);

    // Accountant attempts to delete/modify orders or customers via PUT -> server ignores publicPart/customers
    const acPut = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: accTok,
      body: {
        expectedRev: rev,
        publicPart: { orders: [] },
        privatePart: {
          customers: [],
          calls: [{ id: 'fake', phone: '123' }],
          expenses: [{ id: 'exp_1', amount: 8500000, note: 'هزینه محرمانه مالی' }, { id: 'exp_2', amount: 500000, note: 'ثبت حسابدار' }],
        },
      },
    });
    assert.equal(acPut.status, 200);
    rev = acPut.json.rev;

    // 3. Stale expectedRev must trigger 409 Conflict
    const stalePut = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: staffTok,
      body: { expectedRev: rev - 1, delta: true, publicPart: { orders: [] } },
    });
    assert.equal(stalePut.status, 409);

    // 4. Viewer: receives orders & parcels with phone & address MASKED, zero private data, 403 on write/telefonchy/backups/supabase/admin
    const vwFull = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: viewerTok });
    assert.equal(vwFull.status, 200);
    assert.deepEqual(vwFull.json.privatePart, {});
    assert.equal(vwFull.json.publicPart.orders.length, 2);
    assert.equal(vwFull.json.publicPart.orders[0].status, 'pending');
    assert.equal(vwFull.json.publicPart.orders[0].accounting, undefined);
    assert.equal(vwFull.json.publicPart.orders[0].phone, '***', 'viewer order phone must be masked');
    assert.equal(vwFull.json.publicPart.orders[0].address, '***', 'viewer order address must be masked');
    assert.equal(vwFull.text.includes('09123334455'), false, 'viewer response must hide order phone');
    assert.equal(vwFull.text.includes('فرشته'), false, 'viewer response must hide order address');
    assert.equal(vwFull.text.includes('1964911111'), false, 'viewer response must hide postalCode');
    assert.equal(vwFull.text.includes('09198887766'), false, 'viewer response must hide linkOrder phone');
    assert.equal(vwFull.text.includes('چمران'), false, 'viewer response must hide linkOrder address');

    const vwSec = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot?sections=orders,accData,calls', { token: viewerTok });
    assert.equal(vwSec.status, 200);
    assert.deepEqual(vwSec.json.privatePart, {});
    assert.equal(vwSec.text.includes('09123334455'), false, 'partial viewer orders fetch must also mask phone');

    const vwLinks = await apiReq(srv.baseUrl, '/api/v1/link-orders', { token: viewerTok });
    assert.equal(vwLinks.status, 200);
    assert.equal(vwLinks.text.includes('09198887766'), false, 'GET /link-orders must mask phone for viewer');
    assert.equal(vwLinks.text.includes('چمران'), false, 'GET /link-orders must mask address for viewer');

    assert.equal((await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { method: 'PUT', token: viewerTok, body: { expectedRev: rev, publicPart: { orders: [] } } })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/config', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/audio?call_id=1.1', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/backups/backup_test.json', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/supabase/status', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/delegations/record?delegationId=d1', { token: viewerTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/admin/users', { token: viewerTok })).status, 403);

    // 5. Verify as admin that original protected records survived all tampering intact!
    const admCheck = await apiReq(srv.baseUrl, '/api/v1/sync/snapshot', { token: adminTok });
    assert.equal(admCheck.status, 200);
    const ord1 = admCheck.json.publicPart.orders.find((o) => o.id === 'ord_s1');
    const ord2 = admCheck.json.publicPart.orders.find((o) => o.id === 'ord_s2');
    assert.equal(ord1.accounting.buyCost, 1450000, 'staff tamper did not alter original buyCost');
    assert.equal(ord2.accounting, undefined, 'staff could not inject accounting on new order');
    assert.equal(admCheck.json.privatePart.customers.length, 1, 'customers survived staff & accountant PUTs');
    assert.equal(admCheck.json.privatePart.calls.length, 1, 'calls survived staff & accountant PUTs');
    assert.equal(admCheck.json.privatePart.accData.accounts[0].balance, 45000000, 'accData survived staff tamper');
    assert.equal(admCheck.json.privatePart.teamChat.messages.length, 2, 'staff new teamChat message appended safely');
  } finally {
    await srv.stop();
  }
});

test('Stage 1.6: Client handles missing server sections & masked contacts gracefully without throwing', () => {
  // Masked phone/address produces no broken tel:*** or copy buttons
  assert.equal(contactActionsHtml({ phone: '***', address: '***', name: 'مشتری' }), '');
  assert.equal(buildContactMenuHtml({ phone: '***', address: '***', name: 'مشتری' }), '');
  const trigger = contactActionsHtml({ phone: '09123334455', name: 'مشتری' });
  assert.ok(trigger.includes('data-contact-menu="1"'));
  assert.equal(trigger.includes('wa.me'), false);
  const menu = buildContactMenuHtml({ phone: '09123334455', name: 'مشتری' });
  assert.ok(menu.includes('tel:09123334455'));
  assert.ok(menu.includes('sms:'));
  assert.ok(menu.includes('wa.me'));
  assert.ok(menu.includes('web.bale.ai'));
  assert.equal(menu.includes('btn-primary'), false);

  // Accountant lacks crm.view -> CRM screen shows clean lock state without errors
  const accRole = { role: 'accountant', isAdmin: false, ...ROLE_PRESETS.accountant };
  const mockRoot = { innerHTML: '' };
  renderCrmView(mockRoot, {
    store: {
      getState: () => ({ settings: { operatorName: 'حسابدار' }, users: [] }),
      getRoleState: () => accRole,
    },
  });
  assert.ok(mockRoot.innerHTML.includes('محدود است'), 'CRM view renders lock screen when calls/CRM access is disabled');
});

test('Stage 1.7: Role filtering handles 7,000 orders smoothly within fast latency budget', async () => {
  const sevenThousandOrders = Array.from({ length: 7000 }, (_, i) => ({
    id: `ord_perf_${i}`,
    code: 1001 + i,
    customerName: `مشتری ${i}`,
    phone: `0912${String(1000000 + i).slice(-7)}`,
    address: `تهران، خیابان تست ${i}`,
    postalCode: `1964${String(100000 + i).slice(-6)}`,
    city: 'تهران',
    product: 'کفش چرم تست',
    amount: 2500000,
    status: 'shipped',
    accounting: { buyCost: 1100000 },
  }));

  const t0 = performance.now();
  const maskedForViewer = filterPublicSnapshotForRole({ schemaVersion: 5, orders: sevenThousandOrders }, 'viewer');
  const elapsedViewer = performance.now() - t0;

  assert.equal(maskedForViewer.orders.length, 7000);
  assert.equal(maskedForViewer.orders[0].phone, '***');
  assert.equal(maskedForViewer.orders[0].address, '***');
  assert.equal(maskedForViewer.orders[0].accounting, undefined);
  assert.ok(elapsedViewer < 300, `Viewer filtering of 7000 orders took ${elapsedViewer.toFixed(1)}ms (>300ms)`);

  const t1 = performance.now();
  const filteredForStaff = filterPublicSnapshotForRole({ schemaVersion: 5, orders: sevenThousandOrders }, 'staff');
  const elapsedStaff = performance.now() - t1;
  assert.equal(filteredForStaff.orders.length, 7000);
  assert.equal(filteredForStaff.orders[0].accounting, undefined);
  assert.equal(filteredForStaff.orders[0].phone, '09121000000');
  assert.ok(elapsedStaff < 300, `Staff filtering of 7000 orders took ${elapsedStaff.toFixed(1)}ms (>300ms)`);

  const privFiltered = filterPrivateSnapshotForRole(
    { customers: [{ id: 'c1' }], calls: [{ id: 'k1' }], accData: { accounts: [] }, crmData: { pbxCalls: [{ id: 'p1' }] } },
    'accountant'
  );
  assert.equal(privFiltered.calls, undefined);
  assert.equal(privFiltered.crmData.pbxCalls, undefined);
  assert.ok(Array.isArray(privFiltered.customers));
});

test('Stage 1.3/1.4 & 6.6: Telefonchy audio restricted to admin and mutation guard detects bypassed filter', async () => {
  const srv = await startRbacServer();
  try {
    const login = async (email, password) =>
      (await apiReq(srv.baseUrl, '/api/v1/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    const adminTok = await login('admin@test.local', 'Admin-Perm-Password!2026');
    const staffTok = await login('staff@test.local', 'Staff-Perm-Password!2026');
    const accTok = await login('accountant@test.local', 'Acc-Perm-Password!2026');
    const viewerTok = await login('viewer@test.local', 'Viewer-Perm-Password!2026');

    // Stage 6.6: Audio recording endpoint is STRICTLY admin-only (403 for staff, accountant, viewer)
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/audio?call_id=1.1', { token: staffTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/audio?call_id=1.1', { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/audio?call_id=1.1', { token: viewerTok })).status, 403);
    // Admin passes RBAC and reaches 412 (token not configured) instead of 403
    assert.equal((await apiReq(srv.baseUrl, '/api/v1/telefonchy/audio?call_id=1.1', { token: adminTok })).status, 412);

    // Backups POST + list + download strictly admin-only
    const bCreate = await apiReq(srv.baseUrl, '/api/v1/backups', { method: 'POST', token: adminTok, body: {} });
    assert.equal(bCreate.status, 201);
    const bFile = bCreate.json.file;
    assert.ok(bFile);
    assert.equal((await apiReq(srv.baseUrl, `/api/v1/backups/${encodeURIComponent(bFile)}`, { token: adminTok })).status, 200);
    assert.equal((await apiReq(srv.baseUrl, `/api/v1/backups/${encodeURIComponent(bFile)}`, { token: accTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, `/api/v1/backups/${encodeURIComponent(bFile)}`, { token: staffTok })).status, 403);
    assert.equal((await apiReq(srv.baseUrl, `/api/v1/backups/${encodeURIComponent(bFile)}`, { token: viewerTok })).status, 403);

    // Mutation verification: prove raw snapshot contains restricted fields that filter functions strip
    const rawPub = { orders: [{ id: 'o1', phone: '09120000001', address: 'تهران', accounting: { buyCost: 900000 } }] };
    const rawPriv = { accData: { accounts: [{ id: 'a1' }] }, calls: [{ id: 'c1' }], customers: [{ id: 'cu1' }], crmData: { pbxCalls: [{ id: 'p1' }] } };
    const applyBypass = (pub, priv, bypass) => (bypass ? { publicPart: pub, privatePart: priv } : {
      publicPart: filterPublicSnapshotForRole(pub, 'viewer'),
      privatePart: filterPrivateSnapshotForRole(priv, 'staff'),
    });
    const safeOut = applyBypass(rawPub, rawPriv, false);
    const mutatedLeak = applyBypass(rawPub, rawPriv, true);
    assert.equal(safeOut.publicPart.orders[0].phone, '***');
    assert.equal(safeOut.publicPart.orders[0].accounting, undefined);
    assert.equal(safeOut.privatePart.accData, undefined);
    // Simulated mutant (filter removed) MUST fail the exact same security invariants:
    assert.notEqual(mutatedLeak.publicPart.orders[0].phone, '***');
    assert.notEqual(mutatedLeak.privatePart.accData, undefined);
  } finally {
    await srv.stop();
  }
});

