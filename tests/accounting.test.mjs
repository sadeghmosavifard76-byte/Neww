/**
 * مجموعه تست‌های خودکار پذیرش ماژول حسابداری «امپراطور چرم» (۱۰ معیار کامل)
 * اجرا: node --test tests/accounting.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import {
  Money,
  Dates,
  Validator,
  Calc,
  Ledger,
  BackupCrypto,
  buildSafeCsv,
  createDefaultSettings,
  accRepo,
  ConflictError,
  PeriodLockedError,
} from '../web/src/core/accountingEngine.js';
import { esc, ROLE_PRESETS, hasPermission } from '../web/src/core/security.js';

function startTestServer() {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-acc-test-'));
    const port = 34000 + Math.floor(Math.random() * 10000);
    const child = spawn(process.execPath, ['server/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: tmpDir,
        ADMIN_EMAIL: 'admin@test.local',
        ADMIN_PASSWORD: 'AdminSecret!2026',
        ACCOUNTANT_EMAIL: 'acc@test.local',
        ACCOUNTANT_PASSWORD: 'AccSecret!2026',
        STAFF_EMAIL: 'staff@test.local',
        STAFF_PASSWORD: 'StaffSecret!2026',
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error('Test server failed to start in time'));
      }
    }, 6000);

    child.stdout.on('data', (buf) => {
      if (!settled && buf.toString('utf8').includes('listening on')) {
        settled = true;
        clearTimeout(timeout);
        resolve({
          baseUrl: `http://127.0.0.1:${port}`,
          close: () =>
            new Promise((done) => {
              child.once('exit', () => {
                fs.rmSync(tmpDir, { recursive: true, force: true });
                done();
              });
              child.kill('SIGTERM');
            }),
        });
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    });
  });
}

async function apiJson(baseUrl, pathname, { method = 'GET', token = '', body = null } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  return { status: res.status, json };
}

/* --------------------------------------------------------------------------
 * تست ۱: جمع سود سفارش‌های فردی دقیقاً برابر کل سود سفارش‌ها (بدون اختلاف گردکردن)
 * -------------------------------------------------------------------------- */
test('1) Sum of individual order profits equals total ordersProfit exactly (zero rounding drift)', () => {
  const settings = {
    ...createDefaultSettings(),
    pct: { snap: 735, digi: 615, torob: 485, cash: 125, other: 233, tax: 417, vat: 900 },
    taxOn: 'profit',
  };
  const orders = [
    { id: 'o1', code: 1001, date: '1405/03/02', amount: 1375550, paymentMethod: 'snap', product: 'کیف چرم', seller: 'بنفشه' },
    { id: 'o2', code: 1002, date: '1405/03/05', amount: 2893333, paymentMethod: 'digi', product: 'کفش چرم', seller: 'فرشته' },
    { id: 'o3', code: 1003, date: '1405/03/11', amount: 947777, paymentMethod: 'torob', product: 'کمربند چرم', seller: 'بنفشه' },
    { id: 'o4', code: 1004, date: '1405/03/19', amount: 4123456, paymentMethod: 'cash', product: 'بوت چرم', seller: 'فرشته + بنفشه' },
  ];
  const accData = {
    settings,
    orderFin: {
      o1: { buy: 612345, ship: 85000, pack: 45000, other: 10000 },
      o2: { buy: 1411111, ship: 95000, pack: 45000, other: 0 },
      o3: { buy: 420000, ship: 75000, pack: 30000, other: 5000 },
      o4: { buy: 1950000, ship: 110000, pack: 55000, other: 25000 },
    },
    expenses: [],
  };

  const summary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap: {},
    cxMap: {},
    filters: { month: '1405/03' },
  });

  const sumIndividualProfits = summary.rows.reduce((acc, r) => acc + r.profit, 0);
  const sumIndividualNetSales = summary.rows.reduce((acc, r) => acc + r.netSales, 0);
  const sumIndividualCosts = summary.rows.reduce((acc, r) => acc + r.totalCosts, 0);

  assert.equal(Number.isInteger(summary.ordersProfit), true);
  assert.equal(sumIndividualProfits, summary.ordersProfit);
  assert.equal(sumIndividualNetSales, summary.netSales);
  assert.equal(sumIndividualCosts, summary.totalBuy + summary.totalShipPack + summary.totalOtherOrderCosts);
});

