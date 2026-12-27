import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyWorkflowTransition, computeOrderTotalsServer } from '../server/workflowEngine.mjs';

let chromium = null;
try { ({ chromium } = await import('playwright-core')); } catch { chromium = null; }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOT_DIR = path.join(ROOT, '.aistudio/artifacts/brain/0782129c-255b-4ee5-b6c7-c47d57ab5141');

const OWNER = { email: 'owner@s2.test', password: 'Owner-S2-Pass-2026-xK9' };
const ACC = { email: 'acc@s2.test', password: 'Acc-S2-Pass-2026-mP2' };
const STRONG = 'Sample-S2-Pass-1234-ab';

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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 's2-mytasks-'));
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
    return { status: r.status, json };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, dataDir, call, stop };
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

async function seedOrders(s, adminTok, sellerA, sellerB, packer, acc) {
  const mkOrd = (id, oc, customerName, phone, city, owner, sellerName, product) => ({
    id,
    oc,
    code: String(oc),
    customerName,
    phone,
    city,
    address: `خیابان اصلی ${oc}، پلاک ۱۲`,
    seller: sellerName,
    ownerUserId: owner.id,
    status: 'pending',
    product,
    color: 'مشکی',
    size: '42',
    qty: 1,
    amountToman: 3500000,
    paidAmount: 2000000,
    discountAmount: 100000,
    payMethod: 'کارت به کارت',
    buyCost: 2100000,
    profit: 1200000,
    netProfit: 1000000,
    platformFee: 200000,
    accounting: { cost: 2100000, profit: 1200000 },
    lines: [{ name: product, color: 'مشکی', size: '42', qty: 1, unitPrice: 3600000, buyPrice: 2100000, supplier: 'امپراطور چرم' }],
  });

  const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
    token: adminTok,
    body: {
      publicPart: {
        schemaVersion: 5,
        orders: [
          mkOrd('mt_wh', 20101, 'احمد رضایی', '09161112233', 'اهواز', sellerA, sellerA.name, 'کتانی اسپرت'),
          mkOrd('mt_ready', 20102, 'علی محمدی', '09123334455', 'تهران', sellerA, sellerA.name, 'کیف دوشی چرم'),
          mkOrd('mt_acc', 20103, 'مریم کریمی', '09357778899', 'شیراز', sellerA, sellerA.name, 'کمربند طبیعی'),
          mkOrd('mt_sel_a', 20104, 'سارا حسینی', '09139990011', 'اصفهان', sellerA, sellerA.name, 'کفش کلاسیک'),
          mkOrd('mt_sel_b', 20105, 'رضا کاظمی', '09152223344', 'مشهد', sellerB, sellerB.name, 'بوت چرم'),
          mkOrd('mt_overdue', 20106, 'حسین نادری', '09174445566', 'تبریز', sellerA, sellerA.name, 'کیف پول چرم'),
        ],
      },
    },
  });
  assert.equal(seed.status, 200, JSON.stringify(seed.json));

  const getWfV = async (id) => (await s.call('GET', `/api/v1/workflow/orders/${id}`, { token: adminTok })).json.workflow.wfVersion;

  // Move mt_ready -> ready_to_pack
  const r1 = await s.call('POST', '/api/v1/workflow/orders/mt_ready/transition', {
    token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: await getWfV('mt_ready') },
  });
  assert.equal(r1.status, 200);
  assert.equal((await s.call('POST', '/api/v1/workflow/orders/mt_ready/transition', {
    token: acc.accessToken, body: { action: 'accountant_verify_order', expectedWfVersion: r1.json.workflow.wfVersion },
  })).status, 200);

  // Move mt_acc -> awaiting_accounting_review
  assert.equal((await s.call('POST', '/api/v1/workflow/orders/mt_acc/transition', {
    token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: await getWfV('mt_acc') },
  })).status, 200);

  // Move mt_sel_a & mt_sel_b -> with_seller
  assert.equal((await s.call('POST', '/api/v1/workflow/orders/mt_sel_a/transition', {
    token: packer.token, body: { action: 'warehouse_reject', reason: 'ناموجودی سایز ۴۲', expectedWfVersion: await getWfV('mt_sel_a') },
  })).status, 200);
  assert.equal((await s.call('POST', '/api/v1/workflow/orders/mt_sel_b/transition', {
    token: packer.token, body: { action: 'warehouse_reject', reason: 'خرابی جزئی کالا', expectedWfVersion: await getWfV('mt_sel_b') },
  })).status, 200);

  // Backdate mt_overdue stageEnteredAt so it's strictly overdue (>12h) for admin
  // Read db.json, update mt_overdue only, write back — wait: trigger via admin setting SLA=1h? No, easier: set stageEnteredAt in db file directly while idle
  const dbPath = path.join(s.dataDir, 'db.json');
  if (fs.existsSync(dbPath)) {
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    const ord = db.publicPart.orders.find((o) => o.id === 'mt_overdue');
    if (ord) {
      ord.workflow = ord.workflow || { stage: 'awaiting_warehouse', wfVersion: 1, events: [] };
      ord.workflow.stageEnteredAt = Date.now() - 48 * 3600_000;
      fs.writeFileSync(dbPath, JSON.stringify(db));
    }
  }
}

