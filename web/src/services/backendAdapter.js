// Backend Adapter: LocalAdapter (offline IndexedDB) & DockerRestAdapter (/api/v1 delta/section sync + gzip + 409 merge).

import { sessionStore, safeJsonParse } from '../core/security.js';
import { store } from '../core/store.js';

// بارگذاری تنبل موتورهای سنگین (تا در شروع برنامه ۲۷۰ کیلوبایت جاوااسکریپت اضافه لود نشود)
let cachedCrmMod = null;
let cachedAccMod = null;
let cachedOrdersMod = null;

async function getCrmRepo() {
  if (!cachedCrmMod) cachedCrmMod = await import('../core/crmEngine.js');
  return cachedCrmMod.crmRepo;
}

async function getAccRepo() {
  if (!cachedAccMod) cachedAccMod = await import('../core/accountingEngine.js');
  return cachedAccMod.accRepo;
}

async function getOrdersMetaRepo() {
  if (!cachedOrdersMod) cachedOrdersMod = await import('../core/ordersEngine.js');
  return cachedOrdersMod.ordersMetaRepo;
}

// آخرین نسخه‌ای که این دستگاه با هر سرور همگام کرده؛ بعد از بستن برنامه هم می‌ماند
const REV_KEY = 'emperor_sync_rev:';
const SYNC_TS_KEY = 'emperor_sync_ts:';
const revMemory = new Map();
const syncTsMemory = new Map();
const sectionRevMemory = new Map();
const sectionTsMemory = new Map();
const sectionPullInFlight = new Map();
const SECTION_REV_KEY = 'emperor_sync_section_rev:';
const SECTION_TS_KEY = 'emperor_sync_section_ts:';
const repoVersionWatermarks = new Map();

export const ROUTE_SYNC_SECTIONS = Object.freeze({
  today: ['orders', 'linkOrders', 'calls'],
  orders: ['orders', 'parcels', 'linkOrders', 'lists', 'templates', 'ordersMeta'],
  packing: ['orders', 'parcels', 'ordersMeta'],
  parcels: ['orders', 'parcels', 'ordersMeta'],
  customers: ['customers', 'orders', 'crmData'],
  crm: ['calls', 'customers', 'crmData'],
  analytics: ['orders', 'customers', 'calls', 'expenses', 'crmData', 'accData'],
  accounting: ['orders', 'expenses', 'accountingSettings', 'accData'],
  tools: ['lists', 'templates', 'auditLog', 'legacyArchive'],
});

const PUBLIC_SECTION_KEYS = new Set([
  'schemaVersion',
  'orders',
  'parcels',
  'linkOrders',
  'lists',
  'templates',
  'ordersMeta',
]);

const PRIVATE_SECTION_KEYS = new Set([
  'customers',
  'calls',
  'expenses',
  'accountingSettings',
  'teamChat',
  'supportChat',
  'auditLog',
  'legacyArchive',
  'crmData',
  'accData',
]);

const DELTA_ARRAY_KEYS = new Set(['orders', 'parcels', 'linkOrders', 'customers', 'calls', 'expenses']);

