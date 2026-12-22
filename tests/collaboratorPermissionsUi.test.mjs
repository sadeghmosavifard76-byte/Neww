import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');

test('Stage 1: accounting pill uses permission check and HTTP 403 shows Persian message', () => {
  const analyticsHub = read('web/src/modules/analyticsHub.js');
  assert.match(analyticsHub, /hasPermission\(role,\s*'accounting\.view'\)/);
  assert.equal(analyticsHub.includes("role.role || '').toLowerCase() === 'accountant' ? '<button"), false);

  const backend = read('web/src/services/backendAdapter.js');
  assert.match(backend, /res\.status === 403[\s\S]*دسترسی این کار برای حساب شما فعال نیست\./);

  const srvPanel = read('web/src/modules/serverUsersPanel.js');
  assert.match(srvPanel, /res\.status === 403[\s\S]*دسترسی این کار برای حساب شما فعال نیست\./);

  const more = read('web/src/ui/mobileMoreSheet.js');
  assert.match(more, /key:\s*'telefonchy'[\s\S]*hasPermission\(role,\s*'admin\.roles'\)/);
  assert.match(more, /const isAdmin = hasPermission\(role,\s*'admin\.roles'\);/);
});

test('Stage 2 & 3: tools.js & serverUsersPanel.js have bulk all/none, active count, confirmation, and name validation', () => {
  const tools = read('web/src/modules/tools.js');
  assert.ok(tools.includes('data-sec-all='), 'bulk all button missing');
  assert.ok(tools.includes('data-sec-none='), 'bulk none button missing');
  assert.ok(tools.includes('دسترسی فعال'), 'active permissions count missing');
  assert.ok(tools.includes('تأیید و ذخیره'), 'save confirmation step missing');
  assert.ok(tools.includes('validateMemberName'), 'name validator missing in tools.js');
  assert.ok(tools.includes('/[\\p{L}]/u.test(trimmed)'), 'letter requirement missing in tools.js');

  const srvPanel = read('web/src/modules/serverUsersPanel.js');
  assert.ok(/\[\\p\{L\}\]\/u\.test\((name|rawName)\)/.test(srvPanel), 'letter requirement missing in serverUsersPanel.js');
});

test('Stage 4: teamChat uses authenticated sender name, role chips, and minimal layout without identity bar', () => {
  const chat = read('web/src/modules/teamChat.js');
  assert.ok(
    chat.includes('resolveUserDisplayName(state, sessionStore.getUser())') || chat.includes('sessionStore.getUser()?.name'),
    'sender must prefer authenticated user name'
  );
  assert.ok(!chat.includes('شما با نام'), 'cluttered identity bar removed per minimal chat redesign');
  assert.ok(chat.includes('tc-role-chip'), 'role chip missing');
  const css = read('web/styles/components.css');
  assert.match(css, /\.fs-bubble\.is-self\s*\{[^}]*align-self:\s*flex-start/);
  assert.match(css, /\.fs-bubble\.is-peer\s*\{[^}]*align-self:\s*flex-end/);
});

test('Stage 5: personal vs team scope badges, non-admin read-only tools & auto-sync row', () => {
  const tools = read('web/src/modules/tools.js');
  assert.ok(tools.includes('فقط برای حساب شما'));
  assert.ok(tools.includes('برای همه‌ی تیم'));
  assert.ok(tools.includes('id="role-readonly-in"'), 'non-admin read-only role input missing');

  const appearance = read('web/src/ui/appearanceModal.js');
  assert.ok(appearance.includes('فقط برای حساب شما'));

  const conn = read('web/src/ui/connStatus.js');
  assert.ok(conn.includes('همیشه روشن'));
});

test('Stage 6: packing 4 workflow tabs, qty & note, and *** masking hidden across views', () => {
  const packing = read('web/src/modules/packing.js');
  assert.ok(packing.includes('منتظر بررسی'));
  assert.ok(packing.includes('آماده بسته‌بندی'));
  assert.ok(packing.includes('منتظر پاسخ'));
  assert.ok(packing.includes('ارسال‌شده‌ها'));
  assert.ok(packing.includes('بسته شد'));
  assert.ok(packing.includes('تعداد:'));
  assert.ok(packing.includes("isMaskedField"));

  const orders = read('web/src/modules/orders.js');
  assert.ok(orders.includes("rawPhone !== '***'"));

  const detail = read('web/src/modules/ordersDetailModal.js');
  assert.ok(detail.includes("rawPhone === '***'"));
  assert.ok(detail.includes("=== '***'"));

  const parcels = read('web/src/modules/parcels.js');
  assert.ok(parcels.includes("String(r.phone || '').trim() === '***'"));
});

test('Stage 7: per-account theme keys stay isolated between admin and collaborator', async () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  globalThis.window = { localStorage: globalThis.localStorage, dispatchEvent: () => {} };
  globalThis.document = {
    documentElement: {
      dataset: {},
      style: { setProperty: () => {}, removeProperty: () => {} },
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    querySelector: () => null,
  };

  const { sessionStore } = await import('../web/src/core/security.js');
  const { saveThemePrefs, readSavedThemePrefs } = await import('../web/src/core/themeEngine.js');

  sessionStore.set({ accessToken: 'tok-admin', user: { uid: 'u_admin', name: 'مدیر', role: 'admin' } });
  saveThemePrefs({ preset: 'burgundy', motionMode: 'full' });

  sessionStore.set({ accessToken: 'tok-staff', user: { uid: 'u_staff', name: 'علی', role: 'staff' } });
  saveThemePrefs({ preset: 'navy', motionMode: 'off' });
  assert.equal(readSavedThemePrefs().preset, 'navy');
  assert.equal(readSavedThemePrefs().motionMode, 'off');

  sessionStore.set({ accessToken: 'tok-admin', user: { uid: 'u_admin', name: 'مدیر', role: 'admin' } });
  assert.equal(readSavedThemePrefs().preset, 'burgundy');
  assert.equal(readSavedThemePrefs().motionMode, 'full');
});
