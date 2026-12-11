#!/usr/bin/env node
/**
 * اسکریپت بنچمارک و پروفایل CPU صفحات سامانه با داده‌های کاملاً ساختگی
 *
 * اجرا:
 *   node scripts/benchmark-pages.mjs
 *   node scripts/benchmark-pages.mjs --profile
 */

import inspector from 'node:inspector';
import { performance } from 'node:perf_hooks';

// شبیه‌ساز سبک DOM و localStorage برای اجرای واقعی رندر صفحات در Node.js
const lsMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => { lsMap.set(k, String(v)); },
  removeItem: (k) => { lsMap.delete(k); },
  clear: () => { lsMap.clear(); },
};

function makeFakeElement(tag = 'div') {
  const listeners = new Map();
  const children = new Map();
  let html = '';
  const el = {
    tagName: tag.toUpperCase(),
    dataset: {},
    style: {},
    value: '',
    checked: false,
    hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v ?? ''); },
    get totalHtml() {
      let all = html;
      for (const ch of children.values()) all += ch.totalHtml;
      return all;
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener() {},
    querySelector(sel) {
      if (sel === '#acc-tab-body' || sel === '#today-phone-lookup' || sel === '#today-phone-lookup-results') {
        if (!children.has(sel)) children.set(sel, makeFakeElement('div'));
        return children.get(sel);
      }
      return null;
    },
    querySelectorAll() { return []; },
    focus() {},
    setSelectionRange() {},
    scrollIntoView() {},
    closest() { return null; },
  };
  return el;
}

globalThis.document = {
  createElement: (tag) => makeFakeElement(tag),
  getElementById: () => makeFakeElement('div'),
  querySelector: () => null,
  querySelectorAll: () => [],
  body: makeFakeElement('body'),
};
globalThis.window = globalThis;
globalThis.window.print = () => {};

