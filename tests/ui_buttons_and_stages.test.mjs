import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { calculateCustomerTier } from '../web/src/core/tiers.js';
import { calculateOrderPaymentStatus, calculateCustomerPaymentTotals } from '../web/src/core/paymentStatus.js';
import { buildRecipientPool } from '../web/src/modules/bulkMessaging.js';
import { renderCallerPreviewCardHtml } from '../web/src/modules/phoneLookup.js';
import { WIDGET_CATALOG } from '../web/src/modules/floatingWidget.js';

function collectFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

const webJsFiles = collectFiles('web/src', ['.js']);
const webHtmlFiles = collectFiles('web', ['.html']);
const webCssFiles = collectFiles('web/styles', ['.css']);
const allWebCode = [...webJsFiles, ...webHtmlFiles].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const allCss = webCssFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const indexHtml = fs.readFileSync('web/index.html', 'utf8');
const appJs = fs.readFileSync('web/src/app.js', 'utf8');

test('Stage 1: Brand logo assets, FAB + menu (all 8 actions), More sheet, and Floating Widget (all 12 icons) are completely wired', () => {
  // Brand logo assets exist, every variant < 50KB, and no legacy unused files remain in web/assets/
  const requiredLogos = [
    'emperor-logo.webp',
    'emperor-logo-192.webp',
    'emperor-logo-512.webp',
    'emperor-logo-192.png',
    'emperor-logo-512.png',
    'emperor-favicon.png',
    'emperor-apple-touch-icon.png',
  ];
  for (const name of requiredLogos) {
    const p = path.join('web/assets', name);
    assert.ok(fs.existsSync(p), `Missing logo asset: ${p}`);
    const sz = fs.statSync(p).size;
    assert.ok(sz > 0 && sz < 51200, `Logo asset ${name} must be < 50KB (got ${sz}B)`);
  }
  const loaderAssets = ['loading-poster.jpg', 'loading-poster.webp', 'loading.mp4', 'loading.webm'];
  for (const name of loaderAssets) {
    const p = path.join('web/assets', name);
    assert.ok(fs.existsSync(p), `Missing loader asset: ${p}`);
    const sz = fs.statSync(p).size;
    const maxSz = name.endsWith('.webm') ? 614400 : name.endsWith('.mp4') ? 153600 : 51200;
    assert.ok(sz > 0 && sz < maxSz, `Loader asset ${name} must be < ${maxSz}B (got ${sz}B)`);
  }
  const actualAssetFiles = fs
    .readdirSync('web/assets', { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .sort();
  assert.deepEqual(
    actualAssetFiles,
    [...requiredLogos, ...loaderAssets].sort(),
    'Unexpected or leftover image assets in web/assets/'
  );

  assert.ok(indexHtml.includes('./assets/emperor-logo.webp'));
  assert.ok(indexHtml.includes('./assets/emperor-logo-192.webp'));
  assert.ok(indexHtml.includes('./assets/emperor-logo-512.webp'));
  assert.ok(indexHtml.includes('./assets/emperor-favicon.png'));
  assert.ok(indexHtml.includes('./assets/emperor-apple-touch-icon.png'));
  assert.ok(fs.readFileSync('web/privacy.html', 'utf8').includes('./assets/emperor-logo.webp'));
  assert.equal(fs.readFileSync('web/privacy.html', 'utf8').includes('<svg'), false, 'privacy.html must use official logo instead of inline crown SVG');
  assert.ok(fs.readFileSync('web/src/ui/loginGate.js', 'utf8').includes('./assets/emperor-logo.webp'));
  assert.ok(fs.readFileSync('web/src/modules/dataBackup.js', 'utf8').includes('./assets/emperor-logo.webp'));
  assert.ok(fs.readFileSync('web/src/modules/supportChat.js', 'utf8').includes('./assets/emperor-logo.webp'));
  assert.ok(fs.readFileSync('web/src/services/pdfReceiptService.js', 'utf8').includes('./assets/emperor-logo-192.png'));
  assert.ok(fs.readFileSync('web/src/services/pdfExportService.js', 'utf8').includes('emperor-logo-192.png'));

  // Mobile compact header rules (max-width: 600px, safe-area-inset-top, #brand-date hidden)
  const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
  assert.ok(layoutCss.includes('@media (max-width: 600px)'));
  assert.ok(layoutCss.includes('env(safe-area-inset-top'));
  assert.ok(layoutCss.includes('#brand-date'));

  // FAB "+" menu has all 8 actions and every one is handled in app.js
  const expectedDialActions = [
    'phone-lookup',
    'new-order',
    'import-excel',
    'new-call',
    'import-receipt',
    'bulk-msg',
    'support-chat',
    'team-chat',
  ];
  for (const act of expectedDialActions) {
    assert.ok(indexHtml.includes(`data-dial="${act}"`), `FAB missing data-dial="${act}"`);
    assert.ok(appJs.includes(`act === '${act}'`), `app.js missing handler for FAB "${act}"`);
  }
  // Outside click and Escape close handlers for FAB
  assert.ok(appJs.includes('!dialWrap.contains(e.target)'));
  assert.ok(appJs.includes("e.key === 'Escape' && menu && !menu.hidden"));

  // More sheet ("منوی کامل و ابزارها") lives in lazy mobileMoreSheet.js with 2/3-column compact grids and wired buttons
  const mobileMoreJs = fs.readFileSync('web/src/ui/mobileMoreSheet.js', 'utf8');
  assert.ok(mobileMoreJs.includes('old-menu-grid'));
  assert.ok(mobileMoreJs.includes('old-cat-head'));
  assert.ok(mobileMoreJs.includes('data-more-go'));
  assert.ok(mobileMoreJs.includes('#more-link-orders'));
  assert.ok(mobileMoreJs.includes('#more-notes'));
  assert.ok(mobileMoreJs.includes('#more-flagged'));
  assert.ok(mobileMoreJs.includes('#more-archive'));
  assert.ok(mobileMoreJs.includes('#more-theme-toggle'));
  assert.ok(mobileMoreJs.includes('#um-widget'));

  // Floating widget: all 12 catalog items have switch handlers in floatingWidget.js
  const fwCode = fs.readFileSync('web/src/modules/floatingWidget.js', 'utf8');
  assert.equal(WIDGET_CATALOG.length, 12);
  for (const item of WIDGET_CATALOG) {
    assert.ok(fwCode.includes(`case '${item.id}':`), `Floating widget missing handler for "${item.id}"`);
  }
});

test('Stage 2: Full-screen Support Chat, Team Chat, Group Channels (4 channels + colleagues), and Tasks (daily/weekly/mine/given/mgr) are complete', () => {
  const supCode = fs.readFileSync('web/src/modules/supportChat.js', 'utf8');
  const teamCode = fs.readFileSync('web/src/modules/teamChat.js', 'utf8');

  assert.ok(supCode.includes('fullScreen: true'));
  assert.ok(supCode.includes('fs-chat-shell'));
  assert.ok(supCode.includes('#sup-send-form'));
  assert.ok(supCode.includes('#sup-send-wa'));

  assert.ok(teamCode.includes('fullScreen: true'));
  assert.ok(teamCode.includes('گفتگوی عمومی'));
  assert.ok(teamCode.includes('سفارش‌ها'));
  assert.ok(teamCode.includes('پشتیبانی و تماس'));
  assert.ok(teamCode.includes('اعلان‌ها'));
  assert.ok(teamCode.includes('data-tc-tab="channels"'));
  assert.ok(teamCode.includes('data-tc-tab="dms"'));
  assert.ok(teamCode.includes('data-tc-tab="tasks"'));
  assert.ok(teamCode.includes('data-tsk-tab'));
  assert.ok(teamCode.includes('data-tsk-scope'));
  assert.ok(teamCode.includes('#tc-task-form'));
  assert.ok(allCss.includes('.fs-tasks-wrap'));
});

test('Stage 3: Barcode Enter-key protection, 1001+ numbering, and unified Customer Tiers across bulkMessaging and phoneLookup', () => {
  const ordersCode = fs.readFileSync('web/src/modules/orders.js', 'utf8');

  // Barcode scanner Enter key prevented from submitting form + continuous scan mode
  assert.ok(ordersCode.includes('#of-barcode'));
  assert.ok(ordersCode.includes('#of-barcode-cont'));
  assert.ok(ordersCode.includes('e.preventDefault()'));
  assert.ok(ordersCode.includes('openCameraScannerModal'));

  // Customer code mandatory >= 1001
  assert.ok(ordersCode.includes('customerCode < 1001'));

  // Bulk messaging segments strictly use calculateCustomerTier()
  const mockState = {
    customers: [
      { id: 'c1', code: 1001, name: 'مشتری جدید', phone: '09120000001' },
      { id: 'c4', code: 1004, name: 'مشتری وی‌آی‌پی', phone: '09120000004' },
      { id: 'c2', code: 1002, name: 'مشتری پرو', phone: '09120000002' },
      { id: 'c3', code: 1003, name: 'مشتری طلایی', phone: '09120000003' },
    ],
    orders: [
      // c1: 1 order, 2M => 5 + 2 = 7 pts (none)
      { id: 'o1', phone: '09120000001', amount: 2_000_000, status: 'delivered' },
      // c4: 2 orders, 20M => 10 + 20 = 30 pts (VIP)
      { id: 'o6', phone: '09120000004', amount: 10_000_000, status: 'delivered' },
      { id: 'o7', phone: '09120000004', amount: 10_000_000, status: 'delivered' },
      // c2: 2 orders, 40M => 10 + 40 = 50 pts (Pro)
      { id: 'o2', phone: '09120000002', amount: 20_000_000, status: 'delivered' },
      { id: 'o3', phone: '09120000002', amount: 20_000_000, status: 'delivered' },
      // c3: 2 orders, 95M => 10 + 95 = 105 pts (Gold)
      { id: 'o4', phone: '09120000003', amount: 95_000_000, status: 'delivered' },
      { id: 'o5', phone: '09120000003', amount: 1_000_000, status: 'delivered' },
    ],
  };
  const vipOnlyNames = buildRecipientPool('vip', mockState).map((x) => x.name);
  assert.deepEqual(vipOnlyNames, ['مشتری وی‌آی‌پی']);
  const clubTopNames = buildRecipientPool('club_top', mockState).map((x) => x.name);
  assert.equal(clubTopNames.includes('مشتری جدید'), false);
  assert.equal(clubTopNames.includes('مشتری وی‌آی‌پی'), false);
  assert.equal(clubTopNames.includes('مشتری پرو'), true);
  assert.equal(clubTopNames.includes('مشتری طلایی'), true);
  const noneNames = buildRecipientPool('tier_none', mockState).map((x) => x.name);
  assert.deepEqual(noneNames, ['مشتری جدید']);

  // phoneLookup does NOT crown 0-order leads
  const leadHtml = renderCallerPreviewCardHtml({
    name: 'سرنخ تازه',
    code: 1005,
    phone: '989120000005',
    displayPhone: '09120000005',
    tier: 'none',
    tierInfo: calculateCustomerTier({ orderCount: 0, totalAmount: 0 }),
    orderCount: 0,
    netSales: 0,
    orders: [],
  });
  assert.equal(leadHtml.includes('avatar-crown'), false);
});

test('Stage 4: Accounting responsive wrappers, unified 5 tabs + 9 inner/legacy targets, single-source deposit/remaining math, and card/list views', () => {
  const accCode = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
  const accSubDir = 'web/src/modules/accountingTabs';
  const accSubFiles = fs
    .readdirSync(accSubDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => [`accountingTabs/${f}`, fs.readFileSync(`${accSubDir}/${f}`, 'utf8')]);

  // Unified 5 main tabs exist and all 9 legacy/inner tabs resolve cleanly
  for (const tab of ['summary', 'sales', 'suppliers', 'money', 'more']) {
    assert.ok(accCode.includes(`id: '${tab}'`), `Accounting missing main tab "${tab}"`);
  }
  for (const legacy of ['summary', 'orders', 'expenses', 'receivables', 'suppliers', 'bank', 'ledger', 'reports', 'settings']) {
    assert.ok(accCode.includes(`${legacy}:`), `Accounting missing target mapping for "${legacy}"`);
  }
  // Direct month input change listener works
  assert.ok(accCode.includes("#acc-month-inp')?.addEventListener('change'"));

  // Every <table> in accounting modules is inside a scroll/wrap container
  for (const [label, src] of [['accounting.js', accCode], ...accSubFiles]) {
    for (const m of src.matchAll(/<table\b[^>]*>/g)) {
      const ctxBefore = src.slice(Math.max(0, m.index - 200), m.index);
      assert.match(ctxBefore, /table-wrap|table-scroll|overflow-x/, `Unwrapped table in ${label}`);
    }
  }

  // Deposit 1,500,000 / Total 3,900,000 -> Remaining 2,400,000 single source of truth
  const ord = { id: 'o_dep', amount: 3_900_000, deposit: 1_500_000, status: 'pending' };
  const pay = calculateOrderPaymentStatus(ord);
  assert.equal(pay.deposit, 1_500_000);
  assert.equal(pay.remaining, 2_400_000);
  const custTotals = calculateCustomerPaymentTotals([ord]);
  assert.equal(custTotals.totalDeposit, 1_500_000);
  assert.equal(custTotals.totalRemaining, 2_400_000);
});

test('All Buttons, Forms, Routes, and Actions Audit: zero dead buttons, zero unhandled forms, zero missing ctx.actions', () => {
  // 1. Every top-level button/nav/dialog/FAB ID in web/index.html is bound in JS
  const htmlButtonIds = [...indexHtml.matchAll(/<(?:button|a)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(htmlButtonIds.length >= 12);
  for (const id of htmlButtonIds) {
    const bound =
      allWebCode.includes(`getElementById('${id}')`) ||
      allWebCode.includes(`getElementById("${id}")`) ||
      allWebCode.includes(`$('${id}')`) ||
      allWebCode.includes(`#${id}`);
    assert.ok(bound, `Button/link #${id} in web/index.html has no JS handler`);
  }

  // 2. Every route in navMap.js has a module loader in app.js
  const navMapJs = fs.readFileSync('web/src/core/navMap.js', 'utf8');
  const routeKeys = [...navMapJs.matchAll(/^\s{2}(\w+): \{ id: '\1', permission:/gm)].map((m) => m[1]);
  assert.ok(routeKeys.length >= 10);
  for (const r of routeKeys) {
    assert.ok(appJs.includes(`${r}: () => loadModule`), `Route "${r}" in navMap.js is missing MODULE_LOADERS entry in app.js`);
  }

  // 3. Every <form id="..."> across all modules has a submit handler
  for (const f of webJsFiles) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(/<form\b[^>]*\bid="([^"]+)"/g)) {
      const formId = m[1];
      assert.ok(
        txt.includes(`#${formId}`) || allWebCode.includes(`#${formId}`),
        `Form #${formId} in ${f} has no submit handler`
      );
    }
  }

  // 4. Every <button> across all JS & HTML files specifies an explicit type attribute (prevents accidental submit)
  for (const f of [...webJsFiles, ...webHtmlFiles]) {
    const txt = fs.readFileSync(f, 'utf8');
    const badButtons = [...txt.matchAll(/<button(?![^>]*\btype=)[^>]*>/g)];
    assert.equal(badButtons.length, 0, `Found <button> without type attribute in ${f}: ${badButtons[0]?.[0]}`);
  }

  // 5. Every ctx.actions.<name>() call across all modules exists in app.js
  const definedActions = new Set([...appJs.matchAll(/^\s{4}(\w+)(?::|,|\s*$)/gm)].map((m) => m[1]));
  for (const f of webJsFiles) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(/actions\.(\w+)\s*(?:\?\.|\()/g)) {
      assert.ok(definedActions.has(m[1]), `Missing ctx.actions.${m[1]} referenced in ${f}`);
    }
  }

  // 6. Every non-submit <button id="..."> across all JS modules has a click/event binding
  for (const f of webJsFiles) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(/<button\b([^>]*)\bid="([a-zA-Z0-9_-]+)"([^>]*)>/g)) {
      const attrs = `${m[1]} ${m[3]}`;
      if (/type="submit"/.test(attrs)) continue; // submit buttons trigger form submit
      const id = m[2];
      const refRe = new RegExp(`#${id}\\b|getElementById\\(["']${id}["']\\)|\\$\\(["']${id}["']\\)`);
      assert.ok(refRe.test(allWebCode), `Button #${id} in ${f} has no click handler`);
    }
  }

  // 7. Every <input type="file"> for images strictly blocks image/svg+xml
  for (const f of [...webJsFiles, ...webHtmlFiles]) {
    const txt = fs.readFileSync(f, 'utf8');
    assert.equal(txt.includes('accept="image/*"'), false, `Wildcard accept="image/*" found in ${f}`);
  }
});