test('Stage 2 API: GET /api/v1/workflow/my-tasks strictly filters by role/ownership and enforces privacy', { timeout: 30000 }, async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const sellerA = await makeUser(s, admin.accessToken, { email: 'sa@s2.test', name: 'زهرا', role: 'staff' });
    const sellerB = await makeUser(s, admin.accessToken, { email: 'sb@s2.test', name: 'نازنین', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'pk@s2.test', name: 'رضا', role: 'packer' });

    await seedOrders(s, admin.accessToken, sellerA, sellerB, packer, acc);

    // 1. Packer: mt_wh, mt_ready, mt_overdue only; overdue sorted first; NO phone/address/financials
    const pkRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: packer.token });
    assert.equal(pkRes.status, 200);
    const pkIds = pkRes.json.items.map((x) => x.orderId).sort();
    assert.deepEqual(pkIds, ['mt_overdue', 'mt_ready', 'mt_wh']);
    assert.equal(pkRes.json.items[0].orderId, 'mt_overdue', 'Overdue item should sort first');
    for (const it of pkRes.json.items) {
      assert.equal(it.order.phone, '***');
      assert.equal(it.order.displayPhone, '***');
      assert.equal(it.order.address, '***');
      assert.equal(it.order.amountToman, undefined);
      assert.equal(it.order.paidAmount, undefined);
      assert.equal(it.order.buyCost, undefined);
      assert.equal(it.order.profit, undefined);
      assert.equal(it.order.platformFee, undefined);
      assert.equal(it.order.lines[0].unitPrice, undefined);
      assert.equal(it.order.lines[0].buyPrice, undefined);
    }

    // 2. Accountant: mt_acc only
    const accRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: acc.accessToken });
    assert.equal(accRes.status, 200);
    assert.deepEqual(accRes.json.items.map((x) => x.orderId), ['mt_acc']);

    // 3. Seller A: ONLY mt_sel_a (NOT mt_sel_b, NOT mt_wh, NOT mt_acc); NO buyCost/profit/platformFee
    const saRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: sellerA.token });
    assert.equal(saRes.status, 200);
    assert.deepEqual(saRes.json.items.map((x) => x.orderId), ['mt_sel_a']);
    assert.equal(saRes.json.items[0].order.buyCost, undefined);
    assert.equal(saRes.json.items[0].order.profit, undefined);
    assert.equal(saRes.json.items[0].order.netProfit, undefined);
    assert.equal(saRes.json.items[0].order.platformFee, undefined);
    assert.equal(saRes.json.items[0].order.accounting, undefined);
    assert.equal(saRes.json.items[0].order.lines[0].buyPrice, undefined);

    // 4. Seller B: ONLY mt_sel_b
    const sbRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: sellerB.token });
    assert.equal(sbRes.status, 200);
    assert.deepEqual(sbRes.json.items.map((x) => x.orderId), ['mt_sel_b']);

    // 5. Admin: overdue first (kind: 'overdue'), then the 5 review stages (kind: 'review'); excludes awaiting_warehouse & ready_to_pack
    const admRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: admin.accessToken });
    assert.equal(admRes.status, 200);
    assert.equal(admRes.json.items[0].orderId, 'mt_overdue');
    assert.equal(admRes.json.items[0].overdue, true);
    assert.equal(admRes.json.items[0].kind, 'overdue');
    const admIds = admRes.json.items.map((x) => x.orderId).sort();
    assert.deepEqual(admIds, ['mt_acc', 'mt_overdue', 'mt_sel_a', 'mt_sel_b']);
    for (const it of admRes.json.items.slice(1)) {
      assert.equal(it.overdue, false);
      assert.equal(it.kind, 'review');
    }

    // 6. After packer approves mt_wh, it disappears from packer and moves to accountant
    const whV = (await s.call('GET', '/api/v1/workflow/orders/mt_wh', { token: packer.token })).json.workflow.wfVersion;
    assert.equal((await s.call('POST', '/api/v1/workflow/orders/mt_wh/transition', {
      token: packer.token, body: { action: 'warehouse_approve', expectedWfVersion: whV },
    })).status, 200);

    const pkAfter = await s.call('GET', '/api/v1/workflow/my-tasks', { token: packer.token });
    assert.equal(pkAfter.json.items.some((x) => x.orderId === 'mt_wh'), false);
    const accAfter = await s.call('GET', '/api/v1/workflow/my-tasks', { token: acc.accessToken });
    assert.equal(accAfter.json.items.some((x) => x.orderId === 'mt_wh'), true);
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

