/**
 * ماژول تنبل‌بارگذاری ذخیره‌سازی تکه‌ای IndexedDB و پردازشگر پس‌زمینه (Web Worker)
 *
 * ویژگی‌ها:
 * - تفکیک وضعیت برنامه به بخش‌های مستقل در IndexedDB تا در هر تغییر کوچک،
 *   فقط بخش تغییرکرده نوشته شود (نه کل ۱۰ مگابایت).
 * - بارگذاری فوق‌سبک هنگام شروع: ابتدا فقط داده‌های ضروری صفحه «امروز»
 *   (متادیتا + خلاصه آمار امروز + سفارش‌های ارسال‌نشده/منتظر پیامک + لینک‌های خرید) خوانده می‌شود
 *   و بخش‌های سنگین (سفارش‌های تحویل‌شده، بایگانی، مشتری‌ها، تماس‌ها، مرسوله‌ها، هزینه‌ها،
 *   چت‌ها، آرشیو قدیمی و گزارش فعالیت) در زمان بی‌کاری یا هنگام باز شدن صفحه مرتبط بارگذاری می‌شوند.
 * - ابزار parseLargeJsonAsync با Web Worker برای فایل‌های پشتیبان/ورود داده بسیار حجیم.
 */

import { safeJsonParse } from './security.js';
import { daysUntilJalaliBirthday, toJalaliISO } from './jalali.js';
import { daysBetweenJalali } from './jalaliMath.js';

export const CHUNK_META_KEY = 'chunk:meta';
export const CHUNK_STORAGE_VERSION = 2;
export const CHUNK_THRESHOLD_RECORDS = 200;
export const WORKER_JSON_THRESHOLD_BYTES = 250_000;

export const STARTUP_CHUNK_SECTIONS = Object.freeze([
  'orders_pending',
  'linkOrders',
]);

export const DEFERRED_CHUNK_SECTIONS = Object.freeze([
  'orders_history',
  'orders_archived',
  'customers',
  'calls',
  'parcels',
  'expenses',
  'teamChat',
  'supportChat',
  'legacyArchive',
  'auditLog',
]);

export const ALL_CHUNK_SECTIONS = Object.freeze([
  ...STARTUP_CHUNK_SECTIONS,
  ...DEFERRED_CHUNK_SECTIONS,
]);

const SECTION_TO_CHUNKS = Object.freeze({
  orders: ['orders_pending', 'orders_history', 'orders_archived'],
  orders_pending: ['orders_pending'],
  orders_history: ['orders_history'],
  orders_archived: ['orders_archived'],
  customers: ['customers'],
  calls: ['calls'],
  linkOrders: ['linkOrders'],
  parcels: ['parcels'],
  expenses: ['expenses'],
  teamChat: ['teamChat'],
  supportChat: ['supportChat'],
  legacyArchive: ['legacyArchive'],
  auditLog: ['auditLog'],
});

export function chunkKeyFor(name) {
  return `chunk:${name}`;
}

export function isPendingStartupOrder(o) {
  if (!o || o.archived) return false;
  if (o.status === 'pending' || o.status === 'packing' || o.shipStatus === 'partial') return true;
  if (Array.isArray(o.parcels) && o.parcels.length > 0) {
    if (o.parcels.some((p) => p && p.barcode && !p.notified)) return true;
  }
  return Boolean(o.barcode && !o.barcodeNotified);
}

/* ---------- Web Worker برای تجزیه JSONهای حجیم (مثل بازیابی بکاپ) بدون قفل کردن نخ اصلی ---------- */

let sharedWorker = null;
let workerReqSeq = 1;
let workerIdleTimer = null;
const workerPending = new Map();

function scheduleWorkerShutdown() {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    if (workerPending.size === 0 && sharedWorker) {
      try {
        sharedWorker.terminate();
      } catch {
        // ignore
      }
      sharedWorker = null;
    }
  }, 15000);
}

