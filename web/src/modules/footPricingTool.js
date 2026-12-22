/**
 * ابزار «اندازه‌گیری سایز پا و محاسبه‌گر قیمت‌گذاری» امپراطور چرم
 * بارگذاری تنبل (Lazy) برای حفظ سرعت و حجم استارتاپ برنامه زیر ۱۸۰KB
 */

import { esc, can } from '../core/security.js';
import { faNumber, formatToman } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { parseNumericInput } from '../ui/numericInput.js';

const FOOT_SIZE_TABLE = Object.freeze([
  { eu: 36, minCm: 22.0, maxCm: 22.8, insoleMm: 233 },
  { eu: 37, minCm: 22.8, maxCm: 23.5, insoleMm: 240 },
  { eu: 38, minCm: 23.5, maxCm: 24.2, insoleMm: 247 },
  { eu: 39, minCm: 24.2, maxCm: 24.9, insoleMm: 254 },
  { eu: 40, minCm: 24.9, maxCm: 25.6, insoleMm: 261 },
  { eu: 41, minCm: 25.6, maxCm: 26.3, insoleMm: 268 },
  { eu: 42, minCm: 26.3, maxCm: 27.0, insoleMm: 275 },
  { eu: 43, minCm: 27.0, maxCm: 27.7, insoleMm: 282 },
  { eu: 44, minCm: 27.7, maxCm: 28.4, insoleMm: 289 },
  { eu: 45, minCm: 28.4, maxCm: 29.1, insoleMm: 296 },
  { eu: 46, minCm: 29.1, maxCm: 30.2, insoleMm: 305 },
]);

const LEATHER_FIT_NOTES = Object.freeze({
  cow: 'چرم طبیعی گاوی پس از ۳ تا ۵ بار پوشیدن حدود ۲ تا ۳ میلی‌متر قالب پا را می‌گیرد.',
  goat: 'چرم بزی نرم و منعطف است و از روز اول راحتی بالایی دارد (بدون نیاز به سایز بزرگ‌تر).',
  suede: 'جیر و نبوک طبیعی نرم هستند و خیلی زود با فرم پنجه هماهنگ می‌شوند.',
  patent: 'چرم ورنی کشسانی کمتری دارد؛ اگر بین دو سایز هستید، سایز بزرگ‌تر انتخاب مطمئن‌تری است.',
});

export function calculateFootSize({ lengthCm = 26.0, widthType = 'normal', gender = 'men', leather = 'cow' } = {}) {
  const len = Math.max(21.5, Math.min(31.0, Number(lengthCm) || 26.0));
  let effectiveCm = len;
  if (widthType === 'wide') effectiveCm += 0.35;
  else if (widthType === 'xwide') effectiveCm += 0.65;
  else if (widthType === 'narrow') effectiveCm -= 0.15;
  if (leather === 'patent') effectiveCm += 0.2;
  if (gender === 'women' && widthType === 'narrow') effectiveCm -= 0.1;

  let row = FOOT_SIZE_TABLE[FOOT_SIZE_TABLE.length - 1];
  for (let i = 0; i < FOOT_SIZE_TABLE.length; i += 1) {
    if (effectiveCm <= FOOT_SIZE_TABLE[i].maxCm) {
      row = FOOT_SIZE_TABLE[i];
      break;
    }
  }
  const nearUpper = effectiveCm > row.maxCm - 0.18 && row.eu < 46;
  const altSize = nearUpper ? row.eu + 1 : null;

  let fitAdvice = LEATHER_FIT_NOTES[leather] || LEATHER_FIT_NOTES.cow;
  if (widthType === 'wide' || widthType === 'xwide') {
    fitAdvice = `با توجه به پنجه پهن، قالب راحت یا یک سایز آزادتر لحاظ شد. ${fitAdvice}`;
  } else if (nearUpper) {
    fitAdvice = `اندازه پا در مرز بالایی سایز ${faNumber(row.eu)} است؛ برای جوراب ضخیم یا آزادی بیشتر، سایز ${faNumber(altSize)} نیز مناسب است. ${fitAdvice}`;
  }

  return {
    lengthCm: Number(len.toFixed(1)),
    effectiveCm: Number(effectiveCm.toFixed(2)),
    euSize: row.eu,
    altSize,
    insoleMm: row.insoleMm,
    fitAdvice,
  };
}

