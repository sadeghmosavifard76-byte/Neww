import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  normalizeChatAccountName,
  isOwnChatMessage,
  resolveChatKind,
  mergeBannerPayload,
  sortChannelsUnreadFirst,
  setChannelMute,
  isChannelMuted,
} from '../web/src/ui/chatAlerts.js';

function installMemoryLocalStorage() {
  const data = new Map();
  globalThis.localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    clear: () => data.clear(),
  };
}

test('normalizeChatAccountName and isOwnChatMessage fold Arabic chars, ZWNJ, and extra spaces', () => {
  assert.equal(normalizeChatAccountName('  خانم\u200Cفرشته  كلاه\u064A کج '), 'خانمفرشته کلاهی کج');
  assert.equal(
    isOwnChatMessage({ sender: 'خانم فرشته كلاه کج' }, { myName: 'خانم فرشته کلاه کج', myEmail: 'f@x.ir' }),
    true
  );
  assert.equal(
    isOwnChatMessage({ sender: 'مدیر کل' }, { myName: 'خانم فرشته کلاه کج', myEmail: 'f@x.ir' }),
    false
  );
  assert.equal(
    isOwnChatMessage({ sender: 'Fereshte', senderEmail: 'F@X.IR' }, { myName: 'فرشته', myEmail: 'f@x.ir' }),
    true
  );
});

test('resolveChatKind distinguishes DM gold, group burgundy, and announcements red', () => {
  assert.equal(resolveChatKind({ isDm: true, channelId: 'ch_general' }), 'dm');
  assert.equal(resolveChatKind({ isDm: false, channelId: 'ch_announce' }), 'announce');
  assert.equal(resolveChatKind({ isDm: false, channelId: 'ch_announcements' }), 'announce');
  assert.equal(resolveChatKind({ isDm: false, channelId: 'ch_orders' }), 'group');
});

test('mergeBannerPayload collapses consecutive messages from same scope into one grouped banner', () => {
  const base = { key: 'ch:ch_general', kind: 'group', sender: 'فرشته', groupLabel: 'گفتگوی عمومی', preview: 'سلام' };
  const first = mergeBannerPayload(null, base);
  assert.equal(first.count, 1);
  assert.equal(first.titleText, 'فرشته');

  const second = mergeBannerPayload(first, { ...base, preview: 'سفارش آماده شد' });
  assert.equal(second.count, 2);
  assert.equal(second.titleText, '۲ پیام جدید از فرشته');

  const third = mergeBannerPayload(second, { ...base, preview: 'ارسال کنید' });
  assert.equal(third.count, 3);
  assert.equal(third.titleText, '۳ پیام جدید از فرشته');

  const other = mergeBannerPayload(third, { key: 'dm:علی', kind: 'dm', sender: 'علی', groupLabel: 'پیام خصوصی', preview: 'فوری' });
  assert.equal(other.count, 1);
  assert.equal(other.titleText, 'علی');
});

test('sortChannelsUnreadFirst pins unread channels to the top without scrambling relative order', () => {
  const channels = [
    { id: 'ch_general', name: 'عمومی' },
    { id: 'ch_orders', name: 'سفارش‌ها' },
    { id: 'ch_support', name: 'پشتیبانی' },
    { id: 'ch_announce', name: 'اعلان‌ها' },
  ];
  const sorted = sortChannelsUnreadFirst(channels, { 'ch:ch_support': 2, 'ch:ch_announce': 1 });
  assert.deepEqual(
    sorted.map((c) => c.id),
    ['ch_support', 'ch_announce', 'ch_general', 'ch_orders']
  );
});

test('per-group mute supports 1h/today/forever/off while DMs are never muted', () => {
  installMemoryLocalStorage();
  const now = new Date('2026-12-20T10:00:00Z').getTime();

  setChannelMute('ch_orders', '1h', now);
  assert.equal(isChannelMuted('ch_orders', false, now + 30 * 60_000), true);
  assert.equal(isChannelMuted('ch_orders', false, now + 2 * 60 * 60_000), false);
  // DM can NEVER be muted
  assert.equal(isChannelMuted('ch_orders', true, now + 1000), false);

  setChannelMute('ch_general', 'forever', now);
  assert.equal(isChannelMuted('ch_general', false, now + 365 * 86_400_000), true);

  setChannelMute('ch_general', 'off', now);
  assert.equal(isChannelMuted('ch_general', false, now + 1000), false);
});

test('chatAlerts.js and teamChat.js have zero inline styles or <style> tags (CSP)', () => {
  for (const p of ['web/src/ui/chatAlerts.js', 'web/src/modules/teamChat.js', 'web/src/modules/chatHub.js']) {
    const src = fs.readFileSync(p, 'utf8');
    assert.equal(/style\s*=/.test(src), false, `${p} must not contain inline style=`);
    assert.equal(/<style\b/i.test(src), false, `${p} must not contain <style>`);
  }
});
