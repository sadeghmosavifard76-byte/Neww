/**
 * کارت مشترک اپراتور («مشتری و تماس» + «پروفایل مشتری»)
 *
 * نمایش اطلاعات ضروری در یک نگاه:
 * - شماره تماس + کپی سریع، برچسب دلیل تماس، برچسب منبع (مثلاً ورودی از تلفنچی)
 * - آخرین سفارش و وضعیت ارسال، مانده، سطح باشگاه، سلیقه، تولد، آخرین تماس، وعده‌های باز
 * - دکمه‌های یکپارچه: تماس · واتساپ · پیامک · ارسال وضعیت سفارش · ثبت نتیجه (پاسخ داد / جواب نداد / بعداً / ناموفق) · ثبت وعده · پروفایل
 */

import { esc, cleanText, uid, sessionStore, resolveUserDisplayName } from '../core/security.js';
import {
  faNumber,
  formatCodeFa,
  formatToman,
  displayJalali,
  toJalaliISO,
} from '../core/jalali.js';
import {
  crmRepo,
  toCanonicalPhone,
  formatDisplayPhone,
  formatCallPhoneDisplay,
  isMaskedPhoneValue,
  addDaysToJalali,
  daysBetweenJalali,
  DEFAULT_PROMISE_HOURS,
  PROMISE_TYPES,
  PROMISE_CHANNELS,
  isPromiseOverdue,
  isPromiseDueToday,
  addCustomerPromise,
  completeCustomerPromise,
  snoozeCustomerPromise,
  markQueueCustomerHandled,
} from '../core/crmEngine.js';
import { ORDER_STATUSES } from '../core/store.js';
import { resolveCallTargetInfo } from '../core/callTarget.js';
import { renderTierBadgeButton } from '../core/tiers.js';
import { computeOrderShipmentCoverage, deriveOrderParcels } from '../core/orderLines.js';
import { openDialog, showToast } from './feedback.js';
import { contactActionsHtml } from './contactActions.js';
import {
  renderDetailsSummaryHtml,
  renderReasonBlockHtml,
  bindReasonToggleEvents,
} from './listCards.js';

export const QUICK_OUTCOMES = Object.freeze([
  { key: 'answered', label: '✓ پاسخ داد', result: 'پاسخ داده شد', missed: false, followUpDone: true, cls: 'is-ok' },
  { key: 'no_answer', label: '📵 جواب نداد', result: 'بی‌پاسخ', missed: true, followUpDone: false, cls: 'is-bad' },
  { key: 'later', label: '⏳ بعداً', result: 'نیاز به پیگیری', missed: false, followUpDone: false, cls: 'is-warn' },
  { key: 'failed', label: '✕ ناموفق', result: 'ناموفق / انصراف', missed: false, followUpDone: true, cls: 'is-muted' },
]);

const VIA_BADGE_MAP = Object.freeze({
  telefonchy: { label: '📞 ورودی از تلفنچی', cls: 'via-badge via-telefonchy' },
  support_chat: { label: '💬 چت پشتیبانی', cls: 'via-badge via-support' },
  orders: { label: '🛍️ سفارش', cls: 'via-badge via-orders' },
  crm: { label: '🗂️ CRM', cls: 'via-badge via-crm' },
});

function formatShipStatusLabel(order) {
  if (!order) return 'ثبت‌نشده';
  if (order.om?.cancelled || order.status === 'cancelled') return 'کنسل‌شده';
  const cov = computeOrderShipmentCoverage(order);
  const parcels = deriveOrderParcels(order);
  const latestBc = parcels[parcels.length - 1]?.barcode || order.parcel?.barcode || order.barcode || '';
  if (cov.status === 'partial') {
    return `ارسال جزئی (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)})${latestBc ? ` · ${latestBc}` : ''}`;
  }
  if (cov.status === 'shipped' && latestBc) {
    return `ارسال‌شده (${latestBc})`;
  }
  return ORDER_STATUSES[order.status]?.label || 'در حال آماده‌سازی';
}

function formatDueCountdown(pr, nowMs = Date.now()) {
  if (!pr || !pr.dueAt) return '';
  const diffMin = Math.round((Number(pr.dueAt) - nowMs) / 60000);
  if (diffMin < 0) {
    const absH = Math.ceil(Math.abs(diffMin) / 60);
    return absH >= 24
      ? `${faNumber(Math.ceil(absH / 24))} روز تأخیر`
      : `${faNumber(absH)} ساعت تأخیر`;
  }
  const hrs = Math.max(1, Math.round(diffMin / 60));
  return hrs >= 24 ? `${faNumber(Math.round(hrs / 24))} روز مانده` : `${faNumber(hrs)} ساعت مانده`;
}

