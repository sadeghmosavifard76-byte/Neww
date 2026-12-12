/** نقطه ورود اصلی سامانه «امپراطور چرم» */
import { APP_CONFIG } from '../config/app.config.js';
import { store } from './core/store.js';
import { esc, hasPermission, can, sessionStore } from './core/security.js';
import { faNumber, todayLongPersian, daysUntilJalaliBirthday, toJalaliISO } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { showToast, closeDialog, openDialog } from './ui/feedback.js';
import { serverIsReachable, requireLogin, logoutAndReload } from './ui/loginGate.js';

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
  data: { permission: 'today.view', title: 'پشتیبان و سرور', exportName: 'renderDataBackupView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'calls', 'parcels', 'expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog'], load: () => loadModule('mod:data', () => import('./modules/dataBackup.js')) },
  tools: { permission: 'today.view', title: 'تیم و تنظیمات', exportName: 'renderToolsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'legacyArchive', 'auditLog'], load: () => loadModule('mod:tools', () => import('./modules/tools.js')) },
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
    openDataBackupSection: (cardKey, opts) =>
      runLazyAction(loadDataBackupMod, (m) => {
        m.openDataBackupCard(cardKey || 'sync', opts);
        navigate('data');
      }),
    openToolsSection: (cardKey) => {
      if (['auth', 'status', 'sync', 'backup', 'migration', 'archive', 'server', 'advanced', 'account', 'hygiene'].includes(cardKey)) {
        return ctx.actions.openDataBackupSection(cardKey);
      }
      return runLazyAction(loadToolsMod, (m) => {
        m.openToolsCard(cardKey || 'perms');
        navigate('tools');
      });
    },
    openWidgetSettings: (tab) =>
      runLazyAction(loadFloatingWidgetMod, (m) => m.openMyWidgetSettings(tab || 'icons')),
    openSupabaseSync: () =>
      runLazyAction(loadSupabaseSyncMod, (m) => m.openSupabaseCustomerSyncModal(ctx)),
    rerenderCurrentView: () => renderCurrentView(),
    refreshConnectionBadge,
    applyShellPreferences,
  },
};

function applyTheme() {
  const theme = store.getState().settings.theme || 'light';
  document.documentElement.dataset.theme = theme;
}

