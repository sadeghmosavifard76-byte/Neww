/**
 * Tests for Register Order («ثبت سفارش») layout polish & all 8 bug fixes:
 *  1. Dynamic PAYMENT_METHODS + platforms/channels, zero "snapppay" typo
 *  2. Server-first adapter.push() before receipt upload, keep page & files on failure + retry button
 *  3. Honest offline/unauthenticated toast (never claims sent to warehouse)
 *  4. No client-side nextOrderCode(); sets oc: 0, code: 0, pendingServerCode: true
 *  5. Empty defaults for color, size, supplier (no silent first-option selection)
 *  6. Unnamed row with price/qty/meta is rejected; zero-price triggers confirm dialog
 *  7. Dirty exit / Escape / Android Back triggers in-page confirmation
 *  8. Platform shared discount plans & breakdown preview restored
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

test('Static invariants: CSP, no type="number", no emojis, dark mode CSS & all 8 bug fixes wired', () => {
  const js = fs.readFileSync('web/src/modules/orderRegisterPage.js', 'utf8');
  const css = fs.readFileSync('web/styles/components.css', 'utf8');

  // CSP / HTML hygiene
  assert.equal(/style\s*=\s*["']/.test(js), false, 'No inline style="" attributes allowed');
  assert.equal(/<style\b/i.test(js), false, 'No <style> tags allowed');
  assert.equal(/type\s*=\s*["']number["']/i.test(js), false, 'No type="number" inputs allowed');
  assert.equal(/\p{Extended_Pictographic}/u.test(js), false, 'Use inline SVG icons instead of emojis');

  // Bug 1: No snapppay typo; uses PAYMENT_METHODS
  assert.equal(js.includes('snapppay'), false, 'Typo "snapppay" must not exist in orderRegisterPage.js');
  assert.ok(js.includes('PAYMENT_METHODS'), 'Must build payment methods from PAYMENT_METHODS');

  // Bug 2: Server-first push BEFORE receipt upload, retry button retained
  const pushIdx = js.indexOf('adapter.push()');
  const uploadIdx = js.indexOf('uploadReceiptsToServer(newId, receiptFiles)');
  assert.ok(pushIdx > 0 && uploadIdx > pushIdx, 'adapter.push() must run before uploading receipts');
  assert.ok(js.includes('id="reg-retry-upload-btn"'), 'Must render retry upload button');
  assert.ok(js.includes('failedReceipts = [...receiptFiles]'), 'Must preserve receipt files on failed push');

  // Bug 3: Honest offline message
  assert.ok(js.includes('سفارش فقط به‌صورت محلی ذخیره شد'), 'Must show honest local-only toast when unauthenticated/offline');

  // Bug 4: No client-side nextOrderCode() call (strip comments before checking)
  const jsNoComments = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/nextOrderCode\s*\(/.test(jsNoComments), false, 'Must not call ctx.store.nextOrderCode() on client');
  assert.ok(js.includes('pendingServerCode: true'), 'Order must set pendingServerCode: true');

  // Bug 5: Empty defaults for color, size, supplier
  assert.match(js, /color:\s*prefill\?\.color\s*\|\|\s*''/, 'Initial color must default empty');
  assert.match(js, /size:\s*prefill\?\.size\s*\|\|\s*''/, 'Initial size must default empty');
  assert.match(js, /supplier:\s*prefill\?\.supplier\s*\|\|\s*''/, 'Initial supplier must default empty');
  assert.ok(js.includes('تأمین‌کننده: —') && js.includes('رنگ: —') && js.includes('سایز: —'), 'Select placeholders must be empty/dash');

  // Bug 6: Unnamed-priced validation & zero-price confirmation
  assert.ok(js.includes('validateRegisterLines('), 'Must validate register lines');
  assert.ok(js.includes('تأیید قیمت صفر'), 'Must ask confirmation on zero-priced orders');

  // Bug 7: Dirty close / Back / Escape guard
  assert.ok(js.includes("pushOverlayHistory('order-register')"), 'Must push overlay history for Android Back');
  assert.ok(js.includes("window.addEventListener('popstate'"), 'Must listen to popstate');
  assert.ok(js.includes('تغییرات ذخیره نشده‌اند'), 'Must confirm exit when form is dirty');

  // Bug 8: Shared discount plans
  assert.ok(js.includes('listSharedDiscountPlans()'), 'Must list shared discount plans');
  assert.ok(js.includes('getActiveSharedDiscountPlansForOrder('), 'Must filter active discount plans');
  assert.ok(js.includes('computeSharedDiscountBreakdown('), 'Must compute shared discount breakdown');
  assert.ok(js.includes('id="reg-discount-plan"'), 'Must render #reg-discount-plan select');
  assert.ok(js.includes('id="reg-discount-preview"'), 'Must render #reg-discount-preview box');

  // Dedicated .ro-* CSS mapped to themeEngine tokens (no separate dark override needed)
  assert.ok(css.includes('.wf-v2-overlay.ro-page'), 'Missing .wf-v2-overlay.ro-page CSS');
  assert.ok(css.includes('--ro-bg: var(--bg);') && css.includes('--ro-card: var(--surface);'), 'Expected .ro-page to map to theme tokens');
  assert.equal(css.includes('[data-theme="dark"] .wf-v2-overlay.ro-page'), false, 'Dark mode override for .ro-page should be removed');
  assert.equal(css.includes('[data-theme="dark"] .ro-footer'), false, 'Dark mode override for .ro-footer should be removed');
});

test('Pure helpers: buildPaymentMethodOptions, validateRegisterLines, calcRegisterTotals', async () => {
  // Minimal browser shims so module evaluates cleanly in Node
  if (!globalThis.window) globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { origin: 'http://localhost' } };
  if (!globalThis.document) globalThis.document = { addEventListener() {}, removeEventListener() {}, getElementById() { return null; } };
  if (!globalThis.localStorage) {
    const m = new Map();
    globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  }

  const { buildPaymentMethodOptions, validateRegisterLines, calcRegisterTotals } = await import('../web/src/modules/orderRegisterPage.js');

  // Bug 1: PAYMENT_METHODS + custom channels & platforms, no snapppay typo
  const opts = buildPaymentMethodOptions(
    { settings: { platforms: ['باسلام', { key: 'digikala', label: 'دیجی‌کالا' }] } },
    { settings: { channels: [{ key: 'custom_pay', label: 'پرداخت اختصاصی', active: true }, { key: 'inactive_ch', label: 'غیرفعال', active: false }] } }
  );
  const keys = opts.map(([k]) => k);
  assert.ok(keys.includes('snappay'), 'Must include snappay');
  assert.ok(keys.includes('digipay'), 'Must include digipay');
  assert.ok(keys.includes('torobpay'), 'Must include torobpay');
  assert.ok(keys.includes('cash'), 'Must include cash');
  assert.equal(keys.includes('snapppay'), false, 'Must not include typo snapppay');
  assert.ok(keys.includes('باسلام'), 'Must include string platform');
  assert.ok(keys.includes('digikala'), 'Must include object platform');
  assert.ok(keys.includes('custom_pay'), 'Must include active channel');
  assert.equal(keys.includes('inactive_ch'), false, 'Must exclude inactive channel');

  // Bug 6: Unnamed priced / qty>1 / meta rows are rejected; negative price rejected
  const unnamedPriced = validateRegisterLines([{ name: '', unitPrice: 1200000, qty: 1 }]);
  assert.equal(unnamedPriced.ok, false);
  assert.match(unnamedPriced.error, /خالی است/);

  const unnamedQty = validateRegisterLines([{ name: '  ', unitPrice: 0, qty: 2 }]);
  assert.equal(unnamedQty.ok, false);

  const unnamedMeta = validateRegisterLines([{ name: '', unitPrice: 0, qty: 1, color: 'مشکی' }]);
  assert.equal(unnamedMeta.ok, false);

  const negPrice = validateRegisterLines([{ name: 'کیف', unitPrice: 500000, qty: 1 }], ['-500000']);
  assert.equal(negPrice.ok, false);
  assert.match(negPrice.error, /منفی/);

  const emptyAll = validateRegisterLines([{ name: '', unitPrice: 0, qty: 1 }]);
  assert.equal(emptyAll.ok, false);

  const valid = validateRegisterLines([
    { name: 'کیف چرم', unitPrice: 4250000, qty: 2 },
    { name: '', unitPrice: 0, qty: 1 },
  ]);
  assert.equal(valid.ok, true);
  assert.equal(valid.validLines.length, 1);

  // Totals math
  const totals = calcRegisterTotals(
    [{ qty: 2, unitPrice: 4250000 }, { qty: 1, unitPrice: 3950000 }],
    10,
    'percent',
    6500000
  );
  assert.equal(totals.subtotal, 12450000);
  assert.equal(totals.discount, 1245000);
  assert.equal(totals.finalAmount, 11205000);
  assert.equal(totals.remaining, 4705000);
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed'
  : !executablePath
    ? 'Chromium binary not found'
    : false;

test(
  'Playwright E2E: Register Order exact layout (360/390/412 light & dark) & interactive bug-fix checks',
  { skip: pwSkipReason, timeout: 120000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-ro-fix-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const adminCred = { email: 'rofix.admin@example.test', pass: 'RoFix#2026!9' };

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'rofix-test-secret-0123456789abcdef',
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
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));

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

      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('#reg-order-form', { timeout: 6000 });

      // Untouched form closes immediately without confirm dialog
      await page.click('#reg-close-btn');
      await page.waitForFunction(() => !document.querySelector('#wf-v2-register-page'), { timeout: 4000 });
      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('#reg-order-form', { timeout: 6000 });

      // Bug 1: dropdown has snappay, not snapppay
      const payValues = await page.locator('#reg-pay-method option').evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(payValues.includes('snappay'), 'Select must contain snappay');
      assert.equal(payValues.includes('snapppay'), false, 'Select must not contain typo snapppay');

      // Bug 5: color, size, supplier default to empty string
      const defaults = await page.evaluate(() => ({
        color: document.querySelector('[data-ln-f="color"][data-idx="0"]').value,
        size: document.querySelector('[data-ln-f="size"][data-idx="0"]').value,
        supplier: document.querySelector('[data-ln-f="supplier"][data-idx="0"]').value,
      }));
      assert.deepEqual(defaults, { color: '', size: '', supplier: '' });

      // Fill customer via bottom sheet
      await page.click('#reg-cust-card');
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-phone', '09161234567');
      await page.fill('#reg-name', 'آقای احمد رضایی');
      await page.fill('#reg-city', 'اهواز');
      await page.fill('#reg-postal', '1234567890');
      await page.fill('#reg-address', 'کیانپارس، خیابان ۲۴، پلاک ۱۲');
      await page.click('#reg-cust-save');

      // Bug 6a: unnamed priced row shows validation error
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '4250000');
      await page.click('#reg-submit-btn');
      await page.waitForTimeout(150);
      assert.ok(await page.locator('#wf-v2-register-page').isVisible(), 'Unnamed priced row must block submit');

      // Bug 6b: zero-price order asks in-page confirmation
      await page.fill('[data-ln-f="name"][data-idx="0"]', 'کیف چرم نمونه');
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '0');
      await page.click('#reg-submit-btn');
      await page.waitForSelector('#reg-confirm-bd:not([hidden])', { timeout: 4000 });
      assert.match(await page.locator('#reg-confirm-title').textContent(), /صفر/);
      await page.click('#reg-confirm-cancel');
      await page.waitForSelector('#reg-confirm-bd', { state: 'hidden', timeout: 4000 });

      // Fill 2 products & Persian digit check
      await page.fill('[data-ln-f="unitPrice"][data-idx="0"]', '4250000');
      await page.click('[data-qty-inc="0"]');
      assert.equal(await page.locator('[data-ln-f="qty"][data-idx="0"]').inputValue(), '۲', 'Qty input must render Persian digits');
      await page.click('#reg-add-line');
      await page.fill('[data-ln-f="name"][data-idx="1"]', 'کفش چرم مردانه');
      await page.fill('[data-ln-f="unitPrice"][data-idx="1"]', '3950000');
      await page.fill('#reg-paid', '6500000');
      await page.selectOption('#reg-discount-type', 'percent');
      await page.fill('#reg-discount', '10');
      assert.equal(await page.locator('#reg-discount').inputValue(), '۱۰', 'Percent discount input must render Persian digits');

      // Check layout invariants across 360 / 390 / 412 (light & dark)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        for (const w of [360, 390, 412]) {
          await page.setViewportSize({ width: w, height: 844 });
          await page.waitForTimeout(80);
          const m = await page.evaluate(() => {
            const ov = document.querySelector('#wf-v2-register-page');
            const body = document.querySelector('.ro-body');
            const custCols = Array.from(document.querySelectorAll('.ro-cust-card .ro-cust-col')).map((c) => Math.round(c.getBoundingClientRect().top));
            const prods = Array.from(document.querySelectorAll('.ro-prod-card')).map((p) => Math.round(p.getBoundingClientRect().height));
            const split2 = Array.from(document.querySelectorAll('.ro-split-2 > *')).map((c) => Math.round(c.getBoundingClientRect().top));
            const footSub = document.querySelector('#reg-submit-btn').getBoundingClientRect();
            const footTot = document.querySelector('.ro-foot-total').getBoundingClientRect();
            const hasFootBack = Boolean(document.querySelector('#reg-cancel-btn'));
            const hasHeaderBack = Boolean(document.querySelector('#reg-close-btn'));
            return {
              scrollOk: (ov?.scrollWidth || 0) <= window.innerWidth && (body?.scrollWidth || 0) <= (body?.clientWidth || 0) + 1,
              custSameRow: custCols.length === 2 && Math.abs(custCols[0] - custCols[1]) <= 4,
              maxProdH: Math.max(...prods),
              split2SameRow: split2.length === 2 && Math.abs(split2[0] - split2[1]) <= 4,
              footSameRow: Math.abs(footSub.top - footTot.top) <= 6,
              hasFootBack,
              hasHeaderBack,
            };
          });
          assert.equal(m.scrollOk, true, `Horizontal overflow at ${theme}/${w}`);
          assert.equal(m.custSameRow, true, `Customer card must stay 2-column at ${theme}/${w}`);
          assert.ok(m.maxProdH <= 155, `Product card height ${m.maxProdH}px > 155px at ${theme}/${w}`);
          assert.equal(m.split2SameRow, true, `Payment & Discount must stay side-by-side at ${theme}/${w}`);
          assert.equal(m.footSameRow, true, `Submit & Total must stay side-by-side at ${theme}/${w}`);
          assert.equal(m.hasFootBack, false, `Bottom back button must be removed at ${theme}/${w}`);
          assert.equal(m.hasHeaderBack, true, `Header back button must remain present at ${theme}/${w}`);
        }
      }

      // Bug 7: Dirty close triggers confirm dialog and preserves form when cancelled
      await page.click('#reg-close-btn');
      await page.waitForSelector('#reg-confirm-bd:not([hidden])', { timeout: 4000 });
      assert.match(await page.locator('#reg-confirm-title').textContent(), /ذخیره نشده/);
      await page.click('#reg-confirm-cancel');
      await page.waitForSelector('#reg-confirm-bd', { state: 'hidden', timeout: 4000 });
      assert.equal(await page.locator('#wf-v2-register-page').isVisible(), true);

      // Bug 2: Server-first submit with a receipt upload failure? Test valid submit clears cleanly and sets pendingServerCode
      await page.click('#reg-submit-btn');
      await page.waitForFunction(() => !document.querySelector('#wf-v2-register-page'), { timeout: 8000 });
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      if (browser) await browser.close();
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
);

test('Server unique order code allocation on PUT /api/v1/sync/snapshot', { timeout: 30000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-srv-code-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminCred = { email: 'srvcode.admin@example.test', pass: 'SrvCode#2026!9' };

  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'srvcode-test-secret-0123456789abcdef',
      ADMIN_EMAIL: adminCred.email,
      ADMIN_PASSWORD: adminCred.pass,
    },
    stdio: 'ignore',
  });

  try {
    await waitForHealth(baseUrl);
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: adminCred.email, password: adminCred.pass }),
    });
    assert.equal(loginRes.status, 200);
    const { accessToken: token } = await loginRes.json();
    assert.ok(token);

    // 1) First push to fresh empty server with code: 0 & pendingServerCode: true
    const push1 = await fetch(`${baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        publicPart: {
          orders: [
            { id: 'ord_srv_1', code: 0, oc: 0, pendingServerCode: true, customerName: 'مشتری اول', amount: 1000000 },
          ],
          ordersMeta: { notes: {}, flags: {}, edits: {}, om: {}, pk: {}, codes: { orderCodes: {}, nextOc: 1001 } },
        },
        privatePart: {},
      }),
    });
    assert.equal(push1.status, 200);
    const j1 = await push1.json();
    assert.equal(j1.ok, true);
    assert.ok(j1.assignedOrderCodes?.ord_srv_1 >= 1001, 'Server must allocate code >= 1001 on first push');
    const code1 = j1.assignedOrderCodes.ord_srv_1;

    // 2) Second push adds a new pending order AND tries to reset ord_srv_1 to code: 0
    const push2 = await fetch(`${baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        expectedRev: j1.rev,
        publicPart: {
          orders: [
            { id: 'ord_srv_1', code: 0, oc: 0, pendingServerCode: true, customerName: 'مشتری اول', amount: 1000000 },
            { id: 'ord_srv_2', code: 0, oc: 0, pendingServerCode: true, customerName: 'مشتری دوم', amount: 2000000 },
          ],
          ordersMeta: { notes: {}, flags: {}, edits: {}, om: {}, pk: {}, codes: { orderCodes: {}, nextOc: 1001 } },
        },
        privatePart: {},
      }),
    });
    assert.equal(push2.status, 200);
    const j2 = await push2.json();
    assert.equal(j2.assignedOrderCodes?.ord_srv_1, code1, 'Existing order must keep its original server code');
    assert.equal(j2.assignedOrderCodes?.ord_srv_2, code1 + 1, 'New order must get next strictly unique code');

    // 3) Pull back snapshot and verify persisted orders + ordersMeta.codes
    const pullRes = await fetch(`${baseUrl}/api/v1/sync/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(pullRes.status, 200);
    const snap = await pullRes.json();
    const byId = new Map(snap.publicPart.orders.map((o) => [o.id, o]));
    assert.equal(byId.get('ord_srv_1').code, code1);
    assert.equal(byId.get('ord_srv_1').oc, code1);
    assert.equal('pendingServerCode' in byId.get('ord_srv_1'), false);
    assert.equal(byId.get('ord_srv_2').code, code1 + 1);
    assert.equal(byId.get('ord_srv_2').oc, code1 + 1);
    assert.equal('pendingServerCode' in byId.get('ord_srv_2'), false);
    assert.equal(snap.publicPart.ordersMeta.codes.nextOc, code1 + 2);
  } finally {
    srv.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

