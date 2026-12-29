import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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

const indexHtml = fs.readFileSync('web/index.html', 'utf8');
const appJs = fs.readFileSync('web/src/app.js', 'utf8');
const dataBackupJs = fs.readFileSync('web/src/modules/dataBackup.js', 'utf8');
const toolsJs = fs.readFileSync('web/src/modules/tools.js', 'utf8');
const todayJs = fs.readFileSync('web/src/modules/today.js', 'utf8');
const customersJs = fs.readFileSync('web/src/modules/customers.js', 'utf8');
const crmJs = fs.readFileSync('web/src/modules/crm.js', 'utf8');
const ordersJs = fs.readFileSync('web/src/modules/orders.js', 'utf8');
const parcelsJs = fs.readFileSync('web/src/modules/parcels.js', 'utf8');
const accountingJs = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
const supabaseModalJs = fs.readFileSync('web/src/modules/supabaseSyncModal.js', 'utf8');
const navMapJs = fs.readFileSync('web/src/core/navMap.js', 'utf8');
const mobileMoreJs = fs.readFileSync('web/src/ui/mobileMoreSheet.js', 'utf8');
const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
const componentsCss = fs.readFileSync('web/styles/components.css', 'utf8');

test('Unified Backup & Server page (data route) contains all 6 sections in exact order with plain Persian labels', () => {
  assert.ok(navMapJs.includes("data: { id: 'data', permission: 'data.view', title: 'پشتیبان و سرور'"));
  assert.ok(appJs.includes("import('./modules/dataBackup.js')"));
  assert.ok(navMapJs.includes("'data'"));

  const idxStatus = dataBackupJs.indexOf('data-tool-card="status"');
  const idxSync = dataBackupJs.indexOf('data-tool-card="sync"');
  const idxBackup = dataBackupJs.indexOf('data-tool-card="backup"');
  const idxArchive = dataBackupJs.indexOf('data-tool-card="archive"');
  const idxMigration = dataBackupJs.indexOf('data-tool-card="migration"');
  const idxAdvanced = dataBackupJs.indexOf('data-tool-card="advanced"');
  const idxAccount = dataBackupJs.indexOf('data-tool-card="account"');

  assert.ok(
    idxStatus > 0 &&
      idxSync > idxStatus &&
      idxBackup > idxSync &&
      idxArchive > idxBackup &&
      idxMigration > idxArchive &&
      idxAdvanced > idxMigration &&
      idxAccount > idxAdvanced,
    'Sections must appear strictly in order: 1.status -> 2.sync -> 3.backup/archive -> 4.migration -> 5.advanced -> 6.account'
  );

  // All consolidated capabilities live in dataBackup.js with preserved IDs
  for (const id of [
    'bk-sync-now-btn',
    'bk-test-btn',
    'bk-pull-btn',
    'bk-pull-full-btn',
    'bk-push-btn',
    'bk-supabase-btn',
    'bk-snap-now',
    'bk-dl-json',
    'bk-up-json',
    'bk-pass',
    'acc-export-bk',
    'acc-import-file',
    'legacy-mig-pick',
    'legacy-mig-commit',
    'legacy-mig-rollback',
    'backend-form',
    'bk-mode',
    'bk-rest-url',
    'bk-server-backup',
    'tools-full-reset-btn',
    'db-bio-btn',
    'db-logout-btn',
    'db-login-form',
  ]) {
    assert.ok(dataBackupJs.includes(`id="${id}"`), `dataBackup.js missing preserved #${id}`);
  }

  // All server controls (login, backend URL/mode, server backups) are unified at top in status/sync BEFORE local backup
  const idxLoginForm = dataBackupJs.indexOf('id="db-login-form"');
  const idxBackendForm = dataBackupJs.indexOf('id="backend-form"');
  const idxServerBackup = dataBackupJs.indexOf('id="bk-server-backup"');
  assert.ok(
    idxLoginForm > idxStatus &&
      idxLoginForm < idxSync &&
      idxBackendForm > idxSync &&
      idxBackendForm < idxBackup &&
      idxServerBackup > idxSync &&
      idxServerBackup < idxBackup,
    'Login, server URL/mode form, and server backups must all be consolidated in the top Server & Sync Center (status/sync)'
  );

  // Plain Persian copy: uses «پشتیبان‌های ذخیره‌شده» instead of technical «اسنپ‌شات»
  assert.ok(dataBackupJs.includes('پشتیبان‌های ذخیره‌شده'));
  assert.equal(dataBackupJs.includes('اسنپ‌شات'), false);
});

