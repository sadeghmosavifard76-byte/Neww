/**
 * موتور خالص «کنترل و نظارت حسابداری» — ۱۲ قانون مستقل، کش تنبل (Lazy)،
 * وضعیت «بررسی شد» حساس به تغییر داده (fingerprint)، و ذخیره صرفاً در accData.auditSettings
 * بدون وابستگی به DOM و بدون هیچ درخواست شبکه خارجی.
 */
import { cleanText } from '../core/security.js';
import { toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { Money } from '../core/accountingEngine.js';
import {
  buildCatalogIndex,
  normalizeJalaliDate,
  resolveCatalogCostAtDate,
  resolveCatalogPriceAtDate,
  parseProduct,
  resolveCatalogItem,
} from './productsEngine.js';
import { DEFAULT_LOW_STOCK_THRESHOLD, ensureProductVariantDefaults } from './productsVariants.js';
import { persistAccData } from './productsCatalog.js';

export const AUDIT_SEVERITY_LABELS = Object.freeze({
  critical: 'بحرانی',
  high: 'بالا',
  medium: 'متوسط',
  low: 'کم',
});

const SEVERITY_RANK = Object.freeze({ critical: 4, high: 3, medium: 2, low: 1 });

export const AUDIT_RULES = Object.freeze([
  { id: 'missing_buy_cost', title: 'سفارش بدون قیمت خرید', description: 'سفارش ارسال یا تحویل‌شده بدون قیمت خرید دستی و بدون قیمت کاتالوگ', defaultSeverity: 'high' },
  { id: 'negative_profit', title: 'سود ناخالص منفی', description: 'سفارش‌هایی که مبلغ فروش آن‌ها کمتر از قیمت خرید ثبت‌شده است', defaultSeverity: 'critical' },
  { id: 'low_margin', title: 'حاشیه سود پایین', description: 'سفارش‌هایی با حاشیه سود کمتر از حداقل درصد مجاز', defaultSeverity: 'medium' },
  { id: 'suspicious_amount', title: 'مبلغ فروش غیرمعمول', description: 'سفارش‌هایی با مبلغ کمتر از کف یا بیشتر از سقف تعیین‌شده', defaultSeverity: 'medium' },
  { id: 'catalog_cost_override', title: 'اختلاف قیمت خرید دستی با کاتالوگ', description: 'قیمت خرید دستی سفارش بیش از درصد مجاز با کاتالوگ فاصله دارد', defaultSeverity: 'medium' },
  { id: 'duplicate_orders', title: 'احتمال سفارش تکراری', description: 'دو یا چند سفارش فعال با همان شماره مشتری، مبلغ و تاریخ یکسان', defaultSeverity: 'high' },
  { id: 'missing_cost_catalog', title: 'محصول فعال بدون قیمت خرید', description: 'آیتم‌های فعال کاتالوگ که هنوز هیچ قیمت خریدی ندارند', defaultSeverity: 'high' },
  { id: 'missing_price_catalog', title: 'محصول فعال بدون قیمت فروش', description: 'آیتم‌های فعال کاتالوگ که قیمت فروش مرجع ندارند', defaultSeverity: 'low' },
  { id: 'low_stock_variant', title: 'کمبود موجودی تنوع', description: 'ترکیب‌های فعال با موجودی کمتر یا مساوی آستانه هشدار', defaultSeverity: 'medium' },
  { id: 'negative_stock_variant', title: 'موجودی منفی تنوع', description: 'ترکیب‌هایی که موجودی آن‌ها به زیر صفر رسیده است', defaultSeverity: 'critical' },
  { id: 'stale_catalog_cost', title: 'قیمت خرید قدیمی کاتالوگ', description: 'آخرین به‌روزرسانی قیمت خرید محصول قدیمی‌تر از آستانه روز است', defaultSeverity: 'low' },
  { id: 'unsettled_old_orders', title: 'سفارش قدیمی تسویه‌نشده', description: 'سفارش ارسال یا تحویل‌شده قدیمی که هنوز مانده پرداخت دارد', defaultSeverity: 'high' },
]);

export const DEFAULT_AUDIT_THRESHOLDS = Object.freeze({
  lowMarginPct: 15,
  minOrderAmount: 50_000,
  maxOrderAmount: 5_000_000,
  costOverrideDiffPct: 15,
  staleCostDays: 180,
  unsettledDays: 30,
});

export function createDefaultAuditSettings() {
  const enabledRules = {};
  for (const r of AUDIT_RULES) enabledRules[r.id] = true;
  return {
    thresholds: { ...DEFAULT_AUDIT_THRESHOLDS },
    enabledRules,
    dismissed: {},
  };
}

/** نرمال‌سازی ایمن تنظیمات نظارت بدون حذف فیلدهای سالم */
export function normalizeAuditSettings(raw) {
  const def = createDefaultAuditSettings();
  if (!raw || typeof raw !== 'object') return def;

  const tRaw = raw.thresholds && typeof raw.thresholds === 'object' ? raw.thresholds : {};
  const clampInt = (v, fallback, min, max) => {
    const s = toLatinDigits(String(v ?? '')).trim();
    if (!s) return fallback;
    const n = Number(s);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };

  const thresholds = {
    lowMarginPct: clampInt(tRaw.lowMarginPct, def.thresholds.lowMarginPct, 0, 99),
    minOrderAmount: clampInt(tRaw.minOrderAmount, def.thresholds.minOrderAmount, 0, 1_000_000_000),
    maxOrderAmount: clampInt(tRaw.maxOrderAmount, def.thresholds.maxOrderAmount, 10_000, 5_000_000_000),
    costOverrideDiffPct: clampInt(tRaw.costOverrideDiffPct, def.thresholds.costOverrideDiffPct, 1, 500),
    staleCostDays: clampInt(tRaw.staleCostDays, def.thresholds.staleCostDays, 7, 3650),
    unsettledDays: clampInt(tRaw.unsettledDays, def.thresholds.unsettledDays, 1, 3650),
  };

  const enabledRules = { ...def.enabledRules };
  if (raw.enabledRules && typeof raw.enabledRules === 'object') {
    for (const r of AUDIT_RULES) {
      if (typeof raw.enabledRules[r.id] === 'boolean') {
        enabledRules[r.id] = raw.enabledRules[r.id];
      }
    }
  }

  const dismissed = {};
  if (raw.dismissed && typeof raw.dismissed === 'object') {
    for (const [k, entry] of Object.entries(raw.dismissed)) {
      if (!entry || typeof entry !== 'object' || !entry.fingerprint) continue;
      dismissed[cleanText(k, 160)] = {
        fingerprint: String(entry.fingerprint).slice(0, 160),
        at: Number(entry.at) || 0,
        by: cleanText(entry.by || 'کاربر', 60),
        note: cleanText(entry.note || '', 160),
      };
    }
  }

  return { thresholds, enabledRules, dismissed };
}

/** تبدیل تقریبی تاریخ شمسی YYYY/MM/DD به تعداد روز برای مقایسه فاصله زمانی */
function jalaliApproxDays(rawDate) {
  const norm = normalizeJalaliDate(rawDate);
  if (!norm) return null;
  const [y, m, d] = norm.split('/').map(Number);
  if (!y || !m || !d) return null;
  const monthOffset = m <= 6 ? (m - 1) * 31 : 186 + (m - 7) * 30;
  return y * 365 + monthOffset + d;
}

function makeFingerprint(parts) {
  return parts.map((p) => String(p ?? '')).join('|').slice(0, 160);
}

function isOrderClosedOrShipped(order) {
  const st = String(order?.status || '').toLowerCase();
  return st === 'delivered' || st === 'shipped' || st === 'completed' || st === 'paid';
}

function isOrderExcluded(order, om) {
  if (!order || order.archived) return true;
  const st = String(order.status || '').toLowerCase();
  if (st === 'cancelled' || st === 'canceled') return true;
  if (om?.cancelled || om?.del || om?.depositOnly) return true;
  return false;
}

function getManualOrderBuy(order, fin) {
  const candidates = [fin?.buy, order?.buyCost, order?.buy];
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== '' && Number.isFinite(Number(c)) && Number(c) > 0) {
      return Money.roundMoney(c);
    }
  }
  return null;
}

