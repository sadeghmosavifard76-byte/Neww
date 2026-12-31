/**
 * پنجره بزرگ و جامع «پروفایل واحد مشتری» (بخش‌های ۲، ۳، ۵، ۶، ۷، ۸، ۹)
 *
 * ویژگی‌ها:
 * - دیالوگ عریض دسترسی‌پذیر (<dialog>) با بخش‌های تاشو (<details>) و حفظ وضعیت باز/بسته
 * - اولین بخش تاشو همیشه «سفارش‌ها و سابقه خرید» با ویرایش کامل مالی هر سفارش (پرداخت، مرجوعی، تعویض، کنسل، بیعانه، هزینه)
 * - بازرسم خودکار و فوری بلافاصله پس از هر تغییر
 */

import { esc, safeUrl, cleanText, uid, can } from '../core/security.js';
import {
  faNumber,
  formatCodeFa,
  formatPhoneFa,
  formatToman,
  parseAmount,
  toJalaliISO,
  displayJalali,
  toLatinDigits,
} from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  collectTasteAnalytics,
  splitTasteValues,
  parseBirthdayInput,
  addDaysToJalali,
  daysBetweenJalali,
  toCanonicalPhone,
  OM_PAYMENT_LABELS,
  TASTE_FIELDS,
} from '../core/crmEngine.js';
import { ORDER_STATUSES } from '../core/store.js';
import { renderTierBadgeButton, renderTierProgressBarHtml, calculateCustomerTier } from '../core/tiers.js';
import { calculateOrderPaymentStatus, renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import { accRepo, EXPENSE_CATEGORIES, Reminders } from '../core/accountingEngine.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { attachTomanFormatter, attachJalaliPickers } from '../ui/jalaliPicker.js';
import { showToast, showBusy, hideBusy, pushOverlayHistory, clearOverlayHistoryTag } from '../ui/feedback.js';
import { contactActionsHtml } from '../ui/contactActions.js';
import {
  QUICK_OUTCOMES,
  openOrderStatusMessage,
  openPromiseModal,
  handleQuickCallOutcome,
  renderOpenPromisesHtml,
} from '../ui/operatorCard.js';
import { completeCustomerPromise, snoozeCustomerPromise, DEFAULT_PROMISE_HOURS } from '../core/crmEngine.js';
import { deriveOrderLines, deriveDisplayLines, computeOrderShipmentCoverage, getLineBarcodeMap } from '../core/orderLines.js';

let activeProfileDialog = null;
let activeProfilePhone = '';
let activeProfileTarget = null;
let activeProfileHistoryOpen = false;
let profileHistoryPopped = false;
let timelineFilter = 'all';
let timelineLimit = 50;

function buildCustomerTimeline(p, state) {
  const items = [];
  const orderIds = new Set(p.orders.map((o) => String(o.id)));
  const orderCodes = new Set(p.orders.map((o) => String(o.stableCode || o.code || '')));

  for (const o of p.orders) {
    items.push({
      type: 'order',
      icon: '🧾',
      tone: o.om?.cancelled ? 'bad' : 'ok',
      date: o.date || '',
      time: '',
      actor: o.seller || 'فروشگاه',
      title: `سفارش #${formatCodeFa(o.stableCode)} · ${o.product}`,
      detail: `مبلغ: ${formatToman(o.amountToman)} · وضعیت: ${ORDER_STATUSES[o.status]?.label || o.status}`,
    });
    for (const h of Array.isArray(o.history) ? o.history : []) {
      items.push({
        type: 'edit',
        icon: '✏️',
        tone: 'info',
        date: h.date || toJalaliISO(new Date(h.at || Date.now())),
        time: h.at ? new Date(h.at).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) : '',
        actor: h.by || 'اپراتور',
        title: `ویرایش سفارش #${formatCodeFa(o.stableCode)} (${h.field})`,
        detail: `از «${h.from || '—'}» به «${h.to || '—'}»`,
      });
    }
    for (const ret of Array.isArray(o.returns) ? o.returns : []) {
      items.push({
        type: 'order',
        icon: '↩️',
        tone: 'warn',
        date: ret.date || o.date || '',
        time: '',
        actor: ret.by || 'اپراتور',
        title: `مرجوعی ${ret.partial ? 'جزئی' : 'کامل'} سفارش #${formatCodeFa(o.stableCode)}`,
        detail: `${ret.reason || '—'} · استرداد: ${formatToman(ret.refundAmount || 0)}${ret.note ? ` · ${ret.note}` : ''}`,
      });
    }
  }

  for (const c of p.calls || []) {
    items.push({
      type: 'call',
      icon: c.direction === 'inbound' ? '📲' : '📞',
      tone: c.missed ? 'bad' : 'ok',
      date: c.date || '',
      time: c.time || '',
      actor: c.operator || 'اپراتور',
      title: `تماس ${c.direction === 'inbound' ? 'ورودی' : 'خروجی'} · ${c.topic || 'تماس'}`,
      detail: `${c.result || '—'}${c.summary ? ` — ${c.summary}` : ''}`,
    });
  }
  for (const x of p.pbxCalls || []) {
    if ((p.calls || []).some((c) => c.id === x.id)) continue;
    items.push({
      type: 'call',
      icon: '☎️',
      tone: x.missed ? 'bad' : 'info',
      date: x.date || '',
      time: x.time || '',
      actor: x.extName || 'خط تلفن',
      title: `تماس PBX (${x.direction === 'inbound' ? 'ورودی' : 'خروجی'})`,
      detail: x.missed ? 'بی‌پاسخ' : `مدت: ${faNumber(x.durationSec || 0)} ثانیه`,
    });
  }

  for (const m of state.messages || []) {
    if (toCanonicalPhone(m.phone) !== p.phone) continue;
    items.push({
      type: 'message',
      icon: '💬',
      tone: 'gold',
      date: m.date || toJalaliISO(new Date(m.at || Date.now())),
      time: m.time || '',
      actor: m.by || 'سیستم پیام',
      title: `ارسال پیام (${m.channel || 'پیامک / واتساپ'})`,
      detail: String(m.body || m.text || m.preview || '').slice(0, 140),
    });
  }

  if (p.note) {
    items.push({
      type: 'note',
      icon: '📝',
      tone: 'muted',
      date: p.lastOrderDate || toJalaliISO(),
      time: '',
      actor: 'پروفایل',
      title: 'یادداشت اصلی پروفایل',
      detail: p.note,
    });
  }
  for (const n of p.expertNotes || []) {
    items.push({
      type: 'note',
      icon: '📝',
      tone: 'info',
      date: n.date || '',
      time: '',
      actor: 'کارشناس CRM',
      title: 'یادداشت کارشناس',
      detail: n.text || '',
    });
  }

  for (const lg of state.auditLog || []) {
    const txt = String(lg.action || '');
    const hit =
      (p.hasRealName && p.name && txt.includes(p.name)) ||
      txt.includes(p.displayPhone) ||
      Array.from(orderCodes).some((c) => c && txt.includes(`#${c}`)) ||
      Array.from(orderIds).some((id) => id && txt.includes(id));
    if (!hit) continue;
    const d = lg.at ? new Date(lg.at) : null;
    items.push({
      type: 'edit',
      icon: '🛡️',
      tone: 'muted',
      date: d && !Number.isNaN(d.getTime()) ? toJalaliISO(d) : '',
      time: d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) : '',
      actor: lg.actor || 'سیستم',
      title: 'رویداد لاگ سامانه',
      detail: txt,
    });
  }

  return items.sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
}

function classifyReminderGroup(remDate, today) {
  const diff = daysBetweenJalali(remDate, today);
  if (diff === null) return 'later';
  if (diff > 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff >= -7) return 'week';
  return 'later';
}

function callResultTone(res) {
  if (res === 'بی‌پاسخ' || res === 'عدم پاسخ') return 'bad';
  if (res === 'نیاز به پیگیری' || res === 'درخواست پیگیری مجدد') return 'warn';
  return 'ok';
}

export function refreshOpenCustomerProfile(ctx) {
  if (activeProfileDialog?.open && (activeProfileTarget || activeProfilePhone)) {
    renderProfileIntoDialog(activeProfileDialog, activeProfileTarget || activeProfilePhone, ctx);
  }
}

let _lastInvalidPhoneToastAt = 0;

function normalizeProfileTarget(targetOrPhone) {
  if (targetOrPhone && typeof targetOrPhone === 'object') {
    const customerId = String(targetOrPhone.customerId || targetOrPhone.id || '').trim();
    const phone = toCanonicalPhone(targetOrPhone.phone || '');
    return { customerId, phone };
  }
  const raw = String(targetOrPhone || '').trim();
  const phone = toCanonicalPhone(raw);
  if (phone) return { customerId: '', phone };
  if (raw) return { customerId: raw, phone: '' };
  return { customerId: '', phone: '' };
}

