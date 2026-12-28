/**
 * گزارش PDF / چاپ‌پذیر حسابداری (امروز + هفته گذشته / بازه دلخواه شمسی) — Lazy-loaded
 * - فقط برای مدیر و حسابدار
 * - کاملاً آفلاین و کلاینت‌ساید؛ بدون هیچ کتابخانه یا فونت خارجی (CDN)
 * - تمام محاسبات از موتور حسابداری موجود (accountingEngine.js: Calc, Reports, Money, Dates)
 * - هیچ مقدار ساختگی تولید نمی‌شود؛ موارد ثبت‌نشده با «ثبت نشده» نمایش داده می‌شوند.
 * - تمام متن‌های داده پیش از درج در HTML با esc() امن‌سازی می‌شوند.
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { addDaysToJalali, crmRepo } from '../core/crmEngine.js';
import {
  accRepo,
  Calc,
  Reports,
  Dates,
  Money,
  EXPENSE_CATEGORIES,
  PAYMENT_METHOD_KEYS,
} from '../core/accountingEngine.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast } from '../ui/feedback.js';

const EXP_LABEL_MAP = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.key, c.label]));
const PAY_LABEL_MAP = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
const CASH_SOURCE_LABELS = Object.freeze({
  manual: 'دستی',
  sale: 'فروش',
  order: 'فروش سفارش',
  deposit: 'بیعانه مشتری',
  installment: 'قسط مشتری',
  refund: 'استرداد به مشتری',
  expense: 'هزینه',
  settlement: 'تسویه پلتفرم',
  supplier_payment: 'پرداخت به تأمین‌کننده',
  supplier_refund: 'برگشت از تأمین‌کننده',
  supplier_charge: 'کسر/جریمه تأمین‌کننده',
  transfer: 'جابه‌جایی حساب',
  owner: 'واریز/برداشت مالک',
  cheque: 'چک',
  payroll: 'حقوق پرسنل',
  commitment: 'پرداخت تعهد',
});

const UNRECORDED = 'ثبت نشده';

/** دکمه گزارش PDF فقط برای مدیر و حسابدار نمایش داده می‌شود */
export function canGenerateAccountingPdfReport(role) {
  if (!role || typeof role !== 'object') return false;
  if (role.isAdmin) return true;
  const r = String(role.role || '').trim().toLowerCase();
  if (r === 'admin' || r === 'accountant') return true;
  return false;
}

export function resolveReportRange(preset = 'today_and_7', { customStart = '', customEnd = '', todayIso = toJalaliISO() } = {}) {
  const safeToday = Dates.parseJalali(todayIso)?.iso || toJalaliISO();
  if (preset === 'today') {
    return { key: 'today', label: 'امروز', startIso: safeToday, endIso: safeToday };
  }
  if (preset === 'week7') {
    const start = addDaysToJalali(safeToday, -6) || safeToday;
    return { key: 'week7', label: '۷ روز اخیر', startIso: start, endIso: safeToday };
  }
  if (preset === 'custom') {
    const s = Dates.parseJalali(toLatinDigits(String(customStart || '')).trim())?.iso || '';
    const e = Dates.parseJalali(toLatinDigits(String(customEnd || '')).trim())?.iso || '';
    if (!s || !e) return { error: 'لطفاً تاریخ شروع و پایان معتبر شمسی (YYYY/MM/DD) وارد کنید.' };
    if (s > e) return { error: 'تاریخ شروع نمی‌تواند بعد از تاریخ پایان باشد.' };
    return { key: 'custom', label: 'بازه دلخواه', startIso: s, endIso: e };
  }
  // پیش‌فرض: امروز + ۷ روز گذشته
  const start = addDaysToJalali(safeToday, -7) || safeToday;
  return { key: 'today_and_7', label: 'امروز + ۷ روز اخیر', startIso: start, endIso: safeToday };
}

function fmtToman(val, { allowNegative = true } = {}) {
  const n = Number(val);
  if (!Number.isFinite(n)) return UNRECORDED;
  const rounded = allowNegative ? Money.roundMoney(n) : Math.max(0, Money.roundMoney(n));
  const sign = rounded < 0 ? '−' : '';
  const abs = Math.abs(rounded);
  return `${sign}${faNumber(abs.toLocaleString('en-US'))} تومان`;
}

function fmtCount(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return UNRECORDED;
  return faNumber(Math.round(n).toLocaleString('en-US'));
}

function safeDateStr(d) {
  return String(d || '').trim() || UNRECORDED;
}

function getOrderTotalQty(order) {
  if (Array.isArray(order?.lines) && order.lines.length) {
    let sum = 0;
    let found = false;
    for (const ln of order.lines) {
      const q = Number(ln?.qty);
      if (Number.isFinite(q) && q > 0) {
        sum += q;
        found = true;
      }
    }
    if (found) return sum;
  }
  const q = Number(order?.qty);
  if (Number.isFinite(q) && q > 0) return q;
  return 1;
}

function resolvePaymentMethodLabel(txn) {
  const accKind = String(txn?.accountKind || '').toLowerCase();
  const note = String(txn?.note || '');
  const srcType = String(txn?.sourceType || '').toLowerCase();
  if (srcType === 'cheque' || /چک/.test(note)) return 'چک';
  if (accKind === 'cash') return 'نقد';
  if (accKind === 'platform_wallet') return 'پلتفرم';
  if (accKind === 'card') return 'کارت';
  if (accKind === 'bank') return 'بانک/کارت';
  return PAY_LABEL_MAP[accKind] || txn?.accountName || UNRECORDED;
}

