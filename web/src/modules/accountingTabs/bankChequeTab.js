import { esc, hasPermission } from '../../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, toFaDigits, displayJalali } from '../../core/jalali.js';
import { downloadBlob } from '../../services/importExport.js';
import { openDialog, showToast } from '../../ui/feedback.js';
import { renderEntityCard } from '../../ui/listCards.js';
import { renderLoadMoreFooter, bindProgressiveList } from '../../ui/lazyList.js';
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
  ACCOUNT_KINDS,
  ACCOUNT_KIND_LABELS,
  IRANIAN_BANK_PRESETS,
  detectProductCategory,
  SupplierDelivery,
  SupplierDispatch,
} from '../../core/accountingEngine.js';
import { buildProductStats, resolveCatalogCostAtDate, parseProduct } from '../productsEngine.js';
import { loadCatalog, getCatalogVersion } from '../productsCatalog.js';
import {
  openPlatformImportModal,
  openSettlementEntryModal,
  openDiscrepancyReportModal,
  openReceiptPreviewModal,
} from '../accountingReceivablesModals.js';
import {
  CASH_TXN_SOURCE_LABELS,
  openCashReceiptViewerModal,
  openManualCashTxnModal,
  openSupplierSettlementModal,
  openSupplierReceiveMoneyModal,
  openSupplierChargeModal,
} from '../accountingBankModals.js';
import { openPlatformDiscountModal } from '../platformDiscountModal.js';
import { openInstallmentPlanModal } from '../remindersModal.js';
import {
  openSupplierDeliveryWizardModal,
  openDeliveryGalleryModal,
  openSupplierStatementModal,
} from '../supplierDeliveryModal.js';
import {
  openSupplierDispatchModal,
  openDispatchReceiveCheckModal,
} from '../supplierDispatchModal.js';
import { copyToClipboard } from '../../services/messaging.js';
import { generatePersianPdfBytes } from '../../services/pdfExportService.js';
import { detectColorAndSize, normalizeSupplierName } from '../../core/crmEngine.js';
import { PAY_LABEL, ACC_LABEL, fmt, fmtShort, isMob, bindSubKpiTaps, SUB_PAGE_STEP } from './shared.js';

/* ============================================================================
 * ۳. تب صندوق، بانک، چک‌ها و موجودی کالا (Cash, Bank, Cheques & Inventory)
 * ============================================================================ */

let chqSortMode = 'due_asc';
let chqVisibleLimit = SUB_PAGE_STEP;
let invSortMode = 'qty_asc';
let invVisibleLimit = SUB_PAGE_STEP;
let clAccountFilter = 'all';
let clSourceFilter = 'all';
let clFromDate = '';
let clToDate = '';
let clSearchQuery = '';
let clVisibleLimit = SUB_PAGE_STEP;

