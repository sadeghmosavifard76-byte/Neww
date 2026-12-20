/**
 * ویزارد راهنمای خودکار مجوزهای اپلیکیشن اندروید برای دریافت تماس زنده
 * بارگذاری تنبل (lazy) — فقط درون اپ اندروید و برای مدیر/اپراتور دارای دسترسی تماس یا مشتری
 */

import { esc, hasPermission, safeJsonParse, sessionStore } from '../core/security.js';
import { openDialog, showToast } from './feedback.js';

export const WIZARD_STORAGE_PREFIX = 'emperor_android_setup_v1_';
export const SNOOZE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export const WIZARD_ITEMS = Object.freeze([
  {
    key: 'notifications',
    title: 'اعلان‌ها (پیام‌های تیم و تماس)',
    hint: 'برای نمایش اعلان پیام‌های جدید تیم، پیام خصوصی و تماس ورودی (اندروید ۱۳+)',
    actionLabel: 'فعال کن',
  },
  {
    key: 'overlay',
    title: 'نمایش روی برنامه‌ها',
    hint: 'برای باز شدن حباب شناور نام مشتری هنگام زنگ خوردن گوشی',
    actionLabel: 'فعال کن',
  },
  {
    key: 'battery',
    title: 'باتری (بدون محدودیت)',
    hint: 'تا سیستم‌عامل گوشی پایش تماس زنده را در پس‌زمینه نبندد',
    actionLabel: 'فعال کن',
  },
  {
    key: 'monitor',
    title: 'روشن کردن پایش',
    hint: 'اتصال امن به سرور برای دریافت لحظه‌ای تماس‌های ورودی',
    actionLabel: 'فعال کن',
  },
]);

export function getWizardStorageKey(uid = 'default') {
  const safeUid = String(uid || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64) || 'default';
  return `${WIZARD_STORAGE_PREFIX}${safeUid}`;
}

export function parsePermissionStatus(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    obj = safeJsonParse(raw, {});
  }
  if (!obj || typeof obj !== 'object') {
    return { notifications: false, overlay: false, battery: false, monitor: false };
  }
  return {
    notifications: Boolean(obj.notifications),
    overlay: Boolean(obj.overlay),
    battery: Boolean(obj.battery),
    monitor: Boolean(obj.monitor),
  };
}

export function readAndroidPermissionStatus(bridge) {
  if (!bridge || typeof bridge !== 'object') {
    return { notifications: false, overlay: false, battery: false, monitor: false };
  }
  if (typeof bridge.permissionStatus === 'function') {
    try {
      const parsed = parsePermissionStatus(bridge.permissionStatus());
      // اگر خروجی خالی بود (مثلاً isTrusted رد شده)، به false برمی‌گردد
      return parsed;
    } catch {
      // ادامه به fallback برای نسخه‌های قدیمی‌تر اپ
    }
  }
  const hasOverlay = Boolean(bridge.canDrawOverlays?.());
  const hasBattery = Boolean(bridge.isIgnoringBatteryOptimizations?.());
  const hasMonitor = Boolean(bridge.isCallMonitorEnabled?.() || bridge.isCallMonitorRunning?.());
  return {
    notifications: false,
    overlay: hasOverlay,
    battery: hasBattery,
    monitor: hasMonitor,
  };
}

export function isAllReady(status) {
  return Boolean(status?.notifications && status?.overlay && status?.battery && status?.monitor);
}

export function areSystemPermissionsReady(status) {
  return Boolean(status?.notifications && status?.overlay && status?.battery);
}

export function canUseAndroidSetupWizard({ user, roleState, hasPermissionFn = hasPermission } = {}) {
  if (!user && !roleState) return false;
  const uRole = String(user?.role || roleState?.role || '').toLowerCase();
  if (roleState?.isAdmin || uRole === 'admin') return true;
  if (uRole !== 'staff' && uRole !== 'operator') return false;
  return Boolean(
    hasPermissionFn(roleState, 'crm.view') ||
    hasPermissionFn(roleState, 'customers.view') ||
    hasPermissionFn(roleState, 'calls.view')
  );
}

function resolveUserUid(user) {
  return String(user?.uid || user?.id || user?.email || 'default').trim() || 'default';
}

