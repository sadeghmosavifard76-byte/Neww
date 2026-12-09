/**
 * ماژول «ویجت شناور کنار صفحه» و پنجره تنظیمات «ویجت من» (مثل نسخه مرجع امپراطور چرم)
 *
 * ویژگی‌ها:
 * - دکمه شناور کنار صفحه با پیکان ‹ / › (حالت پیش‌فرض edge) یا دکمه گرد ＋ (round)
 * - قابل جابجایی با کشیدن (Drag)، چسبندگی هوشمند به نزدیک‌ترین لبه و لمس طولانی برای تنظیمات
 * - چیدمان دایره‌ای خودکار روی قوس‌های ایمن داخل صفحه (موبایل ۳۶۰–۴۲۰px و دسکتاپ) با انیمیشن پله‌ای
 * - پنجره «ویجت من» با دو تب «آیکون‌ها» (۱۲ آیکون، شبکه ۴ ستونه، حداکثر ۸ انتخاب با شماره‌گذاری فارسی ۱ تا ۸)
 *   و «ظاهر» (شکل، پیش‌نمایش زنده، اندازه ۴۲–۸۴، شفافیت ۵٪–۱۰۰٪، رنگ‌ها، چسبندگی به لبه و نمایش نام)
 * - ذخیره کامل تنظیمات و موقعیت در localStorage و کاملاً سازگار با CSP سخت‌گیرانه (بدون تزریق <style> یا style=)
 */

import { esc, safeJsonParse } from '../core/security.js';
import { faNumber } from '../core/jalali.js';

const STORAGE_SEL = 'hc_dial';
const STORAGE_CFG = 'hc_dial_cfg';
const STORAGE_POS = 'hc_dial_pos';

const MAX_ITEMS = 8;

const DEFAULT_SELECTED = ['call', 'order', 'team', 'notes', 'flagged', 'pricing'];

const DEFAULT_CFG = Object.freeze({
  enabled: false, // به‌طور پیش‌فرض غیرفعال تا لبه صفحه را نپوشاند؛ از «ویجت من» قابل فعال‌سازی است
  shape: 'edge', // 'edge' (فلش کنار صفحه) | 'round' (دکمه‌ی گرد)
  size: 56,      // 42..84
  op: 95,        // 5..100
  color: '#C99A3F',
  snap: true,
  labels: true,
});

const COLOR_PRESETS = [
  { hex: '#C99A3F', name: 'طلایی چرم' },
  { hex: '#750D27', name: 'زرشکی برند' },
  { hex: '#6B3A24', name: 'قهوه‌ای چرم' },
  { hex: '#D4543A', name: 'آجری گرم' },
  { hex: '#2E9E6B', name: 'زمردی' },
  { hex: '#2F7FD1', name: 'لاجوردی' },
  { hex: '#8B5CC8', name: 'بنفش' },
  { hex: '#3A3A3A', name: 'ذغالی' },
];

/**
 * فهرست دقیق ۱۲ آیکون درخواستی کاربر
 */
export const WIDGET_CATALOG = [
  { id: 'call', icon: '📞', label: 'ثبت تماس' },
  { id: 'order', icon: '🛍️', label: 'سفارش جدید' },
  { id: 'team', icon: '💬', label: 'چت تیم' },
  { id: 'notes', icon: '📝', label: 'یادداشت‌ها' },
  { id: 'flagged', icon: '⭐', label: 'نشان‌شده‌ها' },
  { id: 'pricing', icon: '💰', label: 'قیمت‌گذاری' },
  { id: 'addfile', icon: '📂', label: 'افزودن فایل' },
  { id: 'bulk', icon: '📨', label: 'ارسال انبوه' },
  { id: 'backup', icon: '💾', label: 'پشتیبان‌گیری' },
  { id: 'archive', icon: '🗄️', label: 'بایگانی' },
  { id: 'theme', icon: '🌓', label: 'شب/روز' },
  { id: 'settings', icon: '⚙️', label: 'تنظیمات برنامه' },
];

const CATALOG_MAP = new Map(WIDGET_CATALOG.map((item) => [item.id, item]));

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return safeJsonParse(raw, fallback);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function normalizeHex(hex) {
  return /^#[0-9a-fA-F]{6}$/.test(String(hex || '')) ? String(hex) : DEFAULT_CFG.color;
}

