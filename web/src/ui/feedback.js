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

let modalHistoryPushed = false;

export function pushOverlayHistory(tag = 'overlay') {
  if (typeof window === 'undefined' || !window.history?.pushState) return;
  try {
    if (window.history.state?.__empOverlay) return;
    window.history.pushState({ ...(window.history.state || {}), __empOverlay: tag }, '');
  } catch {
    // Ignore restricted history environments
  }
}

export function clearOverlayHistoryTag() {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    if (window.history.state?.__empOverlay) {
      const nextState = { ...window.history.state };
      delete nextState.__empOverlay;
      delete nextState.__empModal;
      window.history.replaceState(nextState, '');
    }
  } catch {
    // Ignore restricted history environments
  }
}

export function isDialogOpen() {
  const dialog = document.getElementById('app-dialog');
  return Boolean(dialog && dialog.open);
}

export function openDialog({
  title,
  html,
  onMount,
  fullScreen = false,
  hideDefaultHeader = false,
  bottomSheet = false,
}) {
  const dialog = document.getElementById('app-dialog');
  const titleEl = document.getElementById('dialog-title');
  const bodyEl = document.getElementById('dialog-body');
  if (!dialog || !titleEl || !bodyEl) return;

  const wasOpen = dialog.open;
  dialog.classList.toggle('dialog-fullscreen', Boolean(fullScreen));
  dialog.classList.toggle('dialog-custom-header', Boolean(hideDefaultHeader));
  dialog.classList.toggle('dialog-bottom-sheet', Boolean(bottomSheet) && !fullScreen);

  titleEl.textContent = title || 'جزئیات';
  bodyEl.innerHTML = html || '';

  if (typeof onMount === 'function') {
    onMount(bodyEl, () => closeDialog());
  }

  if (!wasOpen) {
    dialog.showModal();
    if (!modalHistoryPushed) {
      pushOverlayHistory('dialog');
      modalHistoryPushed = true;
    }
  }
}

export function closeDialog({ fromPopState = false } = {}) {
  const dialog = document.getElementById('app-dialog');
  if (dialog) {
    dialog.classList.remove('dialog-fullscreen', 'dialog-custom-header', 'dialog-bottom-sheet');
    if (dialog.open) {
      dialog.close();
    }
  }
  if (fromPopState) {
    modalHistoryPushed = false;
  } else if (modalHistoryPushed) {
    modalHistoryPushed = false;
    clearOverlayHistoryTag();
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
