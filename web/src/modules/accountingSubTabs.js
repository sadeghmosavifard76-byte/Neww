/**
 * زیرتب‌های تخصصی حسابداری «امپراطور چرم» (بخش‌های ۴-۶ تا ۴-۱۱)
 *
 * شامل:
 * - مطالبات پلتفرم‌های اقساطی (اسنپ‌پی/دیجی‌پی/ترب‌پی)، تسویه گروهی، سن مطالبات و بیعانه‌های باز
 * - تأمین‌کننده‌ها و حساب پرداختنی (بدهی، پرداخت با تخصیص چندسفارشی، نرخ مرجوعی)
 * - صندوق، بانک (فقط ۴ رقم آخر کارت)، انتقال، برداشت/سرمایه مالک، مغایرت‌گیری، چک‌ها و موجودی کالا
 * - دفتر روزنامه دوطرفه (سند خودکار و دستی تراز) و ترازنامه آزمایشی
 * - گزارش‌های جامع (فروشنده، دسته، تأمین‌کننده، پرداخت، شهر، محصول، رنگ/سایز، دلیل مرجوعی، پورسانت، LTV، ممیزی)
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { renderEntityCard } from '../ui/listCards.js';
import { renderLoadMoreFooter, bindProgressiveList } from '../ui/lazyList.js';
import {
  accRepo,
  Money,
  Dates,
  Calc,
  Ledger,
  Reports,
  buildSafeCsv,
  PAYMENT_METHOD_KEYS,
  CHART_OF_ACCOUNTS,
  detectProductCategory,
} from '../core/accountingEngine.js';
import { detectColorAndSize, normalizeSupplierName } from '../core/crmEngine.js';

const PAY_LABEL = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
const ACC_LABEL = Object.fromEntries(CHART_OF_ACCOUNTS.map((a) => [a.key, `${a.code} · ${a.label}`]));

function fmt(n, masked, approx = false) {
  return Money.format(n, { masked, approx });
}

function fmtShort(n, masked) {
  if (masked) return Money.format(n, { masked: true });
  const num = Number(n) || 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  const trimDec = (v) =>
    faNumber(v.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1').replace('.', '٫'));
  if (abs >= 1_000_000_000) return `${sign}${trimDec((abs / 1_000_000_000).toFixed(1))} میلیارد`;
  if (abs >= 1_000_000) return `${sign}${trimDec((abs / 1_000_000).toFixed(1))} میلیون`;
  if (abs >= 10_000) return `${sign}${faNumber(Math.round(abs / 1000))} هزار`;
  return `${sign}${faNumber(Math.round(abs))} تومان`;
}

function isMob() {
  return typeof window !== 'undefined' && window.innerWidth <= 780;
}

function bindSubKpiTaps(scope) {
  scope.querySelectorAll('.acc-kpi-tap').forEach((card) => {
    if (card.dataset.kpiTapBound) return;
    card.dataset.kpiTapBound = '1';
    card.addEventListener('click', () => {
      const valEl = card.querySelector('.kpi-value') || card;
      const expanded = card.classList.toggle('is-full-amt');
      valEl.textContent = expanded ? card.dataset.kpiFull : card.dataset.kpiShort;
      if (expanded && card.dataset.kpiFull) {
        showToast(`${card.dataset.kpiLabel || 'مبلغ دقیق'}: ${card.dataset.kpiFull}`, 'default', 2600);
      }
    });
  });
}

const SUB_PAGE_STEP = 20;

/* ============================================================================
 * ۱. تب مطالبات اقساطی و بیعانه‌های باز (Receivables & Deposits)
 * ============================================================================ */

let recPendingLimit = SUB_PAGE_STEP;
let recDepositsLimit = SUB_PAGE_STEP;
let recSettledLimit = SUB_PAGE_STEP;
let recSortMode = 'age_desc';

