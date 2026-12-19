/**
 * موتور تم و رنگ‌بندی سه‌بعدی امپراطور چرم (پوسته چرمی، طلاکوب و تغییر رنگ زنده در تنظیمات)
 * بدون CSS inline در HTML (سازگار با CSP: script-src 'self'; style-src 'self')
 */

import { sessionStore } from './security.js';

export const THEME_PRESET_KEY = 'emperor_theme_preset_v1';
export const THEME_CUSTOM_KEY = 'emperor_theme_custom_v1';
export const MOTION_3D_KEY = 'emperor_motion_3d_v1';

export const THEME_PRESETS = Object.freeze({
  burgundy: {
    id: 'burgundy',
    label: 'زرشکی امپراطور (پیش‌فرض)',
    swatch: '#54061a',
    accentSwatch: '#c9a14e',
    burgundy: '#54061a',
    wine: '#780d28',
    leatherRed: '#a52a42',
    leatherDeep: '#32030e',
    gold: '#c9a14e',
    goldBright: '#f2d98e',
    goldDeep: '#8c651b',
    light: {
      bg: '#f3e5cf',
      bgSubtle: '#e7d4b8',
      surface: '#fbf3e6',
      surfaceElevated: '#fffdf9',
      surfaceTint: '#f5e6d1',
      ink: '#2a0d14',
      inkSecondary: '#5c3a43',
      inkMuted: '#8a6c73',
      brand: '#780d28',
      brandStrong: '#54061a',
      brandAccent: '#a52a42',
      brandSoft: '#f5d8df',
      goldSoft: '#faefd9',
      border: '#e3ceb2',
      borderStrong: '#ceb38f',
    },
    dark: {
      bg: '#16070c',
      bgSubtle: '#220b13',
      surface: '#270e17',
      surfaceElevated: '#33131f',
      surfaceTint: '#391724',
      ink: '#faf3eb',
      inkSecondary: '#dcc7cc',
      inkMuted: '#a68890',
      brand: '#c94662',
      brandStrong: '#df6580',
      brandAccent: '#e67d93',
      brandSoft: '#431524',
      gold: '#d4b16a',
      goldSoft: '#3a2c16',
      border: '#471c2b',
      borderStrong: '#63283d',
    },
  },
  navy: {
    id: 'navy',
    label: 'سرمه‌ای سلطنتی و طلایی',
    swatch: '#0f2342',
    accentSwatch: '#c9a252',
    burgundy: '#0f2342',
    wine: '#1b3b6f',
    leatherRed: '#2a5699',
    leatherDeep: '#09152a',
    gold: '#c9a252',
    goldBright: '#ebd089',
    goldDeep: '#967024',
    light: {
      bg: '#eef2f7',
      bgSubtle: '#e1e8f2',
      surface: '#fafcff',
      surfaceElevated: '#ffffff',
      surfaceTint: '#f2f5fb',
      ink: '#0e1d36',
      inkSecondary: '#354b6e',
      inkMuted: '#657896',
      brand: '#1b3b6f',
      brandStrong: '#0f2342',
      brandAccent: '#2a5699',
      brandSoft: '#e2eaf7',
      goldSoft: '#f7f0df',
      border: '#d6dfec',
      borderStrong: '#bcc9de',
    },
    dark: {
      bg: '#081120',
      bgSubtle: '#0e1b30',
      surface: '#12233c',
      surfaceElevated: '#182e4f',
      surfaceTint: '#1d365c',
      ink: '#f1f5fb',
      inkSecondary: '#c3d0e5',
      inkMuted: '#899bb8',
      brand: '#4d80cc',
      brandStrong: '#6f9ee3',
      brandAccent: '#86b0ed',
      brandSoft: '#1a3052',
      gold: '#d8b468',
      goldSoft: '#352b18',
      border: '#243c61',
      borderStrong: '#345382',
    },
  },
  emerald: {
    id: 'emerald',
    label: 'زمردی درباری و طلایی',
    swatch: '#0b3527',
    accentSwatch: '#c9a350',
    burgundy: '#0b3527',
    wine: '#155740',
    leatherRed: '#1f7a5a',
    leatherDeep: '#062118',
    gold: '#c9a350',
    goldBright: '#edd188',
    goldDeep: '#946f24',
    light: {
      bg: '#edf4f0',
      bgSubtle: '#dce9e1',
      surface: '#f9fcfa',
      surfaceElevated: '#ffffff',
      surfaceTint: '#f0f7f3',
      ink: '#0c291f',
      inkSecondary: '#32594a',
      inkMuted: '#608274',
      brand: '#155740',
      brandStrong: '#0b3527',
      brandAccent: '#1f7a5a',
      brandSoft: '#dff0e6',
      goldSoft: '#f7f0df',
      border: '#d2e2d8',
      borderStrong: '#b5cebf',
    },
    dark: {
      bg: '#061812',
      bgSubtle: '#0b241c',
      surface: '#103025',
      surfaceElevated: '#153d30',
      surfaceTint: '#1a4939',
      ink: '#eef7f3',
      inkSecondary: '#bfe0d1',
      inkMuted: '#83ab9a',
      brand: '#39a07b',
      brandStrong: '#52be96',
      brandAccent: '#6fd1ac',
      brandSoft: '#174535',
      gold: '#d6b365',
      goldSoft: '#332b16',
      border: '#1f4f3e',
      borderStrong: '#2c6b55',
    },
  },
  espresso: {
    id: 'espresso',
    label: 'قهوه‌ای چرم کلاسیک و برنز',
    swatch: '#3b2013',
    accentSwatch: '#cfa058',
    burgundy: '#3b2013',
    wine: '#5d3420',
    leatherRed: '#844d30',
    leatherDeep: '#24120a',
    gold: '#cfa058',
    goldBright: '#efc985',
    goldDeep: '#966828',
    light: {
      bg: '#f5eee5',
      bgSubtle: '#e9dfd1',
      surface: '#fffcf7',
      surfaceElevated: '#ffffff',
      surfaceTint: '#f7f0e7',
      ink: '#29150b',
      inkSecondary: '#5b3c2c',
      inkMuted: '#876b5c',
      brand: '#5d3420',
      brandStrong: '#3b2013',
      brandAccent: '#844d30',
      brandSoft: '#f2e4d8',
      goldSoft: '#f8efde',
      border: '#e5d7c6',
      borderStrong: '#d1bca4',
    },
    dark: {
      bg: '#150c08',
      bgSubtle: '#21130c',
      surface: '#2b1910',
      surfaceElevated: '#362015',
      surfaceTint: '#402619',
      ink: '#faf3eb',
      inkSecondary: '#dec9ba',
      inkMuted: '#a68b7a',
      brand: '#b9754d',
      brandStrong: '#d08d65',
      brandAccent: '#dfa27d',
      brandSoft: '#45281a',
      gold: '#dbb16b',
      goldSoft: '#3a2b17',
      border: '#4d2f20',
      borderStrong: '#69412d',
    },
  },
  charcoal: {
    id: 'charcoal',
    label: 'ذغالی مشکی و طلای شامپاینی',
    swatch: '#1d1f27',
    accentSwatch: '#d4af64',
    burgundy: '#1d1f27',
    wine: '#323644',
    leatherRed: '#4e5468',
    leatherDeep: '#111218',
    gold: '#d4af64',
    goldBright: '#f2d896',
    goldDeep: '#9a7830',
    light: {
      bg: '#f2f2f5',
      bgSubtle: '#e5e6eb',
      surface: '#fdfdfe',
      surfaceElevated: '#ffffff',
      surfaceTint: '#f4f4f8',
      ink: '#161820',
      inkSecondary: '#464b5c',
      inkMuted: '#73798c',
      brand: '#323644',
      brandStrong: '#1d1f27',
      brandAccent: '#4e5468',
      brandSoft: '#e8e9ef',
      goldSoft: '#f8f1e0',
      border: '#dcdde4',
      borderStrong: '#c3c6d1',
    },
    dark: {
      bg: '#0e0f14',
      bgSubtle: '#171921',
      surface: '#1e212b',
      surfaceElevated: '#272a36',
      surfaceTint: '#2f3342',
      ink: '#f4f5f8',
      inkSecondary: '#c7cad6',
      inkMuted: '#8f94a6',
      brand: '#8b93ad',
      brandStrong: '#a7afc9',
      brandAccent: '#bcc3db',
      brandSoft: '#2c303e',
      gold: '#dec078',
      goldSoft: '#352e1d',
      border: '#343847',
      borderStrong: '#494f63',
    },
  },
  plum: {
    id: 'plum',
    label: 'آلبالویی بنفش و رزگلد',
    swatch: '#3d1337',
    accentSwatch: '#d2a261',
    burgundy: '#3d1337',
    wine: '#5e2055',
    leatherRed: '#863179',
    leatherDeep: '#270a23',
    gold: '#d2a261',
    goldBright: '#f0c992',
    goldDeep: '#996a2f',
    light: {
      bg: '#f5eef4',
      bgSubtle: '#eadde8',
      surface: '#fffbfe',
      surfaceElevated: '#ffffff',
      surfaceTint: '#f8f0f7',
      ink: '#290d25',
      inkSecondary: '#5b3656',
      inkMuted: '#876382',
      brand: '#5e2055',
      brandStrong: '#3d1337',
      brandAccent: '#863179',
      brandSoft: '#f2e0ef',
      goldSoft: '#f8efe2',
      border: '#e5d4e2',
      borderStrong: '#d1b7cd',
    },
    dark: {
      bg: '#150713',
      bgSubtle: '#220d1f',
      surface: '#2c1128',
      surfaceElevated: '#381733',
      surfaceTint: '#421c3d',
      ink: '#faf2f9',
      inkSecondary: '#dec4da',
      inkMuted: '#a685a2',
      brand: '#bf5ead',
      brandStrong: '#d57cc5',
      brandAccent: '#e296d4',
      brandSoft: '#3f1b3a',
      gold: '#ddb272',
      goldSoft: '#3a2b1a',
      border: '#4c2246',
      borderStrong: '#693161',
    },
  },
});

