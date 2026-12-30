/**
 * هسته خالص خطوط سفارش چندمحصولی و همگام‌سازی واحد با حسابداری (مرحله ۱)
 *
 * - بدون وابستگی به DOM (کاملاً تنبل؛ روی حجم استارتاپ اثری ندارد)
 * - سازگار عقب‌رو: سفارش‌های قدیمی (فقط product/barcode/parcel) بدون مهاجرت دستی
 *   به‌عنوان یک «خط ضمنی» با lineId = `${order.id}_ln_1` خوانده می‌شوند.
 * - منبع واحد برای همگام‌سازی `order.lines` ↔ `orderFin.lines`.
 */

import { cleanText, esc } from './security.js';
import { toLatinDigits, faNumber } from './jalali.js';

export const WAREHOUSE_SUPPLIER_LABEL = 'انبار خودمان';
export const WAREHOUSE_RE = /^\s*انبار\s*(خودمان|ما|فروشگاه)\s*$/;

export function isWarehouseSupplier(raw) {
  return WAREHOUSE_RE.test(String(raw || ''));
}

export function makeOrderLineId(orderId, seq = 1) {
  const safeOid = cleanText(orderId || 'ord', 60) || 'ord';
  const safeSeq = Math.max(1, Math.trunc(Number(seq) || 1));
  return `${safeOid}_ln_${safeSeq}`;
}

export function allocateNextLineId(orderId, existingLines = []) {
  const safeOid = cleanText(orderId || 'ord', 60) || 'ord';
  const prefix = `${safeOid}_ln_`;
  const used = new Set();
  let maxSeq = 0;
  for (const ln of Array.isArray(existingLines) ? existingLines : []) {
    const id = String(ln?.lineId || '').trim();
    if (!id) continue;
    used.add(id);
    if (id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length));
      if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
    }
  }
  let candidate = maxSeq + 1;
  while (used.has(`${prefix}${candidate}`)) candidate += 1;
  return `${prefix}${candidate}`;
}

function toSafeInt(raw, { min = 0, max = 50_000_000_000, fallback = 0 } = {}) {
  const num = Number(toLatinDigits(String(raw ?? '')).replace(/[,٬،/\s_]/g, ''));
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * استخراج خطوط نرمال‌شده از یک سفارش بدون تغییر دادن شیء ورودی.
 * اگر سفارش قدیمی باشد (بدون `order.lines`) یک خط ضمنی `${order.id}_ln_1` برمی‌گرداند.
 */
export function deriveOrderLines(order, orderFin = null) {
  if (!order || typeof order !== 'object') return [];
  const orderId = cleanText(order.id || 'ord', 60) || 'ord';
  const finLines = Array.isArray(orderFin?.lines) ? orderFin.lines : [];
  const finById = new Map(finLines.filter((l) => l?.lineId).map((l) => [String(l.lineId), l]));

  if (Array.isArray(order.lines) && order.lines.length > 0) {
    const isSingleLine = order.lines.length === 1;
    return order.lines.map((ln, idx) => {
      const lineId = cleanText(ln?.lineId || makeOrderLineId(orderId, idx + 1), 80);
      const finLn = finById.get(lineId) || null;
      const supplier = cleanText(ln?.supplier || '', 60);
      const sourcing =
        ln?.sourcing === 'warehouse' || ln?.sourcing === 'supplier'
          ? ln.sourcing
          : isWarehouseSupplier(supplier) || finLn?.sourcing === 'warehouse'
            ? 'warehouse'
            : 'supplier';
      const qty = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
      const unitPrice = toSafeInt(ln?.unitPrice ?? ln?.price ?? 0, { min: 0 });
      const rawBuy = ln?.buyPrice !== undefined && ln?.buyPrice !== null && ln?.buyPrice !== ''
        ? ln.buyPrice
        : finLn?.buyPrice ?? 0;
      const buyPrice = toSafeInt(rawBuy, { min: 0 });
      const lnColor = cleanText(ln?.color ?? (isSingleLine ? (order.color ?? '') : ''), 40);
      const lnSize = cleanText(String(ln?.size ?? (isSingleLine ? (order.size ?? '') : '')), 24);
      return {
        lineId,
        name: cleanText(ln?.name || order.product || 'کالای سفارش', 140),
        qty,
        unitPrice,
        supplierId: sourcing === 'warehouse' ? '' : cleanText(ln?.supplierId || finLn?.supplierId || '', 60),
        supplier: sourcing === 'warehouse' ? (supplier || WAREHOUSE_SUPPLIER_LABEL) : supplier,
        sourcing,
        buyPrice,
        ...(lnColor ? { color: lnColor } : {}),
        ...(lnSize ? { size: lnSize } : {}),
      };
    });
  }

  // سازگاری عقب‌رو برای سفارش‌های قدیمی (یک خط ضمنی)
  const legacySup = cleanText(
    order.supplier || (Array.isArray(order.sups) && order.sups[0]) || '',
    60
  );
  const legacySourcing =
    orderFin?.sourcing === 'warehouse' || isWarehouseSupplier(legacySup) ? 'warehouse' : 'supplier';
  const implicitLineId = makeOrderLineId(orderId, 1);
  const finLn = finById.get(implicitLineId) || finLines[0] || null;
  const legacyAmt = toSafeInt(order.amountToman ?? order.amount ?? 0, { min: 0 });
  const legacyBuy = toSafeInt(finLn?.buyPrice ?? orderFin?.buy ?? order.accounting?.buyCost ?? 0, { min: 0 });

  return [
    {
      lineId: implicitLineId,
      name: cleanText(order.product || finLn?.name || 'کالای سفارش', 140),
      qty: 1,
      unitPrice: legacyAmt,
      supplierId: legacySourcing === 'warehouse' ? '' : cleanText(order.supplierId || finLn?.supplierId || orderFin?.supplierId || '', 60),
      supplier: legacySourcing === 'warehouse' ? (legacySup || WAREHOUSE_SUPPLIER_LABEL) : legacySup,
      sourcing: legacySourcing,
      buyPrice: legacyBuy,
      ...(order.color ? { color: cleanText(order.color, 40) } : {}),
      ...(order.size ? { size: cleanText(order.size, 24) } : {}),
    },
  ];
}

export function computeOrderAmountFromLines(lines = []) {
  let total = 0;
  for (const ln of Array.isArray(lines) ? lines : []) {
    const qty = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
    const price = toSafeInt(ln?.unitPrice ?? ln?.price ?? 0, { min: 0 });
    total += qty * price;
  }
  return Math.max(0, Math.round(total));
}

export function computeOrderBuyFromLines(lines = []) {
  let total = 0;
  for (const ln of Array.isArray(lines) ? lines : []) {
    const qty = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
    const buy = toSafeInt(ln?.buyPrice ?? 0, { min: 0 });
    total += qty * buy;
  }
  return Math.max(0, Math.round(total));
}

/**
 * خطوط «فقط نمایشی»: سفارش‌های قدیمی چندمحصولی که فقط `productItems` دارند (بدون `lines`).
 * مبلغ و حسابداری دست نمی‌خورد؛ این خروجی نباید در محاسبه مالی استفاده شود.
 */
export function deriveDisplayLines(order, orderFin = null) {
  const base = deriveOrderLines(order, orderFin);
  if (!order || typeof order !== 'object') return base;
  if (Array.isArray(order.lines) && order.lines.length > 0) return base;
  const items = (Array.isArray(order.productItems) ? order.productItems : [])
    .filter((it) => it && typeof it === 'object' && cleanText(it.name || '', 140))
    .slice(0, 50);
  if (items.length < 2) return base;
  const first = base[0] || {};
  return items.map((it, i) => ({
    lineId: makeOrderLineId(order.id, i + 1),
    name: cleanText(it.name, 140),
    qty: Number.isFinite(Number(it.qty)) ? Math.min(9999, Math.max(1, Math.trunc(Number(it.qty)))) : 1,
    unitPrice: 0,
    supplierId: first.supplierId || '',
    supplier: first.supplier || '',
    sourcing: first.sourcing || 'supplier',
    buyPrice: 0,
    ...(it.color ? { color: cleanText(it.color, 40) } : {}),
    ...(it.size ? { size: cleanText(String(it.size), 24) } : {}),
    displayOnly: true,
  }));
}

export function summarizeOrderProductTitle(lines = []) {
  const names = (Array.isArray(lines) ? lines : [])
    .map((ln) => {
      const nm = cleanText(ln?.name || '', 120);
      if (!nm) return '';
      const q = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
      return q > 1 ? `${nm} ×${q}` : nm;
    })
    .filter(Boolean);
  if (!names.length) return '';
  if (names.length === 1) return cleanText(names[0], 140);
  if (names.length === 2) return cleanText(`${names[0]} + ${names[1]}`, 140);
  return cleanText(`${names[0]} + ${names[1]} + ${names.length - 2} مورد دیگر`, 140);
}

export function summarizeOrderSuppliers(lines = [], fallbackSups = []) {
  const sups = [];
  const seen = new Set();
  let primarySupplierId = '';
  for (const ln of Array.isArray(lines) ? lines : []) {
    const nm = cleanText(
      ln?.sourcing === 'warehouse' ? (ln?.supplier || WAREHOUSE_SUPPLIER_LABEL) : (ln?.supplier || ''),
      60
    );
    if (!nm) continue;
    const key = nm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      sups.push(nm);
    }
    if (!primarySupplierId && ln?.sourcing !== 'warehouse' && ln?.supplierId) {
      primarySupplierId = cleanText(ln.supplierId, 60);
    }
  }
  if (!sups.length && Array.isArray(fallbackSups)) {
    for (const raw of fallbackSups) {
      const nm = cleanText(raw || '', 60);
      if (!nm) continue;
      const key = nm.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        sups.push(nm);
      }
    }
  }
  return {
    sups,
    primarySupplier: sups[0] || 'نامشخص',
    primarySupplierId: sups.length === 1 ? primarySupplierId : '',
  };
}

