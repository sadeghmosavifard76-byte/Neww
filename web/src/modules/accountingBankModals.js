/**
 * مودال‌های دفتر نقدینگی و تسویه تأمین‌کننده (گام ۵ و گام ۶)
 *
 * - مودال «ثبت واریز» و «ثبت برداشت» با ضمیمه عکس رسید (photoStore.js) و متن رسید
 *   + پیش‌نمایش زنده موجودی پیش و پس از تراکنش
 * - مودال مشاهده رسید تراکنش
 * - مودال «تسویه با تأمین‌کننده» (۴ عدد بالای صفحه + در انتظار تحویل + تخصیص به رسیدهای تحویل + رسید عکس/متن)
 * - مودال سریع «ثبت تحویل به انبار» (پشتیبانی تکی/گروهی، تعداد جزئی، اختلاف فاکتور با انتخاب مبنا و عکس مدارک)
 */

import { esc, hasPermission } from '../core/security.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { faNumber, faOrderCode, toJalaliISO } from '../core/jalali.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import { parseNumericInput } from '../ui/numericInput.js';
import {
  Money,
  Reports,
  Reconcile,
  SupplierDelivery,
  SUPPLIER_CHARGE_REASONS,
  SUPPLIER_CHARGE_REASON_LABELS,
  accRepo,
} from '../core/accountingEngine.js';
import { saveReceiptPhoto, getReceiptPhoto } from '../services/photoStore.js';

function fmtToman(n, masked = false) {
  if (masked) return '••••••';
  const v = Money.roundMoney(n);
  return `${v < 0 ? '−' : ''}${faNumber(Math.abs(v))} تومان`;
}

export const CASH_TXN_SOURCE_LABELS = Object.freeze({
  cash_sale: 'فروش نقدی / کارت',
  deposit: 'بیعانه مشتری',
  settlement: 'تسویه پلتفرم',
  pos_fee: 'کارمزد پوز / شاپرک',
  refund: 'بازپرداخت مرجوعی',
  expense: 'هزینه',
  supplier_payment: 'پرداخت تأمین‌کننده',
  supplier_refund: 'دریافت وجه از تأمین‌کننده',
  supplier_charge: 'کسر / جریمه‌ی تأمین‌کننده',
  owner: 'برداشت / آورده مالک',
  transfer: 'انتقال بین حساب‌ها',
  cheque: 'وصول چک',
  manual: 'واریز / برداشت دستی',
  discount_refund: 'برگشت تخفیف پلتفرم',
});

