/**
 * سامانه سطح‌بندی مشتریان امپراطور چرم (Editable Single Source of Truth)
 *
 * تمام آستانه‌ها و ضرایب امتیازدهی در TIER_CONFIG متمرکز و قابل ویرایش‌اند
 * و محاسبهٔ سطح فقط از طریق تابع مشترک calculateCustomerTier() انجام می‌شود.
 *
 * فرمول نهایی:
 * - هر خرید (سفارش ثبت‌شده و غیرلغوشده) = ۵ امتیاز
 * - هر ۱,۰۰۰,۰۰۰ تومان مبلغ خرید = ۱ امتیاز (با Math.floor)
 * - ۰ تا ۲۴ امتیاز = بدون سطح (none - مشتری عادی)
 * - ۲۵ تا ۴۹ امتیاز = VIP (ستاره نقره‌ای)
 * - ۵۰ تا ۱۰۰ امتیاز = Pro (الماس آبی)
 * - بالای ۱۰۰ امتیاز (۱۰۱ به بالا) = Gold (تاج طلایی با درخشش)
 */

import { esc } from './security.js';
import { faNumber, formatToman } from './jalali.js';

export const TIER_CONFIG = Object.freeze({
  pointsPerOrder: 5,
  tomanPerPoint: 1_000_000,
  levels: Object.freeze([
    Object.freeze({
      id: 'none',
      label: 'بدون سطح',
      faLabel: 'بدون سطح',
      min: 0,
      max: 24,
      rank: -1,
      tone: 'none',
      desc: 'مشتری عادی (زیر ۲۵ امتیاز)',
    }),
    Object.freeze({
      id: 'VIP',
      label: 'VIP',
      faLabel: 'ویژه (VIP)',
      min: 25,
      max: 49,
      rank: 0,
      tone: 'silver',
      desc: 'مشتری ویژه با امتیاز ۲۵ تا ۴۹',
    }),
    Object.freeze({
      id: 'Pro',
      label: 'Pro',
      faLabel: 'حرفه‌ای (Pro)',
      min: 50,
      max: 100,
      rank: 1,
      tone: 'blue',
      desc: 'مشتری وفادار با امتیاز ۵۰ تا ۱۰۰',
    }),
    Object.freeze({
      id: 'Gold',
      label: 'Gold',
      faLabel: 'طلایی (Gold)',
      min: 101,
      max: Infinity,
      rank: 2,
      tone: 'gold',
      desc: 'بالاترین سطح باشگاه مشتریان (بالای ۱۰۰ امتیاز)',
    }),
  ]),
});

const TIER_LEVEL_NONE = TIER_CONFIG.levels[0];
const TIER_LEVEL_VIP = TIER_CONFIG.levels[1];
const TIER_LEVEL_PRO = TIER_CONFIG.levels[2];
const TIER_LEVEL_GOLD = TIER_CONFIG.levels[3];

function getTierMeta(tierId) {
  return TIER_CONFIG.levels.find((l) => l.id === tierId) || TIER_LEVEL_NONE;
}

export function getTierRank(tierId) {
  return getTierMeta(tierId).rank;
}

/**
 * تشخیص لغوشده بودن یک سفارش (برای حذف از امتیازدهی)
 */
function isOrderCancelledForTier(order, omEntry = null) {
  if (!order || order.archived) return true;
  if (order.status === 'cancelled') return true;
  if (omEntry?.cancelled || omEntry?.ws === 'cancelled') return true;
  return false;
}

const NEXT_TIER_VIP = Object.freeze({ id: TIER_LEVEL_VIP.id, name: TIER_LEVEL_VIP.label, min: TIER_LEVEL_VIP.min });
const NEXT_TIER_PRO = Object.freeze({ id: TIER_LEVEL_PRO.id, name: TIER_LEVEL_PRO.label, min: TIER_LEVEL_PRO.min });
const NEXT_TIER_GOLD = Object.freeze({ id: TIER_LEVEL_GOLD.id, name: TIER_LEVEL_GOLD.label, min: TIER_LEVEL_GOLD.min });
const MAX_NEXT_TIER = Object.freeze({ id: 'Gold', name: 'Gold', min: TIER_LEVEL_GOLD.min, remaining: 0 });