export function openCustomerProfileModal(ctx, targetOrPhone) {
  const target = normalizeProfileTarget(targetOrPhone);
  if (!target.customerId && !target.phone) {
    const now = Date.now();
    if (now - _lastInvalidPhoneToastAt > 1500) {
      _lastInvalidPhoneToastAt = now;
      showToast('شناسه یا شماره موبایل مشتری معتبر نیست.', 'warn');
    }
    return;
  }

  if (!activeProfileDialog) {
    activeProfileDialog = document.createElement('dialog');
    activeProfileDialog.className = 'app-dialog profile-dialog';
    activeProfileDialog.addEventListener('click', (e) => {
      if (e.target === activeProfileDialog) activeProfileDialog.close();
    });
    activeProfileDialog.addEventListener('close', () => {
      activeProfilePhone = '';
      activeProfileTarget = null;
      if (profileHistoryPopped) {
        profileHistoryPopped = false;
        activeProfileHistoryOpen = false;
        return;
      }
      if (activeProfileHistoryOpen) {
        activeProfileHistoryOpen = false;
        clearOverlayHistoryTag('customer-profile');
      }
    });
    window.addEventListener('popstate', () => {
      if (!activeProfileDialog?.open || !activeProfileHistoryOpen) return;
      profileHistoryPopped = true;
      activeProfileDialog.close();
    });
    document.body.appendChild(activeProfileDialog);
  }

  activeProfileTarget = target;
  activeProfilePhone = target.phone;
  if (!activeProfileDialog.open) {
    pushOverlayHistory('customer-profile', { force: true });
    activeProfileHistoryOpen = true;
  }
  renderProfileIntoDialog(activeProfileDialog, target, ctx);
  if (!activeProfileDialog.open) {
    activeProfileDialog.showModal();
  }
}

function renderProfileChooser(dialog, matches, phone, ctx) {
  const dispPhone = phone ? `0${phone.slice(2)}` : '';
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h3>انتخاب مشتری با شماره مشترک</h3>
        <div class="small muted ltr">${esc(dispPhone)}</div>
      </div>
      <button type="button" class="icon-btn" id="prof-close" aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body stack gap-sm">
      <p class="small muted">برای این شماره بیش از یک پروفایل ثبت شده است. لطفاً مشتری مورد نظر را انتخاب کنید:</p>
      <div class="stack gap-xs">
        ${matches
          .map(
            (m) => `
          <button type="button" class="btn btn-soft justify-between" data-pick-customer-id="${esc(m.customerId || m.id)}">
            <span>${esc(m.name || 'بدون نام')} ${m.code ? `· #${formatCodeFa(m.code)}` : ''}</span>
            <span class="small muted">${faNumber(m.orderCount || 0)} سفارش</span>
          </button>`
          )
          .join('')}
      </div>
    </div>`;
  dialog.querySelector('#prof-close')?.addEventListener('click', () => dialog.close());
  dialog.querySelectorAll('[data-pick-customer-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pickedId = btn.getAttribute('data-pick-customer-id') || '';
      const nextTarget = { customerId: pickedId, phone };
      activeProfileTarget = nextTarget;
      activeProfilePhone = phone;
      renderProfileIntoDialog(dialog, nextTarget, ctx);
    });
  });
}

