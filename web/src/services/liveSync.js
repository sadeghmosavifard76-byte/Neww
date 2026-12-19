/**
 * همگام‌سازی زنده (lazy): هر ۳۰ ثانیه تغییرات سرور را می‌گیرد (فقط خواندن، سبک و امن)،
 * و در صورت روشن بودن «ارسال خودکار»، تغییرات این دستگاه را هم چند ثانیه بعد از ویرایش می‌فرستد.
 * ارسال خودکار به‌صورت پیش‌فرض خاموش است تا داده‌ی قدیمی یک گوشی ناخواسته روی سرور نرود.
 */
import { store } from '../core/store.js';
import { sessionStore } from '../core/security.js';
import { getActiveAdapter } from './backendAdapter.js';

const PULL_EVERY_MS = 30_000;
const PUSH_DELAY_MS = 4_000;
const PUSH_FLAG = 'emperor_auto_push';

let started = false;
let busy = false;
let pushTimer = 0;

/** برای همکارانِ غیرمدیر ارسال خودکار اجباری است (اختیاری بودن فقط برای مدیر) */
export function isAutoPushForced() {
  const u = sessionStore.getUser();
  return Boolean(sessionStore.isAuthenticated() && u && u.role !== 'admin');
}

export function isAutoPushOn() {
  if (isAutoPushForced()) return true;
  try {
    return localStorage.getItem(PUSH_FLAG) === '1';
  } catch {
    return false;
  }
}

export function setAutoPush(on) {
  try {
    localStorage.setItem(PUSH_FLAG, on ? '1' : '0');
  } catch {
    /* ignore */
  }
  if (on) schedulePush();
}

function ready() {
  return (
    store.getState().settings.backendMode === 'rest' &&
    sessionStore.isAuthenticated() &&
    navigator.onLine !== false &&
    document.visibilityState === 'visible'
  );
}

async function guarded(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch {
    /* خطا در نوار وضعیت دیده می‌شود؛ تلاش بعدی خودکار است */
  } finally {
    busy = false;
  }
}

export function pullNow() {
  if (!ready()) return Promise.resolve();
  return guarded(async () => {
    const res = await getActiveAdapter().pull({});
    if (res?.unchanged) {
      try {
        localStorage.setItem('emperor_last_sync_at', String(Date.now()));
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new Event('emperor:synced'));
    }
  });
}

function schedulePush() {
  if (!isAutoPushOn()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    if (!ready() || !store.getDirtySections().length) return;
    guarded(async () => {
      await getActiveAdapter().push();
    });
  }, PUSH_DELAY_MS);
}

export function startLiveSync() {
  if (started) return;
  started = true;
  setInterval(pullNow, PULL_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullNow();
  });
  window.addEventListener('online', pullNow);
  store.subscribe(schedulePush);
}
