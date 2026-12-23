/**
 * ماژول «تحلیل و گزارش‌ها» — محاسبه‌گر پایه + اتصال تنبل به Analytics Hub
 */

import { faNumber, normalizePhone } from '../core/jalali.js';
import { WORK_STATUSES, SHIP_STATUSES } from '../core/ordersEngine.js';
import { deriveOrderLines } from '../core/orderLines.js';
import { VersionedComputeCache } from '../core/versionedCache.js';
import { showBusy, hideBusy } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

const ANALYTICS_CACHE = new VersionedComputeCache(16);
let _analyticsHubMod = null;

export function setAnalyticsHubModule(mod) {
  _analyticsHubMod = mod;
}

export function clearAnalyticsCache() {
  ANALYTICS_CACHE.clear();
}

/**
 * خلاصه تماس‌های تلفنچی / PBX در بازه تاریخ برای بخش آمار عمومی
 */
export function computeAnalyticsPbxSummary(pbxCalls = [], from = '', to = '') {
  let total = 0;
  let inboundAnswered = 0;
  let missed = 0;
  let outbound = 0;
  let totalDurationSec = 0;
  for (let i = 0; i < (pbxCalls || []).length; i += 1) {
    const c = pbxCalls[i];
    if (!c) continue;
    const cd = c.date || '';
    if (from && cd < from) continue;
    if (to && cd > to) continue;
    total += 1;
    totalDurationSec += Math.max(0, Math.round(Number(c.durationSec) || 0));
    if (c.direction === 'outbound') outbound += 1;
    else if (c.missed) missed += 1;
    else inboundAnswered += 1;
  }
  const inTotal = inboundAnswered + missed;
  return {
    total,
    inboundAnswered,
    missed,
    outbound,
    totalDurationSec,
    answerRatePct: inTotal > 0 ? Math.round((inboundAnswered / inTotal) * 100) : 0,
  };
}

/**
 * محاسبه تک‌عبوری کل شاخص‌ها و نمودارهای صفحه گزارش‌ها روی سفارش‌های غنی‌شده
 */
export function computeAnalyticsSummary(enrichedOrders, calls = [], from = '', to = '', pbxCalls = []) {
  const calledPhones = new Set();
  for (let i = 0; i < (calls || []).length; i += 1) {
    const p = normalizePhone(calls[i]?.phone);
    if (p) calledPhones.add(p);
  }
  for (let i = 0; i < (pbxCalls || []).length; i += 1) {
    const c = pbxCalls[i];
    if (!c) continue;
    const cd = c.date || '';
    if (from && cd < from) continue;
    if (to && cd > to) continue;
    const p = normalizePhone(c.phone);
    if (p) calledPhones.add(p);
  }

  let validCount = 0;
  let shippedCount = 0;
  let unshippedCount = 0;
  let suspiciousCount = 0;
  let grossSales = 0;
  let attributedCount = 0;
  let attributedRevenue = 0;

  const wsCounts = {};
  for (const key of Object.keys(WORK_STATUSES)) wsCounts[key] = 0;
  const shipCounts = {};
  for (const key of Object.keys(SHIP_STATUSES)) shipCounts[key] = 0;

  const sellerMap = new Map();
  const unshippedByDate = new Map();
  const dailyMap = new Map();
  const colorMap = new Map();
  const sizeMap = new Map();

  for (let i = 0; i < enrichedOrders.length; i += 1) {
    const o = enrichedOrders[i];
    if (o.archived) continue;
    const d = o.date || '';
    if (from && d < from) continue;
    if (to && d > to) continue;

    if (wsCounts[o.ws] !== undefined) wsCounts[o.ws] += 1;
    if (shipCounts[o.shipStatus] !== undefined) shipCounts[o.shipStatus] += 1;
    if (o.shipStatus === 'shipped' || o.ws === 'sent') shippedCount += 1;

    if (o.ws !== 'cancelled') {
      validCount += 1;
      const amt = o.amountToman || 0;
      grossSales += amt;

      if (o.shipStatus === 'unshipped') {
        unshippedCount += 1;
        const dk = d || 'نامشخص';
        unshippedByDate.set(dk, (unshippedByDate.get(dk) || 0) + 1);
      } else if (o.shipStatus === 'suspicious') {
        suspiciousCount += 1;
      }

      const normPhone = o.displayPhone || normalizePhone(o.phone);
      if (calledPhones.size > 0 && calledPhones.has(normPhone)) {
        attributedCount += 1;
        attributedRevenue += amt;
      }

      const sellerKey = o.seller || 'نامشخص';
      sellerMap.set(sellerKey, (sellerMap.get(sellerKey) || 0) + amt);

      const dayKey = d || 'نامشخص';
      dailyMap.set(dayKey, (dailyMap.get(dayKey) || 0) + 1);

      const oLines = deriveOrderLines(o);
      const isMulti = oLines.length > 1;
      for (const ln of oLines) {
        const qty = Math.max(1, Math.trunc(Number(ln.qty) || 1));
        const colorKey = ln.color || (isMulti ? 'نامشخص' : (o.color || 'نامشخص'));
        colorMap.set(colorKey, (colorMap.get(colorKey) || 0) + qty);
        const sizeKey = ln.size || (isMulti ? 'نامشخص' : (o.size || 'نامشخص'));
        sizeMap.set(sizeKey, (sizeMap.get(sizeKey) || 0) + qty);
      }
    }
  }

  const shipRate = validCount ? Math.round((shippedCount / validCount) * 100) : 0;

  const wsSummary = Object.entries(WORK_STATUSES).map(([key, meta]) => ({
    key,
    label: meta.label,
    tone: meta.tone,
    count: wsCounts[key] || 0,
  }));

  const sellerList = Array.from(sellerMap.entries()).sort((a, b) => b[1] - a[1]);
  const maxSeller = sellerList[0]?.[1] || 1;
  const unshippedDays = Array.from(unshippedByDate.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const dailyRows = Array.from(dailyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 10);
  const maxDaily = Math.max(1, ...dailyRows.map(([, c]) => c));

  const colorBars = Array.from(colorMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));

  const sizeBars = Array.from(sizeMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label: `سایز ${label}`, value, display: `${faNumber(value)} عدد` }));

  return {
    validCount,
    shippedCount,
    unshippedCount,
    suspiciousCount,
    shipRate,
    grossSales,
    attributedCount,
    attributedRevenue,
    wsSummary,
    shipCounts,
    sellerList,
    maxSeller,
    unshippedDays,
    dailyRows,
    maxDaily,
    colorBars,
    sizeBars,
  };
}

