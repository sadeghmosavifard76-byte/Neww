/**
 * لایه اتصال به سرور یکپارچه «امپراطور چرم» (Backend Adapter — مرحله ۸)
 *
 * دو حالت استاندارد:
 * 1. LocalAdapter      : اجرای مستقل و آفلاین روی مرورگر یا اپلیکیشن اندروید (+ بکاپ IndexedDB)
 * 2. DockerRestAdapter : همگام‌سازی مشترک وب و اپلیکیشن اندروید با سرور داکر اختصاصی (/api/v1)
 *    - قفل نسخه خوش‌بینانه (rev / expectedRev)
 *    - حل خودکار تداخل 409 Conflict با دریافت، ادغام ایمن و ارسال مجدد (Exponential Backoff)
 *    - عدم بازگردانی سفارش‌های بایگانی/حذف‌شده هنگام ادغام چنددستگاهی
 */

import { sessionStore, safeJsonParse } from '../core/security.js';
import { store } from '../core/store.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo } from '../core/accountingEngine.js';
import { ordersMetaRepo } from '../core/ordersEngine.js';

// آخرین نسخه‌ای که این دستگاه با هر سرور همگام کرده؛ بعد از بستن برنامه هم می‌ماند
const REV_KEY = 'emperor_sync_rev:';
const revMemory = new Map();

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

/**
 * ادغام ایمن رکوردها بر اساس شناسه و updatedAt
 * قاعده ضد بازگشت حذف/بایگانی: اگر رکوردی در هر سمت بایگانی یا soft-delete شده باشد،
 * در ادغام زنده نمی‌شود مگر آنکه یک عمل بازگردانی صریح با timestamp جدیدتر ثبت شده باشد.
 */
