import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Mock localStorage for Node
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
};

const { toJalaliISO } = await import('../web/src/core/jalali.js');
const {
  crmRepo,
  buildAllCustomerProfiles,
  buildUnifiedContactQueue,
  handleQuickCallOutcome: _unused,
  sanitizeCallOrderConfig,
  DEFAULT_CALL_ORDER_CONFIG,
  jalaliDateTimeToTimestamp,
  describeCallOrderSummary,
  resetTodayReasonSettings,
} = await import('../web/src/core/crmEngine.js');
const { handleQuickCallOutcome, renderOperatorCardHtml } = await import('../web/src/ui/operatorCard.js');
const { computeTelefonchySummary } = await import('../web/src/modules/crmTelefonchyTab.js');
const { canEditCallOrder } = await import('../web/src/ui/callOrderModal.js');

function resetCrm(snapshot = {}) {
  globalThis.localStorage.clear();
  resetTodayReasonSettings();
  crmRepo.importSnapshot(
    {
      crm: {},
      rem: [],
      cx: {},
      om: {},
      cd: {},
      pbxCalls: [],
      promises: [],
      dailyHandled: {},
      ...snapshot,
    },
    { merge: false }
  );
}

test('CallOrder 1: missed inbound calls 15:18, 10:04, 12:10 sort oldest first (10:04, 12:10, 15:18)', () => {
  const today = toJalaliISO();
  resetCrm({
    pbxCalls: [
      { id: 'c1', phone: '09121110015', date: today, time: '15:18', direction: 'inbound', missed: true, via: 'telefonchy' },
      { id: 'c2', phone: '09121110010', date: today, time: '10:04', direction: 'inbound', missed: true, via: 'telefonchy' },
      { id: 'c3', phone: '09121110012', date: today, time: '12:10', direction: 'inbound', missed: true, via: 'telefonchy' },
    ],
  });
  const state = { rev: 1, settings: {}, orders: [], customers: [], calls: [] };
  const profiles = buildAllCustomerProfiles(state);
  const unified = buildUnifiedContactQueue(profiles, state, { todayIso: today });

  const missedOrder = unified.items.map((x) => x.phone);
  assert.deepEqual(missedOrder, ['989121110010', '989121110012', '989121110015']);

  // Telefonchy unfollowedMissed & missed filter obey the same oldest-first order
  const tf = computeTelefonchySummary(crmRepo.getData().pbxCalls, {
    directionFilter: 'missed',
    profiles,
    manualCalls: [],
  });
  assert.deepEqual(
    tf.unfollowedMissed.map((c) => c.time),
    ['10:04', '12:10', '15:18']
  );
  assert.deepEqual(
    tf.items.map((c) => c.time),
    ['10:04', '12:10', '15:18']
  );
});

test('CallOrder 2: overdue promise > unanswered message > today promise/reminder > missed call', () => {
  const today = toJalaliISO();
  const now = Date.now();
  resetCrm({
    promises: [
      { id: 'p_over', customerId: '09120000001', text: 'وعده عقب افتاده', dueAt: now - 3600_000, createdAt: now - 7200_000 },
      { id: 'p_tod', customerId: '09120000003', text: 'وعده امروز', dueAt: now + 5_000, createdAt: now - 1000 },
    ],
    pbxCalls: [
      { id: 'm1', phone: '09120000004', date: today, time: '09:00', direction: 'inbound', missed: true, via: 'telefonchy' },
    ],
  });
  const state = {
    rev: 1,
    settings: {},
    orders: [],
    customers: [
      { phone: '09120000001', name: 'وعده عقب' },
      { phone: '09120000002', name: 'پیام بی جواب' },
      { phone: '09120000003', name: 'وعده امروز' },
      { phone: '09120000004', name: 'تماس بی پاسخ' },
    ],
    calls: [],
    supportChat: {
      threads: [
        {
          id: 'th1',
          customerPhone: '09120000002',
          resolved: false,
          messages: [{ senderRole: 'customer', text: 'سلام پیگیری سفارش', at: now - 1800_000 }],
        },
      ],
    },
  };
  const profiles = buildAllCustomerProfiles(state);
  const unified = buildUnifiedContactQueue(profiles, state, { todayIso: today, nowMs: now });
  assert.deepEqual(
    unified.items.map((x) => x.phone),
    ['989120000001', '989120000002', '989120000003', '989120000004']
  );
});

