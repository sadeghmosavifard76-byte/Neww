import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  SNOOZE_DURATION_MS,
  WIZARD_ITEMS,
  areSystemPermissionsReady,
  canUseAndroidSetupWizard,
  clearWizardSuppression,
  dismissWizardForever,
  getWizardStorageKey,
  isAllReady,
  maybeOpenAndroidSetupWizard,
  parsePermissionStatus,
  readAndroidPermissionStatus,
  shouldShowWizard,
  snoozeWizard,
} from '../web/src/ui/androidSetupWizard.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _dump: () => Object.fromEntries(map.entries()),
  };
}

test('WIZARD_ITEMS has exact 4 setup items in expected order', () => {
  assert.deepEqual(
    WIZARD_ITEMS.map((i) => i.key),
    ['notifications', 'overlay', 'battery', 'monitor']
  );
});

test('parsePermissionStatus handles JSON string, object, empty and invalid input safely', () => {
  assert.deepEqual(
    parsePermissionStatus('{"notifications":true,"overlay":false,"battery":1,"monitor":0}'),
    { notifications: true, overlay: false, battery: true, monitor: false }
  );
  assert.deepEqual(parsePermissionStatus('{}'), {
    notifications: false,
    overlay: false,
    battery: false,
    monitor: false,
  });
  assert.deepEqual(parsePermissionStatus('{invalid json'), {
    notifications: false,
    overlay: false,
    battery: false,
    monitor: false,
  });
  assert.deepEqual(parsePermissionStatus(null), {
    notifications: false,
    overlay: false,
    battery: false,
    monitor: false,
  });
});

test('readAndroidPermissionStatus prefers permissionStatus() and falls back to legacy getters', () => {
  const modern = {
    permissionStatus: () => '{"notifications":true,"overlay":true,"battery":false,"monitor":true}',
  };
  assert.deepEqual(readAndroidPermissionStatus(modern), {
    notifications: true,
    overlay: true,
    battery: false,
    monitor: true,
  });

  const legacy = {
    canDrawOverlays: () => true,
    isIgnoringBatteryOptimizations: () => false,
    isCallMonitorEnabled: () => true,
    isCallMonitorRunning: () => false,
  };
  assert.deepEqual(readAndroidPermissionStatus(legacy), {
    notifications: false,
    overlay: true,
    battery: false,
    monitor: true,
  });
});

test('isAllReady and areSystemPermissionsReady evaluate correctly', () => {
  assert.equal(
    isAllReady({ notifications: true, overlay: true, battery: true, monitor: true }),
    true
  );
  assert.equal(
    isAllReady({ notifications: true, overlay: true, battery: true, monitor: false }),
    false
  );
  assert.equal(
    areSystemPermissionsReady({ notifications: true, overlay: true, battery: true, monitor: false }),
    true
  );
  assert.equal(
    areSystemPermissionsReady({ notifications: true, overlay: false, battery: true, monitor: true }),
    false
  );
});

test('canUseAndroidSetupWizard enforces admin or staff with calls/customers permission', () => {
  assert.equal(
    canUseAndroidSetupWizard({ user: { role: 'admin' }, roleState: { role: 'admin', isAdmin: true } }),
    true
  );
  assert.equal(
    canUseAndroidSetupWizard({
      user: { role: 'staff' },
      roleState: { role: 'staff', sections: ['o', 'v2', 'w1'], permissions: ['crm.view'] },
    }),
    true
  );
  assert.equal(
    canUseAndroidSetupWizard({
      user: { role: 'staff' },
      roleState: { role: 'staff', sections: ['o', 'v2', 'w1'], permissions: ['customers.view'] },
    }),
    true
  );
  assert.equal(
    canUseAndroidSetupWizard({
      user: { role: 'staff' },
      roleState: { role: 'staff', sections: ['o', 'v2', 'w1'], permissions: ['calls.view'] },
    }),
    true
  );
  assert.equal(
    canUseAndroidSetupWizard({
      user: { role: 'staff' },
      roleState: { role: 'staff', sections: ['w', 'v2', 'w1'], permissions: ['packing.view'] },
    }),
    false
  );
  assert.equal(
    canUseAndroidSetupWizard({
      user: { role: 'viewer' },
      roleState: { role: 'viewer', sections: ['o', 'v2'], permissions: ['customers.view'] },
    }),
    false
  );
  assert.equal(canUseAndroidSetupWizard({ user: null, roleState: null }), false);
});

test('shouldShowWizard returns false without bridge, auth, access, or when all granted', () => {
  const incomplete = { notifications: true, overlay: false, battery: false, monitor: false };
  const complete = { notifications: true, overlay: true, battery: true, monitor: true };

  assert.equal(
    shouldShowWizard({ hasBridge: false, isAuthenticated: true, canAccess: true, status: incomplete }),
    false
  );
  assert.equal(
    shouldShowWizard({ hasBridge: true, isAuthenticated: false, canAccess: true, status: incomplete }),
    false
  );
  assert.equal(
    shouldShowWizard({ hasBridge: true, isAuthenticated: true, canAccess: false, status: incomplete }),
    false
  );
  assert.equal(
    shouldShowWizard({ hasBridge: true, isAuthenticated: true, canAccess: true, status: complete }),
    false
  );
  assert.equal(
    shouldShowWizard({ hasBridge: true, isAuthenticated: true, canAccess: true, status: incomplete }),
    true
  );
  // force=true bypasses complete status & suppression
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: complete,
      force: true,
    }),
    true
  );
});

