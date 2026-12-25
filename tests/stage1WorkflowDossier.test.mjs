import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let chromium = null;
try { ({ chromium } = await import('playwright-core')); } catch { chromium = null; }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOT_DIR = path.join(ROOT, '.aistudio/artifacts/brain/0782129c-255b-4ee5-b6c7-c47d57ab5141');

const OWNER = { email: 'owner@s1.test', password: 'Owner-S1-Pass-2026-xK9' };
const ACC = { email: 'acc@s1.test', password: 'Acc-S1-Pass-2026-mP2' };
const STRONG = 'Sample-S1-Pass-1234-ab';
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 's1-dossier-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(dataDir) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    ACCOUNTANT_EMAIL: ACC.email,
    ACCOUNTANT_PASSWORD: ACC.password,
    STAFF_EMAIL: '',
    STAFF_PASSWORD: '',
    VIEWER_EMAIL: '',
    VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000',
    LINK_RATE_MAX: '100000',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/v1/health`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error(`server failed to start: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: {
        'content-type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status, json, headers: r.headers };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, call, stop };
}

async function loginApi(s, email, password) {
  const r = await s.call('POST', '/api/v1/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

async function makeUser(s, adminTok, { email, name, role }) {
  const c = await s.call('POST', '/api/v1/admin/users', { token: adminTok, body: { email, name, role } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password: STRONG } });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return { id: c.json.user.id, token: a.json.accessToken, name, email, password: STRONG };
}

test('Stage 1 API: strict role & stage redaction, accountant receipt gating, and close-only-after-dispatch', { timeout: 30000 }, async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const seller = await makeUser(s, admin.accessToken, { email: 'seller@s1.test', name: 'زهرا', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'packer@s1.test', name: 'رضا', role: 'packer' });

    const snap = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            {
              id: 'ord_s1_1',
              oc: 10025,
              code: '10025',
              customerName: 'احمد رضایی',
              phone: '09161234567',
              city: 'اهواز',
              address: 'خیابان نادری، پلاک ۲۴',
              seller: 'زهرا',
              ownerUserId: seller.id,
              status: 'pending',
              product: 'کتانی اسپرت مردانه',
              color: 'مشکی',
              size: '42',
              qty: 1,
              amountToman: 4185000,
              paidAmount: 2000000,
              discountAmount: 150000,
              payMethod: 'کارت به کارت',
              buyCost: 2400000,
              profit: 1500000,
              netProfit: 1350000,
              platformFee: 285000,
              accounting: { cost: 2400000, profit: 1500000 },
              lines: [
                { name: 'کتانی اسپرت مردانه', color: 'مشکی', size: '42', qty: 1, unitPrice: 4335000, buyPrice: 2400000, supplier: 'امپراطور چرم' },
              ],
              note: 'بسته‌بندی با جعبه محکم انجام شود.',
            },
          ],
        },
      },
    });
    assert.equal(snap.status, 200, JSON.stringify(snap.json));

    // Upload a payment receipt while order is still in awaiting_warehouse
    const rcptUp = await s.call('POST', '/api/v1/workflow/attachments', {
      token: seller.token,
      body: { orderId: 'ord_s1_1', kind: 'payment_receipt', fileName: 'deposit.png', dataBase64: TINY_PNG_B64, hideFromPacker: false },
    });
    assert.equal(rcptUp.status, 201);
    const rcptId = rcptUp.json.attachment.id;

    // Also attach receipt to workflow event so we verify event attachment stripping
    const holdNote = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: seller.token,
      body: { action: 'seller_reply', note: 'ثبت رسید اولیه', attachmentIds: [rcptId], expectedWfVersion: 1 },
    });
    // seller_reply is not allowed in awaiting_warehouse; let's check receipt download gating directly + add via admin/seller note or propose later
    assert.equal(holdNote.status, 400);

    // 1. Seller GET: never buyCost, accounting, profit, netProfit, platformFee, or lines[].buyPrice; totals present
    const sGet = await s.call('GET', '/api/v1/workflow/orders/ord_s1_1', { token: seller.token });
    assert.equal(sGet.status, 200);
    assert.equal(sGet.json.order.buyCost, undefined);
    assert.equal(sGet.json.order.profit, undefined);
    assert.equal(sGet.json.order.netProfit, undefined);
    assert.equal(sGet.json.order.platformFee, undefined);
    assert.equal(sGet.json.order.accounting, undefined);
    assert.equal(sGet.json.order.lines[0].buyPrice, undefined);
    assert.equal(sGet.json.order.phone, '09161234567');
    assert.ok(sGet.json.totals && sGet.json.totals.finalAmount === 4185000);

    // 2. Packer GET: masked phone/address, NO financial fields or unitPrice/totals, supplier preserved
    const pGet = await s.call('GET', '/api/v1/workflow/orders/ord_s1_1', { token: packer.token });
    assert.equal(pGet.status, 200);
    assert.equal(pGet.json.order.phone, '***');
    assert.equal(pGet.json.order.displayPhone, '***');
    assert.equal(pGet.json.order.address, '***');
    assert.equal(pGet.json.order.amount, undefined);
    assert.equal(pGet.json.order.amountToman, undefined);
    assert.equal(pGet.json.order.paidAmount, undefined);
    assert.equal(pGet.json.order.discountAmount, undefined);
    assert.equal(pGet.json.order.remaining, undefined);
    assert.equal(pGet.json.order.payMethod, undefined);
    assert.equal(pGet.json.order.buyCost, undefined);
    assert.equal(pGet.json.order.profit, undefined);
    assert.equal(pGet.json.order.platformFee, undefined);
    assert.equal(pGet.json.totals, undefined);
    assert.equal(pGet.json.order.lines[0].unitPrice, undefined);
    assert.equal(pGet.json.order.lines[0].buyPrice, undefined);
    assert.equal(pGet.json.order.lines[0].supplier, 'امپراطور چرم');

    // 3. Accountant GET BEFORE accounting stage: NO financial fields, NO totals, receipt download 403
    const aEarly = await s.call('GET', '/api/v1/workflow/orders/ord_s1_1', { token: acc.accessToken });
    assert.equal(aEarly.status, 200);
    assert.equal(aEarly.json.totals, undefined);
    assert.equal(aEarly.json.order.amount, undefined);
    assert.equal(aEarly.json.order.amountToman, undefined);
    assert.equal(aEarly.json.order.paidAmount, undefined);
    assert.equal(aEarly.json.order.buyCost, undefined);
    assert.equal(aEarly.json.order.profit, undefined);
    assert.equal(aEarly.json.order.platformFee, undefined);
    assert.equal(aEarly.json.order.accounting, undefined);

    const aEarlyDl = await fetch(`${s.base}/api/v1/workflow/attachments/${rcptId}`, {
      headers: { Authorization: `Bearer ${acc.accessToken}` },
    });
    assert.equal(aEarlyDl.status, 403, 'Accountant must not download payment_receipt before accounting stage');

    // 4. Premature close rejected at awaiting_warehouse
    const closeEarly1 = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: admin.accessToken,
      body: { action: 'accountant_close', note: 'تلاش برای بستن زودهنگام', expectedWfVersion: aEarly.json.workflow.wfVersion },
    });
    assert.equal(closeEarly1.status, 400);
    assert.match(closeEarly1.json.error || '', /پس از ثبت ارسال/);

    // 5. Warehouse approve → awaiting_accounting_review
    const wApp = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: packer.token,
      body: { action: 'warehouse_approve', expectedWfVersion: pGet.json.workflow.wfVersion },
    });
    assert.equal(wApp.status, 200);
    assert.equal(wApp.json.workflow.stage, 'awaiting_accounting_review');
    assert.equal(wApp.json.order.amountToman, undefined);

    // 6. Accountant at awaiting_accounting_review: CAN see totals, buyCost, platformFee, and download receipt
    const aRev = await s.call('GET', '/api/v1/workflow/orders/ord_s1_1', { token: acc.accessToken });
    assert.equal(aRev.status, 200);
    assert.ok(aRev.json.totals && aRev.json.totals.finalAmount === 4185000);
    assert.equal(aRev.json.order.buyCost, 2400000);
    assert.equal(aRev.json.order.platformFee, 285000);
    const aRevDl = await fetch(`${s.base}/api/v1/workflow/attachments/${rcptId}`, {
      headers: { Authorization: `Bearer ${acc.accessToken}` },
    });
    assert.equal(aRevDl.status, 200, 'Accountant must be able to download payment_receipt at accounting stage');

    // Premature close rejected at awaiting_accounting_review
    const closeEarly2 = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_close', expectedWfVersion: aRev.json.workflow.wfVersion },
    });
    assert.equal(closeEarly2.status, 400);

    // 7. Accountant verify → ready_to_pack
    const aVer = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_verify_order', expectedWfVersion: aRev.json.workflow.wfVersion },
    });
    assert.equal(aVer.status, 200);
    assert.equal(aVer.json.workflow.stage, 'ready_to_pack');

    // Premature close rejected at ready_to_pack
    const closeEarly3 = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_close', expectedWfVersion: aVer.json.workflow.wfVersion },
    });
    assert.equal(closeEarly3.status, 400);

    // 8. Dispatch by packer (even with postageCost passed, packer event must NOT leak postageCost)
    const disp = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: packer.token,
      body: { action: 'dispatch_ship', carrierId: 'post', barcode: '112233445566778899001122', postageCost: 85000, expectedWfVersion: aVer.json.workflow.wfVersion },
    });
    assert.equal(disp.status, 200);
    assert.equal(disp.json.workflow.stage, 'shipped_awaiting_close');
    assert.equal(disp.json.event.postageCost, undefined, 'Packer transition event must not leak postageCost');

    // 9. Close allowed now after dispatch
    const closed = await s.call('POST', '/api/v1/workflow/orders/ord_s1_1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_close', note: 'ارسال و تسویه تکمیل شد', expectedWfVersion: disp.json.workflow.wfVersion },
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.json.workflow.stage, 'closed');
  } finally {
    await s.stop();
  }
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed'
  : !executablePath
    ? 'Chromium binary not found'
    : false;