class CustomerTierResult {
  constructor(level, nextLevel, orderCount, totalAmount, orderPoints, amountPoints, points, remaining, progressPct) {
    this.tier = level.id;
    this.label = level.label;
    this.faLabel = level.faLabel;
    this.rank = level.rank;
    this.tone = level.tone;
    this.orderCount = orderCount;
    this.totalAmount = totalAmount;
    this.orderPoints = orderPoints;
    this.amountPoints = amountPoints;
    this.points = points;
    this.minPoints = level.min;
    this.maxPoints = Number.isFinite(level.max) ? level.max : null;
    this.nextTier = nextLevel
      ? { id: nextLevel.id, name: nextLevel.name, min: nextLevel.min, remaining }
      : MAX_NEXT_TIER;
    this.progressPct = progressPct;
    this.isMaxTier = !nextLevel;
  }

  get breakdownText() {
    return `(${faNumber(this.orderCount)} خرید × ${faNumber(TIER_CONFIG.pointsPerOrder)}) + ${faNumber(this.amountPoints)} امتیاز مبلغ = ${faNumber(this.points)} امتیاز`;
  }
}

/**
 * تابع مشترک و یکتای محاسبه امتیاز و سطح مشتری
 * ورودی می‌تواند آرایه سفارش‌های مشتری یا آبجکت { orderCount, totalAmount } باشد.
 */
export function calculateCustomerTier(input, { omMap = null } = {}) {
  let orderCount = 0;
  let totalAmount = 0;

  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i += 1) {
      const o = input[i];
      const om = omMap ? omMap[o?.id] : o?.om || null;
      if (isOrderCancelledForTier(o, om)) continue;
      orderCount += 1;
      const amt =
        Number(o.amountToman) > 0
          ? Number(o.amountToman)
          : Number(o.amountRial) > 0
            ? Math.round(Number(o.amountRial) / 10)
            : Number(o.amount) || 0;
      totalAmount += Math.max(0, Math.round(amt));
    }
  } else if (input && typeof input === 'object') {
    orderCount = Math.max(0, Math.floor(Number(input.orderCount) || 0));
    totalAmount = Math.max(0, Math.round(Number(input.totalAmount) || 0));
  }

  const orderPoints = orderCount * TIER_CONFIG.pointsPerOrder;
  const amountPoints = Math.floor(totalAmount / TIER_CONFIG.tomanPerPoint);
  const points = orderPoints + amountPoints;

  let level;
  let nextLevel;
  if (points >= TIER_LEVEL_GOLD.min) {
    level = TIER_LEVEL_GOLD;
    nextLevel = null;
  } else if (points >= TIER_LEVEL_PRO.min) {
    level = TIER_LEVEL_PRO;
    nextLevel = NEXT_TIER_GOLD;
  } else if (points >= TIER_LEVEL_VIP.min) {
    level = TIER_LEVEL_VIP;
    nextLevel = NEXT_TIER_PRO;
  } else {
    level = TIER_LEVEL_NONE;
    nextLevel = NEXT_TIER_VIP;
  }

  const remaining = nextLevel ? Math.max(0, nextLevel.min - points) : 0;

  let progressPct = 100;
  if (nextLevel) {
    const span = Math.max(1, nextLevel.min - level.min);
    progressPct = Math.max(0, Math.min(100, Math.round(((points - level.min) / span) * 100)));
  }

  return new CustomerTierResult(
    level,
    nextLevel,
    orderCount,
    totalAmount,
    orderPoints,
    amountPoints,
    points,
    remaining,
    progressPct
  );
}

let svgUidSeq = 0;