export function buildOrderStatusPresetText(profile) {
  const name = profile?.name || 'مشتری عزیز';
  const latest = profile?.orders?.[0] || null;
  if (!latest) {
    return `سلام ${name} عزیز 🌹\nاز تیم امپراطور چرم مزاحم می‌شویم. برای پیگیری سفارش یا مشاوره پاسخگوی شما هستیم.`;
  }
  const code = latest.stableCode || latest.code || '';
  const cov = computeOrderShipmentCoverage(latest);
  const parcels = deriveOrderParcels(latest);
  const latestBc = parcels[parcels.length - 1]?.barcode || latest.parcel?.barcode || latest.barcode || '';
  if (cov.status === 'partial' && latestBc) {
    return `سلام ${name} عزیز 🌹\nبخشی از سفارش #${formatCodeFa(code)} (${faNumber(cov.shippedLines)} از ${faNumber(cov.totalLines)} محصول) ارسال شد.\nکد رهگیری این بسته: ${latestBc}\nباقی محصولات در حال آماده‌سازی است.\nسپاس از خرید شما از امپراطور چرم`;
  }
  if (latestBc) {
    return `سلام ${name} عزیز 🌹\nسفارش #${formatCodeFa(code)} (${latest.product || 'محصول چرم'}) ارسال شد.\nکد رهگیری مرسوله: ${latestBc}\nسپاس از خرید شما از امپراطور چرم`;
  }
  const statusLabel = formatShipStatusLabel(latest);
  return `سلام ${name} عزیز 🌹\nسفارش #${formatCodeFa(code)} (${latest.product || 'محصول چرم'}) در وضعیت «${statusLabel}» قرار دارد و پس از آماده شدن ارسال اطلاع‌رسانی می‌کنیم.`;
}

export function openOrderStatusMessage(ctx, profile) {
  const latest = profile?.orders?.[0] || null;
  const phone = profile?.displayPhone || formatDisplayPhone(profile?.phone || '');
  const name = profile?.name || 'مشتری';
  if (!ctx?.actions?.openMessageCenter) {
    showToast('مرکز ارسال پیام در دسترس نیست.', 'warn');
    return;
  }
  if (latest) {
    const cov = computeOrderShipmentCoverage(latest);
    const parcels = deriveOrderParcels(latest);
    const latestBc = parcels[parcels.length - 1]?.barcode || latest.parcel?.barcode || latest.barcode || '';
    const tplId = cov.status === 'partial' ? 'tpl_partial' : latestBc ? 'tpl_barcode' : 'tpl_waiting';
    ctx.actions.openMessageCenter({
      order: latest,
      phone,
      name,
      templateId: tplId,
      extraContext: {
        barcode: latestBc,
        status: formatShipStatusLabel(latest),
      },
    });
    return;
  }
  ctx.actions.openMessageCenter({
    phone,
    name,
    templateId: 'tpl_waiting',
    extraContext: {
      product: profile?.taste?.favProduct || 'سفارش شما',
      status: 'در حال بررسی',
    },
  });
}

