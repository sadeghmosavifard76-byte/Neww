/**
 * پایشگر تنبل (lazy) درخواست‌های ورود دستگاه جدید برای نشست‌های فعال و مدیر.
 * هر ۱۵ ثانیه و هنگام باز شدن برنامه GET /api/v1/auth/session-requests را بررسی می‌کند.
 */
import { store } from '../core/store.js';
import { esc, sessionStore } from '../core/security.js';
import { faNumber, toFaDigits } from '../core/jalali.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { showToast, showBusy, hideBusy } from './feedback.js';

const POLL_EVERY_MS = 15_000;
const OVERLAY_ID = 'device-approval-overlay';

let started = false;
let checking = false;
let pendingList = [];
let renderedId = '';
let renderedCount = 0;

function resolveApiBase() {
  const raw = getActiveAdapter()?.baseUrl || store.getState()?.settings?.domesticBaseUrl || '/api/v1';
  return String(raw).replace(/\/+$/, '');
}

function isReady() {
  return (
    store.getState()?.settings?.backendMode === 'rest' &&
    sessionStore.isAuthenticated() &&
    (typeof navigator === 'undefined' || navigator.onLine !== false)
  );
}

function formatReqTime(ts) {
  const n = Number(ts || 0);
  if (!n) return '—';
  try {
    return new Date(n).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return toFaDigits(new Date(n).toISOString().slice(11, 16));
  }
}

function summarizeUa(ua) {
  const s = String(ua || '');
  if (!s) return 'نامشخص';
  const os = /Android/i.test(s)
    ? 'اندروید'
    : /iPhone|iPad|iOS/i.test(s)
      ? 'آیفون / iOS'
      : /Windows/i.test(s)
        ? 'ویندوز'
        : /Mac OS/i.test(s)
          ? 'مک'
          : /Linux/i.test(s)
            ? 'لینوکس'
            : 'دستگاه';
  const br = /Edg\//i.test(s)
    ? 'Edge'
    : /Chrome\//i.test(s)
      ? 'Chrome'
      : /Firefox\//i.test(s)
        ? 'Firefox'
        : /Safari\//i.test(s)
          ? 'Safari'
          : '';
  return br ? `${os} · ${br}` : os;
}

function removeOverlay() {
  const el = typeof document !== 'undefined' ? document.getElementById(OVERLAY_ID) : null;
  if (el) el.remove();
  renderedId = '';
  renderedCount = 0;
}

