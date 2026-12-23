import { esc, hasPermission } from '../../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, toFaDigits } from '../../core/jalali.js';
import { downloadBlob } from '../../services/importExport.js';
import { openDialog, showToast, showBusy, hideBusy } from '../../ui/feedback.js';
import { renderVideoLoaderHtml } from '../../ui/loader.js';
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
import { PAY_LABEL, ACC_LABEL, fmt, fmtShort, isMob, bindSubKpiTaps, SUB_PAGE_STEP } from './shared.js';

/* ============================================================================
 * ۵. تب گزارش‌های سودآوری، پورسانت فروشندگان، LTV و لاگ ممیزی (Reports & Audit)
 * ============================================================================ */

let repCommSort = 'comm_desc';
let repCommLimit = SUB_PAGE_STEP;
let repCommPage = 1;
let repGrpSort = 'profit_desc';
let repLtvSort = 'ltv_desc';
let repLtvLimit = SUB_PAGE_STEP;
let repAuditLimit = SUB_PAGE_STEP;
let _repCacheKey = '';
let _repCacheVal = null;
let _commAsyncToken = 0;

export function clearReportsAuditCache() {
  _repCacheKey = '';
  _repCacheVal = null;
  repCommPage = 1;
  Calc.clearCommissionCache?.();
}

