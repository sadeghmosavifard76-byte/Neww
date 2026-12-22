import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BNAV_MAX,
  BNAV_PREF_KEY,
  bnavKey,
  loadBnavPref,
  getAllowedBottomNavSlots,
  getVisibleBottomNavSlots,
  buildBottomNavHtml,
} from '../web/src/core/navMap.js';
import { CHAT_HUB_MENU_TABS } from '../web/src/modules/chatHub.js';
import { countUnreadFromState, markScopeRead } from '../web/src/ui/chatAlerts.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
  };
}

function makeCanFn(allowedPerms) {
  const set = new Set(allowedPerms);
  return (_role, perm) => set.has(perm);
}

test('Stage 8: bottom nav enforces per-user storage, 6-item max, deduplication, and permissions', () => {
  const prevWin = globalThis.window;
  const prevLS = globalThis.localStorage;
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;
  globalThis.window = { localStorage: ls };

  try {
    assert.equal(BNAV_MAX, 6);
    assert.notEqual(bnavKey('user-a'), bnavKey('user-b'));
    assert.equal(bnavKey(''), BNAV_PREF_KEY);

    const adminCan = makeCanFn([
      'today.view', 'orders.view', 'crm.view', 'chat.use',
      'accounting.view', 'analytics.view', 'packing.view', 'parcels.view', 'customers.view',
    ]);
    const packerCan = makeCanFn(['today.view', 'packing.view']);

    // Default stays 4 items + more (= 5 cols)
    const defSlots = getVisibleBottomNavSlots({ role: 'admin' }, adminCan, 360, 'user-a');
    assert.equal(defSlots.length, 4);
    const defBuilt = buildBottomNavHtml({ role: 'admin' }, adminCan, 360, 'today', 'user-a');
    assert.equal(defBuilt.cols, 5);

    // Save 8 items with duplicates for user-a -> capped at 6 unique
    ls.setItem(
      bnavKey('user-a'),
      JSON.stringify(['today', 'orders', 'orders', 'packing', 'parcels', 'accounting', 'analytics', 'team'])
    );
    const aSlots = getVisibleBottomNavSlots({ role: 'admin' }, adminCan, 360, 'user-a');
    assert.equal(aSlots.length, 6);
    assert.deepEqual(aSlots.map((s) => s.id), ['today', 'orders', 'packing', 'parcels', 'accounting', 'analytics']);

    // user-b must NOT see user-a's customization
    assert.equal(loadBnavPref('user-b'), null);
    const bSlots = getVisibleBottomNavSlots({ role: 'admin' }, adminCan, 360, 'user-b');
    assert.equal(bSlots.length, 4);

    // Re-check permissions on render: forbidden saved items are dropped
    ls.setItem(bnavKey('packer-1'), JSON.stringify(['accounting', 'analytics', 'packing', 'crm']));
    const pSlots = getVisibleBottomNavSlots({ role: 'packer' }, packerCan, 360, 'packer-1');
    assert.deepEqual(pSlots.map((s) => s.id), ['packing']);

    // If ALL saved items become forbidden, fall back to allowed slots (never empty bar!)
    ls.setItem(bnavKey('packer-2'), JSON.stringify(['accounting', 'analytics']));
    const p2Slots = getVisibleBottomNavSlots({ role: 'packer' }, packerCan, 360, 'packer-2');
    assert.ok(p2Slots.length > 0, 'Low-permission user must never get an empty bottom bar');
    assert.deepEqual(p2Slots.map((s) => s.id), getAllowedBottomNavSlots({ role: 'packer' }, packerCan).map((s) => s.id));

    const p2Built = buildBottomNavHtml({ role: 'packer' }, packerCan, 360, 'today', 'packer-2');
    assert.equal(p2Built.cols, 3);
  } finally {
    globalThis.window = prevWin;
    globalThis.localStorage = prevLS;
  }
});

test('Stage 8: Chats screen top menu exposes Team chat, Groups, Tasks, and Customer support', () => {
  const ids = CHAT_HUB_MENU_TABS.map((t) => t.id);
  assert.deepEqual(ids, ['dms', 'channels', 'tasks', 'support']);
  const hubSrc = fs.readFileSync(path.resolve('web/src/modules/chatHub.js'), 'utf8');
  assert.ok(hubSrc.includes('hideTopTabs: true'), 'chatHub must hide duplicate inner teamChat tabs');
  assert.ok(hubSrc.includes('chathub-tabs is-quad'), 'chatHub must render 4-tab bar');
  assert.ok(hubSrc.includes('پشتیبانی مشتری'), 'Customer support tab must be reachable');

  const cssLayout = fs.readFileSync(path.resolve('web/styles/layout.css'), 'utf8');
  assert.ok(cssLayout.includes('.bottom-nav[data-bnav-cols="2"]'));
  assert.ok(cssLayout.includes('.bottom-nav[data-bnav-cols="3"]'));
  assert.ok(cssLayout.includes('.bottom-nav[data-bnav-cols="6"]'));
  assert.ok(cssLayout.includes('.bottom-nav[data-bnav-cols="7"]'));
});

test('Stage 8: unread badge counts from state and clears after markScopeRead', () => {
  const prevLS = globalThis.localStorage;
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;
  try {
    const state = {
      settings: { operatorName: 'سارا' },
      teamChat: {
        messages: [
          { id: 'm1', channelId: 'ch_general', sender: 'رضا', createdAt: 1000 },
          { id: 'm2', channelId: 'ch_general', sender: 'سارا', createdAt: 1500 },
        ],
        dms: [
          { id: 'd1', peer: 'سارا', sender: 'علی', createdAt: 2000 },
          { id: 'd2', peer: 'رضا', sender: 'علی', createdAt: 2500 },
        ],
      },
    };
    assert.equal(countUnreadFromState(state), 2);
    markScopeRead('ch:ch_general', 1200);
    assert.equal(countUnreadFromState(state), 1);
    markScopeRead('dm:علی', 2100);
    assert.equal(countUnreadFromState(state), 0);
  } finally {
    globalThis.localStorage = prevLS;
  }
});
