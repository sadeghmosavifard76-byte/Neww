/**
 * ماژول «پاک‌سازی کامل و بارگذاری تازه» (Full Wipe & Fresh Import Orchestrator)
 *
 * مراحل:
 * 1) تهیه و دانلود فایل پشتیبان کامل JSON از همه داده‌های فعلی (+ اسنپ‌شات محلی برگشت)
 * 2) تأیید دومرحله‌ای با تایپ کلمه «پاک»
 * 3) پاک‌سازی کامل داده‌های محلی: سفارش‌ها، ارسال‌ها، مشتری‌ها، تماس‌ها، یادآورها و کدها
 * 4) در صورت ورود با نقش admin و در دسترس بودن سرور: خالی کردن داده‌های سرور با PUT /sync/snapshot و expectedRev درست
 * 5) انتقال مستقیم به صفحه «وارد کردن فایل پشتیبان»
 */

import { sessionStore } from './security.js';
import { toJalaliISO } from './jalali.js';
import { ordersMetaRepo } from './ordersEngine.js';
import { crmRepo } from './crmEngine.js';
import { accRepo } from './accountingEngine.js';
import { downloadBlob } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';

export const EMPTY_CRM_SNAPSHOT = Object.freeze({
  crm: {},
  rem: [],
  cx: {},
  om: {},
  cd: {},
  codes: { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 },
  pbxCalls: [],
  promises: [],
  dailyHandled: {},
});

export const EMPTY_ORDERS_META_SNAPSHOT = Object.freeze({
  notes: {},
  flags: {},
  edits: {},
  om: {},
  pk: {},
  codes: { orderCodes: {}, nextOc: 1001 },
});

/**
 * ساخت خروجی JSON کامل از همه داده‌های فعلی (store + crmRepo + ordersMetaRepo + accRepo)
 */
export function buildFullResetBackupJson(storeInstance) {
  const state = storeInstance.getState();
  const payload = {
    ...state,
    crmData: crmRepo.exportSnapshot(),
    ordersMeta: ordersMetaRepo.exportSnapshot(),
    accData: accRepo.exportSnapshot(),
    exportedAt: new Date().toISOString(),
    exportKind: 'pre-full-reset-backup',
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * مرحله ۱: دانلود فایل پشتیبان JSON از کل داده‌های فعلی + ذخیره اسنپ‌شات برگشت در IndexedDB
 */
export async function downloadPreResetBackup(storeInstance, { downloadFn = downloadBlob } = {}) {
  await storeInstance.ensureAllLoaded?.();
  const fileName = `emperor-full-backup-before-reset-${toJalaliISO().replace(/\//g, '-')}.json`;
  const json = buildFullResetBackupJson(storeInstance);
  await storeInstance.saveSnapshot?.('pre-full-reset', {
    crmData: crmRepo.exportSnapshot(),
    ordersMeta: ordersMetaRepo.exportSnapshot(),
    accData: accRepo.exportSnapshot(),
  });
  if (typeof downloadFn === 'function') {
    downloadFn(fileName, json, 'application/json;charset=utf-8');
  }
  return { ok: true, fileName, filename: fileName, bytes: json.length };
}

/**
 * بررسی اعتبار عبارت تأیید کاربر (باید دقیقاً «پاک» باشد)
 */
export function isValidWipeConfirmation(input) {
  return String(input || '').trim() === 'پاک';
}

/**
 * ارسال درخواست admin-only PUT /sync/snapshot با دادهٔ خالی و expectedRev درست
 */
async function wipeServerSnapshotAdmin({ baseUrl, token, state, adapter }) {
  const cleanBase = String(baseUrl || '/api/v1').replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-Requested-With': 'EmperorLeatherApp',
  };

  const curRes = await fetch(`${cleanBase}/sync/snapshot?sections=orders`, { headers });
  if (curRes.status === 401) {
    sessionStore.clear('unauthorized');
    throw new Error('نشست کاربری منقضی شده است؛ دوباره وارد شوید.');
  }
  if (!curRes.ok) {
    throw new Error(`خطا در خواندن نسخهٔ سرور (HTTP ${curRes.status})`);
  }
  const curJson = await curRes.json();
  const expectedRev = Number(curJson?.rev) || 1;

  const emptyPayload = {
    reset: true,
    expectedRev,
    rev: state.rev || 1,
    publicPart: {
      schemaVersion: state.schemaVersion,
      settings: state.settings,
      lists: state.lists,
      templates: state.templates,
      orders: [],
      parcels: [],
      linkOrders: [],
      ordersMeta: EMPTY_ORDERS_META_SNAPSHOT,
      counters: { nextCustomerCode: 1001, nextOrderCode: 1001 },
    },
    privatePart: {
      customers: [],
      calls: [],
      crmData: EMPTY_CRM_SNAPSHOT,
      legacyArchive: { importedAt: 0, sources: [], buckets: {} },
      accountingSettings: state.accountingSettings,
      accData: accRepo.exportSnapshot(),
      users: state.users,
    },
  };

  const putRes = await fetch(`${cleanBase}/sync/snapshot`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(emptyPayload),
  });
  const putBody = await putRes.json().catch(() => ({}));
  if (!putRes.ok || putBody?.ok === false) {
    throw new Error(putBody?.error || `خطا در پاک‌سازی سرور (HTTP ${putRes.status})`);
  }

  // همگام‌سازی rev محلی با نسخه جدید سرور پس از پاک‌سازی تا بارگذاری بعدی با expectedRev دقیق انجام شود
  if (typeof adapter?.pull === 'function') {
    await adapter.pull({ forceFull: true });
  }
  return { ok: true, rev: putBody?.rev ?? expectedRev + 1 };
}

