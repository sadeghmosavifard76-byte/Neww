/**
 * موتور خالص لیست ارسال به تأمین‌کننده (گام ۸) و صورت‌حساب تأمین‌کننده (گام ۷)
 *
 * اصول امنیتی و حریم خصوصی قطعی:
 * 1) بدون وابستگی به DOM یا window (کاملاً خالص و تست‌پذیر در Node و مرورگر).
 * 2) قیمت فروش مشتری (`order.amount`) هرگز در هیچ‌کدام از خروجی‌های لیست ارسال
 *    (خلاصه، جزئیات، متن واتساپ، CSV یا PDF) قرار نمی‌گیرد.
 * 3) در حالت `summary` هیچ کد سفارش و هیچ اطلاعات مشتری وجود ندارد.
 * 4) در حالت `detailed` اطلاعات مشتری به‌صورت پیش‌فرض خاموش است و فقط با اجازه نقش
 *    و انتخاب صریح کاربر نمایش داده می‌شود؛ قیمت خرید نیز فقط برای نقش مجاز `acc.supplier` مجاز است.
 * 5) خطوط مربوط به انبار خودمان (`sourcing === 'warehouse'`) و خطوط کنسل/بایگانی حذف می‌شوند.
 * 6) جلوگیری از ارسال تکراری خط کالا در چند لیست، مگر با تأیید و ثبت دلیل در ممیزی.
 */

import { cleanText, sanitizeCsvCell, safeUrl } from './security.js';
import { faNumber, faOrderCode, normalizePersian, toJalaliISO, toLatinDigits } from './jalali.js';
import { normalizeSupplierName } from './crmEngine.js';
import { SupplierDelivery, computeOrderLinesDeliveryState, normalizeOrderPurchaseLines } from './supplierDelivery.js';
import { SUPPLIER_CHARGE_REASON_LABELS } from './accountingModelV6.js';
import { DEFAULT_CARRIERS } from './carriers.js';
import { resolveSupplier, normalizeSupplierKey, makeDeterministicSupplierId } from './supplierDirectory.js';

export const DISPATCH_MODES = Object.freeze(['summary', 'detailed']);
export const DISPATCH_MODE_LABELS = Object.freeze({
  summary: 'خلاصه تجمیعی (بدون سفارش و مشتری)',
  detailed: 'با جزئیات سفارش',
});

export const DISPATCH_DELIVERY_MODES = Object.freeze(['supplier_ships', 'to_us']);
export const DISPATCH_DELIVERY_MODE_LABELS = Object.freeze({
  supplier_ships: 'ارسال مستقیم تأمین‌کننده برای مشتری',
  to_us: 'ارسال به ما (انبار / فروشگاه)',
});

export const DISPATCH_TO_US_SUBMODES = Object.freeze(['warehouse_dropoff', 'post_to_us', 'freight_to_us']);
export const DISPATCH_TO_US_SUBMODE_LABELS = Object.freeze({
  warehouse_dropoff: 'تحویل حضوری به انبار ما',
  post_to_us: 'ارسال پستی به ما',
  freight_to_us: 'باربری کارتنی (ورودی از تأمین‌کننده به ما)',
});

/** تشخیص محموله ورودی از تأمین‌کننده به ما (هرگز نباید در مرسوله‌های مشتری ثبت شود) */
export function isInboundSupplierFreight(record) {
  if (!record || typeof record !== 'object') return false;
  return Boolean(
    record.direction === 'inbound' ||
      (record.deliveryMode === 'to_us' && record.toUsSubMode === 'freight_to_us') ||
      record.mode === 'freight'
  );
}

export const DISPATCH_STATUSES = Object.freeze([
  'draft',
  'sent',
  'confirmed_by_supplier',
  'received_pending_check',
  'checked',
  'shipped',
  'cancelled',
]);

export const DISPATCH_STATUS_LABELS = Object.freeze({
  draft: 'پیش‌نویس',
  sent: 'ارسال‌شده به تأمین‌کننده',
  confirmed_by_supplier: 'تأیید تأمین‌کننده',
  received_pending_check: 'دریافت در انبار · در انتظار کنترل',
  checked: 'دریافت و کنترل شد',
  shipped: 'ارسال نهایی به مشتری',
  cancelled: 'لغوشده',
});

export const DISPATCH_CARRIERS = Object.freeze(
  DEFAULT_CARRIERS.map((c) => ({ id: c.id, label: c.label }))
);