/* --------------------------------------------------------------------------
 * تست ۲: سفارش کنسل‌شده و «فقط بیعانه» وارد سود نمی‌شوند و جداگانه گزارش می‌شوند
 * -------------------------------------------------------------------------- */
test('2) Cancelled and depositOnly orders are excluded from profit and tracked separately', () => {
  const settings = createDefaultSettings();
  const orders = [
    { id: 'ok1', date: '1405/04/05', amount: 2000000, paymentMethod: 'cash', status: 'delivered', product: 'کیف' },
    { id: 'cn1', date: '1405/04/06', amount: 3000000, paymentMethod: 'cash', status: 'cancelled', product: 'کفش' },
    { id: 'dp1', date: '1405/04/07', amount: 5000000, deposit: 1200000, paymentMethod: 'cash', status: 'pending', product: 'بوت' },
  ];
  const accData = {
    settings,
    orderFin: {
      ok1: { buy: 1000000, ship: 80000, pack: 20000, other: 0 },
      cn1: { buy: 1500000, ship: 80000, pack: 20000, other: 0 },
      dp1: { buy: 2500000, ship: 80000, pack: 20000, other: 0 },
    },
    expenses: [],
  };
  const omMap = {
    cn1: { cancelled: true },
    dp1: { depositOnly: true },
  };

  const summary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap,
    cxMap: {},
    filters: { month: '1405/04' },
  });

  const cnRow = summary.rows.find((r) => r.orderId === 'cn1');
  const dpRow = summary.rows.find((r) => r.orderId === 'dp1');
  const okRow = summary.rows.find((r) => r.orderId === 'ok1');

  assert.equal(cnRow.cancelled, true);
  assert.equal(cnRow.profit, 0);
  assert.equal(cnRow.netSales, 0);

  assert.equal(dpRow.depositOnly, true);
  assert.equal(dpRow.profit, 0);
  assert.equal(dpRow.netSales, 0);
  assert.equal(dpRow.depositToman, 1200000);
  assert.equal(dpRow.remainingDeposit, 3800000);

  assert.equal(summary.cancelledCount, 1);
  assert.equal(summary.cancelledGross, 3000000);
  assert.equal(summary.openDepositsCount, 1);
  assert.equal(summary.openDepositsTotal, 1200000);
  assert.equal(summary.ordersProfit, okRow.profit);
});

/* --------------------------------------------------------------------------
 * تست ۳: محاسبه‌ی مرجوعی و تعویض دقیقاً مطابق فرمول بخش ۴-۳
 * -------------------------------------------------------------------------- */
test('3) Return and Exchange math strictly follows Section 4-3 formula', () => {
  const settings = {
    ...createDefaultSettings(),
    pct: { snap: 500, digi: 500, torob: 500, cash: 0, other: 0, tax: 0, vat: 0 },
  };

  // مرجوعی جزئی: سفارش ۲,۰۰۰,۰۰۰ تومانی، مبلغ برگشتی ۱,۵۰۰,۰۰۰ تومان + هزینه مرجوعی ۱۰۰,۰۰۰
  const retRow = Calc.calculateOrderFinancial(
    { id: 'r1', date: '1405/05/01', amount: 2000000, paymentMethod: 'cash' },
    settings,
    { buy: 800000, ship: 50000, pack: 20000, other: 0 },
    { type: 'return', returnAmount: 1500000, orderCost: 100000 }
  );
  assert.equal(retRow.returnAmount, 1500000);
  assert.equal(retRow.netSales, 500000);
  assert.equal(retRow.totalCosts, 800000 + 50000 + 20000 + 100000);
  assert.equal(retRow.profit, 500000 - 970000);

  // تعویض: کالای قبلی ۲,۰۰۰,۰۰۰، کالای جدید ۲,۴۰۰,۰۰۰ -> returnAmount = 2,000,000 - 2,400,000 = -400,000
  // پس فروش خالص = 2,000,000 - (-400,000) = 2,400,000 تومان
  const exRow = Calc.calculateOrderFinancial(
    { id: 'x1', date: '1405/05/02', amount: 2000000, paymentMethod: 'snap' },
    settings,
    { buy: 1200000, ship: 100000, pack: 0, other: 0 },
    { type: 'exchange', returnAmount: 2000000, newPrice: 2400000, orderCost: 80000 }
  );
  assert.equal(exRow.returnAmount, -400000);
  assert.equal(exRow.netSales, 2400000);
  assert.equal(exRow.commission, Money.applyBp(2400000, 500)); // ۵٪ = ۱۲۰,۰۰۰
  assert.equal(exRow.profit, 2400000 - 120000 - (1200000 + 100000 + 80000));
});