test('Zero duplicated backup, sync, Supabase, full-wipe, or file-load controls across scattered modules', () => {
  // Header status badge opens the status sheet, whose settings button jumps to Backup & Server (status)
  assert.ok(appJs.includes('ctx.actions.openConnStatus()'));
  assert.ok(fs.readFileSync(new URL('../web/src/ui/connStatus.js', import.meta.url), 'utf8').includes("openDataBackupSection?.('status')"));

  // accounting.js only links to Backup & Server
  assert.equal(accountingJs.includes('BackupCrypto'), false);
  assert.equal(accountingJs.includes('id="acc-export-bk"'), false);
  assert.equal(accountingJs.includes('id="acc-import-file"'), false);
  assert.ok(accountingJs.includes('id="acc-go-data-backup"'));
  assert.ok(accountingJs.includes("openDataBackupSection?.('backup')"));

  // tools.js focuses exclusively on Team, Permissions & Store Settings (zero duplicated server login or config forms)
  assert.equal(toolsJs.includes('data-tool-card="auth"'), false, 'tools.js must not duplicate server login card');
  assert.equal(toolsJs.includes('id="auth-form"'), false, 'tools.js must not duplicate server login form');
  assert.ok(toolsJs.includes('data-tool-card="perms"'));
  assert.ok(toolsJs.includes('data-tool-card="role"'));
  assert.ok(toolsJs.includes('data-tool-card="audit"'));
  assert.ok(toolsJs.includes('data-tool-card="templates"'));
  assert.ok(toolsJs.includes('data-tool-card="lists"'));
  assert.ok(toolsJs.includes('data-tool-card="alerts"'));
  assert.equal(toolsJs.includes('data-tool-card="sync"'), false);
  assert.equal(toolsJs.includes('data-tool-card="backup"'), false);
  assert.equal(toolsJs.includes('data-tool-card="migration"'), false);
  assert.equal(toolsJs.includes('id="backend-form"'), false);
  assert.equal(toolsJs.includes('id="tools-full-reset-btn"'), false);
  assert.ok(toolsJs.includes('id="tools-go-data-backup"'));

  // No stray Supabase buttons in today.js or customers.js
  assert.equal(todayJs.includes('open-supabase'), false, 'today.js must not expose stray Supabase button');
  assert.equal(customersJs.includes('cus-supabase-sync'), false, 'customers.js must not expose stray Supabase button');
  assert.ok(customersJs.includes("openDataBackupSection?.('migration')"));

  // No duplicated #ord-load-file-btn in orders.js
  assert.equal(ordersJs.includes('id="ord-load-file-btn"'), false, 'orders.js must not duplicate Excel import button');

  // Primary topic homes have their unified controls
  assert.ok(crmJs.includes('id="crm-single-msg-btn"'), 'crm.js must provide primary single-message entry');
  assert.ok(crmJs.includes('id="crm-bulk-msg-btn"'), 'crm.js must provide primary bulk-message entry');
  assert.ok(crmJs.includes('id="crm-support-btn"'), 'crm.js must provide primary support-chat entry');
  assert.ok(parcelsJs.includes('id="prc-barcode-queue-btn"'), 'parcels.js must provide barcode notification queue');

  // app.js user menu has single link to Backup & Server (no duplicated sync/download logic)
  assert.ok(appJs.includes('id="um-data-backup"'));
  assert.equal(appJs.includes('id="um-sync-now"'), false);
  assert.equal(appJs.includes('id="um-download-backup"'), false);
  assert.equal(appJs.includes('id="um-daily-backups"'), false);

  // Backwards-compatible forwarding from openToolsSection to openDataBackupSection (including 'auth' & 'server')
  assert.ok(
    /\[\s*'auth'\s*,\s*'status'\s*,\s*'sync'\s*,\s*'backup'\s*,\s*'migration'\s*,\s*'archive'\s*,\s*'server'\s*,\s*'advanced'\s*,\s*'account'\s*,\s*'hygiene'\s*\]\.includes\(\s*\w+\s*\)/.test(appJs)
  );

  // Supabase modal redirects unauthenticated user directly to unified Server Center via 'auth'
  assert.ok(supabaseModalJs.includes("openToolsSection?.('auth')"));
});

