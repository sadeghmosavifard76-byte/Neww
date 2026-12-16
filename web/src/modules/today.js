/**
 * ماژول «امروز» (میز کار روزانه، چت‌های پرکاربرد، کلیدهای قابل شخصی‌سازی و جابه‌جایی، استعلام فوری و هشدارهای امروز)
 */

import { esc, can } from '../core/security.js';
import { faNumber, formatToman, todayLongPersian, daysUntilJalaliBirthday, displayJalali, toJalaliISO } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';

let TODAY_STATS_CACHE = { key: '', value: null };

const TODAY_SHORTCUTS_KEY = 'emperor_today_shortcuts_v1';
export const DEFAULT_TODAY_SHORTCUTS = Object.freeze([
  'new-order',
  'new-call',
  'go-packing',
  'foot-pricing',
  'import-excel',
  'bulk-msg',
]);

export function loadTodayShortcuts() {
  try {
    const raw = window.localStorage.getItem(TODAY_SHORTCUTS_KEY);
    if (!raw) return [...DEFAULT_TODAY_SHORTCUTS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TODAY_SHORTCUTS];
    const clean = parsed.filter((k) => typeof k === 'string');
    return clean.length ? clean : [...DEFAULT_TODAY_SHORTCUTS];
  } catch {
    return [...DEFAULT_TODAY_SHORTCUTS];
  }
}

export function saveTodayShortcuts(keys) {
  try {
    window.localStorage.setItem(TODAY_SHORTCUTS_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage quota errors
  }
}

export function computeTodayStats(state, metaCounts = null) {
  const orders = state.orders || [];
  const calls = state.calls || [];
  const linkOrders = state.linkOrders || [];
  const customers = state.customers || [];
  const ordersHistoryLoaded = !metaCounts || metaCounts.ordersHistoryLoaded !== false;
  const callsLoaded = !metaCounts || metaCounts.callsLoaded !== false;
  const customersLoaded = !metaCounts || metaCounts.customersLoaded !== false;
  const todayIso = toJalaliISO();
  const key = `${state.rev}|${state.updatedAt}|${orders.length}|${calls.length}|${linkOrders.length}|${customers.length}|${ordersHistoryLoaded ? 1 : 0}|${callsLoaded ? 1 : 0}|${customersLoaded ? 1 : 0}|${todayIso}`;
  if (TODAY_STATS_CACHE.value && TODAY_STATS_CACHE.key === key) {
    return TODAY_STATS_CACHE.value;
  }

  let activeCount = ordersHistoryLoaded ? 0 : metaCounts?.historyActiveCount || 0;
  let unshippedCount = 0;
  let unshippedTotal = 0;
  let unnotifiedBarcodesCount = 0;
  let totalSales = ordersHistoryLoaded ? 0 : metaCounts?.historySales || 0;
  const topUnshipped = [];

  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    if (o.archived) continue;
    activeCount += 1;
    const amt = Number(o.amount) || 0;
    if (o.status !== 'cancelled') totalSales += amt;
    if (o.status === 'pending' || o.status === 'packing') {
      unshippedCount += 1;
      unshippedTotal += amt;
      if (topUnshipped.length < 2) topUnshipped.push(o);
    }
    if (o.barcode && !o.barcodeNotified) unnotifiedBarcodesCount += 1;
  }

  let openFollowUpsCount = 0;
  let topFollowUps = [];
  if (callsLoaded) {
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c.followUpDone && (c.followUpDate || c.missed)) {
        openFollowUpsCount += 1;
        if (topFollowUps.length < 2) topFollowUps.push(c);
      }
    }
  } else {
    openFollowUpsCount = metaCounts?.openFollowUpsCount || 0;
    topFollowUps = Array.isArray(metaCounts?.topFollowUps) ? metaCounts.topFollowUps : [];
  }

  let newLinkOrdersCount = 0;
  for (let i = 0; i < linkOrders.length; i += 1) {
    if (linkOrders[i].status === 'new') newLinkOrdersCount += 1;
  }

  let upcomingBirthdays = [];
  if (customersLoaded) {
    for (let i = 0; i < customers.length; i += 1) {
      const c = customers[i];
      if (c.archived || !c.birthday) continue;
      const daysLeft = daysUntilJalaliBirthday(c.birthday);
      if (daysLeft !== null && daysLeft <= 7) {
        upcomingBirthdays.push({ ...c, daysLeft });
      }
    }
    upcomingBirthdays.sort((a, b) => a.daysLeft - b.daysLeft);
  } else if (metaCounts?.bdaysDate === todayIso && Array.isArray(metaCounts.upcomingBirthdays)) {
    upcomingBirthdays = metaCounts.upcomingBirthdays;
  }

  const value = {
    activeCount,
    unshippedCount,
    unshippedTotal,
    unnotifiedBarcodesCount,
    totalSales,
    topUnshipped,
    openFollowUpsCount,
    topFollowUps,
    newLinkOrdersCount,
    upcomingBirthdays,
    topBirthdays: upcomingBirthdays.slice(0, 2),
  };
  TODAY_STATS_CACHE = { key, value };
  return value;
}