/**
 * تحلیل خط‌محور فروش و ارسال (بدون دوباره‌شماری سفارش‌های چندبسته‌ای).
 * برای سازگاری کامل، سفارش‌های قدیمی به‌عنوان یک خط ضمنی شمرده می‌شوند.
 */
export function computeOrderLinesAnalyticsSummary(enrichedOrders = [], from = '', to = '') {
  let validOrders = 0;
  let totalLines = 0;
  let shippedLines = 0;
  let unshippedLines = 0;
  let partialOrders = 0;
  let ordersWithUnshippedLines = 0;
  let totalQty = 0;
  let grossSales = 0;
  const productMap = new Map();

  for (let i = 0; i < (enrichedOrders || []).length; i += 1) {
    const o = enrichedOrders[i];
    if (!o || o.archived || o.ws === 'cancelled' || o.status === 'cancelled') continue;
    const d = o.date || '';
    if (from && d < from) continue;
    if (to && d > to) continue;

    validOrders += 1;
    // مبلغ فروش فقط یک‌بار از سطح سفارش یا جمع خطوط (بدون تکرار روی بسته‌ها)
    const orderAmt = Number(o.amountToman ?? o.amount ?? 0) || 0;
    const lines = Array.isArray(o.lines) && o.lines.length
      ? o.lines
      : [{ lineId: `${o.id}_ln_1`, name: o.product || 'نامشخص', qty: Number(o.qty || o.quantity) || 1, unitPrice: orderAmt }];
    const parcels = Array.isArray(o.parcels) ? o.parcels.filter((p) => p && p.barcode) : [];
    const coveredSet = new Set();
    if (parcels.length > 0) {
      for (const p of parcels) {
        const pids = Array.isArray(p.lineIds) && p.lineIds.length ? p.lineIds : lines.map((l) => l.lineId);
        for (const lid of pids) coveredSet.add(String(lid));
      }
    } else if (o.parcel?.barcode || o.barcode) {
      for (const l of lines) coveredSet.add(String(l.lineId));
    }

    let orderShipped = 0;
    let orderUnshipped = 0;
    for (const ln of lines) {
      const qty = Math.max(1, Math.trunc(Number(ln?.qty) || 1));
      const lnSale = lines.length === 1 && !(Number(ln?.unitPrice) > 0)
        ? orderAmt
        : qty * Math.max(0, Math.round(Number(ln?.unitPrice) || 0));
      totalLines += 1;
      totalQty += qty;
      if (coveredSet.has(String(ln.lineId))) {
        shippedLines += 1;
        orderShipped += 1;
      } else {
        unshippedLines += 1;
        orderUnshipped += 1;
      }
      const pName = String(ln?.name || o.product || 'نامشخص').trim() || 'نامشخص';
      const cur = productMap.get(pName) || { name: pName, qty: 0, revenue: 0, orders: 0 };
      cur.qty += qty;
      cur.revenue += lnSale;
      cur.orders += 1;
      productMap.set(pName, cur);
    }

    grossSales += orderAmt > 0 ? orderAmt : lines.reduce((s, l) => s + Math.max(1, Math.trunc(Number(l?.qty) || 1)) * Math.max(0, Math.round(Number(l?.unitPrice) || 0)), 0);
    if (orderShipped > 0 && orderUnshipped > 0) partialOrders += 1;
    if (orderUnshipped > 0) ordersWithUnshippedLines += 1;
  }

  const productBars = Array.from(productMap.values())
    .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
    .slice(0, 12);

  return {
    validOrders,
    totalLines,
    totalQty,
    shippedLines,
    unshippedLines,
    partialOrders,
    ordersWithUnshippedLines,
    grossSales,
    shipLineRate: totalLines ? Math.round((shippedLines / totalLines) * 100) : 0,
    productBars,
  };
}

export function renderAnalyticsView(root, ctx) {
  const deps = {
    computeAnalyticsSummary,
    computeAnalyticsPbxSummary,
    computeOrderLinesAnalyticsSummary,
    ANALYTICS_CACHE,
  };
  if (_analyticsHubMod?.renderAnalyticsHubView) {
    _analyticsHubMod.renderAnalyticsHubView(root, ctx, deps);
    return;
  }
  if (root) {
    root.innerHTML = `<div class="panel empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md' })}<p class="small muted">در حال بارگذاری تحلیل و گزارش‌ها…</p></div>`;
  }
  showBusy('در حال بارگذاری تحلیل و گزارش‌ها…');
  import('./analyticsHub.js')
    .then((hubMod) => {
      _analyticsHubMod = hubMod;
      hubMod.renderAnalyticsHubView?.(root, ctx, deps);
    })
    .catch(() => {
      if (root) {
        root.innerHTML = '<div class="panel pad-sm"><p class="small bad">خطا در بارگذاری مرکز تحلیل و گزارش‌ها.</p></div>';
      }
    })
    .finally(() => hideBusy());
}