export function renderReceivablesTab(container, shared) {
  const { ctx, state, accData, omMap, role, actor, masked, viewMode = 'r' } = shared;
  const rec = shared.receivables || Reports.computeReceivables(state.orders, accData, omMap);
  const sortedPending = [...rec.pending].sort((a, b) => {
    if (recSortMode === 'amt_desc') return (b.expectedNet || 0) - (a.expectedNet || 0);
    if (recSortMode === 'date_desc') return String(b.date || '').localeCompare(String(a.date || ''));
    return (b.ageDays || 0) - (a.ageDays || 0);
  });
  const visiblePending = sortedPending.slice(0, recPendingLimit);
  const visibleDeposits = rec.deposits.slice(0, recDepositsLimit);
  const visibleSettled = rec.settled.slice(0, recSettledLimit);
  const useCards = viewMode === 'c' || isMob();
  const canSettle = hasPermission(role, 'acc.settle');
  const canCsv = hasPermission(role, 'acc.csv');

  const renderPendingCard = (r) =>
    renderEntityCard({
      tone: r.ageDays > 30 ? 'bad' : r.ageDays > 7 ? 'warn' : 'info',
      leadingHtml: canSettle
        ? `<input type="checkbox" class="rec-chk" value="${esc(r.orderId)}" aria-label="انتخاب سفارش" />`
        : '',
      codeHtml: `<span class="u-code-pill">#${faOrderCode(r.code, r.orderId)}</span>`,
      titleHtml: esc(r.customerName),
      statusHtml: `<span class="pill ${r.ageDays > 30 ? 'pill-bad' : r.ageDays > 7 ? 'pill-warn' : 'pill-ok'}">${faNumber(r.ageDays)} روز</span>`,
      metaItems: [
        `<span>📅 ${esc(r.date)}</span>`,
        `<span class="pill pill-info">${esc(PAY_LABEL[r.payKey] || r.payKey)}</span>`,
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>فروش خالص: <strong class="toman-amt">${esc(fmt(r.netSales, masked))}</strong></span>
          <span>کمیسیون تخمینی: <span class="muted toman-amt">${esc(fmt(r.estimatedFee, masked))}</span></span>
          <span>قابل دریافت: <strong class="toman-amt">${esc(fmt(r.expectedNet, masked))}</strong></span>
        </div>
      `,
    });

  const renderPendingRow = (r) => `<tr>
    ${canSettle ? `<td><input type="checkbox" class="rec-chk" value="${esc(r.orderId)}" aria-label="انتخاب سفارش" /></td>` : ''}
    <td>#${faOrderCode(r.code, r.orderId)}</td>
    <td class="small">${esc(r.date)}</td>
    <td>${esc(r.customerName)}</td>
    <td><span class="pill pill-info">${esc(PAY_LABEL[r.payKey] || r.payKey)}</span></td>
    <td class="toman-amt">${esc(fmt(r.netSales, masked))}</td>
    <td class="col-hide-sm muted toman-amt">${esc(fmt(r.estimatedFee, masked))}</td>
    <td class="toman-amt"><strong>${esc(fmt(r.expectedNet, masked))}</strong></td>
    <td><span class="pill ${r.ageDays > 30 ? 'pill-bad' : r.ageDays > 7 ? 'pill-warn' : 'pill-ok'}">${faNumber(r.ageDays)} روز</span></td>
  </tr>`;

  const renderDepositCard = (d) =>
    renderEntityCard({
      tone: d.remaining > 0 ? 'bad' : 'ok',
      codeHtml: `<span class="u-code-pill">#${faOrderCode(d.code, d.orderId)}</span>`,
      titleHtml: esc(d.customerName),
      statusHtml: `<span class="pill ${d.remaining > 0 ? 'pill-bad' : 'pill-ok'}">${d.remaining > 0 ? 'مانده‌دار' : 'تسویه'}</span>`,
      metaItems: [
        d.date ? `<span>📅 ${esc(d.date)}</span>` : '',
        d.product ? `<span>👞 ${esc(d.product)}</span>` : '',
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>کل: <strong class="toman-amt">${esc(fmt(d.gross, masked))}</strong></span>
          <span>بیعانه: <strong class="ok-text toman-amt">${esc(fmt(d.deposit, masked))}</strong></span>
          <span>مانده: <strong class="bad-text toman-amt">${esc(fmt(d.remaining, masked))}</strong></span>
        </div>
      `,
      actionsHtml: `<button type="button" class="btn btn-sm btn-primary" data-open-prof="${esc(d.phone)}">👤 پروفایل و یادآوری</button>`,
    });

  const renderDepositRow = (d) => `<tr>
    <td>#${faOrderCode(d.code, d.orderId)}</td>
    <td>${esc(d.customerName)}</td>
    <td class="toman-amt">${esc(fmt(d.gross, masked))}</td>
    <td class="ok-text toman-amt">${esc(fmt(d.deposit, masked))}</td>
    <td class="bad-text toman-amt"><strong>${esc(fmt(d.remaining, masked))}</strong></td>
    <td><button type="button" class="btn btn-sm" data-open-prof="${esc(d.phone)}">👤 پروفایل و یادآوری</button></td>
  </tr>`;

  const renderSettledCard = (s) =>
    renderEntityCard({
      tone: 'ok',
      codeHtml: `<span class="u-code-pill">#${faOrderCode(s.code, s.orderId)}</span>`,
      titleHtml: esc(PAY_LABEL[s.payKey] || s.payKey),
      statusHtml: `<span class="pill pill-ok">${esc(s.settledAt || 'تسویه')}</span>`,
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>واریز واقعی: <strong class="toman-amt">${esc(fmt(s.settledAmount, masked))}</strong></span>
          <span>کمیسیون: <strong class="toman-amt">${esc(fmt(s.realFee, masked))}</strong></span>
          <span>اختلاف: <strong class="toman-amt ${s.feeVariance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(s.feeVariance, masked))}</strong></span>
        </div>
      `,
    });

  const renderSettledRow = (s) => `<tr>
    <td>#${faOrderCode(s.code, s.orderId)}</td>
    <td>${esc(PAY_LABEL[s.payKey] || s.payKey)}</td>
    <td class="small">${esc(s.settledAt)}</td>
    <td class="toman-amt">${esc(fmt(s.settledAmount, masked))}</td>
    <td class="toman-amt">${esc(fmt(s.realFee, masked))}</td>
    <td class="toman-amt ${s.feeVariance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(s.feeVariance, masked))}</td>
  </tr>`;

  container.innerHTML = `
    <div class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card warn-bar acc-kpi-tap" data-kpi-full="${esc(fmt(rec.totalPending, masked))}" data-kpi-short="${esc(fmtShort(rec.totalPending, masked))}" data-kpi-label="مطالبات در انتظار">
        <span class="kpi-label">مطالبات در انتظار</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(rec.totalPending, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.pending.length)} سفارش اقساطی · لمس برای دقیق</span>
      </button>
      <button type="button" class="kpi-card acc-kpi-tap" data-kpi-full="${esc(fmt(rec.aging.d0_7, masked))}" data-kpi-short="${esc(fmtShort(rec.aging.d0_7, masked))}" data-kpi-label="سن ۰ تا ۷ روز">
        <span class="kpi-label">سن ۰ تا ۷ روز</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(rec.aging.d0_7, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count0_7)} سفارش</span>
      </button>
      <button type="button" class="kpi-card warn-bar acc-kpi-tap" data-kpi-full="${esc(fmt(rec.aging.d8_30, masked))}" data-kpi-short="${esc(fmtShort(rec.aging.d8_30, masked))}" data-kpi-label="سن ۸ تا ۳۰ روز">
        <span class="kpi-label">سن ۸ تا ۳۰ روز</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(rec.aging.d8_30, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count8_30)} سفارش</span>
      </button>
      <button type="button" class="kpi-card bad-bar acc-kpi-tap" data-kpi-full="${esc(fmt(rec.aging.d31_plus, masked))}" data-kpi-short="${esc(fmtShort(rec.aging.d31_plus, masked))}" data-kpi-label="معوق (+۳۱ روز)">
        <span class="kpi-label">معوق (+۳۱ روز)</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(rec.aging.d31_plus, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count31_plus)} سفارش</span>
      </button>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>💳 مطالبات در انتظار تسویه</h3>
        <div class="toolbar">
          <select class="select acc-sort-sel" id="rec-sort-sel" aria-label="مرتب‌سازی مطالبات">
            <option value="age_desc" ${recSortMode === 'age_desc' ? 'selected' : ''}>بیشترین سن</option>
            <option value="amt_desc" ${recSortMode === 'amt_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
            <option value="date_desc" ${recSortMode === 'date_desc' ? 'selected' : ''}>جدیدترین</option>
          </select>
          ${canSettle && rec.pending.length ? '<button type="button" class="btn btn-primary btn-sm" id="rec-batch-btn">✅ تسویه گروهی</button>' : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="rec-csv-btn">⬇️ CSV</button>' : ''}
        </div>
      </div>
      ${
        visiblePending.length
          ? useCards
            ? `<div class="u-card-grid" id="rec-pending-list">${visiblePending.map(renderPendingCard).join('')}</div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      ${canSettle ? '<th><input type="checkbox" id="rec-chk-all" aria-label="انتخاب همه" /></th>' : ''}
                      <th>سفارش</th><th>تاریخ</th><th>مشتری</th><th>پلتفرم</th>
                      <th>فروش خالص</th><th class="col-hide-sm">کمیسیون تخمینی</th><th>خالص قابل دریافت</th><th>سن</th>
                    </tr>
                  </thead>
                  <tbody id="rec-pending-list">${visiblePending.map(renderPendingRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">همه‌ی مطالبات اقساطی تسویه شده‌اند 🎉</div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'rec-pending-more',
        shown: visiblePending.length,
        total: sortedPending.length,
        step: SUB_PAGE_STEP,
      })}
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🧾 بیعانه‌ها و مانده‌دارها</h3>
          <span class="pill pill-warn">${faNumber(rec.deposits.length)} مورد</span>
        </div>
        ${
          visibleDeposits.length
            ? useCards
              ? `<div class="u-card-grid" id="rec-dep-list">${visibleDeposits.map(renderDepositCard).join('')}</div>`
              : `<div class="table-wrap">
                  <table class="u-list-table">
                    <thead><tr><th>سفارش</th><th>مشتری</th><th>کل سفارش</th><th>بیعانه</th><th>مانده</th><th>عملیات</th></tr></thead>
                    <tbody id="rec-dep-list">${visibleDeposits.map(renderDepositRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">بیعانه یا سفارش مانده‌داری ثبت نشده است.</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'rec-dep-more',
          shown: visibleDeposits.length,
          total: rec.deposits.length,
          step: SUB_PAGE_STEP,
        })}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3>✅ تسویه‌های اخیر</h3>
          <span class="pill pill-ok">${faNumber(rec.settled.length)} مورد</span>
        </div>
        ${
          visibleSettled.length
            ? useCards
              ? `<div class="u-card-grid" id="rec-settled-list">${visibleSettled.map(renderSettledCard).join('')}</div>`
              : `<div class="table-wrap">
                  <table class="u-list-table">
                    <thead><tr><th>سفارش</th><th>پلتفرم</th><th>تاریخ تسویه</th><th>واریز واقعی</th><th>کمیسیون واقعی</th><th>اختلاف</th></tr></thead>
                    <tbody id="rec-settled-list">${visibleSettled.map(renderSettledRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">هنوز تسویه‌ای ثبت نشده است.</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'rec-settled-more',
          shown: visibleSettled.length,
          total: rec.settled.length,
          step: SUB_PAGE_STEP,
        })}
      </div>
    </div>
  `;

  bindSubKpiTaps(container);

  container.querySelector('#rec-sort-sel')?.addEventListener('change', (ev) => {
    recSortMode = ev.target.value;
    recPendingLimit = SUB_PAGE_STEP;
    renderReceivablesTab(container, shared);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-settled-more',
    items: rec.settled,
    initialShown: visibleSettled.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      recSettledLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#rec-settled-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderSettledCard : renderSettledRow).join(''));
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-pending-more',
    items: sortedPending,
    initialShown: visiblePending.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      recPendingLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#rec-pending-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML(
        'beforeend',
        slice.map(useCards ? renderPendingCard : renderPendingRow).join('')
      );
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-dep-more',
    items: rec.deposits,
    initialShown: visibleDeposits.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      recDepositsLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#rec-dep-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML(
        'beforeend',
        slice.map(useCards ? renderDepositCard : renderDepositRow).join('')
      );
    },
  });

  container.querySelector('#rec-chk-all')?.addEventListener('change', (e) => {
    container.querySelectorAll('.rec-chk').forEach((c) => {
      c.checked = e.target.checked;
    });
  });

  const onRecClick = (ev) => {
    const profBtn = ev.target.closest('[data-open-prof]');
    if (profBtn) ctx.actions.openCustomerProfile?.(profBtn.dataset.openProf);
  };
  container.querySelectorAll(':scope > *').forEach((el) => el.addEventListener('click', onRecClick));

  container.querySelector('#rec-batch-btn')?.addEventListener('click', () => {
    const selectedIds = Array.from(container.querySelectorAll('.rec-chk:checked')).map((c) => c.value);
    if (!selectedIds.length) {
      showToast('حداقل یک سفارش را برای تسویه انتخاب کنید.', 'warn');
      return;
    }
    const items = rec.pending.filter((x) => selectedIds.includes(x.orderId));
    const estNet = items.reduce((a, x) => a + x.expectedNet, 0);
    const estFee = items.reduce((a, x) => a + x.estimatedFee, 0);

    openDialog({
      title: `تسویه گروهی (${faNumber(items.length)} سفارش)`,
      bottomSheet: true,
      html: `
        <form id="rec-settle-form" class="view-container gap-sm">
          <div class="small muted">مبلغ قابل انتظار: <strong>${esc(fmt(estNet, masked))}</strong> · کمیسیون تخمینی: <strong>${esc(fmt(estFee, masked))}</strong></div>
          <div class="form-grid-2">
            <div class="field">
              <label for="st-amt">مبلغ واریزی واقعی کل (تومان)</label>
              <input class="input ltr" id="st-amt" value="${estNet}" required />
            </div>
            <div class="field">
              <label for="st-fee">کمیسیون واقعی کسرشده کل (تومان)</label>
              <input class="input ltr" id="st-fee" value="${estFee}" required />
            </div>
            <div class="field">
              <label for="st-date">تاریخ واریز (شمسی)</label>
              <input class="input ltr" id="st-date" value="${esc(toJalaliISO())}" required />
            </div>
          </div>
          <div class="toolbar justify-end">
            <button type="submit" class="btn btn-primary">ثبت تسویه گروهی</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#rec-settle-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          const amt = Money.parseToman(body.querySelector('#st-amt').value);
          const fee = Money.parseToman(body.querySelector('#st-fee').value);
          const dt = body.querySelector('#st-date').value.trim();
          if (!amt.ok || !fee.ok) {
            showToast(amt.error || fee.error, 'bad');
            return;
          }
          submitting = true;
          try {
            accRepo.settleBatchOrders(selectedIds, {
              settledTotal: amt.value,
              settledAt: dt,
              realFeeTotal: fee.value,
              actor,
            });
            showToast('تسویه گروهی با موفقیت ثبت شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#rec-csv-btn')?.addEventListener('click', () => {
    const headers = ['سفارش', 'تاریخ', 'مشتری', 'پلتفرم', 'وضعیت', 'فروش خالص', 'کمیسیون تخمینی', 'واریز واقعی', 'کمیسیون واقعی', 'اختلاف کمیسیون', 'سن (روز)'];
    const all = [...rec.pending, ...rec.settled];
    const rows = all.map((r) => [
      r.code || r.orderId, r.date, r.customerName, PAY_LABEL[r.payKey] || r.payKey,
      r.status === 'settled' ? 'تسویه‌شده' : 'در انتظار',
      r.netSales, r.estimatedFee, r.settledAmount, r.realFee, r.feeVariance, r.ageDays,
    ]);
    downloadBlob(`emperor-receivables-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * ۲. تب تأمین‌کننده‌ها و حساب پرداختنی (Suppliers AP)
 * ============================================================================ */

let supSortMode = 'debt_desc';
let supVisibleLimit = SUB_PAGE_STEP;

export function renderSuppliersTab(container, shared) {
  const { state, accData, omMap, role, actor, masked, viewMode = 'r', supplierLedgers = null } = shared;
  const rawSuppliers = supplierLedgers || Reports.computeSupplierLedgers(state.orders, accData, omMap);
  const suppliers = [...rawSuppliers].sort((a, b) => {
    if (supSortMode === 'buy_desc') return (b.totalPurchases || 0) - (a.totalPurchases || 0);
    if (supSortMode === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (supSortMode === 'ret_desc') return (b.returnRateBp || 0) - (a.returnRateBp || 0);
    return (b.balance || 0) - (a.balance || 0);
  });
  const visibleSuppliers = suppliers.slice(0, supVisibleLimit);
  const canEdit = hasPermission(role, 'acc.supplier');
  const totalDebt = suppliers.reduce((a, s) => a + Math.max(0, s.balance), 0);
  const topDebtor = [...rawSuppliers].sort((a, b) => (b.balance || 0) - (a.balance || 0))[0] || null;
  const warnRateBp = accData.settings.returnRateWarnBp || 1000;
  const useCards = viewMode === 'c' || isMob();

  const renderSupCard = (s) =>
    renderEntityCard({
      tone: s.balance > 0 ? 'bad' : 'ok',
      titleHtml: esc(s.name),
      statusHtml: `<span class="pill ${s.returnRateBp >= warnRateBp ? 'pill-bad' : 'pill-ok'}">مرجوعی ${Money.formatPctFromBp(s.returnRateBp)}</span>`,
      metaItems: [
        s.phone ? `<span class="ltr mono">${esc(s.phone)}</span>` : '',
        `<span>${faNumber(s.ordersCount)} سفارش</span>`,
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>خرید: <strong class="toman-amt">${esc(fmt(s.totalPurchases, masked))}</strong></span>
          <span>پرداختی: <strong class="ok-text toman-amt">${esc(fmt(s.totalPaid, masked))}</strong></span>
          <span>مانده بدهی: <strong class="toman-amt ${s.balance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(s.balance, masked))}</strong></span>
          <span>سود: <strong class="toman-amt ${s.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(s.profit, masked))}</strong></span>
        </div>
      `,
    });

  const renderSupRow = (s) => `<tr>
    <td><strong>${esc(s.name)}</strong>${s.phone ? `<div class="small muted ltr">${esc(s.phone)}</div>` : ''}</td>
    <td>${faNumber(s.ordersCount)}</td>
    <td class="toman-amt">${esc(fmt(s.totalPurchases, masked))}</td>
    <td class="ok-text toman-amt">${esc(fmt(s.totalPaid, masked))}</td>
    <td class="toman-amt ${s.balance > 0 ? 'bad-text' : 'ok-text'}"><strong>${esc(fmt(s.balance, masked))}</strong></td>
    <td class="col-hide-sm toman-amt ${s.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(s.profit, masked))}</td>
    <td class="col-hide-sm"><span class="pill ${s.returnRateBp >= warnRateBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(s.returnRateBp)}</span></td>
  </tr>`;

  container.innerHTML = `
    <div class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card bad-bar acc-kpi-tap" data-kpi-full="${esc(fmt(totalDebt, masked))}" data-kpi-short="${esc(fmtShort(totalDebt, masked))}" data-kpi-label="کل بدهی تأمین‌کنندگان">
        <span class="kpi-label">کل بدهی تأمین‌کنندگان</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(totalDebt, masked))}</strong>
        <span class="kpi-sub">${faNumber(suppliers.length)} تأمین‌کننده · لمس برای دقیق</span>
      </button>
      <button type="button" class="kpi-card acc-kpi-tap" data-kpi-full="${esc(fmt(topDebtor?.balance || 0, masked))}" data-kpi-short="${esc(fmtShort(topDebtor?.balance || 0, masked))}" data-kpi-label="بیشترین بدهی (${esc(topDebtor?.name || '—')})">
        <span class="kpi-label">بیشترین بدهی · ${esc(topDebtor?.name || '—')}</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(topDebtor?.balance || 0, masked))}</strong>
        <span class="kpi-sub">لمس برای رقم دقیق</span>
      </button>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>🏭 تأمین‌کننده‌ها و مانده بدهی</h3>
        <div class="toolbar">
          <select class="select acc-sort-sel" id="sup-sort-sel" aria-label="مرتب‌سازی تأمین‌کننده‌ها">
            <option value="debt_desc" ${supSortMode === 'debt_desc' ? 'selected' : ''}>بیشترین بدهی</option>
            <option value="buy_desc" ${supSortMode === 'buy_desc' ? 'selected' : ''}>بیشترین خرید</option>
            <option value="profit_desc" ${supSortMode === 'profit_desc' ? 'selected' : ''}>بیشترین سود</option>
            <option value="ret_desc" ${supSortMode === 'ret_desc' ? 'selected' : ''}>بیشترین مرجوعی</option>
          </select>
          ${
            canEdit
              ? `<button type="button" class="btn btn-sm" id="sup-new-btn">＋ تأمین‌کننده</button>
                 <button type="button" class="btn btn-primary btn-sm" id="sup-pay-btn">💸 ثبت پرداخت</button>`
              : ''
          }
        </div>
      </div>
      ${
        visibleSuppliers.length
          ? useCards
            ? `<div class="u-card-grid" id="sup-list-body">${visibleSuppliers.map(renderSupCard).join('')}</div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>نام تأمین‌کننده</th><th>تعداد سفارش</th><th>جمع خرید</th><th>پرداختی</th>
                      <th>مانده بدهی</th><th class="col-hide-sm">سود ایجادشده</th><th class="col-hide-sm">نرخ مرجوعی</th>
                    </tr>
                  </thead>
                  <tbody id="sup-list-body">${visibleSuppliers.map(renderSupRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">تأمین‌کننده‌ای ثبت نشده است.</div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'sup-load-more',
        shown: visibleSuppliers.length,
        total: suppliers.length,
        step: SUB_PAGE_STEP,
      })}
    </div>
  `;

  bindSubKpiTaps(container);

  container.querySelector('#sup-sort-sel')?.addEventListener('change', (ev) => {
    supSortMode = ev.target.value;
    supVisibleLimit = SUB_PAGE_STEP;
    renderSuppliersTab(container, shared);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#sup-load-more',
    items: suppliers,
    initialShown: visibleSuppliers.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      supVisibleLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#sup-list-body');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderSupCard : renderSupRow).join(''));
    },
  });

  container.querySelector('#sup-new-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن تأمین‌کننده جدید',
      bottomSheet: true,
      html: `
        <form id="sup-form" class="view-container gap-sm">
          <div class="field"><label for="sn-name">نام کارگاه / تأمین‌کننده *</label><input class="input" id="sn-name" required /></div>
          <div class="form-grid-2">
            <div class="field"><label for="sn-phone">تلفن تماس</label><input class="input ltr" id="sn-phone" /></div>
            <div class="field"><label for="sn-open">مانده بدهی اولیه (تومان)</label><input class="input ltr" id="sn-open" value="0" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#sup-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.saveSupplier({
              name: body.querySelector('#sn-name').value,
              phone: body.querySelector('#sn-phone').value,
              openingBalance: body.querySelector('#sn-open').value,
            }, actor);
            showToast('تأمین‌کننده ثبت شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#sup-pay-btn')?.addEventListener('click', () => {
    const accounts = accData.accounts || [];
    openDialog({
      title: 'ثبت پرداخت به تأمین‌کننده (با تخصیص به سفارش‌ها)',
      bottomSheet: true,
      html: `
        <form id="sup-pay-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="sp-sup">تأمین‌کننده</label>
              <select class="select" id="sp-sup">
                ${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (مانده: ${esc(fmt(s.balance, masked))})</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="sp-from">از حساب</label>
              <select class="select" id="sp-from">
                ${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label for="sp-amt">مبلغ پرداختی (تومان) *</label><input class="input ltr" id="sp-amt" required /></div>
            <div class="field"><label for="sp-date">تاریخ پرداخت (شمسی)</label><input class="input ltr" id="sp-date" value="${esc(toJalaliISO())}" required /></div>
            <div class="field">
              <label for="sp-method">روش پرداخت</label>
              <select class="select" id="sp-method">
                <option value="کارت‌به‌کارت">کارت‌به‌کارت</option>
                <option value="نقد">نقد</option>
                <option value="چک">چک</option>
              </select>
            </div>
            <div class="field"><label for="sp-note">توضیح</label><input class="input" id="sp-note" placeholder="شماره پیگیری یا شرح" /></div>
          </div>
          <div class="field">
            <label>تخصیص به سفارش‌های تسویه‌نشده این تأمین‌کننده (اختیاری)</label>
            <div id="sp-alloc-list" class="stack"></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت پرداخت</button></div>
        </form>
      `,
      onMount(body, close) {
        const supSel = body.querySelector('#sp-sup');
        const allocEl = body.querySelector('#sp-alloc-list');
        const renderAllocs = () => {
          const s = suppliers.find((x) => x.id === supSel.value);
          if (!s?.unpaidOrders?.length) {
            allocEl.innerHTML = '<div class="small muted">سفارش پرداخت‌نشده‌ای برای این تأمین‌کننده ثبت نشده است.</div>';
            return;
          }
          allocEl.innerHTML = s.unpaidOrders
            .map(
              (o) => `<label class="item-check-row toolbar justify-between">
                <span><input type="checkbox" class="sp-al-chk" value="${esc(o.orderId)}" data-buy="${esc(o.buy)}" /> #${faOrderCode(o.code, o.orderId)} · ${esc(o.product)} (${esc(o.date)})</span>
                <strong>${esc(fmt(o.buy, masked))}</strong>
              </label>`
            )
            .join('');
        };
        renderAllocs();
        supSel?.addEventListener('change', renderAllocs);

        let submitting = false;
        body.querySelector('#sup-pay-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          const allocations = Array.from(body.querySelectorAll('.sp-al-chk:checked')).map((c) => ({
            orderId: c.value,
            amount: Number(c.dataset.buy) || 0,
          }));
          submitting = true;
          try {
            accRepo.addPayment({
              kind: 'supplier',
              supplierId: supSel.value,
              from: body.querySelector('#sp-from').value,
              amount: body.querySelector('#sp-amt').value,
              date: body.querySelector('#sp-date').value,
              method: body.querySelector('#sp-method').value,
              note: body.querySelector('#sp-note').value,
              allocations,
            }, actor);
            showToast('پرداخت به تأمین‌کننده ثبت و به سفارش‌ها تخصیص یافت.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });
}

/* ============================================================================
 * ۳. تب صندوق، بانک، چک‌ها و موجودی کالا (Cash, Bank, Cheques & Inventory)
 * ============================================================================ */

let chqSortMode = 'due_asc';
let chqVisibleLimit = SUB_PAGE_STEP;
let invSortMode = 'qty_asc';
let invVisibleLimit = SUB_PAGE_STEP;

export function renderBankChequeTab(container, shared) {
  const { state, accData, omMap, role, actor, masked, viewMode = 'r', accountBalances = null } = shared;
  const balances = accountBalances || Reports.computeAccountBalances(state.orders, accData, omMap);
  const rawCheques = (accData.cheques || []).filter((c) => !c.deletedAt);
  const cheques = [...rawCheques].sort((a, b) => {
    if (chqSortMode === 'amt_desc') return (Number(b.amount) || 0) - (Number(a.amount) || 0);
    if (chqSortMode === 'status') return String(a.status || '').localeCompare(String(b.status || ''));
    return String(a.due || '').localeCompare(String(b.due || ''));
  });
  const visibleCheques = cheques.slice(0, chqVisibleLimit);

  const rawInventory = accData.inventory || [];
  const inventory = [...rawInventory].sort((a, b) => {
    if (invSortMode === 'cost_desc') return (Number(b.avgCost) || 0) - (Number(a.avgCost) || 0);
    if (invSortMode === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
    return (Number(a.qty) || 0) - (Number(b.qty) || 0);
  });
  const visibleInventory = inventory.slice(0, invVisibleLimit);

  const canCheque = hasPermission(role, 'acc.cheque');
  const today = toJalaliISO();
  const useCards = viewMode === 'c' || isMob();

  const renderChequeCard = (c) =>
    renderEntityCard({
      tone: c.status === 'bounced' ? 'bad' : c.status === 'cleared' ? 'ok' : c.dir === 'in' ? 'info' : 'warn',
      titleHtml: esc(c.partyName || 'طرف حساب'),
      statusHtml: `<span class="pill ${c.dir === 'in' ? 'pill-ok' : 'pill-warn'}">${c.dir === 'in' ? 'دریافتی' : 'پرداختی'}</span>`,
      metaItems: [
        `<span>شماره ${esc(c.no)} · ${esc(c.bank)}</span>`,
        `<span>سررسید: ${esc(c.due)}</span>`,
      ],
      financeHtml: `<strong class="u-ord-amount toman-amt">${esc(fmt(c.amount, masked))}</strong>`,
      actionsHtml: canCheque
        ? `<select class="select small" data-chq-status="${esc(c.id)}" aria-label="وضعیت چک">
             <option value="pending" ${c.status === 'pending' ? 'selected' : ''}>در جریان</option>
             <option value="cleared" ${c.status === 'cleared' ? 'selected' : ''}>وصول‌شده</option>
             <option value="bounced" ${c.status === 'bounced' ? 'selected' : ''}>برگشتی</option>
           </select>`
        : `<span class="pill pill-muted">${esc(c.status)}</span>`,
    });

  const renderChequeRow = (c) => `<tr>
    <td><span class="pill ${c.dir === 'in' ? 'pill-ok' : 'pill-warn'}">${c.dir === 'in' ? 'دریافتی' : 'پرداختی'}</span></td>
    <td class="small">${esc(c.no)} · ${esc(c.bank)}</td>
    <td>${esc(c.partyName)}</td>
    <td class="toman-amt"><strong>${esc(fmt(c.amount, masked))}</strong></td>
    <td class="small">${esc(c.due)}</td>
    <td>
      ${
        canCheque
          ? `<select class="select small" data-chq-status="${esc(c.id)}" aria-label="وضعیت چک">
               <option value="pending" ${c.status === 'pending' ? 'selected' : ''}>در جریان</option>
               <option value="cleared" ${c.status === 'cleared' ? 'selected' : ''}>وصول‌شده</option>
               <option value="bounced" ${c.status === 'bounced' ? 'selected' : ''}>برگشتی</option>
             </select>`
          : esc(c.status)
      }
    </td>
  </tr>`;

  const renderInvCard = (it) => {
    const low = it.qty <= it.minQty;
    const slow = (Dates.toEpochDay(today) - (Dates.toEpochDay(it.lastMovedDate) || 0)) >= 45;
    return renderEntityCard({
      tone: low ? 'bad' : slow ? 'warn' : 'ok',
      codeHtml: it.sku ? `<span class="u-code-pill">${esc(it.sku)}</span>` : '',
      titleHtml: esc(it.name),
      statusHtml: low
        ? '<span class="pill pill-bad">موجودی کم</span>'
        : slow
          ? '<span class="pill pill-warn">کم‌گردش</span>'
          : '<span class="pill pill-ok">مناسب</span>',
      metaItems: [`<span>${esc(it.color || '—')} / سایز ${esc(it.size || '—')}</span>`],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>موجودی: <strong>${faNumber(it.qty)} عدد</strong></span>
          <span>بهای میانگین: <strong class="toman-amt">${esc(fmt(it.avgCost, masked))}</strong></span>
        </div>
      `,
    });
  };

  const renderInvRow = (it) => {
    const low = it.qty <= it.minQty;
    const slow = (Dates.toEpochDay(today) - (Dates.toEpochDay(it.lastMovedDate) || 0)) >= 45;
    return `<tr>
      <td><strong>${esc(it.name)}</strong><div class="small muted">${esc(it.sku)}</div></td>
      <td class="small">${esc(it.color)} / ${esc(it.size)}</td>
      <td><strong>${faNumber(it.qty)}</strong></td>
      <td class="toman-amt">${esc(fmt(it.avgCost, masked))}</td>
      <td>${low ? '<span class="pill pill-bad">موجودی کم</span>' : slow ? '<span class="pill pill-warn">کم‌گردش</span>' : '<span class="pill pill-ok">مناسب</span>'}</td>
    </tr>`;
  };

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>🏦 صندوق، کارت‌ها و کیف پول‌ها</h3>
        ${
          canCheque
            ? `<div class="toolbar">
                 <button type="button" class="btn btn-sm" id="acc-add-btn">＋ حساب</button>
                 <button type="button" class="btn btn-primary btn-sm" id="acc-move-btn">⇄ انتقال / برداشت</button>
               </div>`
            : ''
        }
      </div>
      <div class="kpi-grid acc-kpi-2x2">
        ${balances
          .map(
            (a) => `<div class="kpi-card">
              <span class="kpi-label">${esc(a.name)}${a.last4 ? ` · ****${faNumber(a.last4)}` : ''}</span>
              <button type="button" class="acc-bal-tap acc-kpi-tap" data-kpi-full="${esc(fmt(a.computedBalance, masked))}" data-kpi-short="${esc(fmtShort(a.computedBalance, masked))}" data-kpi-label="${esc(a.name)}">
                <strong class="kpi-value toman-amt ${a.computedBalance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(a.computedBalance, masked))}</strong>
              </button>
              <span class="kpi-sub">
                ${
                  a.variance !== null
                    ? `اختلاف (${esc(a.reconciledAt)}): <strong class="toman-amt ${a.variance === 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(a.variance, masked))}</strong>`
                    : 'لمس مبلغ برای دقیق'
                }
              </span>
              ${canCheque ? `<button type="button" class="btn btn-sm mt-1" data-reconcile="${esc(a.id)}">⚖️ مغایرت‌گیری</button>` : ''}
            </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🧾 چک‌های دریافتی و پرداختی</h3>
          <div class="toolbar">
            <select class="select acc-sort-sel" id="chq-sort-sel" aria-label="مرتب‌سازی چک‌ها">
              <option value="due_asc" ${chqSortMode === 'due_asc' ? 'selected' : ''}>نزدیک‌ترین سررسید</option>
              <option value="amt_desc" ${chqSortMode === 'amt_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
              <option value="status" ${chqSortMode === 'status' ? 'selected' : ''}>بر اساس وضعیت</option>
            </select>
            ${canCheque ? '<button type="button" class="btn btn-primary btn-sm" id="chq-add-btn">＋ ثبت چک</button>' : ''}
          </div>
        </div>
        ${
          visibleCheques.length
            ? useCards
              ? `<div class="u-card-grid" id="chq-list-body">${visibleCheques.map(renderChequeCard).join('')}</div>`
              : `<div class="table-wrap">
                  <table class="u-list-table">
                    <thead><tr><th>نوع</th><th>شماره / بانک</th><th>طرف حساب</th><th>مبلغ</th><th>سررسید</th><th>وضعیت</th></tr></thead>
                    <tbody id="chq-list-body">${visibleCheques.map(renderChequeRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">چکی ثبت نشده است.</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'chq-load-more',
          shown: visibleCheques.length,
          total: cheques.length,
          step: SUB_PAGE_STEP,
        })}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3>📦 موجودی کالا (میانگین موزون)</h3>
          <div class="toolbar">
            <select class="select acc-sort-sel" id="inv-sort-sel" aria-label="مرتب‌سازی موجودی">
              <option value="qty_asc" ${invSortMode === 'qty_asc' ? 'selected' : ''}>کمترین موجودی</option>
              <option value="cost_desc" ${invSortMode === 'cost_desc' ? 'selected' : ''}>بیشترین بها</option>
              <option value="name_asc" ${invSortMode === 'name_asc' ? 'selected' : ''}>حروف الفبا</option>
            </select>
            ${canCheque ? '<button type="button" class="btn btn-sm" id="inv-add-btn">＋ ورود / تعدیل موجودی</button>' : ''}
          </div>
        </div>
        ${
          visibleInventory.length
            ? useCards
              ? `<div class="u-card-grid" id="inv-list-body">${visibleInventory.map(renderInvCard).join('')}</div>`
              : `<div class="table-wrap">
                  <table class="u-list-table">
                    <thead><tr><th>کد / محصول</th><th>رنگ / سایز</th><th>موجودی</th><th>بهای میانگین موزون</th><th>وضعیت</th></tr></thead>
                    <tbody id="inv-list-body">${visibleInventory.map(renderInvRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">کالایی در انبار ثبت نشده است.</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'inv-load-more',
          shown: visibleInventory.length,
          total: inventory.length,
          step: SUB_PAGE_STEP,
        })}
      </div>
    </div>
  `;

  bindSubKpiTaps(container);

  container.querySelector('#chq-sort-sel')?.addEventListener('change', (ev) => {
    chqSortMode = ev.target.value;
    chqVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });
  container.querySelector('#inv-sort-sel')?.addEventListener('change', (ev) => {
    invSortMode = ev.target.value;
    invVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#chq-load-more',
    items: cheques,
    initialShown: visibleCheques.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      chqVisibleLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#chq-list-body');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderChequeCard : renderChequeRow).join(''));
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#inv-load-more',
    items: inventory,
    initialShown: visibleInventory.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      invVisibleLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#inv-list-body');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderInvCard : renderInvRow).join(''));
    },
  });

  container.querySelector('#chq-list-body')?.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-chq-status]');
    if (!sel) return;
    accRepo.updateChequeStatus(sel.dataset.chqStatus, sel.value, actor);
    showToast('وضعیت چک به‌روزرسانی شد.', 'ok');
  });

  container.querySelectorAll('[data-reconcile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = balances.find((a) => a.id === btn.dataset.reconcile);
      if (!acc) return;
      openDialog({
        title: `مغایرت‌گیری · ${acc.name}`,
        bottomSheet: true,
        html: `
          <form id="rec-acc-form" class="view-container gap-sm">
            <div class="small muted">مانده ثبت‌شده در سیستم: <strong class="toman-amt">${esc(fmt(acc.computedBalance, masked))}</strong></div>
            <div class="field">
              <label for="ra-actual">موجودی واقعی شمارش‌شده / پیامک بانک (تومان)</label>
              <input class="input ltr" id="ra-actual" value="${acc.computedBalance}" required />
            </div>
            <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت مغایرت‌گیری</button></div>
          </form>
        `,
        onMount(body, close) {
          let submitting = false;
          body.querySelector('#rec-acc-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            if (submitting) return;
            submitting = true;
            try {
              accRepo.reconcileAccount(acc.id, body.querySelector('#ra-actual').value, actor);
              showToast('مغایرت‌گیری ثبت شد.', 'ok');
              close();
            } catch (err) {
              submitting = false;
              showToast(err.message, 'bad');
            }
          });
        },
      });
    });
  });

  container.querySelector('#acc-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن صندوق / کارت بانکی / کیف پول',
      bottomSheet: true,
      html: `
        <form id="new-acc-form" class="view-container gap-sm">
          <div class="field"><label for="na-name">نام حساب *</label><input class="input" id="na-name" required /></div>
          <div class="form-grid-2">
            <div class="field">
              <label for="na-kind">نوع حساب</label>
              <select class="select" id="na-kind">
                <option value="bank">کارت / حساب بانکی</option>
                <option value="cash">صندوق / تنخواه</option>
                <option value="wallet">کیف پول پلتفرم</option>
              </select>
            </div>
            <div class="field"><label for="na-last4">فقط ۴ رقم آخر کارت (امنیتی)</label><input class="input ltr" id="na-last4" maxlength="4" placeholder="1234" /></div>
            <div class="field"><label for="na-open">مانده اولیه (تومان)</label><input class="input ltr" id="na-open" value="0" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره حساب</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#new-acc-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.saveAccount({
              name: body.querySelector('#na-name').value,
              kind: body.querySelector('#na-kind').value,
              last4: body.querySelector('#na-last4').value,
              openingBalance: body.querySelector('#na-open').value,
            }, actor);
            showToast('حساب جدید اضافه شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#acc-move-btn')?.addEventListener('click', () => {
    const accounts = accData.accounts || [];
    openDialog({
      title: 'انتقال بین حساب‌ها / برداشت شخصی / سرمایه‌گذاری مالک',
      bottomSheet: true,
      html: `
        <form id="move-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="mv-kind">نوع عملیات (جدا از هزینه‌های فروشگاه)</label>
              <select class="select" id="mv-kind">
                <option value="transfer">انتقال بین حساب‌ها / شارژ تنخواه</option>
                <option value="owner_draw">برداشت شخصی مالک</option>
                <option value="owner_invest">سرمایه‌گذاری / تزریق نقدینگی مالک</option>
              </select>
            </div>
            <div class="field"><label for="mv-amt">مبلغ (تومان) *</label><input class="input ltr" id="mv-amt" required /></div>
            <div class="field">
              <label for="mv-from">حساب مبدأ</label>
              <select class="select" id="mv-from">${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label for="mv-to">حساب مقصد</label>
              <select class="select" id="mv-to">${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
            </div>
            <div class="field"><label for="mv-date">تاریخ (شمسی)</label><input class="input ltr" id="mv-date" value="${esc(today)}" required /></div>
            <div class="field"><label for="mv-note">توضیح</label><input class="input" id="mv-note" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت تراکنش</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#move-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.addPayment({
              kind: body.querySelector('#mv-kind').value,
              from: body.querySelector('#mv-from').value,
              to: body.querySelector('#mv-to').value,
              amount: body.querySelector('#mv-amt').value,
              date: body.querySelector('#mv-date').value,
              note: body.querySelector('#mv-note').value,
            }, actor);
            showToast('تراکنش حساب ثبت شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#chq-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'ثبت چک دریافتی / پرداختی',
      bottomSheet: true,
      html: `
        <form id="chq-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="cq-dir">نوع چک</label>
              <select class="select" id="cq-dir">
                <option value="out">پرداختی (بدهی ما)</option>
                <option value="in">دریافتی (طلب ما)</option>
              </select>
            </div>
            <div class="field"><label for="cq-no">شماره چک / صیادی *</label><input class="input ltr" id="cq-no" required /></div>
            <div class="field"><label for="cq-bank">نام بانک *</label><input class="input" id="cq-bank" required /></div>
            <div class="field"><label for="cq-amt">مبلغ (تومان) *</label><input class="input ltr" id="cq-amt" required /></div>
            <div class="field"><label for="cq-due">تاریخ سررسید (شمسی) *</label><input class="input ltr" id="cq-due" value="${esc(today)}" required /></div>
            <div class="field"><label for="cq-party">طرف حساب *</label><input class="input" id="cq-party" required /></div>
          </div>
          <div class="field"><label for="cq-note">توضیح</label><input class="input" id="cq-note" /></div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت چک</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#chq-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.saveCheque({
              dir: body.querySelector('#cq-dir').value,
              no: body.querySelector('#cq-no').value,
              bank: body.querySelector('#cq-bank').value,
              amount: body.querySelector('#cq-amt').value,
              due: body.querySelector('#cq-due').value,
              partyName: body.querySelector('#cq-party').value,
              note: body.querySelector('#cq-note').value,
            }, actor);
            showToast('چک ثبت شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#inv-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'ورود خرید جدید یا تعدیل موجودی (میانگین موزون)',
      bottomSheet: true,
      html: `
        <form id="inv-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field"><label for="iv-sku">کد کالا (SKU)</label><input class="input ltr" id="iv-sku" placeholder="مثلاً DRB-BRN-42" /></div>
            <div class="field"><label for="iv-name">نام مدل *</label><input class="input" id="iv-name" required /></div>
            <div class="field"><label for="iv-color">رنگ</label><input class="input" id="iv-color" /></div>
            <div class="field"><label for="iv-size">سایز</label><input class="input" id="iv-size" /></div>
            <div class="field"><label for="iv-delta">تغییر تعداد (مثبت=ورود، منفی=خروج)</label><input class="input ltr" id="iv-delta" value="1" required /></div>
            <div class="field"><label for="iv-cost">قیمت خرید واحد (تومان)</label><input class="input ltr" id="iv-cost" value="0" /></div>
            <div class="field"><label for="iv-min">حد هشدار موجودی کم</label><input class="input ltr" id="iv-min" value="2" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت در انبار</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#inv-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.adjustInventory({
              sku: body.querySelector('#iv-sku').value,
              name: body.querySelector('#iv-name').value,
              color: body.querySelector('#iv-color').value,
              size: body.querySelector('#iv-size').value,
              qtyDelta: body.querySelector('#iv-delta').value,
              unitCost: body.querySelector('#iv-cost').value,
              minQty: body.querySelector('#iv-min').value,
            }, actor);
            showToast('موجودی و بهای میانگین موزون به‌روزرسانی شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });
}

/* ============================================================================
 * ۴. تب دفتر روزنامه دوطرفه و ترازنامه آزمایشی (Ledger)
 * ============================================================================ */

let ledgerVisibleLimit = SUB_PAGE_STEP;
let tbSortMode = 'code_asc';

export function renderLedgerTab(container, shared) {
  const { summary, accData, role, actor, masked, ledgerData = null } = shared;
  const entries = ledgerData?.entries || Ledger.buildAutoEntries(summary, accData);
  const tb = ledgerData?.trialBalance || Ledger.computeTrialBalance(entries);
  const sortedTbAccounts = [...tb.accounts].sort((a, b) => {
    if (tbSortMode === 'bal_desc') return Math.abs(b.balance || 0) - Math.abs(a.balance || 0);
    if (tbSortMode === 'debit_desc') return (b.debit || 0) - (a.debit || 0);
    return String(a.code || '').localeCompare(String(b.code || ''));
  });
  const canLedger = hasPermission(role, 'acc.ledger');
  const canCsv = hasPermission(role, 'acc.csv');
  const visibleEntries = entries.slice(0, ledgerVisibleLimit);
  const useCards = isMob();

  const renderLedgerCard = (e) => `
    <details class="acc-mcard">
      <summary class="acc-mcard-top">
        <div class="acc-mcard-head">
          <strong>${esc(e.desc)}</strong>
          <span class="small muted">📅 ${esc(e.date)}</span>
        </div>
        <span class="pill ${e.auto ? 'pill-info' : 'pill-gold'}">${e.auto ? 'خودکار' : 'دستی'}</span>
      </summary>
      <div class="acc-mcard-body">
        ${(e.lines || [])
          .map(
            (l) => `<div><span>${esc(ACC_LABEL[l.account] || l.account)}</span><strong class="toman-amt ${l.debit > 0 ? 'ok-text' : 'bad-text'}">${l.debit > 0 ? `بد ${esc(fmt(l.debit, masked, false))}` : `بس ${esc(fmt(l.credit, masked, false))}`}</strong></div>`
          )
          .join('')}
      </div>
    </details>
  `;

  const renderLedgerRow = (e) => `<tr>
    <td class="small">${esc(e.date)}</td>
    <td><span class="pill ${e.auto ? 'pill-info' : 'pill-gold'}">${e.auto ? 'خودکار' : 'دستی'}</span></td>
    <td>${esc(e.desc)}</td>
    <td class="small">
      ${(e.lines || [])
        .map(
          (l) => `<div>${esc(ACC_LABEL[l.account] || l.account)}: ${l.debit > 0 ? `<span class="ok-text toman-amt">بد ${esc(fmt(l.debit, masked, false))}</span>` : `<span class="bad-text toman-amt">بس ${esc(fmt(l.credit, masked, false))}</span>`}</div>`
        )
        .join('')}
    </td>
  </tr>`;

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>⚖️ ترازنامه آزمایشی (${esc(summary.startIso)} تا ${esc(summary.endIso)})</h3>
        <div class="toolbar">
          <span class="pill ${tb.balanced ? 'pill-ok' : 'pill-bad'}">${tb.balanced ? '✅ تراز کامل' : '❌ عدم تراز'}</span>
          <select class="select acc-sort-sel" id="tb-sort-sel" aria-label="مرتب‌سازی ترازنامه">
            <option value="code_asc" ${tbSortMode === 'code_asc' ? 'selected' : ''}>کد حساب</option>
            <option value="bal_desc" ${tbSortMode === 'bal_desc' ? 'selected' : ''}>بیشترین مانده</option>
            <option value="debit_desc" ${tbSortMode === 'debit_desc' ? 'selected' : ''}>بیشترین گردش</option>
          </select>
          ${canLedger ? '<button type="button" class="btn btn-primary btn-sm" id="ldg-manual-btn">＋ سند دستی</button>' : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="ldg-csv-btn">⬇️ CSV</button>' : ''}
        </div>
      </div>
      <div class="acc-mob-cards">
        ${sortedTbAccounts
          .map(
            (a) => `<details class="acc-mcard">
              <summary class="acc-mcard-top">
                <div class="acc-mcard-head">
                  <strong>${esc(a.label)}</strong>
                  <span class="small muted">کد ${esc(a.code)}</span>
                </div>
                <strong class="toman-amt ${a.balance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(a.balance, masked))}</strong>
              </summary>
              <div class="acc-mcard-body">
                <div><span>گردش بدهکار</span><strong class="toman-amt">${esc(fmt(a.debit, masked))}</strong></div>
                <div><span>گردش بستانکار</span><strong class="toman-amt">${esc(fmt(a.credit, masked))}</strong></div>
                <div><span>مانده دقیق</span><strong class="toman-amt ${a.balance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(a.balance, masked))}</strong></div>
              </div>
            </details>`
          )
          .join('')}
      </div>
      <div class="table-wrap acc-desk-table">
        <table>
          <thead><tr><th>کد و عنوان حساب</th><th>گردش بدهکار</th><th>گردش بستانکار</th><th>مانده</th></tr></thead>
          <tbody>
            ${sortedTbAccounts
              .map(
                (a) => `<tr>
                  <td><strong>${esc(a.code)} · ${esc(a.label)}</strong></td>
                  <td class="toman-amt">${esc(fmt(a.debit, masked))}</td>
                  <td class="toman-amt">${esc(fmt(a.credit, masked))}</td>
                  <td class="toman-amt ${a.balance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(a.balance, masked))}</td>
                </tr>`
              )
              .join('')}
            <tr>
              <td><strong>جمع کل ترازنامه</strong></td>
              <td class="toman-amt"><strong>${esc(fmt(tb.totalDebit, masked))}</strong></td>
              <td class="toman-amt"><strong>${esc(fmt(tb.totalCredit, masked))}</strong></td>
              <td><strong>${tb.balanced ? '۰ تومان (تراز)' : 'نامتوازن'}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>📒 دفتر روزنامه (${faNumber(entries.length)} سند)</h3>
      </div>
      ${
        useCards
          ? `<div class="stack" id="ldg-entries-tbody">${visibleEntries.map(renderLedgerCard).join('')}</div>`
          : `<div class="table-wrap">
              <table>
                <thead><tr><th>تاریخ</th><th>نوع</th><th>شرح سند</th><th>ردیف‌های بدهکار / بستانکار</th></tr></thead>
                <tbody id="ldg-entries-tbody">
                  ${visibleEntries.map(renderLedgerRow).join('')}
                </tbody>
              </table>
            </div>`
      }
      ${renderLoadMoreFooter({
        buttonId: 'ldg-load-more',
        shown: visibleEntries.length,
        total: entries.length,
        step: SUB_PAGE_STEP,
      })}
    </div>
  `;

  container.querySelector('#tb-sort-sel')?.addEventListener('change', (ev) => {
    tbSortMode = ev.target.value;
    renderLedgerTab(container, shared);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#ldg-load-more',
    items: entries,
    initialShown: visibleEntries.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      ledgerVisibleLimit = n;
    },
    onAppendSlice: (slice) => {
      const tbody = container.querySelector('#ldg-entries-tbody');
      if (!tbody) return;
      tbody.insertAdjacentHTML('beforeend', slice.map(useCards ? renderLedgerCard : renderLedgerRow).join(''));
    },
  });

  container.querySelector('#ldg-manual-btn')?.addEventListener('click', () => {
    const accOpts = CHART_OF_ACCOUNTS.map((a) => `<option value="${esc(a.key)}">${esc(a.code)} · ${esc(a.label)}</option>`).join('');
    openDialog({
      title: 'ثبت سند دستی دوطرفه (تراز بدهکار و بستانکار اجباری)',
      bottomSheet: true,
      html: `
        <form id="manual-jrn-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field"><label for="mj-date">تاریخ شمسی *</label><input class="input ltr" id="mj-date" value="${esc(toJalaliISO())}" required /></div>
            <div class="field"><label for="mj-desc">شرح سند *</label><input class="input" id="mj-desc" required /></div>
            <div class="field"><label for="mj-d-acc">حساب بدهکار</label><select class="select" id="mj-d-acc">${accOpts}</select></div>
            <div class="field"><label for="mj-d-amt">مبلغ بدهکار (تومان)</label><input class="input ltr" id="mj-d-amt" required /></div>
            <div class="field"><label for="mj-c-acc">حساب بستانکار</label><select class="select" id="mj-c-acc">${accOpts}</select></div>
            <div class="field"><label for="mj-c-amt">مبلغ بستانکار (تومان)</label><input class="input ltr" id="mj-c-amt" required /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت سند</button></div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#manual-jrn-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          const dAmt = Money.parseToman(body.querySelector('#mj-d-amt').value);
          const cAmt = Money.parseToman(body.querySelector('#mj-c-amt').value);
          if (!dAmt.ok || !cAmt.ok) {
            showToast(dAmt.error || cAmt.error, 'bad');
            return;
          }
          submitting = true;
          try {
            accRepo.addManualJournal({
              date: body.querySelector('#mj-date').value,
              desc: body.querySelector('#mj-desc').value,
              lines: [
                { account: body.querySelector('#mj-d-acc').value, debit: dAmt.value, credit: 0 },
                { account: body.querySelector('#mj-c-acc').value, debit: 0, credit: cAmt.value },
              ],
            }, actor);
            showToast('سند تراز در دفتر روزنامه ثبت شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#ldg-csv-btn')?.addEventListener('click', () => {
    const headers = ['تاریخ', 'نوع', 'شرح', 'حساب', 'بدهکار', 'بستانکار'];
    const rows = [];
    for (const e of entries) {
      for (const l of e.lines || []) {
        rows.push([e.date, e.auto ? 'خودکار' : 'دستی', e.desc, ACC_LABEL[l.account] || l.account, l.debit, l.credit]);
      }
    }
    downloadBlob(`emperor-ledger-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * ۵. تب گزارش‌های سودآوری، پورسانت فروشندگان، LTV و لاگ ممیزی (Reports & Audit)
 * ============================================================================ */

let repCommSort = 'comm_desc';
let repGrpSort = 'profit_desc';
let repLtvSort = 'ltv_desc';
let repLtvLimit = SUB_PAGE_STEP;
let repAuditLimit = SUB_PAGE_STEP;

export function renderReportsAuditTab(container, shared) {
  const { ctx, state, summary, accData, omMap, cxMap, role, masked } = shared;
  const rg = shared.reportsGroups;
  const sortGroupList = (arr) =>
    [...arr].sort((a, b) => {
      if (repGrpSort === 'sales_desc') return (b.sales || 0) - (a.sales || 0);
      if (repGrpSort === 'margin_desc') return (b.marginBp || 0) - (a.marginBp || 0);
      if (repGrpSort === 'orders_desc') return (b.orders || 0) - (a.orders || 0);
      if (repGrpSort === 'ret_desc') return (b.returnRateBp || 0) - (a.returnRateBp || 0);
      return (b.profit || 0) - (a.profit || 0);
    });

  const bySeller = sortGroupList(rg?.bySeller || Reports.groupBreakdown(summary.rows, (r) => r.order.seller || 'نامشخص'));
  const byCat = sortGroupList(rg?.byCat || Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product)));
  const bySup = sortGroupList(rg?.bySup || Reports.groupBreakdown(summary.rows, (r) => normalizeSupplierName(r.order.supplier)));
  const byPay = sortGroupList(rg?.byPay || Reports.groupBreakdown(summary.rows, (r) => PAY_LABEL[r.payKey] || r.payKey));
  const byCity = sortGroupList(rg?.byCity || Reports.groupBreakdown(summary.rows, (r) => r.order.city || 'نامشخص'));
  const byProd = sortGroupList(rg?.byProd || Reports.groupBreakdown(summary.rows, (r) => r.order.product || 'نامشخص')).slice(0, 20);
  const byColorSize = sortGroupList(
    rg?.byColorSize ||
      Reports.groupBreakdown(summary.rows, (r) => {
        const cs = detectColorAndSize(r.order.product, r.order.color, r.order.size);
        return `${cs.color || 'نامشخص'} · سایز ${cs.size || '—'}`;
      })
  ).slice(0, 20);
  const byReturnReason = shared.returnReasons || Calc.buildReturnReasonsReport(state.orders, accData, omMap);

  const rawCommissions = rg?.commissions || Calc.calculateSellerCommissions(summary.rows, accData.settings);
  const commissions = [...rawCommissions].sort((a, b) => {
    if (repCommSort === 'sales_desc') return (b.sales || 0) - (a.sales || 0);
    if (repCommSort === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (repCommSort === 'orders_desc') return (b.orders || 0) - (a.orders || 0);
    return (b.commission || 0) - (a.commission || 0);
  });

  const rawLtv = shared.ltvList || Reports.computeCustomerLtv(state.orders, accData, omMap, cxMap);
  const ltvList = [...rawLtv].sort((a, b) => {
    if (repLtvSort === 'sales_desc') return (b.netSales || 0) - (a.netSales || 0);
    if (repLtvSort === 'orders_desc') return (b.orders || 0) - (a.orders || 0);
    return (b.netLtv || 0) - (a.netLtv || 0);
  });
  const visibleLtv = ltvList.slice(0, repLtvLimit);

  const canAudit = hasPermission(role, 'acc.audit');
  const canCsv = hasPermission(role, 'acc.csv');
  const auditLogs = canAudit ? accRepo.getAuditLog().slice(0, 100) : [];
  const visibleAudit = auditLogs.slice(0, repAuditLimit);
  const warnRetBp = accData.settings.returnRateWarnBp || 1000;

  const renderLtvCard = (c) => `<div class="acc-mcard">
    <div class="acc-mcard-top">
      <div class="acc-mcard-head">
        <strong>${esc(c.name)}</strong>
        <span class="small muted">${faNumber(c.orders)} سفارش · <span class="ltr">${esc(c.displayPhone)}</span></span>
      </div>
      <strong class="toman-amt ${c.netLtv >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(c.netLtv, masked))}</strong>
    </div>
    <div class="toolbar justify-between mt-1">
      <span class="small muted">فروش: <strong class="toman-amt">${esc(fmtShort(c.netSales, masked))}</strong></span>
      <button type="button" class="btn btn-sm" data-ltv-prof="${esc(c.phone)}">👤 پروفایل</button>
    </div>
  </div>`;

  const renderLtvRow = (c) => `<tr>
    <td><strong>${esc(c.name)}</strong><div class="small muted ltr">${esc(c.displayPhone)}</div></td>
    <td>${faNumber(c.orders)}</td>
    <td class="toman-amt">${esc(fmt(c.netSales, masked))}</td>
    <td class="toman-amt">${esc(fmt(c.ordersProfit, masked))}</td>
    <td class="toman-amt ${c.cxCosts > c.ordersProfit ? 'bad-text' : 'muted'}">${esc(fmt(c.cxCosts, masked))}</td>
    <td class="toman-amt ${c.netLtv >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(c.netLtv, masked))}</strong></td>
    <td><button type="button" class="btn btn-sm" data-ltv-prof="${esc(c.phone)}">👤 پروفایل</button></td>
  </tr>`;

  const renderAuditCard = (a) => `<div class="acc-mcard">
    <div class="acc-mcard-top">
      <div class="acc-mcard-head">
        <strong>${esc(a.by)} · ${esc(a.entity)}</strong>
        <span class="small muted">${esc(new Date(a.at).toLocaleString('fa-IR'))}</span>
      </div>
      <span class="pill pill-info">${esc(a.action)}</span>
    </div>
    ${a.entityId ? `<div class="small muted ltr mt-1">${esc(String(a.entityId).slice(0, 22))}</div>` : ''}
  </div>`;

  const renderAuditRow = (a) => `<tr>
    <td class="small muted">${esc(new Date(a.at).toLocaleString('fa-IR'))}</td>
    <td class="small"><strong>${esc(a.by)}</strong></td>
    <td class="small"><span class="pill pill-info">${esc(a.action)}</span></td>
    <td class="small">${esc(a.entity)}</td>
    <td class="small ltr muted">${esc(String(a.entityId || '').slice(0, 14))}</td>
  </tr>`;

  const renderGroupTable = (title, list) => `
    <div class="panel">
      <div class="panel-header"><h3>${esc(title)}</h3><span class="pill pill-info">${faNumber(list.length)} ردیف</span></div>
      ${
        list.length
          ? `<div class="acc-mob-cards">
              ${list
                .slice(0, SUB_PAGE_STEP)
                .map(
                  (x) => `<details class="acc-mcard">
                    <summary class="acc-mcard-top">
                      <div class="acc-mcard-head">
                        <strong>${esc(x.label)}</strong>
                        <span class="small muted">${faNumber(x.orders)} سفارش · حاشیه ${Money.formatPctFromBp(x.marginBp)}</span>
                      </div>
                      <strong class="toman-amt ${x.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(x.profit, masked))}</strong>
                    </summary>
                    <div class="acc-mcard-body">
                      <div><span>فروش خالص</span><strong class="toman-amt">${esc(fmt(x.sales, masked))}</strong></div>
                      <div><span>سود دقیق</span><strong class="toman-amt ${x.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(x.profit, masked))}</strong></div>
                      <div><span>نرخ مرجوعی</span><span class="pill ${x.returnRateBp >= warnRetBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(x.returnRateBp)}</span></div>
                    </div>
                  </details>`
                )
                .join('')}
            </div>
            <div class="table-wrap acc-desk-table">
              <table>
                <thead><tr><th>عنوان</th><th>سفارش</th><th>فروش خالص</th><th>سود</th><th>حاشیه</th><th>نرخ مرجوعی</th></tr></thead>
                <tbody>
                  ${list
                    .map(
                      (x) => `<tr>
                        <td><strong>${esc(x.label)}</strong></td>
                        <td>${faNumber(x.orders)}</td>
                        <td class="toman-amt">${esc(fmt(x.sales, masked))}</td>
                        <td class="toman-amt ${x.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(x.profit, masked))}</td>
                        <td>${Money.formatPctFromBp(x.marginBp)}</td>
                        <td><span class="pill ${x.returnRateBp >= warnRetBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(x.returnRateBp)}</span></td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state">داده‌ای برای این دوره ثبت نشده است.</div>'
      }
    </div>
  `;

  const renderReturnReasonsCard = `
    <div class="panel">
      <div class="panel-header">
        <h3>↩️ مرجوعی‌ها بر اساس دلیل</h3>
        <span class="pill pill-warn">${faNumber(byReturnReason.reduce((a, x) => a + x.count, 0))} مورد</span>
      </div>
      ${
        byReturnReason.length
          ? `<div class="acc-mob-cards">
              ${byReturnReason
                .map(
                  (r) => `<details class="acc-mcard">
                    <summary class="acc-mcard-top">
                      <div class="acc-mcard-head">
                        <strong>${esc(r.reason)}</strong>
                        <span class="small muted">${faNumber(r.count)} مورد · برگشت انبار: ${faNumber(r.restockedCount)}</span>
                      </div>
                      <strong class="toman-amt bad-text">${esc(fmtShort(r.refundAmount, masked))}</strong>
                    </summary>
                    <div class="acc-mcard-body">
                      <div><span>جمع استرداد دقیق</span><strong class="toman-amt bad-text">${esc(fmt(r.refundAmount, masked))}</strong></div>
                      <div><span>برگشت به موجودی</span><strong>${faNumber(r.restockedCount)} مورد</strong></div>
                    </div>
                  </details>`
                )
                .join('')}
            </div>
            <div class="table-wrap acc-desk-table">
              <table>
                <thead><tr><th>دلیل مرجوعی</th><th>تعداد</th><th>جمع مبلغ استرداد</th><th>برگشت به موجودی</th></tr></thead>
                <tbody>
                  ${byReturnReason
                    .map(
                      (r) => `<tr>
                        <td><strong>${esc(r.reason)}</strong></td>
                        <td>${faNumber(r.count)}</td>
                        <td class="bad-text toman-amt">${esc(fmt(r.refundAmount, masked))}</td>
                        <td>${faNumber(r.restockedCount)} مورد</td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state">مرجوعی ثبت نشده است.</div>'
      }
    </div>
  `;

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>🏅 پورسانت فروشندگان (${esc(summary.startIso)} تا ${esc(summary.endIso)})</h3>
        <div class="toolbar">
          <select class="select acc-sort-sel" id="rep-comm-sort" aria-label="مرتب‌سازی پورسانت فروشندگان">
            <option value="comm_desc" ${repCommSort === 'comm_desc' ? 'selected' : ''}>بیشترین پورسانت</option>
            <option value="sales_desc" ${repCommSort === 'sales_desc' ? 'selected' : ''}>بیشترین فروش</option>
            <option value="profit_desc" ${repCommSort === 'profit_desc' ? 'selected' : ''}>بیشترین سود</option>
            <option value="orders_desc" ${repCommSort === 'orders_desc' ? 'selected' : ''}>تعداد سفارش</option>
          </select>
          ${canCsv ? '<button type="button" class="btn btn-sm" id="rep-comm-csv">⬇️ CSV پورسانت</button>' : ''}
        </div>
      </div>
      <div class="acc-mob-cards">
        ${commissions
          .map(
            (c) => `<details class="acc-mcard">
              <summary class="acc-mcard-top">
                <div class="acc-mcard-head">
                  <strong>${esc(c.seller)}</strong>
                  <span class="small muted">${faNumber(c.orders)} سفارش · نرخ ${Money.formatPctFromBp(c.rateBp)}</span>
                </div>
                <strong class="toman-amt ok-text">${esc(fmtShort(c.commission, masked))}</strong>
              </summary>
              <div class="acc-mcard-body">
                <div><span>فروش سهم</span><strong class="toman-amt">${esc(fmt(c.sales, masked))}</strong></div>
                <div><span>سود سهم</span><strong class="toman-amt ${c.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(c.profit, masked))}</strong></div>
                <div><span>پورسانت دقیق</span><strong class="toman-amt ok-text">${esc(fmt(c.commission, masked))}</strong></div>
              </div>
            </details>`
          )
          .join('')}
      </div>
      <div class="table-wrap acc-desk-table">
        <table>
          <thead><tr><th>فروشنده</th><th>تعداد سفارش</th><th>فروش سهم</th><th>سود سهم</th><th>نرخ پورسانت</th><th>مبلغ پورسانت</th></tr></thead>
          <tbody>
            ${commissions
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.seller)}</strong></td>
                  <td>${faNumber(c.orders)}</td>
                  <td class="toman-amt">${esc(fmt(c.sales, masked))}</td>
                  <td class="toman-amt ${c.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(c.profit, masked))}</td>
                  <td>${Money.formatPctFromBp(c.rateBp)}</td>
                  <td class="ok-text toman-amt"><strong>${esc(fmt(c.commission, masked))}</strong></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel pad-sm">
      <div class="toolbar justify-between">
        <strong class="small">📊 مرتب‌سازی جدول‌های سودآوری:</strong>
        <select class="select acc-sort-sel" id="rep-grp-sort" aria-label="مرتب‌سازی سودآوری">
          <option value="profit_desc" ${repGrpSort === 'profit_desc' ? 'selected' : ''}>بیشترین سود</option>
          <option value="sales_desc" ${repGrpSort === 'sales_desc' ? 'selected' : ''}>بیشترین فروش</option>
          <option value="margin_desc" ${repGrpSort === 'margin_desc' ? 'selected' : ''}>بیشترین حاشیه سود٪</option>
          <option value="orders_desc" ${repGrpSort === 'orders_desc' ? 'selected' : ''}>بیشترین سفارش</option>
          <option value="ret_desc" ${repGrpSort === 'ret_desc' ? 'selected' : ''}>بیشترین مرجوعی</option>
        </select>
      </div>
    </div>

    <div class="two-col">
      ${renderGroupTable('👤 سودآوری به تفکیک فروشنده', bySeller)}
      ${renderGroupTable('👜 سودآوری به تفکیک دسته‌ی محصول', byCat)}
    </div>
    <div class="two-col">
      ${renderGroupTable('🏭 سودآوری به تفکیک تأمین‌کننده', bySup)}
      ${renderGroupTable('💳 سودآوری به تفکیک روش پرداخت', byPay)}
    </div>
    <div class="two-col">
      ${renderGroupTable('📍 سودآوری به تفکیک شهر', byCity)}
      ${renderReturnReasonsCard}
    </div>
    <div class="two-col">
      ${renderGroupTable('🥾 سودآوری به تفکیک محصول (۲۰ برتر)', byProd)}
      ${renderGroupTable('🎨 سودآوری به تفکیک رنگ و سایز (۲۰ برتر)', byColorSize)}
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>💎 ارزش طول عمر مشتری (LTV)</h3>
        <div class="toolbar">
          <select class="select acc-sort-sel" id="rep-ltv-sort" aria-label="مرتب‌سازی LTV مشتریان">
            <option value="ltv_desc" ${repLtvSort === 'ltv_desc' ? 'selected' : ''}>بیشترین LTV</option>
            <option value="sales_desc" ${repLtvSort === 'sales_desc' ? 'selected' : ''}>بیشترین فروش</option>
            <option value="orders_desc" ${repLtvSort === 'orders_desc' ? 'selected' : ''}>بیشترین سفارش</option>
          </select>
          <span class="pill pill-gold">${faNumber(ltvList.length)} مشتری</span>
        </div>
      </div>
      <div class="acc-mob-cards" id="rep-ltv-mob-list">
        ${visibleLtv.map(renderLtvCard).join('')}
      </div>
      <div class="table-wrap acc-desk-table">
        <table>
          <thead><tr><th>مشتری</th><th>سفارش</th><th>فروش خالص</th><th>سود سفارش‌ها</th><th>هزینه ما برای مشتری</th><th>LTV خالص</th><th>CRM</th></tr></thead>
          <tbody id="rep-ltv-desk-list">
            ${visibleLtv.map(renderLtvRow).join('')}
          </tbody>
        </table>
      </div>
      ${renderLoadMoreFooter({
        buttonId: 'rep-ltv-more',
        shown: visibleLtv.length,
        total: ltvList.length,
        step: SUB_PAGE_STEP,
      })}
    </div>

    ${
      canAudit
        ? `<div class="panel">
            <div class="panel-header">
              <h3>🛡️ لاگ ممیزی مالی فقط‌افزودنی (Audit Log)</h3>
              <span class="pill pill-info">${faNumber(auditLogs.length)} رویداد اخیر</span>
            </div>
            ${
              visibleAudit.length
                ? `<div class="acc-mob-cards" id="rep-audit-mob-list">
                    ${visibleAudit.map(renderAuditCard).join('')}
                  </div>
                  <div class="table-wrap scroll-y-md acc-desk-table">
                    <table>
                      <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th><th>موجودیت</th><th>شناسه</th></tr></thead>
                      <tbody id="rep-audit-desk-list">${visibleAudit.map(renderAuditRow).join('')}</tbody>
                    </table>
                  </div>`
                : '<div class="empty-state">رویدادی در لاگ ممیزی ثبت نشده است.</div>'
            }
            ${renderLoadMoreFooter({
              buttonId: 'rep-audit-more',
              shown: visibleAudit.length,
              total: auditLogs.length,
              step: SUB_PAGE_STEP,
            })}
          </div>`
        : '<div class="panel small muted">🛡️ مشاهده لاگ ممیزی مالی فقط با مجوز سرپرست (acc.audit) در دسترس است.</div>'
    }
  `;

  container.querySelector('#rep-comm-sort')?.addEventListener('change', (ev) => {
    repCommSort = ev.target.value;
    renderReportsAuditTab(container, shared);
  });
  container.querySelector('#rep-grp-sort')?.addEventListener('change', (ev) => {
    repGrpSort = ev.target.value;
    renderReportsAuditTab(container, shared);
  });
  container.querySelector('#rep-ltv-sort')?.addEventListener('change', (ev) => {
    repLtvSort = ev.target.value;
    repLtvLimit = SUB_PAGE_STEP;
    renderReportsAuditTab(container, shared);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rep-ltv-more',
    items: ltvList,
    initialShown: visibleLtv.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      repLtvLimit = n;
    },
    onAppendSlice: (slice) => {
      container.querySelector('#rep-ltv-mob-list')?.insertAdjacentHTML('beforeend', slice.map(renderLtvCard).join(''));
      container.querySelector('#rep-ltv-desk-list')?.insertAdjacentHTML('beforeend', slice.map(renderLtvRow).join(''));
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rep-audit-more',
    items: auditLogs,
    initialShown: visibleAudit.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      repAuditLimit = n;
    },
    onAppendSlice: (slice) => {
      container.querySelector('#rep-audit-mob-list')?.insertAdjacentHTML('beforeend', slice.map(renderAuditCard).join(''));
      container.querySelector('#rep-audit-desk-list')?.insertAdjacentHTML('beforeend', slice.map(renderAuditRow).join(''));
    },
  });

  const onLtvClick = (ev) => {
    const profBtn = ev.target.closest('[data-ltv-prof]');
    if (profBtn) ctx.actions.openCustomerProfile?.(profBtn.dataset.ltvProf);
  };
  container.querySelectorAll('#rep-ltv-mob-list, #rep-ltv-desk-list').forEach((el) => {
    el.addEventListener('click', onLtvClick);
  });

  container.querySelector('#rep-comm-csv')?.addEventListener('click', () => {
    const headers = ['فروشنده', 'بازه', 'تعداد سفارش', 'فروش سهم', 'سود سهم', 'نرخ (٪)', 'پورسانت (تومان)'];
    const rows = commissions.map((c) => [
      c.seller, `${summary.startIso} تا ${summary.endIso}`, c.orders, c.sales, c.profit, Money.bpToPct(c.rateBp), c.commission,
    ]);
    downloadBlob(`emperor-commissions-${summary.month.replace('/', '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}