function getOrderAmount(order) {
  const rial = Number(order?.amountRial || 0);
  if (Number.isFinite(rial) && rial > 0) return Money.roundMoney(rial / 10);
  const toman = Number(order?.amountToman || 0);
  if (Number.isFinite(toman) && toman > 0) return Money.roundMoney(toman);
  const val = Number(order?.amount ?? order?.total ?? 0);
  return Number.isFinite(val) ? Money.roundMoney(val) : 0;
}

function getOrderDeposit(order) {
  const val = Number(order?.deposit ?? order?.paidAmount ?? 0);
  return Number.isFinite(val) ? Math.max(0, Money.roundMoney(val)) : 0;
}

function orderLabel(order) {
  return cleanText(order?.code ? `سفارش #${order.code}` : (order?.customerName || order?.id || 'سفارش'), 80);
}

function normPhone(raw) {
  return toLatinDigits(String(raw || '')).replace(/\D+/g, '').slice(-10);
}

let cachedAuditKey = '';
let cachedAuditResult = null;
let cachedAuditRefs = null;
let auditWorker = null;
let auditWorkerIdleTimer = null;
let auditWorkerSeq = 1;
const auditWorkerPending = new Map();

export function clearAccountingAuditCache() {
  cachedAuditKey = '';
  cachedAuditResult = null;
  cachedAuditRefs = null;
}

function isRuleEnabled(settings, ruleId) {
  return settings.enabledRules[ruleId] !== false;
}

const EMPTY_OBJ = Object.freeze({});
const EMPTY_ARR = Object.freeze([]);

function normalizeObjRef(v) {
  if (!v || typeof v !== 'object') return EMPTY_OBJ;
  for (const k in v) {
    if (Object.prototype.hasOwnProperty.call(v, k)) return v;
  }
  return EMPTY_OBJ;
}

function buildCacheSignature({ orders, catalog, orderFin, omMap, today, rev, catalogVersion, accVersion, settings }) {
  const ordersArr = Array.isArray(orders) ? orders : EMPTY_ARR;
  const catArr = Array.isArray(catalog) ? catalog : EMPTY_ARR;
  const finObj = normalizeObjRef(orderFin);
  const omObj = normalizeObjRef(omMap);
  const finLen = finObj === EMPTY_OBJ ? 0 : Object.keys(finObj).length;
  return {
    key: JSON.stringify({
      today,
      rev,
      catalogVersion,
      accVersion,
      ordersLen: ordersArr.length,
      catLen: catArr.length,
      finLen,
      settings,
    }),
    refs: {
      orders: ordersArr,
      catalog: catArr,
      orderFin: finObj,
      omMap: omObj,
    },
  };
}