function getOrCreateWorker() {
  if (typeof Worker !== 'function') return null;
  if (sharedWorker) return sharedWorker;
  try {
    const workerUrl = new URL('../workers/dataWorker.js', import.meta.url);
    const w = new Worker(workerUrl, { type: 'module' });
    w.addEventListener('message', (ev) => {
      const { id, ok, data, error } = ev.data || {};
      const entry = workerPending.get(id);
      if (!entry) return;
      workerPending.delete(id);
      if (ok) entry.resolve(data);
      else entry.reject(new Error(error || 'Worker error'));
      scheduleWorkerShutdown();
    });
    w.addEventListener('error', (err) => {
      for (const entry of workerPending.values()) {
        entry.reject(err);
      }
      workerPending.clear();
      try {
        w.terminate();
      } catch {
        // ignore
      }
      sharedWorker = null;
    });
    sharedWorker = w;
    return w;
  } catch {
    return null;
  }
}

export async function parseLargeJsonAsync(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.length) return fallback;
  if (raw.length < WORKER_JSON_THRESHOLD_BYTES || typeof Worker !== 'function') {
    return safeJsonParse(raw, fallback);
  }
  const worker = getOrCreateWorker();
  if (!worker) return safeJsonParse(raw, fallback);
  const id = workerReqSeq++;
  try {
    const parsed = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        workerPending.delete(id);
        reject(new Error('Worker JSON parse timeout'));
      }, 10000);
      workerPending.set(id, {
        resolve: (val) => {
          clearTimeout(timeout);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        },
      });
      worker.postMessage({ id, type: 'parseJson', raw });
    });
    return parsed ?? fallback;
  } catch {
    return safeJsonParse(raw, fallback);
  }
}

/* ---------- خواندن و نوشتن تکه‌ای در IndexedDB ---------- */

function splitOrders(orders = []) {
  const pending = [];
  const history = [];
  const archived = [];
  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    if (!o) continue;
    if (o.archived) archived.push(o);
    else if (isPendingStartupOrder(o)) pending.push(o);
    else history.push(o);
  }
  return { pending, history, archived };
}

function buildMetaCounts(state, prevMetaCounts = null, loadedDeferred = null, splitOrd = null) {
  const isLoaded = (name) => !loadedDeferred || loadedDeferred.has(name);
  const prev = prevMetaCounts || {};

  let openTasks = prev.openTasks ?? 0;
  if (isLoaded('teamChat')) {
    openTasks = 0;
    const tasks = state.teamChat?.tasks || [];
    for (let i = 0; i < tasks.length; i += 1) {
      if (tasks[i] && !tasks[i].done) openTasks += 1;
    }
  }

  let openSupport = prev.openSupport ?? 0;
  if (isLoaded('supportChat')) {
    openSupport = 0;
    const threads = state.supportChat?.threads || [];
    for (let i = 0; i < threads.length; i += 1) {
      if (threads[i] && !threads[i].resolved) openSupport += 1;
    }
  }

  let historyActiveCount = prev.historyActiveCount ?? 0;
  let historySales = prev.historySales ?? 0;
  if (isLoaded('orders_history')) {
    const histList = splitOrd ? splitOrd.history : splitOrders(state.orders || []).history;
    historyActiveCount = histList.length;
    historySales = 0;
    for (let i = 0; i < histList.length; i += 1) {
      const o = histList[i];
      if (o.status !== 'cancelled') historySales += Number(o.amount) || 0;
    }
  }

  const todayIso = toJalaliISO();
  const isRecentMissed = (dateStr) => {
    if (!dateStr) return true;
    if (dateStr > todayIso) return false;
    const d = daysBetweenJalali(dateStr, todayIso);
    return d !== null && d >= 0 && d <= 7;
  };
  let openFollowUpsCount = prev.openFollowUpsCount ?? 0;
  let missedCallsCount = prev.missedCallsCount ?? 0;
  let topFollowUps = Array.isArray(prev.topFollowUps) ? prev.topFollowUps : [];
  if (isLoaded('calls')) {
    openFollowUpsCount = 0;
    missedCallsCount = 0;
    topFollowUps = [];
    const calls = state.calls || [];
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c || c.followUpDone) continue;
      const recentMissed = Boolean(c.missed && isRecentMissed(c.date));
      if (recentMissed) missedCallsCount += 1;
      if ((c.followUpDate && c.followUpDate <= todayIso) || recentMissed) {
        openFollowUpsCount += 1;
        if (topFollowUps.length < 2) {
          topFollowUps.push({
            id: c.id,
            customerName: c.customerName || '',
            topic: c.topic || '',
            phone: c.phone || '',
          });
        }
      }
    }
  }
  let bdays3Count = prev.bdaysDate === todayIso ? prev.bdays3Count ?? 0 : 0;
  let upcomingBirthdays = prev.bdaysDate === todayIso && Array.isArray(prev.upcomingBirthdays) ? prev.upcomingBirthdays : [];
  let bdaysDate = prev.bdaysDate || todayIso;
  if (isLoaded('customers')) {
    bdaysDate = todayIso;
    bdays3Count = 0;
    upcomingBirthdays = [];
    const customers = state.customers || [];
    for (let i = 0; i < customers.length; i += 1) {
      const c = customers[i];
      if (!c || c.archived || !c.birthday) continue;
      const daysLeft = daysUntilJalaliBirthday(c.birthday);
      if (daysLeft !== null && daysLeft <= 7) {
        if (daysLeft <= 3) bdays3Count += 1;
        upcomingBirthdays.push({
          id: c.id,
          name: c.name || '',
          phone: c.phone || '',
          birthday: c.birthday,
          daysLeft,
        });
      }
    }
    upcomingBirthdays.sort((a, b) => a.daysLeft - b.daysLeft);
  }

  return {
    openTasks,
    openSupport,
    historyActiveCount,
    historySales,
    openFollowUpsCount,
    missedCallsCount,
    topFollowUps,
    bdaysDate,
    bdays3Count,
    upcomingBirthdays,
  };
}

