/**
 * صفحه‌ی تمام‌صفحه‌ی قفل نسخه قدیمی (Lazy-loaded)
 * - غیرقابل بستن تا کاربر نسخه جدید را نصب یا در وب کش را پاک کند
 * - هیچ داده محلی یا صف همگام‌سازی پاک نمی‌شود
 * - فقط لینک‌های https:// با دامنه‌ی دقیق github.com پذیرفته می‌شوند
 */

import { esc } from '../core/security.js';

export const LOCK_TITLE = 'نسخه جدید برنامه آماده است';
export const LOCK_BODY =
  'این نسخه قدیمی است و برای جلوگیری از خراب شدن داده‌ها قفل شده. نسخه جدید را دانلود و نصب کنید.';

export function validateDownloadUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    if (u.hostname.toLowerCase() !== 'github.com') return '';
    return u.href;
  } catch {
    return '';
  }
}

export function isAndroidHost(win = globalThis) {
  try {
    return Boolean(win?.EmperorAndroid && (win.EmperorAndroid.isAndroidHost?.() !== false));
  } catch {
    return false;
  }
}

export async function clearCachesAndReload(win = globalThis) {
  try {
    if (win?.navigator?.serviceWorker?.getRegistrations) {
      const regs = await win.navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(regs.map((r) => r.unregister()));
    }
  } catch {
    // ignore SW unregister errors
  }
  try {
    if (win?.caches?.keys) {
      const keys = await win.caches.keys();
      await Promise.allSettled(keys.map((k) => win.caches.delete(k)));
    }
  } catch {
    // ignore cache clear errors
  }
  win?.location?.reload?.();
}

export function renderClientVersionLockHtml(payload = {}, { isAndroid = false } = {}) {
  const safeUrl = validateDownloadUrl(payload?.downloadUrl);
  const serverNote = String(payload?.error || '').trim();
  const minProto = Number(payload?.minProtocol);
  const protoMeta =
    Number.isFinite(minProto) && minProto > 0
      ? `<p class="cvl-meta">حداقل نسخه پروتکل مورد نیاز: ${esc(String(Math.floor(minProto)))}</p>`
      : '';

  const dlHtml = safeUrl
    ? `<a class="btn btn-primary cvl-dl-btn" id="cvl-download-btn" href="${esc(safeUrl)}"${
        isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'
      }>⬇️ دانلود نسخه جدید</a>`
    : `<p class="cvl-no-url">لینک دانلود معتبر در پاسخ سرور یافت نشد. لطفاً نسخه جدید را از منبع رسمی دریافت کنید.</p>`;

  const reloadHtml = isAndroid
    ? ''
    : `<button type="button" class="btn cvl-reload-btn" id="cvl-reload-btn">🔄 بروزرسانی صفحه</button>`;

  return `
    <div class="cvl-card" role="document">
      <div class="cvl-icon" aria-hidden="true">🔒</div>
      <h1 class="cvl-title" id="cvl-title">${esc(LOCK_TITLE)}</h1>
      <p class="cvl-body">${esc(LOCK_BODY)}</p>
      ${serverNote ? `<p class="cvl-server-msg">${esc(serverNote)}</p>` : ''}
      ${protoMeta}
      <div class="cvl-actions">
        ${dlHtml}
        ${reloadHtml}
      </div>
      <p class="cvl-safe-note">داده‌ها و صف تغییرات محلی این دستگاه حفظ شده‌اند و پس از به‌روزرسانی دوباره همگام می‌شوند.</p>
    </div>
  `;
}

export function showClientVersionLock(payload = {}, { doc = globalThis.document, win = globalThis } = {}) {
  if (!doc || !doc.body) return null;
  const existing = doc.getElementById('client-version-lock');
  if (existing) return existing;

  const isAndroid = isAndroidHost(win);
  const overlay = doc.createElement('div');
  overlay.id = 'client-version-lock';
  overlay.className = 'cvl-overlay';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'cvl-title');
  overlay.setAttribute('dir', 'rtl');
  overlay.innerHTML = renderClientVersionLockHtml(payload, { isAndroid });

  // غیرفعال‌سازی تعامل با برنامه زیر قفل بدون حذف داده محلی
  const appShell = doc.getElementById?.('app-shell');
  if (appShell) {
    appShell.inert = true;
    appShell.setAttribute?.('aria-hidden', 'true');
  }
  const quickDial = doc.getElementById?.('quick-dial-wrap');
  if (quickDial) quickDial.hidden = true;
  doc.body.classList?.add?.('client-version-locked');

  // جلوگیری از بسته شدن با Escape
  const blockEscape = (ev) => {
    if (ev?.key === 'Escape') {
      ev.preventDefault?.();
      ev.stopPropagation?.();
    }
  };
  win?.addEventListener?.('keydown', blockEscape, true);

  doc.body.appendChild(overlay);

  const reloadBtn = overlay.querySelector?.('#cvl-reload-btn');
  reloadBtn?.addEventListener?.('click', () => {
    reloadBtn.disabled = true;
    reloadBtn.textContent = 'در حال پاک‌سازی کش…';
    clearCachesAndReload(win);
  });

  overlay.querySelector?.('#cvl-download-btn')?.focus?.();
  return overlay;
}
