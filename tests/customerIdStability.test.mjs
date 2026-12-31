import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOrderCustomer } from '../web/src/core/customerIdentity.js';
import { migrateNumberingState, store } from '../web/src/core/store.js';
import { buildAllCustomerProfiles, getAmbiguousCustomerOrders, crmRepo } from '../web/src/core/crmEngine.js';
import { applyExtractedSupabaseCustomers } from '../web/src/services/backendAdapter.js';
import { deriveOrderLines } from '../web/src/core/orderLines.js';

const SHARED_PHONE = '09120000101';
const ALT_PHONE = '09120000202';

function makeCustomer(id, code, phone, name, extra = {}) {
  return {
    id,
    code,
    phone,
    name,
    city: '',
    birthday: '',
    favoriteColor: '',
    favoriteStyle: '',
    shoeSize: '',
    bonusPoints: 0,
    archived: false,
    notes: '',
    ...extra,
  };
}

function makeOrder(id, code, customerId, customerCode, phone, customerName, amount, extra = {}) {
  return {
    id,
    code,
    date: '1405/01/15',
    customerId,
    customerCode,
    phone,
    customerName,
    product: 'کفش تست',
    color: 'مشکی',
    size: '40',
    amount,
    deposit: 0,
    paidAmount: amount,
    remaining: 0,
    status: 'shipped',
    archived: false,
    returns: [],
    lines: [
      {
        lineId: `${id}_ln_1`,
        name: 'کفش تست',
        qty: 1,
        unitPrice: amount,
        color: 'مشکی',
        size: '40',
      },
    ],
    ...extra,
  };
}

test('۱) دو customerId متفاوت با شماره یکسان → دو پروفایل مستقل با سفارش‌های جدا', () => {
  const state = {
    customers: [
      makeCustomer('cus_alpha', 1001, SHARED_PHONE, 'مشتری آزمایشی الف'),
      makeCustomer('cus_beta', 1002, SHARED_PHONE, 'مشتری آزمایشی ب'),
    ],
    orders: [
      makeOrder('ord_a1', 1001, 'cus_alpha', 1001, SHARED_PHONE, 'مشتری آزمایشی الف', 1_000_000),
      makeOrder('ord_b1', 1002, 'cus_beta', 1002, SHARED_PHONE, 'مشتری آزمایشی ب', 2_500_000),
      makeOrder('ord_b2', 1003, 'cus_beta', 1002, SHARED_PHONE, 'مشتری آزمایشی ب', 1_500_000),
    ],
    calls: [],
    settings: {},
  };

  const profiles = buildAllCustomerProfiles(state);
  const pA = profiles.find((p) => p.customerId === 'cus_alpha');
  const pB = profiles.find((p) => p.customerId === 'cus_beta');

  assert.ok(pA && pB, 'هر دو پروفایل باید مستقل ساخته شوند');
  assert.notEqual(pA.customerId, pB.customerId);
  assert.equal(pA.sharedPhone, true);
  assert.equal(pB.sharedPhone, true);
  assert.deepEqual(pA.orders.map((o) => o.id), ['ord_a1']);
  assert.deepEqual(pB.orders.map((o) => o.id).sort(), ['ord_b1', 'ord_b2']);
});

test('۲) دو id متفاوت با code/phone/name یکسان → resolver conflict', () => {
  const customers = [
    makeCustomer('cus_x1', 1001, SHARED_PHONE, 'نام تستی یکسان'),
    makeCustomer('cus_x2', 1001, SHARED_PHONE, 'نام تستی یکسان'),
  ];
  const r1 = resolveOrderCustomer({ customerCode: 1001, phone: SHARED_PHONE, customerName: 'نام تستی یکسان' }, customers);
  assert.equal(r1.customer, null);
  assert.equal(r1.conflict, 'ambiguous_code');

  const r2 = resolveOrderCustomer({ phone: SHARED_PHONE, customerName: 'نام تستی یکسان' }, customers);
  assert.equal(r2.customer, null);
  assert.equal(r2.conflict, 'ambiguous_phone');
});

