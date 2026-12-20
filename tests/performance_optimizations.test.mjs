import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Mock minimal localStorage for Node test environment
const lsMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => {
    lsMap.set(k, String(v));
  },
  removeItem: (k) => {
    lsMap.delete(k);
  },
  clear: () => {
    lsMap.clear();
  },
};

const { toJalaliISO, faNumber, normalizePersian, normalizePhone } = await import(
  '../web/src/core/jalali.js'
);
const { ordersMetaRepo, WORK_STATUSES, SHIP_STATUSES } = await import(
  '../web/src/core/ordersEngine.js'
);
const {
  crmRepo,
  buildAllCustomerProfiles,
  buildDailyCallQueue,
  getProfileSearchIndex,
  detectColorAndSize,
} = await import('../web/src/core/crmEngine.js');
const { calculateCustomerPaymentTotals } = await import('../web/src/core/paymentStatus.js');
const { calculateCustomerTier } = await import('../web/src/core/tiers.js');
const { safeJsonParse } = await import('../web/src/core/security.js');
const { computeTodayStats } = await import('../web/src/modules/today.js');
const { AppStore } = await import('../web/src/core/store.js');
const {
  accRepo,
  Calc,
  Reports,
  getCachedAccountingBundle,
  clearAccountingCache,
} = await import('../web/src/core/accountingEngine.js');
const { computeAnalyticsSummary, clearAnalyticsCache } = await import(
  '../web/src/modules/analytics.js'
);
const { getCustomerSegmentStats } = await import('../web/src/modules/customers.js');
const { getParcelsSearchData } = await import('../web/src/modules/parcels.js');
const { VersionedComputeCache, buildDataVersionKey } = await import(
  '../web/src/core/versionedCache.js'
);
const { SEARCH_DEBOUNCE_MS, createDebouncer, renderLoadMoreFooter } = await import(
  '../web/src/ui/lazyList.js'
);
const { getCachedCallAnalyticsBundle, clearCallAnalyticsCache } = await import(
  '../web/src/core/crmAnalytics.js'
);

function resetRepos() {
  lsMap.clear();
  clearAccountingCache();
  clearAnalyticsCache();
}

function makeSyntheticOrders(count = 60) {
  const products = [
    'کیف دوشی چرم مشکی سایز متوسط',
    'کفش دربی قهوه‌ای سایز ۴۲',
    'بوت چرم عسلی سایز ۳۹',
    'کمربند چرم زرشکی سایز ۴۴',
    'کیف پول کلاسیک سرمه‌ای',
  ];
  const sellers = ['فروشنده الف', 'فروشنده ب', 'فروشنده ج'];
  const cities = ['تهران', 'اصفهان', 'شیراز', 'مشهد', 'تبریز'];
  const suppliers = ['کارگاه ۱', 'کارگاه ۲', 'تولیدی ۳'];
  const statuses = ['shipped', 'delivered', 'pending', 'packing', 'cancelled', 'exchange'];
  const orders = [];

  for (let i = 0; i < count; i += 1) {
    const custIdx = i % 25;
    const phone = `0912${String(1000000 + custIdx).slice(-7)}`;
    const monthNum = (i % 3) + 1;
    const dayNum = (i % 27) + 1;
    const date = `1404/${String(monthNum).padStart(2, '0')}/${String(dayNum).padStart(2, '0')}`;
    const status = statuses[i % statuses.length];
    const amountToman = (1 + (i % 7)) * 850_000;
    const depositToman = i % 4 === 0 ? 300_000 : 0;

    orders.push({
      id: `syn_ord_${i + 1}`,
      code: 1001 + i,
      customerCode: 1001 + custIdx,
      customerName: `مشتری آزمایشی ${custIdx + 1}`,
      phone,
      product: products[i % products.length],
      color: i % 2 === 0 ? 'مشکی' : 'عسلی',
      size: String(38 + (i % 7)),
      city: cities[i % cities.length],
      seller: sellers[i % sellers.length],
      supplier: suppliers[i % suppliers.length],
      date,
      status,
      amountToman,
      depositToman,
      buyPrice: i % 9 === 0 ? 0 : Math.round(amountToman * 0.55),
      barcode: status === 'shipped' || status === 'delivered' ? `2400000000000000${String(i).padStart(8, '0')}` : '',
      notes: i % 5 === 0 ? 'پرداخت اسنپ پی' : i % 5 === 1 ? 'کارت به کارت' : '',
      archived: i >= count - 4,
    });
  }
  return orders;
}