test('Stage 1 UI + Screenshots: full-screen dossier per role/stage/theme at 360px & 390px + register no bottom back button', { skip: pwSkipReason, timeout: 180000 }, async () => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const s = await startServer(tmp());
  let browser = null;
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const seller = await makeUser(s, admin.accessToken, { email: 'seller-ui@s1.test', name: 'زهرا', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'packer-ui@s1.test', name: 'رضا', role: 'packer' });

    // Seed 4 orders at distinct stages
    const baseLines = [
      { name: 'کتانی اسپرت مردانه', color: 'مشکی', size: '42', qty: 1, unitPrice: 4335000, buyPrice: 2400000, supplier: 'امپراطور چرم' },
    ];
    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            {
              id: 'ui_wh', oc: 10025, code: '10025', customerName: 'احمد رضایی', phone: '09161234567', city: 'اهواز',
              address: 'خیابان نادری، پلاک ۲۴', seller: 'زهرا', ownerUserId: seller.id, status: 'pending',
              product: 'کتانی اسپرت مردانه', color: 'مشکی', size: '42', qty: 1,
              amountToman: 4185000, paidAmount: 2000000, discountAmount: 150000, payMethod: 'کارت به کارت',
              buyCost: 2400000, profit: 1500000, platformFee: 285000, lines: baseLines, note: 'با جعبه محکم ارسال شود.',
            },
            {
              id: 'ui_acc', oc: 10026, code: '10026', customerName: 'مریم کریمی', phone: '09123334455', city: 'تهران',
              address: 'ولیعصر، کوچه بهار، پلاک ۸', seller: 'زهرا', ownerUserId: seller.id, status: 'pending',
              product: 'کیف دوشی چرم', color: 'عسلی', size: '', qty: 1,
              amountToman: 3250000, paidAmount: 3250000, discountAmount: 0, payMethod: 'کارت به کارت',
              buyCost: 1900000, profit: 1150000, platformFee: 200000,
              lines: [{ name: 'کیف دوشی چرم', color: 'عسلی', qty: 1, unitPrice: 3250000, buyPrice: 1900000, supplier: 'کارگاه تبریز' }],
            },
            {
              id: 'ui_ready', oc: 10027, code: '10027', customerName: 'علی محمدی', phone: '09357778899', city: 'شیراز',
              address: 'بلوار چمران، پلاک ۱۰۲', seller: 'زهرا', ownerUserId: seller.id, status: 'pending',
              product: 'کمربند چرم طبیعی', color: 'قهوه‌ای', size: '110', qty: 2,
              amountToman: 1600000, paidAmount: 1600000, discountAmount: 0, payMethod: 'کارت به کارت',
              buyCost: 900000, profit: 600000, platformFee: 100000,
              lines: [{ name: 'کمربند چرم طبیعی', color: 'قهوه‌ای', size: '110', qty: 2, unitPrice: 800000, buyPrice: 450000, supplier: 'امپراطور چرم' }],
            },
            {
              id: 'ui_ship', oc: 10028, code: '10028', customerName: 'سارا حسینی', phone: '09139990011', city: 'اصفهان',
              address: 'خیابان چهارباغ، پلاک ۵', seller: 'زهرا', ownerUserId: seller.id, status: 'pending',
              product: 'کفش کلاسیک مردانه', color: 'مشکی', size: '43', qty: 1,
              amountToman: 4850000, paidAmount: 4850000, discountAmount: 0, payMethod: 'پرداخت آنلاین',
              buyCost: 2900000, profit: 1650000, platformFee: 300000,
              lines: [{ name: 'کفش کلاسیک مردانه', color: 'مشکی', size: '43', qty: 1, unitPrice: 4850000, buyPrice: 2900000, supplier: 'کارگاه تبریز' }],
            },
          ],
        },
      },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    const getWfV = async (id) => (await s.call('GET', `/api/v1/workflow/orders/${id}`, { token: admin.accessToken })).json.workflow.wfVersion;

    // Move ui_acc -> awaiting_accounting_review
    const a1 = await s.call('POST', '/api/v1/workflow/orders/ui_acc/transition', {
      token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: await getWfV('ui_acc') },
    });
    assert.equal(a1.status, 200, JSON.stringify(a1.json));
    // Move ui_ready -> ready_to_pack
    const r1 = await s.call('POST', '/api/v1/workflow/orders/ui_ready/transition', {
      token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: await getWfV('ui_ready') },
    });
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    const r2 = await s.call('POST', '/api/v1/workflow/orders/ui_ready/transition', {
      token: acc.accessToken, body: { action: 'accountant_verify_order', expectedWfVersion: r1.json.workflow.wfVersion },
    });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    // Move ui_ship -> shipped_awaiting_close
    const s1 = await s.call('POST', '/api/v1/workflow/orders/ui_ship/transition', {
      token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: await getWfV('ui_ship') },
    });
    assert.equal(s1.status, 200, JSON.stringify(s1.json));
    const s2 = await s.call('POST', '/api/v1/workflow/orders/ui_ship/transition', {
      token: acc.accessToken, body: { action: 'accountant_verify_order', expectedWfVersion: s1.json.workflow.wfVersion },
    });
    assert.equal(s2.status, 200, JSON.stringify(s2.json));
    const s3 = await s.call('POST', '/api/v1/workflow/orders/ui_ship/transition', {
      token: packer.token, body: { action: 'dispatch_ship', carrierId: 'post', barcode: '445566778899001122334455', expectedWfVersion: s2.json.workflow.wfVersion },
    });
    assert.equal(s3.status, 200, JSON.stringify(s3.json));

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const openRolePage = async ({ email, password, width = 360, height = 780, theme = 'light' }) => {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(s.base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate-email', { state: 'visible', timeout: 15000 });
      await page.fill('#gate-email', email);
      await page.fill('#gate-pass', password);
      await page.click('#gate-btn');
      await page.waitForFunction(() => {
        const g = document.querySelector('#login-gate');
        return (!g || g.hidden || getComputedStyle(g).display === 'none') && Boolean(document.querySelector('#view-root > *'));
      }, { timeout: 15000 });
      await page.evaluate(async (t) => {
        const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
        applyThemeAppearance({ preset: 'espresso', themeMode: t });
      }, theme);
      await page.waitForTimeout(120);
      return { context, page, errors };
    };

    const assertDossierInvariants = async (page, label, { expectCloseBtn = false } = {}) => {
      const res = await page.evaluate(() => {
        const ov = document.querySelector('#wf-dossier-page');
        if (!ov) return { ok: false, reason: 'missing #wf-dossier-page' };
        const cs = getComputedStyle(ov);
        const rect = ov.getBoundingClientRect();
        const body = ov.querySelector('.wfd-body');
        const txt = ov.textContent || '';
        const emojiMatch = txt.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu);
        const nodes = [...ov.querySelectorAll('.wfd-step-label')].map((el) => el.textContent.trim());
        const ordTop = (sel) => {
          const el = ov.querySelector(sel);
          return el ? el.getBoundingClientRect().top : -1;
        };
        const historyEl = ov.querySelector('#wfd-history-card');
        const btns = [...ov.querySelectorAll('button')];
        const badUserSelect = btns.filter((b) => getComputedStyle(b).userSelect !== 'none' && getComputedStyle(b).webkitUserSelect !== 'none').length;
        return {
          ok: true,
          position: cs.position,
          fullWidth: rect.width >= window.innerWidth - 1,
          fullHeight: rect.height >= window.innerHeight - 1,
          overflow: ov.scrollWidth > window.innerWidth + 1 || (body && body.scrollWidth > body.clientWidth + 1),
          emojiMatch: emojiMatch ? [...new Set(emojiMatch)].join(',') : '',
          hasV1: txt.includes('نسخه ۱') || txt.includes('نسخه 1'),
          hasStage4Box: txt.includes('مرحله ۴ (جداگانه)') || txt.includes('مرحله 4 (جداگانه)'),
          hasUnknownOwner: txt.includes('مسئول: نامشخص'),
          stepLabels: nodes,
          orderHeader: ordTop('.wfd-header'),
          orderCust: ordTop('.wfd-cust-card'),
          orderStep: ordTop('.wfd-stepper'),
          orderAction: ordTop('#wfd-my-action'),
          orderProds: ordTop('#wfd-products-card'),
          orderHist: ordTop('#wfd-history-card'),
          historyOpen: Boolean(historyEl?.open),
          hasCloseBtn: Boolean(ov.querySelector('[data-wf-act="accountant_close"]')),
          badUserSelect,
          text: txt,
        };
      });
      assert.equal(res.ok, true, `${label}: ${res.reason}`);
      assert.equal(res.position, 'fixed', `${label}: dossier must be position: fixed`);
      assert.equal(res.fullWidth, true, `${label}: dossier must fill viewport width`);
      assert.equal(res.fullHeight, true, `${label}: dossier must fill viewport height`);
      assert.equal(res.overflow, false, `${label}: horizontal overflow detected`);
      assert.equal(res.emojiMatch, '', `${label}: emoji found in dossier: ${res.emojiMatch}`);
      assert.equal(res.hasV1, false, `${label}: «نسخه ۱» label must be removed`);
      assert.equal(res.hasStage4Box, false, `${label}: stage 4 duration box must be removed`);
      assert.equal(res.hasUnknownOwner, false, `${label}: «مسئول: نامشخص» must be removed`);
      assert.deepEqual(res.stepLabels, ['ثبت', 'انبار', 'حسابداری', 'ارسال', 'پیگیری'], `${label}: stepper must have 5 exact steps`);
      assert.ok(res.orderHeader < res.orderCust, `${label}: header before customer`);
      assert.ok(res.orderCust < res.orderStep, `${label}: customer before stepper`);
      assert.ok(res.orderStep < res.orderAction, `${label}: stepper before action`);
      assert.ok(res.orderAction < res.orderProds, `${label}: action before products`);
      assert.ok(res.orderProds < res.orderHist, `${label}: products before history`);
      assert.equal(res.historyOpen, false, `${label}: history must be collapsed by default`);
      assert.equal(res.badUserSelect, 0, `${label}: all buttons must have user-select: none`);
      assert.equal(res.hasCloseBtn, expectCloseBtn, `${label}: unexpected بستن نهایی پرونده button visibility`);
      return res.text;
    };

    const scenarios = [
      { file: 'stage1_admin_warehouse_360_light.png', email: OWNER.email, password: OWNER.password, orderId: 'ui_wh', width: 360, theme: 'light', expectCloseBtn: false },
      { file: 'stage1_admin_warehouse_360_dark.png', email: OWNER.email, password: OWNER.password, orderId: 'ui_wh', width: 360, theme: 'dark', expectCloseBtn: false },
      { file: 'stage1_packer_warehouse_360_light.png', email: packer.email, password: packer.password, orderId: 'ui_wh', width: 360, theme: 'light', expectCloseBtn: false, check: (t) => {
        assert.equal(t.includes('09161234567'), false, 'Packer must not see phone');
        assert.equal(t.includes('خیابان نادری'), false, 'Packer must not see address');
        assert.equal(t.includes('تومان'), false, 'Packer must not see amounts');
        assert.equal(t.includes('قیمت خرید'), false, 'Packer must not see buyCost');
        assert.equal(t.includes('سود'), false, 'Packer must not see profit');
        assert.ok(t.includes('امپراطور چرم'), 'Packer must see supplier');
      } },
      { file: 'stage1_packer_ready_390_dark.png', email: packer.email, password: packer.password, orderId: 'ui_ready', width: 390, theme: 'dark', expectCloseBtn: false },
      { file: 'stage1_seller_warehouse_360_light.png', email: seller.email, password: seller.password, orderId: 'ui_wh', width: 360, theme: 'light', expectCloseBtn: false, check: (t) => {
        assert.equal(t.includes('قیمت خرید'), false, 'Seller must not see buyCost');
        assert.equal(t.includes('سود'), false, 'Seller must not see profit');
        assert.equal(t.includes('سهم پلتفرم'), false, 'Seller must not see platformFee');
        assert.ok(t.includes('مبلغ کل'), 'Seller must see total amount');
      } },
      { file: 'stage1_accountant_warehouse_360_light.png', email: ACC.email, password: ACC.password, orderId: 'ui_wh', width: 360, theme: 'light', expectCloseBtn: false, check: (t) => {
        assert.equal(t.includes('قیمت خرید'), false, 'Accountant before accounting stage must not see buyCost');
        assert.equal(t.includes('تأیید مالی'), false, 'Accountant before accounting stage must not see approve button');
      } },
      { file: 'stage1_accountant_review_390_light.png', email: ACC.email, password: ACC.password, orderId: 'ui_acc', width: 390, theme: 'light', expectCloseBtn: false, check: (t) => {
        assert.ok(t.includes('جزئیات مالی'), 'Accountant at accounting stage must see financial card');
        assert.ok(t.includes('تأیید مالی'), 'Accountant at accounting stage must see approve button');
      } },
      { file: 'stage1_accountant_review_390_dark.png', email: ACC.email, password: ACC.password, orderId: 'ui_acc', width: 390, theme: 'dark', expectCloseBtn: false },
      { file: 'stage1_admin_shipped_360_light.png', email: OWNER.email, password: OWNER.password, orderId: 'ui_ship', width: 360, theme: 'light', expectCloseBtn: true },
      { file: 'stage1_admin_shipped_390_dark.png', email: OWNER.email, password: OWNER.password, orderId: 'ui_ship', width: 390, theme: 'dark', expectCloseBtn: true },
    ];

    for (const sc of scenarios) {
      const { context, page, errors } = await openRolePage({ email: sc.email, password: sc.password, width: sc.width, height: 800, theme: sc.theme });
      try {
        await page.evaluate(async (id) => {
          const [{ openOrderWorkflowModal }, { store }] = await Promise.all([
            import('/src/modules/packingWorkflowModal.js'),
            import('/src/core/store.js'),
          ]);
          await openOrderWorkflowModal({ store }, id);
        }, sc.orderId);
        await page.waitForSelector('#wf-dossier-page', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(180);
        const text = await assertDossierInvariants(page, sc.file, { expectCloseBtn: sc.expectCloseBtn });
        if (sc.check) sc.check(text);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, sc.file), fullPage: false });
        assert.deepEqual(errors, [], `${sc.file} page errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }

    // Also verify & screenshot Register Order page has NO bottom back button (#reg-cancel-btn)
    const { context: regCtx, page: regPage, errors: regErrs } = await openRolePage({ email: OWNER.email, password: OWNER.password, width: 360, height: 800, theme: 'light' });
    try {
      await regPage.click('[data-today-act="new-order"]');
      await regPage.waitForSelector('#wf-v2-register-page', { state: 'visible', timeout: 10000 });
      await regPage.waitForTimeout(180);
      const regMeta = await regPage.evaluate(() => ({
        hasBottomBack: Boolean(document.querySelector('#reg-cancel-btn')),
        hasHeaderBack: Boolean(document.querySelector('#reg-close-btn')),
        submitUserSelect: getComputedStyle(document.querySelector('#reg-submit-btn')).userSelect,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }));
      assert.equal(regMeta.hasBottomBack, false, 'Register order must not have bottom back button');
      assert.equal(regMeta.hasHeaderBack, true, 'Register order must keep header back button');
      assert.equal(regMeta.submitUserSelect, 'none', 'Register submit button must have user-select: none');
      assert.equal(regMeta.overflow, false, 'Register order must have zero horizontal overflow');
      await regPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage1_register_no_back_360_light.png'), fullPage: false });
      assert.deepEqual(regErrs, [], `Register page errors: ${regErrs.join('; ')}`);
    } finally {
      await regCtx.close();
    }
  } finally {
    if (browser) await browser.close();
    await s.stop();
  }
});
