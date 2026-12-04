/**
 * ماژول «حسابداری و سودآوری پیشرفته»
 *
 * شامل:
 * - محاسبه فروش خالص، قیمت تمام‌شده، هزینه ارسال/بسته‌بندی، ما‌به‌التفاوت تعویض و سود خالص
 * - ویرایشگر حسابداری اختصاصی برای هر سفارش
 * - دفتر هزینه‌های عمومی با قابلیت «تکرار ماهانه» (Recurring Monthly Expenses)
 * - تفکیک کنسلی‌ها و تعویض‌ها + مقایسه سودآوری ماهانه
 */

import { esc, cleanText, uid, hasPermission } from '../core/security.js';
import { faNumber, formatToman, parseAmount, toJalaliISO, displayJalali } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { attachTomanFormatter, attachJalaliPickers } from '../ui/jalaliPicker.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';

export function renderAccountingView(root, ctx) {
  const state = ctx.store.getState();
  const canEdit = hasPermission(ctx.store.getRoleState(), 'accounting.edit');
  const activeOrders = state.orders.filter((o) => !o.archived);
  const effective = activeOrders.filter((o) => o.status !== 'cancelled');
  const cancelled = activeOrders.filter((o) => o.status === 'cancelled');
  const exchanges = activeOrders.filter((o) => o.status === 'exchange');

  const grossSales = effective.reduce((s, o) => s + (o.amount || 0) + (o.accounting?.exchangeDiff || 0), 0);
  const cogs = effective.reduce((s, o) => s + (o.accounting?.buyCost || 0), 0);
  const shipAndPack = effective.reduce(
    (s, o) => s + (o.accounting?.shipCost || 0) + (o.accounting?.packCost || 0) + (o.accounting?.otherCost || 0),
    0
  );
  const generalExpenses = state.expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const recurringMonthlyTotal = state.expenses
    .filter((e) => e.recurring)
    .reduce((s, e) => s + (e.amount || 0), 0);
  const commissionRate = Number(state.accountingSettings?.commissionRate || 0);
  const estimatedGrossProfit = grossSales - cogs - shipAndPack;
  const sellerCommissionTotal = Math.max(0, Math.round((estimatedGrossProfit * commissionRate) / 100));
  const netProfit = estimatedGrossProfit - generalExpenses - sellerCommissionTotal;

  const payBars = Object.entries(PAYMENT_METHODS)
    .map(([key, label]) => {
      const sum = effective.filter((o) => o.paymentMethod === key).reduce((s, o) => s + (o.amount || 0), 0);
      return { label, value: sum, display: formatToman(sum) };
    })
    .filter((b) => b.value > 0);

  // مقایسه فروش و سود ماهانه بر اساس سال/ماه شمسی
  const monthlyMap = new Map();
  for (const o of effective) {
    const ym = (o.date || toJalaliISO()).slice(0, 7);
    const cur = monthlyMap.get(ym) || { sales: 0, profit: 0 };
    const buy = o.accounting?.buyCost || 0;
    const sp = (o.accounting?.shipCost || 0) + (o.accounting?.packCost || 0) + (o.accounting?.otherCost || 0);
    cur.sales += (o.amount || 0) + (o.accounting?.exchangeDiff || 0);
    cur.profit += (o.amount || 0) + (o.accounting?.exchangeDiff || 0) - buy - sp;
    monthlyMap.set(ym, cur);
  }
  const monthlyBars = Array.from(monthlyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 6)
    .map(([ym, v]) => ({
      label: `ماه ${ym}`,
      value: Math.max(0, v.profit),
      display: `فروش ${formatToman(v.sales)} · سود ${formatToman(v.profit)}`,
    }));

  const cancelledAmount = cancelled.reduce((s, o) => s + (o.amount || 0), 0);
  const exchangeDiffTotal = effective.reduce((s, o) => s + (o.accounting?.exchangeDiff || 0), 0);

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">فروش خالص (با احتساب مابه‌التفاوت تعویض)</span>
        <strong class="kpi-value">${formatToman(grossSales)}</strong>
        <span class="kpi-sub">${faNumber(effective.length)} مؤثر · ${faNumber(cancelled.length)} کنسلی · ${faNumber(exchanges.length)} تعویض</span>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">بهای تمام‌شده + ارسال و بسته</span>
        <strong class="kpi-value">${formatToman(cogs + shipAndPack)}</strong>
        <span class="kpi-sub">خرید کالا: ${formatToman(cogs)}</span>
      </div>
      <div class="kpi-card bad">
        <span class="kpi-label">هزینه‌های عمومی و پورسانت (${faNumber(commissionRate)}٪)</span>
        <strong class="kpi-value">${formatToman(generalExpenses + sellerCommissionTotal)}</strong>
        <span class="kpi-sub">هزینه ثابت تکرارشونده ماهانه: ${formatToman(recurringMonthlyTotal)}</span>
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

        <div class="mt-3">
          <h4>📅 مقایسه سودآوری ماهانه</h4>
          ${renderBarList(monthlyBars)}
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <h3>🧾 دفتر هزینه‌های عمومی و ثابت</h3>
          <div class="toolbar">
            ${
              canEdit && state.expenses.some((e) => e.recurring)
                ? '<button type="button" class="btn btn-sm" id="acc-clone-rec">🔁 ثبت ماه جدید تکراری‌ها</button>'
                : ''
            }
            ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="acc-add-exp">＋ هزینه جدید</button>' : ''}
          </div>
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
                          <td>
                            <strong>${esc(ex.title)}</strong>
                            ${ex.recurring ? '<span class="pill pill-info">🔁 هر ماه</span>' : ''}
                            <div class="small muted">${esc(ex.category)}</div>
                          </td>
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
        <h3>🔄 خلاصه کنسلی‌ها و تعویض‌ها</h3>
      </div>
      <div class="kpi-grid">
        <div class="kpi-card bad">
          <span class="kpi-label">جمع مبلغ سفارش‌های کنسل‌شده</span>
          <strong class="kpi-value">${formatToman(cancelledAmount)}</strong>
          <span class="kpi-sub">${faNumber(cancelled.length)} سفارش کنسل / مرجوعی</span>
        </div>
        <div class="kpi-card warn">
          <span class="kpi-label">سفارش‌های تعویضی</span>
          <strong class="kpi-value">${faNumber(exchanges.length)} مورد</strong>
          <span class="kpi-sub">جمع مابه‌التفاوت تعویض: ${formatToman(exchangeDiffTotal)}</span>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🧮 جدول سودآوری و ویرایش هزینه‌های هر سفارش</h3>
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
              <th>ارسال/بسته/سایر</th>
              <th>سود ناخالص</th>
              ${canEdit ? '<th>عملیات</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${effective
              .slice(0, 40)
              .map((o) => {
                const buy = o.accounting?.buyCost || 0;
                const sp = (o.accounting?.shipCost || 0) + (o.accounting?.packCost || 0) + (o.accounting?.otherCost || 0);
                const exDiff = o.accounting?.exchangeDiff || 0;
                const prof = (o.amount || 0) + exDiff - buy - sp;
                return `<tr>
                  <td><strong>#${faNumber(o.code)}</strong> · ${esc(o.customerName)}<div class="small muted">${esc(o.product)}</div></td>
                  <td>${formatToman(o.amount)}${exDiff ? `<div class="small muted">تعویض: ${formatToman(exDiff)}</div>` : ''}</td>
                  <td>${formatToman(buy)}</td>
                  <td>${formatToman(sp)}</td>
                  <td><span class="pill ${prof >= 0 ? 'pill-ok' : 'pill-bad'}">${formatToman(prof)}</span></td>
                  ${canEdit ? `<td><button type="button" class="btn btn-sm" data-acc-ord="${esc(o.id)}">✏️ ویرایش هزینه</button></td>` : ''}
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

  root.querySelector('#acc-clone-rec')?.addEventListener('click', () => {
    const today = toJalaliISO();
    let count = 0;
    ctx.store.update((s) => {
      const templates = s.expenses.filter((e) => e.recurring);
      for (const tpl of templates) {
        s.expenses.unshift({
          id: uid('exp'),
          date: today,
          title: `${tpl.title} (دوره جدید)`,
          category: tpl.category,
          amount: tpl.amount,
          recurring: false,
        });
        count += 1;
      }
    }, `ثبت مجدد ${count} هزینه تکراری ماهانه`);
    showToast(`${faNumber(count)} سند هزینه ماهانه جدید ثبت شد.`, 'ok');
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

  root.querySelectorAll('[data-acc-ord]').forEach((btn) => {
    btn.addEventListener('click', () => openOrderAccountingModal(ctx, btn.dataset.accOrd));
  });

  root.querySelector('#acc-add-exp')?.addEventListener('click', () => {
    openDialog({
      title: 'ثبت هزینه جدید',
      html: `
        <form id="exp-form" class="view-container gap-sm">
          <div class="field"><label for="ex-title">شرح هزینه *</label><input class="input" id="ex-title" required /></div>
          <div class="form-grid-2">
            <div class="field"><label for="ex-cat">دسته‌بندی</label><input class="input" id="ex-cat" value="بسته‌بندی و ارسال" /></div>
            <div class="field"><label for="ex-amt">مبلغ (تومان) *</label><input class="input ltr" id="ex-amt" data-toman-input inputmode="numeric" required /></div>
            <div class="field">
              <label for="ex-date">تاریخ سند</label>
              <div class="toolbar">
                <input class="input ltr flex-1" id="ex-date" value="${esc(toJalaliISO())}" />
                <button type="button" class="btn btn-sm" data-jalali-trigger="ex-date" aria-label="تقویم شمسی">📅</button>
              </div>
            </div>
          </div>
          <label class="small"><input type="checkbox" id="ex-rec" /> 🔁 این هزینه هر ماه تکرار شود (اجاره، حقوق، بسته‌بندی ثابت و...)</label>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="ex-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">ثبت هزینه</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        attachTomanFormatter(body);
        attachJalaliPickers(body);
        body.querySelector('#ex-cancel')?.addEventListener('click', close);
        body.querySelector('#exp-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#ex-title').value, 100);
          const category = cleanText(body.querySelector('#ex-cat').value, 50);
          const amount = parseAmount(body.querySelector('#ex-amt').value);
          const date = cleanText(body.querySelector('#ex-date').value, 20) || toJalaliISO();
          const recurring = body.querySelector('#ex-rec').checked;
          ctx.store.update((s) => {
            s.expenses.unshift({ id: uid('exp'), date, title, category, amount, recurring });
          }, `ثبت هزینه: ${title}`);
          close();
          showToast('سند هزینه ثبت شد.', 'ok');
        });
      },
    });
  });
}

