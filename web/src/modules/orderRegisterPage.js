/**
 * صفحه مستقل ثبت سفارش جدید (مرحله ۰ — دقیقاً منطبق با طرح مرجع چرم و کرم)
 * - چیدمان فشرده چندستونه ثابت در عرض ۳۶۰ / ۳۹۰ / ۴۱۲ (بدون شکستن به تک‌ستونی)
 * - پشتیبانی کامل از حالت تیره، بافت چرم CSS، آیکن‌های SVG (بدون ایموجی) و ارقام فارسی با جداکننده هزارگان
 * - رفع کامل ۸ خطای اصلی: PAYMENT_METHODS واقعی، آپلود رسید پس از تأیید سرور + دکمه «تلاش دوباره»،
 *   پیام صادقانه حالت آفلاین، عدم تخصیص کد سفارش محلی، خالی‌بودن پیش‌فرض رنگ/سایز/تأمین‌کننده،
 *   خطای ردیف بی‌نامِ قیمت‌دار و تأیید قیمت صفر، تأیید خروج روی تغییرات ذخیره‌نشده (Back/Esc)، و طرح‌های تخفیف پلتفرم
 */

import { esc, sessionStore } from '../core/security.js';
import { faNumber, formatCodeFa, toFaDigits, formatToman, parseAmount, toJalaliISO } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { toCanonicalPhone, buildAllCustomerProfiles, crmRepo } from '../core/crmEngine.js';
import { autoTagOrder, ordersMetaRepo } from '../core/ordersEngine.js';
import { accRepo, computeSharedDiscountBreakdown } from '../core/accountingEngine.js';
import { syncOrderFinFromOrderLines } from '../core/orderLines.js';
import { syncLinkOrderBack } from './ordersLinkModal.js';
import { workflowApi, fileToBase64, resolveClientWorkflowRole } from '../core/orderWorkflow.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { fetchProductCovers, fetchProductPhotoBlobUrl } from '../services/productPhotosApi.js';
import { seedSupplierDirectory, lookupCatalogSupplier, resolveSupplier } from '../core/supplierDirectory.js';
import { showToast, showBusy, hideBusy, pushOverlayHistory, clearOverlayHistoryTag } from '../ui/feedback.js';

const ICON_BACK = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
const ICON_CART = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>';
const ICON_USER = '<svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5z"/></svg>';
const ICON_PHONE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.34 1.77.65 2.6a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.48-1.22a2 2 0 0 1 2.11-.45c.83.31 1.7.53 2.6.65A2 2 0 0 1 22 16.92z"/></svg>';
const ICON_PIN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 1 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
const ICON_MAIL = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>';
const ICON_CHEV = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
const ICON_BAG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_BAG_LG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
const ICON_PLUS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
const ICON_WALLET = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h2"/></svg>';
const ICON_PCT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>';
const ICON_IMG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';
const ICON_CAM = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
const ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
const ICON_CALC = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="8" y2="10.01"/><line x1="12" y1="10" x2="12" y2="10.01"/><line x1="16" y1="10" x2="16" y2="10.01"/><line x1="8" y1="14" x2="8" y2="14.01"/><line x1="12" y1="14" x2="12" y2="14.01"/><line x1="16" y1="14" x2="16" y2="14.01"/><line x1="8" y1="18" x2="16" y2="18"/></svg>';
const ICON_CHECK = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

function formatFaGrouping(rawVal) {
  const s = String(rawVal ?? '').trim();
  const isNeg = /^[-−]/.test(s);
  const digits = s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
  if (!digits) return isNeg ? '-' : '';
  return `${isNeg ? '-' : ''}${toFaDigits(Number(digits).toLocaleString('en-US'))}`;
}

export function validateRegisterPayment(totals) {
  const paid = Math.max(0, Math.round(Number(totals?.paid) || 0));
  const finalAmount = Math.max(0, Math.round(Number(totals?.finalAmount) || 0));
  if (paid > finalAmount) {
    return { ok: false, error: 'مبلغ پرداختی نمی‌تواند بیشتر از مبلغ نهایی سفارش باشد.' };
  }
  return { ok: true };
}

