/**
 * ماژول «امروز» (میز کار روزانه فشرده، استعلام فوری و هشدارهای امروز)
 */

import { esc, can } from '../core/security.js';
import { faNumber, formatToman, todayLongPersian, daysUntilJalaliBirthday, displayJalali, toJalaliISO } from '../core/jalali.js';

let TODAY_STATS_CACHE = { key: '', value: null };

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

export function renderTodayView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
  const canOrders = can(role, 'orders.view');
  const canCreateOrder = can(role, 'orders.create');
  const canImportExcel = can(role, 'o.import');
  const canLinks = can(role, 'o.review') || canCreateOrder;
  const canPacking = can(role, 'packing.view');
  const canParcels = can(role, 'parcels.view');
  const canCustomers = can(role, 'customers.view');
  const canCrm = can(role, 'crm.view');
  const canCrmCreate = can(role, 'crm.create');
  const canMsg = can(role, 'orders.message') || can(role, 'o.sms');
  const canAnalytics = can(role, 'analytics.view');
  const canAccounting = can(role, 'accounting.view');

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

  const quickTiles = [
    canCreateOrder
      ? `<button type="button" class="quick-tile accent" data-today-act="new-order"><span class="quick-tile-ic">＋</span><span>سفارش جدید</span></button>`
      : '',
    canPacking
      ? `<button type="button" class="quick-tile" data-today-act="go-packing"><span class="quick-tile-ic">📦</span><span>ارسال (${faNumber(unshippedCount)})</span></button>`
      : '',
    canImportExcel
      ? `<button type="button" class="quick-tile" data-today-act="import-excel"><span class="quick-tile-ic">📥</span><span>ورود اکسل</span></button>`
      : '',
    canMsg
      ? `<button type="button" class="quick-tile" data-today-act="bulk-msg"><span class="quick-tile-ic">💬</span><span>پیام انبوه</span></button>`
      : '',
  ].filter(Boolean);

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
        ? `<section class="quick-tiles quick-tiles-2x2" aria-label="عملیات سریع">
            ${quickTiles.join('')}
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

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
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
}
