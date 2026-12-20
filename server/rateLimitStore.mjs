/**
 * ذخیره‌ساز ماندگار محدودکننده نرخ (Rate Limit) و قفل موقت ورود روی دیسک.
 * - با ری‌استارت سرور، قفل‌های ورود و شمارنده‌های تلاش ناموفق پاک نمی‌شوند.
 * - برای تلاش‌های ناموفق پی‌درپی تأخیر فزاینده (backoff) اعمال می‌شود.
 * - فایل روی دیسک با دسترسی محدود (0600) و نوشتن اتمیک ذخیره می‌شود.
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_KEYS = 5000;

function pruneList(list, now, windowMs) {
  if (!Array.isArray(list)) return [];
  const cut = now - windowMs;
  return list.filter((ts) => typeof ts === 'number' && Number.isFinite(ts) && ts > cut);
}

function pruneMap(map, now, windowMs, keepKey = '') {
  for (const [k, v] of map.entries()) {
    const clean = pruneList(v, now, windowMs);
    if (clean.length) map.set(k, clean);
    else if (k !== keepKey) map.delete(k);
  }
  while (map.size > MAX_KEYS) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey || oldestKey === keepKey) break;
    map.delete(oldestKey);
  }
}

export function createRateLimitStore({
  dataDir,
  loginWindowMs = 15 * 60_000,
  loginMaxPerIp = 8,
  loginMaxPerEmail = 8,
  loginMaxTotal = 200,
  linkRateWindowMs = 60_000,
  linkRateMax = 10,
  linkGlobalPerHour = 60,
  apiRateWindowMs = 60_000,
  apiRateMax = 240,
  maxBackoffMs = 2500,
  flushDebounceMs = 1500,
} = {}) {
  const filePath = path.resolve(dataDir, 'security-rate-limits.json');
  const loginFails = new Map();
  const linkRateMap = new Map();
  const apiRateMap = new Map();
  let linkGlobal = [];
  let flushTimer = null;

  function load() {
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const now = Date.now();
      if (raw && typeof raw === 'object') {
        if (raw.loginFails && typeof raw.loginFails === 'object') {
          for (const [k, v] of Object.entries(raw.loginFails)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const clean = pruneList(v, now, loginWindowMs);
            if (clean.length) loginFails.set(k, clean);
          }
        }
        if (raw.linkRate && typeof raw.linkRate === 'object') {
          for (const [k, v] of Object.entries(raw.linkRate)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const clean = pruneList(v, now, linkRateWindowMs);
            if (clean.length) linkRateMap.set(k, clean);
          }
        }
        if (Array.isArray(raw.linkGlobal)) {
          linkGlobal = pruneList(raw.linkGlobal, now, 3_600_000);
        }
      }
    } catch {
      // فایل خراب یا ناقص نباید مانع بالا آمدن سرور شود
    }
  }

  function flushNow() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    try {
      const now = Date.now();
      pruneMap(loginFails, now, loginWindowMs, 'all');
      pruneMap(linkRateMap, now, linkRateWindowMs);
      linkGlobal = pruneList(linkGlobal, now, 3_600_000);
      const payload = {
        v: 1,
        savedAt: now,
        loginFails: Object.fromEntries(loginFails.entries()),
        linkRate: Object.fromEntries(linkRateMap.entries()),
        linkGlobal,
      };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${now}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, filePath);
    } catch {
      // عدم اختلال در مسیر احراز هویت در صورت خطای موقت دیسک
    }
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushNow();
    }, flushDebounceMs);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }

  load();

  function recentFails(key) {
    const now = Date.now();
    const list = pruneList(loginFails.get(key) || [], now, loginWindowMs);
    if (list.length) loginFails.set(key, list);
    else loginFails.delete(key);
    return list;
  }

  function loginBlocked(ip, email = '') {
    if (recentFails(`ip:${ip}`).length >= loginMaxPerIp) return true;
    if (email && recentFails(`email:${email}`).length >= loginMaxPerEmail) return true;
    return recentFails('all').length >= loginMaxTotal;
  }

  function loginRetryAfterSeconds(ip, email = '') {
    const lists = [recentFails(`ip:${ip}`), recentFails('all')];
    if (email) lists.push(recentFails(`email:${email}`));
    let oldest = Date.now();
    for (const list of lists) {
      if (list.length && list[0] < oldest) oldest = list[0];
    }
    return Math.max(1, Math.ceil((loginWindowMs - (Date.now() - oldest)) / 1000));
  }

  function getLoginBackoffMs(ip, email = '') {
    const count = Math.max(
      recentFails(`ip:${ip}`).length,
      email ? recentFails(`email:${email}`).length : 0
    );
    if (count < 2) return 0;
    const raw = Math.min(maxBackoffMs, 150 * Math.pow(2, count - 2));
    return Math.round(raw);
  }

  function recordLoginFail(ip, email = '') {
    const now = Date.now();
    const keys = [`ip:${ip}`, 'all'];
    if (email) keys.push(`email:${email}`);
    for (const key of keys) loginFails.set(key, [...recentFails(key), now]);
    pruneMap(loginFails, now, loginWindowMs, 'all');
    flushNow();
  }

  function clearLoginFails(ip, email = '') {
    const hadIp = loginFails.delete(`ip:${ip}`);
    const hadEmail = email ? loginFails.delete(`email:${email}`) : false;
    if (hadIp || hadEmail) flushNow();
  }

  function checkLinkRateLimit(ip) {
    const now = Date.now();
    linkGlobal = pruneList(linkGlobal, now, 3_600_000);
    if (linkGlobal.length >= linkGlobalPerHour) return false;
    const bucket = pruneList(linkRateMap.get(ip) || [], now, linkRateWindowMs);
    if (bucket.length >= linkRateMax) {
      linkRateMap.set(ip, bucket);
      return false;
    }
    bucket.push(now);
    linkGlobal.push(now);
    linkRateMap.set(ip, bucket);
    pruneMap(linkRateMap, now, linkRateWindowMs);
    scheduleFlush();
    return true;
  }

  function checkApiRateLimit(ip) {
    const now = Date.now();
    const bucket = pruneList(apiRateMap.get(ip) || [], now, apiRateWindowMs);
    if (bucket.length >= apiRateMax) {
      apiRateMap.set(ip, bucket);
      return false;
    }
    bucket.push(now);
    apiRateMap.set(ip, bucket);
    pruneMap(apiRateMap, now, apiRateWindowMs);
    return true;
  }

  return {
    filePath,
    loginBlocked,
    loginRetryAfterSeconds,
    getLoginBackoffMs,
    recordLoginFail,
    clearLoginFails,
    checkLinkRateLimit,
    checkApiRateLimit,
    flushNow,
  };
}
