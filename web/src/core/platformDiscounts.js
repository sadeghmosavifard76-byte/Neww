/**
 * موتور خالص تخفیف‌های پلتفرم (اسنپ‌پی، دیجی‌پی، ترب‌پی و سایر کانال‌های قسطی) — گام ۹
 *
 * بدون وابستگی به DOM یا window؛ تمام محاسبات با عدد صحیح تومان انجام می‌شود.
 * - روش الف: تقسیم مبلغ کل تخفیف یک بازه (متناسب با مبلغ فروش با توزیع باقی‌مانده، مساوی، یا انتخاب‌شده)
 * - روش ب: تطبیق لیست کد سفارش پلتفرم + مبلغ از اکسل/متن چسبانده‌شده با سفارش‌های سیستم
 * - جریان اجباری پیش‌نمایش ← تأیید ← اعمال، با هشدار ماه بسته و تشخیص سفارش‌های تسویه‌شده
 */

import { cleanText } from './security.js';
import { toLatinDigits, toJalaliISO, faNumber } from './jalali.js';
import {
  MAX_SAFE_TOMAN_V6 as MAX_SAFE_TOMAN,
  normalizeChannelKey,
  parseJalaliV6,
  Fees,
} from './accountingModelV6.js';
import { parsePlatformNumber } from './platformReconcile.js';

function roundToman(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

export function normalizeDiscountRef(raw) {
  return cleanText(toLatinDigits(String(raw ?? '')).trim(), 80);
}

function orderGrossToman(order) {
  if (!order) return 0;
  if (Number(order.amountRial) > 0) return Math.round(Number(order.amountRial) / 10);
  if (Number(order.amountToman) > 0) return Math.round(Number(order.amountToman));
  return Math.max(0, roundToman(order.amount || 0));
}

function orderNetSalesToman(order, om = {}) {
  const gross = orderGrossToman(order);
  const type = om?.type || (order?.status === 'exchange' ? 'exchange' : 'none');
  let returnAmount = 0;
  if (type === 'return') {
    returnAmount = Number(om?.returnAmount) > 0 ? roundToman(om.returnAmount) : gross;
  } else if (type === 'exchange') {
    const newPrice = Number(om?.newPrice) > 0 ? roundToman(om.newPrice) : 0;
    if (newPrice > 0) returnAmount = gross - newPrice;
    else if (om?.returnAmount !== undefined && om?.returnAmount !== '' && Number(om.returnAmount) !== 0) {
      returnAmount = roundToman(om.returnAmount);
    }
  } else if (Array.isArray(order?.returns) && order.returns.length > 0) {
    returnAmount = order.returns.reduce((s, r) => s + Math.max(0, roundToman(r?.refundAmount || 0)), 0);
  }
  return Math.max(0, gross - returnAmount);
}

/**
 * تقسیم مبلغ کل صحیح تومان بین ردیف‌های کاندید با روش باقی‌مانده (آخرین ردیف اختلاف گردکردن را می‌گیرد)
 * تا همیشه `sum(amount) === totalAmount` برقرار باشد.
 */
export function splitDiscountAmount(totalAmount, candidateRows = [], { mode = 'proportional', selectedOrderIds = [] } = {}) {
  const total = roundToman(totalAmount);
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_SAFE_TOMAN) {
    throw new Error('مبلغ کل تخفیف باید یک عدد صحیح مثبت و معتبر به تومان باشد.');
  }

  let pool = (candidateRows || []).filter((r) => r && r.orderId);
  if (mode === 'selected') {
    const selSet = new Set((selectedOrderIds || []).map((x) => String(x)));
    pool = pool.filter((r) => selSet.has(String(r.orderId)));
  }
  if (!pool.length) {
    throw new Error('هیچ سفارش واجد شرایطی برای تقسیم تخفیف یافت نشد.');
  }

  const count = pool.length;
  const allocations = [];
  let distributed = 0;

  if (mode === 'equal') {
    const base = Math.floor(total / count);
    for (let i = 0; i < count; i += 1) {
      const amount = i === count - 1 ? total - distributed : base;
      distributed += amount;
      allocations.push({ ...pool[i], amount });
    }
    return allocations;
  }

  // حالت متناسب با فروش خالص (پیش‌فرض) یا سفارش‌های انتخاب‌شده به نسبت فروششان
  const weights = pool.map((r) => Math.max(0, roundToman(r.netSales ?? r.gross ?? 0)));
  const totalWeight = weights.reduce((s, w) => s + w, 0);

  if (totalWeight <= 0) {
    const base = Math.floor(total / count);
    for (let i = 0; i < count; i += 1) {
      const amount = i === count - 1 ? total - distributed : base;
      distributed += amount;
      allocations.push({ ...pool[i], amount });
    }
    return allocations;
  }

  for (let i = 0; i < count; i += 1) {
    let amount;
    if (i === count - 1) {
      amount = total - distributed;
    } else {
      amount = Math.floor((total * weights[i]) / totalWeight);
    }
    distributed += amount;
    allocations.push({ ...pool[i], amount });
  }
  return allocations;
}