function readSuppressionRecord(uid, storage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(getWizardStorageKey(uid));
    if (!raw) return null;
    const data = safeJsonParse(raw, null);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function snoozeWizard(uid, storage, nowMs = Date.now()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(
      getWizardStorageKey(uid),
      JSON.stringify({ snoozeUntil: Number(nowMs) + SNOOZE_DURATION_MS, dismissed: false })
    );
  } catch {
    // نادیده گرفتن محدودیت ذخیره‌سازی
  }
}

export function dismissWizardForever(uid, storage) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(
      getWizardStorageKey(uid),
      JSON.stringify({ dismissed: true, snoozeUntil: 0 })
    );
  } catch {
    // نادیده گرفتن محدودیت ذخیره‌سازی
  }
}

export function clearWizardSuppression(uid, storage) {
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(getWizardStorageKey(uid));
  } catch {
    // نادیده گرفتن محدودیت ذخیره‌سازی
  }
}

export function shouldShowWizard({
  hasBridge = false,
  isAuthenticated = false,
  canAccess = false,
  status = null,
  uid = 'default',
  storage = null,
  nowMs = Date.now(),
  force = false,
} = {}) {
  if (!hasBridge) return false;
  if (!isAuthenticated) return false;
  if (!canAccess) return false;
  if (force) return true;
  if (isAllReady(status)) return false;
  const rec = readSuppressionRecord(uid, storage);
  if (rec?.dismissed) return false;
  if (rec?.snoozeUntil && Number(rec.snoozeUntil) > Number(nowMs)) return false;
  return true;
}

export function resolveLiveBaseOrigin(state) {
  const raw = String(state?.settings?.domesticBaseUrl || '').trim();
  if (/^https:\/\//i.test(raw)) {
    return raw.replace(/\/api\/v1\/?$/i, '').replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return String(window.location.origin).replace(/\/+$/, '');
  }
  return '';
}

function getSafeLocalStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function buildRowsHtml(status) {
  return WIZARD_ITEMS.map((item) => {
    const done = Boolean(status?.[item.key]);
    return `
      <div class="android-wiz-row ${done ? 'is-done' : ''}" data-wiz-row="${esc(item.key)}">
        <div class="android-wiz-row-main">
          <span class="android-wiz-icon" aria-hidden="true">${done ? '✅' : '⬜'}</span>
          <div class="android-wiz-copy">
            <strong>${esc(item.title)}</strong>
            <span class="small muted">${esc(item.hint)}</span>
          </div>
        </div>
        ${
          done
            ? `<span class="android-wiz-done-label">فعال</span>`
            : `<button type="button" class="btn btn-gold android-wiz-action" data-wiz-action="${esc(item.key)}">${esc(item.actionLabel)}</button>`
        }
      </div>
    `;
  }).join('');
}

let isWizardOpen = false;
let cleanupActiveListeners = null;

export function resolveActiveAccountInfo(ctx) {
  const user = sessionStore.getUser() || {};
  const roleState = ctx?.store?.getRoleState?.() || null;
  const email = String(user?.email || '').trim().toLowerCase();
  const name = String(user?.name || user?.displayName || email).trim();
  const crmAllowed = canUseAndroidSetupWizard({ user, roleState });
  return { user, roleState, email, name, crmAllowed };
}