function openTodayShortcutsEditor(catalog, onChanged) {
  const buildEditorHtml = () => {
    const selected = loadTodayShortcuts().filter((k) => catalog.some((c) => c.key === k));
    const selSet = new Set(selected);
    const activeItems = selected.map((k) => catalog.find((c) => c.key === k)).filter(Boolean);
    const inactiveItems = catalog.filter((c) => !selSet.has(c.key));
    return {
      selected,
      html: `
        <div class="today-sc-editor stack">
          <p class="small muted">ترتیب نمایش کلیدهای سریع صفحه امروز را با فلش‌ها جابه‌جا کنید یا کلیدهای جدید اضافه/حذف نمایید.</p>
          <div class="today-sc-section">
            <div class="toolbar justify-between">
              <strong class="small">⭐ کلیدهای فعال (${faNumber(activeItems.length)})</strong>
              <button type="button" class="btn btn-ghost btn-xs" id="tsc-reset">↺ پیش‌فرض</button>
            </div>
            <div class="stack gap-xs mt-1" id="tsc-active-list">
              ${
                activeItems.length
                  ? activeItems
                      .map(
                        (item, idx) => `
                    <div class="today-sc-row" data-tsc-key="${esc(item.key)}">
                      <div class="today-sc-info">
                        <span class="today-sc-ic" aria-hidden="true">${item.icon}</span>
                        <strong>${esc(item.label)}</strong>
                      </div>
                      <div class="today-sc-controls">
                        <button type="button" class="btn btn-xs" data-tsc-up="${esc(item.key)}" ${idx === 0 ? 'disabled' : ''} aria-label="انتقال به بالا">▲</button>
                        <button type="button" class="btn btn-xs" data-tsc-down="${esc(item.key)}" ${idx === activeItems.length - 1 ? 'disabled' : ''} aria-label="انتقال به پایین">▼</button>
                        <button type="button" class="btn btn-xs btn-danger" data-tsc-remove="${esc(item.key)}" aria-label="حذف از صفحه امروز">✕</button>
                      </div>
                    </div>`
                      )
                      .join('')
                  : '<p class="small muted">هیچ کلیدی فعال نیست؛ از فهرست پایین اضافه کنید.</p>'
              }
            </div>
          </div>

          ${
            inactiveItems.length
              ? `<div class="today-sc-section">
                  <strong class="small">＋ افزودن کلید جدید به صفحه امروز</strong>
                  <div class="today-sc-add-grid mt-1">
                    ${inactiveItems
                      .map(
                        (item) => `
                      <button type="button" class="btn btn-sm today-sc-add-btn" data-tsc-add="${esc(item.key)}">
                        <span aria-hidden="true">${item.icon}</span>
                        <span>${esc(item.label)}</span>
                        <span class="muted">＋</span>
                      </button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }

          <div class="toolbar justify-end mt-2">
            <button type="button" class="btn btn-primary btn-sm" id="tsc-done">✔ ذخیره و بستن</button>
          </div>
        </div>
      `,
    };
  };

  const initial = buildEditorHtml();
  openDialog({
    title: '✏️ چینش و تغییر کلیدهای صفحه امروز',
    bottomSheet: true,
    html: initial.html,
    onMount(body, close) {
      const bind = (selected) => {
        const rerender = () => {
          const next = buildEditorHtml();
          body.innerHTML = next.html;
          bind(next.selected);
        };
        const updateOrder = (nextList) => {
          saveTodayShortcuts(nextList);
          onChanged?.();
          rerender();
        };
        body.querySelectorAll('[data-tsc-up]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscUp;
            const list = [...selected];
            const idx = list.indexOf(key);
            if (idx > 0) {
              [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
              updateOrder(list);
            }
          });
        });
        body.querySelectorAll('[data-tsc-down]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscDown;
            const list = [...selected];
            const idx = list.indexOf(key);
            if (idx >= 0 && idx < list.length - 1) {
              [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
              updateOrder(list);
            }
          });
        });
        body.querySelectorAll('[data-tsc-remove]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscRemove;
            const nextList = selected.filter((k) => k !== key);
            if (!nextList.length) {
              showToast('حداقل یک کلید سریع باید در صفحه امروز بماند.', 'warn');
              return;
            }
            updateOrder(nextList);
          });
        });
        body.querySelectorAll('[data-tsc-add]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscAdd;
            if (!selected.includes(key)) {
              updateOrder([...selected, key]);
            }
          });
        });
        body.querySelector('#tsc-reset')?.addEventListener('click', () => {
          saveTodayShortcuts([...DEFAULT_TODAY_SHORTCUTS]);
          onChanged?.();
          showToast('چیدمان کلیدهای صفحه امروز به حالت پیش‌فرض برگشت.', 'ok');
          rerender();
        });
        body.querySelector('#tsc-done')?.addEventListener('click', () => {
          close();
          showToast('چیدمان کلیدهای صفحه امروز ذخیره شد.', 'ok');
        });
      };
      bind(initial.selected);
    },
  });
}

