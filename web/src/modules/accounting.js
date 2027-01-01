/**
 * ماژول جامع «🧮 حسابداری امپراطور چرم» (۵ تب یکسان موبایل/دسکتاپ + قفل دوره + حالت نمایش عمومی + چاپ A4)
 *
 * تب‌های اصلی (۵ تب):
 * خلاصه · فروش (سفارش‌ها + مطالبات و بیعانه‌ها) · تأمین‌کننده‌ها · پول (صندوق، بانک، چک + هزینه‌ها) · بیشتر (گزارش‌ها، دفتر روزنامه، تنظیمات)
 */

import { esc, safeImageDataUrl, cleanText, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, toFaDigits, displayJalali } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { parseNumericInput } from '../ui/numericInput.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import { renderLoadMoreFooter, bindProgressiveList } from '../ui/lazyList.js';
import { renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import { crmRepo } from '../core/crmEngine.js';
import {
  accRepo,
  getAccountingContextHelpers,
  getCachedAccountingBundle,
  Money,
  Dates,
  Validator,
  Calc,
  Reports,
  buildSafeCsv,
  PAYMENT_METHOD_KEYS,
  EXPENSE_CATEGORIES,
  RETURN_REASONS,
  PRODUCT_CATEGORIES,
  DEFAULT_ACCOUNT_CHANNELS,
  SETTLE_CYCLES,
  Fees,
  getLatestScheduleFeeBp,
} from '../core/accountingEngine.js';
import { renderAccountingAuditPanel } from './accountingAuditPanel.js';

const _accTabModCache = new Map();
const _accTabLoaders = {
  receivables: () => import('./accountingTabs/receivablesTab.js').then((m) => m.renderReceivablesTab),
  suppliers: () => import('./accountingTabs/suppliersTab.js').then((m) => m.renderSuppliersTab),
  bankCheque: () => import('./accountingTabs/bankChequeTab.js').then((m) => m.renderBankChequeTab),
  ledger: () => import('./accountingTabs/ledgerTab.js').then((m) => m.renderLedgerTab),
  reportsAudit: () => import('./accountingTabs/reportsAuditTab.js').then((m) => m.renderReportsAuditTab),
  payroll: () => import('./accountingTabs/payrollTab.js').then((m) => m.renderPayrollTab),
  commitments: () => import('./accountingTabs/commitmentsTab.js').then((m) => m.renderCommitmentsTab),
};

function renderLazyAccountingTab(key, container, shared) {
  const cached = _accTabModCache.get(key);
  if (cached) {
    cached(container, shared);
    return Promise.resolve();
  }
  container.innerHTML = `<div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md' })}<p>در حال بارگذاری بخش…</p></div>`;
  showBusy('در حال بارگذاری بخش…');
  return _accTabLoaders[key]()
    .then((renderFn) => {
      _accTabModCache.set(key, renderFn);
      if (container.isConnected !== false) renderFn(container, shared);
    })
    .catch((err) => {
      if (container.isConnected === false) return;
      container.innerHTML = `<div class="empty-state"><p>خطا در بارگذاری بخش: ${esc(err?.message || String(err))}</p></div>`;
    })
    .finally(() => hideBusy());
}

export const ACC_MAIN_TABS = Object.freeze([
  { id: 'summary', label: '📊 خلاصه', mobLabel: 'خلاصه', icon: '📊' },
  { id: 'sales', label: '🧾 فروش', mobLabel: 'فروش', icon: '🧾' },
  { id: 'suppliers', label: '🏭 تأمین‌کننده‌ها', mobLabel: 'تأمین', icon: '🏭' },
  { id: 'money', label: '💰 پول', mobLabel: 'پول', icon: '💰' },
  { id: 'more', label: '⋯ بیشتر', mobLabel: 'بیشتر', icon: '⋯' },
]);

export const ACC_INNER_TABS = Object.freeze({
  sales: [
    { id: 'orders', label: '🧾 سفارش‌ها' },
    { id: 'receivables', label: '💳 مطالبات و بیعانه‌ها' },
  ],
  money: [
    { id: 'bank', label: '🏦 صندوق، بانک و چک' },
    { id: 'expenses', label: '💸 هزینه‌ها' },
    { id: 'payroll', label: '👥 حقوق پرسنل' },
    { id: 'commitments', label: '📑 تعهدات و بدهی‌ها' },
  ],
  more: [
    { id: 'reports', label: '📈 گزارش‌ها' },
    { id: 'ledger', label: '📒 دفتر روزنامه' },
    { id: 'audit', label: '🛡️ کنترل و نظارت' },
    { id: 'settings', label: '⚙️ تنظیمات مالی' },
  ],
});

export function isAccountingInnerTabAllowed(subTab, innerId, role) {
  if (!role) return false;
  if (role.isAdmin || role.role === 'admin' || role.permissions?.includes?.('*')) return true;
  if (subTab === 'sales') {
    if (innerId === 'orders' || innerId === 'receivables') {
      return hasPermission(role, 'accounting.view') || hasPermission(role, 'priv.view');
    }
  }
  if (subTab === 'money') {
    if (innerId === 'bank') {
      return hasPermission(role, 'acc.cheque') || hasPermission(role, 'accounting.view') || hasPermission(role, 'priv.view');
    }
    if (innerId === 'expenses') return hasPermission(role, 'acc.exp');
    if (innerId === 'payroll') return hasPermission(role, 'payroll.view');
    if (innerId === 'commitments') return hasPermission(role, 'commitments.view');
  }
  if (subTab === 'more') {
    if (innerId === 'reports') return hasPermission(role, 'accounting.view') || hasPermission(role, 'priv.view');
    if (innerId === 'ledger') return hasPermission(role, 'acc.ledger') || hasPermission(role, 'accounting.view');
    if (innerId === 'audit') return hasPermission(role, 'acc.audit');
    if (innerId === 'settings') return hasPermission(role, 'acc.set');
  }
  return false;
}

export function getAllowedAccountingInnerTabs(subTab, role) {
  const list = ACC_INNER_TABS[subTab];
  if (!Array.isArray(list)) return null;
  return list.filter((it) => isAccountingInnerTabAllowed(subTab, it.id, role));
}

export function getAllowedAccountingMainTabs(role) {
  if (!role) return [];
  return ACC_MAIN_TABS.filter((t) => {
    if (t.id === 'summary') {
      return hasPermission(role, 'accounting.view') || hasPermission(role, 'priv.view');
    }
    if (t.id === 'suppliers') {
      return hasPermission(role, 'acc.supplier') || hasPermission(role, 'accounting.view') || hasPermission(role, 'priv.view');
    }
    const inner = getAllowedAccountingInnerTabs(t.id, role);
    return Array.isArray(inner) && inner.length > 0;
  });
}

const LEGACY_TAB_MAP = Object.freeze({
  summary: { subTab: 'summary' },
  sales: { subTab: 'sales' },
  orders: { subTab: 'sales', innerKey: 'salesTab', innerVal: 'orders' },
  receivables: { subTab: 'sales', innerKey: 'salesTab', innerVal: 'receivables' },
  suppliers: { subTab: 'suppliers' },
  money: { subTab: 'money' },
  bank: { subTab: 'money', innerKey: 'moneyTab', innerVal: 'bank' },
  expenses: { subTab: 'money', innerKey: 'moneyTab', innerVal: 'expenses' },
  payroll: { subTab: 'money', innerKey: 'moneyTab', innerVal: 'payroll' },
  commitments: { subTab: 'money', innerKey: 'moneyTab', innerVal: 'commitments' },
  more: { subTab: 'more' },
  reports: { subTab: 'more', innerKey: 'moreTab', innerVal: 'reports' },
  ledger: { subTab: 'more', innerKey: 'moreTab', innerVal: 'ledger' },
  audit: { subTab: 'more', innerKey: 'moreTab', innerVal: 'audit' },
  settings: { subTab: 'more', innerKey: 'moreTab', innerVal: 'settings' },
});

export function resolveAccountingTabTarget(tabId = 'summary', innerTab = '') {
  const raw = String(tabId || 'summary').trim();
  const parts = raw.split(':');
  const head = parts[0] || 'summary';
  const tail = innerTab || parts[1] || '';
  const mapped = LEGACY_TAB_MAP[head] || LEGACY_TAB_MAP.summary;
  const subTab = mapped.subTab;
  const res = { subTab, innerKey: mapped.innerKey || null, innerVal: mapped.innerVal || null };
  if (tail && ACC_INNER_TABS[subTab]?.some((t) => t.id === tail)) {
    res.innerKey = `${subTab}Tab`;
    res.innerVal = tail;
  }
  return res;
}

const PAY_LABEL = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
const EXP_MAP = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.key, c]));

const JALALI_MONTH_NAMES = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

function faMonth(ym) {
  const parts = String(ym || '').split('/');
  const mIdx = Number(parts[1]) - 1;
  const mName = JALALI_MONTH_NAMES[mIdx] || toFaDigits(parts[1] || '');
  return `${mName} ${toFaDigits(parts[0] || '')}`.trim();
}

const BREAKDOWN_DIMS = Object.freeze([
  { key: 'seller', label: '👤 فروشنده' },
  { key: 'supplier', label: '🏭 تأمین‌کننده' },
  { key: 'product', label: '🥾 محصول' },
  { key: 'payMethod', label: '💳 روش پرداخت' },
  { key: 'month', label: '📅 ماه' },
]);

const ACC_PAGE_STEP = 20;

const uiState = {
  subTab: 'summary',
  salesTab: 'orders',
  moneyTab: 'bank',
  moreTab: 'reports',
  month: toJalaliISO().slice(0, 7),
  startDate: '',
  endDate: '',
  seller: '',
  category: '',
  supplier: '',
  payMethod: '',
  ordersPageSize: ACC_PAGE_STEP,
  expensesLimit: ACC_PAGE_STEP,
  ordersSort: 'date_desc',
  expensesSort: 'date_desc',
  showRecycleBin: false,
  masked: false,
  locked: false,
  lastActivityAt: Date.now(),
  deductCommission: false,
  breakdownDim: 'seller',
  breakdownSortCol: 'profit',
  breakdownSortDir: 'desc',
};

export function getAccountingUiState() {
  return {
    subTab: uiState.subTab,
    salesTab: uiState.salesTab,
    moneyTab: uiState.moneyTab,
    moreTab: uiState.moreTab,
  };
}

function fmt(n, masked, approx = false) {
  return Money.format(n, { masked, approx });
}

function fmtShort(n, masked, approx = false) {
  if (masked) return Money.format(n, { masked: true });
  const num = Number(n) || 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  const prefix = approx ? '≈ ' : '';
  const trimDec = (v) =>
    toFaDigits(
      v
        .replace(/\.0+$/, '')
        .replace(/(\.\d*[1-9])0+$/, '$1')
        .replace('.', '٫')
    );
  if (abs >= 1_000_000_000) {
    return `${prefix}${sign}${trimDec((abs / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2))} میلیارد`;
  }
  if (abs >= 1_000_000) {
    return `${prefix}${sign}${trimDec((abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2))} میلیون`;
  }
  if (abs >= 10_000) {
    return `${prefix}${sign}${faNumber(Math.round(abs / 1000))} هزار`;
  }
  return `${prefix}${sign}${faNumber(Math.round(abs))} تومان`;
}

export function detectAlertTargetTab(alertText) {
  const raw = typeof alertText === 'object' && alertText !== null ? (alertText.text || alertText.msg || '') : alertText;
  const t = String(raw || '');
  if (t.includes('قیمت خرید') || t.includes('ناقص')) return 'sales:orders';
  if (t.includes('مطالبات') || t.includes('بیعانه') || t.includes('اقساط') || t.includes('واریز') || t.includes('دیجی‌کالا') || t.includes('اسنپ')) return 'sales:receivables';
  if (t.includes('چک') || t.includes('صندوق') || t.includes('موجودی')) return 'money:bank';
  if (t.includes('تأمین') || t.includes('بدهی')) return 'suppliers';
  if (t.includes('بودجه') || t.includes('هزینه')) return 'money:expenses';
  if (t.includes('حاشیه سود') || t.includes('مرجوعی') || t.includes('پورسانت')) return 'more:reports';
  return 'summary';
}

function bindTappableKpis(scope) {
  scope.querySelectorAll('.acc-kpi-tap').forEach((card) => {
    if (card.dataset.kpiTapBound) return;
    card.dataset.kpiTapBound = '1';
    card.addEventListener('click', () => {
      const valEl = card.querySelector('.kpi-value') || card;
      const expanded = card.classList.toggle('is-full-amt');
      valEl.textContent = expanded ? card.dataset.kpiFull : card.dataset.kpiShort;
      if (expanded && card.dataset.kpiFull) {
        showToast(`${card.dataset.kpiLabel || 'مبلغ دقیق'}: ${card.dataset.kpiFull}`, 'default', 2600);
      }
    });
  });
}

function isMobileViewport() {
  return typeof window !== 'undefined' && window.innerWidth <= 780;
}

