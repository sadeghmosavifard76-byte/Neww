/**
 * استعلام سریع شماره تلفن و نمایش فوری کارت خلاصه پروفایل مشتری
 *
 * با تایپ کامل یا بخشی از شماره موبایل (مثلاً ۴ رقم آخر یا 0912...)
 * بلافاصله هویت مشتری، سطح باشگاه، آخرین سفارش، سلیقه (سایز/رنگ)، هشدارها و دکمه‌های اقدام نمایش داده می‌شود.
 */

import { esc, safeUrl, can } from '../core/security.js';
import {
  faNumber,
  formatCodeFa,
  formatToman,
  toLatinDigits,
  normalizePersian,
  displayJalali,
} from '../core/jalali.js';
import {
  buildAllCustomerProfiles,
  getProfileSearchIndex,
  toCanonicalPhone,
  formatDisplayPhone,
} from '../core/crmEngine.js';
import { ORDER_STATUSES } from '../core/store.js';
import '../core/accountingEngine.js';
import { computeOrderShipmentCoverage } from '../core/orderLines.js';
import { renderTierBadgeButton } from '../core/tiers.js';
import { buildMessengerUrl } from '../services/messaging.js';
import { openDialog } from '../ui/feedback.js';
import { contactActionsHtml } from '../ui/contactActions.js';

/**
 * جستجوی هوشمند مشتری بر اساس شماره کامل، بخشی از شماره (مثلاً ۴ رقم آخر) یا نام
 */
export function findProfilesByPhoneOrQuery(allProfiles, rawInput, maxResults = 6) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return [];

  const latin = toLatinDigits(trimmed);
  const digitsOnly = latin.replace(/\D/g, '');
  const exactCanon = toCanonicalPhone(trimmed);
  const idx = getProfileSearchIndex(allProfiles);

  // ۱) تطابق دقیق شماره کامل (O(1) از روی اندیس)
  if (exactCanon) {
    const exact = idx.byPhone.get(exactCanon);
    if (exact) return [exact];
  }

  // ۲) تطابق با بخشی از شماره (حداقل ۳ رقم)
  if (digitsOnly.length >= 3) {
    const byDigits = [];
    for (let i = 0; i < allProfiles.length; i += 1) {
      const p = allProfiles[i];
      if ((p.displayPhone && p.displayPhone.includes(digitsOnly)) || (p.phone && p.phone.includes(digitsOnly))) {
        byDigits.push(p);
      }
    }
    if (byDigits.length) {
      return byDigits
        .sort((a, b) => b.netSales - a.netSales || b.orderCount - a.orderCount)
        .slice(0, maxResults);
    }
  }

  // ۳) تطابق با نام یا کد مشتری
  const q = normalizePersian(trimmed);
  if (q.length < 2) return [];
  const exactByCode = idx.byCode.get(latin);
  const matched = [];
  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (p === exactByCode || String(p.code) === latin) {
      matched.push(p);
      continue;
    }
    const hay =
      p._nameCityIgHay !== undefined
        ? p._nameCityIgHay
        : (p._nameCityIgHay = normalizePersian(`${p.name || ''} ${p.city || ''} ${p.instagram || ''}`));
    if (hay.includes(q)) matched.push(p);
  }
  return matched
    .sort((a, b) => b.netSales - a.netSales || b.orderCount - a.orderCount)
    .slice(0, maxResults);
}

/**
 * رندر کارت خلاصه و خوانای پروفایل مشتری هنگام زدن شماره تلفن
 */
