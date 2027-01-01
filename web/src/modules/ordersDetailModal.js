/**
 * دیالوگ یکپارچه جزئیات سفارش (مرحله ۳ — بدون هیچ زنجیرهٔ wrap)
 *
 * شامل تمام اکشن‌ها و بخش‌های مرجع در یک پیاده‌سازی واحد و امن:
 * - نام، وضعیت ارسال، کد سفارش (oc) و کد مشتری (cc)، انتخابگر وضعیت کاری (data-ws)، دکمه تعویض (data-wx)
 * - دلیل تطبیق (match_reason)، برچسب‌های نیاز به بررسی، تاریخ، محصول، مبلغ، تأمین‌کننده(ها)، فروشنده، آدرس، کدپستی
 * - مرسوله: روز فاصله تا ارسال (delay)، گیرنده، شهر، تاریخ، بارکد، لینک https://tracking.post.ir/?id=
 * - ثبت دستی بارکد با اعتبارسنجی تاریخ شمسی، هشدار غیر ۲۴ رقم، جلوگیری از بارکد تکراری و تأیید جایگزینی/حذف
 * - کپی تلفن/آدرس/بارکد (data-cp) با fallback و پیام «کپی شد»
 * - پیگیری دستی و یادداشت (وضعیت + متن + زمان)، ستاره (★)، سابقه ویرایش‌ها (edits[id])
 * - گالری عکس (حداکثر ۸ عکس، فشرده‌سازی ۱۲۸۰ JPEG، ۹۰ روز، بزرگ‌نمایی)
 * - لینک مستقیم به پروفایل مشتری و لیست سفارش‌های دیگر او، اتصال به اعداد حسابداری و بایگانی/بازگردانی با تأیید
 */

import { esc, safeUrl, safeImageDataUrl, cleanText, uid, can } from '../core/security.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { faNumber, formatCodeFa, formatToman, parseAmount, displayJalali, toJalaliISO, toLatinDigits, validateIranPostBarcode } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import {
  SHIP_STATUSES,
  WORK_STATUSES,
  FOLLOWUP_STATUSES,
  ordersMetaRepo,
  checkManualBarcodeDuplicate,
  computeOrderDelayDays,
  validateOrderInput,
} from '../core/ordersEngine.js';
import { toCanonicalPhone, crmRepo } from '../core/crmEngine.js';
import { calculateCustomerTier, renderTierBadgeButton } from '../core/tiers.js';
import { RETURN_REASONS, accRepo, SupplierDelivery, SupplierDispatch, Money } from '../core/accountingEngine.js';
import { calculateOrderPaymentStatus } from '../core/paymentStatus.js';
import { getOrderPhotos, addOrderPhoto, deleteOrderPhoto, daysUntilPhotoExpiry } from '../services/photoStore.js';
import { copyToClipboard } from '../services/messaging.js';
import { contactActionsHtml } from '../ui/contactActions.js';
import { openPrintableQrLabelDialog } from '../services/qrSvg.js';
import { openCameraScannerModal } from '../services/cameraScanner.js';
import { attachJalaliPickers, attachTomanFormatter } from '../ui/jalaliPicker.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import { openDeliveryGalleryModal } from './supplierDeliveryModal.js';
import { syncLinkOrderBack } from './ordersLinkModal.js';
import { isOrderSellerApproved, getAmadastClient } from '../services/amadastApi.js';
import { renderAmadastStatusHtml, renderAmadastSendButtonHtml, executeSendOrderToAmadast } from '../ui/amadastUi.js';
import {
  deriveOrderLines,
  deriveDisplayLines,
  summarizeOrderProductTitle,
  formatOrderColorSizeSummary,
  computeOrderShipmentCoverage,
  isPackerRoleState,
  maskSensitiveTextForPacker,
  isSensitiveHistoryFieldForPacker,
} from '../core/orderLines.js';
import {
  openAssignBarcodeToLinesModal,
  commitParcelAttachment,
  commitDetachParcelOrLine,
  renderOrderPackagesSectionHtml,
} from './parcelAssignModal.js';
import {
  resolveOrderCarrierId,
  getCarrierById,
  extractTrackingCodeFromUrl,
  guessCarrierByCode,
} from '../core/carriers.js';
import {
  buildCarrierOptionsHtml,
  renderTrackingButtonHtml,
  renderCarrierBadgeHtml,
} from '../ui/carrierUi.js';