export function calculateProductPricing({
  buyCost = 1800000,
  packagingCost = 85000,
  shippingCost = 95000,
  gatewayPct = 1.5,
  commissionPct = 5,
  discountAmt = 0,
  mode = 'margin', // 'margin' | 'price'
  targetMarginPct = 35,
  manualSellPrice = 3200000,
} = {}) {
  const buy = Math.max(0, Number(buyCost) || 0);
  const pack = Math.max(0, Number(packagingCost) || 0);
  const ship = Math.max(0, Number(shippingCost) || 0);
  const gwPct = Math.max(0, Math.min(30, Number(gatewayPct) || 0));
  const comPct = Math.max(0, Math.min(40, Number(commissionPct) || 0));
  const disc = Math.max(0, Number(discountAmt) || 0);
  const fixedCost = buy + pack + ship;

  let grossPrice = 0;
  if (mode === 'price') {
    grossPrice = Math.max(0, Math.round(Number(manualSellPrice) || 0));
  } else {
    const marginPct = Math.max(0, Math.min(85, Number(targetMarginPct) || 0));
    const totalPct = (gwPct + comPct + marginPct) / 100;
    const denom = Math.max(0.1, 1 - totalPct);
    const rawNet = fixedCost / denom;
    // رُند خوش‌خوان به ۱۰ هزار تومان
    grossPrice = Math.ceil((rawNet + disc) / 10000) * 10000;
  }

  const finalCustomerPrice = Math.max(0, grossPrice - disc);
  const gatewayFee = Math.round((finalCustomerPrice * gwPct) / 100);
  const sellerCommission = Math.round((finalCustomerPrice * comPct) / 100);
  const totalCost = fixedCost + gatewayFee + sellerCommission;
  const netProfit = finalCustomerPrice - totalCost;
  const realMarginPct = finalCustomerPrice > 0 ? (netProfit / finalCustomerPrice) * 100 : 0;
  const markupPct = fixedCost > 0 ? (netProfit / fixedCost) * 100 : 0;

  return {
    fixedCost,
    grossPrice,
    discountAmt: disc,
    finalCustomerPrice,
    gatewayFee,
    sellerCommission,
    totalCost,
    netProfit,
    realMarginPct: Number(realMarginPct.toFixed(1)),
    markupPct: Number(markupPct.toFixed(1)),
  };
}

let toolState = {
  tab: 'foot', // 'foot' | 'pricing'
  foot: { lengthCm: 26.0, widthType: 'normal', gender: 'men', leather: 'cow' },
  pricing: {
    productName: 'کفش چرم طبیعی امپراطور',
    buyCost: 1850000,
    packagingCost: 85000,
    shippingCost: 95000,
    gatewayPct: 1.5,
    commissionPct: 5,
    discountAmt: 0,
    mode: 'margin',
    targetMarginPct: 35,
    manualSellPrice: 3250000,
  },
};

function copyText(text, okMsg) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(okMsg, 'ok'))
      .catch(() => showToast('کپی انجام نشد؛ دسترسی کلیپ‌بورد را بررسی کنید.', 'warn'));
  } else {
    showToast('کلیپ‌بورد در این مرورگر در دسترس نیست.', 'warn');
  }
}

