/** نقطه ورود اصلی سامانه «امپراطور چرم» */
import { APP_CONFIG } from '../config/app.config.js';
import { store } from './core/store.js';
import { esc, hasPermission, can, sessionStore } from './core/security.js';
import { faNumber, todayLongPersian, daysUntilJalaliBirthday, toJalaliISO } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { showToast, closeDialog, pushOverlayHistory } from './ui/feedback.js';

const moduleCache = new Map();
const pendingLoads = new Map();
const subscribedRepos = new Set();

async function loadModule(key, loader) {
  if (moduleCache.has(key)) return moduleCache.get(key);
  if (pendingLoads.has(key)) return pendingLoads.get(key);
  const promise = loader()
    .then((mod) => {
      moduleCache.set(key, mod);
      pendingLoads.delete(key);
      return mod;
    })
    .catch((err) => {
      pendingLoads.delete(key);
      throw err;
    });
  pendingLoads.set(key, promise);
  return promise;
}

const ROUTES = Object.freeze({
  today: { permission: 'today.view', title: 'امروز', exportName: 'renderTodayView', repos: [], sections: [], load: () => loadModule('mod:today', () => import('./modules/today.js')) },
  orders: { permission: 'orders.view', title: 'سفارش‌ها', exportName: 'renderOrdersView', repos: ['orders', 'crm', 'acc'], sections: ['orders', 'customers', 'parcels'], load: () => loadModule('mod:orders', () => import('./modules/orders.js')) },
  packing: { permission: 'packing.view', title: 'صف ارسال', exportName: 'renderPackingView', repos: ['orders'], sections: ['orders', 'parcels'], load: () => loadModule('mod:packing', () => import('./modules/packing.js')) },
  parcels: { permission: 'parcels.view', title: 'ارسال و پست', exportName: 'renderParcelsView', repos: ['orders'], sections: ['orders', 'parcels'], load: () => loadModule('mod:parcels', () => import('./modules/parcels.js')) },
  customers: { permission: 'customers.view', title: 'مشتری‌ها', exportName: 'renderCustomersView', repos: ['crm'], sections: ['orders', 'customers', 'calls'], load: () => loadModule('mod:customers', () => import('./modules/customers.js')) },
  crm: { permission: 'crm.view', title: 'ارتباط با مشتری', exportName: 'renderCrmView', repos: ['crm'], sections: ['orders', 'customers', 'calls'], load: () => loadModule('mod:crm', () => import('./modules/crm.js')) },
  analytics: { permission: 'analytics.view', title: 'گزارش‌ها و آمار', exportName: 'renderAnalyticsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'expenses'], load: () => loadModule('mod:analytics', () => import('./modules/analytics.js')) },
  accounting: { permission: 'accounting.view', title: 'حسابداری', exportName: 'renderAccountingView', repos: ['acc'], sections: ['orders', 'customers', 'expenses'], load: () => loadModule('mod:accounting', () => import('./modules/accounting.js')) },
  data: { permission: 'data.view', title: 'پشتیبان و سرور', exportName: 'renderDataBackupView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'calls', 'parcels', 'expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog'], load: () => loadModule('mod:data', () => import('./modules/dataBackup.js')) },
  tools: { permission: 'admin.roles', title: 'تیم و تنظیمات', exportName: 'renderToolsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'legacyArchive', 'auditLog'], load: () => loadModule('mod:tools', () => import('./modules/tools.js')) },
});

const DIAL_PERMS = Object.freeze({
  'phone-lookup': 'customers.view',
  'new-order': 'orders.create',
  'import-excel': 'o.import',
  'new-call': 'crm.create',
  'import-receipt': 'parcels.import',
  'bulk-msg': 'orders.message',
  'support-chat': 'chat.use',
  'team-chat': 'chat.use',
});

const loadOrdersMod = () => ROUTES.orders.load();
const loadParcelsMod = () => ROUTES.parcels.load();
const loadCustomersMod = () => ROUTES.customers.load();
const loadCrmMod = () => ROUTES.crm.load();
const loadAccountingMod = () => ROUTES.accounting.load();
const loadDataBackupMod = () => ROUTES.data.load();
const loadToolsMod = () => ROUTES.tools.load();
const loadCustomerProfileMod = () => loadModule('mod:customerProfile', () => import('./modules/customerProfileModal.js'));
const loadTeamChatMod = () => loadModule('mod:teamChat', () => import('./modules/teamChat.js'));
const loadBulkMessagingMod = () => loadModule('mod:bulkMessaging', () => import('./modules/bulkMessaging.js'));
const loadSupportChatMod = () => loadModule('mod:supportChat', () => import('./modules/supportChat.js'));
const loadPhoneLookupMod = () => loadModule('mod:phoneLookup', () => import('./modules/phoneLookup.js'));
const loadSupabaseSyncMod = () => loadModule('mod:supabaseSync', () => import('./modules/supabaseSyncModal.js'));
const loadFloatingWidgetMod = () => loadModule('mod:floatingWidget', () => import('./modules/floatingWidget.js'));
const loadCrmEngineMod = () => loadModule('core:crmEngine', () => import('./core/crmEngine.js'));
const loadAccEngineMod = () => loadModule('core:accountingEngine', () => import('./core/accountingEngine.js'));
const loadOrdersEngineMod = () => loadModule('core:ordersEngine', () => import('./core/ordersEngine.js'));
const loadLoginGateMod = () => loadModule('ui:loginGate', () => import('./ui/loginGate.js'));
const loadMobileMoreMod = () => loadModule('ui:mobileMoreSheet', () => import('./ui/mobileMoreSheet.js'));
const loadFootPricingMod = () => loadModule('mod:footPricing', () => import('./modules/footPricingTool.js'));
const loadTelefonchyMod = () => loadModule('mod:telefonchyCallModal', () => import('./modules/telefonchyCallModal.js'));
const loadAppearanceModalMod = () => loadModule('ui:appearanceModal', () => import('./ui/appearanceModal.js'));
const loadGlobalSearchMod = () => loadModule('ui:globalSearch', () => import('./ui/globalSearch.js'));

let currentRoute = 'today';
let urgentBannerDismissed = true;
let renderSeq = 0;

function handleStateChange() {
  renderCurrentView();
  const profileMod = moduleCache.get('mod:customerProfile');
  if (profileMod?.refreshOpenCustomerProfile) {
    profileMod.refreshOpenCustomerProfile(ctx);
  }
}

async function ensureRepoSubscriptions(repoKeys = []) {
  for (const key of repoKeys) {
    if (subscribedRepos.has(key)) continue;
    subscribedRepos.add(key);
    try {
      if (key === 'crm') {
        const mod = await loadCrmEngineMod();
        mod.crmRepo.subscribe(handleStateChange);
      } else if (key === 'acc') {
        const mod = await loadAccEngineMod();
        mod.accRepo.subscribe(handleStateChange);
      } else if (key === 'orders') {
        const mod = await loadOrdersEngineMod();
        mod.ordersMetaRepo.subscribe(handleStateChange);
      }
    } catch {
      subscribedRepos.delete(key);
    }
  }
}

function runLazyAction(loader, fn) {
  return Promise.resolve()
    .then(loader)
    .then(fn)
    .catch((err) => {
      showToast(`خطا در بارگذاری ماژول: ${err?.message || 'اتصال را بررسی کنید'}`, 'bad');
    });
}

const ctx = {
  store,
  toast: showToast,
  navigate,
  loadRoute: (key) => ROUTES[key]?.load(),
  actions: {
    openOrderForm: (id, opts) =>
      runLazyAction(loadOrdersMod, (m) => m.openOrderFormModal(ctx, id, opts)),
    openOrderDetail: (id) =>
      runLazyAction(loadOrdersMod, (m) => m.openOrderDetailModal(ctx, id)),
    openOrdersFiltered: (preset) =>
      runLazyAction(loadOrdersMod, (m) => {
        m.applyOrdersFilterFromOverview(preset || {});
        navigate('orders');
      }),
    openOrderFinancial: (id) =>
      runLazyAction(loadAccountingMod, (m) => m.openOrderFinancialModal(ctx, id)),
    openMessageCenter: (opts) =>
      runLazyAction(loadOrdersMod, (m) => m.openMessageCenterModal(ctx, opts)),
    openBarcodeQueue: () =>
      runLazyAction(loadOrdersMod, (m) => m.openBarcodeQueueModal(ctx)),
    openLinkOrdersModal: () =>
      runLazyAction(loadOrdersMod, (m) => m.openLinkOrdersModal(ctx)),
    openExcelImport: () =>
      runLazyAction(loadOrdersMod, (m) => m.openExcelImportModal(ctx)),
    openCallForm: (preset) =>
      runLazyAction(loadCrmMod, (m) => m.openCallFormModal(ctx, preset)),
    openCustomerProfile: (phone) =>
      runLazyAction(loadCustomerProfileMod, (m) => m.openCustomerProfileModal(ctx, phone)),
    openCrmQueueBucket: (bucket) =>
      runLazyAction(loadCrmMod, (m) => {
        m.setCrmInitialState('calls', bucket || 'all');
        navigate('crm');
      }),
    openCrmImportTab: () =>
      runLazyAction(loadCrmMod, (m) => {
        m.setCrmInitialState('import', 'all');
        navigate('crm');
      }),
    openPhoneLookup: (q) =>
      runLazyAction(loadPhoneLookupMod, (m) => m.openQuickPhoneLookupModal(ctx, q)),
    openReceiptImport: () =>
      runLazyAction(loadParcelsMod, (m) => m.openReceiptImportModal(ctx)),
    openTeamChat: () =>
      runLazyAction(() => Promise.all([store.ensureSectionsLoaded?.(['teamChat']), loadTeamChatMod()]).then(([, m]) => m), (m) => m.openTeamChatModal(ctx, 'channels')),
    openTeamTasks: () =>
      runLazyAction(() => Promise.all([store.ensureSectionsLoaded?.(['teamChat']), loadTeamChatMod()]).then(([, m]) => m), (m) => m.openTeamChatModal(ctx, 'tasks')),
    openBulkMessaging: (seg) =>
      runLazyAction(loadBulkMessagingMod, (m) => m.openBulkMessagingModal(seg)),
    openSupportChat: () =>
      runLazyAction(() => Promise.all([store.ensureSectionsLoaded?.(['supportChat']), loadSupportChatMod()]).then(([, m]) => m), (m) => m.openSupportChatModal(ctx)),
    openCustomerNotes: () =>
      runLazyAction(loadCustomersMod, (m) => {
        m.setCustomersSubTab('notes');
        navigate('customers');
      }),
    openDataBackupSection: (cardKey, opts) => {
      if (!hasPermission(store.getRoleState(), 'data.view')) {
        showToast('بخش پشتیبان و سرور فقط برای مدیر و حسابدار باز است.', 'warn');
        return;
      }
      return runLazyAction(loadDataBackupMod, (m) => {
        m.openDataBackupCard(cardKey || 'sync', opts);
        navigate('data');
      });
    },
    openToolsSection: (cardKey) => {
      if (['auth', 'status', 'sync', 'backup', 'migration', 'archive', 'server', 'advanced', 'account', 'hygiene'].includes(cardKey)) {
        return ctx.actions.openDataBackupSection(cardKey);
      }
      if (!hasPermission(store.getRoleState(), 'admin.roles')) {
        showToast('بخش تیم و تنظیمات فقط برای مدیر کل باز است.', 'warn');
        return;
      }
      return runLazyAction(loadToolsMod, (m) => {
        m.openToolsCard(cardKey || 'perms');
        navigate('tools');
      });
    },
    openWidgetSettings: (tab) =>
      runLazyAction(loadFloatingWidgetMod, (m) => m.openMyWidgetSettings(tab || 'icons')),
    openTelefonchySettings: () => runLazyAction(loadTelefonchyMod, (m) => m.openTelefonchySettings()),
    openAppearanceModal: () =>
      runLazyAction(loadAppearanceModalMod, (m) => m.openAppearanceModal(ctx)),
    openFootPricing: (tab) =>
      runLazyAction(loadFootPricingMod, (m) => m.openFootPricingModal(ctx, tab || 'foot')),
    openSupabaseSync: () =>
      runLazyAction(loadSupabaseSyncMod, (m) => m.openSupabaseCustomerSyncModal(ctx)),
    openGlobalSearch: () =>
      runLazyAction(loadGlobalSearchMod, (m) => m.openGlobalSearchSheet(ctx)),
    rerenderCurrentView: () => renderCurrentView(),
    refreshConnectionBadge,
    applyShellPreferences,
  },
};

let themeEnginePromise = null;
function applyTheme() {
  // موتور تم (۱۵KB) تنبل بارگذاری می‌شود تا حجم شروع از سقف ۱۸۰KB بیرون نزند؛ ظاهر پیش‌فرض از CSS می‌آید.
  themeEnginePromise = themeEnginePromise || import('./core/themeEngine.js');
  themeEnginePromise
    .then(({ applyThemeAppearance, readSavedThemePrefs }) => {
      const s = store.getState().settings || {};
      const saved = readSavedThemePrefs();
      const preset = saved.hasSavedPreset ? saved.preset : (s.themePreset || 'burgundy');
      const customColor = saved.hasSavedCustom ? saved.customColor : (s.themeCustomColor || '#500719');
      const motion3d = saved.hasSavedMotion ? saved.motion3d : (typeof s.motion3d === 'boolean' ? s.motion3d : true);
      applyThemeAppearance({ themeMode: s.theme || 'light', preset, customColor, motion3d });
    })
    .catch(() => {});
}

function applyShellPreferences() {
  const state = store.getState();
  const role = store.getRoleState();
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const dialEnabled = dial.enabled !== false;
  const dialRight = dial.side === 'right';
  let visibleDialItems = 0;
  document.querySelectorAll('#quick-dial-menu [data-dial]').forEach((btn) => {
    const reqPerm = DIAL_PERMS[btn.dataset.dial];
    const allowed = !reqPerm || hasPermission(role, reqPerm);
    btn.hidden = !allowed;
    if (allowed) visibleDialItems += 1;
  });
  const showDial = dialEnabled && visibleDialItems > 0;
  const wrap = document.getElementById('quick-dial-wrap');
  if (wrap) {
    wrap.hidden = !showDial;
    wrap.classList.toggle('quick-dial-right', dialRight);
  }
  document.body.classList.toggle('has-quick-dial', showDial);
  document.body.classList.toggle('quick-dial-side-right', showDial && dialRight);
  renderUrgentBanner();
}

let URGENT_COUNTS_CACHE = { key: '', value: null };

function computeUrgentCountsFast(state) {
  const orders = state.orders || [];
  const calls = state.calls || [];
  const customers = state.customers || [];
  const mc = store.getMetaCounts?.() || null;
  const useCrm = (currentRoute === 'crm' || currentRoute === 'customers') && (!mc || (mc.ordersHistoryLoaded && mc.customersLoaded));
  const crmMod = useCrm ? moduleCache.get('core:crmEngine') : null;
  const crmVer = crmMod?.crmRepo?.version || 0;
  const todayIso = toJalaliISO();
  const key = `${state.rev}|${state.updatedAt}|${orders.length}|${calls.length}|${customers.length}|${mc?.ordersHistoryLoaded ? 1 : 0}|${mc?.callsLoaded ? 1 : 0}|${mc?.customersLoaded ? 1 : 0}|${useCrm ? crmVer : 'fast'}|${todayIso}`;
  if (URGENT_COUNTS_CACHE.value && URGENT_COUNTS_CACHE.key === key) {
    return URGENT_COUNTS_CACHE.value;
  }

  let activeCount = !mc || mc.ordersHistoryLoaded ? 0 : mc.historyActiveCount || 0;
  let unshipped = 0;
  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    if (o.archived) continue;
    activeCount += 1;
    if (o.status === 'pending' || o.status === 'packing') unshipped += 1;
  }

  let missed = 0;
  let openFollowUps = 0;
  if (!mc || mc.callsLoaded) {
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c.followUpDone) {
        if (c.missed) missed += 1;
        if (c.followUpDate || c.missed) openFollowUps += 1;
      }
    }
  } else {
    missed = mc.missedCallsCount || 0;
    openFollowUps = mc.openFollowUpsCount || 0;
  }

  let result;
  if (crmMod?.buildAllCustomerProfiles && crmMod?.buildDailyCallQueue) {
    const profiles = crmMod.buildAllCustomerProfiles(state);
    const queueBuckets = crmMod.buildDailyCallQueue(profiles);
    const queueCount =
      (queueBuckets.birthday?.length || 0) +
      (queueBuckets.reminder?.length || 0) +
      (queueBuckets.pbx_missed?.length || 0) +
      (queueBuckets.telefonchy_in?.length || 0);
    let bdays = 0;
    for (let i = 0; i < profiles.length; i += 1) {
      if (profiles[i].daysToBirthday !== null && profiles[i].daysToBirthday <= 3) bdays += 1;
    }
    result = { activeCount, unshipped, queueCount, missed: missed + (queueBuckets.pbx_missed?.length || 0), bdays };
  } else {
    let bdays = 0;
    if (!mc || mc.customersLoaded) {
      for (let i = 0; i < customers.length; i += 1) {
        const c = customers[i];
        if (!c || c.archived || !c.birthday) continue;
        const d = daysUntilJalaliBirthday(c.birthday);
        if (d !== null && d <= 3) bdays += 1;
      }
    } else if (mc.bdaysDate === todayIso) {
      bdays = mc.bdays3Count || 0;
    }
    result = { activeCount, unshipped, queueCount: openFollowUps + bdays, missed, bdays };
  }

  URGENT_COUNTS_CACHE = { key, value: result };
  return result;
}

