/**
 * ماژول اتصال امن و استخراج دقیق داده مشتریان از Supabase (Zero-Dependency)
 *
 * ویژگی‌ها:
 * - اعتبارسنجی امن آدرس Supabase (جلوگیری از SSRF و جلوگیری از تزریق نام جدول)
 * - کشف خودکار جدول‌های موجود از OpenAPI مسیر /rest/v1/ (همراه با فهرست fallback استاندارد)
 * - صفحه‌بندی کامل (Range Pagination) برای عبور از سقف ۱۰۰۰ ردیفی پیش‌فرض PostgREST
 * - استخراج همزمان از جدول‌های رابطه‌ای (customers، orders، link_orders، ...) و جدول‌های JSONB
 * - نرمال‌سازی شماره موبایل ایران (989xxxxxxxxx)، حذف تکراری‌ها، حفظ کد مشتری و آمار دقیق خرید
 */

import { normalizeName } from '../web/src/core/customerIdentity.js';
import crypto from 'node:crypto';

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DEFAULT_CANDIDATE_TABLES = Object.freeze([
  'customers',
  'orders',
  'link_orders',
  'crm',
  'crm_customers',
  'contacts',
  'clients',
  'app_state',
  'app_data',
  'emperor_state',
  'store',
  'snapshots',
  'kv_store',
]);