/**
 * در سفارش چندمحصولی فقط وقتی رنگ یا سایز سطح سفارش مقدار می‌گیرد که همه‌ی خطوط مقدار یکسان داشته باشند.
 */
export function summarizeOrderUniformColorSize(lines = []) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return { color: '', size: '' };
  const colors = list.map((ln) => cleanText(ln?.color || '', 40));
  const sizes = list.map((ln) => cleanText(String(ln?.size || ''), 24));
  const firstColor = colors[0] || '';
  const firstSize = sizes[0] || '';
  const sameColor = Boolean(firstColor) && colors.every((c) => c === firstColor);
  const sameSize = Boolean(firstSize) && sizes.every((s) => s === firstSize);
  return {
    color: sameColor ? firstColor : '',
    size: sameSize ? firstSize : '',
  };
}

/**
 * قالب‌بندی استاندارد نام یک خط همراه با رنگ، سایز و تعداد بدون نشت بین محصولات مختلف
 */
export function formatOrderLineLabel(line, order = null, { includeQty = true, includeColorSize = true } = {}) {
  const isMulti = Array.isArray(order?.lines) && order.lines.length > 1;
  const color = includeColorSize
    ? cleanText(line?.color || (!isMulti ? (order?.color || '') : ''), 40)
    : '';
  const size = includeColorSize
    ? cleanText(String(line?.size || (!isMulti ? (order?.size || '') : '')), 24)
    : '';
  const csParts = [color, size ? `سایز ${size}` : ''].filter(Boolean);
  const qty = Math.max(1, Math.trunc(Number(line?.qty) || 1));
  const name = cleanText(line?.name || (!isMulti ? order?.product : '') || 'محصول', 140);
  const csText = csParts.length ? ` (${csParts.join(' / ')})` : '';
  const qtyText = includeQty && qty > 1 ? ` × ${qty}` : '';
  return `${name}${csText}${qtyText}`;
}

export function formatOrderColorSizeSummary(order, orderFin = null, { display = false } = {}) {
  const lines = display ? deriveDisplayLines(order, orderFin) : deriveOrderLines(order, orderFin);
  if (lines.length <= 1) {
    const ln = lines[0] || {};
    const c = cleanText(ln.color || order?.color || '', 40);
    const s = cleanText(String(ln.size || order?.size || ''), 24);
    return `${c || '—'} / ${s || '—'}`;
  }
  const parts = lines
    .map((ln) => {
      const c = cleanText(ln.color || '', 40);
      const s = cleanText(String(ln.size || ''), 24);
      if (!c && !s) return '';
      return [c || '—', s ? `سایز ${s}` : '—'].join(' / ');
    })
    .filter(Boolean);
  if (!parts.length) return '— / —';
  return [...new Set(parts)].join('، ');
}

/**
 * اعتبارسنجی خطوط سفارش در فرم ثبت/ویرایش
 */
export function validateOrderLinesInput(rawLines = [], orderId = 'ord', { existingLines = [] } = {}) {
  const list = Array.isArray(rawLines) ? rawLines : [];
  if (!list.length) {
    return { ok: false, error: 'حداقل یک محصول باید در سفارش وجود داشته باشد.' };
  }
  const normalized = [];
  const usedIds = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i] || {};
    const name = cleanText(item.name || '', 140);
    if (!name) {
      return { ok: false, error: `نام محصول در ردیف ${i + 1} خالی است.` };
    }
    const rawQtyStr = toLatinDigits(String(item.qty ?? 1)).trim();
    const qtyNum = Number(rawQtyStr);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0 || qtyNum > 10_000) {
      return { ok: false, error: `تعداد در ردیف ${i + 1} باید عدد صحیح مثبت باشد.` };
    }
    if (/^\s*[-−]/.test(toLatinDigits(String(item.unitPrice ?? '')))) {
      return { ok: false, error: `قیمت فروش در ردیف ${i + 1} نمی‌تواند منفی باشد.` };
    }
    if (/^\s*[-−]/.test(toLatinDigits(String(item.buyPrice ?? '')))) {
      return { ok: false, error: `قیمت خرید در ردیف ${i + 1} نمی‌تواند منفی باشد.` };
    }
    const unitPrice = toSafeInt(item.unitPrice ?? 0, { min: 0 });
    const buyPrice = toSafeInt(item.buyPrice ?? 0, { min: 0 });
    const supplier = cleanText(item.supplier || '', 60);
    const sourcing =
      item.sourcing === 'warehouse' || isWarehouseSupplier(supplier) ? 'warehouse' : 'supplier';
    const supplierId = sourcing === 'warehouse' ? '' : cleanText(item.supplierId || '', 60);

    let lineId = cleanText(item.lineId || '', 80);
    if (!lineId || usedIds.has(lineId)) {
      lineId = allocateNextLineId(orderId, [...existingLines, ...normalized]);
    }
    usedIds.add(lineId);

    const lnColor = cleanText(item.color ?? '', 40);
    const lnSize = cleanText(String(item.size ?? ''), 24);
    normalized.push({
      lineId,
      name,
      qty: qtyNum,
      unitPrice,
      supplierId,
      supplier: sourcing === 'warehouse' ? (supplier || WAREHOUSE_SUPPLIER_LABEL) : supplier,
      sourcing,
      buyPrice,
      ...(lnColor ? { color: lnColor } : {}),
      ...(lnSize ? { size: lnSize } : {}),
    });
  }

  return {
    ok: true,
    lines: normalized,
    amount: computeOrderAmountFromLines(normalized),
    buyTotal: computeOrderBuyFromLines(normalized),
  };
}

