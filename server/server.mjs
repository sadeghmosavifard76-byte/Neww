/**
 * سرور اختصاصی و سبک «امپراطور چرم» (Docker-Ready · Zero External Dependencies)
 *
 * امکانات:
 * 1. سرو مستقیم وب‌سایت کامل امپراطور چرم از پوشه web/ با هدرهای امنیتی استاندارد
 * 2. ارائه API همگام‌سازی REST v1 برای اتصال همزمان وب‌سایت و اپلیکیشن اندروید:
 *    - GET  /api/v1/health
 *    - POST /api/v1/auth/login
 *    - GET  /api/v1/sync/snapshot
 *    - PUT  /api/v1/sync/snapshot   (قفل نسخه خوش‌بینانه rev + حفظ بایگانی + لاگ ممیزی append-only)
 *    - POST /api/v1/link-orders     (عمومی با Rate-Limit و اعتبارسنجی عکس Base64، بدون افشای سفارش دیگران)
 *    - GET  /api/v1/link-orders     (نیازمند ورود)
 *    - GET  /api/v1/backups         (فقط مدیر)
 *    - POST /api/v1/backups         (فقط مدیر — بکاپ روزانه اتمیک روی دیسک)
 * 3. ذخیره‌سازی ایمن و اتمیک داده‌ها روی Docker Volume (/data/db.json)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  getSupabaseConfig,
  checkSupabaseHealth,
  extractSupabaseCustomers,
  normalizeIranPhone,
} from './supabaseCustomers.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const WEB_ROOT = path.resolve(process.env.WEB_ROOT || path.join(__dirname, '..', 'web'));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, '.jwt_secret');
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15MB
const MAX_LINK_IMAGE_BYTES = 1.5 * 1024 * 1024; // 1.5MB per data:image
const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS || 86400 * 7); // 7 روز
const LINK_RATE_WINDOW_MS = Number(process.env.LINK_RATE_WINDOW_MS || 60_000);
const LINK_RATE_MAX = Number(process.env.LINK_RATE_MAX || 10);
const API_RATE_WINDOW_MS = Number(process.env.API_RATE_WINDOW_MS || 60_000);
const API_RATE_MAX = Number(process.env.API_RATE_MAX || 240);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeJsonParse(raw) {
  return JSON.parse(raw, (key, val) => (DANGEROUS_KEYS.has(key) ? undefined : val));
}

function stripDangerousKeys(value) {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      out[k] = stripDangerousKeys(v);
    }
    return out;
  }
  return value;
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

function loadOrCreateJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return process.env.JWT_SECRET.trim();
  }
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const saved = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (saved.length >= 32) return saved;
    }
  } catch {
    // fallback to fresh secret
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
  } catch {
    // ignore if read-only
  }
  return generated;
}

const JWT_SECRET = loadOrCreateJwtSecret();

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@emperor.local').trim().toLowerCase();
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const ACCOUNTANT_EMAIL = (process.env.ACCOUNTANT_EMAIL || 'accountant@emperor.local').trim().toLowerCase();
const ACCOUNTANT_PASSWORD = (process.env.ACCOUNTANT_PASSWORD || '').trim();
const STAFF_EMAIL = (process.env.STAFF_EMAIL || 'staff@emperor.local').trim().toLowerCase();
const STAFF_PASSWORD = (process.env.STAFF_PASSWORD || '').trim();
const VIEWER_EMAIL = (process.env.VIEWER_EMAIL || 'viewer@emperor.local').trim().toLowerCase();
const VIEWER_PASSWORD = (process.env.VIEWER_PASSWORD || '').trim();

const ROUTE_ROLES = Object.freeze({
  'GET:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff', 'viewer'],
  'PUT:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff'],
  'GET:/api/v1/link-orders': ['admin', 'accountant', 'staff', 'viewer'],
  'GET:/api/v1/backups': ['admin'],
  'POST:/api/v1/backups': ['admin'],
  'GET:/api/v1/supabase/status': ['admin', 'accountant'],
  'POST:/api/v1/supabase/customers/extract': ['admin', 'accountant'],
});

function canAccessPrivate(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'accountant'));
}

function hasRouteRole(user, routeKey) {
  const allowed = ROUTE_ROLES[routeKey];
  return Boolean(user && Array.isArray(allowed) && allowed.includes(user.role));
}

function isValidLinkImageDataUrl(val) {
  if (!val) return true;
  if (typeof val !== 'string') return false;
  if (val.length > Math.ceil(MAX_LINK_IMAGE_BYTES * 1.4)) return false;
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(val.trim());
}

// آدرس واقعی کاربر: فقط آخرین مقدار X-Forwarded-For (افزوده‌شده توسط پروکسی) و فقط وقتی اتصال از شبکه داخلی است
function clientIp(req) {
  const peer = String(req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  const fromProxy = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i.test(peer);
  const last = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return fromProxy && last ? last : peer;
}

// محدودیت تلاش ناموفق ورود
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_PER_IP = 8;
const LOGIN_MAX_TOTAL = 200;
const loginFails = new Map();
function recentFails(key) {
  const list = (loginFails.get(key) || []).filter((ts) => Date.now() - ts < LOGIN_WINDOW_MS);
  if (list.length) loginFails.set(key, list);
  else loginFails.delete(key);
  return list;
}
function loginBlocked(ip) {
  return recentFails(`ip:${ip}`).length >= LOGIN_MAX_PER_IP || recentFails('all').length >= LOGIN_MAX_TOTAL;
}
function recordLoginFail(ip) {
  for (const key of [`ip:${ip}`, 'all']) loginFails.set(key, [...recentFails(key), Date.now()]);
}

// سقف کلی فرم عمومی سفارش (حتی اگر آدرس‌ها عوض شوند)
const LINK_GLOBAL_PER_HOUR = Number(process.env.LINK_GLOBAL_PER_HOUR || 60);
const LINK_MAX_PENDING = 500;
const LINK_MAX_TOTAL_BYTES = 60 * 1024 * 1024;
let linkGlobal = [];

// Per-IP in-memory rate limiter for public link-order submissions
const linkRateMap = new Map();
function checkLinkRateLimit(req) {
  const ip = clientIp(req);
  linkGlobal = linkGlobal.filter((ts) => Date.now() - ts < 3_600_000);
  if (linkGlobal.length >= LINK_GLOBAL_PER_HOUR) return false;
  const now = Date.now();
  const bucket = (linkRateMap.get(ip) || []).filter((ts) => now - ts < LINK_RATE_WINDOW_MS);
  if (bucket.length >= LINK_RATE_MAX) {
    linkRateMap.set(ip, bucket);
    return false;
  }
  bucket.push(now);
  linkGlobal.push(now);
  linkRateMap.set(ip, bucket);
  return true;
}

// Per-IP general API rate limiter
const apiRateMap = new Map();
function checkApiRateLimit(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const bucket = (apiRateMap.get(ip) || []).filter((ts) => now - ts < API_RATE_WINDOW_MS);
  if (bucket.length >= API_RATE_MAX) {
    apiRateMap.set(ip, bucket);
    return false;
  }
  bucket.push(now);
  apiRateMap.set(ip, bucket);
  if (apiRateMap.size > 5000) {
    for (const [k, v] of apiRateMap.entries()) {
      if (!v.length || now - v[v.length - 1] > API_RATE_WINDOW_MS) apiRateMap.delete(k);
    }
  }
  return true;
}

/**
 * ادغام ایمن بخش عمومی:
 * - جلوگیری از حذف دائمی سفارش‌های موجود روی سرور
 * - حفظ archived: true و om[id].del: true مگر آنکه بازگردانی صریح با restoredAt جدیدتر ارسال شود
 */
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** مقدار هم‌نوع نباشد (مثلاً null به جای فهرست)، مقدار قبلی سرور حفظ می‌شود */
function keepShape(prev = {}, incoming = {}) {
  const out = stripDangerousKeys(isPlainObject(incoming) ? incoming : {});
  for (const [key, val] of Object.entries(prev)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (!(key in out)) out[key] = val;
    else if (Array.isArray(val) && !Array.isArray(out[key])) out[key] = val;
    else if (isPlainObject(val) && !isPlainObject(out[key])) out[key] = val;
  }
  return out;
}

