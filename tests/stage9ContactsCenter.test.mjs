import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
  };
}

import {
  DEFAULT_PROMISE_HOURS,
  crmRepo,
  buildAllCustomerProfiles,
  buildUnifiedContactQueue,
  countTodayOperatorTasks,
  addCustomerPromise,
  completeCustomerPromise,
  snoozeCustomerPromise,
  isPromiseOverdue,
  isPromiseDueToday,
  markQueueCustomerHandled,
  isCustomerHandledToday,
  addDaysToJalali,
} from '../web/src/core/crmEngine.js';
import { toJalaliISO, faNumber } from '../web/src/core/jalali.js';
import { ROLE_PRESETS } from '../web/src/core/security.js';
import { handleQuickCallOutcome, renderOperatorCardHtml, renderOpenPromisesHtml } from '../web/src/ui/operatorCard.js';
import { QUEUE_GROUPS, renderCrmView } from '../web/src/modules/crm.js';
import { renderContactsView } from '../web/src/modules/contacts.js';
import { filterPrivateSnapshotForRole } from '../server/permissions.mjs';

function makeBaseState(today) {
  return {
    rev: 1,
    updatedAt: '2026-06-01T10:00:00.000Z',
    settings: { operatorName: 'اپراتور تست', lapsedBuyerDays: 60 },
    orders: [
      {
        id: 'ord_t1',
        code: 2001,
        stableCode: 2001,
        customerName: 'مشتری آزمایشی یک',
        phone: '09120000001',
        city: 'تهران',
        product: 'کفش دربی',
        amount: 3000000,
        deposit: 1000000,
        paid: 1000000,
        date: addDaysToJalali(today, -8),
        status: 'new',
        archived: false,
      },
      {
        id: 'ord_t2',
        code: 2002,
        stableCode: 2002,
        customerName: 'مشتری آزمایشی دو',
        phone: '09120000002',
        city: 'شیراز',
        product: 'کیف دوشی',
        price: 4500000,
        deposit: 4500000,
        paid: 4500000,
        date: addDaysToJalali(today, -2),
        status: 'new',
        archived: false,
      },
    ],
    customers: [],
    calls: [],
    supportChat: {
      threads: [
        {
          id: 'th_1',
          customerPhone: '09120000001',
          subject: 'سوال درباره سایز',
          resolved: false,
          messages: [
            { id: 'm1', senderRole: 'customer', text: 'کی ارسال میشه؟', at: Date.now() - 10000 },
          ],
        },
      ],
    },
    accounting: null,
  };
}

test('Stage 9.1: Promises lifecycle (24h default, overdue, snooze, complete) and legacy snapshot compatibility', () => {
  globalThis.localStorage.clear();
  const now = Date.now();
  const pr = addCustomerPromise({
    customerId: '09120000001',
    channel: 'phone',
    type: 'callback',
    text: 'تماس برای تایید سایز',
    byUser: 'اپراتور تست',
  });
  assert.ok(pr);
  assert.equal(pr.customerId, '989120000001');
  assert.equal(DEFAULT_PROMISE_HOURS, 24);
  assert.ok(pr.dueAt >= now + 23 * 3600 * 1000);
  assert.equal(isPromiseOverdue(pr, now), false);
  assert.equal(isPromiseDueToday(pr, pr.dueAt), true);

  // Overdue detection
  assert.equal(isPromiseOverdue(pr, pr.dueAt + 60_000), true);

  // Snooze +24h moves dueAt forward
  const oldDue = pr.dueAt;
  assert.equal(snoozeCustomerPromise(pr.id, 24), true);
  const updated = crmRepo.getData().promises.find((p) => p.id === pr.id);
  assert.ok(updated.dueAt >= oldDue + 23 * 3600 * 1000);

  // Complete marks doneAt
  assert.equal(completeCustomerPromise(pr.id, { byUser: 'ادمین' }), true);
  const doneRec = crmRepo.getData().promises.find((p) => p.id === pr.id);
  assert.ok(doneRec.doneAt > 0);
  assert.equal(isPromiseOverdue(doneRec, doneRec.dueAt + 999999), false);

  // Legacy snapshot import without promises/dailyHandled does not crash and resets cleanly
  crmRepo.importSnapshot({ crm: {}, rem: [], cx: {}, om: {}, cd: {}, pbxCalls: [] }, { merge: false });
  assert.deepEqual(crmRepo.getData().promises, []);
  assert.deepEqual(crmRepo.getData().dailyHandled, {});
});