export function syncAndroidAccountSession(ctx, { bridgeOverride = null } = {}) {
  const bridge = bridgeOverride || (typeof window !== 'undefined' ? window.EmperorAndroid : null);
  if (!bridge || typeof bridge !== 'object') return false;
  if (!sessionStore.isAuthenticated()) {
    try {
      bridge.stopCallMonitor?.();
    } catch {
      // ignore outside Android host
    }
    return false;
  }
  const token = sessionStore.getToken();
  const origin = resolveLiveBaseOrigin(ctx?.store?.getState?.());
  if (!token || !/^https:\/\//i.test(origin)) return false;

  const { email, name, crmAllowed } = resolveActiveAccountInfo(ctx);
  try {
    if (typeof bridge.syncAccountSession === 'function') {
      return Boolean(bridge.syncAccountSession(origin, token, email, name, crmAllowed));
    }
    // سازگاری با نسخه‌ی قدیمی اپ اندروید
    if (!crmAllowed) {
      bridge.stopCallMonitor?.();
      return true;
    }
    if (typeof bridge.startCallMonitor === 'function') {
      return Boolean(bridge.startCallMonitor(origin, token));
    }
  } catch {
    return false;
  }
  return false;
}

function startMonitorViaBridge(bridge, ctx) {
  const token = sessionStore.getToken();
  const origin = resolveLiveBaseOrigin(ctx?.store?.getState?.());
  if (!token) {
    showToast('ابتدا وارد حساب سرور شوید.', 'warn');
    return false;
  }
  if (!/^https:\/\//i.test(origin)) {
    showToast('پایش تماس زنده فقط روی آدرس امن HTTPS فعال می‌شود.', 'bad');
    return false;
  }
  const { crmAllowed } = resolveActiveAccountInfo(ctx);
  if (!crmAllowed) {
    try {
      bridge.stopCallMonitor?.();
    } catch {
      // ignore
    }
    showToast('دسترسی تماس و CRM برای حساب شما فعال نیست.', 'warn');
    return false;
  }
  const ok = syncAndroidAccountSession(ctx, { bridgeOverride: bridge });
  if (!ok) {
    showToast('فعال‌سازی پایش تماس زنده انجام نشد.', 'bad');
    return false;
  }
  return true;
}

export function openAndroidSetupWizard(ctx, { force = true } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const bridge = window.EmperorAndroid;
  if (!bridge || (typeof bridge.startCallMonitor !== 'function' && typeof bridge.syncAccountSession !== 'function')) {
    return false;
  }
  if (!sessionStore.isAuthenticated()) return false;

  const user = sessionStore.getUser();
  const roleState = ctx?.store?.getRoleState?.() || null;
  if (!canUseAndroidSetupWizard({ user, roleState })) {
    // کاربر بدون دسترسی CRM/تماس: ویزارد تماس نمایش داده نشود و سرویس قبلی متوقف بماند
    syncAndroidAccountSession(ctx, { bridgeOverride: bridge });
    return false;
  }

  const uid = resolveUserUid(user);
  const storage = getSafeLocalStorage();
  if (force) {
    clearWizardSuppression(uid, storage);
  }

  if (typeof cleanupActiveListeners === 'function') {
    cleanupActiveListeners();
    cleanupActiveListeners = null;
  }

  let status = readAndroidPermissionStatus(bridge);
  let autoStarted = false;
  let celebrated = false;
  let closeRef = null;

  const html = `
    <div class="android-wiz-sheet" id="android-wiz-sheet">
      <p class="android-wiz-intro small muted">
        برای نمایش نام و سابقه مشتری هنگام تماس ورودی، این ۴ مورد را فعال کنید.
      </p>
      <div class="android-wiz-list" id="android-wiz-list">
        ${buildRowsHtml(status)}
      </div>
      <div class="android-wiz-status" id="android-wiz-status" hidden></div>
      <div class="android-wiz-footer">
        <button type="button" class="btn android-wiz-later" id="android-wiz-later">بعداً</button>
        <button type="button" class="btn btn-muted android-wiz-never" id="android-wiz-never">دیگر نپرس</button>
      </div>
    </div>
  `;

  isWizardOpen = true;

  openDialog({
    title: 'راه‌اندازی دریافت تماس زنده',
    html,
    bottomSheet: true,
    onMount(bodyEl, close) {
      closeRef = close;
      const listEl = bodyEl.querySelector('#android-wiz-list');
      const statusEl = bodyEl.querySelector('#android-wiz-status');
      const laterBtn = bodyEl.querySelector('#android-wiz-later');
      const neverBtn = bodyEl.querySelector('#android-wiz-never');

      let lastStatusKey = JSON.stringify(status);

      const updateUi = () => {
        status = readAndroidPermissionStatus(bridge);
        if (!autoStarted && areSystemPermissionsReady(status) && !status.monitor) {
          autoStarted = true;
          const started = startMonitorViaBridge(bridge, ctx);
          if (started) {
            status = { ...readAndroidPermissionStatus(bridge), monitor: true };
          }
        }
        if (listEl) {
          listEl.innerHTML = buildRowsHtml(status);
        }
        if (isAllReady(status)) {
          if (statusEl) {
            statusEl.hidden = false;
            statusEl.textContent = 'همه مجوزها فعال هستند و پایش تماس زنده روشن است.';
          }
          if (!celebrated) {
            celebrated = true;
            showToast('دریافت تماس زنده با موفقیت فعال شد ✅', 'ok', 4200);
            if (!force) {
              window.setTimeout(() => {
                if (isWizardOpen && typeof closeRef === 'function') closeRef();
              }, 1100);
            }
          }
        } else if (statusEl) {
          statusEl.hidden = true;
          statusEl.textContent = '';
        }
        const nextStatusKey = JSON.stringify(status);
        if (nextStatusKey !== lastStatusKey) {
          lastStatusKey = nextStatusKey;
          ctx?.actions?.onAndroidWizardUpdate?.(status);
        }
      };

      const onActionClick = (ev) => {
        const btn = ev.target?.closest?.('[data-wiz-action]');
        if (!btn) return;
        const key = btn.getAttribute('data-wiz-action');
        if (key === 'notifications') {
          bridge.requestNotificationPermission?.();
        } else if (key === 'overlay') {
          bridge.requestOverlayPermission?.();
        } else if (key === 'battery') {
          if (typeof bridge.requestBatteryExemption === 'function') {
            bridge.requestBatteryExemption();
          } else {
            bridge.openBatteryOptimizationSettings?.();
          }
        } else if (key === 'monitor') {
          const started = startMonitorViaBridge(bridge, ctx);
          if (started) {
            showToast('پایش تماس زنده روشن شد.', 'ok');
          }
        }
        window.setTimeout(updateUi, 450);
      };

      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          updateUi();
        }
      };

      const onWindowFocus = () => {
        updateUi();
      };

      listEl?.addEventListener('click', onActionClick);
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('focus', onWindowFocus);

      laterBtn?.addEventListener('click', () => {
        snoozeWizard(uid, storage);
        close();
      });

      neverBtn?.addEventListener('click', () => {
        dismissWizardForever(uid, storage);
        close();
      });

      const dialogEl = document.getElementById('app-dialog');
      const cleanup = () => {
        isWizardOpen = false;
        listEl?.removeEventListener('click', onActionClick);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('focus', onWindowFocus);
        dialogEl?.removeEventListener('close', cleanup);
        if (cleanupActiveListeners === cleanup) cleanupActiveListeners = null;
      };
      cleanupActiveListeners = cleanup;
      dialogEl?.addEventListener('close', cleanup, { once: true });

      // اگر با باز شدن ویزارد ۳ مجوز قبلاً کامل بود ولی پایش خاموش بود، خودکار روشن کن
      updateUi();
    },
  });

  return true;
}

