/**
 * نقطه ورود اصلی سامانه «امپراطور چرم» (App Bootstrapper)
 *
 * مسئولیت‌ها:
 * - مسیریابی (Routing) تمیز بین ماژول‌ها با بررسی مجوزهای RBAC
 * - همگام‌سازی نشانگرهای شمارنده (Badges) و وضعیت اتصال سرور
 * - مدیریت تم روشن/تاریک، دکمه دسترسی سریع (Quick Dial) و پنجره مودال
 */

import { store } from './core/store.js';
import { hasPermission } from './core/security.js';
import { faNumber, todayLongPersian } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { showToast, closeDialog, openDialog } from './ui/feedback.js';

import { renderTodayView } from './modules/today.js';
import {
  renderOrdersView,
  openOrderFormModal,
  openOrderDetailModal,
  openMessageCenterModal,
  openBarcodeQueueModal,
  openLinkOrdersModal,
} from './modules/orders.js';
import { renderPackingView } from './modules/packing.js';
import { renderParcelsView, openReceiptImportModal } from './modules/parcels.js';
import { renderCustomersView } from './modules/customers.js';
import { renderCrmView, openCallFormModal } from './modules/crm.js';
import { renderAnalyticsView } from './modules/analytics.js';
import { renderAccountingView } from './modules/accounting.js';
import { renderToolsView } from './modules/tools.js';
import { openTeamChatModal } from './modules/teamChat.js';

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

const ctx = {
  store,
  toast: showToast,
  navigate,
  actions: {
    openOrderForm: (id) => openOrderFormModal(ctx, id),
    openOrderDetail: (id) => openOrderDetailModal(ctx, id),
    openMessageCenter: (opts) => openMessageCenterModal(ctx, opts),
    openBarcodeQueue: () => openBarcodeQueueModal(ctx),
    openLinkOrdersModal: () => openLinkOrdersModal(ctx),
    openCallForm: () => openCallFormModal(ctx),
    openReceiptImport: () => openReceiptImportModal(ctx),
    openTeamChat: () => openTeamChatModal(ctx),
    refreshConnectionBadge,
  },
};

function applyTheme() {
  const theme = store.getState().settings.theme || 'light';
  document.documentElement.dataset.theme = theme;
}

function updateHeaderAndBadges() {
  const state = store.getState();
  const role = store.getRoleState();

  const dateEl = document.getElementById('brand-date');
  if (dateEl) dateEl.textContent = todayLongPersian();

  const roleEl = document.getElementById('footer-role-pill');
  if (roleEl) roleEl.textContent = `نقش فعال: ${role.label}`;

  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshippedCount = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing').length;
  const openCalls = state.calls.filter((c) => !c.followUpDone).length;
  const newLinks = state.linkOrders.filter((l) => l.status === 'new').length;

  const ordCountEl = document.getElementById('nav-count-orders');
  if (ordCountEl) ordCountEl.textContent = faNumber(activeOrders.length);

  const packCountEl = document.getElementById('nav-count-packing');
  if (packCountEl) packCountEl.textContent = faNumber(unshippedCount);

  const crmCountEl = document.getElementById('nav-count-crm');
  if (crmCountEl) {
    crmCountEl.textContent = faNumber(openCalls);
    crmCountEl.hidden = openCalls === 0;
  }

  const linkBadge = document.getElementById('link-orders-badge');
  if (linkBadge) {
    linkBadge.textContent = faNumber(newLinks);
    linkBadge.hidden = newLinks === 0;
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
}

async function refreshConnectionBadge() {
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  if (!dot || !label) return;
  const adapter = getActiveAdapter();
  const status = await adapter.healthCheck();
  dot.className = `conn-dot ${status.ok ? '' : 'warn'}`;
  label.textContent = status.ok ? adapter.name : 'نیاز به اتصال / ورود';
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
  updateHeaderAndBadges();
  const root = document.getElementById('view-root');
  if (!root) return;
  const def = ROUTES[currentRoute] || ROUTES.today;
  def.render(root, ctx);
}

function openMobileMoreSheet() {
  const role = store.getRoleState();
  const extraRoutes = ['parcels', 'customers', 'analytics', 'accounting', 'tools'].filter((r) =>
    hasPermission(role, ROUTES[r].permission)
  );
  openDialog({
    title: 'سایر بخش‌های سامانه',
    html: `<div class="bar-list">
      ${extraRoutes
        .map((r) => `<button type="button" class="btn" data-more-go="${r}">${ROUTES[r].title}</button>`)
        .join('')}
    </div>`,
    onMount(body, close) {
      body.querySelectorAll('[data-more-go]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          navigate(btn.dataset.moreGo);
        });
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
  document.getElementById('btn-quick-new-order')?.addEventListener('click', () => ctx.actions.openOrderForm());
  document.getElementById('btn-team-chat')?.addEventListener('click', () => ctx.actions.openTeamChat());
  document.getElementById('btn-link-orders')?.addEventListener('click', () => ctx.actions.openLinkOrdersModal());
  document.getElementById('conn-status-btn')?.addEventListener('click', () => navigate('tools'));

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

  // Quick Dial FAB
  const fab = document.getElementById('quick-dial-fab');
  const menu = document.getElementById('quick-dial-menu');
  fab?.addEventListener('click', () => {
    const nextHidden = !menu.hidden;
    menu.hidden = nextHidden;
    fab.setAttribute('aria-expanded', String(!nextHidden));
  });

  menu?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dial]');
    if (!btn) return;
    menu.hidden = true;
    fab?.setAttribute('aria-expanded', 'false');
    const act = btn.dataset.dial;
    if (act === 'new-order') ctx.actions.openOrderForm();
    else if (act === 'new-call') ctx.actions.openCallForm();
    else if (act === 'import-receipt') ctx.actions.openReceiptImport();
    else if (act === 'bulk-msg') ctx.actions.openBarcodeQueue();
    else if (act === 'team-chat') ctx.actions.openTeamChat();
  });
}

function bootstrap() {
  bindGlobalEvents();
  store.subscribe(() => renderCurrentView());
  renderCurrentView();
  refreshConnectionBadge();
  // ذخیره خودکار اسنپ‌شات روزانه در پس‌زمینه
  store.saveSnapshot().catch(() => {});
}

bootstrap();
