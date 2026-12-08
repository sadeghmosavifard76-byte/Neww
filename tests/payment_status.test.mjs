/**
 * تست‌های واحد منبع واحد حقیقت پرداخت/بیعانه/مانده و کامپوننت مشترک نمای کارت/فهرست
 * اجرا: node --test tests/payment_status.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateOrderPaymentStatus,
  calculateCustomerPaymentTotals,
  renderPaymentStatusPillsHtml,
  formatCustomerRemainingBadge,
} from '../web/src/core/paymentStatus.js';
import {
  Calc,
  Reports,
  createDefaultSettings,
} from '../web/src/core/accountingEngine.js';
import { buildAllCustomerProfiles } from '../web/src/core/crmEngine.js';
import {
  getSavedViewMode,
  setSavedViewMode,
  renderViewToggleHtml,
  renderEntityCard,
} from '../web/src/ui/listCards.js';

test('سناریوی گزارش‌شده: بیعانه ۱٬۵۰۰٬۰۰۰ از ۳٬۹۰۰٬۰۰۰ => مانده ۲٬۴۰۰٬۰۰۰ یکسان در کل سامانه (حتی بدون تیک depositOnly)', () => {
  const order = {
    id: 'ord-3900',
    stableCode: '1001',
    customer: 'مریم رضایی',
    phone: '09123456789',
    product: 'کیف دوشی چرم طبیعی',
    amount: 3900000,
    deposit: 1500000,
    date: '1404/02/15',
  };

  // ۱. بدون تیک depositOnly (حالت رایج ثبت سفارش با بیعانه)
  const payPartial = calculateOrderPaymentStatus(order, {}, null);
  assert.equal(payPartial.gross, 3900000);
  assert.equal(payPartial.payable, 3900000);
  assert.equal(payPartial.deposit, 1500000);
  assert.equal(payPartial.paid, 1500000);
  assert.equal(payPartial.remaining, 2400000);
  assert.equal(payPartial.hasRemaining, true);
  assert.equal(payPartial.status, 'partial');

  // ۲. با تیک depositOnly=true
  const payDepOnly = calculateOrderPaymentStatus(order, { depositOnly: true }, null);
  assert.equal(payDepOnly.paid, 1500000);
  assert.equal(payDepOnly.remaining, 2400000);
  assert.equal(payDepOnly.hasRemaining, true);
  assert.equal(payDepOnly.status, 'deposit');

  // ۳. همگام‌سازی با موتور حسابداری (Calc.calculateOrderFinancial)
  const settings = createDefaultSettings();
  const finPartial = Calc.calculateOrderFinancial(order, settings, {}, {});
  assert.equal(finPartial.depositToman, 1500000);
  assert.equal(finPartial.paidAmount, 1500000);
  assert.equal(finPartial.remainingDeposit, 2400000);
  assert.equal(finPartial.paymentStatus.remaining, 2400000);

  // ۴. حضور در گزارش مطالبات و بیعانه‌های باز (Reports.computeReceivables)
  const rec = Reports.computeReceivables([order], { settings, orderFin: {} }, {});
  assert.equal(rec.deposits.length, 1);
  assert.equal(rec.deposits[0].deposit, 1500000);
  assert.equal(rec.deposits[0].remaining, 2400000);

  // ۵. همگام‌سازی در پروفایل مشتری (buildAllCustomerProfiles)
  const profiles = buildAllCustomerProfiles({
    orders: [order],
    customers: [{ id: 'c1', customerNumber: '1001', name: 'مریم رضایی', phone: '09123456789' }],
    crm: { calls: [], om: {}, followups: [], cdata: {}, cnotes: {} },
    accounting: { orderFin: {} },
  });
  const p = profiles.find((x) => x.phone === '09123456789' || x.displayPhone === '09123456789');
  assert.ok(p, 'پروفایل مشتری باید ساخته شود');
  assert.equal(p.totalDeposit, 1500000);
  assert.equal(p.totalPaid, 1500000);
  assert.equal(p.totalRemaining, 2400000);
  assert.equal(p.openBalanceOrdersCount, 1);
  assert.equal(p.orders[0].payment.remaining, 2400000);
});

test('حالت‌های مرزی وضعیت پرداخت: تسویه کامل، در انتظار پرداخت، کنسل‌شده، مرجوعی جزئی و تسویه‌شده در حسابداری', () => {
  // تسویه کامل (بدون فیلد بیعانه)
  const settled = calculateOrderPaymentStatus({ id: 'o1', amount: 2000000, deposit: 0 }, {});
  assert.equal(settled.paid, 2000000);
  assert.equal(settled.remaining, 0);
  assert.equal(settled.status, 'settled');

  // فقط بیعانه بدون مبلغ پرداختی => در انتظار پرداخت
  const unpaid = calculateOrderPaymentStatus({ id: 'o2', amount: 2000000, deposit: 0 }, { depositOnly: true });
  assert.equal(unpaid.paid, 0);
  assert.equal(unpaid.remaining, 2000000);
  assert.equal(unpaid.status, 'unpaid');

  // سفارش کنسل‌شده => مانده صفر
  const cancelled = calculateOrderPaymentStatus(
    { id: 'o3', amount: 3900000, deposit: 1500000, status: 'cancelled' },
    {}
  );
  assert.equal(cancelled.payable, 0);
  assert.equal(cancelled.remaining, 0);
  assert.equal(cancelled.status, 'cancelled');

  // سفارش با بیعانه که در حسابداری «تسویه‌شده» علامت خورده
  const finSettled = calculateOrderPaymentStatus(
    { id: 'o4', amount: 3900000, deposit: 1500000 },
    {},
    { settleStatus: 'settled' }
  );
  assert.equal(finSettled.remaining, 0);
  assert.equal(finSettled.paid, 3900000);
  assert.equal(finSettled.status, 'settled');

  // تجمیع چند سفارش یک مشتری
  const totals = calculateCustomerPaymentTotals(
    [
      { id: 'a', stableCode: '1001', amount: 3900000, deposit: 1500000 },
      { id: 'b', stableCode: '1002', amount: 1200000, deposit: 0 },
      { id: 'c', stableCode: '1003', amount: 900000, deposit: 300000, status: 'cancelled' },
    ],
    {},
    {}
  );
  assert.equal(totals.totalPayable, 5100000);
  assert.equal(totals.totalDeposit, 1500000);
  assert.equal(totals.totalPaid, 2700000);
  assert.equal(totals.totalRemaining, 2400000);
  assert.equal(totals.openBalanceOrdersCount, 1);
  assert.match(renderPaymentStatusPillsHtml(calculateOrderPaymentStatus({ amount: 3900000, deposit: 1500000 })), /مانده/);
  assert.match(formatCustomerRemainingBadge(totals), /مانده/);
});

test('کامپوننت مشترک listCards: ذخیره انتخاب نما در localStorage و پیش‌فرض کارتی در موبایل', () => {
  const store = new Map();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;

  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  try {
    // موبایل (۳۹۰ پیکسل) => حتی اگر desktopDefault='r' باشد، پیش‌فرض 'c' است
    globalThis.window = { innerWidth: 390 };
    assert.equal(getSavedViewMode('accounting', 'r'), 'c');

    // دسکتاپ (۱۲۸۰ پیکسل) => از desktopDefault تبعیت می‌کند
    globalThis.window = { innerWidth: 1280 };
    assert.equal(getSavedViewMode('accounting', 'r'), 'r');

    // ذخیره انتخاب کاربر برای بخش سفارش‌ها و ماندگاری در موبایل
    setSavedViewMode('orders', 'r');
    globalThis.window = { innerWidth: 390 };
    assert.equal(getSavedViewMode('orders', 'c'), 'r');
    assert.equal(getSavedViewMode('customers', 'c'), 'c');

    // خروجی HTML دکمه تغییر نما و کارت مشترک بدون استایل درون‌خطی
    const toggleHtml = renderViewToggleHtml('orders', 'c');
    assert.match(toggleHtml, /data-view-toggle="orders"/);
    assert.doesNotMatch(toggleHtml, /style=/i);

    const cardHtml = renderEntityCard({
      tone: 'warn',
      codeHtml: '<span class="u-code-pill">#۱۰۰۱</span>',
      titleHtml: 'مریم رضایی',
      metaItems: ['تهران', '۱۴۰۴/۰۲/۱۵'],
      highlightHtml: '<div class="u-ord-product">کیف چرم</div>',
    });
    assert.match(cardHtml, /u-card tone-warn/);
    assert.doesNotMatch(cardHtml, /style=/i);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});