function mixHex(hex, target, ratio) {
  const safe = normalizeHex(hex);
  const num = parseInt(safe.slice(1), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const m = (c) => Math.round(c + (target - c) * ratio);
  return (
    '#' +
    [m(r), m(g), m(b)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

function luminance(hex) {
  const safe = normalizeHex(hex);
  const num = parseInt(safe.slice(1), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/**
 * محاسبه قوس‌های ایمن برای چیدمان دایره‌ای آیکون‌ها داخل عرض/ارتفاع صفحه
 * برگرفته از الگوریتم مرجع با پشتیبانی کامل از موبایل ۳۶۰px و دسکتاپ
 */
function layoutRadialArc(count, cx, cy, buttonSize) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const itemWidth = Math.round(clamp(buttonSize * 0.88, 44, 62));
  const marginX = itemWidth / 2 + 24;
  const marginTop = 72;
  const marginBottom = itemWidth / 2 + 82;
  const gap = itemWidth + 14;

  const out = [];
  let rem = count;
  let radius = Math.round(clamp(buttonSize * 1.65, 84, 118));
  let ring = 0;

  while (rem > 0 && ring < 4) {
    const ok = [];
    for (let i = 0; i < 72; i += 1) {
      const ang = (i * 5 * Math.PI) / 180;
      const x = cx + radius * Math.cos(ang);
      const y = cy - radius * Math.sin(ang);
      ok.push(x >= marginX && x <= vw - marginX && y >= marginTop && y <= vh - marginBottom);
    }

    const allOk = ok.every(Boolean);
    let bestStart = -1;
    let bestLen = 0;
    if (!allOk) {
      for (let i = 0; i < 72; i += 1) {
        if (ok[i] && !ok[(i + 71) % 72]) {
          let len = 0;
          while (len < 72 && ok[(i + len) % 72]) len += 1;
          if (len > bestLen) {
            bestLen = len;
            bestStart = i;
          }
        }
      }
    }

    if (allOk || bestLen > 0) {
      let k;
      let startAng;
      let stepAng;
      if (allOk) {
        k = Math.min(rem, Math.max(1, Math.floor((2 * Math.PI * radius) / gap)));
        stepAng = (2 * Math.PI) / k;
        startAng = Math.PI / 2;
      } else {
        const arcLen = (((bestLen - 1) * 5 * Math.PI) / 180) * radius;
        k = Math.min(rem, Math.floor(arcLen / gap) + 1);
        const spacing = k > 1 ? Math.min(gap + 20, arcLen / (k - 1)) : 0;
        stepAng = spacing / radius;
        const midAng = ((bestStart + (bestLen - 1) / 2) * 5 * Math.PI) / 180;
        startAng = midAng - ((k - 1) * stepAng) / 2;
      }

      for (let i = 0; i < k; i += 1) {
        const a = startAng + i * stepAng;
        out.push([radius * Math.cos(a), -radius * Math.sin(a)]);
      }
      rem -= k;
    }

    radius += itemWidth + 22;
    ring += 1;
  }

  return out;
}

let controller = null;

export function openMyWidgetSettings(initialTab = 'icons') {
  controller?.openSheet(initialTab);
}

export function syncFloatingWidgetBadge() {
  controller?.syncBadge();
}

export function initFloatingWidget(ctx) {
  if (controller) {
    controller.syncBadge();
    return controller;
  }

  // بارگذاری تنظیمات از localStorage
  const savedCfg = readStorage(STORAGE_CFG, {});
  const cfg = {
    enabled: savedCfg?.enabled === true,
    shape: savedCfg?.shape === 'round' ? 'round' : 'edge',
    size: clamp(Number(savedCfg?.size) || DEFAULT_CFG.size, 42, 84),
    op: clamp(Number(savedCfg?.op) || DEFAULT_CFG.op, 5, 100),
    color: normalizeHex(savedCfg?.color || DEFAULT_CFG.color),
    snap: savedCfg?.snap !== undefined ? Boolean(savedCfg.snap) : DEFAULT_CFG.snap,
    labels: savedCfg?.labels !== undefined ? Boolean(savedCfg.labels) : DEFAULT_CFG.labels,
  };

  const savedSel = readStorage(STORAGE_SEL, null);
  let selectedIds = Array.isArray(savedSel)
    ? savedSel.filter((id) => CATALOG_MAP.has(id)).slice(0, MAX_ITEMS)
    : [...DEFAULT_SELECTED];
  if (!selectedIds.length && savedSel === null) {
    selectedIds = [...DEFAULT_SELECTED];
  }

  const savedPos = readStorage(STORAGE_POS, null);
  const pos = {
    side: savedPos?.side === 'left' ? 'left' : 'right',
    x: typeof savedPos?.x === 'number' ? savedPos.x : null,
    y: typeof savedPos?.y === 'number' ? clamp(savedPos.y, 0.12, 0.78) : 0.54,
  };

  let isOpen = false;
  let sheetOpen = false;
  let sheetTab = 'icons';
  let idleTimer = 0;

  // ایجاد عناصر DOM
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'hcdial';
  btn.className = 'hc-dial';
  btn.setAttribute('aria-label', 'ویجت شناور دسترسی سریع');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="hc-dial-ic" aria-hidden="true">‹</span><em class="hc-dbd" hidden>۰</em>`;

  const overlay = document.createElement('div');
  overlay.id = 'hcdov';
  overlay.className = 'hc-dial-ov';
  overlay.setAttribute('aria-hidden', 'true');

  const sheet = document.createElement('div');
  sheet.id = 'hcdsh';
  sheet.className = 'hc-dsh';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'ویجت من');

  document.body.appendChild(overlay);
  document.body.appendChild(btn);
  document.body.appendChild(sheet);

  const iconSpan = btn.querySelector('.hc-dial-ic');
  const badgeEl = btn.querySelector('.hc-dbd');

  function saveAll() {
    writeStorage(STORAGE_CFG, cfg);
    writeStorage(STORAGE_SEL, selectedIds);
    writeStorage(STORAGE_POS, pos);
  }

  function getUnreadCount() {
    const state = ctx.store.getState();
    const openTasks = (state.teamChat?.tasks || []).filter((t) => !t.done).length;
    return openTasks;
  }

  function syncBadge() {
    const n = getUnreadCount();
    if (badgeEl) {
      badgeEl.textContent = faNumber(n);
      badgeEl.hidden = n <= 0;
    }
    const radialTeamBadge = overlay.querySelector('[data-id="team"] .hc-dbd');
    if (radialTeamBadge) {
      radialTeamBadge.textContent = faNumber(n);
      radialTeamBadge.hidden = n <= 0;
    }
  }

  function wake() {
    btn.classList.remove('is-idle');
    clearTimeout(idleTimer);
    if (!isOpen && !sheetOpen) {
      idleTimer = window.setTimeout(() => {
        if (!isOpen && !sheetOpen) btn.classList.add('is-idle');
      }, 3600);
    }
  }

  function applyThemeVars() {
    const c1 = mixHex(cfg.color, 255, 0.22);
    const c2 = normalizeHex(cfg.color);
    const c3 = mixHex(cfg.color, 0, 0.24);
    const cf = luminance(c2) > 0.56 ? '#2a0d14' : '#fffcf8';
    const iconSize = Math.round(clamp(cfg.size * 0.86, 44, 62));

    const root = document.documentElement;
    root.style.setProperty('--hc-dsz', `${cfg.size}px`);
    root.style.setProperty('--hc-is', `${iconSize}px`);
    root.style.setProperty('--hc-c1', c1);
    root.style.setProperty('--hc-c2', c2);
    root.style.setProperty('--hc-c3', c3);
    root.style.setProperty('--hc-cf', cf);
    root.style.setProperty('--hc-op', String(clamp(cfg.op, 5, 100) / 100));

    btn.hidden = !cfg.enabled;
    btn.classList.toggle('is-edge', cfg.shape === 'edge');
    btn.classList.toggle('is-round', cfg.shape !== 'edge');
    btn.classList.toggle('is-left', pos.side === 'left');
    btn.classList.toggle('is-right', pos.side !== 'left');

    overlay.classList.toggle('no-labels', !cfg.labels);
    updateHandleGlyph();
  }

  function updateHandleGlyph() {
    if (!iconSpan) return;
    if (isOpen) {
      iconSpan.textContent = '✕';
      return;
    }
    if (cfg.shape === 'edge') {
      iconSpan.textContent = pos.side === 'left' ? '›' : '‹';
    } else {
      iconSpan.textContent = '＋';
    }
  }

  function placeButton(animate = false) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const h = cfg.shape === 'edge' ? Math.round(cfg.size * 1.18) : cfg.size;
    const w = cfg.shape === 'edge' ? Math.round(clamp(cfg.size * 0.52, 26, 40)) : cfg.size;
    const minY = 66;
    const maxY = Math.max(minY, vh - h - 86);
    const top = clamp(Math.round(pos.y * vh - h / 2), minY, maxY);

    let left;
    if (cfg.shape === 'edge') {
      left = pos.side === 'left' ? 0 : vw - w;
    } else if (pos.x !== null && !cfg.snap) {
      left = clamp(Math.round(pos.x * vw - w / 2), 8, Math.max(8, vw - w - 8));
    } else {
      left = pos.side === 'left' ? 10 : Math.max(10, vw - w - 10);
    }

    btn.style.transition = animate
      ? 'left 0.28s cubic-bezier(0.22, 1, 0.36, 1), top 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.35s ease, transform 0.22s ease'
      : 'opacity 0.35s ease, transform 0.22s ease';
    btn.style.left = `${left}px`;
    btn.style.top = `${top}px`;
    btn.style.width = `${w}px`;
    btn.style.height = `${h}px`;

    btn.classList.toggle('is-left', pos.side === 'left');
    btn.classList.toggle('is-right', pos.side !== 'left');
    updateHandleGlyph();
  }

  function setDragXY(rawX, rawY) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = btn.getBoundingClientRect();
    const w = rect.width || cfg.size;
    const h = rect.height || cfg.size;
    const left = clamp(rawX, 0, Math.max(0, vw - w));
    const top = clamp(rawY, 62, Math.max(62, vh - h - 76));

    btn.style.left = `${Math.round(left)}px`;
    btn.style.top = `${Math.round(top)}px`;

    const centerX = left + w / 2;
    const centerY = top + h / 2;
    pos.side = centerX < vw / 2 ? 'left' : 'right';
    pos.x = clamp(centerX / vw, 0.04, 0.96);
    pos.y = clamp(centerY / vh, 0.12, 0.82);

    btn.classList.toggle('is-left', pos.side === 'left');
    btn.classList.toggle('is-right', pos.side !== 'left');
    updateHandleGlyph();
  }

  function executeItem(id) {
    switch (id) {
      case 'call':
        ctx.actions.openCallForm();
        break;
      case 'order':
        ctx.actions.openOrderForm();
        break;
      case 'team':
        ctx.actions.openTeamChat();
        break;
      case 'notes':
        ctx.actions.openCustomerNotes?.();
        break;
      case 'flagged':
        ctx.actions.openOrdersFiltered({ onlyFlagged: true });
        break;
      case 'pricing':
        ctx.navigate('accounting');
        break;
      case 'addfile':
        ctx.actions.openExcelImport();
        break;
      case 'bulk':
        ctx.actions.openBulkMessaging();
        break;
      case 'backup':
        ctx.actions.openToolsSection?.('backup');
        break;
      case 'archive':
        ctx.actions.openToolsSection?.('archive');
        break;
      case 'theme':
        ctx.store.update((s) => {
          s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
        });
        break;
      case 'settings':
        ctx.navigate('tools');
        break;
      default:
        break;
    }
  }

  function buildRadialMenu() {
    const ids = [...selectedIds.filter((id) => CATALOG_MAP.has(id)).slice(0, MAX_ITEMS), '__edit'];
    const rect = btn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const pts = layoutRadialArc(ids.length, cx, cy, cfg.size);
    const unread = getUnreadCount();

    overlay.innerHTML = '';
    const frag = document.createDocumentFragment();

    ids.forEach((id, idx) => {
      const meta = id === '__edit' ? { icon: '✏️', label: 'تنظیمات ویجت' } : CATALOG_MAP.get(id);
      if (!meta) return;
      const point = pts[idx] || [0, -90];
      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = id === '__edit' ? 'hc-dpi is-edit' : 'hc-dpi';
      itemBtn.dataset.id = id;
      itemBtn.setAttribute('aria-label', meta.label);

      // تنظیم مختصات از طریق CSSOM (۱۰۰٪ سازگار با CSP سخت‌گیرانه)
      itemBtn.style.left = `${cx.toFixed(1)}px`;
      itemBtn.style.top = `${cy.toFixed(1)}px`;
      itemBtn.style.setProperty('--dx', `${point[0].toFixed(1)}px`);
      itemBtn.style.setProperty('--dy', `${point[1].toFixed(1)}px`);
      itemBtn.style.setProperty('--i', String(idx));

      const iconEl = document.createElement('span');
      iconEl.className = 'hc-dpi-ic';
      iconEl.textContent = meta.icon;
      itemBtn.appendChild(iconEl);

      const labelEl = document.createElement('small');
      labelEl.className = 'hc-dpi-lbl';
      labelEl.textContent = meta.label;
      itemBtn.appendChild(labelEl);

      if (id === 'team') {
        const b = document.createElement('em');
        b.className = 'hc-dbd';
        b.textContent = faNumber(unread);
        b.hidden = unread <= 0;
        itemBtn.appendChild(b);
      }

      frag.appendChild(itemBtn);
    });

    overlay.appendChild(frag);
  }

  function openRadial() {
    if (isOpen) return;
    isOpen = true;
    wake();
    buildRadialMenu();
    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
    overlay.setAttribute('aria-hidden', 'false');
    updateHandleGlyph();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay.classList.add('on');
      });
    });
  }

  function closeRadial() {
    if (!isOpen) return;
    isOpen = false;
    btn.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
    overlay.classList.remove('on');
    overlay.setAttribute('aria-hidden', 'true');
    updateHandleGlyph();
    wake();
  }

  function renderSheet() {
    const selCount = selectedIds.length;
    const isIconsTab = sheetTab === 'icons';

    const iconsBodyHtml = `
      <div class="hc-dnote">
        روی هر آیکون بزنید تا به دایره اضافه یا حذف شود (حداکثر ${faNumber(MAX_ITEMS)} آیکون).
        شمارهٔ روی هر کارت ترتیب نمایش است.
        <span class="pill pill-gold">${faNumber(selCount)} از ${faNumber(MAX_ITEMS)}</span>
      </div>
      <div class="hc-dgrid" role="list">
        ${WIDGET_CATALOG.map((item) => {
          const orderIdx = selectedIds.indexOf(item.id);
          const isSelected = orderIdx >= 0;
          return `
            <button
              type="button"
              class="hc-dt ${isSelected ? 'on' : ''}"
              data-wid="${esc(item.id)}"
              aria-pressed="${isSelected ? 'true' : 'false'}"
            >
              ${isSelected ? `<em class="hc-dt-num">${faNumber(orderIdx + 1)}</em>` : ''}
              <span class="hc-dt-ic" aria-hidden="true">${esc(item.icon)}</span>
              <small class="hc-dt-lbl">${esc(item.label)}</small>
            </button>
          `;
        }).join('')}
      </div>
      <div class="hc-dbt">
        <button type="button" class="btn btn-sm" id="hc-reset-icons">بازگردانی پیش‌فرض آیکون‌ها</button>
        <button type="button" class="btn btn-primary btn-sm" id="hc-done-sheet">ذخیره و بستن</button>
      </div>
    `;

    const styleBodyHtml = `
      <div class="hc-dprev" aria-label="پیش‌نمایش زنده دکمه ویجت">
        <span class="hc-dprev-label">پیش‌نمایش زنده</span>
        <div class="hc-dprev-stage">
          <div class="hc-dprev-btn" id="hc-prev-btn" aria-hidden="true"></div>
        </div>
      </div>

      <div class="hc-dsec">
        <label class="hc-dsec-lbl">شکل دکمه</label>
        <div class="hc-shape-row">
          <button type="button" class="hc-shape-btn ${cfg.shape === 'edge' ? 'on' : ''}" data-shape="edge">
            <span>‹</span>
            <span>فلش کنار صفحه</span>
          </button>
          <button type="button" class="hc-shape-btn ${cfg.shape === 'round' ? 'on' : ''}" data-shape="round">
            <span>＋</span>
            <span>دکمه‌ی گرد</span>
          </button>
        </div>
      </div>

      <div class="hc-dr">
        <label for="hc-size-range">اندازه دکمه</label>
        <input type="range" id="hc-size-range" min="42" max="84" step="1" value="${cfg.size}" />
        <output id="hc-size-val">${faNumber(cfg.size)}</output>
      </div>

      <div class="hc-dr">
        <label for="hc-op-range">شفافیت</label>
        <input type="range" id="hc-op-range" min="5" max="100" step="1" value="${cfg.op}" />
        <output id="hc-op-val">${faNumber(cfg.op)}٪</output>
      </div>

      <div class="hc-dsec">
        <label class="hc-dsec-lbl">رنگ دکمه</label>
        <div class="hc-dsw" id="hc-color-swatches">
          ${COLOR_PRESETS.map(
            (c) => `
              <button
                type="button"
                class="hc-sw ${cfg.color.toLowerCase() === c.hex.toLowerCase() ? 'on' : ''}"
                data-color="${esc(c.hex)}"
                title="${esc(c.name)}"
                aria-label="${esc(c.name)}"
              ></button>
            `
          ).join('')}
          <label class="hc-sw-pick" title="انتخاب رنگ دلخواه">
            <input type="color" id="hc-color-custom" value="${esc(cfg.color)}" aria-label="انتخاب رنگ دلخواه" />
            <span aria-hidden="true">🎨</span>
          </label>
        </div>
      </div>

      <div class="hc-dchecks">
        <label class="hc-dck">
          <input type="checkbox" id="hc-chk-enabled" ${cfg.enabled ? 'checked' : ''} />
          <span>نمایش دکمه شناور روی لبه صفحه</span>
        </label>
        <label class="hc-dck">
          <input type="checkbox" id="hc-chk-snap" ${cfg.snap ? 'checked' : ''} />
          <span>بعد از رها کردن، به نزدیک‌ترین لبه بچسبد</span>
        </label>
        <label class="hc-dck">
          <input type="checkbox" id="hc-chk-labels" ${cfg.labels ? 'checked' : ''} />
          <span>نام زیر آیکون‌ها نشان داده شود</span>
        </label>
      </div>

      <div class="hc-dbt">
        <button type="button" class="btn btn-sm" id="hc-reset-style">بازگردانی پیش‌فرض ظاهر</button>
        <button type="button" class="btn btn-primary btn-sm" id="hc-done-sheet">ذخیره و بستن</button>
      </div>
    `;

    sheet.innerHTML = `
      <div class="hc-dsc">
        <div class="hc-dsc-head">
          <div class="hc-dsc-title">
            <span aria-hidden="true">✨</span>
            <div>
              <h3>ویجت من</h3>
              <p>شخصی‌سازی آیکون‌ها و ظاهر دکمه شناور</p>
            </div>
          </div>
          <button type="button" class="icon-btn hc-dsc-close" id="hc-close-sheet" aria-label="بستن پنجره ویجت من">✕</button>
        </div>

        <div class="hc-dtabs" role="tablist">
          <button type="button" class="hc-dtab ${isIconsTab ? 'on' : ''}" data-wtab="icons" role="tab" aria-selected="${isIconsTab ? 'true' : 'false'}">
            🧩 آیکون‌ها (${faNumber(selCount)})
          </button>
          <button type="button" class="hc-dtab ${!isIconsTab ? 'on' : ''}" data-wtab="style" role="tab" aria-selected="${!isIconsTab ? 'true' : 'false'}">
            🎨 ظاهر
          </button>
        </div>

        <div class="hc-dsc-body">
          ${isIconsTab ? iconsBodyHtml : styleBodyHtml}
        </div>
      </div>
    `;

    // رنگ‌بندی سوییچ‌ها و پیش‌نمایش زنده از طریق CSSOM (CSP-safe)
    sheet.querySelectorAll('.hc-sw[data-color]').forEach((sw) => {
      sw.style.backgroundColor = sw.dataset.color;
    });
    updateLivePreview();
    bindSheetEvents();
  }

  function updateLivePreview() {
    const prev = sheet.querySelector('#hc-prev-btn');
    if (!prev) return;
    const isEdge = cfg.shape === 'edge';
    const w = isEdge ? Math.round(clamp(cfg.size * 0.52, 26, 40)) : cfg.size;
    const h = isEdge ? Math.round(cfg.size * 1.18) : cfg.size;
    const c1 = mixHex(cfg.color, 255, 0.22);
    const c2 = normalizeHex(cfg.color);
    const c3 = mixHex(cfg.color, 0, 0.24);
    const cf = luminance(c2) > 0.56 ? '#2a0d14' : '#fffcf8';

    prev.className = isEdge ? 'hc-dprev-btn is-edge' : 'hc-dprev-btn is-round';
    prev.style.width = `${w}px`;
    prev.style.height = `${h}px`;
    prev.style.opacity = String(clamp(cfg.op, 5, 100) / 100);
    prev.style.background = `linear-gradient(145deg, ${c1}, ${c2} 55%, ${c3})`;
    prev.style.color = cf;
    prev.textContent = isEdge ? (pos.side === 'left' ? '›' : '‹') : '＋';
  }

  function bindSheetEvents() {
    sheet.querySelector('#hc-close-sheet')?.addEventListener('click', () => toggleSheet(false));
    sheet.querySelector('#hc-done-sheet')?.addEventListener('click', () => {
      saveAll();
      toggleSheet(false);
      ctx.toast('تنظیمات «ویجت من» ذخیره شد.', 'ok');
    });

    sheet.querySelectorAll('[data-wtab]').forEach((tBtn) => {
      tBtn.addEventListener('click', () => {
        sheetTab = tBtn.dataset.wtab === 'style' ? 'style' : 'icons';
        renderSheet();
      });
    });

    // تب آیکون‌ها
    sheet.querySelectorAll('.hc-dt[data-wid]').forEach((tile) => {
      tile.addEventListener('click', () => {
        const id = tile.dataset.wid;
        const idx = selectedIds.indexOf(id);
        if (idx >= 0) {
          selectedIds.splice(idx, 1);
        } else {
          if (selectedIds.length >= MAX_ITEMS) {
            ctx.toast(`حداکثر ${faNumber(MAX_ITEMS)} آیکون می‌توانید انتخاب کنید.`, 'warn');
            return;
          }
          selectedIds.push(id);
        }
        saveAll();
        renderSheet();
      });
    });

    sheet.querySelector('#hc-reset-icons')?.addEventListener('click', () => {
      selectedIds = [...DEFAULT_SELECTED];
      saveAll();
      renderSheet();
      ctx.toast('آیکون‌ها به حالت پیش‌فرض برگشت.', 'ok');
    });

    // تب ظاهر
    sheet.querySelectorAll('[data-shape]').forEach((sBtn) => {
      sBtn.addEventListener('click', () => {
        cfg.shape = sBtn.dataset.shape === 'round' ? 'round' : 'edge';
        applyThemeVars();
        placeButton(true);
        saveAll();
        renderSheet();
      });
    });

    const sizeInput = sheet.querySelector('#hc-size-range');
    const sizeOut = sheet.querySelector('#hc-size-val');
    sizeInput?.addEventListener('input', () => {
      cfg.size = clamp(Number(sizeInput.value) || DEFAULT_CFG.size, 42, 84);
      if (sizeOut) sizeOut.textContent = faNumber(cfg.size);
      applyThemeVars();
      placeButton(false);
      updateLivePreview();
      saveAll();
    });

    const opInput = sheet.querySelector('#hc-op-range');
    const opOut = sheet.querySelector('#hc-op-val');
    opInput?.addEventListener('input', () => {
      cfg.op = clamp(Number(opInput.value) || DEFAULT_CFG.op, 5, 100);
      if (opOut) opOut.textContent = `${faNumber(cfg.op)}٪`;
      applyThemeVars();
      updateLivePreview();
      saveAll();
    });

    sheet.querySelectorAll('.hc-sw[data-color]').forEach((sw) => {
      sw.addEventListener('click', () => {
        cfg.color = normalizeHex(sw.dataset.color);
        applyThemeVars();
        saveAll();
        renderSheet();
      });
    });

    const customColor = sheet.querySelector('#hc-color-custom');
    customColor?.addEventListener('input', () => {
      cfg.color = normalizeHex(customColor.value);
      applyThemeVars();
      updateLivePreview();
      saveAll();
    });

    sheet.querySelector('#hc-chk-enabled')?.addEventListener('change', (e) => {
      cfg.enabled = Boolean(e.target.checked);
      applyThemeVars();
      if (cfg.enabled) placeButton(false);
      saveAll();
    });

    sheet.querySelector('#hc-chk-snap')?.addEventListener('change', (e) => {
      cfg.snap = Boolean(e.target.checked);
      if (cfg.snap) placeButton(true);
      saveAll();
    });

    sheet.querySelector('#hc-chk-labels')?.addEventListener('change', (e) => {
      cfg.labels = Boolean(e.target.checked);
      applyThemeVars();
      saveAll();
    });

    sheet.querySelector('#hc-reset-style')?.addEventListener('click', () => {
      Object.assign(cfg, DEFAULT_CFG);
      pos.side = 'right';
      pos.x = null;
      pos.y = 0.54;
      applyThemeVars();
      placeButton(true);
      saveAll();
      renderSheet();
      ctx.toast('ظاهر ویجت به حالت پیش‌فرض برگشت.', 'ok');
    });
  }

  function toggleSheet(open, tabName) {
    if (open) {
      closeRadial();
      if (tabName) sheetTab = tabName;
      sheetOpen = true;
      renderSheet();
      sheet.classList.add('on');
    } else {
      sheetOpen = false;
      sheet.classList.remove('on');
      wake();
    }
  }

  // رویدادهای Overlay و کلیک بیرون
  overlay.addEventListener('click', (e) => {
    const target = e.target.closest('.hc-dpi');
    if (!target) {
      closeRadial();
      return;
    }
    const id = target.dataset.id;
    closeRadial();
    if (id === '__edit') {
      window.setTimeout(() => toggleSheet(true, 'icons'), 180);
    } else {
      window.setTimeout(() => executeItem(id), 190);
    }
  });

  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) toggleSheet(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeRadial();
      toggleSheet(false);
    }
  });

  // رویدادهای Drag، لمس طولانی و کلیک دکمه شناور
  let dragging = false;
  let moved = false;
  let longPressed = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let longPressTimer = 0;

  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    dragging = true;
    moved = false;
    longPressed = false;
    startX = e.clientX;
    startY = e.clientY;
    wake();
    btn.style.transition = 'opacity 0.35s ease';
    const rect = btn.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    longPressTimer = window.setTimeout(() => {
      if (!moved) {
        longPressed = true;
        try {
          navigator.vibrate?.(16);
        } catch {
          // ignore
        }
        toggleSheet(true, 'icons');
      }
    }, 650);
  });

  btn.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 7) {
      moved = true;
      clearTimeout(longPressTimer);
      closeRadial();
    }
    if (moved) {
      setDragXY(origLeft + dx, origTop + dy);
    }
  });

  function onPointerFinish() {
    if (!dragging) return;
    dragging = false;
    clearTimeout(longPressTimer);
    if (moved) {
      if (cfg.shape === 'edge' || cfg.snap) {
        placeButton(true);
      }
      saveAll();
      wake();
    } else if (!longPressed) {
      if (isOpen) closeRadial();
      else openRadial();
    }
  }

  btn.addEventListener('pointerup', onPointerFinish);
  btn.addEventListener('pointercancel', onPointerFinish);

  window.addEventListener('resize', () => {
    closeRadial();
    placeButton(false);
  });

  // راه‌اندازی اولیه
  applyThemeVars();
  placeButton(false);
  syncBadge();
  wake();

  controller = {
    openSheet: (tabName = 'icons') => toggleSheet(true, tabName),
    closeAll: () => {
      closeRadial();
      toggleSheet(false);
    },
    syncBadge,
  };

  return controller;
}