/**
 * بررسی اینکه آیا یک خط به بارکد یا پرداخت/تحویل تأمین‌کننده وصل است یا نه
 */
export function lineHasProtectedLinks(lineId, order = null, orderFin = null, accData = null) {
  const id = String(lineId || '').trim();
  const reasons = [];
  if (!id) return { protected: false, reasons };

  const orderId = String(order?.id || '');
  const parcels = Array.isArray(order?.parcels) ? order.parcels : [];
  if (parcels.some((p) => p?.barcode && Array.isArray(p.lineIds) && p.lineIds.includes(id))) {
    reasons.push('به این محصول بارکد ارسال وصل است');
  } else if (
    order &&
    (order.parcel?.barcode || order.barcode) &&
    id === makeOrderLineId(orderId, 1) &&
    (!Array.isArray(order.lines) || order.lines.length <= 1)
  ) {
    reasons.push('این سفارش دارای بارکد ارسال ثبت‌شده است');
  }

  const finLn = (Array.isArray(orderFin?.lines) ? orderFin.lines : []).find((l) => String(l?.lineId || '') === id);
  if (finLn) {
    if (
      finLn.deliveryState &&
      ['delivered_to_warehouse', 'shipped_by_supplier', 'settled', 'returned_to_supplier'].includes(finLn.deliveryState)
    ) {
      reasons.push('وضعیت تحویل/بدهی تأمین‌کننده برای این خط ثبت شده است');
    }
    if (Number(finLn.returnedQty || 0) > 0) {
      reasons.push('برای این خط مرجوعی ثبت شده است');
    }
  }
  if (orderFin?.supplierPaid && id === makeOrderLineId(orderId, 1)) {
    reasons.push('تسویه تأمین‌کننده برای این سفارش ثبت شده است');
  }

  if (accData && orderId) {
    const hasDelivery = (accData.supplierDeliveries || []).some(
      (d) => d && !d.deletedAt && Array.isArray(d.lines) && d.lines.some((dl) => dl?.orderId === orderId && dl?.lineId === id)
    );
    if (hasDelivery) reasons.push('سند تحویل تأمین‌کننده به این خط وصل است');

    const hasDispatch = (accData.supplierDispatches || []).some(
      (d) =>
        d &&
        !d.deletedAt &&
        d.status !== 'cancelled' &&
        Array.isArray(d.lineIds) &&
        d.lineIds.includes(id)
    );
    if (hasDispatch) reasons.push('این خط در لیست ارسال از تأمین‌کننده قرار دارد');
  }

  return { protected: reasons.length > 0, reasons };
}

/**
 * تابع واحد همگام‌سازی `order.lines` ← پچ `orderFin.lines` در حسابداری.
 * هنگام ویرایش، فیلدهای حسابداری هر خط (`deliveryState`, `returnedQty`, `warehouseItemId`, `buyPrice` وقتی دسترسی پنهان است) حفظ می‌شوند.
 */
export function buildOrderFinLinesPatch(
  orderId,
  orderLines = [],
  prevOrderFin = null,
  { preserveBuyWhenHidden = false, fallbackBuyTotal = null } = {}
) {
  const prevLines = Array.isArray(prevOrderFin?.lines) ? prevOrderFin.lines : [];
  const prevById = new Map(prevLines.filter((l) => l?.lineId).map((l) => [String(l.lineId), l]));

  const finLines = (Array.isArray(orderLines) ? orderLines : []).map((ln, idx) => {
    const lineId = cleanText(ln?.lineId || makeOrderLineId(orderId, idx + 1), 80);
    const prevLn = prevById.get(lineId) || null;
    const sourcing =
      ln?.sourcing === 'warehouse' || isWarehouseSupplier(ln?.supplier) ? 'warehouse' : 'supplier';
    const buyPrice = preserveBuyWhenHidden
      ? Math.max(0, Math.round(Number(prevLn?.buyPrice ?? 0)))
      : Math.max(0, Math.round(Number(ln?.buyPrice ?? prevLn?.buyPrice ?? 0)));
    return {
      lineId,
      name: cleanText(ln?.name || prevLn?.name || 'کالای سفارش', 120),
      qty: Math.max(1, Math.trunc(Number(ln?.qty) || 1)),
      sourcing,
      supplierId: sourcing === 'warehouse' ? null : (cleanText(ln?.supplierId || prevLn?.supplierId || '', 60) || null),
      warehouseItemId: prevLn?.warehouseItemId ? cleanText(prevLn.warehouseItemId, 60) : null,
      buyPrice,
      unitPrice: Math.max(0, Math.round(Number(ln?.unitPrice ?? prevLn?.unitPrice ?? 0))),
      ...(ln?.color ? { color: cleanText(ln.color, 40) } : {}),
      ...(ln?.size ? { size: cleanText(String(ln.size), 24) } : {}),
      ...(prevLn?.deliveryState ? { deliveryState: prevLn.deliveryState } : {}),
      ...(prevLn?.payableStatus ? { payableStatus: prevLn.payableStatus } : {}),
      ...(prevLn?.dueBarcode ? { dueBarcode: prevLn.dueBarcode } : {}),
      ...(prevLn?.dueAt ? { dueAt: prevLn.dueAt } : {}),
      ...(prevLn?.dueCarrierId ? { dueCarrierId: prevLn.dueCarrierId } : {}),
      returnedQty: Math.max(0, Math.trunc(Number(prevLn?.returnedQty || 0))),
    };
  });

  const computedBuy = preserveBuyWhenHidden
    ? Math.max(0, Math.round(Number(prevOrderFin?.buy ?? computeOrderBuyFromLines(finLines))))
    : fallbackBuyTotal !== null && finLines.length === 1 && finLines[0].qty === 1
      ? Math.max(0, Math.round(Number(fallbackBuyTotal)))
      : computeOrderBuyFromLines(finLines);

  const nonWarehouseSupIds = [
    ...new Set(finLines.filter((l) => l.sourcing !== 'warehouse' && l.supplierId).map((l) => l.supplierId)),
  ];
  const allWarehouse = finLines.length > 0 && finLines.every((l) => l.sourcing === 'warehouse');

  return {
    lines: finLines,
    buy: computedBuy,
    sourcing: allWarehouse ? 'warehouse' : 'supplier',
    supplierId: nonWarehouseSupIds.length === 1 ? nonWarehouseSupIds[0] : '',
  };
}

/**
 * همگام‌سازی یکجای `order.lines` با مخزن حسابداری (`accRepo`).
 */
