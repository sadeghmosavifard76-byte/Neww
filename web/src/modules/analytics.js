/**
 * ماژول «نمای کلی و تحلیل» (آمار فروش، نرخ ارسال، فروشندگان، رنگ و سایز و اثر تماس‌ها بر فروش)
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, normalizePhone } from '../core/jalali.js';
import { ORDER_STATUSES } from '../core/store.js';
import { renderBarList } from '../ui/feedback.js';

let rangeFrom = '';
let rangeTo = '';

function countBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const k = keyFn(item) || 'نامشخص';
    map.set(k, (map.get(k) || 0) + 1);
  }
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}

export function renderAnalyticsView(root, ctx) {
  const state = ctx.store.getState();
  const orders = state.orders
    .filter((o) => !o.archived)
    .filter((o) => (!rangeFrom ? true : (o.date || '') >= rangeFrom))
    .filter((o) => (!rangeTo ? true : (o.date || '') <= rangeTo));

  const validOrders = orders.filter((o) => o.status !== 'cancelled');
  const shippedOrders = orders.filter((o) => o.status === 'shipped' || o.status === 'delivered');
  const shipRate = validOrders.length ? Math.round((shippedOrders.length / validOrders.length) * 100) : 0;
  const grossSales = validOrders.reduce((s, o) => s + (o.amount || 0), 0);

  // اثر تماس‌ها بر فروش: مشتریانی که تماس ثبت‌شده دارند و سفارش فعال داده‌اند
  const calledPhones = new Set(state.calls.map((c) => normalizePhone(c.phone)).filter(Boolean));
  const attributedOrders = validOrders.filter((o) => calledPhones.has(normalizePhone(o.phone)));
  const attributedRevenue = attributedOrders.reduce((s, o) => s + (o.amount || 0), 0);

  const statusBars = Object.entries(ORDER_STATUSES).map(([k, meta]) => {
    const val = orders.filter((o) => o.status === k).length;
    return { label: meta.label, value: val, display: `${faNumber(val)} سفارش` };
  });

  const sellerMap = new Map();
  for (const o of validOrders) {
    const key = o.seller || 'نامشخص';
    sellerMap.set(key, (sellerMap.get(key) || 0) + (o.amount || 0));
  }
  const sellerBars = Array.from(sellerMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, display: formatToman(value) }));

  const colorBars = countBy(validOrders, (o) => o.color)
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));

  const sizeBars = countBy(validOrders, (o) => o.size)
    .slice(0, 8)
    .map(([label, value]) => ({ label: `سایز ${label}`, value, display: `${faNumber(value)} عدد` }));

  root.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <h3>📊 نمای کلی و تحلیل عملکرد</h3>
        <div class="toolbar">
          <input class="input ltr w-date" id="an-from" placeholder="از 1405/01/01" value="${esc(rangeFrom)}" />
          <input class="input ltr w-date" id="an-to" placeholder="تا 1405/12/29" value="${esc(rangeTo)}" />
          <button type="button" class="btn btn-sm" id="an-reset">پاک‌سازی بازه</button>
        </div>
      </div>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">فروش ناخالص بازه</span>
        <strong class="kpi-value">${formatToman(grossSales)}</strong>
        <span class="kpi-sub">${faNumber(validOrders.length)} سفارش مؤثر</span>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">نرخ ارسال موفق</span>
        <strong class="kpi-value">${faNumber(shipRate)}٪</strong>
        <span class="kpi-sub">${faNumber(shippedOrders.length)} مرسوله ارسال‌شده</span>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">فروش مرتبط با تماس‌های CRM</span>
        <strong class="kpi-value">${formatToman(attributedRevenue)}</strong>
        <span class="kpi-sub">${faNumber(attributedOrders.length)} سفارش با سابقه تماس</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">میانگین سبد خرید</span>
        <strong class="kpi-value">${formatToman(validOrders.length ? grossSales / validOrders.length : 0)}</strong>
      </div>
    </section>

    <div class="two-col">
      <section class="panel">
        <h3>سهم وضعیت سفارش‌ها</h3>
        ${renderBarList(statusBars)}
      </section>
      <section class="panel">
        <h3>عملکرد فروشندگان</h3>
        ${renderBarList(sellerBars, 'ok')}
      </section>
      <section class="panel">
        <h3>رنگ‌های پرطرفدار چرم</h3>
        ${renderBarList(colorBars)}
      </section>
      <section class="panel">
        <h3>توزیع سایز سفارش‌ها</h3>
        ${renderBarList(sizeBars)}
      </section>
    </div>
  `;

  root.querySelector('#an-from')?.addEventListener('change', (e) => {
    rangeFrom = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  root.querySelector('#an-to')?.addEventListener('change', (e) => {
    rangeTo = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  root.querySelector('#an-reset')?.addEventListener('click', () => {
    rangeFrom = '';
    rangeTo = '';
    renderAnalyticsView(root, ctx);
  });
}