function toLatinDigits(value) {
  return String(value ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function normalizeIranPhone(raw) {
  let d = toLatinDigits(raw).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0098')) d = d.slice(2);
  else if (d.startsWith('09') && d.length === 11) d = `98${d.slice(1)}`;
  else if (d.startsWith('9') && d.length === 10) d = `98${d}`;
  return /^989\d{9}$/.test(d) ? d : '';
}

export function formatDisplayPhone(raw) {
  const c = normalizeIranPhone(raw);
  if (c) return `0${c.slice(2)}`;
  const d = toLatinDigits(raw).replace(/\D/g, '');
  return d || '';
}

function cleanStr(value, maxLen = 240) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function safeJsonParse(raw) {
  return JSON.parse(raw, (key, val) => (DANGEROUS_KEYS.has(key) ? undefined : val));
}

function stripDangerousKeys(value) {
  if (Array.isArray(value)) return value.map(stripDangerousKeys);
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

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrMetadataHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  if (
    h === '169.254.169.254' ||
    h === 'metadata.google.internal' ||
    h === 'metadata' ||
    h === '::' ||
    h === '0:0:0:0:0:0:0:0' ||
    h === '0:0:0:0:0:0:0:1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localhost')
  ) {
    return true;
  }
  // Block bare decimal/hex/octal IP representations
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(h)) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isPrivateIpv4(h);
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or Node URL normalized ::ffff:7f00:1 / ::ffff:a9fe:a9fe)
  const mappedDotted = h.match(/^(?:0:)*::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
  const mappedHex = h.match(/^(?:0:)*::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  if (/^(fc|fd|fe80|fe[89ab]|::ffff:)/i.test(h)) return true;
  return false;
}

function isLocalhostHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function isValidTableIdentifier(name) {
  return typeof name === 'string' && SAFE_IDENT_RE.test(name);
}

/**
 * خواندن و اعتبارسنجی تنظیمات Supabase فقط از متغیرهای محیطی سرور
 */
export function getSupabaseConfig(env = process.env) {
  const rawUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY || '').trim();
  const anonKey = String(env.SUPABASE_ANON_KEY || '').trim();
  const apiKey = serviceKey || anonKey;
  const schema = String(env.SUPABASE_SCHEMA || 'public').trim() || 'public';
  const customTables = String(env.SUPABASE_CUSTOMERS_TABLE || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => isValidTableIdentifier(s));

  if (!rawUrl || !apiKey) {
    return {
      configured: false,
      reason: !rawUrl
        ? 'متغیر SUPABASE_URL روی سرور تنظیم نشده است.'
        : 'متغیر SUPABASE_SERVICE_ROLE_KEY (یا SUPABASE_ANON_KEY) روی سرور تنظیم نشده است.',
      keyType: serviceKey ? 'service_role' : anonKey ? 'anon' : 'none',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { configured: false, reason: 'فرمت SUPABASE_URL نامعتبر است.', keyType: 'none' };
  }

  const rawHost = (rawUrl.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#@]+)/i)?.[1] || '')
    .replace(/:\d+$/, '')
    .toLowerCase();
  const rawIsLiteralLocalhost = rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '[::1]';
  const localAllowed = rawIsLiteralLocalhost && isLocalhostHost(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localAllowed)) {
    return {
      configured: false,
      reason: 'آدرس Supabase باید با https:// شروع شود.',
      keyType: 'none',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      configured: false,
      reason: 'آدرس Supabase نباید شامل نام کاربری یا رمز عبور باشد.',
      keyType: 'none',
    };
  }
  if (!localAllowed && (isPrivateOrMetadataHost(parsed.hostname) || isPrivateOrMetadataHost(rawHost))) {
    return {
      configured: false,
      reason: 'آدرس Supabase نمی‌تواند به شبکه داخلی یا metadata اشاره کند.',
      keyType: 'none',
    };
  }
  if (!isValidTableIdentifier(schema)) {
    return {
      configured: false,
      reason: 'نام schema در SUPABASE_SCHEMA نامعتبر است.',
      keyType: 'none',
    };
  }

  return {
    configured: true,
    url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
    host: parsed.host,
    apiKey,
    keyType: serviceKey ? 'service_role' : 'anon',
    schema,
    customTables,
  };
}

function buildHeaders(config, extra = {}) {
  const headers = {
    apikey: config.apiKey,
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
    ...extra,
  };
  if (config.schema && config.schema !== 'public') {
    headers['Accept-Profile'] = config.schema;
  }
  return headers;
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // ریدایرکت ممنوع است تا کلید به آدرس دیگری ارسال نشود
    return await fetchImpl(url, { ...options, redirect: 'error', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * کشف جدول‌های در دسترس از OpenAPI خود Supabase PostgREST
 */
export async function discoverSupabaseTables(config, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const discovered = [];
  let openApiAvailable = false;

  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${config.url}/rest/v1/`,
      {
        method: 'GET',
        headers: buildHeaders(config, { Accept: 'application/openapi+json, application/json' }),
      },
      timeoutMs
    );
    if (res.ok) {
      const doc = await res.json().catch(() => null);
      if (doc && doc.paths && typeof doc.paths === 'object') {
        openApiAvailable = true;
        for (const p of Object.keys(doc.paths)) {
          const clean = String(p || '').replace(/^\/+/, '');
          if (!clean || clean.startsWith('rpc/') || clean.includes('/')) continue;
          if (isValidTableIdentifier(clean)) {
            discovered.push(clean);
          }
        }
      }
    }
  } catch {
    // fallback به فهرست استاندارد
  }

  const ordered = [];
  const seen = new Set();
  const pushUnique = (t) => {
    if (isValidTableIdentifier(t) && !seen.has(t)) {
      seen.add(t);
      ordered.push(t);
    }
  };

  for (const t of config.customTables || []) pushUnique(t);
  for (const t of discovered) pushUnique(t);
  if (!openApiAvailable) {
    for (const t of DEFAULT_CANDIDATE_TABLES) pushUnique(t);
  }

  return { openApiAvailable, tables: ordered };
}

/**
 * بررسی دقیق دسترسی و اعتبار کلید اتصال به Supabase
 */
export async function checkSupabaseHealth(config, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  if (!config?.configured) {
    return {
      configured: false,
      reachable: false,
      reason: config?.reason || 'اتصال Supabase روی سرور تنظیم نشده است.',
      tables: [],
    };
  }
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${config.url}/rest/v1/`,
      {
        method: 'GET',
        headers: buildHeaders(config, { Accept: 'application/openapi+json, application/json' }),
      },
      timeoutMs
    );
    if (res.status === 401 || res.status === 403) {
      return {
        configured: true,
        reachable: false,
        host: config.host,
        schema: config.schema,
        keyType: config.keyType,
        reason: 'کلید اتصال Supabase نامعتبر است یا دسترسی لازم را ندارد.',
        tables: [],
      };
    }
    const openApiDoc = res.ok ? await res.json().catch(() => null) : null;
    const discovered = [];
    let openApiAvailable = false;
    if (openApiDoc && openApiDoc.paths && typeof openApiDoc.paths === 'object') {
      openApiAvailable = true;
      for (const p of Object.keys(openApiDoc.paths)) {
        const clean = String(p || '').replace(/^\/+/, '');
        if (!clean || clean.startsWith('rpc/') || clean.includes('/')) continue;
        if (isValidTableIdentifier(clean)) discovered.push(clean);
      }
    }
    const ordered = [];
    const seen = new Set();
    for (const t of [...(config.customTables || []), ...discovered, ...(openApiAvailable ? [] : DEFAULT_CANDIDATE_TABLES)]) {
      if (isValidTableIdentifier(t) && !seen.has(t)) {
        seen.add(t);
        ordered.push(t);
      }
    }
    return {
      configured: true,
      reachable: res.ok || res.status === 404,
      host: config.host,
      schema: config.schema,
      keyType: config.keyType,
      openApiAvailable,
      tables: ordered,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      host: config.host,
      schema: config.schema,
      keyType: config.keyType,
      reason: `خطای ارتباط شبکه با Supabase: ${cleanStr(err?.message, 140)}`,
      tables: [],
    };
  }
}

function parseContentRangeTotal(headerVal) {
  if (!headerVal) return null;
  const m = String(headerVal).match(/\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * دریافت کامل تمام ردیف‌های یک جدول با صفحه‌بندی Range (بدون محدودیت ۱۰۰۰ ردیف)
 */
export async function fetchAllRowsPaginated(
  config,
  tableName,
  { fetchImpl = globalThis.fetch, pageSize = 1000, maxRows = 100000, timeoutMs = 25000 } = {}
) {
  if (!isValidTableIdentifier(tableName)) {
    throw new Error(`نام جدول نامعتبر است: ${tableName}`);
  }

  const rows = [];
  let offset = 0;
  let totalCount = null;
  let pages = 0;

  while (rows.length < maxRows) {
    const end = Math.min(offset + pageSize - 1, maxRows - 1);
    const url = `${config.url}/rest/v1/${encodeURIComponent(tableName)}?select=*`;
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        headers: buildHeaders(config, {
          Range: `${offset}-${end}`,
          'Range-Unit': 'items',
          Prefer: 'count=exact',
        }),
      },
      timeoutMs
    );

    if (res.status === 404) {
      return { exists: false, forbidden: false, rows: [], totalCount: 0, pages };
    }
    if (res.status === 401 || res.status === 403) {
      const errText = await res.text().catch(() => '');
      return {
        exists: true,
        forbidden: true,
        error: errText || `HTTP ${res.status}`,
        rows: [],
        totalCount: 0,
        pages,
      };
    }
    if (res.status === 416) {
      // Range Not Satisfiable -> پایان داده‌ها
      break;
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`خطا در خواندن جدول ${tableName} (HTTP ${res.status}): ${errText.slice(0, 180)}`);
    }

    const contentRange = res.headers?.get?.('content-range') || '';
    const parsedTotal = parseContentRangeTotal(contentRange);
    if (parsedTotal !== null) totalCount = parsedTotal;

    const batch = await res.json().catch(() => []);
    if (!Array.isArray(batch)) break;

    pages += 1;
    rows.push(...batch);

    if (batch.length < pageSize) break;
    offset += batch.length;
    if (totalCount !== null && rows.length >= totalCount) break;
  }

  return {
    exists: true,
    forbidden: false,
    rows,
    totalCount: totalCount !== null ? totalCount : rows.length,
    pages,
    truncated: rows.length >= maxRows && (totalCount === null || totalCount > maxRows),
  };
}

/* ---------- استخراج هوشمند و نرمال‌سازی رکوردهای مشتری ---------- */

function pickField(obj, candidates) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of candidates) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const val = obj[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return val;
    }
  }
  return '';
}

