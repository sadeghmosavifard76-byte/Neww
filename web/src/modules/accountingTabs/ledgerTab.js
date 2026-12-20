/** زیرتب حسابداری: ledgerTab (جدا شده برای بارگذاری تنبل) */
import { esc, hasPermission } from '../../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, toFaDigits } from '../../core/jalali.js';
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
