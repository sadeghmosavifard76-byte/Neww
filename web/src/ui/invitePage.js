/**
 * صفحه پذیرش دعوت‌نامه و بازنشانی رمز عبور (#/invite/<token>)
 * بارگذاری تنبل از app.js تا حجم شروع از ۱۸۵KB عبور نکند.
 */
import { esc, safeJsonParse } from '../core/security.js';

const WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  '12345678',
  '123456789',
  '1234567890',
  'qwertyuiop',
  'admin123',
  'admin1234',
  'emperor123',
  'leather123',
  'letmein123',
  'welcome123',
  'iloveyou1',
  'changeme123',
]);

/**
 * استخراج توکن دعوت از هش مرورگر (#/invite/<token>)
 * @param {string} rawHash
 * @returns {string}
 */
export function parseInviteHashToken(rawHash = '') {
  const hash = String(rawHash || '').trim();
  const match = hash.match(/^#\/invite\/([A-Za-z0-9_-]{20,200})(?:[/?#].*)?$/);
  return match ? match[1] : '';
}

/**
 * ارزیابی دقیق قوانین رمز عبور (هم‌تراز با server/accounts.mjs)
 * @param {string} password
 * @param {string} [email]
 */
export function evaluatePasswordRules(password = '', email = '') {
  const pw = String(password ?? '');
  const low = pw.toLowerCase();
  const localPart = String(email || '').split('@')[0].trim().toLowerCase();

  const hasMinLen = pw.length >= 10 && pw.length <= 200;
  const hasLetter = /[A-Za-z\u0600-\u06FF]/.test(pw);
  const hasDigit = /[0-9\u06F0-\u06F9\u0660-\u0669]/.test(pw);
  const notWeak = pw.length > 0 && !WEAK_PASSWORDS.has(low) && !/^(.)\1+$/.test(pw);
  const noEmailLocal = localPart.length < 4 || !low.includes(localPart);

  const rules = [
    { id: 'len', label: 'حداقل ۱۰ کاراکتر (حداکثر ۲۰۰)', passed: hasMinLen },
    { id: 'letter', label: 'حداقل یک حرف (فارسی یا انگلیسی)', passed: hasLetter },
    { id: 'digit', label: 'حداقل یک عدد', passed: hasDigit },
    { id: 'notWeak', label: 'رمز ساده یا کاراکتر تکراری نباشد', passed: notWeak },
  ];
  if (localPart.length >= 4) {
    rules.push({ id: 'noEmail', label: 'شامل بخش نام ایمیل شما نباشد', passed: noEmailLocal });
  }

  let error = '';
  if (!hasMinLen) {
    error = pw.length > 200 ? 'رمز عبور بیش از حد طولانی است.' : 'رمز عبور باید حداقل ۱۰ کاراکتر باشد.';
  } else if (!hasLetter || !hasDigit) {
    error = 'رمز عبور باید هم حرف و هم عدد داشته باشد.';
  } else if (WEAK_PASSWORDS.has(low)) {
    error = 'این رمز بسیار رایج است. رمز دیگری انتخاب کنید.';
  } else if (/^(.)\1+$/.test(pw)) {
    error = 'رمز عبور نباید یک کاراکتر تکراری باشد.';
  } else if (!noEmailLocal) {
    error = 'رمز عبور نباید شامل بخشی از ایمیل باشد.';
  }

  return {
    ok: !error,
    rules,
    error,
  };
}

export function renderPasswordPolicyChecklistHtml(password = '', email = '') {
  const res = evaluatePasswordRules(password, email);
  return res.rules
    .map((r) => {
      const cls = !password ? 'pw-rule' : r.passed ? 'pw-rule is-ok' : 'pw-rule is-bad';
      const icon = !password ? '○' : r.passed ? '✓' : '✕';
      return `<div class="${cls}">${icon} ${esc(r.label)}</div>`;
    })
    .join('');
}

export function resolveServerApiBase(store) {
  const raw = String(store?.getState?.()?.settings?.domesticBaseUrl || '/api/v1').trim().replace(/\/+$/, '');
  if (!raw || raw === '/') return '/api/v1';
  if (raw.startsWith('/')) return raw.endsWith('/api/v1') ? raw : `${raw}/api/v1`;
  if (/^https?:\/\//i.test(raw)) return raw.endsWith('/api/v1') ? raw : `${raw}/api/v1`;
  return '/api/v1';
}

function clearInviteHash() {
  try {
    const cleanUrl = `${window.location.pathname || '/'}${window.location.search || ''}`;
    window.history?.replaceState?.(null, '', cleanUrl);
  } catch {
    try {
      window.location.hash = '';
    } catch {
      // ignore
    }
  }
}

/**
 * نمایش صفحه تمام‌صفحه تعیین رمز برای دعوت‌نامه یا لینک بازنشانی رمز
 */
export function openInviteAcceptPage({ token, store, sessionStore, showToast }) {
  if (!token) return Promise.resolve({ ok: false, cancelled: true });

  document.getElementById('invite-gate')?.remove();
  document.body.classList.add('gate-locked');

  return new Promise((resolve) => {
    const gate = document.createElement('div');
    gate.id = 'invite-gate';
    gate.className = 'login-gate invite-shell';
    gate.innerHTML = `
      <form class="login-gate-card invite-card" id="invite-accept-form" autocomplete="off">
        <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="84px" alt="لوگوی امپراطور پنل" class="auth-brand-logo login-gate-logo" width="84" height="84" decoding="async" />
        <h2>تنظیم رمز و فعال‌سازی حساب</h2>
        <p class="small muted">یک رمز عبور مطمئن برای حساب کاری خود در امپراطور پنل انتخاب کنید.</p>

        <div class="field">
          <label for="inv-pw">رمز عبور جدید *</label>
          <input id="inv-pw" type="password" class="input ltr" autocomplete="new-password" placeholder="حداقل ۱۰ کاراکتر (حرف + عدد)" required />
        </div>

        <div class="field">
          <label for="inv-pw2">تکرار رمز عبور *</label>
          <input id="inv-pw2" type="password" class="input ltr" autocomplete="new-password" placeholder="تکرار همان رمز" required />
        </div>

        <label class="tool-toggle">
          <span>نمایش رمز هنگام تایپ</span>
          <input type="checkbox" id="inv-show-pw" />
        </label>

        <div class="pw-policy-list" id="inv-pw-rules" aria-live="polite">
          ${renderPasswordPolicyChecklistHtml('', '')}
        </div>

        <p class="login-gate-err" id="inv-err" role="alert" hidden></p>

        <button class="btn btn-primary btn-lg-eq" id="inv-submit-btn" type="submit">فعال‌سازی و ورود</button>
        <button class="btn btn-sm" id="inv-go-login" type="button">بازگشت به صفحه ورود عادی</button>
      </form>
    `;

    document.body.appendChild(gate);

    const form = gate.querySelector('#invite-accept-form');
    const pwIn = gate.querySelector('#inv-pw');
    const pw2In = gate.querySelector('#inv-pw2');
    const showChk = gate.querySelector('#inv-show-pw');
    const rulesBox = gate.querySelector('#inv-pw-rules');
    const errEl = gate.querySelector('#inv-err');
    const submitBtn = gate.querySelector('#inv-submit-btn');

    pwIn?.focus();

    const refreshRules = () => {
      if (!rulesBox) return;
      const pw = pwIn?.value || '';
      const pw2 = pw2In?.value || '';
      const mismatchHtml =
        pw2.length > 0
          ? `<div class="pw-rule ${pw === pw2 ? 'is-ok' : 'is-bad'}">${pw === pw2 ? '✓' : '✕'} مطابقت با تکرار رمز عبور</div>`
          : '';
      rulesBox.innerHTML = `${renderPasswordPolicyChecklistHtml(pw, '')}${mismatchHtml}`;
    };

    pwIn?.addEventListener('input', refreshRules);
    pw2In?.addEventListener('input', refreshRules);
    showChk?.addEventListener('change', () => {
      const nextType = showChk.checked ? 'text' : 'password';
      if (pwIn) pwIn.type = nextType;
      if (pw2In) pw2In.type = nextType;
    });

    const cleanup = (result) => {
      gate.remove();
      document.body.classList.remove('gate-locked');
      resolve(result);
    };

    gate.querySelector('#inv-go-login')?.addEventListener('click', () => {
      clearInviteHash();
      cleanup({ ok: false, cancelled: true });
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (errEl) errEl.hidden = true;
      const pw = pwIn?.value || '';
      const pw2 = pw2In?.value || '';

      const policy = evaluatePasswordRules(pw, '');
      if (!policy.ok) {
        if (errEl) {
          errEl.textContent = policy.error;
          errEl.hidden = false;
        }
        return;
      }
      if (pw !== pw2) {
        if (errEl) {
          errEl.textContent = 'رمز عبور و تکرار آن با هم برابر نیستند.';
          errEl.hidden = false;
        }
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'در حال فعال‌سازی...';
      }

      try {
        const apiBase = resolveServerApiBase(store);
        const res = await fetch(`${apiBase}/auth/invite/accept`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'EmperorLeatherApp',
          },
          body: JSON.stringify({ token, password: pw }),
        });
        const text = await res.text();
        const json = text ? safeJsonParse(text, null) : null;

        if (!res.ok) {
          if (res.status === 429) {
            const mins = Math.max(1, Math.ceil(Number(json?.retryAfterSec || res.headers.get('Retry-After') || 900) / 60));
            throw new Error(json?.error || `تلاش‌های ناموفق زیاد بود. حدود ${mins} دقیقه دیگر دوباره تلاش کنید.`);
          }
          throw new Error(json?.error || 'این لینک دعوت معتبر نیست یا منقضی شده است.');
        }

        if (json?.accessToken) {
          sessionStore.set({
            accessToken: json.accessToken,
            user: json.user || null,
            expiresIn: json.expiresIn || 3600,
          });
        }

        store?.update?.((s) => {
          s.settings.backendMode = 'rest';
          if (!s.settings.domesticBaseUrl) s.settings.domesticBaseUrl = apiBase;
          if (json?.user?.name) s.settings.operatorName = json.user.name;
        });

        clearInviteHash();
        document.getElementById('login-gate')?.remove();
        showToast?.('حساب شما فعال شد و وارد سامانه شدید ✔', 'ok');
        cleanup({ ok: true, user: json?.user || null });
      } catch (err) {
        if (errEl) {
          errEl.textContent = err?.message || 'خطا در برقراری ارتباط با سرور.';
          errEl.hidden = false;
        }
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'فعال‌سازی و ورود';
        }
      }
    });
  });
}