test('CallOrder 3: same timestamp breaks tie by higher customer tier first, then netSales', () => {
  const today = toJalaliISO();
  resetCrm({
    pbxCalls: [
      { id: 't1', phone: '09122220001', date: today, time: '11:00', direction: 'inbound', missed: true },
      { id: 't2', phone: '09122220002', date: today, time: '11:00', direction: 'inbound', missed: true },
      { id: 't3', phone: '09122220003', date: today, time: '11:00', direction: 'inbound', missed: true },
    ],
  });
  // Gold (>100 pts), VIP (25-49 pts), None (0 pts)
  const makeOrders = (phone, count, amountEach) =>
    Array.from({ length: count }, (_, i) => ({
      id: `o_${phone}_${i}`,
      phone,
      customerName: `M_${phone}`,
      date: today,
      product: 'کیف',
      amount: amountEach,
      price: amountEach,
      paid: amountEach,
      status: 'delivered',
      archived: false,
    }));
  const state = {
    rev: 13,
    settings: {},
    customers: [
      { phone: '09122220001', name: 'مشتری عادی' },
      { phone: '09122220002', name: 'مشتری طلایی' },
      { phone: '09122220003', name: 'مشتری ویژه' },
    ],
    orders: [
      ...makeOrders('09122220002', 2, 100_000_000), // Gold (210 pts)
      ...makeOrders('09122220003', 2, 10_000_000), // VIP (30 pts)
    ],
    calls: [],
  };
  const profiles = buildAllCustomerProfiles(state);
  const unified = buildUnifiedContactQueue(profiles, state, { todayIso: today });
  assert.deepEqual(
    unified.items.map((x) => x.phone),
    ['989122220002', '989122220003', '989122220001']
  );
});

test('CallOrder 4 & 5: multi-reason dedup appears once; reporting #1 promotes #2 to #1', () => {
  const today = toJalaliISO();
  const now = Date.now();
  resetCrm({
    promises: [
      { id: 'p1', customerId: '09123330001', text: 'پیگیری فوری', dueAt: now - 5000_000, createdAt: now - 9000_000 },
    ],
    rem: [
      { id: 'r1', phone: '09123330001', date: today, text: 'یادآوری تکراری', done: false },
    ],
    pbxCalls: [
      { id: 'b1', phone: '09123330001', date: today, time: '09:00', direction: 'inbound', missed: true },
      { id: 'b2', phone: '09123330002', date: today, time: '10:00', direction: 'inbound', missed: true },
    ],
  });
  const state = {
    rev: 14,
    settings: {},
    orders: [],
    customers: [
      { phone: '09123330001', name: 'نفر اول' },
      { phone: '09123330002', name: 'نفر دوم' },
    ],
    calls: [],
  };
  const q1 = buildUnifiedContactQueue(buildAllCustomerProfiles(state), state, { todayIso: today, nowMs: now });
  assert.equal(q1.items.filter((x) => x.phone === '989123330001').length, 1);
  assert.equal(q1.items[0].phone, '989123330001');
  assert.equal(q1.items[0].orderCategoryKey, 'promise_overdue');

  // Card #1 markup includes turn badge and gold next-turn tag
  const card1 = renderOperatorCardHtml(q1.items[0], { turnNumber: 1, isNext: true, nowMs: now });
  assert.ok(card1.includes('is-next-turn'));
  assert.ok(card1.includes('op-turn-badge'));
  assert.ok(card1.includes('بعدی'));

  const mockCtx = { store: { getState: () => state, update: (fn) => fn(state) } };
  handleQuickCallOutcome(mockCtx, { phone: '09123330001', name: 'نفر اول', outcome: 'answered' });

  const q2 = buildUnifiedContactQueue(buildAllCustomerProfiles({ ...state, rev: 15 }), { ...state, rev: 15 }, { todayIso: today, nowMs: now + 50 });
  assert.equal(q2.items[0].phone, '989123330002');
});

