/**
 * Phase 1 Visual Polish Verification (CSS/Structural + Playwright 360/390/412 Light & Dark)
 * Covers Section 7 items 1-7 & 9-11 of 00-معماری-منو-و-دسترسی.md
 * (Item 8 tiers.js naming intentionally preserved unchanged).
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

function extractCssRule(css, selector) {
  const idx = css.indexOf(`${selector} {`);
  assert.notEqual(idx, -1, `Missing CSS rule "${selector}"`);
  const end = css.indexOf('}', idx);
  return css.slice(idx, end + 1);
}

test('Phase 1 CSS & structural invariants: no absolute card actions, min-width:0, overflow:hidden + ::before, slim edge widget, scroll-fade & kebab moves', () => {
  const componentsCss = fs.readFileSync('web/styles/components.css', 'utf8');
  const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
  const indexHtml = fs.readFileSync('web/index.html', 'utf8');
  const appJs = fs.readFileSync('web/src/app.js', 'utf8');
  const widgetJs = fs.readFileSync('web/src/modules/floatingWidget.js', 'utf8');
  const crmJs = fs.readFileSync('web/src/modules/crm.js', 'utf8');
  const customersJs = fs.readFileSync('web/src/modules/customers.js', 'utf8');
  const tiersJs = fs.readFileSync('web/src/core/tiers.js', 'utf8');

  // Item 2: Order card footer stacked rows, min-width: 0, no position: absolute on action buttons
  const ocCompactRule = extractCssRule(componentsCss, '.oc-compact');
  const ocFootRowRule = extractCssRule(componentsCss, '.oc-foot-row');
  const ocFootActsRule = extractCssRule(componentsCss, '.oc-foot-acts');
  const orderCardRule = extractCssRule(componentsCss, '.order-card');
  const orderActionsRule = extractCssRule(componentsCss, '.order-actions');

  assert.match(ocCompactRule, /min-width:\s*0/);
  assert.match(ocCompactRule, /overflow:\s*hidden/);
  assert.match(orderCardRule, /min-width:\s*0/);
  assert.match(orderCardRule, /overflow:\s*hidden/);
  assert.match(ocFootRowRule, /flex-direction:\s*column/);
  assert.match(ocFootRowRule, /min-width:\s*0/);
  assert.match(ocFootActsRule, /position:\s*static/);
  assert.equal(/position:\s*absolute/.test(ocFootActsRule), false, '.oc-foot-acts must not use position:absolute');
  assert.match(orderActionsRule, /position:\s*static/);
  assert.equal(/position:\s*absolute/.test(orderActionsRule), false, '.order-actions must not use position:absolute');

  // Item 3: Colored edge stripe uses ::before inside overflow:hidden (not curved border-inline-start bleed)
  for (const sel of ['.oc-compact', '.u-card', '.kpi-card', '.rem-due-card']) {
    const rule = extractCssRule(componentsCss, sel);
    assert.match(rule, /overflow:\s*hidden/, `${sel} must set overflow:hidden`);
    assert.ok(componentsCss.includes(`${sel}::before`), `${sel}::before stripe missing`);
  }

  // Item 1: Slim floating edge widget (<=14px resting width), badge inside tab, safe edge gutter
  const hcDialRule = extractCssRule(componentsCss, '.hc-dial');
  const hcEdgeBadgeRule = extractCssRule(componentsCss, '.hc-dial.is-edge .hc-dbd');
  assert.match(hcDialRule, /z-index:\s*62/);
  assert.match(hcEdgeBadgeRule, /position:\s*static/);
  assert.match(widgetJs, /const w = cfg\.shape === 'edge' \? \(isOpen \? 32 : 14\) : cfg\.size;/);
  assert.ok(widgetJs.includes('syncBodyEdgeClasses'));
  assert.ok(layoutCss.includes('body.hc-edge-right .main-content'));
  assert.ok(layoutCss.includes('body.hc-edge-left .main-content'));

  // Item 4, 5, 6, 7, 10: Short placeholders, kebab moves, scroll-fade, Club mobile cards
  assert.ok(crmJs.includes('placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"'));
  assert.ok(customersJs.includes('placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"'));
  assert.match(componentsCss, /input\[type="search"\]\.input[\s\S]*text-overflow:\s*ellipsis/);
  assert.ok(crmJs.includes('id="crm-kebab-menu"'));
  const kebabStart = crmJs.indexOf('id="crm-kebab-menu"');
  const kebabEnd = crmJs.indexOf('</div>', kebabStart);
  const kebabHtml = crmJs.slice(kebabStart, kebabEnd);
  assert.ok(kebabHtml.includes('id="crm-exp-18"'), '#crm-exp-18 must live inside #crm-kebab-menu');
  assert.ok(kebabHtml.includes('id="crm-dl-tpl18"'), '#crm-dl-tpl18 must live inside #crm-kebab-menu');
  assert.ok(componentsCss.includes('.scroll-fade-wrap::after'));
  assert.ok(componentsCss.includes('.scroll-fade-x'));
  assert.ok(customersJs.includes('id="cus-club-mobile-container"'));
  assert.ok(componentsCss.includes('.club-mobile-cards'));
  assert.ok(componentsCss.includes('.club-tier-kpis'));

  // Item 9 & 11: Local mode banner + today-only badge counting
  assert.ok(indexHtml.includes('id="local-mode-banner"'));
  assert.ok(layoutCss.includes('.local-mode-banner'));
  assert.ok(appJs.includes("document.getElementById('local-mode-banner')") || appJs.includes("$('local-mode-banner')"));
  assert.ok(appJs.includes('pbx_missed') && appJs.includes('telefonchy_in'));

  // Item 8: tiers.js levels (none 0-24, VIP 25-49, Pro 50-100, Gold 101+)
  assert.ok(tiersJs.includes("id: 'none'"));
  assert.ok(tiersJs.includes("id: 'VIP'"));
  assert.ok(tiersJs.includes("id: 'Pro'"));
  assert.ok(tiersJs.includes("id: 'Gold'"));

  // v8.0 Android Logo + Removed Duplicate TopBar + Customizable 3D Theme CSP Invariants
  const emperorAppKt = fs.readFileSync('app/src/main/java/com/example/ui/EmperorApp.kt', 'utf8');
  const emperorWebViewKt = fs.readFileSync('app/src/main/java/com/example/ui/EmperorWebView.kt', 'utf8');
  const launcherFgXml = fs.readFileSync('app/src/main/res/drawable/ic_launcher_foreground.xml', 'utf8');
  const appearanceModalJs = fs.readFileSync('web/src/ui/appearanceModal.js', 'utf8');
  assert.equal(emperorAppKt.includes('EmperorTopBar'), false, 'Duplicate EmperorTopBar must be removed from EmperorApp.kt');
  assert.ok(emperorWebViewKt.includes('setTopEdgeColor'), 'EmperorWebView must expose setTopEdgeColor');
  assert.ok(emperorWebViewKt.includes('openServerSettings'), 'EmperorWebView must expose openServerSettings');
  assert.ok(launcherFgXml.includes('@drawable/emperor_panel_logo'), 'Launcher foreground must use emperor_panel_logo');
  assert.ok(fs.existsSync('app/src/main/res/drawable/emperor_panel_logo.png'), 'emperor_panel_logo.png drawable missing');
  assert.equal(/style\s*=\s*["']/.test(appearanceModalJs), false, 'appearanceModal.js must not emit CSP-violating inline style="..." attributes');
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed (run: npm install && npx playwright-core install chromium)'
  : !executablePath
    ? 'Chromium binary not found (run: npx playwright-core install chromium)'
    : false;

test(
  'Phase 1 Playwright checks across 360, 390, and 412px (light & dark themes): edge dial <=14px, non-overlapping order buttons, CRM kebab/chips, Club cards & local banner',
  { skip: pwSkipReason, timeout: 120000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-phase1-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const adminCred = { email: 'phase1.admin@example.test', pass: 'Ph1Admin#2026!9' };

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'phase1-visual-test-secret-0123456789abcdef',
        ADMIN_EMAIL: adminCred.email,
        ADMIN_PASSWORD: adminCred.pass,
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

      // Login
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate-email', { state: 'visible', timeout: 15000 });
      await page.fill('#gate-email', adminCred.email);
      await page.fill('#gate-pass', adminCred.pass);
      await page.click('#gate-btn');
      await page.waitForFunction(
        () => {
          const g = document.querySelector('#login-gate');
          return (!g || g.hidden || getComputedStyle(g).display === 'none') && Boolean(document.querySelector('#view-root > *'));
        },
        { timeout: 15000 }
      );

      // Seed a realistic order with SnappPay + deposit/remaining so both payment pills and action buttons render
      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('#reg-order-form', { timeout: 6000 });
      await page.click('#reg-cust-card');
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-name', 'مریم سلمانی');
      await page.fill('#reg-phone', '09123456789');
      await page.fill('#reg-city', 'تهران');
      await page.click('#reg-cust-save');
      await page.fill('[data-ln-f="name"][data-idx="0"]', 'پوتین چرم گاوی طبیعی مدل ۱۴۰۵');
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '4500000');
      await page.fill('#reg-paid', '1500000');
      await page.selectOption('#reg-pay-method', 'snappay');
      await page.click('#reg-submit-btn');
      await page.waitForFunction(() => !document.querySelector('#wf-v2-register-page'), { timeout: 6000 });

      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);

        for (const width of [360, 390, 412]) {
          await page.setViewportSize({ width, height: 780 });
          await page.waitForTimeout(80);

          // 1) Floating side widget slim edge width <= 14px + badge stays inside tab
          const dialInfo = await page.evaluate(() => {
            const dial = document.querySelector('.hc-dial');
            const badge = document.querySelector('.hc-dial .hc-dbd');
            const r = dial?.getBoundingClientRect();
            const br = badge && !badge.hidden ? badge.getBoundingClientRect() : null;
            return {
              hasDial: Boolean(dial),
              isEdge: dial?.classList.contains('is-edge'),
              width: r ? Math.round(r.width) : 999,
              bodyRightClass: document.body.classList.contains('hc-edge-right') || document.body.classList.contains('hc-edge-left'),
              badgeInside: !br || (br.left >= r.left - 1 && br.right <= r.right + 1 && br.top >= r.top - 1 && br.bottom <= r.bottom + 1),
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
            };
          });
          assert.equal(dialInfo.hasDial, true, `Missing .hc-dial (${theme}/${width})`);
          if (dialInfo.isEdge) {
            assert.ok(dialInfo.width <= 14, `Edge widget width ${dialInfo.width}px > 14px (${theme}/${width})`);
            assert.equal(dialInfo.bodyRightClass, true, `Body missing hc-edge-* class (${theme}/${width})`);
          }
          assert.equal(dialInfo.badgeInside, true, `Floating badge protrudes outside .hc-dial (${theme}/${width})`);
          assert.ok(dialInfo.scrollW <= dialInfo.innerW + 1, `Horizontal overflow on Today (${theme}/${width}): ${dialInfo.scrollW} > ${dialInfo.innerW}`);

          // 2) Orders card: footer badges & action buttons stacked with zero overlap, zero horizontal overflow
          await page.click('#bottom-nav .bnav-item[data-route="orders"]');
          await page.waitForSelector('#ord-list-area .oc-compact', { timeout: 8000 });
          const ordCardCheck = await page.evaluate(() => {
            const card = document.querySelector('#ord-list-area .oc-compact');
            const badges = card?.querySelector('.oc-foot-badges');
            const acts = card?.querySelector('.oc-foot-acts');
            const cr = card?.getBoundingClientRect();
            const br = badges?.getBoundingClientRect();
            const ar = acts?.getBoundingClientRect();
            return {
              stackedCleanly: Boolean(br && ar && br.bottom <= ar.top + 2),
              actsNotAbsolute: acts ? getComputedStyle(acts).position !== 'absolute' : false,
              actsInsideCard: Boolean(cr && ar && ar.left >= cr.left - 1 && ar.right <= cr.right + 1),
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
            };
          });
          assert.equal(ordCardCheck.actsNotAbsolute, true, `.oc-foot-acts must not be position:absolute (${theme}/${width})`);
          assert.equal(ordCardCheck.stackedCleanly, true, `Order footer badges overlap action buttons (${theme}/${width})`);
          assert.equal(ordCardCheck.actsInsideCard, true, `Order action buttons clip outside card (${theme}/${width})`);
          assert.ok(ordCardCheck.scrollW <= ordCardCheck.innerW + 1, `Horizontal overflow on Orders (${theme}/${width})`);

          // 3) CRM Contacts tab: short placeholder, export buttons inside kebab (not visible directly), 1-row scroll chips
          await page.click('#bottom-nav .bnav-item[data-route="crm"]');
          await page.waitForSelector('[data-mob-ksub="cards"]', { timeout: 6000 });
          await page.click('[data-mob-ksub="cards"]');
          await page.waitForSelector('#crm-cards-search', { timeout: 6000 });
          const crmCheck = await page.evaluate(() => {
            const expVis = Boolean(document.querySelector('#crm-exp-18') && getComputedStyle(document.querySelector('#crm-exp-18')).display !== 'none' && document.querySelector('#crm-exp-18').offsetParent !== null);
            const tplVis = Boolean(document.querySelector('#crm-dl-tpl18') && getComputedStyle(document.querySelector('#crm-dl-tpl18')).display !== 'none' && document.querySelector('#crm-dl-tpl18').offsetParent !== null);
            const chips = Array.from(document.querySelectorAll('#crm-tab-body .mob-scroll-chips .chip'));
            const chipTops = chips.map((c) => Math.round(c.getBoundingClientRect().top));
            const chipSpread = chipTops.length ? Math.max(...chipTops) - Math.min(...chipTops) : 0;
            return {
              placeholder: document.querySelector('#crm-cards-search')?.getAttribute('placeholder') || '',
              expOutsideKebabVisible: expVis,
              tplOutsideKebabVisible: tplVis,
              chipSpread,
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
            };
          });
          assert.equal(crmCheck.placeholder, 'جست‌وجوی نام، شماره، شهر، یادداشت');
          assert.equal(crmCheck.expOutsideKebabVisible, false, `#crm-exp-18 must be hidden inside kebab (${theme}/${width})`);
          assert.equal(crmCheck.tplOutsideKebabVisible, false, `#crm-dl-tpl18 must be hidden inside kebab (${theme}/${width})`);
          assert.ok(crmCheck.chipSpread <= 4, `CRM filter chips wrapped into multiple rows (deltaY=${crmCheck.chipSpread}px, ${theme}/${width})`);
          assert.ok(crmCheck.scrollW <= crmCheck.innerW + 1, `Horizontal overflow on CRM cards (${theme}/${width})`);

          // 4) Customers Club tab: 3 tier KPIs in 1 row, cards instead of wide table, zero overflow
          await page.click('#bnav-more-btn');
          await page.waitForSelector('#app-dialog[open] .old-menu-sheet', { timeout: 5000 });
          await page.evaluate(() => {
            document.querySelectorAll('#app-dialog details.more-group-acc').forEach((d) => { d.open = true; });
          });
          await page.click('#app-dialog [data-more-go="customers"]');
          await page.waitForSelector('#cus-mob-more-tabs', { timeout: 6000 });
          await page.click('#cus-mob-more-tabs');
          await page.waitForSelector('[data-cus-mpick="club"]', { timeout: 6000 });
          await page.click('[data-cus-mpick="club"]');
          await page.waitForSelector('.club-tier-kpis', { timeout: 6000 });
          const clubCheck = await page.evaluate(() => {
            const kpis = Array.from(document.querySelectorAll('.club-tier-kpis .kpi-card'));
            const tops = kpis.map((k) => Math.round(k.getBoundingClientRect().top));
            const mobCardsVis = Boolean(document.querySelector('#cus-club-mobile-container') && getComputedStyle(document.querySelector('#cus-club-mobile-container')).display !== 'none');
            const deskTableVis = Boolean(document.querySelector('.club-desktop-table') && getComputedStyle(document.querySelector('.club-desktop-table')).display !== 'none');
            return {
              kpiCount: kpis.length,
              kpiRowSpread: tops.length ? Math.max(...tops) - Math.min(...tops) : 999,
              mobCardsVis,
              deskTableVis,
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
            };
          });
          assert.equal(clubCheck.kpiCount, 3);
          assert.ok(clubCheck.kpiRowSpread <= 4, `Club 3 tier KPIs wrapped across rows (deltaY=${clubCheck.kpiRowSpread}px, ${theme}/${width})`);
          assert.equal(clubCheck.mobCardsVis, true, `Club mobile rank cards must be visible (${theme}/${width})`);
          assert.equal(clubCheck.deskTableVis, false, `Club wide desktop table must be hidden on mobile (${theme}/${width})`);
          assert.ok(clubCheck.scrollW <= clubCheck.innerW + 1, `Horizontal overflow on Customers Club (${theme}/${width})`);
        }
      }

      // 5) Local mode banner visibility check: hidden when connected, visible when connection status is local
      await page.click('#bottom-nav .bnav-item[data-route="today"]');
      await page.waitForSelector('#local-mode-banner', { state: 'attached', timeout: 5000 });
      assert.equal(await page.evaluate(() => document.getElementById('local-mode-banner')?.hidden), true);

      // 6) v8.0 Customizable Theme Preset + Custom Color + 3D Motion Persistence Check
      await page.click('#bnav-more-btn');
      await page.waitForSelector('#app-dialog[open] .old-menu-sheet', { timeout: 6000 });
      await page.evaluate(() => {
        document.querySelectorAll('#app-dialog details.more-group-acc').forEach((d) => { d.open = true; });
      });
      await page.click('#more-appearance');
      await page.waitForSelector('#app-dialog[open] [data-appearance-panel="1"]', { timeout: 6000 });
      await page.click('[data-theme-preset="navy"]');
      const navyCheck = await page.evaluate(() => ({
        preset: document.documentElement.dataset.themePreset,
        burgundyVar: getComputedStyle(document.documentElement).getPropertyValue('--burgundy').trim().toLowerCase(),
        metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content')?.toLowerCase(),
      }));
      assert.equal(navyCheck.preset, 'navy');
      assert.equal(navyCheck.burgundyVar, '#0f2342');
      assert.equal(navyCheck.metaColor, '#0f2342');

      await page.click('[data-appear-sec="motion"] > summary');
      await page.click('#appearance-motion-3d');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.motion3d), 'off');
      await page.click('#appearance-modal-done');

      // Reload & ensure preset + motion3d persist cleanly without overflow (even on login gate before re-auth)
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => Boolean(document.querySelector('#view-root > *') || document.querySelector('#gate-email')),
        { timeout: 15000 }
      );
      const afterReload = await page.evaluate(() => ({
        preset: document.documentElement.dataset.themePreset,
        motion3d: document.documentElement.dataset.motion3d,
        burgundyVar: getComputedStyle(document.documentElement).getPropertyValue('--burgundy').trim().toLowerCase(),
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      }));
      assert.equal(afterReload.preset, 'navy');
      assert.equal(afterReload.motion3d, 'off');
      assert.equal(afterReload.burgundyVar, '#0f2342');
      assert.ok(afterReload.scrollW <= afterReload.innerW + 1);

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
      await context.close();
    } finally {
      if (browser) await browser.close().catch(() => {});
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
);