/**
 * رندر نشان SVG با گرادیانت اختصاصی برای هر سطح:
 * - Gold: تاج طلایی با درخشش
 * - Pro: الماس آبی
 * - VIP: ستارهٔ نقره‌ای
 * - none: نشان ساده و خنثی (بدون ستاره یا تاج)
 */
export function renderTierSvg(tierId, sizePx = 18) {
  svgUidSeq += 1;
  const uidSuffix = `t${svgUidSeq}`;
  const sz = Math.max(14, Math.min(40, Number(sizePx) || 18));

  if (tierId === 'Gold') {
    return `<svg class="tier-svg tier-svg-gold" viewBox="0 0 28 28" width="${sz}" height="${sz}" aria-hidden="true"><defs><linearGradient id="tg_${uidSuffix}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FFF5B8"/><stop offset="45%" stop-color="#F2C14E"/><stop offset="80%" stop-color="#C98A1C"/><stop offset="100%" stop-color="#FFE680"/></linearGradient><linearGradient id="tg2_${uidSuffix}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#FFFDF0" stop-opacity="0.95"/><stop offset="100%" stop-color="#F6B93B" stop-opacity="0.25"/></linearGradient></defs><path d="M3.5 20.5L5.2 9.2L10.4 13.8L14 6.2L17.6 13.8L22.8 9.2L24.5 20.5H3.5Z" fill="url(#tg_${uidSuffix})" stroke="#8C5B08" stroke-width="1.2" stroke-linejoin="round"/><rect x="4.5" y="21.5" width="19" height="2.6" rx="1.3" fill="url(#tg_${uidSuffix})" stroke="#8C5B08" stroke-width="0.9"/><circle cx="14" cy="4.6" r="1.7" fill="#FFF4B0" stroke="#A16B0B" stroke-width="0.8"/><circle cx="4.8" cy="8.2" r="1.4" fill="#FFE68A" stroke="#A16B0B" stroke-width="0.7"/><circle cx="23.2" cy="8.2" r="1.4" fill="#FFE68A" stroke="#A16B0B" stroke-width="0.7"/><path d="M10.8 17.5L14 11.5L17.2 17.5Z" fill="url(#tg2_${uidSuffix})"/></svg>`;
  }

  if (tierId === 'Pro') {
    return `<svg class="tier-svg tier-svg-pro" viewBox="0 0 28 28" width="${sz}" height="${sz}" aria-hidden="true"><defs><linearGradient id="tp_${uidSuffix}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#BAE6FD"/><stop offset="48%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#1D4ED8"/></linearGradient><linearGradient id="tp2_${uidSuffix}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.75"/><stop offset="100%" stop-color="#0284C7" stop-opacity="0.15"/></linearGradient></defs><polygon points="8.5,5 19.5,5 25,11.5 14,24 3,11.5" fill="url(#tp_${uidSuffix})" stroke="#1E3A8A" stroke-width="1.2" stroke-linejoin="round"/><polygon points="8.5,5 19.5,5 17.2,11.5 10.8,11.5" fill="url(#tp2_${uidSuffix})"/><polyline points="3,11.5 25,11.5" fill="none" stroke="#E0F2FE" stroke-width="1" stroke-opacity="0.85"/><polyline points="10.8,11.5 14,24 17.2,11.5" fill="none" stroke="#E0F2FE" stroke-width="0.9" stroke-opacity="0.75"/></svg>`;
  }

  if (tierId === 'VIP') {
    // VIP: ستاره نقره‌ای با گرادیانت
    return `<svg class="tier-svg tier-svg-vip" viewBox="0 0 28 28" width="${sz}" height="${sz}" aria-hidden="true"><defs><linearGradient id="tv_${uidSuffix}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="45%" stop-color="#D1D5DB"/><stop offset="85%" stop-color="#9CA3AF"/><stop offset="100%" stop-color="#F3F4F6"/></linearGradient></defs><polygon points="14,3.2 17.1,9.7 24.3,10.7 19.1,15.7 20.4,22.8 14,19.4 7.6,22.8 8.9,15.7 3.7,10.7 10.9,9.7" fill="url(#tv_${uidSuffix})" stroke="#4B5563" stroke-width="1.2" stroke-linejoin="round"/><polygon points="14,6.4 15.8,10.3 20.1,10.9 14,14.2" fill="#FFFFFF" fill-opacity="0.55"/></svg>`;
  }

  // none: دایره خنثی و ساده (بدون نشان VIP)
  return `<svg class="tier-svg tier-svg-none" viewBox="0 0 28 28" width="${sz}" height="${sz}" aria-hidden="true"><circle cx="14" cy="14" r="7.5" fill="none" stroke="#9CA3AF" stroke-width="2"/><circle cx="14" cy="14" r="2.5" fill="#9CA3AF"/></svg>`;
}