async function decideRequest(reqId, action, btn) {
  const token = sessionStore.getToken();
  if (!token) {
    removeOverlay();
    return;
  }
  const label = action === 'approve' ? 'در حال تأیید ورود…' : 'در حال رد درخواست…';
  showBusy(label, btn);
  try {
    const res = await fetch(
      `${resolveApiBase()}/auth/session-requests/${encodeURIComponent(reqId)}/${action}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
      }
    );
    if (res.status === 401) {
      pendingList = [];
      removeOverlay();
      sessionStore.clear('unauthorized');
      return;
    }
    if (res.status === 404) {
      showToast('این درخواست منقضی یا قبلاً رسیدگی شده است.', 'warn');
    } else if (!res.ok) {
      const json = await res.json().catch(() => null);
      showToast(json?.error || 'ثبت تصمیم انجام نشد؛ دوباره تلاش کنید.', 'bad');
      return;
    } else if (action === 'approve') {
      showToast('ورود دستگاه جدید تأیید شد، قدیمی‌ترین دستگاه خارج می‌شود', 'ok', 6000);
    } else {
      showToast('درخواست ورود دستگاه جدید رد شد.', 'warn');
    }
    pendingList = pendingList.filter((r) => r.id !== reqId);
    renderOverlay();
  } catch {
    showToast('اتصال به سرور برقرار نشد؛ دوباره تلاش کنید.', 'bad');
  } finally {
    hideBusy(btn);
  }
}

function renderOverlay() {
  if (typeof document === 'undefined') return;
  if (!pendingList.length || !sessionStore.isAuthenticated()) {
    removeOverlay();
    return;
  }
  const req = pendingList[0];
  if (renderedId === req.id && renderedCount === pendingList.length && document.getElementById(OVERLAY_ID)) {
    return;
  }
  renderedId = req.id;
  renderedCount = pendingList.length;

  let overlay = document.getElementById(OVERLAY_ID);
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.className = 'dev-appr-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'dev-appr-title');
    document.body.appendChild(overlay);
  }

  const extra = pendingList.length > 1
    ? `<span class="pill pill-warn">درخواست ۱ از ${faNumber(pendingList.length)}</span>`
    : '';
  const uaSummary = summarizeUa(req.ua);
  const rawUa = String(req.ua || '');

  overlay.innerHTML = `
    <div class="dev-appr-card">
      <div class="dev-appr-head">
        <span class="dev-appr-icon" aria-hidden="true">🛡️</span>
        <h2 id="dev-appr-title">دستگاه جدید می‌خواهد وارد حساب شود</h2>
        ${extra}
      </div>
      <div class="dev-appr-meta">
        <div class="dev-appr-row"><span>نام</span><strong>${esc(req.name || req.email || '—')}</strong></div>
        ${req.name && req.email ? `<div class="dev-appr-row"><span>حساب</span><span class="ltr">${esc(req.email)}</span></div>` : ''}
        <div class="dev-appr-row"><span>ساعت</span><strong>${esc(formatReqTime(req.createdAt))}</strong></div>
        <div class="dev-appr-row"><span>IP</span><strong class="ltr">${esc(req.ip || '—')}</strong></div>
        <div class="dev-appr-row"><span>نوع دستگاه</span><strong>${esc(uaSummary)}</strong></div>
        ${rawUa ? `<div class="dev-appr-ua ltr" title="${esc(rawUa)}">${esc(rawUa)}</div>` : ''}
      </div>
      <div class="dev-appr-code-box">
        <span class="small muted">کد ۶ رقمی تأیید</span>
        <div class="dev-appr-code ltr" data-dev-appr-code="1">${esc(String(req.code || '------'))}</div>
      </div>
      <div class="dev-appr-actions">
        <button type="button" class="btn btn-primary dev-appr-btn" data-dev-appr-act="approve">تأیید ورود</button>
        <button type="button" class="btn dev-appr-btn dev-appr-deny" data-dev-appr-act="deny">رد کردن</button>
      </div>
    </div>
  `;

  overlay.querySelector('[data-dev-appr-act="approve"]')?.addEventListener('click', (ev) => {
    decideRequest(req.id, 'approve', ev.currentTarget);
  });
  overlay.querySelector('[data-dev-appr-act="deny"]')?.addEventListener('click', (ev) => {
    decideRequest(req.id, 'deny', ev.currentTarget);
  });
}

export async function checkDeviceApprovalRequests() {
  if (!isReady() || checking) return;
  const token = sessionStore.getToken();
  if (!token) return;
  checking = true;
  try {
    const res = await fetch(`${resolveApiBase()}/auth/session-requests`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (res.status === 401) {
      pendingList = [];
      removeOverlay();
      sessionStore.clear('unauthorized');
      return;
    }
    if (!res.ok) return;
    const json = await res.json().catch(() => null);
    pendingList = Array.isArray(json?.requests) ? json.requests : [];
    renderOverlay();
  } catch {
    // خطای موقت شبکه نادیده گرفته می‌شود تا در بررسی بعدی دوباره خوانده شود
  } finally {
    checking = false;
  }
}

export function startDeviceApprovalWatcher() {
  if (started) return;
  started = true;
  checkDeviceApprovalRequests();
  window.setInterval(checkDeviceApprovalRequests, POLL_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkDeviceApprovalRequests();
  });
  window.addEventListener('online', checkDeviceApprovalRequests);
  window.addEventListener('focus', checkDeviceApprovalRequests);
  sessionStore.onExpired(() => {
    pendingList = [];
    removeOverlay();
  });
}
