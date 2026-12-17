/**
 * مودال «تغییر رمز من» برای کاربران متصل به سرور (بارگذاری تنبل)
 */
import { esc, safeJsonParse } from '../core/security.js';
import { openDialog } from './feedback.js';
import {
  evaluatePasswordRules,
  renderPasswordPolicyChecklistHtml,
  resolveServerApiBase,
} from './invitePage.js';

export function openChangePasswordModal({ store, sessionStore, showToast }) {
  const sessUser = sessionStore?.getUser?.();
  const token = sessionStore?.getToken?.();

  if (!token || !sessUser) {
    openDialog({
      title: '🔑 تغییر رمز من',
      html: '<p class="small muted">ابتدا با حساب خود وارد سرور شوید تا بتوانید رمز ورودتان را تغییر دهید.</p>',
    });
    return;
  }

  // حساب‌های محیطی (ADMIN_PASSWORD / STAFF_PASSWORD) رمزشان در فایل تنظیمات سرور قرار دارد
  if (!sessUser.sid) {
    openDialog({
      title: '🔑 تغییر رمز حساب اصلی سامانه',
      html: `
        <div class="stack gap-sm">
          <div class="section-alert-bar is-warn">
            <strong>حساب محیطی سرور</strong>
            <p class="small">
              حساب فعلی (${esc(sessUser.email || 'مالک')}) مستقیماً از تنظیمات اصلی سرور (.env) خوانده می‌شود و در اینجا قابل ویرایش نیست.
              برای تغییر رمز آن، مقدار <code>ADMIN_PASSWORD</code> یا <code>STAFF_PASSWORD</code> را روی سرور عوض کرده و سرور را راه‌اندازی مجدد کنید.
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="chg-env-ok">متوجه شدم</button>
        </div>
      `,
      onMount(body, close) {
        body.querySelector('#chg-env-ok')?.addEventListener('click', close);
      },
    });
    return;
  }

  const userEmail = String(sessUser.email || '').trim().toLowerCase();

  openDialog({
    title: '🔑 تغییر رمز ورود من',
    html: `
      <form id="chg-pw-form" class="view-container gap-sm" autocomplete="off">
        <p class="small muted">
          حساب: <strong class="ltr">${esc(userEmail)}</strong> — پس از تغییر رمز، همه‌ی نشست‌های قبلی شما روی سایر دستگاه‌ها بسته می‌شوند.
        </p>

        <div class="field">
          <label for="chg-old-pw">رمز عبور فعلی *</label>
          <input id="chg-old-pw" type="password" class="input ltr" autocomplete="current-password" required />
        </div>

        <div class="field">
          <label for="chg-new-pw">رمز عبور جدید *</label>
          <input id="chg-new-pw" type="password" class="input ltr" autocomplete="new-password" placeholder="حداقل ۱۰ کاراکتر (حرف + عدد)" required />
        </div>

        <div class="field">
          <label for="chg-new-pw2">تکرار رمز عبور جدید *</label>
          <input id="chg-new-pw2" type="password" class="input ltr" autocomplete="new-password" required />
        </div>

        <label class="tool-toggle">
          <span>نمایش رمزها</span>
          <input type="checkbox" id="chg-show-pw" />
        </label>

        <div class="pw-policy-list" id="chg-pw-rules" aria-live="polite">
          ${renderPasswordPolicyChecklistHtml('', userEmail)}
        </div>

        <p class="login-gate-err" id="chg-pw-err" role="alert" hidden></p>

        <div class="tool-btn-grid-2">
          <button type="button" class="btn btn-lg-eq" id="chg-pw-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-lg-eq" id="chg-pw-submit">ذخیره رمز جدید</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const form = body.querySelector('#chg-pw-form');
      const oldIn = body.querySelector('#chg-old-pw');
      const newIn = body.querySelector('#chg-new-pw');
      const new2In = body.querySelector('#chg-new-pw2');
      const showChk = body.querySelector('#chg-show-pw');
      const rulesBox = body.querySelector('#chg-pw-rules');
      const errEl = body.querySelector('#chg-pw-err');
      const submitBtn = body.querySelector('#chg-pw-submit');

      body.querySelector('#chg-pw-cancel')?.addEventListener('click', close);
      oldIn?.focus();

      const refreshRules = () => {
        if (!rulesBox) return;
        const pw = newIn?.value || '';
        const pw2 = new2In?.value || '';
        const matchHtml =
          pw2.length > 0
            ? `<div class="pw-rule ${pw === pw2 ? 'is-ok' : 'is-bad'}">${pw === pw2 ? '✓' : '✕'} مطابقت با تکرار رمز جدید</div>`
            : '';
        rulesBox.innerHTML = `${renderPasswordPolicyChecklistHtml(pw, userEmail)}${matchHtml}`;
      };

      newIn?.addEventListener('input', refreshRules);
      new2In?.addEventListener('input', refreshRules);
      showChk?.addEventListener('change', () => {
        const type = showChk.checked ? 'text' : 'password';
        if (oldIn) oldIn.type = type;
        if (newIn) newIn.type = type;
        if (new2In) new2In.type = type;
      });

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (errEl) errEl.hidden = true;
        const oldPassword = oldIn?.value || '';
        const newPassword = newIn?.value || '';
        const newPassword2 = new2In?.value || '';

        const policy = evaluatePasswordRules(newPassword, userEmail);
        if (!policy.ok) {
          if (errEl) {
            errEl.textContent = policy.error;
            errEl.hidden = false;
          }
          return;
        }
        if (newPassword !== newPassword2) {
          if (errEl) {
            errEl.textContent = 'رمز جدید و تکرار آن یکسان نیستند.';
            errEl.hidden = false;
          }
          return;
        }

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'در حال ثبت...';
        }

        try {
          const apiBase = resolveServerApiBase(store);
          const currentToken = sessionStore.getToken();
          const res = await fetch(`${apiBase}/auth/password/change`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'EmperorLeatherApp',
              ...(currentToken ? { Authorization: `Bearer ${currentToken}` } : {}),
            },
            body: JSON.stringify({ oldPassword, newPassword }),
          });
          const text = await res.text();
          const json = text ? safeJsonParse(text, null) : null;

          if (!res.ok) {
            if (res.status === 401) sessionStore.clear('unauthorized');
            throw new Error(json?.error || 'تغییر رمز انجام نشد.');
          }

          if (json?.accessToken) {
            sessionStore.set({
              accessToken: json.accessToken,
              user: sessUser,
              expiresIn: json.expiresIn || 3600,
            });
          }

          showToast?.('رمز ورود شما با موفقیت تغییر کرد ✔', 'ok');
          close();
        } catch (err) {
          if (errEl) {
            errEl.textContent = err?.message || 'خطا در تغییر رمز عبور.';
            errEl.hidden = false;
          }
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'ذخیره رمز جدید';
          }
        }
      });
    },
  });
}
