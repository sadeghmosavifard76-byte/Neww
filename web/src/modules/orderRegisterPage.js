/**
 * صفحه مستقل ثبت سفارش جدید (مرحله ۰ — سریع و کامل)
 * - طراحی موبایل‌اول با چارچوب چرم و کرم امپراطور چرم، راست‌به‌چپ فارسی
 * - محاسبه لحظه‌ای هماهنگ با سرور: نهایی = جمع (تعداد × قیمت) − تخفیف | مانده = نهایی − پرداختی
 * - پشتیبانی از رنگ، سایز، تأمین‌کننده و یادداشت هر ردیف، تخفیف مبلغی/درصدی، کنارگذاشتن بیعانه و آپلود چند رسید
 * - بارگذاری تنبل (lazy dynamic import) تا حجم بارگذاری اولیه ثابت بماند
 */

import { esc, sessionStore } from '../core/security.js';
import { faNumber, formatToman, parseAmount, toJalaliISO } from '../core/jalali.js';
import { toCanonicalPhone, buildAllCustomerProfiles } from '../core/crmEngine.js';
import { workflowApi, fileToBase64 } from '../core/orderWorkflow.js';
import { showToast, showBusy, hideBusy } from '../ui/feedback.js';

const ICON_BACK = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
const ICON_CART = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>';
const ICON_USER = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5z"/></svg>';
const ICON_BAG = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_TRASH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
const ICON_CAM = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

function calcTotals(lines, discountInput, discountType, paidVal) {
  let subtotal = 0;
  for (const ln of lines) {
    const qty = Math.max(0, Number(ln.qty) || 0);
    const unit = Math.max(0, Number(ln.unitPrice) || 0);
    subtotal += Math.round(qty * unit);
  }
  const rawDisc = Math.max(0, Number(discountInput) || 0);
  const discount = discountType === 'percent'
    ? Math.min(subtotal, Math.round(subtotal * (Math.min(100, rawDisc) / 100)))
    : Math.min(subtotal, Math.round(rawDisc));
  const finalAmount = Math.max(0, subtotal - discount);
  const paid = Math.max(0, Math.round(Number(paidVal) || 0));
  const remaining = Math.max(0, finalAmount - paid);
  return { subtotal, discount, finalAmount, paid, remaining };
}

