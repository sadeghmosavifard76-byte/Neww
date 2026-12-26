/** نقطه ورود اصلی سامانه «امپراطور چرم» */
import { APP_CONFIG } from '../config/app.config.js';
import { store } from './core/store.js';
import { esc, hasPermission, can, sessionStore, resolveUserDisplayName } from './core/security.js';
import { faNumber, todayLongPersian, daysUntilJalaliBirthday, toJalaliISO } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { showToast, closeDialog, pushOverlayHistory, showBusy, hideBusy } from './ui/feedback.js';
import { NAV_ROUTES, DIAL_PERMS, resolveRouteKey, buildPrimaryNavHtml, buildBottomNavHtml, loadBnavPref } from './core/navMap.js';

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

const loadContactsMod = () => loadModule('mod:contacts', () => import('./modules/contacts.js'));
const loadAnalyticsHubMod = () => loadModule('mod:analyticsHub', () => import('./modules/analyticsHub.js'));

const MODULE_LOADERS = {
  today: () => loadModule('mod:today', () => import('./modules/today.js')),
  orders: () => loadModule('mod:orders', () => import('./modules/orders.js')),
  products: () => loadModule('mod:products', () => import('./modules/products.js')),
  packing: () => loadModule('mod:packing', () => import('./modules/packing.js')),
  parcels: () => loadModule('mod:parcels', () => import('./modules/parcels.js')),
  customers: () => loadModule('mod:customers:entry', async () => {
    const [mod, contactsMod] = await Promise.all([
      loadModule('mod:customers', () => import('./modules/customers.js')),
      loadContactsMod(),
    ]);
    mod.setCustomersContactsModule?.(contactsMod);
    return mod;
  }),
  crm: () => loadModule('mod:crm:entry', async () => {
    const [mod, contactsMod] = await Promise.all([
      loadModule('mod:crm', () => import('./modules/crm.js')),
      loadContactsMod(),
    ]);
    mod.setCrmContactsModule?.(contactsMod);
    return mod;
  }),
  analytics: () => loadModule('mod:analytics:entry', async () => {
    const [mod, hubMod] = await Promise.all([
      loadModule('mod:analytics', () => import('./modules/analytics.js')),
      loadAnalyticsHubMod(),
    ]);
    mod.setAnalyticsHubModule?.(hubMod);
    return mod;
  }),
  accounting: () => loadModule('mod:accounting', () => import('./modules/accounting.js')),
  data: () => loadModule('mod:data', () => import('./modules/dataBackup.js')),
  tools: () => loadModule('mod:tools', () => import('./modules/tools.js')),
};

const ROUTES = Object.freeze(
  Object.fromEntries(
    Object.entries(NAV_ROUTES).map(([k, def]) => [k, { ...def, load: MODULE_LOADERS[k] }])
  )
);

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
const loadChatHubMod = () => loadModule('mod:chatHub', () => import('./modules/chatHub.js'));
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

function syncOperatorIdentity() {
  try {
    if (!sessionStore.isAuthenticated()) return;
    const nm = resolveUserDisplayName(null, sessionStore.getUser());
    if (nm && nm !== 'کاربر' && store.getState().settings.operatorName !== nm) {
      store.update((s) => {
        s.settings.operatorName = nm;
      }, 'همگام‌سازی نام اپراتور با حساب کاربری', ['settings']);
    }
  } catch { /* ignore */ }
}

function handleStateChange() {
  syncOperatorIdentity();
  const y = scrollY;
  renderCurrentView();
  const back = () => scrollTo(0, y);
  back();
  requestAnimationFrame(back);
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
        mod.accRepo.onPersistError?.(() => showToast('حافظه پر است؛ ذخیره نشد!', 'bad'));
      } else if (key === 'orders') {
        const mod = await loadOrdersEngineMod();
        mod.ordersMetaRepo.subscribe(handleStateChange);
      }
    } catch {
      subscribedRepos.delete(key);
    }
  }
}