function isCacheHit(sig) {
  if (!cachedAuditResult || !cachedAuditRefs || cachedAuditKey !== sig.key) return false;
  return (
    cachedAuditRefs.orders === sig.refs.orders
    && cachedAuditRefs.catalog === sig.refs.catalog
    && cachedAuditRefs.orderFin === sig.refs.orderFin
    && cachedAuditRefs.omMap === sig.refs.omMap
  );
}

function setAuditCache(sig, result) {
  cachedAuditKey = sig.key;
  cachedAuditRefs = sig.refs;
  cachedAuditResult = result;
}

/** بازگرداندن نتیجه کش‌شده بدون اجرای مجدد ۱۲ قانون (در صورت نبودن، null) */
export function getCachedAccountingAudit({
  orders = EMPTY_ARR,
  accData = EMPTY_OBJ,
  omMap = EMPTY_OBJ,
  todayIso = '',
  rev = 0,
  catalogVersion = 0,
  accVersion = 0,
} = {}) {
  const today = normalizeJalaliDate(todayIso) || normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const settings = normalizeAuditSettings(accData?.auditSettings);
  const catalog = Array.isArray(accData?.productCatalog) ? accData.productCatalog : EMPTY_ARR;
  const orderFin = accData?.orderFin && typeof accData.orderFin === 'object' ? accData.orderFin : EMPTY_OBJ;
  const sig = buildCacheSignature({ orders, catalog, orderFin, omMap, today, rev, catalogVersion, accVersion, settings });
  return isCacheHit(sig) ? cachedAuditResult : null;
}

/** بازمحاسبه سریع وضعیت بررسی‌شده‌ها و شمارنده‌ها روی گزارش موجود بدون اجرای مجدد موتور */
export function syncReportDismissState(report, rawAuditSettings) {
  if (!report || !Array.isArray(report.findings)) return report;
  const settings = normalizeAuditSettings(rawAuditSettings ?? report.settings);
  const activeFindings = [];
  const dismissedFindings = [];
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  const byRule = {};
  for (let i = 0; i < AUDIT_RULES.length; i += 1) byRule[AUDIT_RULES[i].id] = 0;

  for (let i = 0; i < report.findings.length; i += 1) {
    const f = report.findings[i];
    const dis = settings.dismissed[f.id] || null;
    const isDismissed = Boolean(dis && dis.fingerprint === f.fingerprint);
    const reappearedAfterChange = Boolean(dis && dis.fingerprint !== f.fingerprint);
    f.isDismissed = isDismissed;
    f.reappearedAfterChange = reappearedAfterChange;
    f.dismissedBy = dis?.by || '';
    f.dismissedAt = dis?.at || 0;
    f.dismissedNote = dis?.note || '';
    if (isDismissed) {
      dismissedFindings.push(f);
    } else {
      activeFindings.push(f);
      bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
      byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1;
    }
  }

  report.activeFindings = activeFindings;
  report.dismissedFindings = dismissedFindings;
  report.bySeverity = bySeverity;
  report.byRule = byRule;
  report.totalActive = activeFindings.length;
  report.totalDismissed = dismissedFindings.length;
  report.settings = settings;
  return report;
}

function prepareAuditInputs({ orders, accData, omMap, todayIso, rev, catalogVersion, accVersion }) {
  const today = normalizeJalaliDate(todayIso) || normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const settings = normalizeAuditSettings(accData?.auditSettings);
  const catalog = Array.isArray(accData?.productCatalog) ? accData.productCatalog : EMPTY_ARR;
  const orderFin = accData?.orderFin && typeof accData.orderFin === 'object' ? accData.orderFin : EMPTY_OBJ;
  const normOmMap = normalizeObjRef(omMap);
  const sig = buildCacheSignature({ orders, catalog, orderFin, omMap: normOmMap, today, rev, catalogVersion, accVersion, settings });
  return {
    today,
    settings,
    orders: Array.isArray(orders) ? orders : EMPTY_ARR,
    catalog,
    orderFin,
    omMap: normOmMap,
    sig,
  };
}

