/**
 * کامپوننت مشترک نمای کارتی / فهرستی (Unified View Switcher + Shared Entity Card)
 *
 * ویژگی‌ها:
 * - دکمهٔ یکسان تغییر نما («کارت» / «فهرست») برای همهٔ بخش‌های دارای لیست
 * - ذخیرهٔ انتخاب کاربر در localStorage به تفکیک هر بخش
 * - پیش‌فرض کارتی در موبایل (عرض کمتر یا مساوی ۷۶۸ پیکسل) در صورت عدم انتخاب قبلی
 * - سازندهٔ کارت مشترک برگرفته از طراحی نسخهٔ قدیمی (خط رنگی کنار کارت، هدر تمیز، کادر محصول، ردیف مالی و اکشن‌ها)
 */

import { esc, safeJsonParse } from '../core/security.js';
import { formatCodeFa, formatPhoneFa, toFaDigits, toLatinDigits } from '../core/jalali.js';

const VIEW_PREF_KEY = 'emperor_view_pref_v1';

function readPrefs() {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_PREF_KEY);
    if (!raw) return {};
    const parsed = safeJsonParse(raw, {});
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePrefs(map) {
  try {
    globalThis.localStorage?.setItem(VIEW_PREF_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function isMobileViewport() {
  return typeof window !== 'undefined' && Number(window.innerWidth) > 0 && window.innerWidth <= 768;
}

/**
 * دریافت نمای فعال بخش ('c' = کارتی، 'r' = فهرستی)
 * اگر کاربر قبلاً انتخاب کرده باشد همان حفظ می‌شود؛ در غیر این صورت در موبایل همیشه 'c' است.
 */
export function getSavedViewMode(sectionKey, desktopDefault = 'c') {
  const prefs = readPrefs();
  const saved = prefs[sectionKey];
  if (saved === 'c' || saved === 'r') return saved;
  if (isMobileViewport()) return 'c';
  return desktopDefault === 'r' ? 'r' : 'c';
}

export function setSavedViewMode(sectionKey, mode) {
  const normalized = mode === 'r' ? 'r' : 'c';
  const prefs = readPrefs();
  prefs[sectionKey] = normalized;
  writePrefs(prefs);
  return normalized;
}

/**
 * دکمهٔ یکسان تغییر نمای کارت / فهرست
 */
export function renderViewToggleHtml(sectionKey, currentMode) {
  const isCard = currentMode !== 'r';
  return `
    <div class="u-view-toggle" role="group" aria-label="تغییر نمای نمایش" data-view-toggle-group="${esc(sectionKey)}">
      <button type="button" class="u-vt-btn ${isCard ? 'active' : ''}" data-view-toggle="${esc(sectionKey)}" data-vm="c" aria-pressed="${isCard ? 'true' : 'false'}">
        <span aria-hidden="true">🃏</span>
        <span>کارت</span>
      </button>
      <button type="button" class="u-vt-btn ${!isCard ? 'active' : ''}" data-view-toggle="${esc(sectionKey)}" data-vm="r" aria-pressed="${!isCard ? 'true' : 'false'}">
        <span aria-hidden="true">☰</span>
        <span>فهرست</span>
      </button>
    </div>
  `;
}

/**
 * اتصال رویداد تغییر نما در یک بخش
 */
export function bindViewToggleEvents(root, sectionKey, onChange) {
  if (!root) return;
  root.querySelectorAll(`[data-view-toggle="${sectionKey}"]`).forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = setSavedViewMode(sectionKey, btn.dataset.vm);
      onChange?.(next);
    });
  });
}

/**
 * سازندهٔ کارت مشترک همهٔ لیست‌ها (برگرفته از ساختار .oc در نسخه قدیمی + استانداردهای ریسپانسیو موبایل)
 *
 * @param {object} cfg
 * @param {'ok'|'warn'|'bad'|'info'|'gold'|'muted'} [cfg.tone]
 * @param {string} [cfg.classes]
 * @param {string} [cfg.attrs] - ویژگی‌های امن HTML مانند data-open-profile="..."
 * @param {string} [cfg.codeHtml] - برچسب شماره کد (مثلاً #۱۰۲۵)
 * @param {string} [cfg.leadingHtml] - المان ابتدای هدر (مثلاً چک‌باکس یا آواتار)
 * @param {string} cfg.titleHtml - عنوان اصلی (HTML امن‌شده)
 * @param {string} [cfg.badgeHtml] - نشان کنار عنوان (مثلاً نشان سطح Gold/Pro/VIP)
 * @param {string} [cfg.statusHtml] - پیل وضعیت سمت چپ هدر
 * @param {string[]} [cfg.metaItems] - لیست رشته‌های HTML برای خط متا
 * @param {string} [cfg.highlightHtml] - کادر برجسته محصول / موضوع (مثل .oc-p در old)
 * @param {string} [cfg.financeHtml] - ردیف مبلغ، بیعانه، مانده و وضعیت تسویه (مثل .oc-v در old)
 * @param {string} [cfg.stripHtml] - نوار رهگیری / بارکد / یادداشت (مثل .oc-r در old)
 * @param {string} [cfg.bodyHtml] - محتوای اضافی وسط کارت
 * @param {string} [cfg.actionsHtml] - دکمه‌های عملیات پایین کارت (مثل .oc-a در old)
 */