/* --------------------------------------------------------------------------
 * تست ۴: هزینه‌ی تکراری ماهانه/فصلی در تغییر سال، تاریخ پایان، استثنا (skip) و نسبت روز
 * -------------------------------------------------------------------------- */
test('4) Recurring expenses handle year crossing (1404->1405), until, skip[], and day proration', () => {
  const expenses = [
    {
      id: 'rent1',
      type: 'rent',
      amount: 30000000,
      date: '1404/11/01',
      note: 'اجاره فروشگاه',
      recur: { every: 'monthly', until: '1405/02/29', skip: ['1405/01'] },
    },
    {
      id: 'q1',
      type: 'soft',
      amount: 6000000,
      date: '1404/11/01',
      note: 'سرور فصلی',
      recur: { every: 'quarterly', until: '', skip: [] },
    },
  ];

  // بازه عبور از سال: 1404/11/01 تا 1405/02/31 (۴ ماه: 1404/11، 1404/12، 1405/01[skip]، 1405/02)
  const crossYear = Calc.expandExpensesForRange(expenses, '1404/11/01', '1405/02/31');
  const rentItems = crossYear.items.filter((i) => i.id === 'rent1');
  const qItems = crossYear.items.filter((i) => i.id === 'q1');

  assert.deepEqual(
    rentItems.map((i) => i.effectiveYm),
    ['1404/11', '1404/12', '1405/02']
  );
  // 1404/11 + 3 ماه = 1405/02
  assert.deepEqual(
    qItems.map((i) => i.effectiveYm),
    ['1404/11', '1405/02']
  );

  // نسبت روز برای بازه ۱۵ روزه از ماه ۳۰ روزه بهمن 1404
  const halfMonth = Calc.expandExpensesForRange([expenses[0]], '1404/11/01', '1404/11/15');
  assert.equal(halfMonth.total, 15000000);
});

/* --------------------------------------------------------------------------
 * تست ۵: سند دستی نامتوازن رد می‌شود؛ سند متوازن قبول شده و ترازنامه آزمایشی متوازن است
 * -------------------------------------------------------------------------- */
test('5) Unbalanced manual journal is rejected; balanced entry is accepted and trial balance balances', () => {
  const unbalanced = {
    date: '1405/06/10',
    desc: 'سند اشتباه',
    lines: [
      { account: 'bank', debit: 500000, credit: 0 },
      { account: 'sales', debit: 0, credit: 400000 },
    ],
  };
  const checkBad = Ledger.validateEntry(unbalanced);
  assert.equal(checkBad.ok, false);
  assert.throws(() => accRepo.addManualJournal(unbalanced, 'تست'), /تراز نیست/);

  const balanced = {
    date: '1405/06/10',
    desc: 'افزایش سرمایه نقدی',
    lines: [
      { account: 'bank', debit: 10000000, credit: 0 },
      { account: 'equity', debit: 0, credit: 10000000 },
    ],
  };
  const saved = accRepo.addManualJournal(balanced, 'تست');
  assert.ok(saved.id);

  const tb = Ledger.computeTrialBalance([saved]);
  assert.equal(tb.balanced, true);
  assert.equal(tb.totalDebit, 10000000);
  assert.equal(tb.totalCredit, 10000000);
});