test('۳) سفارش جدید با customerId → بعد از reload/migrate و ensureCustomerForOrder همان id بماند', () => {
  const s = {
    customers: [
      makeCustomer('cus_keep_1', 1010, SHARED_PHONE, 'مشتری پایدار'),
      makeCustomer('cus_keep_2', 1011, SHARED_PHONE, 'مشتری هم‌شماره دیگر'),
    ],
    orders: [
      makeOrder('ord_keep', 1010, 'cus_keep_2', 1011, SHARED_PHONE, 'مشتری هم‌شماره دیگر', 2_000_000),
    ],
    counters: { nextCustomerCode: 1020, nextOrderCode: 1020 },
  };
  migrateNumberingState(s);
  assert.equal(s.orders[0].customerId, 'cus_keep_2');
  assert.equal(s.orders[0].customerCode, 1011);

  // شبیه‌سازی بارگذاری مجدد و sync از طریق ensureCustomerForOrder
  const origCustomers = store.getState().customers;
  const origOrders = store.getState().orders;
  try {
    store.update((st) => {
      st.customers = [
        makeCustomer('cus_sync_1', 2001, SHARED_PHONE, 'سینک الف'),
        makeCustomer('cus_sync_2', 2002, SHARED_PHONE, 'سینک ب'),
      ];
      st.orders = [];
    }, 'test-setup');
    const newOrder = makeOrder('ord_sync', 2001, 'cus_sync_2', 2002, SHARED_PHONE, 'سینک ب', 1_200_000);
    const matched = store.ensureCustomerForOrder(newOrder);
    assert.equal(matched?.id, 'cus_sync_2');
    assert.equal(newOrder.customerId, 'cus_sync_2');
    assert.equal(newOrder.customerCode, 2002);
  } finally {
    store.update((st) => {
      st.customers = origCustomers;
      st.orders = origOrders;
    }, 'test-cleanup');
  }
});

test('۴) تغییر شماره مشتری → سفارش‌های قبلی همچنان به همان customerId وصل بمانند', () => {
  const state = {
    customers: [
      makeCustomer('cus_moved', 1005, ALT_PHONE, 'مشتری تغییر شماره'),
      makeCustomer('cus_other', 1006, SHARED_PHONE, 'مشتری مالک قبلی'),
    ],
    orders: [
      makeOrder('ord_old_ph', 1005, 'cus_moved', 1005, SHARED_PHONE, 'مشتری تغییر شماره', 3_000_000),
    ],
    calls: [],
    settings: {},
  };

  // resolveOrderCustomer باید بر اساس customerId وصل بماند نه شماره جدید/قدیم
  const resolved = resolveOrderCustomer(state.orders[0], state.customers);
  assert.equal(resolved.conflict, null);
  assert.equal(resolved.customer?.id, 'cus_moved');

  // در پروفایل CRM نیز سفارش قبلی روی cus_moved می‌ماند و به cus_other نمی‌چسبد
  const profiles = buildAllCustomerProfiles(state);
  const pMoved = profiles.find((p) => p.customerId === 'cus_moved');
  const pOther = profiles.find((p) => p.customerId === 'cus_other');
  assert.deepEqual(pMoved.orders.map((o) => o.id), ['ord_old_ph']);
  assert.equal(pOther.orders.length, 0);

  // مهاجرت هم اتصال customerId را عوض نمی‌کند
  migrateNumberingState(state);
  assert.equal(state.orders[0].customerId, 'cus_moved');
});

test('۵) کد تکراری و شماره خالی → هیچ first-wins یا last-wins رخ ندهد', () => {
  const s = {
    customers: [
      makeCustomer('cus_dup_1', 1001, '', 'تکراری اول'),
      makeCustomer('cus_dup_2', 1001, '', 'تکراری دوم'),
    ],
    orders: [
      { id: 'ord_amb', code: 1001, customerCode: 1001, phone: '', customerName: 'نامشخص', amount: 500_000 },
    ],
    counters: { nextCustomerCode: 1010, nextOrderCode: 1010 },
  };
  migrateNumberingState(s);
  assert.equal(s.orders[0].customerId, undefined, 'سفارش مبهم نباید به اولین یا آخرین مشتری وصل شود');
  assert.equal(s.customers.length, 2, 'نباید مشتری ساختگی جدید ساخته شود');
  assert.deepEqual(s.customers.map((c) => c.code), [1001, 1001]);
});

