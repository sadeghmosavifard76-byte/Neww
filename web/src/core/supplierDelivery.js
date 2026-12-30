/**
 * موتور خالص تحویل تأمین‌کننده، تفکیک تعهد کلی از بدهی قابل تسویه، و انبار خودمان (گام ۶)
 *
 * بدون وابستگی به DOM یا window.
 * قوانین قطعی کسب‌وکار:
 * 1) برای هر تأمین‌کننده دو عدد کاملاً جدا محاسبه می‌شود:
 *    (الف) کل سفارش‌ها = تعهد کلی (totalOrdered) — ثبت سفارش حساب 201 را بستانکار نمی‌کند.
 *    (ب) قابل تسویه = تحویل‌گرفته / ارسال‌شده توسط تأمین‌کننده با بارکد (totalDelivered) − مرجوعی پس از تحویل − پرداختی‌ها.
 * 2) دو مسیر ایجاد رویداد تحویل:
 *    - مسیر ۱: ثبت بارکد پستی/رهگیری روی سفارش -> خودکار و ایدمپوتنت `shipped_by_supplier`.
 *    - مسیر ۲: ثبت رسید تحویل به انبار (`supplierDelivery`) تکی یا گروهی، با تحویل جزئی (n از m عدد)،
 *      مدارک چندعکسی (photoStore) و مدیریت اختلاف مبلغ فاکتور (ثبت تصمیم مبنا در audit).
 * 3) انبار خودمان (`sourcing === 'warehouse'`): هرگز بدهی تأمین‌کننده تولید نمی‌کند.
 * 4) تساوی دفتر کل: مانده بستانکار حساب 201 === مجموع مانده قابل تسویه همه‌ی تأمین‌کنندگان.
 */

import { cleanText } from './security.js';
import { toLatinDigits, toJalaliISO, normalizePersian, faNumber } from './jalali.js';
import {
  MAX_SAFE_TOMAN_V6,
  DELIVERY_STATES,
  SOURCING_MODES,
  parseJalaliV6,
  validateStrictIntToman,
} from './accountingModelV6.js';
import {
  resolveSupplier,
  normalizeSupplierKey,
  extractLegacySupplierIdName,
  makeDeterministicSupplierId,
} from './supplierDirectory.js';

export const DELIVERY_MODES = Object.freeze(['warehouse', 'post', 'courier', 'freight']);
export const DELIVERY_MODE_LABELS = Object.freeze({
  warehouse: 'تحویل حضوری به انبار',
  post: 'ارسال پستی',
  courier: 'پیک / اسنپ‌باکس',
  freight: 'باربری / تیپاکس',
});

export const ATTACHMENT_KINDS = Object.freeze(['invoice', 'waybill', 'photo', 'other']);
export const ATTACHMENT_KIND_LABELS = Object.freeze({
  invoice: 'فاکتور ارسالی',
  waybill: 'بارنامه / رسید ارسال',
  photo: 'عکس کالا / بسته',
  other: 'سایر مدارک',
});

export const DELIVERY_STATE_LABELS = Object.freeze({
  ordered: 'سفارش‌شده (منتظر تحویل)',
  delivered_to_warehouse: 'تحویل به انبار شد',
  shipped_by_supplier: 'ارسال مستقیم با بارکد',
  settled: 'تسویه‌شده',
  returned_to_supplier: 'مرجوع به تأمین‌کننده',
  cancelled: 'لغوشده',
});

export const INVOICE_VARIANCE_BASES = Object.freeze(['recorded', 'invoice']);

function roundInt(n) {
  const num = Number(n);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function normalizeSupName(raw) {
  const s = cleanText(raw || '', 80).trim();
  return s || 'تأمین‌کننده نامشخص';
}

/**
 * اعتبارسنجی سخت‌گیرانه‌ی رسید تحویل تأمین‌کننده (`supplierDelivery`)
 * - اعداد صحیح تومان (رد اعشار، منفی، بیش از سقف)
 * - تاریخ شمسی معتبر
 * - حداقل یک خط با تعداد صحیح مثبت
 * - ضمیمه‌ها فقط با `imageId` از `photoStore.js` (رد کامل SVG و data:URL مستقیم)
 */
export function validateSupplierDelivery(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'اطلاعات رسید تحویل نامعتبر است.' };
  }
  const supplierId = cleanText(input.supplierId || '', 80);
  if (!supplierId) return { ok: false, error: 'تأمین‌کننده الزامی است.' };

  const parsedDate = parseJalaliV6(input.deliveredAt || toJalaliISO());
  if (!parsedDate) return { ok: false, error: 'تاریخ تحویل معتبر نیست (فرمت صحیح: ۱۴۰۵/۰۳/۱۰).' };

  const mode = DELIVERY_MODES.includes(input.mode) ? input.mode : 'warehouse';
  const carrierId = cleanText(input.carrierId || '', 60);
  const trackingCode = cleanText(toLatinDigits(String(input.trackingCode || '')).trim(), 80);

  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (!rawLines.length) {
    return { ok: false, error: 'حداقل یک سفارش یا خط کالا برای تحویل انتخاب کنید.' };
  }

  const lines = [];
  let recordedTotal = 0;
  for (let i = 0; i < rawLines.length; i += 1) {
    const ln = rawLines[i];
    const orderId = cleanText(ln?.orderId || '', 80);
    const lineId = cleanText(ln?.lineId || `${orderId}_ln_1`, 80);
    if (!orderId) return { ok: false, error: `شناسه سفارش در ردیف ${faNumber(i + 1)} خالی است.` };

    const rawQty = Number(toLatinDigits(String(ln?.qtyDelivered ?? ln?.qty ?? 0)).trim());
    if (!Number.isInteger(rawQty) || rawQty <= 0 || rawQty > 1_000_000) {
      return { ok: false, error: `تعداد تحویل ردیف ${faNumber(i + 1)} باید عدد صحیح مثبت باشد.` };
    }

    const priceCheck = validateStrictIntToman(ln?.unitBuyPrice ?? ln?.buyPrice ?? 0, {
      allowZero: true,
      fieldLabel: `قیمت خرید واحد ردیف ${faNumber(i + 1)}`,
    });
    if (!priceCheck.ok) return priceCheck;

    const lineTotal = rawQty * priceCheck.value;
    if (lineTotal > MAX_SAFE_TOMAN_V6) {
      return { ok: false, error: `مبلغ ردیف ${faNumber(i + 1)} از سقف مجاز فراتر است.` };
    }
    recordedTotal += lineTotal;
    if (recordedTotal > MAX_SAFE_TOMAN_V6) {
      return { ok: false, error: 'جمع مبلغ خطوط تحویل از سقف مجاز فراتر است.' };
    }

    lines.push({
      orderId,
      lineId,
      name: cleanText(ln?.name || '', 120),
      qtyDelivered: rawQty,
      unitBuyPrice: priceCheck.value,
      recordedAmount: lineTotal,
    });
  }

  const hasInvoiceAmt = input.invoiceAmount !== undefined && input.invoiceAmount !== null && String(input.invoiceAmount).trim() !== '';
  let invoiceAmount = recordedTotal;
  if (hasInvoiceAmt) {
    const invCheck = validateStrictIntToman(input.invoiceAmount, {
      allowZero: true,
      fieldLabel: 'مبلغ فاکتور تأمین‌کننده',
    });
    if (!invCheck.ok) return invCheck;
    invoiceAmount = invCheck.value;
  }

  const invoiceVariance = invoiceAmount - recordedTotal;
  const invoiceVarianceBasis = INVOICE_VARIANCE_BASES.includes(input.invoiceVarianceBasis)
    ? input.invoiceVarianceBasis
    : 'recorded';

  const rawAtts = Array.isArray(input.attachments) ? input.attachments : [];
  if (rawAtts.length > 20) {
    return { ok: false, error: 'حداکثر ۲۰ تصویر برای هر رسید تحویل مجاز است.' };
  }
  const attachments = [];
  for (const att of rawAtts) {
    if (!att || typeof att !== 'object') continue;
    const imageId = cleanText(att.imageId || '', 120);
    if (!imageId) continue;
    // امنیت: رد data URL مستقیم یا مسیر SVG در فیلد imageId (تصاویر فقط از طریق photoStore ذخیره می‌شوند)
    if (/^(data:|javascript:|vbscript:)/i.test(imageId) || /\.svg(\?|$)/i.test(imageId)) {
      return { ok: false, error: 'شناسه تصویر ضمیمه معتبر نیست (فقط تصاویر فشرده‌شده photoStore مجاز است).' };
    }
    attachments.push({
      id: cleanText(att.id || imageId, 80),
      kind: ATTACHMENT_KINDS.includes(att.kind) ? att.kind : 'photo',
      imageId,
      caption: cleanText(att.caption || '', 140),
    });
  }

  const checkStatus = input.checkStatus === 'discrepancy' || (invoiceVariance !== 0 && input.checkStatus !== 'ok')
    ? 'discrepancy'
    : 'ok';

  const computed = computeDeliveryPayableAmounts({
    lines,
    invoiceAmount,
    invoiceVarianceBasis,
  });

  return {
    ok: true,
    value: {
      supplierId,
      deliveredAt: parsedDate.iso,
      mode,
      carrierId,
      trackingCode,
      lines: computed.lines,
      lineIds: computed.lines.map((l) => l.lineId),
      orderIds: Array.from(new Set(computed.lines.map((l) => l.orderId))),
      recordedTotal,
      invoiceAmount,
      invoiceVariance,
      invoiceVarianceBasis,
      payableTotal: computed.payableTotal,
      note: cleanText(input.note || '', 300),
      attachments,
      checkedBy: cleanText(input.checkedBy || '', 60),
      checkStatus,
      discrepancyNote: cleanText(input.discrepancyNote || '', 260),
    },
  };
}