export function openPromiseModal(ctx, { phone, name = '', channel = 'phone', onSaved } = {}) {
  const canon = toCanonicalPhone(phone);
  if (!canon) {
    showToast('شماره تماس معتبر نیست.', 'warn');
    return;
  }
  const actor = resolveUserDisplayName(ctx?.store?.getState?.(), sessionStore.getUser?.());
  openDialog({
    title: `🤝 ثبت وعده به مشتری · ${name || formatDisplayPhone(canon)}`,
    bottomSheet: true,
    html: `
      <form id="op-promise-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="prm-type">نوع وعده</label>
            <select class="select" id="prm-type">
              ${PROMISE_TYPES
                .map((item) => `<option value="${esc(item.key)}">${esc(item.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="prm-channel">کانال پیگیری</label>
            <select class="select" id="prm-channel">
              ${PROMISE_CHANNELS
                .map((item) => `<option value="${esc(item.key)}" ${item.key === channel ? 'selected' : ''}>${esc(item.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="prm-due">مهلت انجام</label>
            <select class="select" id="prm-due">
              <option value="2">۲ ساعت آینده</option>
              <option value="6">۶ ساعت آینده</option>
              <option value="${DEFAULT_PROMISE_HOURS}" selected>۲۴ ساعت آینده (پیش‌فرض)</option>
              <option value="48">۴۸ ساعت آینده</option>
              <option value="72">۳ روز آینده</option>
            </select>
          </div>
          <div class="field">
            <label for="prm-phone">مشتری</label>
            <input class="input ltr" id="prm-phone" readonly value="${esc(formatDisplayPhone(canon))}" />
          </div>
        </div>
        <div class="field">
          <label for="prm-text">شرح وعده *</label>
          <input class="input" id="prm-text" required placeholder="مثلاً تماس مجدد برای سایز و ارسال کد رهگیری" />
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="prm-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">✓ ثبت وعده</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      let submitting = false;
      body.querySelector('#prm-cancel')?.addEventListener('click', close);
      body.querySelector('#op-promise-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (submitting) return;
        const text = cleanText(body.querySelector('#prm-text')?.value, 220);
        if (!text) {
          showToast('شرح وعده را وارد کنید.', 'bad');
          body.querySelector('#prm-text')?.focus();
          return;
        }
        submitting = true;
        const prType = body.querySelector('#prm-type')?.value || 'callback';
        const prChannel = body.querySelector('#prm-channel')?.value || 'phone';
        const dueHours = Number(body.querySelector('#prm-due')?.value) || DEFAULT_PROMISE_HOURS;

        const saved = addCustomerPromise({
          customerId: canon,
          channel: prChannel,
          type: prType,
          text,
          dueHours,
          byUser: actor,
        });
        if (!saved) {
          submitting = false;
          showToast('ثبت وعده انجام نشد.', 'bad');
          return;
        }
        crmRepo.mutate((d) => {
          crmRepo.ensureCustomerCode(canon);
          if (name && !d.cx[canon]?.name) {
            d.cx[canon] = { ...(d.cx[canon] || { expenses: [], del: false }), name: cleanText(name, 80) };
          }
        });
        ctx?.store?.update?.(() => {}, `ثبت وعده به مشتری (${name || formatDisplayPhone(canon)}): ${text}`);
        close();
        showToast('وعده پیگیری ثبت شد.', 'ok');
        if (typeof onSaved === 'function') onSaved(saved);
      });
    },
  });
}

export function showUndoOutcomeToast(message, onUndo, onExpire, durationMs = 8000) {
  if (typeof document === 'undefined') {
    onExpire?.();
    return null;
  }
  const stack = document.getElementById('toast-stack');
  if (!stack) {
    onExpire?.();
    return null;
  }
  const el = document.createElement('div');
  el.className = 'toast ok toast-undo';
  el.setAttribute('role', 'status');
  const txt = document.createElement('span');
  txt.textContent = String(message || '');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-xs toast-undo-btn';
  btn.textContent = 'برگردان';
  el.appendChild(txt);
  el.appendChild(btn);
  stack.appendChild(el);
  let settled = false;
  let timer = null;
  const onPageHide = () => finalize();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') finalize();
  };
  const cleanupListeners = () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', onPageHide);
    }
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
  const finalize = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    cleanupListeners();
    el.remove();
    onExpire?.();
  };
  timer = setTimeout(finalize, durationMs);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', onPageHide);
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  btn.addEventListener('click', () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    cleanupListeners();
    el.remove();
    onUndo?.();
  });
  return () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    cleanupListeners();
    el.remove();
  };
}

export function handleQuickCallOutcome(
  ctx,
  { phone, name = '', outcome = 'answered', topic = 'پیگیری سفارش و ارسال', onDone, onUndo, deferFinalize = false } = {}
) {
  const canon = toCanonicalPhone(phone);
  if (!canon) return false;
  const meta = QUICK_OUTCOMES.find((o) => o.key === outcome) || QUICK_OUTCOMES[0];
  const now = new Date();
  const today = toJalaliISO(now);
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const state = ctx?.store?.getState?.() || {};
  const actor = resolveUserDisplayName(state, sessionStore.getUser?.());
  const displayName = cleanText(name, 80) || 'مشتری';
  const callId = uid('call');

  const prevCrm = crmRepo.getData?.() || {};
  const prevHandled = prevCrm.dailyHandled?.[today]?.[canon]
    ? { ...prevCrm.dailyHandled[today][canon] }
    : null;
  const remSnap = [];
  const prmSnap = [];

  ctx?.store?.update?.((s) => {
    s.calls.unshift({
      id: callId,
      date: today,
      time: timeStr,
      ts: now.getTime(),
      direction: 'outbound',
      operator: actor,
      customerName: displayName,
      phone: formatDisplayPhone(canon),
      topic: cleanText(topic, 80) || 'پیگیری سفارش و ارسال',
      result: meta.result,
      durationSec: meta.key === 'answered' ? 60 : 0,
      followUpDate: meta.key === 'later' ? addDaysToJalali(today, 1) : '',
      followUpDone: meta.followUpDone,
      missed: meta.missed,
      summary: `ثبت سریع نتیجه: ${meta.result}`,
    });
  }, `ثبت سریع تماس (${meta.result}) برای ${displayName}`);

  crmRepo.mutate((d) => {
    crmRepo.ensureCustomerCode(canon);
    for (const r of d.rem || []) {
      if (r && !r.done && toCanonicalPhone(r.phone) === canon) {
        const diff = daysBetweenJalali(r.date, today);
        if (meta.key === 'later') {
          remSnap.push({ ref: r, id: r.id, date: r.date, done: r.done });
          r.date = addDaysToJalali(today, 1);
        } else if (diff !== null && diff >= 0) {
          remSnap.push({ ref: r, id: r.id, date: r.date, done: r.done });
          r.done = true;
        }
      }
    }
    const nowMs = now.getTime();
    for (const pr of d.promises || []) {
      if (!pr || pr.doneAt) continue;
      if (toCanonicalPhone(pr.customerId) !== canon) continue;
      if (meta.key === 'later') {
        prmSnap.push({ id: pr.id, dueAt: pr.dueAt, doneAt: pr.doneAt, completedBy: pr.completedBy });
        const base = Math.max(nowMs, Number(pr.dueAt) || nowMs);
        pr.dueAt = base + DEFAULT_PROMISE_HOURS * 3600 * 1000;
      } else if (meta.key === 'answered' || meta.key === 'failed') {
        prmSnap.push({ id: pr.id, dueAt: pr.dueAt, doneAt: pr.doneAt, completedBy: pr.completedBy });
        pr.doneAt = nowMs;
        pr.completedBy = actor;
      }
    }
  });

  if (!deferFinalize) {
    markQueueCustomerHandled(canon, { outcome: meta.key, byUser: actor, todayIso: today });
  }

  const undoChanges = () => {
    ctx?.store?.update?.((s) => {
      if (Array.isArray(s.calls)) {
        const idx = s.calls.findIndex((c) => c?.id === callId);
        if (idx >= 0) s.calls.splice(idx, 1);
      }
    }, `لغو ثبت سریع تماس برای ${displayName}`);
    crmRepo.mutate((d) => {
      for (const snap of remSnap) {
        const target = (d.rem || []).find((r) => (snap.id ? r?.id === snap.id : r === snap.ref));
        if (target) {
          target.date = snap.date;
          target.done = snap.done;
        }
      }
      for (const snap of prmSnap) {
        const target = (d.promises || []).find((pr) => pr?.id === snap.id);
        if (target) {
          target.dueAt = snap.dueAt;
          target.doneAt = snap.doneAt;
          target.completedBy = snap.completedBy;
        }
      }
      if (!deferFinalize && d.dailyHandled?.[today]) {
        const dayMap = { ...d.dailyHandled[today] };
        if (prevHandled) dayMap[canon] = prevHandled;
        else delete dayMap[canon];
        d.dailyHandled = { ...d.dailyHandled, [today]: dayMap };
      }
    });
    showToast('ثبت نتیجه لغو شد و کارت برگشت.', 'info');
    if (typeof onUndo === 'function') onUndo({ phone: canon, outcome: meta.key });
  };

  showUndoOutcomeToast(
    deferFinalize
      ? `نتیجه «${meta.result}» ثبت شد. پس از ۸ ثانیه از صف برداشته می‌شود.`
      : `نتیجه «${meta.result}» ثبت شد.`,
    undoChanges,
    () => {
      if (deferFinalize) {
        markQueueCustomerHandled(canon, { outcome: meta.key, byUser: actor, todayIso: today });
      }
      if (typeof onDone === 'function') onDone({ phone: canon, outcome: meta.key });
    },
    8000
  );
  return true;
}

export function renderOpenPromisesHtml(promises = [], { canManage = true, nowMs = Date.now(), compact = false } = {}) {
  const open = (promises || []).filter((pr) => pr && !pr.doneAt);
  if (!open.length) return '';
  const shown = compact ? open.slice(0, 2) : open;
  return `
    <div class="op-promises-list stack gap-xs">
      ${shown
        .map((pr) => {
          const overdue = isPromiseOverdue(pr, nowMs);
          const todayDue = !overdue && isPromiseDueToday(pr, nowMs);
          const cls = overdue ? 'promise-card promise-overdue' : todayDue ? 'promise-card promise-today' : 'promise-card';
          const chMeta = PROMISE_CHANNELS.find((c) => c.key === pr.channel);
          const typeMeta = PROMISE_TYPES.find((t) => t.key === pr.type);
          const chLabel = chMeta?.label || pr.channel || 'تلفن';
          const typeLabel = typeMeta?.label || 'وعده';
          return `
            <div class="${cls}" data-promise-id="${esc(pr.id)}">
              <div class="toolbar justify-between gap-xs">
                <div class="small min-w-0">
                  <strong>${overdue ? '🔴 موعدرسیده:' : '🤝'} ${esc(typeLabel)} (${esc(chLabel)})</strong>
                  <span>— ${esc(pr.text || 'پیگیری مشتری')}</span>
                </div>
                <span class="pill ${overdue ? 'pill-bad' : todayDue ? 'pill-warn' : 'pill-info'}">
                  ${esc(formatDueCountdown(pr, nowMs))}
                </span>
              </div>
              ${
                canManage
                  ? `<div class="toolbar gap-xs mt-1">
                      <button type="button" class="btn btn-xs btn-primary" data-prm-complete="${esc(pr.id)}">✓ انجام شد</button>
                      <button type="button" class="btn btn-xs" data-prm-snooze="${esc(pr.id)}">⏳ +۲۴ ساعت</button>
                    </div>`
                  : ''
              }
            </div>
          `;
        })
        .join('')}
      ${compact && open.length > 2 ? `<span class="small muted">+${faNumber(open.length - 2)} وعده‌ی باز دیگر</span>` : ''}
    </div>
  `;
}

/**
 * رندر کارت اپراتور مشترک (در «صف من» و داخل «پروفایل مشتری»)
 */
export function renderOperatorCardHtml(itemOrProfile, opts = {}) {
  const isQueueItem = Boolean(itemOrProfile && ('primaryReason' in itemOrProfile || 'reasonKeys' in itemOrProfile));
  const p = isQueueItem ? itemOrProfile.profile : itemOrProfile;
  const q = isQueueItem ? itemOrProfile : null;

  const phone = q?.phone || p?.phone || '';
  const rawDisplayPhone = q?.displayPhone || p?.displayPhone || '';
  const isMasked = isMaskedPhoneValue(phone) || isMaskedPhoneValue(rawDisplayPhone);
  const displayPhone = isMasked
    ? (isMaskedPhoneValue(rawDisplayPhone) ? rawDisplayPhone : String(phone).trim())
    : formatCallPhoneDisplay(rawDisplayPhone || phone);
  const hasRealPhone = Boolean(!isMasked && displayPhone && displayPhone !== 'شماره دریافت نشد' && displayPhone !== '—');
  const rawName = String(q?.name || p?.name || '').trim();
  const isUnknown = !rawName || rawName === 'شماره ناشناس' || rawName === 'ناشناس' || rawName === 'مخاطب' || rawName === 'مخاطب خط تلفن';
  const name = isUnknown ? 'ناشناس' : rawName;
  const primary = q?.primaryReason || null;
  const reasonKeySet = new Set(Array.isArray(q?.reasonKeys) ? q.reasonKeys : []);
  const isCallCard = Boolean(
    q?.callTarget ||
    reasonKeySet.has('pbx_missed') ||
    reasonKeySet.has('telefonchy_in') ||
    reasonKeySet.has('retry') ||
    ['pbx_missed', 'telefonchy_in', 'retry'].includes(primary?.key)
  );
  const callTarget = isCallCard ? (q?.callTarget || resolveCallTargetInfo(p?.pbxCalls?.[0] || p?.calls?.[0] || null)) : null;
  const titleHtml = isUnknown
    ? `ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi>`
    : isCallCard
      ? `${esc(name)} · <bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi>`
      : esc(name);
  const phoneSubHtml = !isUnknown && !isCallCard
    ? `<div class="small muted op-card-phone"><bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi></div>`
    : '';
  const targetLineHtml = callTarget
    ? `<div class="small muted op-card-target">📞 ${esc(callTarget.label)}</div>`
    : '';
  const extraReasons = (q?.reasons || []).slice(1, 4);
  const vias = Array.isArray(q?.vias) ? q.vias : [];
  const openPromises = p?.openPromises || [];
  const nowMs = Number(opts.nowMs) > 0 ? Number(opts.nowMs) : Date.now();
  const hasOverduePromise = Boolean(q?.hasOverduePromise || openPromises.some((pr) => isPromiseOverdue(pr, nowMs)));

  const canCreateCall = opts.canCreateCall !== false;
  const canMessage = opts.canMessage !== false;
  const hideProfileBtn = Boolean(opts.hideProfileBtn);
  const compactMode = Boolean(opts.compactMode);
  const openDetails = Boolean(opts.openDetails);
  const turnNumber = Number(opts.turnNumber) > 0 ? Number(opts.turnNumber) : 0;
  const isNext = Boolean(opts.isNext || turnNumber === 1);

  const latestOrder = p?.orders?.[0] || null;
  const shipText = formatShipStatusLabel(latestOrder);
  const allProfOrders = Array.isArray(p?.orders) ? p.orders : [];
  let openOrdersCnt = 0;
  let partialOrdersCnt = 0;
  for (let i = 0; i < allProfOrders.length; i += 1) {
    const oo = allProfOrders[i];
    if (!oo || oo.om?.cancelled || oo.status === 'cancelled' || oo.archived) continue;
    const cov = computeOrderShipmentCoverage(oo);
    if (cov.status === 'partial') {
      openOrdersCnt += 1;
      partialOrdersCnt += 1;
    } else if (cov.status === 'unshipped') {
      openOrdersCnt += 1;
    }
  }
  const tasteSummary = [p?.taste?.favProduct, p?.taste?.color, p?.taste?.budget].filter(Boolean).join(' · ');
  const bdayText = p?.birthday?.mmdd
    ? p.daysToBirthday === 0
      ? `امروز 🎂 (${p.birthday.mmdd})`
      : p.daysToBirthday !== null && p.daysToBirthday <= 30
        ? `${faNumber(p.daysToBirthday)} روز دیگر (${p.birthday.mmdd})`
        : p.birthday.mmdd
    : 'ثبت‌نشده';
  const lastCall = p?.callsStats?.lastCall || null;
  const lastCallText = lastCall
    ? `${displayJalali(lastCall.date)}${lastCall.result ? ` (${lastCall.result})` : ''}`
    : p?.callsStats?.total
      ? `${faNumber(p.callsStats.total)} تماس`
      : 'ثبت‌نشده';

  const cardTone = hasOverduePromise
    ? 'is-overdue-card'
    : primary?.tone === 'bad'
      ? 'is-bad'
      : primary?.tone === 'warn'
        ? 'is-warn'
        : primary?.tone === 'gold'
          ? 'is-gold'
          : 'is-info';

  const latestOrderHtml = latestOrder
    ? `<bdi dir="ltr" class="bidi-code">#${esc(formatCodeFa(latestOrder.stableCode))}</bdi> ${esc(latestOrder.product || '')} (${esc(shipText)})`
    : 'بدون سفارش';
  const lastCallHtml = lastCall
    ? `<bdi dir="ltr" class="bidi-num">${esc(displayJalali(lastCall.date))}</bdi>${lastCall.result ? ` (${esc(lastCall.result)})` : ''}`
    : p?.callsStats?.total
      ? `${faNumber(p.callsStats.total)} تماس`
      : 'ثبت‌نشده';
  const hasBalanceFact = Boolean(p && !compactMode);
  const hasExpandableDetails = Boolean(
    latestOrder || lastCall || openPromises.length > 0 || hasBalanceFact || tasteSummary || p?.birthday?.mmdd || openOrdersCnt > 0
  );

  return `
    <article class="op-card ${cardTone}${isNext && turnNumber ? ' is-next-turn' : ''}" data-op-phone="${esc(phone)}">
      <div class="op-card-head">
        <div class="op-card-ident min-w-0">
          <div class="op-line-1">
            ${turnNumber ? `<span class="op-turn-badge" aria-label="نوبت ${faNumber(turnNumber)}">${faNumber(turnNumber)}</span>` : ''}
            ${isNext && turnNumber ? '<span class="op-next-tag">بعدی</span>' : ''}
            <strong class="op-card-name">${titleHtml}</strong>
            ${p ? renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, customerName: name }) : ''}
            ${primary ? `<span class="pill pill-${esc(primary.tone)}">${esc(primary.label)}</span>` : ''}
          </div>
          ${phoneSubHtml}
          ${targetLineHtml}
          ${primary?.text ? renderReasonBlockHtml(primary.text) : ''}
        </div>
        <details class="op-card-kebab">
          <summary class="btn btn-sm op-kebab-sum" aria-label="امکانات بیشتر ${esc(name)}">⋮</summary>
          <div class="op-kebab-panel">
            ${vias.length ? `<div class="toolbar gap-xs">${vias.map((v) => { const vm = VIA_BADGE_MAP[v]; return vm ? `<span class="${esc(vm.cls)}">${esc(vm.label)}</span>` : ''; }).join('')}</div>` : ''}
            ${contactActionsHtml({ phone: displayPhone, name, canMessage, compact: false })}
            ${canMessage ? `<button type="button" class="btn btn-sm" data-op-order-msg="${esc(phone)}" data-op-name="${esc(name)}">📦 وضعیت سفارش</button>` : ''}
            ${canCreateCall ? `<button type="button" class="btn btn-sm btn-gold" data-op-promise="${esc(phone)}" data-op-name="${esc(name)}">🤝 ثبت وعده</button>` : ''}
            ${
              !compactMode
                ? `<div class="op-facts-grid small">
                    <div class="op-fact"><span class="muted">💳 مانده:</span> <strong class="${(p?.totalRemaining || 0) > 0 ? 'text-bad' : 'text-ok'}">${(p?.totalRemaining || 0) > 0 ? formatToman(p.totalRemaining) : 'تسویه'}</strong></div>
                    ${tasteSummary ? `<div class="op-fact"><span class="muted">🎨 سلیقه:</span> <strong>${esc(tasteSummary)}</strong></div>` : ''}
                    <div class="op-fact"><span class="muted">🎂 تولد:</span> <strong>${esc(bdayText)}</strong></div>
                  </div>`
                : ''
            }
            ${
              extraReasons.length
                ? `<div class="toolbar gap-xs">${extraReasons.map((r) => `<span class="pill pill-${esc(r.tone)}">${esc(r.label)}</span>`).join('')}</div>`
                : ''
            }
            ${
              canCreateCall
                ? `<div class="op-quick-outcomes" role="group" aria-label="ثبت سریع نتیجه تماس">
                    ${QUICK_OUTCOMES.map(
                      (o) => `<button type="button" class="btn btn-xs op-outcome-btn ${esc(o.cls)}" data-op-outcome="${esc(o.key)}" data-op-phone="${esc(phone)}" data-op-name="${esc(name)}" data-op-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش و ارسال')}">${esc(o.label)}</button>`
                    ).join('')}
                  </div>`
                : ''
            }
          </div>
        </details>
      </div>

      ${
        hasExpandableDetails
          ? `<details class="op-details-acc"${openDetails ? ' open' : ''}>
              ${renderDetailsSummaryHtml('نمایش جزئیات ▾', 'بستن جزئیات ▴')}
              <div class="op-details-body">
                <div class="op-line-3 small muted">آخرین سفارش: ${latestOrderHtml} · آخرین تماس: ${lastCallHtml}</div>
                ${
                  openOrdersCnt > 0 || partialOrdersCnt > 0
                    ? `<div class="toolbar gap-xs mt-1">
                        ${openOrdersCnt > 0 ? `<span class="pill pill-warn">📦 سفارش‌های باز: ${faNumber(openOrdersCnt)}</span>` : ''}
                        ${partialOrdersCnt > 0 ? `<span class="pill pill-gold">🚚 ارسال جزئی: ${faNumber(partialOrdersCnt)}</span>` : ''}
                      </div>`
                    : ''
                }
                ${
                  !compactMode && p
                    ? `<div class="op-facts-grid small">
                        <div class="op-fact"><span class="muted">💳 مانده:</span> <strong class="${(p.totalRemaining || 0) > 0 ? 'text-bad' : 'text-ok'}">${(p.totalRemaining || 0) > 0 ? formatToman(p.totalRemaining) : 'تسویه'}</strong></div>
                        ${tasteSummary ? `<div class="op-fact"><span class="muted">🎨 سلیقه:</span> <strong>${esc(tasteSummary)}</strong></div>` : ''}
                        <div class="op-fact"><span class="muted">🎂 تولد:</span> <strong>${esc(bdayText)}</strong></div>
                      </div>`
                    : ''
                }
                ${renderOpenPromisesHtml(openPromises, { canManage: canCreateCall, nowMs, compact: !hideProfileBtn })}
              </div>
            </details>`
          : ''
      }

      <div class="op-primary-acts">
        ${hasRealPhone ? `<a class="btn btn-primary op-act-btn" href="${esc(`tel:${displayPhone.replace(/[^+\d]/g, '')}`)}">📞 تماس</a>` : ''}
        ${
          canCreateCall
            ? `<button type="button" class="btn btn-gold op-act-btn" data-q-log="${esc(phone)}" data-q-name="${esc(name)}" data-q-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش و ارسال')}">📝 ثبت گزارش</button>`
            : ''
        }
        ${
          isUnknown && hasRealPhone
            ? `<button type="button" class="btn btn-sm op-act-btn" data-op-add-customer="${esc(phone)}">👤 ثبت مشتری</button>`
            : !hideProfileBtn
              ? `<button type="button" class="btn op-act-btn" data-open-profile="${esc(phone)}">👤 پروفایل</button>`
              : ''
        }
      </div>
    </article>
  `;
}

export function bindOperatorCardEvents(container, ctx, { profilesByPhone = new Map(), onChanged, onRowRemoved } = {}) {
  if (!container || container.dataset.opBound === '1') return;
  container.dataset.opBound = '1';
  bindReasonToggleEvents(container);

  container.addEventListener('click', (e) => {
    const outBtn = e.target instanceof Element ? e.target.closest('[data-op-outcome]') : null;
    if (outBtn) {
      e.stopPropagation();
      const phone = outBtn.dataset.opPhone;
      const outcome = outBtn.dataset.opOutcome;
      const name = outBtn.dataset.opName || '';
      const topic = outBtn.dataset.opTopic || 'پیگیری سفارش و ارسال';
      const card = outBtn.closest('[data-op-phone], tr[data-op-row]');
      if (card?.classList.contains('is-undo-pending')) return;
      card?.classList.add('is-undo-pending');
      const cardBtns = card ? Array.from(card.querySelectorAll('.op-outcome-btn')) : [outBtn];
      cardBtns.forEach((b) => { b.disabled = true; });
      handleQuickCallOutcome(ctx, {
        phone,
        name,
        outcome,
        topic,
        deferFinalize: true,
        onUndo: () => {
          card?.classList.remove('is-undo-pending');
          cardBtns.forEach((b) => { b.disabled = false; });
        },
        onDone: () => {
          card?.remove();
          if (typeof onRowRemoved === 'function') onRowRemoved(phone, outcome);
          else if (typeof onChanged === 'function') onChanged();
        },
      });
      return;
    }

    const prmBtn = e.target instanceof Element ? e.target.closest('[data-op-promise]') : null;
    if (prmBtn) {
      e.stopPropagation();
      openPromiseModal(ctx, {
        phone: prmBtn.dataset.opPromise,
        name: prmBtn.dataset.opName || '',
        onSaved: () => {
          if (typeof onChanged === 'function') onChanged();
        },
      });
      return;
    }

    const ordMsgBtn = e.target instanceof Element ? e.target.closest('[data-op-order-msg]') : null;
    if (ordMsgBtn) {
      e.stopPropagation();
      const phone = toCanonicalPhone(ordMsgBtn.dataset.opOrderMsg) || ordMsgBtn.dataset.opOrderMsg;
      const prof = profilesByPhone.get(phone) || {
        phone,
        displayPhone: formatDisplayPhone(phone),
        name: ordMsgBtn.dataset.opName || 'مشتری',
        orders: [],
      };
      openOrderStatusMessage(ctx, prof);
      return;
    }

    const donePrmBtn = e.target instanceof Element ? e.target.closest('[data-prm-complete]') : null;
    if (donePrmBtn) {
      e.stopPropagation();
      const id = donePrmBtn.dataset.prmComplete;
      const actor = resolveUserDisplayName(ctx?.store?.getState?.(), sessionStore.getUser?.());
      if (completeCustomerPromise(id, { byUser: actor })) {
        showToast('وعده انجام‌شده ثبت شد.', 'ok');
        if (typeof onChanged === 'function') onChanged();
      }
      return;
    }

    const snzPrmBtn = e.target instanceof Element ? e.target.closest('[data-prm-snooze]') : null;
    if (snzPrmBtn) {
      e.stopPropagation();
      const id = snzPrmBtn.dataset.prmSnooze;
      if (snoozeCustomerPromise(id, DEFAULT_PROMISE_HOURS)) {
        showToast('موعد وعده ۲۴ ساعت به تعویق افتاد.', 'info');
        if (typeof onChanged === 'function') onChanged();
      }
    }
  });

  // هم‌زمان فقط یک منوی ⋮ باز باشد تا روی کارت‌های دیگر نیفتد
  container.addEventListener(
    'toggle',
    (e) => {
      const target = e.target;
      if (!(target instanceof Element) || !target.matches('details.op-card-kebab') || !target.open) return;
      container.querySelectorAll('details.op-card-kebab[open]').forEach((el) => {
        if (el !== target) el.open = false;
      });
    },
    true
  );

  if (typeof document !== 'undefined' && !document.documentElement.dataset.opKebabGlobalBound) {
    document.documentElement.dataset.opKebabGlobalBound = '1';
    document.addEventListener('click', (e) => {
      const openKebabs = document.querySelectorAll('details.op-card-kebab[open]');
      if (!openKebabs.length) return;
      const target = e.target instanceof Element ? e.target : null;
      openKebabs.forEach((el) => {
        if (!target || !el.contains(target)) el.open = false;
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      document.querySelectorAll('details.op-card-kebab[open]').forEach((el) => {
        el.open = false;
      });
    });
  }
}
