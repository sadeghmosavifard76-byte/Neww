/**
 * لایه انتزاعی اتصال به سرور (Backend Adapter Pattern)
 *
 * هدف معماری:
 * کدهای رابط کاربری (UI) هرگز مستقیماً با Supabase یا API خاصی درگیر نمی‌شوند.
 * امروز می‌توانید روی GitHub Pages با حالت Local یا Supabase کار کنید و فردا
 * بدون تغییر یک خط در صفحات UI، با تعویض حالت به 'rest' به سرور داخلی ایران مهاجرت کنید.
 */

import { sessionStore } from '../core/security.js';
import { store } from '../core/store.js';
import { crmRepo } from '../core/crmEngine.js';

/**
 * ادغام هوشمند آرایه‌ها هنگام تعارض هم‌زمانی (Optimistic Concurrency Merge)
 */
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

/**
 * تفکیک داده‌های عمومی عملیاتی (سفارش/ارسال) از داده‌های حساس (حسابداری/مشتریان/تماس)
 */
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
    },
  };
}

class LocalAdapter {
  name = 'حالت محلی امن';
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

class SupabaseAdapter {
  name = 'ابر Supabase';
  constructor(url, anonKey) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.anonKey = String(anonKey || '').trim();
  }

  #assertConfig() {
    if (!this.url || !this.anonKey) {
      throw new Error('آدرس و کلید عمومی Supabase در تنظیمات وارد نشده است.');
    }
    const parsed = new URL(this.url);
    if (parsed.protocol !== 'https:') {
      throw new Error('اتصال به Supabase فقط از طریق HTTPS مجاز است.');
    }
  }

  async #request(path, options = {}) {
    this.#assertConfig();
    const token = sessionStore.getToken();
    const headers = {
      apikey: this.anonKey,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${this.url}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) {
        throw new Error(json?.msg || json?.message || `HTTP ${res.status}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck() {
    try {
      this.#assertConfig();
      if (!sessionStore.isAuthenticated()) {
        return { ok: false, mode: 'supabase', message: 'نیاز به ورود کاربری (JWT در حافظه)' };
      }
      await this.#request('/rest/v1/app_state?id=eq.main&select=id,rev');
      return { ok: true, mode: 'supabase', message: 'متصل به Supabase (همگام)' };
    } catch (err) {
      return { ok: false, mode: 'supabase', message: err.message };
    }
  }

  async login(email, password) {
    const data = await this.#request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    sessionStore.set({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      user: data.user,
      expiresIn: data.expires_in || 3600,
    });
    return { ok: true, user: data.user };
  }

  async pull() {
    const rows = await this.#request('/rest/v1/app_state?id=in.(main,priv)&select=id,data,rev');
    const mainRow = rows?.find((r) => r.id === 'main')?.data || {};
    const privRow = rows?.find((r) => r.id === 'priv')?.data || {};
    store.update((s) => {
      if (Array.isArray(mainRow.orders)) s.orders = mergeById(s.orders, mainRow.orders);
      if (Array.isArray(mainRow.parcels)) s.parcels = mergeById(s.parcels, mainRow.parcels);
      if (Array.isArray(mainRow.linkOrders)) s.linkOrders = mergeById(s.linkOrders, mainRow.linkOrders);
      if (Array.isArray(privRow.customers)) s.customers = mergeById(s.customers, privRow.customers);
      if (Array.isArray(privRow.calls)) s.calls = mergeById(s.calls, privRow.calls);
      if (Array.isArray(privRow.expenses)) s.expenses = mergeById(s.expenses, privRow.expenses);
    }, 'همگام‌سازی دریافت از Supabase');
    return { ok: true, merged: true, message: 'داده‌ها از Supabase دریافت و ادغام شدند.' };
  }

  async push() {
    const state = store.getState();
    const { publicPart, privatePart } = splitPayload(state);
    const userEmail = sessionStore.getUser()?.email || state.settings.operatorName;
    await this.#request('/rest/v1/app_state?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([
        { id: 'main', data: publicPart, rev: state.rev, updated_by: userEmail },
        { id: 'priv', data: privatePart, rev: state.rev, updated_by: userEmail },
      ]),
    });
    return { ok: true, message: 'تغییرات با موفقیت به Supabase ارسال شد.' };
  }
}

/**
 * آداپتور استاندارد سرور داخلی ایران (REST API)
 * قرارداد مسیرهای پیشنهادی بک‌اند (Node/Django/Laravel/Go):
 * - GET  /health
 * - POST /auth/login       -> { accessToken, expiresIn, user }
 * - GET  /sync/snapshot    -> { publicPart, privatePart, rev }
 * - PUT  /sync/snapshot    -> { publicPart, privatePart, rev }
 */
class DomesticRestAdapter {
  name = 'سرور داخلی (REST API)';
  constructor(baseUrl) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
  }

  #assertConfig() {
    if (!this.baseUrl) {
      throw new Error('آدرس سرور داکر/داخلی در تنظیمات وارد نشده است (مثلاً /api/v1 یا https://domain.ir/api/v1).');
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
      'X-Requested-With': 'EmperorLeatherWeb',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${this.baseUrl}${path}`, { ...options, headers });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      throw new Error(json?.error || json?.message || `HTTP ${res.status}`);
    }
    return json;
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
    return { ok: true, merged: true, message: 'تمام داده‌ها و CRM از سرور دریافت و ادغام شد.' };
  }

  async push() {
    const state = store.getState();
    const payload = { ...splitPayload(state), rev: state.rev };
    await this.#request('/sync/snapshot', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return { ok: true, message: 'داده‌ها روی سرور داخلی ذخیره شد.' };
  }
}

export function getActiveAdapter() {
  const { settings } = store.getState();
  if (settings.backendMode === 'supabase') {
    return new SupabaseAdapter(settings.supabaseUrl, settings.supabaseAnonKey);
  }
  if (settings.backendMode === 'rest') {
    return new DomesticRestAdapter(settings.domesticBaseUrl);
  }
  return new LocalAdapter();
}
