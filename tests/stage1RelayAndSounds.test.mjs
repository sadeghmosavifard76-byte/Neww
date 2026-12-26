import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSupervisor,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_SUPERVISOR_MODEL,
  formatGeminiRelayError,
} from '../server/aiSupervisor.mjs';
import {
  OFFICIAL_SOUND_FILES,
  resolveEventSoundKey,
  resolveEventSoundUrl,
  startCallRingtone,
  stopCallRingtone,
  isCallRingtoneActive,
  playEventSound,
  setSoundEnabled,
  setSoundVolume,
  getSoundVolume,
} from '../web/src/ui/soundFx.js';
import { getSearchItemById, isSearchItemAllowed } from '../web/src/ui/searchIndex.js';
import { sessionStore } from '../web/src/core/security.js';
import { parseSettings } from '../web/src/modules/aiSupervisorPanel.js';

const EXPECTED_SOUNDS = [
  'call',
  'private_message',
  'group_message',
  'announcement',
  'warning',
  'reminder',
  'order_new',
  'order_approved',
  'payment',
  'support',
];

function mkSupervisor(extraEnv = {}, fetchImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-s1-'));
  const audits = [];
  let db = {
    rev: 1,
    publicPart: {
      orders: [
        { id: 'o1', code: '1', customerName: 'تست', status: 'shipped', phone: '09120000001', address: 'تهران', amountToman: 1000, seller: 'الف' },
      ],
    },
    privatePart: { customers: [] },
  };
  const sup = createSupervisor({
    dataDir: dir,
    readDb: () => db,
    writeDbAtomic: (n) => { db = n; },
    auditLog: { query: () => ({ items: audits }), append: (e) => audits.push(e) },
    env: extraEnv,
    fetchImpl,
  });
  return { sup, dir, audits };
}

test('Stage 1 Sounds: all 10 official MP3 files exist in web/assets/sounds and Android assets', () => {
  const androidWebRoot = path.resolve('app/src/main/assets/web');
  const androidSynced = fs.existsSync(androidWebRoot);
  for (const name of EXPECTED_SOUNDS) {
    const webFile = path.resolve('web/assets/sounds', `${name}.mp3`);
    assert.ok(fs.existsSync(webFile), `missing ${webFile}`);
    const webSize = fs.statSync(webFile).size;
    assert.ok(webSize > 1000, `empty ${webFile}`);
    if (androidSynced) {
      const androidFile = path.resolve(androidWebRoot, 'assets/sounds', `${name}.mp3`);
      assert.ok(fs.existsSync(androidFile), `missing synced Android sound ${androidFile}`);
      assert.equal(fs.statSync(androidFile).size, webSize, `out-of-sync Android sound ${androidFile}`);
    }
    assert.equal(OFFICIAL_SOUND_FILES[name], `./assets/sounds/${name}.mp3`);
  }
});

test('Stage 1 Sounds: event mappings cover all required Persian event types and aliases', () => {
  assert.equal(resolveEventSoundKey('call'), 'call');
  assert.equal(resolveEventSoundKey('incoming_call'), 'call');
  assert.equal(resolveEventSoundKey('private_message'), 'private_message');
  assert.equal(resolveEventSoundKey('dm'), 'private_message');
  assert.equal(resolveEventSoundKey('group_message'), 'group_message');
  assert.equal(resolveEventSoundKey('team_chat'), 'group_message');
  assert.equal(resolveEventSoundKey('announcement'), 'announcement');
  assert.equal(resolveEventSoundKey('broadcast'), 'announcement');
  assert.equal(resolveEventSoundKey('warning'), 'warning');
  assert.equal(resolveEventSoundKey('warn'), 'warning');
  assert.equal(resolveEventSoundKey('error'), 'warning');
  assert.equal(resolveEventSoundKey('supervisor_alert'), 'warning');
  assert.equal(resolveEventSoundKey('reminder'), 'reminder');
  assert.equal(resolveEventSoundKey('cheque_reminder'), 'reminder');
  assert.equal(resolveEventSoundKey('installment_reminder'), 'reminder');
  assert.equal(resolveEventSoundKey('followup'), 'reminder');
  assert.equal(resolveEventSoundKey('call_report'), 'reminder');
  assert.equal(resolveEventSoundKey('order_new'), 'order_new');
  assert.equal(resolveEventSoundKey('order_approved'), 'order_approved');
  assert.equal(resolveEventSoundKey('payment'), 'payment');
  assert.equal(resolveEventSoundKey('settlement'), 'payment');
  assert.equal(resolveEventSoundKey('support'), 'support');
  assert.equal(resolveEventSoundKey('support_request'), 'support');
  assert.equal(resolveEventSoundUrl('payment'), './assets/sounds/payment.mp3');
  assert.equal(resolveEventSoundUrl('unknown_event'), null);
});

