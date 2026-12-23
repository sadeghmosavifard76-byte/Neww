/**
 * صفحه ورود اجباری — تا رمز درست وارد نشود هیچ بخشی از برنامه دیده نمی‌شود.
 * پشتیبانی کامل از تأیید ورود دستگاه جدید (کد ۶ رقمی، شمارنده ۱۰ دقیقه و بررسی ۳ ثانیه‌ای).
 */
import { store } from '../core/store.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { esc, sessionStore } from '../core/security.js';
import { toFaDigits, toLatinDigits } from '../core/jalali.js';
import { showBusy, hideBusy } from './feedback.js';

const POLL_MS = 3000;
const DEFAULT_PENDING_MSG = 'این حساب روی دو دستگاه وارد است. ورود شما باید از یکی از آن دو دستگاه یا از طرف مدیر تأیید شود.';

export async function serverIsReachable() {
  const host = window.location.hostname || '';
  const external = !host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io');
  const url = external ? 'https://emperor-leather.weblines.ir/api/v1/health' : '/api/v1/health';
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : 0;
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return false;
    const j = await res.json();
    return !!(j && j.ok);
  } catch {
    return false;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

const bio = () => (window.EmperorAndroid && window.EmperorAndroid.biometricAvailable && window.EmperorAndroid.biometricAvailable() ? window.EmperorAndroid : null);

function resolveApiBase() {
  const raw = getActiveAdapter()?.baseUrl || store.getState()?.settings?.domesticBaseUrl || '/api/v1';
  return String(raw).replace(/\/+$/, '');
}

function formatCountdown(remainSec) {
  const s = Math.max(0, Math.floor(remainSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return toFaDigits(`${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`);
}

export function requireLogin(notice = '') {
  const host = typeof window !== 'undefined' ? (window.location.hostname || '') : '';
  const isExternalHost = !host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io');
  store.update((s) => {
    s.settings.backendMode = 'rest';
    if (!s.settings.domesticBaseUrl || !/^https?:\/\//i.test(s.settings.domesticBaseUrl)) {
      s.settings.domesticBaseUrl = isExternalHost ? 'https://emperor-leather.weblines.ir/api/v1' : '/api/v1';
    }
  });
  document.body.classList.add('gate-locked');
  return new Promise((resolve) => {
    const gate = document.createElement('div');
    gate.id = 'login-gate';
    gate.className = 'login-gate';
    gate.innerHTML = `
      <form class="login-gate-card" id="gate-form" autocomplete="on">
        <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="84px" alt="لوگوی امپراطور پنل" class="auth-brand-logo login-gate-logo" width="84" height="84" decoding="async" />
        <h2>امپراطور پنل</h2>
        <p>برای ورود، ایمیل و رمز را بنویسید.</p>
        <input id="gate-email" type="email" class="input ltr" placeholder="ایمیل" autocomplete="username" required />
        <input id="gate-pass" type="password" class="input ltr" placeholder="رمز" autocomplete="current-password" required />
        <p class="login-gate-err" id="gate-err" role="alert"${notice ? '' : ' hidden'}>${notice ? esc(notice) : ''}</p>
        <button class="btn btn-primary" id="gate-btn" type="submit">ورود</button>
        <button class="btn" id="gate-bio" type="button" hidden>🔐 ورود با اثر انگشت</button>
      </form>
      <form class="login-gate-card" id="gate-pending" hidden autocomplete="off">
        <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="84px" alt="لوگوی امپراطور پنل" class="auth-brand-logo login-gate-logo" width="84" height="84" decoding="async" />
        <h2>در انتظار تأیید ورود</h2>
        <p id="gate-pending-msg"></p>
        <div class="gate-pending-timer" id="gate-pending-timer" aria-live="off">۱۰:۰۰</div>
        <label class="gate-pending-lbl" for="gate-pending-code">کد ۶ رقمی تأیید</label>
        <input id="gate-pending-code" type="text" inputmode="numeric" maxlength="6" pattern="[0-9۰-۹٠-٩]{6}" class="input ltr gate-pending-code" placeholder="------" autocomplete="one-time-code" />
        <p class="login-gate-err" id="gate-pending-err" role="alert" hidden></p>
        <button class="btn btn-primary" id="gate-pending-btn" type="submit">تأیید کد</button>
        <button class="btn" id="gate-pending-cancel" type="button">انصراف و بازگشت</button>
      </form>
      <div class="login-gate-card" id="gate-ask" hidden>
        <h2>اثر انگشت فعال شود؟</h2>
        <p>دفعه بعد بدون نوشتن رمز وارد می‌شوید.</p>
        <button class="btn btn-primary" id="gate-ask-yes" type="button">بله، فعال کن</button>
        <button class="btn" id="gate-ask-no" type="button">نه، بعداً</button>
      </div>`;
    document.body.appendChild(gate);

    const form = gate.querySelector('#gate-form');
    const pendingForm = gate.querySelector('#gate-pending');
    const pendingMsg = gate.querySelector('#gate-pending-msg');
    const pendingTimerEl = gate.querySelector('#gate-pending-timer');
    const pendingCodeInp = gate.querySelector('#gate-pending-code');
    const pendingErr = gate.querySelector('#gate-pending-err');
    const pendingBtn = gate.querySelector('#gate-pending-btn');
    const pendingCancel = gate.querySelector('#gate-pending-cancel');
    const err = gate.querySelector('#gate-err');
    const btn = gate.querySelector('#gate-btn');
    const ask = gate.querySelector('#gate-ask');
    gate.querySelector('#gate-email').focus();

    const A = bio();
    const bioBtn = gate.querySelector('#gate-bio');

    // secret فقط در حافظه موقت این closure می‌ماند و پس از پایان بلافاصله پاک می‌شود.
    let pendingState = null;
    let pollTimer = 0;
    let countdownTimer = 0;
    let pollBusy = false;
    let lastEmail = '';
    let lastPass = '';

    const clearPending = () => {
      if (pollTimer) {
        window.clearInterval(pollTimer);
        pollTimer = 0;
      }
      if (countdownTimer) {
        window.clearInterval(countdownTimer);
        countdownTimer = 0;
      }
      if (pendingState) {
        pendingState.secret = '';
        pendingState.requestId = '';
        pendingState = null;
      }
      pollBusy = false;
    };

    const kickBackgroundPull = () => {
      try {
        const adapter = getActiveAdapter();
        const syncTask = adapter.pullSection
          ? adapter.pullSection('today')
          : adapter.pull?.();
        Promise.resolve(syncTask).catch(() => {});
      } catch {
        // در صورت قطع بودن سرور، کاربر همچنان وارد برنامه می‌شود.
      }
    };

    const finish = () => {
      clearPending();
      lastEmail = '';
      lastPass = '';
      gate.remove();
      document.body.classList.remove('gate-locked');
      import('./deviceApproval.js').then((m) => m.checkDeviceApprovalRequests?.()).catch(() => {});
      resolve();
    };

    const backToLogin = (message = '') => {
      clearPending();
      lastEmail = '';
      lastPass = '';
      pendingForm.hidden = true;
      ask.hidden = true;
      form.hidden = false;
      pendingErr.hidden = true;
      pendingCodeInp.value = '';
      btn.textContent = 'ورود';
      if (message) {
        err.textContent = message;
        err.hidden = false;
      } else {
        err.hidden = true;
      }
    };

    const completeLoginUi = () => {
      if (A && !A.biometricEnabled() && lastEmail && lastPass) {
        form.hidden = true;
        pendingForm.hidden = true;
        ask.hidden = false;
        window.__onBio = () => finish();
        ask.querySelector('#gate-ask-yes').addEventListener('click', () => A.biometricEnroll(lastEmail, lastPass));
        ask.querySelector('#gate-ask-no').addEventListener('click', finish);
        return;
      }
      finish();
    };

    const pollPendingStatus = async () => {
      if (!pendingState || pollBusy) return;
      if (Date.now() >= pendingState.deadlineMs) {
        backToLogin('درخواست رد یا منقضی شد');
        return;
      }
      pollBusy = true;
      const reqId = pendingState.requestId;
      const sec = pendingState.secret;
      try {
        const url = `${resolveApiBase()}/auth/login/status?id=${encodeURIComponent(reqId)}&secret=${encodeURIComponent(sec)}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!pendingState || pendingState.requestId !== reqId) return;
        if (res.status === 404 || res.status === 403) {
          backToLogin('درخواست رد یا منقضی شد');
          return;
        }
        const json = await res.json().catch(() => null);
        if (!pendingState || pendingState.requestId !== reqId) return;
        if (json?.status === 'approved' && json?.accessToken && json?.user) {
          clearPending();
          sessionStore.set({
            accessToken: json.accessToken,
            user: json.user,
            expiresIn: json.expiresIn || 3600,
          });
          kickBackgroundPull();
          completeLoginUi();
          return;
        }
        if (json?.status === 'denied' || json?.status === 'expired') {
          backToLogin('درخواست رد یا منقضی شد');
        }
      } catch {
        // خطای موقت شبکه: در بازه ۳ ثانیه بعدی دوباره بررسی می‌شود
      } finally {
        pollBusy = false;
      }
    };

    const startPendingApproval = (data) => {
      clearPending();
      const ttlSec = Math.max(30, Number(data?.expiresInSec || 600));
      pendingState = {
        requestId: String(data.requestId || ''),
        secret: String(data.secret || ''),
        deadlineMs: Date.now() + ttlSec * 1000,
      };
      form.hidden = true;
      ask.hidden = true;
      pendingForm.hidden = false;
      pendingErr.hidden = true;
      pendingCodeInp.value = '';
      pendingMsg.textContent = data?.message || DEFAULT_PENDING_MSG;

      const updateTimer = () => {
        if (!pendingState) return;
        const remain = Math.ceil((pendingState.deadlineMs - Date.now()) / 1000);
        pendingTimerEl.textContent = formatCountdown(remain);
        if (remain <= 0) {
          backToLogin('درخواست رد یا منقضی شد');
        }
      };
      updateTimer();
      countdownTimer = window.setInterval(updateTimer, 1000);
      pollTimer = window.setInterval(pollPendingStatus, POLL_MS);
      pendingCodeInp.focus();
    };

    pendingCancel.addEventListener('click', () => backToLogin(''));

    pendingForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingState) return;
      pendingErr.hidden = true;
      const code = toLatinDigits(pendingCodeInp.value || '').replace(/\D+/g, '').slice(0, 6);
      if (!/^\d{6}$/.test(code)) {
        pendingErr.textContent = 'لطفاً کد ۶ رقمی معتبر وارد کنید.';
        pendingErr.hidden = false;
        pendingCodeInp.focus();
        return;
      }
      const reqId = pendingState.requestId;
      const sec = pendingState.secret;
      showBusy('در حال بررسی کد…', pendingBtn);
      try {
        const res = await fetch(`${resolveApiBase()}/auth/login/code`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ id: reqId, secret: sec, code }),
        });
        if (!pendingState || pendingState.requestId !== reqId) return;
        const json = await res.json().catch(() => null);
        if (res.status === 404) {
          backToLogin('درخواست رد یا منقضی شد');
          return;
        }
        if (res.status === 400) {
          if (String(json?.error || '').includes('رد شد')) {
            backToLogin('درخواست رد یا منقضی شد');
            return;
          }
          pendingErr.textContent = json?.error || 'کد واردشده اشتباه است.';
          pendingErr.hidden = false;
          pendingCodeInp.select?.();
          return;
        }
        if (res.ok) {
          await pollPendingStatus();
          return;
        }
        pendingErr.textContent = json?.error || 'بررسی کد انجام نشد؛ دوباره تلاش کنید.';
        pendingErr.hidden = false;
      } catch {
        pendingErr.textContent = 'اتصال به سرور برقرار نشد؛ دوباره تلاش کنید.';
        pendingErr.hidden = false;
      } finally {
        hideBusy(pendingBtn);
      }
    });

    const doLogin = async (email, pass) => {
      const adapter = getActiveAdapter();
      const res = await adapter.login(email, pass);
      if (res?.pending) {
        return res;
      }
      kickBackgroundPull();
      return { ok: true };
    };

    if (A && A.biometricEnabled()) {
      bioBtn.hidden = false;
      const start = () => { err.hidden = true; A.biometricLogin(); };
      bioBtn.addEventListener('click', start);
      window.__onBio = async (r) => {
        if (r.type !== 'login') return;
        if (!r.ok) return;
        showBusy('در حال ورود…', bioBtn);
        try {
          lastEmail = r.email;
          lastPass = r.password;
          const res = await doLogin(r.email, r.password);
          if (res?.pending) {
            startPendingApproval(res);
            return;
          }
          finish();
        } catch {
          A.biometricDisable();
          bioBtn.hidden = true;
          err.textContent = 'رمز تغییر کرده؛ یک بار با رمز وارد شوید.';
          err.hidden = false;
        } finally {
          hideBusy(bioBtn);
        }
      };
      setTimeout(start, 300);
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      btn.textContent = 'صبر کنید…';
      showBusy('در حال ورود…', btn);
      try {
        const em = gate.querySelector('#gate-email').value.trim();
        const pw = gate.querySelector('#gate-pass').value;
        lastEmail = em;
        lastPass = pw;
        const res = await doLogin(em, pw);
        if (res?.pending) {
          btn.textContent = 'ورود';
          startPendingApproval(res);
          return;
        }
        completeLoginUi();
      } catch (ex) {
        if (ex?.status === 429) {
          const mins = Math.max(1, Math.ceil(Number(ex?.retryAfterSec || 900) / 60));
          err.textContent = ex?.message || `تعداد تلاش‌های ناموفق زیاد بود. حدود ${mins} دقیقه دیگر دوباره تلاش کنید.`;
        } else if (ex?.status === 503) {
          err.textContent = ex?.message || 'ورود به سرور هنوز فعال نشده است (تنظیمات مدیر سرور کامل نیست).';
        } else {
          err.textContent = 'ایمیل یا رمز درست نیست.';
        }
        err.hidden = false;
        btn.textContent = 'ورود';
      } finally {
        hideBusy(btn);
      }
    });
  });
}

export async function logoutAndReload() {
  try {
    const adapter = getActiveAdapter();
    if (adapter?.logout) {
      await Promise.race([adapter.logout(), new Promise((r) => setTimeout(r, 700))]);
    }
  } catch {
    // proceed to clear local session
  }
  try {
    window.EmperorAndroid?.stopCallMonitor?.();
  } catch {
    // ignore outside Android host
  }
  sessionStore.clear('logout');
  window.location.reload();
}