function renderUrgentBanner() {
  const el = document.getElementById('urgent-banner');
  if (!el) return;
  const state = store.getState();
  const cfg = state.settings.alerts || { enabled: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  if (!cfg.enabled || urgentBannerDismissed) {
    el.hidden = true;
    return;
  }
  const counts = computeUrgentCountsFast(state);
  const role = store.getRoleState();
  loadMobileMoreMod().then((m) => {
    if (urgentBannerDismissed) return;
    const shown = m.renderUrgentBannerDom({
      el,
      cfg,
      counts,
      role,
      navigate,
      ctx,
      onDismiss: () => {
        urgentBannerDismissed = true;
      },
    });
    if (!shown) {
      showToast('هشدار فوری یا یادآوری بازی ثبت نشده است ✔', 'ok');
      urgentBannerDismissed = true;
    }
  });
}

function updateHeaderAndBadges() {
  const state = store.getState();
  const role = store.getRoleState();

  const dateEl = document.getElementById('brand-date');
  if (dateEl) dateEl.textContent = todayLongPersian();

  const roleEl = document.getElementById('footer-role-pill');
  if (roleEl) roleEl.textContent = `نقش فعال: ${role.label}`;

  const opName = (state.settings.operatorName || 'کاربر').trim();
  const avatarEl = document.getElementById('user-menu-avatar');
  if (avatarEl) avatarEl.textContent = opName.charAt(0) || 'ک';
  const nameEl = document.getElementById('user-menu-name');
  if (nameEl) nameEl.textContent = opName.split(/\s+/)[0] || opName;

  const { activeCount, unshipped: unshippedCount, queueCount, missed: missedCount, bdays: bdaysCount } =
    computeUrgentCountsFast(state);
  let newLinks = 0;
  const links = state.linkOrders || [];
  for (let i = 0; i < links.length; i += 1) {
    if (links[i].status === 'new') newLinks += 1;
  }
  const { openTasks, openSupport } = store.getMetaCounts
    ? store.getMetaCounts()
    : {
        openTasks: (state.teamChat?.tasks || []).filter((t) => !t.done).length,
        openSupport: (state.supportChat?.threads || []).filter((t) => !t.resolved).length,
      };

  const ordCountEl = document.getElementById('nav-count-orders');
  if (ordCountEl) ordCountEl.textContent = faNumber(activeCount);

  const packCountEl = document.getElementById('nav-count-packing');
  if (packCountEl) packCountEl.textContent = faNumber(unshippedCount);

  const bnavPackBadge = document.getElementById('bnav-badge-packing');
  if (bnavPackBadge) {
    bnavPackBadge.textContent = unshippedCount > 99 ? '۹۹+' : faNumber(unshippedCount);
    bnavPackBadge.hidden = unshippedCount === 0;
  }

  const crmCountEl = document.getElementById('nav-count-crm');
  if (crmCountEl) {
    crmCountEl.textContent = faNumber(queueCount);
    crmCountEl.hidden = queueCount === 0;
  }

  const bnavCrmBadge = document.getElementById('bnav-badge-crm');
  if (bnavCrmBadge) {
    bnavCrmBadge.textContent = queueCount > 99 ? '۹۹+' : faNumber(queueCount);
    bnavCrmBadge.hidden = queueCount === 0;
  }

  const linkBadge = document.getElementById('link-orders-badge');
  if (linkBadge) {
    linkBadge.textContent = faNumber(newLinks);
    linkBadge.hidden = newLinks === 0;
  }

  const chatBadge = document.getElementById('chat-unread-badge');
  if (chatBadge) {
    chatBadge.textContent = faNumber(openTasks);
    chatBadge.hidden = openTasks === 0;
  }

  const supBadge = document.getElementById('support-unread-badge');
  if (supBadge) {
    supBadge.textContent = faNumber(openSupport);
    supBadge.hidden = openSupport === 0;
  }

  const urgentTotal = unshippedCount + missedCount + bdaysCount;
  const bellBadge = document.getElementById('alerts-bell-badge');
  if (bellBadge) {
    bellBadge.textContent = urgentTotal > 99 ? '۹۹+' : faNumber(urgentTotal);
    bellBadge.hidden = urgentTotal === 0;
  }

  // اعمال نمایش دکمه‌های هدر و ناوبری بر اساس نقش کاربری
  const setHidden = (id, hide) => {
    const el = document.getElementById(id);
    if (el) el.hidden = Boolean(hide);
  };
  setHidden('btn-quick-new-order', !hasPermission(role, 'orders.create'));
  setHidden('btn-team-chat', !hasPermission(role, 'chat.use'));
  setHidden('btn-support-chat', !hasPermission(role, 'chat.use'));
  setHidden('btn-link-orders', !(hasPermission(role, 'o.review') || hasPermission(role, 'orders.create')));
  setHidden('btn-phone-lookup', !hasPermission(role, 'customers.view'));

  document.querySelectorAll('[data-route]').forEach((btn) => {
    const routeKey = btn.dataset.route;
    const def = ROUTES[routeKey];
    if (!def) return;
    const allowed = hasPermission(role, def.permission);
    btn.hidden = !allowed;
    btn.classList.toggle('active', routeKey === currentRoute);
  });

  // فعال‌کردن دکمه «بیشتر» در نوار پایین هنگام مشاهده بخش‌های زیرمجموعه «بیشتر» (الگوی فایل مرجع)
  const MORE_ROUTES = ['parcels', 'customers', 'analytics', 'accounting', 'data', 'tools'];
  const bnavMoreBtn = document.getElementById('bnav-more-btn');
  if (bnavMoreBtn) {
    bnavMoreBtn.classList.toggle('active', MORE_ROUTES.includes(currentRoute));
  }

  document.querySelectorAll('.nav-group-sep[data-sep-for]').forEach((sep) => {
    const grp = sep.dataset.sepFor;
    const items = document.querySelectorAll(`#primary-nav .nav-item[data-nav-group="${grp}"]`);
    const hasVisible = Array.from(items).some((el) => !el.hidden);
    sep.hidden = !hasVisible;
  });

  const widgetMod = moduleCache.get('mod:floatingWidget');
  if (widgetMod?.syncFloatingWidgetBadge) {
    widgetMod.syncFloatingWidgetBadge();
  }

  const todayMod = moduleCache.get('mod:today');
  if (todayMod?.syncTodayReminderBadgeAndNotify && moduleCache.has('core:accountingEngine')) {
    todayMod.syncTodayReminderBadgeAndNotify(ctx, { notifyOnce: false });
  }
}

async function refreshConnectionBadge() {
  const btn = document.getElementById('conn-status-btn');
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  const localBanner = document.getElementById('local-mode-banner');
  const state = store.getState();
  const isLocal = state.settings.backendMode !== 'rest';
  if (localBanner) {
    localBanner.hidden = !isLocal;
  }
  if (!dot || !label) return;
  const adapter = getActiveAdapter();
  const status = await adapter.healthCheck();
  const isAuthed = sessionStore.isAuthenticated();

  let shortLabel = 'محلی';
  let fullTitle = 'ذخیره روی همین دستگاه';
  let dotClass = 'conn-dot';

  if (isLocal) {
    shortLabel = 'محلی';
    fullTitle = 'حالت محلی (ذخیره روی دستگاه)';
    dotClass = 'conn-dot';
  } else if (status.ok && isAuthed) {
    shortLabel = 'متصل';
    fullTitle = 'متصل به سرور فروشگاه';
    dotClass = 'conn-dot';
  } else {
    shortLabel = 'ورود';
    fullTitle = status.ok ? 'نیاز به ورود به حساب سرور' : 'سرور در دسترس نیست — نیاز به اتصال یا ورود';
    dotClass = 'conn-dot warn';
  }

  dot.className = dotClass;
  label.textContent = shortLabel;
  if (btn) {
    btn.title = fullTitle;
    btn.setAttribute('aria-label', fullTitle);
  }
}

function closeUserMenu() {
  const pop = document.getElementById('user-menu-popover');
  const btn = document.getElementById('btn-user-menu');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function renderUserMenuPopover() {
  const pop = document.getElementById('user-menu-popover');
  if (!pop) return;
  loadMobileMoreMod().then((m) =>
    m.renderUserMenuPopoverDom({
      pop,
      store,
      sessionStore,
      ctx,
      closeUserMenu,
      loadLoginGateMod,
      refreshConnectionBadge,
      renderCurrentView,
      dataBackupAttr: 'id="um-data-backup"',
      widgetAttr: 'id="um-widget"',
      widgetSel: '#um-widget',
    })
  );
}

function renderLoadingPlaceholder(root, title, subtitle = 'لطفاً چند لحظه صبر کنید...') {
  root.innerHTML = `
    <section class="panel empty-state" aria-busy="true" aria-live="polite">
      <div class="brand-splash-spinner" aria-hidden="true"></div>
      <strong>در حال بارگذاری ${esc(title)}...</strong>
      <p class="small muted">${esc(subtitle)}</p>
    </section>
  `;
}

// جلوگیری از درخواست هم‌زمان و تکراری یک بخش هنگام ورود و جابه‌جایی بین صفحات
const routeSyncInFlight = new Map();
const routeSyncLastSuccess = new Map();

function syncRouteSectionInBackground(routeKey) {
  const state = store.getState();
  if (state.settings.backendMode !== 'rest' || !sessionStore.isAuthenticated()) return;
  const adapter = getActiveAdapter();
  if (typeof adapter.pullSection !== 'function') return;

  const syncKey = `${adapter.baseUrl || 'server'}:${routeKey || 'today'}`;
  if (routeSyncInFlight.has(syncKey)) return routeSyncInFlight.get(syncKey);
  // جلوگیری از تکرار همان درخواست در فاصله کوتاه ورود و اولین رندر صفحه
  const lastSuccess = routeSyncLastSuccess.get(syncKey) || 0;
  if (Date.now() - lastSuccess < 5000) return;

  const task = Promise.resolve()
    .then(() => adapter.pullSection(routeKey))
    .then((result) => {
      routeSyncLastSuccess.set(syncKey, Date.now());
      return result;
    })
    .catch(() => {
      // خطای شبکه در همگام‌سازی پس‌زمینه مانع نمایش داده محلی نمی‌شود
    })
    .finally(() => {
      if (routeSyncInFlight.get(syncKey) === task) routeSyncInFlight.delete(syncKey);
    });
  routeSyncInFlight.set(syncKey, task);
  return task;
}

const routeHistoryStack = ['today'];

function navigate(routeKey, { pushHistory = true } = {}) {
  const def = ROUTES[routeKey] || ROUTES.today;
  const role = store.getRoleState();
  if (!hasPermission(role, def.permission)) {
    showToast('سطح دسترسی فعلی اجازه مشاهده این بخش را ندارد.', 'warn');
    return;
  }
  const prevRoute = currentRoute;
  currentRoute = routeKey;
  if (pushHistory && prevRoute !== routeKey) {
    routeHistoryStack.push(routeKey);
    if (routeHistoryStack.length > 25) routeHistoryStack.shift();
    try {
      if (window.history?.state?.__empOverlay) {
        window.history.replaceState({ __empRoute: routeKey }, '');
      } else {
        window.history?.pushState({ __empRoute: routeKey }, '');
      }
    } catch {
      // Ignore restricted history
    }
  }
  renderCurrentView();
  syncRouteSectionInBackground(routeKey);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderCurrentView() {
  applyTheme();
  applyShellPreferences();
  updateHeaderAndBadges();
  const root = document.getElementById('view-root');
  if (!root) return;
  const routeKey = currentRoute;
  const def = ROUTES[routeKey] || ROUTES.today;
  const cacheKey = `mod:${routeKey}`;
  const cached = moduleCache.get(cacheKey);
  const needsSections = (def.sections || []).some((s) => store.isSectionLoaded && !store.isSectionLoaded(s));

  if (cached && typeof cached[def.exportName] === 'function' && !needsSections) {
    cached[def.exportName](root, ctx);
    return;
  }

  const seq = ++renderSeq;
  renderLoadingPlaceholder(root, def.title);

  let loadTimeoutId = 0;
  const loadTimeout = new Promise((_, rej) => {
    loadTimeoutId = window.setTimeout(() => rej(new Error('بارگذاری طولانی شد؛ اتصال را بررسی کنید.')), 20000);
  });
  Promise.race([
    Promise.all([
      def.load(),
      ensureRepoSubscriptions(def.repos),
      def.sections?.length && store.ensureSectionsLoaded ? store.ensureSectionsLoaded(def.sections) : Promise.resolve(true),
    ]),
    loadTimeout,
  ])
    .then(([mod]) => {
      if (seq !== renderSeq || currentRoute !== routeKey) return;
      if (typeof mod?.[def.exportName] === 'function') {
        mod[def.exportName](root, ctx);
        if (def.repos?.length) updateHeaderAndBadges();
      }
    })
    .catch((err) => {
      if (seq !== renderSeq || currentRoute !== routeKey) return;
      root.innerHTML = `
        <section class="panel empty-state">
          <strong>⚠️ خطا در بارگذاری صفحه ${esc(def.title)}</strong>
          <p class="small muted">${esc(err?.message || 'اتصال اینترنت یا سرور را بررسی کنید.')}</p>
          <button type="button" class="btn btn-primary btn-sm" id="retry-route-load">تلاش مجدد</button>
        </section>
      `;
      root.querySelector('#retry-route-load')?.addEventListener('click', () => renderCurrentView());
    })
    .finally(() => {
      if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
    });
}

function openMobileMoreSheet() {
  // اگر شیت «بیشتر» هم‌اکنون باز است، لمس مجدد دکمه «بیشتر» آن را می‌بندد
  if (document.querySelector('#app-dialog[open] [data-more-sheet="1"]')) {
    closeDialog();
    return;
  }
  const state = store.getState();
  const role = store.getRoleState();
  const isDark = (state.settings.theme || 'light') === 'dark';
  const hasRoute = (r) => ROUTES[r] && hasPermission(role, ROUTES[r].permission);
  const canDial = (act) => !DIAL_PERMS[act] || hasPermission(role, DIAL_PERMS[act]);
  const canLinks = hasPermission(role, 'o.review') || hasPermission(role, 'orders.create');
  const newLinks = (state.linkOrders || []).filter((l) => l.status === 'new').length;
  const { openTasks, openSupport } = store.getMetaCounts
    ? store.getMetaCounts()
    : {
        openTasks: (state.teamChat?.tasks || []).filter((t) => !t.done).length,
        openSupport: (state.supportChat?.threads || []).filter((t) => !t.resolved).length,
      };

  const catalog = [
    { key: 'parcels', grp: 'orders', route: 'parcels', ok: hasRoute('parcels'), icon: '📮', title: 'ارسال و پست', attr: 'data-more-go="parcels"' },
    { key: 'import-receipt', grp: 'orders', ok: canDial('import-receipt'), icon: '📄', title: 'ورود رسید پست', attr: 'data-more-dial="import-receipt"' },
    { key: 'import-excel', grp: 'orders', ok: canDial('import-excel'), icon: '📥', title: 'ورود اکسل', attr: 'data-more-dial="import-excel"' },
    { key: 'link-orders', grp: 'orders', ok: canLinks, icon: '🔗', title: 'سفارش لینکی', id: 'more-link-orders', sel: '#more-link-orders', badge: newLinks },
    { key: 'flagged', grp: 'orders', ok: hasPermission(role, 'orders.view'), icon: '⭐', title: 'نشان‌شده‌ها', id: 'more-flagged', sel: '#more-flagged' },
    { key: 'archive', grp: 'orders', ok: hasPermission(role, 'o.listdel'), icon: '🗄️', title: 'بایگانی', id: 'more-archive', sel: '#more-archive' },
    { key: 'customers', grp: 'customers', route: 'customers', ok: hasRoute('customers'), icon: '👥', title: 'مشتری‌ها', attr: 'data-more-go="customers"' },
    { key: 'phone-lookup', grp: 'customers', ok: canDial('phone-lookup'), icon: '🔍', title: 'جستجو شماره', attr: 'data-more-dial="phone-lookup"' },
    { key: 'notes', grp: 'customers', ok: hasPermission(role, 'customers.view'), icon: '📝', title: 'یادداشت‌ها', id: 'more-notes', sel: '#more-notes' },
    { key: 'bulk-msg', grp: 'customers', ok: canDial('bulk-msg'), icon: '📨', title: 'پیام انبوه', attr: 'data-more-dial="bulk-msg"' },
    { key: 'support-chat', grp: 'customers', ok: canDial('support-chat'), icon: '🎧', title: 'پشتیبانی', attr: 'data-more-dial="support-chat"', badge: openSupport },
    { key: 'team-chat', grp: 'customers', ok: canDial('team-chat'), icon: '💬', title: 'چت تیم', attr: 'data-more-dial="team-chat"', badge: openTasks },
    { key: 'accounting', grp: 'finance', route: 'accounting', ok: hasRoute('accounting'), icon: '🧮', title: 'حسابداری', attr: 'data-more-go="accounting"' },
    { key: 'foot-pricing', grp: 'finance', ok: true, icon: '📏', title: 'سایز پا و قیمت', id: 'more-foot-pricing', sel: '#more-foot-pricing' },
    { key: 'analytics', grp: 'finance', route: 'analytics', ok: hasRoute('analytics'), icon: '📊', title: 'گزارش و آمار', attr: 'data-more-go="analytics"' },
    { key: 'data', grp: 'settings', route: 'data', ok: hasRoute('data'), icon: '💾', title: 'پشتیبان و سرور', attr: 'data-more-go="data"' },
    { key: 'tools', grp: 'settings', route: 'tools', ok: hasRoute('tools'), icon: '⚙️', title: 'تیم و تنظیمات', attr: 'data-more-go="tools"' },
    { key: 'widget-cfg', grp: 'settings', ok: true, icon: '✨', title: 'ویجت من', id: 'more-widget-cfg', sel: '#more-widget-cfg' },
    { key: 'telefonchy', grp: 'settings', ok: role.role === 'admin' || Boolean(role.isAdmin), icon: '📞', title: 'تنظیمات تلفنچی', id: 'more-telefonchy', sel: '#more-telefonchy' },
    { key: 'appearance', grp: 'settings', ok: true, icon: '🎨', title: 'رنگ و تم برنامه', id: 'more-appearance', sel: '#more-appearance' },
    ...(typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function'
      ? [{ key: 'android-server', grp: 'settings', ok: true, icon: '📡', title: 'تنظیمات سرور اپ', id: 'more-android-server', sel: '#more-android-server' }]
      : []),
    { key: 'sound', grp: 'settings', ok: true, icon: window.localStorage?.getItem('emperor_ui_sound_v1') === '0' ? '🔇' : '🔊', title: 'صدای دکمه‌ها', id: 'more-sound-toggle', sel: '#more-sound-toggle' },
    { key: 'theme', grp: 'settings', ok: true, icon: isDark ? '☀️' : '🌙', title: isDark ? 'حالت روشن' : 'حالت تاریک', id: 'more-theme-toggle', sel: '#more-theme-toggle' },
  ];
  const groups = [
    { key: 'orders', icon: '📦', title: 'سفارش‌ها و ارسال' },
    { key: 'customers', icon: '👥', title: 'مشتری‌ها' },
    { key: 'finance', icon: '🧮', title: 'مالی' },
    { key: 'settings', icon: '⚙️', title: 'تنظیمات، سرور و پشتیبان' },
  ];
  runLazyAction(loadMobileMoreMod, (m) =>
    m.renderMobileMoreSheet({
      catalog,
      groups,
      dialPerms: DIAL_PERMS,
      store,
      ctx,
      navigate,
      currentRoute,
      gridClass: 'old-menu-grid',
      headClass: 'old-cat-head',
    })
  );
}

function bindGlobalEvents() {
  // Navigation
  document.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  document.getElementById('bnav-more-btn')?.addEventListener('click', () => openMobileMoreSheet());

  // دکمه بازگشت مرورگر/موبایل: ابتدا ویجت/پنجره/شیت/منو/پنل باز را می‌بندد، سپس به صفحه قبلی برمی‌گردد
  window.addEventListener('popstate', (e) => {
    if (document.querySelector('.hc-dial-ov.on, .hc-dsh.on')) {
      moduleCache.get('mod:floatingWidget')?.closeFloatingWidget?.();
      return;
    }
    const dlg = document.getElementById('app-dialog');
    if (dlg && dlg.open) {
      closeDialog({ fromPopState: true });
      return;
    }
    const uPop = document.getElementById('user-menu-popover');
    if (uPop && !uPop.hidden) {
      closeUserMenu();
      return;
    }
    const openKebabs = document.querySelectorAll('.mob-kebab-menu.is-open');
    if (openKebabs.length) {
      openKebabs.forEach((m) => {
        m.classList.remove('is-open');
        m.closest('.mob-kebab-wrap')?.querySelector('.mob-kebab-btn')?.setAttribute('aria-expanded', 'false');
      });
      return;
    }
    const dialMenu = document.getElementById('quick-dial-menu');
    if (dialMenu && !dialMenu.hidden) {
      dialMenu.hidden = true;
      document.getElementById('quick-dial-fab')?.classList.remove('is-open');
      return;
    }
    const openOrdMore = document.querySelector('.ord-more-grid');
    if (openOrdMore) {
      document.getElementById('ord-more-btn')?.click();
      return;
    }
    const openOrdAdv = document.querySelector('.ord-adv-grid');
    if (openOrdAdv) {
      document.getElementById('advbtn')?.click();
      return;
    }
    const openMobFlt = document.querySelector('.mob-flt-body.is-open');
    if (openMobFlt) {
      openMobFlt.classList.remove('is-open');
      openMobFlt.closest('.panel')?.querySelector('.mob-flt-toggle')?.setAttribute('aria-expanded', 'false');
      return;
    }
    const stateRoute = e.state?.__empRoute;
    if (stateRoute && ROUTES[stateRoute] && stateRoute !== currentRoute) {
      if (routeHistoryStack[routeHistoryStack.length - 1] === currentRoute && routeHistoryStack.length > 1) {
        routeHistoryStack.pop();
      }
      navigate(stateRoute, { pushHistory: false });
      return;
    }
    if (routeHistoryStack.length > 1) {
      routeHistoryStack.pop();
      const prev = routeHistoryStack[routeHistoryStack.length - 1];
      if (prev && ROUTES[prev] && prev !== currentRoute) {
        navigate(prev, { pushHistory: false });
      }
    }
  });
  try {
    window.history?.replaceState({ __empRoute: currentRoute }, '');
  } catch {
    // ignore
  }
  document.getElementById('btn-global-search')?.addEventListener('click', () => {
    ctx.actions.openGlobalSearch();
  });
  document.getElementById('btn-phone-lookup')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'customers.view')) return;
    ctx.actions.openPhoneLookup();
  });
  document.getElementById('btn-alerts-bell')?.addEventListener('click', () => {
    urgentBannerDismissed = !urgentBannerDismissed;
    renderUrgentBanner();
  });
  document.getElementById('btn-quick-new-order')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'orders.create')) return;
    ctx.actions.openOrderForm();
  });
  document.getElementById('btn-team-chat')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'chat.use')) return;
    ctx.actions.openTeamChat();
  });
  document.getElementById('btn-support-chat')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'chat.use')) return;
    ctx.actions.openSupportChat();
  });
  document.getElementById('btn-link-orders')?.addEventListener('click', () => {
    const r = store.getRoleState();
    if (!(hasPermission(r, 'o.review') || hasPermission(r, 'orders.create'))) return;
    ctx.actions.openLinkOrdersModal();
  });
  document.getElementById('conn-status-btn')?.addEventListener('click', () => {
    if (hasPermission(store.getRoleState(), 'data.view')) {
      ctx.actions.openDataBackupSection('status');
    } else if (typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function') {
      window.EmperorAndroid.openServerSettings();
    } else {
      const label = document.getElementById('conn-label')?.textContent || 'متصل';
      showToast(`وضعیت اتصال برنامه: ${label}`, 'ok');
    }
  });

  // ناحیه کاربری (User Account Menu)
  const userMenuBtn = document.getElementById('btn-user-menu');
  const userMenuPop = document.getElementById('user-menu-popover');
  userMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!userMenuPop) return;
    const willOpen = userMenuPop.hidden;
    if (willOpen) {
      renderUserMenuPopover();
      userMenuPop.hidden = false;
      userMenuBtn.setAttribute('aria-expanded', 'true');
      pushOverlayHistory('user-menu');
    } else {
      closeUserMenu();
    }
  });
  document.addEventListener('click', (e) => {
    if (userMenuPop && !userMenuPop.hidden && !e.target.closest('.user-menu-wrap')) {
      closeUserMenu();
    }
    if (!e.target.closest('.mob-kebab-wrap')) {
      document.querySelectorAll('.mob-kebab-menu.is-open').forEach((m) => m.classList.remove('is-open'));
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) {
      const gate = document.getElementById('login-gate');
      if (gate && !gate.hidden) return;
      e.preventDefault();
      ctx.actions.openGlobalSearch();
      return;
    }
    if (e.key === 'Escape') {
      closeUserMenu();
      document.querySelectorAll('.mob-kebab-menu.is-open').forEach((m) => m.classList.remove('is-open'));
    }
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    store.update((s) => {
      s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
    });
  });

  // Dialog close
  document.getElementById('dialog-close-btn')?.addEventListener('click', closeDialog);
  const dialog = document.getElementById('app-dialog');
  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog();
  });
  dialog?.addEventListener('close', () => {
    document.getElementById('bnav-more-btn')?.setAttribute('aria-expanded', 'false');
  });

  // Quick Dial FAB (منوی شناور «+» با بسته شدن خودکار با کلیک بیرون و Escape)
  const dialWrap = document.getElementById('quick-dial-wrap');
  const fab = document.getElementById('quick-dial-fab');
  const menu = document.getElementById('quick-dial-menu');
  const dialCloseBtn = document.getElementById('quick-dial-close');

  const setQuickDialOpen = (open) => {
    if (!menu || !fab) return;
    menu.hidden = !open;
    fab.classList.toggle('is-open', open);
    fab.setAttribute('aria-expanded', String(open));
  };

  fab?.addEventListener('click', (e) => {
    e.stopPropagation();
    setQuickDialOpen(menu ? menu.hidden : false);
  });

  dialCloseBtn?.addEventListener('click', () => setQuickDialOpen(false));

  document.addEventListener('click', (e) => {
    if (!menu || menu.hidden) return;
    if (dialWrap && !dialWrap.contains(e.target)) {
      setQuickDialOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu && !menu.hidden) {
      setQuickDialOpen(false);
    }
  });

  menu?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dial]');
    if (!btn) return;
    setQuickDialOpen(false);
    const act = btn.dataset.dial;
    if (DIAL_PERMS[act] && !hasPermission(store.getRoleState(), DIAL_PERMS[act])) {
      showToast('سطح دسترسی فعلی اجازه این عملیات را ندارد.', 'warn');
      return;
    }
    if (act === 'phone-lookup') ctx.actions.openPhoneLookup();
    else if (act === 'new-order') ctx.actions.openOrderForm();
    else if (act === 'import-excel') ctx.actions.openExcelImport();
    else if (act === 'new-call') ctx.actions.openCallForm();
    else if (act === 'import-receipt') ctx.actions.openReceiptImport();
    else if (act === 'bulk-msg') ctx.actions.openBulkMessaging();
    else if (act === 'support-chat') ctx.actions.openSupportChat();
    else if (act === 'team-chat') ctx.actions.openTeamChat();
  });

  window.addEventListener('hashchange', () => {
    handleInviteRouteIfPresent()
      .then((activated) => {
        if (activated) {
          refreshConnectionBadge();
          getActiveAdapter().pull?.().catch(() => {});
          renderCurrentView();
        }
      })
      .catch(() => {});
  });
}

