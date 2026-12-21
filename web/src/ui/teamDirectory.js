/**
 * منبع واحد فهرست همکاران فعال برای چت تیمی، گروه‌ها و نام‌گذاری اپراتور
 * - فقط از GET /api/v1/team/directory می‌خواند (بدون ایمیل؛ برای همه‌ی کاربران واردشده)
 * - در صورت آفلاین یا نبود موقت مسیر، آخرین پاسخ موفق کش را برمی‌گرداند
 * - برای مدیر کل، در صورت نبود موقت /team/directory از حساب‌های فعال /admin/users می‌سازد
 * - هرگز از لیست‌های محلی قدیمی (state.users یا lists.sellers) برای چت استفاده نمی‌کند
 */

import { safeJsonParse, sessionStore } from '../core/security.js';
import { resolveServerApiBase } from './invitePage.js';

const CACHE_KEY = 'emperor_team_directory_cache_v1';
const MEMORY_TTL_MS = 60_000;

let _memCache = null;
let _memCacheAt = 0;

const HONORIFIC_RE = /^(?:خانم|اقای|آقای|مهندس|دکتر|استاد|حاج|سید|سیده)\s+/u;

/** نرمال‌سازی فارسی/عربی برای تشخیص تکراری‌ها و تطبیق نام در چت و تلفنچی */
export function normalizePersonName(raw) {
  return String(raw || '')
    .replace(/[\u064A\u0649\u0626]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[\u200C\u200D\u200E\u200F\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function stripPersonHonorifics(name) {
  let s = normalizePersonName(name);
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s.replace(HONORIFIC_RE, '').trim();
  }
  return s;
}

/**
 * تشخیص نام‌های مشابه/تکراری (مثلاً «فرشته» و «خانم فرشته کلاه کج»)
 */
export function areLikelySamePerson(nameA, nameB) {
  const a = stripPersonHonorifics(nameA);
  const b = stripPersonHonorifics(nameB);
  if (!a || !b) return false;
  if (a === b) return true;
  const toksA = a.split(' ').filter((t) => t.length >= 2);
  const toksB = b.split(' ').filter((t) => t.length >= 2);
  if (!toksA.length || !toksB.length) return false;
  const shorter = toksA.length <= toksB.length ? toksA : toksB;
  const longerSet = new Set(toksA.length <= toksB.length ? toksB : toksA);
  // اگر تمام بخش‌های نام کوتاه‌تر (مثل «فرشته») داخل نام بلندتر («فرشته کلاه کج») باشد
  return shorter.every((t) => longerSet.has(t));
}

export function findPossibleDuplicatePerson(candidateName, existingPeople = []) {
  const norm = normalizePersonName(candidateName);
  if (!norm) return null;
  const list = Array.isArray(existingPeople) ? existingPeople : [];
  let exact = null;
  let fuzzy = null;
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    const pName = typeof p === 'string' ? p : p?.name;
    if (!pName) continue;
    const pNorm = normalizePersonName(pName);
    if (pNorm === norm) {
      exact = p;
      break;
    }
    if (!fuzzy && areLikelySamePerson(candidateName, pName)) {
      fuzzy = p;
    }
  }
  return exact || fuzzy;
}

function normalizeDirectoryPerson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const role = String(raw.role || '').trim().toLowerCase() || 'staff';
  const roleKey = String(raw.roleKey || raw.perms?.roleKey || role).trim().toLowerCase() || 'staff';
  const title = String(raw.title || '').replace(/\s+/g, ' ').trim();
  const lastSeenAt = raw.lastSeenAt ? (Number(raw.lastSeenAt) || String(raw.lastSeenAt)) : null;
  return { name, title, role, roleKey, ...(lastSeenAt ? { lastSeenAt } : {}) };
}

export function dedupeTeamPeople(people = []) {
  const byNorm = new Map();
  for (let i = 0; i < (Array.isArray(people) ? people : []).length; i += 1) {
    const p = normalizeDirectoryPerson(people[i]);
    if (!p) continue;
    const key = normalizePersonName(p.name);
    if (!key) continue;
    if (!byNorm.has(key)) {
      byNorm.set(key, p);
    } else {
      const prev = byNorm.get(key);
      if (!prev.title && p.title) prev.title = p.title;
      if (prev.roleKey === 'staff' && p.roleKey !== 'staff') prev.roleKey = p.roleKey;
    }
  }
  return Array.from(byNorm.values()).sort((a, b) => a.name.localeCompare(b.name, 'fa'));
}

export function readCachedTeamDirectory() {
  if (Array.isArray(_memCache)) return _memCache;
  try {
    const raw = globalThis.localStorage?.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = safeJsonParse(raw, null);
    const arr = Array.isArray(parsed?.people) ? parsed.people : Array.isArray(parsed) ? parsed : [];
    const clean = dedupeTeamPeople(arr);
    _memCache = clean;
    return clean;
  } catch {
    return [];
  }
}

