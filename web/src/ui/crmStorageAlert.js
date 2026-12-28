/**
 * اعلان ماندگار خطای ذخیره‌سازی CRM با ادغام زمانی (حداکثر یکی در ۳۰ ثانیه)
 * Lazy-loaded از app.js تا هیچ باری به بودجه‌ی شروع JS اضافه نشود.
 */
export const CRM_STORAGE_ALERT_COOLDOWN_MS = 30_000;
const ALERT_MSG = 'ذخیره‌سازی CRM ناموفق بود؛ حافظه‌ی مرورگر پر است. همین الان یک بکاپ کامل دانلود کنید.';

let lastShownAt = 0;
let activeEl = null;

export function shouldShowCrmStorageAlert(nowMs = Date.now(), prevShownAt = lastShownAt) {
  return prevShownAt <= 0 || (nowMs - prevShownAt) >= CRM_STORAGE_ALERT_COOLDOWN_MS;
}

export function resetCrmStorageAlertState() {
  lastShownAt = 0;
  if (activeEl) {
    activeEl.remove();
    activeEl = null;
  }
}

export function showCrmStorageErrorToast(ctx) {
  if (typeof document === 'undefined') return false;
  const now = Date.now();
  if (!shouldShowCrmStorageAlert(now)) return false;

  const stack = document.getElementById('toast-stack');
  if (!stack) return false;

  lastShownAt = now;

  if (activeEl && activeEl.isConnected) {
    return true;
  }

  const el = document.createElement('div');
  el.className = 'toast bad crm-err-toast';
  el.setAttribute('role', 'alert');
  el.setAttribute('aria-live', 'assertive');

  const msg = document.createElement('span');
  msg.className = 'crm-err-toast-msg';
  msg.textContent = ALERT_MSG;

  const btnRow = document.createElement('div');
  btnRow.className = 'crm-err-toast-actions';

  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.className = 'crm-err-toast-btn';
  dlBtn.textContent = 'دانلود بکاپ';
  dlBtn.addEventListener('click', async () => {
    dlBtn.disabled = true;
    try {
      await ctx?.store?.ensureAllLoaded?.();
      const [{ exportFullBackupJson }, { collectFullBackupExtras }] = await Promise.all([
        import('../services/importExport.js'),
        import('../services/fullBackup.js'),
      ]);
      exportFullBackupJson(ctx.store.getState(), collectFullBackupExtras());
      el.remove();
      activeEl = null;
    } catch {
      dlBtn.disabled = false;
    }
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'crm-err-toast-close';
  closeBtn.setAttribute('aria-label', 'بستن هشدار');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => {
    el.remove();
    activeEl = null;
  });

  btnRow.appendChild(dlBtn);
  btnRow.appendChild(closeBtn);
  el.appendChild(msg);
  el.appendChild(btnRow);
  stack.appendChild(el);
  activeEl = el;
  return true;
}