test('Stage 9.2: Unified contact queue deduplicates by phone, merges reasons/via telefonchy, and excludes telefonchy_in from QUEUE_GROUPS', () => {
  globalThis.localStorage.clear();
  const today = toJalaliISO();
  const now = Date.now();
  const state = makeBaseState(today);

  crmRepo.importSnapshot(
    {
      crm: {},
      rem: [
        { id: 'r1', phone: '09120000001', date: today, text: 'پیگیری سایز', done: false },
      ],
      cx: {},
      om: {},
      cd: {
        '989120000001': { feedback: 'رنگ عسلی بیشتر تولید کنید' },
      },
      pbxCalls: [
        {
          id: 'pbx_1',
          phone: '09120000001',
          date: today,
          time: '09:30',
          direction: 'inbound',
          missed: true,
          via: 'telefonchy',
        },
        {
          id: 'pbx_2',
          phone: '09120000003',
          date: today,
          time: '10:15',
          direction: 'inbound',
          missed: true,
          via: 'telefonchy',
        },
      ],
      promises: [
        {
          id: 'prm_overdue',
          customerId: '989120000001',
          channel: 'phone',
          type: 'callback',
          text: 'ارسال عکس کیف',
          createdAt: now - 48 * 3600 * 1000,
          dueAt: now - 3600 * 1000, // 1h overdue
        },
      ],
      dailyHandled: {},
    },
    { merge: false }
  );

  // Check QUEUE_GROUPS has 3 groups and no telefonchy_in bucket
  assert.equal(QUEUE_GROUPS.length, 3);
  const allBucketKeys = QUEUE_GROUPS.flatMap((g) => g.buckets.map((b) => b.key));
  assert.equal(allBucketKeys.includes('telefonchy_in'), false);

  const profiles = buildAllCustomerProfiles(state);
  const unified = buildUnifiedContactQueue(profiles, state, { todayIso: today, nowMs: now });

  // 09120000001 had promise + unanswered support msg + reminder + missed PBX + unshipped + balance + feedback -> MUST appear ONLY ONCE!
  const hits001 = unified.items.filter((x) => x.phone === '989120000001');
  assert.equal(hits001.length, 1);
  const row001 = hits001[0];
  assert.equal(row001.hasOverduePromise, true);
  assert.equal(row001.primaryReason.key, 'promise_overdue');
  assert.ok(row001.vias.includes('telefonchy'));
  assert.ok(row001.vias.includes('support_chat'));
  assert.ok(row001.vias.includes('orders'));
  assert.equal(unified.items[0].phone, '989120000001');

  // Unknown missed PBX caller 09120000003 also appears once with telefonchy via badge
  const row003 = unified.items.find((x) => x.phone === '989120000003');
  assert.ok(row003);
  assert.ok(row003.vias.includes('telefonchy'));

  // Card HTML includes overdue class & via-telefonchy badge & no inline style=
  const cardHtml = renderOperatorCardHtml(row001, { nowMs: now });
  assert.ok(cardHtml.includes('is-overdue-card'));
  assert.ok(cardHtml.includes('via-telefonchy'));
  assert.ok(cardHtml.includes('promise-overdue'));
  assert.equal(/style\s*=/i.test(cardHtml), false);

  const promHtml = renderOpenPromisesHtml(row001.profile.openPromises, { nowMs: now });
  assert.ok(promHtml.includes('promise-overdue'));
  assert.equal(/style\s*=/i.test(promHtml), false);
});