test('CallOrder 6, 6b & 7: config reorder/toggle/corrupt fallback, permission gate, and unchanged todayTaskCount', () => {
  const today = toJalaliISO();
  resetCrm({
    pbxCalls: [
      { id: 'x1', phone: '09124440001', date: today, time: '10:00', direction: 'inbound', missed: true },
      { id: 'x2', phone: '09124440002', date: today, time: '12:00', direction: 'inbound', missed: true },
    ],
    rem: [
      { id: 'xr1', phone: '09124440003', date: today, text: 'یادآوری', done: false },
    ],
  });
  const state = {
    rev: 16,
    settings: {},
    orders: [],
    customers: [
      { phone: '09124440001', name: 'الف' },
      { phone: '09124440002', name: 'ب' },
      { phone: '09124440003', name: 'ج' },
    ],
    calls: [],
  };
  const profiles = buildAllCustomerProfiles(state);
  const qDefault = buildUnifiedContactQueue(profiles, state, { todayIso: today });
  const baseTodayCount = qDefault.todayTaskCount;

  // Move pbx_missed above reminder, newest first
  const customCfg = {
    version: 1,
    categories: [
      { key: 'pbx_missed', enabled: true, sort: 'newest' },
      { key: 'reminder', enabled: false, sort: 'oldest' },
      { key: 'unknown_fake_key', enabled: true, sort: 'invalid' },
    ],
    tieBreak: ['spent', 'bad_tie'],
  };
  const qCustom = buildUnifiedContactQueue(profiles, { ...state, settings: { callOrder: customCfg } }, { todayIso: today });
  assert.equal(qCustom.items[0].phone, '989124440002'); // 12:00 first
  assert.equal(qCustom.items[1].phone, '989124440001'); // 10:00 second
  assert.equal(qCustom.items[2].orderDisabled, true); // reminder moved to secondary list, not deleted
  assert.equal(qCustom.todayTaskCount, baseTodayCount); // todayTaskCount UNCHANGED!

  // Corrupt config falls back cleanly to default
  const corrupt = sanitizeCallOrderConfig('not-an-object');
  assert.deepEqual(
    corrupt.categories.map((c) => c.key),
    DEFAULT_CALL_ORDER_CONFIG.categories.map((c) => c.key)
  );
  assert.ok(describeCallOrderSummary(corrupt).includes('به ترتیب:'));

  // Empty Jalali timestamp -> 0 (goes to end)
  assert.equal(jalaliDateTimeToTimestamp('', ''), 0);
  assert.ok(jalaliDateTimeToTimestamp(today, '10:04') < jalaliDateTimeToTimestamp(today, '15:18'));

  // Permission gate
  assert.equal(canEditCallOrder({ isAdmin: true, permissions: [] }), true);
  assert.equal(canEditCallOrder({ isAdmin: false, permissions: ['crm.view_all'] }), true);
  assert.equal(canEditCallOrder({ isAdmin: false, permissions: ['crm.view'] }), false);
});

test('CallOrder UI modules have zero inline styles or <style> tags (CSP)', () => {
  for (const rel of [
    'web/src/ui/callOrderModal.js',
    'web/src/ui/operatorCard.js',
    'web/src/modules/contacts.js',
    'web/src/modules/crmTelefonchyTab.js',
  ]) {
    const src = fs.readFileSync(rel, 'utf8');
    assert.equal(/style\s*=/i.test(src), false, `inline style found in ${rel}`);
    assert.equal(/<style\b/i.test(src), false, `<style> tag found in ${rel}`);
  }
});