function runLazyAction(loader, fn, label = 'در حال بارگذاری...') {
  showBusy(label);
  return Promise.resolve()
    .then(loader)
    .then((mod) => {
      hideBusy();
      return fn(mod);
    })
    .catch((err) => {
      hideBusy();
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
    openTeamChat:(o)=>runLazyAction(loadChatHubMod,(m)=>m.openChatHubModal(ctx,{initialTab:'team',standalone:true,initialTeamTab:o?.tab||'channels',initialChannelId:o?.channelId||'',initialPeer:o?.peer||''})),
    openTeamTasks: () =>
      runLazyAction(loadChatHubMod, (m) => m.openChatHubModal(ctx, { initialTab: 'team', standalone: true, initialTeamTab: 'tasks' })),
    openBulkMessaging: (seg) =>
      runLazyAction(loadBulkMessagingMod, (m) => m.openBulkMessagingModal(seg)),
    openSupportChat: () =>
      runLazyAction(loadChatHubMod, (m) => m.openChatHubModal(ctx, { initialTab: 'support', standalone: true })),
    openChatHub: () =>
      runLazyAction(loadChatHubMod, (m) => m.openChatHubModal(ctx, { initialTab: 'support' })),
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
    openConnStatus: () =>
      runLazyAction(() => import('./ui/connStatus.js'), (m) => m.openConnStatusSheet(ctx)),
    openGlobalSearch: () =>
      runLazyAction(loadGlobalSearchMod, (m) => m.openGlobalSearchSheet(ctx)),
    rerenderCurrentView: () => renderCurrentView(),
    refreshHeaderBadges: () => updateHeaderAndBadges(),
    syncAiSupervisorBadge: (b) => paintAiSupBadge(b),
    refreshConnectionBadge,
    applyShellPreferences,
  },
};

let themeEnginePromise = null;
let typoPrefsPromise = null;
let lastAndroidMonitorUid = '';
function stopAndroidMonitorIfAccountChanged() {
  const curUid = sessionStore.isAuthenticated()
    ? String(sessionStore.getUser()?.id || sessionStore.getUser()?.email || '').trim().toLowerCase()
    : '';
  if (lastAndroidMonitorUid && curUid !== lastAndroidMonitorUid) {
    try {
      window.EmperorAndroid?.stopCallMonitor?.();
    } catch {
    }
  }
  lastAndroidMonitorUid = curUid;
}
function syncTypography() {
  stopAndroidMonitorIfAccountChanged();
  typoPrefsPromise = typoPrefsPromise || import('./services/typographyPrefs.js');
  typoPrefsPromise.then((m) => m.syncTypographyForCurrentAccount()).catch(() => {});
}
function applyTheme() {
  syncTypography();
  themeEnginePromise = themeEnginePromise || import('./core/themeEngine.js');
  themeEnginePromise
    .then(({ applyThemeAppearance, readSavedThemePrefs }) => {
      const s = store.getState().settings || {};
      const saved = readSavedThemePrefs();
      const preset = saved.hasSavedPreset ? saved.preset : (s.themePreset || 'burgundy');
      const customColor = saved.hasSavedCustom ? saved.customColor : (s.themeCustomColor || '#500719');
      const motionMode = saved.hasSavedMotion
        ? saved.motionMode
        : (s.motionMode || (typeof s.motion3d === 'boolean' ? (s.motion3d ? 'full' : 'off') : 'full'));
      applyThemeAppearance({ themeMode: s.theme || 'light', preset, customColor, motionMode });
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
        if ((c.followUpDate && c.followUpDate <= todayIso) || (c.missed && (!c.date || c.date === todayIso))) {
          openFollowUps += 1;
        }
      }
    }
  } else {
    missed = mc.missedCallsCount || 0;
    openFollowUps = mc.openFollowUpsCount || 0;
  }

  let result;
  if (crmMod?.buildAllCustomerProfiles && crmMod?.countTodayOperatorTasks) {
    const profiles = crmMod.buildAllCustomerProfiles(state);
    const todayTasks = crmMod.countTodayOperatorTasks(profiles, state, { todayIso });
    const queueBuckets = crmMod.buildDailyCallQueue ? crmMod.buildDailyCallQueue(profiles) : {};
    const tfMissedToday =
      (queueBuckets.pbx_missed || []).filter((r) => String(r.reason || '').includes(todayIso)).length +
      (queueBuckets.telefonchy_in || []).filter((r) => String(r.reason || '').includes(todayIso)).length;
    let bdays = 0;
    for (let i = 0; i < profiles.length; i += 1) {
      if (profiles[i].daysToBirthday === 0) bdays += 1;
    }
    result = {
      activeCount,
      unshipped,
      queueCount: todayTasks.count,
      missed: Math.max(missed, tfMissedToday),
      bdays,
    };
  } else {
    let bdays = 0;
    if (!mc || mc.customersLoaded) {
      for (let i = 0; i < customers.length; i += 1) {
        const c = customers[i];
        if (!c || c.archived || !c.birthday) continue;
        const d = daysUntilJalaliBirthday(c.birthday);
        if (d === 0) bdays += 1;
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

let chatAlertsMod = null;
function updateHeaderAndBadges() {
  const state = store.getState();
  const role = store.getRoleState();

  const dateEl = document.getElementById('brand-date');
  if (dateEl) dateEl.textContent = todayLongPersian();

  const roleEl = document.getElementById('footer-role-pill');
  if (roleEl) roleEl.textContent = `نقش فعال: ${role.label}`;

  const opName = resolveUserDisplayName(state);
  const avatarEl = document.getElementById('user-menu-avatar');
  if (avatarEl) avatarEl.textContent = opName.charAt(0) || 'ک';
  const nameEl = document.getElementById('user-menu-name');
  if (nameEl) nameEl.textContent = opName.includes('@') ? opName.split('@')[0] : (opName.split(/\s+/)[0] || opName);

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
    crmCountEl.textContent = queueCount > 99 ? '۹۹+' : faNumber(queueCount);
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

  const tN = Number(openTasks || 0), sN = Number(openSupport || 0);
  const uChat = chatAlertsMod ? chatAlertsMod.countUnreadFromState(store.getState()) : 0;
  const setB = (id, n) => { const el = document.getElementById(id); if (el) { el.textContent = n > 99 ? '۹۹+' : faNumber(n); el.hidden = !n; } };
  const setCardB = (id, n, cls) => {
    const c = document.getElementById(id); if (!c) return;
    let b = c.querySelector('.today-chat-badge');
    if (n && !b) { b = document.createElement('span'); b.className = `today-chat-badge${cls}`; c.querySelector('.today-chat-arrow')?.remove(); c.appendChild(b); }
    if (b) { b.textContent = faNumber(n); b.hidden = !n; }
  };
  setB('chat-hub-unread-badge', tN + uChat);
  setB('support-hub-unread-badge', sN);
  setB('bnav-badge-support', sN);
  setB('bnav-badge-team', tN + uChat);
  setCardB('today-open-team-chat', tN + uChat, ' is-gold');
  setCardB('today-open-support-chat', sN, '');

  const setHidden = (id, hide) => {
    const el = document.getElementById(id);
    if (el) el.hidden = Boolean(hide);
  };
  setHidden('btn-quick-new-order', !hasPermission(role, 'orders.create'));
  setHidden('btn-chat-hub', !hasPermission(role, 'chat.use'));
  setHidden('btn-support-hub', !hasPermission(role, 'chat.use'));
  setHidden('btn-link-orders', !(hasPermission(role, 'o.review') || hasPermission(role, 'orders.create')));
  setHidden('btn-phone-lookup', !hasPermission(role, 'customers.view'));
  setHidden('btn-ai-supervisor', !isAiSupOwner());

  syncNavFromMap(role, queueCount);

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

function isAiSupOwner() {
  const u = sessionStore.isAuthenticated() ? sessionStore.getUser() : null;
  return Boolean(store.getState().settings.backendMode === 'rest' && u?.role === 'admin' && !u?.sid);
}
function paintAiSupBadge({ unread = 0, bad = 0 } = {}) {
  const n = Math.max(0, Number(unread) || 0);
  for (const id of ['ai-sup-badge', 'ai-sup-entry-badge']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.textContent = faNumber(n);
    el.hidden = !n;
    el.classList.toggle('is-bad', Number(bad) > 0 && n > 0);
  }
}
function pollAiSupBadge() {
  if (!isAiSupOwner() || document.visibilityState !== 'visible') return;
  import('./modules/aiSupervisorPanel.js').then((m) => m.fetchSupervisorBadge(store)).then((r) => { if (r?.ok) paintAiSupBadge(r); }).catch(() => {});
}

async function refreshConnectionBadge(opts = {}) {
  const localBanner = document.getElementById('local-mode-banner');
  const isLocal = store.getState().settings.backendMode !== 'rest';
  if (localBanner) localBanner.hidden = !isLocal;
  const m = await import('./ui/connStatus.js');
  await m.paintConnBadge({ isLocal, cached: Boolean(opts.cached), authed: sessionStore.isAuthenticated() });
}

const setUmLock=(on)=>document.body.classList.toggle('user-menu-open',on);
function closeUserMenu(){
  const p=document.getElementById('user-menu-popover'),g=document.getElementById('user-menu-backdrop'),b=document.getElementById('btn-user-menu');
  if(p)p.hidden=true;if(g)g.hidden=true;setUmLock(false);if(b)b.setAttribute('aria-expanded','false');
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
  root.innerHTML = `<section class="panel empty-state" aria-busy="true" aria-live="polite"><span class="small muted" data-loading-placeholder aria-hidden="true">…</span><strong>در حال بارگذاری ${esc(title)}...</strong><p class="small muted">${esc(subtitle)}</p></section>`;
  import('./ui/loader.js')
    .then(({ renderVideoLoaderHtml }) => {
      const placeholder = root.querySelector('[data-loading-placeholder]');
      if (placeholder) placeholder.outerHTML = renderVideoLoaderHtml({ size: 'md' });
    })
    .catch(() => {});
}

const routeSyncInFlight = new Map();
const routeSyncLastSuccess = new Map();

function syncRouteSectionInBackground(routeKey) {
  const state = store.getState();
  if (state.settings.backendMode !== 'rest' || !sessionStore.isAuthenticated()) return;
  const adapter = getActiveAdapter();
  if (typeof adapter.pullSection !== 'function') return;

  const syncKey = `${adapter.baseUrl || 'server'}:${routeKey || 'today'}`;
  if (routeSyncInFlight.has(syncKey)) return routeSyncInFlight.get(syncKey);
  const lastSuccess = routeSyncLastSuccess.get(syncKey) || 0;
  if (Date.now() - lastSuccess < 5000) return;

  const task = Promise.resolve()
    .then(() => adapter.pullSection(routeKey))
    .then((result) => {
      routeSyncLastSuccess.set(syncKey, Date.now());
      return result;
    })
    .catch(() => {
    })
    .finally(() => {
      if (routeSyncInFlight.get(syncKey) === task) routeSyncInFlight.delete(syncKey);
    });
  routeSyncInFlight.set(syncKey, task);
  return task;
}

function syncNavFromMap(role, queueCount = 0) {
  const pNav = document.getElementById('primary-nav');
  if (pNav && !pNav.dataset.built) {
    pNav.innerHTML = buildPrimaryNavHtml();
    pNav.dataset.built = '1';
  }
  pNav?.querySelectorAll('[data-route]').forEach((btn) => {
    const rk = btn.dataset.route;
    const def = ROUTES[rk];
    if (!def) return;
    btn.hidden = !hasPermission(role, def.permission);
    btn.classList.toggle('active', rk === currentRoute);
  });

  const bNav = document.getElementById('bottom-nav');
  if (bNav) {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const u = sessionStore.getUser()?.id || sessionStore.getUser()?.email || '';
    const res = buildBottomNavHtml(role, hasPermission, vw, currentRoute, u);
    const sig = `${u}:${role.role}:${vw <= 360 ? 'xs' : 'sm'}:${(loadBnavPref(u) || []).join(',')}`;
    if (bNav.dataset.sig !== sig) {
      bNav.innerHTML = res.html;
      bNav.dataset.sig = sig;
      bNav.dataset.bnavCols = String(res.cols);
    }
    bNav.querySelectorAll('[data-route]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.route === currentRoute);
    });
    const bnavMoreBtn = document.getElementById('bnav-more-btn');
    if (bnavMoreBtn) bnavMoreBtn.classList.toggle('active', !res.visibleRoutes.has(currentRoute));
    const bnavCrmBadge = document.getElementById('bnav-badge-crm');
    if (bnavCrmBadge) {
      bnavCrmBadge.textContent = queueCount > 99 ? '۹۹+' : faNumber(queueCount);
      bnavCrmBadge.hidden = queueCount === 0;
    }
  }
}

const routeHistoryStack = ['today'];

function navigate(rawRouteKey, { pushHistory = true } = {}) {
  const role = store.getRoleState();
  const routeKey = resolveRouteKey(rawRouteKey, role, hasPermission);
  const def = ROUTES[routeKey] || ROUTES.today;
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
  if (!root.__jpObs && typeof MutationObserver !== 'undefined') {
    const syncJp = () => {
      if (root.querySelector?.('input[data-jalali-date]:not([data-jalali-enhanced="1"])')) import('./ui/jalaliPicker.js').then((m) => m.enhanceJalaliDateInputs(root)).catch(() => {});
      if (root.querySelector?.('input[data-numeric]:not([data-num-enhanced="1"]),input[data-toman-input]:not([data-num-enhanced="1"]),input[type="tel"]:not([data-num-enhanced="1"]),input[data-digits-only]:not([data-num-enhanced="1"])')) import('./ui/numericInput.js').then((m) => m.enhanceNumericInputs(root)).catch(() => {});
    };
    (root.__jpObs = new MutationObserver(syncJp)).observe(root, { childList: true, subtree: true });
    syncJp();
  }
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
  if (document.querySelector('#app-dialog[open] [data-more-sheet="1"]')) {
    closeDialog();
    return;
  }
  runLazyAction(loadMobileMoreMod, (m) =>
    m.openMobileMoreSheetFromApp({ store, ctx, navigate, currentRoute })
  );
}

function bindGlobalEvents() {
  syncNavFromMap(store.getRoleState(), 0);
  const handleNavTap = (e) => {
    const moreBtn = e.target.closest('#bnav-more-btn');
    if (moreBtn) { openMobileMoreSheet(); return; }
    if (e.target.closest('[data-bnav-action="team-chat"]')) { if (hasPermission(store.getRoleState(), 'chat.use')) ctx.actions.openTeamChat(); return; }
    if (e.target.closest('[data-bnav-action="support-chat"]')) { if (hasPermission(store.getRoleState(), 'chat.use')) ctx.actions.openSupportChat(); return; }
    const routeBtn = e.target.closest('[data-route]');
    if (routeBtn) navigate(routeBtn.dataset.route);
  };
  document.getElementById('primary-nav')?.addEventListener('click', handleNavTap);
  document.getElementById('bottom-nav')?.addEventListener('click', handleNavTap);
  if (typeof window !== 'undefined') {
    let lastXs = window.innerWidth <= 360;
    window.addEventListener('resize', () => {
      const xs = window.innerWidth <= 360;
      if (xs !== lastXs) { lastXs = xs; updateHeaderAndBadges(); }
    });
  }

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
  document.getElementById('btn-chat-hub')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'chat.use')) return;
    ctx.actions.openTeamChat();
  });
  document.getElementById('btn-support-hub')?.addEventListener('click', () => {
    if (!hasPermission(store.getRoleState(), 'chat.use')) return;
    ctx.actions.openSupportChat();
  });
  document.getElementById('btn-link-orders')?.addEventListener('click', () => {
    const r = store.getRoleState();
    if (!(hasPermission(r, 'o.review') || hasPermission(r, 'orders.create'))) return;
    ctx.actions.openLinkOrdersModal();
  });
  document.getElementById('btn-ai-supervisor')?.addEventListener('click', () => {
    if (isAiSupOwner()) ctx.actions.openToolsSection('ai-supervisor');
  });
  document.getElementById('conn-status-btn')?.addEventListener('click', () => {
    ctx.actions.openConnStatus();
  });
  window.addEventListener('online', () => refreshConnectionBadge());
  window.addEventListener('offline', () => refreshConnectionBadge());
  window.addEventListener('emperor:synced', () => refreshConnectionBadge({ cached: true }));
  window.setInterval(() => {
    if (document.visibilityState === 'visible') { refreshConnectionBadge(); pollAiSupBadge(); }
  }, 60000);

  const userMenuBtn = document.getElementById('btn-user-menu');
  const userMenuPop = document.getElementById('user-menu-popover');
  const userMenuBg = document.getElementById('user-menu-backdrop');
  userMenuBg?.addEventListener('click', closeUserMenu);
  userMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!userMenuPop) return;
    if (userMenuPop.hidden) {
      renderUserMenuPopover();
      userMenuPop.hidden = false;
      if (userMenuBg) userMenuBg.hidden = false;
      setUmLock(true);
      userMenuBtn.setAttribute('aria-expanded', 'true');
      pushOverlayHistory('user-menu');
    } else closeUserMenu();
  });
  document.addEventListener('click', (e) => {
    if (userMenuPop && !userMenuPop.hidden && !e.target.closest('.user-menu-wrap,#user-menu-popover')) closeUserMenu();
    if (!e.target.closest('.mob-kebab-wrap')) document.querySelectorAll('.mob-kebab-menu.is-open').forEach((m) => m.classList.remove('is-open'));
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

  document.getElementById('dialog-close-btn')?.addEventListener('click', closeDialog);
  const dialog = document.getElementById('app-dialog');
  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog();
  });
  dialog?.addEventListener('close', () => {
    document.getElementById('bnav-more-btn')?.setAttribute('aria-expanded', 'false');
  });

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
  applyTheme();

  store.onPersistError?.((msg) => showToast(msg, 'bad'));

  const todayPreload = ROUTES.today.load();
  await store.hydrateFromIndexedDb?.();
  applyTheme();

  let reloginInProgress = false;
  window.__openLiveProfile=(raw)=>{
    if(!sessionStore.isAuthenticated())return;
    if(raw==='chat')return ctx.actions.openTeamChat?.();
    if(raw?.startsWith?.('chat:dm:'))return ctx.actions.openTeamChat?.({tab:'dms',peer:raw.slice(8)});
    if(raw?.startsWith?.('chat:ch:'))return ctx.actions.openTeamChat?.({tab:'channels',channelId:raw.slice(8)});
    if(raw==='unreported')return navigate('crm');
    const d=String(raw||'').replace(/\D+/g,'');
    if(d.length>=10)ctx.actions.openCustomerProfile(d);
  };
  sessionStore.onExpired((reason) => {
    try {
      window.EmperorAndroid?.stopCallMonitor?.();
    } catch {
    }
    syncTypography();
    refreshConnectionBadge();
    const expMsg = reason === 'unauthorized'
      ? 'از دستگاه دیگری وارد شده‌اید و این دستگاه خارج شد'
      : 'مدت اعتبار نشست به پایان رسید؛ لطفاً دوباره وارد شوید.';
    showToast(expMsg, 'warn');
    if (
      !reloginInProgress &&
      store.getState().settings.backendMode === 'rest' &&
      !document.getElementById('login-gate')
    ) {
      reloginInProgress = true;
      loadLoginGateMod()
        .then((m) => m.serverIsReachable().then((reachable) => (reachable ? m.requireLogin(expMsg) : null)))
        .catch(() => {})
        .finally(() => {
          reloginInProgress = false;
          refreshConnectionBadge();
          renderCurrentView();
          import('./ui/androidSetupWizard.js').then((m) => m.syncAndroidAccountSession?.(ctx)).catch(() => {});
          chatAlertsMod?.refreshMyTasks?.({triggerAlert:1,reason:'login'});
        });
    }
  });

  bindGlobalEvents();
  store.subscribe(handleStateChange);

  await todayPreload.catch(() => {});
  renderCurrentView();

  window.setTimeout(dismissBrandSplash, 35000);
  handleInviteRouteIfPresent()
    .then((activated) =>
      loadLoginGateMod().then((loginMod) =>
        loginMod.serverIsReachable().then(async (reachable) => {
          if (!activated && reachable && !sessionStore.isAuthenticated()) {
            dismissBrandSplash();
            await loginMod.requireLogin();
            syncOperatorIdentity();
            syncTypography();
            refreshConnectionBadge();
            renderCurrentView();
            import('./ui/androidSetupWizard.js').then((m) => m.maybeOpenAndroidSetupWizard(ctx)).catch(() => {});
            chatAlertsMod?.refreshMyTasks?.({triggerAlert:1,reason:'login'});
            return;
          }
          const adapter = getActiveAdapter();
          const syncFn = reachable && adapter.pull ? () => adapter.pull() : null;
          const { runBootProgress } = await import('./ui/bootProgress.js');
          await runBootProgress({ store, syncFn });
          syncOperatorIdentity();
          renderCurrentView();
          dismissBrandSplash();
          refreshConnectionBadge();
          autoDetectDockerServer();
          import('./ui/androidSetupWizard.js').then((m) => m.maybeOpenAndroidSetupWizard(ctx)).catch(() => {});
        })
      )
    )
    .catch(() => {
      dismissBrandSplash();
      refreshConnectionBadge();
    });

  scheduleIdle(() => {
    import('./services/messaging.js').then((m) => m.installMessageLinkLogger()).catch(() => {});
    import('./core/swRegister.js').then((m) => m.registerAppServiceWorker()).catch(() => {});
    import('./ui/connStatus.js').then((m) => m.noteBootBuild()).catch(() => {});
    import('./services/liveSync.js').then((m) => m.startLiveSync()).catch(() => {});
    import('./ui/deviceApproval.js').then((m)=>m.startDeviceApprovalWatcher()).catch(()=>{});
    import('./services/liveCalls.js').then((m)=>m.startLiveCalls(ctx)).catch(()=>{});
    import('./ui/chatAlerts.js').then((m)=>{ chatAlertsMod = m; updateHeaderAndBadges(); return m.startChatAlerts(ctx); }).catch(()=>{});
    import('./core/tiers.js').then((m) => m.bindGlobalTierBadgeHandler()).catch(() => {});
    loadFloatingWidgetMod()
      .then((m) => m.initFloatingWidget(ctx))
      .catch(() => {});
    import('./ui/soundFx.js')
      .then((m) => m.installGlobalUiSounds())
      .catch(() => {});
    import('./services/uiTelemetry.js').then((m) => m.initUiTelemetry(store)).catch(() => {});
    pollAiSupBadge();
    ROUTES.today.load()
      .then((m) => m.syncTodayReminderBadgeAndNotify?.(ctx, { notifyOnce: true }))
      .catch(() => {});
  }, 1500);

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