export function renderTodayView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
  const canOrders = can(role, 'orders.view');
  const canCreateOrder = can(role, 'orders.create');
  const canImportExcel = can(role, 'o.import');
  const canImportReceipt = can(role, 'parcels.import');
  const canLinks = can(role, 'o.review') || canCreateOrder;
  const canPacking = can(role, 'packing.view');
  const canParcels = can(role, 'parcels.view');
  const canCustomers = can(role, 'customers.view');
  const canCrm = can(role, 'crm.view');
  const canCrmCreate = can(role, 'crm.create');
  const canMsg = can(role, 'orders.message') || can(role, 'o.sms');
  const canAnalytics = can(role, 'analytics.view');
  const canAccounting = can(role, 'accounting.view');
  const canChat = can(role, 'chat.use');

  const metaCounts = ctx.store.getMetaCounts?.() || null;
  const {
    activeCount,
    unshippedCount,
    unshippedTotal,
    unnotifiedBarcodesCount,
    totalSales,
    topUnshipped,
    openFollowUpsCount,
    topFollowUps,
    newLinkOrdersCount,
    upcomingBirthdays,
    topBirthdays,
  } = computeTodayStats(state, metaCounts);

  const openSupport = metaCounts
    ? Number(metaCounts.openSupport || 0)
    : (state.supportChat?.threads || []).filter((t) => !t.resolved).length;
  const openTasks = metaCounts
    ? Number(metaCounts.openTasks || 0)
    : (state.teamChat?.tasks || []).filter((t) => !t.done).length;

  // فهرست کامل کلیدهای سریع قابل انتخاب و جابه‌جایی صفحه امروز
  const shortcutCatalog = [
    { key: 'new-order', icon: '＋', label: 'سفارش جدید', accent: true, ok: canCreateOrder },
    { key: 'new-call', icon: '☎️', label: 'ثبت تماس', ok: canCrmCreate },
    { key: 'go-packing', icon: '📦', label: `صف ارسال (${faNumber(unshippedCount)})`, ok: canPacking },
    { key: 'foot-pricing', icon: '📏', label: 'سایز پا و قیمت', ok: true },
    { key: 'import-excel', icon: '📥', label: 'ورود اکسل', ok: canImportExcel },
    { key: 'import-receipt', icon: '📄', label: 'ورود رسید پست', ok: canImportReceipt },
    { key: 'bulk-msg', icon: '📨', label: 'پیام انبوه', ok: canMsg },
    { key: 'go-orders', icon: '🛍️', label: 'سفارش‌ها', ok: canOrders },
    { key: 'go-parcels', icon: '📮', label: 'ارسال و پست', ok: canParcels },
    { key: 'go-customers', icon: '👥', label: 'مشتری‌ها', ok: canCustomers },
    { key: 'go-crm', icon: '💬', label: 'ارتباط با مشتری', ok: canCrm },
    { key: 'go-accounting', icon: '🧮', label: 'حسابداری', ok: canAccounting },
    { key: 'go-analytics', icon: '📊', label: 'گزارش و آمار', ok: canAnalytics },
  ].filter((it) => it.ok);

  const savedOrder = loadTodayShortcuts();
  const catalogByKey = new Map(shortcutCatalog.map((it) => [it.key, it]));
  let activeShortcuts = savedOrder.map((k) => catalogByKey.get(k)).filter(Boolean);
  if (!activeShortcuts.length) {
    activeShortcuts = shortcutCatalog.slice(0, 4);
  }

  const quickTiles = activeShortcuts.map(
    (it) =>
      `<button type="button" class="quick-tile ${it.accent ? 'accent' : ''}" data-today-act="${esc(it.key)}"><span class="quick-tile-ic" aria-hidden="true">${it.icon}</span><span>${esc(it.label)}</span></button>`
  );

  const wsPills = [
    canOrders ? '<button type="button" class="ws-link-pill" data-today-act="go-orders">🛍️ سفارش‌ها</button>' : '',
    canParcels ? '<button type="button" class="ws-link-pill" data-today-act="go-parcels">📮 ارسال و پست</button>' : '',
    canCustomers ? '<button type="button" class="ws-link-pill" data-today-act="go-customers">👥 مشتری‌ها</button>' : '',
    canAccounting ? '<button type="button" class="ws-link-pill" data-today-act="go-accounting">🧮 حسابداری</button>' : '',
  ].filter(Boolean);

  root.innerHTML = `
    <section class="hero-banner today-hero today-hero-compact">
      <div class="today-hero-copy">
        <h2>سلام ${esc(state.settings.operatorName || 'همکار گرامی')} 👑</h2>
        <p>${esc(todayLongPersian())} · ${faNumber(unshippedCount)} ارسال‌نشده</p>
      </div>
      ${
        newLinkOrdersCount && canLinks
          ? `<button type="button" class="btn btn-gold btn-sm" data-today-act="open-links">🔗 ${faNumber(newLinkOrdersCount)} لینک جدید</button>`
          : ''
      }
    </section>

    ${
      canCustomers
        ? `<section class="today-lookup-bar" aria-label="استعلام سریع شماره مشتری">
            <div class="phone-lookup-row">
              <input
                type="search"
                class="input ltr flex-1"
                id="today-phone-lookup"
                placeholder="🔍 استعلام شماره (0912...) یا نام مشتری..."
                autocomplete="off"
              />
              <button type="button" class="btn btn-primary btn-sm" id="today-phone-lookup-clear" hidden>پاک</button>
            </div>
            <div id="today-phone-lookup-results"></div>
          </section>`
        : ''
    }

    ${
      canChat
        ? `<section class="today-chat-strip" aria-label="چت کارشناس و گروه تیم">
            <button type="button" class="today-chat-card is-support" id="today-open-support-chat">
              <span class="today-chat-ic" aria-hidden="true">🎧</span>
              <span class="today-chat-copy">
                <strong>چت کارشناس و پشتیبانی</strong>
                <small>پاسخگویی سریع به مشتری‌ها</small>
              </span>
              ${openSupport > 0 ? `<span class="today-chat-badge">${faNumber(openSupport)}</span>` : '<span class="today-chat-arrow" aria-hidden="true">‹</span>'}
            </button>
            <button type="button" class="today-chat-card is-team" id="today-open-team-chat">
              <span class="today-chat-ic" aria-hidden="true">👥</span>
              <span class="today-chat-copy">
                <strong>چت تیم و گروه</strong>
                <small>گفتگوی همکاران و کارها</small>
              </span>
              ${openTasks > 0 ? `<span class="today-chat-badge is-gold">${faNumber(openTasks)}</span>` : '<span class="today-chat-arrow" aria-hidden="true">‹</span>'}
            </button>
          </section>`
        : ''
    }

    <section class="kpi-grid acc-kpi-2x2 today-kpi-grid today-kpi-compact">
      ${
        canAnalytics
          ? `<button type="button" class="kpi-card hero-kpi" data-today-act="go-analytics">
              <span class="kpi-label">فروش فعال</span>
              <strong class="kpi-value toman-amt">${formatToman(totalSales)}</strong>
              <span class="kpi-sub">${faNumber(activeCount)} سفارش</span>
            </button>`
          : `<div class="kpi-card hero-kpi">
              <span class="kpi-label">فروش فعال</span>
              <strong class="kpi-value toman-amt">${formatToman(totalSales)}</strong>
              <span class="kpi-sub">${faNumber(activeCount)} سفارش</span>
            </div>`
      }

      ${
        canPacking
          ? `<button type="button" class="kpi-card warn" data-today-act="go-packing">
              <span class="kpi-label">ارسال‌نشده</span>
              <strong class="kpi-value">${faNumber(unshippedCount)}</strong>
              <span class="kpi-sub toman-amt">${formatToman(unshippedTotal)}</span>
            </button>`
          : `<div class="kpi-card warn">
              <span class="kpi-label">ارسال‌نشده</span>
              <strong class="kpi-value">${faNumber(unshippedCount)}</strong>
              <span class="kpi-sub toman-amt">${formatToman(unshippedTotal)}</span>
            </div>`
      }

      ${
        canMsg
          ? `<button type="button" class="kpi-card info" data-today-act="notify-barcodes">
              <span class="kpi-label">بارکد منتظر پیام</span>
              <strong class="kpi-value">${faNumber(unnotifiedBarcodesCount)}</strong>
              <span class="kpi-sub">صف پیامک بارکد</span>
            </button>`
          : ''
      }

      ${
        canCrm
          ? `<button type="button" class="kpi-card bad" data-today-act="go-crm">
              <span class="kpi-label">پیگیری و تماس</span>
              <strong class="kpi-value">${faNumber(openFollowUpsCount)}</strong>
              <span class="kpi-sub">صف تماس امروز</span>
            </button>`
          : ''
      }
    </section>

    ${
      quickTiles.length
        ? `<section class="today-shortcuts-wrap" aria-label="کلیدهای سریع قابل شخصی‌سازی">
            <div class="today-shortcuts-head">
              <strong>⚡ کلیدهای سریع من</strong>
              <button type="button" class="btn btn-ghost btn-xs" id="today-edit-shortcuts">✏️ چینش و تغییر</button>
            </div>
            <div class="quick-tiles quick-tiles-2x2">
              ${quickTiles.join('')}
            </div>
          </section>`
        : ''
    }

    ${
      wsPills.length
        ? `<section class="ws-link-strip" aria-label="بخش‌های مرتبط">
            ${wsPills.join('')}
          </section>`
        : ''
    }

    ${
      canCrm || canOrders || canAccounting
        ? `<section class="panel today-list-panel mt-2" id="today-reminders-section" aria-label="یادآورها و سررسیدهای اقساط">
            <div class="panel-header">
              <h3>⏰ یادآورها و سررسیدهای اقساط <span class="pill pill-muted" id="today-rem-badge">...</span></h3>
              <div class="toolbar gap-xs">
                ${canCrmCreate || canAccounting ? '<button type="button" class="btn btn-sm btn-gold" id="today-new-rem">＋ یادآور جدید</button>' : ''}
                ${canAccounting ? '<button type="button" class="btn btn-sm btn-soft" data-today-act="go-accounting">حسابداری</button>' : ''}
              </div>
            </div>
            <div class="mt-2" id="today-reminders-body">
              <p class="muted small">در حال بررسی سررسیدها...</p>
            </div>
          </section>`
        : ''
    }

    <div class="two-col today-lists">
      ${
        canOrders
          ? `<details class="panel today-list-panel od-acc" ${topUnshipped.length ? 'open' : ''}>
              <summary class="panel-header">
                <h3>📦 سفارش‌های فوری (${faNumber(unshippedCount)})</h3>
                <button type="button" class="btn btn-sm btn-soft" data-today-act="go-orders">همه سفارش‌ها</button>
              </summary>
              <div class="mt-2">
                ${
                  topUnshipped.length
                    ? `<div class="stack gap-xs">
                        ${topUnshipped
                          .map(
                            (o) => `
                          <div class="order-card compact-row">
                            <div class="order-card-top">
                              <div class="min-w-0">
                                <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                                <div class="muted small">${esc(o.product)} · ${displayJalali(o.date)}</div>
                              </div>
                              <button type="button" class="btn btn-sm btn-soft" data-today-open-order="${esc(o.id)}">جزئیات</button>
                            </div>
                          </div>`
                          )
                          .join('')}
                      </div>`
                    : `<p class="muted small">🎉 همه سفارش‌های فعال ارسال شده‌اند.</p>`
                }
              </div>
            </details>`
          : ''
      }

      ${
        canCrm || canCustomers
          ? `<details class="panel today-list-panel od-acc" ${topBirthdays.length || topFollowUps.length ? 'open' : ''}>
              <summary class="panel-header">
                <h3>🎂 تولدها و پیگیری‌های امروز (${faNumber(upcomingBirthdays.length + openFollowUpsCount)})</h3>
                ${canCrm ? '<button type="button" class="btn btn-sm btn-soft" data-today-act="go-crm">ارتباط با مشتری</button>' : ''}
              </summary>
              <div class="stack gap-xs mt-2">
                ${
                  topBirthdays.length
                    ? topBirthdays
                        .map(
                          (c) => `
                      <div class="order-card compact-row">
                        <div class="order-card-top">
                          <div class="min-w-0">
                            <strong>🎂 ${esc(c.name)}</strong>
                            <div class="small muted">${c.daysLeft === 0 ? 'امروز تولدش است!' : `${faNumber(c.daysLeft)} روز دیگر`}</div>
                          </div>
                          ${canMsg ? `<button type="button" class="btn btn-sm btn-gold" data-today-bday="${esc(c.id)}">تبریک</button>` : ''}
                        </div>
                      </div>`
                        )
                        .join('')
                    : ''
                }
                ${
                  canCrm && topFollowUps.length
                    ? topFollowUps
                        .map(
                          (call) => `
                      <div class="order-card compact-row">
                        <div class="order-card-top">
                          <div class="min-w-0">
                            <strong>☎️ ${esc(call.customerName)}</strong>
                            <div class="small muted">${esc(call.topic)}</div>
                          </div>
                          ${canCrmCreate ? `<button type="button" class="btn btn-sm btn-primary" data-today-done-call="${esc(call.id)}">✔ انجام شد</button>` : ''}
                        </div>
                      </div>`
                        )
                        .join('')
                    : ''
                }
                ${
                  !topBirthdays.length && !(canCrm && topFollowUps.length)
                    ? '<p class="muted small">تولد یا پیگیری باز برای امروز ثبت نشده است.</p>'
                    : ''
                }
              </div>
            </details>`
          : ''
      }
    </div>
  `;

  root.querySelector('#today-open-support-chat')?.addEventListener('click', () => {
    ctx.actions.openSupportChat?.();
  });
  root.querySelector('#today-open-team-chat')?.addEventListener('click', () => {
    ctx.actions.openTeamChat?.();
  });

  root.querySelector('#today-edit-shortcuts')?.addEventListener('click', () => {
    openTodayShortcutsEditor(shortcutCatalog, () => renderTodayView(root, ctx));
  });

  root.querySelector('#today-new-rem')?.addEventListener('click', () => {
    import('./remindersModal.js')
      .then((m) =>
        m.openNewCustomReminderModal({
          actor: state.settings.operatorName || 'کاربر',
          onSaved: () => hydrateTodayRemindersPanel(root, ctx),
        })
      )
      .catch(() => showToast('خطا در باز کردن فرم یادآور جدید.', 'bad'));
  });

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'new-call') ctx.actions.openCallForm?.();
      else if (act === 'foot-pricing') ctx.actions.openFootPricing?.('foot');
      else if (act === 'support-chat') ctx.actions.openSupportChat?.();
      else if (act === 'team-chat') ctx.actions.openTeamChat?.();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
      else if (act === 'import-receipt') ctx.actions.openReceiptImport?.();
      else if (act === 'bulk-msg') ctx.actions.openBulkMessaging?.();
      else if (act === 'go-packing') ctx.navigate('packing');
      else if (act === 'go-orders') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({}) : ctx.navigate('orders');
      else if (act === 'go-parcels') ctx.navigate('parcels');
      else if (act === 'go-customers') ctx.navigate('customers');
      else if (act === 'go-accounting') ctx.navigate('accounting');
      else if (act === 'go-crm') ctx.navigate('crm');
      else if (act === 'go-analytics') ctx.navigate('analytics');
      else if (act === 'open-links') ctx.actions.openLinkOrdersModal();
      else if (act === 'notify-barcodes') ctx.actions.openBarcodeQueue();
    });
  });

  // استعلام زنده شماره و پروفایل مشتری روی میز کار امروز
  const lookupInput = root.querySelector('#today-phone-lookup');
  const lookupResults = root.querySelector('#today-phone-lookup-results');
  const lookupClear = root.querySelector('#today-phone-lookup-clear');
  if (lookupInput && lookupResults) {
    let cachedProfiles = null;
    let cachedProfilesRev = -1;
    let lookupModsPromise = null;
    let lookupTimer = null;
    const runLookup = async () => {
      const val = lookupInput.value;
      if (lookupClear) lookupClear.hidden = !val.trim();
      if (!val.trim()) {
        lookupResults.innerHTML = '';
        return;
      }
      if (!lookupModsPromise) {
        lookupModsPromise = Promise.all([
          import('../core/crmEngine.js'),
          import('./phoneLookup.js'),
          ctx.store.ensureSectionsLoaded?.(['orders', 'customers', 'calls']),
        ]);
      }
      const [crmMod, lookupMod] = await lookupModsPromise;
      const curState = ctx.store.getState();
      if (!cachedProfiles || cachedProfilesRev !== curState.rev) {
        cachedProfiles = crmMod.buildAllCustomerProfiles(curState);
        cachedProfilesRev = curState.rev;
      }
      if (lookupInput.value !== val) return;
      lookupMod.renderPhoneLookupResults(lookupResults, val, cachedProfiles, ctx);
    };
    lookupInput.addEventListener('input', () => {
      if (lookupClear) lookupClear.hidden = !lookupInput.value.trim();
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(runLookup, 200);
    });
    lookupInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(lookupTimer);
        runLookup();
        const firstOpen = lookupResults.querySelector('[data-lookup-open]');
        if (firstOpen) firstOpen.click();
      }
    });
    lookupClear?.addEventListener('click', () => {
      clearTimeout(lookupTimer);
      lookupInput.value = '';
      runLookup();
      lookupInput.focus();
    });
  }

  root.querySelectorAll('[data-today-open-order]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.todayOpenOrder));
  });

  root.querySelectorAll('[data-today-bday]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cus =
        state.customers.find((c) => c.id === btn.dataset.todayBday) ||
        topBirthdays.find((c) => c.id === btn.dataset.todayBday);
      if (cus) ctx.actions.openMessageCenter({ phone: cus.phone, name: cus.name, templateId: 'tpl_birthday' });
    });
  });

  root.querySelectorAll('[data-today-done-call]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.todayDoneCall;
      await ctx.store.ensureSectionsLoaded?.(['calls']);
      ctx.store.update((s) => {
        const item = s.calls.find((c) => c.id === id);
        if (item) item.followUpDone = true;
      }, 'تکمیل پیگیری تماس از صفحه امروز', ['calls']);
      ctx.toast('پیگیری تماس انجام‌شده ثبت شد.', 'ok');
    });
  });

  hydrateTodayRemindersPanel(root, ctx);
}

