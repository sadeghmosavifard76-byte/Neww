/**
 * مرکز اعلان جمع‌وجور دوتب + به‌روزرسانی میانبرهای نوار بالا (Lazy-loaded)
 * - دو تب آیکونی: 🔔 همه اعلان‌ها | 🕒 منتظر بررسی من
 * - جستجو با debounce ۱۵۰ms بدون رندر دوباره‌ی کل پنل
 * - چیپ‌های نوع: همه / سفارش / پیگیری / تماس / سیستم
 * - دکمه‌ی «همه را خوانده کن» + ذخیره خوانده‌شدن در localStorage
 * - ضربه روی هر اعلان = رفتن مستقیم به همان پرونده
 * - بستن با دکمه Back گوشی (popstate) و Escape
 */
import { esc } from '../core/security.js';
import { faNumber, formatCodeFa, toJalaliISO, toLatinDigits, normalizePersian } from '../core/jalali.js';
import { pushOverlayHistory, clearOverlayHistoryTag } from './feedback.js';

const READ_KEY = 'emperor_notif_read_v1';
const ICO_BELL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
const ICO_CLOCK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const ICO_X = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const ICO_CHECK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m20 6-11 11-5-5"/></svg>';

const TYPE_CHIPS = Object.freeze([
  { key: 'all', label: 'همه' },
  { key: 'order', label: 'سفارش' },
  { key: 'followup', label: 'پیگیری' },
  { key: 'call', label: 'تماس' },
  { key: 'system', label: 'سیستم' },
]);

let panelEl = null;
let bgEl = null;
let activeTab = 'all'; // 'all' | 'review'
let activeType = 'all'; // 'all' | 'order' | 'followup' | 'call' | 'system'
let searchQuery = '';
let cachedMyTasks = [];
let cachedItems = [];
let searchTimer = null;
let historyPushed = false;
let boundCtx = null;

function loadReadSet() {
  try {
    const raw = globalThis.localStorage?.getItem(READ_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.slice(-400) : []);
  } catch {
    return new Set();
  }
}

function saveReadSet(set) {
  try {
    globalThis.localStorage?.setItem(READ_KEY, JSON.stringify(Array.from(set).slice(-400)));
  } catch { /* ignore */ }
}

function normQ(s) {
  return normalizePersian(toLatinDigits(String(s ?? '')));
}

function setBadge(id, count) {
  const el = document.getElementById(id);
  if (!el) return;
  const n = Math.max(0, Number(count) || 0);
  el.textContent = n > 99 ? '99+' : faNumber(n);
  el.hidden = n <= 0;
}

async function fetchMyTasksIfConnected(ctx) {
  try {
    const s = ctx?.store?.getState?.();
    if (s?.settings?.backendMode !== 'rest') return null;
    const mod = await import('../core/orderWorkflow.js');
    const res = await mod.workflowApi.getMyTasks(ctx.store);
    if (res && Array.isArray(res.items)) return res.items;
  } catch { /* fallback to local state */ }
  return null;
}

