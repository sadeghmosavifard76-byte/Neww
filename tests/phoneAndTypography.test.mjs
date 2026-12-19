import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { formatPhoneFa, formatCodeFa, faOrderCode, faNumber } from '../web/src/core/jalali.js';
import {
  DEFAULT_TYPO_PREFS,
  FONT_SIZE_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  TEXT_COLOR_OPTIONS,
  normalizeTypographyPrefs,
  loadTypographyPrefs,
  saveTypographyPrefs,
  resetTypographyPrefs,
  syncTypographyForCurrentAccount,
} from '../web/src/services/typographyPrefs.js';
import { buildAppearanceMarkup } from '../web/src/ui/appearanceModal.js';

function withMockDomAndStorage(run) {
  const lsMap = new Map();
  const dataset = {};
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLs = globalThis.localStorage;

  const ls = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(String(k), String(v)),
    removeItem: (k) => lsMap.delete(String(k)),
    clear: () => lsMap.clear(),
  };

  globalThis.localStorage = ls;
  globalThis.window = {
    localStorage: ls,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  globalThis.document = {
    documentElement: { dataset, style: { setProperty() {}, getPropertyValue: () => '' } },
    querySelector: () => null,
  };

  try {
    return run({ lsMap, dataset });
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLs;
  }
}

test('formatPhoneFa keeps leading zero, uses Persian digits, no thousands separator', () => {
  assert.equal(formatPhoneFa('09123456789'), '۰۹۱۲ ۳۴۵ ۶۷۸۹');
  assert.equal(formatPhoneFa('۰۹۱۲۳۴۵۶۷۸۹'), '۰۹۱۲ ۳۴۵ ۶۷۸۹');
  assert.equal(formatPhoneFa('9123456789'), '۰۹۱۲ ۳۴۵ ۶۷۸۹');
  assert.equal(formatPhoneFa('02112345678'), '۰۲۱ ۱۲۳۴ ۵۶۷۸');
  // Unusual lengths keep raw digits in Persian with no grouping
  assert.equal(formatPhoneFa('12345'), '۱۲۳۴۵');
  assert.equal(formatPhoneFa('00989123456789'), '۰۰۹۸۹۱۲۳۴۵۶۷۸۹');
  assert.equal(formatPhoneFa(''), '');
  // Verify NO comma or Arabic thousands separator ever appears
  for (const raw of ['09123456789', '02188776655', '9121112233', '1234567']) {
    const out = formatPhoneFa(raw);
    assert.equal(/[,٬]/.test(out), false, `Separator found in formatPhoneFa(${raw}) => ${out}`);
  }
});

test('formatCodeFa and faOrderCode remove thousands separators and render Persian digits', () => {
  assert.equal(formatCodeFa(1001), '۱۰۰۱');
  assert.equal(formatCodeFa('1001'), '۱۰۰۱');
  assert.equal(formatCodeFa('1,001'), '۱۰۰۱');
  assert.equal(formatCodeFa('۱٬۰۰۱'), '۱۰۰۱');
  assert.equal(formatCodeFa('ORD-1001'), 'ORD-۱۰۰۱');
  assert.equal(faOrderCode(1001, 'o_1001'), '۱۰۰۱');
  assert.equal(faOrderCode(null, 'ord_1005'), '۱۰۰۵');
  assert.equal(faOrderCode('', ''), '—');
  // Amounts/counts still use faNumber with separators
  assert.ok(faNumber(1250000).includes('٬') || faNumber(1250000).includes(','));
});