export function renderEntityCard({
  tone = 'muted',
  classes = '',
  attrs = '',
  codeHtml = '',
  leadingHtml = '',
  titleHtml = '',
  badgeHtml = '',
  statusHtml = '',
  metaItems = [],
  highlightHtml = '',
  financeHtml = '',
  stripHtml = '',
  bodyHtml = '',
  actionsHtml = '',
} = {}) {
  const safeTone = tone === 'ok' || tone === 'warn' || tone === 'bad' || tone === 'info' || tone === 'gold' ? tone : 'muted';
  let metaHtml = '';
  if (metaItems && metaItems.length) {
    let first = true;
    for (let i = 0; i < metaItems.length; i += 1) {
      const m = metaItems[i];
      if (!m) continue;
      if (!first) metaHtml += '<span class="u-meta-dot" aria-hidden="true">·</span>';
      metaHtml += `<span class="u-meta-item">${m}</span>`;
      first = false;
    }
    if (metaHtml) metaHtml = `<div class="u-card-meta">${metaHtml}</div>`;
  }

  return `<article class="u-card tone-${safeTone} ${classes}" ${attrs}><div class="u-card-head"><div class="u-card-head-main">${leadingHtml}${codeHtml}<div class="u-card-title-wrap"><span class="u-card-title">${titleHtml}</span>${badgeHtml}</div></div>${statusHtml ? `<div class="u-card-status">${statusHtml}</div>` : ''}</div>${metaHtml}${highlightHtml ? `<div class="u-card-highlight">${highlightHtml}</div>` : ''}${financeHtml ? `<div class="u-card-fin">${financeHtml}</div>` : ''}${stripHtml ? `<div class="u-card-strip">${stripHtml}</div>` : ''}${bodyHtml}${actionsHtml ? `<div class="u-card-actions">${actionsHtml}</div>` : ''}</article>`;
}

/**
 * دکمهٔ باز و بسته‌شدن کشویی جزئیات داخل هر کارت (فقط با کلاس CSS بدون استایل خطی)
 */
export function renderDetailsSummaryHtml(closedLabel = 'نمایش جزئیات ▾', openLabel = 'بستن جزئیات ▴') {
  return `<summary class="op-details-sum"><span class="op-sum-closed">${esc(closedLabel)}</span><span class="op-sum-open">${esc(openLabel)}</span></summary>`;
}

/**
 * نوار بالای لیست کارت‌ها برای باز کردن همه یا بستن همه‌ی جزئیات کشویی
 */
export function renderBulkDetailsBarHtml(prefix, { label = 'جزئیات زیر کارت‌ها', allOpen = false } = {}) {
  const safePrefix = esc(prefix);
  return `
    <div class="op-bulk-acc-bar" role="group" aria-label="${esc(label)}">
      <span class="op-bulk-acc-lbl small muted">${esc(label)}:</span>
      <div class="op-bulk-acc-actions">
        <button type="button" class="btn btn-sm op-bulk-acc-btn ${allOpen ? 'btn-gold' : ''}" id="${safePrefix}-expand-all" data-acc-expand="${safePrefix}" aria-pressed="${allOpen ? 'true' : 'false'}">▾ باز کردن همه</button>
        <button type="button" class="btn btn-sm op-bulk-acc-btn ${!allOpen ? 'btn-gold' : ''}" id="${safePrefix}-collapse-all" data-acc-collapse="${safePrefix}" aria-pressed="${!allOpen ? 'true' : 'false'}">▴ بستن همه</button>
      </div>
    </div>
  `;
}

/**
 * اتصال رویدادهای باز/بستن همه روی details.op-details-acc داخل یک کانتینر کارت
 */
export function bindBulkDetailsBarEvents(root, prefix, containerSelector, onStateChange) {
  if (!root) return;
  const expandBtn = root.querySelector(`[data-acc-expand="${prefix}"]`);
  const collapseBtn = root.querySelector(`[data-acc-collapse="${prefix}"]`);
  const syncButtons = (isOpen) => {
    expandBtn?.classList.toggle('btn-gold', isOpen);
    expandBtn?.setAttribute('aria-pressed', String(isOpen));
    collapseBtn?.classList.toggle('btn-gold', !isOpen);
    collapseBtn?.setAttribute('aria-pressed', String(!isOpen));
  };
  const setAll = (isOpen) => {
    const box = root.querySelector(containerSelector);
    box?.querySelectorAll('details.op-details-acc').forEach((d) => {
      d.open = isOpen;
    });
    syncButtons(isOpen);
    if (typeof onStateChange === 'function') onStateChange(isOpen);
  };
  expandBtn?.addEventListener('click', () => setAll(true));
  collapseBtn?.addEventListener('click', () => setAll(false));
}