export function writeCachedTeamDirectory(people) {
  const clean = dedupeTeamPeople(people);
  _memCache = clean;
  _memCacheAt = Date.now();
  try {
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify({ updatedAt: _memCacheAt, people: clean }));
  } catch {
    /* ignore storage quota */
  }
  return clean;
}

export function upsertDirectoryCachePerson(person) {
  const norm = normalizeDirectoryPerson(person);
  if (!norm) return readCachedTeamDirectory();
  const key = normalizePersonName(norm.name);
  const current = readCachedTeamDirectory().filter((p) => normalizePersonName(p.name) !== key);
  current.push(norm);
  return writeCachedTeamDirectory(current);
}

export function removeDirectoryCachePerson(name) {
  const key = normalizePersonName(name);
  if (!key) return readCachedTeamDirectory();
  const current = readCachedTeamDirectory().filter((p) => normalizePersonName(p.name) !== key);
  return writeCachedTeamDirectory(current);
}

const _unsupportedDirBases = new Set();

export function clearTeamDirectoryCache() {
  _memCache = null;
  _memCacheAt = 0;
  _unsupportedDirBases.clear();
  try {
    globalThis.localStorage?.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * دریافت فهرست همکاران فعال فقط از /api/v1/team/directory (بدون ایمیل).
 * اگر endpoint در این نسخه از سرور نبود یا آفلاین بود:
 *  - برای مدیر کل آنلاین: خواندن حساب‌های فعال از /admin/users (فقط name/title/role/roleKey)
 *  - برای سایرین یا آفلاین: آخرین پاسخ موفق کش
 */
export async function fetchTeamDirectory(store, { fetchFn = globalThis.fetch, force = false } = {}) {
  const now = Date.now();
  if (!force && Array.isArray(_memCache) && now - _memCacheAt < MEMORY_TTL_MS && _memCache.length > 0) {
    return { ok: true, source: 'memory', people: _memCache };
  }

  const token = sessionStore.getToken?.();
  if (!token || typeof fetchFn !== 'function') {
    const cached = readCachedTeamDirectory();
    return { ok: cached.length > 0, source: cached.length ? 'cache' : 'empty', people: cached };
  }

  const apiBase = resolveServerApiBase(store);
  const headers = {
    'X-Requested-With': 'EmperorLeatherApp',
    Authorization: `Bearer ${token}`,
  };

  const fetchAdminFallback = async () => {
    const sessUser = sessionStore.getUser?.();
    if (sessUser?.role !== 'admin' || sessUser?.sid) return null;
    const aRes = await fetchFn(`${apiBase}/admin/users`, { method: 'GET', headers });
    if (!aRes.ok) return null;
    const aText = await aRes.text();
    const aJson = aText ? safeJsonParse(aText, null) : null;
    if (!Array.isArray(aJson?.users)) return null;
    const activePeople = aJson.users
      .filter((u) => u && u.status === 'active')
      .map((u) => ({
        name: u.name,
        title: u.title || '',
        role: u.role || 'staff',
        roleKey: u.perms?.roleKey || u.roleKey || u.role || 'staff',
      }));
    const saved = writeCachedTeamDirectory(activePeople);
    return { ok: true, source: 'admin-users', people: saved };
  };

  try {
    if (_unsupportedDirBases.has(apiBase)) {
      const fb = await fetchAdminFallback();
      if (fb) return fb;
    } else {
      const res = await fetchFn(`${apiBase}/team/directory`, { method: 'GET', headers });
      if (res.ok) {
        const text = await res.text();
        const json = text ? safeJsonParse(text, null) : null;
        if (json?.ok && Array.isArray(json.people)) {
          const saved = writeCachedTeamDirectory(json.people);
          return { ok: true, source: 'directory', people: saved };
        }
      }
      // فقط در صورت نبود موقت endpoint در سرور برای مدیر کل، حساب‌های فعال /admin/users خوانده شود
      if (res.status === 404) {
        _unsupportedDirBases.add(apiBase);
        const fb = await fetchAdminFallback();
        if (fb) return fb;
      }
    }
  } catch {
    /* آفلاین -> استفاده از کش */
  }

  const cached = readCachedTeamDirectory();
  return { ok: cached.length > 0, source: cached.length ? 'cache' : 'empty', people: cached };
}

/** افزودن نام همکار جدید به lists.sellers فقط اگر با نرمال‌سازی تکراری نباشد */
export function ensureSellerNameInList(sellersList, name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  if (!clean) return Array.isArray(sellersList) ? sellersList : [];
  const list = Array.isArray(sellersList) ? sellersList : [];
  const norm = normalizePersonName(clean);
  if (!list.some((s) => normalizePersonName(s) === norm)) {
    list.push(clean);
  }
  return list;
}
