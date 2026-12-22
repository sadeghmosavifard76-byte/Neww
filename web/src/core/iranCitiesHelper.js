/**
 * کمک‌ابزار آفلاین جستجو و پیشنهاد نام شهرهای ایران (مرحله ۶)
 * داده از فایل web/data/iran-cities.json (MIT License) خوانده می‌شود.
 */
import { normalizePersian, toLatinDigits } from './jalali.js';

let cachedCities = null;
let loadingPromise = null;

export function normCityKey(raw) {
  return normalizePersian(toLatinDigits(String(raw || '').trim()))
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

function indexCities(rawList) {
  const list = Array.isArray(rawList?.cities) ? rawList.cities : Array.isArray(rawList) ? rawList : [];
  return list
    .map((c) => {
      const name = String(c?.name || '').trim();
      const province = String(c?.province || '').trim();
      if (!name) return null;
      return { name, province, norm: normCityKey(name) };
    })
    .filter(Boolean);
}

export async function loadIranCities() {
  if (cachedCities) return cachedCities;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const res = await fetch('./data/iran-cities.json');
      if (!res.ok) return [];
      const data = await res.json();
      cachedCities = indexCities(data);
      return cachedCities;
    } catch {
      return [];
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

export function prepareIranCities(rawData) {
  return indexCities(rawData);
}

export function searchIranCities(query, cities, limit = 10) {
  const q = normCityKey(query);
  const list = Array.isArray(cities) ? cities : [];
  if (!q) return list.slice(0, limit);
  const starts = [];
  const includes = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (item.norm.startsWith(q)) starts.push(item);
    else if (item.norm.includes(q)) includes.push(item);
  }
  return starts.concat(includes).slice(0, limit);
}

export function isKnownIranCity(input, cities) {
  const q = normCityKey(input);
  if (!q) return true;
  const list = Array.isArray(cities) ? cities : [];
  return list.some((c) => c.norm === q);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

export function suggestClosestIranCities(input, cities, limit = 4) {
  const q = normCityKey(input);
  if (!q) return [];
  const list = Array.isArray(cities) ? cities : [];
  const maxDist = Math.max(2, Math.floor(q.length * 0.45) + 1);
  const scored = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (seen.has(c.norm)) continue;
    let score = 999;
    if (c.norm.startsWith(q)) score = (c.norm.length - q.length) * 0.4;
    else if (q.startsWith(c.norm) && c.norm.length >= 2) score = (q.length - c.norm.length) * 0.6;
    else if (c.norm.includes(q)) score = 1.5 + (c.norm.length - q.length) * 0.2;
    else {
      const d = levenshtein(q, c.norm);
      if (d <= maxDist) score = d + 0.5;
    }
    if (score < 999) {
      seen.add(c.norm);
      scored.push({ name: c.name, province: c.province, score });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.name.length - b.name.length);
  return scored.slice(0, limit).map(({ name, province }) => ({ name, province }));
}

/**
 * پیشنهاد شهر از روی آدرس — فقط پیشنهاد می‌دهد و هرگز ورودی کاربر را بازنویسی نمی‌کند.
 */
export function suggestCityFromAddress(address, cities) {
  const normAddr = normCityKey(address);
  if (!normAddr || normAddr.length < 3) return null;
  const list = Array.isArray(cities) ? cities : [];
  let best = null;
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (c.norm.length < 3) continue;
    if (!normAddr.includes(c.norm)) continue;
    if (!best || c.norm.length > best.norm.length) {
      best = c;
    }
  }
  return best ? { name: best.name, province: best.province } : null;
}
