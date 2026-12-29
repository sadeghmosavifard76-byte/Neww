import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const lsStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => { lsStore.set(k, String(v)); },
  removeItem: (k) => { lsStore.delete(k); },
  clear: () => { lsStore.clear(); },
};

const {
  canGenerateAccountingPdfReport,
  resolveReportRange,
  buildAccountingPdfReportData,
  renderAccountingReportInnerHtml,
  buildStandaloneAccountingReportHtml,
} = await import('../web/src/modules/accountingPdfReport.js');

const { createDefaultSettings, migrateAccData } = await import('../web/src/core/accountingEngine.js');

function buildMockFixture() {
  const orders = [
    {
      id: 'ord_t1',
      oc: 501,
      date: '1405/10/07',
      customerName: 'مشتری <script>alert(1)</script> تستی',
      phone: '09120000001',
      product: 'کفش دربی <img src=x onerror=alert(2)>',
      amount: 3_000_000,
      discountAmount: 200_000,
      payMethod: 'cash',
      seller: 'فروشنده الف',
      supplier: 'تأمین تستی ۱',
      qty: 2,
      lines: [{ lineId: 'l1', name: 'کفش دربی', qty: 2, unitPrice: 1_500_000 }],
    },
    {
      id: 'ord_t2',
      oc: 502,
      date: '1405/10/02',
      customerName: 'مشتری دوم تستی',
      phone: '09120000002',
      product: 'کیف دوشی چرم',
      amount: 1_500_000,
      discountAmount: 0,
      payMethod: 'snap',
      seller: 'فروشنده ب',
      supplier: 'تأمین تستی ۱',
      qty: 1,
      lines: [{ lineId: 'l2', name: 'کیف دوشی چرم', qty: 1, unitPrice: 1_500_000 }],
    },
    {
      id: 'ord_old',
      oc: 500,
      date: '1405/09/10',
      customerName: 'سفارش خارج از بازه',
      phone: '09120000003',
      product: 'کمربند قدیمی',
      amount: 900_000,
      payMethod: 'cash',
      seller: 'فروشنده الف',
    },
  ];

  const accData = migrateAccData(
    {
      settings: createDefaultSettings(),
      orderFin: {
        ord_t1: { buy: 1_600_000, ship: 50_000, pack: 20_000 },
        ord_t2: { buy: 0, ship: 0, pack: 0 }, // عمداً بدون قیمت خرید
      },
      accounts: [
        { id: 'acc_cash', name: 'صندوق نقدی', kind: 'cash', openingBalance: 1_000_000, active: true },
        { id: 'acc_bank', name: 'بانک تست', kind: 'bank', openingBalance: 5_000_000, active: true },
      ],
      cashTxns: [
        {
          id: 'ctx_1',
          accountId: 'acc_cash',
          date: '1405/10/07',
          direction: 'in',
          amount: 2_800_000,
          status: 'confirmed',
          source: { type: 'sale', id: 'ord_t1' },
          note: 'دریافت نقدی سفارش ۵۰۱',
        },
        {
          id: 'ctx_2',
          accountId: 'acc_bank',
          date: '1405/10/03',
          direction: 'out',
          amount: 350_000,
          status: 'confirmed',
          source: { type: 'expense', id: 'exp_1' },
          note: 'پرداخت تبلیغات <svg onload=alert(3)>',
        },
        {
          id: 'ctx_old',
          accountId: 'acc_bank',
          date: '1405/09/05',
          direction: 'in',
          amount: 999_000,
          status: 'confirmed',
          source: { type: 'manual', id: 'old_1' },
          note: 'خارج از بازه',
        },
      ],
      expenses: [
        { id: 'exp_1', date: '1405/10/03', type: 'ads', category: 'ads', amount: 350_000, note: 'تبلیغات اینستاگرام', recurring: false },
        { id: 'exp_2', date: '1405/10/06', type: 'pack', category: 'pack', amount: 150_000, note: 'جعبه بسته‌بندی', recurring: false },
        { id: 'exp_old', date: '1405/09/01', type: 'rent', category: 'rent', amount: 4_000_000, note: 'اجاره ماه قبل', recurring: false },
      ],
      suppliers: [{ id: 'sup_1', name: 'تأمین تستی ۱', openingBalance: 500_000, deletedAt: null }],
      supplierPurchases: [
        {
          id: 'pur_1',
          date: '1405/10/04',
          supplierName: 'تأمین تستی ۱',
          total: 2_000_000,
          items: [{ warehouseItemId: 'inv_t1', name: 'کفش دربی', qty: 4, unitCost: 500_000 }],
        },
      ],
      inventory: [
        { id: 'inv_t1', sku: 'DRB-1', name: 'کفش دربی', qty: 10, avgCost: 800_000 },
      ],
      cheques: [
        { id: 'chq_1', dir: 'out', amount: 1_200_000, due: '1405/10/20', status: 'pending', deletedAt: null },
      ],
    },
    { defaultSettings: createDefaultSettings() }
  );

  return { orders, accData };
}