export function openFootPricingModal(ctx, initialTab = 'foot') {
  if (initialTab === 'foot' || initialTab === 'pricing') {
    toolState.tab = initialTab;
  }
  const role = ctx?.store?.getRoleState?.() || {};
  const canAcc = can(role, 'accounting.view');

  const renderContent = () => {
    const isFoot = toolState.tab === 'foot';
    const footRes = calculateFootSize(toolState.foot);
    const priceRes = calculateProductPricing(toolState.pricing);
    const pctPos = Math.max(4, Math.min(96, ((toolState.foot.lengthCm - 21.5) / (31.0 - 21.5)) * 100));

    return `
      <div class="fp-tool-wrap stack">
        <div class="fp-tabs" role="tablist">
          <button type="button" class="fp-tab-btn ${isFoot ? 'active' : ''}" data-fp-tab="foot" role="tab" aria-selected="${isFoot ? 'true' : 'false'}">
            <span>📏</span><span>اندازه‌گیری سایز پا</span>
          </button>
          <button type="button" class="fp-tab-btn ${!isFoot ? 'active' : ''}" data-fp-tab="pricing" role="tab" aria-selected="${!isFoot ? 'true' : 'false'}">
            <span>💰</span><span>محاسبه‌گر قیمت و سود</span>
          </button>
        </div>

        ${
          isFoot
            ? `
          <div class="fp-result-hero">
            <div class="fp-size-orb">
              <small>سایز پیشنهادی</small>
              <strong id="fp-eu-out">${faNumber(footRes.euSize)}</strong>
              ${footRes.altSize ? `<span class="fp-alt-chip">یا ${faNumber(footRes.altSize)}</span>` : ''}
            </div>
            <div class="fp-result-meta">
              <div class="fp-meta-row"><span>طول پا:</span><strong>${faNumber(footRes.lengthCm)} سانتی‌متر</strong></div>
              <div class="fp-meta-row"><span>کفی استاندارد:</span><strong>${faNumber(footRes.insoleMm)} میلی‌متر</strong></div>
              <p class="small fp-fit-note" id="fp-fit-note">${esc(footRes.fitAdvice)}</p>
            </div>
          </div>

          <div class="fp-ruler-card" aria-hidden="true">
            <div class="fp-ruler-head">
              <span>۲۲ سم</span>
              <strong>👣 ${faNumber(footRes.lengthCm)} cm</strong>
              <span>۳۱ سم</span>
            </div>
            <progress class="bar-progress fp-ruler-bar" max="100" value="${Math.round(pctPos)}"></progress>
          </div>

          <div class="fp-control-card stack">
            <div class="field">
              <label for="fp-len-range">طول کف پا (از پاشنه تا بلندترین انگشت — سانتی‌متر)</label>
              <div class="fp-stepper-row">
                <button type="button" class="btn btn-sm" id="fp-len-minus" aria-label="کاهش طول پا">−</button>
                <input type="text" inputmode="decimal" data-numeric="decimal" class="input ltr fp-len-num" id="fp-len-num" data-min="21.5" data-max="31" data-step="0.1" value="${esc(toolState.foot.lengthCm)}" />
                <button type="button" class="btn btn-sm" id="fp-len-plus" aria-label="افزایش طول پا">＋</button>
              </div>
              <input type="range" class="fp-range" id="fp-len-range" min="21.5" max="31" step="0.1" value="${esc(toolState.foot.lengthCm)}" />
            </div>

            <div class="fp-grid-3">
              <div class="field">
                <label for="fp-width">عرض و فرم پنجه</label>
                <select class="select" id="fp-width">
                  <option value="narrow" ${toolState.foot.widthType === 'narrow' ? 'selected' : ''}>باریک / کشیده</option>
                  <option value="normal" ${toolState.foot.widthType === 'normal' ? 'selected' : ''}>معمولی (استاندارد)</option>
                  <option value="wide" ${toolState.foot.widthType === 'wide' ? 'selected' : ''}>پهن / پرگوشت</option>
                  <option value="xwide" ${toolState.foot.widthType === 'xwide' ? 'selected' : ''}>خیلی پهن / روی پا بلند</option>
                </select>
              </div>
              <div class="field">
                <label for="fp-gender">قالب کفش</label>
                <select class="select" id="fp-gender">
                  <option value="men" ${toolState.foot.gender === 'men' ? 'selected' : ''}>مردانه</option>
                  <option value="women" ${toolState.foot.gender === 'women' ? 'selected' : ''}>زنانه</option>
                </select>
              </div>
              <div class="field">
                <label for="fp-leather">نوع چرم</label>
                <select class="select" id="fp-leather">
                  <option value="cow" ${toolState.foot.leather === 'cow' ? 'selected' : ''}>چرم گاوی</option>
                  <option value="goat" ${toolState.foot.leather === 'goat' ? 'selected' : ''}>چرم بزی نرم</option>
                  <option value="suede" ${toolState.foot.leather === 'suede' ? 'selected' : ''}>جیر / نبوک</option>
                  <option value="patent" ${toolState.foot.leather === 'patent' ? 'selected' : ''}>چرم ورنی</option>
                </select>
              </div>
            </div>

            <details class="panel od-acc fp-chart-acc">
              <summary class="panel-header"><span>📊 جدول کامل تبدیل سانتی‌متر به سایز (۳۶ تا ۴۶)</span></summary>
              <div class="fp-chart-grid mt-2">
                ${FOOT_SIZE_TABLE.map(
                  (r) => `<div class="fp-chart-cell ${r.eu === footRes.euSize ? 'is-match' : ''}">
                    <strong>سایز ${faNumber(r.eu)}</strong>
                    <span class="small muted">${faNumber(r.minCm)}–${faNumber(r.maxCm)} سم</span>
                    <span class="small">کفی ${faNumber(r.insoleMm)}mm</span>
                  </div>`
                ).join('')}
              </div>
            </details>

            <div class="toolbar justify-end">
              <button type="button" class="btn btn-gold" id="fp-copy-size">📋 کپی راهنمای سایز برای مشتری</button>
            </div>
          </div>
        `
            : `
          <div class="fp-price-summary-grid">
            <div class="kpi-card hero-kpi">
              <span class="kpi-label">قیمت فروش نهایی</span>
              <strong class="kpi-value toman-amt" id="fp-final-price">${formatToman(priceRes.finalCustomerPrice)}</strong>
              <span class="kpi-sub">بهای تمام‌شده: ${formatToman(priceRes.totalCost)}</span>
            </div>
            <div class="kpi-card ${priceRes.netProfit >= 0 ? 'ok' : 'bad'}">
              <span class="kpi-label">سود خالص هر سفارش</span>
              <strong class="kpi-value toman-amt" id="fp-net-profit">${formatToman(priceRes.netProfit)}</strong>
              <span class="kpi-sub">حاشیه سود: ${faNumber(priceRes.realMarginPct)}٪ · مارکاپ: ${faNumber(priceRes.markupPct)}٪</span>
            </div>
          </div>

          <div class="fp-control-card stack">
            <div class="field">
              <label for="fp-prod-name">نام محصول (برای متن فاکتور مشتری)</label>
              <input type="text" class="input" id="fp-prod-name" value="${esc(toolState.pricing.productName)}" placeholder="مثلاً: بوت چرم طبیعی عسلی" />
            </div>

            <div class="fp-mode-switch" role="group" aria-label="حالت محاسبه قیمت">
              <button type="button" class="btn btn-sm ${toolState.pricing.mode === 'margin' ? 'btn-primary' : ''}" data-fp-pmode="margin">محاسبه از درصد سود</button>
              <button type="button" class="btn btn-sm ${toolState.pricing.mode === 'price' ? 'btn-primary' : ''}" data-fp-pmode="price">محاسبه از قیمت فروش</button>
            </div>

            <div class="fp-grid-2">
              <div class="field">
                <label for="fp-buy">قیمت خرید / تولید (تومان)</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-buy" data-min="0" data-step="10000" value="${esc(toolState.pricing.buyCost)}" />
              </div>
              ${
                toolState.pricing.mode === 'margin'
                  ? `<div class="field">
                      <label for="fp-margin">حاشیه سود هدف (٪)</label>
                      <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-margin" data-min="0" data-max="85" data-step="1" value="${esc(toolState.pricing.targetMarginPct)}" />
                    </div>`
                  : `<div class="field">
                      <label for="fp-sell">قیمت فروش مدنظر (تومان)</label>
                      <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-sell" data-min="0" data-step="10000" value="${esc(toolState.pricing.manualSellPrice)}" />
                    </div>`
              }
              <div class="field">
                <label for="fp-pack">بسته‌بندی و جعبه (تومان)</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-pack" data-min="0" data-step="5000" value="${esc(toolState.pricing.packagingCost)}" />
              </div>
              <div class="field">
                <label for="fp-ship">هزینه ارسال / پست (تومان)</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-ship" data-min="0" data-step="5000" value="${esc(toolState.pricing.shippingCost)}" />
              </div>
              <div class="field">
                <label for="fp-comm">پورسانت فروشنده (٪)</label>
                <input type="text" inputmode="decimal" data-numeric="decimal" class="input ltr" id="fp-comm" data-min="0" data-max="40" data-step="0.5" value="${esc(toolState.pricing.commissionPct)}" />
              </div>
              <div class="field">
                <label for="fp-gw">کارمزد درگاه/پلتفرم (٪)</label>
                <input type="text" inputmode="decimal" data-numeric="decimal" class="input ltr" id="fp-gw" data-min="0" data-max="30" data-step="0.5" value="${esc(toolState.pricing.gatewayPct)}" />
              </div>
              <div class="field fp-span-2">
                <label for="fp-disc">تخفیف مشتری (تومان)</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="fp-disc" data-min="0" data-step="10000" value="${esc(toolState.pricing.discountAmt)}" />
              </div>
            </div>

            <div class="fp-breakdown small">
              <span>کارمزد درگاه: <strong>${formatToman(priceRes.gatewayFee)}</strong></span>
              <span>پورسانت: <strong>${formatToman(priceRes.sellerCommission)}</strong></span>
              ${priceRes.discountAmt > 0 ? `<span>قیمت قبل تخفیف: <strong>${formatToman(priceRes.grossPrice)}</strong></span>` : ''}
            </div>

            <div class="toolbar justify-between">
              ${canAcc ? '<button type="button" class="btn btn-sm" id="fp-go-acc">🧮 رفتن به حسابداری</button>' : '<span></span>'}
              <button type="button" class="btn btn-gold" id="fp-copy-quote">📋 کپی اعلام قیمت برای مشتری</button>
            </div>
          </div>
        `
        }
      </div>
    `;
  };

  openDialog({
    title: '📏 ابزار اندازه‌گیری پا و قیمت‌گذاری',
    bottomSheet: true,
    html: renderContent(),
    onMount(body, close) {
      const bindEvents = () => {
        const rerender = () => {
          body.innerHTML = renderContent();
          bindEvents();
        };

        const updateFootLive = () => {
          const res = calculateFootSize(toolState.foot);
          const outEl = body.querySelector('#fp-eu-out');
          if (outEl) outEl.textContent = faNumber(res.euSize);
          const noteEl = body.querySelector('#fp-fit-note');
          if (noteEl) noteEl.textContent = res.fitAdvice;
          const bar = body.querySelector('.fp-ruler-bar');
          if (bar) bar.value = Math.round(Math.max(4, Math.min(96, ((toolState.foot.lengthCm - 21.5) / 9.5) * 100)));
        };

        body.querySelectorAll('[data-fp-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            toolState.tab = btn.dataset.fpTab;
            rerender();
          });
        });

        // Foot measurement events
        const syncFootLen = (nextVal) => {
          const clamped = Math.max(21.5, Math.min(31.0, Number(nextVal) || 26.0));
          toolState.foot.lengthCm = Number(clamped.toFixed(1));
          rerender();
        };
        body.querySelector('#fp-len-minus')?.addEventListener('click', () => syncFootLen(toolState.foot.lengthCm - 0.2));
        body.querySelector('#fp-len-plus')?.addEventListener('click', () => syncFootLen(toolState.foot.lengthCm + 0.2));
        body.querySelector('#fp-len-num')?.addEventListener('input', (e) => {
          const v = parseNumericInput(e.target.value, { fallback: NaN });
          if (!Number.isFinite(v) || v < 21.5 || v > 31.0) return;
          toolState.foot.lengthCm = Number(v.toFixed(1));
          const rangeEl = body.querySelector('#fp-len-range');
          if (rangeEl) rangeEl.value = String(toolState.foot.lengthCm);
          updateFootLive();
        });
        body.querySelector('#fp-len-range')?.addEventListener('input', (e) => {
          toolState.foot.lengthCm = Number(parseNumericInput(e.target.value, { fallback: 25 }).toFixed(1));
          const numEl = body.querySelector('#fp-len-num');
          if (numEl) numEl.value = String(toolState.foot.lengthCm);
          updateFootLive();
        });
        body.querySelector('#fp-width')?.addEventListener('change', (e) => {
          toolState.foot.widthType = e.target.value;
          rerender();
        });
        body.querySelector('#fp-gender')?.addEventListener('change', (e) => {
          toolState.foot.gender = e.target.value;
          rerender();
        });
        body.querySelector('#fp-leather')?.addEventListener('change', (e) => {
          toolState.foot.leather = e.target.value;
          rerender();
        });
        body.querySelector('#fp-copy-size')?.addEventListener('click', () => {
          const r = calculateFootSize(toolState.foot);
          const txt = [
            `📏 راهنمای سایز امپراطور چرم`,
            `طول کف پا: ${faNumber(r.lengthCm)} سانتی‌متر`,
            `✅ سایز پیشنهادی شما: ${faNumber(r.euSize)}${r.altSize ? ` (یا ${faNumber(r.altSize)} برای آزادی بیشتر)` : ''}`,
            `طول کفی استاندارد: ${faNumber(r.insoleMm)} میلی‌متر`,
            `💡 ${r.fitAdvice}`,
          ].join('\n');
          copyText(txt, 'راهنمای سایز برای ارسال به مشتری کپی شد.');
        });

        // Pricing events
        body.querySelectorAll('[data-fp-pmode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            toolState.pricing.mode = btn.dataset.fpPmode;
            rerender();
          });
        });
        const bindNum = (sel, key) => {
          body.querySelector(sel)?.addEventListener('change', (e) => {
            toolState.pricing[key] = parseNumericInput(e.target.value, { fallback: 0 });
            rerender();
          });
        };
        body.querySelector('#fp-prod-name')?.addEventListener('input', (e) => {
          toolState.pricing.productName = e.target.value;
        });
        bindNum('#fp-buy', 'buyCost');
        bindNum('#fp-margin', 'targetMarginPct');
        bindNum('#fp-sell', 'manualSellPrice');
        bindNum('#fp-pack', 'packagingCost');
        bindNum('#fp-ship', 'shippingCost');
        bindNum('#fp-comm', 'commissionPct');
        bindNum('#fp-gw', 'gatewayPct');
        bindNum('#fp-disc', 'discountAmt');

        body.querySelector('#fp-copy-quote')?.addEventListener('click', () => {
          const p = calculateProductPricing(toolState.pricing);
          const name = (toolState.pricing.productName || 'محصول چرم طبیعی').trim();
          const lines = [
            `👑 امپراطور چرم`,
            `محصول: ${name}`,
            p.discountAmt > 0 ? `قیمت اصلی: ${formatToman(p.grossPrice)}` : '',
            p.discountAmt > 0 ? `تخفیف ویژه شما: ${formatToman(p.discountAmt)}` : '',
            `💳 مبلغ قابل پرداخت: ${formatToman(p.finalCustomerPrice)}`,
            `📦 ارسال با بسته‌بندی اختصاصی امپراطور چرم`,
          ].filter(Boolean);
          copyText(lines.join('\n'), 'متن اعلام قیمت برای مشتری کپی شد.');
        });

        body.querySelector('#fp-go-acc')?.addEventListener('click', () => {
          close();
          ctx?.navigate?.('accounting');
        });
      };

      bindEvents();
    },
  });
}