// ساخت دیتاست ساختگی بزرگ و واقعی‌نما (۴۰۰۰ سفارش، ۲۵۰۰ مشتری، ۳۰۰۰ مرسوله، ۱۲۰۰ تماس، ۱۰۰۰ پیام)
function buildSyntheticState() {
  const cities = ['تهران', 'مشهد', 'اصفهان', 'شیراز', 'تبریز', 'کرج', 'اهواز', 'رشت', 'قم', 'یزد', 'ساری', 'قائم شهر'];
  const products = ['کیف چرم کلاسیک', 'کفش اداری چرم', 'کمربند دست‌دوز', 'کیف پول کتی', 'بوت زمستانی', 'کوله چرم طبیعی', 'جاکارتی مگنتی', 'کیف دوشی روزمره'];
  const colors = ['مشکی', 'عسلی', 'قهوه‌ای', 'زرشکی', 'سرمه‌ای'];
  const sizes = ['39', '40', '41', '42', '43', '44', 'تک‌سایز'];
  const sellers = ['فروشنده الف', 'فروشنده ب', 'فروشنده پ', 'فروشنده ت'];
  const suppliers = ['تأمین‌کننده ۱', 'تأمین‌کننده ۲', 'تأمین‌کننده ۳', 'تأمین‌کننده ۴'];
  const payMethods = ['card', 'torob', 'snapp', 'digi', 'deposit', 'cash'];
  const statuses = ['shipped', 'shipped', 'shipped', 'packing', 'pending', 'cancelled'];
  const firstNames = ['کاربر', 'مشتری', 'نمونه', 'تستی', 'آزمایشی', 'خریدار', 'عضو', 'شخص'];
  const lastNames = ['یکم', 'دوم', 'سوم', 'چهارم', 'پنجم', 'ششم', 'هفتم', 'هشتم', 'نهم', 'دهم'];

  const customers = [];
  for (let i = 0; i < 2500; i += 1) {
    const phone = `0912${String(1000000 + i).slice(-7)}`;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    customers.push({
      id: `cus_${i + 1}`,
      code: 1001 + i,
      name: `${firstNames[i % firstNames.length]} ${lastNames[Math.floor(i / firstNames.length) % lastNames.length]} ${i + 1}`,
      phone,
      city: cities[i % cities.length],
      address: `خیابان نمونه ${i + 1}، پلاک ${(i % 90) + 1}`,
      instagram: i % 3 === 0 ? `sample_user_${i}` : '',
      birthday: i % 4 === 0 ? `1375/${m}/${d}` : '',
      archived: false,
      notes: i % 5 === 0 ? `یادداشت آزمایشی مشتری ${i + 1}` : '',
    });
  }

  const orders = [];
  const parcels = [];
  const orderFin = {};
  for (let i = 0; i < 4000; i += 1) {
    const cus = customers[i % customers.length];
    const monthOffset = i % 14;
    const year = monthOffset < 12 ? 1405 : 1404;
    const month = monthOffset < 12 ? 12 - monthOffset : 24 - monthOffset;
    const day = (i % 28) + 1;
    const date = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
    const st = statuses[i % statuses.length];
    const hasBarcode = st === 'shipped' || i % 4 === 0;
    const barcode = hasBarcode ? `052510520400${String(100000000000 + i).slice(-12)}` : '';
    const amount = 950000 + (i % 25) * 180000;
    const id = `ord_${i + 1}`;
    orders.push({
      id,
      code: 1001 + i,
      oc: 1001 + i,
      customerCode: cus.code,
      date,
      customerName: cus.name,
      phone: cus.phone,
      city: i % 10 === 0 ? '' : cus.city,
      address: `${cus.city}، ${cus.address}`,
      product: products[i % products.length],
      color: colors[i % colors.length],
      size: sizes[i % sizes.length],
      amount,
      deposit: i % 9 === 0 ? 300000 : 0,
      paymentMethod: payMethods[i % payMethods.length],
      seller: sellers[i % sellers.length],
      supplier: suppliers[i % suppliers.length],
      status: st,
      shipStatus: st === 'shipped' ? 'shipped' : st === 'cancelled' ? 'hist' : 'unshipped',
      barcode,
      shipDate: hasBarcode ? date : '',
      barcodeNotified: i % 5 !== 0,
      archived: i % 40 === 0,
      tags: i % 7 === 0 ? ['بیعانه'] : [],
      notes: i % 8 === 0 ? `توضیح تستی ${i}` : '',
    });
    if (i < 3000) {
      parcels.push({
        id: `prc_${i + 1}`,
        date,
        name: cus.name,
        city: cus.city,
        barcode: `052510520400${String(200000000000 + i).slice(-12)}`,
        orderId: i % 3 === 0 ? '' : id,
      });
    }
    if (i % 2 === 0) {
      orderFin[id] = {
        buy: Math.round(amount * 0.58),
        ship: 55000,
        pack: 25000,
        other: 0,
        supplierPaid: i % 4 === 0,
      };
    }
  }

  const calls = [];
  for (let i = 0; i < 1200; i += 1) {
    const cus = customers[i % customers.length];
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    calls.push({
      id: `call_${i + 1}`,
      date: `1405/${m}/${d}`,
      time: `${String(9 + (i % 10)).padStart(2, '0')}:15`,
      customerName: cus.name,
      phone: cus.phone,
      operator: sellers[i % sellers.length],
      direction: i % 3 === 0 ? 'inbound' : 'outbound',
      topic: 'پیگیری سفارش نمونه',
      summary: `گزارش تماس آزمایشی ${i + 1}`,
      result: i % 4 === 0 ? 'بی‌پاسخ' : 'پاسخ داده شد',
      missed: i % 4 === 0,
      followUpDate: i % 5 === 0 ? `1405/${m}/${d}` : '',
      followUpDone: i % 3 !== 0,
    });
  }

  const messages = [];
  for (let i = 0; i < 1000; i += 1) {
    const cus = customers[i % customers.length];
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    messages.push({
      id: `msg_${i + 1}`,
      date: `1405/${m}/${d}`,
      channel: i % 2 === 0 ? 'whatsapp' : 'sms',
      customerName: cus.name,
      phone: cus.phone,
      text: `پیام آزمایشی شماره ${i + 1}`,
      operator: sellers[i % sellers.length],
    });
  }

  const expenses = [];
  for (let i = 0; i < 300; i += 1) {
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    expenses.push({
      id: `exp_${i + 1}`,
      date: `1405/${m}/${d}`,
      type: i % 3 === 0 ? 'ads' : i % 3 === 1 ? 'rent' : 'packaging',
      amount: 1200000 + (i % 10) * 350000,
      note: `هزینه نمونه ${i + 1}`,
      accountId: 'acc_bank',
    });
  }

  return {
    state: {
      rev: 1,
      settings: { operatorName: 'اپراتور آزمایشی', storeName: 'فروشگاه نمونه' },
      users: [{ id: 'u1', name: 'اپراتور آزمایشی', role: 'admin', canViewPrivate: true }],
      orders,
      customers,
      parcels,
      calls,
      messages,
      linkOrders: [],
      auditLog: Array.from({ length: 200 }, (_, i) => ({
        id: `aud_${i}`,
        at: Date.now() - i * 60000,
        actor: 'اپراتور آزمایشی',
        action: `رویداد آزمایشی ${i + 1}`,
      })),
      templates: [],
      lists: { sellers, suppliers, colors },
    },
    accSeed: { orderFin, expenses },
  };
}

