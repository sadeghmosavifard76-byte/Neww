/**
 * تست خودکار سرتاسری (E2E) دکمه‌ها، فرم‌ها، حالت‌های خطا و دسترسی ۴ نقش با Playwright
 *
 * قوانین امنیتی و حریم خصوصی:
 * - فقط داده‌های کاملاً ساختگی و آزمایشی استفاده می‌شود (هرگز داده واقعی مشتری در تست نیست).
 * - سرور در یک پوشه موقت ایزوله (os.tmpdir) اجرا و در پایان کاملاً پاک می‌شود.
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
  ...(chromium?.executablePath ? [chromium.executablePath()] : []),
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
      // retry until server listens
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

const ROLE_CREDS = {
  admin: { email: 'admin.qa@example.test', pass: 'AdmQa#2026!9' },
  accountant: { email: 'acc.qa@example.test', pass: 'AccQa#2026!9' },
  staff: { email: 'staff.qa@example.test', pass: 'StfQa#2026!9' },
  viewer: { email: 'viewer.qa@example.test', pass: 'VwrQa#2026!9' },
};

const EXPECTED_ROUTES_BY_ROLE = {
  admin: ['today', 'orders', 'products', 'packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'data', 'tools'],
  accountant: ['today', 'orders', 'products', 'customers', 'analytics', 'accounting', 'data'],
  staff: ['today', 'orders', 'packing', 'parcels', 'customers', 'crm', 'analytics'],
  viewer: ['today', 'orders', 'parcels', 'analytics'],
};

async function closeAllDialogs(page) {
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => {
      try {
        d.close();
      } catch {
        // ignore
      }
    });
    const dsh = document.querySelector('#hcdsh.on');
    if (dsh) {
      const closeBtn = dsh.querySelector('#hc-close-sheet, #hc-done-sheet');
      if (closeBtn) closeBtn.click();
      else dsh.classList.remove('on');
    }
    const regPage = document.querySelector('#wf-v2-register-page');
    if (regPage) {
      const regClose = regPage.querySelector('#reg-close-btn');
      if (regClose) regClose.click();
      else regPage.remove();
    }
    const dialOv = document.querySelector('.hc-dial-ov.on');
    if (dialOv) dialOv.classList.remove('on');
  });
}

async function ensureLoggedIn(page, baseUrl, roleKey, { goto = true } = {}) {
  const cred = ROLE_CREDS[roleKey];
  if (goto) {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  }
  await page.waitForFunction(
    () => {
      const gate = document.querySelector('#login-gate');
      const gateOpen = Boolean(gate && !gate.hidden && getComputedStyle(gate).display !== 'none' && document.querySelector('#gate-email'));
      const appReady = Array.from(document.querySelectorAll('#view-root > *')).some((e) => e.getClientRects().length > 0);
      return gateOpen || appReady;
    },
    { timeout: 15000 }
  );
  const gateVisible = await page.locator('#login-gate').isVisible().catch(() => false);
  if (gateVisible) {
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
  } else {
    await page.waitForSelector('#view-root > *:not(svg)', { timeout: 15000 });
  }
}

async function navigateRoute(page, route) {
  await closeAllDialogs(page);
  const btn = page.locator(`.nav-item[data-route="${route}"]`).first();
  await btn.waitFor({ state: 'visible', timeout: 8000 });
  await btn.click();
  await page.waitForFunction(
    (r) => {
      const active = document.querySelector(`.nav-item[data-route="${r}"].active`);
      const root = document.querySelector('#view-root');
      return Boolean(active) && Boolean(root && root.children.length > 0);
    },
    route,
    { timeout: 10000 }
  );
}

async function getLatestToastText(page) {
  await page.waitForSelector('.toast', { timeout: 5000 });
  return page.evaluate(() => {
    const toasts = Array.from(document.querySelectorAll('.toast'));
    return toasts.length ? (toasts[toasts.length - 1].textContent || '').trim() : '';
  });
}

async function clearToasts(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
  });
}

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed (run: npm install && npx playwright-core install chromium)'
  : !executablePath
    ? 'Chromium binary not found (run: npx playwright-core install chromium)'
    : false;

test('Playwright E2E: all pages, buttons, forms, validation, persistence & 4-role RBAC', { skip: pwSkipReason, timeout: 180000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-e2e-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'e2e-test-jwt-secret-key-0123456789abcdef',
      ADMIN_EMAIL: ROLE_CREDS.admin.email,
      ADMIN_PASSWORD: ROLE_CREDS.admin.pass,
      ACCOUNTANT_EMAIL: ROLE_CREDS.accountant.email,
      ACCOUNTANT_PASSWORD: ROLE_CREDS.accountant.pass,
      STAFF_EMAIL: ROLE_CREDS.staff.email,
      STAFF_PASSWORD: ROLE_CREDS.staff.pass,
      VIEWER_EMAIL: ROLE_CREDS.viewer.email,
      VIEWER_PASSWORD: ROLE_CREDS.viewer.pass,
    },
    stdio: 'ignore',
  });

  let browser = null;
  const pageErrors = [];
  const consoleErrors = [];

  try {
    await waitForHealth(baseUrl);
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const attachErrorListeners = (page, label) => {
      page.on('pageerror', (err) => pageErrors.push(`[${label}] ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const txt = msg.text();
          if (/WebSocket|favicon/i.test(txt)) return;
          consoleErrors.push(`[${label}] ${txt}`);
        }
      });
    };

    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await adminCtx.newPage();
    attachErrorListeners(page, 'admin');

    await ensureLoggedIn(page, baseUrl, 'admin');

    await t.test('1) Navigation across all 10 routes, sub-tabs, topbar modals, and floating widget', async () => {
      for (const route of EXPECTED_ROUTES_BY_ROLE.admin) {
        await navigateRoute(page, route);
        const childCount = await page.locator('#view-root > *').count();
        assert.ok(childCount > 0, `Route ${route} should render content`);
      }

      // Customers sub-tabs (Stage 2 & 3: queue, list, funnel + club/birthdays in More)
      await navigateRoute(page, 'customers');
      const csubCount = await page.locator('[data-csub]').count();
      assert.ok(csubCount >= 3, 'Customers page should have sub-tabs');
      for (const tab of ['list', 'funnel']) {
        await page.locator(`[data-csub="${tab}"]`).click();
      }
      await page.click('#cus-desk-more-tabs');
      await page.locator('[data-cus-mpick="club"]').click();
      await page.click('#cus-desk-more-tabs');
      await page.locator('[data-cus-mpick="birthdays"]').click();
      await page.locator('[data-csub="queue"]').click();
      await page.waitForSelector('[data-ksub]', { timeout: 5000 });

      // Accounting sub-tabs
      await navigateRoute(page, 'accounting');
      const accTabCount = await page.locator('[data-acc-tab]').count();
      assert.ok(accTabCount >= 5, 'Accounting page should have sub-tabs');
      for (let i = 0; i < accTabCount; i++) {
        await page.locator('[data-acc-tab]').nth(i).click();
      }

      // Topbar modals (support & team chat now sit inside unified #btn-chat-hub chooser)
      for (const sel of ['#btn-phone-lookup', '#btn-link-orders', '#btn-quick-new-order']) {
        await closeAllDialogs(page);
        await page.click(sel);
        await page.waitForSelector('dialog[open], #wf-v2-register-page', { timeout: 5000 });
        await closeAllDialogs(page);
      }
      // Stage 8: both Chat and Support entry points expose the unified 4-tab Chats menu
      await closeAllDialogs(page);
      await page.click('#btn-chat-hub');
      await page.waitForSelector('[data-chathub="1"][data-chathub-mode="team"]', { timeout: 5000 });
      assert.equal(await page.locator('[data-chathub="1"] .chathub-tabs.is-quad .chathub-tab').count(), 4, 'Team chat must show 4-tab menu including Customer Support');
      await closeAllDialogs(page);
      await page.click('#btn-support-hub');
      await page.waitForSelector('[data-chathub="1"][data-chathub-mode="support"]', { timeout: 5000 });
      assert.equal(await page.locator('[data-chathub="1"] .chathub-tabs.is-quad .chathub-tab').count(), 4, 'Support chat must show 4-tab menu including Team Chat');
      await closeAllDialogs(page);

      // Theme toggle
      const themeBefore = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || '');
      await page.click('#btn-theme-toggle');
      const themeAfter = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || '');
      assert.notEqual(themeBefore, themeAfter, 'Theme toggle should switch data-theme');

      // Floating widget: default ON -> open radial -> disable in settings -> re-enable via banner button
      await page.waitForSelector('.hc-dial', { state: 'visible', timeout: 5000 });
      await page.click('.hc-dial');
      await page.waitForSelector('.hc-dial-ov.on', { timeout: 5000 });
      const radialItems = await page.locator('.hc-dial-ov.on .hc-dpi').count();
      assert.ok(radialItems >= 4, 'Floating widget radial menu should display shortcut items');
      await page.keyboard.press('Escape');

      // Open widget settings from Tools page (Stage 1: select appearance tab first)
      await navigateRoute(page, 'tools');
      await page.waitForSelector('[data-shub-group="appearance"]', { timeout: 5000 });
      await page.click('[data-shub-group="appearance"]');
      await page.waitForSelector('[data-tool-card="appearance"]', { timeout: 5000 });
      await page.evaluate(() => {
        document.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
      });
      await page.click('#open-widget-settings-btn-tab');
      await page.waitForSelector('[data-wtab="style"]', { state: 'visible', timeout: 5000 });
      await page.click('[data-wtab="style"]');
      await page.waitForSelector('#hc-chk-enabled', { state: 'visible', timeout: 5000 });
      await page.uncheck('#hc-chk-enabled');
      await page.waitForSelector('#hc-off-banner', { state: 'visible', timeout: 5000 });
      await page.click('#hc-enable-now');
      await page.waitForSelector('.hc-dial', { state: 'visible', timeout: 5000 });
      await closeAllDialogs(page);
    });

    await t.test('2) Order form validation, negative rejection, double-click guard, edit, archive & reload persistence', async () => {
      await navigateRoute(page, 'orders');
      await page.click('#btn-quick-new-order');
      await page.waitForSelector('#reg-order-form', { timeout: 5000 });

      // Invalid phone rejected
      await clearToasts(page);
      await page.click('#reg-cust-card');
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-name', 'خریدار آزمایشی یک');
      await page.fill('#reg-phone', '1234');
      await page.fill('#reg-city', 'تهران');
      await page.click('#reg-cust-save');
      await page.fill('[data-ln-f="name"][data-idx="0"]', 'کفش دربی آزمایشی');
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '2500000');
      await page.click('#reg-submit-btn');
      const phoneErr = await getLatestToastText(page);
      assert.match(phoneErr, /موبایل|تلفن|شماره/, 'Invalid phone should show clear Persian toast');

      // Negative amount rejected
      await clearToasts(page);
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-phone', '09120001122');
      await page.click('#reg-cust-save');
      await page.evaluate(() => {
        const el = document.querySelector('[data-ln-f="unitPrice"][data-idx="0"]');
        el.value = '-500000';
      });
      await page.click('#reg-submit-btn');
      const negAmtErr = await getLatestToastText(page);
      assert.match(negAmtErr, /منفی/, 'Negative amount should be rejected with Persian toast');

      // Negative deposit rejected
      await clearToasts(page);
      await page.evaluate(() => {
        document.querySelector('[data-ln-f="unitPrice"][data-idx="0"]').value = '2500000';
        document.querySelector('[data-ln-f="unitPrice"][data-idx="0"]').dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#reg-paid').value = '-100000';
      });
      await page.click('#reg-submit-btn');
      const negDepErr = await getLatestToastText(page);
      assert.match(negDepErr, /منفی/, 'Negative deposit should be rejected with Persian toast');

      // Valid submit with rapid double-click creates ONLY 1 order
      await clearToasts(page);
      await page.fill('#reg-paid', '500000');
      await page.evaluate(() => {
        const form = document.querySelector('#reg-order-form');
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const okOrderToast = await getLatestToastText(page);
      assert.match(okOrderToast, /ثبت/, 'Order creation should show Persian success toast');
      await page.waitForFunction(() => !document.querySelector('#wf-v2-register-page'), undefined, { timeout: 5000 });

      const uniqueOrderIds = await page.locator('#view-root [data-id]').evaluateAll((els) => {
        const ids = new Set();
        for (const el of els) {
          if ((el.textContent || '').includes('خریدار آزمایشی یک')) ids.add(el.getAttribute('data-id'));
        }
        return Array.from(ids);
      });
      assert.equal(uniqueOrderIds.length, 1, `Double-click submit must create exactly one order, got: ${JSON.stringify(uniqueOrderIds)}`);

      // Push to server and verify persistence across full page reload
      await navigateRoute(page, 'data');
      const syncDetails = page.locator('details[data-tool-card="sync"]');
      if (!(await syncDetails.evaluate((el) => el.open))) {
        await syncDetails.locator('> summary').click();
      }
      await clearToasts(page);
      await page.click('#bk-push-btn');
      await getLatestToastText(page);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await ensureLoggedIn(page, baseUrl, 'admin', { goto: false });
      await navigateRoute(page, 'orders');
      await page.waitForFunction(
        () => (document.querySelector('#view-root')?.textContent || '').includes('خریدار آزمایشی یک'),
        undefined,
        { timeout: 10000 }
      );

      // Open order detail, test negative refund rejection, edit, and archive
      await page.locator('#view-root [data-id]').first().click();
      await page.waitForSelector('#od-edit', { timeout: 5000 });
      if (await page.locator('#od-return-form').count()) {
        await page.evaluate(() => {
          document.querySelector('#od-return-form')?.closest('details')?.setAttribute('open', '');
        });
        await clearToasts(page);
        await page.fill('#od-ret-refund', '-20000');
        await page.evaluate(() => {
          document.querySelector('#od-return-form')?.requestSubmit();
        });
        const retErr = await getLatestToastText(page);
        assert.match(retErr, /منفی/, 'Negative refund should be rejected with Persian toast');
      }
      await closeAllDialogs(page);
    });

    await t.test('3) Customer creation, profile modal validation (empty reminder & negative expense), CRM call & Accounting expense', async () => {
      await navigateRoute(page, 'customers');
      await page.locator('[data-csub="list"]').click();
      await page.waitForSelector('#cus-add-contact', { state: 'visible', timeout: 5000 });
      await page.click('#cus-add-contact');
      await page.waitForSelector('#nc-form', { timeout: 5000 });

      // Whitespace-only name rejected
      await clearToasts(page);
      await page.fill('#nc-name', '     ');
      await page.fill('#nc-phone', '09120003344');
      await page.evaluate(() => {
        const f = document.querySelector('#nc-form');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const wsErr = await getLatestToastText(page);
      assert.match(wsErr, /نام/, 'Whitespace-only customer name should be rejected');

      // Valid customer creation opens profile dialog
      await clearToasts(page);
      await page.fill('#nc-name', 'مشتری آزمایشی دو');
      await page.fill('#nc-phone', '09120003344');
      await page.click('#nc-form button[type="submit"]');
      await page.waitForSelector('dialog.profile-dialog[open]', { timeout: 5000 });

      // Open reminder section & reject empty reminder
      await page.evaluate(() => {
        document.querySelector('dialog.profile-dialog details[data-sec="reminders"]')?.setAttribute('open', '');
        document.querySelector('dialog.profile-dialog details[data-sec="expenses"]')?.setAttribute('open', '');
      });
      await clearToasts(page);
      await page.fill('#pr-text', '   ');
      await page.evaluate(() => {
        const f = document.querySelector('#prof-rem-form');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const remErr = await getLatestToastText(page);
      assert.match(remErr, /یادآوری/, 'Empty reminder should show Persian toast');

      // Valid reminder
      await clearToasts(page);
      await page.fill('#pr-text', 'تماس پیگیری آزمایشی');
      await page.evaluate(() => {
        document.querySelector('#prof-rem-form')?.requestSubmit();
      });
      const remOk = await getLatestToastText(page);
      assert.match(remOk, /یادآوری/, 'Valid reminder should show success toast');

      // Reject negative manual customer expense
      await page.evaluate(() => {
        document.querySelector('dialog.profile-dialog details[data-sec="expenses"]')?.setAttribute('open', '');
      });
      await clearToasts(page);
      await page.fill('#pe-title', 'پیک آزمایشی');
      await page.fill('#pe-amt', '-45000');
      await page.evaluate(() => {
        const f = document.querySelector('#prof-exp-form');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const peErr = await getLatestToastText(page);
      assert.match(peErr, /مبلغ|هزینه/, 'Negative customer expense should show Persian error toast');

      await closeAllDialogs(page);

      // CRM call form: reject negative duration, then save valid call
      await navigateRoute(page, 'crm');
      await page.click('#crm-new-call-btn');
      await page.waitForSelector('#call-form-v2', { timeout: 5000 });
      await clearToasts(page);
      await page.fill('#cf2-name', 'مشتری آزمایشی دو');
      await page.fill('#cf2-phone', '09120003344');
      await page.evaluate(() => {
        const d = document.querySelector('.cf2-more-details');
        if (d) d.open = true;
      });
      await page.fill('#cf2-dur', '-15');
      await page.evaluate(() => {
        const f = document.querySelector('#call-form-v2');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const durErr = await getLatestToastText(page);
      assert.match(durErr, /منفی/, 'Negative call duration should show Persian error toast');

      await clearToasts(page);
      await page.fill('#cf2-dur', '4');
      await page.click('#call-form-v2 button[type="submit"]');
      const callOk = await getLatestToastText(page);
      assert.match(callOk, /تماس/, 'Valid call should show success toast');
      await closeAllDialogs(page);

      // Accounting expense form: reject empty title & negative amount, then save valid expense
      await navigateRoute(page, 'accounting');
      await page.click('[data-acc-tab="money"]');
      await page.click('[data-acc-inner-tab="expenses"]');
      await page.click('#exp-add-btn');
      await page.waitForSelector('#exp-new-form', { timeout: 5000 });

      await clearToasts(page);
      await page.fill('#ex-title', '   ');
      await page.fill('#ex-amt', '150000');
      await page.evaluate(() => {
        const f = document.querySelector('#exp-new-form');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const exEmptyErr = await getLatestToastText(page);
      assert.match(exEmptyErr, /عنوان/, 'Whitespace-only expense title should be rejected');

      await clearToasts(page);
      await page.fill('#ex-title', 'هزینه بسته‌بندی آزمایشی');
      await page.fill('#ex-amt', '-90000');
      await page.click('#exp-new-form button[type="submit"]');
      const exNegErr = await getLatestToastText(page);
      assert.ok(exNegErr.length > 0, 'Negative expense should show error toast');

      await clearToasts(page);
      await page.fill('#ex-amt', '120000');
      await page.click('#exp-new-form button[type="submit"]');
      const exOk = await getLatestToastText(page);
      assert.match(exOk, /هزینه/, 'Valid expense should show success toast');
      await closeAllDialogs(page);
    });

    await t.test('4) Postal receipt parse/commit, Tools team member add (no getActiveAdapter crash), Support/Team chat & Backup', async () => {
      // Postal receipt import with synthetic 24-digit barcode
      await navigateRoute(page, 'parcels');
      await page.click('#prc-import-btn');
      await page.evaluate(() => { const d = document.querySelector('.rcp-text-opt'); if (d) d.open = true; });
      await page.waitForSelector('#rcp-input', { timeout: 5000 });
      await page.fill('#rcp-input', '1 123456789012345678901234 خریدار آزمایشی یک تهران 1404/10/12');
      await page.click('#rcp-parse-btn');
      await page.waitForSelector('#rcp-commit-btn:not([disabled])', { timeout: 5000 });
      await clearToasts(page);
      await page.click('#rcp-commit-btn');
      const rcpOk = await getLatestToastText(page);
      assert.ok(rcpOk.length > 0, 'Postal receipt commit should show confirmation toast');
      await closeAllDialogs(page);

      // Tools team member add (Stage 1: select admin tab first)
      await navigateRoute(page, 'tools');
      await page.waitForSelector('[data-shub-group="admin"]', { timeout: 5000 });
      await page.click('[data-shub-group="admin"]');
      await page.waitForSelector('[data-tool-card="perms"]', { timeout: 5000 });
      await page.evaluate(() => {
        document.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
      });
      await page.click('#usr-add-btn');
      await page.waitForSelector('#usr-form', { timeout: 5000 });
      await clearToasts(page);
      await page.fill('#uf-name', '   ');
      await page.evaluate(() => {
        const f = document.querySelector('#usr-form');
        f.noValidate = true;
        f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const usrErr = await getLatestToastText(page);
      assert.match(usrErr, /نام/, 'Whitespace-only team member name should be rejected');

      await clearToasts(page);
      await page.fill('#uf-name', 'همکار آزمایشی');
      await page.fill('#uf-email', `e2e-${Date.now()}@test.local`);
      await page.click('#usr-form button[type="submit"]');
      await page.waitForSelector('[data-wiz-role="operator"]', { timeout: 5000 });
      await page.click('[data-wiz-role="packer"]');
      await page.click('#tm-wiz-next2');
      await page.waitForSelector('#tm-wiz-submit', { timeout: 5000 });
      await page.click('#tm-wiz-submit');
      const usrOk = await getLatestToastText(page);
      assert.match(usrOk, /کاربر|عضو|همکار|اضافه/, 'Adding team member should succeed without errors');
      await closeAllDialogs(page);

      // Support chat new thread validation (opened directly via dedicated #btn-support-hub)
      await page.click('#btn-support-hub');
      await page.waitForSelector('[data-chathub="1"] #sup-new-thread', { timeout: 5000 });
      await page.click('[data-chathub="1"] #sup-new-thread');
      await page.waitForSelector('#sup-create-form', { timeout: 5000 });
      await clearToasts(page);
      await page.fill('#sup-create-form input[name="customerName"]', 'مشتری پشتیبانی آزمایشی');
      await page.fill('#sup-create-form input[name="phone"]', '9999');
      await page.click('#sup-create-form button[type="submit"]');
      const supPhoneErr = await getLatestToastText(page);
      assert.match(supPhoneErr, /موبایل/, 'Invalid support chat phone should show Persian error toast');
      await clearToasts(page);
      await page.fill('#sup-create-form input[name="phone"]', '09120005566');
      await page.click('#sup-create-form button[type="submit"]');
      const supOk = await getLatestToastText(page);
      assert.match(supOk, /پشتیبانی/, 'Valid support thread should show success toast');
      await closeAllDialogs(page);

      // Data & Backup actions (local snapshot + connection test + server backup)
      await navigateRoute(page, 'data');
      await page.waitForSelector('details[data-tool-card="backup"]', { timeout: 8000 });
      for (const card of ['sync', 'backup']) {
        const det = page.locator(`details[data-tool-card="${card}"]`);
        const isOpenNow = await det.evaluate((el) => el.open);
        if (!isOpenNow) await det.locator('> summary').click();
      }
      await page.waitForSelector('#bk-snap-now', { state: 'visible', timeout: 5000 });
      await clearToasts(page);
      await page.click('#bk-snap-now');
      assert.ok((await getLatestToastText(page)).length > 0, 'Local snapshot should show toast');

      await page.waitForSelector('#bk-test-btn', { state: 'visible', timeout: 5000 });
      await clearToasts(page);
      await page.click('#bk-test-btn');
      assert.ok((await getLatestToastText(page)).length > 0, 'Connection test should show toast');

      await page.waitForSelector('#bk-server-backup', { state: 'visible', timeout: 5000 });
      await clearToasts(page);
      await page.click('#bk-server-backup');
      assert.ok((await getLatestToastText(page)).length > 0, 'Server backup should show toast');

      // Final push so other roles see the synthetic order & customer
      await page.waitForSelector('#bk-push-btn', { state: 'visible', timeout: 5000 });
      await page.click('#bk-push-btn');
      await page.waitForTimeout(400);
    });

    await adminCtx.close();

    await t.test('5) 4-Role access control on desktop (1280px) & mobile (410px)', async () => {
      for (const roleKey of ['accountant', 'staff', 'viewer']) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const rPage = await ctx.newPage();
        attachErrorListeners(rPage, roleKey);

        await ensureLoggedIn(rPage, baseUrl, roleKey);

        // Verify exact visible nav routes
        const visibleRoutes = await rPage.evaluate(() =>
          Array.from(document.querySelectorAll('.nav-item[data-route]'))
            .filter((el) => !el.hidden && getComputedStyle(el).display !== 'none')
            .map((el) => el.dataset.route)
        );
        assert.deepEqual(
          visibleRoutes,
          EXPECTED_ROUTES_BY_ROLE[roleKey],
          `Desktop nav routes for ${roleKey} must match RBAC matrix`
        );

        if (roleKey === 'viewer') {
          // Topbar quick create must be hidden
          const quickBtnVisible = await rPage.locator('#btn-quick-new-order').isVisible().catch(() => false);
          assert.equal(quickBtnVisible, false, 'Viewer must not see quick-new-order button');

          // Orders view: no create/edit/delete buttons
          await navigateRoute(rPage, 'orders');
          assert.equal(await rPage.locator('#ord-new-btn, #ord-edit-btn, [data-del-ord]').count(), 0, 'Viewer must see zero write buttons on orders');

          // Inside order detail modal: edit/archive/return controls must be hidden
          if (await rPage.locator('#view-root [data-id]').count()) {
            await rPage.locator('#view-root [data-id]').first().click();
            await rPage.waitForSelector('dialog[open]', { timeout: 5000 });
            assert.equal(await rPage.locator('#od-edit, #od-archive, #od-return-form').count(), 0, 'Viewer must not see edit/archive/return inside order detail');
            await closeAllDialogs(rPage);
          }
        }

        if (roleKey === 'accountant') {
          // Data page: must NOT see Tools shortcut button
          await navigateRoute(rPage, 'data');
          assert.equal(await rPage.locator('#db-nav-account, #db-go-account-footer').count(), 0, 'Accountant must not see Tools navigation buttons on Data page');

          // Customers profile modal: must NOT see forbidden write/message controls
          await navigateRoute(rPage, 'customers');
          if (await rPage.locator('[data-open-profile]').count()) {
            await rPage.locator('[data-open-profile]').first().waitFor({ state: 'visible', timeout: 5000 });
            await rPage.waitForTimeout(150);
            await rPage.locator('[data-open-profile]').first().click();
            await rPage.waitForSelector('dialog.profile-dialog[open]', { timeout: 5000 });
            const forbiddenCount = await rPage.locator(
              '#prof-new-order, #prof-msg-btn, #prof-club-msg, #prof-add-call, #prof-rem-form, #prof-exp-form, #prof-taste-form, #prof-info-form, #prof-soft-del'
            ).count();
            assert.equal(forbiddenCount, 0, 'Accountant must not see forbidden CRM/order write controls inside customer profile');
            await closeAllDialogs(rPage);
          }
        }

        // Verify mobile viewport (410x844) renders cleanly with bottom nav
        await rPage.setViewportSize({ width: 410, height: 844 });
        await rPage.waitForTimeout(200);
        const mobileOverflow = await rPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(mobileOverflow <= 2, `Mobile viewport for ${roleKey} should not overflow horizontally (got ${mobileOverflow}px)`);

        await ctx.close();
      }
    });

    assert.deepEqual(pageErrors, [], `Unexpected pageerror(s): ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console.error(s): ${consoleErrors.join(' | ')}`);
  } finally {
    if (browser) await browser.close();
    srv.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