function readRev(base) {
  if (revMemory.has(base)) return revMemory.get(base);
  try {
    const n = Number(globalThis.localStorage?.getItem(REV_KEY + base));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeRev(base, rev) {
  if (!Number.isInteger(rev) || rev <= 0) return;
  revMemory.set(base, rev);
  try {
    globalThis.localStorage?.setItem(REV_KEY + base, String(rev));
  } catch {
    // ignore storage quota errors
  }
}

function readSyncTs(base) {
  if (syncTsMemory.has(base)) return syncTsMemory.get(base);
  try {
    const n = Number(globalThis.localStorage?.getItem(SYNC_TS_KEY + base));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** زمان آخرین همگام‌سازی این دستگاه و زمان آخرین تغییر داده روی سرور */
export function getSyncInfo() {
  let lastSyncAt = 0;
  try {
    lastSyncAt = Number(globalThis.localStorage?.getItem('emperor_last_sync_at')) || 0;
  } catch {
    lastSyncAt = 0;
  }
  const base = getActiveAdapter()?.baseUrl;
  return { lastSyncAt, serverDataAt: base ? readSyncTs(base) : 0 };
}

function writeSyncTs(base, ts) {
  if (!Number.isFinite(ts) || ts <= 0) return;
  syncTsMemory.set(base, ts);
  try {
    globalThis.localStorage?.setItem(SYNC_TS_KEY + base, String(ts));
    globalThis.localStorage?.setItem('emperor_last_sync_at', String(Date.now()));
    globalThis.dispatchEvent?.(new Event('emperor:synced'));
  } catch {
    // ignore
  }
}

function getRepoWatermarks(base) {
  if (!repoVersionWatermarks.has(base)) {
    repoVersionWatermarks.set(base, { crm: -1, acc: -1, ordersMeta: -1 });
  }
  return repoVersionWatermarks.get(base);
}

// Merge records by id & updatedAt without resurrecting archived/soft-deleted items.
export function mergeById(localArr = [], remoteArr = []) {
  if (!Array.isArray(remoteArr) || !remoteArr.length) {
    return Array.isArray(localArr) ? localArr : [];
  }
  if (!Array.isArray(localArr) || !localArr.length) {
    return remoteArr.filter((item) => item && item.id);
  }
  const map = new Map();
  for (let i = 0; i < localArr.length; i += 1) {
    const item = localArr[i];
    if (item && item.id) map.set(item.id, item);
  }
  for (let i = 0; i < remoteArr.length; i += 1) {
    const item = remoteArr[i];
    if (!item || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
      continue;
    }
    const localTime = Number(prev.updatedAt || 0);
    const remoteTime = Number(item.updatedAt || 0);
    const winner = localTime >= remoteTime ? { ...prev } : { ...item };
    // محافظت از بایگانی و حذف نرم (archive/del) در تداخل دو دستگاه
    if (prev.archived || item.archived) {
      const restoredExplicitly =
        (prev.restoredAt && prev.restoredAt > Math.max(item.archivedAt || 0, remoteTime)) ||
        (item.restoredAt && item.restoredAt > Math.max(prev.archivedAt || 0, localTime));
      if (!restoredExplicitly) {
        winner.archived = true;
      }
    }
    if (prev.deletedAt || item.deletedAt) {
      winner.deletedAt = winner.deletedAt || prev.deletedAt || item.deletedAt;
    }
    map.set(item.id, winner);
  }
  return Array.from(map.values());
}

async function splitPayload(state) {
  await store.ensureAllLoaded?.();
  const [crmRepo, accRepo, ordersMetaRepo] = await Promise.all([
    getCrmRepo(),
    getAccRepo(),
    getOrdersMetaRepo(),
  ]);
  return {
    publicPart: {
      schemaVersion: state.schemaVersion,
      orders: state.orders,
      parcels: state.parcels,
      linkOrders: state.linkOrders,
      lists: state.lists,
      templates: state.templates,
      ordersMeta: ordersMetaRepo.exportSnapshot(),
    },
    privatePart: {
      customers: state.customers,
      calls: state.calls,
      expenses: state.expenses,
      accountingSettings: state.accountingSettings,
      teamChat: state.teamChat,
      supportChat: state.supportChat,
      auditLog: state.auditLog,
      legacyArchive: state.legacyArchive,
      crmData: crmRepo.exportSnapshot(),
      accData: accRepo.exportSnapshot(),
    },
  };
}

async function buildDeltaPayload(state, baseUrl, dirtySections) {
  const sinceTs = Math.max(0, readSyncTs(baseUrl) - 2000);
  const wm = getRepoWatermarks(baseUrl);
  const publicPart = {};
  const privatePart = {};
  const dirtySet = new Set(dirtySections || []);

  const pickArrayDelta = (arr) => {
    if (!Array.isArray(arr) || !sinceTs) return arr;
    const changed = arr.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const ts = Number(item.updatedAt || item.createdAt || item.at || 0);
      return ts === 0 || ts >= sinceTs;
    });
    // اگر هیچ آیتمی timestamp جدیدتر نداشت ولی خود بخش dirty شده، تمام بخش را ایمن بفرست
    return changed.length > 0 ? changed : arr;
  };

  for (const key of dirtySet) {
    if (PUBLIC_SECTION_KEYS.has(key) && key !== 'ordersMeta' && key in state) {
      publicPart[key] = DELTA_ARRAY_KEYS.has(key) ? pickArrayDelta(state[key]) : state[key];
    } else if (PRIVATE_SECTION_KEYS.has(key) && key !== 'crmData' && key !== 'accData' && key in state) {
      privatePart[key] = DELTA_ARRAY_KEYS.has(key) ? pickArrayDelta(state[key]) : state[key];
    }
  }

  if (cachedOrdersMod?.ordersMetaRepo) {
    const v = Number(cachedOrdersMod.ordersMetaRepo.version || 0);
    if (v !== wm.ordersMeta || dirtySet.has('ordersMeta')) {
      publicPart.ordersMeta = cachedOrdersMod.ordersMetaRepo.exportSnapshot();
    }
  }
  if (cachedCrmMod?.crmRepo) {
    const v = Number(cachedCrmMod.crmRepo.version || 0);
    if (v !== wm.crm || dirtySet.has('crmData')) {
      privatePart.crmData = cachedCrmMod.crmRepo.exportSnapshot();
    }
  }
  if (cachedAccMod?.accRepo) {
    const v = Number(cachedAccMod.accRepo.version || 0);
    if (v !== wm.acc || dirtySet.has('accData')) {
      privatePart.accData = cachedAccMod.accRepo.exportSnapshot();
    }
  }

  const hasChanges = Object.keys(publicPart).length > 0 || Object.keys(privatePart).length > 0;
  return { hasChanges, publicPart, privatePart };
}

async function applyIncomingSyncData(data, { syncedBefore = false, auditLabel = 'همگام‌سازی دریافت از سرور داکر' } = {}) {
  const pub = data?.publicPart || {};
  const priv = data?.privatePart || {};

  if (pub.ordersMeta) {
    const ordersMetaRepo = await getOrdersMetaRepo();
    ordersMetaRepo.importSnapshot(pub.ordersMeta, { merge: true });
  }

  const touchedSections = [];
  if (Array.isArray(pub.orders) && pub.orders.length) touchedSections.push('orders');
  if (Array.isArray(pub.parcels) && pub.parcels.length) touchedSections.push('parcels');
  if (Array.isArray(pub.linkOrders) && pub.linkOrders.length) touchedSections.push('linkOrders');
  if (Array.isArray(priv.customers) && priv.customers.length) touchedSections.push('customers');
  if (Array.isArray(priv.calls) && priv.calls.length) touchedSections.push('calls');
  if (Array.isArray(priv.expenses) && priv.expenses.length) touchedSections.push('expenses');
  if (pub.lists && typeof pub.lists === 'object') touchedSections.push('lists');
  if (Array.isArray(pub.templates) && pub.templates.length) touchedSections.push('templates');
  if (priv.accountingSettings && typeof priv.accountingSettings === 'object') touchedSections.push('accountingSettings');
  if (priv.legacyArchive && typeof priv.legacyArchive === 'object') touchedSections.push('legacyArchive');

  if (touchedSections.length) {
    // جلوگیری از علامت‌گذاری اشتباه داده‌های دریافت‌شده از سرور به‌عنوان تغییر محلی
    const prevDirty = new Set(store.getDirtySections ? store.getDirtySections() : []);
    await store.ensureSectionsLoaded?.(touchedSections);
    store.update(
      (s) => {
        if (Array.isArray(pub.orders) && pub.orders.length) s.orders = mergeById(s.orders, pub.orders);
        if (Array.isArray(pub.parcels) && pub.parcels.length) s.parcels = mergeById(s.parcels, pub.parcels);
        if (Array.isArray(pub.linkOrders) && pub.linkOrders.length) s.linkOrders = mergeById(s.linkOrders, pub.linkOrders);
        if (pub.lists && typeof pub.lists === 'object') s.lists = { ...s.lists, ...pub.lists };
        if (Array.isArray(pub.templates) && pub.templates.length) s.templates = mergeById(s.templates, pub.templates);
        if (Array.isArray(priv.customers) && priv.customers.length) s.customers = mergeById(s.customers, priv.customers);
        if (Array.isArray(priv.calls) && priv.calls.length) s.calls = mergeById(s.calls, priv.calls);
        if (Array.isArray(priv.expenses) && priv.expenses.length) s.expenses = mergeById(s.expenses, priv.expenses);
        if (priv.accountingSettings && typeof priv.accountingSettings === 'object') {
          s.accountingSettings = { ...s.accountingSettings, ...priv.accountingSettings };
        }
        if (priv.legacyArchive && typeof priv.legacyArchive === 'object') {
          const prevArch =
            s.legacyArchive && typeof s.legacyArchive === 'object'
              ? s.legacyArchive
              : { importedAt: 0, sources: [], buckets: {} };
          const incArch = priv.legacyArchive;
          s.legacyArchive = {
            importedAt: Math.max(Number(prevArch.importedAt) || 0, Number(incArch.importedAt) || 0),
            sources: Array.from(new Set([...(prevArch.sources || []), ...(incArch.sources || [])])),
            buckets: { ...(prevArch.buckets || {}), ...(incArch.buckets || {}) },
          };
        }
      },
      auditLabel,
      touchedSections
    );
    const newlyMarked = touchedSections.filter((sec) => !prevDirty.has(sec));
    if (newlyMarked.length) store.clearDirtySections?.(newlyMarked);
  }

  if (priv.crmData) {
    const crmRepo = await getCrmRepo();
    crmRepo.importSnapshot(priv.crmData);
  }
  if (priv.accData) {
    const accRepo = await getAccRepo();
    accRepo.importSnapshot(priv.accData, { keepLocal: syncedBefore });
  }
}

function normalizeApiBase(rawUrl) {
  const clean = String(rawUrl || '/api/v1').trim().replace(/\/+$/, '');
  if (!clean || clean === '/') return '/api/v1';
  if (clean.startsWith('/')) return clean;
  if (clean.endsWith('/api/v1')) return clean;
  return `${clean}/api/v1`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class LocalAdapter {
  name = 'ذخیره روی دستگاه';
  async healthCheck() {
    return { ok: true, mode: 'local', message: 'ذخیره‌سازی روی همین دستگاه فعال است.' };
  }
  async login() {
    return { ok: true, user: { email: 'local@device', role: 'admin' } };
  }
  async pull() {
    return { ok: true, merged: false, message: 'اطلاعات روی همین دستگاه ذخیره می‌شود.' };
  }
  async pullSection() {
    return { ok: true, unchanged: true, localOnly: true };
  }
  async push() {
    await store.flushPersistence();
    await store.saveSnapshot();
    return { ok: true, message: 'نسخه پشتیبان روی دستگاه ذخیره شد.' };
  }
  async saveTeamUsers(nextUsers, auditMessage = 'به‌روزرسانی فهرست اعضای تیم') {
    store.update((s) => {
      s.users = nextUsers;
    }, auditMessage, ['users']);
    return { ok: true, localOnly: true };
  }
}

// Docker REST API v1 adapter (/health, /auth/login, /sync/snapshot, /link-orders, /backups)
export class DockerRestAdapter {
  name = 'متصل به سرور';
  constructor(baseUrl) {
    this.baseUrl = normalizeApiBase(baseUrl);
  }

  #assertConfig() {
    if (!this.baseUrl) {
      throw new Error('آدرس سرور در تنظیمات وارد نشده است.');
    }
    if (this.baseUrl.startsWith('/')) return;
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('آدرس سرور باید با https:// یا http:// شروع شود.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('آدرس سرور نباید شامل نام کاربری یا رمز عبور باشد.');
    }
  }

  async #request(path, options = {}) {
    this.#assertConfig();
    const token = sessionStore.getToken();
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), String(path).startsWith('/sync') ? 300000 : 12000);
    try {
      let body = options.body;
      // بدنه‌های بزرگ همگام‌سازی فشرده می‌شوند تا روی اینترنت موبایل قطع نشوند
      if (
        typeof body === 'string' &&
        body.length > 200000 &&
        String(path).startsWith('/sync') &&
        typeof CompressionStream === 'function'
      ) {
        try {
          const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
          body = new Uint8Array(await new Response(stream).arrayBuffer());
          headers['Content-Encoding'] = 'gzip';
        } catch {
          body = options.body;
        }
      }
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...options,
        body,
        headers,
        signal: controller.signal,
      });
      const text = await res.text();
      const json = text ? safeJsonParse(text, null) : null;
      if (!res.ok) {
        if (res.status === 401 && path !== '/auth/login') {
          sessionStore.clear('unauthorized');
        }
        const errMsg =
          res.status === 403
            ? 'دسترسی این کار برای حساب شما فعال نیست.'
            : json?.error || json?.message || `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.status = res.status;
        err.code = json?.code || '';
        err.retryAfterSec = Number(json?.retryAfterSec || res.headers.get('Retry-After') || 0);
        err.serverRev = json?.serverRev;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck() {
    try {
      this.#assertConfig();
      await this.#request('/health');
      return { ok: true, mode: 'rest', message: 'اتصال به سرور برقرار است.' };
    } catch (err) {
      return { ok: false, mode: 'rest', message: err.message };
    }
  }

  async login(email, password) {
    const data = await this.#request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (data?.pending && data?.requestId && data?.secret) {
      return {
        ok: false,
        pending: true,
        requestId: data.requestId,
        secret: data.secret,
        expiresInSec: Number(data.expiresInSec || 600),
        message: data.message || '',
      };
    }
    sessionStore.set({
      accessToken: data.accessToken,
      user: data.user,
      expiresIn: data.expiresIn || 3600,
    });
    return { ok: true, user: data.user };
  }

  async logout() {
    if (!sessionStore.getToken()) return;
    try {
      await this.#request('/auth/logout', { method: 'POST', keepalive: true });
    } catch {
      // ignore network failure during logout
    } finally {
      sessionStore.clear('logout');
    }
  }

  /**
   * همگام‌سازی تنبل بخش‌به‌بخش (فقط داده‌های همان صفحه را در صورت تغییر نسخه rev دریافت می‌کند)
   */
  async pullSection(routeOrSections, { force = false } = {}) {
    const sections = Array.isArray(routeOrSections)
      ? routeOrSections.filter(Boolean)
      : ROUTE_SYNC_SECTIONS[routeOrSections] || ROUTE_SYNC_SECTIONS.today;
    const uniqueSections = Array.from(new Set(sections));
    if (!uniqueSections.length) return { ok: true, unchanged: true };

    const secKey = `${this.baseUrl}:${uniqueSections.join(',')}`;
    const storageKey = SECTION_REV_KEY + secKey;
    const tsStorageKey = SECTION_TS_KEY + secKey;
    if (!force && sectionPullInFlight.has(secKey)) return sectionPullInFlight.get(secKey);

    let lastSecRev = null;
    let lastSecTs = 0;
    if (!force) {
      lastSecRev = sectionRevMemory.get(secKey) || null;
      if (!lastSecRev) {
        try {
          const stored = Number(globalThis.localStorage?.getItem(storageKey));
          if (Number.isInteger(stored) && stored > 0) lastSecRev = stored;
        } catch { /* storage may be unavailable in private/WebView contexts */ }
      }
      lastSecTs = sectionTsMemory.get(secKey) || 0;
      if (!lastSecTs) {
        try {
          const storedTs = Number(globalThis.localStorage?.getItem(tsStorageKey));
          if (Number.isFinite(storedTs) && storedTs > 0) lastSecTs = storedTs;
        } catch { /* ignore */ }
      }
    }

    const task = (async () => {
      const params = new URLSearchParams();
      params.set('sections', uniqueSections.join(','));
      if (lastSecRev) params.set('sinceRev', String(lastSecRev));
      const localState = store.getState();
      const hasLocalBase =
        (localState.orders?.length || 0) > 0 ||
        (localState.customers?.length || 0) > 0 ||
        (store.getMetaCounts?.().historyActiveCount || 0) > 0;
      if (!force && lastSecTs > 0 && hasLocalBase) {
        params.set('sinceUpdatedAt', String(Math.max(1, lastSecTs - 5000)));
      }

      const data = await this.#request(`/sync/snapshot?${params.toString()}`);
      const receivedRev = Number.isInteger(data?.rev) ? data.rev : lastSecRev;
      const receivedTs = Number(data?.updatedAt) || Date.now();
      if (data?.unchanged) {
        if (Number.isInteger(receivedRev) && receivedRev > 0) {
          sectionRevMemory.set(secKey, receivedRev);
          sectionTsMemory.set(secKey, receivedTs);
          try {
            globalThis.localStorage?.setItem(storageKey, String(receivedRev));
            globalThis.localStorage?.setItem(tsStorageKey, String(receivedTs));
          } catch { /* ignore */ }
        }
        return { ok: true, unchanged: true, rev: receivedRev };
      }

      const syncedBefore = readRev(this.baseUrl) !== null;
      await applyIncomingSyncData(data, {
        syncedBefore,
        auditLabel: '',
      });

      if (Number.isInteger(data?.rev)) {
        sectionRevMemory.set(secKey, data.rev);
        sectionTsMemory.set(secKey, receivedTs);
        try {
          globalThis.localStorage?.setItem(storageKey, String(data.rev));
          globalThis.localStorage?.setItem(tsStorageKey, String(receivedTs));
        } catch { /* ignore */ }
        writeRev(this.baseUrl, data.rev);
        writeSyncTs(this.baseUrl, receivedTs);
      }
      return {
        ok: true,
        unchanged: false,
        partial: Boolean(data?.partial),
        delta: Boolean(data?.delta),
        rev: data?.rev || readRev(this.baseUrl),
        sections: data?.sections || uniqueSections,
      };
    })();

    sectionPullInFlight.set(secKey, task);
    try {
      return await task;
    } finally {
      if (sectionPullInFlight.get(secKey) === task) sectionPullInFlight.delete(secKey);
    }
  }

  async pull({ forceFull = false } = {}) {
    const knownRev = forceFull ? null : readRev(this.baseUrl);
    const knownTs = forceFull ? 0 : readSyncTs(this.baseUrl);
    const params = new URLSearchParams();
    if (knownRev) params.set('sinceRev', String(knownRev));
    const localState = store.getState();
    const hasLocalBase =
      (localState.orders?.length || 0) > 0 ||
      (localState.customers?.length || 0) > 0 ||
      (store.getMetaCounts?.().historyActiveCount || 0) > 0;
    if (!forceFull && knownTs > 0 && hasLocalBase) {
      params.set('sinceUpdatedAt', String(Math.max(1, knownTs - 5000)));
    }
    const qs = params.toString();
    const data = await this.#request(`/sync/snapshot${qs ? `?${qs}` : ''}`);
    if (data?.unchanged) {
      return {
        ok: true,
        merged: false,
        unchanged: true,
        rev: data.rev || knownRev,
        message: 'داده‌های این دستگاه با آخرین نسخه سرور هماهنگ است.',
      };
    }

    const syncedBefore = readRev(this.baseUrl) !== null;
    await applyIncomingSyncData(data, {
      syncedBefore,
      auditLabel: 'همگام‌سازی دریافت از سرور داکر',
    });

    if (Number.isInteger(data?.rev)) {
      writeRev(this.baseUrl, data.rev);
      writeSyncTs(this.baseUrl, Number(data.updatedAt) || Date.now());
    }
    return {
      ok: true,
      merged: true,
      delta: Boolean(data?.delta),
      rev: readRev(this.baseUrl),
      message: data?.delta
        ? 'تغییرات جدید (دریافت سریع دلتا) از سرور دریافت و ادغام شد.'
        : 'اطلاعات از سرور دریافت و با این دستگاه ادغام شد.',
    };
  }

  async push(maxRetries = 3, { forceFull = false } = {}) {
    let attempt = 0;
    while (attempt < maxRetries) {
      attempt += 1;
      await store.ensureAllLoaded?.();
      const state = store.getState();
      const knownRev = readRev(this.baseUrl);
      const dirty = store.getDirtySections ? store.getDirtySections() : ['*'];
      const canUseDelta = !forceFull && knownRev !== null && attempt === 1 && !dirty.includes('*');

      let payload;
      let sentDelta = false;
      if (canUseDelta) {
        const deltaBuilt = await buildDeltaPayload(state, this.baseUrl, dirty);
        if (deltaBuilt.hasChanges) {
          sentDelta = true;
          payload = {
            delta: true,
            publicPart: deltaBuilt.publicPart,
            privatePart: deltaBuilt.privatePart,
            rev: state.rev,
            expectedRev: knownRev,
          };
        }
      }

      if (!payload) {
        payload = {
          ...(await splitPayload(state)),
          rev: state.rev,
          ...(knownRev !== null ? { expectedRev: knownRev } : {}),
        };
      }

      try {
        const res = await this.#request('/sync/snapshot', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (Number.isInteger(res?.rev)) {
          writeRev(this.baseUrl, res.rev);
          writeSyncTs(this.baseUrl, Number(res.updatedAt) || Date.now());
        }
        store.clearDirtySections?.();
        const wm = getRepoWatermarks(this.baseUrl);
        if (cachedCrmMod?.crmRepo) wm.crm = Number(cachedCrmMod.crmRepo.version || 0);
        if (cachedAccMod?.accRepo) wm.acc = Number(cachedAccMod.accRepo.version || 0);
        if (cachedOrdersMod?.ordersMetaRepo) wm.ordersMeta = Number(cachedOrdersMod.ordersMetaRepo.version || 0);

        return {
          ok: true,
          rev: res?.rev,
          delta: sentDelta,
          resolvedConflict: attempt > 1,
          message:
            attempt > 1
              ? 'تغییرات دو دستگاه با هم ادغام و روی سرور ذخیره شد.'
              : sentDelta
                ? 'تغییرات جدید (همگام‌سازی سریع دلتا) روی سرور ذخیره شد.'
                : 'تغییرات با موفقیت روی سرور ذخیره شد.',
        };
      } catch (err) {
        if (err.status === 409 && attempt < maxRetries) {
          await this.pull({ forceFull: true });
          await sleep(250 * Math.pow(2, attempt - 1));
          continue;
        }
        throw err;
      }
    }
    throw new Error('همگام‌سازی پس از چند تلاش انجام نشد؛ دوباره امتحان کنید.');
  }

  async saveTeamUsers(nextUsers, auditMessage = 'به‌روزرسانی فهرست اعضای تیم') {
    store.update((s) => {
      s.users = nextUsers;
    }, auditMessage, ['users']);
    return { ok: true, localOnly: true };
  }

  async createServerBackup({ encrypt = false, passphrase = '' } = {}) {
    const body = encrypt || passphrase
      ? JSON.stringify({ encrypt: true, ...(passphrase ? { passphrase } : {}) })
      : '{}';
    const res = await this.#request('/backups', { method: 'POST', body });
    return {
      ok: true,
      file: res?.file,
      encrypted: Boolean(res?.encrypted),
      message: res?.encrypted
        ? `پشتیبان رمزنگاری‌شده روی سرور ذخیره شد (${res?.file || 'ok'}).`
        : `نسخه پشتیبان روی سرور ذخیره شد (${res?.file || 'ok'}).`,
    };
  }

  async listServerBackups() { return this.#request('/backups'); }
  async cleanupServerBackups() { return this.#request('/backups/cleanup', { method: 'POST', body: '{}' }); }

  async downloadServerBackup(fileName) {
    this.#assertConfig();
    const token = sessionStore.getToken();
    const res = await fetch(`${this.baseUrl}/backups/${encodeURIComponent(fileName)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401) sessionStore.clear('unauthorized');
    if (!res.ok) {
      throw new Error(
        res.status === 403 ? 'دسترسی این کار برای حساب شما فعال نیست.' : `HTTP ${res.status}`
      );
    }
    return res.text();
  }

  async getSupabaseStatus() {
    return this.#request('/supabase/status');
  }

  async extractSupabaseCustomers({ tables = null, persistToServer = false, applyToLocal = false } = {}) {
    const res = await this.#request('/supabase/customers/extract', {
      method: 'POST',
      body: JSON.stringify({
        ...(Array.isArray(tables) && tables.length ? { tables } : {}),
        persistToServer: Boolean(persistToServer),
      }),
    });
    if (applyToLocal && Array.isArray(res?.customers) && res.customers.length > 0) {
      applyExtractedSupabaseCustomers(res);
    }
    if (Number.isInteger(res?.rev)) {
      writeRev(this.baseUrl, res.rev);
    }
    return res;
  }
}