function openConfirmSubDialog(title, message, onConfirm) {
  const dlg = document.createElement('dialog');
  dlg.className = 'app-dialog';
  dlg.innerHTML = `
    <div class="dialog-header">
      <h2>${esc(title)}</h2>
      <button type="button" class="icon-btn" data-sub-no aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body stack">
      <p class="small">${esc(message)}</p>
      <div class="toolbar justify-end">
        <button type="button" class="btn btn-sm" data-sub-no>انصراف</button>
        <button type="button" class="btn btn-sm btn-danger" data-sub-yes>تأیید</button>
      </div>
    </div>
  `;
  const closeSub = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.querySelectorAll('[data-sub-no]').forEach((b) => b.addEventListener('click', closeSub));
  dlg.querySelector('[data-sub-yes]')?.addEventListener('click', () => {
    closeSub();
    onConfirm();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
}

export function calculateRefundLimit(order, orderMeta = {}) {
  const gross = Math.max(0, Math.round(Number(order?.amountToman ?? order?.amount ?? 0) || 0));
  const discount = Math.max(0, Math.min(gross, Math.round(Number(order?.discountAmount || 0) || 0)));
  const maxCustomerRefund = Math.max(0, gross - discount);
  const recordedReturns = Array.isArray(order?.returns)
    ? order.returns.reduce((sum, item) => sum + Math.max(0, Math.round(Number(item?.refundAmount) || 0)), 0)
    : 0;
  const legacyRefund = Math.max(0, Math.round(Number(orderMeta?.returnAmount) || 0));
  const totalRefunded = Math.min(maxCustomerRefund, Math.max(recordedReturns, legacyRefund));
  return {
    maxCustomerRefund,
    totalRefunded,
    remainingRefundable: Math.max(0, maxCustomerRefund - totalRefunded),
    isCancelled: Boolean(orderMeta?.cancelled || order?.status === 'cancelled' || order?.status === 'canceled'),
  };
}

export function canPersistOrderReturn(role, order) {
  if (isPackerRoleState(role)) return false;
  const canSyncOrderEdit =
    can(role, 'orders.edit') ||
    can(role, 'packing.update') ||
    can(role, 'w.pack');
  if (!canSyncOrderEdit) return false;

  const roleName = String(role?.role || '').trim().toLowerCase();
  const isSeller = ['staff', 'operator', 'seller'].includes(roleName);
  if (!isSeller) return true;

  const lockedSellerStages = new Set([
    'awaiting_accounting_review',
    'ready_to_pack',
    'shipped_awaiting_close',
    'closed',
  ]);
  return !lockedSellerStages.has(String(order?.workflow?.stage || '').trim());
}

export function openOrderDetailModalUnified(ctx, orderId, { onEdit, onMessage } = {}) {
  const state = ctx.store.getState();
  const rawOrder = state.orders.find((o) => o.id === orderId);
  if (!rawOrder) return;

  ordersMetaRepo.ensureOrderCodes(state.orders);
  const o = ordersMetaRepo.enrichOrder(rawOrder);
  const role = ctx.store.getRoleState();

  const canEdit = can(role, 'o.edit') || can(role, 'orders.edit');
  const canCreateOrder = can(role, 'orders.create');
  const canFlag = can(role, 'o.flag');
  const canNote = can(role, 'o.note');
  const canPay = can(role, 'o.pay');
  const canImg = can(role, 'o.img');
  const canArchive = can(role, 'o.listdel');
  const canBarcode = can(role, 'p.barcode');
  const canClearBarcode = can(role, 'p.clear');
  const canSms = can(role, 'o.sms') || can(role, 'orders.message');
  const isPacker = isPackerRoleState(role);
  const canAcc = !isPacker && can(role, 'accounting.view');
  const canCustomerProfile = !isPacker && can(role, 'customers.view');
  const canPrintQr = !isPacker && can(role, 'o.print') && String(o.address || '').trim() !== '***';
  const canViewSupDocs = !isPacker && (can(role, 'acc.supplier') || can(role, 'w.pack') || can(role, 'packing.update'));

  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const orderLines = deriveOrderLines(rawOrder);
  const displayLines = deriveDisplayLines(rawOrder);
  const shipmentCoverage = computeOrderShipmentCoverage(rawOrder);
  const crmOm = isPacker ? {} : (crmRepo.getData().om?.[o.id] || {});
  const accSnap = isPacker ? {} : accRepo.getData();
  const orderFinRec = isPacker ? null : (accSnap.orderFin?.[o.id] || null);
  const activeDeliveries = isPacker ? [] : (accSnap.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
  const lineDeliveryStates = isPacker ? [] : SupplierDelivery.computeOrderLinesDeliveryState(rawOrder, orderFinRec || {}, activeDeliveries, crmOm);
  const activeOrderDispatches = isPacker ? [] : (accSnap.supplierDispatches || []).filter(
    (d) => d && !d.deletedAt && d.status !== 'cancelled' && Array.isArray(d.orderIds) && d.orderIds.includes(o.id)
  );
  const payStatus = calculateOrderPaymentStatus(rawOrder, crmOm, orderFinRec, {
    platformConfigs: accSnap.platformConfigs || null,
    settings: accSnap.settings || null,
  });
  const edits = ordersMetaRepo.getEdits(o.id).map((ed) => (
    isPacker ? { ...ed, summary: maskSensitiveTextForPacker(ed?.summary || '') } : ed
  ));
  const fieldHistory = (Array.isArray(rawOrder.history) ? rawOrder.history : [])
    .filter((h) => !isPacker || !isSensitiveHistoryFieldForPacker(h?.field))
    .map((h) => (
      isPacker
        ? { ...h, from: maskSensitiveTextForPacker(h?.from || ''), to: maskSensitiveTextForPacker(h?.to || '') }
        : h
    ));
  const returnsList = (Array.isArray(rawOrder.returns) ? rawOrder.returns : []).map((r) => (
    isPacker && r ? { ...r, note: maskSensitiveTextForPacker(r.note || '') } : r
  ));
  const refundLimit = calculateRefundLimit(o, crmOm);
  const totalRefunded = refundLimit.totalRefunded;
  const canReturn = canPersistOrderReturn(role, o);

  // سفارش‌های دیگر همین مشتری (بر اساس customerId؛ شماره فقط برای سفارش قدیمی تک‌مالک)
  let phoneOwnerCnt = 0;
  if (!o.customerId && o.canonicalPhone) {
    for (const c of state.customers || []) {
      if (c && !c.archived && toCanonicalPhone(c.phone) === o.canonicalPhone) phoneOwnerCnt += 1;
    }
  }
  const singleOwnerPhone = !o.customerId && Boolean(o.canonicalPhone) && phoneOwnerCnt <= 1;
  const sameCustomerOrder = (x) => {
    if (!x) return false;
    if (o.customerId) return String(x.customerId || '') === String(o.customerId);
    if (x.customerId) return false;
    return singleOwnerPhone && toCanonicalPhone(x.phone) === o.canonicalPhone;
  };
  const otherOrders = o.customerId || singleOwnerPhone
    ? state.orders
        .filter((x) => x.id !== o.id && sameCustomerOrder(x))
        .map((x) => ordersMetaRepo.enrichOrder(x))
        .slice(0, 6)
    : [];

  const custOrders = o.customerId || singleOwnerPhone
    ? state.orders.filter((x) => !x.archived && sameCustomerOrder(x))
    : [rawOrder];
  const tierInfo = calculateCustomerTier(custOrders, { omMap: crmRepo.getData().om || {} });
  const barcodeVal = String(o.parcel?.barcode || o.barcode || '').trim();

  openDialog({
    title: `سفارش #${formatCodeFa(o.oc || o.code)} · ${o.customerName}`,
    html: `
      <div class="stack">
        <div class="toolbar justify-between">
          <div class="toolbar">
            <span class="pill pill-${esc(shipMeta.tone)}">${esc(shipMeta.label)}</span>
            <span class="pill pill-${esc(payStatus.tone)}">${esc(payStatus.label)}</span>
            ${renderTierBadgeButton(tierInfo, { compact: true, customerName: o.customerName })}
            ${o.cc ? `<span class="pill pill-gold">مشتری #${formatCodeFa(o.cc)}</span>` : ''}
            ${o.rt === 'x' ? '<span class="pill pill-bad">🔄 نیاز به تعویض</span>' : ''}
            ${o.archived ? '<span class="pill pill-muted">🗄️ بایگانی‌شده</span>' : ''}
          </div>
          <div class="toolbar">
            ${
              canFlag
                ? `<button type="button" class="btn btn-sm ${o.flagged ? 'btn-gold' : ''}" id="od-flag" aria-label="ستاره‌دار">${o.flagged ? '★ نشان‌شده' : '☆ ستاره'}</button>`
                : ''
            }
            ${
              canPay
                ? `<button type="button" class="btn btn-sm ${o.rt === 'x' ? 'btn-danger' : ''}" data-wx="${esc(o.id)}">${o.rt === 'x' ? 'لغو تعویض' : '🔄 تعویض'}</button>`
                : ''
            }
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="od-ws">وضعیت کاری سفارش</label>
            <select class="select" id="od-ws" data-ws="${esc(o.id)}" ${canEdit ? '' : 'disabled'}>
              ${Object.values(WORK_STATUSES)
                .map((w) => `<option value="${esc(w.key)}" ${o.ws === w.key ? 'selected' : ''}>${esc(w.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>اطلاعات ثبت</label>
            <div class="small muted">${displayJalali(o.date)} · فروشنده: ${esc(o.seller)} · منبع: ${esc(o.src === 'link' ? 'لینک مشتری' : 'دستی/اکسل')}</div>
          </div>
        </div>

        ${
          o.match_reason || o.tags.length
            ? `<div class="toolbar">
                ${o.match_reason ? `<span class="pill pill-info">تطبیق: ${esc(o.match_reason)}</span>` : ''}
                ${o.tags.map((t) => `<span class="pill pill-warn">${esc(t)}</span>`).join('')}
              </div>`
            : ''
        }

        ${
          !isPacker && (o.amadast || isOrderSellerApproved(o))
            ? `<div class="amadast-detail-slot" id="od-amadast-slot">
                <div id="od-amadast-status">${renderAmadastStatusHtml(o.amadast)}</div>
                <div class="toolbar mt-2" id="od-amadast-actions"></div>
              </div>`
            : ''
        }

        ${isPacker ? '' : `<div class="pay-summary-banner ${payStatus.hasRemaining ? 'pay-summary-warn' : payStatus.cancelled ? 'pay-summary-bad' : 'pay-summary-ok'}">
          <div class="toolbar justify-between">
            <strong>💳 وضعیت پرداخت، بیعانه و تسویه</strong>
            <span class="pill pill-${esc(payStatus.tone)}">${esc(payStatus.label)}</span>
          </div>
          <div class="pay-summary-grid">
            <div class="pay-summary-cell">
              <span class="small muted">مبلغ کل سفارش</span>
              <strong>${formatToman(payStatus.gross)}</strong>
            </div>
            <div class="pay-summary-cell">
              <span class="small muted">بیعانه / پرداختی</span>
              <strong>${formatToman(payStatus.deposit > 0 ? payStatus.deposit : payStatus.paid)}</strong>
            </div>
            <div class="pay-summary-cell">
              <span class="small muted">${payStatus.isPlatform ? 'مانده مشتری' : 'مانده قابل پرداخت'}</span>
              <strong class="${payStatus.hasRemaining ? 'text-bad' : 'text-ok'}">${formatToman(payStatus.remaining)}</strong>
            </div>
            <div class="pay-summary-cell">
              <span class="small muted">${payStatus.isPlatform ? `🏦 طلب از ${esc(payStatus.platformLabel)}` : 'روش پرداخت'}</span>
              <strong>${
                payStatus.isPlatform
                  ? `${formatToman(payStatus.platformReceivable)}${payStatus.platformFee > 0 ? ` (کارمزد ${formatToman(payStatus.platformFee)})` : ''}`
                  : esc(PAYMENT_METHODS[o.paymentMethod] || o.paymentMethod || '—')
              }</strong>
            </div>
          </div>
          ${(() => {
            const insts = Array.isArray(orderFinRec?.installments) ? orderFinRec.installments : [];
            const showPlanBtn =
              (canPay || canAcc) && (payStatus.hasRemaining || payStatus.depositOnly || insts.length > 0);
            if (!showPlanBtn && insts.length === 0) return '';
            const totalInstPaid = insts.reduce((s, it) => s + (Number(it.paidAmount) || 0), 0);
            const openInstCount = insts.filter((it) => it.status !== 'paid' && (Number(it.amount) || 0) > (Number(it.paidAmount) || 0)).length;
            return `
              <div class="od-inst-box stack gap-xs">
                <div class="toolbar justify-between">
                  <span class="small fw-bold">
                    📅 اقساط و سررسید بیعانه
                    ${insts.length ? `(${faNumber(insts.length)} قسط · ${faNumber(openInstCount)} باز · دریافتی اقساط: ${formatToman(totalInstPaid)})` : ''}
                  </span>
                  ${
                    showPlanBtn
                      ? '<button type="button" class="btn btn-sm btn-gold" id="od-installments-btn">📅 برنامه اقساط</button>'
                      : ''
                  }
                </div>
                ${
                  insts.length
                    ? `<div class="stack gap-xs">
                        ${insts
                          .slice(0, 6)
                          .map((inst, idx) => {
                            const amt = Number(inst.amount) || 0;
                            const paidAmt = Number(inst.paidAmount) || 0;
                            const remAmt = Math.max(0, amt - paidAmt);
                            const isPaid = inst.status === 'paid' || remAmt <= 0;
                            return `
                              <div class="od-inst-row small">
                                <span>
                                  <strong>قسط ${faNumber(idx + 1)}</strong> · سررسید ${displayJalali(inst.dueDate)} · مبلغ ${formatToman(amt)}
                                  ${paidAmt > 0 && !isPaid ? `<span class="muted">(پرداخت‌شده: ${formatToman(paidAmt)} · مانده: ${formatToman(remAmt)})</span>` : ''}
                                </span>
                                <div class="toolbar gap-xs">
                                  <span class="pill pill-${isPaid ? 'ok' : paidAmt > 0 ? 'info' : 'warn'}">${isPaid ? '✓ تسویه' : paidAmt > 0 ? 'جزئی' : 'در انتظار'}</span>
                                  ${!isPaid && (canPay || canAcc) ? `<button type="button" class="btn btn-xs btn-primary" data-od-pay-inst="${esc(inst.id)}">💳 دریافت</button>` : ''}
                                </div>
                              </div>
                            `;
                          })
                          .join('')}
                      </div>`
                    : ''
                }
              </div>
            `;
          })()}
        </div>`}

        <!-- نمایش یک‌باره و واضح کد رهگیری و شرکت ارسال بدون بیرون‌زدگی -->
        ${(() => {
          if (!barcodeVal) return '';
          const customCarriers = ctx.store.getState()?.settings?.carriers || [];
          const orderCarrierId = resolveOrderCarrierId(o);
          return `<div class="od-barcode-box">
                <div class="toolbar justify-between">
                  <div class="toolbar gap-xs">
                    <strong>📮 کد رهگیری مرسوله</strong>
                    ${renderCarrierBadgeHtml(orderCarrierId, customCarriers)}
                  </div>
                  ${
                    o.delay !== null && o.delay !== undefined
                      ? `<span class="pill ${o.delay > 7 ? 'pill-warn' : 'pill-ok'}">${faNumber(o.delay)} روز تا ارسال</span>`
                      : ''
                  }
                </div>
                <div class="od-barcode-code mono ltr">${esc(barcodeVal)}</div>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm btn-primary" data-cp="${esc(barcodeVal)}" data-cp-lbl="بارکد">📋 کپی کد رهگیری</button>
                  ${renderTrackingButtonHtml(orderCarrierId, barcodeVal, customCarriers)}
                  ${!isPacker && canSms && String(o.displayPhone || o.phone || '').trim() !== '***' ? '<button type="button" class="btn btn-sm btn-gold" id="od-send-barcode">💬 ارسال بارکد</button>' : ''}
                  ${canClearBarcode ? '<button type="button" class="btn btn-sm btn-danger" id="od-clear-barcode">حذف بارکد</button>' : ''}
                </div>
              </div>`;
        })()}
        ${renderOrderPackagesSectionHtml(rawOrder, {
          canClearBarcode,
          customCarriers: ctx.store.getState()?.settings?.carriers || [],
        })}

        ${(() => {
          const rawPhone = String(o.displayPhone || o.phone || '').trim();
          const phoneMasked = isPacker || rawPhone === '***';
          const addrMasked = isPacker || String(o.address || '').trim() === '***';
          const postalMasked = isPacker || String(o.postal_code || '').trim() === '***' || addrMasked;
          return `
        <div class="order-meta">
          ${phoneMasked ? '' : `<span><strong>موبایل:</strong> <span class="ltr mono">${esc(rawPhone || '—')}</span></span>`}
          <span><strong>شهر:</strong> ${esc(o.city || 'نامشخص')}</span>
          <span><strong>محصول:</strong> ${esc(summarizeOrderProductTitle(displayLines) || o.product)}</span>
          <span><strong>رنگ / سایز:</strong> ${esc(formatOrderColorSizeSummary(rawOrder, orderFinRec, { display: true }))}</span>
          ${isPacker ? '' : `<span><strong>تأمین‌کننده:</strong> ${esc((orderLines.length > 1 ? [...new Set(orderLines.map((l) => l.supplier).filter(Boolean))] : (o.sups || [o.supplier]).filter(Boolean)).join(' + ') || '—')}</span>`}
          ${postalMasked ? '' : `<span><strong>کدپستی:</strong> <span class="ltr mono">${esc(o.postal_code || 'ثبت نشده')}</span></span>`}
        </div>
        ${displayLines.length > 1
          ? `<div class="panel pad-sm stack gap-xs small">
               <strong class="small">📦 اقلام سفارش (${faNumber(displayLines.length)})</strong>
               ${displayLines.map((ln) => {
                 const cs = [ln.color || '', ln.size ? `سایز ${faNumber(ln.size)}` : ''].filter(Boolean).join(' / ');
                 return `<div class="toolbar justify-between gap-xs">
                   <span>${esc(ln.name)}${cs ? ` <span class="muted">(${esc(cs)})</span>` : ''} × ${faNumber(ln.qty)}</span>
                   ${!isPacker && ln.supplier ? `<span class="pill pill-muted">${esc(ln.supplier)}</span>` : ''}
                 </div>`;
               }).join('')}
             </div>`
          : ''}

        ${
          addrMasked
            ? ''
            : `<div class="field">
                <label>آدرس پستی</label>
                <div class="small">${esc(o.address || 'ثبت نشده')}</div>
              </div>`
        }`;
        })()}

        ${
          !isPacker && (lineDeliveryStates.length || activeOrderDispatches.length || orderFinRec?.supplierId || o.supplier)
            ? `<div class="panel pad-sm stack gap-xs">
                 <div class="toolbar justify-between">
                   <strong class="small">🏭 وضعیت تأمین و تحویل تأمین‌کننده</strong>
                   <div class="toolbar gap-xs">
                     ${
                       activeOrderDispatches.length
                         ? `<span class="badge">📨 لیست ارسال تأمین‌کننده (${esc(activeOrderDispatches[0].sentAt || 'ثبت‌شده')} · ${esc(SupplierDispatch.DISPATCH_STATUS_LABELS[activeOrderDispatches[0].status] || activeOrderDispatches[0].status)})</span>`
                         : ''
                     }
                     ${
                       canAcc && (orderFinRec?.supplierId || o.supplier || lineDeliveryStates.some((x) => x.sourcing !== 'warehouse'))
                         ? '<button type="button" class="btn btn-sm" id="od-sup-charge-btn">⚠️ کسر از تأمین‌کننده</button>'
                         : ''
                     }
                   </div>
                 </div>
                 <div class="stack gap-xs">
                   ${lineDeliveryStates
                     .map((st) => {
                       const stateLbl = SupplierDelivery.DELIVERY_STATE_LABELS[st.deliveryState] || st.deliveryState;
                       const qtyLbl =
                         st.pendingQty > 0 && st.deliveredQty > 0
                           ? `تحویل ${faNumber(st.deliveredQty)} از ${faNumber(st.orderedQty)} (مانده ${faNumber(st.pendingQty)})`
                           : Number(st.orderedQty) > 0
                             ? `${faNumber(st.orderedQty)} عدد`
                             : '';
                       const delivBtns = canViewSupDocs && Array.isArray(st.deliveryIds) && st.deliveryIds.length
                         ? st.deliveryIds
                             .map((did, idx) => `<button type="button" class="btn btn-sm" data-od-open-deliv="${esc(did)}">📄 رسید تحویل${st.deliveryIds.length > 1 ? ` ${faNumber(idx + 1)}` : ''}</button>`)
                             .join('')
                         : '';
                       const canSupReturn =
                         canAcc &&
                         st.sourcing !== 'warehouse' &&
                         (st.deliveredQty || 0) > (st.returnedQty || 0) &&
                         st.deliveryState !== 'cancelled' &&
                         st.deliveryState !== 'returned_to_supplier';
                       const returnBtn = canSupReturn
                         ? `<button type="button" class="btn btn-sm" data-od-sup-return="${esc(st.lineId)}">↩️ برگشت به تأمین‌کننده</button>`
                         : '';
                       return `<div class="toolbar justify-between small">
                         <span>${st.sourcing === 'warehouse' ? '📦 انبار خودمان' : '🏭 تأمین‌کننده'}: <strong>${esc(st.name)}</strong>${qtyLbl ? ` (${qtyLbl})` : ''} — <span>${esc(stateLbl)}</span></span>
                         <span class="toolbar gap-xs">${delivBtns}${returnBtn}</span>
                       </div>`;
                     })
                     .join('')}
                 </div>
               </div>`
            : ''
        }

        ${isPacker || String(o.displayPhone || o.phone || '').trim() === '***' ? '' : `<div class="toolbar">
          ${contactActionsHtml({ phone: o.displayPhone || o.phone, name: o.customerName, canMessage: canSms, address: String(o.address || '').trim() === '***' ? '' : o.address, primaryCall: true })}
          ${canSms ? '<button type="button" class="btn btn-sm" id="od-msg-center">💬 پیام با قالب</button>' : ''}
        </div>`}

        <!-- بخش‌های فرعی تاشو (به‌طور پیش‌فرض بسته) -->
        <details class="panel pad-sm stack od-acc">
          <summary class="toolbar justify-between">
            <strong>📮 ثبت یا ویرایش بارکد و جزئیات مرسوله</strong>
          </summary>
          <div class="stack mt-2">
            ${
              o.parcel
                ? `<div class="order-meta">
                     <span><strong>گیرنده:</strong> ${esc(o.parcel.receiver || o.customerName)}</span>
                     <span><strong>شهر مقصد:</strong> ${esc(o.parcel.city || o.city || '—')}</span>
                     <span><strong>تاریخ ارسال:</strong> ${displayJalali(o.parcel.date)}</span>
                   </div>`
                : '<p class="small muted">هنوز مرسوله‌ای برای این سفارش ثبت نشده است.</p>'
            }
            ${(() => {
              if (!canBarcode) return '';
              const customCarriers = ctx.store.getState()?.settings?.carriers || [];
              const orderCarrierId = resolveOrderCarrierId(o);
              const activeCarrier = getCarrierById(orderCarrierId, customCarriers);
              return `<div class="form-grid-2">
                     <div class="field">
                       <label for="od-carrier">شرکت ارسال</label>
                       <select class="select" id="od-carrier">
                         ${buildCarrierOptionsHtml(orderCarrierId, customCarriers)}
                       </select>
                     </div>
                     <div class="field">
                       <label for="od-ship-date">تاریخ ارسال (شمسی)</label>
                       <div class="toolbar">
                         <input class="input ltr flex-1" id="od-ship-date" value="${esc(o.parcel?.date || toJalaliISO())}" />
                         <button type="button" class="btn btn-sm" data-jalali-trigger="od-ship-date" aria-label="انتخاب تاریخ">📅 تقویم</button>
                       </div>
                     </div>
                   </div>
                   <div class="field">
                     <label for="od-barcode">کد رهگیری / بارکد مرسوله</label>
                     <div class="toolbar">
                       <input class="input ltr mono flex-1" id="od-barcode" maxlength="40" placeholder="${esc(activeCarrier.codeHint || 'کد رهگیری مرسوله')}" value="${esc(barcodeVal)}" />
                       <button type="button" class="btn btn-sm" id="od-scan-barcode" title="اسکن با دوربین">📷 اسکن</button>
                     </div>
                     <div class="small muted" id="od-carrier-hint">${esc(activeCarrier.codeHint || '')}</div>
                   </div>
                   <div class="toolbar justify-end">
                     <button type="button" class="btn btn-primary btn-sm" id="od-save-barcode">💾 ذخیره بارکد و ارسال‌شده</button>
                   </div>`;
            })()}
          </div>
        </details>

        <details class="panel pad-sm stack od-acc">
          <summary class="toolbar justify-between">
            <strong>📝 پیگیری دستی و یادداشت${o.manualNote?.t || o.notes ? ' (ثبت‌شده)' : ''}</strong>
            ${
              o.manualNote?.u
                ? `<span class="small muted">${esc(new Date(o.manualNote.u).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>`
                : ''
            }
          </summary>
          <div class="stack mt-2">
            <div class="form-grid-2">
              <div class="field">
                <label for="od-fup-status">وضعیت پیگیری</label>
                <select class="select" id="od-fup-status" ${canNote ? '' : 'disabled'}>
                  ${Object.entries(FOLLOWUP_STATUSES)
                    .map(([k, m]) => `<option value="${esc(k)}" ${(o.manualNote?.s || '') === k ? 'selected' : ''}>${esc(m.label)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="od-fup-text">متن یادداشت پیگیری</label>
                <input class="input" id="od-fup-text" value="${esc(isPacker ? maskSensitiveTextForPacker(o.manualNote?.t || o.notes || '') : (o.manualNote?.t || o.notes || ''))}" ${canNote ? '' : 'disabled'} />
              </div>
            </div>
            ${canNote ? '<div class="toolbar justify-end"><button type="button" class="btn btn-sm btn-primary" id="od-save-note">ذخیره یادداشت</button></div>' : ''}
          </div>
        </details>

        <details class="panel pad-sm od-acc">
          <summary class="toolbar justify-between">
            <strong>📷 گالری عکس‌های سفارش (حداکثر ۸ عکس)</strong>
          </summary>
          <div class="stack mt-2">
            ${
              canImg
                ? `<div class="toolbar justify-end"><label class="btn btn-sm">＋ افزودن عکس<input type="file" id="od-photo-input" accept="image/jpeg,image/png,image/webp" hidden /></label></div>`
                : ''
            }
            <div id="od-photos-area"><div class="muted small inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بارگذاری عکس‌ها...' })}</div></div>
          </div>
        </details>

        ${
          otherOrders.length
            ? `<details class="panel pad-sm stack od-acc">
                 <summary><strong class="small">🛍️ سفارش‌های دیگر این مشتری (${faNumber(otherOrders.length)})</strong></summary>
                 <div class="toolbar mt-2">
                   ${otherOrders
                     .map(
                       (ot) => `<button type="button" class="chip" data-od-jump="${esc(ot.id)}">#${formatCodeFa(ot.oc || ot.code)} · ${esc(ot.product)} (${displayJalali(ot.date)})</button>`
                     )
                     .join('')}
                 </div>
               </details>`
            : ''
        }

        <details class="panel pad-sm stack od-acc">
          <summary class="toolbar justify-between">
            <strong class="small">↩️ مرجوعی کامل / جزئی (${faNumber(returnsList.length)} ثبت · جمع بازپرداخت: ${formatToman(totalRefunded)})</strong>
          </summary>
          ${
            returnsList.length
              ? `<div class="stack mt-2">
                  ${returnsList
                    .map(
                      (ret) => `
                    <div class="order-card">
                      <div class="order-card-top">
                        <span class="pill ${ret.type === 'full' ? 'pill-bad' : 'pill-warn'}">${ret.type === 'full' ? 'مرجوعی کامل' : 'مرجوعی جزئی'}</span>
                        <span class="small muted">${displayJalali(ret.date)} · ${esc(ret.by || 'کاربر')}</span>
                      </div>
                      <div class="small mt-1">
                        <strong>دلیل:</strong> ${esc(ret.reason)} · <strong>بازپرداخت:</strong> ${formatToman(ret.refundAmount || 0)}
                        ${ret.restocked ? '<span class="pill pill-ok">بازگشت به انبار ✔</span>' : ''}
                      </div>
                      ${ret.note ? `<div class="small muted">${esc(ret.note)}</div>` : ''}
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="small muted mt-1">تاکنون مرجوعی برای این سفارش ثبت نشده است.</p>'
          }
          ${
            canReturn
              ? refundLimit.isCancelled
                ? '<p class="small muted mt-2">سفارش لغو شده است و امکان ثبت مرجوعی جدید ندارد.</p>'
                : refundLimit.remainingRefundable <= 0
                  ? '<p class="small muted mt-2">سقف بازپرداخت این سفارش قبلاً استفاده شده است.</p>'
                  : `<form id="od-return-form" class="stack mt-2">
                  <div class="form-grid-2">
                    <div class="field">
                      <label for="od-ret-type">نوع مرجوعی</label>
                      <select class="select" id="od-ret-type">
                        <option value="full">مرجوعی کامل (کل مبلغ سفارش)</option>
                        <option value="partial">مرجوعی جزئی (بخشی از مبلغ / یک قلم)</option>
                      </select>
                    </div>
                    <div class="field">
                      <label for="od-ret-reason">دلیل مرجوعی *</label>
                      <select class="select" id="od-ret-reason">
                        ${RETURN_REASONS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
                      </select>
                    </div>
                    <div class="field">
                      <label for="od-ret-refund">مبلغ بازپرداخت به مشتری (تومان)</label>
                      <input class="input ltr" id="od-ret-refund" data-toman-input inputmode="numeric" value="${esc(refundLimit.remainingRefundable)}" />
                    </div>
                    <div class="field">
                      <label for="od-ret-note">توضیحات تکمیلی (اختیاری)</label>
                      <input class="input" id="od-ret-note" placeholder="مثلاً برگشت کفش سایز ۴۲ و واریز به کارت مشتری" />
                    </div>
                    ${
                      orderLines.length > 1
                        ? `<div class="field">
                             <label for="od-ret-line">خط محصول مرجوعی</label>
                             <select class="select" id="od-ret-line">
                               <option value="">همه‌ی خطوط / کل سفارش</option>
                               ${orderLines.map((ln) => `<option value="${esc(ln.lineId)}">${esc(ln.name)}${ln.qty > 1 ? ` ×${faNumber(ln.qty)}` : ''}</option>`).join('')}
                             </select>
                           </div>`
                        : ''
                    }
                  </div>
                  <div class="toolbar justify-between">
                    <label class="small"><input type="checkbox" id="od-ret-restock" checked /> 📦 بازگرداندن ۱ عدد کالا به موجودی انبار (Restock)</label>
                    <button type="submit" class="btn btn-sm btn-danger">↩️ ثبت مرجوعی</button>
                  </div>
                </form>`
              : ''
          }
        </details>

        ${
          fieldHistory.length || edits.length
            ? `<details class="panel pad-sm stack od-acc">
                 <summary><strong class="small">📜 سابقه این سفارش (${faNumber(fieldHistory.length + edits.length)} رویداد)</strong></summary>
                 <div class="timeline-list mt-2">
                   ${fieldHistory
                     .slice(0, 20)
                     .map(
                       (h) => `<div class="timeline-item">
                         <div class="timeline-meta">
                           <span>${displayJalali(h.date || '')} · ${esc(new Date(h.at || Date.now()).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }))}</span>
                           <strong>${esc(h.by || 'کاربر')}</strong>
                         </div>
                         <div class="small"><strong>${esc(h.field)}:</strong> <span class="muted">${esc(h.from || '—')}</span> ← <span>${esc(h.to || '—')}</span></div>
                       </div>`
                     )
                     .join('')}
                   ${edits
                     .slice(0, 10)
                     .map(
                       (ed) => `<div class="timeline-item">
                         <div class="timeline-meta">
                           <span>${esc(new Date(ed.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                           <strong>${esc(ed.by)}</strong>
                         </div>
                         <div class="small muted">${esc(ed.summary)}</div>
                       </div>`
                     )
                     .join('')}
                 </div>
               </details>`
            : ''
        }

        <!-- دکمه‌های پایانی -->
        <div class="toolbar">
          <button type="button" class="btn btn-sm btn-primary" id="od-workflow-btn">📋 پرونده گردش‌کار</button>
          ${canCustomerProfile ? '<button type="button" class="btn btn-sm btn-gold" id="od-customer-profile">👤 پروفایل مشتری</button>' : ''}
          ${canPrintQr ? '<button type="button" class="btn btn-sm" id="od-qr-label">🖨️ برچسب QR</button>' : ''}
          ${canAcc && !isPacker ? '<button type="button" class="btn btn-sm btn-primary" id="od-acc-edit">🧮 حسابداری</button>' : ''}
          ${canCreateOrder && !isPacker ? '<button type="button" class="btn btn-sm btn-gold" id="od-repeat-order">＋ ثبت سفارش دیگر برای همین مشتری</button>' : ''}
          ${canEdit && !isPacker ? '<button type="button" class="btn btn-sm" id="od-edit">✏️ ویرایش کامل</button>' : ''}
          ${
            canArchive
              ? `<button type="button" class="btn btn-sm btn-danger" id="od-archive">${o.archived ? '↩ بازگردانی از بایگانی' : '🗄️ بایگانی سفارش'}</button>`
              : ''
          }
        </div>
      </div>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);

      body.querySelector('#od-workflow-btn')?.addEventListener('click', () => {
        import('./packingWorkflowModal.js')
          .then(({ openOrderWorkflowModal }) => openOrderWorkflowModal(ctx, o.id))
          .catch(() => showToast('بارگذاری پرونده گردش‌کار ناموفق بود.', 'bad'));
      });

      const amSlot = body.querySelector('#od-amadast-slot');
      if (amSlot && !o.amadast?.id && isOrderSellerApproved(o)) {
        const amAct = body.querySelector('#od-amadast-actions');
        const amStatus = body.querySelector('#od-amadast-status');
        const client = getAmadastClient(ctx.store);
        client.getStatus().then((st) => {
          if (!amSlot.isConnected || !amAct) return;
          if (!st?.ok || !st.configured) return;
          const curOrder = (ctx.store.getState().orders || []).find((x) => x && x.id === o.id) || o;
          amAct.innerHTML = renderAmadastSendButtonHtml(curOrder, true, { btnClass: 'btn btn-sm btn-gold', attr: 'data-od-amadast-send' });
          amAct.querySelector('[data-od-amadast-send]')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
              const res = await executeSendOrderToAmadast(ctx, o.id, { client });
              if (amStatus && res.amadast) {
                amStatus.innerHTML = renderAmadastStatusHtml(res.amadast);
              }
              if (res.amadast?.id && amAct) {
                amAct.innerHTML = '';
              }
            } finally {
              if (btn.isConnected) btn.disabled = false;
            }
          });
        }).catch(() => {});
      }

      // کپی با fallback و پیام «کپی شد»
      body.querySelectorAll('[data-cp]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const val = btn.dataset.cp;
          if (!val) {
            showToast('مقداری برای کپی ثبت نشده است.', 'warn');
            return;
          }
          const ok = await copyToClipboard(val);
          showToast(ok ? `${btn.dataset.cpLbl || 'متن'} کپی شد.` : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
        });
      });

      // تغییر وضعیت کاری (data-ws) — جلوگیری از دورزدن گردش‌کار یا لغو بی‌صدای سفارش
      const applyWorkStatusChange = (nextWs) => {
        const isAdminRole = ctx.store.getRoleState?.()?.isAdmin === true || ctx.store.getRoleState?.()?.role === 'admin';
        if (!isAdminRole && (nextWs === 'sent' || nextWs === 'cancelled')) {
          showToast('برای ارسال یا لغو سفارش باید از دکمه «پرونده گردش‌کار» اقدام کنید.', 'warn');
          const sel = body.querySelector('#od-ws');
          if (sel) sel.value = o.ws || 'review';
          return;
        }
        ordersMetaRepo.setOm(o.id, { ws: nextWs });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, `تغییر وضعیت کاری به ${WORK_STATUSES[nextWs]?.label || nextWs}`);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) {
            if (nextWs === 'cancelled') t.status = 'cancelled';
            else if (nextWs === 'sent') t.status = 'shipped';
            else if (nextWs === 'transit' || nextWs === 'partial') t.status = 'packing';
            else t.status = 'pending';
            t.updatedAt = Date.now();
            syncLinkOrderBack(s, t);
          }
        }, `تغییر وضعیت کاری سفارش #${o.oc || o.code}`);
        if (nextWs === 'cancelled' || o.ws === 'cancelled') {
          try {
            const statusOrder = ctx.store.getState().orders.find((item) => item.id === o.id) || rawOrder;
            if (!accRepo.isPeriodClosed(statusOrder.date || o.date)) {
              accRepo.rebuildCashTxnsForOrder(o.id, {
                order: statusOrder,
                omMap: { [o.id]: ordersMetaRepo.getOm(o.id) },
                actor: ctx.store.getState().settings.operatorName || 'کاربر',
                restoreInstallments: o.ws === 'cancelled' && nextWs !== 'cancelled',
              });
            }
          } catch (err) {
            showToast(err?.message || 'همگام‌سازی تراکنش‌های صندوق سفارش ناموفق بود.', 'warn');
          }
        }
        showToast('وضعیت کاری ذخیره شد.', 'ok');
        if (nextWs === 'cancelled') {
          const curAcc = accRepo.getData();
          const curFin = curAcc.orderFin?.[o.id] || {};
          const hasSupplier = Boolean(curFin.supplierId || o.supplier || lineDeliveryStates.some((x) => x.sourcing !== 'warehouse'));
          if (canAcc && hasSupplier && !curFin.cancelChargePromptedAt && !accRepo.findDuplicateSupplierCharge({ orderId: o.id })) {
            try {
              if (!accRepo.isPeriodClosed(o.date)) {
                accRepo.saveOrderFin(o.id, o.date, { cancelChargePromptedAt: Date.now() }, { actor: ctx.store.getState().settings.operatorName || 'کاربر' });
              }
            } catch { /* ignore closed period */ }
            openConfirmSubDialog(
              'هزینه‌ای گردن تأمین‌کننده است؟',
              `سفارش #${o.oc || o.code} کنسل شد. آیا بابت کنسلی، هزینه ارسال یا جریمه، مبلغی از تأمین‌کننده کسر شود؟`,
              () => openOrderSupplierCharge('cancellation')
            );
          }
        }
      };

      body.querySelector('#od-ws')?.addEventListener('change', (e) => {
        const nextWs = e.target.value;
        if (nextWs === 'cancelled' && shipmentCoverage.shippedLines > 0) {
          e.target.value = o.ws || 'partial';
          openConfirmSubDialog(
            'هشدار لغو سفارش دارای کالای ارسال‌شده',
            `این سفارش دارای ${faNumber(shipmentCoverage.shippedLines)} محصول ارسال‌شده است. برای لغو امن بهتر است مرجوعی روی همان خط ثبت شود. آیا باز هم وضعیت را «کنسل شده» می‌کنید؟`,
            () => {
              e.target.value = 'cancelled';
              applyWorkStatusChange('cancelled');
            }
          );
          return;
        }
        applyWorkStatusChange(nextWs);
      });

      // دکمه تعویض (data-wx)
      body.querySelector('[data-wx]')?.addEventListener('click', () => {
        const nextRt = o.rt === 'x' ? '' : 'x';
        ordersMetaRepo.setOm(o.id, { rt: nextRt });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, nextRt === 'x' ? 'علامت‌گذاری نیاز به تعویض' : 'برداشتن علامت تعویض');
        showToast(nextRt === 'x' ? 'سفارش به حالت «نیاز به تعویض» درآمد.' : 'علامت تعویض برداشته شد.', 'ok');
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ستاره
      body.querySelector('#od-flag')?.addEventListener('click', () => {
        const next = ordersMetaRepo.toggleFlag(o.id, o.flagged);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) t.flagged = next;
        });
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ذخیره یادداشت پیگیری دستی
      body.querySelector('#od-save-note')?.addEventListener('click', () => {
        const sVal = body.querySelector('#od-fup-status')?.value || '';
        const tVal = body.querySelector('#od-fup-text')?.value || '';
        ordersMetaRepo.setNote(o.id, { s: sVal, t: tVal });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, `به‌روزرسانی یادداشت پیگیری (${FOLLOWUP_STATUSES[sVal]?.label || 'یادداشت'})`);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) {
            t.notes = cleanText(tVal, 400);
            t.updatedAt = Date.now();
          }
        });
        showToast('یادداشت پیگیری ذخیره شد.', 'ok');
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ثبت دستی بارکد با اعتبارسنجی زنده، تاریخ، شرکت ارسال، جلوگیری از تکرار و تأیید جایگزینی
      let odCarrierTouched = false;
      const odCarrierSel = body.querySelector('#od-carrier');
      const odBarcodeInp = body.querySelector('#od-barcode');
      const odCarrierHintEl = body.querySelector('#od-carrier-hint');
      const odSaveBarcodeBtn = body.querySelector('#od-save-barcode');
      const updateOdBarcodeLiveValidation = () => {
        const carrierId = odCarrierSel?.value || resolveOrderCarrierId(o);
        const carrier = getCarrierById(carrierId, ctx.store.getState()?.settings?.carriers);
        const rawVal = String(odBarcodeInp?.value || '').trim();
        if (odBarcodeInp && carrier?.codeHint) odBarcodeInp.placeholder = carrier.codeHint;
        if (odCarrierHintEl) odCarrierHintEl.classList.remove('ok-text', 'bad-text');
        if (!rawVal) {
          if (odSaveBarcodeBtn) odSaveBarcodeBtn.disabled = true;
          odBarcodeInp?.removeAttribute('aria-invalid');
          if (odCarrierHintEl) odCarrierHintEl.textContent = carrier?.codeHint || '';
          return;
        }
        if (carrierId === 'post') {
          const check = validateIranPostBarcode(rawVal);
          if (check.valid) {
            if (odSaveBarcodeBtn) odSaveBarcodeBtn.disabled = false;
            odBarcodeInp?.removeAttribute('aria-invalid');
            if (odCarrierHintEl) {
              odCarrierHintEl.textContent = '✅ کد رهگیری پست معتبر است (۲۴ رقم)';
              odCarrierHintEl.classList.add('ok-text');
            }
          } else {
            if (odSaveBarcodeBtn) odSaveBarcodeBtn.disabled = true;
            odBarcodeInp?.setAttribute('aria-invalid', 'true');
            if (odCarrierHintEl) {
              odCarrierHintEl.textContent = check.reason || 'کد رهگیری پست باید ۲۴ رقم معتبر باشد.';
              odCarrierHintEl.classList.add('bad-text');
            }
          }
          return;
        }
        if (odSaveBarcodeBtn) odSaveBarcodeBtn.disabled = false;
        odBarcodeInp?.removeAttribute('aria-invalid');
        if (odCarrierHintEl) odCarrierHintEl.textContent = carrier?.codeHint || '';
      };
      odCarrierSel?.addEventListener('change', () => {
        odCarrierTouched = true;
        updateOdBarcodeLiveValidation();
      });
      odBarcodeInp?.addEventListener('input', updateOdBarcodeLiveValidation);
      updateOdBarcodeLiveValidation();

      const commitManualBarcode = (bc, shipDate, carrierId = 'post') => {
        const lines = deriveOrderLines(rawOrder);
        const cov = computeOrderShipmentCoverage(rawOrder);
        const resolvedCarrier = cleanText(carrierId || 'post', 40) || 'post';
        if (lines.length > 1) {
          openAssignBarcodeToLinesModal(ctx, {
            barcode: bc,
            carrierId: resolvedCarrier,
            orderId: o.id,
            prefillDate: shipDate,
            forceDialog: true,
            source: 'manual',
            onDone: () => openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage }),
          });
          return;
        }
        const onlyLineId = lines[0]?.lineId || `${o.id}_ln_1`;
        const afterAttach = (attRes) => {
          if (attRes?.undone) {
            openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
            return;
          }
          ctx.store.update((s) => {
            const t = s.orders.find((x) => x.id === o.id);
            if (t) syncLinkOrderBack(s, t);
          }, `همگام‌سازی لینک سفارش #${o.oc || o.code}`);
          openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
        };
        commitParcelAttachment(ctx, {
          orderId: o.id,
          barcode: bc,
          lineIds: cov.remainingLineIds.length ? cov.remainingLineIds : [onlyLineId],
          carrierId: resolvedCarrier,
          supplierId: lines[0]?.supplierId || o.supplierId || '',
          date: shipDate,
          source: 'manual',
          onDone: afterAttach,
        });
      };

      body.querySelectorAll('[data-od-detach-bc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const bc = btn.dataset.odDetachBc || '';
          const lid = btn.dataset.odDetachLine || '';
          openConfirmSubDialog(
            'جداسازی بارکد از محصول',
            `بارکد ${bc} از این محصول جدا می‌شود و وضعیت ارسال سفارش دوباره محاسبه می‌گردد. ادامه می‌دهید؟`,
            () => {
              commitDetachParcelOrLine(ctx, {
                orderId: o.id,
                barcode: bc,
                lineId: lid,
                onDone: () => openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage }),
              });
            }
          );
        });
      });

      body.querySelector('#od-scan-barcode')?.addEventListener('click', () => {
        openCameraScannerModal({
          title: `📷 اسکن کد رهگیری سفارش #${formatCodeFa(o.oc || o.code)}`,
          onDetected: (code) => {
            const cleaned = extractTrackingCodeFromUrl(code);
            if (odBarcodeInp) odBarcodeInp.value = cleaned;
            const suggested = guessCarrierByCode(cleaned);
            if (suggested && odCarrierSel && !odCarrierTouched) {
              odCarrierSel.value = suggested;
              const c = getCarrierById(suggested, ctx.store.getState()?.settings?.carriers);
              if (odCarrierHintEl) odCarrierHintEl.textContent = c?.codeHint ? `تشخیص خودکار: ${c.label} · ${c.codeHint}` : '';
            }
          },
        });
      });

      body.querySelector('#od-qr-label')?.addEventListener('click', () => {
        openPrintableQrLabelDialog(o, ctx.store.getState()?.settings?.carriers || []);
      });

      const retTypeSel = body.querySelector('#od-ret-type');
      const retRefundInp = body.querySelector('#od-ret-refund');
      const maxCustomerRefund = refundLimit.maxCustomerRefund;
      retTypeSel?.addEventListener('change', () => {
        if (retTypeSel.value === 'full' && retRefundInp) {
          retRefundInp.value = String(refundLimit.remainingRefundable);
        }
      });

      let returnSubmitting = false;
      body.querySelector('#od-return-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (returnSubmitting) return;
        const retType = retTypeSel?.value === 'partial' ? 'partial' : 'full';
        const reason = cleanText(body.querySelector('#od-ret-reason')?.value || RETURN_REASONS[0], 80);
        const rawRefund = String(retRefundInp?.value ?? '').trim();
        if (/^[-−]/.test(toLatinDigits(rawRefund))) {
          showToast('مبلغ بازپرداخت نمی‌تواند منفی باشد.', 'bad');
          retRefundInp?.focus();
          return;
        }
        const refundParsed = Money.parseToman(rawRefund || '0', { strictInt: true });
        if (!refundParsed.ok) {
          showToast(refundParsed.error || 'مبلغ بازپرداخت باید عدد صحیح تومان بدون اعشار باشد.', 'bad');
          retRefundInp?.focus();
          return;
        }
        const refundAmount = refundParsed.value;
        const latestOrder = ctx.store.getState().orders.find((item) => item.id === o.id) || rawOrder;
        const latestRefundLimit = calculateRefundLimit(latestOrder, crmRepo.getData().om?.[o.id] || {});
        if (latestRefundLimit.isCancelled) {
          showToast('برای سفارش لغوشده امکان ثبت مرجوعی وجود ندارد.', 'bad');
          return;
        }
        const note = cleanText(body.querySelector('#od-ret-note')?.value || '', 240);
        const restocked = Boolean(body.querySelector('#od-ret-restock')?.checked);
        const actor = ctx.store.getState().settings.operatorName || 'کاربر';
        const todayJ = toJalaliISO();

        if (refundAmount < 0 || refundAmount > latestRefundLimit.remainingRefundable) {
          showToast(
            `مبلغ بازپرداخت از مانده قابل بازپرداخت (${formatToman(latestRefundLimit.remainingRefundable)}) بیشتر است.`,
            'bad'
          );
          return;
        }
        returnSubmitting = true;
        const submitBtn = body.querySelector('#od-return-form button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        const selectedLineId = cleanText(body.querySelector('#od-ret-line')?.value || '', 80);
        const selectedLineObj = selectedLineId ? orderLines.find((ln) => ln.lineId === selectedLineId) : null;
        const returnRec = {
          id: uid('ret'),
          at: Date.now(),
          date: todayJ,
          by: actor,
          type: retType,
          reason,
          refundAmount,
          restocked,
          note,
          ...(selectedLineObj ? { lineId: selectedLineObj.lineId, lineName: selectedLineObj.name } : {}),
        };

        let cumRefund = 0;
        ctx.store.update((s) => {
          const target = s.orders.find((x) => x.id === o.id);
          if (!target) return;
          if (!Array.isArray(target.returns)) target.returns = [];
          target.returns.unshift(returnRec);
          cumRefund = target.returns.reduce((sum, r) => sum + (Number(r.refundAmount) || 0), 0);
          if (!Array.isArray(target.history)) target.history = [];
          target.history.unshift({
            at: returnRec.at,
            date: todayJ,
            by: actor,
            field: retType === 'full' ? 'ثبت مرجوعی کامل' : 'ثبت مرجوعی جزئی',
            from: formatToman(o.amountToman || 0),
            to: `${selectedLineObj ? `[${selectedLineObj.name}] ` : ''}${reason} · بازپرداخت ${formatToman(refundAmount)}${restocked ? ' · برگشت به انبار' : ''}`,
          });
          target.updatedAt = Date.now();
        }, `ثبت ${retType === 'full' ? 'مرجوعی کامل' : 'مرجوعی جزئی'} سفارش #${o.oc || o.code} (${reason})`);

        // همگام با متادیتای CRM (om) و حسابداری
        crmRepo.mutate((d) => {
          d.om[o.id] = {
            ...(d.om[o.id] || {}),
            type: 'return',
            returnAmount: Math.min(
              latestRefundLimit.maxCustomerRefund,
              Math.max(cumRefund, latestRefundLimit.totalRefunded + refundAmount)
            ),
            returnReason: reason,
          };
        });

        let accErrorMsg = '';
        let restockSucceeded = false;
        let adjRecorded = false;
        if (accRepo.isPeriodClosed(o.date)) {
          try {
            accRepo.recordOrderPeriodAdjustment({
              orderId: o.id,
              orderDate: o.date,
              reason: `مرجوعی (${retType === 'full' ? 'کامل' : 'جزئی'}): ${reason}`,
              deltaSales: 0,
              deltaCommission: 0,
              deltaBuy: 0,
              deltaShip: 0,
              deltaRefund: refundAmount,
              actor,
            });
            adjRecorded = true;
          } catch (err) {
            accErrorMsg = err?.message || 'خطا در ثبت سند تعدیل ماه بسته';
          }
        } else {
          try {
            accRepo.saveOrderFin(o.id, o.date, { returnReason: reason }, { actor });
          } catch (err) {
            accErrorMsg = err?.message || 'خطا در ثبت مرجوعی در حسابداری';
          }
          try {
            const orderAfterReturn = ctx.store.getState().orders.find((item) => item.id === o.id) || rawOrder;
            accRepo.rebuildCashTxnsForOrder(o.id, {
              order: orderAfterReturn,
              omMap: { [o.id]: crmRepo.getData().om?.[o.id] || {} },
              actor,
            });
          } catch (err) {
            accErrorMsg = accErrorMsg || err?.message || 'خطا در بازسازی تراکنش صندوق مرجوعی';
          }
        }

        if (restocked) {
          const linesToRestock = selectedLineObj
            ? [selectedLineObj]
            : orderLines.length > 0
              ? orderLines
              : [
                  {
                    name: o.product || 'محصول مرجوعی',
                    color: o.color || '',
                    size: String(o.size || ''),
                    qty: 1,
                    buyPrice: Number(o.accounting?.buyCost) || 0,
                  },
                ];
          try {
            for (const ln of linesToRestock) {
              const lnQty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
              const unitCost = Math.max(0, Math.round(Number(ln.buyPrice ?? ln.unitBuyPrice ?? (orderLines.length <= 1 ? o.accounting?.buyCost : 0)) || 0));
              accRepo.adjustInventory(
                {
                  name: ln.name || o.product || 'محصول مرجوعی',
                  color: ln.color || '',
                  size: String(ln.size || ''),
                  qtyDelta: lnQty,
                  unitCost,
                },
                actor
              );
            }
            restockSucceeded = true;
          } catch (err) {
            accErrorMsg = accErrorMsg || err?.message || 'خطا در برگشت کالا به انبار';
          }
        }

        ordersMetaRepo.recordEdit(o.id, actor, `ثبت مرجوعی (${retType === 'full' ? 'کامل' : 'جزئی'}): ${reason}`);
        if (accErrorMsg) {
          showToast(`مرجوعی ثبت شد، اما خطایی رخ داد: ${accErrorMsg}`, 'bad');
        } else if (restocked && restockSucceeded) {
          showToast(
            adjRecorded
              ? 'مرجوعی ثبت شد؛ تعدیل در ماه باز جاری و برگشت به انبار اعمال گردید ✔'
              : 'مرجوعی ثبت شد و در محاسبات سود و انبار اعمال گردید ✔',
            'ok'
          );
        } else {
          showToast(
            adjRecorded
              ? 'مرجوعی ثبت شد و سند تعدیل آن در ماه باز جاری ثبت گردید ✔'
              : 'مرجوعی ثبت شد و در محاسبات سود اعمال گردید ✔',
            'ok'
          );
        }
        const curAccAfterRet = accRepo.getData();
        const curFinAfterRet = curAccAfterRet.orderFin?.[o.id] || {};
        const hasSupplierAfterRet = Boolean(curFinAfterRet.supplierId || o.supplier || lineDeliveryStates.some((x) => x.sourcing !== 'warehouse'));
        if (canAcc && hasSupplierAfterRet && !curFinAfterRet.cancelChargePromptedAt && !accRepo.findDuplicateSupplierCharge({ orderId: o.id })) {
          if (!accRepo.isPeriodClosed(o.date)) {
            try {
              accRepo.saveOrderFin(o.id, o.date, { cancelChargePromptedAt: Date.now() }, { actor });
            } catch (err) {
              showToast(err?.message || 'خطا در ذخیره وضعیت اعلان تأمین‌کننده', 'warn');
            }
          }
          openConfirmSubDialog(
            'هزینه‌ای گردن تأمین‌کننده است؟',
            `مرجوعی سفارش #${o.oc || o.code} ثبت شد. آیا هزینه‌ی برگشت یا کسر از تأمین‌کننده هم ثبت شود؟`,
            () => openOrderSupplierCharge('return_fee')
          );
          return;
        }
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      body.querySelector('#od-save-barcode')?.addEventListener('click', () => {
        const rawBc = body.querySelector('#od-barcode')?.value.trim() || '';
        const rawDate = body.querySelector('#od-ship-date')?.value.trim() || toJalaliISO();
        const carrierId = body.querySelector('#od-carrier')?.value || resolveOrderCarrierId(o);
        const customCarriers = ctx.store.getState()?.settings?.carriers || [];
        if (!rawBc) {
          showToast('ابتدا شماره بارکد / کد رهگیری را وارد کنید.', 'warn');
          return;
        }
        if (carrierId === 'post') {
          const bcCheck = validateIranPostBarcode(rawBc);
          if (!bcCheck.valid) {
            showToast(bcCheck.reason || 'کد رهگیری پست معتبر نیست (۲۴ رقم).', 'bad');
            return;
          }
        }
        const dateCheck = validateOrderInput({
          date: rawDate,
          customerName: o.customerName,
          product: o.product,
          amount: o.amountToman,
        });
        if (!dateCheck.ok) {
          showToast(dateCheck.error, 'bad');
          return;
        }
        const dupCheck = checkManualBarcodeDuplicate(ctx.store.getState().orders, o.id, rawBc, {
          carrierId,
          carriers: customCarriers,
        });
        if (!dupCheck.ok) {
          showToast(dupCheck.error, 'bad');
          return;
        }
        const needConfirm = Boolean(o.parcel?.barcode && o.parcel.barcode !== dupCheck.barcode) || Boolean(dupCheck.warning);
        if (needConfirm) {
          const msg = [
            o.parcel?.barcode && o.parcel.barcode !== dupCheck.barcode
              ? `این سفارش قبلاً بارکد ${o.parcel.barcode} داشته است. آیا جایگزین شود؟`
              : '',
            dupCheck.warning,
          ]
            .filter(Boolean)
            .join(' — ');
          openConfirmSubDialog('تأیید ثبت کد رهگیری', msg, () =>
            commitManualBarcode(dupCheck.barcode, dateCheck.normalizedDate, carrierId)
          );
        } else {
          commitManualBarcode(dupCheck.barcode, dateCheck.normalizedDate, carrierId);
        }
      });

      // پاک کردن بارکد با تأیید
      body.querySelector('#od-clear-barcode')?.addEventListener('click', () => {
        openConfirmSubDialog(
          'حذف بارکد از سفارش',
          'بارکد فعلی از این سفارش جدا می‌شود و وضعیت ارسال بر اساس خطوط باقی‌مانده محاسبه می‌گردد. ادامه می‌دهید؟',
          () => {
            commitDetachParcelOrLine(ctx, {
              orderId: o.id,
              barcode: barcodeVal,
              onDone: () => {
                ctx.store.update((s) => {
                  const t = s.orders.find((x) => x.id === o.id);
                  if (t) syncLinkOrderBack(s, t);
                }, `همگام‌سازی لینک پس از حذف بارکد #${o.oc || o.code}`);
                openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
              },
            });
          }
        );
      });

      // گالری عکس‌ها
      const photosArea = body.querySelector('#od-photos-area');
      const loadPhotos = async () => {
        if (!photosArea) return;
        const photos = await getOrderPhotos(o.id);
        if (!photos.length) {
          photosArea.innerHTML = '<p class="muted small">هنوز عکسی برای این سفارش ثبت نشده است (فشرده‌سازی خودکار ۱۲۸۰px روی دستگاه).</p>';
          return;
        }
        const hasPrivacyMask = String(o.displayPhone || o.phone || '').trim() === '***' || String(o.address || '').trim() === '***';
        photosArea.innerHTML = `${hasPrivacyMask ? '<div class="small warn-text mb-1">⚠️ ممکن است تصویر رسید/پیوست حاوی شماره تماس یا آدرس مشتری باشد.</div>' : ''}<div class="photo-grid">
          ${photos
            .map((p) => {
              const safeSrc = safeImageDataUrl(p.dataUrl);
              if (!safeSrc) return '';
              return `
            <div class="photo-thumb">
              <img src="${esc(safeSrc)}" alt="عکس سفارش" data-view-photo="${esc(p.id)}" />
              <div class="photo-thumb-bar">
                <span class="small muted">${faNumber(daysUntilPhotoExpiry(p.createdAt))} روز</span>
                ${canImg ? `<button type="button" class="btn btn-sm btn-danger" data-del-photo="${esc(p.id)}" aria-label="حذف عکس">✕</button>` : ''}
              </div>
            </div>`;
            })
            .join('')}
        </div>`;

        photosArea.querySelectorAll('[data-view-photo]').forEach((img) => {
          img.addEventListener('click', () => {
            const found = photos.find((x) => x.id === img.dataset.viewPhoto);
            const safeSrc = found ? safeImageDataUrl(found.dataUrl) : '';
            if (!found || !safeSrc) return;
            const lb = document.createElement('dialog');
            lb.className = 'app-dialog lightbox-dialog';
            lb.innerHTML = `
              <div class="dialog-header">
                <h2>نمای کامل عکس سفارش #${formatCodeFa(o.oc || o.code)}</h2>
                <button type="button" class="icon-btn" data-lb-close aria-label="بستن">✕</button>
              </div>
              <div class="dialog-body">
                <img src="${esc(safeSrc)}" alt="نمای کامل عکس سفارش" class="lightbox-img" />
              </div>
            `;
            lb.querySelector('[data-lb-close]')?.addEventListener('click', () => lb.close());
            lb.addEventListener('click', (ev) => {
              if (ev.target === lb) lb.close();
            });
            lb.addEventListener('close', () => lb.remove());
            document.body.appendChild(lb);
            lb.showModal();
          });
        });

        photosArea.querySelectorAll('[data-del-photo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await deleteOrderPhoto(btn.dataset.delPhoto);
            showToast('عکس از گالری سفارش حذف شد.', 'ok');
            loadPhotos();
          });
        });
      };
      loadPhotos();

      body.querySelector('#od-photo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          await addOrderPhoto(o.id, file);
          showToast('عکس با کیفیت بهینه فشرده و ذخیره شد.', 'ok');
          loadPhotos();
        } catch (err) {
          showToast(err.message || 'خطا در ثبت عکس', 'bad');
        }
        e.target.value = '';
      });

      // پرش به سفارش دیگر همین مشتری
      body.querySelectorAll('[data-od-jump]').forEach((btn) => {
        btn.addEventListener('click', () => openOrderDetailModalUnified(ctx, btn.dataset.odJump, { onEdit, onMessage }));
      });

      // باز کردن رسید تحویل مرتبط از جزئیات سفارش (گام ۷)
      body.querySelectorAll('[data-od-open-deliv]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const snap = accRepo.getData();
          const deliv = (snap.supplierDeliveries || []).find((d) => d && !d.deletedAt && d.id === btn.dataset.odOpenDeliv);
          if (!deliv) {
            showToast('رسید تحویل موردنظر یافت نشد.', 'warn');
            return;
          }
          const sup = (snap.suppliers || []).find((s) => s && !s.deletedAt && s.id === deliv.supplierId);
          openDeliveryGalleryModal({
            delivery: deliv,
            supplierName: sup?.name || o.supplier || 'تأمین‌کننده',
            role,
            masked: Boolean(ctx.store.getState().settings?.masked),
            canSettle: false,
          });
        });
      });

      const openOrderSupplierCharge = (defaultReason = 'shipping') => {
        const curAcc = accRepo.getData();
        const sups = (curAcc.suppliers || []).filter((s) => s && !s.deletedAt);
        const supId = orderFinRec?.supplierId || lineDeliveryStates.find((x) => x.supplierId)?.supplierId || '';
        const targetSup = sups.find((s) => s.id === supId) || sups.find((s) => s.name === o.supplier) || null;
        const existingDup = accRepo.findDuplicateSupplierCharge({ orderId: o.id });
        import('./accountingBankModals.js')
          .then((m) =>
            m.openSupplierChargeModal({
              supplier: targetSup,
              suppliers: sups,
              orders: state.orders,
              accData: curAcc,
              defaultOrderId: o.id,
              defaultOrderCode: String(o.oc || o.code || o.id),
              defaultReason,
              existingCharge: existingDup || null,
              actor: ctx.store.getState().settings.operatorName || 'کاربر',
              onDone: () => openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage }),
            })
          )
          .catch(() => showToast('خطا در باز کردن فرم کسر از تأمین‌کننده', 'bad'));
      };

      body.querySelector('#od-sup-charge-btn')?.addEventListener('click', () => {
        openOrderSupplierCharge(o.ws === 'cancelled' ? 'cancellation' : 'shipping');
      });

      // ثبت برگشت کالا به تأمین‌کننده از داخل سفارش (مرحله ۲)
      body.querySelectorAll('[data-od-sup-return]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const lineId = btn.dataset.odSupReturn;
          openConfirmSubDialog(
            'برگشت به تأمین‌کننده',
            'آیا این قلم کالا به تأمین‌کننده برگشت داده شده است؟ بدهی تأمین‌کننده تعدیل می‌شود.',
            () => {
              try {
                const actorName = ctx.store.getState().settings.operatorName || 'کاربر';
                accRepo.recordSupplierReturnAfterDelivery(o.id, {
                  lineId,
                  reason: 'مرجوعی به تأمین‌کننده',
                  actor: actorName,
                });
                ordersMetaRepo.recordEdit(o.id, actorName, 'ثبت برگشت کالا به تأمین‌کننده');
                showToast('برگشت کالا به تأمین‌کننده ثبت و از بدهی کسر شد ✔', 'ok');
                const curAccAfterRet = accRepo.getData();
                const curFinAfterRet = curAccAfterRet.orderFin?.[o.id] || {};
                if (canAcc && !curFinAfterRet.cancelChargePromptedAt && !accRepo.findDuplicateSupplierCharge({ orderId: o.id })) {
                  try {
                    if (!accRepo.isPeriodClosed(o.date)) {
                      accRepo.saveOrderFin(o.id, o.date, { cancelChargePromptedAt: Date.now() }, { actor: actorName });
                    }
                  } catch { /* ignore */ }
                  openConfirmSubDialog(
                    'هزینه‌ای گردن تأمین‌کننده است؟',
                    `برگشت کالا ثبت شد. آیا هزینه‌ی ارسال/برگشت هم گردن تأمین‌کننده است؟`,
                    () => openOrderSupplierCharge('return_fee')
                  );
                  return;
                }
                openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
              } catch (err) {
                showToast(err.message || 'خطا در ثبت برگشت به تأمین‌کننده', 'bad');
              }
            }
          );
        });
      });

      body.querySelector('#od-send-barcode')?.addEventListener('click', () => {
        const cov = computeOrderShipmentCoverage(o);
        onMessage?.({ order: o, templateId: cov.status === 'partial' ? 'tpl_partial' : 'tpl_barcode' });
      });

      body.querySelector('#od-customer-profile')?.addEventListener('click', () => {
        close();
        ctx.actions.openCustomerProfile?.(o.customerId ? { customerId: o.customerId, phone: o.phone } : o.phone);
      });

      body.querySelector('#od-acc-edit')?.addEventListener('click', () => {
        close();
        ctx.actions.openOrderFinancial?.(o.id);
      });

      body.querySelector('#od-installments-btn')?.addEventListener('click', () => {
        const snap = accRepo.getData();
        import('./remindersModal.js')
          .then((m) =>
            m.openInstallmentPlanModal({
              order: rawOrder,
              orderFin: snap.orderFin?.[o.id] || orderFinRec,
              om: crmOm,
              accData: snap,
              actor: state.settings.operatorName || 'کاربر',
              onSaved: () => openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage }),
            })
          )
          .catch(() => showToast('خطا در باز کردن برنامه اقساط.', 'bad'));
      });

      body.querySelectorAll('[data-od-pay-inst]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const instId = btn.dataset.odPayInst;
          const snap = accRepo.getData();
          const fin = snap.orderFin?.[o.id];
          const inst = (fin?.installments || []).find((it) => it.id === instId);
          if (!inst) {
            showToast('قسط موردنظر یافت نشد.', 'warn');
            return;
          }
          import('./remindersModal.js')
            .then((m) =>
              m.openInstallmentPaymentModal({
                order: rawOrder,
                orderFin: fin,
                installment: inst,
                accData: snap,
                actor: state.settings.operatorName || 'کاربر',
                onPaid: () => openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage }),
              })
            )
            .catch(() => showToast('خطا در باز کردن فرم دریافت قسط.', 'bad'));
        });
      });

      body.querySelector('#od-msg-center')?.addEventListener('click', () => {
        onMessage?.({ order: o });
      });

      body.querySelector('#od-repeat-order')?.addEventListener('click', () => {
        close();
        ctx.actions.openOrderForm?.(null, {
          prefill: {
            customerCode: String(o.customerCode || o.cc || ''),
            customerName: o.customerName || '',
            phone: o.displayPhone || o.phone || '',
            city: o.city || '',
            postal_code: o.postal_code || '',
            address: String(o.address || '').trim() === '***' ? '' : (o.address || ''),
            color: o.color || '',
            size: o.size || '',
          },
        });
      });

      body.querySelector('#od-edit')?.addEventListener('click', () => {
        close();
        onEdit?.(o.id);
      });

      // بایگانی / بازگردانی با تأیید (هیچ حذف دائمی وجود ندارد)
      body.querySelector('#od-archive')?.addEventListener('click', (ev) => {
        const archBtn = ev.currentTarget;
        const actor = ctx.store.getState().settings.operatorName || 'کاربر';
        if (o.archived) {
          showBusy('در حال بازگردانی سفارش…', archBtn);
          try {
            const now = Date.now();
            ordersMetaRepo.setOm(o.id, { del: false, dby: '', restoredAt: now });
            let restoredOrd = null;
            ctx.store.update((s) => {
              const t = s.orders.find((x) => x.id === o.id);
              if (t) {
                t.archived = false;
                t.archivedBy = '';
                t.restoredAt = now;
                t.updatedAt = now;
                restoredOrd = t;
              }
            }, `بازگردانی سفارش #${o.oc || o.code} از بایگانی`);
            if (restoredOrd && !accRepo.isPeriodClosed(restoredOrd.date || o.date)) {
              accRepo.rebuildCashTxnsForOrder(o.id, {
                order: restoredOrd,
                omMap: { [o.id]: ordersMetaRepo.getOm(o.id) },
                actor,
                restoreInstallments: true,
              });
            }
            showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
            openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
          } finally {
            hideBusy(archBtn);
          }
        } else {
          openConfirmSubDialog(
            'بایگانی سفارش (بدون حذف دائمی)',
            `سفارش #${formatCodeFa(o.oc || o.code)} از فهرست فعال و آمار خارج می‌شود ولی هر زمان از بخش بایگانی قابل بازگردانی است.`,
            () => {
              showBusy('در حال بایگانی سفارش…', archBtn);
              try {
                const now = Date.now();
                ordersMetaRepo.setOm(o.id, { del: true, dby: actor, archivedAt: now });
                ordersMetaRepo.recordEdit(o.id, actor, 'انتقال سفارش به بایگانی');
                ctx.store.update((s) => {
                  const t = s.orders.find((x) => x.id === o.id);
                  if (t) {
                    t.archived = true;
                    t.archivedBy = actor;
                    t.archivedAt = now;
                    t.updatedAt = now;
                  }
                }, `بایگانی سفارش #${o.oc || o.code}`);
                const archivedOrder = ctx.store.getState().orders.find((item) => item.id === o.id) || rawOrder;
                if (!accRepo.isPeriodClosed(archivedOrder.date || o.date)) {
                  accRepo.rebuildCashTxnsForOrder(o.id, {
                    order: archivedOrder,
                    omMap: { [o.id]: ordersMetaRepo.getOm(o.id) },
                    actor,
                  });
                }
                close();
                showToast('سفارش به بایگانی منتقل شد.', 'ok');
              } finally {
                hideBusy(archBtn);
              }
            }
          );
        }
      });
    },
  });
}
