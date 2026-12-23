/**
 * مودال پرونده مشترک گردش‌کار سفارش + مودال تنظیمات زمان مجاز (SLA)
 * -----------------------------------------------------------------
 * - بارگذاری تنبل (dynamic import) تا حجم شروع برنامه ثابت بماند
 * - رعایت کامل CSP (بدون style= یا اسکریپت درون‌خطی، همه‌ی متن‌ها با esc())
 * - پیوست‌های محرمانه با fetch + Bearer خوانده و هنگام بستن مودال آزاد (revoke) می‌شوند
 */

import { esc, sessionStore } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, parseAmount } from '../core/jalali.js';
import {
  WORKFLOW_STAGES,
  WORKFLOW_REJECT_REASONS,
  DEFAULT_SLA_CONFIG,
  SLA_LABELS,
  ACTION_LABELS,
  ROLE_LABELS_FA,
  ATTACHMENT_KIND_LABELS,
  smsProviderAdapter,
  resolveClientWorkflowRole,
  deriveWorkflowStage,
  formatDurationHoursFa,
  buildCustomerFollowupText,
  buildWhatsappHref,
  buildSmsHref,
  workflowApi,
  fileToBase64,
} from '../core/orderWorkflow.js';
import { copyToClipboard } from '../services/messaging.js';
import { buildCarrierOptionsHtml } from '../ui/carrierUi.js';
import { deriveOrderLines, formatOrderColorSizeSummary } from '../core/orderLines.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';

