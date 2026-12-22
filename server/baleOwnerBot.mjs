import { setTimeout as sleep } from 'node:timers/promises';

const MAX_REPLY = 3800;
const HELP = 'دستورها:\n/status وضعیت کلی\n/today مهم‌ترین موارد باز\n/report آخرین گزارش\n/run بررسی سریع الان\n/help راهنما';

export function createBaleOwnerBot({ supervisor, env = process.env, fetchImpl = globalThis.fetch }) {
  const token = String(env.SUPERVISOR_BALE_TOKEN || env.BALE_BOT_TOKEN || '').trim();
  const allowed = new Set(String(env.SUPERVISOR_BALE_CHAT_IDS || '').split(/[,\s]+/).filter((x) => /^-?\d+$/.test(x)));
  const base = String(env.BALE_API_BASE || 'https://tapi.bale.ai').replace(/\/+$/, '');
  const enabled = env.SUPERVISOR_BALE_LISTEN === '1' && token && allowed.size > 0;
  let offset = 0;
  let stopped = false;

  const api = async (method, body, ms = 35000) => {
    const r = await fetchImpl(`${base}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    return r.ok ? r.json() : null;
  };
  const say = (chatId, text) => api('sendMessage', { chat_id: chatId, text: String(text).slice(0, MAX_REPLY) }, 20000).catch(() => null);

  async function answer(cmd) {
    const q = new URLSearchParams();
    if (cmd === '/status' || cmd === '/start') {
      const o = (await supervisor.handle('GET', '/overview', q, {}, 'bale')).body;
      const c = o.counts;
      return `🛡️ ناظر هوشمند\n🔴 ${c.bad} فوری | 🟠 ${c.warn} هشدار | 🔵 ${c.info} اطلاع\nاعلان نخوانده: ${o.unread}${o.running ? '\n⏳ بررسی در حال انجام است' : ''}`;
    }
    if (cmd === '/today') {
      const list = (await supervisor.handle('GET', '/findings', new URLSearchParams('status=open'), {}, 'bale')).body.findings.slice(0, 8);
      return list.length ? list.map((f, i) => `${i + 1}. ${f.severity === 'bad' ? '🔴' : f.severity === 'warn' ? '🟠' : '🔵'} ${f.title}${f.count ? ` (${f.count})` : ''}`).join('\n') : '✅ مورد بازی نیست.';
    }
    if (cmd === '/report') {
      const run = (await supervisor.handle('GET', '/report/latest', q, {}, 'bale')).body.run;
      return run?.narrative?.summary || (run ? `آخرین بررسی: ${run.counts.open} مورد باز (${run.counts.bad} فوری).` : 'هنوز گزارشی ساخته نشده است.');
    }
    if (cmd === '/run') {
      const r = await supervisor.handle('POST', '/run', q, { mode: 'quick' }, 'bale');
      return r.body.ok ? `✅ بررسی انجام شد: ${r.body.counts.open} مورد باز، ${r.body.counts.bad} فوری.` : `⚠️ ${r.body.error}`;
    }
    return HELP;
  }

  async function handleUpdate(u) {
    const m = u?.message;
    const chatId = String(m?.chat?.id ?? '');
    if (!chatId || !allowed.has(chatId) || typeof m.text !== 'string') return;
    const cmd = m.text.trim().split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    await say(chatId, await answer(cmd));
  }

  async function loop() {
    while (!stopped) {
      try {
        const res = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
        for (const u of res?.result || []) {
          offset = Math.max(offset, Number(u.update_id) + 1);
          await handleUpdate(u).catch(() => {});
        }
        if (!res) await sleep(15000);
      } catch { await sleep(15000); }
    }
  }

  return { enabled, handleUpdate, start() { if (enabled) loop(); }, stop() { stopped = true; } };
}
