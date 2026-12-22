import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { BUSY_DELAY_MS, showBusy, hideBusy } from '../web/src/ui/feedback.js';
import { DEFAULT_CFG, resolveWidgetConfig, getWidgetStorageKey } from '../web/src/modules/floatingWidget.js';

function createFakeDom() {
  const created = [];
  const makeEl = (tag) => {
    const children = [];
    const attrs = {};
    const txtEl = { textContent: '' };
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      isConnected: true,
      innerHTML: '',
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k]; },
      querySelector(sel) {
        if (sel === '#app-busy-txt') return txtEl;
        return null;
      },
      appendChild(c) { children.push(c); },
      children,
      txtEl,
    };
    created.push(el);
    return el;
  };
  const body = makeEl('body');
  return {
    document: {
      body,
      createElement: makeEl,
      getElementById: (id) => created.find((e) => e.id === id) || null,
    },
    created,
  };
}

test('R1.2: showBusy delays overlay by 400ms (no flicker), disables button immediately, and hides immediately', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevDoc = globalThis.document;
  const { document, created } = createFakeDom();
  globalThis.document = document;
  try {
    const btn = { disabled: false };
    assert.equal(BUSY_DELAY_MS, 400);

    // Fast operation (<400ms): overlay never appears, button disabled/re-enabled immediately
    showBusy('در حال ذخیره...', btn);
    assert.equal(btn.disabled, true, 'Button must disable immediately to guard double click');
    t.mock.timers.tick(399);
    const early = created.find((e) => e.id === 'app-busy-overlay');
    assert.equal(Boolean(early && !early.hidden), false, 'Overlay must NOT show before 400ms');
    hideBusy(btn);
    assert.equal(btn.disabled, false, 'Button must re-enable immediately');
    t.mock.timers.tick(500);
    const afterFast = created.find((e) => e.id === 'app-busy-overlay');
    assert.equal(Boolean(afterFast && !afterFast.hidden), false, 'Cancelled timer must never show overlay');

    // Slow operation (>=400ms): overlay appears at 400ms and hides immediately on hideBusy
    showBusy('در حال دریافت گزارش...', btn);
    t.mock.timers.tick(400);
    const shown = created.find((e) => e.id === 'app-busy-overlay');
    assert.ok(shown && shown.hidden === false, 'Overlay must show at 400ms');
    assert.equal(shown.txtEl.textContent, 'در حال دریافت گزارش...');
    assert.match(shown.innerHTML, /emp-vloader/, 'showBusy overlay must use the shared video loader');

    // Nested call stays open until last hideBusy
    showBusy('مرحله دوم...');
    assert.equal(shown.txtEl.textContent, 'مرحله دوم...');
    hideBusy(btn);
    assert.equal(shown.hidden, false, 'Overlay must remain visible while nested work is active');
    hideBusy();
    assert.equal(shown.hidden, true, 'Overlay must hide immediately when all work ends');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('R1.1: floating widget setting defaults ON, hides when false, uses per-user storage key, and uses exact Persian label', () => {
  assert.equal(DEFAULT_CFG.enabled, true);
  assert.equal(resolveWidgetConfig({ enabled: false }).enabled, false);
  assert.equal(resolveWidgetConfig(null).enabled, true);

  assert.equal(getWidgetStorageKey('hc_dial_cfg', { id: 'u1' }), 'hc_dial_cfg:u1');
  assert.equal(getWidgetStorageKey('hc_dial_cfg', { email: 'Sara@Example.com' }), 'hc_dial_cfg:sara@example.com');
  assert.notEqual(
    getWidgetStorageKey('hc_dial_cfg', { id: 'userA' }),
    getWidgetStorageKey('hc_dial_cfg', { id: 'userB' })
  );
  assert.equal(getWidgetStorageKey('hc_dial_cfg', null), 'hc_dial_cfg');

  const src = fs.readFileSync('web/src/modules/floatingWidget.js', 'utf8');
  assert.match(src, /نمایش دکمه‌ی کناری/);
  assert.match(src, /btn\.hidden = !cfg\.enabled/);
});

test('R1.5: all 4 Playwright UI test files safely skip when playwright-core or Chromium is missing', () => {
  const files = [
    'tests/e2eButtonsAndForms.test.mjs',
    'tests/mobileMenu360.test.mjs',
    'tests/phase1VisualPolish.test.mjs',
    'tests/topbar360Stage3.test.mjs',
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /^import\s+\{\s*chromium\s*\}\s+from\s+['"]playwright-core['"]/m, `${f} must not use static import of playwright-core`);
    assert.match(src, /await import\(['"]playwright-core['"]\)/, `${f} must dynamically import playwright-core`);
    assert.match(src, /skip:/, `${f} must skip cleanly when playwright-core or browser is unavailable`);
  }
});

test('R1.6: packing entity card title enforces minimum readable width and wraps cleanly', () => {
  const css = fs.readFileSync('web/styles/components.css', 'utf8');
  assert.match(css, /\.u-card-head\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.u-card-head-main\s*\{[^}]*flex:\s*1 1 180px;/);
  assert.match(css, /\.u-card-title-wrap\s*\{[^}]*flex:\s*1 1 120px;/);
  assert.match(css, /\.u-card-title\s*\{[^}]*min-width:\s*min\(100%,\s*84px\);/);
  assert.match(css, /\.u-card-title\s*\{[^}]*word-break:\s*normal;/);
});
