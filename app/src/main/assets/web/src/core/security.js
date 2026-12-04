/**
 * ماژول امنیت مرکزی (Security Core)
 *
 * شامل:
 * - خنثی‌سازی XSS (HTML Escaping)
 * - اعتبارسنجی پروتکل لینک‌ها (جلوگیری از javascript: و data: مخرب)
 * - محافظت در برابر CSV Formula Injection هنگام خروجی اکسل
 * - تجزیه امن JSON (جلوگیری از Prototype Pollution)
 * - هش استاندارد SHA-256 از طریق Web Crypto API
 * - کنترل دسترسی مبتنی بر نقش (RBAC)
 */

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
  '/': '&#x2F;',
});

/**
 * ایمن‌سازی متن پیش از درج در قالب HTML
 * @param {unknown} value
 * @returns {string}
 */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"'`/]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * اعتبارسنجی آدرس اینترنتی برای جلوگیری از تزریق اسکریپت در href/src
 * @param {string} url
 * @returns {string}
 */
export function safeUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '#';
  if (/^(https?:|tel:|sms:|mailto:)/i.test(raw)) {
    return raw;
  }
  return '#';
}

/**
 * محافظت سلول‌های CSV/Excel در برابر Formula Injection (=, +, -, @)
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeCsvCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * تجزیه امن JSON با حذف کلیدهای خطرناک Prototype Pollution
 * @template T
 * @param {string} raw
 * @param {T} fallback
 * @returns {T}
 */
export function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw, (key, val) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return val;
    });
  } catch {
    return fallback;
  }
}

/**
 * پاک‌سازی و کوتاه‌سازی ورودی متنی کاربر
 * @param {unknown} value
 * @param {number} maxLen
 * @returns {string}
 */
export function cleanText(value, maxLen = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * محاسبه هش SHA-256 استاندارد برای بررسی تغییرات داده
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function sha256Hex(text) {
  if (globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(String(text));
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback FNV-1a only for non-secure HTTP localhost previews without WebCrypto
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * تولید شناسه یکتای ایمن
 * @param {string} prefix
 * @returns {string}
 */
export function uid(prefix = 'id') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * جدول نقش‌ها و مجوزهای استاندارد (RBAC)
 * نکته امنیتی: در اتصال به سرور داکر، دسترسی به داده‌های خصوصی/حسابداری
 * در سمت سرور (server/server.mjs) نیز بر اساس توکن JWT بررسی و اعمال می‌شود.
 */
export const ROLE_PRESETS = Object.freeze({
  admin: {
    label: '⭐ سرپرست / مدیر کل',
    permissions: ['*'],
  },
  accountant: {
    label: '🧾 حسابدار',
    permissions: [
      'today.view',
      'orders.view',
      'customers.view',
      'analytics.view',
      'priv.view',
      'accounting.view', 'accounting.edit',
      'acc.exp', 'acc.csv', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit',
      'acc.ledger', 'acc.close', 'acc.settle', 'acc.supplier', 'acc.cheque', 'acc.backup',
      // عمداً بدون acc.unlock و acc.audit طبق سیاست دسترسی
      'tools.export',
    ],
  },
  operator: {
    label: 'اپراتور فروش و CRM',
    permissions: [
      'today.view',
      'orders.view', 'orders.create', 'orders.edit', 'orders.message',
      'parcels.view', 'parcels.import',
      'packing.view', 'packing.update',
      'customers.view', 'customers.edit',
      'crm.view', 'crm.create',
      'analytics.view',
      'chat.use',
    ],
  },
  packer: {
    label: 'مسئول بسته‌بندی و ارسال',
    permissions: [
      'today.view',
      'orders.view',
      'packing.view', 'packing.update',
      'parcels.view', 'parcels.import',
      'chat.use',
    ],
  },
  viewer: {
    label: 'مشاهده‌گر (فقط خواندن)',
    permissions: [
      'today.view', 'orders.view', 'parcels.view', 'analytics.view',
    ],
  },
});

export function hasPermission(roleState, permission) {
  if (!roleState) return false;
  if (roleState.isAdmin || roleState.permissions?.includes('*')) return true;
  return Boolean(roleState.permissions?.includes(permission));
}

/**
 * نگهداری توکن احراز هویت صرفاً در حافظه RAM مرورگر (هرگز در localStorage ذخیره نمی‌شود)
 */
class MemorySessionStore {
  #token = null;
  #refreshToken = null;
  #user = null;
  #expiresAt = 0;

  set({ accessToken, refreshToken = null, user = null, expiresIn = 3600 }) {
    this.#token = accessToken || null;
    this.#refreshToken = refreshToken || null;
    this.#user = user || null;
    this.#expiresAt = Date.now() + expiresIn * 1000;
  }

  getToken() {
    if (!this.#token) return null;
    if (Date.now() > this.#expiresAt - 15000) return null;
    return this.#token;
  }

  getRefreshToken() {
    return this.#refreshToken;
  }

  getUser() {
    return this.#user;
  }

  isAuthenticated() {
    return Boolean(this.getToken());
  }

  clear() {
    this.#token = null;
    this.#refreshToken = null;
    this.#user = null;
    this.#expiresAt = 0;
  }
}

export const sessionStore = new MemorySessionStore();