test('1. Jalali toJalaliISO & faNumber fast-path match fresh Intl formatters exactly', () => {
  const refFmt = new Intl.DateTimeFormat('en-u-ca-persian', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const refToJalali = (d) => {
    const parts = Object.fromEntries(refFmt.formatToParts(d).map((p) => [p.type, p.value]));
    return `${parts.year}/${parts.month}/${parts.day}`;
  };

  const sampleDates = [
    new Date(2025, 2, 21, 12, 0, 0),
    new Date(2025, 6, 15, 8, 30, 0),
    new Date(2025, 11, 31, 23, 0, 0),
    new Date(2026, 0, 1, 0, 15, 0),
    new Date(2026, 2, 20, 18, 0, 0),
  ];
  for (const d of sampleDates) {
    assert.equal(toJalaliISO(d), refToJalali(d));
    // Repeat call hits day cache and must return exact same output
    assert.equal(toJalaliISO(d), refToJalali(d));
  }

  const refNumFmt = new Intl.NumberFormat('fa-IR');
  const numCases = [0, 1, -42, 999, 1000, 1234567, 9876543210, 12.5, '2500000', '۱۲۳۴۵', NaN, null, undefined];
  for (const val of numCases) {
    const n = Number(String(val ?? 0).replace(/[۰-۹]/g, (ch) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch))));
    const expected = Number.isFinite(n) ? refNumFmt.format(n) : '۰';
    assert.equal(faNumber(val), expected, `faNumber mismatch for ${String(val)}`);
  }
});

test('2. Orders getEnrichedOrdersCached matches naive per-order enrichOrder and invalidates properly', () => {
  resetRepos();
  const orders = makeSyntheticOrders(48);

  const cached = ordersMetaRepo.getEnrichedOrdersCached(orders, 10);
  // Warm cache hit returns exact same reference
  assert.strictEqual(ordersMetaRepo.getEnrichedOrdersCached(orders, 10), cached);

  // Naive sequential reference
  const naiveEnriched = orders.map((o) => ordersMetaRepo.enrichOrder(o));
  const naiveMonths = Array.from(new Set(naiveEnriched.map((e) => e.month).filter(Boolean))).sort((a, b) =>
    b.localeCompare(a)
  );
  const naiveActive = { all: 0, review: 0, transit: 0, sent: 0, cancelled: 0 };
  const naiveArchived = { all: 0, review: 0, transit: 0, sent: 0, cancelled: 0 };
  const naiveByCust = new Map();
  for (const e of naiveEnriched) {
    const bucket = e.archived ? naiveArchived : naiveActive;
    bucket.all += 1;
    if (bucket[e.ws] !== undefined) bucket[e.ws] += 1;
    if (!e.archived) {
      const k = e.canonicalPhone || (e.cc ? `cc_${e.cc}` : '');
      if (k) {
        if (!naiveByCust.has(k)) naiveByCust.set(k, []);
        naiveByCust.get(k).push(e);
      }
    }
  }

  assert.equal(cached.enriched.length, naiveEnriched.length);
  for (let i = 0; i < naiveEnriched.length; i += 1) {
    assert.deepEqual(cached.enriched[i], naiveEnriched[i], `Enriched order mismatch at index ${i}`);
  }
  assert.deepEqual(cached.months, naiveMonths);
  assert.deepEqual(cached.wsCountsActive, naiveActive);
  assert.deepEqual(cached.wsCountsArchived, naiveArchived);
  assert.equal(cached.ordersByCustomer.size, naiveByCust.size);
  for (const [k, list] of naiveByCust.entries()) {
    assert.deepEqual(
      cached.ordersByCustomer.get(k).map((x) => x.id),
      list.map((x) => x.id)
    );
  }

  // Invalidation on rev change
  const refreshedByRev = ordersMetaRepo.getEnrichedOrdersCached(orders, 11);
  assert.notStrictEqual(refreshedByRev, cached);

  // Invalidation on ordersMetaRepo mutation
  ordersMetaRepo.setOm(orders[0].id, { ws: 'cancelled' });
  const refreshedByMeta = ordersMetaRepo.getEnrichedOrdersCached(orders, 11);
  assert.notStrictEqual(refreshedByMeta, refreshedByRev);
  assert.equal(refreshedByMeta.enriched[0].ws, 'cancelled');
});

