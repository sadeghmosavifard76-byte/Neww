/**
 * موتور خالص «کنترل و نظارت حسابداری» — ۱۲ قانون مستقل، کش تنبل (Lazy)،
 * وضعیت «بررسی شد» حساس به تغییر داده (fingerprint)، و ذخیره صرفاً در accData.auditSettings
 * بدون وابستگی به DOM و بدون هیچ درخواست شبکه خارجی.
 */
import { cleanText } from '../core/security.js';
import { toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { Money } from '../core/accountingEngine.js';
import {
  normalizeJalaliDate,
  normalizeProductText,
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
  if (String(order.status || '').toLowerCase() === 'cancelled') return true;
  if (om?.depositOnly) return true;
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

export function clearAccountingAuditCache() {
  cachedAuditKey = '';
  cachedAuditResult = null;
}

function isRuleEnabled(settings, ruleId) {
  return settings.enabledRules[ruleId] !== false;
}

/**
 * اجرای ۱۲ قانون مستقل کنترل و نظارت حسابداری با کش تنبل
 */
export function runAccountingAudit({
  orders = [],
  accData = {},
  omMap = {},
  todayIso = '',
  rev = 0,
  catalogVersion = 0,
} = {}) {
  const today = normalizeJalaliDate(todayIso) || normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const todayDays = jalaliApproxDays(today);
  const settings = normalizeAuditSettings(accData?.auditSettings);
  const t = settings.thresholds;
  const catalog = Array.isArray(accData?.productCatalog) ? accData.productCatalog : [];
  const orderFin = accData?.orderFin && typeof accData.orderFin === 'object' ? accData.orderFin : {};

  const cacheKey = JSON.stringify({
    today,
    rev,
    catalogVersion,
    ordersLen: Array.isArray(orders) ? orders.length : 0,
    catLen: catalog.length,
    settings,
  });
  if (cachedAuditKey === cacheKey && cachedAuditResult) {
    return cachedAuditResult;
  }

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

  // --- قوانین مبتنی بر سفارش‌ها ---
  const dupBuckets = new Map();
  for (const order of orders || []) {
    const om = order?.id ? (omMap?.[order.id] || {}) : {};
    if (isOrderExcluded(order, om)) continue;

    const oid = String(order.id || order.code || '');
    const amt = getOrderAmount(order);
    const fin = oid ? orderFin[oid] : null;
    const manualBuy = getManualOrderBuy(order, fin);
    const oDate = normalizeJalaliDate(order.date) || '';
    const parsedProd = order.product ? parseProduct(order.product, { catalog }) : null;
    const catItem = parsedProd ? resolveCatalogItem(parsedProd, catalog) : null;
    const catCostObj = catItem ? resolveCatalogCostAtDate(catItem, oDate || today) : null;
    const effectiveBuy = manualBuy !== null ? manualBuy : (catCostObj ? Money.roundMoney(catCostObj.cost) : null);
    const lbl = orderLabel(order);

    // 1. سفارش بدون قیمت خرید
    if (isRuleEnabled(settings, 'missing_buy_cost') && isOrderClosedOrShipped(order) && effectiveBuy === null) {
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
      if (isRuleEnabled(settings, 'negative_profit') && profit < 0) {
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
      } else if (isRuleEnabled(settings, 'low_margin') && marginPct < t.lowMarginPct) {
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
    if (isRuleEnabled(settings, 'suspicious_amount') && (amt < t.minOrderAmount || amt > t.maxOrderAmount)) {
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
    if (isRuleEnabled(settings, 'catalog_cost_override') && manualBuy !== null && catCostObj && catCostObj.cost > 0) {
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
    if (isRuleEnabled(settings, 'duplicate_orders') && oDate && amt > 0) {
      const ph = normPhone(order.phone || order.customerPhone || '');
      if (ph.length >= 7) {
        const key = `${ph}|${amt}|${oDate}`;
        if (!dupBuckets.has(key)) dupBuckets.set(key, []);
        dupBuckets.get(key).push(order);
      }
    }

    // 12. سفارش قدیمی تسویه‌نشده
    if (isRuleEnabled(settings, 'unsettled_old_orders') && isOrderClosedOrShipped(order) && todayDays !== null && oDate) {
      const oDays = jalaliApproxDays(oDate);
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

  // ثبت یافته‌های سفارش تکراری
  if (isRuleEnabled(settings, 'duplicate_orders')) {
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
  for (const item of catalog) {
    if (!item || item.active === false) continue;
    ensureProductVariantDefaults(item);
    const pName = cleanText(item.name || item.key || 'محصول', 80);
    const latestCost = resolveCatalogCostAtDate(item, today);
    const latestPrice = resolveCatalogPriceAtDate(item, today);

    // 7. محصول فعال بدون قیمت خرید
    if (isRuleEnabled(settings, 'missing_cost_catalog') && !latestCost) {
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
    if (isRuleEnabled(settings, 'missing_price_catalog') && !latestPrice) {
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
    if (isRuleEnabled(settings, 'stale_catalog_cost') && latestCost && todayDays !== null) {
      const cDays = jalaliApproxDays(latestCost.from);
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
    for (const v of item.variants || []) {
      if (!v || v.active === false) continue;
      const stock = Number.isInteger(v.stock) ? v.stock : 0;
      const vLabel = cleanText(v.label || 'پیش‌فرض', 60);
      if (isRuleEnabled(settings, 'negative_stock_variant') && stock < 0) {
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
      } else if (isRuleEnabled(settings, 'low_stock_variant') && stock <= thr) {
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

  const activeFindings = findings.filter((f) => !f.isDismissed);
  const dismissedFindings = findings.filter((f) => f.isDismissed);
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  const byRule = {};
  for (const r of AUDIT_RULES) byRule[r.id] = 0;
  for (const f of activeFindings) {
    bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1;
  }

  const enabledCount = AUDIT_RULES.filter((r) => isRuleEnabled(settings, r.id)).length;
  const result = {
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

  cachedAuditKey = cacheKey;
  cachedAuditResult = result;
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
