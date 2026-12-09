/**
 * صفحه ورود اجباری — تا رمز درست وارد نشود هیچ بخشی از برنامه دیده نمی‌شود.
 * فقط وقتی سرور فروشگاه در دسترس باشد فعال می‌شود.
 */
import { store } from '../core/store.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { sessionStore } from '../core/security.js';

export async function serverIsReachable() {
  try {
    const host = window.location.hostname || '';
    if (!host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io')) return false;
    const res = await fetch('/api/v1/health', { cache: 'no-store' });
    if (!res.ok) return false;
    const j = await res.json();
    return !!(j && j.ok);
  } catch {
    return false;
  }
}

export function requireLogin() {
  store.update((s) => {
    s.settings.backendMode = 'rest';
    s.settings.domesticBaseUrl = '/api/v1';
  });
  document.body.classList.add('gate-locked');
  return new Promise((resolve) => {
    const gate = document.createElement('div');
    gate.id = 'login-gate';
    gate.className = 'login-gate';
    gate.innerHTML = `
      <form class="login-gate-card" id="gate-form" autocomplete="on">
        <img src="./assets/emperor-logo.webp" alt="" width="84" height="84" />
        <h2>امپراطور چرم</h2>
        <p>برای ورود، ایمیل و رمز را بنویسید.</p>
        <input id="gate-email" type="email" class="input ltr" placeholder="ایمیل" autocomplete="username" required />
        <input id="gate-pass" type="password" class="input ltr" placeholder="رمز" autocomplete="current-password" required />
        <p class="login-gate-err" id="gate-err" role="alert" hidden></p>
        <button class="btn btn-primary" id="gate-btn" type="submit">ورود</button>
      </form>`;
    document.body.appendChild(gate);
    const form = gate.querySelector('#gate-form');
    const err = gate.querySelector('#gate-err');
    const btn = gate.querySelector('#gate-btn');
    gate.querySelector('#gate-email').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      btn.disabled = true;
      btn.textContent = 'صبر کنید…';
      try {
        await getActiveAdapter().login(
          gate.querySelector('#gate-email').value.trim(),
          gate.querySelector('#gate-pass').value
        );
        btn.textContent = 'در حال دریافت اطلاعات…';
        try { await getActiveAdapter().pull(); } catch { /* اگر خالی بود مشکلی نیست */ }
        gate.remove();
        document.body.classList.remove('gate-locked');
        resolve();
      } catch (ex) {
        err.textContent = 'ایمیل یا رمز درست نیست.';
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = 'ورود';
      }
    });
  });
}

export function logoutAndReload() {
  sessionStore.clear();
  window.location.reload();
}