test('3. CRM profiles, lazy getters, segment stats, search index, and call queue match naive calculations', () => {
  resetRepos();
  const orders = makeSyntheticOrders(65);
  const customers = [];
  for (let i = 0; i < 30; i += 1) {
    customers.push({
      id: `syn_cus_${i + 1}`,
      code: 1001 + i,
      name: `مشتری آزمایشی ${i + 1}`,
      phone: `0912${String(1000000 + i).slice(-7)}`,
      city: i % 2 === 0 ? 'تهران' : 'اصفهان',
      birthday: i % 3 === 0 ? '1372/05/12' : '',
    });
  }
  const calls = [];
  for (let i = 0; i < 20; i += 1) {
    calls.push({
      id: `syn_call_${i + 1}`,
      phone: customers[i % customers.length].phone,
      date: '1404/03/10',
      time: '11:30',
      result: i % 3 === 0 ? 'بی‌پاسخ' : 'پاسخ داده شد',
      topic: 'پیگیری سفارش',
    });
  }

  // Inject diverse CRM order meta (return, exchange, depositOnly, cancelled)
  crmRepo.mutate((d) => {
    d.om[orders[1].id] = { type: 'return', returnAmount: 500_000, payment: 'card' };
    d.om[orders[2].id] = { type: 'exchange', newPrice: 1_200_000, payment: 'snappay' };
    d.om[orders[3].id] = { depositOnly: true, payment: 'card' };
    d.om[orders[4].id] = { cancelled: true };
  });

  const state = {
    rev: 1,
    updatedAt: '2026-01-01T00:00:00Z',
    orders,
    customers,
    calls,
    settings: { lapsedBuyerDays: 60 },
  };

  const profiles = buildAllCustomerProfiles(state);
  assert.ok(profiles.length >= 25);

  const omMap = crmRepo.getData().om || {};
  for (const p of profiles) {
    // Payment totals equivalence vs single-source calculateCustomerPaymentTotals
    const refPayTotals = calculateCustomerPaymentTotals(p.orders, omMap);
    assert.deepEqual(p.paymentTotals, refPayTotals, `paymentTotals mismatch for ${p.phone}`);

    // Tier equivalence vs single-source calculateCustomerTier(nonCancelOrders)
    const nonCancel = p.orders.filter((o) => !o.om?.cancelled && o.status !== 'cancelled');
    const refTier = calculateCustomerTier(nonCancel);
    assert.equal(p.points, refTier.points);
    assert.equal(p.tier, refTier.tier);
    assert.equal(p.tierInfo.orderCount, refTier.orderCount);
    assert.equal(p.tierInfo.totalAmount, refTier.totalAmount);
    assert.equal(p.tierInfo.breakdownText, refTier.breakdownText);

    // Lazy topColors / topSizes / dominantPayment equivalence vs naive loops
    const colorMap = new Map();
    const sizeMap = new Map();
    const payMap = new Map();
    for (const o of nonCancel) {
      const det = detectColorAndSize(o.product || '', o.color || '', o.size || '');
      if (det.color) colorMap.set(det.color, (colorMap.get(det.color) || 0) + 1);
      if (det.size) sizeMap.set(det.size, (sizeMap.get(det.size) || 0) + 1);
      const pm = o.om?.payment || 'unset';
      if (pm !== 'unset') payMap.set(pm, (payMap.get(pm) || 0) + 1);
    }
    const refColors = Array.from(colorMap.entries()).sort((a, b) => b[1] - a[1]);
    const refSizes = Array.from(sizeMap.entries()).sort((a, b) => b[1] - a[1]);
    const refDomPay = Array.from(payMap.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unset';

    assert.deepEqual(p.topColors, refColors);
    assert.deepEqual(p.topSizes, refSizes);
    assert.equal(p.dominantPayment, refDomPay);
    assert.equal(typeof p.smartNote, 'string');
    assert.equal(typeof p.lapsedSubtitle, 'string');
  }

  // Customer segment stats single-pass equivalence vs naive filter counts
  const segStats = getCustomerSegmentStats(profiles);
  const segKeys = [
    'all',
    'buyer',
    'Gold',
    'Pro',
    'VIP',
    'none',
    'big_spender',
    'loyal',
    'new',
    'churn',
    'lapsed_buyer',
    'ret_ex',
    'contact',
    'sales_lead',
    'questionnaire',
    'referred',
    'phone_lead',
  ];
  for (const seg of segKeys) {
    const naiveCnt = profiles.filter((p) => {
      if (seg === 'all') return !p.isPhoneOnlyLead;
      if (seg === 'buyer') return p.isBuyer;
      if (seg === 'Gold' || seg === 'Pro' || seg === 'VIP' || seg === 'none') return p.isBuyer && p.tier === seg;
      return p.tags.some((t) => t.key === seg);
    }).length;
    assert.equal(segStats.segCounts[seg] || 0, naiveCnt, `Segment count mismatch for ${seg}`);
  }
  assert.equal(segStats.buyersCnt, profiles.filter((p) => p.isBuyer).length);
  assert.equal(segStats.leadsCnt, profiles.filter((p) => !p.isBuyer).length);

  // Pre-built profile search index equivalence vs linear scan
  const idx = getProfileSearchIndex(profiles);
  assert.strictEqual(getProfileSearchIndex(profiles), idx);
  for (const sample of profiles.slice(0, 10)) {
    assert.strictEqual(idx.byPhone.get(sample.phone), sample);
    assert.strictEqual(idx.byCode.get(String(sample.code)), sample);
  }

  // Daily call queue memoization
  const q1 = buildDailyCallQueue(profiles);
  const q2 = buildDailyCallQueue(profiles);
  assert.strictEqual(q1, q2);
});

test('4. Accounting getCachedAccountingBundle matches uncached Calc & Reports field-for-field and caches cleanly', () => {
  resetRepos();
  const orders = makeSyntheticOrders(75);
  const omMap = {
    [orders[0].id]: { payment: 'card', orderCost: 120_000 },
    [orders[1].id]: { type: 'return', returnAmount: 400_000, payment: 'snappay' },
    [orders[2].id]: { type: 'exchange', newPrice: 1_100_000, payment: 'card' },
    [orders[3].id]: { depositOnly: true, payment: 'card' },
    [orders[4].id]: { cancelled: true },
  };
  const cxMap = {
    '989121000000': {
      expenses: [{ id: 'ce_1', date: '1404/02/10', amount: 80_000, note: 'پیک ویژه' }],
    },
  };

  accRepo.saveExpense({
    id: 'exp_fixed_1',
    title: 'اجاره دفتر آزمایشی',
    category: 'rent',
    amount: 9_000_000,
    date: '1404/01/01',
    recurrence: 'monthly',
    active: true,
    skippedMonths: [],
  });
  accRepo.saveExpense({
    id: 'exp_once_1',
    title: 'تبلیغات آزمایشی',
    category: 'ads',
    amount: 2_500_000,
    date: '1404/02/15',
    recurrence: 'once',
    active: true,
  });
  accRepo.saveOrderFin(orders[5].id, orders[5].date, {
    buyPrice: 900_000,
    shipCost: 75_000,
    packCost: 25_000,
    settleStatus: 'settled',
  });

  const accData = accRepo.getData();
  const filtersMonth = { month: '1404/02' };

  const bundleA = getCachedAccountingBundle({
    orders,
    rev: 1,
    accData,
    omMap,
    cxMap,
    filters: filtersMonth,
    anchorYm: '1404/03',
    deductCommission: false,
    includeMonthly: true,
    includeReceivables: true,
    includeLtv: true,
  });

  // Naive uncached calls (no _precomputed)
  const naiveSummary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap,
    cxMap,
    filters: filtersMonth,
  });
  const naiveMonthlyNoComm = Calc.calculateMonthlyNetProfit(orders, accData, omMap, cxMap, {
    anchorYm: '1404/03',
    monthsCount: 12,
    deductCommission: false,
  });
  const naiveReceivables = Reports.computeReceivables(orders, accData, omMap);
  const naiveLtv = Reports.computeCustomerLtv(orders, accData, omMap, cxMap);

  assert.deepEqual(bundleA.summary, naiveSummary);
  assert.deepEqual(bundleA.monthly12, naiveMonthlyNoComm);
  assert.deepEqual(bundleA.receivables, naiveReceivables);
  assert.deepEqual(bundleA.ltvList, naiveLtv);

  // Filter change must reuse filter-independent receivables, ltvList, and monthly12 without recomputing
  const filtersSeller = { month: '1404/02', seller: 'فروشنده الف' };
  const bundleB = getCachedAccountingBundle({
    orders,
    rev: 1,
    accData,
    omMap,
    cxMap,
    filters: filtersSeller,
    anchorYm: '1404/03',
    deductCommission: true,
    includeMonthly: true,
    includeReceivables: true,
    includeLtv: true,
  });

  const naiveSellerSummary = Calc.calculatePeriodSummary({
    orders,
    accData,
    omMap,
    cxMap,
    filters: filtersSeller,
  });
  const naiveMonthlyWithComm = Calc.calculateMonthlyNetProfit(orders, accData, omMap, cxMap, {
    anchorYm: '1404/03',
    monthsCount: 12,
    deductCommission: true,
  });

  assert.deepEqual(bundleB.summary, naiveSellerSummary);
  assert.deepEqual(bundleB.monthly12, naiveMonthlyWithComm);
  assert.strictEqual(bundleB.receivables, bundleA.receivables);
  assert.strictEqual(bundleB.ltvList, bundleA.ltvList);

  // Mutation in accRepo must invalidate cache
  accRepo.saveExpense({
    id: 'exp_once_2',
    title: 'هزینه جدید آزمایشی',
    category: 'other',
    amount: 500_000,
    date: '1404/02/20',
    recurrence: 'once',
    active: true,
  });
  const bundleC = getCachedAccountingBundle({
    orders,
    rev: 1,
    accData: accRepo.getData(),
    omMap,
    cxMap,
    filters: filtersMonth,
    anchorYm: '1404/03',
    deductCommission: false,
    includeMonthly: true,
    includeReceivables: true,
    includeLtv: true,
  });
  assert.notStrictEqual(bundleC.summary, bundleA.summary);
  assert.equal(bundleC.summary.expensesTotal, bundleA.summary.expensesTotal + 500_000);
});

