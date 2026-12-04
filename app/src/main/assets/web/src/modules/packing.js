/**
 * ماژول «بسته‌بندی و ارسال» (صف کامل سفارش‌های ارسال‌نشده به تفکیک تاریخ، تأمین‌کننده یا فروشنده)
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, displayJalali, formatToman } from '../core/jalali.js';
import { ORDER_STATUSES } from '../core/store.js';
import { showToast } from '../ui/feedback.js';

let groupBy = 'date'; // 'date' | 'supplier' | 'seller' | 'product'

export function renderPackingView(root, ctx) {
  const state = ctx.store.getState();
  const canUpdate = hasPermission(ctx.store.getRoleState(), 'packing.update');
  const queue = state.orders
    .filter((o) => !o.archived && (o.status === 'pending' || o.status === 'packing'))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  const groups = new Map();
  for (const o of queue) {
    const key =
      groupBy === 'date'
        ? displayJalali(o.date)
        : groupBy === 'supplier'
          ? o.supplier || 'نامشخص'
          : groupBy === 'seller'
            ? o.seller || 'نامشخص'
            : o.product || 'نامشخص';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }

  root.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>📦 صف بسته‌بندی و ارسال (${faNumber(queue.length)} سفارش)</h3>
          <p class="muted small">تمام سفارش‌های ارسال‌نشده (حتی روزهای قبل) با قابلیت دسته‌بندی سریع</p>
        </div>
        <div class="chip-bar">
          <button type="button" class="chip ${groupBy === 'date' ? 'active' : ''}" data-pk-grp="date">📅 تاریخ</button>
          <button type="button" class="chip ${groupBy === 'supplier' ? 'active' : ''}" data-pk-grp="supplier">🏭 تأمین‌کننده</button>
          <button type="button" class="chip ${groupBy === 'seller' ? 'active' : ''}" data-pk-grp="seller">👤 فروشنده</button>
          <button type="button" class="chip ${groupBy === 'product' ? 'active' : ''}" data-pk-grp="product">👞 محصول</button>
        </div>
      </div>
    </section>

    ${
      !queue.length
        ? `<section class="panel empty-state"><strong>صف بسته‌بندی خالی است 🎉</strong><span>همه سفارش‌ها ارسال شده‌اند.</span></section>`
        : Array.from(groups.entries())
            .map(
              ([label, items]) => `
          <section class="panel">
            <div class="panel-header">
              <h3>${esc(label)} <span class="pill pill-warn">${faNumber(items.length)} مورد</span></h3>
            </div>
            <div class="card-grid">
              ${items
                .map((o) => {
                  const st = ORDER_STATUSES[o.status] || { label: o.status, tone: 'muted' };
                  const rem = Math.max(0, (o.amount || 0) - (o.deposit || 0));
                  return `<article class="order-card">
                    <div class="order-card-top">
                      <div>
                        <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                        <div class="small muted">${esc(o.city)} · ${esc(o.product)} (${esc(o.color)} / ${esc(o.size)})</div>
                      </div>
                      <span class="pill pill-${esc(st.tone)}">${esc(st.label)}</span>
                    </div>
                    ${rem > 0 ? `<div class="pill pill-bad">⚠️ مانده تسویه: ${formatToman(rem)}</div>` : ''}
                    <div class="small muted">${esc(o.address || 'آدرس ثبت نشده')}</div>
                    <div class="order-actions">
                      ${
                        canUpdate && o.status === 'pending'
                          ? `<button type="button" class="btn btn-sm btn-primary" data-pk-step="${esc(o.id)}" data-to="packing">📦 شروع بسته‌بندی</button>`
                          : ''
                      }
                      ${
                        canUpdate
                          ? `<button type="button" class="btn btn-sm btn-gold" data-pk-barcode="${esc(o.id)}">📮 ثبت بارکد و ارسال</button>`
                          : ''
                      }
                    </div>
                  </article>`;
                })
                .join('')}
            </div>
          </section>`
            )
            .join('')
    }
  `;

  root.querySelectorAll('[data-pk-grp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      groupBy = btn.dataset.pkGrp;
      renderPackingView(root, ctx);
    });
  });

  root.querySelectorAll('[data-pk-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pkStep;
      const nextStatus = btn.dataset.to;
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) {
          target.status = nextStatus;
          target.updatedAt = Date.now();
        }
      }, 'تغییر وضعیت سفارش به در حال بسته‌بندی');
      showToast('سفارش وارد مرحله بسته‌بندی شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-pk-barcode]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.pkBarcode));
  });
}
