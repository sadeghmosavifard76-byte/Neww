import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function createMemStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
  };
}
if (!globalThis.localStorage) globalThis.localStorage = createMemStorage();
if (!globalThis.sessionStorage) globalThis.sessionStorage = createMemStorage();

const BEFORE_ROUTES_BY_ROLE = {
  admin: ['today', 'orders', 'products', 'packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'data', 'tools'],
  accountant: ['today', 'orders', 'products', 'customers', 'analytics', 'accounting', 'data'],
  staff: ['today', 'orders', 'packing', 'parcels', 'customers', 'crm', 'analytics'],
  viewer: ['today', 'orders', 'parcels', 'analytics'],
  packer: ['today', 'orders', 'packing', 'parcels'],
};

const ROLE_PERMS = {
  admin: ['*'],
  accountant: ['today.view', 'orders.view', 'customers.view', 'analytics.view', 'accounting.view', 'data.view'],
  staff: ['today.view', 'orders.view', 'packing.view', 'parcels.view', 'customers.view', 'crm.view', 'analytics.view', 'chat.use'],
  viewer: ['today.view', 'orders.view', 'parcels.view', 'analytics.view'],
  packer: ['today.view', 'orders.view', 'packing.view', 'parcels.view'],
};

function can(roleObj, perm) {
  if (!perm) return true;
  if (roleObj.permissions.includes('*')) return true;
  return roleObj.permissions.includes(perm);
}

test('Stage 8 navMap.js: single source of truth, exact per-role route parity before/after, <=5 bottom nav on 360px & <=6 wider, zero 404 aliases', async () => {
  const navMap = await import('../web/src/core/navMap.js');
  const indexHtml = fs.readFileSync('web/index.html', 'utf8');
  const appJs = fs.readFileSync('web/src/app.js', 'utf8');
  const todayJs = fs.readFileSync('web/src/modules/today.js', 'utf8');

  // 1. index.html uses empty shell targets generated from navMap.js and unified #btn-chat-hub
  assert.ok(indexHtml.includes('id="btn-chat-hub"'));
  assert.ok(indexHtml.includes('id="chat-hub-unread-badge"'));
  assert.equal(indexHtml.includes('id="btn-support-chat"'), false, 'Header must have single unified chat button');
  assert.equal(indexHtml.includes('id="btn-team-chat"'), false, 'Header must have single unified chat button');
  assert.ok(appJs.includes("from './core/navMap.js'"));
  assert.ok(todayJs.includes("from '../core/navMap.js'"));

  // 2. Per-role route parity before vs after Stage 8 (no role loses any previous route)
  const navHtml = navMap.buildPrimaryNavHtml();
  const renderedRoutes = [...navHtml.matchAll(/data-route="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(renderedRoutes, navMap.NAV_ORDER);

  for (const [roleName, expected] of Object.entries(BEFORE_ROUTES_BY_ROLE)) {
    const r = { role: roleName, permissions: ROLE_PERMS[roleName] };
    const after = navMap.NAV_ORDER.filter((id) => can(r, navMap.NAV_ROUTES[id].permission));
    assert.deepEqual(after, expected, `Route list changed for role "${roleName}"`);
  }

  // 3. Bottom nav count limits and zero duplication
  const adminRole = { role: 'admin', permissions: ROLE_PERMS.admin };
  const slots360 = navMap.getVisibleBottomNavSlots(adminRole, can, 360);
  assert.ok(slots360.length <= 4, '360px bottom nav routes must be <=4 (+More = 5)');
  const b360 = navMap.buildBottomNavHtml(adminRole, can, 360, 'today');
  assert.ok(b360.cols <= 5);

  const slots412 = navMap.getVisibleBottomNavSlots(adminRole, can, 412);
  assert.ok(slots412.length <= 5, '412px bottom nav routes must be <=5 (+More = 6)');
  const b412 = navMap.buildBottomNavHtml(adminRole, can, 412, 'today');
  assert.ok(b412.cols <= 6);

  // 4. All legacy aliases resolve validly (never 404 or broken)
  for (const alias of ['customers', 'crm', 'contacts', 'packing', 'parcels', 'tools', 'data', 'analytics', 'settings']) {
    const resolved = navMap.resolveRouteKey(alias, adminRole, can);
    assert.ok(navMap.NAV_ROUTES[resolved], `Alias "${alias}" must resolve to a valid route in NAV_ROUTES`);
  }
  const staffRole = { role: 'staff', permissions: ROLE_PERMS.staff };
  assert.equal(navMap.resolveRouteKey('contacts', staffRole, can), 'crm');
  const accRole = { role: 'accountant', permissions: ROLE_PERMS.accountant };
  assert.equal(navMap.resolveRouteKey('contacts', accRole, can), 'customers');
});

test('Stage 8 Accounting 5-tab unification: identical 5 tabs on desktop/mobile, legacy aliases, detectAlertTargetTab & simplified summary/suppliers', async () => {
  const accMod = await import('../web/src/modules/accounting.js');
  const searchIndex = fs.readFileSync('web/src/ui/searchIndex.js', 'utf8');

  // 1. Exactly 5 main tabs
  assert.deepEqual(
    accMod.ACC_MAIN_TABS.map((t) => t.id),
    ['summary', 'sales', 'suppliers', 'money', 'more']
  );

  // 2. All 9 legacy sub-tab keys + compound keys resolve cleanly
  assert.deepEqual(accMod.resolveAccountingTabTarget('summary'), { subTab: 'summary', innerKey: null, innerVal: null });
  assert.deepEqual(accMod.resolveAccountingTabTarget('orders'), { subTab: 'sales', innerKey: 'salesTab', innerVal: 'orders' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('receivables'), { subTab: 'sales', innerKey: 'salesTab', innerVal: 'receivables' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('suppliers'), { subTab: 'suppliers', innerKey: null, innerVal: null });
  assert.deepEqual(accMod.resolveAccountingTabTarget('bank'), { subTab: 'money', innerKey: 'moneyTab', innerVal: 'bank' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('expenses'), { subTab: 'money', innerKey: 'moneyTab', innerVal: 'expenses' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('reports'), { subTab: 'more', innerKey: 'moreTab', innerVal: 'reports' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('ledger'), { subTab: 'more', innerKey: 'moreTab', innerVal: 'ledger' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('settings'), { subTab: 'more', innerKey: 'moreTab', innerVal: 'settings' });
  assert.deepEqual(accMod.resolveAccountingTabTarget('sales:receivables'), { subTab: 'sales', innerKey: 'salesTab', innerVal: 'receivables' });

  accMod.setAccountingSubTab('expenses');
  assert.equal(accMod.getAccountingUiState().subTab, 'money');
  assert.equal(accMod.getAccountingUiState().moneyTab, 'expenses');

  accMod.setAccountingSubTab('summary');
  assert.equal(accMod.getAccountingUiState().subTab, 'summary');

  // 3. detectAlertTargetTab maps alert texts to valid 5-tab targets
  assert.equal(accMod.detectAlertTargetTab({ msg: 'چک سررسید نزدیک دارد' }), 'money:bank');
  assert.equal(accMod.detectAlertTargetTab({ msg: 'سفارش بدون قیمت خرید' }), 'sales:orders');
  assert.equal(accMod.detectAlertTargetTab({ msg: 'بدهی به تأمین‌کننده' }), 'suppliers');
  assert.equal(accMod.detectAlertTargetTab({ msg: 'در انتظار واریز دیجی‌کالا' }), 'sales:receivables');

  // 4. Summary & Suppliers render with 4 top KPIs + Today Tasks + Simplified single-balance supplier cards
  const tabBody = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const root = {
    innerHTML: '',
    querySelector: (sel) => (sel === '#acc-tab-body' ? tabBody : null),
    querySelectorAll: () => [],
  };
  const fakeState = {
    orders: [
      { id: 'o1', code: 1001, customerName: 'مشتری تست', phone: '09120000001', amount: 3000000, buyPrice: 0, status: 'delivered', date: '1404/12/10', supplier: 'تولیدی چرم' },
    ],
    customers: [],
    expenses: [],
    settings: { accounting: { openingBalances: {} }, activeRoleKey: 'admin' },
    accData: { accounts: [], cheques: [], transfers: [], supplierPayments: [], closedMonths: [] },
  };
  const ctx = {
    store: {
      getState: () => fakeState,
      getRoleState: () => ({ role: 'admin', isAdmin: true, permissions: ['*'] }),
      update: () => {},
    },
    toast: () => {},
    navigate: () => {},
    actions: {},
  };

  await accMod.renderAccountingView(root, ctx);
  assert.ok(tabBody.innerHTML.includes('فروش خالص'));
  assert.ok(tabBody.innerHTML.includes('سود خالص'));
  assert.ok(tabBody.innerHTML.includes('بدهی به تأمین‌کننده‌ها'));
  assert.ok(tabBody.innerHTML.includes('پولِ در راه'));
  assert.ok(tabBody.innerHTML.includes('id="acc-today-tasks-panel"'));
  assert.ok(tabBody.innerHTML.includes('کارهای امروز'));

  accMod.setAccountingSubTab('suppliers');
  await accMod.renderAccountingView(root, ctx);
  assert.ok(
    tabBody.innerHTML.includes('sup-hero-balance') ||
      tabBody.innerHTML.includes('باید بدهیم') ||
      tabBody.innerHTML.includes('طلب داریم') ||
      tabBody.innerHTML.includes('تسویه کامل') ||
      tabBody.innerHTML.includes('تأمین‌کننده‌ای ثبت نشده است')
  );

  // 5. Search index uses updated 5-tab breadcrumb labels
  assert.ok(searchIndex.includes('حسابداری › فروش ›'));
  assert.ok(searchIndex.includes('حسابداری › پول ›'));
  assert.ok(searchIndex.includes('حسابداری › بیشتر ›'));
});

test('Startup static JS graph strictly stays under 185,000 bytes after Stage 8', () => {
  const visited = new Set();
  const queue = [path.resolve('web/src/app.js')];
  const staticImportRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(staticImportRe)) {
      if (!match[1].startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), match[1]);
      if (fs.existsSync(target)) queue.push(target);
    }
  }
  let totalBytes = 0;
  for (const f of visited) totalBytes += fs.statSync(f).size;
  assert.ok(totalBytes < 185_000, `Expected static JS < 185,000 bytes, got ${totalBytes}`);
});