export function renderBankChequeTab(container, shared) {
  const { state, accData, omMap, role, actor, masked, viewMode = 'r', accountBalances = null } = shared;
  const balances = accountBalances || Reports.computeAccountBalances(state.orders, accData, omMap);
  const anomalies = Reports.detectCashAnomalies(accData, balances);
  const cashLedger = Reports.computeCashLedger(accData, {
    accountId: clAccountFilter,
    sourceType: clSourceFilter,
    fromDate: clFromDate,
    toDate: clToDate,
    search: clSearchQuery,
  });
  const visibleCashRows = cashLedger.rows.slice(0, clVisibleLimit);
  const accNameById = new Map((accData.accounts || []).map((a) => [a.id, a.name]));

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

  const renderCashCard = (t) => {
    const isIn = t.direction === 'in';
    const srcLabel = CASH_TXN_SOURCE_LABELS[t.source?.type] || t.source?.type || 'تراکنش';
    return renderEntityCard({
      tone: isIn ? 'ok' : 'bad',
      titleHtml: `${isIn ? '📥' : '📤'} ${esc(accNameById.get(t.accountId) || 'حساب')}`,
      statusHtml: `<span class="pill ${isIn ? 'pill-ok' : 'pill-warn'}">${esc(srcLabel)}</span>`,
      metaItems: [
        `<span>📅 ${esc(t.date)}</span>`,
        t.note ? `<span>${esc(t.note)}</span>` : '',
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>مبلغ: <strong class="toman-amt ${isIn ? 'ok-text' : 'bad-text'}">${isIn ? '+' : '−'}${esc(fmt(t.amount, masked))}</strong></span>
          <span>مانده قبل: <span class="muted toman-amt">${esc(fmt(t.balanceBefore, masked))}</span></span>
          <span>مانده بعد: <strong class="toman-amt ${t.balanceAfter >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(t.balanceAfter, masked))}</strong></span>
        </div>
      `,
      actionsHtml:
        t.receiptImageId || t.receiptText
          ? `<button type="button" class="btn btn-sm" data-view-cash-rcp="${esc(t.id)}">🧾 مشاهده رسید</button>`
          : '',
    });
  };

  const renderCashRow = (t) => {
    const isIn = t.direction === 'in';
    const srcLabel = CASH_TXN_SOURCE_LABELS[t.source?.type] || t.source?.type || 'تراکنش';
    return `<tr>
      <td class="small">${esc(t.date)}</td>
      <td>${esc(accNameById.get(t.accountId) || '—')}</td>
      <td><span class="pill ${isIn ? 'pill-ok' : 'pill-warn'}">${esc(srcLabel)}</span></td>
      <td class="toman-amt ${isIn ? 'ok-text' : 'bad-text'}"><strong>${isIn ? '+' : '−'}${esc(fmt(t.amount, masked))}</strong></td>
      <td class="small muted toman-amt">${esc(fmt(t.balanceBefore, masked))} ← <strong class="${t.balanceAfter >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(t.balanceAfter, masked))}</strong></td>
      <td class="small">${esc(t.note || '—')}</td>
      <td>
        ${
          t.receiptImageId || t.receiptText
            ? `<button type="button" class="btn btn-sm" data-view-cash-rcp="${esc(t.id)}">🧾 رسید</button>`
            : '<span class="small muted">—</span>'
        }
      </td>
    </tr>`;
  };

  const formatChequeDueDate = (raw) => {
    const decoded = String(raw ?? '').replace(/&amp;#(?:x2f|47);|&#(?:x2f|47);/gi, '/');
    return displayJalali(decoded);
  };

  const renderChequeCard = (c) =>
    renderEntityCard({
      tone: c.status === 'bounced' ? 'bad' : c.status === 'cleared' ? 'ok' : c.dir === 'in' ? 'info' : 'warn',
      titleHtml: esc(c.partyName || 'طرف حساب'),
      statusHtml: `<span class="pill ${c.dir === 'in' ? 'pill-ok' : 'pill-warn'}">${c.dir === 'in' ? 'دریافتی' : 'پرداختی'}</span>`,
      metaItems: [
        `<span>شماره ${esc(c.no)} · ${esc(c.bank)}</span>`,
        `<span>سررسید: ${formatChequeDueDate(c.due)}</span>`,
        c.accountId && accNameById.get(c.accountId) ? `<span>حساب: ${esc(accNameById.get(c.accountId))}</span>` : '',
      ],
      financeHtml: `<strong class="u-ord-amount toman-amt">${esc(fmt(c.amount, masked))}</strong>`,
      actionsHtml: canCheque
        ? `<select class="select small" data-chq-status="${esc(c.id)}" data-prev-status="${esc(c.status)}" aria-label="وضعیت چک">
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
    <td class="small">${formatChequeDueDate(c.due)}</td>
    <td>
      ${
        canCheque
          ? `<select class="select small" data-chq-status="${esc(c.id)}" data-prev-status="${esc(c.status)}" aria-label="وضعیت چک">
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
    ${
      anomalies.length
        ? `<div class="panel">
             <div class="panel-header">
               <h3>⚠️ هشدارهای کنترل نقدینگی (${faNumber(anomalies.length)})</h3>
               <span class="pill pill-warn">بررسی پیشنهادی</span>
             </div>
             <div class="stack gap-xs">
               ${anomalies
                 .map(
                   (an) => `<div class="small">
                     <span class="pill ${an.level === 'bad' ? 'pill-bad' : 'pill-warn'}">${an.level === 'bad' ? 'بحرانی' : 'هشدار'}</span>
                     ${esc(an.text)}
                   </div>`
                 )
                 .join('')}
             </div>
           </div>`
        : ''
    }

    <div class="panel">
      <div class="panel-header">
        <h3>🏦 صندوق، کارت‌ها و کیف پول‌ها</h3>
        ${
          canCheque
            ? `<div class="toolbar gap-xs">
                 <button type="button" class="btn btn-sm" id="acc-add-btn">＋ حساب</button>
                 <button type="button" class="btn btn-sm btn-gold" id="acc-dep-btn">📥 ثبت واریز</button>
                 <button type="button" class="btn btn-sm" id="acc-wd-btn">📤 ثبت برداشت</button>
                 <button type="button" class="btn btn-primary btn-sm" id="acc-move-btn">⇄ انتقال / مالک</button>
                 <button type="button" class="btn btn-sm" id="acc-sync-orders-btn">🔄 همگام‌سازی فروش نقدی</button>
               </div>`
            : ''
        }
      </div>
      <div class="kpi-grid acc-kpi-2x2">
        ${balances
          .map(
            (a) => `<div class="kpi-card ${a.active === false ? 'acc-card-inactive' : ''}">
              <span class="kpi-label">
                ${esc(a.name)}${a.last4 ? ` · ****${faNumber(a.last4)}` : ''}
                ${a.active === false ? ' <span class="pill pill-muted">غیرفعال</span>' : ''}
              </span>
              <span class="small muted">
                ${esc(ACCOUNT_KIND_LABELS[a.kind] || a.kind)}${a.bankName ? ` · بانک ${esc(a.bankName)}` : ''}${a.ownerName ? ` · ${esc(a.ownerName)}` : ''}
              </span>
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
              ${
                canCheque
                  ? `<div class="toolbar gap-xs mt-1">
                       ${
                         a.active !== false
                           ? `<button type="button" class="btn btn-sm" data-acc-dep="${esc(a.id)}">📥 واریز</button>
                              <button type="button" class="btn btn-sm" data-acc-wd="${esc(a.id)}">📤 برداشت</button>`
                           : ''
                       }
                       <button type="button" class="btn btn-sm" data-reconcile="${esc(a.id)}">⚖️ مغایرت‌گیری</button>
                       <button type="button" class="btn btn-sm" data-acc-edit="${esc(a.id)}">✏️</button>
                       ${
                         a.active === false
                           ? `<button type="button" class="btn btn-sm" data-acc-reactivate="${esc(a.id)}">♻️</button>`
                           : `<button type="button" class="btn btn-sm" data-acc-deactivate="${esc(a.id)}">🚫</button>`
                       }
                     </div>`
                  : ''
              }
            </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>📜 گردش ریز تراکنش‌های حساب‌ها (${faNumber(cashLedger.rows.length)})</h3>
        <div class="toolbar gap-xs">
          <select class="select acc-sort-sel" id="cl-acc-filter" aria-label="فیلتر حساب">
            <option value="all" ${clAccountFilter === 'all' ? 'selected' : ''}>همه حساب‌ها</option>
            ${(accData.accounts || [])
              .filter((a) => a && !a.deletedAt)
              .map((a) => `<option value="${esc(a.id)}" ${clAccountFilter === a.id ? 'selected' : ''}>${esc(a.name)}</option>`)
              .join('')}
          </select>
          <select class="select acc-sort-sel" id="cl-src-filter" aria-label="فیلتر نوع تراکنش">
            <option value="all" ${clSourceFilter === 'all' ? 'selected' : ''}>همه منابع</option>
            ${Object.entries(CASH_TXN_SOURCE_LABELS)
              .map(([k, lbl]) => `<option value="${esc(k)}" ${clSourceFilter === k ? 'selected' : ''}>${esc(lbl)}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      <div class="form-grid-2 mb-2">
        <div class="toolbar gap-xs">
          <input class="input ltr flex-1" id="cl-from" value="${esc(clFromDate)}" placeholder="از تاریخ (۱۴۰۴/۰۱/۰۱)" aria-label="از تاریخ" / data-jalali-date>
          <input class="input ltr flex-1" id="cl-to" value="${esc(clToDate)}" placeholder="تا تاریخ (۱۴۰۴/۱۲/۲۹)" aria-label="تا تاریخ" / data-jalali-date>
        </div>
        <input type="search" class="input" id="cl-search" value="${esc(clSearchQuery)}" placeholder="جستجو در شرح، متن رسید یا کد..." aria-label="جستجوی تراکنش" />
      </div>

      <div class="pay-inline-grid small mb-2">
        <span>جمع ورودی: <strong class="ok-text toman-amt">+${esc(fmt(cashLedger.totalIn, masked))}</strong></span>
        <span>جمع خروجی: <strong class="bad-text toman-amt">−${esc(fmt(cashLedger.totalOut, masked))}</strong></span>
        <span>خالص تغییرات: <strong class="toman-amt ${cashLedger.netDelta >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(cashLedger.netDelta, masked))}</strong></span>
      </div>

      ${
        visibleCashRows.length
          ? useCards
            ? `<div class="u-card-grid" id="cl-list-body">${visibleCashRows.map(renderCashCard).join('')}</div>`
            : `<div class="table-wrap acc-desk-table">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>تاریخ</th><th>حساب</th><th>منبع</th><th>مبلغ</th><th>مانده قبل ← بعد</th><th>شرح</th><th>رسید</th>
                    </tr>
                  </thead>
                  <tbody id="cl-list-body">${visibleCashRows.map(renderCashRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">تراکنش نقدی مطابق این فیلتر ثبت نشده است.</div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'cl-load-more',
        shown: visibleCashRows.length,
        total: cashLedger.rows.length,
        step: SUB_PAGE_STEP,
      })}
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
              : `<div class="table-wrap acc-desk-table">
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
          <h3>📦 موجودی انبار خودمان (میانگین موزون)</h3>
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
              : `<div class="table-wrap acc-desk-table">
                  <table class="u-list-table">
                    <thead><tr><th>کد / محصول</th><th>رنگ / سایز</th><th>موجودی</th><th>بهای میانگین موزون</th><th>وضعیت</th></tr></thead>
                    <tbody id="inv-list-body">${visibleInventory.map(renderInvRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">کالایی در انبار خودمان ثبت نشده است.</div>'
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

  container.querySelector('#cl-acc-filter')?.addEventListener('change', (ev) => {
    clAccountFilter = ev.target.value;
    clVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });
  container.querySelector('#cl-src-filter')?.addEventListener('change', (ev) => {
    clSourceFilter = ev.target.value;
    clVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });
  container.querySelector('#cl-from')?.addEventListener('change', (ev) => {
    clFromDate = ev.target.value.trim();
    clVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });
  container.querySelector('#cl-to')?.addEventListener('change', (ev) => {
    clToDate = ev.target.value.trim();
    clVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
  });
  container.querySelector('#cl-search')?.addEventListener('input', (ev) => {
    clSearchQuery = ev.target.value;
    clVisibleLimit = SUB_PAGE_STEP;
    renderBankChequeTab(container, shared);
    {
      const pos = ev.target.selectionStart ?? String(ev.target.value).length;
      const nx = container.querySelector('#cl-search');
      if (nx) {
        nx.focus();
        try { nx.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
    }
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#cl-load-more',
    items: cashLedger.rows,
    initialShown: visibleCashRows.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      clVisibleLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#cl-list-body');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderCashCard : renderCashRow).join(''));
    },
  });

  container.querySelector('#cl-list-body')?.addEventListener('click', (ev) => {
    const rcpBtn = ev.target.closest('[data-view-cash-rcp]');
    if (!rcpBtn) return;
    const txn = cashLedger.rows.find((r) => r.id === rcpBtn.dataset.viewCashRcp);
    if (txn) openCashReceiptViewerModal(txn, { masked });
  });

  container.querySelector('#acc-dep-btn')?.addEventListener('click', () => {
    openManualCashTxnModal({ direction: 'in', accData, balances, actor, masked });
  });
  container.querySelector('#acc-wd-btn')?.addEventListener('click', () => {
    openManualCashTxnModal({ direction: 'out', accData, balances, actor, masked });
  });
  container.querySelector('#acc-sync-orders-btn')?.addEventListener('click', () => {
    try {
      const res = accRepo.syncOrdersCashTxns(state.orders, omMap, { actor });
      showToast(
        res.changedCount > 0
          ? `${faNumber(res.changedCount)} تراکنش نقدی/بیعانه سفارش‌ها همگام‌سازی شد.`
          : 'تراکنش‌های فروش نقدی و بیعانه‌ها از قبل کاملاً همگام بودند.',
        'ok'
      );
    } catch (err) {
      showToast(err.message, 'bad');
    }
  });

  container.querySelectorAll('[data-acc-dep]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openManualCashTxnModal({
        direction: 'in',
        defaultAccountId: btn.dataset.accDep,
        accData,
        balances,
        actor,
        masked,
      });
    });
  });
  container.querySelectorAll('[data-acc-wd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openManualCashTxnModal({
        direction: 'out',
        defaultAccountId: btn.dataset.accWd,
        accData,
        balances,
        actor,
        masked,
      });
    });
  });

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
    const chequeId = sel.dataset.chqStatus;
    const prevCheque = (accRepo.getData().cheques || []).find((c) => c.id === chequeId && !c.deletedAt);
    const prevStatus = prevCheque?.status || sel.dataset.prevStatus || 'pending';
    try {
      accRepo.updateChequeStatus(chequeId, sel.value, actor);
      sel.dataset.prevStatus = sel.value;
      showToast('وضعیت چک و اثر آن روی موجودی حساب به‌روزرسانی شد.', 'ok');
    } catch (err) {
      sel.value = prevStatus;
      showToast(err?.message || 'خطا در تغییر وضعیت چک.', 'bad');
    }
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

  const openAccountEditorDialog = (existingAcc = null) => {
    const isEdit = Boolean(existingAcc);
    openDialog({
      title: isEdit ? `ویرایش حساب · ${existingAcc.name}` : 'افزودن حساب بانکی / صندوق / پوز / کیف پول',
      bottomSheet: true,
      html: `
        <form id="new-acc-form" class="view-container gap-sm">
          <div class="field">
            <label>انتخاب سریع بانک‌های رایج ایران</label>
            <div class="toolbar">
              ${IRANIAN_BANK_PRESETS.map(
                (bank) => `<button type="button" class="btn btn-sm" data-bank-preset="${esc(bank)}">${esc(bank)}</button>`
              ).join('')}
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="na-name">نام حساب *</label>
              <input class="input" id="na-name" value="${esc(existingAcc?.name || '')}" placeholder="مثلاً کارت فروش ملت" required />
            </div>
            <div class="field">
              <label for="na-kind">نوع حساب</label>
              <select class="select" id="na-kind">
                ${ACCOUNT_KINDS.map(
                  (k) => `<option value="${esc(k)}" ${(existingAcc?.kind || 'bank') === k ? 'selected' : ''}>${esc(ACCOUNT_KIND_LABELS[k] || k)}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field">
              <label for="na-bank">نام بانک (اختیاری)</label>
              <input class="input" id="na-bank" value="${esc(existingAcc?.bankName || '')}" placeholder="ملت، سامان، بلو..." />
            </div>
            <div class="field">
              <label for="na-last4">فقط ۴ رقم آخر کارت/حساب (شماره کامل ذخیره نمی‌شود)</label>
              <input class="input ltr" id="na-last4" maxlength="4" value="${esc(existingAcc?.last4 || '')}" placeholder="4821" />
            </div>
            <div class="field">
              <label for="na-owner">نام صاحب حساب</label>
              <input class="input" id="na-owner" value="${esc(existingAcc?.ownerName || '')}" placeholder="فروشگاه / نام مالک" />
            </div>
            <div class="field">
              <label for="na-open">مانده اولیه (عدد صحیح تومان)</label>
              <input class="input ltr" id="na-open" value="${existingAcc?.openingBalance ?? 0}" />
            </div>
            <div class="field">
              <label for="na-open-date">تاریخ مانده اولیه (شمسی)</label>
              <input class="input ltr" id="na-open-date" value="${esc(existingAcc?.openingDate || toJalaliISO())}" / data-jalali-date>
            </div>
            <div class="field">
              <label for="na-sort">ترتیب نمایش</label>
              <input class="input ltr" id="na-sort" type="text" inputmode="numeric" data-numeric="int" value="${existingAcc?.sortOrder ?? ((accData.accounts?.length || 0) + 1) * 10}" />
            </div>
          </div>
          <div class="field">
            <label for="na-note">توضیحات</label>
            <input class="input" id="na-note" value="${esc(existingAcc?.note || '')}" placeholder="توضیح اختیاری..." />
          </div>
          <div class="toolbar justify-end">
            <button type="submit" class="btn btn-primary">${isEdit ? 'ذخیره تغییرات حساب' : 'ذخیره حساب جدید'}</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelectorAll('[data-bank-preset]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const bank = btn.dataset.bankPreset || '';
            const bankInp = body.querySelector('#na-bank');
            const nameInp = body.querySelector('#na-name');
            const kindSel = body.querySelector('#na-kind');
            if (bankInp) bankInp.value = bank;
            if (kindSel) kindSel.value = 'bank';
            if (nameInp && !nameInp.value.trim()) nameInp.value = `کارت بانک ${bank}`;
          });
        });

        let submitting = false;
        body.querySelector('#new-acc-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          submitting = true;
          try {
            accRepo.saveAccount(
              {
                id: existingAcc?.id,
                name: body.querySelector('#na-name').value,
                kind: body.querySelector('#na-kind').value,
                bankName: body.querySelector('#na-bank').value,
                last4: body.querySelector('#na-last4').value,
                ownerName: body.querySelector('#na-owner').value,
                openingBalance: body.querySelector('#na-open').value,
                openingDate: body.querySelector('#na-open-date').value,
                sortOrder: Number(body.querySelector('#na-sort').value) || 10,
                note: body.querySelector('#na-note').value,
              },
              { expectedVersion: existingAcc?.version ?? null, actor }
            );
            showToast(isEdit ? 'تغییرات حساب ذخیره شد.' : 'حساب جدید اضافه شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  };

  container.querySelector('#acc-add-btn')?.addEventListener('click', () => {
    openAccountEditorDialog(null);
  });

  container.querySelectorAll('[data-acc-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (accData.accounts || []).find((a) => a.id === btn.dataset.accEdit);
      if (target) openAccountEditorDialog(target);
    });
  });

  container.querySelectorAll('[data-acc-reactivate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.reactivateAccount(btn.dataset.accReactivate, actor);
        showToast('حساب دوباره فعال شد.', 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
    });
  });

  container.querySelectorAll('[data-acc-deactivate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = balances.find((a) => a.id === btn.dataset.accDeactivate);
      if (!target) return;
      const hasTxns = accRepo.accountHasTransactions(target.id);
      const otherActive = (accData.accounts || []).filter(
        (a) => a && !a.deletedAt && a.active !== false && a.id !== target.id
      );
      openDialog({
        title: `غیرفعال‌سازی حساب · ${target.name}`,
        bottomSheet: true,
        html: `
          <form id="deact-acc-form" class="view-container gap-sm">
            <div class="small muted">
              ${
                hasTxns
                  ? 'این حساب دارای سابقه تراکنش است؛ بنابراین حذف نمی‌شود و فقط <strong>غیرفعال</strong> می‌گردد تا تاریخچه مالی محفوظ بماند.'
                  : 'این حساب هنوز تراکنشی ندارد؛ می‌توانید آن را غیرفعال یا به‌طور کامل (نرم) حذف کنید.'
              }
            </div>
            <div class="small">موجودی فعلی: <strong class="toman-amt">${esc(fmt(target.computedBalance, masked))}</strong></div>
            ${
              target.computedBalance > 0 && otherActive.length
                ? `<div class="field">
                     <label for="da-transfer-to">انتقال خودکار مانده به حساب دیگر (پیشنهادی)</label>
                     <select class="select" id="da-transfer-to">
                       <option value="">بدون انتقال مانده</option>
                       ${otherActive.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}
                     </select>
                   </div>`
                : ''
            }
            ${
              !hasTxns
                ? `<label class="small"><input type="checkbox" id="da-hard-del" /> حذف نرم حساب (بدون نمایش در لیست)</label>`
                : ''
            }
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary">تأیید و اعمال</button>
            </div>
          </form>
        `,
        onMount(body, close) {
          let submitting = false;
          body.querySelector('#deact-acc-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            if (submitting) return;
            submitting = true;
            try {
              const transferTo = body.querySelector('#da-transfer-to')?.value || '';
              const hardDel = Boolean(body.querySelector('#da-hard-del')?.checked);
              const res = accRepo.deactivateAccount(target.id, {
                transferToAccountId: transferTo,
                hardDeleteIfEmpty: hardDel,
                actor,
              });
              showToast(
                res.transferredAmount > 0
                  ? `حساب غیرفعال شد و مبلغ ${fmt(res.transferredAmount, masked)} منتقل گردید.`
                  : res.deleted
                    ? 'حساب با موفقیت حذف شد.'
                    : 'حساب غیرفعال شد.',
                'ok'
              );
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
            <div class="field"><label for="mv-date">تاریخ (شمسی)</label><input class="input ltr" id="mv-date" value="${esc(today)}" required / data-jalali-date></div>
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
    const activeAccounts = (accData.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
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
            <div class="field"><label for="cq-due">تاریخ سررسید (شمسی) *</label><input class="input ltr" id="cq-due" value="${esc(today)}" required / data-jalali-date></div>
            <div class="field"><label for="cq-party">طرف حساب *</label><input class="input" id="cq-party" required /></div>
            <div class="field">
              <label for="cq-acc">حساب مرتبط برای زمان وصول</label>
              <select class="select" id="cq-acc">
                ${activeAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
              </select>
            </div>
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
              accountId: body.querySelector('#cq-acc')?.value || '',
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

