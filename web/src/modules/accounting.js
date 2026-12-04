/**
 * ماژول «حسابداری و سودآوری»
 *
 * شامل:
 * - محاسبه فروش خالص (حذف کنسلی‌ها)، قیمت تمام‌شده، هزینه ارسال/بسته‌بندی و سود تخمینی
 * - تفکیک روش‌های پرداخت و پورسانت فروشندگان
 * - دفتر ثبت هزینه‌های عمومی ماهانه
 */

import { esc, cleanText, uid, hasPermission } from '../core/security.js';
import { faNumber, formatToman, parseAmount, toJalaliISO, displayJalali } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';

export function renderAccountingView(root, ctx) {
  const state = ctx.store.getState();
  const canEdit = hasPermission(ctx.store.getRoleState(), 'accounting.edit');
  const activeOrders = state.orders.filter((o) => !o.archived);
  const effective = activeOrders.filter((o) => o.status !== 'cancelled');
  const cancelled = activeOrders.filter((o) => o.status === 'cancelled');

  const grossSales = effective.reduce((s, o) => s + (o.amount || 0), 0);
  const cogs = effective.reduce((s, o) => s + (o.accounting?.buyCost || 0), 0);
  const shipAndPack = effective.reduce(
    (s, o) => s + (o.accounting?.shipCost || 0) + (o.accounting?.packCost || 0) + (o.accounting?.otherCost || 0),
    0
  );
  const generalExpenses = state.expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const commissionRate = Number(state.accountingSettings?.commissionRate || 0);
  const estimatedGrossProfit = grossSales - cogs - shipAndPack;
  const sellerCommissionTotal = Math.max(0, Math.round((estimatedGrossProfit * commissionRate) / 100));
  const netProfit = estimatedGrossProfit - generalExpenses - sellerCommissionTotal;

  const payBars = Object.entries(PAYMENT_METHODS).map(([key, label]) => {
    const sum = effective.filter((o) => o.paymentMethod === key).reduce((s, o) => s + (o.amount || 0), 0);
    return { label, value: sum, display: formatToman(sum) };
  }).filter((b) => b.value > 0);

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">فروش خالص (بدون کنسلی)</span>
        <strong class="kpi-value">${formatToman(grossSales)}</strong>
        <span class="kpi-sub">${faNumber(effective.length)} سفارش مؤثر · ${faNumber(cancelled.length)} کنسلی</span>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">بهای تمام‌شده + ارسال و بسته</span>
        <strong class="kpi-value">${formatToman(cogs + shipAndPack)}</strong>
        <span class="kpi-sub">خرید کالا: ${formatToman(cogs)}</span>
      </div>
      <div class="kpi-card bad">
        <span class="kpi-label">هزینه‌های عمومی و پورسانت (${faNumber(commissionRate)}٪)</span>
        <strong class="kpi-value">${formatToman(generalExpenses + sellerCommissionTotal)}</strong>
        <span class="kpi-sub">${faNumber(state.expenses.length)} سند هزینه</span>
      </div>
      <div class="kpi-card ${netProfit >= 0 ? 'ok' : 'bad'}">
        <span class="kpi-label">سود خالص تخمینی</span>
        <strong class="kpi-value">${formatToman(netProfit)}</strong>
        <span class="kpi-sub">حاشیه سود: ${grossSales ? faNumber(Math.round((netProfit / grossSales) * 100)) : '۰'}٪</span>
      </div>
    </section>

    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>💳 فروش به تفکیک روش پرداخت</h3>
        </div>
        ${renderBarList(payBars, 'ok')}
      </section>

      <section class="panel">
        <div class="panel-header">
          <h3>🧾 دفتر هزینه‌های عمومی</h3>
          ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="acc-add-exp">＋ ثبت هزینه جدید</button>' : ''}
        </div>
        ${
          state.expenses.length
            ? `<div class="table-wrap">
                <table class="data-table">
                  <thead><tr><th>تاریخ</th><th>شرح هزینه</th><th>مبلغ</th><th></th></tr></thead>
                  <tbody>
                    ${state.expenses
                      .map(
                        (ex) => `<tr>
                          <td>${displayJalali(ex.date)}</td>
                          <td><strong>${esc(ex.title)}</strong><div class="small muted">${esc(ex.category)}</div></td>
                          <td>${formatToman(ex.amount)}</td>
                          <td>${canEdit ? `<button type="button" class="btn btn-sm btn-danger" data-exp-del="${esc(ex.id)}">حذف</button>` : ''}</td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : '<p class="muted small">هزینه‌ای ثبت نشده است.</p>'
        }
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <h3>🧮 جدول سودآوری سفارش‌ها</h3>
        ${
          canEdit
            ? `<div class="toolbar small">
                 <label for="acc-comm-rate">نرخ پورسانت فروش (٪):</label>
                 <input class="input ltr w-short" id="acc-comm-rate" type="number" min="0" max="50" value="${esc(commissionRate)}" />
               </div>`
            : ''
        }
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>سفارش</th>
              <th>فروش</th>
              <th>خرید کالا</th>
              <th>ارسال و بسته</th>
              <th>سود ناخالص</th>
            </tr>
          </thead>
          <tbody>
            ${effective
              .slice(0, 30)
              .map((o) => {
                const buy = o.accounting?.buyCost || 0;
                const sp = (o.accounting?.shipCost || 0) + (o.accounting?.packCost || 0) + (o.accounting?.otherCost || 0);
                const prof = (o.amount || 0) - buy - sp;
                return `<tr>
                  <td><strong>#${faNumber(o.code)}</strong> · ${esc(o.customerName)}<div class="small muted">${esc(o.product)}</div></td>
                  <td>${formatToman(o.amount)}</td>
                  <td>${formatToman(buy)}</td>
                  <td>${formatToman(sp)}</td>
                  <td><span class="pill ${prof >= 0 ? 'pill-ok' : 'pill-bad'}">${formatToman(prof)}</span></td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  root.querySelector('#acc-comm-rate')?.addEventListener('change', (e) => {
    const val = Math.max(0, Math.min(50, Number(e.target.value) || 0));
    ctx.store.update((s) => {
      s.accountingSettings.commissionRate = val;
    }, `تغییر نرخ پورسانت به ${val}%`);
  });

  root.querySelectorAll('[data-exp-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.expDel;
      ctx.store.update((s) => {
        s.expenses = s.expenses.filter((x) => x.id !== id);
      }, 'حذف یک ردیف هزینه از حسابداری');
      showToast('هزینه حذف شد.', 'ok');
    });
  });

  root.querySelector('#acc-add-exp')?.addEventListener('click', () => {
    openDialog({
      title: 'ثبت هزینه جدید',
      html: `
        <form id="exp-form" class="view-container gap-sm">
          <div class="field"><label for="ex-title">شرح هزینه *</label><input class="input" id="ex-title" required /></div>
          <div class="form-grid-2">
            <div class="field"><label for="ex-cat">دسته‌بندی</label><input class="input" id="ex-cat" value="بسته‌بندی و ارسال" /></div>
            <div class="field"><label for="ex-amt">مبلغ (تومان) *</label><input class="input ltr" id="ex-amt" inputmode="numeric" required /></div>
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="ex-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">ثبت هزینه</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#ex-cancel')?.addEventListener('click', close);
        body.querySelector('#exp-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#ex-title').value, 100);
          const category = cleanText(body.querySelector('#ex-cat').value, 50);
          const amount = parseAmount(body.querySelector('#ex-amt').value);
          ctx.store.update((s) => {
            s.expenses.unshift({ id: uid('exp'), date: toJalaliISO(), title, category, amount });
          }, `ثبت هزینه: ${title}`);
          close();
          showToast('سند هزینه ثبت شد.', 'ok');
        });
      },
    });
  });
}