/**
 * رندر دکمه نشان سطح قابل کلیک (با کلیک جزئیات فرمول امتیاز نمایش داده می‌شود)
 */
export function renderTierBadgeButton(tierInfo, { compact = false, showPoints = false, customerName = '' } = {}) {
  const info = tierInfo?.tier ? tierInfo : calculateCustomerTier(tierInfo || {});
  const displayLabel = info.label || (info.tier === 'none' ? 'بدون سطح' : info.tier);
  const titleText = info.tier === 'none' ? 'بدون سطح' : `سطح ${displayLabel}`;
  const cls = `tier-badge-btn tier-${info.tier.toLowerCase()} ${compact ? 'is-compact' : ''}`;
  return `<button type="button" class="${cls}" data-tier-breakdown="1" data-tb-tier="${esc(info.tier)}" data-tb-orders="${esc(String(info.orderCount))}" data-tb-amount="${esc(String(info.totalAmount))}" data-tb-op="${esc(String(info.orderPoints))}" data-tb-ap="${esc(String(info.amountPoints))}" data-tb-pts="${esc(String(info.points))}" data-tb-next="${esc(info.isMaxTier ? '' : info.nextTier.name)}" data-tb-rem="${esc(String(info.nextTier?.remaining || 0))}" data-tb-pct="${esc(String(info.progressPct))}" data-tb-name="${esc(customerName)}" title="مشاهده جزئیات امتیاز و ${esc(titleText)}" aria-label="${esc(titleText)} با ${faNumber(info.points)} امتیاز — کلیک برای جزئیات">${renderTierSvg(info.tier, compact ? 15 : 18)}<span class="tier-badge-txt">${esc(displayLabel)}</span>${showPoints ? `<span class="tier-badge-pts">${faNumber(info.points)}</span>` : ''}</button>`;
}

/**
 * نوار پیشرفت تا سطح بعدی برای نمایش در پروفایل مشتری و جزئیات امتیاز
 */
export function renderTierProgressBarHtml(tierInfo) {
  const info = tierInfo?.tier ? tierInfo : calculateCustomerTier(tierInfo || {});
  const pct = Math.max(0, Math.min(100, Number(info.progressPct) || 0));
  const labelText = info.isMaxTier
    ? 'در بالاترین سطح باشگاه (Gold) قرار دارد'
    : `${faNumber(info.nextTier.remaining)} امتیاز تا سطح ${esc(info.nextTier.name)} (${faNumber(info.points)} از ${faNumber(info.nextTier.min)})`;

  return `
    <div class="tier-progress-wrap tier-prog-${info.tier.toLowerCase()}">
      <div class="tier-progress-head">
        <span>${labelText}</span>
        <strong>${faNumber(pct)}٪</strong>
      </div>
      <progress class="tier-progress-bar" max="100" value="${pct}"></progress>
    </div>
  `;
}

let breakdownDialogEl = null;

function closeTierBreakdownPopover() {
  if (breakdownDialogEl?.open) {
    breakdownDialogEl.close();
  }
}