export function applyExtractedSupabaseCustomers(res) {
  if (!res || (!Array.isArray(res.customers) && !Array.isArray(res.orders))) {
    return { added: 0, updated: 0, ordersAdded: 0 };
  }
  let added = 0;
  let updated = 0;
  let ordersAdded = 0;

  store.update(
    (s) => {
      // ۱) ادغام سفارش‌ها و خریدهای استخراج‌شده بدون بازگردانی بایگانی‌ها
      const incomingOrders = Array.isArray(res.backupPayload?.orders)
        ? res.backupPayload.orders
        : Array.isArray(res.orders)
          ? res.orders
          : [];
      if (incomingOrders.length) {
        const curOrders = Array.isArray(s.orders) ? [...s.orders] : [];
        const byOrdId = new Map();
        const byOrdCode = new Map();
        for (const o of curOrders) {
          if (!o) continue;
          if (o.id) byOrdId.set(o.id, o);
          if (Number(o.code) >= 1001) byOrdCode.set(Number(o.code), o);
        }
        for (const incOrd of incomingOrders) {
          if (!incOrd) continue;
          const hit =
            (incOrd.id && byOrdId.get(incOrd.id)) ||
            (Number(incOrd.code) >= 1001 && byOrdCode.get(Number(incOrd.code))) ||
            null;
          if (!hit) {
            const cleanOrd = { ...incOrd, updatedAt: Date.now() };
            curOrders.push(cleanOrd);
            if (cleanOrd.id) byOrdId.set(cleanOrd.id, cleanOrd);
            if (Number(cleanOrd.code) >= 1001) byOrdCode.set(Number(cleanOrd.code), cleanOrd);
            ordersAdded += 1;
          } else {
            if (!hit.barcode && incOrd.barcode) hit.barcode = incOrd.barcode;
            if (!hit.city && incOrd.city) hit.city = incOrd.city;
            if (!hit.address && incOrd.address) hit.address = incOrd.address;
            if (!hit.postalCode && incOrd.postalCode) hit.postalCode = incOrd.postalCode;
            if (!hit.notes && incOrd.notes) hit.notes = incOrd.notes;
            hit.updatedAt = Date.now();
          }
        }
        s.orders = curOrders;
      }

      // ۲) ادغام سفارش‌های لینکی
      if (Array.isArray(res.linkOrders) && res.linkOrders.length) {
        s.linkOrders = mergeById(s.linkOrders, res.linkOrders);
      }

      // ۳) ادغام مشتریان یکتا
      const current = Array.isArray(s.customers) ? [...s.customers] : [];
      const byPhone = new Map();
      const byId = new Map();

      for (const c of current) {
        if (!c) continue;
        const digits = String(c.phone || '').replace(/\D/g, '');
        const key = digits.length >= 10 ? digits.slice(-10) : '';
        if (key) byPhone.set(key, c);
        if (c.id) byId.set(c.id, c);
      }

      for (const inc of res.customers || []) {
        if (!inc) continue;
        const digits = String(inc.canonicalPhone || inc.phone || '').replace(/\D/g, '');
        const key = digits.length >= 10 ? digits.slice(-10) : '';
        const existing = (key && byPhone.get(key)) || (inc.id && byId.get(inc.id)) || null;
        if (!existing) {
          const created = {
            id: inc.id,
            code: inc.code,
            name: inc.name || 'مشتری',
            phone: inc.phone || '',
            city: inc.city || '',
            address: inc.address || '',
            postalCode: inc.postalCode || '',
            birthday: inc.birthday || '',
            instagram: inc.instagram || '',
            email: inc.email || '',
            favoriteColor: inc.favoriteColor || '',
            favoriteStyle: inc.favoriteStyle || '',
            shoeSize: inc.shoeSize || '',
            bonusPoints: Number(inc.bonusPoints) || 0,
            archived: Boolean(inc.archived),
            notes: inc.notes || '',
            updatedAt: Date.now(),
          };
          current.push(created);
          if (key) byPhone.set(key, created);
          if (created.id) byId.set(created.id, created);
          added += 1;
        } else {
          if ((!existing.code || existing.code < 1001) && inc.code >= 1001) existing.code = inc.code;
          if ((!existing.name || existing.name === 'مشتری') && inc.name) existing.name = inc.name;
          if (!existing.phone && inc.phone) existing.phone = inc.phone;
          if (!existing.city && inc.city) existing.city = inc.city;
          if (!existing.address && inc.address) existing.address = inc.address;
          if (!existing.postalCode && inc.postalCode) existing.postalCode = inc.postalCode;
          if (!existing.birthday && inc.birthday) existing.birthday = inc.birthday;
          if (!existing.instagram && inc.instagram) existing.instagram = inc.instagram;
          if (!existing.email && inc.email) existing.email = inc.email;
          if (!existing.favoriteColor && inc.favoriteColor) existing.favoriteColor = inc.favoriteColor;
          if (!existing.favoriteStyle && inc.favoriteStyle) existing.favoriteStyle = inc.favoriteStyle;
          if (!existing.shoeSize && inc.shoeSize) existing.shoeSize = inc.shoeSize;
          if (!existing.notes && inc.notes) existing.notes = inc.notes;
          existing.updatedAt = Date.now();
          updated += 1;
        }
      }

      s.customers = current;
    },
    `استخراج و ادغام ${(res.customers || []).length} مشتری و ${(res.orders || []).length} سفارش از Supabase`,
    ['orders', 'customers', 'linkOrders']
  );

  if (res.crmData && typeof res.crmData === 'object') {
    getCrmRepo()
      .then((repo) => repo.importSnapshot(res.crmData))
      .catch(() => {});
  }

  return { added, updated, ordersAdded };
}

export function getActiveAdapter() {
  const { settings } = store.getState();
  if (settings.backendMode === 'rest') {
    return new DockerRestAdapter(settings.domesticBaseUrl || '/api/v1');
  }
  return new LocalAdapter();
}

export function getSupabaseAdapter() {
  const { settings } = store.getState();
  return new DockerRestAdapter(settings.domesticBaseUrl || '/api/v1');
}