/**
 * توزیع دقیق مبلغ قابل تسویه‌ی یک رسید تحویل بین خطوط آن با اعداد صحیح تومان
 * (باقیمانده تقسیم همیشه روی آخرین خط می‌نشیند تا جمع خطوط دقیقاً برابر payableTotal باشد)
 */
export function computeDeliveryPayableAmounts(delivery) {
  const lines = Array.isArray(delivery?.lines) ? delivery.lines : [];
  if (!lines.length) return { lines: [], recordedTotal: 0, payableTotal: 0 };

  const recordedList = lines.map((l) => {
    const qty = Math.max(0, Math.trunc(Number(l.qtyDelivered || l.qty || 0)));
    const unit = Math.max(0, roundInt(l.unitBuyPrice ?? l.buyPrice ?? 0));
    const rec = l.recordedAmount !== undefined ? Math.max(0, roundInt(l.recordedAmount)) : qty * unit;
    return { ...l, qtyDelivered: qty, unitBuyPrice: unit, recordedAmount: rec };
  });

  const recordedTotal = recordedList.reduce((acc, l) => acc + l.recordedAmount, 0);
  const useInvoice = delivery?.invoiceVarianceBasis === 'invoice' && delivery?.invoiceAmount !== undefined && delivery?.invoiceAmount !== null;
  const payableTotal = useInvoice ? Math.max(0, roundInt(delivery.invoiceAmount)) : recordedTotal;

  if (!useInvoice || payableTotal === recordedTotal) {
    return {
      lines: recordedList.map((l) => ({ ...l, payableAmount: l.recordedAmount })),
      recordedTotal,
      payableTotal,
    };
  }

  // توزیع نسبتی بدون اعشار (باقیمانده روی آخرین سطر)
  let remaining = payableTotal;
  const weightSum = recordedTotal > 0 ? recordedTotal : recordedList.reduce((a, l) => a + l.qtyDelivered, 0);
  const out = recordedList.map((l, idx) => {
    if (idx === recordedList.length - 1) {
      return { ...l, payableAmount: Math.max(0, remaining) };
    }
    const w = recordedTotal > 0 ? l.recordedAmount : l.qtyDelivered;
    const share = weightSum > 0 ? Math.floor((payableTotal * w) / weightSum) : 0;
    remaining -= share;
    return { ...l, payableAmount: share };
  });

  return { lines: out, recordedTotal, payableTotal };
}

/**
 * نرمال‌سازی خطوط خرید یک سفارش (حفظ کامل سازگاری با سفارش‌های تک‌خطی قدیمی دارای fin.buy)
 */