/**
 * مراحل ۳ و ۴: ابتدا پاک‌سازی سرور (در حالت متصل) و فقط پس از موفقیت آن، پاک‌سازی کامل داده‌های محلی.
 * اگر سرور رد کند، خطا بدهد یا feature flag خاموش باشد، هیچ دادهٔ محلی پاک نمی‌شود و ok: false برمی‌گردد.
 * حالت localOnly: true صرفاً برای «پاک‌سازی فقط همین دستگاه» است و نباید با full reset اشتباه شود.
 */
export async function executeFullWipe({
  storeInstance,
  adapter = null,
  crm = crmRepo,
  ordersMeta = ordersMetaRepo,
  acc = accRepo,
  wipeAccounting = false,
  localOnly = false,
  session = sessionStore,
} = {}) {
  if (!storeInstance) {
    throw new Error('مخزن داده در دسترس نیست.');
  }

  const state = storeInstance.getState();
  const settings = state.settings || {};
  const isRest = !localOnly && settings.backendMode === 'rest';
  const token = session?.getToken?.() || '';
  const isAuthed = Boolean(token && session?.isAuthenticated?.());
  const userObj = session?.getUser?.() || null;
  const role = userObj?.role || '';
  const isCollaboratorAdmin = Boolean(userObj?.sid);
  const activeAdapter = adapter || getActiveAdapter();
  const baseUrl = activeAdapter?.baseUrl || settings.domesticBaseUrl || '/api/v1';

  const serverResult = {
    attempted: false,
    ok: false,
    skippedReason: '',
    rev: null,
    error: '',
    message: '',
  };

  // گام ۱: اگر به سرور متصل هستیم، ابتدا پاک‌سازی سرور باید موفق شود
  if (localOnly) {
    serverResult.skippedReason = 'local_only';
    serverResult.message = 'پاک‌سازی فقط روی همین دستگاه درخواست شده است.';
  } else if (!isRest || !isAuthed) {
    serverResult.skippedReason = 'not_logged_in';
    serverResult.message = 'حالت محلی یا عدم ورود به سرور.';
  } else if (role !== 'admin' || isCollaboratorAdmin) {
    serverResult.skippedReason = 'not_owner';
    serverResult.error = 'پاک‌سازی سرور فقط برای مالک اصلی سامانه مجاز است.';
    serverResult.message = serverResult.error;
    return {
      ok: false,
      localWiped: false,
      serverWipe: serverResult,
      server: serverResult,
    };
  } else {
    try {
      const health = typeof activeAdapter?.healthCheck === 'function' ? await activeAdapter.healthCheck() : { ok: true };
      if (!health?.ok) {
        serverResult.skippedReason = 'server_unreachable';
        serverResult.error = health?.message || 'سرور در دسترس نیست؛ دادهٔ محلی پاک نشد.';
        serverResult.message = serverResult.error;
        return {
          ok: false,
          localWiped: false,
          serverWipe: serverResult,
          server: serverResult,
        };
      }
      serverResult.attempted = true;
      const res = await wipeServerSnapshotAdmin({
        baseUrl,
        token,
        state: storeInstance.getState(),
        adapter: activeAdapter,
      });
      if (!res || res.ok === false) {
        throw new Error(res?.error || 'پاک‌سازی سرور تأیید نشد.');
      }
      serverResult.ok = true;
      serverResult.rev = res.rev ?? null;
      serverResult.message = 'داده‌های سرور با موفقیت خالی شد.';
    } catch (err) {
      serverResult.attempted = true;
      serverResult.ok = false;
      serverResult.error = err?.message || 'خطا در پاک‌سازی داده‌های سرور؛ دادهٔ محلی پاک نشد.';
      serverResult.message = serverResult.error;
      return {
        ok: false,
        localWiped: false,
        serverWipe: serverResult,
        server: serverResult,
      };
    }
  }

  // گام ۲: فقط بعد از موفقیت سرور (یا حالت محلی صریح)، پاک‌سازی داده‌های محلی انجام می‌شود
  storeInstance.update(
    (s) => {
      s.orders = [];
      s.parcels = [];
      s.linkOrders = [];
      s.customers = [];
      s.calls = [];
      s.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
      s.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
    },
    'پاک‌سازی کامل داده‌های محلی برای بارگذاری تازه',
    ['orders', 'parcels', 'linkOrders', 'customers', 'calls', 'legacyArchive']
  );

  crm.importSnapshot(EMPTY_CRM_SNAPSHOT, { merge: false });
  ordersMeta.importSnapshot(EMPTY_ORDERS_META_SNAPSHOT, { merge: false });
  if (wipeAccounting && typeof acc?.replaceFromVerifiedBackup === 'function') {
    acc.replaceFromVerifiedBackup({ settings: acc.exportSnapshot()?.settings }, 'پاک‌سازی کامل');
  }
  await storeInstance.flushPersistence?.();

  return {
    ok: true,
    localWiped: true,
    serverWipe: serverResult,
    server: serverResult,
  };
}
