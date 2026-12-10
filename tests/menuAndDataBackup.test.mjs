import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const indexHtml = fs.readFileSync('web/index.html', 'utf8');
const appJs = fs.readFileSync('web/src/app.js', 'utf8');
const dataBackupJs = fs.readFileSync('web/src/modules/dataBackup.js', 'utf8');
const toolsJs = fs.readFileSync('web/src/modules/tools.js', 'utf8');
const accountingJs = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
const supabaseModalJs = fs.readFileSync('web/src/modules/supabaseSyncModal.js', 'utf8');
const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
const componentsCss = fs.readFileSync('web/styles/components.css', 'utf8');

test('Unified Data & Backup page (data route) contains all 4 sections in exact order with plain Persian labels', () => {
  assert.ok(appJs.includes("data: { permission: 'today.view', title: 'داده و پشتیبان'"));
  assert.ok(appJs.includes("import('./modules/dataBackup.js')"));
  assert.ok(indexHtml.includes('data-route="data"'));

  const idxSync = dataBackupJs.indexOf('data-tool-card="sync"');
  const idxBackup = dataBackupJs.indexOf('data-tool-card="backup"');
  const idxArchive = dataBackupJs.indexOf('data-tool-card="archive"');
  const idxMigration = dataBackupJs.indexOf('data-tool-card="migration"');
  const idxServer = dataBackupJs.indexOf('data-tool-card="server"');

  assert.ok(idxSync > 0 && idxBackup > idxSync && idxArchive > idxBackup && idxMigration > idxArchive && idxServer > idxMigration,
    'Sections must appear strictly in order: (الف) sync -> (ب) backup & archive -> (ج) migration -> (د) server');

  // All consolidated capabilities live in dataBackup.js with preserved IDs
  for (const id of [
    'bk-sync-now-btn',
    'bk-test-btn',
    'bk-pull-btn',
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
  ]) {
    assert.ok(dataBackupJs.includes(`id="${id}"`), `dataBackup.js missing preserved #${id}`);
  }

  // Plain Persian copy: uses «پشتیبان‌های ذخیره‌شده» instead of technical «اسنپ‌شات»
  assert.ok(dataBackupJs.includes('پشتیبان‌های ذخیره‌شده'));
  assert.equal(dataBackupJs.includes('اسنپ‌شات'), false);
});

test('Zero duplicated backup/sync forms in accounting.js, tools.js, app.js user menu, and supabaseSyncModal.js', () => {
  // accounting.js only links to Data & Backup
  assert.equal(accountingJs.includes('BackupCrypto'), false);
  assert.equal(accountingJs.includes('id="acc-export-bk"'), false);
  assert.equal(accountingJs.includes('id="acc-import-file"'), false);
  assert.ok(accountingJs.includes('id="acc-go-data-backup"'));
  assert.ok(accountingJs.includes("openDataBackupSection?.('backup')"));

  // tools.js focuses exclusively on Account, Permissions & Store Settings
  assert.ok(toolsJs.includes('data-tool-card="auth"'));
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
  assert.ok(toolsJs.includes('id="tools-go-data-backup"'));

  // app.js user menu has single link to Data & Backup (no duplicated sync/download logic)
  assert.ok(appJs.includes('id="um-data-backup"'));
  assert.equal(appJs.includes('id="um-sync-now"'), false);
  assert.equal(appJs.includes('id="um-download-backup"'), false);
  assert.equal(appJs.includes('id="um-daily-backups"'), false);

  // Backwards-compatible forwarding from openToolsSection to openDataBackupSection
  assert.ok(appJs.includes("['sync', 'backup', 'migration', 'archive', 'server'].includes(cardKey)"));

  // Supabase modal redirects unauthenticated user directly to Account login ('auth')
  assert.ok(supabaseModalJs.includes("openToolsSection?.('auth')"));
});

test('Bottom nav stays at 5 items, More menu has zero duplicates of bottom-nav routes, and touch targets are >= 44px', () => {
  const bottomNavMatch = indexHtml.match(/<nav class="bottom-nav"[\s\S]*?<\/nav>/);
  assert.ok(bottomNavMatch);
  const bottomButtons = [...bottomNavMatch[0].matchAll(/<button\b/g)];
  assert.equal(bottomButtons.length, 5, 'Bottom nav must have at most 5 items');

  // Extract openMobileMoreSheet body
  const moreStart = appJs.indexOf('function openMobileMoreSheet()');
  const moreEnd = appJs.indexOf('function bindGlobalEvents()');
  const moreBody = appJs.slice(moreStart, moreEnd);

  // Bottom nav routes (today, orders, packing, crm) are NOT duplicated inside More menu
  for (const r of ['today', 'orders', 'packing', 'crm']) {
    assert.equal(moreBody.includes(`data-more-go="${r}"`), false, `More menu must not duplicate bottom-nav route "${r}"`);
  }
  // Core secondary destinations are cleanly accessible inside More menu
  for (const r of ['parcels', 'customers', 'accounting', 'analytics', 'data', 'tools']) {
    assert.ok(moreBody.includes(`data-more-go="${r}"`), `More menu should link to "${r}"`);
  }

  // Touch target >= 44px on primary navigation and menu controls
  assert.match(layoutCss, /\.um-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(layoutCss, /\.nav-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(layoutCss, /\.bnav-item\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
  assert.match(componentsCss, /\.old-menu-tile\s*\{[^}]*min-height:\s*([4-9]\d)px/);
  assert.match(componentsCss, /\.ws-link-pill\s*\{[^}]*min-height:\s*(4[4-9]|[5-9]\d)px/);
});
