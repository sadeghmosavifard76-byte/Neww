/**
 * تست‌های پذیرش ارتقای ۴ فازی «امپراطور چرم»
 * اجرا: node --test tests/upgrade.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectUnifiedCalls,
  buildHourlyDistribution,
  buildWeekdayDistribution,
  buildMissedCallsReport,
  buildOperatorStats,
  buildCallToOrderImpact,
  buildStackedCallSvg,
  buildHistogramSvg,
} from '../web/src/core/crmAnalytics.js';
import { Calc, Reports, createDefaultSettings, EXPENSE_CATEGORIES } from '../web/src/core/accountingEngine.js';
import { buildAllCustomerProfiles, buildDailyCallQueue, addDaysToJalali } from '../web/src/core/crmEngine.js';
import { buildRecipientPool } from '../web/src/modules/bulkMessaging.js';
import { generateQrMatrix, renderQrSvg, getOrderQrPayload } from '../web/src/services/qrSvg.js';
import { safeUrl, esc } from '../web/src/core/security.js';
import { migrateStateToV5 } from '../web/src/core/store.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('Phase 1: CRM call analytics invariants across 200 synthetic calls', () => {
  const operators = ['فرشته', 'سارا', 'بهاره', 'نامشخص'];
  const calls = [];
  for (let i = 0; i < 200; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0');
    const hour = i % 25; // 24 -> missing time -> 'unknown'
    const time = hour === 24 ? '' : `${String(hour).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`;
    const inbound = i % 3 !== 0;
    const missed = inbound && i % 5 === 0;
    const phone = `0912${String(1000000 + (i % 40)).slice(-7)}`;
    calls.push({
      id: `call_${i}`,
      phone,
      customerName: `مشتری ${i % 40}`,
      date: `1405/01/${day}`,
      time,
      direction: inbound ? 'inbound' : 'outbound',
      missed,
      result: missed ? 'بی‌پاسخ' : 'پاسخ داده شد',
      durationSec: missed ? 0 : 45 + (i % 240),
      operator: operators[i % operators.length],
      topic: 'سوال درباره محصول',
    });
  }

  const unified = collectUnifiedCalls({ calls }, []);
  assert.equal(unified.length, 200);

  const hourly = buildHourlyDistribution(unified);
  const hourlyKnownSum = hourly.buckets.reduce((s, b) => s + b.total, 0);
  assert.equal(hourlyKnownSum + hourly.unknown.total, 200, 'جمع ساعتی + سطل نامشخص باید دقیقاً برابر کل تماس‌ها باشد');
  assert.equal(hourly.unknown.total, 8, 'دقیقاً ۸ تماس بدون ساعت باید در سطل نامشخص باشند');

  const weekday = buildWeekdayDistribution(unified);
  assert.equal(weekday.buckets.length, 7);
  assert.equal(weekday.buckets[0].label, 'شنبه');
  assert.equal(weekday.buckets[6].label, 'جمعه');
  assert.equal(
    weekday.buckets.reduce((s, b) => s + b.total, 0) + weekday.unknown.total,
    200,
    'جمع روزهای هفته باید دقیقاً برابر ۲۰۰ باشد'
  );

  const missedReport = buildMissedCallsReport(unified);
  assert.ok(missedReport.rows.length > 0);
  assert.ok(missedReport.answerRatePct >= 0 && missedReport.answerRatePct <= 100);
  assert.ok(missedReport.rows.every((it) => typeof it.calledBack === 'boolean' && it.missedCountForPhone >= 1));

  const opStats = buildOperatorStats(unified);
  assert.equal(
    opStats.reduce((s, o) => s + o.total, 0),
    200,
    'جمع آمار اپراتورها باید برابر کل تماس‌ها باشد'
  );

  const orders = [
    { id: 'o1', phone: '09121000001', date: '1405/01/05', amount: 3500000, status: 'shipped', archived: false },
    { id: 'o2', phone: '09121000002', date: '1405/01/12', amount: 4200000, status: 'shipped', archived: false },
  ];
  const impact = buildCallToOrderImpact(unified, orders);
  assert.equal(impact.histogram.length, 31);
  assert.ok(impact.attributedOrderCount >= 2);
  assert.ok(impact.attributedSales >= 7700000);

  const svg1 = buildStackedCallSvg(hourly.buckets, { ariaLabel: '<script>alert(1)</script>' });
  assert.ok(svg1.includes('<svg') && !svg1.includes('<script>'));
  const svg2 = buildHistogramSvg(impact.histogram);
  assert.ok(svg2.includes('<svg'));
});

test('Phase 2: Monthly net profit, commission toggle, 5-dim breakdown sum invariant, missing-buy exclusion, and customer expenses', () => {
  assert.ok(EXPENSE_CATEGORIES.some((c) => c.key === 'gift'));

  const settings = createDefaultSettings();
  settings.commission.enabled = true;
  settings.commission.defaultPct = 5;

  const orders = [
    {
      id: 'ord_a',
      date: '1405/01/10',
      customerName: 'علی',
      phone: '09120000001',
      product: 'کفش دربی',
      seller: 'فرشته',
      supplier: 'کارگاه مرکزی',
      paymentMethod: 'card',
      amount: 5000000,
      status: 'shipped',
      archived: false,
      accounting: { buyCost: 2500000, shipCost: 100000, packCost: 50000, otherCost: 0 },
      returns: [],
    },
    {
      id: 'ord_b',
      date: '1405/01/15',
      customerName: 'مریم',
      phone: '09120000002',
      product: 'کیف دوشی',
      seller: 'بهاره',
      supplier: 'تأمین تبریز',
      paymentMethod: 'snappay',
      amount: 4000000,
      status: 'shipped',
      archived: false,
      accounting: { buyCost: 2000000, shipCost: 100000, packCost: 50000, otherCost: 0 },
      returns: [{ id: 'r1', type: 'partial', reason: 'نامناسب بودن سایز', refundAmount: 500000, date: '1405/01/18' }],
    },
    {
      id: 'ord_missing_buy',
      date: '1405/01/22',
      customerName: 'رضا',
      phone: '09120000003',
      product: 'نیم‌بوت هورس',
      seller: 'فرشته',
      supplier: 'کارگاه مرکزی',
      paymentMethod: 'card',
      amount: 6000000,
      status: 'shipped',
      archived: false,
      accounting: { buyCost: 0, shipCost: 100000, packCost: 50000, otherCost: 0 },
      returns: [],
    },
  ];

  const accData = {
    settings,
    orderFin: {
      ord_a: { buy: 2500000, ship: 100000, pack: 50000 },
      ord_b: { buy: 2000000, ship: 100000, pack: 50000, returnReason: 'نامناسب بودن سایز' },
      ord_missing_buy: { buy: 0, ship: 100000, pack: 50000 },
    },
    expenses: [
      { id: 'e1', date: '1405/01/20', category: 'gift', title: 'هدیه واکس', amount: 300000, customerPhone: '09120000001' },
      { id: 'e2', date: '1405/01/25', category: 'ads', title: 'تبلیغات', amount: 500000 },
    ],
    recurring: [],
    suppliers: [],
    supplierTx: [],
    bankAccounts: [],
    bankTx: [],
    cheques: [],
    inventory: [],
    audit: [],
  };

  const monthlyWithComm = Calc.calculateMonthlyNetProfit(orders, accData, {}, {}, {
    anchorYm: '1405/01',
    monthsCount: 12,
    deductCommission: true,
  });
  const monthlyNoComm = Calc.calculateMonthlyNetProfit(orders, accData, {}, {}, {
    anchorYm: '1405/01',
    monthsCount: 12,
    deductCommission: false,
  });

  assert.equal(monthlyWithComm.approxLabel, 'سود تقریبی است');
  assert.equal(monthlyWithComm.months.length, 12);
  assert.equal(monthlyWithComm.currentMonth.missingBuyCount, 1);
  assert.equal(monthlyWithComm.currentMonth.confirmedCount, 2);
  assert.ok(monthlyWithComm.currentMonth.sellerCommission > 0);
  assert.ok(monthlyNoComm.currentMonth.netProfit > monthlyWithComm.currentMonth.netProfit, 'کسر پورسانت باید سود خالص را کاهش دهد');

  // میانگین سود هر سفارش فقط از سفارش‌های دارای قیمت خرید محاسبه شود (۲ سفارش نه ۳!)
  const summary = Calc.calculatePeriodSummary({ orders, accData, omMap: {}, cxMap: {}, filters: { month: '1405/01' } });
  const confirmedRows = summary.rows.filter((r) => !r.missingBuy && !r.cancelled && !r.depositOnly);
  assert.equal(confirmedRows.length, 2);
  const expectedAvg = Math.round(confirmedRows.reduce((s, r) => s + r.profit, 0) / 2);
  assert.equal(monthlyWithComm.currentMonth.avgProfitConfirmed, expectedAvg);

  // ۵ بُعد سودآوری: جمع سود آیتم‌ها === سود کل (invariant دقیق)
  for (const dim of ['seller', 'supplier', 'product', 'payMethod', 'month']) {
    const bd = Calc.buildProfitBreakdown(summary.rows, dim);
    const sumProfit = bd.items.reduce((s, it) => s + it.profit, 0);
    assert.equal(sumProfit, bd.totals.profit, `جمع سود در بُعد ${dim} باید دقیقاً برابر کل باشد`);
  }

  // تفکیک روش پرداخت
  const paySplit = Calc.buildPaymentMethodSplit(summary.rows);
  assert.equal(
    paySplit.reduce((s, p) => s + p.sales, 0),
    summary.rows.filter((r) => !r.cancelled && !r.depositOnly).reduce((s, r) => s + r.netSales, 0)
  );

  // گزارش مرجوعی بر اساس دلیل
  const retReport = Calc.buildReturnReasonsReport(orders, accData, {});
  assert.equal(retReport.length, 1);
  assert.equal(retReport[0].count, 1);
  assert.equal(retReport[0].refundAmount, 500000);
  assert.equal(retReport[0].reason, 'نامناسب بودن سایز');

  // کسر هزینه اختصاصی مشتری (accData.expenses.customerPhone) از سود خالص مشتری در LTV
  const ltv = Reports.computeCustomerLtv(orders, accData, {}, {});
  const aliLtv = ltv.find((x) => x.phone === '989120000001');
  assert.ok(aliLtv, 'مشتری علی باید در گزارش LTV وجود داشته باشد');
  assert.equal(aliLtv.cxCosts, 300000);
});

test('Phase 3: Lapsed buyers strictly exclude 1-order customers and bulk pool deduplicates phones', () => {
  const today = toJalaliISO();
  const ago120 = addDaysToJalali(today, -120);
  const ago90 = addDaysToJalali(today, -90);
  const ago15 = addDaysToJalali(today, -15);

  const appState = {
    settings: { lapsedBuyerDays: 60 },
    customers: [],
    calls: [],
    orders: [
      // تک‌خریدار قدیمی (۱۲۰ روز پیش) -> نباید خریدار قدیمی باشد!
      { id: 'lo_1', phone: '09121111111', customerName: 'تک‌خریدار', date: ago120, amount: 2000000, status: 'shipped', archived: false },
      // ۲ خریدار قدیمی (آخرین خرید ۹۰ روز پیش) -> باید خریدار قدیمی باشد!
      { id: 'lo_2a', phone: '09122222222', customerName: 'خریدار قدیمی واقعی', date: ago120, amount: 3000000, status: 'shipped', archived: false },
      { id: 'lo_2b', phone: '+989122222222', customerName: 'خریدار قدیمی واقعی', date: ago90, amount: 3500000, status: 'shipped', archived: false },
      // خریدار چندباره ولی جدید (۱۵ روز پیش) -> نباید خریدار قدیمی باشد!
      { id: 'lo_3a', phone: '09123333333', customerName: 'خریدار فعال', date: ago90, amount: 2000000, status: 'shipped', archived: false },
      { id: 'lo_3b', phone: '09123333333', customerName: 'خریدار فعال', date: ago15, amount: 2500000, status: 'shipped', archived: false },
    ],
  };

  const profiles = buildAllCustomerProfiles(appState);
  const pSingle = profiles.find((p) => p.phone === '989121111111');
  const pLapsed = profiles.find((p) => p.phone === '989122222222');
  const pActive = profiles.find((p) => p.phone === '989123333333');

  assert.ok(pSingle && pLapsed && pActive);
  assert.equal(pSingle.isLapsedBuyer, false, 'مشتری تک‌سفارشی هرگز نباید در خریداران قدیمی باشد');
  assert.equal(pLapsed.isLapsedBuyer, true, 'مشتری با ۲ خرید و >۶۰ روز غیبت باید خریدار قدیمی باشد');
  assert.ok(pLapsed.tags.some((t) => t.key === 'lapsed_buyer'));
  assert.ok(pLapsed.lapsedSubtitle.includes('بار خرید کرده'));
  assert.equal(pActive.isLapsedBuyer, false);

  const queue = buildDailyCallQueue(profiles);
  assert.ok(queue.lapsed.some((item) => item.phone === '989122222222'));
  assert.ok(!queue.lapsed.some((item) => item.phone === '989121111111'));

  const pool = buildRecipientPool('lapsed_buyer', appState);
  assert.equal(pool.length, 1, 'شماره یکسان در فرمت‌های 0912 و +98912 باید یکتا (deduplicated) شود');
  assert.equal(pool[0].canonPhone, '989122222222');
});

test('Phase 4: Pure-JS QR SVG, safeUrl hardening, and non-destructive schemaVersion 5 migration', () => {
  const payload = getOrderQrPayload({ oc: 1055, barcode: '123456789012345678901234' });
  assert.equal(payload, 'https://tracking.post.ir/?id=123456789012345678901234');

  const mat = generateQrMatrix(payload);
  assert.ok(mat.size >= 21 && mat.size <= 53);
  assert.equal(mat.modules.length, mat.size);
  assert.equal(mat.modules[0].length, mat.size);
  assert.equal(mat.modules[0][0], 1);
  assert.equal(mat.modules[3][3], 1);
  assert.equal(mat.modules[1][1], 0);

  const svg = renderQrSvg(payload, { size: 180, label: 'برچسب <img onerror=alert(1)>' });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(!svg.includes('style='), 'SVG نباید هیچ inline style داشته باشد');
  assert.ok(!svg.includes('<img'), 'مقدار aria-label باید escape شده باشد');

  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.ok(!safeUrl('https://wa.me/98912?text="><script>').includes('"'));
  assert.ok(!esc('<script>alert("x")</script>').includes('<script>'));

  const v4State = {
    schemaVersion: 4,
    settings: { operatorName: 'فرشته', theme: 'light' },
    orders: [{ id: 'ord_legacy', code: 1001, customerName: 'تست', amount: 1500000 }],
    calls: [{ id: 'c1', phone: '09121234567', date: '1405/01/01' }],
    users: [{ id: 'u1', name: 'سارا', roleKey: 'sales' }],
  };
  const migrated = migrateStateToV5(v4State);
  assert.equal(migrated.schemaVersion, 5);
  assert.equal(migrated.settings.lapsedBuyerDays, 60);
  assert.equal(migrated.settings.operatorName, 'فرشته');
  assert.ok(Array.isArray(migrated.orders[0].history));
  assert.ok(Array.isArray(migrated.orders[0].returns));
  assert.equal(migrated.orders[0].customerName, 'تست');
  assert.equal(migrated.users[0].active, true);
  assert.equal(migrated.calls[0].direction, 'outbound');
});