test('5. Analytics computeAnalyticsSummary single-pass matches naive multi-pass calculation', () => {
  resetRepos();
  const rawOrders = makeSyntheticOrders(60);
  const { enriched } = ordersMetaRepo.getEnrichedOrdersCached(rawOrders, 1);
  const calls = [
    { id: 'c1', phone: rawOrders[0].phone, date: '1404/01/05' },
    { id: 'c2', phone: rawOrders[5].phone, date: '1404/02/06' },
    { id: 'c3', phone: rawOrders[10].phone, date: '1404/03/07' },
  ];

  function naiveAnalytics(list, callsList, from, to) {
    const active = list.filter((o) => !o.archived && (!from || (o.date || '') >= from) && (!to || (o.date || '') <= to));
    const valid = active.filter((o) => o.ws !== 'cancelled');
    const shipped = active.filter((o) => o.shipStatus === 'shipped' || o.ws === 'sent');
    const unshipped = valid.filter((o) => o.shipStatus === 'unshipped');
    const suspicious = valid.filter((o) => o.shipStatus === 'suspicious');
    const grossSales = valid.reduce((s, o) => s + (o.amountToman || 0), 0);
    const shipRate = valid.length ? Math.round((shipped.length / valid.length) * 100) : 0;

    const calledPhones = new Set(callsList.map((c) => normalizePhone(c.phone)).filter(Boolean));
    const attributed = valid.filter((o) => calledPhones.has(o.displayPhone || normalizePhone(o.phone)));
    const attributedRevenue = attributed.reduce((s, o) => s + (o.amountToman || 0), 0);

    const wsSummary = Object.entries(WORK_STATUSES).map(([key, meta]) => ({
      key,
      label: meta.label,
      tone: meta.tone,
      count: active.filter((o) => o.ws === key).length,
    }));
    const shipCounts = Object.fromEntries(
      Object.keys(SHIP_STATUSES).map((k) => [k, active.filter((o) => o.shipStatus === k).length])
    );

    const groupCount = (arr, fn) => {
      const m = new Map();
      for (const x of arr) {
        const k = fn(x) || 'نامشخص';
        m.set(k, (m.get(k) || 0) + 1);
      }
      return m;
    };
    const sellerMap = new Map();
    for (const o of valid) {
      const k = o.seller || 'نامشخص';
      sellerMap.set(k, (sellerMap.get(k) || 0) + (o.amountToman || 0));
    }
    const sellerList = Array.from(sellerMap.entries()).sort((a, b) => b[1] - a[1]);
    const unshippedDays = Array.from(groupCount(unshipped, (o) => o.date).entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    const dailyRows = Array.from(groupCount(valid, (o) => o.date).entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 10);
    const colorBars = Array.from(groupCount(valid, (o) => o.color).entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));
    const sizeBars = Array.from(groupCount(valid, (o) => o.size).entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([label, value]) => ({ label: `سایز ${label}`, value, display: `${faNumber(value)} عدد` }));

    return {
      validCount: valid.length,
      shippedCount: shipped.length,
      unshippedCount: unshipped.length,
      suspiciousCount: suspicious.length,
      shipRate,
      grossSales,
      attributedCount: attributed.length,
      attributedRevenue,
      wsSummary,
      shipCounts,
      sellerList,
      maxSeller: sellerList[0]?.[1] || 1,
      unshippedDays,
      dailyRows,
      maxDaily: Math.max(1, ...dailyRows.map(([, c]) => c)),
      colorBars,
      sizeBars,
    };
  }

  // Full range
  assert.deepEqual(
    computeAnalyticsSummary(enriched, calls, '', ''),
    naiveAnalytics(enriched, calls, '', '')
  );
  // Bounded date range
  assert.deepEqual(
    computeAnalyticsSummary(enriched, calls, '1404/01/10', '1404/02/20'),
    naiveAnalytics(enriched, calls, '1404/01/10', '1404/02/20')
  );
});