test('Role permission guard allows only admin and accountant', () => {
  assert.equal(canGenerateAccountingPdfReport({ isAdmin: true, role: 'admin' }), true);
  assert.equal(canGenerateAccountingPdfReport({ isAdmin: false, role: 'accountant' }), true);
  assert.equal(canGenerateAccountingPdfReport({ isAdmin: false, role: 'staff' }), false);
  assert.equal(canGenerateAccountingPdfReport({ isAdmin: false, role: 'packer' }), false);
  assert.equal(canGenerateAccountingPdfReport({ isAdmin: false, role: 'viewer' }), false);
  assert.equal(canGenerateAccountingPdfReport(null), false);

  const accSrc = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
  assert.match(accSrc, /acc-pdf-report-btn/);
  assert.match(accSrc, /role\?\.isAdmin \|\| role\?\.role === 'admin' \|\| role\?\.role === 'accountant'/);
});

test('Range presets filter Jalali dates accurately and validate custom ranges', () => {
  const today = resolveReportRange('today', { todayIso: '1405/10/07' });
  assert.equal(today.startIso, '1405/10/07');
  assert.equal(today.endIso, '1405/10/07');

  const week7 = resolveReportRange('week7', { todayIso: '1405/10/07' });
  assert.equal(week7.startIso, '1405/10/01');
  assert.equal(week7.endIso, '1405/10/07');

  const defRange = resolveReportRange('today_and_7', { todayIso: '1405/10/07' });
  assert.equal(defRange.startIso, '1405/09/30');
  assert.equal(defRange.endIso, '1405/10/07');

  const badOrder = resolveReportRange('custom', { customStart: '1405/10/10', customEnd: '1405/10/05' });
  assert.ok(badOrder.error);
});

test('Report totals match row sums, filter out-of-range items, and show unrecorded instead of NaN', () => {
  const { orders, accData } = buildMockFixture();
  const range = resolveReportRange('today_and_7', { todayIso: '1405/10/07' });
  const data = buildAccountingPdfReportData({
    orders,
    accData,
    role: { isAdmin: true, role: 'admin' },
    range,
    generatedAtText: '1405/10/07 · 10:00',
  });

  // Only ord_t1 and ord_t2 are inside 1405/09/30..1405/10/07
  assert.equal(data.sales.rows.length, 2);
  const sumSales = data.sales.rows.reduce((s, r) => s + r.finalAmount, 0);
  assert.equal(data.sales.totals.finalAmount, sumSales);
  assert.equal(data.executiveSummary.totalSales, sumSales);

  // Cash flow excludes ctx_old & exp_old, includes auto-posted exp_2 from migrateAccData
  assert.equal(data.cashFlow.rows.length, 3);
  assert.equal(
    data.cashFlow.totals.totalIn,
    data.cashFlow.rows.filter((r) => r.direction === 'in').reduce((s, r) => s + r.amount, 0)
  );
  assert.equal(
    data.cashFlow.totals.totalOut,
    data.cashFlow.rows.filter((r) => r.direction === 'out').reduce((s, r) => s + r.amount, 0)
  );

  // Expenses excludes exp_old and totals equal sum of categories
  assert.ok(data.expenses);
  const expSum = data.expenses.groups.reduce((s, g) => s + g.total, 0);
  assert.equal(data.expenses.total, expSum);
  assert.equal(expSum, 500_000);

  // Inventory tracks real recorded entry (4) and exit (2) and actual qty (10)
  assert.equal(data.inventory.rows[0].inQty, 4);
  assert.equal(data.inventory.rows[0].outQty, 2);
  assert.equal(data.inventory.rows[0].qty, 10);
  assert.equal(data.inventory.rows[0].value, 8_000_000);

  // Position uses real balances & opening capital (5,000,000 + 999,000 - 4,000,000 - 350,000 - 150,000 = 1,499,000)
  assert.equal(data.position.openingCapital, 6_000_000);
  assert.equal(data.position.cashBalance, 3_800_000);
  assert.equal(data.position.bankBalance, 1_499_000);
  assert.equal(data.position.openChequesPayable, 1_200_000);

  // No NaN anywhere in rendered HTML
  const html = renderAccountingReportInnerHtml(data);
  assert.equal(/\bNaN\b/.test(html), false);
  assert.equal(/undefined/.test(html), false);
});