async function hydrateTodayRemindersPanel(root, ctx) {
  const body = root.querySelector('#today-reminders-body');
  const badge = root.querySelector('#today-rem-badge');
  if (!body) return;

  try {
    const [accMod, crmMod, remMod, contactMod] = await Promise.all([
      import('../core/accountingEngine.js'),
      import('../core/crmEngine.js'),
      import('../core/reminders.js'),
      import('../ui/contactActions.js'),
    ]);
    if (!root.isConnected) return;

    const state = ctx.store.getState();
    const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
    const canMsg = can(role, 'orders.message') || can(role, 'o.sms');
    const canManage = can(role, 'crm.create') || can(role, 'accounting.edit') || can(role, 'acc.edit') || can(role, 'o.pay');
    const accSnap = accMod.accRepo.getData();
    const todayIso = toJalaliISO();

    const crmSnap = crmMod.crmRepo.getData();
    const bundle = remMod.Reminders.computeDue(todayIso, {
      accData: accSnap,
      orders: state.orders || [],
      omMap: crmSnap.om || {},
    });

    const filterBucket = (arr) =>
      arr
        .map((r) => remMod.Reminders.sanitizeReminderForRole(r, role))
        .filter(Boolean);

    const overdue = filterBucket(bundle.overdue);
    const todayList = filterBucket(bundle.today);
    const upcoming = filterBucket(bundle.upcoming);
    const activeDueCount = overdue.length + todayList.length;

    if (badge) {
      badge.textContent = `${faNumber(activeDueCount)} سررسید امروز/عقب‌افتاده`;
      badge.className = `pill ${overdue.length ? 'pill-bad' : todayList.length ? 'pill-warn' : 'pill-ok'}`;
    }

    const navTodayBadge = document.getElementById('nav-count-today');
    if (navTodayBadge) {
      navTodayBadge.textContent = activeDueCount > 99 ? '۹۹+' : faNumber(activeDueCount);
      navTodayBadge.hidden = activeDueCount === 0;
    }

    const allVisible = [...overdue, ...todayList, ...upcoming];
    const remById = new Map(allVisible.map((r) => [r.id, r]));

    if (!allVisible.length) {
      body.innerHTML = '<p class="muted small">🎉 هیچ سررسید یا قسط معوق و نزدیکی وجود ندارد.</p>';
      return;
    }

    const renderGroup = (title, items, tone) => {
      if (!items.length) return '';
      return `
        <div class="rem-due-group">
          <div class="toolbar justify-between">
            <strong class="small">${esc(title)} (${faNumber(items.length)})</strong>
          </div>
          ${items
            .slice(0, 8)
            .map((r) => {
              const fups = Array.isArray(r.followUps) ? r.followUps : [];
              const lastFup = fups[fups.length - 1];
              const diffDays = Math.abs(Number(r.daysUntilDue || 0));
              const fupDate = lastFup ? (lastFup.date || toJalaliISO(new Date(lastFup.at || Date.now()))) : '';
              return `
                <div class="rem-due-card is-${esc(tone)} stack gap-xs">
                  <div class="toolbar justify-between">
                    <div class="min-w-0">
                      <strong>${esc(r.title)}</strong>
                      <div class="small muted">
                        ${r.customerName ? `<span>${esc(r.customerName)}</span> · ` : ''}
                        ${r.orderCode ? `<span>سفارش #${faNumber(r.orderCode)}</span> · ` : ''}
                        <span>سررسید ${displayJalali(r.dueAt)}</span>
                        ${
                          Number(r.remaining) > 0
                            ? ` · مانده: <strong>${formatToman(r.remaining)}</strong>`
                            : Number(r.amount) > 0
                              ? ` · مبلغ: <strong>${formatToman(r.amount)}</strong>`
                              : ''
                        }
                      </div>
                    </div>
                    <span class="pill pill-${esc(tone)}">
                      ${
                        r.bucket === 'overdue'
                          ? `${faNumber(diffDays)} روز تاخیر`
                          : r.bucket === 'today'
                            ? 'امروز'
                            : diffDays === 1
                              ? 'فردا'
                              : `${faNumber(diffDays)} روز دیگر`
                      }
                    </span>
                  </div>
                  ${lastFup ? `<div class="small muted">📝 آخرین پیگیری (${displayJalali(fupDate)}): ${esc(lastFup.note)}</div>` : ''}
                  <div class="toolbar justify-between gap-xs">
                    <div class="toolbar gap-xs">
                      ${
                        r.customerPhone
                          ? contactMod.contactActionsHtml({
                              phone: r.customerPhone,
                              name: r.customerName,
                              canMessage: canMsg,
                              compact: true,
                            })
                          : ''
                      }
                    </div>
                    <div class="toolbar gap-xs">
                      ${
                        r.customerPhone && canMsg
                          ? `<button type="button" class="btn btn-xs btn-gold" data-rem-msg="${esc(r.id)}">💬 پیام</button>`
                          : ''
                      }
                      ${
                        canManage
                          ? `<button type="button" class="btn btn-xs btn-primary" data-rem-done="${esc(r.id)}">${r.type === 'installment' ? '💳 ثبت دریافت' : '✓ انجام شد'}</button>
                             <button type="button" class="btn btn-xs" data-rem-snooze="${esc(r.id)}">⏳ تعویق</button>
                             <button type="button" class="btn btn-xs" data-rem-fup="${esc(r.id)}">📝 ثبت پیگیری</button>
                             <button type="button" class="btn btn-xs btn-gold" data-rem-delegate="${esc(r.id)}">👥 واگذار به همکار</button>
                             <button type="button" class="btn btn-xs btn-danger" data-rem-cancel="${esc(r.id)}">✕ لغو</button>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    body.innerHTML = `
      <div class="stack gap-sm">
        ${renderGroup('🔴 عقب‌افتاده', overdue, 'bad')}
        ${renderGroup('🟡 سررسید امروز', todayList, 'warn')}
        ${renderGroup('🔵 روزهای آینده', upcoming, 'info')}
      </div>
    `;

    const refresh = () => hydrateTodayRemindersPanel(root, ctx);
    const actorName = state.settings.operatorName || 'کاربر';

    body.querySelectorAll('[data-rem-done]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remDone);
        if (!rem) return;
        if (rem.type === 'installment' && rem.orderId) {
          const freshAcc = accMod.accRepo.getData();
          const ord = (ctx.store.getState().orders || []).find((o) => o.id === rem.orderId);
          const fin = freshAcc.orderFin?.[rem.orderId];
          const inst = (fin?.installments || []).find((it) => it.id === rem.installmentId);
          if (!ord || !inst) {
            showToast('اطلاعات سفارش یا قسط یافت نشد.', 'warn');
            return;
          }
          import('./remindersModal.js')
            .then((m) =>
              m.openInstallmentPaymentModal({
                order: ord,
                orderFin: fin,
                installment: inst,
                accData: freshAcc,
                actor: actorName,
                onPaid: refresh,
              })
            )
            .catch(() => showToast('خطا در باز کردن فرم دریافت قسط.', 'bad'));
        } else {
          accMod.accRepo.completeReminder(rem, {
            actor: actorName,
            note: 'تکمیل از صفحه امروز',
          });
          showToast('یادآور انجام‌شده ثبت شد.', 'ok');
          refresh();
        }
      });
    });

    body.querySelectorAll('[data-rem-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remMsg);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderMessageModal({ rem }))
          .catch(() => showToast('خطا در باز کردن پنجره پیام.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-snooze]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remSnooze);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderSnoozeModal({ rem, actor: actorName, onSnoozed: refresh }))
          .catch(() => showToast('خطا در باز کردن تعویق یادآور.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-fup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remFup);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderFollowUpModal({ rem, actor: actorName, store: ctx.store, onSaved: refresh }))
          .catch(() => showToast('خطا در باز کردن ثبت پیگیری.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remCancel);
        if (!rem) return;
        accMod.accRepo.cancelReminder(rem, {
          actor: state.settings.operatorName || 'کاربر',
          reason: 'لغو از صفحه امروز',
        });
        showToast('یادآور لغو شد.', 'info');
        refresh();
      });
    });

    body.querySelectorAll('[data-rem-delegate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remDelegate);
        if (!rem) return;
        const isInst = rem.type === 'installment' && rem.orderId && rem.installmentId;
        import('./delegationModal.js')
          .then((m) =>
            m.openDelegateModal({
              store: ctx.store,
              refType: isInst ? 'order_installment' : 'reminder',
              refId: isInst ? `${rem.orderId}:${rem.installmentId}` : (rem.persistedId || rem.id),
              orderId: rem.orderId || '',
              installmentId: rem.installmentId || '',
              reminderId: rem.persistedId || rem.id,
              title: rem.title || 'پیگیری یادآور',
              subtitle: rem.customerName ? `مشتری: ${rem.customerName}` : '',
              dueDate: rem.dueAt || '',
              defaultActions: isInst
                ? ['view_contact', 'record_followup', 'record_payment_receipt']
                : ['view_contact', 'record_followup'],
              onDelegated: refresh,
            })
          )
          .catch(() => showToast('خطا در باز کردن پنجره واگذاری.', 'bad'));
      });
    });
  } catch {
    if (body) body.innerHTML = '<p class="muted small">امکان بارگذاری یادآورها وجود ندارد.</p>';
  }
}

let todayReminderSessionNotified = false;

export async function syncTodayReminderBadgeAndNotify(ctx, { notifyOnce = false } = {}) {
  try {
    const [remMod, accMod, crmMod] = await Promise.all([
      import('../core/reminders.js'),
      import('../core/accountingEngine.js'),
      import('../core/crmEngine.js'),
    ]);
    const state = ctx.store.getState();
    const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
    const accSnap = accMod.accRepo.getData();
    const bundle = remMod.Reminders.computeDue(toJalaliISO(), {
      accData: accSnap,
      orders: state.orders || [],
      omMap: crmMod.crmRepo.getData().om || {},
    });
    const overdue = bundle.overdue.map((r) => remMod.Reminders.sanitizeReminderForRole(r, role)).filter(Boolean);
    const todayDue = bundle.today.map((r) => remMod.Reminders.sanitizeReminderForRole(r, role)).filter(Boolean);
    const activeDueCount = overdue.length + todayDue.length;

    const navTodayBadge = document.getElementById('nav-count-today');
    if (navTodayBadge) {
      navTodayBadge.textContent = activeDueCount > 99 ? '۹۹+' : faNumber(activeDueCount);
      navTodayBadge.hidden = activeDueCount === 0;
    }

    if (notifyOnce && !todayReminderSessionNotified && activeDueCount > 0) {
      todayReminderSessionNotified = true;
      const msg = overdue.length
        ? `⏰ ${faNumber(overdue.length)} سررسید عقب‌افتاده و ${faNumber(todayDue.length)} سررسید امروز در انتظار پیگیری است.`
        : `⏰ ${faNumber(todayDue.length)} یادآور یا قسط با سررسید امروز دارید.`;
      showToast(msg, overdue.length ? 'warn' : 'info');
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification('امپراطور چرم · یادآور سررسیدها', { body: msg });
        }
      } catch {}
    }
  } catch {}
}