function createAuditContext(prepared) {
  const { today, settings, orders, catalog, orderFin, omMap, sig } = prepared;
  const todayDays = jalaliApproxDays(today);
  const t = settings.thresholds;

  const catalogIndex = buildCatalogIndex(catalog);
  const parseMemo = new Map();
  const catItemMemo = new Map();
  const normDateMemo = new Map();
  const approxDaysMemo = new Map();
  const catCostMemo = new Map();

  const getNormDate = (raw) => {
    const k = raw || '';
    let v = normDateMemo.get(k);
    if (v === undefined) {
      v = normalizeJalaliDate(k) || '';
      normDateMemo.set(k, v);
    }
    return v;
  };
  const getApproxDays = (normDate) => {
    if (!normDate) return null;
    let v = approxDaysMemo.get(normDate);
    if (v === undefined) {
      v = jalaliApproxDays(normDate);
      approxDaysMemo.set(normDate, v);
    }
    return v;
  };
  const getParsedAndCatalogItem = (rawProduct) => {
    if (!rawProduct) return { parsedProd: null, catItem: null };
    let parsedProd = parseMemo.get(rawProduct);
    if (parsedProd === undefined) {
      parsedProd = parseProduct(rawProduct, { catalog, catalogIndex });
      parseMemo.set(rawProduct, parsedProd);
    }
    const catKey = parsedProd ? (parsedProd.key || parsedProd.displayName || '') : '';
    let catItem = null;
    if (parsedProd) {
      const lookupKey = `${catKey}\u0001${parsedProd.displayName || ''}\u0001${parsedProd.modelName || ''}\u0001${parsedProd.code || ''}`;
      if (catItemMemo.has(lookupKey)) {
        catItem = catItemMemo.get(lookupKey);
      } else {
        catItem = resolveCatalogItem(parsedProd, catalog, catalogIndex);
        catItemMemo.set(lookupKey, catItem);
      }
    }
    return { parsedProd, catItem };
  };
  const getCatCost = (catItem, dateStr) => {
    if (!catItem) return null;
    const itemId = catItem.id || catItem.key || catItem.name || '';
    const ck = `${itemId}\u0001${dateStr}`;
    if (itemId && catCostMemo.has(ck)) return catCostMemo.get(ck);
    const val = resolveCatalogCostAtDate(catItem, dateStr, catalogIndex);
    if (itemId) catCostMemo.set(ck, val);
    return val;
  };

  const ruleEnabled = {
    missing_buy_cost: isRuleEnabled(settings, 'missing_buy_cost'),
    negative_profit: isRuleEnabled(settings, 'negative_profit'),
    low_margin: isRuleEnabled(settings, 'low_margin'),
    suspicious_amount: isRuleEnabled(settings, 'suspicious_amount'),
    catalog_cost_override: isRuleEnabled(settings, 'catalog_cost_override'),
    duplicate_orders: isRuleEnabled(settings, 'duplicate_orders'),
    missing_cost_catalog: isRuleEnabled(settings, 'missing_cost_catalog'),
    missing_price_catalog: isRuleEnabled(settings, 'missing_price_catalog'),
    low_stock_variant: isRuleEnabled(settings, 'low_stock_variant'),
    negative_stock_variant: isRuleEnabled(settings, 'negative_stock_variant'),
    stale_catalog_cost: isRuleEnabled(settings, 'stale_catalog_cost'),
    unsettled_old_orders: isRuleEnabled(settings, 'unsettled_old_orders'),
  };

  const rawFindings = [];
  const pushFinding = (f) => {
    rawFindings.push({
      id: f.id,
      ruleId: f.ruleId,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      entityType: f.entityType || 'order',
      entityId: String(f.entityId || ''),
      amount: f.amount ?? null,
      fingerprint: f.fingerprint,
      actionHint: f.actionHint || '',
    });
  };

  return {
    today,
    todayDays,
    settings,
    t,
    orders: Array.isArray(orders) ? orders : [],
    catalog,
    catalogIndex,
    orderFin,
    omMap,
    sig,
    ruleEnabled,
    rawFindings,
    dupBuckets: new Map(),
    pushFinding,
    getNormDate,
    getApproxDays,
    getParsedAndCatalogItem,
    getCatCost,
  };
}