function buildMetaRecord(state, prevMetaCounts = null, loadedDeferred = null, splitOrd = null) {
  return {
    key: CHUNK_META_KEY,
    chunkVersion: CHUNK_STORAGE_VERSION,
    schemaVersion: state.schemaVersion || 5,
    rev: state.rev || 1,
    updatedAt: state.updatedAt || Date.now(),
    counters: state.counters || { nextCustomerCode: 1001, nextOrderCode: 1001 },
    accountingSettings: state.accountingSettings || {},
    users: state.users || [],
    lists: state.lists || {},
    templates: state.templates || [],
    settings: state.settings || {},
    metaCounts: buildMetaCounts(state, prevMetaCounts, loadedDeferred, splitOrd),
  };
}

export async function readChunkedStartup(db, kvStoreName) {
  const keys = [CHUNK_META_KEY, ...STARTUP_CHUNK_SECTIONS.map(chunkKeyFor)];
  const records = await new Promise((resolve, reject) => {
    const tx = db.transaction(kvStoreName, 'readonly');
    const store = tx.objectStore(kvStoreName);
    const out = {};
    let remaining = keys.length;
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const req = store.get(k);
      req.onsuccess = () => {
        out[k] = req.result || null;
        remaining -= 1;
        if (remaining === 0) resolve(out);
      };
      req.onerror = () => reject(req.error);
    }
  });

  const meta = records[CHUNK_META_KEY];
  if (!meta || meta.chunkVersion !== CHUNK_STORAGE_VERSION) {
    return null;
  }

  return {
    meta,
    ordersPending: Array.isArray(records[chunkKeyFor('orders_pending')]?.data)
      ? records[chunkKeyFor('orders_pending')].data
      : [],
    linkOrders: Array.isArray(records[chunkKeyFor('linkOrders')]?.data)
      ? records[chunkKeyFor('linkOrders')].data
      : [],
  };
}

export async function readDeferredChunkRecords(db, kvStoreName, sectionNames = DEFERRED_CHUNK_SECTIONS) {
  const uniqueNames = Array.from(new Set(sectionNames)).filter((n) => DEFERRED_CHUNK_SECTIONS.includes(n));
  if (!uniqueNames.length) return {};

  const keys = uniqueNames.map(chunkKeyFor);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(kvStoreName, 'readonly');
    const store = tx.objectStore(kvStoreName);
    const out = {};
    let remaining = keys.length;
    for (let i = 0; i < keys.length; i += 1) {
      const name = uniqueNames[i];
      const req = store.get(keys[i]);
      req.onsuccess = () => {
        out[name] = req.result ? req.result.data : undefined;
        remaining -= 1;
        if (remaining === 0) resolve(out);
      };
      req.onerror = () => reject(req.error);
    }
  });
}