async function runWithCpuProfile(fn) {
  const session = new inspector.Session();
  session.connect();
  const post = (method, params = {}) =>
    new Promise((resolve, reject) => session.post(method, params, (err, res) => (err ? reject(err) : resolve(res))));
  await post('Profiler.enable');
  await post('Profiler.setSamplingInterval', { interval: 200 });
  await post('Profiler.start');
  const t0 = performance.now();
  const result = fn();
  const elapsed = performance.now() - t0;
  const { profile } = await post('Profiler.stop');
  session.disconnect();

  const nodeMap = new Map(profile.nodes.map((n) => [n.id, n]));
  const selfHits = new Map();
  let totalHits = 0;
  for (const id of profile.samples || []) {
    totalHits += 1;
    const node = nodeMap.get(id);
    if (!node) continue;
    const cf = node.callFrame;
    const file = cf.url ? cf.url.split('/').slice(-2).join('/') : '(native)';
    const label = `${cf.functionName || '(anonymous)'} @ ${file}:${(cf.lineNumber || 0) + 1}`;
    selfHits.set(label, (selfHits.get(label) || 0) + 1);
  }
  const top = Array.from(selfHits.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label, hits]) => ({
      label,
      pct: totalHits ? Math.round((hits / totalHits) * 100) : 0,
    }));

  return { elapsed, result, top };
}

