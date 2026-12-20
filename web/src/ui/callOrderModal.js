/**
 * پنجره تنظیم «ترتیب تماس» (بارگذاری تنبل — فقط مدیر یا دسترسی crm.view_all)
 * امکان جابه‌جایی دسته‌ها (کشیدن یا ▲▼)، روشن/خاموش کردن هر دسته، انتخاب ترتیب داخل دسته،
 * تنظیم قانون گره‌گشایی، پیش‌نمایش زنده ۵ نفر اول و ذخیره در settings.callOrder
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, formatToman } from '../core/jalali.js';
import {
  CALL_ORDER_CATEGORIES,
  CALL_ORDER_SORT_OPTIONS,
  CALL_ORDER_TIEBREAK_OPTIONS,
  cloneDefaultCallOrderConfig,
  sanitizeCallOrderConfig,
  sortQueueItemsByCallOrder,
} from '../core/crmEngine.js';
import { openDialog, showToast } from './feedback.js';

const CAT_LABELS = new Map(CALL_ORDER_CATEGORIES.map((c) => [c.key, c.label]));
const TB_LABELS = new Map(CALL_ORDER_TIEBREAK_OPTIONS.map((t) => [t.key, t.label]));

export function canEditCallOrder(role) {
  return Boolean(role?.isAdmin) || hasPermission(role, 'crm.view_all');
}

function formatPreviewSub(item) {
  const label = item?.primaryReason?.label || CAT_LABELS.get(item?.orderCategoryKey) || '';
  const spent = Number(item?.netSales) > 0 ? formatToman(item.netSales) : '';
  return [label, spent].filter(Boolean).join(' · ');
}

function renderPreviewHtml(items, config) {
  const sorted = sortQueueItemsByCallOrder(items, config).filter((it) => !it.orderDisabled);
  const top5 = sorted.slice(0, 5);
  if (!top5.length) {
    return '<p class="small muted">فعلاً موردی در صف فعال نیست.</p>';
  }
  return `
    <ol class="co-preview-list">
      ${top5
        .map(
          (it, idx) => `
          <li class="co-preview-item ${idx === 0 ? 'is-first' : ''}">
            <span class="op-turn-badge">${faNumber(idx + 1)}</span>
            <div class="min-w-0">
              <strong class="small">${esc(it.name || 'مشتری')}</strong>
              <div class="tiny muted">${esc(formatPreviewSub(it))}</div>
            </div>
          </li>`
        )
        .join('')}
    </ol>
  `;
}

function renderCategoryRowsHtml(draft) {
  return draft.categories
    .map((cat, idx) => {
      const label = CAT_LABELS.get(cat.key) || cat.key;
      const isFirst = idx === 0;
      const isLast = idx === draft.categories.length - 1;
      return `
        <div class="co-cat-row ${cat.enabled ? '' : 'is-off'}" draggable="true" data-co-idx="${idx}" data-co-key="${esc(cat.key)}">
          <div class="co-cat-main">
            <span class="co-drag-handle" aria-hidden="true" title="کشیدن برای جابه‌جایی">⋮⋮</span>
            <span class="co-rank-num">${faNumber(idx + 1)}</span>
            <label class="co-switch" title="روشن یا خاموش کردن در کار امروز">
              <input type="checkbox" data-co-toggle="${idx}" ${cat.enabled ? 'checked' : ''} aria-label="فعال بودن ${esc(label)}" />
              <span class="co-cat-name">${esc(label)}</span>
            </label>
          </div>
          <div class="co-cat-controls">
            <select class="select co-sort-select" data-co-sort="${idx}" aria-label="ترتیب داخل ${esc(label)}">
              ${CALL_ORDER_SORT_OPTIONS.map(
                (opt) => `<option value="${esc(opt.key)}" ${cat.sort === opt.key ? 'selected' : ''}>${esc(opt.label)}</option>`
              ).join('')}
            </select>
            <div class="co-move-btns">
              <button type="button" class="btn btn-xs" data-co-up="${idx}" ${isFirst ? 'disabled' : ''} aria-label="بالا بردن ${esc(label)}">▲</button>
              <button type="button" class="btn btn-xs" data-co-down="${idx}" ${isLast ? 'disabled' : ''} aria-label="پایین بردن ${esc(label)}">▼</button>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderTieBreakRowsHtml(draft) {
  return draft.tieBreak
    .map((key, idx) => {
      const label = TB_LABELS.get(key) || key;
      return `
        <div class="co-tb-row">
          <span class="co-rank-num">${faNumber(idx + 1)}</span>
          <strong class="small grow">${esc(label)}</strong>
          <div class="co-move-btns">
            <button type="button" class="btn btn-xs" data-co-tb-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="اولویت بیشتر ${esc(label)}">▲</button>
            <button type="button" class="btn btn-xs" data-co-tb-down="${idx}" ${idx === draft.tieBreak.length - 1 ? 'disabled' : ''} aria-label="اولویت کمتر ${esc(label)}">▼</button>
          </div>
        </div>
      `;
    })
    .join('');
}

export function openCallOrderSettingsModal(ctx, { queueItems = [], onSaved = null } = {}) {
  const role = ctx?.store?.getRoleState?.();
  if (!canEditCallOrder(role)) {
    showToast('فقط مدیر یا کاربر دارای دسترسی همه‌ی تماس‌ها می‌تواند ترتیب تماس را تغییر دهد.', 'bad');
    return;
  }

  let draft = sanitizeCallOrderConfig(ctx?.store?.getState?.()?.settings?.callOrder);
  let dragFromIdx = -1;

  openDialog({
    title: '⚙️ ترتیب تماس',
    bottomSheet: true,
    html: `
      <div class="stack gap-sm co-modal-body">
        <p class="small muted">اول چه کسی را زنگ بزنیم؟ جای دسته‌ها را با کشیدن یا دکمه‌های ▲▼ عوض کنید. دسته‌ی خاموش حذف نمی‌شود و به فهرست فرعی «بقیه» می‌رود.</p>

        <div class="co-cats-list" id="co-cats-list" role="list">
          ${renderCategoryRowsHtml(draft)}
        </div>

        <div class="co-section-box">
          <h4 class="small fw-bold mb-1">وقتی دو مورد برابرند:</h4>
          <div class="stack gap-xs" id="co-tb-list">
            ${renderTieBreakRowsHtml(draft)}
          </div>
        </div>

        <div class="co-section-box">
          <h4 class="small fw-bold mb-1">پیش‌نمایش زنده (۵ نفر اول)</h4>
          <div id="co-preview-box">${renderPreviewHtml(queueItems, draft)}</div>
        </div>

        <div class="toolbar justify-between gap-xs mt-1">
          <button type="button" class="btn btn-sm" id="co-reset-btn">برگشت به پیش‌فرض</button>
          <div class="toolbar gap-xs">
            <button type="button" class="btn btn-sm" id="co-cancel-btn">انصراف</button>
            <button type="button" class="btn btn-sm btn-primary" id="co-save-btn">✓ ذخیره</button>
          </div>
        </div>
      </div>
    `,
    onMount(body, close) {
      const catsEl = body.querySelector('#co-cats-list');
      const tbEl = body.querySelector('#co-tb-list');
      const previewEl = body.querySelector('#co-preview-box');

      const refreshPreview = () => {
        if (previewEl) previewEl.innerHTML = renderPreviewHtml(queueItems, draft);
      };

      const refreshCats = () => {
        if (!catsEl) return;
        catsEl.innerHTML = renderCategoryRowsHtml(draft);
        bindCatEvents();
        refreshPreview();
      };

      const refreshTb = () => {
        if (!tbEl) return;
        tbEl.innerHTML = renderTieBreakRowsHtml(draft);
        bindTbEvents();
        refreshPreview();
      };

      const moveCat = (from, to) => {
        if (from === to || from < 0 || to < 0 || from >= draft.categories.length || to >= draft.categories.length) return;
        const [moved] = draft.categories.splice(from, 1);
        draft.categories.splice(to, 0, moved);
        refreshCats();
      };

      const bindCatEvents = () => {
        if (!catsEl) return;
        catsEl.querySelectorAll('[data-co-toggle]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const idx = Number(chk.dataset.coToggle);
            if (!draft.categories[idx]) return;
            draft.categories[idx].enabled = Boolean(chk.checked);
            chk.closest('.co-cat-row')?.classList.toggle('is-off', !chk.checked);
            refreshPreview();
          });
        });
        catsEl.querySelectorAll('[data-co-sort]').forEach((sel) => {
          sel.addEventListener('change', () => {
            const idx = Number(sel.dataset.coSort);
            if (!draft.categories[idx]) return;
            draft.categories[idx].sort = sel.value || 'oldest';
            refreshPreview();
          });
        });
        catsEl.querySelectorAll('[data-co-up]').forEach((btn) => {
          btn.addEventListener('click', () => moveCat(Number(btn.dataset.coUp), Number(btn.dataset.coUp) - 1));
        });
        catsEl.querySelectorAll('[data-co-down]').forEach((btn) => {
          btn.addEventListener('click', () => moveCat(Number(btn.dataset.coDown), Number(btn.dataset.coDown) + 1));
        });
        catsEl.querySelectorAll('.co-cat-row').forEach((row) => {
          row.addEventListener('dragstart', () => {
            dragFromIdx = Number(row.dataset.coIdx);
            row.classList.add('is-dragging');
          });
          row.addEventListener('dragend', () => {
            dragFromIdx = -1;
            row.classList.remove('is-dragging');
          });
          row.addEventListener('dragover', (e) => {
            e.preventDefault();
          });
          row.addEventListener('drop', (e) => {
            e.preventDefault();
            const toIdx = Number(row.dataset.coIdx);
            if (dragFromIdx >= 0 && dragFromIdx !== toIdx) {
              moveCat(dragFromIdx, toIdx);
            }
          });
        });
      };

      const bindTbEvents = () => {
        if (!tbEl) return;
        tbEl.querySelectorAll('[data-co-tb-up]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.coTbUp);
            if (idx <= 0) return;
            const [moved] = draft.tieBreak.splice(idx, 1);
            draft.tieBreak.splice(idx - 1, 0, moved);
            refreshTb();
          });
        });
        tbEl.querySelectorAll('[data-co-tb-down]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.coTbDown);
            if (idx >= draft.tieBreak.length - 1) return;
            const [moved] = draft.tieBreak.splice(idx, 1);
            draft.tieBreak.splice(idx + 1, 0, moved);
            refreshTb();
          });
        });
      };

      bindCatEvents();
      bindTbEvents();

      body.querySelector('#co-reset-btn')?.addEventListener('click', () => {
        draft = cloneDefaultCallOrderConfig();
        refreshCats();
        refreshTb();
        showToast('ترتیب پیش‌فرض آماده شد؛ برای اعمال «ذخیره» را بزنید.', 'info');
      });
      body.querySelector('#co-cancel-btn')?.addEventListener('click', close);
      body.querySelector('#co-save-btn')?.addEventListener('click', () => {
        const freshRole = ctx?.store?.getRoleState?.();
        if (!canEditCallOrder(freshRole)) {
          showToast('دسترسی تغییر ترتیب تماس را ندارید.', 'bad');
          return;
        }
        const clean = sanitizeCallOrderConfig(draft);
        ctx.store.update((s) => {
          if (!s.settings || typeof s.settings !== 'object') s.settings = {};
          s.settings.callOrder = clean;
        }, 'به‌روزرسانی ترتیب تماس');
        showToast('ترتیب تماس ذخیره و اعمال شد.', 'ok');
        close();
        if (typeof onSaved === 'function') onSaved(clean);
      });
    },
  });
}
