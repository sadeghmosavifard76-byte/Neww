/**
 * پنجره‌ی جستجوی سراسری بخش‌ها و تنظیمات (lazy)
 * داده‌ی فهرست در searchIndex.js است؛ اینجا فقط نمایش و رفتن به مقصد.
 */
import { esc } from '../core/security.js';
import { openDialog, closeDialog, showToast } from './feedback.js';
import {
  SEARCH_RECENT_KEY,
  SEARCH_RECENT_MAX,
  filterSearchItems,
  getFallbackSuggestions,
  getPopularSearchItems,
  getSearchItemById,
  isSearchItemAllowed,
} from './searchIndex.js';

function readRecent() {
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function pushRecent(id) {
  try {
    const next = [id, ...readRecent().filter((x) => x !== id)].slice(0, SEARCH_RECENT_MAX);
    localStorage.setItem(SEARCH_RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ذخیره‌ی اختیاری است */
  }
}

function rowHtml(it, i) {
  return `<button type="button" class="gs-row" data-gs-id="${esc(it.id)}" data-gs-i="${i}">
    <span class="gs-row-ic" aria-hidden="true">${esc(it.icon || '•')}</span>
    <span class="gs-row-main">
      <span class="gs-row-top"><span class="gs-row-title">${esc(it.title)}</span></span>
      <span class="gs-parent">${esc(it.parentTitle || '')}</span>
      <span class="gs-sub">${esc(it.subtitle || '')}</span>
    </span>
    <span class="gs-row-go" aria-hidden="true">‹</span>
  </button>`;
}

function highlightTarget(selector) {
  if (!selector) return;
  let tries = 0;
  const t = setInterval(() => {
    tries += 1;
    const el = document.querySelector(selector);
    if (el) {
      clearInterval(t);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('gs-target-highlight');
      setTimeout(() => el.classList.remove('gs-target-highlight'), 2600);
    } else if (tries > 12) {
      clearInterval(t);
    }
  }, 150);
}

async function go(ctx, item) {
  const a = item.action || {};
  const act = ctx.actions || {};
  const lazy = async (path) => import(path);
  try {
    switch (a.type) {
      case 'route':
        ctx.navigate(a.route);
        break;
      case 'fn':
        if (typeof act[a.name] === 'function') await act[a.name]();
        else showToast('این بخش هنوز در این نسخه نیست.', 'warn');
        break;
      case 'crmTab': {
        const m = await lazy('../modules/crm.js');
        m.setCrmInitialState(a.tab, 'all');
        ctx.navigate('crm');
        break;
      }
      case 'cusTab': {
        const m = await lazy('../modules/customers.js');
        m.setCustomersSubTab(a.tab);
        ctx.navigate('customers');
        break;
      }
      case 'accTab': {
        const m = await lazy('../modules/accounting.js');
        m.setAccountingSubTab(a.tab);
        ctx.navigate('accounting');
        break;
      }
      case 'dataCard':
      case 'archiveSmart':
        await act.openDataBackupSection?.(a.card || 'archive');
        break;
      case 'toolsCard':
        await act.openToolsSection?.(a.card);
        break;
      default:
        showToast('مقصد پیدا نشد.', 'warn');
    }
  } catch (err) {
    showToast(`باز نشد: ${err?.message || 'خطا'}`, 'error');
    return;
  }
  highlightTarget(item.highlight);
}

export function openGlobalSearchSheet(ctx) {
  const role = ctx.store.getRoleState();
  openDialog({
    title: '🔍 جستجو در بخش‌ها و تنظیمات',
    bottomSheet: true,
    html: `<div class="gs-sheet">
      <div class="gs-search-wrap">
        <span class="gs-search-ic" aria-hidden="true">🔍</span>
        <input class="gs-input" id="gs-q" type="search" autocomplete="off" placeholder="مثلاً: بانک، بکاپ، پیامک، تم…" />
        <button type="button" class="gs-clear-btn" id="gs-clear" hidden aria-label="پاک کردن">✕</button>
      </div>
      <div class="gs-results-area" id="gs-out"></div>
    </div>`,
    onMount: (body) => {
      const input = body.querySelector('#gs-q');
      const out = body.querySelector('#gs-out');
      const clear = body.querySelector('#gs-clear');
      let current = [];
      let active = -1;

      const bind = () => {
        out.querySelectorAll('[data-gs-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = getSearchItemById(btn.dataset.gsId);
            if (!item || !isSearchItemAllowed(item, role)) return;
            pushRecent(item.id);
            closeDialog();
            setTimeout(() => go(ctx, item), 60);
          });
        });
        out.querySelectorAll('[data-gs-q]').forEach((b) => {
          b.addEventListener('click', () => {
            input.value = b.dataset.gsQ;
            render();
            input.focus();
          });
        });
      };

      const section = (title, items) =>
        items.length
          ? `<div class="gs-sec-head">${esc(title)}</div><div class="gs-list">${items.map((it) => rowHtml(it, current.push(it) - 1)).join('')}</div>`
          : '';

      const render = () => {
        const q = input.value.trim();
        clear.hidden = !q;
        current = [];
        active = -1;
        if (!q) {
          const recent = readRecent()
            .map((id) => getSearchItemById(id))
            .filter((it) => it && isSearchItemAllowed(it, role));
          out.innerHTML =
            section('آخرین جستجوها', recent) + section('پرکاربردها', getPopularSearchItems(role));
        } else {
          const res = filterSearchItems(q, role).slice(0, 30);
          if (res.length) {
            out.innerHTML = section(`${res.length} نتیجه`, res);
          } else {
            const sugs = getFallbackSuggestions(role);
            out.innerHTML = `<div class="gs-empty"><div class="gs-empty-ic">🔎</div>
              <div class="gs-empty-title">چیزی پیدا نشد</div>
              ${sugs.length ? `<div class="gs-sug-wrap"><div class="gs-sug-chips">${sugs
                .map((s) => `<button type="button" class="gs-sug-chip" data-gs-q="${esc(s.query)}">${esc(s.label)}</button>`)
                .join('')}</div></div>` : ''}</div>`;
          }
        }
        bind();
      };

      input.addEventListener('input', render);
      clear.addEventListener('click', () => {
        input.value = '';
        render();
        input.focus();
      });
      input.addEventListener('keydown', (e) => {
        const rows = [...out.querySelectorAll('.gs-row')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!rows.length) return;
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
          rows.forEach((r, i) => r.classList.toggle('is-kbd-active', i === active));
          rows[active].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          (rows[active] || rows[0])?.click();
        }
      });
      render();
      setTimeout(() => input.focus(), 80);
    },
  });
}
