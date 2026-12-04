/**
 * ماژول «چت تیمی» (کانال‌های کاری تیم فروش، بسته‌بندی و پشتیبانی)
 */

import { esc, cleanText, uid } from '../core/security.js';
import { openDialog } from '../ui/feedback.js';

let activeChannelId = 'ch_orders';

export function openTeamChatModal(ctx) {
  const render = () => {
    const state = ctx.store.getState();
    const { channels, messages } = state.teamChat;
    if (!channels.some((c) => c.id === activeChannelId) && channels[0]) {
      activeChannelId = channels[0].id;
    }
    const me = state.settings.operatorName || 'کاربر';
    const feed = messages.filter((m) => m.channelId === activeChannelId);

    openDialog({
      title: '💬 چت داخلی تیم امپراطور چرم',
      html: `
        <div class="chat-layout">
          <aside class="chat-sidebar">
            ${channels
              .map(
                (ch) => `<button type="button" class="btn btn-sm justify-start ${ch.id === activeChannelId ? 'btn-primary' : ''}" data-tc-ch="${esc(ch.id)}">
                  ${esc(ch.icon)} ${esc(ch.name)}
                </button>`
              )
              .join('')}
          </aside>
          <div class="view-container gap-sm">
            <div class="chat-feed" id="tc-feed">
              ${
                feed.length
                  ? feed
                      .map((m) => {
                        const mine = m.sender === me;
                        const time = new Date(m.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
                        return `<div class="chat-bubble ${mine ? 'mine' : ''}">
                          <div class="small chat-meta"><strong>${esc(m.sender)}</strong> · ${esc(time)}</div>
                          <div>${esc(m.body)}</div>
                        </div>`;
                      })
                      .join('')
                  : '<p class="muted small">پیامی در این کانال ثبت نشده است.</p>'
              }
            </div>
            <form id="tc-form" class="toolbar">
              <input class="input flex-1" id="tc-input" placeholder="پیام خود را برای تیم بنویسید..." autocomplete="off" />
              <button type="submit" class="btn btn-primary btn-sm">ارسال</button>
            </form>
          </div>
        </div>
      `,
      onMount(body) {
        const feedEl = body.querySelector('#tc-feed');
        if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

        body.querySelectorAll('[data-tc-ch]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeChannelId = btn.dataset.tcCh;
            render();
          });
        });

        body.querySelector('#tc-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const input = body.querySelector('#tc-input');
          const text = cleanText(input.value, 500);
          if (!text) return;
          ctx.store.update((s) => {
            s.teamChat.messages.push({
              id: uid('msg'),
              channelId: activeChannelId,
              sender: me,
              body: text,
              createdAt: Date.now(),
            });
          });
          render();
        });
      },
    });
  };

  render();
}