export function buildNotificationSnapshot(state, myTasks = []) {
  const items = [];
  const todayIso = toJalaliISO(new Date());
  const readSet = loadReadSet();

  let reviewCount = 0;
  let overdueCount = 0;
  let followupTodayCount = 0;

  if (Array.isArray(myTasks) && myTasks.length) {
    for (const t of myTasks) {
      if (!t || !t.orderId) continue;
      const isOverdue = Boolean(t.overdue || t.kind === 'overdue');
      if (isOverdue) overdueCount += 1;
      else reviewCount += 1;
      items.push({
        id: `mt:${t.orderId}:${t.stage || ''}`,
        type: 'order',
        kind: isOverdue ? 'overdue' : 'review',
        title: t.oc ? `سفارش #${faNumber(t.oc)} · ${t.customerName || 'مشتری'}` : (t.customerName || 'سفارش'),
        sub: t.reason || t.stageLabel || 'نیازمند بررسی',
        orderId: t.orderId,
        route: 'orders',
        at: Number(t.stageEnteredAt || Date.now()),
        unread: !readSet.has(`mt:${t.orderId}:${t.stage || ''}`),
      });
    }
  } else {
    const orders = Array.isArray(state?.orders) ? state.orders : [];
    for (const o of orders) {
      if (!o || o.archived) continue;
      const st = o.workflow?.stage;
      if (!st || st === 'closed') continue;
      if (['awaiting_accounting_review', 'pending_accounting_approval', 'awaiting_warehouse_recheck', 'with_seller', 'on_hold_deposit'].includes(st)) {
        reviewCount += 1;
        items.push({
          id: `ord:${o.id}:${st}`,
          type: 'order',
          kind: 'review',
          title: `سفارش #${formatCodeFa(o.oc || o.code || '')} · ${o.customerName || 'مشتری'}`,
          sub: 'منتظر بررسی',
          orderId: o.id,
          route: 'orders',
          at: Number(o.workflow?.stageEnteredAt || o.updatedAt || 0),
          unread: !readSet.has(`ord:${o.id}:${st}`),
        });
      }
    }
  }

  const rems = Array.isArray(state?.crmData?.rem) ? state.crmData.rem : [];
  for (const r of rems) {
    if (!r || r.done) continue;
    const due = toLatinDigits(String(r.due || r.date || '')).replace(/-/g, '/').slice(0, 10);
    if (!due || due <= todayIso) {
      followupTodayCount += 1;
      items.push({
        id: `rem:${r.id || due}:${r.customerId || ''}`,
        type: 'followup',
        kind: 'followup',
        title: r.title || r.customerName || 'پیگیری امروز',
        sub: due === todayIso ? 'موعد امروز' : `معوق از ${due}`,
        orderId: r.orderId || '',
        route: 'crm',
        at: Number(r.updatedAt || r.createdAt || 0),
        unread: !readSet.has(`rem:${r.id || due}:${r.customerId || ''}`),
      });
    }
  }

  const calls = Array.isArray(state?.calls) ? state.calls : [];
  for (const c of calls.slice(0, 15)) {
    if (!c) continue;
    const missed = c.status === 'missed' || c.answered === false || c.type === 'missed';
    if (!missed) continue;
    const cid = `call:${c.id || c.at || c.phone}`;
    items.push({
      id: cid,
      type: 'call',
      kind: 'call',
      title: c.customerName || c.phone || 'تماس از دست رفته',
      sub: 'تماس بی‌پاسخ',
      orderId: c.orderId || '',
      route: 'crm',
      at: Number(c.at || c.createdAt || 0),
      unread: !readSet.has(cid),
    });
  }

  const linkOrders = Array.isArray(state?.linkOrders) ? state.linkOrders : [];
  const pendingLinks = linkOrders.filter((l) => l && l.status === 'pending' && !l.importedOrderId);
  if (pendingLinks.length) {
    const lid = `sys:links:${pendingLinks.length}`;
    items.push({
      id: lid,
      type: 'system',
      kind: 'system',
      title: `${faNumber(pendingLinks.length)} سفارش لینکی در انتظار تأیید`,
      sub: 'بخش سفارش‌های لینکی',
      orderId: '',
      route: 'orders',
      action: 'links',
      at: Date.now(),
      unread: !readSet.has(lid),
    });
  }

  items.sort((a, b) => {
    if (a.kind === 'overdue' && b.kind !== 'overdue') return -1;
    if (b.kind === 'overdue' && a.kind !== 'overdue') return 1;
    return (b.at || 0) - (a.at || 0);
  });

  const unreadCount = items.reduce((acc, it) => acc + (it.unread ? 1 : 0), 0);
  return { items, reviewCount, overdueCount, followupTodayCount, unreadCount };
}

export async function refreshTopbarAlertBadges(ctx) {
  boundCtx = ctx || boundCtx;
  if (!boundCtx?.store) return;
  const serverTasks = await fetchMyTasksIfConnected(boundCtx);
  if (serverTasks) cachedMyTasks = serverTasks;
  const snap = buildNotificationSnapshot(boundCtx.store.getState(), cachedMyTasks);
  cachedItems = snap.items;
  setBadge('alerts-bell-badge', snap.unreadCount);
  setBadge('sc-review-badge', snap.reviewCount);
  setBadge('sc-overdue-badge', snap.overdueCount);
  setBadge('sc-followup-badge', snap.followupTodayCount);
  return snap;
}