export function sanitizeFileName(rawName, fallback = 'emperor-export') {
  const cleaned = String(rawName || '')
    .replace(/\.\./g, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function buildSafeCsvText(headers, rows) {
  const hLine = (headers || []).map(sanitizeCsvCell).join(',');
  const body = (rows || []).map((r) => (r || []).map(sanitizeCsvCell).join(','));
  return '\uFEFF' + [hLine, ...body].join('\r\n');
}

function findSupplierIdForLine(line, order, accData, { isMultiLine = false } = {}) {
  const dir = Array.isArray(accData?.supplierDirectory) ? accData.supplierDirectory : [];
  const suppliers = Array.isArray(accData?.suppliers) ? accData.suppliers : [];
  const supNameRaw = line?.supplier || (isMultiLine ? '' : (order?.supplier || ''));
  const resolved = resolveSupplier({ supplierId: line?.supplierId || '', supplier: supNameRaw }, dir, suppliers);
  if (resolved && !resolved.isSelf && !resolved.isWarehouse) return resolved.id;
  if (line?.supplierId) return line.supplierId;
  const supName = normalizeSupplierName(supNameRaw);
  const normTarget = normalizeSupplierKey(supName);
  if (normTarget) return makeDeterministicSupplierId(supName);
  return 'sup_name_unknown';
}

/**
 * استخراج فهرست خطوط واجد شرایط برای ارسال به تأمین‌کننده
 * - فقط `sourcing === 'supplier'`
 * - حذف سفارش‌های بایگانی، لغو یا مرجوع‌شده
 * - حذف خطوط تماماً تحویل‌شده یا کنسل‌شده
 * - تشخیص خطوطی که قبلاً در یک لیست ارسال فعال ثبت شده‌اند
 */
export function collectDispatchEligibleLines(
  orders = [],
  accData = {},
  omMap = {},
  { supplierId = '', includeAlreadyDispatched = false } = {}
) {
  const dispatches = Array.isArray(accData?.supplierDispatches) ? accData.supplierDispatches : [];
  const activeDeliveries = Array.isArray(accData?.supplierDeliveries)
    ? accData.supplierDeliveries.filter((d) => d && !d.deletedAt)
    : [];
  const suppliersById = new Map((accData?.suppliers || []).filter((s) => s && !s.deletedAt).map((s) => [s.id, s]));

  const dispatchedLineMap = new Map();
  for (const d of dispatches) {
    if (!d || d.deletedAt || d.status === 'cancelled') continue;
    for (const lid of d.lineIds || []) {
      if (!dispatchedLineMap.has(lid)) dispatchedLineMap.set(lid, []);
      dispatchedLineMap.get(lid).push({
        dispatchId: d.id,
        sentAt: d.sentAt || '',
        status: d.status || 'sent',
        deliveryMode: d.deliveryMode || 'supplier_ships',
      });
    }
  }

  const eligible = [];
  for (const order of orders || []) {
    if (!order || !order.id || order.archived) continue;
    const om = omMap?.[order.id] || {};
    if (om.del || om.cancelled || om.type === 'return') continue;
    if (order.status === 'cancelled' || order.status === 'canceled') continue;

    const fin = accData?.orderFin?.[order.id] || {};
    const states = computeOrderLinesDeliveryState(order, fin, activeDeliveries, om);
    const rawLines = normalizeOrderPurchaseLines(order, fin);

    const isMultiLine = rawLines.length > 1;
    for (let i = 0; i < states.length; i += 1) {
      const st = states[i];
      const raw = rawLines[i] || st;
      if (st.sourcing !== 'supplier') continue;
      if (st.deliveryState === 'cancelled' || st.deliveryState === 'returned_to_supplier') continue;
      if ((st.pendingQty || 0) <= 0 && st.deliveryState !== 'ordered') continue;

      const resolvedSupId = findSupplierIdForLine(raw, order, accData, { isMultiLine });
      if (supplierId && resolvedSupId !== supplierId) continue;

      const prevDispatches = dispatchedLineMap.get(st.lineId) || [];
      const alreadyDispatched = prevDispatches.length > 0;
      if (alreadyDispatched && !includeAlreadyDispatched) continue;

      const supObj = suppliersById.get(resolvedSupId);
      const lnColor = cleanText(raw.color ?? (isMultiLine ? '' : (order.color || '')), 40);
      const lnSize = cleanText(String(raw.size ?? (isMultiLine ? '' : (order.size || ''))), 24);
      eligible.push({
        orderId: order.id,
        lineId: st.lineId,
        orderCode: String(order.oc || order.code || order.id),
        date: cleanText(order.date || '', 20),
        product: cleanText(raw.name || order.product || 'کالای سفارش', 120),
        color: lnColor,
        size: lnSize,
        qty: Math.max(1, Math.trunc(Number(st.pendingQty || st.orderedQty || raw.qty || 1))),
        orderedQty: st.orderedQty || raw.qty || 1,
        unitBuyPrice: Math.max(0, Math.round(Number(raw.unitBuyPrice || st.unitBuyPrice || 0))),
        supplierId: resolvedSupId,
        supplierName: supObj?.name || normalizeSupplierName(raw.supplier || (isMultiLine ? '' : (order.supplier || ''))),
        alreadyDispatched,
        previousDispatches: prevDispatches,
      });
    }
  }

  return eligible;
}

/**
 * یافتن خطوط تکراری قبلاً ارسال‌شده از میان خطوط انتخابی
 */
export function findAlreadyDispatchedLineConflicts(lineIds = [], supplierDispatches = [], excludeDispatchId = '') {
  const wanted = new Set((lineIds || []).map((x) => cleanText(x, 80)).filter(Boolean));
  const conflicts = [];
  for (const d of supplierDispatches || []) {
    if (!d || d.deletedAt || d.status === 'cancelled') continue;
    if (excludeDispatchId && d.id === excludeDispatchId) continue;
    for (const lid of d.lineIds || []) {
      if (wanted.has(lid)) {
        conflicts.push({
          lineId: lid,
          dispatchId: d.id,
          sentAt: d.sentAt || '',
          status: d.status || 'sent',
        });
      }
    }
  }
  return conflicts;
}

/**
 * حالت ۱: خلاصه تجمیعی بدون کد سفارش، بدون مشخصات مشتری و بدون قیمت فروش مشتری
 */
export function buildDispatchSummaryItems(
  selectedLines = [],
  { includeBuyPrice = false, canSeeBuyPrice = false } = {}
) {
  const showBuy = Boolean(includeBuyPrice && canSeeBuyPrice);
  const groups = new Map();

  for (const ln of selectedLines || []) {
    const name = cleanText(ln?.product || ln?.name || 'محصول', 120);
    const color = cleanText(ln?.color || '', 40) || '—';
    const size = cleanText(String(ln?.size || ''), 24) || '—';
    const qty = Math.max(1, Math.trunc(Number(ln?.qty || 1)));
    const key = `${normalizePersian(name)}|${normalizePersian(color)}|${normalizePersian(size)}`;
    if (!groups.has(key)) {
      groups.set(key, {
        name,
        color,
        size,
        qty: 0,
        ...(showBuy ? { unitBuyPrice: Math.max(0, Math.round(Number(ln?.unitBuyPrice || 0))) } : {}),
      });
    }
    const g = groups.get(key);
    g.qty += qty;
  }

  return Array.from(groups.values());
}

/**
 * حالت ۲: لیست با جزئیات سفارش
 * - اطلاعات مشتری به‌صورت پیش‌فرض خاموش (`includeCustomerPii = false`) و با کنترل دسترسی `canViewCustomerPii`
 * - قیمت فروش مشتری هرگز برگردانده نمی‌شود
 */
export function buildDispatchDetailedRows(
  selectedLines = [],
  ordersById = new Map(),
  {
    includeCustomerPii = false,
    customerPiiFields = {},
    canViewCustomerPii = false,
    includeBuyPrice = false,
    canSeeBuyPrice = false,
  } = {}
) {
  const emitPii = Boolean(includeCustomerPii && canViewCustomerPii);
  const emitBuy = Boolean(includeBuyPrice && canSeeBuyPrice);
  const fName = emitPii && customerPiiFields?.name !== false;
  const fCity = emitPii && customerPiiFields?.city !== false;
  const fAddr = emitPii && Boolean(customerPiiFields?.address);
  const fPostal = emitPii && Boolean(customerPiiFields?.postalCode);
  const fPhone = emitPii && Boolean(customerPiiFields?.phone);

  const getOrder = (id) => {
    if (!ordersById) return null;
    if (typeof ordersById.get === 'function') return ordersById.get(id);
    return ordersById[id] || null;
  };

  return (selectedLines || []).map((ln) => {
    const ord = getOrder(ln.orderId);
    const row = {
      orderId: cleanText(ln.orderId || '', 80),
      lineId: cleanText(ln.lineId || '', 80),
      orderCode: cleanText(ln.orderCode || ord?.oc || ord?.code || ln.orderId || '', 40),
      date: cleanText(ln.date || ord?.date || '', 20),
      product: cleanText(ln.product || ln.name || ord?.product || 'محصول', 120),
      color: cleanText(ln.color || ord?.color || '', 40) || '—',
      size: cleanText(String(ln.size || ord?.size || ''), 24) || '—',
      qty: Math.max(1, Math.trunc(Number(ln.qty || 1))),
    };
    if (fName) row.customerName = cleanText(ord?.customerName || '', 80);
    if (fCity) row.city = cleanText(ord?.city || '', 60);
    if (fAddr) row.address = cleanText(ord?.address || '', 240);
    if (fPostal) row.postalCode = cleanText(ord?.postal_code || ord?.postalCode || '', 20);
    if (fPhone) row.phone = cleanText(ord?.displayPhone || ord?.phone || '', 24);
    if (emitBuy) row.unitBuyPrice = Math.max(0, Math.round(Number(ln.unitBuyPrice || 0)));
    return row;
  });
}

/**
 * تولید متن تمیز و آماده کپی/ارسال در واتساپ برای تأمین‌کننده
 * (هرگز شامل قیمت فروش مشتری نمی‌شود)
 */
export function formatDispatchShareText({
  supplierName = 'تأمین‌کننده',
  mode = 'summary',
  deliveryMode = 'supplier_ships',
  toUsSubMode = 'warehouse_dropoff',
  summaryItems = [],
  detailedRows = [],
  includeCustomerPii = false,
  includeBuyPrice = false,
  sentAt = toJalaliISO(),
  note = '',
} = {}) {
  const lines = [];
  const delivLabel =
    deliveryMode === 'to_us'
      ? `${DISPATCH_DELIVERY_MODE_LABELS.to_us} (${DISPATCH_TO_US_SUBMODE_LABELS[toUsSubMode] || DISPATCH_TO_US_SUBMODE_LABELS.warehouse_dropoff})`
      : DISPATCH_DELIVERY_MODE_LABELS.supplier_ships;

  lines.push(`📦 لیست سفارش تأمین‌کننده: ${cleanText(supplierName, 80)}`);
  lines.push(`📅 تاریخ: ${cleanText(sentAt || toJalaliISO(), 20)}`);
  lines.push(`🚚 روش ارسال: ${delivLabel}`);
  lines.push('──────────────────');

  if (mode === 'summary') {
    let totalQty = 0;
    (summaryItems || []).forEach((it, idx) => {
      totalQty += Number(it.qty || 0);
      const buyPart = includeBuyPrice && it.unitBuyPrice !== undefined ? ` | خرید واحد: ${faNumber(it.unitBuyPrice)} ت` : '';
      lines.push(
        `${faNumber(idx + 1)}. ${it.name} | رنگ: ${it.color || '—'} | سایز: ${it.size || '—'} | تعداد: ${faNumber(it.qty)}${buyPart}`
      );
    });
    lines.push('──────────────────');
    lines.push(`جمع کل اقلام: ${faNumber(totalQty)} عدد`);
  } else {
    let totalQty = 0;
    (detailedRows || []).forEach((r, idx) => {
      totalQty += Number(r.qty || 0);
      const parts = [
        `${faNumber(idx + 1)}. سفارش #${faOrderCode(r.orderCode, r.orderId)}`,
        `${r.product} (رنگ: ${r.color || '—'}، سایز: ${r.size || '—'}) × ${faNumber(r.qty)}`,
      ];
      if (includeCustomerPii) {
        const custParts = [];
        if (r.customerName) custParts.push(`گیرنده: ${r.customerName}`);
        if (r.city) custParts.push(`شهر: ${r.city}`);
        if (r.phone) custParts.push(`تلفن: ${r.phone}`);
        if (r.postalCode) custParts.push(`کدپستی: ${r.postalCode}`);
        if (r.address) custParts.push(`نشانی: ${r.address}`);
        if (custParts.length) parts.push(`   ${custParts.join(' · ')}`);
      }
      if (includeBuyPrice && r.unitBuyPrice !== undefined) {
        parts.push(`   قیمت خرید واحد: ${faNumber(r.unitBuyPrice)} تومان`);
      }
      lines.push(parts.join('\n'));
    });
    lines.push('──────────────────');
    lines.push(`تعداد کل ردیف‌ها: ${faNumber((detailedRows || []).length)} | جمع تعداد: ${faNumber(totalQty)} عدد`);
  }

  if (note) {
    lines.push(`📝 توضیح: ${cleanText(note, 220)}`);
  }
  return lines.join('\n');
}

/**
 * ساخت لینک واتساپ امن برای ارسال مستقیم لیست به شماره تأمین‌کننده
 */
export function buildDispatchWhatsAppUrl(phone, text) {
  const digits = toLatinDigits(String(phone || '')).replace(/\D/g, '');
  if (!digits) return '';
  let intl = digits;
  if (intl.startsWith('00')) intl = intl.slice(2);
  else if (intl.startsWith('0') && intl.length === 11) intl = `98${intl.slice(1)}`;
  else if (intl.length === 10 && intl.startsWith('9')) intl = `98${intl}`;
  if (intl.length < 10) return '';
  return safeUrl(`https://wa.me/${intl}?text=${encodeURIComponent(String(text || ''))}`);
}

/**
 * تولید خروجی CSV امن لیست ارسال (ضد فرمول اکسل و بدون قیمت فروش مشتری)
 */
export function buildDispatchCsv({
  mode = 'summary',
  summaryItems = [],
  detailedRows = [],
  includeCustomerPii = false,
  includeBuyPrice = false,
} = {}) {
  if (mode === 'summary') {
    const headers = ['ردیف', 'محصول', 'رنگ', 'سایز', 'تعداد'];
    if (includeBuyPrice) headers.push('قیمت خرید واحد (تومان)');
    const rows = (summaryItems || []).map((it, idx) => {
      const r = [idx + 1, it.name, it.color || '—', it.size || '—', it.qty];
      if (includeBuyPrice) r.push(it.unitBuyPrice ?? 0);
      return r;
    });
    return buildSafeCsvText(headers, rows);
  }

  const headers = ['ردیف', 'کد سفارش', 'محصول', 'رنگ', 'سایز', 'تعداد'];
  const sample = (detailedRows || [])[0] || {};
  const hasName = includeCustomerPii && 'customerName' in sample;
  const hasCity = includeCustomerPii && 'city' in sample;
  const hasPhone = includeCustomerPii && 'phone' in sample;
  const hasPostal = includeCustomerPii && 'postalCode' in sample;
  const hasAddr = includeCustomerPii && 'address' in sample;
  if (hasName) headers.push('نام گیرنده');
  if (hasCity) headers.push('شهر');
  if (hasPhone) headers.push('تلفن');
  if (hasPostal) headers.push('کدپستی');
  if (hasAddr) headers.push('نشانی');
  if (includeBuyPrice) headers.push('قیمت خرید واحد (تومان)');

  const rows = (detailedRows || []).map((it, idx) => {
    const r = [idx + 1, it.orderCode, it.product, it.color || '—', it.size || '—', it.qty];
    if (hasName) r.push(it.customerName || '');
    if (hasCity) r.push(it.city || '');
    if (hasPhone) r.push(it.phone || '');
    if (hasPostal) r.push(it.postalCode || '');
    if (hasAddr) r.push(it.address || '');
    if (includeBuyPrice) r.push(it.unitBuyPrice ?? 0);
    return r;
  });
  return buildSafeCsvText(headers, rows);
}

/**
 * ساخت داده‌های ساختاریافته‌ی صورت‌حساب تأمین‌کننده (گام ۷)
 */
export function buildSupplierStatementData(supplierLedger, accData = {}) {
  if (!supplierLedger) return null;
  const deliveries = (accData?.supplierDeliveries || [])
    .filter((d) => d && !d.deletedAt && d.supplierId === supplierLedger.id)
    .map((d) => {
      const st = supplierLedger.deliveries?.find((x) => x.id === d.id);
      return {
        id: d.id,
        deliveredAt: d.deliveredAt || '',
        mode: d.mode || 'warehouse',
        carrierId: d.carrierId || '',
        trackingCode: d.trackingCode || '',
        linesCount: Array.isArray(d.lines) ? d.lines.length : 0,
        recordedTotal: Number(d.recordedTotal || 0),
        invoiceAmount: Number(d.invoiceAmount ?? d.recordedTotal ?? 0),
        invoiceVariance: Number(d.invoiceVariance || 0),
        payableTotal: Number(st?.effectivePayable ?? d.payableTotal ?? d.recordedTotal ?? 0),
        returnedAmount: Number(st?.returnedAmount || 0),
        paidAmount: Number(st?.paidAllocated ?? st?.paidAmount ?? 0),
        remainingAmount: Number(st?.remainingAmount ?? d.payableTotal ?? d.recordedTotal ?? 0),
        settlementStatus: st?.settlementStatus || 'unpaid',
        attachmentsCount: Array.isArray(d.attachments) ? d.attachments.length : 0,
        note: d.note || '',
      };
    });

  const charges = (
    Array.isArray(supplierLedger.charges) && supplierLedger.charges.length
      ? supplierLedger.charges
      : (accData?.supplierCharges || []).filter((c) => c && !c.deletedAt && c.supplierId === supplierLedger.id)
  ).map((c) => ({
    id: c.id,
    date: c.date || '',
    reason: c.reason || 'other',
    reasonLabel: SUPPLIER_CHARGE_REASON_LABELS[c.reason] || c.reason || 'سایر',
    orderId: c.orderId || '',
    orderCode: c.orderCode || '',
    totalCost: Math.max(0, Math.round(Number(c.totalCost || 0))),
    supplierShare: Math.max(0, Math.round(Number(c.supplierShare || 0))),
    shareMode: c.shareMode || 'custom',
    status: c.status === 'voided' ? 'voided' : 'recorded',
    note: c.note || '',
  }));

  const postageEntries = (
    Array.isArray(supplierLedger.postageEntries) && supplierLedger.postageEntries.length
      ? supplierLedger.postageEntries
      : (accData?.supplierPostagePayables || []).filter((p) => p && !p.deletedAt && p.supplierId === supplierLedger.id)
  ).map((p) => ({
    id: p.id,
    date: p.date || '',
    barcode: p.barcode || '',
    parcelId: p.parcelId || '',
    amount: Math.max(0, Math.round(Number(p.amount || 0))),
    paidAllocated: Math.max(0, Math.round(Number(p.paidAllocated || 0))),
    remainingAmount: Math.max(0, Math.round(Number(p.remainingAmount ?? p.amount ?? 0))),
    settlementStatus: p.settlementStatus || 'unpaid',
    note: p.note || '',
  }));

  return {
    supplierId: supplierLedger.id,
    supplierName: supplierLedger.name || 'تأمین‌کننده',
    phone: supplierLedger.phone || '',
    totalOrdered: Number(supplierLedger.totalOrdered ?? supplierLedger.totalPurchases ?? 0),
    totalDelivered: Number(supplierLedger.totalDelivered ?? 0),
    pendingDelivery: Number(supplierLedger.pendingDelivery ?? 0),
    totalPostagePayable: Number(supplierLedger.totalPostagePayable ?? postageEntries.reduce((a, x) => a + x.amount, 0)),
    postageParcelsCount: Number(supplierLedger.postageParcelsCount ?? postageEntries.length),
    totalPaid: Number(supplierLedger.totalPaid ?? 0),
    totalReceivedFromSupplier: Number(supplierLedger.totalReceivedFromSupplier ?? 0),
    totalReturnedAfterDelivery: Number(supplierLedger.totalReturnedAfterDelivery ?? 0),
    totalSupplierChargesShare: Number(supplierLedger.totalSupplierChargesShare ?? 0),
    totalSupplierChargesCost: Number(supplierLedger.totalSupplierChargesCost ?? 0),
    cancellationChargesCount: Number(supplierLedger.cancellationChargesCount ?? 0),
    cancelledOrdersCount: Number(supplierLedger.cancelledOrdersCount ?? 0),
    dueBalance: Number(supplierLedger.dueBalance ?? supplierLedger.balance ?? 0),
    deliveries,
    deliveredLines: Array.isArray(supplierLedger.deliveredLines) ? supplierLedger.deliveredLines : [],
    charges,
    postageEntries,
    generatedAt: toJalaliISO(),
  };
}

/**
 * خروجی CSV صورت‌حساب تأمین‌کننده (گام ۷ و مرحله ۵)
 */
export function buildSupplierStatementCsv(statement, { canSeePrices = true } = {}) {
  if (!statement) return buildSafeCsvText(['پیام'], [['داده‌ای یافت نشد']]);
  const headers = canSeePrices
    ? ['بخش', 'تاریخ', 'شرح / کد', 'مبلغ تعهد/قابل پرداخت (تومان)', 'پرداختی / سهم کسر (تومان)', 'مانده / وضعیت', 'وضعیت / توضیح']
    : ['بخش', 'تاریخ', 'شرح / کد', 'تعداد خط', 'مدارک', 'وضعیت / توضیح'];

  const rows = [];
  if (canSeePrices) {
    rows.push([
      'خلاصه صورت‌حساب',
      statement.generatedAt,
      statement.supplierName,
      statement.totalDelivered,
      statement.totalPaid,
      statement.dueBalance,
      `تعهد کلی: ${statement.totalOrdered} · در انتظار تحویل: ${statement.pendingDelivery} · مرسوله‌های با بدهی پست: ${statement.postageParcelsCount || 0} (${statement.totalPostagePayable || 0}) · دریافتی از تأمین‌کننده: ${statement.totalReceivedFromSupplier || 0} · جمع کسر و جریمه: ${statement.totalSupplierChargesShare || 0} · تعداد کنسلی: ${statement.cancelledOrdersCount || 0}`,
    ]);
    for (const d of statement.deliveries || []) {
      const stLbl = d.settlementStatus === 'paid'
        ? 'تسویه‌شده'
        : d.settlementStatus === 'partial'
          ? 'تسویه جزئی'
          : d.settlementStatus === 'returned'
            ? 'مرجوع به تأمین‌کننده'
            : d.settlementStatus === 'cancelled'
              ? 'لغوشده'
              : 'تسویه‌نشده';
      rows.push([
        'رسید تحویل',
        d.deliveredAt,
        `${SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode}${d.trackingCode ? ` · ${d.trackingCode}` : ''}`,
        d.payableTotal,
        d.paidAmount,
        d.remainingAmount,
        `${stLbl}${d.note ? ` · ${d.note}` : ''}`,
      ]);
    }
    for (const p of statement.postageEntries || []) {
      const pLbl = p.settlementStatus === 'paid' ? 'تسویه‌شده' : p.settlementStatus === 'partial' ? 'تسویه جزئی' : 'تسویه‌نشده';
      rows.push([
        'هزینه ارسال پستی',
        p.date,
        `بارکد ${p.barcode}`,
        p.amount,
        p.paidAllocated,
        p.remainingAmount,
        `${pLbl}${p.note ? ` · ${p.note}` : ''}`,
      ]);
    }
    for (const c of statement.charges || []) {
      const cStatus = c.status === 'voided' ? 'باطل' : 'ثبت‌شده';
      const ordTxt = c.orderCode || c.orderId ? ` · سفارش #${c.orderCode || c.orderId}` : '';
      rows.push([
        'کسر / جریمه تأمین‌کننده',
        c.date,
        `${c.reasonLabel}${ordTxt}`,
        c.totalCost,
        c.supplierShare,
        cStatus,
        `${c.note || '—'}`,
      ]);
    }
  } else {
    for (const d of statement.deliveries || []) {
      rows.push([
        'رسید تحویل',
        d.deliveredAt,
        `${SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode}${d.trackingCode ? ` · ${d.trackingCode}` : ''}`,
        d.linesCount,
        d.attachmentsCount,
        d.note || 'تحویل‌شده به انبار',
      ]);
    }
  }
  return buildSafeCsvText(headers, rows);
}

export const SupplierDispatch = Object.freeze({
  DISPATCH_MODES,
  DISPATCH_MODE_LABELS,
  DISPATCH_DELIVERY_MODES,
  DISPATCH_DELIVERY_MODE_LABELS,
  DISPATCH_TO_US_SUBMODES,
  DISPATCH_TO_US_SUBMODE_LABELS,
  DISPATCH_STATUSES,
  DISPATCH_STATUS_LABELS,
  DISPATCH_CARRIERS,
  sanitizeFileName,
  collectDispatchEligibleLines,
  findAlreadyDispatchedLineConflicts,
  buildDispatchSummaryItems,
  buildDispatchDetailedRows,
  formatDispatchShareText,
  buildDispatchWhatsAppUrl,
  buildDispatchCsv,
  buildSupplierStatementData,
  buildSupplierStatementCsv,
});