function processAuditOrder(ctx, order) {
  const { omMap, orderFin, t, today, todayDays, ruleEnabled, dupBuckets, pushFinding, getNormDate, getApproxDays, getParsedAndCatalogItem, getCatCost } = ctx;
  const om = order?.id ? (omMap?.[order.id] || {}) : {};
  if (isOrderExcluded(order, om)) return;

  const oid = String(order.id || order.code || '');
  const amt = getOrderAmount(order);
  const fin = oid ? orderFin[oid] : null;
  const manualBuy = getManualOrderBuy(order, fin);
  const oDate = getNormDate(order.date);
  const { catItem } = getParsedAndCatalogItem(order.product);
  const catCostObj = catItem ? getCatCost(catItem, oDate || today) : null;
  const effectiveBuy = manualBuy !== null ? manualBuy : (catCostObj ? Money.roundMoney(catCostObj.cost) : null);
  const lbl = orderLabel(order);

  // 1. سفارش بدون قیمت خرید
  if (ruleEnabled.missing_buy_cost && isOrderClosedOrShipped(order) && effectiveBuy === null) {
    pushFinding({
      id: `missing_buy_cost:${oid}`,
      ruleId: 'missing_buy_cost',
      severity: 'high',
      title: `${lbl} بدون قیمت خرید`,
      detail: `محصول: ${cleanText(order.product || 'نامشخص', 80)} · فروش: ${Money.format(amt)}`,
      entityType: 'order',
      entityId: oid,
      amount: amt,
      fingerprint: makeFingerprint([oid, amt, order.status, order.product || '']),
      actionHint: 'قیمت خرید سفارش یا کاتالوگ محصول را ثبت کنید.',
    });
  }

  // 2. سود ناخالص منفی & 3. حاشیه سود پایین
  if (effectiveBuy !== null && amt > 0) {
    const profit = amt - effectiveBuy;
    const marginPct = Math.round((profit / amt) * 100);
    if (ruleEnabled.negative_profit && profit < 0) {
      pushFinding({
        id: `negative_profit:${oid}`,
        ruleId: 'negative_profit',
        severity: 'critical',
        title: `سود منفی در ${lbl}`,
        detail: `فروش: ${Money.format(amt)} · خرید: ${Money.format(effectiveBuy)} · زیان: ${Money.format(Math.abs(profit))}`,
        entityType: 'order',
        entityId: oid,
        amount: profit,
        fingerprint: makeFingerprint([oid, amt, effectiveBuy]),
        actionHint: 'مبلغ فروش و خرید سفارش را بازبینی کنید.',
      });
    } else if (ruleEnabled.low_margin && marginPct < t.lowMarginPct) {
      pushFinding({
        id: `low_margin:${oid}`,
        ruleId: 'low_margin',
        severity: 'medium',
        title: `حاشیه سود پایین (${marginPct}٪) در ${lbl}`,
        detail: `آستانه: ${t.lowMarginPct}٪ · سود: ${Money.format(profit)}`,
        entityType: 'order',
        entityId: oid,
        amount: profit,
        fingerprint: makeFingerprint([oid, amt, effectiveBuy, t.lowMarginPct]),
        actionHint: 'قیمت فروش یا تخفیف اعمال‌شده را بررسی کنید.',
      });
    }
  }

  // 4. مبلغ فروش غیرمعمول
  if (ruleEnabled.suspicious_amount && (amt < t.minOrderAmount || amt > t.maxOrderAmount)) {
    const reason = amt < t.minOrderAmount ? 'کمتر از حداقل' : 'بیشتر از سقف';
    pushFinding({
      id: `suspicious_amount:${oid}`,
      ruleId: 'suspicious_amount',
      severity: 'medium',
      title: `مبلغ غیرمعمول (${reason}) در ${lbl}`,
      detail: `مبلغ: ${Money.format(amt)} (محدوده مجاز: ${Money.format(t.minOrderAmount)} تا ${Money.format(t.maxOrderAmount)})`,
      entityType: 'order',
      entityId: oid,
      amount: amt,
      fingerprint: makeFingerprint([oid, amt, t.minOrderAmount, t.maxOrderAmount]),
      actionHint: 'از درست بودن صفرهای مبلغ سفارش مطمئن شوید.',
    });
  }

  // 5. اختلاف قیمت خرید دستی با کاتالوگ
  if (ruleEnabled.catalog_cost_override && manualBuy !== null && catCostObj && catCostObj.cost > 0) {
    const diffPct = Math.round((Math.abs(manualBuy - catCostObj.cost) / catCostObj.cost) * 100);
    if (diffPct > t.costOverrideDiffPct) {
      pushFinding({
        id: `catalog_cost_override:${oid}`,
        ruleId: 'catalog_cost_override',
        severity: 'medium',
        title: `اختلاف ${diffPct}٪ قیمت خرید در ${lbl}`,
        detail: `دستی: ${Money.format(manualBuy)} · کاتالوگ: ${Money.format(catCostObj.cost)}`,
        entityType: 'order',
        entityId: oid,
        amount: manualBuy - catCostObj.cost,
        fingerprint: makeFingerprint([oid, manualBuy, catCostObj.cost, t.costOverrideDiffPct]),
        actionHint: 'اگر قیمت خرید محصول تغییر کرده، کاتالوگ را به‌روز کنید.',
      });
    }
  }

  // 6. جمع‌آوری سطل سفارش‌های تکراری
  if (ruleEnabled.duplicate_orders && oDate && amt > 0) {
    const ph = normPhone(order.phone || order.customerPhone || '');
    if (ph.length >= 7) {
      const key = `${ph}|${amt}|${oDate}`;
      let list = dupBuckets.get(key);
      if (!list) {
        list = [];
        dupBuckets.set(key, list);
      }
      list.push(order);
    }
  }

  // 12. سفارش قدیمی تسویه‌نشده
  if (ruleEnabled.unsettled_old_orders && isOrderClosedOrShipped(order) && todayDays !== null && oDate) {
    const oDays = getApproxDays(oDate);
    const dep = getOrderDeposit(order);
    const remaining = dep > 0 ? Math.max(0, amt - dep) : 0;
    const isMarkedUnpaid = String(order.paymentStatus || '').toLowerCase() === 'unpaid'
      || String(order.paymentMethod || '').toLowerCase() === 'deposit';
    if (oDays !== null && (todayDays - oDays) >= t.unsettledDays && (remaining > 0 || isMarkedUnpaid)) {
      const owed = remaining > 0 ? remaining : amt;
      pushFinding({
        id: `unsettled_old_orders:${oid}`,
        ruleId: 'unsettled_old_orders',
        severity: 'high',
        title: `تسویه‌نشده قدیمی: ${lbl}`,
        detail: `${todayDays - oDays} روز از تاریخ ${oDate} گذشته · مانده: ${Money.format(owed)}`,
        entityType: 'order',
        entityId: oid,
        amount: owed,
        fingerprint: makeFingerprint([oid, amt, dep, order.paymentStatus || '', oDate]),
        actionHint: 'وضعیت تسویه یا واریز مانده را در بخش مطالبات ثبت کنید.',
      });
    }
  }
}