function formatEventTimeFa(ts) {
  try {
    return new Date(ts || Date.now()).toLocaleString('fa-IR', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return '—';
  }
}

function syncOrderIntoStore(ctx, serverOrder) {
  if (!serverOrder || !serverOrder.id) return;
  ctx.store.update((s) => {
    const idx = s.orders.findIndex((x) => x.id === serverOrder.id);
    if (idx >= 0) {
      s.orders[idx] = { ...s.orders[idx], ...serverOrder };
    }
  }, '', { skipSync: true });
}

export async function loadAuthImageInto(imgEl, url, objectUrlsBag) {
  if (!imgEl || !url) return;
  try {
    const blob = await workflowApi.fetchAttachmentBlob(url);
    const objUrl = URL.createObjectURL(blob);
    objectUrlsBag.push(objUrl);
    imgEl.src = objUrl;
  } catch {
    imgEl.alt = 'عدم دسترسی به تصویر';
  }
}

async function uploadSelectedFiles(inputEl, { orderId, kind, hideFromPacker = false }) {
  const files = Array.from(inputEl?.files || []);
  if (!files.length) return [];
  const uploadedIds = [];
  for (const f of files.slice(0, 5)) {
    const dataBase64 = await fileToBase64(f);
    const res = await workflowApi.uploadAttachment({
      orderId,
      kind,
      fileName: f.name,
      dataBase64,
      hideFromPacker: Boolean(hideFromPacker),
    });
    if (!res.ok || !res.data?.attachment?.id) {
      throw new Error(res.data?.error || `آپلود ${f.name} ناموفق بود.`);
    }
    uploadedIds.push(res.data.attachment.id);
  }
  return uploadedIds;
}

export async function openOrderWorkflowModal(ctx, orderId, { onUpdated } = {}) {
  const roleState = ctx.store.getRoleState();
  const wfRole = resolveClientWorkflowRole(roleState);
  const localOrd = ctx.store.getState().orders.find((o) => o.id === orderId);

  if (!sessionStore.isAuthenticated()) {
    showToast('برای استفاده از گردش‌کار مشترک، ابتدا وارد حساب سرور شوید.', 'warn');
    return;
  }

  showBusy('در حال دریافت پرونده...');
  let serverData = null;
  try {
    const res = await workflowApi.getOrder(orderId);
    if (!res.ok) {
      showToast(res.data?.error || 'دریافت پرونده سفارش ناموفق بود.', 'bad');
      return;
    }
    serverData = res.data;
  } catch {
    showToast('خطا در ارتباط با سرور.', 'bad');
    return;
  } finally {
    hideBusy();
  }

  const ord = serverData?.order || localOrd;
  if (!ord) return;
  const wf = serverData?.workflow || ord.workflow || { stage: deriveWorkflowStage(ord), wfVersion: 1, events: [] };
  const overdue = serverData?.overdue || { overdue: false, ageHours: 0, limitHours: 0 };
  const stageMeta = WORKFLOW_STAGES[wf.stage] || WORKFLOW_STAGES.awaiting_warehouse;
  const isPacker = wfRole === 'packer';
  const isAdminOrAcc = wfRole === 'admin' || wfRole === 'accountant';
  const isSeller = wfRole === 'seller';
  const objectUrls = [];

  const canWarehouseAct = (wfRole === 'packer' || wfRole === 'admin') &&
    ['awaiting_warehouse', 'ready_to_pack', 'awaiting_warehouse_recheck', 'awaiting_seller_reply'].includes(wf.stage);
  const canDispatch = (wfRole === 'packer' || wfRole === 'admin') &&
    ['ready_to_pack', 'awaiting_warehouse_recheck'].includes(wf.stage);
  const canSellerAct = (isSeller || isAdminOrAcc) &&
    ['with_seller', 'awaiting_seller_reply'].includes(wf.stage);
  const canAccApprove = isAdminOrAcc && wf.stage === 'pending_accounting_approval';
  const canAccReturn = isAdminOrAcc &&
    ['pending_accounting_approval', 'awaiting_warehouse_recheck', 'shipped_awaiting_close'].includes(wf.stage);
  const canAccClose = isAdminOrAcc && wf.stage !== 'closed';

  const rawPhone = String(ord.displayPhone || ord.phone || '').trim();
  const phoneMasked = isPacker || !rawPhone || rawPhone === '***';
  const followupText = buildCustomerFollowupText(ord, {
    reason: wf.rejectReason || wf.broadcast?.reason || '',
    note: wf.broadcast?.note || '',
    followUpDate: wf.followUpDate || '',
  });
  const waHref = phoneMasked ? '#' : buildWhatsappHref(rawPhone, followupText);
  const smsHref = phoneMasked ? '#' : buildSmsHref(rawPhone, followupText);
  const customCarriers = ctx.store.getState()?.settings?.carriers || [];
  const broadcastPhotos = Array.isArray(wf.broadcast?.photos) ? wf.broadcast.photos : [];
  const events = Array.isArray(wf.events) ? [...wf.events].reverse() : [];
  const pendingTr = wf.takeoverRequest?.status === 'pending' ? wf.takeoverRequest : null;

  openDialog({
    title: `📋 پرونده سفارش #${formatCodeFa(ord.oc || ord.code)} · ${ord.product || ''}`,
    html: `
      <div class="stack wf-modal">
        <div class="panel pad-sm wf-head-card">
          <div class="toolbar justify-between">
            <div class="toolbar gap-xs">
              <span class="pill pill-${esc(stageMeta.tone)}">${esc(stageMeta.label)}</span>
              ${overdue.overdue ? `<span class="pill pill-bad">⏰ تأخیر (${formatDurationHoursFa(overdue.ageHours)})</span>` : `<span class="pill pill-muted">مدت در مرحله: ${formatDurationHoursFa(overdue.ageHours)}</span>`}
              <span class="pill pill-muted">نسخه ${faNumber(wf.wfVersion || 1)}</span>
            </div>
            <span class="small muted">مسئول: <strong>${esc(ord.seller || 'نامشخص')}</strong></span>
          </div>
          ${(() => {
            const wfLines = deriveOrderLines(ord);
            const wfQty = wfLines.reduce((s, l) => s + Math.max(1, Number(l.qty) || 1), 0);
            return `
              <div class="order-meta mt-1">
                <span><strong>محصول:</strong> ${esc(ord.product || '—')}</span>
                <span><strong>رنگ / سایز:</strong> ${esc(formatOrderColorSizeSummary(ord))}</span>
                <span><strong>تعداد:</strong> ${faNumber(wfQty)}</span>
                <span><strong>مشتری:</strong> ${esc(ord.customerName || '—')}</span>
                <span><strong>شهر:</strong> ${esc(ord.city || '—')}</span>
                ${!isPacker && (ord.amountToman || ord.amount) ? `<span><strong>مبلغ:</strong> ${formatToman(ord.amountToman || ord.amount || 0)}</span>` : ''}
              </div>
              ${wfLines.length > 1
                ? `<div class="stack gap-xs small mt-1">
                     ${wfLines.map((ln) => {
                       const cs = [ln.color || '', ln.size ? `سایز ${faNumber(ln.size)}` : ''].filter(Boolean).join(' / ');
                       return `<div>• ${esc(ln.name)}${cs ? ` <span class="muted">(${esc(cs)})</span>` : ''} × ${faNumber(ln.qty)}</div>`;
                     }).join('')}
                   </div>`
                : ''}
            `;
          })()}
          ${wf.rejectReason ? `<div class="wf-alert-line mt-1">⚠️ <strong>علت ارجاع:</strong> ${esc(wf.rejectReason)}</div>` : ''}
          ${wf.followUpDate ? `<div class="wf-alert-line mt-1">📅 <strong>تاریخ پیگیری:</strong> ${esc(wf.followUpDate)}</div>` : ''}
        </div>

        ${pendingTr && isAdminOrAcc ? `
          <div class="panel pad-sm wf-takeover-box stack gap-xs">
            <strong>🙋 درخواست پیگیری («من پیگیری می‌کنم»)</strong>
            <p class="small">فروشنده <strong>${esc(pendingTr.requestedBy)}</strong> درخواست واگذاری این پرونده را ثبت کرده است.${pendingTr.note ? ` توضیح: «${esc(pendingTr.note)}»` : ''}</p>
            <div class="toolbar gap-xs">
              <button type="button" class="btn btn-sm btn-primary" id="wf-tr-approve">✓ تأیید و واگذاری</button>
              <button type="button" class="btn btn-sm btn-danger" id="wf-tr-reject">✕ رد درخواست</button>
            </div>
          </div>
        ` : ''}

        ${wf.proposedChange ? `
          <div class="panel pad-sm stack gap-xs wf-proposed-box">
            <strong>${wf.proposedChange.cancelRequested ? '🚫 درخواست لغو سفارش' : '🔄 پیشنهاد جایگزینی / تغییر مدل'}</strong>
            ${wf.proposedChange.cancelRequested
              ? `<p class="small">${esc(wf.proposedChange.reason || '')} ${wf.proposedChange.note ? `· ${esc(wf.proposedChange.note)}` : ''}</p>`
              : `<div class="order-meta small">
                   <span><strong>مدل جدید:</strong> ${esc(wf.proposedChange.product || ord.product)}</span>
                   <span><strong>رنگ/سایز:</strong> ${esc(wf.proposedChange.color || '—')} / ${esc(wf.proposedChange.size || '—')}</span>
                   ${!isPacker ? `<span><strong>${wf.proposedChange.diffKind === 'refund' || Number(wf.proposedChange.priceDiff) < 0 ? 'استرداد به مشتری' : wf.proposedChange.diffKind === 'extra' || Number(wf.proposedChange.priceDiff) > 0 ? 'مابه‌التفاوت (دریافت)' : 'اختلاف قیمت'}:</strong> ${formatToman(Math.abs(wf.proposedChange.priceDiff || 0))}</span>` : ''}
                 </div>
                 ${!isPacker && wf.proposedChange.note ? `<p class="small muted">${esc(wf.proposedChange.note)}</p>` : ''}`
            }
          </div>
        ` : ''}

        ${canWarehouseAct ? `
          <div class="panel pad-sm stack gap-sm">
            <strong>🏭 اقدام انبار / مسئول بسته‌بندی</strong>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-wh-reason">دلیل مشکل / موضوع</label>
                <select class="select" id="wf-wh-reason">
                  ${WORKFLOW_REJECT_REASONS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="wf-wh-followup">تاریخ پیگیری (اختیاری - شمسی)</label>
                <input class="input ltr" id="wf-wh-followup" placeholder="مثلاً 1405/10/15" / data-jalali-date>
              </div>
            </div>
            <div class="field">
              <label for="wf-wh-note">توضیح انبار (برای رد یا یادداشت الزامی)</label>
              <textarea class="textarea" id="wf-wh-note" rows="2" placeholder="شرح وضعیت کالا یا زمان ارسال بعدی..."></textarea>
            </div>
            <div class="field">
              <label for="wf-wh-photo">عکس محصول (اختیاری — برای همه فروشنده‌ها نمایش داده می‌شود)</label>
              <input class="input" type="file" id="wf-wh-photo" accept="image/jpeg,image/png,image/webp" multiple />
            </div>
            <div class="toolbar gap-xs wrap">
              ${['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(wf.stage)
                ? '<button type="button" class="btn btn-sm btn-primary" data-wf-act="warehouse_approve">✓ تأیید کالا → صف بسته‌بندی</button>'
                : ''}
              <button type="button" class="btn btn-sm btn-danger" data-wf-act="warehouse_reject">✕ عدم تأیید → نزد فروشنده</button>
              <button type="button" class="btn btn-sm btn-gold" data-wf-act="warehouse_note">📝 یادداشت / تأخیر</button>
            </div>
          </div>
        ` : ''}

        ${canDispatch ? `
          <div class="panel pad-sm stack gap-sm">
            <strong>🚚 ثبت ارسال و بارنامه</strong>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-dp-carrier">شرکت ارسال</label>
                <select class="select" id="wf-dp-carrier">${buildCarrierOptionsHtml(ord.carrierId || 'post', customCarriers)}</select>
              </div>
              <div class="field">
                <label for="wf-dp-barcode">کد رهگیری پستی / تیپاکس</label>
                <input class="input ltr mono" id="wf-dp-barcode" value="${esc(ord.barcode || ord.parcel?.barcode || '')}" placeholder="کد رهگیری مرسوله" />
              </div>
              <div class="field">
                <label for="wf-dp-freight">نام باربری (در صورت ارسال با باربری)</label>
                <input class="input" id="wf-dp-freight" placeholder="مثلاً باربری نمونه" />
              </div>
              <div class="field">
                <label for="wf-dp-waybill">شماره بارنامه</label>
                <input class="input ltr mono" id="wf-dp-waybill" placeholder="شماره بارنامه" />
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-dp-receipt">تصویر رسید بارنامه / تحویل (اختیاری)</label>
                <input class="input" type="file" id="wf-dp-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
              </div>
              <div class="field">
                <label for="wf-dp-invoice">فاکتور فروش و خرید (اختیاری)</label>
                <input class="input" type="file" id="wf-dp-invoice" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
              </div>
            </div>
            <div class="toolbar justify-end">
              <button type="button" class="btn btn-sm btn-primary" data-wf-act="dispatch_ship">📮 ثبت نهایی ارسال</button>
            </div>
          </div>
        ` : ''}

        ${canSellerAct ? `
          <div class="panel pad-sm stack gap-sm">
            <strong>💬 هماهنگی با مشتری و پاسخ فروشنده</strong>
            <div class="toolbar gap-xs wrap">
              <button type="button" class="btn btn-sm" id="wf-copy-msg">📋 کپی متن آماده</button>
              ${!phoneMasked ? `<a class="btn btn-sm btn-primary" href="${waHref}" target="_blank" rel="noopener noreferrer">🟢 ارسال دستی واتساپ</a>` : ''}
              ${!phoneMasked ? `<a class="btn btn-sm" href="${smsHref}">✉️ ارسال دستی پیامک</a>` : ''}
              ${broadcastPhotos.length ? '<button type="button" class="btn btn-sm" id="wf-share-photo">📤 اشتراک‌گذاری عکس محصول</button>' : ''}
              <button type="button" class="btn btn-sm" disabled title="اتصال خودکار پیامک در نسخه آینده فعال می‌شود">⚡ پیامک خودکار (${esc(smsProviderAdapter.providerName)})</button>
            </div>
            <p class="small muted">عکس‌های محصول فقط به‌صورت دستی یا با دکمه اشتراک‌گذاری ارسال می‌شوند و هیچ لینک عمومی ایجاد نمی‌شود.</p>
            <div class="field">
              <label for="wf-sel-note">نتیجه هماهنگی با مشتری</label>
              <textarea class="textarea" id="wf-sel-note" rows="2" placeholder="مثلاً مشتری موافق تأخیر است / مدل جایگزین انتخاب کرد..."></textarea>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-sel-prod">مدل جایگزین (در صورت تغییر)</label>
                <input class="input" id="wf-sel-prod" value="${esc(ord.product || '')}" />
              </div>
              <div class="field">
                <label for="wf-sel-color">رنگ / سایز جایگزین</label>
                <input class="input" id="wf-sel-color" placeholder="مثلاً مشکی / ۴۲" value="${esc([ord.color, ord.size].filter(Boolean).join(' / '))}" />
              </div>
              <div class="field">
                <label for="wf-sel-diff-kind">نوع اختلاف مالی</label>
                <select class="select" id="wf-sel-diff-kind">
                  <option value="none">بدون تغییر مبلغ</option>
                  <option value="extra">مابه‌التفاوت (دریافت از مشتری)</option>
                  <option value="refund">استرداد وجه (پرداخت به مشتری)</option>
                </select>
              </div>
              <div class="field">
                <label for="wf-sel-diff">مبلغ اختلاف (تومان)</label>
                <input class="input ltr" id="wf-sel-diff" value="0" />
              </div>
              <div class="field">
                <label for="wf-sel-receipt">رسید پرداخت مشتری (اختیاری)</label>
                <input class="input" type="file" id="wf-sel-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
              </div>
              <div class="field">
                <label for="wf-sel-invoice">فاکتور اصلاح‌شده (اختیاری)</label>
                <input class="input" type="file" id="wf-sel-invoice" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
                <label class="small toolbar gap-xs mt-1"><input type="checkbox" id="wf-sel-hide-packer" /> <span>مخفی از بسته‌بند (اطلاعات بانکی/نام کارت)</span></label>
              </div>
            </div>
            <div class="toolbar gap-xs wrap">
              <button type="button" class="btn btn-sm btn-primary" data-wf-act="seller_reply">✓ تأیید مشتری → بررسی مجدد انبار</button>
              <button type="button" class="btn btn-sm btn-gold" data-wf-act="seller_propose_change">🔄 ثبت جایگزینی → تأیید حسابدار</button>
              <button type="button" class="btn btn-sm btn-danger" data-wf-act="seller_request_cancel">🚫 درخواست لغو سفارش</button>
            </div>
          </div>
        ` : ''}

        ${isAdminOrAcc ? `
          <div class="panel pad-sm stack gap-sm">
            <strong>🧾 نظارت مدیر / حسابدار</strong>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-acc-note">توضیح حسابدار / مدیر</label>
                <input class="input" id="wf-acc-note" placeholder="دلیل برگشت یا یادداشت نظارت..." />
              </div>
              <div class="field">
                <label for="wf-acc-receipt">رسید استرداد / مدرک حسابدار (اختیاری)</label>
                <input class="input" type="file" id="wf-acc-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
                <label class="small toolbar gap-xs mt-1"><input type="checkbox" id="wf-acc-hide-packer" checked /> <span>مخفی از بسته‌بند</span></label>
              </div>
            </div>
            <div class="toolbar gap-xs wrap">
              ${canAccApprove ? '<button type="button" class="btn btn-sm btn-primary" data-wf-act="accountant_approve">✓ تأیید مالی / تغییر مدل</button>' : ''}
              ${canAccReturn ? '<button type="button" class="btn btn-sm btn-gold" data-wf-act="accountant_return">↩ برگشت به فروشنده</button>' : ''}
              ${canAccClose ? '<button type="button" class="btn btn-sm btn-danger" data-wf-act="accountant_close">🔒 بستن نهایی پرونده</button>' : ''}
            </div>
            <div class="form-grid-2 mt-1">
              <div class="field">
                <label for="wf-reassign-name">تغییر فروشنده مسئول</label>
                <input class="input" id="wf-reassign-name" value="${esc(ord.seller || '')}" placeholder="نام فروشنده جدید" />
              </div>
              <div class="field wf-align-end">
                <button type="button" class="btn btn-sm" data-wf-act="reassign_owner">👤 ثبت فروشنده جدید</button>
              </div>
            </div>
          </div>
        ` : ''}

        <div class="panel pad-sm stack gap-xs">
          <strong>📝 افزودن یادداشت به پرونده</strong>
          <div class="toolbar gap-xs">
            <input class="input flex-1" id="wf-quick-note" placeholder="یادداشت کوتاه..." />
            <button type="button" class="btn btn-sm" data-wf-act="add_note">ثبت</button>
          </div>
        </div>

        <details class="panel pad-sm stack" open>
          <summary><strong>📜 تاریخچه تغییرناپذیر پرونده (${faNumber(events.length)} رویداد)</strong></summary>
          <div class="timeline-list mt-2">
            ${events.length ? events.map((ev) => `
              <div class="timeline-item">
                <div class="timeline-meta">
                  <span>${formatEventTimeFa(ev.at)}</span>
                  <strong>${esc(ev.actor || 'کاربر')} <span class="small muted">(${esc(ROLE_LABELS_FA[ev.actorRole] || ev.actorRole || '')})</span></strong>
                </div>
                <div class="small"><strong>${esc(ACTION_LABELS[ev.action] || ev.action)}</strong></div>
                ${ev.reason ? `<div class="small"><strong>دلیل:</strong> ${esc(ev.reason)}</div>` : ''}
                ${ev.note ? `<div class="small muted">${esc(ev.note)}</div>` : ''}
                ${ev.followUpDate ? `<div class="small">📅 پیگیری: ${esc(ev.followUpDate)}</div>` : ''}
                ${Array.isArray(ev.attachments) && ev.attachments.length ? `
                  <div class="wf-att-grid mt-1">
                    ${ev.attachments.map((att) => {
                      const hideBadge = !isPacker && att.hideFromPacker ? ' <span class="pill pill-warn">🔒 مخفی از بسته‌بند</span>' : '';
                      return att.mime?.startsWith('image/')
                        ? `<figure class="wf-att-thumb"><img data-wf-img="${esc(att.url)}" alt="${esc(att.fileName || 'پیوست')}" /><figcaption class="small muted">${esc(ATTACHMENT_KIND_LABELS[att.kind] || att.kind)}${hideBadge}</figcaption></figure>`
                        : `<button type="button" class="btn btn-sm" data-wf-dl="${esc(att.url)}" data-wf-fn="${esc(att.fileName || 'file.pdf')}">📄 ${esc(ATTACHMENT_KIND_LABELS[att.kind] || 'فایل')} (${esc(att.fileName || '')})${att.hideFromPacker && !isPacker ? ' 🔒' : ''}</button>`;
                    }).join('')}
                  </div>
                ` : ''}
              </div>
            `).join('') : '<p class="small muted">هنوز رویدادی در گردش‌کار جدید ثبت نشده است.</p>'}
          </div>
        </details>
      </div>
    `,
    onMount(body, close) {
      const dlgEl = document.getElementById('app-dialog');
      if (dlgEl) {
        const revokeAll = () => {
          for (const u of objectUrls) {
            try { URL.revokeObjectURL(u); } catch { /* ignore */ }
          }
          objectUrls.length = 0;
        };
        dlgEl.addEventListener('close', revokeAll, { once: true });
      }
      // بارگذاری تصاویر پیوست با هدر Bearer (بدون لینک عمومی)
      body.querySelectorAll('img[data-wf-img]').forEach((img) => {
        loadAuthImageInto(img, img.dataset.wfImg, objectUrls);
      });
      body.querySelectorAll('[data-wf-dl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const blob = await workflowApi.fetchAttachmentBlob(btn.dataset.wfDl);
            const objUrl = URL.createObjectURL(blob);
            objectUrls.push(objUrl);
            const a = document.createElement('a');
            a.href = objUrl;
            a.download = btn.dataset.wfFn || 'attachment';
            a.click();
          } catch (err) {
            showToast(err?.message || 'دانلود فایل ناموفق بود.', 'bad');
          }
        });
      });

      body.querySelector('#wf-copy-msg')?.addEventListener('click', async () => {
        const ok = await copyToClipboard(followupText);
        showToast(ok ? 'متن آماده کپی شد ✔' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      });

      body.querySelector('#wf-share-photo')?.addEventListener('click', async () => {
        const p = broadcastPhotos[0];
        if (!p?.url) return;
        try {
          const blob = await workflowApi.fetchAttachmentBlob(p.url);
          const file = new File([blob], p.fileName || 'product.jpg', { type: blob.type || 'image/jpeg' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: ord.product || 'عکس محصول', text: followupText });
          } else {
            const objUrl = URL.createObjectURL(blob);
            objectUrls.push(objUrl);
            const a = document.createElement('a');
            a.href = objUrl;
            a.download = file.name;
            a.click();
            showToast('عکس روی دستگاه ذخیره شد؛ می‌توانید در واتساپ یا پیام‌رسان ارسال کنید.', 'ok');
          }
        } catch (err) {
          showToast(err?.message || 'اشتراک‌گذاری عکس ممکن نشد.', 'warn');
        }
      });

      const handleTakeoverDecide = async (approve) => {
        showBusy('در حال ثبت تصمیم...');
        try {
          const res = await workflowApi.decideTakeover(ord.id, approve, body.querySelector('#wf-acc-note')?.value || '');
          if (!res.ok) return showToast(res.data?.error || 'ثبت تصمیم ناموفق بود.', 'bad');
          syncOrderIntoStore(ctx, res.data?.order);
          showToast(approve ? 'مسئولیت سفارش واگذار شد ✔' : 'درخواست رد شد.', 'ok');
          close();
          onUpdated?.();
          openOrderWorkflowModal(ctx, ord.id, { onUpdated });
        } finally {
          hideBusy();
        }
      };
      body.querySelector('#wf-tr-approve')?.addEventListener('click', () => handleTakeoverDecide(true));
      body.querySelector('#wf-tr-reject')?.addEventListener('click', () => handleTakeoverDecide(false));

      body.querySelectorAll('[data-wf-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const action = btn.dataset.wfAct;
          btn.disabled = true;
          showBusy('در حال ثبت...');
          try {
            const payload = { action, expectedWfVersion: wf.wfVersion || 1 };
            const attachmentIds = [];

            if (action.startsWith('warehouse_')) {
              payload.reason = body.querySelector('#wf-wh-reason')?.value || '';
              payload.note = body.querySelector('#wf-wh-note')?.value || '';
              payload.followUpDate = body.querySelector('#wf-wh-followup')?.value || '';
              const ids = await uploadSelectedFiles(body.querySelector('#wf-wh-photo'), { orderId: ord.id, kind: 'product_photo' });
              attachmentIds.push(...ids);
            } else if (action === 'dispatch_ship') {
              payload.carrierId = body.querySelector('#wf-dp-carrier')?.value || 'post';
              payload.barcode = body.querySelector('#wf-dp-barcode')?.value?.trim() || '';
              payload.freightName = body.querySelector('#wf-dp-freight')?.value?.trim() || '';
              payload.freightWaybill = body.querySelector('#wf-dp-waybill')?.value?.trim() || '';
              const ids = await uploadSelectedFiles(body.querySelector('#wf-dp-receipt'), { orderId: ord.id, kind: 'freight_receipt' });
              const invIds = await uploadSelectedFiles(body.querySelector('#wf-dp-invoice'), { orderId: ord.id, kind: 'invoice' });
              attachmentIds.push(...ids, ...invIds);
            } else if (action === 'seller_reply' || action === 'seller_propose_change' || action === 'seller_request_cancel') {
              payload.note = body.querySelector('#wf-sel-note')?.value?.trim() || '';
              if (action === 'seller_propose_change') {
                const rawColorSize = String(body.querySelector('#wf-sel-color')?.value || '').trim();
                const [nextColor = '', nextSize = ''] = rawColorSize.split('/').map((x) => x.trim());
                const diffKind = body.querySelector('#wf-sel-diff-kind')?.value || 'none';
                const rawDiff = String(body.querySelector('#wf-sel-diff')?.value || '0').trim();
                const absDiff = parseAmount(rawDiff.replace(/^[-−+]/, ''));
                const explicitSign = rawDiff.startsWith('-') || rawDiff.startsWith('−') ? -1 : 1;
                const priceDiff =
                  diffKind === 'refund'
                    ? -absDiff
                    : diffKind === 'extra'
                      ? absDiff
                      : explicitSign * absDiff;
                payload.proposedChange = {
                  product: body.querySelector('#wf-sel-prod')?.value?.trim() || ord.product,
                  color: nextColor,
                  size: nextSize,
                  diffKind: diffKind === 'none' && absDiff > 0 ? (explicitSign < 0 ? 'refund' : 'extra') : diffKind,
                  priceDiff,
                };
                const hideFromPacker = Boolean(body.querySelector('#wf-sel-hide-packer')?.checked);
                const ids = await uploadSelectedFiles(body.querySelector('#wf-sel-receipt'), { orderId: ord.id, kind: 'payment_receipt', hideFromPacker });
                const invIds = await uploadSelectedFiles(body.querySelector('#wf-sel-invoice'), { orderId: ord.id, kind: 'invoice', hideFromPacker });
                attachmentIds.push(...ids, ...invIds);
              }
            } else if (action === 'accountant_approve' || action === 'accountant_return' || action === 'accountant_close') {
              payload.note = body.querySelector('#wf-acc-note')?.value?.trim() || '';
              const accHide = Boolean(body.querySelector('#wf-acc-hide-packer')?.checked);
              const accRecIds = await uploadSelectedFiles(body.querySelector('#wf-acc-receipt'), { orderId: ord.id, kind: 'payment_receipt', hideFromPacker: accHide });
              attachmentIds.push(...accRecIds);
            } else if (action === 'reassign_owner') {
              payload.seller = body.querySelector('#wf-reassign-name')?.value?.trim() || '';
            } else if (action === 'add_note') {
              payload.note = body.querySelector('#wf-quick-note')?.value?.trim() || '';
            }

            if (attachmentIds.length) payload.attachmentIds = attachmentIds;
            const res = await workflowApi.transition(ord.id, payload);
            if (!res.ok) {
              if (res.status === 409) {
                showToast('این پرونده هم‌زمان ویرایش شده است؛ در حال تازه‌سازی...', 'warn');
                close();
                openOrderWorkflowModal(ctx, ord.id, { onUpdated });
                return;
              }
              showToast(res.data?.error || 'ثبت عملیات ناموفق بود.', 'bad');
              return;
            }
            syncOrderIntoStore(ctx, res.data?.order);
            showToast('عملیات با موفقیت ثبت شد ✔', 'ok');
            close();
            onUpdated?.();
            openOrderWorkflowModal(ctx, ord.id, { onUpdated });
          } catch (err) {
            showToast(err?.message || 'خطا در ثبت عملیات.', 'bad');
          } finally {
            hideBusy();
            btn.disabled = false;
          }
        });
      });
    },
  });
}

