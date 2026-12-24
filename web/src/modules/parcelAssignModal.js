/**
 * ماژول مشترک اتصال بارکد/بسته به خطوط سفارش (مرحله ۲)
 *
 * تنها منبع حقیقت برای هر سه نقطه ثبت:
 * - packing.js (اسکن دوربین در صف بسته‌بندی)
 * - parcels.js (اتصال دستی مرسوله‌های آزاد به خطوط سفارش)
 * - ordersDetailModal.js (ثبت/جداسازی بارکد داخل جزئیات سفارش)
 *
 * ویژگی‌ها:
 * - کاملاً تنبل (روی حجم استارتاپ اثری ندارد)
 * - حریم خصوصی بسته‌بند: هیچ تلفن، آدرس، کدپستی یا قیمت خرید نمایش نمی‌دهد
 * - تشخیص خودکار مشتری: اگر فقط یک سفارش تک‌خطیِ ارسال‌نشده دارد بی‌پرسش وصل + «واگرد»
 * - چندخطی / چندسفارشی: چک‌باکس برای هر خط، خطوط دارای بارکد خاکستری با نشان بارکد
 * - فقط با پوشش کل خطوط `status='shipped'` و `ws='sent'` ثبت می‌شود
 */

import { esc, cleanText, uid } from '../core/security.js';
import { faNumber, formatCodeFa, toJalaliISO, displayJalali } from '../core/jalali.js';
import { ordersMetaRepo, computeOrderDelayDays } from '../core/ordersEngine.js';
import {
  deriveOrderLines,
  deriveOrderParcels,
  getLineBarcodeMap,
  computeOrderShipmentCoverage,
  checkBarcodeDuplicateForLines,
  findCustomerOrderLineCandidates,
  attachParcelToOrderLines,
  detachBarcodeFromLine,
} from '../core/orderLines.js';
import { getCarrierById, guessCarrierByCode } from '../core/carriers.js';
import { buildCarrierOptionsHtml } from '../ui/carrierUi.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { attachJalaliPickers } from '../ui/jalaliPicker.js';

function restoreUndoSnapshot(ctx, orderId, snap, barcode, prevWs) {
  ctx.store.update((s) => {
    const t = s.orders.find((x) => x.id === orderId);
    if (!t) return;
    if (snap.parcels === undefined) delete t.parcels;
    else t.parcels = snap.parcels;
    t.parcel = snap.parcel;
    t.barcode = snap.barcode;
    t.carrierId = snap.carrierId;
    t.shipStatus = snap.shipStatus;
    t.status = snap.status;
    t.delay = snap.delay;
    t.match_reason = snap.match_reason;
    if (Array.isArray(t.history) && t.history.length > snap.historyLength) {
      t.history = t.history.slice(t.history.length - snap.historyLength);
    }
    const prc = s.parcels.find((p) => p.barcode === barcode && p.orderId === orderId);
    if (prc && prc.source === 'packing-scan') {
      s.parcels = s.parcels.filter((p) => p !== prc);
    } else if (prc && prc.orderId === orderId && !snap.parcels?.some((sp) => sp.barcode === barcode)) {
      prc.orderId = '';
      delete prc.lineIds;
    }
    if (Array.isArray(snap.replacedEntries) && Array.isArray(snap.parcels)) {
      for (const sp of snap.parcels) {
        if (!snap.replacedEntries.some((re) => re.existingBarcode === sp.barcode)) continue;
        const oldPrc = s.parcels.find((p) => p.barcode === sp.barcode);
        if (oldPrc) {
          oldPrc.orderId = orderId;
          oldPrc.lineIds = [...(sp.lineIds || [])];
        }
      }
    }
    t.updatedAt = Date.now();
  }, `واگرد اتصال بارکد ${barcode}`);
  if (prevWs) ordersMetaRepo.setOm(orderId, { ws: prevWs });
  const restoredOrder = ctx.store.getState().orders.find((x) => x.id === orderId) || null;
  const actor = ctx.store.getState().settings?.operatorName || 'کاربر';
  import('../core/accountingEngine.js')
    .then(({ accRepo }) => {
      if (Array.isArray(snap.replacedEntries) && snap.replacedEntries.length > 0) {
        const byOldBc = new Map();
        for (const re of snap.replacedEntries) {
          if (!byOldBc.has(re.existingBarcode)) {
            byOldBc.set(re.existingBarcode, { lineIds: [], carrierId: re.carrierId || 'post', date: re.date || '' });
          }
          byOldBc.get(re.existingBarcode).lineIds.push(re.lineId);
        }
        for (const [oldBc, info] of byOldBc.entries()) {
          accRepo.registerOrderBarcodeDelivery(orderId, {
            barcode: oldBc,
            carrierId: info.carrierId,
            shippedDate: info.date,
            lineIds: info.lineIds,
            order: restoredOrder,
            replaceExisting: true,
            actor,
          });
        }
        return;
      }
      accRepo.revertOrderBarcodeDelivery(orderId, {
        barcode,
        order: restoredOrder,
        actor,
      });
    })
    .catch(() => {});
}