export function openOrderRegisterPage(ctx, { linkOrder = null, prefill = null, onSaved = null } = {}) {
  const existingOverlay = document.getElementById('wf-v2-register-page');
  if (existingOverlay) existingOverlay.remove();

  const state = ctx.store.getState();
  const colors = Array.isArray(state.lists?.colors) && state.lists.colors.length ? state.lists.colors : ['مشکی', 'قهوه‌ای', 'عسلی'];
  const sizes = Array.isArray(state.lists?.sizes) && state.lists.sizes.length ? state.lists.sizes : ['تک‌سایز', '38', '39', '40', '41', '42', '43', '44'];
  const sellers = Array.isArray(state.lists?.sellers) && state.lists.sellers.length ? state.lists.sellers : [''];
  const suppliers = Array.isArray(state.lists?.suppliers) ? state.lists.suppliers : [];
  const allProfiles = buildAllCustomerProfiles(state);
  const user = sessionStore.getUser?.() || null;

  const lines = [
    {
      lineId: `ln_${Date.now()}_0`,
      name: linkOrder?.product || prefill?.product || '',
      color: prefill?.color || colors[0] || '',
      size: prefill?.size || sizes[0] || '',
      qty: 1,
      unitPrice: Number(linkOrder?.amount || prefill?.amount || 0) || 0,
      supplier: suppliers[0] || '',
      note: '',
    },
  ];
  const receiptFiles = [];
  const previewUrls = [];

  const overlay = document.createElement('div');
  overlay.id = 'wf-v2-register-page';
  overlay.className = 'wf-v2-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'ثبت سفارش جدید');

  const revokePreviews = () => {
    while (previewUrls.length) {
      try { URL.revokeObjectURL(previewUrls.pop()); } catch { /* ignore */ }
    }
  };
  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closePage();
    }
  };
  const closePage = () => {
    document.removeEventListener('keydown', onKeyDown);
    revokePreviews();
    overlay.remove();
  };
  document.addEventListener('keydown', onKeyDown);

  const renderLinesHtml = () => lines.map((ln, idx) => `
    <div class="wf-l-prod-row" data-reg-line="${idx}">
      <div class="wf-l-prod-top">
        <div class="wf-l-prod-thumb" aria-hidden="true">${ICON_BAG}</div>
        <div class="wf-l-prod-info">
          <div class="field">
            <label>نام محصول *</label>
            <input class="input" data-ln-f="name" data-idx="${idx}" value="${esc(ln.name)}" placeholder="مثلاً کیف یا کفش چرم" required />
          </div>
          <div class="toolbar gap-xs wrap">
            <div class="wf-l-qty-step" aria-label="تعداد">
              <button type="button" class="wf-l-qty-btn" data-qty-dec="${idx}" aria-label="کاهش تعداد">−</button>
              <input class="wf-l-qty-val ltr" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="999" data-ln-f="qty" data-idx="${idx}" value="${esc(ln.qty)}" />
              <button type="button" class="wf-l-qty-btn" data-qty-inc="${idx}" aria-label="افزایش تعداد">+</button>
            </div>
            <span class="small muted">عدد</span>
          </div>
        </div>
        ${lines.length > 1
          ? `<button type="button" class="wf-l-trash-btn" data-reg-rm="${idx}" aria-label="حذف محصول">${ICON_TRASH}</button>`
          : `<span class="small muted">کالای ${faNumber(idx + 1)}</span>`}
      </div>
      <div class="wf-v2-grid-2">
        <div class="field">
          <label>قیمت فروش واحد (تومان)</label>
          <input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-ln-f="unitPrice" data-idx="${idx}" value="${ln.unitPrice ? esc(ln.unitPrice) : ''}" placeholder="0" />
        </div>
        <div class="field">
          <label>تأمین‌کننده (برای انبار)</label>
          <input class="input" list="reg-sups-list" data-ln-f="supplier" data-idx="${idx}" value="${esc(ln.supplier)}" placeholder="انبار خودمان یا کارگاه" />
        </div>
      </div>
      <div class="wf-v2-grid-3">
        <div class="field">
          <label>رنگ</label>
          <input class="input" list="reg-colors-list" data-ln-f="color" data-idx="${idx}" value="${esc(ln.color)}" placeholder="مشکی" />
        </div>
        <div class="field">
          <label>سایز</label>
          <input class="input" list="reg-sizes-list" data-ln-f="size" data-idx="${idx}" value="${esc(ln.size)}" placeholder="42" />
        </div>
        <div class="field">
          <label>یادداشت کالا</label>
          <input class="input" data-ln-f="note" data-idx="${idx}" value="${esc(ln.note)}" placeholder="اختیاری" />
        </div>
      </div>
    </div>
  `).join('');

  overlay.innerHTML = `
    <datalist id="reg-colors-list">${colors.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
    <datalist id="reg-sizes-list">${sizes.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
    <datalist id="reg-sups-list">${suppliers.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>

    <header class="wf-l-header">
      <div class="wf-l-status-wrap">
        <span class="wf-l-cart-badge" aria-hidden="true">${ICON_CART}<span class="wf-l-cart-count" id="reg-cart-count">${faNumber(lines.length)}</span></span>
        <span class="wf-l-status-pill"><span class="wf-l-status-dot is-warn"></span>در حال ثبت</span>
      </div>
      <div class="wf-l-header-center">
        <h2 class="wf-v2-header-title">ثبت سفارش</h2>
        <div class="wf-v2-header-sub">سریع و کامل</div>
      </div>
      <button type="button" class="wf-l-back-btn" id="reg-close-btn" aria-label="بستن">${ICON_BACK}</button>
    </header>

    <form id="reg-order-form" class="wf-v2-body">
      <section class="wf-l-section">
        <div class="wf-l-section-head">
          <span class="wf-l-section-title">اطلاعات مشتری و ارسال</span>
        </div>
        <div class="wf-l-section-body">
          <div class="wf-l-cust-cell">
            <span class="wf-l-avatar" aria-hidden="true">${ICON_USER}</span>
            <div class="wf-l-cust-meta">
              <span class="wf-l-cust-name">اطلاعات خریدار</span>
              <span class="small muted">با واردکردن شماره، سوابق مشتری خودکار پر می‌شود</span>
            </div>
          </div>
          <div class="wf-v2-grid-2">
            <div class="field">
              <label for="reg-phone">شماره تماس *</label>
              <input class="input ltr" id="reg-phone" inputmode="tel" value="${esc(linkOrder?.phone || prefill?.phone || '')}" placeholder="0912..." required />
              <div class="small muted" id="reg-cust-match"></div>
            </div>
            <div class="field">
              <label for="reg-name">نام و نام خانوادگی *</label>
              <input class="input" id="reg-name" value="${esc(linkOrder?.name || prefill?.customerName || '')}" placeholder="نام مشتری" required />
            </div>
          </div>
          <div class="wf-v2-grid-2">
            <div class="field">
              <label for="reg-city">شهر *</label>
              <input class="input" id="reg-city" value="${esc(linkOrder?.city || prefill?.city || '')}" placeholder="مثلاً تهران" required />
            </div>
            <div class="field">
              <label for="reg-postal">کد پستی</label>
              <input class="input ltr" id="reg-postal" inputmode="numeric" value="${esc(linkOrder?.postal_code || prefill?.postal_code || '')}" placeholder="10 رقم" />
            </div>
          </div>
          <div class="field">
            <label for="reg-address">آدرس کامل</label>
            <textarea class="textarea" id="reg-address" rows="2" placeholder="خیابان، کوچه، پلاک، واحد...">${esc(linkOrder?.address || prefill?.address || '')}</textarea>
          </div>
        </div>
      </section>

      <details class="wf-l-section" open>
        <summary class="wf-l-section-head">
          <span class="wf-l-section-title">🛍️ محصولات سفارش (<span id="reg-lines-count">${faNumber(lines.length)}</span>)</span>
          <span class="small">▾</span>
        </summary>
        <div class="wf-l-section-body">
          <div id="reg-lines-wrap" class="stack gap-sm">${renderLinesHtml()}</div>
          <button type="button" class="wf-l-add-prod-btn" id="reg-add-line">＋ افزودن محصول</button>
        </div>
      </details>

      <div class="wf-l-split-2">
        <section class="wf-l-section">
          <div class="wf-l-section-head">
            <span class="wf-l-section-title">💳 مبلغ پرداختی</span>
          </div>
          <div class="wf-l-section-body">
            <div class="field">
              <label for="reg-paid">پرداخت‌شده / بیعانه (تومان)</label>
              <input class="input ltr" id="reg-paid" type="text" inputmode="numeric" data-numeric="int" value="${esc(linkOrder?.amount || '')}" placeholder="0" />
            </div>
            <div class="field">
              <label for="reg-pay-method">روش پرداخت</label>
              <select class="select" id="reg-pay-method">
                <option value="card">کارت‌به‌کارت</option>
                <option value="gateway">درگاه پرداخت</option>
                <option value="snapppay">اقساطی پلتفرم</option>
                <option value="deposit">بیعانه / تسویه</option>
                <option value="cod">پرداخت در محل</option>
              </select>
            </div>
          </div>
        </section>

        <section class="wf-l-section">
          <div class="wf-l-section-head">
            <span class="wf-l-section-title">٪ تخفیف</span>
          </div>
          <div class="wf-l-section-body">
            <div class="field">
              <label for="reg-discount-type">نوع تخفیف</label>
              <select class="select" id="reg-discount-type">
                <option value="amount">مبلغی (تومان)</option>
                <option value="percent">درصدی (%)</option>
              </select>
            </div>
            <div class="field">
              <label for="reg-discount">مقدار تخفیف</label>
              <input class="input ltr" id="reg-discount" type="text" inputmode="numeric" data-numeric="int" value="0" />
            </div>
          </div>
        </section>
      </div>

      <section class="wf-l-section">
        <div class="wf-l-section-head">
          <span class="wf-l-section-title">🖼️ رسید و پرداخت (مخفی از بسته‌بند)</span>
        </div>
        <div class="wf-l-section-body">
          <div class="wf-l-receipt-row" id="reg-receipt-row">
            <label class="wf-l-upload-tile" for="reg-receipt">
              ${ICON_CAM}
              <span>افزودن عکس</span>
              <input type="file" id="reg-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
            </label>
            <div id="reg-receipt-thumbs" class="toolbar gap-xs wrap"></div>
          </div>
          <label class="wf-l-check small">
            <input type="checkbox" id="reg-hold-deposit" />
            <span><strong>کنارگذاشته / منتظر تسویه</strong> (تا تکمیل تسویه به صف فوری انبار نرود)</span>
          </label>
        </div>
      </section>

      <section class="wf-l-section">
        <div class="wf-l-section-head">
          <span class="wf-l-section-title">✎ توضیحات سفارش</span>
        </div>
        <div class="wf-l-section-body">
          <div class="field">
            <label for="reg-seller">فروشنده مسئول</label>
            <input class="input" list="reg-sellers-list" id="reg-seller" value="${esc(linkOrder?.seller || user?.name || sellers[0] || '')}" />
            <datalist id="reg-sellers-list">${sellers.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
          </div>
          <div class="field">
            <label for="reg-note">توضیحات تکمیلی</label>
            <textarea class="textarea" id="reg-note" rows="2" placeholder="توضیحات تکمیلی را اینجا بنویسید...">${esc(linkOrder ? 'ثبت‌شده از سفارش لینکی' : '')}</textarea>
          </div>
          <div class="wf-v2-summary-grid" id="reg-summary">
            <div class="wf-v2-summary-item"><span class="lbl">جمع اقلام</span><span class="val" id="reg-sum-sub">۰ تومان</span></div>
            <div class="wf-v2-summary-item"><span class="lbl">تخفیف</span><span class="val" id="reg-sum-disc">۰ تومان</span></div>
            <div class="wf-v2-summary-item"><span class="lbl">مبلغ نهایی</span><span class="val" id="reg-sum-final">۰ تومان</span></div>
            <div class="wf-v2-summary-item"><span class="lbl">پرداخت‌شده</span><span class="val" id="reg-sum-paid">۰ تومان</span></div>
            <div class="wf-v2-summary-item is-remaining"><span class="lbl">مانده</span><span class="val" id="reg-sum-rem">۰ تومان</span></div>
          </div>
        </div>
      </section>
    </form>

    <footer class="wf-v2-footer">
      <div class="wf-v2-footer-inner">
        <button type="button" class="wf-l-btn-cream" id="reg-cancel-btn">بازگشت ←</button>
        <div class="wf-l-footer-total">
          <span class="lbl">جمع کل</span>
          <span class="val" id="reg-foot-final">۰ تومان</span>
        </div>
        <button type="submit" form="reg-order-form" class="wf-v2-btn-leather" id="reg-submit-btn">✓ ثبت سفارش نهایی</button>
      </div>
    </footer>
  `;

  document.body.appendChild(overlay);
  const wireNumeric = () => {
    import('../ui/numericInput.js').then((m) => m.enhanceNumericInputs(overlay)).catch(() => {});
  };
  wireNumeric();

  const linesWrap = overlay.querySelector('#reg-lines-wrap');
  const discountEl = overlay.querySelector('#reg-discount');
  const discountTypeEl = overlay.querySelector('#reg-discount-type');
  const paidEl = overlay.querySelector('#reg-paid');
  const payMethodEl = overlay.querySelector('#reg-pay-method');
  const holdEl = overlay.querySelector('#reg-hold-deposit');
  const phoneEl = overlay.querySelector('#reg-phone');
  const nameEl = overlay.querySelector('#reg-name');
  const cityEl = overlay.querySelector('#reg-city');
  const postalEl = overlay.querySelector('#reg-postal');
  const addrEl = overlay.querySelector('#reg-address');
  const matchEl = overlay.querySelector('#reg-cust-match');
  const rcptInput = overlay.querySelector('#reg-receipt');
  const rcptThumbs = overlay.querySelector('#reg-receipt-thumbs');

  const updateCounters = () => {
    const cnt = faNumber(lines.length);
    const lc = overlay.querySelector('#reg-lines-count');
    const cc = overlay.querySelector('#reg-cart-count');
    if (lc) lc.textContent = cnt;
    if (cc) cc.textContent = cnt;
  };

  const updateSummary = () => {
    const t = calcTotals(lines, parseAmount(discountEl.value), discountTypeEl.value, parseAmount(paidEl.value));
    overlay.querySelector('#reg-sum-sub').textContent = formatToman(t.subtotal);
    overlay.querySelector('#reg-sum-disc').textContent = formatToman(t.discount);
    overlay.querySelector('#reg-sum-final').textContent = formatToman(t.finalAmount);
    overlay.querySelector('#reg-foot-final').textContent = formatToman(t.finalAmount);
    overlay.querySelector('#reg-sum-paid').textContent = formatToman(t.paid);
    overlay.querySelector('#reg-sum-rem').textContent = formatToman(t.remaining);
  };

  const renderReceipts = () => {
    revokePreviews();
    rcptThumbs.innerHTML = receiptFiles.map((file, idx) => {
      if (file.type?.startsWith('image/')) {
        const u = URL.createObjectURL(file);
        previewUrls.push(u);
        return `<div class="wf-l-rcpt-thumb"><img src="${u}" alt="${esc(file.name)}" /><button type="button" class="wf-l-rcpt-rm" data-rcpt-rm="${idx}" aria-label="حذف عکس">×</button></div>`;
      }
      return `<div class="wf-l-rcpt-thumb"><span>📄 ${esc(file.name)}</span><button type="button" class="wf-l-rcpt-rm" data-rcpt-rm="${idx}" aria-label="حذف فایل">×</button></div>`;
    }).join('');
    rcptThumbs.querySelectorAll('[data-rcpt-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.rcptRm);
        receiptFiles.splice(i, 1);
        renderReceipts();
      });
    });
  };

  rcptInput.addEventListener('change', () => {
    for (const f of Array.from(rcptInput.files || [])) {
      if (receiptFiles.length >= 6) break;
      receiptFiles.push(f);
    }
    rcptInput.value = '';
    renderReceipts();
  });

  const bindLineInputs = () => {
    linesWrap.querySelectorAll('[data-ln-f]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.idx);
        const f = inp.dataset.lnF;
        if (!lines[idx]) return;
        lines[idx][f] = f === 'unitPrice' ? parseAmount(inp.value) : (f === 'qty' ? Math.max(1, parseAmount(inp.value) || 1) : inp.value);
        if (f === 'unitPrice' || f === 'qty') updateSummary();
      });
    });
    linesWrap.querySelectorAll('[data-qty-inc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qtyInc);
        if (!lines[idx]) return;
        lines[idx].qty = Math.min(999, (Number(lines[idx].qty) || 1) + 1);
        const inp = linesWrap.querySelector(`[data-ln-f="qty"][data-idx="${idx}"]`);
        if (inp) inp.value = String(lines[idx].qty);
        updateSummary();
      });
    });
    linesWrap.querySelectorAll('[data-qty-dec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qtyDec);
        if (!lines[idx]) return;
        lines[idx].qty = Math.max(1, (Number(lines[idx].qty) || 1) - 1);
        const inp = linesWrap.querySelector(`[data-ln-f="qty"][data-idx="${idx}"]`);
        if (inp) inp.value = String(lines[idx].qty);
        updateSummary();
      });
    });
    linesWrap.querySelectorAll('[data-reg-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.regRm);
        if (lines.length > 1) {
          lines.splice(idx, 1);
          linesWrap.innerHTML = renderLinesHtml();
          bindLineInputs();
          wireNumeric();
          updateCounters();
          updateSummary();
        }
      });
    });
  };

  overlay.querySelector('#reg-add-line').addEventListener('click', () => {
    lines.push({
      lineId: `ln_${Date.now()}_${lines.length}`,
      name: '',
      color: colors[0] || '',
      size: sizes[0] || '',
      qty: 1,
      unitPrice: 0,
      supplier: suppliers[0] || '',
      note: '',
    });
    linesWrap.innerHTML = renderLinesHtml();
    bindLineInputs();
    wireNumeric();
    updateCounters();
    updateSummary();
  });

  phoneEl.addEventListener('input', () => {
    const canon = toCanonicalPhone(phoneEl.value);
    const prof = canon ? allProfiles.find((p) => p.phone === canon) : null;
    if (prof) {
      matchEl.textContent = `مشتری قبلی پیدا شد: ${prof.name || ''} (${prof.city || ''})`;
      if (!nameEl.value.trim() && prof.name) nameEl.value = prof.name;
      if (!cityEl.value.trim() && prof.city) cityEl.value = prof.city;
      if (!postalEl.value.trim() && prof.postal_code) postalEl.value = prof.postal_code;
      if (!addrEl.value.trim() && prof.address) addrEl.value = prof.address;
    } else {
      matchEl.textContent = '';
    }
  });

  payMethodEl.addEventListener('change', () => {
    if (payMethodEl.value === 'deposit') holdEl.checked = true;
  });

  discountEl.addEventListener('input', updateSummary);
  discountTypeEl.addEventListener('change', updateSummary);
  paidEl.addEventListener('input', updateSummary);
  overlay.querySelector('#reg-close-btn').addEventListener('click', closePage);
  overlay.querySelector('#reg-cancel-btn').addEventListener('click', closePage);

  let isSubmitting = false;
  let submittedDone = false;
  overlay.querySelector('#reg-order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting || submittedDone || !overlay.isConnected) return;
    const customerName = nameEl.value.trim();
    const phone = phoneEl.value.trim();
    const city = cityEl.value.trim();
    const validLines = lines.filter((ln) => String(ln.name || '').trim());
    if (!customerName || !phone || !city) {
      showToast('نام، شماره تماس و شهر مشتری الزامی است.', 'warn');
      return;
    }
    const canonPhone = toCanonicalPhone(phone);
    if (!canonPhone || canonPhone.length < 10) {
      showToast('شماره موبایل / تلفن مشتری معتبر نیست.', 'warn');
      phoneEl.focus();
      return;
    }
    if (!validLines.length) {
      showToast('حداقل یک کالا وارد کنید.', 'warn');
      return;
    }
    const isNeg = (raw) => /^-/.test(String(raw || '').trim());
    if (isNeg(discountEl.value) || isNeg(paidEl.value)) {
      showToast('مبلغ پرداختی یا تخفیف نمی‌تواند منفی باشد.', 'warn');
      return;
    }
    const hasNegLine = Array.from(linesWrap.querySelectorAll('[data-ln-f="unitPrice"]')).some((el) => isNeg(el.value));
    if (hasNegLine) {
      showToast('قیمت کالا نمی‌تواند منفی باشد.', 'warn');
      return;
    }
    isSubmitting = true;
    const totals = calcTotals(validLines, parseAmount(discountEl.value), discountTypeEl.value, parseAmount(paidEl.value));
    const holdForDeposit = Boolean(holdEl.checked);
    const nowTs = Date.now();
    const newId = `ord_${nowTs}_${Math.random().toString(36).slice(2, 7)}`;
    const firstLn = validLines[0];
    const orderCode = ctx.store.nextOrderCode ? ctx.store.nextOrderCode() : 0;
    const orderObj = {
      id: newId,
      oc: orderCode,
      code: orderCode,
      date: toJalaliISO(),
      customerName,
      phone,
      displayPhone: phone,
      city,
      postal_code: postalEl.value.trim(),
      postalCode: postalEl.value.trim(),
      address: addrEl.value.trim(),
      product: validLines.length === 1 ? firstLn.name.trim() : `${firstLn.name.trim()} و ${faNumber(validLines.length - 1)} قلم دیگر`,
      color: firstLn.color || '',
      size: firstLn.size || '',
      qty: validLines.reduce((s, l) => s + Math.max(1, Number(l.qty) || 1), 0),
      amount: totals.finalAmount,
      amountToman: totals.finalAmount,
      discountAmount: totals.discount,
      paidAmount: totals.paid,
      deposit: totals.paid,
      remaining: totals.remaining,
      paymentMethod: payMethodEl.value,
      seller: overlay.querySelector('#reg-seller').value.trim() || user?.name || '',
      sellerUserId: String(user?.uid || user?.id || ''),
      status: 'pending',
      packed: false,
      shipStatus: 'unshipped',
      holdForDeposit,
      notes: overlay.querySelector('#reg-note').value.trim(),
      lines: validLines.map((ln, idx) => ({
        lineId: `${newId}_ln_${idx + 1}`,
        name: ln.name.trim(),
        color: String(ln.color || '').trim(),
        size: String(ln.size || '').trim(),
        qty: Math.max(1, Number(ln.qty) || 1),
        unitPrice: Math.max(0, Number(ln.unitPrice) || 0),
        supplier: String(ln.supplier || '').trim(),
        note: String(ln.note || '').trim(),
      })),
      workflow: {
        stage: holdForDeposit ? 'on_hold_deposit' : 'awaiting_warehouse',
        wfVersion: 1,
        stageEnteredAt: nowTs,
        events: [
          {
            id: `wfe_${nowTs}`,
            at: nowTs,
            actor: String(user?.name || user?.email || 'فروشنده'),
            actorRole: 'seller',
            action: 'order_created',
            fromStage: '',
            toStage: holdForDeposit ? 'on_hold_deposit' : 'awaiting_warehouse',
            reason: holdForDeposit ? 'ثبت با بیعانه / منتظر تسویه' : 'ثبت سفارش جدید',
            note: '',
            attachments: [],
          },
        ],
      },
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    const submitBtn = overlay.querySelector('#reg-submit-btn');
    submitBtn.disabled = true;
    showBusy('در حال ثبت سفارش...');
    try {
      ctx.store.update((s) => {
        if (!Array.isArray(s.orders)) s.orders = [];
        s.orders.unshift(orderObj);
      }, `ثبت سفارش جدید برای ${customerName}`);

      // آپلود رسیدهای پرداخت روی سرور (کاملاً مخفی از بسته‌بند)
      if (receiptFiles.length && sessionStore.isAuthenticated()) {
        for (const recFile of receiptFiles) {
          try {
            const dataBase64 = await fileToBase64(recFile);
            const payload = {
              orderId: newId,
              kind: 'payment_receipt',
              fileName: recFile.name,
              dataBase64,
              hideFromPacker: true,
            };
            let upRes = await workflowApi.uploadAttachment(payload, ctx.store);
            if (!upRes?.ok && upRes?.status === 404) {
              await new Promise((r) => setTimeout(r, 1200));
              upRes = await workflowApi.uploadAttachment(payload, ctx.store);
            }
            if (!upRes?.ok) {
              showToast(`آپلود «${recFile.name}» انجام نشد؛ از پرونده سفارش دوباره آپلود کنید.`, 'warn');
            }
          } catch {
            showToast(`آپلود «${recFile.name}» انجام نشد؛ از پرونده سفارش دوباره آپلود کنید.`, 'warn');
          }
        }
      }

      submittedDone = true;
      showToast(holdForDeposit ? 'سفارش در وضعیت «منتظر تسویه» ثبت شد ✔' : 'سفارش ثبت شد و به انبار ارسال گردید ✔', 'ok');
      closePage();
      onSaved?.(orderObj);
    } finally {
      hideBusy();
      isSubmitting = false;
      submitBtn.disabled = false;
    }
  });

  bindLineInputs();
  updateCounters();
  updateSummary();
}
