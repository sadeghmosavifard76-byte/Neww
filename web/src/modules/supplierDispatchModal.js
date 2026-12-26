/**
 * مودال‌های «لیست ارسال به تأمین‌کننده» و «دریافت و کنترل شد» (گام ۸)
 *
 * نکات امنیتی و حریم خصوصی:
 * - قیمت فروش مشتری (`order.amount`) هرگز در هیچ پیش‌نمایش، متن واتساپ، CSV یا PDF وجود ندارد.
 * - اطلاعات مشتری در حالت `detailed` به‌صورت پیش‌فرض خاموش است و فقط برای نقش مجاز نمایش داده می‌شود.
 * - قیمت خرید فقط برای کاربران دارای مجوز `acc.supplier` در دسترس است.
 * - جلوگیری از ارسال تکراری خط کالا در چند لیست، مگر با تأیید صریح و دلیل (ثبت در لاگ ممیزی).
 */

import { esc, cleanText, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { deriveOrderLines } from '../core/orderLines.js';
import { accRepo, SupplierDelivery, SupplierDispatch } from '../core/accountingEngine.js';
import { downloadBlob } from '../services/importExport.js';
import { copyToClipboard } from '../services/messaging.js';
import { generatePersianPdfBytes } from '../services/pdfExportService.js';
import { openDialog, showToast } from '../ui/feedback.js';

/**
 * ساخت و ارسال لیست کالا به تأمین‌کننده (`supplierDispatches`)
 */
export function openSupplierDispatchModal({
  state,
  accData,
  omMap = {},
  suppliers = [],
  defaultSupplierId = '',
  role,
  actor = 'کاربر',
  onDone = null,
} = {}) {
  if (!suppliers.length) {
    showToast('هیچ تأمین‌کننده‌ای ثبت نشده است.', 'warn');
    return;
  }
  const canSeeBuyPrice = hasPermission(role, 'acc.supplier');
  const canViewCustomerPii = hasPermission(role, 'customers.view') || hasPermission(role, 'orders.view') || canSeeBuyPrice;

  const initSupId = suppliers.some((s) => s.id === defaultSupplierId) ? defaultSupplierId : suppliers[0].id;
  const ordersById = new Map((state?.orders || []).map((o) => [o.id, o]));

  const formState = {
    supplierId: initSupId,
    includeAlreadyDispatched: false,
    selectedLineIds: new Set(),
    mode: 'summary', // summary | detailed
    includeCustomerPii: false,
    piiFields: { name: true, city: true, address: false, postalCode: false, phone: false },
    includeBuyPrice: false,
    deliveryMode: 'supplier_ships', // supplier_ships | to_us
    toUsSubMode: 'warehouse_dropoff', // warehouse_dropoff | post_to_us | freight_to_us
    cartonCount: '',
    freightName: '',
    waybillNumber: '',
    overrideReason: '',
    note: '',
    submitting: false,
  };

  const getEligibleLines = () => {
    const raw = SupplierDispatch.collectDispatchEligibleLines(state?.orders || [], accData, omMap, {
      supplierId: formState.supplierId,
      includeAlreadyDispatched: formState.includeAlreadyDispatched,
    });
    const derivedCache = new Map();
    return raw.map((ln) => {
      const ord = ordersById.get(ln.orderId);
      if (!ord) return ln;
      if (!derivedCache.has(ord.id)) {
        const lines = deriveOrderLines(ord, accData?.orderFin?.[ord.id] || null);
        derivedCache.set(ord.id, new Map(lines.map((d) => [d.lineId, d])));
      }
      const dLn = derivedCache.get(ord.id)?.get(ln.lineId);
      if (!dLn) return ln;
      return {
        ...ln,
        color: cleanText(dLn.color ?? ln.color ?? '', 40),
        size: cleanText(String(dLn.size ?? ln.size ?? ''), 24),
      };
    });
  };

  const seedSelection = () => {
    formState.selectedLineIds.clear();
    for (const ln of getEligibleLines()) {
      if (!ln.alreadyDispatched) formState.selectedLineIds.add(ln.lineId);
    }
  };
  seedSelection();

  openDialog({
    title: '📨 ساخت لیست ارسال به تأمین‌کننده',
    bottomSheet: true,
    html: '<div id="sdm-root" class="view-container gap-sm"></div>',
    onMount(body, close) {
      const root = body.querySelector('#sdm-root');

      const buildPreviewData = () => {
        const sup = suppliers.find((s) => s.id === formState.supplierId) || suppliers[0];
        const allLines = getEligibleLines();
        const picked = allLines.filter((l) => formState.selectedLineIds.has(l.lineId));
        const hasDuplicates = picked.some((l) => l.alreadyDispatched);

        const summaryItems = SupplierDispatch.buildDispatchSummaryItems(picked, {
          includeBuyPrice: formState.includeBuyPrice,
          canSeeBuyPrice,
        });
        const detailedRows = SupplierDispatch.buildDispatchDetailedRows(picked, ordersById, {
          includeCustomerPii: formState.includeCustomerPii,
          customerPiiFields: formState.piiFields,
          canViewCustomerPii,
          includeBuyPrice: formState.includeBuyPrice,
          canSeeBuyPrice,
        });
        const shareText = SupplierDispatch.formatDispatchShareText({
          supplierName: sup?.name || 'تأمین‌کننده',
          mode: formState.mode,
          deliveryMode: formState.deliveryMode,
          toUsSubMode: formState.toUsSubMode,
          summaryItems,
          detailedRows,
          includeCustomerPii: formState.includeCustomerPii && canViewCustomerPii,
          includeBuyPrice: formState.includeBuyPrice && canSeeBuyPrice,
          note: formState.note,
        });

        return { sup, allLines, picked, hasDuplicates, summaryItems, detailedRows, shareText };
      };

      const render = () => {
        const { sup, allLines, picked, hasDuplicates, summaryItems, detailedRows, shareText } = buildPreviewData();
        const waUrl = SupplierDispatch.buildDispatchWhatsAppUrl(sup?.phone || '', shareText);

        root.innerHTML = `
          <div class="form-grid-2">
            <div class="field">
              <label for="sdm-sup">تأمین‌کننده</label>
              <select class="select" id="sdm-sup">
                ${suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === formState.supplierId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="sdm-deliv-mode">نحوه ارسال کالا</label>
              <select class="select" id="sdm-deliv-mode">
                <option value="supplier_ships" ${formState.deliveryMode === 'supplier_ships' ? 'selected' : ''}>ارسال مستقیم تأمین‌کننده برای مشتری</option>
                <option value="to_us" ${formState.deliveryMode === 'to_us' ? 'selected' : ''}>ارسال به ما (انبار / فروشگاه)</option>
              </select>
            </div>
          </div>

          ${
            formState.deliveryMode === 'to_us'
              ? `<div class="stack gap-xs">
                   <div class="field">
                     <label for="sdm-tous-sub">روش دریافت در مسیر «ارسال به ما»</label>
                     <select class="select" id="sdm-tous-sub">
                       <option value="warehouse_dropoff" ${formState.toUsSubMode === 'warehouse_dropoff' ? 'selected' : ''}>تحویل حضوری به انبار ما</option>
                       <option value="post_to_us" ${formState.toUsSubMode === 'post_to_us' ? 'selected' : ''}>ارسال پستی به ما</option>
                       <option value="freight_to_us" ${formState.toUsSubMode === 'freight_to_us' ? 'selected' : ''}>باربری کارتنی (ورودی از تأمین‌کننده به ما)</option>
                     </select>
                   </div>
                   ${
                     formState.toUsSubMode === 'freight_to_us'
                       ? `<div class="form-grid-3">
                            <div class="field">
                              <label for="sdm-cartons">تعداد کارتن *</label>
                              <input class="input ltr" id="sdm-cartons" inputmode="numeric" value="${esc(formState.cartonCount)}" placeholder="مثلاً 3" />
                            </div>
                            <div class="field">
                              <label for="sdm-freight-name">نام باربری</label>
                              <input class="input" id="sdm-freight-name" value="${esc(formState.freightName)}" placeholder="مثلاً باربری وطن" />
                            </div>
                            <div class="field">
                              <label for="sdm-waybill">شماره بارنامه</label>
                              <input class="input ltr" id="sdm-waybill" value="${esc(formState.waybillNumber)}" placeholder="در صورت وجود" />
                            </div>
                          </div>
                          <div class="small muted">این محموله فقط به‌عنوان <strong>ورودی از تأمین‌کننده به ما</strong> ثبت می‌شود و در مرسوله‌های مشتری قرار نمی‌گیرد.</div>`
                       : ''
                   }
                 </div>`
              : ''
          }

          <div class="panel stack gap-xs">
            <div class="toolbar justify-between">
              <strong class="small">انتخاب اقلام سفارش تأییدشده (${faNumber(picked.length)} از ${faNumber(allLines.length)} انتخاب‌شده)</strong>
              <label class="checkbox-inline">
                <input type="checkbox" id="sdm-show-dup" ${formState.includeAlreadyDispatched ? 'checked' : ''} />
                <span>نمایش اقلام قبلاً ارسال‌شده</span>
              </label>
            </div>
            <div class="stack gap-xs wiz-scroll-list">
              ${
                allLines.length
                  ? allLines
                      .map(
                        (ln) => `<label class="item-check-row toolbar justify-between small">
                          <span>
                            <input type="checkbox" class="sdm-line-chk" value="${esc(ln.lineId)}" ${formState.selectedLineIds.has(ln.lineId) ? 'checked' : ''} />
                            <strong>#${faOrderCode(ln.orderCode, ln.orderId)}</strong> · ${esc(ln.product)} (${esc(ln.color || '—')} / سایز ${esc(ln.size || '—')}) × ${faNumber(ln.qty)}
                          </span>
                          ${ln.alreadyDispatched ? '<span class="badge badge-warn">قبلاً ارسال شده</span>' : '<span class="badge">جدید</span>'}
                        </label>`
                      )
                      .join('')
                  : '<div class="empty-state">قلم ارسال‌نشده‌ای برای این تأمین‌کننده یافت نشد (اقلام انبار خودمان نمایش داده نمی‌شوند).</div>'
              }
            </div>
            ${
              hasDuplicates
                ? `<div class="field mt-1">
                     <label for="sdm-dup-reason" class="bad-text">⚠️ دلیل ارسال مجدد اقلام تکراری (ثبت در لاگ ممیزی) *</label>
                     <input class="input" id="sdm-dup-reason" value="${esc(formState.overrideReason)}" placeholder="مثلاً پیام قبلی اصلاح شد یا کالا مفقود شده" />
                   </div>`
                : ''
            }
          </div>

          <div class="panel stack gap-xs">
            <div class="form-grid-2">
              <div class="field">
                <label for="sdm-mode">قالب خروجی لیست</label>
                <select class="select" id="sdm-mode">
                  <option value="summary" ${formState.mode === 'summary' ? 'selected' : ''}>خلاصه تجمیعی (فقط محصول/رنگ/سایز/تعداد)</option>
                  <option value="detailed" ${formState.mode === 'detailed' ? 'selected' : ''}>با جزئیات سفارش</option>
                </select>
              </div>
              <div class="field">
                <label for="sdm-note">یادداشت برای تأمین‌کننده</label>
                <input class="input" id="sdm-note" value="${esc(formState.note)}" placeholder="مثلاً لطفاً کد رهگیری ارسال را اعلام کنید" />
              </div>
            </div>

            <div class="toolbar gap-sm">
              ${
                formState.mode === 'detailed' && canViewCustomerPii
                  ? `<label class="checkbox-inline">
                       <input type="checkbox" id="sdm-pii" ${formState.includeCustomerPii ? 'checked' : ''} />
                       <span>افزودن مشخصات مشتری (پیش‌فرض خاموش)</span>
                     </label>`
                  : ''
              }
              ${
                canSeeBuyPrice
                  ? `<label class="checkbox-inline">
                       <input type="checkbox" id="sdm-buy" ${formState.includeBuyPrice ? 'checked' : ''} />
                       <span>درج قیمت خرید واحد</span>
                     </label>`
                  : ''
              }
            </div>

            ${
              formState.mode === 'detailed' && formState.includeCustomerPii && canViewCustomerPii
                ? `<div class="toolbar gap-sm small">
                     <label class="checkbox-inline"><input type="checkbox" class="sdm-pii-f" data-f="name" ${formState.piiFields.name ? 'checked' : ''} /><span>نام</span></label>
                     <label class="checkbox-inline"><input type="checkbox" class="sdm-pii-f" data-f="city" ${formState.piiFields.city ? 'checked' : ''} /><span>شهر</span></label>
                     <label class="checkbox-inline"><input type="checkbox" class="sdm-pii-f" data-f="address" ${formState.piiFields.address ? 'checked' : ''} /><span>آدرس</span></label>
                     <label class="checkbox-inline"><input type="checkbox" class="sdm-pii-f" data-f="postalCode" ${formState.piiFields.postalCode ? 'checked' : ''} /><span>کدپستی</span></label>
                     <label class="checkbox-inline"><input type="checkbox" class="sdm-pii-f" data-f="phone" ${formState.piiFields.phone ? 'checked' : ''} /><span>موبایل</span></label>
                   </div>`
                : ''
            }
          </div>

          <div class="field">
            <label for="sdm-preview">پیش‌نمایش متن لیست ارسال (بدون قیمت فروش مشتری)</label>
            <textarea class="input small" id="sdm-preview" rows="6" readonly>${esc(shareText)}</textarea>
          </div>

          <div class="toolbar justify-between gap-xs">
            <div class="toolbar gap-xs">
              <button type="button" class="btn btn-sm" id="sdm-copy" ${picked.length ? '' : 'disabled'}>📋 کپی متن</button>
              ${
                waUrl
                  ? `<a class="btn btn-sm btn-gold" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer">💬 واتساپ تأمین‌کننده</a>`
                  : ''
              }
              <button type="button" class="btn btn-sm" id="sdm-csv" ${picked.length ? '' : 'disabled'}>⬇️ CSV</button>
              <button type="button" class="btn btn-sm" id="sdm-pdf" ${picked.length ? '' : 'disabled'}>📄 PDF</button>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="sdm-save" ${picked.length ? '' : 'disabled'}>✓ ثبت و ارسال لیست</button>
          </div>
        `;

        bindEvents({ sup, picked, hasDuplicates, summaryItems, detailedRows, shareText });
      };

      const bindEvents = ({ sup, picked, hasDuplicates, summaryItems, detailedRows, shareText }) => {
        root.querySelector('#sdm-sup')?.addEventListener('change', (ev) => {
          formState.supplierId = ev.target.value;
          seedSelection();
          render();
        });
        root.querySelector('#sdm-deliv-mode')?.addEventListener('change', (ev) => {
          formState.deliveryMode = ev.target.value;
          render();
        });
        root.querySelector('#sdm-tous-sub')?.addEventListener('change', (ev) => {
          formState.toUsSubMode = ev.target.value;
          render();
        });
        root.querySelector('#sdm-cartons')?.addEventListener('input', (ev) => {
          formState.cartonCount = ev.target.value;
        });
        root.querySelector('#sdm-freight-name')?.addEventListener('input', (ev) => {
          formState.freightName = ev.target.value;
        });
        root.querySelector('#sdm-waybill')?.addEventListener('input', (ev) => {
          formState.waybillNumber = ev.target.value;
        });
        root.querySelector('#sdm-show-dup')?.addEventListener('change', (ev) => {
          formState.includeAlreadyDispatched = ev.target.checked;
          render();
        });
        root.querySelectorAll('.sdm-line-chk').forEach((chk) => {
          chk.addEventListener('change', () => {
            if (chk.checked) formState.selectedLineIds.add(chk.value);
            else formState.selectedLineIds.delete(chk.value);
            render();
          });
        });
        root.querySelector('#sdm-dup-reason')?.addEventListener('input', (ev) => {
          formState.overrideReason = ev.target.value;
        });
        root.querySelector('#sdm-mode')?.addEventListener('change', (ev) => {
          formState.mode = ev.target.value;
          if (formState.mode !== 'detailed') formState.includeCustomerPii = false;
          render();
        });
        root.querySelector('#sdm-note')?.addEventListener('input', (ev) => {
          formState.note = ev.target.value;
          const { shareText: updated } = buildPreviewData();
          const prevEl = root.querySelector('#sdm-preview');
          if (prevEl) prevEl.value = updated;
        });
        root.querySelector('#sdm-pii')?.addEventListener('change', (ev) => {
          formState.includeCustomerPii = ev.target.checked;
          render();
        });
        root.querySelector('#sdm-buy')?.addEventListener('change', (ev) => {
          formState.includeBuyPrice = ev.target.checked;
          render();
        });
        root.querySelectorAll('.sdm-pii-f').forEach((chk) => {
          chk.addEventListener('change', () => {
            formState.piiFields[chk.dataset.f] = chk.checked;
            render();
          });
        });

        root.querySelector('#sdm-copy')?.addEventListener('click', async () => {
          const ok = await copyToClipboard(shareText);
          showToast(ok ? 'متن لیست ارسال کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
        });

        root.querySelector('#sdm-csv')?.addEventListener('click', () => {
          const csv = SupplierDispatch.buildDispatchCsv({
            mode: formState.mode,
            summaryItems,
            detailedRows,
            includeCustomerPii: formState.includeCustomerPii && canViewCustomerPii,
            includeBuyPrice: formState.includeBuyPrice && canSeeBuyPrice,
          });
          const fname = `${SupplierDispatch.sanitizeFileName(`dispatch-${sup?.name || 'supplier'}-${toJalaliISO()}`)}.csv`;
          downloadBlob(fname, csv, 'text/csv;charset=utf-8');
          showToast('فایل CSV لیست ارسال دانلود شد.', 'ok');
        });

        root.querySelector('#sdm-pdf')?.addEventListener('click', async () => {
          try {
            const pdfRows = shareText
              .split('\n')
              .map((line, i) => ({ text: line, heading: i === 0 }));
            const bytes = await generatePersianPdfBytes({
              title: `لیست ارسال تأمین‌کننده · ${sup?.name || ''}`,
              subtitle: SupplierDispatch.DISPATCH_DELIVERY_MODE_LABELS[formState.deliveryMode] || '',
              rows: pdfRows,
              footer: 'قیمت فروش مشتری در این برگه درج نشده است.',
            });
            const fname = `${SupplierDispatch.sanitizeFileName(`dispatch-${sup?.name || 'supplier'}-${toJalaliISO()}`)}.pdf`;
            downloadBlob(fname, bytes, 'application/pdf');
            showToast('فایل PDF لیست ارسال صادر شد.', 'ok');
          } catch (err) {
            showToast(err.message || 'خطا در تولید PDF', 'bad');
          }
        });

        root.querySelector('#sdm-save')?.addEventListener('click', () => {
          if (formState.submitting) return;
          if (!picked.length) {
            showToast('حداقل یک قلم انتخاب کنید.', 'bad');
            return;
          }
          if (hasDuplicates && !cleanText(formState.overrideReason, 240)) {
            showToast('برای ارسال مجدد اقلام قبلاً ارسال‌شده، دلیل را وارد کنید.', 'bad');
            root.querySelector('#sdm-dup-reason')?.focus();
            return;
          }
          const isInboundFreight = formState.deliveryMode === 'to_us' && formState.toUsSubMode === 'freight_to_us';
          const rawCartons = toLatinDigits(String(formState.cartonCount || '')).trim();
          const parsedCartons = /^\d+$/.test(rawCartons) ? Math.max(0, Number(rawCartons)) : 0;
          if (isInboundFreight && parsedCartons <= 0) {
            showToast('برای باربری کارتنی، تعداد کارتن را وارد کنید.', 'bad');
            root.querySelector('#sdm-cartons')?.focus();
            return;
          }
          formState.submitting = true;
          try {
            const rec = accRepo.saveSupplierDispatch(
              {
                supplierId: formState.supplierId,
                orderIds: Array.from(new Set(picked.map((l) => l.orderId))),
                lineIds: picked.map((l) => l.lineId),
                mode: formState.mode,
                includeCustomerPii: formState.includeCustomerPii && canViewCustomerPii,
                customerPiiFields: formState.piiFields,
                includeBuyPrice: formState.includeBuyPrice && canSeeBuyPrice,
                deliveryMode: formState.deliveryMode,
                toUsSubMode: formState.toUsSubMode,
                direction: formState.deliveryMode === 'to_us' ? 'inbound' : 'outbound',
                ...(isInboundFreight
                  ? {
                      freightMeta: {
                        direction: 'inbound',
                        cartonCount: parsedCartons,
                        freightName: cleanText(formState.freightName || '', 80),
                        waybillNumber: cleanText(formState.waybillNumber || '', 80),
                      },
                    }
                  : {}),
                status: 'sent',
                note: formState.note,
              },
              {
                actor,
                allowDuplicateOverride: hasDuplicates,
                overrideReason: formState.overrideReason,
              }
            );
            showToast('لیست ارسال با موفقیت ثبت و علامت‌گذاری «ارسال شد» گردید.', 'ok');
            close();
            if (typeof onDone === 'function') onDone(rec);
          } catch (err) {
            formState.submitting = false;
            showToast(err.message, 'bad');
          }
        });
      };

      render();
    },
  });
}

/**
 * مودال «📦 دریافت و کنترل شد» برای لیست‌های مسیر `to_us`
 */
export function openDispatchReceiveCheckModal({
  dispatch,
  supplierName = 'تأمین‌کننده',
  state,
  accData,
  omMap = {},
  role,
  actor = 'کاربر',
  onDone = null,
} = {}) {
  if (!dispatch) return;
  const activeDeliveries = (accData?.supplierDeliveries || []).filter((d) => d && !d.deletedAt);
  const canCreateWarehouse =
    hasPermission(role, 'acc.supplier') ||
    hasPermission(role, 'w.pack') ||
    hasPermission(role, 'packing.update');

  // یافتن خطوط باقیمانده این لیست که هنوز تحویل به انبار نشده‌اند
  const pendingToReceive = [];
  const lineIdSet = new Set(dispatch.lineIds || []);
  for (const ord of state?.orders || []) {
    if (!ord || !(dispatch.orderIds || []).includes(ord.id)) continue;
    const fin = accData?.orderFin?.[ord.id] || {};
    const states = SupplierDelivery.computeOrderLinesDeliveryState(ord, fin, activeDeliveries, omMap);
    for (const st of states) {
      if (lineIdSet.has(st.lineId) && (st.pendingQty || 0) > 0) {
        pendingToReceive.push({
          orderId: ord.id,
          lineId: st.lineId,
          name: st.name || ord.product,
          qtyDelivered: st.pendingQty,
          unitBuyPrice: st.unitBuyPrice || 0,
        });
      }
    }
  }

  openDialog({
    title: `📦 دریافت و کنترل کالا · ${supplierName}`,
    bottomSheet: true,
    html: `
      <form id="drc-form" class="view-container gap-sm">
        <div class="panel small">
          <div><strong>لیست ارسال تاریخ ${esc(dispatch.sentAt || '—')}</strong> · ${faNumber((dispatch.lineIds || []).length)} قلم</div>
          <div class="muted">${esc(SupplierDispatch.DISPATCH_TO_US_SUBMODE_LABELS[dispatch.toUsSubMode] || 'ارسال به ما')}</div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="drc-date">تاریخ دریافت در انبار (شمسی)</label>
            <input class="input ltr" id="drc-date" value="${esc(toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="drc-ok">نتیجه کنترل کالا و تعداد</label>
            <select class="select" id="drc-ok">
              <option value="ok">✓ سالم و مطابق تعداد ارسالی</option>
              <option value="mismatch">⚠️ دارای مغایرت تعداد یا کیفیت</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="drc-note">گزارش کنترل / شرح مغایرت</label>
          <input class="input" id="drc-note" placeholder="در صورت وجود مغایرت تعداد یا کیفیت، دقیق شرح دهید" />
        </div>
        ${
          canCreateWarehouse && pendingToReceive.length
            ? `<label class="checkbox-inline">
                 <input type="checkbox" id="drc-create-deliv" checked />
                 <span>ثبت خودکار رسید تحویل به انبار برای ${faNumber(pendingToReceive.length)} قلم باقیمانده</span>
               </label>`
            : ''
        }
        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary">✓ تأیید دریافت و کنترل شد</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      let submitting = false;
      body.querySelector('#drc-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const ok = body.querySelector('#drc-ok')?.value === 'ok';
        const note = cleanText(body.querySelector('#drc-note')?.value || '', 260);
        if (!ok && !note) {
          showToast('در صورت مغایرت تعداد یا کیفیت، شرح مغایرت الزامی است.', 'bad');
          return;
        }
        const createWarehouseDelivery = Boolean(body.querySelector('#drc-create-deliv')?.checked);
        submitting = true;
        try {
          const res = accRepo.receiveAndCheckSupplierDispatch(
            dispatch.id,
            {
              ok,
              qtyMismatch: !ok,
              discrepancyNote: note,
              receivedAt: body.querySelector('#drc-date')?.value || toJalaliISO(),
              createWarehouseDelivery,
              deliveryInput: createWarehouseDelivery
                ? {
                    supplierId: dispatch.supplierId,
                    deliveredAt: body.querySelector('#drc-date')?.value || toJalaliISO(),
                    mode:
                      dispatch.toUsSubMode === 'freight_to_us'
                        ? 'freight'
                        : dispatch.toUsSubMode === 'post_to_us'
                          ? 'post'
                          : 'warehouse',
                    direction: 'inbound',
                    ...(dispatch.freightMeta
                      ? { freightMeta: dispatch.freightMeta, trackingCode: dispatch.freightMeta.waybillNumber || '' }
                      : {}),
                    lines: pendingToReceive,
                    note: `دریافت ورودی از تأمین‌کننده (${dispatch.toUsSubMode === 'freight_to_us' ? 'باربری کارتنی' : dispatch.sentAt || ''})${note ? ` — ${note}` : ''}`,
                  }
                : null,
            },
            { actor }
          );
          showToast(
            res.delivery
              ? 'کالا دریافت و کنترل شد و رسید تحویل انبار نیز صادر گردید.'
              : 'وضعیت لیست به «دریافت و کنترل شد» تغییر یافت.',
            'ok'
          );
          close();
          if (typeof onDone === 'function') onDone(res);
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}