/**
 * تابع مشترک ثبت اتصال بارکد به یک یا چند خط از یک سفارش
 */
export function commitParcelAttachment(
  ctx,
  {
    orderId,
    barcode,
    lineIds = [],
    carrierId = 'post',
    supplierId = '',
    date = '',
    source = 'manual',
    allowOrderIds = null,
    replaceExisting = false,
    onDone = null,
  } = {}
) {
  const state = ctx.store.getState();
  const order = state.orders.find((x) => x.id === orderId);
  if (!order) {
    showToast('سفارش یافت نشد.', 'bad');
    return { ok: false, error: 'سفارش یافت نشد.' };
  }

  const shipDate = cleanText(date || toJalaliISO(), 20);
  const resolvedCarrier = cleanText(carrierId || guessCarrierByCode(barcode) || order.carrierId || 'post', 40) || 'post';
  const actor = state.settings?.operatorName || 'کاربر';
  const prevWs = ordersMetaRepo.getOm(orderId)?.ws || 'review';

  const dup = checkBarcodeDuplicateForLines(state.orders, orderId, lineIds, barcode, { allowOrderIds });
  if (!dup.ok) {
    if (dup.duplicateOrderId && typeof ctx.actions?.openOrderDetail === 'function') {
      openDialog({
        title: 'بارکد تکراری',
        html: `
          <div class="stack gap-sm">
            <p class="small">${esc(dup.error)}</p>
            <div class="toolbar justify-end gap-xs">
              <button type="button" class="btn btn-sm" id="pa-dup-close">بستن</button>
              <button type="button" class="btn btn-sm btn-primary" id="pa-dup-open">باز کردن سفارش #${formatCodeFa(dup.duplicateOrderCode || '')}</button>
            </div>
          </div>
        `,
        onMount(dBody, dClose) {
          dBody.querySelector('#pa-dup-close')?.addEventListener('click', dClose);
          dBody.querySelector('#pa-dup-open')?.addEventListener('click', () => {
            dClose();
            ctx.actions.openOrderDetail(dup.duplicateOrderId);
          });
        },
      });
    } else {
      showToast(dup.error, 'bad', 4500);
    }
    return dup;
  }

  const delayDays = computeOrderDelayDays(order.date, shipDate);
  const res = attachParcelToOrderLines(order, {
    barcode: dup.barcode,
    lineIds,
    carrierId: resolvedCarrier,
    supplierId,
    date: shipDate,
    actor,
    source,
    allOrders: state.orders,
    allowOrderIds,
    delayDays,
    replaceExisting,
  });
  if (!res.ok) {
    if (res.needsReplaceConfirm) {
      openDialog({
        title: 'جایگزینی بارکد ارسال',
        html: `
          <div class="stack gap-sm">
            <p class="small">${esc(res.error)}</p>
            <p class="small muted">در صورت جایگزین کردن، بارکد قبلی از این محصول جدا شده و بارکد جدید <strong class="mono ltr">${esc(dup.barcode)}</strong> ثبت می‌شود. این تغییر در تاریخچه ثبت می‌شود و قابل واگرد است.</p>
            <div class="toolbar justify-end gap-xs">
              <button type="button" class="btn btn-sm" id="pa-rep-cancel">انصراف</button>
              <button type="button" class="btn btn-sm btn-danger" id="pa-rep-confirm">جایگزین کردن</button>
            </div>
          </div>
        `,
        onMount(dBody, dClose) {
          dBody.querySelector('#pa-rep-cancel')?.addEventListener('click', dClose);
          dBody.querySelector('#pa-rep-confirm')?.addEventListener('click', () => {
            dClose();
            const repRes = commitParcelAttachment(ctx, {
              orderId,
              barcode: dup.barcode,
              lineIds,
              carrierId: resolvedCarrier,
              supplierId,
              date: shipDate,
              source,
              allowOrderIds,
              replaceExisting: true,
              onDone: null,
            });
            if (repRes?.ok && typeof repRes.undo === 'function') {
              openDialog({
                title: 'بارکد جایگزین شد ✔',
                html: `
                  <div class="stack gap-sm">
                    <p class="small">بارکد <strong class="mono ltr">${esc(repRes.parcel.barcode)}</strong> جایگزین شد.</p>
                    <div class="toolbar justify-end gap-xs">
                      <button type="button" class="btn btn-sm btn-danger" id="pa-rep-undo">↩ واگرد</button>
                      <button type="button" class="btn btn-sm btn-primary" id="pa-rep-ok">تأیید</button>
                    </div>
                  </div>
                `,
                onMount(uBody, uClose) {
                  uBody.querySelector('#pa-rep-undo')?.addEventListener('click', () => {
                    repRes.undo();
                    uClose();
                    showToast('جایگزینی بارکد واگرد شد.', 'ok');
                    if (typeof onDone === 'function') onDone({ undone: true });
                  });
                  uBody.querySelector('#pa-rep-ok')?.addEventListener('click', () => {
                    uClose();
                    if (typeof onDone === 'function') onDone(repRes);
                  });
                },
              });
            }
          });
        },
      });
    } else {
      showToast(res.error, 'bad', 4500);
    }
    return res;
  }

  ctx.store.update((s) => {
    const target = s.orders.find((x) => x.id === orderId);
    if (!target) return;
    Object.assign(target, res.patch);
    if (!Array.isArray(target.history)) target.history = [];
    target.history.unshift(res.historyEntry);
    if (target.history.length > 80) target.history = target.history.slice(0, 80);

    // به‌روزرسانی لیست مرسوله‌ها برای بارکدهای جایگزین‌شده
    if (Array.isArray(res.replacedBarcodes) && res.replacedBarcodes.length > 0) {
      for (const oldBc of res.replacedBarcodes) {
        const stillUsed = (res.patch.parcels || []).find((p) => p.barcode === oldBc);
        const oldPrc = s.parcels.find((p) => p.barcode === oldBc && p.orderId === orderId);
        if (oldPrc) {
          if (stillUsed) oldPrc.lineIds = [...stillUsed.lineIds];
          else {
            oldPrc.orderId = '';
            delete oldPrc.lineIds;
          }
        }
      }
    }

    const existingPrc = s.parcels.find((p) => p.barcode === res.parcel.barcode);
    if (existingPrc) {
      existingPrc.carrierId = resolvedCarrier;
      existingPrc.orderId = orderId;
      existingPrc.lineIds = [...res.parcel.lineIds];
      if (supplierId) existingPrc.supplierId = cleanText(supplierId, 60);
    } else {
      s.parcels.unshift({
        id: res.parcel.id || uid('prc'),
        date: shipDate,
        name: target.customerName,
        city: target.city || '',
        barcode: res.parcel.barcode,
        carrierId: resolvedCarrier,
        supplierId: res.parcel.supplierId || '',
        orderId,
        lineIds: [...res.parcel.lineIds],
        source,
      });
    }
    if (!s.settings) s.settings = {};
    s.settings.lastCarrierId = resolvedCarrier;
  }, `${replaceExisting && res.replacedBarcodes?.length ? 'جایگزینی بارکد' : res.isFullShip ? 'ارسال کامل' : 'ارسال جزئی'} سفارش #${order.oc || order.code} (${res.parcel.barcode})`);

  ordersMetaRepo.setOm(orderId, { ws: res.isFullShip ? 'sent' : 'partial' });
  const cMeta = getCarrierById(resolvedCarrier, state.settings?.carriers);
  ordersMetaRepo.recordEdit(
    orderId,
    actor,
    `${res.replacedBarcodes?.length ? `جایگزینی بارکد (${res.replacedBarcodes.join('، ')} → ${res.parcel.barcode})` : res.isFullShip ? 'اتصال بارکد کامل' : `ارسال جزئی (${res.coverage.shippedLines} از ${res.coverage.totalLines})`} · ${cMeta.shortLabel || resolvedCarrier}: ${res.parcel.barcode}`
  );

  // همگام‌سازی حسابداری به صورت تنبل (اگر ماه باز باشد)
  const updatedOrder = ctx.store.getState().orders.find((x) => x.id === orderId);
  if (updatedOrder) {
    import('../core/accountingEngine.js')
      .then(({ accRepo }) =>
        accRepo.registerOrderBarcodeDelivery(updatedOrder.id, {
          barcode: res.parcel.barcode,
          carrierId: res.parcel.carrierId,
          shippedDate: shipDate,
          lineIds: res.parcel.lineIds,
          order: updatedOrder,
          replaceExisting: Boolean(res.replacedBarcodes?.length),
          actor,
        })
      )
      .catch(() => {});
  }

  const msg = res.replacedBarcodes?.length
    ? 'بارکد جایگزین شد و پوشش خطوط به‌روز شد ✔'
    : res.isFullShip
      ? 'بارکد ثبت شد و همه‌ی محصولات ارسال‌شده علامت خوردند ✔'
      : `ارسال جزئی ثبت شد (${faNumber(res.coverage.shippedLines)} از ${faNumber(res.coverage.totalLines)} محصول)`;
  showToast(msg, 'ok', 5000);
  if (typeof onDone === 'function') onDone(res);
  return {
    ...res,
    undo: () => restoreUndoSnapshot(ctx, orderId, res.undoSnapshot, res.parcel.barcode, prevWs),
  };
}