function applyShellPreferences() {
  const state = store.getState();
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const dialEnabled = dial.enabled !== false;
  const dialRight = dial.side === 'right';
  const wrap = document.getElementById('quick-dial-wrap');
  if (wrap) {
    wrap.hidden = !dialEnabled;
    wrap.classList.toggle('quick-dial-right', dialRight);
  }
  document.body.classList.toggle('has-quick-dial', dialEnabled);
  document.body.classList.toggle('quick-dial-side-right', dialEnabled && dialRight);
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
    let queueCount = 0;
    for (const list of Object.values(queueBuckets)) queueCount += list.length;
    let bdays = 0;
    for (let i = 0; i < profiles.length; i += 1) {
      if (profiles[i].daysToBirthday !== null && profiles[i].daysToBirthday <= 3) bdays += 1;
    }
    result = { activeCount, unshipped, queueCount, missed: missed + queueBuckets.pbx_missed.length, bdays };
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

  const { unshipped, missed, bdays } = computeUrgentCountsFast(state);

  const chips = [];
  if (cfg.showUnshipped && unshipped > 0) {
    chips.push(`<button type="button" class="pill pill-warn" data-urg-go="packing">📦 ${faNumber(unshipped)} سفارش ارسال‌نشده</button>`);
  }
  if (cfg.showMissed && missed > 0) {
    chips.push(`<button type="button" class="pill pill-bad" data-urg-queue="pbx_missed">📵 ${faNumber(missed)} تماس از دست رفته</button>`);
  }
  if (cfg.showBirthdays && bdays > 0) {
    chips.push(`<button type="button" class="pill pill-gold" data-urg-queue="birthday">🎂 ${faNumber(bdays)} تولد نزدیک</button>`);
  }

  if (!chips.length) {
    el.hidden = true;
    return;
  }

  el.hidden = false;
  el.innerHTML = `
    <div class="toolbar urgent-chips">
      <strong>🔔 یادآور فوری:</strong>
      ${chips.join('')}
    </div>
    <button type="button" class="btn btn-sm" id="urg-dismiss" aria-label="بستن یادآور">بستن ✕</button>
  `;

  el.querySelectorAll('[data-urg-go]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.urgGo));
  });
  el.querySelectorAll('[data-urg-queue]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openCrmQueueBucket(btn.dataset.urgQueue));
  });
  el.querySelector('#urg-dismiss')?.addEventListener('click', () => {
    urgentBannerDismissed = true;
    el.hidden = true;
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

  const crmCountEl = document.getElementById('nav-count-crm');
  if (crmCountEl) {
    crmCountEl.textContent = faNumber(queueCount);
    crmCountEl.hidden = queueCount === 0;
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

  // اعمال نمایش دکمه‌های ناوبری بر اساس نقش کاربری
  document.querySelectorAll('[data-route]').forEach((btn) => {
    const routeKey = btn.dataset.route;
    const def = ROUTES[routeKey];
    if (!def) return;
    const allowed = hasPermission(role, def.permission);
    btn.hidden = !allowed;
    btn.classList.toggle('active', routeKey === currentRoute);
  });

  const widgetMod = moduleCache.get('mod:floatingWidget');
  if (widgetMod?.syncFloatingWidgetBadge) {
    widgetMod.syncFloatingWidgetBadge();
  }
}

async function refreshConnectionBadge() {
  const btn = document.getElementById('conn-status-btn');
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  if (!dot || !label) return;
  const state = store.getState();
  const isLocal = state.settings.backendMode !== 'rest';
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
  const state = store.getState();
  const role = store.getRoleState();
  const isAdmin = role.role === 'admin' || can(role, 'admin.roles');
  const sessUser = sessionStore.getUser();
  const opName = state.settings.operatorName || 'همکار';
  const matchedUser = (state.users || []).find(
    (u) => (u.name || '').trim().toLowerCase() === opName.trim().toLowerCase()
  );
  const email = sessUser?.email || matchedUser?.email || '';
  const isRest = state.settings.backendMode === 'rest';
  const isAuthed = sessionStore.isAuthenticated();

  pop.innerHTML = `
    <div class="um-head">
      <div class="um-avatar" aria-hidden="true">${esc(opName.trim().charAt(0) || 'ک')}</div>
      <div class="um-ident">
        <strong>${esc(opName)}</strong>
        ${email ? `<span class="um-email ltr">${esc(email)}</span>` : ''}
        <span class="pill pill-gold um-role">${esc(role.label)}</span>
      </div>
    </div>
    <div class="um-list">
      <button type="button" class="um-item" id="um-data-backup" role="menuitem"><span>💾</span><span>پشتیبان و سرور</span></button>
      <button type="button" class="um-item" id="um-account" role="menuitem"><span>⚙️</span><span>تیم و تنظیمات</span></button>
      ${
        isAdmin
          ? `<button type="button" class="um-item" id="um-members" role="menuitem"><span>👥</span><span>اعضا و دسترسی‌ها</span></button>
             <button type="button" class="um-item" id="um-audit" role="menuitem"><span>📜</span><span>گزارش فعالیت‌ها</span></button>`
          : ''
      }
      <hr class="divider" />
      <button type="button" class="um-item um-danger" id="um-logout" role="menuitem">
        <span>🚪</span><span>${isRest && !isAuthed ? 'ورود به حساب سرور' : 'خروج از حساب'}</span>
      </button>
    </div>
  `;

  pop.querySelector('#um-data-backup')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openDataBackupSection('status');
  });
  pop.querySelector('#um-account')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('perms');
  });
  pop.querySelector('#um-members')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('perms');
  });
  pop.querySelector('#um-audit')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('audit');
  });
  pop.querySelector('#um-logout')?.addEventListener('click', () => {
    closeUserMenu();
    if (sessionStore.isAuthenticated()) {
      logoutAndReload();
    } else if (store.getState().settings.backendMode === 'rest') {
      ctx.actions.openDataBackupSection('status');
    } else {
      ctx.actions.openToolsSection('role');
      showToast('برای تغییر کاربر یا خروج، نام و نقش را از بخش «نام و نقش شما» تغییر دهید.', 'ok');
    }
  });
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

