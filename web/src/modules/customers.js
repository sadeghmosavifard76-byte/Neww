/**
 * ماژول «مشتریان، سلیقه‌ها، تولدها و باشگاه مشتریان (VIP / Pro / Gold)»
 */

import { esc, cleanText, uid, hasPermission } from '../core/security.js';
import {
  faNumber,
  formatToman,
  normalizePhone,
  normalizePersian,
  daysUntilJalaliBirthday,
} from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';

let query = '';
let tab = 'all'; // 'all' | 'club' | 'birthdays' | 'tastes'

function computeCustomerMetrics(customer, orders) {
  const phone = normalizePhone(customer.phone);
  const myOrders = orders.filter(
    (o) => !o.archived && o.status !== 'cancelled' && normalizePhone(o.phone) === phone
  );
  const totalSpent = myOrders.reduce((s, o) => s + (o.amount || 0), 0);
  // هر ۱ میلیون تومان خرید = ۱۰ امتیاز + امتیاز دستی
  const points = Math.floor(totalSpent / 100000) + (Number(customer.bonusPoints) || 0);
  const tier = points > 100 ? 'Gold' : points > 50 ? 'Pro' : 'VIP';
  const daysToBirthday = customer.birthday ? daysUntilJalaliBirthday(customer.birthday) : null;
  return { orderCount: myOrders.length, totalSpent, points, tier, daysToBirthday };
}

export function renderCustomersView(root, ctx) {
  const state = ctx.store.getState();
  const canEdit = hasPermission(ctx.store.getRoleState(), 'customers.edit');
  const q = normalizePersian(query);

  const enriched = state.customers
    .filter((c) => !c.archived)
    .map((c) => ({ ...c, meta: computeCustomerMetrics(c, state.orders) }))
    .filter((c) => {
      if (tab === 'birthdays' && c.meta.daysToBirthday === null) return false;
      if (tab === 'tastes' && !c.favoriteColor && !c.favoriteStyle && !c.shoeSize) return false;
      if (!q) return true;
      return normalizePersian(`${c.name} ${c.phone} ${c.city} ${c.favoriteColor} ${c.favoriteStyle} ${c.notes}`).includes(q);
    })
    .sort((a, b) => {
      if (tab === 'birthdays') return (a.meta.daysToBirthday ?? 999) - (b.meta.daysToBirthday ?? 999);
      return b.meta.points - a.meta.points;
    });

  const goldCnt = enriched.filter((c) => c.meta.tier === 'Gold').length;
  const proCnt = enriched.filter((c) => c.meta.tier === 'Pro').length;
  const vipCnt = enriched.filter((c) => c.meta.tier === 'VIP').length;

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card ok">
        <span class="kpi-label">سطح Gold (بالای ۱۰۰ امتیاز)</span>
        <strong class="kpi-value">${faNumber(goldCnt)} نفر</strong>
      </div>
      <div class="kpi-card info">
        <span class="kpi-label">سطح Pro (۵۱ تا ۱۰۰ امتیاز)</span>
        <strong class="kpi-value">${faNumber(proCnt)} نفر</strong>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">سطح VIP (تا ۵۰ امتیاز)</span>
        <strong class="kpi-value">${faNumber(vipCnt)} نفر</strong>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>👥 پروفایل مشتریان و باشگاه امپراطور چرم (${faNumber(enriched.length)})</h3>
        ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="cus-add-btn">＋ افزودن مشتری</button>' : ''}
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="cus-search"
          placeholder="جستجو بر اساس نام، موبایل، شهر، رنگ یا سبک سلیقه..."
          value="${esc(query)}"
        />
        <div class="chip-bar">
          <button type="button" class="chip ${tab === 'all' ? 'active' : ''}" data-ct="all">همه مشتریان</button>
          <button type="button" class="chip ${tab === 'club' ? 'active' : ''}" data-ct="club">🏅 باشگاه مشتریان</button>
          <button type="button" class="chip ${tab === 'tastes' ? 'active' : ''}" data-ct="tastes">🎨 سلیقه‌ها</button>
          <button type="button" class="chip ${tab === 'birthdays' ? 'active' : ''}" data-ct="birthdays">🎂 تقویم تولدها</button>
        </div>
      </div>

      ${
        enriched.length
          ? `<div class="card-grid">
              ${enriched
                .map(
                  (c) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(c.name)}</strong>
                      <div class="small muted ltr">${esc(c.phone)} · ${esc(c.city || '—')}</div>
                    </div>
                    <span class="pill ${c.meta.tier === 'Gold' ? 'pill-gold' : c.meta.tier === 'Pro' ? 'pill-info' : 'pill-muted'}">
                      ${esc(c.meta.tier)} · ${faNumber(c.meta.points)} امتیاز
                    </span>
                  </div>

                  <div class="order-meta">
                    <span><strong>خرید کل:</strong> ${formatToman(c.meta.totalSpent)}</span>
                    <span><strong>تعداد سفارش:</strong> ${faNumber(c.meta.orderCount)}</span>
                    <span><strong>سلیقه رنگ/سبک:</strong> ${esc(c.favoriteColor || '—')} / ${esc(c.favoriteStyle || '—')}</span>
                    <span><strong>سایز / تولد:</strong> ${esc(c.shoeSize || '—')} / ${esc(c.birthday || '—')}</span>
                  </div>

                  ${
                    c.meta.daysToBirthday !== null && c.meta.daysToBirthday <= 30
                      ? `<span class="pill pill-warn">🎂 ${c.meta.daysToBirthday === 0 ? 'امروز تولد مشتری است!' : `${faNumber(c.meta.daysToBirthday)} روز تا تولد`}</span>`
                      : ''
                  }

                  <div class="order-actions">
                    <button type="button" class="btn btn-sm" data-cus-msg="${esc(c.id)}">💬 پیام</button>
                    ${canEdit ? `<button type="button" class="btn btn-sm btn-primary" data-cus-edit="${esc(c.id)}">ویرایش پروفایل</button>` : ''}
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>مشتری با این مشخصات یافت نشد.</strong></div>'
      }
    </section>
  `;

  root.querySelector('#cus-add-btn')?.addEventListener('click', () => openCustomerFormModal(ctx));
  root.querySelector('#cus-search')?.addEventListener('input', (e) => {
    query = e.target.value;
    renderCustomersView(root, ctx);
    const next = root.querySelector('#cus-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });
  root.querySelectorAll('[data-ct]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tab = btn.dataset.ct;
      renderCustomersView(root, ctx);
    });
  });
  root.querySelectorAll('[data-cus-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openCustomerFormModal(ctx, btn.dataset.cusEdit));
  });
  root.querySelectorAll('[data-cus-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cus = state.customers.find((c) => c.id === btn.dataset.cusMsg);
      if (cus) ctx.actions.openMessageCenter({ phone: cus.phone, name: cus.name });
    });
  });
}