/* --------------------------------------------------------------------------
 * تست ۶: ورودی‌های مخرب (XSS، تزریق فرمول CSV، مبلغ منفی، تاریخ نامعتبر، تصویر مخرب)
 * -------------------------------------------------------------------------- */
test('6) Malicious inputs (XSS, CSV formula injection, negative money, invalid Jalali, bad image) are blocked', () => {
  // XSS escaping
  const xss1 = '<img src=x onerror=alert(1)>';
  const xss2 = '"><script>evil()</script>';
  assert.equal(esc(xss1).includes('<img'), false);
  assert.equal(esc(xss2).includes('<script'), false);

  // CSV formula injection
  const csv = buildSafeCsv(['شرح', 'مبلغ'], [
    ['=HYPERLINK("http://evil","click")', '1000'],
    ['+cmd|"/c calc"!A0', '2000'],
    ['@SUM(1+1)', '3000'],
  ]);
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.ok(csv.includes('"\'=HYPERLINK'));
  assert.ok(csv.includes('"\'+cmd'));
  assert.ok(csv.includes('"\'@SUM'));

  // Negative & overflow money
  assert.equal(Money.parseToman('-50000').ok, false);
  assert.equal(Money.parseToman('99999999999999').ok, false);
  assert.equal(Money.parseToman('۱,۲۵۰,۰۰۰').value, 1250000);

  // Invalid Jalali dates (month 13, Mehr 31, Esfand 30 on non-leap year 1405)
  assert.equal(Dates.parseJalali('1405/13/01'), null);
  assert.equal(Dates.parseJalali('1405/07/31'), null);
  assert.equal(Dates.parseJalali('1405/12/30'), null);
  assert.notEqual(Dates.parseJalali('1405/06/31'), null);
  assert.notEqual(Dates.parseJalali('1403/12/30'), null); // 1403 کبیسه است

  // Malicious image data URL (SVG / javascript)
  assert.equal(Validator.validateReceiptDataUrl('data:image/svg+xml;base64,PHN2Zz4=').ok, false);
  assert.equal(Validator.validateReceiptDataUrl('javascript:alert(1)').ok, false);
  assert.equal(Validator.validateReceiptDataUrl('data:image/png;base64,iVBORw0KGgo=').ok, true);
});

/* --------------------------------------------------------------------------
 * تست ۷: کاربر بدون مجوز خصوصی هیچ داده حسابداری روی شبکه دریافت نمی‌کند (تست زنده HTTP)
 * -------------------------------------------------------------------------- */
test('7) Server RBAC: non-private staff receives zero accounting data over HTTP', async () => {
  const srv = await startTestServer();
  try {
    const adminLogin = await apiJson(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'AdminSecret!2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const staffLogin = await apiJson(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'staff@test.local', password: 'StaffSecret!2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.json.accessToken;

    // مدیر داده حسابداری محرمانه ثبت می‌کند
    const putRes = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token: adminToken,
      body: {
        publicPart: { orders: [{ id: 'ord_pub_1', amount: 1500000 }] },
        privatePart: {
          accData: {
            settings: createDefaultSettings(),
            expenses: [{ id: 'exp_secret', amount: 25000000, note: 'حقوق محرمانه' }],
            audit: [{ id: 'aud_1', action: 'create', by: 'admin' }],
          },
        },
      },
    });
    assert.equal(putRes.status, 200);

    // کارمند عادی snapshot می‌گیرد -> privatePart باید کاملاً خالی باشد
    const staffSnap = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'GET',
      token: staffToken,
    });
    assert.equal(staffSnap.status, 200);
    assert.equal(staffSnap.json.publicPart.orders.length, 1);
    assert.deepEqual(staffSnap.json.privatePart, {});
    assert.equal(JSON.stringify(staffSnap.json).includes('حقوق محرمانه'), false);

    // مدیر snapshot می‌گیرد -> داده حسابداری را می‌بیند
    const adminSnap = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'GET',
      token: adminToken,
    });
    assert.equal(adminSnap.status, 200);
    assert.equal(adminSnap.json.privatePart.accData.expenses[0].note, 'حقوق محرمانه');
  } finally {
    await srv.close();
  }
});