async function main() {
  const showProfile = process.argv.includes('--profile');
  const { state, accSeed } = buildSyntheticState();

  const { accRepo } = await import('../web/src/core/accountingEngine.js');
  const accData = accRepo.getData();
  Object.assign(accData.orderFin, accSeed.orderFin);
  accData.expenses.splice(0, accData.expenses.length, ...accSeed.expenses);

  const { renderTodayView } = await import('../web/src/modules/today.js');
  const { renderOrdersView } = await import('../web/src/modules/orders.js');
  const { renderPackingView } = await import('../web/src/modules/packing.js');
  const { renderParcelsView } = await import('../web/src/modules/parcels.js');
  const { renderCustomersView } = await import('../web/src/modules/customers.js');
  const { renderCrmView } = await import('../web/src/modules/crm.js');
  const { renderAnalyticsView } = await import('../web/src/modules/analytics.js');
  const { renderAccountingView } = await import('../web/src/modules/accounting.js');
  const { renderToolsView } = await import('../web/src/modules/tools.js');

  const ctx = {
    store: {
      getState: () => state,
      getRoleState: () => ({ key: 'admin', label: 'مدیر', isAdmin: true, permissions: ['*'] }),
      update: (mut) => { mut(state); state.rev += 1; },
      getMeta: () => ({ rev: state.rev }),
    },
    navigate: () => {},
    toast: () => {},
    actions: {},
  };

  const pages = [
    { id: 'today', label: 'امروز', fn: renderTodayView },
    { id: 'orders', label: 'سفارش‌ها', fn: renderOrdersView },
    { id: 'packing', label: 'صف ارسال', fn: renderPackingView },
    { id: 'parcels', label: 'ارسال و پست', fn: renderParcelsView },
    { id: 'customers', label: 'مشتری‌ها', fn: renderCustomersView },
    { id: 'crm', label: 'CRM و تماس‌ها', fn: renderCrmView },
    { id: 'analytics', label: 'گزارش‌ها', fn: renderAnalyticsView },
    { id: 'accounting', label: 'حسابداری', fn: renderAccountingView },
    { id: 'tools', label: 'تنظیمات/ابزارها', fn: renderToolsView },
  ];

  const rows = [];
  for (const p of pages) {
    let totalMs = 0;
    let htmlBytes = 0;
    let topProfile = [];
    // اجرا: ۱ بار سرد (اولین باز شدن) + ۲ بار گرم
    const coldRoot = makeFakeElement('main');
    const prof = await runWithCpuProfile(() => {
      p.fn(coldRoot, ctx);
    });
    const coldMs = prof.elapsed;
    htmlBytes = Buffer.byteLength(coldRoot.totalHtml, 'utf8');
    topProfile = prof.top;

    // اندازه‌گیری میانگین ۳ رندر متوالی (برای شبیه‌سازی بازگشت/فیلتر)
    let warmSum = 0;
    for (let k = 0; k < 3; k += 1) {
      const r = makeFakeElement('main');
      const t0 = performance.now();
      p.fn(r, ctx);
      warmSum += performance.now() - t0;
    }
    const warmMs = warmSum / 3;
    totalMs = coldMs;

    // برآورد زمان کل روی CPU شش برابر کندتر (شامل هزینه تقریبی پارس DOM متناسب با حجم HTML)
    const domParseEstMs = (htmlBytes / 1024) * 0.45;
    const est6xCold = (coldMs + domParseEstMs) * 6;
    const est6xWarm = (warmMs + domParseEstMs) * 6;

    rows.push({
      id: p.id,
      label: p.label,
      coldMs: Number(totalMs.toFixed(1)),
      warmMs: Number(warmMs.toFixed(1)),
      htmlKB: Number((htmlBytes / 1024).toFixed(1)),
      est6xColdMs: Number(est6xCold.toFixed(0)),
      est6xWarmMs: Number(est6xWarm.toFixed(0)),
      top: topProfile,
    });
  }

  console.log('\n=== Page Render Benchmark (4000 orders, 2500 customers, 3000 parcels, 1200 calls, 1000 msgs) ===\n');
  console.log('| Page | Cold (ms) | Warm (ms) | HTML (KB) | Est 6x Cold (ms) | Est 6x Warm (ms) |');
  console.log('|---|---:|---:|---:|---:|---:|');
  for (const r of rows) {
    console.log(`| ${r.label} (${r.id}) | ${r.coldMs} | ${r.warmMs} | ${r.htmlKB} | ${r.est6xColdMs} | ${r.est6xWarmMs} |`);
  }

  if (showProfile) {
    console.log('\n=== Top CPU Hotspots per Page ===\n');
    for (const r of rows) {
      console.log(`## ${r.label} (${r.id}) — cold=${r.coldMs}ms, warm=${r.warmMs}ms, html=${r.htmlKB}KB`);
      for (const h of r.top) {
        console.log(`  - ${h.pct}%  ${h.label}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
