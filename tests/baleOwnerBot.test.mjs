import test from 'node:test';
import assert from 'node:assert/strict';
import { createBaleOwnerBot } from '../server/baleOwnerBot.mjs';

const sup = {
  getBaleConfig: () => cfgNow,
  handle: async (m, sub) => {
    if (sub === '/overview') return { body: { counts: { bad: 1, warn: 2, info: 3 }, unread: 4, running: false } };
    if (sub === '/findings') return { body: { findings: [{ severity: 'bad', title: 'مورد', count: 2 }] } };
    if (sub === '/run') return { body: { ok: true, counts: { open: 3, bad: 1 } } };
    return { body: { run: null } };
  },
};
let cfgNow = { baleToken: 't', baleChatIds: '111', baleListen: true };
const mk = (env) => {
  cfgNow = { baleToken: env.SUPERVISOR_BALE_TOKEN, baleChatIds: env.SUPERVISOR_BALE_CHAT_IDS, baleListen: env.SUPERVISOR_BALE_LISTEN === '1' };
  const sent = [];
  const bot = createBaleOwnerBot({ supervisor: sup, env, fetchImpl: async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; } });
  return { bot, sent };
};
const env = { SUPERVISOR_BALE_TOKEN: 't', SUPERVISOR_BALE_CHAT_IDS: '111', SUPERVISOR_BALE_LISTEN: '1' };

test('owner bot: only allowed chat gets answers', async () => {
  const { bot, sent } = mk(env);
  await bot.handleUpdate({ update_id: 1, message: { chat: { id: 999 }, text: '/status' } });
  assert.equal(sent.length, 0);
  await bot.handleUpdate({ update_id: 2, message: { chat: { id: 111 }, text: '/status' } });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /1 فوری/);
});

test('owner bot: only read/scan commands, unknown text gets help; off without LISTEN flag', async () => {
  const { bot, sent } = mk(env);
  await bot.handleUpdate({ update_id: 3, message: { chat: { id: 111 }, text: '/apply abc' } });
  assert.match(sent[0].text, /دستورها/);
  assert.equal(mk({ ...env, SUPERVISOR_BALE_LISTEN: '' }).bot.enabled, false);
});