/**
 * نمایش پنجره کوچک و تمیز جزئیات امتیاز هنگام کلیک روی هر نشان سطح در کل سامانه
 * (روی Top Layer باز می‌شود تا حتی روی مودال‌های باز مانند پروفایل و فرم سفارش هم دیده شود)
 */
function showTierBreakdownCard(dataset) {
  if (!breakdownDialogEl) {
    breakdownDialogEl = document.createElement('dialog');
    breakdownDialogEl.id = 'tier-breakdown-dialog';
    breakdownDialogEl.className = 'tier-bd-dialog';
    breakdownDialogEl.setAttribute('aria-label', 'جزئیات امتیاز و سطح مشتری');
    breakdownDialogEl.addEventListener('click', (e) => {
      if (e.target === breakdownDialogEl || e.target.closest('#tier-bd-close')) {
        closeTierBreakdownPopover();
      }
    });
    document.body.appendChild(breakdownDialogEl);
  }

  const orderCount = Number(dataset.tbOrders) || 0;
  const totalAmount = Number(dataset.tbAmount) || 0;
  const info = calculateCustomerTier({ orderCount, totalAmount });
  const name = dataset.tbName || '';
  const headingText = info.tier === 'none' ? 'بدون سطح' : `سطح ${esc(info.label || info.tier)}`;

  breakdownDialogEl.innerHTML = `
    <div class="tier-bd-card tier-bd-${info.tier.toLowerCase()}">
      <div class="tier-bd-head">
        <div class="tier-bd-title">
          ${renderTierSvg(info.tier, 28)}
          <div>
            <strong>${headingText} · ${faNumber(info.points)} امتیاز</strong>
            ${name ? `<div class="small muted">${esc(name)}</div>` : ''}
          </div>
        </div>
        <button type="button" class="icon-btn" id="tier-bd-close" aria-label="بستن جزئیات امتیاز">✕</button>
      </div>

      <div class="tier-bd-rows">
        <div class="tier-bd-row">
          <span>🛍️ تعداد خرید ثبت‌شده (غیرلغو) × ${faNumber(TIER_CONFIG.pointsPerOrder)}</span>
          <strong>${faNumber(info.orderCount)} × ${faNumber(TIER_CONFIG.pointsPerOrder)} = ${faNumber(info.orderPoints)} امتیاز</strong>
        </div>
        <div class="tier-bd-row">
          <span>💳 مجموع مبلغ خرید (هر ۱ میلیون = ۱ امتیاز)</span>
          <strong>${formatToman(info.totalAmount)} ← ${faNumber(info.amountPoints)} امتیاز</strong>
        </div>
        <div class="tier-bd-row is-total">
          <span>🏆 جمع کل امتیاز</span>
          <strong>${faNumber(info.points)} امتیاز</strong>
        </div>
      </div>

      ${renderTierProgressBarHtml(info)}

      <div class="tier-bd-legend">
        <span>بدون سطح: ${faNumber(TIER_LEVEL_NONE.min)} تا ${faNumber(TIER_LEVEL_NONE.max)}</span>
        <span>VIP: ${faNumber(TIER_LEVEL_VIP.min)} تا ${faNumber(TIER_LEVEL_VIP.max)}</span>
        <span>Pro: ${faNumber(TIER_LEVEL_PRO.min)} تا ${faNumber(TIER_LEVEL_PRO.max)}</span>
        <span>Gold: بالای ${faNumber(TIER_LEVEL_PRO.max)}</span>
      </div>
    </div>
  `;

  if (!breakdownDialogEl.open) {
    breakdownDialogEl.showModal();
  }
}

let globalTierListenerBound = false;

/**
 * نصب شنونده سراسری برای کلیک روی هر نشان سطح در کل برنامه (حتی داخل dialogها)
 */
export function bindGlobalTierBadgeHandler() {
  if (globalTierListenerBound) return;
  globalTierListenerBound = true;

  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-tier-breakdown]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    showTierBreakdownCard(btn.dataset);
  });
}
