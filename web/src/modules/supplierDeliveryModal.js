/**
 * مودال‌های تخصصی تحویل به انبار، گالری مدارک و صورت‌حساب تأمین‌کنندگان (گام ۷)
 *
 * شامل:
 * 1) ویزارد ۶مرحله‌ای موبایل‌فرست «ثبت تحویل به انبار» (`openSupplierDeliveryWizardModal`):
 *    ① انتخاب تأمین‌کننده  ② انتخاب سفارش‌ها و خطوط منتظر (تحویل جزئی n از m)
 *    ③ روش تحویل، باربری و بارکد (با اسکن دوربین)  ④ ضمیمه چندعکسی (گالری / دوربین با photoStore)
 *    ⑤ مبلغ فاکتور و بررسی مغایرت (فقط برای نقش مجاز acc.supplier)  ⑥ مرور نهایی و ثبت
 * 2) گالری تمام‌صفحه مدارک تحویل (`openDeliveryGalleryModal`) با کنترل دسترسی انبار/حسابداری
 * 3) مودال صورت‌حساب تأمین‌کننده با خروجی CSV امن و PDF واقعی (`openSupplierStatementModal`)
 */

import { esc, cleanText, safeImageDataUrl, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, normalizePersian } from '../core/jalali.js';
import { accRepo, Money, SupplierDelivery, SupplierDispatch, SUPPLIER_CHARGE_REASON_LABELS } from '../core/accountingEngine.js';
import { downloadBlob } from '../services/importExport.js';
import { parseNumericInput } from '../ui/numericInput.js';
import { saveReceiptPhoto, getReceiptPhoto } from '../services/photoStore.js';
import { openCameraScannerModal } from '../services/cameraScanner.js';
import { generatePersianPdfBytes } from '../services/pdfExportService.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { renderCarrierBadgeHtml, renderTrackingButtonHtml } from '../ui/carrierUi.js';

function fmtToman(n, masked = false) {
  return Money.format(n, { masked });
}

function canViewDeliveryDocs(role) {
  return (
    hasPermission(role, 'acc.supplier') ||
    hasPermission(role, 'w.pack') ||
    hasPermission(role, 'packing.update')
  );
}

const WIZARD_STEPS = Object.freeze([
  { num: 1, title: 'تأمین‌کننده' },
  { num: 2, title: 'اقلام تحویلی' },
  { num: 3, title: 'حمل و بارنامه' },
  { num: 4, title: 'عکس مدارک' },
  { num: 5, title: 'فاکتور و کنترل' },
  { num: 6, title: 'تأیید نهایی' },
]);

/**
 * ویزارد ۶مرحله‌ای موبایل‌فرست ثبت «تحویل به انبار شد»
 */