export function syncOrderFinFromOrderLines({
  order,
  accRepo,
  orderDate,
  shipCost = undefined,
  preserveBuyWhenHidden = false,
  actor = 'کاربر',
}) {
  if (!order?.id || !accRepo) return null;
  if (accRepo.isPeriodClosed?.(orderDate || order.date)) return null;
  const prevFin = accRepo.getData?.()?.orderFin?.[order.id] || null;
  const lines = deriveOrderLines(order, prevFin);
  const patch = buildOrderFinLinesPatch(order.id, lines, prevFin, { preserveBuyWhenHidden });
  if (shipCost !== undefined) patch.ship = Math.max(0, Math.round(Number(shipCost) || 0));
  return accRepo.saveOrderFin(order.id, orderDate || order.date, patch, { actor });
}

/**
 * خواندن سازگار عقب‌رو بسته‌های یک سفارش بدون تغییر دادن شیء ورودی.
 * اگر سفارش قدیمی فقط `order.parcel` یا `order.barcode` داشته باشد، یک بسته ضمنی برمی‌گرداند.
 */
export function deriveOrderParcels(order) {
  if (!order || typeof order !== 'object') return [];
  const orderId = cleanText(order.id || 'ord', 60) || 'ord';
  const allLineIds = deriveOrderLines(order).map((l) => l.lineId);

  if (Array.isArray(order.parcels) && order.parcels.length > 0) {
    const deduped = [];
    const byNormBc = new Map();
    order.parcels.forEach((p, idx) => {
      const bc = p ? cleanText(p.barcode || '', 60) : '';
      if (!bc) return;
      const key = normBarcodeCmp(bc);
      const nextLineIds = Array.isArray(p.lineIds) && p.lineIds.length
        ? [...new Set(p.lineIds.map((id) => cleanText(id, 80)).filter(Boolean))]
        : [...allLineIds];
      const existing = byNormBc.get(key);
      if (existing) {
        existing.lineIds = [...new Set([...existing.lineIds, ...nextLineIds])];
        if (!existing.supplierId && p.supplierId) existing.supplierId = cleanText(p.supplierId, 60);
        if (existing.postageCost === undefined && p.postageCost !== undefined && p.postageCost !== null && p.postageCost !== '') {
          existing.postageCost = Math.max(0, Math.round(Number(p.postageCost) || 0));
        }
        if (existing.notified === true && p.notified !== true) {
          existing.notified = false;
        }
        return;
      }
      const entry = {
        id: cleanText(p.id || `${orderId}_prc_${idx + 1}`, 80),
        barcode: bc,
        carrierId: cleanText(p.carrierId || order.carrierId || 'post', 40) || 'post',
        supplierId: cleanText(p.supplierId || '', 60),
        date: cleanText(p.date || order.date || '', 20),
        lineIds: nextLineIds,
        ...(p.postageCost !== undefined && p.postageCost !== null && p.postageCost !== ''
          ? { postageCost: Math.max(0, Math.round(Number(p.postageCost) || 0)) }
          : {}),
        ...(p.notified !== undefined ? { notified: Boolean(p.notified) } : {}),
        ...(p.notifiedAt ? { notifiedAt: Number(p.notifiedAt) || p.notifiedAt } : {}),
        ...(p.notifiedBy ? { notifiedBy: cleanText(p.notifiedBy, 60) } : {}),
      };
      byNormBc.set(key, entry);
      deduped.push(entry);
    });
    return deduped;
  }

  const legacyBc = cleanText(order.parcel?.barcode || order.barcode || '', 60);
  if (!legacyBc) return [];
  return [
    {
      id: `${orderId}_prc_1`,
      barcode: legacyBc,
      carrierId: cleanText(order.parcel?.carrierId || order.carrierId || 'post', 40) || 'post',
      supplierId: cleanText(order.supplierId || '', 60),
      date: cleanText(order.parcel?.date || order.date || '', 20),
      lineIds: [...allLineIds],
      ...(order.barcodeNotified ? { notified: true } : {}),
    },
  ];
}

export function getLineBarcodeMap(order) {
  const map = new Map();
  for (const prc of deriveOrderParcels(order)) {
    for (const lid of prc.lineIds || []) {
      if (!map.has(lid)) map.set(lid, prc);
    }
  }
  return map;
}

/**
 * محاسبه پوشش ارسال خطوط سفارش: unshipped | partial | shipped
 */
export function computeOrderShipmentCoverage(order) {
  const lines = deriveOrderLines(order);
  const totalLines = lines.length;
  const barcodeMap = getLineBarcodeMap(order);
  const coveredLineIds = [];
  const remainingLineIds = [];
  for (const ln of lines) {
    if (barcodeMap.has(ln.lineId)) coveredLineIds.push(ln.lineId);
    else remainingLineIds.push(ln.lineId);
  }
  const hasAnyParcelBarcode = barcodeMap.size > 0;
  const legacyShipped =
    totalLines > 0 &&
    !hasAnyParcelBarcode &&
    (String(order?.status || '').trim() === 'shipped' || String(order?.shipStatus || '').trim() === 'shipped');
  if (legacyShipped) {
    return {
      totalLines,
      shippedLines: totalLines,
      unshippedLines: 0,
      status: 'shipped',
      label: 'ارسال‌شده',
      coveredLineIds: lines.map((ln) => ln.lineId),
      remainingLineIds: [],
      legacyShippedFallback: true,
    };
  }
  const shippedLines = coveredLineIds.length;
  const unshippedLines = remainingLineIds.length;
  const status =
    totalLines === 0 || shippedLines === 0
      ? 'unshipped'
      : unshippedLines === 0
        ? 'shipped'
        : 'partial';
  const label =
    status === 'shipped'
      ? 'ارسال‌شده'
      : status === 'partial'
        ? `ارسال جزئی (${shippedLines} از ${totalLines} محصول)`
        : 'ارسال‌نشده';

  return {
    totalLines,
    shippedLines,
    unshippedLines,
    status,
    label,
    coveredLineIds,
    remainingLineIds,
  };
}

/**
 * رندر مشترک خلاصه و فهرست خطوط محصول سفارش (برای تب سفارش‌ها و صف ارسال بدون کد تکراری)
 */
export function renderOrderProductsListHtml(
  order,
  { compact = false, showSummaryHeader = true, showBarcode = true, wrapperClass = 'pk-lines-list' } = {}
) {
  const lines = deriveDisplayLines(order);
  const cov = computeOrderShipmentCoverage(order);
  const bcMap = getLineBarcodeMap(order);
  const displayOnly = lines.some((l) => l.displayOnly);
  const orderShipped = displayOnly && (cov.legacyShippedFallback === true || cov.status === 'shipped');
  const headerHtml = showSummaryHeader
    ? displayOnly
      ? `<div class="small muted">📦 ${faNumber(lines.length)} محصول${orderShipped ? ' (سفارش ارسال‌شده)' : ''}</div>`
      : `<div class="small muted">📦 ${faNumber(cov.totalLines)} محصول (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)} ارسال‌شده)</div>`
    : '';
  if (!lines.length) {
    return { headerHtml, listHtml: '', fullHtml: headerHtml, cov, lines };
  }
  const rowsHtml = lines
    .map((ln) => {
      const prc = bcMap.get(ln.lineId);
      const isShipped = displayOnly ? orderShipped : Boolean(prc?.barcode) || cov.legacyShippedFallback === true;
      const lnCs = [ln.color ? String(ln.color).trim() : '', ln.size ? `سایز ${faNumber(ln.size)}` : '']
        .filter(Boolean)
        .join(' / ');
      const qtyTxt = `× ${faNumber(ln.qty || 1)}`;
      const pillHtml = isShipped
        ? prc?.barcode && showBarcode
          ? `<span class="pill pill-ok">ارسال‌شده · <bdi dir="ltr" class="mono">${esc(prc.barcode)}</bdi></span>`
          : '<span class="pill pill-ok">ارسال‌شده</span>'
        : '<span class="pill pill-warn">منتظر بسته</span>';
      if (compact) {
        return `<div class="toolbar justify-between gap-xs small">
          <span>${esc(ln.name || 'محصول')}${lnCs ? ` <span class="muted">(${esc(lnCs)})</span>` : ''} ${qtyTxt}</span>
          ${pillHtml}
        </div>`;
      }
      return `<div class="toolbar justify-between gap-xs">
        <span>👞 ${esc(ln.name || 'محصول')}${lnCs ? ` <span class="muted">(${esc(lnCs)})</span>` : ''} ${qtyTxt}</span>
        ${pillHtml}
      </div>`;
    })
    .join('');
  const listHtml = `<div class="stack gap-xs small ${esc(wrapperClass)}">${rowsHtml}</div>`;
  return {
    headerHtml,
    listHtml,
    fullHtml: `${headerHtml}${listHtml}`,
    cov,
    lines,
  };
}

