import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');

test('Customer shortcut: profile/message controls are permission-gated and lazily loaded in the workflow dossier', () => {
  const js = read('web/src/modules/packingWorkflowModal.js');
  assert.match(js, /import\s*\{[^}]*\bcan\b[^}]*\}\s*from\s*['"]\.\.\/core\/security\.js['"]/s);
  assert.match(js, /canCustomerProfile\s*=\s*!isPacker\s*&&\s*!phoneMasked\s*&&\s*can\(role,\s*['"]customers\.view['"]\)/);
  assert.match(js, /canSms\s*=\s*!isPacker\s*&&\s*!phoneMasked\s*&&\s*\(can\(role,\s*['"]o\.sms['"]\)\s*\|\|\s*can\(role,\s*['"]orders\.message['"]\)\)/);
  assert.match(js, /data-wfd-profile/);
  assert.match(js, /data-wfd-message/);
  assert.match(js, /await\s+import\(['"]\.\/customerProfileModal\.js['"]\)/);
  assert.match(js, /await\s+import\(['"]\.\/orders\.js['"]\)/);
  assert.doesNotMatch(js, /import\s*\{?\s*openMessageCenterModal[^;]*from\s*['"]\.\/orders\.js['"]/);
  assert.match(js, /stopPropagation\(\)/);
  assert.match(js, /customers\.view/);
  assert.match(js, /orders\.message/);
});

test('Customer profile dialog has a dedicated Android Back history entry and only closes itself', () => {
  const js = read('web/src/modules/customerProfileModal.js');
  assert.match(js, /pushOverlayHistory\(['"]customer-profile['"]/);
  assert.match(js, /clearOverlayHistoryTag\(['"]customer-profile['"]\)/);
  assert.match(js, /addEventListener\(['"]popstate['"]/);
  assert.match(js, /activeProfileDialog\.close\(\)/);
});

test('Nested overlay history preserves the parent overlay when a child closes', () => {
  const js = read('web/src/ui/feedback.js');
  assert.match(js, /function pushOverlayHistory\(tag\s*=\s*['"]overlay['"],\s*\{\s*force\s*=\s*false\s*\}\s*=\s*\{\}\)/);
  assert.match(js, /__empOverlayStack/);
  assert.match(js, /function clearOverlayHistoryTag\(tag\)/);
  const dossier = read('web/src/modules/packingWorkflowModal.js');
  assert.match(dossier, /const onPopState\s*=\s*\(\)\s*=>\s*\{[\s\S]*history\?\.state\?\.__empOverlay[\s\S]*close\(/);
});

test('Customer shortcut styles use theme tokens and keep 44px touch targets on narrow screens', () => {
  const css = read('web/styles/components.css');
  assert.match(css, /\.wfd-cust-name-btn/);
  assert.match(css, /\.wfd-cust-msg-btn/);
  assert.match(css, /min-width:\s*44px/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /@media\s*\(max-width:\s*380px\)/);
});


test('Nested overlay history runtime: Back/close child restores the parent overlay tag', async () => {
  const originalWindow = globalThis.window;
  const entries = [{ state: { route: 'orders' } }];
  let index = 0;
  const history = {
    get state() { return entries[index]?.state ?? null; },
    pushState(state) { entries.splice(index + 1); entries.push({ state: structuredClone(state) }); index += 1; },
    replaceState(state) { entries[index] = { state: structuredClone(state) }; },
    back() { if (index > 0) index -= 1; },
  };
  globalThis.window = { history };
  try {
    const feedback = await import(`../web/src/ui/feedback.js?customer-shortcut-history=${Date.now()}`);
    feedback.pushOverlayHistory('workflow-dossier');
    assert.deepEqual(history.state.__empOverlayStack, ['workflow-dossier']);
    feedback.pushOverlayHistory('dialog', { force: true });
    assert.deepEqual(history.state.__empOverlayStack, ['workflow-dossier', 'dialog']);
    feedback.clearOverlayHistoryTag('dialog');
    assert.equal(history.state.__empOverlay, 'workflow-dossier');
    assert.deepEqual(history.state.__empOverlayStack, ['workflow-dossier']);
    feedback.pushOverlayHistory('customer-profile', { force: true });
    assert.deepEqual(history.state.__empOverlayStack, ['workflow-dossier', 'customer-profile']);
    // Simulate browser Back: browser restores the previous history entry.
    history.back();
    assert.equal(history.state.__empOverlay, 'workflow-dossier');
    assert.deepEqual(history.state.__empOverlayStack, ['workflow-dossier']);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