export function normalizeOrderPurchaseLines(order, fin = {}) {
  const orderId = order?.id || fin?.orderId || '';
  const fallbackBuy = Math.max(0, roundInt(fin?.buy ?? order?.accounting?.buyCost ?? 0));
  const fallbackSupplierId = cleanText(fin?.supplierId || '', 80) || null;
  const rawLines = Array.isArray(fin?.lines) && fin.lines.length > 0 ? fin.lines : null;

  const ordLines = Array.isArray(order?.lines) ? order.lines : [];
  const ordLineById = new Map(ordLines.filter((l) => l?.lineId).map((l) => [String(l.lineId), l]));

  if (rawLines) {
    const isMulti = rawLines.length > 1;
    return rawLines.map((ln, idx) => {
      const lineId = cleanText(ln?.lineId || `${orderId}_ln_${idx + 1}`, 80);
      const ordLn = ordLineById.get(lineId) || null;
      const qty = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
      const sourcing = SOURCING_MODES.includes(ln?.sourcing)
        ? ln.sourcing
        : SOURCING_MODES.includes(ordLn?.sourcing)
          ? ordLn.sourcing
          : 'supplier';
      // اگر خط تک‌تایی است و buyPrice روی خط صفر ولی fin.buy مقدار دارد، از fin.buy استفاده کن
      let unitPrice = Math.max(0, roundInt(ln?.buyPrice ?? ln?.unitBuyPrice ?? 0));
      if (unitPrice === 0 && !isMulti && qty === 1 && fallbackBuy > 0) {
        unitPrice = fallbackBuy;
      }
      const lineSupId = sourcing === 'warehouse'
        ? null
        : (cleanText(ln?.supplierId || ordLn?.supplierId || '', 80) || (isMulti ? null : fallbackSupplierId));
      const lineSupName = cleanText(ln?.supplier || ordLn?.supplier || (isMulti ? '' : (order?.supplier || '')), 80);
      const lineColor = cleanText(ln?.color ?? ordLn?.color ?? (isMulti ? '' : (order?.color || '')), 40);
      const lineSize = cleanText(String(ln?.size ?? ordLn?.size ?? (isMulti ? '' : (order?.size || ''))), 24);
      return {
        lineId,
        orderId,
        name: cleanText(ln?.name || ordLn?.name || order?.product || 'کالای سفارش', 120),
        qty,
        sourcing,
        supplierId: lineSupId,
        ...(lineSupName ? { supplier: lineSupName } : {}),
        ...(lineColor ? { color: lineColor } : {}),
        ...(lineSize ? { size: lineSize } : {}),
        warehouseItemId: ln?.warehouseItemId ? cleanText(ln.warehouseItemId, 80) : null,
        unitBuyPrice: unitPrice,
        orderedAmount: qty * unitPrice,
        deliveryStateOverride: DELIVERY_STATES.includes(ln?.deliveryState) ? ln.deliveryState : '',
        returnedQty: Math.max(0, Math.min(qty, Math.trunc(Number(ln?.returnedQty || 0)))),
        payableStatus: ln?.payableStatus || '',
        dueBarcode: cleanText(ln?.dueBarcode || '', 80),
        dueAt: cleanText(ln?.dueAt || '', 40),
      };
    });
  }

  const fallbackSourcing = SOURCING_MODES.includes(fin?.sourcing)
    ? fin.sourcing
    : (/^\s*انبار\s*(خودمان|ما|فروشگاه)\s*$/.test(String(order?.supplier || '')) ? 'warehouse' : 'supplier');

  return [
    {
      lineId: `${orderId}_ln_1`,
      orderId,
      name: cleanText(order?.product || 'کالای سفارش', 120),
      qty: 1,
      sourcing: fallbackSourcing,
      supplierId: fallbackSourcing === 'warehouse' ? null : fallbackSupplierId,
      ...(order?.supplier ? { supplier: cleanText(order.supplier, 80) } : {}),
      ...(order?.color ? { color: cleanText(order.color, 40) } : {}),
      ...(order?.size ? { size: cleanText(String(order.size), 24) } : {}),
      warehouseItemId: null,
      unitBuyPrice: fallbackBuy,
      orderedAmount: fallbackBuy,
      deliveryStateOverride: '',
      returnedQty: 0,
    },
  ];
}

/**
 * محاسبه‌ی وضعیت تحویل تک‌تک خطوط یک سفارش با تجمیع:
 * 1) رسیدهای تحویل به انبار (`supplierDeliveries`) — با پشتیبانی کامل تحویل جزئی (n از m عدد)
 * 2) ثبت بارکد پستی/رهگیری روی سفارش (`shipped_by_supplier`) — ایدمپوتنت (هرگز دوباره‌شماری نمی‌شود)
 * 3) مرجوعی/کنسلی پس از تحویل (`returned_to_supplier` / `cancelled`)
 */