/**
 * وضعیت ارسال مشتق از پوشش خطوط سفارش:
 * 'unshipped' | 'partial' | 'shipped'
 */
export function deriveShipStatusFromLines(order) {
  if (!order || typeof order !== 'object') return 'unshipped';
  return computeOrderShipmentCoverage(order).status;
}

function normBarcodeCmp(raw) {
  return toLatinDigits(String(raw || '')).replace(/\s+/g, '').trim().toUpperCase();
}

/**
 * جلوگیری از ثبت بارکد تکراری در کل سیستم یا دوبار روی یک خط سفارش
 */
export function checkBarcodeDuplicateForLines(
  allOrders = [],
  targetOrderId = '',
  targetLineIds = [],
  rawBarcode = '',
  { allowOrderIds = null } = {}
) {
  const cleanBc = toLatinDigits(String(rawBarcode || '')).replace(/\s+/g, '').trim();
  if (!cleanBc) return { ok: false, error: 'شماره بارکد خالی است.' };
  const needle = normBarcodeCmp(cleanBc);
  const lineSet = new Set((Array.isArray(targetLineIds) ? targetLineIds : []).map((id) => String(id)));
  const allowSet = allowOrderIds ? new Set([...allowOrderIds].map((id) => String(id))) : null;

  for (const ord of Array.isArray(allOrders) ? allOrders : []) {
    if (!ord || ord.archived) continue;
    const parcels = deriveOrderParcels(ord);
    for (const prc of parcels) {
      if (normBarcodeCmp(prc.barcode) !== needle) continue;
      if (String(ord.id) !== String(targetOrderId)) {
        if (allowSet && allowSet.has(String(ord.id))) continue;
        const refCode = ord.oc || ord.code || ord.id;
        return {
          ok: false,
          error: `این بارکد قبلاً به سفارش #${refCode} وصل شده است.`,
          duplicateOrderId: ord.id,
          duplicateOrderCode: refCode,
        };
      }
      const overlap = (prc.lineIds || []).filter((lid) => lineSet.has(String(lid)));
      if (overlap.length > 0) {
        return {
          ok: false,
          error: 'این بارکد قبلاً روی همین محصول ثبت شده است.',
          duplicateLineIds: overlap,
        };
      }
    }
  }

  return { ok: true, barcode: cleanBc };
}

function normPhoneSimple(raw) {
  const d = toLatinDigits(String(raw || '')).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0098')) return d.slice(4);
  if (d.startsWith('98') && d.length >= 12) return `0${d.slice(2)}`;
  if (d.length === 10 && d.startsWith('9')) return `0${d}`;
  return d;
}

/**
 * پیدا کردن سفارش‌ها و خطوط یک مشتری برای اتصال خودکار یا انتخاب تیک‌دار.
 * اگر مشتری دقیقاً یک سفارش غیرلغو تک‌خطیِ ارسال‌نشده داشته باشد: `autoDirect = true`.
 */
export function findCustomerOrderLineCandidates(allOrders = [], hint = {}, { excludeCancelled = true } = {}) {
  const hintOrderId = cleanText(hint?.orderId || '', 80);
  const hintCode = Number(hint?.customerCode || hint?.cc || 0);
  const hintPhone = normPhoneSimple(hint?.phone || '');
  const hintName = cleanText(hint?.customerName || hint?.name || '', 80).toLowerCase();
  const hintCity = cleanText(hint?.city || '', 40).toLowerCase();

  const matches = [];
  for (const ord of Array.isArray(allOrders) ? allOrders : []) {
    if (!ord || ord.archived) continue;
    if (excludeCancelled && ord.status === 'cancelled') continue;
    let matched = false;
    if (hintOrderId && String(ord.id) === hintOrderId) matched = true;
    else if (hintCode >= 1001 && Number(ord.customerCode || ord.cc || 0) === hintCode) matched = true;
    else if (hintPhone && hintPhone.length >= 10 && normPhoneSimple(ord.phone) === hintPhone) matched = true;
    else if (!hintPhone && hintCode < 1001 && hintName) {
      const oName = cleanText(ord.customerName || '', 80).toLowerCase();
      const oCity = cleanText(ord.city || '', 40).toLowerCase();
      if (oName === hintName && (!hintCity || !oCity || oCity === hintCity)) matched = true;
    }
    if (!matched) continue;
    const lines = deriveOrderLines(ord);
    const lineBarcodeMap = getLineBarcodeMap(ord);
    const coverage = computeOrderShipmentCoverage(ord);
    matches.push({ order: ord, lines, lineBarcodeMap, coverage });
  }

  const openMatches = matches.filter((m) => m.coverage.unshippedLines > 0);
  const autoDirect =
    openMatches.length === 1 &&
    openMatches[0].lines.length === 1 &&
    openMatches[0].coverage.unshippedLines === 1 &&
    openMatches[0].coverage.shippedLines === 0;

  return {
    autoDirect,
    singleOrder: autoDirect ? openMatches[0].order : null,
    singleLine: autoDirect ? openMatches[0].lines[0] : null,
    orders: matches,
  };
}

/**
 * اتصال یک بسته/بارکد به یک یا چند خط سفارش (تابع خالص؛ خروجی آماده اعمال و واگرد).
 * فقط وقتی تمام خطوط پوشش داده شوند `status = 'shipped'` می‌شود.
 */
