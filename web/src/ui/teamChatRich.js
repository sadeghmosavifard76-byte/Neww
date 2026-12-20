/**
 * توابع نمایشی و کمکی امکانات غنی چت تیمی (ریپلای، سنجاق، منشن، پیوست امن، جستجو و اتصال به سفارش/مشتری)
 */
import { esc } from '../core/security.js';
import { faNumber, normalizePersian } from '../core/jalali.js';

export function dmThreadIdClient(a, b) {
  const x = normalizePersian(a || '').toLowerCase();
  const y = normalizePersian(b || '').toLowerCase();
  if (!x || !y) return '';
  return `dm:${[x, y].sort().join('::')}`;
}

export function formatBytesFa(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${faNumber(n)} بایت`;
  if (n < 1024 * 1024) return `${faNumber(Math.round(n / 1024))} کیلوبایت`;
  return `${faNumber((n / (1024 * 1024)).toFixed(1).replace('.', '٫'))} مگابایت`;
}

/** هایلایت امن @منشن‌ها پس از esc() بدون اجازه تزریق HTML */
export function highlightMentionsHtml(text, colleagues = []) {
  let safe = esc(String(text || ''));
  const names = Array.isArray(colleagues) ? colleagues.filter(Boolean) : [];
  for (const rawName of names) {
    const clean = String(rawName).trim();
    if (!clean || clean.length < 2) continue;
    const target = `@${esc(clean)}`;
    if (safe.includes(target)) {
      safe = safe.split(target).join(`<span class="tc-mention">${target}</span>`);
    }
  }
  return safe.replace(/@([^\s<]{2,24})/g, (m) => `<span class="tc-mention">${m}</span>`);
}

export function renderReplyQuoteHtml(reply) {
  if (!reply || !reply.body) return '';
  return `<div class="tc-reply-quote">
    <strong>↩ ${esc(reply.sender || 'پیام')}</strong>
    <span>${esc(String(reply.body).slice(0, 90))}</span>
  </div>`;
}

export function renderAttachmentBubbleHtml(att) {
  if (!att || !att.url) return '';
  const safeName = esc(att.fileName || 'فایل پیوست');
  const sizeTxt = formatBytesFa(att.size);
  if (att.kind === 'image') {
    return `<div class="tc-att tc-att-img-wrap">
      <img class="tc-att-img" data-auth-att="${esc(att.url)}" data-att-kind="image" alt="${safeName}" loading="lazy" hidden />
      <button type="button" class="btn btn-xs tc-att-load" data-auth-load="${esc(att.url)}" data-att-name="${safeName}">🖼 نمایش عکس (${sizeTxt})</button>
    </div>`;
  }
  if (att.kind === 'audio') {
    return `<div class="tc-att tc-att-audio-wrap">
      <audio class="tc-att-audio" controls preload="none" data-auth-att="${esc(att.url)}" data-att-kind="audio" hidden></audio>
      <button type="button" class="btn btn-xs tc-att-load" data-auth-load="${esc(att.url)}" data-att-name="${safeName}">🎙 پخش پیام صوتی (${sizeTxt})</button>
    </div>`;
  }
  return `<div class="tc-att tc-att-file">
    <span class="tc-att-file-meta"><strong>📎 ${safeName}</strong><small>${sizeTxt}</small></span>
    <button type="button" class="btn btn-xs" data-auth-dl="${esc(att.url)}" data-att-name="${safeName}">دانلود</button>
  </div>`;
}

export function renderLinkedEntityHtml(link) {
  if (!link || !link.type || !link.id) return '';
  if (link.type === 'order') {
    return `<button type="button" class="tc-link-chip" data-tc-open-order="${esc(link.id)}">🛍 ${esc(link.label || `سفارش #${link.id}`)}</button>`;
  }
  return `<button type="button" class="tc-link-chip" data-tc-open-customer="${esc(link.id)}">👤 ${esc(link.label || link.id)}</button>`;
}

export function filterTeamChatMessages(list, query) {
  const q = normalizePersian(String(query || '').trim());
  if (!q) return Array.isArray(list) ? list : [];
  return (Array.isArray(list) ? list : []).filter((m) => {
    const hay = normalizePersian(`${m?.body || ''} ${m?.sender || ''} ${m?.attachment?.fileName || ''} ${m?.link?.label || ''}`);
    return hay.includes(q);
  });
}

export function renderRichComposerExtrasHtml({ replyDraft = null, linkDraft = null, recording = false, recordSec = 0, showMentionBar = false, colleagues = [] } = {}) {
  const parts = [];
  if (replyDraft) {
    parts.push(`<div class="tc-draft-bar">
      <span>↩ در پاسخ به <strong>${esc(replyDraft.sender)}</strong>: ${esc(String(replyDraft.body || '').slice(0, 60))}</span>
      <button type="button" class="btn btn-xs" data-tc-clear-reply="1" aria-label="لغو پاسخ">✕</button>
    </div>`);
  }
  if (linkDraft) {
    parts.push(`<div class="tc-draft-bar is-link">
      <span>🔗 متصل به: <strong>${esc(linkDraft.label)}</strong></span>
      <button type="button" class="btn btn-xs" data-tc-clear-link="1" aria-label="حذف پیوند">✕</button>
    </div>`);
  }
  if (recording) {
    parts.push(`<div class="tc-rec-bar" role="status">
      <span class="tc-rec-dot" aria-hidden="true"></span>
      <strong>در حال ضبط صدا... ${faNumber(recordSec)} ثانیه</strong>
      <div class="toolbar gap-xs">
        <button type="button" class="btn btn-xs" data-tc-rec-cancel="1">لغو</button>
        <button type="button" class="btn btn-xs btn-primary" data-tc-rec-stop="1">ارسال صدا ➤</button>
      </div>
    </div>`);
  }
  if (showMentionBar && colleagues.length) {
    parts.push(`<div class="tc-mention-bar" role="listbox" aria-label="منشن همکار">
      ${colleagues.slice(0, 8).map((c) => `<button type="button" class="chip" data-tc-mention-pick="${esc(c)}">@${esc(c)}</button>`).join('')}
    </div>`);
  }
  return parts.join('');
}
