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
    {
      const pos = ev.target.selectionStart ?? String(ev.target.value).length;
      const nx = container.querySelector('#rec-search-inp');
      if (nx) {
        nx.focus();
        try { nx.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
    }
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
        import('../delegationModal.js')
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
              <input class="input ltr" id="st-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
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
          const amt = Money.parseToman(body.querySelector('#st-amt').value, { strictInt: true });
          const fee = Money.parseToman(body.querySelector('#st-fee').value, { strictInt: true });
          const dt = body.querySelector('#st-date').value.trim();
          if (!amt.ok || !fee.ok) {
            showToast(amt.error || fee.error, 'bad');
            return;
          }
          submitting = true;
          try {
            const expectedByOrderId = Object.fromEntries(items.map((x) => [x.orderId, x.expectedNet]));
            accRepo.settleBatchOrders(selectedIds, {
              settledTotal: amt.value,
              settledAt: dt,
              realFeeTotal: fee.value,
              expectedByOrderId,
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