test('typographyPrefs: strict validation, per-account isolation, and logged-out defaults', () => {
  assert.equal(FONT_SIZE_OPTIONS.length, 5);
  assert.equal(FONT_WEIGHT_OPTIONS.length, 3);
  assert.equal(TEXT_COLOR_OPTIONS.length, 6);

  // Invalid values safely ignored / normalized
  assert.deepEqual(normalizeTypographyPrefs({ fs: 'huge', fw: 'black', tc: 'neon' }), DEFAULT_TYPO_PREFS);

  withMockDomAndStorage(({ dataset }) => {
    // Save prefs for user A
    saveTypographyPrefs({ fs: 'xl', fw: 'bold', tc: 'brown' }, { uid: 'userA' });
    assert.equal(dataset.fs, 'xl');
    assert.equal(dataset.fw, 'bold');
    assert.equal(dataset.tc, 'brown');

    // Invalid partial update does not corrupt saved prefs
    saveTypographyPrefs({ fs: 'invalid_size' }, { uid: 'userA' });
    assert.deepEqual(loadTypographyPrefs({ uid: 'userA' }), { fs: 'xl', fw: 'bold', tc: 'brown' });

    // Switching to user B returns defaults (no leakage from user A)
    syncTypographyForCurrentAccount({ uid: 'userB' });
    assert.equal(dataset.fs, 'md');
    assert.equal(dataset.fw, 'normal');
    assert.equal(dataset.tc, 'default');

    // User B saves different prefs
    saveTypographyPrefs({ fs: 'sm', fw: 'light', tc: 'slate' }, { uid: 'userB' });
    assert.deepEqual(loadTypographyPrefs({ uid: 'userB' }), { fs: 'sm', fw: 'light', tc: 'slate' });
    assert.deepEqual(loadTypographyPrefs({ uid: 'userA' }), { fs: 'xl', fw: 'bold', tc: 'brown' });

    // Logged out -> always defaults
    syncTypographyForCurrentAccount({ uid: '' });
    assert.equal(dataset.fs, 'md');
    assert.equal(dataset.fw, 'normal');
    assert.equal(dataset.tc, 'default');

    // Reset user A only
    resetTypographyPrefs({ uid: 'userA' });
    assert.deepEqual(loadTypographyPrefs({ uid: 'userA' }), DEFAULT_TYPO_PREFS);
    assert.deepEqual(loadTypographyPrefs({ uid: 'userB' }), { fs: 'sm', fw: 'light', tc: 'slate' });
  });
});

test('unified Appearance markup has 4 collapsible sections, preview, reset, personal badges, and zero inline styles', () => {
  withMockDomAndStorage(() => {
    const html = buildAppearanceMarkup({ theme: 'light', themePreset: 'burgundy', motionMode: 'mild' }, { includeWidget: true, dialEnabled: true });
    assert.ok(html.includes('data-appear-sec="theme"'));
    assert.ok(html.includes('data-appear-sec="motion"'));
    assert.ok(html.includes('data-appear-sec="typography"'));
    assert.ok(html.includes('data-appear-sec="widget"'));
    assert.ok(html.includes('id="open-widget-settings-btn-tab"'));
    assert.ok(html.includes('id="typo-reset-btn"'));
    assert.ok(html.includes('typo-preview-sample'));
    const badgeCount = (html.match(/فقط برای حساب شما/g) || []).length;
    assert.equal(badgeCount, 4, 'Each of the 4 collapsible sections must show the personal badge');
    assert.equal(/\bstyle\s*=\s*["'`]/i.test(html), false, 'Must not contain inline style=""');
    assert.equal(/<style\b/i.test(html), false, 'Must not contain <style>');
  });
});

test('Stage 1–3 CSP & forbidden files sanity check', () => {
  const checkedJs = [
    'web/src/services/typographyPrefs.js',
    'web/src/ui/appearanceModal.js',
    'web/src/modules/customerProfileModal.js',
    'web/src/modules/tools.js',
    'web/src/core/jalali.js',
  ];
  for (const f of checkedJs) {
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(/\bstyle\s*=\s*["'`]/i.test(src), false, `Inline style="" found in ${f}`);
    assert.equal(/<style\b/i.test(src), false, `<style> tag found in ${f}`);
  }
  const profileSrc = fs.readFileSync('web/src/modules/customerProfileModal.js', 'utf8');
  assert.ok(profileSrc.includes('formatPhoneFa(p.displayPhone)'));
  assert.ok(profileSrc.includes('id="prof-new-order"'));
  assert.ok(profileSrc.includes('extraMoreItems.length'));
});
