import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
  };
}

if (!globalThis.localStorage) globalThis.localStorage = createMemoryStorage();
if (!globalThis.sessionStorage) globalThis.sessionStorage = createMemoryStorage();

import {
  DEFAULT_CFG,
  resolveWidgetConfig,
  computeSafeRadialPositions,
  isWidgetItemAllowed,
} from '../web/src/modules/floatingWidget.js';
import { ROLE_PRESETS, can } from '../web/src/core/security.js';
import { renderTodayView } from '../web/src/modules/today.js';
import { renderParcelsView } from '../web/src/modules/parcels.js';
import { renderPhoneLookupResults } from '../web/src/modules/phoneLookup.js';
import { ROLE_ACCESS_MATRIX } from '../web/src/modules/tools.js';

const floatingWidgetJs = fs.readFileSync('web/src/modules/floatingWidget.js', 'utf8');
const appJs = fs.readFileSync('web/src/app.js', 'utf8');
const mobileMoreSheetJs = fs.readFileSync('web/src/ui/mobileMoreSheet.js', 'utf8');
const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
const componentsCss = fs.readFileSync('web/styles/components.css', 'utf8');

function createMockRoot() {
  return {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function makeRoleObj(roleKey) {
  const preset = ROLE_PRESETS[roleKey];
  return {
    role: roleKey,
    isAdmin: roleKey === 'admin',
    label: preset.label,
    sections: [...preset.sections],
    permissions: [...preset.permissions],
  };
}

test('Stage 1: Floating widget defaults to enabled, respects explicit off, shows enable-now banner, and clamps safely on 410px mobile', () => {
  assert.equal(DEFAULT_CFG.enabled, true, 'Floating widget must be enabled by default');
  assert.equal(resolveWidgetConfig(null).enabled, true, 'Missing localStorage must default to enabled: true');
  assert.equal(resolveWidgetConfig({}).enabled, true, 'Empty config without enabled key must default to true');
  assert.equal(resolveWidgetConfig({ enabled: false }).enabled, false, 'Explicit user enabled: false must be preserved');

  // Off-state banner and "روشن کن" button exist in widget settings sheet
  assert.ok(floatingWidgetJs.includes('id="hc-off-banner"'));
  assert.ok(floatingWidgetJs.includes('id="hc-enable-now"'));
  assert.ok(floatingWidgetJs.includes('روشن کن'));

  // Mobile 410x740 viewport edge clamping (right edge, left edge, bottom corner)
  const vw = 410;
  const vh = 740;
  for (const [cx, cy] of [
    [390, 560],
    [22, 560],
    [390, 110],
    [205, 680],
  ]) {
    const pts = computeSafeRadialPositions(8, cx, cy, 56, vw, vh, true);
    assert.equal(pts.length, 8);
    for (const [dx, dy] of pts) {
      const x = cx + dx;
      const y = cy + dy;
      assert.ok(x >= 34 && x <= vw - 34, `x=${x} must stay inside horizontal safe bounds for 410px viewport`);
      assert.ok(y >= 68 && y <= vh - 82, `y=${y} must stay clear of topbar and bottom nav`);
    }
  }
});

test('Stage 1 & 3: Floating widget items strictly follow 4-role permissions', () => {
  const admin = makeRoleObj('admin');
  const accountant = makeRoleObj('accountant');
  const operator = makeRoleObj('operator');
  const viewer = makeRoleObj('viewer');

  assert.equal(isWidgetItemAllowed('pricing', admin), true);
  assert.equal(isWidgetItemAllowed('pricing', accountant), true);
  assert.equal(isWidgetItemAllowed('pricing', operator), false);
  assert.equal(isWidgetItemAllowed('pricing', viewer), false);

  assert.equal(isWidgetItemAllowed('backup', admin), true);
  assert.equal(isWidgetItemAllowed('backup', accountant), true);
  assert.equal(isWidgetItemAllowed('backup', operator), false);
  assert.equal(isWidgetItemAllowed('backup', viewer), false);

  assert.equal(isWidgetItemAllowed('order', admin), true);
  assert.equal(isWidgetItemAllowed('order', operator), true);
  assert.equal(isWidgetItemAllowed('order', accountant), false);
  assert.equal(isWidgetItemAllowed('order', viewer), false);

  assert.equal(isWidgetItemAllowed('call', viewer), false);
  assert.equal(isWidgetItemAllowed('bulk', viewer), false);
  assert.equal(isWidgetItemAllowed('settings', operator), false);
  assert.equal(isWidgetItemAllowed('settings', accountant), false);
  assert.equal(isWidgetItemAllowed('settings', admin), true);
  assert.equal(isWidgetItemAllowed('flagged', viewer), true);
  assert.equal(isWidgetItemAllowed('theme', viewer), true);
});

test('Stage 2: 410px mobile ergonomics CSS and 4-topic non-duplicate menu structure', () => {
  assert.ok(layoutCss.includes('overflow-x: clip'), 'Main content must clip horizontal overflow');
  assert.ok(componentsCss.includes('@media (max-width: 480px)'), '410px mobile media query must exist');
  assert.ok(componentsCss.includes('.table-wrap'), 'Tables must be wrapped for horizontal scrolling');
  assert.ok(componentsCss.includes('.hc-off-banner'), 'Widget off-banner styling must exist');
  assert.ok(componentsCss.includes('.rbac-matrix-table'), 'RBAC access matrix table styling must exist');

  // Topic-grouped mobile More menu with clean Persian headings (extracted to mobileMoreSheet.js in Stage 8)
  assert.ok(mobileMoreSheetJs.includes("'سفارش‌ها و ارسال'"));
  assert.ok(mobileMoreSheetJs.includes("'مشتری‌ها'"));
  assert.ok(mobileMoreSheetJs.includes("'مالی'"));
  assert.ok(mobileMoreSheetJs.includes("'تنظیمات، سرور و پشتیبان'"));

  // Duplicate #um-members removed from User Menu
  assert.equal(appJs.includes('id="um-members"'), false, 'User menu must not duplicate Team & Settings link');
  assert.ok(appJs.includes('id="um-widget"'), 'User menu must expose floating widget settings');
});

test('Stage 3: 4-role client RBAC matrix & zero create/edit/delete buttons for viewer', () => {
  assert.ok(Array.isArray(ROLE_ACCESS_MATRIX) && ROLE_ACCESS_MATRIX.length >= 8);
  for (const row of ROLE_ACCESS_MATRIX) {
    assert.ok(row.area && row.admin && row.accountant && row.operator && row.viewer);
  }

  const admin = makeRoleObj('admin');
  const accountant = makeRoleObj('accountant');
  const operator = makeRoleObj('operator');
  const viewer = makeRoleObj('viewer');

  // Viewer must have ZERO write/create/edit/delete/message/accounting/server/admin permissions
  for (const forbidden of [
    'orders.create',
    'orders.edit',
    'orders.message',
    'o.import',
    'o.manual',
    'o.edit',
    'o.listdel',
    'o.sms',
    'packing.update',
    'parcels.import',
    'customers.edit',
    'crm.create',
    'accounting.view',
    'accounting.edit',
    'acc.backup',
    'data.view',
    'admin.roles',
    'chat.use',
  ]) {
    assert.equal(can(viewer, forbidden), false, `viewer must NOT have ${forbidden}`);
  }

  // Operator (کارمند) must NOT see accounting, server/backup, or team/settings
  for (const forbidden of ['accounting.view', 'accounting.edit', 'data.view', 'admin.roles', 'o.listdel']) {
    assert.equal(can(operator, forbidden), false, `operator must NOT have ${forbidden}`);
  }
  assert.equal(can(operator, 'orders.create'), true);
  assert.equal(can(operator, 'crm.create'), true);

  // Accountant (حسابدار) has accounting & data.view but NOT order creation, unlock, or admin settings
  assert.equal(can(accountant, 'accounting.view'), true);
  assert.equal(can(accountant, 'accounting.edit'), true);
  assert.equal(can(accountant, 'data.view'), true);
  assert.equal(can(accountant, 'acc.backup'), true);
  assert.equal(can(accountant, 'orders.create'), false);
  assert.equal(can(accountant, 'acc.unlock'), false);
  assert.equal(can(accountant, 'admin.roles'), false);

  // Admin has everything
  assert.equal(can(admin, 'admin.roles'), true);
  assert.equal(can(admin, 'data.view'), true);
  assert.equal(can(admin, 'acc.unlock'), true);

  // Rendered Today view for viewer has ZERO create/import/message/accounting/done buttons
  const sampleState = {
    rev: 1,
    updatedAt: Date.now(),
    settings: { operatorName: 'بیننده تست' },
    orders: [
      { id: 'ord1', code: 101, customerName: 'سارا', product: 'کیف', date: '1405-01-10', amount: 2500000, status: 'pending' },
    ],
    calls: [
      { id: 'c1', customerName: 'سارا', topic: 'پیگیری', missed: true, followUpDone: false },
    ],
    linkOrders: [{ id: 'l1', status: 'new' }],
    customers: [{ id: 'cu1', name: 'سارا', phone: '09120000001', birthday: '1405-01-10' }],
    parcels: [{ id: 'p1', name: 'سارا', city: 'تهران', barcode: '123456789012345678901234', date: '1405-01-10', orderId: 'ord1' }],
  };
  const viewerCtx = {
    store: {
      getState: () => sampleState,
      getRoleState: () => viewer,
      getMetaCounts: () => null,
    },
    actions: {},
    navigate: () => {},
    toast: () => {},
  };

  const todayRoot = createMockRoot();
  renderTodayView(todayRoot, viewerCtx);
  assert.equal(todayRoot.innerHTML.includes('data-today-act="new-order"'), false, 'viewer Today must not show new-order');
  assert.equal(todayRoot.innerHTML.includes('data-today-act="import-excel"'), false, 'viewer Today must not show import-excel');
  assert.equal(todayRoot.innerHTML.includes('data-today-act="bulk-msg"'), false, 'viewer Today must not show bulk-msg');
  assert.equal(todayRoot.innerHTML.includes('data-today-act="open-links"'), false, 'viewer Today must not show open-links');
  assert.equal(todayRoot.innerHTML.includes('data-today-act="go-accounting"'), false, 'viewer Today must not show accounting');
  assert.equal(todayRoot.innerHTML.includes('data-today-done-call'), false, 'viewer Today must not show call complete button');
  assert.equal(todayRoot.innerHTML.includes('data-today-bday'), false, 'viewer Today must not show birthday message button');

  const parcelsRoot = createMockRoot();
  renderParcelsView(parcelsRoot, viewerCtx);
  assert.equal(parcelsRoot.innerHTML.includes('id="prc-import-btn"'), false, 'viewer Parcels must not show import button');
  assert.equal(parcelsRoot.innerHTML.includes('id="prc-rematch-btn"'), false, 'viewer Parcels must not show rematch button');
  assert.equal(parcelsRoot.innerHTML.includes('id="prc-barcode-queue-btn"'), false, 'viewer Parcels must not show barcode queue');
  assert.equal(parcelsRoot.innerHTML.includes('id="prc-print-btn"'), false, 'viewer Parcels must not show print button');

  const lookupRoot = createMockRoot();
  renderPhoneLookupResults(lookupRoot, '09121112233', [], viewerCtx);
  assert.equal(lookupRoot.innerHTML.includes('data-lookup-new-order'), false, 'viewer lookup must not show create order');
  assert.equal(lookupRoot.innerHTML.includes('data-lookup-new-call'), false, 'viewer lookup must not show create call');
});

function startFourRoleServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-rbac4-'));
  const port = 34000 + Math.floor(Math.random() * 14000);
  const child = spawn(process.execPath, [path.resolve('server/server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminTestPassword!99',
      ACCOUNTANT_EMAIL: 'accountant@test.local',
      ACCOUNTANT_PASSWORD: 'AccountantTestPassword!99',
      STAFF_EMAIL: 'staff@test.local',
      STAFF_PASSWORD: 'StaffTestPassword!99',
      VIEWER_EMAIL: 'viewer@test.local',
      VIEWER_PASSWORD: 'ViewerTestPassword!99',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('4-role test server timeout')), 5000);
    child.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`4-role server exited early (${code})`));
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

async function loginRole(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  const data = await res.json();
  return data.accessToken;
}

test('Stage 3: Live server enforces strict 4-role RBAC on direct API requests (admin, accountant, staff, viewer)', async () => {
  const srv = startFourRoleServer();
  await srv.ready;
  try {
    const adminTok = await loginRole(srv.baseUrl, 'admin@test.local', 'AdminTestPassword!99');
    const accTok = await loginRole(srv.baseUrl, 'accountant@test.local', 'AccountantTestPassword!99');
    const staffTok = await loginRole(srv.baseUrl, 'staff@test.local', 'StaffTestPassword!99');
    const viewerTok = await loginRole(srv.baseUrl, 'viewer@test.local', 'ViewerTestPassword!99');

    // Seed private accounting data as admin
    const seedRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({
        publicPart: { orders: [{ id: 'o1', code: 1, customerName: 'علی', amount: 1000000 }] },
        privatePart: { accState: { secretLedger: 999000 } },
      }),
    });
    assert.equal(seedRes.status, 200, 'admin must be able to write snapshot');
    const seedJson = await seedRes.json();
    const currentRev = seedJson.rev;

    // 1. Viewer: GET snapshot ok (privatePart stripped), PUT rejected (403), backups rejected (403), supabase rejected (403)
    const vGet = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${viewerTok}` },
    });
    assert.equal(vGet.status, 200);
    const vData = await vGet.json();
    assert.deepEqual(vData.privatePart, {}, 'viewer must NEVER receive private accounting data');

    const vPut = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerTok}` },
      body: JSON.stringify({ expectedRev: currentRev, publicPart: { orders: [] } }),
    });
    assert.equal(vPut.status, 403, 'viewer PUT snapshot must be rejected with 403');

    const vBk = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      headers: { Authorization: `Bearer ${viewerTok}` },
    });
    assert.equal(vBk.status, 403, 'viewer GET /backups must be rejected with 403');

    const vSupa = await fetch(`${srv.baseUrl}/api/v1/supabase/status`, {
      headers: { Authorization: `Bearer ${viewerTok}` },
    });
    assert.equal(vSupa.status, 403, 'viewer GET /supabase/status must be rejected with 403');

    // 2. Staff: GET snapshot strips privatePart, backups -> 403, supabase -> 403, isReset -> 403
    const sGet = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${staffTok}` },
    });
    assert.equal(sGet.status, 200);
    const sData = await sGet.json();
    assert.deepEqual(sData.privatePart, {}, 'staff must NEVER receive private accounting data');

    const sBk = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      headers: { Authorization: `Bearer ${staffTok}` },
    });
    assert.equal(sBk.status, 403, 'staff GET /backups must be rejected with 403');

    const sSupa = await fetch(`${srv.baseUrl}/api/v1/supabase/status`, {
      headers: { Authorization: `Bearer ${staffTok}` },
    });
    assert.equal(sSupa.status, 403, 'staff GET /supabase/status must be rejected with 403');

    const sReset = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTok}` },
      body: JSON.stringify({ expectedRev: currentRev, reset: true, publicPart: { orders: [] } }),
    });
    assert.equal(sReset.status, 403, 'staff full reset must be rejected with 403');

    // Staff attempting to tamper with accounting privatePart must be rejected with 403
    const sTamper = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTok}` },
      body: JSON.stringify({
        expectedRev: currentRev,
        publicPart: { orders: [{ id: 'o1', code: 1, customerName: 'علی', amount: 1000000 }] },
        privatePart: { accState: { secretLedger: 0 } },
      }),
    });
    assert.equal(sTamper.status, 403, 'staff tampering with accounting accState must be rejected with 403');
    const revAfterStaff = currentRev;

    // 3. Accountant: receives intact privatePart (accounting), allowed supabase status, rejected on /backups (403) and reset (403)
    const aGet = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${accTok}` },
    });
    assert.equal(aGet.status, 200);
    const aData = await aGet.json();
    assert.equal(aData.privatePart?.accState?.secretLedger, 999000, 'accountant must receive intact private accounting data');

    const aBk = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      headers: { Authorization: `Bearer ${accTok}` },
    });
    assert.equal(aBk.status, 403, 'accountant must NOT access admin server backups');

    const aSupa = await fetch(`${srv.baseUrl}/api/v1/supabase/status`, {
      headers: { Authorization: `Bearer ${accTok}` },
    });
    assert.notEqual(aSupa.status, 403, 'accountant is permitted on supabase status');

    const aReset = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accTok}` },
      body: JSON.stringify({ expectedRev: revAfterStaff, reset: true, publicPart: { orders: [] } }),
    });
    assert.equal(aReset.status, 403, 'accountant full reset must be rejected with 403');

    // 4. Admin: full access to /backups
    const admBkPost = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({}),
    });
    assert.ok(admBkPost.status === 200 || admBkPost.status === 201, `admin POST /backups expected 200/201, got ${admBkPost.status}`);

    const admBkGet = await fetch(`${srv.baseUrl}/api/v1/backups`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(admBkGet.status, 200, 'admin GET /backups must succeed');
  } finally {
    await srv.stop();
  }
});
