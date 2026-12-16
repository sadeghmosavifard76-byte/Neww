/**
 * تست جامع انتها-به-انتهای نسخه ۶ حسابداری (گام ۱۳ — بند ۱ و بند ۴)
 *
 * شامل:
 * ۱) سناریوی کامل یک ماه (۱۴۰۵/۰۳):
 *    - ۳ فروش اسنپ‌پی (۵ میلیون با کارمزد ۱۱٪)، ۱ فروش دیجی‌پی (۴ میلیون با کارمزد ۱۰٪)
 *    - ۲ فروش نقدی (۲.۵م و ۱.۵م)، ۱ سفارش بیعانه‌ای (۶م، بیعانه ۱.۵م + ۳ قسط مساوی + وصول قسط اول)
 *    - ۱۰۰ فروش تأمین‌کننده «همراه چرم» (قیمت خرید ۶۰۰هـ) + ۵ سفارش انبار خودمان (قیمت خرید ۷۰۰هـ)
 *    - ثبت بارکد ۷۰ سفارش تأمین‌کننده (+ ثبت تکراری بارکد برای اثبات ایدمپوتنسی)
 *    - آپلود و تطبیق داده‌های خرید/فروش پلتفرم + ثبت مجدد فایل تکراری
 *    - تسویه هفتگی و ماهانه اسنپ‌پی و تسویه جزئی دیجی‌پی همراه رسید + تأیید مجدد ایدمپوتنت
 *    - تخفیف ماهانه پلتفرم با کد سفارش (دیجی‌پی)
 *    - پرداخت به تأمین‌کننده + بستن ماه ۱۴۰۵/۰۳
 * ۲) بررسی همه‌ی قوانین حسابرسی:
 *    - موجودی هر حساب = مانده حساب‌های نقد/بانک دفتر کل (101 + 102)
 *    - ترازنامه آزمایشی بدهکار = بستانکار
 *    - جمع سود سفارش‌ها = ordersProfit
 *    - مانده کل پلتفرم‌ها = مانده حساب 103 (مطالبات پلتفرم)
 *    - بدهی قابل تسویه تأمین‌کنندگان = مانده حساب 201 (بدهی تأمین‌کننده)
 *    - هیچ مشتری پلتفرمی در لیست بدهکاران مشتری نیست
 *    - ایدمپوتنسی کامل در بارکد تکراری، رسید تسویه تکراری، و آپلود مجدد پلتفرم
 * ۳) پشتیبان‌گیری v5 -> v6، پشتیبان v6 بدون رمز و رمزنگاری‌شده AES-256-GCM،
 *    و سینک دو دستگاه با کنترل همزمانی expectedRev و خطای 409 Conflict + عدم نشت privatePart به staff
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

import {
  AccountingRepository,
  BackupCrypto,
  Calc,
  Ledger,
  Money,
  Reports,
  createDefaultSettings,
  getCachedAccountingBundle,
  clearAccountingCache,
  migrateAccData,
} from '../web/src/core/accountingEngine.js';
import * as Reconcile from '../web/src/core/platformReconcile.js';
import * as PlatformDiscounts from '../web/src/core/platformDiscounts.js';

function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-e2e-v6-'));
  const port = 34000 + Math.floor(Math.random() * 14000);
  const child = spawn(process.execPath, [path.resolve('server/server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_EMAIL: 'admin@e2e.local',
      ADMIN_PASSWORD: 'AdminE2EPassword!99',
      STAFF_EMAIL: 'staff@e2e.local',
      STAFF_PASSWORD: 'StaffE2EPassword!99',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
    child.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code})`));
    });
  });

  return {
    baseUrl,
    ready,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function setupFreshRepo() {
  const repo = new AccountingRepository({ fresh: true });
  repo.importSnapshot(
    migrateAccData({
      schemaVersion: 6,
      settings: {
        ...createDefaultSettings(),
        pct: { ...createDefaultSettings().pct, cash: 0, vat: 0, tax: 0, snap: 1100, digi: 1000 },
        posFeeMode: 'net',
        defaultAccountByChannel: {
          cash: 'acc_cash_1',
          pos: 'acc_bank_1',
          card: 'acc_bank_1',
          deposit: 'acc_bank_1',
          snap: 'acc_bank_1',
          digi: 'acc_bank_1',
          torob: 'acc_bank_1',
          supplier: 'acc_bank_1',
          expense: 'acc_cash_1',
        },
      },
      accounts: [
        { id: 'acc_bank_1', name: 'بانک ملت مرکزی', kind: 'bank', bankName: 'ملت', last4: '4421', openingBalance: 20_000_000, openingDate: '1405/01/01', active: true },
        { id: 'acc_cash_1', name: 'صندوق فروشگاه', kind: 'cash', openingBalance: 5_000_000, openingDate: '1405/01/01', active: true },
      ],
      platformConfigs: [
        {
          id: 'plat_snap',
          key: 'snap',
          label: 'اسنپ‌پی',
          isInstallment: true,
          feeBp: 1100,
          feeSchedule: [{ id: 'fs_snap', fromDate: '1405/01/01', toDate: null, feeBp: 1100, note: '۱۱٪' }],
          settleCycle: 'weekly',
          defaultAccountId: 'acc_bank_1',
          active: true,
        },
        {
          id: 'plat_digi',
          key: 'digi',
          label: 'دیجی‌پی',
          isInstallment: true,
          feeBp: 1000,
          feeSchedule: [{ id: 'fs_digi', fromDate: '1405/01/01', toDate: null, feeBp: 1000, note: '۱۰٪' }],
          settleCycle: 'monthly',
          defaultAccountId: 'acc_bank_1',
          active: true,
        },
        {
          id: 'plat_cash',
          key: 'cash',
          label: 'نقد / کارت / پوز',
          isInstallment: false,
          feeBp: 0,
          feeSchedule: [{ id: 'fs_cash', fromDate: '1405/01/01', toDate: null, feeBp: 0, note: 'بدون کارمزد' }],
          defaultAccountId: 'acc_cash_1',
          active: true,
        },
      ],
    })
  );
  return repo;
}

test('E2E v6 (گام ۱۳.۱): سناریوی کامل یک ماه فروش پلتفرم/نقدی/بیعانه/تأمین‌کننده/انبار/تطبیق/تسویه/تخفیف/بستن ماه و تراز کل حساب‌ها', () => {
  clearAccountingCache();
  const repo = setupFreshRepo();
  const hamrahSup = repo.saveSupplier({ name: 'همراه چرم', phone: '09120000001' }, 'حسابدار');
  const orders = [];
  const omMap = {};
  const ym = '1405/03';

  // ۱) ۳ فروش اسنپ‌پی (۵ میلیون با کارمزد ۱۱٪ => کارمزد ۵۵۰هـ، خالص ۴.۴۵م برای هر کدام)
  for (let i = 1; i <= 3; i += 1) {
    const id = `ord_snap_${i}`;
    const o = {
      id,
      oc: `10${i}`,
      code: 1000 + i,
      date: `1405/03/0${i}`,
      customerName: `مشتری اسنپ ${i}`,
      phone: `0912111000${i}`,
      product: 'کیف چرم اداری',
      amount: 5_000_000,
      paymentMethod: 'snap',
      supplier: 'انبار خودمان',
      status: 'pending',
    };
    orders.push(o);
    repo.saveOrderFin(
      id,
      o.date,
      { payChannel: 'snap', sourcing: 'warehouse', buy: 0, platformOrderRef: `SNP-${i}` },
      { actor: 'حسابدار' }
    );
  }

  // ۲) ۱ فروش دیجی‌پی (۴ میلیون با کارمزد ۱۰٪ => کارمزد ۴۰۰هـ، خالص ۳.۶م)
  const digiOrd = {
    id: 'ord_digi_1',
    oc: '104',
    code: 1004,
    date: '1405/03/04',
    customerName: 'مشتری دیجی ۱',
    phone: '09122220001',
    product: 'نیم‌بوت چرم',
    amount: 4_000_000,
    paymentMethod: 'digi',
    supplier: 'انبار خودمان',
    status: 'pending',
  };
  orders.push(digiOrd);
  repo.saveOrderFin(
    digiOrd.id,
    digiOrd.date,
    { payChannel: 'digi', sourcing: 'warehouse', buy: 0, platformOrderRef: 'DIGI-001' },
    { actor: 'حسابدار' }
  );

  // ۳) ۲ فروش نقدی (۲.۵م و ۱.۵م => جمع ۴م به صندوق)
  const cashAmounts = [2_500_000, 1_500_000];
  cashAmounts.forEach((amt, idx) => {
    const id = `ord_cash_${idx + 1}`;
    const o = {
      id,
      oc: `20${idx + 1}`,
      code: 1100 + idx + 1,
      date: `1405/03/0${idx + 5}`,
      customerName: `مشتری نقدی ${idx + 1}`,
      phone: `0912333000${idx + 1}`,
      product: 'کمربند چرم',
      amount: amt,
      paymentMethod: 'نقد',
      supplier: 'انبار خودمان',
      status: 'delivered',
    };
    orders.push(o);
    repo.saveOrderFin(id, o.date, { payChannel: 'cash', sourcing: 'warehouse', buy: 0, cashAccountId: 'acc_cash_1' }, { actor: 'حسابدار' });
  });

  // ۴) ۱ سفارش بیعانه‌ای (۶م کل، بیعانه ۱.۵م + ۳ قسط مساوی ۱.۵م، پرداخت قسط اول)
  const depOrd = {
    id: 'ord_dep_1',
    oc: '301',
    code: 1201,
    date: '1405/03/07',
    customerName: 'مشتری بیعانه‌ای',
    phone: '09124440001',
    product: 'کت چرم طبیعی',
    amount: 6_000_000,
    deposit: 1_500_000,
    paymentMethod: 'کارت‌به‌کارت',
    supplier: 'انبار خودمان',
    status: 'pending',
  };
  orders.push(depOrd);
  omMap[depOrd.id] = { depositOnly: true };
  repo.saveOrderFin(depOrd.id, depOrd.date, { payChannel: 'cash', sourcing: 'warehouse', buy: 0, cashAccountId: 'acc_bank_1' }, { actor: 'حسابدار' });
  const planRes = repo.saveOrderInstallments(
    depOrd.id,
    depOrd.date,
    [
      { dueDate: '1405/03/15', amount: 1_500_000 },
      { dueDate: '1405/04/15', amount: 1_500_000 },
      { dueDate: '1405/05/15', amount: 1_500_000 },
    ],
    { order: depOrd, om: omMap[depOrd.id], actor: 'حسابدار' }
  );
  const firstInstId = planRes.installments[0].id;
  repo.recordInstallmentPayment(depOrd.id, firstInstId, {
    paidAmount: 1_500_000,
    paidAt: '1405/03/15',
    accountId: 'acc_bank_1',
    receiptText: 'شماره پیگیری قسط اول 9911',
    order: depOrd,
    om: omMap[depOrd.id],
    actor: 'حسابدار',
  });

  // ۵) ۱۰۰ فروش «همراه چرم» با قیمت خرید ۶۰۰هـ + ۵ سفارش انبار خودمان با قیمت خرید ۷۰۰هـ
  for (let i = 1; i <= 100; i += 1) {
    const id = `ord_sup_${i}`;
    const o = {
      id,
      oc: `5${String(i).padStart(3, '0')}`,
      code: 2000 + i,
      date: `1405/03/${String(((i - 1) % 25) + 1).padStart(2, '0')}`,
      customerName: `خریدار چرم ${i}`,
      phone: `0912555${String(i).padStart(4, '0')}`,
      product: 'کفش دربی کلاسیک',
      amount: 1_000_000,
      paymentMethod: 'نقد',
      supplier: 'همراه چرم',
      status: i <= 70 ? 'shipped' : 'pending',
    };
    orders.push(o);
    repo.saveOrderFin(
      id,
      o.date,
      {
        payChannel: 'cash',
        sourcing: 'supplier',
        supplierName: 'همراه چرم',
        buy: 600_000,
        cashAccountId: 'acc_bank_1',
      },
      { actor: 'حسابدار' }
    );
  }

  for (let i = 1; i <= 5; i += 1) {
    const id = `ord_wh_${i}`;
    const o = {
      id,
      oc: `70${i}`,
      code: 3000 + i,
      date: `1405/03/1${i}`,
      customerName: `خریدار انبار ${i}`,
      phone: `0912666000${i}`,
      product: 'کیف پول انبار',
      amount: 1_200_000,
      paymentMethod: 'نقد',
      supplier: 'انبار خودمان',
      status: 'delivered',
    };
    orders.push(o);
    repo.saveOrderFin(
      id,
      o.date,
      {
        payChannel: 'cash',
        sourcing: 'warehouse',
        buy: 700_000,
        cashAccountId: 'acc_cash_1',
      },
      { actor: 'حسابدار' }
    );
  }

  // ثبت همه‌ی تراکنش‌های نقدی سفارش‌ها
  repo.syncOrdersCashTxns(orders, omMap, { actor: 'سیستم' });
  // ایدمپوتنسی: اجرای مجدد syncOrdersCashTxns نباید هیچ تراکنش تکراری بسازد
  const countCashBeforeResync = repo.getData().cashTxns.length;
  repo.syncOrdersCashTxns(orders, omMap, { actor: 'سیستم' });
  assert.equal(repo.getData().cashTxns.length, countCashBeforeResync, 'syncOrdersCashTxns باید کاملاً ایدمپوتنت باشد');

  // ۶) ثبت بارکد ۷۰ سفارش تأمین‌کننده (بدهی همراه چرم به مبلغ ۷۰ × ۶۰۰هـ = ۴۲,۰۰۰,۰۰۰ due می‌شود)
  for (let i = 1; i <= 70; i += 1) {
    const id = `ord_sup_${i}`;
    const bc = `24001000200030000000${String(i).padStart(4, '0')}`;
    const res = repo.registerOrderBarcodeDelivery(id, {
      barcode: bc,
      carrierId: 'post',
      shippedDate: '1405/03/20',
      order: orders.find((x) => x.id === id),
      actor: 'انبار',
    });
    assert.equal(res.updated, true);
  }
  // ثبت مجدد همان بارکد روی سفارش ۱ نباید بدهی را تغییر دهد
  const dupBc = repo.registerOrderBarcodeDelivery('ord_sup_1', {
    barcode: '240010002000300000000001',
    carrierId: 'post',
    shippedDate: '1405/03/20',
    actor: 'انبار',
  });
  assert.equal(dupBc.alreadyDue, true);

  const supLedgersBeforePay = Reports.computeSupplierLedgers(orders, repo.getData(), omMap);
  const hamrahBefore = supLedgersBeforePay.find((s) => s.name === 'همراه چرم');
  assert.ok(hamrahBefore, 'تأمین‌کننده همراه چرم باید در دفتر معین باشد');
  assert.equal(hamrahBefore.totalOrdered, 60_000_000);
  assert.equal(hamrahBefore.totalDelivered, 42_000_000);
  assert.equal(hamrahBefore.pendingDelivery, 18_000_000);

  // ۷) آپلود و تطبیق فروش پلتفرم (۳ اسنپ + ۱ دیجی) + آزمون تکراری نبودن در آپلود مجدد
  const rawSales = [
    { platform: 'snap', platformOrderRef: 'SNP-1', saleDate: '1405/03/01', grossAmount: 5_000_000, feeAmount: 550_000, netAmount: 4_450_000, customerRef: 'مشتری اسنپ 1' },
    { platform: 'snap', platformOrderRef: 'SNP-2', saleDate: '1405/03/02', grossAmount: 5_000_000, feeAmount: 550_000, netAmount: 4_450_000, customerRef: 'مشتری اسنپ 2' },
    { platform: 'snap', platformOrderRef: 'SNP-3', saleDate: '1405/03/03', grossAmount: 5_000_000, feeAmount: 550_000, netAmount: 4_450_000, customerRef: 'مشتری اسنپ 3' },
    { platform: 'digi', platformOrderRef: 'DIGI-001', saleDate: '1405/03/04', grossAmount: 4_000_000, feeAmount: 400_000, netAmount: 3_600_000, customerRef: 'مشتری دیجی ۱' },
  ];
  const snapMatch = Reconcile.matchPlatformSales(
    rawSales.filter((r) => r.platform === 'snap'),
    orders,
    { platform: 'snap', omMap, orderFin: repo.getData().orderFin, platformConfigs: repo.getData().platformConfigs, settings: repo.getData().settings }
  );
  assert.equal(snapMatch.summary.matched, 3);
  const imp1 = repo.applyMatchedPlatformSales(snapMatch.rows, { platform: 'snap', importBatchId: 'b_snap_1', actor: 'حسابدار' });
  assert.equal(imp1.inserted.length, 3);
  // آپلود مجدد فایل تکراری اسنپ‌پی
  const impDup = repo.applyMatchedPlatformSales(snapMatch.rows, { platform: 'snap', importBatchId: 'b_snap_dup', actor: 'حسابدار' });
  assert.equal(impDup.inserted.length, 0);
  assert.equal(impDup.skipped.length, 3);

  const digiMatch = Reconcile.matchPlatformSales(
    rawSales.filter((r) => r.platform === 'digi'),
    orders,
    { platform: 'digi', omMap, orderFin: repo.getData().orderFin, platformConfigs: repo.getData().platformConfigs, settings: repo.getData().settings }
  );
  assert.equal(digiMatch.summary.matched, 1);
  repo.applyMatchedPlatformSales(digiMatch.rows, { platform: 'digi', importBatchId: 'b_digi_1', actor: 'حسابدار' });

  // ۸) تسویه هفتگی و ماهانه اسنپ‌پی با رسید + تسویه جزئی دیجی‌پی
  const stSnapW = repo.saveSettlement(
    {
      platform: 'snap',
      kind: 'weekly',
      receivedDate: '1405/03/10',
      amount: 8_900_000,
      accountId: 'acc_bank_1',
      receiptText: 'رسید شبا اسنپ هفته اول',
      allocations: [
        { orderId: 'ord_snap_1', amount: 4_450_000 },
        { orderId: 'ord_snap_2', amount: 4_450_000 },
      ],
      note: 'تسویه هفتگی اسنپ‌پی',
    },
    { actor: 'حسابدار' }
  );
  repo.confirmSettlement(stSnapW.id, { actor: 'حسابدار' });
  // ایدمپوتنسی: تایید مجدد همان تسویه نباید تراکنش تکراری بسازد
  repo.confirmSettlement(stSnapW.id, { actor: 'حسابدار' });

  const stSnapM = repo.saveSettlement(
    {
      platform: 'snap',
      kind: 'monthly',
      receivedDate: '1405/03/28',
      amount: 4_450_000,
      accountId: 'acc_bank_1',
      receiptText: 'رسید تسویه ماهانه اسنپ',
      allocations: [{ orderId: 'ord_snap_3', amount: 4_450_000 }],
      note: 'تسویه پایان ماه اسنپ‌پی',
    },
    { actor: 'حسابدار' }
  );
  repo.confirmSettlement(stSnapM.id, { actor: 'حسابدار' });

  const stDigi = repo.saveSettlement(
    {
      platform: 'digi',
      kind: 'monthly',
      receivedDate: '1405/03/26',
      amount: 2_000_000,
      accountId: 'acc_bank_1',
      receiptText: 'واریز جزئی دیجی‌پی',
      allocations: [{ orderId: 'ord_digi_1', amount: 2_000_000 }],
      note: 'تسویه جزئی دیجی‌پی',
    },
    { actor: 'حسابدار' }
  );
  repo.confirmSettlement(stDigi.id, { actor: 'حسابدار' });

  // ۹) تخفیف ماهانه با کد سفارش روی دیجی‌پی (۲۰۰,۰۰۰ تومان بازگشت کارمزد)
  const discPreview = PlatformDiscounts.previewDiscountBatch({
    mode: 'by_ref',
    platform: 'digi',
    fromDate: '1405/03/01',
    toDate: '1405/03/31',
    entries: [{ ref: 'DIGI-001', amount: 200_000, hasExplicitAmount: true }],
    orders,
    accData: repo.getData(),
    omMap,
    isPeriodClosedFn: (d) => repo.isPeriodClosed(d),
  });
  assert.equal(discPreview.rows.length, 1);
  repo.applyDiscountBatch(discPreview, { reason: 'تخفیف ماهانه دیجی‌پی کد DIGI-001', orders, actor: 'حسابدار' });

  // ۱۰) پرداخت به تأمین‌کننده همراه چرم (۲۲,۰۰۰,۰۰۰ از بانک ملت -> مانده قابل تسویه ۲۰,۰۰۰,۰۰۰)
  repo.addPayment(
    {
      kind: 'supplier',
      supplierId: hamrahSup.id,
      from: 'acc_bank_1',
      amount: 22_000_000,
      date: '1405/03/27',
      note: 'پرداخت اول به همراه چرم بابت ۷۰ سفارش بارکددار',
    },
    'حسابدار'
  );

  // ۱۱) بستن ماه ۱۴۰۵/۰۳
  repo.closePeriod(ym, 'مدیر کل', { isAdmin: true, permissions: ['*'] });
  assert.equal(repo.isPeriodClosed('1405/03/15'), true);

  // ====== حسابرسی کامل ۷ شاخص (الف تا ز) ======
  const accData = repo.getData();
  const bundle = getCachedAccountingBundle({
    orders,
    rev: 1,
    accData,
    omMap,
    cxMap: {},
    filters: { month: ym },
    includeReceivables: true,
    includeSuppliers: true,
    includeAccountBalances: true,
    includeLedger: true,
  });

  const { summary, receivables, supplierLedgers, accountBalances, ledgerData } = bundle;
  const { trialBalance } = ledgerData;

  // (ب) ترازنامه آزمایشی: بدهکار === بستانکار
  assert.equal(trialBalance.balanced, true, 'ترازنامه آزمایشی باید کاملاً تراز باشد');
  assert.equal(trialBalance.totalDebit, trialBalance.totalCredit);

  // (الف) موجودی حساب‌ها = مانده حساب‌های ۱۰۱ + ۱۰۲ در دفتر کل (شامل مانده اول دوره)
  const totalComputedBankCash = accountBalances.reduce((s, a) => s + a.computedBalance, 0);
  const acc101 = trialBalance.accounts.find((a) => a.code === '101');
  const acc102 = trialBalance.accounts.find((a) => a.code === '102');
  const ledgerBankCashBalance = (acc101?.balance || 0) + (acc102?.balance || 0);
  assert.equal(
    totalComputedBankCash,
    ledgerBankCashBalance,
    'مجموع موجودی واقعی حساب‌ها باید دقیقاً برابر مانده دفتر کل (101+102) باشد'
  );

  // (ج) جمع سود سفارش‌ها = سود کل سفارش‌ها
  const rowProfitSum = summary.rows.reduce((s, r) => s + r.profit, 0);
  assert.equal(rowProfitSum, summary.ordersProfit, 'جمع سود تک‌تک سفارش‌ها باید برابر ordersProfit باشد');

  // (د) مانده هر پلتفرم + کل پلتفرم‌ها === مانده حساب 103
  const snapBucket = receivables.platforms.find((p) => p.platform === 'snap');
  const digiBucket = receivables.platforms.find((p) => p.platform === 'digi');
  assert.equal(snapBucket.remaining, 0, 'اسنپ‌پی کاملاً تسویه شده است');
  // دیجی‌پی: ۴م - ۱۰٪ (۴۰۰هـ) + ۲۰۰هـ تخفیف = ۳,۸۰۰,۰۰۰ خالص؛ تسویه ۲,۰۰۰,۰۰۰ => مانده ۱,۸۰۰,۰۰۰
  assert.equal(digiBucket.remaining, 1_800_000);
  const acc103 = trialBalance.accounts.find((a) => a.code === '103');
  assert.equal(acc103.balance, receivables.totals.netPlatformBalance, 'مانده حساب 103 باید با مانده کل مطالبات پلتفرم برابر باشد');

  // (هـ) بدهی قابل تسویه تأمین‌کنندگان === مانده حساب 201 (بستانکار منهای بدهکار)
  const hamrahEnd = supplierLedgers.find((s) => s.name === 'همراه چرم');
  assert.equal(hamrahEnd.totalOrdered, 60_000_000);
  assert.equal(hamrahEnd.totalDelivered, 42_000_000);
  assert.equal(hamrahEnd.totalPaid, 22_000_000);
  assert.equal(hamrahEnd.dueBalance, 20_000_000);
  const totalSuppliersPayable = supplierLedgers.reduce((s, x) => s + x.dueBalance, 0);
  const acc201 = trialBalance.accounts.find((a) => a.code === '201');
  const acc201CreditBalance = (acc201?.credit || 0) - (acc201?.debit || 0);
  assert.equal(acc201CreditBalance, totalSuppliersPayable, 'حساب 201 باید دقیقاً برابر جمع بدهی قابل تسویه تأمین‌کنندگان باشد');

  // (و) هیچ مشتری پلتفرمی در لیست بدهکاران نیست
  const debtorIds = new Set(receivables.customerDeposits.map((d) => d.orderId));
  assert.equal(debtorIds.has('ord_snap_1'), false);
  assert.equal(debtorIds.has('ord_snap_2'), false);
  assert.equal(debtorIds.has('ord_snap_3'), false);
  assert.equal(debtorIds.has('ord_digi_1'), false);
  assert.equal(debtorIds.has('ord_dep_1'), true, 'فقط مشتری بیعانه‌دار (مبلغ ۶م - ۳م پرداختی = ۳م مانده) باید در بدهکاران باشد');
  assert.equal(receivables.customerDeposits.find((d) => d.orderId === 'ord_dep_1').remaining, 3_000_000);

  // (ز) عدم تکرار هیچ تراکنش تسویه یا بارکد در cashTxns
  const settleCashTxns = accData.cashTxns.filter((t) => !t.deletedAt && t.source?.type === 'settlement');
  assert.equal(settleCashTxns.length, 3, 'دقیقاً باید ۳ تراکنش تسویه پلتفرم وجود داشته باشد');
});

test('E2E v6 (گام ۱۳.۴): بازیابی بکاپ v5 در v6، اکسپورت/ایمپورت رمزنگاری‌شده AES-256-GCM، و سینک دو دستگاه با ۴۰۹ و RBAC سرور', async () => {
  // الف) بازیابی بکاپ v5 به v6 و بررسی حفظ موجودی‌ها و داده‌ها
  const v5Envelope = {
    v: 2,
    exportedAt: '2026-01-01T00:00:00.000Z',
    data: {
      schemaVersion: 5,
      settings: { v: 5, pct: { snap: 600, digi: 800, torob: 700, cash: 0, other: 0, vat: 0, tax: 0 }, defaultCommBp: 500 },
      accounts: [{ id: 'acc_bank_legacy', name: 'حساب قدیمی', kind: 'bank', openingBalance: 10_000_000, openingDate: '1404/01/01', active: true }],
      expenses: [{ id: 'exp_v5', date: '1404/05/01', type: 'rent', amount: 1_000_000, accountId: 'acc_bank_legacy', note: 'اجاره v5' }],
      payments: [{ id: 'pay_v5', date: '1404/05/02', kind: 'owner_invest', to: 'acc_bank_legacy', amount: 3_000_000, note: 'آورده v5' }],
      suppliers: [],
      cheques: [],
      journal: [],
      orderFin: { ord_v5_1: { buy: 400_000, payChannel: 'snap' } },
      periods: {},
      audit: [],
    },
  };
  const v5SignedJson = await BackupCrypto.createSignedBackup(v5Envelope.data, '');
  const restoredV5 = await BackupCrypto.verifyAndParseBackup(v5SignedJson, '');
  assert.equal(restoredV5.data.schemaVersion, 6);
  assert.equal(restoredV5.data.cashTxns.length >= 2, true, 'تراکنش‌های هزینه و پرداخت v5 باید به cashTxns مهاجرت کنند');
  const snapCfgFromV5 = restoredV5.data.platformConfigs.find((c) => c.key === 'snap');
  assert.ok(snapCfgFromV5);

  // ب) اکسپورت/ایمپورت v6 رمزنگاری‌شده با رمز و تشخیص دستکاری / رمز غلط
  const repo = setupFreshRepo();
  const encBackup = await BackupCrypto.createSignedBackup(repo.getData(), 'StrongV6Secret#2026');
  const parsedEnc = JSON.parse(encBackup);
  assert.equal(parsedEnc.encrypted, true);
  assert.equal(parsedEnc.alg, 'AES-GCM');

  await assert.rejects(() => BackupCrypto.verifyAndParseBackup(encBackup, 'WrongPassword!'), /گذرواژه نادرست/);
  const verifiedV6 = await BackupCrypto.verifyAndParseBackup(encBackup, 'StrongV6Secret#2026');
  assert.equal(verifiedV6.data.schemaVersion, 6);
  assert.equal(verifiedV6.data.accounts.length, 2);

  // ج) سینک دو دستگاه با server/server.mjs و خطای 409 در تداخل نسخه + چک privatePart برای staff
  const srv = startTestServer();
  await srv.ready;
  try {
    const login = async (email, password) => {
      const r = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      return (await r.json()).accessToken;
    };

    const devAToken = await login('admin@e2e.local', 'AdminE2EPassword!99');
    const devBToken = await login('admin@e2e.local', 'AdminE2EPassword!99');
    const staffToken = await login('staff@e2e.local', 'StaffE2EPassword!99');

    // دستگاه A نسخه اول را با موفقیت می‌فرستد
    const put1 = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devAToken}` },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: { orders: [{ id: 'o_sync_1', customerName: 'آرش', amount: 3_000_000 }] },
        privatePart: { accData: repo.getData() },
      }),
    });
    assert.equal(put1.status, 200);
    const body1 = await put1.json();
    assert.equal(body1.rev, 2);

    // دستگاه B با expectedRev قدیمی (۱) می‌فرستد -> باید HTTP 409 Conflict بگیرد
    const putConflict = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devBToken}` },
      body: JSON.stringify({
        expectedRev: 1,
        publicPart: { orders: [{ id: 'o_sync_stale', customerName: 'قدیمی', amount: 1_000_000 }] },
        privatePart: { accData: repo.getData() },
      }),
    });
    assert.equal(putConflict.status, 409, 'ارسال نسخه قدیمی توسط دستگاه دوم باید 409 بدهد');

    // دستگاه B بعد از دریافت rev جدید با expectedRev=2 موفق می‌شود
    const put2 = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devBToken}` },
      body: JSON.stringify({
        expectedRev: 2,
        publicPart: { orders: [{ id: 'o_sync_1', customerName: 'آرش', amount: 3_000_000 }, { id: 'o_sync_2', customerName: 'سارا', amount: 2_000_000 }] },
        privatePart: { accData: repo.getData() },
      }),
    });
    assert.equal(put2.status, 200);
    const body2 = await put2.json();
    assert.equal(body2.rev, 3);

    // بررسی حریم خصوصی: staff نباید داده‌های حساس حسابداری (مانده بانک/قیمت خرید) را دریافت کند
    const staffSnap = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffSnap.status, 200);
    const staffJson = await staffSnap.json();
    assert.equal(staffJson.privatePart?.accData?.accounts, undefined, 'کارمند عادی هرگز نباید حساب‌ها و مانده بانک را دریافت کند');
    assert.equal(staffJson.privatePart?.accData?.cashTxns, undefined, 'کارمند عادی هرگز نباید گردش نقدی را دریافت کند');
  } finally {
    await srv.stop();
  }
});
