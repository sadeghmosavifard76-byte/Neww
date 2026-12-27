/**
 * موتور بررسی و پاک‌سازی امن داده‌های اضافی — امپراطور چرم
 *
 * اصول ایمنی غیرقابل نقض:
 * ۱. هیچ سفارش، مشتری، تماس، مرسوله، رکورد مالی یا بایگانی (legacyArchive) هرگز خودکار حذف نمی‌شود.
 * ۲. هر پاک‌سازی فقط پس از پیش‌نمایش شفاف «قبل و بعد» و تأیید صریح کاربر اجرا می‌شود.
 * ۳. پیش از هر تغییر، یک نسخه پشتیبان کامل (snap_pre-cleanup شامل store + crmData + ordersMeta) ذخیره می‌شود
 *    و امکان بازگشت یک‌کلیکی (rollback) وجود دارد.
 * ۴. موارد با ریسک «متوسط» یا «زیاد» فقط گزارش می‌شوند و هرگز در پاک‌سازی خودکار شرکت نمی‌کنند.
 */

import {
  STORAGE_KEY,
  LEGACY_LIVE_STATE_KV_KEY,
  MAX_SNAPSHOTS,
  AUDIT_LOG_MAX,
  PROTECTED_SNAPSHOT_KEYS,
} from './store.js';
import { DEAD_LEGACY_ORDER_LS_KEYS } from './ordersEngine.js';
import { DEAD_CRM_LS_KEYS } from './crmEngine.js';

export const PRE_CLEANUP_SNAPSHOT_LABEL = 'pre-cleanup';
export const PRE_CLEANUP_SNAPSHOT_KEY = `snap_${PRE_CLEANUP_SNAPSHOT_LABEL}`;

const KNOWN_DEMO_ORDER_IDS = new Set(['ord_1001', 'ord_1002', 'ord_1003', 'ord_1004']);
const KNOWN_DEMO_CUSTOMER_IDS = new Set(['cus_1', 'cus_2', 'cus_3']);
const KNOWN_DEMO_CALL_IDS = new Set(['call_1']);
const KNOWN_DEMO_EXPENSE_IDS = new Set(['exp_1']);
const KNOWN_DEMO_PBX_IDS = new Set(['pbx_seed_1', 'pbx_seed_2']);

function byteLen(val) {
  if (val === null || val === undefined) return 0;
  try {
    return typeof val === 'string' ? val.length : JSON.stringify(val).length;
  } catch {
    return 0;
  }
}

function getDeadLocalStorageKeys(ls, canDropLegacyMainState) {
  const candidates = [...DEAD_LEGACY_ORDER_LS_KEYS, ...DEAD_CRM_LS_KEYS];
  if (canDropLegacyMainState) {
    candidates.push(STORAGE_KEY);
  }
  const found = [];
  if (!ls) return found;
  for (const key of candidates) {
    try {
      const raw = ls.getItem(key);
      if (raw !== null && raw !== undefined) {
        found.push({ key, bytes: raw.length });
      }
    } catch {
      // ignore storage access errors
    }
  }
  return found;
}

const STATE_LIST_KEYS = ['sellers', 'suppliers', 'colors', 'sizes', 'callResults', 'callTopics'];

function inspectStateDuplicateListsAndTags(state) {
  let dupListItems = 0;
  let dupTagItems = 0;
  let estBytes = 0;

  const lists = state?.lists && typeof state.lists === 'object' ? state.lists : {};
  for (const key of STATE_LIST_KEYS) {
    const arr = Array.isArray(lists[key]) ? lists[key] : [];
    const seen = new Set();
    for (const raw of arr) {
      const clean = String(raw ?? '').trim();
      if (!clean || seen.has(clean)) {
        dupListItems += 1;
        estBytes += byteLen(raw) + 2;
      } else {
        seen.add(clean);
      }
    }
  }

  for (const o of Array.isArray(state?.orders) ? state.orders : []) {
    if (!o || !Array.isArray(o.tags) || !o.tags.length) continue;
    const seen = new Set();
    for (const raw of o.tags) {
      const clean = String(raw ?? '').trim();
      if (!clean || seen.has(clean)) {
        dupTagItems += 1;
        estBytes += byteLen(raw) + 2;
      } else {
        seen.add(clean);
      }
    }
  }

  return {
    dupListItems,
    dupTagItems,
    totalCount: dupListItems + dupTagItems,
    estimatedBytes: estBytes,
  };
}