test('۶) فروش، مرجوعی، مانده و tier دو مشتری هم‌شماره مخلوط نشود', () => {
  const state = {
    customers: [
      makeCustomer('cus_fin_a', 1001, SHARED_PHONE, 'مشتری مالی الف'),
      makeCustomer('cus_fin_b', 1002, SHARED_PHONE, 'مشتری مالی ب'),
    ],
    orders: [
      makeOrder('ord_fa1', 1001, 'cus_fin_a', 1001, SHARED_PHONE, 'مشتری مالی الف', 2_000_000, {
        paidAmount: 500_000,
        deposit: 500_000,
        remaining: 1_500_000,
        returns: [{ amount: 300_000, date: '1405/01/16' }],
      }),
      makeOrder('ord_fb1', 1002, 'cus_fin_b', 1002, SHARED_PHONE, 'مشتری مالی ب', 20_000_000, {
        paidAmount: 20_000_000,
        remaining: 0,
      }),
      makeOrder('ord_fb2', 1003, 'cus_fin_b', 1002, SHARED_PHONE, 'مشتری مالی ب', 25_000_000, {
        paidAmount: 25_000_000,
        remaining: 0,
      }),
    ],
    calls: [],
    settings: {},
  };

  const prevOm = crmRepo.getData().om.ord_fa1;
  try {
    crmRepo.mutate((d) => {
      d.om.ord_fa1 = { type: 'return', returnAmount: 300_000 };
    });
    const profiles = buildAllCustomerProfiles(state);
    const pA = profiles.find((p) => p.customerId === 'cus_fin_a');
    const pB = profiles.find((p) => p.customerId === 'cus_fin_b');

    assert.equal(pA.grossSales, 2_000_000);
    assert.equal(pA.totalReturns, 300_000);
    assert.equal(pA.netSales, 1_700_000);
    assert.equal(pA.totalRemaining, 1_200_000);

    assert.equal(pB.grossSales, 45_000_000);
    assert.equal(pB.totalReturns, 0);
    assert.equal(pB.netSales, 45_000_000);
    assert.equal(pB.totalRemaining, 0);

    assert.notEqual(pA.tier, pB.tier, 'سطح وفاداری دو مشتری هم‌شماره نباید یکسان/مخلوط شود');
    assert.ok(pB.points > pA.points);
  } finally {
    crmRepo.mutate((d) => {
      if (prevOm === undefined) delete d.om.ord_fa1;
      else d.om.ord_fa1 = prevOm;
    });
  }
});

test('۷) سفارش قدیمی شماره‌محور با چند مالک → در لیست مبهم بماند', () => {
  const state = {
    customers: [
      makeCustomer('cus_own_1', 1001, SHARED_PHONE, 'مالک اول'),
      makeCustomer('cus_own_2', 1002, SHARED_PHONE, 'مالک دوم'),
    ],
    orders: [
      // بدون customerId و با شماره مشترک
      makeOrder('ord_legacy_amb', 1001, undefined, 0, SHARED_PHONE, 'نام نامشخص', 900_000),
      // بدون customerId ولی با شماره تک‌مالک باید وصل شود
      makeOrder('ord_legacy_ok', 1002, undefined, 0, ALT_PHONE, 'مشتری تک‌مالک', 700_000),
    ],
    calls: [],
    settings: {},
  };
  state.customers.push(makeCustomer('cus_single', 1003, ALT_PHONE, 'مشتری تک‌مالک'));

  const profiles = buildAllCustomerProfiles(state);
  const p1 = profiles.find((p) => p.customerId === 'cus_own_1');
  const p2 = profiles.find((p) => p.customerId === 'cus_own_2');
  const pSingle = profiles.find((p) => p.customerId === 'cus_single');
  const amb = getAmbiguousCustomerOrders(state);

  assert.equal(p1.orders.length, 0);
  assert.equal(p2.orders.length, 0);
  assert.deepEqual(pSingle.orders.map((o) => o.id), ['ord_legacy_ok']);
  assert.equal(amb.length, 1);
  assert.equal(amb[0].order.id, 'ord_legacy_amb');
  assert.equal(amb[0].reason, 'ambiguous_phone');
});

