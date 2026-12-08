/**
 * کنترل‌کننده مشترک Toast و پنجره مودال دسترسی‌پذیر (<dialog>)
 */

import { esc } from '../core/security.js';

export function showToast(message, tone = 'default', durationMs = 3200) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = String(message || '');
  stack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

export function openDialog({ title, html, onMount, fullScreen = false, hideDefaultHeader = false }) {
  const dialog = document.getElementById('app-dialog');
  const titleEl = document.getElementById('dialog-title');
  const bodyEl = document.getElementById('dialog-body');
  if (!dialog || !titleEl || !bodyEl) return;

  dialog.classList.toggle('dialog-fullscreen', Boolean(fullScreen));
  dialog.classList.toggle('dialog-custom-header', Boolean(hideDefaultHeader));

  titleEl.textContent = title || 'جزئیات';
  bodyEl.innerHTML = html || '';

  if (typeof onMount === 'function') {
    onMount(bodyEl, () => closeDialog());
  }

  if (!dialog.open) {
    dialog.showModal();
  }
}

export function closeDialog() {
  const dialog = document.getElementById('app-dialog');
  if (dialog) {
    dialog.classList.remove('dialog-fullscreen', 'dialog-custom-header');
    if (dialog.open) {
      dialog.close();
    }
  }
}

export function renderBarList(entries, tone = '') {
  if (!entries.length) {
    return '<p class="muted small">داده‌ای برای نمایش وجود ندارد.</p>';
  }
  const max = Math.max(...entries.map((e) => e.value), 1);
  return `<div class="bar-list">
    ${entries
      .map((item) => {
        const pct = Math.max(4, Math.round((item.value / max) * 100));
        return `<div class="bar-row">
          <div class="bar-row-head">
            <span>${esc(item.label)}</span>
            <span class="muted">${esc(item.display)}</span>
          </div>
          <progress class="bar-progress ${esc(tone)}" max="100" value="${pct}"></progress>
        </div>`;
      })
      .join('')}
  </div>`;
}
