/**
 * ماژول یکپارچه «سفارش‌ها» — امپراطور چرم (مراحل ۲، ۳، ۴، ۵ و ۶)
 *
 * پیاده‌سازی یکپارچه (بدون زنجیره بازنویسی/wrap):
 * - نوار وضعیت کاری (data-wf) با شمارنده زنده
 * - جستجوی #q (نام، تلفن، محصول، آدرس، بارکد، oc، cc)، ماه (#month) و بازه تاریخ
 * - فیلتر پیشرفته (#advbtn): فروشنده، تأمین‌کننده، برچسب نیاز به بررسی، پیگیری دستی، رنگ، سایز، پرداخت، بیعانه و مرتب‌سازی
 * - برچسب‌های فیلتر فعال + شمارنده و جمع مبلغ + منوی ⋯ (اکسل، کپی اکسل، اشتراک، چاپ، بارگذاری فایل، فقط نشان‌شده‌ها)
 * - دو نما (data-vw="c" کارت و data-vw="r" فهرست) با صفحه‌بندی ۴۰تایی «نمایش بیشتر»
 * - کلیک کارت/ردیف (data-id) -> جزئیات یکپارچه؛ کلیک دکمه‌ها و select[data-ws] بدون بازکردن جزئیات
 * - فرم ثبت دستی و ویرایش کامل (با پیش‌پر شدن از سفارش لینکی، کدپستی، تأمین‌کننده چندتایی، حسابداری و تعویض)
 * - ورود اکسل (.xlsx/.csv) با تشخیص تکراری/به‌روزرسانی و برچسب‌زنی خودکار
 */

import { esc, safeUrl, safeImageDataUrl, cleanText, uid, can, safeJsonParse } from '../core/security.js';
import {
  faNumber,
  toFaDigits,
  formatCodeFa,
  formatToman,
  parseAmount,
  normalizePhone,
  normalizePersian,
  displayJalali,
  toJalaliISO,
  toLatinDigits,
} from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { resolveCatalogPriceAtDate } from './productsEngine.js';
import {
  WORK_STATUSES,
  SHIP_STATUSES,
  FOLLOWUP_STATUSES,
  REVIEW_TAGS,
  ordersMetaRepo,
  validateOrderInput,
  autoTagOrder,
  parseSuppliersList,
  detectCityFromAddress,
  computeOrderDelayDays,
  lateMatchOrder,
} from '../core/ordersEngine.js';
import {
  accRepo,
  Money,
  computeSharedDiscountBreakdown,
  computeOrderAdjustmentDelta,
} from '../core/accountingEngine.js';
import {
  WAREHOUSE_SUPPLIER_LABEL,
  isWarehouseSupplier,
  allocateNextLineId,
  deriveOrderLines,
  deriveDisplayLines,
  computeOrderAmountFromLines,
  computeOrderBuyFromLines,
  summarizeOrderProductTitle,
  summarizeOrderSuppliers,
  summarizeOrderUniformColorSize,
  formatOrderColorSizeSummary,
  validateOrderLinesInput,
  lineHasProtectedLinks,
  syncOrderFinFromOrderLines,
  computeOrderShipmentCoverage,
  renderOrderProductsListHtml,
  canViewOrderBuyPrice,
  getUnnotifiedParcels,
  markParcelBarcodeNotified,
} from '../core/orderLines.js';
import {
  exportOrdersToCsv,
  copyOrdersForExcel,
  shareOrdersSummary,
  printOrdersReport,
} from '../services/importExport.js';
import {
  readSpreadsheetFile,
  mapRowsToDraftOrders,
  downloadSampleOrdersTemplate,
} from '../services/xlsxService.js';
import { listPromoPhotos, copyDataUrlImageToClipboard } from '../services/photoStore.js';
import {
  MESSENGERS,
  PARTIAL_SHIPMENT_TEMPLATE_ID,
  PARTIAL_SHIPMENT_TEMPLATE_BODY,
  buildPartialShipmentContext,
  renderTemplate,
  buildMessengerUrl,
  copyToClipboard,
  logOutgoingMessage,
} from '../services/messaging.js';
import { openCameraScannerModal } from '../services/cameraScanner.js';
import { crmRepo, toCanonicalPhone, buildAllCustomerProfiles } from '../core/crmEngine.js';
import { calculateCustomerTier, getTierRank, renderTierBadgeButton } from '../core/tiers.js';
import { calculateOrderPaymentStatus, renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import { attachJalaliPickers, attachTomanFormatter, playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast, pushOverlayHistory, showBusy, hideBusy } from '../ui/feedback.js';
import { contactActionsHtml } from '../ui/contactActions.js';
import {
  resolveOrderCarrierId,
  getCarrierById,
  extractTrackingCodeFromUrl,
  guessCarrierByCode,
  normalizeTrackingCode,
} from '../core/carriers.js';
import {
  buildCarrierOptionsHtml,
  renderTrackingButtonHtml,
} from '../ui/carrierUi.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
} from '../ui/listCards.js';
import { openOrderDetailModalUnified } from './ordersDetailModal.js';
import { openLinkOrdersModal as openLinkOrdersModalImpl, syncLinkOrderBack } from './ordersLinkModal.js';
import {
  findProfilesByPhoneOrQuery,
  renderCallerPreviewCardHtml,
  bindCallerPreviewEvents,
} from './phoneLookup.js';
import {
  SEARCH_DEBOUNCE_MS,
  createDebouncer,
  renderLoadMoreFooter,
  bindProgressiveList,
} from '../ui/lazyList.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';
import {
  normalizeSupplierKey,
  seedSupplierDirectory,
  upsertDirectorySupplier,
  syncLegacySuppliersList,
  lookupCatalogSupplier,
} from '../core/supplierDirectory.js';
import {
  createDefaultCaseFilterState,
  loadCaseFilterState,
  saveCaseFilterState,
  isOrderActive,
  isCaseVisibleToUser,
  getShipDateRaw,
  toJalaliDateKey,
  normalizeCaseQuery,
  renderCaseToolbarHtml,
  bindCaseToolbar,
} from './caseToolbar.js';

let ordCaseUserKey = '';
let ordCaseState = createDefaultCaseFilterState();
function ensureOrdCaseState(roleState) {
  const key = String(roleState?.uid || roleState?.email || roleState?.role || 'anon');
  if (key !== ordCaseUserKey) {
    ordCaseUserKey = key;
    ordCaseState = loadCaseFilterState('orders', key);
    if (ordCaseState.query && !filters.query) filters.query = ordCaseState.query;
    if (ordCaseState.sort && ordCaseState.sort !== 'newest' && filters.sort === 'newest') filters.sort = ordCaseState.sort;
    if (ordCaseState.datePreset && !filters.datePreset && !filters.dateFrom && !filters.dateTo) {
      filters.datePreset = ordCaseState.datePreset;
      filters.dateFrom = ordCaseState.dateFrom;
      filters.dateTo = ordCaseState.dateTo;
    }
  }
  return ordCaseState;
}

const BC_QUEUE_STORAGE_KEY = 'emperor_bc_queue_v1';

const PAGE_SIZE = 40;
let ordersSearchTimer = null;

const filters = {
  wf: '', // '' | 'review' | 'transit' | 'sent' | 'cancelled'
  shipStatus: '', // '' | 'shipped' | 'suspicious' | 'unshipped' | 'hist'
  query: '',
  month: '',
  dateFrom: '',
  dateTo: '',
  seller: '',
  supplier: '',
  tag: '',
  followup: '',
  color: '',
  size: '',
  payment: '',
  onlyDeposit: false,
  onlyFlagged: false,
  showArchived: false,
  sort: 'newest', // newest | unshipped_first | oldest | amount_desc | name_asc
  datePreset: '', // '' | 'today' | 'yesterday' | '7d' | '30d' | 'this_month' | 'prev_month' | 'this_year'
  viewMode: 'c', // 'c' کارت | 'r' فهرست
  showAdvanced: false,
  showMoreMenu: false,
  limit: PAGE_SIZE,
};

function computeDatePresetRange(presetKey) {
  const now = new Date();
  const todayIso = toJalaliISO(now);
  const [jy, jm] = todayIso.split('/').map(Number);
  const shiftIso = (days) => toJalaliISO(new Date(now.getTime() - days * 86400000));
  const pad2 = (n) => String(n).padStart(2, '0');
  if (presetKey === 'today') return { dateFrom: todayIso, dateTo: todayIso, month: '' };
  if (presetKey === 'yesterday') {
    const y = shiftIso(1);
    return { dateFrom: y, dateTo: y, month: '' };
  }
  if (presetKey === '7d') return { dateFrom: shiftIso(6), dateTo: todayIso, month: '' };
  if (presetKey === '30d') return { dateFrom: shiftIso(29), dateTo: todayIso, month: '' };
  if (presetKey === 'this_month') return { dateFrom: '', dateTo: '', month: `${jy}/${pad2(jm)}` };
  if (presetKey === 'prev_month') {
    const py = jm === 1 ? jy - 1 : jy;
    const pm = jm === 1 ? 12 : jm - 1;
    return { dateFrom: '', dateTo: '', month: `${py}/${pad2(pm)}` };
  }
  if (presetKey === 'this_year') return { dateFrom: `${jy}/01/01`, dateTo: `${jy}/12/30`, month: '' };
  return { dateFrom: '', dateTo: '', month: '' };
}

function formatCompactTomanSummary(amount) {
  const n = Math.round(Number(amount) || 0);
  if (n >= 1_000_000_000) {
    const b = (n / 1_000_000_000).toFixed(2).replace(/\.00$/, '').replace('.', '٫');
    return `${toFaDigits(b)} میلیارد تومان`;
  }
  return formatToman(n);
}

function getPaymentBadgeMeta(order) {
  const key = String(order?.paymentMethod || '').trim().toLowerCase();
  const label = PAYMENT_METHODS[key] || String(order?.paymentLabel || '').trim();
  if (!label) return null;
  if (key.includes('torob') || label.includes('ترب')) return { label: 'ترب‌پی', cls: 'pay-pill-torob' };
  if (key.includes('snap') || label.includes('اسنپ')) return { label: 'اسنپ‌پی', cls: 'pay-pill-snapp' };
  if (key.includes('digi') || label.includes('دیجی')) return { label: 'دیجی‌پی', cls: 'pay-pill-digi' };
  if (key === 'deposit' || label.includes('بیعانه')) return { label: 'بیعانه', cls: 'pay-pill-deposit' };
  if (key === 'card' || label.includes('کارت')) return { label: 'کارت‌به‌کارت', cls: 'pay-pill-card' };
  return { label, cls: 'pay-pill-card' };
}

/**
 * اعمال فیلتر از نمای کلی / داشبورد (data-go) پیش از رفتن به تب سفارش‌ها
 */
export function applyOrdersFilterFromOverview(preset = {}) {
  filters.wf = preset.wf || '';
  filters.shipStatus = preset.shipStatus || '';
  filters.query = preset.query || '';
  filters.month = preset.month || '';
  filters.dateFrom = preset.dateFrom || '';
  filters.dateTo = preset.dateTo || '';
  filters.seller = preset.seller || '';
  filters.supplier = preset.supplier || '';
  filters.tag = preset.tag || '';
  filters.onlyFlagged = Boolean(preset.onlyFlagged);
  filters.onlyDeposit = Boolean(preset.onlyDeposit);
  filters.showArchived = Boolean(preset.showArchived);
  filters.limit = PAGE_SIZE;
}

function getEnrichedOrders(state) {
  return ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev).enriched;
}

function getFilteredOrders(enriched, roleState = null) {
  const cState = ensureOrdCaseState(roleState);
  const q = normalizeCaseQuery(filters.query || cState.query);
  const showArchived = filters.showArchived;
  const wf = filters.wf;
  const shipStatus = filters.shipStatus;
  const month = filters.month;
  const dateFrom = filters.dateFrom || cState.dateFrom;
  const dateTo = filters.dateTo || cState.dateTo;
  const dateField = cState.dateField === 'ship' ? 'ship' : 'order';
  const activeOnly = Boolean(cState.activeOnly);
  const nameSet = Array.isArray(cState.names) && cState.names.length
    ? new Set(cState.names.map((n) => normalizeCaseQuery(n)).filter(Boolean))
    : null;
  const nowMs = Date.now();
  const seller = filters.seller;
  const supplier = filters.supplier;
  const tag = filters.tag;
  const followup = filters.followup;
  const color = filters.color;
  const size = filters.size;
  const payment = filters.payment;
  const onlyDeposit = filters.onlyDeposit;
  const onlyFlagged = filters.onlyFlagged;

  const filtered = [];
  let totalAmount = 0;

  for (let i = 0; i < enriched.length; i += 1) {
    const o = enriched[i];
    if (roleState && !isCaseVisibleToUser(o, roleState)) continue;
    if (Boolean(o.archived) !== showArchived) continue;
    if (activeOnly && !isOrderActive(o, nowMs)) continue;
    if (wf && o.ws !== wf) continue;
    if (shipStatus && o.shipStatus !== shipStatus) continue;
    if (month && o.month !== month) continue;
    if (dateFrom || dateTo) {
      const cmpDate = dateField === 'ship' ? toJalaliDateKey(getShipDateRaw(o)) : (o.date || '');
      if (!cmpDate) continue;
      if (dateFrom && cmpDate < dateFrom) continue;
      if (dateTo && cmpDate > dateTo) continue;
    }
    if (nameSet) {
      const cN = normalizeCaseQuery(o.customerName || '');
      const sN = normalizeCaseQuery(o.seller || '');
      if (!nameSet.has(cN) && !nameSet.has(sN)) continue;
    }
    if (seller && o.seller !== seller) continue;
    const ordLines = supplier || color || size || q ? deriveOrderLines(o) : null;
    if (supplier) {
      const supMatch =
        o.sups.includes(supplier) ||
        o.supplier === supplier ||
        ordLines.some((ln) => ln.supplier === supplier);
      if (!supMatch) continue;
    }
    if (tag && !o.tags.includes(tag)) continue;
    if (followup && (o.manualNote?.s || '') !== followup) continue;
    if (color) {
      const colorMatch =
        ordLines.length > 1
          ? ordLines.some((ln) => String(ln.color || '') === color)
          : (o.color === color || ordLines.some((ln) => String(ln.color || '') === color));
      if (!colorMatch) continue;
    }
    if (size) {
      const sizeMatch =
        ordLines.length > 1
          ? ordLines.some((ln) => String(ln.size || '') === size)
          : (String(o.size || '') === size || ordLines.some((ln) => String(ln.size || '') === size));
      if (!sizeMatch) continue;
    }
    if (payment && o.paymentMethod !== payment) continue;
    if (
      onlyDeposit &&
      !(
        o.paymentMethod === 'deposit' ||
        Boolean(o.om?.dpo) ||
        ((o.deposit || 0) > 0 && (o.deposit || 0) < o.amountToman)
      )
    ) {
      continue;
    }
    if (onlyFlagged && !o.flagged) continue;
    if (q) {
      let hay = o._searchHay;
      if (hay === undefined) {
        const lineHay = (ordLines || deriveOrderLines(o))
          .map((ln) => `${ln.name || ''} ${ln.color || ''} ${ln.size || ''} ${ln.supplier || ''}`)
          .join(' ');
        hay = normalizePersian(
          `${o.oc} ${o.cc} ${o.customerName || ''} ${o.phone || ''} ${o.displayPhone || ''} ${o.city || ''} ${o.address || ''} ${o.product || ''} ${lineHay} ${o.parcel?.barcode || o.barcode || ''} ${o.seller || ''} ${o.sups.join(' ')} ${o.manualNote?.t || o.notes || ''}`
        );
        o._searchHay = hay;
      }
      if (!hay.includes(q)) continue;
    }
    filtered.push(o);
    totalAmount += o.amountToman || 0;
  }

  filtered.sort((a, b) => {
    const ad = a.date || '';
    const bd = b.date || '';
    if (filters.sort === 'unshipped_first') {
      const aUn = a.shipStatus === 'unshipped' || a.shipStatus === 'suspicious' ? 0 : 1;
      const bUn = b.shipStatus === 'unshipped' || b.shipStatus === 'suspicious' ? 0 : 1;
      if (aUn !== bUn) return aUn - bUn;
      return bd > ad ? 1 : bd < ad ? -1 : 0;
    }
    if (filters.sort === 'oldest') {
      if (ad !== bd) return ad < bd ? -1 : 1;
      return (a.oc || 0) - (b.oc || 0);
    }
    if (filters.sort === 'amount_desc') {
      return (b.amountToman || 0) - (a.amountToman || 0);
    }
    if (filters.sort === 'name_asc') {
      return String(a.customerName || '').localeCompare(String(b.customerName || ''), 'fa');
    }
    if (bd !== ad) return bd > ad ? 1 : -1;
    return (b.oc || 0) - (a.oc || 0);
  });

  filtered._totalAmount = totalAmount;
  return filtered;
}

function getActiveFilterChips() {
  const chips = [];
  if (filters.wf) chips.push({ key: 'wf', label: `وضعیت کاری: ${WORK_STATUSES[filters.wf]?.label || filters.wf}` });
  if (filters.shipStatus) chips.push({ key: 'shipStatus', label: `وضعیت ارسال: ${SHIP_STATUSES[filters.shipStatus]?.label || filters.shipStatus}` });
  if (filters.month) chips.push({ key: 'month', label: `ماه: ${displayJalali(filters.month)}` });
  if (filters.dateFrom) chips.push({ key: 'dateFrom', label: `از: ${displayJalali(filters.dateFrom)}` });
  if (filters.dateTo) chips.push({ key: 'dateTo', label: `تا: ${displayJalali(filters.dateTo)}` });
  if (filters.seller) chips.push({ key: 'seller', label: `فروشنده: ${filters.seller}` });
  if (filters.supplier) chips.push({ key: 'supplier', label: `تأمین‌کننده: ${filters.supplier}` });
  if (filters.tag) chips.push({ key: 'tag', label: `برچسب: ${filters.tag}` });
  if (filters.followup) chips.push({ key: 'followup', label: `پیگیری: ${FOLLOWUP_STATUSES[filters.followup]?.label || filters.followup}` });
  if (filters.color) chips.push({ key: 'color', label: `رنگ: ${filters.color}` });
  if (filters.size) chips.push({ key: 'size', label: `سایز: ${filters.size}` });
  if (filters.payment) chips.push({ key: 'payment', label: `پرداخت: ${PAYMENT_METHODS[filters.payment] || filters.payment}` });
  if (filters.onlyDeposit) chips.push({ key: 'onlyDeposit', label: 'فقط بیعانه' });
  if (filters.onlyFlagged) chips.push({ key: 'onlyFlagged', label: '★ فقط نشان‌شده‌ها' });
  if (filters.showArchived) chips.push({ key: 'showArchived', label: '🗄️ بایگانی‌شده‌ها' });
  return chips;
}

