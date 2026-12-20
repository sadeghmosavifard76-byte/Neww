// Security Core: XSS escaping, URL/image validation, CSV neutralization, safe JSON, SHA-256, RBAC, RAM session.
const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
  '/': '&#x2F;',
});

// ایمن‌سازی متن پیش از درج در قالب HTML
export function esc(value) {
  return String(value ?? '').replace(/[&<>"'`/]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

// اعتبارسنجی آدرس اینترنتی در href/src
export function safeUrl(url) {
  const raw = String(url ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!raw) return '#';
  if (/^(tel:|sms:|mailto:)/i.test(raw)) {
    return raw.replace(/["'<>`]/g, (ch) => encodeURIComponent(ch));
  }
  if (/^https?:/i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '#';
      if (parsed.username || parsed.password) return '#';
      return parsed.toString().replace(/["'<>`]/g, (ch) => encodeURIComponent(ch));
    } catch {
      return '#';
    }
  }
  return '#';
}

// اعتبارسنجی امن تصویر Base64 (بدون SVG)
export function safeImageDataUrl(url, maxLen = 2_400_000) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > maxLen) return '';
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

// محافظت سلول‌های CSV در برابر Formula Injection
export function sanitizeCsvCell(value) {
  let str = String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r?\n/g, ' ')
    .trim();
  if (/^[=+\-@|\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// تجزیه امن JSON بدون Prototype Pollution
export function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.length) return fallback;
  try {
    if (
      !raw.includes('__proto__') &&
      !raw.includes('constructor') &&
      !raw.includes('prototype') &&
      !raw.includes('\\u')
    ) {
      return JSON.parse(raw);
    }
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

// پاک‌سازی و کوتاه‌سازی ورودی متنی کاربر
const CLEAN_TEXT_DIRTY_RE = /[\u0000-\u001F\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]| {2}/;

export function cleanText(value, maxLen = 200) {
  if (value === null || value === undefined || value === '') return '';
  const s = typeof value === 'string' ? value : String(value);
  if (!CLEAN_TEXT_DIRTY_RE.test(s)) {
    const t = s.trim();
    return t.length > maxLen ? t.slice(0, maxLen) : t;
  }
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

// هش SHA-256 برای بررسی تغییرات داده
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

// تولید شناسه یکتای ایمن
export function uid(prefix = 'id') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * جدول کامل مجوزهای ریز (PERMG) مطابق سامانه مرجع امپراطور چرم
 */
export const PERMG = Object.freeze([
  {
    group: 'سفارش‌ها — مشاهده و فیلتر',
    section: 'o',
    items: [
      { key: 'o.filter', label: 'فیلترهای پیشرفته و جستجو' },
      { key: 'o.payf', label: 'فیلتر روش پرداخت و بیعانه' },
      { key: 'o.urgent', label: 'مشاهده هشدارهای فوری' },
      { key: 'o.unship', label: 'مشاهده صف ارسال‌نشده‌ها' },
    ],
  },
  {
    group: 'سفارش‌ها — خروجی و ارتباط',
    section: 'o',
    items: [
      { key: 'o.export', label: 'خروجی اکسل (CSV)' },
      { key: 'o.copy', label: 'کپی جدول برای اکسل' },
      { key: 'o.print', label: 'چاپ و PDF سفارش‌ها' },
      { key: 'o.sms', label: 'ارسال پیامک / واتساپ / پیام‌رسان' },
    ],
  },
  {
    group: 'سفارش‌ها — ثبت و ویرایش',
    section: 'o',
    items: [
      { key: 'o.import', label: 'ورود سفارش از اکسل / فایل' },
      { key: 'o.manual', label: 'ثبت دستی سفارش' },
      { key: 'o.edit', label: 'ویرایش سفارش و وضعیت کاری' },
      { key: 'o.flag', label: 'ستاره‌دار / نشان‌گذاری سفارش' },
      { key: 'o.note', label: 'ثبت یادداشت و پیگیری دستی' },
      { key: 'o.pay', label: 'ویرایش پرداخت، بیعانه و تعویض' },
      { key: 'o.img', label: 'مدیریت عکس‌های سفارش' },
      { key: 'o.lists', label: 'ویرایش فهرست فروشنده/تأمین‌کننده/رنگ' },
      { key: 'o.review', label: 'تأیید و رد سفارش‌های لینکی' },
    ],
  },
  {
    group: 'سفارش‌ها — بایگانی و حذف نرم',
    section: 'o',
    items: [
      { key: 'o.importdel', label: 'حذف ردیف در پیش‌نمایش ورود اکسل' },
      { key: 'o.listdel', label: 'بایگانی و بازگردانی سفارش' },
    ],
  },
  {
    group: 'کد رهگیری و رسید پستی',
    section: 'p',
    items: [
      { key: 'p.smart', label: 'تطبیق هوشمند بارکدها' },
      { key: 'p.clear', label: 'پاک کردن/جایگزینی بارکد سفارش' },
      { key: 'p.pdfed', label: 'تحلیل PDF رسید پستی' },
      { key: 'p.barcode', label: 'ثبت دستی بارکد ۲۴ رقمی' },
      { key: 'p.pickpdf', label: 'انتخاب فایل PDF رسید' },
      { key: 'p.pickx', label: 'انتخاب فایل اکسل/متن رسید' },
      { key: 'p.confirm', label: 'تأیید نهایی رسیدهای استخراج‌شده' },
      { key: 'p.bulk', label: 'اطلاع‌رسانی نوبتی بارکدها' },
      { key: 'p.addapp', label: 'افزودن مرسوله به اپ' },
      { key: 'p.paste', label: 'چسباندن متن خام رسید' },
    ],
  },
  {
    group: 'بسته‌بندی',
    section: 'w',
    items: [
      { key: 'w.pack', label: 'تیک بسته‌بندی و تغییر وضعیت آماده‌سازی' },
    ],
  },
  {
    group: 'حسابداری و داده خصوصی',
    section: 'priv',
    items: [
      { key: 'priv.view', label: 'دسترسی به داده‌های خصوصی (CRM و حسابداری)' },
      { key: 'acc.exp', label: 'مشاهده هزینه‌ها' },
      { key: 'acc.csv', label: 'خروجی اکسل حسابداری' },
      { key: 'acc.add', label: 'ثبت هزینه متفرقه' },
      { key: 'acc.miss', label: 'تکمیل قیمت خریدهای ناقص' },
      { key: 'acc.set', label: 'تنظیمات حسابداری' },
      { key: 'acc.edit', label: 'ذخیره اعداد مالی سفارش' },
      { key: 'acc.del', label: 'حذف نرم هزینه حسابداری' },
      { key: 'acc.close', label: 'بستن ماه حسابداری' },
      { key: 'acc.unlock', label: 'باز کردن ماه بسته‌شده (فقط سرپرست)' },
      { key: 'acc.audit', label: 'مشاهده لاگ ممیزی حسابداری' },
      { key: 'payroll.view', label: 'مشاهده حقوق پرسنل' },
      { key: 'payroll.manage', label: 'مدیریت پرونده و فیش حقوقی' },
      { key: 'payroll.pay', label: 'پرداخت حقوق پرسنل' },
      { key: 'commitments.view', label: 'مشاهده تعهدات و بدهی‌ها' },
      { key: 'commitments.manage', label: 'ثبت و ویرایش تعهدات و قراردادها' },
      { key: 'commitments.pay', label: 'ثبت پرداخت تعهدات' },
    ],
  },
]);

const ALL_SECTION_PERMS = Object.freeze({
  o: PERMG.filter((g) => g.section === 'o').flatMap((g) => g.items.map((i) => i.key)),
  p: PERMG.filter((g) => g.section === 'p').flatMap((g) => g.items.map((i) => i.key)),
  w: PERMG.filter((g) => g.section === 'w').flatMap((g) => g.items.map((i) => i.key)),
  priv: PERMG.filter((g) => g.section === 'priv').flatMap((g) => g.items.map((i) => i.key)),
});

/**
 * جدول نقش‌ها و مجوزهای استاندارد (RBAC)
 * نکته امنیتی: در اتصال به سرور داکر، دسترسی به داده‌های خصوصی/حسابداری
 * در سمت سرور (server/server.mjs) نیز بر اساس توکن JWT بررسی و اعمال می‌شود.
 */
export const ROLE_PRESETS = Object.freeze({
  admin: {
    label: '⭐ مدیر کل',
    sections: ['o', 'p', 'w', 'priv', 'v2', 'w1'],
    permissions: ['*'],
  },
  accountant: {
    label: '🧾 حسابدار',
    sections: ['o', 'priv', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view',
      'o.filter', 'o.payf', 'o.export', 'o.copy', 'o.print',
      'customers.view',
      'analytics.view',
      'priv.view',
      'accounting.view', 'accounting.edit',
      'acc.exp', 'acc.csv', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit', 'acc.del',
      'acc.ledger', 'acc.close', 'acc.settle', 'acc.supplier', 'acc.cheque', 'acc.backup',
      'payroll.view', 'payroll.manage', 'payroll.pay',
      'commitments.view', 'commitments.manage', 'commitments.pay',
      // عمداً بدون acc.unlock و acc.audit طبق سیاست دسترسی
      'data.view',
      'tools.export',
    ],
  },
  operator: {
    label: 'کارمند فروش و پشتیبانی',
    sections: ['o', 'p', 'w', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view', 'orders.create', 'orders.edit', 'orders.message',
      'o.filter', 'o.payf', 'o.urgent', 'o.unship', 'o.export', 'o.copy', 'o.print', 'o.sms',
      'o.import', 'o.manual', 'o.edit', 'o.flag', 'o.note', 'o.pay', 'o.img', 'o.review', 'o.importdel',
      'parcels.view', 'parcels.import',
      'p.smart', 'p.pdfed', 'p.barcode', 'p.pickpdf', 'p.pickx', 'p.confirm', 'p.bulk', 'p.addapp', 'p.paste',
      'packing.view', 'packing.update', 'w.pack',
      'customers.view', 'customers.edit',
      'crm.view', 'crm.create',
      'analytics.view',
      'chat.use',
    ],
  },
  packer: {
    label: 'مسئول بسته‌بندی و ارسال',
    sections: ['o', 'p', 'w', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view', 'o.filter', 'o.unship', 'o.print',
      'packing.view', 'packing.update', 'w.pack',
      'parcels.view', 'parcels.import',
      'p.smart', 'p.pdfed', 'p.barcode', 'p.pickpdf', 'p.pickx', 'p.confirm', 'p.addapp', 'p.paste',
      'chat.use',
    ],
  },
  viewer: {
    label: 'فقط‌مشاهده',
    sections: ['o', 'p', 'v2'],
    permissions: [
      'today.view', 'orders.view', 'o.filter', 'o.unship', 'parcels.view', 'analytics.view',
    ],
  },
});

/**
 * تابع مرکزی کنترل دسترسی (can)
 * - admin همه‌چیز دارد
 * - کاربر بدون v2 (legacy) همه‌ی کارهای بخش‌های موجود در sections[] خود را دارد (به‌جز acc.unlock/acc.audit)
 * - کاربر با v2 فقط مجوزهای صریح موجود در permissions یا sections خود را دارد
 * - اگر w1 نباشد، مجوزهای نوشتنی مسدود می‌شوند
 */
const WRITE_PERMS = new Set([
  'orders.create', 'orders.edit', 'packing.update', 'parcels.import', 'customers.edit', 'crm.create',
  'o.import', 'o.manual', 'o.edit', 'o.flag', 'o.note', 'o.pay', 'o.img', 'o.lists', 'o.review',
  'o.importdel', 'o.listdel', 'p.smart', 'p.clear', 'p.barcode', 'p.confirm', 'p.addapp', 'w.pack',
  'accounting.edit', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit', 'acc.del', 'acc.close', 'acc.unlock',
  'payroll.manage', 'payroll.pay', 'commitments.manage', 'commitments.pay',
]);

export function can(roleState, permission) {
  if (!roleState || !permission) return false;
  if (roleState.isAdmin || roleState.role === 'admin' || roleState.permissions?.includes('*')) {
    return true;
  }
  const sections = Array.isArray(roleState.sections) ? roleState.sections : [];
  const perms = Array.isArray(roleState.permissions) ? roleState.permissions : [];
  const hasV2 = sections.includes('v2');

  // کاربر بدون v2: همه کارهای بخش‌هایش را دارد (به شرط داشتن w1 برای عملیات نوشتن)
  if (!hasV2 && sections.length > 0) {
    if (permission === 'acc.unlock' || permission === 'acc.audit') return false;
    if (WRITE_PERMS.has(permission) && !sections.includes('w1')) return false;
    if (sections.includes(permission)) return true;
    const prefix = permission.split('.')[0];
    if (prefix === 'orders' && sections.includes('o')) return true;
    if (prefix === 'parcels' && sections.includes('p')) return true;
    if (prefix === 'packing' && sections.includes('w')) return true;
    if ((prefix === 'accounting' || prefix === 'acc') && sections.includes('priv')) return true;
    for (const sec of ['o', 'p', 'w', 'priv']) {
      if (sections.includes(sec) && ALL_SECTION_PERMS[sec]?.includes(permission)) return true;
    }
    if (permission === 'today.view') return true;
  }

  // کاربر با v2 یا فهرست مجوز صریح
  if (sections.length > 0 && WRITE_PERMS.has(permission) && !sections.includes('w1') && !perms.includes(permission)) {
    return false;
  }
  return perms.includes(permission) || sections.includes(permission);
}

export function hasPermission(roleState, permission) {
  return can(roleState, permission);
}

const LEGACY_TOKEN_KEYS = ['emperor_token', 'emperor_access_token', 'accessToken', 'auth_token', 'jwt_token'];

function scrubLegacyTokenStorage() {
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const st = globalThis[name];
      if (!st) continue;
      for (const k of LEGACY_TOKEN_KEYS) if (st.getItem(k) !== null) st.removeItem(k);
    } catch { /* ignore */ }
  }
}

class MemorySessionStore {
  #token = null;
  #user = null;
  #issuedAt = 0;
  #expiresAt = 0;
  #timer = null;
  #listeners = new Set();

  constructor() { scrubLegacyTokenStorage(); }

  #stopTimer() {
    if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
  }

  #marginMs() { return this.#expiresAt - this.#issuedAt > 30000 ? 15000 : 0; }

  set({ accessToken, user = null, expiresIn = 3600 }) {
    this.#stopTimer();
    scrubLegacyTokenStorage();
    const tok = typeof accessToken === 'string' && accessToken.trim() ? accessToken.trim() : null;
    if (!tok) { this.clear(); return; }
    const now = Date.now();
    this.#token = tok;
    this.#user = user || null;
    this.#issuedAt = now;
    this.#expiresAt = now + Math.round(Math.max(0.05, Number(expiresIn) || 3600) * 1000);
    const delay = Math.max(20, Math.min(this.#expiresAt - now - this.#marginMs(), 2147483647));
    this.#timer = setTimeout(() => this.clear('expired'), delay);
    this.#timer?.unref?.();
  }

  getToken() {
    if (!this.#token) return null;
    if (Date.now() >= this.#expiresAt - this.#marginMs()) { this.clear('expired'); return null; }
    return this.#token;
  }

  getUser() { return this.getToken() ? this.#user : null; }
  getExpiresAt() { return this.getToken() ? this.#expiresAt : 0; }
  getRemainingSeconds() { return this.getToken() ? Math.max(0, Math.floor((this.#expiresAt - Date.now()) / 1000)) : 0; }
  isAuthenticated() { return Boolean(this.getToken()); }

  onExpired(fn) {
    if (typeof fn !== 'function') return () => {};
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  clear(reason = '') {
    this.#stopTimer();
    const had = Boolean(this.#token || this.#user);
    this.#token = null;
    this.#user = null;
    this.#issuedAt = 0;
    this.#expiresAt = 0;
    scrubLegacyTokenStorage();
    if (had && reason) {
      for (const fn of Array.from(this.#listeners)) { try { fn(reason); } catch { /* ignore */ } }
    }
  }
}

export const sessionStore = new MemorySessionStore();

/** منبع واحد نام نمایشی کاربر: اول نام حساب واردشده، بعد ایمیل (هرگز برچسب نقش نشان داده نمی‌شود) */
export function resolveUserDisplayName(state = null, sessUser = undefined) {
  const u = sessUser === undefined ? sessionStore.getUser() : sessUser;
  if (u && typeof u === 'object') {
    const nm = cleanText(u.name || '', 60);
    if (nm) return nm;
    const em = cleanText(u.email || '', 120);
    if (em) return em;
    return 'کاربر';
  }
  return cleanText(state?.settings?.operatorName || '', 60) || 'کاربر';
}