function openCustomerFormModal(ctx, editId = null) {
  const state = ctx.store.getState();
  const existing = editId ? state.customers.find((c) => c.id === editId) : null;
  const c = existing || {
    name: '',
    phone: '',
    city: '',
    birthday: '',
    favoriteColor: '',
    favoriteStyle: '',
    shoeSize: '',
    bonusPoints: 0,
    notes: '',
  };

  openDialog({
    title: existing ? `ویرایش پروفایل ${existing.name}` : 'افزودن مشتری جدید',
    html: `
      <form id="cus-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field"><label for="cf-name">نام و نام خانوادگی *</label><input class="input" id="cf-name" required value="${esc(c.name)}" /></div>
          <div class="field"><label for="cf-phone">شماره موبایل *</label><input class="input ltr" id="cf-phone" required value="${esc(c.phone)}" /></div>
          <div class="field"><label for="cf-city">شهر</label><input class="input" id="cf-city" value="${esc(c.city)}" /></div>
          <div class="field"><label for="cf-bday">تاریخ تولد (مثلاً 1374/09/14)</label><input class="input ltr" id="cf-bday" value="${esc(c.birthday)}" /></div>
          <div class="field"><label for="cf-color">رنگ محبوب چرم</label><input class="input" id="cf-color" value="${esc(c.favoriteColor)}" /></div>
          <div class="field"><label for="cf-style">سبک پوشش (رسمی / کژوال)</label><input class="input" id="cf-style" value="${esc(c.favoriteStyle)}" /></div>
          <div class="field"><label for="cf-size">سایز کفش</label><input class="input" id="cf-size" value="${esc(c.shoeSize)}" /></div>
          <div class="field"><label for="cf-pts">امتیاز هدیه باشگاه</label><input class="input ltr" id="cf-pts" type="number" value="${esc(c.bonusPoints || 0)}" /></div>
        </div>
        <div class="field"><label for="cf-notes">یادداشت سلیقه و ترجیحات</label><textarea class="textarea" id="cf-notes">${esc(c.notes || '')}</textarea></div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cf-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره مشتری</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#cf-cancel')?.addEventListener('click', close);
      body.querySelector('#cus-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const data = {
          name: cleanText(body.querySelector('#cf-name').value, 80),
          phone: normalizePhone(body.querySelector('#cf-phone').value),
          city: cleanText(body.querySelector('#cf-city').value, 50),
          birthday: cleanText(body.querySelector('#cf-bday').value, 20),
          favoriteColor: cleanText(body.querySelector('#cf-color').value, 40),
          favoriteStyle: cleanText(body.querySelector('#cf-style').value, 60),
          shoeSize: cleanText(body.querySelector('#cf-size').value, 20),
          bonusPoints: Number(body.querySelector('#cf-pts').value) || 0,
          notes: cleanText(body.querySelector('#cf-notes').value, 300),
        };
        ctx.store.update((s) => {
          if (existing) {
            const target = s.customers.find((x) => x.id === existing.id);
            if (target) Object.assign(target, data);
          } else {
            s.customers.unshift({ id: uid('cus'), archived: false, ...data });
          }
        }, existing ? `ویرایش مشتری ${data.name}` : `افزودن مشتری ${data.name}`);
        close();
        showToast('پروفایل مشتری ذخیره شد.', 'ok');
      });
    },
  });
}