test('6. Parcels pre-built search index searches full dataset past page 50 and UI modules enforce 50-row pagination + 200ms debounce', () => {
  resetRepos();
  const parcels = [];
  for (let i = 0; i < 140; i += 1) {
    parcels.push({
      id: `prc_${i + 1}`,
      name: i === 125 ? 'گیرنده هدف یکتا' : `گیرنده آزمایشی ${i + 1}`,
      city: i % 4 === 0 ? 'تهران' : i % 4 === 1 ? 'شیراز' : i % 4 === 2 ? 'اصفهان' : 'مشهد',
      barcode: `2400100020003000${String(i).padStart(8, '0')}`,
      orderId: i % 3 === 0 ? `syn_ord_${i + 1}` : '',
    });
  }

  const idx1 = getParcelsSearchData(parcels, 5);
  assert.strictEqual(getParcelsSearchData(parcels, 5), idx1);

  // Equivalence vs naive scan
  const naiveLinked = parcels.filter((p) => Boolean(p.orderId)).length;
  assert.equal(idx1.linkedCount, naiveLinked);

  const q = normalizePersian('هدف یکتا');
  const indexedMatches = parcels.filter((_, i) => idx1.hays[i].includes(q));
  const naiveMatches = parcels.filter((p) =>
    normalizePersian(`${p.name || ''} ${p.city || ''} ${p.barcode || ''}`).includes(q)
  );
  assert.equal(indexedMatches.length, 1);
  assert.equal(indexedMatches[0].id, 'prc_126'); // past index 50!
  assert.deepEqual(indexedMatches, naiveMatches);

  // Cache invalidates when rev changes
  const idx2 = getParcelsSearchData(parcels, 6);
  assert.notStrictEqual(idx2, idx1);

  // Verify 50-by-50 pagination buttons and 250ms debounce wiring across long-list modules
  const rootDir = path.resolve(process.cwd(), 'web/src/modules');
  const checks = [
    { file: 'packing.js', mustContain: ['pk-load-more', 'PACKING_PAGE_SIZE = 50', '250'] },
    { file: 'parcels.js', mustContain: ['prc-load-more', 'PARCELS_PAGE_SIZE = 50', '250'] },
    { file: 'customers.js', mustContain: ['cus-load-more', 'CUS_PAGE_SIZE = 50', 'SEARCH_DEBOUNCE_MS'] },
    { file: 'crm.js', mustContain: ['crm-cards-more', 'SEARCH_DEBOUNCE_MS'] },
    { file: 'contacts.js', mustContain: ['crm-queue-more', 'crm-calls-more'] },
    { file: 'accountingTabs/receivablesTab.js', mustContain: ['rec-pending-more', 'rec-dep-more', 'recPendingLimit'] },
    { file: 'accountingTabs/ledgerTab.js', mustContain: ['ldg-load-more'] },
    { file: 'accounting.js', mustContain: ['exp-load-more', 'ord-load-more', 'bindProgressiveList'] },
    { file: 'bulkMessaging.js', mustContain: ['bulk-pool-more', 'BULK_POOL_PAGE_SIZE = 50'] },
    { file: 'teamChat.js', mustContain: ['tc-feed-more', 'TC_FEED_PAGE_SIZE = 50'] },
    { file: 'supportChat.js', mustContain: ['sup-threads-more', 'SUP_PAGE_SIZE = 50'] },
    { file: 'orders.js', mustContain: ['PAGE_SIZE = 40', 'ordersSearchTimer', 'SEARCH_DEBOUNCE_MS'] },
  ];
  for (const { file, mustContain } of checks) {
    const src = fs.readFileSync(path.join(rootDir, file), 'utf8');
    for (const token of mustContain) {
      assert.ok(src.includes(token), `Expected "${token}" in ${file}`);
    }
  }
});