test('۸) import مجدد (migrate + applyExtractedSupabaseCustomers) idempotent است', () => {
  const s = {
    customers: [makeCustomer('cus_idem', 1001, SHARED_PHONE, 'مشتری تستی')],
    orders: [makeOrder('ord_idem', 1001, '', 1001, SHARED_PHONE, 'مشتری تستی', 1_100_000)],
    counters: { nextCustomerCode: 1005, nextOrderCode: 1005 },
  };
  migrateNumberingState(s);
  const snap1 = JSON.stringify(s);
  migrateNumberingState(s);
  assert.equal(JSON.stringify(s), snap1);

  const origCustomers = store.getState().customers;
  const origOrders = store.getState().orders;
  try {
    store.update((st) => {
      st.customers = [makeCustomer('cus_sb_1', 3001, SHARED_PHONE, 'مشتری لوکال')];
      st.orders = [];
    }, 'test-sb-setup');

    // برخورد شماره با id متفاوت -> conflict، نه merge
    const colRes = applyExtractedSupabaseCustomers({
      customers: [makeCustomer('cus_sb_new', 3002, SHARED_PHONE, 'مشتری ورودی متفاوت')],
      orders: [],
    });
    assert.equal(colRes.added, 0);
    assert.equal(colRes.updated, 0);
    assert.equal(colRes.conflicts.length, 1);
    assert.equal(colRes.conflicts[0].reason, 'phone_collision');

    // تطبیق با customerIdMap تأییدشده -> idempotent update
    const payload = {
      customers: [makeCustomer('ext_sb_1', 3001, SHARED_PHONE, 'مشتری لوکال', { city: 'شیراز' })],
      orders: [makeOrder('ord_sb_1', 3001, 'cus_sb_1', 3001, SHARED_PHONE, 'مشتری لوکال', 800_000)],
      customerIdMap: { ext_sb_1: 'cus_sb_1' },
    };
    const r1 = applyExtractedSupabaseCustomers(payload);
    assert.equal(r1.updated, 1);
    assert.equal(r1.ordersAdded, 1);
    assert.equal(r1.conflicts.length, 0);

    const r2 = applyExtractedSupabaseCustomers(payload);
    assert.equal(r2.added, 0);
    assert.equal(r2.ordersAdded, 0);
    assert.equal(store.getState().customers.length, 1);
    assert.equal(store.getState().orders.length, 1);
  } finally {
    store.update((st) => {
      st.customers = origCustomers;
      st.orders = origOrders;
    }, 'test-sb-cleanup');
  }
});

test('۹) مبلغ و محاسبات مالی و deriveOrderLines تغییر نمی‌کند', () => {
  const order = makeOrder('ord_amt', 1001, 'cus_amt', 1001, SHARED_PHONE, 'مشتری محاسبه', 3_250_000, {
    lines: [
      { lineId: 'ln_1', name: 'محصول ۱', qty: 2, unitPrice: 1_000_000 },
      { lineId: 'ln_2', name: 'محصول ۲', qty: 1, unitPrice: 1_250_000 },
    ],
  });
  const linesBefore = deriveOrderLines(order);
  const s = {
    customers: [makeCustomer('cus_amt', 1001, SHARED_PHONE, 'مشتری محاسبه')],
    orders: [order],
    calls: [],
    settings: {},
  };
  migrateNumberingState(s);
  const linesAfter = deriveOrderLines(s.orders[0]);
  assert.deepEqual(linesAfter, linesBefore);
  assert.equal(s.orders[0].amount, 3_250_000);
  const profiles = buildAllCustomerProfiles(s);
  const p = profiles.find((x) => x.customerId === 'cus_amt');
  assert.equal(p.grossSales, 3_250_000);
  assert.equal(p.netSales, 3_250_000);
});
