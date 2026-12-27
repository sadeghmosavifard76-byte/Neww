/**
 * مدیر toast جمع‌وجور و تجمیع‌کننده (Lazy-loaded توسط feedback.js)
 * - حداکثر ۲ خط، ارتفاع ≤ ۵۲px، حداکثر ۳ هم‌زمان
 * - تجمیع اعلان‌های هم‌نوع (مثلاً «۴ سفارش جدید»)
 * - بسته شدن خودکار ۴ ثانیه (خطا ۷ ثانیه)
 * - بستن فوری با ضربه یا کشیدن (swipe)
 */
import { toFaDigits } from '../core/jalali.js';

export const TOAST_MAX_VISIBLE = 3;
export const TOAST_DEFAULT_MS = 4000;
export const TOAST_ERROR_MS = 7000;

export function resolveToastDuration(tone, explicitMs) {
  if (typeof explicitMs === 'number' && Number.isFinite(explicitMs) && explicitMs > 0) return explicitMs;
  return tone === 'bad' || tone === 'error' ? TOAST_ERROR_MS : TOAST_DEFAULT_MS;
}

/** استخراج کلید و برچسب پایه برای تجمیع اعلان‌های هم‌نوع */
export function resolveToastGroup(message, tone = 'default') {
  const raw = String(message ?? '').replace(/\s+/g, ' ').trim();
  const safeTone = String(tone || 'default');
  if (/سفارش\s*جدید/.test(raw)) return { key: `${safeTone}:new_order`, base: 'سفارش جدید' };
  if (/پیام\s*جدید/.test(raw)) return { key: `${safeTone}:new_msg`, base: 'پیام جدید' };
  if (/تماس\s*(ورودی|از\s*دست\s*رفته)/.test(raw)) return { key: `${safeTone}:call`, base: 'تماس جدید' };
  if (/پرداخت|تسویه|واریز/.test(raw) && raw.length <= 42) return { key: `${safeTone}:payment`, base: 'رویداد پرداخت' };
  if (/بارکد/.test(raw) && raw.length <= 42) return { key: `${safeTone}:barcode`, base: 'ثبت بارکد' };
  if (/ذخیره\s*شد/.test(raw) && raw.length <= 32) return { key: `${safeTone}:saved`, base: 'مورد ذخیره شد' };
  return { key: `${safeTone}:txt:${raw}`, base: raw };
}

export function formatAggregatedToastText(group, count) {
  const n = Math.max(1, Number(count) || 1);
  if (n <= 1) return group.raw || group.base;
  return `${toFaDigits(n)} ${group.base}`;
}

/** منطق خالص تجمیع و سقف ۳ هم‌زمان (قابل تست واحد بدون DOM) */
export function createToastAggregator({ maxVisible = TOAST_MAX_VISIBLE } = {}) {
  const active = []; // [{ key, base, raw, tone, count, expiresAt, id }]
  let seq = 0;

  function push(message, tone = 'default', nowMs = Date.now(), durationMs) {
    const raw = String(message ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) return { action: 'ignore', items: active };
    const safeTone = String(tone || 'default');
    const ttl = resolveToastDuration(safeTone, durationMs);
    const grp = resolveToastGroup(raw, safeTone);

    const existing = active.find((it) => it.key === grp.key && it.expiresAt > nowMs);
    if (existing) {
      existing.count += 1;
      existing.expiresAt = nowMs + ttl;
      existing.text = formatAggregatedToastText({ ...grp, raw }, existing.count);
      return { action: 'update', item: { ...existing }, ttl, items: [...active] };
    }

    let evicted = null;
    while (active.length >= maxVisible) {
      const idx = active.findIndex((it) => it.tone !== 'bad' && it.tone !== 'error');
      evicted = active.splice(idx >= 0 ? idx : 0, 1)[0];
    }

    seq += 1;
    const item = {
      id: seq,
      key: grp.key,
      base: grp.base,
      raw,
      tone: safeTone,
      count: 1,
      text: raw,
      expiresAt: nowMs + ttl,
    };
    active.push(item);
    return { action: 'add', item: { ...item }, evicted, ttl, items: [...active] };
  }

  function remove(id) {
    const idx = active.findIndex((it) => it.id === id);
    if (idx >= 0) active.splice(idx, 1);
  }

  function list() {
    return [...active];
  }

  return { push, remove, list };
}

const domAgg = createToastAggregator({ maxVisible: TOAST_MAX_VISIBLE });
const domNodes = new Map(); // id -> { el, timer }

function dismissDomToast(id) {
  const entry = domNodes.get(id);
  if (!entry) return;
  domNodes.delete(id);
  clearTimeout(entry.timer);
  domAgg.remove(id);
  entry.el.classList.add('is-leaving');
  setTimeout(() => entry.el.remove(), 140);
}

function attachSwipeDismiss(el, id) {
  let startX = 0;
  let moved = false;
  el.addEventListener('pointerdown', (e) => {
    startX = e.clientX;
    moved = false;
  });
  el.addEventListener('pointermove', (e) => {
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 12) {
      moved = true;
      el.style.transform = `translateX(${dx}px)`;
      el.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / 140));
    }
  });
  el.addEventListener('pointerup', (e) => {
    const dx = e.clientX - startX;
    if (!moved || Math.abs(dx) > 48) {
      dismissDomToast(id);
    } else {
      el.style.transform = '';
      el.style.opacity = '';
    }
  });
  el.addEventListener('pointercancel', () => {
    el.style.transform = '';
    el.style.opacity = '';
  });
}

export function pushToast(message, tone = 'default', durationMs) {
  if (typeof document === 'undefined') return;
  const stack = document.getElementById('toast-stack');
  if (!stack) return;

  const res = domAgg.push(message, tone, Date.now(), durationMs);
  if (res.action === 'ignore') return;

  if (res.evicted) dismissDomToast(res.evicted.id);

  if (res.action === 'update') {
    const entry = domNodes.get(res.item.id);
    if (entry) {
      entry.el.textContent = res.item.text;
      entry.el.setAttribute('title', res.item.text);
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => dismissDomToast(res.item.id), res.ttl);
      return;
    }
  }

  const el = document.createElement('div');
  el.className = `toast ${res.item.tone}`;
  el.setAttribute('role', res.item.tone === 'bad' ? 'alert' : 'status');
  el.setAttribute('title', res.item.text);
  el.textContent = res.item.text;
  attachSwipeDismiss(el, res.item.id);
  stack.appendChild(el);
  const timer = setTimeout(() => dismissDomToast(res.item.id), res.ttl);
  domNodes.set(res.item.id, { el, timer });
}
