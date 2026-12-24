/**
 * صفحه‌ی «محصولات» — ۴ تب ساده، موبایل ۳۶۰px، بارگذاری تنبل (Lazy)
 * بدون style inline، بدون کتابخانه خارجی یا درخواست شبکه، نمودارها با SVG خالص
 */
import { esc, hasPermission } from '../core/security.js';
import { faNumber, toFaDigits, toJalaliISO } from '../core/jalali.js';
import { accRepo, getAccountingContextHelpers, Money, PAYMENT_METHOD_KEYS } from '../core/accountingEngine.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import {
  buildProductStats,
  clearProductStatsCache,
  fmtShortMoney,
  normalizeJalaliDate,
  normalizeProductText,
  parseProduct,
  resolveCatalogCostAtDate,
  resolveCatalogPriceAtDate,
  suggestFuzzyMerges,
  suggestModelNames,
} from './productsEngine.js';
import {
  loadCatalog,
  getCatalogVersion,
  getCostDiffPreview,
  upsertCatalogItem,
  addCostHistoryEntry,
  addPriceHistoryEntry,
  mergeCatalogItems,
  getLastBulkUpdateInfo,
  undoLastBulkUpdate,
  buildInitialCatalogSuggestions,
  validatePriceInput,
  importCatalogSeed,
} from './productsCatalog.js';
import {
  openFullProductEditModal,
  openBulkPriceUpdateModal,
} from './productsEditModal.js';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  getLowStockVariants,
  getTotalProductStock,
  matchesProductSearch,
} from './productsVariants.js';
import { openVariantsAndStockModal } from './productsVariantModal.js';
import { openProductPhotosModal } from './productPhotosPanel.js';
import { fetchProductCovers, fetchProductPhotoBlobUrl } from '../services/productPhotosApi.js';

let productCoverMap = {};
let productCoversFetched = false;

const PAGE_SIZE = 30;
const RANGE_OPTIONS = Object.freeze([
  { key: 'today', label: 'امروز' },
  { key: '7d', label: '۷ روز' },
  { key: 'this_month', label: 'این ماه' },
  { key: 'last_month', label: 'ماه قبل' },
  { key: 'this_year', label: 'امسال' },
  { key: 'all', label: 'همه' },
]);

const uiState = {
  tab: 'stats',
  range: 'this_month',
  includePending: true,
  paymentMethod: 'all',
  search: '',
  category: 'all',
  supplier: 'all',
  color: 'all',
  modelFilter: 'all',
  sort: 'qty',
  pageLimit: PAGE_SIZE,
};

export function resetProductsUiState() {
  uiState.tab = 'stats';
  uiState.range = 'this_month';
  uiState.includePending = true;
  uiState.paymentMethod = 'all';
  uiState.search = '';
  uiState.category = 'all';
  uiState.supplier = 'all';
  uiState.color = 'all';
  uiState.modelFilter = 'all';
  uiState.sort = 'qty';
  uiState.pageLimit = PAGE_SIZE;
}

function getColorsFromState(state) {
  return Array.isArray(state?.lists?.colors) ? state.lists.colors : [];
}

function getActor(state) {
  return state?.settings?.operatorName || 'کاربر';
}

function renderDeltaBadge(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '';
  if (pct === 0) return '<span class="pill pill-muted">بدون تغییر</span>';
  const cls = pct > 0 ? 'pill-ok' : 'pill-bad';
  const arrow = pct > 0 ? '↑' : '↓';
  return `<span class="pill ${cls}">${arrow} ${faNumber(Math.abs(pct))}٪</span>`;
}

function renderSvgMonthlyChart(monthlyTrend, { valueKey = 'qty', labelPrefix = '' } = {}) {
  const data = (monthlyTrend || []).slice(-12);
  if (!data.length) {
    return '<div class="small muted prod-empty-note">داده ماهانه‌ای برای نمایش نمودار نیست.</div>';
  }
  const w = 320;
  const h = 112;
  const padX = 10;
  const padTop = 14;
  const padBot = 24;
  const chartW = w - padX * 2;
  const chartH = h - padTop - padBot;
  const maxVal = Math.max(1, ...data.map((d) => Number(d[valueKey] || 0)));
  const slotW = chartW / data.length;
  const barW = Math.max(8, Math.min(24, slotW * 0.62));

  const bars = data.map((d, idx) => {
    const val = Math.max(0, Number(d[valueKey] || 0));
    const bh = Math.max(val > 0 ? 3 : 0, Math.round((val / maxVal) * chartH));
    const x = Math.round(padX + idx * slotW + (slotW - barW) / 2);
    const y = Math.round(padTop + chartH - bh);
    const shortYm = toFaDigits(String(d.ym || '').slice(2));
    return `
      <g>
        <rect class="prod-svg-bar" x="${x}" y="${y}" width="${Math.round(barW)}" height="${bh}" rx="3"></rect>
        <text class="prod-svg-lbl" x="${Math.round(x + barW / 2)}" y="${h - 6}" text-anchor="middle">${esc(shortYm)}</text>
      </g>`;
  }).join('');

  return `
    <div class="prod-chart-wrap" aria-label="${esc(labelPrefix || 'نمودار ماهانه')}">
      <svg class="prod-svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(labelPrefix || 'روند ماهانه')}">
        <line class="prod-svg-axis" x1="${padX}" y1="${padTop + chartH}" x2="${w - padX}" y2="${padTop + chartH}"></line>
        ${bars}
      </svg>
    </div>`;
}

function renderBreakdownBars(obj, maxRows = 8) {
  const entries = Object.entries(obj || {})
    .filter(([k]) => k && k !== 'نامشخص')
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxRows);
  if (!entries.length) return '<div class="small muted">داده‌ای ثبت نشده.</div>';
  const max = entries[0][1] || 1;
  return `<div class="prod-bar-list">${entries.map(([lbl, cnt]) => {
    const pct = Math.max(4, Math.round((cnt / max) * 100));
    return `
      <div class="prod-bar-row">
        <span class="prod-bar-lbl">${esc(toFaDigits(lbl))}</span>
        <progress class="bar-progress" value="${pct}" max="100"></progress>
        <span class="prod-bar-val">${faNumber(cnt)}</span>
      </div>`;
  }).join('')}</div>`;
}

function formatDiffLine(prevObj, nextCost, fromDate) {
  const nextVal = Money.roundMoney(nextCost);
  if (!prevObj) {
    return `قبلی: ثبت‌نشده → جدید: ${fmtShortMoney(nextVal)}`;
  }
  const delta = nextVal - prevObj.cost;
  const pct = prevObj.cost > 0 ? Math.round((delta / prevObj.cost) * 100) : 0;
  const sign = pct > 0 ? '+' : '';
  const today = normalizeJalaliDate(toJalaliISO());
  const ref = normalizeJalaliDate(fromDate) || today;
  const backWarn = ref < today ? ' · هشدار: سود سفارش‌های از این تاریخ دوباره محاسبه می‌شود.' : '';
  return `قبلی: ${fmtShortMoney(prevObj.cost)} (از ${toFaDigits(prevObj.from)}) → جدید: ${fmtShortMoney(nextVal)} (${sign}${faNumber(pct)}٪)${backWarn}`;
}

/**
 * پنجره‌ی کوچک ثبت سریع محصول / قیمت خرید (حداکثر ۴ فیلد اصلی)
 * قابل استفاده هم از تب «قیمت» محصولات و هم از بخش حسابداری
 */
