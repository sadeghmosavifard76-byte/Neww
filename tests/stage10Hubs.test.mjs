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

import { ROLE_PRESETS } from '../web/src/core/security.js';
import { ordersMetaRepo } from '../web/src/core/ordersEngine.js';
import { crmRepo } from '../web/src/core/crmEngine.js';
import { accRepo, getAccountingContextHelpers, getCachedAccountingBundle } from '../web/src/core/accountingEngine.js';
import { faNumber, formatToman } from '../web/src/core/jalali.js';
import { mountChatHubInto, CHAT_HUB_TABS, getChatHubCounts } from '../web/src/modules/chatHub.js';
import { SETTINGS_CATEGORIES, getVisibleSettingsCategories } from '../web/src/modules/settingsHub.js';
import { renderToolsView } from '../web/src/modules/tools.js';
import { renderDataBackupView } from '../web/src/modules/dataBackup.js';
import {
  computeAnalyticsSummary,
  computeAnalyticsPbxSummary,
  setAnalyticsHubModule,
  renderAnalyticsView,
  clearAnalyticsCache,
} from '../web/src/modules/analytics.js';
import * as analyticsHubMod from '../web/src/modules/analyticsHub.js';

function createHostNode() {
  const listeners = new Map();
  const node = {
    innerHTML: '',
    textContent: '',
    hidden: false,
    dataset: {},
    querySelector(sel) {
      if (sel === '#chathub-body') return createHostNode();
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
  };
  return node;
}

function makeRichState(operatorName = 'سارا') {
  return {
    rev: 12,
    updatedAt: '2026-06-05T10:00:00.000Z',
    settings: {
      operatorName,
      activeRoleKey: 'admin',
      backendMode: 'local',
    },
    users: [
      { id: 'u1', name: 'سارا', role: 'operator', active: true },
      { id: 'u2', name: 'رضا', role: 'operator', active: true },
    ],
    orders: [
      {
        id: 'o1',
        code: 5001,
        customerName: 'علی مرادی',
        phone: '09121112233',
        city: 'تهران',
        product: 'کفش دربی',
        color: 'مشکی',
        size: '42',
        seller: 'سارا',
        amount: 4000000,
        buyPrice: 2200000,
        deposit: 4000000,
        paid: 4000000,
        date: '1405/03/05',
        status: 'sent',
        archived: false,
      },
      {
        id: 'o2',
        code: 5002,
        customerName: 'مریم حسینی',
        phone: '09124445566',
        city: 'اصفهان',
        product: 'کیف چرم',
        color: 'عسلی',
        size: 'تک سایز',
        seller: 'رضا',
        amount: 6000000,
        buyPrice: 3100000,
        deposit: 2000000,
        paid: 2000000,
        date: '1405/03/06',
        status: 'packing',
        archived: false,
      },
    ],
    customers: [],
    calls: [{ id: 'c1', phone: '09121112233', date: '1405/03/05', result: 'پاسخ داده شد', operator: 'سارا' }],
    supportChat: {
      threads: [{ id: 'th1', resolved: false, customerPhone: '09121112233', messages: [] }],
    },
    teamChat: {
      tasks: [{ id: 'tk1', done: false, text: 'بررسی مرسوله' }],
      messages: [],
    },
    auditLog: [],
    templates: [],
    lists: { sellers: ['سارا', 'رضا'], suppliers: [], colors: ['مشکی', 'عسلی'], sizes: ['42'] },
    accounting: null,
  };
}

function makeCtx(roleId, state) {
  const preset = ROLE_PRESETS[roleId] || (roleId === 'staff' ? ROLE_PRESETS.operator : ROLE_PRESETS.viewer);
  const roleObj = { role: roleId, isAdmin: roleId === 'admin', ...preset };
  return {
    store: {
      getRoleState: () => roleObj,
      getState: () => state,
      getPrivateUnlocked: () => true,
      getMetaCounts: () => null,
      listSnapshots: async () => [],
      exportLocalSnapshot: () => JSON.stringify(state),
      getSyncState: () => ({ dirtySections: [], lastSyncAt: null }),
      update: (mutator) => mutator(state),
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

test('Stage 10.1: Chat Hub enforces RBAC and mounts unified 2-tab support + team shell', async () => {
  assert.deepEqual(
    CHAT_HUB_TABS.map((t) => t.id),
    ['support', 'team']
  );

  const state = makeRichState();
  assert.deepEqual(getChatHubCounts(state), { openSupport: 1, openTasks: 1, totalOpen: 2 });

  // Viewer lacks chat.use -> must be blocked
  const blockedHost = createHostNode();
  await mountChatHubInto(blockedHost, makeCtx('viewer', state), {
    deps: {
      supportChat: { mountSupportChatInto: () => () => {} },
      teamChat: { mountTeamChatInto: () => () => {} },
    },
  });
  assert.ok(blockedHost.innerHTML.includes('محدود است'));

  // Operator has chat.use -> mounts unified shell with both tabs & counters
  let mountedSup = 0;
  let mountedTeam = 0;
  const host = createHostNode();
  await mountChatHubInto(host, makeCtx('operator', state), {
    initialTab: 'support',
    deps: {
      supportChat: {
        mountSupportChatInto: () => {
          mountedSup += 1;
          return () => {};
        },
      },
      teamChat: {
        mountTeamChatInto: () => {
          mountedTeam += 1;
          return () => {};
        },
      },
    },
  });
  assert.ok(host.innerHTML.includes('data-chathub="1"'));
  assert.ok(host.innerHTML.includes('data-chathub-tab="support"'));
  assert.ok(host.innerHTML.includes('data-chathub-tab="team"'));
  assert.ok(host.innerHTML.includes('./assets/emperor-logo.webp'));
  assert.equal(mountedSup, 1);
  assert.equal(mountedTeam, 0);

  // Opening directly to team tab mounts team module
  const teamHost = createHostNode();
  await mountChatHubInto(teamHost, makeCtx('operator', state), {
    initialTab: 'team',
    deps: {
      supportChat: { mountSupportChatInto: () => () => {} },
      teamChat: {
        mountTeamChatInto: () => {
          mountedTeam += 1;
          return () => {};
        },
      },
    },
  });
  assert.equal(mountedTeam, 1);
  assert.ok(teamHost.innerHTML.includes('data-chathub-tab="team"'));
});

test('Stage 10.2: Settings Hub categories respect RBAC and tools/dataBackup render unified header + telefonchy admin control', async () => {
  assert.equal(SETTINGS_CATEGORIES.length, 6);

  const adminIds = getVisibleSettingsCategories(ROLE_PRESETS.admin).map((c) => c.id);
  assert.deepEqual(adminIds, ['admin', 'appearance', 'shop', 'messages', 'connections', 'system']);

  const accIds = getVisibleSettingsCategories(ROLE_PRESETS.accountant).map((c) => c.id);
  assert.deepEqual(accIds, ['appearance', 'system']);

  const staffIds = getVisibleSettingsCategories(ROLE_PRESETS.operator).map((c) => c.id);
  assert.deepEqual(staffIds, ['appearance']);

  const viewerIds = getVisibleSettingsCategories(ROLE_PRESETS.viewer).map((c) => c.id);
  assert.deepEqual(viewerIds, ['appearance']);

  const state = makeRichState();

  // Admin tools view starts with unified 6-tab hub header + empty selection prompt
  const toolsAdminRoot = createHostNode();
  await renderToolsView(toolsAdminRoot, makeCtx('admin', state));
  assert.ok(toolsAdminRoot.innerHTML.includes('data-settings-hub="1"'));
  assert.ok(toolsAdminRoot.innerHTML.includes('لطفاً یک منوی اصلی را انتخاب کنید'));

  // Accountant sees only personal appearance & read-only identity (zero admin cards)
  const toolsAccRoot = createHostNode();
  await renderToolsView(toolsAccRoot, makeCtx('accountant', state));
  assert.ok(toolsAccRoot.innerHTML.includes('data-tool-card="appearance"'));
  assert.ok(toolsAccRoot.innerHTML.includes('id="role-readonly-in"'));
  assert.equal(toolsAccRoot.innerHTML.includes('data-tool-card="perms"'), false);
  assert.equal(toolsAccRoot.innerHTML.includes('data-tool-card="carriers"'), false);
  assert.equal(toolsAccRoot.innerHTML.includes('id="tools-telefonchy-btn"'), false);

  // Accountant dataBackup sees unified hub without advanced card
  const dataAccRoot = createHostNode();
  await renderDataBackupView(dataAccRoot, makeCtx('accountant', state));
  assert.ok(dataAccRoot.innerHTML.includes('data-settings-hub="1"'));
  assert.equal(dataAccRoot.innerHTML.includes('data-tool-card="advanced"'), false);

  // Admin dataBackup sees closed advanced card
  const dataAdminRoot = createHostNode();
  await renderDataBackupView(dataAdminRoot, makeCtx('admin', state));
  assert.ok(dataAdminRoot.innerHTML.includes('data-settings-hub="1"'));
  assert.match(dataAdminRoot.innerHTML, /<details[^>]*data-tool-card="advanced"[^>]*>/);
  assert.equal(/<details[^>]*data-tool-card="advanced"[^>]*\bopen\b/.test(dataAdminRoot.innerHTML), false);
});

test('Stage 10.3: Analytics Hub enforces 4-role matrix, personal team filtering, viewer masking, and single-source KPI equality', () => {
  clearAnalyticsCache();
  crmRepo.importSnapshot(
    {
      crm: {},
      rem: [],
      cx: {},
      om: {},
      cd: {},
      pbxCalls: [
        { id: 'pbx1', phone: '09121112233', date: '1405/03/05', direction: 'inbound', missed: false, durationSec: 95, operator: 'سارا' },
        { id: 'pbx2', phone: '09124445566', date: '1405/03/06', direction: 'inbound', missed: true, durationSec: 0, operator: 'رضا' },
      ],
      promises: [],
      dailyHandled: {},
    },
    { merge: false }
  );
  accRepo.importSnapshot({ expenses: [{ id: 'e1', title: 'پیک', amount: 300000, date: '1405/03/05' }], closedMonths: {} }, { merge: false });
  setAnalyticsHubModule(analyticsHubMod);

  // 1) Exact 4-role tab matrix
  assert.deepEqual(
    analyticsHubMod.getAllowedAnalyticsTabs(ROLE_PRESETS.admin).map((t) => t.id),
    ['overview', 'crm_calls', 'team', 'orders_sales', 'shipping', 'finance', 'staff_mgr']
  );
  assert.deepEqual(
    analyticsHubMod.getAllowedAnalyticsTabs(ROLE_PRESETS.accountant).map((t) => t.id),
    ['finance']
  );
  const opTabs = analyticsHubMod.getAllowedAnalyticsTabs(ROLE_PRESETS.operator);
  assert.deepEqual(opTabs.map((t) => t.id), ['team']);
  assert.equal(opTabs[0].label, 'عملکرد من');

  const staffTabs = analyticsHubMod.getAllowedAnalyticsTabs({ role: 'staff', ...ROLE_PRESETS.operator });
  assert.deepEqual(staffTabs.map((t) => t.id), ['team']);
  assert.equal(staffTabs[0].label, 'عملکرد من');

  const packerTabs = analyticsHubMod.getAllowedAnalyticsTabs(ROLE_PRESETS.packer);
  assert.deepEqual(packerTabs.map((t) => t.id), ['team']);
  assert.equal(packerTabs[0].label, 'عملکرد من');

  assert.deepEqual(
    analyticsHubMod.getAllowedAnalyticsTabs(ROLE_PRESETS.viewer).map((t) => t.id),
    ['orders_sales', 'shipping']
  );

  // 2) filterTeamMetricsForActor hides all other colleagues for non-admin
  const filteredSara = analyticsHubMod.filterTeamMetricsForActor({
    sellerList: [
      ['سارا', 4000000],
      ['رضا', 6000000],
    ],
    operatorStats: [
      { operator: 'سارا', total: 1, answered: 1, missed: 0, outbound: 0, totalDurationSec: 95, answerRatePct: 100 },
      { operator: 'رضا', total: 1, answered: 0, missed: 1, outbound: 0, totalDurationSec: 0, answerRatePct: 0 },
    ],
    actorName: 'سارا',
    isAdmin: false,
  });
  assert.deepEqual(filteredSara.sellers, [['سارا', 4000000]]);
  assert.equal(filteredSara.operators.length, 1);
  assert.equal(filteredSara.operators[0].operator, 'سارا');

  // Blank actor name for non-admin leaks nothing
  const filteredAnon = analyticsHubMod.filterTeamMetricsForActor({
    sellerList: [['سارا', 4000000]],
    operatorStats: [{ operator: 'سارا', total: 1 }],
    actorName: '',
    isAdmin: false,
  });
  assert.deepEqual(filteredAnon, { sellers: [], operators: [] });

  // 3) Single-source KPI numeric equality (no double counting)
  const state = makeRichState('سارا');
  const { enriched } = ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev);
  const directStats = computeAnalyticsSummary(enriched, state.calls, '', '', crmRepo.getData().pbxCalls);
  const { omMap, cxMap } = getAccountingContextHelpers();
  const directAcc = getCachedAccountingBundle({
    orders: state.orders,
    rev: state.rev,
    accData: accRepo.getData(),
    omMap,
    cxMap,
    filters: { startDate: '', endDate: '' },
    includeSummaryExtras: true,
  });
  assert.equal(directStats.grossSales, 10_000_000);

  analyticsHubMod.resetAnalyticsHubUiState();
  const adminRoot = createHostNode();
  renderAnalyticsView(adminRoot, makeCtx('admin', state));
  assert.ok(adminRoot.innerHTML.includes(formatToman(directStats.grossSales)));
  assert.ok(adminRoot.innerHTML.includes(formatToman(directAcc.summary.finalProfit)));
  assert.ok(adminRoot.innerHTML.includes('data-an-tab="overview"'));
  assert.ok(adminRoot.innerHTML.includes('data-an-tab="finance"'));

  // 4) Accountant sees ONLY finance tab and accounting KPIs
  analyticsHubMod.resetAnalyticsHubUiState();
  const accRoot = createHostNode();
  renderAnalyticsView(accRoot, makeCtx('accountant', state));
  assert.ok(accRoot.innerHTML.includes('data-an-tab="finance"'));
  assert.equal(accRoot.innerHTML.includes('data-an-tab="overview"'), false);
  assert.ok(accRoot.innerHTML.includes(formatToman(directAcc.summary.netSales)));
  assert.ok(accRoot.innerHTML.includes(formatToman(directAcc.summary.finalProfit)));

  // 5) Operator (سارا) sees ONLY personal tab labeled «عملکرد من» and zero data of رضا
  analyticsHubMod.resetAnalyticsHubUiState();
  const opRoot = createHostNode();
  renderAnalyticsView(opRoot, makeCtx('operator', state));
  assert.ok(opRoot.innerHTML.includes('عملکرد من'));
  assert.ok(opRoot.innerHTML.includes(formatToman(4000000)));
  assert.equal(opRoot.innerHTML.includes('رضا'), false);
  assert.equal(opRoot.innerHTML.includes(formatToman(6000000)), false);

  // 6) Viewer sees ONLY orders_sales + shipping without profit, buy price, or customer phones
  analyticsHubMod.resetAnalyticsHubUiState();
  const viewerRoot = createHostNode();
  renderAnalyticsView(viewerRoot, makeCtx('viewer', state));
  assert.ok(viewerRoot.innerHTML.includes('data-an-tab="orders_sales"'));
  assert.ok(viewerRoot.innerHTML.includes('data-an-tab="shipping"'));
  assert.equal(viewerRoot.innerHTML.includes('data-an-tab="finance"'), false);
  assert.equal(viewerRoot.innerHTML.includes('data-an-tab="team"'), false);
  assert.equal(viewerRoot.innerHTML.includes('سود خالص'), false);
  assert.equal(viewerRoot.innerHTML.includes('بهای خرید'), false);
  assert.equal(viewerRoot.innerHTML.includes('09121112233'), false);
  assert.equal(viewerRoot.innerHTML.includes('09124445566'), false);
  assert.ok(viewerRoot.innerHTML.includes(faNumber(directStats.validCount)));
});