export function attachParcelToOrderLines(
  order,
  {
    barcode,
    lineIds = [],
    carrierId = 'post',
    supplierId = '',
    date = '',
    parcelId = '',
    postageCost = undefined,
    actor = 'کاربر',
    source = 'manual',
    allOrders = null,
    allowOrderIds = null,
    delayDays = null,
    replaceExisting = false,
  } = {}
) {
  if (!order || typeof order !== 'object') {
    return { ok: false, error: 'سفارش معتبر نیست.' };
  }
  const cleanBc = toLatinDigits(String(barcode || '')).replace(/\s+/g, '').trim();
  if (!cleanBc) return { ok: false, error: 'شماره بارکد خالی است.' };

  const lines = deriveOrderLines(order);
  const lineById = new Map(lines.map((l) => [l.lineId, l]));
  const validLineIdsSet = new Set(lines.map((l) => l.lineId));
  const selectedIds = [...new Set((Array.isArray(lineIds) ? lineIds : []).map((id) => cleanText(id, 80)).filter((id) => validLineIdsSet.has(id)))];
  if (!selectedIds.length) {
    return { ok: false, error: 'حداقل یک محصول از سفارش را انتخاب کنید.' };
  }

  if (Array.isArray(allOrders)) {
    const dup = checkBarcodeDuplicateForLines(allOrders, order.id, selectedIds, cleanBc, { allowOrderIds });
    if (!dup.ok) return dup;
  } else {
    const dup = checkBarcodeDuplicateForLines([order], order.id, selectedIds, cleanBc, { allowOrderIds });
    if (!dup.ok) return dup;
  }

  const prevParcels = deriveOrderParcels(order);
  const cleanBcNorm = normBarcodeCmp(cleanBc);
  const conflictLines = [];
  for (const p of prevParcels) {
    if (normBarcodeCmp(p.barcode) === cleanBcNorm) continue;
    for (const lid of p.lineIds || []) {
      if (selectedIds.includes(lid)) {
        const ln = lineById.get(lid);
        conflictLines.push({
          lineId: lid,
          lineName: ln?.name || lid,
          existingBarcode: p.barcode,
          carrierId: p.carrierId || 'post',
          date: p.date || '',
        });
      }
    }
  }
  if (conflictLines.length > 0 && !replaceExisting) {
    const uniqueBcs = [...new Set(conflictLines.map((c) => c.existingBarcode))];
    const bcLabel = uniqueBcs.join('، ');
    return {
      ok: false,
      needsReplaceConfirm: true,
      conflictLines,
      error: `این محصول قبلاً با بارکد ${bcLabel} ارسال شده است.`,
    };
  }

  const resolvedDate = cleanText(date || order.date || '', 20);
  const resolvedCarrier = cleanText(carrierId || order.carrierId || 'post', 40) || 'post';

  // حذف خطوط انتخاب‌شده از بسته‌ی قدیمی دیگر (در صورت جایگزینی صریح بارکد یک خط)
  const nextParcels = prevParcels
    .map((p) => ({
      ...p,
      lineIds: (p.lineIds || []).filter((lid) => !selectedIds.includes(lid)),
    }))
    .filter((p) => p.lineIds.length > 0);

  // اگر همین بارکد روی همین سفارش از قبل بوده، خطوط جدید را به همان بسته اضافه کن (بدون ایجاد بسته تکراری)
  const existingSameBc = nextParcels.find((p) => normBarcodeCmp(p.barcode) === cleanBcNorm);
  let activeParcel;
  if (existingSameBc) {
    existingSameBc.lineIds = [...new Set([...existingSameBc.lineIds, ...selectedIds])];
    existingSameBc.carrierId = resolvedCarrier;
    if (supplierId) existingSameBc.supplierId = cleanText(supplierId, 60);
    if (resolvedDate) existingSameBc.date = resolvedDate;
    if (postageCost !== undefined && postageCost !== null && postageCost !== '') {
      existingSameBc.postageCost = Math.max(0, Math.round(Number(postageCost) || 0));
    }
    activeParcel = existingSameBc;
  } else {
    const newId = cleanText(parcelId || `${order.id}_prc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 80);
    activeParcel = {
      id: newId,
      barcode: cleanBc,
      carrierId: resolvedCarrier,
      supplierId: cleanText(supplierId || '', 60),
      date: resolvedDate,
      lineIds: selectedIds,
      ...(postageCost !== undefined && postageCost !== null && postageCost !== ''
        ? { postageCost: Math.max(0, Math.round(Number(postageCost) || 0)) }
        : {}),
    };
    nextParcels.push(activeParcel);
  }

  const coverage = computeOrderShipmentCoverage({ ...order, lines, parcels: nextParcels });
  const isFullShip = coverage.status === 'shipped';
  const replacedBarcodes = [...new Set(conflictLines.map((c) => c.existingBarcode))];
  const prevBarcode = replacedBarcodes.length ? replacedBarcodes.join('، ') : (order.parcel?.barcode || order.barcode || '—');

  const undoSnapshot = {
    parcels: Array.isArray(order.parcels) ? JSON.parse(JSON.stringify(order.parcels)) : undefined,
    parcel: order.parcel ? JSON.parse(JSON.stringify(order.parcel)) : null,
    barcode: order.barcode || '',
    carrierId: order.carrierId || '',
    shipStatus: order.shipStatus || 'unshipped',
    status: order.status || 'pending',
    delay: order.delay ?? null,
    match_reason: order.match_reason || '',
    historyLength: Array.isArray(order.history) ? order.history.length : 0,
    ...(conflictLines.length ? { replacedEntries: conflictLines } : {}),
  };

  const selectedNames = lines
    .filter((l) => selectedIds.includes(l.lineId))
    .map((l) => l.name)
    .join('، ');

  const patch = {
    parcels: nextParcels,
    barcode: activeParcel.barcode,
    carrierId: activeParcel.carrierId,
    parcel: {
      receiver: order.customerName || '',
      city: order.city || '',
      date: activeParcel.date,
      barcode: activeParcel.barcode,
      carrierId: activeParcel.carrierId,
    },
    shipStatus: coverage.status,
    status: isFullShip ? 'shipped' : order.status === 'cancelled' ? 'cancelled' : 'packing',
    delay: isFullShip && delayDays !== null ? delayDays : (isFullShip ? order.delay ?? null : null),
    barcodeNotified: nextParcels.length > 0 && nextParcels.every((p) => Boolean(p.notified)),
    match_reason: source === 'packing-scan' ? 'اسکن دوربین در بسته‌بندی' : source === 'parcel-assign' ? 'اتصال بسته به خطوط سفارش' : 'ثبت بارکد به خطوط سفارش',
    updatedAt: Date.now(),
  };

  const historyEntry = {
    at: Date.now(),
    date: resolvedDate,
    by: cleanText(actor || 'کاربر', 60),
    field: replacedBarcodes.length
      ? 'جایگزینی بارکد ارسال'
      : isFullShip
        ? 'بارکد ارسال (کامل)'
        : 'بارکد ارسال (جزئی)',
    from: prevBarcode,
    to: `${activeParcel.barcode} ← [${selectedNames}] (${coverage.shippedLines}/${coverage.totalLines})`,
  };

  return {
    ok: true,
    patch,
    parcel: activeParcel,
    coverage,
    isFullShip,
    replacedBarcodes,
    historyEntry,
    undoSnapshot,
  };
}

/**
 * جداسازی بارکد از یک خط مشخص یا کل بسته (تابع خالص؛ خروجی آماده اعمال).
 */
export function detachBarcodeFromLine(order, { barcode = '', lineId = '', actor = 'کاربر', date = '' } = {}) {
  if (!order || typeof order !== 'object') return { ok: false, error: 'سفارش معتبر نیست.' };
  const prevParcels = deriveOrderParcels(order);
  if (!prevParcels.length) return { ok: false, error: 'این سفارش بارکدی ندارد.' };

  const targetBcNorm = normBarcodeCmp(barcode);
  const targetLineId = cleanText(lineId || '', 80);

  const nextParcels = [];
  let removedLabel = '';
  for (const p of prevParcels) {
    const bcMatch = targetBcNorm ? normBarcodeCmp(p.barcode) === targetBcNorm : false;
    if (targetLineId) {
      if ((bcMatch || !targetBcNorm) && p.lineIds.includes(targetLineId)) {
        const rest = p.lineIds.filter((lid) => lid !== targetLineId);
        removedLabel = `${p.barcode} از ${targetLineId}`;
        if (rest.length > 0) nextParcels.push({ ...p, lineIds: rest });
        continue;
      }
      nextParcels.push(p);
    } else if (bcMatch) {
      removedLabel = p.barcode;
      continue;
    } else {
      nextParcels.push(p);
    }
  }

  if (!removedLabel) {
    return { ok: false, error: 'بارکد یا خط موردنظر یافت نشد.' };
  }

  const lines = deriveOrderLines(order);
  const coverage = computeOrderShipmentCoverage({ ...order, lines, parcels: nextParcels, barcode: '', parcel: null });
  const latest = nextParcels.length ? nextParcels[nextParcels.length - 1] : null;
  const nextStatus =
    coverage.status === 'shipped'
      ? 'shipped'
      : coverage.status === 'partial'
        ? 'packing'
        : order.status === 'cancelled'
          ? 'cancelled'
          : 'pending';

  const patch = {
    parcels: nextParcels,
    barcode: latest ? latest.barcode : '',
    parcel: latest
      ? {
          receiver: order.customerName || '',
          city: order.city || '',
          date: latest.date,
          barcode: latest.barcode,
          carrierId: latest.carrierId,
        }
      : null,
    delay: coverage.status === 'shipped' ? (order.delay ?? null) : null,
    shipStatus: coverage.status,
    status: nextStatus,
    match_reason: nextParcels.length ? order.match_reason || '' : '',
    updatedAt: Date.now(),
  };

  const historyEntry = {
    at: Date.now(),
    date: cleanText(date || '', 20),
    by: cleanText(actor || 'کاربر', 60),
    field: 'جداسازی بارکد',
    from: removedLabel,
    to: coverage.label,
  };

  return { ok: true, patch, coverage, historyEntry };
}

/**
 * محاسبه سود و حاشیه سود به تفکیک هر خط، تأمین‌کننده و محصول (سازگار با سفارش‌های قدیمی و چندمحصولی).
 * سود سفارش = جمع (فروش - خرید) تمام خطوط.
 */
export function computeOrderLinesProfitBreakdown(order, orderFin = null) {
  const lines = deriveOrderLines(order, orderFin);
  const items = lines.map((ln) => {
    const qty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
    const saleTotal = qty * Math.max(0, Math.round(Number(ln.unitPrice || 0)));
    const buyTotal = qty * Math.max(0, Math.round(Number(ln.buyPrice || 0)));
    const profit = saleTotal - buyTotal;
    return {
      lineId: ln.lineId,
      name: ln.name,
      qty,
      supplierId: ln.sourcing === 'warehouse' ? '' : (ln.supplierId || ''),
      supplier: ln.sourcing === 'warehouse' ? WAREHOUSE_SUPPLIER_LABEL : (ln.supplier || 'نامشخص'),
      sourcing: ln.sourcing,
      saleTotal,
      buyTotal,
      profit,
    };
  });
  const totalSale = items.reduce((s, it) => s + it.saleTotal, 0);
  const totalBuy = items.reduce((s, it) => s + it.buyTotal, 0);
  const totalProfit = totalSale - totalBuy;

  const bySupplier = {};
  const byProduct = {};
  for (const it of items) {
    const sk = it.supplierId || it.supplier || 'نامشخص';
    if (!bySupplier[sk]) {
      bySupplier[sk] = { supplierKey: sk, supplier: it.supplier, supplierId: it.supplierId, sale: 0, buy: 0, profit: 0, qty: 0 };
    }
    bySupplier[sk].sale += it.saleTotal;
    bySupplier[sk].buy += it.buyTotal;
    bySupplier[sk].profit += it.profit;
    bySupplier[sk].qty += it.qty;

    const pk = it.name || 'کالای سفارش';
    if (!byProduct[pk]) {
      byProduct[pk] = { name: pk, sale: 0, buy: 0, profit: 0, qty: 0 };
    }
    byProduct[pk].sale += it.saleTotal;
    byProduct[pk].buy += it.buyTotal;
    byProduct[pk].profit += it.profit;
    byProduct[pk].qty += it.qty;
  }

  return {
    items,
    totalSale,
    totalBuy,
    totalProfit,
    bySupplier: Object.values(bySupplier),
    byProduct: Object.values(byProduct),
  };
}

/**
 * تشخیص قطعی نقش بسته‌بند (packer) بر اساس وضعیت نقش کلاینت
 */
export function isPackerRoleState(roleState) {
  if (!roleState || typeof roleState !== 'object') return false;
  const r = String(roleState.role || '').trim().toLowerCase();
  const rk = String(roleState.roleKey || '').trim().toLowerCase();
  return r === 'packer' || rk === 'packer';
}

/**
 * آیا نقش اجازه دیدن قیمت خرید (`buyPrice`) خطوط سفارش را دارد؟
 * نقش بسته‌بند همیشه مسدود است حتی اگر کلید اشتباه روی نقش او فعال باشد.
 */
export function canViewOrderBuyPrice(roleState) {
  if (!roleState || typeof roleState !== 'object') return false;
  if (isPackerRoleState(roleState)) return false;
  if (roleState.isAdmin) return true;
  const perms = Array.isArray(roleState.permissions) ? roleState.permissions : [];
  return perms.includes('*') || perms.includes('accounting.view') || perms.includes('acc.view');
}

const SENSITIVE_HISTORY_FIELD_RX = /(موبایل|تلفن|شماره|آدرس|نشانی|کد\s*پستی|پستی|قیمت\s*خرید|خرید|تأمین|بدهی|phone|address|postal|buy)/i;

/**
 * آیا این ردیف از تاریخچه سفارش برای نقش بسته‌بند حساس است و نباید نمایش داده شود؟
 */
export function isSensitiveHistoryFieldForPacker(fieldLabel) {
  return SENSITIVE_HISTORY_FIELD_RX.test(String(fieldLabel || ''));
}

/**
 * ماسک‌کردن شماره موبایل، تلفن ثابت، کد پستی ۱۰ رقمی و برچسب‌های نشانی در متن آزاد (یادداشت/تاریخچه)
 */
export function maskSensitiveTextForPacker(rawText) {
  let s = String(rawText ?? '');
  if (!s) return '';
  // تبدیل ارقام فارسی/عربی برای تشخیص دقیق الگوهای حساس
  const normDigits = (m) => toLatinDigits(m);
  // پنهان کردن کامل آدرس/نشانی (ممکن است با ویرگول فارسی جدا شده باشد)
  s = s.replace(/(آدرس|نشانی)\s*[:：\-]?\s*[^\n\r|؛·]+/gi, '$1: ***');
  // پنهان کردن مقدار کد پستی/موبایل/تلفن تا جداکننده بعدی
  s = s.replace(/(کد\s*پستی|موبایل|تلفن)\s*[:：\-]?\s*[^\n\r|؛,،·]+/gi, '$1: ***');
  // موبایل ایران (09xxxxxxxxx, +989xxxxxxxxx, 00989xxxxxxxxx با فاصله یا خط تیره و ارقام فارسی/لاتین)
  s = s.replace(/(?:\+|00)?[0-9۰-۹٠-٩][\s\-]?[0-9۰-۹٠-٩]{2,3}[\s\-]?[0-9۰-۹٠-٩]{3}[\s\-]?[0-9۰-۹٠-٩]{4,6}/g, (hit) => {
    const d = normDigits(hit).replace(/\D+/g, '');
    if (/^(?:989|00989|09)\d{9}$/.test(d) || /^9\d{9}$/.test(d)) return '***';
    if (/^\d{10}$/.test(d)) return '***'; // کد پستی ۱۰ رقمی
    if (/^0\d{10}$/.test(d)) return '***'; // تلفن ثابت با کد شهر
    return hit;
  });
  return s;
}

/**
 * پاک‌سازی شیء سفارش برای رندر ایمن بر اساس نقش کاربر (بدون تغییر روی شیء اصلی)
 */
export function sanitizeOrderForClientRole(order, roleState) {
  if (!order || typeof order !== 'object') return order;
  const packer = isPackerRoleState(roleState);
  const showBuy = canViewOrderBuyPrice(roleState);
  if (!packer && showBuy) return order;

  const out = { ...order };
  if (Array.isArray(order.lines)) {
    out.lines = order.lines.map((ln) => {
      if (!ln || typeof ln !== 'object') return ln;
      const copy = { ...ln };
      if (!showBuy) delete copy.buyPrice;
      if (packer) {
        delete copy.supplierId;
        delete copy.supplier;
        delete copy.payableStatus;
        delete copy.dueBarcode;
        delete copy.dueAt;
      }
      return copy;
    });
  }
  if (!packer) {
    if (out.accounting && typeof out.accounting === 'object') {
      const accCopy = { ...out.accounting };
      delete accCopy.buyCost;
      out.accounting = accCopy;
    }
    return out;
  }

  // قفل سخت نقش بسته‌بند: تلفن، آدرس، کدپستی، قیمت خرید و داده‌های مالی تأمین‌کننده حذف/ماسک می‌شوند
  out.phone = '***';
  out.displayPhone = '***';
  out.address = '***';
  out.postal_code = '***';
  out.postalCode = '***';
  delete out.canonicalPhone;
  delete out.buyPrice;
  delete out.accounting;
  if (out.notes) out.notes = maskSensitiveTextForPacker(out.notes);
  if (out.manualNote && typeof out.manualNote === 'object') {
    out.manualNote = { ...out.manualNote, t: maskSensitiveTextForPacker(out.manualNote.t || '') };
  }
  if (out.parcel && typeof out.parcel === 'object') {
    const pCopy = { ...out.parcel };
    delete pCopy.phone;
    delete pCopy.address;
    delete pCopy.postal_code;
    delete pCopy.postalCode;
    delete pCopy.postageCost;
    out.parcel = pCopy;
  }
  if (Array.isArray(out.parcels)) {
    out.parcels = out.parcels.map((p) => {
      if (!p || typeof p !== 'object') return p;
      const pCopy = { ...p };
      delete pCopy.phone;
      delete pCopy.address;
      delete pCopy.postal_code;
      delete pCopy.postalCode;
      delete pCopy.postageCost;
      delete pCopy.supplierId;
      return pCopy;
    });
  }
  if (Array.isArray(out.history)) {
    out.history = out.history
      .filter((h) => h && !isSensitiveHistoryFieldForPacker(h.field))
      .map((h) => ({
        ...h,
        from: maskSensitiveTextForPacker(h.from || ''),
        to: maskSensitiveTextForPacker(h.to || ''),
      }));
  }
  if (Array.isArray(out.returns)) {
    out.returns = out.returns.map((r) => (r ? { ...r, note: maskSensitiveTextForPacker(r.note || '') } : r));
  }
  return out;
}

/**
 * فهرست بسته‌های دارای بارکد که هنوز به مشتری اطلاع‌رسانی نشده‌اند (سازگار با سفارش‌های قدیمی و چندبسته‌ای)
 */
export function getUnnotifiedParcels(order) {
  if (!order || order.archived) return [];
  if (Array.isArray(order.parcels) && order.parcels.length > 0) {
    return order.parcels.filter((p) => p && cleanText(p.barcode || '', 60) && !p.notified);
  }
  const legacyBc = cleanText(order.parcel?.barcode || order.barcode || '', 60);
  if (!legacyBc || order.barcodeNotified || order.barcodeNotifiedAt) return [];
  return [
    {
      id: `${cleanText(order.id || 'ord', 60)}_prc_1`,
      barcode: legacyBc,
      carrierId: cleanText(order.parcel?.carrierId || order.carrierId || 'post', 40) || 'post',
      date: cleanText(order.parcel?.date || order.date || '', 20),
      lineIds: deriveOrderLines(order).map((l) => l.lineId),
      notified: false,
    },
  ];
}

/**
 * علامت‌زدن اطلاع‌رسانی فقط برای یک بسته مشخص (بدون دوباره پیام دادن به بسته‌های قبلی و بدون نادیده گرفتن بسته‌های بعدی)
 */
export function markParcelBarcodeNotified(order, barcode, { actor = 'کاربر', at = Date.now() } = {}) {
  if (!order || typeof order !== 'object') return { ok: false, allNotified: false };
  const targetBc = normBarcodeCmp(barcode);
  if (!targetBc) return { ok: false, allNotified: false };
  const prevParcels = deriveOrderParcels(order);
  let matched = false;
  const nextParcels = prevParcels.map((p) => {
    if (normBarcodeCmp(p.barcode) === targetBc) {
      matched = true;
      return { ...p, notified: true, notifiedAt: at, notifiedBy: cleanText(actor, 60) };
    }
    return { ...p };
  });
  if (!matched) return { ok: false, allNotified: false };
  const allNotified = nextParcels.every((p) => Boolean(p.notified));
  order.parcels = nextParcels;
  order.barcodeNotified = allNotified;
  if (allNotified) {
    order.barcodeNotifiedAt = at;
    order.barcodeNotifiedBy = cleanText(actor, 60);
  }
  order.updatedAt = at;
  return { ok: true, allNotified, parcels: nextParcels };
}

/**
 * ادغام ایمن و هم‌زمان آرایه‌ی بسته‌های یک سفارش بر اساس `id` و `barcode` (آماده برای همگام‌سازی زنده/سرور)
 * تا اگر دو کاربر هم‌زمان دو بسته‌ی مختلف برای یک سفارش ثبت کنند، هیچ‌کدام گم نشوند.
 */
export function mergeOrderParcelsById(localParcels = [], remoteParcels = []) {
  const byId = new Map();
  const byBc = new Map();
  const push = (p) => {
    if (!p || typeof p !== 'object') return;
    const bc = normBarcodeCmp(p.barcode);
    const id = cleanText(p.id || '', 80);
    if (!bc && !id) return;
    const existing = (id && byId.get(id)) || (bc && byBc.get(bc)) || null;
    if (!existing) {
      const copy = {
        ...p,
        lineIds: Array.isArray(p.lineIds) ? [...new Set(p.lineIds.map(String))] : [],
      };
      if (id) byId.set(id, copy);
      if (bc) byBc.set(bc, copy);
      return;
    }
    existing.lineIds = [...new Set([...(existing.lineIds || []), ...(Array.isArray(p.lineIds) ? p.lineIds.map(String) : [])])];
    if (!existing.notified && p.notified) {
      existing.notified = true;
      existing.notifiedAt = p.notifiedAt || existing.notifiedAt;
      existing.notifiedBy = p.notifiedBy || existing.notifiedBy;
    }
    if (!existing.postageCost && p.postageCost) existing.postageCost = p.postageCost;
    if (!existing.supplierId && p.supplierId) existing.supplierId = p.supplierId;
    if (!existing.date && p.date) existing.date = p.date;
  };
  for (const p of Array.isArray(localParcels) ? localParcels : []) push(p);
  for (const p of Array.isArray(remoteParcels) ? remoteParcels : []) push(p);
  return [...new Set([...byId.values(), ...byBc.values()])];
}

