/**
 * صفحه تمام‌صفحه پرونده مشترک گردش‌کار سفارش + مودال تنظیمات زمان مجاز (SLA)
 * -------------------------------------------------------------------------
 * - بارگذاری تنبل (dynamic import) تا حجم شروع برنامه ثابت بماند
 * - هماهنگ با طراحی و متغیرهای تم صفحه ثبت سفارش (.ro-*)
 * - تمام آیکن‌ها SVG درون‌خطی (بدون ایموجی)
 * - رعایت کامل CSP (بدون style= یا اسکریپت درون‌خطی، همه‌ی متن‌ها با esc())
 * - پیوست‌های محرمانه با fetch + Bearer خوانده و هنگام بستن آزاد (revoke) می‌شوند
 */

import { esc, sessionStore, can } from '../core/security.js';
import { PAYMENT_METHODS } from '../core/store.js';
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
  buildCustomerFollowupText,
  buildWhatsappHref,
  buildSmsHref,
  workflowApi,
  fileToBase64,
} from '../core/orderWorkflow.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { fetchProductCovers, fetchProductPhotoBlobUrl } from '../services/productPhotosApi.js';
import { copyToClipboard } from '../services/messaging.js';
import { buildCarrierOptionsHtml } from '../ui/carrierUi.js';
import { deriveOrderLines } from '../core/orderLines.js';
import { openDialog, showToast, showBusy, hideBusy, pushOverlayHistory, clearOverlayHistoryTag } from '../ui/feedback.js';

const ACCOUNTING_STAGES = new Set([
  'awaiting_accounting_review',
  'pending_accounting_approval',
  'awaiting_warehouse_recheck',
  'ready_to_pack',
  'shipped_awaiting_close',
  'closed',
]);

// SVG Icons (no emojis)
const ICON_BACK = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
const ICON_USER = '<svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5z"/></svg>';
const ICON_MESSAGE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 8.7 3.9a8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z"/></svg>';
const ICON_PHONE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.34 1.77.65 2.6a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.48-1.22a2 2 0 0 1 2.11-.45c.83.31 1.7.53 2.6.65A2 2 0 0 1 22 16.92z"/></svg>';
const ICON_PIN = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 1 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
const ICON_CART = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>';
const ICON_BAG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_BAG_LG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_BOX = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>';
const ICON_CALC = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="16" y2="10"/><line x1="8" y1="14" x2="12" y2="14"/></svg>';
const ICON_TRUCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>';
const ICON_STAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const ICON_STAR_FILL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const ICON_CHECK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_CHECK_XS = '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_CLOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const ICON_CHEV = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
const ICON_ALERT = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const ICON_RECEIPT = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1z"/><line x1="8" y1="7" x2="16" y2="7"/><line x1="8" y1="11" x2="16" y2="11"/><line x1="8" y1="15" x2="13" y2="15"/></svg>';
const ICON_LOCK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const ICON_UNLOCK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
const ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
const ICON_FILE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
const ICON_SWAP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
const ICON_RETURN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>';
const ICON_COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_MSG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const ICON_SHARE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
const ICON_SHIELD = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
const ICON_BOLT = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
const ICON_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const ICON_SEND = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';

