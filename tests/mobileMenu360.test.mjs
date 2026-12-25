/**
 * تست خودکار موبایل ۳۶۰ پیکسل (360×780 RTL) با Playwright:
 * - ناوبری موبایل (۵ دکمه پایین، بازگشت ویجت شناور کناری، حذف قرص‌های شناور تماس/سفارش، هدر خلوت)
 * - چت کارشناس و چت گروهی در صفحه امروز + شورت‌کات‌های قابل تغییر و جابجایی + ابزار اندازه‌گیری پا و قیمت
 * - شیت پایینی فشرده و پین‌پذیر «بیشتر» (۳ ستونه + پرکاربردها + ویجت شناور + صدای تعاملی + دکمه بازگشت)
 * - بازطراحی کامل حسابداری موبایل و منوهای کشویی صف/فیلتر در CRM، مشتری‌ها و سفارش‌ها در عرض ۳۶۰ پیکسل
 * - بررسی نقش فقط‌مشاهده (viewer) در موبایل
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
let chromium = null;
try { ({ chromium } = await import('playwright-core')); } catch { chromium = null; }

const CHROMIUM_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter(Boolean);

function findChromiumExecutable() {
  for (const p of CHROMIUM_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy`);
}

const ROLE_CREDS = {
  admin: { email: 'admin.mob@example.test', pass: 'AdmMob#2026!9' },
  viewer: { email: 'viewer.mob@example.test', pass: 'VwrMob#2026!9' },
};

async function loginAs(page, baseUrl, roleKey) {
  const cred = ROLE_CREDS[roleKey];
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#gate-email', { state: 'visible', timeout: 15000 });
  await page.fill('#gate-email', cred.email);
  await page.fill('#gate-pass', cred.pass);
  await page.click('#gate-btn');
  await page.waitForFunction(
    () => {
      const g = document.querySelector('#login-gate');
      return (!g || g.hidden || getComputedStyle(g).display === 'none') && Boolean(document.querySelector('#view-root > *'));
    },
    { timeout: 15000 }
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const info = await page.evaluate(() => {
    const docEl = document.documentElement;
    const vw = window.innerWidth;
    const sw = docEl.scrollWidth;
    const offenders = [];
    if (sw > vw + 1) {
      document.querySelectorAll('body *').forEach((el) => {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > vw + 2 || r.left < -2)) {
          offenders.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className || '').trim().split(/\s+/).slice(0, 2).join('.')} [${Math.round(r.left)}..${Math.round(r.right)}]`);
        }
      });
    }
    return { vw, sw, offenders: offenders.slice(0, 6) };
  });
  assert.ok(
    info.sw <= info.vw + 1,
    `Horizontal overflow on ${label}: scrollWidth=${info.sw} > innerWidth=${info.vw} (offenders: ${info.offenders.join(', ')})`
  );
}

async function openMoreSheet(page) {
  await page.click('#bnav-more-btn');
  await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet .old-menu-sheet', { timeout: 6000 });
}

async function navMobileRoute(page, route) {
  const bnavBtn = page.locator(`#bottom-nav .bnav-item[data-route="${route}"]`);
  if (await bnavBtn.isVisible().catch(() => false)) {
    await bnavBtn.click();
  } else {
    await openMoreSheet(page);
    // Open collapsed details groups so item is visible if not pinned
    await page.evaluate(() => {
      document.querySelectorAll('#app-dialog details.more-group-acc').forEach((d) => {
        d.open = true;
      });
    });
    const moreBtn = page.locator(`#app-dialog [data-more-go="${route}"]`).first();
    await moreBtn.waitFor({ state: 'visible', timeout: 6000 });
    await moreBtn.click();
  }
  await page.waitForFunction(
    (r) => {
      const root = document.querySelector('#view-root');
      const loading = root?.querySelector('[aria-busy="true"]');
      const activeNav = document.querySelector(`.nav-item[data-route="${r}"].active`);
      return Boolean(activeNav) && Boolean(root && root.children.length > 0 && !loading);
    },
    route,
    { timeout: 10000 }
  );
}

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed (run: npm install && npx playwright-core install chromium)'
  : !executablePath
    ? 'Chromium binary not found (run: npx playwright-core install chromium)'
    : false;

test(
  'Mobile 360px UX: navigation, compact pin-able More sheet, Back button, Accounting mobile redesign & CRM/sections',
  { skip: pwSkipReason, timeout: 180000 },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-mob360-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'mob360-test-jwt-secret-key-0123456789abcdef',
        ADMIN_EMAIL: ROLE_CREDS.admin.email,
        ADMIN_PASSWORD: ROLE_CREDS.admin.pass,
        VIEWER_EMAIL: ROLE_CREDS.viewer.email,
        VIEWER_PASSWORD: ROLE_CREDS.viewer.pass,
      },
      stdio: 'ignore',
    });

    let browser = null;
    const pageErrors = [];

    try {
      await waitForHealth(baseUrl);
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });

      const context = await browser.newContext({
        viewport: { width: 360, height: 780 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await loginAs(page, baseUrl, 'admin');

      // Seed one synthetic order via Today's shortcut button so lists, cards, and accounting KPIs render real numbers
      await page.waitForSelector('[data-today-act="new-order"]', { state: 'visible', timeout: 6000 });
      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('#reg-order-form', { timeout: 6000 });
      await page.click('#reg-cust-card');
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-name', 'آزمایش موبایل');
      await page.fill('#reg-phone', '09120009988');
      await page.fill('#reg-city', 'تهران');
      await page.click('#reg-cust-save');
      await page.fill('[data-ln-f="name"][data-idx="0"]', 'کیف چرم آزمایشی');
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '2500000');
      await page.click('#reg-submit-btn');
      await page.waitForFunction(() => !document.querySelector('#wf-v2-register-page'), { timeout: 6000 });

      await t.test('1) Mobile 360px shell: restored floating widget, Today chats, customizable shortcuts & foot/pricing tool', async () => {
        await page.waitForSelector('.hc-dial', { state: 'visible', timeout: 8000 });
        const metrics = await page.evaluate(() => {
          const vis = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const st = getComputedStyle(el);
            return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden';
          };
          const topbarEl = document.querySelector('header.topbar');
          const topbarH = topbarEl ? Math.round(topbarEl.getBoundingClientRect().height) : 999;
          const topbarEndBtns = Array.from(document.querySelectorAll('.topbar-end > button, .topbar-end .user-menu-btn')).filter((el) => {
            const st = getComputedStyle(el);
            return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden';
          });
          const topbarEndTops = topbarEndBtns.map((el) => Math.round(el.getBoundingClientRect().top));
          const bnavBtns = Array.from(document.querySelectorAll('#bottom-nav .bnav-item')).filter((b) => !b.hidden);
          const bnavHeights = bnavBtns.map((b) => Math.round(b.getBoundingClientRect().height));
          return {
            topbarH,
            topbarBtnRows: topbarEndTops.length ? Math.max(...topbarEndTops) - Math.min(...topbarEndTops) : 0,
            brandSubHidden: !vis('#brand-date'),
            topbarPhoneHidden: !vis('#btn-phone-lookup'),
            topbarLinkHidden: !vis('#btn-link-orders'),
            topbarThemeHidden: !vis('#btn-theme-toggle'),
            topbarQuickOrderHidden: !vis('#btn-quick-new-order'),
            topbarUserVisible: vis('#btn-user-menu'),
            topbarBellVisible: vis('#btn-alerts-bell'),
            quickDialHidden: !vis('#quick-dial-wrap'),
            floatingWidgetVisible: vis('.hc-dial'),
            fabCallRemoved: !vis('#mob-fab-call'),
            fabOrderRemoved: !vis('#mob-fab-order'),
            supportChatVisible: vis('#today-open-support-chat'),
            teamChatVisible: vis('#today-open-team-chat'),
            shortcutsEditVisible: vis('#today-edit-shortcuts'),
            bnavCount: bnavBtns.length,
            bnavMinHeight: Math.min(...bnavHeights),
          };
        });
        assert.ok(metrics.topbarH <= 48, `Mobile topbar height ${metrics.topbarH}px exceeds 48px`);
        assert.ok(metrics.topbarBtnRows <= 4, `Mobile topbar buttons wrapped across rows (deltaY=${metrics.topbarBtnRows}px)`);
        assert.equal(metrics.brandSubHidden, true, '#brand-date / .brand-sub must be hidden on mobile');
        assert.equal(metrics.topbarPhoneHidden, true);
        assert.equal(metrics.topbarLinkHidden, true);
        assert.equal(metrics.topbarThemeHidden, true);
        assert.equal(metrics.topbarQuickOrderHidden, true);
        assert.equal(metrics.topbarUserVisible, true);
        assert.equal(metrics.topbarBellVisible, true);
        assert.equal(metrics.quickDialHidden, true);
        assert.equal(metrics.floatingWidgetVisible, true, 'Floating side widget (.hc-dial) must be visible on mobile');
        assert.equal(metrics.fabCallRemoved, true, 'Old #mob-fab-call pill must be removed');
        assert.equal(metrics.fabOrderRemoved, true, 'Old #mob-fab-order pill must be removed');
        assert.equal(metrics.supportChatVisible, true, 'Expert/Support chat card must be visible on Today');
        assert.equal(metrics.teamChatVisible, true, 'Team/Group chat card must be visible on Today');
        assert.equal(metrics.shortcutsEditVisible, true, 'Today shortcuts customizer button must be visible');
        assert.equal(metrics.bnavCount, 5);
        assert.ok(metrics.bnavMinHeight >= 44, `Bottom nav height ${metrics.bnavMinHeight} < 44px`);
        await assertNoHorizontalOverflow(page, 'today:home');

        for (const w of [390, 412, 360]) {
          await page.setViewportSize({ width: w, height: 780 });
          // نوار پایین بعد از resize با تأخیر بازسازی می‌شود؛ تا پایدار شدن صبر کن
          await page
            .waitForFunction(
              (limit) => document.querySelectorAll('#bottom-nav .bnav-item').length <= limit,
              w <= 360 ? 5 : 6,
              { timeout: 3000 }
            )
            .catch(() => {});
          const hdrCheck = await page.evaluate(() => {
            const topbar = document.querySelector('header.topbar');
            const btns = Array.from(document.querySelectorAll('.topbar-end > button, .topbar-end .user-menu-btn')).filter((el) => {
              const st = getComputedStyle(el);
              return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden';
            });
            const tops = btns.map((el) => Math.round(el.getBoundingClientRect().top));
            return {
              h: topbar ? Math.round(topbar.getBoundingClientRect().height) : 999,
              rowSpread: tops.length ? Math.max(...tops) - Math.min(...tops) : 0,
              bnavCount: document.querySelectorAll('#bottom-nav .bnav-item').length,
            };
          });
          assert.ok(hdrCheck.h <= 48, `Topbar height at ${w}px is ${hdrCheck.h}px > 48px`);
          assert.ok(hdrCheck.rowSpread <= 4, `Topbar buttons wrapped at ${w}px`);
          assert.ok(hdrCheck.bnavCount <= (w <= 360 ? 5 : 6), `Bottom nav exceeded limit at ${w}px: ${hdrCheck.bnavCount}`);
          await assertNoHorizontalOverflow(page, `today:width-${w}`);
        }

        // Floating widget opens radial menu and browser Back closes it cleanly
        await page.click('.hc-dial');
        await page.waitForSelector('.hc-dial-ov.on', { timeout: 5000 });
        await page.goBack();
        await page.waitForFunction(() => !document.querySelector('.hc-dial-ov.on'), { timeout: 5000 });

        // Customize & reorder Today shortcuts and confirm persistence
        await page.click('#today-edit-shortcuts');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet .today-sc-editor', { timeout: 5000 });
        await page.locator('#app-dialog [data-tsc-down]').first().click();
        await page.click('#tsc-done');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });
        const savedSc = await page.evaluate(() => JSON.parse(localStorage.getItem('emperor_today_shortcuts_v1') || '[]'));
        assert.ok(Array.isArray(savedSc) && savedSc.length >= 2, 'Custom Today shortcuts must persist in localStorage');

        // Foot-size measurement & pricing calculator tool opens from Today shortcut and calculates properly
        await page.click('[data-today-act="foot-pricing"]');
        await page.waitForSelector('#app-dialog[open] #fp-len-num', { timeout: 6000 });
        await page.fill('#fp-len-num', '27');
        const euText = await page.locator('#fp-eu-out').textContent();
        assert.ok(euText && euText.trim().length > 0, 'Foot size EU result must render');
        await page.click('#app-dialog [data-fp-tab="pricing"]');
        await page.waitForSelector('#app-dialog #fp-final-price', { timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'foot-pricing-tool');
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });
      });

      await t.test('2) Compact 3-column pin-able More bottom-sheet & browser Back closes dialog first', async () => {
        await openMoreSheet(page);
        await assertNoHorizontalOverflow(page, 'more-sheet');
        const sheetCheck = await page.evaluate(() => {
          const dlg = document.querySelector('#app-dialog');
          const grid = dlg?.querySelector('.old-menu-grid');
          const cols = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 0;
          const favCount = dlg?.querySelectorAll('.more-fav-grid .old-menu-tile').length || 0;
          const accCount = dlg?.querySelectorAll('details.more-group-acc').length || 0;
          const pinBtnH = Math.round(dlg?.querySelector('#more-pin-edit-btn')?.getBoundingClientRect().height || 0);
          const hasWidgetCfg = Boolean(dlg?.querySelector('#more-widget-cfg'));
          const hasFootPricing = Boolean(dlg?.querySelector('#more-foot-pricing'));
          const hasSoundToggle = Boolean(dlg?.querySelector('#more-sound-toggle'));
          const hasDupNewOrder = Boolean(dlg?.querySelector('[data-more-dial="new-order"]'));
          const hasDupNewCall = Boolean(dlg?.querySelector('[data-more-dial="new-call"]'));
          const hasNotes = Boolean(dlg?.querySelector('#more-notes'));
          const hasFlagged = Boolean(dlg?.querySelector('#more-flagged'));
          const hasArchive = Boolean(dlg?.querySelector('#more-archive'));
          const packTileBadge = Boolean(dlg?.querySelector('[data-more-go="packing"] .old-menu-badge'));
          return {
            isBottomSheet: dlg?.classList.contains('dialog-bottom-sheet'),
            cols,
            favCount,
            accCount,
            pinBtnH,
            hasWidgetCfg,
            hasFootPricing,
            hasSoundToggle,
            hasDupNewOrder,
            hasDupNewCall,
            hasNotes,
            hasFlagged,
            hasArchive,
            packTileBadge,
          };
        });
        assert.equal(sheetCheck.isBottomSheet, true);
        assert.equal(sheetCheck.cols, 3, `Expected 3 columns in More sheet, got ${sheetCheck.cols}`);
        assert.equal(sheetCheck.favCount, 5, 'Expected 5 default pinned favorites');
        assert.ok(sheetCheck.accCount >= 2, 'Expected collapsible groups');
        assert.ok(sheetCheck.pinBtnH >= 44, `Pin edit button height ${sheetCheck.pinBtnH} < 44px`);
        assert.equal(sheetCheck.hasWidgetCfg, true, 'Mobile More sheet must include restored widget-cfg');
        assert.equal(sheetCheck.hasFootPricing, true, 'Mobile More sheet must include foot-pricing calculator');
        assert.equal(sheetCheck.hasSoundToggle, true, 'Mobile More sheet must include UI sound toggle');
        assert.equal(sheetCheck.hasDupNewOrder, false, 'More sheet must not duplicate new-order');
        assert.equal(sheetCheck.hasDupNewCall, false, 'More sheet must not duplicate new-call');
        assert.equal(sheetCheck.hasNotes, true, 'Notes shortcut must exist');
        assert.equal(sheetCheck.hasFlagged, true, 'Flagged shortcut must exist');
        assert.equal(sheetCheck.hasArchive, true, 'Archive shortcut must exist');
        assert.equal(sheetCheck.packTileBadge, true, 'Live packing badge in More sheet must show seeded unshipped order');

        // Enter pin edit mode and pin "parcels", then verify reset button height >= 44px
        await page.click('#more-pin-edit-btn');
        await page.waitForSelector('[data-pin-toggle="parcels"]', { timeout: 5000 });
        const resetBtnH = await page.evaluate(() => Math.round(document.querySelector('#more-pin-reset-btn')?.getBoundingClientRect().height || 0));
        assert.ok(resetBtnH >= 44, `Pin reset button height ${resetBtnH} < 44px`);
        await page.click('[data-pin-toggle="parcels"]');
        await page.click('#more-pin-edit-btn');
        await page.waitForSelector('.more-fav-grid [data-more-go="parcels"]', { timeout: 5000 });
        const savedPins = await page.evaluate(() => JSON.parse(localStorage.getItem('emperor_more_pins_v1') || '[]'));
        assert.ok(savedPins.includes('parcels'), 'Pinned item must persist in localStorage');

        // Browser/mobile Back closes open bottom-sheet first without leaving app
        await page.goBack();
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });
        assert.ok(page.url().startsWith(baseUrl), 'Back button should close dialog instead of leaving app');

        // Navigating to a More-sheet route highlights #bnav-more-btn as active (reference pattern)
        await navMobileRoute(page, 'customers');
        const moreActiveOnCustomers = await page.evaluate(() =>
          document.querySelector('#bnav-more-btn')?.classList.contains('active')
        );
        assert.equal(moreActiveOnCustomers, true, '#bnav-more-btn must highlight as active on More routes');
        await navMobileRoute(page, 'today');
        const moreActiveOnToday = await page.evaluate(() =>
          document.querySelector('#bnav-more-btn')?.classList.contains('active')
        );
        assert.equal(moreActiveOnToday, false, '#bnav-more-btn must clear active state on bottom-nav routes');
      });

      await t.test('3) Accounting mobile 360px redesign: single-line header, unified 5 tabs, 2x2 KPIs, bottom-sheets & 0 overflow across all sections', async () => {
        await navMobileRoute(page, 'accounting');
        await assertNoHorizontalOverflow(page, 'accounting:summary');

        const accShell = await page.evaluate(() => {
          const vis = (s) => {
            const el = document.querySelector(s);
            return Boolean(el && !el.hidden && getComputedStyle(el).display !== 'none');
          };
          const h = (s) => Math.round(document.querySelector(s)?.getBoundingClientRect().height || 0);
          const kpiCols = (() => {
            const el = document.querySelector('.acc-kpi-2x2');
            return el ? getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length : 0;
          })();
          const tomanWrap = (() => {
            const el = document.querySelector('.toman-amt');
            return el ? getComputedStyle(el).whiteSpace : '';
          })();
          return {
            mobHeader: vis('.acc-mob-header'),
            deskToolbarHidden: !vis('.acc-desk-toolbar'),
            wsStripHidden: !vis('.ws-link-strip'),
            mobTabs: vis('.acc-mob-tabs'),
            mobTabCount: document.querySelectorAll('.acc-mob-tabs .acc-mtab').length,
            kpiCols,
            tomanWrap,
            hasTodayTasks: Boolean(document.querySelector('#acc-today-tasks-panel')),
            minHeaderBtnH: Math.min(
              h('#acc-mob-prev-m'),
              h('#acc-mob-next-m'),
              h('#acc-mob-filter-btn'),
              h('#acc-mob-more-menu')
            ),
          };
        });
        assert.equal(accShell.mobHeader, true);
        assert.equal(accShell.deskToolbarHidden, true);
        assert.equal(accShell.wsStripHidden, true);
        assert.equal(accShell.mobTabs, true);
        assert.equal(accShell.mobTabCount, 5);
        assert.equal(accShell.kpiCols, 2, `Expected 2-column KPI grid on mobile, got ${accShell.kpiCols}`);
        assert.equal(accShell.tomanWrap, 'nowrap', 'Toman amounts must never wrap across lines');
        assert.equal(accShell.hasTodayTasks, true, 'Summary tab must display Today tasks panel');
        assert.ok(accShell.minHeaderBtnH >= 44, `Accounting header touch target ${accShell.minHeaderBtnH} < 44px`);

        // Tap KPI to toggle short/full number
        const firstKpi = page.locator('.acc-kpi-tap').first();
        if (await firstKpi.count()) {
          await firstKpi.click();
          const hasFull = await firstKpi.evaluate((el) => el.classList.contains('is-full-amt'));
          assert.equal(hasFull, true);
        }

        // Open filter bottom-sheet & overflow bottom-sheet
        await page.click('#acc-mob-filter-btn');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet #acc-flt-sheet-form', { timeout: 5000 });
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });

        await page.click('#acc-mob-more-menu');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet .acc-overflow-list', { timeout: 5000 });
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });

        const checkNoRawTables = async (label) => {
          const visibleTables = await page.evaluate(() =>
            Array.from(document.querySelectorAll('#acc-tab-body table')).filter((tbl) => {
              const st = getComputedStyle(tbl);
              const wrap = tbl.closest('.acc-desk-table');
              const wrapHidden = wrap ? getComputedStyle(wrap).display === 'none' : false;
              return st.display !== 'none' && !wrapHidden && tbl.getBoundingClientRect().height > 0;
            }).length
          );
          assert.equal(visibleTables, 0, `Accounting mobile tab "${label}" must render cards instead of raw <table>`);
        };

        // Sales tab: orders & receivables
        await page.click('.acc-mob-tabs [data-acc-mob-tab="sales"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'accounting:sales:orders');
        await checkNoRawTables('sales:orders');

        await page.click('[data-acc-inner-tab="receivables"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'accounting:sales:receivables');
        const recKpi = page.locator('#acc-tab-body .acc-kpi-tap').first();
        if (await recKpi.count()) {
          await recKpi.click();
          assert.equal(await recKpi.evaluate((el) => el.classList.contains('is-full-amt')), true);
        }

        // Suppliers simplified tab
        await page.click('.acc-mob-tabs [data-acc-mob-tab="suppliers"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'accounting:suppliers');
        await checkNoRawTables('suppliers');

        // Money tab: bank & expenses
        await page.click('.acc-mob-tabs [data-acc-mob-tab="money"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'accounting:money:bank');
        await checkNoRawTables('money:bank');

        await page.click('#chq-add-btn');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet #chq-form', { timeout: 5000 });
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });

        await page.click('#acc-move-btn');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet #move-form', { timeout: 5000 });
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });

        await page.click('[data-acc-inner-tab="expenses"]');
        await page.waitForSelector('#exp-add-btn', { timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'accounting:money:expenses');
        await page.click('#exp-add-btn');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet #exp-new-form', { timeout: 5000 });
        await page.click('#dialog-close-btn');
        await page.waitForFunction(() => !document.querySelector('#app-dialog')?.open, { timeout: 5000 });

        // More tab: reports, ledger, settings
        await page.click('.acc-mob-tabs [data-acc-mob-tab="more"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'accounting:more:reports');
        await checkNoRawTables('more:reports');
        for (const selId of ['#rep-comm-sort', '#rep-grp-sort', '#rep-ltv-sort']) {
          assert.equal(await page.locator(selId).count(), 1, `Missing sort control ${selId} in reports tab`);
        }

        for (const sub of ['ledger', 'settings']) {
          await page.click(`[data-acc-inner-tab="${sub}"]`);
          await page.waitForTimeout(120);
          await assertNoHorizontalOverflow(page, `accounting:more:${sub}`);
          await checkNoRawTables(`more:${sub}`);
        }
      });

      await t.test('4) CRM, Customers, Orders, Packing, Parcels & all remaining routes on 360px: streamlined controls, >=44px targets, Back button closes panels first & 0 overflow', async () => {
        // CRM: 1 primary button (>=44px), kebab (closes on Back!), 4-tab bar + More, queue content visible on screen 1
        await navMobileRoute(page, 'crm');
        await assertNoHorizontalOverflow(page, 'crm:calls');
        const crmMetrics = await page.evaluate(() => ({
          newCallH: Math.round(document.querySelector('#crm-new-call-btn')?.getBoundingClientRect().height || 0),
          kebabH: Math.round(document.querySelector('#crm-kebab-btn')?.getBoundingClientRect().height || 0),
          tabCount: document.querySelectorAll('.mob-subtabs-4 .mob-stab').length,
          bodyTop: Math.round(document.querySelector('#crm-tab-body')?.getBoundingClientRect().top || 9999),
          queueDropdownVisible: Boolean(
            document.querySelector('#crm-queue-select') &&
              getComputedStyle(document.querySelector('#crm-queue-select')).display !== 'none'
          ),
        }));
        assert.ok(crmMetrics.newCallH >= 44, `CRM primary button height ${crmMetrics.newCallH} < 44px`);
        assert.ok(crmMetrics.kebabH >= 44, `CRM kebab height ${crmMetrics.kebabH} < 44px`);
        assert.equal(crmMetrics.tabCount, 4);
        assert.equal(crmMetrics.queueDropdownVisible, true, 'CRM mobile queue dropdown (#crm-queue-select) must be visible');
        assert.ok(crmMetrics.bodyTop < 600, `CRM content should be visible on first screen (top=${crmMetrics.bodyTop})`);

        // Switching CRM queue bucket via dropdown works cleanly
        await page.selectOption('#crm-queue-select', 'reminder');
        await page.waitForTimeout(100);
        await assertNoHorizontalOverflow(page, 'crm:calls:reminder');

        await page.click('#crm-kebab-btn');
        assert.equal(await page.locator('#crm-kebab-menu.is-open').isVisible(), true);
        // Phone Back closes open kebab FIRST without leaving CRM page
        await page.goBack();
        await page.waitForTimeout(100);
        assert.equal(await page.locator('#crm-kebab-menu.is-open').count(), 0, 'Back button must close open CRM kebab first');
        assert.equal(await page.locator('#crm-new-call-btn').isVisible(), true, 'Must remain on CRM after closing kebab via Back');

        await page.click('#crm-mob-more-tabs');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet [data-crm-mpick="tastes"]', { timeout: 5000 });
        await page.click('#app-dialog [data-crm-mpick="tastes"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'crm:tastes');

        // Customers: 1 primary button + kebab, mobile dropdowns for queue jump & segments, 4-tab bar + More
        await navMobileRoute(page, 'customers');
        await assertNoHorizontalOverflow(page, 'customers:list');
        const cusMetrics = await page.evaluate(() => ({
          addBtnH: Math.round(document.querySelector('#cus-add-contact')?.getBoundingClientRect().height || 0),
          kebabH: Math.round(document.querySelector('#cus-kebab-btn')?.getBoundingClientRect().height || 0),
          fltH: Math.round(document.querySelector('#cus-flt-toggle')?.getBoundingClientRect().height || 0),
          listTop: Math.round(document.querySelector('#cus-list-container')?.getBoundingClientRect().top || 9999),
          segDropdownVisible: Boolean(
            document.querySelector('#cus-seg-select') &&
              getComputedStyle(document.querySelector('#cus-seg-select')).display !== 'none'
          ),
        }));
        assert.ok(cusMetrics.addBtnH >= 44, `Customers primary button height ${cusMetrics.addBtnH} < 44px`);
        assert.ok(cusMetrics.kebabH >= 44, `Customers kebab height ${cusMetrics.kebabH} < 44px`);
        assert.ok(cusMetrics.fltH >= 44, `Customers filter toggle height ${cusMetrics.fltH} < 44px`);
        assert.equal(cusMetrics.segDropdownVisible, true, 'Customers segment dropdown (#cus-seg-select) must be visible on mobile');
        assert.ok(cusMetrics.listTop < 740, `Customers cards must be visible on first screen (top=${cusMetrics.listTop})`);

        await page.click('#cus-kebab-btn');
        assert.equal(await page.locator('#cus-kebab-menu.is-open').isVisible(), true);
        await page.goBack();
        await page.waitForTimeout(100);
        assert.equal(await page.locator('#cus-kebab-menu.is-open').count(), 0, 'Back must close Customers kebab first');

        await page.click('#cus-mob-more-tabs');
        await page.waitForSelector('#app-dialog[open].dialog-bottom-sheet [data-cus-mpick="report"]', { timeout: 5000 });
        await page.click('#app-dialog [data-cus-mpick="report"]');
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'customers:report');

        // Orders: 1 primary button (>=44px), mobile status & date dropdowns, kebab opens more-grid & Back closes it first
        await navMobileRoute(page, 'orders');
        await assertNoHorizontalOverflow(page, 'orders');
        const ordMetrics = await page.evaluate(() => ({
          manualH: Math.round(document.querySelector('#manualb')?.getBoundingClientRect().height || 0),
          moreH: Math.round(document.querySelector('#ord-more-btn')?.getBoundingClientRect().height || 0),
          listTop: Math.round(document.querySelector('#ord-list-area')?.getBoundingClientRect().top || 9999),
          wfDropdownVisible: Boolean(
            document.querySelector('#ord-mob-wf-select') &&
              getComputedStyle(document.querySelector('#ord-mob-wf-select')).display !== 'none'
          ),
          dateDropdownVisible: Boolean(
            document.querySelector('#ord-mob-date-select') &&
              getComputedStyle(document.querySelector('#ord-mob-date-select')).display !== 'none'
          ),
        }));
        assert.ok(ordMetrics.manualH >= 44, `Orders primary button height ${ordMetrics.manualH} < 44px`);
        assert.ok(ordMetrics.moreH >= 44, `Orders more button height ${ordMetrics.moreH} < 44px`);
        assert.equal(ordMetrics.wfDropdownVisible, true, 'Orders workflow status dropdown must be visible on mobile');
        assert.equal(ordMetrics.dateDropdownVisible, true, 'Orders date range dropdown must be visible on mobile');
        assert.ok(ordMetrics.listTop < 700, `Orders list must be visible on first screen (top=${ordMetrics.listTop})`);
        assert.equal(await page.locator('#ord-import-xlsx-btn').isVisible(), false);
        await page.click('#ord-more-btn');
        await page.waitForSelector('.ord-more-grid #ord-mob-import-xlsx', { timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'orders:more-grid');
        // Back closes open Orders more-grid first
        await page.goBack();
        await page.waitForTimeout(120);
        assert.equal(await page.locator('.ord-more-grid').count(), 0, 'Back must close open Orders more-grid first');
        // Second Back navigates to previous route (customers)
        await page.goBack();
        await page.waitForFunction(
          () => document.querySelector('.nav-item[data-route="customers"].active') !== null,
          { timeout: 6000 }
        );

        // Packing: 1 primary button (scan >=44px), kebab menu, 3 status tabs
        await navMobileRoute(page, 'packing');
        await assertNoHorizontalOverflow(page, 'packing');
        const pkMetrics = await page.evaluate(() => ({
          scanH: Math.round(document.querySelector('#pk-scan-btn')?.getBoundingClientRect().height || 0),
          kebabH: Math.round(document.querySelector('#pk-kebab-btn')?.getBoundingClientRect().height || 0),
        }));
        assert.ok(pkMetrics.scanH >= 44, `Packing primary button height ${pkMetrics.scanH} < 44px`);
        assert.ok(pkMetrics.kebabH >= 44, `Packing kebab height ${pkMetrics.kebabH} < 44px`);
        await page.click('#pk-kebab-btn');
        assert.equal(await page.locator('#pk-kebab-menu.is-open').isVisible(), true);
        await page.goBack();
        await page.waitForTimeout(100);
        assert.equal(await page.locator('#pk-kebab-menu.is-open').count(), 0);

        // Parcels: 1 primary button + kebab + compact 3-col KPIs
        await navMobileRoute(page, 'parcels');
        await assertNoHorizontalOverflow(page, 'parcels');
        const prcMetrics = await page.evaluate(() => ({
          importH: Math.round(document.querySelector('#prc-import-btn')?.getBoundingClientRect().height || 0),
          kebabH: Math.round(document.querySelector('#prc-kebab-btn')?.getBoundingClientRect().height || 0),
          kpiCols: (() => {
            const el = document.querySelector('.mob-kpi-3');
            return el ? getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length : 0;
          })(),
        }));
        assert.ok(prcMetrics.importH >= 44, `Parcels primary button height ${prcMetrics.importH} < 44px`);
        assert.ok(prcMetrics.kebabH >= 44, `Parcels kebab height ${prcMetrics.kebabH} < 44px`);
        assert.equal(prcMetrics.kpiCols, 3, 'Parcels top KPIs must sit in 1 compact 3-column row on mobile');
        await page.click('#prc-kebab-btn');
        assert.equal(await page.locator('#prc-kebab-menu.is-open').isVisible(), true);
        await page.goBack();
        await page.waitForTimeout(100);
        assert.equal(await page.locator('#prc-kebab-menu.is-open').count(), 0);

        // Remaining routes (Today, Analytics, DataBackup, Tools)
        for (const r of ['today', 'analytics', 'data', 'tools']) {
          await navMobileRoute(page, r);
          await page.waitForTimeout(120);
          await assertNoHorizontalOverflow(page, r);
        }
      });

      await t.test('5) Viewer RBAC on 360px hides quick-create shortcuts, chat cards, and restricted More destinations', async () => {
        const viewerCtx = await browser.newContext({
          viewport: { width: 360, height: 780 },
          hasTouch: true,
          isMobile: true,
        });
        const vPage = await viewerCtx.newPage();
        vPage.on('pageerror', (err) => pageErrors.push(err.message));

        await loginAs(vPage, baseUrl, 'viewer');
        assert.equal(await vPage.locator('[data-today-act="new-order"]').count(), 0, 'Viewer must NOT see new-order shortcut');
        assert.equal(await vPage.locator('#today-open-support-chat').count(), 0, 'Viewer must NOT see support chat card');
        assert.equal(await vPage.locator('#today-open-team-chat').count(), 0, 'Viewer must NOT see team chat card');

        await openMoreSheet(vPage);
        for (const forbidden of ['accounting', 'customers', 'data', 'tools']) {
          assert.equal(
            await vPage.locator(`#app-dialog [data-more-go="${forbidden}"]`).count(),
            0,
            `Viewer More sheet must not contain "${forbidden}"`
          );
        }
        await viewerCtx.close();
      });

      assert.deepEqual(pageErrors, [], `Unexpected page errors on mobile 360px: ${pageErrors.join(' | ')}`);
      await context.close();
    } finally {
      if (browser) await browser.close().catch(() => {});
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
);
