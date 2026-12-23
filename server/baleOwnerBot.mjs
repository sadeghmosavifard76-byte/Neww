import { setTimeout as sleep } from 'node:timers/promises';

const MAX_REPLY = 3800;
const HELP = 'دستورها:\n/status وضعیت کلی\n/today مهم‌ترین موارد باز\n/report آخرین گزارش\n/ask <سؤال> پرسش از دستیار هوشمند\n/run بررسی سریع الان (فقط مالک)\n/link <کد> اتصال همکار به ربات\n/help راهنما';

export function createBaleOwnerBot({ supervisor, baleLinks = null, env = process.env, fetchImpl = globalThis.fetch }) {
  const base = String(env.BALE_API_BASE || 'https://tapi.bale.ai').replace(/\/+$/, '');
  const live = () => {
    const c = supervisor.getBaleConfig();
    const owners = new Set(String(c.baleChatIds || '').split(/[,\s]+/).filter((x) => /^-?\d+$/.test(x)));
    const managersList = typeof supervisor.getTrustedManagers === 'function' ? supervisor.getTrustedManagers() : [];
    const managers = new Set(
      (Array.isArray(managersList) ? managersList : [])
        .map((m) => String(m?.baleChatId || '').trim())
        .filter((x) => /^-?\d+$/.test(x))
    );
    const allowed = new Set([...owners, ...managers]);
    return { token: c.baleToken, owners, managers, allowed, on: Boolean(c.baleListen && c.baleToken && owners.size) };
  };
  let offset = 0;
  let stopped = false;

  const api = async (method, body, ms = 35000) => {
    const r = await fetchImpl(`${base}/bot${live().token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    return r.ok ? r.json() : null;
  };
  const say = (chatId, text) => api('sendMessage', { chat_id: chatId, text: String(text).slice(0, MAX_REPLY) }, 20000).catch(() => null);

  async function answer(cmd, argText, { isOwner, chatId }) {
    const q = new URLSearchParams();
    const actor = isOwner ? `bale-owner:${chatId}` : `bale-manager:${chatId}`;
    const role = isOwner ? 'owner' : 'trusted_manager';

    if (cmd === '/status' || cmd === '/start') {
      const o = (await supervisor.handle('GET', '/overview', q, {}, actor)).body;
      const c = o.counts;
      return `🛡️ ناظر هوشمند\n🔴 ${c.bad} فوری | 🟠 ${c.warn} هشدار | 🔵 ${c.info} اطلاع\nاعلان نخوانده: ${o.unread}${o.running ? '\n⏳ بررسی در حال انجام است' : ''}`;
    }
    if (cmd === '/today') {
      const list = (await supervisor.handle('GET', '/findings', new URLSearchParams('status=open'), {}, actor)).body.findings.slice(0, 8);
      return list.length ? list.map((f, i) => `${i + 1}. ${f.severity === 'bad' ? '🔴' : f.severity === 'warn' ? '🟠' : '🔵'} ${f.title}${f.count ? ` (${f.count})` : ''}`).join('\n') : '✅ مورد بازی نیست.';
    }
    if (cmd === '/report') {
      const run = (await supervisor.handle('GET', '/report/latest', q, {}, actor)).body.run;
      return run?.narrative?.summary || (run ? `آخرین بررسی: ${run.counts.open} مورد باز (${run.counts.bad} فوری).` : 'هنوز گزارشی ساخته نشده است.');
    }
    if (cmd === '/ask') {
      if (!argText) return 'لطفاً سؤال را بعد از /ask بنویسید. مثال:\n/ask وضعیت سفارش‌های مانده چیست؟';
      if (typeof supervisor.askAssistant === 'function') {
        const res = await supervisor.askAssistant({ question: argText, actor, role });
        return res.ok ? `🤖 ${res.answer}` : `⚠️ ${res.error || 'پاسخ دستیار ناموفق بود.'}`;
      }
      const res = await supervisor.handle('POST', '/ask', q, { question: argText, role }, actor);
      return res?.body?.ok ? `🤖 ${res.body.answer}` : `⚠️ ${res?.body?.error || 'دستیار در دسترس نیست.'}`;
    }
    if (cmd === '/run' || cmd === '/apply' || cmd === '/delete' || cmd === '/confirm') {
      if (!isOwner) {
        return '🔒 این اقدام فقط برای مالک سامانه مجاز است. مدیران مورد اعتماد فقط دسترسی خواندن و پرسش دارند.';
      }
      if (cmd === '/run') {
        const r = await supervisor.handle('POST', '/run', q, { mode: 'quick' }, actor);
        return r.body.ok ? `✅ بررسی انجام شد: ${r.body.counts.open} مورد باز، ${r.body.counts.bad} فوری.` : `⚠️ ${r.body.error}`;
      }
      return HELP;
    }
    return HELP;
  }

  async function handleUpdate(u) {
    const m = u?.message;
    const chatId = String(m?.chat?.id ?? '');
    if (!chatId || typeof m?.text !== 'string') return;
    const rawText = m.text.trim();
    const firstSpace = rawText.indexOf(' ');
    const cmd = (firstSpace >= 0 ? rawText.slice(0, firstSpace) : rawText).toLowerCase().replace(/@.*$/, '');
    const argText = firstSpace >= 0 ? rawText.slice(firstSpace + 1).trim() : '';

    // اتصال همکار با کد یک‌بارمصرف صادرشده از پنل (Stage 2)
    if (cmd === '/link' && baleLinks && typeof baleLinks.consumeCode === 'function') {
      if (!argText) {
        await say(chatId, 'کد اتصال یک‌بارمصرف خود را ارسال کنید:\n/link EMP-XXXX-XXXX');
        return;
      }
      const res = baleLinks.consumeCode({ code: argText, baleChatId: chatId, baleUsername: m?.from?.username || '' });
      if (res.ok) await say(chatId, `✅ اتصال انجام شد (${res.link.userName}).`);
      else await say(chatId, `⚠️ ${res.error || 'کد اتصال نامعتبر است.'}`);
      return;
    }

    const st = live();
    const isOwner = st.owners.has(chatId);
    const isManager = st.managers.has(chatId);
    if (!isOwner && !isManager) {
      // اگر همکار قبلاً متصل شده، فقط آخرین فعالیتش را به‌روز کن و پاسخی نده
      if (baleLinks && typeof baleLinks.touchActivity === 'function') baleLinks.touchActivity(chatId);
      return;
    }
    if (baleLinks && typeof baleLinks.touchActivity === 'function') baleLinks.touchActivity(chatId);
    await say(chatId, await answer(cmd, argText, { isOwner, chatId }));
  }

  async function loop() {
    while (!stopped) {
      if (!live().on) { await sleep(30000); continue; }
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

  return { get enabled() { return live().on; }, handleUpdate, start() { loop(); }, stop() { stopped = true; } };
}
