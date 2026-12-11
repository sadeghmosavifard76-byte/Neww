#!/usr/bin/env node
/**
 * Real-Chromium 6x-CPU startup & page-navigation benchmark (CDP).
 *
 * Uses a purely synthetic ~10 MB dataset matching production scale:
 *   - 7,200 orders (active + archived)
 *   - 4,800 customers
 *   - 2,000 calls
 *   - 3,000 parcels + expenses + team/support chat + legacyArchive
 * No real customer data is stored or committed.
 *
 * Usage:
 *   node scripts/bench.mjs
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function findChromeBinary() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const candidates = [
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // Scan /ms-playwright if version changed
  if (fs.existsSync('/ms-playwright')) {
    for (const dir of fs.readdirSync('/ms-playwright')) {
      const p1 = path.join('/ms-playwright', dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(p1)) return p1;
      const p2 = path.join('/ms-playwright', dir, 'chrome-linux', 'chrome');
      if (fs.existsSync(p2)) return p2;
    }
  }
  throw new Error('Chromium binary not found. Set CHROME_BIN or install Playwright Chromium.');
}

function buildSyntheticDataset() {
  const orders = [];
  const customers = [];
  const calls = [];
  const parcels = [];
  const expenses = [];
  const linkOrders = [];

  const cities = ['تهران', 'اصفهان', 'شیراز', 'مشهد', 'تبریز', 'کرج', 'رشت', 'قم', 'اهواز', 'ساری'];
  const sellers = ['فروشنده ۱', 'فروشنده ۲', 'فروشنده ۳', 'فروشنده ۴'];
  const suppliers = ['کارگاه مرکزی', 'تولیدی تبریز', 'تولیدی مشهد', 'تأمین تهران'];
  const colors = ['مشکی', 'قهوه‌ای شکلاتی', 'عسلی', 'شتری', 'زرشکی', 'سرمه‌ای'];
  const products = [
    'کفش دربی چرم گاوی تمام‌دانه مدل کلاسیک کد ۱۰۱',
    'کیف دوشی چرم طبیعی فلوتر دسته بلند مدل ۲۰۲',
    'نیم‌بوت چرم هورس واکسی زیره ویبرام کد ۳۰۳',
    'کمربند و کیف پول ست چرم دست‌دوز هدیه کد ۴۰۴',
    'لوفر چرم بزی نرم روزمره زیره طبی کد ۵۰۵',
    'کوله پشتی چرم طبیعی لپ‌تاپی مسافرتی کد ۶۰۶',
  ];
  const statuses = ['shipped', 'delivered', 'shipped', 'delivered', 'pending', 'packing', 'cancelled', 'exchange'];
  const payMethods = ['card', 'gateway', 'deposit', 'snappay', 'cod', 'cash'];
  const callResults = ['پاسخ داده شد', 'بی‌پاسخ', 'درخواست پیگیری مجدد', 'سفارش ثبت شد'];
  const callTopics = ['پیگیری ارسال', 'مشاوره سایز و رنگ', 'نظرسنجی پس از خرید', 'تبریک تولد', 'تخفیف باشگاه'];

  const now = Date.now();
  const baseTs = now - 86400000 * 360;

  for (let i = 0; i < 4800; i += 1) {
    const phone = `0912${String(1000000 + i).slice(-7)}`;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    customers.push({
      id: `syn_cus_${i + 1}`,
      code: 1001 + i,
      name: `مشتری آزمایشی شماره ${i + 1}`,
      phone,
      city: cities[i % cities.length],
      birthday: i % 3 === 0 ? `137${i % 9}/${m}/${d}` : '',
      favoriteColor: colors[i % colors.length],
      favoriteStyle: i % 2 === 0 ? 'رسمی و اداری' : 'اسمارت‌کژوال',
      shoeSize: String(38 + (i % 8)),
      bonusPoints: (i % 5) * 10,
      archived: i >= 4600,
      notes: `یادداشت آزمایشی مشتری ${i + 1} برای بررسی عملکرد سامانه در حجم واقعی داده و جستجو.`,
      updatedAt: baseTs + i * 3000,
    });
  }

  for (let i = 0; i < 7200; i += 1) {
    const cIdx = i % 4800;
    const phone = `0912${String(1000000 + cIdx).slice(-7)}`;
    const yr = i < 3200 ? 1403 : 1404;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    const status = statuses[i % statuses.length];
    const amount = (15 + (i % 45)) * 100_000;
    const deposit = i % 5 === 0 ? Math.round(amount * 0.4) : amount;
    const isShipped = status === 'shipped' || status === 'delivered';
    const createdAt = baseTs + i * 4000;

    orders.push({
      id: `syn_ord_${i + 1}`,
      code: 1001 + i,
      customerCode: 1001 + cIdx,
      date: `${yr}/${m}/${d}`,
      customerName: `مشتری آزمایشی شماره ${cIdx + 1}`,
      phone,
      city: cities[cIdx % cities.length],
      address: `${cities[cIdx % cities.length]}، خیابان نمونه ${(i % 50) + 1}، کوچه ${(i % 20) + 1}، پلاک ${(i % 120) + 1}، واحد ${(i % 8) + 1}`,
      product: products[i % products.length],
      color: colors[i % colors.length],
      size: String(37 + (i % 9)),
      amount,
      deposit,
      paymentMethod: payMethods[i % payMethods.length],
      seller: sellers[i % sellers.length],
      supplier: suppliers[i % suppliers.length],
      status,
      barcode: isShipped ? `2400100020003000${String(i).padStart(8, '0')}` : '',
      barcodeNotified: isShipped && i % 4 !== 0,
      barcodeNotifiedAt: isShipped && i % 4 !== 0 ? createdAt + 3600000 : '',
      barcodeNotifiedBy: isShipped && i % 4 !== 0 ? sellers[i % sellers.length] : '',
      flagged: i % 19 === 0,
      archived: i < 800,
      notes: `توضیحات آزمایشی سفارش ${i + 1}: بسته‌بندی استاندارد کادویی و کنترل کیفیت پیش از تحویل به پست پیشتاز.`,
      accounting: {
        buyCost: Math.round(amount * 0.55),
        shipCost: 85_000,
        packCost: 45_000,
        otherCost: 0,
        exchangeDiff: 0,
      },
      history: [
        { at: createdAt, actor: sellers[i % sellers.length], text: 'ثبت اولیه سفارش آزمایشی در سامانه' },
        { at: createdAt + 7200000, actor: 'مسئول بسته‌بندی', text: 'بررسی موجودی و آماده تحویل به واحد ارسال' },
      ],
      returns: [],
      createdAt,
      updatedAt: createdAt + 7200000,
    });
  }

  for (let i = 0; i < 2000; i += 1) {
    const cIdx = i % 4800;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    const missed = i % 4 === 0;
    calls.push({
      id: `syn_call_${i + 1}`,
      date: `1404/${m}/${d}`,
      time: `${String(9 + (i % 11)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`,
      ts: baseTs + i * 10000,
      operator: sellers[i % sellers.length],
      customerName: `مشتری آزمایشی شماره ${cIdx + 1}`,
      phone: `0912${String(1000000 + cIdx).slice(-7)}`,
      topic: callTopics[i % callTopics.length],
      result: callResults[i % callResults.length],
      followUpDate: i % 5 === 0 ? `1404/${m}/${d}` : '',
      followUpDone: i % 7 !== 0,
      direction: i % 3 === 0 ? 'inbound' : 'outbound',
      missed,
      durationSec: missed ? 0 : 45 + (i % 240),
      summary: `خلاصه مکالمه آزمایشی شماره ${i + 1} درباره پیگیری سفارش و راهنمایی نگهداری چرم طبیعی.`,
      updatedAt: baseTs + i * 10000,
    });
  }

  for (let i = 0; i < 3000; i += 1) {
    const oIdx = (i * 2) % 7200;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    parcels.push({
      id: `syn_prc_${i + 1}`,
      date: `1404/${m}/${d}`,
      name: orders[oIdx].customerName,
      city: orders[oIdx].city,
      barcode: `2400100020003000${String(oIdx).padStart(8, '0')}`,
      orderId: i % 4 !== 0 ? orders[oIdx].id : '',
      source: 'pdf',
      updatedAt: baseTs + i * 6000,
    });
  }

  for (let i = 0; i < 400; i += 1) {
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    expenses.push({
      id: `syn_exp_${i + 1}`,
      date: `1404/${m}/${d}`,
      category: i % 3 === 0 ? 'بسته‌بندی و کارتن' : i % 3 === 1 ? 'تبلیغات' : 'حمل و نقل',
      title: `هزینه آزمایشی شماره ${i + 1}`,
      amount: (2 + (i % 20)) * 250_000,
      recurring: i < 12,
      customerPhone: '',
      orderId: '',
      updatedAt: baseTs + i * 8000,
    });
  }

  for (let i = 0; i < 25; i += 1) {
    linkOrders.push({
      id: `syn_lnk_${i + 1}`,
      createdAt: now - i * 3600000,
      name: `خریدار لینک ${i + 1}`,
      phone: `0912${String(9000000 + i).slice(-7)}`,
      city: cities[i % cities.length],
      address: 'آدرس آزمایشی سفارش لینک آنلاین',
      product: products[i % products.length],
      amount: 3_500_000,
      seller: sellers[i % sellers.length],
      status: i < 8 ? 'new' : 'approved',
      updatedAt: now - i * 3600000,
    });
  }

  const teamMessages = [];
  for (let i = 0; i < 600; i += 1) {
    teamMessages.push({
      id: `syn_tmsg_${i + 1}`,
      channelId: i % 2 === 0 ? 'ch_orders' : 'ch_general',
      sender: sellers[i % sellers.length],
      body: `پیام داخلی آزمایشی شماره ${i + 1} برای هماهنگی بسته‌بندی و ارسال سفارش‌های روزانه در انبار.`,
      createdAt: baseTs + i * 20000,
    });
  }

  const supportThreads = [];
  for (let i = 0; i < 200; i += 1) {
    supportThreads.push({
      id: `syn_sup_${i + 1}`,
      customerName: `مشتری آزمایشی شماره ${i + 1}`,
      phone: `0912${String(1000000 + i).slice(-7)}`,
      resolved: i >= 20,
      updatedAt: baseTs + i * 25000,
      messages: [
        { id: `sm_${i}_1`, from: 'customer', text: 'سلام وقت بخیر، درباره وضعیت ارسال بسته و سایز محصول سوال داشتم.', at: baseTs + i * 25000 },
        { id: `sm_${i}_2`, from: 'agent', text: 'سلام عزیز، سفارش شما بررسی شد و امروز تحویل پست پیشتاز می‌شود.', at: baseTs + i * 25000 + 60000 },
      ],
    });
  }

  const legacyRows = [];
  for (let i = 0; i < 2000; i += 1) {
    legacyRows.push({
      id: `leg_${i + 1}`,
      date: '1402/06/15',
      title: `رکورد آرشیو قدیمی شماره ${i + 1} شامل اطلاعات تاریخچه فروش و یادداشت‌های بایگانی`,
      note: 'آرشیو غیرفعال جهت نگهداری سوابق سال‌های گذشته و گزارش‌گیری تاریخی.',
      amount: 2_200_000,
    });
  }

  const state = {
    schemaVersion: 5,
    rev: 120,
    updatedAt: now,
    orders,
    parcels,
    customers,
    calls,
    expenses,
    accountingSettings: { commissionRate: 5, taxRate: 0, gatewayFeeRate: 1 },
    linkOrders,
    counters: { nextCustomerCode: 5801, nextOrderCode: 8201 },
    teamChat: {
      channels: [
        { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬', category: 'عمومی' },
        { id: 'ch_orders', name: 'سفارش‌ها', icon: '📦', category: 'کار روزانه' },
        { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️', category: 'کار روزانه' },
        { id: 'ch_announcements', name: 'اعلان‌ها', icon: '📣', category: 'مدیریت' },
      ],
      messages: teamMessages,
      dms: [],
      tasks: [
        { id: 'tsk_1', title: 'ثبت بارکدهای امروز', scope: 'daily', kind: 'assigned', assignee: 'فروشنده ۱', assignedBy: 'مدیر کل', weekday: 0, reminderTime: '17:00', done: false, createdAt: now - 3600000 },
      ],
    },
    supportChat: { threads: supportThreads },
    users: [
      { id: 'usr_1', name: 'مدیر کل', job: 'صاحب مغازه', roleKey: 'admin', canViewPrivate: true, active: true },
      { id: 'usr_2', name: 'فروشنده ۱', job: 'اپراتور فروش', roleKey: 'operator', canViewPrivate: false, active: true },
    ],
    lists: {
      sellers,
      suppliers,
      colors,
      sizes: ['37', '38', '39', '40', '41', '42', '43', '44', '45', 'تک‌سایز کیف'],
      callResults,
      callTopics,
    },
    templates: [],
    legacyArchive: {
      importedAt: baseTs,
      sources: ['synthetic_archive_1402'],
      buckets: { archive_1402: legacyRows },
    },
    auditLog: Array.from({ length: 100 }, (_, i) => ({
      id: `log_${i + 1}`,
      at: now - i * 60000,
      actor: 'مدیر کل',
      action: `عملیات ثبت‌شده آزمایشی شماره ${i + 1}`,
    })),
    settings: {
      theme: 'light',
      operatorName: 'مدیر کل',
      activeRoleKey: 'admin',
      backendMode: 'local',
      domesticBaseUrl: '/api/v1',
      lapsedBuyerDays: 60,
      alerts: { enabled: true, sound: false, showUnshipped: true, showMissed: true, showBirthdays: true },
      dial: { enabled: true, side: 'left' },
    },
  };

  return state;
}

function startBenchServer(seedJsonString) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/__bench__/seed.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(seedJsonString);
      return;
    }

    if (pathname === '/__bench__/seed.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>bench seed</body></html>');
      return;
    }

    if (pathname.startsWith('/api/')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false }));
      return;
    }

    let filePath = path.join(WEB_DIR, pathname === '/' ? 'index.html' : pathname);
    if (!filePath.startsWith(WEB_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result);
        } else if (msg.method) {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) for (const fn of listeners) fn(msg.params);
        }
      });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalAsync(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const txt = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error';
      throw new Error(txt);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

function summarizeCpuProfile(profile, topN = 10) {
  if (!profile || !Array.isArray(profile.nodes)) return [];
  const nodeMap = new Map();
  for (const n of profile.nodes) nodeMap.set(n.id, n);

  const samples = profile.samples || [];
  const timeDeltas = profile.timeDeltas || [];
  const selfUs = new Map();
  let totalUs = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const nodeId = samples[i];
    const dt = timeDeltas[i] || 0;
    totalUs += dt;
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    const cf = node.callFrame;
    if (!cf) continue;
    if (cf.functionName === '(idle)' || cf.functionName === '(program)') continue;
    const urlShort = (cf.url || '(native)')
      .replace(/^https?:\/\/127\.0\.0\.1:\d+\//, '')
      .replace(/\?.*$/, '');
    const fnName = cf.functionName || '(anonymous)';
    const key = `${fnName} @ ${urlShort}:${cf.lineNumber + 1}`;
    selfUs.set(key, (selfUs.get(key) || 0) + dt);
  }

  const activeUs = Array.from(selfUs.values()).reduce((a, b) => a + b, 0) || 1;
  return Array.from(selfUs.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([name, us]) => ({
      name,
      ms: Number((us / 1000).toFixed(1)),
      pct: Number(((us / activeUs) * 100).toFixed(1)),
      totalWallMs: Number((totalUs / 1000).toFixed(1)),
    }));
}

async function launchChrome(userDataDir) {
  const bin = findChromeBinary();
  const proc = spawn(
    bin,
    [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let wsBrowserUrl = '';
  let stderrBuf = '';
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Chrome startup timeout. stderr: ${stderrBuf}`)), 15000);
    const onData = (chunk) => {
      const s = String(chunk);
      stderrBuf += s;
      const m = s.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsBrowserUrl = m[1];
        clearTimeout(timeout);
        resolve();
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Chrome exited early (${code}): ${stderrBuf}`));
    });
  });

  const port = Number(new URL(wsBrowserUrl).port);
  return {
    proc,
    port,
    close: () => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    },
  };
}

async function createPageTarget(chromePort, url = 'about:blank') {
  const res = await fetch(`http://127.0.0.1:${chromePort}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
  });
  return res.json();
}

async function closePageTarget(chromePort, targetId) {
  await fetch(`http://127.0.0.1:${chromePort}/json/close/${targetId}`).catch(() => {});
}

async function seedBrowserStorage(chromePort, baseUrl) {
  const target = await createPageTarget(chromePort, `${baseUrl}/__bench__/seed.html`);
  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');

  // Wait for seed.html to load
  for (let i = 0; i < 40; i += 1) {
    const ready = await cdp.evalAsync('document.readyState === "complete"');
    if (ready) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const seededInfo = await cdp.evalAsync(`
    (async () => {
      const resp = await fetch('/__bench__/seed.json');
      const payload = await resp.text();
      const parsed = JSON.parse(payload);
      localStorage.clear();

      // Seed IndexedDB under emperor_leather_big (exact production key & schema)
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('EmperorLeatherBackupsV4', 2);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains('snapshots')) d.createObjectStore('snapshots', { keyPath: 'key' });
          if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({
          key: 'emperor_leather_big',
          updatedAt: parsed.updatedAt,
          rev: parsed.rev,
          payload,
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return { bytes: payload.length, orders: parsed.orders.length, customers: parsed.customers.length, calls: parsed.calls.length };
    })()
  `);

  cdp.close();
  await closePageTarget(chromePort, target.id);
  return seededInfo;
}

async function runMeasuredSession(chromePort, baseUrl, { label = 'Cold Start (legacy monolithic IDB)' } = {}) {
  const target = await createPageTarget(chromePort, 'about:blank');
  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });

  const consoleErrors = [];
  cdp.eventListeners.set('Runtime.exceptionThrown', [
    (p) => consoleErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'error'),
  ]);

  // 1) Measure Cold Start -> «امروز» ready with hydrated 7200 orders
  await cdp.send('Profiler.start');
  const tStart = performance.now();
  await cdp.send('Page.navigate', { url: `${baseUrl}/` });

  let hydratedOrderBadge = '';
  for (let i = 0; i < 600; i += 1) {
    const check = await cdp.evalAsync(`
      (() => {
        const kpi = document.querySelector('#view-root .today-kpi-grid');
        const badge = document.getElementById('nav-count-orders')?.textContent?.trim() || '';
        const busy = document.querySelector('#view-root [aria-busy="true"]');
        // Convert Persian digits to Latin to verify real hydrated count (>= 5000 active orders)
        const lat = badge.replace(/[۰-۹]/g, (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/[^0-9]/g, '');
        const num = Number(lat) || 0;
        return { ready: Boolean(kpi) && !busy && num >= 5000, badge, num };
      })()
    `);
    if (check && check.ready) {
      hydratedOrderBadge = check.badge;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const startupToTodayMs = performance.now() - tStart;
  const { profile: startupProfile } = await cdp.send('Profiler.stop');

  // Give idle background hydration / chunk migration a brief moment if needed before page tour
  await new Promise((r) => setTimeout(r, 400));

  // 2) Measure opening every page under 6x CPU throttling
  const routes = [
    { key: 'orders', label: 'سفارش‌ها' },
    { key: 'packing', label: 'صف ارسال' },
    { key: 'parcels', label: 'ارسال و پست' },
    { key: 'customers', label: 'مشتری‌ها' },
    { key: 'crm', label: 'CRM و تماس‌ها' },
    { key: 'analytics', label: 'گزارش‌ها' },
    { key: 'accounting', label: 'حسابداری' },
    { key: 'tools', label: 'تنظیمات/ابزارها' },
    { key: 'today', label: 'امروز (بازگشت)' },
  ];

  const pageTimings = [];
  const mergedProfileNodes = [];

  for (const r of routes) {
    await cdp.send('Profiler.start');
    const t0 = performance.now();
    await cdp.evalAsync(`
      (() => {
        const btn = document.querySelector('[data-route="${r.key}"]');
        if (!btn) throw new Error('Route button not found: ${r.key}');
        btn.click();
      })()
    `);

    // Wait until loading placeholder disappears and real content is rendered
    let htmlLen = 0;
    for (let i = 0; i < 600; i += 1) {
      const state = await cdp.evalAsync(`
        (() => {
          const root = document.getElementById('view-root');
          const busy = root?.querySelector('[aria-busy="true"]');
          const activeBtn = document.querySelector('[data-route="${r.key}"].active');
          const html = root?.innerHTML || '';
          return { done: Boolean(activeBtn) && !busy && html.length > 200, len: html.length };
        })()
      `);
      if (state && state.done) {
        htmlLen = state.len;
        break;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    const elapsedMs = performance.now() - t0;
    const { profile } = await cdp.send('Profiler.stop');
    const topHot = summarizeCpuProfile(profile, 3);
    pageTimings.push({
      key: r.key,
      label: r.label,
      ms: Number(elapsedMs.toFixed(1)),
      htmlKB: Number((htmlLen / 1024).toFixed(1)),
      top: topHot[0]?.name || '-',
    });
    mergedProfileNodes.push(...summarizeCpuProfile(profile, 15));
  }

  // 3) Measure small edit + IndexedDB persist latency under 6x CPU throttling
  const smallWriteMs = await cdp.evalAsync(`
    (async () => {
      const mod = await import('/src/core/store.js');
      const t0 = performance.now();
      mod.store.update((s) => {
        s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
      }, '', ['settings']);
      await mod.store.flushPersistence();
      return Number((performance.now() - t0).toFixed(1));
    })()
  `);

  cdp.close();
  await closePageTarget(chromePort, target.id);

  return {
    label,
    startupToTodayMs: Number(startupToTodayMs.toFixed(1)),
    hydratedOrderBadge,
    smallWriteMs,
    pageTimings,
    startupTop10: summarizeCpuProfile(startupProfile, 10),
    consoleErrors,
  };
}

async function main() {
  const dataset = buildSyntheticDataset();
  const seedJson = JSON.stringify(dataset);
  const sizeMB = (Buffer.byteLength(seedJson, 'utf8') / (1024 * 1024)).toFixed(2);
  console.log(
    `\n=== Synthetic Dataset: ${dataset.orders.length} orders, ${dataset.customers.length} customers, ${dataset.calls.length} calls, ${dataset.parcels.length} parcels (${sizeMB} MB JSON) ===`
  );

  const server = await startBenchServer(seedJson);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-bench-chrome-'));
  let chrome = null;

  try {
    chrome = await launchChrome(userDataDir);
    const seeded = await seedBrowserStorage(chrome.port, server.baseUrl);
    console.log(`Seeded IndexedDB (${(seeded.bytes / (1024 * 1024)).toFixed(2)} MB)\n`);

    // Run 1: Cold start directly from seeded storage (first launch after migration / legacy DB)
    const run1 = await runMeasuredSession(chrome.port, server.baseUrl, {
      label: 'Run 1 (Cold Start — 6x CPU)',
    });
    // Run 2: Cold start on subsequent launch (after chunked IDB / migration is persisted)
    const run2 = await runMeasuredSession(chrome.port, server.baseUrl, {
      label: 'Run 2 (Repeat Cold Start — 6x CPU)',
    });

    for (const r of [run1, run2]) {
      console.log(`--- ${r.label} ---`);
      console.log(`Time to "امروز" ready: ${r.startupToTodayMs} ms (orders badge: ${r.hydratedOrderBadge})`);
      console.log(`Small edit -> IDB persist: ${r.smallWriteMs} ms`);
      if (r.consoleErrors.length) {
        console.log(`Console errors: ${r.consoleErrors.join(' | ')}`);
      }
      console.log('\n| صفحه (Page) | زمان باز شدن (6x CPU ms) | حجم HTML (KB) | پرهزینه‌ترین تابع |');
      console.log('|---|---:|---:|---|');
      console.log(`| شروع تا امروز (Startup) | ${r.startupToTodayMs} | - | ${r.startupTop10[0]?.name || '-'} |`);
      for (const p of r.pageTimings) {
        console.log(`| ${p.label} (${p.key}) | ${p.ms} | ${p.htmlKB} | ${p.top} |`);
      }
      console.log('\nTop 10 CPU Hotspots (Startup -> امروز):');
      r.startupTop10.forEach((h, idx) => {
        console.log(`  ${String(idx + 1).padStart(2, ' ')}. ${String(h.pct).padStart(5, ' ')}%  (${h.ms} ms)  ${h.name}`);
      });
      console.log('');
    }
  } finally {
    chrome?.close();
    await server.close();
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore lingering Chrome lock files on teardown
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