function renderProfileIntoDialog(dialog, targetOrPhone, ctx) {
  const target = normalizeProfileTarget(targetOrPhone);
  const state = ctx.store.getState();
  const allProfiles = buildAllCustomerProfiles(state);
  let p = null;
  if (target.customerId) {
    p = allProfiles.find((x) => (x.customerId && x.customerId === target.customerId) || (x.id && x.id === target.customerId)) || null;
  }
  if (!p && target.phone) {
    const matches = allProfiles.filter((x) => x.phone === target.phone);
    if (matches.length > 1) {
      renderProfileChooser(dialog, matches, target.phone, ctx);
      return;
    }
    p = matches[0] || null;
  }
  if (!p) {
    dialog.close();
    return;
  }
  const canonPhone = p.phone || target.phone || '';
  const rerenderTarget = p.customerId ? { customerId: p.customerId, phone: canonPhone } : { customerId: '', phone: canonPhone };
  activeProfileTarget = rerenderTarget;
  activeProfilePhone = canonPhone;

  const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
  const canEditCustomer = can(role, 'customers.edit');
  const canCreateOrder = can(role, 'orders.create');
  const canDeleteOrder = can(role, 'o.listdel') || Boolean(role.isAdmin);
  const canEditOrderMeta = can(role, 'orders.edit') || can(role, 'acc.edit') || can(role, 'accounting.edit');
  const canCreateCall = can(role, 'crm.create');
  const canMessage = can(role, 'orders.message') || can(role, 'o.sms');

  const tasteStats = collectTasteAnalytics(allProfiles);
  const openMap = crmRepo.getDetailsOpenState();
  const today = toJalaliISO();
  const unshippedCnt = p.orders.filter((o) => o.unshipped).length;

  // هزینه‌های متفرقه حسابداری که به این مشتری وصل شده‌اند (فاز ۲.۵)
  const accCustExpenses = canonPhone && !p.sharedPhone
    ? (accRepo.getData().expenses || []).filter((e) => !e.deletedAt && toCanonicalPhone(e.customerPhone) === canonPhone)
    : [];
  const accCustCostsTotal = accCustExpenses.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
  const combinedCustomerCosts = p.totalCosts + accCustCostsTotal;
  const combinedNetProfit = p.netSales - combinedCustomerCosts;

  const allTimeline = buildCustomerTimeline(p, state);
  const filteredTimeline =
    timelineFilter === 'all' ? allTimeline : allTimeline.filter((it) => it.type === timelineFilter);
  const visibleTimeline = filteredTimeline.slice(0, timelineLimit);

  // گروه‌بندی یادآوری‌ها
  const remGroups = { overdue: [], today: [], week: [], later: [] };
  for (const r of p.reminders) {
    if (r.done) continue;
    remGroups[classifyReminderGroup(r.date, today)].push(r);
  }

  // یادآورهای اقساط/بیعانه و پیگیری‌های مالیِ متصل به این مشتری (گام ۱۰)
  const accSnap = accRepo.getData();
  const canPayInst = can(role, 'o.pay') || can(role, 'accounting.edit') || can(role, 'acc.edit');
  const dueBundle = Reminders.computeDue(today, {
    accData: accSnap,
    orders: state.orders || [],
    omMap: crmRepo.getData().om || {},
  });
  const myOrderIdSet = new Set(p.orders.map((o) => String(o.id)));
  const custAccReminders = [...dueBundle.overdue, ...dueBundle.today, ...dueBundle.upcoming]
    .filter((item) => (p.sharedPhone ? myOrderIdSet.has(String(item.orderId || '')) : (Boolean(canonPhone) && toCanonicalPhone(item.customerPhone) === canonPhone)))
    .map((item) => Reminders.sanitizeReminderForRole(item, role))
    .filter(Boolean);
  const custAccRemById = new Map(custAccReminders.map((r) => [r.id, r]));

  // ساخت خلاصه ۳ ردیفی سلیقه‌ها (بخش ۶)
  const saidLikes = [
    ...splitTasteValues(p.taste.favProduct),
    ...splitTasteValues(p.taste.style),
    ...splitTasteValues(p.taste.color),
    ...splitTasteValues(p.taste.criteria),
    ...splitTasteValues(p.taste.reason),
  ];
  const boughtChips = [
    ...p.topProducts.slice(0, 6).map(([n, c]) => `${n} ×${faNumber(c)}`),
    ...p.topColors.slice(0, 4).map(([n, c]) => `رنگ ${n} ×${faNumber(c)}`),
    ...p.topSizes.slice(0, 4).map(([n, c]) => `سایز ${faNumber(n)} ×${faNumber(c)}`),
  ];
  const excludeChips = splitTasteValues(p.taste.excludes, true);

  const tierInfo = p.tierInfo || calculateCustomerTier({ orderCount: p.orderCount, totalAmount: p.grossSales });
  const clubTone = tierInfo.tier === 'Gold' ? 'gold' : tierInfo.tier === 'Pro' ? 'info' : 'muted';
  const clubStatusLine =
    tierInfo.orderCount === 0
      ? 'هنوز خرید ثبت‌شده و غیرلغوشده ندارد.'
      : tierInfo.nextTier && tierInfo.nextTier.remaining > 0
        ? `${faNumber(tierInfo.nextTier.remaining)} امتیاز تا سطح ${tierInfo.nextTier.name}`
        : 'در بالاترین سطح باشگاه (Gold) قرار دارد 👑';

  const isVip = tierInfo.tier === 'Gold' || p.orderCount >= 3;
  const initial = (p.name || 'م').trim().charAt(0) || 'م';
  const lastOrder = p.orders?.[0] || null;
  const topSize = p.topSizes?.[0]?.[0] || '';
  const topColor = p.topColors?.[0]?.[0] || p.taste?.color || '';
  const favProduct = p.taste?.favProduct || p.topProducts?.[0]?.[0] || '';
  const seenCallIds = new Set();
  const combinedCalls = [];
  for (const c of p.calls || []) {
    const cid = c?.id || `m_${c?.date || ''}_${c?.time || ''}_${c?.topic || ''}`;
    if (!seenCallIds.has(cid)) { seenCallIds.add(cid); combinedCalls.push({ date: c?.date || '', time: c?.time || '', result: c?.result || '', missed: Boolean(c?.missed) }); }
  }
  for (const c of p.pbxCalls || []) {
    const cid = c?.id || `p_${c?.date || ''}_${c?.time || ''}`;
    if (!seenCallIds.has(cid)) { seenCallIds.add(cid); combinedCalls.push({ date: c?.date || '', time: c?.time || '', result: c?.result || (c?.answered ? 'پاسخ داده شد' : 'بی‌پاسخ'), missed: Boolean(c?.missed || c?.answered === false) }); }
  }
  combinedCalls.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  const callSum = {
    total: combinedCalls.length,
    answered: combinedCalls.filter((c) => c.result === 'پاسخ داده شد' || c.result === 'سفارش ثبت شد' || (!c.missed && c.result && !/بی‌پاسخ|عدم پاسخ|ناموفق/.test(c.result))).length,
    missed: combinedCalls.filter((c) => c.missed || /بی‌پاسخ|عدم پاسخ/.test(c.result)).length,
    last: combinedCalls[0] || null,
  };

  dialog.innerHTML = `
    <div class="dialog-header prof-header-clean">
      <div class="prof-header-top-row">
        <div class="row-head-flex prof-header-ident">
          <div class="avatar-badge ${isVip ? 'vip' : ''}">
            ${esc(initial)}
          </div>
          <div class="stack prof-ident-copy">
            <div class="toolbar gap-xs">
              <h2>${esc(p.name)}</h2>
              <span class="prof-header-pill">#${formatCodeFa(p.code)}</span>
              ${renderTierBadgeButton(tierInfo, { compact: true, showPoints: true, customerName: p.name })}
            </div>
            <div class="toolbar prof-header-meta">
              <span class="prof-meta-chip ltr">${formatPhoneFa(p.displayPhone)}</span>
              ${p.city ? `<span class="prof-meta-chip">📍 ${esc(p.city)}</span>` : ''}
              ${p.instagram ? `<span class="prof-meta-chip ltr prof-ig-handle">@${esc(p.instagram)}</span>` : ''}
            </div>
          </div>
        </div>
        <button type="button" class="icon-btn prof-close-corner" id="prof-close-x" aria-label="بستن پروفایل">✕</button>
      </div>
      ${(() => {
        const extraMoreItems = [];
        return `
      <div class="prof-header-actions prof-actions-two-plus">
        ${contactActionsHtml({ phone: p.displayPhone, name: p.name, canMessage, address: p.address || '' })}
        ${canMessage ? '<button type="button" class="btn btn-gold prof-primary-act" id="prof-msg-btn">💬 پیام با قالب</button>' : ''}
        ${canCreateOrder ? '<button type="button" class="btn btn-gold prof-primary-act" id="prof-new-order">＋ سفارش جدید</button>' : ''}
        ${
          extraMoreItems.length
            ? `<details class="prof-more-menu" id="prof-more-menu">
                <summary class="btn prof-more-btn" aria-label="عملیات بیشتر">⋯ بیشتر</summary>
                <div class="prof-more-popover">
                  ${extraMoreItems.join('')}
                </div>
              </details>`
            : ''
        }
      </div>`;
      })()}
    </div>

    <div class="dialog-body">
      ${p.rawRecordCount > 1 ? `<div class="toolbar"><span class="pill pill-bad">⚠️ ${faNumber(p.rawRecordCount)} رکورد مشتری با این شماره ثبت شده؛ نیاز به بررسی</span></div>` : ''}
      ${
        p.tags.length
          ? `<div class="toolbar">
              ${p.tags.map((t) => `<span class="pill pill-${esc(t.tone)}">${esc(t.label)}</span>`).join('')}
              ${p.totalRemaining > 0 ? `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(p.totalRemaining)}</span>` : ''}
            </div>`
          : p.totalRemaining > 0
            ? `<div class="toolbar"><span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(p.totalRemaining)}</span></div>`
            : ''
      }

      <!-- 1.5. خلاصه ۳ کارتی در یک ردیف فشرده -->
      <section class="card prof-glance-card">
        <div class="prof-glance-row">
          <div class="prof-glance-cell">
            <span class="small muted">🛍️ آخرین خرید</span>
            <strong>${lastOrder ? esc(lastOrder.product) : 'بدون خرید'}</strong>
            <span class="small muted">${lastOrder ? displayJalali(lastOrder.date) : 'سرنخ CRM'}</span>
          </div>
          <div class="prof-glance-cell">
            <span class="small muted">🎨 سلیقه</span>
            <strong>${esc([topColor, topSize ? `سایز ${faNumber(topSize)}` : ''].filter(Boolean).join(' · ') || favProduct || 'ثبت‌نشده')}</strong>
            <span class="small muted">${favProduct ? esc(favProduct) : 'قابل تکمیل'}</span>
          </div>
          <div class="prof-glance-cell">
            <span class="small muted">📞 خلاصه تماس‌ها</span>
            <strong>${faNumber(callSum.total)} تماس${callSum.total ? ` (${faNumber(callSum.answered)} پاسخ)` : ''}</strong>
            <span class="small muted">${callSum.last ? `${displayJalali(callSum.last.date)}${callSum.last.result ? ` · ${esc(callSum.last.result)}` : ''}` : unshippedCnt ? `${faNumber(unshippedCnt)} ارسال‌نشده` : 'تماسی ثبت نشده'}</span>
          </div>
        </div>
      </section>

      <!-- 1.6. میز اپراتور و وعده‌های باز مشتری -->
      <section class="card op-profile-strip stack ${p.overduePromises?.length ? 'is-overdue-card' : ''}" id="prof-operator-strip">
        <div class="toolbar justify-between gap-xs">
          <strong class="small">🎧 میز اپراتور · وعده‌ها و نتیجه تماس</strong>
          <div class="toolbar gap-xs">
            ${canMessage ? '<button type="button" class="btn btn-xs" id="prof-order-status-btn">📦 ارسال وضعیت سفارش</button>' : ''}
            ${canCreateCall ? '<button type="button" class="btn btn-xs btn-gold" id="prof-add-promise-btn">🤝 ثبت وعده</button>' : ''}
          </div>
        </div>
        ${
          p.openPromises?.length
            ? renderOpenPromisesHtml(p.openPromises, { canManage: canCreateCall })
            : '<p class="small muted">وعده‌ی پیگیری باز ثبت نشده است.</p>'
        }
        ${
          canCreateCall
            ? `<div class="op-quick-outcomes" role="group" aria-label="ثبت سریع نتیجه تماس">
                <span class="small muted">ثبت نتیجه:</span>
                ${QUICK_OUTCOMES.map(
                  (o) => `<button type="button" class="btn btn-xs op-outcome-btn ${esc(o.cls)}" data-prof-outcome="${esc(o.key)}">${esc(o.label)}</button>`
                ).join('')}
              </div>`
            : ''
        }
      </section>

      <!-- 2. پنج کارت KPI مالی -->
      <section class="kpi-grid">
        <div class="kpi-card hero-kpi">
          <span class="kpi-label">فروش خالص</span>
          <strong class="kpi-value">${formatToman(p.netSales)}</strong>
          <span class="kpi-sub">${faNumber(p.orderCount)} سفارش غیرکنسل${p.cancelCount ? ` · ${faNumber(p.cancelCount)} کنسلی` : ''}</span>
        </div>
        <div class="kpi-card info">
          <span class="kpi-label">خرید ناخالص</span>
          <strong class="kpi-value">${formatToman(p.grossSales)}</strong>
          <span class="kpi-sub">میانگین: ${formatToman(p.orderCount ? Math.round(p.grossSales / p.orderCount) : 0)}</span>
        </div>
        <div class="kpi-card warn">
          <span class="kpi-label">مرجوعی / تعویض</span>
          <strong class="kpi-value">${formatToman(p.totalReturns)}</strong>
          <span class="kpi-sub">${faNumber(p.returnCount)} مرجوعی · ${faNumber(p.exchangeCount)} تعویض</span>
        </div>
        <div class="kpi-card bad">
          <span class="kpi-label">هزینه‌های ما برای مشتری</span>
          <strong class="kpi-value">${formatToman(combinedCustomerCosts)}</strong>
          <span class="kpi-sub">سفارش: ${formatToman(p.orderCostsTotal)} · دستی/حسابداری: ${formatToman(p.manualCostsTotal + accCustCostsTotal)}</span>
        </div>
        <div class="kpi-card ${combinedNetProfit >= 0 ? 'ok' : 'bad'}">
          <span class="kpi-label">سود خالص از این مشتری</span>
          <strong class="kpi-value">${formatToman(combinedNetProfit)}</strong>
        </div>
      </section>

      ${
        p.totalDeposit > 0 || p.totalRemaining > 0
          ? `<section class="card pay-summary-banner ${p.totalRemaining > 0 ? 'pay-summary-warn' : 'pay-summary-ok'}">
              <div class="toolbar justify-between">
                <strong>💳 وضعیت بیعانه و مانده حساب مشتری</strong>
                <span class="pill pill-${esc(p.paymentTotals?.settlementTone || (p.totalRemaining > 0 ? 'warn' : 'ok'))}">${esc(p.paymentTotals?.settlementLabel || (p.totalRemaining > 0 ? 'دارای مانده بیعانه' : 'تسویه‌شده'))}</span>
              </div>
              <div class="pay-summary-grid">
                <div class="pay-summary-cell">
                  <span class="small muted">جمع بیعانه / پرداختی</span>
                  <strong>${formatToman(p.totalDeposit > 0 ? p.totalDeposit : p.totalPaid)}</strong>
                </div>
                <div class="pay-summary-cell">
                  <span class="small muted">مانده قابل دریافت</span>
                  <strong class="${p.totalRemaining > 0 ? 'text-bad' : 'text-ok'}">${formatToman(p.totalRemaining)}</strong>
                </div>
                <div class="pay-summary-cell">
                  <span class="small muted">سفارش‌های مانده‌دار</span>
                  <strong>${faNumber(p.openBalanceOrdersCount || 0)} سفارش</strong>
                </div>
              </div>
            </section>`
          : ''
      }

      <!-- 3. جعبه باشگاه مشتریان (بدون تکرار نشان سطح) -->
      <section class="card club-box club-${esc(clubTone)} stack">
        <div class="toolbar justify-between">
          <div class="stack">
            <strong>🏅 باشگاه مشتریان · ${tierInfo.tier === 'none' ? 'بدون سطح' : `سطح ${esc(tierInfo.label || tierInfo.tier)}`} (${faNumber(tierInfo.points)} امتیاز)</strong>
            <div class="small muted">${esc(clubStatusLine)}</div>
          </div>
          ${canMessage ? '<button type="button" class="btn btn-sm btn-gold" id="prof-club-msg">ارسال پیام امتیاز</button>' : ''}
        </div>
        ${renderTierProgressBarHtml(tierInfo)}
      </section>

      <!-- 4. یادداشت هوشمند خودکار (حداکثر ۳ خط با دکمه بیشتر/کمتر) -->
      <section class="card smart-note-box">
        <div class="toolbar justify-between">
          <strong>💡 تحلیل هوشمند</strong>
          <button type="button" class="btn btn-sm" id="prof-smart-toggle" aria-expanded="false">بیشتر</button>
        </div>
        <p class="small mt-1 smart-note-text is-clamped" id="prof-smart-text">${esc(p.smartNote)}</p>
      </section>

      <!-- 5. منابع اطلاعات + تولد کامل و سن -->
      <section class="toolbar justify-between card">
        <div class="toolbar">
          <span class="small fw-bold">منابع اطلاعات:</span>
          ${
            p.sources.length
              ? p.sources.map((s) => `<span class="pill pill-muted">${esc(s)}</span>`).join('')
              : '<span class="small muted">ثبت دستی</span>'
          }
        </div>
        <div class="small">
          🎂 تولد: <strong>${esc(p.birthday.full || p.birthday.mmdd || 'ثبت‌نشده')}</strong>
          ${p.age ? ` (سن: ${faNumber(p.age)} سال)` : ''}
          ${p.daysToBirthday !== null ? ` · ${p.daysToBirthday === 0 ? 'امروز!' : `${faNumber(p.daysToBirthday)} روز دیگر`}` : ''}
        </div>
      </section>

      <!-- 10 (اولین بخش تاشو همیشه). سفارش‌ها و سابقه خرید -->
      <details class="prof-section" data-sec="orders" ${openMap.orders !== false ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🧾 سفارش‌ها و سابقه خرید (${faNumber(p.orders.length)})</span>
          <span class="toolbar gap-xs">
            ${p.totalRemaining > 0 ? `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(p.totalRemaining)}</span>` : ''}
            ${(() => {
              const partCnt = p.orders.filter((ord) => !ord.om?.cancelled && ord.status !== 'cancelled' && computeOrderShipmentCoverage(ord).status === 'partial').length;
              return partCnt > 0 ? `<span class="pill pill-gold">${faNumber(partCnt)} ارسال جزئی</span>` : '';
            })()}
            ${unshippedCnt > 0 ? `<span class="pill pill-warn">${faNumber(unshippedCnt)} ارسال‌نشده</span>` : ''}
          </span>
        </summary>
        <div class="prof-section-body stack">
          ${
            p.orders.length
              ? p.orders
                  .map((o) => {
                    const st = ORDER_STATUSES[o.status] || { label: o.status, tone: 'muted' };
                    const accSnap = accRepo.getData();
                    const pay =
                      o.payment ||
                      calculateOrderPaymentStatus(o, o.om, accSnap.orderFin?.[o.id] || null, {
                        platformConfigs: accSnap.platformConfigs || null,
                        settings: accSnap.settings || null,
                      });
                    const ordLines = deriveDisplayLines(o, accSnap.orderFin?.[o.id] || null);
                    const cov = computeOrderShipmentCoverage(o);
                    const bcMap = getLineBarcodeMap(o);
                    const linesHtml =
                      ordLines.length > 1
                        ? `<div class="stack gap-xs small prof-ord-lines">
                            ${ordLines
                              .map((ln) => {
                                const prc = bcMap.get(ln.lineId);
                                const lnCs = [ln.color || '', ln.size ? `سایز ${faNumber(ln.size)}` : ''].filter(Boolean).join(' / ');
                                return `<div class="toolbar justify-between gap-xs">
                                  <span>${esc(ln.name)}${lnCs ? ` <span class="muted">(${esc(lnCs)})</span>` : ''} × ${faNumber(ln.qty)}</span>
                                  ${
                                    prc?.barcode
                                      ? `<span class="pill pill-ok">ارسال‌شده · <bdi dir="ltr" class="mono">${esc(prc.barcode)}</bdi></span>`
                                      : ln.displayOnly
                                        ? '<span class="muted small">—</span>'
                                        : '<span class="pill pill-warn">ارسال‌نشده</span>'
                                  }
                                </div>`;
                              })
                              .join('')}
                          </div>`
                        : '';
                    return `
                  <article class="order-card ${pay.hasRemaining ? 'order-card-rem' : ''}">
                    <div class="order-card-top">
                      <div>
                        <strong>سفارش #${formatCodeFa(o.stableCode)} · ${esc(o.product)}</strong>
                        <div class="small muted">
                          ${displayJalali(o.date)}${ordLines.length > 1 ? ` · ${faNumber(ordLines.length)} محصول` : ` · ${esc(ordLines[0]?.color || o.color || '—')} / سایز ${esc(ordLines[0]?.size || o.size || '—')}`} · پرداخت: ${esc(OM_PAYMENT_LABELS[o.om.payment] || 'ثبت‌نشده')}
                        </div>
                      </div>
                      <div class="toolbar gap-xs">
                        <span class="pill pill-${esc(o.om.cancelled ? 'bad' : cov.status === 'partial' ? 'gold' : st.tone)}">${esc(o.om.cancelled ? 'کنسل‌شده' : cov.status === 'partial' ? cov.label : st.label)}</span>
                        <span class="pill pill-${esc(pay.tone)}">${pay.status === 'platform_pending' ? '🏦 ' : ''}${esc(pay.label)}</span>
                      </div>
                    </div>
                    ${linesHtml}
                    <div class="pay-inline-grid small">
                      <span>مبلغ کل: <strong>${formatToman(pay.gross)}</strong></span>
                      <span>${pay.isPlatform ? 'پرداخت پلتفرمی:' : 'بیعانه / پرداختی:'} <strong>${formatToman(pay.deposit > 0 && !pay.isPlatform ? pay.deposit : pay.paid)}</strong></span>
                      <span>مانده مشتری: <strong class="${pay.hasRemaining ? 'text-bad' : 'text-ok'}">${formatToman(pay.remaining)}</strong></span>
                      <span>${pay.isPlatform ? `طلب از ${esc(pay.platformLabel)}:` : 'هزینه سفارش:'} <strong>${formatToman(pay.isPlatform ? pay.platformReceivable : o.om.orderCost)}</strong></span>
                    </div>
                    ${
                      pay.hasRemaining || pay.status === 'platform_pending' || o.returned
                        ? `<div class="toolbar gap-xs small">
                            ${renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: false })}
                            ${o.returned ? `<span class="pill pill-warn">برگشتی: ${formatToman(o.returned)}</span>` : ''}
                          </div>`
                        : ''
                    }
                    ${o.exchangeSummary ? `<div class="small pill pill-gold">${esc(o.exchangeSummary)}</div>` : ''}
                    <div class="order-actions">
                      ${canEditOrderMeta ? `<button type="button" class="btn btn-sm btn-primary" data-prof-edit-om="${esc(o.id)}">✏️ ویرایش مالی / مرجوعی / تعویض</button>` : ''}
                      <button type="button" class="btn btn-sm" data-prof-open-ord="${esc(o.id)}">📦 جزئیات کامل و بارکد</button>
                      ${canDeleteOrder ? `<button type="button" class="btn btn-sm btn-danger" data-prof-del-ord="${esc(o.id)}">🗄️ حذف/بایگانی سفارش</button>` : ''}
                    </div>
                  </article>`;
                  })
                  .join('')
              : '<p class="muted small">هنوز سفارشی برای این شماره ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 6. سلیقه‌ها -->
      <details class="prof-section" data-sec="taste" ${openMap.taste ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🎨 سلیقه‌ها و ذائقه خرید</span>
          <span class="pill ${p.hasTaste ? 'pill-ok' : 'pill-muted'}">${p.hasTaste ? 'ثبت‌شده' : 'خالی'}</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="taste-summary-box stack">
            <div class="small">
              <strong>❤️ علاقه‌هایی که مشتری گفته:</strong>
              ${saidLikes.length ? saidLikes.map((x) => `<span class="pill pill-info">${esc(x)}</span>`).join(' ') : '<span class="muted">ثبت نشده</span>'}
            </div>
            <div class="small">
              <strong>🛒 چیزهایی که خریده:</strong>
              ${boughtChips.length ? boughtChips.map((x) => `<span class="pill pill-ok">${esc(x)}</span>`).join(' ') : '<span class="muted">خریدی ثبت نشده</span>'}
            </div>
            <div class="small">
              <strong>🚫 حذفی‌ها (چیزهایی که نمی‌خواهد):</strong>
              ${excludeChips.length ? excludeChips.map((x) => `<span class="pill pill-bad">${esc(x)}</span>`).join(' ') : '<span class="muted">موردی ثبت نشده</span>'}
            </div>
          </div>

          ${
            canEditCustomer
              ? `<form id="prof-taste-form" class="stack">
            <div class="form-grid-2">
              ${TASTE_FIELDS.map(
                (f) => `
                <div class="field">
                  <label for="pt-${esc(f.key)}">${esc(f.label)}</label>
                  <input class="input" id="pt-${esc(f.key)}" list="ptl-${esc(f.key)}" placeholder="${esc(f.placeholder)}" value="${esc(p.taste[f.key] || '')}" />
                  <datalist id="ptl-${esc(f.key)}">
                    ${(tasteStats.byField[f.key]?.top25 || []).map((v) => `<option value="${esc(v)}"></option>`).join('')}
                  </datalist>
                </div>`
              ).join('')}
            </div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره سلیقه‌ها</button>
            </div>
          </form>`
              : '<p class="small muted">دسترسی ویرایش سلیقه‌ها برای نقش شما فعال نیست.</p>'
          }
        </div>
      </details>

      <!-- 7. اطلاعات پایه و تولد -->
      <details class="prof-section" data-sec="info" ${openMap.info ? 'open' : ''}>
        <summary class="prof-summary">
          <span>👤 اطلاعات پایه، اینستاگرام و تولد</span>
        </summary>
        <div class="prof-section-body">
          ${
            canEditCustomer
              ? `<form id="prof-info-form" class="stack">
            <div class="form-grid-2">
              <div class="field"><label for="pi-name">نام مشتری (اولویت بالا)</label><input class="input" id="pi-name" value="${esc(p.hasRealName ? p.name : '')}" /></div>
              <div class="field"><label for="pi-city">شهر</label><input class="input" id="pi-city" value="${esc(p.city)}" /></div>
              <div class="field"><label for="pi-ig">آیدی اینستاگرام (بدون @)</label><input class="input ltr" id="pi-ig" value="${esc(p.instagram)}" /></div>
              <div class="field">
                <label for="pi-bday">تولد (ماه/روز یا سال/ماه/روز)</label>
                <input class="input ltr" id="pi-bday" placeholder="مثلاً 09/14 یا 1374/09/14" value="${esc(p.birthday.full || p.birthday.mmdd)}" />
              </div>
              <div class="field"><label for="pi-next">تاریخ تماس بعدی</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="pi-next" value="${esc(p.nextCall)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="pi-next" aria-label="تقویم">📅</button>
                </div>
              </div>
              <div class="field"><label for="pi-fb">پیشنهاد و انتقاد مشتری</label><input class="input" id="pi-fb" value="${esc(p.feedback)}" /></div>
            </div>
            <div class="field"><label for="pi-note">یادداشت اصلی پروفایل</label><textarea class="textarea" id="pi-note">${esc(p.note)}</textarea></div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره اطلاعات</button>
            </div>
          </form>`
              : `<div class="stack small">
                  <div><strong>نام:</strong> ${esc(p.name)} · <strong>شهر:</strong> ${esc(p.city || '—')}</div>
                  ${p.note ? `<div><strong>یادداشت:</strong> ${esc(p.note)}</div>` : ''}
                  ${p.feedback ? `<div><strong>پیشنهاد/انتقاد:</strong> ${esc(p.feedback)}</div>` : ''}
                </div>`
          }
        </div>
      </details>

      <!-- 8. یادآوری تماس و سررسید اقساط -->
      <details class="prof-section" data-sec="reminders" ${openMap.reminders || custAccReminders.length ? 'open' : ''}>
        <summary class="prof-summary">
          <span>⏰ یادآوری تماس و اقساط (${faNumber(p.openReminders.length + custAccReminders.length)} باز)</span>
        </summary>
        <div class="prof-section-body stack">
          ${
            custAccReminders.length
              ? `<div class="stack gap-xs">
                  <strong class="small">💳 سررسید اقساط و پیگیری‌های بیعانه (${faNumber(custAccReminders.length)})</strong>
                  ${custAccReminders
                    .map((r) => {
                      const fups = Array.isArray(r.followUps) ? r.followUps : [];
                      const lastFup = fups[fups.length - 1];
                      const tone = r.bucket === 'overdue' ? 'bad' : r.bucket === 'today' ? 'warn' : 'info';
                      const diffDays = Math.abs(Number(r.daysUntilDue || 0));
                      const fupDate = lastFup ? (lastFup.date || toJalaliISO(new Date(lastFup.at || Date.now()))) : '';
                      return `
                        <div class="rem-due-card is-${esc(tone)} stack gap-xs">
                          <div class="toolbar justify-between">
                            <div class="min-w-0">
                              <strong>${esc(r.title)}</strong>
                              <div class="small muted">
                                سررسید: ${displayJalali(r.dueAt)}
                                ${r.orderCode ? ` · سفارش #${formatCodeFa(r.orderCode)}` : ''}
                                ${Number(r.remaining) > 0 ? ` · مانده: <strong>${formatToman(r.remaining)}</strong>` : Number(r.amount) > 0 ? ` · مبلغ: <strong>${formatToman(r.amount)}</strong>` : ''}
                              </div>
                            </div>
                            <span class="pill pill-${esc(tone)}">${r.bucket === 'overdue' ? `${faNumber(diffDays)} روز تاخیر` : r.bucket === 'today' ? 'امروز' : 'آینده'}</span>
                          </div>
                          ${lastFup ? `<div class="small muted">📝 آخرین پیگیری (${displayJalali(fupDate)} · ${esc(lastFup.by)}): ${esc(lastFup.note)}</div>` : ''}
                          <div class="toolbar gap-xs">
                            ${
                              r.type === 'installment' && canPayInst
                                ? `<button type="button" class="btn btn-xs btn-primary" data-prof-accrem-pay="${esc(r.id)}">💳 دریافت قسط</button>`
                                : canCreateCall
                                  ? `<button type="button" class="btn btn-xs btn-primary" data-prof-accrem-done="${esc(r.id)}">✓ انجام شد</button>`
                                  : ''
                            }
                            ${canMessage ? `<button type="button" class="btn btn-xs btn-gold" data-prof-accrem-msg="${esc(r.id)}">💬 پیام</button>` : ''}
                            ${canCreateCall ? `<button type="button" class="btn btn-xs" data-prof-accrem-fup="${esc(r.id)}">📝 پیگیری</button>` : ''}
                            ${canCreateCall ? `<button type="button" class="btn btn-xs" data-prof-accrem-snooze="${esc(r.id)}">⏳ تعویق</button>` : ''}
                            ${canCreateCall ? `<button type="button" class="btn btn-xs btn-gold" data-prof-accrem-delegate="${esc(r.id)}">👥 واگذار به همکار</button>` : ''}
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
              : ''
          }
          ${
            canCreateCall
              ? `<div class="toolbar">
            <span class="small muted">انتخاب سریع:</span>
            <button type="button" class="btn btn-sm" data-rem-quick="1">فردا</button>
            <button type="button" class="btn btn-sm" data-rem-quick="3">۳ روز</button>
            <button type="button" class="btn btn-sm" data-rem-quick="7">هفته</button>
            <button type="button" class="btn btn-sm" data-rem-quick="14">۲ هفته</button>
            <button type="button" class="btn btn-sm" data-rem-quick="30">ماه</button>
          </div>
          <form id="prof-rem-form" class="toolbar">
            <input class="input ltr w-date" id="pr-date" value="${esc(addDaysToJalali(today, 1))}" required / data-jalali-date>
            <button type="button" class="btn btn-sm" data-jalali-trigger="pr-date" aria-label="تقویم">📅</button>
            <input class="input flex-1" id="pr-text" placeholder="موضوع یادآوری تماس..." required />
            <button type="submit" class="btn btn-primary btn-sm">＋ ثبت یادآوری</button>
          </form>`
              : ''
          }

          ${renderReminderGroupHtml('🔴 عقب‌افتاده', remGroups.overdue, 'bad', canCreateCall)}
          ${renderReminderGroupHtml('🟡 امروز', remGroups.today, 'warn', canCreateCall)}
          ${renderReminderGroupHtml('🔵 ۷ روز آینده', remGroups.week, 'info', canCreateCall)}
          ${renderReminderGroupHtml('⚪ بعدتر', remGroups.later, 'muted', canCreateCall)}
          ${p.openReminders.length === 0 && custAccReminders.length === 0 ? '<p class="muted small">یادآوری بازی برای این مشتری ثبت نشده است.</p>' : ''}
        </div>
      </details>

      <!-- 9. تماس‌ها (۱۲ تماس آخر) -->
      <details class="prof-section" data-sec="calls" ${openMap.calls ? 'open' : ''}>
        <summary class="prof-summary">
          <span>📞 تماس‌ها (${faNumber(callSum.total)})</span>
          <span class="small muted">پاسخ: ${faNumber(callSum.answered)} · بی‌پاسخ: ${faNumber(callSum.missed)}</span>
        </summary>
        <div class="prof-section-body stack">
          ${
            canCreateCall
              ? `<div class="toolbar justify-end">
            <button type="button" class="btn btn-primary btn-sm" id="prof-add-call">＋ ثبت تماس جدید</button>
          </div>`
              : ''
          }
          ${
            p.calls.length
              ? p.calls
                  .slice(0, 12)
                  .map(
                    (c) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${c.direction === 'inbound' ? '📲 ورودی' : '📞 خروجی'} · ${esc(c.topic)}</strong>
                      <div class="small muted">${displayJalali(c.date)} ${esc(c.time || '')} · اپراتور: ${esc(c.operator || '—')}</div>
                    </div>
                    <span class="pill pill-${esc(callResultTone(c.result))}">${esc(c.result || '—')}</span>
                  </div>
                  <div class="small">${esc(c.summary || 'بدون توضیح')}</div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تماسی برای این مشتری ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 11. هزینه‌هایی که برای این مشتری کرده‌ایم (فاز ۲.۵) -->
      <details class="prof-section" data-sec="expenses" ${openMap.expenses ? 'open' : ''}>
        <summary class="prof-summary">
          <span>💸 هزینه‌هایی که برای این مشتری کرده‌ایم (${faNumber(p.manualExpenses.length + accCustExpenses.length)})</span>
          <span class="pill pill-muted">${formatToman(p.manualCostsTotal + accCustCostsTotal)}</span>
        </summary>
        <div class="prof-section-body stack">
          ${
            canEditCustomer
              ? `<form id="prof-exp-form" class="toolbar">
            <input class="input flex-1" id="pe-title" placeholder="شرح هزینه (مثلاً ارسال هدیه، پیک اختصاصی...)" required />
            <input class="input ltr w-date" id="pe-date" value="${esc(today)}" / data-jalali-date>
            <input class="input ltr w-date" id="pe-amt" data-toman-input placeholder="مبلغ (تومان)" required />
            <button type="submit" class="btn btn-primary btn-sm">＋ افزودن</button>
          </form>`
              : ''
          }
          ${
            p.manualExpenses.length || accCustExpenses.length
              ? [
                  ...p.manualExpenses.map(
                    (ex) => `
                <div class="toolbar justify-between item-check-row">
                  <span><strong>${esc(ex.title)}</strong> <span class="small muted">(${displayJalali(ex.date)}) · پروفایل</span></span>
                  <span class="toolbar">
                    <strong>${formatToman(ex.amount)}</strong>
                    ${canEditCustomer ? `<button type="button" class="btn btn-sm btn-danger" data-del-cxexp="${esc(ex.id)}">حذف</button>` : ''}
                  </span>
                </div>`
                  ),
                  ...accCustExpenses.map((ex) => {
                    const cat = EXPENSE_CATEGORIES.find((c) => c.key === ex.type);
                    return `
                <div class="toolbar justify-between item-check-row">
                  <span><strong>${esc(ex.title || ex.note)}</strong> <span class="small muted">(${displayJalali(ex.date)}) · حسابداری (${esc(cat?.label || ex.type)})</span></span>
                  <strong>${formatToman(ex.amount)}</strong>
                </div>`;
                  }),
                ].join('')
              : '<p class="muted small">هزینه‌ای برای این مشتری ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 11.5. تایم‌لاین یکپارچه فعالیت‌های مشتری (فاز ۳.۲) -->
      <details class="prof-section" data-sec="timeline" ${openMap.timeline ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🕒 سابقه فعالیت مشتری (Timeline · ${faNumber(allTimeline.length)} رویداد)</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="chip-bar">
            ${[
              { k: 'all', l: 'همه' },
              { k: 'order', l: '🧾 سفارش‌ها' },
              { k: 'call', l: '📞 تماس‌ها' },
              { k: 'message', l: '💬 پیام‌ها' },
              { k: 'note', l: '📝 یادداشت‌ها' },
              { k: 'edit', l: '✏️ ویرایش و لاگ' },
            ]
              .map(
                (f) => `<button type="button" class="chip ${timelineFilter === f.k ? 'active' : ''}" data-tl-flt="${esc(f.k)}">${esc(f.l)}</button>`
              )
              .join('')}
          </div>
          ${
            visibleTimeline.length
              ? `<div class="timeline-list">
                  ${visibleTimeline
                    .map(
                      (it) => `
                    <div class="timeline-item">
                      <div class="toolbar justify-between small">
                        <strong>${esc(it.icon)} ${esc(it.title)}</strong>
                        <span class="pill pill-${esc(it.tone)}">${displayJalali(it.date)} ${esc(it.time || '')}</span>
                      </div>
                      <div class="small">${esc(it.detail)}</div>
                      <div class="small muted">توسط: ${esc(it.actor || 'سیستم')}</div>
                    </div>`
                    )
                    .join('')}
                </div>
                ${
                  filteredTimeline.length > visibleTimeline.length
                    ? `<div class="toolbar justify-center mt-2">
                         <button type="button" class="btn btn-sm" id="prof-tl-more">بیشتر (${faNumber(filteredTimeline.length - visibleTimeline.length)} رویداد دیگر)</button>
                       </div>`
                    : ''
                }`
              : '<p class="small muted">رویدادی در این فیلتر ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 12. تاریخچه خط تلفن (PBX) تا ۲۵ تماس -->
      <details class="prof-section" data-sec="pbx" ${openMap.pbx ? 'open' : ''}>
        <summary class="prof-summary">
          <span>☎️ تاریخچه تماس با خط تلفن (PBX) (${faNumber(p.pbxCalls.length)})</span>
        </summary>
        <div class="prof-section-body stack">
          ${
            p.pbxCalls.length
              ? p.pbxCalls
                  .map(
                    (x) => `
                <div class="toolbar justify-between item-check-row small">
                  <span>
                    ${x.direction === 'inbound' ? '📥 ورودی' : '📤 خروجی'} · ${displayJalali(x.date)} ${esc(x.time || '')}
                    ${x.extName ? `· ${esc(x.extName)}` : ''}
                  </span>
                  <span class="pill ${x.missed ? 'pill-bad' : 'pill-ok'}">
                    ${x.missed ? 'بی‌پاسخ' : `${faNumber(x.durationSec || 0)} ثانیه`}
                  </span>
                  ${x.via === 'telefonchy' ? `<span class="pill">تلفنچی</span><button type="button" class="btn btn-sm" data-tf-call="${esc(x.id)}">🎧 جزئیات و صدا</button>` : ''}
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تماس خط تلفنی برای این شماره ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 13. دکمه‌های پایین پروفایل -->
      <div class="toolbar justify-between mt-2">
        <div class="toolbar">
          ${
            canEditCustomer && !p.isBuyer
              ? '<button type="button" class="btn btn-sm btn-danger" id="prof-soft-del">🗑️ حذف مخاطب غیرخریدار</button>'
              : p.isBuyer
                ? '<span class="small muted">مشتریان دارای سفارش حذف نمی‌شوند (حفاظت داده).</span>'
                : ''
          }
        </div>
        <button type="button" class="btn" id="prof-close-btn">بستن پروفایل</button>
      </div>
    </div>
  `;

  // ذخیره خودکار وضعیت باز/بسته هر details
  dialog.querySelectorAll('details[data-sec]').forEach((det) => {
    det.addEventListener('toggle', () => {
      crmRepo.setDetailOpenState(det.dataset.sec, det.open);
    });
  });

  attachJalaliPickers(dialog);
  attachTomanFormatter(dialog);

  dialog.querySelector('#prof-close-x')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('#prof-close-btn')?.addEventListener('click', () => dialog.close());

  dialog.querySelector('#prof-msg-btn')?.addEventListener('click', () => {
    ctx.actions.openMessageCenter({ phone: p.displayPhone, name: p.name });
  });
  dialog.querySelector('#prof-order-status-btn')?.addEventListener('click', () => {
    openOrderStatusMessage(ctx, p);
  });
  dialog.querySelector('#prof-add-promise-btn')?.addEventListener('click', () => {
    openPromiseModal(ctx, {
      phone: p.displayPhone,
      name: p.name,
      onSaved: () => renderProfileIntoDialog(dialog, rerenderTarget, ctx),
    });
  });
  dialog.querySelectorAll('[data-prof-outcome]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleQuickCallOutcome(ctx, {
        phone: p.displayPhone,
        name: p.name,
        outcome: btn.dataset.profOutcome,
        topic: 'پیگیری سفارش و ارسال',
        onDone: () => renderProfileIntoDialog(dialog, rerenderTarget, ctx),
      });
    });
  });
  dialog.querySelectorAll('[data-prm-complete]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const actor = state.settings.operatorName || 'اپراتور';
      if (completeCustomerPromise(btn.dataset.prmComplete, { byUser: actor })) {
        showToast('وعده انجام‌شده ثبت شد.', 'ok');
        renderProfileIntoDialog(dialog, rerenderTarget, ctx);
      }
    });
  });
  dialog.querySelectorAll('[data-prm-snooze]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (snoozeCustomerPromise(btn.dataset.prmSnooze, DEFAULT_PROMISE_HOURS)) {
        showToast('موعد وعده ۲۴ ساعت به تعویق افتاد.', 'info');
        renderProfileIntoDialog(dialog, rerenderTarget, ctx);
      }
    });
  });

  const smartToggle = dialog.querySelector('#prof-smart-toggle');
  const smartText = dialog.querySelector('#prof-smart-text');
  smartToggle?.addEventListener('click', () => {
    if (!smartText) return;
    const expanded = !smartText.classList.toggle('is-clamped');
    smartToggle.textContent = expanded ? 'کمتر' : 'بیشتر';
    smartToggle.setAttribute('aria-expanded', String(expanded));
  });

  dialog.querySelector('#prof-copy-phone')?.addEventListener('click', async () => {
    const ok = await copyToClipboard(p.displayPhone);
    showToast(ok ? `شماره ${p.displayPhone} کپی شد.` : 'کپی شماره انجام نشد.', ok ? 'ok' : 'warn');
    const more = dialog.querySelector('#prof-more-menu');
    if (more) more.open = false;
  });

  dialog.querySelector('#prof-new-order')?.addEventListener('click', () => {
    dialog.close();
    ctx.actions.openOrderForm?.(null, {
      prefill: {
        phone: p.displayPhone,
        customerCode: String(p.code || ''),
        customerName: p.hasRealName ? p.name : '',
        city: p.city || '',
        address: p.address || '',
        postal_code: p.postal_code || '',
        color: topColor || '',
        size: topSize || '',
      },
    });
  });

  // ارسال پیام امتیاز و جایگاه باشگاه
  dialog.querySelector('#prof-club-msg')?.addEventListener('click', () => {
    ctx.actions.openMessageCenter({
      phone: p.displayPhone,
      name: p.name,
      templateId: 'tpl_club',
      extraContext: {
        tier: p.tier === 'none' ? 'بدون سطح' : p.tier,
        points: faNumber(p.points),
        nextGap:
          p.nextTier && p.nextTier.remaining > 0
            ? `${faNumber(p.nextTier.remaining)} امتیاز تا سطح ${p.nextTier.name}`
            : 'شما در بالاترین سطح (Gold) هستید 👑',
        code: p.code,
      },
    });
  });

  // ذخیره اطلاعات پایه و تولد
  dialog.querySelector('#prof-info-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = cleanText(dialog.querySelector('#pi-name').value, 80);
    const city = cleanText(dialog.querySelector('#pi-city').value, 50);
    const instagram = cleanText(dialog.querySelector('#pi-ig').value, 50).replace(/^@+/, '');
    const bRaw = cleanText(dialog.querySelector('#pi-bday').value, 20);
    const nextCall = cleanText(dialog.querySelector('#pi-next').value, 20);
    const feedback = cleanText(dialog.querySelector('#pi-fb').value, 300);
    const note = cleanText(dialog.querySelector('#pi-note').value, 500);
    const bp = parseBirthdayInput(bRaw);

    if (p.sharedPhone && !p.customerId) {
      showToast('این شماره بین چند مشتری مشترک است و شناسه یکتا ندارد؛ ذخیره انجام نشد.', 'warn');
      return;
    }

    if (p.customerId && typeof ctx.store?.update === 'function') {
      ctx.store.update((s) => {
        const list = Array.isArray(s.customers) ? s.customers : [];
        const rec = list.find((c) => c && String(c.id || '').trim() === p.customerId);
        if (!rec) return;
        if (name) rec.name = name;
        rec.city = city;
        rec.instagram = instagram;
        rec.note = note;
        if (bp.mmdd) rec.birthday = bp.full || bp.mmdd;
        else if (!bRaw) rec.birthday = '';
        rec.updatedAt = Date.now();
      }, `ویرایش اطلاعات مشتری ${name || p.name}`);
    }

    if (canonPhone && !p.sharedPhone) {
      crmRepo.mutate((d) => {
        const curCx = d.cx[canonPhone] || { expenses: [], del: false };
        d.cx[canonPhone] = { ...curCx, name, city, instagram, note, del: false };
        if (bp.mmdd) d.crm[canonPhone] = { mmdd: bp.mmdd, full: bp.full };
        else if (!bRaw) delete d.crm[canonPhone];

        const curCd = d.cd[canonPhone] || { sourceMask: 1, taste: {}, notes: [] };
        curCd.nextCall = nextCall;
        curCd.feedback = feedback;
        if (bp.mmdd) curCd.sourceMask = (curCd.sourceMask || 0) | 2;
        d.cd[canonPhone] = curCd;
      });
    }

    showToast('اطلاعات مشتری و تولد ذخیره شد.', 'ok');
    renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  });

  // ذخیره سلیقه‌ها
  dialog.querySelector('#prof-taste-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nextTaste = {};
    for (const f of TASTE_FIELDS) {
      nextTaste[f.key] = cleanText(dialog.querySelector(`#pt-${f.key}`)?.value, 160);
    }
    crmRepo.mutate((d) => {
      const curCd = d.cd[canonPhone] || { sourceMask: 8, taste: {}, notes: [] };
      curCd.taste = nextTaste;
      d.cd[canonPhone] = curCd;
    });
    showToast('سلیقه‌های مشتری ذخیره شد.', 'ok');
    renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  });

  // دکمه‌های سریع تاریخ یادآوری
  dialog.querySelectorAll('[data-tf-call]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const m = await import('./telefonchyCallModal.js');
      m.openTelefonchyCallModal(btn.getAttribute('data-tf-call'));
    });
  });

  dialog.querySelectorAll('[data-rem-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.dataset.remQuick);
      const dateInput = dialog.querySelector('#pr-date');
      if (dateInput) dateInput.value = addDaysToJalali(today, days);
      dialog.querySelector('#pr-text')?.focus();
    });
  });

  // ثبت یادآوری جدید
  let remSubmitting = false;
  dialog.querySelector('#prof-rem-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (remSubmitting) return;
    const date = cleanText(dialog.querySelector('#pr-date').value, 20) || today;
    const text = cleanText(dialog.querySelector('#pr-text').value, 200);
    if (!text) {
      showToast('موضوع یادآوری تماس الزامی است.', 'bad');
      return;
    }
    remSubmitting = true;
    crmRepo.mutate((d) => {
      d.rem.unshift({ id: uid('rem'), phone: canonPhone, date, text, done: false });
    });
    showToast('یادآوری تماس ثبت شد.', 'ok');
    renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  });

  // انجام شدن یادآوری
  dialog.querySelectorAll('[data-rem-done]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.remDone;
      crmRepo.mutate((d) => {
        const item = d.rem.find((r) => r.id === id);
        if (item) item.done = true;
      });
      showToast('یادآوری انجام‌شده ثبت شد.', 'ok');
      renderProfileIntoDialog(dialog, rerenderTarget, ctx);
    });
  });

  // اکشن‌های یادآور اقساط و پیگیری بیعانه در پروفایل مشتری
  const refreshProf = () => renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  const actorName = state.settings.operatorName || 'کاربر';
  dialog.querySelectorAll('[data-prof-accrem-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremPay);
      if (!rem) return;
      const freshAcc = accRepo.getData();
      const ord = (state.orders || []).find((o) => o.id === rem.orderId);
      const fin = freshAcc.orderFin?.[rem.orderId];
      const inst = (fin?.installments || []).find((it) => it.id === rem.installmentId);
      if (!ord || !inst) {
        showToast('اطلاعات سفارش یا قسط یافت نشد.', 'warn');
        return;
      }
      import('./remindersModal.js')
        .then((m) =>
          m.openInstallmentPaymentModal({
            order: ord,
            orderFin: fin,
            installment: inst,
            accData: freshAcc,
            actor: actorName,
            onPaid: refreshProf,
          })
        )
        .catch(() => showToast('خطا در باز کردن فرم دریافت قسط.', 'bad'));
    });
  });

  dialog.querySelectorAll('[data-prof-accrem-done]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremDone);
      if (!rem) return;
      accRepo.completeReminder(rem, {
        actor: actorName,
        note: 'ثبت انجام از پروفایل مشتری',
      });
      showToast('یادآور انجام‌شده ثبت شد.', 'ok');
      refreshProf();
    });
  });

  dialog.querySelectorAll('[data-prof-accrem-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremMsg);
      if (!rem) return;
      import('./remindersModal.js')
        .then((m) => m.openReminderMessageModal({ rem }))
        .catch(() => showToast('خطا در باز کردن پنجره پیام.', 'bad'));
    });
  });

  dialog.querySelectorAll('[data-prof-accrem-fup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremFup);
      if (!rem) return;
      import('./remindersModal.js')
        .then((m) => m.openReminderFollowUpModal({ rem, actor: actorName, store: ctx.store, onSaved: refreshProf }))
        .catch(() => showToast('خطا در باز کردن ثبت پیگیری.', 'bad'));
    });
  });

  dialog.querySelectorAll('[data-prof-accrem-snooze]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremSnooze);
      if (!rem) return;
      import('./remindersModal.js')
        .then((m) => m.openReminderSnoozeModal({ rem, actor: actorName, onSnoozed: refreshProf }))
        .catch(() => showToast('خطا در باز کردن تعویق یادآور.', 'bad'));
    });
  });

  dialog.querySelectorAll('[data-prof-accrem-delegate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rem = custAccRemById.get(btn.dataset.profAccremDelegate);
      if (!rem) return;
      const isInst = rem.type === 'installment' && rem.orderId && rem.installmentId;
      import('./delegationModal.js')
        .then((m) =>
          m.openDelegateModal({
            store: ctx.store,
            refType: isInst ? 'order_installment' : 'reminder',
            refId: isInst ? `${rem.orderId}:${rem.installmentId}` : (rem.persistedId || rem.id),
            orderId: rem.orderId || '',
            installmentId: rem.installmentId || '',
            reminderId: rem.persistedId || rem.id,
            title: rem.title || `پیگیری ${p.name}`,
            subtitle: `مشتری: ${p.name}`,
            dueDate: rem.dueAt || '',
            defaultActions: isInst
              ? ['view_contact', 'record_followup', 'record_payment_receipt']
              : ['view_contact', 'record_followup'],
            onDelegated: refreshProf,
          })
        )
        .catch(() => showToast('خطا در باز کردن پنجره واگذاری.', 'bad'));
    });
  });

  // ثبت تماس از داخل پروفایل
  dialog.querySelector('#prof-add-call')?.addEventListener('click', () => {
    ctx.actions.openCallForm({ phone: p.displayPhone, name: p.name });
  });

  // افزودن هزینه دستی مشتری
  let expSubmitting = false;
  dialog.querySelector('#prof-exp-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (expSubmitting) return;
    const title = cleanText(dialog.querySelector('#pe-title').value, 100);
    const date = cleanText(dialog.querySelector('#pe-date').value, 20) || today;
    const rawAmt = String(dialog.querySelector('#pe-amt').value || '').trim();
    const isNeg = /^[-−]/.test(toLatinDigits(rawAmt));
    const amount = parseAmount(rawAmt);
    if (!title || isNeg || amount <= 0) {
      showToast('شرح هزینه و مبلغ معتبر (بزرگ‌تر از صفر) وارد کنید.', 'bad');
      return;
    }
    expSubmitting = true;
    crmRepo.mutate((d) => {
      const curCx = d.cx[canonPhone] || { name: p.hasRealName ? p.name : '', city: p.city, expenses: [], del: false };
      curCx.expenses = Array.isArray(curCx.expenses) ? curCx.expenses : [];
      curCx.expenses.unshift({ id: uid('cxe'), title, date, amount });
      d.cx[canonPhone] = curCx;
    });
    showToast('هزینه دستی ثبت شد.', 'ok');
    renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  });

  dialog.querySelectorAll('[data-del-cxexp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delCxexp;
      crmRepo.mutate((d) => {
        const curCx = d.cx[canonPhone];
        if (curCx && Array.isArray(curCx.expenses)) {
          curCx.expenses = curCx.expenses.filter((x) => x.id !== id);
        }
      });
      renderProfileIntoDialog(dialog, rerenderTarget, ctx);
    });
  });

  // ویرایش متای مالی هر سفارش (بخش ۳)
  dialog.querySelectorAll('[data-prof-edit-om]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = p.orders.find((o) => o.id === btn.dataset.profEditOm);
      if (ord) openOrderMetaEditor(ord, () => renderProfileIntoDialog(dialog, rerenderTarget, ctx));
    });
  });

  dialog.querySelectorAll('[data-prof-open-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.actions.openOrderDetail(btn.dataset.profOpenOrd);
    });
  });

  dialog.querySelectorAll('[data-prof-del-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.profDelOrd;
      showBusy('در حال بایگانی سفارش…', btn);
      try {
        ctx.store.update((s) => {
          const target = s.orders.find((o) => o.id === id);
          if (target) target.archived = true;
        }, 'انتقال سفارش به بایگانی از پروفایل مشتری');
        showToast('سفارش به بایگانی منتقل شد.', 'ok');
        renderProfileIntoDialog(dialog, rerenderTarget, ctx);
      } finally {
        hideBusy(btn);
      }
    });
  });

  // فیلتر و صفحه‌بندی تایم‌لاین مشتری
  dialog.querySelectorAll('[data-tl-flt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      timelineFilter = btn.dataset.tlFlt;
      timelineLimit = 50;
      renderProfileIntoDialog(dialog, rerenderTarget, ctx);
    });
  });
  dialog.querySelector('#prof-tl-more')?.addEventListener('click', () => {
    timelineLimit += 50;
    renderProfileIntoDialog(dialog, rerenderTarget, ctx);
  });

  // حذف نرم مخاطب غیرخریدار
  dialog.querySelector('#prof-soft-del')?.addEventListener('click', (ev) => {
    if (p.orderCount > 0) return;
    const delBtn = ev.currentTarget;
    showBusy('در حال حذف مخاطب…', delBtn);
    try {
      crmRepo.mutate((d) => {
        const curCx = d.cx[canonPhone] || {};
        d.cx[canonPhone] = { ...curCx, del: true };
      });
      showToast('مخاطب با حذف نرم از فهرست خارج شد.', 'ok');
      dialog.close();
    } finally {
      hideBusy(delBtn);
    }
  });
}

