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
import { faNumber, faOrderCode, toJalaliISO, toFaDigits } from '../core/jalali.js';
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
  ACCOUNT_KINDS,
  ACCOUNT_KIND_LABELS,
  IRANIAN_BANK_PRESETS,
  detectProductCategory,
  SupplierDelivery,
  SupplierDispatch,
} from '../core/accountingEngine.js';
import { buildProductStats, resolveCatalogCostAtDate, parseProduct } from './productsEngine.js';
import { loadCatalog, getCatalogVersion } from './productsCatalog.js';
import {
  openPlatformImportModal,
  openSettlementEntryModal,
  openDiscrepancyReportModal,
  openReceiptPreviewModal,
} from './accountingReceivablesModals.js';
import {
  CASH_TXN_SOURCE_LABELS,
  openCashReceiptViewerModal,
  openManualCashTxnModal,
  openSupplierSettlementModal,
  openSupplierReceiveMoneyModal,
  openSupplierChargeModal,
} from './accountingBankModals.js';
import { openPlatformDiscountModal } from './platformDiscountModal.js';
import { openInstallmentPlanModal } from './remindersModal.js';
import {
  openSupplierDeliveryWizardModal,
  openDeliveryGalleryModal,
  openSupplierStatementModal,
} from './supplierDeliveryModal.js';
import {
  openSupplierDispatchModal,
  openDispatchReceiveCheckModal,
} from './supplierDispatchModal.js';
import { copyToClipboard } from '../services/messaging.js';
import { generatePersianPdfBytes } from '../services/pdfExportService.js';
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
    toFaDigits(v.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1').replace('.', '٫'));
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
let recPlatformFilter = 'all';
let recStatusFilter = 'all';
let recSearchQuery = '';

export function renderReceivablesTab(container, shared) {
  const { ctx, state, accData, omMap, role, actor, masked, viewMode = 'r' } = shared;
  const rec = shared.receivables || Reports.computeReceivables(state.orders, accData, omMap);
  const platforms = rec.platforms || [];
  const totals = rec.totals || {
    platformRemaining: rec.totalPending || 0,
    confirmedSettled: 0,
    customerDepositsTotal: 0,
    netReceivableFromSales: 0,
    totalFeeVariance: rec.totalFeeVariance || 0,
  };
  const customerDeposits = rec.customerDeposits || rec.deposits || [];
  const allPlatformOrders = platforms.flatMap((p) => p.orders || []);

  const qNorm = String(recSearchQuery || '').trim().toLowerCase();
  const filteredOrders = allPlatformOrders
    .filter((o) => {
      if (recPlatformFilter !== 'all' && o.payKey !== recPlatformFilter) return false;
      if (recStatusFilter === 'pending' && o.status === 'settled') return false;
      if (recStatusFilter === 'settled' && o.status !== 'settled') return false;
      if (recStatusFilter === 'diff' && o.feeVariance === 0 && o.grossVariance === 0) return false;
      if (qNorm) {
        const hay = `${o.code || ''} ${o.customerName || ''} ${o.product || ''} ${o.platformOrderRef || ''} ${o.date || ''}`.toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (recSortMode === 'amt_desc') return (b.expectedNet || 0) - (a.expectedNet || 0);
      if (recSortMode === 'date_desc') return String(b.date || '').localeCompare(String(a.date || ''));
      return (b.ageDays || 0) - (a.ageDays || 0);
    });

  const visibleOrders = filteredOrders.slice(0, recPendingLimit);
  const visibleDeposits = customerDeposits.slice(0, recDepositsLimit);
  const v6Settlements = (accData.settlements || [])
    .filter((s) => s && !s.deletedAt && s.status !== 'cancelled')
    .sort((a, b) => String(b.receivedDate || '').localeCompare(String(a.receivedDate || '')));
  const visibleSettlements = v6Settlements.slice(0, recSettledLimit);

  const accNameById = new Map((accData.accounts || []).map((a) => [a.id, a.name]));
  const platLabelByKey = new Map(platforms.map((p) => [p.platform, p.label]));
  const useCards = viewMode === 'c' || isMob();
  const canSettle = hasPermission(role, 'acc.settle');
  const canCsv = hasPermission(role, 'acc.csv');

  const cycleLabel = (c) => (c === 'monthly' ? 'ماهانه' : c === 'both' ? 'هفتگی و ماهانه' : 'هفتگی');

  const renderPlatformSummaryCard = (p) => {
    const isSelected = recPlatformFilter === p.platform;
    const tone = p.remaining > 0 ? (p.aging.d31_plus > 0 ? 'bad' : 'warn') : 'ok';
    return renderEntityCard({
      tone,
      classes: isSelected ? 'is-flagged' : '',
      titleHtml: `🏦 ${esc(p.label)}`,
      statusHtml:
        p.prepaymentFromPlatform > 0
          ? `<span class="pill pill-info">پیش‌دریافت: ${esc(fmtShort(p.prepaymentFromPlatform, masked))}</span>`
          : `<span class="pill ${p.remaining > 0 ? 'pill-warn' : 'pill-ok'}">${p.remaining > 0 ? `مانده: ${esc(fmtShort(p.remaining, masked))}` : 'تسویه کامل ✓'}</span>`,
      metaItems: [
        `<span>📦 ${faNumber(p.ordersCount)} سفارش</span>`,
        `<span>🔄 چرخه ${esc(cycleLabel(p.settleCycle))}</span>`,
        p.lastSettlementDate ? `<span>آخرین تسویه: ${esc(p.lastSettlementDate)}</span>` : '<span>هنوز تسویه نشده</span>',
        p.nextExpectedSettlementDate ? `<span>تسویه بعدی مورد انتظار: <strong>${esc(p.nextExpectedSettlementDate)}</strong></span>` : '',
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>فروش کل: <strong class="toman-amt">${esc(fmt(p.grossOrderSales, masked))}</strong></span>
          <span>کارمزد: <span class="muted toman-amt">${esc(fmt(p.totalFee, masked))}</span></span>
          <span>خالص طلب: <strong class="toman-amt">${esc(fmt(p.netSales, masked))}</strong></span>
          <span>تسویه‌شده: <strong class="ok-text toman-amt">${esc(fmt(p.confirmedSettled, masked))}</strong></span>
          <span>مانده طلب: <strong class="${p.remaining > 0 ? 'warn-text' : 'ok-text'} toman-amt">${esc(fmt(p.remaining, masked))}</strong></span>
          ${p.draftSettled > 0 ? `<span>پیش‌نویس تسویه: <span class="muted toman-amt">${esc(fmt(p.draftSettled, masked))}</span></span>` : ''}
        </div>
        <div class="toolbar gap-xs small mt-1">
          <span class="pill pill-ok">۰-۷ روز: ${esc(fmtShort(p.aging.d0_7, masked))}</span>
          <span class="pill pill-warn">۸-۳۰ روز: ${esc(fmtShort(p.aging.d8_30, masked))}</span>
          <span class="pill pill-bad">+۳۱ روز: ${esc(fmtShort(p.aging.d31_plus, masked))}</span>
        </div>
      `,
      actionsHtml: `
        <div class="toolbar gap-xs">
          <button type="button" class="btn btn-sm ${isSelected ? 'btn-primary' : ''}" data-pick-plat="${esc(p.platform)}">${isSelected ? '✓ نمایش همه پلتفرم‌ها' : '📋 جزئیات سفارش‌ها'}</button>
          ${canSettle ? `<button type="button" class="btn btn-sm btn-gold" data-quick-settle-plat="${esc(p.platform)}">💰 ثبت تسویه</button>` : ''}
        </div>
      `,
    });
  };

  const renderOrderCard = (r) => {
    const statusPill =
      r.status === 'settled'
        ? '<span class="pill pill-ok">تسویه‌شده</span>'
        : r.status === 'partial'
          ? '<span class="pill pill-info">تسویه جزئی</span>'
          : `<span class="pill ${r.ageDays > 30 ? 'pill-bad' : r.ageDays > 7 ? 'pill-warn' : 'pill-info'}">${faNumber(r.ageDays)} روز</span>`;
    return renderEntityCard({
      tone: r.status === 'settled' ? 'ok' : r.ageDays > 30 ? 'bad' : r.ageDays > 7 ? 'warn' : 'info',
      leadingHtml:
        canSettle && r.status !== 'settled'
          ? `<input type="checkbox" class="rec-chk" value="${esc(r.orderId)}" aria-label="انتخاب سفارش" />`
          : '',
      codeHtml: `<span class="u-code-pill">#${faOrderCode(r.code, r.orderId)}</span>`,
      titleHtml: esc(r.customerName),
      statusHtml: statusPill,
      metaItems: [
        `<span>📅 ${esc(r.date)}</span>`,
        `<span class="pill pill-info">${esc(r.platformLabel || PAY_LABEL[r.payKey] || r.payKey)}</span>`,
        r.platformOrderRef ? `<span class="ltr small muted">مرجع: ${esc(r.platformOrderRef)}</span>` : '',
        r.realFeeUsed ? '<span class="pill pill-ok">کارمزد واقعی</span>' : r.isEstimatedFee ? '<span class="pill pill-warn">کارمزد تخمینی</span>' : '',
      ],
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>فروش: <strong class="toman-amt">${esc(fmt(r.netSales, masked))}</strong></span>
          <span>کارمزد: <span class="muted toman-amt">${esc(fmt(r.estimatedFee, masked))}</span></span>
          <span>خالص طلب: <strong class="toman-amt">${esc(fmt(r.expectedNet, masked))}</strong></span>
          ${r.feeVariance !== 0 ? `<span>اختلاف کارمزد: <strong class="${r.feeVariance > 0 ? 'bad-text' : 'ok-text'} toman-amt">${esc(fmt(r.feeVariance, masked))}</strong></span>` : ''}
        </div>
      `,
    });
  };

  const renderOrderRow = (r) => `<tr>
    ${canSettle ? `<td>${r.status !== 'settled' ? `<input type="checkbox" class="rec-chk" value="${esc(r.orderId)}" aria-label="انتخاب سفارش" />` : '✓'}</td>` : ''}
    <td>
      #${faOrderCode(r.code, r.orderId)}
      ${r.platformOrderRef ? `<div class="small muted ltr">${esc(r.platformOrderRef)}</div>` : ''}
    </td>
    <td class="small">${esc(r.date)}</td>
    <td>${esc(r.customerName)}</td>
    <td><span class="pill pill-info">${esc(r.platformLabel || PAY_LABEL[r.payKey] || r.payKey)}</span></td>
    <td class="toman-amt">${esc(fmt(r.netSales, masked))}</td>
    <td class="col-hide-sm muted toman-amt">
      ${esc(fmt(r.estimatedFee, masked))}
      ${r.feeVariance !== 0 ? `<div class="small ${r.feeVariance > 0 ? 'bad-text' : 'ok-text'}">اختلاف: ${esc(fmt(r.feeVariance, masked))}</div>` : ''}
    </td>
    <td class="toman-amt"><strong>${esc(fmt(r.expectedNet, masked))}</strong></td>
    <td>
      ${
        r.status === 'settled'
          ? '<span class="pill pill-ok">تسویه‌شده</span>'
          : `<span class="pill ${r.ageDays > 30 ? 'pill-bad' : r.ageDays > 7 ? 'pill-warn' : 'pill-ok'}">${faNumber(r.ageDays)} روز</span>`
      }
    </td>
  </tr>`;

  const renderSettlementCard = (s) => {
    const isConf = s.status === 'confirmed';
    const kindLbl = s.kind === 'monthly' ? 'ماهانه' : s.kind === 'weekly' ? 'هفتگی' : 'دستی';
    return renderEntityCard({
      tone: isConf ? 'ok' : 'warn',
      titleHtml: `${esc(platLabelByKey.get(s.platform) || PAY_LABEL[s.platform] || s.platform)} · ${esc(kindLbl)}`,
      statusHtml: `<span class="pill ${isConf ? 'pill-ok' : 'pill-warn'}">${isConf ? '✓ تأییدشده' : 'پیش‌نویس'}</span>`,
      metaItems: [
        `<span>📅 ${esc(s.receivedDate)}</span>`,
        `<span>🏦 ${esc(accNameById.get(s.accountId) || 'حساب')}</span>`,
        s.allocations?.length ? `<span>🔗 ${faNumber(s.allocations.length)} سفارش</span>` : '',
        s.unallocatedAmount > 0 ? `<span class="pill pill-info">پیش‌دریافت: ${esc(fmtShort(s.unallocatedAmount, masked))}</span>` : '',
      ],
      financeHtml: `<strong class="toman-amt">${esc(fmt(s.amount, masked))}</strong>`,
      actionsHtml: `
        <div class="toolbar gap-xs">
          ${s.receiptImageId || s.receiptText ? `<button type="button" class="btn btn-sm" data-stl-receipt="${esc(s.id)}">🖼️ رسید</button>` : ''}
          ${canSettle && !isConf ? `<button type="button" class="btn btn-sm btn-primary" data-stl-confirm="${esc(s.id)}">✅ تأیید</button>` : ''}
          ${canSettle ? `<button type="button" class="btn btn-sm" data-stl-edit="${esc(s.id)}">✏️</button>` : ''}
          ${canSettle ? `<button type="button" class="btn btn-sm btn-danger" data-stl-cancel="${esc(s.id)}">لغو</button>` : ''}
        </div>
      `,
    });
  };

  const renderSettlementRow = (s) => {
    const isConf = s.status === 'confirmed';
    const kindLbl = s.kind === 'monthly' ? 'ماهانه' : s.kind === 'weekly' ? 'هفتگی' : 'دستی';
    return `<tr>
      <td>${esc(platLabelByKey.get(s.platform) || PAY_LABEL[s.platform] || s.platform)} <span class="small muted">(${esc(kindLbl)})</span></td>
      <td class="small">${esc(s.receivedDate)}</td>
      <td>${esc(accNameById.get(s.accountId) || '—')}</td>
      <td class="toman-amt"><strong>${esc(fmt(s.amount, masked))}</strong></td>
      <td><span class="pill ${isConf ? 'pill-ok' : 'pill-warn'}">${isConf ? '✓ تأییدشده' : 'پیش‌نویس'}</span></td>
      <td>
        <div class="toolbar gap-xs">
          ${s.receiptImageId || s.receiptText ? `<button type="button" class="btn btn-sm" data-stl-receipt="${esc(s.id)}">🖼️ رسید</button>` : ''}
          ${canSettle && !isConf ? `<button type="button" class="btn btn-sm btn-primary" data-stl-confirm="${esc(s.id)}">✅ تأیید</button>` : ''}
          ${canSettle ? `<button type="button" class="btn btn-sm" data-stl-edit="${esc(s.id)}">✏️</button>` : ''}
          ${canSettle ? `<button type="button" class="btn btn-sm btn-danger" data-stl-cancel="${esc(s.id)}">لغو</button>` : ''}
        </div>
      </td>
    </tr>`;
  };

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
      actionsHtml: `
        <div class="toolbar gap-xs">
          ${d.remaining > 0 ? `<button type="button" class="btn btn-sm btn-gold" data-dep-installments="${esc(d.orderId)}">📅 اقساط</button>` : ''}
          ${d.remaining > 0 ? `<button type="button" class="btn btn-sm" data-dep-delegate="${esc(d.orderId)}">👥 واگذار</button>` : ''}
          <button type="button" class="btn btn-sm btn-primary" data-open-prof="${esc(d.phone)}">👤 پروفایل و یادآوری</button>
        </div>
      `,
    });

  const renderDepositRow = (d) => `<tr>
    <td>#${faOrderCode(d.code, d.orderId)}</td>
    <td>${esc(d.customerName)}</td>
    <td class="toman-amt">${esc(fmt(d.gross, masked))}</td>
    <td class="ok-text toman-amt">${esc(fmt(d.deposit, masked))}</td>
    <td class="bad-text toman-amt"><strong>${esc(fmt(d.remaining, masked))}</strong></td>
    <td>
      <div class="toolbar gap-xs">
        ${d.remaining > 0 ? `<button type="button" class="btn btn-sm btn-gold" data-dep-installments="${esc(d.orderId)}">📅 اقساط</button>` : ''}
        ${d.remaining > 0 ? `<button type="button" class="btn btn-sm" data-dep-delegate="${esc(d.orderId)}">👥 واگذار</button>` : ''}
        <button type="button" class="btn btn-sm" data-open-prof="${esc(d.phone)}">👤 پروفایل و یادآوری</button>
      </div>
    </td>
  </tr>`;

  container.innerHTML = `
    <div class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card warn-bar acc-kpi-tap" data-kpi-full="${esc(fmt(totals.platformRemaining, masked))}" data-kpi-short="${esc(fmtShort(totals.platformRemaining, masked))}" data-kpi-label="مانده طلب از پلتفرم‌ها">
        <span class="kpi-label">مانده طلب از پلتفرم‌ها</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(totals.platformRemaining, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.pending.length)} سفارش باز · لمس برای دقیق</span>
      </button>
      <button type="button" class="kpi-card ok-bar acc-kpi-tap" data-kpi-full="${esc(fmt(totals.confirmedSettled, masked))}" data-kpi-short="${esc(fmtShort(totals.confirmedSettled, masked))}" data-kpi-label="تسویه‌شده پلتفرم‌ها">
        <span class="kpi-label">تسویه‌شده پلتفرم‌ها</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(totals.confirmedSettled, masked))}</strong>
        <span class="kpi-sub">${faNumber(v6Settlements.filter((s) => s.status === 'confirmed').length)} واریز تأییدشده</span>
      </button>
      <button type="button" class="kpi-card bad-bar acc-kpi-tap" data-kpi-full="${esc(fmt(rec.aging.d31_plus, masked))}" data-kpi-short="${esc(fmtShort(rec.aging.d31_plus, masked))}" data-kpi-label="معوق پلتفرم (+۳۱ روز)">
        <span class="kpi-label">معوق (+۳۱ روز)</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(rec.aging.d31_plus, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count31_plus)} سفارش</span>
      </button>
      <button type="button" class="kpi-card acc-kpi-tap" data-kpi-full="${esc(fmt(totals.customerDepositsTotal, masked))}" data-kpi-short="${esc(fmtShort(totals.customerDepositsTotal, masked))}" data-kpi-label="مانده بیعانه‌های مشتریان">
        <span class="kpi-label">بیعانه‌های مشتریان</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(totals.customerDepositsTotal, masked))}</strong>
        <span class="kpi-sub">${faNumber(customerDeposits.length)} سفارش بیعانه‌دار</span>
      </button>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>🏦 کلیات مطالبات به تفکیک پلتفرم</h3>
        <div class="toolbar gap-xs">
          ${canSettle ? '<button type="button" class="btn btn-sm btn-gold" id="rec-import-sales-btn">📥 ورود اکسل و تطبیق</button>' : ''}
          ${canSettle ? '<button type="button" class="btn btn-sm btn-primary" id="rec-new-settlement-btn">💰 ثبت تسویه با رسید</button>' : ''}
          ${hasPermission(role, 'acc.edit') || canSettle ? '<button type="button" class="btn btn-sm btn-gold" id="rec-discount-btn">🏷️ تخفیف ماهانه پلتفرم</button>' : ''}
          <button type="button" class="btn btn-sm" id="rec-discrepancy-btn">⚠️ گزارش اختلاف</button>
        </div>
      </div>
      ${
        platforms.length
          ? `<div class="u-card-grid">${platforms.map(renderPlatformSummaryCard).join('')}</div>`
          : '<div class="empty-state">هیچ پلتفرم قسطی فعالی تعریف نشده است.</div>'
      }
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>📋 جزئیات سفارش‌های پلتفرمی (${faNumber(filteredOrders.length)})</h3>
        <div class="toolbar gap-xs">
          <select class="select acc-sort-sel" id="rec-plat-filter" aria-label="فیلتر پلتفرم">
            <option value="all" ${recPlatformFilter === 'all' ? 'selected' : ''}>همه پلتفرم‌ها</option>
            ${platforms.map((p) => `<option value="${esc(p.platform)}" ${recPlatformFilter === p.platform ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
          </select>
          <select class="select acc-sort-sel" id="rec-status-filter" aria-label="فیلتر وضعیت">
            <option value="all" ${recStatusFilter === 'all' ? 'selected' : ''}>همه وضعیت‌ها</option>
            <option value="pending" ${recStatusFilter === 'pending' ? 'selected' : ''}>در انتظار تسویه</option>
            <option value="settled" ${recStatusFilter === 'settled' ? 'selected' : ''}>تسویه‌شده</option>
            <option value="diff" ${recStatusFilter === 'diff' ? 'selected' : ''}>دارای اختلاف</option>
          </select>
          <select class="select acc-sort-sel" id="rec-sort-sel" aria-label="مرتب‌سازی مطالبات">
            <option value="age_desc" ${recSortMode === 'age_desc' ? 'selected' : ''}>بیشترین سن</option>
            <option value="amt_desc" ${recSortMode === 'amt_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
            <option value="date_desc" ${recSortMode === 'date_desc' ? 'selected' : ''}>جدیدترین</option>
          </select>
          ${canSettle && rec.pending.length ? '<button type="button" class="btn btn-sm" id="rec-batch-btn">✅ تسویه سریع</button>' : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="rec-csv-btn">⬇️ CSV</button>' : ''}
        </div>
      </div>

      <div class="field mb-2">
        <input type="search" class="input" id="rec-search-inp" value="${esc(recSearchQuery)}" placeholder="جستجو بر اساس کد سفارش، نام مشتری، محصول یا کد پلتفرم..." />
      </div>

      ${
        visibleOrders.length
          ? useCards
            ? `<div class="u-card-grid" id="rec-pending-list">${visibleOrders.map(renderOrderCard).join('')}</div>`
            : `<div class="table-wrap acc-desk-table">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      ${canSettle ? '<th><input type="checkbox" id="rec-chk-all" aria-label="انتخاب همه" /></th>' : ''}
                      <th>سفارش</th><th>تاریخ</th><th>مشتری</th><th>پلتفرم</th>
                      <th>فروش خالص</th><th class="col-hide-sm">کارمزد</th><th>خالص قابل دریافت</th><th>وضعیت / سن</th>
                    </tr>
                  </thead>
                  <tbody id="rec-pending-list">${visibleOrders.map(renderOrderRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">سفارش پلتفرمی مطابق این فیلتر یافت نشد.</div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'rec-pending-more',
        shown: visibleOrders.length,
        total: filteredOrders.length,
        step: SUB_PAGE_STEP,
      })}
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🧾 بیعانه‌ها و مانده‌دارهای مشتریان</h3>
          <span class="pill pill-warn">${faNumber(customerDeposits.length)} مورد</span>
        </div>
        ${
          visibleDeposits.length
            ? useCards
              ? `<div class="u-card-grid" id="rec-dep-list">${visibleDeposits.map(renderDepositCard).join('')}</div>`
              : `<div class="table-wrap acc-desk-table">
                  <table class="u-list-table">
                    <thead><tr><th>سفارش</th><th>مشتری</th><th>کل سفارش</th><th>بیعانه</th><th>مانده</th><th>عملیات</th></tr></thead>
                    <tbody id="rec-dep-list">${visibleDeposits.map(renderDepositRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">هیچ مشتری بیعانه‌دار و مانده‌داری وجود ندارد (مشتریان پلتفرمی بدهکار محسوب نمی‌شوند).</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'rec-dep-more',
          shown: visibleDeposits.length,
          total: customerDeposits.length,
          step: SUB_PAGE_STEP,
        })}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3>💳 تسویه‌های واریزی پلتفرم‌ها</h3>
          <span class="pill pill-ok">${faNumber(v6Settlements.length)} رکورد</span>
        </div>
        ${
          visibleSettlements.length
            ? useCards
              ? `<div class="u-card-grid" id="rec-settled-list">${visibleSettlements.map(renderSettlementCard).join('')}</div>`
              : `<div class="table-wrap acc-desk-table">
                  <table class="u-list-table">
                    <thead><tr><th>پلتفرم</th><th>تاریخ واریز</th><th>حساب مقصد</th><th>مبلغ واریزی</th><th>وضعیت</th><th>عملیات</th></tr></thead>
                    <tbody id="rec-settled-list">${visibleSettlements.map(renderSettlementRow).join('')}</tbody>
                  </table>
                </div>`
            : '<div class="empty-state">هنوز تسویه واریزی با رسید ثبت نشده است.</div>'
        }
        ${renderLoadMoreFooter({
          buttonId: 'rec-settled-more',
          shown: visibleSettlements.length,
          total: v6Settlements.length,
          step: SUB_PAGE_STEP,
        })}
      </div>
    </div>
  `;

  bindSubKpiTaps(container);

  container.querySelector('#rec-plat-filter')?.addEventListener('change', (ev) => {
    recPlatformFilter = ev.target.value;
    recPendingLimit = SUB_PAGE_STEP;
    renderReceivablesTab(container, shared);
  });

  container.querySelector('#rec-status-filter')?.addEventListener('change', (ev) => {
    recStatusFilter = ev.target.value;
    recPendingLimit = SUB_PAGE_STEP;
    renderReceivablesTab(container, shared);
  });

  container.querySelector('#rec-sort-sel')?.addEventListener('change', (ev) => {
    recSortMode = ev.target.value;
    recPendingLimit = SUB_PAGE_STEP;
    renderReceivablesTab(container, shared);
  });

  container.querySelector('#rec-search-inp')?.addEventListener('input', (ev) => {
    recSearchQuery = ev.target.value;
    recPendingLimit = SUB_PAGE_STEP;
    renderReceivablesTab(container, shared);
  });

  container.querySelector('#rec-import-sales-btn')?.addEventListener('click', () => {
    openPlatformImportModal({
      state,
      accData,
      omMap,
      actor,
      masked,
      defaultPlatform: recPlatformFilter !== 'all' ? recPlatformFilter : 'snap',
    });
  });

  container.querySelector('#rec-new-settlement-btn')?.addEventListener('click', () => {
    openSettlementEntryModal({
      state,
      accData,
      omMap,
      rec,
      actor,
      masked,
      defaultPlatform: recPlatformFilter !== 'all' ? recPlatformFilter : 'snap',
    });
  });

  container.querySelector('#rec-discrepancy-btn')?.addEventListener('click', () => {
    openDiscrepancyReportModal({ rec, accData, masked, canCsv });
  });

  container.querySelector('#rec-discount-btn')?.addEventListener('click', () => {
    openPlatformDiscountModal({
      state,
      accData,
      omMap,
      role,
      actor,
      masked,
      defaultPlatform: recPlatformFilter !== 'all' ? recPlatformFilter : 'snap',
    });
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-settled-more',
    items: v6Settlements,
    initialShown: visibleSettlements.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      recSettledLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#rec-settled-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML('beforeend', slice.map(useCards ? renderSettlementCard : renderSettlementRow).join(''));
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-pending-more',
    items: filteredOrders,
    initialShown: visibleOrders.length,
    step: SUB_PAGE_STEP,
    onLimitChange: (n) => {
      recPendingLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#rec-pending-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML(
        'beforeend',
        slice.map(useCards ? renderOrderCard : renderOrderRow).join('')
      );
    },
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#rec-dep-more',
    items: customerDeposits,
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
    const depInstBtn = ev.target.closest('[data-dep-installments]');
    if (depInstBtn) {
      const ordId = depInstBtn.dataset.depInstallments;
      const ord = (state.orders || []).find((x) => x.id === ordId);
      if (ord) {
        openInstallmentPlanModal({
          order: ord,
          orderFin: accData.orderFin?.[ordId] || null,
          om: omMap?.[ordId] || {},
          accData,
          actor,
          onSaved: () => renderReceivablesTab(container, shared),
        });
      }
      return;
    }
    const depDelBtn = ev.target.closest('[data-dep-delegate]');
    if (depDelBtn) {
      const ordId = depDelBtn.dataset.depDelegate;
      const depRow = customerDeposits.find((x) => x.orderId === ordId);
      if (depRow) {
        const fin = accData.orderFin?.[ordId];
        const openInst = Array.isArray(fin?.installments)
          ? fin.installments.find((x) => x && x.status !== 'paid')
          : null;
        const isInst = Boolean(openInst);
        import('./delegationModal.js')
          .then((m) =>
            m.openDelegateModal({
              store: ctx.store,
              refType: isInst ? 'order_installment' : 'order',
              refId: isInst ? `${ordId}:${openInst.id}` : ordId,
              orderId: ordId,
              installmentId: openInst?.id || '',
              title: isInst
                ? `پیگیری قسط سفارش #${faOrderCode(depRow.code, ordId)} (${depRow.customerName})`
                : `پیگیری مانده سفارش #${faOrderCode(depRow.code, ordId)} (${depRow.customerName})`,
              subtitle: `مشتری: ${depRow.customerName}`,
              dueDate: openInst?.dueDate || depRow.date || '',
              defaultActions: isInst
                ? ['view_contact', 'record_followup', 'record_payment_receipt']
                : ['view_contact', 'view_order_summary', 'record_followup'],
              onDelegated: () => renderReceivablesTab(container, shared),
            })
          )
          .catch(() => showToast('خطا در باز کردن پنجره واگذاری.', 'bad'));
      }
      return;
    }
    const profBtn = ev.target.closest('[data-open-prof]');
    if (profBtn) {
      ctx.actions.openCustomerProfile?.(profBtn.dataset.openProf);
      return;
    }
    const pickPlat = ev.target.closest('[data-pick-plat]');
    if (pickPlat) {
      const k = pickPlat.dataset.pickPlat;
      recPlatformFilter = recPlatformFilter === k ? 'all' : k;
      recPendingLimit = SUB_PAGE_STEP;
      renderReceivablesTab(container, shared);
      return;
    }
    const quickStl = ev.target.closest('[data-quick-settle-plat]');
    if (quickStl) {
      openSettlementEntryModal({
        state,
        accData,
        omMap,
        rec,
        actor,
        masked,
        defaultPlatform: quickStl.dataset.quickSettlePlat,
      });
      return;
    }
    const recBtn = ev.target.closest('[data-stl-receipt]');
    if (recBtn) {
      const st = v6Settlements.find((x) => x.id === recBtn.dataset.stlReceipt);
      if (st) openReceiptPreviewModal(st);
      return;
    }
    const confBtn = ev.target.closest('[data-stl-confirm]');
    if (confBtn) {
      const st = v6Settlements.find((x) => x.id === confBtn.dataset.stlConfirm);
      if (!st) return;
      try {
        accRepo.confirmSettlement(st.id, { expectedVersion: st.version, actor });
        showToast('تسویه تأیید نهایی شد و به موجودی حساب اضافه گردید.', 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
      return;
    }
    const editBtn = ev.target.closest('[data-stl-edit]');
    if (editBtn) {
      const st = v6Settlements.find((x) => x.id === editBtn.dataset.stlEdit);
      if (st) openSettlementEntryModal({ state, accData, omMap, rec, actor, masked, editingSettlement: st });
      return;
    }
    const cancelBtn = ev.target.closest('[data-stl-cancel]');
    if (cancelBtn) {
      const st = v6Settlements.find((x) => x.id === cancelBtn.dataset.stlCancel);
      if (!st) return;
      openDialog({
        title: 'لغو تسویه پلتفرم',
        bottomSheet: true,
        html: `
          <form id="stl-cancel-form" class="view-container gap-sm">
            <p class="small">آیا از لغو تسویه <strong>${esc(fmt(st.amount, masked))}</strong> به تاریخ ${esc(st.receivedDate)} مطمئن هستید؟ تراکنش ورودی آن از موجودی حساب برگشت داده می‌شود.</p>
            <div class="field">
              <label for="stl-cancel-reason">دلیل لغو</label>
              <input class="input" id="stl-cancel-reason" placeholder="مثلاً ثبت اشتباه مبلغ" />
            </div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-danger">لغو و برگشت تراکنش</button>
            </div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector('#stl-cancel-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            try {
              accRepo.cancelSettlement(st.id, {
                reason: body.querySelector('#stl-cancel-reason').value.trim(),
                expectedVersion: st.version,
                actor,
              });
              showToast('تسویه لغو شد و موجودی حساب اصلاح گردید.', 'ok');
              close();
            } catch (err) {
              showToast(err.message, 'bad');
            }
          });
        },
      });
    }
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
      title: `تسویه سریع گروهی (${faNumber(items.length)} سفارش)`,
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
    const headers = ['سفارش', 'تاریخ', 'مشتری', 'پلتفرم', 'کد پلتفرم', 'وضعیت', 'فروش خالص', 'کارمزد', 'خالص قابل دریافت', 'تخصیص‌یافته', 'اختلاف کارمزد', 'سن (روز)'];
    const rows = filteredOrders.map((r) => [
      r.code || r.orderId,
      r.date,
      r.customerName,
      r.platformLabel || PAY_LABEL[r.payKey] || r.payKey,
      r.platformOrderRef || '',
      r.status === 'settled' ? 'تسویه‌شده' : r.status === 'partial' ? 'جزئی' : 'در انتظار',
      r.netSales,
      r.estimatedFee,
      r.expectedNet,
      r.allocatedAmount,
      r.feeVariance,
      r.ageDays,
    ]);
    downloadBlob(`emperor-receivables-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * ۲. تب تأمین‌کننده‌ها و حساب پرداختنی (Suppliers AP)
 * ============================================================================ */

let supSortMode = 'debt_desc';
let supVisibleLimit = SUB_PAGE_STEP;
let delivSupFilter = 'all';
let delivSettleFilter = 'all';
let dispStatusFilter = 'all';

export function renderSuppliersTab(container, shared) {
  const { state, accData, omMap, role, actor, masked, viewMode = 'r', supplierLedgers = null } = shared;
  const rawSuppliers = supplierLedgers || Reports.computeSupplierLedgers(state.orders, accData, omMap);
  const suppliers = [...rawSuppliers].sort((a, b) => {
    if (supSortMode === 'buy_desc') return (b.totalOrdered || b.totalPurchases || 0) - (a.totalOrdered || a.totalPurchases || 0);
    if (supSortMode === 'pending_desc') return (b.pendingDelivery || 0) - (a.pendingDelivery || 0);
    if (supSortMode === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (supSortMode === 'ret_desc') return (b.returnRateBp || 0) - (a.returnRateBp || 0);
    return (b.dueBalance ?? b.balance ?? 0) - (a.dueBalance ?? a.balance ?? 0);
  });
  const visibleSuppliers = suppliers.slice(0, supVisibleLimit);
  const canEdit = hasPermission(role, 'acc.supplier');
  const canPack = hasPermission(role, 'w.pack') || hasPermission(role, 'packing.update');
  const canRecordDelivery = canEdit || canPack;
  const canDispatch = canEdit || canPack || hasPermission(role, 'o.edit') || hasPermission(role, 'orders.create');
  const canViewCustomerPii = hasPermission(role, 'customers.view') || hasPermission(role, 'orders.view') || canEdit;

  const totalOrderedAll = suppliers.reduce((a, s) => a + (s.totalOrdered ?? s.totalPurchases ?? 0), 0);
  const totalDeliveredAll = suppliers.reduce((a, s) => a + (s.totalDelivered ?? 0), 0);
  const totalPendingAll = suppliers.reduce((a, s) => a + Math.max(0, s.pendingDelivery ?? 0), 0);
  const totalDueDebt = suppliers.reduce((a, s) => a + Math.max(0, s.dueBalance ?? s.balance ?? 0), 0);
  const totalOurCredit = suppliers.reduce((a, s) => a + Math.max(0, -(s.dueBalance ?? s.balance ?? 0)), 0);
  const warnRateBp = accData.settings.returnRateWarnBp || 1000;
  const useCards = viewMode === 'c' || isMob();
  const dailyNotifs = canEdit ? Reports.buildDailySupplierNotifications(state.orders, accData, omMap) : [];
  const suppliersById = new Map(suppliers.map((s) => [s.id, s]));
  const ordersById = new Map((state.orders || []).map((o) => [o.id, o]));

  // فهرست رسیدهای تحویل (گام ۷)
  const deliveryStatusMap = new Map();
  for (const s of suppliers) {
    for (const dl of s.deliveries || []) {
      deliveryStatusMap.set(dl.id, {
        settlementStatus: dl.settlementStatus || 'unpaid',
        remainingAmount: dl.remainingAmount ?? dl.payableTotal ?? 0,
        paidAmount: dl.paidAmount || 0,
      });
    }
  }
  const allDeliveries = (accData.supplierDeliveries || [])
    .filter((d) => d && !d.deletedAt)
    .map((d) => {
      const st = deliveryStatusMap.get(d.id) || {
        settlementStatus: 'unpaid',
        remainingAmount: d.payableTotal ?? d.recordedTotal ?? 0,
        paidAmount: 0,
      };
      const sup = suppliersById.get(d.supplierId);
      return {
        ...d,
        supplierName: sup?.name || 'تأمین‌کننده',
        settlementStatus: st.settlementStatus,
        remainingAmount: st.remainingAmount,
        paidAmount: st.paidAmount,
      };
    });
  const filteredDeliveries = allDeliveries.filter((d) => {
    if (delivSupFilter !== 'all' && d.supplierId !== delivSupFilter) return false;
    if (delivSettleFilter !== 'all' && d.settlementStatus !== delivSettleFilter) return false;
    return true;
  });

  // فهرست لیست‌های ارسال به تأمین‌کننده (گام ۸)
  const allDispatches = (accData.supplierDispatches || []).filter((d) => d && !d.deletedAt);
  const filteredDispatches = allDispatches.filter((d) => {
    if (dispStatusFilter === 'to_us') return d.deliveryMode === 'to_us' && d.status !== 'cancelled';
    if (dispStatusFilter === 'active') return d.status !== 'cancelled' && d.status !== 'shipped';
    if (dispStatusFilter === 'checked') return d.status === 'checked' || d.status === 'shipped';
    if (dispStatusFilter === 'cancelled') return d.status === 'cancelled';
    return true;
  });

  const renderSupCard = (s) => {
    const due = s.dueBalance ?? s.balance ?? 0;
    const isCredit = due < 0;
    const ordered = s.totalOrdered ?? s.totalPurchases ?? 0;
    const delivered = s.totalDelivered ?? 0;
    const pending = s.pendingDelivery ?? 0;
    const pct = ordered > 0 ? Math.min(100, Math.round((delivered / ordered) * 100)) : 0;
    const balanceTitle = due > 0 ? 'باید بدهیم' : isCredit ? 'طلب داریم' : 'وضعیت حساب';
    const balanceValue = due > 0 ? fmt(due, masked) : isCredit ? fmt(Math.abs(due), masked) : 'تسویه کامل ✓';
    const balanceToneCls = due > 0 ? 'bad-text' : 'ok-text';
    return renderEntityCard({
      tone: canEdit ? (due > 0 ? 'bad' : isCredit ? 'info' : pending > 0 ? 'warn' : 'ok') : pending > 0 ? 'warn' : 'ok',
      titleHtml: esc(s.name),
      statusHtml: canEdit
        ? `<span class="pill ${due > 0 ? 'pill-bad' : isCredit ? 'pill-info' : 'pill-ok'}">${esc(balanceTitle)}</span>`
        : `<span class="pill pill-info">${faNumber(s.pendingLinesCount || 0)} قلم منتظر</span>`,
      metaItems: [
        s.phone ? `<span class="ltr mono">${esc(s.phone)}</span>` : '',
        `<span>${faNumber(s.ordersCount)} سفارش</span>`,
      ],
      financeHtml: canEdit
        ? `<div class="sup-hero-balance">
             <span class="sup-balance-lbl">${esc(balanceTitle)}</span>
             <strong class="sup-balance-num toman-amt ${balanceToneCls}">${esc(balanceValue)}</strong>
           </div>`
        : `<div class="small muted">اقلام در انتظار تحویل: <strong>${faNumber(s.pendingLinesCount || 0)}</strong> خط</div>`,
      actionsHtml:
        canRecordDelivery || canEdit || canDispatch
          ? `<div class="toolbar gap-xs sup-primary-actions">
               ${canEdit ? `<button type="button" class="btn btn-sm btn-primary" data-sup-settle="${esc(s.id)}">💳 پرداخت</button>` : ''}
               ${canEdit && isCredit ? `<button type="button" class="btn btn-sm btn-gold" data-sup-refund="${esc(s.id)}">📥 دریافت پول</button>` : ''}
             </div>
             <details class="sup-details-acc">
               <summary class="btn btn-sm">📋 جزئیات</summary>
               <div class="sup-details-body">
                 ${
                   canEdit
                     ? `<div class="pay-inline-grid small">
                          <span>تعهد کلی (سفارش): <strong class="toman-amt">${esc(fmt(ordered, masked))}</strong></span>
                          <span>تحویل‌گرفته / بارکددار: <strong class="toman-amt">${esc(fmt(delivered, masked))}</strong> (${faNumber(pct)}٪)</span>
                          <span>در انتظار تحویل: <span class="warn-text toman-amt">${esc(fmt(pending, masked))}</span></span>
                          <span>پرداخت‌شده: <strong class="ok-text toman-amt">${esc(fmt(s.totalPaid, masked))}</strong></span>
                          ${(s.totalSupplierChargesShare || 0) > 0 ? `<span>کسر و جریمه (${faNumber(s.supplierChargesCount || 0)}): <strong class="toman-amt ok-text">${esc(fmt(s.totalSupplierChargesShare, masked))}</strong></span>` : ''}
                          <span>سود: <strong class="toman-amt ${s.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(s.profit, masked))}</strong></span>
                          <span>نرخ مرجوعی: <strong class="${s.returnRateBp >= warnRateBp ? 'bad-text' : 'ok-text'}">${Money.formatPctFromBp(s.returnRateBp)}</strong></span>
                          ${(s.cancelledOrdersCount || 0) > 0 ? `<span>کنسلی: <strong>${faNumber(s.cancelledOrdersCount)}</strong></span>` : ''}
                        </div>`
                     : `<div class="small muted">نرخ مرجوعی: ${Money.formatPctFromBp(s.returnRateBp)}</div>`
                 }
                 <div class="toolbar gap-xs mt-1">
                   ${canDispatch ? `<button type="button" class="btn btn-sm" data-sup-dispatch="${esc(s.id)}">📨 لیست ارسال</button>` : ''}
                   ${canRecordDelivery ? `<button type="button" class="btn btn-sm" data-sup-deliv="${esc(s.id)}">📥 ثبت تحویل (${faNumber(s.pendingLinesCount || 0)})</button>` : ''}
                   ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-statement="${esc(s.id)}">📄 صورت‌حساب</button>` : ''}
                   ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-charge="${esc(s.id)}">⚠️ کسر از تأمین‌کننده</button>` : ''}
                 </div>
               </div>
             </details>`
          : '',
    });
  };

  const renderSupRow = (s) => {
    const due = s.dueBalance ?? s.balance ?? 0;
    const isCredit = due < 0;
    const ordered = s.totalOrdered ?? s.totalPurchases ?? 0;
    const delivered = s.totalDelivered ?? 0;
    const pending = s.pendingDelivery ?? 0;
    const balanceTitle = due > 0 ? 'باید بدهیم' : isCredit ? 'طلب داریم' : 'تسویه';
    return `<tr>
      <td><strong>${esc(s.name)}</strong>${s.phone ? `<div class="small muted ltr">${esc(s.phone)}</div>` : ''}</td>
      <td>${faNumber(s.ordersCount)}${canEdit && (s.cancelledOrdersCount || 0) > 0 ? `<div class="small muted">کنسلی: ${faNumber(s.cancelledOrdersCount)}</div>` : ''}</td>
      <td class="toman-amt">${canEdit ? esc(fmt(ordered, masked)) : '—'}</td>
      <td class="toman-amt">${canEdit ? esc(fmt(delivered, masked)) : '—'}</td>
      <td class="warn-text toman-amt">${canEdit ? esc(fmt(pending, masked)) : `${faNumber(s.pendingLinesCount || 0)} قلم`}</td>
      <td class="ok-text toman-amt">${canEdit ? esc(fmt(s.totalPaid, masked)) : '—'}${canEdit && (s.totalSupplierChargesShare || 0) > 0 ? `<div class="small muted">کسر: ${esc(fmt(s.totalSupplierChargesShare, masked))}</div>` : ''}</td>
      <td class="toman-amt ${due > 0 ? 'bad-text' : 'ok-text'}">
        <div class="small muted">${esc(balanceTitle)}</div>
        <strong>${canEdit ? (isCredit ? esc(fmt(Math.abs(due), masked)) : due > 0 ? esc(fmt(due, masked)) : 'تسویه کامل ✓') : '—'}</strong>
      </td>
      <td class="col-hide-sm"><span class="pill ${s.returnRateBp >= warnRateBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(s.returnRateBp)}</span></td>
      <td>
        <div class="toolbar gap-xs">
          ${canEdit ? `<button type="button" class="btn btn-sm btn-primary" data-sup-settle="${esc(s.id)}">💳 پرداخت</button>` : ''}
          ${canEdit && isCredit ? `<button type="button" class="btn btn-sm btn-gold" data-sup-refund="${esc(s.id)}">📥 دریافت پول</button>` : ''}
          <details class="sup-details-acc">
            <summary class="btn btn-sm">📋 جزئیات</summary>
            <div class="sup-details-body">
              <div class="toolbar gap-xs">
                ${canDispatch ? `<button type="button" class="btn btn-sm" data-sup-dispatch="${esc(s.id)}">📨 ارسال</button>` : ''}
                ${canRecordDelivery ? `<button type="button" class="btn btn-sm" data-sup-deliv="${esc(s.id)}">📥 تحویل</button>` : ''}
                ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-statement="${esc(s.id)}">📄 صورت‌حساب</button>` : ''}
                ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-charge="${esc(s.id)}">⚠️ کسر/جریمه</button>` : ''}
              </div>
            </div>
          </details>
        </div>
      </td>
    </tr>`;
  };

  const getDelivSettleBadge = (d) => {
    if (d.settlementStatus === 'paid') return { cls: 'pill-ok', lbl: 'تسویه‌شده' };
    if (d.settlementStatus === 'partial') return { cls: 'pill-warn', lbl: 'تسویه جزئی' };
    if (d.settlementStatus === 'returned') return { cls: 'pill-info', lbl: 'مرجوع به تأمین‌کننده' };
    if (d.settlementStatus === 'cancelled') return { cls: 'pill-warn', lbl: 'لغوشده' };
    return { cls: 'pill-bad', lbl: 'تسویه‌نشده' };
  };

  const renderDelivCard = (d) => {
    const attCount = Array.isArray(d.attachments) ? d.attachments.length : 0;
    const { cls: settleCls, lbl: settleLbl } = getDelivSettleBadge(d);
    const canSettleDeliv = canEdit && d.settlementStatus !== 'paid' && d.settlementStatus !== 'returned' && d.settlementStatus !== 'cancelled' && d.remainingAmount > 0;
    return renderEntityCard({
      tone: d.settlementStatus === 'paid' ? 'ok' : d.settlementStatus === 'returned' || d.settlementStatus === 'cancelled' || d.invoiceVariance ? 'warn' : 'info',
      titleHtml: `${esc(d.supplierName)} · ${esc(d.deliveredAt || '—')}`,
      statusHtml: canEdit ? `<span class="pill ${settleCls}">${settleLbl}</span>` : `<span class="pill pill-info">${faNumber((d.lines || []).length)} خط</span>`,
      metaItems: [
        `<span>${esc(SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode)}</span>`,
        d.trackingCode ? `<span class="ltr mono">${esc(d.trackingCode)}</span>` : '',
        `<span>${faNumber(attCount)} مدرک</span>`,
      ],
      financeHtml: canEdit
        ? `<div class="pay-inline-grid small">
             <span>قابل تسویه: <strong class="toman-amt">${esc(fmt(d.payableTotal ?? d.recordedTotal ?? 0, masked))}</strong></span>
             <span>مانده: <strong class="toman-amt ${d.remainingAmount > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(d.remainingAmount, masked))}</strong></span>
             ${d.invoiceVariance ? `<span class="warn-text">اختلاف فاکتور: ${esc(fmt(d.invoiceVariance, masked))}</span>` : ''}
           </div>`
        : `<div class="small muted">${faNumber((d.lines || []).length)} قلم کالا تحویل شده${d.note ? ` · ${esc(d.note)}` : ''}</div>`,
      actionsHtml: `<div class="toolbar gap-xs">
        ${canRecordDelivery ? `<button type="button" class="btn btn-sm" data-deliv-gallery="${esc(d.id)}">🖼️ مدارک (${faNumber(attCount)})</button>` : ''}
        ${canSettleDeliv ? `<button type="button" class="btn btn-sm btn-primary" data-deliv-settle="${esc(d.id)}">💳 تسویه</button>` : ''}
      </div>`,
    });
  };

  const renderDelivRow = (d) => {
    const attCount = Array.isArray(d.attachments) ? d.attachments.length : 0;
    const { cls: settleCls, lbl: settleLbl } = getDelivSettleBadge(d);
    const canSettleDeliv = canEdit && d.settlementStatus !== 'paid' && d.settlementStatus !== 'returned' && d.settlementStatus !== 'cancelled' && d.remainingAmount > 0;
    return `<tr>
      <td>${esc(d.deliveredAt || '—')}</td>
      <td><strong>${esc(d.supplierName)}</strong></td>
      <td>${esc(SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode)}${d.trackingCode ? `<div class="small muted ltr mono">${esc(d.trackingCode)}</div>` : ''}</td>
      <td>${faNumber((d.lines || []).length)} خط</td>
      <td class="toman-amt">${canEdit ? esc(fmt(d.payableTotal ?? d.recordedTotal ?? 0, masked)) : '—'}</td>
      <td class="toman-amt">${canEdit ? esc(fmt(d.remainingAmount, masked)) : '—'}</td>
      <td>${canEdit ? `<span class="pill ${settleCls}">${settleLbl}</span>` : '—'}</td>
      <td>
        <div class="toolbar gap-xs">
          ${canRecordDelivery ? `<button type="button" class="btn btn-sm" data-deliv-gallery="${esc(d.id)}">🖼️ مدارک (${faNumber(attCount)})</button>` : ''}
          ${canSettleDeliv ? `<button type="button" class="btn btn-sm btn-primary" data-deliv-settle="${esc(d.id)}">💳 تسویه</button>` : ''}
        </div>
      </td>
    </tr>`;
  };

  const renderDispatchCard = (disp) => {
    const sup = suppliersById.get(disp.supplierId);
    const supName = sup?.name || 'تأمین‌کننده';
    const stLabel = SupplierDispatch.DISPATCH_STATUS_LABELS[disp.status] || disp.status;
    const stCls =
      disp.status === 'checked' || disp.status === 'shipped'
        ? 'pill-ok'
        : disp.status === 'cancelled'
          ? 'pill-bad'
          : disp.status === 'received_pending_check'
            ? 'pill-warn'
            : 'pill-info';
    const isToUsPendingCheck =
      disp.deliveryMode === 'to_us' &&
      !['checked', 'shipped', 'cancelled'].includes(disp.status);
    return renderEntityCard({
      tone: disp.status === 'checked' || disp.status === 'shipped' ? 'ok' : disp.status === 'cancelled' ? 'bad' : 'info',
      titleHtml: `${esc(supName)} · ${esc(disp.sentAt || '—')}`,
      statusHtml: `<span class="pill ${stCls}">${esc(stLabel)}</span>`,
      metaItems: [
        `<span>${esc(SupplierDispatch.DISPATCH_DELIVERY_MODE_LABELS[disp.deliveryMode] || disp.deliveryMode)}</span>`,
        `<span>${esc(disp.mode === 'detailed' ? 'جزئیات' : 'خلاصه')}</span>`,
        `<span>${faNumber((disp.lineIds || []).length)} قلم</span>`,
      ],
      financeHtml: disp.checkResult?.discrepancyNote
        ? `<div class="small warn-text">کنترل انبار: ${esc(disp.checkResult.discrepancyNote)}</div>`
        : disp.note
          ? `<div class="small muted">${esc(disp.note)}</div>`
          : '',
      actionsHtml: `<div class="toolbar gap-xs">
        <button type="button" class="btn btn-sm" data-disp-copy="${esc(disp.id)}">📋 کپی</button>
        <button type="button" class="btn btn-sm" data-disp-csv="${esc(disp.id)}">⬇️ CSV</button>
        <button type="button" class="btn btn-sm" data-disp-pdf="${esc(disp.id)}">📄 PDF</button>
        ${isToUsPendingCheck && canRecordDelivery ? `<button type="button" class="btn btn-sm btn-primary" data-disp-check="${esc(disp.id)}">📦 دریافت و کنترل شد</button>` : ''}
        ${disp.deliveryMode === 'to_us' && disp.status === 'checked' && canDispatch ? `<button type="button" class="btn btn-sm btn-gold" data-disp-ship="${esc(disp.id)}">🚚 ارسال نهایی شد</button>` : ''}
        ${canDispatch ? `<button type="button" class="btn btn-sm" data-disp-delegate="${esc(disp.id)}">👥 واگذار</button>` : ''}
      </div>`,
    });
  };

  const renderDispatchRow = (disp) => {
    const sup = suppliersById.get(disp.supplierId);
    const supName = sup?.name || 'تأمین‌کننده';
    const stLabel = SupplierDispatch.DISPATCH_STATUS_LABELS[disp.status] || disp.status;
    const isToUsPendingCheck =
      disp.deliveryMode === 'to_us' &&
      !['checked', 'shipped', 'cancelled'].includes(disp.status);
    return `<tr>
      <td>${esc(disp.sentAt || '—')}</td>
      <td><strong>${esc(supName)}</strong></td>
      <td>${esc(SupplierDispatch.DISPATCH_DELIVERY_MODE_LABELS[disp.deliveryMode] || disp.deliveryMode)}</td>
      <td>${esc(disp.mode === 'detailed' ? 'با جزئیات' : 'خلاصه')} (${faNumber((disp.lineIds || []).length)} قلم)</td>
      <td><span class="pill">${esc(stLabel)}</span></td>
      <td>
        <div class="toolbar gap-xs">
          <button type="button" class="btn btn-sm" data-disp-copy="${esc(disp.id)}">📋 کپی</button>
          <button type="button" class="btn btn-sm" data-disp-csv="${esc(disp.id)}">⬇️ CSV</button>
          <button type="button" class="btn btn-sm" data-disp-pdf="${esc(disp.id)}">📄 PDF</button>
          ${isToUsPendingCheck && canRecordDelivery ? `<button type="button" class="btn btn-sm btn-primary" data-disp-check="${esc(disp.id)}">📦 دریافت و کنترل شد</button>` : ''}
          ${disp.deliveryMode === 'to_us' && disp.status === 'checked' && canDispatch ? `<button type="button" class="btn btn-sm btn-gold" data-disp-ship="${esc(disp.id)}">🚚 ارسال نهایی</button>` : ''}
          ${canDispatch ? `<button type="button" class="btn btn-sm" data-disp-delegate="${esc(disp.id)}">👥 واگذار</button>` : ''}
        </div>
      </td>
    </tr>`;
  };

  container.innerHTML = `
    ${
      canEdit
        ? `<div class="kpi-grid acc-kpi-2x2">
             <button type="button" class="kpi-card acc-kpi-tap" data-kpi-full="${esc(fmt(totalOrderedAll, masked))}" data-kpi-short="${esc(fmtShort(totalOrderedAll, masked))}" data-kpi-label="کل سفارش‌ها به تأمین‌کنندگان (تعهد کلی)">
               <span class="kpi-label">کل سفارش‌ها (تعهد کلی)</span>
               <strong class="kpi-value toman-amt">${esc(fmtShort(totalOrderedAll, masked))}</strong>
               <span class="kpi-sub">${faNumber(suppliers.length)} تأمین‌کننده · لمس برای دقیق</span>
             </button>
             <button type="button" class="kpi-card info-bar acc-kpi-tap" data-kpi-full="${esc(fmt(totalDeliveredAll, masked))}" data-kpi-short="${esc(fmtShort(totalDeliveredAll, masked))}" data-kpi-label="تحویل‌گرفته یا بارکددار (قابل تسویه)">
               <span class="kpi-label">تحویل‌گرفته / بارکددار</span>
               <strong class="kpi-value toman-amt">${esc(fmtShort(totalDeliveredAll, masked))}</strong>
               <span class="kpi-sub">سررسیدشده و قابل تسویه</span>
             </button>
             <button type="button" class="kpi-card warn-bar acc-kpi-tap" data-kpi-full="${esc(fmt(totalPendingAll, masked))}" data-kpi-short="${esc(fmtShort(totalPendingAll, masked))}" data-kpi-label="در انتظار تحویل (تعهد باز)">
               <span class="kpi-label">در انتظار تحویل (تعهد باز)</span>
               <strong class="kpi-value toman-amt">${esc(fmtShort(totalPendingAll, masked))}</strong>
               <span class="kpi-sub">هنوز بدهی قطعی نشده</span>
             </button>
             <button type="button" class="kpi-card ${totalDueDebt > 0 ? 'bad-bar' : 'ok-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(totalDueDebt, masked))}" data-kpi-short="${esc(fmtShort(totalDueDebt, masked))}" data-kpi-label="مانده قابل تسویه با تأمین‌کنندگان">
               <span class="kpi-label">مانده قابل تسویه</span>
               <strong class="kpi-value toman-amt">${esc(fmtShort(totalDueDebt, masked))}</strong>
               <span class="kpi-sub">فقط بخش تحویل‌شده منهای پرداخت</span>
             </button>
             <button type="button" class="kpi-card ${totalOurCredit > 0 ? 'info-bar' : 'ok-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(totalOurCredit, masked))}" data-kpi-short="${esc(fmtShort(totalOurCredit, masked))}" data-kpi-label="طلب ما از تأمین‌کنندگان">
               <span class="kpi-label">طلب ما از تأمین‌کنندگان</span>
               <strong class="kpi-value toman-amt ok-text">${esc(fmtShort(totalOurCredit, masked))}</strong>
               <span class="kpi-sub">بابت لغو، مرجوعی یا پیش‌پرداخت</span>
             </button>
           </div>`
        : ''
    }

    ${
      dailyNotifs.length
        ? `<div class="panel">
             <div class="panel-header">
               <h3>🔔 اعلان روزانه اقلام قابل تسویه (${faNumber(dailyNotifs.length)})</h3>
               <span class="small muted">تجمیع خودکار تحویل‌ها و بارکدهای ثبت‌شده</span>
             </div>
             <div class="stack gap-xs">
               ${dailyNotifs
                 .slice(0, 5)
                 .map(
                   (n) => `<div class="toolbar justify-between small">
                     <span>📌 ${esc(n.text)}</span>
                     ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-settle="${esc(n.supplierId)}">💳 تسویه</button>` : ''}
                   </div>`
                 )
                 .join('')}
             </div>
           </div>`
        : ''
    }

    <div class="panel">
      <div class="panel-header">
        <h3>🏭 تأمین‌کننده‌ها · تفکیک تعهد کلی و بدهی قابل تسویه</h3>
        <div class="toolbar gap-xs">
          <select class="select acc-sort-sel" id="sup-sort-sel" aria-label="مرتب‌سازی تأمین‌کننده‌ها">
            <option value="debt_desc" ${supSortMode === 'debt_desc' ? 'selected' : ''}>بیشترین قابل تسویه</option>
            <option value="buy_desc" ${supSortMode === 'buy_desc' ? 'selected' : ''}>بیشترین تعهد کلی</option>
            <option value="pending_desc" ${supSortMode === 'pending_desc' ? 'selected' : ''}>بیشترین در انتظار تحویل</option>
            <option value="profit_desc" ${supSortMode === 'profit_desc' ? 'selected' : ''}>بیشترین سود</option>
            <option value="ret_desc" ${supSortMode === 'ret_desc' ? 'selected' : ''}>بیشترین مرجوعی</option>
          </select>
          ${canEdit ? '<button type="button" class="btn btn-sm" id="sup-new-btn">＋ تأمین‌کننده</button>' : ''}
          ${canDispatch ? '<button type="button" class="btn btn-sm" id="sup-dispatch-btn">📨 لیست ارسال</button>' : ''}
          ${canRecordDelivery ? '<button type="button" class="btn btn-sm btn-gold" id="sup-deliv-btn">📥 ثبت تحویل به انبار</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-sm" id="sup-statement-btn">📄 صورت‌حساب</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-sm" id="sup-charge-btn">⚠️ کسر از تأمین‌کننده</button>' : ''}
          ${canEdit && totalOurCredit > 0 ? '<button type="button" class="btn btn-sm btn-gold" id="sup-refund-btn">📥 دریافت پول از تأمین‌کننده</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="sup-pay-btn">💳 تسویه با تأمین‌کننده</button>' : ''}
        </div>
      </div>
      ${(() => {
        const catalog = loadCatalog(accData);
        if (!catalog.length) return '';
        let catDebtEst = 0;
        const ordersList = state.orders || [];
        for (let i = 0; i < ordersList.length; i += 1) {
          const o = ordersList[i];
          if (!o || o.archived || o.status === 'cancelled' || !o.supplier) continue;
          const p = parseProduct(o.product, { catalog });
          const ci = catalog.find((x) => x && x.active !== false && x.key === p.key);
          const cObj = ci ? resolveCatalogCostAtDate(ci, o.date) : null;
          if (cObj) catDebtEst += cObj.cost;
        }
        return catDebtEst > 0
          ? `<div class="small muted prod-sup-note">مقایسه فقط‌خواندنی: جمع بهای خرید سفارش‌ها بر اساس قیمت خرید کاتالوگ: <strong class="toman-amt">${esc(fmt(catDebtEst, masked))}</strong> (تغییر خودکار اعمال نمی‌شود)</div>`
          : '';
      })()}
      ${
        visibleSuppliers.length
          ? useCards
            ? `<div class="u-card-grid" id="sup-list-body">${visibleSuppliers.map(renderSupCard).join('')}</div>`
            : `<div class="table-wrap acc-desk-table">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>تأمین‌کننده</th><th>سفارش</th><th>تعهد کلی</th><th>تحویل‌گرفته</th><th>در انتظار تحویل</th>
                      <th>پرداختی</th><th>قابل تسویه</th><th class="col-hide-sm">مرجوعی</th><th>عملیات</th>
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

    <div class="panel">
      <div class="panel-header">
        <h3>📥 تاریخچه رسیدهای تحویل و مدارک (${faNumber(filteredDeliveries.length)})</h3>
        <div class="toolbar gap-xs">
          <select class="select acc-sort-sel" id="deliv-sup-filter" aria-label="فیلتر تأمین‌کننده تحویل">
            <option value="all">همه تأمین‌کننده‌ها</option>
            ${suppliers.map((s) => `<option value="${esc(s.id)}" ${delivSupFilter === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
          ${
            canEdit
              ? `<select class="select acc-sort-sel" id="deliv-settle-filter" aria-label="فیلتر وضعیت تسویه تحویل">
                   <option value="all" ${delivSettleFilter === 'all' ? 'selected' : ''}>همه وضعیت‌ها</option>
                   <option value="unpaid" ${delivSettleFilter === 'unpaid' ? 'selected' : ''}>تسویه‌نشده</option>
                   <option value="partial" ${delivSettleFilter === 'partial' ? 'selected' : ''}>تسویه جزئی</option>
                   <option value="paid" ${delivSettleFilter === 'paid' ? 'selected' : ''}>تسویه‌شده</option>
                   <option value="returned" ${delivSettleFilter === 'returned' ? 'selected' : ''}>مرجوع به تأمین‌کننده</option>
                   <option value="cancelled" ${delivSettleFilter === 'cancelled' ? 'selected' : ''}>لغوشده</option>
                 </select>`
              : ''
          }
        </div>
      </div>
      ${
        filteredDeliveries.length
          ? useCards
            ? `<div class="u-card-grid" id="deliv-list-body">${filteredDeliveries.slice(0, 20).map(renderDelivCard).join('')}</div>`
            : `<div class="table-wrap acc-desk-table">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>تاریخ</th><th>تأمین‌کننده</th><th>روش / بارنامه</th><th>اقلام</th>
                      <th>قابل تسویه</th><th>مانده</th><th>وضعیت</th><th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody id="deliv-list-body">${filteredDeliveries.slice(0, 20).map(renderDelivRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">هنوز رسید تحویلی با این فیلتر ثبت نشده است.</div>'
      }
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>📨 لیست‌های ارسال به تأمین‌کننده (${faNumber(filteredDispatches.length)})</h3>
        <div class="toolbar gap-xs">
          <select class="select acc-sort-sel" id="disp-status-filter" aria-label="فیلتر لیست ارسال">
            <option value="all" ${dispStatusFilter === 'all' ? 'selected' : ''}>همه لیست‌ها</option>
            <option value="active" ${dispStatusFilter === 'active' ? 'selected' : ''}>فعال / در جریان</option>
            <option value="to_us" ${dispStatusFilter === 'to_us' ? 'selected' : ''}>مسیر ارسال به ما</option>
            <option value="checked" ${dispStatusFilter === 'checked' ? 'selected' : ''}>دریافت و کنترل‌شده</option>
            <option value="cancelled" ${dispStatusFilter === 'cancelled' ? 'selected' : ''}>لغوشده</option>
          </select>
        </div>
      </div>
      ${
        filteredDispatches.length
          ? useCards
            ? `<div class="u-card-grid" id="disp-list-body">${filteredDispatches.slice(0, 20).map(renderDispatchCard).join('')}</div>`
            : `<div class="table-wrap acc-desk-table">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>تاریخ ارسال</th><th>تأمین‌کننده</th><th>مسیر ارسال</th><th>قالب / اقلام</th><th>وضعیت</th><th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody id="disp-list-body">${filteredDispatches.slice(0, 20).map(renderDispatchRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">هنوز لیست ارسالی ثبت نشده است.</div>'
      }
    </div>
  `;

  bindSubKpiTaps(container);

  container.querySelector('#sup-sort-sel')?.addEventListener('change', (ev) => {
    supSortMode = ev.target.value;
    supVisibleLimit = SUB_PAGE_STEP;
    renderSuppliersTab(container, shared);
  });

  container.querySelector('#deliv-sup-filter')?.addEventListener('change', (ev) => {
    delivSupFilter = ev.target.value;
    renderSuppliersTab(container, shared);
  });

  container.querySelector('#deliv-settle-filter')?.addEventListener('change', (ev) => {
    delivSettleFilter = ev.target.value;
    renderSuppliersTab(container, shared);
  });

  container.querySelector('#disp-status-filter')?.addEventListener('change', (ev) => {
    dispStatusFilter = ev.target.value;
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

  const reconstructDispatchPayload = (disp) => {
    const sup = suppliersById.get(disp.supplierId);
    const activeDelivs = (accData.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
    const lineIdSet = new Set(disp.lineIds || []);
    const pickedLines = [];
    for (const oid of disp.orderIds || []) {
      const ord = ordersById.get(oid);
      if (!ord) continue;
      const fin = accData.orderFin?.[oid] || {};
      const norm = SupplierDelivery.normalizeOrderPurchaseLines(ord, fin);
      for (const ln of norm) {
        if (lineIdSet.has(ln.lineId)) {
          pickedLines.push({
            orderId: ord.id,
            lineId: ln.lineId,
            orderCode: String(ord.oc || ord.code || ord.id),
            date: ord.date || '',
            product: ln.name || ord.product,
            color: ord.color || '',
            size: ord.size || '',
            qty: ln.qty || 1,
            unitBuyPrice: ln.unitBuyPrice || 0,
          });
        }
      }
      if (!pickedLines.length && activeDelivs.length >= 0) {
        // fallback برای سفارش‌های بدون lineId صریح
        for (const ln of norm) {
          pickedLines.push({
            orderId: ord.id,
            lineId: ln.lineId,
            orderCode: String(ord.oc || ord.code || ord.id),
            date: ord.date || '',
            product: ln.name || ord.product,
            color: ord.color || '',
            size: ord.size || '',
            qty: ln.qty || 1,
            unitBuyPrice: ln.unitBuyPrice || 0,
          });
        }
      }
    }
    const useBuy = Boolean(disp.includeBuyPrice && canEdit);
    const usePii = Boolean(disp.includeCustomerPii && canViewCustomerPii);
    const summaryItems = SupplierDispatch.buildDispatchSummaryItems(pickedLines, {
      includeBuyPrice: useBuy,
      canSeeBuyPrice: canEdit,
    });
    const detailedRows = SupplierDispatch.buildDispatchDetailedRows(pickedLines, ordersById, {
      includeCustomerPii: usePii,
      customerPiiFields: disp.customerPiiFields || {},
      canViewCustomerPii,
      includeBuyPrice: useBuy,
      canSeeBuyPrice: canEdit,
    });
    const shareText = SupplierDispatch.formatDispatchShareText({
      supplierName: sup?.name || 'تأمین‌کننده',
      mode: disp.mode,
      deliveryMode: disp.deliveryMode,
      toUsSubMode: disp.toUsSubMode,
      summaryItems,
      detailedRows,
      includeCustomerPii: usePii,
      includeBuyPrice: useBuy,
      sentAt: disp.sentAt,
      note: disp.note,
    });
    return { sup, summaryItems, detailedRows, shareText, useBuy, usePii };
  };

  const onSupActionClick = async (ev) => {
    const refundBtn = ev.target.closest('[data-sup-refund]');
    if (refundBtn) {
      const target = suppliers.find((x) => x.id === refundBtn.dataset.supRefund) || null;
      openSupplierReceiveMoneyModal({
        supplier: target,
        suppliers,
        accData,
        actor,
        masked,
      });
      return;
    }
    const chargeBtn = ev.target.closest('[data-sup-charge]');
    if (chargeBtn) {
      const target = suppliers.find((x) => x.id === chargeBtn.dataset.supCharge) || null;
      openSupplierChargeModal({
        supplier: target,
        suppliers,
        orders: state.orders,
        accData,
        actor,
        masked,
        onDone: () => renderSuppliersTab(container, shared),
      });
      return;
    }
    const settleBtn = ev.target.closest('[data-sup-settle]');
    if (settleBtn) {
      const target = suppliers.find((x) => x.id === settleBtn.dataset.supSettle) || null;
      openSupplierSettlementModal({
        supplier: target,
        suppliers,
        accData,
        actor,
        masked,
      });
      return;
    }
    const delivBtn = ev.target.closest('[data-sup-deliv]');
    if (delivBtn) {
      openSupplierDeliveryWizardModal({
        suppliers,
        defaultSupplierId: delivBtn.dataset.supDeliv,
        role,
        actor,
        masked,
      });
      return;
    }
    const dispBtn = ev.target.closest('[data-sup-dispatch]');
    if (dispBtn) {
      openSupplierDispatchModal({
        state,
        accData,
        omMap,
        suppliers,
        defaultSupplierId: dispBtn.dataset.supDispatch,
        role,
        actor,
      });
      return;
    }
    const stmtBtn = ev.target.closest('[data-sup-statement]');
    if (stmtBtn) {
      openSupplierStatementModal({
        suppliers,
        defaultSupplierId: stmtBtn.dataset.supStatement,
        accData,
        role,
        masked,
      });
      return;
    }
    const galBtn = ev.target.closest('[data-deliv-gallery]');
    if (galBtn) {
      const d = allDeliveries.find((x) => x.id === galBtn.dataset.delivGallery);
      if (!d) return;
      openDeliveryGalleryModal({
        delivery: d,
        supplierName: d.supplierName,
        settlementStatus: d.settlementStatus,
        remainingAmount: d.remainingAmount,
        role,
        masked,
        canSettle: canEdit,
        onSettle: (deliv) => {
          const target = suppliersById.get(deliv.supplierId) || null;
          openSupplierSettlementModal({
            supplier: target,
            suppliers,
            accData,
            preselectedDeliveryId: deliv.id,
            actor,
            masked,
          });
        },
      });
      return;
    }
    const dSettleBtn = ev.target.closest('[data-deliv-settle]');
    if (dSettleBtn) {
      const d = allDeliveries.find((x) => x.id === dSettleBtn.dataset.delivSettle);
      if (!d) return;
      openSupplierSettlementModal({
        supplier: suppliersById.get(d.supplierId) || null,
        suppliers,
        accData,
        preselectedDeliveryId: d.id,
        actor,
        masked,
      });
      return;
    }
    const dispDelBtn = ev.target.closest('[data-disp-delegate]');
    if (dispDelBtn) {
      const disp = allDispatches.find((x) => x.id === dispDelBtn.dataset.dispDelegate);
      if (disp) {
        const supName = suppliersById.get(disp.supplierId)?.name || 'تأمین‌کننده';
        import('./delegationModal.js')
          .then((m) =>
            m.openDelegateModal({
              store: ctx.store,
              refType: 'supplier_dispatch',
              refId: disp.id,
              supplierId: disp.supplierId || '',
              title: `پیگیری ارسال تأمین‌کننده ${supName} (${disp.sentAt || ''})`,
              subtitle: `${faNumber((disp.lineIds || []).length)} قلم کالا`,
              dueDate: disp.sentAt || '',
              defaultActions: ['confirm_supplier_dispatch', 'record_followup'],
              onDelegated: () => renderSuppliersTab(container, shared),
            })
          )
          .catch(() => showToast('خطا در باز کردن پنجره واگذاری.', 'bad'));
      }
      return;
    }
    const dispCopyBtn = ev.target.closest('[data-disp-copy]');
    if (dispCopyBtn) {
      const disp = allDispatches.find((x) => x.id === dispCopyBtn.dataset.dispCopy);
      if (!disp) return;
      const { shareText } = reconstructDispatchPayload(disp);
      const ok = await copyToClipboard(shareText);
      showToast(ok ? 'متن لیست ارسال کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      return;
    }
    const dispCsvBtn = ev.target.closest('[data-disp-csv]');
    if (dispCsvBtn) {
      const disp = allDispatches.find((x) => x.id === dispCsvBtn.dataset.dispCsv);
      if (!disp) return;
      const { sup, summaryItems, detailedRows, useBuy, usePii } = reconstructDispatchPayload(disp);
      const csv = SupplierDispatch.buildDispatchCsv({
        mode: disp.mode,
        summaryItems,
        detailedRows,
        includeCustomerPii: usePii,
        includeBuyPrice: useBuy,
      });
      const fname = `${SupplierDispatch.sanitizeFileName(`dispatch-${sup?.name || 'sup'}-${disp.sentAt || toJalaliISO()}`)}.csv`;
      downloadBlob(fname, csv, 'text/csv;charset=utf-8');
      showToast('فایل CSV لیست ارسال دانلود شد.', 'ok');
      return;
    }
    const dispPdfBtn = ev.target.closest('[data-disp-pdf]');
    if (dispPdfBtn) {
      const disp = allDispatches.find((x) => x.id === dispPdfBtn.dataset.dispPdf);
      if (!disp) return;
      const { sup, shareText } = reconstructDispatchPayload(disp);
      try {
        const bytes = await generatePersianPdfBytes({
          title: `لیست ارسال تأمین‌کننده · ${sup?.name || ''}`,
          subtitle: SupplierDispatch.DISPATCH_DELIVERY_MODE_LABELS[disp.deliveryMode] || '',
          rows: shareText.split('\n').map((line, i) => ({ text: line, heading: i === 0 })),
          footer: 'قیمت فروش مشتری در این برگه درج نشده است.',
        });
        const fname = `${SupplierDispatch.sanitizeFileName(`dispatch-${sup?.name || 'sup'}-${disp.sentAt || toJalaliISO()}`)}.pdf`;
        downloadBlob(fname, bytes, 'application/pdf');
        showToast('فایل PDF لیست ارسال صادر شد.', 'ok');
      } catch (err) {
        showToast(err.message || 'خطا در تولید PDF', 'bad');
      }
      return;
    }
    const dispCheckBtn = ev.target.closest('[data-disp-check]');
    if (dispCheckBtn) {
      const disp = allDispatches.find((x) => x.id === dispCheckBtn.dataset.dispCheck);
      if (!disp) return;
      const sup = suppliersById.get(disp.supplierId);
      openDispatchReceiveCheckModal({
        dispatch: disp,
        supplierName: sup?.name || 'تأمین‌کننده',
        state,
        accData,
        role,
        actor,
      });
      return;
    }
    const dispShipBtn = ev.target.closest('[data-disp-ship]');
    if (dispShipBtn) {
      try {
        accRepo.updateSupplierDispatchStatus(dispShipBtn.dataset.dispShip, 'shipped', {}, { actor });
        showToast('وضعیت لیست به «ارسال نهایی به مشتری» تغییر یافت.', 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
    }
  };
  container.querySelectorAll(':scope > *').forEach((el) => el.addEventListener('click', onSupActionClick));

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

  container.querySelector('#sup-dispatch-btn')?.addEventListener('click', () => {
    openSupplierDispatchModal({
      state,
      accData,
      omMap,
      suppliers,
      role,
      actor,
    });
  });

  container.querySelector('#sup-deliv-btn')?.addEventListener('click', () => {
    openSupplierDeliveryWizardModal({
      suppliers,
      role,
      actor,
      masked,
    });
  });

  container.querySelector('#sup-statement-btn')?.addEventListener('click', () => {
    openSupplierStatementModal({
      suppliers,
      accData,
      role,
      masked,
    });
  });

  container.querySelector('#sup-refund-btn')?.addEventListener('click', () => {
    openSupplierReceiveMoneyModal({
      suppliers,
      accData,
      actor,
      masked,
    });
  });

  container.querySelector('#sup-charge-btn')?.addEventListener('click', () => {
    openSupplierChargeModal({
      suppliers,
      orders: state.orders,
      accData,
      actor,
      masked,
      onDone: () => renderSuppliersTab(container, shared),
    });
  });

  container.querySelector('#sup-pay-btn')?.addEventListener('click', () => {
    openSupplierSettlementModal({
      suppliers,
      accData,
      actor,
      masked,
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

  const renderChequeCard = (c) =>
    renderEntityCard({
      tone: c.status === 'bounced' ? 'bad' : c.status === 'cleared' ? 'ok' : c.dir === 'in' ? 'info' : 'warn',
      titleHtml: esc(c.partyName || 'طرف حساب'),
      statusHtml: `<span class="pill ${c.dir === 'in' ? 'pill-ok' : 'pill-warn'}">${c.dir === 'in' ? 'دریافتی' : 'پرداختی'}</span>`,
      metaItems: [
        `<span>شماره ${esc(c.no)} · ${esc(c.bank)}</span>`,
        `<span>سررسید: ${esc(c.due)}</span>`,
        c.accountId && accNameById.get(c.accountId) ? `<span>حساب: ${esc(accNameById.get(c.accountId))}</span>` : '',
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
          <input class="input ltr flex-1" id="cl-from" value="${esc(clFromDate)}" placeholder="از تاریخ (۱۴۰۴/۰۱/۰۱)" aria-label="از تاریخ" />
          <input class="input ltr flex-1" id="cl-to" value="${esc(clToDate)}" placeholder="تا تاریخ (۱۴۰۴/۱۲/۲۹)" aria-label="تا تاریخ" />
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
    accRepo.updateChequeStatus(sel.dataset.chqStatus, sel.value, actor);
    showToast('وضعیت چک و اثر آن روی موجودی حساب به‌روزرسانی شد.', 'ok');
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
              <input class="input ltr" id="na-open-date" value="${esc(existingAcc?.openingDate || toJalaliISO())}" />
            </div>
            <div class="field">
              <label for="na-sort">ترتیب نمایش</label>
              <input class="input ltr" id="na-sort" type="number" value="${existingAcc?.sortOrder ?? ((accData.accounts?.length || 0) + 1) * 10}" />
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
            <div class="field"><label for="cq-due">تاریخ سررسید (شمسی) *</label><input class="input ltr" id="cq-due" value="${esc(today)}" required /></div>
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
    ${(() => {
      const supReportList = (shared.supplierLedgers || Reports.computeSupplierLedgers(state.orders, accData, omMap))
        .filter((s) => (s.cancelledOrdersCount || 0) > 0 || (s.supplierChargesCount || 0) > 0 || (s.totalSupplierChargesShare || 0) > 0);
      return supReportList.length
        ? `<div class="panel">
             <div class="panel-header">
               <h3>⚠️ گزارش کنسلی و جریمه‌های تأمین‌کنندگان</h3>
               <span class="pill pill-info">${faNumber(supReportList.length)} تأمین‌کننده</span>
             </div>
             <div class="table-wrap">
               <table>
                 <thead><tr><th>تأمین‌کننده</th><th>تعداد کنسلی</th><th>تعداد کسر/جریمه</th><th>جمع جریمه و کسر (سهم تأمین‌کننده)</th><th>کل هزینه فروشگاه</th></tr></thead>
                 <tbody>
                   ${supReportList
                     .map(
                       (s) => `<tr>
                         <td><strong>${esc(s.name)}</strong></td>
                         <td>${faNumber(s.cancelledOrdersCount || 0)} مورد</td>
                         <td>${faNumber(s.supplierChargesCount || 0)} مورد</td>
                         <td class="toman-amt ok-text"><strong>${esc(fmt(s.totalSupplierChargesShare || 0, masked))}</strong></td>
                         <td class="toman-amt">${esc(fmt(s.totalSupplierChargesCost || 0, masked))}</td>
                       </tr>`
                     )
                     .join('')}
                 </tbody>
               </table>
             </div>
           </div>`
        : '';
    })()}
    <div class="two-col">
      ${renderGroupTable('📍 سودآوری به تفکیک شهر', byCity)}
      ${renderReturnReasonsCard}
    </div>
    <div class="two-col">
      ${renderGroupTable('🥾 سودآوری به تفکیک محصول (۲۰ برتر)', byProd)}
      ${renderGroupTable('🎨 سودآوری به تفکیک رنگ و سایز (۲۰ برتر)', byColorSize)}
    </div>

    ${(() => {
      const pStats = buildProductStats(state.orders || [], {
        range: 'custom',
        rangeFrom: summary.startIso || '',
        rangeTo: summary.endIso || '',
        catalog: loadCatalog(accData),
        omMap,
        accData,
        rev: state.rev || 0,
        catalogVersion: getCatalogVersion(),
      });
      const prodProfitRows = [...pStats.allProducts].sort((a, b) => {
        if (repGrpSort === 'sales_desc') return b.revenue - a.revenue;
        if (repGrpSort === 'orders_desc') return b.qty - a.qty;
        if (repGrpSort === 'margin_desc') return (b.marginBp ?? -99999) - (a.marginBp ?? -99999);
        return (b.grossProfitKnown ?? -999999999) - (a.grossProfitKnown ?? -999999999);
      }).slice(0, 30);
      return `<div class="panel" id="rep-prod-profit-panel">
        <div class="panel-header">
          <h3>🛍 سود به تفکیک محصول (کاتالوگ)</h3>
          <div class="toolbar">
            ${hasPermission(role, 'accounting.edit') ? '<button type="button" class="btn btn-primary btn-sm" id="rep-quick-prod-btn">＋ ثبت سریع قیمت محصول</button>' : ''}
            ${canCsv ? '<button type="button" class="btn btn-sm" id="rep-prod-csv">⬇️ CSV محصول</button>' : ''}
          </div>
        </div>
        <div class="acc-mob-cards">
          ${prodProfitRows.length ? prodProfitRows.map((p) => `<details class="acc-mcard">
            <summary class="acc-mcard-top">
              <div class="acc-mcard-head">
                <strong>${esc(p.name)}</strong>
                <span class="small muted">${faNumber(p.qty)} عدد${p.marginBp !== null ? ` · حاشیه ${Money.formatPctFromBp(p.marginBp)}` : ''}</span>
              </div>
              <strong class="toman-amt ${p.grossProfitKnown === null ? 'muted' : p.grossProfitKnown >= 0 ? 'ok-text' : 'bad-text'}">${p.grossProfitKnown !== null ? esc(fmtShort(p.grossProfitKnown, masked)) : 'نامشخص'}</strong>
            </summary>
            <div class="acc-mcard-body">
              <div><span>فروش</span><strong class="toman-amt">${esc(fmt(p.revenue, masked))}</strong></div>
              <div><span>بهای خرید</span><strong class="toman-amt">${p.cogsKnown !== null ? esc(fmt(p.cogsKnown, masked)) : 'نامشخص'}</strong></div>
              <div><span>سود ناخالص</span><strong class="toman-amt">${p.grossProfitKnown !== null ? esc(fmt(p.grossProfitKnown, masked)) : 'نامشخص'}</strong></div>
            </div>
          </details>`).join('') : '<div class="empty-state">داده‌ای در این بازه نیست.</div>'}
        </div>
        <div class="table-wrap acc-desk-table">
          <table>
            <thead><tr><th>محصول</th><th>تعداد</th><th>فروش</th><th>بهای خرید</th><th>سود ناخالص</th><th>درصد سود</th></tr></thead>
            <tbody>
              ${prodProfitRows.length ? prodProfitRows.map((p) => `<tr>
                <td><strong>${esc(p.name)}</strong></td>
                <td>${faNumber(p.qty)}</td>
                <td class="toman-amt">${esc(fmt(p.revenue, masked))}</td>
                <td class="toman-amt">${p.cogsKnown !== null ? esc(fmt(p.cogsKnown, masked)) : '<span class="muted">نامشخص</span>'}</td>
                <td class="toman-amt ${p.grossProfitKnown === null ? 'muted' : p.grossProfitKnown >= 0 ? 'ok-text' : 'bad-text'}">${p.grossProfitKnown !== null ? esc(fmt(p.grossProfitKnown, masked)) : 'نامشخص'}</td>
                <td>${p.marginBp !== null ? Money.formatPctFromBp(p.marginBp) : '<span class="muted">—</span>'}</td>
              </tr>`).join('') : '<tr><td colspan="6" class="muted">داده‌ای در این بازه نیست.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
    })()}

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

    ${(() => {
      const batches = (accData.discountBatches || []).filter((b) => b && !b.deletedAt);
      const canManageDisc = Boolean(role?.isAdmin || hasPermission(role, 'acc.edit') || hasPermission(role, 'acc.settle'));
      const appliedTotal = batches
        .filter((b) => b.status === 'applied')
        .reduce((s, b) => s + Money.roundMoney(b.totalAmount || 0), 0);
      return `
        <div class="panel">
          <div class="panel-header">
            <h3>🏷️ تخفیف‌های پلتفرم اعمال‌شده (${faNumber(batches.length)})</h3>
            <span class="pill pill-ok">جمع تخفیف فعال: ${esc(fmt(appliedTotal, masked))}</span>
          </div>
          ${
            batches.length
              ? `<div class="acc-mob-cards">
                  ${batches
                    .map(
                      (b) => `<div class="acc-mcard">
                        <div class="acc-mcard-top">
                          <div class="acc-mcard-head">
                            <strong>${esc(PAY_LABEL[b.platform] || b.platform)} · ${faNumber(b.adjustments?.length || 0)} سفارش</strong>
                            <span class="small muted">${esc(b.effectiveDate || b.toDate || '')} ${b.isPriorPeriodAdjustment ? `· تعدیل در ${esc(b.adjustmentYm || '')}` : ''}</span>
                          </div>
                          <span class="pill ${b.status === 'applied' ? 'pill-ok' : 'pill-muted'}">${b.status === 'applied' ? 'اعمال‌شده' : b.status === 'reverted' ? 'لغوشده' : 'پیش‌نویس'}</span>
                        </div>
                        <div class="small mt-1">مبلغ: <strong class="ok-text toman-amt">${esc(fmt(b.totalAmount, masked))}</strong> · دلیل: ${esc(b.reason || '—')}</div>
                        ${b.settledCreditTotal > 0 ? `<div class="small info-text">بستانکاری سفارش‌های تسویه‌شده: ${esc(fmt(b.settledCreditTotal, masked))}</div>` : ''}
                        ${canManageDisc && b.status === 'applied' ? `<div class="toolbar justify-end mt-1"><button type="button" class="btn btn-xs btn-danger" data-revert-disc-batch="${esc(b.id)}">↩️ لغو (Undo)</button></div>` : ''}
                      </div>`
                    )
                    .join('')}
                </div>
                <div class="table-wrap acc-desk-table">
                  <table>
                    <thead><tr><th>پلتفرم</th><th>تاریخ سند</th><th>تعداد سفارش</th><th>جمع تخفیف</th><th>بستانکاری تسویه‌شده</th><th>دلیل</th><th>وضعیت</th><th>عملیات</th></tr></thead>
                    <tbody>
                      ${batches
                        .map(
                          (b) => `<tr>
                            <td><strong>${esc(PAY_LABEL[b.platform] || b.platform)}</strong><div class="small muted">${b.mode === 'by_ref' ? 'کد سفارش' : 'گروهی'}</div></td>
                            <td class="small">${esc(b.effectiveDate || b.toDate || '—')}${b.isPriorPeriodAdjustment ? `<div class="pill pill-info">تعدیل ماه قبل</div>` : ''}</td>
                            <td>${faNumber(b.adjustments?.length || 0)}</td>
                            <td class="ok-text toman-amt"><strong>${esc(fmt(b.totalAmount, masked))}</strong></td>
                            <td class="toman-amt">${esc(fmt(b.settledCreditTotal || 0, masked))}</td>
                            <td class="small">${esc(b.reason || '—')}</td>
                            <td><span class="pill ${b.status === 'applied' ? 'pill-ok' : 'pill-muted'}">${b.status === 'applied' ? 'اعمال‌شده' : b.status === 'reverted' ? 'لغوشده' : 'پیش‌نویس'}</span></td>
                            <td>${canManageDisc && b.status === 'applied' ? `<button type="button" class="btn btn-xs btn-danger" data-revert-disc-batch="${esc(b.id)}">↩️ لغو</button>` : '—'}</td>
                          </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
              : '<div class="empty-state">هنوز دسته تخفیف پلتفرمی ثبت نشده است.</div>'
          }
        </div>
      `;
    })()}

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

  container.querySelector('#rep-quick-prod-btn')?.addEventListener('click', () => {
    import('./products.js')
      .then((m) => m.openQuickProductPriceModal(ctx, { onSaved: () => renderReportsAuditTab(container, shared) }))
      .catch(() => showToast('خطا در باز کردن فرم محصول.', 'bad'));
  });

  container.querySelector('#rep-prod-csv')?.addEventListener('click', () => {
    const pStats = buildProductStats(state.orders || [], {
      range: 'custom',
      rangeFrom: summary.startIso || '',
      rangeTo: summary.endIso || '',
      catalog: loadCatalog(accData),
      omMap,
      accData,
      rev: state.rev || 0,
      catalogVersion: getCatalogVersion(),
    });
    const headers = ['محصول', 'تعداد', 'فروش (تومان)', 'بهای خرید (تومان)', 'سود ناخالص (تومان)', 'حاشیه سود (٪)'];
    const rows = pStats.allProducts.map((p) => [
      p.name, p.qty, p.revenue, p.cogsKnown ?? '', p.grossProfitKnown ?? '', p.marginBp !== null ? Money.bpToPct(p.marginBp) : '',
    ]);
    downloadBlob(`emperor-product-profit-${(summary.month || 'all').replace('/', '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });

  container.querySelectorAll('[data-revert-disc-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.revertDiscountBatch(btn.dataset.revertDiscBatch, { role, reason: 'لغو از گزارش تخفیف‌ها', actor: shared.actor || 'کاربر' });
        showToast('دسته تخفیف پلتفرم با موفقیت لغو و به حالت قبل برگردانده شد.', 'ok');
        renderReportsAuditTab(container, shared);
      } catch (err) {
        showToast(err?.message || 'خطا در لغو دسته تخفیف', 'bad');
      }
    });
  });
}
