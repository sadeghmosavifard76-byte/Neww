import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
  };
}

import { ROLE_PRESETS } from '../web/src/core/security.js';
import { renderCrmCardsTab } from '../web/src/modules/crm.js';
import { SETTINGS_CATEGORIES, getVisibleSettingsCategories } from '../web/src/modules/settingsHub.js';
import { renderToolsView } from '../web/src/modules/tools.js';
import { renderSectionAlertsHtml } from '../web/src/ui/sectionAlerts.js';
import { renderOperatorCardHtml } from '../web/src/ui/operatorCard.js';
import { renderTelefonchyTabHtml } from '../web/src/modules/crmTelefonchyTab.js';
import {
  FUNNEL_STAGES,
  CHURN_STAGE,
  computeSalesFunnelData,
  renderSalesFunnelTab,
  resetSalesFunnelUi,
} from '../web/src/modules/salesFunnel.js';
import { renderContactsView } from '../web/src/modules/contacts.js';

function createHost() {
  return {
    innerHTML: '',
    textContent: '',
    hidden: false,
    dataset: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
}

function makeCtx(roleKey, overrides = {}) {
  const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.viewer;
  const roleObj = { role: roleKey, isAdmin: roleKey === 'admin', ...preset, ...overrides };
  const state = {
    rev: 1,
    updatedAt: '2026-06-05T10:00:00.000Z',
    settings: { operatorName: 'مدیر', activeRoleKey: roleKey, backendMode: 'local' },
    users: [],
    orders: [],
    customers: [],
    calls: [],
    supportChat: { threads: [] },
    teamChat: { tasks: [], messages: [] },
    auditLog: [],
    templates: [],
    lists: { sellers: ['سارا'], suppliers: [], colors: [], sizes: [] },
  };
  return {
    state,
    store: {
      getRoleState: () => roleObj,
      getState: () => state,
      getPrivateUnlocked: () => true,
      getMetaCounts: () => null,
      listSnapshots: async () => [],
      exportLocalSnapshot: () => JSON.stringify(state),
      getSyncState: () => ({ dirtySections: [], lastSyncAt: null }),
      update: (fn) => fn(state),
      ensureSectionsLoaded: async () => {},
    },
    navigate: () => {},
    actions: {
      openAppearanceModal: () => {},
      openTelefonchySettings: () => {},
      openDataBackupSection: () => {},
      openToolsSection: () => {},
      openOrdersFiltered: () => {},
    },
  };
}

test('Stage 1: Settings page has 6 main tabs, empty prompt initially, and non-admin restriction', async () => {
  assert.deepEqual(
    SETTINGS_CATEGORIES.map((c) => c.id),
    ['admin', 'appearance', 'shop', 'messages', 'connections', 'system']
  );
  assert.deepEqual(
    SETTINGS_CATEGORIES.map((c) => c.label),
    ['مدیریت', 'ظاهر', 'فروشگاه', 'پیام‌ها', 'ارتباطات', 'سیستم']
  );

  // Admin starts with empty prompt before selecting a tab
  const adminHost = createHost();
  await renderToolsView(adminHost, makeCtx('admin'));
  assert.ok(adminHost.innerHTML.includes('لطفاً یک منوی اصلی را انتخاب کنید'));
  assert.ok(adminHost.innerHTML.includes('برای مشاهده تنظیمات بیشتر، از بالا یکی از بخش‌ها را انتخاب نمایید.'));
  assert.equal(adminHost.innerHTML.includes('data-tool-card="perms"'), false);

  // Non-admin only gets appearance + read-only identity
  const opIds = getVisibleSettingsCategories(ROLE_PRESETS.operator).map((c) => c.id);
  assert.deepEqual(opIds, ['appearance']);
  const opHost = createHost();
  await renderToolsView(opHost, makeCtx('operator'));
  assert.ok(opHost.innerHTML.includes('data-tool-card="appearance"'));
  assert.ok(opHost.innerHTML.includes('id="role-readonly-in"'));
  assert.equal(opHost.innerHTML.includes('data-tool-card="carriers"'), false);
  assert.equal(opHost.innerHTML.includes('data-tool-card="perms"'), false);
});

test('Stage 2: Collapsible alerts show top 3 first, simplified operator card, 3-KPI Telefonchy', () => {
  const alertsHtml = renderSectionAlertsHtml(
    [
      { level: 'info', text: 'اطلاعیه عادی' },
      { level: 'bad', text: 'خطای فوری ۱' },
      { level: 'warn', text: 'هشدار ۱' },
      { level: 'bad', text: 'خطای فوری ۲' },
      { level: 'warn', text: 'هشدار ۲' },
    ],
    'هشدار مشتری'
  );
  assert.ok(alertsHtml.includes('۵ هشدار مشتری'));
  assert.ok(alertsHtml.includes('نیازمند بررسی'));
  assert.equal(/<details class="acc-alerts-bar[^>]*\bopen\b/.test(alertsHtml), false);
  assert.ok(alertsHtml.includes('acc-alerts-more'));
  assert.ok(alertsHtml.indexOf('خطای فوری ۱') < alertsHtml.indexOf('acc-alerts-more'));
  assert.ok(alertsHtml.indexOf('اطلاعیه عادی') > alertsHtml.indexOf('acc-alerts-more'));

  const opHtml = renderOperatorCardHtml(
    {
      phone: '09121112233',
      name: 'علی رضایی',
      primaryReason: { label: 'پیگیری', text: 'وعده امروز برای پیگیری سفارش چرمی مشتری قدیمی', tone: 'warn', suggestedTopic: 'پیگیری' },
      reasonKeys: ['promise_today'],
      vias: ['orders'],
      profile: {
        tier: { label: 'وفادار', tone: 'gold' },
        orders: [{ stableCode: 1001, product: 'کفش دربی', status: 'shipped' }],
        callsStats: {},
      },
    },
    { canCreateCall: true, canMessage: true }
  );
  assert.ok(opHtml.includes('op-line-1'));
  assert.ok(opHtml.includes('op-details-acc'));
  assert.equal(/<details class="op-details-acc"[^>]*\bopen\b/.test(opHtml), false);
  assert.ok(opHtml.includes('op-line-3'));
  assert.ok(opHtml.includes('op-card-kebab'));
  assert.ok(opHtml.includes('📞 تماس'));
  assert.ok(opHtml.includes('📝 ثبت گزارش'));
  assert.ok(opHtml.includes('👤 پروفایل'));

  const tfBuilt = renderTelefonchyTabHtml(
    [{ id: 'p1', phone: '09121112233', date: '1405/03/05', direction: 'inbound', missed: true, durationSec: 0 }],
    { calls: [] },
    [],
    { direction: 'all', operator: 'all', search: '', limit: 20 },
    { isAdmin: true, manualCalls: [] }
  );
  assert.ok(tfBuilt.html.includes('tf-kpi-3'));
  assert.ok(tfBuilt.html.includes('ورودی بی‌پاسخ'));
  assert.ok(tfBuilt.html.includes('در انتظار پیگیری'));
  assert.ok(tfBuilt.html.includes('امروز'));
  assert.ok(tfBuilt.html.includes('tf-more-filters'));
  assert.ok(tfBuilt.html.includes('data-tf-dir="inbound"'));

  const opSrc = fs.readFileSync('web/src/ui/operatorCard.js', 'utf8');
  assert.equal(opSrc.includes('Object.entries(PROMISE_TYPES)'), false);
  assert.equal(opSrc.includes('Object.entries(PROMISE_CHANNELS)'), false);
  assert.equal(opSrc.includes('PROMISE_TYPES['), false);
  assert.equal(opSrc.includes('PROMISE_CHANNELS['), false);
});

test('Stage 3: Sales Funnel computes stages, conversion rate, churn side bucket, and respects customers.view', () => {
  resetSalesFunnelUi();
  assert.equal(FUNNEL_STAGES.length, 5);
  assert.equal(CHURN_STAGE.id, 'churn');

  const sampleProfiles = [
    { phone: '09120000001', name: 'سرنخ', orders: [], isBuyer: false, netSales: 0 },
    {
      phone: '09120000002',
      name: 'پیگیری',
      orders: [],
      openPromises: [{ id: 'pr1' }],
      netSales: 0,
    },
    {
      phone: '09120000003',
      name: 'در جریان',
      orders: [{ id: 'o1', status: 'packing' }],
      netSales: 1000000,
    },
    {
      phone: '09120000004',
      name: 'خریدار',
      orders: [{ id: 'o2', status: 'delivered' }],
      successfulCount: 1,
      isBuyer: true,
      netSales: 2000000,
      isChurnRisk: true,
    },
    {
      phone: '09120000005',
      name: 'وفادار',
      orders: [
        { id: 'o3', status: 'delivered' },
        { id: 'o4', status: 'delivered' },
      ],
      successfulCount: 2,
      isBuyer: true,
      netSales: 5000000,
    },
  ];

  const data = computeSalesFunnelData(sampleProfiles);
  assert.equal(data.buckets.lead.length, 1);
  assert.equal(data.buckets.followup.length, 1);
  assert.equal(data.buckets.in_progress.length, 1);
  assert.equal(data.buckets.buyer.length, 1);
  assert.equal(data.buckets.loyal.length, 1);
  assert.equal(data.buckets.churn.length, 1);
  assert.equal(data.conversionRatePct, 40);
  assert.equal(data.sales.loyal, 5000000);

  const built = renderSalesFunnelTab(sampleProfiles, { canCreateCall: true });
  assert.ok(built.html.includes('نرخ تبدیل سرنخ به خریدار'));
  assert.ok(built.html.includes('<svg class="sf-bar-svg"'));
  assert.equal(built.html.includes('style='), false);

  // User with crm.view + crm.create (NO customers.view) sees My Queue with call-only cards and zero profile leaks
  const noCusCtx = makeCtx('operator', {
    isAdmin: false,
    permissions: ['crm.view', 'crm.create'],
  });
  noCusCtx.state.orders = [
    {
      id: 'o9',
      code: 1099,
      customerName: 'مریم آزمون',
      phone: '09129998877',
      product: 'کیف مجلسی',
      amount: 3500000,
      status: 'pending',
      date: '1405/03/01',
      archived: false,
    },
  ];
  noCusCtx.state.calls = [
    { id: 'c9', phone: '09129998877', customerName: 'مریم آزمون', date: '1405/03/02', result: 'عدم پاسخ', topic: 'پیگیری' },
  ];
  const noCusHost = createHost();
  renderContactsView(noCusHost, noCusCtx, { mode: 'crm', initialTab: 'calls' });
  assert.equal(noCusHost.innerHTML.includes('دسترسی به اطلاعات مشتری و تماس محدود است'), false);
  assert.ok(noCusHost.innerHTML.includes('data-ksub="calls"'));
  assert.ok(noCusHost.innerHTML.includes('op-card-callonly'));
  assert.ok(noCusHost.innerHTML.includes('📞 تماس'));
  assert.ok(noCusHost.innerHTML.includes('📝 ثبت گزارش'));
  assert.equal(noCusHost.innerHTML.includes('data-ksub="cards"'), false);
  assert.equal(noCusHost.innerHTML.includes('data-ksub="funnel"'), false);
  assert.equal(noCusHost.innerHTML.includes('data-mob-ksub="funnel"'), false);
  assert.equal(noCusHost.innerHTML.includes('data-open-profile'), false);
  assert.equal(noCusHost.innerHTML.includes('data-ws-nav="customers"'), false);
  assert.equal(noCusHost.innerHTML.includes('تومان'), false);

  // Also verify Stage 1 live-call security guard is present in server/server.mjs
  const srvSrc = fs.readFileSync('server/server.mjs', 'utf8');
  assert.ok(srvSrc.includes("دسترسی تماس زنده برای حساب شما فعال نیست."));
  assert.ok(srvSrc.includes("!canRole(user, 'calls', 'view')"));
  assert.ok(srvSrc.includes("!canRole(user, 'customers', 'view')"));

  // Admin sees 3 primary tabs (صف من | مشتریان | قیف فروش) + بیشتر ▾ and new queue controls
  const adminHost = createHost();
  renderContactsView(adminHost, makeCtx('admin'), { mode: 'crm', initialTab: 'calls' });
  assert.ok(adminHost.innerHTML.includes('data-ksub="calls"'));
  assert.ok(adminHost.innerHTML.includes('data-ksub="cards"'));
  assert.ok(adminHost.innerHTML.includes('data-ksub="funnel"'));
  assert.ok(adminHost.innerHTML.includes('بیشتر ▾'));
  assert.ok(adminHost.innerHTML.includes('data-qfast="urgent"'));
  assert.ok(adminHost.innerHTML.includes('id="crm-queue-search"'));
  assert.ok(adminHost.innerHTML.includes('id="crm-queue-filter-btn"'));

  // Bulk Expand All / Collapse All bar rendered above cards when queue has items
  const withItemsCtx = makeCtx('admin');
  withItemsCtx.state.orders = [
    {
      id: 'o1',
      code: 1001,
      customerName: 'امیرحسین رضایی',
      phone: '09121112233',
      product: 'کفش دربی',
      amount: 2500000,
      status: 'pending',
      date: '1405/03/01',
      archived: false,
    },
  ];
  const withItemsHost = createHost();
  renderContactsView(withItemsHost, withItemsCtx, { mode: 'crm', initialTab: 'calls' });
  assert.ok(withItemsHost.innerHTML.includes('id="crm-queue-expand-all"'));
  assert.ok(withItemsHost.innerHTML.includes('id="crm-queue-collapse-all"'));
  assert.ok(withItemsHost.innerHTML.includes('نمایش جزئیات ▾'));
  assert.ok(withItemsHost.innerHTML.includes('بستن جزئیات ▴'));

  // Customer cards tab also includes bulk expand/collapse bar
  const cusHost = createHost();
  renderContactsView(cusHost, withItemsCtx, { mode: 'customers', initialTab: 'list' });
  assert.ok(cusHost.innerHTML.includes('id="cus-list-expand-all"'));
  assert.ok(cusHost.innerHTML.includes('id="cus-list-collapse-all"'));
  assert.ok(cusHost.innerHTML.includes('op-details-acc'));

  // CRM cards tab hides dead bulk expand/collapse bar when no visible card has expandable details (#9)
  const crmCardsHost = createHost();
  renderContactsView(crmCardsHost, withItemsCtx, { mode: 'crm', initialTab: 'cards' });
  assert.equal(crmCardsHost.innerHTML.includes('id="crm-cards-expand-all"'), false);

  // When a visible CRM card has expandable details (e.g. feedback), bulk expand/collapse bar appears and works
  const detRes = renderCrmCardsTab([
    {
      phone: '09123456789',
      displayPhone: '09123456789',
      code: 1001,
      name: 'مشتری با جزئیات',
      city: 'تهران',
      taste: { favProduct: 'کیف', color: 'مشکی', budget: '۵ میلیون' },
      feedback: 'بسته‌بندی عالی',
      expertNotes: [{ text: 'مشتری ویژه' }],
      note: '',
      hasTaste: true,
      hasNoAnswerNote: false,
      totalRemaining: 0,
      isBuyer: true,
      nextCall: '',
      openReminders: [],
      birthday: { mmdd: '' },
    },
  ]);
  assert.ok(detRes.html.includes('id="crm-cards-expand-all"'));
  assert.ok(detRes.html.includes('id="crm-cards-collapse-all"'));
  assert.ok(detRes.html.includes('crm-filter-panel'));
});

test('CSP hygiene: zero style="" or <style> in modified JS modules', () => {
  const files = [
    'web/src/modules/settingsHub.js',
    'web/src/modules/tools.js',
    'web/src/modules/contacts.js',
    'web/src/modules/salesFunnel.js',
    'web/src/ui/operatorCard.js',
    'web/src/ui/listCards.js',
    'web/src/modules/crm.js',
    'web/src/modules/customers.js',
    'web/src/modules/crmTelefonchyTab.js',
    'web/src/ui/sectionAlerts.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(/\bstyle\s*=\s*["'`]/i.test(src), false, `Inline style="" found in ${f}`);
    assert.equal(/<style\b/i.test(src), false, `<style> tag found in ${f}`);
  }
});