export function renderOrdersView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canManual = can(role, 'o.manual') || can(role, 'orders.create');
  const canImport = can(role, 'o.import') || can(role, 'orders.create');
  const canEdit = can(role, 'o.edit') || can(role, 'orders.edit');
  const canFlag = can(role, 'o.flag');
  const canFilter = can(role, 'o.filter');
  const canPayFilter = can(role, 'o.payf');
  const canExport = can(role, 'o.export');
  const canCopy = can(role, 'o.copy');
  const canPrint = can(role, 'o.print');
  const canSms = can(role, 'o.sms') || can(role, 'orders.message');

  const cachedBundle = ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev);
  const enrichedAll = cachedBundle.enriched;
  const wsCounts = filters.showArchived ? cachedBundle.wsCountsArchived : cachedBundle.wsCountsActive;
  const months = cachedBundle.months;
  const caseState = ensureOrdCaseState(role);
  const list = getFilteredOrders(enrichedAll, role);
  const visible = list.slice(0, filters.limit);
  const totalAmount = list._totalAmount ?? 0;
  const activeChips = getActiveFilterChips();
  const accSnapView = (() => { try { return accRepo.getData() || {}; } catch { return {}; } })();
  const filterDirRes = seedSupplierDirectory({
    currentDirectory: state.lists?.supplierDirectory || [],
    accSuppliers: accSnapView.suppliers || [],
    listsSuppliers: state.lists?.suppliers || [],
    orders: state.orders || [],
    catalog: accSnapView.productCatalog || [],
  });
  const filterSuppliers = filterDirRes.directory
    .filter((e) => e.active || (filters.supplier && normalizeSupplierKey(e.name) === normalizeSupplierKey(filters.supplier)))
    .map((e) => e.name);
  if (filters.supplier && !filterSuppliers.some((nm) => normalizeSupplierKey(nm) === normalizeSupplierKey(filters.supplier))) {
    filterSuppliers.push(filters.supplier);
  }

  // محاسبه تنبل سطح مشتری فقط برای ردیف‌های دیده‌شده (۴۰ ردیف) با استفاده از نقشه کش‌شده
  const customerTierCache = new Map();
  const ordersByCustomer = cachedBundle.ordersByCustomer;
  const custOwnersByPhone = new Map();
  for (const c of state.customers || []) {
    if (!c || c.archived) continue;
    const p = toCanonicalPhone(c.phone);
    if (p) custOwnersByPhone.set(p, (custOwnersByPhone.get(p) || 0) + 1);
  }
  const getTierForOrder = (ord) => {
    if (!ord.customerId && (ord.customerConflict || (ord.canonicalPhone && (custOwnersByPhone.get(ord.canonicalPhone) || 0) > 1))) {
      return calculateCustomerTier([ord]);
    }
    const key = ord.customerId ? `id_${ord.customerId}` : (ord.canonicalPhone || (ord.cc ? `cc_${ord.cc}` : ''));
    if (!key) return calculateCustomerTier([ord]);
    let tier = customerTierCache.get(key);
    if (!tier) {
      const ords = ordersByCustomer.get(key);
      tier = calculateCustomerTier(ords && ords.length ? ords : [ord]);
      customerTierCache.set(key, tier);
    }
    return tier;
  };

  const viewMode = getSavedViewMode('orders', 'c');
  filters.viewMode = viewMode;
  const crmOmMap = crmRepo.getData().om || {};
  const accSnap = accRepo.getData();
  const accFinMap = accSnap.orderFin || {};
  const payOpts = { platformConfigs: accSnap.platformConfigs || null, settings: accSnap.settings || null };
  const getPayForOrder = (ord) =>
    calculateOrderPaymentStatus(ord, crmOmMap[ord.id] || {}, accFinMap[ord.id] || null, payOpts);

  let delayedUnshippedCnt = 0;
  let suspiciousCnt = 0;
  let depositUnpaidCnt = 0;
  for (let i = 0; i < enrichedAll.length; i += 1) {
    const o = enrichedAll[i];
    if (o.archived || o.ws === 'cancelled') continue;
    if (o.shipStatus === 'suspicious') suspiciousCnt += 1;
    else if (o.shipStatus !== 'shipped' && o.shipStatus !== 'hist') {
      const age = computeOrderDelayDays(o.date);
      if (age !== null && age >= 3) delayedUnshippedCnt += 1;
    }
    const p = getPayForOrder(o);
    if (p.hasRemaining) depositUnpaidCnt += 1;
  }
  const pendingLinkOrdersCnt = (state.linkOrders || []).filter((x) => x && x.status === 'pending' && !x.importedOrderId).length;
  const ordAlerts = [];
  if (delayedUnshippedCnt > 0) {
    ordAlerts.push({ level: 'bad', text: `${faNumber(delayedUnshippedCnt)} سفارش ارسال‌نشده با تأخیر ۳ روز و بیشتر`, attrs: 'data-ord-alert="delayed"' });
  }
  if (suspiciousCnt > 0) {
    ordAlerts.push({ level: 'warn', text: `${faNumber(suspiciousCnt)} سفارش نیازمند بررسی مرسوله / بارکد`, attrs: 'data-ord-alert="suspicious"' });
  }
  if (pendingLinkOrdersCnt > 0) {
    ordAlerts.push({ level: 'warn', text: `${faNumber(pendingLinkOrdersCnt)} سفارش لینکی در انتظار تأیید و ثبت`, attrs: 'data-ord-alert="links"' });
  }
  if (depositUnpaidCnt > 0) {
    ordAlerts.push({ level: 'info', text: `${faNumber(depositUnpaidCnt)} سفارش دارای مانده تسویه‌نشده`, attrs: 'data-ord-alert="deposit"' });
  }

  const DATE_PRESETS = [
    { key: 'today', label: 'امروز' },
    { key: 'yesterday', label: 'دیروز' },
    { key: '7d', label: '۷ روز اخیر' },
    { key: '30d', label: '۳۰ روز اخیر' },
    { key: 'this_month', label: 'این ماه' },
    { key: 'prev_month', label: 'ماه قبل' },
    { key: 'this_year', label: 'امسال' },
  ];

  root.innerHTML = `
    <section class="panel stack ord-controls-panel">
      <div class="ord-top-head">
        <div class="ord-top-title">
          <h3>🛍️ سفارش‌ها</h3>
          <span class="ord-top-stat">${faNumber(list.length)} سفارش · <strong class="toman-amt">${formatCompactTomanSummary(totalAmount)}</strong></span>
        </div>
        <div class="ord-top-actions">
          ${canManual ? '<button type="button" class="btn btn-primary btn-xs" id="manualb">＋ سفارش</button>' : ''}
          ${canImport ? '<button type="button" class="btn btn-gold btn-xs desk-only-btn" id="ord-import-xlsx-btn">📥 اکسل</button>' : ''}
          ${canSms ? '<button type="button" class="btn btn-xs desk-only-btn" id="ord-barcode-queue-btn">📲 بارکد</button>' : ''}
          <button type="button" class="btn btn-xs ${filters.showMoreMenu ? 'btn-primary' : ''}" id="ord-more-btn" aria-label="منوی بیشتر">⋮</button>
        </div>
      </div>

      ${
        filters.showMoreMenu
          ? `<div class="ord-more-grid">
              ${canImport ? '<button type="button" class="ord-more-tile mob-only-tile" id="ord-mob-import-xlsx"><span>📥</span><span>ورود اکسل</span></button>' : ''}
              ${canSms ? '<button type="button" class="ord-more-tile mob-only-tile" id="ord-mob-barcode-queue"><span>📲</span><span>صف بارکد</span></button>' : ''}
              ${canExport ? '<button type="button" class="ord-more-tile" id="ord-export-csv-btn"><span>📊</span><span>خروجی اکسل</span></button>' : ''}
              ${canCopy ? '<button type="button" class="ord-more-tile" id="ord-copy-excel-btn"><span>📋</span><span>کپی اکسل</span></button>' : ''}
              ${canExport ? '<button type="button" class="ord-more-tile" id="ord-share-btn"><span>📤</span><span>اشتراک گزارش</span></button>' : ''}
              ${canPrint ? '<button type="button" class="ord-more-tile" id="ord-print-btn"><span>🖨️</span><span>چاپ / PDF</span></button>' : ''}
              <button type="button" class="ord-more-tile ${filters.onlyFlagged ? 'is-active-gold' : ''}" id="ord-flag-btn"><span>★</span><span>نشان‌شده‌ها</span></button>
              <button type="button" class="ord-more-tile ${filters.showArchived ? 'is-active' : ''}" id="ord-arch-btn"><span>🗄️</span><span>بایگانی‌شده‌ها</span></button>
              ${canSms ? '<button type="button" class="ord-more-tile" id="ord-bulk-msg-btn"><span>📨</span><span>پیام انبوه</span></button>' : ''}
            </div>`
          : ''
      }

      <!-- منوی کشویی وضعیت کاری و بازه تاریخ سریع برای موبایل (بدون نیاز به اسکرول افقی طولانی) -->
      <div class="ord-mob-dropdowns">
        <select class="select mob-dropdown-select" id="ord-mob-wf-select" aria-label="فیلتر وضعیت کاری سفارش">
          <option value="" ${!filters.wf ? 'selected' : ''}>همه وضعیت‌ها (${faNumber(wsCounts.all)})</option>
          ${Object.values(WORK_STATUSES)
            .map((w) => `<option value="${esc(w.key)}" ${filters.wf === w.key ? 'selected' : ''}>${esc(w.label)} (${faNumber(wsCounts[w.key] || 0)})</option>`)
            .join('')}
        </select>
        <select class="select mob-dropdown-select" id="ord-mob-date-select" aria-label="بازه تاریخ سریع سفارش‌ها">
          <option value="" ${!filters.datePreset ? 'selected' : ''}>📅 همه تاریخ‌ها</option>
          ${DATE_PRESETS.map(
            (p) => `<option value="${esc(p.key)}" ${filters.datePreset === p.key ? 'selected' : ''}>${esc(p.label)}</option>`
          ).join('')}
        </select>
      </div>

      <!-- نوار وضعیت کاری فشرده (دسکتاپ) -->
      <div class="chip-bar ord-compact-chips desk-only-chips" id="ord-wf-bar">
        <button type="button" class="chip ${!filters.wf ? 'active' : ''}" data-wf="">
          همه (${faNumber(wsCounts.all)})
        </button>
        ${Object.values(WORK_STATUSES)
          .map((w) => {
            const cnt = wsCounts[w.key] || 0;
            return `<button type="button" class="chip ${filters.wf === w.key ? 'active' : ''}" data-wf="${esc(w.key)}">
              ${esc(w.label)} (${faNumber(cnt)})
            </button>`;
          })
          .join('')}
      </div>

      <!-- جستجو (#q)، ماه (#month) و فیلتر پیشرفته (#advbtn) -->
      <div class="ord-filter-bar">
        <input
          type="search"
          class="input ord-search-input"
          id="q"
          placeholder="جستجو با نام، تلفن، محصول، بارکد یا کد سفارش..."
          value="${esc(filters.query)}"
        />
        <div class="ord-filter-subrow">
          <select class="select" id="month" aria-label="فیلتر ماه">
            <option value="">همه ماه‌ها</option>
            ${months.map((m) => `<option value="${esc(m)}" ${filters.month === m ? 'selected' : ''}>${displayJalali(m)}</option>`).join('')}
          </select>
          ${
            canFilter
              ? `<button type="button" class="btn btn-sm ${filters.showAdvanced ? 'btn-primary' : ''}" id="advbtn">${filters.showAdvanced ? 'بستن فیلتر' : '⚙️ فیلتر پیشرفته'}</button>`
              : ''
          }
        </div>
      </div>

      <!-- چیپ‌های سریع بازه تاریخ (دسکتاپ) -->
      <div class="ord-date-presets desk-only-chips" role="group" aria-label="بازه تاریخ سریع">
        ${DATE_PRESETS.map(
          (p) => `<button type="button" class="ord-date-chip ${filters.datePreset === p.key ? 'active' : ''}" data-date-preset="${esc(p.key)}">${esc(p.label)}</button>`
        ).join('')}
      </div>

      ${
        filters.showAdvanced && canFilter
          ? `<div class="filter-grid ord-adv-grid">
              <div class="field">
                <label for="f-seller">فروشنده</label>
                <select class="select" id="f-seller">
                  <option value="">همه</option>
                  ${state.lists.sellers.map((s) => `<option value="${esc(s)}" ${filters.seller === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-supplier">تأمین‌کننده</label>
                <select class="select" id="f-supplier">
                  <option value="">همه</option>
                  ${filterSuppliers.map((s) => `<option value="${esc(s)}" ${filters.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-tag">نیاز به بررسی</label>
                <select class="select" id="f-tag">
                  <option value="">همه</option>
                  ${REVIEW_TAGS.map((t) => `<option value="${esc(t)}" ${filters.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-fup">پیگیری دستی</label>
                <select class="select" id="f-fup">
                  <option value="">همه</option>
                  ${Object.entries(FOLLOWUP_STATUSES)
                    .filter(([k]) => Boolean(k))
                    .map(([k, m]) => `<option value="${esc(k)}" ${filters.followup === k ? 'selected' : ''}>${esc(m.label)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-color">رنگ</label>
                <select class="select" id="f-color">
                  <option value="">همه</option>
                  ${state.lists.colors.map((c) => `<option value="${esc(c)}" ${filters.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-size">سایز</label>
                <select class="select" id="f-size">
                  <option value="">همه</option>
                  ${state.lists.sizes.map((sz) => `<option value="${esc(sz)}" ${filters.size === sz ? 'selected' : ''}>${faNumber(sz)}</option>`).join('')}
                </select>
              </div>
              ${
                canPayFilter
                  ? `<div class="field">
                      <label for="f-payment">روش پرداخت</label>
                      <select class="select" id="f-payment">
                        <option value="">همه</option>
                        ${Object.entries(PAYMENT_METHODS).map(([k, lbl]) => `<option value="${esc(k)}" ${filters.payment === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
                      </select>
                    </div>`
                  : ''
              }
              <div class="field">
                <label for="f-sort">مرتب‌سازی</label>
                <select class="select" id="f-sort">
                  <option value="newest" ${filters.sort === 'newest' ? 'selected' : ''}>جدیدترین</option>
                  <option value="unshipped_first" ${filters.sort === 'unshipped_first' ? 'selected' : ''}>ارسال‌نشده‌ها اول</option>
                  <option value="oldest" ${filters.sort === 'oldest' ? 'selected' : ''}>قدیمی‌ترین</option>
                  <option value="amount_desc" ${filters.sort === 'amount_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
                  <option value="name_asc" ${filters.sort === 'name_asc' ? 'selected' : ''}>نام مشتری (الفبا)</option>
                </select>
              </div>
              <div class="field">
                <label for="f-from">از تاریخ</label>
                <div class="ord-date-input-wrap">
                  <input class="input ltr" id="f-from" placeholder="1405/01/01" value="${esc(filters.dateFrom)}" / data-jalali-date>
                  <button type="button" class="btn btn-xs" data-jalali-trigger="f-from" aria-label="انتخاب تاریخ شروع">📅</button>
                </div>
              </div>
              <div class="field">
                <label for="f-to">تا تاریخ</label>
                <div class="ord-date-input-wrap">
                  <input class="input ltr" id="f-to" placeholder="1405/12/29" value="${esc(filters.dateTo)}" / data-jalali-date>
                  <button type="button" class="btn btn-xs" data-jalali-trigger="f-to" aria-label="انتخاب تاریخ پایان">📅</button>
                </div>
              </div>
              ${
                canPayFilter
                  ? `<div class="field ord-adv-full">
                      <label class="ord-dep-check"><input type="checkbox" id="f-dep" ${filters.onlyDeposit ? 'checked' : ''} /> فقط سفارش‌های بیعانه‌ای</label>
                    </div>`
                  : ''
              }
            </div>`
          : ''
      }

      ${
        activeChips.length
          ? `<div class="ord-active-chips">
              ${activeChips
                .map((c) => `<button type="button" class="pill pill-info" data-clear-filter="${esc(c.key)}">${esc(c.label)} ✕</button>`)
                .join('')}
              <button type="button" class="btn btn-xs" id="ord-clear-all-filters">پاک‌سازی همه</button>
            </div>`
          : ''
      }
    </section>

    ${renderSectionAlertsHtml(ordAlerts, 'هشدار سفارش‌ها')}

    <!-- نوار خلاصه و تغییر نما (کارت / فهرست) دقیقاً مثل نسخه old -->
    <div class="ord-summary-strip">
      <div class="ord-summary-text">
        <strong>${faNumber(list.length)} سفارش</strong>
        <span class="muted toman-amt">، ${formatCompactTomanSummary(totalAmount)}</span>
      </div>
      ${renderViewToggleHtml('orders', viewMode)}
    </div>

    ${renderCaseToolbarHtml({ idPrefix: 'ord-ctb', state: caseState, resultCount: list.length })}

    <section id="ord-list-area" class="stack">
      ${
        !visible.length
          ? `<div class="panel empty-state">
               <strong>سفارشی با این فیلتر پیدا نشد.</strong>
               <span class="small">فیلترها را پاک کنید یا یک سفارش جدید ثبت نمایید.</span>
             </div>`
          : viewMode === 'c'
            ? `<div class="u-card-grid">${visible.map((o) => renderOrderCard(o, { canEdit, canFlag, canSms, tierInfo: getTierForOrder(o), payStatus: getPayForOrder(o), carriersList: state.settings?.carriers || [] })).join('')}</div>`
            : renderOrdersCompactList(visible, { canEdit, canFlag, canSms, getTierForOrder, getPayForOrder, carriersList: state.settings?.carriers || [] })
      }
      ${renderLoadMoreFooter({
        buttonId: 'ord-load-more',
        shown: visible.length,
        total: list.length,
        step: PAGE_SIZE,
        btnClass: 'btn btn-primary',
        wrapClass: 'toolbar justify-center',
      })}
    </section>
  `;

  attachJalaliPickers(root);

  // Toolbar bindings
  root.querySelector('#manualb')?.addEventListener('click', () => openOrderFormModal(ctx));
  root.querySelector('#ord-import-xlsx-btn')?.addEventListener('click', () => openExcelImportModal(ctx));
  root.querySelector('#ord-mob-import-xlsx')?.addEventListener('click', () => openExcelImportModal(ctx));
  root.querySelector('#ord-bulk-msg-btn')?.addEventListener('click', () => ctx.actions.openBulkMessaging?.());
  root.querySelector('#ord-barcode-queue-btn')?.addEventListener('click', () => openBarcodeQueueModal(ctx));
  root.querySelector('#ord-mob-barcode-queue')?.addEventListener('click', () => openBarcodeQueueModal(ctx));
  root.querySelector('#ord-more-btn')?.addEventListener('click', () => {
    filters.showMoreMenu = !filters.showMoreMenu;
    if (filters.showMoreMenu) pushOverlayHistory('ord-more');
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-export-csv-btn')?.addEventListener('click', () => {
    exportOrdersToCsv(list);
    showToast('فایل اکسل (CSV ایمن) مطابق فیلتر فعلی دانلود شد.', 'ok');
  });
  root.querySelector('#ord-copy-excel-btn')?.addEventListener('click', async () => {
    const ok = await copyOrdersForExcel(list);
    showToast(ok ? 'جدول سفارش‌ها برای چسباندن در اکسل کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
  });
  root.querySelector('#ord-share-btn')?.addEventListener('click', async () => {
    try {
      const res = await shareOrdersSummary(list);
      showToast(res.shared ? 'گزارش به اشتراک گذاشته شد.' : 'گزارش کپی شد و آماده ارسال است.', 'ok');
    } catch {
      showToast('اشتراک‌گذاری لغو شد.', 'warn');
    }
  });
  root.querySelector('#ord-print-btn')?.addEventListener('click', () => printOrdersReport(list));

  bindViewToggleEvents(root, 'orders', (nextMode) => {
    filters.viewMode = nextMode;
    renderOrdersView(root, ctx);
  });

  root.querySelectorAll('[data-ord-alert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.ordAlert;
      const bar = btn.closest('details.acc-alerts-bar');
      if (bar) bar.open = false;
      if (kind === 'links') {
        openLinkOrdersModalImpl(ctx);
        return;
      }
      applyOrdersFilterFromOverview({});
      if (kind === 'delayed') {
        filters.shipStatus = 'unshipped';
        filters.sort = 'unshipped_first';
      } else if (kind === 'suspicious') {
        filters.shipStatus = 'suspicious';
      } else if (kind === 'deposit') {
        filters.onlyDeposit = true;
      }
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#ord-mob-wf-select')?.addEventListener('change', (e) => {
    filters.wf = e.target.value || '';
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  root.querySelector('#ord-mob-date-select')?.addEventListener('change', (e) => {
    const key = e.target.value || '';
    if (!key) {
      filters.datePreset = '';
      filters.dateFrom = '';
      filters.dateTo = '';
      filters.month = '';
    } else {
      filters.datePreset = key;
      const range = computeDatePresetRange(key);
      filters.dateFrom = range.dateFrom;
      filters.dateTo = range.dateTo;
      filters.month = range.month;
    }
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  root.querySelectorAll('#ord-wf-bar [data-wf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filters.wf = btn.dataset.wf;
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#advbtn')?.addEventListener('click', () => {
    filters.showAdvanced = !filters.showAdvanced;
    if (filters.showAdvanced) pushOverlayHistory('ord-adv');
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-flag-btn')?.addEventListener('click', () => {
    filters.onlyFlagged = !filters.onlyFlagged;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-arch-btn')?.addEventListener('click', () => {
    filters.showArchived = !filters.showArchived;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  const qInput = root.querySelector('#q');
  qInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(ordersSearchTimer);
    ordersSearchTimer = setTimeout(() => {
      filters.query = val;
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
      const next = root.querySelector('#q');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, SEARCH_DEBOUNCE_MS);
  });

  root.querySelectorAll('[data-date-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.datePreset || '';
      if (filters.datePreset === key) {
        filters.datePreset = '';
        filters.dateFrom = '';
        filters.dateTo = '';
        filters.month = '';
      } else {
        filters.datePreset = key;
        const range = computeDatePresetRange(key);
        filters.dateFrom = range.dateFrom;
        filters.dateTo = range.dateTo;
        filters.month = range.month;
      }
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#month')?.addEventListener('change', (e) => {
    filters.month = e.target.value;
    filters.datePreset = '';
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  const bindSelect = (sel, key) => {
    root.querySelector(sel)?.addEventListener('change', (e) => {
      filters[key] = e.target.value;
      if (key === 'dateFrom' || key === 'dateTo') filters.datePreset = '';
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  };
  bindSelect('#f-seller', 'seller');
  bindSelect('#f-supplier', 'supplier');
  bindSelect('#f-tag', 'tag');
  bindSelect('#f-fup', 'followup');
  bindSelect('#f-color', 'color');
  bindSelect('#f-size', 'size');
  bindSelect('#f-payment', 'payment');
  bindSelect('#f-sort', 'sort');
  bindSelect('#f-from', 'dateFrom');
  bindSelect('#f-to', 'dateTo');

  root.querySelector('#f-dep')?.addEventListener('change', (e) => {
    filters.onlyDeposit = e.target.checked;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  root.querySelectorAll('[data-clear-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.clearFilter;
      if (k === 'onlyDeposit' || k === 'onlyFlagged' || k === 'showArchived') filters[k] = false;
      else filters[k] = '';
      if (k === 'month' || k === 'dateFrom' || k === 'dateTo') filters.datePreset = '';
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#ord-clear-all-filters')?.addEventListener('click', () => {
    applyOrdersFilterFromOverview({});
    filters.datePreset = '';
    filters.color = '';
    filters.size = '';
    filters.payment = '';
    filters.followup = '';
    ordCaseState = createDefaultCaseFilterState();
    saveCaseFilterState('orders', ordCaseUserKey, ordCaseState);
    renderOrdersView(root, ctx);
  });

  bindCaseToolbar({
    root,
    idPrefix: 'ord-ctb',
    state: caseState,
    orders: enrichedAll,
    sellers: state.lists?.sellers || [],
    onChange: (next) => {
      ordCaseState = next;
      filters.query = next.query || '';
      filters.sort = next.sort || 'newest';
      filters.datePreset = next.datePreset || '';
      filters.dateFrom = next.dateFrom || '';
      filters.dateTo = next.dateTo || '';
      if (filters.datePreset || filters.dateFrom || filters.dateTo) filters.month = '';
      filters.limit = PAGE_SIZE;
      saveCaseFilterState('orders', ordCaseUserKey, next);
      renderOrdersView(root, ctx);
    },
    onClearAll: () => {
      applyOrdersFilterFromOverview({});
      filters.datePreset = '';
      filters.color = '';
      filters.size = '';
      filters.payment = '';
      filters.followup = '';
      ordCaseState = createDefaultCaseFilterState();
      saveCaseFilterState('orders', ordCaseUserKey, ordCaseState);
      renderOrdersView(root, ctx);
    },
  });

  bindProgressiveList({
    root,
    buttonSelector: '#ord-load-more',
    items: list,
    initialShown: visible.length,
    step: PAGE_SIZE,
    onLimitChange: (nextLimit) => {
      filters.limit = nextLimit;
    },
    onAppendSlice: (slice) => {
      const area = root.querySelector('#ord-list-area');
      if (!area) return;
      if (viewMode === 'c') {
        const cardsHtml = slice
          .map((o) =>
            renderOrderCard(o, {
              canEdit,
              canFlag,
              canSms,
              tierInfo: getTierForOrder(o),
              payStatus: getPayForOrder(o),
              carriersList: state.settings?.carriers || [],
            })
          )
          .join('');
        area.querySelector('.u-card-grid')?.insertAdjacentHTML('beforeend', cardsHtml);
      } else {
        const compactRowsHtml = slice
          .map((o) => renderOrderCompactRow(o, { getPayForOrder }))
          .join('');
        area.querySelector('.u-list-mobile-cards')?.insertAdjacentHTML('beforeend', compactRowsHtml);
        const rowsHtml = slice
          .map((o) => renderOrderTableRow(o, { canSms, getPayForOrder }))
          .join('');
        area.querySelector('.u-list-desktop-table tbody')?.insertAdjacentHTML('beforeend', rowsHtml);
      }
    },
  });

  // رویدادهای کارت‌ها و ردیف‌ها: کلیک روی کارت جزئیات را باز می‌کند، کلیک روی دکمه/select نه!
  const listArea = root.querySelector('#ord-list-area');
  listArea?.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-ws]');
    if (!sel) return;
    e.stopPropagation();
    const id = sel.dataset.ws;
    const nextWs = sel.value;

    const beforeState = ctx.store.getState();
    const targetBefore = beforeState.orders.find((x) => x.id === id);
    const canonPhone = targetBefore ? toCanonicalPhone(targetBefore.phone) : '';
    const omBefore = crmRepo.getData().om || {};
    const custOrdersBefore = canonPhone
      ? beforeState.orders.filter((o) => !o.archived && toCanonicalPhone(o.phone) === canonPhone)
      : [];
    const tierBefore = custOrdersBefore.length
      ? calculateCustomerTier(custOrdersBefore, { omMap: omBefore })
      : null;

    ordersMetaRepo.setOm(id, { ws: nextWs });
    ctx.store.update((s) => {
      const t = s.orders.find((x) => x.id === id);
      if (t) {
        if (nextWs === 'cancelled') t.status = 'cancelled';
        else if (nextWs === 'sent') t.status = 'shipped';
        else if (nextWs === 'transit') t.status = 'packing';
        else t.status = 'pending';
        t.updatedAt = Date.now();
        syncLinkOrderBack(s, t);
      }
    }, `تغییر وضعیت کاری سفارش به ${WORK_STATUSES[nextWs]?.label || nextWs}`);

    if (canonPhone && tierBefore) {
      const afterState = ctx.store.getState();
      const omAfter = crmRepo.getData().om || {};
      const custOrdersAfter = afterState.orders.filter(
        (o) => !o.archived && toCanonicalPhone(o.phone) === canonPhone
      );
      const tierAfter = calculateCustomerTier(custOrdersAfter, { omMap: omAfter });
      if (getTierRank(tierAfter.tier) > getTierRank(tierBefore.tier)) {
        const cName = targetBefore?.customerName || 'مشتری';
        showToast(
          `🎉 تبریک به مدیر! مشتری «${cName}» به سطح ${tierAfter.tier} (${faNumber(tierAfter.points)} امتیاز) ارتقا یافت.`,
          'ok'
        );
        if (afterState.settings?.alerts?.sound !== false) playNotificationChime('order');
        return;
      }
    }
    showToast('وضعیت کاری ذخیره شد.', 'ok');
  });

  listArea?.addEventListener('click', async (e) => {
    if (e.target.closest('select, a, [data-tier-breakdown]')) return;

    const btn = e.target.closest('[data-ord-act]');
    if (btn) {
      e.stopPropagation();
      const act = btn.dataset.ordAct;
      const id = btn.dataset.id;
      const raw = ctx.store.getState().orders.find((o) => o.id === id);
      if (!raw) return;
      const enriched = ordersMetaRepo.enrichOrder(raw);
      if (act === 'message') openMessageCenterModal(ctx, { order: enriched });
      else if (act === 'copy-addr') {
        const addrText = [enriched.customerName, enriched.displayPhone || enriched.phone, enriched.city, enriched.address, enriched.postal_code ? `کدپستی: ${enriched.postal_code}` : '']
          .filter(Boolean)
          .join(' — ');
        const ok = await copyToClipboard(addrText);
        showToast(ok ? 'آدرس مشتری کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      } else if (act === 'copy-bc') {
        const bc = enriched.parcel?.barcode || enriched.barcode || '';
        if (!bc) return;
        const ok = await copyToClipboard(bc);
        showToast(ok ? `بارکد ${bc} کپی شد.` : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      } else if (act === 'flag') {
        const next = ordersMetaRepo.toggleFlag(id, enriched.flagged);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === id);
          if (t) t.flagged = next;
        });
      }
      return;
    }

    const card = e.target.closest('[data-id]');
    if (card) {
      openOrderDetailModal(ctx, card.dataset.id);
    }
  });
}

function renderOrderCard(o, { canSms, payStatus = null, tierInfo = null, carriersList = null }) {
  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const pay = payStatus || calculateOrderPaymentStatus(o);
  const bc = String(o.parcel?.barcode || o.barcode || '').trim();
  const payBadge = getPaymentBadgeMeta(o);

  const cardTone = pay.cancelled
    ? 'bad'
    : o.shipStatus === 'shipped'
      ? 'ok'
      : o.shipStatus === 'suspicious' || pay.hasRemaining || o.ws === 'transit'
        ? 'warn'
        : 'info';

  const cardLines = deriveDisplayLines(o);
  const prodLine =
    cardLines.length > 1
      ? cardLines
          .map((ln) => {
            const cs = [ln.color ? String(ln.color).trim() : '', ln.size ? faNumber(ln.size) : ''].filter(Boolean).join(' ');
            const q = Number(ln.qty) > 1 ? `×${faNumber(ln.qty)}` : '';
            return [ln.name || 'محصول', cs, q].filter(Boolean).join(' ');
          })
          .join(' + ')
      : [
          o.product || 'محصول ثبت‌نشده',
          (cardLines[0]?.color || o.color) ? String(cardLines[0]?.color || o.color).trim() : '',
          (cardLines[0]?.size || o.size) ? faNumber(cardLines[0]?.size || o.size) : '',
        ]
          .filter(Boolean)
          .join(' ');

  const rawPhone = String(o.displayPhone || o.phone || '').trim();
  const showPhone = rawPhone && rawPhone !== '***' ? rawPhone : '';

  const subMetaParts = [
    showPhone ? `<span class="ltr">${esc(showPhone)}</span>` : '',
    o.cc ? `مشتری ${formatCodeFa(o.cc)}` : '',
    o.date ? displayJalali(o.date) : '',
    o.city ? esc(o.city) : '',
  ].filter(Boolean);

  const tagsHtml =
    Array.isArray(o.tags) && o.tags.length
      ? `<div class="oc-tags-row">
          ${o.tags.map((tg) => `<span class="oc-warn-tag">${esc(tg)}</span>`).join('')}
        </div>`
      : '';

  const linesCardView = renderOrderProductsListHtml(o, {
    compact: true,
    showSummaryHeader: true,
    showBarcode: false,
    wrapperClass: 'oc-lines-list',
  });
  const prodSummaryText = linesCardView.lines.length
    ? (linesCardView.lines.some((l) => l.displayOnly)
      ? `📦 ${faNumber(linesCardView.lines.length)} محصول`
      : `📦 ${faNumber(linesCardView.cov.totalLines)} محصول (${faNumber(linesCardView.cov.shippedLines)} از ${faNumber(linesCardView.cov.totalLines)} ارسال‌شده)`)
    : prodLine;
  const productPriceHtml = `
    <div class="oc-prod-row">
      <span class="oc-prod-title">${esc(prodSummaryText)}</span>
      <strong class="oc-prod-price">${formatToman(pay.gross)}</strong>
    </div>
    ${linesCardView.listHtml}
  `;

  const ordCarrier = bc ? getCarrierById(resolveOrderCarrierId(o), carriersList) : null;
  const footerBadgesHtml = [
    payBadge ? `<span class="oc-pay-pill ${esc(payBadge.cls)}">${esc(payBadge.label)}</span>` : '',
    pay.hasRemaining || pay.status === 'platform_pending'
      ? renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: false })
      : '',
    o.seller ? `<span class="oc-seller-chip">👤 ${esc(o.seller)}</span>` : '',
    bc
      ? `<button type="button" class="oc-bc-chip ltr" data-ord-act="copy-bc" data-id="${esc(o.id)}" title="کپی کد رهگیری (${esc(ordCarrier?.shortLabel || 'پست')})">${esc(ordCarrier?.icon || '📦')} ${esc(ordCarrier?.shortLabel || 'پست')}: ${esc(bc.slice(-8))} 📋</button>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  const quickBtnsHtml = `
    <div class="oc-foot-acts">
      ${showPhone ? contactActionsHtml({ phone: showPhone, name: o.customerName, canMessage: canSms, compact: true }) : ''}
      ${
        canSms
          ? `<button type="button" class="oc-mini-btn is-primary" data-ord-act="message" data-id="${esc(o.id)}" aria-label="ارسال پیام" title="پیام">💬</button>`
          : ''
      }
    </div>
  `;

  return `
    <article class="oc-compact tone-${esc(cardTone)} clickable-row ${o.flagged ? 'is-flagged' : ''}" data-id="${esc(o.id)}">
      <div class="oc-top-row">
        <div class="oc-top-right">
          <span class="oc-code-box">${formatCodeFa(o.oc || o.code)}</span>
          <div class="oc-cust-stack">
            <div class="oc-cust-name-row">
              ${o.flagged ? '<span class="u-star-mark" aria-label="نشان‌شده">★</span>' : ''}
              <strong class="oc-cust-name">${esc(o.customerName)}</strong>
              ${tierInfo && tierInfo.tier !== 'none' ? renderTierBadgeButton(tierInfo, { compact: true, showPoints: false, customerName: o.customerName }) : ''}
            </div>
            ${subMetaParts.length ? `<div class="oc-cust-sub">${subMetaParts.join(' · ')}</div>` : ''}
          </div>
        </div>
        <span class="oc-ship-pill is-${esc(shipMeta.tone)}"><span class="oc-ship-dot" aria-hidden="true"></span>${esc(shipMeta.label)}</span>
      </div>
      ${tagsHtml}
      ${productPriceHtml}
      <div class="oc-foot-row">
        <div class="oc-foot-badges">${footerBadgesHtml}</div>
        ${quickBtnsHtml}
      </div>
    </article>
  `;
}

function renderOrderTableRow(o, { canSms, getPayForOrder = null }) {
  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const pay = getPayForOrder ? getPayForOrder(o) : calculateOrderPaymentStatus(o);
  return `<tr class="clickable-row" data-id="${esc(o.id)}">
    <td>
      <div class="toolbar gap-xs">
        <strong class="u-code-pill">#${formatCodeFa(o.oc || o.code)}</strong>
        <strong>${esc(o.customerName)}</strong>
      </div>
    </td>
    <td>
      <div class="toolbar gap-xs">
        <span>${esc(summarizeOrderProductTitle(deriveDisplayLines(o)) || o.product || 'محصول ثبت‌نشده')}</span>
        <span class="pill pill-${esc(shipMeta.tone)}">${esc(shipMeta.label)}</span>
      </div>
    </td>
    <td>
      <strong>${formatToman(pay.gross)}</strong>
      ${
        pay.hasRemaining || pay.status === 'platform_pending'
          ? `<div class="toolbar gap-xs mt-1">
              ${renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: false })}
            </div>`
          : ''
      }
    </td>
    <td>
      <div class="toolbar gap-xs">
        ${o.displayPhone && String(o.displayPhone).trim() !== '***' && String(o.phone || '').trim() !== '***' ? contactActionsHtml({ phone: o.displayPhone, name: o.customerName, canMessage: canSms, compact: true }) : ''}
        ${canSms ? `<button type="button" class="btn btn-sm btn-primary" data-ord-act="message" data-id="${esc(o.id)}">💬 پیام</button>` : ''}
      </div>
    </td>
  </tr>`;
}

export function renderOrderCompactRow(o, { getPayForOrder = null } = {}) {
  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const pay = getPayForOrder ? getPayForOrder(o) : calculateOrderPaymentStatus(o);
  return `<article class="ord-compact-row clickable-row${o.flagged ? ' is-flagged' : ''}" data-id="${esc(o.id)}">
    <span class="ord-cr-code">#${formatCodeFa(o.oc || o.code)}</span>
    <span class="ord-cr-name">${o.flagged ? '<span class="u-star-mark" aria-label="نشان‌شده">★</span> ' : ''}${esc(o.customerName || 'مشتری')}</span>
    <span class="ord-cr-amount">${formatToman(pay.gross)}</span>
    <span class="pill pill-${esc(shipMeta.tone)} ord-cr-status">${esc(shipMeta.label)}</span>
  </article>`;
}

function renderOrdersCompactList(list, { canSms, getPayForOrder = null }) {
  const mobileRowsHtml = list
    .map((o) => renderOrderCompactRow(o, { getPayForOrder }))
    .join('');

  return `
    <div class="u-list-mobile-cards ord-compact-list">
      ${mobileRowsHtml}
    </div>
    <div class="panel pad-xs u-list-desktop-table">
      <div class="table-wrap">
        <table class="data-table u-list-table">
          <thead>
            <tr>
              <th>شماره و مشتری</th>
              <th>محصول و وضعیت</th>
              <th>مبلغ و تسویه</th>
              <th>عملیات</th>
            </tr>
          </thead>
          <tbody>
            ${list.map((o) => renderOrderTableRow(o, { canSms, getPayForOrder })).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export function openOrderDetailModal(ctx, orderId) {
  openOrderDetailModalUnified(ctx, orderId, {
    onEdit: (id) => openOrderFormModal(ctx, id),
    onMessage: (opts) => openMessageCenterModal(ctx, opts),
  });
}

/**
 * محاسبه قیمت پیش‌فرض خرید و فروش یک محصول:
 * - خرید پیش‌فرض: آخرین قیمت کاتالوگ محصول یا آخرین قیمت خرید ثبت‌شده همان محصول
 * - فروش پیش‌فرض: آخرین قیمت فروش همان محصول (یا قیمت فروش کاتالوگ در صورت نبود سفارش قبلی)
 */
function normalizeProdSearchKey(raw) {
  return normalizePersian(toLatinDigits(String(raw || '').trim()));
}

function isExcludedHistoryOrder(ord) {
  if (!ord || ord.archived) return true;
  const st = String(ord.status || ord.st || ord.workflowStatus || '').toLowerCase();
  if (st === 'cancelled' || st === 'canceled' || st === 'returned' || st === 'refunded') return true;
  const rt = String(ord.rt || '').toLowerCase();
  if (rt === 'r' || rt === 'ret' || rt === 'c' || rt === 'cancel') return true;
  if (ord.cancelled || ord.returned || ord.isReturned) return true;
  return false;
}

function orderMatchesSupplier(ord, supplierNameNorm = '', supplierId = '') {
  if (supplierId && ord?.supplierId && String(ord.supplierId) === String(supplierId)) return true;
  if (!supplierNameNorm) return false;
  const sups = Array.isArray(ord?.sups) ? ord.sups : [ord?.supplier];
  return sups.some((s) => normalizeProdSearchKey(s) === supplierNameNorm);
}

/**
 * محاسبه قیمت پیش‌فرض خرید و فروش یک محصول:
 * - خرید پیش‌فرض (فقط با دسترسی حسابداری): نرخ خرید فعلی کاتالوگ (costHistory)، وگرنه آخرین خرید (ابتدا همان تأمین‌کننده)
 * - فروش پیش‌فرض: آخرین قیمت فروش همان محصول با نادیده‌گرفتن سفارش‌های لغوشده و مرجوعی
 */
export function resolveDefaultProductPrices(
  productName,
  { catalog = [], orders = [], orderFinMap = {}, supplierName = '', supplierId = '', includeBuy = true } = {}
) {
  const target = normalizeProdSearchKey(productName);
  const empty = { buyPrice: null, salePrice: null, buySource: '', saleSource: '', buyDate: '', saleDate: '' };
  if (!target) return empty;

  let buyPrice = null;
  let buySource = '';
  let buyDate = '';
  let salePrice = null;
  let saleSource = '';
  let saleDate = '';

  const catHit = (catalog || []).find((it) => {
    if (!it || it.active === false) return false;
    if (normalizeProdSearchKey(it.name || '') === target) return true;
    if (normalizeProdSearchKey(it.key || '') === target) return true;
    if (Array.isArray(it.aliases) && it.aliases.some((a) => normalizeProdSearchKey(a) === target)) return true;
    return false;
  });

  if (catHit) {
    if (includeBuy) {
      if (Array.isArray(catHit.costHistory) && catHit.costHistory.length) {
        const validCost = catHit.costHistory
          .filter((r) => r && Number.isFinite(Number(r.cost)) && Number(r.cost) > 0)
          .sort((a, b) => String(a.from || '').localeCompare(String(b.from || '')));
        if (validCost.length) {
          const lastC = validCost[validCost.length - 1];
          buyPrice = Math.round(Number(lastC.cost));
          buySource = 'catalog';
          buyDate = String(lastC.from || '');
        }
      }
      const directBuy = Math.round(Number(catHit.buyPrice ?? catHit.purchasePrice ?? 0));
      if (buyPrice === null && Number.isFinite(directBuy) && directBuy > 0) {
        buyPrice = directBuy;
        buySource = 'catalog';
      }
    }
    const listed = resolveCatalogPriceAtDate(catHit, toJalaliISO());
    const catSale = Math.round(Number(listed?.price || catHit.salePrice || 0));
    if (Number.isFinite(catSale) && catSale > 0) {
      salePrice = catSale;
      saleSource = 'catalog';
      saleDate = listed?.price ? String(listed.from || '') : '';
    }
  }

  const matchingOrders = (orders || [])
    .filter((ord) => !isExcludedHistoryOrder(ord) && normalizeProdSearchKey(ord.product || '') === target)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.createdAt || 0) - Number(a.createdAt || 0)));

  const supNorm = normalizeProdSearchKey(supplierName);
  let fallbackBuy = null;
  let fallbackBuyDate = '';

  for (const ord of matchingOrders) {
    if (saleSource !== 'last_order') {
      const sVal = Math.round(Number(ord.amountToman ?? ord.amount ?? 0));
      if (Number.isFinite(sVal) && sVal > 0) {
        salePrice = sVal;
        saleSource = 'last_order';
        saleDate = String(ord.date || '');
      }
    }
    if (includeBuy && buyPrice === null) {
      const fin = orderFinMap?.[ord.id];
      const bVal = Math.round(Number(fin?.buy ?? ord.accounting?.buyCost ?? ord.buy ?? 0));
      if (Number.isFinite(bVal) && bVal > 0) {
        if ((supNorm || supplierId) && orderMatchesSupplier(ord, supNorm, supplierId)) {
          buyPrice = bVal;
          buySource = 'last_order_supplier';
          buyDate = String(ord.date || '');
        } else if (fallbackBuy === null) {
          fallbackBuy = bVal;
          fallbackBuyDate = String(ord.date || '');
        }
      }
    }
    if (saleSource === 'last_order' && (!includeBuy || buyPrice !== null)) break;
  }

  if (includeBuy && buyPrice === null && fallbackBuy !== null) {
    buyPrice = fallbackBuy;
    buySource = 'last_order';
    buyDate = fallbackBuyDate;
  }

  return { buyPrice, salePrice, buySource, saleSource, buyDate, saleDate };
}

/**
 * فرم ثبت دستی و ویرایش کامل سفارش (مرحله ۴ + پیش‌پر شدن از سفارش لینکی در مرحله ۷)
 */
export function openOrderFormModal(ctx, editId = null, { linkOrder = null, prefill = null } = {}) {
  // جایگزینی فوری ثبت سفارش جدید با صفحه مستقل مرحله ۰ (ویرایش سفارش‌های قبلی حفظ می‌شود)
  if (!editId) {
    import('./orderRegisterPage.js')
      .then(({ openOrderRegisterPage }) => openOrderRegisterPage(ctx, { linkOrder, prefill }))
      .catch(() => showToast('بارگذاری صفحه ثبت سفارش ناموفق بود.', 'bad'));
    return;
  }
  const state = ctx.store.getState();
  const existingRaw = editId ? state.orders.find((o) => o.id === editId) : null;
  const existing = existingRaw ? ordersMetaRepo.enrichOrder(existingRaw) : null;
  const roleState = ctx.store.getRoleState?.() || null;
  const canSeeAccCost = canViewOrderBuyPrice(roleState);
  const accSnapForm = accRepo.getData() || {};
  const accFin = existing ? accSnapForm.orderFin?.[existing.id] : null;
  const catalogList = Array.isArray(accSnapForm.productCatalog) ? accSnapForm.productCatalog : [];
  const productSuggestions = Array.from(
    new Set([
      ...catalogList.filter((it) => it && it.active !== false && it.name).map((it) => String(it.name).trim()),
      ...state.orders.filter((ord) => ord && !ord.archived && ord.product).map((ord) => String(ord.product).trim()),
    ])
  ).slice(0, 200);
  const formDirRes = seedSupplierDirectory({
    currentDirectory: state.lists?.supplierDirectory || [],
    accSuppliers: accSnapForm.suppliers || [],
    listsSuppliers: state.lists?.suppliers || [],
    orders: state.orders || [],
    catalog: catalogList,
  });
  const existingSupNames = new Set(
    [
      ...(existing?.sups || []),
      existing?.supplier || '',
      ...((existing?.lines || []).map((ln) => ln?.supplier || '')),
    ]
      .map((x) => normalizeSupplierKey(x))
      .filter(Boolean)
  );
  const registeredSuppliers = [];
  const seenSupKey = new Set();
  for (const entry of formDirRes.directory) {
    if (!entry || !entry.name) continue;
    const k = normalizeSupplierKey(entry.name);
    if (!k || seenSupKey.has(k)) continue;
    if (!entry.active && !existingSupNames.has(k)) continue;
    seenSupKey.add(k);
    registeredSuppliers.push({
      id: String(entry.id || ''),
      name: entry.name,
      aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      active: entry.active !== false,
    });
  }
  const allSupplierOptions = registeredSuppliers.map((s) => s.name);
  const allProfiles = buildAllCustomerProfiles(state);

  const initialPhone = existing?.displayPhone || existing?.phone || linkOrder?.phone || prefill?.phone || '';
  const initialCanon = toCanonicalPhone(initialPhone);
  const matchedProfile = initialCanon ? allProfiles.find((p) => p.phone === initialCanon) : null;
  const defaultNextCustCode = ctx.store.peekNextCustomerCode();
  const initialCustCode =
    Number(existing?.customerCode) >= 1001
      ? Number(existing.customerCode)
      : Number(existing?.cc) >= 1001
        ? Number(existing.cc)
        : Number(prefill?.customerCode) >= 1001
          ? Number(prefill.customerCode)
          : matchedProfile?.code || defaultNextCustCode;

  const o = existing || {
    date: toJalaliISO(),
    customerCode: initialCustCode,
    customerName: linkOrder?.name || prefill?.customerName || '',
    phone: linkOrder?.phone || prefill?.phone || '',
    city: linkOrder?.city || prefill?.city || '',
    postal_code: linkOrder?.postal_code || prefill?.postal_code || '',
    address: linkOrder?.address || prefill?.address || '',
    product: linkOrder?.product || '',
    color: prefill?.color || state.lists.colors[0] || '',
    size: prefill?.size || state.lists.sizes[4] || '',
    amountToman: linkOrder?.amount || '',
    deposit: linkOrder?.amount || '',
    paymentMethod: linkOrder ? 'gateway' : 'card',
    seller: linkOrder?.seller || state.lists.sellers[0] || '',
    sups: (() => {
      if (prefill?.supplier) return [cleanText(prefill.supplier, 60)];
      const catSup = lookupCatalogSupplier(linkOrder?.product || prefill?.product || '', catalogList, formDirRes.directory, accSnapForm.suppliers || []);
      return catSup?.name && catSup.active !== false ? [catSup.name] : [];
    })(),
    rt: '',
    notes: linkOrder ? 'ثبت‌شده از سفارش لینکی' : '',
    accounting: { buyCost: '', shipCost: 85000, packCost: 45000, otherCost: 0 },
  };

  const nextOrderPreview = existing ? existing.oc || existing.code : ctx.store.peekNextOrderCode();

  openDialog({
    title: existing
      ? `ویرایش سفارش #${formatCodeFa(existing.oc || existing.code)}`
      : linkOrder
        ? `تأیید و ثبت سفارش #${formatCodeFa(nextOrderPreview)} از لینک مشتری`
        : `ثبت سفارش دستی جدید (#${formatCodeFa(nextOrderPreview)})`,
    html: `
      <form id="order-form" class="view-container gap-md">
        <div class="form-grid-2">
          <div class="field">
            <label for="of-cust-code">شماره مشتری * (از ۱۰۰۱)</label>
            <div class="toolbar">
              <input
                class="input ltr mono flex-1"
                id="of-cust-code"
                inputmode="numeric"
                required
                placeholder="مثلاً 1001"
                value="${esc(String(initialCustCode))}"
              />
              <button type="button" class="btn btn-sm" id="of-cust-next-btn" title="تخصیص شماره مشتری جدید خودکار">جدید #${formatCodeFa(defaultNextCustCode)}</button>
            </div>
          </div>
          <div class="field">
            <label for="of-phone">شماره موبایل مشتری</label>
            <input class="input ltr" id="of-phone" placeholder="0912..." value="${esc(o.displayPhone || o.phone || '')}" />
          </div>
          <div class="field">
            <label for="of-name">نام مشتری *</label>
            <input class="input" id="of-name" required value="${esc(o.customerName)}" />
          </div>
          <div class="field">
            <label for="of-date">تاریخ شمسی *</label>
            <div class="toolbar">
              <input class="input ltr flex-1" id="of-date" required value="${esc(o.date)}" />
              <button type="button" class="btn btn-sm" data-jalali-trigger="of-date" aria-label="تقویم شمسی">📅</button>
            </div>
          </div>
          <div class="field of-picker-wrap">
            <label for="of-city">شهر</label>
            <input class="input" id="of-city" autocomplete="off" placeholder="نام شهر را تایپ کنید..." value="${esc(o.city || '')}" />
            <div class="of-picker-dd" id="of-city-dd" hidden role="listbox" aria-label="انتخاب شهر"></div>
            <div class="small of-city-hint" id="of-city-hint" hidden></div>
          </div>
          <div class="field">
            <label for="of-postal">کدپستی ۱۰ رقمی (اختیاری)</label>
            <input class="input ltr mono" id="of-postal" maxlength="10" value="${esc(o.postal_code || '')}" />
          </div>
          <div class="field of-picker-wrap" id="of-single-prod-wrap">
            <label for="of-product">نام محصول *</label>
            <input class="input" id="of-product" autocomplete="off" required placeholder="جستجو یا انتخاب از کاتالوگ..." value="${esc(o.product)}" />
            <div class="of-picker-dd" id="of-prod-dd" hidden role="listbox" aria-label="انتخاب محصول"></div>
            <div class="toolbar mt-1">
              <button type="button" class="btn btn-xs btn-soft" id="of-add-line-btn">＋ افزودن محصول دیگر</button>
            </div>
          </div>
          <div class="field">
            <label for="of-carrier">شرکت ارسال</label>
            <select class="select" id="of-carrier">
              ${buildCarrierOptionsHtml(
                existing ? resolveOrderCarrierId(existing) : (state.settings?.lastCarrierId || 'post'),
                state.settings?.carriers
              )}
            </select>
          </div>
          <div class="field">
            <label for="of-barcode">کد رهگیری / بارکد مرسوله (اسکن بدون پرش فرم)</label>
            <div class="toolbar">
              <input class="input ltr mono flex-1" id="of-barcode" maxlength="40" autocomplete="off" placeholder="اسکن با دوربین یا بارکدخوان USB..." value="${esc(o.parcel?.barcode || o.barcode || '')}" />
              <button type="button" class="btn btn-sm btn-gold" id="of-scan-barcode" title="اسکن بارکد با دوربین">📷 اسکن</button>
            </div>
            <div class="toolbar justify-between mt-1">
              <label class="small muted">
                <input type="checkbox" id="of-barcode-cont" /> اسکن پشت‌سرهم (فوکوس روی بارکد بماند)
              </label>
              <span class="small muted" id="of-barcode-status" hidden></span>
            </div>
          </div>
        </div>

        <div id="of-multi-lines-wrap" class="card stack gap-xs" hidden>
          <div class="toolbar justify-between">
            <strong class="small">🛍️ محصولات سفارش (چندمحصولی)</strong>
            <button type="button" class="btn btn-xs btn-gold" id="of-add-line-multi-btn">＋ افزودن محصول</button>
          </div>
          <div id="of-lines-list" class="stack gap-xs"></div>
          <div class="toolbar justify-between small muted">
            <span id="of-lines-summary"></span>
            <span id="of-lines-buy-summary"${canSeeAccCost ? '' : ' hidden'}></span>
          </div>
        </div>

        <div id="of-live-profile"></div>

        <div class="field">
          <label for="of-address">آدرس پستی کامل</label>
          <input class="input" id="of-address" value="${esc(o.address || '')}" />
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="of-amount">مبلغ کل (تومان) *</label>
            <input class="input ltr" id="of-amount" data-toman-input inputmode="numeric" required value="${esc(o.amountToman ?? o.amount ?? '')}" />
            <div class="small muted of-price-hint" id="of-amount-hint" hidden></div>
          </div>
          <div class="field">
            <label for="of-deposit">دریافتی / بیعانه (تومان)</label>
            <input class="input ltr" id="of-deposit" data-toman-input inputmode="numeric" value="${esc(o.deposit ?? '')}" />
          </div>
          <div class="field">
            <label for="of-payment">روش پرداخت</label>
            <select class="select" id="of-payment">
              ${Object.entries(PAYMENT_METHODS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${o.paymentMethod === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-discount-amount">تخفیف اشتراکی / نقدی (تومان)</label>
            <input class="input ltr" id="of-discount-amount" data-toman-input inputmode="numeric" placeholder="۰" value="${esc(o.discountAmount ?? '')}" />
          </div>
          <div class="field">
            <label for="of-discount-mode">نوع / طرح تخفیف</label>
            <select class="select" id="of-discount-mode">
              <option value="cash" ${!o.discountPlanId || o.discountMode === 'cash' ? 'selected' : ''}>نقدی عادی (سهم پلتفرم ۰٪)</option>
              ${accRepo
                .listSharedDiscountPlans()
                .map((p) => `<option value="${esc(p.id)}" data-share-bp="${p.platformShareBp}" data-plat="${esc(p.platform)}" ${o.discountPlanId === p.id ? 'selected' : ''}>${esc(p.name)} (${faNumber(p.platformShareBp / 100)}٪)</option>`)
                .join('')}
              ${
                o.discountPlanId && !accRepo.listSharedDiscountPlans().some((p) => p.id === o.discountPlanId)
                  ? `<option value="${esc(o.discountPlanId)}" data-share-bp="${Number(o.platformDiscountShareBp) || 0}" selected>طرح ذخیره‌شده (${faNumber((Number(o.platformDiscountShareBp) || 0) / 100)}٪)</option>`
                  : ''
              }
            </select>
          </div>
          <div class="field full-row" id="of-discount-preview" hidden></div>
          <div class="field">
            <label for="of-seller">فروشنده</label>
            <select class="select" id="of-seller">
              ${state.lists.sellers
                .map((s) => `<option value="${esc(s)}" ${o.seller === s ? 'selected' : ''}>${esc(s)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field" id="of-suppliers-wrap">
            <label for="of-suppliers">تأمین‌کننده (چندتایی مجاز)</label>
            <div class="of-sup-chips" id="of-suppliers-chips" aria-label="تأمین‌کننده‌های انتخاب‌شده"></div>
            <div class="toolbar gap-xs mt-1">
              <select class="select flex-1" id="of-suppliers">
                <option value="">＋ افزودن تأمین‌کننده...</option>
                ${allSupplierOptions.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
                <option value="__new__">＋ تأمین‌کننده جدید...</option>
              </select>
            </div>
            <div class="toolbar gap-xs mt-1" id="of-new-sup-row" hidden>
              <input type="text" class="input flex-1" id="of-new-sup-input" placeholder="نام تأمین‌کننده جدید..." maxlength="60" />
              <button type="button" class="btn btn-sm btn-gold" id="of-new-sup-ok">تأیید و افزودن</button>
              <button type="button" class="btn btn-sm" id="of-new-sup-cancel">لغو</button>
            </div>
            <input type="hidden" id="of-suppliers-val" value="${esc((o.sups || [o.supplier]).filter(Boolean).join(' + '))}" />
          </div>
          <div class="field of-side-pair" id="of-color-size-wrap">
            <div class="of-side-col">
              <label for="of-color">رنگ</label>
              <select class="select" id="of-color">
                <option value="">—</option>
                ${state.lists.colors.map((c) => `<option value="${esc(c)}" ${o.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              </select>
            </div>
            <div class="of-side-col">
              <label for="of-size">سایز</label>
              <select class="select" id="of-size">
                <option value="">—</option>
                ${state.lists.sizes.map((sz) => `<option value="${esc(sz)}" ${String(o.size) === sz ? 'selected' : ''}>${esc(sz)}</option>`).join('')}
              </select>
            </div>
          </div>
          ${canSeeAccCost ? `<div class="field" id="of-buycost-wrap">
            <label for="of-buycost">قیمت خرید کالا (حسابداری · تومان)</label>
            <input class="input ltr" id="of-buycost" data-toman-input inputmode="numeric" value="${esc(accFin?.buy ?? o.accounting?.buyCost ?? '')}" placeholder="خالی در صورت نبود سابقه" />
            <div class="small muted of-price-hint" id="of-buycost-hint" hidden></div>
          </div>` : ''}
          <div class="field">
            <label for="of-shipcost">هزینه ارسال (تومان)</label>
            <input class="input ltr" id="of-shipcost" data-toman-input inputmode="numeric" value="${esc(accFin?.ship ?? o.accounting?.shipCost ?? 85000)}" />
          </div>
          <div class="field">
            <label>تعویض / بیعانه</label>
            <div class="stack">
              <label class="small"><input type="checkbox" id="of-exchange" ${o.rt === 'x' ? 'checked' : ''} /> 🔄 نیاز به تعویض دارد</label>
              <label class="small"><input type="checkbox" id="of-dpo" ${o.om?.dpo ? 'checked' : ''} /> فقط بیعانه (تسویه نشده)</label>
            </div>
          </div>
        </div>

        <div class="field">
          <label for="of-notes">یادداشت</label>
          <textarea class="textarea" id="of-notes">${esc(o.manualNote?.t || o.notes || '')}</textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="of-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary" id="oxSave">${existing ? 'ذخیره تغییرات' : 'ثبت سفارش'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);

      const formEl = body.querySelector('#order-form');
      const custCodeInp = body.querySelector('#of-cust-code');
      const phoneInp = body.querySelector('#of-phone');
      const nameInp = body.querySelector('#of-name');
      const cityInp = body.querySelector('#of-city');
      const barcodeInp = body.querySelector('#of-barcode');
      const barcodeContChk = body.querySelector('#of-barcode-cont');
      const barcodeStatusEl = body.querySelector('#of-barcode-status');
      const addressInp = body.querySelector('#of-address');
      const liveProfEl = body.querySelector('#of-live-profile');

      const renderLiveProfileForMatch = (found, codeNum) => {
        if (!liveProfEl) return;
        if (found) {
          liveProfEl.innerHTML = renderCallerPreviewCardHtml(found, { compact: true });
          bindCallerPreviewEvents(liveProfEl, ctx);
          return;
        }
        const emptyTier = calculateCustomerTier({ orderCount: 0, totalAmount: 0 });
        liveProfEl.innerHTML = `
          <div class="card small toolbar justify-between">
            <span>🆕 مشتری جدید با شماره مشتری <strong>#${formatCodeFa(codeNum || defaultNextCustCode)}</strong> — با ثبت سفارش خودکار ایجاد می‌شود.</span>
            ${renderTierBadgeButton(emptyTier, { compact: true, customerName: nameInp?.value?.trim() || 'مشتری جدید' })}
          </div>
        `;
      };

      const lookupByCustomerCode = () => {
        const rawCode = toLatinDigits(custCodeInp?.value || '').replace(/\D/g, '');
        const codeNum = Number(rawCode);
        if (!Number.isInteger(codeNum) || codeNum < 1001) {
          if (liveProfEl) {
            liveProfEl.innerHTML = '<div class="small bad card">شماره مشتری باید عدد صحیح از ۱۰۰۱ به بالا باشد.</div>';
          }
          return;
        }
        const byProfile = allProfiles.find((p) => Number(p.code) === codeNum);
        const byStoreCust = ctx.store.findCustomerByCode(codeNum);
        if (byProfile) {
          if (nameInp && byProfile.hasRealName) nameInp.value = byProfile.name;
          if (phoneInp && byProfile.displayPhone) phoneInp.value = byProfile.displayPhone;
          if (cityInp && byProfile.city) cityInp.value = byProfile.city;
          renderLiveProfileForMatch(byProfile, codeNum);
        } else if (byStoreCust) {
          if (nameInp && byStoreCust.name) nameInp.value = byStoreCust.name;
          if (phoneInp && byStoreCust.phone) phoneInp.value = byStoreCust.phone;
          if (cityInp && byStoreCust.city) cityInp.value = byStoreCust.city;
          const pMatch = allProfiles.find((p) => p.phone === toCanonicalPhone(byStoreCust.phone));
          renderLiveProfileForMatch(pMatch || null, codeNum);
        } else {
          renderLiveProfileForMatch(null, codeNum);
        }
      };

      const lookupByPhone = () => {
        const raw = phoneInp?.value.trim() || '';
        if (!raw || raw.replace(/\D/g, '').length < 4) return;
        const canon = toCanonicalPhone(raw);
        let found = canon ? allProfiles.find((p) => p.phone === canon) : null;
        if (!found) {
          const matches = findProfilesByPhoneOrQuery(allProfiles, raw, 1);
          if (matches.length === 1) found = matches[0];
        }
        if (found) {
          if (custCodeInp && found.code >= 1001) custCodeInp.value = String(found.code);
          if (nameInp && !nameInp.value.trim() && found.hasRealName) nameInp.value = found.name;
          if (cityInp && !cityInp.value.trim() && found.city) cityInp.value = found.city;
          renderLiveProfileForMatch(found, found.code);
        } else if (canon) {
          const curCode = Number(toLatinDigits(custCodeInp?.value || '').replace(/\D/g, '')) || defaultNextCustCode;
          renderLiveProfileForMatch(null, curCode);
        }
      };

      const codeDebouncer = createDebouncer(SEARCH_DEBOUNCE_MS);
      const phoneDebouncer = createDebouncer(SEARCH_DEBOUNCE_MS);
      custCodeInp?.addEventListener('change', lookupByCustomerCode);
      custCodeInp?.addEventListener('input', () => {
        const clean = toLatinDigits(custCodeInp.value).replace(/\D/g, '');
        if (clean.length >= 4) codeDebouncer.run(lookupByCustomerCode);
      });
      body.querySelector('#of-cust-next-btn')?.addEventListener('click', () => {
        const freshCode = ctx.store.peekNextCustomerCode();
        if (custCodeInp) custCodeInp.value = String(freshCode);
        renderLiveProfileForMatch(null, freshCode);
        nameInp?.focus();
      });
      phoneInp?.addEventListener('input', () => phoneDebouncer.run(lookupByPhone));

      // --- مرحله ۵: چیپ‌های چندتایی تأمین‌کننده با اتصال به supplierId ثبت‌شده ---
      const supSelect = body.querySelector('#of-suppliers');
      const supChipsBox = body.querySelector('#of-suppliers-chips');
      const supHiddenVal = body.querySelector('#of-suppliers-val');
      const selectedSuppliers = [...new Set((o.sups || [o.supplier]).map((x) => cleanText(x || '', 60)).filter(Boolean))];
      const renderSupplierChips = () => {
        if (supHiddenVal) supHiddenVal.value = selectedSuppliers.join(' + ');
        if (!supChipsBox) return;
        if (!selectedSuppliers.length) {
          supChipsBox.innerHTML = '<span class="small muted">هنوز تأمین‌کننده‌ای انتخاب نشده.</span>';
          return;
        }
        supChipsBox.innerHTML = selectedSuppliers
          .map((nm, idx) => {
            const isReg = registeredSuppliers.some((r) => normalizeProdSearchKey(r.name) === normalizeProdSearchKey(nm));
            return `<span class="of-sup-chip${isReg ? '' : ' is-legacy'}" title="${isReg ? 'ثبت‌شده' : 'قدیمی / ثبت‌نشده'}">${esc(nm)} <button type="button" class="of-sup-chip-x" data-sup-rm="${idx}" aria-label="حذف ${esc(nm)}">×</button></span>`;
          })
          .join('');
        supChipsBox.querySelectorAll('[data-sup-rm]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const i = Number(btn.dataset.supRm);
            if (Number.isInteger(i) && i >= 0 && i < selectedSuppliers.length) {
              selectedSuppliers.splice(i, 1);
              renderSupplierChips();
              applyDefaultPrices();
            }
          });
        });
      };
      renderSupplierChips();

      const addConfirmedNewSupplier = async (rawName, { lineIdx = null } = {}) => {
        const nm = cleanText(rawName, 60);
        if (!nm) return '';
        let addedEntry = null;
        let dupError = '';
        let existingActiveName = '';
        ctx.store.update((s) => {
          if (!s.lists) s.lists = {};
          const seeded = seedSupplierDirectory({
            currentDirectory: s.lists.supplierDirectory || [],
            accSuppliers: accSnapForm.suppliers || [],
            listsSuppliers: s.lists.suppliers || [],
            orders: s.orders || [],
            catalog: catalogList,
          });
          const res = upsertDirectorySupplier(seeded.directory, { name: nm });
          if (!res.ok) {
            dupError = res.error || 'ثبت تأمین‌کننده انجام نشد.';
            if (res.code === 'duplicate' && res.existing?.active) {
              existingActiveName = res.existing.name;
            }
            return;
          }
          addedEntry = res.entry;
          s.lists.supplierDirectory = res.directory;
          s.lists.suppliers = syncLegacySuppliersList(res.directory);
        }, `افزودن تأمین‌کننده جدید: ${nm}`);

        if (dupError) {
          showToast(dupError, 'warn', 2600);
          if (!existingActiveName) return '';
        }
        const finalName = addedEntry?.name || existingActiveName;
        const finalId = addedEntry?.id || '';
        if (!registeredSuppliers.some((r) => normalizeSupplierKey(r.name) === normalizeSupplierKey(finalName))) {
          registeredSuppliers.push({ id: finalId, name: finalName, aliases: [], active: true });
          allSupplierOptions.push(finalName);
          if (supSelect) {
            const opt = document.createElement('option');
            opt.value = finalName;
            opt.textContent = finalName;
            const newOpt = supSelect.querySelector('option[value="__new__"]');
            supSelect.insertBefore(opt, newOpt || null);
          }
        }
        if (lineIdx === null) {
          if (!selectedSuppliers.some((x) => normalizeSupplierKey(x) === normalizeSupplierKey(finalName))) {
            selectedSuppliers.push(finalName);
          }
          renderSupplierChips();
          applyDefaultPrices();
        }
        if (!dupError) showToast(`تأمین‌کننده «${finalName}» اضافه شد.`, 'ok', 1800);
        return finalName;
      };

      const newSupRow = body.querySelector('#of-new-sup-row');
      const newSupInp = body.querySelector('#of-new-sup-input');
      body.querySelector('#of-new-sup-ok')?.addEventListener('click', async () => {
        const typed = cleanText(newSupInp?.value || '', 60);
        if (!typed) return;
        if (newSupInp) newSupInp.value = '';
        if (newSupRow) newSupRow.hidden = true;
        await addConfirmedNewSupplier(typed);
      });
      body.querySelector('#of-new-sup-cancel')?.addEventListener('click', () => {
        if (newSupInp) newSupInp.value = '';
        if (newSupRow) newSupRow.hidden = true;
      });

      supSelect?.addEventListener('change', async () => {
        const val = String(supSelect.value || '').trim();
        supSelect.value = '';
        if (!val) return;
        if (val === '__new__') {
          if (newSupRow) newSupRow.hidden = false;
          newSupInp?.focus();
          return;
        }
        if (!selectedSuppliers.some((x) => normalizeProdSearchKey(x) === normalizeProdSearchKey(val))) {
          selectedSuppliers.push(val);
          renderSupplierChips();
          applyDefaultPrices();
        }
      });

      // --- مرحله ۴: جستجوی هوشمند محصول + پر کردن قیمت خرید (فقط با accounting.view) و فروش ---
      const prodInp = body.querySelector('#of-product');
      const prodDd = body.querySelector('#of-prod-dd');
      const singleProdWrap = body.querySelector('#of-single-prod-wrap');
      const multiLinesWrap = body.querySelector('#of-multi-lines-wrap');
      const linesListEl = body.querySelector('#of-lines-list');
      const linesSummaryEl = body.querySelector('#of-lines-summary');
      const linesBuySummaryEl = body.querySelector('#of-lines-buy-summary');
      const amtInp = body.querySelector('#of-amount');
      const amtHint = body.querySelector('#of-amount-hint');
      const discAmtInp = body.querySelector('#of-discount-amount');
      const discModeSel = body.querySelector('#of-discount-mode');
      const discPrevEl = body.querySelector('#of-discount-preview');
      const paySelEl = body.querySelector('#of-payment');
      const updateSharedDiscountPreview = () => {
        if (!discPrevEl) return;
        const grossP = Math.max(0, parseAmount(amtInp?.value || 0));
        const discD = Math.max(0, parseAmount(discAmtInp?.value || 0));
        if (discD <= 0) {
          discPrevEl.hidden = true;
          discPrevEl.innerHTML = '';
          return;
        }
        const opt = discModeSel?.selectedOptions?.[0];
        const shareBp = discModeSel?.value === 'cash' ? 0 : Math.max(0, Math.min(10000, Math.trunc(Number(opt?.dataset?.shareBp) || 0)));
        const b = computeSharedDiscountBreakdown({
          grossPrice: grossP,
          discountAmount: discD,
          platformShareBp: shareBp,
        });
        discPrevEl.hidden = false;
        discPrevEl.innerHTML = `<div class="notice notice-info small">قیمت اصلی کالا: <strong>${formatToman(b.grossPrice)}</strong> · پرداخت مشتری: <strong>${formatToman(b.customerPays)}</strong> · سهم پلتفرم (${faNumber(b.platformShareBp / 100)}٪): <strong>${formatToman(b.platformShare)}</strong> · مبنای تسویه و کارمزد: <strong>${formatToman(b.settlementBase)}</strong></div>`;
      };
      const filterDiscountPlansByPlatform = () => {
        if (!discModeSel) return;
        const plat = String(paySelEl?.value || '').trim();
        const ordD = String(body.querySelector('#of-date')?.value || '').trim();
        const activeIds = new Set(accRepo.getActiveSharedDiscountPlansForOrder(plat, ordD).map((p) => p.id));
        Array.from(discModeSel.options).forEach((opt) => {
          if (opt.value === 'cash') return;
          const isCurrentSaved = existing?.discountPlanId && opt.value === existing.discountPlanId;
          opt.hidden = !(activeIds.has(opt.value) || isCurrentSaved);
        });
        const selOpt = discModeSel.selectedOptions?.[0];
        if (selOpt?.hidden) discModeSel.value = 'cash';
        updateSharedDiscountPreview();
      };
      discAmtInp?.addEventListener('input', updateSharedDiscountPreview);
      discModeSel?.addEventListener('change', updateSharedDiscountPreview);
      amtInp?.addEventListener('input', updateSharedDiscountPreview);
      paySelEl?.addEventListener('change', filterDiscountPlansByPlatform);
      body.querySelector('#of-date')?.addEventListener('change', filterDiscountPlansByPlatform);
      filterDiscountPlansByPlatform();
      const buyInp = body.querySelector('#of-buycost');
      const buyHint = body.querySelector('#of-buycost-hint');
      const singleSupWrap = body.querySelector('#of-suppliers-wrap');
      const singleColorSizeWrap = body.querySelector('#of-color-size-wrap');
      const colorSel = body.querySelector('#of-color');
      const sizeSel = body.querySelector('#of-size');
      const removedProtectedLogs = [];
      const modifiedProtectedLogs = [];

      const findSupIdByName = (supName) => {
        const key = normalizeSupplierKey(supName);
        if (!key || isWarehouseSupplier(supName)) return '';
        const hit = registeredSuppliers.find(
          (r) =>
            normalizeSupplierKey(r.name) === key ||
            (Array.isArray(r.aliases) && r.aliases.some((a) => normalizeSupplierKey(a) === key))
        );
        return hit?.id || '';
      };

      const initialDerivedLines = existing
        ? deriveOrderLines(existing, accFin)
        : [
            {
              lineId: '',
              name: cleanText(o.product || '', 140),
              qty: 1,
              unitPrice: parseAmount(o.amountToman ?? o.amount ?? ''),
              supplierId: '',
              supplier: selectedSuppliers[0] || '',
              sourcing: isWarehouseSupplier(selectedSuppliers[0] || '') ? 'warehouse' : 'supplier',
              buyPrice: parseAmount(accFin?.buy ?? o.accounting?.buyCost ?? ''),
              color: cleanText(o.color || '', 40),
              size: cleanText(String(o.size || ''), 24),
            },
          ];
      let formLines = initialDerivedLines.map((ln) => ({ ...ln }));

      const isMultiMode = () => formLines.length > 1 || (formLines.length === 1 && Number(formLines[0].qty || 1) > 1);

      const updateMultiTotalsUI = () => {
        const multi = isMultiMode();
        if (!multi) return;
        const totalAmt = computeOrderAmountFromLines(formLines);
        const totalQty = formLines.reduce((s, l) => s + Math.max(1, Math.trunc(Number(l.qty) || 1)), 0);
        if (amtInp) {
          amtInp.value = totalAmt ? String(totalAmt) : '0';
          amtInp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (amtHint) {
          amtHint.textContent = `جمع خودکار ${faNumber(formLines.length)} ردیف (${faNumber(totalQty)} عدد)`;
          amtHint.hidden = false;
        }
        if (linesSummaryEl) {
          linesSummaryEl.textContent = `جمع فروش: ${formatToman(totalAmt)} (${faNumber(totalQty)} عدد)`;
        }
        if (canSeeAccCost) {
          const totalBuy = computeOrderBuyFromLines(formLines);
          if (buyInp) {
            buyInp.value = totalBuy ? String(totalBuy) : '';
            buyInp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (linesBuySummaryEl) {
            linesBuySummaryEl.textContent = `جمع خرید: ${formatToman(totalBuy)}`;
          }
        }
      };

      const confirmProtectedLineRemoval = (ln, reasons) =>
        new Promise((resolve) => {
          openDialog({
            title: 'هشدار حذف محصول دارای سابقه',
            html: `
              <div class="stack gap-sm">
                <p class="small">محصول «<strong>${esc(ln.name || 'بی‌نام')}</strong>» قابل حذف بی‌صدا نیست:</p>
                <ul class="small bad">
                  ${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}
                </ul>
                <p class="small muted">در صورت تأیید، این حذف با هشدار در تاریخچه سفارش ثبت می‌شود.</p>
                <div class="toolbar justify-end gap-xs">
                  <button type="button" class="btn btn-sm" data-ln-del-no>انصراف</button>
                  <button type="button" class="btn btn-sm btn-danger" data-ln-del-yes>تأیید و حذف</button>
                </div>
              </div>
            `,
            onMount(dBody, dClose) {
              dBody.querySelector('[data-ln-del-no]')?.addEventListener('click', () => {
                dClose();
                resolve(false);
              });
              dBody.querySelector('[data-ln-del-yes]')?.addEventListener('click', () => {
                dClose();
                resolve(true);
              });
            },
          });
        });

      const confirmProtectedLineChange = (ln, fieldLabel, fromVal, toVal, reasons) =>
        new Promise((resolve) => {
          openDialog({
            title: 'هشدار تغییر محصول دارای سابقه',
            html: `
              <div class="stack gap-sm">
                <p class="small">تغییر <strong>${esc(fieldLabel)}</strong> محصول «<strong>${esc(ln.name || 'بی‌نام')}</strong>» از «${esc(fromVal || '—')}» به «${esc(toVal || '—')}» دارای سابقه متصل است:</p>
                <ul class="small bad">
                  ${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}
                </ul>
                <p class="small muted">در صورت تأیید، این تغییر در تاریخچه سفارش ثبت می‌شود و سند مالی قبلی بی‌صدا بازنویسی نخواهد شد.</p>
                <div class="toolbar justify-end gap-xs">
                  <button type="button" class="btn btn-sm" data-ln-chg-no>انصراف</button>
                  <button type="button" class="btn btn-sm btn-gold" data-ln-chg-yes>تأیید تغییر</button>
                </div>
              </div>
            `,
            onMount(dBody, dClose) {
              dBody.querySelector('[data-ln-chg-no]')?.addEventListener('click', () => {
                dClose();
                resolve(false);
              });
              dBody.querySelector('[data-ln-chg-yes]')?.addEventListener('click', () => {
                dClose();
                resolve(true);
              });
            },
          });
        });

      const snapshotSingleToLine0 = () => {
        const supName = selectedSuppliers[0] || '';
        const prev = formLines[0] || {};
        formLines[0] = {
          ...prev,
          lineId: prev.lineId || '',
          name: cleanText(prodInp?.value || prev.name || '', 140),
          qty: Math.max(1, Math.trunc(Number(prev.qty) || 1)),
          unitPrice: parseAmount(amtInp?.value || 0),
          supplier: supName,
          supplierId: findSupIdByName(supName) || prev.supplierId || '',
          sourcing: isWarehouseSupplier(supName) ? 'warehouse' : 'supplier',
          buyPrice: canSeeAccCost ? parseAmount(buyInp?.value || 0) : Math.max(0, Number(prev.buyPrice || 0)),
          color: cleanText(colorSel?.value ?? prev.color ?? '', 40),
          size: cleanText(String(sizeSel?.value ?? prev.size ?? ''), 24),
        };
      };

      const renderOrderLinesUI = () => {
        const multi = isMultiMode();
        if (singleProdWrap) singleProdWrap.hidden = multi;
        if (multiLinesWrap) multiLinesWrap.hidden = !multi;
        if (singleSupWrap) singleSupWrap.hidden = multi;
        if (singleColorSizeWrap) singleColorSizeWrap.hidden = multi;
        if (prodInp) prodInp.required = !multi;
        if (amtInp) amtInp.readOnly = multi;
        if (buyInp) buyInp.readOnly = multi;

        if (!multi) {
          const single = formLines[0];
          if (single) {
            if (prodInp && single.name !== undefined) prodInp.value = single.name;
            if (amtInp && single.unitPrice !== undefined) {
              amtInp.value = single.unitPrice ? String(single.unitPrice) : '';
              amtInp.dispatchEvent(new Event('input', { bubbles: true }));
            }
            if (canSeeAccCost && buyInp && single.buyPrice !== undefined) {
              buyInp.value = single.buyPrice ? String(single.buyPrice) : '';
              buyInp.dispatchEvent(new Event('input', { bubbles: true }));
            }
            if (colorSel) {
              const cVal = cleanText(single.color || '', 40);
              if (cVal && !Array.from(colorSel.options).some((op) => op.value === cVal)) {
                const op = document.createElement('option');
                op.value = cVal;
                op.textContent = cVal;
                colorSel.appendChild(op);
              }
              colorSel.value = cVal;
            }
            if (sizeSel) {
              const sVal = cleanText(String(single.size || ''), 24);
              if (sVal && !Array.from(sizeSel.options).some((op) => op.value === sVal)) {
                const op = document.createElement('option');
                op.value = sVal;
                op.textContent = sVal;
                sizeSel.appendChild(op);
              }
              sizeSel.value = sVal;
            }
            const nextSup = cleanText(single.sourcing === 'warehouse' ? (single.supplier || WAREHOUSE_SUPPLIER_LABEL) : (single.supplier || ''), 60);
            selectedSuppliers.length = 0;
            if (nextSup) selectedSuppliers.push(nextSup);
            renderSupplierChips();
            if (amtHint) amtHint.hidden = true;
          }
          return;
        }

        if (!linesListEl) return;
        const supOptsList = [WAREHOUSE_SUPPLIER_LABEL, ...allSupplierOptions.filter((s) => !isWarehouseSupplier(s))];
        const colorOptionsBase = Array.isArray(state.lists?.colors) ? state.lists.colors : [];
        const sizeOptionsBase = Array.isArray(state.lists?.sizes) ? state.lists.sizes : [];
        linesListEl.innerHTML = formLines
          .map((ln, idx) => {
            const sub = Math.max(1, Math.trunc(Number(ln.qty) || 1)) * Math.max(0, Math.round(Number(ln.unitPrice || 0)));
            const activeSup = ln.sourcing === 'warehouse' ? (ln.supplier || WAREHOUSE_SUPPLIER_LABEL) : (ln.supplier || '');
            const activeColor = cleanText(ln.color || '', 40);
            const activeSize = cleanText(String(ln.size || ''), 24);
            const prot = existing && ln.lineId ? lineHasProtectedLinks(ln.lineId, existing, accFin, accSnapForm) : { protected: false };
            return `
              <div class="card stack gap-xs" data-ln-row="${idx}">
                <div class="toolbar justify-between">
                  <strong class="small">محصول ${faNumber(idx + 1)}${prot.protected ? ' <span class="pill pill-warn">متصل</span>' : ''}</strong>
                  <button type="button" class="btn btn-xs btn-danger" data-ln-rm="${idx}" ${formLines.length <= 1 ? 'disabled' : ''}>× حذف</button>
                </div>
                <div class="field of-picker-wrap">
                  <label class="small">نام محصول *</label>
                  <input class="input" data-ln-name="${idx}" autocomplete="off" placeholder="جستجو یا نام محصول..." value="${esc(ln.name || '')}" />
                  <div class="of-picker-dd" data-ln-dd="${idx}" hidden role="listbox"></div>
                </div>
                <div class="form-grid-2">
                  <div class="field">
                    <label class="small">تعداد</label>
                    <input class="input ltr mono" data-ln-qty="${idx}" inputmode="numeric" value="${esc(String(ln.qty || 1))}" />
                  </div>
                  <div class="field">
                    <label class="small">قیمت فروش واحد (تومان)</label>
                    <input class="input ltr" data-ln-price="${idx}" data-toman-input inputmode="numeric" value="${esc(ln.unitPrice ? String(ln.unitPrice) : '')}" />
                  </div>
                  <div class="field">
                    <label class="small">رنگ</label>
                    <select class="select" data-ln-color="${idx}">
                      <option value="">—</option>
                      ${colorOptionsBase.map((c) => `<option value="${esc(c)}" ${activeColor === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                      ${activeColor && !colorOptionsBase.includes(activeColor) ? `<option value="${esc(activeColor)}" selected>${esc(activeColor)}</option>` : ''}
                    </select>
                  </div>
                  <div class="field">
                    <label class="small">سایز</label>
                    <select class="select" data-ln-size="${idx}">
                      <option value="">—</option>
                      ${sizeOptionsBase.map((sz) => `<option value="${esc(sz)}" ${activeSize === String(sz) ? 'selected' : ''}>${esc(sz)}</option>`).join('')}
                      ${activeSize && !sizeOptionsBase.map(String).includes(activeSize) ? `<option value="${esc(activeSize)}" selected>${esc(activeSize)}</option>` : ''}
                    </select>
                  </div>
                  <div class="field">
                    <label class="small">تأمین‌کننده / انبار</label>
                    <select class="select" data-ln-sup="${idx}">
                      <option value="">انتخاب کنید...</option>
                      ${supOptsList
                        .map((sn) => `<option value="${esc(sn)}" ${normalizeProdSearchKey(activeSup) === normalizeProdSearchKey(sn) ? 'selected' : ''}>${esc(sn)}</option>`)
                        .join('')}
                      ${activeSup && !supOptsList.some((sn) => normalizeProdSearchKey(sn) === normalizeProdSearchKey(activeSup))
                        ? `<option value="${esc(activeSup)}" selected>${esc(activeSup)} (قدیمی)</option>`
                        : ''}
                      <option value="__new__">＋ تأمین‌کننده جدید...</option>
                    </select>
                    <div class="toolbar gap-xs mt-1" data-ln-new-sup-row="${idx}" hidden>
                      <input type="text" class="input flex-1" data-ln-new-sup-input="${idx}" placeholder="نام تأمین‌کننده جدید..." maxlength="60" />
                      <button type="button" class="btn btn-sm btn-gold" data-ln-new-sup-ok="${idx}">تأیید</button>
                      <button type="button" class="btn btn-sm" data-ln-new-sup-cancel="${idx}">لغو</button>
                    </div>
                  </div>
                  ${canSeeAccCost ? `<div class="field">
                    <label class="small">قیمت خرید واحد (تومان)</label>
                    <input class="input ltr" data-ln-buy="${idx}" data-toman-input inputmode="numeric" value="${esc(ln.buyPrice ? String(ln.buyPrice) : '')}" placeholder="۰" />
                  </div>` : ''}
                </div>
                <div class="small muted" data-ln-sub="${idx}">جمع خط: ${formatToman(sub)}</div>
              </div>
            `;
          })
          .join('');

        attachTomanFormatter(linesListEl);

        linesListEl.querySelectorAll('[data-ln-row]').forEach((row) => {
          const idx = Number(row.dataset.lnRow);
          const nameEl = row.querySelector(`[data-ln-name="${idx}"]`);
          const ddEl = row.querySelector(`[data-ln-dd="${idx}"]`);
          const qtyEl = row.querySelector(`[data-ln-qty="${idx}"]`);
          const priceEl = row.querySelector(`[data-ln-price="${idx}"]`);
          const buyEl = row.querySelector(`[data-ln-buy="${idx}"]`);
          const colorEl = row.querySelector(`[data-ln-color="${idx}"]`);
          const sizeEl = row.querySelector(`[data-ln-size="${idx}"]`);
          const supEl = row.querySelector(`[data-ln-sup="${idx}"]`);
          const lnNewSupRow = row.querySelector(`[data-ln-new-sup-row="${idx}"]`);
          const lnNewSupInp = row.querySelector(`[data-ln-new-sup-input="${idx}"]`);
          const subEl = row.querySelector(`[data-ln-sub="${idx}"]`);
          const rmBtn = row.querySelector(`[data-ln-rm="${idx}"]`);

          const refreshLineSub = () => {
            const ln = formLines[idx];
            if (!ln) return;
            const sub = Math.max(1, Math.trunc(Number(ln.qty) || 1)) * Math.max(0, Math.round(Number(ln.unitPrice || 0)));
            if (subEl) subEl.textContent = `جمع خط: ${formatToman(sub)}`;
            updateMultiTotalsUI();
          };

          const fillLineDefaults = (pName) => {
            const ln = formLines[idx];
            if (!ln || !pName) return;
            const defs = resolveDefaultProductPrices(pName, {
              catalog: catalogList,
              orders: state.orders,
              orderFinMap: canSeeAccCost ? (accSnapForm.orderFin || {}) : {},
              supplierName: ln.supplier || '',
              supplierId: ln.supplierId || '',
              includeBuy: canSeeAccCost,
            });
            if (!ln.unitPrice && defs.salePrice !== null) {
              ln.unitPrice = defs.salePrice;
              if (priceEl) {
                priceEl.value = String(defs.salePrice);
                priceEl.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }
            if (canSeeAccCost && !ln.buyPrice && defs.buyPrice !== null) {
              ln.buyPrice = defs.buyPrice;
              if (buyEl) {
                buyEl.value = String(defs.buyPrice);
                buyEl.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }
            refreshLineSub();
          };

          const showLineDd = () => {
            if (!ddEl || !nameEl) return;
            const q = normalizeProdSearchKey(nameEl.value);
            const hits = q
              ? productSuggestions.filter((pn) => normalizeProdSearchKey(pn).includes(q)).slice(0, 10)
              : productSuggestions.slice(0, 8);
            if (!hits.length) {
              ddEl.hidden = true;
              return;
            }
            ddEl.innerHTML = hits.map((pn) => `<button type="button" class="of-picker-item" data-ln-pick="${esc(pn)}">${esc(pn)}</button>`).join('');
            ddEl.hidden = false;
            ddEl.querySelectorAll('[data-ln-pick]').forEach((b) => {
              b.addEventListener('mousedown', (ev) => {
                ev.preventDefault();
                const chosen = b.dataset.lnPick || '';
                nameEl.value = chosen;
                formLines[idx].name = cleanText(chosen, 140);
                ddEl.hidden = true;
                fillLineDefaults(chosen);
              });
            });
          };

          nameEl?.addEventListener('focus', showLineDd);
          nameEl?.addEventListener('input', () => {
            formLines[idx].name = cleanText(nameEl.value, 140);
            showLineDd();
          });
          nameEl?.addEventListener('blur', () => {
            setTimeout(() => { if (ddEl) ddEl.hidden = true; }, 160);
            fillLineDefaults(nameEl.value.trim());
          });

          qtyEl?.addEventListener('input', () => {
            const raw = toLatinDigits(qtyEl.value).replace(/\D/g, '');
            formLines[idx].qty = raw ? Math.max(1, Math.min(10000, Number(raw))) : 1;
            refreshLineSub();
          });

          priceEl?.addEventListener('input', () => {
            formLines[idx].unitPrice = parseAmount(priceEl.value);
            refreshLineSub();
          });

          buyEl?.addEventListener('input', () => {
            formLines[idx].buyPrice = parseAmount(buyEl.value);
            updateMultiTotalsUI();
          });

          const guardProtectedFieldChange = async (fieldLabel, prevVal, nextVal, el, applyFn) => {
            const targetLn = formLines[idx];
            if (prevVal === nextVal) return;
            if (existing && targetLn?.lineId) {
              const prot = lineHasProtectedLinks(targetLn.lineId, existing, accFin, accSnapForm);
              if (prot.protected) {
                const ok = await confirmProtectedLineChange(targetLn, fieldLabel, prevVal, nextVal, prot.reasons);
                if (!ok) {
                  if (el) el.value = prevVal;
                  return;
                }
                modifiedProtectedLogs.push({
                  name: targetLn.name || targetLn.lineId,
                  lineId: targetLn.lineId,
                  field: fieldLabel,
                  from: prevVal,
                  to: nextVal,
                  reasons: prot.reasons,
                });
              }
            }
            applyFn();
          };

          colorEl?.addEventListener('change', async () => {
            const prevVal = cleanText(formLines[idx].color || '', 40);
            const nextVal = cleanText(colorEl.value || '', 40);
            await guardProtectedFieldChange('رنگ خط سفارش', prevVal, nextVal, colorEl, () => {
              formLines[idx].color = nextVal;
            });
          });

          sizeEl?.addEventListener('change', async () => {
            const prevVal = cleanText(String(formLines[idx].size || ''), 24);
            const nextVal = cleanText(String(sizeEl.value || ''), 24);
            await guardProtectedFieldChange('سایز خط سفارش', prevVal, nextVal, sizeEl, () => {
              formLines[idx].size = nextVal;
            });
          });

          const applyLineSupplier = (sn) => {
            formLines[idx].supplier = sn;
            formLines[idx].sourcing = isWarehouseSupplier(sn) ? 'warehouse' : 'supplier';
            formLines[idx].supplierId = findSupIdByName(sn);
          };

          supEl?.addEventListener('change', async () => {
            const rawVal = String(supEl.value || '').trim();
            const prevSup = cleanText(formLines[idx].sourcing === 'warehouse' ? (formLines[idx].supplier || WAREHOUSE_SUPPLIER_LABEL) : (formLines[idx].supplier || ''), 60);
            if (rawVal === '__new__') {
              supEl.value = prevSup;
              if (lnNewSupRow) lnNewSupRow.hidden = false;
              lnNewSupInp?.focus();
              return;
            }
            const sn = cleanText(rawVal, 60);
            await guardProtectedFieldChange('تأمین‌کننده خط سفارش', prevSup, sn, supEl, () => {
              applyLineSupplier(sn);
            });
          });

          row.querySelector(`[data-ln-new-sup-ok="${idx}"]`)?.addEventListener('click', async () => {
            const typed = cleanText(lnNewSupInp?.value || '', 60);
            if (!typed) return;
            if (lnNewSupInp) lnNewSupInp.value = '';
            if (lnNewSupRow) lnNewSupRow.hidden = true;
            const prevSup = cleanText(formLines[idx].supplier || '', 60);
            const added = await addConfirmedNewSupplier(typed, { lineIdx: idx });
            if (!added) return;
            await guardProtectedFieldChange('تأمین‌کننده خط سفارش', prevSup, added, supEl, () => {
              applyLineSupplier(added);
              renderOrderLinesUI();
            });
          });
          row.querySelector(`[data-ln-new-sup-cancel="${idx}"]`)?.addEventListener('click', () => {
            if (lnNewSupInp) lnNewSupInp.value = '';
            if (lnNewSupRow) lnNewSupRow.hidden = true;
          });

          rmBtn?.addEventListener('click', async () => {
            if (formLines.length <= 1) return;
            const targetLn = formLines[idx];
            if (existing && targetLn?.lineId) {
              const prot = lineHasProtectedLinks(targetLn.lineId, existing, accFin, accSnapForm);
              if (prot.protected) {
                const ok = await confirmProtectedLineRemoval(targetLn, prot.reasons);
                if (!ok) return;
                removedProtectedLogs.push({
                  name: targetLn.name || targetLn.lineId,
                  lineId: targetLn.lineId,
                  reasons: prot.reasons,
                });
              }
            }
            formLines.splice(idx, 1);
            renderOrderLinesUI();
          });
        });

        updateMultiTotalsUI();
      };

      const addAnotherProductLine = () => {
        if (!isMultiMode()) snapshotSingleToLine0();
        const defSup = formLines[0]?.supplier || selectedSuppliers[0] || '';
        formLines.push({
          lineId: '',
          name: '',
          qty: 1,
          unitPrice: 0,
          supplierId: findSupIdByName(defSup),
          supplier: defSup,
          sourcing: isWarehouseSupplier(defSup) ? 'warehouse' : 'supplier',
          buyPrice: 0,
          color: '',
          size: '',
        });
        renderOrderLinesUI();
        const lastIdx = formLines.length - 1;
        linesListEl?.querySelector(`[data-ln-name="${lastIdx}"]`)?.focus();
      };

      body.querySelector('#of-add-line-btn')?.addEventListener('click', addAnotherProductLine);
      body.querySelector('#of-add-line-multi-btn')?.addEventListener('click', addAnotherProductLine);

      let amtTouched = Boolean(existing || (amtInp?.value && Number(toLatinDigits(amtInp.value).replace(/\D/g, '')) > 0));
      let buyTouched = Boolean(existing || (buyInp?.value && Number(toLatinDigits(buyInp.value).replace(/\D/g, '')) > 0));
      amtInp?.addEventListener('input', () => {
        if (isMultiMode()) return;
        amtTouched = true;
        if (amtHint) amtHint.hidden = true;
      });
      buyInp?.addEventListener('input', () => {
        if (isMultiMode()) return;
        buyTouched = true;
        if (buyHint) buyHint.hidden = true;
      });

      if (isMultiMode()) renderOrderLinesUI();

      const syncVariantsForProduct = (pName) => {
        const target = normalizeProdSearchKey(pName);
        const catHit = catalogList.find((it) => it && it.active !== false && normalizeProdSearchKey(it.name || '') === target);
        const vars = Array.isArray(catHit?.variants) ? catHit.variants.filter(Boolean) : [];
        if (!vars.length) return;
        const varColors = [...new Set(vars.map((v) => cleanText(v.color || '', 40)).filter(Boolean))];
        const varSizes = [...new Set(vars.map((v) => cleanText(v.size || '', 24)).filter(Boolean))];
        if (colorSel && varColors.length) {
          const curC = colorSel.value;
          const list = curC && !varColors.includes(curC) ? [curC, ...varColors] : varColors;
          colorSel.innerHTML = list.map((c) => `<option value="${esc(c)}" ${curC === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
        }
        if (sizeSel && varSizes.length) {
          const curS = sizeSel.value;
          const list = curS && !varSizes.includes(curS) ? [curS, ...varSizes] : varSizes;
          sizeSel.innerHTML = list.map((sz) => `<option value="${esc(sz)}" ${curS === sz ? 'selected' : ''}>${esc(sz)}</option>`).join('');
        }
      };

      const applyDefaultPrices = (pNameOverride = '') => {
        if (existing) return;
        const pName = String(pNameOverride || prodInp?.value || '').trim();
        if (!pName) return;
        syncVariantsForProduct(pName);
        if (!selectedSuppliers.length) {
          const catSup = lookupCatalogSupplier(pName, catalogList, formDirRes.directory, accSnapForm.suppliers || []);
          if (catSup?.name && catSup.active !== false) {
            selectedSuppliers.push(catSup.name);
            renderSupplierChips();
          }
        }
        const primarySup = selectedSuppliers[0] || '';
        const primarySupObj = registeredSuppliers.find(
          (r) =>
            normalizeSupplierKey(r.name) === normalizeSupplierKey(primarySup) ||
            (Array.isArray(r.aliases) && r.aliases.some((a) => normalizeSupplierKey(a) === normalizeSupplierKey(primarySup)))
        );
        const defaults = resolveDefaultProductPrices(pName, {
          catalog: catalogList,
          orders: state.orders,
          orderFinMap: canSeeAccCost ? (accSnapForm.orderFin || {}) : {},
          supplierName: primarySup,
          supplierId: primarySupObj?.id || '',
          includeBuy: canSeeAccCost,
        });
        if (canSeeAccCost && !buyTouched && buyInp) {
          if (defaults.buyPrice !== null) {
            buyInp.value = String(defaults.buyPrice);
            buyInp.dispatchEvent(new Event('input', { bubbles: true }));
            buyTouched = false;
            if (buyHint) {
              const srcLbl =
                defaults.buySource === 'catalog'
                  ? 'نرخ کاتالوگ'
                  : defaults.buySource === 'last_order_supplier'
                    ? 'آخرین خرید (همین تأمین‌کننده)'
                    : 'آخرین خرید';
              buyHint.textContent = `منبع: ${srcLbl}${defaults.buyDate ? ` (${displayJalali(defaults.buyDate)})` : ''}`;
              buyHint.hidden = false;
            }
          } else {
            buyInp.value = '';
            if (buyHint) buyHint.hidden = true;
          }
        }
        if (!amtTouched && amtInp) {
          if (defaults.salePrice !== null) {
            amtInp.value = String(defaults.salePrice);
            amtInp.dispatchEvent(new Event('input', { bubbles: true }));
            amtTouched = false;
            if (amtHint) {
              const srcLbl = defaults.saleSource === 'catalog' ? 'قیمت کاتالوگ' : 'آخرین فروش';
              amtHint.textContent = `منبع: ${srcLbl}${defaults.saleDate ? ` (${displayJalali(defaults.saleDate)})` : ''}`;
              amtHint.hidden = false;
            }
          } else {
            amtInp.value = '';
            if (amtHint) amtHint.hidden = true;
          }
        }
      };

      const renderProductDropdown = () => {
        if (!prodDd || !prodInp) return;
        const q = normalizeProdSearchKey(prodInp.value);
        const matches = q
          ? productSuggestions.filter((pn) => normalizeProdSearchKey(pn).includes(q)).slice(0, 12)
          : productSuggestions.slice(0, 10);
        const exactMatch = q && productSuggestions.some((pn) => normalizeProdSearchKey(pn) === q);
        const rows = matches.map(
          (pn) => `<button type="button" class="of-picker-item" data-pick-prod="${esc(pn)}">${esc(pn)}</button>`
        );
        if (q && !exactMatch) {
          rows.push(`<button type="button" class="of-picker-item is-new" data-add-prod="${esc(prodInp.value.trim())}">＋ محصول جدید: «${esc(prodInp.value.trim())}»</button>`);
        }
        if (!rows.length) {
          prodDd.hidden = true;
          return;
        }
        prodDd.innerHTML = rows.join('');
        prodDd.hidden = false;
        prodDd.querySelectorAll('[data-pick-prod]').forEach((btn) => {
          btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            const chosen = btn.dataset.pickProd || '';
            prodInp.value = chosen;
            prodDd.hidden = true;
            applyDefaultPrices(chosen);
          });
        });
        prodDd.querySelectorAll('[data-add-prod]').forEach((btn) => {
          btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            const newName = cleanText(btn.dataset.addProd || '', 120);
            if (!newName) return;
            prodDd.innerHTML = `<div class="of-picker-confirm">
              <span class="small">«${esc(newName)}» به کاتالوگ اضافه شود؟</span>
              <div class="toolbar gap-xs mt-1">
                <button type="button" class="btn btn-sm btn-gold" data-confirm-add-prod="${esc(newName)}">تأیید و افزودن</button>
                <button type="button" class="btn btn-sm" data-cancel-add-prod>لغو</button>
              </div>
            </div>`;
            prodDd.querySelector('[data-cancel-add-prod]')?.addEventListener('mousedown', (e2) => {
              e2.preventDefault();
              prodDd.hidden = true;
            });
            prodDd.querySelector('[data-confirm-add-prod]')?.addEventListener('mousedown', async (e2) => {
              e2.preventDefault();
              prodDd.hidden = true;
              try {
                const mod = await import('./productsCatalog.js');
                mod.upsertCatalogItem({ name: newName }, { actor: state.settings?.operatorName || 'کاربر' });
                if (!productSuggestions.some((p) => normalizeProdSearchKey(p) === normalizeProdSearchKey(newName))) {
                  productSuggestions.unshift(newName);
                }
                prodInp.value = newName;
                showToast(`محصول «${newName}» به کاتالوگ اضافه شد.`, 'ok', 1800);
              } catch (err) {
                showToast(err?.message || 'ثبت محصول جدید انجام نشد.', 'bad');
              }
            });
          });
        });
      };

      prodInp?.addEventListener('focus', renderProductDropdown);
      prodInp?.addEventListener('input', renderProductDropdown);
      prodInp?.addEventListener('change', () => applyDefaultPrices());
      prodInp?.addEventListener('blur', () => {
        setTimeout(() => { if (prodDd) prodDd.hidden = true; }, 160);
        applyDefaultPrices();
      });

      // --- مرحله ۶: تکمیل خودکار آفلاین شهرهای ایران (بدون بازنویسی بی‌صدا) ---
      const cityDd = body.querySelector('#of-city-dd');
      const cityHint = body.querySelector('#of-city-hint');
      let iranCitiesList = [];
      let iranCitiesMod = null;
      const ensureCitiesLoaded = async () => {
        if (iranCitiesMod && iranCitiesList.length) return true;
        try {
          iranCitiesMod = await import('../core/iranCitiesHelper.js');
          iranCitiesList = await iranCitiesMod.loadIranCities();
          return iranCitiesList.length > 0;
        } catch {
          return false;
        }
      };

      const renderCityWarningOrSuggestion = async () => {
        if (!cityHint || !cityInp) return;
        const ok = await ensureCitiesLoaded();
        if (!ok || !iranCitiesMod) {
          cityHint.hidden = true;
          return;
        }
        const val = cityInp.value.trim();
        if (!val) {
          const addrVal = addressInp?.value?.trim() || '';
          const suggested = addrVal ? iranCitiesMod.suggestCityFromAddress(addrVal, iranCitiesList) : null;
          if (suggested) {
            cityHint.innerHTML = `<span class="muted">پیشنهاد از آدرس:</span> <button type="button" class="btn btn-xs" data-city-pick="${esc(suggested.name)}">${esc(suggested.name)}${suggested.province ? ` (${esc(suggested.province)})` : ''}</button>`;
            cityHint.hidden = false;
            cityHint.querySelector('[data-city-pick]')?.addEventListener('click', () => {
              cityInp.value = suggested.name;
              cityHint.hidden = true;
            });
          } else {
            cityHint.hidden = true;
          }
          return;
        }
        if (iranCitiesMod.isKnownIranCity(val, iranCitiesList)) {
          cityHint.hidden = true;
          return;
        }
        const closest = iranCitiesMod.suggestClosestIranCities(val, iranCitiesList, 4);
        const suggHtml = closest
          .map((c) => `<button type="button" class="btn btn-xs" data-city-pick="${esc(c.name)}">${esc(c.name)}</button>`)
          .join(' ');
        cityHint.innerHTML = `<span class="warn-text">⚠️ شهر «${esc(val)}» در فهرست نیست (ثبت همچنان مجاز است).</span>${suggHtml ? ` <span class="muted">منظورتان:</span> ${suggHtml}` : ''}`;
        cityHint.hidden = false;
        cityHint.querySelectorAll('[data-city-pick]').forEach((b) => {
          b.addEventListener('click', () => {
            cityInp.value = b.dataset.cityPick || '';
            cityHint.hidden = true;
          });
        });
      };

      const renderCityDropdown = async () => {
        if (!cityDd || !cityInp) return;
        const ok = await ensureCitiesLoaded();
        if (!ok || !iranCitiesMod) {
          cityDd.hidden = true;
          return;
        }
        const q = cityInp.value.trim();
        const matches = iranCitiesMod.searchIranCities(q, iranCitiesList, 10);
        if (!matches.length) {
          cityDd.hidden = true;
          return;
        }
        cityDd.innerHTML = matches
          .map(
            (c) => `<button type="button" class="of-picker-item" data-pick-city="${esc(c.name)}">${esc(c.name)}${c.province ? ` <span class="small muted">· ${esc(c.province)}</span>` : ''}</button>`
          )
          .join('');
        cityDd.hidden = false;
        cityDd.querySelectorAll('[data-pick-city]').forEach((btn) => {
          btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            cityInp.value = btn.dataset.pickCity || '';
            cityDd.hidden = true;
            if (cityHint) cityHint.hidden = true;
          });
        });
      };

      cityInp?.addEventListener('focus', renderCityDropdown);
      cityInp?.addEventListener('input', () => {
        renderCityDropdown();
        renderCityWarningOrSuggestion();
      });
      cityInp?.addEventListener('blur', () => {
        setTimeout(() => { if (cityDd) cityDd.hidden = true; }, 160);
        renderCityWarningOrSuggestion();
      });
      addressInp?.addEventListener('blur', () => {
        if (!cityInp?.value?.trim()) renderCityWarningOrSuggestion();
      });

      // رندر اولیه کارت پروفایل و نشان سطح داخل فرم سفارش
      if (matchedProfile) renderLiveProfileForMatch(matchedProfile, matchedProfile.code);
      else lookupByCustomerCode();

      body.querySelector('#of-cancel')?.addEventListener('click', close);

      // --- رفع کامل باگ بارکدخوان (هم اسکنر دوربین و هم بارکدخوان USB/بلوتوث) ---
      const carrierSel = body.querySelector('#of-carrier');
      let carrierTouched = Boolean(existing?.parcel?.carrierId || existing?.carrierId);
      carrierSel?.addEventListener('change', () => {
        carrierTouched = true;
      });
      const scannedList = [];
      const applyScannedBarcode = (rawCode, { fromCamera = false } = {}) => {
        const cleaned = extractTrackingCodeFromUrl(rawCode).replace(/\s+/g, '');
        if (!cleaned || !barcodeInp) return;
        barcodeInp.value = cleaned;
        barcodeInp.classList.remove('scan-flash');
        // trigger reflow for CSS flash
        void barcodeInp.offsetWidth;
        barcodeInp.classList.add('scan-flash');

        const suggested = guessCarrierByCode(cleaned);
        if (suggested && carrierSel && !carrierTouched) {
          carrierSel.value = suggested;
        }

        if (!scannedList.includes(cleaned)) scannedList.push(cleaned);
        if (barcodeStatusEl) {
          barcodeStatusEl.hidden = false;
          const activeC = getCarrierById(carrierSel?.value || 'post', state.settings?.carriers);
          barcodeStatusEl.textContent = `✓ اسکن شد (${faNumber(scannedList.length)} · ${activeC.shortLabel || activeC.label})`;
        }

        const stayContinuous = Boolean(barcodeContChk?.checked);
        window.setTimeout(() => {
          if (stayContinuous) {
            barcodeInp.focus();
            barcodeInp.select();
          } else {
            // انتقال خودکار فوکوس به فیلد بعدی بدون بستن فرم یا پاک شدن مقادیر
            const nextField = addressInp?.value?.trim() ? body.querySelector('#of-amount') : addressInp;
            (nextField || body.querySelector('#of-notes'))?.focus();
          }
        }, 40);

        if (!fromCamera) {
          showToast('بارکد با موفقیت ثبت شد ✔', 'ok', 1800);
        }
      };

      // جلوگیری از Submit و بسته شدن فرم هنگام ارسال Enter توسط بارکدخوان USB/بلوتوث
      barcodeInp?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.keyCode === 13) {
          e.preventDefault();
          e.stopPropagation();
          const val = barcodeInp.value.trim();
          if (val) {
            applyScannedBarcode(val, { fromCamera: false });
          } else {
            addressInp?.focus();
          }
        }
      });

      // محافظت سراسری فرم در برابر Enter تصادفی بارکدخوان در فیلدهای تک‌خطی (به جز textarea و دکمه submit)
      formEl?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        const tag = e.target?.tagName?.toLowerCase();
        if (tag === 'textarea' || tag === 'button') return;
        if (e.target?.id === 'of-barcode') return; // قبلاً مدیریت شد
        // حرکت به فیلد بعدی به‌جای پرش یا ثبت ناگهانی فرم
        e.preventDefault();
        const focusables = Array.from(
          formEl.querySelectorAll('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])')
        );
        const idx = focusables.indexOf(e.target);
        if (idx >= 0 && focusables[idx + 1]) {
          focusables[idx + 1].focus();
        }
      });

      // اسکن با دوربین در #scanner-dialog مستقل (فرم سفارش هرگز بازنویسی یا بسته نمی‌شود!)
      body.querySelector('#of-scan-barcode')?.addEventListener('click', () => {
        openCameraScannerModal({
          title: '📷 اسکن بارکد برای فرم سفارش',
          continuous: Boolean(barcodeContChk?.checked),
          onDetected: (code) => {
            applyScannedBarcode(code, { fromCamera: true });
          },
        });
      });

      let orderFormSubmitting = false;
      const isNegativeInput = (raw) => /^\s*[-−]/.test(toLatinDigits(String(raw ?? '')));

      formEl?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (orderFormSubmitting) return;
        const rawCustCode = toLatinDigits(custCodeInp?.value || '').replace(/\D/g, '');
        const customerCode = Number(rawCustCode);
        if (!Number.isInteger(customerCode) || customerCode < 1001) {
          showToast('شماره مشتری الزامی است و باید عدد صحیح از ۱۰۰۱ به بالا باشد.', 'bad');
          custCodeInp?.focus();
          return;
        }

        const multi = isMultiMode();
        const rawDate = body.querySelector('#of-date').value.trim();
        const customerName = cleanText(body.querySelector('#of-name').value, 80);
        const rawDepositStr = body.querySelector('#of-deposit').value.trim();
        const rawBuyCostStr = buyInp ? buyInp.value : '';
        const rawShipCostStr = body.querySelector('#of-shipcost').value;
        const postalCode = body.querySelector('#of-postal').value.trim();
        const rawOrderIdForLines = existing?.id || uid('ord');

        const rawDiscStr = body.querySelector('#of-discount-amount')?.value || '';
        const strictChecks = [
          { raw: rawDepositStr, el: body.querySelector('#of-deposit'), label: 'بیعانه' },
          { raw: rawShipCostStr, el: body.querySelector('#of-shipcost'), label: 'هزینه ارسال' },
          { raw: rawDiscStr, el: body.querySelector('#of-discount-amount'), label: 'تخفیف' },
        ];
        if (!multi) {
          strictChecks.push({ raw: body.querySelector('#of-amount').value, el: body.querySelector('#of-amount'), label: 'مبلغ سفارش' });
          if (canSeeAccCost) strictChecks.push({ raw: rawBuyCostStr, el: buyInp, label: 'قیمت خرید' });
        } else if (linesListEl) {
          linesListEl.querySelectorAll('[data-ln-price]').forEach((el) => {
            strictChecks.push({ raw: el.value, el, label: 'قیمت فروش ردیف' });
          });
          if (canSeeAccCost) {
            linesListEl.querySelectorAll('[data-ln-buy]').forEach((el) => {
              strictChecks.push({ raw: el.value, el, label: 'قیمت خرید ردیف' });
            });
          }
        }
        for (const chk of strictChecks) {
          if (!String(chk.raw ?? '').trim()) continue;
          const p = Money.parseToman(chk.raw, { strictInt: true });
          if (!p.ok) {
            showToast(`${chk.label}: ${p.error}`, 'bad');
            chk.el?.focus();
            return;
          }
        }

        let product = cleanText(body.querySelector('#of-product').value, 140);
        let amount = Money.parseToman(body.querySelector('#of-amount').value, { strictInt: true }).value;
        let buyCost = canSeeAccCost ? Money.parseToman(rawBuyCostStr, { strictInt: true }).value : Math.max(0, Number(accFin?.buy ?? o.accounting?.buyCost ?? 0));
        let sups = parseSuppliersList(
          selectedSuppliers.length ? selectedSuppliers : (body.querySelector('#of-suppliers-val')?.value || body.querySelector('#of-suppliers')?.value || ''),
          ''
        );
        let finalLines = [];
        let primarySupObj = null;

        if (multi) {
          const lineCheck = validateOrderLinesInput(formLines, rawOrderIdForLines, {
            existingLines: existing?.lines || [],
          });
          if (!lineCheck.ok) {
            showToast(lineCheck.error, 'bad');
            return;
          }
          finalLines = lineCheck.lines;
          amount = lineCheck.amount;
          product = summarizeOrderProductTitle(finalLines);
          if (canSeeAccCost) buyCost = lineCheck.buyTotal;
          const supSum = summarizeOrderSuppliers(finalLines, sups);
          sups = supSum.sups;
          primarySupObj = supSum.primarySupplierId ? { id: supSum.primarySupplierId } : null;
        } else {
          const rawAmountStr = body.querySelector('#of-amount').value;
          if (isNegativeInput(rawAmountStr)) {
            showToast('مبلغ سفارش نمی‌تواند منفی باشد.', 'bad');
            body.querySelector('#of-amount')?.focus();
            return;
          }
          if (canSeeAccCost && isNegativeInput(rawBuyCostStr)) {
            showToast('هزینه خرید یا ارسال نمی‌تواند منفی باشد.', 'bad');
            return;
          }
          primarySupObj = sups.length === 1
            ? registeredSuppliers.find((r) => normalizeProdSearchKey(r.name) === normalizeProdSearchKey(sups[0]))
            : null;
          const singleLineId = formLines[0]?.lineId || allocateNextLineId(rawOrderIdForLines, existing?.lines || []);
          const singleSupName = sups[0] || '';
          const singleSourcing = isWarehouseSupplier(singleSupName) ? 'warehouse' : 'supplier';
          const singleColor = cleanText(body.querySelector('#of-color')?.value || '', 40);
          const singleSize = cleanText(String(body.querySelector('#of-size')?.value || ''), 24);
          finalLines = [
            {
              lineId: singleLineId,
              name: product,
              qty: 1,
              unitPrice: amount,
              supplierId: singleSourcing === 'warehouse' ? '' : (primarySupObj?.id || formLines[0]?.supplierId || ''),
              supplier: singleSupName,
              sourcing: singleSourcing,
              buyPrice: canSeeAccCost ? buyCost : Math.max(0, Number(formLines[0]?.buyPrice ?? accFin?.buy ?? 0)),
              ...(singleColor ? { color: singleColor } : {}),
              ...(singleSize ? { size: singleSize } : {}),
            },
          ];
        }

        if (rawDepositStr && isNegativeInput(rawDepositStr)) {
          showToast('مبلغ بیعانه نمی‌تواند منفی باشد.', 'bad');
          body.querySelector('#of-deposit')?.focus();
          return;
        }
        if (isNegativeInput(rawShipCostStr)) {
          showToast('هزینه خرید یا ارسال نمی‌تواند منفی باشد.', 'bad');
          return;
        }

        const valid = validateOrderInput({ date: rawDate, customerName, product, amount, postalCode });
        if (!valid.ok) {
          showToast(valid.error, 'bad');
          return;
        }

        const depositInput = rawDepositStr;
        const deposit = depositInput === '' ? 0 : parseAmount(depositInput);
        const address = cleanText(body.querySelector('#of-address').value, 240);
        // مرحله ۶: مقدار شهر دقیقاً مطابق ورودی کاربر ذخیره می‌شود و از آدرس بی‌صدا بازنویسی نمی‌گردد
        const city = cleanText(body.querySelector('#of-city').value, 40);
        const shipCost = parseAmount(rawShipCostStr);
        const isExchange = body.querySelector('#of-exchange').checked;
        const isDepositOnly = body.querySelector('#of-dpo').checked;
        const carrierId = cleanText(body.querySelector('#of-carrier')?.value || 'post', 40) || 'post';
        const barcode = normalizeTrackingCode(body.querySelector('#of-barcode')?.value || '', carrierId);
        const notes = cleanText(body.querySelector('#of-notes').value, 400);
        const actor = state.settings.operatorName || 'کاربر';
        const normPhone = normalizePhone(body.querySelector('#of-phone').value);
        const canonPhone = toCanonicalPhone(normPhone);
        // اعتبارسنجی شماره: خالی مجاز است؛ اگر پر است (و در ویرایش تغییر کرده) باید موبایل معتبر ایران باشد
        if (normPhone && !canonPhone && normPhone !== normalizePhone(o.phone || '')) {
          showToast('شماره موبایل معتبر نیست (مثال: 09123456789).', 'bad');
          phoneInp?.focus();
          return;
        }

        orderFormSubmitting = true;
        let orderSaved = false;
        const submitBtn = formEl.querySelector('button[type="submit"]');
        showBusy('در حال ذخیره سفارش…', submitBtn);
        try {

        // ثبت سطح مشتری پیش از ذخیره سفارش برای تشخیص خودکار ارتقای سطح
        const beforeState = ctx.store.getState();
        const editCustId = String(existing?.customerId || '').trim();
        const phoneOwnerCount = canonPhone
          ? (beforeState.customers || []).filter((c) => c && !c.archived && toCanonicalPhone(c.phone) === canonPhone).length
          : 0;
        const ordersForCustomerBefore = beforeState.orders.filter((ord) => {
          if (ord.archived) return false;
          if (editCustId) return String(ord.customerId || '') === editCustId;
          if (ord.customerId) return false;
          if (canonPhone && phoneOwnerCount <= 1 && toCanonicalPhone(ord.phone) === canonPhone) return true;
          return customerCode >= 1001 && Number(ord.customerCode) === customerCode && !ord.customerConflict;
        });
        const tierBefore = calculateCustomerTier(ordersForCustomerBefore);

        const uniformCs = multi
          ? summarizeOrderUniformColorSize(finalLines)
          : {
              color: cleanText(body.querySelector('#of-color')?.value || '', 40),
              size: cleanText(String(body.querySelector('#of-size')?.value || ''), 24),
            };
        const discAmountRaw = Math.max(0, parseAmount(body.querySelector('#of-discount-amount')?.value || 0));
        const discModeVal = body.querySelector('#of-discount-mode')?.value || 'cash';
        const discSelOpt = body.querySelector('#of-discount-mode')?.selectedOptions?.[0];
        const discPlanId = discModeVal !== 'cash' ? discModeVal : '';
        const discShareBp = discPlanId
          ? Math.max(0, Math.min(10000, Math.trunc(Number(discSelOpt?.dataset?.shareBp) || 0)))
          : 0;
        const discBounded = Math.min(valid.amount, discAmountRaw);
        const resolvedSupplierId = sups.length === 1 ? (primarySupObj?.id || '') : '';
        const payload = {
          date: valid.normalizedDate,
          customerCode,
          customerName,
          phone: normPhone,
          city,
          postal_code: valid.postalCode,
          address,
          product,
          lines: finalLines,
          color: uniformCs.color,
          size: uniformCs.size,
          grossPrice: valid.amount,
          amount: valid.amount,
          amountRial: valid.amount * 10,
          discountAmount: discBounded,
          discountMode: discPlanId ? 'plan' : 'cash',
          discountPlanId: discPlanId,
          platformDiscountShareBp: discShareBp,
          deposit,
          paymentMethod: body.querySelector('#of-payment').value,
          seller: body.querySelector('#of-seller').value,
          supplier: sups[0] || 'نامشخص',
          supplierId: resolvedSupplierId,
          sups,
          carrierId,
          barcode,
          notes,
          accounting: {
            buyCost,
            shipCost,
            packCost: o.accounting?.packCost ?? 45000,
            otherCost: o.accounting?.otherCost ?? 0,
          },
        };

        let savedOrderId = rawOrderIdForLines;
        let resolvedCustomerCode = customerCode;
        let lateMatchedBarcode = '';

        ctx.store.update((s) => {
          if (!s.settings) s.settings = {};
          s.settings.lastCarrierId = carrierId;
          if (existing) {
            const target = s.orders.find((x) => x.id === existing.id);
            if (target) {
              const diffFields = [
                ['تاریخ', target.date || '', payload.date || ''],
                ['شماره مشتری', String(target.customerCode || ''), String(payload.customerCode || '')],
                ['نام مشتری', target.customerName || '', payload.customerName || ''],
                ['موبایل', target.phone || '', payload.phone || ''],
                ['شهر', target.city || '', payload.city || ''],
                ['آدرس', target.address || '', payload.address || ''],
                ['کدپستی', target.postal_code || '', payload.postal_code || ''],
                ['محصول', target.product || '', payload.product || ''],
                ['رنگ', target.color || '', payload.color || ''],
                ['سایز', String(target.size || ''), String(payload.size || '')],
                ['مبلغ (تومان)', String(target.amount ?? ''), String(payload.amount ?? '')],
                ['بیعانه (تومان)', String(target.deposit ?? ''), String(payload.deposit ?? '')],
                ['روش پرداخت', target.paymentMethod || '', payload.paymentMethod || ''],
                ['فروشنده', target.seller || '', payload.seller || ''],
                ['تأمین‌کننده', (target.sups || [target.supplier]).filter(Boolean).join(' + '), payload.sups.join(' + ')],
                ['شرکت ارسال', resolveOrderCarrierId(target), payload.carrierId],
                ['بارکد', target.parcel?.barcode || target.barcode || '', payload.barcode || ''],
                ['یادداشت', target.notes || '', payload.notes || ''],
              ];
              if (!Array.isArray(target.history)) target.history = [];
              const nowTs = Date.now();
              const todayJ = toJalaliISO();
              for (const [fieldLabel, fromVal, toVal] of diffFields) {
                if (String(fromVal) !== String(toVal)) {
                  target.history.unshift({
                    at: nowTs,
                    date: todayJ,
                    by: actor,
                    field: fieldLabel,
                    from: String(fromVal || '—'),
                    to: String(toVal || '—'),
                  });
                }
              }
              for (const rmLog of removedProtectedLogs) {
                target.history.unshift({
                  at: nowTs,
                  date: todayJ,
                  by: actor,
                  field: 'حذف محصول دارای سابقه',
                  from: `${rmLog.name} (${rmLog.lineId})`,
                  to: `حذف با تأیید هشدار: ${rmLog.reasons.join('، ')}`,
                });
              }
              for (const modLog of modifiedProtectedLogs) {
                target.history.unshift({
                  at: nowTs,
                  date: todayJ,
                  by: actor,
                  field: `${modLog.field} (دارای سابقه)`,
                  from: `${modLog.name}: ${modLog.from || '—'}`,
                  to: `${modLog.to || '—'} (تأیید هشدار: ${modLog.reasons.join('، ')})`,
                });
              }
              if (target.history.length > 80) target.history = target.history.slice(0, 80);

              const nextParcel = payload.barcode
                ? {
                    receiver: payload.customerName,
                    city: payload.city || '',
                    date: target.parcel?.date || todayJ,
                    barcode: payload.barcode,
                    carrierId: payload.carrierId,
                  }
                : null;

              Object.assign(target, payload, {
                parcel: nextParcel,
                shipStatus: payload.barcode ? 'shipped' : target.shipStatus === 'shipped' ? 'unshipped' : target.shipStatus,
                delay: computeOrderDelayDays(payload.date, nextParcel?.date),
                updatedAt: nowTs,
              });
              if (payload.barcode && !s.parcels.some((p) => p.barcode === payload.barcode)) {
                s.parcels.unshift({
                  id: uid('prc'),
                  date: nextParcel.date,
                  name: payload.customerName,
                  city: payload.city,
                  barcode: payload.barcode,
                  carrierId: payload.carrierId,
                  orderId: target.id,
                  source: 'manual',
                });
              }
              target.tags = autoTagOrder(target, s.orders);
              const custRec = ctx.store.ensureCustomerForOrder(target);
              if (custRec) resolvedCustomerCode = custRec.code;
              syncLinkOrderBack(s, target);
            }
          } else {
            const todayJ = toJalaliISO();
            const created = {
              id: savedOrderId,
              code: ctx.store.nextOrderCode(),
              ...payload,
              status: barcode ? 'shipped' : 'pending',
              shipStatus: barcode ? 'shipped' : 'unshipped',
              parcel: barcode ? { receiver: customerName, city: city || '', date: todayJ, barcode, carrierId } : null,
              delay: barcode ? computeOrderDelayDays(payload.date, todayJ) : null,
              match_reason: barcode ? 'ثبت دستی در فرم سفارش' : '',
              src: linkOrder ? 'link' : 'manual',
              link_id: linkOrder?.id || '',
              barcode,
              carrierId,
              barcodeNotified: false,
              barcodeNotifiedAt: null,
              barcodeNotifiedBy: '',
              flagged: false,
              archived: false,
              tags: linkOrder ? ['لینک'] : [],
              history: [
                {
                  at: Date.now(),
                  date: todayJ,
                  by: actor,
                  field: 'ثبت سفارش',
                  from: '—',
                  to: `${product} · ${formatToman(valid.amount)}`,
                },
              ],
              returns: [],
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            created.tags = autoTagOrder(created, s.orders);
            s.orders.unshift(created);
            if (barcode && !s.parcels.some((p) => p.barcode === barcode)) {
              s.parcels.unshift({
                id: uid('prc'),
                date: todayJ,
                name: customerName,
                city,
                barcode,
                carrierId,
                orderId: created.id,
                source: 'manual',
              });
            }
            if (lateMatchOrder(s, created, { eligibleSuppliers: ordersMetaRepo.getMatchEligibleSuppliers() })) {
              lateMatchedBarcode = created.barcode;
            }
            const custRec = ctx.store.ensureCustomerForOrder(created);
            if (custRec) resolvedCustomerCode = custRec.code;

            if (linkOrder) {
              if (linkOrder.acc_code) {
                const reserved = ordersMetaRepo.reserveSpecificOrderCode(created.id, linkOrder.acc_code);
                if (reserved) created.code = reserved;
              }
              const lo = s.linkOrders.find((x) => x.id === linkOrder.id);
              if (lo) {
                lo.status = 'approved';
                lo.order_id = created.id;
                lo.reviewed_by = actor;
                lo.reviewed_at = Date.now();
                syncLinkOrderBack(s, created);
              }
            }
          }
        }, existing ? `ویرایش سفارش #${existing.oc || existing.code}` : `ثبت سفارش جدید برای ${customerName} (#${resolvedCustomerCode})`);

        // همگام‌سازی کد مشتری با crmRepo
        if (canonPhone && resolvedCustomerCode >= 1001) {
          crmRepo.setCustomerCode(canonPhone, resolvedCustomerCode);
        }

        ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
        ordersMetaRepo.setOm(savedOrderId, {
          ...(existing || lateMatchedBarcode ? {} : { ws: 'review' }),
          rt: isExchange ? 'x' : '',
          dpo: isDepositOnly,
        });
        if (lateMatchedBarcode) showToast('🎯 این سفارش با یک بارکد ذخیره‌شده از رسید پستی تطبیق خورد و ارسال‌شده ثبت شد.', 'ok');
        if (notes) ordersMetaRepo.setNote(savedOrderId, { s: ordersMetaRepo.getNote(savedOrderId).s, t: notes });
        ordersMetaRepo.recordEdit(savedOrderId, actor, existing ? 'ویرایش کامل فیلدهای سفارش' : 'ثبت سفارش جدید');

        // همگام‌سازی واحد خطوط و اعداد مالی با ماژول حسابداری (با بررسی صریح ماه بسته و سند تعدیل)
        const savedOrderRef = ctx.store.getState().orders.find((x) => x.id === savedOrderId) || { id: savedOrderId, ...payload };
        if (accRepo.isPeriodClosed(valid.normalizedDate)) {
          const calcEffSales = (ordObj) => {
            const p = Number(ordObj?.grossPrice ?? ordObj?.amountToman ?? ordObj?.amount ?? 0);
            const d = Math.max(0, Math.min(p, Number(ordObj?.discountAmount || 0)));
            if (d <= 0) return p;
            const sBp = Math.max(0, Math.min(10000, Math.trunc(Number(ordObj?.platformDiscountShareBp) || 0)));
            return p - d + Math.round((d * sBp) / 10000);
          };
          const prevTot = existing
            ? {
                sales: calcEffSales(existing),
                commission: 0,
                buy: Number(existing.accounting?.buyCost ?? 0),
                ship: Number(existing.accounting?.shipCost ?? 0),
                refund: 0,
              }
            : { sales: 0, commission: 0, buy: 0, ship: 0, refund: 0 };
          const nextTot = {
            sales: calcEffSales(savedOrderRef),
            commission: 0,
            buy: Number(savedOrderRef.accounting?.buyCost ?? 0),
            ship: Number(savedOrderRef.accounting?.shipCost ?? 0),
            refund: 0,
          };
          const adjDelta = computeOrderAdjustmentDelta(prevTot, nextTot);
          if (adjDelta.hasChange) {
            window.setTimeout(() => {
              openDialog({
                title: '📌 ثبت سند تعدیل برای ماه مالی بسته',
                html: `
                  <form id="ppadj-form" class="stack gap-sm">
                    <p class="small">سفارش متعلق به ماه بسته (<strong>${esc(valid.normalizedDate.slice(0, 7))}</strong>) است. اعداد ماه بسته تغییر نمی‌کنند و فقط اختلاف زیر در ماه باز فعلی ثبت می‌شود:</p>
                    <table class="data-table small">
                      <thead><tr><th>ردیف</th><th>اختلاف (تومان)</th></tr></thead>
                      <tbody>
                        <tr><td>فروش</td><td class="ltr">${formatToman(adjDelta.deltaSales)}</td></tr>
                        <tr><td>خرید</td><td class="ltr">${formatToman(adjDelta.deltaBuy)}</td></tr>
                        <tr><td>ارسال</td><td class="ltr">${formatToman(adjDelta.deltaShip)}</td></tr>
                        <tr><td><strong>اثر بر سود</strong></td><td class="ltr"><strong>${formatToman(adjDelta.deltaProfit)}</strong></td></tr>
                      </tbody>
                    </table>
                    <div class="field">
                      <label for="ppadj-reason">دلیل / توضیح تعدیل *</label>
                      <input class="input" id="ppadj-reason" required placeholder="مثال: اصلاح مبلغ پس از بستن ماه" />
                    </div>
                    <div class="toolbar justify-end gap-xs">
                      <button type="submit" class="btn btn-primary btn-sm">ثبت سند تعدیل در ماه باز</button>
                    </div>
                  </form>
                `,
                onMount(dlgBody, dlgClose) {
                  dlgBody.querySelector('#ppadj-form')?.addEventListener('submit', (ev) => {
                    ev.preventDefault();
                    const reason = cleanText(dlgBody.querySelector('#ppadj-reason')?.value || '', 240);
                    if (!reason) {
                      showToast('دلیل تعدیل الزامی است.', 'warn');
                      return;
                    }
                    try {
                      accRepo.recordOrderPeriodAdjustment({
                        orderId: savedOrderId,
                        orderDate: valid.normalizedDate,
                        reason,
                        ...adjDelta,
                        actor,
                      });
                      dlgClose();
                      showToast('سند تعدیل در ماه باز جاری ثبت شد ✔', 'ok');
                    } catch (err) {
                      showToast(err?.message || 'خطا در ثبت سند تعدیل', 'bad');
                    }
                  });
                },
              });
            }, 120);
          }
        } else {
          try {
            syncOrderFinFromOrderLines({
              order: savedOrderRef,
              accRepo,
              orderDate: valid.normalizedDate,
              shipCost,
              preserveBuyWhenHidden: !canSeeAccCost,
              actor,
            });
          } catch (err) {
            showToast(err?.message || 'خطا در همگام‌سازی حسابداری سفارش', 'bad');
          }
        }

        // محاسبه خودکار سطح جدید مشتری و اعلان تبریک به مدیر در صورت ارتقا
        const afterState = ctx.store.getState();
        const ordersForCustomerAfter = afterState.orders.filter((ord) => {
          if (ord.archived) return false;
          if (canonPhone && toCanonicalPhone(ord.phone) === canonPhone) return true;
          return Number(ord.customerCode) === resolvedCustomerCode;
        });
        const tierAfter = calculateCustomerTier(ordersForCustomerAfter);

        orderSaved = true;
        close();
        if (!existing && afterState.settings.alerts?.sound !== false) {
          playNotificationChime('order');
        }
        showToast(existing ? 'تغییرات سفارش ذخیره شد.' : 'سفارش جدید با موفقیت ثبت شد.', 'ok');

        if (getTierRank(tierAfter.tier) > getTierRank(tierBefore.tier)) {
          const celebMsg = `🎉 تبریک به مدیر! مشتری «${customerName}» (#${formatCodeFa(resolvedCustomerCode)}) به سطح ${tierAfter.tier} (${faNumber(tierAfter.points)} امتیاز) ارتقا یافت!`;
          window.setTimeout(() => {
            showToast(celebMsg, 'ok', 6500);
          }, 350);
          ctx.store.update(() => {}, `ارتقای سطح مشتری «${customerName}» از ${tierBefore.tier} به ${tierAfter.tier}`);
        }
        } finally {
          hideBusy(submitBtn);
          if (!orderSaved) orderFormSubmitting = false;
        }
      });
    },
  });
}

export function openLinkOrdersModal(ctx) {
  openLinkOrdersModalImpl(ctx, {
    onApprovePrefill: (linkItem) => openOrderFormModal(ctx, null, { linkOrder: linkItem }),
  });
}

export function openMessageCenterModal(ctx, { order = null, phone = '', name = '', templateId = '', extraContext = {} } = {}) {
  const baseTemplates = Array.isArray(ctx.store.getState().templates) ? ctx.store.getState().templates : [];
  const templates = baseTemplates.some((t) => t.id === PARTIAL_SHIPMENT_TEMPLATE_ID)
    ? baseTemplates
    : [
        ...baseTemplates,
        { id: PARTIAL_SHIPMENT_TEMPLATE_ID, title: 'ارسال جزئی (بسته)', body: PARTIAL_SHIPMENT_TEMPLATE_BODY },
      ];
  const targetPhone = order?.displayPhone || order?.phone || phone;
  const targetName = order?.customerName || name || 'مشتری';
  const cov = order ? computeOrderShipmentCoverage(order) : null;
  const partialCtx = order ? buildPartialShipmentContext(order) : { isPartial: false, barcode: '' };

  // انتخاب هوشمند قالب بر اساس وضعیت سفارش (ارسال جزئی / ارسال‌شده / در انتظار / بیعانه)
  let autoTplId = templateId;
  if (!autoTplId && order) {
    if (cov?.status === 'partial' && partialCtx.barcode) autoTplId = PARTIAL_SHIPMENT_TEMPLATE_ID;
    else if (order.parcel?.barcode || order.barcode) autoTplId = 'tpl_barcode';
    else if (order.paymentMethod === 'deposit' || ((order.deposit || 0) > 0 && (order.deposit || 0) < (order.amountToman || order.amount || 0))) {
      autoTplId = 'tpl_confirm';
    } else autoTplId = 'tpl_waiting';
  }
  const defaultTpl = templates.find((t) => t.id === autoTplId) || templates[0];
  const mergedCtx = {
    ...(order || { name: targetName }),
    code: order?.oc || order?.code || '',
    barcode: partialCtx.barcode || order?.parcel?.barcode || order?.barcode || '',
    shippedItems: partialCtx.shippedItems,
    remainingItems: partialCtx.remainingItems,
    carriers: ctx.store.getState()?.settings?.carriers || [],
    ...extraContext,
  };
  const initialBody = renderTemplate(defaultTpl?.body || '', mergedCtx);

  openDialog({
    title: `مرکز پیام · ${targetName}`,
    html: `
      <div class="field">
        <label for="mc-tpl">انتخاب قالب آماده (پشتیبانی از {نام} {محصول} {تاریخ} {کد} {بارکد})</label>
        <select class="select" id="mc-tpl">
          ${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === defaultTpl?.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="mc-body">متن پیام (قابل ویرایش)</label>
        <textarea class="textarea" id="mc-body" rows="5">${esc(initialBody)}</textarea>
      </div>
      <div id="mc-promo-area" class="field"></div>
      <div class="msg-grid">
        ${MESSENGERS.map((m) => `<button type="button" class="msg-tile msg-${esc(m.id)}" data-mc-ch="${esc(m.id)}"><span aria-hidden="true">${esc(m.icon)}</span>${esc(m.label)}</button>`).join('')}
        <button type="button" class="msg-tile msg-copy" id="mc-copy"><span aria-hidden="true">📋</span>فقط کپی</button>
      </div>
    `,
    onMount(body) {
      const tplSel = body.querySelector('#mc-tpl');
      const txtEl = body.querySelector('#mc-body');
      const promoArea = body.querySelector('#mc-promo-area');

      listPromoPhotos().then((photos) => {
        if (!promoArea || !photos.length) return;
        promoArea.innerHTML = `
          <label>عکس‌های آماده (کلیک برای کپی در کلیپ‌بورد)</label>
          <div class="photo-grid">
            ${photos
              .slice(0, 6)
              .map((p) => {
                const safeSrc = safeImageDataUrl(p.dataUrl);
                if (!safeSrc) return '';
                return `
              <button type="button" class="photo-thumb" data-mc-promo="${esc(p.id)}">
                <img src="${esc(safeSrc)}" alt="${esc(p.title)}" />
                <span class="small">${esc(p.title)}</span>
              </button>`;
              })
              .join('')}
          </div>
        `;
        promoArea.querySelectorAll('[data-mc-promo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const p = photos.find((x) => x.id === btn.dataset.mcPromo);
            if (!p) return;
            const ok = await copyDataUrlImageToClipboard(p.dataUrl);
            showToast(ok ? 'عکس آماده کپی شد؛ در پیام‌رسان Paste کنید.' : 'کپی تصویر پشتیبانی نشد.', ok ? 'ok' : 'warn');
          });
        });
      });

      tplSel?.addEventListener('change', () => {
        const found = templates.find((t) => t.id === tplSel.value);
        if (found) txtEl.value = renderTemplate(found.body, mergedCtx);
      });

      body.querySelector('#mc-copy')?.addEventListener('click', async () => {
        await copyToClipboard(txtEl.value);
        showToast('متن پیام کپی شد.', 'ok');
      });

      body.querySelectorAll('[data-mc-ch]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ch = btn.dataset.mcCh;
          const actor = ctx.store.getState().settings.operatorName || 'کاربر';
          await copyToClipboard(txtEl.value);
          const url = buildMessengerUrl(ch, targetPhone, txtEl.value);
          ctx.store.update((s) => {
            if (!Array.isArray(s.messages)) s.messages = [];
            s.messages.unshift({
              id: uid('msg'),
              phone: toCanonicalPhone(targetPhone) || targetPhone,
              customerName: targetName,
              orderId: order?.id || '',
              channel: ch,
              body: txtEl.value,
              date: toJalaliISO(),
              at: Date.now(),
              by: actor,
            });
            const activeTplId = tplSel?.value || autoTplId || templateId;
            if (order && (activeTplId === 'tpl_barcode' || activeTplId === PARTIAL_SHIPMENT_TEMPLATE_ID)) {
              const targetIdx = s.orders.findIndex((x) => x.id === order.id);
              if (targetIdx >= 0) {
                const target = s.orders[targetIdx];
                const targetBc = partialCtx.barcode || target.parcel?.barcode || target.barcode || '';
                if (Array.isArray(target.parcels) && target.parcels.length && targetBc) {
                  // تابع، target را درجا تغییر می‌دهد؛ خروجی‌اش نباید جای سفارش بنشیند
                  markParcelBarcodeNotified(target, targetBc, { actor, at: Date.now() });
                } else {
                  target.barcodeNotified = true;
                  target.barcodeNotifiedAt = Date.now();
                  target.barcodeNotifiedBy = actor;
                  target.updatedAt = Date.now();
                }
              }
            }
          }, `ارسال پیام (${ch}) به ${targetName}`);
          const safeTarget = safeUrl(url);
          if (safeTarget !== '#') {
            window.open(safeTarget, '_blank', 'noopener,noreferrer');
          }
          showToast('متن کپی شد، در تاریخچه ثبت شد و پیام‌رسان باز شد.', 'ok');
        });
      });
    },
  });
}

/**
 * ورود سفارش از اکسل (.xlsx / .csv) با تشخیص جدید / تکراری / به‌روزرسانی و برچسب‌زنی خودکار (مرحله ۵)
 */
export function openExcelImportModal(ctx) {
  const state = ctx.store.getState();
  const canDelRow = can(ctx.store.getRoleState(), 'o.importdel');
  let drafts = [];

  const classifyDrafts = (rawDrafts) =>
    rawDrafts.map((d) => {
      const tags = autoTagOrder(d, state.orders);
      const isDup = tags.includes('احتمال تکراری');
      return {
        ...d,
        tags,
        importKind: isDup ? 'duplicate' : 'new',
        approved: !isDup,
      };
    });

  const renderStaging = (body, close) => {
    const area = body.querySelector('#xlsx-staging');
    if (!area) return;
    if (!drafts.length) {
      area.innerHTML = '<p class="muted small">پس از انتخاب فایل اکسل یا CSV، ردیف‌ها با وضعیت جدید/تکراری و برچسب‌های خودکار برای بررسی نمایش داده می‌شوند.</p>';
      return;
    }
    const approvedCount = drafts.filter((d) => d.approved).length;
    const dupCount = drafts.filter((d) => d.importKind === 'duplicate').length;
    const missingPayCount = drafts.filter((d) => d.approved && !d.paymentMethod).length;
    const payEntries = Object.entries(PAYMENT_METHODS);

    area.innerHTML = `
      <div class="toolbar justify-between mb-2">
        <strong>آماده ثبت: ${faNumber(approvedCount)} از ${faNumber(drafts.length)} (احتمال تکراری: ${faNumber(dupCount)})</strong>
        <div class="toolbar">
          <button type="button" class="btn btn-sm" id="imp-only-new">فقط جدیدها</button>
          <button type="button" class="btn btn-sm" id="imp-all-on">تأیید همه</button>
          <button type="button" class="btn btn-primary btn-sm" id="imp-commit">✅ ثبت نهایی (${faNumber(approvedCount)})</button>
        </div>
      </div>
      ${
        missingPayCount > 0
          ? `<div class="notice notice-warn small mb-2 toolbar justify-between wrap gap-xs">
              <span>⚠️ ${faNumber(missingPayCount)} ردیف بدون روش پرداخت است. پیش از ثبت روش پرداخت را انتخاب کنید:</span>
              <div class="toolbar gap-xs">
                <select class="select select-sm" id="imp-bulk-pay">
                  <option value="">انتخاب یکجا...</option>
                  ${payEntries.map(([k, lbl]) => `<option value="${esc(k)}">${esc(lbl)}</option>`).join('')}
                </select>
                <button type="button" class="btn btn-sm btn-gold" id="imp-apply-bulk-pay">اعمال روی بدون‌روش‌ها</button>
              </div>
            </div>`
          : ''
      }
      <div class="scroll-y-md stack">
        ${drafts
          .map(
            (d, idx) => `
          <div class="order-card">
            <div class="order-card-top">
              <label class="small fw-bold">
                <input type="checkbox" data-imp-chk="${idx}" ${d.approved ? 'checked' : ''} />
                ${esc(d.customerName)} · <span class="mono">${esc(d.phone || 'بدون شماره')}</span>
                <span class="pill ${d.importKind === 'duplicate' ? 'pill-warn' : 'pill-ok'}">${d.importKind === 'duplicate' ? 'احتمال تکراری' : 'جدید'}</span>
              </label>
              <div class="toolbar gap-xs">
                <select class="select select-sm" data-imp-pay="${idx}" aria-label="روش پرداخت ردیف">
                  <option value="">روش پرداخت *</option>
                  ${payEntries.map(([k, lbl]) => `<option value="${esc(k)}" ${d.paymentMethod === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
                </select>
                ${canDelRow ? `<button type="button" class="btn btn-sm btn-danger" data-imp-del="${idx}">رد / حذف</button>` : ''}
              </div>
            </div>
            <div class="small muted">
              ${esc(d.product)} (${esc(d.color || '—')} / ${esc(d.size || '—')}) · ${esc(d.city || '—')} · ${formatToman(d.amount)}
            </div>
            ${d.tags?.length ? `<div class="toolbar mt-1">${d.tags.map((t) => `<span class="pill pill-warn">${esc(t)}</span>`).join('')}</div>` : ''}
          </div>`
          )
          .join('')}
      </div>
    `;

    area.querySelector('#imp-apply-bulk-pay')?.addEventListener('click', () => {
      const val = area.querySelector('#imp-bulk-pay')?.value || '';
      if (!val) {
        showToast('ابتدا یک روش پرداخت از لیست یکجا انتخاب کنید.', 'warn');
        return;
      }
      drafts.forEach((d) => {
        if (!d.paymentMethod) d.paymentMethod = val;
      });
      renderStaging(body, close);
    });
    area.querySelectorAll('[data-imp-pay]').forEach((sel) => {
      sel.addEventListener('change', () => {
        drafts[Number(sel.dataset.impPay)].paymentMethod = sel.value || '';
        renderStaging(body, close);
      });
    });
    area.querySelectorAll('[data-imp-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        drafts[Number(chk.dataset.impChk)].approved = chk.checked;
        renderStaging(body, close);
      });
    });
    area.querySelectorAll('[data-imp-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        drafts.splice(Number(btn.dataset.impDel), 1);
        renderStaging(body, close);
      });
    });
    area.querySelector('#imp-only-new')?.addEventListener('click', () => {
      drafts.forEach((d) => {
        d.approved = d.importKind !== 'duplicate';
      });
      renderStaging(body, close);
    });
    area.querySelector('#imp-all-on')?.addEventListener('click', () => {
      drafts.forEach((d) => {
        d.approved = true;
      });
      renderStaging(body, close);
    });
    area.querySelector('#imp-commit')?.addEventListener('click', () => {
      const selected = drafts.filter((d) => d.approved);
      if (!selected.length) {
        showToast('حداقل یک ردیف را برای ثبت انتخاب کنید.', 'warn');
        return;
      }
      const noPay = selected.filter((d) => !d.paymentMethod);
      if (noPay.length) {
        showToast(`روش پرداخت ${faNumber(noPay.length)} ردیف انتخاب نشده است.`, 'warn');
        return;
      }
      const createdOrders = [];
      const accSnapImport = (() => { try { return accRepo.getData() || {}; } catch { return {}; } })();
      const importCatalog = Array.isArray(accSnapImport.productCatalog) ? accSnapImport.productCatalog : [];
      ctx.store.update((s) => {
        const importDir = seedSupplierDirectory({
          currentDirectory: s.lists?.supplierDirectory || [],
          accSuppliers: accSnapImport.suppliers || [],
          listsSuppliers: s.lists?.suppliers || [],
          orders: s.orders || [],
          catalog: importCatalog,
        }).directory;
        for (const d of selected) {
          const catSup = !String(d.supplier || '').trim()
            ? lookupCatalogSupplier(d.product || '', importCatalog, importDir, accSnapImport.suppliers || [])
            : null;
          const sups = parseSuppliersList(d.supplier || catSup?.name || '', '');
          const ordId = uid('ord');
          const lineId = `${ordId}_ln_1`;
          const created = {
            id: ordId,
            code: ctx.store.nextOrderCode(),
            date: d.date || toJalaliISO(),
            customerName: d.customerName,
            phone: d.phone,
            city: detectCityFromAddress(d.address, d.city),
            address: d.address || '',
            postal_code: '',
            product: d.product,
            color: d.color || s.lists.colors[0] || '',
            size: d.size || '',
            amount: d.amount || 0,
            amountRial: (d.amount || 0) * 10,
            deposit: d.deposit || 0,
            paymentMethod: d.paymentMethod,
            seller: d.seller || s.lists.sellers[0] || '',
            supplier: sups[0] || 'نامشخص',
            sups,
            lines: [
              {
                lineId,
                name: d.product,
                qty: 1,
                unitPrice: d.amount || 0,
                buyPrice: 0,
                color: d.color || s.lists.colors[0] || '',
                size: String(d.size || ''),
                supplier: sups[0] || 'نامشخص',
                sourcing: isWarehouseSupplier(sups[0]) ? 'warehouse' : 'supplier',
              },
            ],
            status: d.barcode ? 'shipped' : 'pending',
            shipStatus: d.barcode ? 'shipped' : 'unshipped',
            carrierId: d.carrierId || 'post',
            barcode: d.barcode || '',
            parcel: d.barcode ? { receiver: d.customerName, city: d.city || '', date: d.date || toJalaliISO(), barcode: d.barcode, carrierId: d.carrierId || 'post' } : null,
            delay: null,
            match_reason: '',
            tags: d.tags || [],
            src: 'excel',
            barcodeNotified: false,
            flagged: false,
            archived: false,
            notes: d.notes || 'ورود از فایل اکسل',
            accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0 },
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          s.orders.unshift(created);
          createdOrders.push(created);
          const custRec = ctx.store.ensureCustomerForOrder(created);
          const cPh = toCanonicalPhone(created.phone);
          if (cPh && custRec?.code >= 1001) {
            crmRepo.ensureCustomerCode(cPh, custRec.code);
          }
        }
      }, `ورود ${selected.length} سفارش از فایل اکسل`);
      ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
      // همگام‌سازی سفارش‌های واردشده با حسابداری (با بررسی صریح ماه مالی بسته)
      const actor = ctx.store.getState().settings.operatorName || 'کاربر';
      let closedSkipped = 0;
      const openImportedOrders = [];
      for (const ord of createdOrders) {
        if (accRepo.isPeriodClosed(ord.date)) {
          closedSkipped += 1;
          try {
            accRepo.recordOrderPeriodAdjustment({
              orderId: ord.id,
              orderDate: ord.date,
              reason: 'ورود سفارش از فایل اکسل در ماه مالی بسته',
              deltaSales: Number(ord.amount) || 0,
              deltaCommission: 0,
              deltaBuy: 0,
              deltaShip: 0,
              deltaRefund: 0,
              actor,
            });
          } catch (err) {
            showToast(err?.message || 'خطا در ثبت سند تعدیل برای سفارش ایمپورت‌شده', 'bad');
          }
          continue;
        }
        try {
          syncOrderFinFromOrderLines({ order: ord, accRepo, orderDate: ord.date, actor });
          openImportedOrders.push(ord);
        } catch (err) {
          showToast(err?.message || `خطا در همگام‌سازی حسابداری سفارش #${ord.code}`, 'bad');
        }
      }
      if (openImportedOrders.length > 0) {
        try {
          accRepo.syncOrdersCashTxns(openImportedOrders, ordersMetaRepo.getAllOm(), { actor });
        } catch (err) {
          showToast(err?.message || 'خطا در بازسازی تراکنش‌های نقدی سفارش‌های ایمپورت‌شده', 'bad');
        }
      }
      close();
      if (closedSkipped > 0) {
        showToast(`${faNumber(selected.length)} سفارش وارد شد (${faNumber(closedSkipped)} سفارش در ماه بسته به‌صورت سند تعدیل در ماه جاری ثبت شد).`, 'warn');
      } else {
        showToast(`${faNumber(selected.length)} سفارش با موفقیت وارد سامانه شد.`, 'ok');
      }
    });
  };

  openDialog({
    title: '📥 ورود سفارش از فایل اکسل (.xlsx / .csv)',
    html: `
      <div class="stack">
        <p class="small muted">
          فایل اکسل یا CSV سفارش‌ها را انتخاب کنید. سیستم ستون‌های فارسی، تکراری‌ها و برچسب‌های نیاز به بررسی را خودکار تشخیص می‌دهد.
        </p>
        <div class="toolbar">
          <label class="btn btn-primary btn-sm">
            📂 انتخاب فایل اکسل (.xlsx / .csv)
            <input type="file" id="xlsx-file-input" accept=".xlsx,.xls,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-sm" id="xlsx-dl-template">⬇️ دانلود فایل نمونه استاندارد</button>
        </div>
        <div id="xlsx-staging"></div>
      </div>
    `,
    onMount(body, close) {
      renderStaging(body, close);
      body.querySelector('#xlsx-dl-template')?.addEventListener('click', () => {
        downloadSampleOrdersTemplate();
        showToast('فایل نمونه استاندارد دانلود شد.', 'ok');
      });
      body.querySelector('#xlsx-file-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const rows = await readSpreadsheetFile(file);
          const mapped = mapRowsToDraftOrders(rows, {
            seller: state.lists.sellers[0] || '',
            supplier: '',
            color: state.lists.colors[0] || '',
          });
          drafts = classifyDrafts(mapped);
          showToast(drafts.length ? `${faNumber(drafts.length)} ردیف برای بررسی آماده شد.` : 'ردیف معتبری پیدا نشد.', drafts.length ? 'ok' : 'warn');
          renderStaging(body, close);
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل اکسل', 'bad');
        }
        e.target.value = '';
      });
    },
  });
}

function loadSavedBarcodeQueue() {
  try {
    const raw = globalThis.localStorage?.getItem(BC_QUEUE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse(raw, null);
    return parsed && Array.isArray(parsed.orderIds) && parsed.orderIds.length ? parsed : null;
  } catch {
    return null;
  }
}

function saveBarcodeQueue(payload) {
  try {
    if (!payload) globalThis.localStorage?.removeItem(BC_QUEUE_STORAGE_KEY);
    else globalThis.localStorage?.setItem(BC_QUEUE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

export function openBarcodeQueueModal(ctx) {
  const getPendingPool = () =>
    getEnrichedOrders(ctx.store.getState()).filter(
      (o) => !o.archived && getUnnotifiedParcels(o).length > 0
    );

  let pool = getPendingPool();
  let selectedIds = new Set(pool.map((o) => o.id));
  let channel = 'whatsapp';
  let templateBody =
    'سلام {name} عزیز 🌹\nسفارش #{code} شما ({product}) با «{carrier}» ارسال شد.\nکد رهگیری مرسوله: {barcode}\nلینک پیگیری:\n{trackUrl}\nبا احترام، امپراطور چرم';

  let activeIds = [];
  let idx = 0;
  let sentIds = new Set();

  const buildBarcodeText = (o) => {
    const nextPrc = getUnnotifiedParcels(o)[0] || null;
    const partialCtx = buildPartialShipmentContext(o, nextPrc);
    const bc = String(nextPrc?.barcode || partialCtx.barcode || o.parcel?.barcode || o.barcode || '').trim();
    const tpl = partialCtx.isPartial ? PARTIAL_SHIPMENT_TEMPLATE_BODY : templateBody;
    return renderTemplate(tpl, {
      ...o,
      code: o.oc || o.code || '',
      barcode: bc,
      shippedItems: partialCtx.shippedItems,
      remainingItems: partialCtx.remainingItems,
      carriers: ctx.store.getState()?.settings?.carriers || [],
    });
  };

  const persistQueue = () => {
    if (!activeIds.length) saveBarcodeQueue(null);
    else {
      saveBarcodeQueue({
        channel,
        templateBody,
        orderIds: activeIds,
        idx,
        sentIds: Array.from(sentIds),
        updatedAt: Date.now(),
      });
    }
  };

  const markBarcodeSent = (order, msgText) => {
    const actor = ctx.store.getState().settings.operatorName || 'کاربر';
    const nextPrc = getUnnotifiedParcels(order)[0] || null;
    const sentBc = String(nextPrc?.barcode || order.parcel?.barcode || order.barcode || '').trim();
    ctx.store.update((s) => {
      const target = s.orders.find((x) => x.id === order.id);
      if (target) {
        if (sentBc && markParcelBarcodeNotified(target, sentBc, { actor }).ok) {
          // به‌روزرسانی بسته‌به‌بسته انجام شد
        } else {
          target.barcodeNotified = true;
          target.barcodeNotifiedAt = Date.now();
          target.barcodeNotifiedBy = actor;
          target.updatedAt = Date.now();
        }
      }
      if (!Array.isArray(s.messages)) s.messages = [];
      const dupMsg = s.messages.slice(0, 30).some(
        (m) => m.orderId === order.id && String(m.body || '') === String(msgText) && Date.now() - (m.at || 0) < 20 * 60 * 1000
      );
      if (!dupMsg) s.messages.unshift({
        id: uid('msg'),
        phone: toCanonicalPhone(order.phone) || order.phone,
        customerName: order.customerName,
        orderId: order.id,
        channel,
        body: msgText,
        date: toJalaliISO(),
        at: Date.now(),
        by: actor,
        barcodeQueue: true,
      });
    }, `ارسال کد رهگیری سفارش #${order.oc || order.code} (${channel})`);
  };

  const renderQueueModal = (body, close) => {
    const enrichedAll = getEnrichedOrders(ctx.store.getState());
    const saved = loadSavedBarcodeQueue();

    if (activeIds.length > 0) {
      const current = enrichedAll.find((o) => o.id === activeIds[idx]) || null;
      if (!current) {
        activeIds = [];
        saveBarcodeQueue(null);
        renderQueueModal(body, close);
        return;
      }
      const bc = String(current.parcel?.barcode || current.barcode || '').trim();
      const msgText = buildBarcodeText(current);
      const url = buildMessengerUrl(channel, current.displayPhone || current.phone, msgText);
      const pct = Math.round((sentIds.size / activeIds.length) * 100);

      body.innerHTML = `
        <div class="stack">
          <div class="card">
            <div class="toolbar justify-between">
              <strong>صف ارسال بارکد: مورد ${faNumber(idx + 1)} از ${faNumber(activeIds.length)}</strong>
              <span class="pill pill-ok">ارسال‌شده: ${faNumber(sentIds.size)}</span>
            </div>
            <progress class="bar-progress ok mt-2" max="100" value="${pct}"></progress>
          </div>

          <div class="card stack">
            <div class="toolbar justify-between">
              <div>
                <strong>#${formatCodeFa(current.oc || current.code)} · ${esc(current.customerName)}</strong>
                <div class="small muted mono ltr">${esc(current.displayPhone || current.phone)} · کد رهگیری: ${esc(bc)}</div>
              </div>
              ${renderTrackingButtonHtml(resolveOrderCarrierId(current), bc, ctx.store.getState()?.settings?.carriers)}
            </div>
            <label class="field">
              <span>متن پیام آماده ارسال</span>
              <textarea class="textarea" id="bq-step-text" rows="5">${esc(msgText)}</textarea>
            </label>
          </div>

          <div class="toolbar justify-between">
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bq-prev" ${idx <= 0 ? 'disabled' : ''}>قبلی</button>
              <button type="button" class="btn btn-sm" id="bq-copy">📋 کپی متن</button>
              <a class="btn btn-primary btn-sm" id="bq-open-app" href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">
                🚀 باز کردن ${esc(MESSENGERS.find((m) => m.id === channel)?.label || channel)}
              </a>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-gold btn-sm" id="bq-next">
                ${idx + 1 < activeIds.length ? '✓ ارسال شد و بعدی' : '✓ ارسال شد و پایان'}
              </button>
              <button type="button" class="btn btn-sm" id="bq-pause">⏸ توقف موقت</button>
              <button type="button" class="btn btn-sm btn-danger" id="bq-abort">لغو صف</button>
            </div>
          </div>
        </div>
      `;

      body.querySelector('#bq-copy')?.addEventListener('click', async () => {
        const txt = body.querySelector('#bq-step-text')?.value || msgText;
        const ok = await copyToClipboard(txt);
        showToast(ok ? 'متن بارکد کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      });

      body.querySelector('#bq-open-app')?.addEventListener('click', () => {
        const txt = body.querySelector('#bq-step-text')?.value || msgText;
        copyToClipboard(txt);
        logOutgoingMessage({ phone: current.phone, name: current.customerName, channel, body: txt, orderId: current.id, extra: { barcodeQueue: true } });
      });

      body.querySelector('#bq-prev')?.addEventListener('click', () => {
        if (idx > 0) {
          idx -= 1;
          persistQueue();
          renderQueueModal(body, close);
        }
      });

      body.querySelector('#bq-next')?.addEventListener('click', () => {
        const txt = body.querySelector('#bq-step-text')?.value || msgText;
        if (!sentIds.has(current.id)) {
          sentIds.add(current.id);
          markBarcodeSent(current, txt);
        }
        if (idx + 1 < activeIds.length) {
          idx += 1;
          persistQueue();
          renderQueueModal(body, close);
        } else {
          const cnt = sentIds.size;
          activeIds = [];
          sentIds = new Set();
          saveBarcodeQueue(null);
          pool = getPendingPool();
          selectedIds = new Set(pool.map((o) => o.id));
          showToast(`اطلاع‌رسانی بارکد برای ${faNumber(cnt)} سفارش تکمیل و ثبت شد ✔`, 'ok');
          renderQueueModal(body, close);
        }
      });

      body.querySelector('#bq-pause')?.addEventListener('click', () => {
        persistQueue();
        showToast('صف بارکد ذخیره شد؛ بعداً می‌توانید از همین سفارش ادامه دهید.', 'info');
        close();
      });

      body.querySelector('#bq-abort')?.addEventListener('click', () => {
        activeIds = [];
        sentIds = new Set();
        saveBarcodeQueue(null);
        pool = getPendingPool();
        selectedIds = new Set(pool.map((o) => o.id));
        renderQueueModal(body, close);
      });
      return;
    }

    pool = getPendingPool();
    const firstOrder = pool[0] || null;
    const livePreviewText = firstOrder ? buildBarcodeText(firstOrder) : '';

    if (!pool.length && !saved) {
      body.innerHTML = `
        <div class="stack bq-empty-compact">
          <div class="bq-empty-box">
            <strong>همهٔ بارکدها اطلاع‌رسانی شده‌اند ✓</strong>
            <span class="small muted">سفارش ارسال‌نشده‌ای در صف پیام بارکد نیست.</span>
          </div>
          <div class="toolbar justify-center">
            <button type="button" class="btn btn-sm btn-gold" id="bq-cam-scan">📷 اسکن بارکد با دوربین</button>
          </div>
        </div>
      `;
    } else {
      body.innerHTML = `
        <div class="stack">
          ${
            saved
              ? `<div class="alert-warn-panel toolbar justify-between">
                  <span class="small"><strong>⏸ صف بارکد ناتمام ذخیره شده است</strong> (${faNumber(saved.sentIds?.length || 0)} از ${faNumber(saved.orderIds.length)} ارسال شده)</span>
                  <div class="toolbar">
                    <button type="button" class="btn btn-primary btn-sm" id="bq-resume">▶ ادامه صف قبلی</button>
                    <button type="button" class="btn btn-sm btn-danger" id="bq-discard">حذف صف</button>
                  </div>
                </div>`
              : ''
          }

          ${
            pool.length
              ? `<div class="toolbar justify-between">
                  <strong>سفارش‌های آماده اطلاع‌رسانی: ${faNumber(pool.length)} مورد</strong>
                  <div class="toolbar">
                    <button type="button" class="btn btn-sm btn-gold" id="bq-cam-scan">📷 اسکن بارکد</button>
                    <select class="select" id="bq-channel" aria-label="پیام‌رسان">
                      ${MESSENGERS.map((m) => `<option value="${esc(m.id)}" ${channel === m.id ? 'selected' : ''}>${esc(m.icon)} ${esc(m.label)}</option>`).join('')}
                    </select>
                  </div>
                </div>

                <div class="card stack bq-preview-card">
                  <div class="toolbar justify-between">
                    <strong class="small">👁️ پیش‌نمایش پیام برای ${esc(firstOrder.customerName)} (#${formatCodeFa(firstOrder.oc || firstOrder.code)})</strong>
                  </div>
                  <div class="bq-live-preview" id="bq-live-preview">${esc(livePreviewText)}</div>
                  <details class="od-acc">
                    <summary class="small">✏️ ویرایش متن پیش‌فرض پیام</summary>
                    <div class="mt-2">
                      <textarea class="textarea" id="bq-tpl-body" rows="4">${esc(templateBody)}</textarea>
                    </div>
                  </details>
                </div>

                <div class="card stack">
                  <div class="toolbar justify-between">
                    <strong class="small">انتخاب‌شده: ${faNumber(selectedIds.size)} از ${faNumber(pool.length)}</strong>
                    <div class="toolbar">
                      <button type="button" class="btn btn-sm" id="bq-sel-all">انتخاب همه</button>
                      <button type="button" class="btn btn-sm" id="bq-sel-none">لغو همه</button>
                    </div>
                  </div>
                  <div class="scroll-y-md stack">
                    ${pool
                      .map(
                        (o) => `
                      <label class="toolbar justify-between item-check-row">
                        <span>
                          <input type="checkbox" data-bq-chk="${esc(o.id)}" ${selectedIds.has(o.id) ? 'checked' : ''} />
                          <strong>#${formatCodeFa(o.oc || o.code)} · ${esc(o.customerName)}</strong>
                          <span class="small muted mono ltr">${esc(o.parcel?.barcode || o.barcode)}</span>
                        </span>
                        <button type="button" class="btn btn-sm" data-bq-single="${esc(o.id)}">ارسال تکی</button>
                      </label>`
                      )
                      .join('')}
                  </div>
                </div>
                <div class="toolbar justify-end">
                  <button type="button" class="btn btn-primary" id="bq-start" ${selectedIds.size === 0 ? 'disabled' : ''}>
                    🚀 شروع ارسال نوبتی بارکد (${faNumber(selectedIds.size)} سفارش)
                  </button>
                </div>`
              : `<div class="bq-empty-box">
                  <strong>همهٔ بارکدها اطلاع‌رسانی شده‌اند ✓</strong>
                </div>`
          }
        </div>
      `;
    }

    body.querySelector('#bq-resume')?.addEventListener('click', () => {
      if (!saved) return;
      channel = saved.channel || channel;
      templateBody = saved.templateBody || templateBody;
      activeIds = saved.orderIds || [];
      idx = Math.min(saved.idx || 0, Math.max(0, activeIds.length - 1));
      sentIds = new Set(saved.sentIds || []);
      renderQueueModal(body, close);
    });

    body.querySelector('#bq-discard')?.addEventListener('click', () => {
      saveBarcodeQueue(null);
      renderQueueModal(body, close);
    });

    body.querySelector('#bq-channel')?.addEventListener('change', (e) => {
      channel = e.target.value;
    });

    body.querySelector('#bq-tpl-body')?.addEventListener('input', (e) => {
      templateBody = e.target.value;
      const previewEl = body.querySelector('#bq-live-preview');
      if (previewEl && firstOrder) {
        previewEl.textContent = buildBarcodeText(firstOrder);
      }
    });

    body.querySelector('#bq-cam-scan')?.addEventListener('click', () => {
      openCameraScannerModal({
        title: '📷 اسکن بارکد برای یافتن سفارش در صف',
        onDetected: (code) => {
          const found = enrichedAll.find(
            (o) => String(o.parcel?.barcode || o.barcode || '').includes(code) || String(o.oc || o.code) === code.replace(/^EMP-ORD-/i, '')
          );
          if (found) {
            activeIds = [found.id];
            idx = 0;
            sentIds = new Set();
            renderQueueModal(body, close);
          } else {
            showToast(`سفارشی با بارکد «${code}» پیدا نشد.`, 'warn');
          }
        },
      });
    });

    body.querySelector('#bq-sel-all')?.addEventListener('click', () => {
      selectedIds = new Set(pool.map((o) => o.id));
      renderQueueModal(body, close);
    });

    body.querySelector('#bq-sel-none')?.addEventListener('click', () => {
      selectedIds.clear();
      renderQueueModal(body, close);
    });

    body.querySelectorAll('[data-bq-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) selectedIds.add(chk.dataset.bqChk);
        else selectedIds.delete(chk.dataset.bqChk);
        const startBtn = body.querySelector('#bq-start');
        if (startBtn) {
          startBtn.disabled = selectedIds.size === 0;
          startBtn.textContent = `🚀 شروع ارسال نوبتی بارکد (${faNumber(selectedIds.size)} سفارش)`;
        }
      });
    });

    body.querySelectorAll('[data-bq-single]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const ord = enrichedAll.find((o) => o.id === btn.dataset.bqSingle);
        if (ord) openMessageCenterModal(ctx, { order: ord, templateId: 'tpl_barcode' });
      });
    });

    body.querySelector('#bq-start')?.addEventListener('click', () => {
      activeIds = pool.filter((o) => selectedIds.has(o.id)).map((o) => o.id);
      if (!activeIds.length) return;
      idx = 0;
      sentIds = new Set();
      persistQueue();
      renderQueueModal(body, close);
    });
  };

  openDialog({
    title: `📲 صف ارسال نوبتی بارکد (${faNumber(pool.length)} سفارش)`,
    html: '',
    onMount(body, close) {
      renderQueueModal(body, close);
    },
  });
}