export function computeOrderLinesDeliveryState(order, fin = {}, activeDeliveries = [], om = {}) {
  const lines = normalizeOrderPurchaseLines(order, fin);
  const isOrderCancelled = Boolean(om?.cancelled || order?.status === 'cancelled' || order?.status === 'canceled');
  // om.type='return' records a customer refund in CRM; it is not proof that goods
  // were returned to the supplier. Only explicit supplier-return records affect supplier debt.
  const isOrderReturned = Boolean(
    fin?.returnedToSupplierAt ||
    (Array.isArray(order?.returns) && order.returns.length > 0 && order.returns.every((rt) => rt?.returnedToSupplier === true))
  );
  const barcode = cleanText(String(order?.parcel?.barcode || order?.barcode || ''), 80);
  const barcodeDate = cleanText(order?.parcel?.date || order?.parcel?.shippedAt || fin?.supplierDueAt || order?.date || '', 20);

  // نگاشت تحویل‌های دستی بر اساس (orderId, lineId)
  const delivByLine = new Map();
  for (const d of activeDeliveries || []) {
    if (!d || d.deletedAt) continue;
    const computed = computeDeliveryPayableAmounts(d);
    for (const dl of computed.lines) {
      if (dl.orderId !== order.id) continue;
      const key = dl.lineId || `${order.id}_ln_1`;
      if (!delivByLine.has(key)) {
        delivByLine.set(key, {
          qty: 0,
          recordedAmount: 0,
          payableAmount: 0,
          deliveryIds: [],
          lastDate: '',
          modes: new Set(),
        });
      }
      const b = delivByLine.get(key);
      b.qty += dl.qtyDelivered;
      b.recordedAmount += dl.recordedAmount;
      b.payableAmount += dl.payableAmount;
      b.deliveryIds.push(d.id);
      if (d.deliveredAt && d.deliveredAt > b.lastDate) b.lastDate = d.deliveredAt;
      b.modes.add(d.mode || 'warehouse');
    }
  }

  // نگاشت بسته‌های خط‌محور برای تشخیص بدهی جداگانه‌ی هر خط/تأمین‌کننده
  const lineParcelMap = new Map();
  const hasMultiParcels = Array.isArray(order?.parcels) && order.parcels.length > 0;
  if (hasMultiParcels) {
    for (const prc of order.parcels) {
      if (!prc || !prc.barcode) continue;
      for (const lid of Array.isArray(prc.lineIds) ? prc.lineIds : []) {
        if (!lineParcelMap.has(String(lid))) lineParcelMap.set(String(lid), prc);
      }
    }
  }
  const hasPerLinePayableMeta = lines.some((l) => Boolean(l.dueBarcode || l.payableStatus));
  const useLineScopedBarcode = hasMultiParcels || hasPerLinePayableMeta;

  return lines.map((ln) => {
    const linePrc = lineParcelMap.get(ln.lineId) || null;
    const effectiveLineBc = ln.dueBarcode || linePrc?.barcode || '';
    const effectiveLineBcDate = linePrc?.date || ln.dueAt || barcodeDate;

    // خطوط انبار خودمان هیچ تعهد یا بدهی به تأمین‌کننده ایجاد نمی‌کنند
    if (ln.sourcing === 'warehouse') {
      return {
        ...ln,
        deliveredQty: 0,
        manualDeliveredQty: 0,
        barcodeDeliveredQty: 0,
        pendingQty: 0,
        deliveredRecordedAmount: 0,
        deliveredPayableAmount: 0,
        returnedAfterDeliveryAmount: 0,
        pendingDeliveryAmount: 0,
        netDueAmount: 0,
        deliveryIds: [],
        deliveredAt: '',
        deliveryState: isOrderCancelled ? 'cancelled' : (useLineScopedBarcode ? effectiveLineBc : barcode) ? 'shipped_by_supplier' : 'ordered',
        isWarehouse: true,
      };
    }

    const manual = delivByLine.get(ln.lineId) || {
      qty: 0,
      recordedAmount: 0,
      payableAmount: 0,
      deliveryIds: [],
      lastDate: '',
      modes: new Set(),
    };

    const manualQty = Math.min(ln.qty, manual.qty);
    // در سفارش‌های چندمحصولی/چندبارکدی، فقط خطوط دارای بارکد یا due خودشان due می‌شوند!
    // در سفارش‌های قدیمی (legacy)، رفتار سطح سفارش حفظ می‌شود.
    const hasBarcodeTrigger = useLineScopedBarcode
      ? Boolean(effectiveLineBc || ln.payableStatus === 'due' || ln.payableStatus === 'paid') && !isOrderCancelled
      : Boolean(barcode) && !isOrderCancelled;
    const isLegacyDue = !useLineScopedBarcode && !hasBarcodeTrigger && !isOrderCancelled && manualQty === 0 && (fin?.supplierPaid === true || fin?.supplierPayableStatus === 'due');
    const barcodeQty = (hasBarcodeTrigger || isLegacyDue) ? Math.max(0, ln.qty - manualQty) : 0;
    const barcodeAmount = barcodeQty * ln.unitBuyPrice;

    const totalDeliveredQty = Math.min(ln.qty, manualQty + barcodeQty);
    const deliveredRecordedAmount = manual.recordedAmount + barcodeAmount;
    const deliveredPayableAmount = manual.payableAmount + barcodeAmount;

    // محاسبه مرجوعی یا کنسلی بعد از تحویل (تعدیل کاهشی بدهی تأمین‌کننده)
    let returnedQty = ln.returnedQty;
    if (ln.deliveryStateOverride === 'returned_to_supplier' || isOrderReturned) {
      returnedQty = Math.max(returnedQty, totalDeliveredQty);
    } else if (isOrderCancelled && totalDeliveredQty > 0) {
      returnedQty = totalDeliveredQty;
    }
    returnedQty = Math.min(totalDeliveredQty, returnedQty);

    let returnedAfterDeliveryAmount = 0;
    if (returnedQty > 0 && totalDeliveredQty > 0) {
      if (returnedQty >= totalDeliveredQty) {
        returnedAfterDeliveryAmount = deliveredPayableAmount;
      } else {
        returnedAfterDeliveryAmount = Math.round((deliveredPayableAmount * returnedQty) / totalDeliveredQty);
      }
    }

    const netDueAmount = Math.max(0, deliveredPayableAmount - returnedAfterDeliveryAmount);
    const pendingQty = isOrderCancelled || isOrderReturned || ln.deliveryStateOverride === 'returned_to_supplier'
      ? 0
      : Math.max(0, ln.qty - totalDeliveredQty);
    const pendingDeliveryAmount = pendingQty * ln.unitBuyPrice;

    let deliveryState = 'ordered';
    if (isOrderCancelled) {
      deliveryState = 'cancelled';
    } else if (returnedQty > 0 && returnedQty >= totalDeliveredQty && totalDeliveredQty > 0) {
      deliveryState = 'returned_to_supplier';
    } else if (fin?.supplierPaid || ln.payableStatus === 'paid' || (!useLineScopedBarcode && fin?.supplierPayableStatus === 'paid')) {
      deliveryState = totalDeliveredQty > 0 ? 'settled' : 'ordered';
    } else if (manualQty > 0 && barcodeQty === 0) {
      deliveryState = 'delivered_to_warehouse';
    } else if (barcodeQty > 0) {
      deliveryState = 'shipped_by_supplier';
    } else if (manualQty > 0) {
      deliveryState = 'delivered_to_warehouse';
    }

    return {
      ...ln,
      deliveredQty: totalDeliveredQty,
      manualDeliveredQty: manualQty,
      barcodeDeliveredQty: barcodeQty,
      barcodeDeliveredAmount: barcodeAmount,
      returnedQty,
      pendingQty,
      deliveredRecordedAmount,
      deliveredPayableAmount,
      returnedAfterDeliveryAmount,
      pendingDeliveryAmount,
      netDueAmount,
      deliveryIds: manual.deliveryIds,
      deliveredAt: manual.lastDate || (barcodeQty > 0 ? effectiveLineBcDate : ''),
      deliveryState,
      isWarehouse: false,
    };
  });
}

/**
 * محاسبه‌ی دفتر معین کامل همه‌ی تأمین‌کنندگان (گام ۶)
 *
 * تفکیک قطعی دو عدد برای هر تأمین‌کننده:
 * - `totalOrdered` (الف): کل سفارش‌های ثبت‌شده (تعهد کلی)
 * - `totalDelivered` (ب): تحویل‌گرفته / ارسال‌شده با بارکد
 * - `pendingDelivery`: در انتظار تحویل (`totalOrdered - deliveredRecorded`)
 * - `totalPaid`: پرداختی‌های ما به تأمین‌کننده
 * - `dueBalance` / `balance`: مانده قابل تسویه (`openingBalance + totalDelivered - totalReturnedAfterDelivery - totalPaid`)
 */
