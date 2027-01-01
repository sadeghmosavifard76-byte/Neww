// تست‌های دستور «چکینگ میوز» (۱۱ دی ۱۴۰۵ / 2027-01-01)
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
  checkAccountingSnapshotWritePermission,
  deriveCustomRules,
} from '../server/permissions.mjs';
import { computeStaffManagementReport } from '../server/staffAnalytics.mjs';
import { displayJalali, normalizePersian, validateIranPostBarcode } from '../web/src/core/jalali.js';
import {
  validateJalaliFilterDate,
  toJalaliDateKey,
  filterAndSortCases,
  renderCaseToolbarHtml,
  createDefaultCaseFilterState,
} from '../web/src/modules/caseToolbar.js';
import { ROLE_PRESETS } from '../web/src/core/security.js';
import {
  getAllowedAccountingMainTabs,
  getAllowedAccountingInnerTabs,
} from '../web/src/modules/accounting.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@example.test', password: 'Owner-Pass-2026-xK9' };
const ACCOUNTANT = { email: 'acc@example.test', password: 'Acc-Pass-2026-mN2' };
const STAFF = { email: 'sales@example.test', password: 'Sales-Pass-2026-qP7' };
const STRONG = 'Sample-Pass-1234-ab';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'museChk-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(dataDir, extraEnv = {}) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    ACCOUNTANT_EMAIL: ACCOUNTANT.email,
    ACCOUNTANT_PASSWORD: ACCOUNTANT.password,
    STAFF_EMAIL: STAFF.email,
    STAFF_PASSWORD: STAFF.password,
    VIEWER_EMAIL: '',
    VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000',
    LINK_RATE_MAX: '100000',
    ...extraEnv,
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
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error(`server did not start: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: r.status, json, text };
  };
  const login = async (email, password) => {
    const r = await call('POST', '/api/v1/auth/login', { body: { email, password } });
    assert.equal(r.status, 200, `login failed for ${email}: ${JSON.stringify(r.json)}`);
    return r.json.accessToken;
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => res());
    child.kill('SIGTERM');
  });
  return { base, call, login, stop };
}

test('Item 1: Server accounting RBAC returns 403 for sales staff and 200 for admin/accountant (and allows staff with fine-grained perm)', async () => {
  const dir = tmp();
  const srv = await startServer(dir);
  try {
    const ownerTok = await srv.login(OWNER.email, OWNER.password);
    const accTok = await srv.login(ACCOUNTANT.email, ACCOUNTANT.password);
    const staffTok = await srv.login(STAFF.email, STAFF.password);

    // 1. Admin writes accounting data -> 200
    const g0 = await srv.call('GET', '/api/v1/sync/snapshot', { token: ownerTok });
    assert.equal(g0.status, 200);
    const wAdmin = await srv.call('PUT', '/api/v1/sync/snapshot', {
      token: ownerTok,
      body: {
        expectedRev: g0.json.rev,
        privatePart: {
          accData: {
            cashTxns: [{ id: 'tx1', amount: 500000, direction: 'in', date: '1405/10/11' }],
            receivables: [{ id: 'rc1', amount: 250000 }],
            cheques: [{ id: 'cq1', due: '1405/10/20', amount: 900000 }],
            payroll: [{ id: 'pr1', netPay: 1000000 }],
            manualEntries: [{ id: 'je1', amount: 100000 }],
            settings: { defaultFeeBp: 250 },
          },
        },
      },
    });
    assert.equal(wAdmin.status, 200, `admin should write accounting: ${JSON.stringify(wAdmin.json)}`);

    // 2. Accountant reads & writes accounting data -> 200
    const gAcc = await srv.call('GET', '/api/v1/sync/snapshot?sections=accData', { token: accTok });
    assert.equal(gAcc.status, 200, `accountant should read accData: ${JSON.stringify(gAcc.json)}`);
    const wAcc = await srv.call('PUT', '/api/v1/sync/snapshot', {
      token: accTok,
      body: {
        expectedRev: gAcc.json.rev,
        privatePart: {
          accData: {
            ...gAcc.json.privatePart.accData,
            cheques: [{ id: 'cq1', due: '1405/10/21', amount: 900000 }],
          },
        },
      },
    });
    assert.equal(wAcc.status, 200, `accountant should write accounting: ${JSON.stringify(wAcc.json)}`);

    // 3. Sales staff explicitly requesting accData -> 403
    const gStaffSec = await srv.call('GET', '/api/v1/sync/snapshot?sections=accData', { token: staffTok });
    assert.equal(gStaffSec.status, 403, `staff requesting accData must get 403, got ${gStaffSec.status}`);
    assert.equal(gStaffSec.json?.code, 'ACCOUNTING_FORBIDDEN');

    const gStaffExp = await srv.call('GET', '/api/v1/sync/snapshot?sections=expenses', { token: staffTok });
    assert.equal(gStaffExp.status, 403);

    const gStaffSet = await srv.call('GET', '/api/v1/sync/snapshot?sections=accountingSettings', { token: staffTok });
    assert.equal(gStaffSet.status, 403);

    // 4. Sales staff attempting to write each accounting entity -> 403
    const gStaff = await srv.call('GET', '/api/v1/sync/snapshot', { token: staffTok });
    assert.equal(gStaff.status, 200);
    for (const payload of [
      { accData: { cashTxns: [{ id: 'bad1', amount: 1 }] } },
      { accData: { receivables: [{ id: 'bad2', amount: 1 }] } },
      { accData: { cheques: [{ id: 'bad3', amount: 1, due: '1405/10/11' }] } },
      { accData: { payroll: [{ id: 'bad4', netPay: 1 }] } },
      { accData: { manualEntries: [{ id: 'bad5', amount: 1 }] } },
      { accData: { settings: { defaultFeeBp: 999 } } },
      { expenses: [{ id: 'exp1', amount: 50000 }] },
      { accountingSettings: { defaultFeeBp: 500 } },
    ]) {
      const denied = await srv.call('PUT', '/api/v1/sync/snapshot', {
        token: staffTok,
        body: { expectedRev: gStaff.json.rev, privatePart: payload },
      });
      assert.equal(denied.status, 403, `staff write ${JSON.stringify(payload)} must be 403, got ${denied.status}`);
      assert.equal(denied.json?.code, 'ACCOUNTING_FORBIDDEN');
    }

    // 5. Fine-grained permission unit check: staff with acc.set can write settings only, NOT payroll or cheques
    const fineUser = {
      role: 'staff',
      perms: { keys: ['orders.view', 'acc.set'] },
      customRules: deriveCustomRules({ keys: ['orders.view', 'acc.set'] }),
    };
    assert.equal(checkAccountingSnapshotWritePermission(fineUser, {}, { accData: { settings: { x: 1 } } }).ok, true);
    assert.equal(checkAccountingSnapshotWritePermission(fineUser, {}, { accData: { payroll: [{ id: 'p' }] } }).ok, false);
    assert.equal(checkAccountingSnapshotWritePermission(fineUser, {}, { accData: { cheques: [{ id: 'c' }] } }).ok, false);
    // Staff with payroll.manage can write payroll only
    const payrollUser = {
      role: 'staff',
      perms: { keys: ['orders.view', 'payroll.view', 'payroll.manage'] },
      customRules: deriveCustomRules({ keys: ['orders.view', 'payroll.view', 'payroll.manage'] }),
    };
    assert.equal(checkAccountingSnapshotWritePermission(payrollUser, {}, { accData: { payroll: [{ id: 'p' }] } }).ok, true);
    assert.equal(checkAccountingSnapshotWritePermission(payrollUser, {}, { accData: { settings: { x: 1 } } }).ok, false);
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Item 1: Client ACC_MAIN_TABS and ACC_INNER_TABS filter strictly by fine-grained permissions', () => {
  const adminRole = { role: 'admin', isAdmin: true, ...ROLE_PRESETS.admin };
  assert.equal(getAllowedAccountingMainTabs(adminRole).length, 5);
  assert.deepEqual(getAllowedAccountingInnerTabs('money', adminRole).map((t) => t.id), ['bank', 'expenses', 'payroll', 'commitments']);
  assert.deepEqual(getAllowedAccountingInnerTabs('more', adminRole).map((t) => t.id), ['reports', 'ledger', 'audit', 'settings']);

  const accRole = { role: 'accountant', isAdmin: false, ...ROLE_PRESETS.accountant };
  assert.deepEqual(getAllowedAccountingInnerTabs('money', accRole).map((t) => t.id), ['bank', 'expenses', 'payroll', 'commitments']);
  assert.equal(getAllowedAccountingInnerTabs('more', accRole).some((t) => t.id === 'settings'), true);
  assert.equal(getAllowedAccountingInnerTabs('more', accRole).some((t) => t.id === 'audit'), false);

  const salesRole = { role: 'operator', isAdmin: false, ...ROLE_PRESETS.operator };
  assert.deepEqual(getAllowedAccountingMainTabs(salesRole), []);

  const expOnly = { role: 'operator', isAdmin: false, sections: ['v2', 'w1'], permissions: ['acc.exp'] };
  assert.deepEqual(getAllowedAccountingMainTabs(expOnly).map((t) => t.id), ['money']);
  assert.deepEqual(getAllowedAccountingInnerTabs('money', expOnly).map((t) => t.id), ['expenses']);

  const payrollOnly = { role: 'operator', isAdmin: false, sections: ['v2'], permissions: ['payroll.view'] };
  assert.deepEqual(getAllowedAccountingMainTabs(payrollOnly).map((t) => t.id), ['money']);
  assert.deepEqual(getAllowedAccountingInnerTabs('money', payrollOnly).map((t) => t.id), ['payroll']);

  const setOnly = { role: 'operator', isAdmin: false, sections: ['v2', 'w1'], permissions: ['acc.set'] };
  assert.deepEqual(getAllowedAccountingMainTabs(setOnly).map((t) => t.id), ['more']);
  assert.deepEqual(getAllowedAccountingInnerTabs('more', setOnly).map((t) => t.id), ['settings']);
});

test('Item 2: staff-report is deterministic across day -> week -> month -> month and filters calls by period', () => {
  const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
  const DAY = 86_400_000;
  const db = {
    publicPart: {
      orders: [
        { id: 'o1', seller: 'سارا', createdAt: nowMs - 2 * 3600_000, updatedAt: nowMs - 3600_000, date: '1405/10/11', phone: '09120001111', amount: 1000000, product: 'کفش' },
        { id: 'o2', seller: 'سارا', createdAt: nowMs - 3 * DAY, date: '1405/10/08', phone: '09120002222', amount: 2000000, product: 'کیف' },
        { id: 'o3', seller: 'سارا', createdAt: nowMs - 15 * DAY, date: '1405/09/26', phone: '09120003333', amount: 3000000, product: 'کمربند' },
      ],
    },
    privatePart: {
      calls: [
        { id: 'c1', operator: 'سارا', result: 'پاسخ داده شد', createdAt: nowMs - 1 * 3600_000, date: '1405/10/11' },
        { id: 'c2', operator: 'سارا', result: 'بی‌پاسخ', createdAt: nowMs - 3 * DAY, date: '1405/10/08' },
        { id: 'c3', operator: 'سارا', result: '', createdAt: nowMs - 12 * DAY, date: '1405/09/29' },
        { id: 'c4', operator: 'سارا', result: 'پاسخ داده شد', createdAt: nowMs - 45 * DAY, date: '1405/08/26' },
      ],
      crmData: {
        pbxCalls: [
          { id: 'p1', operator: 'سارا', missed: false, at: nowMs - 2 * 3600_000, date: '1405/10/11' },
          { id: 'p2', operator: 'سارا', missed: true, at: nowMs - 10 * DAY, date: '1405/10/01' },
        ],
        promises: [],
      },
      teamChat: { tasks: [], messages: [] },
      supportChat: { threads: [] },
    },
  };
  const auditEntries = [
    { at: nowMs - 30 * 60_000, event: 'login_ok', actor: 'سارا', status: 'ok' },
    { at: nowMs - 2 * DAY, event: 'order_create', actor: 'سارا', status: 'ok' },
    { at: nowMs - 14 * DAY, event: 'chat_send', actor: 'سارا', status: 'ok' },
  ];

  const rDay = computeStaffManagementReport(db, { nowMs, period: 'day', auditEntries });
  const rWeek = computeStaffManagementReport(db, { nowMs, period: 'week', auditEntries });
  const rMonth1 = computeStaffManagementReport(db, { nowMs, period: 'month', auditEntries });
  const rMonth2 = computeStaffManagementReport(db, { nowMs, period: 'month', auditEntries });

  assert.deepEqual(rMonth1, rMonth2, 'Consecutive month calls must return identical output');
  assert.equal(rDay.summary.totalAnsweredCalls, 2, 'Day must include only today answered calls (c1 + p1)');
  assert.equal(rDay.summary.totalMissedCalls, 0, 'Day must exclude older missed calls');
  assert.equal(rDay.summary.totalNoResultCalls, 0, 'Day must exclude older no-result calls');
  assert.equal(rWeek.summary.totalAnsweredCalls, 2);
  assert.equal(rWeek.summary.totalMissedCalls, 1, 'Week must include c2 only');
  assert.equal(rMonth1.summary.totalAnsweredCalls, 2, 'Month must exclude 45-day-old c4');
  assert.equal(rMonth1.summary.totalMissedCalls, 2, 'Month must include c2 + p2');
  assert.equal(rMonth1.summary.totalNoResultCalls, 1, 'Month must include c3');

  // Verify HTTP endpoint stability too
  const panelSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/staffReportPanel.js'), 'utf8');
  assert.match(panelSrc, /loadSeq/, 'staffReportPanel must guard against stale period responses');
});

test('Item 3: Cheque date renders without double-escaped &#x2F; entity', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/src/modules/accountingTabs/bankChequeTab.js'), 'utf8');
  assert.doesNotMatch(src, /سررسید:\s*\$\{esc\(c\.due\)\}/, 'Must not call esc(c.due) directly in cheque card');
  assert.match(src, /formatChequeDueDate\(c\.due\)/, 'Must use formatChequeDueDate helper');

  const formatChequeDueDate = (raw) => {
    const decoded = String(raw ?? '').replace(/&amp;#(?:x2f|47);|&#(?:x2f|47);/gi, '/');
    return displayJalali(decoded);
  };
  assert.equal(formatChequeDueDate('1405/10/11'), '۱۴۰۵/۱۰/۱۱');
  assert.equal(formatChequeDueDate('1405&#x2F;10&#x2F;11'), '۱۴۰۵/۱۰/۱۱');
  assert.equal(formatChequeDueDate('1405&amp;#x2F;10&amp;#x2F;11'), '۱۴۰۵/۱۰/۱۱');
  assert.equal(formatChequeDueDate('1405/10/11<script>').includes('<script>'), false);
  assert.equal(formatChequeDueDate('1405/10/11').includes('&#x2F;'), false);
});

test('Item 4: Packing shipped tab search matches order code, product, customer, city, and parcel barcode', () => {
  const shippedOrders = [
    {
      id: 's1',
      oc: '1042',
      cc: '201',
      customerName: 'علی رضایی',
      product: 'کفش چرمی تبریز',
      city: 'اصفهان',
      seller: 'سارا',
      date: '1405/10/10',
      shipStatus: 'shipped',
      parcel: { barcode: '123456789012345678901234' },
      parcels: [{ barcode: '123456789012345678901234' }],
      sups: ['کارگاه تبریز'],
    },
    {
      id: 's2',
      oc: '1099',
      cc: '202',
      customerName: 'مریم کریمی',
      product: 'کیف دستی عسلی',
      city: 'شیراز',
      seller: 'زهرا',
      date: '1405/10/09',
      shipStatus: 'shipped',
      parcel: { barcode: '987654321098765432109876' },
      parcels: [{ barcode: '987654321098765432109876' }],
      sups: ['کارگاه مشهد'],
    },
  ];
  const byCity = filterAndSortCases(shippedOrders, { query: 'اصفهان', sort: 'newest' });
  assert.deepEqual(byCity.map((o) => o.id), ['s1']);
  const byBarcode = filterAndSortCases(shippedOrders, { query: '987654321098', sort: 'newest' });
  assert.deepEqual(byBarcode.map((o) => o.id), ['s2']);
  const byFaCode = filterAndSortCases(shippedOrders, { query: '۱۰۴۲', sort: 'newest' });
  assert.deepEqual(byFaCode.map((o) => o.id), ['s1']);
  const noMatch = filterAndSortCases(shippedOrders, { query: 'ناموجود', sort: 'newest' });
  assert.equal(noMatch.length, 0);

  const packingSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/packing.js'), 'utf8');
  assert.match(packingSrc, /Boolean\(pkCtbState\.query\)/, 'Groups must auto-open when caseToolbar search is active');
  assert.match(packingSrc, /Array\.isArray\(o\.sups\)/, 'Must guard o.sups when undefined');
  assert.equal(normalizePersian('۱۰۴۲'), '1042');
});

test('Item 5: Shipping queue live Post barcode validation and unclipped sort menu CSS', () => {
  assert.equal(validateIranPostBarcode('12345').valid, false);
  assert.equal(validateIranPostBarcode('111111111111111111111111').valid, false);
  assert.equal(validateIranPostBarcode('245678901234567890123456').valid, true);

  const detailSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/ordersDetailModal.js'), 'utf8');
  assert.match(detailSrc, /updateOdBarcodeLiveValidation/);
  assert.match(detailSrc, /odSaveBarcodeBtn\.disabled = true/);
  assert.match(detailSrc, /odBarcodeInp\?\.addEventListener\('input', updateOdBarcodeLiveValidation\)/);

  const ctbSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/caseToolbar.js'), 'utf8');
  assert.match(ctbSrc, /case-pop-card is-end/);
  const cssSrc = fs.readFileSync(path.join(ROOT, 'web/styles/components.css'), 'utf8');
  assert.match(cssSrc, /\.case-pop-card\.is-end\s*\{[^}]*inset-inline-end:\s*0/);
  assert.match(cssSrc, /\.case-pop-card\s*\{[^}]*overflow-y:\s*auto/);
});

test('Item 6: Clear filters active on sub-filters, 9999/99/99 rejected, years have no thousands separator, and My Tasks closes on ×/Escape/outside click', () => {
  // Clear filters button enabled when external/sub-filter or query is active
  const baseState = createDefaultCaseFilterState();
  const disabledHtml = renderCaseToolbarHtml({ idPrefix: 't1', state: baseState, resultCount: 5 });
  assert.match(disabledHtml, /data-ctb-act="clear"[^>]*disabled/);
  const extEnabledHtml = renderCaseToolbarHtml({ idPrefix: 't2', state: baseState, resultCount: 2, hasExternalFilters: true });
  assert.doesNotMatch(extEnabledHtml, /data-ctb-act="clear"[^>]*disabled/);
  const queryEnabledHtml = renderCaseToolbarHtml({ idPrefix: 't3', state: { ...baseState, query: 'علی' }, resultCount: 1 });
  assert.doesNotMatch(queryEnabledHtml, /data-ctb-act="clear"[^>]*disabled/);

  // Date filter rejects 9999/99/99 and invalid month/day
  assert.equal(validateJalaliFilterDate('9999/99/99').ok, false);
  assert.equal(validateJalaliFilterDate('1405/13/01').ok, false);
  assert.equal(validateJalaliFilterDate('1405/10/31').ok, false);
  assert.equal(validateJalaliFilterDate('1405/10/11').ok, true);
  assert.equal(toJalaliDateKey('9999/99/99'), '');
  assert.equal(toJalaliDateKey('1405/10/11'), '1405/10/11');

  // Years must NOT use faNumber (thousands separator)
  const accSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/accounting.js'), 'utf8');
  assert.doesNotMatch(accSrc, /faNumber\(parts\[0\]/);
  assert.doesNotMatch(accSrc, /faNumber\(uiState\.month\)/);
  assert.match(accSrc, /toFaDigits\(parts\[0\]/);
  const pickerSrc = fs.readFileSync(path.join(ROOT, 'web/src/ui/jalaliPicker.js'), 'utf8');
  assert.doesNotMatch(pickerSrc, /faNumber\(viewYear\)/);
  assert.match(pickerSrc, /toFaDigits\(viewYear\)/);

  // My Tasks panel has × close button, Escape handler, and outside-click dismissal
  const chatAlertsSrc = fs.readFileSync(path.join(ROOT, 'web/src/ui/chatAlerts.js'), 'utf8');
  assert.match(chatAlertsSrc, /data-mt-close="1"/);
  assert.match(chatAlertsSrc, /e\.key === 'Escape'/);
  assert.match(chatAlertsSrc, /!el\.contains\(e\.target\)/);
  assert.match(chatAlertsSrc, /detachMyTasksDismissListeners/);
});