/**
 * پیش‌نمایش کاملاً خواندنی (بدون هیچ نوشتن یا حذف) برای بررسی «قبل و بعد»
 */
export async function previewSafeDataCleanup({
  store,
  ordersMetaRepo,
  crmRepo,
  localStorageRef = globalThis.localStorage,
  maxSnapshots = MAX_SNAPSHOTS,
  maxAuditLog = AUDIT_LOG_MAX,
}) {
  const state = store.getState();
  const stateBytesBefore = byteLen(state);

  // ۱) auditLog اضافه روی کلاینت
  const auditList = Array.isArray(state.auditLog) ? state.auditLog : [];
  const auditBeforeCount = auditList.length;
  const auditExcess = auditBeforeCount > maxAuditLog ? auditList.slice(maxAuditLog) : [];
  const auditAfterCount = Math.min(auditBeforeCount, maxAuditLog);
  const auditFreedBytes = auditExcess.length ? byteLen(auditExcess) : 0;

  // ۲) اسنپ‌شات‌های محلی مازاد بر سقف ۱۰ نسخه
  const snapshots = await store.listSnapshots();
  const snapshotsBeforeCount = snapshots.length;
  const protectedSet = new Set(PROTECTED_SNAPSHOT_KEYS);
  const protectedSnaps = snapshots.filter((s) => protectedSet.has(s.key));
  const regularSnaps = snapshots.filter((s) => !protectedSet.has(s.key));
  const keepRegular = Math.max(0, maxSnapshots - protectedSnaps.length);
  const excessSnaps = snapshotsBeforeCount > maxSnapshots ? regularSnaps.slice(keepRegular) : [];
  const snapshotsAfterCount = snapshotsBeforeCount - excessSnaps.length;
  const snapshotsFreedBytes = excessSnaps.reduce(
    (sum, s) => sum + (s?.payload?.length || 0) + (s?.extra?.length || 0),
    0
  );
  const snapshotsBeforeBytes = snapshots.reduce(
    (sum, s) => sum + (s?.payload?.length || 0) + (s?.extra?.length || 0),
    0
  );

  // ۳) کلید قدیمی IndexedDB kv (app_state_v4) فقط وقتی emperor_leather_big سالم موجود است
  const legacyKv =
    typeof store.inspectLegacyKvRecord === 'function'
      ? await store.inspectLegacyKvRecord()
      : { exists: false, bytes: 0, liveExists: false };
  const canDeleteLegacyKv = Boolean(legacyKv.exists && legacyKv.liveExists);
  const legacyKvFreedBytes = canDeleteLegacyKv ? legacyKv.bytes : 0;

  // ۴) کلیدهای منسوخ localStorage
  const backend = store.getStorageBackend?.();
  const canDropLegacyMainState =
    Boolean(legacyKv.liveExists) || backend === 'indexeddb' || backend === 'indexeddb-chunked';
  const deadLsEntries = getDeadLocalStorageKeys(localStorageRef, canDropLegacyMainState);
  const deadLsBytes = deadLsEntries.reduce((sum, e) => sum + e.bytes, 0);

  // ۵) ورودی‌های کاملاً خالی/بی‌اثر در ordersMetaRepo
  const ordersMetaBloat =
    typeof ordersMetaRepo?.inspectLowRiskBloat === 'function'
      ? ordersMetaRepo.inspectLowRiskBloat(state.orders)
      : { totalCount: 0, estimatedBytes: 0 };

  // ۶) رکوردهای کاملاً خالی در crmRepo
  const crmBloat =
    typeof crmRepo?.inspectLowRiskBloat === 'function'
      ? crmRepo.inspectLowRiskBloat()
      : { totalCount: 0, estimatedBytes: 0 };

  // ۷) مقادیر خالی یا تکراری در آرایه‌های state.lists و برچسب‌های تکراری سفارش‌ها
  const stateArrayBloat = inspectStateDuplicateListsAndTags(state);

  const lowRiskItems = [
    {
      key: 'auditLog',
      label: `لاگ فعالیت قدیمی‌تر از ${maxAuditLog} مورد اخیر`,
      consumer: 'تب «گزارش فعالیت‌ها» (فقط ۳۰ مورد آخر را نمایش می‌دهد)',
      risk: 'کم',
      beforeCount: auditBeforeCount,
      afterCount: auditAfterCount,
      removableCount: auditExcess.length,
      beforeBytes: byteLen(auditList),
      freedBytes: auditFreedBytes,
    },
    {
      key: 'snapshots',
      label: `پشتیبان‌های محلی قدیمی‌تر از ${maxSnapshots} نسخه اخیر`,
      consumer: 'صفحه «داده و پشتیبان» (بخش پشتیبان‌های ذخیره‌شده)',
      risk: 'کم',
      beforeCount: snapshotsBeforeCount,
      afterCount: snapshotsAfterCount,
      removableCount: excessSnaps.length,
      beforeBytes: snapshotsBeforeBytes,
      freedBytes: snapshotsFreedBytes,
    },
    {
      key: 'deadLocalStorage',
      label: 'کلیدهای منسوخ و بلااستفاده localStorage',
      consumer: 'هیچ بخشی از برنامه (باقی‌مانده از نسخه‌های قدیمی)',
      risk: 'کم',
      beforeCount: deadLsEntries.length,
      afterCount: 0,
      removableCount: deadLsEntries.length,
      beforeBytes: deadLsBytes,
      freedBytes: deadLsBytes,
      details: deadLsEntries.map((e) => e.key),
    },
    {
      key: 'legacyIdbKv',
      label: `نسخه تکراری قدیمی در حافظه مرورگر (${LEGACY_LIVE_STATE_KV_KEY})`,
      consumer: 'فقط برای مهاجرت یک‌باره؛ پس از انتقال به emperor_leather_big بلااستفاده است',
      risk: 'کم',
      beforeCount: canDeleteLegacyKv ? 1 : 0,
      afterCount: 0,
      removableCount: canDeleteLegacyKv ? 1 : 0,
      beforeBytes: legacyKvFreedBytes,
      freedBytes: legacyKvFreedBytes,
    },
    {
      key: 'stateArrayDuplicates',
      label: 'مقادیر خالی یا تکراری در لیست‌های پایه (lists) و برچسب‌های تکراری سفارش‌ها',
      consumer: 'منوهای انتخاب فروشنده/رنگ/سایز و برچسب‌های سفارش (بدون حذف هیچ سفارش)',
      risk: 'کم',
      beforeCount: stateArrayBloat.totalCount,
      afterCount: 0,
      removableCount: stateArrayBloat.totalCount,
      beforeBytes: stateArrayBloat.estimatedBytes,
      freedBytes: stateArrayBloat.estimatedBytes,
    },
    {
      key: 'emptyOrdersMeta',
      label: 'رکوردهای کاملاً خالی متادیتای سفارش (پرچم false و یادداشت/ویرایش خالی)',
      consumer: 'مخزن ordersMetaRepo (اطلاعات واقعی دست‌نخورده می‌ماند)',
      risk: 'کم',
      beforeCount: ordersMetaBloat.totalCount,
      afterCount: 0,
      removableCount: ordersMetaBloat.totalCount,
      beforeBytes: ordersMetaBloat.estimatedBytes,
      freedBytes: ordersMetaBloat.estimatedBytes,
    },
    {
      key: 'emptyCrmMeta',
      label: 'رکوردهای کاملاً خالی مخزن CRM (بدون نام، تولد، یادداشت یا سلیقه)',
      consumer: 'مخزن crmRepo (پروفایل‌های واقعی دست‌نخورده می‌مانند)',
      risk: 'کم',
      beforeCount: crmBloat.totalCount,
      afterCount: 0,
      removableCount: crmBloat.totalCount,
      beforeBytes: crmBloat.estimatedBytes,
      freedBytes: crmBloat.estimatedBytes,
    },
  ];

  // --- موارد با ریسک متوسط یا زیاد: صرفاً گزارش می‌شوند و هرگز خودکار حذف نمی‌شوند ---
  const legacyArchive = state.legacyArchive && typeof state.legacyArchive === 'object' ? state.legacyArchive : {};
  const legacyBuckets =
    legacyArchive.buckets && typeof legacyArchive.buckets === 'object' && !Array.isArray(legacyArchive.buckets)
      ? legacyArchive.buckets
      : {};
  const legacyArchiveKeys = Object.keys(legacyBuckets);
  const legacyArchiveBytes = legacyArchiveKeys.length ? byteLen(legacyArchive) : 0;

  const archivedOrders = (state.orders || []).filter((o) => o?.archived);
  const archivedCustomers = (state.customers || []).filter((c) => c?.archived);
  const suspectDupOrders = (state.orders || []).filter(
    (o) => !o?.archived && Array.isArray(o?.tags) && o.tags.includes('احتمال تکراری')
  );

  // فیلدهای سازگاری نسخه قدیمی روی سفارش‌ها (oc, cc, amountRial, sups تک‌عضوی، history/returns خالی)
  let legacyAliasOrdersCount = 0;
  let legacyAliasEstBytes = 0;
  for (const o of state.orders || []) {
    if (!o || typeof o !== 'object') continue;
    let extra = 0;
    if (o.oc !== undefined && o.code !== undefined && Number(o.oc) === Number(o.code)) extra += 14;
    if (o.cc !== undefined && o.customerCode !== undefined && Number(o.cc) === Number(o.customerCode)) extra += 14;
    if (o.amountRial !== undefined) extra += 24;
    if (Array.isArray(o.history) && o.history.length === 0) extra += 14;
    if (Array.isArray(o.returns) && o.returns.length === 0) extra += 14;
    if (extra > 0) {
      legacyAliasOrdersCount += 1;
      legacyAliasEstBytes += extra;
    }
  }

  // تشخیص داده‌های نمونه/دمو در صورت وجود (فقط گزارش — بدون حذف)
  const crmData = crmRepo?.getData?.() || {};
  const demoOrdersCount = (state.orders || []).filter((o) => KNOWN_DEMO_ORDER_IDS.has(o?.id)).length;
  const demoCustomersCount = (state.customers || []).filter((c) => KNOWN_DEMO_CUSTOMER_IDS.has(c?.id)).length;
  const demoCallsCount = (state.calls || []).filter((c) => KNOWN_DEMO_CALL_IDS.has(c?.id)).length;
  const demoExpensesCount = (state.expenses || []).filter((e) => KNOWN_DEMO_EXPENSE_IDS.has(e?.id)).length;
  const demoPbxCount = (crmData.pbxCalls || []).filter((c) => KNOWN_DEMO_PBX_IDS.has(c?.id)).length;
  const totalDemoCount =
    demoOrdersCount + demoCustomersCount + demoCallsCount + demoExpensesCount + demoPbxCount;

  const reportOnlyItems = [
    {
      key: 'legacyArchive',
      label: 'بایگانی اطلاعات جانبی انتقال‌شده (legacyArchive)',
      count: legacyArchiveKeys.length,
      bytes: legacyArchiveBytes,
      consumer: 'بایگانی امن فیلدهای جانبی نسخه قدیمی',
      risk: 'زیاد',
      note: 'طبق درخواست شما نگهداری می‌شود؛ هرگز خودکار حذف نمی‌شود.',
    },
    {
      key: 'archivedRecords',
      label: 'سفارش‌ها و مشتریان بایگانی‌شده (حذف نرم)',
      count: archivedOrders.length + archivedCustomers.length,
      bytes: byteLen(archivedOrders) + byteLen(archivedCustomers),
      consumer: 'بخش بایگانی و گزارش‌های مالی تاریخی',
      risk: 'زیاد',
      note: 'داده‌های واقعی مشتریان؛ بدون تأیید دستی حذف نمی‌شود.',
    },
    {
      key: 'suspectDuplicateOrders',
      label: 'سفارش‌های دارای برچسب «احتمال تکراری»',
      count: suspectDupOrders.length,
      bytes: byteLen(suspectDupOrders),
      consumer: 'بررسی دستی توسط مدیر در صفحه سفارش‌ها',
      risk: 'زیاد',
      note: 'نیازمند بررسی انسانی؛ حذف خودکار ممنوع است.',
    },
    {
      key: 'legacyOrderFields',
      label: 'فیلدهای سازگاری نسخه قدیمی روی سفارش‌ها (oc، cc، amountRial، آرایه‌های خالی)',
      count: legacyAliasOrdersCount,
      bytes: legacyAliasEstBytes,
      consumer: 'موتور سفارش‌ها و CRM (orderAmountToman و شماره‌گذاری)',
      risk: 'متوسط',
      note: 'برای سازگاری کامل حفظ می‌شود؛ فقط گزارش شد.',
    },
    {
      key: 'demoSeedRecords',
      label: 'رکوردهای نمونه/آزمایشی احتمالی در حافظه فعلی',
      count: totalDemoCount,
      bytes: 0,
      consumer: 'داده‌های اولیه آزمایشی (در نصب جدید غیرفعال شده است)',
      risk: 'متوسط',
      note:
        totalDemoCount > 0
          ? `شناسایی شد: ${demoOrdersCount} سفارش، ${demoCustomersCount} مشتری، ${demoCallsCount} تماس، ${demoExpensesCount} هزینه، ${demoPbxCount} تماس خط تلفن. فقط با بررسی دستی حذف کنید.`
          : 'هیچ داده نمونه‌ای در اطلاعات فعلی یافت نشد.',
    },
  ];

  const totalRemovableCount = lowRiskItems.reduce((sum, item) => sum + item.removableCount, 0);
  const totalFreedBytes = lowRiskItems.reduce((sum, item) => sum + item.freedBytes, 0);
  const totalTrackedBeforeBytes =
    stateBytesBefore + snapshotsBeforeBytes + deadLsBytes + legacyKvFreedBytes;
  const totalTrackedAfterBytes = Math.max(0, totalTrackedBeforeBytes - totalFreedBytes);

  return {
    scannedAt: Date.now(),
    hasCleanableItems: totalRemovableCount > 0,
    totalRemovableCount,
    before: {
      totalBytes: totalTrackedBeforeBytes,
      stateBytes: stateBytesBefore,
      snapshotsBytes: snapshotsBeforeBytes,
      snapshotsCount: snapshotsBeforeCount,
      auditLogCount: auditBeforeCount,
      ordersCount: (state.orders || []).length,
      customersCount: (state.customers || []).length,
      callsCount: (state.calls || []).length,
    },
    after: {
      totalBytes: totalTrackedAfterBytes,
      stateBytes: Math.max(0, stateBytesBefore - auditFreedBytes),
      snapshotsBytes: Math.max(0, snapshotsBeforeBytes - snapshotsFreedBytes),
      snapshotsCount: snapshotsAfterCount,
      auditLogCount: auditAfterCount,
      ordersCount: (state.orders || []).length,
      customersCount: (state.customers || []).length,
      callsCount: (state.calls || []).length,
    },
    estimatedFreedBytes: totalFreedBytes,
    lowRiskItems,
    reportOnlyItems,
  };
}