export function openQuickProductPriceModal(ctx, { initialKey = '', initialName = '', onSaved = null } = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || {};
  if (!hasPermission(role, 'accounting.edit')) {
    showToast('برای ویرایش قیمت خرید دسترسی accounting.edit لازم است.', 'warn');
    return;
  }
  const accData = accRepo.getData();
  const catalog = loadCatalog(accData);
  const activeItems = catalog.filter((x) => x && x.active !== false);
  const today = normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const actor = getActor(state);
  const initialItem = initialKey
    ? activeItems.find((x) => x.key === initialKey || x.id === initialKey) || null
    : null;
  const initialLabel = initialItem?.name || initialName || String(initialKey || '').replace(/^(model|code|generic|bag):/, '');

  const dlOptions = activeItems.map((x) => `<option value="${esc(x.name)}"></option>`).join('');

  openDialog({
    title: 'ثبت سریع قیمت محصول',
    bottomSheet: true,
    html: `
      <form id="qp-form" class="prod-modal-form">
        <div class="field">
          <label for="qp-product">نام محصول</label>
          <input class="input" id="qp-product" list="qp-product-list" placeholder="مثلاً بوفالو یا 151 f" value="${esc(initialLabel)}" required />
          <datalist id="qp-product-list">${dlOptions}</datalist>
        </div>
        <div class="field">
          <label for="qp-cost">قیمت خرید (تومان)</label>
          <input class="input ltr" id="qp-cost" inputmode="numeric" placeholder="مثلاً 380000" required />
          <div class="small muted prod-prev-line" id="qp-prev-line"></div>
        </div>
        <div class="field">
          <label for="qp-price">قیمت فروش (اختیاری)</label>
          <input class="input ltr" id="qp-price" inputmode="numeric" placeholder="اختیاری" />
        </div>
        <div class="field">
          <label for="qp-from">از تاریخ</label>
          <input class="input ltr" id="qp-from" value="${esc(today)}" placeholder="1405/09/13" / data-jalali-date>
        </div>
        <details class="prod-more-details">
          <summary>جزئیات بیشتر ▾</summary>
          <div class="prod-more-grid">
            <div class="field">
              <label for="qp-cat">دسته</label>
              <input class="input" id="qp-cat" value="${esc(initialItem?.category || 'کفش')}" />
            </div>
            <div class="field">
              <label for="qp-sup">تأمین‌کننده</label>
              <input class="input" id="qp-sup" value="${esc(initialItem?.supplier || '')}" />
            </div>
            <div class="field">
              <label for="qp-note">یادداشت</label>
              <input class="input" id="qp-note" placeholder="دلیل تغییر قیمت" />
            </div>
          </div>
        </details>
        <div class="prod-modal-actions">
          <button type="submit" class="btn btn-primary prod-btn-lg">ذخیره</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const nameInp = body.querySelector('#qp-product');
      const costInp = body.querySelector('#qp-cost');
      const fromInp = body.querySelector('#qp-from');
      const prevEl = body.querySelector('#qp-prev-line');

      const findMatch = () => {
        const val = (nameInp.value || '').trim();
        if (!val) return null;
        return activeItems.find((x) => x.name === val || x.key === val) || null;
      };

      const updatePrevLine = () => {
        const match = findMatch() || (initialItem && (nameInp.value || '').trim() === initialItem.name ? initialItem : null);
        const refDate = normalizeJalaliDate(fromInp.value) || today;
        const prevCost = match ? resolveCatalogCostAtDate(match, refDate) : null;
        const parsedCost = validatePriceInput(costInp.value, { required: false });
        if (parsedCost.ok && parsedCost.value) {
          prevEl.textContent = formatDiffLine(prevCost, parsedCost.value, refDate);
        } else if (prevCost) {
          prevEl.textContent = `قبلی: ${fmtShortMoney(prevCost.cost)} (از ${toFaDigits(prevCost.from)})`;
        } else {
          prevEl.textContent = 'قبلی: هنوز قیمت خرید ثبت نشده است.';
        }
      };

      nameInp.addEventListener('input', updatePrevLine);
      costInp.addEventListener('input', updatePrevLine);
      fromInp.addEventListener('input', updatePrevLine);
      updatePrevLine();

      body.querySelector('#qp-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const prodName = (nameInp.value || '').trim();
        if (!prodName) {
          showToast('نام محصول را وارد کنید.', 'bad');
          return;
        }
        const costCheck = validatePriceInput(costInp.value, { required: true });
        if (!costCheck.ok) {
          showToast(costCheck.error, 'bad');
          return;
        }
        const priceCheck = validatePriceInput(body.querySelector('#qp-price').value, { required: false });
        if (!priceCheck.ok) {
          showToast(priceCheck.error, 'bad');
          return;
        }
        const fromDate = normalizeJalaliDate(fromInp.value) || today;
        const cat = (body.querySelector('#qp-cat').value || 'کفش').trim();
        const sup = (body.querySelector('#qp-sup').value || '').trim();
        const note = (body.querySelector('#qp-note').value || '').trim();

        const existing = findMatch();
        const item = existing || upsertCatalogItem({
          key: initialKey && prodName === initialLabel ? initialKey : undefined,
          name: prodName,
          category: cat,
          supplier: sup,
          note,
        }, { actor });

        if (existing && (sup !== (existing.supplier || '') || cat !== (existing.category || ''))) {
          upsertCatalogItem({ ...existing, supplier: sup, category: cat }, { actor });
        }

        const { prev } = addCostHistoryEntry(item.id, { cost: costCheck.value, from: fromDate, note, actor });
        if (priceCheck.value) {
          addPriceHistoryEntry(item.id, { price: priceCheck.value, from: fromDate, note, actor });
        }
        showToast(prev ? 'قیمت جدید ثبت شد.' : 'محصول و قیمت خرید ذخیره شد.', 'ok');
        close();
        if (typeof onSaved === 'function') onSaved(item);
      });
    },
  });
}

function openProductDrawer(ctx, prod, { canViewMoney, canEdit, onChanged }) {
  const state = ctx.store.getState();
  const accData = accRepo.getData();
  const catalog = loadCatalog(accData);
  const catItem = catalog.find((x) => x.key === prod.key || x.id === prod.catalogId) || null;
  const today = normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const actor = getActor(state);

  const monthSeries = Object.entries(prod.byMonth || {})
    .filter(([k]) => k !== 'نامشخص')
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, qty]) => ({ ym, qty }));

  const costHist = Array.isArray(catItem?.costHistory) ? [...catItem.costHistory].reverse() : [];
  const priceHist = Array.isArray(catItem?.priceHistory) ? [...catItem.priceHistory].reverse() : [];

  const moneyHtml = canViewMoney ? `
    <div class="prod-drawer-kpis">
      <div class="prod-mini-kpi"><span>درآمد</span><strong>${esc(fmtShortMoney(prod.revenue))}</strong></div>
      <div class="prod-mini-kpi"><span>میانگین</span><strong>${esc(fmtShortMoney(prod.avgPrice))}</strong></div>
      <div class="prod-mini-kpi"><span>خرید فعلی</span><strong>${prod.currentCost !== null ? esc(fmtShortMoney(prod.currentCost)) : 'نامشخص'}</strong></div>
      <div class="prod-mini-kpi"><span>سود کل</span><strong>${prod.grossProfitKnown !== null ? esc(fmtShortMoney(prod.grossProfitKnown)) : 'نامشخص'}</strong></div>
    </div>` : '';

  const costHistHtml = canViewMoney ? `
    <section class="prod-drawer-sec">
      <h4>سوابق قیمت خرید</h4>
      ${costHist.length
        ? `<div class="prod-hist-list">${costHist.map((h) => `
            <div class="prod-hist-row">
              <strong>${esc(fmtShortMoney(h.cost))}</strong>
              <span class="small muted">از ${esc(toFaDigits(h.from))} · ${esc(h.by || 'کاربر')}</span>
            </div>`).join('')}</div>`
        : '<div class="small muted">هنوز قیمت خریدی ثبت نشده است.</div>'}
      ${canEdit ? `
        <form id="dr-cost-form" class="prod-inline-form">
          <input class="input ltr" id="dr-cost-val" inputmode="numeric" placeholder="قیمت خرید جدید (تومان)" required />
          <input class="input ltr" id="dr-cost-date" value="${esc(today)}" placeholder="1405/09/13" / data-jalali-date>
          <button type="submit" class="btn btn-primary btn-sm">ثبت قیمت</button>
          <div class="small muted prod-prev-line" id="dr-cost-preview"></div>
        </form>` : ''}
    </section>
    ${priceHist.length ? `
    <section class="prod-drawer-sec">
      <h4>سوابق قیمت فروش کاتالوگ</h4>
      <div class="prod-hist-list">${priceHist.map((h) => `
        <div class="prod-hist-row">
          <strong>${esc(fmtShortMoney(h.price))}</strong>
          <span class="small muted">از ${esc(toFaDigits(h.from))}</span>
        </div>`).join('')}</div>
    </section>` : ''}` : '';

  const ordersPreview = (prod.sampleOrders || []).slice(0, 10);

  const variantsList = Array.isArray(catItem?.variants) ? catItem.variants.filter((v) => v && v.active !== false) : [];
  const lowThr = Number.isInteger(catItem?.lowStockThreshold) ? catItem.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD;
  const variantsHtml = variantsList.length ? `
    <section class="prod-drawer-sec">
      <div class="prod-sec-head">
        <h4>موجودی و بارکد تنوع‌ها (${faNumber(variantsList.length)})</h4>
        ${catItem?.source === 'linked' ? '<span class="pill pill-info">متصل (به‌زودی)</span>' : ''}
      </div>
      <div class="prod-hist-list">${variantsList.slice(0, 12).map((v) => `
        <div class="prod-hist-row">
          <strong>${esc(v.label || 'پیش‌فرض')}</strong>
          <span class="small ${(Number(v.stock) || 0) <= lowThr ? 'bad-text' : 'muted'}">
            موجودی: ${faNumber(v.stock || 0)}${v.barcode ? ` · ${esc(v.barcode)}` : ''}
          </span>
        </div>`).join('')}
        ${variantsList.length > 12 ? `<div class="small muted">و ${faNumber(variantsList.length - 12)} ترکیب دیگر...</div>` : ''}
      </div>
    </section>` : '';

  openDialog({
    title: `${prod.name} (${faNumber(prod.qty)} عدد)`,
    bottomSheet: true,
    html: `
      <div class="prod-drawer">
        ${moneyHtml}
        <section class="prod-drawer-sec">
          <h4>روند فروش ماهانه</h4>
          ${renderSvgMonthlyChart(monthSeries, { valueKey: 'qty', labelPrefix: 'فروش ماهانه' })}
        </section>
        <section class="prod-drawer-sec">
          <h4>تفکیک سایز</h4>
          ${renderBreakdownBars(prod.bySize, 10)}
        </section>
        <section class="prod-drawer-sec">
          <h4>تفکیک رنگ</h4>
          ${renderBreakdownBars(prod.byColor, 8)}
        </section>
        ${Array.isArray(prod.variantSales) && prod.variantSales.length ? `
        <section class="prod-drawer-sec">
          <h4>فروش به تفکیک تنوع (رنگ × سایز)</h4>
          <div class="table-wrap">
            <table class="prod-price-table">
              <thead>
                <tr>
                  <th>رنگ</th>
                  <th>سایز</th>
                  <th>تعداد فروش</th>
                </tr>
              </thead>
              <tbody>
                ${prod.variantSales.slice(0, 30).map((vs) => `
                  <tr>
                    <td>${esc(vs.color || 'نامشخص')}</td>
                    <td>${esc(toFaDigits(vs.size || 'نامشخص'))}</td>
                    <td><strong>${faNumber(vs.qty || 0)}</strong></td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
          ${prod.variantSales.length > 30 ? `<div class="small muted">و ${faNumber(prod.variantSales.length - 30)} ترکیب دیگر...</div>` : ''}
        </section>` : ''}
        <section class="prod-drawer-sec">
          <h4>۵ شهر برتر</h4>
          ${renderBreakdownBars(prod.byCity, 5)}
        </section>
        <section class="prod-drawer-sec">
          <h4>تأمین‌کننده‌ها و فروشنده‌ها</h4>
          <div class="prod-two-col">
            <div><strong class="small">تأمین‌کننده</strong>${renderBreakdownBars(prod.bySupplier, 5)}</div>
            <div><strong class="small">فروشنده</strong>${renderBreakdownBars(prod.bySeller, 5)}</div>
          </div>
        </section>
        ${variantsHtml}
        ${costHistHtml}
        <section class="prod-drawer-sec">
          <div class="prod-sec-head">
            <h4>سفارش‌های اخیر</h4>
            <div class="prod-action-row">
              <button type="button" class="btn btn-sm" id="dr-photos-prod">📷 عکس‌ها</button>
              ${canEdit ? '<button type="button" class="btn btn-sm" id="dr-variants-prod">🎨 تنوع و موجودی</button>' : ''}
              ${canEdit ? '<button type="button" class="btn btn-sm" id="dr-edit-prod">✏️ ویرایش کامل</button>' : ''}
              <button type="button" class="btn btn-sm btn-soft" id="dr-see-orders">دیدن سفارش‌ها</button>
            </div>
          </div>
          ${ordersPreview.length
            ? `<div class="prod-ord-list">${ordersPreview.map((o) => `
                <div class="prod-ord-row">
                  <div>
                    <strong>${esc(o.customerName || 'مشتری')}</strong>
                    <div class="small muted">${esc(toFaDigits(o.date))} · ${esc(o.product)}</div>
                  </div>
                  ${canViewMoney ? `<div class="prod-ord-money">
                    <span>${esc(fmtShortMoney(o.amount))}</span>
                    ${o.profit !== null ? `<small class="${o.profit >= 0 ? 'ok-text' : 'bad-text'}">سود: ${esc(fmtShortMoney(o.profit))}</small>` : '<small class="muted">سود: نامشخص</small>'}
                  </div>` : ''}
                </div>`).join('')}</div>`
            : '<div class="small muted">سفارشی در این بازه نیست.</div>'}
        </section>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#dr-photos-prod')?.addEventListener('click', () => {
        openProductPhotosModal(ctx, {
          productKey: catItem?.key || prod.key,
          productName: catItem?.name || prod.name,
          productCode: catItem?.code || prod.code,
          onChanged: () => {
            productCoversFetched = false;
            onChanged?.();
          },
        });
      });
      body.querySelector('#dr-variants-prod')?.addEventListener('click', () => {
        close();
        openVariantsAndStockModal(ctx, {
          item: catItem,
          seed: { key: prod.key, name: prod.name, category: prod.category, code: prod.code },
          onSaved: onChanged,
        });
      });
      body.querySelector('#dr-edit-prod')?.addEventListener('click', () => {
        close();
        openFullProductEditModal(ctx, {
          item: catItem,
          initialName: catItem?.name || prod.name,
          initialKey: catItem?.key || prod.key,
          initialCategory: catItem?.category || prod.category,
          initialCode: catItem?.code || prod.code,
          onSaved: onChanged,
        });
      });
      body.querySelector('#dr-see-orders')?.addEventListener('click', () => {
        close();
        ctx.actions.openOrdersFiltered?.({ search: prod.code || prod.name });
      });

      const costForm = body.querySelector('#dr-cost-form');
      if (costForm) {
        const valInp = costForm.querySelector('#dr-cost-val');
        const dateInp = costForm.querySelector('#dr-cost-date');
        const prevLine = costForm.querySelector('#dr-cost-preview');
        const updateLine = () => {
          const v = validatePriceInput(valInp.value, { required: false });
          const refDate = normalizeJalaliDate(dateInp.value) || today;
          const prevObj = resolveCatalogCostAtDate(catItem, refDate);
          if (v.ok && v.value) {
            prevLine.textContent = formatDiffLine(prevObj, v.value, refDate);
          } else if (prevObj) {
            prevLine.textContent = `قبلی: ${fmtShortMoney(prevObj.cost)} (از ${toFaDigits(prevObj.from)})`;
          } else {
            prevLine.textContent = '';
          }
        };
        valInp.addEventListener('input', updateLine);
        dateInp.addEventListener('input', updateLine);
        updateLine();

        costForm.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const check = validatePriceInput(valInp.value, { required: true });
          if (!check.ok) {
            showToast(check.error, 'bad');
            return;
          }
          const from = normalizeJalaliDate(dateInp.value) || today;
          addCostHistoryEntry({ key: prod.key, name: prod.name, category: prod.category, code: prod.code }, { cost: check.value, from, actor });
          showToast('قیمت خرید در کاتالوگ ذخیره شد.', 'ok');
          close();
          if (typeof onChanged === 'function') onChanged();
        });
      }
    },
  });
}

function renderStatsTab(stats, { canViewMoney }) {
  const { totals, prevTotals } = stats;
  const rankList = (items, mode) => {
    if (!items.length) return '<div class="small muted">موردی در این بازه نیست.</div>';
    const maxVal = Math.max(1, ...items.map((x) => (mode === 'rev' ? x.revenue : x.qty)));
    return `<div class="prod-rank-list">${items.map((p, idx) => {
      const val = mode === 'rev' ? p.revenue : p.qty;
      const pct = Math.max(4, Math.round((val / maxVal) * 100));
      const metric = mode === 'rev' ? fmtShortMoney(p.revenue) : `${faNumber(p.qty)} عدد`;
      return `
        <button type="button" class="prod-rank-row" data-prod-open="${esc(p.key)}">
          <span class="prod-rank-num">${faNumber(idx + 1)}</span>
          <span class="prod-rank-main">
            <span class="prod-rank-title"><strong>${esc(p.name)}</strong><span>${esc(metric)}</span></span>
            <progress class="bar-progress" value="${pct}" max="100"></progress>
          </span>
        </button>`;
    }).join('')}</div>`;
  };

  const growthList = (items, label) => {
    if (!items.length) return '<div class="small muted">موردی یافت نشد.</div>';
    return `<div class="prod-mini-list">${items.map((p) => `
      <button type="button" class="prod-mini-row" data-prod-open="${esc(p.key)}">
        <span>${esc(p.name)}</span>
        <span class="pill ${p.growthPct >= 0 ? 'pill-ok' : 'pill-bad'}">${p.growthPct >= 0 ? '↑' : '↓'} ${faNumber(Math.abs(p.growthPct))}٪</span>
      </button>`).join('')}</div>`;
  };

  const slowList = (items) => {
    if (!items.length) return '<div class="small muted">محصول کم‌فروشی پیدا نشد.</div>';
    return `<div class="prod-mini-list">${items.map((p) => `
      <button type="button" class="prod-mini-row" data-prod-open="${esc(p.key)}">
        <span>${esc(p.name)}</span>
        <span class="pill pill-warn">${faNumber(p.recent90Qty)} فروش در ۹۰ روز</span>
      </button>`).join('')}</div>`;
  };

  return `
    ${stats.insights.length ? `
      <section class="panel pad-sm prod-insight-box">
        <div class="prod-insight-txt">${stats.insights.map((t) => `<p>${esc(t)}</p>`).join('')}</div>
      </section>` : ''}

    <section class="panel pad-sm prod-filter-bar">
      <div class="prod-range-chips" role="group" aria-label="بازه زمانی">
        ${RANGE_OPTIONS.map((r) => `
          <button type="button" class="prod-chip ${uiState.range === r.key ? 'active' : ''}" data-prod-range="${r.key}">${esc(r.label)}</button>`).join('')}
      </div>
      <div class="prod-subfilters">
        <select class="select" id="prod-pay-filter" aria-label="روش پرداخت">
          <option value="all" ${uiState.paymentMethod === 'all' ? 'selected' : ''}>همه روش‌های پرداخت</option>
          ${PAYMENT_METHOD_KEYS.map((pm) => `<option value="${esc(pm.key)}" ${uiState.paymentMethod === pm.key ? 'selected' : ''}>${esc(pm.label)}</option>`).join('')}
        </select>
        <label class="prod-toggle-lbl">
          <input type="checkbox" id="prod-inc-pending" ${uiState.includePending ? 'checked' : ''} />
          <span>شامل سفارش‌های در انتظار ارسال (${faNumber(stats.pendingOrdersCount)})</span>
        </label>
      </div>
    </section>

    <section class="kpi-grid prod-kpi-grid">
      <div class="kpi-card hero-kpi">
        <span class="kpi-label">تعداد فروش (${esc(stats.rangeLabel)})</span>
        <strong class="kpi-value">${faNumber(totals.qty)}</strong>
        <span class="kpi-sub">${renderDeltaBadge(prevTotals.qtyDeltaPct)}</span>
      </div>
      ${canViewMoney ? `
        <div class="kpi-card ok">
          <span class="kpi-label">درآمد محصولات</span>
          <strong class="kpi-value toman-amt">${esc(fmtShortMoney(totals.revenue))}</strong>
          <span class="kpi-sub">${renderDeltaBadge(prevTotals.revDeltaPct)}</span>
        </div>` : `
        <div class="kpi-card ok">
          <span class="kpi-label">محصولات گنگ (بدون مدل)</span>
          <strong class="kpi-value">${faNumber(stats.genericProducts.reduce((a, p) => a + p.qty, 0))}</strong>
          <span class="kpi-sub">نیاز به بررسی در مرتب‌سازی</span>
        </div>`}
      <div class="kpi-card info">
        <span class="kpi-label">محصول فعال</span>
        <strong class="kpi-value">${faNumber(totals.activeProducts)}</strong>
        <span class="kpi-sub">مدل و کد مستقل</span>
      </div>
      ${canViewMoney ? `
        <div class="kpi-card gold-bar">
          <span class="kpi-label">میانگین قیمت</span>
          <strong class="kpi-value toman-amt">${esc(fmtShortMoney(totals.avgPrice))}</strong>
          <span class="kpi-sub">${totals.marginBpKnown !== null ? `حاشیه سود: ${faNumber(Math.round(totals.marginBpKnown / 100))}٪` : 'سود: نامشخص'}</span>
        </div>` : `
        <div class="kpi-card gold-bar">
          <span class="kpi-label">در انتظار ارسال</span>
          <strong class="kpi-value">${faNumber(stats.pendingOrdersCount)}</strong>
          <span class="kpi-sub">سفارش باز</span>
        </div>`}
    </section>

    <section class="panel pad-sm">
      <div class="panel-header"><h3>روند ماهانه</h3></div>
      ${renderSvgMonthlyChart(stats.monthlyTrend, { valueKey: canViewMoney ? 'revenue' : 'qty', labelPrefix: 'روند فروش ماهانه' })}
    </section>

    <div class="prod-two-panels">
      <section class="panel pad-sm">
        <div class="panel-header"><h3>۱۰ پرفروش</h3></div>
        ${rankList(stats.topByQty, 'qty')}
      </section>
      ${canViewMoney ? `
        <section class="panel pad-sm">
          <div class="panel-header"><h3>۱۰ پردرآمد</h3></div>
          ${rankList(stats.topByRev, 'rev')}
        </section>` : ''}
    </div>

    <div class="prod-two-panels">
      <section class="panel pad-sm">
        <div class="panel-header"><h3>در حال رشد</h3></div>
        ${growthList(stats.growing, 'growth')}
      </section>
      <section class="panel pad-sm">
        <div class="panel-header"><h3>در حال افت</h3></div>
        ${growthList(stats.declining, 'decline')}
      </section>
    </div>

    <section class="panel pad-sm">
      <div class="panel-header"><h3>کم‌فروش (۹۰ روز کمتر از ۳ فروش)</h3></div>
      ${slowList(stats.slowMovers)}
    </section>
  `;
}

function renderListTab(stats, { canViewMoney, canEdit, catalog = [] }) {
  const catByKey = new Map();
  for (const c of catalog) {
    if (c?.key) catByKey.set(c.key, c);
    if (c?.id) catByKey.set(c.id, c);
  }
  const lowAlerts = getLowStockVariants(catalog);
  const categories = [...new Set(stats.allProducts.map((p) => p.category).filter(Boolean))].sort();
  const suppliers = [...new Set(stats.allProducts.flatMap((p) => Object.keys(p.bySupplier || {})).filter((s) => s && s !== 'نامشخص'))].sort();
  const colors = [...new Set(stats.allProducts.flatMap((p) => Object.keys(p.byColor || {})).filter((c) => c && c !== 'نامشخص'))].sort();

  const sourcePool = uiState.modelFilter === 'review' ? (stats.reviewProducts || []) : stats.allProducts;
  const filtered = sourcePool.filter((p) => {
    if (uiState.modelFilter === 'modeled' && !(p.kind === 'model' || p.kind === 'code' || p.kind === 'bag')) return false;
    if (uiState.modelFilter === 'generic' && p.kind !== 'generic') return false;
    if (uiState.modelFilter === 'review' && p.kind !== 'review') return false;
    const catItem = catByKey.get(p.key) || catByKey.get(p.catalogId) || null;
    if (uiState.search && !matchesProductSearch(p, catItem, uiState.search)) return false;
    if (uiState.category !== 'all' && p.category !== uiState.category) return false;
    if (uiState.supplier !== 'all' && !p.bySupplier?.[uiState.supplier]) return false;
    if (uiState.color !== 'all' && !p.byColor?.[uiState.color]) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (uiState.sort === 'revenue') return b.revenue - a.revenue;
    if (uiState.sort === 'price') return b.lastPrice - a.lastPrice;
    if (uiState.sort === 'newest') return (b.lastDate || '').localeCompare(a.lastDate || '');
    return b.qty - a.qty;
  });

  const maxQty = Math.max(1, ...filtered.map((p) => p.qty));
  const visible = filtered.slice(0, uiState.pageLimit);
  const hasMore = filtered.length > visible.length;

  return `
    ${lowAlerts.length ? `
    <section class="panel pad-sm prod-warn-panel">
      <div class="prod-sec-head">
        <strong>⚠️ هشدار کمبود موجودی (${faNumber(lowAlerts.length)} تنوع)</strong>
        <span class="small muted">موجودی کمتر یا مساوی آستانه</span>
      </div>
      <div class="prod-lowstock-bar">
        ${lowAlerts.slice(0, 8).map((a) => `
          <button type="button" class="prod-lowstock-chip" data-open-variants="${esc(a.itemId)}" ${canEdit ? '' : 'disabled'}>
            ${esc(a.itemName)} · ${esc(a.label)}: <strong>${faNumber(a.stock)}</strong>
          </button>`).join('')}
      </div>
    </section>` : ''}

    <section class="panel pad-sm">
      <div class="prod-list-filters">
        <input class="input" id="prod-search" placeholder="جستجو نام، کد یا بارکد..." value="${esc(uiState.search)}" />
        <select class="select" id="prod-cat-flt" aria-label="دسته">
          <option value="all">همه دسته‌ها</option>
          ${categories.map((c) => `<option value="${esc(c)}" ${uiState.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select class="select" id="prod-sup-flt" aria-label="تأمین‌کننده">
          <option value="all">همه تأمین‌کننده‌ها</option>
          ${suppliers.map((s) => `<option value="${esc(s)}" ${uiState.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
        <select class="select" id="prod-color-flt" aria-label="رنگ">
          <option value="all">همه رنگ‌ها</option>
          ${colors.map((c) => `<option value="${esc(c)}" ${uiState.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select class="select" id="prod-model-flt" aria-label="وضعیت مدل">
          <option value="all" ${uiState.modelFilter === 'all' ? 'selected' : ''}>همه وضعیت‌ها</option>
          <option value="modeled" ${uiState.modelFilter === 'modeled' ? 'selected' : ''}>دارای مدل / کد</option>
          <option value="generic" ${uiState.modelFilter === 'generic' ? 'selected' : ''}>بدون مدل (عمومی)</option>
          <option value="review" ${uiState.modelFilter === 'review' ? 'selected' : ''}>نیاز به بررسی</option>
        </select>
        <select class="select" id="prod-sort-sel" aria-label="مرتب‌سازی">
          <option value="qty" ${uiState.sort === 'qty' ? 'selected' : ''}>پرفروش‌ترین</option>
          ${canViewMoney ? '<option value="revenue" ' + (uiState.sort === 'revenue' ? 'selected' : '') + '>پردرآمدترین</option>' : ''}
          ${canViewMoney ? '<option value="price" ' + (uiState.sort === 'price' ? 'selected' : '') + '>گران‌ترین</option>' : ''}
          <option value="newest" ${uiState.sort === 'newest' ? 'selected' : ''}>جدیدترین فروش</option>
        </select>
        ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="prod-new-item-btn">＋ محصول جدید</button>' : ''}
      </div>
    </section>

    <section class="prod-cards-grid">
      ${visible.length ? visible.map((p) => {
        const pct = Math.max(4, Math.round((p.qty / maxQty) * 100));
        const catItem = catByKey.get(p.key) || catByKey.get(p.catalogId) || null;
        const totalStock = getTotalProductStock(catItem);
        const lowCount = catItem && Array.isArray(catItem.variants)
          ? catItem.variants.filter((v) => v && v.active !== false && (Number(v.stock) || 0) <= (Number.isInteger(catItem.lowStockThreshold) ? catItem.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD)).length
          : 0;
        const coverInfo = productCoverMap[p.key] || (catItem?.key ? productCoverMap[catItem.key] : null);
        return `
          <button type="button" class="prod-item-card" data-prod-open="${esc(p.key)}">
            <div class="prod-item-top">
              <div class="prod-item-title-row">
                ${coverInfo ? `<img class="prod-item-thumb" data-prod-thumb-url="${esc(coverInfo.thumbUrl)}" loading="lazy" alt="" />` : ''}
                <strong>${esc(p.name)}</strong>
              </div>
              <span class="pill ${p.kind === 'generic' ? 'pill-warn' : 'pill-info'}">${faNumber(p.qty)} فروش</span>
            </div>
            <div class="prod-item-meta small muted">
              <span>${esc(p.category)}</span>
              ${coverInfo ? `<span>📷 ${faNumber(coverInfo.count)}</span>` : ''}
              ${totalStock !== null ? `<span class="${lowCount ? 'bad-text' : ''}">موجودی: ${faNumber(totalStock)}${lowCount ? ' ⚠️' : ''}</span>` : ''}
              ${canViewMoney ? `<span>آخرین قیمت: ${esc(fmtShortMoney(p.lastPrice))}</span>` : ''}
            </div>
            <progress class="bar-progress" value="${pct}" max="100"></progress>
          </button>`;
      }).join('') : '<div class="panel empty-state">محصولی با این فیلتر پیدا نشد.</div>'}
    </section>

    ${hasMore ? `
      <div class="prod-load-more">
        <button type="button" class="btn btn-soft" id="prod-more-btn">نمایش بیشتر (${faNumber(filtered.length - visible.length)} مورد دیگر)</button>
      </div>` : ''}
  `;
}

function renderPricingTab(stats, { canEdit }) {
  const sorted = [...stats.products].sort((a, b) => b.qty - a.qty);
  const belowCostItems = sorted.filter((p) => p.belowCostCount > 0);
  const visible = sorted.slice(0, uiState.pageLimit);
  const lastBulk = canEdit ? getLastBulkUpdateInfo(accRepo.getData()) : null;

  return `
    <section class="panel pad-sm">
      <div class="prod-sec-head">
        <h3>قیمت خرید و فروش</h3>
        <div class="prod-action-row">
          ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="prod-quick-price-btn">＋ ثبت سریع قیمت</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-sm" id="prod-bulk-sup-btn">تغییر گروهی</button>' : ''}
          ${lastBulk ? `<button type="button" class="btn btn-sm btn-soft" id="prod-bulk-undo-btn">↩️ برگشت گروهی</button>` : ''}
        </div>
      </div>
    </section>

    ${belowCostItems.length ? `
      <section class="panel pad-sm prod-warn-panel">
        <h4>هشدار: فروش پایین‌تر از قیمت خرید (${faNumber(belowCostItems.length)} محصول)</h4>
        <div class="prod-mini-list">${belowCostItems.map((p) => `
          <button type="button" class="prod-mini-row" data-prod-open="${esc(p.key)}">
            <span>${esc(p.name)}</span>
            <span class="pill pill-bad">${faNumber(p.belowCostCount)} سفارش زیانده</span>
          </button>`).join('')}</div>
      </section>` : ''}

    <section class="panel pad-sm">
      <div class="table-wrap">
        <table class="prod-price-table">
          <thead>
            <tr>
              <th>محصول</th>
              <th>خرید فعلی</th>
              <th>فروش اخیر</th>
              <th>بازه فروش</th>
              <th>حاشیه</th>
            </tr>
          </thead>
          <tbody>
            ${visible.length ? visible.map((p) => `
              <tr data-prod-open="${esc(p.key)}" class="prod-click-row">
                <td><strong>${esc(p.name)}</strong><div class="small muted">${faNumber(p.qty)} عدد</div></td>
                <td class="toman-amt">${p.currentCost !== null ? esc(fmtShortMoney(p.currentCost)) : '<span class="pill pill-warn">ثبت‌نشده</span>'}</td>
                <td class="toman-amt">${esc(fmtShortMoney(p.lastPrice))}</td>
                <td class="small muted">${esc(fmtShortMoney(p.minPrice))} تا ${esc(fmtShortMoney(p.maxPrice))}</td>
                <td>${p.marginBp !== null ? `<span class="pill ${p.marginBp < 1500 ? 'pill-bad' : 'pill-ok'}">${faNumber(Math.round(p.marginBp / 100))}٪</span>` : '<span class="muted">نامشخص</span>'}</td>
              </tr>`).join('') : '<tr><td colspan="5" class="muted">محصولی ثبت نشده است.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderCleanupTab(stats, state, { canViewMoney, canEdit }) {
  const accData = accRepo.getData();
  const catalog = loadCatalog(accData);
  const colorsList = getColorsFromState(state);
  const ignoredNames = Array.isArray(accData.productIgnoredNames) ? accData.productIgnoredNames : [];
  const existingKeys = new Set(catalog.filter((x) => x && x.active !== false).map((x) => x.key));
  const genericQty = stats.genericProducts.reduce((a, p) => a + p.qty, 0);
  const mergePairs = suggestFuzzyMerges(stats.products).slice(0, 15);
  const modelSuggestions = suggestModelNames(state.orders || [], {
    minCount: 5,
    colorsList,
    ignoredNames,
  }).filter((s) => !existingKeys.has(s.key)).slice(0, 15);
  const initialSuggestions = buildInitialCatalogSuggestions(state.orders || [], { colorsList, existingCatalog: catalog })
    .filter((s) => !ignoredNames.some((ig) => normalizeProductText(ig) === normalizeProductText(s.name)))
    .slice(0, 20);
  const missingCostTop20 = [...stats.products]
    .filter((p) => p.currentCost === null)
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 20);

  return `
    ${missingCostTop20.length && canViewMoney ? `
      <section class="panel pad-sm">
        <div class="panel-header">
          <h3>${faNumber(missingCostTop20.length)} محصول پرفروش بدون قیمت خرید</h3>
        </div>
        <div class="prod-mini-list">${missingCostTop20.map((p) => `
          <div class="prod-cleanup-row">
            <button type="button" class="prod-row-link" data-prod-open="${esc(p.key)}">
              <strong>${esc(p.name)}</strong>
              <div class="small muted">${faNumber(p.qty)} فروش · مشاهده سفارش‌ها</div>
            </button>
            ${canEdit ? `<button type="button" class="btn btn-primary btn-sm" data-quick-cost="${esc(p.key)}" data-quick-name="${esc(p.name)}">ثبت قیمت</button>` : '<span class="pill pill-warn">نیاز به قیمت</span>'}
          </div>`).join('')}</div>
      </section>` : ''}

    <section class="panel pad-sm" id="prod-generic-summary">
      <div class="panel-header">
        <h3>محصولات گنگ (بدون نام مدل)</h3>
        <button type="button" class="btn btn-sm btn-soft" id="prod-open-generic-btn">${faNumber(genericQty)} سفارش · مشاهده</button>
      </div>
      <p class="small muted">این سفارش‌ها فقط رنگ و سایز دارند؛ در آمار فروش محاسبه می‌شوند اما جدا نمایش داده می‌شوند تا مدل‌های واقعی شلوغ نشوند.</p>
    </section>

    ${(stats.reviewProducts || []).length ? `
      <section class="panel pad-sm prod-warn-panel">
        <div class="panel-header">
          <h3>نیاز به بررسی</h3>
          <span class="pill pill-bad">${faNumber(stats.reviewProducts.length)} مورد</span>
        </div>
        <div class="prod-mini-list">${stats.reviewProducts.slice(0, 25).map((p) => `
          <div class="prod-cleanup-row">
            <div>
              <strong>${esc(p.name)}</strong>
              <div class="small muted">${faNumber(p.qty)} فروش${p.reviewReason ? ` · ${esc(p.reviewReason)}` : ''}</div>
            </div>
            <button type="button" class="btn btn-sm btn-soft" data-prod-open="${esc(p.key)}">بررسی</button>
          </div>`).join('')}</div>
      </section>` : ''}

    <section class="panel pad-sm">
      <div class="panel-header">
        <h3>پیشنهاد ادغام نام‌های مشابه</h3>
        <span class="pill pill-info">${faNumber(mergePairs.length)} مورد</span>
      </div>
      ${mergePairs.length ? `<div class="prod-mini-list">${mergePairs.map((pair) => `
        <div class="prod-cleanup-row">
          <div>
            <strong>${esc(pair.sourceName)}</strong> ← <strong>${esc(pair.targetName)}</strong>
            <div class="small muted">${faNumber(pair.sourceQty)} و ${faNumber(pair.targetQty)} فروش</div>
          </div>
          ${canEdit ? `<button type="button" class="btn btn-sm btn-soft" data-merge-target="${esc(pair.targetKey)}" data-merge-source="${esc(pair.sourceKey)}">ادغام</button>` : ''}
        </div>`).join('')}</div>` : '<div class="small muted">پیشنهاد ادغامی پیدا نشد.</div>'}
    </section>

    <section class="panel pad-sm">
      <div class="panel-header">
        <h3>نام‌های جدید پیشنهادی (۵ تکرار به بالا)</h3>
        <span class="pill pill-info">${faNumber(modelSuggestions.length)} مورد</span>
      </div>
      ${modelSuggestions.length ? `<div class="prod-mini-list">${modelSuggestions.map((s) => `
        <div class="prod-cleanup-row">
          <button type="button" class="prod-row-link" data-sug-preview="${esc(s.name)}">
            <strong>${esc(s.name)}</strong>
            <div class="small muted">${faNumber(s.count)} تکرار · مشاهده سفارش‌ها</div>
          </button>
          ${canEdit ? `<div class="toolbar gap-xs">
            <button type="button" class="btn btn-sm btn-soft" data-ignore-model="${esc(s.name)}">نادیده بگیر</button>
            <button type="button" class="btn btn-sm btn-primary" data-confirm-model="${esc(s.key)}" data-confirm-name="${esc(s.name)}">تأیید</button>
          </div>` : ''}
        </div>`).join('')}</div>` : '<div class="small muted">نام جدیدی برای تأیید نیست.</div>'}
    </section>

    ${initialSuggestions.length && canEdit ? `
      <section class="panel pad-sm">
        <div class="prod-sec-head">
          <h3>پیشنهاد کاتالوگ اولیه (${faNumber(initialSuggestions.length)})</h3>
          <button type="button" class="btn btn-sm btn-soft" id="prod-seed-all-btn">تأیید همه</button>
        </div>
        <div class="small muted">محصولات پرتکرار شناسایی‌شده را با یک لمس به کاتالوگ اضافه کنید.</div>
      </section>` : ''}

    ${canEdit ? `
      <section class="panel pad-sm">
        <div class="prod-sec-head">
          <h3>ورود کاتالوگ اولیه از فایل</h3>
          <button type="button" class="btn btn-sm btn-soft" id="prod-seed-import-btn">انتخاب فایل JSON</button>
        </div>
        <input type="file" id="prod-seed-file" accept=".json,application/json" hidden />
        <div class="small muted">فایل آرایه‌ی JSON کاتالوگ را وارد کنید؛ موارد تکراری رد می‌شوند و قیمت خرید خالی می‌ماند تا دستی ثبت شود.</div>
      </section>` : ''}

    ${canViewMoney && stats.suspiciousOrders.length ? `
      <section class="panel pad-sm prod-warn-panel">
        <div class="panel-header">
          <h3>سفارش‌های با مبلغ مشکوک</h3>
          <span class="pill pill-bad">${faNumber(stats.suspiciousOrders.length)} مورد</span>
        </div>
        <p class="small muted">مبلغ صفر یا زیر ۵۰ هزار تومان از آمار فروش کنار گذاشته شده‌اند.</p>
        <div class="prod-mini-list">${stats.suspiciousOrders.slice(0, 15).map((o) => `
          <div class="prod-cleanup-row">
            <div><strong>${esc(o.customerName || 'مشتری')}</strong><div class="small muted">${esc(toFaDigits(o.date))} · ${esc(o.product)}</div></div>
            <span class="pill pill-bad">${esc(o.reason)}</span>
          </div>`).join('')}</div>
      </section>` : ''}
  `;
}

export function renderProductsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || {};
  if (!hasPermission(role, 'accounting.view')) {
    root.innerHTML = '<section class="panel empty-state">🔒 صفحه محصولات، قیمت خرید و سود فقط برای مدیر و حسابدار در دسترس است.</section>';
    return;
  }

  const canViewMoney = hasPermission(role, 'accounting.view');
  const canEdit = hasPermission(role, 'accounting.edit');
  if (!canViewMoney && uiState.tab === 'pricing') uiState.tab = 'stats';

  const accData = accRepo.getData();
  const catalog = loadCatalog(accData);
  const { omMap } = getAccountingContextHelpers();
  const colorsList = getColorsFromState(state);
  const actor = getActor(state);

  const stats = buildProductStats(state.orders || [], {
    range: uiState.range,
    catalog,
    omMap,
    accData,
    includePending: uiState.includePending,
    paymentMethod: uiState.paymentMethod,
    colorsList,
    rev: state.rev || 0,
    catalogVersion: getCatalogVersion(),
  });

  const reviewCount =
    stats.genericProducts.reduce((a, p) => a + p.qty, 0) +
    (stats.reviewProducts || []).length +
    stats.suspiciousOrders.length +
    stats.products.filter((p) => p.currentCost === null).length;

  const tabs = [
    { id: 'stats', label: '📊 آمار' },
    { id: 'list', label: '📋 فهرست' },
    ...(canViewMoney ? [{ id: 'pricing', label: '💰 قیمت' }] : []),
    { id: 'cleanup', label: `🧹 مرتب‌سازی (${faNumber(reviewCount)})` },
  ];

  let bodyHtml = '';
  if (uiState.tab === 'list') bodyHtml = renderListTab(stats, { canViewMoney, canEdit, catalog });
  else if (uiState.tab === 'pricing' && canViewMoney) bodyHtml = renderPricingTab(stats, { canEdit });
  else if (uiState.tab === 'cleanup') bodyHtml = renderCleanupTab(stats, state, { canViewMoney, canEdit });
  else bodyHtml = renderStatsTab(stats, { canViewMoney });

  const prevActive = typeof document !== 'undefined' ? document.activeElement : null;
  const hadSearchFocus = Boolean(prevActive && prevActive.id === 'prod-search' && root.contains?.(prevActive));
  const selStart = hadSearchFocus && typeof prevActive.selectionStart === 'number' ? prevActive.selectionStart : null;
  const selEnd = hadSearchFocus && typeof prevActive.selectionEnd === 'number' ? prevActive.selectionEnd : null;

  root.innerHTML = `
    <div class="prod-page">
      <div class="prod-top-chips" role="tablist" aria-label="بخش‌های محصولات">
        ${tabs.map((t) => `
          <button type="button" role="tab" aria-selected="${uiState.tab === t.id ? 'true' : 'false'}" class="prod-tab-chip ${uiState.tab === t.id ? 'active' : ''}" data-prod-tab="${t.id}">
            ${esc(t.label)}
          </button>`).join('')}
      </div>
      ${bodyHtml}
    </div>
  `;

  if (hadSearchFocus) {
    const nextSearch = root.querySelector('#prod-search');
    if (nextSearch) {
      nextSearch.focus?.();
      if (selStart !== null && selEnd !== null && typeof nextSearch.setSelectionRange === 'function') {
        const len = String(nextSearch.value || '').length;
        try {
          nextSearch.setSelectionRange(Math.min(selStart, len), Math.min(selEnd, len));
        } catch { /* برخی inputها از setSelectionRange پشتیبانی نمی‌کنند */ }
      }
    }
  }

  const rerender = () => renderProductsView(root, ctx);

  if (uiState.tab === 'list') {
    if (!productCoversFetched) {
      productCoversFetched = true;
      fetchProductCovers(ctx.store).then((map) => {
        productCoverMap = map || {};
        if (Object.keys(productCoverMap).length && root.isConnected && uiState.tab === 'list') {
          rerender();
        }
      }).catch(() => {});
    } else {
      root.querySelectorAll('img[data-prod-thumb-url]').forEach(async (img) => {
        const u = await fetchProductPhotoBlobUrl(ctx.store, img.dataset.prodThumbUrl);
        if (u && img.isConnected) img.src = u;
      });
    }
  }

  root.querySelectorAll('[data-prod-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.tab = btn.dataset.prodTab;
      uiState.pageLimit = PAGE_SIZE;
      rerender();
    });
  });

  root.querySelectorAll('[data-prod-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.range = btn.dataset.prodRange;
      rerender();
    });
  });

  root.querySelector('#prod-pay-filter')?.addEventListener('change', (ev) => {
    uiState.paymentMethod = ev.target.value;
    rerender();
  });

  root.querySelector('#prod-inc-pending')?.addEventListener('change', (ev) => {
    uiState.includePending = Boolean(ev.target.checked);
    rerender();
  });

  root.querySelector('#prod-search')?.addEventListener('input', (ev) => {
    uiState.search = ev.target.value;
    uiState.pageLimit = PAGE_SIZE;
    rerender();
  });
  root.querySelector('#prod-cat-flt')?.addEventListener('change', (ev) => {
    uiState.category = ev.target.value;
    rerender();
  });
  root.querySelector('#prod-sup-flt')?.addEventListener('change', (ev) => {
    uiState.supplier = ev.target.value;
    rerender();
  });
  root.querySelector('#prod-color-flt')?.addEventListener('change', (ev) => {
    uiState.color = ev.target.value;
    rerender();
  });
  root.querySelector('#prod-model-flt')?.addEventListener('change', (ev) => {
    uiState.modelFilter = ev.target.value;
    uiState.pageLimit = PAGE_SIZE;
    rerender();
  });
  root.querySelector('#prod-sort-sel')?.addEventListener('change', (ev) => {
    uiState.sort = ev.target.value;
    rerender();
  });
  root.querySelector('#prod-more-btn')?.addEventListener('click', () => {
    uiState.pageLimit += PAGE_SIZE;
    rerender();
  });

  root.querySelectorAll('[data-prod-open]').forEach((el) => {
    el.addEventListener('click', () => {
      const key = el.dataset.prodOpen;
      const prod = stats.allProducts.find((p) => p.key === key);
      if (prod) openProductDrawer(ctx, prod, { canViewMoney, canEdit, onChanged: rerender });
    });
  });

  root.querySelectorAll('[data-open-variants]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetItem = catalog.find((x) => x.id === btn.dataset.openVariants);
      if (targetItem) openVariantsAndStockModal(ctx, { item: targetItem, onSaved: rerender });
    });
  });

  root.querySelector('#prod-new-item-btn')?.addEventListener('click', () => {
    openFullProductEditModal(ctx, { onSaved: rerender });
  });

  root.querySelector('#prod-quick-price-btn')?.addEventListener('click', () => {
    openQuickProductPriceModal(ctx, { onSaved: rerender });
  });

  root.querySelector('#prod-bulk-sup-btn')?.addEventListener('click', () => {
    openBulkPriceUpdateModal(ctx, { onSaved: rerender });
  });

  root.querySelector('#prod-bulk-undo-btn')?.addEventListener('click', () => {
    const res = undoLastBulkUpdate({ actor, accDataOverride: accData });
    showToast(res.ok ? `تغییر گروهی برای ${faNumber(res.count)} محصول برگردانده شد.` : (res.error || 'خطا در برگشت.'), res.ok ? 'ok' : 'warn');
    rerender();
  });

  root.querySelectorAll('[data-quick-cost]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openQuickProductPriceModal(ctx, {
        initialKey: btn.dataset.quickCost,
        initialName: btn.dataset.quickName,
        onSaved: rerender,
      });
    });
  });

  root.querySelectorAll('[data-merge-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.mergeTarget;
      const source = btn.dataset.mergeSource;
      mergeCatalogItems(target, [source], { actor });
      showToast('ادغام با موفقیت انجام شد.', 'ok');
      rerender();
    });
  });

  const openOrdersDrawerForList = (title, ordersList) => {
    openDialog({
      title,
      bottomSheet: true,
      html: ordersList.length
        ? `<div class="prod-ord-list">${ordersList.slice(0, 40).map((o) => `
            <div class="prod-ord-row">
              <div>
                <strong>${esc(o.customerName || 'مشتری')}</strong>
                <div class="small muted">${esc(toFaDigits(o.date || ''))} · ${esc(o.product || '')}</div>
              </div>
              ${canViewMoney ? `<div class="prod-ord-money"><span>${esc(fmtShortMoney(o.amount || 0))}</span></div>` : ''}
            </div>`).join('')}</div>`
        : '<div class="small muted">سفارشی یافت نشد.</div>',
    });
  };

  root.querySelector('#prod-open-generic-btn')?.addEventListener('click', () => {
    const genOrders = stats.genericProducts.flatMap((p) => p.sampleOrders || []);
    openOrdersDrawerForList('سفارش‌های بدون نام مدل', genOrders);
  });

  root.querySelectorAll('[data-sug-preview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetNorm = normalizeProductText(btn.dataset.sugPreview || '');
      const hits = (state.orders || []).filter((o) => {
        if (!o || o.archived || !o.product) return false;
        const p = parseProduct(o.product, { colorsList });
        return normalizeProductText(p.modelName || '') === targetNorm;
      });
      openOrdersDrawerForList(`سفارش‌های «${btn.dataset.sugPreview}» (${faNumber(hits.length)})`, hits);
    });
  });

  root.querySelectorAll('[data-ignore-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nm = String(btn.dataset.ignoreModel || '').trim();
      if (!nm) return;
      btn.disabled = true;
      const cur = Array.isArray(accData.productIgnoredNames) ? accData.productIgnoredNames : [];
      if (!cur.some((x) => normalizeProductText(x) === normalizeProductText(nm))) {
        accData.productIgnoredNames = [...cur, nm];
        accRepo.save?.(accData);
      }
      clearProductStatsCache();
      showToast(`«${nm}» به فهرست نادیده‌گرفته‌شده‌ها اضافه شد.`, 'ok');
      rerender();
    });
  });

  root.querySelectorAll('[data-confirm-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const nm = btn.dataset.confirmName;
      showBusy('در حال ثبت نام مدل…', btn);
      try {
        upsertCatalogItem({ key: btn.dataset.confirmModel, name: nm, category: 'کفش' }, { actor });
        clearProductStatsCache();
        showToast(`مدل «${nm}» در کاتالوگ ثبت شد.`, 'ok');
        rerender();
      } finally {
        hideBusy(btn);
      }
    });
  });

  root.querySelector('#prod-seed-all-btn')?.addEventListener('click', () => {
    const ignoredNames = Array.isArray(accData.productIgnoredNames) ? accData.productIgnoredNames : [];
    const items = buildInitialCatalogSuggestions(state.orders || [], { colorsList, existingCatalog: loadCatalog(accData) })
      .filter((s) => !ignoredNames.some((ig) => normalizeProductText(ig) === normalizeProductText(s.name)))
      .slice(0, 20);
    if (!items.length) {
      showToast('موردی برای افزودن وجود ندارد.', 'warn');
      return;
    }
    openDialog({
      title: `پیش‌نمایش افزودن ${faNumber(items.length)} محصول به کاتالوگ`,
      bottomSheet: true,
      html: `
        <p class="small muted">موارد دلخواه را انتخاب کنید و سپس «ثبت نهایی» را بزنید.</p>
        <div class="toolbar justify-between mb-2 gap-xs">
          <span class="small muted" id="seed-prev-count">${faNumber(items.length)} از ${faNumber(items.length)} مورد انتخاب شده</span>
          <button type="button" class="btn btn-sm btn-soft" id="seed-prev-toggle-all">لغو انتخاب همه</button>
        </div>
        <div class="prod-mini-list" id="seed-prev-list">${items.map((s, idx) => `
          <label class="prod-cleanup-row seed-prev-row">
            <span class="seed-prev-label">
              <input type="checkbox" class="seed-prev-cb" data-seed-idx="${idx}" checked />
              <strong>${esc(s.name)}</strong>
            </span>
            <span class="small muted">${faNumber(s.count || 0)} تکرار</span>
          </label>`).join('')}</div>
        <div class="toolbar justify-end mt-2 gap-xs">
          <button type="button" class="btn btn-sm" id="seed-prev-cancel">انصراف</button>
          <button type="button" class="btn btn-sm btn-primary" id="seed-prev-confirm">ثبت نهایی (${faNumber(items.length)})</button>
        </div>
      `,
      onMount(body, close) {
        const cbs = Array.from(body.querySelectorAll('.seed-prev-cb'));
        const countEl = body.querySelector('#seed-prev-count');
        const toggleBtn = body.querySelector('#seed-prev-toggle-all');
        const confirmBtn = body.querySelector('#seed-prev-confirm');
        const getSelected = () => cbs.filter((cb) => cb.checked).map((cb) => items[Number(cb.dataset.seedIdx)]).filter(Boolean);
        const syncUi = () => {
          const n = getSelected().length;
          if (countEl) countEl.textContent = `${faNumber(n)} از ${faNumber(items.length)} مورد انتخاب شده`;
          if (confirmBtn) {
            confirmBtn.textContent = `ثبت نهایی (${faNumber(n)})`;
            confirmBtn.disabled = n === 0;
          }
          if (toggleBtn) toggleBtn.textContent = n === items.length ? 'لغو انتخاب همه' : 'انتخاب همه';
        };
        cbs.forEach((cb) => cb.addEventListener('change', syncUi));
        toggleBtn?.addEventListener('click', () => {
          const checkAll = getSelected().length !== items.length;
          cbs.forEach((cb) => { cb.checked = checkAll; });
          syncUi();
        });
        body.querySelector('#seed-prev-cancel')?.addEventListener('click', close);
        confirmBtn?.addEventListener('click', (ev) => {
          const selected = getSelected();
          if (!selected.length) {
            showToast('حداقل یک مورد را انتخاب کنید.', 'warn');
            return;
          }
          const btn = ev.currentTarget;
          showBusy(`در حال افزودن ${faNumber(selected.length)} محصول…`, btn);
          try {
            for (const s of selected) {
              upsertCatalogItem({ key: s.key, name: s.name, code: s.code, category: s.category, supplier: s.supplier }, { actor });
            }
            clearProductStatsCache();
            close();
            rerender();
            showToast(`${faNumber(selected.length)} محصول به کاتالوگ اضافه شد.`, 'ok');
          } finally {
            hideBusy(btn);
          }
        });
      },
    });
  });

  const seedFileInput = root.querySelector('#prod-seed-file');
  const seedImportBtn = root.querySelector('#prod-seed-import-btn');
  seedImportBtn?.addEventListener('click', () => {
    seedFileInput?.click();
  });
  seedFileInput?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file) return;
    showBusy('در حال وارد کردن فایل محصولات…', seedImportBtn);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = importCatalogSeed(parsed, { actor, accDataOverride: accData });
      showToast(`${faNumber(res.added)} محصول اضافه شد؛ ${faNumber(res.skipped)} مورد تکراری/نامعتبر رد شد.`, 'ok');
      rerender();
    } catch (err) {
      showToast(err?.message || 'خواندن فایل JSON ناموفق بود.', 'bad');
    } finally {
      hideBusy(seedImportBtn);
      ev.target.value = '';
    }
  });
}