function renderReminderGroupHtml(title, list, tone, canManage = true) {
  if (!list.length) return '';
  return `
    <div class="stack">
      <strong class="small">${esc(title)} (${faNumber(list.length)})</strong>
      ${list
        .map(
          (r) => `
        <div class="toolbar justify-between item-check-row">
          <span class="small">
            <span class="pill pill-${esc(tone)}">${displayJalali(r.date)}</span>
            ${esc(r.text)}
          </span>
          ${canManage ? `<button type="button" class="btn btn-sm btn-primary" data-rem-done="${esc(r.id)}">✓ انجام شد</button>` : ''}
        </div>`
        )
        .join('')}
    </div>
  `;
}

function openOrderMetaEditor(order, onSaved) {
  const om = order.om || {};
  const dlg = document.createElement('dialog');
  dlg.className = 'app-dialog';
  dlg.innerHTML = `
    <div class="dialog-header">
      <h2>✏️ ویرایش مالی سفارش #${formatCodeFa(order.stableCode)}</h2>
      <button type="button" class="icon-btn" data-om-close aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body">
      <form id="om-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="om-pay">روش پرداخت</label>
            <select class="select" id="om-pay">
              ${Object.entries(OM_PAYMENT_LABELS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${om.payment === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="om-type">نوع وضعیت</label>
            <select class="select" id="om-type">
              <option value="none" ${om.type === 'none' ? 'selected' : ''}>عادی (ندارد)</option>
              <option value="return" ${om.type === 'return' ? 'selected' : ''}>مرجوعی</option>
              <option value="exchange" ${om.type === 'exchange' ? 'selected' : ''}>تعویض</option>
            </select>
          </div>
          <div class="field">
            <label for="om-ret">مبلغ برگشتی (تومان؛ خالی = کل سفارش در مرجوعی)</label>
            <input class="input ltr" id="om-ret" data-toman-input value="${esc(om.returnAmount || '')}" />
          </div>
          <div class="field">
            <label for="om-cost">هزینه‌ی این سفارش برای ما (تومان)</label>
            <input class="input ltr" id="om-cost" data-toman-input value="${esc(om.orderCost || 0)}" />
          </div>
          <div class="field">
            <label for="om-oldp">کالای قبلی (در تعویض)</label>
            <input class="input" id="om-oldp" value="${esc(om.oldProduct || order.product)}" />
          </div>
          <div class="field">
            <label for="om-newp">کالای جدید (در تعویض)</label>
            <input class="input" id="om-newp" value="${esc(om.newProduct || '')}" />
          </div>
          <div class="field">
            <label for="om-newpr">قیمت کالای جدید (تومان)</label>
            <input class="input ltr" id="om-newpr" data-toman-input value="${esc(om.newPrice || '')}" />
          </div>
        </div>
        <div class="toolbar">
          <label class="small"><input type="checkbox" id="om-cancel" ${om.cancelled ? 'checked' : ''} /> کنسل‌شده (در فروش و امتیاز حساب نشود)</label>
          <label class="small"><input type="checkbox" id="om-dep" ${om.depositOnly ? 'checked' : ''} /> فقط بیعانه (در امتیاز باشگاه حساب نشود)</label>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" data-om-close>انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره تغییرات سفارش</button>
        </div>
      </form>
    </div>
  `;

  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  document.body.appendChild(dlg);
  attachTomanFormatter(dlg);

  dlg.querySelectorAll('[data-om-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  let omSubmitting = false;
  dlg.querySelector('#om-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (omSubmitting) return;
    const rawRet = String(dlg.querySelector('#om-ret').value || '').trim();
    const rawCost = String(dlg.querySelector('#om-cost').value || '').trim();
    const rawNewPr = String(dlg.querySelector('#om-newpr').value || '').trim();
    if ([rawRet, rawCost, rawNewPr].some((v) => /^[-−]/.test(toLatinDigits(v)))) {
      showToast('مبالغ مالی سفارش نمی‌توانند منفی باشند.', 'bad');
      return;
    }
    omSubmitting = true;
    crmRepo.mutate((d) => {
      d.om[order.id] = {
        payment: dlg.querySelector('#om-pay').value,
        type: dlg.querySelector('#om-type').value,
        returnAmount: parseAmount(rawRet),
        orderCost: parseAmount(rawCost),
        oldProduct: cleanText(dlg.querySelector('#om-oldp').value, 90),
        newProduct: cleanText(dlg.querySelector('#om-newp').value, 90),
        newPrice: parseAmount(rawNewPr),
        cancelled: dlg.querySelector('#om-cancel').checked,
        depositOnly: dlg.querySelector('#om-dep').checked,
      };
    });
    showToast('اطلاعات مالی سفارش ذخیره شد.', 'ok');
    dlg.close();
    if (typeof onSaved === 'function') onSaved();
  });

  dlg.showModal();
}