function getFilteredList() {
  const q = normQ(searchQuery);
  return cachedItems.filter((it) => {
    if (activeTab === 'review') {
      if (it.kind !== 'review' && it.kind !== 'overdue') return false;
    }
    if (activeType === 'overdue') {
      if (it.kind !== 'overdue') return false;
    } else if (activeType !== 'all' && it.type !== activeType) return false;
    if (q) {
      const hay = normQ(`${it.title} ${it.sub}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderListOnly() {
  const listEl = panelEl?.querySelector?.('#nc-list');
  if (!listEl) return;
  const rows = getFilteredList();
  if (!rows.length) {
    listEl.innerHTML = '<div class="nc-empty">اعلانی برای نمایش وجود ندارد.</div>';
    return;
  }
  listEl.innerHTML = rows.slice(0, 60).map((it) => `
    <button type="button" class="nc-item ${it.unread ? 'is-unread' : ''} ${it.kind === 'overdue' ? 'is-overdue' : ''}" data-nc-id="${esc(it.id)}" data-nc-oid="${esc(it.orderId || '')}" data-nc-route="${esc(it.route || 'orders')}" data-nc-action="${esc(it.action || '')}">
      <span class="nc-item-dot" aria-hidden="true"></span>
      <span class="nc-item-body">
        <strong class="nc-item-title">${esc(it.title)}</strong>
        <small class="nc-item-sub">${esc(it.sub)}</small>
      </span>
    </button>
  `).join('');

  listEl.querySelectorAll('.nc-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.ncId;
      const oid = btn.dataset.ncOid;
      const route = btn.dataset.ncRoute || 'orders';
      const action = btn.dataset.ncAction || '';
      const readSet = loadReadSet();
      readSet.add(id);
      saveReadSet(readSet);
      const target = cachedItems.find((x) => x.id === id);
      if (target) target.unread = false;
      closeNotificationCenter();
      if (action === 'links' && boundCtx?.actions?.openLinkOrdersModal) {
        boundCtx.actions.openLinkOrdersModal();
      } else if (oid && boundCtx?.actions?.openOrderDetail) {
        boundCtx.actions.openOrderDetail(oid);
      } else if (oid && boundCtx?.navigate) {
        boundCtx.navigate(route);
        import('../modules/ordersDetailModal.js')
          .then((m) => m.openOrderDetailModalUnified?.(boundCtx, oid))
          .catch(() => {});
      } else if (boundCtx?.navigate) {
        boundCtx.navigate(route);
      }
      refreshTopbarAlertBadges(boundCtx).catch(() => {});
    });
  });
}

function updateTabCounters() {
  if (!panelEl) return;
  const unread = cachedItems.reduce((a, x) => a + (x.unread ? 1 : 0), 0);
  const review = cachedItems.filter((x) => x.kind === 'review' || x.kind === 'overdue').length;
  const uEl = panelEl.querySelector('#nc-tab-all-cnt');
  const rEl = panelEl.querySelector('#nc-tab-rev-cnt');
  if (uEl) { uEl.textContent = faNumber(unread); uEl.hidden = unread <= 0; }
  if (rEl) { rEl.textContent = faNumber(review); rEl.hidden = review <= 0; }
}

function renderShell() {
  if (!panelEl) return;
  panelEl.innerHTML = `
    <div class="nc-head">
      <div class="nc-tabs" role="tablist">
        <button type="button" class="nc-tab ${activeTab === 'all' ? 'is-active' : ''}" data-nc-tab="all" role="tab" aria-selected="${activeTab === 'all'}" title="همه‌ی اعلان‌ها" aria-label="همه‌ی اعلان‌ها">
          ${ICO_BELL}<span class="nc-tab-cnt" id="nc-tab-all-cnt" hidden>0</span>
        </button>
        <button type="button" class="nc-tab ${activeTab === 'review' ? 'is-active' : ''}" data-nc-tab="review" role="tab" aria-selected="${activeTab === 'review'}" title="منتظر بررسی من" aria-label="منتظر بررسی من">
          ${ICO_CLOCK}<span class="nc-tab-cnt" id="nc-tab-rev-cnt" hidden>0</span>
        </button>
      </div>
      <div class="nc-head-actions">
        <button type="button" class="case-ico-btn" id="nc-mark-all" title="همه را خوانده کن" aria-label="همه را خوانده کن">${ICO_CHECK}</button>
        <button type="button" class="case-ico-btn" id="nc-close" title="بستن" aria-label="بستن">${ICO_X}</button>
      </div>
    </div>
    <div class="nc-controls">
      <input type="search" class="case-pop-input" id="nc-search" placeholder="جستجو در اعلان‌ها..." value="${esc(searchQuery)}" />
      <div class="nc-chips" role="group" aria-label="فیلتر نوع اعلان">
        ${TYPE_CHIPS.map((c) => `<button type="button" class="case-chip ${activeType === c.key ? 'is-active' : ''}" data-nc-type="${esc(c.key)}">${esc(c.label)}</button>`).join('')}
      </div>
    </div>
    <div class="nc-list" id="nc-list"></div>
  `;

  updateTabCounters();
  renderListOnly();

  panelEl.querySelector('#nc-close')?.addEventListener('click', () => closeNotificationCenter());
  panelEl.querySelector('#nc-mark-all')?.addEventListener('click', () => {
    const readSet = loadReadSet();
    for (const it of cachedItems) { it.unread = false; readSet.add(it.id); }
    saveReadSet(readSet);
    updateTabCounters();
    renderListOnly();
    setBadge('alerts-bell-badge', 0);
  });

  panelEl.querySelectorAll('[data-nc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.ncTab === 'review' ? 'review' : 'all';
      panelEl.querySelectorAll('[data-nc-tab]').forEach((x) => {
        const on = x.dataset.ncTab === activeTab;
        x.classList.toggle('is-active', on);
        x.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderListOnly();
    });
  });

  panelEl.querySelectorAll('[data-nc-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeType = btn.dataset.ncType || 'all';
      panelEl.querySelectorAll('[data-nc-type]').forEach((x) => x.classList.toggle('is-active', x.dataset.ncType === activeType));
      renderListOnly();
    });
  });

  panelEl.querySelector('#nc-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = val;
      renderListOnly();
    }, 150);
  });
}

function ensureElements() {
  if (!bgEl || !bgEl.isConnected) {
    bgEl = document.createElement('div');
    bgEl.id = 'notif-center-bg';
    bgEl.className = 'nc-backdrop';
    bgEl.hidden = true;
    bgEl.addEventListener('click', () => closeNotificationCenter());
    document.body.appendChild(bgEl);
  }
  if (!panelEl || !panelEl.isConnected) {
    panelEl = document.createElement('aside');
    panelEl.id = 'notif-center-panel';
    panelEl.className = 'nc-panel';
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', 'مرکز اعلان‌ها');
    panelEl.hidden = true;
    document.body.appendChild(panelEl);
  }
}

let popstateHandler = null;
let keydownHandler = null;

export function closeNotificationCenter({ fromPopState = false } = {}) {
  if (panelEl) panelEl.hidden = true;
  if (bgEl) bgEl.hidden = true;
  if (popstateHandler) {
    window.removeEventListener('popstate', popstateHandler);
    popstateHandler = null;
  }
  if (keydownHandler) {
    document.removeEventListener('keydown', keydownHandler);
    keydownHandler = null;
  }
  if (fromPopState) historyPushed = false;
  else if (historyPushed) {
    historyPushed = false;
    clearOverlayHistoryTag();
  }
}

export async function openNotificationCenter(ctx, { tab = 'all', type = 'all' } = {}) {
  boundCtx = ctx || boundCtx;
  if (typeof document === 'undefined') return;
  ensureElements();
  if (!panelEl.hidden && activeTab === tab && activeType === type) {
    closeNotificationCenter();
    return;
  }
  activeTab = tab === 'review' ? 'review' : 'all';
  activeType = TYPE_CHIPS.some((c) => c.key === type) ? type : 'all';
  renderShell();
  panelEl.hidden = false;
  bgEl.hidden = false;
  if (!historyPushed) {
    pushOverlayHistory('notif-center');
    historyPushed = true;
    popstateHandler = () => closeNotificationCenter({ fromPopState: true });
    window.addEventListener('popstate', popstateHandler, { once: true });
  }
  if (!keydownHandler) {
    keydownHandler = (e) => { if (e.key === 'Escape') closeNotificationCenter(); };
    document.addEventListener('keydown', keydownHandler);
  }
  await refreshTopbarAlertBadges(boundCtx);
  updateTabCounters();
  renderListOnly();
}

export function toggleNotificationCenter(ctx) {
  ensureElements();
  if (!panelEl.hidden) closeNotificationCenter();
  else openNotificationCenter(ctx, { tab: 'all', type: 'all' });
}