function parseAmount(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : 0;
  const cleaned = toLatinDigits(raw).replace(/[^\d.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function parseCode(raw) {
  const n = Number(toLatinDigits(raw).replace(/\D/g, ''));
  return Number.isInteger(n) && n >= 1001 ? n : 0;
}

function looksLikeOrderRow(row, tableName) {
  const tn = String(tableName || '').toLowerCase();
  if (tn.includes('order')) return true;
  if (!row || typeof row !== 'object') return false;
  return Boolean(
    row.product ||
      row.product_name ||
      row.محصول ||
      row.order_code ||
      row.oc ||
      row.total_amount !== undefined ||
      row.amount !== undefined ||
      row.price !== undefined ||
      row.ship_status ||
      row.shipStatus
  );
}

function looksLikeCustomerRow(row, tableName) {
  const tn = String(tableName || '').toLowerCase();
  if (/(customer|client|contact|crm|member|buyer|user_profile)/.test(tn)) return true;
  if (!row || typeof row !== 'object') return false;
  const hasPhone = Boolean(pickField(row, ['phone', 'mobile', 'tel', 'phone_number', 'contact_phone', 'شماره', 'موبایل', 'تلفن']));
  const hasName = Boolean(pickField(row, ['name', 'full_name', 'customer_name', 'customerName', 'نام', 'نام_مشتری']));
  return hasPhone || hasName;
}

function tryUnpackJsonbBlob(row) {
  if (!row || typeof row !== 'object') return null;
  const blobKeys = ['data', 'payload', 'state', 'value', 'snapshot', 'content', 'json', 'public_part', 'private_part'];
  const unpacked = { customers: [], orders: [], crm: null, cx: null, cd: null, codes: null };
  let foundAny = false;

  const inspectObj = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) return;
    if (Array.isArray(obj.customers)) {
      unpacked.customers.push(...obj.customers);
      foundAny = true;
    }
    if (Array.isArray(obj.orders)) {
      unpacked.orders.push(...obj.orders);
      foundAny = true;
    }
    if (obj.publicPart && typeof obj.publicPart === 'object') inspectObj(obj.publicPart);
    if (obj.privatePart && typeof obj.privatePart === 'object') inspectObj(obj.privatePart);
    if (obj.crmData && typeof obj.crmData === 'object') inspectObj(obj.crmData);
    if (obj.crm && typeof obj.crm === 'object' && !Array.isArray(obj.crm)) {
      unpacked.crm = { ...(unpacked.crm || {}), ...obj.crm };
      foundAny = true;
    }
    if (obj.cx && typeof obj.cx === 'object' && !Array.isArray(obj.cx)) {
      unpacked.cx = { ...(unpacked.cx || {}), ...obj.cx };
      foundAny = true;
    }
    if (obj.cd && typeof obj.cd === 'object' && !Array.isArray(obj.cd)) {
      unpacked.cd = { ...(unpacked.cd || {}), ...obj.cd };
      foundAny = true;
    }
    if (obj.codes && typeof obj.codes === 'object' && !Array.isArray(obj.codes)) {
      unpacked.codes = { ...(unpacked.codes || {}), ...obj.codes };
      foundAny = true;
    }
  };

  for (const k of blobKeys) {
    let val = row[k];
    if (typeof val === 'string' && (val.trim().startsWith('{') || val.trim().startsWith('['))) {
      try {
        val = safeJsonParse(val);
      } catch {
        val = null;
      }
    }
    if (val && typeof val === 'object') {
      inspectObj(stripDangerousKeys(val));
    }
  }

  return foundAny ? unpacked : null;
}

function chooseBetterText(prev, next) {
  const a = cleanStr(prev, 240);
  const b = cleanStr(next, 240);
  if (!a) return b;
  if (!b) return a;
  const generic = new Set(['مشتری', 'نامشخص', 'مشتری ناشناس', '-', '—', 'unknown', 'customer']);
  if (generic.has(a.toLowerCase()) && !generic.has(b.toLowerCase())) return b;
  if (generic.has(b.toLowerCase()) && !generic.has(a.toLowerCase())) return a;
  return b.length > a.length ? b : a;
}

function appendUniqueNote(prev, next) {
  const a = cleanStr(prev, 500);
  const b = cleanStr(next, 500);
  if (!b) return a;
  if (!a) return b;
  if (a.includes(b)) return a;
  return `${a} | ${b}`.slice(0, 600);
}

function normalizeDateStr(raw) {
  const s = cleanStr(toLatinDigits(raw), 32);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  return s;
}

/**
 * استخراج، یکپارچه‌سازی و حذف تکراری دقیق مشتریان از تمام جدول‌های دریافت‌شده از Supabase
 */
export function extractCustomersFromTables(tableRowsMap = {}) {
  const byKey = new Map();
  const ordersByKey = new Map();
  const linkOrdersByKey = new Map();
  const crmEntries = {};
  const cxEntries = {};
  const cdEntries = {};
  const codeMap = {};

  const stats = {
    tablesScanned: Object.keys(tableRowsMap).length,
    rawRowsTotal: 0,
    customerRowsProcessed: 0,
    orderRowsProcessed: 0,
    linkOrdersProcessed: 0,
    jsonbBlobsUnpacked: 0,
    duplicatesMerged: 0,
    phoneConflicts: 0,
    orderDuplicatesMerged: 0,
    skippedInvalidRows: 0,
    tableBreakdown: {},
  };

  let anonymousRows = 0;
  function getOrCreateCustomer(rawPhone, fallbackId, fallbackCode, fallbackName) {
    const canonPhone = normalizeIranPhone(rawPhone);
    const displayPhone = formatDisplayPhone(rawPhone);
    const cleanFallbackId = cleanStr(fallbackId, 80);
    const cleanName = cleanStr(fallbackName, 120);

    let key = '';
    if (canonPhone) key = `ph:${canonPhone}`;
    else if (displayPhone && displayPhone.length >= 7) key = `rawph:${displayPhone}`;
    else if (fallbackCode >= 1001) key = `cc:${fallbackCode}`;
    else if (cleanFallbackId) key = `id:${cleanFallbackId}`;
    else if (cleanName) key = `row:${(anonymousRows += 1)}|${cleanName}`;
    else return null;

    // شماره به‌تنهایی مجوز ادغام نیست: دو ردیف مشتری با شناسه مستقل و نام متفاوت جدا می‌مانند
    const who = cleanName && cleanName !== 'مشتری' ? normalizeName(cleanName) : '';
    const baseKey = key;
    let entry = byKey.get(key);
    if (entry && who && normalizeName(entry.name) !== who) {
      const named = byKey.get(`${baseKey}|${who}`);
      if (named) entry = named;
      else if (cleanFallbackId && entry.externalId && cleanFallbackId !== entry.externalId) {
        key = `${baseKey}|${who}`;
        entry = undefined;
        stats.phoneConflicts += 1;
      }
    }
    if (!entry) {
      const stableHash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
      entry = {
        id: cleanFallbackId && cleanFallbackId.startsWith('cus_') ? cleanFallbackId : `cus_sb_${stableHash}`,
        externalId: cleanFallbackId || '',
        code: fallbackCode >= 1001 ? fallbackCode : 0,
        name: cleanName || 'مشتری',
        phone: displayPhone || cleanStr(rawPhone, 24),
        canonicalPhone: canonPhone,
        city: '',
        address: '',
        postalCode: '',
        birthday: '',
        instagram: '',
        email: '',
        favoriteColor: '',
        favoriteStyle: '',
        shoeSize: '',
        bonusPoints: 0,
        archived: false,
        notes: '',
        ordersCount: 0,
        totalSpent: 0,
        firstOrderDate: '',
        lastOrderDate: '',
        products: [],
        sources: [],
        updatedAt: Date.now(),
      };
      byKey.set(key, entry);
      return { entry, existed: false };
    }

    stats.duplicatesMerged += 1;
    return { entry, existed: true };
  }

  function addSource(entry, sourceLabel) {
    if (sourceLabel && !entry.sources.includes(sourceLabel)) {
      entry.sources.push(sourceLabel);
    }
  }

  function normalizeOrderStatus(raw) {
    const s = cleanStr(raw, 40).toLowerCase();
    if (!s) return 'pending';
    if (['shipped', 'delivered', 'sent', 'ارسال شده', 'ارسال‌شده', 'تحویل'].includes(s)) return 'shipped';
    if (['packing', 'packed', 'ready', 'بسته‌بندی', 'بسته بندی'].includes(s)) return 'packing';
    if (['cancelled', 'canceled', 'لغو', 'لغوشده', 'کنسل'].includes(s)) return 'cancelled';
    if (['returned', 'return', 'مرجوعی'].includes(s)) return 'returned';
    return 'pending';
  }

  function normalizePaymentMethod(raw) {
    const s = cleanStr(raw, 40).toLowerCase();
    if (!s) return 'card';
    if (s.includes('snapp') || s.includes('اسنپ')) return 'snappay';
    if (s.includes('digi') || s.includes('دیجی')) return 'digipay';
    if (s.includes('torob') || s.includes('ترب')) return 'torobpay';
    if (s.includes('cash') || s.includes('نقد')) return 'cash';
    if (s.includes('pos') || s.includes('پوز') || s.includes('کارتخوان')) return 'pos';
    if (s.includes('deposit') || s.includes('بیعانه')) return 'deposit';
    return 'card';
  }

  function ingestCustomerObject(row, sourceLabel) {
    if (!row || typeof row !== 'object') {
      stats.skippedInvalidRows += 1;
      return;
    }

    const rawPhone = pickField(row, [
      'phone', 'mobile', 'tel', 'phone_number', 'mobile_number', 'contact_phone',
      'customer_phone', 'customerPhone', 'displayPhone', 'display_phone', 'شماره', 'موبایل', 'تلفن',
    ]);
    const rawName = pickField(row, [
      'name', 'full_name', 'fullName', 'customer_name', 'customerName', 'title',
      'نام', 'نام_مشتری', 'نام و نام خانوادگی',
    ]);
    const rawCode = pickField(row, ['code', 'cc', 'customer_code', 'customerCode', 'کد', 'کد_مشتری']);
    const rawId = pickField(row, ['id', 'customer_id', 'uuid']);

    const code = parseCode(rawCode);
    const res = getOrCreateCustomer(rawPhone, rawId, code, rawName);
    if (!res) {
      stats.skippedInvalidRows += 1;
      return;
    }

    const { entry } = res;
    stats.customerRowsProcessed += 1;
    addSource(entry, sourceLabel);

    entry.name = chooseBetterText(entry.name, rawName);
    if (code >= 1001 && (!entry.code || code < entry.code)) entry.code = code;

    const city = pickField(row, ['city', 'province', 'town', 'شهر', 'استان']);
    const address = pickField(row, ['address', 'full_address', 'shipping_address', 'آدرس', 'نشانی']);
    const postal = pickField(row, ['postal_code', 'postalCode', 'zip', 'zip_code', 'کدپستی', 'کد_پستی']);
    const birthday = pickField(row, ['birthday', 'birth_date', 'birthDate', 'dob', 'تولد', 'تاریخ_تولد']);
    const instagram = pickField(row, ['instagram', 'ig', 'instagram_id', 'اینستاگرام']);
    const email = pickField(row, ['email', 'mail', 'ایمیل']);
    const favColor = pickField(row, ['favorite_color', 'favoriteColor', 'color', 'رنگ', 'رنگ_محبوب']);
    const favStyle = pickField(row, ['favorite_style', 'favoriteStyle', 'style', 'سبک']);
    const shoeSize = pickField(row, ['shoe_size', 'shoeSize', 'size', 'سایز']);
    const notes = pickField(row, ['notes', 'note', 'description', 'یادداشت', 'توضیحات']);
    const bonusPoints = parseAmount(pickField(row, ['bonus_points', 'bonusPoints', 'points', 'امتیاز']));

    if (city) entry.city = chooseBetterText(entry.city, city);
    if (address) entry.address = chooseBetterText(entry.address, address);
    if (postal) entry.postalCode = chooseBetterText(entry.postalCode, toLatinDigits(postal));
    if (birthday) entry.birthday = chooseBetterText(entry.birthday, normalizeDateStr(birthday));
    if (instagram) entry.instagram = chooseBetterText(entry.instagram, instagram);
    if (email) entry.email = chooseBetterText(entry.email, email);
    if (favColor) entry.favoriteColor = chooseBetterText(entry.favoriteColor, favColor);
    if (favStyle) entry.favoriteStyle = chooseBetterText(entry.favoriteStyle, favStyle);
    if (shoeSize) entry.shoeSize = chooseBetterText(entry.shoeSize, toLatinDigits(shoeSize));
    if (notes) entry.notes = appendUniqueNote(entry.notes, notes);
    if (bonusPoints > entry.bonusPoints) entry.bonusPoints = bonusPoints;
    if (row.archived === true || row.is_archived === true) entry.archived = true;

    const ts = Date.parse(row.updated_at || row.updatedAt || row.created_at || row.createdAt || '');
    if (Number.isFinite(ts) && ts > 0) entry.updatedAt = Math.max(entry.updatedAt, ts);

    if (entry.canonicalPhone) {
      if (entry.code >= 1001) codeMap[entry.canonicalPhone] = entry.code;
      if (entry.birthday || entry.instagram || entry.notes) {
        crmEntries[entry.canonicalPhone] = {
          ...(crmEntries[entry.canonicalPhone] || {}),
          ...(entry.birthday ? { bd: entry.birthday } : {}),
          ...(entry.instagram ? { ig: entry.instagram } : {}),
          ...(entry.notes ? { note: entry.notes } : {}),
        };
      }
      if (entry.city || entry.address || entry.postalCode) {
        cxEntries[entry.canonicalPhone] = {
          ...(cxEntries[entry.canonicalPhone] || {}),
          ...(entry.name ? { name: entry.name } : {}),
          ...(entry.city ? { city: entry.city } : {}),
          ...(entry.address ? { address: entry.address } : {}),
          ...(entry.postalCode ? { postalCode: entry.postalCode } : {}),
        };
      }
    }
  }

  function ingestOrderObject(row, sourceLabel, isLinkOrder = false) {
    if (!row || typeof row !== 'object') return;
    const isArchived = Boolean(row.archived === true || row.is_archived === true || row.deleted_at || row.deletedAt);
    const isCancelled = Boolean(row.cancelled === true || normalizeOrderStatus(row.status || row.ship_status || row.shipStatus) === 'cancelled');

    const rawPhone = pickField(row, [
      'phone', 'customer_phone', 'customerPhone', 'mobile', 'tel', 'displayPhone', 'شماره', 'موبایل',
    ]);
    const rawName = pickField(row, [
      'customer_name', 'customerName', 'name', 'full_name', 'buyer_name', 'نام', 'نام_مشتری',
    ]);
    const rawCustomerCode = pickField(row, ['customer_code', 'customerCode', 'cc', 'کد_مشتری']);
    const rawOrderCode = pickField(row, ['order_code', 'orderCode', 'oc', 'code', 'کد_سفارش']);
    const rawOrderId = cleanStr(pickField(row, ['id', 'order_id', 'uuid']), 80);

    const city = cleanStr(pickField(row, ['city', 'شهر']), 60);
    const address = cleanStr(pickField(row, ['address', 'shipping_address', 'آدرس']), 280);
    const postalCode = cleanStr(toLatinDigits(pickField(row, ['postal_code', 'postalCode', 'کدپستی'])), 16);
    const color = cleanStr(pickField(row, ['color', 'رنگ']), 40);
    const size = cleanStr(toLatinDigits(pickField(row, ['size', 'سایز'])), 24);
    const product = cleanStr(pickField(row, ['product', 'product_name', 'item', 'محصول']), 160);
    const date = normalizeDateStr(pickField(row, ['date', 'order_date', 'orderDate', 'created_at', 'تاریخ']));
    const amount = parseAmount(
      pickField(row, ['amount', 'amountToman', 'amount_toman', 'total', 'total_amount', 'price', 'gross', 'مبلغ'])
    );
    const deposit = parseAmount(pickField(row, ['deposit', 'deposit_amount', 'بیعانه']));
    const buyPrice = parseAmount(pickField(row, ['buyPrice', 'buy_price', 'cost', 'قیمت_خرید']));
    const seller = cleanStr(pickField(row, ['seller', 'salesperson', 'فروشنده']), 48);
    const supplier = cleanStr(pickField(row, ['supplier', 'vendor', 'تأمین‌کننده', 'تامین_کننده']), 48);
    const barcode = cleanStr(toLatinDigits(pickField(row, ['barcode', 'tracking_code', 'trackingCode', 'بارکد'])), 32);
    const notes = cleanStr(pickField(row, ['notes', 'note', 'یادداشت']), 320);
    const paymentMethod = normalizePaymentMethod(pickField(row, ['paymentMethod', 'payment_method', 'payment', 'روش_پرداخت']));
    const status = normalizeOrderStatus(pickField(row, ['status', 'ship_status', 'shipStatus', 'وضعیت']));
    const displayPhone = formatDisplayPhone(rawPhone) || cleanStr(rawPhone, 24);
    const canonPhone = normalizeIranPhone(rawPhone);
    const customerCode = parseCode(rawCustomerCode);
    const orderCode = parseCode(rawOrderCode);

    let isDuplicateOrder = false;
    if (isLinkOrder) {
      const linkKey = rawOrderId || `lnk:${canonPhone || displayPhone}:${product}:${date}:${amount}`;
      if (!linkOrdersByKey.has(linkKey)) {
        const hash = crypto.createHash('sha256').update(linkKey).digest('hex').slice(0, 12);
        linkOrdersByKey.set(linkKey, {
          id: rawOrderId && rawOrderId.startsWith('lnk_') ? rawOrderId : `lnk_sb_${hash}`,
          name: cleanStr(rawName, 80) || 'مشتری',
          phone: displayPhone,
          city,
          address,
          postal_code: postalCode,
          product: product || 'محصول ثبت‌نشده',
          color,
          size,
          amount,
          seller,
          note: notes,
          status: cleanStr(row.status, 24) || 'new',
          createdAt: Date.parse(row.created_at || row.createdAt || '') || Date.now(),
          updatedAt: Date.parse(row.updated_at || row.updatedAt || '') || Date.now(),
        });
        stats.linkOrdersProcessed += 1;
      } else {
        isDuplicateOrder = true;
      }
    } else {
      const ordDedupKey = rawOrderId
        ? `id:${rawOrderId}`
        : orderCode >= 1001
          ? `oc:${orderCode}`
          : `sig:${canonPhone || displayPhone}|${date}|${product}|${amount}`;
      const existingOrder = ordersByKey.get(ordDedupKey);
      if (existingOrder) {
        stats.orderDuplicatesMerged += 1;
        isDuplicateOrder = true;
      } else if (product || amount > 0 || rawName || displayPhone) {
        const hash = crypto.createHash('sha256').update(ordDedupKey).digest('hex').slice(0, 12);
        const updatedTs = Date.parse(row.updated_at || row.updatedAt || row.created_at || row.createdAt || '') || Date.now();
        ordersByKey.set(ordDedupKey, {
          id: rawOrderId && rawOrderId.startsWith('ord_') ? rawOrderId : `ord_sb_${hash}`,
          externalId: rawOrderId || '',
          code: orderCode >= 1001 ? orderCode : 0,
          customerCode: customerCode >= 1001 ? customerCode : 0,
          customerName: cleanStr(rawName, 120) || 'مشتری',
          phone: displayPhone,
          canonicalPhone: canonPhone,
          city,
          address,
          postalCode,
          product: product || 'محصول ثبت‌نشده',
          color,
          size,
          amount,
          deposit,
          buyPrice,
          paymentMethod,
          seller,
          supplier,
          status: isCancelled ? 'cancelled' : status,
          barcode,
          barcodeNotified: Boolean(row.barcodeNotified || row.barcode_notified),
          date,
          notes,
          flagged: Boolean(row.flagged),
          archived: isArchived,
          source: sourceLabel,
          updatedAt: updatedTs,
        });
      }
    }

    if (isArchived || isCancelled || isDuplicateOrder) return;

    const res = getOrCreateCustomer(rawPhone, '', customerCode, rawName);
    if (!res) return;

    const { entry } = res;
    stats.orderRowsProcessed += 1;
    addSource(entry, sourceLabel);

    entry.name = chooseBetterText(entry.name, rawName);
    if (customerCode >= 1001 && (!entry.code || customerCode < entry.code)) entry.code = customerCode;

    if (city) entry.city = chooseBetterText(entry.city, city);
    if (address) entry.address = chooseBetterText(entry.address, address);
    if (postalCode) entry.postalCode = chooseBetterText(entry.postalCode, postalCode);
    if (color && !entry.favoriteColor) entry.favoriteColor = color;
    if (size && !entry.shoeSize) entry.shoeSize = size;

    if (!isLinkOrder) {
      entry.ordersCount += 1;
      if (amount > 0) entry.totalSpent += amount;
      if (product && !entry.products.includes(product) && entry.products.length < 15) {
        entry.products.push(product);
      }
      if (date) {
        if (!entry.firstOrderDate || date < entry.firstOrderDate) entry.firstOrderDate = date;
        if (!entry.lastOrderDate || date > entry.lastOrderDate) entry.lastOrderDate = date;
      }
    }
  }

  for (const [tableName, rows] of Object.entries(tableRowsMap)) {
    if (!Array.isArray(rows)) continue;
    stats.rawRowsTotal += rows.length;
    stats.tableBreakdown[tableName] = rows.length;
    const isLinkTbl = String(tableName || '').toLowerCase().includes('link_order');

    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        stats.skippedInvalidRows += 1;
        continue;
      }

      // ۱) بررسی وجود ساختار JSONB (مثل snapshot یا app_state)
      const blob = tryUnpackJsonbBlob(row);
      if (blob) {
        stats.jsonbBlobsUnpacked += 1;
        for (const c of blob.customers) ingestCustomerObject(c, `${tableName}:jsonb:customers`);
        for (const o of blob.orders) ingestOrderObject(o, `${tableName}:jsonb:orders`, false);
        if (blob.crm) {
          for (const [ph, meta] of Object.entries(blob.crm)) {
            const canon = normalizeIranPhone(ph);
            if (!canon || !meta || typeof meta !== 'object') continue;
            crmEntries[canon] = { ...(crmEntries[canon] || {}), ...meta };
            ingestCustomerObject({ phone: canon, name: meta.name, birthday: meta.bd, instagram: meta.ig, notes: meta.note }, `${tableName}:jsonb:crm`);
          }
        }
        if (blob.cx) {
          for (const [ph, meta] of Object.entries(blob.cx)) {
            const canon = normalizeIranPhone(ph);
            if (!canon || !meta || typeof meta !== 'object') continue;
            cxEntries[canon] = { ...(cxEntries[canon] || {}), ...meta };
            ingestCustomerObject({ phone: canon, ...meta }, `${tableName}:jsonb:cx`);
          }
        }
        if (blob.cd) {
          for (const [ph, meta] of Object.entries(blob.cd)) {
            const canon = normalizeIranPhone(ph);
            if (!canon || !meta || typeof meta !== 'object') continue;
            cdEntries[canon] = { ...(cdEntries[canon] || {}), ...meta };
          }
        }
        if (blob.codes?.customers && typeof blob.codes.customers === 'object') {
          for (const [ph, cc] of Object.entries(blob.codes.customers)) {
            const canon = normalizeIranPhone(ph);
            const parsed = parseCode(cc);
            if (canon && parsed >= 1001) {
              codeMap[canon] = parsed;
              const hit = byKey.get(`ph:${canon}`);
              if (hit && !hit.code) hit.code = parsed;
            }
          }
        }
        continue;
      }

      // ۲) ردیف سفارش یا ردیف مشتری در جدول رابطه‌ای
      if (isLinkTbl) {
        ingestOrderObject(row, tableName, true);
      } else if (looksLikeOrderRow(row, tableName)) {
        ingestOrderObject(row, tableName, false);
      } else if (looksLikeCustomerRow(row, tableName)) {
        ingestCustomerObject(row, tableName);
      }
    }
  }

  // مرتب‌سازی دقیق و یکتاسازی کد مشتری از 1001
  const customers = Array.from(byKey.values()).sort((a, b) => {
    if (b.totalSpent !== a.totalSpent) return b.totalSpent - a.totalSpent;
    if (b.ordersCount !== a.ordersCount) return b.ordersCount - a.ordersCount;
    return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
  });

  const usedCodes = new Set();
  let nextCode = 1001;
  for (const c of customers) {
    if (c.code >= 1001 && !usedCodes.has(c.code)) {
      usedCodes.add(c.code);
      if (c.code >= nextCode) nextCode = c.code + 1;
    } else {
      c.code = 0;
    }
  }
  const phoneToCustomerCode = new Map();
  for (const c of customers) {
    if (!c.code) {
      while (usedCodes.has(nextCode)) nextCode += 1;
      c.code = nextCode;
      usedCodes.add(nextCode);
      nextCode += 1;
    }
    if (c.canonicalPhone) {
      codeMap[c.canonicalPhone] = c.code;
      // برای شماره مشترک، کد بر اساس «شماره + نام» نگه داشته می‌شود؛ اگر نام نخواند سفارش حدس زده نمی‌شود
      const p = c.canonicalPhone;
      phoneToCustomerCode.set(`${p}|${normalizeName(c.name)}`, c.code);
      phoneToCustomerCode.set(p, phoneToCustomerCode.has(p) ? 0 : c.code);
    }
  }

  // یکتاسازی کد سفارش از 1001 و اتصال دقیق customerCode روی تمام سفارش‌ها
  const orders = Array.from(ordersByKey.values()).sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || ''))
  );
  const usedOrdCodes = new Set();
  let nextOrdCode = 1001;
  for (const o of orders) {
    if (o.code >= 1001 && !usedOrdCodes.has(o.code)) {
      usedOrdCodes.add(o.code);
      if (o.code >= nextOrdCode) nextOrdCode = o.code + 1;
    } else {
      o.code = 0;
    }
  }
  for (const o of orders) {
    if (!o.code) {
      while (usedOrdCodes.has(nextOrdCode)) nextOrdCode += 1;
      o.code = nextOrdCode;
      usedOrdCodes.add(nextOrdCode);
      nextOrdCode += 1;
    }
    if ((!o.customerCode || o.customerCode < 1001) && o.canonicalPhone && phoneToCustomerCode.has(o.canonicalPhone)) {
      const code =
        phoneToCustomerCode.get(`${o.canonicalPhone}|${normalizeName(o.customerName)}`) ||
        phoneToCustomerCode.get(o.canonicalPhone);
      if (code) o.customerCode = code;
    }
  }

  const linkOrders = Array.from(linkOrdersByKey.values());
  const withValidPhone = customers.filter((c) => Boolean(c.canonicalPhone)).length;
  const withBirthday = customers.filter((c) => Boolean(c.birthday)).length;
  const withCityOrAddress = customers.filter((c) => Boolean(c.city || c.address)).length;
  const buyers = customers.filter((c) => c.ordersCount > 0).length;
  const totalRevenue = customers.reduce((sum, c) => sum + (c.totalSpent || 0), 0);

  const crmData = {
    crm: crmEntries,
    cx: cxEntries,
    cd: cdEntries,
    codes: { customers: codeMap, nextCustomerCode: nextCode, nextOrderCode: nextOrdCode },
  };

  // فایل پشتیبان استاندارد آماده بارگذاری مستقیم در اپلیکیشن و وب‌سایت (سازگار با parseBackupJson و store.importBackup)
  const backupPayload = {
    schemaVersion: 5,
    exportedAt: new Date().toISOString(),
    source: 'supabase',
    orders: orders.map(({ canonicalPhone, externalId, source, ...rest }) => rest),
    customers: customers.map(({ canonicalPhone, externalId, ordersCount, totalSpent, firstOrderDate, lastOrderDate, products, sources, ...rest }) => rest),
    linkOrders,
    crmData,
    counters: {
      nextCustomerCode: nextCode,
      nextOrderCode: nextOrdCode,
    },
  };

  return {
    customers,
    orders,
    linkOrders,
    crmData,
    backupPayload,
    summary: {
      ...stats,
      uniqueCustomers: customers.length,
      uniqueOrders: orders.length,
      uniqueLinkOrders: linkOrders.length,
      withValidPhone,
      withBirthday,
      withCityOrAddress,
      buyers,
      nonBuyers: customers.length - buyers,
      totalRevenue,
    },
  };
}

