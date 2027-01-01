/**
 * منبع واحد حقیقت برای محاسبه بیعانه، مبلغ پرداخت‌شده، مانده قابل دریافت و وضعیت تسویه سفارش و مشتری
 *
 * تمام ماژول‌ها (حسابداری، CRM / پروفایل مشتری، لیست سفارش‌ها، جزئیات سفارش، بسته‌بندی)
 * باید این محاسبات را منحصراً از توابع همین فایل بخوانند تا هیچ اختلاف عددی رخ ندهد.
 *
 * قانون قطعی گام ۳ (نسخه ۶):
 * - وقتی payChannel سفارش یکی از پلتفرم‌های اقساطی (اسنپ‌پی، دیجی‌پی، ترب‌پی یا هر پلتفرم
 *   تعریف‌شده در platformConfigs با isInstallment=true) است، مشتری **بدهکار نیست**:
 *   remaining (مانده مشتری) = ۰ و طلب ما از پلتفرم است (platformReceivable = خالص فروش − کارمزد).
 * - مشتری فقط وقتی بدهکار است که سفارش depositOnly یا بیعانه‌ی مانده‌دار غیرپلتفرمی دارد.
 */

import { esc } from './security.js';
import { formatToman, faNumber } from './jalali.js';
import {
  normalizeChannelKey,
  getInstallmentPlatformKeys,
  Fees,
} from './accountingModelV6.js';

const DEFAULT_PLATFORM_LABELS = Object.freeze({
  snap: 'اسنپ‌پی',
  digi: 'دیجی‌پی',
  torob: 'ترب‌پی',
});

const DEFAULT_PLATFORM_FEE_BP = Object.freeze({
  snap: 1100,
  digi: 550,
  torob: 400,
});

/**
 * استخراج مبلغ کل سفارش به تومان (پشتیبانی یکپارچه از ریال و تومان)
 */
function orderGrossToman(order) {
  if (!order) return 0;
  const rial = order.amountRial;
  if (rial > 0) return Math.round(Number(rial) / 10);
  const toman = order.amountToman;
  if (toman > 0) return Math.round(Number(toman));
  const amt = Number(order.amount);
  return amt > 0 ? Math.round(amt) : 0;
}

/**
 * استخراج مبلغ بیعانه / پرداختی اولیه سفارش به تومان (پشتیبانی از ریال و تومان)
 */
function orderDepositToman(order) {
  if (!order) return 0;
  const rial = order.depositRial;
  if (rial > 0) return Math.round(Number(rial) / 10);
  const toman = order.depositToman;
  if (toman > 0) return Math.round(Number(toman));
  const dep = Number(order.deposit);
  return dep > 0 ? Math.round(dep) : 0;
}

/**
 * تشخیص کانال پلتفرمی یک سفارش و بازیابی برچسب فارسی و نرخ کارمزد آن
 */
function resolvePlatformContext(order, om, orderFin, options) {
  const rawChannel = String(orderFin?.payChannel || om?.payment || order?.paymentMethod || '').trim();
  if (!rawChannel || rawChannel === 'unset') {
    return { isInstallment: false, platformKey: '', platformLabel: '', feeBp: 0 };
  }
  const key = normalizeChannelKey(rawChannel);
  const platformConfigs = Array.isArray(options?.platformConfigs) ? options.platformConfigs : null;
  const installmentKeys = platformConfigs
    ? new Set(getInstallmentPlatformKeys({ platformConfigs }))
    : new Set(['snap', 'digi', 'torob']);

  if (!installmentKeys.has(key)) {
    return { isInstallment: false, platformKey: '', platformLabel: '', feeBp: 0 };
  }

  const cfg = platformConfigs?.find((p) => p && !p.deletedAt && normalizeChannelKey(p.key) === key) || null;
  const platformLabel = cfg?.label || DEFAULT_PLATFORM_LABELS[key] || key;

  let feeBp = DEFAULT_PLATFORM_FEE_BP[key] ?? 0;
  if (platformConfigs || options?.settings) {
    const resolved = Fees.resolveFeeBp(key, order?.date || '', platformConfigs, options?.settings || null);
    if (resolved && Number.isFinite(resolved.feeBp)) {
      feeBp = resolved.feeBp;
    }
  }

  return { isInstallment: true, platformKey: key, platformLabel, feeBp };
}