export function mergeById(localArr = [], remoteArr = []) {
  const map = new Map();
  for (const item of remoteArr) {
    if (item && item.id) map.set(item.id, { ...item });
  }
  for (const item of localArr) {
    if (!item || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, { ...item });
      continue;
    }
    const localTime = Number(item.updatedAt || 0);
    const remoteTime = Number(prev.updatedAt || 0);
    const winner = localTime >= remoteTime ? { ...item } : { ...prev };
    // محافظت از بایگانی و حذف نرم (archive/del) در تداخل دو دستگاه
    if (prev.archived || item.archived) {
      const restoredExplicitly =
        (item.restoredAt && item.restoredAt > Math.max(prev.archivedAt || 0, remoteTime)) ||
        (prev.restoredAt && prev.restoredAt > Math.max(item.archivedAt || 0, localTime));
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

function splitPayload(state) {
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
  async push() {
    await store.saveSnapshot();
    return { ok: true, message: 'نسخه پشتیبان روی دستگاه ذخیره شد.' };
  }
  async saveTeamUsers(nextUsers, auditMessage = 'به‌روزرسانی فهرست اعضای تیم') {
    store.update((s) => {
      s.users = nextUsers;
    }, auditMessage);
    return { ok: true, localOnly: true };
  }
}

/**
 * آداپتور سرور داکر اختصاصی امپراطور چرم (REST API v1)
 * - GET  /api/v1/health
 * - POST /api/v1/auth/login       -> { accessToken, expiresIn, user }
 * - GET  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev }
 * - PUT  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev } (409 on rev conflict)
 * - GET  /api/v1/link-orders      -> { linkOrders }
 * - POST /api/v1/backups          -> { ok, file } (Admin only)
 */
class DockerRestAdapter {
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
    const timer = setTimeout(() => controller.abort(), String(path).startsWith("/sync") ? 300000 : 12000);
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
        const err = new Error(json?.error || json?.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = json?.code || '';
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
    sessionStore.set({
      accessToken: data.accessToken,
      user: data.user,
      expiresIn: data.expiresIn || 3600,
    });
    return { ok: true, user: data.user };
  }

  async pull() {
    const data = await this.#request('/sync/snapshot');
    const syncedBefore = readRev(this.baseUrl) !== null;
    if (data?.publicPart?.ordersMeta) {
      ordersMetaRepo.importSnapshot(data.publicPart.ordersMeta, { merge: true });
    }
    store.update((s) => {
      if (Array.isArray(data?.publicPart?.orders)) s.orders = mergeById(s.orders, data.publicPart.orders);
      if (Array.isArray(data?.publicPart?.parcels)) s.parcels = mergeById(s.parcels, data.publicPart.parcels);
      if (Array.isArray(data?.publicPart?.linkOrders)) s.linkOrders = mergeById(s.linkOrders, data.publicPart.linkOrders);
      if (Array.isArray(data?.privatePart?.customers)) s.customers = mergeById(s.customers, data.privatePart.customers);
      if (Array.isArray(data?.privatePart?.calls)) s.calls = mergeById(s.calls, data.privatePart.calls);
      if (Array.isArray(data?.privatePart?.expenses)) s.expenses = mergeById(s.expenses, data.privatePart.expenses);
      if (data?.privatePart?.legacyArchive && typeof data.privatePart.legacyArchive === 'object') {
        const prevArch = s.legacyArchive && typeof s.legacyArchive === 'object' ? s.legacyArchive : { importedAt: 0, sources: [], buckets: {} };
        const incArch = data.privatePart.legacyArchive;
        s.legacyArchive = {
          importedAt: Math.max(Number(prevArch.importedAt) || 0, Number(incArch.importedAt) || 0),
          sources: Array.from(new Set([...(prevArch.sources || []), ...(incArch.sources || [])])),
          buckets: { ...(prevArch.buckets || {}), ...(incArch.buckets || {}) },
        };
      }
    }, 'همگام‌سازی دریافت از سرور داکر');
    if (data?.privatePart?.crmData) {
      crmRepo.importSnapshot(data.privatePart.crmData);
    }
    if (data?.privatePart?.accData) {
      accRepo.importSnapshot(data.privatePart.accData, { keepLocal: syncedBefore });
    }
    if (Number.isInteger(data?.rev)) {
      writeRev(this.baseUrl, data.rev);
    }
    return { ok: true, merged: true, rev: readRev(this.baseUrl), message: 'اطلاعات از سرور دریافت و با این دستگاه ادغام شد.' };
  }

  async push(maxRetries = 3) {
    let attempt = 0;
    while (attempt < maxRetries) {
      attempt += 1;
      const state = store.getState();
      const knownRev = readRev(this.baseUrl);
      const payload = {
        ...splitPayload(state),
        rev: state.rev,
        ...(knownRev !== null ? { expectedRev: knownRev } : {}),
      };
      try {
        const res = await this.#request('/sync/snapshot', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (Number.isInteger(res?.rev)) {
          writeRev(this.baseUrl, res.rev);
        }
        return {
          ok: true,
          rev: res?.rev,
          resolvedConflict: attempt > 1,
          message:
            attempt > 1
              ? 'تغییرات دو دستگاه با هم ادغام و روی سرور ذخیره شد.'
              : 'تغییرات با موفقیت روی سرور ذخیره شد.',
        };
      } catch (err) {
        if (err.status === 409 && attempt < maxRetries) {
          await this.pull();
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
    }, auditMessage);
    return { ok: true, localOnly: true };
  }

  async createServerBackup() {
    const res = await this.#request('/backups', { method: 'POST', body: '{}' });
    return { ok: true, file: res?.file, message: `نسخه پشتیبان روی سرور ذخیره شد (${res?.file || 'ok'}).` };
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

  store.update((s) => {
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
  }, `استخراج و ادغام ${(res.customers || []).length} مشتری و ${(res.orders || []).length} سفارش از Supabase`);

  if (res.crmData && typeof res.crmData === 'object') {
    crmRepo.importSnapshot(res.crmData);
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
