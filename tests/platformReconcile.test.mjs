/**
 * تست‌های جامع گام ۳ (منطق جدید بدهکار و طلب پلتفرم‌ها) و گام ۴ (ورود فروش پلتفرم، تطبیق ۴ سطحی و تسویه با رسید)
 *
 * اجرا: node --test tests/platformReconcile.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateOrderPaymentStatus,
  calculateCustomerPaymentTotals,
  renderPaymentStatusPillsHtml,
} from '../web/src/core/paymentStatus.js';
import { buildAllCustomerProfiles } from '../web/src/core/crmEngine.js';
import {
  Calc,
  Ledger,
  Reports,
  Reconcile,
  accRepo,
  migrateAccData,
  createDefaultSettings,
} from '../web/src/core/accountingEngine.js';
import { MAX_SAFE_TOMAN_V6 as MAX_SAFE_TOMAN } from '../web/src/core/accountingModelV6.js';

function createFreshAccRepoWithBank() {
  accRepo.importSnapshot(
    migrateAccData({
      schemaVersion: 6,
      settings: createDefaultSettings(),
      accounts: [
        { id: 'acc_bank_1', name: 'بانک ملت', kind: 'bank', openingBalance: 10000000 },
        { id: 'acc_cash_1', name: 'صندوق فروشگاه', kind: 'cash', openingBalance: 2000000 },
      ],
      platformConfigs: [
        {
          id: 'plat_snap',
          key: 'snap',
          label: 'اسنپ‌پی',
          isInstallment: true,
          feeBp: 1100,
          feeSchedule: [{ id: 'fs_snap', fromDate: '1404/01/01', toDate: null, feeBp: 1100, note: '۱۱٪' }],
          settleCycle: 'weekly',
          defaultAccountId: 'acc_bank_1',
          active: true,
        },
        {
          id: 'plat_digi',
          key: 'digi',
          label: 'دیجی‌پی',
          isInstallment: true,
          feeBp: 550,
          feeSchedule: [{ id: 'fs_digi', fromDate: '1404/01/01', toDate: null, feeBp: 550, note: '۵.۵٪' }],
          settleCycle: 'monthly',
          defaultAccountId: 'acc_bank_1',
          active: true,
        },
      ],
    })
  );
  return accRepo.getData();
}

test('step3-1) SnappPay 5M sale at 11%: customer remaining = 0, platformReceivable = 4,450,000, not in customer debtors', () => {
  const accData = createFreshAccRepoWithBank();
  const snapOrder = {
    id: 'ord_snap_5m',
    code: 2001,
    stableCode: '2001',
    date: '1405/03/10',
    customerName: 'سارا محمدی',
    customer: 'سارا محمدی',
    phone: '09121112233',
    product: 'کیف چرم طبیعی',
    amount: 5000000,
    deposit: 0,
    paymentMethod: 'snap',
  };

  const pay = calculateOrderPaymentStatus(snapOrder, {}, null, {
    platformConfigs: accData.platformConfigs,
    settings: accData.settings,
  });

  assert.equal(pay.status, 'platform_pending');
  assert.equal(pay.isPlatform, true);
  assert.equal(pay.platformKey, 'snap');
  assert.equal(pay.platformLabel, 'اسنپ‌پی');
  assert.equal(pay.remaining, 0, 'Customer must NOT be marked as debtor on SnappPay order');
  assert.equal(pay.hasRemaining, false);
  assert.equal(pay.platformFee, 550000);
  assert.equal(pay.platformReceivable, 4450000);

  // نشان HTML باید طلب از اسنپ‌پی باشد و هیچ نشان مانده قرمز نداشته باشد
  const pillHtml = renderPaymentStatusPillsHtml(pay);
  assert.match(pillHtml, /طلب از اسنپ‌پی/);
  assert.doesNotMatch(pillHtml, /pay-rem-pill/);

  // در پروفایل مشتری CRM نیز مشتری بدهکار نیست (totalRemaining === 0)
  const profiles = buildAllCustomerProfiles({
    orders: [snapOrder],
    customers: [{ id: 'c_sara', customerNumber: '2001', name: 'سارا محمدی', phone: '09121112233' }],
    crm: { calls: [], om: {}, followups: [], cdata: {}, cnotes: {} },
    accounting: accData,
  });
  const p = profiles.find((x) => x.phone === '09121112233' || x.displayPhone === '09121112233');
  assert.ok(p);
  assert.equal(p.totalRemaining, 0);
  assert.equal(p.openBalanceOrdersCount, 0);
  assert.equal(p.orders[0].payment.status, 'platform_pending');
  assert.equal(p.orders[0].payment.platformReceivable, 4450000);

  // مشتری حتی اگر فیلد deposit جزئی داشت ولی سفارش پلتفرمی (غیراز depositOnly) بود، باز هم بدهکار نیست
  const totals = calculateCustomerPaymentTotals([snapOrder], {}, {}, { platformConfigs: accData.platformConfigs });
  assert.equal(totals.totalRemaining, 0);
  assert.equal(totals.totalPlatformReceivable, 4450000);
  assert.equal(totals.platformPendingOrdersCount, 1);
});

test('step3-2) Platform order with partial return + customer deposit order + legacy v5 order without payChannel', () => {
  const accData = createFreshAccRepoWithBank();

  // الف) سفارش اسنپ‌پی ۵م با مرجوعی جزئی ۱م => فروش خالص ۴م، کارمزد ۱۱٪ = ۴۴۰٬۰۰۰، طلب از اسنپ = ۳٬۵۶۰٬۰۰۰
  const partialRetSnap = {
    id: 'ord_snap_ret',
    code: 2002,
    date: '1405/03/12',
    customerName: 'علی کریمی',
    phone: '09122223344',
    product: 'کفش و کمربند',
    amount: 5000000,
    paymentMethod: 'snap',
    returns: [{ id: 'ret1', refundAmount: 1000000 }],
  };
  const payRet = calculateOrderPaymentStatus(partialRetSnap, {}, null, { platformConfigs: accData.platformConfigs });
  assert.equal(payRet.payable, 4000000);
  assert.equal(payRet.platformFee, 440000);
  assert.equal(payRet.platformReceivable, 3560000);
  assert.equal(payRet.remaining, 0);
  assert.equal(payRet.status, 'platform_pending');

  // ب) مشتری بیعانه‌دار نقدی همچنان بدهکار است
  const depOrder = {
    id: 'ord_dep_cust',
    code: 2003,
    date: '1405/03/14',
    customerName: 'زهرا نوری',
    phone: '09123334455',
    product: 'پالتو چرم',
    amount: 6000000,
    deposit: 2000000,
    paymentMethod: 'cash',
  };
  const payDep = calculateOrderPaymentStatus(depOrder, {}, null, { platformConfigs: accData.platformConfigs });
  assert.equal(payDep.remaining, 4000000);
  assert.equal(payDep.hasRemaining, true);
  assert.equal(payDep.status, 'partial');

  // ج) سفارش قدیمی v5 بدون payChannel و بدون paymentMethod رفتار قبلی را حفظ می‌کند
  const legacyV5 = { id: 'ord_v5', code: 2004, date: '1404/11/01', customerName: 'قدیمی', amount: 3000000, deposit: 0 };
  const payLegacy = calculateOrderPaymentStatus(legacyV5, {}, null, { platformConfigs: accData.platformConfigs });
  assert.equal(payLegacy.status, 'settled');
  assert.equal(payLegacy.remaining, 0);
  assert.equal(payLegacy.isPlatform, false);

  // گزارش مطالبات ۳ بخش مجزا دارد: پلتفرم‌ها جدا، بیعانه مشتریان فقط زهرا نوری (بدون سارا/علی)
  const rec = Reports.computeReceivables([partialRetSnap, depOrder, legacyV5], accData, {});
  assert.equal(rec.customerDeposits.length, 1);
  assert.equal(rec.customerDeposits[0].orderId, 'ord_dep_cust');
  assert.equal(rec.customerDeposits[0].remaining, 4000000);

  const snapBucket = rec.platforms.find((p) => p.platform === 'snap');
  assert.ok(snapBucket);
  assert.equal(snapBucket.grossOrderSales, 4000000);
  assert.equal(snapBucket.totalFee, 440000);
  assert.equal(snapBucket.netSales, 3560000);
  assert.equal(snapBucket.remaining, 3560000);
});

test('step3-3) Ledger account 103 (receivable_platform) balance === Reports.computeReceivables totals.netPlatformBalance', () => {
  createFreshAccRepoWithBank();
  const orders = [
    { id: 'o1', code: 3001, date: '1405/03/02', customerName: 'مشتری ۱', product: 'کیف', amount: 5000000, paymentMethod: 'snap' },
    { id: 'o2', code: 3002, date: '1405/03/05', customerName: 'مشتری ۲', product: 'کفش', amount: 4000000, paymentMethod: 'digi' },
    { id: 'o3', code: 3003, date: '1405/03/08', customerName: 'مشتری ۳', product: 'کمربند', amount: 2000000, paymentMethod: 'cash' },
  ];

  // ثبت و تأیید یک تسویه جزئی ۲٬۰۰۰٬۰۰۰ تومانی از اسنپ‌پی
  const st = accRepo.saveSettlement({
    platform: 'snap',
    kind: 'weekly',
    receivedDate: '1405/03/10',
    amount: 2000000,
    accountId: 'acc_bank_1',
    allocations: [{ orderId: 'o1', amount: 2000000 }],
    note: 'تسویه جزئی هفته اول',
  });
  accRepo.confirmSettlement(st.id);

  const accData = accRepo.getData();
  const rec = Reports.computeReceivables(orders, accData, {});
  const summary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/03/01', endDate: '1405/03/31' },
  });
  const entries = Ledger.buildAutoEntries(summary, accData);
  const tb = Ledger.computeTrialBalance(entries);

  assert.equal(tb.balanced, true, 'Trial balance must always be balanced');
  const acc103 = tb.accounts.find((a) => a.key === 'receivable_platform');
  assert.ok(acc103, 'Account 103 (receivable_platform) must exist in ledger');

  // اسنپ خالص: 4,450,000 - 2,000,000 = 2,450,000 | دیجی خالص: 4,000,000 - 220,000 = 3,780,000 | جمع = 6,230,000
  assert.equal(rec.totals.netPlatformBalance, 6230000);
  assert.equal(acc103.balance, rec.totals.netPlatformBalance, 'Account 103 balance MUST equal total platform receivables');
});

test('step4-1) Platform spreadsheet parsing: Persian/Arabic digits, Rial->Toman ÷10, duplicates & MAX_SAFE_TOMAN cap', () => {
  const headers = ['شماره سفارش پلتفرم', 'تاریخ فروش', 'مبلغ کل', 'کارمزد', 'نام خریدار', 'شماره موبایل'];
  const mapping = Reconcile.detectPlatformColumns(headers);
  assert.equal(mapping.platformOrderRef, 'شماره سفارش پلتفرم');
  assert.equal(mapping.saleDate, 'تاریخ فروش');
  assert.equal(mapping.grossAmount, 'مبلغ کل');
  assert.equal(mapping.feeAmount, 'کارمزد');
  assert.equal(mapping.customerName, 'نام خریدار');
  assert.equal(mapping.customerPhone, 'شماره موبایل');

  // ورودی با اعداد فارسی/عربی و واحد ریال (۵۰٬۰۰۰٬۰۰۰ ریال = ۵٬۰۰۰٬۰۰۰ تومان) + ردیف تکراری + سقف غیرمجاز
  const rawRows = [
    {
      'شماره سفارش پلتفرم': 'SNP-۱۰۰۱',
      'تاریخ فروش': '۱۴۰۵/۰۳/۱۰',
      'مبلغ کل': '۵۰٬۰۰۰٬۰۰۰ ریال',
      'کارمزد': '۵٬۵۰۰٬۰۰۰',
      'نام خریدار': 'سارا محمدی',
      'شماره موبایل': '۰۹۱۲۱۱۱۲۲۳۳',
    },
    // تکراری درون همان فایل
    {
      'شماره سفارش پلتفرم': 'SNP-1001',
      'تاریخ فروش': '1405/03/10',
      'مبلغ کل': '50000000',
      'کارمزد': '5500000',
      'نام خریدار': 'سارا محمدی',
      'شماره موبایل': '09121112233',
    },
    // تکراری نسبت به داده‌های موجود در سیستم
    {
      'شماره سفارش پلتفرم': 'SNP-EXIST',
      'تاریخ فروش': '1405/03/09',
      'مبلغ کل': '20000000',
      'کارمزد': '2200000',
      'نام خریدار': 'قدیمی',
      'شماره موبایل': '09120000000',
    },
    // بالاتر از سقف مجاز MAX_SAFE_TOMAN
    {
      'شماره سفارش پلتفرم': 'SNP-OVER',
      'تاریخ فروش': '1405/03/11',
      'مبلغ کل': String((MAX_SAFE_TOMAN + 5000) * 10),
      'کارمزد': '0',
      'نام خریدار': 'سقف',
      'شماره موبایل': '09129999999',
    },
  ];

  const mapped = Reconcile.mapSpreadsheetToPlatformSales(rawRows, mapping, {
    platform: 'snap',
    isRial: true,
    existingSales: [{ id: 'ex1', platform: 'snap', platformOrderRef: 'SNP-EXIST', deletedAt: null }],
  });

  assert.equal(mapped.validRows.length, 1);
  assert.equal(mapped.duplicateRows.length, 2);
  assert.equal(mapped.errorRows.length, 1);
  assert.equal(mapped.validRows[0].platformOrderRef, 'SNP-1001');
  assert.equal(mapped.validRows[0].saleDate, '1405/03/10');
  assert.equal(mapped.validRows[0].grossAmount, 5000000);
  assert.equal(mapped.validRows[0].feeAmount, 550000);
  assert.equal(mapped.validRows[0].netAmount, 4450000);
});

test('step4-2) 4-tier matching (ref, phone+amount+date±3, name+amount, amount_diff) + fee_diff + unmatched_platform & unmatched_system', () => {
  const accData = createFreshAccRepoWithBank();
  const orders = [
    // سطح ۱: کد مرجع ذخیره‌شده
    { id: 'o_t1', code: 4001, date: '1405/03/01', customerName: 'نرگس احمدی', phone: '09121000001', amount: 5000000, paymentMethod: 'snap' },
    // سطح ۲: موبایل + مبلغ + تاریخ (۲ روز اختلاف، در بازه ±۳ روز) + اختلاف کارمزد
    { id: 'o_t2', code: 4002, date: '1405/03/05', customerName: 'مهدی حسینی', phone: '09121000002', amount: 3000000, paymentMethod: 'snap' },
    // سطح ۳: نام + مبلغ (بدون موبایل در فایل پلتفرم)
    { id: 'o_t3', code: 4003, date: '1405/03/08', customerName: 'فاطمه كریمی', phone: '09121000003', amount: 2500000, paymentMethod: 'snap' },
    // سطح ۴: موبایل + تاریخ با اختلاف مبلغ فروش (amount_diff)
    { id: 'o_t4', code: 4004, date: '1405/03/10', customerName: 'رضا جلالی', phone: '09121000004', amount: 4000000, paymentMethod: 'snap' },
    // فقط در سیستم ما (unmatched_system)
    { id: 'o_sys_only', code: 4005, date: '1405/03/12', customerName: 'پویا راد', phone: '09121000005', amount: 1800000, paymentMethod: 'snap' },
  ];

  const orderFin = {
    o_t1: { orderId: 'o_t1', payChannel: 'snap', platformOrderRef: 'SNP-REF-1' },
  };

  const sales = [
    // تطبیق سطح ۱ کامل (کارمزد ۵۵۰٬۰۰۰ مطابق ۱۱٪)
    { platform: 'snap', platformOrderRef: 'SNP-REF-1', saleDate: '1405/03/01', grossAmount: 5000000, feeAmount: 550000, netAmount: 4450000 },
    // تطبیق سطح ۲ با اختلاف کارمزد (۱۱٪ از ۳م = ۳۳۰٬۰۰۰ ولی پلتفرم ۳۶۰٬۰۰۰ کم کرده)
    { platform: 'snap', platformOrderRef: 'SNP-REF-2', saleDate: '1405/03/07', grossAmount: 3000000, feeAmount: 360000, netAmount: 2640000, customerPhone: '09121000002' },
    // تطبیق سطح ۳ با نام نرمال‌شده (ک عربی vs فارسی) و مبلغ دقیق
    { platform: 'snap', platformOrderRef: 'SNP-REF-3', saleDate: '1405/03/08', grossAmount: 2500000, feeAmount: 275000, netAmount: 2225000, customerName: 'فاطمه کریمی' },
    // تطبیق سطح ۴ با اختلاف مبلغ (در سیستم ۴م، در پلتفرم ۴٫۲م)
    { platform: 'snap', platformOrderRef: 'SNP-REF-4', saleDate: '1405/03/11', grossAmount: 4200000, feeAmount: 462000, netAmount: 3738000, customerPhone: '09121000004' },
    // فقط در پلتفرم (unmatched_platform)
    { platform: 'snap', platformOrderRef: 'SNP-GHOST', saleDate: '1405/03/15', grossAmount: 1500000, feeAmount: 165000, netAmount: 1335000, customerName: 'ناشناس' },
  ];

  const recon = Reconcile.matchPlatformSales(sales, orders, {
    platform: 'snap',
    orderFin,
    platformConfigs: accData.platformConfigs,
    settings: accData.settings,
  });

  const r1 = recon.rows.find((x) => x.platformOrderRef === 'SNP-REF-1');
  const r2 = recon.rows.find((x) => x.platformOrderRef === 'SNP-REF-2');
  const r3 = recon.rows.find((x) => x.platformOrderRef === 'SNP-REF-3');
  const r4 = recon.rows.find((x) => x.platformOrderRef === 'SNP-REF-4');
  const r5 = recon.rows.find((x) => x.platformOrderRef === 'SNP-GHOST');

  assert.equal(r1.matchedOrderId, 'o_t1');
  assert.equal(r1.matchTier, 'tier1_ref');
  assert.equal(r1.matchStatus, 'matched');

  assert.equal(r2.matchedOrderId, 'o_t2');
  assert.equal(r2.matchTier, 'tier2_phone_amount_date');
  assert.equal(r2.matchStatus, 'fee_diff');
  assert.equal(r2.feeDiff, 30000);

  assert.equal(r3.matchedOrderId, 'o_t3');
  assert.equal(r3.matchTier, 'tier3_name_amount');
  assert.equal(r3.matchStatus, 'matched');

  assert.equal(r4.matchedOrderId, 'o_t4');
  assert.equal(r4.matchStatus, 'amount_diff');
  assert.equal(r4.amountDiff, 200000);

  assert.equal(r5.matchedOrderId, null);
  assert.equal(r5.matchStatus, 'unmatched_platform');

  assert.equal(recon.unmatchedSystem.length, 1);
  assert.equal(recon.unmatchedSystem[0].orderId, 'o_sys_only');

  // ثبت تطبیق در accRepo بدون تکرار
  const applied1 = accRepo.applyMatchedPlatformSales(recon.rows, { platform: 'snap', actor: 'حسابدار' });
  assert.equal(applied1.inserted.length, 5);
  const applied2 = accRepo.applyMatchedPlatformSales(recon.rows, { platform: 'snap', actor: 'حسابدار' });
  assert.equal(applied2.inserted.length, 0);
  assert.equal(applied2.skipped.length, 5);

  // بررسی اعمال کارمزد واقعی روی o_t2 در گزارش اختلاف
  const rec = Reports.computeReceivables(orders, accRepo.getData(), {});
  const disc = Reconcile.computeDiscrepancyReport(rec, accRepo.getData());
  const v2 = disc.orderVariances.find((v) => v.orderId === 'o_t2');
  assert.ok(v2, 'Discrepancy report must include fee variance on o_t2');
  assert.equal(v2.feeVariance, 30000);
});

test('step4-3) FIFO partial & excess allocation + settlement draft/confirm idempotency/edit/cancel balance integrity', () => {
  createFreshAccRepoWithBank();
  const orders = [
    { id: 'f1', code: 5001, date: '1405/03/01', customerName: 'اول', amount: 2000000, paymentMethod: 'snap' }, // net 1,780,000
    { id: 'f2', code: 5002, date: '1405/03/05', customerName: 'دوم', amount: 3000000, paymentMethod: 'snap' }, // net 2,670,000
  ];

  // ۱. تخصیص FIFO برای تسویه جزئی ۲٬۵۰۰٬۰۰۰ تومانی: کل f1 (1,780,000) + جزئی از f2 (720,000)
  const recInitial = Reports.computeReceivables(orders, accRepo.getData(), {});
  const snapInit = recInitial.platforms.find((p) => p.platform === 'snap');
  const fifoPartial = Reconcile.allocateSettlementFIFO(2500000, snapInit.orders);
  assert.equal(fifoPartial.allocations.length, 2);
  assert.equal(fifoPartial.allocations[0].orderId, 'f1');
  assert.equal(fifoPartial.allocations[0].amount, 1780000);
  assert.equal(fifoPartial.allocations[0].fullySettled, true);
  assert.equal(fifoPartial.allocations[1].orderId, 'f2');
  assert.equal(fifoPartial.allocations[1].amount, 720000);
  assert.equal(fifoPartial.allocations[1].fullySettled, false);
  assert.equal(fifoPartial.unallocatedAmount, 0);

  // ۲. تخصیص FIFO با مبلغ بیشتر از طلب (پیش‌دریافت از پلتفرم)
  const fifoExcess = Reconcile.allocateSettlementFIFO(5000000, snapInit.orders);
  assert.equal(fifoExcess.allocatedTotal, 4450000);
  assert.equal(fifoExcess.unallocatedAmount, 550000);

  // ۳. ثبت پیش‌نویس تسویه: موجودی حساب بانکی نباید تغییر کند (همچنان ۱۰٬۰۰۰٬۰۰۰)
  const draft = accRepo.saveSettlement({
    platform: 'snap',
    kind: 'weekly',
    receivedDate: '1405/03/10',
    amount: 2500000,
    accountId: 'acc_bank_1',
    receiptText: 'واریز شاپرک مبلغ 25,000,000 ریال تاریخ 1405/03/10 شماره پیگیری: TR998877',
    allocations: fifoPartial.allocations,
  });
  assert.equal(draft.status, 'draft');
  const balDraft = Reports.computeAccountBalances(orders, accRepo.getData(), {}).find((b) => b.id === 'acc_bank_1').computedBalance;
  assert.equal(balDraft, 10000000, 'Draft settlement must NOT change bank balance');

  // ۴. تأیید تسویه -> موجودی دقیقاً +۲٬۵۰۰٬۰۰۰ می‌شود و مانده اسنپ دقیقاً ۱٬۹۵۰٬۰۰۰ می‌شود
  const c1 = accRepo.confirmSettlement(draft.id);
  assert.equal(c1.alreadyConfirmed, false);
  const balConfirmed = Reports.computeAccountBalances(orders, accRepo.getData(), {}).find((b) => b.id === 'acc_bank_1').computedBalance;
  assert.equal(balConfirmed, 12500000);
  const recAfterConfirm = Reports.computeReceivables(orders, accRepo.getData(), {});
  assert.equal(recAfterConfirm.platforms.find((p) => p.platform === 'snap').remaining, 1950000);

  // ۵. ایدمپوتنسی تأیید مجدد: نباید تراکنش تکراری بسازد یا موجودی را دوبرابر کند
  const c2 = accRepo.confirmSettlement(draft.id);
  assert.equal(c2.alreadyConfirmed, true);
  const balAfterReconfirm = Reports.computeAccountBalances(orders, accRepo.getData(), {}).find((b) => b.id === 'acc_bank_1').computedBalance;
  assert.equal(balAfterReconfirm, 12500000, 'Re-confirming settlement must be strictly idempotent');
  const activeSettlementTxns = accRepo.getData().cashTxns.filter((t) => !t.deletedAt && t.source?.id === draft.id);
  assert.equal(activeSettlementTxns.length, 1);

  // ۶. ویرایش مبلغ تسویه تأییدشده از ۲٫۵م به ۳م -> تراکنش اصلاح می‌شود (نه دوبرابر)
  const edited = accRepo.saveSettlement({
    id: draft.id,
    platform: 'snap',
    kind: 'weekly',
    receivedDate: '1405/03/10',
    amount: 3000000,
    accountId: 'acc_bank_1',
    allocations: fifoPartial.allocations,
  });
  assert.equal(edited.status, 'confirmed');
  const balAfterEdit = Reports.computeAccountBalances(orders, accRepo.getData(), {}).find((b) => b.id === 'acc_bank_1').computedBalance;
  assert.equal(balAfterEdit, 13000000, 'Editing confirmed settlement must update existing cashTxn without doubling');

  // ۷. لغو تسویه -> تراکنش نقدی برگشت می‌خورد و موجودی و مانده پلتفرم دقیقاً به اول برمی‌گردند
  accRepo.cancelSettlement(draft.id, { reason: 'تست لغو' });
  const balAfterCancel = Reports.computeAccountBalances(orders, accRepo.getData(), {}).find((b) => b.id === 'acc_bank_1').computedBalance;
  assert.equal(balAfterCancel, 10000000, 'Cancelling settlement must fully reverse cashTxn balance impact');
  const recAfterCancel = Reports.computeReceivables(orders, accRepo.getData(), {});
  assert.equal(recAfterCancel.platforms.find((p) => p.platform === 'snap').remaining, 4450000);
});

test('step4-4) Receipt hint extraction handles Rial conversion, Jalali date, tracking ref & low confidence warning', () => {
  const high = Reconcile.extractSettlementReceiptHints('واریز بانکی مبلغ 44,500,000 ریال در تاریخ 1405/03/18 شماره پیگیری: REF987654');
  assert.equal(high.amount, 4450000);
  assert.equal(high.isRialDetected, true);
  assert.equal(high.date, '1405/03/18');
  assert.equal(high.trackingCode, 'REF987654');
  assert.equal(high.confidence, 'high');

  const low = Reconcile.extractSettlementReceiptHints('سلام رسید فرستادم');
  assert.equal(low.amount, null);
  assert.equal(low.confidence, 'low');
  assert.ok(low.warnings.length > 0);
});
