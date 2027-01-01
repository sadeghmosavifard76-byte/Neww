/**
 * ماژول «بسته‌بندی و ارسال» هوشمند — پرونده مشترک ۹‌مرحله‌ای
 *
 * ۴ تب با شمارنده:
 * - منتظر بررسی (awaiting_warehouse, awaiting_warehouse_recheck, pending_accounting_approval)
 * - آماده بسته‌بندی (ready_to_pack)
 * - منتظر پاسخ (with_seller, awaiting_seller_reply)
 * - ارسال‌شده‌ها (shipped_awaiting_close, closed)
 *
 * امکانات حفظ‌شده: اسکن بارکد/QR با دوربین، برچسب QR (فقط برای نقش دارای دسترسی تماس)،
 * گروه‌بندی تاشو، جستجو، فیلتر تاریخ، نمایش کارتی/جدولی.
 * امنیت: نقش بسته‌بند نام مشتری، شهر، مبلغ سفارش و رسیدهای غیرمخفی را می‌بیند؛ تلفن، آدرس، کد پستی، روش پرداخت، پلتفرم، خالص طلب و داده‌های CRM برای او مسدود است.
 */

import { esc, can, sessionStore } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, displayJalali, normalizePersian, toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { ordersMetaRepo, computeOrderDelayDays } from '../core/ordersEngine.js';
import { deriveOrderLines, deriveOrderParcels, computeOrderShipmentCoverage, getLineBarcodeMap, renderOrderProductsListHtml, maskSensitiveTextForPacker } from '../core/orderLines.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo } from '../core/accountingEngine.js';
import { calculateOrderPaymentStatus, renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import {
  WORKFLOW_STAGES,
  WORKFLOW_REJECT_REASONS,
  DEFAULT_SLA_CONFIG,
  resolveClientWorkflowRole,
  isClientPackerRole,
  deriveWorkflowStage,
  getWorkflowTabForOrder,
  computeClientOverdueInfo,
  formatDurationHoursFa,
  workflowApi,
  fileToBase64,
} from '../core/orderWorkflow.js';
import { openCameraScannerModal } from '../services/cameraScanner.js';
import { openPrintableQrLabelDialog } from '../services/qrSvg.js';
import { openDialog, showToast, showBusy, hideBusy, pushOverlayHistory } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import { extractTrackingCodeFromUrl, guessCarrierByCode } from '../core/carriers.js';
import { buildCarrierOptionsHtml } from '../ui/carrierUi.js';
import {
  createDefaultCaseFilterState,
  loadCaseFilterState,
  saveCaseFilterState,
  filterAndSortCases,
  renderCaseToolbarHtml,
  bindCaseToolbar,
} from './caseToolbar.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';

let pkCaseUserKey = '';
let pkCaseState = createDefaultCaseFilterState();
function ensurePkCaseState(roleState) {
  const key = String(roleState?.uid || roleState?.email || roleState?.role || 'anon');
  if (key !== pkCaseUserKey) {
    pkCaseUserKey = key;
    pkCaseState = loadCaseFilterState('packing', key);
  }
  return pkCaseState;
}

const PACKING_PAGE_SIZE = 50;
let pkBy = 'date'; // 'date' | 'product' | 'name' | 'city'
let pkTab = 'review'; // 'review' | 'pack' | 'reply' | 'shipped'
let pkReviewFilter = 'all'; // 'all' | 'awaiting_warehouse' | 'on_hold_deposit' | 'awaiting_accounting_review'
let pkQuery = '';
let pkDateFilter = '';
let pkLimit = PACKING_PAGE_SIZE;
let pkSearchTimer = null;
let pkSlaCache = { ...DEFAULT_SLA_CONFIG };
let pkBroadcastsCache = [];
let pkTakeoversCache = [];
let pkLastFetchAt = 0;
let pkLoadingMeta = false;
const pkOpen = new Map();
const isMaskedField = (val) => String(val ?? '').trim() === '***';

function openOrderWorkflowLazy(ctx, orderId, root) {
  import('./packingWorkflowModal.js')
    .then(({ openOrderWorkflowModal }) =>
      openOrderWorkflowModal(ctx, orderId, {
        onUpdated: () => {
          pkLastFetchAt = 0;
          if (root?.isConnected) renderPackingView(root, ctx);
        },
      })
    )
    .catch(() => showToast('بارگذاری فرم گردش‌کار ناموفق بود.', 'bad'));
}

const WAREHOUSE_QUICK_STAGES = new Set(['awaiting_warehouse', 'awaiting_warehouse_recheck']);

function syncQuickOrderToStore(ctx, serverOrder) {
  if (!serverOrder || !serverOrder.id) return;
  ctx.store.update((s) => {
    const idx = s.orders.findIndex((x) => x.id === serverOrder.id);
    if (idx >= 0) s.orders[idx] = { ...s.orders[idx], ...serverOrder };
  }, '', { skipSync: true });
}

async function submitQuickWarehouseAction(ctx, order, payload, root) {
  if (!sessionStore.isAuthenticated()) {
    showToast('برای ثبت اقدام انبار، ابتدا وارد حساب سرور شوید.', 'warn');
    return { ok: false };
  }
  showBusy('در حال ثبت...');
  try {
    const res = await workflowApi.transition(order.id, {
      expectedWfVersion: order.workflow?.wfVersion || 1,
      ...payload,
    });
    if (!res.ok) {
      if (res.status === 409) {
        pkLastFetchAt = 0;
        if (root?.isConnected) renderPackingView(root, ctx);
      }
      showToast(res.data?.error || 'ثبت اقدام انبار ناموفق بود.', 'bad');
      return res;
    }
    syncQuickOrderToStore(ctx, res.data?.order);
    pkLastFetchAt = 0;
    if (root?.isConnected) renderPackingView(root, ctx);
    return res;
  } catch {
    showToast('خطا در ارتباط با سرور.', 'bad');
    return { ok: false };
  } finally {
    hideBusy();
  }
}

function openQuickWarehouseReasonDialog(ctx, order, action, root) {
  const isReject = action === 'warehouse_reject';
  const title = isReject
    ? `✕ رد سفارش #${formatCodeFa(order.oc || order.code)}`
    : `📝 یادداشت / تأخیر سفارش #${formatCodeFa(order.oc || order.code)}`;
  const reasonsList = WORKFLOW_REJECT_REASONS.includes('موجود نیست')
    ? WORKFLOW_REJECT_REASONS
    : [...WORKFLOW_REJECT_REASONS];
  openDialog({
    title,
    bottomSheet: true,
    html: `
      <form class="stack gap-sm" id="pk-qw-form">
        <div class="field">
          <label for="pk-qw-reason">${isReject ? 'دلیل رد (الزامی)' : 'موضوع یادداشت / تأخیر'}</label>
          <select class="select" id="pk-qw-reason">
            ${isReject ? '<option value="">— انتخاب دلیل —</option>' : ''}
            ${reasonsList.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="pk-qw-note">${isReject ? 'توضیح تکمیلی برای فروشنده' : 'متن یادداشت / علت تأخیر (الزامی)'}</label>
          <textarea class="textarea" id="pk-qw-note" rows="2" placeholder="شرح وضعیت کالا یا زمان تقریبی آماده‌سازی..."></textarea>
        </div>
        <div class="field">
          <label for="pk-qw-followup">تاریخ پیگیری (اختیاری - شمسی)</label>
          <input class="input ltr" id="pk-qw-followup" placeholder="مثلاً 1405/10/15" / data-jalali-date>
        </div>
        <div class="field">
          <label for="pk-qw-photo">عکس محصول (اختیاری)</label>
          <input class="input" type="file" id="pk-qw-photo" accept="image/jpeg,image/png,image/webp" multiple />
        </div>
        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="pk-qw-cancel">انصراف</button>
          <button type="submit" class="btn btn-sm ${isReject ? 'btn-danger' : 'btn-gold'}" id="pk-qw-submit">
            ${isReject ? '✕ ثبت رد و ارسال به فروشنده' : '📝 ثبت یادداشت / تأخیر'}
          </button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#pk-qw-cancel')?.addEventListener('click', () => close());
      body.querySelector('#pk-qw-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const reason = String(body.querySelector('#pk-qw-reason')?.value || '').trim();
        const note = String(body.querySelector('#pk-qw-note')?.value || '').trim();
        const followUpDate = String(body.querySelector('#pk-qw-followup')?.value || '').trim();
        if (isReject && !reason && !note) {
          showToast('برای رد سفارش، انتخاب دلیل یا نوشتن توضیح الزامی است.', 'warn');
          return;
        }
        if (!isReject && !note && !reason) {
          showToast('لطفاً متن یادداشت یا موضوع را وارد کنید.', 'warn');
          return;
        }
        const submitBtn = body.querySelector('#pk-qw-submit');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const attachmentIds = [];
          const files = Array.from(body.querySelector('#pk-qw-photo')?.files || []);
          for (const f of files.slice(0, 5)) {
            const dataBase64 = await fileToBase64(f);
            const up = await workflowApi.uploadAttachment({
              orderId: order.id,
              kind: 'product_photo',
              fileName: f.name,
              dataBase64,
              hideFromPacker: false,
            });
            if (!up.ok || !up.data?.attachment?.id) {
              throw new Error(up.data?.error || `آپلود ${f.name} ناموفق بود.`);
            }
            attachmentIds.push(up.data.attachment.id);
          }
          const res = await submitQuickWarehouseAction(
            ctx,
            order,
            { action, reason, note, followUpDate, attachmentIds },
            root
          );
          if (res.ok) {
            close();
            showToast(isReject ? 'سفارش رد شد و برای فروشنده ارسال شد ✔' : 'یادداشت / تأخیر ثبت شد ✔', 'ok');
          } else if (submitBtn) {
            submitBtn.disabled = false;
          }
        } catch (err) {
          showToast(err?.message || 'خطا در ارسال اطلاعات.', 'bad');
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    },
  });
}

function openSlaModalLazy(ctx, root) {
  import('./packingWorkflowModal.js')
    .then(({ openWorkflowSlaSettingsModal }) =>
      openWorkflowSlaSettingsModal(ctx, {
        onSaved: (nextSla) => {
          if (nextSla) pkSlaCache = { ...DEFAULT_SLA_CONFIG, ...nextSla };
          if (root?.isConnected) renderPackingView(root, ctx);
        },
      })
    )
    .catch(() => showToast('بارگذاری تنظیمات زمان مجاز ناموفق بود.', 'bad'));
}

function refreshWorkflowMetaIfNeeded(root, ctx) {
  if (!sessionStore.isAuthenticated()) return;
  if (pkLoadingMeta || Date.now() - pkLastFetchAt < 12000) return;
  pkLoadingMeta = true;
  Promise.all([workflowApi.getOverview(), workflowApi.getBroadcasts()])
    .then(([ovRes, bcRes]) => {
      let changed = false;
      if (ovRes?.ok && ovRes.data) {
        if (ovRes.data.sla) pkSlaCache = { ...DEFAULT_SLA_CONFIG, ...ovRes.data.sla };
        pkTakeoversCache = Array.isArray(ovRes.data.takeovers) ? ovRes.data.takeovers : [];
        changed = true;
      }
      if (bcRes?.ok && bcRes.data) {
        pkBroadcastsCache = Array.isArray(bcRes.data.broadcasts) ? bcRes.data.broadcasts : [];
        changed = true;
      }
      pkLastFetchAt = Date.now();
      if (changed && root?.isConnected) {
        renderPackingView(root, ctx, { skipMetaFetch: true });
      }
    })
    .catch(() => { /* fallback gracefully offline */ })
    .finally(() => {
      pkLoadingMeta = false;
    });
}

function openAssignScannedBarcodeModal(ctx, scannedCode, candidates) {
  const defaultCarrier = guessCarrierByCode(scannedCode) || ctx.store.getState()?.settings?.lastCarrierId || 'post';
  import('./parcelAssignModal.js')
    .then(({ openAssignBarcodeToLinesModal }) => {
      openAssignBarcodeToLinesModal(ctx, {
        barcode: scannedCode,
        carrierId: defaultCarrier,
        candidates,
        source: 'packing-scan',
      });
    })
    .catch(() => showToast('خطا در باز کردن فرم اتصال بارکد.', 'bad'));
}

export function renderPackingView(root, ctx, { skipMetaFetch = false } = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const wfRole = resolveClientWorkflowRole(role);
  const isPacker = isClientPackerRole(role);
  const isAdminOrAcc = wfRole === 'admin' || wfRole === 'accountant';
  const isServerConnected = state.settings?.backendMode === 'rest' && sessionStore.isAuthenticated();
  const canWarehouseQuickAct = wfRole === 'packer' || wfRole === 'admin';
  const canPack = can(role, 'w.pack') || can(role, 'packing.update');
  const canPrintLabel = !isPacker && can(role, 'o.print');
  const { enriched } = ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev);

  const tabCounts = { review: 0, pack: 0, reply: 0, shipped: 0 };
  const activeOrders = [];
  const unshippedCandidates = [];
  let overdueCount = 0;

  for (let i = 0; i < enriched.length; i += 1) {
    const o = enriched[i];
    if (o.archived || o.ws === 'cancelled') continue;
    const stage = deriveWorkflowStage(o);
    const tab = getWorkflowTabForOrder(o);
    const ov = computeClientOverdueInfo(o, pkSlaCache);
    if (ov.overdue) overdueCount += 1;
    tabCounts[tab] = (tabCounts[tab] || 0) + 1;
    activeOrders.push({ ...o, _wfStage: stage, _wfTab: tab, _wfOv: ov });
    if (tab !== 'shipped') unshippedCandidates.push(o);
  }

  const q = normalizePersian(pkQuery);
  const dFilt = String(pkDateFilter || '').trim();

  const reviewSubCounts = { all: 0, awaiting_warehouse: 0, on_hold_deposit: 0, awaiting_accounting_review: 0 };
  for (let i = 0; i < activeOrders.length; i += 1) {
    const o = activeOrders[i];
    if (o._wfTab !== 'review') continue;
    reviewSubCounts.all += 1;
    if (o._wfStage === 'on_hold_deposit') reviewSubCounts.on_hold_deposit += 1;
    else if (o._wfStage === 'awaiting_accounting_review') reviewSubCounts.awaiting_accounting_review += 1;
    else reviewSubCounts.awaiting_warehouse += 1;
  }

  const queue = [];
  for (let i = 0; i < activeOrders.length; i += 1) {
    const o = activeOrders[i];
    if (o._wfTab !== pkTab) continue;
    if (pkTab === 'review' && pkReviewFilter !== 'all') {
      const stageKey = o._wfStage === 'on_hold_deposit'
        ? 'on_hold_deposit'
        : o._wfStage === 'awaiting_accounting_review'
          ? 'awaiting_accounting_review'
          : 'awaiting_warehouse';
      if (stageKey !== pkReviewFilter) continue;
    }
    if (dFilt && !String(o.date || '').includes(dFilt)) continue;
    if (q) {
      let hay = o._searchHay;
      if (hay === undefined) {
        const safePhone = isPacker || isMaskedField(o.phone) ? '' : o.phone || '';
        const safeDispPhone = isPacker || isMaskedField(o.displayPhone) ? '' : o.displayPhone || '';
        const safeAddr = isPacker || isMaskedField(o.address) ? '' : o.address || '';
        const safeName = o.customerName || '';
        const lineHay = Array.isArray(o.lines) ? o.lines.map((l) => l?.name || '').join(' ') : '';
        const parcelBcHay = Array.isArray(o.parcels) ? o.parcels.map((p) => p?.barcode || '').join(' ') : '';
        const supsHay = Array.isArray(o.sups) ? o.sups.join(' ') : '';
        hay = normalizePersian(
          `${o.oc} ${o.cc} ${safeName} ${safePhone} ${safeDispPhone} ${o.city || ''} ${safeAddr} ${o.product || ''} ${lineHay} ${o.parcel?.barcode || o.barcode || ''} ${parcelBcHay} ${o.seller || ''} ${supsHay} ${o.manualNote?.t || o.notes || ''}`
        );
        o._searchHay = hay;
      }
      if (!hay.includes(q)) continue;
    }
    queue.push(o);
  }

  const pkCtbState = ensurePkCaseState(role);
  const pkHasExternalFilters = Boolean(
    String(pkQuery || '').trim() ||
    String(pkDateFilter || '').trim() ||
    (pkTab === 'review' && pkReviewFilter !== 'all')
  );
  const ctbHasAny = Boolean(pkCtbState.query || pkCtbState.activeOnly || pkCtbState.datePreset || pkCtbState.dateFrom || pkCtbState.dateTo || (pkCtbState.names && pkCtbState.names.length));
  const filteredQueue = ctbHasAny || (pkCtbState.sort && pkCtbState.sort !== 'newest')
    ? filterAndSortCases(queue, pkCtbState, { roleState: role })
    : queue.sort((a, b) => {
        if (Boolean(b._wfOv?.overdue) !== Boolean(a._wfOv?.overdue)) {
          return b._wfOv?.overdue ? 1 : -1;
        }
        const ad = a.date || '';
        const bd = b.date || '';
        return pkTab === 'shipped' ? (ad > bd ? -1 : ad < bd ? 1 : 0) : (ad < bd ? -1 : ad > bd ? 1 : 0);
      });

  const visibleQueue = filteredQueue.slice(0, pkLimit);
  const groups = new Map();
  for (let i = 0; i < visibleQueue.length; i += 1) {
    const o = visibleQueue[i];
    const detectedCity = o.city || 'شهر نامشخص';
    const key =
      pkBy === 'date'
        ? displayJalali(o.date)
        : pkBy === 'product'
          ? o.product || 'نامشخص'
          : pkBy === 'name'
            ? o.customerName || 'نامشخص'
            : detectedCity;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...o, detectedCity });
  }

  const viewMode = getSavedViewMode('packing', 'c');
  const crmOmMap = isPacker ? {} : (crmRepo.getData().om || {});
  const accSnapForAlerts = isPacker ? {} : accRepo.getData();
  const accFinMap = isPacker ? {} : (accSnapForAlerts.orderFin || {});
  const payOptsAlert = {
    platformConfigs: accSnapForAlerts.platformConfigs || null,
    settings: accSnapForAlerts.settings || null,
  };

  const pkAlerts = [];
  if (overdueCount > 0) {
    pkAlerts.push({ level: 'bad', text: `${faNumber(overdueCount)} سفارش از زمان مجاز (SLA) عبور کرده است`, attrs: 'data-pk-alert="reply"' });
  }
  if (pkTakeoversCache.length > 0 && isAdminOrAcc) {
    pkAlerts.push({ level: 'warn', text: `${faNumber(pkTakeoversCache.length)} درخواست «من پیگیری می‌کنم» در انتظار تأیید است`, attrs: 'data-pk-alert="reply"' });
  }
  if (tabCounts.reply > 0) {
    pkAlerts.push({ level: 'warn', text: `${faNumber(tabCounts.reply)} سفارش نزد فروشنده یا منتظر پاسخ است`, attrs: 'data-pk-alert="reply"' });
  }

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط با سفارش و ارسال">
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
      <button type="button" class="ws-link-pill active" data-ws-nav="packing">📦 بسته‌بندی و ارسال</button>
      <button type="button" class="ws-link-pill" data-ws-nav="parcels">📮 ارسال و پست</button>
    </div>

    <section class="panel stack pk-head-panel">
      <div class="panel-header">
        <div>
          <h3>📦 بسته‌بندی و ارسال (${faNumber(activeOrders.length)})</h3>
          <p class="muted small">منتظر بررسی: ${faNumber(tabCounts.review)} · آماده بسته‌بندی: ${faNumber(tabCounts.pack)} · منتظر پاسخ: ${faNumber(tabCounts.reply)}</p>
        </div>
        <div class="toolbar pk-top-actions">
          ${isAdminOrAcc && isServerConnected ? '<button type="button" class="btn btn-sm" id="pk-sla-btn">⏱ زمان مجاز</button>' : ''}
          <button type="button" class="btn btn-sm btn-primary" id="pk-scan-btn">📷 اسکن بارکد</button>
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="pk-kebab-btn" aria-label="امکانات بیشتر صف ارسال" aria-expanded="false">⋮</button>
            <div class="mob-kebab-menu" id="pk-kebab-menu">
              ${renderViewToggleHtml('packing', viewMode)}
            </div>
          </div>
        </div>
      </div>

      <div class="chip-bar mob-scroll-chips" role="tablist">
        <button type="button" class="chip ${pkTab === 'review' ? 'active' : ''}" data-pktab="review">منتظر بررسی (${faNumber(tabCounts.review)})</button>
        <button type="button" class="chip ${pkTab === 'pack' ? 'active' : ''}" data-pktab="pack">آماده بسته‌بندی (${faNumber(tabCounts.pack)})</button>
        <button type="button" class="chip ${pkTab === 'reply' ? 'active' : ''}" data-pktab="reply">منتظر پاسخ (${faNumber(tabCounts.reply)})</button>
        <button type="button" class="chip ${pkTab === 'shipped' ? 'active' : ''}" data-pktab="shipped">ارسال‌شده‌ها (${faNumber(tabCounts.shipped)})</button>
      </div>

      ${pkTab === 'review' ? `
        <div class="chip-bar mob-scroll-chips" role="group" aria-label="زیرفیلتر منتظر بررسی">
          <button type="button" class="chip ${pkReviewFilter === 'all' ? 'active' : ''}" data-pkrf="all">همه (${faNumber(reviewSubCounts.all)})</button>
          <button type="button" class="chip ${pkReviewFilter === 'awaiting_warehouse' ? 'active' : ''}" data-pkrf="awaiting_warehouse">بررسی انبار (${faNumber(reviewSubCounts.awaiting_warehouse)})</button>
          <button type="button" class="chip ${pkReviewFilter === 'awaiting_accounting_review' ? 'active' : ''}" data-pkrf="awaiting_accounting_review">تأیید مالی (${faNumber(reviewSubCounts.awaiting_accounting_review)})</button>
          <button type="button" class="chip ${pkReviewFilter === 'on_hold_deposit' ? 'active' : ''}" data-pkrf="on_hold_deposit">منتظر تسویه (${faNumber(reviewSubCounts.on_hold_deposit)})</button>
        </div>
      ` : ''}

      <div class="toolbar pk-search-row">
        <input type="search" class="input search-grow" id="pk-search" placeholder="جستجو (محصول، کد سفارش، شهر${isPacker ? '' : '، مشتری'})..." value="${esc(pkQuery)}" />
        <input type="text" class="input ltr pk-date-filter" id="pk-date-filter" placeholder="تاریخ (مثلاً 1405/09)" value="${esc(pkDateFilter)}" aria-label="فیلتر تاریخ" / data-jalali-date="month">
        <div class="chip-bar mob-scroll-chips">
          <button type="button" class="chip ${pkBy === 'date' ? 'active' : ''}" data-pkby="date">📅 تاریخ</button>
          <button type="button" class="chip ${pkBy === 'product' ? 'active' : ''}" data-pkby="product">👞 محصول</button>
          ${!isPacker ? `<button type="button" class="chip ${pkBy === 'name' ? 'active' : ''}" data-pkby="name">👤 مشتری</button>` : ''}
          <button type="button" class="chip ${pkBy === 'city' ? 'active' : ''}" data-pkby="city">🏙️ شهر</button>
        </div>
      </div>
    </section>

    ${renderSectionAlertsHtml(pkAlerts, 'هشدار گردش‌کار')}

    ${isAdminOrAcc && pkTakeoversCache.length ? `
      <section class="panel stack wf-takeover-list">
        <div class="panel-header">
          <h4>🙋 درخواست‌های «من پیگیری می‌کنم» (${faNumber(pkTakeoversCache.length)})</h4>
        </div>
        <div class="stack gap-xs">
          ${pkTakeoversCache.map((tr) => `
            <div class="toolbar justify-between wf-bc-row">
              <div class="small">
                <strong>${esc(tr.product)}</strong> (#${formatCodeFa(tr.oc)}) — فروشنده فعلی: ${esc(tr.currentSeller)} ← متقاضی: <strong>${esc(tr.requestedBy)}</strong>
              </div>
              <div class="toolbar gap-xs">
                <button type="button" class="btn btn-sm btn-primary" data-pk-tr-dec="1" data-pk-tr-oid="${esc(tr.orderId)}">✓ تأیید</button>
                <button type="button" class="btn btn-sm btn-danger" data-pk-tr-dec="0" data-pk-tr-oid="${esc(tr.orderId)}">✕ رد</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}

    ${pkBroadcastsCache.length ? `
      <section class="panel stack wf-broadcast-panel">
        <div class="panel-header">
          <h4>📢 پیام‌های انبار (اطلاعات فقط‌محصول · ${faNumber(pkBroadcastsCache.length)})</h4>
        </div>
        <div class="u-card-grid">
          ${pkBroadcastsCache.slice(0, 12).map((bc) => `
            <article class="order-card wf-bc-card">
              <div class="toolbar justify-between">
                <strong>👞 ${esc(bc.product)}</strong>
                <span class="pill pill-warn">${esc(bc.stageLabel)}</span>
              </div>
              <div class="small muted">${esc(bc.color || '—')} / ${esc(bc.size || '—')} · تعداد: ${faNumber(bc.qty || 1)} · مسئول: <strong>${esc(bc.responsibleSeller)}</strong></div>
              ${bc.reason ? `<div class="small"><strong>علت:</strong> ${esc(bc.reason)}</div>` : ''}
              ${bc.note ? `<div class="small muted">${esc(bc.note)}</div>` : ''}
              ${bc.followUpDate ? `<div class="small">📅 پیگیری: ${esc(bc.followUpDate)}</div>` : ''}
              ${Array.isArray(bc.photos) && bc.photos.length ? `
                <div class="wf-att-grid">
                  ${bc.photos.slice(0, 2).map((p) => `<figure class="wf-att-thumb"><img data-pk-bc-img="${esc(p.url)}" alt="${esc(bc.product)}" /></figure>`).join('')}
                </div>
              ` : ''}
              <div class="toolbar justify-end mt-1">
                ${bc.isMine || isAdminOrAcc
                  ? `<button type="button" class="btn btn-sm btn-primary" data-pk-wf="${esc(bc.orderId)}">📋 باز کردن پرونده</button>`
                  : bc.pendingTakeover?.isMineRequest
                    ? '<span class="pill pill-info">درخواست شما منتظر تأیید است</span>'
                    : wfRole === 'seller'
                      ? `<button type="button" class="btn btn-sm btn-gold" data-pk-takeover="${esc(bc.orderId)}">🙋 من پیگیری می‌کنم</button>`
                      : `<button type="button" class="btn btn-sm" data-pk-wf="${esc(bc.orderId)}">📋 مشاهده پرونده</button>`
                }
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    ` : ''}

    ${renderCaseToolbarHtml({ idPrefix: 'pk-ctb', state: pkCtbState, resultCount: filteredQueue.length, hasExternalFilters: pkHasExternalFilters })}

    ${
      !filteredQueue.length
        ? `<section class="panel empty-state"><strong>این تب با فیلتر فعلی خالی است 🎉</strong><span>موردی در این مرحله وجود ندارد.</span></section>`
        : Array.from(groups.entries())
            .map(([label, items], idx) => {
              const gKey = `${pkTab}:${pkBy}:${label}`;
              const isOpen = Boolean(pkQuery) || Boolean(pkCtbState.query) || Boolean(pkDateFilter) || (pkOpen.has(gKey) ? pkOpen.get(gKey) : idx === 0);
              return `
          <details class="panel pk-group" data-pkgroup="${esc(gKey)}" ${isOpen ? 'open' : ''}>
            <summary>
              <h3>${esc(label)}</h3>
              <span class="pill pill-warn">${faNumber(items.length)} مورد</span>
            </summary>
            ${
              viewMode === 'c'
                ? `<div class="u-card-grid">
                    ${items
                      .map((o) => {
                        const stageMeta = WORKFLOW_STAGES[o._wfStage] || WORKFLOW_STAGES.awaiting_warehouse;
                        const pay = isPacker
                          ? null
                          : calculateOrderPaymentStatus(o, crmOmMap[o.id] || {}, accFinMap[o.id] || null, payOptsAlert);
                        const qty = Number(o.qty || o.quantity || 1) || 1;
                        const shortNoteRaw = String(o.manualNote?.t || o.notes || '').trim();
                        const shortNote = isPacker ? maskSensitiveTextForPacker(shortNoteRaw) : shortNoteRaw;
                        const addrMasked = isPacker || isMaskedField(o.address);
                        const ordLines = deriveOrderLines(o);
                        const cov = computeOrderShipmentCoverage(o);
                        const linesView = renderOrderProductsListHtml(o, { compact: false, showSummaryHeader: false, showBarcode: true, wrapperClass: 'pk-lines-list' });
                        const stripParts = [
                          linesView.listHtml,
                          !addrMasked ? `<div class="small muted">📮 ${esc(o.address || 'آدرس ثبت نشده')}</div>` : '',
                          shortNote ? `<div class="small pk-note">📝 ${esc(shortNote.slice(0, 120))}</div>` : '',
                        ].filter(Boolean);
                        return renderEntityCard({
                          tone: o._wfOv?.overdue ? 'bad' : cov.status === 'partial' ? 'warn' : o._wfStage === 'ready_to_pack' || o._wfStage === 'shipped_awaiting_close' ? 'ok' : 'warn',
                          classes: o._wfOv?.overdue ? 'wf-card-overdue' : '',
                          leadingHtml: `<label class="pk-done-chk"><input type="checkbox" data-pk="${esc(o.id)}" ${o.packed ? 'checked' : ''} ${canPack ? '' : 'disabled'} aria-label="تیک بسته شد سفارش ${formatCodeFa(o.oc || o.code)}" /><span>بسته شد</span></label>`,
                          codeHtml: `<span class="u-code-pill">#${formatCodeFa(o.oc || o.code)}</span>`,
                          titleHtml: esc(o.customerName || o.product || 'سفارش'),
                          statusHtml: `<span class="pill pill-${esc(stageMeta.tone)}">${esc(stageMeta.label)}</span>${cov.status === 'partial' ? ` <span class="pill pill-gold">بخشی ارسال شده (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)})</span>` : ''}${o._wfOv?.overdue ? ` <span class="pill pill-bad">⏰ تأخیر</span>` : ''}`,
                          metaItems: [
                            `<span>📍 ${esc(o.detectedCity)}</span>`,
                            `<span>📅 ${displayJalali(o.date)}</span>`,
                            `<span>مسئول: ${esc(o.seller || 'نامشخص')}</span>`,
                            Number(o._wfOv?.ageHours) > 0 ? `<span>در این مرحله: ${formatDurationHoursFa(o._wfOv.ageHours)}</span>` : '',
                            `<span>تعداد: ${faNumber(ordLines.length ? ordLines.reduce((s, l) => s + l.qty, 0) : qty)}</span>`,
                            (o.amountToman || o.amount) ? `<span>مبلغ: ${formatToman(o.amountToman || o.amount || 0)}</span>` : '',
                          ].filter(Boolean),
                          highlightHtml: `<span>📦 ${faNumber(cov.totalLines)} محصول (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)} ارسال‌شده)</span>`,
                          financeHtml:
                            !isPacker && pay && (pay.hasRemaining || pay.status === 'platform_pending')
                              ? `<div class="toolbar gap-xs">${renderPaymentStatusPillsHtml(pay, { compact: false, showWhenSettled: false })}</div>`
                              : '',
                          stripHtml: stripParts.join(''),
                          actionsHtml: `
                            <div class="toolbar gap-xs wrap">
                              ${canWarehouseQuickAct && WAREHOUSE_QUICK_STAGES.has(o._wfStage)
                                ? `<button type="button" class="btn btn-sm btn-primary" data-pk-qact="warehouse_approve" data-pk-oid="${esc(o.id)}">✓ تأیید</button>
                                   <button type="button" class="btn btn-sm btn-danger" data-pk-qact="warehouse_reject" data-pk-oid="${esc(o.id)}">✕ رد</button>
                                   <button type="button" class="btn btn-sm btn-gold" data-pk-qact="warehouse_note" data-pk-oid="${esc(o.id)}">📝 یادداشت/تأخیر</button>`
                                : ''}
                              <button type="button" class="btn btn-sm" data-pk-wf="${esc(o.id)}">📋 پرونده</button>
                              ${!isPacker ? `<button type="button" class="btn btn-sm btn-gold" data-pk-barcode="${esc(o.id)}">📮 جزئیات / بارکد</button>` : ''}
                              ${!isPacker && canPrintLabel && !addrMasked ? `<button type="button" class="btn btn-sm" data-pk-qr="${esc(o.id)}">🖨️ برچسب QR</button>` : ''}
                            </div>
                          `,
                        });
                      })
                      .join('')}
                  </div>`
                : `<div class="table-wrap">
                    <table class="data-table u-list-table">
                      <thead>
                        <tr>
                          <th>✓</th>
                          <th>سفارش</th>
                          <th class="col-hide-sm">محصول و وضعیت</th>
                          <th>${isPacker ? 'مسئول' : 'تسویه'}</th>
                          <th>عملیات</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${items
                          .map((o) => {
                            const stageMeta = WORKFLOW_STAGES[o._wfStage] || WORKFLOW_STAGES.awaiting_warehouse;
                            const pay = isPacker
                              ? null
                              : calculateOrderPaymentStatus(o, crmOmMap[o.id] || {}, accFinMap[o.id] || null, payOptsAlert);
                            const cov = computeOrderShipmentCoverage(o);
                            const tblLinesView = renderOrderProductsListHtml(o, { compact: true, showSummaryHeader: true, showBarcode: false, wrapperClass: 'pk-tbl-lines' });
                            return `<tr>
                              <td><input type="checkbox" data-pk="${esc(o.id)}" ${o.packed ? 'checked' : ''} ${canPack ? '' : 'disabled'} aria-label="بسته‌بندی" /></td>
                              <td>
                                <strong class="u-code-pill">#${formatCodeFa(o.oc || o.code)}</strong>
                                <strong>${esc(o.customerName || o.product || 'سفارش')}</strong>
                                <div class="small muted show-sm-only">${esc(cov.status === 'partial' ? `بخشی ارسال شده (${faNumber(cov.shippedLines)}/${faNumber(cov.totalLines)})` : stageMeta.label)} · ${esc(o.detectedCity)}</div>
                              </td>
                              <td class="col-hide-sm">
                                ${tblLinesView.fullHtml}
                                <div class="small muted"><span class="pill pill-${esc(stageMeta.tone)}">${esc(stageMeta.label)}</span>${cov.status === 'partial' ? ` <span class="pill pill-gold">بخشی ارسال شده (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)})</span>` : ''} ${o._wfOv?.overdue ? '<span class="pill pill-bad">تأخیر</span>' : ''} · ${esc(o.detectedCity)}</div>
                              </td>
                              <td>${isPacker ? esc(o.seller || 'نامشخص') : renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: true })}</td>
                              <td>
                                <div class="toolbar gap-xs wrap">
                                  ${canWarehouseQuickAct && WAREHOUSE_QUICK_STAGES.has(o._wfStage)
                                    ? `<button type="button" class="btn btn-sm btn-primary" data-pk-qact="warehouse_approve" data-pk-oid="${esc(o.id)}">✓ تأیید</button>
                                       <button type="button" class="btn btn-sm btn-danger" data-pk-qact="warehouse_reject" data-pk-oid="${esc(o.id)}">✕ رد</button>
                                       <button type="button" class="btn btn-sm btn-gold" data-pk-qact="warehouse_note" data-pk-oid="${esc(o.id)}">📝 یادداشت/تأخیر</button>`
                                    : ''}
                                  <button type="button" class="btn btn-sm" data-pk-wf="${esc(o.id)}">📋 پرونده</button>
                                  ${!isPacker && canPrintLabel && !isMaskedField(o.address) ? `<button type="button" class="btn btn-sm" data-pk-qr="${esc(o.id)}">QR</button>` : ''}
                                </div>
                              </td>
                            </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
            }
          </details>`;
            })
            .join('')
    }

    ${
      filteredQueue.length > visibleQueue.length
        ? `<div class="center-row mt-2">
            <button type="button" class="btn btn-soft" id="pk-load-more">
              نمایش بیشتر (${faNumber(filteredQueue.length - visibleQueue.length)} مورد باقی‌مانده · نمایش ${faNumber(visibleQueue.length)} از ${faNumber(filteredQueue.length)})
            </button>
          </div>`
        : ''
    }
  `;

  if (!skipMetaFetch) refreshWorkflowMetaIfNeeded(root, ctx);

  // بارگذاری عکس‌های اعلان عمومی انبار با توکن Bearer
  const bcImgs = root.querySelectorAll('img[data-pk-bc-img]');
  if (bcImgs.length) {
    import('./packingWorkflowModal.js').then(({ loadAuthImageInto }) => {
      const urls = [];
      bcImgs.forEach((img) => loadAuthImageInto(img, img.dataset.pkBcImg, urls));
    }).catch(() => {});
  }

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'packing') ctx.navigate(target);
    });
  });
  root.querySelectorAll('[data-pk-alert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkTab = btn.dataset.pkAlert || 'reply';
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx, { skipMetaFetch: true });
    });
  });
  bindViewToggleEvents(root, 'packing', () => renderPackingView(root, ctx, { skipMetaFetch: true }));

  bindCaseToolbar({
    root,
    idPrefix: 'pk-ctb',
    state: pkCtbState,
    orders: isPacker ? [] : activeOrders,
    sellers: state.lists?.sellers || [],
    onChange: (next) => {
      pkCaseState = next;
      pkLimit = PACKING_PAGE_SIZE;
      saveCaseFilterState('packing', pkCaseUserKey, next);
      renderPackingView(root, ctx, { skipMetaFetch: true });
    },
    onClearAll: () => {
      pkCaseState = createDefaultCaseFilterState();
      pkQuery = '';
      pkDateFilter = '';
      pkReviewFilter = 'all';
      pkLimit = PACKING_PAGE_SIZE;
      saveCaseFilterState('packing', pkCaseUserKey, pkCaseState);
      renderPackingView(root, ctx, { skipMetaFetch: true });
    },
  });

  root.querySelector('#pk-sla-btn')?.addEventListener('click', () => openSlaModalLazy(ctx, root));

  const pkKebabBtn = root.querySelector('#pk-kebab-btn');
  const pkKebabMenu = root.querySelector('#pk-kebab-menu');
  pkKebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = pkKebabMenu?.classList.toggle('is-open');
    pkKebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('pk-kebab');
  });

  root.querySelector('#pk-scan-btn')?.addEventListener('click', () => {
    openCameraScannerModal({
      title: '📷 اسکن بارکد مرسوله یا QR سفارش در بسته‌بندی',
      onDetected: (rawCode) => {
        const cleanCode = extractTrackingCodeFromUrl(rawCode);
        const ordCode = cleanCode.replace(/^EMP-ORD-/i, '').trim();
        const enrichedAll = ctx.store.getState().orders.map((o) => ordersMetaRepo.enrichOrder(o));
        const matched = enrichedAll.find(
          (o) =>
            String(o.oc || o.code) === ordCode ||
            String(o.parcel?.barcode || o.barcode || '') === cleanCode ||
            deriveOrderParcels(o).some((p) => String(p.barcode || '') === cleanCode)
        );
        if (matched) {
          showToast(`سفارش #${formatCodeFa(matched.oc || matched.code)} پیدا شد ✔`, 'ok');
          if (isPacker) openOrderWorkflowLazy(ctx, matched.id, root);
          else ctx.actions.openOrderDetail(matched.id);
        } else {
          openAssignScannedBarcodeModal(ctx, cleanCode, unshippedCandidates);
        }
      },
    });
  });

  root.querySelectorAll('.pk-group').forEach((group) => {
    group.addEventListener('toggle', () => {
      pkOpen.set(group.dataset.pkgroup, group.open);
    });
  });

  root.querySelectorAll('[data-pkby]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkBy = btn.dataset.pkby;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx, { skipMetaFetch: true });
    });
  });

  root.querySelectorAll('[data-pktab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkTab = btn.dataset.pktab;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx, { skipMetaFetch: true });
    });
  });

  root.querySelectorAll('[data-pkrf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkReviewFilter = btn.dataset.pkrf || 'all';
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx, { skipMetaFetch: true });
    });
  });

  root.querySelector('#pk-load-more')?.addEventListener('click', () => {
    pkLimit += PACKING_PAGE_SIZE;
    renderPackingView(root, ctx, { skipMetaFetch: true });
  });

  root.querySelector('#pk-date-filter')?.addEventListener('input', (e) => {
    const inp = e.target;
    const raw = toLatinDigits(inp.value || '').trim().replace(/-/g, '/');
    const fullMatch = raw.match(/^(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?$/);
    if (fullMatch) {
      const y = Number(fullMatch[1]);
      const m = Number(fullMatch[2]);
      const d = fullMatch[3] !== undefined ? Number(fullMatch[3]) : null;
      const badDate = y < 1300 || y > 1550 || m < 1 || m > 12 || (d !== null && (d < 1 || d > (m <= 6 ? 31 : 30)));
      if (badDate) {
        inp.setAttribute('aria-invalid', 'true');
        showToast('تاریخ واردشده معتبر نیست (مثلاً 1405/09 یا 1405/09/15).', 'warn');
        pkDateFilter = '';
        clearTimeout(pkSearchTimer);
        return;
      }
    }
    inp.removeAttribute('aria-invalid');
    pkDateFilter = raw;
    pkLimit = PACKING_PAGE_SIZE;
    clearTimeout(pkSearchTimer);
    pkSearchTimer = setTimeout(() => renderPackingView(root, ctx, { skipMetaFetch: true }), 250);
  });

  root.querySelector('#pk-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(pkSearchTimer);
    pkSearchTimer = setTimeout(() => {
      pkQuery = val;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx, { skipMetaFetch: true });
      const next = root.querySelector('#pk-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, 250);
  });

  root.querySelectorAll('[data-pk]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (!canPack) {
        showToast('مجوز تیک بسته‌بندی (w.pack) برای نقش شما فعال نیست.', 'warn');
        chk.checked = !chk.checked;
        return;
      }
      const id = chk.dataset.pk;
      const isNowPacked = ordersMetaRepo.togglePacked(id);
      ordersMetaRepo.setOm(id, { ws: isNowPacked ? 'transit' : 'review' });
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) {
          target.status = isNowPacked ? 'packing' : 'pending';
          target.updatedAt = Date.now();
        }
      }, isNowPacked ? 'تیک بسته‌بندی سفارش' : 'برداشتن تیک بسته‌بندی سفارش');
      showToast(isNowPacked ? 'سفارش بسته‌بندی‌شده ثبت شد ✔' : 'تیک بسته‌بندی برداشته شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-pk-wf]').forEach((btn) => {
    btn.addEventListener('click', () => openOrderWorkflowLazy(ctx, btn.dataset.pkWf, root));
  });

  root.querySelectorAll('[data-pk-qact]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!canWarehouseQuickAct) {
        showToast('نقش شما مجاز به انجام اقدام انبار نیست.', 'warn');
        return;
      }
      const oid = btn.dataset.pkOid;
      const action = btn.dataset.pkQact;
      const ord = queue.find((x) => x.id === oid);
      if (!ord) return;
      if (action === 'warehouse_approve') {
        btn.disabled = true;
        const res = await submitQuickWarehouseAction(ctx, ord, { action: 'warehouse_approve' }, root);
        if (res.ok) showToast('کالا تأیید شد و به صف بسته‌بندی رفت ✔', 'ok');
        else btn.disabled = false;
      } else if (action === 'warehouse_reject' || action === 'warehouse_note') {
        openQuickWarehouseReasonDialog(ctx, ord, action, root);
      }
    });
  });

  root.querySelectorAll('[data-pk-takeover]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const res = await workflowApi.requestTakeover(btn.dataset.pkTakeover);
      if (!res.ok) {
        btn.disabled = false;
        return showToast(res.data?.error || 'ثبت درخواست ناموفق بود.', 'bad');
      }
      showToast('درخواست «من پیگیری می‌کنم» برای تأیید مدیر/حسابدار ارسال شد ✔', 'ok');
      pkLastFetchAt = 0;
      refreshWorkflowMetaIfNeeded(root, ctx);
    });
  });

  root.querySelectorAll('[data-pk-tr-dec]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const approve = btn.dataset.pkTrDec === '1';
      const res = await workflowApi.decideTakeover(btn.dataset.pkTrOid, approve);
      if (!res.ok) {
        btn.disabled = false;
        return showToast(res.data?.error || 'ثبت تصمیم ناموفق بود.', 'bad');
      }
      showToast(approve ? 'مسئولیت سفارش واگذار شد ✔' : 'درخواست رد شد.', 'ok');
      pkLastFetchAt = 0;
      refreshWorkflowMetaIfNeeded(root, ctx);
    });
  });

  root.querySelectorAll('[data-pk-barcode]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.pkBarcode));
  });

  root.querySelectorAll('[data-pk-qr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = queue.find((x) => x.id === btn.dataset.pkQr);
      if (ord) openPrintableQrLabelDialog(ord, ctx.store.getState()?.settings?.carriers || []);
    });
  });
}