const REASON_TOKEN_RE =
  /(?<dt>(?<y>[0-9۰-۹٠-٩]{4})[\/\-](?<m>[0-9۰-۹٠-٩]{1,2})[\/\-](?<d>[0-9۰-۹٠-٩]{1,2})(?:\s+(?:ساعت\s*)?(?<hh>[0-9۰-۹٠-٩]{1,2}):(?<mm>[0-9۰-۹٠-٩]{1,2})(?::[0-9۰-۹٠-٩]{1,2})?)?)|(?<code>#(?:[0-9۰-۹٠-٩]+(?:[,٬][0-9۰-۹٠-٩]+)*))|(?<phone>(?:\+98|0098|98|0)[0-9۰-۹٠-٩](?:[\s\-]?[0-9۰-۹٠-٩]){9,11}|(?<![0-9۰-۹٠-٩])[0-9۰-۹٠-٩]{10,12}(?![0-9۰-۹٠-٩]))|(?<time>(?<![0-9۰-۹٠-٩:])([0-9۰-۹٠-٩]{1,2}):([0-9۰-۹٠-٩]{2})(?![0-9۰-۹٠-٩:]))/g;

function formatBidiToken(match) {
  const g = match.groups || {};
  if (g.dt) {
    const faY = toFaDigits(toLatinDigits(g.y));
    const faM = toFaDigits(toLatinDigits(g.m).padStart(2, '0'));
    const faD = toFaDigits(toLatinDigits(g.d).padStart(2, '0'));
    const dateHtml = `<bdi dir="ltr" class="bidi-num">${esc(`${faY}/${faM}/${faD}`)}</bdi>`;
    if (g.hh && g.mm) {
      const faHH = toFaDigits(toLatinDigits(g.hh).padStart(2, '0'));
      const faMM = toFaDigits(toLatinDigits(g.mm).padStart(2, '0'));
      return `${dateHtml} ساعت <bdi dir="ltr" class="bidi-num">${esc(`${faHH}:${faMM}`)}</bdi>`;
    }
    return dateHtml;
  }
  if (g.code) {
    const rawNum = g.code.slice(1);
    return `<bdi dir="ltr" class="bidi-code">#${esc(formatCodeFa(rawNum))}</bdi>`;
  }
  if (g.phone) {
    return `<bdi dir="ltr" class="bidi-phone">${esc(formatPhoneFa(g.phone))}</bdi>`;
  }
  if (g.time) {
    const parts = toLatinDigits(g.time).split(':');
    const faHH = toFaDigits(parts[0].padStart(2, '0'));
    const faMM = toFaDigits(parts[1]);
    return `<bdi dir="ltr" class="bidi-num">${esc(`${faHH}:${faMM}`)}</bdi>`;
  }
  return esc(match[0]);
}

/**
 * تبدیل متن علت به HTML امن با ایزوله‌سازی bidi برای تاریخ، ساعت، کد سفارش و شماره تلفن
 */
export function formatReasonRichHtml(rawText) {
  const str = String(rawText ?? '');
  if (!str) return '';
  let out = '';
  let lastIdx = 0;
  REASON_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = REASON_TOKEN_RE.exec(str)) !== null) {
    if (m.index > lastIdx) {
      out += esc(str.slice(lastIdx, m.index));
    }
    out += formatBidiToken(m);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    out += esc(str.slice(lastIdx));
  }
  return `<bdi class="op-reason-bdi">${out}</bdi>`;
}

export const REASON_LONG_THRESHOLD = 110;

/**
 * رندر کادر علت پیگیری در بالای کارت بدون بریدن با «…»؛
 * اگر متن بسیار بلند باشد (> ۱۱۰ حرف)، دکمه‌ی کوچک «بیشتر ▾» همان‌جا باز و بسته می‌شود.
 */
export function renderReasonBlockHtml(rawText, { longThreshold = REASON_LONG_THRESHOLD, expanded = false } = {}) {
  const str = String(rawText ?? '').trim();
  if (!str) return '';
  const isLong = str.length > longThreshold;
  const richHtml = formatReasonRichHtml(str);
  if (!isLong) {
    return `<div class="op-reason-line">${richHtml}</div>`;
  }
  return `<div class="op-reason-box is-long${expanded ? ' is-expanded' : ''}"><div class="op-reason-line">${richHtml}</div><button type="button" class="op-reason-more-btn" data-reason-toggle aria-expanded="${expanded ? 'true' : 'false'}"><span class="op-rm-closed">بیشتر ▾</span><span class="op-rm-open">کمتر ▴</span></button></div>`;
}

/**
 * اتصال رویداد باز و بسته شدن متن‌های بلند داخل کادر علت
 */
export function bindReasonToggleEvents(container) {
  if (!container || container.dataset.reasonToggleBound === '1') return;
  container.dataset.reasonToggleBound = '1';
  container.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-reason-toggle]') : null;
    if (!btn) return;
    e.stopPropagation();
    const box = btn.closest('.op-reason-box');
    if (!box) return;
    const next = box.classList.toggle('is-expanded');
    btn.setAttribute('aria-expanded', next ? 'true' : 'false');
  });
}