export function computeSupplierLedgersV6(orders, accData, omMap = {}, { calcOrderProfitFn = null } = {}) {
  const map = new Map();
  const nameToId = new Map();

  const dirList = Array.isArray(accData?.supplierDirectory) ? accData.supplierDirectory : [];
  const accSuppliers = Array.isArray(accData?.suppliers) ? accData.suppliers : [];

  for (const sup of accSuppliers.filter((s) => s && !s.deletedAt)) {
    const openBal = roundInt(sup.openingBalance || 0);
    const entry = {
      ...sup,
      openingBalance: openBal,
      totalOrdered: 0,
      totalPurchases: 0, // alias برای سازگاری با کدهای قبلی
      totalDelivered: 0,
      totalDeliveredRecorded: 0,
      totalReturnedAfterDelivery: 0,
      pendingDelivery: 0,
      totalPaid: 0,
      totalReceivedFromSupplier: 0,
      totalSupplierChargesShare: 0,
      totalSupplierChargesCost: 0,
      supplierChargesCount: 0,
      totalPostagePayable: 0,
      postageParcelsCount: 0,
      cancellationChargesCount: 0,
      cancelledOrdersCount: 0,
      dueBalance: openBal,
      balance: openBal, // alias = مانده قابل تسویه (فقط تحویل‌شده + هزینه ارسال − پرداختی)
      ordersCount: 0,
      deliveredLinesCount: 0,
      pendingLinesCount: 0,
      returnCount: 0,
      profit: 0,
      unpaidOrders: [],
      pendingDeliveryLines: [],
      deliveredLines: [],
      deliveries: [],
      unpaidDeliveries: [],
      charges: [],
      postageEntries: [],
      unpaidPostageEntries: [],
    };
    map.set(sup.id, entry);
    const mainKey = normalizeSupplierKey(sup.name);
    if (mainKey && !nameToId.has(mainKey)) nameToId.set(mainKey, sup.id);
    if (Array.isArray(sup.aliases)) {
      for (const al of sup.aliases) {
        const ak = normalizeSupplierKey(al);
        if (ak && !nameToId.has(ak)) nameToId.set(ak, sup.id);
      }
    }
  }

  const ensureSupplier = (supId, fallbackName) => {
    if (supId && map.has(supId)) return map.get(supId);
    const resolved = resolveSupplier({ supplierId: supId || '', supplier: fallbackName || '' }, dirList, accSuppliers);
    if (resolved && !resolved.isSelf && !resolved.isWarehouse) {
      if (map.has(resolved.id)) return map.get(resolved.id);
      const byResolvedKey = nameToId.get(normalizeSupplierKey(resolved.name));
      if (byResolvedKey && map.has(byResolvedKey)) return map.get(byResolvedKey);
    }
    const legacyFromId = extractLegacySupplierIdName(supId || '');
    const normName = normalizeSupName(resolved?.name || fallbackName || legacyFromId);
    const byNameId = nameToId.get(normalizeSupplierKey(normName));
    if (byNameId && map.has(byNameId)) return map.get(byNameId);
    const dynId =
      resolved && !resolved.isSelf && !resolved.isWarehouse
        ? resolved.id
        : (supId && !String(supId).startsWith('dyn_') && !String(supId).startsWith('sup_name_')
            ? supId
            : (makeDeterministicSupplierId(normName) || `dyn_${normName}`));
    if (!map.has(dynId)) {
      map.set(dynId, {
        id: dynId,
        name: normName,
        phone: '',
        ...(resolved ? { active: resolved.active !== false, hasAccount: Boolean(resolved.hasAccount) } : {}),
        openingBalance: 0,
        totalOrdered: 0,
        totalPurchases: 0,
        totalDelivered: 0,
        totalDeliveredRecorded: 0,
        totalReturnedAfterDelivery: 0,
        pendingDelivery: 0,
        totalPaid: 0,
        totalReceivedFromSupplier: 0,
        totalSupplierChargesShare: 0,
        totalSupplierChargesCost: 0,
        supplierChargesCount: 0,
        totalPostagePayable: 0,
        postageParcelsCount: 0,
        cancellationChargesCount: 0,
        cancelledOrdersCount: 0,
        dueBalance: 0,
        balance: 0,
        ordersCount: 0,
        deliveredLinesCount: 0,
        pendingLinesCount: 0,
        returnCount: 0,
        profit: 0,
        unpaidOrders: [],
        pendingDeliveryLines: [],
        deliveredLines: [],
        deliveries: [],
        unpaidDeliveries: [],
        charges: [],
        postageEntries: [],
        unpaidPostageEntries: [],
      });
      nameToId.set(normalizePersian(normName), dynId);
    }
    return map.get(dynId);
  };

  const activeDeliveries = (accData?.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
  const deliveriesById = new Map(activeDeliveries.map((d) => [d.id, d]));
  const allPayments = (accData?.payments || []).filter((p) => p && !p.deletedAt);
  const activePayments = allPayments.filter((p) => p.kind === 'supplier');
  const activeRefunds = allPayments.filter((p) => p.kind === 'supplier_refund');
  const activeOrders = (orders || []).filter((o) => o && !o.archived);
  const activeOrderById = new Map(activeOrders.map((o) => [o.id, o]));

  // نگاشت پرداخت‌های تخصیص‌یافته به هر deliveryId، orderId و postagePayableId
  const paidByDeliveryId = new Map();
  const paidByOrderId = new Map();
  const paidByPostageId = new Map();
  const paidOrderIdsFromPayments = new Set();
  for (const p of activePayments) {
    for (const al of p.allocations || []) {
      const alAmt = Math.max(0, roundInt(al?.amount));
      if (al?.deliveryId) {
        paidByDeliveryId.set(al.deliveryId, (paidByDeliveryId.get(al.deliveryId) || 0) + alAmt);
        const deliv = deliveriesById.get(al.deliveryId);
        for (const dl of deliv?.lines || []) {
          if (dl?.orderId) paidOrderIdsFromPayments.add(dl.orderId);
        }
        for (const oid of deliv?.orderIds || []) {
          if (oid) paidOrderIdsFromPayments.add(oid);
        }
      }
      if (al?.postagePayableId && alAmt > 0) {
        paidByPostageId.set(al.postagePayableId, (paidByPostageId.get(al.postagePayableId) || 0) + alAmt);
      }
      if (al?.orderId) {
        paidOrderIdsFromPayments.add(al.orderId);
        if (alAmt > 0) {
          paidByOrderId.set(al.orderId, (paidByOrderId.get(al.orderId) || 0) + alAmt);
        }
      }
    }
  }

  // ۱) پردازش همه‌ی سفارش‌های فعال و خطوط تأمین‌کننده
  const touchedOrderBySup = new Set();
  const lineReturnStateByKey = new Map();
  const paidOrderCreditRemaining = new Map(paidByOrderId);

  for (const o of activeOrders) {
    const om = omMap?.[o.id] || {};
    const fin = accData?.orderFin?.[o.id] || {};
    const isCancelled = Boolean(om.cancelled || o.status === 'cancelled' || o.status === 'canceled');
    if (om.depositOnly) continue;

    const lineStates = computeOrderLinesDeliveryState(o, fin, activeDeliveries, om);
    const orderProfit = typeof calcOrderProfitFn === 'function' ? roundInt(calcOrderProfitFn(o, fin, om)) : 0;

    const isMultiLineOrd = lineStates.length > 1;
    for (const ln of lineStates) {
      if (ln.isWarehouse) continue; // انبار خودمان هیچ بدهی تأمین‌کننده ندارد
      const fallbackLineSupName = isMultiLineOrd ? (ln.supplier || '') : (ln.supplier || o.supplier || '');
      // اگر سفارش بدون قیمت خرید و بدون نام تأمین‌کننده است (فروش هوایی بدون تأمین‌کننده) از ایجاد تأمین‌کننده جعلی پرهیز شود
      if (ln.orderedAmount <= 0 && !ln.supplierId && !fallbackLineSupName) continue;

      const sup = ensureSupplier(ln.supplierId, fallbackLineSupName);
      const ordSupKey = `${sup.id}:${o.id}`;
      if (!touchedOrderBySup.has(ordSupKey)) {
        touchedOrderBySup.add(ordSupKey);
        if (!isCancelled) {
          sup.ordersCount += 1;
          sup.profit += orderProfit;
          const hasSupplierReturn = lineStates.some((lineState) => {
            const lineSupplierId = cleanText(lineState.supplierId || '', 80);
            const sameSupplier = lineSupplierId && sup.id
              ? lineSupplierId === sup.id
              : normalizeSupName(lineState.supplier || o.supplier || '') === normalizeSupName(sup.name || '');
            return sameSupplier && (Number(lineState.returnedQty || 0) > 0 || lineState.deliveryState === 'returned_to_supplier');
          });
          if (hasSupplierReturn) sup.returnCount += 1;
        } else {
          sup.cancelledOrdersCount += 1;
        }
      }

      if (!isCancelled) {
        sup.totalOrdered += ln.orderedAmount;
        sup.totalPurchases = sup.totalOrdered;
      }

      lineReturnStateByKey.set(`${o.id}::${ln.lineId}`, {
        isCancelled,
        deliveryState: ln.deliveryState,
        deliveredQty: ln.deliveredQty,
        returnedQty: ln.returnedQty,
      });

      const hasSeparatePaymentDoc = paidOrderIdsFromPayments.has(o.id);
      const legacyPaidAmt = ln.orderedAmount > 0
        ? ln.orderedAmount
        : Math.max(0, roundInt(fin?.buy ?? o?.accounting?.buyCost ?? 0));

      // اگر با تیک قدیمی پرداخت شده (بدون سند payment جدا)، حتی در کنسلی یا مرجوعی کامل باید «طلب ما» حفظ شود
      if (fin.supplierPaid && !hasSeparatePaymentDoc && legacyPaidAmt > 0) {
        sup.totalPaid += legacyPaidAmt;
      }

      if (ln.deliveredPayableAmount > 0) {
        sup.totalDelivered += ln.deliveredPayableAmount;
        sup.totalDeliveredRecorded += ln.deliveredRecordedAmount;
        sup.totalReturnedAfterDelivery += ln.returnedAfterDeliveryAmount;
        sup.deliveredLinesCount += 1;
        sup.deliveredLines.push({
          orderId: o.id,
          code: o.code,
          date: o.date,
          deliveredAt: ln.deliveredAt,
          lineId: ln.lineId,
          product: ln.name || o.product,
          orderedQty: ln.qty,
          deliveredQty: ln.deliveredQty,
          returnedQty: ln.returnedQty,
          unitBuyPrice: ln.unitBuyPrice,
          deliveredPayableAmount: ln.deliveredPayableAmount,
          returnedAfterDeliveryAmount: ln.returnedAfterDeliveryAmount,
          netDueAmount: ln.netDueAmount,
          deliveryState: ln.deliveryState,
          deliveryIds: ln.deliveryIds,
        });

        if (ln.netDueAmount > 0 && !fin.supplierPaid && !isCancelled) {
          const availCredit = paidOrderCreditRemaining.get(o.id) || 0;
          const paidApplied = Math.min(ln.netDueAmount, availCredit);
          if (paidApplied > 0) paidOrderCreditRemaining.set(o.id, availCredit - paidApplied);
          const remAmt = Math.max(0, ln.netDueAmount - paidApplied);
          if (remAmt > 0) {
            sup.unpaidOrders.push({
              orderId: o.id,
              lineId: ln.lineId,
              code: o.code,
              date: o.date,
              deliveredAt: ln.deliveredAt,
              product: ln.name || o.product,
              buy: ln.netDueAmount,
              paidAmount: paidApplied,
              remainingAmount: remAmt,
              settlementStatus: paidApplied > 0 ? 'partial' : 'unpaid',
              deliveryState: ln.deliveryState,
            });
          }
        }
      }

      if (ln.pendingQty > 0 && !isCancelled) {
        sup.pendingDelivery += ln.pendingDeliveryAmount;
        sup.pendingLinesCount += 1;
        sup.pendingDeliveryLines.push({
          orderId: o.id,
          code: o.code,
          date: o.date,
          customerName: o.customerName || '',
          lineId: ln.lineId,
          product: ln.name || o.product,
          orderedQty: ln.qty,
          deliveredQty: ln.deliveredQty,
          pendingQty: ln.pendingQty,
          unitBuyPrice: ln.unitBuyPrice,
          pendingAmount: ln.pendingDeliveryAmount,
          deliveryState: ln.deliveryState,
        });
      }
    }
  }

  // ۲) فهرست رسیدهای تحویل (`supplierDeliveries`) با کسر دقیق مرجوعی و کنسلی از مانده قابل تسویه
  for (const d of activeDeliveries) {
    const sup = ensureSupplier(d.supplierId, '');
    const calc = computeDeliveryPayableAmounts(d);
    let returnedAmount = 0;
    let cancelledCount = 0;
    let returnedCount = 0;

    for (const dl of calc.lines) {
      const ord = activeOrderById.get(dl.orderId);
      const om = omMap?.[dl.orderId] || {};
      const lState = lineReturnStateByKey.get(`${dl.orderId}::${dl.lineId}`);
      const isCancelled = Boolean(
        lState?.isCancelled ||
        !ord ||
        om?.cancelled ||
        ord?.status === 'cancelled' ||
        ord?.status === 'canceled'
      );
      if (isCancelled) {
        cancelledCount += 1;
        returnedAmount += dl.payableAmount;
      } else if (lState?.deliveryState === 'returned_to_supplier') {
        returnedCount += 1;
        returnedAmount += dl.payableAmount;
      } else if (lState && lState.returnedQty > 0 && lState.deliveredQty > 0) {
        returnedCount += 1;
        const retShare = lState.returnedQty >= lState.deliveredQty
          ? dl.payableAmount
          : Math.round((dl.payableAmount * Math.min(dl.qtyDelivered, lState.returnedQty)) / Math.max(1, lState.deliveredQty));
        returnedAmount += retShare;
      }
    }

    returnedAmount = Math.min(calc.payableTotal, Math.max(0, returnedAmount));
    const effectivePayable = Math.max(0, calc.payableTotal - returnedAmount);
    const paidAlloc = paidByDeliveryId.get(d.id) || 0;
    const remaining = Math.max(0, effectivePayable - paidAlloc);

    let settlementStatus;
    if (calc.payableTotal > 0 && effectivePayable === 0) {
      settlementStatus = cancelledCount > 0 && returnedCount === 0 ? 'cancelled' : 'returned';
    } else if (effectivePayable <= 0 || remaining === 0) {
      settlementStatus = 'paid';
    } else if (paidAlloc > 0) {
      settlementStatus = 'partial';
    } else {
      settlementStatus = 'unpaid';
    }

    const item = {
      ...d,
      recordedTotal: calc.recordedTotal,
      payableTotal: calc.payableTotal,
      returnedAmount,
      effectivePayable,
      paidAllocated: paidAlloc,
      remainingAmount: remaining,
      settlementStatus,
    };
    sup.deliveries.push(item);
    if (remaining > 0 && settlementStatus !== 'returned' && settlementStatus !== 'cancelled') {
      sup.unpaidDeliveries.push(item);
    }
  }

  // ۳) پرداخت‌های ثبت‌شده به تأمین‌کنندگان (`kind === 'supplier'`) و دریافت وجه از تأمین‌کننده (`kind === 'supplier_refund'`)
  for (const p of activePayments) {
    const sup = map.get(p.supplierId);
    if (!sup) continue;
    const amt = Math.max(0, roundInt(p.amount));
    sup.totalPaid += amt;
  }
  for (const p of activeRefunds) {
    const sup = map.get(p.supplierId);
    if (!sup) continue;
    const amt = Math.max(0, roundInt(p.amount));
    sup.totalReceivedFromSupplier += amt;
  }

  // ۳-ب) هزینه و جریمه‌های ثبت‌شده برای تأمین‌کننده (`supplierCharges` — فقط ثبت‌شده‌های غیرباطل از بدهی کم می‌شوند)
  for (const ch of accData?.supplierCharges || []) {
    if (!ch || ch.deletedAt) continue;
    const sup = map.get(ch.supplierId) || ensureSupplier(ch.supplierId, ch.supplierName || '');
    if (!sup) continue;
    sup.charges.push({ ...ch });
    if (ch.status !== 'voided') {
      const share = Math.max(0, roundInt(ch.supplierShare));
      const cost = Math.max(0, roundInt(ch.totalCost));
      sup.totalSupplierChargesShare += share;
      sup.totalSupplierChargesCost += cost;
      sup.supplierChargesCount += 1;
      if (ch.reason === 'cancellation') sup.cancellationChargesCount += 1;
    }
  }

  // ۳-ج) بدهی هزینه ارسال پستی مرسوله‌ها (`supplierPostagePayables` — نه خرید کالا است و نه کسر از تأمین‌کننده)
  for (const pp of accData?.supplierPostagePayables || []) {
    if (!pp || pp.deletedAt) continue;
    if (!pp.supplierId || pp.supplierId === 'self') continue;
    const amt = Math.max(0, roundInt(pp.amount));
    if (amt <= 0) continue;
    const sup = map.get(pp.supplierId) || ensureSupplier(pp.supplierId, '');
    if (!sup) continue;
    const paidAlloc = paidByPostageId.get(pp.id) || 0;
    const remaining = Math.max(0, amt - paidAlloc);
    const settlementStatus = remaining === 0 ? 'paid' : paidAlloc > 0 ? 'partial' : 'unpaid';
    const entry = {
      ...pp,
      amount: amt,
      paidAllocated: paidAlloc,
      remainingAmount: remaining,
      settlementStatus,
      entryType: 'postage',
    };
    sup.postageEntries.push(entry);
    sup.totalPostagePayable += amt;
    sup.postageParcelsCount += 1;
    if (remaining > 0) sup.unpaidPostageEntries.push(entry);
  }

  // ۴) محاسبه مانده نهایی قابل تسویه برای هر تأمین‌کننده:
  // مانده‌ی تأمین‌کننده = مانده‌ی اول + تحویل‌شده − برگشتی + هزینه ارسال پستی − پرداختی + دریافتی از او − سهم هزینه‌ها
  const list = Array.from(map.values())
    .map((s) => {
      const dueBalance =
        s.openingBalance +
        s.totalDelivered -
        s.totalReturnedAfterDelivery +
        s.totalPostagePayable -
        s.totalPaid +
        s.totalReceivedFromSupplier -
        s.totalSupplierChargesShare;
      s.deliveries.sort((a, b) => String(b.deliveredAt || '').localeCompare(String(a.deliveredAt || '')));
      s.unpaidDeliveries.sort((a, b) => String(a.deliveredAt || '').localeCompare(String(b.deliveredAt || '')));
      s.postageEntries.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt || 0) - Number(a.createdAt || 0)));
      s.unpaidPostageEntries.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.createdAt || 0) - Number(b.createdAt || 0)));
      s.unpaidOrders.sort((a, b) => String(a.deliveredAt || a.date || '').localeCompare(String(b.deliveredAt || b.date || '')));
      s.charges.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt || 0) - Number(a.createdAt || 0)));
      return {
        ...s,
        dueBalance,
        balance: dueBalance,
        returnRateBp: s.ordersCount > 0 ? Math.round((s.returnCount / s.ordersCount) * 10000) : 0,
      };
    })
    .sort((a, b) => b.dueBalance - a.dueBalance || b.totalOrdered - a.totalOrdered);

  return list;
}