async function autoDetectDockerServer() {
  try {
    const host = window.location.hostname || '';
    if (!host || store.getState().settings.backendMode === 'rest') return;
    const isStatic = host === 'appassets.androidplatform.net' || host.endsWith('.github.io');
    const apiBase = isStatic ? APP_CONFIG.domesticServer?.defaultApiBaseUrl || 'https://emperor-leather.weblines.ir/api/v1' : '/api/v1';
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctrl ? window.setTimeout(() => ctrl.abort(), 4500) : 0;
    try {
      const res = await fetch(`${apiBase}/health`, { cache: 'no-store', ...(ctrl ? { signal: ctrl.signal } : {}) });
      const json = res.ok ? await res.json() : null;
      if (json?.ok) {
        store.update((s) => { s.settings.backendMode = 'rest'; s.settings.domesticBaseUrl = apiBase; });
        refreshConnectionBadge();
      }
    } finally { if (t) window.clearTimeout(t); }
  } catch {}
}

function dismissBrandSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const hideNow = () => {
    splash.classList.add('off');
    window.setTimeout(() => {
      splash.hidden = true;
    }, 220);
  };
  splash.addEventListener('click', hideNow, { once: true });
  window.setTimeout(hideNow, 120);
}

function scheduleIdle(fn, timeoutMs = 4000) {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(fn, { timeout: timeoutMs });
  } else {
    window.setTimeout(fn, Math.min(timeoutMs, 1200));
  }
}

