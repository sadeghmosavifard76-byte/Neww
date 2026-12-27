import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('user-menu-popover and backdrop live outside sticky topbar in index.html', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const headerStart = html.indexOf('<header class="topbar"');
  const headerEnd = html.indexOf('</header>', headerStart);
  assert.ok(headerStart !== -1 && headerEnd !== -1);
  const headerHtml = html.slice(headerStart, headerEnd);
  assert.equal(headerHtml.includes('id="user-menu-popover"'), false, 'popover must be outside topbar stacking context');
  assert.ok(headerHtml.includes('aria-controls="user-menu-popover"'));
  assert.ok(html.includes('id="user-menu-backdrop"'));
  assert.ok(html.includes('id="user-menu-popover"'));
  assert.equal(/<style\b/i.test(html), false);
});

test('layout.css renders user menu as fixed high-z-index bottom sheet with scroll lock, pinned header, full email, and internal list scroll', () => {
  const css = fs.readFileSync(path.resolve('web/styles/layout.css'), 'utf8');
  assert.ok(css.includes('body.user-menu-open'));
  assert.ok(css.includes('overflow: hidden;'));
  assert.ok(css.includes('touch-action: none;'));

  const popIdx = css.indexOf('.user-menu-popover {');
  assert.ok(popIdx !== -1);
  const popBlock = css.slice(popIdx, popIdx + 650);
  assert.ok(popBlock.includes('position: fixed'));
  assert.ok(popBlock.includes('max-height: calc(100dvh - 140px)'));
  assert.ok(popBlock.includes('display: flex'));
  assert.ok(popBlock.includes('flex-direction: column'));
  assert.ok(popBlock.includes('z-index: 2000'));

  const listIdx = css.indexOf('.um-list {');
  assert.ok(listIdx !== -1);
  const listBlock = css.slice(listIdx, listIdx + 300);
  assert.ok(listBlock.includes('overflow-y: auto'));
  assert.ok(listBlock.includes('overscroll-behavior: contain'));

  const emailIdx = css.indexOf('.um-email {');
  assert.ok(emailIdx !== -1);
  const emailBlock = css.slice(emailIdx, emailIdx + 300);
  assert.ok(emailBlock.includes('white-space: normal'));
  assert.ok(emailBlock.includes('overflow-wrap: anywhere'));
  assert.equal(emailBlock.includes('text-overflow: ellipsis'), false, 'email must never be truncated');

  const headIdx = css.indexOf('.um-head {');
  assert.ok(headIdx !== -1);
  const headBlock = css.slice(headIdx, headIdx + 240);
  assert.ok(headBlock.includes('flex: 0 0 auto'), 'header with name/role/email must stay pinned at top');

  const bgIdx = css.indexOf('.user-menu-backdrop {');
  assert.ok(bgIdx !== -1);
  const bgBlock = css.slice(bgIdx, bgIdx + 260);
  assert.ok(bgBlock.includes('position: fixed'));
  assert.ok(bgBlock.includes('z-index: 1990'));

  const mobIdx = css.indexOf('@media (max-width: 768px)', popIdx);
  assert.ok(mobIdx !== -1);
  const mobBlock = css.slice(mobIdx, mobIdx + 450);
  assert.ok(mobBlock.includes('bottom: 0'));
  assert.ok(mobBlock.includes('max-height: calc(100dvh - 140px)'));
  assert.ok(mobBlock.includes('border-radius: 24px 24px 0 0'));

  const compCss = fs.readFileSync(path.resolve('web/styles/components.css'), 'utf8');
  const unfoldIdx = compCss.indexOf('empMenuUnfold 0.18s');
  const nextUnfold = compCss.indexOf('.user-menu-popover:not([hidden])', unfoldIdx);
  assert.ok(nextUnfold !== -1);
  assert.ok(compCss.slice(nextUnfold - 60, nextUnfold).includes('min-width: 769px'));
});

test('app.js syncs backdrop visibility, locks body scroll, and allows clicks inside #user-menu-popover', () => {
  const appJs = fs.readFileSync(path.resolve('web/src/app.js'), 'utf8');
  assert.ok(appJs.includes("getElementById('user-menu-backdrop')") || appJs.includes("$('user-menu-backdrop')"));
  assert.ok(appJs.includes("classList.toggle('user-menu-open'"));
  assert.ok(appJs.includes('setUmLock(true)'));
  assert.ok(appJs.includes('setUmLock(false)'));
  assert.ok(appJs.includes("closest('.user-menu-wrap,#user-menu-popover')"));
  assert.equal(/style\s*=/.test(appJs), false);
});

test('mobileMoreSheet.js preserves all account menu items, adds close button, and has zero inline styles', () => {
  const src = fs.readFileSync(path.resolve('web/src/ui/mobileMoreSheet.js'), 'utf8');
  for (const id of ['um-data-backup', 'um-account', 'um-audit', 'um-change-pass', 'um-appearance', 'um-widget', 'um-android-server', 'um-logout', 'um-close-btn']) {
    assert.ok(src.includes(`id="${id}"`), `missing menu item ${id}`);
  }
  assert.equal(/style\s*=/.test(src), false);
  assert.equal(/<style\b/i.test(src), false);
});