/** تایید دومرحله‌ای کاملاً درون‌برنامه‌ای (بدون window.confirm سیستمی) */
function openInAppConfirm({ title, message, confirmLabel = 'تأیید', danger = false, requireReason = false, onConfirm }) {
  openDialog({
    title,
    html: `
      <form id="acc-confirm-form" class="view-container gap-sm">
        <p class="small">${esc(message)}</p>
        ${
          requireReason
            ? `<div class="field">
                 <label for="acc-cfm-reason">دلیل این عملیات (اجباری · در لاگ ممیزی ثبت می‌شود)</label>
                 <textarea class="textarea" id="acc-cfm-reason" rows="2" required minlength="4" placeholder="توضیح دقیق دلیل..."></textarea>
               </div>`
            : ''
        }
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-sm" id="acc-cfm-cancel">انصراف</button>
          <button type="submit" class="btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}">${esc(confirmLabel)}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#acc-cfm-cancel')?.addEventListener('click', close);
      body.querySelector('#acc-confirm-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const reason = body.querySelector('#acc-cfm-reason')?.value || '';
        try {
          onConfirm(reason);
          close();
        } catch (err) {
          showToast(err.message || 'خطا در انجام عملیات', 'bad');
        }
      });
    },
  });
}

/** نمودار ساده SVG روند ۱۲ ماهه بدون کتابخانه خارجی و بدون inline style */
function buildSvgTrendChart(series, masked) {
  if (!series.length) return '<div class="empty-state">داده‌ای برای نمودار موجود نیست.</div>';
  const W = Math.max(640, series.length * 64);
  const H = 210;
  const padL = 16;
  const padR = 16;
  const padT = 20;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...series.map((s) => Math.max(s.sales, Math.abs(s.profit), s.expenses)));
  const slotW = plotW / series.length;
  const barW = Math.max(7, Math.min(16, Math.floor(slotW / 4)));

  const bars = series
    .map((s, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const hSales = Math.round((Math.max(0, s.sales) / maxVal) * plotH);
      const hProfit = Math.round((Math.max(0, s.profit) / maxVal) * plotH);
      const hExp = Math.round((Math.max(0, s.expenses) / maxVal) * plotH);
      const ySales = padT + plotH - hSales;
      const yProfit = padT + plotH - hProfit;
      const yExp = padT + plotH - hExp;
      const titleText = masked
        ? `${faMonth(s.ym)} (مبالغ مخفی)`
        : `${faMonth(s.ym)} | فروش: ${fmt(s.sales, false)} | سود خالص: ${fmt(s.profit, false)} | هزینه: ${fmt(s.expenses, false)}`;

      return `<g>
        <title>${esc(titleText)}</title>
        <rect class="svg-bar-sales" x="${cx - barW * 1.5}" y="${ySales}" width="${barW - 1}" height="${hSales}" rx="3" />
        <rect class="svg-bar-profit" x="${cx - barW * 0.5}" y="${yProfit}" width="${barW - 1}" height="${hProfit}" rx="3" />
        <rect class="svg-bar-exp" x="${cx + barW * 0.5}" y="${yExp}" width="${barW - 1}" height="${hExp}" rx="3" />
        <text class="svg-axis-label" x="${cx}" y="${H - 10}" text-anchor="middle">${esc(toFaDigits(String(s.ym || '').slice(2)))}</text>
      </g>`;
    })
    .join('');

  return `
    <div class="svg-chart-wrap svg-chart-scroll">
      <svg class="acc-trend-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="نمودار روند ماهانه فروش، سود و هزینه">
        <line class="svg-grid-line" x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" />
        <line class="svg-grid-line" x1="${padL}" y1="${padT + Math.round(plotH / 2)}" x2="${W - padR}" y2="${padT + Math.round(plotH / 2)}" />
        ${bars}
      </svg>
      <div class="toolbar small muted">
        <span class="pill pill-info">■ فروش خالص</span>
        <span class="pill pill-ok">■ سود خالص ماهانه</span>
        <span class="pill pill-bad">■ هزینه‌ها</span>
      </div>
    </div>
  `;
}

/** دیالوگ ویرایش سریع اعداد مالی یک سفارش (بخش ۴-۲) */
export function openOrderFinancialModal(ctx, orderId, onSaved = null) {
  const state = ctx.store.getState();
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;
  const accData = accRepo.getData();
  const { omMap } = getAccountingContextHelpers();
  const fin = accData.orderFin[orderId] || {};
  const om = omMap[orderId] || {};
  const suppliers = (accData.suppliers || []).filter((s) => !s.deletedAt);
  const actor = state.settings.operatorName || 'کاربر';
  const expectedVersion = fin.version ?? null;

  const rawExistingBuy = fin.buy ?? order.accounting?.buyCost ?? '';
  const prefillBuy = rawExistingBuy;
  const catalogCtx = { found: false, cost: null, from: '', itemName: '', warning: '', autoFilled: false };

  const formatCostDiffText = (valRaw) => {
    if (!catalogCtx.found || catalogCtx.cost === null) return catalogCtx.warning || '';
    const parsed = Money.parseToman(valRaw, { allowNegative: false, strictInt: true });
    if (!parsed.ok || parsed.value <= 0) {
      return `قیمت کاتالوگ (${toFaDigits(catalogCtx.from)}): ${fmt(catalogCtx.cost, false)}`;
    }
    const delta = parsed.value - catalogCtx.cost;
    if (delta === 0) {
      return `مطابق قیمت کاتالوگ (${toFaDigits(catalogCtx.from)}): ${fmt(catalogCtx.cost, false)}`;
    }
    const pct = catalogCtx.cost > 0 ? Math.round((delta / catalogCtx.cost) * 100) : 0;
    const sign = delta > 0 ? '+' : '';
    return `اختلاف با کاتالوگ (${fmt(catalogCtx.cost, false)} از ${toFaDigits(catalogCtx.from)}): ${sign}${fmt(delta, false)} (${sign}${faNumber(pct)}٪) — در لاگ ثبت می‌شود.`;
  };

  openDialog({
    title: `اعداد حسابداری سفارش #${faOrderCode(order.code, order.id)} · ${order.customerName}`,
    bottomSheet: true,
    html: `
      <form id="of-form" class="view-container gap-sm">
        <div class="small muted">محصول: <strong>${esc(order.product)}</strong> · تاریخ: ${esc(order.date)} · مبلغ فروش: <strong>${esc(fmt(order.amount, false))}</strong></div>
        <div class="form-grid-2">
          <div class="field">
            <label for="of-buy">قیمت خرید کالا (تومان) * <span class="pill pill-info" id="of-buy-cat-badge" hidden>از کاتالوگ</span></label>
            <input class="input ltr" id="of-buy" value="${esc(prefillBuy)}" placeholder="اجباری (برای هدیه صفر و تیک زیر)" />
            <div class="small muted prod-cost-hint" id="of-buy-cat-hint"></div>
          </div>
          <div class="field">
            <label for="of-sup">تأمین‌کننده</label>
            <select class="select" id="of-sup">
              <option value="">— انتخاب تأمین‌کننده —</option>
              ${suppliers.map((s) => `<option value="${esc(s.id)}" ${fin.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label for="of-ship">هزینه ارسال (تومان)</label><input class="input ltr" id="of-ship" value="${esc(fin.ship ?? order.accounting?.shipCost ?? 0)}" /></div>
          <div class="field"><label for="of-pack">هزینه بسته‌بندی (تومان)</label><input class="input ltr" id="of-pack" value="${esc(fin.pack ?? order.accounting?.packCost ?? 0)}" /></div>
          <div class="field"><label for="of-other">سایر هزینه‌های سفارش (تومان)</label><input class="input ltr" id="of-other" value="${esc(fin.other ?? order.accounting?.otherCost ?? 0)}" /></div>
          <div class="field"><label for="of-buydate">تاریخ خرید از تأمین‌کننده</label><input class="input ltr" id="of-buydate" value="${esc(fin.buyDate || order.date)}" / data-jalali-date></div>
          <div class="field">
            <label for="of-pay">روش پرداخت</label>
            <select class="select" id="of-pay">
              ${PAYMENT_METHOD_KEYS.map((p) => `<option value="${esc(p.key)}" ${Validator.normalizePayMethod(om.payment || order.paymentMethod) === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-reason">دلیل مرجوعی / تعویض (در صورت وجود)</label>
            <select class="select" id="of-reason">
              <option value="">— ندارد —</option>
              ${RETURN_REASONS.map((r) => `<option value="${esc(r)}" ${fin.returnReason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="toolbar">
          <label class="small"><input type="checkbox" id="of-gift" ${fin.isGiftZero ? 'checked' : ''} /> سفارش هدیه است (قیمت خرید = ۰ مجاز)</label>
          <label class="small"><input type="checkbox" id="of-paid" ${fin.supplierPaid ? 'checked' : ''} /> مبلغ خرید به تأمین‌کننده پرداخت شده است</label>
        </div>
        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">ذخیره اعداد حسابداری</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const buyInp = body.querySelector('#of-buy');
      const badgeEl = body.querySelector('#of-buy-cat-badge');
      const hintEl = body.querySelector('#of-buy-cat-hint');

      const refreshHint = () => {
        if (!hintEl) return;
        const msg = formatCostDiffText(buyInp?.value || '');
        hintEl.textContent = msg;
        const parsed = Money.parseToman(buyInp?.value || '', { allowNegative: false, strictInt: true });
        const hasDiff = catalogCtx.found && parsed.ok && parsed.value > 0 && parsed.value !== catalogCtx.cost;
        hintEl.classList.toggle('warn-text', Boolean(hasDiff || (!catalogCtx.found && catalogCtx.warning)));
        if (badgeEl) {
          badgeEl.hidden = !catalogCtx.found;
          badgeEl.textContent = hasDiff ? 'متفاوت از کاتالوگ' : 'از کاتالوگ';
        }
      };

      buyInp?.addEventListener('input', refreshHint);

      import('./productsCatalog.js')
        .then((pc) => {
          const info = pc.resolveCatalogDefaultCostForOrder(order, accData);
          catalogCtx.found = info.found;
          catalogCtx.cost = info.cost;
          catalogCtx.from = info.from;
          catalogCtx.itemName = info.item?.name || '';
          catalogCtx.warning = info.warning || '';
          const shouldPrefill = (rawExistingBuy === '' || Number(rawExistingBuy) <= 0) && !fin.isGiftZero;
          if (info.found && shouldPrefill && buyInp && (!buyInp.value || parseNumericInput(buyInp.value, { fallback: 0 }) <= 0)) {
            buyInp.value = String(info.cost);
            catalogCtx.autoFilled = true;
          }
          refreshHint();
        })
        .catch(() => {});

      body.querySelector('#of-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const buy = Money.parseToman(buyInp.value, { strictInt: true });
        const ship = Money.parseToman(body.querySelector('#of-ship').value, { strictInt: true });
        const pack = Money.parseToman(body.querySelector('#of-pack').value, { strictInt: true });
        const other = Money.parseToman(body.querySelector('#of-other').value, { strictInt: true });
        const isGiftZero = body.querySelector('#of-gift').checked;
        if (!buy.ok || !ship.ok || !pack.ok || !other.ok) {
          showToast(buy.error || ship.error || pack.error || other.error, 'bad');
          return;
        }
        if (buy.value <= 0 && !isGiftZero) {
          showToast('قیمت خرید الزامی است (برای هدیه تیک «سفارش هدیه» را بزنید).', 'warn');
          return;
        }
        const buyDate = body.querySelector('#of-buydate').value.trim();
        if (buyDate && !Dates.isValidJalaliDate(buyDate)) {
          showToast('تاریخ خرید شمسی معتبر نیست.', 'bad');
          return;
        }
        try {
          accRepo.saveOrderFin(
            orderId,
            order.date,
            {
              buy: buy.value,
              ship: ship.value,
              pack: pack.value,
              other: other.value,
              isGiftZero,
              supplierId: body.querySelector('#of-sup').value,
              buyDate: buyDate || order.date,
              supplierPaid: body.querySelector('#of-paid').checked,
              returnReason: body.querySelector('#of-reason').value,
            },
            { expectedVersion, actor }
          );
          if (catalogCtx.found && !isGiftZero && buy.value !== catalogCtx.cost) {
            import('./productsCatalog.js')
              .then((pc) => {
                pc.logCatalogCostOverride({
                  orderId,
                  orderCode: order.code || orderId,
                  productName: order.product,
                  orderDate: order.date,
                  catalogCost: catalogCtx.cost,
                  catalogFrom: catalogCtx.from,
                  manualCost: buy.value,
                  actor,
                  accDataOverride: accRepo.getData(),
                });
              })
              .catch(() => {});
          }
          const payMethod = body.querySelector('#of-pay').value;
          crmRepo.mutate((d) => {
            d.om[orderId] = { ...(d.om[orderId] || {}), payment: payMethod };
          });
          showToast('اعداد حسابداری سفارش ذخیره شد.', 'ok');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/** دیالوگ تکمیل گروهی قیمت خرید سفارش‌های ناقص با پرشدن خودکار از کاتالوگ و دکمه «ذخیره و بعدی» */
function openBulkMissingBuyModal(ctx, missingRows, actor) {
  if (!missingRows.length) {
    showToast('همه‌ی سفارش‌های این دوره قیمت خرید دارند 🎉', 'ok');
    return;
  }
  let idx = 0;

  const showStep = () => {
    const r = missingRows[idx];
    if (!r) {
      showToast('تکمیل گروهی قیمت خرید پایان یافت 🎉', 'ok');
      return;
    }
    const accData = accRepo.getData();
    const suppliers = (accData.suppliers || []).filter((s) => !s.deletedAt);
    const catalogCtx = { found: false, cost: null, from: '', warning: '' };

    openDialog({
      title: `تکمیل سریع قیمت خرید (${faNumber(idx + 1)} از ${faNumber(missingRows.length)})`,
      bottomSheet: true,
      html: `
        <form id="bmb-form" class="view-container gap-sm">
          <div class="card">
            <strong>#${faOrderCode(r.order.code, r.orderId)} · ${esc(r.order.customerName)}</strong>
            <div class="small muted">${esc(r.order.product)} · تاریخ: ${esc(r.order.date)}</div>
            <div class="small">مبلغ فروش: <strong>${esc(fmt(r.gross, false))}</strong></div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="bmb-buy">قیمت خرید (تومان) *</label>
              <input class="input ltr" id="bmb-buy" autofocus required />
              <div class="small muted prod-cost-hint" id="bmb-cat-hint"></div>
            </div>
            <div class="field"><label for="bmb-ship">ارسال + بسته‌بندی (تومان)</label><input class="input ltr" id="bmb-ship" value="${esc(accData.settings.eShip || 135000)}" /></div>
            <div class="field">
              <label for="bmb-sup">تأمین‌کننده</label>
              <select class="select" id="bmb-sup">
                <option value="">— انتخاب —</option>
                ${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="toolbar justify-between">
            <button type="button" class="btn btn-sm" id="bmb-skip">رد کردن ⬅️</button>
            <button type="submit" class="btn btn-primary btn-sm">ذخیره و بعدی ⬅️</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        const buyInp = body.querySelector('#bmb-buy');
        const hintEl = body.querySelector('#bmb-cat-hint');
        const refreshHint = () => {
          if (!hintEl) return;
          if (!catalogCtx.found) {
            hintEl.textContent = catalogCtx.warning;
            hintEl.classList.toggle('warn-text', Boolean(catalogCtx.warning));
            return;
          }
          const parsed = Money.parseToman(buyInp?.value || '', { allowNegative: false, strictInt: true });
          if (parsed.ok && parsed.value > 0 && parsed.value !== catalogCtx.cost) {
            const delta = parsed.value - catalogCtx.cost;
            hintEl.textContent = `اختلاف با کاتالوگ (${fmt(catalogCtx.cost, false)}): ${delta > 0 ? '+' : ''}${fmt(delta, false)}`;
            hintEl.classList.add('warn-text');
          } else {
            hintEl.textContent = `پر شده از کاتالوگ (${toFaDigits(catalogCtx.from)})`;
            hintEl.classList.remove('warn-text');
          }
        };
        buyInp?.addEventListener('input', refreshHint);

        import('./productsCatalog.js')
          .then((pc) => {
            const info = pc.resolveCatalogDefaultCostForOrder(r.order, accData);
            catalogCtx.found = info.found;
            catalogCtx.cost = info.cost;
            catalogCtx.from = info.from;
            catalogCtx.warning = info.warning || '';
            if (info.found && buyInp && !buyInp.value) buyInp.value = String(info.cost);
            refreshHint();
          })
          .catch(() => {});

        body.querySelector('#bmb-skip')?.addEventListener('click', () => {
          close();
          idx += 1;
          if (idx < missingRows.length) showStep();
        });
        body.querySelector('#bmb-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const buy = Money.parseToman(buyInp.value, { strictInt: true });
          const ship = Money.parseToman(body.querySelector('#bmb-ship').value, { strictInt: true });
          if (!buy.ok || !ship.ok) {
            showToast(buy.error || ship.error, 'bad');
            return;
          }
          try {
            accRepo.saveOrderFin(
              r.orderId,
              r.order.date,
              {
                buy: buy.value,
                ship: ship.value,
                pack: 0,
                isGiftZero: buy.value === 0,
                supplierId: body.querySelector('#bmb-sup').value,
              },
              { actor }
            );
            if (catalogCtx.found && buy.value > 0 && buy.value !== catalogCtx.cost) {
              import('./productsCatalog.js')
                .then((pc) => {
                  pc.logCatalogCostOverride({
                    orderId: r.orderId,
                    orderCode: r.order.code || r.orderId,
                    productName: r.order.product,
                    orderDate: r.order.date,
                    catalogCost: catalogCtx.cost,
                    catalogFrom: catalogCtx.from,
                    manualCost: buy.value,
                    actor,
                    accDataOverride: accRepo.getData(),
                  });
                })
                .catch(() => {});
            }
            close();
            idx += 1;
            if (idx < missingRows.length) showStep();
            else showToast('همه‌ی سفارش‌های ناقص تکمیل شدند 🎉', 'ok');
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  };

  showStep();
}

/* ============================================================================
 * رندر اصلی ماژول حسابداری
 * ============================================================================ */

export function setAccountingSubTab(tabId = 'summary', innerTab = '') {
  const resolved = resolveAccountingTabTarget(tabId, innerTab);
  uiState.subTab = resolved.subTab;
  if (resolved.innerKey && resolved.innerVal) {
    uiState[resolved.innerKey] = resolved.innerVal;
  }
}

export function renderAccountingView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const actor = state.settings.operatorName || 'کاربر';
  const accData = accRepo.getData();

  const allowedMainTabs = getAllowedAccountingMainTabs(role);
  if (!allowedMainTabs.length) {
    root.innerHTML = `<div class="panel"><div class="empty-state">🔒 نقش فعلی (${esc(role.label)}) دسترسی به اطلاعات خصوصی و حسابداری ندارد.</div></div>`;
    return;
  }
  if (!allowedMainTabs.some((t) => t.id === uiState.subTab)) {
    uiState.subTab = allowedMainTabs[0].id;
  }
  const initialAllowedInner = getAllowedAccountingInnerTabs(uiState.subTab, role);
  if (Array.isArray(initialAllowedInner) && initialAllowedInner.length > 0) {
    const k = `${uiState.subTab}Tab`;
    if (!initialAllowedInner.some((it) => it.id === uiState[k])) {
      uiState[k] = initialAllowedInner[0].id;
    }
  }

  // بررسی قطع خودکار نشست بی‌کاری بخش حسابداری
  const idleLimitMin = Number(accData.settings.idleLockMinutes || 0);
  if (idleLimitMin > 0 && !uiState.locked && Date.now() - uiState.lastActivityAt > idleLimitMin * 60000) {
    uiState.locked = true;
  }
  if (uiState.locked) {
    root.innerHTML = `
      <div class="panel acc-lock-card">
        <h3>🔒 بخش حسابداری به دلیل بی‌کاری قفل شد</h3>
        <p class="small muted">برای محافظت از اعداد مالی، پس از ${faNumber(idleLimitMin)} دقیقه بی‌کاری صفحه قفل می‌شود.</p>
        <button type="button" class="btn btn-primary" id="acc-unlock-session">🔓 بازگشایی مجدد حسابداری</button>
      </div>
    `;
    root.querySelector('#acc-unlock-session')?.addEventListener('click', () => {
      uiState.locked = false;
      uiState.lastActivityAt = Date.now();
      renderAccountingView(root, ctx);
    });
    return;
  }
  uiState.lastActivityAt = Date.now();

  const { omMap, cxMap } = getAccountingContextHelpers();
  const isSummaryTab = uiState.subTab === 'summary';
  const bundle = getCachedAccountingBundle({
    orders: state.orders,
    rev: state.rev,
    accData,
    omMap,
    cxMap,
    filters: {
      month: uiState.month,
      startDate: uiState.startDate,
      endDate: uiState.endDate,
      seller: uiState.seller,
      category: uiState.category,
      supplier: uiState.supplier,
      payMethod: uiState.payMethod,
    },
    anchorYm: uiState.month,
    deductCommission: uiState.deductCommission,
    includeMonthly: isSummaryTab,
    includeSummaryExtras: isSummaryTab,
    breakdownDim: isSummaryTab ? uiState.breakdownDim : '',
    includeReceivables: true,
    includeLtv: true,
    includeAlerts: true,
    includeSuppliers: isSummaryTab || uiState.subTab === 'suppliers',
    includeAccountBalances: uiState.subTab === 'money' && uiState.moneyTab === 'bank',
    includeLedger: uiState.subTab === 'more' && uiState.moreTab === 'ledger',
    includeReports: uiState.subTab === 'more' && uiState.moreTab === 'reports',
  });
  const {
    summary,
    receivables,
    ltvList,
    alertsAndInsights,
    supplierLedgers,
    accountBalances,
    returnReasons,
    ledgerData,
    summaryExtras,
    profitBreakdown,
    reportsGroups,
    sellersList,
    suppliersList,
    monthly12,
    prevSummary,
    yoySummary,
  } = bundle;
  const { alerts, insights } = alertsAndInsights || Reports.buildAlertsAndInsights(summary, accData, receivables, ltvList);
  const isClosed = accRepo.isPeriodClosed(uiState.month);
  const masked = uiState.masked;

  const defaultViewMode = isMobileViewport() ? 'c' : 'r';
  const viewMode = getSavedViewMode('accounting', defaultViewMode);
  const activeFilterCount = [
    uiState.startDate,
    uiState.endDate,
    uiState.seller,
    uiState.category,
    uiState.supplier,
    uiState.payMethod,
  ].filter(Boolean).length;
  const canClose = hasPermission(role, 'acc.close');
  const canUnlock = hasPermission(role, 'acc.unlock');
  const activeInnerTabs = getAllowedAccountingInnerTabs(uiState.subTab, role);
  const activeInnerKey = uiState.subTab === 'sales' ? uiState.salesTab : uiState.subTab === 'money' ? uiState.moneyTab : uiState.subTab === 'more' ? uiState.moreTab : '';

  const openFilterSheet = () => {
    openDialog({
      title: '🔍 فیلترهای حسابداری',
      bottomSheet: true,
      html: `
        <form id="acc-flt-sheet-form" class="view-container gap-sm">
          <div class="field">
            <label for="acc-sh-month">ماه شمسی (YYYY/MM)</label>
            <input class="input ltr" id="acc-sh-month" value="${esc(uiState.month)}" placeholder="1405/09" / data-jalali-date="month">
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="acc-sh-start">از تاریخ</label>
              <input class="input ltr" id="acc-sh-start" placeholder="YYYY/MM/DD" value="${esc(uiState.startDate)}" / data-jalali-date>
            </div>
            <div class="field">
              <label for="acc-sh-end">تا تاریخ</label>
              <input class="input ltr" id="acc-sh-end" placeholder="YYYY/MM/DD" value="${esc(uiState.endDate)}" />
            </div>
            <div class="field">
              <label for="acc-sh-seller">فروشنده</label>
              <select class="select" id="acc-sh-seller">
                <option value="">همه فروشندگان</option>
                ${sellersList.map((s) => `<option value="${esc(s)}" ${uiState.seller === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="acc-sh-cat">دسته‌بندی</label>
              <select class="select" id="acc-sh-cat">
                <option value="">همه دسته‌ها</option>
                ${PRODUCT_CATEGORIES.map((c) => `<option value="${esc(c.key)}" ${uiState.category === c.key ? 'selected' : ''}>${esc(c.key)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="acc-sh-sup">تأمین‌کننده</label>
              <select class="select" id="acc-sh-sup">
                <option value="">همه تأمین‌کننده‌ها</option>
                ${suppliersList.map((s) => `<option value="${esc(s)}" ${uiState.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="acc-sh-pay">روش پرداخت</label>
              <select class="select" id="acc-sh-pay">
                <option value="">همه پرداخت‌ها</option>
                ${PAYMENT_METHOD_KEYS.map((p) => `<option value="${esc(p.key)}" ${uiState.payMethod === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="toolbar justify-between">
            <button type="button" class="btn btn-sm" id="acc-sh-clear">پاک کردن فیلترها</button>
            <button type="submit" class="btn btn-primary btn-sm">اعمال فیلتر</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#acc-sh-clear')?.addEventListener('click', () => {
          uiState.startDate = '';
          uiState.endDate = '';
          uiState.seller = '';
          uiState.category = '';
          uiState.supplier = '';
          uiState.payMethod = '';
          uiState.ordersPageSize = ACC_PAGE_STEP;
          uiState.expensesLimit = ACC_PAGE_STEP;
          close();
          renderAccountingView(root, ctx);
        });
        body.querySelector('#acc-flt-sheet-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const mVal = body.querySelector('#acc-sh-month').value.trim();
          if (mVal && Dates.ymToInt(mVal) === null) return showToast('فرمت ماه باید به شکل YYYY/MM باشد.', 'warn');
          const sVal = body.querySelector('#acc-sh-start').value.trim();
          const eVal = body.querySelector('#acc-sh-end').value.trim();
          if (sVal && !Dates.isValidJalaliDate(sVal)) return showToast('تاریخ شروع شمسی معتبر نیست.', 'bad');
          if (eVal && !Dates.isValidJalaliDate(eVal)) return showToast('تاریخ پایان شمسی معتبر نیست.', 'bad');
          if (mVal) uiState.month = mVal;
          uiState.startDate = sVal;
          uiState.endDate = eVal;
          uiState.seller = body.querySelector('#acc-sh-seller').value;
          uiState.category = body.querySelector('#acc-sh-cat').value;
          uiState.supplier = body.querySelector('#acc-sh-sup').value;
          uiState.payMethod = body.querySelector('#acc-sh-pay').value;
          uiState.ordersPageSize = ACC_PAGE_STEP;
          uiState.expensesLimit = ACC_PAGE_STEP;
          close();
          renderAccountingView(root, ctx);
        });
      },
    });
  };

  const openOverflowSheet = () => {
    openDialog({
      title: '⋮ امکانات حسابداری',
      bottomSheet: true,
      html: `
        <div class="acc-overflow-list">
          <button type="button" class="acc-ov-item" id="acc-ov-view">
            <span>${viewMode === 'c' ? '☰' : '▦'}</span>
            <span>${viewMode === 'c' ? 'تغییر به نمای جدولی' : 'تغییر به نمای کارتی'}</span>
          </button>
          <button type="button" class="acc-ov-item" id="acc-ov-mask">
            <span>${masked ? '👁️' : '🙈'}</span>
            <span>${masked ? 'نمایش مبالغ' : 'حالت نمایش عمومی (مخفی‌سازی اعداد)'}</span>
          </button>
          ${
            accRepo.canUndo()
              ? `<button type="button" class="acc-ov-item" id="acc-ov-undo">
                   <span>↩️</span><span>لغو آخرین عملیات: ${esc(accRepo.getLastUndoLabel())}</span>
                 </button>`
              : ''
          }
          <button type="button" class="acc-ov-item" id="acc-ov-lock">
            <span>🔒</span><span>قفل فوری صفحه حسابداری</span>
          </button>
          ${
            Boolean(role?.isAdmin || role?.role === 'admin' || role?.role === 'accountant')
              ? `<button type="button" class="acc-ov-item" id="acc-ov-pdf-report">
                   <span>📄</span><span>گزارش PDF (امروز + هفته گذشته)</span>
                 </button>`
              : ''
          }
          <button type="button" class="acc-ov-item" id="acc-ov-print">
            <span>🖨️</span><span>چاپ گزارش سود و زیان A4</span>
          </button>
          ${
            !isClosed && canClose
              ? `<button type="button" class="acc-ov-item acc-ov-danger" id="acc-ov-close-period">
                   <span>🔐</span><span>بستن دوره مالی ${displayJalali(uiState.month)}</span>
                 </button>`
              : isClosed && canUnlock
                ? `<button type="button" class="acc-ov-item" id="acc-ov-reopen-period">
                     <span>🔓</span><span>باز کردن دوره مالی ${displayJalali(uiState.month)}</span>
                   </button>`
                : ''
          }
        </div>
      `,
      onMount(body, close) {
        body.querySelector('#acc-ov-view')?.addEventListener('click', () => {
          try {
            window.localStorage.setItem('emperor_view_mode_accounting', viewMode === 'c' ? 'r' : 'c');
          } catch {
            // ignore
          }
          close();
          renderAccountingView(root, ctx);
        });
        body.querySelector('#acc-ov-mask')?.addEventListener('click', () => {
          uiState.masked = !uiState.masked;
          close();
          renderAccountingView(root, ctx);
        });
        body.querySelector('#acc-ov-undo')?.addEventListener('click', () => {
          try {
            const undone = accRepo.undoLast(actor);
            close();
            if (undone) showToast(`عملیات «${undone}» لغو شد.`, 'ok');
          } catch (err) {
            close();
            showToast(err?.message || 'امکان لغو این عملیات وجود ندارد.', 'bad');
          }
        });
        body.querySelector('#acc-ov-lock')?.addEventListener('click', () => {
          uiState.locked = true;
          close();
          renderAccountingView(root, ctx);
        });
        body.querySelector('#acc-ov-pdf-report')?.addEventListener('click', () => {
          close();
          import('./accountingPdfReport.js')
            .then((m) => m.openAccountingPdfReportDialog(ctx))
            .catch(() => showToast('بارگذاری گزارش PDF ناموفق بود.', 'bad'));
        });
        body.querySelector('#acc-ov-print')?.addEventListener('click', () => {
          close();
          window.print();
        });
        body.querySelector('#acc-ov-close-period')?.addEventListener('click', () => {
          close();
          openInAppConfirm({
            title: `بستن دوره مالی ${displayJalali(uiState.month)}`,
            message: `با بستن ماه ${displayJalali(uiState.month)}، هیچ سفارش، هزینه یا سندی در این ماه قابل ویرایش یا حذف نخواهد بود مگر با مجوز سرپرست و ثبت دلیل.`,
            confirmLabel: '🔒 بستن قطعی ماه',
            danger: true,
            onConfirm() {
              accRepo.closePeriod(uiState.month, actor, role);
              showToast(`دوره مالی ${displayJalali(uiState.month)} با موفقیت بسته شد.`, 'ok');
            },
          });
        });
        body.querySelector('#acc-ov-reopen-period')?.addEventListener('click', () => {
          close();
          openInAppConfirm({
            title: `باز کردن دوره بسته‌شده ${displayJalali(uiState.month)}`,
            message: 'بازگشایی ماه بسته‌شده در لاگ ممیزی ثبت دائمی می‌شود.',
            confirmLabel: '🔓 بازگشایی دوره',
            requireReason: true,
            onConfirm(reason) {
              accRepo.reopenPeriod(uiState.month, reason, actor, role);
              showToast(`دوره ${displayJalali(uiState.month)} با ثبت دلیل بازگشایی شد.`, 'ok');
            },
          });
        });
      },
    });
  };

  root.innerHTML = `
    <div class="view-container acc-root">
      <div class="ws-link-strip no-print" aria-label="بخش‌های مرتبط با گزارش‌ها و حسابداری">
        <button type="button" class="ws-link-pill" data-ws-nav="analytics">📊 گزارش‌ها و آمار</button>
        <button type="button" class="ws-link-pill active" data-ws-nav="accounting">🧮 حسابداری</button>
        <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
      </div>

      <!-- هدر فشرده تک‌خطی موبایل -->
      <div class="acc-mob-header no-print">
        <h2 class="acc-mob-title">🧮 حسابداری${isClosed ? ' 🔒' : ''}</h2>
        <div class="acc-mob-month">
          <button type="button" class="acc-mob-m-btn" id="acc-mob-prev-m" aria-label="ماه قبل">▶</button>
          <button type="button" class="acc-mob-m-lbl" id="acc-mob-month-pick" aria-label="انتخاب ماه و فیلتر">${esc(faMonth(uiState.month))}</button>
          <button type="button" class="acc-mob-m-btn" id="acc-mob-next-m" aria-label="ماه بعد">◀</button>
        </div>
        <div class="acc-mob-actions">
          <button type="button" class="acc-mob-ic-btn ${activeFilterCount ? 'has-badge' : ''}" id="acc-mob-filter-btn" aria-label="فیلترهای حسابداری">
            <span aria-hidden="true">🔍</span>
            ${activeFilterCount ? `<span class="acc-flt-dot">${faNumber(activeFilterCount)}</span>` : ''}
          </button>
          <button type="button" class="acc-mob-ic-btn" id="acc-mob-more-menu" aria-label="امکانات بیشتر حسابداری">⋮</button>
        </div>
      </div>

      <!-- نوار ابزار دسکتاپ حسابداری -->
      <div class="panel pad-sm no-print acc-desk-toolbar">
        <div class="toolbar justify-between">
          <div class="toolbar">
            <h2 class="acc-title">🧮 حسابداری امپراطور چرم</h2>
            <span class="pill ${isClosed ? 'pill-bad' : 'pill-ok'}">${isClosed ? `🔒 ماه ${displayJalali(uiState.month)} بسته است` : `📂 دوره ${displayJalali(uiState.month)} باز`}</span>
          </div>
          <div class="toolbar">
            ${renderViewToggleHtml('accounting', viewMode)}
            <button type="button" class="btn btn-sm ${masked ? 'btn-gold' : ''}" id="acc-mask-btn" aria-label="حالت نمایش عمومی">
              ${masked ? '👁️ نمایش مبالغ' : '🙈 حالت نمایش عمومی'}
            </button>
            ${
              accRepo.canUndo()
                ? `<button type="button" class="btn btn-sm" id="acc-undo-btn" aria-label="لغو آخرین عملیات">↩️ لغو: ${esc(accRepo.getLastUndoLabel())}</button>`
                : ''
            }
            <button type="button" class="btn btn-sm" id="acc-lock-now-btn" aria-label="قفل سریع صفحه">🔒 قفل</button>
            ${
              Boolean(role?.isAdmin || role?.role === 'admin' || role?.role === 'accountant')
                ? '<button type="button" class="btn btn-sm btn-gold" id="acc-pdf-report-btn" aria-label="گزارش PDF حسابداری">📄 گزارش PDF</button>'
                : ''
            }
            <button type="button" class="btn btn-sm" id="acc-print-btn" aria-label="چاپ گزارش سود و زیان A4">🖨️ چاپ A4</button>
          </div>
        </div>

        <div class="toolbar justify-between mt-2">
          <div class="toolbar">
            <button type="button" class="btn btn-sm" id="acc-prev-m" aria-label="ماه قبل">➡️</button>
            <input class="input ltr w-short" id="acc-month-inp" value="${esc(uiState.month)}" aria-label="ماه شمسی" / data-jalali-date="month">
            <button type="button" class="btn btn-sm" id="acc-next-m" aria-label="ماه بعد">⬅️</button>
            <span class="small muted">${esc(faMonth(uiState.month))}</span>
          </div>
          <div class="toolbar">
            <button type="button" class="btn btn-sm ${activeFilterCount ? 'btn-gold' : ''}" id="acc-desk-filter-btn">🔍 فیلترها${activeFilterCount ? ` (${faNumber(activeFilterCount)})` : ''}</button>
            ${activeFilterCount ? '<button type="button" class="btn btn-sm" id="acc-clear-flt">پاک کردن فیلترها</button>' : ''}
          </div>
        </div>

        <!-- ۵ تب اصلی یکپارچه حسابداری (دسکتاپ) -->
        <div class="subtabs mt-2 acc-desk-tabs" role="tablist">
          ${allowedMainTabs.map(
            (t) => `<button type="button" class="subtab-btn ${uiState.subTab === t.id ? 'active' : ''}" data-acc-tab="${esc(t.id)}" role="tab">${esc(t.label)}</button>`
          ).join('')}
        </div>
      </div>

      <!-- نوار هشدارهای جمع‌شونده (تک‌سطری با هدایت مستقیم به بخش مربوط) -->
      ${
        alerts.length
          ? `<details class="acc-alerts-bar no-print">
               <summary class="acc-alerts-head">
                 <span>⚠️ <strong>${faNumber(alerts.length)} هشدار مالی</strong> نیازمند بررسی</span>
                 <span class="acc-alerts-chev" aria-hidden="true">▾</span>
               </summary>
               <div class="acc-alerts-list">
                 ${alerts
                   .map((a) => {
                     const targetTab = detectAlertTargetTab(a.text);
                     return `<button type="button" class="acc-alert-row pill-${esc(a.level)}" data-alert-go="${esc(targetTab)}">
                       <span>⚠️ ${esc(a.text)}</span>
                       <span class="acc-alert-go" aria-hidden="true">←</span>
                     </button>`;
                   })
                   .join('')}
               </div>
             </details>`
          : ''
      }

      <!-- نوار تب‌های یکسان چسبان موبایل (فقط تب‌های مجاز) -->
      <nav class="acc-mob-tabs no-print" aria-label="زیربخش‌های حسابداری">
        ${allowedMainTabs.map(
          (t) => `<button type="button" class="acc-mtab ${uiState.subTab === t.id ? 'active' : ''}" data-acc-mob-tab="${esc(t.id)}">
            <span>${t.icon} ${esc(t.mobLabel)}</span>
          </button>`
        ).join('')}
      </nav>

      ${
        activeInnerTabs
          ? `<div class="acc-sub-segment no-print" role="tablist" aria-label="بخش‌های داخلی">
               ${activeInnerTabs
                 .map(
                   (it) => `<button type="button" class="acc-seg-btn ${activeInnerKey === it.id ? 'active' : ''}" data-acc-inner-tab="${esc(it.id)}" role="tab">${esc(it.label)}</button>`
                 )
                 .join('')}
             </div>`
          : ''
      }

      <!-- بدنه تب فعال -->
      <div id="acc-tab-body" class="view-container"></div>
    </div>
  `;

  // رویدادهای نوار بالا و فیلترها
  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'accounting') ctx.navigate(target);
    });
  });
  root.querySelector('#acc-mask-btn')?.addEventListener('click', () => {
    uiState.masked = !uiState.masked;
    renderAccountingView(root, ctx);
  });
  root.querySelector('#acc-undo-btn')?.addEventListener('click', () => {
    try {
      const undone = accRepo.undoLast(actor);
      if (undone) showToast(`عملیات «${undone}» لغو شد.`, 'ok');
    } catch (err) {
      showToast(err?.message || 'امکان لغو این عملیات وجود ندارد.', 'bad');
    }
  });
  root.querySelector('#acc-lock-now-btn')?.addEventListener('click', () => {
    uiState.locked = true;
    renderAccountingView(root, ctx);
  });
  root.querySelector('#acc-pdf-report-btn')?.addEventListener('click', () => {
    import('./accountingPdfReport.js')
      .then((m) => m.openAccountingPdfReportDialog(ctx))
      .catch(() => showToast('بارگذاری گزارش PDF ناموفق بود.', 'bad'));
  });
  root.querySelector('#acc-print-btn')?.addEventListener('click', () => window.print());

  const shiftMonth = (delta) => {
    uiState.month = Dates.shiftYM(uiState.month, delta);
    uiState.startDate = '';
    uiState.endDate = '';
    uiState.ordersPageSize = ACC_PAGE_STEP;
    uiState.expensesLimit = ACC_PAGE_STEP;
    renderAccountingView(root, ctx);
  };
  root.querySelector('#acc-prev-m')?.addEventListener('click', () => shiftMonth(-1));
  root.querySelector('#acc-next-m')?.addEventListener('click', () => shiftMonth(1));
  root.querySelector('#acc-mob-prev-m')?.addEventListener('click', () => shiftMonth(-1));
  root.querySelector('#acc-mob-next-m')?.addEventListener('click', () => shiftMonth(1));
  root.querySelector('#acc-mob-month-pick')?.addEventListener('click', openFilterSheet);
  root.querySelector('#acc-mob-filter-btn')?.addEventListener('click', openFilterSheet);
  root.querySelector('#acc-desk-filter-btn')?.addEventListener('click', openFilterSheet);
  root.querySelector('#acc-mob-more-menu')?.addEventListener('click', openOverflowSheet);

  root.querySelector('#acc-month-inp')?.addEventListener('change', (ev) => {
    const mVal = String(ev.target?.value || '').trim();
    if (Dates.ymToInt(mVal) !== null) {
      uiState.month = mVal;
      uiState.startDate = '';
      uiState.endDate = '';
      uiState.ordersPageSize = ACC_PAGE_STEP;
      uiState.expensesLimit = ACC_PAGE_STEP;
      renderAccountingView(root, ctx);
    } else if (mVal) {
      showToast('فرمت ماه باید به شکل YYYY/MM باشد (مثلاً 1405/09).', 'warn');
    }
  });
  root.querySelector('#acc-clear-flt')?.addEventListener('click', () => {
    uiState.startDate = '';
    uiState.endDate = '';
    uiState.seller = '';
    uiState.category = '';
    uiState.supplier = '';
    uiState.payMethod = '';
    uiState.ordersPageSize = ACC_PAGE_STEP;
    uiState.expensesLimit = ACC_PAGE_STEP;
    renderAccountingView(root, ctx);
  });

  bindViewToggleEvents(root, 'accounting', () => renderAccountingView(root, ctx));

  root.querySelectorAll('[data-acc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setAccountingSubTab(btn.dataset.accTab);
      renderAccountingView(root, ctx);
    });
  });
  root.querySelectorAll('[data-acc-mob-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setAccountingSubTab(btn.dataset.accMobTab);
      renderAccountingView(root, ctx);
    });
  });
  root.querySelectorAll('[data-acc-inner-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const innerId = btn.dataset.accInnerTab;
      if (innerId) {
        setAccountingSubTab(uiState.subTab, innerId);
        renderAccountingView(root, ctx);
      }
    });
  });
  root.querySelectorAll('[data-alert-go]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tgt = btn.dataset.alertGo;
      const bar = btn.closest('details.acc-alerts-bar');
      if (bar) bar.open = false;
      if (tgt) {
        setAccountingSubTab(tgt);
        renderAccountingView(root, ctx);
      }
    });
  });

  const bodyEl = root.querySelector('#acc-tab-body');
  const shared = {
    ctx,
    root,
    state,
    summary,
    accData,
    omMap,
    cxMap,
    role,
    actor,
    masked,
    insights,
    alerts,
    isClosed,
    viewMode,
    receivables,
    ltvList,
    supplierLedgers,
    accountBalances,
    returnReasons,
    ledgerData,
    summaryExtras,
    profitBreakdown,
    reportsGroups,
    monthly12,
    prevSummary,
    yoySummary,
  };

  if (uiState.subTab === 'summary') renderSummaryTab(bodyEl, shared);
  else if (uiState.subTab === 'sales') {
    if (uiState.salesTab === 'receivables') return renderLazyAccountingTab('receivables', bodyEl, shared);
    else renderOrdersTab(bodyEl, shared);
  } else if (uiState.subTab === 'suppliers') return renderLazyAccountingTab('suppliers', bodyEl, shared);
  else if (uiState.subTab === 'money') {
    if (uiState.moneyTab === 'expenses') renderExpensesTab(bodyEl, shared);
    else if (uiState.moneyTab === 'payroll') return renderLazyAccountingTab('payroll', bodyEl, shared);
    else if (uiState.moneyTab === 'commitments') return renderLazyAccountingTab('commitments', bodyEl, shared);
    else return renderLazyAccountingTab('bankCheque', bodyEl, shared);
  } else if (uiState.subTab === 'more') {
    if (uiState.moreTab === 'ledger') return renderLazyAccountingTab('ledger', bodyEl, shared);
    else if (uiState.moreTab === 'audit') renderAccountingAuditPanel(bodyEl, shared);
    else if (uiState.moreTab === 'settings') renderSettingsTab(bodyEl, shared);
    else return renderLazyAccountingTab('reportsAudit', bodyEl, shared);
  }
}

