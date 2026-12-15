/**
 * ماژول جامع «🧮 حسابداری امپراطور چرم» (۹ زیرتب یکپارچه + قفل دوره + حالت نمایش عمومی + چاپ A4)
 *
 * تب‌های داخلی:
 * خلاصه · سفارش‌ها · هزینه‌ها · مطالبات · تأمین‌کننده‌ها · صندوق و چک · دفتر · گزارش‌ها · تنظیمات
 */

import { esc, safeImageDataUrl, cleanText, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast } from '../ui/feedback.js';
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
} from '../core/accountingEngine.js';
import {
  renderReceivablesTab,
  renderSuppliersTab,
  renderBankChequeTab,
  renderLedgerTab,
  renderReportsAuditTab,
} from './accountingSubTabs.js';

const SUB_TABS = Object.freeze([
  { id: 'summary', label: '📊 خلاصه' },
  { id: 'orders', label: '🧾 سفارش‌ها' },
  { id: 'expenses', label: '💸 هزینه‌ها' },
  { id: 'receivables', label: '💳 مطالبات' },
  { id: 'suppliers', label: '🏭 تأمین‌کننده‌ها' },
  { id: 'bank', label: '🏦 صندوق و چک' },
  { id: 'ledger', label: '📒 دفتر' },
  { id: 'reports', label: '📈 گزارش‌ها' },
  { id: 'settings', label: '⚙️ تنظیمات' },
]);

const PAY_LABEL = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
const EXP_MAP = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.key, c]));

const JALALI_MONTH_NAMES = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

function faMonth(ym) {
  const parts = String(ym || '').split('/');
  const mIdx = Number(parts[1]) - 1;
  const mName = JALALI_MONTH_NAMES[mIdx] || parts[1] || '';
  return `${mName} ${faNumber(parts[0] || '')}`.trim();
}

const BREAKDOWN_DIMS = Object.freeze([
  { key: 'seller', label: '👤 فروشنده' },
  { key: 'supplier', label: '🏭 تأمین‌کننده' },
  { key: 'product', label: '🥾 محصول' },
  { key: 'payMethod', label: '💳 روش پرداخت' },
  { key: 'month', label: '📅 ماه' },
]);

const ACC_PAGE_STEP = 20;

const MOBILE_PRIMARY_TABS = Object.freeze([
  { id: 'summary', label: 'خلاصه', icon: '📊' },
  { id: 'orders', label: 'سفارش‌ها', icon: '🧾' },
  { id: 'expenses', label: 'هزینه‌ها', icon: '💸' },
  { id: 'receivables', label: 'مطالبات', icon: '💳' },
]);

const MOBILE_MORE_TABS = Object.freeze([
  { id: 'bank', label: 'صندوق و چک', icon: '🏦' },
  { id: 'suppliers', label: 'تأمین‌کننده‌ها', icon: '🏭' },
  { id: 'ledger', label: 'دفتر روزنامه', icon: '📒' },
  { id: 'reports', label: 'گزارش‌ها', icon: '📈' },
  { id: 'settings', label: 'تنظیمات', icon: '⚙️' },
]);