function finalizeAuditContext(ctx) {
  const { catalog, catalogIndex, today, todayDays, t, settings, ruleEnabled, dupBuckets, rawFindings, pushFinding, getApproxDays } = ctx;

  // ثبت یافته‌های سفارش تکراری
  if (ruleEnabled.duplicate_orders) {
    for (const [key, list] of dupBuckets.entries()) {
      if (list.length < 2) continue;
      const ids = list.map((o) => String(o.id || o.code || '')).sort();
      const [, amtStr, dStr] = key.split('|');
      pushFinding({
        id: `duplicate_orders:${ids.join('_').slice(0, 80)}`,
        ruleId: 'duplicate_orders',
        severity: 'high',
        title: `${list.length} سفارش احتمالاً تکراری در ${dStr}`,
        detail: `مبلغ یکسان ${Money.format(Number(amtStr))} · شناسه‌ها: ${ids.slice(0, 4).join('، ')}`,
        entityType: 'order',
        entityId: ids[0],
        amount: Number(amtStr) * list.length,
        fingerprint: makeFingerprint([key, ids.join(',')]),
        actionHint: 'در صورت ثبت اشتباه، یکی از سفارش‌ها را لغو کنید.',
      });
    }
  }

  // --- قوانین مبتنی بر کاتالوگ محصولات و تنوع‌ها ---
  for (let i = 0; i < catalog.length; i += 1) {
    const item = catalog[i];
    if (!item || item.active === false) continue;
    ensureProductVariantDefaults(item);
    const pName = cleanText(item.name || item.key || 'محصول', 80);
    const latestCost = resolveCatalogCostAtDate(item, today, catalogIndex);
    const latestPrice = resolveCatalogPriceAtDate(item, today, catalogIndex);

    // 7. محصول فعال بدون قیمت خرید
    if (ruleEnabled.missing_cost_catalog && !latestCost) {
      pushFinding({
        id: `missing_cost_catalog:${item.id}`,
        ruleId: 'missing_cost_catalog',
        severity: 'high',
        title: `«${pName}» بدون قیمت خرید`,
        detail: 'در کاتالوگ هیچ تاریخچه قیمت خریدی ثبت نشده است.',
        entityType: 'product',
        entityId: String(item.id || ''),
        amount: null,
        fingerprint: makeFingerprint([item.id, (item.costHistory || []).length]),
        actionHint: 'قیمت خرید مرجع را در صفحه محصولات وارد کنید.',
      });
    }

    // 8. محصول فعال بدون قیمت فروش
    if (ruleEnabled.missing_price_catalog && !latestPrice) {
      pushFinding({
        id: `missing_price_catalog:${item.id}`,
        ruleId: 'missing_price_catalog',
        severity: 'low',
        title: `«${pName}» بدون قیمت فروش کاتالوگ`,
        detail: 'قیمت فروش مرجع برای این محصول ثبت نشده است.',
        entityType: 'product',
        entityId: String(item.id || ''),
        amount: null,
        fingerprint: makeFingerprint([item.id, (item.priceHistory || []).length]),
        actionHint: 'قیمت فروش مرجع را جهت مقایسه بهتر ثبت کنید.',
      });
    }

    // 11. قیمت خرید قدیمی
    if (ruleEnabled.stale_catalog_cost && latestCost && todayDays !== null) {
      const cDays = getApproxDays(latestCost.from);
      if (cDays !== null && (todayDays - cDays) >= t.staleCostDays) {
        pushFinding({
          id: `stale_catalog_cost:${item.id}`,
          ruleId: 'stale_catalog_cost',
          severity: 'low',
          title: `قیمت خرید «${pName}» قدیمی است`,
          detail: `آخرین قیمت (${Money.format(latestCost.cost)}) از ${latestCost.from} یعنی ${todayDays - cDays} روز پیش است.`,
          entityType: 'product',
          entityId: String(item.id || ''),
          amount: latestCost.cost,
          fingerprint: makeFingerprint([item.id, latestCost.from, latestCost.cost, t.staleCostDays]),
          actionHint: 'قیمت خرید فعلی را از تأمین‌کننده استعلام و به‌روزرسانی کنید.',
        });
      }
    }

    // 9. کمبود موجودی & 10. موجودی منفی
    const thr = Number.isInteger(item.lowStockThreshold) ? item.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD;
    const variants = item.variants || [];
    for (let j = 0; j < variants.length; j += 1) {
      const v = variants[j];
      if (!v || v.active === false) continue;
      const stock = Number.isInteger(v.stock) ? v.stock : 0;
      const vLabel = cleanText(v.label || 'پیش‌فرض', 60);
      if (ruleEnabled.negative_stock_variant && stock < 0) {
        pushFinding({
          id: `negative_stock_variant:${item.id}:${v.id}`,
          ruleId: 'negative_stock_variant',
          severity: 'critical',
          title: `موجودی منفی: «${pName}» (${vLabel})`,
          detail: `موجودی فعلی: ${stock}${v.barcode ? ` · بارکد: ${v.barcode}` : ''}`,
          entityType: 'variant',
          entityId: String(item.id || ''),
          amount: stock,
          fingerprint: makeFingerprint([item.id, v.id, stock]),
          actionHint: 'موجودی واقعی انبار را شمارش و اصلاح کنید.',
        });
      } else if (ruleEnabled.low_stock_variant && stock <= thr) {
        pushFinding({
          id: `low_stock_variant:${item.id}:${v.id}`,
          ruleId: 'low_stock_variant',
          severity: 'medium',
          title: `کمبود موجودی: «${pName}» (${vLabel})`,
          detail: `موجودی: ${stock} (آستانه هشدار: ${thr})`,
          entityType: 'variant',
          entityId: String(item.id || ''),
          amount: stock,
          fingerprint: makeFingerprint([item.id, v.id, stock, thr]),
          actionHint: 'برای شارژ مجدد با تأمین‌کننده هماهنگ کنید.',
        });
      }
    }
  }

  // اعمال وضعیت «بررسی شد» با بررسی fingerprint
  const findings = rawFindings.map((f) => {
    const dis = settings.dismissed[f.id] || null;
    const isDismissed = Boolean(dis && dis.fingerprint === f.fingerprint);
    const reappearedAfterChange = Boolean(dis && dis.fingerprint !== f.fingerprint);
    return {
      ...f,
      isDismissed,
      reappearedAfterChange,
      dismissedBy: dis?.by || '',
      dismissedAt: dis?.at || 0,
      dismissedNote: dis?.note || '',
    };
  });

  findings.sort((a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0));

  const activeFindings = [];
  const dismissedFindings = [];
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  const byRule = {};
  for (let i = 0; i < AUDIT_RULES.length; i += 1) byRule[AUDIT_RULES[i].id] = 0;
  for (let i = 0; i < findings.length; i += 1) {
    const f = findings[i];
    if (f.isDismissed) {
      dismissedFindings.push(f);
    } else {
      activeFindings.push(f);
      bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
      byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1;
    }
  }

  let enabledCount = 0;
  for (let i = 0; i < AUDIT_RULES.length; i += 1) {
    if (ruleEnabled[AUDIT_RULES[i].id]) enabledCount += 1;
  }

  return {
    findings,
    activeFindings,
    dismissedFindings,
    bySeverity,
    byRule,
    totalActive: activeFindings.length,
    totalDismissed: dismissedFindings.length,
    enabledCount,
    rulesCount: AUDIT_RULES.length,
    settings,
    computedAt: Date.now(),
    today,
  };
}