export function maybeOpenAndroidSetupWizard(ctx, { force = false } = {}) {
  if (typeof window === 'undefined') return false;
  if (isWizardOpen && !force) return false;
  const bridge = window.EmperorAndroid;
  const hasBridge = Boolean(
    bridge && (typeof bridge.startCallMonitor === 'function' || typeof bridge.syncAccountSession === 'function')
  );
  if (!hasBridge) return false;

  // همیشه حساب فعال را با اندروید همگام کن (حتی اگر ویزارد بسته/تعویق شده یا کاربر دسترسی CRM ندارد)
  syncAndroidAccountSession(ctx, { bridgeOverride: bridge });

  const isAuthenticated = Boolean(sessionStore.isAuthenticated());
  const user = sessionStore.getUser();
  const roleState = ctx?.store?.getRoleState?.() || null;
  const canAccess = canUseAndroidSetupWizard({ user, roleState });
  const status = readAndroidPermissionStatus(bridge);
  const uid = resolveUserUid(user);
  const storage = getSafeLocalStorage();

  if (
    !shouldShowWizard({
      hasBridge,
      isAuthenticated,
      canAccess,
      status,
      uid,
      storage,
      force,
    })
  ) {
    return false;
  }

  return openAndroidSetupWizard(ctx, { force });
}