/**
 * محاسبه دقیق و یکپارچه بیعانه، مبلغ پرداخت‌شده، مانده مشتری، طلب از پلتفرم و وضعیت تسویه برای یک سفارش
 *
 * قوانین قطعی:
 * 1. اگر سفارش کنسل شده باشد: قابل پرداخت = ۰، مانده = ۰، وضعیت = کنسل‌شده
 * 2. اگر سفارش مرجوعی/تعویض داشته باشد: مبلغ قابل پرداخت پس از کسر برگشتی/اختلاف تعویض محاسبه می‌شود
 * 3. اگر تیک «فقط بیعانه» خورده باشد (depositOnly): مشتری بدهکار مانده‌ی بیعانه است
 * 4. اگر سفارش از طریق پلتفرم اقساطی (اسنپ‌پی/دیجی‌پی/ترب‌پی/سایر پلتفرم‌های قسطی) ثبت شده باشد:
 *    - مشتری بدهکار نیست (`remaining = 0`, `hasRemaining = false`)
 *    - طلب از پلتفرم: `platformReceivable = payable - platformFee` (اگر تسویه نشده باشد)
 *    - وضعیت: `platform_pending` («طلب از پلتفرم») یا `platform_settled` («تسویه‌شده با پلتفرم»)
 * 5. در سفارش‌های غیرپلتفرمی اگر بیعانه > ۰ و کمتر از مبلغ قابل پرداخت باشد (حتی بدون تیک depositOnly):
 *    پرداخت‌شده = بیعانه، مانده = قابل پرداخت - بیعانه، وضعیت = بیعانه · مانده‌دار
 * 6. در سایر حالت‌ها (نقدی/تسویه کامل): پرداخت‌شده = قابل پرداخت، مانده = ۰، وضعیت = تسویه‌شده
 */