function navigate(routeKey) {
  const def = ROUTES[routeKey] || ROUTES.today;
  const role = store.getRoleState();
  if (!hasPermission(role, def.permission)) {
    showToast('سطح دسترسی فعلی اجازه مشاهده این بخش را ندارد.', 'warn');
    return;
  }
  currentRoute = routeKey;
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
  const role = store.getRoleState();
  const isDark = (store.getState().settings.theme || 'light') === 'dark';
  const hasRoute = (r) => ROUTES[r] && hasPermission(role, ROUTES[r].permission);
  const tileBtn = ({ icon, title, attr = '', id = '' }) => `
    <button type="button" class="old-menu-tile" ${id ? `id="${id}"` : ''} ${attr}>
      <span class="old-menu-ic" aria-hidden="true">${icon}</span>
      <span class="old-menu-lbl">${esc(title)}</span>
    </button>
  `;

  const catHead = (icon, title) => `
    <div class="old-cat-head">
      <span class="old-cat-gem" aria-hidden="true">◆</span>
      <span class="old-cat-ic" aria-hidden="true">${icon}</span>
      <span class="old-cat-lbl">${esc(title)}</span>
      <span class="old-cat-line" aria-hidden="true"></span>
    </div>
  `;

  openDialog({
    title: '☰ بیشتر — همه بخش‌ها به تفکیک موضوع',
    html: `
      <div class="old-menu-sheet">
        ${catHead('📮', 'سفارش‌ها و ارسال و پست')}
        <div class="old-menu-grid">
          ${tileBtn({ icon: '➕', title: 'ثبت سفارش جدید', attr: 'data-more-dial="new-order"' })}
          ${tileBtn({ icon: '📥', title: 'ورود سفارش از اکسل', attr: 'data-more-dial="import-excel"' })}
          ${tileBtn({ icon: '🔗', title: 'سفارش‌های لینکی', id: 'more-link-orders' })}
          ${hasRoute('parcels') ? tileBtn({ icon: '📮', title: 'ارسال و پست', attr: 'data-more-go="parcels"' }) : ''}
          ${tileBtn({ icon: '📄', title: 'ورود رسید پستی', attr: 'data-more-dial="import-receipt"' })}
        </div>

        ${catHead('👥', 'مشتری‌ها و ارتباط با مشتری')}
        <div class="old-menu-grid">
          ${hasRoute('customers') ? tileBtn({ icon: '👥', title: 'مشتری‌ها', attr: 'data-more-go="customers"' }) : ''}
          ${tileBtn({ icon: '🔍', title: 'جستجو با تلفن', attr: 'data-more-dial="phone-lookup"' })}
          ${tileBtn({ icon: '☎️', title: 'ثبت تماس و یادآور', attr: 'data-more-dial="new-call"' })}
          ${tileBtn({ icon: '📨', title: 'پیام انبوه', attr: 'data-more-dial="bulk-msg"' })}
          ${tileBtn({ icon: '🎧', title: 'میز پشتیبانی', attr: 'data-more-dial="support-chat"' })}
          ${tileBtn({ icon: '💬', title: 'چت تیمی و وظایف', attr: 'data-more-dial="team-chat"' })}
        </div>

        ${catHead('📊', 'گزارش‌ها و حسابداری')}
        <div class="old-menu-grid">
          ${hasRoute('analytics') ? tileBtn({ icon: '📊', title: 'گزارش‌ها و آمار', attr: 'data-more-go="analytics"' }) : ''}
          ${hasRoute('accounting') ? tileBtn({ icon: '🧮', title: 'حسابداری و کمیسیون', attr: 'data-more-go="accounting"' }) : ''}
        </div>

        ${catHead('💾', 'پشتیبان، سرور و تنظیمات')}
        <div class="old-menu-grid">
          ${hasRoute('data') ? tileBtn({ icon: '💾', title: 'پشتیبان و سرور', attr: 'data-more-go="data"' }) : ''}
          ${hasRoute('tools') ? tileBtn({ icon: '⚙️', title: 'تیم و تنظیمات', attr: 'data-more-go="tools"' }) : ''}
          ${tileBtn({ icon: '✨', title: 'ویجت من', id: 'more-widget-cfg' })}
          ${tileBtn({ icon: isDark ? '☀️' : '🌙', title: isDark ? 'حالت روشن' : 'حالت تاریک', id: 'more-theme-toggle' })}
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelectorAll('[data-more-dial]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.moreDial;
          close();
          if (act === 'phone-lookup') ctx.actions.openPhoneLookup();
          else if (act === 'new-order') ctx.actions.openOrderForm();
          else if (act === 'import-excel') ctx.actions.openExcelImport();
          else if (act === 'new-call') ctx.actions.openCallForm();
          else if (act === 'import-receipt') ctx.actions.openReceiptImport();
          else if (act === 'bulk-msg') ctx.actions.openBulkMessaging();
          else if (act === 'support-chat') ctx.actions.openSupportChat();
          else if (act === 'team-chat') ctx.actions.openTeamChat();
        });
      });
      body.querySelectorAll('[data-more-go]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          navigate(btn.dataset.moreGo);
        });
      });
      body.querySelector('#more-link-orders')?.addEventListener('click', () => {
        close();
        ctx.actions.openLinkOrdersModal();
      });
      body.querySelector('#more-widget-cfg')?.addEventListener('click', () => {
        close();
        ctx.actions.openWidgetSettings('icons');
      });
      body.querySelector('#more-theme-toggle')?.addEventListener('click', () => {
        store.update((s) => {
          s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
        });
        close();
      });
    },
  });
}

function bindGlobalEvents() {
  // Navigation
  document.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  document.getElementById('bnav-more-btn')?.addEventListener('click', openMobileMoreSheet);
  document.getElementById('btn-phone-lookup')?.addEventListener('click', () => ctx.actions.openPhoneLookup());
  document.getElementById('btn-alerts-bell')?.addEventListener('click', () => {
    urgentBannerDismissed = !urgentBannerDismissed;
    renderUrgentBanner();
    const banner = document.getElementById('urgent-banner');
    if (!urgentBannerDismissed && banner?.hidden) {
      showToast('هشدار فوری یا یادآوری بازی ثبت نشده است ✔', 'ok');
      urgentBannerDismissed = true;
    }
  });
  document.getElementById('btn-quick-new-order')?.addEventListener('click', () => ctx.actions.openOrderForm());
  document.getElementById('btn-team-chat')?.addEventListener('click', () => ctx.actions.openTeamChat());
  document.getElementById('btn-support-chat')?.addEventListener('click', () => ctx.actions.openSupportChat());
  document.getElementById('btn-link-orders')?.addEventListener('click', () => ctx.actions.openLinkOrdersModal());
  document.getElementById('conn-status-btn')?.addEventListener('click', () => {
    ctx.actions.openDataBackupSection('status');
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
    } else {
      closeUserMenu();
    }
  });
  document.addEventListener('click', (e) => {
    if (!userMenuPop || userMenuPop.hidden) return;
    if (!e.target.closest('.user-menu-wrap')) closeUserMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeUserMenu();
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
    if (act === 'phone-lookup') ctx.actions.openPhoneLookup();
    else if (act === 'new-order') ctx.actions.openOrderForm();
    else if (act === 'import-excel') ctx.actions.openExcelImport();
    else if (act === 'new-call') ctx.actions.openCallForm();
    else if (act === 'import-receipt') ctx.actions.openReceiptImport();
    else if (act === 'bulk-msg') ctx.actions.openBulkMessaging();
    else if (act === 'support-chat') ctx.actions.openSupportChat();
    else if (act === 'team-chat') ctx.actions.openTeamChat();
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

async function bootstrap() {
  // نمایش فوری و صریح هرگونه خطا در ذخیره‌سازی IndexedDB / مرورگر (هرگز بی‌صدا رد نشود)
  store.onPersistError?.((msg) => showToast(msg, 'bad'));

  // بارگذاری موازی ماژول صفحه «امروز» و داده‌های محلی IndexedDB (بدون مسدود کردن با شبکه یا CRM)
  const todayPreload = ROUTES.today.load();
  await store.hydrateFromIndexedDb?.();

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
      serverIsReachable()
        .then((reachable) => (reachable ? requireLogin() : null))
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
  serverIsReachable()
    .then(async (reachable) => {
      if (reachable && !sessionStore.isAuthenticated()) {
        dismissBrandSplash();
        await requireLogin();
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
    .catch(() => {
      dismissBrandSplash();
      refreshConnectionBadge();
    });

  // بارگذاری تنبل شنونده‌های عمومی و ویجت شناور در زمان بی‌کاری پس از نمایش صفحه اول
  scheduleIdle(() => {
    import('./services/messaging.js').then((m) => m.installMessageLinkLogger()).catch(() => {});
    import('./core/tiers.js').then((m) => m.bindGlobalTierBadgeHandler()).catch(() => {});
    loadFloatingWidgetMod()
      .then((m) => m.initFloatingWidget(ctx))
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