test('Stage 9.3: handleQuickCallOutcome marks handled, clears today queue row, and countTodayOperatorTasks formats 99+ only above 99', () => {
  globalThis.localStorage.clear();
  const today = toJalaliISO();
  const state = makeBaseState(today);
  crmRepo.importSnapshot(
    {
      crm: {},
      rem: [{ id: 'r_q', phone: '09120000001', date: today, text: 'تماس پیگیری', done: false }],
      cx: {},
      om: {},
      cd: {},
      pbxCalls: [],
      promises: [],
      dailyHandled: {},
    },
    { merge: false }
  );

  // Add quick promise on 09120000001
  addCustomerPromise({ customerId: '09120000001', text: 'ارسال بارکد' });

  const mockCtx = {
    store: {
      getState: () => state,
      update: (mutator) => {
        mutator(state);
      },
    },
  };

  let doneCallback = null;
  const ok = handleQuickCallOutcome(mockCtx, {
    phone: '09120000001',
    name: 'مشتری آزمایشی یک',
    outcome: 'answered',
    onDone: (res) => {
      doneCallback = res;
    },
  });
  assert.equal(ok, true);
  assert.equal(doneCallback?.outcome, 'answered');
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].result, 'پاسخ داده شد');
  assert.ok(isCustomerHandledToday('989120000001'));

  // Recompute unified queue with handled timestamp intact -> customer 09120000001 removed from today's queue (support message ts < handled.at)
  const profilesAfter = buildAllCustomerProfiles(state);
  const unifiedAfter = buildUnifiedContactQueue(profilesAfter, state, { todayIso: today, nowMs: Date.now() + 50 });
  assert.equal(unifiedAfter.items.some((x) => x.phone === '989120000001'), false);

  // Badge formatting boundary: 99 stays ۹۹, 100 becomes ۹۹+
  crmRepo.importSnapshot({ crm: {}, rem: [], cx: {}, om: {}, cd: {}, pbxCalls: [], promises: [], dailyHandled: {} }, { merge: false });
  const bigRem99 = [];
  for (let i = 1; i <= 99; i += 1) {
    const suffix = String(i).padStart(7, '0');
    bigRem99.push({ id: `r_${i}`, phone: `0912${suffix}`, date: today, text: 'تست', done: false });
  }
  crmRepo.mutate((d) => {
    d.rem = bigRem99;
  });
  const sEmpty = { rev: 2, updatedAt: 'x', settings: {}, orders: [], customers: [], calls: [] };
  const p99 = buildAllCustomerProfiles(sEmpty);
  const t99 = countTodayOperatorTasks(p99, sEmpty, { todayIso: today });
  assert.equal(t99.count, 99);
  assert.equal(t99.badgeText, faNumber(99));

  crmRepo.mutate((d) => {
    d.rem.push({ id: 'r_100', phone: '09129999999', date: today, text: 'صد', done: false });
  });
  const p100 = buildAllCustomerProfiles(sEmpty);
  const t100 = countTodayOperatorTasks(p100, sEmpty, { todayIso: today });
  assert.equal(t100.count, 100);
  assert.equal(t100.badgeText, '۹۹+');

  // Direct markQueueCustomerHandled also marks customer handled
  assert.equal(markQueueCustomerHandled('09120000002', { outcome: 'failed', todayIso: today }), true);
  assert.equal(isCustomerHandledToday('989120000002', crmRepo.getData(), today)?.outcome, 'failed');
});

test('Stage 9.4: RBAC protects promises & queue for packer, viewer, and accountant', () => {
  const mkCtx = (roleId) => ({
    store: {
      getRoleState: () => ROLE_PRESETS[roleId] || ROLE_PRESETS.viewer,
      getState: () => makeBaseState(toJalaliISO()),
      getPrivateUnlocked: () => true,
      update: () => {},
    },
    navigate: () => {},
    actions: {},
  });

  // 1. Viewer & Packer blocked on contacts/crm views
  for (const rId of ['viewer', 'packer']) {
    const mockRoot = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    renderContactsView(mockRoot, mkCtx(rId), { mode: 'crm' });
    assert.ok(mockRoot.innerHTML.includes('محدود است'), `${rId} must be blocked on contacts center`);
  }

  // 2. Accountant blocked on crm.js queue, allowed read-only customers view in contacts.js without queue or calls
  const accCrmRoot = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderCrmView(accCrmRoot, mkCtx('accountant'));
  assert.ok(accCrmRoot.innerHTML.includes('محدود است'));

  const accCusRoot = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderContactsView(accCusRoot, mkCtx('accountant'), { mode: 'customers' });
  assert.equal(accCusRoot.innerHTML.includes('محدود است'), false);
  assert.equal(accCusRoot.innerHTML.includes('صف من'), false);
  assert.equal(accCusRoot.innerHTML.includes('تلفنچی'), false);

  // 3. Server filter strips promises for accountant
  const filteredAcc = filterPrivateSnapshotForRole(
    {
      crmData: { pbxCalls: [{ id: 'p1' }], promises: [{ id: 'prm_1' }], cx: { a: {} } },
      calls: [{ id: 'c1' }],
    },
    'accountant'
  );
  assert.equal(filteredAcc.crmData.pbxCalls, undefined);
  assert.equal(filteredAcc.crmData.promises, undefined);
  assert.equal(filteredAcc.calls, undefined);
  assert.ok(filteredAcc.crmData.cx);
});
