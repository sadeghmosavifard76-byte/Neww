/**
 * ماژول «امروز» (میز کار روزانه لوکس، عملیات سریع و هشدارهای فوری)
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
  const openTasksCount = (state.teamChat?.tasks || []).filter((t) => !t.done).length;
  const upcomingBirthdays = state.customers
    .filter((c) => !c.archived && c.birthday)
    .map((c) => ({ ...c, daysLeft: daysUntilJalaliBirthday(c.birthday) }))
    .filter((c) => c.daysLeft !== null && c.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const totalSales = activeOrders
    .filter((o) => o.status !== 'cancelled')
    .reduce((sum, o) => sum + (Number(o.amount) || 0), 0);

  root.innerHTML = `
    <section class="hero-banner">
      <div>
        <h2>سلام ${esc(state.settings.operatorName || 'همکار گرامی')} 👑</h2>
        <p>${esc(todayLongPersian())} · ${faNumber(unshipped.length)} سفارش در صف ارسال و ${faNumber(openFollowUps.length)} پیگیری باز</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-gold" data-today-act="new-order">＋ ثبت سفارش</button>
        <button type="button" class="btn" data-today-act="phone-lookup">🔍 استعلام شماره</button>
        <button type="button" class="btn" data-today-act="go-packing">📦 بسته‌بندی (${faNumber(unshipped.length)})</button>
      </div>
    </section>

    <section class="panel phone-lookup-panel">
      <div class="panel-header">
        <h3>🔍 استعلام سریع شماره و پروفایل مشتری</h3>
        <span class="small muted">شماره کامل، ۴ رقم آخر یا نام مشتری را وارد کنید</span>
      </div>
      <div class="phone-lookup-row">
        <input
          type="search"
          class="input ltr flex-1"
          id="today-phone-lookup"
          placeholder="مثلاً 09123456789 یا 6789 یا نام مشتری..."
          autocomplete="off"
        />
        <button type="button" class="btn btn-primary btn-sm" id="today-phone-lookup-clear" hidden>پاک کردن</button>
      </div>
      <div id="today-phone-lookup-results"></div>
    </section>

    <section class="kpi-grid">
      <button type="button" class="kpi-card hero-kpi" data-today-act="go-analytics">
        <span class="kpi-label">فروش فعال ثبت‌شده</span>
        <strong class="kpi-value">${formatToman(totalSales)}</strong>
        <span class="kpi-sub">${faNumber(activeOrders.length)} سفارش فعال · مشاهده تحلیل</span>
      </button>

      <button type="button" class="kpi-card warn" data-today-act="go-packing">
        <span class="kpi-label">سفارش‌های ارسال‌نشده</span>
        <strong class="kpi-value">${faNumber(unshipped.length)}</strong>
        <span class="kpi-sub">${formatToman(unshipped.reduce((s, o) => s + (o.amount || 0), 0))}</span>
      </button>

      <button type="button" class="kpi-card info" data-today-act="notify-barcodes">
        <span class="kpi-label">بارکدهای اطلاع‌رسانی‌نشده</span>
        <strong class="kpi-value">${faNumber(unnotifiedBarcodes.length)}</strong>
        <span class="kpi-sub">آماده ارسال پیامک نوبتی</span>
      </button>

      <button type="button" class="kpi-card bad" data-today-act="go-crm">
        <span class="kpi-label">پیگیری‌ها و تماس‌های باز</span>
        <strong class="kpi-value">${faNumber(openFollowUps.length)}</strong>
        <span class="kpi-sub">نیازمند تماس اپراتور</span>
      </button>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>⚡ عملیات سریع</h3>
        <span class="small muted">دسترسی فوری به بخش‌های پرکاربرد</span>
      </div>
      <div class="quick-tiles">
        <button type="button" class="quick-tile accent" data-today-act="new-order">
          <span class="quick-tile-ic">＋</span>
          <span>ثبت سفارش</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="phone-lookup">
          <span class="quick-tile-ic">🔍</span>
          <span>استعلام شماره</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="go-packing">
          <span class="quick-tile-ic">📦</span>
          <span>بسته‌بندی (${faNumber(unshipped.length)})</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="import-excel">
          <span class="quick-tile-ic">📥</span>
          <span>ورود اکسل</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="bulk-msg">
          <span class="quick-tile-ic">💬</span>
          <span>پیام انبوه</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="support-chat">
          <span class="quick-tile-ic">🎧</span>
          <span>پشتیبانی</span>
        </button>
        <button type="button" class="quick-tile" data-today-act="team-tasks">
          <span class="quick-tile-ic">✅</span>
          <span>وظایف (${faNumber(openTasksCount)})</span>
        </button>
      </div>
    </section>

    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>📦 سفارش‌های فوری در صف ارسال</h3>
          <button type="button" class="btn btn-sm" data-today-act="go-orders">مشاهده همه</button>
        </div>
        ${
          unshipped.length
            ? `<div class="bar-list">
                ${unshipped
                  .slice(0, 6)
                  .map(
                    (o) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <div>
                        <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                        <div class="muted small">${esc(o.product)} (${esc(o.color)} / ${esc(o.size)})</div>
                      </div>
                      <span class="pill pill-${esc(ORDER_STATUSES[o.status]?.tone || 'muted')}">
                        ${esc(ORDER_STATUSES[o.status]?.label || o.status)}
                      </span>
                    </div>
                    <div class="toolbar justify-between">
                      <span class="small muted">${esc(o.city)} · ${displayJalali(o.date)}</span>
                      <button type="button" class="btn btn-sm btn-soft" data-today-open-order="${esc(o.id)}">جزئیات سفارش</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<div class="empty-state"><strong>عالی! 🎉</strong><span>همه سفارش‌های فعال ارسال شده‌اند.</span></div>`
        }
      </section>

      <section class="panel">
        <div class="panel-header">
          <h3>🎂 تولدها و پیگیری‌های امروز</h3>
          ${
            newLinkOrders.length
              ? `<button type="button" class="btn btn-sm btn-gold" data-today-act="open-links">🔗 ${faNumber(newLinkOrders.length)} سفارش لینک جدید</button>`
              : ''
          }
        </div>

        <div>
          <h4 class="small muted mb-2">تولد مشتریان تا ۷ روز آینده</h4>
          ${
            upcomingBirthdays.length
              ? upcomingBirthdays
                  .map(
                    (c) => `
                <div class="order-card mb-2">
                  <div class="order-card-top">
                    <div>
                      <strong>🎂 ${esc(c.name)}</strong>
                      <div class="small muted">${c.daysLeft === 0 ? 'امروز تولد مشتری است!' : `${faNumber(c.daysLeft)} روز دیگر`} · <span class="ltr">${esc(c.phone)}</span></div>
                    </div>
                    <button type="button" class="btn btn-sm btn-gold" data-today-bday="${esc(c.id)}">ارسال تبریک</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تولدی در ۷ روز آینده ثبت نشده است.</p>'
          }
        </div>

        <hr class="divider" />

        <div>
          <h4 class="small muted mb-2">صف تماس و پیگیری اپراتور</h4>
          ${
            openFollowUps.length
              ? openFollowUps
                  .slice(0, 5)
                  .map(
                    (call) => `
                <div class="order-card mb-2">
                  <div class="order-card-top">
                    <div>
                      <strong>☎️ ${esc(call.customerName)}</strong>
                      <div class="small muted">${esc(call.topic)} · ${esc(call.summary || call.result)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-today-done-call="${esc(call.id)}">✔ انجام شد</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">پیگیری تماس باز ندارید.</p>'
          }
        </div>
      </section>
    </div>
  `;

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
      else if (act === 'bulk-msg') ctx.actions.openBulkMessaging?.();
      else if (act === 'support-chat') ctx.actions.openSupportChat?.();
      else if (act === 'team-tasks') ctx.actions.openTeamTasks?.();
      else if (act === 'phone-lookup') {
        const inp = root.querySelector('#today-phone-lookup');
        if (inp) {
          inp.focus();
          inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          ctx.actions.openPhoneLookup?.();
        }
      }
      else if (act === 'go-packing') ctx.navigate('packing');
      else if (act === 'go-parcels') ctx.navigate('parcels');
      else if (act === 'go-orders') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({}) : ctx.navigate('orders');
      else if (act === 'go-unshipped') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({ shipStatus: 'unshipped' }) : ctx.navigate('orders');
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