function createTrackedFakeIndexedDB() {
  const stores = new Map();
  const putLog = [];
  const getLog = [];

  function ensureStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  }

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name),
    },
    createObjectStore: (name) => {
      ensureStore(name);
      return {};
    },
    transaction: (storeName) => {
      const map = ensureStore(storeName);
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: () => ({
          get: (key) => {
            getLog.push({ storeName, key });
            const req = { result: undefined, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              req.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
              req.onsuccess?.();
            });
            return req;
          },
          getKey: (key) => {
            const req = { result: undefined, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              req.result = map.has(key) ? key : undefined;
              req.onsuccess?.();
            });
            return req;
          },
          getAll: () => {
            const req = { result: [], onsuccess: null, onerror: null };
            queueMicrotask(() => {
              req.result = Array.from(map.values()).map((v) => structuredClone(v));
              req.onsuccess?.();
            });
            return req;
          },
          put: (value) => {
            putLog.push({ storeName, key: value?.key });
            const req = { result: value?.key, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              map.set(value.key, structuredClone(value));
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
          delete: (key) => {
            const req = { result: undefined, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              map.delete(key);
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
        }),
      };
      return tx;
    },
  };

  return {
    stores,
    putLog,
    getLog,
    indexedDB: {
      open: () => {
        const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}

test('7. Startup optimizations: safeJsonParse fast-path, computeTodayStats rev-cache & partial/full equivalence, chunked IDB selective startup + incremental writes, and onlyIfMissing snapshot', async () => {
  // 7a. safeJsonParse fast-path vs prototype-pollution guard
  const cleanPayload = JSON.stringify({ rev: 12, orders: [{ id: 'o1', amount: 1500000 }], nested: { ok: true } });
  assert.deepEqual(safeJsonParse(cleanPayload, null), JSON.parse(cleanPayload));

  const hostile1 = '{"ok":1,"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"x":1}}';
  const parsedHostile1 = safeJsonParse(hostile1, null);
  assert.equal(parsedHostile1.ok, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedHostile1, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedHostile1, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedHostile1, 'prototype'), false);

  const hostileUnicode = '{"ok":2,"\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true}}';
  const parsedHostile2 = safeJsonParse(hostileUnicode, null);
  assert.equal(parsedHostile2.ok, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedHostile2, '__proto__'), false);

  // 7b. Chunked IndexedDB selective startup hydration, exact computeTodayStats equivalence, and incremental single-chunk writes
  const prevIdb = globalThis.indexedDB;
  const fake = createTrackedFakeIndexedDB();
  globalThis.indexedDB = fake.indexedDB;
  lsMap.clear();

  try {
    const writer = new AppStore({ debounceMs: 0, autoHydrate: false });
    const todayIso = toJalaliISO();
    const todayBday = `1375/${todayIso.slice(5)}`; // birthday today!

    writer.update((s) => {
      s.orders = [];
      for (let i = 0; i < 240; i += 1) {
        const archived = i < 20;
        const status = i >= 220 ? 'pending' : i >= 210 ? 'packing' : i % 15 === 0 ? 'cancelled' : 'delivered';
        s.orders.push({
          id: `chk_ord_${i + 1}`,
          code: 1001 + i,
          customerName: `مشتری ${i + 1}`,
          phone: `0912000${String(i).padStart(4, '0')}`,
          product: 'کیف چرم',
          amount: 1_000_000 + i * 10_000,
          status,
          archived,
          barcode: i === 205 ? '240010002000300012345678' : '',
          barcodeNotified: false,
          date: todayIso,
        });
      }
      s.customers = [
        { id: 'chk_cus_1', code: 1001, name: 'تولد امروز', phone: '09121111111', birthday: todayBday, archived: false },
        { id: 'chk_cus_2', code: 1002, name: 'عادی', phone: '09122222222', birthday: '', archived: false },
      ];
      s.calls = [
        { id: 'chk_call_1', customerName: 'پیگیری باز', phone: '09121111111', topic: 'پیگیری', missed: true, followUpDate: todayIso, followUpDone: false },
        { id: 'chk_call_2', customerName: 'بسته', phone: '09122222222', topic: 'عادی', missed: false, followUpDate: '', followUpDone: true },
      ];
      s.parcels = [{ id: 'chk_prc_1', name: 'گیرنده ۱', barcode: '240010002000300012345678', orderId: 'chk_ord_206' }];
      s.expenses = [{ id: 'chk_exp_1', title: 'کارتن', amount: 500_000, date: todayIso }];
      s.linkOrders = [{ id: 'chk_lnk_1', name: 'لینک ۱', status: 'new' }];
      s.teamChat = { messages: [], dms: [], tasks: [{ id: 't1', title: 'کار باز', done: false }] };
      s.supportChat = { threads: [{ id: 'th1', customerName: 'مشتری', resolved: false }] };
    }, 'seed chunked test', ['*']);

    await writer.flushPersistence();
    assert.equal(writer.getPersistenceInfo().chunked, true);

    const fullStats = computeTodayStats(writer.getState());
    // Rev-cache returns exact same reference on repeat call
    assert.strictEqual(computeTodayStats(writer.getState()), fullStats);

    // Cold-start reader hydrates ONLY startup chunks (meta + orders_pending + linkOrders)
    fake.getLog.length = 0;
    const reader = new AppStore({ debounceMs: 0, autoHydrate: false });
    const ok = await reader.hydrateFromIndexedDb();
    assert.equal(ok, true);
    assert.equal(reader.getPersistenceInfo().chunked, true);

    // Deferred sections must NOT have been read during initial startup
    const startupKeys = new Set(fake.getLog.map((g) => g.key));
    assert.ok(startupKeys.has('chunk:meta'));
    assert.ok(startupKeys.has('chunk:orders_pending'));
    assert.ok(startupKeys.has('chunk:linkOrders'));
    assert.equal(startupKeys.has('chunk:orders_history'), false);
    assert.equal(startupKeys.has('chunk:orders_archived'), false);
    assert.equal(startupKeys.has('chunk:customers'), false);
    assert.equal(startupKeys.has('chunk:calls'), false);
    assert.equal(startupKeys.has('chunk:parcels'), false);
    assert.equal(startupKeys.has('chunk:expenses'), false);

    // Partial startup orders list has ONLY pending/packing/unnotified orders (31 instead of 240!)
    assert.equal(reader.getState().orders.length, 31);
    assert.equal(reader.getState().customers.length, 0);
    assert.equal(reader.getState().parcels.length, 0);

    // Yet computeTodayStats(partialState, metaCounts) matches fullStats 100% identically!
    const startupMeta = reader.getMetaCounts();
    assert.equal(startupMeta.openTasks, 1);
    assert.equal(startupMeta.openSupport, 1);
    const startupStats = computeTodayStats(reader.getState(), startupMeta);
    assert.equal(startupStats.activeCount, fullStats.activeCount);
    assert.equal(startupStats.unshippedCount, fullStats.unshippedCount);
    assert.equal(startupStats.unshippedTotal, fullStats.unshippedTotal);
    assert.equal(startupStats.unnotifiedBarcodesCount, fullStats.unnotifiedBarcodesCount);
    assert.equal(startupStats.totalSales, fullStats.totalSales);
    assert.equal(startupStats.openFollowUpsCount, fullStats.openFollowUpsCount);
    assert.equal(startupStats.newLinkOrdersCount, fullStats.newLinkOrdersCount);
    assert.equal(startupStats.upcomingBirthdays.length, fullStats.upcomingBirthdays.length);

    // Small settings edit writes ONLY chunk:meta (never touches orders/customers/parcels!)
    fake.putLog.length = 0;
    reader.update((s) => {
      s.settings.operatorName = 'اپراتور جدید';
    }, 'تغییر کوچک تنظیمات', ['settings']);
    await reader.flushPersistence();

    const writtenKeys = fake.putLog.map((p) => p.key);
    assert.deepEqual(writtenKeys, ['chunk:meta']);

    // On-demand section load restores orders_history, orders_archived, customers, parcels intact
    await reader.ensureSectionsLoaded(['orders', 'customers', 'parcels', 'calls', 'expenses']);
    assert.equal(reader.getState().orders.length, 240);
    assert.equal(reader.getState().customers.length, 2);
    assert.equal(reader.getState().parcels.length, 1);
    assert.equal(reader.getState().calls.length, 2);
    assert.equal(reader.getState().expenses.length, 1);

    // saveSnapshot with onlyIfMissing skips duplicate serialization
    const firstSnap = await reader.saveSnapshot('1404-09-01', null, { onlyIfMissing: true });
    assert.equal(firstSnap, true);
    const secondSnap = await reader.saveSnapshot('1404-09-01', null, { onlyIfMissing: true });
    assert.equal(secondSnap, false);
  } finally {
    globalThis.indexedDB = prevIdb;
  }
});