export function calculateOrderPaymentStatus(order, om = {}, orderFin = null, options = null) {
  const gross = orderGrossToman(order);
  const deposit = orderDepositToman(order);
  const cancelled = Boolean(
    om?.cancelled || order?.status === 'cancelled' || order?.status === 'canceled'
  );
  const depositOnly = Boolean(om?.depositOnly || om?.dpo);
  const type = om?.type || (order?.status === 'exchange' ? 'exchange' : 'none');

  let returnAmount = 0;
  if (!cancelled) {
    if (type === 'return') {
      returnAmount =
        Number(om?.returnAmount) > 0 ? Math.round(Number(om.returnAmount)) : gross;
    } else if (type === 'exchange') {
      const newPrice = Number(om?.newPrice) > 0 ? Math.round(Number(om.newPrice)) : 0;
      if (newPrice > 0) {
        returnAmount = gross - newPrice;
      } else if (
        om?.returnAmount !== undefined &&
        om?.returnAmount !== '' &&
        Number(om.returnAmount) !== 0
      ) {
        returnAmount = Math.round(Number(om.returnAmount));
      }
    } else if (Array.isArray(order?.returns) && order.returns.length > 0) {
      returnAmount = order.returns.reduce(
        (sum, r) => sum + Math.max(0, Math.round(Number(r?.refundAmount) || 0)),
        0
      );
    }
  }

  const rawSharedDisc = Math.max(
    0,
    Math.min(gross, Math.round(Number(order?.discountAmount ?? orderFin?.discountAmount ?? 0) || 0))
  );
  const rawSharedShareBp = rawSharedDisc > 0
    ? Math.max(0, Math.min(10000, Math.trunc(Number(order?.platformDiscountShareBp ?? orderFin?.platformDiscountShareBp ?? 0) || 0)))
    : 0;
  const customerGross = Math.max(0, gross - rawSharedDisc);
  const payable = cancelled ? 0 : Math.max(0, customerGross - returnAmount);
  const finSettled = orderFin?.settleStatus === 'settled';
  const platCtx = resolvePlatformContext(order, om, orderFin, options);
  const installmentsList = Array.isArray(orderFin?.installments) ? orderFin.installments : [];
  const paidInstallmentsTotal = installmentsList.reduce((sum, inst) => {
    if (!inst || inst.status === 'cancelled') return sum;
    const paidAmt = inst.paidAmount !== undefined && inst.paidAmount !== null
      ? Math.max(0, Math.round(Number(inst.paidAmount) || 0))
      : inst.status === 'paid'
        ? Math.max(0, Math.round(Number(inst.amount) || 0))
        : 0;
    return sum + paidAmt;
  }, 0);
  const openInstallmentsCount = installmentsList.filter((inst) => {
    if (!inst || inst.status === 'cancelled' || inst.status === 'paid') return false;
    const totalAmt = Math.max(0, Math.round(Number(inst.amount) || 0));
    const paidAmt = Math.max(0, Math.round(Number(inst.paidAmount || 0)));
    return totalAmt - paidAmt > 0;
  }).length;

  let paid = 0;
  let remaining = 0;
  let status = 'settled';
  let label = 'تسویه‌شده';
  let tone = 'ok';
  let isPlatform = false;
  let platformKey = '';
  let platformLabel = '';
  let platformFee = 0;
  let platformNetExpected = 0;
  let platformReceivable = 0;

  if (cancelled) {
    paid = 0;
    remaining = 0;
    status = 'cancelled';
    label = 'کنسل‌شده';
    tone = 'bad';
  } else if (payable === 0) {
    paid = 0;
    remaining = 0;
    status = 'settled';
    label = 'تسویه‌شده';
    tone = 'ok';
  } else if (depositOnly) {
    paid = Math.min(payable, Math.max(0, deposit) + paidInstallmentsTotal);
    remaining = Math.max(0, payable - paid);
    if (remaining === 0) {
      status = 'settled';
      label = 'تسویه‌شده';
      tone = 'ok';
    } else if (paid > 0) {
      status = 'deposit';
      label = 'بیعانه · مانده‌دار';
      tone = 'warn';
    } else {
      status = 'unpaid';
      label = 'در انتظار پرداخت';
      tone = 'bad';
    }
  } else if (platCtx.isInstallment) {
    // سفارش پلتفرمی (اسنپ‌پی/دیجی‌پی/ترب‌پی/...): مشتری بدهکار نیست؛ طلب ما از پلتفرم است
    isPlatform = true;
    platformKey = platCtx.platformKey;
    platformLabel = platCtx.platformLabel;

    const realSaleFee =
      options?.platformSale &&
      !options.platformSale.deletedAt &&
      options.platformSale.matchStatus !== 'ignored' &&
      Number.isFinite(Number(options.platformSale.feeAmount))
        ? Math.max(0, Math.round(Number(options.platformSale.feeAmount)))
        : null;
    const finRealFee =
      finSettled && Number(orderFin?.realFee) > 0
        ? Math.max(0, Math.round(Number(orderFin.realFee)))
        : null;

    const platformShareAmt = rawSharedDisc > 0 ? Math.round((rawSharedDisc * rawSharedShareBp) / 10000) : 0;
    const settlementBase =
      rawSharedDisc > 0 && gross > 0
        ? returnAmount > 0
          ? Math.max(0, Math.round(((customerGross + platformShareAmt) * Math.max(0, gross - returnAmount)) / gross))
          : customerGross + platformShareAmt
        : payable;
    platformFee =
      realSaleFee !== null
        ? realSaleFee
        : finRealFee !== null
          ? finRealFee
          : Math.round((settlementBase * platCtx.feeBp) / 10000);
    platformNetExpected = Math.max(0, settlementBase - platformFee);

    paid = payable;
    remaining = 0;
    if (finSettled) {
      status = 'platform_settled';
      label = `تسویه‌شده (${platformLabel})`;
      tone = 'ok';
      platformReceivable = 0;
    } else {
      status = 'platform_pending';
      label = `طلب از ${platformLabel}`;
      tone = 'info';
      platformReceivable = platformNetExpected;
    }
  } else if (deposit > 0 && deposit + paidInstallmentsTotal < payable && !finSettled) {
    // سفارش دارای بیعانه جزئی: مانده دقیقاً اختلاف مبلغ قابل پرداخت و مجموع بیعانه + اقساط پرداختی است
    paid = Math.min(payable, deposit + paidInstallmentsTotal);
    remaining = Math.max(0, payable - paid);
    status = 'partial';
    label = 'بیعانه · مانده‌دار';
    tone = 'warn';
  } else {
    // پرداخت کامل (یا تسویه‌شده در حسابداری، یا سفارش نقدی بدون فیلد بیعانه جداگانه)
    paid = payable;
    remaining = 0;
    status = 'settled';
    label = 'تسویه‌شده';
    tone = 'ok';
  }

  return {
    gross,
    payable,
    deposit,
    paid,
    remaining,
    paidInstallmentsTotal,
    installmentsCount: installmentsList.length,
    openInstallmentsCount,
    returnAmount,
    depositOnly,
    cancelled,
    hasDeposit: deposit > 0,
    hasRemaining: remaining > 0,
    isPlatform,
    platformKey,
    platformLabel,
    platformFee,
    platformNetExpected,
    platformReceivable,
    status,
    label,
    tone,
  };
}

/**
 * تجمیع وضعیت پرداخت، بیعانه، مانده مشتری و طلب پلتفرمی در سطح کل سفارش‌های یک مشتری
 */