/* --------------------------------------------------------------------------
 * تست ۸: بستن ماه مانع ویرایش می‌شود؛ بازکردن فقط برای سرپرست (acc.unlock) با دلیل و ثبت Audit
 * -------------------------------------------------------------------------- */
test('8) Closing a period blocks edits; reopening requires admin acc.unlock + reason + audit log', () => {
  const adminRole = ROLE_PRESETS.admin;
  const accountantRole = ROLE_PRESETS.accountant;

  assert.equal(hasPermission(accountantRole, 'acc.close'), true);
  assert.equal(hasPermission(accountantRole, 'acc.unlock'), false);
  assert.equal(hasPermission(adminRole, 'acc.unlock'), true);

  // حسابدار ماه 1405/08 را می‌بندد
  accRepo.closePeriod('1405/08', 'حسابدار', accountantRole);
  assert.equal(accRepo.isPeriodClosed('1405/08'), true);

  // تلاش برای ویرایش سفارش یا ثبت هزینه در ماه بسته‌شده -> خطای PeriodLockedError
  assert.throws(
    () => accRepo.saveOrderFin('ord_locked', '1405/08/12', { buy: 500000 }),
    PeriodLockedError
  );
  assert.throws(
    () => accRepo.saveExpense({ date: '1405/08/15', amount: 100000, type: 'ads', note: 'تست' }),
    PeriodLockedError
  );

  // تلاش حسابدار برای باز کردن ماه -> خطا
  assert.throws(
    () => accRepo.reopenPeriod('1405/08', 'تست بازکردن غیرمجاز', 'حسابدار', accountantRole),
    /acc\.unlock/
  );

  // تلاش سرپرست بدون دلیل معتبر -> خطا
  assert.throws(
    () => accRepo.reopenPeriod('1405/08', 'نه', 'سرپرست', adminRole),
    /دلیل/
  );

  // باز کردن توسط سرپرست با دلیل معتبر -> موفق + ثبت در Audit
  accRepo.reopenPeriod('1405/08', 'اصلاح فاکتور برگشتی پست پس از تایید مدیر', 'سرپرست', adminRole);
  assert.equal(accRepo.isPeriodClosed('1405/08'), false);

  const lastAudit = accRepo.getAuditLog()[0];
  assert.equal(lastAudit.action, 'reopen_period');
  assert.equal(lastAudit.entityId, '1405/08');
  assert.ok(lastAudit.after.reopenReason.includes('اصلاح فاکتور'));
});

/* --------------------------------------------------------------------------
 * تست ۹: ویرایش همزمان در دو دستگاه بدون بازنویسی بی‌صدا (ConflictError + HTTP 409)
 * -------------------------------------------------------------------------- */