/* ============================================================================
 * زیرتب ۱: خلاصه و داشبورد سود و زیان + نمودار SVG + قفل دوره
 * ============================================================================ */

function renderSummaryTab(container, shared) {
  const { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed } = shared;
  const prevYm = Dates.shiftYM(uiState.month, -1);
  const yoyYm = Dates.shiftYM(uiState.month, -12);
  const prevSummary =
    shared.prevSummary ||
    Calc.calculatePeriodSummary({ orders: state.orders, accData, omMap, cxMap, filters: { month: prevYm } });
  const yoySummary =
    shared.yoySummary ||
    Calc.calculatePeriodSummary({ orders: state.orders, accData, omMap, cxMap, filters: { month: yoyYm } });
  const monthly12 =
    shared.monthly12 ||
    Calc.calculateMonthlyNetProfit(state.orders, accData, omMap, cxMap, {
      anchorYm: uiState.month,
      monthsCount: 12,
      deductCommission: uiState.deductCommission,
    });
  const curMonthly = monthly12.currentMonth || {
    netProfit: summary.finalProfit,
    sellerCommission: 0,
    avgProfitConfirmed: 0,
    confirmedCount: 0,
    missingBuyCount: summary.missingBuyCount,
  };
  const breakdown = shared.profitBreakdown
    || shared.summaryExtras?.breakdowns?.get(uiState.breakdownDim)
    || Calc.buildProfitBreakdown(summary.rows, uiState.breakdownDim);
  const sortedBreakdown = [...breakdown.items].sort((a, b) => {
    const col = uiState.breakdownSortCol;
    const mul = uiState.breakdownSortDir === 'asc' ? 1 : -1;
    if (col === 'label') return a.label.localeCompare(b.label, 'fa') * mul;
    return ((a[col] || 0) - (b[col] || 0)) * mul;
  });
  const paySplit = shared.summaryExtras?.paySplit || Calc.buildPaymentMethodSplit(summary.rows);

  const canClose = hasPermission(role, 'acc.close');
  const canUnlock = hasPermission(role, 'acc.unlock');

  const deltaLabel = (cur, prev) => {
    if (!prev) return '—';
    const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
    return `${pct >= 0 ? '+' : ''}${faNumber(pct)}٪`;
  };
  const sortArrow = (col) =>
    uiState.breakdownSortCol === col ? (uiState.breakdownSortDir === 'asc' ? ' ▲' : ' ▼') : '';

  const periodSellerComm =
    shared.summaryExtras?.totalSellerComm ??
    Calc.calculateSellerCommissions(summary.rows, accData.settings).reduce(
      (acc, c) => acc + c.commission,
      0
    );
  const displayFinalProfit = uiState.deductCommission
    ? summary.finalProfit - periodSellerComm
    : summary.finalProfit;
  const canApproveDelegations = Boolean(role?.isAdmin || role?.role === 'admin' || hasPermission(role, 'acc.edit'));
  const pendingDelegations = canApproveDelegations ? accRepo.listPendingDelegatedApprovals() : { pendingSubmissions: [], pendingAccessApprovals: [] };
  const pendingSubCount = pendingDelegations.pendingSubmissions.length;
  const pendingAccCount = pendingDelegations.pendingAccessApprovals.length;

  const supLedgers = shared.supplierLedgers || [];
  const totalSupplierDebt = supLedgers.reduce((s, x) => s + Math.max(0, x.dueBalance ?? x.balance ?? 0), 0);
  const totalSupplierCredit = supLedgers.reduce((s, x) => s + Math.max(0, -(x.dueBalance ?? x.balance ?? 0)), 0);
  const debtSuppliersCount = supLedgers.filter((x) => (x.dueBalance ?? x.balance ?? 0) > 0).length;

  const platformPending = Number(shared.receivables?.totalPending || 0);
  const openDeposits = Number(summary.openDepositsTotal || 0);
  const moneyInTransit = platformPending + openDeposits;

  const todayIso = toJalaliISO();
  const soonIso = Dates.addDays ? Dates.addDays(todayIso, 3) : todayIso;
  const dueCheques = (accData.cheques || []).filter(
    (c) => c && !c.deletedAt && c.status !== 'cleared' && c.status !== 'bounced' && c.due && String(c.due) <= soonIso
  );

  const canMiss = hasPermission(role, 'acc.miss');
  const todayTaskItems = [];
  if (summary.missingBuyCount > 0) {
    todayTaskItems.push({
      tone: 'is-warn',
      icon: '⚠️',
      title: `${faNumber(summary.missingBuyCount)} سفارش بدون قیمت خرید`,
      sub: 'برای محاسبه سود واقعی باید قیمت خرید ثبت شود.',
      btnHtml: canMiss
        ? '<button type="button" class="btn btn-xs btn-gold" id="acc-sum-quick-buy">⚡ تکمیل سریع</button>'
        : '<button type="button" class="btn btn-xs" data-acc-go-target="sales:orders">مشاهده سفارش‌ها</button>',
    });
  }
  if (dueCheques.length > 0) {
    todayTaskItems.push({
      tone: 'is-bad',
      icon: '💳',
      title: `${faNumber(dueCheques.length)} چک نزدیک به سررسید یا سررسیدشده`,
      sub: `نیاز به بررسی تا ${esc(soonIso)}`,
      btnHtml: '<button type="button" class="btn btn-xs" data-acc-go-target="money:bank">بررسی چک‌ها</button>',
    });
  }
  if (totalSupplierDebt > 0) {
    todayTaskItems.push({
      tone: 'is-warn',
      icon: '🏭',
      title: `بدهی قابل تسویه به ${faNumber(debtSuppliersCount)} تأمین‌کننده`,
      sub: `جمع: ${esc(fmtShort(totalSupplierDebt, masked))}`,
      btnHtml: '<button type="button" class="btn btn-xs btn-primary" data-acc-go-target="suppliers">مدیریت پرداخت</button>',
    });
  }
  if (moneyInTransit > 0) {
    todayTaskItems.push({
      tone: 'is-info',
      icon: '💸',
      title: 'وصول مطالبات پلتفرم‌ها و مانده بیعانه‌ها',
      sub: `${esc(fmtShort(moneyInTransit, masked))} پولِ در راه`,
      btnHtml: '<button type="button" class="btn btn-xs" data-acc-go-target="sales:receivables">پیگیری مطالبات</button>',
    });
  }
  const payrollStaffCount = (accData.payroll?.staff || []).filter((s) => s?.status === 'active').length;
  const openPayrollSlips = (accData.payroll?.payslips || []).filter((s) => s && s.status !== 'paid');
  if (hasPermission(role, 'payroll.view') && (openPayrollSlips.length > 0 || payrollStaffCount > 0)) {
    const dueSlipSum = openPayrollSlips.reduce((s, x) => s + Math.max(0, (Number(x.netPay) || 0) - (Number(x.paidAmount) || 0)), 0);
    todayTaskItems.push({
      tone: openPayrollSlips.length > 0 ? 'is-warn' : 'is-info',
      icon: '👥',
      title: openPayrollSlips.length > 0 ? `${faNumber(openPayrollSlips.length)} فیش حقوقی در انتظار تسویه` : `${faNumber(payrollStaffCount)} پرسنل فعال حقوق`,
      sub: dueSlipSum > 0 ? `مانده: ${esc(fmtShort(dueSlipSum, masked))}` : 'مدیریت سررسید و صدور فیش ماهانه',
      btnHtml: '<button type="button" class="btn btn-xs" data-acc-go-target="money:payroll">حقوق پرسنل</button>',
    });
  }
  const todayTotalCount = pendingSubCount + pendingAccCount + todayTaskItems.length;

  container.innerHTML = `
    <!-- سربرگ چاپ A4 -->
    <div class="print-only-header">
      <h1>گزارش سود و زیان «امپراطور چرم»</h1>
      <p>بازه گزارش: ${esc(summary.startIso)} تا ${esc(summary.endIso)} · تاریخ چاپ: ${esc(toJalaliISO())}</p>
    </div>

    <div class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card hero-kpi acc-kpi-tap" data-kpi-full="${esc(fmt(summary.netSales, masked))}" data-kpi-short="${esc(fmtShort(summary.netSales, masked))}" data-kpi-label="فروش خالص">
        <span class="kpi-label">فروش خالص</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(summary.netSales, masked))}</strong>
        <span class="kpi-sub">${faNumber(summary.orderCount)} سفارش · لمس برای رقم کامل</span>
      </button>
      <button type="button" class="kpi-card ${displayFinalProfit >= 0 ? 'ok-bar' : 'bad-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(displayFinalProfit, masked, summary.estimatedCount > 0))}" data-kpi-short="${esc(fmtShort(displayFinalProfit, masked, summary.estimatedCount > 0))}" data-kpi-label="سود خالص">
        <span class="kpi-label">سود خالص</span>
        <strong class="kpi-value toman-amt ${displayFinalProfit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(displayFinalProfit, masked, summary.estimatedCount > 0))}</strong>
        <span class="kpi-sub">حاشیه: <strong>${Money.formatPctFromBp(summary.marginBp)}</strong></span>
      </button>
      <button type="button" class="kpi-card ${totalSupplierDebt > 0 ? 'bad-bar' : 'ok-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(totalSupplierDebt, masked))}" data-kpi-short="${esc(fmtShort(totalSupplierDebt, masked))}" data-kpi-label="بدهی به تأمین‌کننده‌ها">
        <span class="kpi-label">بدهی به تأمین‌کننده‌ها</span>
        <strong class="kpi-value toman-amt ${totalSupplierDebt > 0 ? 'bad-text' : 'ok-text'}">${esc(fmtShort(totalSupplierDebt, masked))}</strong>
        <span class="kpi-sub">${
          totalSupplierCredit > 0
            ? `طلب ما: ${esc(fmtShort(totalSupplierCredit, masked))}`
            : debtSuppliersCount > 0
              ? `${faNumber(debtSuppliersCount)} تأمین‌کننده`
              : 'تسویه کامل ✓'
        }</span>
      </button>
      <button type="button" class="kpi-card ${moneyInTransit > 0 ? 'warn-bar' : 'ok-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(moneyInTransit, masked))}" data-kpi-short="${esc(fmtShort(moneyInTransit, masked))}" data-kpi-label="پولِ در راه (مطالبات و بیعانه)">
        <span class="kpi-label">پولِ در راه</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(moneyInTransit, masked))}</strong>
        <span class="kpi-sub">پلتفرم: ${esc(fmtShort(platformPending, masked))} · بیعانه: ${esc(fmtShort(openDeposits, masked))}</span>
      </button>
    </div>

    <div class="panel pad-sm no-print">
      <div class="toolbar justify-between">
        <span class="small muted">سود سفارش‌ها: <strong class="toman-amt">${esc(fmtShort(summary.ordersProfit, masked, summary.estimatedCount > 0))}</strong> · هزینه‌ها: <strong class="toman-amt">${esc(fmtShort(summary.expensesTotal + summary.customerCostsTotal, masked))}</strong> · میانگین قطعی: <strong class="toman-amt">${esc(fmtShort(curMonthly.avgProfitConfirmed, masked))}</strong></span>
        <label class="small toolbar">
          <input type="checkbox" id="sum-deduct-comm" ${uiState.deductCommission ? 'checked' : ''} />
          کسر پورسانت (<span class="toman-amt">${esc(fmtShort(periodSellerComm, masked))}</span>)
        </label>
      </div>
    </div>

    <div class="panel pad-sm no-print stack gap-xs" id="acc-today-tasks-panel">
      <div class="toolbar justify-between">
        <strong>📋 کارهای امروز (${faNumber(todayTotalCount)})</strong>
        ${pendingSubCount + pendingAccCount > 0 ? `<span class="pill pill-warn">${faNumber(pendingSubCount)} رسید · ${faNumber(pendingAccCount)} درخواست دسترسی</span>` : ''}
      </div>
      ${
        pendingSubCount > 0 || pendingAccCount > 0
          ? `<div class="stack gap-xs" id="acc-delegation-approvals-panel">
               ${pendingDelegations.pendingAccessApprovals
                 .map(
                   (d) => `<div class="toolbar justify-between small rem-due-card is-warn">
                     <div class="min-w-0">
                       <strong>🔑 درخواست دسترسی موقت: ${esc(d.title || d.scope?.refId)}</strong>
                       <div class="muted">همکار: ${esc(d.assigneeName || d.assigneeId)} · پیشنهاد از: ${esc(d.grantedBy)}</div>
                     </div>
                     <div class="toolbar gap-xs">
                       <button type="button" class="btn btn-xs btn-primary" data-acc-del-activate="${esc(d.id)}">✓ تأیید دسترسی</button>
                       <button type="button" class="btn btn-xs btn-danger" data-acc-del-revoke="${esc(d.id)}">✕ رد</button>
                     </div>
                   </div>`
                 )
                 .join('')}
               ${pendingDelegations.pendingSubmissions
                 .map((d) => {
                   const sub = d.pendingSubmission;
                   return `<div class="toolbar justify-between small rem-due-card is-info">
                     <div class="min-w-0">
                       <strong>🧾 نتیجه ثبت‌شده: ${esc(d.title || d.scope?.refId)}</strong>
                       <div class="muted">
                         همکار: ${esc(sub.submittedBy)}
                         ${sub.amount > 0 ? ` · مبلغ: <strong>${esc(fmt(sub.amount, masked))}</strong>` : ''}
                         ${sub.note ? ` · ${esc(sub.note)}` : ''}
                       </div>
                     </div>
                     <div class="toolbar gap-xs">
                       <button type="button" class="btn btn-xs btn-primary" data-acc-del-review="${esc(d.id)}">🧾 بررسی و تأیید حسابدار</button>
                     </div>
                   </div>`;
                 })
                 .join('')}
             </div>`
          : ''
      }
      ${
        todayTaskItems.length
          ? todayTaskItems
              .map(
                (t) => `<div class="toolbar justify-between small rem-due-card ${esc(t.tone)} acc-today-task-row">
                  <div class="min-w-0">
                    <strong>${t.icon} ${esc(t.title)}</strong>
                    <div class="muted">${esc(t.sub)}</div>
                  </div>
                  <div class="toolbar gap-xs">${t.btnHtml}</div>
                </div>`
              )
              .join('')
          : pendingSubCount === 0 && pendingAccCount === 0
            ? '<div class="small muted">✅ کار فوری مالی برای امروز باقی نمانده است.</div>'
            : ''
      }
    </div>

    <div class="tools-stack analytics-acc-stack">
      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📊</span>
            <span>شاخص‌های بیشتر و مقایسه ماهانه</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${deltaLabel(summary.netSales, prevSummary.netSales)} نسبت به ماه قبل</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="kpi-grid">
            <div class="kpi-card">
              <span class="kpi-label">کمیسیون درگاه و اقساط</span>
              <strong class="kpi-value toman-amt">${esc(fmt(summary.totalCommission, masked))}</strong>
              <span class="kpi-sub">مالیات و ارزش افزوده: <span class="toman-amt">${esc(fmt(summary.totalTax + summary.totalVat, masked))}</span></span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">بهای خرید + ارسال و بسته‌بندی</span>
              <strong class="kpi-value toman-amt">${esc(fmt(summary.totalBuy + summary.totalShipPack + summary.totalOtherOrderCosts, masked))}</strong>
              <span class="kpi-sub">خرید: <span class="toman-amt">${esc(fmt(summary.totalBuy, masked))}</span> · ارسال: <span class="toman-amt">${esc(fmt(summary.totalShipPack, masked))}</span></span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">نقطه سربه‌سر ماهانه</span>
              <strong class="kpi-value toman-amt">${esc(fmt(summary.breakEvenSales, masked))}</strong>
              <span class="kpi-sub">${summary.netSales >= summary.breakEvenSales ? '✅ از سربه‌سر عبور کرده‌اید' : '⏳ هنوز به سربه‌سر نرسیده'}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">پیش‌بینی پایان ماه</span>
              <strong class="kpi-value toman-amt">${esc(fmt(summary.forecastSales, masked, true))}</strong>
              <span class="kpi-sub">سود پیش‌بینی: <span class="toman-amt">${esc(fmt(summary.forecastProfit, masked, true))}</span></span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">مقایسه با ${esc(faMonth(prevYm))}</span>
              <strong class="kpi-value">${deltaLabel(summary.netSales, prevSummary.netSales)} فروش</strong>
              <span class="kpi-sub">سود: ${deltaLabel(summary.finalProfit, prevSummary.finalProfit)} · سال قبل: ${deltaLabel(summary.netSales, yoySummary.netSales)}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">کنسلی و بیعانه‌های باز</span>
              <strong class="kpi-value">${faNumber(summary.cancelledCount)} کنسل · ${faNumber(summary.openDepositsCount)} بیعانه</strong>
              <span class="kpi-sub">بیعانه باز: <span class="toman-amt">${esc(fmt(summary.openDepositsTotal, masked))}</span></span>
            </div>
          </div>
        </div>
      </details>

      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📈</span>
            <span>نمودار روند ۱۲ ماهه و روش پرداخت</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(paySplit.length)} روش پرداخت</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="two-col">
            <div>
              <h4 class="small muted mb-2">سود خالص ۱۲ ماه اخیر (شمسی)</h4>
              ${buildSvgTrendChart(monthly12.months, masked)}
            </div>
            <div>
              <h4 class="small muted mb-2">تفکیک فروش بر اساس روش پرداخت (کلیک = سفارش‌ها)</h4>
              ${
                paySplit.length
                  ? `<div class="stack">
                      ${paySplit
                        .map(
                          (ps) => `
                        <button type="button" class="order-card clickable-card toolbar justify-between" data-pay-split="${esc(ps.payKey)}">
                          <div>
                            <strong>${esc(ps.label)}</strong>
                            <div class="small muted">${faNumber(ps.ordersCount)} سفارش · سهم ${faNumber(ps.sharePct)}٪</div>
                          </div>
                          <div class="small">
                            <strong class="toman-amt">${esc(fmt(ps.sales, masked))}</strong>
                            <div class="toman-amt ${ps.profit >= 0 ? 'ok-text' : 'bad-text'}">سود: ${esc(fmt(ps.profit, masked))}</div>
                          </div>
                        </button>`
                        )
                        .join('')}
                    </div>`
                  : '<div class="empty-state">فروشی در این دوره ثبت نشده است.</div>'
              }
            </div>
          </div>
        </div>
      </details>

      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🧮</span>
            <span>سودآوری ۵ بُعدی (فروشنده، محصول، پرداخت...)</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(sortedBreakdown.length)} ردیف</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="toolbar justify-between mb-2">
            <div class="chip-bar">
              ${BREAKDOWN_DIMS.map(
                (d) => `<button type="button" class="chip ${uiState.breakdownDim === d.key ? 'active' : ''}" data-bd-dim="${esc(d.key)}">${esc(d.label)}</button>`
              ).join('')}
            </div>
            <select class="select acc-sort-sel" id="bd-sort-sel" aria-label="مرتب‌سازی سودآوری">
              <option value="profit" ${uiState.breakdownSortCol === 'profit' ? 'selected' : ''}>مرتب‌سازی: بیشترین سود</option>
              <option value="sales" ${uiState.breakdownSortCol === 'sales' ? 'selected' : ''}>مرتب‌سازی: بیشترین فروش</option>
              <option value="orders" ${uiState.breakdownSortCol === 'orders' ? 'selected' : ''}>مرتب‌سازی: تعداد سفارش</option>
              <option value="marginBp" ${uiState.breakdownSortCol === 'marginBp' ? 'selected' : ''}>مرتب‌سازی: حاشیه سود٪</option>
              <option value="label" ${uiState.breakdownSortCol === 'label' ? 'selected' : ''}>مرتب‌سازی: حروف الفبا</option>
            </select>
          </div>
          ${
            sortedBreakdown.length
              ? `<div class="acc-mob-cards">
                  ${sortedBreakdown
                    .map(
                      (row) => `<details class="acc-mcard">
                        <summary class="acc-mcard-top">
                          <div class="acc-mcard-head">
                            <strong>${esc(row.label)}</strong>
                            <span class="small muted">${faNumber(row.orders)} سفارش · حاشیه ${Money.formatPctFromBp(row.marginBp)}</span>
                          </div>
                          <div class="acc-mcard-amt ${row.profit >= 0 ? 'ok-text' : 'bad-text'} toman-amt">
                            <strong>${esc(fmtShort(row.profit, masked))}</strong>
                          </div>
                        </summary>
                        <div class="acc-mcard-body">
                          <div><span>فروش خالص</span><strong class="toman-amt">${esc(fmt(row.sales, masked))}</strong></div>
                          <div><span>بهای خرید</span><strong class="toman-amt">${esc(fmt(row.buy, masked))}</strong></div>
                          <div><span>سود دقیق</span><strong class="toman-amt ${row.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(row.profit, masked))}</strong></div>
                        </div>
                      </details>`
                    )
                    .join('')}
                  <div class="acc-mcard acc-mcard-total">
                    <div class="acc-mcard-top">
                      <div class="acc-mcard-head">
                        <strong>جمع کل</strong>
                        <span class="small muted">${faNumber(breakdown.totals.orders)} سفارش · ${Money.formatPctFromBp(breakdown.totals.marginBp)}</span>
                      </div>
                      <strong class="toman-amt ${breakdown.totals.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtShort(breakdown.totals.profit, masked))}</strong>
                    </div>
                  </div>
                </div>
                <div class="table-wrap acc-desk-table">
                  <table>
                    <thead>
                      <tr>
                        <th><button type="button" class="sort-th" data-bd-sort="label">عنوان${sortArrow('label')}</button></th>
                        <th><button type="button" class="sort-th" data-bd-sort="orders">سفارش${sortArrow('orders')}</button></th>
                        <th><button type="button" class="sort-th" data-bd-sort="sales">فروش خالص${sortArrow('sales')}</button></th>
                        <th><button type="button" class="sort-th" data-bd-sort="buy">بهای خرید${sortArrow('buy')}</button></th>
                        <th><button type="button" class="sort-th" data-bd-sort="profit">سود${sortArrow('profit')}</button></th>
                        <th><button type="button" class="sort-th" data-bd-sort="marginBp">حاشیه سود٪${sortArrow('marginBp')}</button></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${sortedBreakdown
                        .map(
                          (row) => `<tr>
                            <td><strong>${esc(row.label)}</strong></td>
                            <td>${faNumber(row.orders)}</td>
                            <td class="toman-amt">${esc(fmt(row.sales, masked))}</td>
                            <td class="toman-amt">${esc(fmt(row.buy, masked))}</td>
                            <td class="toman-amt ${row.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(row.profit, masked))}</strong></td>
                            <td>${Money.formatPctFromBp(row.marginBp)}</td>
                          </tr>`
                        )
                        .join('')}
                      <tr>
                        <td><strong>جمع کل</strong></td>
                        <td><strong>${faNumber(breakdown.totals.orders)}</strong></td>
                        <td class="toman-amt"><strong>${esc(fmt(breakdown.totals.sales, masked))}</strong></td>
                        <td class="toman-amt"><strong>${esc(fmt(breakdown.totals.buy, masked))}</strong></td>
                        <td class="toman-amt ${breakdown.totals.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(breakdown.totals.profit, masked))}</strong></td>
                        <td><strong>${Money.formatPctFromBp(breakdown.totals.marginBp)}</strong></td>
                      </tr>
                    </tbody>
                  </table>
                </div>`
              : '<div class="empty-state">سفارشی برای تحلیل سودآوری در این بازه وجود ندارد.</div>'
          }
        </div>
      </details>

      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🧠</span>
            <span>تحلیل کوتاه و قفل دوره</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${isClosed ? 'warn' : 'ok'}">${isClosed ? 'ماه بسته' : 'ماه باز'}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="toolbar no-print">
            ${
              !isClosed && canClose
                ? '<button type="button" class="btn btn-sm btn-danger" id="sum-close-period">🔒 بستن ماه</button>'
                : isClosed && canUnlock
                  ? '<button type="button" class="btn btn-sm btn-gold" id="sum-reopen-period">🔓 باز کردن ماه (با دلیل)</button>'
                  : ''
            }
          </div>
          ${
            insights.length
              ? `<ul class="stack small">${insights.map((t) => `<li class="card">${esc(t)}</li>`).join('')}</ul>`
              : '<p class="small muted">با ثبت سفارش‌ها و هزینه‌ها، تحلیل‌های هوشمند اینجا نمایش داده می‌شوند.</p>'
          }
        </div>
      </details>
    </div>
  `;

  container.querySelector('#acc-sum-quick-buy')?.addEventListener('click', () => {
    const missingRows = summary.rows.filter((r) => r.missingBuy);
    openBulkMissingBuyModal(ctx, missingRows, actor);
  });

  container.querySelectorAll('[data-acc-go-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setAccountingSubTab(btn.dataset.accGoTarget);
      if (shared.root) renderAccountingView(shared.root, ctx);
      else ctx.navigate('accounting');
    });
  });

  container.querySelectorAll('[data-acc-del-activate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.approveDelegation(btn.dataset.accDelActivate, { roleState: role, actor });
        showToast('دسترسی موقت واگذاری فعال شد.', 'ok');
      } catch (err) {
        showToast(err?.message || 'خطا در فعال‌سازی', 'bad');
      }
    });
  });

  container.querySelectorAll('[data-acc-del-revoke]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.revokeDelegation(btn.dataset.accDelRevoke, { roleState: role, actor, reason: 'رد درخواست دسترسی' });
        showToast('درخواست واگذاری رد شد.', 'info');
      } catch (err) {
        showToast(err?.message || 'خطا در لغو', 'bad');
      }
    });
  });

  container.querySelectorAll('[data-acc-del-review]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (accData.delegations || []).find((x) => x.id === btn.dataset.accDelReview);
      if (!target) return;
      import('./delegationModal.js')
        .then((m) =>
          m.openDelegationReviewModal({
            delegation: target,
            store: ctx.store,
          })
        )
        .catch(() => showToast('خطا در باز کردن پنجره بررسی.', 'bad'));
    });
  });

  container.querySelector('#sum-deduct-comm')?.addEventListener('change', (e) => {
    uiState.deductCommission = e.target.checked;
    const nextBundle = getCachedAccountingBundle({
      orders: state.orders,
      rev: state.rev,
      accData,
      omMap,
      cxMap,
      filters: {
        month: uiState.month,
        startDate: uiState.startDate,
        endDate: uiState.endDate,
        seller: uiState.seller,
        category: uiState.category,
        supplier: uiState.supplier,
        payMethod: uiState.payMethod,
      },
      anchorYm: uiState.month,
      deductCommission: uiState.deductCommission,
      includeMonthly: true,
      includeReceivables: false,
      includeLtv: false,
    });
    renderSummaryTab(container, { ...shared, monthly12: nextBundle.monthly12 });
  });

  container.querySelectorAll('[data-bd-dim]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.breakdownDim = btn.dataset.bdDim;
      const nextBundle = getCachedAccountingBundle({
        orders: state.orders,
        rev: state.rev,
        accData,
        omMap,
        cxMap,
        filters: {
          month: uiState.month,
          startDate: uiState.startDate,
          endDate: uiState.endDate,
          seller: uiState.seller,
          category: uiState.category,
          supplier: uiState.supplier,
          payMethod: uiState.payMethod,
        },
        includeSummaryExtras: true,
        breakdownDim: uiState.breakdownDim,
      });
      renderSummaryTab(container, {
        ...shared,
        summaryExtras: nextBundle.summaryExtras,
        profitBreakdown: nextBundle.profitBreakdown,
      });
    });
  });

  bindTappableKpis(container);

  container.querySelector('#bd-sort-sel')?.addEventListener('change', (ev) => {
    const col = ev.target.value;
    uiState.breakdownSortCol = col;
    uiState.breakdownSortDir = col === 'label' ? 'asc' : 'desc';
    renderSummaryTab(container, shared);
  });

  container.querySelectorAll('[data-bd-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = btn.dataset.bdSort;
      if (uiState.breakdownSortCol === col) {
        uiState.breakdownSortDir = uiState.breakdownSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        uiState.breakdownSortCol = col;
        uiState.breakdownSortDir = col === 'label' ? 'asc' : 'desc';
      }
      renderSummaryTab(container, shared);
    });
  });

  container.querySelectorAll('[data-pay-split]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = paySplit.find((g) => g.payKey === btn.dataset.paySplit);
      if (!group) return;
      openDialog({
        title: `سفارش‌های پرداخت «${group.label}» (${faNumber(group.ordersCount)} سفارش)`,
        bottomSheet: true,
        html: `
          <div class="stack scroll-y-lg">
            ${group.rows
              .map(
                (r) => `
              <article class="order-card">
                <div class="order-card-top">
                  <div>
                    <strong>#${faOrderCode(r.order.code, r.orderId)} · ${esc(r.order.customerName)}</strong>
                    <div class="small muted">${esc(r.order.product)} · ${esc(r.order.date)}</div>
                  </div>
                  <div class="small">
                    <strong class="toman-amt">${esc(fmt(r.netSales, masked))}</strong>
                    <div class="toman-amt ${r.profit >= 0 ? 'ok-text' : 'bad-text'}">سود: ${esc(fmt(r.profit, masked))}</div>
                  </div>
                </div>
              </article>`
              )
              .join('')}
          </div>
        `,
      });
    });
  });

  container.querySelector('#sum-close-period')?.addEventListener('click', () => {
    openInAppConfirm({
      title: `بستن دوره مالی ${displayJalali(uiState.month)}`,
      message: `با بستن ماه ${displayJalali(uiState.month)}، هیچ سفارش، هزینه یا سندی در این ماه قابل ویرایش یا حذف نخواهد بود مگر با مجوز سرپرست و ثبت دلیل.`,
      confirmLabel: '🔒 بستن قطعی ماه',
      danger: true,
      onConfirm() {
        accRepo.closePeriod(uiState.month, actor, role);
        showToast(`دوره مالی ${displayJalali(uiState.month)} با موفقیت بسته شد.`, 'ok');
      },
    });
  });

  container.querySelector('#sum-reopen-period')?.addEventListener('click', () => {
    openInAppConfirm({
      title: `باز کردن دوره بسته‌شده ${displayJalali(uiState.month)}`,
      message: 'بازگشایی ماه بسته‌شده در لاگ ممیزی ثبت دائمی می‌شود.',
      confirmLabel: '🔓 بازگشایی دوره',
      requireReason: true,
      onConfirm(reason) {
        accRepo.reopenPeriod(uiState.month, reason, actor, role);
        showToast(`دوره ${displayJalali(uiState.month)} با ثبت دلیل بازگشایی شد.`, 'ok');
      },
    });
  });
}

