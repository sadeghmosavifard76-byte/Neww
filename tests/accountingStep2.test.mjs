/**
 * تست‌های گام ۲ — حساب‌ها و بانک‌های قابل تعریف + کارمزدهای بازه‌ای (Fee Schedules)
 *
 * پوشش کامل الزامات گام ۲:
 * 1) سه سفارش در سه بازه‌ی مختلف + مرز دقیق روز اول و آخر هر بازه
 * 2) سال کبیسه (۱۴۰۳/۱۲/۳۰ معتبر، ۱۴۰۴/۱۲/۳۰ نامعتبر) و تغییر سال (۱۴۰۴/۱۲/۲۹ → ۱۴۰۵/۰۱/۰۱)
 * 3) رد هم‌پوشانی بازه‌ها، تاریخ شروع بزرگ‌تر از پایان و چند بازه‌ی باز
 * 4) سفارش خارج از بازه‌های تعریف‌شده → fallback امن با isEstimatedFee: true (بدون خطای مرگبار)
 * 5) تقدم کارمزد واقعی ردیف platformSales بر کارمزد بازه‌ای و گزارش دقیق feeVariance
 * 6) قفل ماه بسته‌شده (PeriodLockedError) هنگام تغییر بازه‌ی متداخل بدون مجوز acc.unlock
 * 7) مهاجرت v5 با تبدیل settings.pct به بازه از اولین تاریخ سفارش و حفظ نتیجه‌ی یکسان
 * 8) پیش‌نمایش اثر تغییر جدول کارمزد روی سود و مطالبات قبل از ذخیره (Calc.previewFeeScheduleImpact)
 * 9) CRUD کامل حساب‌ها/بانک‌ها، ذخیره فقط ۴ رقم آخر کارت، defaultAccounts و غیرفعال‌سازی با انتقال مانده
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Fees,
  Calc,
  Ledger,
  Reports,
  accRepo,
  migrateAccData,
  createDefaultSettings,
  resolveChannelAccountId,
  ConflictError,
  PeriodLockedError,
} from '../web/src/core/accountingEngine.js';
import { ROLE_PRESETS } from '../web/src/core/security.js';

test('step2-1) Three orders in three distinct fee schedule periods + exact start/end boundary dates', () => {
  const schedule = [
    { id: 'r1', fromDate: '1405/01/01', toDate: '1405/05/31', feeBp: 1100, note: 'بهار و تابستان ۱۱٪' },
    { id: 'r2', fromDate: '1405/06/01', toDate: '1405/09/30', feeBp: 900, note: 'پاییز ۹٪' },
    { id: 'r3', fromDate: '1405/10/01', toDate: null, feeBp: 850, note: 'زمستان به بعد ۸.۵٪' },
  ];
  const valid = Fees.validateFeeSchedule(schedule);
  assert.equal(valid.ok, true);

  const platformConfigs = [
    { id: 'plat_snap', key: 'snap', label: 'اسنپ‌پی', isInstallment: true, feeBp: 850, feeSchedule: valid.value, deletedAt: null },
  ];

  // مرز دقیق روز اول و روز آخر هر بازه
  assert.equal(Fees.resolveFeeBp('snap', '1405/01/01', platformConfigs).feeBp, 1100);
  assert.equal(Fees.resolveFeeBp('snap', '1405/05/31', platformConfigs).feeBp, 1100);
  assert.equal(Fees.resolveFeeBp('snap', '1405/06/01', platformConfigs).feeBp, 900);
  assert.equal(Fees.resolveFeeBp('snap', '1405/09/30', platformConfigs).feeBp, 900);
  assert.equal(Fees.resolveFeeBp('snap', '1405/10/01', platformConfigs).feeBp, 850);

  // سه سفارش ۵ میلیونی در سه بازه (کارمزد بر اساس تاریخ فروش سفارش، نه امروز و نه تسویه)
  const settings = createDefaultSettings();
  const o1 = { id: 'o1', code: 101, date: '1405/03/15', amount: 5000000, paymentMethod: 'snap', product: 'کیف' };
  const o2 = { id: 'o2', code: 102, date: '1405/07/20', amount: 5000000, paymentMethod: 'snap', product: 'کفش' };
  const o3 = { id: 'o3', code: 103, date: '1405/11/10', amount: 5000000, paymentMethod: 'snap', product: 'بوت' };

  const fin1 = { orderId: 'o1', buy: 2500000, ship: 0, pack: 0, other: 0, settleStatus: 'settled', settledAt: '1405/11/15' };
  const fin2 = { orderId: 'o2', buy: 2500000, ship: 0, pack: 0, other: 0, settleStatus: 'pending' };
  const fin3 = { orderId: 'o3', buy: 2500000, ship: 0, pack: 0, other: 0, settleStatus: 'pending' };

  const r1 = Calc.calculateOrderFinancial(o1, settings, fin1, {}, 5500, { platformConfigs });
  const r2 = Calc.calculateOrderFinancial(o2, settings, fin2, {}, 5500, { platformConfigs });
  const r3 = Calc.calculateOrderFinancial(o3, settings, fin3, {}, 5500, { platformConfigs });

  assert.equal(r1.commission, 550000, 'Order 1 in period 1 (11%) must have 550,000 fee even if settled in period 3');
  assert.equal(r2.commission, 450000, 'Order 2 in period 2 (9%) must have 450,000 fee');
  assert.equal(r3.commission, 425000, 'Order 3 in period 3 (8.5%) must have 425,000 fee');
  assert.equal(r1.isEstimatedFee, false);
  assert.equal(r2.isEstimatedFee, false);
  assert.equal(r3.isEstimatedFee, false);

  // تطابق با Reports.computeReceivables و Ledger.buildAutoEntries
  const accData = migrateAccData({
    schemaVersion: 6,
    settings,
    platformConfigs,
    orderFin: { o1: fin1, o2: fin2, o3: fin3 },
    accounts: [{ id: 'a_bank', name: 'بانک', kind: 'bank', openingBalance: 0 }],
  });
  const rec = Reports.computeReceivables([o1, o2, o3], accData, {});
  const p2 = rec.pending.find((x) => x.orderId === 'o2');
  const p3 = rec.pending.find((x) => x.orderId === 'o3');
  assert.equal(p2.estimatedFee, 450000);
  assert.equal(p2.expectedNet, 4550000);
  assert.equal(p3.estimatedFee, 425000);
  assert.equal(p3.expectedNet, 4575000);

  const summary = Calc.calculatePeriodSummary({
    orders: [o1, o2, o3],
    accData,
    omMap: {},
    cxMap: {},
    filters: { startDate: '1405/01/01', endDate: '1405/12/29' },
  });
  const entries = Ledger.buildAutoEntries(summary, accData);
  const tb = Ledger.computeTrialBalance(entries);
  assert.equal(tb.balanced, true);
  assert.equal(summary.totalCommission, 550000 + 450000 + 425000);
});

test('step2-2) Overlapping ranges, reversed dates, multiple open ranges rejected; leap year and year crossing handled', () => {
  // هم‌پوشانی بازه‌ها
  const overlap = Fees.validateFeeSchedule([
    { fromDate: '1405/01/01', toDate: '1405/06/10', feeBp: 1100 },
    { fromDate: '1405/06/01', toDate: '1405/09/30', feeBp: 900 },
  ]);
  assert.equal(overlap.ok, false);
  assert.match(overlap.error, /هم‌پوشانی/);

  // هم‌پوشانی دقیق در یک روز مشترک
  const sameDayOverlap = Fees.validateFeeSchedule([
    { fromDate: '1405/01/01', toDate: '1405/05/31', feeBp: 1100 },
    { fromDate: '1405/05/31', toDate: null, feeBp: 900 },
  ]);
  assert.equal(sameDayOverlap.ok, false);

  // شروع بعد از پایان
  const reversed = Fees.validateFeeSchedule([
    { fromDate: '1405/06/10', toDate: '1405/06/01', feeBp: 1000 },
  ]);
  assert.equal(reversed.ok, false);

  // دو بازه‌ی باز
  const twoOpen = Fees.validateFeeSchedule([
    { fromDate: '1405/01/01', toDate: null, feeBp: 1100 },
    { fromDate: '1405/06/01', toDate: null, feeBp: 900 },
  ]);
  assert.equal(twoOpen.ok, false);

  // سال کبیسه: ۱۴۰۳ کبیسه است (۱۲/۳۰ معتبر)، ۱۴۰۴ کبیسه نیست (۱۲/۳۰ نامعتبر)
  const leapValid = Fees.validateFeeSchedule([
    { fromDate: '1403/12/01', toDate: '1403/12/30', feeBp: 1200 },
    { fromDate: '1404/01/01', toDate: '1404/12/29', feeBp: 1100 },
    { fromDate: '1405/01/01', toDate: null, feeBp: 950 },
  ]);
  assert.equal(leapValid.ok, true);

  const nonLeapInvalid = Fees.validateFeeSchedule([
    { fromDate: '1404/01/01', toDate: '1404/12/30', feeBp: 1100 },
  ]);
  assert.equal(nonLeapInvalid.ok, false);

  const cfgs = [{ id: 'p1', key: 'snap', feeBp: 950, feeSchedule: leapValid.value, deletedAt: null }];
  assert.equal(Fees.resolveFeeBp('snap', '1403/12/30', cfgs).feeBp, 1200);
  assert.equal(Fees.resolveFeeBp('snap', '1404/01/01', cfgs).feeBp, 1100);
  assert.equal(Fees.resolveFeeBp('snap', '1404/12/29', cfgs).feeBp, 1100);
  assert.equal(Fees.resolveFeeBp('snap', '1405/01/01', cfgs).feeBp, 950);
});

test('step2-3) Missing range falls back safely with isEstimatedFee=true; real platformSales fee overrides schedule fee', () => {
  const cfgs = [
    {
      id: 'p_snap',
      key: 'snap',
      label: 'اسنپ‌پی',
      isInstallment: true,
      feeBp: 900,
      feeSchedule: [
        { id: 'r1', fromDate: '1405/02/01', toDate: '1405/03/31', feeBp: 1100 },
        { id: 'r2', fromDate: '1405/06/01', toDate: null, feeBp: 900 },
      ],
      deletedAt: null,
    },
  ];

  // تاریخ داخل شکاف بین دو بازه (۱۴۰۵/۰۴/۱۵) → fallback به آخرین بازه‌ی قبلی (۱۱۰۰) با پرچم تخمینی
  const gapRes = Fees.resolveFeeBp('snap', '1405/04/15', cfgs);
  assert.equal(gapRes.matched, false);
  assert.equal(gapRes.isEstimatedFee, true);
  assert.equal(gapRes.feeBp, 1100);
  assert.ok(gapRes.warning.includes('تخمینی'));

  // کارمزد واقعی در platformSales بر کارمزد بازه‌ای مقدم است و اختلاف گزارش می‌شود
  const order = { id: 'o_real', code: 201, date: '1405/06/10', amount: 5000000, paymentMethod: 'snap' };
  const fin = { orderId: 'o_real', buy: 2500000 };
  const platformSales = [
    {
      id: 'ps_1',
      platform: 'snap',
      platformOrderRef: 'SNP-201',
      saleDate: '1405/06/10',
      grossAmount: 5000000,
      feeAmount: 480000, // واقعی ۴۸۰٬۰۰۰ در برابر بازه‌ای ۴۵۰٬۰۰۰ (۹٪)
      netAmount: 4520000,
      matchedOrderId: 'o_real',
      matchStatus: 'matched',
      deletedAt: null,
    },
  ];
  const calcRes = Calc.calculateOrderFinancial(order, createDefaultSettings(), fin, {}, 5500, {
    platformConfigs: cfgs,
    platformSales,
  });
  assert.equal(calcRes.scheduleFee, 450000);
  assert.equal(calcRes.commission, 480000);
  assert.equal(calcRes.realFeeUsed, true);
  assert.equal(calcRes.feeVariance, 30000);
  assert.equal(calcRes.isEstimatedFee, false);
});

test('step2-4) Closed month blocks fee schedule edit without acc.unlock and allows admin with audit', () => {
  const snapBackup = accRepo.exportSnapshot();
  try {
    accRepo.importSnapshot(
      migrateAccData({
        schemaVersion: 6,
        settings: createDefaultSettings(),
        accounts: [{ id: 'a_main', name: 'بانک اصلی', kind: 'bank', openingBalance: 10000000 }],
        periods: {
          '1405/03': { key: '1405/03', closedAt: Date.now(), closedBy: 'مدیر' },
        },
        platformConfigs: [
          {
            id: 'plat_snap',
            key: 'snap',
            label: 'اسنپ‌پی',
            isInstallment: true,
            feeBp: 1100,
            feeSchedule: [{ id: 'fs1', fromDate: '1405/01/01', toDate: null, feeBp: 1100 }],
            settleCycle: 'weekly',
            defaultAccountId: 'a_main',
            version: 1,
          },
        ],
      })
    );

    const editedSchedule = [
      { id: 'fs1', fromDate: '1405/01/01', toDate: '1405/04/31', feeBp: 1000, note: 'تغییر شامل ماه بسته' },
      { id: 'fs2', fromDate: '1405/05/01', toDate: null, feeBp: 900 },
    ];

    // حسابدار (بدون acc.unlock) باید با PeriodLockedError متوقف شود
    assert.throws(
      () => accRepo.savePlatformFeeSchedule('snap', editedSchedule, { actor: 'حسابدار', role: ROLE_PRESETS.accountant }),
      PeriodLockedError
    );

    // مدیر (دارای acc.unlock) مجاز است و تغییر در audit ثبت می‌شود
    const saved = accRepo.savePlatformFeeSchedule('snap', editedSchedule, { actor: 'مدیر', role: ROLE_PRESETS.admin });
    assert.equal(saved.feeSchedule.length, 2);
    assert.equal(saved.feeBp, 900);
    assert.ok(accRepo.getData().audit.some((a) => a.action === 'update_fee_schedule' && a.entityId === saved.id));
  } finally {
    accRepo.importSnapshot(snapBackup);
  }
});

test('step2-5) v5 migration converts settings.pct into feeSchedule from earliest order date with identical results + preview impact', () => {
  const orders = [
    { id: 'm1', code: 301, date: '1404/09/12', amount: 4000000, paymentMethod: 'snap' },
    { id: 'm2', code: 302, date: '1405/02/10', amount: 3000000, paymentMethod: 'digi' },
    { id: 'm3', code: 303, date: '1405/03/05', amount: 2000000, paymentMethod: 'cash' },
  ];
  const v5 = {
    schemaVersion: 5,
    settings: { v: 5, pct: { snap: 950, digi: 550, torob: 400, cash: 100, other: 0 } },
    accounts: [{ id: 'a1', name: 'بانک ملت', kind: 'bank', openingBalance: 5000000 }],
    orderFin: {
      m1: { orderId: 'm1', buy: 2000000 },
      m2: { orderId: 'm2', buy: 1500000 },
      m3: { orderId: 'm3', buy: 1000000 },
    },
  };

  const migrated = migrateAccData(v5, { orders, defaultSettings: createDefaultSettings() });
  const snapCfg = migrated.platformConfigs.find((p) => p.key === 'snap');
  const cashCfg = migrated.platformConfigs.find((p) => p.key === 'cash');
  assert.equal(snapCfg.feeSchedule[0].fromDate, '1404/09/12');
  assert.equal(snapCfg.feeSchedule[0].feeBp, 950);
  assert.equal(cashCfg.feeSchedule[0].feeBp, 100);

  // نتایج قبل و بعد از مهاجرت برای هر سه سفارش دقیقاً یکسان است
  for (const o of orders) {
    const before = Calc.calculateOrderFinancial(o, v5.settings, v5.orderFin[o.id], {}, 5500);
    const after = Calc.calculateOrderFinancial(o, migrated.settings, migrated.orderFin[o.id], {}, 5500, {
      platformConfigs: migrated.platformConfigs,
    });
    assert.equal(after.commission, before.commission);
    assert.equal(after.profit, before.profit);
  }

  // پیش‌نمایش اثر تغییر نرخ اسنپ از ۹.۵٪ به ۱۱٪ روی سفارش ۴ میلیونی
  const preview = Calc.previewFeeScheduleImpact(orders, migrated, {}, 'snap', [
    { id: 'new_1', fromDate: '1404/09/01', toDate: null, feeBp: 1100 },
  ]);
  assert.equal(preview.affectedOrdersCount, 1);
  assert.equal(preview.changedOrdersCount, 1);
  assert.equal(preview.oldCommission, 380000);
  assert.equal(preview.newCommission, 440000);
  assert.equal(preview.commissionDelta, 60000);
  assert.equal(preview.profitDelta, -60000);
  assert.equal(preview.receivableDelta, -60000);
});

test('step2-6) User-defined accounts CRUD, 4-digit-only card sanitization, defaultAccounts, ConflictError, and deactivate-with-transfer', () => {
  const snapBackup = accRepo.exportSnapshot();
  try {
    accRepo.importSnapshot(
      migrateAccData({
        schemaVersion: 6,
        settings: createDefaultSettings(),
        accounts: [],
      })
    );

    // ساخت حساب با شماره کارت کامل ۱۶ رقمی → فقط ۴ رقم آخر ذخیره شود
    const acc1 = accRepo.saveAccount(
      {
        name: 'کارت بانک سامان',
        kind: 'bank',
        bankName: 'سامان',
        last4: '6219-8610-1234-9876',
        ownerName: 'صادق',
        openingBalance: 10000000,
        openingDate: '1405/01/01',
        sortOrder: 10,
      },
      { actor: 'مدیر' }
    );
    assert.equal(acc1.last4, '9876', 'Full card number must NEVER be stored; only last 4 digits');
    assert.equal(acc1.bankName, 'سامان');

    const acc2 = accRepo.saveAccount(
      {
        name: 'کارت بانک بلو',
        kind: 'pos',
        bankName: 'بلو',
        last4: '5511',
        ownerName: 'فروشگاه',
        openingBalance: 2000000,
        sortOrder: 20,
      },
      { actor: 'مدیر' }
    );

    // ویرایش با نسخه قدیمی → ConflictError
    assert.throws(
      () => accRepo.saveAccount({ id: acc1.id, name: 'تغییر همزمان', openingBalance: 10000000 }, { expectedVersion: 99, actor: 'مدیر' }),
      ConflictError
    );

    // تنظیم حساب‌های پیش‌فرض کانال‌ها
    accRepo.updateSettings({ defaultAccounts: { snap: acc1.id, cash: acc2.id, expense: acc1.id } }, 'مدیر');
    assert.equal(resolveChannelAccountId(accRepo.getData(), 'snap'), acc1.id);
    assert.equal(resolveChannelAccountId(accRepo.getData(), 'cash'), acc2.id);

    // ثبت یک تراکنش روی acc1 و تلاش برای حذف/غیرفعال‌سازی با انتقال مانده به acc2
    accRepo.addCashTxn(
      { accountId: acc1.id, direction: 'in', amount: 3000000, date: '1405/04/01', source: { type: 'manual', id: 'tx_1' } },
      { actor: 'مدیر' }
    );
    assert.equal(accRepo.accountHasTransactions(acc1.id), true);

    const res = accRepo.deactivateAccount(acc1.id, {
      transferToAccountId: acc2.id,
      hardDeleteIfEmpty: true, // چون تراکنش دارد نباید حذف شود، فقط غیرفعال
      actor: 'مدیر',
    });
    assert.equal(res.deleted, false, 'Account with transactions must NEVER be deleted, only deactivated');
    assert.equal(res.account.active, false);
    assert.equal(res.transferredAmount, 13000000);

    const balances = Reports.computeAccountBalances([], accRepo.getData(), {});
    assert.equal(balances.find((a) => a.id === acc1.id).computedBalance, 0);
    assert.equal(balances.find((a) => a.id === acc2.id).computedBalance, 15000000);
    // کانال پیش‌فرض اسنپ که روی acc1 بود باید خودکار به acc2 هدایت شده باشد
    assert.equal(resolveChannelAccountId(accRepo.getData(), 'snap'), acc2.id);
  } finally {
    accRepo.importSnapshot(snapBackup);
  }
});