test('Stage 2 UI + Screenshots: floating My Tasks card, 10-min snooze pill, overlay guards, auto-dismiss after action', { skip: pwSkipReason, timeout: 180000 }, async () => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const s = await startServer(tmp());
  let browser = null;
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const sellerA = await makeUser(s, admin.accessToken, { email: 'sa-ui@s2.test', name: 'زهرا', role: 'staff' });
    const sellerB = await makeUser(s, admin.accessToken, { email: 'sb-ui@s2.test', name: 'نازنین', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'pk-ui@s2.test', name: 'رضا', role: 'packer' });
    await seedOrders(s, admin.accessToken, sellerA, sellerB, packer, acc);

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const loginBrowser = async ({ email, password, width = 360, height = 800, theme = 'light' }) => {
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
      await page.waitForSelector('#my-tasks-float.is-card', { state: 'visible', timeout: 12000 });
      await page.waitForTimeout(220);
      return { context, page, errors };
    };

    // 1. Admin overdue at 390px dark (before packer approves mt_overdue)
    {
      const { context, page, errors } = await loginBrowser({ email: OWNER.email, password: OWNER.password, width: 390, theme: 'dark' });
      try {
        const txt = await page.locator('#my-tasks-float').textContent();
        assert.match(txt, /حسین نادری/);
        assert.match(txt, /دیرکرد/);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_admin_overdue_390_dark.png'), fullPage: false });
        assert.deepEqual(errors, [], `Admin errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }

    // 2. Seller A at 390px light
    {
      const { context, page, errors } = await loginBrowser({ email: sellerA.email, password: sellerA.password, width: 390, theme: 'light' });
      try {
        const txt = await page.locator('#my-tasks-float').textContent();
        assert.match(txt, /سارا حسینی/);
        assert.equal(txt.includes('رضا کاظمی'), false, 'Seller A must never see Seller B customer');
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_seller_390_light.png'), fullPage: false });
        assert.deepEqual(errors, [], `Seller errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }

    // 3. Accountant at 360px dark
    {
      const { context, page, errors } = await loginBrowser({ email: ACC.email, password: ACC.password, width: 360, theme: 'dark' });
      try {
        const txt = await page.locator('#my-tasks-float').textContent();
        assert.match(txt, /مریم کریمی/);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_accountant_360_dark.png'), fullPage: false });
        assert.deepEqual(errors, [], `Accountant errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }

    // 4. Packer at 360px light + dark + snooze pill + overlay guard + action auto-update
    {
      const { context, page, errors } = await loginBrowser({ email: packer.email, password: packer.password, width: 360, theme: 'light' });
      try {
        const info = await page.evaluate(() => {
          const el = document.querySelector('#my-tasks-float');
          const bnav = document.querySelector('.bottom-nav');
          const elRect = el.getBoundingClientRect();
          const bRect = bnav && getComputedStyle(bnav).display !== 'none' ? bnav.getBoundingClientRect() : null;
          const txt = el.textContent || '';
          const emojiMatch = txt.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu);
          return {
            txt,
            emojiMatch: emojiMatch ? emojiMatch.join(',') : '',
            aboveNav: bRect ? elRect.bottom <= bRect.top + 2 : true,
            noOverflow: el.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1,
            openBtnUserSelect: getComputedStyle(el.querySelector('.mt-btn-open')).userSelect,
          };
        });
        assert.match(info.txt, /منتظر شماست/);
        assert.match(info.txt, /\+۲ دیگر/);
        assert.equal(info.emojiMatch, '', `Unexpected emoji in floating card: ${info.emojiMatch}`);
        assert.equal(info.aboveNav, true, 'Floating card must sit above bottom-nav');
        assert.equal(info.noOverflow, true, 'Zero horizontal overflow');
        assert.equal(info.openBtnUserSelect, 'none', 'Open button must have user-select: none');
        assert.equal(info.txt.includes('09174445566'), false, 'Packer card must not contain phone');
        assert.equal(info.txt.includes('تومان'), false, 'Packer card must not contain amount');
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_packer_360_light.png'), fullPage: false });

        // Dark mode
        await page.evaluate(async () => {
          const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
          applyThemeAppearance({ preset: 'espresso', themeMode: 'dark' });
        });
        await page.waitForTimeout(160);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_packer_360_dark.png'), fullPage: false });

        // Switch back to light, test Snooze «بعداً» -> pill
        await page.evaluate(async () => {
          const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
          applyThemeAppearance({ preset: 'espresso', themeMode: 'light' });
        });
        await page.click('[data-mt-snooze]');
        await page.waitForSelector('#my-tasks-float.is-pill', { state: 'visible', timeout: 5000 });
        await page.waitForTimeout(300);
        const pillWrap = await page.evaluate(() => {
          const el = document.querySelector('#my-tasks-float.is-pill');
          const cs = el ? getComputedStyle(el) : null;
          return { bg: cs?.backgroundColor, bw: cs?.borderTopWidth, shadow: cs?.boxShadow, pad: cs?.paddingTop };
        });
        assert.equal(pillWrap.bg, 'rgba(0, 0, 0, 0)', `Snoozed pill wrapper must be transparent, got ${pillWrap.bg}`);
        assert.equal(pillWrap.bw, '0px', `Snoozed pill wrapper must have no border, got ${pillWrap.bw}`);
        assert.equal(pillWrap.shadow, 'none', `Snoozed pill wrapper must have no shadow, got ${pillWrap.shadow}`);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'stage2_mytasks_pill_360_light.png'), fullPage: false });

        // Tap pill -> expands back to full card
        await page.click('[data-mt-expand]');
        await page.waitForSelector('#my-tasks-float.is-card', { state: 'visible', timeout: 5000 });

        // Overlay guard: simulated dialog / register page / camera hides floating card immediately
        await page.evaluate(() => {
          const fakeCam = document.createElement('div');
          fakeCam.id = 'test-cam-overlay';
          fakeCam.setAttribute('data-camera-open', '1');
          fakeCam.textContent = 'camera';
          document.body.appendChild(fakeCam);
        });
        await page.waitForFunction(() => document.querySelector('#my-tasks-float')?.hidden === true, { timeout: 3000 });
        await page.evaluate(() => document.querySelector('#test-cam-overlay')?.remove());
        await page.waitForFunction(() => document.querySelector('#my-tasks-float')?.hidden === false, { timeout: 3000 });

        // Click «باز کردن پرونده» -> dossier opens, floating card hides while open
        await page.click('[data-mt-open]');
        await page.waitForSelector('#wf-dossier-page', { state: 'visible', timeout: 10000 });
        assert.equal(await page.evaluate(() => document.querySelector('#my-tasks-float')?.hidden === true), true, 'Floating card must hide while dossier is open');

        // Perform warehouse_approve -> close dossier -> count decreases from 3 (+2) to 2 (+1)
        await page.click('[data-wf-act="warehouse_approve"]');
        await page.waitForTimeout(500);
        await page.click('#wf-hdr-close');
        await page.waitForFunction(() => !document.querySelector('#wf-dossier-page'), { timeout: 5000 });
        await page.waitForSelector('#my-tasks-float.is-card', { state: 'visible', timeout: 5000 });
        const afterTxt = await page.locator('#my-tasks-float').textContent();
        assert.match(afterTxt, /\+۱ دیگر/, 'Count must drop from +2 to +1 after completing warehouse_approve');
        assert.deepEqual(errors, [], `Packer errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await s.stop();
  }
});


test('Next10 Bug 6: explicitly assigned seller stage access is visible and permits only that stage action', { timeout: 30000 }, async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const sellerA = await makeUser(s, admin.accessToken, { email: 'stage-a@s2.test', name: 'فروشنده مرحله‌ای', role: 'staff' });
    const sellerB = await makeUser(s, admin.accessToken, { email: 'stage-b@s2.test', name: 'مالک سفارش', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'stage-pk@s2.test', name: 'انباردار', role: 'packer' });
    await seedOrders(s, admin.accessToken, sellerA, sellerB, packer, acc);

    const dbPath = path.join(s.dataDir, 'db.json');
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    db.publicPart.orders.push({
      id: 'mt_explicit_stage',
      oc: 20999,
      code: '20999',
      customerName: 'مشتری مرحله‌ای',
      phone: '09120009999',
      seller: sellerB.name,
      ownerUserId: sellerB.id,
      status: 'pending',
      product: 'کفش آزمایشی',
      amountToman: 2500000,
      buyCost: 1500000,
      lines: [{ lineId: 'ln_stage', name: 'کفش آزمایشی', qty: 1, unitPrice: 2500000, buyPrice: 1500000 }],
      workflow: { stage: 'awaiting_warehouse', wfVersion: 1, stageEnteredAt: Date.now(), events: [] },
    });
    fs.writeFileSync(dbPath, JSON.stringify(db));

    const settings = await s.call('PUT', '/api/v1/workflow/settings', {
      token: admin.accessToken,
      body: { stageAccess: { [sellerA.id]: ['stage_1_warehouse'] } },
    });
    assert.equal(settings.status, 200, JSON.stringify(settings.json));

    const visible = await s.call('GET', '/api/v1/workflow/orders/mt_explicit_stage', { token: sellerA.token });
    assert.equal(visible.status, 200, JSON.stringify(visible.json));
    assert.equal(visible.json.order.buyCost, undefined, 'Stage assignment must not expose hidden supplier cost');

    const tasks = await s.call('GET', '/api/v1/workflow/my-tasks', { token: sellerA.token });
    assert.equal(tasks.status, 200);
    assert.ok(tasks.json.items.some((item) => item.orderId === 'mt_explicit_stage'), 'Assigned stage must appear in seller my-tasks');
    const overview = await s.call('GET', '/api/v1/workflow/overview', { token: sellerA.token });
    assert.equal(overview.status, 200);
    assert.ok(overview.json.counts.review >= 1, 'Overview must count orders in the seller’s assigned stage');

    const ownerWithoutStage = await s.call('POST', '/api/v1/workflow/orders/mt_explicit_stage/transition', {
      token: sellerB.token,
      body: { action: 'warehouse_approve', expectedWfVersion: 1 },
    });
    assert.equal(ownerWithoutStage.status, 403, 'Order ownership alone must not grant warehouse-stage actions');

    const approved = await s.call('POST', '/api/v1/workflow/orders/mt_explicit_stage/transition', {
      token: sellerA.token,
      body: { action: 'warehouse_approve', expectedWfVersion: 1 },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.json.workflow.stage, 'awaiting_accounting_review');

    const tasksAfter = await s.call('GET', '/api/v1/workflow/my-tasks', { token: sellerA.token });
    assert.equal(tasksAfter.json.items.some((item) => item.orderId === 'mt_explicit_stage'), false, 'Stage assignment must stop exposing the order after it leaves the assigned stage');

    const outOfStage = await s.call('POST', '/api/v1/workflow/orders/mt_explicit_stage/transition', {
      token: sellerA.token,
      body: { action: 'accountant_verify_order', expectedWfVersion: 2 },
    });
    assert.equal(outOfStage.status, 403, 'Stage 1 assignment must not grant stage 2 actions');
  } finally {
    await s.stop();
  }
});

test('Next10 Bug 7: accountant price approval updates line totals; ambiguous multi-line price changes are rejected', () => {
  const accountant = { id: 'acc-1', email: 'accountant@test.local', role: 'accountant', name: 'حسابدار' };
  const singleLineOrder = {
    id: 'price-one',
    amount: 1000000,
    amountToman: 1000000,
    grossPrice: 1000000,
    discountAmount: 100000,
    lines: [{ lineId: 'line-1', name: 'کیف', qty: 1, unitPrice: 1000000 }],
    workflow: {
      stage: 'pending_accounting_approval',
      wfVersion: 1,
      events: [],
      proposedChange: { priceDiff: 500000, diffKind: 'extra', product: 'کیف جدید' },
    },
  };
  const approved = applyWorkflowTransition(
    singleLineOrder,
    { action: 'accountant_approve', expectedWfVersion: 1 },
    accountant,
    { now: 123456789 },
  );
  assert.equal(approved.ok, true, approved.error);
  assert.equal(approved.order.lines[0].unitPrice, 1500000);
  assert.equal(approved.order.grossPrice, 1500000);
  assert.equal(approved.order.amount, 1500000);
  assert.equal(computeOrderTotalsServer(approved.order).subtotal, 1500000);

  const multiLineOrder = {
    id: 'price-many',
    amount: 3000000,
    amountToman: 3000000,
    lines: [
      { lineId: 'line-a', name: 'کیف', qty: 1, unitPrice: 1000000 },
      { lineId: 'line-b', name: 'کفش', qty: 1, unitPrice: 2000000 },
    ],
    workflow: {
      stage: 'pending_accounting_approval',
      wfVersion: 1,
      events: [],
      proposedChange: { priceDiff: 500000, diffKind: 'extra' },
    },
  };
  const ambiguous = applyWorkflowTransition(
    multiLineOrder,
    { action: 'accountant_approve', expectedWfVersion: 1 },
    accountant,
    { now: 123456790 },
  );
  assert.equal(ambiguous.ok, false, 'Server must not guess which line a total price difference belongs to');
  assert.equal(ambiguous.status, 400);
});

test('Next10 Bug 7: packing dossier displays the Persian payment label from paymentMethod, not the obsolete payMethod field', () => {
  const source = fs.readFileSync(path.join(ROOT, 'web/src/modules/packingWorkflowModal.js'), 'utf8');
  assert.match(source, /PAYMENT_METHODS\[ord\.paymentMethod\]/);
  assert.doesNotMatch(source, /ord\.payMethod\s*\?/);
});


test('Next10 Bug 6: dossier UI fetches per-user stage access and shows only exact-stage seller actions', () => {
  const source = fs.readFileSync(path.join(ROOT, 'web/src/modules/packingWorkflowModal.js'), 'utf8');
  assert.match(source, /workflowApi\.getSettings\(ctx\.store\)/);
  assert.match(source, /myStageAccess\.includes\(key\)/);
  assert.match(source, /isSeller && hasStage\('stage_1_warehouse'\)/);
  assert.match(source, /isSeller && hasStage\('stage_2_accounting'\)/);
  assert.match(source, /isSeller && hasStage\('stage_3_shipping'\)/);
  assert.match(source, /isSeller && hasStage\('stage_4_after_sales'\)/);
  assert.match(source, /const postageNum = isAdminOrAcc/);
  assert.match(source, /\$\{isAdmin \? `/);
  assert.match(source, /\(isPacker \|\| isAdmin\) \? `/);
});