export function renderCallerPreviewCardHtml(
  p,
  { compact = false, canCreateOrder = true, canCreateCall = true, canMessage = true } = {}
) {
  const isVip = p.tier === 'Gold' || p.orderCount >= 3;
  const initial = (p.name || 'م').trim().charAt(0) || 'م';
  const lastOrder = p.orders?.[0] || null;
  const unshippedCount = (p.orders || []).filter((o) => o.unshipped).length;
  const partialCount = (p.orders || []).filter(
    (o) => !o.om?.cancelled && o.status !== 'cancelled' && computeOrderShipmentCoverage(o).status === 'partial'
  ).length;
  const topSize = p.topSizes?.[0]?.[0] || '';
  const topColor = p.topColors?.[0]?.[0] || p.taste?.color || '';
  const favProd = p.taste?.favProduct || p.topProducts?.[0]?.[0] || '';
  const lastNote = p.expertNotes?.[0]?.text || p.note || '';

  return `
    <article class="caller-card ${isVip ? 'caller-vip' : ''}">
      <div class="caller-card-head">
        <div class="row-head-flex">
          <div class="avatar-badge ${isVip ? 'vip' : ''}">
            ${esc(initial)}
            ${isVip ? '<span class="avatar-crown" title="مشتری ویژه">👑</span>' : ''}
          </div>
          <div>
            <div class="toolbar">
              <strong class="caller-name">${esc(p.name)}</strong>
              <span class="pill pill-muted">#${formatCodeFa(p.code)}</span>
              ${renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, showPoints: true, customerName: p.name })}
            </div>
            <div class="small muted">
              <span class="ltr mono">${esc(p.displayPhone)}</span>
              ${p.city ? ` · 📍 ${esc(p.city)}` : ''}
              ${p.instagram ? ` · <span class="ltr">@${esc(p.instagram)}</span>` : ''}
            </div>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-lookup-open="${esc(p.phone)}">
          👤 پروفایل کامل
        </button>
      </div>

      <div class="caller-stats-row">
        <div class="caller-stat">
          <span class="small muted">خرید خالص</span>
          <strong>${formatToman(p.netSales)}</strong>
          <span class="small muted">${faNumber(p.orderCount)} سفارش</span>
        </div>
        <div class="caller-stat">
          <span class="small muted">آخرین خرید</span>
          <strong>${lastOrder ? esc(lastOrder.product) : 'هنوز خرید نداشته'}</strong>
          <span class="small muted">
            ${lastOrder ? `${displayJalali(lastOrder.date)} · ${esc(ORDER_STATUSES[lastOrder.status]?.label || lastOrder.status)}` : 'مخاطب / سرنخ'}
          </span>
        </div>
        <div class="caller-stat">
          <span class="small muted">ذائقه و سایز</span>
          <strong>${esc([favProd, topColor].filter(Boolean).join(' · ') || 'ثبت‌نشده')}</strong>
          <span class="small muted">${topSize ? `سایز پرتکرار: ${esc(topSize)}` : p.taste?.budget ? `بودجه: ${esc(p.taste.budget)}` : '—'}</span>
        </div>
      </div>

      ${
        unshippedCount || partialCount || p.returnCount || (p.daysToBirthday !== null && p.daysToBirthday <= 14) || p.openReminders?.length
          ? `<div class="toolbar">
              ${partialCount ? `<span class="pill pill-gold">🚚 ${faNumber(partialCount)} ارسال جزئی</span>` : ''}
              ${unshippedCount ? `<span class="pill pill-warn">📦 ${faNumber(unshippedCount)} سفارش در صف ارسال</span>` : ''}
              ${p.returnCount ? `<span class="pill pill-bad">↩️ ${faNumber(p.returnCount)} سابقه مرجوعی</span>` : ''}
              ${p.daysToBirthday !== null && p.daysToBirthday <= 14 ? `<span class="pill pill-gold">🎂 تولد ${p.daysToBirthday === 0 ? 'امروز!' : `${faNumber(p.daysToBirthday)} روز دیگر`}</span>` : ''}
              ${p.openReminders?.length ? `<span class="pill pill-info">🔔 ${faNumber(p.openReminders.length)} یادآوری باز</span>` : ''}
            </div>`
          : ''
      }

      ${
        !compact && (lastNote || p.smartNote)
          ? `<div class="caller-note-strip small">
              <strong>${lastNote ? '📝 آخرین یادداشت:' : '💡 خلاصه هوشمند:'}</strong>
              ${esc(lastNote || p.smartNote)}
            </div>`
          : ''
      }

      ${
        !compact
          ? `<div class="order-actions">
              ${
                canCreateOrder
                  ? `<button
                      type="button"
                      class="btn btn-sm btn-gold"
                      data-lookup-new-order="${esc(p.displayPhone)}"
                      data-lookup-code="${esc(String(p.code || ''))}"
                      data-lookup-name="${esc(p.hasRealName ? p.name : '')}"
                      data-lookup-city="${esc(p.city || '')}"
                      data-lookup-color="${esc(topColor || '')}"
                      data-lookup-size="${esc(topSize || '')}"
                    >＋ سفارش جدید</button>`
                  : ''
              }
              ${
                canCreateCall
                  ? `<button type="button" class="btn btn-sm btn-soft" data-lookup-new-call="${esc(p.displayPhone)}" data-lookup-name="${esc(p.name)}">☎️ ثبت تماس</button>`
                  : ''
              }
              ${contactActionsHtml({ phone: p.displayPhone, name: p.name, canMessage, address: p.address || '' })}
            </div>`
          : ''
      }
    </article>
  `;
}

/**
 * اتصال رویدادهای کارت پیش‌نمایش به عملیات سامانه
 */