/**
 * اجرای ۱۲ قانون مستقل کنترل و نظارت حسابداری با کش تنبل و ایندکس کاتالوگ
 */
export function runAccountingAudit({
  orders = EMPTY_ARR,
  accData = EMPTY_OBJ,
  omMap = EMPTY_OBJ,
  todayIso = '',
  rev = 0,
  catalogVersion = 0,
  accVersion = 0,
} = {}) {
  const prepared = prepareAuditInputs({ orders, accData, omMap, todayIso, rev, catalogVersion, accVersion });
  if (isCacheHit(prepared.sig)) return cachedAuditResult;

  const ctx = createAuditContext(prepared);
  for (let i = 0; i < ctx.orders.length; i += 1) {
    processAuditOrder(ctx, ctx.orders[i]);
  }
  const result = finalizeAuditContext(ctx);
  setAuditCache(ctx.sig, result);
  return result;
}

function scheduleAuditWorkerShutdown() {
  if (auditWorkerIdleTimer) clearTimeout(auditWorkerIdleTimer);
  auditWorkerIdleTimer = setTimeout(() => {
    if (auditWorkerPending.size === 0 && auditWorker) {
      try { auditWorker.terminate(); } catch { /* ignore */ }
      auditWorker = null;
    }
  }, 15000);
}

function getAuditWorker() {
  if (typeof Worker !== 'function') return null;
  if (auditWorker) return auditWorker;
  try {
    const workerUrl = new URL('../workers/dataWorker.js', import.meta.url);
    const w = new Worker(workerUrl, { type: 'module' });
    w.addEventListener('message', (ev) => {
      const { id, ok, data, error } = ev.data || {};
      const entry = auditWorkerPending.get(id);
      if (!entry) return;
      auditWorkerPending.delete(id);
      if (ok) entry.resolve(data);
      else entry.reject(new Error(error || 'Audit worker error'));
      scheduleAuditWorkerShutdown();
    });
    w.addEventListener('error', (err) => {
      for (const entry of auditWorkerPending.values()) entry.reject(err);
      auditWorkerPending.clear();
      try { w.terminate(); } catch { /* ignore */ }
      auditWorker = null;
    });
    auditWorker = w;
    return w;
  } catch {
    return null;
  }
}

function yieldToMainThread() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * اجرای غیرمسدودکننده کنترل و نظارت حسابداری:
 * ۱) در صورت موجود بودن کش، فوری برمی‌گرداند.
 * ۲) در مرورگر/Android WebView در Web Worker (خارج از نخ اصلی) اجرا می‌شود.
 * ۳) در صورت نبودن Worker یا خطای آن، در تکه‌های غیرمسدودکننده روی نخ اصلی اجرا می‌شود.
 */