function normProdKey(raw) {
  return String(raw || '')
    .replace(/\u064a/g, '\u06cc')
    .replace(/\u0643/g, '\u06a9')
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[\u200c\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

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

function renderStepper5(stage) {
  const activeIdx = (() => {
    if (stage === 'on_hold_deposit') return 0;
    if (['awaiting_warehouse', 'awaiting_warehouse_recheck', 'with_seller', 'awaiting_seller_reply'].includes(stage)) return 1;
    if (['awaiting_accounting_review', 'pending_accounting_approval'].includes(stage)) return 2;
    if (stage === 'ready_to_pack') return 3;
    if (stage === 'shipped_awaiting_close') return 4;
    return 5; // closed: all 5 done
  })();

  const nodes = [
    { idx: 0, label: 'ثبت', icon: ICON_CHECK },
    { idx: 1, label: 'انبار', icon: ICON_BOX },
    { idx: 2, label: 'حسابداری', icon: ICON_CALC },
    { idx: 3, label: 'ارسال', icon: ICON_TRUCK },
    { idx: 4, label: 'پیگیری', icon: ICON_STAR },
  ];

  return `
    <nav class="wfd-stepper" aria-label="مراحل سفارش">
      ${nodes.map((n) => {
        const cls = activeIdx > n.idx ? 'is-done' : (activeIdx === n.idx ? 'is-active' : '');
        const check = activeIdx > n.idx ? `<span class="wfd-step-check" aria-hidden="true">${ICON_CHECK_XS}</span>` : '';
        return `
          <div class="wfd-step ${cls}" data-step-idx="${n.idx}">
            <span class="wfd-step-circle" aria-hidden="true">${n.icon}${check}</span>
            <span class="wfd-step-label">${esc(n.label)}</span>
          </div>
        `;
      }).join('')}
    </nav>
  `;
}

let activeDossierCleanup = null;

export async function openOrderWorkflowModal(ctx, orderId, { onUpdated, _replaceExisting = false } = {}) {
  const roleState = ctx.store.getRoleState();
  const wfRole = resolveClientWorkflowRole(roleState);
  const localOrd = ctx.store.getState().orders.find((o) => o.id === orderId);

  if (!sessionStore.isAuthenticated()) {
    showToast('برای استفاده از گردش‌کار مشترک، ابتدا وارد حساب سرور شوید.', 'warn');
    return;
  }

  showBusy('در حال دریافت پرونده...');
  let serverData = null;
  let myStageAccess = [];
  try {
    const [res, settingsRes] = await Promise.all([
      workflowApi.getOrder(orderId),
      wfRole === 'seller' ? workflowApi.getSettings(ctx.store) : Promise.resolve(null),
    ]);
    if (!res.ok) {
      showToast(res.data?.error || 'دریافت پرونده سفارش ناموفق بود.', 'bad');
      return;
    }
    serverData = res.data;
    if (wfRole === 'seller' && settingsRes?.ok && Array.isArray(settingsRes.data?.myStageAccess)) {
      myStageAccess = settingsRes.data.myStageAccess;
    }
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
  const isAdmin = wfRole === 'admin';
  const isAccountant = wfRole === 'accountant';
  const isPacker = wfRole === 'packer';
  const isSeller = wfRole === 'seller';
  const isAdminOrAcc = isAdmin || isAccountant;
  const hasStage = (key) => isAdmin || myStageAccess.includes(key);
  const canUseWarehouseStage = isPacker || isAdmin || (isSeller && hasStage('stage_1_warehouse'));
  const canUseAccountingStage = isAdminOrAcc || (isSeller && hasStage('stage_2_accounting'));
  const canUseShippingStage = isPacker || isAdmin || (isSeller && hasStage('stage_3_shipping'));
  const canUseAfterSalesStage = isAdminOrAcc || (isSeller && hasStage('stage_4_after_sales'));
  const isAccStageOrLater = ACCOUNTING_STAGES.has(wf.stage);
  const canSeeFinancialCard = !isPacker && (isAdmin || isSeller || (isAccountant && isAccStageOrLater));
  const canSeeCostAndProfit = isAdmin || (isAccountant && isAccStageOrLater);
  const canSeeReceipts = !isPacker && (isAdmin || isSeller || (isAccountant && isAccStageOrLater));

  const canWarehouseAct = (
    (isPacker || isAdmin) &&
    ['awaiting_warehouse', 'ready_to_pack', 'awaiting_warehouse_recheck', 'awaiting_seller_reply'].includes(wf.stage)
  ) || (
    isSeller && hasStage('stage_1_warehouse') &&
    ['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(wf.stage)
  );
  const canDispatch = canUseShippingStage && wf.stage === 'ready_to_pack';
  const canAccVerify = canUseAccountingStage && wf.stage === 'awaiting_accounting_review';
  const canAccApprove = isAdminOrAcc && wf.stage === 'pending_accounting_approval';
  const canAccReturn = isAdminOrAcc
    ? ['awaiting_accounting_review', 'pending_accounting_approval', 'awaiting_warehouse_recheck', 'shipped_awaiting_close'].includes(wf.stage)
    : (isSeller && hasStage('stage_2_accounting') && ['awaiting_accounting_review', 'pending_accounting_approval'].includes(wf.stage));
  // بستن نهایی پرونده فقط پس از ارسال (shipped_awaiting_close)
  const canAccClose = isAdminOrAcc && wf.stage === 'shipped_awaiting_close';
  const canSellerAct = (isSeller || isAdminOrAcc) &&
    ['with_seller', 'awaiting_seller_reply'].includes(wf.stage);
  const canReleaseHold = (isSeller || isAdminOrAcc) && wf.stage === 'on_hold_deposit';
  const canAfterSales = canUseAfterSalesStage && ['shipped_awaiting_close', 'closed'].includes(wf.stage);

  const totals = canSeeFinancialCard ? (serverData?.totals || null) : null;
  const ex = wf.after_sales?.exchange || null;
  const wfLines = deriveOrderLines(ord);
  const events = Array.isArray(wf.events) ? [...wf.events].reverse() : [];
  const pendingTr = wf.takeoverRequest?.status === 'pending' ? wf.takeoverRequest : null;
  const customCarriers = ctx.store.getState()?.settings?.carriers || [];
  const broadcastPhotos = Array.isArray(wf.broadcast?.photos) ? wf.broadcast.photos : [];
  const orderNoteText = String(ord.notes || ord.note || '').trim();

  const rawPhone = String(ord.displayPhone || ord.phone || '').trim();
  const phoneMasked = isPacker || !rawPhone || rawPhone === '***';
  const role = roleState;
  const canCustomerProfile = !isPacker && !phoneMasked && can(role, 'customers.view');
  const canSms = !isPacker && !phoneMasked && (can(role, 'o.sms') || can(role, 'orders.message'));
  const customerName = String(ord.customerName || 'مشتری');
  const customerNameHtml = canCustomerProfile
    ? `<button type="button" class="wfd-cust-name-btn" data-wfd-profile>${esc(customerName)}</button>`
    : `<span class="wfd-cust-name-static">${esc(customerName)}</span>`;
  const customerMessageHtml = canSms
    ? `<button type="button" class="wfd-cust-msg-btn" data-wfd-message aria-label="ارسال پیام" title="ارسال پیام">${ICON_MESSAGE}</button>`
    : '';
  const followupText = buildCustomerFollowupText(ord, {
    reason: wf.rejectReason || wf.broadcast?.reason || '',
    note: wf.broadcast?.note || '',
    followUpDate: wf.followUpDate || '',
  });
  const waHref = phoneMasked ? '#' : buildWhatsappHref(rawPhone, followupText);
  const smsHref = phoneMasked ? '#' : buildSmsHref(rawPhone, followupText);

  const receiptAtts = canSeeReceipts
    ? events.flatMap((ev) => (Array.isArray(ev.attachments) ? ev.attachments : []))
      .filter((att) => att && att.kind === 'payment_receipt' && att.mime?.startsWith('image/'))
    : [];

  const buyCostNum = canSeeCostAndProfit ? (Number(ord.buyCost ?? ord.accounting?.buyCost ?? 0) || 0) : 0;
  const profitNum = canSeeCostAndProfit ? Number(ord.profit ?? ord.netProfit ?? ord.grossProfit ?? 0) : 0;
  const hasProfitField = canSeeCostAndProfit && (ord.profit !== undefined || ord.netProfit !== undefined || ord.grossProfit !== undefined);
  const platformFeeNum = canSeeCostAndProfit ? (Number(ord.platformFee || 0) || 0) : 0;
  const postageNum = isAdminOrAcc ? (Number(ord.postageCost ?? wf.freightInfo?.postageCost ?? 0) || 0) : 0;
  const discountPct = totals && totals.subtotal > 0 && totals.discount > 0
    ? Math.round((totals.discount / totals.subtotal) * 100)
    : 0;
  const dotCls = overdue.overdue
    ? 'is-bad'
    : (wf.stage === 'closed' ? 'is-muted' : (wf.stage === 'shipped_awaiting_close' ? '' : 'is-warn'));

  // --- «اقدام من» section (for admin, current stage's action is always on top) ---
  const myActionChunks = [];

  if (pendingTr && isAdminOrAcc) {
    myActionChunks.push(`
      <div class="wfd-strip is-warn">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_USER}</span>
        <span>درخواست واگذاری از <strong>${esc(pendingTr.requestedBy)}</strong>${pendingTr.note ? ` · ${esc(pendingTr.note)}` : ''}</span>
      </div>
      <div class="wfd-btn-row">
        <button type="button" class="wfd-btn-primary wfd-btn-sm" id="wf-tr-approve">${ICON_CHECK} <span>تأیید واگذاری</span></button>
        <button type="button" class="wfd-btn-danger wfd-btn-sm" id="wf-tr-reject">${ICON_X} <span>رد درخواست</span></button>
      </div>
    `);
  }

  if (canReleaseHold) {
    myActionChunks.push(`
      <div class="wfd-strip">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_CLOCK}</span>
        <span>سفارش در وضعیت «منتظر تسویه» است. پس از تکمیل پرداخت، به انبار ارسال کنید.</span>
      </div>
    `);
  }

  if (canWarehouseAct && !canDispatch) {
    myActionChunks.push(`
      <div class="wfd-strip">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_BOX}</span>
        <span>موجودی و مشخصات اقلام سفارش را بررسی کنید.</span>
      </div>
      <div class="wfd-grid-2">
        <div class="field">
          <label for="wf-wh-reason">دلیل مشکل / موضوع</label>
          <select class="select" id="wf-wh-reason">
            ${WORKFLOW_REJECT_REASONS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="wf-wh-followup">تاریخ پیگیری (شمسی)</label>
          <input class="input ltr" id="wf-wh-followup" placeholder="1405/10/15" data-jalali-date />
        </div>
      </div>
      <div class="field">
        <label for="wf-wh-note">توضیحات انباردار</label>
        <textarea class="textarea" id="wf-wh-note" rows="2" placeholder="در صورت کمبود یا مغایرت توضیح دهید..."></textarea>
      </div>
      <div class="field">
        <label for="wf-wh-photo">عکس محصول (اختیاری)</label>
        <input class="input" type="file" id="wf-wh-photo" accept="image/jpeg,image/png,image/webp" multiple />
      </div>
      ${(isPacker || isAdmin) ? `
        <div class="wfd-btn-row">
          <button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="warehouse_note">${ICON_EDIT} <span>یادداشت / تأخیر</span></button>
        </div>
      ` : ''}
    `);
  }

  if (canAccVerify) {
    myActionChunks.push(`
      <div class="wfd-strip">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_RECEIPT}</span>
        <span>موجودی تأیید شده است؛ رسیدها و مانده حساب را بررسی کنید.</span>
      </div>
      <div class="field">
        <label for="wf-acc-verify-note">توضیح (در صورت برگشت الزامی است)</label>
        <input class="input" id="wf-acc-verify-note" placeholder="مثلاً رسید ناقص است یا مانده تسویه نشده..." />
      </div>
    `);
  }

  if (canAccApprove) {
    myActionChunks.push(`
      <div class="wfd-strip">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_SHIELD}</span>
        <span>درخواست تغییر یا لغو منتظر تصمیم مالی است.</span>
      </div>
      ${wf.proposedChange ? `
        <div class="wfd-note-box">
          <strong>${wf.proposedChange.cancelRequested ? 'درخواست لغو سفارش' : 'پیشنهاد جایگزینی / تغییر مدل'}</strong>
          ${wf.proposedChange.cancelRequested
            ? `<div class="small muted">${esc(wf.proposedChange.reason || '')} ${wf.proposedChange.note ? `· ${esc(wf.proposedChange.note)}` : ''}</div>`
            : `<div class="small">${esc(wf.proposedChange.product || ord.product)} · ${esc(wf.proposedChange.color || '—')} / ${esc(wf.proposedChange.size || '—')} · ${formatToman(Math.abs(wf.proposedChange.priceDiff || 0))}</div>`
          }
        </div>
      ` : ''}
      <div class="wfd-grid-2">
        <div class="field">
          <label for="wf-acc-note">توضیح حسابدار / مدیر</label>
          <input class="input" id="wf-acc-note" placeholder="دلیل تأیید یا برگشت..." />
        </div>
        <div class="field">
          <label for="wf-acc-receipt">رسید استرداد / مدرک</label>
          <input class="input" type="file" id="wf-acc-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
        </div>
      </div>
      <label class="wfd-check-row"><input type="checkbox" id="wf-acc-hide-packer" checked /> <span>مخفی از بسته‌بند</span></label>
    `);
  }

  if (canDispatch) {
    myActionChunks.push(`
      <div class="wfd-strip is-ok">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_TRUCK}</span>
        <span>تأیید انبار و مالی انجام شده؛ اطلاعات ارسال و بارنامه را ثبت کنید.</span>
      </div>
      <div class="wfd-grid-2">
        <div class="field">
          <label for="wf-dp-carrier">شرکت ارسال</label>
          <select class="select" id="wf-dp-carrier">${buildCarrierOptionsHtml(ord.carrierId || 'post', customCarriers, { withIcon: false })}</select>
        </div>
        <div class="field">
          <label for="wf-dp-barcode">بارکد / رهگیری</label>
          <input class="input ltr mono" id="wf-dp-barcode" value="${esc(ord.barcode || ord.parcel?.barcode || '')}" placeholder="کد رهگیری" />
        </div>
        <div class="field">
          <label for="wf-dp-freight">نام باربری (اختیاری)</label>
          <input class="input" id="wf-dp-freight" placeholder="باربری نمونه" />
        </div>
        <div class="field">
          <label for="wf-dp-waybill">شماره بارنامه</label>
          <input class="input ltr mono" id="wf-dp-waybill" placeholder="شماره بارنامه" />
        </div>
        ${isAdmin ? `
          <div class="field">
            <label for="wf-dp-postage">هزینه ارسال (تومان)</label>
            <input class="input ltr" id="wf-dp-postage" inputmode="numeric" placeholder="85000" />
          </div>
        ` : ''}
      </div>
      <div class="field">
        <label for="wf-dp-receipt">رسید بارنامه / تحویل</label>
        <input class="input" type="file" id="wf-dp-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
      </div>
      <div class="field">
        <label for="wf-dp-invoice">فاکتور ارسال</label>
        <input class="input" type="file" id="wf-dp-invoice" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
      </div>
    `);
  }

  if (canSellerAct) {
    myActionChunks.push(`
      <div class="wfd-btn-row">
        <button type="button" class="wfd-btn-sec wfd-btn-sm" id="wf-copy-msg">${ICON_COPY} <span>کپی متن</span></button>
        ${!phoneMasked ? `<a class="wfd-btn-primary wfd-btn-sm" href="${waHref}" target="_blank" rel="noopener noreferrer">${ICON_MSG} <span>واتساپ</span></a>` : ''}
        ${!phoneMasked ? `<a class="wfd-btn-sec wfd-btn-sm" href="${smsHref}">${ICON_SEND} <span>پیامک</span></a>` : ''}
        ${broadcastPhotos.length ? `<button type="button" class="wfd-btn-sec wfd-btn-sm" id="wf-share-photo">${ICON_SHARE} <span>عکس</span></button>` : ''}
      </div>
      <div class="field">
        <label for="wf-sel-note">نتیجه هماهنگی با مشتری</label>
        <textarea class="textarea" id="wf-sel-note" rows="2" placeholder="نتیجه صحبت با مشتری..."></textarea>
      </div>
      <details>
        <summary class="small"><strong>${ICON_SWAP} پیشنهاد تغییر مدل یا لغو سفارش</strong></summary>
        <div class="wfd-grid-2">
          <div class="field"><label for="wf-sel-prod">مدل جایگزین</label><input class="input" id="wf-sel-prod" value="${esc(ord.product || '')}" /></div>
          <div class="field"><label for="wf-sel-color">رنگ / سایز</label><input class="input" id="wf-sel-color" value="${esc([ord.color, ord.size].filter(Boolean).join(' / '))}" placeholder="مشکی / ۴۲" /></div>
          <div class="field">
            <label for="wf-sel-diff-kind">اختلاف مالی</label>
            <select class="select" id="wf-sel-diff-kind">
              <option value="none">بدون تغییر</option>
              <option value="extra">مابه‌التفاوت</option>
              <option value="refund">استرداد وجه</option>
            </select>
          </div>
          <div class="field"><label for="wf-sel-diff">مبلغ اختلاف (تومان)</label><input class="input ltr" id="wf-sel-diff" value="0" /></div>
          <div class="field"><label for="wf-sel-receipt">رسید پرداخت</label><input class="input" type="file" id="wf-sel-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple /></div>
          <div class="field"><label for="wf-sel-invoice">فاکتور اصلاح‌شده</label><input class="input" type="file" id="wf-sel-invoice" accept="image/jpeg,image/png,image/webp,application/pdf" multiple /></div>
        </div>
        <label class="wfd-check-row"><input type="checkbox" id="wf-sel-hide-packer" checked /> <span>مخفی از بسته‌بند</span></label>
        <div class="wfd-btn-row">
          <button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="seller_propose_change">${ICON_SWAP} <span>ثبت جایگزینی</span></button>
          <button type="button" class="wfd-btn-danger wfd-btn-sm" data-wf-act="seller_request_cancel">${ICON_X} <span>درخواست لغو</span></button>
        </div>
      </details>
    `);
  }

  if (wf.stage === 'shipped_awaiting_close' && !myActionChunks.length) {
    myActionChunks.push(`
      <div class="wfd-strip is-ok">
        <span class="wfd-strip-ico" aria-hidden="true">${ICON_CHECK}</span>
        <span>سفارش ارسال شده و در انتظار پیگیری پس از فروش${isAdminOrAcc ? ' یا بستن نهایی پرونده' : ''} است.</span>
      </div>
    `);
  }

  const hasMyAction = myActionChunks.length > 0;
  const fallbackStatusHint = (() => {
    if (wf.stage === 'closed') return 'این پرونده بسته شده است.';
    if (isAccountant && !isAccStageOrLater) return 'این پرونده هنوز به مرحله حسابداری نرسیده است.';
    if (isPacker && !canWarehouseAct && !canDispatch) return `در حال انتظار در مرحله «${stageMeta.label}».`;
    if (isSeller && !canSellerAct && !canReleaseHold) return `سفارش در مرحله «${stageMeta.label}» در حال انجام است.`;
    return `اقدام فوری در مرحله «${stageMeta.label}» ثبت نشده است.`;
  })();

  // --- Sticky Bottom Bar primary buttons ---
  const footerBtns = [];
  if (canReleaseHold) {
    footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="release_deposit_hold">${ICON_CHECK} <span>تکمیل تسویه و ارسال به انبار</span></button>`);
  } else if (canDispatch) {
    footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="dispatch_ship">${ICON_SEND} <span>ثبت نهایی ارسال</span></button>`);
  } else if (canWarehouseAct) {
    if (['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(wf.stage)) {
      footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="warehouse_approve">${ICON_CHECK} <span>تأیید موجودی</span></button>`);
    }
    footerBtns.push(`<button type="button" class="wfd-btn-sec" data-wf-act="warehouse_reject">${ICON_RETURN} <span>بازگشت به فروشنده</span></button>`);
  } else if (canAccVerify) {
    footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="accountant_verify_order">${ICON_CHECK} <span>تأیید مالی</span></button>`);
    footerBtns.push(`<button type="button" class="wfd-btn-sec" data-wf-act="accountant_return">${ICON_RETURN} <span>برگشت</span></button>`);
  } else if (canAccApprove) {
    footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="accountant_approve">${ICON_CHECK} <span>تأیید تغییر / لغو</span></button>`);
    footerBtns.push(`<button type="button" class="wfd-btn-sec" data-wf-act="accountant_return">${ICON_RETURN} <span>برگشت</span></button>`);
  } else if (canAccClose) {
    footerBtns.push(`<button type="button" class="wfd-btn-danger" data-wf-act="accountant_close">${ICON_LOCK} <span>بستن نهایی پرونده</span></button>`);
    if (canAccReturn) {
      footerBtns.push(`<button type="button" class="wfd-btn-sec" data-wf-act="accountant_return">${ICON_RETURN} <span>برگشت</span></button>`);
    }
  } else if (canAccReturn) {
    footerBtns.push(`<button type="button" class="wfd-btn-sec" data-wf-act="accountant_return">${ICON_RETURN} <span>برگشت</span></button>`);
  } else if (canSellerAct) {
    footerBtns.push(`<button type="button" class="wfd-btn-primary" data-wf-act="seller_reply">${ICON_CHECK} <span>تأیید مشتری و ارسال</span></button>`);
  }

  // --- Customer Summary right cell (strictly role & stage scoped; NO «مسئول: نامشخص») ---
  const custRightHtml = (!isPacker && totals)
    ? `
      <div class="wfd-cust-stat">
        <span class="wfd-cust-stat-lbl">مبلغ کل</span>
        <span class="wfd-cust-stat-val">${formatToman(totals.finalAmount).replace(/\s*تومان$/, '')}</span>
        <span class="wfd-cust-stat-unit">تومان</span>
      </div>
      <span class="wfd-cust-ico" aria-hidden="true">${ICON_CART}</span>
    `
    : `
      <div class="wfd-cust-stat">
        <span class="wfd-cust-stat-lbl">شهر مقصد</span>
        <span class="wfd-cust-stat-val">${esc(ord.city || '—')}</span>
      </div>
      <span class="wfd-cust-ico" aria-hidden="true">${ICON_PIN}</span>
    `;

  // --- Stage-specific section HTML ---
  const stageSections = [];

  if (isAccountant && !isAccStageOrLater) {
    stageSections.push(`
      <section class="wfd-card">
        <div class="wfd-card-head">
          <span class="wfd-card-title">${ICON_CALC} <span>بخش حسابداری</span></span>
        </div>
        <div class="wfd-card-body">
          <div class="wfd-strip is-neutral">
            <span class="wfd-strip-ico" aria-hidden="true">${ICON_LOCK}</span>
            <span>جزئیات مالی، رسیدها و دکمه‌های تأیید از مرحله حسابداری نمایش داده می‌شوند.</span>
          </div>
        </div>
      </section>
    `);
  }

  if (canSeeFinancialCard && totals) {
    stageSections.push(`
      <details class="wfd-card" open>
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_CALC} <span>جزئیات مالی</span></span>
          <span class="wfd-card-badge">${ord.paymentMethod ? esc(PAYMENT_METHODS[ord.paymentMethod] || ord.paymentMethod) : ''} <span class="wfd-chev">${ICON_CHEV}</span></span>
        </summary>
        <div class="wfd-card-body">
          <div class="wfd-fin-grid">
            <div class="wfd-fin-cell">
              <span class="lbl">قیمت فروش</span>
              <span class="val">${formatToman(totals.subtotal).replace(/\s*تومان$/, '')}</span>
              <span class="sub">تومان</span>
            </div>
            <div class="wfd-fin-cell">
              <span class="lbl">تخفیف</span>
              <span class="val">${formatToman(totals.discount).replace(/\s*تومان$/, '')}</span>
              <span class="sub">${discountPct > 0 ? `${faNumber(discountPct)}٪` : 'تومان'}</span>
            </div>
            <div class="wfd-fin-cell is-final">
              <span class="lbl">مبلغ نهایی</span>
              <span class="val">${formatToman(totals.finalAmount).replace(/\s*تومان$/, '')}</span>
              <span class="sub">تومان</span>
            </div>
            <div class="wfd-fin-cell">
              <span class="lbl">پرداخت‌شده</span>
              <span class="val">${formatToman(totals.paid).replace(/\s*تومان$/, '')}</span>
              <span class="sub">تومان</span>
            </div>
            <div class="wfd-fin-cell ${totals.remaining > 0 ? 'is-due' : ''}">
              <span class="lbl">مانده حساب</span>
              <span class="val">${formatToman(totals.remaining).replace(/\s*تومان$/, '')}</span>
              <span class="sub">${totals.remaining > 0 ? 'تسویه‌نشده' : 'تسویه'}</span>
            </div>
            ${postageNum > 0 ? `
              <div class="wfd-fin-cell">
                <span class="lbl">هزینه ارسال</span>
                <span class="val">${formatToman(postageNum).replace(/\s*تومان$/, '')}</span>
                <span class="sub">تومان</span>
              </div>
            ` : ''}
            ${canSeeCostAndProfit ? `
              <div class="wfd-fin-cell">
                <span class="lbl">قیمت خرید</span>
                <span class="val">${buyCostNum > 0 ? formatToman(buyCostNum).replace(/\s*تومان$/, '') : '—'}</span>
                <span class="sub">${buyCostNum > 0 ? 'تومان' : 'ثبت نشده'}</span>
              </div>
              ${hasProfitField ? `
                <div class="wfd-fin-cell">
                  <span class="lbl">سود</span>
                  <span class="val">${formatToman(profitNum).replace(/\s*تومان$/, '')}</span>
                  <span class="sub">تومان</span>
                </div>
              ` : ''}
              ${platformFeeNum > 0 ? `
                <div class="wfd-fin-cell">
                  <span class="lbl">سهم پلتفرم</span>
                  <span class="val">${formatToman(platformFeeNum).replace(/\s*تومان$/, '')}</span>
                  <span class="sub">تومان</span>
                </div>
              ` : ''}
            ` : ''}
          </div>
          ${canSeeReceipts ? `
            <div class="wfd-pay-row ${totals.remaining > 0 ? 'is-due' : ''}">
              <span class="method">وضعیت تسویه</span>
              <span class="${totals.remaining > 0 ? 'wfd-pill is-bad' : 'wfd-pill'}">${totals.remaining > 0 ? formatToman(totals.remaining) : 'تسویه کامل'}</span>
            </div>
            ${receiptAtts.length ? `
              <div class="wfd-rcpt-grid">
                ${receiptAtts.slice(0, 4).map((att) => `
                  <div class="wfd-rcpt-card">
                    <img data-wf-img="${esc(att.url)}" alt="${esc(att.fileName || 'رسید پرداخت')}" />
                    <span class="small muted">${esc(att.fileName || 'رسید')}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          ` : ''}
        </div>
      </details>
    `);
  }

  if (wf.freightInfo && (wf.freightInfo.barcode || wf.freightInfo.freightWaybill || wf.freightInfo.freightName)) {
    stageSections.push(`
      <details class="wfd-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_TRUCK} <span>اطلاعات ارسال</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          ${wf.freightInfo.barcode ? `<div class="wfd-pay-row"><span class="method">کد رهگیری</span><span class="amt ltr mono">${esc(wf.freightInfo.barcode)}</span></div>` : ''}
          ${wf.freightInfo.freightName ? `<div class="wfd-pay-row"><span class="method">باربری</span><span class="amt">${esc(wf.freightInfo.freightName)}</span></div>` : ''}
          ${wf.freightInfo.freightWaybill ? `<div class="wfd-pay-row"><span class="method">شماره بارنامه</span><span class="amt ltr mono">${esc(wf.freightInfo.freightWaybill)}</span></div>` : ''}
        </div>
      </details>
    `);
  }

  if (orderNoteText) {
    stageSections.push(`
      <details class="wfd-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_EDIT} <span>توضیحات سفارش</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          <div class="wfd-note-box">${esc(orderNoteText)}</div>
        </div>
      </details>
    `);
  }

  if (canAfterSales) {
    stageSections.push(`
      <details class="wfd-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_STAR} <span>پیگیری پس از فروش و تعویض</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          <div class="wfd-grid-2">
            <div class="field">
              <label>امتیاز رضایت</label>
              <div class="wfd-star-row" id="wf-as-stars">
                ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="wfd-star-btn ${(wf.after_sales?.rating || 0) >= n ? 'is-on' : ''}" data-star="${n}" aria-label="امتیاز ${faNumber(n)}">${(wf.after_sales?.rating || 0) >= n ? ICON_STAR_FILL : ICON_STAR}</button>`).join('')}
              </div>
              <input type="hidden" id="wf-as-rating" value="${esc(wf.after_sales?.rating || 0)}" />
            </div>
            <div class="field">
              <label for="wf-as-sat">وضعیت رضایت</label>
              <select class="select" id="wf-as-sat">
                <option value="satisfied" ${wf.after_sales?.satisfaction === 'satisfied' ? 'selected' : ''}>راضی</option>
                <option value="pending" ${wf.after_sales?.satisfaction === 'pending' ? 'selected' : ''}>منتظر پاسخ</option>
                <option value="issue" ${wf.after_sales?.satisfaction === 'issue' ? 'selected' : ''}>نیاز به پیگیری</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="wf-as-note">توضیح پیگیری / علت بازگشایی</label>
            <input class="input" id="wf-as-note" value="${esc(wf.after_sales?.note || '')}" placeholder="نظر مشتری..." />
          </div>
          <div class="wfd-btn-row">
            <button type="button" class="wfd-btn-primary wfd-btn-sm" data-wf-act="after_sales_update">${ICON_CHECK} <span>ثبت رضایت</span></button>
            ${wf.stage === 'closed' ? `<button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="reopen_order">${ICON_UNLOCK} <span>بازگشایی</span></button>` : ''}
          </div>
          ${ex ? `
            <div class="wfd-note-box">
              <strong>وضعیت تعویض: ${esc(ex.status === 'requested' ? 'درخواست ثبت شد' : ex.status === 'warehouse_checked' ? 'بررسی انبار شد' : ex.status === 'accounting_approved' ? 'تأیید مالی شد' : 'ارسال مجدد انجام شد')}</strong>
              <div class="small muted">${esc(ex.reason || '')} ${ex.targetSize ? `· ${esc(ex.targetSize)}` : ''} ${ex.barcode ? `· بارکد: ${esc(ex.barcode)}` : ''}</div>
              <div class="wfd-btn-row">
                ${ex.status === 'requested' && canUseWarehouseStage ? `<button type="button" class="wfd-btn-primary wfd-btn-sm" data-wf-act="exchange_warehouse_check">${ICON_CHECK} <span>بررسی انبار</span></button>` : ''}
                ${ex.status === 'warehouse_checked' && canUseAccountingStage ? `<button type="button" class="wfd-btn-primary wfd-btn-sm" data-wf-act="exchange_accounting_approve">${ICON_CHECK} <span>تأیید مالی تعویض</span></button>` : ''}
                ${ex.status === 'accounting_approved' && canUseShippingStage ? `<input class="input ltr" id="wf-ex-barcode" placeholder="بارکد ارسال مجدد" /><button type="button" class="wfd-btn-primary wfd-btn-sm" data-wf-act="exchange_reship">${ICON_SEND} <span>ثبت ارسال مجدد</span></button>` : ''}
              </div>
            </div>
          ` : (!isPacker ? `
            <details>
              <summary class="small"><strong>${ICON_SWAP} ثبت درخواست تعویض</strong></summary>
              <div class="wfd-grid-2">
                <div class="field"><label for="wf-ex-reason">دلیل</label><input class="input" id="wf-ex-reason" placeholder="تعویض سایز" /></div>
                <div class="field"><label for="wf-ex-size">سایز / رنگ جدید</label><input class="input" id="wf-ex-size" placeholder="43 / مشکی" /></div>
                <div class="field"><label for="wf-ex-diff">مابه‌التفاوت</label><input class="input ltr" id="wf-ex-diff" value="0" /></div>
              </div>
              <button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="exchange_request">${ICON_SWAP} <span>ارسال درخواست تعویض</span></button>
            </details>
          ` : '')}
        </div>
      </details>
    `);
  }

  if (isAdmin || (isAccountant && isAccStageOrLater)) {
    stageSections.push(`
      <details class="wfd-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_SHIELD} <span>مدیریت و انتقال مسئولیت</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          <div class="wfd-grid-2">
            <div class="field">
              <label for="wf-reassign-name">فروشنده مسئول</label>
              <input class="input" id="wf-reassign-name" value="${esc(ord.seller || '')}" placeholder="نام فروشنده جدید" />
            </div>
            <div class="field">
              <label>&nbsp;</label>
              <button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="reassign_owner">${ICON_USER} <span>تغییر فروشنده</span></button>
            </div>
          </div>
          ${!canAccApprove ? `
            <div class="field">
              <label for="wf-acc-note">یادداشت نظارت</label>
              <input class="input" id="wf-acc-note" placeholder="یادداشت حسابدار / مدیر..." />
            </div>
          ` : ''}
        </div>
      </details>
    `);
  }

  // Tear down previous full-screen dossier if refreshing after transition
  if (typeof activeDossierCleanup === 'function') {
    activeDossierCleanup({ keepHistory: _replaceExisting });
    activeDossierCleanup = null;
  }

  const objectUrls = [];
  const productCoverUrls = new Map();

  const overlay = document.createElement('div');
  overlay.id = 'wf-dossier-page';
  overlay.className = 'wf-v2-overlay wfd-page';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `پرونده سفارش ${formatCodeFa(ord.oc || ord.code)}`);

  overlay.innerHTML = `
    <header class="wfd-header">
      <div class="wfd-header-status">
        <span class="wfd-status-pill" title="${esc(stageMeta.label)}"><span class="wfd-status-dot ${dotCls}"></span><span class="wfd-status-txt">${esc(wf.stage === 'shipped_awaiting_close' ? 'ارسال‌شده' : stageMeta.label)}</span></span>
      </div>
      <div class="wfd-header-center">
        <h2 class="wfd-header-title">پرونده سفارش</h2>
        <div class="wfd-header-sub">شماره ${formatCodeFa(ord.oc || ord.code)}</div>
      </div>
      <button type="button" class="wfd-back-btn" id="wf-hdr-close" aria-label="بازگشت">${ICON_BACK}</button>
    </header>

    <main class="wfd-body">
      <section class="wfd-cust-card" aria-label="اطلاعات مشتری">
        <div class="wfd-cust-col">
          <span class="wfd-cust-avatar" aria-hidden="true">${ICON_USER}</span>
          <div class="wfd-cust-meta">
            <div class="wfd-cust-name-row">${customerNameHtml}${customerMessageHtml}</div>
            <span class="wfd-cust-sub ${phoneMasked ? '' : 'is-ltr'}">${phoneMasked ? `${ICON_PIN} <span>${esc(ord.city || '—')}</span>` : `${ICON_PHONE} <span>${esc(rawPhone)}</span>`}</span>
          </div>
        </div>
        <span class="wfd-cust-div" aria-hidden="true"></span>
        <div class="wfd-cust-right">
          ${custRightHtml}
        </div>
      </section>

      ${renderStepper5(wf.stage)}

      <section class="wfd-card is-action" id="wfd-my-action">
        <div class="wfd-card-head">
          <span class="wfd-card-title">${ICON_BOLT} <span>اقدام من</span></span>
          <span class="wfd-card-badge">${esc(ROLE_LABELS_FA[wfRole] || '')}</span>
        </div>
        <div class="wfd-card-body">
          ${hasMyAction ? myActionChunks.join('') : `<div class="wfd-strip is-neutral"><span class="wfd-strip-ico" aria-hidden="true">${ICON_CHECK}</span><span>${esc(fallbackStatusHint)}</span></div>`}
        </div>
      </section>

      <details class="wfd-card" open id="wfd-products-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_BAG} <span>محصولات سفارش (${faNumber(wfLines.length || 1)})</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          ${wfLines.map((ln, idx) => {
            const cs = [ln.color || '', ln.size ? `سایز ${faNumber(ln.size)}` : ''].filter(Boolean).join(' · ');
            const sup = ln.supplier ? `تأمین‌کننده: ${ln.supplier}` : '';
            const metaLine = [cs, sup].filter(Boolean).join(' | ');
            return `
              <div class="wfd-prod-row">
                <div class="wfd-prod-thumb" data-wfd-thumb="${idx}" data-wfd-name="${esc(ln.name || ord.product || '')}" aria-hidden="true">${ICON_BAG_LG}</div>
                <div class="wfd-prod-info">
                  <span class="wfd-prod-name">${esc(ln.name || ord.product || '—')}</span>
                  ${metaLine ? `<span class="wfd-prod-meta">${esc(metaLine)}</span>` : ''}
                  ${ln.note ? `<span class="wfd-prod-meta">${esc(ln.note)}</span>` : ''}
                </div>
                <div class="wfd-prod-qty">
                  <div class="num">${faNumber(ln.qty || 1)}</div>
                  <div class="lbl">عدد</div>
                </div>
              </div>
            `;
          }).join('')}
          ${wf.rejectReason ? `<div class="wfd-strip is-bad">${ICON_ALERT} <span><strong>علت ارجاع:</strong> ${esc(wf.rejectReason)}</span></div>` : ''}
          ${wf.followUpDate ? `<div class="wfd-strip is-warn">${ICON_CLOCK} <span><strong>تاریخ پیگیری:</strong> ${esc(wf.followUpDate)}</span></div>` : ''}
        </div>
      </details>

      ${stageSections.join('')}

      <details class="wfd-card" id="wfd-history-card">
        <summary class="wfd-card-head">
          <span class="wfd-card-title">${ICON_CLOCK} <span>تاریخچه (${faNumber(events.length)})</span></span>
          <span class="wfd-chev">${ICON_CHEV}</span>
        </summary>
        <div class="wfd-card-body">
          <div class="wfd-btn-row">
            <input class="input" id="wf-quick-note" placeholder="افزودن یادداشت کوتاه..." />
            <button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-act="add_note">${ICON_EDIT} <span>ثبت</span></button>
          </div>
          <div class="wfd-timeline">
            ${events.length ? events.map((ev, idx) => `
              <div class="wfd-tl-item ${idx === 0 ? 'is-latest' : ''}">
                <span class="wfd-tl-dot" aria-hidden="true"></span>
                <div class="wfd-tl-meta">
                  <strong>${esc(ev.actor || 'کاربر')} · ${esc(ROLE_LABELS_FA[ev.actorRole] || ev.actorRole || '')}</strong>
                  <span>${formatEventTimeFa(ev.at)}</span>
                </div>
                <div><strong>${esc(ACTION_LABELS[ev.action] || ev.action)}</strong></div>
                ${ev.reason ? `<div class="small">دلیل: ${esc(ev.reason)}</div>` : ''}
                ${ev.note ? `<div class="small muted">${esc(ev.note)}</div>` : ''}
                ${ev.followUpDate ? `<div class="small">پیگیری: ${esc(ev.followUpDate)}</div>` : ''}
                ${Array.isArray(ev.attachments) && ev.attachments.length ? `
                  <div class="wfd-rcpt-grid">
                    ${ev.attachments.map((att) => {
                      const hideBadge = !isPacker && att.hideFromPacker ? ' <span class="wfd-pill is-warn">مخفی از بسته‌بند</span>' : '';
                      return att.mime?.startsWith('image/')
                        ? `<figure class="wfd-rcpt-card"><img data-wf-img="${esc(att.url)}" alt="${esc(att.fileName || 'پیوست')}" /><figcaption class="small muted">${esc(ATTACHMENT_KIND_LABELS[att.kind] || att.kind)}${hideBadge}</figcaption></figure>`
                        : `<button type="button" class="wfd-btn-sec wfd-btn-sm" data-wf-dl="${esc(att.url)}" data-wf-fn="${esc(att.fileName || 'file.pdf')}">${ICON_FILE} <span>${esc(ATTACHMENT_KIND_LABELS[att.kind] || 'فایل')}</span></button>`;
                    }).join('')}
                  </div>
                ` : ''}
              </div>
            `).join('') : '<p class="small muted">هنوز رویدادی ثبت نشده است.</p>'}
          </div>
        </div>
      </details>
    </main>

    <footer class="wfd-footer">
      <div class="wfd-footer-inner">
        ${footerBtns.length ? footerBtns.join('') : `<span class="wfd-footer-hint">${esc(stageMeta.label)}</span>`}
      </div>
    </footer>
  `;

  document.body.appendChild(overlay);
  if (!_replaceExisting) {
    pushOverlayHistory('workflow-dossier');
  }

  let closed = false;
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  const onPopState = () => {
    // A nested dialog/profile has just consumed Back; keep this dossier open.
    if (window.history?.state?.__empOverlay === 'workflow-dossier') return;
    close({ fromPopState: true });
  };

  const cleanup = ({ fromPopState = false, keepHistory = false } = {}) => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('popstate', onPopState);
    for (const u of objectUrls) {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    }
    objectUrls.length = 0;
    for (const u of productCoverUrls.values()) {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    }
    productCoverUrls.clear();
    overlay.remove();
    if (!fromPopState && !keepHistory) {
      clearOverlayHistoryTag('workflow-dossier');
    }
    if (activeDossierCleanup === cleanup) activeDossierCleanup = null;
  };
  const close = (opts) => cleanup(opts);
  activeDossierCleanup = cleanup;

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('popstate', onPopState);

  overlay.querySelector('#wf-hdr-close')?.addEventListener('click', () => close());

  // Enhance Jalali date inputs lazily
  if (overlay.querySelector('input[data-jalali-date]')) {
    import('../ui/jalaliPicker.js').then((m) => m.enhanceJalaliDateInputs(overlay)).catch(() => {});
  }

  // Load real product cover thumbnails with graceful SVG fallback
  if (sessionStore.isAuthenticated()) {
    fetchProductCovers(ctx.store).then((res) => {
      if (closed) return;
      const covers = res?.covers || res || {};
      const byKey = new Map();
      if (covers && typeof covers === 'object') {
        for (const [k, v] of Object.entries(covers)) {
          byKey.set(normProdKey(k), v);
        }
      }
      overlay.querySelectorAll('[data-wfd-thumb]').forEach(async (el) => {
        const key = normProdKey(el.dataset.wfdName);
        if (!key) return;
        const cover = byKey.get(key);
        if (!cover?.url) return;
        try {
          const objUrl = await fetchProductPhotoBlobUrl(ctx.store, cover.url);
          if (closed || !objUrl || !el.isConnected) return;
          productCoverUrls.set(key, objUrl);
          el.innerHTML = `<img src="${esc(objUrl)}" alt="${esc(el.dataset.wfdName || 'محصول')}" />`;
        } catch { /* fallback remains ICON_BAG_LG */ }
      });
    }).catch(() => {});
  }

  // Load authenticated attachment images
  overlay.querySelectorAll('img[data-wf-img]').forEach((img) => {
    loadAuthImageInto(img, img.dataset.wfImg, objectUrls);
  });

  overlay.querySelectorAll('[data-wf-dl]').forEach((btn) => {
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

  overlay.querySelector('#wf-copy-msg')?.addEventListener('click', async () => {
    const ok = await copyToClipboard(followupText);
    showToast(ok ? 'متن آماده کپی شد' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
  });

  const canUseCustomerAction = (permission) => {
    const currentRole = ctx.store.getRoleState?.();
    const currentWfRole = resolveClientWorkflowRole(currentRole);
    const currentPhone = String(ord.displayPhone || ord.phone || '').trim();
    if (currentWfRole === 'packer' || !currentPhone || currentPhone === '***') return false;
    if (permission === 'message') return can(currentRole, 'o.sms') || can(currentRole, 'orders.message');
    return can(currentRole, 'customers.view');
  };

  overlay.querySelector('[data-wfd-profile]')?.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!canCustomerProfile || !canUseCustomerAction('profile')) return;
    try {
      const { openCustomerProfileModal } = await import('./customerProfileModal.js');
      openCustomerProfileModal(ctx, rawPhone);
    } catch {
      showToast('باز کردن پروفایل مشتری ممکن نشد.', 'bad');
    }
  });

  overlay.querySelector('[data-wfd-message]')?.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!canSms || !canUseCustomerAction('message')) return;
    try {
      const { openMessageCenterModal } = await import('./orders.js');
      pushOverlayHistory('dialog', { force: true });
      openMessageCenterModal(ctx, { order: ord, phone: rawPhone, name: customerName });
      if (!document.getElementById('app-dialog')?.open) clearOverlayHistoryTag('dialog');
    } catch {
      clearOverlayHistoryTag('dialog');
      showToast('باز کردن پنجره ارسال پیام ممکن نشد.', 'bad');
    }
  });

  overlay.querySelector('#wf-share-photo')?.addEventListener('click', async () => {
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
        showToast('عکس روی دستگاه ذخیره شد.', 'ok');
      }
    } catch (err) {
      showToast(err?.message || 'اشتراک‌گذاری عکس ممکن نشد.', 'warn');
    }
  });

  const handleTakeoverDecide = async (approve) => {
    showBusy('در حال ثبت تصمیم...');
    try {
      const res = await workflowApi.decideTakeover(ord.id, approve, overlay.querySelector('#wf-acc-note')?.value || '');
      if (!res.ok) return showToast(res.data?.error || 'ثبت تصمیم ناموفق بود.', 'bad');
      syncOrderIntoStore(ctx, res.data?.order);
      showToast(approve ? 'مسئولیت سفارش واگذار شد' : 'درخواست رد شد.', 'ok');
      onUpdated?.();
      try { window.dispatchEvent(new CustomEvent('emperor:workflow-updated', { detail: { orderId: ord.id } })); } catch { /* ignore */ }
      openOrderWorkflowModal(ctx, ord.id, { onUpdated, _replaceExisting: true });
    } finally {
      hideBusy();
    }
  };
  overlay.querySelector('#wf-tr-approve')?.addEventListener('click', () => handleTakeoverDecide(true));
  overlay.querySelector('#wf-tr-reject')?.addEventListener('click', () => handleTakeoverDecide(false));

  overlay.querySelectorAll('#wf-as-stars .wfd-star-btn').forEach((sb) => {
    sb.addEventListener('click', () => {
      const val = Number(sb.dataset.star) || 0;
      const hid = overlay.querySelector('#wf-as-rating');
      if (hid) hid.value = String(val);
      overlay.querySelectorAll('#wf-as-stars .wfd-star-btn').forEach((x) => {
        const on = (Number(x.dataset.star) || 0) <= val;
        x.classList.toggle('is-on', on);
        x.innerHTML = on ? ICON_STAR_FILL : ICON_STAR;
      });
    });
  });

  overlay.querySelectorAll('[data-wf-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.wfAct;
      btn.disabled = true;
      showBusy('در حال ثبت...');
      try {
        const payload = { action, expectedWfVersion: wf.wfVersion || 1 };
        const attachmentIds = [];

        if (action.startsWith('warehouse_')) {
          payload.reason = overlay.querySelector('#wf-wh-reason')?.value || '';
          payload.note = overlay.querySelector('#wf-wh-note')?.value || '';
          payload.followUpDate = overlay.querySelector('#wf-wh-followup')?.value || '';
          const ids = await uploadSelectedFiles(overlay.querySelector('#wf-wh-photo'), { orderId: ord.id, kind: 'product_photo' });
          attachmentIds.push(...ids);
        } else if (action === 'dispatch_ship') {
          payload.carrierId = overlay.querySelector('#wf-dp-carrier')?.value || 'post';
          payload.barcode = overlay.querySelector('#wf-dp-barcode')?.value?.trim() || '';
          payload.freightName = overlay.querySelector('#wf-dp-freight')?.value?.trim() || '';
          payload.freightWaybill = overlay.querySelector('#wf-dp-waybill')?.value?.trim() || '';
          const rawPost = overlay.querySelector('#wf-dp-postage')?.value?.trim() || '';
          if (rawPost) payload.postageCost = parseAmount(rawPost);
          const ids = await uploadSelectedFiles(overlay.querySelector('#wf-dp-receipt'), { orderId: ord.id, kind: 'freight_receipt' });
          const invIds = await uploadSelectedFiles(overlay.querySelector('#wf-dp-invoice'), { orderId: ord.id, kind: 'invoice' });
          attachmentIds.push(...ids, ...invIds);
        } else if (action === 'seller_reply' || action === 'seller_propose_change' || action === 'seller_request_cancel') {
          payload.note = overlay.querySelector('#wf-sel-note')?.value?.trim() || '';
          if (action === 'seller_propose_change') {
            const rawColorSize = String(overlay.querySelector('#wf-sel-color')?.value || '').trim();
            const [nextColor = '', nextSize = ''] = rawColorSize.split('/').map((x) => x.trim());
            const diffKind = overlay.querySelector('#wf-sel-diff-kind')?.value || 'none';
            const rawDiff = String(overlay.querySelector('#wf-sel-diff')?.value || '0').trim();
            const absDiff = parseAmount(rawDiff.replace(/^[-−+]/, ''));
            const explicitSign = rawDiff.startsWith('-') || rawDiff.startsWith('−') ? -1 : 1;
            const priceDiff =
              diffKind === 'refund'
                ? -absDiff
                : diffKind === 'extra'
                  ? absDiff
                  : explicitSign * absDiff;
            payload.proposedChange = {
              product: overlay.querySelector('#wf-sel-prod')?.value?.trim() || ord.product,
              color: nextColor,
              size: nextSize,
              diffKind: diffKind === 'none' && absDiff > 0 ? (explicitSign < 0 ? 'refund' : 'extra') : diffKind,
              priceDiff,
            };
            const hideFromPacker = Boolean(overlay.querySelector('#wf-sel-hide-packer')?.checked);
            const ids = await uploadSelectedFiles(overlay.querySelector('#wf-sel-receipt'), { orderId: ord.id, kind: 'payment_receipt', hideFromPacker });
            const invIds = await uploadSelectedFiles(overlay.querySelector('#wf-sel-invoice'), { orderId: ord.id, kind: 'invoice', hideFromPacker });
            attachmentIds.push(...ids, ...invIds);
          }
        } else if (action === 'accountant_approve' || action === 'accountant_return' || action === 'accountant_close' || action === 'accountant_verify_order') {
          payload.note = overlay.querySelector('#wf-acc-note')?.value?.trim() || overlay.querySelector('#wf-acc-verify-note')?.value?.trim() || '';
          if (action !== 'accountant_verify_order') {
            const accHide = Boolean(overlay.querySelector('#wf-acc-hide-packer')?.checked);
            const accRecIds = await uploadSelectedFiles(overlay.querySelector('#wf-acc-receipt'), { orderId: ord.id, kind: 'payment_receipt', hideFromPacker: accHide });
            attachmentIds.push(...accRecIds);
          }
        } else if (action === 'after_sales_update' || action === 'reopen_order') {
          payload.satisfaction = overlay.querySelector('#wf-as-sat')?.value || '';
          payload.rating = Number(overlay.querySelector('#wf-as-rating')?.value || 0);
          payload.note = overlay.querySelector('#wf-as-note')?.value?.trim() || '';
        } else if (action === 'exchange_request') {
          payload.reason = overlay.querySelector('#wf-ex-reason')?.value?.trim() || 'درخواست تعویض';
          payload.exchange = {
            reason: payload.reason,
            targetSize: overlay.querySelector('#wf-ex-size')?.value?.trim() || '',
            priceDiff: parseAmount(overlay.querySelector('#wf-ex-diff')?.value || '0'),
          };
        } else if (action === 'exchange_reship') {
          payload.barcode = overlay.querySelector('#wf-ex-barcode')?.value?.trim() || '';
        } else if (action === 'reassign_owner') {
          payload.seller = overlay.querySelector('#wf-reassign-name')?.value?.trim() || '';
        } else if (action === 'add_note') {
          payload.note = overlay.querySelector('#wf-quick-note')?.value?.trim() || '';
        }

        if (attachmentIds.length) payload.attachmentIds = attachmentIds;
        const res = await workflowApi.transition(ord.id, payload);
        if (!res.ok) {
          if (res.status === 409) {
            showToast('این پرونده هم‌زمان ویرایش شده است؛ در حال تازه‌سازی...', 'warn');
            openOrderWorkflowModal(ctx, ord.id, { onUpdated, _replaceExisting: true });
            return;
          }
          showToast(res.data?.error || 'ثبت عملیات ناموفق بود.', 'bad');
          return;
        }
        syncOrderIntoStore(ctx, res.data?.order);
        showToast('عملیات با موفقیت ثبت شد', 'ok');
        onUpdated?.();
        try { window.dispatchEvent(new CustomEvent('emperor:workflow-updated', { detail: { orderId: ord.id } })); } catch { /* ignore */ }
        openOrderWorkflowModal(ctx, ord.id, { onUpdated, _replaceExisting: true });
      } catch (err) {
        showToast(err?.message || 'خطا در ثبت عملیات.', 'bad');
      } finally {
        hideBusy();
        btn.disabled = false;
      }
    });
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