export function bindCallerPreviewEvents(container, ctx, onCloseModal = null) {
  container.querySelectorAll('[data-lookup-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onCloseModal === 'function') onCloseModal();
      ctx.actions.openCustomerProfile?.(btn.dataset.lookupOpen);
    });
  });

  container.querySelectorAll('[data-lookup-new-order]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onCloseModal === 'function') onCloseModal();
      ctx.actions.openOrderForm?.(null, {
        prefill: {
          phone: btn.dataset.lookupNewOrder,
          customerCode: btn.dataset.lookupCode || '',
          customerName: btn.dataset.lookupName || '',
          city: btn.dataset.lookupCity || '',
          color: btn.dataset.lookupColor || '',
          size: btn.dataset.lookupSize || '',
        },
      });
    });
  });

  container.querySelectorAll('[data-lookup-new-call]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onCloseModal === 'function') onCloseModal();
      ctx.actions.openCallForm?.({
        phone: btn.dataset.lookupNewCall,
        name: btn.dataset.lookupName || '',
      });
    });
  });
}

/**
 * رندر نتایج استعلام درون هر کانتینر (هم در صفحه امروز و هم در مودال سراسری)
 */
export function renderPhoneLookupResults(resultsEl, rawValue, allProfiles, ctx, onCloseModal = null) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) {
    resultsEl.innerHTML = '';
    return;
  }

  const matches = findProfilesByPhoneOrQuery(allProfiles, trimmed, 6);
  const exactCanon = toCanonicalPhone(trimmed);
  const role = ctx?.store?.getRoleState?.() || null;
  const canCreateOrder = role ? can(role, 'orders.create') : true;
  const canCreateCall = role ? can(role, 'crm.create') : true;
  const canMessage = role ? can(role, 'orders.message') || can(role, 'o.sms') : true;

  if (matches.length) {
    resultsEl.innerHTML = `
      <div class="stack mt-2">
        ${matches.map((p) => renderCallerPreviewCardHtml(p, { canCreateOrder, canCreateCall, canMessage })).join('')}
      </div>
    `;
    bindCallerPreviewEvents(resultsEl, ctx, onCloseModal);
    return;
  }

  if (exactCanon) {
    const disp = formatDisplayPhone(exactCanon);
    resultsEl.innerHTML = `
      <article class="caller-card mt-2">
        <div class="caller-card-head">
          <div>
            <strong>مشتری جدید در سامانه</strong>
            <div class="small muted">شماره <span class="ltr mono">${esc(disp)}</span> هنوز در امپراطور پنل ثبت نشده است.</div>
          </div>
          ${
            canCreateOrder || canCreateCall
              ? `<div class="toolbar">
                  ${canCreateOrder ? `<button type="button" class="btn btn-sm btn-primary" data-lookup-new-order="${esc(disp)}" data-lookup-name="">＋ ثبت سفارش</button>` : ''}
                  ${canCreateCall ? `<button type="button" class="btn btn-sm btn-gold" data-lookup-new-call="${esc(disp)}" data-lookup-name="">☎️ ثبت تماس و پروفایل</button>` : ''}
                </div>`
              : ''
          }
        </div>
      </article>
    `;
    bindCallerPreviewEvents(resultsEl, ctx, onCloseModal);
    return;
  }

  resultsEl.innerHTML = `
    <p class="small muted mt-2">مشتری با این شماره یا نام یافت نشد — حداقل ۴ رقم آخر شماره یا نام مشتری را وارد کنید.</p>
  `;
}

/**
 * پنجره سراسری «استعلام سریع شماره مشتری» (قابل باز کردن از هدر تمام صفحات)
 */
export function openQuickPhoneLookupModal(ctx, initialQuery = '') {
  const allProfiles = buildAllCustomerProfiles(ctx.store.getState());

  openDialog({
    title: '🔍 استعلام فوری شماره و پروفایل مشتری',
    html: `
      <div class="stack">
        <div class="field">
          <label for="qpl-input">شماره موبایل (کامل یا ۴ رقم آخر) یا نام مشتری را وارد کنید</label>
          <input
            type="search"
            class="input ltr"
            id="qpl-input"
            placeholder="مثلاً 09123456789 یا 6789 یا نام مشتری..."
            value="${esc(initialQuery)}"
            autocomplete="off"
          />
        </div>
        <div id="qpl-results"></div>
      </div>
    `,
    onMount(body, close) {
      const inp = body.querySelector('#qpl-input');
      const resEl = body.querySelector('#qpl-results');
      let qplTimer = null;
      const run = () => renderPhoneLookupResults(resEl, inp.value, allProfiles, ctx, close);

      inp.addEventListener('input', () => {
        clearTimeout(qplTimer);
        qplTimer = setTimeout(run, 200);
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(qplTimer);
          run();
          const firstOpen = resEl.querySelector('[data-lookup-open]');
          if (firstOpen) firstOpen.click();
        }
      });

      run();
      setTimeout(() => inp.focus(), 40);
    },
  });
}
