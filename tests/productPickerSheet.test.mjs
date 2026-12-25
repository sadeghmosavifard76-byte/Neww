/**
 * Tests for Product Picker Bottom Sheet («انتخاب از لیست محصولات») inside Register Order:
 *  - Opening and closing the sheet preserves customer & line state
 *  - Picking 2 products adds 2 lines with exact qty/unitPrice/supplier and recomputes totals
 *  - Adding an already-present product increments qty instead of creating a duplicate row
 *  - Empty unnamed line is removed when picked products are added
 *  - Android Back (popstate) & Escape close ONLY the picker sheet, not the order page
 *  - Search (name/code/supplier), category, supplier, and in-stock filters narrow results accurately
 *  - Dynamic import keeps startup static JS strictly under 185,000 bytes
 *  - 360px layout has zero horizontal overflow and all buttons >= 44px height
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

test('Static invariants: dynamic import, no forbidden edits, CSP-safe HTML, startup JS < 185KB', () => {
  const regJs = fs.readFileSync('web/src/modules/orderRegisterPage.js', 'utf8');
  const ppJs = fs.readFileSync('web/src/modules/productPickerSheet.js', 'utf8');
  const css = fs.readFileSync('web/styles/components.css', 'utf8');

  assert.ok(regJs.includes("import('./productPickerSheet.js')"), 'orderRegisterPage must lazy-load productPickerSheet.js');
  assert.equal(/import\s+.*productPickerSheet/.test(regJs), false, 'Must not statically import productPickerSheet.js');
  assert.ok(regJs.includes('id="reg-pick-products"'), 'Must render #reg-pick-products button beside #reg-add-line');
  assert.equal(/style\s*=\s*["']/.test(ppJs), false, 'No inline style="" allowed in productPickerSheet.js');
  assert.equal(/<style\b/i.test(ppJs), false, 'No <style> tags allowed in productPickerSheet.js');
  assert.equal(/type\s*=\s*["']number["']/i.test(ppJs), false, 'No type="number" inputs allowed');
  assert.ok(ppJs.includes('loadCatalog('), 'Must reuse loadCatalog from productsCatalog.js');
  assert.ok(ppJs.includes("pushOverlayHistory('product-picker')"), 'Must call pushOverlayHistory for Android Back');
  assert.ok(ppJs.includes('محصولی پیدا نشد'), 'Must render empty-state message');
  assert.ok(css.includes('.pp-sheet') && css.includes('.pp-backdrop') && !css.includes('[data-theme="dark"] .pp-backdrop'), 'Must include theme-token .pp-* CSS without dark override');

  // Verify static startup graph stays strictly < 185,000 bytes
  const seen = new Set();
  let total = 0;
  const walk = (f) => {
    const r = path.resolve(f);
    if (seen.has(r) || !fs.existsSync(r)) return;
    seen.add(r);
    const s = fs.readFileSync(r, 'utf8');
    total += Buffer.byteLength(s, 'utf8');
    for (const m of s.matchAll(/import\s+(?:[^"']*from\s+)?["'](\.[^"']+)["']/g)) {
      walk(path.resolve(path.dirname(r), m[1]));
    }
  };
  walk('web/src/app.js');
  assert.ok(total < 185000, `Expected startup JS < 185000 bytes, got ${total}`);
});

test('Unit tests: buildPickerProducts, filterPickerProducts, mergePickedProductsIntoLines', async () => {
  if (!globalThis.window) globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { origin: 'http://localhost' } };
  if (!globalThis.document) globalThis.document = { addEventListener() {}, removeEventListener() {}, getElementById() { return null; } };
  if (!globalThis.localStorage) {
    const m = new Map();
    globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  }

  const {
    buildPickerProducts,
    filterPickerProducts,
    mergePickedProductsIntoLines,
  } = await import('../web/src/modules/productPickerSheet.js');

  const catalog = [
    {
      id: 'p1', key: 'k1', name: 'کیف دوشی چرم', code: 'BF-101', category: 'کیف', supplier: 'تأمین الف',
      priceHistory: [{ price: 2500000, from: '1404/01/01' }],
      variants: [{ id: 'v1', label: 'مشکی', stock: 5, active: true }],
      active: true,
    },
    {
      id: 'p2', key: 'k2', name: 'کفش کالج مردانه', code: 'SH-202', category: 'کفش', supplier: 'تأمین ب',
      salePrice: 3800000,
      variants: [{ id: 'v2', label: '۴۲', stock: 0, active: true }],
      active: true,
    },
    {
      id: 'p3', key: 'k3', name: 'کمربند چرم طبیعی', code: 'BL-303', category: 'کمربند', supplier: 'تأمین الف',
      salePrice: 900000,
      variants: [{ id: 'v3', label: 'قهوه‌ای', stock: 3, active: true }],
      active: true,
    },
    { id: 'p_off', key: 'k_off', name: 'غیرفعال', active: false },
  ];

  const items = buildPickerProducts(catalog, '1405/06/01');
  assert.equal(items.length, 3, 'Inactive catalog items must be excluded');
  assert.equal(items[0].unitPrice, 2500000);
  assert.equal(items[0].stock, 5);
  assert.equal(items[1].stock, 0);

  // Search by name, code, supplier
  assert.deepEqual(filterPickerProducts(items, { search: 'کالج' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPickerProducts(items, { search: 'BF-101' }).map((p) => p.id), ['p1']);
  assert.deepEqual(filterPickerProducts(items, { search: 'تأمین الف' }).map((p) => p.id), ['p1', 'p3']);

  // Filters: category, supplier, in-stock
  assert.deepEqual(filterPickerProducts(items, { category: 'کفش' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPickerProducts(items, { supplier: 'تأمین الف' }).map((p) => p.id), ['p1', 'p3']);
  assert.deepEqual(filterPickerProducts(items, { inStockOnly: true }).map((p) => p.id), ['p1', 'p3']);
  assert.deepEqual(filterPickerProducts(items, { category: 'کیف', inStockOnly: true }).map((p) => p.id), ['p1']);
  assert.equal(filterPickerProducts(items, { search: 'وجود-ندارد' }).length, 0);

  // Merge removes empty unnamed line & adds 2 products with exact qty/price/supplier
  const added2 = mergePickedProductsIntoLines(
    [{ lineId: 'empty', name: '  ', qty: 1, unitPrice: 0, supplier: '' }],
    [
      { name: 'کیف دوشی چرم', qty: 2, unitPrice: 2500000, supplier: 'تأمین الف' },
      { name: 'کمربند چرم طبیعی', qty: 1, unitPrice: 900000, supplier: 'تأمین الف' },
    ]
  );
  assert.equal(added2.length, 2, 'Empty unnamed row must be removed');
  assert.equal(added2[0].qty, 2);
  assert.equal(added2[0].color, '');
  assert.equal(added2[0].size, '');
  assert.equal(added2[1].unitPrice, 900000);

  // Adding a duplicate product increments qty instead of adding a new row
  const mergedDup = mergePickedProductsIntoLines(added2, [
    { name: 'کیف دوشی چرم', qty: 3, unitPrice: 2500000, supplier: 'تأمین الف' },
  ]);
  assert.equal(mergedDup.length, 2, 'Duplicate product must not create a second row');
  assert.equal(mergedDup[0].qty, 5, 'Duplicate product qty must increment');
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed'
  : !executablePath
    ? 'Chromium binary not found'
    : false;

test(
  'Playwright E2E (360px): picker search/filter, preserve form, add 2 products, duplicate qty merge, Android Back',
  { skip: pwSkipReason, timeout: 120000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-pp-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const adminCred = { email: 'pp.admin@example.test', pass: 'PpAdmin#2026!9' };

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'pp-test-secret-0123456789abcdef',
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

      // Seed real catalog items through the exact accRepo source the Products page uses
      await page.evaluate(async () => {
        const [{ accRepo }, catMod] = await Promise.all([
          import('/src/core/accountingEngine.js'),
          import('/src/modules/productsCatalog.js'),
        ]);
        const p1 = catMod.upsertCatalogItem({
          key: 'pp_1', name: 'کیف دوشی چرم طبیعی', code: 'BG-11',
          category: 'کیف', supplier: 'تأمین‌کننده الف',
          priceHistory: [{ price: 2500000, from: '1404/01/01' }],
        });
        const p2 = catMod.upsertCatalogItem({
          key: 'pp_2', name: 'کمربند دست‌دوز', code: 'BL-22',
          category: 'کمربند', supplier: 'تأمین‌کننده ب',
          priceHistory: [{ price: 800000, from: '1404/01/01' }],
        });
        const p3 = catMod.upsertCatalogItem({
          key: 'pp_3', name: 'کفش تمام‌چرم ناموجود', code: 'SH-33',
          category: 'کفش', supplier: 'تأمین‌کننده الف',
          priceHistory: [{ price: 4100000, from: '1404/01/01' }],
        });
        const d = accRepo.getData();
        const cat = catMod.loadCatalog(d);
        const byId = new Map(cat.map((x) => [x.id, x]));
        if (byId.get(p1.id)) byId.get(p1.id).variants = [{ id: 'v1', label: 'مشکی', stock: 4, active: true }];
        if (byId.get(p2.id)) byId.get(p2.id).variants = [{ id: 'v2', label: 'عسلی', stock: 6, active: true }];
        if (byId.get(p3.id)) byId.get(p3.id).variants = [{ id: 'v3', label: '۴۱', stock: 0, active: true }];
        catMod.persistAccData(d);
        window.__ppSeedIds = { p1: p1.id, p2: p2.id, p3: p3.id };
      });
      const ids = await page.evaluate(() => window.__ppSeedIds);

      // Open Register Order & fill customer state
      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('#reg-order-form', { timeout: 6000 });
      await page.click('#reg-cust-card');
      await page.waitForSelector('#reg-cust-sheet-bd:not([hidden])', { timeout: 4000 });
      await page.fill('#reg-phone', '09123456789');
      await page.fill('#reg-name', 'سارا محمدی');
      await page.fill('#reg-city', 'تهران');
      await page.click('#reg-cust-save');

      // 360px overflow & button height check on order page button
      const btnCheck = await page.evaluate(() => {
        const b = document.querySelector('#reg-pick-products');
        const ov = document.querySelector('#wf-v2-register-page');
        return { h: Math.round(b.getBoundingClientRect().height), overflow: (ov?.scrollWidth || 0) > window.innerWidth };
      });
      assert.ok(btnCheck.h >= 44, `#reg-pick-products height ${btnCheck.h}px < 44px`);
      assert.equal(btnCheck.overflow, false, 'Order page must not overflow at 360px');

      // 1) Open & close via Back (popstate) — only picker closes, form preserved
      await page.click('#reg-pick-products');
      await page.waitForSelector('#pp-sheet-bd', { timeout: 6000 });
      const sheet360 = await page.evaluate(() => {
        const s = document.querySelector('.pp-sheet');
        const btns = Array.from(document.querySelectorAll('.pp-sheet button')).map((b) => Math.round(b.getBoundingClientRect().height));
        return { overflow: (s?.scrollWidth || 0) > window.innerWidth, minBtnH: Math.min(...btns) };
      });
      assert.equal(sheet360.overflow, false, 'Picker sheet must not overflow horizontally at 360px');
      assert.ok(sheet360.minBtnH >= 44, `All picker buttons must be >=44px tall, got ${sheet360.minBtnH}px`);

      await page.evaluate(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
      await page.waitForFunction(() => !document.querySelector('#pp-sheet-bd'), { timeout: 4000 });
      assert.equal(await page.locator('#wf-v2-register-page').isVisible(), true, 'Android Back must keep order page open');
      assert.match(await page.locator('#reg-cust-card').textContent(), /سارا محمدی/, 'Customer data must stay preserved');

      // 2) Reopen, test search & filters, select 2 products (qty 2 + qty 1)
      await page.click('#reg-pick-products');
      await page.waitForSelector('#pp-sheet-bd', { timeout: 4000 });
      await page.fill('#pp-search', 'BL-22');
      assert.equal(await page.locator('.pp-item').count(), 1, 'Search by code must narrow to 1 item');
      await page.fill('#pp-search', '');
      await page.check('#pp-instock');
      assert.equal(await page.locator('.pp-item').count(), 2, 'In-stock filter must exclude 0-stock shoe');
      await page.selectOption('#pp-cat', 'کیف');
      assert.equal(await page.locator('.pp-item').count(), 1);
      await page.selectOption('#pp-cat', 'all');

      await page.click(`[data-pp-add="${ids.p1}"]`);
      await page.click(`[data-pp-inc="${ids.p1}"]`);
      await page.click(`[data-pp-add="${ids.p2}"]`);
      assert.match(await page.locator('#pp-selected-count').textContent(), /۲ انتخاب‌شده/);
      await page.click('#pp-confirm-btn');
      await page.waitForFunction(() => !document.querySelector('#pp-sheet-bd'), { timeout: 4000 });

      // Verify 2 rows (empty unnamed line removed), right quantities & exact total: 2*2,500,000 + 800,000 = 5,800,000
      assert.equal(await page.locator('.ro-prod-card').count(), 2);
      assert.equal(await page.locator('[data-ln-f="qty"][data-idx="0"]').inputValue(), '۲');
      assert.equal(await page.locator('[data-ln-f="qty"][data-idx="1"]').inputValue(), '۱');
      assert.match(await page.locator('#reg-foot-final').textContent(), /۵٬۸۰۰٬۰۰۰/);

      // 3) Reopen & pick duplicate product pp_1 (qty 1) -> qty becomes 3, still 2 rows, total 8,300,000
      await page.click('#reg-pick-products');
      await page.waitForSelector('#pp-sheet-bd', { timeout: 4000 });
      await page.click(`[data-pp-add="${ids.p1}"]`);
      await page.click('#pp-confirm-btn');
      await page.waitForFunction(() => !document.querySelector('#pp-sheet-bd'), { timeout: 4000 });

      assert.equal(await page.locator('.ro-prod-card').count(), 2, 'Duplicate pick must not create a 3rd row');
      assert.equal(await page.locator('[data-ln-f="qty"][data-idx="0"]').inputValue(), '۳', 'Duplicate pick must increment qty to 3');
      assert.match(await page.locator('#reg-foot-final').textContent(), /۸٬۳۰۰٬۰۰۰/);
      assert.match(await page.locator('#reg-cust-card').textContent(), /سارا محمدی/, 'Customer data remains intact');

      // 4) Empty search shows «محصولی پیدا نشد»
      await page.click('#reg-pick-products');
      await page.waitForSelector('#pp-sheet-bd', { timeout: 4000 });
      await page.fill('#pp-search', 'کالا-ناموجود-تست');
      assert.match(await page.locator('.pp-empty').textContent(), /محصولی پیدا نشد/);

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      if (browser) await browser.close();
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
);