/** هیچ ردیفی حذف نمی‌شود: ردیف‌های غایب در درخواست از سرور برگردانده می‌شوند */
function keepMissingRows(prevList, nextList) {
  if (!Array.isArray(prevList)) return nextList;
  if (!Array.isArray(nextList)) return prevList;
  const keyOf = (r) => (r && typeof r === 'object' ? r.id ?? JSON.stringify(r) : r);
  const seen = new Set(nextList.map(keyOf));
  return [...nextList, ...prevList.filter((r) => !seen.has(keyOf(r)))];
}

const PUBLIC_SYNC_SECTIONS = new Set([
  'schemaVersion',
  'orders',
  'parcels',
  'linkOrders',
  'lists',
  'templates',
  'ordersMeta',
]);

const PRIVATE_SYNC_SECTIONS = new Set([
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

const DELTA_ARRAY_SECTIONS = new Set(['orders', 'parcels', 'linkOrders', 'customers', 'calls', 'expenses']);

function mergeRowsByIdDelta(prevList, nextList) {
  if (!Array.isArray(prevList)) return Array.isArray(nextList) ? nextList : [];
  if (!Array.isArray(nextList)) return prevList;
  const byId = new Map();
  const extras = [];
  for (const row of prevList) {
    if (row && typeof row === 'object' && row.id) byId.set(row.id, { ...row });
    else extras.push(row);
  }
  for (const row of nextList) {
    if (!row || typeof row !== 'object') continue;
    if (!row.id) {
      extras.push(row);
      continue;
    }
    const prev = byId.get(row.id);
    if (!prev) {
      byId.set(row.id, { ...row });
      continue;
    }
    const mergedRow = { ...prev, ...row };
    if (prev.archived && !row.archived) {
      const restored = Number(row.restoredAt || 0) > Number(prev.updatedAt || 0);
      if (!restored) mergedRow.archived = true;
    }
    if (prev.deletedAt && !row.deletedAt) mergedRow.deletedAt = prev.deletedAt;
    byId.set(row.id, mergedRow);
  }
  return [...byId.values(), ...extras];
}

function mergePublicPartSecurely(prevPublic = {}, rawIncoming = {}, user = {}, { delta = false } = {}) {
  const incomingPublic = keepShape(prevPublic, rawIncoming);
  const merged = { ...prevPublic, ...incomingPublic };

  if (Array.isArray(prevPublic.orders) && Array.isArray(incomingPublic.orders)) {
    const prevById = new Map(prevPublic.orders.filter((o) => o && o.id).map((o) => [o.id, o]));
    const nextById = new Map(incomingPublic.orders.filter((o) => o && o.id).map((o) => [o.id, { ...o }]));

    for (const [id, prevOrd] of prevById.entries()) {
      const nextOrd = nextById.get(id);
      if (!nextOrd) {
        if (delta) {
          // در ارسال دلتا، رکوردهای نیامده بدون تغییر باقی می‌مانند (بایگانی نمی‌شوند)
          nextById.set(id, { ...prevOrd });
        } else {
          // در ارسال کامل، هیچ سفارشی دائماً پاک نمی‌شود؛ در صورت نبودن در payload، بایگانی حفظ می‌شود
          nextById.set(id, { ...prevOrd, archived: true });
        }
      } else if (prevOrd.archived && !nextOrd.archived) {
        const explicitlyRestored = Number(nextOrd.restoredAt || 0) > Number(prevOrd.updatedAt || 0);
        if (!explicitlyRestored) {
          nextOrd.archived = true;
        }
      }
    }
    merged.orders = Array.from(nextById.values());
  }

  // حفظ om[id].del: true در متادیتای سفارش
  const prevOm = prevPublic?.ordersMeta?.om;
  const nextOm = incomingPublic?.ordersMeta?.om;
  if (prevOm && typeof prevOm === 'object' && nextOm && typeof nextOm === 'object') {
    const safeOm = delta ? { ...prevOm, ...nextOm } : { ...nextOm };
    for (const [id, meta] of Object.entries(prevOm)) {
      if (meta && meta.del && !safeOm[id]?.del && !safeOm[id]?.restoredAt) {
        safeOm[id] = { ...(safeOm[id] || {}), del: true, dby: meta.dby || '' };
      }
    }
    merged.ordersMeta = { ...(delta ? prevPublic.ordersMeta : {}), ...incomingPublic.ordersMeta, om: safeOm };
  }

  // سفارش‌های لینکی و مرسوله‌ها فقط حذف نرم دارند
  for (const key of ['linkOrders', 'parcels']) {
    if (prevPublic[key]) {
      merged[key] = delta
        ? mergeRowsByIdDelta(prevPublic[key], incomingPublic[key])
        : keepMissingRows(prevPublic[key], incomingPublic[key]);
    }
  }
  if (user.role !== 'admin') {
    for (const restricted of ['users', 'roles', 'settings']) {
      if (restricted in prevPublic) merged[restricted] = prevPublic[restricted];
      else delete merged[restricted];
    }
    if (prevPublic.templates) merged.templates = keepMissingRows(prevPublic.templates, incomingPublic.templates);
    if (isPlainObject(prevPublic.lists)) {
      const lists = { ...incomingPublic.lists };
      for (const [k, v] of Object.entries(prevPublic.lists)) lists[k] = keepMissingRows(v, lists[k]);
      merged.lists = lists;
    }
  }

  return merged;
}

function mergePrivatePartSecurely(prevPrivate = {}, rawIncoming = {}, user, { delta = false } = {}) {
  const incomingPrivate = keepShape(prevPrivate, rawIncoming);
  if (delta) {
    for (const key of ['customers', 'calls', 'expenses']) {
      if (Array.isArray(prevPrivate[key]) && Array.isArray(incomingPrivate[key])) {
        incomingPrivate[key] = mergeRowsByIdDelta(prevPrivate[key], incomingPrivate[key]);
      }
    }
  } else if (user.role !== 'admin') {
    for (const key of ['customers', 'calls', 'expenses']) {
      if (prevPrivate[key]) incomingPrivate[key] = keepMissingRows(prevPrivate[key], incomingPrivate[key]);
    }
  }
  const prevAcc = prevPrivate?.accData;
  const nextAcc = incomingPrivate?.accData;
  const merged = { ...incomingPrivate };

  // Append-only activity log enforcement
  const prevLog = Array.isArray(prevPrivate?.auditLog) ? prevPrivate.auditLog : [];
  const nextLog = Array.isArray(incomingPrivate?.auditLog) ? incomingPrivate.auditLog : [];
  if (prevLog.length || nextLog.length) {
    const seenLogIds = new Set(prevLog.map((e) => e?.id).filter(Boolean));
    const newLogs = nextLog.filter((e) => e && e.id && !seenLogIds.has(e.id));
    merged.auditLog = [...newLogs, ...prevLog].slice(0, 1000);
  }

  if (nextAcc && typeof nextAcc === 'object') {
    const safeAcc = { ...nextAcc };

    // Append-only accounting audit log enforcement
    const prevAudit = Array.isArray(prevAcc?.audit) ? prevAcc.audit : [];
    const nextAudit = Array.isArray(nextAcc?.audit) ? nextAcc.audit : [];
    const seenIds = new Set(prevAudit.map((e) => e?.id).filter(Boolean));
    const appended = nextAudit.filter((e) => e && e.id && !seenIds.has(e.id));
    safeAcc.audit = [...appended, ...prevAudit].slice(0, 5000);

    // Non-admin users (including accountant) cannot unlock an already-closed accounting period.
    if (user.role !== 'admin' && prevAcc?.periods && typeof prevAcc.periods === 'object') {
      const nextPeriods = { ...(nextAcc.periods || {}) };
      for (const [ym, meta] of Object.entries(prevAcc.periods)) {
        if (meta && meta.closedAt && !nextPeriods[ym]?.closedAt) {
          nextPeriods[ym] = meta;
        }
      }
      safeAcc.periods = nextPeriods;
    }

    merged.accData = safeAcc;
  }

  return merged;
}

const rawAllowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://appassets.androidplatform.net')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (rawAllowedOrigins.includes('*')) {
  console.warn('SECURITY WARNING: Wildcard "*" in ALLOWED_ORIGINS is ignored for authenticated API safety.');
}
const ALLOWED_ORIGINS = new Set(rawAllowedOrigins.filter((o) => o !== '*'));

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
});

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64').toString('utf8');
}

