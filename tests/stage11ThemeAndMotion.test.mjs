/**
 * Stage 11 Verification: Logo, Compact Header, Unified Theme Tokens & 3-State 3D Motion Controls
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  THEME_PRESETS,
  THEME_PRESET_KEY,
  THEME_CUSTOM_KEY,
  MOTION_3D_KEY,
  MOTION_MODES,
  normalizeMotionMode,
  resolveEffectiveMotionMode,
  readSavedThemePrefs,
  saveThemePrefs,
  applyThemeAppearance,
} from '../web/src/core/themeEngine.js';
import { buildAppearanceMarkup } from '../web/src/ui/appearanceModal.js';

function withMockDom(run) {
  const lsData = new Map();
  const rootDataset = {};
  const cssVars = new Map();
  const metaAttrs = new Map([['content', '#500719']]);
  let androidTopColor = '';

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  globalThis.window = {
    localStorage: {
      getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
      setItem: (k, v) => lsData.set(k, String(v)),
      removeItem: (k) => lsData.delete(k),
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    EmperorAndroid: {
      setTopEdgeColor(c) {
        androidTopColor = String(c);
      },
    },
  };

  globalThis.document = {
    documentElement: {
      dataset: rootDataset,
      style: {
        setProperty(k, v) {
          cssVars.set(k, String(v));
        },
        getPropertyValue(k) {
          return cssVars.get(k) || '';
        },
      },
    },
    querySelector(sel) {
      if (sel === 'meta[name="theme-color"]') {
        return {
          setAttribute(k, v) {
            metaAttrs.set(k, String(v));
          },
          getAttribute(k) {
            return metaAttrs.get(k) || null;
          },
        };
      }
      return null;
    },
  };

  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const canOverrideNav = !navDesc || navDesc.writable || navDesc.configurable;
  if (canOverrideNav) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { hardwareConcurrency: 8, deviceMemory: 8 },
      configurable: true,
      writable: true,
    });
  }

  try {
    return run({
      lsData,
      rootDataset,
      cssVars,
      metaAttrs,
      getAndroidTopColor: () => androidTopColor,
    });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (canOverrideNav && navDesc) {
      Object.defineProperty(globalThis, 'navigator', navDesc);
    }
  }
}

test('Stage 11: MOTION_MODES, normalizeMotionMode & resolveEffectiveMotionMode handle OS/low-spec safely', () => {
  assert.deepEqual(MOTION_MODES, ['full', 'mild', 'off']);

  assert.equal(normalizeMotionMode('full'), 'full');
  assert.equal(normalizeMotionMode('mild'), 'mild');
  assert.equal(normalizeMotionMode('off'), 'off');
  assert.equal(normalizeMotionMode('1'), 'full');
  assert.equal(normalizeMotionMode('0'), 'off');
  assert.equal(normalizeMotionMode(true), 'full');
  assert.equal(normalizeMotionMode(false), 'off');
  assert.equal(normalizeMotionMode('unexpected', 'mild'), 'mild');

  assert.equal(resolveEffectiveMotionMode('full', { osReduced: true, lowSpec: false }), 'off');
  assert.equal(resolveEffectiveMotionMode('mild', { osReduced: true, lowSpec: false }), 'off');
  assert.equal(resolveEffectiveMotionMode('full', { osReduced: false, lowSpec: true }), 'mild');
  assert.equal(resolveEffectiveMotionMode('mild', { osReduced: false, lowSpec: true }), 'mild');
  assert.equal(resolveEffectiveMotionMode('off', { osReduced: false, lowSpec: true }), 'off');
  assert.equal(resolveEffectiveMotionMode('full', { osReduced: false, lowSpec: false }), 'full');
});

test('Stage 11: themeEngine persists full/mild/off + applies dataset, CSS vars, meta theme-color & Android edge color', () => {
  withMockDom(({ lsData, rootDataset, cssVars, metaAttrs, getAndroidTopColor }) => {
    saveThemePrefs({ preset: 'emerald', customColor: '#124030', motionMode: 'mild' });
    assert.equal(lsData.get(THEME_PRESET_KEY), 'emerald');
    assert.equal(lsData.get(THEME_CUSTOM_KEY), '#124030');
    assert.equal(lsData.get(MOTION_3D_KEY), 'mild');

    const saved = readSavedThemePrefs();
    assert.equal(saved.preset, 'emerald');
    assert.equal(saved.motionMode, 'mild');
    assert.equal(saved.motion3d, true);

    const applied = applyThemeAppearance({
      themeMode: 'dark',
      preset: 'emerald',
      motionMode: 'mild',
    });
    assert.equal(applied.preset, 'emerald');
    assert.equal(applied.motionMode, 'mild');
    assert.equal(applied.effectiveMotionMode, 'mild');
    assert.equal(applied.themeMode, 'dark');

    assert.equal(rootDataset.theme, 'dark');
    assert.equal(rootDataset.themePreset, 'emerald');
    assert.equal(rootDataset.motion3d, 'mild');
    assert.equal(rootDataset.motion3dEffective, 'mild');

    const emSpec = THEME_PRESETS.emerald;
    assert.equal(cssVars.get('--burgundy'), emSpec.burgundy);
    assert.equal(cssVars.get('--leather-deep'), emSpec.leatherDeep);
    assert.equal(cssVars.get('--espresso'), emSpec.leatherDeep);
    assert.equal(cssVars.get('--gold'), emSpec.dark.gold);
    assert.equal(metaAttrs.get('content'), emSpec.burgundy);
    assert.equal(getAndroidTopColor(), emSpec.burgundy);

    // Legacy boolean compatibility: '0' -> 'off', '1' -> 'full'
    lsData.set(MOTION_3D_KEY, '0');
    assert.equal(readSavedThemePrefs().motionMode, 'off');
    assert.equal(readSavedThemePrefs().motion3d, false);

    lsData.set(MOTION_3D_KEY, '1');
    assert.equal(readSavedThemePrefs().motionMode, 'full');
    assert.equal(readSavedThemePrefs().motion3d, true);
  });
});

test('Stage 11: buildAppearanceMarkup renders 3-state motion buttons cleanly without CSP-violating inline styles', () => {
  withMockDom(() => {
    saveThemePrefs({ motionMode: 'mild' });
    const html = buildAppearanceMarkup({ theme: 'light', themePreset: 'burgundy', motionMode: 'mild' });

    assert.ok(html.includes('id="appearance-motion-3d"'), 'Must keep #appearance-motion-3d toggle');
    for (const mode of ['full', 'mild', 'off']) {
      assert.ok(html.includes(`data-motion-mode="${mode}"`), `Missing motion mode button "${mode}"`);
    }
    assert.match(html, /class="theme-motion-btn is-active"[\s\S]*?data-motion-mode="mild"/);
    assert.equal(/style\s*=\s*["']/.test(html), false, 'Appearance markup must never emit inline style=');

    const buttons = html.match(/<button\b[^>]*>/g) || [];
    assert.ok(buttons.length >= 10);
    for (const btn of buttons) {
      assert.match(btn, /type="button"/, `Every button must specify type="button": ${btn}`);
    }
  });
});

test('Stage 11: official logo assets, compact mobile topbar, CSS theme tokens & 3-state motion CSS rules exist', () => {
  const expectedAssets = [
    'emperor-logo.webp',
    'emperor-logo-192.webp',
    'emperor-logo-512.webp',
    'emperor-logo-192.png',
    'emperor-logo-512.png',
    'emperor-favicon.png',
    'emperor-apple-touch-icon.png',
  ];
  for (const name of expectedAssets) {
    const filePath = path.join('web', 'assets', name);
    assert.ok(fs.existsSync(filePath), `Missing official logo asset: ${filePath}`);
    const size = fs.statSync(filePath).size;
    assert.ok(size > 1000 && size < 50 * 1024, `${filePath} size out of crisp budget (${size} bytes)`);
  }

  const tokensCss = fs.readFileSync('web/styles/tokens.css', 'utf8');
  const baseCss = fs.readFileSync('web/styles/base.css', 'utf8');
  const layoutCss = fs.readFileSync('web/styles/layout.css', 'utf8');
  const componentsCss = fs.readFileSync('web/styles/components.css', 'utf8');

  assert.ok(tokensCss.includes('--espresso:'), 'tokens.css missing --espresso');
  assert.ok(tokensCss.includes('--ink-on-gold:'), 'tokens.css missing --ink-on-gold');
  assert.ok(baseCss.includes('[data-motion3d-effective="mild"]'), 'base.css missing mild motion rules');
  assert.ok(baseCss.includes('[data-motion3d-effective="off"]'), 'base.css missing effective off motion rules');

  // Compact mobile header and duplicate logo suppression
  assert.ok(layoutCss.includes('min-height: calc(44px + env(safe-area-inset-top, 0px))'));
  assert.ok(layoutCss.includes('[data-tool-card="account"] .auth-brand-logo'));
  assert.ok(layoutCss.includes('var(--ink-on-gold'));
  assert.equal(layoutCss.includes('#1f0208'), false, 'layout.css should not retain hardcoded #1f0208 shadows');

  // Chat hub header & boot bar bound to CSS vars
  assert.ok(componentsCss.includes('.theme-motion-modes'));
  assert.ok(componentsCss.includes('.theme-motion-btn.is-active'));
  assert.ok(componentsCss.includes('.theme-motion-hint'));
  assert.equal(componentsCss.includes('#4f0b1c'), false, 'components.css should not retain hardcoded #4f0b1c');
  assert.equal(componentsCss.includes('#6f1229'), false, 'components.css should not retain hardcoded #6f1229');
});