/**
 * تابع مشترک جداسازی بارکد از یک خط مشخص یا کل بسته
 */
export function commitDetachParcelOrLine(ctx, { orderId, barcode = '', lineId = '', onDone = null } = {}) {
  const state = ctx.store.getState();
  const order = state.orders.find((x) => x.id === orderId);
  if (!order) {
    showToast('سفارش یافت نشد.', 'bad');
    return { ok: false, error: 'سفارش یافت نشد.' };
  }
  const actor = state.settings?.operatorName || 'کاربر';
  const today = toJalaliISO();
  const res = detachBarcodeFromLine(order, { barcode, lineId, actor, date: today });
  if (!res.ok) {
    showToast(res.error, 'bad');
    return res;
  }

  ctx.store.update((s) => {
    const t = s.orders.find((x) => x.id === orderId);
    if (!t) return;
    Object.assign(t, res.patch);
    if (!Array.isArray(t.history)) t.history = [];
    t.history.unshift(res.historyEntry);
    if (t.history.length > 80) t.history = t.history.slice(0, 80);

    if (barcode) {
      const stillUsed = (res.patch.parcels || []).find((p) => p.barcode === barcode);
      const prcRec = s.parcels.find((p) => p.barcode === barcode && p.orderId === orderId);
      if (prcRec) {
        if (stillUsed) prcRec.lineIds = [...stillUsed.lineIds];
        else {
          prcRec.orderId = '';
          delete prcRec.lineIds;
        }
      }
    }
  }, `جداسازی بارکد از سفارش #${order.oc || order.code}`);

  const nextWs = res.coverage.status === 'shipped' ? 'sent' : res.coverage.status === 'partial' ? 'partial' : 'review';
  ordersMetaRepo.setOm(orderId, { ws: nextWs });
  ordersMetaRepo.recordEdit(orderId, actor, `جداسازی بارکد (${res.historyEntry.from}) ← ${res.coverage.label}`);
  if (barcode) {
    const updatedOrder = ctx.store.getState().orders.find((x) => x.id === orderId) || null;
    import('../core/accountingEngine.js')
      .then(({ accRepo }) =>
        accRepo.revertOrderBarcodeDelivery(orderId, {
          barcode,
          lineIds: lineId ? [lineId] : null,
          order: updatedOrder,
          actor,
        })
      )
      .catch(() => {});
  }
  showToast(`بارکد جدا شد (${res.coverage.label}).`, 'ok');
  if (typeof onDone === 'function') onDone(res);
  return res;
}

