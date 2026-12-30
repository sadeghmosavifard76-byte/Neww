/**
 * دایرکتوری مشترک تأمین‌کنندگان (منبع واحد در `lists.supplierDirectory`)
 *
 * اصول طراحی:
 * 1) بدون وابستگی به DOM یا store (کاملاً خالص و تنبل؛ روی حجم بارگذاری اولیه اثری ندارد).
 * 2) فقط شامل فیلدهای عمومی: { id, name, aliases, active, createdAt, updatedAt }.
 *    هیچ مانده، مبلغ، بدهی یا شماره تلفنی در این ساختار ذخیره نمی‌شود.
 * 3) نرمال‌سازی دقیق (ی/ک عربی و فارسی، اعراب، نیم‌فاصله، فاصله و ارقام) و فقط تطبیق کامل؛
 *    هرگونه تطبیق «شامل بودن» (includes) ممنوع است.
 * 4) «انبار خودمان» (isWarehouseSupplier) و «ارسال خودمان» (self) تأمین‌کننده نیستند.
 * 5) شناسه‌ی تأمین‌کننده‌های حسابداری عیناً حفظ می‌شود؛ برای نام‌های بدون حساب،
 *    شناسه به‌صورت قطعی از روی کلید نرمال‌شده ساخته می‌شود تا دو دستگاه دو شناسه نسازند.
 */

import { cleanText } from './security.js';
import { toLatinDigits } from './jalali.js';
import { isWarehouseSupplier } from './orderLines.js';

export const SUPPLIER_SELF_ID = 'self';
export const SUPPLIER_SELF_LABEL = 'ارسال خودمان';
export const UNKNOWN_SUPPLIER_LABEL = 'نامشخص';

/** الگوهای قدیمی تطبیق «شامل بودن» صرفاً برای گزارش‌دهی (هرگز برای ادغام خودکار استفاده نمی‌شود) */
const LEGACY_INCLUDES_RULES = Object.freeze([
  { tokens: ['مرکز', 'اصلی'], target: 'کارگاه مرکزی' },
  { tokens: ['تبریز'], target: 'تأمین تبریز' },
  { tokens: ['مشهد'], target: 'تأمین مشهد' },
  { tokens: ['تهران'], target: 'تأمین تهران' },
]);

/**
 * نرمال‌سازی کلید مقایسه تأمین‌کننده:
 * - تبدیل ي/ك عربی به ی/ک فارسی
 * - حذف اعراب و نیم‌فاصله (تبدیل به فاصله)
 * - تبدیل ارقام فارسی/عربی به لاتین
 * - یکدست‌سازی فاصله‌ها و حروف کوچک
 */
export function normalizeSupplierKey(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw);
  s = toLatinDigits(s);
  s = s
    .replace(/[\u064a\u0626]/g, '\u06cc') // ي/ئ → ی
    .replace(/\u0643/g, '\u06a9') // ك → ک
    .replace(/[\u0623\u0625\u0622]/g, '\u0627') // أ/إ/آ → ا
    .replace(/\u0629/g, '\u0647') // ة → ه
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '') // اعراب و کشیده
    .replace(/[\u200c\u200d\u200e\u200f\u00a0]/g, ' ') // نیم‌فاصله و فاصله‌های ویژه
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return s;
}

/**
 * نام نمایشی تمیز بدون هیچ‌گونه ادغام «شامل بودن»
 */