test('Stage 1 Sounds: call ringtone replays on ended event (never loop=true) and stops cleanly', () => {
  const created = [];
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.loop = true; // intentionally true to verify soundFx resets to false
      this.volume = 1;
      this.currentTime = 0;
      this.plays = 0;
      this.pauses = 0;
      this.listeners = new Map();
      created.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      if (!this.listeners.has(type)) return;
      this.listeners.set(type, this.listeners.get(type).filter((x) => x !== fn));
    }
    emit(type) {
      for (const fn of [...(this.listeners.get(type) || [])]) fn();
    }
    play() {
      this.plays += 1;
      return Promise.resolve();
    }
    pause() {
      this.pauses += 1;
    }
  }

  setSoundEnabled(true);
  setSoundVolume(0.8);
  assert.equal(getSoundVolume(), 0.8);

  assert.equal(startCallRingtone({ AudioCtor: FakeAudio }), true);
  assert.equal(isCallRingtoneActive(), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].src, './assets/sounds/call.mp3');
  assert.equal(created[0].loop, false, 'call must NOT use loop=true');
  assert.equal(created[0].plays, 1);

  created[0].emit('ended');
  assert.equal(created[0].plays, 2, 'ended event should replay call sound');

  stopCallRingtone();
  assert.equal(isCallRingtoneActive(), false);
  assert.equal(created[0].pauses, 1);
  created[0].emit('ended');
  assert.equal(created[0].plays, 2, 'ended after stop must not replay');

  assert.equal(playEventSound('order_new', { AudioCtor: FakeAudio }), true);
  assert.equal(created[1].src, './assets/sounds/order_new.mp3');
  assert.equal(created[1].loop, false);
});

test('Stage 1 Relay: defaults to Gemini-relay URL, gemini-3.5-flash-lite, 3 allowed headers, full AI level, and audit logs data types only', async () => {
  let calledUrl = '';
  let calledHeaders = null;
  let calledBody = '';
  const { sup, audits } = mkSupervisor({ GEMINI_API_KEY: 'test-key-xyz' }, async (url, opt) => {
    calledUrl = url;
    calledHeaders = opt.headers;
    calledBody = opt.body;
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '{"summary":"همه‌چیز مرتب است"}' }] } }] }),
    };
  });

  const ov = await sup.handle('GET', '/overview', new URLSearchParams(), {}, 'owner');
  assert.equal(ov.body.settings.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL);
  assert.equal(ov.body.settings.geminiModel, 'gemini-3.5-flash-lite');
  assert.equal(ov.body.settings.geminiModel, DEFAULT_SUPERVISOR_MODEL);
  assert.equal(ov.body.settings.aiDataLevel, 'masked');

  const r = await sup.run('full');
  assert.equal(r.ok, true);
  assert.equal(calledUrl, `${DEFAULT_GEMINI_BASE_URL}/v1beta/models/gemini-3.5-flash-lite:generateContent`);
  assert.deepEqual(
    Object.keys(calledHeaders).map((k) => k.toLowerCase()).sort(),
    ['accept', 'content-type', 'x-goog-api-key']
  );
  assert.equal(calledHeaders['x-goog-api-key'], 'test-key-xyz');
  assert.ok(!calledBody.includes('test-key-xyz'));

  const llmAudit = audits.find((a) => a.event === 'ai_supervisor_llm_request');
  assert.ok(llmAudit, 'LLM request must be logged in auditLog');
  assert.deepEqual(llmAudit.detail.dataTypes, ['findings_summary', 'counts']);
  assert.equal(llmAudit.detail.aiDataLevel, 'masked');
  assert.ok(!JSON.stringify(llmAudit).includes('تست'));
  assert.ok(!JSON.stringify(llmAudit).includes('test-key-xyz'));
});