/**
 * پنجره‌ی مشترک اتصال بارکد به خطوط سفارش (مناسب موبایل ۳۶۰px، راست‌چین، امن برای بسته‌بند).
 * - اگر `autoDirect` برقرار باشد و کاربر فقط یک سفارش تک‌خطی ارسال‌نشده داشته باشد، مستقیم متصل می‌کند + بنر واگرد.
 * - در غیر این صورت، فهرست سفارش‌ها و محصولات را برای تیک‌زدن نشان می‌دهد.
 */
export function openAssignBarcodeToLinesModal(
  ctx,
  {
    barcode,
    carrierId = '',
    orderId = null,
    prefillDate = '',
    customerHint = null,
    candidates = null,
    source = 'manual',
    forceDialog = false,
    onDone = null,
  } = {}
) {
  const state = ctx.store.getState();
  const cleanBc = cleanText(barcode || '', 60);
  if (!cleanBc) {
    showToast('ابتدا شماره بارکد را وارد کنید.', 'warn');
    return;
  }

  const customCarriers = state.settings?.carriers || [];
  const defaultCarrier = carrierId || guessCarrierByCode(cleanBc) || state.settings?.lastCarrierId || 'post';
  const defaultDate = cleanText(prefillDate || toJalaliISO(), 20);

  let poolOrders = Array.isArray(candidates) ? candidates : state.orders;
  if (orderId) {
    poolOrders = state.orders.filter((o) => o && o.id === orderId);
  }
  const candInfo = orderId
    ? {
        autoDirect: false,
        orders: poolOrders.map((ord) => ({
          order: ord,
          lines: deriveOrderLines(ord),
          lineBarcodeMap: getLineBarcodeMap(ord),
          coverage: computeOrderShipmentCoverage(ord),
        })),
      }
    : customerHint
      ? findCustomerOrderLineCandidates(poolOrders, customerHint)
      : {
          autoDirect: false,
          orders: poolOrders
            .filter((o) => o && !o.archived && o.status !== 'cancelled')
            .map((ord) => ({
              order: ord,
              lines: deriveOrderLines(ord),
              lineBarcodeMap: getLineBarcodeMap(ord),
              coverage: computeOrderShipmentCoverage(ord),
            }))
            .filter((m) => m.coverage.unshippedLines > 0)
            .slice(0, 30),
        };

  // اتصال خودکار وقتی مشتری فقط یک سفارش تک‌خطی ارسال‌نشده دارد (با امکان واگرد)
  if (!forceDialog && candInfo.autoDirect && candInfo.singleOrder && candInfo.singleLine) {
    const res = commitParcelAttachment(ctx, {
      orderId: candInfo.singleOrder.id,
      barcode: cleanBc,
      lineIds: [candInfo.singleLine.lineId],
      carrierId: defaultCarrier,
      supplierId: candInfo.singleLine.supplierId || '',
      date: defaultDate,
      source,
      onDone,
    });
    if (res?.ok && typeof res.undo === 'function') {
      openDialog({
        title: 'بارکد متصل شد ✔',
        html: `
          <div class="stack gap-sm">
            <p class="small">بارکد <strong class="mono ltr">${esc(cleanBc)}</strong> مستقیم به سفارش <strong>#${formatCodeFa(candInfo.singleOrder.oc || candInfo.singleOrder.code)}</strong> (${esc(candInfo.singleLine.name)}) وصل شد.</p>
            <div class="toolbar justify-end gap-xs">
              <button type="button" class="btn btn-sm btn-danger" id="pa-undo-btn">↩ واگرد</button>
              <button type="button" class="btn btn-sm btn-primary" id="pa-ok-btn">تأیید</button>
            </div>
          </div>
        `,
        onMount(dBody, dClose) {
          dBody.querySelector('#pa-undo-btn')?.addEventListener('click', () => {
            res.undo();
            dClose();
            showToast('اتصال بارکد واگرد شد.', 'ok');
            if (typeof onDone === 'function') onDone({ undone: true });
          });
          dBody.querySelector('#pa-ok-btn')?.addEventListener('click', dClose);
        },
      });
    }
    return;
  }

  openDialog({
    title: `📦 اتصال بارکد به محصولات (${cleanBc})`,
    html: `
      <div class="stack gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="pa-carrier">شرکت ارسال</label>
            <select class="select" id="pa-carrier">
              ${buildCarrierOptionsHtml(defaultCarrier, customCarriers)}
            </select>
          </div>
          <div class="field">
            <label for="pa-date">تاریخ ارسال</label>
            <div class="toolbar">
              <input class="input ltr flex-1" id="pa-date" value="${esc(defaultDate)}" />
              <button type="button" class="btn btn-sm" data-jalali-trigger="pa-date" aria-label="تقویم">📅</button>
            </div>
          </div>
        </div>
        <p class="small muted">محصولاتی که در این بسته ارسال شده‌اند را تیک بزنید. خطوطی که قبلاً بارکد دارند خاکستری و غیرقابل انتخاب هستند.</p>
        <div class="scroll-y-md stack gap-xs" id="pa-orders-list">
          ${
            candInfo.orders.length
              ? candInfo.orders
                  .map(({ order: ord, lines, lineBarcodeMap, coverage }) => `
                    <div class="card stack gap-xs" data-pa-order="${esc(ord.id)}">
                      <div class="toolbar justify-between">
                        <div>
                          <strong class="small">#${formatCodeFa(ord.oc || ord.code)} · ${esc(ord.city || '—')}</strong>
                          <span class="small muted"> · ${displayJalali(ord.date)}</span>
                        </div>
                        <span class="pill ${coverage.status === 'shipped' ? 'pill-ok' : coverage.status === 'partial' ? 'pill-info' : 'pill-warn'}">${esc(coverage.label)}</span>
                      </div>
                      <div class="stack gap-xs">
                        ${lines
                          .map((ln) => {
                            const existingPrc = lineBarcodeMap.get(ln.lineId);
                            const covered = Boolean(existingPrc);
                            return `
                              <label class="toolbar justify-between small ${covered ? 'muted' : ''}">
                                <span class="toolbar gap-xs">
                                  <input
                                    type="checkbox"
                                    data-pa-chk
                                    data-pa-ord="${esc(ord.id)}"
                                    data-pa-line="${esc(ln.lineId)}"
                                    data-pa-sup="${esc(ln.supplierId || '')}"
                                    ${covered ? 'disabled' : (orderId && coverage.unshippedLines === lines.length ? 'checked' : '')}
                                  />
                                  <span>${esc(ln.name)}${ln.qty > 1 ? ` ×${faNumber(ln.qty)}` : ''}</span>
                                </span>
                                ${
                                  covered
                                    ? `<span class="pill pill-muted mono ltr">${esc(existingPrc.barcode)}</span>`
                                    : `<span class="pill pill-warn">ارسال‌نشده</span>`
                                }
                              </label>
                            `;
                          })
                          .join('')}
                      </div>
                    </div>
                  `)
                  .join('')
              : '<p class="small muted">سفارش ارسال‌نشده‌ای برای اتصال پیدا نشد.</p>'
          }
        </div>
        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="pa-cancel">انصراف</button>
          <button type="button" class="btn btn-sm btn-primary" id="pa-submit" ${candInfo.orders.length ? '' : 'disabled'}>✓ ثبت اتصال بارکد</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      body.querySelector('#pa-cancel')?.addEventListener('click', close);
      body.querySelector('#pa-submit')?.addEventListener('click', () => {
        const checked = Array.from(body.querySelectorAll('[data-pa-chk]:checked'));
        if (!checked.length) {
          showToast('حداقل یک محصول را تیک بزنید.', 'warn');
          return;
        }
        const shipDate = body.querySelector('#pa-date')?.value.trim() || defaultDate;
        const resolvedCarrier = body.querySelector('#pa-carrier')?.value || defaultCarrier;

        // گروه‌بندی خطوط انتخاب‌شده بر اساس سفارش (پشتیبانی چندسفارشی برای یک بارکد)
        const byOrder = new Map();
        for (const el of checked) {
          const oid = el.dataset.paOrd;
          const lid = el.dataset.paLine;
          const sid = el.dataset.paSup || '';
          if (!byOrder.has(oid)) byOrder.set(oid, { lineIds: [], supIds: new Set() });
          byOrder.get(oid).lineIds.push(lid);
          if (sid) byOrder.get(oid).supIds.add(sid);
        }

        const results = [];
        const groupedOrderIds = [...byOrder.keys()];
        for (const [oid, info] of byOrder.entries()) {
          const uniformSup = info.supIds.size === 1 ? [...info.supIds][0] : '';
          const r = commitParcelAttachment(ctx, {
            orderId: oid,
            barcode: cleanBc,
            lineIds: info.lineIds,
            carrierId: resolvedCarrier,
            supplierId: uniformSup,
            date: shipDate,
            source,
            allowOrderIds: groupedOrderIds.length > 1 ? groupedOrderIds : null,
          });
          if (!r?.ok) return;
          results.push(r);
        }
        close();
        if (typeof onDone === 'function') onDone(results);
      });
    },
  });
}

/**
 * تولید HTML نمایش بسته‌ها و محصولات هر بسته برای جزئیات سفارش
 */
export function renderOrderPackagesSectionHtml(order, { canClearBarcode = false, customCarriers = [] } = {}) {
  const lines = deriveOrderLines(order);
  const parcels = deriveOrderParcels(order);
  if (lines.length <= 1 && parcels.length <= 1) return '';
  const coverage = computeOrderShipmentCoverage(order);
  const lineById = new Map(lines.map((l) => [l.lineId, l]));
  const barcodeMap = getLineBarcodeMap(order);

  return `
    <div class="card stack gap-xs" id="od-packages-box">
      <div class="toolbar justify-between">
        <strong class="small">📦 بسته‌ها و وضعیت ارسال خطوط</strong>
        <span class="pill ${coverage.status === 'shipped' ? 'pill-ok' : coverage.status === 'partial' ? 'pill-info' : 'pill-warn'}">${esc(coverage.label)}</span>
      </div>
      ${parcels
        .map((p, idx) => {
          const cMeta = getCarrierById(p.carrierId || 'post', customCarriers);
          return `
            <div class="order-card stack gap-xs">
              <div class="toolbar justify-between">
                <span class="small"><strong>بسته ${faNumber(idx + 1)}</strong> · <span class="mono ltr">${esc(p.barcode)}</span> (${esc(cMeta.shortLabel || cMeta.label)})</span>
                <span class="small muted">${displayJalali(p.date)}</span>
              </div>
              <div class="stack gap-xs">
                ${(p.lineIds || [])
                  .map((lid) => {
                    const ln = lineById.get(lid);
                    return `
                      <div class="toolbar justify-between small">
                        <span>✓ ${esc(ln?.name || lid)}${ln && ln.qty > 1 ? ` ×${faNumber(ln.qty)}` : ''}</span>
                        ${
                          canClearBarcode
                            ? `<button type="button" class="btn btn-xs btn-danger" data-od-detach-bc="${esc(p.barcode)}" data-od-detach-line="${esc(lid)}">جداسازی</button>`
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          `;
        })
        .join('')}
      ${
        coverage.unshippedLines > 0
          ? `<div class="stack gap-xs">
              <span class="small muted">منتظر ارسال (${faNumber(coverage.unshippedLines)} مورد):</span>
              ${lines
                .filter((ln) => !barcodeMap.has(ln.lineId))
                .map((ln) => `<div class="small">• ${esc(ln.name)}${ln.qty > 1 ? ` ×${faNumber(ln.qty)}` : ''}</div>`)
                .join('')}
            </div>`
          : ''
      }
    </div>
  `;
}