export function normalizeHex(hex, fallback = '#500719') {
  const s = String(hex || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex) {
  const clean = normalizeHex(hex).slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h, s, l) {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r;
  let g;
  let b;
  if (sn === 0) {
    r = g = b = ln;
  } else {
    const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
    const p = 2 * ln - q;
    r = hue2rgb(p, q, hn + 1 / 3);
    g = hue2rgb(p, q, hn);
    b = hue2rgb(p, q, hn - 1 / 3);
  }
  const toHex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function buildCustomThemeSpec(customHex) {
  const hex = normalizeHex(customHex, '#500719');
  const { r, g, b } = hexToRgb(hex);
  const { h, s } = rgbToHsl(r, g, b);
  const sat = Math.max(18, Math.min(82, s));
  const darkBaseL = 18;
  const burgundy = hslToHex(h, Math.min(85, sat + 6), darkBaseL);
  const wine = hslToHex(h, sat, 27);
  const leatherRed = hslToHex(h, Math.max(24, sat - 4), 39);
  const leatherDeep = hslToHex(h, Math.min(88, sat + 8), 11);

  return {
    id: 'custom',
    label: 'رنگ دلخواه شما',
    swatch: burgundy,
    accentSwatch: '#c5a15b',
    burgundy,
    wine,
    leatherRed,
    leatherDeep,
    gold: '#c5a15b',
    goldBright: '#ebd089',
    goldDeep: '#967024',
    light: {
      bg: hslToHex(h, Math.min(28, Math.round(sat * 0.35)), 94),
      bgSubtle: hslToHex(h, Math.min(30, Math.round(sat * 0.38)), 88),
      surface: '#fffcf9',
      surfaceElevated: '#ffffff',
      surfaceTint: hslToHex(h, Math.min(26, Math.round(sat * 0.32)), 95),
      ink: hslToHex(h, Math.min(55, sat), 12),
      inkSecondary: hslToHex(h, Math.min(38, Math.round(sat * 0.65)), 29),
      inkMuted: hslToHex(h, Math.min(22, Math.round(sat * 0.4)), 47),
      brand: wine,
      brandStrong: burgundy,
      brandAccent: leatherRed,
      brandSoft: hslToHex(h, Math.min(52, sat), 92),
      goldSoft: '#f7efe0',
      border: hslToHex(h, Math.min(28, Math.round(sat * 0.42)), 84),
      borderStrong: hslToHex(h, Math.min(30, Math.round(sat * 0.45)), 75),
    },
    dark: {
      bg: hslToHex(h, Math.min(48, sat), 7),
      bgSubtle: hslToHex(h, Math.min(46, sat), 10),
      surface: hslToHex(h, Math.min(44, sat), 13),
      surfaceElevated: hslToHex(h, Math.min(42, sat), 17),
      surfaceTint: hslToHex(h, Math.min(40, sat), 20),
      ink: '#faf5ef',
      inkSecondary: hslToHex(h, Math.min(22, Math.round(sat * 0.35)), 82),
      inkMuted: hslToHex(h, Math.min(18, Math.round(sat * 0.3)), 60),
      brand: hslToHex(h, Math.min(72, Math.max(45, sat)), 58),
      brandStrong: hslToHex(h, Math.min(76, Math.max(48, sat)), 68),
      brandAccent: hslToHex(h, Math.min(78, Math.max(50, sat)), 74),
      brandSoft: hslToHex(h, Math.min(48, sat), 20),
      gold: '#d4b16a',
      goldSoft: '#3a2c16',
      border: hslToHex(h, Math.min(40, sat), 22),
      borderStrong: hslToHex(h, Math.min(42, sat), 31),
    },
  };
}

export const MOTION_MODES = Object.freeze(['full', 'mild', 'off']);

export function normalizeMotionMode(value, fallback = 'full') {
  if (value === 'off' || value === false || value === '0' || value === 0) return 'off';
  if (value === 'mild') return 'mild';
  if (value === 'full' || value === true || value === '1' || value === 1) return 'full';
  return fallback;
}

export function isOsReducedMotion() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export function isLowSpecDevice() {
  try {
    if (typeof navigator === 'undefined') return false;
    const cores = Number(navigator.hardwareConcurrency || 0);
    const mem = Number(navigator.deviceMemory || 0);
    return (cores > 0 && cores <= 4) || (mem > 0 && mem <= 2);
  } catch {
    return false;
  }
}

export function resolveEffectiveMotionMode(prefMode = 'full', opts = {}) {
  const mode = normalizeMotionMode(prefMode, 'full');
  const osReduced = opts.osReduced ?? isOsReducedMotion();
  if (osReduced || mode === 'off') return 'off';
  const lowSpec = opts.lowSpec ?? isLowSpecDevice();
  if (mode === 'full' && lowSpec) return 'mild';
  return mode;
}

let lastAppliedThemeOpts = null;
let motionWatcherBound = false;

export function setupMotionPreferenceWatcher() {
  if (motionWatcherBound) return;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  try {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => {
      if (lastAppliedThemeOpts) applyThemeAppearance(lastAppliedThemeOpts);
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    motionWatcherBound = true;
  } catch {
    // ignore unsupported environments
  }
}

/** تم و ظاهر هر حساب جدا ذخیره می‌شود تا تغییر یک همکار روی گوشی/مرورگر مشترک، ظاهر مدیر را عوض نکند */
function themeStoreKey(base) {
  try {
    const uid = sessionStore.getUser()?.uid;
    return uid ? `${base}.${String(uid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)}` : base;
  } catch {
    return base;
  }
}
function themeRead(base) {
  const scoped = themeStoreKey(base);
  const v = window.localStorage.getItem(scoped);
  return v === null && scoped !== base ? window.localStorage.getItem(base) : v;
}

export function readSavedThemePrefs() {
  try {
    const rawPreset = themeRead(THEME_PRESET_KEY);
    const rawCustom = themeRead(THEME_CUSTOM_KEY);
    const motionRaw = themeRead(MOTION_3D_KEY);
    const preset = rawPreset || 'burgundy';
    const customColor = normalizeHex(rawCustom || '#500719', '#500719');
    const motionMode = motionRaw === null ? 'full' : normalizeMotionMode(motionRaw, 'full');
    return {
      hasSavedPreset: rawPreset === 'custom' || Boolean(rawPreset && THEME_PRESETS[rawPreset]),
      hasSavedCustom: Boolean(rawCustom),
      hasSavedMotion: motionRaw !== null,
      preset: preset === 'custom' || THEME_PRESETS[preset] ? preset : 'burgundy',
      customColor,
      motionMode,
      motion3d: motionMode !== 'off',
    };
  } catch {
    return {
      hasSavedPreset: false,
      hasSavedCustom: false,
      hasSavedMotion: false,
      preset: 'burgundy',
      customColor: '#500719',
      motionMode: 'full',
      motion3d: true,
    };
  }
}

export function saveThemePrefs({ preset, customColor, motionMode, motion3d } = {}) {
  try {
    if (preset) window.localStorage.setItem(themeStoreKey(THEME_PRESET_KEY), preset);
    if (customColor) window.localStorage.setItem(themeStoreKey(THEME_CUSTOM_KEY), normalizeHex(customColor));
    if (motionMode !== undefined) {
      window.localStorage.setItem(themeStoreKey(MOTION_3D_KEY), normalizeMotionMode(motionMode, 'full'));
    } else if (typeof motion3d === 'boolean') {
      window.localStorage.setItem(themeStoreKey(MOTION_3D_KEY), motion3d ? 'full' : 'off');
    }
  } catch {
    // ignore storage quota errors
  }
}

export function applyThemeAppearance({ themeMode = 'light', preset, customColor, motionMode, motion3d } = {}) {
  const saved = readSavedThemePrefs();
  const activePresetId =
    preset === 'custom' || (preset && THEME_PRESETS[preset]) ? preset : saved.preset;
  const activeCustomHex = normalizeHex(customColor || saved.customColor, '#500719');
  const requestedMotionMode =
    motionMode !== undefined
      ? normalizeMotionMode(motionMode, 'full')
      : typeof motion3d === 'boolean'
        ? (motion3d ? 'full' : 'off')
        : saved.motionMode;
  const effectiveMotionMode = resolveEffectiveMotionMode(requestedMotionMode);
  const activeMotion = effectiveMotionMode !== 'off';
  const isDark = themeMode === 'dark';

  const spec =
    activePresetId === 'custom'
      ? buildCustomThemeSpec(activeCustomHex)
      : THEME_PRESETS[activePresetId] || THEME_PRESETS.burgundy;

  const modeTokens = isDark ? spec.dark : spec.light;
  const rootEl = document.documentElement;
  rootEl.dataset.theme = isDark ? 'dark' : 'light';
  rootEl.dataset.themePreset = spec.id;
  rootEl.dataset.motion3d = requestedMotionMode;
  rootEl.dataset.motion3dEffective = effectiveMotionMode;

  const vars = {
    '--burgundy': spec.burgundy,
    '--wine': spec.wine,
    '--leather-red': spec.leatherRed,
    '--leather-deep': spec.leatherDeep,
    '--espresso': spec.leatherDeep,
    '--gold': modeTokens.gold || spec.gold,
    '--gold-bright': spec.goldBright,
    '--gold-deep': spec.goldDeep,
    '--bg': modeTokens.bg,
    '--bg-subtle': modeTokens.bgSubtle,
    '--surface': modeTokens.surface,
    '--surface-elevated': modeTokens.surfaceElevated,
    '--surface-tint': modeTokens.surfaceTint,
    '--ink': modeTokens.ink,
    '--ink-secondary': modeTokens.inkSecondary,
    '--ink-muted': modeTokens.inkMuted,
    '--brand': modeTokens.brand,
    '--brand-strong': modeTokens.brandStrong,
    '--brand-accent': modeTokens.brandAccent,
    '--brand-soft': modeTokens.brandSoft,
    '--gold-soft': modeTokens.goldSoft,
    '--border': modeTokens.border,
    '--border-strong': modeTokens.borderStrong,
  };

  for (const [k, v] of Object.entries(vars)) {
    if (v) rootEl.style.setProperty(k, v);
  }

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', spec.burgundy);

  lastAppliedThemeOpts = {
    themeMode: isDark ? 'dark' : 'light',
    preset: spec.id,
    customColor: activeCustomHex,
    motionMode: requestedMotionMode,
  };
  setupMotionPreferenceWatcher();

  try {
    if (typeof window !== 'undefined' && typeof window.EmperorAndroid?.setTopEdgeColor === 'function') {
      window.EmperorAndroid.setTopEdgeColor(spec.burgundy);
    }
  } catch {
    // ignore non-Android environments
  }

  return {
    preset: spec.id,
    customColor: activeCustomHex,
    motionMode: requestedMotionMode,
    effectiveMotionMode,
    motion3d: activeMotion,
    themeMode: isDark ? 'dark' : 'light',
  };
}