/* ============================================================================
 * زیرتب ۲: سفارش‌ها (ویرایش سریع + تکمیل گروهی قیمت خرید + صفحه‌بندی)
 * ============================================================================ */

function renderOrdersTab(container, { ctx, summary, role, actor, masked, viewMode = 'r' }) {
  const canEdit = hasPermission(role, 'acc.edit');
  const canMiss = hasPermission(role, 'acc.miss');
  const canCsv = hasPermission(role, 'acc.csv');
  const missingRows = summary.rows.filter((r) => r.missingBuy);
  const sortedRows = [...summary.rows].sort((a, b) => {
    if (uiState.ordersSort === 'sales_desc') return (b.netSales || b.gross || 0) - (a.netSales || a.gross || 0);
    if (uiState.ordersSort === 'profit_desc') return (b.profit || 0) - (a.profit || 0);
    if (uiState.ordersSort === 'profit_asc') return (a.profit || 0) - (b.profit || 0);
    if (uiState.ordersSort === 'missing_first') return Number(b.missingBuy) - Number(a.missingBuy);
    return String(b.order?.date || '').localeCompare(String(a.order?.date || ''));
  });
  const visibleRows = sortedRows.slice(0, uiState.ordersPageSize);
  const useCards = viewMode === 'c' || isMobileViewport();

  const renderAccOrderCard = (r) => {
    const pay = r.paymentStatus;
    const statusPill = r.cancelled
      ? '<span class="pill pill-bad">کنسل</span>'
      : r.depositOnly
        ? '<span class="pill pill-warn">فقط بیعانه</span>'
        : r.missingBuy
          ? '<span class="pill pill-warn">⚠ ناقص · ≈ تخمینی</span>'
          : '<span class="pill pill-ok">قطعی</span>';
    const tone = r.cancelled ? 'bad' : pay?.hasRemaining || r.missingBuy ? 'warn' : r.profit >= 0 ? 'ok' : 'bad';
    return renderEntityCard({
      tone,
      classes: canEdit ? 'clickable-card' : '',
      attrs: `data-of-id="${esc(r.orderId)}"`,
      codeHtml: `<span class="u-code-pill">#${faOrderCode(r.order.code, r.orderId)}</span>`,
      titleHtml: esc(r.order.customerName),
      statusHtml: statusPill,
      metaItems: [
        `<span>📅 ${esc(r.order.date)}</span>`,
        `<span>💳 ${esc(PAY_LABEL[r.payKey] || r.payKey)}</span>`,
      ],
      highlightHtml: `<span>👞 ${esc(r.order.product)}</span>`,
      financeHtml: `
        <div class="pay-inline-grid small">
          <span>فروش خالص: <strong class="toman-amt">${esc(fmt(r.netSales || r.gross, masked))}</strong></span>
          <span>خرید + ارسال: <strong class="toman-amt">${esc(fmt(r.totalCosts, masked, r.isEstimated))}</strong></span>
          <span>سود: <strong class="toman-amt ${r.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(r.profit, masked, r.isEstimated))}</strong></span>
        </div>
        ${pay ? `<div class="toolbar gap-xs mt-1">${renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: true })}</div>` : ''}
      `,
    });
  };

  const renderAccOrderRow = (r) => {
    const pay = r.paymentStatus;
    const statusPill = r.cancelled
      ? '<span class="pill pill-bad">کنسل</span>'
      : r.depositOnly
        ? '<span class="pill pill-warn">فقط بیعانه</span>'
        : r.missingBuy
          ? '<span class="pill pill-warn">⚠ ناقص · ≈ تخمینی</span>'
          : '<span class="pill pill-ok">قطعی</span>';
    return `<tr class="${canEdit ? 'acc-clickable-row' : ''}" data-of-id="${esc(r.orderId)}">
      <td><strong>#${faOrderCode(r.order.code, r.orderId)}</strong><div class="small muted">${esc(r.order.date)}</div></td>
      <td>
        <strong>${esc(r.order.customerName)}</strong>
        <div class="small muted">${esc(r.order.product)}</div>
      </td>
      <td class="col-hide-sm small">${esc(PAY_LABEL[r.payKey] || r.payKey)}</td>
      <td class="toman-amt">
        <strong>${esc(fmt(r.netSales || r.gross, masked))}</strong>
        ${pay?.hasRemaining ? `<div class="small bad-text">مانده: ${esc(fmt(pay.remaining, masked))}</div>` : ''}
      </td>
      <td class="col-hide-sm toman-amt">${esc(fmt(r.totalCosts, masked, r.isEstimated))}</td>
      <td class="col-hide-sm small muted toman-amt">${esc(fmt(r.commission + r.tax + r.vat, masked))}</td>
      <td class="toman-amt ${r.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(r.profit, masked, r.isEstimated))}</strong></td>
      <td>${statusPill}</td>
    </tr>`;
  };

  container.innerHTML = `
    ${
      missingRows.length > 0
        ? `<div class="panel alert-warn-panel no-print">
             <div class="toolbar justify-between">
               <div>
                 <strong>⚠️ ${faNumber(missingRows.length)} سفارش بدون قیمت خرید در این دوره</strong>
                 <div class="small muted">این سفارش‌ها از میانگین سود قطعی کنار گذاشته می‌شوند و با برآورد تقریبی نمایش داده شده‌اند.</div>
               </div>
               ${canMiss ? '<button type="button" class="btn btn-gold btn-sm" id="ord-warn-bulk-miss">⚡ ورود سریع قیمت خرید</button>' : ''}
             </div>
           </div>`
        : ''
    }
    <div class="panel">
      <div class="panel-header">
        <h3>🧾 سفارش‌های دوره (${faNumber(summary.rows.length)} · ${faNumber(missingRows.length)} ناقص)</h3>
        <div class="toolbar no-print">
          <select class="select acc-sort-sel" id="acc-ord-sort" aria-label="مرتب‌سازی سفارش‌ها">
            <option value="date_desc" ${uiState.ordersSort === 'date_desc' ? 'selected' : ''}>جدیدترین</option>
            <option value="sales_desc" ${uiState.ordersSort === 'sales_desc' ? 'selected' : ''}>بیشترین فروش</option>
            <option value="profit_desc" ${uiState.ordersSort === 'profit_desc' ? 'selected' : ''}>بیشترین سود</option>
            <option value="profit_asc" ${uiState.ordersSort === 'profit_asc' ? 'selected' : ''}>کمترین سود</option>
            <option value="missing_first" ${uiState.ordersSort === 'missing_first' ? 'selected' : ''}>ابتدا بدون قیمت خرید</option>
          </select>
          ${canMiss && missingRows.length ? `<button type="button" class="btn btn-gold btn-sm" id="ord-bulk-miss">⚡ قیمت خرید (${faNumber(missingRows.length)})</button>` : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="ord-csv-btn">⬇️ CSV</button>' : ''}
        </div>
      </div>

      ${
        visibleRows.length
          ? useCards
            ? `<div class="u-card-grid" id="acc-ord-list">${visibleRows.map(renderAccOrderCard).join('')}</div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>سفارش</th><th>مشتری / محصول</th><th class="col-hide-sm">پرداخت</th>
                      <th>فروش / تسویه</th><th class="col-hide-sm">خرید + ارسال</th><th class="col-hide-sm">کمیسیون / مالیات</th><th>سود سفارش</th><th>وضعیت</th>
                    </tr>
                  </thead>
                  <tbody id="acc-ord-list">${visibleRows.map(renderAccOrderRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">سفارشی در این دوره و فیلتر وجود ندارد.</div>'
      }

      ${renderLoadMoreFooter({
        buttonId: 'ord-load-more',
        shown: visibleRows.length,
        total: sortedRows.length,
        step: ACC_PAGE_STEP,
      })}
    </div>
  `;

  container.querySelector('#acc-ord-sort')?.addEventListener('change', (ev) => {
    uiState.ordersSort = ev.target.value;
    uiState.ordersPageSize = ACC_PAGE_STEP;
    renderOrdersTab(container, { ctx, summary, role, actor, masked, viewMode });
  });

  if (canEdit) {
    container.querySelector('#acc-ord-list')?.addEventListener('click', (ev) => {
      const tr = ev.target.closest('[data-of-id]');
      if (tr) openOrderFinancialModal(ctx, tr.dataset.ofId);
    });
  }

  container.querySelector('#ord-bulk-miss')?.addEventListener('click', () => {
    openBulkMissingBuyModal(ctx, missingRows, actor);
  });
  container.querySelector('#ord-warn-bulk-miss')?.addEventListener('click', () => {
    openBulkMissingBuyModal(ctx, missingRows, actor);
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#ord-load-more',
    items: sortedRows,
    initialShown: visibleRows.length,
    step: ACC_PAGE_STEP,
    onLimitChange: (n) => {
      uiState.ordersPageSize = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#acc-ord-list');
      if (!listEl) return;
      listEl.insertAdjacentHTML(
        'beforeend',
        slice.map(useCards ? renderAccOrderCard : renderAccOrderRow).join('')
      );
    },
  });

  container.querySelector('#ord-csv-btn')?.addEventListener('click', () => {
    const headers = ['کد سفارش', 'تاریخ', 'مشتری', 'محصول', 'فروشنده', 'پرداخت', 'فروش خالص', 'مرجوعی', 'کمیسیون', 'بهای خرید', 'ارسال و بسته', 'مالیات', 'سود سفارش', 'تخمینی'];
    const rows = summary.rows.map((r) => [
      r.order.code || r.orderId, r.order.date, r.order.customerName, r.order.product,
      r.order.seller || '', PAY_LABEL[r.payKey] || r.payKey,
      r.netSales, r.returnAmount, r.commission, r.buy, r.ship + r.pack, r.tax + r.vat, r.profit,
      r.isEstimated ? 'تخمینی' : 'قطعی',
    ]);
    downloadBlob(`emperor-acc-orders-${summary.month.replace('/', '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * زیرتب ۳: هزینه‌های متفرقه + بودجه دسته‌ها + تکرار و استثنا + سطل بازیافت
 * ============================================================================ */

function renderExpensesTab(container, { summary, accData, role, actor, masked, viewMode = 'r' }) {
  const canView = hasPermission(role, 'acc.exp');
  const canAdd = hasPermission(role, 'acc.add');
  const canCsv = hasPermission(role, 'acc.csv');
  if (!canView) {
    container.innerHTML = '<div class="panel"><div class="empty-state">دسترسی مشاهده هزینه‌ها (acc.exp) فعال نیست.</div></div>';
    return;
  }

  const budgets = accData.settings.categoryBudgets || {};
  const deletedList = (accData.expenses || []).filter((e) => e.deletedAt);
  const accounts = accData.accounts || [];
  const sortedExpenses = [...summary.expenseItems].sort((a, b) => {
    if (uiState.expensesSort === 'amt_desc') return (b.effectiveAmount || 0) - (a.effectiveAmount || 0);
    if (uiState.expensesSort === 'amt_asc') return (a.effectiveAmount || 0) - (b.effectiveAmount || 0);
    return String(b.effectiveDate || '').localeCompare(String(a.effectiveDate || ''));
  });
  const visibleExpenses = sortedExpenses.slice(0, uiState.expensesLimit);
  const useCards = viewMode === 'c' || isMobileViewport();

  const renderExpenseCard = (e) => {
    const cat = EXP_MAP[e.type] || { label: e.type, icon: '🧾' };
    const recLbl = e.recur?.every === 'monthly' ? 'ماهانه' : e.recur?.every === 'quarterly' ? 'فصلی' : e.recur?.every === 'yearly' ? 'سالانه' : 'یک‌بار';
    return renderEntityCard({
      tone: e.recur?.every && e.recur.every !== 'none' ? 'gold' : 'warn',
      titleHtml: `${esc(cat.icon)} ${esc(e.title || e.note || cat.label)}`,
      statusHtml: `<span class="pill ${e.recur?.every && e.recur.every !== 'none' ? 'pill-gold' : 'pill-info'}">${esc(recLbl)}</span>`,
      metaItems: [
        `<span>📅 ${esc(e.effectiveDate)}</span>`,
        `<span>${esc(cat.label)}</span>`,
        e.customerPhone ? `<span>👤 ${esc(e.customerPhone)}</span>` : '',
        e.prorated ? `<span class="pill pill-info">به‌نسبت ${faNumber(e.overlapDays)} روز</span>` : '',
      ],
      highlightHtml: e.title && e.note && e.title !== e.note ? `<span class="small">${esc(e.note)}</span>` : '',
      financeHtml: `<strong class="u-ord-amount toman-amt">${esc(fmt(e.effectiveAmount, masked))}</strong>`,
      actionsHtml: `
        <div class="toolbar gap-xs no-print">
          ${e.receiptImg ? `<button type="button" class="btn btn-sm" data-exp-img="${esc(e.id)}">🖼️ رسید</button>` : ''}
          ${canAdd && e.recur?.every && e.recur.every !== 'none' ? `<button type="button" class="btn btn-sm" data-exp-skip="${esc(e.id)}" data-exp-ym="${esc(e.effectiveYm)}">استثنای این ماه</button>` : ''}
          ${canAdd ? `<button type="button" class="btn btn-sm btn-danger" data-exp-del="${esc(e.id)}">حذف</button>` : ''}
        </div>
      `,
    });
  };

  const renderExpenseRow = (e) => {
    const cat = EXP_MAP[e.type] || { label: e.type, icon: '🧾' };
    const recLbl = e.recur?.every === 'monthly' ? 'ماهانه' : e.recur?.every === 'quarterly' ? 'فصلی' : e.recur?.every === 'yearly' ? 'سالانه' : 'یک‌بار';
    return `<tr>
      <td class="small">${esc(e.effectiveDate)}</td>
      <td>${esc(cat.icon)} ${esc(cat.label)}</td>
      <td>
        <strong>${esc(e.title || e.note)}</strong>
        ${e.title && e.note && e.title !== e.note ? `<div class="small muted">${esc(e.note)}</div>` : ''}
        ${e.customerPhone ? `<span class="pill pill-info">👤 ${esc(e.customerPhone)}</span>` : ''}
        ${e.orderId ? `<span class="pill pill-muted">🧾 ${esc(e.orderId)}</span>` : ''}
        ${e.prorated ? ` <span class="pill pill-info">به‌نسبت ${faNumber(e.overlapDays)} روز</span>` : ''}
      </td>
      <td class="col-hide-sm"><span class="pill ${e.recur?.every && e.recur.every !== 'none' ? 'pill-gold' : 'pill-info'}">${esc(recLbl)}</span></td>
      <td class="toman-amt"><strong>${esc(fmt(e.effectiveAmount, masked))}</strong></td>
      <td class="col-hide-sm">${e.receiptImg ? `<button type="button" class="btn btn-sm" data-exp-img="${esc(e.id)}">🖼️ رسید</button>` : '—'}</td>
      <td class="no-print">
        <div class="toolbar gap-xs">
          ${canAdd && e.recur?.every && e.recur.every !== 'none' ? `<button type="button" class="btn btn-sm" data-exp-skip="${esc(e.id)}" data-exp-ym="${esc(e.effectiveYm)}">استثنای این ماه</button>` : ''}
          ${canAdd ? `<button type="button" class="btn btn-sm btn-danger" data-exp-del="${esc(e.id)}">حذف</button>` : ''}
        </div>
      </td>
    </tr>`;
  };

  const budgetEntries = Object.entries(budgets).filter(([, lim]) => Number(lim) > 0);

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>💸 هزینه‌های دوره (${faNumber(summary.expenseItems.length)} · <span class="toman-amt">${esc(fmtShort(summary.expensesTotal, masked))}</span>)</h3>
        <div class="toolbar no-print">
          ${canAdd ? '<button type="button" class="btn btn-primary btn-sm" id="exp-add-btn">＋ ثبت هزینه</button>' : ''}
          <select class="select acc-sort-sel" id="acc-exp-sort" aria-label="مرتب‌سازی هزینه‌ها">
            <option value="date_desc" ${uiState.expensesSort === 'date_desc' ? 'selected' : ''}>جدیدترین</option>
            <option value="amt_desc" ${uiState.expensesSort === 'amt_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
            <option value="amt_asc" ${uiState.expensesSort === 'amt_asc' ? 'selected' : ''}>کمترین مبلغ</option>
          </select>
          <button type="button" class="btn btn-sm" id="exp-bin-btn">🗑️ بازیافت (${faNumber(deletedList.length)})</button>
          ${canCsv ? '<button type="button" class="btn btn-sm" id="exp-csv-btn">⬇️ CSV</button>' : ''}
        </div>
      </div>
      ${
        visibleExpenses.length
          ? useCards
            ? `<div class="u-card-grid" id="exp-list-body">${visibleExpenses.map(renderExpenseCard).join('')}</div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead><tr><th>تاریخ</th><th>دسته</th><th>شرح</th><th class="col-hide-sm">تکرار</th><th>مبلغ مؤثر</th><th class="col-hide-sm">رسید</th><th class="no-print">عملیات</th></tr></thead>
                  <tbody id="exp-list-body">${visibleExpenses.map(renderExpenseRow).join('')}</tbody>
                </table>
              </div>`
          : '<div class="empty-state">هزینه‌ای برای این دوره ثبت نشده است.</div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'exp-load-more',
        shown: visibleExpenses.length,
        total: sortedExpenses.length,
        step: ACC_PAGE_STEP,
      })}
    </div>

    ${
      uiState.showRecycleBin
        ? `<div class="panel">
            <div class="panel-header"><h3>🗑️ سطل بازیافت هزینه‌های حذف‌شده</h3></div>
            ${
              deletedList.length
                ? `<div class="acc-mob-cards">
                    ${deletedList
                      .map(
                        (e) => `<div class="acc-mcard">
                          <div class="acc-mcard-top">
                            <div class="acc-mcard-head">
                              <strong>${esc(EXP_MAP[e.type]?.label || e.type)}</strong>
                              <span class="small muted">📅 ${esc(e.date)}${e.note ? ` · ${esc(e.note)}` : ''}</span>
                            </div>
                            <strong class="toman-amt">${esc(fmtShort(e.amount, masked))}</strong>
                          </div>
                          <div class="toolbar justify-between mt-1">
                            <span class="small muted toman-amt">${esc(fmt(e.amount, masked))}</span>
                            <button type="button" class="btn btn-sm btn-primary" data-exp-restore="${esc(e.id)}">♻️ بازگردانی</button>
                          </div>
                        </div>`
                      )
                      .join('')}
                  </div>
                  <div class="table-wrap acc-desk-table">
                    <table class="u-list-table">
                      <thead><tr><th>تاریخ</th><th>دسته</th><th>توضیح</th><th>مبلغ</th><th>بازیابی</th></tr></thead>
                      <tbody>
                        ${deletedList
                          .map((e) => `<tr>
                            <td class="small">${esc(e.date)}</td>
                            <td>${esc(EXP_MAP[e.type]?.label || e.type)}</td>
                            <td>${esc(e.note)}</td>
                            <td class="toman-amt">${esc(fmt(e.amount, masked))}</td>
                            <td><button type="button" class="btn btn-sm btn-primary" data-exp-restore="${esc(e.id)}">♻️ بازگردانی</button></td>
                          </tr>`)
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
                : '<div class="empty-state">سطل بازیافت خالی است.</div>'
            }
          </div>`
        : ''
    }

    ${
      budgetEntries.length
        ? `<details class="tool-acc">
            <summary class="tool-acc-head">
              <span class="tool-acc-title">
                <span class="tool-acc-icon" aria-hidden="true">🎯</span>
                <span>بودجه ماهانه دسته‌های هزینه</span>
              </span>
              <span class="tool-acc-end">
                <span class="tool-status">${faNumber(budgetEntries.length)} دسته</span>
                <span class="tool-acc-chev" aria-hidden="true">▾</span>
              </span>
            </summary>
            <div class="tool-acc-body">
              <div class="kpi-grid acc-kpi-2x2">
                ${budgetEntries
                  .map(([catKey, lim]) => {
                    const spent = summary.expensesByCategory[catKey] || 0;
                    const pct = Math.min(100, Math.round((spent / lim) * 100));
                    const over = spent > lim;
                    const cat = EXP_MAP[catKey] || { label: catKey, icon: '🧾' };
                    return `<button type="button" class="kpi-card acc-kpi-tap ${over ? 'bad-bar' : ''}" data-kpi-full="${esc(fmt(spent, masked))}" data-kpi-short="${esc(fmtShort(spent, masked))}" data-kpi-label="هزینه ${esc(cat.label)}">
                      <span class="kpi-label">${esc(cat.icon)} ${esc(cat.label)}</span>
                      <strong class="kpi-value toman-amt ${over ? 'bad-text' : ''}">${esc(fmtShort(spent, masked))}</strong>
                      <span class="kpi-sub">بودجه: <span class="toman-amt">${esc(fmtShort(lim, masked))}</span> (${faNumber(Math.round((spent / lim) * 100))}٪)</span>
                      <progress class="budget-progress ${over ? 'over' : ''}" value="${pct}" max="100"></progress>
                    </button>`;
                  })
                  .join('')}
              </div>
            </div>
          </details>`
        : ''
    }
  `;

  bindTappableKpis(container);

  container.querySelector('#acc-exp-sort')?.addEventListener('change', (ev) => {
    uiState.expensesSort = ev.target.value;
    uiState.expensesLimit = ACC_PAGE_STEP;
    renderExpensesTab(container, { summary, accData, role, actor, masked, viewMode });
  });

  bindProgressiveList({
    root: container,
    buttonSelector: '#exp-load-more',
    items: sortedExpenses,
    initialShown: visibleExpenses.length,
    step: ACC_PAGE_STEP,
    onLimitChange: (n) => {
      uiState.expensesLimit = n;
    },
    onAppendSlice: (slice) => {
      const listEl = container.querySelector('#exp-list-body');
      if (!listEl) return;
      listEl.insertAdjacentHTML(
        'beforeend',
        slice.map(useCards ? renderExpenseCard : renderExpenseRow).join('')
      );
    },
  });

  container.querySelector('#exp-bin-btn')?.addEventListener('click', () => {
    uiState.showRecycleBin = !uiState.showRecycleBin;
    renderExpensesTab(container, { summary, accData, role, actor, masked, viewMode });
  });

  const onExpClick = (ev) => {
    const restoreBtn = ev.target.closest('[data-exp-restore]');
    if (restoreBtn) {
      try {
        accRepo.restoreExpense(restoreBtn.dataset.expRestore, actor);
        showToast('هزینه از سطل بازیافت بازگردانی شد.', 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
      return;
    }
    const skipBtn = ev.target.closest('[data-exp-skip]');
    if (skipBtn) {
      try {
        accRepo.skipExpenseMonth(skipBtn.dataset.expSkip, skipBtn.dataset.expYm, actor);
        showToast(`هزینه برای ماه ${displayJalali(skipBtn.dataset.expYm)} استثنا شد.`, 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
      return;
    }
    const delBtn = ev.target.closest('[data-exp-del]');
    if (delBtn) {
      openInAppConfirm({
        title: 'حذف نرم هزینه',
        message: 'این هزینه به سطل بازیافت منتقل می‌شود و هر زمان می‌توانید آن را بازگردانی کنید.',
        confirmLabel: 'انتقال به سطل بازیافت',
        danger: true,
        onConfirm() {
          accRepo.softDeleteExpense(delBtn.dataset.expDel, actor);
          showToast('هزینه به سطل بازیافت منتقل شد.', 'ok');
        },
      });
      return;
    }
    const imgBtn = ev.target.closest('[data-exp-img]');
    if (imgBtn) {
      const found = accData.expenses.find((x) => x.id === imgBtn.dataset.expImg);
      const check = Validator.validateReceiptDataUrl(found?.receiptImg);
      const safeReceipt = check.ok ? safeImageDataUrl(check.value) : '';
      if (!safeReceipt) return showToast('تصویر رسید معتبر نیست.', 'bad');
      openDialog({
        title: 'تصویر رسید هزینه',
        html: `<img src="${esc(safeReceipt)}" alt="تصویر رسید هزینه" class="lightbox-img" />`,
      });
    }
  };
  container.querySelectorAll(':scope > *').forEach((el) => el.addEventListener('click', onExpClick));

  container.querySelector('#exp-add-btn')?.addEventListener('click', () => {
    let receiptDataUrl = '';
    openDialog({
      title: 'ثبت هزینه متفرقه جدید',
      bottomSheet: true,
      html: `
        <form id="exp-new-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="ex-type">دسته‌بندی هزینه</label>
              <select class="select" id="ex-type">
                ${EXPENSE_CATEGORIES.map((c) => `<option value="${esc(c.key)}">${esc(c.icon)} ${esc(c.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label for="ex-amt">مبلغ (تومان) *</label><input class="input ltr" id="ex-amt" required /></div>
            <div class="field"><label for="ex-date">تاریخ شمسی *</label><input class="input ltr" id="ex-date" value="${esc(toJalaliISO())}" required / data-jalali-date></div>
            <div class="field">
              <label for="ex-acc">پرداخت از حساب</label>
              <select class="select" id="ex-acc">
                ${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="ex-recur">تکرار خودکار</label>
              <select class="select" id="ex-recur">
                <option value="none">یک‌بار (بدون تکرار)</option>
                <option value="monthly">ماهانه</option>
                <option value="quarterly">فصلی (هر ۳ ماه)</option>
                <option value="yearly">سالانه</option>
              </select>
            </div>
            <div class="field"><label for="ex-title">عنوان هزینه *</label><input class="input" id="ex-title" placeholder="مثلاً خرید جعبه کادویی / پیک مشتری" required /></div>
            <div class="field"><label for="ex-until">تاریخ پایان تکرار (اختیاری)</label><input class="input ltr" id="ex-until" placeholder="YYYY/MM/DD" /></div>
            <div class="field"><label for="ex-cust-phone">شماره موبایل مشتری مرتبط (اختیاری)</label><input class="input ltr" id="ex-cust-phone" placeholder="0912... (در پروفایل مشتری هم ثبت می‌شود)" /></div>
            <div class="field"><label for="ex-order-id">شناسه سفارش مرتبط (اختیاری)</label><input class="input ltr" id="ex-order-id" placeholder="مثلاً ord_1001" /></div>
          </div>
          <div class="field"><label for="ex-note">توضیح تکمیلی</label><input class="input" id="ex-note" /></div>
          <div class="field">
            <label for="ex-img">تصویر رسید (JPG/PNG/WebP · حداکثر ۱.۵ مگابایت)</label>
            <input type="file" id="ex-img" accept="image/jpeg,image/png,image/webp" />
            <div class="small muted" id="ex-img-status"></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره هزینه</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#ex-img')?.addEventListener('change', (ev) => {
          const file = ev.target.files?.[0];
          if (!file) return;
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            showToast('فقط فایل JPG، PNG یا WebP مجاز است.', 'bad');
            ev.target.value = '';
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            const check = Validator.validateReceiptDataUrl(String(reader.result || ''));
            if (!check.ok) {
              showToast(check.error, 'bad');
              receiptDataUrl = '';
            } else {
              receiptDataUrl = check.value;
              const st = body.querySelector('#ex-img-status');
              if (st) st.textContent = '✅ تصویر رسید با موفقیت بررسی و بارگذاری شد.';
            }
          };
          reader.readAsDataURL(file);
        });

        let expSubmitting = false;
        body.querySelector('#exp-new-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (expSubmitting) return;
          const titleVal = body.querySelector('#ex-title').value.trim();
          const noteVal = body.querySelector('#ex-note').value.trim();
          if (!titleVal) {
            showToast('عنوان هزینه الزامی است.', 'bad');
            return;
          }
          expSubmitting = true;
          try {
            accRepo.saveExpense({
              type: body.querySelector('#ex-type').value,
              title: titleVal,
              amount: body.querySelector('#ex-amt').value,
              date: body.querySelector('#ex-date').value,
              accountId: body.querySelector('#ex-acc').value,
              customerPhone: body.querySelector('#ex-cust-phone').value.trim(),
              orderId: body.querySelector('#ex-order-id').value.trim(),
              note: noteVal || titleVal,
              receiptImg: receiptDataUrl,
              recur: {
                every: body.querySelector('#ex-recur').value,
                until: body.querySelector('#ex-until').value.trim(),
              },
            }, { actor });
            showToast('هزینه ثبت شد.', 'ok');
            close();
          } catch (err) {
            expSubmitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#exp-csv-btn')?.addEventListener('click', () => {
    const headers = ['تاریخ مؤثر', 'دسته', 'شرح', 'تکرار', 'مبلغ مؤثر (تومان)', 'تناسب روزانه'];
    const rows = summary.expenseItems.map((e) => [
      e.effectiveDate, EXP_MAP[e.type]?.label || e.type, e.note, e.recur?.every || 'none', e.effectiveAmount, e.prorated ? 'بله' : 'خیر',
    ]);
    downloadBlob(`emperor-expenses-${summary.month.replace('/', '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * زیرتب ۹: تنظیمات حسابداری (حساب‌های پیش‌فرض + کارمزدهای بازه‌ای + نرخ‌ها + پشتیبان)
 * ============================================================================ */

let selectedFeePlatformKey = 'snap';

function renderSettingsTab(container, { ctx, state, accData, omMap, summary, role, actor, masked }) {
  const s = accData.settings;
  const canSet = hasPermission(role, 'acc.set');
  const canBackup = hasPermission(role, 'acc.backup');
  const activeAccounts = (accData.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  const activePlatforms = (accData.platformConfigs || []).filter((p) => p && !p.deletedAt);
  if (!activePlatforms.some((p) => p.key === selectedFeePlatformKey) && activePlatforms.length) {
    selectedFeePlatformKey = activePlatforms[0].key;
  }
  const activePlat = activePlatforms.find((p) => p.key === selectedFeePlatformKey) || activePlatforms[0] || null;
  const currentSchedule = Array.isArray(activePlat?.feeSchedule) ? activePlat.feeSchedule : [];
  const ordersList = state?.orders || [];
  const rangeCounts = activePlat
    ? Fees.countOrdersByRange(ordersList, omMap, activePlat.key, currentSchedule)
    : { counts: new Map(), unmatchedCount: 0 };

  const customSellersText = Object.entries(s.commission?.bySeller || {})
    .map(([k, bp]) => `${k}:${Money.bpToPct(bp)}`)
    .join('\n');

  const renderAccOptions = (selectedId) =>
    activeAccounts
      .map(
        (a) =>
          `<option value="${esc(a.id)}" ${selectedId === a.id ? 'selected' : ''}>${esc(a.name)}${a.last4 ? ` (****${faNumber(a.last4)})` : ''}</option>`
      )
      .join('');

  const cycleLabel = (c) => (c === 'monthly' ? 'ماهانه' : c === 'both' ? 'هفتگی و ماهانه' : 'هفتگی');

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>📅 جدول کارمزدهای بازه‌ای پلتفرم‌ها و پوز</h3>
        <div class="toolbar">
          ${canSet ? '<button type="button" class="btn btn-sm" id="acc-add-plat-btn">＋ پلتفرم قسطی جدید</button>' : ''}
          ${canSet && activePlat ? '<button type="button" class="btn btn-primary btn-sm" id="acc-add-fee-range-btn">＋ افزودن بازه کارمزد</button>' : ''}
        </div>
      </div>

      <div class="toolbar mb-2">
        ${activePlatforms
          .map(
            (p) => `<button type="button" class="btn btn-sm ${p.key === activePlat?.key ? 'btn-primary' : ''}" data-fee-plat="${esc(p.key)}">
              ${esc(p.label)} (${Money.formatPctFromBp(getLatestScheduleFeeBp(p.feeSchedule, p.feeBp))})
            </button>`
          )
          .join('')}
      </div>

      ${
        activePlat
          ? `
            <div class="small muted mb-2">
              پلتفرم/کانال: <strong>${esc(activePlat.label)}</strong>
              · چرخه تسویه: <strong>${esc(cycleLabel(activePlat.settleCycle))}</strong>
              · کارمزد هر سفارش بر اساس <strong>تاریخ فروش سفارش</strong> محاسبه می‌شود.
              ${rangeCounts.unmatchedCount > 0 ? ` · <span class="warn-text">⚠️ ${faNumber(rangeCounts.unmatchedCount)} سفارش خارج از بازه‌های تعریف‌شده (تخمینی)</span>` : ''}
            </div>
            ${
              isMobileViewport()
                ? currentSchedule.length
                  ? `<div class="u-card-grid">
                      ${currentSchedule
                        .map((r) => {
                          const cnt = rangeCounts.counts.get(r.id) || 0;
                          return renderEntityCard({
                            tone: r.toDate ? 'muted' : 'info',
                            titleHtml: `<span class="ltr">${esc(r.fromDate)}</span> تا ${r.toDate ? `<span class="ltr">${esc(r.toDate)}</span>` : 'اکنون'}`,
                            statusHtml: `<span class="pill ${r.toDate ? 'pill-muted' : 'pill-info'}">${r.toDate ? 'بسته‌شده' : 'باز تا اکنون'}</span>`,
                            metaItems: [
                              `<span>📦 ${faNumber(cnt)} سفارش</span>`,
                              r.note ? `<span>📝 ${esc(r.note)}</span>` : '',
                            ],
                            financeHtml: `<strong>${Money.formatPctFromBp(r.feeBp)}</strong>`,
                            actionsHtml: canSet
                              ? `<div class="toolbar gap-xs">
                                   <button type="button" class="btn btn-sm" data-fee-edit="${esc(r.id)}">✏️ ویرایش</button>
                                   ${currentSchedule.length > 1 ? `<button type="button" class="btn btn-sm btn-danger" data-fee-del="${esc(r.id)}">🗑️ حذف</button>` : ''}
                                 </div>`
                              : '',
                          });
                        })
                        .join('')}
                    </div>`
                  : '<div class="empty-state">بازه‌ای ثبت نشده است.</div>'
                : `<div class="table-wrap acc-desk-table">
                    <table class="u-list-table">
                      <thead>
                        <tr>
                          <th>از تاریخ (شمسی)</th>
                          <th>تا تاریخ</th>
                          <th>نرخ کارمزد</th>
                          <th>سفارش مشمول</th>
                          <th>یادداشت</th>
                          ${canSet ? '<th>عملیات</th>' : ''}
                        </tr>
                      </thead>
                      <tbody>
                        ${
                          currentSchedule.length
                            ? currentSchedule
                                .map((r) => {
                                  const cnt = rangeCounts.counts.get(r.id) || 0;
                                  return `<tr>
                                    <td class="ltr">${esc(r.fromDate)}</td>
                                    <td class="ltr">${r.toDate ? esc(r.toDate) : '<span class="pill pill-info">باز تا اکنون</span>'}</td>
                                    <td><strong>${Money.formatPctFromBp(r.feeBp)}</strong></td>
                                    <td><span class="pill pill-muted">${faNumber(cnt)} سفارش</span></td>
                                    <td class="small muted">${esc(r.note || '—')}</td>
                                    ${
                                      canSet
                                        ? `<td>
                                             <div class="toolbar">
                                               <button type="button" class="btn btn-sm" data-fee-edit="${esc(r.id)}">✏️</button>
                                               ${currentSchedule.length > 1 ? `<button type="button" class="btn btn-sm" data-fee-del="${esc(r.id)}">🗑️</button>` : ''}
                                             </div>
                                           </td>`
                                        : ''
                                    }
                                  </tr>`;
                                })
                                .join('')
                            : '<tr><td colspan="6" class="empty-state">بازه‌ای ثبت نشده است.</td></tr>'
                        }
                      </tbody>
                    </table>
                  </div>`
            }
          `
          : '<div class="empty-state">پلتفرمی تعریف نشده است.</div>'
      }
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🏦 حساب‌های پیش‌فرض هر کانال</h3>
          <span class="pill pill-info">بدون هاردکد</span>
        </div>
        <form id="acc-defacc-form" class="view-container gap-sm">
          <div class="form-grid-2">
            ${DEFAULT_ACCOUNT_CHANNELS.map(
              (ch) => `<div class="field">
                <label for="defacc-${esc(ch.key)}">${esc(ch.label)}</label>
                <select class="select" id="defacc-${esc(ch.key)}">
                  ${renderAccOptions(s.defaultAccounts?.[ch.key] || '')}
                </select>
              </div>`
            ).join('')}
          </div>
          ${canSet ? '<div class="toolbar justify-end"><button type="submit" class="btn btn-primary btn-sm">ذخیره حساب‌های پیش‌فرض</button></div>' : ''}
        </form>
      </div>

      <div class="panel">
        <div class="panel-header"><h3>💾 پشتیبان‌گیری و بازیابی حسابداری</h3></div>
        <div class="view-container gap-sm">
          <p class="small muted">
            پشتیبان‌گیری امضادار و رمزگذاری‌شده حسابداری (نسخه ۶ شامل حساب‌ها، جدول کارمزدها و دفتر نقدی) در بخش <strong>«پشتیبان و سرور»</strong> قرار دارد.
          </p>
          ${
            canBackup
              ? '<div class="toolbar"><button type="button" class="btn btn-primary btn-sm" id="acc-go-data-backup">رفتن به پشتیبان و سرور ←</button></div>'
              : '<div class="small muted">دسترسی پشتیبان‌گیری مالی برای نقش فعلی شما فعال نیست.</div>'
          }
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>⚙️ تنظیمات مالی و نرخ‌های عمومی (ذخیره دقیق به بیس‌پوینت)</h3>
        <span class="pill pill-info">بهای خرید خودکار فعلی: ${Money.formatPctFromBp(summary.autoApproxBp)}</span>
      </div>
      <form id="acc-set-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field"><label for="as-other">کمیسیون سایر کانال‌ها (٪)</label><input class="input ltr" id="as-other" value="${Money.bpToPct(s.pct.other)}" /></div>
          <div class="field"><label for="as-vat">ارزش افزوده جداگانه (٪ · اختیاری)</label><input class="input ltr" id="as-vat" value="${Money.bpToPct(s.pct.vat)}" /></div>
          <div class="field"><label for="as-tax">مالیات حدودی (٪)</label><input class="input ltr" id="as-tax" value="${Money.bpToPct(s.pct.tax)}" /></div>
          <div class="field">
            <label for="as-taxon">مبنای مالیات</label>
            <select class="select" id="as-taxon">
              <option value="profit" ${s.taxOn === 'profit' ? 'selected' : ''}>بر مبنای سود</option>
              <option value="sales" ${s.taxOn === 'sales' ? 'selected' : ''}>بر مبنای مبلغ فروش</option>
            </select>
          </div>
          <div class="field"><label for="as-bp">بهای خرید تقریبی (٪ · ۰ = خودکار از ≥۱۰ سفارش)</label><input class="input ltr" id="as-bp" value="${Money.bpToPct(s.bpApprox)}" /></div>
          <div class="field"><label for="as-eship">ارسال + بسته‌بندی تقریبی هر سفارش (تومان)</label><input class="input ltr" id="as-eship" value="${s.eShip || 0}" /></div>
          <div class="field"><label for="as-comm">پورسانت پیش‌فرض فروشنده (٪)</label><input class="input ltr" id="as-comm" value="${Money.bpToPct(s.commission?.defaultBp ?? 500)}" /></div>
          <div class="field">
            <label for="as-common">مبنای پورسانت</label>
            <select class="select" id="as-common">
              <option value="sales" ${s.commissionOn === 'sales' ? 'selected' : ''}>بر مبنای فروش خالص</option>
              <option value="profit" ${s.commissionOn === 'profit' ? 'selected' : ''}>بر مبنای سود</option>
            </select>
          </div>
          <div class="field"><label for="as-cfloor">کف پورسانت ماهانه (تومان)</label><input class="input ltr" id="as-cfloor" value="${s.commission?.floor || 0}" /></div>
          <div class="field"><label for="as-ccap">سقف پورسانت ماهانه (تومان · ۰=نامحدود)</label><input class="input ltr" id="as-ccap" value="${s.commission?.cap || 0}" /></div>
          <div class="field"><label for="as-minm">حداقل حاشیه سود مجاز هشدار (٪)</label><input class="input ltr" id="as-minm" value="${Money.bpToPct(s.minMarginBp ?? 1800)}" /></div>
          <div class="field"><label for="as-fystart">شروع سال مالی (ماه/روز)</label><input class="input ltr" id="as-fystart" value="${esc(s.fyStart || '01/01')}" /></div>
          <div class="field"><label for="as-idle">قفل خودکار بی‌کاری حسابداری (دقیقه · ۰=خاموش)</label><input class="input ltr" id="as-idle" value="${s.idleLockMinutes ?? 15}" /></div>
        </div>

        <div class="field">
          <label for="as-byseller">پورسانت اختصاصی هر فروشنده (هر خط: نام:درصد — مثال: فرشته:6)</label>
          <textarea class="textarea" id="as-byseller" rows="2">${esc(customSellersText)}</textarea>
        </div>

        ${canSet ? '<div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره تنظیمات مالی</button></div>' : '<div class="small muted">مجوز تغییر تنظیمات (acc.set) ندارید.</div>'}
      </form>
    </div>
  `;

  container.querySelectorAll('[data-fee-plat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedFeePlatformKey = btn.dataset.feePlat || 'snap';
      renderSettingsTab(container, { ctx, state, accData, omMap, summary, role, actor, masked });
    });
  });

  const openFeeRangeDialog = (editingRange = null) => {
    if (!activePlat) return;
    const isEdit = Boolean(editingRange);
    openDialog({
      title: isEdit ? `ویرایش بازه کارمزد · ${activePlat.label}` : `افزودن بازه کارمزد · ${activePlat.label}`,
      bottomSheet: true,
      html: `
        <form id="fee-range-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="fr-from">از تاریخ (شمسی) *</label>
              <input class="input ltr" id="fr-from" value="${esc(editingRange?.fromDate || toJalaliISO())}" placeholder="1405/06/01" required / data-jalali-date>
            </div>
            <div class="field">
              <label for="fr-to">تا تاریخ (شمسی · خالی = باز تا اکنون)</label>
              <input class="input ltr" id="fr-to" value="${esc(editingRange?.toDate || '')}" placeholder="مثلاً 1405/05/31" / data-jalali-date>
            </div>
            <div class="field">
              <label for="fr-pct">نرخ کارمزد (درصد، مثلاً 11 یا 9.5) *</label>
              <input class="input ltr" id="fr-pct" value="${editingRange ? Money.bpToPct(editingRange.feeBp) : Money.bpToPct(activePlat.feeBp)}" required />
            </div>
            <div class="field">
              <label for="fr-note">توضیح / دلیل تغییر</label>
              <input class="input" id="fr-note" value="${esc(editingRange?.note || '')}" placeholder="مثلاً قرارداد جدید فصل پاییز" />
            </div>
          </div>
          <div id="fr-impact-preview" class="small muted">در حال محاسبه پیش‌نمایش اثر تغییر...</div>
          <div class="toolbar justify-end">
            <button type="submit" class="btn btn-primary">${isEdit ? 'ذخیره تغییرات بازه' : 'افزودن و ذخیره بازه'}</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        const previewBox = body.querySelector('#fr-impact-preview');
        const buildCandidate = () => {
          const pctRes = Money.pctToBp(body.querySelector('#fr-pct').value);
          if (!pctRes.ok) return { ok: false, error: pctRes.error };
          const row = {
            id: editingRange?.id || `fs_${activePlat.key}_${Date.now()}`,
            fromDate: body.querySelector('#fr-from').value.trim(),
            toDate: body.querySelector('#fr-to').value.trim() || null,
            feeBp: pctRes.value,
            note: body.querySelector('#fr-note').value.trim(),
          };
          const nextSchedule = isEdit
            ? currentSchedule.map((r) => (r.id === editingRange.id ? row : r))
            : [...currentSchedule, row];
          const valid = Fees.validateFeeSchedule(nextSchedule);
          if (!valid.ok) return { ok: false, error: valid.error };
          return { ok: true, schedule: valid.value };
        };

        const refreshPreview = () => {
          if (!previewBox) return;
          const cand = buildCandidate();
          if (!cand.ok) {
            previewBox.innerHTML = `<span class="bad-text">⚠️ ${esc(cand.error)}</span>`;
            return;
          }
          const closedHits = Fees.findClosedMonthsIntersectingChange(currentSchedule, cand.schedule, accData.periods);
          const impact = Calc.previewFeeScheduleImpact(ordersList, accData, omMap, activePlat.key, cand.schedule);
          const fmtSigned = (v) => `${v > 0 ? '+' : ''}${Money.format(v, { masked })}`;
          previewBox.innerHTML = `
            <div>
              <strong>پیش‌نمایش اثر پیش از ذخیره:</strong>
              مشمول <strong>${faNumber(impact.affectedOrdersCount)}</strong> سفارش (${faNumber(impact.changedOrdersCount)} سفارش تغییر می‌کند)
              · تغییر کمیسیون: <strong class="toman-amt">${esc(fmtSigned(impact.commissionDelta))}</strong>
              · تغییر سود: <strong class="toman-amt ${impact.profitDelta >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtSigned(impact.profitDelta))}</strong>
              ${activePlat.isInstallment !== false ? `· تغییر مطالبات: <strong class="toman-amt">${esc(fmtSigned(impact.receivableDelta))}</strong>` : ''}
            </div>
            ${
              closedHits.length
                ? `<div class="warn-text mt-1">🔒 توجه: این تغییر با ماه بسته‌شده‌ی ${esc(closedHits.join('، '))} تداخل دارد و نیازمند مجوز بازگشایی دوره است.</div>`
                : ''
            }
          `;
        };

        ['#fr-from', '#fr-to', '#fr-pct'].forEach((sel) => {
          body.querySelector(sel)?.addEventListener('input', refreshPreview);
        });
        refreshPreview();

        let submitting = false;
        body.querySelector('#fee-range-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (submitting) return;
          const cand = buildCandidate();
          if (!cand.ok) {
            showToast(cand.error, 'bad');
            return;
          }
          submitting = true;
          try {
            accRepo.savePlatformFeeSchedule(activePlat.key, cand.schedule, {
              expectedVersion: activePlat.version,
              actor,
              role,
            });
            showToast('جدول کارمزد با موفقیت ذخیره شد.', 'ok');
            close();
          } catch (err) {
            submitting = false;
            showToast(err.message, 'bad');
          }
        });
      },
    });
  };

  if (canSet) {
    container.querySelector('#acc-add-fee-range-btn')?.addEventListener('click', () => openFeeRangeDialog(null));

    container.querySelectorAll('[data-fee-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hit = currentSchedule.find((r) => r.id === btn.dataset.feeEdit);
        if (hit) openFeeRangeDialog(hit);
      });
    });

    container.querySelectorAll('[data-fee-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!activePlat || currentSchedule.length <= 1) return;
        const targetRange = currentSchedule.find((r) => r.id === btn.dataset.feeDel);
        if (!targetRange) return;
        const nextSchedule = currentSchedule.filter((r) => r.id !== targetRange.id);
        const impact = Calc.previewFeeScheduleImpact(ordersList, accData, omMap, activePlat.key, nextSchedule);
        openDialog({
          title: `حذف بازه کارمزد · ${activePlat.label}`,
          bottomSheet: true,
          html: `
            <form id="fee-del-confirm-form" class="view-container gap-sm">
              <div class="small">آیا بازه <strong>${esc(targetRange.fromDate)}</strong> تا <strong>${esc(targetRange.toDate || 'اکنون')}</strong> (${Money.formatPctFromBp(targetRange.feeBp)}) حذف شود؟</div>
              <div class="small muted">اثر بر سود: <strong class="toman-amt">${esc(Money.format(impact.profitDelta, { masked }))}</strong> · تعداد سفارش‌های متأثر: <strong>${faNumber(impact.changedOrdersCount)}</strong></div>
              <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">تأیید و حذف بازه</button></div>
            </form>
          `,
          onMount(body, close) {
            body.querySelector('#fee-del-confirm-form')?.addEventListener('submit', (ev) => {
              ev.preventDefault();
              try {
                accRepo.savePlatformFeeSchedule(activePlat.key, nextSchedule, {
                  expectedVersion: activePlat.version,
                  actor,
                  role,
                });
                showToast('بازه کارمزد حذف شد.', 'ok');
                close();
              } catch (err) {
                showToast(err.message, 'bad');
              }
            });
          },
        });
      });
    });

    container.querySelector('#acc-add-plat-btn')?.addEventListener('click', () => {
      openDialog({
        title: 'افزودن پلتفرم اقساطی جدید',
        bottomSheet: true,
        html: `
          <form id="new-plat-form" class="view-container gap-sm">
            <div class="form-grid-2">
              <div class="field"><label for="np-key">کلید انگلیسی (مثال: azki / tara) *</label><input class="input ltr" id="np-key" placeholder="azki" required /></div>
              <div class="field"><label for="np-label">نام نمایشی پلتفرم *</label><input class="input" id="np-label" placeholder="ازکی‌وام" required /></div>
              <div class="field"><label for="np-fee">کارمزد فعلی (درصد) *</label><input class="input ltr" id="np-fee" value="8" required /></div>
              <div class="field">
                <label for="np-cycle">چرخه تسویه</label>
                <select class="select" id="np-cycle">
                  ${SETTLE_CYCLES.map((c) => `<option value="${esc(c)}">${esc(cycleLabel(c))}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="np-acc">حساب مقصد پیش‌فرض</label>
                <select class="select" id="np-acc">${renderAccOptions('')}</select>
              </div>
            </div>
            <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره پلتفرم جدید</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector('#new-plat-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            const feeRes = Money.pctToBp(body.querySelector('#np-fee').value);
            if (!feeRes.ok) return showToast(feeRes.error, 'bad');
            try {
              const saved = accRepo.savePlatformConfig(
                {
                  key: body.querySelector('#np-key').value.trim(),
                  label: body.querySelector('#np-label').value.trim(),
                  feeBp: feeRes.value,
                  settleCycle: body.querySelector('#np-cycle').value,
                  defaultAccountId: body.querySelector('#np-acc').value,
                  isInstallment: true,
                },
                { actor, role }
              );
              selectedFeePlatformKey = saved.key;
              showToast(`پلتفرم «${saved.label}» اضافه شد.`, 'ok');
              close();
            } catch (err) {
              showToast(err.message, 'bad');
            }
          });
        },
      });
    });

    container.querySelector('#acc-defacc-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const defaultAccounts = {};
      for (const ch of DEFAULT_ACCOUNT_CHANNELS) {
        const val = container.querySelector(`#defacc-${ch.key}`)?.value || '';
        if (val) defaultAccounts[ch.key] = val;
      }
      accRepo.updateSettings({ defaultAccounts }, actor);
      showToast('حساب‌های پیش‌فرض کانال‌ها ذخیره شد.', 'ok');
    });

    container.querySelector('#acc-set-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const pctKeys = [
        ['other', '#as-other'],
        ['vat', '#as-vat'],
        ['tax', '#as-tax'],
      ];
      const pct = {};
      for (const [k, sel] of pctKeys) {
        const res = Money.pctToBp(container.querySelector(sel).value);
        if (!res.ok) return showToast(res.error, 'bad');
        pct[k] = res.value;
      }
      const bpApprox = Money.pctToBp(container.querySelector('#as-bp').value);
      const commDef = Money.pctToBp(container.querySelector('#as-comm').value);
      const minMargin = Money.pctToBp(container.querySelector('#as-minm').value);
      const eShip = Money.parseToman(container.querySelector('#as-eship').value, { strictInt: true });
      const cFloor = Money.parseToman(container.querySelector('#as-cfloor').value, { strictInt: true });
      const cCap = Money.parseToman(container.querySelector('#as-ccap').value, { strictInt: true });
      if (!bpApprox.ok || !commDef.ok || !minMargin.ok || !eShip.ok || !cFloor.ok || !cCap.ok) {
        return showToast('مقادیر عددی یا درصدی تنظیمات معتبر نیست.', 'bad');
      }

      const bySeller = {};
      for (const line of container.querySelector('#as-byseller').value.split('\n')) {
        const parts = line.split(':').map((x) => x.trim());
        if (parts.length === 2 && parts[0]) {
          const r = Money.pctToBp(parts[1]);
          if (r.ok) bySeller[parts[0]] = r.value;
        }
      }

      accRepo.updateSettings({
        pct,
        taxOn: container.querySelector('#as-taxon').value === 'sales' ? 'sales' : 'profit',
        bpApprox: bpApprox.value,
        eShip: eShip.value,
        commissionOn: container.querySelector('#as-common').value === 'profit' ? 'profit' : 'sales',
        commission: { defaultBp: commDef.value, floor: cFloor.value, cap: cCap.value, bySeller },
        minMarginBp: minMargin.value,
        fyStart: cleanText(container.querySelector('#as-fystart').value, 10) || '01/01',
        idleLockMinutes: Math.max(0, Math.min(240, Number(container.querySelector('#as-idle').value) || 0)),
      }, actor);
      showToast('تنظیمات حسابداری با موفقیت ذخیره شد.', 'ok');
    });
  }

  container.querySelector('#acc-go-data-backup')?.addEventListener('click', () => {
    ctx.actions.openDataBackupSection?.('backup');
  });
}