function resolveCounterparty(txn) {
  const srcType = String(txn?.sourceType || '').toLowerCase();
  const parts = [];
  if (CASH_SOURCE_LABELS[srcType]) parts.push(CASH_SOURCE_LABELS[srcType]);
  if (txn?.partyName) parts.push(String(txn.partyName).trim());
  if (txn?.note) parts.push(String(txn.note).trim());
  return parts.join(' — ') || txn?.accountName || UNRECORDED;
}

function sumField(rows, getter) {
  let total = 0;
  for (const r of rows) {
    const v = Number(getter(r));
    if (Number.isFinite(v)) total += v;
  }
  return Money.roundMoney(total);
}

/**
 * گردآوری داده‌های خام و تجمیعی گزارش منحصراً از موتور حسابداری موجود
 */
export function buildAccountingPdfReportData({
  orders = [],
  accData = {},
  omMap = {},
  cxMap = {},
  role = null,
  range,
  generatedAtText = '',
} = {}) {
  if (!range || !range.startIso || !range.endIso) {
    throw new Error('بازه گزارش معتبر نیست.');
  }
  const safeAcc = accData && typeof accData === 'object' ? accData : {};
  const canViewExpenses = Boolean(role?.isAdmin || hasPermission(role, 'acc.exp') || role?.role === 'accountant');
  const canViewSuppliers = Boolean(role?.isAdmin || hasPermission(role, 'acc.supplier') || role?.role === 'accountant');

  // ۱. خلاصه دوره و ردیف‌های فروش از موتور موجود
  const summary = Calc.calculatePeriodSummary({
    orders,
    accData: safeAcc,
    omMap,
    cxMap,
    filters: { startDate: range.startIso, endDate: range.endIso },
  });

  const activeSalesRows = (summary.rows || []).filter((r) => r && !r.cancelled && !r.depositOnly);
  const salesRows = activeSalesRows.map((r) => {
    const o = r.order || {};
    const qty = getOrderTotalQty(o);
    const gross = Number.isFinite(Number(r.gross)) ? Money.roundMoney(r.gross) : 0;
    const discount = Math.max(0, Money.roundMoney(Number(o.discountAmount) || Number(r.discount) || 0));
    const finalAmount = Number.isFinite(Number(r.netSales)) ? Money.roundMoney(r.netSales) : Math.max(0, gross - discount);
    return {
      invoiceNo: String(o.oc || o.code || o.id || '').trim() || UNRECORDED,
      date: safeDateStr(o.date),
      product: String(o.product || '').trim() || UNRECORDED,
      qty,
      unitOrGrossPrice: gross,
      discount,
      finalAmount,
      seller: String(o.seller || '').trim() || UNRECORDED,
    };
  });
  const salesTotals = {
    qty: sumField(salesRows, (r) => r.qty),
    price: sumField(salesRows, (r) => r.unitOrGrossPrice),
    discount: sumField(salesRows, (r) => r.discount),
    finalAmount: sumField(salesRows, (r) => r.finalAmount),
  };

  // ۲. دریافت و پرداخت از computeCashLedger
  const cashLedger = Reports.computeCashLedger(safeAcc, {
    fromDate: range.startIso,
    toDate: range.endIso,
  });
  const cashRows = (cashLedger.rows || []).map((t) => ({
    date: safeDateStr(t.date),
    direction: t.direction === 'in' ? 'in' : 'out',
    directionLabel: t.direction === 'in' ? 'دریافت' : 'پرداخت',
    amount: Number.isFinite(Number(t.amount)) ? Money.roundMoney(t.amount) : 0,
    method: resolvePaymentMethodLabel(t),
    party: resolveCounterparty(t),
  }));
  const cashTotals = {
    totalIn: sumField(cashRows.filter((r) => r.direction === 'in'), (r) => r.amount),
    totalOut: sumField(cashRows.filter((r) => r.direction === 'out'), (r) => r.amount),
  };

  // ۳. خرید و فروش کالا (ردیف‌های فروش + خریدهای عمده تأمین‌کننده در بازه)
  const tradeRows = [];
  for (const r of activeSalesRows) {
    const o = r.order || {};
    const buyRecorded = !r.missingBuy && Number.isFinite(Number(r.buy)) && Number(r.buy) >= 0;
    tradeRows.push({
      kind: 'فروش',
      product: String(o.product || '').trim() || UNRECORDED,
      qty: getOrderTotalQty(o),
      buyPrice: buyRecorded ? Money.roundMoney(r.buy) : null,
      sellPrice: Number.isFinite(Number(r.netSales)) ? Money.roundMoney(r.netSales) : null,
      party: String(o.seller || o.supplier || '').trim() || UNRECORDED,
    });
  }
  const purchasesInRange = (Array.isArray(safeAcc.supplierPurchases) ? safeAcc.supplierPurchases : []).filter(
    (p) => p && !p.deletedAt && Dates.isDateInRange(p.date, range.startIso, range.endIso)
  );
  for (const p of purchasesInRange) {
    const items = Array.isArray(p.items) && p.items.length ? p.items : [null];
    for (const it of items) {
      if (!it) continue;
      const qty = Math.max(1, Number(it.qty) || 1);
      const unitCost = Number.isFinite(Number(it.unitCost)) ? Money.roundMoney(it.unitCost) : null;
      tradeRows.push({
        kind: 'خرید انبار',
        product: String(it.name || '').trim() || UNRECORDED,
        qty,
        buyPrice: unitCost !== null ? Money.roundMoney(unitCost * qty) : null,
        sellPrice: null,
        party: String(p.supplierName || '').trim() || UNRECORDED,
      });
    }
  }
  const tradeTotals = {
    qty: sumField(tradeRows, (r) => r.qty),
    buyKnownCount: tradeRows.filter((r) => r.buyPrice !== null).length,
    buyTotal: tradeRows.some((r) => r.buyPrice !== null)
      ? sumField(tradeRows.filter((r) => r.buyPrice !== null), (r) => r.buyPrice)
      : null,
    sellKnownCount: tradeRows.filter((r) => r.sellPrice !== null).length,
    sellTotal: tradeRows.some((r) => r.sellPrice !== null)
      ? sumField(tradeRows.filter((r) => r.sellPrice !== null), (r) => r.sellPrice)
      : null,
  };

  // ۴. هزینه‌ها با دسته‌بندی و جمع هر دسته
  let expensesSection = null;
  if (canViewExpenses) {
    const catMap = new Map();
    const expItems = Array.isArray(summary.expenseItems) ? summary.expenseItems : [];
    for (const ex of expItems) {
      const catKey = String(ex.category || ex.type || 'other').trim();
      const catLabel = EXP_LABEL_MAP[catKey] || catKey || 'سایر';
      const amt = Number.isFinite(Number(ex.effectiveAmount ?? ex.amount)) ? Money.roundMoney(ex.effectiveAmount ?? ex.amount) : 0;
      if (!catMap.has(catLabel)) catMap.set(catLabel, { category: catLabel, items: [], total: 0 });
      const bucket = catMap.get(catLabel);
      bucket.items.push({
        date: safeDateStr(ex.effectiveDate || ex.date),
        title: String(ex.note || ex.title || catLabel).trim() || UNRECORDED,
        amount: amt,
      });
      bucket.total += amt;
    }
    const cxTotal = Money.roundMoney(Number(summary.customerCostsTotal) || 0);
    if (cxTotal > 0) {
      const catLabel = 'هزینه‌های مشتری';
      catMap.set(catLabel, {
        category: catLabel,
        items: [{ date: `${range.startIso} تا ${range.endIso}`, title: 'جمع هزینه‌های ثبت‌شده روی پرونده مشتریان', amount: cxTotal }],
        total: cxTotal,
      });
    }
    const groups = Array.from(catMap.values()).sort((a, b) => b.total - a.total);
    expensesSection = {
      groups,
      total: sumField(groups, (g) => g.total),
    };
  }

  // ۵. موجودی انبار در پایان بازه (ورود از خریدهای ثبت‌شده، خروج از سفارش‌های بازه، موجودی واقعی از accData.inventory)
  const rawInv = Array.isArray(safeAcc.inventory) ? safeAcc.inventory : [];
  const inByInv = new Map();
  const inByName = new Map();
  for (const p of purchasesInRange) {
    for (const it of Array.isArray(p.items) ? p.items : []) {
      const q = Number(it?.qty);
      if (!Number.isFinite(q) || q <= 0) continue;
      if (it.warehouseItemId) inByInv.set(it.warehouseItemId, (inByInv.get(it.warehouseItemId) || 0) + q);
      const nm = String(it.name || '').trim().toLowerCase();
      if (nm) inByName.set(nm, (inByName.get(nm) || 0) + q);
    }
  }
  const outByName = new Map();
  for (const r of activeSalesRows) {
    const o = r.order || {};
    const lines = Array.isArray(o.lines) && o.lines.length ? o.lines : [{ name: o.product, qty: getOrderTotalQty(o) }];
    for (const ln of lines) {
      const nm = String(ln?.name || ln?.product || '').trim().toLowerCase();
      const q = Number(ln?.qty) || 1;
      if (nm && q > 0) outByName.set(nm, (outByName.get(nm) || 0) + q);
    }
  }
  const inventoryRows = rawInv.map((item) => {
    const nm = String(item.name || '').trim();
    const nmKey = nm.toLowerCase();
    const hasIn = inByInv.has(item.id) || inByName.has(nmKey);
    const inQty = hasIn ? (inByInv.get(item.id) || inByName.get(nmKey) || 0) : null;
    const outQty = outByName.has(nmKey) ? outByName.get(nmKey) : null;
    const qty = Number.isFinite(Number(item.qty)) ? Number(item.qty) : null;
    const avgCost = Number.isFinite(Number(item.avgCost)) ? Money.roundMoney(item.avgCost) : null;
    const value = qty !== null && avgCost !== null ? Money.roundMoney(qty * avgCost) : null;
    return {
      name: nm || UNRECORDED,
      sku: String(item.sku || '').trim() || '—',
      inQty,
      outQty,
      qty,
      avgCost,
      value,
    };
  });
  const inventoryTotals = {
    hasRecorded: inventoryRows.length > 0,
    totalQty: inventoryRows.some((r) => r.qty !== null) ? sumField(inventoryRows.filter((r) => r.qty !== null), (r) => r.qty) : null,
    totalValue: inventoryRows.some((r) => r.value !== null) ? sumField(inventoryRows.filter((r) => r.value !== null), (r) => r.value) : null,
  };

  // ۶. بدهی و طلب (مشتریان / پلتفرم‌ها + تأمین‌کنندگان)، مرتب از بیشترین
  const receivables = Reports.computeReceivables(orders, safeAcc, omMap);
  const supplierLedgers = canViewSuppliers ? Reports.computeSupplierLedgers(orders, safeAcc, omMap) : [];
  const partyBalances = [];

  for (const dep of receivables?.customerDeposits || []) {
    const rem = Money.roundMoney(Number(dep?.remaining) || 0);
    if (rem <= 0) continue;
    partyBalances.push({
      partyType: 'مشتری (بیعانه)',
      name: String(dep.customerName || 'مشتری').trim(),
      status: 'بدهکار (طلب ما)',
      signedAmount: rem, // مثبت = طلب ما
      absAmount: Math.abs(rem),
    });
  }
  for (const pl of receivables?.platforms || []) {
    const bal = Money.roundMoney(Number(pl?.remaining) || 0);
    if (bal === 0) continue;
    partyBalances.push({
      partyType: 'پلتفرم',
      name: String(pl.label || pl.platform || 'پلتفرم').trim(),
      status: bal > 0 ? 'بدهکار (طلب ما)' : 'بستانکار (پیش‌پرداخت)',
      signedAmount: bal,
      absAmount: Math.abs(bal),
    });
  }
  for (const sup of supplierLedgers || []) {
    const bal = Money.roundMoney(Number(sup?.dueBalance) || 0);
    if (bal === 0) continue;
    partyBalances.push({
      partyType: 'تأمین‌کننده',
      name: String(sup.name || 'تأمین‌کننده').trim(),
      status: bal > 0 ? 'بستانکار (بدهی ما)' : 'بدهکار (طلب ما)',
      signedAmount: -bal, // در دید کسب‌وکار: بدهی ما به تأمین‌کننده منفی نمایش داده نمی‌شود؛ جهت صریح درج شده است
      rawBalance: bal,
      absAmount: Math.abs(bal),
    });
  }
  partyBalances.sort((a, b) => b.absAmount - a.absAmount);

  const totalReceivable = Money.roundMoney(
    Number(receivables?.totals?.platformRemaining || 0) +
    Number(receivables?.totals?.customerDepositsTotal || 0) +
    supplierLedgers.reduce((s, x) => s + (Number(x.dueBalance) < 0 ? Math.abs(Number(x.dueBalance)) : 0), 0)
  );
  const totalPayableToSuppliers = supplierLedgers.reduce(
    (s, x) => s + (Number(x.dueBalance) > 0 ? Money.roundMoney(x.dueBalance) : 0),
    0
  );

  // ۷. سرمایه اولیه / وضعیت فعلی
  const accountBalances = Reports.computeAccountBalances(orders, safeAcc, omMap);
  const activeAccounts = (accountBalances || []).filter((a) => a && a.active !== false);
  const hasAccounts = activeAccounts.length > 0;
  const cashBalance = hasAccounts
    ? sumField(activeAccounts.filter((a) => a.kind === 'cash'), (a) => a.computedBalance)
    : null;
  const bankBalance = hasAccounts
    ? sumField(activeAccounts.filter((a) => a.kind !== 'cash'), (a) => a.computedBalance)
    : null;
  const openingCapital = hasAccounts
    ? sumField(activeAccounts, (a) => a.openingBalance)
    : null;
  const openChequesPayable = sumField(
    (safeAcc.cheques || []).filter((c) => c && !c.deletedAt && c.dir === 'out' && c.status === 'pending'),
    (c) => c.amount
  );
  const commitmentsItems = Array.isArray(safeAcc.commitments?.items) ? safeAcc.commitments.items : [];
  const commitmentsRemaining = commitmentsItems.length
    ? sumField(
        commitmentsItems.filter((it) => it && !it.deletedAt),
        (it) => Math.max(0, (Number(it.totalAmount) || 0) - (Number(it.paidAmount) || 0))
      )
    : null;
  const currentLiabilities = Money.roundMoney(
    totalPayableToSuppliers + openChequesPayable + (commitmentsRemaining || 0)
  );

  return {
    title: 'گزارش مالی و حسابداری «امپراطور چرم»',
    brand: 'امپراطور چرم',
    range,
    generatedAtText: generatedAtText || `${toJalaliISO()} · ${new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}`,
    permissions: { canViewExpenses, canViewSuppliers },
    executiveSummary: {
      totalSales: salesTotals.finalAmount,
      totalReceived: cashTotals.totalIn,
      totalPaid: cashTotals.totalOut,
      totalExpenses: expensesSection ? expensesSection.total : null,
      approxProfit: Number.isFinite(Number(summary.finalProfit)) ? Money.roundMoney(summary.finalProfit) : null,
      isProfitEstimated: (summary.estimatedCount || 0) > 0,
      totalReceivable,
      totalPayable: currentLiabilities,
      orderCount: salesRows.length,
    },
    sales: { rows: salesRows, totals: salesTotals },
    cashFlow: { rows: cashRows, totals: cashTotals },
    trade: { rows: tradeRows, totals: tradeTotals, missingBuyCount: summary.missingBuyCount || 0 },
    expenses: expensesSection,
    inventory: { rows: inventoryRows, totals: inventoryTotals },
    balances: {
      rows: partyBalances,
      totalReceivable,
      totalPayableToSuppliers,
    },
    position: {
      openingCapital,
      cashBalance,
      bankBalance,
      inventoryValue: inventoryTotals.totalValue,
      currentLiabilities,
      openChequesPayable,
      commitmentsRemaining,
      supplierPayable: totalPayableToSuppliers,
    },
  };
}