export function calculateCustomerPaymentTotals(orders = [], omMap = {}, orderFinMap = {}, options = null) {
  let totalPayable = 0;
  let totalDeposit = 0;
  let totalPaid = 0;
  let totalRemaining = 0;
  let totalPlatformReceivable = 0;
  let platformPendingOrdersCount = 0;
  let openBalanceOrdersCount = 0;
  const openBalanceOrders = [];

  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap[o.id] || o.om || {};
    const fin = orderFinMap[o.id] || null;
    const pay = calculateOrderPaymentStatus(o, om, fin, options);
    if (pay.cancelled) continue;
    totalPayable += pay.payable;
    totalDeposit += pay.deposit;
    totalPaid += pay.paid;
    totalRemaining += pay.remaining;
    if (pay.platformReceivable > 0) {
      totalPlatformReceivable += pay.platformReceivable;
      platformPendingOrdersCount += 1;
    }
    if (pay.hasRemaining) {
      openBalanceOrdersCount += 1;
      openBalanceOrders.push({
        orderId: o.id,
        code: o.stableCode || o.code || '',
        product: o.product || '',
        ...pay,
      });
    }
  }

  const settlementStatus =
    totalRemaining > 0
      ? totalPaid > 0
        ? 'partial'
        : 'unpaid'
      : totalPayable > 0
        ? 'settled'
        : 'none';
  const settlementLabel =
    settlementStatus === 'partial'
      ? 'دارای مانده بیعانه'
      : settlementStatus === 'unpaid'
        ? 'در انتظار تسویه'
        : settlementStatus === 'settled'
          ? 'تسویه‌شده'
          : 'بدون سفارش';
  const settlementTone =
    settlementStatus === 'partial'
      ? 'warn'
      : settlementStatus === 'unpaid'
        ? 'bad'
        : settlementStatus === 'settled'
          ? 'ok'
          : 'muted';

  return {
    totalPayable,
    totalDeposit,
    totalPaid,
    totalRemaining,
    totalPlatformReceivable,
    platformPendingOrdersCount,
    openBalanceOrdersCount,
    openBalanceOrders,
    settlementStatus,
    settlementLabel,
    settlementTone,
  };
}

/**
 * تولید HTML یکدست برای نمایش وضعیت تسویه، بیعانه، مانده و طلب پلتفرمی در کارت‌ها و جداول
 */
export function renderPaymentStatusPillsHtml(pay, { compact = false, showWhenSettled = true } = {}) {
  if (!pay) return '';
  const parts = [];

  if (pay.cancelled) {
    if (showWhenSettled) {
      parts.push('<span class="pill pill-bad">کنسل‌شده</span>');
    }
    return parts.join(' ');
  }

  if (pay.status === 'platform_pending') {
    const platName = pay.platformLabel || 'پلتفرم';
    parts.push(`<span class="pill pill-info">🏦 طلب از ${esc(platName)}</span>`);
    if (!compact && pay.platformReceivable > 0) {
      parts.push(
        `<span class="pill pill-muted">خالص طلب: ${formatToman(pay.platformReceivable)}</span>`
      );
    }
    return parts.join(' ');
  }

  if (pay.status === 'platform_settled') {
    if (showWhenSettled) {
      const platName = pay.platformLabel || 'پلتفرم';
      parts.push(`<span class="pill pill-ok">✓ تسویه‌شده (${esc(platName)})</span>`);
    }
    return parts.join(' ');
  }

  if (pay.hasRemaining) {
    if (pay.deposit > 0) {
      parts.push(
        `<span class="pill pill-info">بیعانه: ${formatToman(pay.deposit)}</span>`
      );
    }
    parts.push(
      `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(pay.remaining)}</span>`
    );
    if (!compact) {
      parts.push(`<span class="pill pill-${esc(pay.tone)}">${esc(pay.label)}</span>`);
    }
  } else {
    if (pay.deposit > 0 && !compact) {
      parts.push(
        `<span class="pill pill-muted">بیعانه: ${formatToman(pay.deposit)}</span>`
      );
    }
    if (showWhenSettled) {
      parts.push(`<span class="pill pill-ok">✓ ${esc(pay.label)}</span>`);
    }
  }

  return parts.join(' ');
}

/**
 * خلاصه متنی کوتاه برای نمایش مانده مشتری در کارت مشتری یا هدر
 */
export function formatCustomerRemainingBadge(totals) {
  if (!totals || totals.totalRemaining <= 0) return '';
  return `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(totals.totalRemaining)}${
    totals.openBalanceOrdersCount > 1 ? ` (${faNumber(totals.openBalanceOrdersCount)} سفارش)` : ''
  }</span>`;
}