export async function writeChangedChunks(
  db,
  kvStoreName,
  liveStateKey,
  state,
  dirtySections = [],
  { writeAll = false, loadedDeferred = null, prevMetaCounts = null } = {}
) {
  const rev = state.rev || 1;
  const updatedAt = state.updatedAt || Date.now();
  const chunksToWrite = new Set();

  if (writeAll) {
    for (const name of ALL_CHUNK_SECTIONS) chunksToWrite.add(name);
  } else {
    for (const sec of dirtySections) {
      if (sec === '*') {
        for (const name of ALL_CHUNK_SECTIONS) chunksToWrite.add(name);
        break;
      }
      const mapped = SECTION_TO_CHUNKS[sec];
      if (mapped) {
        for (const m of mapped) chunksToWrite.add(m);
      }
    }
  }

  // هرگز بخش بارگذاری‌نشده (deferred) را با آرایه خالی رونویسی نکن!
  const unloadedOrderTargets = new Set();
  if (loadedDeferred) {
    for (const name of DEFERRED_CHUNK_SECTIONS) {
      if (chunksToWrite.has(name) && !loadedDeferred.has(name)) {
        chunksToWrite.delete(name);
        if (name === 'orders_history' || name === 'orders_archived') {
          unloadedOrderTargets.add(name);
        }
      }
    }
  }

  let splitOrd = null;
  if (
    chunksToWrite.has('orders_pending') ||
    chunksToWrite.has('orders_history') ||
    chunksToWrite.has('orders_archived') ||
    unloadedOrderTargets.size > 0
  ) {
    splitOrd = splitOrders(state.orders || []);
  }

  const metaRec = buildMetaRecord(state, prevMetaCounts, loadedDeferred, splitOrd);

  await new Promise((resolve, reject) => {
    const tx = db.transaction(kvStoreName, 'readwrite');
    const objStore = tx.objectStore(kvStoreName);

    objStore.put(metaRec);

    for (const name of chunksToWrite) {
      let data;
      if (name === 'orders_pending') data = splitOrd.pending;
      else if (name === 'orders_history') data = splitOrd.history;
      else if (name === 'orders_archived') data = splitOrd.archived;
      else data = state[name];
      objStore.put({ key: chunkKeyFor(name), rev, updatedAt, data });
    }

    // اگر سفارشی پیش از بارگذاری کامل به history یا archived منتقل شده، با رکورد قبلی IDB ادغام کن تا گم نشود
    if (splitOrd && unloadedOrderTargets.size > 0) {
      const mergeMovedOrders = (chunkName, movedList) => {
        if (!Array.isArray(movedList) || !movedList.length) return;
        const key = chunkKeyFor(chunkName);
        const req = objStore.get(key);
        req.onsuccess = () => {
          const existing = Array.isArray(req.result?.data) ? req.result.data : [];
          const byId = new Map();
          for (const o of existing) if (o?.id) byId.set(o.id, o);
          for (const o of movedList) if (o?.id) byId.set(o.id, o);
          objStore.put({ key, rev, updatedAt, data: Array.from(byId.values()) });
        };
      };
      if (unloadedOrderTargets.has('orders_history')) {
        mergeMovedOrders('orders_history', splitOrd.history);
      }
      if (unloadedOrderTargets.has('orders_archived')) {
        mergeMovedOrders('orders_archived', splitOrd.archived);
      }
    }

    if (writeAll) {
      objStore.put({
        key: liveStateKey,
        chunked: true,
        chunkVersion: CHUNK_STORAGE_VERSION,
        updatedAt,
        rev,
        payload: '',
      });
    }

    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('Chunked IDB write failed'));
    tx.onabort = () => reject(tx.error || new Error('Chunked IDB write aborted'));
  });

  return { ok: true, writtenChunks: ['meta', ...chunksToWrite], metaCounts: metaRec.metaCounts };
}
