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
import { deriveOrderLines } from '../../core/orderLines.js';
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
import {
  seedSupplierDirectory,
  upsertDirectorySupplier,
  syncLegacySuppliersList,
  resolveSupplier,
  buildLegacyOrderSupplierPlan,
  applyLegacyOrderSupplierPlan,
  rollbackLegacyOrderSupplierFix,
} from '../../core/supplierDirectory.js';
import { PAY_LABEL, ACC_LABEL, fmt, fmtShort, isMob, bindSubKpiTaps, SUB_PAGE_STEP } from './shared.js';

/* ============================================================================
 * ۲. تب تأمین‌کننده‌ها و حساب پرداختنی (Suppliers AP)
 * ============================================================================ */

let supSortMode = 'debt_desc';
let supVisibleLimit = SUB_PAGE_STEP;
let delivSupFilter = 'all';
let delivSettleFilter = 'all';
let dispStatusFilter = 'all';

export function renderSuppliersTab(container, shared) {
  const { ctx, state, accData, omMap, role, actor, masked, viewMode = 'r', supplierLedgers = null } = shared;
  const canEdit = hasPermission(role, 'acc.supplier');
  const isAdminActor = Boolean(role?.isAdmin);
  const catalogForDir = loadCatalog(accData);
  const seedResult = seedSupplierDirectory({
    currentDirectory: state.lists?.supplierDirectory || [],
    accSuppliers: accData?.suppliers || [],
    listsSuppliers: state.lists?.suppliers || [],
    orders: state.orders || [],
    catalog: catalogForDir,
  });
  const dirList = seedResult.directory;

  // شمارش مرسوله‌های مرتبط با هر تأمین‌کننده
  const parcelCountBySupId = new Map();
  for (const prc of state.parcels || []) {
    if (!prc || prc.deletedAt || !prc.supplierId || prc.supplierId === 'self') continue;
    const res = resolveSupplier({ supplierId: prc.supplierId }, dirList, accData?.suppliers || []);
    const keyId = res && !res.isSelf && !res.isWarehouse ? res.id : prc.supplierId;
    parcelCountBySupId.set(keyId, (parcelCountBySupId.get(keyId) || 0) + 1);
  }

  const rawLedgers = supplierLedgers || Reports.computeSupplierLedgers(state.orders, { ...accData, supplierDirectory: dirList }, omMap);
  const ledgerIds = new Set(rawLedgers.map((s) => s.id));
  const combinedSuppliers = rawLedgers.map((s) => {
    const dHit = dirList.find((d) => d.id === s.id);
    return {
      ...s,
      active: dHit ? dHit.active !== false : !s.deletedAt,
      aliases: Array.isArray(dHit?.aliases) ? dHit.aliases : (Array.isArray(s.aliases) ? s.aliases : []),
      parcelsCount: parcelCountBySupId.get(s.id) || 0,
      hasAccount: (accData?.suppliers || []).some((a) => a && a.id === s.id),
    };
  });
  for (const d of dirList) {
    if (ledgerIds.has(d.id)) continue;
    combinedSuppliers.push({
      id: d.id,
      name: d.name,
      aliases: d.aliases || [],
      active: d.active !== false,
      hasAccount: (accData?.suppliers || []).some((a) => a && a.id === d.id),
      phone: '',
      openingBalance: 0,
      totalOrdered: 0,
      totalPurchases: 0,
      totalDelivered: 0,
      pendingDelivery: 0,
      totalPaid: 0,
      dueBalance: 0,
      balance: 0,
      ordersCount: 0,
      parcelsCount: parcelCountBySupId.get(d.id) || 0,
      pendingLinesCount: 0,
      profit: 0,
      returnRateBp: 0,
      deliveries: [],
    });
  }
  const suppliers = [...combinedSuppliers].sort((a, b) => {
    if (supSortMode === 'buy_desc') return (b.totalOrdered || b.totalPurchases || 0) - (a.totalOrdered || a.totalPurchases || 0);
    if (supSortMode === 'pending_desc') return (b.pendingDelivery || 0) - (a.pendingDelivery || 0);
    if (supSortMode === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (supSortMode === 'ret_desc') return (b.returnRateBp || 0) - (a.returnRateBp || 0);
    return (b.dueBalance ?? b.balance ?? 0) - (a.dueBalance ?? a.balance ?? 0);
  });
  const visibleSuppliers = suppliers.slice(0, supVisibleLimit);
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
        `<span>${faNumber(s.ordersCount || 0)} سفارش</span>`,
        `<span>${faNumber(s.parcelsCount || 0)} مرسوله</span>`,
        s.active === false ? `<span class="pill pill-muted">غیرفعال</span>` : '',
        Array.isArray(s.aliases) && s.aliases.length ? `<span class="small muted">قبلی: ${esc(s.aliases.join('، '))}</span>` : '',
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
                          ${(s.postageParcelsCount || 0) > 0 ? `<span>مرسوله با هزینه پست (${faNumber(s.postageParcelsCount)}): <strong class="toman-amt warn-text">${esc(fmt(s.totalPostagePayable || 0, masked))}</strong></span>` : ''}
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
                   ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-rename="${esc(s.id)}">✏️ تغییر نام</button>` : ''}
                   ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-toggle="${esc(s.id)}" data-sup-next-active="${s.active === false ? '1' : '0'}">${s.active === false ? '▶ فعال‌سازی' : '⏸ غیرفعال'}</button>` : ''}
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
      <td><strong>${esc(s.name)}</strong>${s.active === false ? ' <span class="pill pill-muted">غیرفعال</span>' : ''}${Array.isArray(s.aliases) && s.aliases.length ? `<div class="small muted">نام قبلی: ${esc(s.aliases.join('، '))}</div>` : ''}${s.phone ? `<div class="small muted ltr">${esc(s.phone)}</div>` : ''}</td>
      <td>${faNumber(s.ordersCount || 0)}<div class="small muted">${faNumber(s.parcelsCount || 0)} مرسوله</div>${canEdit && (s.cancelledOrdersCount || 0) > 0 ? `<div class="small muted">کنسلی: ${faNumber(s.cancelledOrdersCount)}</div>` : ''}</td>
      <td class="toman-amt">${canEdit ? esc(fmt(ordered, masked)) : '—'}</td>
      <td class="toman-amt">${canEdit ? esc(fmt(delivered, masked)) : '—'}${canEdit && (s.postageParcelsCount || 0) > 0 ? `<div class="small muted">پست (${faNumber(s.postageParcelsCount)}): ${esc(fmt(s.totalPostagePayable || 0, masked))}</div>` : ''}</td>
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
                ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-rename="${esc(s.id)}">✏️ تغییر نام</button>` : ''}
                ${canEdit ? `<button type="button" class="btn btn-sm" data-sup-toggle="${esc(s.id)}" data-sup-next-active="${s.active === false ? '1' : '0'}">${s.active === false ? '▶ فعال' : '⏸ غیرفعال'}</button>` : ''}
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
          ${canEdit ? '<button type="button" class="btn btn-sm" id="sup-audit-btn">📊 گزارش و ابزار قدیمی</button>' : ''}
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
          if (!o || o.archived || o.status === 'cancelled') continue;
          const oLines = deriveOrderLines(o, accData?.orderFin?.[o.id] || null);
          for (const ln of oLines) {
            if (ln.sourcing === 'warehouse' || (!ln.supplier && !ln.supplierId && !o.supplier)) continue;
            const p = parseProduct(ln.name || o.product, { catalog });
            const ci = catalog.find((x) => x && x.active !== false && x.key === p.key);
            const cObj = ci ? resolveCatalogCostAtDate(ci, o.date) : null;
            if (cObj) catDebtEst += cObj.cost * Math.max(1, Number(ln.qty) || 1);
          }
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
      const isMultiNorm = norm.length > 1;
      for (const ln of norm) {
        if (lineIdSet.has(ln.lineId)) {
          pickedLines.push({
            orderId: ord.id,
            lineId: ln.lineId,
            orderCode: String(ord.oc || ord.code || ord.id),
            date: ord.date || '',
            product: ln.name || ord.product,
            color: ln.color || (isMultiNorm ? '' : (ord.color || '')),
            size: ln.size || (isMultiNorm ? '' : (ord.size || '')),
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
            color: ln.color || (isMultiNorm ? '' : (ord.color || '')),
            size: ln.size || (isMultiNorm ? '' : (ord.size || '')),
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
        import('../delegationModal.js')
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
        omMap,
        role,
        actor,
      });
      return;
    }
    const renameBtn = ev.target.closest('[data-sup-rename]');
    if (renameBtn) {
      const target = suppliers.find((x) => x.id === renameBtn.dataset.supRename);
      if (!target) return;
      openDialog({
        title: `✏️ تغییر نام «${target.name}»`,
        bottomSheet: true,
        html: `
          <form id="sup-ren-form" class="stack gap-sm">
            <p class="small muted">نام قبلی به‌صورت خودکار به‌عنوان نام مستعار (alias) حفظ می‌شود و هیچ سفارش یا سابقه مالی تغییر نمی‌کند.</p>
            <div class="field"><label for="sr-name">نام جدید *</label><input class="input" id="sr-name" value="${esc(target.name)}" required maxlength="80" /></div>
            <div class="toolbar justify-end gap-xs"><button type="submit" class="btn btn-primary">ذخیره تغییر نام</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector('#sup-ren-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const nextName = body.querySelector('#sr-name')?.value || '';
            const res = upsertDirectorySupplier(dirList, { id: target.id, name: nextName });
            if (!res.ok) {
              showToast(res.error || 'خطا در تغییر نام', 'bad');
              return;
            }
            try {
              if ((accData?.suppliers || []).some((a) => a && a.id === target.id)) {
                accRepo.renameSupplier(target.id, nextName, actor);
              }
            } catch (err) {
              showToast(err.message, 'bad');
              return;
            }
            ctx.store.update((s) => {
              s.lists = s.lists || {};
              s.lists.supplierDirectory = res.directory;
              s.lists.suppliers = syncLegacySuppliersList(res.directory);
            }, `تغییر نام تأمین‌کننده ${target.name} به ${res.entry.name}`);
            showToast('نام تأمین‌کننده به‌روزرسانی و نام قبلی به‌عنوان alias حفظ شد.', 'ok');
            close();
            renderSuppliersTab(container, shared);
          });
        },
      });
      return;
    }
    const toggleBtn = ev.target.closest('[data-sup-toggle]');
    if (toggleBtn) {
      const id = toggleBtn.dataset.supToggle;
      const nextActive = toggleBtn.dataset.supNextActive === '1';
      const target = suppliers.find((x) => x.id === id);
      if (!target) return;
      const res = upsertDirectorySupplier(dirList, { id, name: target.name, active: nextActive });
      if (!res.ok) {
        showToast(res.error || 'خطا در تغییر وضعیت', 'bad');
        return;
      }
      try {
        if ((accData?.suppliers || []).some((a) => a && a.id === id)) {
          accRepo.setSupplierActive(id, nextActive, actor);
        }
      } catch (err) {
        showToast(err.message, 'bad');
        return;
      }
      ctx.store.update((s) => {
        s.lists = s.lists || {};
        s.lists.supplierDirectory = res.directory;
        s.lists.suppliers = syncLegacySuppliersList(res.directory);
      }, `${nextActive ? 'فعال‌سازی' : 'غیرفعال‌سازی'} تأمین‌کننده ${target.name}`);
      showToast(nextActive ? 'تأمین‌کننده فعال شد.' : 'تأمین‌کننده غیرفعال شد (سوابق قبلی محفوظ ماندند).', 'ok');
      renderSuppliersTab(container, shared);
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

  // همگام‌سازی خودکار مرسوله‌های postagePending (فقط مدیر و حسابدار)
  if (canEdit && Array.isArray(state.parcels) && state.parcels.some((p) => p && p.postagePending === true)) {
    const rec = accRepo.reconcilePendingPostageParcels(state.parcels, { actor, directory: dirList });
    if (rec.convertedParcelIds.length > 0) {
      ctx.store.update((s) => {
        const doneSet = new Set(rec.convertedParcelIds);
        for (const p of s.parcels || []) {
          if (p && doneSet.has(p.id)) p.postagePending = false;
        }
      }, `ثبت ${faNumber(rec.created.length)} بدهی هزینه ارسال از مرسوله‌های در انتظار`);
    }
    if (rec.warnings.length > 0) {
      showToast(rec.warnings[0], 'warn');
    }
  }

  container.querySelector('#sup-audit-btn')?.addEventListener('click', () => {
    const dups = seedResult.duplicateAccountsReport || [];
    const legacyMerges = seedResult.legacyIncludesMergeReport || [];
    const legacyPostage = accRepo.findLegacyPostageParcelsWithoutPayable(state.parcels || [], dirList);
    const plan = buildLegacyOrderSupplierPlan({
      orders: state.orders || [],
      accData,
      catalog: catalogForDir,
      directory: dirList,
    });
    const activeDirOptions = dirList.filter((d) => d.active !== false);
    const lastBatch = (state.lists?.legacySupplierFixHistory || []).slice(-1)[0] || null;
    openDialog({
      title: '📊 گزارش یکپارچه‌سازی و ابزار سفارش‌های قدیمی',
      html: `
        <div class="stack gap-sm">
          <div class="panel pad-sm">
            <strong>حساب‌های تکراری در حسابداری (${faNumber(dups.length)})</strong>
            ${dups.length ? dups.map((g) => `<div class="small muted">• ${g.items.map((i) => `${esc(i.name)} (${esc(i.id)})`).join(' — ')}</div>`).join('') : '<div class="small ok-text">حساب تکراری یافت نشد.</div>'}
          </div>
          <div class="panel pad-sm">
            <strong>نام‌های متأثر از قانون قدیمی «شامل بودن» (${faNumber(legacyMerges.length)})</strong>
            ${legacyMerges.length ? legacyMerges.map((m) => `<div class="small muted">• «${esc(m.name)}» قبلاً در «${esc(m.legacyMergedInto)}» ادغام می‌شد (${esc(m.reason)})</div>`).join('') : '<div class="small ok-text">موردی یافت نشد.</div>'}
          </div>
          <div class="panel pad-sm">
            <strong>مرسوله‌های قدیمی دارای هزینه ولی بدون بدهی (${faNumber(legacyPostage.length)})</strong>
            <p class="small muted">این موارد خودکار تبدیل نمی‌شوند؛ فقط با تأیید تک‌تک شما ثبت می‌شوند.</p>
            ${legacyPostage.slice(0, 15).map((lp) => `<div class="toolbar justify-between small"><span>${esc(lp.barcode)} · ${esc(lp.supplierName)} · ${esc(fmt(lp.amount, masked))}</span>${isAdminActor ? `<button type="button" class="btn btn-xs" data-lp-confirm="${esc(lp.parcelId)}">تأیید و ثبت</button>` : ''}</div>`).join('') || '<div class="small ok-text">موردی یافت نشد.</div>'}
          </div>
          ${isAdminActor ? `
            <div class="panel pad-sm stack gap-xs">
              <strong>اصلاح تأمین‌کننده سفارش‌های قدیمی (${faNumber(plan.items.length)} قابل بررسی · ${faNumber(plan.skippedLocked.length)} قفل‌شده)</strong>
              <p class="small muted">سفارش‌های دارای تحویل، ارسال به تأمین‌کننده، پرداخت یا تسویه هرگز تغییر نمی‌کنند.</p>
              ${lastBatch ? `<div class="toolbar justify-between small"><span>آخرین دسته اصلاح: ${faNumber(lastBatch.count)} سفارش</span><button type="button" class="btn btn-xs btn-danger" id="leg-rollback-btn">بازگشت آخرین اصلاح</button></div>` : ''}
              <div class="scroll-y-md stack gap-xs">
                ${plan.items.slice(0, 30).map((it, idx) => `
                  <div class="toolbar justify-between small">
                    <label><input type="checkbox" data-leg-chk="${idx}" ${it.suggestedSupplier ? 'checked' : ''} /> #${faOrderCode(it.code)} · ${esc(it.product)} (${esc(it.currentSupplier)})</label>
                    <select class="select" data-leg-sel="${idx}">
                      <option value="">انتخاب...</option>
                      ${activeDirOptions.map((d) => `<option value="${esc(d.id)}" data-name="${esc(d.name)}" ${it.suggestedSupplier === d.name ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
                    </select>
                  </div>
                `).join('') || '<div class="small muted">سفارش قابل اصلاحی یافت نشد.</div>'}
              </div>
              ${plan.items.length ? '<button type="button" class="btn btn-sm btn-primary" id="leg-apply-btn">اعمال موارد تیک‌خورده</button>' : ''}
            </div>
          ` : ''}
        </div>
      `,
      onMount(body, close) {
        body.querySelectorAll('[data-lp-confirm]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const lp = legacyPostage.find((x) => x.parcelId === btn.dataset.lpConfirm);
            if (!lp) return;
            try {
              accRepo.upsertSupplierPostagePayable({
                parcelId: lp.parcelId,
                barcode: lp.barcode,
                supplierId: lp.supplierId,
                amount: lp.amount,
                date: lp.date || toJalaliISO(),
                note: 'تأیید دستی مدیر برای مرسوله قدیمی',
              }, { actor });
              showToast(`بدهی پست ${lp.barcode} ثبت شد.`, 'ok');
              btn.disabled = true;
              btn.textContent = 'ثبت شد ✓';
            } catch (err) {
              showToast(err.message, 'bad');
            }
          });
        });
        body.querySelector('#leg-apply-btn')?.addEventListener('click', () => {
          const approved = [];
          plan.items.slice(0, 30).forEach((it, idx) => {
            const chk = body.querySelector(`[data-leg-chk="${idx}"]`);
            const sel = body.querySelector(`[data-leg-sel="${idx}"]`);
            if (!chk?.checked || !sel?.value) return;
            const opt = sel.options[sel.selectedIndex];
            approved.push({
              orderId: it.orderId,
              newSupplierId: sel.value,
              newSupplier: opt?.getAttribute('data-name') || opt?.textContent || '',
            });
          });
          if (!approved.length) {
            showToast('موردی برای اعمال انتخاب نشده است.', 'warn');
            return;
          }
          ctx.store.update((s) => {
            const { batch } = applyLegacyOrderSupplierPlan(s.orders, approved, { actor });
            s.lists = s.lists || {};
            s.lists.legacySupplierFixHistory = [...(s.lists.legacySupplierFixHistory || []), batch].slice(-10);
          }, `اصلاح تأمین‌کننده ${faNumber(approved.length)} سفارش قدیمی`);
          showToast(`${faNumber(approved.length)} سفارش به‌روزرسانی شد (قابل بازگشت).`, 'ok');
          close();
          renderSuppliersTab(container, shared);
        });
        body.querySelector('#leg-rollback-btn')?.addEventListener('click', () => {
          if (!lastBatch) return;
          ctx.store.update((s) => {
            rollbackLegacyOrderSupplierFix(s.orders, lastBatch);
            s.lists.legacySupplierFixHistory = (s.lists.legacySupplierFixHistory || []).slice(0, -1);
          }, `بازگشت اصلاح تأمین‌کننده ${lastBatch.id}`);
          showToast('آخرین اصلاح سفارش‌های قدیمی بازگردانی شد.', 'ok');
          close();
          renderSuppliersTab(container, shared);
        });
      },
    });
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
            const rawName = body.querySelector('#sn-name').value;
            const dirRes = upsertDirectorySupplier(dirList, { name: rawName });
            if (!dirRes.ok) {
              submitting = false;
              showToast(dirRes.error, 'bad');
              return;
            }
            accRepo.saveSupplier({
              id: dirRes.entry.id,
              name: dirRes.entry.name,
              phone: body.querySelector('#sn-phone').value,
              openingBalance: body.querySelector('#sn-open').value,
            }, actor);
            ctx.store.update((s) => {
              s.lists = s.lists || {};
              s.lists.supplierDirectory = dirRes.directory;
              s.lists.suppliers = syncLegacySuppliersList(dirRes.directory);
            }, `افزودن تأمین‌کننده جدید: ${dirRes.entry.name}`);
            showToast('تأمین‌کننده ثبت شد.', 'ok');
            close();
            renderSuppliersTab(container, shared);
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