export function calcRegisterTotals(lines, discountInput, discountType, paidVal) {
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

export function buildPaymentMethodOptions(state, accData = null) {
  const map = new Map(Object.entries(PAYMENT_METHODS));
  const channels = accData?.settings?.channels || state?.settings?.channels || [];
  if (Array.isArray(channels)) {
    for (const ch of channels) {
      if (ch && ch.key && ch.active !== false && ch.label && !map.has(ch.key)) {
        map.set(ch.key, String(ch.label));
      }
    }
  }
  const platforms = state?.settings?.platforms || state?.lists?.platforms || [];
  if (Array.isArray(platforms)) {
    for (const p of platforms) {
      if (typeof p === 'string' && p.trim() && !map.has(p.trim())) {
        map.set(p.trim(), p.trim());
      } else if (p && typeof p === 'object' && p.key && p.label && !map.has(p.key)) {
        map.set(p.key, String(p.label));
      }
    }
  }
  return Array.from(map.entries());
}

export function validateRegisterLines(lines, rawUnitInputs = []) {
  for (let i = 0; i < rawUnitInputs.length; i += 1) {
    if (/^[-−]/.test(String(rawUnitInputs[i] || '').trim())) {
      return { ok: false, error: 'قیمت کالا نمی‌تواند منفی باشد.', focusIdx: i, field: 'unitPrice' };
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    const name = String(ln.name || '').trim();
    const price = Number(ln.unitPrice) || 0;
    const hasExtra = price > 0 || (Number(ln.qty) || 1) > 1 || Boolean(String(ln.note || '').trim() || String(ln.color || '').trim() || String(ln.size || '').trim() || String(ln.supplier || '').trim());
    if (!name && hasExtra) {
      return { ok: false, error: `نام محصول در ردیف ${faNumber(i + 1)} خالی است.`, focusIdx: i, field: 'name' };
    }
  }
  const validLines = lines.filter((ln) => String(ln.name || '').trim());
  if (!validLines.length) {
    return { ok: false, error: 'حداقل یک کالا با نام وارد کنید.', focusIdx: 0, field: 'name' };
  }
  return { ok: true, validLines };
}

function normProdKey(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function openOrderRegisterPage(ctx, { linkOrder = null, prefill = null, onSaved = null } = {}) {
  const existingOverlay = document.getElementById('wf-v2-register-page');
  if (existingOverlay) existingOverlay.remove();

  const state = ctx.store.getState();
  const accData = (() => { try { return accRepo.getData(); } catch { return null; } })();
  const colors = Array.isArray(state.lists?.colors) ? state.lists.colors : [];
  const sizes = Array.isArray(state.lists?.sizes) ? state.lists.sizes : [];
  const sellers = Array.isArray(state.lists?.sellers) ? state.lists.sellers : [];
  const catalogList = Array.isArray(accData?.productCatalog) ? accData.productCatalog : [];
  const dirRes = seedSupplierDirectory({
    currentDirectory: state.lists?.supplierDirectory || [],
    accSuppliers: accData?.suppliers || [],
    listsSuppliers: state.lists?.suppliers || [],
    orders: state.orders || [],
    catalog: catalogList,
  });
  const suppliers = dirRes.directory.filter((e) => e.active).map((e) => e.name);
  const allProfiles = buildAllCustomerProfiles(state);
  const user = sessionStore.getUser?.() || null;
  const wfRole = resolveClientWorkflowRole(ctx.store.getRoleState?.() || user);
  const isAdmin = wfRole === 'admin';
  const paymentOptions = buildPaymentMethodOptions(state, accData);
  const discountPlans = (() => {
    try { return accRepo.listSharedDiscountPlans() || []; } catch { return []; }
  })();
  const orderDate = toJalaliISO();

  const customer = {
    phone: String(linkOrder?.phone || prefill?.phone || '').trim(),
    name: String(linkOrder?.name || prefill?.customerName || '').trim(),
    city: String(linkOrder?.city || prefill?.city || '').trim(),
    postal: String(linkOrder?.postal_code || prefill?.postal_code || '').trim(),
    address: String(linkOrder?.address || prefill?.address || '').trim(),
  };

  // رنگ، سایز و تأمین‌کننده به‌صورت پیش‌فرض خالی هستند (هیچ گزینهٔ اولی بی‌صدا انتخاب نمی‌شود؛ فقط اگر در کاتالوگ ثبت شده باشد پر می‌شود)
  const initialProductName = linkOrder?.product || prefill?.product || '';
  const initialCatSup = !prefill?.supplier && initialProductName
    ? lookupCatalogSupplier(initialProductName, catalogList, dirRes.directory, accData?.suppliers || [])
    : null;
  const lines = [
    {
      lineId: `ln_${Date.now()}_0`,
      name: initialProductName,
      color: prefill?.color || '',
      size: prefill?.size || '',
      qty: 1,
      unitPrice: Number(linkOrder?.amount || prefill?.amount || 0) || 0,
      supplier: prefill?.supplier || '',
      note: '',
      noteOpen: false,
    },
  ];
  if (!lines[0].supplier && initialCatSup?.name && initialCatSup.active !== false) {
    lines[0].supplier = initialCatSup.name;
  }

  const receiptFiles = [];
  const previewUrls = [];
  const productCoverUrls = new Map();
  let productCoversByName = new Map();
  let failedReceipts = [];
  let savedOrderObj = null;
  let postSaveCustomerDone = false;
  let postSaveMetaDone = false;
  let postSaveFinDone = false;
  let postSaveCashDone = false;
  let linkOrderApproved = false;
  let serverConfirmed = false;
  let isSubmitting = false;
  let submittedDone = false;
  let confirmResolver = null;
  let allowHistoryPop = false;

  const initialSnapshot = JSON.stringify({
    customer,
    lines: lines.map((l) => ({ n: l.name, c: l.color, s: l.size, q: l.qty, p: l.unitPrice, sup: l.supplier, nt: l.note })),
    paid: String(parseAmount(linkOrder?.amount || '')),
    disc: '0',
    note: linkOrder ? 'ثبت‌شده از سفارش لینکی' : '',
  });

  const overlay = document.createElement('div');
  overlay.id = 'wf-v2-register-page';
  overlay.className = 'wf-v2-overlay ro-page';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'ثبت سفارش جدید');

  const revokePreviews = () => {
    while (previewUrls.length) {
      try { URL.revokeObjectURL(previewUrls.pop()); } catch { /* ignore */ }
    }
  };
  const revokeCovers = () => {
    for (const u of productCoverUrls.values()) {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    }
    productCoverUrls.clear();
  };

  const getPaidRaw = () => overlay.querySelector('#reg-paid')?.value || '';
  const getDiscRaw = () => overlay.querySelector('#reg-discount')?.value || '';
  const getNoteRaw = () => overlay.querySelector('#reg-note')?.value || '';

  const isDirty = () => {
    if (submittedDone) return false;
    if (receiptFiles.length > 0) return true;
    const cur = JSON.stringify({
      customer,
      lines: lines.map((l) => ({ n: l.name, c: l.color, s: l.size, q: l.qty, p: l.unitPrice, sup: l.supplier, nt: l.note })),
      paid: String(parseAmount(getPaidRaw())),
      disc: String(parseAmount(getDiscRaw())),
      note: getNoteRaw().trim(),
    });
    return cur !== initialSnapshot;
  };

  const askConfirm = ({ title, message, confirmText = 'تأیید', cancelText = 'انصراف' }) => new Promise((resolve) => {
    const bd = overlay.querySelector('#reg-confirm-bd');
    const tEl = overlay.querySelector('#reg-confirm-title');
    const mEl = overlay.querySelector('#reg-confirm-msg');
    const okBtn = overlay.querySelector('#reg-confirm-ok');
    const caBtn = overlay.querySelector('#reg-confirm-cancel');
    if (!bd || !okBtn || !caBtn) { resolve(true); return; }
    tEl.textContent = title;
    mEl.textContent = message;
    okBtn.textContent = confirmText;
    caBtn.textContent = cancelText;
    bd.hidden = false;
    confirmResolver = (val) => {
      bd.hidden = true;
      confirmResolver = null;
      resolve(val);
    };
  });

  const doCloseImmediate = ({ fromPopState = false } = {}) => {
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('popstate', onPopState);
    revokePreviews();
    revokeCovers();
    overlay.remove();
    if (!fromPopState) {
      clearOverlayHistoryTag();
    }
  };

  const requestClose = async ({ fromPopState = false } = {}) => {
    if (confirmResolver) {
      confirmResolver(false);
      if (fromPopState) pushOverlayHistory('order-register');
      return;
    }
    const custSheet = overlay.querySelector('#reg-cust-sheet-bd');
    if (document.getElementById('pp-sheet-bd')) {
      return;
    }
    if (custSheet && !custSheet.hidden) {
      custSheet.hidden = true;
      if (fromPopState) pushOverlayHistory('order-register');
      return;
    }
    if (failedReceipts.length > 0 && savedOrderObj) {
      const ok = await askConfirm({
        title: 'آپلود رسید کامل نشده است',
        message: 'هنوز رسیدها روی سرور آپلود نشده‌اند. بدون تکمیل آپلود خارج شوید؟',
        confirmText: 'خروج بدون آپلود',
        cancelText: 'بازگشت و تلاش دوباره',
      });
      if (!ok) {
        if (fromPopState) pushOverlayHistory('order-register');
        return;
      }
      doCloseImmediate({ fromPopState });
      return;
    }
    if (isDirty()) {
      const ok = await askConfirm({
        title: 'تغییرات ذخیره نشده‌اند',
        message: 'اطلاعات فرم هنوز ثبت نشده است. می‌خواهید بدون ذخیره خارج شوید؟',
        confirmText: 'خروج بدون ذخیره',
        cancelText: 'ادامه ویرایش',
      });
      if (!ok) {
        if (fromPopState) pushOverlayHistory('order-register');
        return;
      }
    }
    doCloseImmediate({ fromPopState });
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      if (document.getElementById('pp-sheet-bd')) return;
      ev.preventDefault();
      requestClose();
    }
  };
  const onPopState = () => {
    if (allowHistoryPop) return;
    if (document.getElementById('pp-sheet-bd')) return;
    requestClose({ fromPopState: true });
  };
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('popstate', onPopState);
  pushOverlayHistory('order-register');

  const renderCustomerCardHtml = () => {
    const hasCust = Boolean(customer.name || customer.phone || customer.city || customer.address);
    if (!hasCust) {
      return `
        <span class="ro-cust-avatar" aria-hidden="true">${ICON_USER}</span>
        <div class="ro-cust-text">
          <span class="ro-cust-empty-lbl">انتخاب یا افزودن مشتری</span>
          <span class="ro-cust-empty-sub">برای وارد کردن تلفن، نام، شهر و آدرس لمس کنید</span>
        </div>
        <span class="ro-cust-ico" aria-hidden="true">${ICON_CHEV}</span>
      `;
    }
    const addrText = [customer.city, customer.address].filter(Boolean).join('، ') || 'بدون آدرس';
    const postText = customer.postal ? toFaDigits(customer.postal) : 'کد پستی ثبت نشده';
    return `
      <div class="ro-cust-col">
        <span class="ro-cust-avatar" aria-hidden="true">${ICON_USER}</span>
        <div class="ro-cust-text">
          <span class="ro-cust-line"><span>${esc(customer.name || 'مشتری جدید')}</span></span>
          <span class="ro-cust-line is-sub"><span class="ro-cust-ico">${ICON_PHONE}</span><span>${esc(customer.phone ? toFaDigits(customer.phone) : 'بدون تلفن')}</span></span>
        </div>
      </div>
      <span class="ro-cust-div" aria-hidden="true"></span>
      <div class="ro-cust-col">
        <div class="ro-cust-text">
          <span class="ro-cust-line"><span class="ro-cust-ico">${ICON_PIN}</span><span>${esc(addrText)}</span></span>
          <span class="ro-cust-line is-sub"><span class="ro-cust-ico">${ICON_MAIL}</span><span>${esc(postText)}</span></span>
        </div>
      </div>
    `;
  };

  const renderLinesHtml = () => lines.map((ln, idx) => {
    const coverUrl = productCoverUrls.get(normProdKey(ln.name)) || '';
    const colorOpts = colors.map((c) => `<option value="${esc(c)}" ${ln.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const sizeOpts = sizes.map((s) => `<option value="${esc(s)}" ${ln.size === s ? 'selected' : ''}>${esc(toFaDigits(s))}</option>`).join('');
    const supOpts = suppliers.map((s) => `<option value="${esc(s)}" ${ln.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('');
    const extraColor = ln.color && !colors.includes(ln.color) ? `<option value="${esc(ln.color)}" selected>${esc(ln.color)}</option>` : '';
    const extraSize = ln.size && !sizes.includes(ln.size) ? `<option value="${esc(ln.size)}" selected>${esc(ln.size)}</option>` : '';
    const extraSup = ln.supplier && !suppliers.includes(ln.supplier) ? `<option value="${esc(ln.supplier)}" selected>${esc(ln.supplier)}</option>` : '';
    return `
      <div class="ro-prod-card" data-reg-line="${idx}">
        <div class="ro-prod-grid">
          <div class="ro-prod-thumb" data-prod-thumb="${idx}" aria-hidden="true">
            ${coverUrl ? `<img src="${coverUrl}" alt="${esc(ln.name || 'محصول')}" />` : ICON_BAG_LG}
          </div>
          <div class="ro-prod-mid">
            <input class="ro-input is-name" data-ln-f="name" data-idx="${idx}" value="${esc(ln.name)}" placeholder="نام محصول *" />
            <select class="ro-select is-sup" data-ln-f="supplier" data-idx="${idx}" aria-label="تأمین‌کننده">
              <option value="">تأمین‌کننده: —</option>
              ${supOpts}${extraSup}
            </select>
            <div class="ro-qty-row">
              <div class="ro-qty-step" aria-label="تعداد">
                <button type="button" class="ro-qty-btn" data-qty-dec="${idx}" aria-label="کاهش تعداد">−</button>
                <input class="ro-qty-val ltr" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="999" data-ln-f="qty" data-idx="${idx}" value="${esc(toFaDigits(String(ln.qty)))}" />
                <button type="button" class="ro-qty-btn" data-qty-inc="${idx}" aria-label="افزایش تعداد">+</button>
              </div>
              <span class="ro-mini-lbl">عدد</span>
            </div>
          </div>
          <div class="ro-prod-end">
            <div class="ro-prod-end-top">
              <span class="ro-mini-lbl">قیمت (تومان)</span>
              ${lines.length > 1
                ? `<button type="button" class="ro-trash-btn" data-reg-rm="${idx}" aria-label="حذف محصول">${ICON_TRASH}</button>`
                : ''}
            </div>
            <input class="ro-input is-price" type="text" inputmode="numeric" data-toman-input data-ln-f="unitPrice" data-idx="${idx}" value="${ln.unitPrice ? esc(formatFaGrouping(ln.unitPrice)) : ''}" placeholder="۰" />
          </div>
        </div>
        <div class="ro-prod-meta-row">
          <select class="ro-meta-sel" data-ln-f="color" data-idx="${idx}" aria-label="رنگ">
            <option value="">رنگ: —</option>
            ${colorOpts}${extraColor}
          </select>
          <select class="ro-meta-sel" data-ln-f="size" data-idx="${idx}" aria-label="سایز">
            <option value="">سایز: —</option>
            ${sizeOpts}${extraSize}
          </select>
          <button type="button" class="ro-note-toggle ${ln.noteOpen || ln.note ? 'is-open' : ''}" data-note-toggle="${idx}">＋ یادداشت</button>
        </div>
        <div class="ro-note-wrap" data-note-wrap="${idx}" ${ln.noteOpen || ln.note ? '' : 'hidden'}>
          <input class="ro-input" data-ln-f="note" data-idx="${idx}" value="${esc(ln.note)}" placeholder="یادداشت این محصول..." />
        </div>
      </div>
    `;
  }).join('');

  const defaultSeller = String(linkOrder?.seller || user?.name || sellers[0] || '').trim();
  const sellerOptions = Array.from(new Set([defaultSeller, ...sellers].filter(Boolean)));
  const sellerControlHtml = isAdmin
    ? `<select class="ro-select" id="reg-seller">${sellerOptions.map((s) => `<option value="${esc(s)}" ${s === defaultSeller ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>`
    : `<input class="ro-input" id="reg-seller" value="${esc(defaultSeller)}" readonly />`;

  overlay.innerHTML = `
    <header class="ro-header">
      <div class="ro-header-status">
        <span class="ro-cart-badge" aria-hidden="true">${ICON_CART}<span class="ro-cart-count" id="reg-cart-count">${faNumber(lines.length)}</span></span>
        <span class="ro-status-pill"><span class="ro-status-dot is-warn"></span>در حال ثبت</span>
      </div>
      <div class="ro-header-center">
        <h2 class="ro-header-title">ثبت سفارش</h2>
        <div class="ro-header-sub">سریع و کامل</div>
      </div>
      <button type="button" class="ro-back-circle" id="reg-close-btn" aria-label="بازگشت">${ICON_BACK}</button>
    </header>

    <form id="reg-order-form" class="ro-body" novalidate>
      <button type="button" class="ro-cust-card ${customer.name || customer.phone || customer.city || customer.address ? '' : 'is-empty'}" id="reg-cust-card" aria-label="ویرایش اطلاعات مشتری">
        ${renderCustomerCardHtml()}
      </button>

      <details class="ro-section" open>
        <summary class="ro-sec-head">
          <span class="ro-sec-title">${ICON_BAG} <span>محصولات سفارش (<span id="reg-lines-count">${faNumber(lines.length)}</span>)</span></span>
          <span class="ro-sec-chev" aria-hidden="true">${ICON_CHEV}</span>
        </summary>
        <div class="ro-sec-body">
          <div id="reg-lines-wrap" class="ro-lines-stack">${renderLinesHtml()}</div>
          <div class="ro-add-actions">
            <button type="button" class="ro-add-prod-btn" id="reg-add-line">${ICON_PLUS} <span>افزودن محصول</span></button>
            <button type="button" class="ro-pick-prod-btn" id="reg-pick-products">${ICON_BAG} <span>انتخاب از لیست محصولات</span></button>
          </div>
        </div>
      </details>

      <div class="ro-split-2">
        <section class="ro-split-card">
          <div class="ro-split-head">
            <span class="ro-split-ico" aria-hidden="true">${ICON_WALLET}</span>
            <span>مبلغ پرداختی</span>
          </div>
          <div class="ro-split-body">
            <div class="ro-amount-box">
              <input class="ro-input is-big" id="reg-paid" type="text" inputmode="numeric" data-toman-input value="${linkOrder?.amount ? esc(formatFaGrouping(linkOrder.amount)) : ''}" placeholder="۰" aria-label="مبلغ پرداختی به تومان" />
              <span class="ro-amount-unit">تومان</span>
            </div>
            <select class="ro-select" id="reg-pay-method" aria-label="روش پرداخت">
              ${paymentOptions.map(([k, lbl]) => `<option value="${esc(k)}">${esc(lbl)}</option>`).join('')}
            </select>
          </div>
        </section>

        <section class="ro-split-card">
          <div class="ro-split-head">
            <span class="ro-split-ico" aria-hidden="true">${ICON_PCT}</span>
            <span>تخفیف</span>
          </div>
          <div class="ro-split-body">
            <select class="ro-select" id="reg-discount-type" aria-label="نوع محاسبه تخفیف">
              <option value="amount">مبلغی (تومان)</option>
              <option value="percent">درصدی (%)</option>
            </select>
            <div class="ro-amount-box">
              <input class="ro-input is-big" id="reg-discount" type="text" inputmode="numeric" data-toman-input value="۰" aria-label="مقدار تخفیف" />
              <span class="ro-amount-unit" id="reg-disc-unit">تومان</span>
            </div>
            <select class="ro-select" id="reg-discount-plan" aria-label="طرح تخفیف پلتفرم">
              <option value="cash" data-share-bp="0">نقدی عادی (سهم ۰٪)</option>
              ${discountPlans.map((p) => `<option value="${esc(p.id)}" data-share-bp="${Number(p.platformShareBp) || 0}" data-plat="${esc(p.platform || '')}">${esc(p.name)} (${faNumber((Number(p.platformShareBp) || 0) / 100)}٪)</option>`).join('')}
            </select>
          </div>
        </section>
      </div>
      <div class="ro-disc-preview" id="reg-discount-preview" hidden></div>

      <section class="ro-section">
        <div class="ro-sec-head">
          <span class="ro-sec-title">${ICON_IMG} <span>رسید و پرداخت</span></span>
          <span class="ro-sec-subtag">مخفی از بسته‌بند</span>
        </div>
        <div class="ro-sec-body">
          <div class="ro-rcpt-strip" id="reg-receipt-row">
            <div id="reg-receipt-thumbs" class="ro-rcpt-strip"></div>
            <label class="ro-upload-tile" for="reg-receipt">
              ${ICON_CAM}
              <span>افزودن عکس</span>
              <input type="file" id="reg-receipt" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
            </label>
          </div>
          <div class="ro-rcpt-fail-bar" id="reg-rcpt-fail" hidden>
            <span id="reg-rcpt-fail-txt">آپلود برخی رسیدها انجام نشد.</span>
            <button type="button" class="ro-retry-btn" id="reg-retry-upload-btn">تلاش دوباره</button>
          </div>
          <label class="ro-check-line">
            <input type="checkbox" id="reg-hold-deposit" />
            <span>کنارگذاشته / منتظر تسویه (تا تسویه به صف فوری انبار نرود)</span>
          </label>
        </div>
      </section>

      <section class="ro-section">
        <div class="ro-sec-head">
          <span class="ro-sec-title">${ICON_EDIT} <span>توضیحات سفارش</span></span>
        </div>
        <div class="ro-sec-body">
          <textarea class="ro-textarea" id="reg-note" rows="2" placeholder="توضیحات تکمیلی را اینجا بنویسید...">${esc(linkOrder ? 'ثبت‌شده از سفارش لینکی' : '')}</textarea>
          <div class="ro-seller-row">
            <span>فروشنده:</span>
            ${sellerControlHtml}
          </div>
        </div>
      </section>

      <div class="ro-summary-line" id="reg-summary">
        <span>جمع: <strong id="reg-sum-sub">۰ تومان</strong></span>
        <span>تخفیف: <strong id="reg-sum-disc">۰ تومان</strong></span>
        <span class="is-due">مانده: <strong id="reg-sum-rem">۰ تومان</strong></span>
      </div>
    </form>

    <footer class="ro-footer">
      <div class="ro-footer-inner">
        <button type="submit" form="reg-order-form" class="ro-foot-submit" id="reg-submit-btn">${ICON_CHECK} <span>ثبت سفارش نهایی</span></button>
        <div class="ro-foot-total">
          <span class="ro-cust-ico" aria-hidden="true">${ICON_CALC}</span>
          <div class="ro-foot-total-text">
            <span class="ro-foot-total-lbl">جمع کل</span>
            <span class="ro-foot-total-val" id="reg-foot-final">۰ تومان</span>
          </div>
        </div>
      </div>
    </footer>

    <!-- برگه پایینی ویرایش اطلاعات مشتری -->
    <div class="ro-sheet-backdrop" id="reg-cust-sheet-bd" hidden>
      <div class="ro-sheet" role="dialog" aria-label="ویرایش اطلاعات مشتری">
        <div class="ro-sheet-handle" aria-hidden="true"></div>
        <h3 class="ro-sheet-title"><span>اطلاعات مشتری و ارسال</span></h3>
        <div class="ro-sheet-grid">
          <div class="ro-sheet-field is-full">
            <label for="reg-phone">شماره تماس *</label>
            <input class="ro-input ltr" id="reg-phone" inputmode="tel" value="${esc(customer.phone)}" placeholder="0912..." />
            <div class="ro-cust-match-list" id="reg-cust-match"></div>
          </div>
          <div class="ro-sheet-field">
            <label for="reg-name">نام و نام خانوادگی *</label>
            <input class="ro-input" id="reg-name" value="${esc(customer.name)}" placeholder="نام مشتری" />
          </div>
          <div class="ro-sheet-field">
            <label for="reg-city">شهر *</label>
            <input class="ro-input" id="reg-city" value="${esc(customer.city)}" placeholder="مثلاً تهران" />
          </div>
          <div class="ro-sheet-field is-full">
            <label for="reg-postal">کد پستی</label>
            <input class="ro-input ltr" id="reg-postal" inputmode="numeric" value="${esc(customer.postal)}" placeholder="۱۰ رقم" />
          </div>
          <div class="ro-sheet-field is-full">
            <label for="reg-address">آدرس کامل</label>
            <textarea class="ro-textarea" id="reg-address" rows="2" placeholder="خیابان، کوچه، پلاک، واحد...">${esc(customer.address)}</textarea>
          </div>
        </div>
        <div class="ro-sheet-actions">
          <button type="button" class="ro-sheet-btn-main" id="reg-cust-save">تأیید مشتری</button>
          <button type="button" class="ro-sheet-btn-sec" id="reg-cust-cancel">بستن</button>
        </div>
      </div>
    </div>

    <!-- دیالوگ تأیید داخلی (خروج / قیمت صفر) -->
    <div class="ro-sheet-backdrop" id="reg-confirm-bd" hidden>
      <div class="ro-sheet" role="alertdialog" aria-modal="true">
        <div class="ro-sheet-handle" aria-hidden="true"></div>
        <h3 class="ro-sheet-title" id="reg-confirm-title">تأیید</h3>
        <p class="small" id="reg-confirm-msg"></p>
        <div class="ro-sheet-actions">
          <button type="button" class="ro-sheet-btn-main" id="reg-confirm-ok">تأیید</button>
          <button type="button" class="ro-sheet-btn-sec" id="reg-confirm-cancel">انصراف</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const wireTomanEl = (input) => {
    if (!input || input.dataset?.roTomanBound === '1') return;
    input.dataset.roTomanBound = '1';
    input.addEventListener('input', () => {
      if (input.id === 'reg-discount' && discountTypeEl.value === 'percent') {
        const s = String(input.value || '').trim();
        const isNeg = /^[-−]/.test(s);
        const fa = isNeg ? `-${toFaDigits(s.slice(1).replace(/[^\d۰-۹٠-٩]/g, ''))}` : toFaDigits(s.replace(/[^\d۰-۹٠-٩]/g, ''));
        if (input.value !== fa) input.value = fa;
        return;
      }
      const formatted = formatFaGrouping(input.value);
      if (input.value !== formatted) input.value = formatted;
    });
  };
  const wireAllInputs = () => {
    overlay.querySelectorAll('[data-toman-input]').forEach(wireTomanEl);
    import('../ui/numericInput.js').then((m) => m.enhanceNumericInputs(overlay)).catch(() => {});
  };
  wireAllInputs();

  const custCardEl = overlay.querySelector('#reg-cust-card');
  const custSheetBd = overlay.querySelector('#reg-cust-sheet-bd');
  const linesWrap = overlay.querySelector('#reg-lines-wrap');
  const discountEl = overlay.querySelector('#reg-discount');
  const discountTypeEl = overlay.querySelector('#reg-discount-type');
  const discountPlanEl = overlay.querySelector('#reg-discount-plan');
  const discUnitEl = overlay.querySelector('#reg-disc-unit');
  const discPrevEl = overlay.querySelector('#reg-discount-preview');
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
  const rcptFailBar = overlay.querySelector('#reg-rcpt-fail');
  const rcptFailTxt = overlay.querySelector('#reg-rcpt-fail-txt');

  overlay.querySelector('#reg-confirm-ok').addEventListener('click', () => confirmResolver?.(true));
  overlay.querySelector('#reg-confirm-cancel').addEventListener('click', () => confirmResolver?.(false));

  const syncCustStateFromInputs = () => {
    customer.phone = phoneEl.value.trim();
    customer.name = nameEl.value.trim();
    customer.city = cityEl.value.trim();
    customer.postal = postalEl.value.trim();
    customer.address = addrEl.value.trim();
    const hasCust = Boolean(customer.name || customer.phone || customer.city || customer.address);
    custCardEl.classList.toggle('is-empty', !hasCust);
    custCardEl.innerHTML = renderCustomerCardHtml();
  };

  custCardEl.addEventListener('click', () => {
    phoneEl.value = customer.phone;
    nameEl.value = customer.name;
    cityEl.value = customer.city;
    postalEl.value = customer.postal;
    addrEl.value = customer.address;
    custSheetBd.hidden = false;
    phoneEl.focus();
  });
  overlay.querySelector('#reg-cust-save').addEventListener('click', () => {
    syncCustStateFromInputs();
    custSheetBd.hidden = true;
  });
  overlay.querySelector('#reg-cust-cancel').addEventListener('click', () => {
    custSheetBd.hidden = true;
  });
  custSheetBd.addEventListener('click', (ev) => {
    if (ev.target === custSheetBd) custSheetBd.hidden = true;
  });

  const renderMatchSuggestions = () => {
    const canon = toCanonicalPhone(phoneEl.value);
    const hits = canon && canon.length >= 6
      ? allProfiles.filter((p) => p.phone && p.phone.includes(canon)).slice(0, 4)
      : [];
    matchEl.innerHTML = hits.map((p, i) => `<button type="button" class="ro-cust-match-item" data-match-i="${i}"><span>${esc(p.name || 'بدون نام')}</span><span>${esc(p.city || '')}</span></button>`).join('');
    matchEl.querySelectorAll('[data-match-i]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = hits[Number(btn.dataset.matchI)];
        if (!p) return;
        phoneEl.value = p.displayPhone || p.phone || phoneEl.value;
        if (p.name) nameEl.value = p.name;
        if (p.city) cityEl.value = p.city;
        if (p.postal_code) postalEl.value = p.postal_code;
        if (p.address) addrEl.value = p.address;
        matchEl.innerHTML = '';
        syncCustStateFromInputs();
      });
    });
  };
  phoneEl.addEventListener('input', () => {
    renderMatchSuggestions();
    const canon = toCanonicalPhone(phoneEl.value);
    const prof = canon ? allProfiles.find((p) => p.phone === canon) : null;
    if (prof) {
      if (!nameEl.value.trim() && prof.name) nameEl.value = prof.name;
      if (!cityEl.value.trim() && prof.city) cityEl.value = prof.city;
      if (!postalEl.value.trim() && prof.postal_code) postalEl.value = prof.postal_code;
      if (!addrEl.value.trim() && prof.address) addrEl.value = prof.address;
    }
  });

  const updateCounters = () => {
    const cnt = faNumber(lines.length);
    const lc = overlay.querySelector('#reg-lines-count');
    const cc = overlay.querySelector('#reg-cart-count');
    if (lc) lc.textContent = cnt;
    if (cc) cc.textContent = cnt;
  };

  const filterDiscountPlans = () => {
    const plat = String(payMethodEl.value || '').trim();
    let activeIds = null;
    try {
      activeIds = new Set(accRepo.getActiveSharedDiscountPlansForOrder(plat, orderDate).map((p) => p.id));
    } catch {
      activeIds = new Set();
    }
    Array.from(discountPlanEl.options).forEach((opt) => {
      if (opt.value === 'cash') return;
      opt.hidden = !activeIds.has(opt.value);
    });
    if (discountPlanEl.selectedOptions?.[0]?.hidden) {
      discountPlanEl.value = 'cash';
    }
  };

  const updateSummary = () => {
    discUnitEl.textContent = discountTypeEl.value === 'percent' ? '%' : 'تومان';
    const t = calcRegisterTotals(lines, parseAmount(discountEl.value), discountTypeEl.value, parseAmount(paidEl.value));
    overlay.querySelector('#reg-sum-sub').textContent = formatToman(t.subtotal);
    overlay.querySelector('#reg-sum-disc').textContent = formatToman(t.discount);
    overlay.querySelector('#reg-sum-rem').textContent = formatToman(t.remaining);
    overlay.querySelector('#reg-foot-final').textContent = formatToman(t.finalAmount);

    if (t.discount > 0 && discountPlanEl.value !== 'cash') {
      const shareBp = Math.max(0, Math.min(10000, Math.trunc(Number(discountPlanEl.selectedOptions?.[0]?.dataset?.shareBp) || 0)));
      const b = computeSharedDiscountBreakdown({
        grossPrice: t.subtotal,
        discountAmount: t.discount,
        platformShareBp: shareBp,
      });
      discPrevEl.hidden = false;
      discPrevEl.textContent = `قیمت اصلی: ${formatToman(b.grossPrice)} · پرداخت مشتری: ${formatToman(b.customerPays)} · سهم پلتفرم (${faNumber(b.platformShareBp / 100)}٪): ${formatToman(b.platformShare)} · مبنای تسویه: ${formatToman(b.settlementBase)}`;
    } else {
      discPrevEl.hidden = true;
      discPrevEl.textContent = '';
    }
  };

  const applyThumbForLine = async (idx) => {
    const thumbEl = linesWrap.querySelector(`[data-prod-thumb="${idx}"]`);
    if (!thumbEl) return;
    const key = normProdKey(lines[idx]?.name);
    if (!key) {
      thumbEl.innerHTML = ICON_BAG_LG;
      return;
    }
    if (productCoverUrls.has(key)) {
      thumbEl.innerHTML = `<img src="${productCoverUrls.get(key)}" alt="${esc(lines[idx].name)}" />`;
      return;
    }
    const cover = productCoversByName.get(key);
    if (cover?.url && sessionStore.isAuthenticated()) {
      try {
        const objUrl = await fetchProductPhotoBlobUrl(ctx.store, cover.url);
        if (objUrl) {
          productCoverUrls.set(key, objUrl);
          if (linesWrap.querySelector(`[data-prod-thumb="${idx}"]`)) {
            linesWrap.querySelector(`[data-prod-thumb="${idx}"]`).innerHTML = `<img src="${objUrl}" alt="${esc(lines[idx].name)}" />`;
          }
          return;
        }
      } catch { /* fallback to icon */ }
    }
    thumbEl.innerHTML = ICON_BAG_LG;
  };

  if (sessionStore.isAuthenticated()) {
    fetchProductCovers(ctx.store).then((res) => {
      const covers = res?.covers || res || {};
      const nextMap = new Map();
      if (covers && typeof covers === 'object') {
        for (const [k, v] of Object.entries(covers)) {
          if (v?.productName) nextMap.set(normProdKey(v.productName), v);
          nextMap.set(normProdKey(k), v);
        }
      }
      productCoversByName = nextMap;
      lines.forEach((_, idx) => { applyThumbForLine(idx); });
    }).catch(() => {});
  }

  const renderReceipts = () => {
    revokePreviews();
    rcptThumbs.innerHTML = receiptFiles.map((file, idx) => {
      if (file.type?.startsWith('image/')) {
        const u = URL.createObjectURL(file);
        previewUrls.push(u);
        return `<div class="ro-rcpt-thumb"><img src="${u}" alt="${esc(file.name)}" /><button type="button" class="ro-rcpt-rm" data-rcpt-rm="${idx}" aria-label="حذف عکس">×</button></div>`;
      }
      return `<div class="ro-rcpt-thumb"><span>${esc(file.name)}</span><button type="button" class="ro-rcpt-rm" data-rcpt-rm="${idx}" aria-label="حذف فایل">×</button></div>`;
    }).join('');
    rcptThumbs.querySelectorAll('[data-rcpt-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.rcptRm);
        const removed = receiptFiles.splice(i, 1)[0];
        if (removed) failedReceipts = failedReceipts.filter((f) => f !== removed);
        if (!failedReceipts.length) rcptFailBar.hidden = true;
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
      const evt = inp.tagName === 'SELECT' ? 'change' : 'input';
      inp.addEventListener(evt, () => {
        const idx = Number(inp.dataset.idx);
        const f = inp.dataset.lnF;
        if (!lines[idx]) return;
        if (f === 'unitPrice') {
          lines[idx].unitPrice = parseAmount(inp.value);
          updateSummary();
        } else if (f === 'qty') {
          lines[idx].qty = Math.max(1, parseAmount(inp.value) || 1);
          updateSummary();
        } else {
          lines[idx][f] = inp.value;
          if (f === 'name') applyThumbForLine(idx);
        }
      });
    });
    linesWrap.querySelectorAll('[data-note-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.noteToggle);
        if (!lines[idx]) return;
        lines[idx].noteOpen = !lines[idx].noteOpen;
        const wrap = linesWrap.querySelector(`[data-note-wrap="${idx}"]`);
        if (wrap) wrap.hidden = !lines[idx].noteOpen;
        btn.classList.toggle('is-open', lines[idx].noteOpen);
      });
    });
    linesWrap.querySelectorAll('[data-qty-inc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qtyInc);
        if (!lines[idx]) return;
        lines[idx].qty = Math.min(999, (Number(lines[idx].qty) || 1) + 1);
        const inp = linesWrap.querySelector(`[data-ln-f="qty"][data-idx="${idx}"]`);
        if (inp) inp.value = toFaDigits(String(lines[idx].qty));
        updateSummary();
      });
    });
    linesWrap.querySelectorAll('[data-qty-dec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qtyDec);
        if (!lines[idx]) return;
        lines[idx].qty = Math.max(1, (Number(lines[idx].qty) || 1) - 1);
        const inp = linesWrap.querySelector(`[data-ln-f="qty"][data-idx="${idx}"]`);
        if (inp) inp.value = toFaDigits(String(lines[idx].qty));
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
          wireAllInputs();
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
      color: '',
      size: '',
      qty: 1,
      unitPrice: 0,
      supplier: '',
      note: '',
      noteOpen: false,
    });
    linesWrap.innerHTML = renderLinesHtml();
    bindLineInputs();
    wireAllInputs();
    updateCounters();
    updateSummary();
  });

  overlay.querySelector('#reg-pick-products').addEventListener('click', async () => {
    const mod = await import('./productPickerSheet.js');
    mod.openProductPickerSheet({
      store: ctx.store,
      onConfirm: (picked) => {
        const merged = mod.mergePickedProductsIntoLines(lines, picked);
        if (!merged.length) return;
        for (const ln of merged) {
          if (!String(ln.supplier || '').trim() && ln.name) {
            const hit = lookupCatalogSupplier(ln.name, catalogList, dirRes.directory, accData?.suppliers || []);
            if (hit?.name && hit.active !== false) ln.supplier = hit.name;
          }
        }
        lines.splice(0, lines.length, ...merged);
        linesWrap.innerHTML = renderLinesHtml();
        bindLineInputs();
        wireAllInputs();
        updateCounters();
        updateSummary();
        lines.forEach((_, idx) => { applyThumbForLine(idx); });
      },
    });
  });

  payMethodEl.addEventListener('change', () => {
    if (payMethodEl.value === 'deposit') holdEl.checked = true;
    filterDiscountPlans();
    updateSummary();
  });
  discountEl.addEventListener('input', updateSummary);
  discountTypeEl.addEventListener('change', () => {
    if (discountTypeEl.value === 'amount') discountEl.value = formatFaGrouping(discountEl.value);
    else discountEl.value = toFaDigits(String(Math.min(100, parseAmount(discountEl.value) || 0)));
    updateSummary();
  });
  discountPlanEl.addEventListener('change', updateSummary);
  paidEl.addEventListener('input', updateSummary);

  overlay.querySelector('#reg-close-btn').addEventListener('click', () => requestClose());

  const uploadReceiptsToServer = async (orderId, filesToUpload) => {
    const failed = [];
    for (const recFile of filesToUpload) {
      try {
        const dataBase64 = await fileToBase64(recFile);
        const upRes = await workflowApi.uploadAttachment({
          orderId,
          kind: 'payment_receipt',
          fileName: recFile.name,
          dataBase64,
          hideFromPacker: true,
        }, ctx.store);
        if (!upRes?.ok) failed.push(recFile);
      } catch {
        failed.push(recFile);
      }
    }
    return failed;
  };

  overlay.querySelector('#reg-retry-upload-btn').addEventListener('click', async () => {
    if (!savedOrderObj || !failedReceipts.length || isSubmitting) return;
    isSubmitting = true;
    const retryBtn = overlay.querySelector('#reg-retry-upload-btn');
    retryBtn.disabled = true;
    showBusy('در حال تلاش دوباره برای آپلود رسیدها...');
    try {
      failedReceipts = await uploadReceiptsToServer(savedOrderObj.id, failedReceipts);
      if (!failedReceipts.length) {
        rcptFailBar.hidden = true;
        submittedDone = true;
        showToast('رسیدها با موفقیت آپلود و سفارش کامل ثبت شد.', 'ok');
        doCloseImmediate();
        onSaved?.(savedOrderObj);
      } else {
        rcptFailTxt.textContent = `${faNumber(failedReceipts.length)} رسید هنوز آپلود نشد؛ دوباره تلاش کنید.`;
        showToast('برخی رسیدها هنوز آپلود نشدند.', 'warn');
      }
    } finally {
      hideBusy();
      isSubmitting = false;
      retryBtn.disabled = false;
    }
  });

  overlay.querySelector('#reg-order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting || submittedDone || !overlay.isConnected) return;

    // اگر سفارش قبلاً ثبت شده و فقط آپلود رسید مانده، فقط آپلود را تکرار کن
    if (savedOrderObj && failedReceipts.length) {
      overlay.querySelector('#reg-retry-upload-btn').click();
      return;
    }

    syncCustStateFromInputs();
    if (!customer.name || !customer.phone || !customer.city) {
      custSheetBd.hidden = false;
      showToast('نام، شماره تماس و شهر مشتری الزامی است.', 'warn');
      return;
    }
    const canonPhone = toCanonicalPhone(customer.phone);
    if (!canonPhone || canonPhone.length < 10) {
      custSheetBd.hidden = false;
      phoneEl.focus();
      showToast('شماره موبایل / تلفن مشتری معتبر نیست.', 'warn');
      return;
    }

    const rawPrices = Array.from(linesWrap.querySelectorAll('[data-ln-f="unitPrice"]')).map((el) => el.value);
    const lineCheck = validateRegisterLines(lines, rawPrices);
    if (!lineCheck.ok) {
      showToast(lineCheck.error, 'warn');
      const focusEl = linesWrap.querySelector(`[data-ln-f="${lineCheck.field}"][data-idx="${lineCheck.focusIdx}"]`);
      focusEl?.focus();
      return;
    }
    const validLines = lineCheck.validLines;

    const isNeg = (raw) => /^[-−]/.test(String(raw || '').trim());
    if (isNeg(discountEl.value) || isNeg(paidEl.value)) {
      showToast('مبلغ پرداختی یا تخفیف نمی‌تواند منفی باشد.', 'warn');
      return;
    }

    const totals = calcRegisterTotals(validLines, parseAmount(discountEl.value), discountTypeEl.value, parseAmount(paidEl.value));
    const paymentCheck = validateRegisterPayment(totals);
    if (!paymentCheck.ok) {
      showToast(paymentCheck.error, 'warn');
      paidEl.focus();
      return;
    }
    const hasZeroPriced = totals.finalAmount === 0 || validLines.some((l) => (Number(l.unitPrice) || 0) === 0);
    if (hasZeroPriced) {
      const okZero = await askConfirm({
        title: 'تأیید قیمت صفر',
        message: 'مبلغ کل یا قیمت یکی از محصولات صفر است. مطمئن هستید که می‌خواهید سفارش ثبت شود؟',
        confirmText: 'بله، ثبت شود',
        cancelText: 'بازگشت و اصلاح',
      });
      if (!okZero) return;
    }

    isSubmitting = true;
    const submitBtn = overlay.querySelector('#reg-submit-btn');
    submitBtn.disabled = true;

    const holdForDeposit = Boolean(holdEl.checked);
    const discPlanId = discountPlanEl.value !== 'cash' ? discountPlanEl.value : '';
    const discShareBp = discPlanId
      ? Math.max(0, Math.min(10000, Math.trunc(Number(discountPlanEl.selectedOptions?.[0]?.dataset?.shareBp) || 0)))
      : 0;
    const nowTs = Date.now();
    const actorName = String(user?.name || user?.email || ctx.store.getState().settings?.operatorName || 'فروشنده');
    const newId = savedOrderObj?.id || `ord_${nowTs}_${Math.random().toString(36).slice(2, 7)}`;
    const firstLn = validLines[0];

    // شماره سفارش هرگز روی گوشی با nextOrderCode() تولید نمی‌شود؛ سرور آن را یکتا تخصیص می‌دهد
    const orderObj = savedOrderObj || {
      id: newId,
      oc: 0,
      code: 0,
      pendingServerCode: true,
      date: orderDate,
      customerName: customer.name,
      phone: customer.phone,
      displayPhone: customer.phone,
      city: customer.city,
      postal_code: customer.postal,
      postalCode: customer.postal,
      address: customer.address,
      product: validLines.length === 1 ? firstLn.name.trim() : `${firstLn.name.trim()} و ${faNumber(validLines.length - 1)} قلم دیگر`,
      color: firstLn.color || '',
      size: firstLn.size || '',
      qty: validLines.reduce((s, l) => s + Math.max(1, Number(l.qty) || 1), 0),
      // amount = مبلغ ناخالص (قبل از تخفیف)؛ تخفیف جدا ثبت می‌شود تا حسابداری دوبار کم نکند
      grossPrice: totals.subtotal,
      amount: totals.subtotal,
      amountToman: totals.subtotal,
      discountAmount: totals.discount,
      discountMode: discPlanId ? 'plan' : 'cash',
      discountPlanId: discPlanId,
      platformDiscountShareBp: discShareBp,
      paidAmount: totals.paid,
      deposit: holdForDeposit ? totals.paid : 0,
      remaining: totals.remaining,
      paymentMethod: payMethodEl.value,
      seller: overlay.querySelector('#reg-seller').value.trim() || defaultSeller,
      sellerUserId: String(user?.uid || user?.id || ''),
      status: 'pending',
      packed: false,
      shipStatus: 'unshipped',
      holdForDeposit,
      notes: getNoteRaw().trim(),
      lines: validLines.map((ln, idx) => ({
        lineId: `${newId}_ln_${idx + 1}`,
        name: ln.name.trim(),
        color: String(ln.color || '').trim(),
        size: String(ln.size || '').trim(),
        qty: Math.max(1, Number(ln.qty) || 1),
        unitPrice: Math.max(0, Number(ln.unitPrice) || 0),
        supplier: String(ln.supplier || '').trim(),
        ...(() => {
          const hit = ln.supplier ? resolveSupplier(String(ln.supplier).trim(), dirRes.directory, accData?.suppliers || []) : null;
          return hit && hit.id && !hit.ambiguous ? { supplierId: String(hit.id) } : {};
        })(),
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
            actorRole: wfRole === 'guest' ? 'seller' : wfRole,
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

    showBusy('در حال ثبت سفارش...');
    try {
      // ۱) ذخیره سفارش (idempotent در صورت تلاش مجدد)
      if (!savedOrderObj) {
        ctx.store.update((s) => {
          if (!Array.isArray(s.orders)) s.orders = [];
          const autoTags = autoTagOrder(orderObj, s.orders);
          if (autoTags && typeof autoTags === 'object') Object.assign(orderObj, autoTags);
          s.orders.unshift(orderObj);
        }, `ثبت سفارش جدید برای ${customer.name}`);
        savedOrderObj = orderObj;
      }

      // ۲) ایجاد یا تکمیل رکورد مشتری (یکتا و بدون تکرار)
      if (!postSaveCustomerDone) {
        let custRec = null;
        ctx.store.update((s) => {
          const target = s.orders.find((x) => x.id === orderObj.id) || orderObj;
          custRec = ctx.store.ensureCustomerForOrder(target);
          if (custRec?.id) orderObj.customerId = custRec.id;
          if (custRec?.code >= 1001) orderObj.customerCode = custRec.code;
          if (target.customerConflict) orderObj.customerConflict = target.customerConflict;
        }, `تخصیص مشتری برای سفارش ${customer.name}`);
        if (canonPhone && custRec?.code >= 1001) {
          crmRepo.setCustomerCode(canonPhone, custRec.code);
        }
        postSaveCustomerDone = true;
      }

      // ۳) کد سفارش و متادیتای om
      if (!postSaveMetaDone) {
        ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
        if (linkOrder?.acc_code) {
          const reserved = ordersMetaRepo.reserveSpecificOrderCode(orderObj.id, linkOrder.acc_code);
          if (reserved) orderObj.code = reserved;
        }
        ordersMetaRepo.setOm(orderObj.id, {
          ws: holdForDeposit ? 'on_hold_deposit' : 'review',
          rt: '',
          dpo: holdForDeposit,
        });
        const noteText = getNoteRaw().trim();
        if (noteText) ordersMetaRepo.setNote(orderObj.id, { s: ordersMetaRepo.getNote(orderObj.id).s, t: noteText });
        ordersMetaRepo.recordEdit(orderObj.id, actorName, 'ثبت سفارش جدید');
        postSaveMetaDone = true;
      }

      // ۴ و ۵) همگام‌سازی orderFin و ثبت تراکنش نقدی (در ماه باز و بدون تکرار)
      const periodClosed = accRepo.isPeriodClosed(orderObj.date);
      if (!postSaveFinDone && !periodClosed) {
        syncOrderFinFromOrderLines({
          order: orderObj,
          accRepo,
          orderDate: orderObj.date,
          actor: actorName,
        });
        postSaveFinDone = true;
      }
      if (!postSaveCashDone && !periodClosed) {
        accRepo.rebuildCashTxnsForOrder(orderObj.id, {
          order: orderObj,
          omMap: { [orderObj.id]: ordersMetaRepo.getOm(orderObj.id) },
          actor: actorName,
        });
        postSaveCashDone = true;
      }

      // ۶) اگر کاربر وارد سرور است، ابتدا ثبت روی سرور تأیید شود، سپس linkOrder و رسیدها انجام شوند
      const isAuthed = sessionStore.isAuthenticated();
      const adapter = isAuthed ? getActiveAdapter() : null;
      if (isAuthed && adapter?.push) {
        try {
          const pushRes = await adapter.push();
          serverConfirmed = Boolean(pushRes?.ok);
          const srvCode = Number(pushRes?.assignedOrderCodes?.[newId]);
          if (Number.isInteger(srvCode) && srvCode > 0) {
            orderObj.code = srvCode;
            orderObj.oc = srvCode;
            delete orderObj.pendingServerCode;
            ordersMetaRepo.reserveSpecificOrderCode(orderObj.id, srvCode);
            ctx.store.update((s) => {
              const t = s.orders.find((x) => x.id === orderObj.id);
              if (t) {
                t.code = srvCode;
                t.oc = srvCode;
                delete t.pendingServerCode;
              }
            }, `دریافت شماره سفارش #${srvCode}`);
          }
        } catch {
          serverConfirmed = false;
        }
      }

      // ۷) تأیید linkOrder فقط پس از تأیید سرور
      if (serverConfirmed && linkOrder && !linkOrderApproved) {
        ctx.store.update((s) => {
          const lo = Array.isArray(s.linkOrders) ? s.linkOrders.find((x) => x.id === linkOrder.id) : null;
          if (lo) {
            lo.status = 'approved';
            lo.order_id = orderObj.id;
            lo.reviewed_by = actorName;
            lo.reviewed_at = Date.now();
            syncLinkOrderBack(s, orderObj);
          }
        }, `تأیید سفارش لینکی برای ${customer.name}`);
        linkOrderApproved = true;
        if (adapter?.push) {
          try { await adapter.push(); } catch { /* ignore follow-up sync failure */ }
        }
      }

      if (receiptFiles.length) {
        if (!serverConfirmed) {
          failedReceipts = [...receiptFiles];
          rcptFailBar.hidden = false;
          rcptFailTxt.textContent = isAuthed
            ? 'اتصال به سرور برقرار نشد؛ پس از اتصال روی «تلاش دوباره» بزنید.'
            : 'برای آپلود رسید روی سرور ابتدا وارد حساب شوید.';
          showToast('سفارش محلی ذخیره شد ولی آپلود رسید منتظر اتصال سرور است.', 'warn');
          return;
        }
        failedReceipts = await uploadReceiptsToServer(newId, receiptFiles);
        if (failedReceipts.length) {
          rcptFailBar.hidden = false;
          rcptFailTxt.textContent = `${faNumber(failedReceipts.length)} رسید آپلود نشد؛ صفحه باز ماند تا دوباره تلاش کنید.`;
          showToast('آپلود برخی رسیدها ناموفق بود؛ از دکمه «تلاش دوباره» استفاده کنید.', 'warn');
          return;
        }
      }

      submittedDone = true;
      allowHistoryPop = true;
      if (serverConfirmed) {
        const codeTag = Number(orderObj.code) > 0 ? ` #${formatCodeFa(orderObj.code)}` : '';
        showToast(
          holdForDeposit
            ? `سفارش${codeTag} روی سرور در وضعیت «منتظر تسویه» ثبت شد.`
            : `سفارش${codeTag} روی سرور ثبت شد و به انبار ارسال گردید.`,
          'ok'
        );
      } else {
        showToast('سفارش فقط به‌صورت محلی ذخیره شد؛ برای ارسال به انبار وارد حساب سرور شوید.', 'warn');
      }
      doCloseImmediate();
      onSaved?.(orderObj);
    } finally {
      hideBusy();
      isSubmitting = false;
      submitBtn.disabled = false;
    }
  });

  bindLineInputs();
  filterDiscountPlans();
  updateCounters();
  updateSummary();
}