export function cleanSupplierDisplayName(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = cleanText(
    String(raw)
      .replace(/\u064a/g, '\u06cc')
      .replace(/\u0643/g, '\u06a9')
      .replace(/[\u200c]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    80
  );
  return cleaned;
}

export function isSelfSupplierRef(raw) {
  const k = normalizeSupplierKey(raw);
  return k === 'self' || k === 'ارسال خودمان';
}

export function isUnknownSupplierRef(raw) {
  const k = normalizeSupplierKey(raw);
  return !k || k === 'unknown' || k === 'نامشخص' || k === '—' || k === '-';
}

/** بررسی اینکه آیا یک مقدار اصلاً تأمین‌کننده نیست (خالی، نامشخص، self، انبار) */
export function isNonSupplierLabel(raw) {
  if (isUnknownSupplierRef(raw)) return true;
  if (isSelfSupplierRef(raw)) return true;
  if (isWarehouseSupplier(String(raw || ''))) return true;
  return false;
}

/**
 * تولید شناسه قطعی و ثابت از نام نرمال‌شده (بدون وابستگی به crypto مرورگر/سرور)
 * تا دو دستگاه برای یک نام دقیقاً یک شناسه یکسان تولید کنند.
 */
export function makeDeterministicSupplierId(rawName) {
  const key = normalizeSupplierKey(rawName);
  if (!key) return '';
  // Dual 32-bit FNV-1a hash → 16 hex chars
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i += 1) {
    const ch = key.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `sup_dir_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * استخراج نام نهفته در شناسه‌های قدیمی (`dyn_...` و `sup_name_...`)
 * بدون تغییر دادن سوابق اصلی.
 */
export function extractLegacySupplierIdName(rawId) {
  const s = String(rawId || '').trim();
  if (s.startsWith('dyn_')) return s.slice(4).trim();
  if (s.startsWith('sup_name_')) return s.slice(9).trim();
  return '';
}

function sanitizeAliases(aliases, mainName) {
  const mainKey = normalizeSupplierKey(mainName);
  const out = [];
  const seen = new Set(mainKey ? [mainKey] : []);
  for (const al of Array.isArray(aliases) ? aliases : []) {
    const nm = cleanSupplierDisplayName(al);
    const k = normalizeSupplierKey(nm);
    if (!k || seen.has(k) || isNonSupplierLabel(nm)) continue;
    seen.add(k);
    out.push(nm);
  }
  return out;
}

/** پاک‌سازی یک ردیف دایرکتوری (اطمینان از نبود مانده/مبلغ/تلفن) */
export function sanitizeDirectoryEntry(raw, fallbackNow = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanSupplierDisplayName(raw.name || '');
  if (!name || isNonSupplierLabel(name)) return null;
  const id = cleanText(raw.id || makeDeterministicSupplierId(name), 80);
  if (!id || id === SUPPLIER_SELF_ID) return null;
  const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0
    ? Math.trunc(Number(raw.createdAt))
    : fallbackNow;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0
    ? Math.trunc(Number(raw.updatedAt))
    : createdAt;
  return {
    id,
    name,
    aliases: sanitizeAliases(raw.aliases, name),
    active: raw.active !== false,
    createdAt,
    updatedAt,
  };
}

/** ساخت فهرست نام‌های فعال برای سازگاری با `lists.suppliers` */
export function syncLegacySuppliersList(directory = []) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(directory) ? directory : []) {
    const entry = sanitizeDirectoryEntry(raw);
    if (!entry || !entry.active) continue;
    const k = normalizeSupplierKey(entry.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(entry.name);
  }
  return out;
}

/** گزارش نام‌هایی که قانون قدیمی «شامل بودن» آن‌ها را در نام‌های نمونه ادغام می‌کرد */
export function findLegacyIncludesMerges(names = []) {
  const report = [];
  const seen = new Set();
  for (const raw of Array.isArray(names) ? names : []) {
    const nm = cleanSupplierDisplayName(raw);
    const k = normalizeSupplierKey(nm);
    if (!k || seen.has(k) || isNonSupplierLabel(nm)) continue;
    seen.add(k);
    for (const rule of LEGACY_INCLUDES_RULES) {
      const targetKey = normalizeSupplierKey(rule.target);
      if (k === targetKey) break;
      if (rule.tokens.some((tok) => k.includes(normalizeSupplierKey(tok)))) {
        report.push({
          name: nm,
          legacyMergedInto: rule.target,
          reason: `شامل واژه «${rule.tokens.find((t) => k.includes(normalizeSupplierKey(t)))}»`,
        });
        break;
      }
    }
  }
  return report;
}

/** شناسایی حساب‌های تکراری در حسابداری بدون ادغام خودکار */
export function findDuplicateAccountingSuppliers(accSuppliers = []) {
  const byKey = new Map();
  for (const s of Array.isArray(accSuppliers) ? accSuppliers : []) {
    if (!s || s.deletedAt) continue;
    const nm = cleanSupplierDisplayName(s.name || '');
    const k = normalizeSupplierKey(nm);
    if (!k) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push({ id: String(s.id || ''), name: nm, openingBalance: Number(s.openingBalance || 0) });
  }
  const duplicates = [];
  for (const [key, items] of byKey.entries()) {
    if (items.length > 1) duplicates.push({ key, items });
  }
  return duplicates;
}

/**
 * یافتن یک تأمین‌کننده با شناسه، نام، alias، `dyn_` یا `sup_name_` (فقط تطبیق کامل، بدون includes)
 */
export function resolveSupplier(ref, directory = [], accSuppliers = []) {
  if (ref === null || ref === undefined) return null;
  const rawStr = typeof ref === 'object' ? String(ref.supplierId || ref.id || ref.supplier || ref.name || '') : String(ref);
  const rawId = typeof ref === 'object' ? String(ref.supplierId || ref.id || '').trim() : String(ref).trim();
  const rawName = typeof ref === 'object' ? String(ref.supplier || ref.name || '').trim() : '';

  if (isSelfSupplierRef(rawId) || isSelfSupplierRef(rawName) || isSelfSupplierRef(rawStr)) {
    return { id: SUPPLIER_SELF_ID, name: SUPPLIER_SELF_LABEL, active: true, isSelf: true, inDirectory: false, hasAccount: false };
  }
  if (isWarehouseSupplier(rawName) || isWarehouseSupplier(rawStr)) {
    return { id: '', name: cleanSupplierDisplayName(rawName || rawStr), active: true, isWarehouse: true, inDirectory: false, hasAccount: false };
  }

  const dirList = (Array.isArray(directory) ? directory : []).map((e) => sanitizeDirectoryEntry(e)).filter(Boolean);
  const accList = (Array.isArray(accSuppliers) ? accSuppliers : []).filter((s) => s && s.id && s.name);
  const accById = new Map(accList.map((s) => [String(s.id), s]));
  const dirById = new Map(dirList.map((e) => [e.id, e]));

  const matchByExactKey = (key) => {
    if (!key) return null;
    // ۱) نام اصلی در دایرکتوری (ترجیح با فعال)
    const dirActiveNames = dirList.filter((e) => e.active && normalizeSupplierKey(e.name) === key);
    const dirActiveName = dirActiveNames[0];
    if (dirActiveName) {
      const ids = [...new Set(dirActiveNames.map((e) => e.id))];
      return {
        ...dirActiveName,
        inDirectory: true,
        hasAccount: accById.has(dirActiveName.id),
        source: 'dir_name',
        ...(ids.length > 1 ? { ambiguous: true, candidateIds: ids } : {}),
      };
    }
    const dirAnyName = dirList.find((e) => normalizeSupplierKey(e.name) === key);
    if (dirAnyName) {
      return { ...dirAnyName, inDirectory: true, hasAccount: accById.has(dirAnyName.id), source: 'dir_name_inactive' };
    }
    // ۲) نام مستعار (alias) در دایرکتوری
    const dirActiveAlias = dirList.find((e) => e.active && (e.aliases || []).some((a) => normalizeSupplierKey(a) === key));
    if (dirActiveAlias) {
      return { ...dirActiveAlias, inDirectory: true, hasAccount: accById.has(dirActiveAlias.id), source: 'dir_alias' };
    }
    const dirAnyAlias = dirList.find((e) => (e.aliases || []).some((a) => normalizeSupplierKey(a) === key));
    if (dirAnyAlias) {
      return { ...dirAnyAlias, inDirectory: true, hasAccount: accById.has(dirAnyAlias.id), source: 'dir_alias_inactive' };
    }
    // ۳) حسابداری (فعال سپس غیرفعال، نام سپس alias)
    const accActive = accList.find((s) => !s.deletedAt && normalizeSupplierKey(s.name) === key);
    if (accActive) {
      return { id: String(accActive.id), name: cleanSupplierDisplayName(accActive.name), aliases: sanitizeAliases(accActive.aliases, accActive.name), active: true, inDirectory: dirById.has(String(accActive.id)), hasAccount: true, source: 'acc_name' };
    }
    const accActiveAlias = accList.find((s) => !s.deletedAt && Array.isArray(s.aliases) && s.aliases.some((a) => normalizeSupplierKey(a) === key));
    if (accActiveAlias) {
      return { id: String(accActiveAlias.id), name: cleanSupplierDisplayName(accActiveAlias.name), aliases: sanitizeAliases(accActiveAlias.aliases, accActiveAlias.name), active: true, inDirectory: dirById.has(String(accActiveAlias.id)), hasAccount: true, source: 'acc_alias' };
    }
    const accInactive = accList.find((s) => s.deletedAt && normalizeSupplierKey(s.name) === key);
    if (accInactive) {
      return { id: String(accInactive.id), name: cleanSupplierDisplayName(accInactive.name), aliases: sanitizeAliases(accInactive.aliases, accInactive.name), active: false, inDirectory: dirById.has(String(accInactive.id)), hasAccount: true, source: 'acc_inactive' };
    }
    return null;
  };

  // تطبیق مستقیم با شناسه
  if (rawId) {
    if (dirById.has(rawId)) {
      const e = dirById.get(rawId);
      return { ...e, inDirectory: true, hasAccount: accById.has(e.id), source: 'dir_id' };
    }
    if (accById.has(rawId)) {
      const s = accById.get(rawId);
      return {
        id: String(s.id),
        name: cleanSupplierDisplayName(s.name),
        aliases: sanitizeAliases(s.aliases, s.name),
        active: !s.deletedAt,
        inDirectory: false,
        hasAccount: true,
        source: 'acc_id',
      };
    }
    // شناسه‌های قدیمی dyn_... و sup_name_...
    const legacyName = extractLegacySupplierIdName(rawId);
    if (legacyName) {
      const hitLegacy = matchByExactKey(normalizeSupplierKey(legacyName));
      if (hitLegacy) return { ...hitLegacy, source: `legacy_${hitLegacy.source}` };
    }
  }

  // تطبیق دقیق با نام یا رشته ورودی
  const candidateNames = [rawName, rawStr].filter((x) => x && !isNonSupplierLabel(x));
  for (const cand of candidateNames) {
    const legacyFromStr = extractLegacySupplierIdName(cand);
    const key = normalizeSupplierKey(legacyFromStr || cand);
    const hit = matchByExactKey(key);
    if (hit) return hit;
  }

  return null;
}

/**
 * افزودن یا به‌روزرسانی یک تأمین‌کننده با کنترل تکراری (تابع واحد برای سفارش، حسابداری و تنظیمات).
 * در تغییر نام، نام قبلی به‌صورت خودکار به `aliases` اضافه می‌شود.
 */
export function upsertDirectorySupplier(
  directory = [],
  { id = '', name = '', aliases = [], active = undefined, reactivate = false, now = Date.now() } = {}
) {
  const list = (Array.isArray(directory) ? directory : []).map((e) => sanitizeDirectoryEntry(e, now)).filter(Boolean);
  const cleanName = cleanSupplierDisplayName(name);

  if (id) {
    const idx = list.findIndex((e) => e.id === String(id));
    if (idx >= 0) {
      const cur = list[idx];
      if (cleanName && isNonSupplierLabel(cleanName)) {
        return { ok: false, error: 'نام انتخاب‌شده (مانند انبار یا ارسال خودمان) تأمین‌کننده نیست.' };
      }
      if (cleanName) {
        const nextKey = normalizeSupplierKey(cleanName);
        const dup = list.find(
          (e, i) =>
            i !== idx &&
            (normalizeSupplierKey(e.name) === nextKey || (e.aliases || []).some((a) => normalizeSupplierKey(a) === nextKey))
        );
        if (dup) {
          return { ok: false, code: 'duplicate', error: `تأمین‌کننده «${dup.name}» قبلاً با همین نام ثبت شده است.`, existing: dup };
        }
      }
      const nextName = cleanName || cur.name;
      const renamed = normalizeSupplierKey(nextName) !== normalizeSupplierKey(cur.name);
      const nextAliases = sanitizeAliases(
        [...(cur.aliases || []), ...(Array.isArray(aliases) ? aliases : []), ...(renamed ? [cur.name] : [])],
        nextName
      );
      const nextActive = typeof active === 'boolean' ? active : cur.active;
      const updated = {
        ...cur,
        name: nextName,
        aliases: nextAliases,
        active: nextActive,
        updatedAt: Math.max(now, cur.updatedAt + 1),
      };
      const nextList = [...list];
      nextList[idx] = updated;
      return { ok: true, action: renamed ? 'renamed' : 'updated', entry: updated, directory: nextList };
    }
  }

  if (!cleanName) return { ok: false, error: 'نام تأمین‌کننده الزامی است.' };
  if (isNonSupplierLabel(cleanName)) {
    return { ok: false, error: '«انبار» و «ارسال خودمان» تأمین‌کننده محسوب نمی‌شوند.' };
  }

  const key = normalizeSupplierKey(cleanName);
  const existingIdx = list.findIndex(
    (e) => normalizeSupplierKey(e.name) === key || (e.aliases || []).some((a) => normalizeSupplierKey(a) === key)
  );
  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    if (!existing.active && reactivate) {
      const updated = {
        ...existing,
        active: true,
        updatedAt: Math.max(now, existing.updatedAt + 1),
      };
      const nextList = [...list];
      nextList[existingIdx] = updated;
      return { ok: true, action: 'reactivated', entry: updated, directory: nextList };
    }
    return {
      ok: false,
      code: 'duplicate',
      error: existing.active
        ? `تأمین‌کننده «${existing.name}» قبلاً ثبت شده است.`
        : `تأمین‌کننده «${existing.name}» قبلاً وجود دارد ولی غیرفعال است. از بخش تأمین‌کنندگان آن را فعال کنید.`,
      existing,
    };
  }

  const nextId = cleanText(id || makeDeterministicSupplierId(cleanName), 80);
  const entry = {
    id: nextId,
    name: cleanName,
    aliases: sanitizeAliases(aliases, cleanName),
    active: typeof active === 'boolean' ? active : true,
    createdAt: now,
    updatedAt: now,
  };
  return { ok: true, action: 'created', entry, directory: [...list, entry] };
}

/**
 * ادغام دو دایرکتوری تأمین‌کنندگان (جدیدترین `updatedAt` برنده می‌شود)
 */
export function mergeSupplierDirectories(prevDir = [], nextDir = []) {
  const byId = new Map();
  for (const raw of Array.isArray(prevDir) ? prevDir : []) {
    const e = sanitizeDirectoryEntry(raw);
    if (e) byId.set(e.id, e);
  }
  for (const raw of Array.isArray(nextDir) ? nextDir : []) {
    const e = sanitizeDirectoryEntry(raw);
    if (!e) continue;
    const prev = byId.get(e.id);
    if (!prev) {
      byId.set(e.id, e);
      continue;
    }
    if (e.updatedAt > prev.updatedAt) {
      const mergedAliases = sanitizeAliases([...(prev.aliases || []), ...(e.aliases || []), ...(normalizeSupplierKey(prev.name) !== normalizeSupplierKey(e.name) ? [prev.name] : [])], e.name);
      byId.set(e.id, {
        ...e,
        aliases: mergedAliases,
        createdAt: Math.min(prev.createdAt, e.createdAt),
      });
    } else if (e.updatedAt === prev.updatedAt) {
      const mergedAliases = sanitizeAliases([...(prev.aliases || []), ...(e.aliases || [])], prev.name);
      byId.set(prev.id, { ...prev, aliases: mergedAliases });
    }
  }
  return Array.from(byId.values());
}

/**
 * پر کردن اولیه دایرکتوری (تکرارپذیر، فقط افزودن):
 * از حسابداری، lists.suppliers، سفارش‌ها (supplier / sups / lines) و کاتالوگ محصولات.
 * موارد غیرفعال (`active: false`) هرگز دوباره فعال نمی‌شوند!
 */
export function seedSupplierDirectory({
  currentDirectory = [],
  accSuppliers = [],
  listsSuppliers = [],
  orders = [],
  catalog = [],
  now = Date.now(),
} = {}) {
  const list = (Array.isArray(currentDirectory) ? currentDirectory : [])
    .map((e) => sanitizeDirectoryEntry(e, now))
    .filter(Boolean);

  const byId = new Map(list.map((e) => [e.id, e]));
  const keyToId = new Map();
  const indexEntry = (e) => {
    const k = normalizeSupplierKey(e.name);
    if (k && !keyToId.has(k)) keyToId.set(k, e.id);
    for (const a of e.aliases || []) {
      const ak = normalizeSupplierKey(a);
      if (ak && !keyToId.has(ak)) keyToId.set(ak, e.id);
    }
  };
  for (const e of list) indexEntry(e);

  let changed = false;
  const allSeenRawNames = [];

  // ۱) تأمین‌کنندگان حسابداری (اولویت اول؛ شناسه فعلی حفظ می‌شود)
  for (const acc of Array.isArray(accSuppliers) ? accSuppliers : []) {
    if (!acc || !acc.id || !acc.name) continue;
    const nm = cleanSupplierDisplayName(acc.name);
    if (!nm || isNonSupplierLabel(nm)) continue;
    allSeenRawNames.push(nm);
    const id = String(acc.id);
    const k = normalizeSupplierKey(nm);
    if (byId.has(id)) {
      // اگر قبلاً غیرفعال شده، دوباره فعال نمی‌شود
      continue;
    }
    // اگر با شناسه قطعی قبلاً اضافه شده و هنوز حساب ندارد، به شناسه حسابداری وصل نشود تا سوابق جدا نشود
    // مگر نام دقیقاً برابر باشد و هنوز رکوردی با این id وجود نداشته باشد -> رکورد دایرکتوری جدید با شناسه حسابداری می‌سازیم
    if (keyToId.has(k)) continue;
    const entry = {
      id,
      name: nm,
      aliases: sanitizeAliases(acc.aliases, nm),
      active: !acc.deletedAt,
      createdAt: Number(acc.createdAt || now) || now,
      updatedAt: Number(acc.updatedAt || now) || now,
    };
    list.push(entry);
    byId.set(id, entry);
    indexEntry(entry);
    changed = true;
  }

  const addNameOnly = (rawName, preferredId = '') => {
    const nm = cleanSupplierDisplayName(rawName);
    if (!nm || isNonSupplierLabel(nm)) return;
    allSeenRawNames.push(nm);
    const legacy = extractLegacySupplierIdName(nm);
    const cleanFinal = legacy ? cleanSupplierDisplayName(legacy) : nm;
    if (!cleanFinal || isNonSupplierLabel(cleanFinal)) return;
    const k = normalizeSupplierKey(cleanFinal);
    if (!k || keyToId.has(k)) return;
    if (preferredId && byId.has(String(preferredId))) return;
    const detId = preferredId && !preferredId.startsWith('dyn_') && !preferredId.startsWith('sup_name_')
      ? String(preferredId)
      : makeDeterministicSupplierId(cleanFinal);
    if (byId.has(detId)) return;
    const entry = {
      id: detId,
      name: cleanFinal,
      aliases: [],
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    list.push(entry);
    byId.set(detId, entry);
    indexEntry(entry);
    changed = true;
  };

  // ۲) lists.suppliers
  for (const s of Array.isArray(listsSuppliers) ? listsSuppliers : []) addNameOnly(s);

  // ۳) سفارش‌ها (supplier / sups / lines)
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || typeof o !== 'object') continue;
    if (o.supplier) addNameOnly(o.supplier, o.supplierId || '');
    if (Array.isArray(o.sups)) for (const sn of o.sups) addNameOnly(sn);
    if (Array.isArray(o.lines)) {
      for (const ln of o.lines) {
        if (!ln || typeof ln !== 'object') continue;
        if (ln.supplier) addNameOnly(ln.supplier, ln.supplierId || '');
      }
    }
  }

  // ۴) کاتالوگ محصولات
  for (const it of Array.isArray(catalog) ? catalog : []) {
    if (!it || typeof it !== 'object') continue;
    if (it.supplier) addNameOnly(it.supplier, it.supplierId || '');
  }

  return {
    directory: list,
    legacySuppliers: syncLegacySuppliersList(list),
    changed,
    duplicateAccountsReport: findDuplicateAccountingSuppliers(accSuppliers),
    legacyIncludesMergeReport: findLegacyIncludesMerges(allSeenRawNames),
  };
}

/**
 * یافتن نام تأمین‌کننده محصول از روی کاتالوگ (فقط تطبیق دقیق نام/کد/کلید، بدون includes)
 */
export function lookupCatalogSupplier(productName, catalog = [], directory = [], accSuppliers = []) {
  const key = normalizeSupplierKey(productName);
  if (!key || !Array.isArray(catalog)) return null;
  const hit = catalog.find((it) => {
    if (!it || it.active === false) return false;
    return (
      normalizeSupplierKey(it.name) === key ||
      normalizeSupplierKey(it.key) === key ||
      (it.code && normalizeSupplierKey(it.code) === key)
    );
  });
  if (!hit || !hit.supplier || isNonSupplierLabel(hit.supplier)) return null;
  const resolved = resolveSupplier(
    { supplierId: hit.supplierId || '', supplier: hit.supplier },
    directory,
    accSuppliers
  );
  return resolved && !resolved.isSelf && !resolved.isWarehouse
    ? resolved
    : { id: hit.supplierId || makeDeterministicSupplierId(hit.supplier), name: cleanSupplierDisplayName(hit.supplier), active: true };
}

/**
 * بررسی دقیق ایمنی یک سفارش قدیمی برای ابزار اصلاح تأمین‌کننده
 * (سفارش‌های دارای تحویل، ارسال به تأمین‌کننده، پرداخت یا تسویه هرگز نباید دست بخورند)
 */
export function isOrderLockedForLegacySupplierFix(order, accData = {}) {
  const oid = String(order?.id || '');
  if (!oid) return true;
  const fin = accData?.orderFin?.[oid] || null;
  if (fin && (fin.settled === true || Boolean(fin.settledAt))) return true;
  for (const d of accData?.supplierDeliveries || []) {
    if (!d || d.deletedAt) continue;
    if ((d.orderIds || []).includes(oid)) return true;
    if ((d.lines || []).some((ln) => String(ln?.orderId || '') === oid)) return true;
  }
  for (const ds of accData?.supplierDispatches || []) {
    if (!ds || ds.deletedAt || ds.status === 'cancelled') continue;
    if ((ds.orderIds || []).includes(oid)) return true;
    if ((ds.lines || []).some((ln) => String(ln?.orderId || '') === oid)) return true;
  }
  for (const p of accData?.payments || []) {
    if (!p || p.deletedAt || p.kind !== 'supplier') continue;
    if ((p.allocations || []).some((al) => String(al?.orderId || '') === oid)) return true;
  }
  return false;
}

/**
 * ساخت پیش‌نمایش ابزار مدیر برای سفارش‌های قدیمیِ بدون تأمین‌کننده یا دارای «کارگاه مرکزی»
 */
export function buildLegacyOrderSupplierPlan({ orders = [], accData = {}, catalog = [], directory = [] } = {}) {
  const items = [];
  const skippedLocked = [];
  const centralKey = normalizeSupplierKey('کارگاه مرکزی');
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || !o.id || o.archived) continue;
    const curSup = cleanSupplierDisplayName(o.supplier || (Array.isArray(o.sups) ? o.sups[0] : '') || '');
    const curKey = normalizeSupplierKey(curSup);
    const needsReview = isUnknownSupplierRef(curSup) || curKey === centralKey;
    if (!needsReview) continue;
    if (isOrderLockedForLegacySupplierFix(o, accData)) {
      skippedLocked.push({ orderId: o.id, code: o.oc || o.code || o.id, reason: 'دارای تحویل، ارسال به تأمین‌کننده، پرداخت یا تسویه' });
      continue;
    }
    const suggestion = lookupCatalogSupplier(o.product || '', catalog, directory, accData?.suppliers || []);
    items.push({
      orderId: o.id,
      code: o.oc || o.code || o.id,
      product: cleanText(o.product || '', 120),
      currentSupplier: curSup || UNKNOWN_SUPPLIER_LABEL,
      currentSupplierId: String(o.supplierId || ''),
      suggestedSupplier: suggestion?.name || '',
      suggestedSupplierId: suggestion?.id || '',
    });
  }
  return { items, skippedLocked };
}

/**
 * اعمال موارد تأییدشده توسط مدیر با ذخیره اسنپ‌شات بازگشت (Rollback)
 */
export function applyLegacyOrderSupplierPlan(orders = [], approvedChanges = [], { actor = 'مدیر', now = Date.now() } = {}) {
  const byId = new Map((Array.isArray(orders) ? orders : []).filter((o) => o && o.id).map((o) => [o.id, o]));
  const batchId = `supfix_${now}`;
  const snapshots = [];
  for (const ch of Array.isArray(approvedChanges) ? approvedChanges : []) {
    if (!ch || !ch.orderId || !ch.newSupplier || isNonSupplierLabel(ch.newSupplier)) continue;
    const ord = byId.get(ch.orderId);
    if (!ord) continue;
    snapshots.push({
      orderId: ord.id,
      prevSupplier: ord.supplier,
      prevSupplierId: ord.supplierId,
      prevSups: Array.isArray(ord.sups) ? [...ord.sups] : undefined,
      prevLines: Array.isArray(ord.lines) ? JSON.parse(JSON.stringify(ord.lines)) : undefined,
    });
    const nextName = cleanSupplierDisplayName(ch.newSupplier);
    const nextId = cleanText(ch.newSupplierId || makeDeterministicSupplierId(nextName), 80);
    ord.supplier = nextName;
    ord.supplierId = nextId;
    ord.sups = [nextName];
    if (Array.isArray(ord.lines) && ord.lines.length === 1) {
      ord.lines[0].supplier = nextName;
      ord.lines[0].supplierId = nextId;
    }
    ord.updatedAt = now;
  }
  return {
    batch: {
      id: batchId,
      at: now,
      by: cleanText(actor, 60),
      count: snapshots.length,
      snapshots,
    },
  };
}

/** بازگشت کامل یک دسته اصلاح تأمین‌کننده سفارش‌های قدیمی */
export function rollbackLegacyOrderSupplierFix(orders = [], batch) {
  if (!batch || !Array.isArray(batch.snapshots)) return 0;
  const byId = new Map((Array.isArray(orders) ? orders : []).filter((o) => o && o.id).map((o) => [o.id, o]));
  let restored = 0;
  for (const snap of batch.snapshots) {
    const ord = byId.get(snap.orderId);
    if (!ord) continue;
    if (snap.prevSupplier !== undefined) ord.supplier = snap.prevSupplier;
    else delete ord.supplier;
    if (snap.prevSupplierId !== undefined) ord.supplierId = snap.prevSupplierId;
    else delete ord.supplierId;
    if (snap.prevSups !== undefined) ord.sups = [...snap.prevSups];
    if (snap.prevLines !== undefined) ord.lines = JSON.parse(JSON.stringify(snap.prevLines));
    ord.updatedAt = Date.now();
    restored += 1;
  }
  return restored;
}
