/**
 * نقطه ورود اصلی سامانه «امپراطور چرم» (App Bootstrapper)
 *
 * مسئولیت‌ها:
 * - مسیریابی (Routing) تمیز بین ماژول‌ها با بررسی مجوزهای RBAC
 * - همگام‌سازی نشانگرهای شمارنده (Badges)، نوار هشدار فوری و وضعیت اتصال سرور
 * - مدیریت تم روشن/تاریک، دکمه دسترسی سریع (Quick Dial)، پاک‌سازی خودکار عکس‌های بالای ۹۰ روز و پنجره مودال
 */

import { store } from './core/store.js';
import { crmRepo, buildAllCustomerProfiles, buildDailyCallQueue } from './core/crmEngine.js';
import { accRepo } from './core/accountingEngine.js';
import { ordersMetaRepo } from './core/ordersEngine.js';
import { bindGlobalTierBadgeHandler } from './core/tiers.js';
import { esc, hasPermission, can, sessionStore } from './core/security.js';
import { faNumber, todayLongPersian } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { exportFullBackupJson } from './services/importExport.js';
import { purgeExpiredOrderPhotos } from './services/photoStore.js';
import { showToast, closeDialog, openDialog } from './ui/feedback.js';
import { serverIsReachable, requireLogin, logoutAndReload } from './ui/loginGate.js';

import { renderTodayView } from './modules/today.js';
import {
  renderOrdersView,
  applyOrdersFilterFromOverview,
  openOrderFormModal,
  openOrderDetailModal,
  openMessageCenterModal,
  openBarcodeQueueModal,
  openLinkOrdersModal,
  openExcelImportModal,
} from './modules/orders.js';
import { renderPackingView } from './modules/packing.js';
import { renderParcelsView, openReceiptImportModal } from './modules/parcels.js';
import { renderCustomersView, setCustomersSubTab } from './modules/customers.js';
import { openCustomerProfileModal, refreshOpenCustomerProfile } from './modules/customerProfileModal.js';
import { renderCrmView, openCallFormModal, setCrmInitialState } from './modules/crm.js';
import { renderAnalyticsView } from './modules/analytics.js';
import { renderAccountingView, openOrderFinancialModal } from './modules/accounting.js';
import { renderToolsView, openToolsCard } from './modules/tools.js';
import { openTeamChatModal } from './modules/teamChat.js';
import { openBulkMessagingModal } from './modules/bulkMessaging.js';
import { openSupportChatModal } from './modules/supportChat.js';
import { openQuickPhoneLookupModal } from './modules/phoneLookup.js';
import {
  initFloatingWidget,
  openMyWidgetSettings,
  syncFloatingWidgetBadge,
} from './modules/floatingWidget.js';

const ROUTES = Object.freeze({
  today: { permission: 'today.view', render: renderTodayView, title: 'امروز' },
  orders: { permission: 'orders.view', render: renderOrdersView, title: 'سفارش‌ها' },
  packing: { permission: 'packing.view', render: renderPackingView, title: 'بسته‌بندی و ارسال' },
  parcels: { permission: 'parcels.view', render: renderParcelsView, title: 'کد رهگیری' },
  customers: { permission: 'customers.view', render: renderCustomersView, title: 'مشتریان و باشگاه' },
  crm: { permission: 'crm.view', render: renderCrmView, title: 'CRM و تماس‌ها' },
  analytics: { permission: 'analytics.view', render: renderAnalyticsView, title: 'نمای کلی و تحلیل' },
  accounting: { permission: 'accounting.view', render: renderAccountingView, title: 'حسابداری' },
  tools: { permission: 'today.view', render: renderToolsView, title: 'ابزارها و امنیت' },
});

let currentRoute = 'today';
let urgentBannerDismissed = true;

