/**
 * منبع واحد حقیقت برای محاسبه بیعانه، مبلغ پرداخت‌شده، مانده قابل دریافت و وضعیت تسویه سفارش و مشتری
 *
 * تمام ماژول‌ها (حسابداری، CRM / پروفایل مشتری، لیست سفارش‌ها، جزئیات سفارش، بسته‌بندی)
 * باید این محاسبات را منحصراً از توابع همین فایل بخوانند تا هیچ اختلاف عددی رخ ندهد.
 */

import { esc } from './security.js';
import { formatToman, faNumber } from './jalali.js';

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
 * محاسبه دقیق و یکپارچه بیعانه، مبلغ پرداخت‌شده، مانده و وضعیت تسویه برای یک سفارش
 *
 * قوانین قطعی:
 * 1. اگر سفارش کنسل شده باشد: قابل پرداخت = ۰، مانده = ۰، وضعیت = کنسل‌شده
 * 2. اگر سفارش مرجوعی/تعویض داشته باشد: مبلغ قابل پرداخت پس از کسر برگشتی/اختلاف تعویض محاسبه می‌شود
 * 3. اگر بیعانه > ۰ و کمتر از مبلغ قابل پرداخت باشد (حتی اگر تیک «فقط بیعانه» نخورده باشد!):
 *    پرداخت‌شده = بیعانه، مانده = قابل پرداخت - بیعانه، وضعیت = بیعانه · مانده‌دار
 * 4. اگر تیک «فقط بیعانه» خورده و بیعانه = ۰ باشد:
 *    پرداخت‌شده = ۰، مانده = کل مبلغ قابل پرداخت، وضعیت = در انتظار پرداخت
 * 5. در سایر حالت‌ها (تسویه کامل یا سفارش نقدی بدون مانده):
 *    پرداخت‌شده = قابل پرداخت، مانده = ۰، وضعیت = تسویه‌شده
 */
export function calculateOrderPaymentStatus(order, om = {}, orderFin = null) {
  const gross = orderGrossToman(order);
  const deposit = orderDepositToman(order);
  const cancelled = Boolean(
    om?.cancelled || order?.status === 'cancelled' || order?.status === 'canceled'
  );
  const depositOnly = Boolean(om?.depositOnly);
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

  const payable = cancelled ? 0 : Math.max(0, gross - returnAmount);
  const finSettled = orderFin?.settleStatus === 'settled';

  let paid = 0;
  let remaining = 0;
  let status = 'settled';
  let label = 'تسویه‌شده';
  let tone = 'ok';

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
    paid = Math.min(payable, Math.max(0, deposit));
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
  } else if (deposit > 0 && deposit < payable && !finSettled) {
    // سفارش دارای بیعانه جزئی: مانده دقیقاً اختلاف مبلغ قابل پرداخت و بیعانه است
    paid = deposit;
    remaining = payable - deposit;
    status = 'partial';
    label = 'بیعانه · مانده‌دار';
    tone = 'warn';
  } else {
    // پرداخت کامل (یا تسویه‌شده در حسابداری، یا سفارش بدون فیلد بیعانه جداگانه)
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
    returnAmount,
    depositOnly,
    cancelled,
    hasDeposit: deposit > 0,
    hasRemaining: remaining > 0,
    status,
    label,
    tone,
  };
}

/**
 * تجمیع وضعیت پرداخت، بیعانه و مانده در سطح کل سفارش‌های یک مشتری
 */
export function calculateCustomerPaymentTotals(orders = [], omMap = {}, orderFinMap = {}) {
  let totalPayable = 0;
  let totalDeposit = 0;
  let totalPaid = 0;
  let totalRemaining = 0;
  let openBalanceOrdersCount = 0;
  const openBalanceOrders = [];

  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap[o.id] || o.om || {};
    const fin = orderFinMap[o.id] || null;
    const pay = calculateOrderPaymentStatus(o, om, fin);
    if (pay.cancelled) continue;
    totalPayable += pay.payable;
    totalDeposit += pay.deposit;
    totalPaid += pay.paid;
    totalRemaining += pay.remaining;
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
    openBalanceOrdersCount,
    openBalanceOrders,
    settlementStatus,
    settlementLabel,
    settlementTone,
  };
}

/**
 * تولید HTML یکدست برای نمایش وضعیت تسویه، بیعانه و مانده در کارت‌ها و جداول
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
