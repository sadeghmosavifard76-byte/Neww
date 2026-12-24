import { sessionStore } from '../core/security.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

export const UI_VIEWS = Object.freeze([
  'سراسری',
  'سفارش‌ها',
  'مشتریان',
  'CRM',
  'بسته‌بندی',
  'ارسال و پست',
  'حسابداری',
  'ابزارها',
  'پشتیبان و سرور',
  'پیامک',
  'ورود',
]);

export const UI_ACTIONS = Object.freeze([
  'خطای اجرا',
  'وعده مدیریت‌نشده',
  'ذخیره سفارش',
  'ویرایش سفارش',
  'لغو سفارش',
  'ثبت مشتری',
  'ثبت تماس',
  'ثبت بارکد',
  'چاپ و خروجی',
  'ایمپورت داده',
  'همگام‌سازی',
  'پشتیبان‌گیری',
  'ارسال پیامک',
  'ارسال گروهی',
  'ثبت سند حسابداری',
  'ورود به سرور',
]);

const VIEW_SET = new Set(UI_VIEWS);
const ACTION_SET = new Set(UI_ACTIONS);
const MAX_BATCH = 50;
const MAX_QUEUE = 200;
const MAX_ERR_LEN = 120;
const GLOBAL_ERR_PER_MIN = 5;

const queue = [];
const globalErrTimes = [];
let storeRef = null;
let flushTimer = null;
let installed = false;
let flushing = false;

export function sanitizeTelemetryError(err) {
  const raw = typeof err === 'string' ? err : err?.code || err?.name || err?.message || '';
  return String(raw)
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/[0-9۰-۹٠-٩]{7,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERR_LEN);
}

function canSend() {
  if (!sessionStore.isAuthenticated()) return false;
  const mode = storeRef?.getState?.()?.settings?.backendMode;
  return mode === 'rest';
}

export function reportUiEvent({ view, action, ok = true, error = '', ms = 0 } = {}) {
  if (!VIEW_SET.has(view) || !ACTION_SET.has(action)) return false;
  if (queue.length >= MAX_QUEUE) queue.shift();
  const dur = Number.isFinite(Number(ms)) ? Math.max(0, Math.min(600000, Math.round(Number(ms)))) : 0;
  queue.push({
    view,
    action,
    ok: ok !== false,
    error: ok === false ? sanitizeTelemetryError(error) : '',
    ms: dur,
  });
  return true;
}

export async function flushUiEvents({ useBeacon = false, fetchImpl = globalThis.fetch } = {}) {
  if (flushing || !queue.length || !canSend()) return 0;
  const token = sessionStore.getToken();
  if (!token || typeof fetchImpl !== 'function') return 0;
  const batch = queue.splice(0, MAX_BATCH);
  const url = `${resolveServerApiBase(storeRef)}/supervisor/client-events`;
  flushing = true;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ events: batch }),
      keepalive: Boolean(useBeacon),
    });
    if (res && res.ok === false && (res.status >= 500 || res.status === 429)) {
      queue.unshift(...batch);
      if (queue.length > MAX_QUEUE) queue.length = MAX_QUEUE;
      return 0;
    }
    return batch.length;
  } catch {
    queue.unshift(...batch);
    if (queue.length > MAX_QUEUE) queue.length = MAX_QUEUE;
    return 0;
  } finally {
    flushing = false;
  }
}

export function trackAction(view, action, fn) {
  if (typeof fn !== 'function') return undefined;
  const t0 = Date.now();
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.then(
        (res) => {
          reportUiEvent({ view, action, ok: true, ms: Date.now() - t0 });
          return res;
        },
        (err) => {
          reportUiEvent({ view, action, ok: false, error: err, ms: Date.now() - t0 });
          throw err;
        }
      );
    }
    reportUiEvent({ view, action, ok: true, ms: Date.now() - t0 });
    return out;
  } catch (err) {
    reportUiEvent({ view, action, ok: false, error: err, ms: Date.now() - t0 });
    throw err;
  }
}

function recordGlobalError(action, code) {
  const now = Date.now();
  while (globalErrTimes.length && now - globalErrTimes[0] >= 60_000) globalErrTimes.shift();
  if (globalErrTimes.length >= GLOBAL_ERR_PER_MIN) return false;
  globalErrTimes.push(now);
  return reportUiEvent({ view: 'سراسری', action, ok: false, error: code, ms: 0 });
}

export function initUiTelemetry(store) {
  storeRef = store || storeRef;
  if (installed) return;
  installed = true;
  if (typeof window !== 'undefined') {
    window.addEventListener('error', (ev) => {
      const code = ev?.error?.name || 'Error';
      recordGlobalError('خطای اجرا', code);
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const code = ev?.reason?.name || 'UnhandledRejection';
      recordGlobalError('وعده مدیریت‌نشده', code);
    });
    window.addEventListener('pagehide', () => { flushUiEvents({ useBeacon: true }); });
    window.addEventListener('beforeunload', () => { flushUiEvents({ useBeacon: true }); });
  }
  if (typeof setInterval === 'function' && !flushTimer) {
    flushTimer = setInterval(() => { flushUiEvents(); }, 30_000);
    flushTimer?.unref?.();
  }
}

export function _getTelemetryQueueForTest() {
  return queue.slice();
}

export function _resetTelemetryForTest(store = null) {
  queue.length = 0;
  globalErrTimes.length = 0;
  storeRef = store;
}
