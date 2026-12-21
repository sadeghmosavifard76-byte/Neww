import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Mock localStorage for Node environment
const mem = new Map();
if (!globalThis.localStorage) {
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(String(k), String(v)),
    removeItem: (k) => mem.delete(String(k)),
    clear: () => mem.clear(),
  };
}

import { contactActionsHtml, buildContactMenuHtml } from '../web/src/ui/contactActions.js';
import { BOTTOM_NAV_SLOTS } from '../web/src/core/navMap.js';
import {
  TODAY_REASON_OPTIONS,
  DEFAULT_TODAY_REASON_KEYS,
  getTodayReasonSettings,
  saveTodayReasonSettings,
  resetTodayReasonSettings,
  buildUnifiedContactQueue,
} from '../web/src/core/crmEngine.js';
import { loadCrmPinnedTabs, saveCrmPinnedTabs } from '../web/src/modules/contacts.js';
import { UNIFIED_SEARCH_FILTERS, runUnifiedSearch, renderUnifiedSearchResultsHtml } from '../web/src/ui/globalSearch.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('Stage 2 (#1 & #10): unified neutral contact menu includes call, SMS, WhatsApp, Bale, copy without default highlight', () => {
  const trigger = contactActionsHtml({ phone: '09123334455', name: 'علی رضایی', address: 'تهران، ولیعصر' });
  assert.ok(trigger.includes('data-contact-menu="1"'));
  assert.ok(trigger.includes('ارتباط'));
  assert.equal(trigger.includes('wa.me'), false, 'trigger button must not hardcode WhatsApp');
  assert.equal(trigger.includes('btn-primary'), false, 'trigger button must stay neutral');

  const compactTrigger = contactActionsHtml({ phone: '09123334455', name: 'علی', compact: true });
  assert.ok(compactTrigger.includes('cm-trigger-compact'));
  assert.ok(compactTrigger.includes('data-contact-menu="1"'));

  const menu = buildContactMenuHtml({ phone: '09123334455', name: 'علی رضایی', address: 'تهران، ولیعصر' });
  assert.ok(menu.includes('tel:09123334455'));
  assert.ok(menu.includes('sms:'));
  assert.ok(menu.includes('wa.me'));
  assert.ok(menu.includes('web.bale.ai'));
  assert.ok(menu.includes('data-bale-phone="09123334455"'));
  assert.ok(menu.includes('data-copy="09123334455"'));
  assert.ok(menu.includes('data-copy="تهران، ولیعصر"'));
  assert.equal(menu.includes('btn-primary'), false, 'no contact option should be visually highlighted as default');

  // Masked phone/address returns empty
  assert.equal(contactActionsHtml({ phone: '***', address: '***' }), '');
  assert.equal(buildContactMenuHtml({ phone: '***', address: '***' }), '');

  // Profile modal merges manual calls + pbxCalls and removes primaryCall
  const profSrc = fs.readFileSync('web/src/modules/customerProfileModal.js', 'utf8');
  assert.ok(profSrc.includes('p.pbxCalls'), 'profile modal must include PBX calls in combined call stats');
  assert.equal(profSrc.includes('primaryCall: true'), false, 'profile modal must not highlight primary call/whatsapp button');

  // Operator card does not duplicate standalone copy button above contact menu
  const cardSrc = fs.readFileSync('web/src/ui/operatorCard.js', 'utf8');
  assert.equal(cardSrc.includes('کپی شماره ('), false, 'operator card kebab must rely on unified contact menu without duplicate copy row');
});

test('Stage 2 (#5): bottom nav CRM label renamed to CRM and pinned tabs persist per account', () => {
  const crmSlot = BOTTOM_NAV_SLOTS.find((s) => s.id === 'crm');
  assert.ok(crmSlot);
  assert.equal(crmSlot.label, 'CRM');

  globalThis.localStorage.clear();
  const stateA = { settings: { operatorName: 'مدیر' } };
  const stateB = { settings: { operatorName: 'بهار' } };

  saveCrmPinnedTabs(['notes', 'pbx'], stateA);
  saveCrmPinnedTabs(['club'], stateB);

  assert.deepEqual(loadCrmPinnedTabs(stateA), ['notes', 'pbx']);
  assert.deepEqual(loadCrmPinnedTabs(stateB), ['club']);

  const contactsSrc = fs.readFileSync('web/src/modules/contacts.js', 'utf8');
  assert.ok(contactsSrc.includes('crm-tabs-scroll'), 'CRM tabs row must support smooth horizontal scroll');
});