/**
 * تخصیص FIFO (یا دستی انتخابی) مبلغ پرداختی به رسیدهای تحویل تسویه‌نشده (پشتیبانی از پرداخت جزئی و پیش‌پرداخت)
 */
export function allocateSupplierPaymentFIFO(paymentAmount, unpaidDeliveries = [], unpaidPostageEntries = []) {
  let rem = Math.max(0, roundInt(paymentAmount));
  const combined = [
    ...(unpaidDeliveries || [])
      .filter((d) => d && d.settlementStatus !== 'returned' && d.settlementStatus !== 'cancelled')
      .map((d) => ({
        isPostage: d.entryType === 'postage' || Boolean(d.postagePayableId),
        id: d.id || d.postagePayableId,
        sortDate: String(d.deliveredAt || d.date || ''),
        openAmt: Math.max(0, roundInt(d.remainingAmount ?? d.effectivePayable ?? d.payableTotal ?? d.amount ?? 0)),
      })),
    ...(unpaidPostageEntries || [])
      .filter((pp) => pp && !pp.deletedAt)
      .map((pp) => ({
        isPostage: true,
        id: pp.id,
        sortDate: String(pp.date || ''),
        openAmt: Math.max(0, roundInt(pp.remainingAmount ?? pp.amount ?? 0)),
      })),
  ].sort((a, b) => a.sortDate.localeCompare(b.sortDate));

  const seenKeys = new Set();
  const allocations = [];
  for (const item of combined) {
    if (rem <= 0) break;
    if (!item.id || item.openAmt <= 0) continue;
    const dedupKey = `${item.isPostage ? 'p' : 'd'}:${item.id}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    const take = Math.min(rem, item.openAmt);
    allocations.push({
      ...(item.isPostage ? { postagePayableId: item.id } : { deliveryId: item.id }),
      amount: take,
      expectedRemaining: item.openAmt,
      fullySettled: take >= item.openAmt,
    });
    rem -= take;
  }
  return {
    allocations,
    allocatedTotal: Math.max(0, roundInt(paymentAmount)) - rem,
    unallocatedAmount: rem,
  };
}

/**
 * تخصیص FIFO مبلغ پرداختی به سفارش‌های تحویل‌شده‌ی تسویه‌نشده (پشتیبانی از پرداخت جزئی)
 */
export function allocateSupplierOrdersFIFO(paymentAmount, unpaidOrders = []) {
  let rem = Math.max(0, roundInt(paymentAmount));
  const sorted = [...(unpaidOrders || [])].sort((a, b) =>
    String(a.deliveredAt || a.date || '').localeCompare(String(b.deliveredAt || b.date || ''))
  );
  const allocations = [];
  for (const o of sorted) {
    if (rem <= 0) break;
    const openAmt = Math.max(0, roundInt(o.remainingAmount ?? o.buy ?? 0));
    if (openAmt <= 0) continue;
    const take = Math.min(rem, openAmt);
    allocations.push({
      orderId: o.orderId,
      lineId: o.lineId || '',
      amount: take,
      expectedRemaining: openAmt,
      fullySettled: take >= openAmt,
    });
    rem -= take;
  }
  return {
    allocations,
    allocatedTotal: Math.max(0, roundInt(paymentAmount)) - rem,
    unallocatedAmount: rem,
  };
}

/**
 * ساخت اعلان‌های تجمیع‌شده‌ی روزانه‌ی «قابل تسویه شدن با تأمین‌کننده» (ایدمپوتنت به ازای هر تأمین‌کننده و روز)
 */
export function buildDailySupplierDueNotifications(orders, accData, omMap = {}, { date = '' } = {}) {
  const targetDate = date ? (parseJalaliV6(date)?.iso || date) : toJalaliISO();
  const ledgers = computeSupplierLedgersV6(orders, accData, omMap);
  const notifications = [];

  for (const sup of ledgers) {
    let dueTodayAmount = 0;
    let dueTodayCount = 0;
    let returnedTodayAmount = 0;

    for (const ln of sup.deliveredLines) {
      if (ln.deliveredAt === targetDate) {
        dueTodayAmount += ln.deliveredPayableAmount;
        dueTodayCount += 1;
      }
      if (ln.returnedAfterDeliveryAmount > 0) {
        const fin = accData?.orderFin?.[ln.orderId];
        if (!fin?.returnedToSupplierAt || fin.returnedToSupplierAt === targetDate) {
          returnedTodayAmount += ln.returnedAfterDeliveryAmount;
        }
      }
    }

    if (dueTodayAmount > 0) {
      notifications.push({
        id: `sup_due_${sup.id}_${targetDate.replace(/\//g, '')}`,
        type: 'supplier_due_daily',
        date: targetDate,
        supplierId: sup.id,
        supplierName: sup.name,
        amount: dueTodayAmount,
        linesCount: dueTodayCount,
        text: `${faNumber(dueTodayAmount)} تومان با تأمین‌کننده «${sup.name}» قابل تسویه شد (${faNumber(dueTodayCount)} قلم).`,
      });
    }

    if (returnedTodayAmount > 0) {
      notifications.push({
        id: `sup_ret_${sup.id}_${targetDate.replace(/\//g, '')}`,
        type: 'supplier_return_adjust',
        date: targetDate,
        supplierId: sup.id,
        supplierName: sup.name,
        amount: returnedTodayAmount,
        text: `تعدیل مرجوعی/کنسلی پس از تحویل: ${faNumber(returnedTodayAmount)} تومان از بدهی «${sup.name}» کسر شد.`,
      });
    }
  }

  return notifications;
}