export async function runAccountingAuditAsync({
  orders = EMPTY_ARR,
  accData = EMPTY_OBJ,
  omMap = EMPTY_OBJ,
  todayIso = '',
  rev = 0,
  catalogVersion = 0,
  accVersion = 0,
} = {}, {
  preferWorker = true,
  chunkSize = 150,
  signal = null,
} = {}) {
  const prepared = prepareAuditInputs({ orders, accData, omMap, todayIso, rev, catalogVersion, accVersion });
  if (isCacheHit(prepared.sig)) return cachedAuditResult;

  if (preferWorker && prepared.orders.length >= 200 && typeof Worker === 'function') {
    const worker = getAuditWorker();
    if (worker) {
      const id = `aud_${auditWorkerSeq++}`;
      try {
        const result = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            auditWorkerPending.delete(id);
            reject(new Error('Audit worker timeout'));
          }, 25000);
          auditWorkerPending.set(id, {
            resolve: (val) => { clearTimeout(timeout); resolve(val); },
            reject: (err) => { clearTimeout(timeout); reject(err); },
          });
          worker.postMessage({
            id,
            type: 'runAccountingAudit',
            payload: {
              orders: prepared.orders,
              accData: {
                productCatalog: prepared.catalog,
                orderFin: prepared.orderFin,
                auditSettings: prepared.settings,
              },
              omMap: prepared.omMap,
              todayIso: prepared.today,
              rev,
              catalogVersion,
              accVersion,
            },
          });
        });
        if (signal?.aborted) return null;
        if (result && Array.isArray(result.findings)) {
          setAuditCache(prepared.sig, result);
          return result;
        }
      } catch {
        // fallback cleanly to chunked main-thread execution
      }
    }
  }

  const ctx = createAuditContext(prepared);

  const safeChunk = Math.max(25, Math.floor(Number(chunkSize) || 150));
  for (let i = 0; i < ctx.orders.length; i += 1) {
    processAuditOrder(ctx, ctx.orders[i]);
    if ((i + 1) % safeChunk === 0 && i + 1 < ctx.orders.length) {
      await yieldToMainThread();
      if (signal?.aborted) return null;
    }
  }
  if (signal?.aborted) return null;
  const result = finalizeAuditContext(ctx);
  setAuditCache(ctx.sig, result);
  return result;
}

/** ذخیره آستانه‌ها و فعال/غیرفعال‌سازی قوانین (فقط مدیر) */
export function saveAuditSettings(accData, patch, { actor = 'مدیر', isAdmin = false } = {}) {
  if (!isAdmin) {
    return { ok: false, error: 'فقط مدیر کل می‌تواند تنظیمات نظارت حسابداری را تغییر دهد.' };
  }
  const current = normalizeAuditSettings(accData?.auditSettings);
  const merged = normalizeAuditSettings({
    thresholds: { ...current.thresholds, ...(patch?.thresholds || {}) },
    enabledRules: { ...current.enabledRules, ...(patch?.enabledRules || {}) },
    dismissed: current.dismissed,
  });

  if (merged.thresholds.maxOrderAmount < merged.thresholds.minOrderAmount) {
    return { ok: false, error: 'سقف مبلغ سفارش نباید کمتر از حداقل مبلغ باشد.' };
  }

  accData.auditSettings = merged;
  clearAccountingAuditCache();
  persistAccData(accData, {
    by: cleanText(actor || 'مدیر', 60) || 'مدیر',
    action: 'audit_settings_update',
    entity: 'auditSettings',
    entityId: 'global',
    before: { thresholds: current.thresholds, enabledRules: current.enabledRules },
    after: { thresholds: merged.thresholds, enabledRules: merged.enabledRules },
  });
  return { ok: true, settings: merged };
}

/** بازنشانی آستانه‌ها و قوانین به مقادیر پیش‌فرض (فقط مدیر) */
export function resetAuditSettings(accData, { actor = 'مدیر', isAdmin = false } = {}) {
  if (!isAdmin) {
    return { ok: false, error: 'فقط مدیر کل می‌تواند تنظیمات نظارت را بازنشانی کند.' };
  }
  const current = normalizeAuditSettings(accData?.auditSettings);
  const fresh = createDefaultAuditSettings();
  fresh.dismissed = current.dismissed;
  accData.auditSettings = fresh;
  clearAccountingAuditCache();
  persistAccData(accData, {
    by: cleanText(actor || 'مدیر', 60) || 'مدیر',
    action: 'audit_settings_reset',
    entity: 'auditSettings',
    entityId: 'global',
    before: { thresholds: current.thresholds, enabledRules: current.enabledRules },
    after: { thresholds: fresh.thresholds, enabledRules: fresh.enabledRules },
  });
  return { ok: true, settings: fresh };
}

/** علامت‌گذاری یک یافته به‌عنوان «بررسی شد» همراه با fingerprint داده */
export function dismissAuditFinding(accData, finding, { actor = 'کاربر', note = '' } = {}) {
  if (!finding?.id || !finding?.fingerprint) return { ok: false, error: 'یافته نامعتبر است.' };
  const current = normalizeAuditSettings(accData?.auditSettings);
  const safeActor = cleanText(actor || 'کاربر', 60) || 'کاربر';
  const entry = {
    fingerprint: finding.fingerprint,
    at: Date.now(),
    by: safeActor,
    note: cleanText(note || '', 160),
  };
  current.dismissed[finding.id] = entry;
  accData.auditSettings = current;
  clearAccountingAuditCache();
  persistAccData(accData, {
    by: safeActor,
    action: 'audit_dismiss',
    entity: 'auditFinding',
    entityId: finding.id,
    before: null,
    after: { ruleId: finding.ruleId, title: finding.title, ...entry },
  });
  return { ok: true, entry };
}

/** بازگرداندن یک یافته از حالت «بررسی شد» */
export function restoreAuditFinding(accData, findingId, { actor = 'کاربر' } = {}) {
  const current = normalizeAuditSettings(accData?.auditSettings);
  const prev = current.dismissed[findingId];
  if (!prev) return { ok: false, error: 'این مورد در فهرست بررسی‌شده‌ها نبود.' };
  delete current.dismissed[findingId];
  accData.auditSettings = current;
  clearAccountingAuditCache();
  persistAccData(accData, {
    by: cleanText(actor || 'کاربر', 60) || 'کاربر',
    action: 'audit_restore',
    entity: 'auditFinding',
    entityId: findingId,
    before: prev,
    after: null,
  });
  return { ok: true };
}