function renderSalesTable(sales) {
  const body = sales.rows.length
    ? sales.rows
        .map(
          (r) => `<tr>
            <td class="ltr mono">${esc(r.invoiceNo)}</td>
            <td class="nowrap">${esc(r.date)}</td>
            <td>${esc(r.product)}</td>
            <td class="num">${esc(fmtCount(r.qty))}</td>
            <td class="num">${esc(fmtToman(r.unitOrGrossPrice))}</td>
            <td class="num">${esc(fmtToman(r.discount))}</td>
            <td class="num strong">${esc(fmtToman(r.finalAmount))}</td>
            <td>${esc(r.seller)}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="8" class="empty-cell">در این بازه فروشی ثبت نشده است.</td></tr>`;

  return `
    <section class="rpt-sec">
      <h2>۱. فروش</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>شماره فاکتور</th>
            <th>تاریخ</th>
            <th>کالا</th>
            <th>تعداد</th>
            <th>قیمت</th>
            <th>تخفیف</th>
            <th>مبلغ نهایی</th>
            <th>فروشنده</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="3">جمع فروش (${esc(fmtCount(sales.rows.length))} فاکتور)</td>
            <td class="num">${esc(fmtCount(sales.totals.qty))}</td>
            <td class="num">${esc(fmtToman(sales.totals.price))}</td>
            <td class="num">${esc(fmtToman(sales.totals.discount))}</td>
            <td class="num">${esc(fmtToman(sales.totals.finalAmount))}</td>
            <td>—</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderCashFlowTable(cashFlow) {
  const body = cashFlow.rows.length
    ? cashFlow.rows
        .map(
          (r) => `<tr>
            <td class="nowrap">${esc(r.date)}</td>
            <td><span class="rpt-tag rpt-${esc(r.direction)}">${esc(r.directionLabel)}</span></td>
            <td class="num strong">${esc(fmtToman(r.amount))}</td>
            <td>${esc(r.method)}</td>
            <td>${esc(r.party)}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="5" class="empty-cell">در این بازه تراکنش دریافت یا پرداختی ثبت نشده است.</td></tr>`;

  return `
    <section class="rpt-sec">
      <h2>۲. دریافت و پرداخت</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>تاریخ</th>
            <th>نوع</th>
            <th>مبلغ</th>
            <th>روش تراکنش</th>
            <th>طرف حساب / شرح</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="2">جمع دریافتی</td>
            <td class="num">${esc(fmtToman(cashFlow.totals.totalIn))}</td>
            <td colspan="2">جمع پرداختی: ${esc(fmtToman(cashFlow.totals.totalOut))}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderTradeTable(trade) {
  const body = trade.rows.length
    ? trade.rows
        .map(
          (r) => `<tr>
            <td>${esc(r.kind)}</td>
            <td>${esc(r.product)}</td>
            <td class="num">${esc(fmtCount(r.qty))}</td>
            <td class="num">${r.buyPrice === null ? esc(UNRECORDED) : esc(fmtToman(r.buyPrice))}</td>
            <td class="num">${r.sellPrice === null ? esc(UNRECORDED) : esc(fmtToman(r.sellPrice))}</td>
            <td>${esc(r.party)}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="empty-cell">در این بازه گردش خرید و فروش کالایی ثبت نشده است.</td></tr>`;

  return `
    <section class="rpt-sec">
      <h2>۳. خرید و فروش کالا</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>نوع</th>
            <th>کالا</th>
            <th>تعداد</th>
            <th>قیمت خرید</th>
            <th>قیمت فروش</th>
            <th>فروشنده / تأمین‌کننده</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="2">جمع (${esc(fmtCount(trade.rows.length))} ردیف)</td>
            <td class="num">${esc(fmtCount(trade.totals.qty))}</td>
            <td class="num">${trade.totals.buyTotal === null ? esc(UNRECORDED) : esc(fmtToman(trade.totals.buyTotal))}</td>
            <td class="num">${trade.totals.sellTotal === null ? esc(UNRECORDED) : esc(fmtToman(trade.totals.sellTotal))}</td>
            <td>${trade.missingBuyCount > 0 ? `${esc(fmtCount(trade.missingBuyCount))} مورد بدون قیمت خرید` : '—'}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderExpensesSection(expenses) {
  if (!expenses) return '';
  if (!expenses.groups.length) {
    return `
      <section class="rpt-sec">
        <h2>۴. هزینه‌ها</h2>
        <p class="rpt-empty-note">در این بازه هزینه‌ای ثبت نشده است.</p>
      </section>
    `;
  }
  const rowsHtml = expenses.groups
    .map((g) => {
      const items = g.items
        .map(
          (it) => `<tr>
            <td>${esc(g.category)}</td>
            <td class="nowrap">${esc(it.date)}</td>
            <td>${esc(it.title)}</td>
            <td class="num">${esc(fmtToman(it.amount))}</td>
          </tr>`
        )
        .join('');
      const sub = `<tr class="rpt-subrow">
        <td colspan="3">جمع دسته «${esc(g.category)}»</td>
        <td class="num strong">${esc(fmtToman(g.total))}</td>
      </tr>`;
      return items + sub;
    })
    .join('');

  return `
    <section class="rpt-sec">
      <h2>۴. هزینه‌ها</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>دسته‌بندی</th>
            <th>تاریخ</th>
            <th>شرح</th>
            <th>مبلغ</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr>
            <td colspan="3">جمع کل هزینه‌ها</td>
            <td class="num">${esc(fmtToman(expenses.total))}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderInventoryTable(inventory) {
  const body = inventory.rows.length
    ? inventory.rows
        .map(
          (r) => `<tr>
            <td>${esc(r.name)}</td>
            <td class="ltr mono">${esc(r.sku)}</td>
            <td class="num">${r.inQty === null ? esc(UNRECORDED) : esc(fmtCount(r.inQty))}</td>
            <td class="num">${r.outQty === null ? esc(UNRECORDED) : esc(fmtCount(r.outQty))}</td>
            <td class="num strong">${r.qty === null ? esc(UNRECORDED) : esc(fmtCount(r.qty))}</td>
            <td class="num">${r.value === null ? esc(UNRECORDED) : esc(fmtToman(r.value))}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="empty-cell">${esc(UNRECORDED)} — هنوز کالایی در انبار ثبت نشده است.</td></tr>`;

  return `
    <section class="rpt-sec">
      <h2>۵. موجودی انبار</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>کالا</th>
            <th>کد</th>
            <th>ورود (بازه)</th>
            <th>خروج (بازه)</th>
            <th>موجودی واقعی</th>
            <th>ارزش تقریبی</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="4">جمع موجودی انبار</td>
            <td class="num">${inventory.totals.totalQty === null ? esc(UNRECORDED) : esc(fmtCount(inventory.totals.totalQty))}</td>
            <td class="num">${inventory.totals.totalValue === null ? esc(UNRECORDED) : esc(fmtToman(inventory.totals.totalValue))}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderBalancesTable(balances) {
  const body = balances.rows.length
    ? balances.rows
        .map(
          (r) => `<tr>
            <td>${esc(r.partyType)}</td>
            <td>${esc(r.name)}</td>
            <td>${esc(r.status)}</td>
            <td class="num strong">${esc(fmtToman(r.absAmount))}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="4" class="empty-cell">بدهی یا طلب بازی ثبت نشده است.</td></tr>`;

  return `
    <section class="rpt-sec">
      <h2>۶. بدهی و طلب (مرتب از بیشترین)</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>نوع طرف حساب</th>
            <th>نام</th>
            <th>وضعیت</th>
            <th>مانده</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="2">جمع طلب‌ها: ${esc(fmtToman(balances.totalReceivable))}</td>
            <td colspan="2">جمع بدهی تأمین‌کنندگان: ${esc(fmtToman(balances.totalPayableToSuppliers))}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  `;
}

function renderPositionTable(position) {
  const rows = [
    { label: 'سرمایه اولیه (جمع مانده افتتاحیه حساب‌ها)', val: position.openingCapital },
    { label: 'موجودی نقدی (صندوق‌ها)', val: position.cashBalance },
    { label: 'موجودی بانکی / کیف پول', val: position.bankBalance },
    { label: 'ارزش موجودی کالا', val: position.inventoryValue },
    { label: 'بدهی به تأمین‌کنندگان', val: position.supplierPayable },
    { label: 'چک‌های پرداختنی سررسیدنشده', val: position.openChequesPayable },
    { label: 'مانده تعهدات ثبت‌شده', val: position.commitmentsRemaining },
    { label: 'جمع بدهی‌های فعلی', val: position.currentLiabilities, strong: true },
  ];

  return `
    <section class="rpt-sec">
      <h2>۷. سرمایه اولیه / وضعیت فعلی</h2>
      <table class="rpt-tbl">
        <thead>
          <tr>
            <th>شرح</th>
            <th>مبلغ (تومان)</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `<tr class="${r.strong ? 'rpt-subrow' : ''}">
                <td>${esc(r.label)}</td>
                <td class="num ${r.strong ? 'strong' : ''}">${r.val === null ? esc(UNRECORDED) : esc(fmtToman(r.val))}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </section>
  `;
}

/** تولید HTML داخلی گزارش (بدون تگ <style> تا با CSP درون‌برنامه‌ای سازگار بماند) */
export function renderAccountingReportInnerHtml(data) {
  const ex = data.executiveSummary;
  const kpiCards = [
    { label: 'جمع فروش', value: fmtToman(ex.totalSales), note: `${fmtCount(ex.orderCount)} فاکتور` },
    { label: 'جمع دریافتی', value: fmtToman(ex.totalReceived), note: 'ورودی حساب‌ها در بازه' },
    { label: 'جمع پرداختی', value: fmtToman(ex.totalPaid), note: 'خروجی حساب‌ها در بازه' },
    ex.totalExpenses !== null ? { label: 'جمع هزینه‌ها', value: fmtToman(ex.totalExpenses), note: 'شامل دسته‌بندی‌ها' } : null,
    { label: 'سود تقریبی', value: ex.approxProfit === null ? UNRECORDED : fmtToman(ex.approxProfit), note: ex.isProfitEstimated ? 'دارای برآورد خرید' : 'قطعی بر اساس ثبت‌شده' },
    { label: 'مانده طلب / بدهی کل', value: `طلب: ${fmtToman(ex.totalReceivable)}`, note: `بدهی: ${fmtToman(ex.totalPayable)}` },
  ].filter(Boolean);

  return `
    <div class="rpt-doc" dir="rtl" lang="fa">
      <header class="rpt-header">
        <div>
          <h1>${esc(data.brand)}</h1>
          <p class="rpt-subtitle">${esc(data.title)}</p>
        </div>
        <div class="rpt-meta">
          <div>بازه گزارش: <strong>${esc(data.range.label)}</strong></div>
          <div>از ${esc(data.range.startIso)} تا ${esc(data.range.endIso)}</div>
          <div>زمان ساخت: ${esc(data.generatedAtText)}</div>
        </div>
      </header>

      <section class="rpt-sec rpt-exec">
        <h2>۰. خلاصه مدیریتی</h2>
        <div class="rpt-kpi-grid">
          ${kpiCards
            .map(
              (c) => `<div class="rpt-kpi">
                <span class="rpt-kpi-lbl">${esc(c.label)}</span>
                <strong class="rpt-kpi-val">${esc(c.value)}</strong>
                <span class="rpt-kpi-note">${esc(c.note)}</span>
              </div>`
            )
            .join('')}
        </div>
      </section>

      ${renderSalesTable(data.sales)}
      ${renderCashFlowTable(data.cashFlow)}
      ${renderTradeTable(data.trade)}
      ${renderExpensesSection(data.expenses)}
      ${renderInventoryTable(data.inventory)}
      ${renderBalancesTable(data.balances)}
      ${renderPositionTable(data.position)}

      <footer class="rpt-footer">
        <span>ساخته‌شده به‌صورت کاملاً محلی در سامانه ${esc(data.brand)} · واحد مبالغ: تومان</span>
      </footer>
    </div>
  `;
}

/** تولید فایل HTML مستقل و آفلاین برای «دانلود نسخه HTML» با CSS چاپ A4 و شماره صفحه */
export function buildStandaloneAccountingReportHtml(data) {
  const inner = renderAccountingReportInnerHtml(data);
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(data.title)} — ${esc(data.range.startIso)} تا ${esc(data.range.endIso)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 10mm 14mm 10mm;
    @bottom-center {
      content: "صفحه " counter(page) " از " counter(pages);
      font-family: 'Vazirmatn', Tahoma, sans-serif;
      font-size: 9pt;
      color: #5b4d4f;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    background: #f5f2ed;
    color: #1f1619;
    font-family: 'Vazirmatn', 'IRANSansX', Tahoma, system-ui, sans-serif;
    font-size: 11px;
    line-height: 1.55;
    direction: rtl;
  }
  .rpt-doc {
    max-width: 210mm;
    margin: 0 auto;
    background: #ffffff;
    padding: 14mm 12mm;
    border-radius: 6px;
  }
  .rpt-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    padding-bottom: 10px;
    margin-bottom: 14px;
    border-bottom: 2px solid #54061a;
  }
  .rpt-header h1 { margin: 0; font-size: 20px; color: #54061a; }
  .rpt-subtitle { margin: 2px 0 0; font-size: 12px; color: #6b5358; }
  .rpt-meta { text-align: left; font-size: 10px; color: #4e4346; }
  .rpt-sec { margin-top: 16px; }
  .rpt-sec h2 {
    margin: 0 0 8px;
    font-size: 13px;
    color: #54061a;
    border-right: 3px solid #c9a14e;
    padding-right: 8px;
  }
  .rpt-kpi-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .rpt-kpi {
    border: 1px solid #dfd3c3;
    border-radius: 6px;
    padding: 8px 10px;
    background: #fbf8f3;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .rpt-kpi-lbl { display: block; font-size: 10px; color: #6b5358; }
  .rpt-kpi-val { display: block; font-size: 12px; color: #1f1619; margin: 2px 0; }
  .rpt-kpi-note { display: block; font-size: 9px; color: #7a6b6e; }
  .rpt-tbl { width: 100%; border-collapse: collapse; font-size: 10px; }
  .rpt-tbl thead { display: table-header-group; }
  .rpt-tbl tfoot { display: table-row-group; }
  .rpt-tbl th, .rpt-tbl td {
    border: 1px solid #d9cec0;
    padding: 5px 6px;
    text-align: right;
    vertical-align: top;
  }
  .rpt-tbl th { background: #54061a; color: #fffdf8; font-weight: 700; }
  .rpt-tbl tfoot td { background: #f3ece1; font-weight: 700; }
  .rpt-tbl tr { break-inside: avoid; page-break-inside: avoid; }
  .rpt-subrow td { background: #f8f2e8; font-weight: 700; }
  .num { text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .strong { font-weight: 700; }
  .ltr { direction: ltr; text-align: left; }
  .mono { font-family: ui-monospace, monospace; }
  .nowrap { white-space: nowrap; }
  .empty-cell, .rpt-empty-note { text-align: center; color: #7a6b6e; padding: 10px; }
  .rpt-tag { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 9px; }
  .rpt-in { background: #e6f4ea; color: #1b5e20; }
  .rpt-out { background: #fce8e6; color: #8c1d18; }
  .rpt-footer { margin-top: 18px; padding-top: 8px; border-top: 1px solid #dfd3c3; font-size: 9px; color: #7a6b6e; text-align: center; }
  @media print {
    body { background: #ffffff; padding: 0; }
    .rpt-doc { max-width: none; padding: 0; border-radius: 0; }
    .no-print { display: none !important; }
  }
</style>
</head>
<body>
${inner}
</body>
</html>`;
}

function triggerInAppPrint(reportData) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  let host = document.getElementById('acc-pdf-print-root');
  if (!host) {
    host = document.createElement('section');
    host.id = 'acc-pdf-print-root';
    host.className = 'acc-pdf-print-root';
    host.setAttribute('aria-hidden', 'true');
    document.body.appendChild(host);
  }
  host.innerHTML = renderAccountingReportInnerHtml(reportData);
  document.body.classList.add('acc-pdf-printing');
  const cleanup = () => {
    document.body.classList.remove('acc-pdf-printing');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    try {
      window.print?.();
    } catch {
      showToast('چاپ مرورگر در این دستگاه در دسترس نیست؛ از دکمه «دانلود نسخه HTML» استفاده کنید.', 'warn');
    } finally {
      setTimeout(cleanup, 1200);
    }
  }, 60);
  return true;
}

function downloadReportHtml(reportData) {
  const html = buildStandaloneAccountingReportHtml(reportData);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const fileName = `emperor-accounting-report-${reportData.range.startIso.replace(/\//g, '-')}_to_${reportData.range.endIso.replace(/\//g, '-')}.html`;
  downloadBlob(blob, fileName);
  showToast('نسخه HTML گزارش دانلود شد.', 'ok');
}

export function openAccountingPdfReportDialog(ctx) {
  const role = ctx?.store?.getRoleState?.() || null;
  if (!canGenerateAccountingPdfReport(role)) {
    showToast('فقط مدیر و حسابدار اجازه ساخت گزارش PDF حسابداری را دارند.', 'warn');
    return;
  }

  const today = toJalaliISO();
  const prev7 = addDaysToJalali(today, -7) || today;

  openDialog({
    title: '📄 گزارش PDF حسابداری',
    html: `
      <div class="stack gap-sm acc-pdf-dlg">
        <p class="small muted">بازه گزارش را انتخاب کنید. فایل کاملاً در مرورگر ساخته می‌شود و هیچ داده‌ای به بیرون ارسال نمی‌گردد.</p>
        <div class="acc-pdf-ranges" role="radiogroup" aria-label="انتخاب بازه گزارش">
          <label class="acc-pdf-opt"><input type="radio" name="acc-pdf-range" value="today" /> <span>امروز (${esc(today)})</span></label>
          <label class="acc-pdf-opt"><input type="radio" name="acc-pdf-range" value="week7" /> <span>۷ روز اخیر</span></label>
          <label class="acc-pdf-opt"><input type="radio" name="acc-pdf-range" value="today_and_7" checked /> <span>امروز + ۷ روز اخیر (پیش‌فرض)</span></label>
          <label class="acc-pdf-opt"><input type="radio" name="acc-pdf-range" value="custom" /> <span>انتخاب تاریخ دلخواه (شمسی)</span></label>
        </div>
        <div class="form-grid-2 acc-pdf-custom" id="acc-pdf-custom-dates" hidden>
          <div class="field">
            <label for="acc-pdf-start">از تاریخ</label>
            <input class="input ltr" id="acc-pdf-start" value="${esc(prev7)}" placeholder="1405/10/01" data-jalali-date />
          </div>
          <div class="field">
            <label for="acc-pdf-end">تا تاریخ</label>
            <input class="input ltr" id="acc-pdf-end" value="${esc(today)}" placeholder="1405/10/08" data-jalali-date />
          </div>
        </div>
        <div class="toolbar justify-end gap-xs mt-2">
          <button type="button" class="btn btn-sm" id="acc-pdf-dl-html">⬇️ دانلود نسخه HTML</button>
          <button type="button" class="btn btn-sm btn-primary" id="acc-pdf-build">🖨️ ساخت گزارش</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      const customBox = body.querySelector('#acc-pdf-custom-dates');
      body.querySelectorAll('input[name="acc-pdf-range"]').forEach((r) => {
        r.addEventListener('change', () => {
          if (customBox) customBox.hidden = r.value !== 'custom';
        });
      });

      const buildCurrent = () => {
        const picked = body.querySelector('input[name="acc-pdf-range"]:checked')?.value || 'today_and_7';
        const customStart = body.querySelector('#acc-pdf-start')?.value || '';
        const customEnd = body.querySelector('#acc-pdf-end')?.value || '';
        const range = resolveReportRange(picked, { customStart, customEnd, todayIso: today });
        if (range.error) {
          showToast(range.error, 'warn');
          return null;
        }
        const st = ctx.store.getState();
        return buildAccountingPdfReportData({
          orders: st.orders || [],
          accData: accRepo.getData(),
          omMap: crmRepo.getData().om || {},
          cxMap: crmRepo.getData().cx || {},
          role,
          range,
        });
      };

      body.querySelector('#acc-pdf-build')?.addEventListener('click', () => {
        const data = buildCurrent();
        if (!data) return;
        close();
        triggerInAppPrint(data);
      });

      body.querySelector('#acc-pdf-dl-html')?.addEventListener('click', () => {
        const data = buildCurrent();
        if (!data) return;
        downloadReportHtml(data);
      });
    },
  });
}