export async function openWorkflowSlaSettingsModal(ctx, { onSaved } = {}) {
  showBusy('در حال دریافت تنظیمات...');
  let sla = { ...DEFAULT_SLA_CONFIG };
  try {
    const res = await workflowApi.getSettings();
    if (res.ok && res.data?.sla) sla = { ...DEFAULT_SLA_CONFIG, ...res.data.sla };
  } finally {
    hideBusy();
  }
  openDialog({
    title: '⏱ تنظیمات زمان مجاز مراحل (SLA)',
    html: `
      <form id="wf-sla-form" class="stack gap-sm">
        <p class="small muted">در صورت عبور سفارش از این زمان‌ها، هشدار تأخیر برای مدیر و حسابدار نمایش داده می‌شود.</p>
        <div class="form-grid-2">
          ${Object.entries(SLA_LABELS).map(([k, lbl]) => `
            <div class="field">
              <label for="wf-sla-${esc(k)}">${esc(lbl)}</label>
              <input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="720" id="wf-sla-${esc(k)}" value="${esc(sla[k] ?? DEFAULT_SLA_CONFIG[k])}" required />
            </div>
          `).join('')}
        </div>
        <div class="toolbar justify-end">
          <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره تنظیمات</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#wf-sla-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nextSla = {};
        for (const k of Object.keys(SLA_LABELS)) {
          nextSla[k] = Number(body.querySelector(`#wf-sla-${k}`)?.value) || DEFAULT_SLA_CONFIG[k];
        }
        showBusy('در حال ذخیره...');
        try {
          const res = await workflowApi.saveSettings(nextSla);
          if (!res.ok) return showToast(res.data?.error || 'ذخیره تنظیمات ناموفق بود.', 'bad');
          showToast('زمان‌های مجاز ذخیره شد ✔', 'ok');
          close();
          onSaved?.(res.data.sla);
        } finally {
          hideBusy();
        }
      });
    },
  });
}