function signToken(payload) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(
    JSON.stringify({ ...payload, iat: now, exp: now + TOKEN_TTL_SECONDS })
  );
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsedHeader = safeJsonParse(base64UrlDecode(header));
    if (!isPlainObject(parsedHeader) || parsedHeader.alg !== 'HS256' || parsedHeader.typ !== 'JWT') {
      return null;
    }
    const data = safeJsonParse(base64UrlDecode(body));
    if (!isPlainObject(data) || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

function safeCompare(a, b) {
  if (!a || !b) return false;
  const h1 = crypto.createHash('sha256').update(String(a)).digest();
  const h2 = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function readDb() {
  if (!fs.existsSync(DB_FILE)) {
    return { publicPart: {}, privatePart: {}, rev: 1, updatedAt: Date.now() };
  }
  try {
    const parsed = safeJsonParse(fs.readFileSync(DB_FILE, 'utf8'));
    if (isPlainObject(parsed)) return parsed;
  } catch (err) {
    console.error('DB read failed:', err.message);
  }
  // هرگز فایل خراب را خالی فرض نکن؛ وگرنه ذخیره بعدی همه چیز را پاک می‌کند
  throw Object.assign(new Error('فایل اطلاعات سرور خوانده نشد. از پشتیبان بازیابی کنید.'), { status: 503, expose: true });
}

/** پیش از اولین تغییر هر روز یک نسخه خودکار نگه می‌دارد (۱۴ روز آخر) */
function dailyAutoBackup() {
  if (!fs.existsSync(DB_FILE)) return;
  const target = path.join(BACKUPS_DIR, `auto_${new Date().toISOString().slice(0, 10)}.json`);
  if (fs.existsSync(target)) return;
  fs.copyFileSync(DB_FILE, target);
  const old = fs.readdirSync(BACKUPS_DIR).filter((f) => f.startsWith('auto_')).sort().slice(0, -14);
  for (const f of old) fs.unlinkSync(path.join(BACKUPS_DIR, f));
}

function writeDbAtomic(nextData) {
  dailyAutoBackup();
  const tmpFile = `${DB_FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextData, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DB_FILE);
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(Object.assign(new Error('حجم درخواست بیش از حد مجاز است.'), { status: 413 }));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      let raw = Buffer.concat(chunks);
      if (String(req.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
        try {
          raw = zlib.gunzipSync(raw, { maxOutputLength: limit });
        } catch (e) {
          const tooBig = e && e.code === 'ERR_BUFFER_TOO_LARGE';
          reject(Object.assign(new Error(tooBig ? 'حجم درخواست بیش از حد مجاز است.' : 'فشرده‌سازی نامعتبر است.'), { status: tooBig ? 413 : 400 }));
          return;
        }
      }
      const text = raw.toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = safeJsonParse(text);
        if (!parsed || typeof parsed !== 'object') throw new Error('bad');
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('ساختار JSON نامعتبر است.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function setCommonHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(req, res, status, payload) {
  setCommonHeaders(req, res);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  };
  let body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length > 65536 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    body = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  res.writeHead(status, headers);
  res.end(body);
}

// اثر انگشت رمز: با تغییر رمز، ورودهای قبلی همان نقش باطل می‌شوند
function passwordVersion(role) {
  const pw = {
    admin: ADMIN_PASSWORD,
    accountant: ACCOUNTANT_PASSWORD,
    staff: STAFF_PASSWORD,
    viewer: VIEWER_PASSWORD,
  }[role];
  return pw ? crypto.createHmac('sha256', JWT_SECRET).update(`pv:${role}:${pw}`).digest('hex').slice(0, 16) : '';
}

function authenticate(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const user = verifyToken(auth.slice(7).trim());
  if (!user || !user.pv || user.pv !== passwordVersion(user.role)) return null;
  return user;
}

function cleanStr(val, max = 200) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function handleApi(req, res, pathname) {
  if (req.method === 'OPTIONS') {
    setCommonHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname !== '/api/v1/health' && !checkApiRateLimit(req)) {
    return sendJson(req, res, 429, { error: 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.' });
  }

  if (pathname === '/api/v1/health' && req.method === 'GET') {
    const db = readDb();
    return sendJson(req, res, 200, {
      ok: true,
      service: 'امپراطور چرم',
      version: '5.1',
      authConfigured: Boolean(ADMIN_PASSWORD),
      rev: db.rev || 1,
      updatedAt: db.updatedAt || Date.now(),
    });
  }

  if (pathname === '/api/v1/auth/login' && req.method === 'POST') {
    if (!ADMIN_PASSWORD) {
      return sendJson(req, res, 503, {
        error: 'رمز ورود مدیر (ADMIN_PASSWORD) در فایل تنظیمات سرور (.env) تعیین نشده است.',
      });
    }
    const ip = clientIp(req);
    if (loginBlocked(ip)) {
      return sendJson(req, res, 429, { error: 'تلاش ناموفق زیاد بود. ۱۵ دقیقه دیگر دوباره امتحان کنید.' });
    }
    const body = await readJsonBody(req, 4096);
    // بررسی دوباره پس از دریافت بدنه تا درخواست‌های هم‌زمان از سقف رد نشوند
    if (loginBlocked(ip)) {
      return sendJson(req, res, 429, { error: 'تلاش ناموفق زیاد بود. ۱۵ دقیقه دیگر دوباره امتحان کنید.' });
    }
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    let role = '';
    if (email === ADMIN_EMAIL && safeCompare(password, ADMIN_PASSWORD)) {
      role = 'admin';
    } else if (ACCOUNTANT_PASSWORD && email === ACCOUNTANT_EMAIL && safeCompare(password, ACCOUNTANT_PASSWORD)) {
      role = 'accountant';
    } else if (STAFF_PASSWORD && email === STAFF_EMAIL && safeCompare(password, STAFF_PASSWORD)) {
      role = 'staff';
    } else if (VIEWER_PASSWORD && email === VIEWER_EMAIL && safeCompare(password, VIEWER_PASSWORD)) {
      role = 'viewer';
    }

    if (!role) {
      recordLoginFail(ip);
      return sendJson(req, res, 401, { error: 'ایمیل یا رمز عبور نادرست است.' });
    }

    const user = { email, role, hasPrivateAccess: role === 'admin' || role === 'accountant' };
    const accessToken = signToken({ ...user, pv: passwordVersion(role) });
    return sendJson(req, res, 200, {
      accessToken,
      expiresIn: TOKEN_TTL_SECONDS,
      user,
    });
  }

  // Stage 7: Public rate-limited customer link-order submission (INSERT ONLY, never returns other orders)
  if (pathname === '/api/v1/link-orders' && req.method === 'POST') {
    if (!checkLinkRateLimit(req)) {
      return sendJson(req, res, 429, { error: 'تعداد درخواست‌های ثبت سفارش بیش از حد مجاز است. کمی بعد تلاش کنید.' });
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    const name = cleanStr(body.name, 80);
    const phone = cleanStr(body.phone, 24);
    const product = cleanStr(body.product, 160);
    const amount = Number(body.amount) || 0;

    if (!name || !phone || !product) {
      return sendJson(req, res, 400, { error: 'نام، شماره تماس و محصول الزامی است.' });
    }
    if (!Number.isFinite(amount) || amount < 0) {
      return sendJson(req, res, 400, { error: 'مبلغ نامعتبر است.' });
    }

    const photo = body.photo || '';
    const receipt = body.receipt || '';
    const images = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
    if (
      !isValidLinkImageDataUrl(photo) ||
      !isValidLinkImageDataUrl(receipt) ||
      images.some((img) => !isValidLinkImageDataUrl(img))
    ) {
      return sendJson(req, res, 400, { error: 'فرمت یا حجم تصویر پیوست نامعتبر است (فقط JPEG/PNG/WebP مجاز است).' });
    }

    const db = readDb();
    const list = Array.isArray(db.publicPart?.linkOrders) ? [...db.publicPart.linkOrders] : [];
    const newItem = {
      id: `lnk_${crypto.randomBytes(16).toString('hex')}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      name,
      phone,
      city: cleanStr(body.city, 40),
      address: cleanStr(body.address, 260),
      postal_code: cleanStr(body.postal_code || body.postalCode, 14),
      product,
      color: cleanStr(body.color, 40),
      size: cleanStr(body.size, 24),
      amount: Math.round(amount),
      seller: cleanStr(body.seller || body.s, 40),
      note: cleanStr(body.note, 300),
      photo,
      receipt,
      images,
      status: 'new',
    };
    const pending = list.filter((l) => l?.status === 'new' && !l.deletedAt).length;
    if (pending >= LINK_MAX_PENDING || JSON.stringify(list).length + JSON.stringify(newItem).length > LINK_MAX_TOTAL_BYTES) {
      return sendJson(req, res, 429, { error: 'ظرفیت دریافت سفارش آنلاین پر است. با فروشگاه تماس بگیرید.' });
    }
    list.unshift(newItem);

    const next = {
      ...db,
      publicPart: { ...(db.publicPart || {}), linkOrders: list },
      rev: (db.rev || 1) + 1,
      updatedAt: Date.now(),
    };
    writeDbAtomic(next);
    return sendJson(req, res, 201, { ok: true, id: newItem.id, createdAt: newItem.createdAt });
  }

  // Authenticated read of link orders
  if (pathname === '/api/v1/link-orders' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/link-orders')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه مشاهده سفارش‌های آنلاین را ندارد.' });
    }
    const db = readDb();
    return sendJson(req, res, 200, {
      ok: true,
      linkOrders: Array.isArray(db.publicPart?.linkOrders) ? db.publicPart.linkOrders : [],
    });
  }

  // Stage 8: Admin-only daily backups
  if (pathname === '/api/v1/backups' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/backups')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به ایجاد پشتیبان سرور است.' });
    }
    const db = readDb();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `backup_${stamp}_rev${db.rev || 1}.json`;
    const filePath = path.join(BACKUPS_DIR, fileName);
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ createdAt: Date.now(), createdBy: user.email, db }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return sendJson(req, res, 201, { ok: true, file: fileName, rev: db.rev || 1 });
  }

  if (pathname === '/api/v1/backups' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/backups')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به مشاهده فهرست پشتیبان‌های سرور است.' });
    }
    const files = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, 30);
    return sendJson(req, res, 200, { ok: true, backups: files });
  }

  if (pathname === '/api/v1/sync/snapshot' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/sync/snapshot')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه دریافت اطلاعات سرور را ندارد.' });
    }
    const db = readDb();
    const currentRev = db.rev || 1;
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const sinceRevParam = reqUrl.searchParams.get('sinceRev');
    if (sinceRevParam !== null && sinceRevParam !== '') {
      const sinceRev = Number(sinceRevParam);
      if (Number.isInteger(sinceRev) && sinceRev > 0 && sinceRev === currentRev) {
        return sendJson(req, res, 200, {
          unchanged: true,
          rev: currentRev,
          updatedAt: db.updatedAt || Date.now(),
        });
      }
    }

    const sinceUpdatedAtRaw = Number(reqUrl.searchParams.get('sinceUpdatedAt') || 0);
    const sinceUpdatedAt = Number.isFinite(sinceUpdatedAtRaw) && sinceUpdatedAtRaw > 0 ? sinceUpdatedAtRaw : 0;
    const sectionsParam = String(reqUrl.searchParams.get('sections') || '').trim();
    const requestedSections = sectionsParam
      ? sectionsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
      : null;

    const filterSectionValue = (key, val) => {
      if (!sinceUpdatedAt || !DELTA_ARRAY_SECTIONS.has(key) || !Array.isArray(val)) return val;
      return val.filter((item) => {
        if (!item || typeof item !== 'object') return false;
        const ts = Number(item.updatedAt || item.createdAt || item.at || 0);
        return ts === 0 || ts >= sinceUpdatedAt;
      });
    };

    const fullPub = db.publicPart || {};
    const fullPriv = canAccessPrivate(user) ? db.privatePart || {} : {};

    if (!requestedSections || !requestedSections.length) {
      let publicPart = fullPub;
      let privatePart = fullPriv;
      if (sinceUpdatedAt) {
        publicPart = {};
        for (const [k, v] of Object.entries(fullPub)) publicPart[k] = filterSectionValue(k, v);
        privatePart = {};
        for (const [k, v] of Object.entries(fullPriv)) privatePart[k] = filterSectionValue(k, v);
      }
      return sendJson(req, res, 200, {
        publicPart,
        privatePart,
        rev: currentRev,
        updatedAt: db.updatedAt || Date.now(),
        ...(sinceUpdatedAt ? { delta: true } : {}),
      });
    }

    const publicPart = {};
    const privatePart = {};
    const servedSections = [];
    for (const sec of requestedSections) {
      if (PUBLIC_SYNC_SECTIONS.has(sec) && sec in fullPub) {
        publicPart[sec] = filterSectionValue(sec, fullPub[sec]);
        servedSections.push(sec);
      } else if (PRIVATE_SYNC_SECTIONS.has(sec) && canAccessPrivate(user) && sec in fullPriv) {
        privatePart[sec] = filterSectionValue(sec, fullPriv[sec]);
        servedSections.push(sec);
      }
    }

    return sendJson(req, res, 200, {
      publicPart,
      privatePart,
      sections: servedSections,
      partial: true,
      ...(sinceUpdatedAt ? { delta: true } : {}),
      rev: currentRev,
      updatedAt: db.updatedAt || Date.now(),
    });
  }

  if (pathname === '/api/v1/sync/snapshot' && req.method === 'PUT') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'PUT:/api/v1/sync/snapshot')) {
      return sendJson(req, res, 403, { error: 'حساب کاربری شما فقط دسترسی مشاهده دارد و مجاز به ثبت تغییر روی سرور نیست.' });
    }
    const body = await readJsonBody(req);
    const prev = readDb();
    const currentRev = prev.rev || 1;
    const isDelta = body?.delta === true;

    // Optimistic concurrency check: reject stale client writes with 409 Conflict
    if (currentRev > 1 || (body.expectedRev !== undefined && body.expectedRev !== null)) {
      const expected = Number(body.expectedRev);
      if (!Number.isInteger(expected) || expected !== currentRev) {
        return sendJson(req, res, 409, {
          error: 'تداخل همزمانی: داده از دستگاه دیگری ویرایش شده است. ابتدا نسخه جدید را دریافت کنید.',
          code: 'CONFLICT',
          serverRev: currentRev,
        });
      }
    }

    const nextPublic =
      body.publicPart && typeof body.publicPart === 'object'
        ? mergePublicPartSecurely(prev.publicPart || {}, body.publicPart, user, { delta: isDelta })
        : prev.publicPart || {};

    const nextPrivate =
      canAccessPrivate(user) && body.privatePart && typeof body.privatePart === 'object'
        ? mergePrivatePartSecurely(prev.privatePart || {}, body.privatePart, user, { delta: isDelta })
        : prev.privatePart || {};

    const next = {
      publicPart: nextPublic,
      privatePart: nextPrivate,
      rev: currentRev + 1,
      updatedAt: Date.now(),
      updatedBy: user.email,
    };
    writeDbAtomic(next);
    return sendJson(req, res, 200, { ok: true, rev: next.rev, updatedAt: next.updatedAt, delta: isDelta });
  }

  // وضعیت اتصال Supabase (فقط مدیر و حسابدار — بدون افشای کلیدها)
  if (pathname === '/api/v1/supabase/status' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/supabase/status')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم و حسابدار مجاز به بررسی اتصال Supabase هستند.' });
    }
    const cfg = getSupabaseConfig(process.env);
    const health = await checkSupabaseHealth(cfg, { timeoutMs: 12000 });
    return sendJson(req, res, 200, { ok: true, ...health });
  }

  // استخراج دقیق و صفحه‌بندی‌شده داده مشتریان از Supabase (فقط مدیر و حسابدار)
  if (pathname === '/api/v1/supabase/customers/extract' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/supabase/customers/extract')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم و حسابدار مجاز به استخراج داده مشتریان از Supabase هستند.' });
    }
    const cfg = getSupabaseConfig(process.env);
    if (!cfg.configured) {
      return sendJson(req, res, 503, { error: cfg.reason });
    }

    const body = await readJsonBody(req, 64 * 1024);
    const requestedTables = Array.isArray(body?.tables)
      ? body.tables.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 25)
      : null;
    const persistToServer = body?.persistToServer === true;

    let result;
    try {
      result = await extractSupabaseCustomers(cfg, { tables: requestedTables });
    } catch (err) {
      const msg = cleanStr(err?.message, 220) || 'خطا در دریافت داده از Supabase';
      const status = msg.includes('نام جدول غیرمجاز') ? 400 : 502;
      return sendJson(req, res, status, { error: msg });
    }

    let persisted = false;
    let newRev = null;
    if (persistToServer && (result.customers.length > 0 || result.orders.length > 0)) {
      const prev = readDb();
      const prevPub = prev.publicPart && typeof prev.publicPart === 'object' ? prev.publicPart : {};
      const prevPriv = prev.privatePart && typeof prev.privatePart === 'object' ? prev.privatePart : {};

      // ۱) ادغام ایمن سفارش‌ها بدون بازگردانی بایگانی‌ها
      const existingOrders = Array.isArray(prevPub.orders) ? prevPub.orders : [];
      const ordersById = new Map();
      const ordersByCode = new Map();
      for (const o of existingOrders) {
        if (!o || typeof o !== 'object') continue;
        const copy = { ...o };
        if (copy.id) ordersById.set(copy.id, copy);
        if (Number(copy.code) >= 1001) ordersByCode.set(Number(copy.code), copy);
      }
      for (const incOrd of result.backupPayload?.orders || []) {
        const cur = (incOrd.id && ordersById.get(incOrd.id)) || (Number(incOrd.code) >= 1001 && ordersByCode.get(Number(incOrd.code))) || null;
        if (!cur) {
          const added = { ...incOrd, updatedAt: Date.now() };
          ordersById.set(added.id, added);
          if (Number(added.code) >= 1001) ordersByCode.set(Number(added.code), added);
        } else {
          const mergedOrd = {
            ...incOrd,
            ...cur,
            archived: Boolean(cur.archived || incOrd.archived),
            updatedAt: Date.now(),
          };
          ordersById.set(cur.id, mergedOrd);
        }
      }

      // ۲) ادغام ایمن سفارش‌های لینکی
      const existingLinks = Array.isArray(prevPub.linkOrders) ? prevPub.linkOrders : [];
      const linksById = new Map(existingLinks.filter((l) => l && l.id).map((l) => [l.id, { ...l }]));
      for (const lnk of result.linkOrders || []) {
        if (lnk && lnk.id && !linksById.has(lnk.id)) {
          linksById.set(lnk.id, { ...lnk });
        }
      }

      // ۳) ادغام ایمن مشتریان
      const existingCustomers = Array.isArray(prevPriv.customers) ? prevPriv.customers : [];
      const byPhoneOrId = new Map();

      for (const c of existingCustomers) {
        if (!c || typeof c !== 'object') continue;
        const ph = normalizeIranPhone(c.phone);
        const k = ph ? `ph:${ph}` : c.id ? `id:${c.id}` : '';
        if (k) byPhoneOrId.set(k, { ...c });
      }

      for (const incoming of result.customers) {
        const ph = incoming.canonicalPhone || normalizeIranPhone(incoming.phone);
        const k = ph ? `ph:${ph}` : `id:${incoming.id}`;
        const cur = byPhoneOrId.get(k);
        if (!cur) {
          byPhoneOrId.set(k, {
            id: incoming.id,
            code: incoming.code,
            name: incoming.name,
            phone: incoming.phone,
            city: incoming.city,
            address: incoming.address,
            postalCode: incoming.postalCode,
            birthday: incoming.birthday,
            instagram: incoming.instagram,
            email: incoming.email,
            favoriteColor: incoming.favoriteColor,
            favoriteStyle: incoming.favoriteStyle,
            shoeSize: incoming.shoeSize,
            bonusPoints: incoming.bonusPoints,
            archived: incoming.archived,
            notes: incoming.notes,
            updatedAt: Date.now(),
          });
        } else {
          byPhoneOrId.set(k, {
            ...cur,
            code: cur.code >= 1001 ? cur.code : incoming.code,
            name: cur.name && cur.name !== 'مشتری' ? cur.name : incoming.name,
            phone: cur.phone || incoming.phone,
            city: cur.city || incoming.city,
            address: cur.address || incoming.address,
            postalCode: cur.postalCode || incoming.postalCode,
            birthday: cur.birthday || incoming.birthday,
            instagram: cur.instagram || incoming.instagram,
            email: cur.email || incoming.email,
            favoriteColor: cur.favoriteColor || incoming.favoriteColor,
            favoriteStyle: cur.favoriteStyle || incoming.favoriteStyle,
            shoeSize: cur.shoeSize || incoming.shoeSize,
            notes: cur.notes || incoming.notes,
            updatedAt: Date.now(),
          });
        }
      }

      const prevCrm = prevPriv.crmData && typeof prevPriv.crmData === 'object' ? prevPriv.crmData : {};
      const mergedCrmData = {
        ...prevCrm,
        crm: { ...(result.crmData?.crm || {}), ...(prevCrm.crm || {}) },
        cx: { ...(result.crmData?.cx || {}), ...(prevCrm.cx || {}) },
        cd: { ...(result.crmData?.cd || {}), ...(prevCrm.cd || {}) },
        codes: {
          ...(prevCrm.codes || {}),
          customers: { ...(result.crmData?.codes?.customers || {}), ...(prevCrm.codes?.customers || {}) },
        },
      };

      const prevAudit = Array.isArray(prevPriv.auditLog) ? prevPriv.auditLog : [];
      const auditEntry = {
        id: `aud_${crypto.randomBytes(6).toString('hex')}`,
        at: Date.now(),
        actor: user.email,
        action: `استخراج و ادغام ${result.customers.length} مشتری و ${result.orders.length} سفارش از Supabase (${cfg.host})`,
      };

      const next = {
        ...prev,
        publicPart: {
          ...prevPub,
          orders: Array.from(ordersById.values()),
          linkOrders: Array.from(linksById.values()),
        },
        privatePart: {
          ...prevPriv,
          customers: Array.from(byPhoneOrId.values()),
          crmData: mergedCrmData,
          auditLog: [auditEntry, ...prevAudit].slice(0, 500),
        },
        rev: (prev.rev || 1) + 1,
        updatedAt: Date.now(),
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      persisted = true;
      newRev = next.rev;
    }

    return sendJson(req, res, 200, {
      ...result,
      persisted,
      rev: newRev,
    });
  }

  return sendJson(req, res, 404, { error: 'مسیر API یافت نشد.' });
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    setCommonHeaders(req, res);
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(WEB_ROOT, relative);

  if (resolved !== WEB_ROOT && !resolved.startsWith(WEB_ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    filePath = path.join(WEB_ROOT, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  setCommonHeaders(req, res);
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self';"
  );
  const isCodeAsset = ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css';
  res.setHeader('Cache-Control', isCodeAsset ? 'no-cache' : 'public, max-age=86400');
  res.writeHead(200, { 'Content-Type': contentType });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/v1/')) {
      await handleApi(req, res, url.pathname);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    const status = err?.status || 500;
    if (status >= 500) console.error(err);
    const safe = status < 500 || err?.expose;
    sendJson(req, res, status, { error: safe ? err.message : 'خطای داخلی سرور' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Emperor Leather Server listening on http://${HOST}:${PORT}`);
  console.log(`Serving web from: ${WEB_ROOT}`);
  console.log(`Data volume path: ${DATA_DIR}`);
  if (!ADMIN_PASSWORD) {
    console.warn('WARNING: ADMIN_PASSWORD is not set. Website works locally, set ADMIN_PASSWORD in .env to enable multi-device sync login.');
  }
});