export function renderReportsAuditTab(container, shared) {
  const { ctx, state, summary, accData, omMap, cxMap, role, masked } = shared;
  const rg = shared.reportsGroups;
  const commCfg = accData?.settings?.commission || {};
  const commCfgKey = `${accData?.settings?.commissionOn || 'sales'}|${commCfg.defaultBp ?? 500}|${commCfg.floor ?? 0}|${commCfg.cap ?? 0}`;
  const commCacheKey = rg?.commCacheKey || `${state?.rev || 0}|v${accRepo.version || 0}|${summary?.startIso || ''}|${summary?.endIso || ''}|${commCfgKey}`;
  const cacheKey = `${state?.rev || 0}|v${accRepo.version || 0}|${summary?.startIso || ''}|${summary?.endIso || ''}|${summary?.rows?.length || 0}|${accData?.audit?.length || 0}|${getCatalogVersion()}|${commCfgKey}`;
  const rowsCount = summary?.rows?.length || 0;
  let needChunkedComm = false;
  if (!_repCacheVal || _repCacheKey !== cacheKey) {
    _repCacheKey = cacheKey;
    repCommPage = 1;
    const hasSyncComm = Boolean(rg?.commissions) || rowsCount <= 200;
    needChunkedComm = !hasSyncComm;
    _repCacheVal = {
      bySeller: rg?.bySeller || Reports.groupBreakdown(summary.rows, (r) => r.order.seller || 'نامشخص'),
      byCat: rg?.byCat || Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product)),
      bySup:
        rg?.bySup ||
        Reports.groupBreakdownByLines(
          summary.rows,
          (r) => deriveOrderLines(r.order, accData.orderFin?.[r.order.id] || null),
          (r, ln, isMulti) => normalizeSupplierName(ln?.supplier || (isMulti ? '' : r.order.supplier))
        ),
      byPay: rg?.byPay || Reports.groupBreakdown(summary.rows, (r) => PAY_LABEL[r.payKey] || r.payKey),
      byCity: rg?.byCity || Reports.groupBreakdown(summary.rows, (r) => r.order.city || 'نامشخص'),
      byProd: rg?.byProd || Reports.groupBreakdown(summary.rows, (r) => r.order.product || 'نامشخص').slice(0, 20),
      byColorSize:
        rg?.byColorSize ||
        Reports.groupBreakdownByLines(
          summary.rows,
          (r) => deriveOrderLines(r.order, accData.orderFin?.[r.order.id] || null),
          (r, ln, isMulti) => {
            const cs = detectColorAndSize(
              ln?.name || r.order.product,
              ln?.color || (isMulti ? '' : r.order.color),
              ln?.size || (isMulti ? '' : r.order.size)
            );
            return `${cs.color || 'نامشخص'} · سایز ${cs.size || '—'}`;
          }
        ).slice(0, 20),
      byReturnReason: shared.returnReasons || Calc.buildReturnReasonsReport(state.orders, accData, omMap),
      rawCommissions: hasSyncComm
        ? (rg?.commissions || Calc.calculateSellerCommissions(summary.rows, accData.settings, { cacheKey: commCacheKey }))
        : [],
      commLoading: needChunkedComm,
      rawLtv: shared.ltvList || Reports.computeCustomerLtv(state.orders, accData, omMap, cxMap),
      pStats: buildProductStats(state.orders || [], {
        range: 'custom',
        rangeFrom: summary.startIso || '',
        rangeTo: summary.endIso || '',
        catalog: loadCatalog(accData),
        omMap,
        accData,
        rev: state.rev || 0,
        catalogVersion: getCatalogVersion(),
      }),
    };
  }

  const sortGroupList = (arr) =>
    [...arr].sort((a, b) => {
      if (repGrpSort === 'sales_desc') return (b.sales || 0) - (a.sales || 0);
      if (repGrpSort === 'margin_desc') return (b.marginBp || 0) - (a.marginBp || 0);
      if (repGrpSort === 'orders_desc') return (b.orders || 0) - (a.orders || 0);
      if (repGrpSort === 'ret_desc') return (b.returnRateBp || 0) - (a.returnRateBp || 0);
      return (b.profit || 0) - (a.profit || 0);
    });

  const bySeller = sortGroupList(_repCacheVal.bySeller);
  const byCat = sortGroupList(_repCacheVal.byCat);
  const bySup = sortGroupList(_repCacheVal.bySup);
  const byPay = sortGroupList(_repCacheVal.byPay);
  const byCity = sortGroupList(_repCacheVal.byCity);
  const byProd = sortGroupList(_repCacheVal.byProd).slice(0, 20);
  const byColorSize = sortGroupList(_repCacheVal.byColorSize).slice(0, 20);
  const byReturnReason = _repCacheVal.byReturnReason;

  const commissions = [..._repCacheVal.rawCommissions].sort((a, b) => {
    if (repCommSort === 'sales_desc') return (b.sales || 0) - (a.sales || 0);
    if (repCommSort === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (repCommSort === 'orders_desc') return (b.orders || 0) - (a.orders || 0);
    return (b.commission || 0) - (a.commission || 0);
  });
  const commTotalPages = Math.max(1, Math.ceil(commissions.length / SUB_PAGE_STEP));
  repCommPage = Math.max(1, Math.min(repCommPage, commTotalPages));
  const commPageStart = (repCommPage - 1) * SUB_PAGE_STEP;
  const visibleCommissions =
    repCommPage > 1
      ? commissions.slice(commPageStart, commPageStart + SUB_PAGE_STEP)
      : commissions.slice(0, repCommLimit);

  const ltvList = [..._repCacheVal.rawLtv].sort((a, b) => {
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
        ${visibleCommissions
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
            ${visibleCommissions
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
      ${
        _repCacheVal.commLoading
          ? `<div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md' })}<p class="small muted">در حال محاسبه پورسانت فروشندگان…</p></div>`
          : ''
      }
      ${
        commTotalPages > 1
          ? `<div class="toolbar justify-between pad-xs" role="navigation" aria-label="صفحه‌بندی پورسانت">
               <button type="button" class="btn btn-sm" id="rep-comm-prev" ${repCommPage <= 1 ? 'disabled' : ''}>صفحه قبل</button>
               <span class="small muted">صفحه ${faNumber(repCommPage)} از ${faNumber(commTotalPages)} (${faNumber(commissions.length)} فروشنده)</span>
               <button type="button" class="btn btn-sm" id="rep-comm-next" ${repCommPage >= commTotalPages ? 'disabled' : ''}>صفحه بعد</button>
             </div>`
          : ''
      }
      ${renderLoadMoreFooter({ buttonId: 'rep-comm-more', shown: visibleCommissions.length, total: commissions.length, step: SUB_PAGE_STEP })}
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
      const pStats = _repCacheVal.pStats;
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

    ${(() => {
      const plans = accRepo.listSharedDiscountPlans();
      const adjs = (accData.priorPeriodOrderAdjustments || []).filter((a) => a && !a.deletedAt);
      const canManagePlans = Boolean(role?.isAdmin || hasPermission(role, 'acc.edit') || hasPermission(role, 'acc.settle'));
      return `
        <div class="panel">
          <div class="panel-header">
            <h3>🎯 طرح‌های تخفیف اشتراکی پلتفرم‌ها (${faNumber(plans.length)})</h3>
            ${canManagePlans ? '<button type="button" class="btn btn-sm btn-primary" id="sdplan-add-btn">＋ طرح جدید</button>' : ''}
          </div>
          ${
            plans.length
              ? `<div class="table-wrap">
                  <table>
                    <thead><tr><th>نام طرح</th><th>پلتفرم</th><th>سهم پلتفرم</th><th>بازه اعتبار</th><th>عملیات</th></tr></thead>
                    <tbody>
                      ${plans
                        .map(
                          (p) => `<tr>
                            <td><strong>${esc(p.name)}</strong></td>
                            <td>${esc(PAY_LABEL[p.platform] || p.platform)}</td>
                            <td>${faNumber(p.platformShareBp / 100)}٪</td>
                            <td class="small muted">${esc(p.startDate || '—')} تا ${esc(p.endDate || '—')}</td>
                            <td>${canManagePlans ? `<button type="button" class="btn btn-xs btn-danger" data-del-sdplan="${esc(p.id)}">حذف</button>` : '—'}</td>
                          </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
              : '<div class="empty-state">هنوز طرح تخفیف اشتراکی تعریف نشده است.</div>'
          }
        </div>
        ${
          adjs.length
            ? `<div class="panel">
                <div class="panel-header">
                  <h3>📌 سندهای تعدیل سفارش‌های ماه بسته (${faNumber(adjs.length)})</h3>
                </div>
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>تاریخ مؤثر</th><th>ماه سفارش</th><th>اختلاف فروش</th><th>اثر بر سود</th><th>دلیل</th></tr></thead>
                    <tbody>
                      ${adjs
                        .slice(0, 30)
                        .map(
                          (a) => `<tr>
                            <td class="small">${esc(a.effectiveDate || '—')}</td>
                            <td class="small muted">${esc((a.orderDate || '').slice(0, 7) || '—')}</td>
                            <td class="ltr toman-amt">${esc(fmt(a.deltaSales || 0, masked))}</td>
                            <td class="ltr toman-amt"><strong>${esc(fmt(a.deltaProfit || 0, masked))}</strong></td>
                            <td class="small">${esc(a.reason || '—')}</td>
                          </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              </div>`
            : ''
        }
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
    repCommLimit = SUB_PAGE_STEP;
    repCommPage = 1;
    renderReportsAuditTab(container, shared);
  });
  container.querySelector('#rep-comm-prev')?.addEventListener('click', () => {
    if (repCommPage > 1) {
      repCommPage -= 1;
      renderReportsAuditTab(container, shared);
    }
  });
  container.querySelector('#rep-comm-next')?.addEventListener('click', () => {
    if (repCommPage < commTotalPages) {
      repCommPage += 1;
      renderReportsAuditTab(container, shared);
    }
  });
  container.querySelector('#rep-comm-more')?.addEventListener('click', () => {
    repCommPage = 1;
    repCommLimit += SUB_PAGE_STEP;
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
    import('../products.js')
      .then((m) => m.openQuickProductPriceModal(ctx, { onSaved: () => { clearReportsAuditCache(); renderReportsAuditTab(container, shared); } }))
      .catch(() => showToast('خطا در باز کردن فرم محصول.', 'bad'));
  });

  // Chunked 200-order commission calculation on cache miss for large periods
  if (needChunkedComm && _repCacheVal.commLoading) {
    const token = ++_commAsyncToken;
    showBusy('در حال محاسبه پورسانت فروشندگان…');
    Calc.calculateSellerCommissionsChunked(summary.rows, accData.settings, {
      chunkSize: 200,
      cacheKey: commCacheKey,
    })
      .then((res) => {
        if (token !== _commAsyncToken || _repCacheKey !== cacheKey) return;
        _repCacheVal.rawCommissions = res;
        _repCacheVal.commLoading = false;
        if (container.isConnected !== false) renderReportsAuditTab(container, shared);
      })
      .catch(() => {
        if (token === _commAsyncToken && _repCacheVal) _repCacheVal.commLoading = false;
      })
      .finally(() => hideBusy());
  }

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

  container.querySelector('#sdplan-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: '🎯 تعریف طرح تخفیف اشتراکی جدید',
      html: `
        <form id="sdplan-form" class="stack gap-sm">
          <div class="field">
            <label for="sd-name">نام طرح *</label>
            <input class="input" id="sd-name" required placeholder="مثال: کمپین بهاره اسنپ‌پی" />
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="sd-plat">پلتفرم *</label>
              <select class="select" id="sd-plat">
                ${PAYMENT_METHOD_KEYS.map((k) => `<option value="${esc(k)}">${esc(PAY_LABEL[k] || k)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="sd-pct">درصد سهم پلتفرم از تخفیف *</label>
              <input class="input ltr" id="sd-pct" type="text" inputmode="decimal" required value="50" />
            </div>
            <div class="field">
              <label for="sd-start">تاریخ شروع (شمسی)</label>
              <input class="input ltr" id="sd-start" data-jalali-date placeholder="1405/01/01" />
            </div>
            <div class="field">
              <label for="sd-end">تاریخ پایان (شمسی)</label>
              <input class="input ltr" id="sd-end" data-jalali-date placeholder="1405/01/31" />
            </div>
          </div>
          <div class="toolbar justify-end gap-xs">
            <button type="submit" class="btn btn-primary btn-sm">ذخیره طرح</button>
          </div>
        </form>
      `,
      onMount(dlgBody, dlgClose) {
        dlgBody.querySelector('#sdplan-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const pctRes = Money.pctToBp(dlgBody.querySelector('#sd-pct')?.value || 0);
          if (!pctRes.ok) {
            showToast(pctRes.error, 'warn');
            return;
          }
          try {
            accRepo.saveSharedDiscountPlan(
              {
                name: dlgBody.querySelector('#sd-name')?.value || '',
                platform: dlgBody.querySelector('#sd-plat')?.value || '',
                platformShareBp: pctRes.value,
                startDate: dlgBody.querySelector('#sd-start')?.value || '',
                endDate: dlgBody.querySelector('#sd-end')?.value || '',
              },
              shared.actor || 'کاربر'
            );
            dlgClose();
            showToast('طرح تخفیف اشتراکی ذخیره شد ✔', 'ok');
            renderReportsAuditTab(container, shared);
          } catch (err) {
            showToast(err?.message || 'خطا در ذخیره طرح', 'bad');
          }
        });
      },
    });
  });

  container.querySelectorAll('[data-del-sdplan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (accRepo.deleteSharedDiscountPlan(btn.dataset.delSdplan, shared.actor || 'کاربر')) {
        showToast('طرح حذف شد.', 'ok');
        renderReportsAuditTab(container, shared);
      }
    });
  });
}

