/**
 * رابط‌های کمکی UI برای انتخاب شرکت ارسال و دکمه رهگیری هوشمند
 */

import { esc, safeUrl } from '../core/security.js';
import {
  getEnabledCarriers,
  getCarrierById,
  buildTrackingUrl,
} from '../core/carriers.js';
import { showToast } from './feedback.js';

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !globalThis.__empTrackCopyBound) {
  globalThis.__empTrackCopyBound = true;
  document.addEventListener('click', (ev) => {
    const el = ev.target?.closest?.('a[data-track-copy], button[data-track-only-copy]');
    if (!el) return;
    const code = el.dataset.trackOnlyCopy || el.dataset.trackCopy || '';
    const carrier = el.dataset.trackCarrier || 'شرکت ارسال';
    if (!code) return;
    try {
      navigator.clipboard?.writeText(code);
    } catch {
      /* ignore clipboard restrictions */
    }
    showToast(
      el.dataset.trackOnlyCopy
        ? `کد رهگیری (${code}) کپی شد.`
        : `کد رهگیری کپی شد — در صفحه ${carrier} جای‌گذاری کنید.`,
      'info'
    );
  });
}

export function buildCarrierOptionsHtml(selectedId = 'post', customOrSettings = null, { includeEmpty = false, emptyLabel = 'انتخاب شرکت حمل', withIcon = true } = {}) {
  const carriers = getEnabledCarriers(customOrSettings);
  const sel = String(selectedId || (includeEmpty ? '' : 'post'));
  const opts = [];
  if (includeEmpty) {
    opts.push(`<option value="" ${!sel ? 'selected' : ''}>${esc(emptyLabel)}</option>`);
  }
  const fmtLabel = (c) => (withIcon ? `${esc(c.icon || '🚚')} ${esc(c.label)}` : esc(c.label));
  for (const c of carriers) {
    opts.push(
      `<option value="${esc(c.id)}" ${sel === c.id ? 'selected' : ''}>${fmtLabel(c)}</option>`
    );
  }
  if (sel && !carriers.some((c) => c.id === sel)) {
    const fallback = getCarrierById(sel, customOrSettings);
    if (fallback && fallback.id === sel) {
      opts.push(`<option value="${esc(fallback.id)}" selected>${fmtLabel(fallback)}</option>`);
    }
  }
  return opts.join('');
}

export function renderTrackingButtonHtml(
  carrierId,
  code,
  customOrSettings = null,
  { cls = 'btn btn-sm', compact = false } = {}
) {
  const info = buildTrackingUrl(carrierId, code, customOrSettings);
  const c = info.carrier;
  const labelText = compact
    ? `${c.icon || '🔎'} ${c.shortLabel || c.label}`
    : `${c.icon || '🔎'} رهگیری در ${c.shortLabel || c.label}`;

  if (info.url) {
    const safeHref = safeUrl(info.url);
    return `<a class="${esc(cls)}" href="${safeHref}" target="_blank" rel="noopener noreferrer" data-track-copy="${info.copyRequired ? esc(info.normalizedCode) : ''}" data-track-carrier="${esc(c.shortLabel || c.label)}">${esc(labelText)} ↗</a>`;
  }

  return `<button type="button" class="${esc(cls)}" data-track-only-copy="${esc(info.normalizedCode)}" data-track-carrier="${esc(c.shortLabel || c.label)}">📋 کپی کد (${esc(c.shortLabel || c.label)})</button>`;
}

export function renderCarrierBadgeHtml(carrierId, customOrSettings = null) {
  const c = getCarrierById(carrierId, customOrSettings);
  return `<span class="pill pill-info carrier-pill">${esc(c.icon || '🚚')} ${esc(c.shortLabel || c.label)}</span>`;
}
