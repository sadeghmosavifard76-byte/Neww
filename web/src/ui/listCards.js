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