async function handleInviteRouteIfPresent() {
  const hash = window.location.hash || '';
  if (!/^#\/invite\/[A-Za-z0-9_-]{20,200}/.test(hash)) return false;
  dismissBrandSplash();
  const invMod = await import('./ui/invitePage.js');
  const token = invMod.parseInviteHashToken(hash);
  if (!token) return false;
  const res = await invMod.openInviteAcceptPage({ token, store, sessionStore, showToast });
  return Boolean(res?.ok);
}

async function bootstrap() {
  // اعمال سریع تم و رنگ ذخیره‌شده قبل از هیدراتاسیون کامل (برای هماهنگی صفحه ورود و نوار وضعیت اندروید)
  applyTheme();

  // نمایش فوری و صریح هرگونه خطا در ذخیره‌سازی IndexedDB / مرورگر (هرگز بی‌صدا رد نشود)
  store.onPersistError?.((msg) => showToast(msg, 'bad'));

  // بارگذاری موازی ماژول صفحه «امروز» و داده‌های محلی IndexedDB (بدون مسدود کردن با شبکه یا CRM)
  const todayPreload = ROUTES.today.load();
  await store.hydrateFromIndexedDb?.();
  applyTheme();

  let reloginInProgress = false;
  sessionStore.onExpired((reason) => {
    refreshConnectionBadge();
    showToast(
      reason === 'unauthorized'
        ? 'دسترسی نشست شما منقضی یا لغو شد؛ لطفاً دوباره وارد شوید.'
        : 'مدت اعتبار نشست به پایان رسید؛ لطفاً دوباره وارد شوید.',
      'warn'
    );
    if (
      !reloginInProgress &&
      store.getState().settings.backendMode === 'rest' &&
      !document.getElementById('login-gate')
    ) {
      reloginInProgress = true;
      loadLoginGateMod()
        .then((m) => m.serverIsReachable().then((reachable) => (reachable ? m.requireLogin() : null)))
        .catch(() => {})
        .finally(() => {
          reloginInProgress = false;
          refreshConnectionBadge();
          renderCurrentView();
        });
    }
  });

  bindGlobalEvents();
  store.subscribe(handleStateChange);

  await todayPreload.catch(() => {});
  renderCurrentView();

  // صفحه ورودی با نوار پیشرفت واقعی می‌ماند تا همه بخش‌ها و تغییرات سرور کامل بالا بیایند
  window.setTimeout(dismissBrandSplash, 35000);
  handleInviteRouteIfPresent()
    .then((activated) =>
      loadLoginGateMod().then((loginMod) =>
        loginMod.serverIsReachable().then(async (reachable) => {
          if (!activated && reachable && !sessionStore.isAuthenticated()) {
            dismissBrandSplash();
            await loginMod.requireLogin();
            refreshConnectionBadge();
            renderCurrentView();
            return;
          }
          const adapter = getActiveAdapter();
          const syncFn = reachable && adapter.pull ? () => adapter.pull() : null;
          const { runBootProgress } = await import('./ui/bootProgress.js');
          await runBootProgress({ store, syncFn });
          renderCurrentView();
          dismissBrandSplash();
          refreshConnectionBadge();
          autoDetectDockerServer();
        })
      )
    )
    .catch(() => {
      dismissBrandSplash();
      refreshConnectionBadge();
    });

  // بارگذاری تنبل شنونده‌های عمومی و ویجت شناور در زمان بی‌کاری پس از نمایش صفحه اول
  scheduleIdle(() => {
    import('./services/messaging.js').then((m) => m.installMessageLinkLogger()).catch(() => {});
    import('./core/swRegister.js').then((m) => m.registerAppServiceWorker()).catch(() => {});
    import('./core/tiers.js').then((m) => m.bindGlobalTierBadgeHandler()).catch(() => {});
    loadFloatingWidgetMod()
      .then((m) => m.initFloatingWidget(ctx))
      .catch(() => {});
    import('./ui/soundFx.js')
      .then((m) => m.installGlobalUiSounds())
      .catch(() => {});
    ROUTES.today.load()
      .then((m) => m.syncTodayReminderBadgeAndNotify?.(ctx, { notifyOnce: true }))
      .catch(() => {});
  }, 1500);

  // ذخیره اسنپ‌شات روزانه (فقط اگر امروز ذخیره نشده باشد) و پاک‌سازی عکس‌های منقضی در زمان بی‌کاری
  window.setTimeout(() => {
    scheduleIdle(() => {
      store.saveSnapshot(undefined, null, { onlyIfMissing: true }).catch(() => {});
      import('./services/photoStore.js')
        .then((m) => m.purgeExpiredOrderPhotos())
        .catch(() => {});
    }, 5000);
  }, 30000);
}

bootstrap();