test('9) Concurrent edits raise ConflictError locally and HTTP 409 Conflict on Docker server', async () => {
  // بخش ۱: همزمانی نسخه‌ای محلی در accRepo
  const v1 = accRepo.saveOrderFin('ord_conc_1', '1405/09/10', { buy: 700000 });
  assert.equal(v1.version, 1);
  const v2 = accRepo.saveOrderFin('ord_conc_1', '1405/09/10', { buy: 750000 }, { expectedVersion: 1 });
  assert.equal(v2.version, 2);
  assert.throws(
    () => accRepo.saveOrderFin('ord_conc_1', '1405/09/10', { buy: 800000 }, { expectedVersion: 1 }),
    ConflictError
  );

  // بخش ۲: همزمانی زنده روی سرور داکر + حفاظت فقط‌افزودنی لاگ ممیزی
  const srv = await startTestServer();
  try {
    const login = await apiJson(srv.baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@test.local', password: 'AdminSecret!2026' },
    });
    const token = login.json.accessToken;

    const snap0 = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', { token });
    const baseRev = snap0.json.rev;

    // دستگاه اول با نسخه پایه ذخیره می‌کند -> 200 OK
    const dev1 = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token,
      body: {
        expectedRev: baseRev,
        publicPart: { orders: [{ id: 'dev1_order' }] },
        privatePart: {
          accData: {
            audit: [{ id: 'audit_keep_forever', action: 'create', by: 'dev1' }],
          },
        },
      },
    });
    assert.equal(dev1.status, 200);
    assert.equal(dev1.json.rev, baseRev + 1);

    // دستگاه دوم با همان نسخه قدیمی تلاش به ذخیره می‌کند -> 409 Conflict (داده دستگاه ۱ بازنویسی نمی‌شود)
    const dev2 = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token,
      body: {
        expectedRev: baseRev,
        publicPart: { orders: [{ id: 'dev2_stale_overwrite' }] },
      },
    });
    assert.equal(dev2.status, 409);
    assert.equal(dev2.json.code, 'CONFLICT');

    // حتی اگر کلاینت با نسخه جدید لاگ ممیزی را خالی بفرستد، سرور لاگ‌های قبلی را حفظ می‌کند (append-only)
    const wipeAttempt = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', {
      method: 'PUT',
      token,
      body: {
        expectedRev: dev1.json.rev,
        publicPart: { orders: [{ id: 'dev1_order' }] },
        privatePart: { accData: { audit: [] } },
      },
    });
    assert.equal(wipeAttempt.status, 200);

    const verify = await apiJson(srv.baseUrl, '/api/v1/sync/snapshot', { token });
    assert.equal(verify.json.publicPart.orders[0].id, 'dev1_order');
    assert.equal(
      verify.json.privatePart.accData.audit.some((e) => e.id === 'audit_keep_forever'),
      true
    );
  } finally {
    await srv.close();
  }
});

/* --------------------------------------------------------------------------
 * تست ۱۰: بکاپ امضاشده (SHA-256) و رمزگذاری‌شده (AES-GCM) و رد کردن فایل دستکاری‌شده
 * -------------------------------------------------------------------------- */
test('10) Signed SHA-256 & AES-GCM encrypted backup verifies valid data and rejects tampered/wrong password', async () => {
  const sampleData = accRepo.exportSnapshot();

  // الف) بکاپ امضاشده با SHA-256
  const signedJson = await BackupCrypto.createSignedBackup(sampleData);
  const verified = await BackupCrypto.verifyAndParseBackup(signedJson);
  assert.equal(verified.data.settings.eShip, sampleData.settings.eShip);

  // دستکاری یک عدد داخل فایل امضاشده -> باید خطای Checksum بدهد
  const tamperedObj = JSON.parse(signedJson);
  tamperedObj.data.settings.eShip = 999999;
  await assert.rejects(
    () => BackupCrypto.verifyAndParseBackup(JSON.stringify(tamperedObj)),
    /SHA-256 Checksum/
  );

  // ب) بکاپ رمزگذاری‌شده با AES-256-GCM + PBKDF2
  const encJson = await BackupCrypto.createSignedBackup(sampleData, 'Emperor#2026Strong');
  assert.equal(encJson.includes('orderFin'), false); // محتوا کاملاً رمزگذاری شده است

  // رمز اشتباه -> خطا
  await assert.rejects(
    () => BackupCrypto.verifyAndParseBackup(encJson, 'WrongPassword'),
    /گذرواژه نادرست/
  );

  // رمز درست -> بازیابی کامل و بررسی Checksum موفق
  const dec = await BackupCrypto.verifyAndParseBackup(encJson, 'Emperor#2026Strong');
  assert.equal(dec.data.settings.eShip, sampleData.settings.eShip);
  assert.ok(dec.preview);
});
