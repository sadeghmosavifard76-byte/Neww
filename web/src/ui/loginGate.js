/**
 * صفحه ورود اجباری — تا رمز درست وارد نشود هیچ بخشی از برنامه دیده نمی‌شود.
 * فقط وقتی سرور فروشگاه در دسترس باشد فعال می‌شود.
 */
import { store } from '../core/store.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { sessionStore } from '../core/security.js';
import { showBusy, hideBusy } from './feedback.js';

export async function serverIsReachable() {
  const host = window.location.hostname || '';
  if (!host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io')) return false;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : 0;
  try {
    const res = await fetch('/api/v1/health', {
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

export function requireLogin() {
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
        <p class="login-gate-err" id="gate-err" role="alert" hidden></p>
        <button class="btn btn-primary" id="gate-btn" type="submit">ورود</button>
        <button class="btn" id="gate-bio" type="button" hidden>🔐 ورود با اثر انگشت</button>
      </form>
      <div class="login-gate-card" id="gate-ask" hidden>
        <h2>اثر انگشت فعال شود؟</h2>
        <p>دفعه بعد بدون نوشتن رمز وارد می‌شوید.</p>
        <button class="btn btn-primary" id="gate-ask-yes" type="button">بله، فعال کن</button>
        <button class="btn" id="gate-ask-no" type="button">نه، بعداً</button>
      </div>`;
    document.body.appendChild(gate);
    const form = gate.querySelector('#gate-form');
    const err = gate.querySelector('#gate-err');
    const btn = gate.querySelector('#gate-btn');
    gate.querySelector('#gate-email').focus();
    const A = bio();
    const bioBtn = gate.querySelector('#gate-bio');
    const finish = () => {
      gate.remove();
      document.body.classList.remove('gate-locked');
      resolve();
    };
    const doLogin = async (email, pass) => {
      const adapter = getActiveAdapter();
      // ورود فقط پس از تأیید نام کاربری و رمز انجام می‌شود؛
      // دریافت اطلاعات نباید کاربر را پشت صفحه ورود نگه دارد.
      await adapter.login(email, pass);
      // اطلاعات ذخیره‌شده روی دستگاه بلافاصله قابل نمایش می‌ماند.
      // اطلاعات سرور در پس‌زمینه دریافت می‌شود و خطای شبکه ورود را مسدود نمی‌کند.
      try {
        const syncTask = adapter.pullSection
          ? adapter.pullSection('today')
          : adapter.pull?.();
        Promise.resolve(syncTask).catch(() => {});
      } catch {
        // در صورت قطع بودن سرور، کاربر همچنان وارد برنامه می‌شود.
      }
    };
    if (A && A.biometricEnabled()) {
      bioBtn.hidden = false;
      const start = () => { err.hidden = true; A.biometricLogin(); };
      bioBtn.addEventListener('click', start);
      window.__onBio = async (r) => {
        if (r.type !== 'login') return;
        if (!r.ok) return;
        showBusy('در حال ورود…', bioBtn);
        try { await doLogin(r.email, r.password); finish(); }
        catch { A.biometricDisable(); bioBtn.hidden = true; err.textContent = 'رمز تغییر کرده؛ یک بار با رمز وارد شوید.'; err.hidden = false; }
        finally { hideBusy(bioBtn); }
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
        await doLogin(em, pw);
        if (A && !A.biometricEnabled()) {
          form.hidden = true;
          const ask = gate.querySelector('#gate-ask');
          ask.hidden = false;
          window.__onBio = () => finish();
          ask.querySelector('#gate-ask-yes').addEventListener('click', () => A.biometricEnroll(em, pw));
          ask.querySelector('#gate-ask-no').addEventListener('click', finish);
          return;
        }
        finish();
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
