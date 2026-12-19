/**
 * تنظیمات نوشته‌ها (اندازه، ضخامت، رنگ متن اصلی) به‌صورت مستقل برای هر حساب کاربری
 * بدون استایل درون‌خطی — فقط با data-attribute روی <html> و کلاس‌های CSS در base.css
 */

import { sessionStore } from '../core/security.js';

export const TYPO_PREFS_KEY = 'emperor_typography_prefs_v1';

export const FONT_SIZE_OPTIONS = Object.freeze([
  { id: 'xs', label: 'خیلی کوچک', pct: '90%' },
  { id: 'sm', label: 'کوچک', pct: '95%' },
  { id: 'md', label: 'معمولی', pct: '100%' },
  { id: 'lg', label: 'بزرگ', pct: '112%' },
  { id: 'xl', label: 'خیلی بزرگ', pct: '125%' },
]);

export const FONT_WEIGHT_OPTIONS = Object.freeze([
  { id: 'light', label: 'نازک', weight: 400 },
  { id: 'normal', label: 'معمولی', weight: 500 },
  { id: 'bold', label: 'ضخیم', weight: 700 },
]);

export const TEXT_COLOR_OPTIONS = Object.freeze([
  { id: 'default', label: 'پیش‌فرض' },
  { id: 'darker', label: 'تیره‌تر' },
  { id: 'muted', label: 'ملایم‌تر' },
  { id: 'burgundy', label: 'زرشکی' },
  { id: 'brown', label: 'قهوه‌ای' },
  { id: 'slate', label: 'خاکستری تیره' },
]);

const VALID_FS = new Set(FONT_SIZE_OPTIONS.map((o) => o.id));
const VALID_FW = new Set(FONT_WEIGHT_OPTIONS.map((o) => o.id));
const VALID_TC = new Set(TEXT_COLOR_OPTIONS.map((o) => o.id));

export const DEFAULT_TYPO_PREFS = Object.freeze({
  fs: 'md',
  fw: 'normal',
  tc: 'default',
});

export function normalizeTypographyPrefs(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    fs: VALID_FS.has(src.fs) ? src.fs : DEFAULT_TYPO_PREFS.fs,
    fw: VALID_FW.has(src.fw) ? src.fw : DEFAULT_TYPO_PREFS.fw,
    tc: VALID_TC.has(src.tc) ? src.tc : DEFAULT_TYPO_PREFS.tc,
  };
}

function getActiveUid(explicitUid) {
  if (explicitUid !== undefined) {
    return explicitUid ? String(explicitUid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) : '';
  }
  try {
    const uid = sessionStore.getUser()?.uid;
    return uid ? String(uid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) : '';
  } catch {
    return '';
  }
}

export function typographyStoreKey(explicitUid) {
  const uid = getActiveUid(explicitUid);
  return uid ? `${TYPO_PREFS_KEY}.${uid}` : '';
}

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    /* ignore */
  }
  return null;
}

export function loadTypographyPrefs({ uid } = {}) {
  const key = typographyStoreKey(uid);
  if (!key) return { ...DEFAULT_TYPO_PREFS };
  const ls = getStorage();
  if (!ls) return { ...DEFAULT_TYPO_PREFS };
  try {
    const raw = ls.getItem(key);
    if (!raw) return { ...DEFAULT_TYPO_PREFS };
    return normalizeTypographyPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TYPO_PREFS };
  }
}

export function applyTypographyPrefs(prefs = DEFAULT_TYPO_PREFS) {
  const norm = normalizeTypographyPrefs(prefs);
  try {
    const rootEl = typeof document !== 'undefined' ? document.documentElement : null;
    if (rootEl && rootEl.dataset) {
      rootEl.dataset.fs = norm.fs;
      rootEl.dataset.fw = norm.fw;
      rootEl.dataset.tc = norm.tc;
    }
  } catch {
    /* ignore non-DOM environments */
  }
  return norm;
}

function readCurrentDomPrefs() {
  try {
    const ds = typeof document !== 'undefined' ? document.documentElement?.dataset : null;
    if (ds) return normalizeTypographyPrefs({ fs: ds.fs, fw: ds.fw, tc: ds.tc });
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_TYPO_PREFS };
}

export function saveTypographyPrefs(partial = {}, { uid } = {}) {
  const key = typographyStoreKey(uid);
  const current = key ? loadTypographyPrefs({ uid }) : readCurrentDomPrefs();
  const next = normalizeTypographyPrefs({
    fs: partial.fs !== undefined && VALID_FS.has(partial.fs) ? partial.fs : current.fs,
    fw: partial.fw !== undefined && VALID_FW.has(partial.fw) ? partial.fw : current.fw,
    tc: partial.tc !== undefined && VALID_TC.has(partial.tc) ? partial.tc : current.tc,
  });
  const ls = getStorage();
  if (key && ls) {
    try {
      ls.setItem(key, JSON.stringify(next));
    } catch {
      /* ignore quota errors */
    }
  }
  return applyTypographyPrefs(next);
}

export function resetTypographyPrefs({ uid } = {}) {
  const key = typographyStoreKey(uid);
  const ls = getStorage();
  if (key && ls) {
    try {
      ls.removeItem(key);
    } catch {
      /* ignore */
    }
  }
  return applyTypographyPrefs(DEFAULT_TYPO_PREFS);
}

export function syncTypographyForCurrentAccount({ uid } = {}) {
  const key = typographyStoreKey(uid);
  if (!key) {
    return applyTypographyPrefs(DEFAULT_TYPO_PREFS);
  }
  return applyTypographyPrefs(loadTypographyPrefs({ uid }));
}