/**
 * گزارش «تعهد باز» (سفارش داده‌شده و هنوز تحویل‌نگرفته) برای مدیریت جریان نقدی
 */
export function computeOpenCommitmentReport(supplierLedgers = []) {
  let totalOrdered = 0;
  let totalDelivered = 0;
  let totalPendingDelivery = 0;
  let totalPaid = 0;
  let totalDueBalance = 0;
  const bySupplier = [];

  for (const s of supplierLedgers || []) {
    totalOrdered += s.totalOrdered || 0;
    totalDelivered += s.totalDelivered || 0;
    totalPendingDelivery += s.pendingDelivery || 0;
    totalPaid += s.totalPaid || 0;
    totalDueBalance += s.dueBalance || 0;
    if ((s.pendingDelivery || 0) > 0 || (s.dueBalance || 0) > 0 || (s.totalOrdered || 0) > 0) {
      bySupplier.push({
        supplierId: s.id,
        supplierName: s.name,
        totalOrdered: s.totalOrdered || 0,
        totalDelivered: s.totalDelivered || 0,
        pendingDelivery: s.pendingDelivery || 0,
        totalPaid: s.totalPaid || 0,
        dueBalance: s.dueBalance || 0,
        deliveredRatioBp: s.totalOrdered > 0 ? Math.round(((s.totalDeliveredRecorded || 0) / s.totalOrdered) * 10000) : 0,
        pendingLinesCount: s.pendingLinesCount || 0,
      });
    }
  }

  return {
    totals: {
      totalOrdered,
      totalDelivered,
      totalPendingDelivery,
      totalPaid,
      totalDueBalance,
      deliveredRatioBp: totalOrdered > 0 ? Math.round((totalDelivered / totalOrdered) * 10000) : 0,
    },
    bySupplier: bySupplier.sort((a, b) => b.pendingDelivery - a.pendingDelivery),
  };
}

export const SupplierDelivery = Object.freeze({
  DELIVERY_STATES,
  DELIVERY_MODES,
  DELIVERY_MODE_LABELS,
  ATTACHMENT_KINDS,
  ATTACHMENT_KIND_LABELS,
  DELIVERY_STATE_LABELS,
  INVOICE_VARIANCE_BASES,
  validateSupplierDelivery,
  computeDeliveryPayableAmounts,
  normalizeOrderPurchaseLines,
  computeOrderLinesDeliveryState,
  computeSupplierLedgersV6,
  allocateSupplierPaymentFIFO,
  allocateSupplierOrdersFIFO,
  buildDailySupplierDueNotifications,
  computeOpenCommitmentReport,
});