/** مشاهده عکس/متن رسید یک تراکنش یا پرداخت */
export function openCashReceiptViewerModal(txn, { masked = false } = {}) {
  const title = txn.direction === 'in' ? '🧾 رسید واریز' : '🧾 رسید برداشت / پرداخت';
  openDialog({
    title,
    bottomSheet: true,
    html: `
      <div class="view-container gap-sm">
        <div class="small muted">
          تاریخ: <strong>${esc(txn.date || '—')}</strong> ·
          مبلغ: <strong class="toman-amt">${esc(fmtToman(txn.amount, masked))}</strong>
        </div>
        ${txn.note ? `<div class="small">شرح: <strong>${esc(txn.note)}</strong></div>` : ''}
        <div id="cRV-img-box" class="receipt-img-wrap">
          ${txn.receiptImageId ? `<span class="small muted inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بارگذاری تصویر رسید...' })}</span>` : '<span class="small muted">تصویر رسیدی ضمیمه نشده است.</span>'}
        </div>
        ${
          txn.receiptText
            ? `<div class="panel"><div class="small muted">متن رسید:</div><div class="small mt-1">${esc(txn.receiptText)}</div></div>`
            : ''
        }
      </div>
    `,
    onMount(body) {
      if (txn.receiptImageId) {
        getReceiptPhoto(txn.receiptImageId)
          .then((rec) => {
            const box = body.querySelector('#cRV-img-box');
            if (!box) return;
            if (rec?.dataUrl) {
              box.innerHTML = `<img src="${esc(rec.dataUrl)}" alt="تصویر رسید" class="receipt-preview-img" />`;
            } else {
              box.innerHTML = '<span class="small muted">تصویر رسید روی این دستگاه یافت نشد.</span>';
            }
          })
          .catch(() => {
            const box = body.querySelector('#cRV-img-box');
            if (box) box.innerHTML = '<span class="small muted">خطا در خواندن تصویر رسید.</span>';
          });
      }
    },
  });
}

/**
 * مودال «ثبت واریز» / «ثبت برداشت» با ضمیمه‌ی عکس رسید (photoStore) و متن رسید + پیش‌نمایش زنده مانده
 */
export function openManualCashTxnModal({
  direction = 'in',
  defaultAccountId = '',
  accData,
  balances,
  actor = 'کاربر',
  masked = false,
  onDone = null,
}) {
  const activeAccounts = (accData?.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  if (!activeAccounts.length) {
    showToast('ابتدا یک حساب بانکی یا صندوق تعریف کنید.', 'warn');
    return;
  }
  const balMap = new Map((balances || []).map((b) => [b.id, b.computedBalance ?? 0]));
  const initAccId = activeAccounts.some((a) => a.id === defaultAccountId) ? defaultAccountId : activeAccounts[0].id;
  const isIn = direction === 'in';
  let uploadedReceiptImageId = '';

  openDialog({
    title: isIn ? '📥 ثبت واریز دستی به حساب' : '📤 ثبت برداشت دستی از حساب',
    bottomSheet: true,
    html: `
      <form id="manual-cash-txn-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="mct-acc">${isIn ? 'حساب مقصد (واریز به) *' : 'حساب مبدأ (برداشت از) *'}</label>
            <select class="select" id="mct-acc">
              ${activeAccounts
                .map(
                  (a) =>
                    `<option value="${esc(a.id)}" ${a.id === initAccId ? 'selected' : ''}>${esc(a.name)} (${esc(fmtToman(balMap.get(a.id) ?? 0, masked))})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="mct-amt">مبلغ صحیح (تومان) *</label>
            <input class="input ltr" id="mct-amt" inputmode="numeric" placeholder="مثلاً ۲۵۰۰۰۰۰" required />
          </div>
          <div class="field">
            <label for="mct-date">تاریخ (شمسی) *</label>
            <input class="input ltr" id="mct-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="mct-note">بابت / شرح تراکنش</label>
            <input class="input" id="mct-note" placeholder="${isIn ? 'مثلاً واریز فروش، شارژ تنخواه...' : 'مثلاً برداشت تنخواه، خرید فوری...'}" />
          </div>
        </div>

        <div class="panel" id="mct-preview-box">
          <div class="small muted">پیش‌نمایش اثر روی موجودی حساب: مبلغ را وارد کنید.</div>
        </div>

        <div class="field">
          <label for="mct-receipt-text">متن رسید بانکی / پیامک (اختیاری)</label>
          <textarea class="input" id="mct-receipt-text" rows="2" placeholder="متن پیامک بانک یا شماره پیگیری را پیست کنید..."></textarea>
          <div class="toolbar mt-1">
            <button type="button" class="btn btn-sm" id="mct-extract-btn">🔎 استخراج خودکار مبلغ و تاریخ از متن رسید</button>
          </div>
        </div>

        <div class="field">
          <label for="mct-receipt-file">تصویر رسید (JPG / PNG / WebP — بدون SVG)</label>
          <input class="input" type="file" id="mct-receipt-file" accept="image/jpeg,image/png,image/webp" />
          <div id="mct-img-status" class="small muted mt-1"></div>
        </div>

        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">${isIn ? '✓ ثبت واریز' : '✓ ثبت برداشت'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const accEl = body.querySelector('#mct-acc');
      const amtEl = body.querySelector('#mct-amt');
      const dateEl = body.querySelector('#mct-date');
      const noteEl = body.querySelector('#mct-note');
      const txtEl = body.querySelector('#mct-receipt-text');
      const fileEl = body.querySelector('#mct-receipt-file');
      const imgStatusEl = body.querySelector('#mct-img-status');
      const prevEl = body.querySelector('#mct-preview-box');

      const updatePreview = () => {
        const accId = accEl.value;
        const accName = activeAccounts.find((a) => a.id === accId)?.name || 'حساب';
        const before = balMap.get(accId) ?? 0;
        const parsed = Money.parseToman(amtEl.value, { strictInt: true });
        const amt = parsed.ok ? parsed.value : 0;
        const after = isIn ? before + amt : before - amt;
        const negWarn = !isIn && after < 0 ? '<div class="small bad-text mt-1">⚠️ هشدار: با این برداشت، موجودی حساب منفی می‌شود.</div>' : '';
        prevEl.innerHTML = `
          <div class="pay-inline-grid small">
            <span>حساب: <strong>${esc(accName)}</strong></span>
            <span>مانده قبل: <strong class="toman-amt">${esc(fmtToman(before, masked))}</strong></span>
            <span>تغییر: <strong class="toman-amt ${isIn ? 'ok-text' : 'bad-text'}">${isIn ? '+' : '−'}${esc(fmtToman(amt, masked))}</strong></span>
            <span>مانده بعد: <strong class="toman-amt ${after >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmtToman(after, masked))}</strong></span>
          </div>
          ${negWarn}
        `;
      };

      updatePreview();
      accEl?.addEventListener('change', updatePreview);
      amtEl?.addEventListener('input', updatePreview);

      body.querySelector('#mct-extract-btn')?.addEventListener('click', () => {
        const hints = Reconcile.extractSettlementReceiptHints(txtEl.value);
        if (!hints || hints.confidence === 'none') {
          showToast('عدد یا تاریخ معتبری در متن رسید پیدا نشد؛ لطفاً دستی وارد کنید.', 'warn');
          return;
        }
        if (hints.amount > 0) amtEl.value = String(hints.amount);
        if (hints.date) dateEl.value = hints.date;
        if (hints.trackingRef && !noteEl.value.trim()) noteEl.value = `پیگیری ${hints.trackingRef}`;
        updatePreview();
        showToast(
          hints.confidence === 'low'
            ? 'استخراج با اطمینان پایین انجام شد؛ لطفاً مبلغ و تاریخ را دقیق بررسی کنید.'
            : 'مبلغ و تاریخ از متن رسید استخراج شد (لطفاً بررسی و تأیید کنید).',
          hints.confidence === 'low' ? 'warn' : 'ok'
        );
      });

      fileEl?.addEventListener('change', async () => {
        const file = fileEl.files?.[0];
        if (!file) return;
        imgStatusEl.textContent = 'در حال فشرده‌سازی و ذخیره امن تصویر رسید...';
        try {
          const saved = await saveReceiptPhoto(file);
          uploadedReceiptImageId = saved.id;
          imgStatusEl.innerHTML = `<span class="ok-text">✓ تصویر رسید ذخیره شد</span><div class="receipt-img-wrap mt-1"><img src="${esc(saved.dataUrl)}" alt="پیش‌نمایش رسید" class="receipt-preview-img" /></div>`;
        } catch (err) {
          uploadedReceiptImageId = '';
          imgStatusEl.innerHTML = `<span class="bad-text">${esc(err.message)}</span>`;
        }
      });

      let submitting = false;
      body.querySelector('#manual-cash-txn-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        submitting = true;
        try {
          accRepo.addCashTxn(
            {
              accountId: accEl.value,
              direction: isIn ? 'in' : 'out',
              amount: amtEl.value,
              date: dateEl.value,
              source: { type: 'manual', id: '' },
              note: noteEl.value || (isIn ? 'واریز دستی' : 'برداشت دستی'),
              receiptImageId: uploadedReceiptImageId,
              receiptText: txtEl.value,
              status: 'confirmed',
            },
            { actor }
          );
          showToast(isIn ? 'واریز با موفقیت ثبت و به موجودی حساب اضافه شد.' : 'برداشت با موفقیت ثبت و از موجودی حساب کسر شد.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/**
 * مودال «تسویه با تأمین‌کننده» (گام ۶)
 * نمایش ۴ عدد کلیدی بالای صفحه (کل سفارش‌ها / تحویل‌گرفته / پرداخت‌شده / مانده قابل تسویه + در انتظار تحویل)
 * + انتخاب رسیدهای تحویل برای تخصیص (کامل یا جزئی) + عکس/متن رسید
 */
export function openSupplierSettlementModal({
  supplier,
  suppliers = [],
  accData,
  preselectedDeliveryId = '',
  actor = 'کاربر',
  masked = false,
  onDone = null,
}) {
  const activeAccounts = (accData?.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  const allSups = suppliers.length ? suppliers : supplier ? [supplier] : [];
  if (!allSups.length) {
    showToast('تأمین‌کننده‌ای برای ثبت پرداخت یافت نشد.', 'warn');
    return;
  }
  const initSupId = supplier?.id || allSups[0].id;
  let uploadedReceiptImageId = '';

  openDialog({
    title: `💳 تسویه با تأمین‌کننده${supplier ? ` · ${supplier.name}` : ''}`,
    bottomSheet: true,
    html: `
      <form id="sup-v6-pay-form" class="view-container gap-sm">
        <div class="field">
          <label for="sv6-sup">تأمین‌کننده *</label>
          <select class="select" id="sv6-sup">
            ${allSups
              .map((s) => {
                const dBal = s.dueBalance ?? s.balance ?? 0;
                const dLbl = dBal < 0 ? `طلب ما: ${fmtToman(Math.abs(dBal), masked)}` : `قابل تسویه: ${fmtToman(dBal, masked)}`;
                return `<option value="${esc(s.id)}" ${s.id === initSupId ? 'selected' : ''}>${esc(s.name)} (${esc(dLbl)})</option>`;
              })
              .join('')}
          </select>
        </div>

        <div id="sv6-kpis" class="kpi-grid acc-kpi-2x2"></div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sv6-from">برداشت از حساب *</label>
            <select class="select" id="sv6-from">
              ${activeAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="sv6-amt">مبلغ پرداختی (تومان، پرداخت جزئی مجاز) *</label>
            <input class="input ltr" id="sv6-amt" inputmode="numeric" required />
          </div>
          <div class="field">
            <label for="sv6-date">تاریخ پرداخت (شمسی) *</label>
            <input class="input ltr" id="sv6-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="sv6-method">روش پرداخت</label>
            <select class="select" id="sv6-method">
              <option value="کارت‌به‌کارت">کارت‌به‌کارت</option>
              <option value="شبا / پایا">شبا / پایا</option>
              <option value="نقد">نقد</option>
              <option value="چک">چک</option>
            </select>
          </div>
        </div>

        <div class="field">
          <div class="toolbar justify-between">
            <label>تخصیص به رسیدهای تحویل / سفارش‌های تحویل‌شده</label>
            <button type="button" class="btn btn-sm" id="sv6-fifo-btn">⚡ تخصیص خودکار FIFO</button>
          </div>
          <div id="sv6-deliv-list" class="stack mt-1"></div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sv6-note">شرح / شماره پیگیری</label>
            <input class="input" id="sv6-note" placeholder="توضیح تسویه" />
          </div>
          <div class="field">
            <label for="sv6-file">تصویر رسید واریز (JPG/PNG/WebP)</label>
            <input class="input" type="file" id="sv6-file" accept="image/jpeg,image/png,image/webp" />
          </div>
        </div>
        <div id="sv6-img-status" class="small muted"></div>
        <div class="field">
          <label for="sv6-rtext">متن رسید بانکی (اختیاری)</label>
          <textarea class="input" id="sv6-rtext" rows="2" placeholder="متن رسید کارت‌به‌کارت یا شبا..."></textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">✓ ثبت پرداخت به تأمین‌کننده</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const supSel = body.querySelector('#sv6-sup');
      const kpisEl = body.querySelector('#sv6-kpis');
      const listEl = body.querySelector('#sv6-deliv-list');
      const amtEl = body.querySelector('#sv6-amt');
      const fileEl = body.querySelector('#sv6-file');
      const imgStatusEl = body.querySelector('#sv6-img-status');

      const getCurrentSup = () => allSups.find((x) => x.id === supSel.value) || allSups[0];

      const renderSupDetails = () => {
        const s = getCurrentSup();
        if (!s) return;
        const due = s.dueBalance ?? s.balance ?? 0;
        kpisEl.innerHTML = `
          <div class="kpi-card">
            <span class="kpi-label">کل سفارش‌ها (تعهد کلی)</span>
            <strong class="kpi-value toman-amt">${esc(fmtToman(s.totalOrdered ?? s.totalPurchases ?? 0, masked))}</strong>
            <span class="kpi-sub">در انتظار تحویل: ${esc(fmtToman(s.pendingDelivery ?? 0, masked))}</span>
          </div>
          <div class="kpi-card info-bar">
            <span class="kpi-label">تحویل‌گرفته / بارکددار</span>
            <strong class="kpi-value toman-amt">${esc(fmtToman(s.totalDelivered ?? 0, masked))}</strong>
            <span class="kpi-sub">${faNumber(s.deliveredLinesCount || 0)} قلم تحویل‌شده</span>
          </div>
          <div class="kpi-card ok-bar">
            <span class="kpi-label">پرداخت‌شده</span>
            <strong class="kpi-value toman-amt ok-text">${esc(fmtToman(s.totalPaid ?? 0, masked))}</strong>
            <span class="kpi-sub">مرجوعی بعد تحویل: ${esc(fmtToman(s.totalReturnedAfterDelivery ?? 0, masked))}</span>
          </div>
          <div class="kpi-card ${due < 0 ? 'info-bar' : due > 0 ? 'bad-bar' : 'ok-bar'}">
            <span class="kpi-label">${due < 0 ? 'طلب ما از تأمین‌کننده' : 'مانده قابل تسویه'}</span>
            <strong class="kpi-value toman-amt ${due > 0 ? 'bad-text' : 'ok-text'}">${esc(fmtToman(due < 0 ? Math.abs(due) : due, masked))}</strong>
            <span class="kpi-sub">${due < 0 ? 'پرداخت بیشتر یا لغو/مرجوعی' : 'فقط بخش تحویل‌شده'}</span>
          </div>
        `;

        const delivs = s.unpaidDeliveries || [];
        const postages = s.unpaidPostageEntries || [];
        const ordUnpaid = s.unpaidOrders || [];
        if (delivs.length || postages.length) {
          const delivHtml = delivs
            .map(
              (d) => `<label class="item-check-row toolbar justify-between">
                <span>
                  <input type="checkbox" class="sv6-deliv-chk" value="${esc(d.id)}" data-rem="${esc(d.remainingAmount)}" ${preselectedDeliveryId && d.id === preselectedDeliveryId ? 'checked' : ''} />
                  📥 رسید تحویل ${esc(d.deliveredAt)} (${faNumber((d.lines || []).length)} خط · ${d.settlementStatus === 'partial' ? 'تسویه جزئی' : 'تسویه‌نشده'})
                </span>
                <strong class="toman-amt">${esc(fmtToman(d.remainingAmount, masked))}</strong>
              </label>`
            )
            .join('');
          const postageHtml = postages
            .map(
              (pp) => `<label class="item-check-row toolbar justify-between">
                <span>
                  <input type="checkbox" class="sv6-postage-chk" value="${esc(pp.id)}" data-rem="${esc(pp.remainingAmount)}" />
                  📮 هزینه ارسال پستی ${esc(pp.date)} · <span class="mono ltr">${esc(pp.barcode)}</span> (${pp.settlementStatus === 'partial' ? 'تسویه جزئی' : 'تسویه‌نشده'})
                </span>
                <strong class="toman-amt">${esc(fmtToman(pp.remainingAmount, masked))}</strong>
              </label>`
            )
            .join('');
          listEl.innerHTML = delivHtml + postageHtml;
          if (preselectedDeliveryId && amtEl && !amtEl.value) {
            const matchDeliv = delivs.find((d) => d.id === preselectedDeliveryId);
            if (matchDeliv && matchDeliv.remainingAmount > 0) {
              amtEl.value = String(matchDeliv.remainingAmount);
            }
          }
        } else if (ordUnpaid.length) {
          listEl.innerHTML = ordUnpaid
            .map((o) => {
              const remOrd = o.remainingAmount ?? o.buy ?? 0;
              const isPart = (o.paidAmount || 0) > 0;
              return `<label class="item-check-row toolbar justify-between">
                <span>
                  <input type="checkbox" class="sv6-ord-chk" value="${esc(o.orderId)}" data-rem="${esc(remOrd)}" data-buy="${esc(o.buy)}" data-line-id="${esc(o.lineId || '')}" />
                  📦 سفارش #${faOrderCode(o.code, o.orderId)} · ${esc(o.product)} (${esc(o.deliveredAt || o.date)})
                  ${isPart ? `<span class="pill pill-warn">پرداخت جزئی: ${esc(fmtToman(o.paidAmount, masked))}</span>` : ''}
                </span>
                <strong class="toman-amt">${esc(fmtToman(remOrd, masked))}</strong>
              </label>`;
            })
            .join('');
        } else {
          listEl.innerHTML = '<div class="small muted">رسید تحویل یا هزینه ارسال تسویه‌نشده‌ای برای این تأمین‌کننده وجود ندارد (می‌توانید علی‌الحساب ثبت کنید).</div>';
        }
      };

      renderSupDetails();
      supSel?.addEventListener('change', renderSupDetails);

      body.querySelector('#sv6-fifo-btn')?.addEventListener('click', () => {
        const s = getCurrentSup();
        const parsed = Money.parseToman(amtEl.value, { strictInt: true });
        const amt = parsed.ok && parsed.value > 0 ? parsed.value : Math.max(0, s?.dueBalance ?? 0);
        if (!amt) {
          showToast('ابتدا مبلغ پرداختی را وارد کنید.', 'warn');
          return;
        }
        amtEl.value = String(amt);
        if ((s?.unpaidDeliveries || []).length || (s?.unpaidPostageEntries || []).length) {
          const fifo = SupplierDelivery.allocateSupplierPaymentFIFO(amt, s.unpaidDeliveries || [], s.unpaidPostageEntries || []);
          const pickedDelivIds = new Set(fifo.allocations.filter((a) => a.deliveryId).map((a) => a.deliveryId));
          const pickedPostIds = new Set(fifo.allocations.filter((a) => a.postagePayableId).map((a) => a.postagePayableId));
          body.querySelectorAll('.sv6-deliv-chk').forEach((chk) => {
            chk.checked = pickedDelivIds.has(chk.value);
          });
          body.querySelectorAll('.sv6-postage-chk').forEach((chk) => {
            chk.checked = pickedPostIds.has(chk.value);
          });
          showToast(
            fifo.allocations.length
              ? `${faNumber(fifo.allocations.length)} ردیف (تحویل / هزینه ارسال) به‌صورت FIFO انتخاب شد.`
              : 'ردیف بازی برای تخصیص FIFO وجود نداشت.',
            'ok'
          );
        } else if ((s?.unpaidOrders || []).length) {
          const fifo = SupplierDelivery.allocateSupplierOrdersFIFO(amt, s.unpaidOrders);
          const pickedIds = new Set(fifo.allocations.map((a) => a.orderId));
          body.querySelectorAll('.sv6-ord-chk').forEach((chk) => {
            chk.checked = pickedIds.has(chk.value);
          });
          showToast(
            fifo.allocations.length
              ? `${faNumber(fifo.allocations.length)} سفارش تحویل‌شده به‌صورت FIFO انتخاب شد.`
              : 'سفارش بازی برای تخصیص FIFO وجود نداشت.',
            'ok'
          );
        } else {
          showToast('ردیف بازی برای تخصیص FIFO وجود نداشت.', 'warn');
        }
      });

      fileEl?.addEventListener('change', async () => {
        const file = fileEl.files?.[0];
        if (!file) return;
        imgStatusEl.textContent = 'در حال ذخیره تصویر رسید...';
        showBusy('در حال ذخیره تصویر رسید...', fileEl);
        try {
          const saved = await saveReceiptPhoto(file);
          uploadedReceiptImageId = saved.id;
          imgStatusEl.innerHTML = '<span class="ok-text">✓ تصویر رسید ضمیمه شد</span>';
        } catch (err) {
          uploadedReceiptImageId = '';
          imgStatusEl.innerHTML = `<span class="bad-text">${esc(err.message)}</span>`;
        } finally {
          hideBusy(fileEl);
        }
      });

      let submitting = false;
      body.querySelector('#sup-v6-pay-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const parsed = Money.parseToman(amtEl.value, { strictInt: true });
        if (!parsed.ok || parsed.value <= 0) {
          showToast('مبلغ پرداختی باید عدد صحیح مثبت باشد.', 'bad');
          return;
        }
        const s = getCurrentSup();
        const checkedDelivs = Array.from(body.querySelectorAll('.sv6-deliv-chk:checked'));
        const checkedPostages = Array.from(body.querySelectorAll('.sv6-postage-chk:checked'));
        const checkedOrds = Array.from(body.querySelectorAll('.sv6-ord-chk:checked'));

        let allocations = [];
        if (checkedDelivs.length || checkedPostages.length) {
          let rem = parsed.value;
          for (const c of checkedDelivs) {
            if (rem <= 0) break;
            const openAmt = Number(c.dataset.rem) || 0;
            const take = Math.min(rem, openAmt);
            if (take > 0) {
              allocations.push({ deliveryId: c.value, amount: take });
              rem -= take;
            }
          }
          for (const c of checkedPostages) {
            if (rem <= 0) break;
            const openAmt = Number(c.dataset.rem) || 0;
            const take = Math.min(rem, openAmt);
            if (take > 0) {
              allocations.push({ postagePayableId: c.value, amount: take });
              rem -= take;
            }
          }
        } else if (checkedOrds.length) {
          let rem = parsed.value;
          for (const c of checkedOrds) {
            if (rem <= 0) break;
            const openAmt = Number(c.dataset.rem ?? c.dataset.buy) || 0;
            const take = Math.min(rem, openAmt);
            if (take > 0) {
              allocations.push({
                orderId: c.value,
                ...(c.dataset.lineId ? { lineId: c.dataset.lineId } : {}),
                amount: take,
              });
              rem -= take;
            }
          }
        } else if ((s?.unpaidDeliveries || []).length || (s?.unpaidPostageEntries || []).length) {
          allocations = SupplierDelivery.allocateSupplierPaymentFIFO(parsed.value, s.unpaidDeliveries || [], s.unpaidPostageEntries || []).allocations;
        } else if ((s?.unpaidOrders || []).length) {
          allocations = SupplierDelivery.allocateSupplierOrdersFIFO(parsed.value, s.unpaidOrders).allocations;
        }

        submitting = true;
        try {
          accRepo.addPayment(
            {
              kind: 'supplier',
              supplierId: supSel.value,
              from: body.querySelector('#sv6-from').value,
              amount: parsed.value,
              date: body.querySelector('#sv6-date').value,
              method: body.querySelector('#sv6-method').value,
              note: body.querySelector('#sv6-note').value,
              receiptImageId: uploadedReceiptImageId,
              receiptText: body.querySelector('#sv6-rtext').value,
              allocations,
            },
            actor
          );
          showToast('پرداخت به تأمین‌کننده ثبت و از مانده قابل تسویه کسر شد.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/**
 * مودال «دریافت پول از تأمین‌کننده» (زمانی که مانده منفی و طلب ما از تأمین‌کننده است)
 */
export function openSupplierReceiveMoneyModal({
  supplier,
  suppliers = [],
  accData,
  actor = 'کاربر',
  masked = false,
  onDone = null,
}) {
  const activeAccounts = (accData?.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  const allSups = suppliers.length ? suppliers : supplier ? [supplier] : [];
  if (!allSups.length || !activeAccounts.length) {
    showToast('تأمین‌کننده یا حساب فعالی برای دریافت وجه یافت نشد.', 'warn');
    return;
  }
  const initSup = supplier || allSups.find((s) => (s.dueBalance ?? s.balance ?? 0) < 0) || allSups[0];
  const initCredit = Math.max(0, -(initSup?.dueBalance ?? initSup?.balance ?? 0));
  let uploadedReceiptImageId = '';

  openDialog({
    title: `📥 دریافت پول از تأمین‌کننده${initSup ? ` · ${initSup.name}` : ''}`,
    bottomSheet: true,
    html: `
      <form id="sup-refund-form" class="view-container gap-sm">
        <div class="field">
          <label for="srf-sup">تأمین‌کننده *</label>
          <select class="select" id="srf-sup">
            ${allSups
              .map((s) => {
                const due = s.dueBalance ?? s.balance ?? 0;
                const lbl = due < 0 ? `طلب ما: ${fmtToman(Math.abs(due), masked)}` : `مانده: ${fmtToman(due, masked)}`;
                return `<option value="${esc(s.id)}" ${s.id === initSup.id ? 'selected' : ''}>${esc(s.name)} (${esc(lbl)})</option>`;
              })
              .join('')}
          </select>
        </div>

        <div id="srf-status" class="panel small"></div>

        <div class="form-grid-2">
          <div class="field">
            <label for="srf-to">واریز به حساب *</label>
            <select class="select" id="srf-to">
              ${activeAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="srf-amt">مبلغ دریافتی (تومان) *</label>
            <input class="input ltr" id="srf-amt" inputmode="numeric" value="${initCredit > 0 ? esc(initCredit) : ''}" required />
          </div>
          <div class="field">
            <label for="srf-date">تاریخ دریافت (شمسی) *</label>
            <input class="input ltr" id="srf-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="srf-method">روش دریافت</label>
            <select class="select" id="srf-method">
              <option value="کارت‌به‌کارت">کارت‌به‌کارت</option>
              <option value="شبا / پایا">شبا / پایا</option>
              <option value="نقد">نقد</option>
              <option value="چک">چک</option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="srf-note">شرح / بابت</label>
            <input class="input" id="srf-note" placeholder="بازگشت وجه لغو یا مرجوعی از تأمین‌کننده" />
          </div>
          <div class="field">
            <label for="srf-file">تصویر رسید واریز (اختیاری)</label>
            <input class="input" type="file" id="srf-file" accept="image/jpeg,image/png,image/webp" />
          </div>
        </div>
        <div id="srf-img-status" class="small muted"></div>
        <div class="field">
          <label for="srf-rtext">متن رسید بانکی (اختیاری)</label>
          <textarea class="input" id="srf-rtext" rows="2"></textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">✓ ثبت دریافت پول و کسر از طلب</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const supSel = body.querySelector('#srf-sup');
      const statusEl = body.querySelector('#srf-status');
      const amtEl = body.querySelector('#srf-amt');
      const fileEl = body.querySelector('#srf-file');
      const imgStatusEl = body.querySelector('#srf-img-status');

      const updateInfo = () => {
        const s = allSups.find((x) => x.id === supSel.value) || initSup;
        const due = s?.dueBalance ?? s?.balance ?? 0;
        if (due < 0) {
          statusEl.innerHTML = `<span class="ok-text">طلب ما از «${esc(s.name)}»: <strong>${esc(fmtToman(Math.abs(due), masked))}</strong></span>`;
        } else {
          statusEl.innerHTML = `<span class="muted">مانده فعلی با «${esc(s.name)}»: <strong>${esc(fmtToman(due, masked))}</strong></span>`;
        }
      };
      updateInfo();
      supSel?.addEventListener('change', () => {
        const s = allSups.find((x) => x.id === supSel.value);
        const due = s?.dueBalance ?? s?.balance ?? 0;
        if (due < 0) amtEl.value = String(Math.abs(due));
        updateInfo();
      });

      fileEl?.addEventListener('change', async () => {
        const file = fileEl.files?.[0];
        if (!file) return;
        imgStatusEl.textContent = 'در حال ذخیره تصویر رسید...';
        showBusy('در حال ذخیره تصویر رسید...', fileEl);
        try {
          const saved = await saveReceiptPhoto(file);
          uploadedReceiptImageId = saved.id;
          imgStatusEl.innerHTML = '<span class="ok-text">✓ تصویر رسید ضمیمه شد</span>';
        } catch (err) {
          uploadedReceiptImageId = '';
          imgStatusEl.innerHTML = `<span class="bad-text">${esc(err.message)}</span>`;
        } finally {
          hideBusy(fileEl);
        }
      });

      let submitting = false;
      body.querySelector('#sup-refund-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const parsed = Money.parseToman(amtEl.value, { strictInt: true });
        if (!parsed.ok || parsed.value <= 0) {
          showToast('مبلغ دریافتی باید عدد صحیح مثبت باشد.', 'bad');
          return;
        }
        submitting = true;
        try {
          accRepo.addPayment(
            {
              kind: 'supplier_refund',
              supplierId: supSel.value,
              to: body.querySelector('#srf-to').value,
              amount: parsed.value,
              date: body.querySelector('#srf-date').value,
              method: body.querySelector('#srf-method').value,
              note: body.querySelector('#srf-note').value || 'دریافت وجه از تأمین‌کننده',
              receiptImageId: uploadedReceiptImageId,
              receiptText: body.querySelector('#srf-rtext').value,
            },
            actor
          );
          showToast('دریافت پول از تأمین‌کننده در حساب ثبت و از طلب کسر شد.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/**
 * مودال ثبت «تحویل به انبار شد» (تکی یا گروهی، تحویل جزئی، اختلاف فاکتور و عکس مدارک) — گام ۶
 * کنترل دسترسی: اگر کاربر مجوز `acc.supplier` نداشته باشد (اپراتور انبار)، مبالغ خرید و فاکتور نمایش داده نمی‌شوند.
 */
export function openQuickSupplierDeliveryModal({
  suppliers = [],
  defaultSupplierId = '',
  role,
  actor = 'کاربر',
  masked = false,
  onDone = null,
}) {
  if (!suppliers.length) {
    showToast('هیچ تأمین‌کننده‌ای ثبت نشده است.', 'warn');
    return;
  }
  const canSeePrices = hasPermission(role, 'acc.supplier');
  const initSupId = suppliers.some((s) => s.id === defaultSupplierId) ? defaultSupplierId : suppliers[0].id;
  const attachments = [];

  openDialog({
    title: '📥 ثبت تحویل به انبار (تکی / گروهی)',
    bottomSheet: true,
    html: `
      <form id="sup-deliv-quick-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="sdq-sup">تأمین‌کننده *</label>
            <select class="select" id="sdq-sup">
              ${suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === initSupId ? 'selected' : ''}>${esc(s.name)} (${faNumber(s.pendingLinesCount || 0)} قلم منتظر)</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="sdq-date">تاریخ تحویل (شمسی) *</label>
            <input class="input ltr" id="sdq-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="sdq-mode">روش تحویل</label>
            <select class="select" id="sdq-mode">
              <option value="warehouse">تحویل حضوری به انبار</option>
              <option value="post">ارسال پستی</option>
              <option value="courier">پیک / اسنپ‌باکس</option>
              <option value="freight">باربری / تیپاکس</option>
            </select>
          </div>
          <div class="field">
            <label for="sdq-track">کد رهگیری / بارنامه (اختیاری)</label>
            <input class="input ltr" id="sdq-track" placeholder="در صورت وجود" />
          </div>
        </div>

        <div class="field">
          <label>انتخاب خطوط در انتظار تحویل (تعداد قابل ویرایش برای تحویل جزئی)</label>
          <div id="sdq-lines" class="stack mt-1"></div>
        </div>

        ${
          canSeePrices
            ? `<div class="panel" id="sdq-price-box">
                 <div class="form-grid-2">
                   <div class="field">
                     <label for="sdq-inv-amt">مبلغ فاکتور تأمین‌کننده (تومان)</label>
                     <input class="input ltr" id="sdq-inv-amt" inputmode="numeric" placeholder="خالی = مطابق مبلغ ثبت‌شده" />
                   </div>
                   <div class="field">
                     <label for="sdq-basis">مبنای تسویه در صورت اختلاف فاکتور</label>
                     <select class="select" id="sdq-basis">
                       <option value="recorded">قیمت ثبت‌شده در سفارش</option>
                       <option value="invoice">مبلغ فاکتور تأمین‌کننده</option>
                     </select>
                   </div>
                 </div>
                 <div id="sdq-var-msg" class="small muted mt-1"></div>
               </div>`
            : ''
        }

        <div class="field">
          <label>مدارک و عکس‌ها (فاکتور ارسالی، بارنامه، عکس کالا — چندتایی)</label>
          <div class="form-grid-2">
            <select class="select" id="sdq-att-kind" aria-label="نوع مدرک">
              <option value="invoice">فاکتور ارسالی</option>
              <option value="waybill">بارنامه / رسید ارسال</option>
              <option value="photo">عکس کالا / بسته</option>
              <option value="other">سایر مدارک</option>
            </select>
            <input class="input" type="file" id="sdq-att-file" accept="image/jpeg,image/png,image/webp" multiple />
          </div>
          <div id="sdq-att-list" class="stack mt-1"></div>
        </div>

        <div class="field">
          <label for="sdq-note">توضیح / یادداشت کنترل انبار</label>
          <input class="input" id="sdq-note" placeholder="مثلاً تحویل کامل بدون کسری" />
        </div>

        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">✓ ثبت رسید تحویل به انبار</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const supSel = body.querySelector('#sdq-sup');
      const linesEl = body.querySelector('#sdq-lines');
      const invAmtEl = body.querySelector('#sdq-inv-amt');
      const basisEl = body.querySelector('#sdq-basis');
      const varMsgEl = body.querySelector('#sdq-var-msg');
      const attKindEl = body.querySelector('#sdq-att-kind');
      const attFileEl = body.querySelector('#sdq-att-file');
      const attListEl = body.querySelector('#sdq-att-list');

      const calcSelectedLines = () => {
        const s = suppliers.find((x) => x.id === supSel.value);
        const pending = s?.pendingDeliveryLines || [];
        const picked = [];
        body.querySelectorAll('.sdq-line-chk:checked').forEach((chk) => {
          const idx = Number(chk.dataset.idx);
          const ln = pending[idx];
          if (!ln) return;
          const qtyInput = body.querySelector(`.sdq-line-qty[data-idx="${idx}"]`);
          const qty = Math.max(1, Math.min(ln.pendingQty, Math.trunc(parseNumericInput(qtyInput?.value, { fallback: ln.pendingQty, allowDecimal: false }))));
          picked.push({
            orderId: ln.orderId,
            lineId: ln.lineId,
            name: ln.product,
            qtyDelivered: qty,
            unitBuyPrice: ln.unitBuyPrice,
          });
        });
        return picked;
      };

      const updateVariancePreview = () => {
        if (!canSeePrices || !varMsgEl) return;
        const picked = calcSelectedLines();
        const recTotal = picked.reduce((a, l) => a + l.qtyDelivered * l.unitBuyPrice, 0);
        const rawInv = invAmtEl?.value?.trim();
        const invParsed = rawInv ? Money.parseToman(rawInv, { strictInt: true }) : { ok: true, value: recTotal };
        const invVal = invParsed.ok ? invParsed.value : recTotal;
        const diff = invVal - recTotal;
        if (!picked.length) {
          varMsgEl.textContent = 'حداقل یک قلم را انتخاب کنید.';
          return;
        }
        if (diff === 0) {
          varMsgEl.innerHTML = `<span class="ok-text">✓ جمع خطوط انتخابی: <strong>${esc(fmtToman(recTotal, masked))}</strong> (بدون اختلاف با فاکتور)</span>`;
        } else {
          varMsgEl.innerHTML = `<span class="warn-text">⚠️ اختلاف فاکتور: ثبت‌شده <strong>${esc(fmtToman(recTotal, masked))}</strong> · فاکتور <strong>${esc(fmtToman(invVal, masked))}</strong> (اختلاف: ${esc(fmtToman(diff, masked))}) — تصمیم مبنا در لاگ ممیزی ثبت می‌شود.</span>`;
        }
      };

      const renderLines = () => {
        const s = suppliers.find((x) => x.id === supSel.value);
        const pending = s?.pendingDeliveryLines || [];
        if (!pending.length) {
          linesEl.innerHTML = '<div class="small muted">تمام سفارش‌های این تأمین‌کننده تحویل گرفته شده‌اند.</div>';
          updateVariancePreview();
          return;
        }
        linesEl.innerHTML = pending
          .map(
            (ln, idx) => `<div class="item-check-row toolbar justify-between gap-sm">
              <label class="checkbox-inline flex-1">
                <input type="checkbox" class="sdq-line-chk" data-idx="${idx}" checked />
                <span>#${faOrderCode(ln.code, ln.orderId)} · ${esc(ln.product)} <span class="small muted">(منتظر: ${faNumber(ln.pendingQty)} از ${faNumber(ln.orderedQty)})</span></span>
              </label>
              <input type="text" inputmode="numeric" data-numeric="int" class="input ltr sdq-line-qty" data-idx="${idx}" data-min="1" data-max="${ln.pendingQty}" value="${ln.pendingQty}" aria-label="تعداد تحویلی" />
              ${canSeePrices ? `<span class="small toman-amt">${esc(fmtToman(ln.unitBuyPrice, masked))}</span>` : ''}
            </div>`
          )
          .join('');
        linesEl.querySelectorAll('.sdq-line-chk, .sdq-line-qty').forEach((el) => {
          el.addEventListener('change', updateVariancePreview);
          el.addEventListener('input', updateVariancePreview);
        });
        updateVariancePreview();
      };

      const renderAttachments = () => {
        if (!attachments.length) {
          attListEl.innerHTML = '';
          return;
        }
        attListEl.innerHTML = attachments
          .map(
            (a, idx) => `<div class="toolbar justify-between small">
              <span>📎 ${esc(SupplierDelivery.ATTACHMENT_KIND_LABELS[a.kind] || a.kind)} ${a.caption ? `· ${esc(a.caption)}` : ''}</span>
              <button type="button" class="btn btn-sm" data-rm-att="${idx}">حذف</button>
            </div>`
          )
          .join('');
        attListEl.querySelectorAll('[data-rm-att]').forEach((b) => {
          b.addEventListener('click', () => {
            attachments.splice(Number(b.dataset.rmAtt), 1);
            renderAttachments();
          });
        });
      };

      renderLines();
      supSel?.addEventListener('change', renderLines);
      invAmtEl?.addEventListener('input', updateVariancePreview);
      basisEl?.addEventListener('change', updateVariancePreview);

      attFileEl?.addEventListener('change', async () => {
        const files = Array.from(attFileEl.files || []);
        for (const f of files) {
          try {
            const saved = await saveReceiptPhoto(f);
            attachments.push({
              kind: attKindEl?.value || 'photo',
              imageId: saved.id,
              caption: f.name.slice(0, 60),
            });
          } catch (err) {
            showToast(err.message, 'bad');
          }
        }
        attFileEl.value = '';
        renderAttachments();
      });

      let submitting = false;
      body.querySelector('#sup-deliv-quick-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const picked = calcSelectedLines();
        if (!picked.length) {
          showToast('حداقل یک خط برای تحویل انتخاب کنید.', 'bad');
          return;
        }
        const recTotal = picked.reduce((a, l) => a + l.qtyDelivered * l.unitBuyPrice, 0);
        submitting = true;
        try {
          accRepo.saveSupplierDelivery(
            {
              supplierId: supSel.value,
              deliveredAt: body.querySelector('#sdq-date').value,
              mode: body.querySelector('#sdq-mode').value,
              trackingCode: body.querySelector('#sdq-track').value,
              lines: picked,
              invoiceAmount: canSeePrices && invAmtEl?.value?.trim() ? invAmtEl.value : recTotal,
              invoiceVarianceBasis: canSeePrices && basisEl ? basisEl.value : 'recorded',
              attachments,
              note: body.querySelector('#sdq-note').value,
              checkedBy: actor,
            },
            { actor }
          );
          showToast('رسید تحویل به انبار ثبت شد و مبلغ بخش تحویل‌شده قابل تسویه گردید.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/**
 * مودال ثبت یا ویرایش هزینه و جریمه‌ی تأمین‌کننده (`supplierCharges`) — مرحله ۵
 * - پشتیبانی از کل هزینه (از جمله صفر برای جریمه خالص)، سهم تأمین‌کننده با دکمه‌های هیچ/نصف/همه
 * - هشدار تکراری روی سفارش و لینک مستقیم به مورد قبلی بدون دوباره‌شماری سود و وجه نقد
 */
export function openSupplierChargeModal({
  supplier = null,
  suppliers = [],
  orders = [],
  accData = null,
  defaultOrderId = '',
  defaultOrderCode = '',
  defaultReason = 'shipping',
  defaultTotalCost = '',
  existingCharge = null,
  actor = 'کاربر',
  masked = false,
  onDone = null,
} = {}) {
  const curAcc = accData || accRepo.getData();
  const activeAccounts = (curAcc?.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  const allSups = suppliers.length
    ? suppliers
    : supplier
      ? [supplier]
      : (curAcc?.suppliers || []).filter((s) => s && !s.deletedAt);
  if (!allSups.length) {
    showToast('ابتدا یک تأمین‌کننده ثبت کنید.', 'warn');
    return;
  }

  let editing = existingCharge || null;
  const initSupId = editing?.supplierId || supplier?.id || allSups[0].id;
  const initOrdId = editing?.orderId || defaultOrderId || '';
  const initOrdCode = editing?.orderCode || defaultOrderCode || '';
  const initReason = SUPPLIER_CHARGE_REASONS.includes(editing?.reason)
    ? editing.reason
    : SUPPLIER_CHARGE_REASONS.includes(defaultReason)
      ? defaultReason
      : 'shipping';
  const initTotalCost = editing ? String(editing.totalCost ?? 0) : String(defaultTotalCost || 0);
  const initShareMode = editing?.shareMode || 'all';
  const initShare = editing ? String(editing.supplierShare ?? 0) : String(defaultTotalCost || 0);
  const initDate = editing?.date || toJalaliISO();
  const initAccId = editing?.payFromAccountId || activeAccounts[0]?.id || '';
  let uploadedReceiptImageId = editing?.receiptImageId || '';

  const supOrders = (orders || [])
    .filter((o) => o && !o.archived)
    .slice(0, 250);

  openDialog({
    title: editing ? '⚠️ ویرایش کسر / جریمه‌ی تأمین‌کننده' : '⚠️ کسر / جریمه از تأمین‌کننده',
    bottomSheet: true,
    html: `
      <form id="sup-charge-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="sch-sup">تأمین‌کننده *</label>
            <select class="select" id="sch-sup">
              ${allSups.map((s) => `<option value="${esc(s.id)}" ${s.id === initSupId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="sch-reason">نوع هزینه / جریمه *</label>
            <select class="select" id="sch-reason">
              ${SUPPLIER_CHARGE_REASONS.map((r) => `<option value="${esc(r)}" ${r === initReason ? 'selected' : ''}>${esc(SUPPLIER_CHARGE_REASON_LABELS[r] || r)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sch-order">سفارش مرتبط (اختیاری)</label>
            ${
              initOrdId && !supOrders.some((o) => o.id === initOrdId)
                ? `<input class="input" id="sch-order-lbl" value="#${esc(initOrdCode || initOrdId)}" readonly />
                   <input type="hidden" id="sch-order" value="${esc(initOrdId)}" />`
                : `<select class="select" id="sch-order">
                     <option value="">— بدون سفارش مشخص —</option>
                     ${
                       initOrdId && !supOrders.some((o) => o.id === initOrdId)
                         ? `<option value="${esc(initOrdId)}" selected>#${esc(initOrdCode || initOrdId)}</option>`
                         : ''
                     }
                     ${supOrders
                       .map((o) => {
                         const oCode = String(o.oc || o.code || o.id);
                         return `<option value="${esc(o.id)}" data-code="${esc(oCode)}" ${o.id === initOrdId ? 'selected' : ''}>#${esc(oCode)} · ${esc(o.customerName || '')} (${esc(o.product || '')})</option>`;
                       })
                       .join('')}
                   </select>`
            }
          </div>
          <div class="field">
            <label for="sch-date">تاریخ (شمسی) *</label>
            <input class="input ltr" id="sch-date" value="${esc(initDate)}" required / data-jalali-date>
          </div>
        </div>

        <div id="sch-dup-warn" class="panel small" hidden></div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sch-total">کل هزینه پرداختی فروشگاه (تومان — می‌تواند ۰ باشد)</label>
            <input class="input ltr" id="sch-total" inputmode="numeric" value="${esc(initTotalCost)}" required />
          </div>
          <div class="field">
            <label>سهم تأمین‌کننده (کسر از بدهی او)</label>
            <div class="toolbar gap-xs">
              <button type="button" class="btn btn-sm ${initShareMode === 'none' ? 'btn-primary' : ''}" data-sch-mode="none">هیچ (۰)</button>
              <button type="button" class="btn btn-sm ${initShareMode === 'half' ? 'btn-primary' : ''}" data-sch-mode="half">نصف (۵۰٪)</button>
              <button type="button" class="btn btn-sm ${initShareMode === 'all' ? 'btn-primary' : ''}" data-sch-mode="all">همه (۱۰۰٪)</button>
              <button type="button" class="btn btn-sm ${initShareMode === 'custom' ? 'btn-primary' : ''}" data-sch-mode="custom">دلخواه</button>
            </div>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sch-share">مبلغ سهم تأمین‌کننده (تومان) *</label>
            <input class="input ltr" id="sch-share" inputmode="numeric" value="${esc(initShare)}" required />
          </div>
          <div class="field" id="sch-acc-wrap">
            <label for="sch-acc">حساب پرداخت هزینه (وقتی کل هزینه > ۰)</label>
            <select class="select" id="sch-acc">
              ${activeAccounts.map((a) => `<option value="${esc(a.id)}" ${a.id === initAccId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div id="sch-impact-box" class="panel small"></div>

        <div class="form-grid-2">
          <div class="field">
            <label for="sch-note">توضیح</label>
            <input class="input" id="sch-note" value="${esc(editing?.note || '')}" placeholder="مثلاً جریمه تأخیر ۴ روزه یا هزینه ارسال مجدد" />
          </div>
          <div class="field">
            <label for="sch-file">عکس مدرک / فیش (اختیاری)</label>
            <input class="input" type="file" id="sch-file" accept="image/jpeg,image/png,image/webp" />
          </div>
        </div>
        <div id="sch-img-status" class="small muted">${uploadedReceiptImageId ? '<span class="ok-text">✓ عکس مدرک ثبت شده است</span>' : ''}</div>

        <div class="toolbar justify-between">
          ${
            editing && editing.status !== 'voided'
              ? '<button type="button" class="btn btn-sm btn-danger" id="sch-void-btn">🚫 ابطال این مورد</button>'
              : '<span></span>'
          }
          <button type="submit" class="btn btn-primary">${editing ? 'ذخیره تغییرات' : '✓ ثبت کسر / جریمه'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const supSel = body.querySelector('#sch-sup');
      const reasonSel = body.querySelector('#sch-reason');
      const orderEl = body.querySelector('#sch-order');
      const totalInp = body.querySelector('#sch-total');
      const shareInp = body.querySelector('#sch-share');
      const accSel = body.querySelector('#sch-acc');
      const accWrap = body.querySelector('#sch-acc-wrap');
      const dupBox = body.querySelector('#sch-dup-warn');
      const impactBox = body.querySelector('#sch-impact-box');
      const fileEl = body.querySelector('#sch-file');
      const imgStatusEl = body.querySelector('#sch-img-status');
      let shareMode = initShareMode;
      let allowDuplicate = false;

      const setShareMode = (mode) => {
        shareMode = mode;
        body.querySelectorAll('[data-sch-mode]').forEach((b) => {
          b.classList.toggle('btn-primary', b.dataset.schMode === mode);
        });
        const totP = Money.parseToman(totalInp.value, { strictInt: true });
        const tot = totP.ok ? Math.max(0, totP.value) : 0;
        if (mode === 'none') shareInp.value = '0';
        else if (mode === 'half') shareInp.value = String(Math.round(tot / 2));
        else if (mode === 'all') shareInp.value = String(tot);
        updateImpact();
      };

      const updateImpact = () => {
        const totP = Money.parseToman(totalInp.value, { strictInt: true });
        const shP = Money.parseToman(shareInp.value, { strictInt: true });
        const tot = totP.ok ? Math.max(0, totP.value) : 0;
        const sh = shP.ok ? Math.max(0, shP.value) : 0;
        const profitDelta = sh - tot;
        if (accWrap) accWrap.hidden = tot <= 0;
        if (!impactBox) return;
        impactBox.innerHTML = `
          <div class="toolbar justify-between">
            <span>کسر از بدهی تأمین‌کننده: <strong class="toman-amt ok-text">${esc(fmtToman(sh, masked))}</strong></span>
            <span>اثر روی سود فروشگاه: <strong class="toman-amt ${profitDelta >= 0 ? 'ok-text' : 'bad-text'}">${profitDelta > 0 ? '+' : ''}${esc(fmtToman(profitDelta, masked))}</strong></span>
          </div>
          <div class="small muted mt-1">${tot > 0 ? 'یک‌بار خروج وجه از حساب انتخابی ثبت می‌شود (بدون دوباره‌شماری).' : 'بدون خروج وجه نقدی از حساب‌های ما (کسر مستقیم از حساب تأمین‌کننده).'}</div>
        `;
      };

      const checkDup = () => {
        if (!dupBox) return;
        if (editing) {
          dupBox.hidden = true;
          return;
        }
        const oid = orderEl?.value || '';
        const dup = oid
          ? accRepo.findDuplicateSupplierCharge({
              supplierId: supSel?.value || '',
              orderId: oid,
              reason: reasonSel?.value || '',
            })
          : null;
        if (!dup) {
          dupBox.hidden = true;
          dupBox.innerHTML = '';
          return;
        }
        dupBox.hidden = false;
        dupBox.innerHTML = `
          <div class="warn-text">⚠️ این هزینه قبلاً برای این سفارش ثبت شده است (${esc(dup.date)} · سهم تأمین‌کننده: <strong>${esc(fmtToman(dup.supplierShare, masked))}</strong>).</div>
          <div class="toolbar gap-xs mt-1">
            <button type="button" class="btn btn-sm btn-gold" id="sch-open-existing">✏️ باز کردن مورد قبلی</button>
            <label class="checkbox-inline small">
              <input type="checkbox" id="sch-allow-dup" ${allowDuplicate ? 'checked' : ''} />
              <span>مورد جدیدی است، با این حال ثبت شود</span>
            </label>
          </div>
        `;
        dupBox.querySelector('#sch-open-existing')?.addEventListener('click', () => {
          openSupplierChargeModal({
            supplier,
            suppliers: allSups,
            orders,
            accData: accRepo.getData(),
            existingCharge: dup,
            actor,
            masked,
            onDone,
          });
        });
        dupBox.querySelector('#sch-allow-dup')?.addEventListener('change', (ev) => {
          allowDuplicate = Boolean(ev.target.checked);
        });
      };

      body.querySelectorAll('[data-sch-mode]').forEach((btn) => {
        btn.addEventListener('click', () => setShareMode(btn.dataset.schMode));
      });
      totalInp?.addEventListener('input', () => {
        if (shareMode !== 'custom') setShareMode(shareMode);
        else updateImpact();
      });
      shareInp?.addEventListener('input', () => {
        shareMode = 'custom';
        body.querySelectorAll('[data-sch-mode]').forEach((b) => {
          b.classList.toggle('btn-primary', b.dataset.schMode === 'custom');
        });
        updateImpact();
      });
      supSel?.addEventListener('change', checkDup);
      reasonSel?.addEventListener('change', checkDup);
      orderEl?.addEventListener('change', checkDup);

      fileEl?.addEventListener('change', async () => {
        const file = fileEl.files?.[0];
        if (!file) return;
        imgStatusEl.textContent = 'در حال ذخیره تصویر مدرک...';
        showBusy('در حال ذخیره تصویر مدرک...', fileEl);
        try {
          const saved = await saveReceiptPhoto(file);
          uploadedReceiptImageId = saved.id;
          imgStatusEl.innerHTML = '<span class="ok-text">✓ تصویر مدرک ضمیمه شد</span>';
        } catch (err) {
          imgStatusEl.innerHTML = `<span class="bad-text">${esc(err.message)}</span>`;
        } finally {
          hideBusy(fileEl);
        }
      });

      body.querySelector('#sch-void-btn')?.addEventListener('click', () => {
        if (!editing) return;
        try {
          accRepo.voidSupplierCharge(editing.id, { reason: 'ابطال توسط کاربر', actor });
          showToast('کسر/جریمه باطل شد و در صورت خروج وجه به حساب برگشت.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          showToast(err.message, 'bad');
        }
      });

      updateImpact();
      checkDup();

      let submitting = false;
      body.querySelector('#sup-charge-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const oid = orderEl?.value || '';
        const selectedOpt = orderEl?.tagName === 'SELECT' ? orderEl.selectedOptions?.[0] : null;
        const oCode = selectedOpt?.dataset?.code || initOrdCode || '';
        const supObj = allSups.find((s) => s.id === supSel.value);
        submitting = true;
        try {
          accRepo.saveSupplierCharge(
            {
              ...(editing ? { id: editing.id } : {}),
              supplierId: supSel.value,
              supplierName: supObj?.name || '',
              orderId: oid,
              orderCode: oCode,
              reason: reasonSel.value,
              totalCost: totalInp.value,
              shareMode,
              supplierShare: shareInp.value,
              payFromAccountId: accSel?.value || '',
              date: body.querySelector('#sch-date').value,
              note: body.querySelector('#sch-note').value,
              receiptImageId: uploadedReceiptImageId,
            },
            {
              expectedVersion: editing?.version ?? null,
              allowDuplicate,
              actor,
            }
          );
          showToast(editing ? 'کسر/جریمه‌ی تأمین‌کننده به‌روزرسانی شد.' : 'کسر/جریمه‌ی تأمین‌کننده ثبت شد.', 'ok');
          close();
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          submitting = false;
          if (err?.code === 'DUPLICATE_SUPPLIER_CHARGE') checkDup();
          showToast(err.message, 'bad');
        }
      });
    },
  });
}