/**
 * پارس متن چسبانده‌شده یا ردیف‌های اکسل برای ورود تخفیف بر اساس کد سفارش پلتفرم.
 * پشتیبانی از:
 * - «کد [فاصله/تب/کاما/سمیکالن] مبلغ»
 * - جدول اکسل دارای ستون‌های کد/مرجع و مبلغ تخفیف
 * - لیست فقط کد (وقتی مبلغ از totalFallback یا ردیف گزارش ماهانه پلتفرم می‌آید)
 */
export function parseDiscountImportTextOrRows(input, { isRial = false, refColumn = '', amountColumn = '' } = {}) {
  const entries = [];
  const duplicateRefs = [];
  const invalidRows = [];
  const seenRefs = new Map();

  const recordRow = (rowNum, rawRef, rawAmt, extra = {}) => {
    const ref = normalizeDiscountRef(rawRef);
    if (!ref) {
      invalidRows.push({ rowNum, ref: '', reason: 'کد سفارش پلتفرم خالی است.' });
      return;
    }

    const prevIdx = seenRefs.get(ref);
    const parsedAmt = parsePlatformNumber(rawAmt, { isRial });
    if (!parsedAmt.ok) {
      invalidRows.push({ rowNum, ref, reason: parsedAmt.error || 'مبلغ نامعتبر است.' });
      return;
    }

    const amount = parsedAmt.empty ? 0 : parsedAmt.value;
    if (prevIdx !== undefined) {
      duplicateRefs.push({ rowNum, ref, amount, firstRowNum: entries[prevIdx]?.rowNum || 0 });
      return;
    }

    seenRefs.set(ref, entries.length);
    entries.push({
      rowNum,
      ref,
      amount,
      hasExplicitAmount: !parsedAmt.empty && amount > 0,
      note: cleanText(extra.note || '', 120),
    });
  };

  if (Array.isArray(input)) {
    input.forEach((row, idx) => {
      if (!row || typeof row !== 'object') return;
      const keys = Object.keys(row);
      const rKey =
        (refColumn && keys.includes(refColumn) && refColumn) ||
        keys.find((k) => /کد|مرجع|شماره|ref|order|id/i.test(k)) ||
        keys[0];
      const aKey =
        (amountColumn && keys.includes(amountColumn) && amountColumn) ||
        keys.find((k) => /تخفیف|مبلغ|یارانه|discount|amount|subsidy/i.test(k) && k !== rKey) ||
        keys[1];
      recordRow(idx + 2, row[rKey], aKey ? row[aKey] : '', { note: row['توضیح'] || row.note || '' });
    });
    return { entries, duplicateRefs, invalidRows };
  }

  const lines = String(input ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  lines.forEach((line, idx) => {
    const rowNum = idx + 1;
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : line.includes(',') ? ',' : null;
    let parts = sep
      ? line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1'))
      : line.split(/\s+/);

    // رد کردن سطر هدر متنی (مثلاً «کد سفارش | مبلغ تخفیف»)
    if (idx === 0 && parts[0] && /(کد|شماره|مرجع|order|ref)/i.test(parts[0]) && (!parts[1] || !/\d/.test(toLatinDigits(parts[1])))) {
      return;
    }

    if (parts.length === 1) {
      recordRow(rowNum, parts[0], '');
    } else if (parts.length === 2) {
      recordRow(rowNum, parts[0], parts[1]);
    } else {
      recordRow(rowNum, parts[0], parts[1], { note: parts.slice(2).join(' ') });
    }
  });

  return { entries, duplicateRefs, invalidRows };
}

function isOrderSettledInAccData(orderId, accData = {}) {
  const fin = accData?.orderFin?.[orderId];
  if (fin?.settleStatus === 'settled') return true;
  for (const st of accData?.settlements || []) {
    if (!st || st.deletedAt || st.status !== 'confirmed') continue;
    for (const al of st.allocations || []) {
      if (al?.orderId === orderId && roundToman(al.amount) > 0) return true;
    }
  }
  return false;
}

/**
 * تطبیق کدهای تخفیف پلتفرم با سفارش‌های سیستم (از طریق platformOrderRef یا کد سفارش)
 */
export function matchDiscountRefsToOrders(entries = [], { orders = [], accData = {}, omMap = {}, platform = '' } = {}) {
  const targetPlat = platform ? normalizeChannelKey(platform) : '';
  const platformSalesByOrderId = new Map();
  const saleByRef = new Map();

  for (const ps of accData?.platformSales || []) {
    if (!ps || ps.deletedAt || ps.matchStatus === 'ignored') continue;
    const pKey = normalizeChannelKey(ps.platform);
    if (targetPlat && pKey !== targetPlat) continue;
    if (ps.matchedOrderId) platformSalesByOrderId.set(ps.matchedOrderId, ps);
    const ref = normalizeDiscountRef(ps.platformOrderRef);
    if (ref) saleByRef.set(ref, ps);
  }

  const refToOrder = new Map();
  const codeToOrder = new Map();

  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap?.[o.id] || {};
    if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) continue;
    const fin = accData?.orderFin?.[o.id] || {};
    const ch = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
    if (targetPlat && ch !== targetPlat) continue;

    const ps = platformSalesByOrderId.get(o.id);
    const refs = [
      normalizeDiscountRef(fin.platformOrderRef),
      normalizeDiscountRef(o.platformOrderRef),
      normalizeDiscountRef(ps?.platformOrderRef),
    ].filter(Boolean);

    for (const r of refs) {
      if (!refToOrder.has(r)) refToOrder.set(r, o);
    }

    const code = normalizeDiscountRef(o.stableCode || o.code || o.oc);
    if (code && !codeToOrder.has(code)) codeToOrder.set(code, o);
  }

  const matched = [];
  const unmatched = [];
  const duplicateOrders = [];
  const usedOrderIds = new Set();

  for (const entry of entries || []) {
    const ref = normalizeDiscountRef(entry?.ref);
    if (!ref) continue;
    let ord = refToOrder.get(ref) || null;
    let matchSource = ord ? 'platformOrderRef' : '';
    if (!ord) {
      const sale = saleByRef.get(ref);
      if (sale?.matchedOrderId) {
        ord = (orders || []).find((o) => o && !o.archived && o.id === sale.matchedOrderId) || null;
        if (ord) matchSource = 'platformSales';
      }
    }
    if (!ord) {
      ord = codeToOrder.get(ref) || null;
      if (ord) matchSource = 'orderCode';
    }

    if (!ord) {
      unmatched.push({ ...entry, ref, reason: 'سفارش متناظر با این کد در پلتفرم انتخاب‌شده یافت نشد.' });
      continue;
    }

    if (usedOrderIds.has(ord.id)) {
      duplicateOrders.push({ ...entry, ref, orderId: ord.id, code: ord.stableCode || ord.code || '' });
      continue;
    }
    usedOrderIds.add(ord.id);

    matched.push({
      ...entry,
      ref,
      order: ord,
      orderId: ord.id,
      matchSource,
      alreadySettled: isOrderSettledInAccData(ord.id, accData),
    });
  }

  return { matched, unmatched, duplicateOrders };
}