test('Stage 1 Relay: Persian error translation and relay URL / trustedManagers validation', async () => {
  assert.match(formatGeminiRelayError(401), /کلید/);
  assert.match(formatGeminiRelayError(404), /مدل|رله/);
  assert.match(formatGeminiRelayError(429), /سقف/);
  assert.match(formatGeminiRelayError(503), /در دسترس نیست/);
  assert.match(formatGeminiRelayError({ name: 'TimeoutError' }), /۶۰ ثانیه/);
  assert.match(formatGeminiRelayError(new Error('fetch failed')), /برقرار نشد/);

  const { sup } = mkSupervisor();
  const put = await sup.handle('PUT', '/settings', new URLSearchParams(), {
    geminiBaseUrl: 'javascript:alert(1)',
    geminiModel: 'gemini-3.5-flash-lite',
    aiDataLevel: 'masked',
    trustedManagers: [
      { name: 'علی', baleChatId: '123456' },
      { name: 'تکراری', baleChatId: '123456' },
      { name: 'بد', baleChatId: 'abc' },
    ],
  }, 'owner');
  assert.equal(put.status, 200);
  assert.equal(put.body.settings.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL, 'non-https relay URL must be rejected');
  assert.equal(put.body.settings.aiDataLevel, 'masked');
  assert.deepEqual(put.body.settings.trustedManagers, [{ name: 'علی', baleChatId: '123456' }]);

  const parsed = parseSettings({});
  assert.equal(parsed.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL);
  assert.equal(parsed.geminiModel, 'gemini-3.5-flash-lite');
  assert.equal(parsed.aiDataLevel, 'masked');
});

test('Stage 1 UI Separation: audit & supervisor are out of members page and owner-only in searchIndex', () => {
  const tools = fs.readFileSync(new URL('../web/src/modules/tools.js', import.meta.url), 'utf8');
  assert.ok(tools.includes("showGrp('audit')"));
  assert.ok(tools.includes("showGrp('supervisor')"));
  assert.ok(tools.includes("showGrp('server-monitor')"));
  assert.ok(tools.includes("showGrp('shop-bot')"));
  const adminIdx = tools.indexOf("${showGrp('admin') ?");
  const auditIdx = tools.indexOf("${showGrp('audit') &&");
  assert.ok(adminIdx > 0 && auditIdx > adminIdx);

  const panel = fs.readFileSync(new URL('../web/src/modules/aiSupervisorPanel.js', import.meta.url), 'utf8');
  assert.ok(panel.includes('getUpdates'), 'must warn about separate Bale bot token');
  assert.ok(panel.includes('aisup-s-relay'));
  assert.ok(panel.includes('aisup-s-model'));
  assert.ok(panel.includes('aisup-s-datalevel'));

  const ownerRole = { role: 'admin', isAdmin: true, permissions: ['*'] };
  sessionStore.set({ accessToken: 't1', user: { role: 'admin', email: 'owner@t.ir' }, expiresIn: 3600 });
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-audit'), ownerRole), true);
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-server-monitor'), ownerRole), true);
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-shop-bot'), ownerRole), true);

  sessionStore.set({ accessToken: 't2', user: { role: 'admin', sid: 's1', email: 'mgr@t.ir' }, expiresIn: 3600 });
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-audit'), ownerRole), false);
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-ai-supervisor'), ownerRole), false);
  assert.equal(isSearchItemAllowed(getSearchItemById('settings-server-monitor'), ownerRole), false);
  sessionStore.clear();
});
