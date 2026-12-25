/**
 * Tests for Top 10 Fixes — Group B (Bugs 5, 6, 7):
 *  - Bug 5: orderRegisterPage.js submit() runs full post-save pipeline
 *           (order -> ensureCustomerForOrder -> code & om -> syncOrderFinFromOrderLines ->
 *           rebuildCashTxnsForOrder -> autoTagOrder -> linkOrder approval ONLY after server confirmation)
 *           with idempotent retry and gross amount + separate discountAmount.
 *  - Bug 6: platformDiscountModal.js uses readSpreadsheetFile (not non-existent readSpreadsheetToRows),
 *           removes .slice(0, 80), adds double-click guard on #pdisc-apply-form;
 *           accountingReceivablesModals.js accepts both string[][] array and { headers, rows }.
 *  - Bug 7: ordersDetailModal.js #od-archive writes archivedAt/updatedAt on archive,
 *           restoredAt/updatedAt on restore (so server keeps archived: false),
 *           and calls accRepo.rebuildCashTxnsForOrder on restore in an open month.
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
  '/usr/google-chrome',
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

async function startTempServer(prefix) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminCred = { email: 'groupb.admin@example.test', pass: 'GroupB#2026!9' };

  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'groupb-test-secret-0123456789abcdef',
      ADMIN_EMAIL: adminCred.email,
      ADMIN_PASSWORD: adminCred.pass,
    },
    stdio: 'ignore',
  });

  await waitForHealth(baseUrl);
  return {
    baseUrl,
    adminCred,
    close() {
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function loginPage(page, baseUrl, adminCred) {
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
}

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed'
  : !executablePath
    ? 'Chromium binary not found'
    : false;

test(
  'Bug 5: orderRegisterPage submit() creates customer, om/code, orderFin, single cash txn, respects linkOrder gate & is idempotent',
  { skip: pwSkipReason, timeout: 90000 },
  async () => {
    const server = await startTempServer('emperor-grp-b5-');
    let browser = null;
    try {
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await loginPage(page, server.baseUrl, server.adminCred);

      const res = await page.evaluate(async () => {
        const { store } = await import('/src/core/store.js');
        const { ordersMetaRepo } = await import('/src/core/ordersEngine.js');
        const { crmRepo, toCanonicalPhone } = await import('/src/core/crmEngine.js');
        const { accRepo } = await import('/src/core/accountingEngine.js');
        const { openOrderRegisterPage } = await import('/src/modules/orderRegisterPage.js');

        const ctx = { store };
        const testPhone = '09123450099';
        const canonPhone = toCanonicalPhone(testPhone);

        const waitFor = async (fn, ms = 4000) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (fn()) return true;
            await new Promise((r) => setTimeout(r, 40));
          }
          return false;
        };

        // Submit a discounted cash order for a brand new customer
        openOrderRegisterPage(ctx, {
          prefill: {
            customerName: 'مشتری جدید گروه ب',
            phone: testPhone,
            city: 'شیراز',
            product: 'کفش تست گروه ب',
            amount: 2000000,
          },
        });

        await waitFor(() => Boolean(document.querySelector('#reg-order-form')));
        document.querySelector('#reg-pay-method').value = 'cash';
        document.querySelector('#reg-discount-type').value = 'amount';
        const discEl = document.querySelector('#reg-discount');
        discEl.value = '200000';
        discEl.dispatchEvent(new Event('input', { bubbles: true }));
        const paidEl = document.querySelector('#reg-paid');
        paidEl.value = '1800000';
        paidEl.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#reg-hold-deposit').checked = false;

        document.querySelector('#reg-submit-btn').click();
        await waitFor(() => !document.querySelector('#wf-v2-register-page'), 6000);

        const st1 = store.getState();
        const order = st1.orders.find((o) => toCanonicalPhone(o.phone) === canonPhone);
        if (!order) return { error: 'order not created' };

        const customersForPhone = (st1.customers || []).filter((c) => toCanonicalPhone(c.phone) === canonPhone);
        const om = ordersMetaRepo.getOm(order.id);
        const orderCode = ordersMetaRepo.getOrderCode(order);
        const crmCode = crmRepo.getCustomerCode ? crmRepo.getCustomerCode(canonPhone) : null;
        const accData1 = accRepo.getData();
        const orderFin = accData1.orderFin?.[order.id] || null;
        const cashTxns1 = (accData1.cashTxns || []).filter(
          (t) => t && !t.deletedAt && t.source?.id === order.id && ['cash_sale', 'deposit'].includes(t.source?.type)
        );

        // Idempotency check: re-running customer ensure + cash txn rebuild must not duplicate
        store.ensureCustomerForOrder(order);
        accRepo.rebuildCashTxnsForOrder(order.id, { order, omMap: { [order.id]: om }, actor: 'تست' });
        const customersAfter = (store.getState().customers || []).filter((c) => toCanonicalPhone(c.phone) === canonPhone);
        const cashTxnsAfter = (accRepo.getData().cashTxns || []).filter(
          (t) => t && !t.deletedAt && t.source?.id === order.id && ['cash_sale', 'deposit'].includes(t.source?.type)
        );

        return {
          orderAmount: order.amount,
          orderDiscount: order.discountAmount,
          orderCustomerCode: order.customerCode || 0,
          customerCount: customersForPhone.length,
          customersAfterCount: customersAfter.length,
          omWs: om?.ws || '',
          omDpo: om?.dpo,
          orderCode,
          crmCode,
          hasOrderFin: Boolean(orderFin),
          cashTxnCount: cashTxns1.length,
          cashTxnAmount: cashTxns1[0]?.amount ?? null,
          cashFeeBp: Number(accData1.settings?.pct?.cash || 0),
          posFeeMode: accData1.settings?.posFeeMode === 'separate' ? 'separate' : 'net',
          cashTxnAfterCount: cashTxnsAfter.length,
        };
      });

      assert.equal(res.error, undefined, res.error);
      assert.equal(res.orderAmount, 2000000, 'amount must be gross subtotal (2,000,000)');
      assert.equal(res.orderDiscount, 200000, 'discountAmount must be stored separately (200,000)');
      assert.equal(res.customerCount, 1, 'ensureCustomerForOrder must create exactly 1 customer');
      assert.equal(res.customersAfterCount, 1, 're-running ensureCustomerForOrder must not duplicate customer');
      assert.ok(res.orderCustomerCode >= 1001, 'order.customerCode must be assigned');
      assert.ok(res.omWs === 'review' || res.omWs === 'on_hold_deposit', `ordersMeta om.ws must be set, got "${res.omWs}"`);
      assert.equal(res.omDpo, false, 'ordersMeta om.dpo must be explicitly stored');
      assert.ok(res.orderCode >= 1001, 'order code must be assigned in ordersMetaRepo');
      assert.equal(res.hasOrderFin, true, 'orderFin must be synced via syncOrderFinFromOrderLines');
      assert.equal(res.cashTxnCount, 1, 'exactly 1 active cash txn must be recorded for cash order');
      const expectedCashTxn = res.posFeeMode === 'separate'
        ? 1800000
        : 1800000 - Math.round((1800000 * res.cashFeeBp) / 10000);
      assert.equal(res.cashTxnAmount, expectedCashTxn, `cash txn amount must equal net paid after ${res.cashFeeBp}bp fee (${expectedCashTxn}), not double-discounted`);
      assert.equal(res.cashTxnAfterCount, 1, 're-running rebuildCashTxnsForOrder must remain idempotent');
    } finally {
      if (browser) await browser.close();
      server.close();
    }
  }
);

test(
  'Bug 5b: orderRegisterPage linkOrder approval waits for server confirmation and source guards double-discount/retry',
  async () => {
    const js = fs.readFileSync('web/src/modules/orderRegisterPage.js', 'utf8');
    assert.ok(js.includes('ensureCustomerForOrder'), 'Must call ensureCustomerForOrder');
    assert.ok(js.includes('syncOrderFinFromOrderLines'), 'Must call syncOrderFinFromOrderLines');
    assert.ok(js.includes('rebuildCashTxnsForOrder'), 'Must call accRepo.rebuildCashTxnsForOrder');
    assert.ok(js.includes('autoTagOrder'), 'Must call autoTagOrder');
    assert.ok(js.includes('ordersMetaRepo.setOm('), 'Must call ordersMetaRepo.setOm');
    assert.ok(js.includes('syncLinkOrderBack('), 'Must call syncLinkOrderBack when linkOrder approved');
    const pushIdx = js.indexOf('adapter.push()');
    const approveIdx = js.indexOf("lo.status = 'approved'");
    assert.ok(pushIdx > 0 && approveIdx > pushIdx, 'linkOrder approval must happen only after server push confirmation');
    assert.match(js, /if\s*\(\s*serverConfirmed\s*&&\s*linkOrder\b/, 'linkOrder approval must be gated by serverConfirmed');
  }
);

test(
  'Bug 6: platformDiscountModal & accountingReceivablesModals parse 3-row CSV via readSpreadsheetFile without error',
  { skip: pwSkipReason, timeout: 90000 },
  async () => {
    const discJs = fs.readFileSync('web/src/modules/platformDiscountModal.js', 'utf8');
    assert.equal(discJs.includes('readSpreadsheetToRows'), false, 'Must not import non-existent readSpreadsheetToRows');
    assert.ok(discJs.includes('readSpreadsheetFile'), 'Must import readSpreadsheetFile from xlsxService.js');
    assert.equal(discJs.includes('.slice(0, 80)'), false, 'Manual order selection must not be truncated to 80 rows');
    assert.match(discJs, /applying/, 'Must include double-click submit guard on #pdisc-apply-form');

    const server = await startTempServer('emperor-grp-b6-');
    let browser = null;
    try {
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await loginPage(page, server.baseUrl, server.adminCred);

      const res = await page.evaluate(async () => {
        const { store } = await import('/src/core/store.js');
        const { accRepo } = await import('/src/core/accountingEngine.js');
        const { openPlatformDiscountModal } = await import('/src/modules/platformDiscountModal.js');
        const { openPlatformImportModal } = await import('/src/modules/accountingReceivablesModals.js');

        const state = store.getState();
        const accData = accRepo.getData();

        // 1) Test platformDiscountModal with a 3-row CSV file
        openPlatformDiscountModal({
          state,
          accData,
          omMap: {},
          role: { isAdmin: true, permissions: ['acc.edit', 'acc.settle'] },
          actor: 'تست',
          defaultPlatform: 'snap',
        });
        document.querySelector('#pdisc-mode-ref')?.click();
        const discCsv = 'کد سفارش,مبلغ تخفیف\nSNAP-101,150000\nSNAP-102,200000\nSNAP-103,50000\n';
        const discFile = new File([discCsv], 'discounts.csv', { type: 'text/csv' });
        const discInp = document.querySelector('#pdisc-file');
        const dt1 = new DataTransfer();
        dt1.items.add(discFile);
        discInp.files = dt1.files;
        discInp.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));

        const discStatusText = document.querySelector('#pdisc-root')?.textContent || '';
        const discLoadedOk = discStatusText.includes('discounts.csv') && discStatusText.includes('۳');
        // Close dialog before opening second modal
        document.querySelector('.dlg-close, [data-dlg-close]')?.click();
        await new Promise((r) => setTimeout(r, 150));

        // 2) Test accountingReceivablesModals openPlatformImportModal with a 3-row CSV file
        openPlatformImportModal({
          state,
          accData,
          omMap: {},
          actor: 'تست',
          defaultPlatform: 'snap',
        });
        const recCsv = 'کد سفارش,تاریخ,مبلغ کل,کارمزد\nSNAP-201,1404/05/01,1000000,100000\nSNAP-202,1404/05/02,2000000,200000\nSNAP-203,1404/05/03,1500000,150000\n';
        const recFile = new File([recCsv], 'sales.csv', { type: 'text/csv' });
        const recInp = document.querySelector('#pi-file');
        const dt2 = new DataTransfer();
        dt2.items.add(recFile);
        recInp.files = dt2.files;
        recInp.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));

        const mapBox = document.querySelector('#pi-mapping-box');
        const mapBoxVisible = Boolean(mapBox && !mapBox.hidden);
        const headerOpts = Array.from(document.querySelectorAll('#pmap-platformOrderRef option')).map((o) => o.value);

        return {
          discLoadedOk,
          discStatusSnippet: discStatusText.slice(0, 260),
          mapBoxVisible,
          headerOpts,
        };
      });

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      assert.equal(res.discLoadedOk, true, `platformDiscountModal must load 3-row CSV cleanly; got: ${res.discStatusSnippet}`);
      assert.equal(res.mapBoxVisible, true, 'accountingReceivablesModals must reveal mapping UI after reading 3-row CSV array');
      assert.ok(res.headerOpts.includes('کد سفارش'), `Expected CSV header 'کد سفارش' in mapping options, got ${JSON.stringify(res.headerOpts)}`);
    } finally {
      if (browser) await browser.close();
      server.close();
    }
  }
);

test(
  'Bug 7: ordersDetailModal restore sets restoredAt/updatedAt > prev updatedAt, stays unarchived after server sync, and rebuilds cash txn',
  { skip: pwSkipReason, timeout: 90000 },
  async () => {
    const server = await startTempServer('emperor-grp-b7-');
    let browser = null;
    try {
      // Seed an archived order directly on the server with older updatedAt
      const loginRes = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: server.adminCred.email, password: server.adminCred.pass }),
      });
      const { accessToken: token } = await loginRes.json();
      const prevTs = Date.now() - 60000;
      const ordId = 'ord_grp_b7_arch';
      const seedOrder = {
        id: ordId,
        code: 1501,
        oc: 1501,
        date: '1405/01/15',
        customerName: 'مشتری بایگانی تست',
        phone: '09120001122',
        city: 'تهران',
        product: 'کیف چرم',
        amount: 1000000,
        paidAmount: 1000000,
        deposit: 0,
        paymentMethod: 'cash',
        status: 'pending',
        archived: true,
        archivedAt: prevTs,
        archivedBy: 'مدیر',
        createdAt: prevTs,
        updatedAt: prevTs,
      };
      const putSeed = await fetch(`${server.baseUrl}/api/v1/sync/snapshot`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          publicPart: {
            orders: [seedOrder],
            ordersMeta: { om: { [ordId]: { del: true, dby: 'مدیر' } }, codes: { orderCodes: { [ordId]: 1501 }, nextOc: 1502 } },
          },
          privatePart: {},
        }),
      });
      assert.equal(putSeed.status, 200);
      const seedJson = await putSeed.json();

      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await loginPage(page, server.baseUrl, server.adminCred);

      const res = await page.evaluate(async ({ ordId, seedOrder, prevTs, rev, token }) => {
        const { store } = await import('/src/core/store.js');
        const { ordersMetaRepo } = await import('/src/core/ordersEngine.js');
        const { accRepo } = await import('/src/core/accountingEngine.js');
        const { openOrderDetailModalUnified } = await import('/src/modules/ordersDetailModal.js');

        store.update((s) => {
          s.orders = [seedOrder, ...(s.orders || []).filter((x) => x.id !== ordId)];
        }, 'seed archived order');
        ordersMetaRepo.setOm(ordId, { del: true, dby: 'مدیر' });

        openOrderDetailModalUnified({ store }, ordId, {});
        await new Promise((r) => setTimeout(r, 150));

        const archBtn = document.querySelector('#od-archive');
        if (!archBtn) return { error: '#od-archive not found' };
        archBtn.click();
        await new Promise((r) => setTimeout(r, 250));

        const afterOrder = store.getState().orders.find((x) => x.id === ordId);
        const afterOm = ordersMetaRepo.getOm(ordId);
        const activeCashTxns = (accRepo.getData().cashTxns || []).filter(
          (t) => t && !t.deletedAt && t.source?.id === ordId && t.source?.type === 'cash_sale'
        );

        // Push restored order to server and read back
        const pushRes = await fetch('/api/v1/sync/snapshot', {
          method: 'PUT',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            expectedRev: rev,
            publicPart: {
              orders: [afterOrder],
              ordersMeta: { om: { [ordId]: afterOm } },
            },
            privatePart: {},
          }),
        });
        const pushJson = await pushRes.json();
        const pullRes = await fetch('/api/v1/sync/snapshot', {
          headers: { authorization: `Bearer ${token}` },
        });
        const pullJson = await pullRes.json();
        const srvOrder = (pullJson.publicPart?.orders || []).find((x) => x.id === ordId);

        return {
          localArchived: afterOrder?.archived,
          restoredAt: Number(afterOrder?.restoredAt || 0),
          updatedAt: Number(afterOrder?.updatedAt || 0),
          omRestoredAt: Number(afterOm?.restoredAt || 0),
          prevTs,
          activeCashTxnCount: activeCashTxns.length,
          pushStatus: pushRes.status,
          pushOk: pushJson?.ok,
          srvArchived: srvOrder?.archived,
        };
      }, { ordId, seedOrder, prevTs, rev: seedJson.rev, token });

      assert.equal(res.error, undefined, res.error);
      assert.equal(res.localArchived, false, 'Order must be unarchived locally');
      assert.ok(res.restoredAt > res.prevTs, `restoredAt (${res.restoredAt}) must be > prev updatedAt (${res.prevTs})`);
      assert.ok(res.updatedAt > res.prevTs, `updatedAt (${res.updatedAt}) must be > prev updatedAt (${res.prevTs})`);
      assert.ok(res.omRestoredAt > res.prevTs, `om.restoredAt (${res.omRestoredAt}) must be > prev updatedAt (${res.prevTs})`);
      assert.equal(res.activeCashTxnCount, 1, 'Restoring order in open month must rebuild its active cash txn');
      assert.equal(res.pushStatus, 200);
      assert.equal(res.srvArchived, false, 'Order must stay unarchived on server after sync');
    } finally {
      if (browser) await browser.close();
      server.close();
    }
  }
);