const uiState = {
  subTab: 'summary',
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
    faNumber(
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

function detectAlertTargetTab(alertText) {
  const t = String(alertText || '');
  if (t.includes('قیمت خرید') || t.includes('ناقص')) return 'orders';
  if (t.includes('مطالبات') || t.includes('بیعانه') || t.includes('اقساط')) return 'receivables';
  if (t.includes('چک') || t.includes('صندوق') || t.includes('موجودی')) return 'bank';
  if (t.includes('تأمین') || t.includes('بدهی')) return 'suppliers';
  if (t.includes('بودجه') || t.includes('هزینه')) return 'expenses';
  if (t.includes('حاشیه سود') || t.includes('مرجوعی') || t.includes('پورسانت')) return 'reports';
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
        <text class="svg-axis-label" x="${cx}" y="${H - 10}" text-anchor="middle">${esc(faNumber(s.ym.slice(2)))}</text>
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

  openDialog({
    title: `اعداد حسابداری سفارش #${faOrderCode(order.code, order.id)} · ${order.customerName}`,
    bottomSheet: true,
    html: `
      <form id="of-form" class="view-container gap-sm">
        <div class="small muted">محصول: <strong>${esc(order.product)}</strong> · تاریخ: ${esc(order.date)} · مبلغ فروش: <strong>${esc(fmt(order.amount, false))}</strong></div>
        <div class="form-grid-2">
          <div class="field">
            <label for="of-buy">قیمت خرید کالا (تومان) *</label>
            <input class="input ltr" id="of-buy" value="${esc(fin.buy ?? order.accounting?.buyCost ?? '')}" placeholder="اجباری (برای هدیه صفر و تیک زیر)" />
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
          <div class="field"><label for="of-buydate">تاریخ خرید از تأمین‌کننده</label><input class="input ltr" id="of-buydate" value="${esc(fin.buyDate || order.date)}" /></div>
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
      body.querySelector('#of-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const buy = Money.parseToman(body.querySelector('#of-buy').value);
        const ship = Money.parseToman(body.querySelector('#of-ship').value);
        const pack = Money.parseToman(body.querySelector('#of-pack').value);
        const other = Money.parseToman(body.querySelector('#of-other').value);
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

/** دیالوگ تکمیل گروهی قیمت خرید سفارش‌های ناقص با دکمه «ذخیره و بعدی» */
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
            <div class="field"><label for="bmb-buy">قیمت خرید (تومان) *</label><input class="input ltr" id="bmb-buy" autofocus required /></div>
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
        body.querySelector('#bmb-skip')?.addEventListener('click', () => {
          close();
          idx += 1;
          if (idx < missingRows.length) showStep();
        });
        body.querySelector('#bmb-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const buy = Money.parseToman(body.querySelector('#bmb-buy').value);
          const ship = Money.parseToman(body.querySelector('#bmb-ship').value);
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

export function renderAccountingView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const actor = state.settings.operatorName || 'کاربر';
  const accData = accRepo.getData();

  if (!hasPermission(role, 'accounting.view') && !hasPermission(role, 'priv.view')) {
    root.innerHTML = `<div class="panel"><div class="empty-state">🔒 نقش فعلی (${esc(role.label)}) دسترسی به اطلاعات خصوصی و حسابداری ندارد.</div></div>`;
    return;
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
    includeSuppliers: uiState.subTab === 'suppliers',
    includeAccountBalances: uiState.subTab === 'bank',
    includeLedger: uiState.subTab === 'ledger',
    includeReports: uiState.subTab === 'reports',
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
  const activeMoreTab = MOBILE_MORE_TABS.find((t) => t.id === uiState.subTab) || null;
  const canClose = hasPermission(role, 'acc.close');
  const canUnlock = hasPermission(role, 'acc.unlock');

  const openFilterSheet = () => {
    openDialog({
      title: '🔍 فیلترهای حسابداری',
      bottomSheet: true,
      html: `
        <form id="acc-flt-sheet-form" class="view-container gap-sm">
          <div class="field">
            <label for="acc-sh-month">ماه شمسی (YYYY/MM)</label>
            <input class="input ltr" id="acc-sh-month" value="${esc(uiState.month)}" placeholder="1405/09" />
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="acc-sh-start">از تاریخ</label>
              <input class="input ltr" id="acc-sh-start" placeholder="YYYY/MM/DD" value="${esc(uiState.startDate)}" />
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

  const openMoreTabsSheet = () => {
    openDialog({
      title: '🧮 بخش‌های دیگر حسابداری',
      bottomSheet: true,
      html: `
        <div class="old-menu-grid">
          ${MOBILE_MORE_TABS.map(
            (t) => `<button type="button" class="old-menu-tile ${uiState.subTab === t.id ? 'is-fav-tile' : ''}" data-acc-more-pick="${esc(t.id)}">
              <span class="old-menu-ic" aria-hidden="true">${t.icon}</span>
              <span class="old-menu-lbl">${esc(t.label)}</span>
            </button>`
          ).join('')}
        </div>
      `,
      onMount(body, close) {
        body.querySelectorAll('[data-acc-more-pick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            uiState.subTab = btn.dataset.accMorePick;
            close();
            renderAccountingView(root, ctx);
          });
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
          <button type="button" class="acc-ov-item" id="acc-ov-print">
            <span>🖨️</span><span>چاپ گزارش سود و زیان A4</span>
          </button>
          ${
            !isClosed && canClose
              ? `<button type="button" class="acc-ov-item acc-ov-danger" id="acc-ov-close-period">
                   <span>🔐</span><span>بستن دوره مالی ${faNumber(uiState.month)}</span>
                 </button>`
              : isClosed && canUnlock
                ? `<button type="button" class="acc-ov-item" id="acc-ov-reopen-period">
                     <span>🔓</span><span>باز کردن دوره مالی ${faNumber(uiState.month)}</span>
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
          const undone = accRepo.undoLast(actor);
          close();
          if (undone) showToast(`عملیات «${undone}» لغو شد.`, 'ok');
        });
        body.querySelector('#acc-ov-lock')?.addEventListener('click', () => {
          uiState.locked = true;
          close();
          renderAccountingView(root, ctx);
        });
        body.querySelector('#acc-ov-print')?.addEventListener('click', () => {
          close();
          window.print();
        });
        body.querySelector('#acc-ov-close-period')?.addEventListener('click', () => {
          close();
          openInAppConfirm({
            title: `بستن دوره مالی ${faNumber(uiState.month)}`,
            message: `با بستن ماه ${faNumber(uiState.month)}، هیچ سفارش، هزینه یا سندی در این ماه قابل ویرایش یا حذف نخواهد بود مگر با مجوز سرپرست و ثبت دلیل.`,
            confirmLabel: '🔒 بستن قطعی ماه',
            danger: true,
            onConfirm() {
              accRepo.closePeriod(uiState.month, actor, role);
              showToast(`دوره مالی ${faNumber(uiState.month)} با موفقیت بسته شد.`, 'ok');
            },
          });
        });
        body.querySelector('#acc-ov-reopen-period')?.addEventListener('click', () => {
          close();
          openInAppConfirm({
            title: `باز کردن دوره بسته‌شده ${faNumber(uiState.month)}`,
            message: 'بازگشایی ماه بسته‌شده در لاگ ممیزی ثبت دائمی می‌شود.',
            confirmLabel: '🔓 بازگشایی دوره',
            requireReason: true,
            onConfirm(reason) {
              accRepo.reopenPeriod(uiState.month, reason, actor, role);
              showToast(`دوره ${faNumber(uiState.month)} با ثبت دلیل بازگشایی شد.`, 'ok');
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
            <span class="pill ${isClosed ? 'pill-bad' : 'pill-ok'}">${isClosed ? `🔒 ماه ${faNumber(uiState.month)} بسته است` : `📂 دوره ${faNumber(uiState.month)} باز`}</span>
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
            <button type="button" class="btn btn-sm" id="acc-print-btn" aria-label="چاپ گزارش سود و زیان A4">🖨️ چاپ A4</button>
          </div>
        </div>

        <div class="toolbar justify-between mt-2">
          <div class="toolbar">
            <button type="button" class="btn btn-sm" id="acc-prev-m" aria-label="ماه قبل">➡️</button>
            <input class="input ltr w-short" id="acc-month-inp" value="${esc(uiState.month)}" aria-label="ماه شمسی" />
            <button type="button" class="btn btn-sm" id="acc-next-m" aria-label="ماه بعد">⬅️</button>
            <span class="small muted">${esc(faMonth(uiState.month))}</span>
          </div>
          <div class="toolbar">
            <button type="button" class="btn btn-sm ${activeFilterCount ? 'btn-gold' : ''}" id="acc-desk-filter-btn">🔍 فیلترها${activeFilterCount ? ` (${faNumber(activeFilterCount)})` : ''}</button>
            ${activeFilterCount ? '<button type="button" class="btn btn-sm" id="acc-clear-flt">پاک کردن فیلترها</button>' : ''}
          </div>
        </div>

        <!-- ۹ تب داخلی حسابداری (دسکتاپ) -->
        <div class="subtabs mt-2 acc-desk-tabs" role="tablist">
          ${SUB_TABS.map(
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

      <!-- نوار ۵ تب چسبان موبایل (خلاصه، سفارش‌ها، هزینه‌ها، مطالبات، بیشتر ▾) -->
      <nav class="acc-mob-tabs no-print" aria-label="زیربخش‌های حسابداری">
        ${MOBILE_PRIMARY_TABS.map(
          (t) => `<button type="button" class="acc-mtab ${uiState.subTab === t.id ? 'active' : ''}" data-acc-mob-tab="${esc(t.id)}">
            <span>${esc(t.label)}</span>
          </button>`
        ).join('')}
        <button type="button" class="acc-mtab ${activeMoreTab ? 'active' : ''}" id="acc-mob-more-tabs-btn" aria-haspopup="dialog">
          <span>${activeMoreTab ? esc(activeMoreTab.label) : 'بیشتر'} ▾</span>
        </button>
      </nav>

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
    const undone = accRepo.undoLast(actor);
    if (undone) showToast(`عملیات «${undone}» لغو شد.`, 'ok');
  });
  root.querySelector('#acc-lock-now-btn')?.addEventListener('click', () => {
    uiState.locked = true;
    renderAccountingView(root, ctx);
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
  root.querySelector('#acc-mob-more-tabs-btn')?.addEventListener('click', openMoreTabsSheet);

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
      uiState.subTab = btn.dataset.accTab;
      renderAccountingView(root, ctx);
    });
  });
  root.querySelectorAll('[data-acc-mob-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.subTab = btn.dataset.accMobTab;
      renderAccountingView(root, ctx);
    });
  });
  root.querySelectorAll('[data-alert-go]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tgt = btn.dataset.alertGo;
      const bar = btn.closest('details.acc-alerts-bar');
      if (bar) bar.open = false;
      if (tgt && tgt !== uiState.subTab) {
        uiState.subTab = tgt;
        renderAccountingView(root, ctx);
      }
    });
  });

  const bodyEl = root.querySelector('#acc-tab-body');
  const shared = {
    ctx,
    state,
    summary,
    accData,
    omMap,
    cxMap,
    role,
    actor,
    masked,
    insights,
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
  else if (uiState.subTab === 'orders') renderOrdersTab(bodyEl, shared);
  else if (uiState.subTab === 'expenses') renderExpensesTab(bodyEl, shared);
  else if (uiState.subTab === 'receivables') renderReceivablesTab(bodyEl, shared);
  else if (uiState.subTab === 'suppliers') renderSuppliersTab(bodyEl, shared);
  else if (uiState.subTab === 'bank') renderBankChequeTab(bodyEl, shared);
  else if (uiState.subTab === 'ledger') renderLedgerTab(bodyEl, shared);
  else if (uiState.subTab === 'reports') renderReportsAuditTab(bodyEl, shared);
  else if (uiState.subTab === 'settings') renderSettingsTab(bodyEl, shared);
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
      <button type="button" class="kpi-card warn-bar acc-kpi-tap" data-kpi-full="${esc(fmt(summary.expensesTotal + summary.customerCostsTotal, masked))}" data-kpi-short="${esc(fmtShort(summary.expensesTotal + summary.customerCostsTotal, masked))}" data-kpi-label="هزینه‌های دوره">
        <span class="kpi-label">هزینه‌ها</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(summary.expensesTotal + summary.customerCostsTotal, masked))}</strong>
        <span class="kpi-sub">متفرقه: ${esc(fmtShort(summary.expensesTotal, masked))}</span>
      </button>
      <button type="button" class="kpi-card ${(shared.receivables?.totalPending || 0) > 0 ? 'warn-bar' : 'ok-bar'} acc-kpi-tap" data-kpi-full="${esc(fmt(shared.receivables?.totalPending || 0, masked))}" data-kpi-short="${esc(fmtShort(shared.receivables?.totalPending || 0, masked))}" data-kpi-label="مطالبات باز">
        <span class="kpi-label">مطالبات</span>
        <strong class="kpi-value toman-amt">${esc(fmtShort(shared.receivables?.totalPending || 0, masked))}</strong>
        <span class="kpi-sub">${faNumber(shared.receivables?.pending?.length || 0)} سفارش اقساطی</span>
      </button>
    </div>

    <div class="panel pad-sm no-print">
      <div class="toolbar justify-between">
        <span class="small muted">سود سفارش‌ها: <strong class="toman-amt">${esc(fmtShort(summary.ordersProfit, masked, summary.estimatedCount > 0))}</strong> · میانگین قطعی: <strong class="toman-amt">${esc(fmtShort(curMonthly.avgProfitConfirmed, masked))}</strong></span>
        <label class="small toolbar">
          <input type="checkbox" id="sum-deduct-comm" ${uiState.deductCommission ? 'checked' : ''} />
          کسر پورسانت (<span class="toman-amt">${esc(fmtShort(periodSellerComm, masked))}</span>)
        </label>
      </div>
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
      title: `بستن دوره مالی ${faNumber(uiState.month)}`,
      message: `با بستن ماه ${faNumber(uiState.month)}، هیچ سفارش، هزینه یا سندی در این ماه قابل ویرایش یا حذف نخواهد بود مگر با مجوز سرپرست و ثبت دلیل.`,
      confirmLabel: '🔒 بستن قطعی ماه',
      danger: true,
      onConfirm() {
        accRepo.closePeriod(uiState.month, actor, role);
        showToast(`دوره مالی ${faNumber(uiState.month)} با موفقیت بسته شد.`, 'ok');
      },
    });
  });

  container.querySelector('#sum-reopen-period')?.addEventListener('click', () => {
    openInAppConfirm({
      title: `باز کردن دوره بسته‌شده ${faNumber(uiState.month)}`,
      message: 'بازگشایی ماه بسته‌شده در لاگ ممیزی ثبت دائمی می‌شود.',
      confirmLabel: '🔓 بازگشایی دوره',
      requireReason: true,
      onConfirm(reason) {
        accRepo.reopenPeriod(uiState.month, reason, actor, role);
        showToast(`دوره ${faNumber(uiState.month)} با ثبت دلیل بازگشایی شد.`, 'ok');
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
        showToast(`هزینه برای ماه ${faNumber(skipBtn.dataset.expYm)} استثنا شد.`, 'ok');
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
            <div class="field"><label for="ex-date">تاریخ شمسی *</label><input class="input ltr" id="ex-date" value="${esc(toJalaliISO())}" required /></div>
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
 * زیرتب ۹: تنظیمات حسابداری (بیس‌پوینت) + پشتیبان امضادار/رمزدار
 * ============================================================================ */

function renderSettingsTab(container, { ctx, accData, summary, role, actor }) {
  const s = accData.settings;
  const canSet = hasPermission(role, 'acc.set');
  const canBackup = hasPermission(role, 'acc.backup');
  const customSellersText = Object.entries(s.commission?.bySeller || {})
    .map(([k, bp]) => `${k}:${Money.bpToPct(bp)}`)
    .join('\n');

  container.innerHTML = `
    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>⚙️ تنظیمات مالی و نرخ‌ها (ذخیره دقیق به بیس‌پوینت)</h3>
          <span class="pill pill-info">بهای خرید خودکار فعلی: ${Money.formatPctFromBp(summary.autoApproxBp)}</span>
        </div>
        <form id="acc-set-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field"><label for="as-snap">کمیسیون اسنپ‌پی (٪)</label><input class="input ltr" id="as-snap" value="${Money.bpToPct(s.pct.snap)}" /></div>
            <div class="field"><label for="as-digi">کمیسیون دیجی‌پی (٪)</label><input class="input ltr" id="as-digi" value="${Money.bpToPct(s.pct.digi)}" /></div>
            <div class="field"><label for="as-torob">کمیسیون ترب‌پی (٪)</label><input class="input ltr" id="as-torob" value="${Money.bpToPct(s.pct.torob)}" /></div>
            <div class="field"><label for="as-cash">کارمزد نقد / کارت / درگاه (٪)</label><input class="input ltr" id="as-cash" value="${Money.bpToPct(s.pct.cash)}" /></div>
            <div class="field"><label for="as-other">کمیسیون سایر (٪)</label><input class="input ltr" id="as-other" value="${Money.bpToPct(s.pct.other)}" /></div>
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

      <div class="panel">
        <div class="panel-header"><h3>💾 پشتیبان‌گیری و بازیابی حسابداری</h3></div>
        <div class="view-container gap-sm">
          <p class="small muted">
            پشتیبان‌گیری امضادار و رمزگذاری‌شده حسابداری همراه با سایر پشتیبان‌ها در بخش <strong>«پشتیبان و سرور»</strong> قرار دارد.
          </p>
          ${
            canBackup
              ? '<div class="toolbar"><button type="button" class="btn btn-primary btn-sm" id="acc-go-data-backup">رفتن به پشتیبان و سرور ←</button></div>'
              : '<div class="small muted">دسترسی پشتیبان‌گیری مالی برای نقش فعلی شما فعال نیست.</div>'
          }
        </div>
      </div>
    </div>
  `;

  if (canSet) {
    container.querySelector('#acc-set-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const pctKeys = [
        ['snap', '#as-snap'],
        ['digi', '#as-digi'],
        ['torob', '#as-torob'],
        ['cash', '#as-cash'],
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
      const eShip = Money.parseToman(container.querySelector('#as-eship').value);
      const cFloor = Money.parseToman(container.querySelector('#as-cfloor').value);
      const cCap = Money.parseToman(container.querySelector('#as-ccap').value);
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