test('8. Lazy progressive list, 250ms debounce, and version-based caches for Analytics, CRM, and Accounting', async () => {
  resetRepos();
  clearCallAnalyticsCache();

  // 1) 250ms debounce constant + coalescing rapid keystrokes into 1 call
  assert.equal(SEARCH_DEBOUNCE_MS, 250);
  const deb = createDebouncer(40);
  let ran = 0;
  let lastVal = '';
  deb.run(() => { ran += 1; lastVal = 'a'; });
  deb.run(() => { ran += 1; lastVal = 'ab'; });
  deb.run(() => { ran += 1; lastVal = 'abc'; });
  assert.equal(ran, 0);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(ran, 1);
  assert.equal(lastVal, 'abc');

  // 2) renderLoadMoreFooter displays next batch size and hides when complete
  const footerHtml = renderLoadMoreFooter({ buttonId: 'test-more', shown: 50, total: 135, step: 50 });
  assert.ok(footerHtml.includes('id="test-more"'));
  assert.ok(footerHtml.includes('تای بعدی'));
  assert.equal(renderLoadMoreFooter({ buttonId: 'test-more', shown: 135, total: 135, step: 50 }), '');

  // 3) VersionedComputeCache hits on same version and invalidates on version bump
  const vCache = new VersionedComputeCache(4);
  let computes = 0;
  const v1 = buildDataVersionKey([1, 2, 3]);
  const a1 = vCache.getOrCompute(v1, 'rangeA', () => ({ n: ++computes }));
  const a2 = vCache.getOrCompute(v1, 'rangeA', () => ({ n: ++computes }));
  assert.strictEqual(a1, a2);
  assert.equal(computes, 1);
  const b1 = vCache.getOrCompute(v1, 'rangeB', () => ({ n: ++computes }));
  assert.notStrictEqual(b1, a1);
  assert.equal(computes, 2);
  const v2 = buildDataVersionKey([2, 2, 3]);
  const a3 = vCache.getOrCompute(v2, 'rangeA', () => ({ n: ++computes }));
  assert.notStrictEqual(a3, a1);
  assert.equal(computes, 3);
  assert.equal(vCache.stats().hits, 1);

  // 4) Expanded accounting versioned bundle caches alerts, suppliers, balances, ledger, summaryExtras, and reportsGroups
  const orders = makeSyntheticOrders(40);
  const accData = accRepo.getData();
  const crmData = crmRepo.getData();
  const req = {
    orders,
    rev: 99,
    accData,
    omMap: crmData.om || {},
    cxMap: crmData.cx || {},
    filters: { month: '1404/02' },
    includeAlerts: true,
    includeSuppliers: true,
    includeAccountBalances: true,
    includeLedger: true,
    includeReports: true,
    includeSummaryExtras: true,
    breakdownDim: 'seller',
  };
  const bFirst = getCachedAccountingBundle(req);
  const bSecond = getCachedAccountingBundle(req);
  assert.strictEqual(bFirst.alertsAndInsights, bSecond.alertsAndInsights);
  assert.strictEqual(bFirst.supplierLedgers, bSecond.supplierLedgers);
  assert.strictEqual(bFirst.accountBalances, bSecond.accountBalances);
  assert.strictEqual(bFirst.returnReasons, bSecond.returnReasons);
  assert.strictEqual(bFirst.ledgerData, bSecond.ledgerData);
  assert.strictEqual(bFirst.summaryExtras, bSecond.summaryExtras);
  assert.strictEqual(bFirst.profitBreakdown, bSecond.profitBreakdown);
  assert.strictEqual(bFirst.reportsGroups, bSecond.reportsGroups);

  // Version change invalidates cached accounting bundle cleanly
  const bNextRev = getCachedAccountingBundle({ ...req, rev: 100 });
  assert.notStrictEqual(bNextRev.reportsGroups, bFirst.reportsGroups);
  assert.notStrictEqual(bNextRev.ledgerData, bFirst.ledgerData);

  // 5) CRM call analytics cache hits on same version and invalidates on rev bump
  const calls = [
    { id: 'c1', phone: '09120000001', date: '1404/02/05', result: 'پاسخ داد', topic: 'پیگیری' },
    { id: 'c2', phone: '09120000002', date: '1404/02/08', result: 'بی‌پاسخ', topic: 'معرفی' },
  ];
  const rangeState = { preset: 'all', from: '', to: '' };
  const c1 = getCachedCallAnalyticsBundle(
    { rev: 12, orders, calls },
    crmData,
    crmRepo.version,
    rangeState,
    'crmca'
  );
  const c2 = getCachedCallAnalyticsBundle(
    { rev: 12, orders, calls },
    crmData,
    crmRepo.version,
    rangeState,
    'crmca'
  );
  assert.strictEqual(c1.filteredCalls, c2.filteredCalls);
  assert.strictEqual(c1.analyticsBundle.hourly, c2.analyticsBundle.hourly);
  assert.strictEqual(c1.analyticsBundle.impact, c2.analyticsBundle.impact);
  const c3 = getCachedCallAnalyticsBundle(
    { rev: 13, orders, calls },
    crmData,
    crmRepo.version,
    rangeState,
    'crmca'
  );
  assert.notStrictEqual(c3.analyticsBundle.hourly, c1.analyticsBundle.hourly);
});