test('HTML output escapes untrusted data, omits CDN links, and enforces offline print CSS', () => {
  const { orders, accData } = buildMockFixture();
  const range = resolveReportRange('today_and_7', { todayIso: '1405/10/07' });
  const data = buildAccountingPdfReportData({
    orders: [
      ...orders,
      {
        id: 'ord_dep_xss',
        oc: 503,
        date: '1405/10/06',
        customerName: 'مشتری <script>alert(1)</script>',
        product: 'کمربند چرم',
        amount: 2_000_000,
        depositToman: 500_000,
        payMethod: 'cash',
        seller: 'فروشنده الف',
      },
    ],
    accData,
    role: { isAdmin: false, role: 'accountant', permissions: ['acc.exp', 'acc.supplier'] },
    range,
  });

  const standalone = buildStandaloneAccountingReportHtml(data);
  assert.equal(standalone.includes('<script>alert(1)</script>'), false);
  assert.equal(standalone.includes('<img src=x onerror=alert(2)>'), false);
  assert.equal(standalone.includes('<svg onload=alert(3)>'), false);
  assert.match(standalone, /&lt;script&gt;alert\(1\)&lt;(&#x2F;|\/)script&gt;/);
  assert.match(standalone, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.match(standalone, /&lt;svg onload=alert\(3\)&gt;/);
  assert.match(standalone, /dir="rtl"/);
  assert.match(standalone, /size:\s*A4/);
  assert.match(standalone, /display:\s*table-header-group/);
  assert.match(standalone, /counter\(page\)/);
  assert.equal(/https?:\/\/|fonts\.googleapis|cdn\./i.test(standalone), false, 'No external CDN allowed');
});

test('Section permissions omit expenses and suppliers when disallowed and startup JS stays under 185,000 bytes', () => {
  const { orders, accData } = buildMockFixture();
  const range = resolveReportRange('today', { todayIso: '1405/10/07' });
  const restrictedData = buildAccountingPdfReportData({
    orders,
    accData,
    role: { isAdmin: false, role: 'staff', permissions: [] },
    range,
  });
  assert.equal(restrictedData.expenses, null);
  assert.equal(restrictedData.balances.totalPayableToSuppliers, 0);

  const visited = new Set();
  const stack = [path.resolve('web/src/app.js')];
  let totalBytes = 0;
  const staticImportRe = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  while (stack.length) {
    const file = stack.pop();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const code = fs.readFileSync(file, 'utf8');
    totalBytes += Buffer.byteLength(code, 'utf8');
    let m;
    staticImportRe.lastIndex = 0;
    while ((m = staticImportRe.exec(code))) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      stack.push(path.resolve(path.dirname(file), spec));
    }
  }
  assert.ok(totalBytes < 185_000, `Startup JS budget exceeded: ${totalBytes} >= 185000`);
});

test('Extended presets (yesterday, this_week, last_week, this_month, last_month) obey Tehran boundaries and leap years', async () => {
  const { tehranDayBoundsMs, triggerInAppPrint, downloadReportHtml } = await import('../web/src/modules/accountingPdfReport.js');
  assert.equal(typeof triggerInAppPrint, 'function');
  assert.equal(typeof downloadReportHtml, 'function');

  // 1405/10/07 is Monday (دوشنبه), so Saturday is 1405/10/05 and Friday is 1405/10/11
  const yday = resolveReportRange('yesterday', { todayIso: '1405/10/07' });
  assert.equal(yday.startIso, '1405/10/06');
  assert.equal(yday.endIso, '1405/10/06');

  const thisWeek = resolveReportRange('this_week', { todayIso: '1405/10/07' });
  assert.equal(thisWeek.startIso, '1405/10/05');
  assert.equal(thisWeek.endIso, '1405/10/11');

  const lastWeek = resolveReportRange('last_week', { todayIso: '1405/10/07' });
  assert.equal(lastWeek.startIso, '1405/09/28');
  assert.equal(lastWeek.endIso, '1405/10/04');

  const thisMonth = resolveReportRange('this_month', { todayIso: '1405/10/07' });
  assert.equal(thisMonth.startIso, '1405/10/01');
  assert.equal(thisMonth.endIso, '1405/10/30');

  const lastMonth = resolveReportRange('last_month', { todayIso: '1405/01/05' });
  assert.equal(lastMonth.startIso, '1404/12/01');
  assert.equal(lastMonth.endIso, '1404/12/29');

  // Leap year 1403 has 30 days in Esfand
  const leapLastMonth = resolveReportRange('last_month', { todayIso: '1404/01/03' });
  assert.equal(leapLastMonth.startIso, '1403/12/01');
  assert.equal(leapLastMonth.endIso, '1403/12/30');

  // Exact Tehran day bounds: 24h minus 1ms
  const b = tehranDayBoundsMs('1405/10/07');
  assert.equal(b.endMs - b.startMs, 86_400_000 - 1);
  // Start must be 20:30 UTC of previous Gregorian day (00:00 +03:30)
  const startUtc = new Date(b.startMs);
  assert.equal(startUtc.getUTCHours(), 20);
  assert.equal(startUtc.getUTCMinutes(), 30);
});

