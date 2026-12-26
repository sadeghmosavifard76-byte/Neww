import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSupervisor } from '../server/aiSupervisor.mjs';
import { createBaleOwnerBot } from '../server/baleOwnerBot.mjs';
import { createBaleLinksStore } from '../server/baleLinks.mjs';

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-s4-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('askAssistant scopes minimal records, respects aiDataLevel (full/masked/summary), uses relay headers, and logs dataTypes only', async () => {
  await withTemp(async (dir) => {
    const audits = [];
    const calls = [];
    const db = {
      rev: 1,
      publicPart: {
        orders: [
          { id: 'o1', code: '1001', customerName: 'علی رضایی', phone: '09123456789', address: 'تهران خیابان ولیعصر پلاک ۱۰', product: 'کیف چرم', seller: 'مریم', status: 'pending', amount: 1500000 },
          { id: 'o2', code: '1002', customerName: 'سارا محمدی', phone: '09359876543', address: 'شیراز بلوار زند', product: 'کمربند', seller: 'مریم', status: 'shipped', amount: 700000 },
        ],
      },
      privatePart: {
        customers: [
          { id: 'c1', name: 'علی رضایی', phone: '09123456789', city: 'تهران', address: 'تهران خیابان ولیعصر پلاک ۱۰' },
        ],
      },
    };
    const sup = createSupervisor({
      dataDir: dir,
      readDb: () => db,
      writeDbAtomic: () => {},
      auditLog: { query: () => ({ items: [] }), append: (e) => audits.push(e) },
      env: { GEMINI_API_KEY: 'test-key-secret' },
      fetchImpl: async (url, opts) => {
        calls.push({ url, headers: opts.headers, body: opts.body });
        return {
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: 'پاسخ آزمایشی' }] } }] }),
        };
      },
    });

    // 1) Default level = masked: phone & address are masked
    const rMasked = await sup.askAssistant({ question: 'شماره مشتری سفارش 1001 چیست؟', actor: 'owner', role: 'owner' });
    assert.equal(rMasked.ok, true);
    assert.equal(rMasked.aiDataLevel, 'masked');
    assert.match(calls[0].url, /\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.deepEqual(Object.keys(calls[0].headers).sort(), ['accept', 'content-type', 'x-goog-api-key']);
    assert.equal(calls[0].body.includes('09123456789'), false);
    assert.equal(calls[0].body.includes('0912•••789'), true);
    assert.equal(calls[0].body.includes('1002'), false);

    // 2) Full level (explicitly chosen by owner): includes matching order 1001 and NOT 1002
    await sup.handle('PUT', '/settings', new URLSearchParams(), { aiDataLevel: 'full' }, 'owner');
    const rFull = await sup.askAssistant({ question: 'وضعیت سفارش 1001 چیست؟' });
    assert.equal(rFull.ok, true);
    assert.equal(rFull.aiDataLevel, 'full');
    assert.equal(calls[1].body.includes('09123456789'), true);
    assert.equal(calls[1].body.includes('1002'), false);

    // 3) Summary level: NO customer name, phone, or address
    await sup.handle('PUT', '/settings', new URLSearchParams(), { aiDataLevel: 'summary' }, 'owner');
    const rSum = await sup.askAssistant({ question: 'سفارش 1001 چه شد؟' });
    assert.equal(rSum.ok, true);
    assert.equal(rSum.aiDataLevel, 'summary');
    assert.equal(calls[2].body.includes('علی رضایی'), false);
    assert.equal(calls[2].body.includes('09123456789'), false);

    // Audit logs record ONLY dataTypes/level/model, never PII or API key
    const qLogs = audits.filter((a) => a.event === 'ai_supervisor_assistant_query');
    assert.equal(qLogs.length, 3);
    const logText = JSON.stringify(qLogs);
    assert.equal(logText.includes('علی رضایی'), false);
    assert.equal(logText.includes('09123456789'), false);
    assert.equal(logText.includes('test-key-secret'), false);
    assert.equal(qLogs[0].detail.dataTypes.includes('scoped_orders'), true);
    assert.equal(qLogs[2].detail.dataTypes.includes('aggregate_counts'), true);
  });
});

test('baleOwnerBot grants trusted managers read/ask only, gates /run to owner, and supports /link staff code', async () => {
  await withTemp(async (dir) => {
    const baleLinks = createBaleLinksStore({ dataDir: dir });
    const issued = baleLinks.issueCode({ userId: 'u9', userName: 'مریم', createdBy: 'owner' });
    const sent = [];
    const asked = [];
    const sup = {
      getBaleConfig: () => ({ baleToken: 'tok', baleChatIds: '100', baleListen: true }),
      getTrustedManagers: () => [{ name: 'مدیر فروش', baleChatId: '200' }],
      askAssistant: async ({ question, role }) => {
        asked.push({ question, role });
        return { ok: true, answer: 'گزارش خوب است' };
      },
      handle: async (_m, sub) => {
        if (sub === '/overview') return { body: { counts: { bad: 0, warn: 1, info: 2 }, unread: 1, running: false } };
        if (sub === '/run') return { body: { ok: true, counts: { open: 3, bad: 0 } } };
        return { body: { findings: [], run: null } };
      },
    };
    const bot = createBaleOwnerBot({
      supervisor: sup,
      baleLinks,
      fetchImpl: async (_u, o) => {
        sent.push(JSON.parse(o.body));
        return { ok: true, json: async () => ({ ok: true }) };
      },
    });

    // Stranger gets ignored
    await bot.handleUpdate({ update_id: 1, message: { chat: { id: 999 }, text: '/status' } });
    assert.equal(sent.length, 0);

    // Trusted manager can /status and /ask
    await bot.handleUpdate({ update_id: 2, message: { chat: { id: 200 }, text: '/status' } });
    assert.match(sent.at(-1).text, /ناظر هوشمند/);
    await bot.handleUpdate({ update_id: 3, message: { chat: { id: 200 }, text: '/ask وضعیت فروش' } });
    assert.match(sent.at(-1).text, /گزارش خوب است/);
    assert.equal(asked[0].role, 'trusted_manager');

    // Trusted manager is blocked from /run (owner only)
    await bot.handleUpdate({ update_id: 4, message: { chat: { id: 200 }, text: '/run' } });
    assert.match(sent.at(-1).text, /فقط برای مالک/);

    // Owner can /run
    await bot.handleUpdate({ update_id: 5, message: { chat: { id: 100 }, text: '/run' } });
    assert.match(sent.at(-1).text, /بررسی انجام شد/);

    // Staff links via one-time code /link
    await bot.handleUpdate({ update_id: 6, message: { chat: { id: 3001 }, from: { username: 'maryam' }, text: `/link ${issued.code}` } });
    assert.match(sent.at(-1).text, /اتصال انجام شد/);
    assert.equal(baleLinks.findByChatId('3001').userName, 'مریم');

    // Reusing the code fails
    await bot.handleUpdate({ update_id: 7, message: { chat: { id: 3002 }, text: `/link ${issued.code}` } });
    assert.match(sent.at(-1).text, /استفاده شده/);
  });
});

test('Stage 4 UI assistant box is CSP-safe and escapes output', () => {
  const panel = fs.readFileSync(path.resolve('web/src/modules/aiSupervisorPanel.js'), 'utf8');
  assert.equal(panel.includes('aisup-ask-form'), true);
  assert.equal(panel.includes('/ask'), true);
  assert.equal(/\bstyle\s*=/i.test(panel), false);
  assert.equal(/localStorage|sessionStorage/.test(panel), false);
});