const ctx = {
  store,
  toast: showToast,
  navigate,
  actions: {
    openOrderForm: (id, opts) => openOrderFormModal(ctx, id, opts),
    openOrderDetail: (id) => openOrderDetailModal(ctx, id),
    openOrdersFiltered: (preset) => {
      applyOrdersFilterFromOverview(preset || {});
      navigate('orders');
    },
    openOrderFinancial: (id) => openOrderFinancialModal(ctx, id),
    openMessageCenter: (opts) => openMessageCenterModal(ctx, opts),
    openBarcodeQueue: () => openBarcodeQueueModal(ctx),
    openLinkOrdersModal: () => openLinkOrdersModal(ctx),
    openExcelImport: () => openExcelImportModal(ctx),
    openCallForm: (preset) => openCallFormModal(ctx, preset),
    openCustomerProfile: (phone) => openCustomerProfileModal(ctx, phone),
    openCrmQueueBucket: (bucket) => {
      setCrmInitialState('calls', bucket || 'all');
      navigate('crm');
    },
    openCrmImportTab: () => {
      setCrmInitialState('import', 'all');
      navigate('crm');
    },
    openPhoneLookup: (q) => openQuickPhoneLookupModal(ctx, q),
    openReceiptImport: () => openReceiptImportModal(ctx),
    openTeamChat: () => openTeamChatModal(ctx, 'channels'),
    openTeamTasks: () => openTeamChatModal(ctx, 'tasks'),
    openBulkMessaging: (seg) => openBulkMessagingModal(seg),
    openSupportChat: () => openSupportChatModal(ctx),
    openCustomerNotes: () => {
      setCustomersSubTab('notes');
      navigate('customers');
    },
    openToolsSection: (cardKey) => {
      openToolsCard(cardKey);
      navigate('tools');
    },
    openWidgetSettings: (tab) => openMyWidgetSettings(tab || 'icons'),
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

function renderUrgentBanner() {
  const el = document.getElementById('urgent-banner');
  if (!el) return;
  const state = store.getState();
  const cfg = state.settings.alerts || { enabled: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  if (!cfg.enabled || urgentBannerDismissed) {
    el.hidden = true;
    return;
  }

  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshipped = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing').length;
  const profiles = buildAllCustomerProfiles(state);
  const queueBuckets = buildDailyCallQueue(profiles);
  const missed = state.calls.filter((c) => c.missed && !c.followUpDone).length + queueBuckets.pbx_missed.length;
  const bdays = profiles.filter((p) => p.daysToBirthday !== null && p.daysToBirthday <= 3).length;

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

  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshippedCount = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing').length;
  const profiles = buildAllCustomerProfiles(state);
  const queueBuckets = buildDailyCallQueue(profiles);
  const queueCount = Object.values(queueBuckets).reduce((acc, list) => acc + list.length, 0);
  const newLinks = state.linkOrders.filter((l) => l.status === 'new').length;
  const openTasks = (state.teamChat?.tasks || []).filter((t) => !t.done).length;
  const openSupport = (state.supportChat?.threads || []).filter((t) => !t.resolved).length;

  const ordCountEl = document.getElementById('nav-count-orders');
  if (ordCountEl) ordCountEl.textContent = faNumber(activeOrders.length);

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

  const missedCount =
    state.calls.filter((c) => c.missed && !c.followUpDone).length + queueBuckets.pbx_missed.length;
  const bdaysCount = profiles.filter((p) => p.daysToBirthday !== null && p.daysToBirthday <= 3).length;
  const urgentTotal = unshippedCount + missedCount + bdaysCount;
  const bellBadge = document.getElementById('alerts-bell-badge');
  if (bellBadge) {
    bellBadge.textContent = faNumber(urgentTotal);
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

  syncFloatingWidgetBadge();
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
      ${
        isAdmin
          ? `<button type="button" class="um-item" id="um-members" role="menuitem"><span>👥</span><span>اعضا و دسترسی‌ها</span></button>
             <button type="button" class="um-item" id="um-audit" role="menuitem"><span>📜</span><span>آمار فعالیت‌ها</span></button>`
          : ''
      }
      <button type="button" class="um-item" id="um-sync-now" role="menuitem"><span>🔄</span><span>همگام‌سازی همین الان</span></button>
      <button type="button" class="um-item" id="um-download-backup" role="menuitem"><span>⬇️</span><span>دانلود بکاپ</span></button>
      <button type="button" class="um-item" id="um-daily-backups" role="menuitem"><span>💾</span><span>بکاپ‌های روزانه</span></button>
      <hr class="divider" />
      <button type="button" class="um-item um-danger" id="um-logout" role="menuitem">
        <span>🚪</span><span>${isRest && !isAuthed ? 'ورود به حساب سرور' : 'خروج از حساب'}</span>
      </button>
    </div>
  `;

  pop.querySelector('#um-members')?.addEventListener('click', () => {
    closeUserMenu();
    openToolsCard('perms');
    navigate('tools');
  });
  pop.querySelector('#um-audit')?.addEventListener('click', () => {
    closeUserMenu();
    openToolsCard('audit');
    navigate('tools');
  });
  pop.querySelector('#um-daily-backups')?.addEventListener('click', () => {
    closeUserMenu();
    openToolsCard('backup');
    navigate('tools');
  });
  pop.querySelector('#um-download-backup')?.addEventListener('click', () => {
    closeUserMenu();
    exportFullBackupJson(store.getState());
    showToast('فایل پشتیبان دانلود شد.', 'ok');
  });
  pop.querySelector('#um-sync-now')?.addEventListener('click', async () => {
    closeUserMenu();
    try {
      const adapter = getActiveAdapter();
      if (store.getState().settings.backendMode === 'rest') {
        if (!sessionStore.isAuthenticated()) {
          showToast('ابتدا وارد حساب سرور شوید.', 'warn');
          openToolsCard('sync');
          navigate('tools');
          return;
        }
        await adapter.pull();
        const res = await adapter.push();
        showToast(res.message || 'همگام‌سازی انجام شد.', 'ok');
      } else {
        const res = await adapter.push();
        showToast(res.message || 'نسخه پشتیبان محلی ذخیره شد.', 'ok');
      }
      refreshConnectionBadge();
    } catch (err) {
      showToast(`خطا در همگام‌سازی: ${err.message}`, 'bad');
    }
  });
  pop.querySelector('#um-logout')?.addEventListener('click', () => {
    closeUserMenu();
    if (sessionStore.isAuthenticated() || store.getState().settings.backendMode === 'rest') {
      logoutAndReload();
    } else if (store.getState().settings.backendMode === 'rest') {
      openToolsCard('sync');
      navigate('tools');
    } else {
      openToolsCard('role');
      navigate('tools');
      showToast('برای تغییر کاربر یا خروج، نام و نقش را از بخش «نام و نقش شما» تغییر دهید.', 'ok');
    }
  });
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
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderCurrentView() {
  applyTheme();
  applyShellPreferences();
  updateHeaderAndBadges();
  const root = document.getElementById('view-root');
  if (!root) return;
  const def = ROUTES[currentRoute] || ROUTES.today;
  def.render(root, ctx);
}

const MORE_ROUTE_META = Object.freeze({
  parcels: { icon: '📮', title: 'کد رهگیری پست', desc: 'ثبت، پیگیری و ارسال کد مرسوله' },
  customers: { icon: '👥', title: 'مشتریان و باشگاه', desc: 'پرونده، تولدها، امتیاز و یادداشت' },
  analytics: { icon: '📊', title: 'نمای کلی و تحلیل', desc: 'نمودار فروش، شهرها و عملکرد' },
  accounting: { icon: '🧮', title: 'حسابداری', desc: 'درآمد، هزینه‌ها و سود خالص' },
  tools: { icon: '⚙️', title: 'ابزارها و امنیت', desc: 'اتصال سرور، پشتیبان و دسترسی‌ها' },
});

function openMobileMoreSheet() {
  const role = store.getRoleState();
  const isDark = (store.getState().settings.theme || 'light') === 'dark';
  const extraRoutes = ['parcels', 'customers', 'analytics', 'accounting', 'tools'].filter((r) =>
    hasPermission(role, ROUTES[r].permission)
  );
  const routeCards = extraRoutes
    .map((r) => {
      const m = MORE_ROUTE_META[r] || { icon: '📌', title: ROUTES[r].title, desc: 'مشاهده بخش' };
      return `
        <button type="button" class="more-card" data-more-go="${esc(r)}">
          <span class="more-ic" aria-hidden="true">${m.icon}</span>
          <strong class="more-title">${esc(m.title)}</strong>
          <span class="more-desc">${esc(m.desc)}</span>
        </button>
      `;
    })
    .join('');

  const quickActionsHtml = `
    <div class="more-section-title">⚡ ثبت و دسترسی سریع</div>
    <div class="more-quick-grid">
      <button type="button" class="dial-action dial-tile" data-more-dial="new-order">
        <span class="dial-circle" aria-hidden="true">🛍️</span>
        <span class="dial-label">ثبت سفارش</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="phone-lookup">
        <span class="dial-circle" aria-hidden="true">🔍</span>
        <span class="dial-label">استعلام شماره</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="import-excel">
        <span class="dial-circle" aria-hidden="true">📥</span>
        <span class="dial-label">ورود اکسل</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="new-call">
        <span class="dial-circle" aria-hidden="true">☎️</span>
        <span class="dial-label">ثبت تماس</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="import-receipt">
        <span class="dial-circle" aria-hidden="true">📄</span>
        <span class="dial-label">رسید پست</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="bulk-msg">
        <span class="dial-circle" aria-hidden="true">💬</span>
        <span class="dial-label">پیام انبوه</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="support-chat">
        <span class="dial-circle" aria-hidden="true">🎧</span>
        <span class="dial-label">پشتیبانی</span>
      </button>
      <button type="button" class="dial-action dial-tile" data-more-dial="team-chat">
        <span class="dial-circle" aria-hidden="true">👥</span>
        <span class="dial-label">چت تیمی</span>
      </button>
    </div>
  `;

  openDialog({
    title: 'منو و دسترسی سریع',
    html: `
      <div class="more-sheet-banner">
        <img src="./assets/emperor-logo.webp" alt="" class="more-sheet-logo" width="38" height="38" />
        <div>
          <strong>امپراطور چرم</strong>
          <span class="more-sheet-sub">ثبت سریع، بخش‌ها و تنظیمات سامانه</span>
        </div>
      </div>
      ${quickActionsHtml}
      <div class="more-section-title">📂 بخش‌ها و تنظیمات</div>
      <div class="more-grid">
        ${routeCards}
        <button type="button" class="more-card is-gold" id="more-link-orders">
          <span class="more-ic" aria-hidden="true">🔗</span>
          <strong class="more-title">سفارش‌های لینک</strong>
          <span class="more-desc">بررسی و تأیید سفارش‌های آنلاین</span>
        </button>
        <button type="button" class="more-card is-accent" id="more-widget-cfg">
          <span class="more-ic" aria-hidden="true">✨</span>
          <strong class="more-title">ویجت من</strong>
          <span class="more-desc">شخصی‌سازی آیکون و شکل دکمه شناور</span>
        </button>
        <button type="button" class="more-card" id="more-theme-toggle">
          <span class="more-ic" aria-hidden="true">${isDark ? '☀️' : '🌙'}</span>
          <strong class="more-title">${isDark ? 'حالت روشن' : 'حالت تاریک'}</strong>
          <span class="more-desc">تغییر پوسته روشن و تاریک سامانه</span>
        </button>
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
    openToolsCard('sync');
    navigate('tools');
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
    if (!host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io')) return;
    const state = store.getState();
    if (state.settings.backendMode === 'rest') return;
    const res = await fetch('/api/v1/health', { cache: 'no-store' });
    if (!res.ok) return;
    const json = await res.json();
    if (json && json.ok) {
      store.update((s) => {
        s.settings.backendMode = 'rest';
        s.settings.domesticBaseUrl = '/api/v1';
      });
      refreshConnectionBadge();
    }
  } catch {
    // Offline or static host — keep local mode silently
  }
}

function dismissBrandSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const hideNow = () => {
    splash.classList.add('off');
    window.setTimeout(() => {
      splash.hidden = true;
    }, 450);
  };
  splash.addEventListener('click', hideNow, { once: true });
  window.setTimeout(hideNow, 480);
}

async function bootstrap() {
  if (await serverIsReachable()) {
    dismissBrandSplash();
    await requireLogin();
  }
  bindGlobalEvents();
  bindGlobalTierBadgeHandler();
  const handleStateChange = () => {
    renderCurrentView();
    refreshOpenCustomerProfile(ctx);
  };
  store.subscribe(handleStateChange);
  crmRepo.subscribe(handleStateChange);
  accRepo.subscribe(handleStateChange);
  ordersMetaRepo.subscribe(handleStateChange);
  initFloatingWidget(ctx);
  renderCurrentView();
  refreshConnectionBadge();
  autoDetectDockerServer();
  dismissBrandSplash();
  // ذخیره خودکار اسنپ‌شات روزانه و پاک‌سازی عکس‌های بالای ۹۰ روز در پس‌زمینه
  store.saveSnapshot().catch(() => {});
  purgeExpiredOrderPhotos().catch(() => {});
}

bootstrap();