/**
 * اجرای پاک‌سازی امن ONLY برای موارد «ریسک کم»
 * گام ۱: ذخیره پشتیبان کامل (snap_pre-cleanup + دانلود اختیاری JSON)
 * گام ۲: پاک‌سازی موارد کم‌ریسک
 * گام ۳: اندازه‌گیری دقیق «بعد» و برگرداندن گزارش کامل
 */
export async function commitSafeDataCleanup(
  {
    store,
    ordersMetaRepo,
    crmRepo,
    accountingRepo = null,
    localStorageRef = globalThis.localStorage,
    maxSnapshots = MAX_SNAPSHOTS,
    maxAuditLog = AUDIT_LOG_MAX,
  },
  { downloadBackup = false, exportBackupFn = null } = {}
) {
  const beforePreview = await previewSafeDataCleanup({
    store,
    ordersMetaRepo,
    crmRepo,
    localStorageRef,
    maxSnapshots,
    maxAuditLog,
  });

  // گام ۱ (الزامی): گرفتن پشتیبان کامل پیش از هرگونه تغییر یا حذف
  const backupExtra = {
    crmData: crmRepo?.exportSnapshot?.() || null,
    ordersMeta: ordersMetaRepo?.exportSnapshot?.() || null,
    accountingData: accountingRepo?.exportSnapshot?.() || null,
  };
  const backupSaved = await store.saveSnapshot(PRE_CLEANUP_SNAPSHOT_LABEL, backupExtra);
  if (!backupSaved) {
    throw new Error('ذخیره پشتیبان امن پیش از پاک‌سازی ناموفق بود؛ هیچ تغییری اعمال نشد.');
  }

  let downloadedFile = false;
  if (downloadBackup && typeof exportBackupFn === 'function') {
    exportBackupFn(store.getState(), backupExtra);
    downloadedFile = true;
  }

  // گام ۲: پاک‌سازی فقط موارد کم‌ریسک
  const auditRes =
    typeof store.trimAuditLog === 'function'
      ? store.trimAuditLog(maxAuditLog)
      : { removedCount: 0, freedBytes: 0 };

  const snapRes =
    typeof store.pruneSnapshots === 'function'
      ? await store.pruneSnapshots(maxSnapshots)
      : { removedCount: 0, freedBytes: 0 };

  const legacyKvRes =
    typeof store.deleteLegacyKvRecordIfSafe === 'function'
      ? await store.deleteLegacyKvRecordIfSafe()
      : { deleted: false, bytes: 0 };

  // پاک‌سازی کلیدهای منسوخ localStorage
  const backend = store.getStorageBackend?.();
  const canDropLegacyMainState =
    Boolean(legacyKvRes.deleted) ||
    (typeof store.inspectLegacyKvRecord === 'function' && (await store.inspectLegacyKvRecord()).liveExists) ||
    backend === 'indexeddb' || backend === 'indexeddb-chunked';
  const deadLsEntries = getDeadLocalStorageKeys(localStorageRef, canDropLegacyMainState);
  let deadLsRemovedCount = 0;
  let deadLsFreedBytes = 0;
  for (const entry of deadLsEntries) {
    try {
      localStorageRef?.removeItem(entry.key);
      deadLsRemovedCount += 1;
      deadLsFreedBytes += entry.bytes;
    } catch {
      // ignore
    }
  }

  const stateArrayBefore = inspectStateDuplicateListsAndTags(store.getState());
  const stateArrayRes = { removedCount: stateArrayBefore.totalCount, freedBytes: stateArrayBefore.estimatedBytes };
  if (stateArrayBefore.totalCount > 0) {
    const dirtySections = [];
    if (stateArrayBefore.dupListItems > 0) dirtySections.push('lists');
    if (stateArrayBefore.dupTagItems > 0) dirtySections.push('orders');
    store.update(
      (s) => {
        if (s.lists && typeof s.lists === 'object') {
          for (const key of STATE_LIST_KEYS) {
            if (!Array.isArray(s.lists[key])) continue;
            const seen = new Set();
            s.lists[key] = s.lists[key]
              .map((v) => String(v ?? '').trim())
              .filter((v) => {
                if (!v || seen.has(v)) return false;
                seen.add(v);
                return true;
              });
          }
        }
        if (Array.isArray(s.orders)) {
          for (const o of s.orders) {
            if (!o || !Array.isArray(o.tags) || !o.tags.length) continue;
            const seen = new Set();
            o.tags = o.tags
              .map((v) => String(v ?? '').trim())
              .filter((v) => {
                if (!v || seen.has(v)) return false;
                seen.add(v);
                return true;
              });
          }
        }
      },
      '',
      dirtySections.length ? dirtySections : null
    );
  }

  const ordersMetaRes =
    typeof ordersMetaRepo?.pruneLowRiskBloat === 'function'
      ? ordersMetaRepo.pruneLowRiskBloat(store.getState().orders)
      : { removedCount: 0, freedBytes: 0 };

  const crmRes =
    typeof crmRepo?.pruneLowRiskBloat === 'function'
      ? crmRepo.pruneLowRiskBloat()
      : { removedCount: 0, freedBytes: 0 };

  const totalRemoved =
    auditRes.removedCount +
    snapRes.removedCount +
    (legacyKvRes.deleted ? 1 : 0) +
    deadLsRemovedCount +
    stateArrayRes.removedCount +
    ordersMetaRes.removedCount +
    crmRes.removedCount;

  const totalFreedBytes =
    auditRes.freedBytes +
    snapRes.freedBytes +
    legacyKvRes.bytes +
    deadLsFreedBytes +
    stateArrayRes.freedBytes +
    ordersMetaRes.freedBytes +
    crmRes.freedBytes;

  if (totalRemoved > 0) {
    store.update(() => {}, `پاک‌سازی امن داده‌های اضافی (${totalRemoved} مورد کم‌ریسک)`, ['auditLog']);
  }
  await store.flushPersistence?.();

  const afterPreview = await previewSafeDataCleanup({
    store,
    ordersMetaRepo,
    crmRepo,
    localStorageRef,
    maxSnapshots,
    maxAuditLog,
  });

  return {
    ok: true,
    completedAt: Date.now(),
    backupKey: PRE_CLEANUP_SNAPSHOT_KEY,
    downloadedFile,
    totalRemoved,
    totalFreedBytes,
    before: beforePreview.before,
    after: afterPreview.before,
    breakdown: {
      auditLog: auditRes,
      snapshots: snapRes,
      legacyIdbKv: legacyKvRes,
      deadLocalStorage: { removedCount: deadLsRemovedCount, freedBytes: deadLsFreedBytes },
      stateArrayDuplicates: stateArrayRes,
      emptyOrdersMeta: ordersMetaRes,
      emptyCrmMeta: crmRes,
    },
  };
}

/**
 * بازگشت کامل به وضعیت قبل از آخرین پاک‌سازی امن
 */
export async function rollbackSafeDataCleanup({ store, crmRepo, ordersMetaRepo }) {
  return store.restoreSnapshot(PRE_CLEANUP_SNAPSHOT_KEY, {
    onExtra(extra) {
      if (extra?.crmData && crmRepo?.importSnapshot) {
        crmRepo.importSnapshot(extra.crmData, { merge: false });
      }
      if (extra?.ordersMeta && ordersMetaRepo?.importSnapshot) {
        ordersMetaRepo.importSnapshot(extra.ordersMeta, { merge: false });
      }
    },
  });
}