test('Backup & Server hides all admin-only sections (advanced, server backups, Supabase, full wipe) for staff and viewer', async () => {
  const { renderDataBackupView } = await import('../web/src/modules/dataBackup.js');
  const { store } = await import('../web/src/core/store.js');
  const { sessionStore } = await import('../web/src/core/security.js');

  const createMockRoot = () => ({
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  const makeCtx = (roleName) => ({
    store: {
      getState: () => {
        const base = store.getState();
        return {
          ...base,
          settings: { ...base.settings, backendMode: 'rest', domesticBaseUrl: 'https://emperor.example/api/v1' },
        };
      },
      getRoleState: () => ({
        role: roleName,
        isAdmin: roleName === 'admin',
        label: roleName,
        permissions: roleName === 'admin' ? ['*'] : ['today.view'],
      }),
      listSnapshots: () => [],
      update: () => {},
    },
    actions: {},
    navigate: () => {},
    toast: () => {},
  });

  try {
    // 1. Staff must NOT see advanced section, server backups, Supabase, server URL form, or full wipe
    sessionStore.set({
      accessToken: 'tok_staff',
      user: { email: 'staff@test.local', name: 'کارشناس', role: 'staff' },
      expiresIn: 3600,
    });
    const staffRoot = createMockRoot();
    await renderDataBackupView(staffRoot, makeCtx('staff'));
    assert.ok(staffRoot.innerHTML.includes('data-tool-card="status"'));
    assert.ok(staffRoot.innerHTML.includes('data-tool-card="sync"'));
    assert.ok(staffRoot.innerHTML.includes('data-tool-card="backup"'));
    assert.ok(staffRoot.innerHTML.includes('data-tool-card="migration"'));
    assert.ok(staffRoot.innerHTML.includes('data-tool-card="account"'));
    assert.equal(staffRoot.innerHTML.includes('data-tool-card="advanced"'), false, 'staff must not see advanced section');
    assert.equal(staffRoot.innerHTML.includes('id="bk-server-backup"'), false, 'staff must not see server backup');
    assert.equal(staffRoot.innerHTML.includes('id="bk-supabase-btn"'), false, 'staff must not see Supabase');
    assert.equal(staffRoot.innerHTML.includes('id="backend-form"'), false, 'staff must not see server URL settings');
    assert.equal(staffRoot.innerHTML.includes('id="tools-full-reset-btn"'), false, 'staff must not see full wipe');

    // 2. Viewer must NOT see admin-only sections either
    sessionStore.set({
      accessToken: 'tok_viewer',
      user: { email: 'viewer@test.local', name: 'بیننده', role: 'viewer' },
      expiresIn: 3600,
    });
    const viewerRoot = createMockRoot();
    await renderDataBackupView(viewerRoot, makeCtx('viewer'));
    assert.equal(viewerRoot.innerHTML.includes('data-tool-card="advanced"'), false, 'viewer must not see advanced section');
    assert.equal(viewerRoot.innerHTML.includes('id="bk-server-backup"'), false, 'viewer must not see server backup');
    assert.equal(viewerRoot.innerHTML.includes('id="bk-supabase-btn"'), false, 'viewer must not see Supabase');
    assert.equal(viewerRoot.innerHTML.includes('id="tools-full-reset-btn"'), false, 'viewer must not see full wipe');
    assert.equal(viewerRoot.innerHTML.includes('id="bk-push-btn"'), false, 'viewer must not see push button');
    assert.equal(viewerRoot.innerHTML.includes('id="bk-up-json"'), false, 'viewer must not see restore button');
    assert.equal(viewerRoot.innerHTML.includes('id="legacy-mig-pick"'), false, 'viewer must not see import button');

    // 3. Admin DOES see all 6 sections, and section 5 (advanced) is closed by default
    sessionStore.set({
      accessToken: 'tok_admin',
      user: { email: 'admin@test.local', name: 'مدیر', role: 'admin' },
      expiresIn: 3600,
    });
    const adminRoot = createMockRoot();
    await renderDataBackupView(adminRoot, makeCtx('admin'));
    assert.ok(adminRoot.innerHTML.includes('data-tool-card="advanced"'), 'admin must see advanced section');
    assert.ok(adminRoot.innerHTML.includes('id="bk-server-backup"'), 'admin must see server backup');
    assert.ok(adminRoot.innerHTML.includes('id="bk-supabase-btn"'), 'admin must see Supabase');
    assert.ok(adminRoot.innerHTML.includes('id="backend-form"'), 'admin must see server URL settings');
    assert.ok(adminRoot.innerHTML.includes('id="tools-full-reset-btn"'), 'admin must see full wipe');

    const advDetailsMatch = adminRoot.innerHTML.match(/<details[^>]*data-tool-card="advanced"[^>]*>/);
    assert.ok(advDetailsMatch, 'advanced section must be a <details> element');
    assert.equal(/\bopen\b/.test(advDetailsMatch[0]), false, 'advanced section must be closed by default');
  } finally {
    sessionStore.clear();
  }
});

test('Bottom nav stays at max 5 items on 360px (max 6 wider), More menu has zero duplicates of bottom-nav routes, and touch targets are >= 44px', async () => {
  const { buildBottomNavHtml, getVisibleBottomNavSlots } = await import('../web/src/core/navMap.js');
  const { hasPermission } = await import('../web/src/core/security.js');
  const adminRole = { role: 'admin', permissions: ['*'] };

  const nav360 = buildBottomNavHtml(adminRole, hasPermission, 360, 'today');
  assert.ok(nav360.cols <= 5, `Bottom nav at 360px must have at most 5 items (got ${nav360.cols})`);

  const nav412 = buildBottomNavHtml(adminRole, hasPermission, 412, 'today');
  assert.ok(nav412.cols <= 6, `Bottom nav at >360px must have at most 6 items (got ${nav412.cols})`);

  const rawSlots360 = getVisibleBottomNavSlots(adminRole, hasPermission, 360);
  const slots360 = rawSlots360.map((s) => s.id);
  assert.deepEqual(slots360, ['today', 'orders', 'crm', 'support']);
  assert.ok(nav360.html.includes('id="bnav-badge-support"'), 'Bottom nav must include support unread badge');
  assert.ok(nav360.html.includes('data-bnav-action="support-chat"'), 'Bottom nav support button must trigger support-chat');
  assert.ok(nav412.cols <= 5, `Bottom nav must stay at max 5 items even on wider phones (got ${nav412.cols})`);
  for (const r of rawSlots360.map((s) => s.targetRoute).filter(Boolean)) {
    if (r === 'products' || r === 'packing' || r === 'parcels' || r === 'customers' || r === 'accounting' || r === 'analytics') {
      assert.ok(mobileMoreJs.includes(`!bottomRoutes.has('${r}')`), `More sheet must exclude bottom-nav route "${r}"`);
    }
  }
  assert.ok(mobileMoreJs.includes('openMobileMoreSheetFromApp'));
  for (const r of ['products', 'packing', 'parcels', 'customers', 'accounting', 'analytics', 'data', 'tools']) {
    assert.ok(mobileMoreJs.includes(`data-more-go="${r}"`), `More menu should support "${r}"`);
  }

  // Touch target >= 44px on primary navigation and menu controls
  assert.match(layoutCss, /\.um-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(layoutCss, /\.nav-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(layoutCss, /\.bnav-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(componentsCss, /\.old-menu-tile\s*\{[^}]*min-height:\s*([4-9]\d)px/);
  assert.match(componentsCss, /\.ws-link-pill\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
});
