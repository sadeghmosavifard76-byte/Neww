/**
 * لایه اتصال به سرور یکپارچه «امپراطور چرم» (Backend Adapter)
 *
 * دو حالت استاندارد:
 * 1. LocalAdapter      : اجرای مستقل و آفلاین روی مرورگر یا اپلیکیشن اندروید (+ بکاپ IndexedDB)
 * 2. DockerRestAdapter : همگام‌سازی مشترک وب و اپلیکیشن اندروید با سرور داکر اختصاصی (/api/v1)
 */

import { sessionStore } from '../core/security.js';
import { store } from '../core/store.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo } from '../core/accountingEngine.js';

let lastSyncedRev = null;

function mergeById(localArr = [], remoteArr = []) {
  const map = new Map();
  for (const item of remoteArr) {
    if (item && item.id) map.set(item.id, item);
  }
  for (const item of localArr) {
    if (!item || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      map.set(item.id, item);
    }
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
    },
    privatePart: {
      customers: state.customers,
      calls: state.calls,
      expenses: state.expenses,
      accountingSettings: state.accountingSettings,
      teamChat: state.teamChat,
      supportChat: state.supportChat,
      auditLog: state.auditLog,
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

class LocalAdapter {
  name = 'حالت محلی (آفلاین)';
  async healthCheck() {
    return { ok: true, mode: 'local', message: 'ذخیره‌سازی محلی + بکاپ IndexedDB فعال است' };
  }
  async login() {
    return { ok: true, user: { email: 'local@device', role: 'admin' } };
  }
  async pull() {
    return { ok: true, merged: false, message: 'داده‌ها به‌صورت محلی روی همین دستگاه ذخیره می‌شوند.' };
  }
  async push() {
    await store.saveSnapshot();
    return { ok: true, message: 'اسنپ‌شات محلی با موفقیت ثبت شد.' };
  }
}

/**
 * آداپتور سرور داکر اختصاصی امپراطور چرم (REST API v1)
 * - GET  /api/v1/health
 * - POST /api/v1/auth/login       -> { accessToken, expiresIn, user }
 * - GET  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev }
 * - PUT  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev }
 */
class DockerRestAdapter {
  name = 'سرور داکر امپراطور چرم';
  constructor(baseUrl) {
    this.baseUrl = normalizeApiBase(baseUrl);
  }

  #assertConfig() {
    if (!this.baseUrl) {
      throw new Error('آدرس سرور داکر در تنظیمات وارد نشده است (مثلاً /api/v1 یا https://domain.ir/api/v1).');
    }
    if (this.baseUrl.startsWith('/')) return;
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('آدرس سرور باید با https:// یا http:// شروع شود.');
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
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) {
        throw new Error(json?.error || json?.message || `HTTP ${res.status}`);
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
      return { ok: true, mode: 'rest', message: 'متصل به سرور داکر امپراطور چرم' };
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
    if (Number.isInteger(data?.rev)) {
      lastSyncedRev = data.rev;
    }
    store.update((s) => {
      if (Array.isArray(data?.publicPart?.orders)) s.orders = mergeById(s.orders, data.publicPart.orders);
      if (Array.isArray(data?.publicPart?.parcels)) s.parcels = mergeById(s.parcels, data.publicPart.parcels);
      if (Array.isArray(data?.publicPart?.linkOrders)) s.linkOrders = mergeById(s.linkOrders, data.publicPart.linkOrders);
      if (Array.isArray(data?.privatePart?.customers)) s.customers = mergeById(s.customers, data.privatePart.customers);
      if (Array.isArray(data?.privatePart?.calls)) s.calls = mergeById(s.calls, data.privatePart.calls);
      if (Array.isArray(data?.privatePart?.expenses)) s.expenses = mergeById(s.expenses, data.privatePart.expenses);
    }, 'همگام‌سازی دریافت از سرور داکر');
    if (data?.privatePart?.crmData) {
      crmRepo.importSnapshot(data.privatePart.crmData);
    }
    if (data?.privatePart?.accData) {
      accRepo.importSnapshot(data.privatePart.accData);
    }
    return { ok: true, merged: true, message: 'تمام داده‌ها، CRM و حسابداری از سرور داکر دریافت و ادغام شد.' };
  }

  async push() {
    const state = store.getState();
    const payload = {
      ...splitPayload(state),
      rev: state.rev,
      ...(lastSyncedRev !== null ? { expectedRev: lastSyncedRev } : {}),
    };
    const res = await this.#request('/sync/snapshot', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (Number.isInteger(res?.rev)) {
      lastSyncedRev = res.rev;
    }
    return { ok: true, rev: res?.rev, message: 'تغییرات روی سرور داکر ذخیره شد.' };
  }
}

export function getActiveAdapter() {
  const { settings } = store.getState();
  if (settings.backendMode === 'rest') {
    return new DockerRestAdapter(settings.domesticBaseUrl || '/api/v1');
  }
  return new LocalAdapter();
}