/**
 * امضای قطعی یک دسته تخفیف برای جلوگیری از اعمال تکراری
 */
export function computeDiscountBatchSignature({ platform = '', adjustments = [], mode = 'bulk', fromDate = '', toDate = '' } = {}) {
  const normPlat = normalizeChannelKey(platform);
  const parts = [...(adjustments || [])]
    .map((a) => `${String(a.orderId || '')}:${roundToman(a.amount)}`)
    .sort()
    .join('|');
  return `${normPlat}::${mode}::${fromDate || ''}..${toDate || ''}::${parts}`;
}

/**
 * پیش‌نمایش کامل دسته تخفیف پلتفرم قبل از تأیید و اعمال:
 * محاسبه دقیق اثر روی کارمزد، خالص قابل دریافت (103) و سود خالص سفارش (قبل/بعد)،
 * تشخیص ماه‌های بسته، سفارش‌های تسویه‌شده (بستانکاری بازگشتی از پلتفرم)، موارد تکراری/ناشناخته و مبالغ غیرمنطقی.
 */
export function previewDiscountBatch({
  platform = 'snap',
  mode = 'bulk',
  fromDate = '',
  toDate = '',
  totalAmount = 0,
  splitMode = 'proportional',
  selectedOrderIds = [],
  entries = [],
  duplicateRefs = [],
  invalidRows = [],
  orders = [],
  accData = {},
  omMap = {},
  settings = null,
  isPeriodClosedFn = null,
  closedPeriodMode = 'block',
  adjustmentDate = '',
} = {}) {
  const platKey = normalizeChannelKey(platform);
  const effectiveSettings = settings || accData?.settings || {};
  const fromParsed = fromDate ? parseJalaliV6(fromDate) : null;
  const toParsed = toDate ? parseJalaliV6(toDate) : null;
  if (fromDate && !fromParsed) throw new Error('تاریخ شروع بازه معتبر نیست.');
  if (toDate && !toParsed) throw new Error('تاریخ پایان بازه معتبر نیست.');
  if (fromParsed && toParsed && fromParsed.iso > toParsed.iso) {
    throw new Error('تاریخ شروع نباید بزرگ‌تر از تاریخ پایان باشد.');
  }

  const platformSalesByOrderId = new Map();
  for (const ps of accData?.platformSales || []) {
    if (ps && !ps.deletedAt && ps.matchedOrderId && ps.matchStatus !== 'ignored') {
      if (normalizeChannelKey(ps.platform) !== platKey) continue;
      platformSalesByOrderId.set(ps.matchedOrderId, ps);
    }
  }

  const buildOrderFinancialSnap = (ord) => {
    const om = omMap?.[ord.id] || {};
    const fin = accData?.orderFin?.[ord.id] || {};
    const netSales = orderNetSalesToman(ord, om);
    const gross = orderGrossToman(ord);
    const feeRes = Fees.resolveFeeBp(platKey, ord.date, accData?.platformConfigs || null, effectiveSettings);
    const ps = platformSalesByOrderId.get(ord.id) || null;
    const rawPsFee = ps?.feeAmount;
    const hasRealFee = Boolean(
      ps
      && rawPsFee !== null
      && rawPsFee !== undefined
      && String(rawPsFee).trim() !== ''
      && Number.isFinite(Number(rawPsFee))
      && Number(rawPsFee) >= 0
    );
    const baseCommission = hasRealFee ? roundToman(rawPsFee) : Math.round((netSales * feeRes.feeBp) / 10000);
    const existingDiscount = Math.max(0, roundToman(fin.platformDiscount || 0));
    const commissionBefore = baseCommission - existingDiscount;
    const buy = Math.max(0, roundToman(fin.buy ?? ord.accounting?.buyCost ?? 0));
    const ship = Math.max(0, roundToman(fin.ship ?? ord.accounting?.shipCost ?? 0));
    const pack = Math.max(0, roundToman(fin.pack ?? ord.accounting?.packCost ?? 0));
    const other = Math.max(0, roundToman(fin.other ?? ord.accounting?.otherCost ?? 0));
    const prevCost = Math.max(0, roundToman(om.orderCost || 0));
    const totalCosts = buy + ship + pack + other + prevCost;
    const vat = Math.round((Math.max(0, netSales) * Number(effectiveSettings?.pct?.vat || 0)) / 10000);
    const taxBp = Number(effectiveSettings?.pct?.tax || 0);
    const taxOnSales = effectiveSettings?.taxOn === 'sales';
    const taxBaseBefore = taxOnSales ? Math.max(0, netSales) : Math.max(0, netSales - commissionBefore - totalCosts);
    const taxBefore = Math.round((taxBaseBefore * taxBp) / 10000);
    const profitBefore = netSales - commissionBefore - taxBefore - vat - totalCosts;
    const receivableBefore = Math.max(0, netSales - commissionBefore);
    const isSettled = isOrderSettledInAccData(ord.id, accData);
    const parsedOrdDate = parseJalaliV6(ord.date);
    const ym = parsedOrdDate?.ym || String(ord.date || '').slice(0, 7);
    const closedPeriod = typeof isPeriodClosedFn === 'function' ? Boolean(isPeriodClosedFn(ord.date)) : false;

    return {
      order: ord,
      orderId: ord.id,
      code: ord.stableCode || ord.code || ord.oc || '',
      customerName: ord.customerName || ord.customer || '',
      date: ord.date || '',
      ym,
      gross,
      netSales,
      baseCommission,
      existingDiscount,
      commissionBefore,
      receivableBefore,
      profitBefore,
      totalCosts,
      vat,
      taxBp,
      taxOnSales,
      isSettled,
      closedPeriod,
      platformOrderRef: fin.platformOrderRef || ps?.platformOrderRef || ord.platformOrderRef || '',
    };
  };

  let allocatedItems = [];
  let unmatched = [];
  const dupList = [...(duplicateRefs || [])];
  const invList = [...(invalidRows || [])];
  const overCapRows = [];

  if (mode === 'by_ref') {
    const matchRes = matchDiscountRefsToOrders(entries, { orders, accData, omMap, platform: platKey });
    unmatched = matchRes.unmatched;
    for (const d of matchRes.duplicateOrders) {
      dupList.push({ rowNum: d.rowNum, ref: d.ref, reason: `سفارش #${d.code || d.orderId} بیش از یک‌بار در لیست تکرار شده است.` });
    }
    const candidates = matchRes.matched.map((m) => ({
      ...buildOrderFinancialSnap(m.order),
      ref: m.ref,
      matchSource: m.matchSource,
      explicitAmount: m.hasExplicitAmount ? roundToman(m.amount) : 0,
    }));

    if (candidates.length === 0) {
      throw new Error('هیچ سفارش معتبری از کدهای واردشده در این پلتفرم یافت نشد.');
    }

    const allHaveAmount = candidates.every((c) => c.explicitAmount > 0);
    if (allHaveAmount) {
      allocatedItems = candidates.map((c) => ({ ...c, amount: c.explicitAmount }));
    } else {
      const totalFallback = roundToman(totalAmount);
      if (totalFallback <= 0) {
        throw new Error('برخی کدها مبلغ تخفیف ندارند؛ مبلغ کل تخفیف را برای تقسیم بین سفارش‌های تطبیق‌یافته وارد کنید.');
      }
      allocatedItems = splitDiscountAmount(totalFallback, candidates, { mode: 'proportional' });
    }
  } else {
    const candidates = [];
    for (const o of orders || []) {
      if (!o || o.archived) continue;
      const om = omMap?.[o.id] || {};
      if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) continue;
      const fin = accData?.orderFin?.[o.id] || {};
      const ch = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
      if (ch !== platKey) continue;
      const pOrd = parseJalaliV6(o.date);
      if (!pOrd) continue;
      if (fromParsed && pOrd.iso < fromParsed.iso) continue;
      if (toParsed && pOrd.iso > toParsed.iso) continue;
      candidates.push(buildOrderFinancialSnap(o));
    }

    if (!candidates.length) {
      throw new Error('در بازه و پلتفرم انتخاب‌شده هیچ سفارش واجد شرایطی یافت نشد.');
    }

    allocatedItems = splitDiscountAmount(totalAmount, candidates, { mode: splitMode, selectedOrderIds });
  }

  const previewRows = allocatedItems.map((it) => {
    const amount = roundToman(it.amount);
    if (amount > MAX_SAFE_TOMAN || (it.gross > 0 && amount + it.existingDiscount > it.gross)) {
      overCapRows.push({
        orderId: it.orderId,
        code: it.code,
        amount,
        gross: it.gross,
        existingDiscount: it.existingDiscount,
      });
    }
    const commissionAfter = it.commissionBefore - amount;
    const receivableAfter = it.receivableBefore + amount;
    const taxBaseAfter = it.taxOnSales
      ? Math.max(0, it.netSales)
      : Math.max(0, it.netSales - commissionAfter - it.totalCosts);
    const taxAfter = Math.round((taxBaseAfter * it.taxBp) / 10000);
    const profitAfter = it.netSales - commissionAfter - taxAfter - it.vat - it.totalCosts;
    return {
      orderId: it.orderId,
      code: it.code,
      customerName: it.customerName,
      date: it.date,
      ym: it.ym,
      ref: it.ref || it.platformOrderRef || '',
      gross: it.gross,
      netSales: it.netSales,
      amount,
      commissionBefore: it.commissionBefore,
      commissionAfter,
      receivableBefore: it.receivableBefore,
      receivableAfter,
      profitBefore: it.profitBefore,
      profitAfter,
      isSettled: it.isSettled,
      settlementAdjustmentKind: it.isSettled ? 'platform_credit_pending' : 'open_receivable_increase',
      closedPeriod: it.closedPeriod,
      overCap: it.gross > 0 && amount + it.existingDiscount > it.gross,
    };
  });

  const computedTotal = previewRows.reduce((s, r) => s + r.amount, 0);
  const closedMonths = Array.from(new Set(previewRows.filter((r) => r.closedPeriod).map((r) => r.ym)));
  const settledCreditTotal = previewRows.filter((r) => r.isSettled).reduce((s, r) => s + r.amount, 0);
  const openReceivableDelta = previewRows.filter((r) => !r.isSettled).reduce((s, r) => s + r.amount, 0);

  const warnings = [];
  if (closedMonths.length > 0) {
    warnings.push(`ماه بسته در بازه وجود دارد: ${closedMonths.map((m) => faNumber(m)).join('، ')}`);
  }
  if (settledCreditTotal > 0) {
    warnings.push(
      `مبلغ ${faNumber(settledCreditTotal)} تومان مربوط به سفارش‌های قبلاً تسویه‌شده است و به‌عنوان «بستانکاری/بازگشت وجه مورد انتظار از پلتفرم» در مطالبات (حساب ۱۰۳) ثبت می‌شود؛ موجودی بانک تا زمان واریز واقعی تغییر نمی‌کند.`
    );
  }
  if (unmatched.length > 0) {
    warnings.push(`${faNumber(unmatched.length)} کد سفارش پلتفرم تطبیق نخورد.`);
  }
  if (dupList.length > 0) {
    warnings.push(`${faNumber(dupList.length)} ردیف تکراری نادیده گرفته شد.`);
  }
  if (overCapRows.length > 0) {
    warnings.push(`${faNumber(overCapRows.length)} سفارش مبلغ تخفیف بیشتر از مبلغ ناخالص فروش دارند (نیازمند بررسی).`);
  }

  return {
    platform: platKey,
    mode: mode === 'by_ref' ? 'by_ref' : 'bulk',
    fromDate: fromParsed?.iso || '',
    toDate: toParsed?.iso || '',
    splitMode,
    closedPeriodMode,
    adjustmentDate: adjustmentDate || toJalaliISO(),
    totalAmount: computedTotal,
    rows: previewRows,
    adjustments: previewRows.map((r) => ({
      orderId: r.orderId,
      code: r.code,
      ref: r.ref,
      amount: r.amount,
      settledAtApply: r.isSettled,
      settlementCreditAmount: r.isSettled ? r.amount : 0,
      closedAtApply: r.closedPeriod,
      orderDate: r.date,
    })),
    unmatched,
    duplicateRefs: dupList,
    invalidRows: invList,
    overCapRows,
    closedMonths,
    totals: {
      ordersCount: previewRows.length,
      totalDiscount: computedTotal,
      profitDelta: previewRows.reduce((s, r) => s + (r.profitAfter - r.profitBefore), 0),
      receivableDelta: computedTotal,
      settledCreditTotal,
      openReceivableDelta,
      settledOrdersCount: previewRows.filter((r) => r.isSettled).length,
      closedOrdersCount: previewRows.filter((r) => r.closedPeriod).length,
    },
    warnings,
    signature: computeDiscountBatchSignature({
      platform: platKey,
      mode: mode === 'by_ref' ? 'by_ref' : 'bulk',
      fromDate: fromParsed?.iso || '',
      toDate: toParsed?.iso || '',
      adjustments: previewRows,
    }),
  };
}

export const PlatformDiscounts = Object.freeze({
  normalizeDiscountRef,
  splitDiscountAmount,
  parseDiscountImportTextOrRows,
  matchDiscountRefsToOrders,
  previewDiscountBatch,
  computeDiscountBatchSignature,
});