/**
 * اجرای کامل اتصال، کشف جدول‌ها، دریافت صفحه‌بندی‌شده و استخراج دقیق مشتریان از Supabase
 */
export async function extractSupabaseCustomers(
  config,
  { tables = null, fetchImpl = globalThis.fetch, pageSize = 1000, maxRowsPerTable = 100000 } = {}
) {
  if (!config?.configured) {
    throw new Error(config?.reason || 'اتصال Supabase روی سرور تنظیم نشده است.');
  }

  const warnings = [];
  let targetTables = [];

  if (Array.isArray(tables) && tables.length > 0) {
    for (const t of tables) {
      const clean = String(t || '').trim();
      if (!isValidTableIdentifier(clean)) {
        throw new Error(`نام جدول غیرمجاز است: ${clean}`);
      }
      targetTables.push(clean);
    }
  } else {
    const disc = await discoverSupabaseTables(config, { fetchImpl });
    targetTables = disc.tables;
    if (!disc.openApiAvailable) {
      warnings.push('فهرست OpenAPI غیرفعال بود؛ جدول‌های استاندارد مشتریان و سفارش‌ها بررسی شدند.');
    }
  }

  const tableRowsMap = {};
  const tablesMeta = [];

  for (const tableName of targetTables) {
    const result = await fetchAllRowsPaginated(config, tableName, {
      fetchImpl,
      pageSize,
      maxRows: maxRowsPerTable,
    });

    if (!result.exists) continue;
    if (result.forbidden) {
      warnings.push(`دسترسی به جدول «${tableName}» محدود است (RLS / مجوز کلید). برای دسترسی کامل از SUPABASE_SERVICE_ROLE_KEY استفاده کنید.`);
      tablesMeta.push({ table: tableName, rows: 0, pages: 0, forbidden: true });
      continue;
    }
    if (result.truncated) {
      warnings.push(`جدول «${tableName}» بیش از ${maxRowsPerTable} ردیف دارد و تا سقف مجاز خوانده شد.`);
    }

    tableRowsMap[tableName] = result.rows;
    tablesMeta.push({
      table: tableName,
      rows: result.rows.length,
      totalCount: result.totalCount,
      pages: result.pages,
      forbidden: false,
    });
  }

  const extracted = extractCustomersFromTables(tableRowsMap);

  return {
    ok: true,
    host: config.host,
    schema: config.schema,
    keyType: config.keyType,
    tablesMeta,
    warnings,
    ...extracted,
  };
}
