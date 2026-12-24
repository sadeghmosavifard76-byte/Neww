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
  STAGE_ACCESS_LABELS,
  AUTOCLOSE_SCOPE_LABELS,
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
import { resolveServerApiBase } from '../ui/invitePage.js';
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
  const canDispatch = (wfRole === 'packer' || wfRole === 'admin') && wf.stage === 'ready_to_pack';
  const canAccVerify = isAdminOrAcc && wf.stage === 'awaiting_accounting_review';
  const canSellerAct = (isSeller || isAdminOrAcc) &&
    ['with_seller', 'awaiting_seller_reply'].includes(wf.stage);
  const canReleaseHold = (isSeller || isAdminOrAcc) && wf.stage === 'on_hold_deposit';
  const canAccApprove = isAdminOrAcc && wf.stage === 'pending_accounting_approval';
  const canAccReturn = isAdminOrAcc &&
    ['awaiting_accounting_review', 'pending_accounting_approval', 'awaiting_warehouse_recheck', 'shipped_awaiting_close'].includes(wf.stage);
  const canAccClose = isAdminOrAcc && wf.stage !== 'closed';
  const canAfterSales = ['shipped_awaiting_close', 'closed'].includes(wf.stage);
  const totals = serverData?.totals || null;
  const ex = wf.after_sales?.exchange || null;

  // نوار افقی ۴مرحله‌ای تک‌منبعی (ثبت -> انبار -> حسابداری -> ارسال) + نشانگر جداگانه مرحله ۴ (پیگیری پس از فروش)
  const stepIdx = (() => {
    const st = wf.stage;
    if (st === 'on_hold_deposit') return 0;
    if (st === 'awaiting_warehouse' || st === 'awaiting_warehouse_recheck' || st === 'with_seller' || st === 'awaiting_seller_reply') return 1;
    if (st === 'awaiting_accounting_review' || st === 'pending_accounting_approval') return 2;
    if (st === 'ready_to_pack') return 3;
    return 4; // shipped_awaiting_close | closed
  })();
  const stepIcons = {
    0: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    1: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
    2: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="16" y2="10"/><line x1="8" y1="14" x2="12" y2="14"/></svg>',
    3: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  };
  const stepperNodes = [
    { idx: 0, label: 'ثبت سفارش' },
    { idx: 1, label: 'انبار' },
    { idx: 2, label: 'حسابداری' },
    { idx: 3, label: 'ارسال' },
  ];
  const stage4Active = wf.stage === 'shipped_awaiting_close' || wf.stage === 'closed';
  const wfIconBack = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
  const wfIconUser = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5z"/></svg>';
  const wfIconCart = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>';
  const wfIconBag = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';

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
  const dotCls = overdue.overdue ? 'is-bad' : (stage4Active ? '' : 'is-warn');
  const receiptAtts = !isPacker
    ? events.flatMap((ev) => (Array.isArray(ev.attachments) ? ev.attachments : [])).filter((att) => att && att.kind === 'payment_receipt' && att.mime?.startsWith('image/'))
    : [];
  const buyCostNum = Number(ord.buyCost || 0) || 0;
  const postageNum = Number(ord.postageCost ?? wf.freightInfo?.postageCost ?? 0) || 0;
  const platformFeeNum = Number(ord.platformFee || 0) || 0;
  const discountPct = totals && totals.subtotal > 0 && totals.discount > 0
    ? Math.round((totals.discount / totals.subtotal) * 100)
    : 0;
  const platformPct = totals && totals.subtotal > 0 && platformFeeNum > 0
    ? Math.round((platformFeeNum / totals.subtotal) * 100)
    : 0;
  const orderNoteText = String(ord.notes || ord.note || '').trim();
  const isEditingStage = wf.stage === 'with_seller' || wf.stage === 'awaiting_seller_reply';
  const createdTimeLabel = ord.jalaliDate || (ord.createdAt ? formatEventTimeFa(ord.createdAt) : '—');
  const headerTitle = wf.stage === 'awaiting_warehouse' ? 'پرونده سفارش' : 'پرونده سفارش مشتری';

  openDialog({
    title: `${headerTitle} #${formatCodeFa(ord.oc || ord.code)}`,
    hideDefaultHeader: true,
    html: `
      <div class="wf-modal-shell wf-modal">
        <header class="wf-l-header">
          <span class="wf-l-status-pill"><span class="wf-l-status-dot ${dotCls}"></span>${esc(stageMeta.label)}</span>
          <div class="wf-l-header-center">
            <h2 class="wf-v2-header-title">${esc(headerTitle)}</h2>
            <div class="wf-v2-header-sub">شماره سفارش : ${formatCodeFa(ord.oc || ord.code)}</div>
          </div>
          <button type="button" class="wf-l-back-btn" id="wf-hdr-close" aria-label="بستن">${wfIconBack}</button>
        </header>

        <div class="wf-modal-pad">
          <div class="wf-l-summary ${isEditingStage ? 'is-triple' : ''}">
            <div class="wf-l-cust-cell">
              <span class="wf-l-avatar" aria-hidden="true">${wfIconUser}</span>
              <div class="wf-l-cust-meta">
                <span class="wf-l-cust-name">${esc(ord.customerName || 'مشتری')}</span>
                <span class="wf-l-cust-phone">${phoneMasked ? esc(ord.city || '—') : esc(rawPhone)}</span>
              </div>
            </div>
            ${isEditingStage ? `
              <span class="wf-l-divider wf-l-mid-hide" aria-hidden="true"></span>
              <div class="wf-l-total-text wf-l-mid-hide">
                <span class="wf-l-total-lbl">تاریخ ثبت</span>
                <span class="small"><strong>${esc(createdTimeLabel)}</strong></span>
              </div>
            ` : ''}
            <span class="wf-l-divider" aria-hidden="true"></span>
            <div class="wf-l-total-cell">
              <div class="wf-l-total-text">
                ${!isPacker && totals
                  ? `<span class="wf-l-total-lbl">مبلغ کل</span><span class="wf-l-total-val">${formatToman(totals.finalAmount).replace(/\s*تومان$/, '')}</span><span class="wf-l-total-unit">تومان</span>`
                  : `<span class="wf-l-total-lbl">شهر مقصد</span><span class="wf-l-total-val">${esc(ord.city || '—')}</span><span class="wf-l-total-unit">مسئول: ${esc(ord.seller || 'نامشخص')}</span>`}
              </div>
              <span class="wf-l-icon-brown" aria-hidden="true">${wfIconCart}</span>
            </div>
          </div>

          <div class="wf-l-stepper" aria-label="نوار مراحل سفارش">
            ${stepperNodes.map((n) => {
              const cls = stepIdx > n.idx ? 'is-done' : (stepIdx === n.idx ? 'is-active' : '');
              return `<div class="wf-l-step ${cls}">
                <span class="wf-l-step-circle">${stepIcons[n.idx]}${stepIdx > n.idx ? '<span class="wf-l-step-check">✓</span>' : ''}</span>
                <span class="wf-l-step-label">${esc(n.label)}</span>
              </div>`;
            }).join('')}
          </div>

          <div class="wf-stage4-strip ${stage4Active ? 'is-active' : ''}">
            <span><strong>مرحله ۴ (جداگانه):</strong> پیگیری پس از فروش ${wf.stage === 'closed' ? '· بسته‌شده' : (wf.stage === 'shipped_awaiting_close' ? '· فعال' : '· پس از ارسال')}</span>
            <span>${overdue.overdue ? `⏰ تأخیر (${formatDurationHoursFa(overdue.ageHours)})` : `مدت: ${formatDurationHoursFa(overdue.ageHours)}`}</span>
          </div>
          ${(() => {
            const wfLines = deriveOrderLines(ord);
            return `
              <section class="wf-l-section">
                <div class="wf-l-section-head">
                  <span class="wf-l-section-title">🛍️ محصولات سفارش (${faNumber(wfLines.length || 1)})</span>
                  <span class="small">نسخه ${faNumber(wf.wfVersion || 1)}</span>
                </div>
                <div class="wf-l-section-body">
                  ${wfLines.map((ln) => {
                    const cs = [ln.color || '', ln.size ? `سایز ${faNumber(ln.size)}` : ''].filter(Boolean).join(' | ');
                    return `<div class="wf-l-prod-row">
                      <div class="wf-l-prod-top">
                        <div class="wf-l-prod-thumb" aria-hidden="true">${wfIconBag}</div>
                        <div class="wf-l-prod-info">
                          <strong>${esc(ln.name || ord.product || '—')}</strong>
                          <span class="small muted">${esc(cs || '—')}</span>
                          ${ln.supplier ? `<span class="small">تأمین‌کننده: <strong>${esc(ln.supplier)}</strong></span>` : ''}
                          ${ln.note ? `<span class="small muted">یادداشت: ${esc(ln.note)}</span>` : ''}
                        </div>
                        <div class="wf-l-prod-qty-big">
                          <div class="lbl">تعداد</div>
                          <div class="num">${faNumber(ln.qty)}</div>
                          <div class="lbl">عدد</div>
                        </div>
                      </div>
                    </div>`;
                  }).join('')}
                  ${wf.rejectReason ? `<div class="wf-alert-line">⚠️ <strong>علت ارجاع:</strong> ${esc(wf.rejectReason)}</div>` : ''}
                  ${wf.followUpDate ? `<div class="wf-alert-line">📅 <strong>تاریخ پیگیری:</strong> ${esc(wf.followUpDate)}</div>` : ''}
                  ${wf.returnTo ? `<div class="small muted">↩ پس از پاسخ فروشنده، پرونده مستقیم به <strong>${esc(WORKFLOW_STAGES[wf.returnTo]?.label || wf.returnTo)}</strong> برمی‌گردد.</div>` : ''}
                </div>
              </section>
            `;
          })()}

          ${!isPacker && totals ? `
            <section class="wf-l-section">
              <div class="wf-l-section-head">
                <span class="wf-l-section-title">🧮 جزئیات مالی</span>
                ${ord.payMethod ? `<span class="small">${esc(ord.payMethod)}</span>` : ''}
              </div>
              <div class="wf-l-section-body">
                <div class="wf-l-fin-grid">
                  <div class="wf-l-fin-cell">
                    <span class="lbl">قیمت خرید</span>
                    <span class="val">${buyCostNum > 0 ? formatToman(buyCostNum).replace(/\s*تومان$/, '') : '—'}</span>
                    <span class="sub">${buyCostNum > 0 ? 'تومان' : 'ثبت نشده'}</span>
                  </div>
                  <div class="wf-l-fin-cell">
                    <span class="lbl">تخفیف</span>
                    <span class="val">${formatToman(totals.discount).replace(/\s*تومان$/, '')}</span>
                    <span class="sub">${discountPct > 0 ? `(${faNumber(discountPct)}٪) تومان` : 'تومان'}</span>
                  </div>
                  <div class="wf-l-fin-cell">
                    <span class="lbl">قیمت فروش</span>
                    <span class="val">${formatToman(totals.subtotal).replace(/\s*تومان$/, '')}</span>
                    <span class="sub">تومان</span>
                  </div>
                  <div class="wf-l-fin-cell is-final">
                    <span class="lbl">💰 مبلغ نهایی</span>
                    <span class="val">${formatToman(totals.finalAmount).replace(/\s*تومان$/, '')}</span>
                    <span class="sub">تومان</span>
                  </div>
                  <div class="wf-l-fin-cell">
                    <span class="lbl">🚚 هزینه ارسال</span>
                    <span class="val">${formatToman(postageNum).replace(/\s*تومان$/, '')}</span>
                    <span class="sub">تومان</span>
                  </div>
                  ${platformFeeNum > 0 ? `
                    <div class="wf-l-fin-cell">
                      <span class="lbl">سهم پلتفرم</span>
                      <span class="val">${formatToman(platformFeeNum).replace(/\s*تومان$/, '')}</span>
                      <span class="sub">${platformPct > 0 ? `(${faNumber(platformPct)}٪) تومان` : 'تومان'}</span>
                    </div>
                  ` : `
                    <div class="wf-l-fin-cell ${totals.remaining > 0 ? 'is-remaining' : ''}">
                      <span class="lbl">مانده حساب</span>
                      <span class="val">${formatToman(totals.remaining).replace(/\s*تومان$/, '')}</span>
                      <span class="sub">تومان</span>
                    </div>
                  `}
                </div>
              </div>
            </section>

            <section class="wf-l-section">
              <div class="wf-l-section-head">
                <span class="wf-l-section-title">🖼️ تصویر رسید مشتری</span>
                <span class="small">${receiptAtts.length ? `${faNumber(receiptAtts.length)} تصویر` : 'بدون رسید'}</span>
              </div>
              <div class="wf-l-section-body">
                <div class="wf-l-rcpt-split">
                  <div class="wf-l-pay-list">
                    <span class="wf-l-pay-head">💳 پرداختی‌های مشتری</span>
                    <div class="wf-l-pay-row">
                      <span class="method">${esc(ord.payMethod || 'پرداخت ثبت‌شده')}</span>
                      <span class="amt">${formatToman(totals.paid)}</span>
                    </div>
                    ${totals.remaining > 0 ? `
                      <div class="wf-l-pay-row is-due">
                        <span class="method">مانده تسویه‌نشده</span>
                        <span class="amt">${formatToman(totals.remaining)}</span>
                      </div>
                    ` : `
                      <div class="wf-l-pay-row">
                        <span class="method">وضعیت تسویه</span>
                        <span class="wf-l-sat-pill">تسویه کامل</span>
                      </div>
                    `}
                  </div>
                  <div class="wf-l-rcpt-gallery">
                    ${receiptAtts.length
                      ? receiptAtts.slice(0, 2).map((att) => `<div class="wf-l-rcpt-preview"><img data-wf-img="${esc(att.url)}" alt="${esc(att.fileName || 'رسید پرداخت')}" /><span class="small muted">${esc(att.fileName || 'رسید پرداخت')}</span></div>`).join('')
                      : '<div class="wf-l-rcpt-preview"><span class="small muted">تصویر رسیدی ضمیمه نشده است</span></div>'}
                  </div>
                </div>
              </div>
            </section>
          ` : ''}

          ${orderNoteText ? `
            <section class="wf-l-section">
              <div class="wf-l-section-head"><span class="wf-l-section-title">✏️ توضیحات</span></div>
              <div class="wf-l-section-body">
                <div class="wf-l-note-box">${esc(orderNoteText)}</div>
              </div>
            </section>
          ` : ''}

        ${canReleaseHold ? `
          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">⏳ اقدام مورد نیاز شما</span></div>
            <div class="wf-l-section-body">
              <div class="wf-l-prompt-strip"><span class="wf-l-prompt-ico">⏳</span><span>سفارش در وضعیت «کنارگذاشته / منتظر تسویه» است.</span></div>
              <div><button type="button" class="wf-v2-btn-leather" data-wf-act="release_deposit_hold">✓ تسویه شد → ارسال به بررسی انبار</button></div>
            </div>
          </section>
        ` : ''}

        ${canAccVerify ? `
          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">🧾 اقدام مورد نیاز شما — تأیید مالی</span></div>
            <div class="wf-l-section-body">
              <div class="wf-l-prompt-strip"><span class="wf-l-prompt-ico">🧾</span><span>موجودی تأیید شده است؛ رسیدها و مانده را بررسی کنید.</span></div>
              <div class="field">
                <label for="wf-acc-verify-note">توضیح (در صورت برگشت به فروشنده الزامی است)</label>
                <input class="input" id="wf-acc-verify-note" placeholder="مثلاً رسید ناقص است یا مانده تسویه نشده..." />
              </div>
              <div class="toolbar gap-xs wrap">
                <button type="button" class="wf-v2-btn-leather" data-wf-act="accountant_verify_order">✓ تأیید مالی → صف بسته‌بندی</button>
                <button type="button" class="wf-l-btn-cream" data-wf-act="accountant_return">↩ برگشت به فروشنده</button>
              </div>
            </div>
          </section>
        ` : ''}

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
          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">🏭 اقدام مورد نیاز شما — انبار</span></div>
            <div class="wf-l-section-body">
              <div class="wf-l-prompt-strip"><span class="wf-l-prompt-ico">🔍</span><span>موجودی و مشخصات اقلام سفارش را بررسی کنید.</span></div>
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
                <label for="wf-wh-note">توضیحات انباردار</label>
                <textarea class="textarea" id="wf-wh-note" rows="2" placeholder="در صورت کمبود یا مغایرت، توضیح دهید..."></textarea>
              </div>
              <div class="field">
                <label for="wf-wh-photo">عکس محصول (اختیاری — برای فروشنده‌ها نمایش داده می‌شود)</label>
                <input class="input" type="file" id="wf-wh-photo" accept="image/jpeg,image/png,image/webp" multiple />
              </div>
              <div class="toolbar gap-xs wrap">
                ${['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(wf.stage)
                  ? '<button type="button" class="wf-v2-btn-leather" data-wf-act="warehouse_approve">✓ تأیید موجودی → حسابدار</button>'
                  : ''}
                <button type="button" class="wf-l-btn-cream" data-wf-act="warehouse_reject">↩ رد و بازگشت به فروشنده</button>
                <button type="button" class="btn btn-sm btn-gold" data-wf-act="warehouse_note">📝 یادداشت / تأخیر</button>
              </div>
            </div>
          </section>
        ` : ''}

        ${canDispatch ? `
          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">🚚 اطلاعات ارسال و بارنامه</span></div>
            <div class="wf-l-section-body">
              <div class="form-grid-2">
                <div class="field">
                  <label for="wf-dp-carrier">شرکت ارسال</label>
                  <select class="select" id="wf-dp-carrier">${buildCarrierOptionsHtml(ord.carrierId || 'post', customCarriers)}</select>
                </div>
                <div class="field">
                  <label for="wf-dp-barcode">بارکد مرسوله / رهگیری</label>
                  <input class="input ltr mono" id="wf-dp-barcode" value="${esc(ord.barcode || ord.parcel?.barcode || '')}" placeholder="کد رهگیری مرسوله" />
                </div>
                <div class="field">
                  <label for="wf-dp-freight">نام باربری (اختیاری)</label>
                  <input class="input" id="wf-dp-freight" placeholder="مثلاً باربری نمونه" />
                </div>
                <div class="field">
                  <label for="wf-dp-waybill">شماره بارنامه</label>
                  <input class="input ltr mono" id="wf-dp-waybill" placeholder="شماره بارنامه" />
                </div>
                <div class="field">
                  <label for="wf-dp-postage">هزینه ارسال (تومان — خالی = بدون تغییر)</label>
                  <input class="input ltr" id="wf-dp-postage" inputmode="numeric" placeholder="مثلاً 85000" />
                </div>
              </div>
              <div class="form-grid-2">
                <div class="field">
                  <label for="wf-dp-receipt">تصویر رسید بارنامه / تحویل</label>
                  <input class="input" type="file" id="wf-dp-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
                </div>
                <div class="field">
                  <label for="wf-dp-invoice">فاکتور فروش و خرید</label>
                  <input class="input" type="file" id="wf-dp-invoice" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
                </div>
              </div>
              <div class="toolbar justify-end">
                <button type="button" class="wf-v2-btn-leather" data-wf-act="dispatch_ship">📮 ثبت نهایی ارسال</button>
              </div>
            </div>
          </section>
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

        ${canAfterSales ? `
          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">⭐ نظر مشتری و پیگیری پس از فروش</span></div>
            <div class="wf-l-section-body">
              <div class="wf-v2-grid-2">
                <div class="field">
                  <label>امتیاز رضایت مشتری</label>
                  <div class="wf-star-row" id="wf-as-stars">
                    ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="wf-star-btn ${(wf.after_sales?.rating || 0) >= n ? 'is-on' : ''}" data-star="${n}">★</button>`).join('')}
                  </div>
                  <input type="hidden" id="wf-as-rating" value="${esc(wf.after_sales?.rating || 0)}" />
                </div>
                <div class="field">
                  <label for="wf-as-sat">رضایت مشتری</label>
                  <select class="select" id="wf-as-sat">
                    <option value="satisfied" ${wf.after_sales?.satisfaction === 'satisfied' ? 'selected' : ''}>بسیار راضی / راضی</option>
                    <option value="pending" ${wf.after_sales?.satisfaction === 'pending' ? 'selected' : ''}>منتظر پاسخ</option>
                    <option value="issue" ${wf.after_sales?.satisfaction === 'issue' ? 'selected' : ''}>دارای مشکل / نیاز به پیگیری</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="wf-as-note">توضیح پیگیری / نظر مشتری / علت بازگشایی</label>
                <input class="input" id="wf-as-note" value="${esc(wf.after_sales?.note || '')}" placeholder="نظر مشتری یا علت بازگشایی..." />
              </div>
              <div class="toolbar gap-xs wrap">
                <button type="button" class="wf-v2-btn-leather" data-wf-act="after_sales_update">💾 ثبت نتیجه رضایت</button>
                ${wf.stage === 'closed' ? '<button type="button" class="wf-l-btn-cream" data-wf-act="reopen_order">🔓 بازگشایی پرونده</button>' : ''}
              </div>
            </div>
          </section>

          <section class="wf-l-section">
            <div class="wf-l-section-head"><span class="wf-l-section-title">🔄 تعویض / مرجوعی</span></div>
            <div class="wf-l-section-body">
              ${ex ? `
                <div class="wf-v2-line-row">
                  <strong>وضعیت تعویض ۴مرحله‌ای: ${esc(ex.status === 'requested' ? '۱. درخواست ثبت شد' : ex.status === 'warehouse_checked' ? '۲. بررسی انبار شد' : ex.status === 'accounting_approved' ? '۳. تأیید مالی شد' : '۴. ارسال مجدد انجام شد')}</strong>
                  <div class="small muted">${esc(ex.reason || '')} · کالا: ${esc(ex.targetProduct || '')} ${esc(ex.targetColor || '')} ${esc(ex.targetSize || '')} ${ex.barcode ? `· بارکد: ${esc(ex.barcode)}` : ''}</div>
                  <div class="toolbar gap-xs wrap">
                    ${ex.status === 'requested' && (isPacker || wfRole === 'admin') ? '<button type="button" class="wf-v2-btn-leather" data-wf-act="exchange_warehouse_check">✓ تأیید بررسی انبار</button>' : ''}
                    ${ex.status === 'warehouse_checked' && isAdminOrAcc ? '<button type="button" class="wf-v2-btn-leather" data-wf-act="exchange_accounting_approve">✓ تأیید مالی تعویض</button>' : ''}
                    ${ex.status === 'accounting_approved' && (isPacker || wfRole === 'admin') ? '<input class="input ltr" id="wf-ex-barcode" placeholder="بارکد ارسال مجدد" /><button type="button" class="wf-v2-btn-leather" data-wf-act="exchange_reship">📮 ثبت بارکد ارسال مجدد</button>' : ''}
                  </div>
                </div>
              ` : (!isPacker ? `
                <div class="toolbar justify-between small"><span>وضعیت درخواست:</span><span class="wf-l-sat-pill is-pending">ندارد</span></div>
                <details class="wf-l-collapse">
                  <summary class="small"><strong>🔄 ثبت درخواست تعویض جدید</strong></summary>
                  <div class="wf-v2-grid-2 mt-1">
                    <div class="field"><label for="wf-ex-reason">دلیل تعویض</label><input class="input" id="wf-ex-reason" placeholder="مثلاً تعویض سایز" /></div>
                    <div class="field"><label for="wf-ex-size">سایز / رنگ جدید</label><input class="input" id="wf-ex-size" placeholder="مثلاً 43 / مشکی" /></div>
                    <div class="field"><label for="wf-ex-diff">مابه‌التفاوت (تومان — صفر اگر هم‌قیمت)</label><input class="input ltr" id="wf-ex-diff" value="0" /></div>
                  </div>
                  <button type="button" class="wf-l-btn-cream mt-1" data-wf-act="exchange_request">ارسال درخواست تعویض</button>
                </details>
              ` : '<span class="small muted">درخواست تعویضی ثبت نشده است.</span>')}
            </div>
          </section>
        ` : ''}

        <section class="wf-l-section">
          <div class="wf-l-section-head"><span class="wf-l-section-title">📝 افزودن یادداشت به پرونده</span></div>
          <div class="wf-l-section-body">
            <div class="toolbar gap-xs">
              <input class="input flex-1" id="wf-quick-note" placeholder="یادداشت کوتاه..." />
              <button type="button" class="wf-v2-btn-leather" data-wf-act="add_note">ثبت</button>
            </div>
          </div>
        </section>

        <details class="wf-l-section" open>
          <summary class="wf-l-section-head">
            <span class="wf-l-section-title">🕒 تاریخچه اقدامات (${faNumber(events.length)} رویداد)</span>
            <span class="small">▾</span>
          </summary>
          <div class="wf-l-section-body">
            <div class="wf-l-timeline">
              ${events.length ? events.map((ev, idx) => `
                <div class="wf-l-tl-item ${idx === 0 ? 'is-latest' : ''}">
                  <span class="wf-l-tl-dot" aria-hidden="true"></span>
                  <div class="timeline-meta">
                    <span class="small muted">${formatEventTimeFa(ev.at)}</span>
                    <strong class="small">${esc(ev.actor || 'کاربر')} <span class="muted">(${esc(ROLE_LABELS_FA[ev.actorRole] || ev.actorRole || '')})</span></strong>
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
          </div>
        </details>

        <div class="toolbar justify-start">
          <button type="button" class="wf-l-btn-cream" id="wf-foot-back">بازگشت ←</button>
        </div>
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#wf-hdr-close')?.addEventListener('click', close);
      body.querySelector('#wf-foot-back')?.addEventListener('click', close);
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

      body.querySelectorAll('#wf-as-stars .wf-star-btn').forEach((sb) => {
        sb.addEventListener('click', () => {
          const val = Number(sb.dataset.star) || 0;
          const hid = body.querySelector('#wf-as-rating');
          if (hid) hid.value = String(val);
          body.querySelectorAll('#wf-as-stars .wf-star-btn').forEach((x) => {
            x.classList.toggle('is-on', (Number(x.dataset.star) || 0) <= val);
          });
        });
      });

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
              const rawPost = body.querySelector('#wf-dp-postage')?.value?.trim() || '';
              if (rawPost) payload.postageCost = parseAmount(rawPost);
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
            } else if (action === 'accountant_approve' || action === 'accountant_return' || action === 'accountant_close' || action === 'accountant_verify_order') {
              payload.note = body.querySelector('#wf-acc-note')?.value?.trim() || body.querySelector('#wf-acc-verify-note')?.value?.trim() || '';
              if (action !== 'accountant_verify_order') {
                const accHide = Boolean(body.querySelector('#wf-acc-hide-packer')?.checked);
                const accRecIds = await uploadSelectedFiles(body.querySelector('#wf-acc-receipt'), { orderId: ord.id, kind: 'payment_receipt', hideFromPacker: accHide });
                attachmentIds.push(...accRecIds);
              }
            } else if (action === 'after_sales_update' || action === 'reopen_order') {
              payload.satisfaction = body.querySelector('#wf-as-sat')?.value || '';
              payload.rating = Number(body.querySelector('#wf-as-rating')?.value || 0);
              payload.note = body.querySelector('#wf-as-note')?.value?.trim() || '';
            } else if (action === 'exchange_request') {
              payload.reason = body.querySelector('#wf-ex-reason')?.value?.trim() || 'درخواست تعویض';
              payload.exchange = {
                reason: payload.reason,
                targetSize: body.querySelector('#wf-ex-size')?.value?.trim() || '',
                priceDiff: parseAmount(body.querySelector('#wf-ex-diff')?.value || '0'),
              };
            } else if (action === 'exchange_reship') {
              payload.barcode = body.querySelector('#wf-ex-barcode')?.value?.trim() || '';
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
  const isAdmin = resolveClientWorkflowRole(ctx.store.getRoleState?.()) === 'admin';
  showBusy('در حال دریافت تنظیمات...');
  let sla = { ...DEFAULT_SLA_CONFIG };
  let autoClose = { enabled: true, scope: 'current_year', days: 7, sinceDate: '', envEnabled: false };
  let reminders = { appIntervalMinutes: 10, baleIntervalMinutes: 60, quietStartHour: 22, quietEndHour: 8 };
  let stageAccess = {};
  let unassignedStages = [];
  let teamUsers = [];
  try {
    const res = await workflowApi.getSettings();
    if (res.ok && res.data) {
      if (res.data.sla) sla = { ...DEFAULT_SLA_CONFIG, ...res.data.sla };
      if (res.data.autoClose) autoClose = { ...autoClose, ...res.data.autoClose };
      if (res.data.reminders) reminders = { ...reminders, ...res.data.reminders };
      if (res.data.stageAccess) stageAccess = res.data.stageAccess;
      if (Array.isArray(res.data.unassignedStages)) unassignedStages = res.data.unassignedStages;
    }
    if (isAdmin) {
      const tok = sessionStore.getToken();
      const base = resolveServerApiBase(ctx.store);
      const ur = await fetch(`${base}/admin/users`, {
        headers: { 'X-Requested-With': 'EmperorLeatherApp', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
      });
      if (ur.ok) {
        const uJson = await ur.json();
        teamUsers = Array.isArray(uJson?.users) ? uJson.users.filter((u) => u && !u.disabled) : [];
      }
    }
  } catch { /* ignore team load error */ } finally {
    hideBusy();
  }

  const stageKeys = Object.keys(STAGE_ACCESS_LABELS);
  const defaultForRole = (role) => {
    const r = String(role || '').toLowerCase();
    if (r === 'admin') return stageKeys;
    if (r === 'accountant') return ['stage_2_accounting', 'stage_4_after_sales'];
    if (r === 'packer') return ['stage_1_warehouse', 'stage_3_shipping'];
    return ['stage_0_create', 'stage_4_after_sales'];
  };

  openDialog({
    title: '⚙️ تنظیمات گردش‌کار، دسترسی مراحل و بستن خودکار',
    html: `
      <form id="wf-sla-form" class="stack gap-sm">
        ${unassignedStages.length ? `
          <div class="wf-warn-box">⚠️ هشدار: مراحل بدون مسئول: ${unassignedStages.map((k) => esc(STAGE_ACCESS_LABELS[k] || k)).join('، ')}</div>
        ` : ''}

        <div class="wf-v2-card stack gap-xs">
          <strong>⏱ زمان مجاز مراحل (SLA)</strong>
          <div class="form-grid-2">
            ${Object.entries(SLA_LABELS).map(([k, lbl]) => `
              <div class="field">
                <label for="wf-sla-${esc(k)}">${esc(lbl)}</label>
                <input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="720" id="wf-sla-${esc(k)}" value="${esc(sla[k] ?? DEFAULT_SLA_CONFIG[k])}" required />
              </div>
            `).join('')}
          </div>
        </div>

        ${isAdmin ? `
          <div class="wf-v2-card stack gap-xs">
            <strong>⏳ بستن خودکار سفارش‌های ارسال‌کامل</strong>
            <div class="small muted">وضعیت کلید محیطی سرور (<code>WORKFLOW_AUTOCLOSE=1</code>): <strong>${autoClose.envEnabled ? 'روشن' : 'خاموش (پیش‌فرض امن)'}</strong></div>
            <label class="toolbar gap-xs small">
              <input type="checkbox" id="wf-ac-enabled" ${autoClose.enabled ? 'checked' : ''} />
              <span>فعال‌بودن قانون بستن خودکار (در صورت روشن‌شدن کلید سرور)</span>
            </label>
            <div class="form-grid-2">
              <div class="field">
                <label for="wf-ac-scope">محدوده سفارش‌های مشمول</label>
                <select class="select" id="wf-ac-scope">
                  ${Object.entries(AUTOCLOSE_SCOPE_LABELS).map(([k, lbl]) => `<option value="${esc(k)}" ${autoClose.scope === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="wf-ac-days">تعداد روز پس از ارسال</label>
                <input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="90" id="wf-ac-days" value="${esc(autoClose.days)}" />
              </div>
              <div class="field">
                <label for="wf-ac-since">تاریخ شروع (فقط برای حالت «تاریخ دلخواه» — شمسی)</label>
                <input class="input ltr" data-jalali-date id="wf-ac-since" value="${esc(autoClose.sinceDate || '')}" placeholder="مثلاً 1405/01/01" />
              </div>
            </div>
          </div>

          <div class="wf-v2-card stack gap-xs">
            <strong>🔔 یادآوری‌ها و ساعات سکوت</strong>
            <div class="wf-v2-grid-2">
              <div class="field"><label for="wf-rem-app">فاصله یادآوری داخل برنامه (دقیقه)</label><input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="5" data-max="240" id="wf-rem-app" value="${esc(reminders.appIntervalMinutes)}" /></div>
              <div class="field"><label for="wf-rem-bale">فاصله یادآوری بله (دقیقه)</label><input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="10" data-max="720" id="wf-rem-bale" value="${esc(reminders.baleIntervalMinutes)}" /></div>
              <div class="field"><label for="wf-rem-qs">شروع ساعت سکوت (تهران)</label><input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="0" data-max="23" id="wf-rem-qs" value="${esc(reminders.quietStartHour)}" /></div>
              <div class="field"><label for="wf-rem-qe">پایان ساعت سکوت (تهران)</label><input class="input ltr" type="text" inputmode="numeric" data-numeric="int" data-min="0" data-max="23" id="wf-rem-qe" value="${esc(reminders.quietEndHour)}" /></div>
            </div>
          </div>

          <div class="wf-v2-card stack gap-xs">
            <strong>🔐 ماتریس دسترسی مراحل (قابل ویرایش برای مدیر)</strong>
            <p class="small muted">به‌صورت پیش‌فرض هر کارمند به مرحله نقش خودش وصل است و می‌توانید هر خانه را تغییر دهید.</p>
            <div class="wf-access-scroll">
              <table class="wf-access-matrix">
                <thead>
                  <tr>
                    <th>کاربر (نقش)</th>
                    ${stageKeys.map((k) => `<th>${esc((STAGE_ACCESS_LABELS[k] || k).replace(/^مرحله \S+: /, ''))}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${teamUsers.length ? teamUsers.map((u) => {
                    const uid = u.id || u.uid || u.email;
                    const assigned = Array.isArray(stageAccess[uid]) ? stageAccess[uid] : defaultForRole(u.role);
                    const lockedAdmin = String(u.role || '').toLowerCase() === 'admin';
                    return `
                      <tr data-sa-uid="${esc(uid)}">
                        <td>${esc(u.name || u.email)} <span class="small muted">(${esc(ROLE_LABELS_FA[u.role] || u.role)})</span></td>
                        ${stageKeys.map((k) => `
                          <td><input type="checkbox" data-sa-key="${esc(k)}" ${assigned.includes(k) || lockedAdmin ? 'checked' : ''} ${lockedAdmin ? 'disabled' : ''} /></td>
                        `).join('')}
                      </tr>
                    `;
                  }).join('') : '<tr><td colspan="7" class="muted">کاربر فعالی از سرور دریافت نشد.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        ` : ''}

        <div class="toolbar justify-end">
          <button type="submit" class="wf-v2-btn-leather">💾 ذخیره تنظیمات</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#wf-sla-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nextSla = {};
        for (const k of Object.keys(SLA_LABELS)) {
          nextSla[k] = parseAmount(body.querySelector(`#wf-sla-${k}`)?.value) || DEFAULT_SLA_CONFIG[k];
        }
        const payload = { sla: nextSla };
        if (isAdmin) {
          payload.autoClose = {
            enabled: Boolean(body.querySelector('#wf-ac-enabled')?.checked),
            scope: body.querySelector('#wf-ac-scope')?.value || 'current_year',
            days: parseAmount(body.querySelector('#wf-ac-days')?.value) || 7,
            sinceDate: body.querySelector('#wf-ac-since')?.value?.trim() || '',
          };
          const qsRaw = body.querySelector('#wf-rem-qs')?.value;
          const qeRaw = body.querySelector('#wf-rem-qe')?.value;
          payload.reminders = {
            appIntervalMinutes: parseAmount(body.querySelector('#wf-rem-app')?.value) || 10,
            baleIntervalMinutes: parseAmount(body.querySelector('#wf-rem-bale')?.value) || 60,
            quietStartHour: qsRaw !== '' && qsRaw != null ? parseAmount(qsRaw) : 22,
            quietEndHour: qeRaw !== '' && qeRaw != null ? parseAmount(qeRaw) : 8,
          };
          const nextAccess = { ...stageAccess };
          body.querySelectorAll('tr[data-sa-uid]').forEach((row) => {
            const uid = row.dataset.saUid;
            const checked = [];
            row.querySelectorAll('input[data-sa-key]:checked').forEach((ch) => checked.push(ch.dataset.saKey));
            if (uid && !row.querySelector('input[data-sa-key]')?.disabled) {
              nextAccess[uid] = checked;
            }
          });
          payload.stageAccess = nextAccess;
        }
        showBusy('در حال ذخیره...');
        try {
          const res = await workflowApi.saveSettings(payload);
          if (!res.ok) return showToast(res.data?.error || 'ذخیره تنظیمات ناموفق بود.', 'bad');
          showToast('تنظیمات گردش‌کار ذخیره شد ✔', 'ok');
          close();
          onSaved?.(res.data.sla);
        } finally {
          hideBusy();
        }
      });
    },
  });
}