export function openSupplierDeliveryWizardModal({
  suppliers = [],
  defaultSupplierId = '',
  prefillOrderId = '',
  role,
  actor = 'کاربر',
  masked = false,
  onDone = null,
} = {}) {
  if (!suppliers.length) {
    showToast('هیچ تأمین‌کننده‌ای ثبت نشده است.', 'warn');
    return;
  }
  const canSeePrices = hasPermission(role, 'acc.supplier');
  const canAccessDocs = canViewDeliveryDocs(role);
  if (!canAccessDocs) {
    showToast('دسترسی ثبت تحویل به انبار برای نقش شما فعال نیست.', 'bad');
    return;
  }

  let initSupId = suppliers.some((s) => s.id === defaultSupplierId) ? defaultSupplierId : suppliers[0].id;
  if (prefillOrderId) {
    const ownerSup = suppliers.find((s) => (s.pendingDeliveryLines || []).some((l) => l.orderId === prefillOrderId));
    if (ownerSup) initSupId = ownerSup.id;
  }

  const wizard = {
    step: defaultSupplierId || prefillOrderId ? 2 : 1,
    supplierId: initSupId,
    searchQuery: '',
    selectedLines: new Map(), // lineId -> qtyDelivered
    deliveredAt: toJalaliISO(),
    mode: 'warehouse',
    carrierId: '',
    trackingCode: '',
    attachments: [], // { kind, imageId, caption, previewUrl }
    invoiceAmountRaw: '',
    invoiceVarianceBasis: 'recorded',
    checkStatus: 'ok',
    discrepancyNote: '',
    note: '',
    submitting: false,
  };

  const getCurrentSupplier = () => suppliers.find((s) => s.id === wizard.supplierId) || suppliers[0];

  const seedDefaultSelectedLines = () => {
    wizard.selectedLines.clear();
    const sup = getCurrentSupplier();
    const pending = sup?.pendingDeliveryLines || [];
    for (const ln of pending) {
      if (prefillOrderId) {
        if (ln.orderId === prefillOrderId) {
          wizard.selectedLines.set(ln.lineId, ln.pendingQty);
        }
      } else {
        wizard.selectedLines.set(ln.lineId, ln.pendingQty);
      }
    }
  };
  seedDefaultSelectedLines();

  const buildPickedLines = () => {
    const sup = getCurrentSupplier();
    const pending = sup?.pendingDeliveryLines || [];
    const picked = [];
    for (const ln of pending) {
      if (!wizard.selectedLines.has(ln.lineId)) continue;
      const qty = Math.max(1, Math.min(ln.pendingQty, Math.trunc(Number(wizard.selectedLines.get(ln.lineId)) || ln.pendingQty)));
      picked.push({
        orderId: ln.orderId,
        lineId: ln.lineId,
        code: ln.code,
        name: ln.product,
        qtyDelivered: qty,
        pendingQty: ln.pendingQty,
        orderedQty: ln.orderedQty,
        unitBuyPrice: ln.unitBuyPrice,
      });
    }
    return picked;
  };

  openDialog({
    title: '📥 ویزارد ثبت تحویل به انبار',
    bottomSheet: true,
    html: '<div id="sdw-root" class="view-container gap-sm"></div>',
    onMount(body, close) {
      const root = body.querySelector('#sdw-root');

      const renderStepHeader = () => `
        <div class="wiz-stepper" role="tablist" aria-label="مراحل ثبت تحویل">
          ${WIZARD_STEPS.map((st) => {
            const cls = st.num === wizard.step ? 'is-active' : st.num < wizard.step ? 'is-done' : '';
            return `<button type="button" class="wiz-step-btn ${cls}" data-wiz-jump="${st.num}">
              <span class="wiz-step-num">${faNumber(st.num)}</span>
              <span class="wiz-step-lbl">${esc(st.title)}</span>
            </button>`;
          }).join('')}
        </div>
      `;

      const renderStepBody = () => {
        const sup = getCurrentSupplier();
        const pending = sup?.pendingDeliveryLines || [];
        const picked = buildPickedLines();
        const recTotal = picked.reduce((a, l) => a + l.qtyDelivered * l.unitBuyPrice, 0);

        if (wizard.step === 1) {
          return `
            <div class="stack gap-sm">
              <div class="small muted">۱) تأمین‌کننده‌ای که کالا را تحویل داده است انتخاب کنید:</div>
              <div class="stack gap-xs">
                ${suppliers
                  .map((s) => {
                    const active = s.id === wizard.supplierId;
                    const count = s.pendingLinesCount || (s.pendingDeliveryLines || []).length || 0;
                    return `<button type="button" class="wiz-choice-card ${active ? 'is-selected' : ''}" data-wiz-pick-sup="${esc(s.id)}">
                      <div class="toolbar justify-between">
                        <strong>${esc(s.name)}</strong>
                        <span class="badge ${count > 0 ? 'badge-warn' : ''}">${faNumber(count)} قلم منتظر</span>
                      </div>
                      <div class="small muted toolbar justify-between mt-1">
                        <span>${s.phone ? esc(s.phone) : 'بدون شماره ثبت‌شده'}</span>
                        ${canSeePrices ? `<span class="toman-amt">تعهد باز: ${esc(fmtToman(s.pendingDelivery || 0, masked))}</span>` : ''}
                      </div>
                    </button>`;
                  })
                  .join('')}
              </div>
            </div>
          `;
        }

        if (wizard.step === 2) {
          const q = normalizePersian(wizard.searchQuery || '');
          const filtered = q
            ? pending.filter((ln) => normalizePersian(`${ln.code} ${ln.orderId} ${ln.product}`).includes(q))
            : pending;

          return `
            <div class="stack gap-sm">
              <div class="toolbar justify-between">
                <strong class="small">۲) انتخاب خطوط «در انتظار تحویل» (${esc(sup.name)})</strong>
                <div class="toolbar gap-xs">
                  <button type="button" class="btn btn-sm" id="sdw-sel-all">انتخاب همه</button>
                  <button type="button" class="btn btn-sm" id="sdw-sel-none">لغو انتخاب</button>
                </div>
              </div>
              <input class="input" id="sdw-search" value="${esc(wizard.searchQuery)}" placeholder="جست‌وجو با کد سفارش یا نام کالا..." />
              <div class="stack gap-xs wiz-scroll-list">
                ${
                  filtered.length
                    ? filtered
                        .map((ln) => {
                          const checked = wizard.selectedLines.has(ln.lineId);
                          const val = wizard.selectedLines.get(ln.lineId) || ln.pendingQty;
                          return `<div class="item-check-row wiz-line-row">
                            <label class="checkbox-inline flex-1">
                              <input type="checkbox" class="sdw-line-chk" data-line-id="${esc(ln.lineId)}" data-max="${ln.pendingQty}" ${checked ? 'checked' : ''} />
                              <span>
                                <strong>#${faOrderCode(ln.code, ln.orderId)}</strong> · ${esc(ln.product)}
                                <span class="small muted d-block">منتظر: ${faNumber(ln.pendingQty)} از ${faNumber(ln.orderedQty)} عدد</span>
                              </span>
                            </label>
                            <div class="wiz-qty-wrap">
                              <input type="text" inputmode="numeric" data-numeric="int" class="input ltr sdw-line-qty" data-line-id="${esc(ln.lineId)}" data-min="1" data-max="${ln.pendingQty}" value="${val}" ${checked ? '' : 'disabled'} aria-label="تعداد تحویلی" />
                              ${canSeePrices ? `<span class="small muted toman-amt">${esc(fmtToman(ln.unitBuyPrice, masked))}</span>` : ''}
                            </div>
                          </div>`;
                        })
                        .join('')
                    : '<div class="empty-state">هیچ خط در انتظار تحویلی با این فیلتر یافت نشد.</div>'
                }
              </div>
            </div>
          `;
        }

        if (wizard.step === 3) {
          return `
            <div class="stack gap-sm">
              <div class="small muted">۳) تاریخ تحویل، روش ارسال و کد رهگیری/بارنامه را مشخص کنید:</div>
              <div class="form-grid-2">
                <div class="field">
                  <label for="sdw-date">تاریخ تحویل (شمسی) *</label>
                  <input class="input ltr" id="sdw-date" value="${esc(wizard.deliveredAt)}" required / data-jalali-date>
                </div>
                <div class="field">
                  <label for="sdw-mode">روش تحویل</label>
                  <select class="select" id="sdw-mode">
                    ${Object.entries(SupplierDelivery.DELIVERY_MODE_LABELS)
                      .map(([k, lbl]) => `<option value="${esc(k)}" ${wizard.mode === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                      .join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="sdw-carrier">شرکت ارسال / باربری</label>
                  <select class="select" id="sdw-carrier">
                    <option value="">انتخاب اختیاری</option>
                    ${SupplierDispatch.DISPATCH_CARRIERS.map(
                      (c) => `<option value="${esc(c.id)}" ${wizard.carrierId === c.id ? 'selected' : ''}>${esc(c.label)}</option>`
                    ).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="sdw-track">کد رهگیری / بارنامه</label>
                  <div class="toolbar gap-xs">
                    <input class="input ltr flex-1" id="sdw-track" value="${esc(wizard.trackingCode)}" placeholder="شماره بارنامه یا رهگیری" />
                    <button type="button" class="btn btn-sm" id="sdw-scan-track" title="اسکن با دوربین">📷 اسکن</button>
                  </div>
                </div>
              </div>
            </div>
          `;
        }

        if (wizard.step === 4) {
          return `
            <div class="stack gap-sm">
              <div class="small muted">۴) عکس فاکتور، بارنامه یا بسته تحویلی را پیوست کنید (اختیاری، چندتایی):</div>
              <div class="form-grid-2">
                <div class="field">
                  <label for="sdw-att-kind">نوع مدرک</label>
                  <select class="select" id="sdw-att-kind">
                    ${Object.entries(SupplierDelivery.ATTACHMENT_KIND_LABELS)
                      .map(([k, lbl]) => `<option value="${esc(k)}">${esc(lbl)}</option>`)
                      .join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="sdw-att-file">انتخاب عکس از گالری / فایل</label>
                  <input class="input" type="file" id="sdw-att-file" accept="image/jpeg,image/png,image/webp" multiple />
                </div>
              </div>
              <div class="toolbar gap-xs">
                <label class="btn btn-sm btn-gold">
                  📸 گرفتن عکس با دوربین
                  <input type="file" id="sdw-att-cam" accept="image/jpeg,image/png,image/webp" capture="environment" hidden />
                </label>
                <span class="small muted">فشرده‌سازی خودکار و ذخیره امن روی دستگاه (${faNumber(wizard.attachments.length)} تصویر)</span>
              </div>
              ${
                wizard.attachments.length
                  ? `<div class="wiz-att-grid">
                      ${wizard.attachments
                        .map((att, idx) => {
                          const src = safeImageDataUrl(att.previewUrl || '');
                          return `<div class="wiz-att-card">
                            ${src ? `<img src="${esc(src)}" alt="مدرک تحویل" class="wiz-att-thumb" />` : '<div class="wiz-att-thumb-empty">🖼️</div>'}
                            <div class="small"><strong>${esc(SupplierDelivery.ATTACHMENT_KIND_LABELS[att.kind] || att.kind)}</strong></div>
                            <input class="input sdw-att-cap" data-cap-idx="${idx}" value="${esc(att.caption || '')}" placeholder="توضیح کوتاه..." />
                            <button type="button" class="btn btn-sm btn-danger" data-wiz-rm-att="${idx}">حذف</button>
                          </div>`;
                        })
                        .join('')}
                    </div>`
                  : '<div class="empty-state">هنوز مدرکی ضمیمه نشده است.</div>'
              }
            </div>
          `;
        }

        if (wizard.step === 5) {
          const rawInv = wizard.invoiceAmountRaw.trim();
          const invParsed = rawInv ? Money.parseToman(rawInv) : { ok: true, value: recTotal };
          const invVal = invParsed.ok ? invParsed.value : recTotal;
          const diff = invVal - recTotal;
          return `
            <div class="stack gap-sm">
              ${
                canSeePrices
                  ? `<div class="panel stack gap-sm">
                       <strong>۵) مبلغ فاکتور و بررسی مغایرت مالی</strong>
                       <div class="form-grid-2">
                         <div class="field">
                           <label for="sdw-inv-amt">مبلغ فاکتور تأمین‌کننده (تومان)</label>
                           <input class="input ltr" id="sdw-inv-amt" inputmode="numeric" value="${esc(wizard.invoiceAmountRaw)}" placeholder="خالی = ${esc(String(recTotal))}" />
                         </div>
                         <div class="field">
                           <label for="sdw-basis">مبنای تسویه در صورت اختلاف</label>
                           <select class="select" id="sdw-basis">
                             <option value="recorded" ${wizard.invoiceVarianceBasis === 'recorded' ? 'selected' : ''}>قیمت ثبت‌شده در سفارش</option>
                             <option value="invoice" ${wizard.invoiceVarianceBasis === 'invoice' ? 'selected' : ''}>مبلغ فاکتور تأمین‌کننده</option>
                           </select>
                         </div>
                       </div>
                       <div class="small ${diff === 0 ? 'ok-text' : 'warn-text'}">
                         ${
                           diff === 0
                             ? `✓ جمع ثبت‌شده: ${esc(fmtToman(recTotal, masked))} (منطبق با فاکتور)`
                             : `⚠️ اختلاف فاکتور: ثبت‌شده ${esc(fmtToman(recTotal, masked))} · فاکتور ${esc(fmtToman(invVal, masked))} (اختلاف: ${esc(fmtToman(diff, masked))})`
                         }
                       </div>
                     </div>`
                  : `<div class="panel small">
                       <strong>۵) وضعیت کنترل فیزیکی انبار</strong>
                       <p class="muted mt-1">مبالغ خرید و فاکتور برای نقش کاربری شما مخفی است و بررسی مالی توسط حسابدار انجام می‌شود.</p>
                     </div>`
              }
              <div class="form-grid-2">
                <div class="field">
                  <label for="sdw-chk-status">نتیجه کنترل کالا</label>
                  <select class="select" id="sdw-chk-status">
                    <option value="ok" ${wizard.checkStatus === 'ok' ? 'selected' : ''}>سالم و مطابق لیست</option>
                    <option value="discrepancy" ${wizard.checkStatus === 'discrepancy' ? 'selected' : ''}>دارای مغایرت تعداد / کیفیت</option>
                  </select>
                </div>
                <div class="field">
                  <label for="sdw-disc-note">توضیح مغایرت (در صورت وجود)</label>
                  <input class="input" id="sdw-disc-note" value="${esc(wizard.discrepancyNote)}" placeholder="مثلاً یک جفت خطا یا تاخیر" />
                </div>
              </div>
              <div class="field">
                <label for="sdw-note">یادداشت تحویل انبار</label>
                <input class="input" id="sdw-note" value="${esc(wizard.note)}" placeholder="یادداشت اختیاری..." />
              </div>
            </div>
          `;
        }

        // مرحله ۶: مرور نهایی
        const rawInv = wizard.invoiceAmountRaw.trim();
        const invParsed = rawInv ? Money.parseToman(rawInv) : { ok: true, value: recTotal };
        const invVal = invParsed.ok ? invParsed.value : recTotal;
        const payableTotal = wizard.invoiceVarianceBasis === 'invoice' ? invVal : recTotal;
        const carrierObj = SupplierDispatch.DISPATCH_CARRIERS.find((c) => c.id === wizard.carrierId);

        return `
          <div class="stack gap-sm">
            <strong>۶) مرور نهایی و ثبت رسید تحویل به انبار</strong>
            <div class="panel stack gap-xs small">
              <div><strong>تأمین‌کننده:</strong> ${esc(sup.name)}</div>
              <div><strong>تاریخ و روش:</strong> ${esc(wizard.deliveredAt)} · ${esc(SupplierDelivery.DELIVERY_MODE_LABELS[wizard.mode] || wizard.mode)}${carrierObj ? ` (${esc(carrierObj.label)})` : ''}</div>
              ${wizard.trackingCode ? `<div><strong>بارنامه/رهگیری:</strong> <span class="ltr mono">${esc(wizard.trackingCode)}</span></div>` : ''}
              <div><strong>اقلام انتخابی:</strong> ${faNumber(picked.length)} خط · جمع تعداد ${faNumber(picked.reduce((a, l) => a + l.qtyDelivered, 0))} عدد</div>
              <div><strong>مدارک ضمیمه‌شده:</strong> ${faNumber(wizard.attachments.length)} تصویر</div>
              ${
                canSeePrices
                  ? `<div><strong>جمع ثبت‌شده:</strong> <span class="toman-amt">${esc(fmtToman(recTotal, masked))}</span> · <strong>مبلغ قابل تسویه:</strong> <strong class="toman-amt ok-text">${esc(fmtToman(payableTotal, masked))}</strong></div>`
                  : ''
              }
              ${wizard.note ? `<div><strong>یادداشت:</strong> ${esc(wizard.note)}</div>` : ''}
            </div>
            <div class="stack gap-xs">
              ${picked
                .map(
                  (ln) => `<div class="toolbar justify-between small">
                    <span>#${faOrderCode(ln.code, ln.orderId)} · ${esc(ln.name)}${Number(ln.qtyDelivered) > 0 ? ` (${faNumber(ln.qtyDelivered)} عدد)` : ''}</span>
                    ${canSeePrices ? `<span class="toman-amt">${esc(fmtToman(ln.qtyDelivered * ln.unitBuyPrice, masked))}</span>` : ''}
                  </div>`
                )
                .join('')}
            </div>
          </div>
        `;
      };

      const render = () => {
        const picked = buildPickedLines();
        root.innerHTML = `
          ${renderStepHeader()}
          <div class="wiz-body">${renderStepBody()}</div>
          <div class="toolbar justify-between wiz-footer">
            ${
              wizard.step > 1
                ? '<button type="button" class="btn wiz-nav-btn" id="sdw-prev">→ مرحله قبل</button>'
                : '<span></span>'
            }
            ${
              wizard.step < 6
                ? '<button type="button" class="btn btn-primary wiz-nav-btn" id="sdw-next">مرحله بعد ←</button>'
                : `<button type="button" class="btn btn-gold wiz-nav-btn" id="sdw-submit" ${picked.length ? '' : 'disabled'}>✓ ثبت نهایی رسید تحویل</button>`
            }
          </div>
        `;
        bindEvents();
      };

      const syncCurrentInputs = () => {
        if (wizard.step === 3) {
          const d = root.querySelector('#sdw-date');
          const m = root.querySelector('#sdw-mode');
          const c = root.querySelector('#sdw-carrier');
          const t = root.querySelector('#sdw-track');
          if (d) wizard.deliveredAt = d.value.trim() || wizard.deliveredAt;
          if (m) wizard.mode = m.value;
          if (c) wizard.carrierId = c.value;
          if (t) wizard.trackingCode = t.value.trim();
        } else if (wizard.step === 5) {
          const inv = root.querySelector('#sdw-inv-amt');
          const bas = root.querySelector('#sdw-basis');
          const cs = root.querySelector('#sdw-chk-status');
          const dn = root.querySelector('#sdw-disc-note');
          const nt = root.querySelector('#sdw-note');
          if (inv) wizard.invoiceAmountRaw = inv.value;
          if (bas) wizard.invoiceVarianceBasis = bas.value;
          if (cs) wizard.checkStatus = cs.value;
          if (dn) wizard.discrepancyNote = dn.value;
          if (nt) wizard.note = nt.value;
        }
      };

      const handlePhotoFiles = async (fileList, kindVal) => {
        const files = Array.from(fileList || []);
        for (const f of files) {
          try {
            const saved = await saveReceiptPhoto(f);
            wizard.attachments.push({
              kind: kindVal || 'photo',
              imageId: saved.id,
              caption: cleanText(f.name || '', 60),
              previewUrl: saved.dataUrl || '',
            });
          } catch (err) {
            showToast(err.message, 'bad');
          }
        }
        render();
      };

      const bindEvents = () => {
        root.querySelectorAll('[data-wiz-jump]').forEach((btn) => {
          btn.addEventListener('click', () => {
            syncCurrentInputs();
            const target = Number(btn.dataset.wizJump);
            if (target >= 1 && target <= 6) {
              wizard.step = target;
              render();
            }
          });
        });

        root.querySelectorAll('[data-wiz-pick-sup]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextId = btn.dataset.wizPickSup;
            if (nextId && nextId !== wizard.supplierId) {
              wizard.supplierId = nextId;
              seedDefaultSelectedLines();
            }
            wizard.step = 2;
            render();
          });
        });

        root.querySelector('#sdw-search')?.addEventListener('input', (ev) => {
          wizard.searchQuery = ev.target.value;
          render();
          const inp = root.querySelector('#sdw-search');
          if (inp) {
            inp.focus();
            inp.setSelectionRange(inp.value.length, inp.value.length);
          }
        });

        root.querySelector('#sdw-sel-all')?.addEventListener('click', () => {
          const sup = getCurrentSupplier();
          for (const ln of sup?.pendingDeliveryLines || []) {
            wizard.selectedLines.set(ln.lineId, ln.pendingQty);
          }
          render();
        });

        root.querySelector('#sdw-sel-none')?.addEventListener('click', () => {
          wizard.selectedLines.clear();
          render();
        });

        root.querySelectorAll('.sdw-line-chk').forEach((chk) => {
          chk.addEventListener('change', () => {
            const lid = chk.dataset.lineId;
            const max = Math.max(1, Number(chk.dataset.max) || 1);
            if (chk.checked) {
              const qInp = root.querySelector(`.sdw-line-qty[data-line-id="${lid}"]`);
              const qVal = Math.max(1, Math.min(max, Math.trunc(parseNumericInput(qInp?.value, { fallback: max, allowDecimal: false }))));
              wizard.selectedLines.set(lid, qVal);
              if (qInp) qInp.disabled = false;
            } else {
              wizard.selectedLines.delete(lid);
              const qInp = root.querySelector(`.sdw-line-qty[data-line-id="${lid}"]`);
              if (qInp) qInp.disabled = true;
            }
          });
        });

        root.querySelectorAll('.sdw-line-qty').forEach((inp) => {
          inp.addEventListener('input', () => {
            const lid = inp.dataset.lineId;
            const max = Math.max(1, Number(inp.dataset?.max || inp.max) || 1);
            const val = Math.max(1, Math.min(max, Math.trunc(parseNumericInput(inp.value, { fallback: 1, allowDecimal: false }))));
            if (wizard.selectedLines.has(lid)) {
              wizard.selectedLines.set(lid, val);
            }
          });
        });

        root.querySelector('#sdw-scan-track')?.addEventListener('click', () => {
          openCameraScannerModal({
            title: '📷 اسکن بارنامه / کد رهگیری',
            onDetected: (code) => {
              wizard.trackingCode = cleanText(code, 80);
              const inp = root.querySelector('#sdw-track');
              if (inp) inp.value = wizard.trackingCode;
            },
          });
        });

        const attKindEl = root.querySelector('#sdw-att-kind');
        root.querySelector('#sdw-att-file')?.addEventListener('change', (ev) => {
          handlePhotoFiles(ev.target.files, attKindEl?.value || 'photo');
        });
        root.querySelector('#sdw-att-cam')?.addEventListener('change', (ev) => {
          handlePhotoFiles(ev.target.files, attKindEl?.value || 'photo');
        });
        root.querySelectorAll('.sdw-att-cap').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.capIdx);
            if (wizard.attachments[idx]) wizard.attachments[idx].caption = cleanText(inp.value, 140);
          });
        });
        root.querySelectorAll('[data-wiz-rm-att]').forEach((btn) => {
          btn.addEventListener('click', () => {
            wizard.attachments.splice(Number(btn.dataset.wizRmAtt), 1);
            render();
          });
        });

        root.querySelector('#sdw-prev')?.addEventListener('click', () => {
          syncCurrentInputs();
          wizard.step = Math.max(1, wizard.step - 1);
          render();
        });

        root.querySelector('#sdw-next')?.addEventListener('click', () => {
          syncCurrentInputs();
          if (wizard.step === 2 && !buildPickedLines().length) {
            showToast('حداقل یک قلم را برای تحویل انتخاب کنید.', 'bad');
            return;
          }
          wizard.step = Math.min(6, wizard.step + 1);
          render();
        });

        root.querySelector('#sdw-submit')?.addEventListener('click', () => {
          if (wizard.submitting) return;
          syncCurrentInputs();
          const picked = buildPickedLines();
          if (!picked.length) {
            showToast('حداقل یک قلم برای تحویل لازم است.', 'bad');
            return;
          }
          const recTotal = picked.reduce((a, l) => a + l.qtyDelivered * l.unitBuyPrice, 0);
          wizard.submitting = true;
          try {
            const rec = accRepo.saveSupplierDelivery(
              {
                supplierId: wizard.supplierId,
                deliveredAt: wizard.deliveredAt,
                mode: wizard.mode,
                carrierId: wizard.carrierId,
                trackingCode: wizard.trackingCode,
                lines: picked.map((l) => ({
                  orderId: l.orderId,
                  lineId: l.lineId,
                  name: l.name,
                  qtyDelivered: l.qtyDelivered,
                  unitBuyPrice: l.unitBuyPrice,
                })),
                invoiceAmount:
                  canSeePrices && wizard.invoiceAmountRaw.trim()
                    ? wizard.invoiceAmountRaw.trim()
                    : recTotal,
                invoiceVarianceBasis: canSeePrices ? wizard.invoiceVarianceBasis : 'recorded',
                attachments: wizard.attachments.map((a) => ({
                  kind: a.kind,
                  imageId: a.imageId,
                  caption: a.caption,
                })),
                checkStatus: wizard.checkStatus,
                discrepancyNote: wizard.discrepancyNote,
                note: wizard.note,
                checkedBy: actor,
              },
              { actor }
            );
            showToast('رسید تحویل به انبار با موفقیت ثبت شد.', 'ok');
            close();
            if (typeof onDone === 'function') onDone(rec);
          } catch (err) {
            wizard.submitting = false;
            showToast(err.message, 'bad');
          }
        });
      };

      render();
    },
  });
}

/**
 * گالری تمام‌صفحه مدارک و جزئیات یک رسید تحویل (`supplierDelivery`)
 * کنترل دسترسی: فقط کاربران دارای `acc.supplier` یا `w.pack` یا `packing.update` مجازند؛
 * مبالغ فقط برای `acc.supplier` نمایش داده می‌شود.
 */
export function openDeliveryGalleryModal({
  delivery,
  supplierName = 'تأمین‌کننده',
  settlementStatus = 'unpaid',
  remainingAmount = 0,
  role,
  masked = false,
  canSettle = false,
  onSettle = null,
} = {}) {
  if (!delivery) return;
  if (!canViewDeliveryDocs(role)) {
    showToast('شما مجوز مشاهده مدارک تحویل تأمین‌کننده را ندارید.', 'bad');
    return;
  }
  const canSeePrices = hasPermission(role, 'acc.supplier');
  const atts = Array.isArray(delivery.attachments) ? delivery.attachments : [];

  openDialog({
    title: `🖼️ مدارک رسید تحویل · ${supplierName}`,
    bottomSheet: true,
    html: `
      <div class="stack gap-sm">
        <div class="panel stack gap-xs small">
          <div class="toolbar justify-between">
            <strong>📅 تاریخ تحویل: ${esc(delivery.deliveredAt || '—')}</strong>
            <span class="pill ${settlementStatus === 'paid' ? 'pill-ok' : settlementStatus === 'partial' ? 'pill-warn' : settlementStatus === 'returned' || settlementStatus === 'cancelled' ? 'pill-info' : 'pill-bad'}">
              ${settlementStatus === 'paid' ? 'تسویه‌شده' : settlementStatus === 'partial' ? 'تسویه جزئی' : settlementStatus === 'returned' ? 'مرجوع به تأمین‌کننده' : settlementStatus === 'cancelled' ? 'لغوشده' : 'تسویه‌نشده'}
            </span>
          </div>
          <div class="toolbar gap-xs">
            <span>روش تحویل: ${esc(SupplierDelivery.DELIVERY_MODE_LABELS[delivery.mode] || delivery.mode || '—')}</span>
            ${delivery.carrierId ? renderCarrierBadgeHtml(delivery.carrierId) : ''}
            ${delivery.trackingCode ? `<span>· کد رهگیری: <span class="ltr mono">${esc(delivery.trackingCode)}</span></span>` : ''}
            ${delivery.trackingCode ? renderTrackingButtonHtml(delivery.carrierId || 'other', delivery.trackingCode, null, { compact: true }) : ''}
          </div>
          ${delivery.checkedBy ? `<div>کنترل‌کننده: ${esc(delivery.checkedBy)}</div>` : ''}
          ${
            canSeePrices
              ? `<div>جمع ثبت‌شده: <strong class="toman-amt">${esc(fmtToman(delivery.recordedTotal || 0, masked))}</strong> · قابل تسویه: <strong class="toman-amt">${esc(fmtToman(delivery.payableTotal ?? delivery.recordedTotal ?? 0, masked))}</strong></div>`
              : ''
          }
          ${delivery.note ? `<div class="muted">یادداشت: ${esc(delivery.note)}</div>` : ''}
          ${delivery.discrepancyNote ? `<div class="warn-text">مغایرت: ${esc(delivery.discrepancyNote)}</div>` : ''}
        </div>

        <div class="stack gap-xs">
          <strong class="small">اقلام تحویل‌شده (${faNumber((delivery.lines || []).length)} خط):</strong>
          ${(delivery.lines || [])
            .map(
              (ln) => `<div class="toolbar justify-between small">
                <span>📦 ${esc(ln.name || ln.orderId)} × ${faNumber(ln.qtyDelivered)}</span>
                ${canSeePrices ? `<span class="toman-amt">${esc(fmtToman(ln.payableAmount ?? ln.recordedAmount ?? 0, masked))}</span>` : ''}
              </div>`
            )
            .join('')}
        </div>

        <div class="stack gap-xs">
          <strong class="small">تصاویر و مدارک پیوست (${faNumber(atts.length)} عدد):</strong>
          <div id="dg-photos-box" class="wiz-att-grid">
            ${atts.length ? `<div class="small muted inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بارگذاری تصاویر...' })}</div>` : '<div class="small muted">تصویری پیوست نشده است.</div>'}
          </div>
        </div>

        ${
          canSettle && canSeePrices && settlementStatus !== 'paid' && remainingAmount > 0 && typeof onSettle === 'function'
            ? `<div class="toolbar justify-end">
                 <button type="button" class="btn btn-primary btn-sm" id="dg-settle-now">💳 تسویه همین رسید (${esc(fmtToman(remainingAmount, masked))})</button>
               </div>`
            : ''
        }
      </div>
    `,
    async onMount(body, close) {
      const box = body.querySelector('#dg-photos-box');
      if (atts.length && box) {
        const cards = [];
        for (const att of atts) {
          const rec = await getReceiptPhoto(att.imageId);
          const safeSrc = safeImageDataUrl(rec?.dataUrl || '');
          cards.push(`
            <div class="wiz-att-card">
              ${
                safeSrc
                  ? `<img src="${esc(safeSrc)}" alt="${esc(att.caption || 'مدرک تحویل')}" class="wiz-att-thumb" data-dg-zoom="${esc(att.imageId)}" />`
                  : '<div class="wiz-att-thumb-empty">فایل تصویر روی این دستگاه موجود نیست</div>'
              }
              <div class="small"><strong>${esc(SupplierDelivery.ATTACHMENT_KIND_LABELS[att.kind] || att.kind)}</strong></div>
              ${att.caption ? `<div class="small muted">${esc(att.caption)}</div>` : ''}
            </div>
          `);
        }
        box.innerHTML = cards.join('');

        box.querySelectorAll('[data-dg-zoom]').forEach((img) => {
          img.addEventListener('click', () => {
            const safeSrc = safeImageDataUrl(img.getAttribute('src') || '');
            if (!safeSrc) return;
            const lb = document.createElement('dialog');
            lb.className = 'app-dialog lightbox-dialog';
            lb.innerHTML = `
              <div class="dialog-header">
                <h2>نمای کامل مدرک تحویل · ${esc(supplierName)}</h2>
                <button type="button" class="icon-btn" data-lb-close aria-label="بستن">✕</button>
              </div>
              <div class="dialog-body">
                <img src="${esc(safeSrc)}" alt="مدرک تحویل" class="lightbox-img" />
              </div>
            `;
            lb.querySelector('[data-lb-close]')?.addEventListener('click', () => lb.close());
            lb.addEventListener('click', (ev) => {
              if (ev.target === lb) lb.close();
            });
            lb.addEventListener('close', () => lb.remove());
            document.body.appendChild(lb);
            lb.showModal();
          });
        });
      }

      body.querySelector('#dg-settle-now')?.addEventListener('click', () => {
        close();
        onSettle?.(delivery);
      });
    },
  });
}

/**
 * مودال مشاهده و خروجی صورت‌حساب تأمین‌کننده (CSV / PDF)
 */
export function openSupplierStatementModal({
  suppliers = [],
  defaultSupplierId = '',
  accData = {},
  role,
  actor = 'کاربر',
  masked = false,
  onDone = null,
} = {}) {
  if (!suppliers.length) {
    showToast('هیچ تأمین‌کننده‌ای یافت نشد.', 'warn');
    return;
  }
  const canSeePrices = hasPermission(role, 'acc.supplier');
  const initId = suppliers.some((s) => s.id === defaultSupplierId) ? defaultSupplierId : suppliers[0].id;

  openDialog({
    title: '📄 صورت‌حساب تأمین‌کننده (CSV / PDF)',
    bottomSheet: true,
    html: `
      <div class="stack gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="st-sup-sel">تأمین‌کننده</label>
            <select class="select" id="st-sup-sel">
              ${suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === initId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field toolbar align-end gap-xs">
            <button type="button" class="btn btn-sm" id="st-csv-btn">⬇️ خروجی CSV</button>
            <button type="button" class="btn btn-sm btn-primary" id="st-pdf-btn">📄 خروجی PDF</button>
          </div>
        </div>
        <div id="st-preview-box" class="stack gap-sm"></div>
      </div>
    `,
    onMount(body) {
      const sel = body.querySelector('#st-sup-sel');
      const box = body.querySelector('#st-preview-box');

      const getStatement = () => {
        const sup = suppliers.find((s) => s.id === sel.value) || suppliers[0];
        return SupplierDispatch.buildSupplierStatementData(sup, accData);
      };

      const renderStatement = () => {
        const st = getStatement();
        if (!st || !box) return;
        const isCredit = st.dueBalance < 0;
        const delivLines = st.deliveredLines || [];
        box.innerHTML = `
          ${
            canSeePrices
              ? `<div class="kpi-grid acc-kpi-2x2">
                   <div class="kpi-card">
                     <span class="kpi-label">تعهد کلی (کل سفارش)</span>
                     <strong class="kpi-value toman-amt">${esc(fmtToman(st.totalOrdered, masked))}</strong>
                   </div>
                   <div class="kpi-card info-bar">
                     <span class="kpi-label">تحویل‌گرفته / بارکددار</span>
                     <strong class="kpi-value toman-amt">${esc(fmtToman(st.totalDelivered, masked))}</strong>
                     ${st.totalPostagePayable > 0 ? `<span class="kpi-sub">هزینه ارسال (${faNumber(st.postageParcelsCount || 0)} مرسوله): ${esc(fmtToman(st.totalPostagePayable, masked))}</span>` : ''}
                     ${st.totalReturnedAfterDelivery > 0 ? `<span class="kpi-sub">مرجوعی بعد تحویل: ${esc(fmtToman(st.totalReturnedAfterDelivery, masked))}</span>` : ''}
                   </div>
                   <div class="kpi-card ok-bar">
                     <span class="kpi-label">جمع پرداختی</span>
                     <strong class="kpi-value toman-amt ok-text">${esc(fmtToman(st.totalPaid, masked))}</strong>
                     ${st.totalReceivedFromSupplier > 0 ? `<span class="kpi-sub">دریافتی از او: ${esc(fmtToman(st.totalReceivedFromSupplier, masked))}</span>` : ''}
                   </div>
                   <div class="kpi-card ${isCredit ? 'info-bar' : st.dueBalance > 0 ? 'bad-bar' : 'ok-bar'}">
                     <span class="kpi-label">${isCredit ? 'طلب ما از تأمین‌کننده' : 'مانده قابل تسویه'}</span>
                     <strong class="kpi-value toman-amt ${st.dueBalance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmtToman(isCredit ? Math.abs(st.dueBalance) : st.dueBalance, masked))}</strong>
                   </div>
                 </div>`
              : ''
          }
          <div class="stack gap-xs">
            <strong class="small">رسیدهای تحویل ثبت‌شده (${faNumber(st.deliveries.length)})</strong>
            ${
              st.deliveries.length
                ? st.deliveries
                    .map((d) => {
                      const dLbl = d.settlementStatus === 'paid' ? 'تسویه‌شده' : d.settlementStatus === 'partial' ? 'تسویه جزئی' : d.settlementStatus === 'returned' ? 'مرجوع به تأمین‌کننده' : d.settlementStatus === 'cancelled' ? 'لغوشده' : 'تسویه‌نشده';
                      return `<div class="panel small toolbar justify-between">
                        <div>
                          <strong>${esc(d.deliveredAt)}</strong> · ${esc(SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode)} (${faNumber(d.linesCount)} خط · ${esc(dLbl)})
                          ${d.note ? `<div class="muted">${esc(d.note)}</div>` : ''}
                        </div>
                        ${
                          canSeePrices
                            ? `<div class="toman-amt">
                                 <strong>${esc(fmtToman(d.payableTotal, masked))}</strong>
                                 <div class="small muted">مانده: ${esc(fmtToman(d.remainingAmount, masked))}</div>
                               </div>`
                            : ''
                        }
                      </div>`;
                    })
                    .join('')
                : '<div class="empty-state">رسید تحویلی برای این تأمین‌کننده ثبت نشده است.</div>'
            }
          </div>
          ${
            canSeePrices
              ? `<div class="stack gap-xs">
                   <strong class="small">📮 هزینه ارسال پستی مرسوله‌ها (${faNumber((st.postageEntries || []).length)} مرسوله · جمع: ${esc(fmtToman(st.totalPostagePayable || 0, masked))})</strong>
                   ${
                     (st.postageEntries || []).length
                       ? st.postageEntries
                           .map((pp) => {
                             const pLbl = pp.settlementStatus === 'paid' ? 'تسویه‌شده' : pp.settlementStatus === 'partial' ? 'تسویه جزئی' : 'تسویه‌نشده';
                             return `<div class="panel small toolbar justify-between">
                               <div>
                                 <strong>${esc(pp.date)}</strong> · <span class="mono ltr">${esc(pp.barcode)}</span> (${esc(pLbl)})
                                 ${pp.note ? `<div class="muted">${esc(pp.note)}</div>` : ''}
                               </div>
                               <div class="toman-amt">
                                 <strong>${esc(fmtToman(pp.amount, masked))}</strong>
                                 <div class="small muted">مانده: ${esc(fmtToman(pp.remainingAmount, masked))}</div>
                               </div>
                             </div>`;
                           })
                           .join('')
                       : '<div class="small muted">بدهی هزینه ارسال پستی برای این تأمین‌کننده ثبت نشده است.</div>'
                   }
                 </div>`
              : ''
          }
          ${
            canSeePrices
              ? `<div class="stack gap-xs">
                   <div class="toolbar justify-between">
                     <strong class="small">⚠️ کسرها و جریمه‌های تأمین‌کننده (${faNumber((st.charges || []).length)} · کنسلی: ${faNumber(st.cancelledOrdersCount || 0)} · جمع کسر: ${esc(fmtToman(st.totalSupplierChargesShare || 0, masked))})</strong>
                     <button type="button" class="btn btn-sm" id="st-add-charge-btn">⚠️ کسر از تأمین‌کننده</button>
                   </div>
                   ${
                     (st.charges || []).length
                       ? st.charges
                           .map((ch) => {
                             const isVoid = ch.status === 'voided';
                             return `<div class="panel small toolbar justify-between gap-xs">
                               <div>
                                 <strong>${esc(ch.reasonLabel || SUPPLIER_CHARGE_REASON_LABELS[ch.reason] || ch.reason)}</strong>
                                 ${ch.orderCode || ch.orderId ? ` · سفارش #${faOrderCode(ch.orderCode, ch.orderId)}` : ''}
                                 <div class="muted">${esc(ch.date)}${ch.note ? ` · ${esc(ch.note)}` : ''}${isVoid ? ' · باطل‌شده' : ''}</div>
                               </div>
                               <div class="toolbar gap-xs">
                                 <div class="toman-amt">
                                   <strong class="${isVoid ? 'muted' : 'ok-text'}">کسر: ${esc(fmtToman(ch.supplierShare, masked))}</strong>
                                   <div class="small muted">کل هزینه: ${esc(fmtToman(ch.totalCost, masked))}</div>
                                 </div>
                                 ${
                                   !isVoid
                                     ? `<button type="button" class="btn btn-sm" data-st-void-charge="${esc(ch.id)}">ابطال</button>`
                                     : `<button type="button" class="btn btn-sm" data-st-restore-charge="${esc(ch.id)}">بازگردانی</button>`
                                 }
                               </div>
                             </div>`;
                           })
                           .join('')
                       : '<div class="small muted">کسر یا جریمه‌ای ثبت نشده است.</div>'
                   }
                 </div>`
              : ''
          }
          ${
            canSeePrices && delivLines.length
              ? `<div class="stack gap-xs">
                   <strong class="small">اقلام تحویل‌شده به تأمین‌کننده (${faNumber(delivLines.length)})</strong>
                   ${delivLines
                     .slice(0, 30)
                     .map((ln) => {
                       const canReturn = (ln.deliveredQty || 0) > (ln.returnedQty || 0) && ln.deliveryState !== 'cancelled' && ln.deliveryState !== 'returned_to_supplier';
                       return `<div class="panel small toolbar justify-between gap-xs">
                         <div>
                           <strong>#${faOrderCode(ln.code, ln.orderId)}</strong> · ${esc(ln.product)}${Number(ln.deliveredQty) > 0 ? ` (${faNumber(ln.deliveredQty)} عدد)` : ''}
                           <div class="muted">${esc(ln.deliveredAt || ln.date || '')} · ${esc(SupplierDelivery.DELIVERY_STATE_LABELS[ln.deliveryState] || ln.deliveryState)}</div>
                         </div>
                         <div class="toolbar gap-xs">
                           <span class="toman-amt"><strong>${esc(fmtToman(ln.netDueAmount, masked))}</strong></span>
                           ${canReturn ? `<button type="button" class="btn btn-sm" data-st-sup-return-oid="${esc(ln.orderId)}" data-st-sup-return-lid="${esc(ln.lineId)}">↩️ برگشت به تأمین‌کننده</button>` : ''}
                         </div>
                       </div>`;
                     })
                     .join('')}
                 </div>`
              : ''
          }
        `;
      };

      renderStatement();
      sel?.addEventListener('change', renderStatement);

      box?.addEventListener('click', (ev) => {
        const addChgBtn = ev.target.closest('#st-add-charge-btn');
        if (addChgBtn) {
          const curSup = suppliers.find((s) => s.id === sel.value) || suppliers[0];
          import('./accountingBankModals.js')
            .then((m) =>
              m.openSupplierChargeModal({
                supplier: curSup,
                suppliers,
                accData: accRepo.getData(),
                actor,
                masked,
                onDone: () => {
                  if (typeof onDone === 'function') onDone();
                  openSupplierStatementModal({ suppliers, defaultSupplierId: curSup?.id, accData: accRepo.getData(), role, actor, masked, onDone });
                },
              })
            )
            .catch(() => showToast('خطا در باز کردن فرم کسر از تأمین‌کننده', 'bad'));
          return;
        }
        const voidBtn = ev.target.closest('[data-st-void-charge]');
        if (voidBtn) {
          try {
            accRepo.voidSupplierCharge(voidBtn.dataset.stVoidCharge, { actor });
            showToast('کسر باطل شد.', 'ok');
            renderStatement();
            if (typeof onDone === 'function') onDone();
          } catch (err) {
            showToast(err.message || 'خطا در ابطال', 'bad');
          }
          return;
        }
        const resBtn = ev.target.closest('[data-st-restore-charge]');
        if (resBtn) {
          try {
            accRepo.restoreSupplierCharge(resBtn.dataset.stRestoreCharge, { actor });
            showToast('کسر بازگردانی شد.', 'ok');
            renderStatement();
            if (typeof onDone === 'function') onDone();
          } catch (err) {
            showToast(err.message || 'خطا در بازگردانی', 'bad');
          }
          return;
        }
        const retBtn = ev.target.closest('[data-st-sup-return-oid]');
        if (!retBtn) return;
        const oid = retBtn.dataset.stSupReturnOid;
        const lid = retBtn.dataset.stSupReturnLid;
        try {
          accRepo.recordSupplierReturnAfterDelivery(oid, {
            lineId: lid,
            reason: 'مرجوعی به تأمین‌کننده از صورت‌حساب',
            actor,
          });
          showToast('برگشت کالا به تأمین‌کننده ثبت و از بدهی کسر شد.', 'ok');
          retBtn.disabled = true;
          retBtn.textContent = 'برگشت ثبت شد ✓';
          if (typeof onDone === 'function') onDone();
        } catch (err) {
          showToast(err.message || 'خطا در ثبت برگشت به تأمین‌کننده', 'bad');
        }
      });

      body.querySelector('#st-csv-btn')?.addEventListener('click', () => {
        const st = getStatement();
        const csv = SupplierDispatch.buildSupplierStatementCsv(st, { canSeePrices });
        const fname = `${SupplierDispatch.sanitizeFileName(`statement-${st.supplierName}-${toJalaliISO()}`)}.csv`;
        downloadBlob(fname, csv, 'text/csv;charset=utf-8');
        showToast('صورت‌حساب CSV دانلود شد.', 'ok');
      });

      body.querySelector('#st-pdf-btn')?.addEventListener('click', async () => {
        const st = getStatement();
        try {
          const isCredit = st.dueBalance < 0;
          const rows = [
            { text: `تأمین‌کننده: ${st.supplierName}${st.phone ? ` (${st.phone})` : ''}`, heading: true },
            { text: `تاریخ صدور صورت‌حساب: ${st.generatedAt}`, muted: true },
          ];
          if (canSeePrices) {
            rows.push(
              { text: `تعهد کلی (سفارش‌ها): ${fmtToman(st.totalOrdered, masked)}` },
              { text: `تحویل‌گرفته / بارکددار: ${fmtToman(st.totalDelivered, masked)}` },
              { text: `هزینه ارسال پستی (${faNumber(st.postageParcelsCount || 0)} مرسوله): ${fmtToman(st.totalPostagePayable || 0, masked)}` },
              { text: `مرجوعی پس از تحویل: ${fmtToman(st.totalReturnedAfterDelivery, masked)}` },
              { text: `در انتظار تحویل: ${fmtToman(st.pendingDelivery, masked)}` },
              { text: `جمع پرداختی: ${fmtToman(st.totalPaid, masked)}` },
              { text: `دریافتی از تأمین‌کننده: ${fmtToman(st.totalReceivedFromSupplier || 0, masked)}` },
              { text: `جمع کسر و جریمه‌ها: ${fmtToman(st.totalSupplierChargesShare || 0, masked)} (تعداد کنسلی: ${faNumber(st.cancelledOrdersCount || 0)})` },
              { text: `${isCredit ? 'طلب ما از تأمین‌کننده' : 'مانده قابل تسویه'}: ${fmtToman(isCredit ? Math.abs(st.dueBalance) : st.dueBalance, masked)}`, heading: true }
            );
          }
          rows.push({ text: `فهرست رسیدهای تحویل (${faNumber(st.deliveries.length)})`, heading: true, divider: true });
          for (const d of st.deliveries) {
            const dLbl = d.settlementStatus === 'paid' ? 'تسویه‌شده' : d.settlementStatus === 'partial' ? 'تسویه جزئی' : d.settlementStatus === 'returned' ? 'مرجوع به تأمین‌کننده' : d.settlementStatus === 'cancelled' ? 'لغوشده' : 'تسویه‌نشده';
            rows.push({
              text: canSeePrices
                ? `${d.deliveredAt} · ${SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode} (${dLbl}) · مبلغ ${fmtToman(d.payableTotal, masked)} · مانده ${fmtToman(d.remainingAmount, masked)}`
                : `${d.deliveredAt} · ${SupplierDelivery.DELIVERY_MODE_LABELS[d.mode] || d.mode} (${faNumber(d.linesCount)} خط)`,
            });
          }
          if (canSeePrices && Array.isArray(st.postageEntries) && st.postageEntries.length) {
            rows.push({ text: `هزینه ارسال پستی مرسوله‌ها (${faNumber(st.postageEntries.length)})`, heading: true, divider: true });
            for (const pp of st.postageEntries) {
              const pLbl = pp.settlementStatus === 'paid' ? 'تسویه‌شده' : pp.settlementStatus === 'partial' ? 'تسویه جزئی' : 'تسویه‌نشده';
              rows.push({
                text: `${pp.date} · بارکد ${pp.barcode} (${pLbl}) · مبلغ ${fmtToman(pp.amount, masked)} · مانده ${fmtToman(pp.remainingAmount, masked)}`,
              });
            }
          }
          if (canSeePrices && Array.isArray(st.charges) && st.charges.length) {
            rows.push({ text: `کسرها و جریمه‌های تأمین‌کننده (${faNumber(st.charges.length)})`, heading: true, divider: true });
            for (const c of st.charges) {
              const ordTxt = c.orderCode || c.orderId ? ` · سفارش #${c.orderCode || c.orderId}` : '';
              rows.push({
                text: `${c.date} · ${c.reasonLabel}${ordTxt}${c.status === 'voided' ? ' [باطل]' : ''} · کل ${fmtToman(c.totalCost, masked)} · کسر از تأمین‌کننده ${fmtToman(c.supplierShare, masked)}${c.note ? ` (${c.note})` : ''}`,
              });
            }
          }
          const pdfBytes = await generatePersianPdfBytes({
            title: `صورت‌حساب تأمین‌کننده · ${st.supplierName}`,
            subtitle: 'امپراطور چرم — سیستم جامع مدیریت فروش و حسابداری',
            rows,
            footer: 'این سند به‌صورت خودکار از دفتر کل و رسیدهای تحویل امپراطور چرم صادر شده است.',
          });
          const fname = `${SupplierDispatch.sanitizeFileName(`statement-${st.supplierName}-${toJalaliISO()}`)}.pdf`;
          downloadBlob(fname, pdfBytes, 'application/pdf');
          showToast('صورت‌حساب PDF صادر شد.', 'ok');
        } catch (err) {
          showToast(err.message || 'خطا در تولید PDF', 'bad');
        }
      });
    },
  });
}