function openOrderAccountingModal(ctx, orderId) {
  const order = ctx.store.getState().orders.find((o) => o.id === orderId);
  if (!order) return;
  const acc = order.accounting || { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0, exchangeDiff: 0 };

  openDialog({
    title: `🧮 حسابداری سفارش #${faNumber(order.code)} · ${order.customerName}`,
    html: `
      <form id="ord-acc-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field"><label for="oa-buy">بهای خرید کالا از کارگاه (تومان)</label><input class="input ltr" id="oa-buy" data-toman-input value="${esc(acc.buyCost || 0)}" /></div>
          <div class="field"><label for="oa-ship">هزینه ارسال پستی (تومان)</label><input class="input ltr" id="oa-ship" data-toman-input value="${esc(acc.shipCost || 0)}" /></div>
          <div class="field"><label for="oa-pack">هزینه جعبه و بسته‌بندی (تومان)</label><input class="input ltr" id="oa-pack" data-toman-input value="${esc(acc.packCost || 0)}" /></div>
          <div class="field"><label for="oa-other">سایر هزینه‌ها / کارمزد (تومان)</label><input class="input ltr" id="oa-other" data-toman-input value="${esc(acc.otherCost || 0)}" /></div>
          <div class="field"><label for="oa-exdiff">مابه‌التفاوت تعویض (تومان)</label><input class="input ltr" id="oa-exdiff" data-toman-input value="${esc(acc.exchangeDiff || 0)}" /></div>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="oa-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره ارقام حسابداری</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachTomanFormatter(body);
      body.querySelector('#oa-cancel')?.addEventListener('click', close);
      body.querySelector('#ord-acc-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        ctx.store.update((s) => {
          const target = s.orders.find((x) => x.id === orderId);
          if (!target) return;
          target.accounting = {
            buyCost: parseAmount(body.querySelector('#oa-buy').value),
            shipCost: parseAmount(body.querySelector('#oa-ship').value),
            packCost: parseAmount(body.querySelector('#oa-pack').value),
            otherCost: parseAmount(body.querySelector('#oa-other').value),
            exchangeDiff: parseAmount(body.querySelector('#oa-exdiff').value),
          };
          target.updatedAt = Date.now();
        }, `به‌روزرسانی حسابداری سفارش #${order.code}`);
        close();
        showToast('ارقام حسابداری سفارش ذخیره شد.', 'ok');
      });
    },
  });
}