test('snooze (7 days), dismiss forever, and clear are isolated per user uid', () => {
  const storage = makeMemoryStorage();
  const t0 = 1_700_000_000_000;
  const incomplete = { notifications: false, overlay: false, battery: false, monitor: false };

  assert.notEqual(getWizardStorageKey('user-a'), getWizardStorageKey('user-b'));

  snoozeWizard('user-a', storage, t0);
  // Active snooze hides for user-a
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: incomplete,
      uid: 'user-a',
      storage,
      nowMs: t0 + SNOOZE_DURATION_MS - 1000,
    }),
    false
  );
  // Other user is NOT snoozed
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: incomplete,
      uid: 'user-b',
      storage,
      nowMs: t0 + 1000,
    }),
    true
  );
  // After 7 days, user-a sees wizard again
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: incomplete,
      uid: 'user-a',
      storage,
      nowMs: t0 + SNOOZE_DURATION_MS + 1,
    }),
    true
  );

  // Permanent dismiss
  dismissWizardForever('user-a', storage);
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: incomplete,
      uid: 'user-a',
      storage,
      nowMs: t0 + SNOOZE_DURATION_MS * 100,
    }),
    false
  );

  // Clear restores visibility
  clearWizardSuppression('user-a', storage);
  assert.equal(
    shouldShowWizard({
      hasBridge: true,
      isAuthenticated: true,
      canAccess: true,
      status: incomplete,
      uid: 'user-a',
      storage,
      nowMs: t0 + SNOOZE_DURATION_MS * 100,
    }),
    true
  );
});

test('maybeOpenAndroidSetupWizard does nothing when window.EmperorAndroid is absent', () => {
  assert.equal(maybeOpenAndroidSetupWizard({ store: { getRoleState: () => ({ role: 'admin', isAdmin: true }) } }), false);
});

test('androidSetupWizard.js and tools.js have zero inline styles or <style> tags (CSP)', () => {
  const wizardSrc = fs.readFileSync(path.resolve('web/src/ui/androidSetupWizard.js'), 'utf8');
  const toolsSrc = fs.readFileSync(path.resolve('web/src/modules/tools.js'), 'utf8');
  assert.equal(/style\s*=/.test(wizardSrc), false, 'wizard must not contain inline style=');
  assert.equal(/<style\b/i.test(wizardSrc), false, 'wizard must not contain <style>');
  assert.equal(/style\s*=/.test(toolsSrc), false, 'tools.js must not contain inline style=');
  assert.equal(/<style\b/i.test(toolsSrc), false, 'tools.js must not contain <style>');
});

test('EmperorWebView.kt gates all new JS bridge methods with isTrusted()', () => {
  const kt = fs.readFileSync(path.resolve('app/src/main/java/com/example/ui/EmperorWebView.kt'), 'utf8');
  for (const method of ['permissionStatus()', 'requestNotificationPermission()', 'requestOverlayPermission()', 'requestBatteryExemption()']) {
    const idx = kt.indexOf(`fun ${method}`);
    assert.ok(idx !== -1, `missing ${method}`);
    const bodyHead = kt.slice(idx, idx + 220);
    assert.ok(bodyHead.includes('if (!isTrusted())'), `${method} must check isTrusted()`);
  }
  assert.equal(/\bLog\.[dvieaw]\s*\(/.test(kt), false, 'EmperorWebView.kt must not log sensitive values');
});

test('syncAndroidAccountSession passes account metadata & crmAllowed and falls back safely', async () => {
  const mod = await import('../web/src/ui/androidSetupWizard.js');
  const { sessionStore } = await import('../web/src/core/security.js');

  const calls = [];
  const bridge = {
    syncAccountSession: (...args) => { calls.push(['sync', ...args]); return true; },
    stopCallMonitor: () => calls.push(['stop']),
  };

  sessionStore.clear('test');
  assert.equal(mod.syncAndroidAccountSession({ store: { getState: () => ({ settings: { domesticBaseUrl: 'https://shop.example.com' } }), getRoleState: () => ({ role: 'admin', isAdmin: true }) } }, { bridgeOverride: bridge }), false);
  assert.deepEqual(calls, [['stop']]);

  calls.length = 0;
  sessionStore.set({
    accessToken: 'tok-test-123',
    user: { email: 'Fereshte@Example.com', name: 'خانم فرشته کلاه کج', role: 'staff' },
  });
  const ok = mod.syncAndroidAccountSession(
    {
      store: {
        getState: () => ({ settings: { domesticBaseUrl: 'https://shop.example.com/api/v1' } }),
        getRoleState: () => ({ role: 'staff', sections: ['o'], permissions: ['crm.view'] }),
      },
    },
    { bridgeOverride: bridge }
  );
  assert.equal(ok, true);
  assert.deepEqual(calls, [['sync', 'https://shop.example.com', 'tok-test-123', 'fereshte@example.com', 'خانم فرشته کلاه کج', true]]);

  // Without CRM access: crmAllowed must be false
  calls.length = 0;
  mod.syncAndroidAccountSession(
    {
      store: {
        getState: () => ({ settings: { domesticBaseUrl: 'https://shop.example.com' } }),
        getRoleState: () => ({ role: 'staff', sections: ['w'], permissions: ['packing.view'] }),
      },
    },
    { bridgeOverride: bridge }
  );
  assert.deepEqual(calls, [['sync', 'https://shop.example.com', 'tok-test-123', 'fereshte@example.com', 'خانم فرشته کلاه کج', false]]);
  sessionStore.clear('test');
});