test('Stage 2 (#7): sticky calls summary and configurable today call reasons update queue immediately', () => {
  globalThis.localStorage.clear();
  assert.ok(TODAY_REASON_OPTIONS.length > 0);
  assert.deepEqual(getTodayReasonSettings(), [...DEFAULT_TODAY_REASON_KEYS]);

  // Verify toggling a reason updates hasTodayTask immediately
  const todayIso = toJalaliISO();
  const sampleProfiles = [
    {
      phone: '09120001122',
      displayPhone: '09120001122',
      name: 'مشتری آزمایشی',
      daysToBirthday: null,
      orders: [],
      calls: [],
      pbxCalls: [],
      messages: [],
      openReminders: [{ id: 'r1', date: todayIso, text: 'تماس مجدد', done: false }],
      openPromises: [],
      isBuyer: false,
      hasQuestionnaire: false,
      hasReferral: false,
      taste: {},
    },
  ];
  const opts = { todayIso, crmData: { dailyHandled: {}, pbxCalls: [] } };

  const qDefault = buildUnifiedContactQueue(sampleProfiles, {}, opts);
  assert.ok(qDefault.items.length >= 1, 'queue should include reminder item');
  const rowDefault = qDefault.items.find((r) => String(r.phone).endsWith('9120001122'));
  assert.ok(rowDefault);
  assert.equal(rowDefault.hasTodayTask, true);
  assert.equal(qDefault.todayTaskCount, 1);

  // Turn off reminder reason
  const withoutReminder = DEFAULT_TODAY_REASON_KEYS.filter((k) => k !== 'reminder');
  saveTodayReasonSettings(withoutReminder);
  assert.equal(getTodayReasonSettings().includes('reminder'), false);

  const qOff = buildUnifiedContactQueue(sampleProfiles, {}, opts);
  const rowOff = qOff.items.find((r) => String(r.phone).endsWith('9120001122'));
  assert.ok(rowOff);
  assert.equal(rowOff.hasTodayTask, false, 'disabling reminder reason must remove item from today list immediately');
  assert.equal(qOff.todayTaskCount, 0);

  // Reset restores default
  resetTodayReasonSettings();
  assert.deepEqual(getTodayReasonSettings(), [...DEFAULT_TODAY_REASON_KEYS]);

  const contactsSrc = fs.readFileSync('web/src/modules/contacts.js', 'utf8');
  assert.ok(contactsSrc.includes('crm-sticky-calls-head'), 'sticky calls summary header must exist');
  assert.ok(contactsSrc.includes('crm-today-cfg-box'), 'admin-only today reason config panel must exist');
});

test('Stage 2 (#11): unified global search covers sections, customers, orders, calls, and notes with RBAC', () => {
  assert.deepEqual(
    UNIFIED_SEARCH_FILTERS.map((f) => f.key),
    ['all', 'customer', 'order', 'parcel', 'call', 'note', 'section']
  );

  const sampleState = {
    customers: [{ id: 'c1', name: 'زهرا محمدی', phone: '09125556677', city: 'تبریز', note: 'مشتری وفادار پوتین' }],
    orders: [{ id: 'o1', oc: 1055, customerName: 'زهرا محمدی', phone: '09125556677', product: 'بوت مشکی', amount: 4500000, barcode: '245566778899', note: 'ارسال با تیپاکس' }],
    calls: [{ id: 'k1', customerName: 'زهرا محمدی', phone: '09125556677', topic: 'پیگیری سایز', result: 'پاسخ داد', note: 'خواهان تعویض سایز ۴۰' }],
  };

  // Admin sees everything
  const adminRes = runUnifiedSearch('زهرا', { state: sampleState, role: { isAdmin: true, permissions: ['*'] } });
  const adminTypes = new Set(adminRes.map((r) => r.type));
  assert.ok(adminTypes.has('customer'));
  assert.ok(adminTypes.has('order'));
  assert.ok(adminTypes.has('call'));
  assert.ok(adminRes.every((r) => Boolean(r.reason)), 'every result must expose match reason');

  // Filter chips restrict type cleanly
  const onlyOrders = runUnifiedSearch('زهرا', { state: sampleState, role: { isAdmin: true, permissions: ['*'] } }, { filter: 'order' });
  assert.ok(onlyOrders.length >= 1);
  assert.ok(onlyOrders.every((r) => r.type === 'order'));

  // Note search finds order/customer/call notes
  const noteRes = runUnifiedSearch('تیپاکس', { state: sampleState, role: { isAdmin: true, permissions: ['*'] } }, { filter: 'note' });
  assert.equal(noteRes.length, 1);
  assert.equal(noteRes[0].type, 'note');
  assert.equal(noteRes[0].reason, 'متن یادداشت');

  // RBAC: viewer with only orders.view must NOT see customers or calls
  const viewerRes = runUnifiedSearch('زهرا', { state: sampleState, role: { isAdmin: false, permissions: ['orders.view'] } });
  const viewerTypes = new Set(viewerRes.map((r) => r.type));
  assert.equal(viewerTypes.has('customer'), false);
  assert.equal(viewerTypes.has('call'), false);
  assert.ok(viewerTypes.has('order'));

  // HTML rendering includes type badges and match reason
  const html = renderUnifiedSearchResultsHtml(adminRes);
  assert.ok(html.includes('gs-type-badge'));
  assert.ok(html.includes('gs-match-reason'));

  // Home page wires search bar into unified search
  const todaySrc = fs.readFileSync('web/src/modules/today.js', 'utf8');
  assert.ok(todaySrc.includes('today-gs-chips'), 'home search bar must include filter chips');
  assert.ok(todaySrc.includes('globalSearch.js'), 'home search bar must reuse globalSearch module');
});

test('Stage 2 CSP hygiene: touched Stage 2 JS modules avoid inline style attributes and <style> tags', () => {
  const files = [
    'web/src/ui/contactActions.js',
    'web/src/ui/globalSearch.js',
    'web/src/modules/contacts.js',
    'web/src/modules/customerProfileModal.js',
    'web/src/modules/today.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(/\bstyle\s*=\s*["'`]/.test(src), false, `${f} must not contain inline style=`);
    assert.equal(/<style[\s>]/i.test(src), false, `${f} must not inject <style> tags`);
  }
});
