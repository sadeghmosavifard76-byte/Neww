/**
 * ماژول «امروز» (میز کار روزانه فشرده، استعلام فوری و هشدارهای امروز)
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, todayLongPersian, daysUntilJalaliBirthday, displayJalali } from '../core/jalali.js';
import { ORDER_STATUSES } from '../core/store.js';
import { buildAllCustomerProfiles } from '../core/crmEngine.js';
import { renderPhoneLookupResults } from './phoneLookup.js';

export function renderTodayView(root, ctx) {
  const state = ctx.store.getState();
  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshipped = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing');
  const unnotifiedBarcodes = activeOrders.filter((o) => o.barcode && !o.barcodeNotified);
  const openFollowUps = state.calls.filter((c) => !c.followUpDone && (c.followUpDate || c.missed));
  const newLinkOrders = state.linkOrders.filter((l) => l.status === 'new');
  const upcomingBirthdays = state.customers
    .filter((c) => !c.archived && c.birthday)
    .map((c) => ({ ...c, daysLeft: daysUntilJalaliBirthday(c.birthday) }))
    .filter((c) => c.daysLeft !== null && c.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const totalSales = activeOrders
    .filter((o) => o.status !== 'cancelled')
    .reduce((sum, o) => sum + (Number(o.amount) || 0), 0);

  const topUnshipped = unshipped.slice(0, 2);
  const topBirthdays = upcomingBirthdays.slice(0, 2);
  const topFollowUps = openFollowUps.slice(0, 2);

  root.innerHTML = `
    <section class="hero-banner today-hero">
      <div class="today-hero-copy">
        <h2>سلام ${esc(state.settings.operatorName || 'همکار گرامی')} 👑</h2>
        <p>${esc(todayLongPersian())} · ${faNumber(unshipped.length)} ارسال‌نشده · ${faNumber(openFollowUps.length)} پیگیری</p>
      </div>
      ${
        newLinkOrders.length
          ? `<button type="button" class="btn btn-gold btn-sm" data-today-act="open-links">🔗 ${faNumber(newLinkOrders.length)} لینک جدید</button>`
          : ''
      }
    </section>

    <section class="today-lookup-bar" aria-label="استعلام سریع شماره مشتری">
      <div class="phone-lookup-row">
        <input
          type="search"
          class="input ltr flex-1"
          id="today-phone-lookup"
          placeholder="🔍 استعلام شماره (مثلاً 0912... یا ۴ رقم آخر) یا نام مشتری..."
          autocomplete="off"
        />
        <button type="button" class="btn btn-primary btn-sm" id="today-phone-lookup-clear" hidden>پاک</button>
      </div>
      <div id="today-phone-lookup-results"></div>
    </section>

    <section class="kpi-grid today-kpi-grid">
      <button type="button" class="kpi-card hero-kpi" data-today-act="go-analytics">
        <span class="kpi-label">فروش فعال</span>
        <strong class="kpi-value">${formatToman(totalSales)}</strong>
        <span class="kpi-sub">${faNumber(activeOrders.length)} سفارش فعال</span>
      </button>

      <button type="button" class="kpi-card warn" data-today-act="go-packing">
        <span class="kpi-label">ارسال‌نشده</span>
        <strong class="kpi-value">${faNumber(unshipped.length)}</strong>
        <span class="kpi-sub">${formatToman(unshipped.reduce((s, o) => s + (o.amount || 0), 0))}</span>
      </button>

      <button type="button" class="kpi-card info" data-today-act="notify-barcodes">
        <span class="kpi-label">بارکد منتظر پیام</span>
        <strong class="kpi-value">${faNumber(unnotifiedBarcodes.length)}</strong>
        <span class="kpi-sub">ارسال پیامک نوبتی</span>
      </button>

      <button type="button" class="kpi-card bad" data-today-act="go-crm">
        <span class="kpi-label">پیگیری و تماس</span>
        <strong class="kpi-value">${faNumber(openFollowUps.length)}</strong>
        <span class="kpi-sub">صف تماس اپراتور</span>
      </button>
    </section>

    <section class="quick-tiles quick-tiles-4" aria-label="عملیات سریع">
      <button type="button" class="quick-tile accent" data-today-act="new-order">
        <span class="quick-tile-ic">＋</span>
        <span>سفارش</span>
      </button>
      <button type="button" class="quick-tile" data-today-act="go-packing">
        <span class="quick-tile-ic">📦</span>
        <span>ارسال (${faNumber(unshipped.length)})</span>
      </button>
      <button type="button" class="quick-tile" data-today-act="import-excel">
        <span class="quick-tile-ic">📥</span>
        <span>ورود اکسل</span>
      </button>
      <button type="button" class="quick-tile" data-today-act="bulk-msg">
        <span class="quick-tile-ic">💬</span>
        <span>پیام انبوه</span>
      </button>
    </section>

    <div class="two-col today-lists">
      <section class="panel today-list-panel">
        <div class="panel-header">
          <h3>📦 سفارش‌های فوری (${faNumber(unshipped.length)})</h3>
          <button type="button" class="btn btn-sm btn-soft" data-today-act="go-orders">مشاهده همه</button>
        </div>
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
                        <div class="muted small">${esc(o.product)} · ${esc(o.city)} · ${displayJalali(o.date)}</div>
                      </div>
                      <span class="pill pill-${esc(ORDER_STATUSES[o.status]?.tone || 'muted')}">
                        ${esc(ORDER_STATUSES[o.status]?.label || o.status)}
                      </span>
                    </div>
                    <div class="toolbar justify-end">
                      <button type="button" class="btn btn-sm btn-soft" data-today-open-order="${esc(o.id)}">جزئیات</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<p class="muted small">🎉 همه سفارش‌های فعال ارسال شده‌اند.</p>`
        }
      </section>

      <section class="panel today-list-panel">
        <div class="panel-header">
          <h3>🎂 تولدها و پیگیری‌های امروز</h3>
          <button type="button" class="btn btn-sm btn-soft" data-today-act="go-crm">مشاهده همه</button>
        </div>

        ${
          topBirthdays.length
            ? `<div class="stack gap-xs">
                ${topBirthdays
                  .map(
                    (c) => `
                <div class="order-card compact-row">
                  <div class="order-card-top">
                    <div class="min-w-0">
                      <strong>🎂 ${esc(c.name)}</strong>
                      <div class="small muted">${c.daysLeft === 0 ? 'امروز تولدش است!' : `${faNumber(c.daysLeft)} روز دیگر`} · <span class="ltr">${esc(c.phone)}</span></div>
                    </div>
                    <button type="button" class="btn btn-sm btn-gold" data-today-bday="${esc(c.id)}">تبریک</button>
                  </div>
                </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        ${
          topFollowUps.length
            ? `<div class="stack gap-xs">
                ${topFollowUps
                  .map(
                    (call) => `
                <div class="order-card compact-row">
                  <div class="order-card-top">
                    <div class="min-w-0">
                      <strong>☎️ ${esc(call.customerName)}</strong>
                      <div class="small muted">${esc(call.topic)} · ${esc(call.summary || call.result)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-today-done-call="${esc(call.id)}">✔ انجام</button>
                  </div>
                </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        ${
          !topBirthdays.length && !topFollowUps.length
            ? '<p class="muted small">تولد یا پیگیری باز برای امروز ثبت نشده است.</p>'
            : ''
        }
      </section>
    </div>
  `;

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
      else if (act === 'bulk-msg') ctx.actions.openBulkMessaging?.();
      else if (act === 'go-packing') ctx.navigate('packing');
      else if (act === 'go-orders') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({}) : ctx.navigate('orders');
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
    const runLookup = () => {
      const val = lookupInput.value;
      if (lookupClear) lookupClear.hidden = !val.trim();
      if (!val.trim()) {
        lookupResults.innerHTML = '';
        return;
      }
      if (!cachedProfiles) cachedProfiles = buildAllCustomerProfiles(ctx.store.getState());
      renderPhoneLookupResults(lookupResults, val, cachedProfiles, ctx);
    };
    lookupInput.addEventListener('input', runLookup);
    lookupInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const firstOpen = lookupResults.querySelector('[data-lookup-open]');
        if (firstOpen) firstOpen.click();
      }
    });
    lookupClear?.addEventListener('click', () => {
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
      const cus = state.customers.find((c) => c.id === btn.dataset.todayBday);
      if (cus) ctx.actions.openMessageCenter({ phone: cus.phone, name: cus.name, templateId: 'tpl_birthday' });
    });
  });

  root.querySelectorAll('[data-today-done-call]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.todayDoneCall;
      ctx.store.update((s) => {
        const item = s.calls.find((c) => c.id === id);
        if (item) item.followUpDone = true;
      }, 'تکمیل پیگیری تماس از صفحه امروز');
      ctx.toast('پیگیری تماس انجام‌شده ثبت شد.', 'ok');
    });
  });
}
