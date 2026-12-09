/**
 * ماژول جامع «🧮 حسابداری امپراطور چرم» (۹ زیرتب یکپارچه + قفل دوره + حالت نمایش عمومی + چاپ A4)
 *
 * تب‌های داخلی:
 * خلاصه · سفارش‌ها · هزینه‌ها · مطالبات · تأمین‌کننده‌ها · صندوق و چک · دفتر · گزارش‌ها · تنظیمات
 */

import { esc, safeImageDataUrl, cleanText, hasPermission } from '../core/security.js';
import { faNumber, toJalaliISO } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import { renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import { crmRepo, normalizeSupplierName } from '../core/crmEngine.js';
import {
  accRepo,
  getAccountingContextHelpers,
  Money,
  Dates,
  Validator,
  Calc,
  Reports,
  BackupCrypto,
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

const uiState = {
  subTab: 'summary',
  month: toJalaliISO().slice(0, 7),
  startDate: '',
  endDate: '',
  seller: '',
  category: '',
  supplier: '',
  payMethod: '',
  ordersPageSize: 50,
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
    title: `اعداد حسابداری سفارش #${faNumber(order.code || order.id)} · ${order.customerName}`,
    html: `
      <form id="of-form" class="view-container gap-sm">
        <div class="small muted">محصول: <strong>${esc(order.product)}</strong> · تاریخ: ${esc(order.date)} · مبلغ فروش: <strong>${esc(fmt(order.amount, false))}</strong></div>
        <div class="form-grid-2">
          <div class="field">
            <label for="of-buy">قیمت خرید کالا (تومان) *</label>
            <input class="input ltr" id="of-buy" value="${fin.buy ?? order.accounting?.buyCost ?? ''}" placeholder="اجباری (برای هدیه صفر و تیک زیر)" />
          </div>
          <div class="field">
            <label for="of-sup">تأمین‌کننده</label>
            <select class="select" id="of-sup">
              <option value="">— انتخاب تأمین‌کننده —</option>
              ${suppliers.map((s) => `<option value="${esc(s.id)}" ${fin.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label for="of-ship">هزینه ارسال (تومان)</label><input class="input ltr" id="of-ship" value="${fin.ship ?? order.accounting?.shipCost ?? 0}" /></div>
          <div class="field"><label for="of-pack">هزینه بسته‌بندی (تومان)</label><input class="input ltr" id="of-pack" value="${fin.pack ?? order.accounting?.packCost ?? 0}" /></div>
          <div class="field"><label for="of-other">سایر هزینه‌های سفارش (تومان)</label><input class="input ltr" id="of-other" value="${fin.other ?? order.accounting?.otherCost ?? 0}" /></div>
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
      html: `
        <form id="bmb-form" class="view-container gap-sm">
          <div class="card">
            <strong>#${faNumber(r.order.code || r.orderId)} · ${esc(r.order.customerName)}</strong>
            <div class="small muted">${esc(r.order.product)} · تاریخ: ${esc(r.order.date)}</div>
            <div class="small">مبلغ فروش: <strong>${esc(fmt(r.gross, false))}</strong></div>
          </div>
          <div class="form-grid-2">
            <div class="field"><label for="bmb-buy">قیمت خرید (تومان) *</label><input class="input ltr" id="bmb-buy" autofocus required /></div>
            <div class="field"><label for="bmb-ship">ارسال + بسته‌بندی (تومان)</label><input class="input ltr" id="bmb-ship" value="${accData.settings.eShip || 135000}" /></div>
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
  const summary = Calc.calculatePeriodSummary({
    orders: state.orders,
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
  });

  const receivables = Reports.computeReceivables(state.orders, accData, omMap);
  const ltvList = Reports.computeCustomerLtv(state.orders, accData, omMap, cxMap);
  const { alerts, insights } = Reports.buildAlertsAndInsights(summary, accData, receivables, ltvList);
  const isClosed = accRepo.isPeriodClosed(uiState.month);
  const masked = uiState.masked;

  const sellersList = Array.from(new Set(state.orders.map((o) => cleanText(o.seller, 60)).filter(Boolean)));
  const suppliersList = Array.from(new Set([
    ...(accData.suppliers || []).map((s) => s.name),
    ...state.orders.map((o) => normalizeSupplierName(o.supplier)),
  ].filter(Boolean)));

  const viewMode = getSavedViewMode('accounting', 'r');

  root.innerHTML = `
    <div class="view-container acc-root">
      <div class="ws-link-strip no-print" aria-label="بخش‌های مرتبط با گزارش و مالی">
        <button type="button" class="ws-link-pill" data-ws-nav="analytics">📊 نمای کلی و تحلیل</button>
        <button type="button" class="ws-link-pill active" data-ws-nav="accounting">🧮 حسابداری</button>
        <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
      </div>
      <!-- نوار ابزار اصلی حسابداری -->
      <div class="panel pad-sm no-print">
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

        <!-- هشدارهای هوشمند حسابداری -->
        ${
          alerts.length
            ? `<div class="toolbar mt-2">
                ${alerts.map((a) => `<span class="pill pill-${esc(a.level)}">⚠️ ${esc(a.text)}</span>`).join('')}
              </div>`
            : ''
        }

        <!-- نوار فیلتر سراسری دوره (جمع‌شونده در موبایل) -->
        <div class="toolbar justify-between mt-2">
          <div class="toolbar">
            <button type="button" class="btn btn-sm" id="acc-prev-m" aria-label="ماه قبل">➡️</button>
            <input class="input ltr w-short" id="acc-month-inp" value="${esc(uiState.month)}" aria-label="ماه شمسی" />
            <button type="button" class="btn btn-sm" id="acc-next-m" aria-label="ماه بعد">⬅️</button>
            <span class="small muted">${esc(faMonth(uiState.month))}</span>
          </div>
          ${uiState.startDate || uiState.endDate || uiState.seller || uiState.category || uiState.supplier || uiState.payMethod ? '<button type="button" class="btn btn-sm" id="acc-clear-flt">پاک کردن فیلترها</button>' : ''}
        </div>
        <details class="acc-filters mt-2" ${uiState.startDate || uiState.endDate || uiState.seller || uiState.category || uiState.supplier || uiState.payMethod ? 'open' : ''}>
          <summary>🔍 فیلترهای پیشرفته (بازه تاریخ، فروشنده، دسته، تأمین‌کننده، پرداخت)</summary>
          <div class="acc-filter-grid">
            <input class="input ltr" id="acc-start-inp" placeholder="از YYYY/MM/DD" value="${esc(uiState.startDate)}" aria-label="تاریخ شروع" />
            <input class="input ltr" id="acc-end-inp" placeholder="تا YYYY/MM/DD" value="${esc(uiState.endDate)}" aria-label="تاریخ پایان" />
            <select class="select" id="acc-flt-seller" aria-label="فیلتر فروشنده">
              <option value="">همه فروشندگان</option>
              ${sellersList.map((s) => `<option value="${esc(s)}" ${uiState.seller === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
            <select class="select" id="acc-flt-cat" aria-label="فیلتر دسته">
              <option value="">همه دسته‌ها</option>
              ${PRODUCT_CATEGORIES.map((c) => `<option value="${esc(c.key)}" ${uiState.category === c.key ? 'selected' : ''}>${esc(c.key)}</option>`).join('')}
            </select>
            <select class="select" id="acc-flt-sup" aria-label="فیلتر تأمین‌کننده">
              <option value="">همه تأمین‌کننده‌ها</option>
              ${suppliersList.map((s) => `<option value="${esc(s)}" ${uiState.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
            <select class="select" id="acc-flt-pay" aria-label="فیلتر روش پرداخت">
              <option value="">همه پرداخت‌ها</option>
              ${PAYMENT_METHOD_KEYS.map((p) => `<option value="${esc(p.key)}" ${uiState.payMethod === p.key ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-primary" id="acc-apply-flt">اعمال فیلتر</button>
          </div>
        </details>

        <!-- ۹ تب داخلی حسابداری -->
        <div class="subtabs mt-2" role="tablist">
          ${SUB_TABS.map(
            (t) => `<button type="button" class="subtab-btn ${uiState.subTab === t.id ? 'active' : ''}" data-acc-tab="${esc(t.id)}" role="tab">${esc(t.label)}</button>`
          ).join('')}
        </div>
      </div>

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

  root.querySelector('#acc-prev-m')?.addEventListener('click', () => {
    uiState.month = Dates.shiftYM(uiState.month, -1);
    uiState.startDate = '';
    uiState.endDate = '';
    renderAccountingView(root, ctx);
  });
  root.querySelector('#acc-next-m')?.addEventListener('click', () => {
    uiState.month = Dates.shiftYM(uiState.month, 1);
    uiState.startDate = '';
    uiState.endDate = '';
    renderAccountingView(root, ctx);
  });
  root.querySelector('#acc-month-inp')?.addEventListener('change', (ev) => {
    const mVal = String(ev.target?.value || '').trim();
    if (Dates.ymToInt(mVal) !== null) {
      uiState.month = mVal;
      uiState.startDate = '';
      uiState.endDate = '';
      renderAccountingView(root, ctx);
    } else if (mVal) {
      showToast('فرمت ماه باید به شکل YYYY/MM باشد (مثلاً 1405/09).', 'warn');
    }
  });
  root.querySelector('#acc-apply-flt')?.addEventListener('click', () => {
    const mVal = root.querySelector('#acc-month-inp').value.trim();
    if (Dates.ymToInt(mVal) !== null) uiState.month = mVal;
    const sVal = root.querySelector('#acc-start-inp').value.trim();
    const eVal = root.querySelector('#acc-end-inp').value.trim();
    if (sVal && !Dates.isValidJalaliDate(sVal)) return showToast('تاریخ شروع شمسی معتبر نیست.', 'bad');
    if (eVal && !Dates.isValidJalaliDate(eVal)) return showToast('تاریخ پایان شمسی معتبر نیست.', 'bad');
    uiState.startDate = sVal;
    uiState.endDate = eVal;
    uiState.seller = root.querySelector('#acc-flt-seller').value;
    uiState.category = root.querySelector('#acc-flt-cat').value;
    uiState.supplier = root.querySelector('#acc-flt-sup').value;
    uiState.payMethod = root.querySelector('#acc-flt-pay').value;
    renderAccountingView(root, ctx);
  });
  root.querySelector('#acc-clear-flt')?.addEventListener('click', () => {
    uiState.startDate = '';
    uiState.endDate = '';
    uiState.seller = '';
    uiState.category = '';
    uiState.supplier = '';
    uiState.payMethod = '';
    renderAccountingView(root, ctx);
  });

  bindViewToggleEvents(root, 'accounting', () => renderAccountingView(root, ctx));

  root.querySelectorAll('[data-acc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.subTab = btn.dataset.accTab;
      renderAccountingView(root, ctx);
    });
  });

  const bodyEl = root.querySelector('#acc-tab-body');
  const shared = { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed, viewMode };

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

function renderSummaryTab(container, { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed }) {
  const prevYm = Dates.shiftYM(uiState.month, -1);
  const yoyYm = Dates.shiftYM(uiState.month, -12);
  const prevSummary = Calc.calculatePeriodSummary({ orders: state.orders, accData, omMap, cxMap, filters: { month: prevYm } });
  const yoySummary = Calc.calculatePeriodSummary({ orders: state.orders, accData, omMap, cxMap, filters: { month: yoyYm } });
  const monthly12 = Calc.calculateMonthlyNetProfit(state.orders, accData, omMap, cxMap, {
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
  const breakdown = Calc.buildProfitBreakdown(summary.rows, uiState.breakdownDim);
  const sortedBreakdown = [...breakdown.items].sort((a, b) => {
    const col = uiState.breakdownSortCol;
    const mul = uiState.breakdownSortDir === 'asc' ? 1 : -1;
    if (col === 'label') return a.label.localeCompare(b.label, 'fa') * mul;
    return ((a[col] || 0) - (b[col] || 0)) * mul;
  });
  const paySplit = Calc.buildPaymentMethodSplit(summary.rows);

  const canClose = hasPermission(role, 'acc.close');
  const canUnlock = hasPermission(role, 'acc.unlock');

  const deltaLabel = (cur, prev) => {
    if (!prev) return '—';
    const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
    return `${pct >= 0 ? '+' : ''}${faNumber(pct)}٪`;
  };
  const sortArrow = (col) =>
    uiState.breakdownSortCol === col ? (uiState.breakdownSortDir === 'asc' ? ' ▲' : ' ▼') : '';

  const periodSellerComm = Calc.calculateSellerCommissions(summary.rows, accData.settings).reduce(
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

    <div class="kpi-grid">
      <div class="kpi-card hero-kpi">
        <span class="kpi-label">فروش خالص</span>
        <strong class="kpi-value">${esc(fmt(summary.netSales, masked))}</strong>
        <span class="kpi-sub">${faNumber(summary.orderCount)} سفارش · مرجوعی: ${esc(fmt(summary.totalReturns, masked))}</span>
      </div>
      <div class="kpi-card ${displayFinalProfit >= 0 ? 'ok-bar' : 'bad-bar'}">
        <span class="kpi-label">سود خالص دوره</span>
        <strong class="kpi-value ${displayFinalProfit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(displayFinalProfit, masked, summary.estimatedCount > 0))}</strong>
        <span class="kpi-sub">حاشیه: <strong>${Money.formatPctFromBp(summary.marginBp)}</strong> · ${uiState.deductCommission ? 'با کسر پورسانت' : 'پیش از پورسانت'}</span>
      </div>
      <div class="kpi-card ${summary.ordersProfit >= 0 ? 'ok-bar' : 'bad-bar'}">
        <span class="kpi-label">سود سفارش‌ها</span>
        <strong class="kpi-value ${summary.ordersProfit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(summary.ordersProfit, masked, summary.estimatedCount > 0))}</strong>
        <span class="kpi-sub">قطعی: ${esc(fmt(summary.confirmedProfit, masked, false))}</span>
      </div>
      <div class="kpi-card warn-bar">
        <span class="kpi-label">هزینه‌های دوره</span>
        <strong class="kpi-value">${esc(fmt(summary.expensesTotal + summary.customerCostsTotal, masked))}</strong>
        <span class="kpi-sub">متفرقه: ${esc(fmt(summary.expensesTotal, masked))}</span>
      </div>
    </div>

    <div class="panel pad-sm no-print">
      <div class="toolbar justify-between">
        <span class="small muted">میانگین سود قطعی: <strong>${esc(fmt(curMonthly.avgProfitConfirmed, masked))}</strong> (${faNumber(curMonthly.confirmedCount)} سفارش)</span>
        <label class="small toolbar">
          <input type="checkbox" id="sum-deduct-comm" ${uiState.deductCommission ? 'checked' : ''} />
          کسر پورسانت (${esc(fmt(periodSellerComm, masked))})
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
              <strong class="kpi-value">${esc(fmt(summary.totalCommission, masked))}</strong>
              <span class="kpi-sub">مالیات و ارزش افزوده: ${esc(fmt(summary.totalTax + summary.totalVat, masked))}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">بهای خرید + ارسال و بسته‌بندی</span>
              <strong class="kpi-value">${esc(fmt(summary.totalBuy + summary.totalShipPack + summary.totalOtherOrderCosts, masked))}</strong>
              <span class="kpi-sub">خرید: ${esc(fmt(summary.totalBuy, masked))} · ارسال: ${esc(fmt(summary.totalShipPack, masked))}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">نقطه سربه‌سر ماهانه</span>
              <strong class="kpi-value">${esc(fmt(summary.breakEvenSales, masked))}</strong>
              <span class="kpi-sub">${summary.netSales >= summary.breakEvenSales ? '✅ از سربه‌سر عبور کرده‌اید' : '⏳ هنوز به سربه‌سر نرسیده'}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">پیش‌بینی پایان ماه</span>
              <strong class="kpi-value">${esc(fmt(summary.forecastSales, masked, true))}</strong>
              <span class="kpi-sub">سود پیش‌بینی: ${esc(fmt(summary.forecastProfit, masked, true))}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">مقایسه با ${esc(faMonth(prevYm))}</span>
              <strong class="kpi-value">${deltaLabel(summary.netSales, prevSummary.netSales)} فروش</strong>
              <span class="kpi-sub">سود: ${deltaLabel(summary.finalProfit, prevSummary.finalProfit)} · سال قبل: ${deltaLabel(summary.netSales, yoySummary.netSales)}</span>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">کنسلی و بیعانه‌های باز</span>
              <strong class="kpi-value">${faNumber(summary.cancelledCount)} کنسل · ${faNumber(summary.openDepositsCount)} بیعانه</strong>
              <span class="kpi-sub">بیعانه باز: ${esc(fmt(summary.openDepositsTotal, masked))}</span>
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
                            <strong>${esc(fmt(ps.sales, masked))}</strong>
                            <div class="${ps.profit >= 0 ? 'ok-text' : 'bad-text'}">سود: ${esc(fmt(ps.profit, masked))}</div>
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
          <div class="chip-bar">
            ${BREAKDOWN_DIMS.map(
              (d) => `<button type="button" class="chip ${uiState.breakdownDim === d.key ? 'active' : ''}" data-bd-dim="${esc(d.key)}">${esc(d.label)}</button>`
            ).join('')}
          </div>
          ${
            sortedBreakdown.length
              ? `<div class="table-wrap">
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
                            <td>${esc(fmt(row.sales, masked))}</td>
                            <td>${esc(fmt(row.buy, masked))}</td>
                            <td class="${row.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(row.profit, masked))}</strong></td>
                            <td>${Money.formatPctFromBp(row.marginBp)}</td>
                          </tr>`
                        )
                        .join('')}
                      <tr>
                        <td><strong>جمع کل</strong></td>
                        <td><strong>${faNumber(breakdown.totals.orders)}</strong></td>
                        <td><strong>${esc(fmt(breakdown.totals.sales, masked))}</strong></td>
                        <td><strong>${esc(fmt(breakdown.totals.buy, masked))}</strong></td>
                        <td class="${breakdown.totals.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(breakdown.totals.profit, masked))}</strong></td>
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
    renderSummaryTab(container, { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed });
  });

  container.querySelectorAll('[data-bd-dim]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.breakdownDim = btn.dataset.bdDim;
      renderSummaryTab(container, { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed });
    });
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
      renderSummaryTab(container, { ctx, state, summary, accData, omMap, cxMap, role, actor, masked, insights, isClosed });
    });
  });

  container.querySelectorAll('[data-pay-split]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = paySplit.find((g) => g.payKey === btn.dataset.paySplit);
      if (!group) return;
      openDialog({
        title: `سفارش‌های پرداخت «${group.label}» (${faNumber(group.ordersCount)} سفارش)`,
        html: `
          <div class="stack scroll-y-lg">
            ${group.rows
              .map(
                (r) => `
              <article class="order-card">
                <div class="order-card-top">
                  <div>
                    <strong>#${faNumber(r.order.code || r.orderId)} · ${esc(r.order.customerName)}</strong>
                    <div class="small muted">${esc(r.order.product)} · ${esc(r.order.date)}</div>
                  </div>
                  <div class="small">
                    <strong>${esc(fmt(r.netSales, masked))}</strong>
                    <div class="${r.profit >= 0 ? 'ok-text' : 'bad-text'}">سود: ${esc(fmt(r.profit, masked))}</div>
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
  const visibleRows = summary.rows.slice(0, uiState.ordersPageSize);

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
        <h3>🧾 سفارش‌های دوره (${faNumber(summary.rows.length)} سفارش · ${faNumber(missingRows.length)} ناقص)</h3>
        <div class="toolbar no-print">
          ${canMiss && missingRows.length ? `<button type="button" class="btn btn-gold btn-sm" id="ord-bulk-miss">⚡ تکمیل گروهی قیمت خرید (${faNumber(missingRows.length)})</button>` : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="ord-csv-btn">⬇️ خروجی CSV سفارش‌ها</button>' : ''}
        </div>
      </div>

      ${
        visibleRows.length
          ? viewMode === 'c'
            ? `<div class="u-card-grid">
                ${visibleRows
                  .map((r) => {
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
                      codeHtml: `<span class="u-code-pill">#${faNumber(r.order.code || r.orderId)}</span>`,
                      titleHtml: esc(r.order.customerName),
                      statusHtml: statusPill,
                      metaItems: [
                        `<span>📅 ${esc(r.order.date)}</span>`,
                        `<span>💳 ${esc(PAY_LABEL[r.payKey] || r.payKey)}</span>`,
                      ],
                      highlightHtml: `<span>👞 ${esc(r.order.product)}</span>`,
                      financeHtml: `
                        <div class="pay-inline-grid small">
                          <span>فروش خالص: <strong>${esc(fmt(r.netSales || r.gross, masked))}</strong></span>
                          <span>خرید + ارسال: <strong>${esc(fmt(r.totalCosts, masked, r.isEstimated))}</strong></span>
                          <span>سود: <strong class="${r.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(r.profit, masked, r.isEstimated))}</strong></span>
                        </div>
                        ${pay ? `<div class="toolbar gap-xs mt-1">${renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: true })}</div>` : ''}
                      `,
                    });
                  })
                  .join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead>
                    <tr>
                      <th>سفارش</th><th>مشتری / محصول</th><th class="col-hide-sm">پرداخت</th>
                      <th>فروش / تسویه</th><th class="col-hide-sm">خرید + ارسال</th><th class="col-hide-sm">کمیسیون / مالیات</th><th>سود سفارش</th><th>وضعیت</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${visibleRows
                      .map((r) => {
                        const pay = r.paymentStatus;
                        const statusPill = r.cancelled
                          ? '<span class="pill pill-bad">کنسل</span>'
                          : r.depositOnly
                            ? '<span class="pill pill-warn">فقط بیعانه</span>'
                            : r.missingBuy
                              ? '<span class="pill pill-warn">⚠ ناقص · ≈ تخمینی</span>'
                              : '<span class="pill pill-ok">قطعی</span>';
                        return `<tr class="${canEdit ? 'acc-clickable-row' : ''}" data-of-id="${esc(r.orderId)}">
                          <td><strong>#${faNumber(r.order.code || r.orderId)}</strong><div class="small muted">${esc(r.order.date)}</div></td>
                          <td>
                            <strong>${esc(r.order.customerName)}</strong>
                            <div class="small muted">${esc(r.order.product)}</div>
                          </td>
                          <td class="col-hide-sm small">${esc(PAY_LABEL[r.payKey] || r.payKey)}</td>
                          <td>
                            <strong>${esc(fmt(r.netSales || r.gross, masked))}</strong>
                            ${pay?.hasRemaining ? `<div class="small bad-text">مانده: ${esc(fmt(pay.remaining, masked))}</div>` : ''}
                          </td>
                          <td class="col-hide-sm">${esc(fmt(r.totalCosts, masked, r.isEstimated))}</td>
                          <td class="col-hide-sm small muted">${esc(fmt(r.commission + r.tax + r.vat, masked))}</td>
                          <td class="${r.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(r.profit, masked, r.isEstimated))}</strong></td>
                          <td>${statusPill}</td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
          : '<div class="empty-state">سفارشی در این دوره و فیلتر وجود ندارد.</div>'
      }

      ${
        summary.rows.length > visibleRows.length
          ? `<div class="toolbar justify-center mt-2">
               <button type="button" class="btn btn-sm" id="ord-load-more">نمایش بیشتر (${faNumber(summary.rows.length - visibleRows.length)} باقی‌مانده)</button>
             </div>`
          : ''
      }
    </div>
  `;

  if (canEdit) {
    container.querySelectorAll('[data-of-id]').forEach((tr) => {
      tr.addEventListener('click', () => openOrderFinancialModal(ctx, tr.dataset.ofId));
    });
  }

  container.querySelector('#ord-bulk-miss')?.addEventListener('click', () => {
    openBulkMissingBuyModal(ctx, missingRows, actor);
  });
  container.querySelector('#ord-warn-bulk-miss')?.addEventListener('click', () => {
    openBulkMissingBuyModal(ctx, missingRows, actor);
  });

  container.querySelector('#ord-load-more')?.addEventListener('click', () => {
    uiState.ordersPageSize += 50;
    renderOrdersTab(container, { ctx, summary, role, actor, masked, viewMode });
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

  container.innerHTML = `
    <!-- بودجه ماهانه دسته‌ها -->
    <div class="panel">
      <div class="panel-header">
        <h3>🎯 بودجه ماهانه دسته‌های هزینه</h3>
        <div class="toolbar no-print">
          ${canAdd ? '<button type="button" class="btn btn-primary btn-sm" id="exp-add-btn">＋ ثبت هزینه جدید</button>' : ''}
          <button type="button" class="btn btn-sm" id="exp-bin-btn">🗑️ سطل بازیافت (${faNumber(deletedList.length)})</button>
          ${canCsv ? '<button type="button" class="btn btn-sm" id="exp-csv-btn">⬇️ خروجی CSV هزینه‌ها</button>' : ''}
        </div>
      </div>
      <div class="kpi-grid">
        ${Object.entries(budgets)
          .filter(([, lim]) => Number(lim) > 0)
          .map(([catKey, lim]) => {
            const spent = summary.expensesByCategory[catKey] || 0;
            const pct = Math.min(100, Math.round((spent / lim) * 100));
            const over = spent > lim;
            const cat = EXP_MAP[catKey] || { label: catKey, icon: '🧾' };
            return `<div class="kpi-card ${over ? 'bad-bar' : ''}">
              <span class="kpi-label">${esc(cat.icon)} ${esc(cat.label)}</span>
              <strong class="kpi-value ${over ? 'bad-text' : ''}">${esc(fmt(spent, masked))}</strong>
              <span class="kpi-sub">بودجه: ${esc(fmt(lim, masked))} (${faNumber(Math.round((spent / lim) * 100))}٪)</span>
              <progress class="budget-progress ${over ? 'over' : ''}" value="${pct}" max="100"></progress>
            </div>`;
          })
          .join('')}
      </div>
    </div>

    ${
      uiState.showRecycleBin
        ? `<div class="panel">
            <div class="panel-header"><h3>🗑️ سطل بازیافت هزینه‌های حذف‌شده</h3></div>
            ${
              deletedList.length
                ? `<div class="table-wrap">
                    <table class="u-list-table">
                      <thead><tr><th>تاریخ</th><th>دسته</th><th>توضیح</th><th>مبلغ</th><th>بازیابی</th></tr></thead>
                      <tbody>
                        ${deletedList
                          .map((e) => `<tr>
                            <td class="small">${esc(e.date)}</td>
                            <td>${esc(EXP_MAP[e.type]?.label || e.type)}</td>
                            <td>${esc(e.note)}</td>
                            <td>${esc(fmt(e.amount, masked))}</td>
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

    <div class="panel">
      <div class="panel-header">
        <h3>💸 لیست هزینه‌های دوره (${faNumber(summary.expenseItems.length)} مورد · جمع: ${esc(fmt(summary.expensesTotal, masked))})</h3>
      </div>
      ${
        summary.expenseItems.length
          ? viewMode === 'c'
            ? `<div class="u-card-grid">
                ${summary.expenseItems
                  .map((e) => {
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
                      financeHtml: `<strong class="u-ord-amount">${esc(fmt(e.effectiveAmount, masked))}</strong>`,
                      actionsHtml: `
                        <div class="toolbar gap-xs no-print">
                          ${e.receiptImg ? `<button type="button" class="btn btn-sm" data-exp-img="${esc(e.id)}">🖼️ رسید</button>` : ''}
                          ${canAdd && e.recur?.every && e.recur.every !== 'none' ? `<button type="button" class="btn btn-sm" data-exp-skip="${esc(e.id)}" data-exp-ym="${esc(e.effectiveYm)}">استثنای این ماه</button>` : ''}
                          ${canAdd ? `<button type="button" class="btn btn-sm btn-danger" data-exp-del="${esc(e.id)}">حذف</button>` : ''}
                        </div>
                      `,
                    });
                  })
                  .join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="u-list-table">
                  <thead><tr><th>تاریخ</th><th>دسته</th><th>شرح</th><th class="col-hide-sm">تکرار</th><th>مبلغ مؤثر</th><th class="col-hide-sm">رسید</th><th class="no-print">عملیات</th></tr></thead>
                  <tbody>
                    ${summary.expenseItems
                      .map((e) => {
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
                          <td><strong>${esc(fmt(e.effectiveAmount, masked))}</strong></td>
                          <td class="col-hide-sm">${e.receiptImg ? `<button type="button" class="btn btn-sm" data-exp-img="${esc(e.id)}">🖼️ رسید</button>` : '—'}</td>
                          <td class="no-print">
                            <div class="toolbar gap-xs">
                              ${canAdd && e.recur?.every && e.recur.every !== 'none' ? `<button type="button" class="btn btn-sm" data-exp-skip="${esc(e.id)}" data-exp-ym="${esc(e.effectiveYm)}">استثنای این ماه</button>` : ''}
                              ${canAdd ? `<button type="button" class="btn btn-sm btn-danger" data-exp-del="${esc(e.id)}">حذف</button>` : ''}
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
          : '<div class="empty-state">هزینه‌ای برای این دوره ثبت نشده است.</div>'
      }
    </div>
  `;

  container.querySelector('#exp-bin-btn')?.addEventListener('click', () => {
    uiState.showRecycleBin = !uiState.showRecycleBin;
    renderExpensesTab(container, { summary, accData, role, actor, masked, viewMode });
  });

  container.querySelectorAll('[data-exp-restore]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.restoreExpense(btn.dataset.expRestore, actor);
        showToast('هزینه از سطل بازیافت بازگردانی شد.', 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
    });
  });

  container.querySelectorAll('[data-exp-skip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        accRepo.skipExpenseMonth(btn.dataset.expSkip, btn.dataset.expYm, actor);
        showToast(`هزینه برای ماه ${faNumber(btn.dataset.expYm)} استثنا شد.`, 'ok');
      } catch (err) {
        showToast(err.message, 'bad');
      }
    });
  });

  container.querySelectorAll('[data-exp-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openInAppConfirm({
        title: 'حذف نرم هزینه',
        message: 'این هزینه به سطل بازیافت منتقل می‌شود و هر زمان می‌توانید آن را بازگردانی کنید.',
        confirmLabel: 'انتقال به سطل بازیافت',
        danger: true,
        onConfirm() {
          accRepo.softDeleteExpense(btn.dataset.expDel, actor);
          showToast('هزینه به سطل بازیافت منتقل شد.', 'ok');
        },
      });
    });
  });

  container.querySelectorAll('[data-exp-img]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = accData.expenses.find((x) => x.id === btn.dataset.expImg);
      const check = Validator.validateReceiptDataUrl(found?.receiptImg);
      const safeReceipt = check.ok ? safeImageDataUrl(check.value) : '';
      if (!safeReceipt) return showToast('تصویر رسید معتبر نیست.', 'bad');
      openDialog({
        title: 'تصویر رسید هزینه',
        html: `<img src="${esc(safeReceipt)}" alt="تصویر رسید هزینه" class="lightbox-img" />`,
      });
    });
  });

  container.querySelector('#exp-add-btn')?.addEventListener('click', () => {
    let receiptDataUrl = '';
    openDialog({
      title: 'ثبت هزینه متفرقه جدید',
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

        body.querySelector('#exp-new-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            const titleVal = body.querySelector('#ex-title').value.trim();
            const noteVal = body.querySelector('#ex-note').value.trim();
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

function renderSettingsTab(container, { accData, summary, role, actor }) {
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
        <div class="panel-header"><h3>🔐 پشتیبان‌گیری امضادار (SHA-256) و رمزنگاری AES-GCM</h3></div>
        ${
          canBackup
            ? `<div class="view-container gap-sm">
                 <p class="small muted">فایل پشتیبان با امضای SHA-256 تولید می‌شود؛ در صورت دستکاری یا خرابی فایل، هنگام بازیابی خودکار رد می‌شود. اگر گذرواژه وارد کنید، فایل با رمزنگاری استاندارد AES-256-GCM قفل می‌شود.</p>
                 <div class="field">
                   <label for="bk-pass">گذرواژه رمزنگاری (اختیاری)</label>
                   <input class="input ltr" id="bk-pass" type="password" placeholder="خالی = بدون رمز (فقط امضای SHA-256)" />
                 </div>
                 <button type="button" class="btn btn-primary" id="acc-export-bk">⬇️ دانلود پشتیبان امضادار JSON</button>
                 <hr class="divider" />
                 <div class="field">
                   <label for="acc-import-file">بازیابی فایل پشتیبان (با بررسی امضا و پیش‌نمایش)</label>
                   <input type="file" id="acc-import-file" accept=".json,application/json" />
                 </div>
               </div>`
            : '<div class="empty-state">مجوز پشتیبان‌گیری مالی (acc.backup) فعال نیست.</div>'
        }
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

  container.querySelector('#acc-export-bk')?.addEventListener('click', async () => {
    try {
      const pass = container.querySelector('#bk-pass')?.value || '';
      const json = await BackupCrypto.createSignedBackup(accRepo.exportSnapshot(), pass);
      downloadBlob(`emperor-accounting-backup-${toJalaliISO().replace(/\//g, '-')}.json`, json, 'application/json;charset=utf-8');
      showToast(pass ? 'پشتیبان رمزنگاری‌شده AES-GCM + SHA-256 آماده شد.' : 'پشتیبان امضادار SHA-256 آماده شد.', 'ok');
    } catch (err) {
      showToast(err.message, 'bad');
    }
  });

  container.querySelector('#acc-import-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      showToast('حجم فایل پشتیبان حسابداری نباید بیش از ۲۰ مگابایت باشد.', 'bad');
      ev.target.value = '';
      return;
    }
    try {
      const raw = await file.text();
      const pass = container.querySelector('#bk-pass')?.value || '';
      const verified = await BackupCrypto.verifyAndParseBackup(raw, pass);
      const p = verified.preview;
      openInAppConfirm({
        title: 'پیش‌نمایش و تأیید بازیابی پشتیبان امضادار',
        message: `امضای SHA-256 تأیید شد! محتوای فایل: ${faNumber(p.orderFinCount)} عدد سفارش، ${faNumber(p.expensesCount)} هزینه، ${faNumber(p.suppliersCount)} تأمین‌کننده، ${faNumber(p.chequesCount)} چک، ${faNumber(p.journalCount)} سند دستی، ${faNumber(p.periodsCount)} دوره مالی. بازیابی انجام شود؟`,
        confirmLabel: '♻️ بازیابی قطعی',
        onConfirm() {
          accRepo.replaceFromVerifiedBackup(verified.data, actor);
          showToast('پشتیبان حسابداری با موفقیت بازیابی شد.', 'ok');
        },
      });
    } catch (err) {
      showToast(err.message, 'bad');
    }
    ev.target.value = '';
  });
}
