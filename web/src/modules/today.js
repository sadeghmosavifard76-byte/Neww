/**
 * ماژول «امروز» (میز کار روزانه، چت‌های پرکاربرد، کلیدهای قابل شخصی‌سازی و جابه‌جایی، استعلام فوری و هشدارهای امروز)
 */

import { esc, can, resolveUserDisplayName } from '../core/security.js';
import { daysBetweenJalali } from '../core/jalaliMath.js';
import { faNumber, formatCodeFa, formatToman, todayLongPersian, daysUntilJalaliBirthday, displayJalali, toJalaliISO } from '../core/jalali.js';
import { NAV_ROUTES, TODAY_SHORTCUT_SPECS, TODAY_WS_ROUTE_KEYS } from '../core/navMap.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

let TODAY_STATS_CACHE = { key: '', value: null };

const TODAY_SHORTCUTS_KEY = 'emperor_today_shortcuts_v1';
export const DEFAULT_TODAY_SHORTCUTS = Object.freeze([
  'new-order',
  'new-call',
  'go-packing',
  'foot-pricing',
  'import-excel',
  'bulk-msg',
]);

export function loadTodayShortcuts() {
  try {
    const raw = window.localStorage.getItem(TODAY_SHORTCUTS_KEY);
    if (!raw) return [...DEFAULT_TODAY_SHORTCUTS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TODAY_SHORTCUTS];
    const clean = parsed.filter((k) => typeof k === 'string');
    return clean.length ? clean : [...DEFAULT_TODAY_SHORTCUTS];
  } catch {
    return [...DEFAULT_TODAY_SHORTCUTS];
  }
}

export function saveTodayShortcuts(keys) {
  try {
    window.localStorage.setItem(TODAY_SHORTCUTS_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage quota errors
  }
}

function phoneTail10(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

/** تماس بی‌پاسخ قدیمی‌تر از این تعداد روز دیگر «کار امروز» حساب نمی‌شود */
const MISSED_CALL_MAX_AGE_DAYS = 7;

function isRecentDate(dateStr, todayIso, maxDays = MISSED_CALL_MAX_AGE_DAYS) {
  const d = daysBetweenJalali(dateStr, todayIso);
  return d !== null && d >= 0 && d <= maxDays;
}

export function countUnfollowedMissedPbx(pbxCalls = [], manualCalls = [], todayIso = toJalaliISO()) {
  const calls = Array.isArray(pbxCalls) ? pbxCalls : [];
  if (!calls.length) return [];
  const followIndex = new Map();
  const pushFollow = (tail, c) => {
    if (!tail) return;
    const key = `${String(c?.date || '').trim()} ${String(c?.time || '').trim().padStart(5, '0')}`;
    const ts = Number(c?.ts) || 0;
    const prev = followIndex.get(tail);
    if (!prev || key > prev.key || (ts > 0 && ts > prev.ts)) {
      followIndex.set(tail, { key, ts });
    }
  };
  for (let i = 0; i < calls.length; i += 1) {
    const c = calls[i];
    if (!c) continue;
    if (c.direction !== 'outbound' && c.missed) continue;
    pushFollow(phoneTail10(c.phone), c);
  }
  for (let i = 0; i < (manualCalls || []).length; i += 1) {
    const c = manualCalls[i];
    if (!c || c.missed || c.result === 'بی‌پاسخ' || c.result === 'عدم پاسخ') continue;
    pushFollow(phoneTail10(c.phone), c);
  }
  const out = [];
  for (let i = 0; i < calls.length; i += 1) {
    const c = calls[i];
    if (!c || c.direction === 'outbound' || !c.missed) continue;
    // شماره‌ی داخلی (۳ تا ۷ رقم) یا نامعتبر مشتری نیست؛ تماس‌های قدیمی هم دیگر کار امروز نیستند
    const tail = phoneTail10(c.phone);
    if (!tail || !isRecentDate(c.date, todayIso)) continue;
    const later = followIndex.get(tail);
    if (!later) {
      out.push(c);
      continue;
    }
    const missKey = `${String(c.date || '').trim()} ${String(c.time || '').trim().padStart(5, '0')}`;
    const missTs = Number(c.ts) || 0;
    const followedByTs = missTs > 0 && later.ts > missTs;
    const followedByTime = later.key && missKey && later.key > missKey;
    if (!followedByTs && !followedByTime) out.push(c);
  }
  return out;
}

export function computeTodayStats(state, metaCounts = null, crmData = null) {
  const orders = state.orders || [];
  const calls = state.calls || [];
  const linkOrders = state.linkOrders || [];
  const customers = state.customers || [];
  const pbxCalls = Array.isArray(crmData?.pbxCalls) ? crmData.pbxCalls : [];
  const promises = Array.isArray(crmData?.promises) ? crmData.promises : [];
  const ordersHistoryLoaded = !metaCounts || metaCounts.ordersHistoryLoaded !== false;
  const callsLoaded = !metaCounts || metaCounts.callsLoaded !== false;
  const customersLoaded = !metaCounts || metaCounts.customersLoaded !== false;
  const todayIso = toJalaliISO();
  const nowDate = new Date();
  const endOfTodayMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 23, 59, 59, 999).getTime();
  const key = `${state.rev}|${state.updatedAt}|${orders.length}|${calls.length}|${pbxCalls.length}|${promises.length}|${linkOrders.length}|${customers.length}|${ordersHistoryLoaded ? 1 : 0}|${callsLoaded ? 1 : 0}|${customersLoaded ? 1 : 0}|${todayIso}`;
  if (TODAY_STATS_CACHE.value && TODAY_STATS_CACHE.key === key) {
    return TODAY_STATS_CACHE.value;
  }

  let activeCount = ordersHistoryLoaded ? 0 : metaCounts?.historyActiveCount || 0;
  let unshippedCount = 0;
  let unshippedTotal = 0;
  let unnotifiedBarcodesCount = 0;
  let totalSales = ordersHistoryLoaded ? 0 : metaCounts?.historySales || 0;
  const topUnshipped = [];

  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    if (o.archived) continue;
    activeCount += 1;
    const amt = Number(o.amount) || 0;
    if (o.status !== 'cancelled') totalSales += amt;
    if (o.status === 'pending' || o.status === 'packing') {
      unshippedCount += 1;
      unshippedTotal += amt;
      if (topUnshipped.length < 2) topUnshipped.push(o);
    }
    if (Array.isArray(o.parcels) && o.parcels.length > 0) {
      for (let p = 0; p < o.parcels.length; p += 1) {
        if (o.parcels[p]?.barcode && !o.parcels[p]?.notified) unnotifiedBarcodesCount += 1;
      }
    } else if (o.barcode && !o.barcodeNotified) {
      unnotifiedBarcodesCount += 1;
    }
  }

  let openFollowUpsCount = 0;
  let topFollowUps = [];
  if (callsLoaded) {
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c.followUpDone && ((c.followUpDate && c.followUpDate <= todayIso) || (c.missed && (!c.date || (c.date <= todayIso && isRecentDate(c.date, todayIso)))))) {
        openFollowUpsCount += 1;
        if (topFollowUps.length < 2) topFollowUps.push(c);
      }
    }
  } else {
    openFollowUpsCount = metaCounts?.openFollowUpsCount || 0;
    topFollowUps = Array.isArray(metaCounts?.topFollowUps) ? metaCounts.topFollowUps : [];
  }

  const unfollowedPbxMissed = countUnfollowedMissedPbx(pbxCalls, calls, todayIso);
  const unfollowedPbxCount = unfollowedPbxMissed.length;
  openFollowUpsCount += unfollowedPbxCount;

  const duePromises = promises.filter((pr) => pr && !pr.doneAt && Number(pr.dueAt) > 0 && Number(pr.dueAt) <= endOfTodayMs);
  openFollowUpsCount += duePromises.length;

  let newLinkOrdersCount = 0;
  for (let i = 0; i < linkOrders.length; i += 1) {
    if (linkOrders[i].status === 'new') newLinkOrdersCount += 1;
  }

  let upcomingBirthdays = [];
  if (customersLoaded) {
    for (let i = 0; i < customers.length; i += 1) {
      const c = customers[i];
      if (c.archived || !c.birthday) continue;
      const daysLeft = daysUntilJalaliBirthday(c.birthday);
      if (daysLeft !== null && daysLeft <= 7) {
        upcomingBirthdays.push({ ...c, daysLeft });
      }
    }
    upcomingBirthdays.sort((a, b) => a.daysLeft - b.daysLeft);
  } else if (metaCounts?.bdaysDate === todayIso && Array.isArray(metaCounts.upcomingBirthdays)) {
    upcomingBirthdays = metaCounts.upcomingBirthdays;
  }

  const value = {
    activeCount,
    unshippedCount,
    unshippedTotal,
    unnotifiedBarcodesCount,
    totalSales,
    topUnshipped,
    openFollowUpsCount,
    unfollowedPbxCount,
    unfollowedPbxMissed: unfollowedPbxMissed.slice(0, 3),
    duePromisesCount: duePromises.length,
    topFollowUps,
    newLinkOrdersCount,
    upcomingBirthdays,
    topBirthdays: upcomingBirthdays.slice(0, 2),
  };
  TODAY_STATS_CACHE = { key, value };
  return value;
}

function openTodayShortcutsEditor(catalog, onChanged) {
  const buildEditorHtml = () => {
    const selected = loadTodayShortcuts().filter((k) => catalog.some((c) => c.key === k));
    const selSet = new Set(selected);
    const activeItems = selected.map((k) => catalog.find((c) => c.key === k)).filter(Boolean);
    const inactiveItems = catalog.filter((c) => !selSet.has(c.key));
    return {
      selected,
      html: `
        <div class="today-sc-editor stack">
          <p class="small muted">ترتیب نمایش کلیدهای سریع صفحه امروز را با فلش‌ها جابه‌جا کنید یا کلیدهای جدید اضافه/حذف نمایید.</p>
          <div class="today-sc-section">
            <div class="toolbar justify-between">
              <strong class="small">⭐ کلیدهای فعال (${faNumber(activeItems.length)})</strong>
              <button type="button" class="btn btn-ghost btn-xs" id="tsc-reset">↺ پیش‌فرض</button>
            </div>
            <div class="stack gap-xs mt-1" id="tsc-active-list">
              ${
                activeItems.length
                  ? activeItems
                      .map(
                        (item, idx) => `
                    <div class="today-sc-row" data-tsc-key="${esc(item.key)}">
                      <div class="today-sc-info">
                        <span class="today-sc-ic" aria-hidden="true">${item.icon}</span>
                        <strong>${esc(item.label)}</strong>
                      </div>
                      <div class="today-sc-controls">
                        <button type="button" class="btn btn-xs" data-tsc-up="${esc(item.key)}" ${idx === 0 ? 'disabled' : ''} aria-label="انتقال به بالا">▲</button>
                        <button type="button" class="btn btn-xs" data-tsc-down="${esc(item.key)}" ${idx === activeItems.length - 1 ? 'disabled' : ''} aria-label="انتقال به پایین">▼</button>
                        <button type="button" class="btn btn-xs btn-danger" data-tsc-remove="${esc(item.key)}" aria-label="حذف از صفحه امروز">✕</button>
                      </div>
                    </div>`
                      )
                      .join('')
                  : '<p class="small muted">هیچ کلیدی فعال نیست؛ از فهرست پایین اضافه کنید.</p>'
              }
            </div>
          </div>

          ${
            inactiveItems.length
              ? `<div class="today-sc-section">
                  <strong class="small">＋ افزودن کلید جدید به صفحه امروز</strong>
                  <div class="today-sc-add-grid mt-1">
                    ${inactiveItems
                      .map(
                        (item) => `
                      <button type="button" class="btn btn-sm today-sc-add-btn" data-tsc-add="${esc(item.key)}">
                        <span aria-hidden="true">${item.icon}</span>
                        <span>${esc(item.label)}</span>
                        <span class="muted">＋</span>
                      </button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }

          <div class="toolbar justify-end mt-2">
            <button type="button" class="btn btn-primary btn-sm" id="tsc-done">✔ ذخیره و بستن</button>
          </div>
        </div>
      `,
    };
  };

  const initial = buildEditorHtml();
  openDialog({
    title: '✏️ چینش و تغییر کلیدهای صفحه امروز',
    bottomSheet: true,
    html: initial.html,
    onMount(body, close) {
      const bind = (selected) => {
        const rerender = () => {
          const next = buildEditorHtml();
          body.innerHTML = next.html;
          bind(next.selected);
        };
        const updateOrder = (nextList) => {
          saveTodayShortcuts(nextList);
          onChanged?.();
          rerender();
        };
        body.querySelectorAll('[data-tsc-up]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscUp;
            const list = [...selected];
            const idx = list.indexOf(key);
            if (idx > 0) {
              [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
              updateOrder(list);
            }
          });
        });
        body.querySelectorAll('[data-tsc-down]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscDown;
            const list = [...selected];
            const idx = list.indexOf(key);
            if (idx >= 0 && idx < list.length - 1) {
              [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
              updateOrder(list);
            }
          });
        });
        body.querySelectorAll('[data-tsc-remove]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscRemove;
            const nextList = selected.filter((k) => k !== key);
            if (!nextList.length) {
              showToast('حداقل یک کلید سریع باید در صفحه امروز بماند.', 'warn');
              return;
            }
            updateOrder(nextList);
          });
        });
        body.querySelectorAll('[data-tsc-add]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.tscAdd;
            if (!selected.includes(key)) {
              updateOrder([...selected, key]);
            }
          });
        });
        body.querySelector('#tsc-reset')?.addEventListener('click', () => {
          saveTodayShortcuts([...DEFAULT_TODAY_SHORTCUTS]);
          onChanged?.();
          showToast('چیدمان کلیدهای صفحه امروز به حالت پیش‌فرض برگشت.', 'ok');
          rerender();
        });
        body.querySelector('#tsc-done')?.addEventListener('click', () => {
          close();
          showToast('چیدمان کلیدهای صفحه امروز ذخیره شد.', 'ok');
        });
      };
      bind(initial.selected);
    },
  });
}

function today3dSvgDefs() {
  return `
    <svg class="emp-svg-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="empGold3d" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#fff4c8" />
          <stop offset="36%" stop-color="#ebd089" />
          <stop offset="72%" stop-color="#c99f49" />
          <stop offset="100%" stop-color="#8b621a" />
        </linearGradient>
        <linearGradient id="empGoldSide" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#d7ae5a" />
          <stop offset="100%" stop-color="#7c5414" />
        </linearGradient>
        <linearGradient id="empBoxTop" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#f2cd91" />
          <stop offset="100%" stop-color="#d39e54" />
        </linearGradient>
        <linearGradient id="empBoxFront" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#dfac63" />
          <stop offset="100%" stop-color="#a87032" />
        </linearGradient>
        <linearGradient id="empBoxSide" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#bc8542" />
          <stop offset="100%" stop-color="#8a5923" />
        </linearGradient>
        <linearGradient id="empExcelGreen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#3bb66b" />
          <stop offset="55%" stop-color="#1e8449" />
          <stop offset="100%" stop-color="#11552e" />
        </linearGradient>
      </defs>
    </svg>
  `;
}

function today3dIcon(name) {
  switch (name) {
    case 'crown':
      return '<svg class="emp-ic-3d" viewBox="0 0 28 24" aria-hidden="true"><path fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.7" d="M3 18 1.5 6.5l6.3 4.8L14 3l6.2 8.3 6.3-4.8L25 18H3Zm1 2.2h20v2.1H4v-2.1Z"/><circle cx="14" cy="2.6" r="1.5" fill="#fff4c8"/><circle cx="1.8" cy="6.2" r="1.3" fill="#fff4c8"/><circle cx="26.2" cy="6.2" r="1.3" fill="#fff4c8"/></svg>';
    case 'wallet':
      return '<svg class="emp-ic-3d" viewBox="0 0 36 32" aria-hidden="true"><path fill="url(#empGoldSide)" d="M7 6.5 26 2.5a2 2 0 0 1 2.3 1.5l.7 3H7V6.5Z"/><rect x="3" y="7" width="28" height="21" rx="4.5" fill="url(#empGold3d)" stroke="#7c5414" stroke-width="0.8"/><path fill="rgba(255,252,235,0.42)" d="M6 8.2h22c.8 0 1.4.4 1.4.9s-.6.9-1.4.9H6c-.8 0-1.4-.4-1.4-.9s.6-.9 1.4-.9Z"/><rect x="22" y="14" width="11" height="7" rx="3.2" fill="#f7df9d" stroke="#7c5414" stroke-width="0.9"/><circle cx="26.2" cy="17.5" r="1.8" fill="#54061a"/></svg>';
    case 'bars':
      return '<svg class="emp-ic-3d" viewBox="0 0 34 32" aria-hidden="true"><rect x="4" y="17" width="6.5" height="11" rx="2" fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.8"/><rect x="13.5" y="11" width="6.5" height="17" rx="2" fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.8"/><rect x="23" y="4.5" width="6.5" height="23.5" rx="2" fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.8"/></svg>';
    case 'bubble':
      return '<svg class="emp-ic-3d" viewBox="0 0 36 32" aria-hidden="true"><path fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.9" d="M18 4C9.7 4 3 9.2 3 15.6c0 3.3 1.8 6.2 4.7 8.3l-1.5 4.9 5.5-2.6c1.9.6 4.1 1 6.3 1 8.3 0 15-5.2 15-11.6S26.3 4 18 4Z"/><circle cx="12.5" cy="15.5" r="1.7" fill="#54061a"/><circle cx="18" cy="15.5" r="1.7" fill="#54061a"/><circle cx="23.5" cy="15.5" r="1.7" fill="#54061a"/></svg>';
    case 'phone':
      return '<svg class="emp-ic-3d" viewBox="0 0 32 32" aria-hidden="true"><path fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.9" d="M9.6 4.2c.8-.5 1.9-.3 2.5.4l2.7 3.3c.6.7.6 1.7 0 2.4l-1.8 2a15.3 15.3 0 0 0 6.7 6.7l2-1.8c.7-.6 1.7-.6 2.4 0l3.3 2.7c.8.6 1 1.7.4 2.5l-1.9 2.7c-.9 1.2-2.4 1.8-3.9 1.5-4.7-.9-9.5-3.9-13.2-7.6-3.7-3.7-6.7-8.5-7.6-13.2-.3-1.5.3-3 1.5-3.9l2.9-1.7Z"/></svg>';
    case 'plus':
      return '<svg class="emp-ic-3d" viewBox="0 0 28 28" aria-hidden="true"><path fill="#2d050f" d="M14 5.5a1.6 1.6 0 0 1 1.6 1.6v5.3h5.3a1.6 1.6 0 1 1 0 3.2h-5.3v5.3a1.6 1.6 0 1 1-3.2 0v-5.3H7.1a1.6 1.6 0 1 1 0-3.2h5.3V7.1A1.6 1.6 0 0 1 14 5.5Z"/></svg>';
    case 'box':
      return '<svg class="emp-ic-3d" viewBox="0 0 36 34" aria-hidden="true"><polygon points="18,3 32,10 18,17 4,10" fill="url(#empBoxTop)" stroke="#8c5a24" stroke-width="0.7"/><polygon points="4,10 18,17 18,31 4,24" fill="url(#empBoxFront)" stroke="#8c5a24" stroke-width="0.7"/><polygon points="32,10 18,17 18,31 32,24" fill="url(#empBoxSide)" stroke="#8c5a24" stroke-width="0.7"/><polygon points="11.5,6.3 25.5,13.3 22.8,14.7 8.8,7.7" fill="#fff2ce" opacity="0.75"/></svg>';
    case 'excel':
      return '<svg class="emp-ic-3d" viewBox="0 0 34 34" aria-hidden="true"><rect x="12" y="5" width="18" height="24" rx="2.8" fill="#186e3c" stroke="#0d4a26" stroke-width="0.8"/><path stroke="#b6ecc8" stroke-width="1.3" d="M15 11h12M15 16h12M15 21h12M21 8v18"/><rect x="4" y="7" width="16" height="20" rx="2.8" fill="url(#empExcelGreen)" stroke="#0d4a26" stroke-width="0.8"/><path fill="#fff" d="M9.1 12.2h2l1.6 3.1 1.6-3.1h2l-2.5 4.7 2.7 4.9h-2.1l-1.7-3.3-1.7 3.3H8.9l2.7-4.9-2.5-4.7Z"/></svg>';
    case 'search':
      return '<svg class="emp-ic-search" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="m15.5 15.5 4.8 4.8"/></svg>';
    case 'headset':
      return '<svg class="emp-ic-3d" viewBox="0 0 32 32" aria-hidden="true"><path fill="none" stroke="url(#empGold3d)" stroke-width="2.6" stroke-linecap="round" d="M6 16a10 10 0 0 1 20 0"/><rect x="4" y="15" width="5" height="9" rx="2.5" fill="url(#empGold3d)"/><rect x="23" y="15" width="5" height="9" rx="2.5" fill="url(#empGold3d)"/><path fill="none" stroke="url(#empGold3d)" stroke-width="2" stroke-linecap="round" d="M25 24c0 2.5-2.5 3.8-6 3.8h-2"/></svg>';
    case 'team':
      return '<svg class="emp-ic-3d" viewBox="0 0 34 32" aria-hidden="true"><circle cx="17" cy="10.5" r="4.2" fill="#2b060e"/><circle cx="8.5" cy="12.8" r="3.1" fill="#2b060e" opacity="0.82"/><circle cx="25.5" cy="12.8" r="3.1" fill="#2b060e" opacity="0.82"/><path fill="#2b060e" d="M9.5 25c0-4 3.4-6.8 7.5-6.8s7.5 2.8 7.5 6.8H9.5Z"/><path fill="#2b060e" opacity="0.8" d="M3 25c0-3 2.3-5.2 5.4-5.2 1 0 1.9.2 2.7.6-1.6 1.2-2.6 2.9-2.6 4.6H3ZM22.9 20.4c.8-.4 1.7-.6 2.7-.6 3.1 0 5.4 2.2 5.4 5.2h-5.5c0-1.7-1-3.4-2.6-4.6Z"/></svg>';
    case 'ruler':
      return '<svg class="emp-ic-3d" viewBox="0 0 34 34" aria-hidden="true"><rect x="6" y="4" width="22" height="26" rx="4" transform="rotate(-14 17 17)" fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.8"/><path stroke="#54061a" stroke-width="1.6" stroke-linecap="round" d="M11 11.5h4M12 16h5.5M13 20.5h4"/></svg>';
    case 'post':
      return '<svg class="emp-ic-3d" viewBox="0 0 34 34" aria-hidden="true"><rect x="5" y="7" width="24" height="20" rx="4" fill="url(#empGold3d)" stroke="#8b621a" stroke-width="0.8"/><path fill="none" stroke="#54061a" stroke-width="1.8" stroke-linejoin="round" d="m6.5 9.5 10.5 8 10.5-8"/></svg>';
    default:
      return '';
  }
}

export function renderTodayView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
  const canOrders = can(role, 'orders.view');
  const canCreateOrder = can(role, 'orders.create');
  const canImportExcel = can(role, 'o.import');
  const canImportReceipt = can(role, 'parcels.import');
  const canLinks = can(role, 'o.review') || canCreateOrder;
  const canPacking = can(role, 'packing.view');
  const canParcels = can(role, 'parcels.view');
  const canCustomers = can(role, 'customers.view');
  const canCrm = can(role, 'crm.view');
  const canCrmCreate = can(role, 'crm.create');
  const canMsg = can(role, 'orders.message') || can(role, 'o.sms');
  const canAnalytics = can(role, 'analytics.view');
  const canAccounting = can(role, 'accounting.view');
  const canChat = can(role, 'chat.use');

  const metaCounts = ctx.store.getMetaCounts?.() || null;
  const {
    activeCount,
    unshippedCount,
    unshippedTotal,
    unnotifiedBarcodesCount,
    totalSales,
    topUnshipped,
    openFollowUpsCount,
    topFollowUps,
    newLinkOrdersCount,
    upcomingBirthdays,
    topBirthdays,
  } = computeTodayStats(state, metaCounts);

  const openSupport = metaCounts
    ? Number(metaCounts.openSupport || 0)
    : (state.supportChat?.threads || []).filter((t) => !t.resolved).length;
  const openTasks = metaCounts
    ? Number(metaCounts.openTasks || 0)
    : (state.teamChat?.tasks || []).filter((t) => !t.done).length;

  // فهرست کامل کلیدهای سریع قابل انتخاب و جابه‌جایی صفحه امروز از navMap.js
  const shortcutCatalog = TODAY_SHORTCUT_SPECS.map((sp) => {
    const r = sp.route ? NAV_ROUTES[sp.route] : null;
    const permOk = sp.perm
      ? can(role, sp.perm)
      : sp.anyPerms
        ? sp.anyPerms.some((p) => can(role, p))
        : r
          ? can(role, r.permission)
          : true;
    const labelBase = sp.label || r?.title || '';
    const label = sp.badgeFn ? `${labelBase} (${faNumber(unshippedCount)})` : labelBase;
    return {
      key: sp.key,
      icon: sp.icon || r?.icon || '•',
      svgIcon: today3dIcon(sp.icon3d),
      label,
      accent: Boolean(sp.accent),
      ok: permOk,
    };
  }).filter((it) => it.ok);

  const savedOrder = loadTodayShortcuts();
  const catalogByKey = new Map(shortcutCatalog.map((it) => [it.key, it]));
  let activeShortcuts = savedOrder.map((k) => catalogByKey.get(k)).filter(Boolean);
  if (!activeShortcuts.length) {
    activeShortcuts = shortcutCatalog.slice(0, 4);
  }

  const quickTiles = activeShortcuts.map(
    (it) =>
      `<button type="button" class="quick-tile ${it.accent ? 'accent' : ''}" data-today-act="${esc(it.key)}"><span class="quick-tile-ic" aria-hidden="true">${it.svgIcon || it.icon}</span><span class="quick-tile-lbl">${esc(it.label)}</span></button>`
  );

  const wsPills = TODAY_WS_ROUTE_KEYS
    .map((rk) => NAV_ROUTES[rk])
    .filter((r) => r && can(role, r.permission))
    .map((r) => `<button type="button" class="ws-link-pill" data-today-act="go-${r.id}">${r.icon} ${r.title}</button>`);

  root.innerHTML = `
    ${today3dSvgDefs()}
    <section class="hero-banner today-hero today-hero-compact">
      <div class="today-hero-copy">
        <h2>سلام ${esc(resolveUserDisplayName(state))} <span class="today-hero-crown" aria-hidden="true">${today3dIcon('crown')}</span></h2>
        <p>${esc(todayLongPersian())} · ${faNumber(unshippedCount)} ارسال‌نشده</p>
      </div>
      ${
        newLinkOrdersCount && canLinks
          ? `<button type="button" class="btn btn-gold btn-sm" data-today-act="open-links">🔗 ${faNumber(newLinkOrdersCount)} لینک جدید</button>`
          : ''
      }
    </section>

    ${
      canCustomers || canOrders || canCrm
        ? `<section class="today-lookup-bar" aria-label="جستجوی مادر کل برنامه">
            <div class="phone-lookup-row">
              <div class="today-lookup-pill">
                <span class="today-lookup-ic" aria-hidden="true">${today3dIcon('search')}</span>
                <input
                  type="search"
                  class="input flex-1"
                  id="today-phone-lookup"
                  placeholder="جستجو در کل اپ (نام، شماره، سفارش، بارکد، یادداشت)..."
                  autocomplete="off"
                />
              </div>
              <button type="button" class="btn btn-primary btn-sm" id="today-phone-lookup-clear" hidden>پاک</button>
            </div>
            <div class="chip-bar today-gs-chips" id="today-gs-chips" hidden role="group" aria-label="فیلتر موضوع جستجو">
              <button type="button" class="chip active" data-tgs-flt="all">همه</button>
              ${canCustomers ? '<button type="button" class="chip" data-tgs-flt="customer">مشتری</button>' : ''}
              ${canOrders ? '<button type="button" class="chip" data-tgs-flt="order">سفارش</button>' : ''}
              ${canCrm ? '<button type="button" class="chip" data-tgs-flt="call">تماس</button>' : ''}
              <button type="button" class="chip" data-tgs-flt="note">یادداشت</button>
              <button type="button" class="chip" data-tgs-flt="section">بخش‌ها</button>
            </div>
            <div id="today-phone-lookup-results"></div>
          </section>`
        : ''
    }

    <section class="kpi-grid acc-kpi-2x2 today-kpi-grid today-kpi-compact">
      ${
        canAnalytics
          ? `<button type="button" class="kpi-card hero-kpi" data-today-act="go-analytics">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('wallet')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">فروش فعال</span>
                <strong class="kpi-value toman-amt">${formatToman(totalSales)}</strong>
                <span class="kpi-sub">${faNumber(activeCount)} سفارش</span>
              </span>
            </button>`
          : `<div class="kpi-card hero-kpi">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('wallet')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">فروش فعال</span>
                <strong class="kpi-value toman-amt">${formatToman(totalSales)}</strong>
                <span class="kpi-sub">${faNumber(activeCount)} سفارش</span>
              </span>
            </div>`
      }

      ${
        canPacking
          ? `<button type="button" class="kpi-card warn" data-today-act="go-packing">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('bars')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">ارسال‌نشده</span>
                <strong class="kpi-value">${faNumber(unshippedCount)}</strong>
                <span class="kpi-sub toman-amt">${formatToman(unshippedTotal)}</span>
              </span>
            </button>`
          : `<div class="kpi-card warn">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('bars')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">ارسال‌نشده</span>
                <strong class="kpi-value">${faNumber(unshippedCount)}</strong>
                <span class="kpi-sub toman-amt">${formatToman(unshippedTotal)}</span>
              </span>
            </div>`
      }

      ${
        canMsg
          ? `<button type="button" class="kpi-card info" data-today-act="notify-barcodes">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('bubble')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">بارکد منتظر پیام</span>
                <strong class="kpi-value">${faNumber(unnotifiedBarcodesCount)}</strong>
                <span class="kpi-sub">صف پیامک بارکد</span>
              </span>
            </button>`
          : ''
      }

      ${
        canCrm
          ? `<button type="button" class="kpi-card bad" data-today-act="go-crm">
              <span class="kpi-ic-3d" aria-hidden="true">${today3dIcon('phone')}</span>
              <span class="kpi-copy-3d">
                <span class="kpi-label">پیگیری و تماس</span>
                <strong class="kpi-value" id="today-kpi-followups-val">${faNumber(openFollowUpsCount)}</strong>
                <span class="kpi-sub">صف تماس امروز</span>
              </span>
            </button>`
          : ''
      }
    </section>

    ${
      quickTiles.length
        ? `<section class="today-shortcuts-wrap" aria-label="کلیدهای سریع قابل شخصی‌سازی">
            <div class="today-shortcuts-head">
              <strong>⚡ کلیدهای سریع من</strong>
              <button type="button" class="btn btn-soft btn-xs" id="today-edit-shortcuts">✏️ چینش و تغییر</button>
            </div>
            <div class="quick-tiles quick-tiles-2x2">
              ${quickTiles.join('')}
            </div>
          </section>`
        : ''
    }

    ${
      wsPills.length
        ? `<section class="ws-link-strip" aria-label="بخش‌های مرتبط">
            ${wsPills.join('')}
          </section>`
        : ''
    }

    <div class="two-col today-lists">
      ${
        canOrders
          ? `<details class="panel today-list-panel od-acc" ${topUnshipped.length ? 'open' : ''}>
              <summary class="panel-header">
                <h3>📦 سفارش‌های فوری (${faNumber(unshippedCount)})</h3>
                <button type="button" class="btn btn-sm btn-soft" data-today-act="go-orders">همه سفارش‌ها</button>
              </summary>
              <div class="mt-2">
                ${
                  topUnshipped.length
                    ? `<div class="stack gap-xs">
                        ${topUnshipped
                          .map(
                            (o) => `
                          <div class="order-card compact-row">
                            <div class="order-card-top">
                              <div class="min-w-0">
                                <strong>#${formatCodeFa(o.code)} · ${esc(o.customerName)}</strong>
                                <div class="muted small">${esc(o.product)} · ${displayJalali(o.date)}</div>
                              </div>
                              <button type="button" class="btn btn-sm btn-soft" data-today-open-order="${esc(o.id)}">جزئیات</button>
                            </div>
                          </div>`
                          )
                          .join('')}
                      </div>`
                    : `<p class="muted small">🎉 همه سفارش‌های فعال ارسال شده‌اند.</p>`
                }
              </div>
            </details>`
          : ''
      }

      ${
        canCrm || canCustomers
          ? `<details class="panel today-list-panel od-acc" ${topBirthdays.length || topFollowUps.length ? 'open' : ''}>
              <summary class="panel-header">
                <h3 id="today-bday-followups-title">🎂 تولدها و پیگیری‌های امروز</h3>
                ${canCrm ? '<button type="button" class="btn btn-sm btn-soft" data-today-act="go-crm">ارتباط با مشتری</button>' : ''}
              </summary>
              <div class="stack gap-xs mt-2">
                <div id="today-pbx-missed-slot" class="stack gap-xs"></div>
                ${
                  topBirthdays.length
                    ? topBirthdays
                        .map(
                          (c) => `
                      <div class="order-card compact-row">
                        <div class="order-card-top">
                          <div class="min-w-0">
                            <strong>🎂 ${esc(c.name)}</strong>
                            <div class="small muted">${c.daysLeft === 0 ? 'امروز تولدش است!' : `${faNumber(c.daysLeft)} روز دیگر`}</div>
                          </div>
                          ${canMsg ? `<button type="button" class="btn btn-sm btn-gold" data-today-bday="${esc(c.id)}">تبریک</button>` : ''}
                        </div>
                      </div>`
                        )
                        .join('')
                    : ''
                }
                ${
                  canCrm && topFollowUps.length
                    ? topFollowUps
                        .map(
                          (call) => `
                      <div class="order-card compact-row">
                        <div class="order-card-top">
                          <div class="min-w-0">
                            <strong>☎️ ${esc(call.customerName)}</strong>
                            <div class="small muted">${esc(call.topic)}</div>
                          </div>
                          ${canCrmCreate ? `<button type="button" class="btn btn-sm btn-primary" data-today-done-call="${esc(call.id)}">✔ انجام شد</button>` : ''}
                        </div>
                      </div>`
                        )
                        .join('')
                    : ''
                }
                ${
                  !topBirthdays.length && !(canCrm && topFollowUps.length)
                    ? '<p class="muted small" id="today-no-followups-hint">تولد یا پیگیری باز برای امروز ثبت نشده است.</p>'
                    : ''
                }
              </div>
            </details>`
          : ''
      }
    </div>

    ${
      canChat
        ? `<section class="today-chat-strip" aria-label="چت کارشناس و گروه تیم">
            <button type="button" class="today-chat-card is-support" id="today-open-support-chat">
              <span class="today-chat-ic" aria-hidden="true">${today3dIcon('headset')}</span>
              <span class="today-chat-copy">
                <strong>چت کارشناس و پشتیبانی</strong>
                <small>پاسخگویی سریع به مشتری‌ها</small>
              </span>
              ${openSupport > 0 ? `<span class="today-chat-badge">${faNumber(openSupport)}</span>` : '<span class="today-chat-arrow" aria-hidden="true">‹</span>'}
            </button>
            <button type="button" class="today-chat-card is-team" id="today-open-team-chat">
              <span class="today-chat-ic" aria-hidden="true">${today3dIcon('team')}</span>
              <span class="today-chat-copy">
                <strong>چت تیم و گروه</strong>
                <small>گفتگوی همکاران و کارها</small>
              </span>
              ${openTasks > 0 ? `<span class="today-chat-badge is-gold">${faNumber(openTasks)}</span>` : '<span class="today-chat-arrow" aria-hidden="true">‹</span>'}
            </button>
          </section>`
        : ''
    }

    ${
      canCrm || canOrders || canAccounting
        ? `<section class="panel today-list-panel" id="today-reminders-section" aria-label="یادآورها و سررسیدهای اقساط">
            <div class="panel-header">
              <h3>⏰ یادآورها و سررسیدهای اقساط <span class="pill pill-muted" id="today-rem-badge">...</span></h3>
              <div class="toolbar gap-xs">
                ${canCrmCreate || canAccounting ? '<button type="button" class="btn btn-sm btn-gold" id="today-new-rem">＋ یادآور جدید</button>' : ''}
                ${canAccounting ? '<button type="button" class="btn btn-sm btn-soft" data-today-act="go-accounting">حسابداری</button>' : ''}
              </div>
            </div>
            <div class="mt-2" id="today-reminders-body">
              <div class="inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بررسی سررسیدها...' })}</div>
            </div>
          </section>`
        : ''
    }`;

  root.querySelector('#today-open-support-chat')?.addEventListener('click', () => {
    ctx.actions.openSupportChat?.();
  });
  root.querySelector('#today-open-team-chat')?.addEventListener('click', () => {
    ctx.actions.openTeamChat?.();
  });

  root.querySelector('#today-edit-shortcuts')?.addEventListener('click', () => {
    openTodayShortcutsEditor(shortcutCatalog, () => renderTodayView(root, ctx));
  });

  root.querySelector('#today-new-rem')?.addEventListener('click', () => {
    import('./remindersModal.js')
      .then((m) =>
        m.openNewCustomReminderModal({
          actor: state.settings.operatorName || 'کاربر',
          onSaved: () => hydrateTodayRemindersPanel(root, ctx),
        })
      )
      .catch(() => showToast('خطا در باز کردن فرم یادآور جدید.', 'bad'));
  });

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'new-call') ctx.actions.openCallForm?.();
      else if (act === 'foot-pricing') ctx.actions.openFootPricing?.('foot');
      else if (act === 'support-chat') ctx.actions.openSupportChat?.();
      else if (act === 'team-chat') ctx.actions.openTeamChat?.();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
      else if (act === 'import-receipt') ctx.actions.openReceiptImport?.();
      else if (act === 'bulk-msg') ctx.actions.openBulkMessaging?.();
      else if (act === 'go-packing') ctx.navigate('packing');
      else if (act === 'go-orders') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({}) : ctx.navigate('orders');
      else if (act === 'go-parcels') ctx.navigate('parcels');
      else if (act === 'go-customers') ctx.navigate('customers');
      else if (act === 'go-accounting') ctx.navigate('accounting');
      else if (act === 'go-crm') ctx.navigate('crm');
      else if (act === 'go-analytics') ctx.navigate('analytics');
      else if (act === 'open-links') ctx.actions.openLinkOrdersModal();
      else if (act === 'notify-barcodes') ctx.actions.openBarcodeQueue();
    });
  });

  // استعلام زنده شماره و پروفایل مشتری روی میز کار امروز
  const lookupInput = root.querySelector('#today-phone-lookup');
  const lookupResults = root.querySelector('#today-phone-lookup-results');
  const lookupClear = root.querySelector('#today-phone-lookup-clear');
  if (lookupInput && lookupResults) {
    let gsModPromise = null;
    let lookupTimer = null;
    let activeGsFilter = 'all';
    const gsChips = root.querySelector('#today-gs-chips');
    const runLookup = async () => {
      const val = lookupInput.value.trim();
      if (lookupClear) lookupClear.hidden = !val;
      if (gsChips) gsChips.hidden = !val;
      if (!val) {
        lookupResults.innerHTML = '';
        return;
      }
      if (!gsModPromise) {
        gsModPromise = Promise.all([
          import('../ui/globalSearch.js'),
          ctx.store.ensureSectionsLoaded?.(['orders', 'customers', 'calls']),
        ]);
      }
      const [gsMod] = await gsModPromise;
      if (lookupInput.value.trim() !== val) return;
      const results = gsMod.runUnifiedSearch(val, ctx, { filter: activeGsFilter, limit: 15 });
      lookupResults.innerHTML = gsMod.renderUnifiedSearchResultsHtml(results);
      lookupResults.querySelectorAll('[data-gs-id]').forEach((btn) => {
        btn.addEventListener('click', () => gsMod.openUnifiedSearchResult(ctx, btn));
      });
    };
    gsChips?.querySelectorAll('[data-tgs-flt]').forEach((chip) => {
      chip.addEventListener('click', () => {
        activeGsFilter = chip.dataset.tgsFlt || 'all';
        gsChips.querySelectorAll('[data-tgs-flt]').forEach((c) => c.classList.toggle('active', c === chip));
        runLookup();
      });
    });
    lookupInput.addEventListener('input', () => {
      const hasVal = Boolean(lookupInput.value.trim());
      if (lookupClear) lookupClear.hidden = !hasVal;
      if (gsChips) gsChips.hidden = !hasVal;
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(runLookup, 180);
    });
    lookupInput.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(lookupTimer);
        const firstRow = lookupResults.querySelector('[data-gs-id]');
        if (firstRow) {
          firstRow.click();
          return;
        }
        const gsMod = await import('../ui/globalSearch.js');
        gsMod.openGlobalSearchSheet(ctx, { initialQuery: lookupInput.value.trim(), initialFilter: activeGsFilter });
      }
    });
    lookupClear?.addEventListener('click', () => {
      clearTimeout(lookupTimer);
      lookupInput.value = '';
      runLookup();
      lookupInput.focus();
    });
  }

  root.querySelectorAll('[data-today-open-order]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.todayOpenOrder));
  });

  root.querySelectorAll('[data-today-bday]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cus =
        state.customers.find((c) => c.id === btn.dataset.todayBday) ||
        topBirthdays.find((c) => c.id === btn.dataset.todayBday);
      if (cus) ctx.actions.openMessageCenter({ phone: cus.phone, name: cus.name, templateId: 'tpl_birthday' });
    });
  });

  root.querySelectorAll('[data-today-done-call]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.todayDoneCall;
      await ctx.store.ensureSectionsLoaded?.(['calls']);
      ctx.store.update((s) => {
        const item = s.calls.find((c) => c.id === id);
        if (item) item.followUpDone = true;
      }, 'تکمیل پیگیری تماس از صفحه امروز', ['calls']);
      ctx.toast('پیگیری تماس انجام‌شده ثبت شد.', 'ok');
    });
  });

  hydrateTodayRemindersPanel(root, ctx);
}

async function hydrateTodayRemindersPanel(root, ctx) {
  const body = root.querySelector('#today-reminders-body');
  const badge = root.querySelector('#today-rem-badge');
  if (!body) return;

  try {
    const [accMod, crmMod, remMod, contactMod] = await Promise.all([
      import('../core/accountingEngine.js'),
      import('../core/crmEngine.js'),
      import('../core/reminders.js'),
      import('../ui/contactActions.js'),
    ]);
    if (!root.isConnected) return;

    const state = ctx.store.getState();
    const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
    const canMsg = can(role, 'orders.message') || can(role, 'o.sms');
    const canManage = can(role, 'crm.create') || can(role, 'accounting.edit') || can(role, 'acc.edit') || can(role, 'o.pay');
    const accSnap = accMod.accRepo.getData();
    const todayIso = toJalaliISO();

    const crmSnap = crmMod.crmRepo.getData();
    if (can(role, 'crm.view')) {
      const pbxStats = computeTodayStats(state, null, crmSnap);
      const kpiFollow = root.querySelector('#today-kpi-followups-val');
      if (kpiFollow) kpiFollow.textContent = faNumber(pbxStats.openFollowUpsCount);
      const bdayTitle = root.querySelector('#today-bday-followups-title');
      if (bdayTitle) {
        bdayTitle.textContent = '🎂 تولدها و پیگیری‌های امروز';
      }
      const pbxSlot = root.querySelector('#today-pbx-missed-slot');
      if (pbxSlot && pbxStats.unfollowedPbxCount > 0) {
        root.querySelector('#today-no-followups-hint')?.remove();
        pbxSlot.innerHTML = pbxStats.unfollowedPbxMissed
          .map((c) => {
            const rawPh = String(c.phone || '').trim();
            const isMasked = crmMod.isMaskedPhoneValue(rawPh);
            const hasPhone = Boolean(rawPh);
            const formattedPh = hasPhone ? crmMod.formatCallPhoneDisplay(rawPh) : 'شماره دریافت نشد';
            const rawName = String(c.customerName || '').trim();
            const isUnknown = !rawName || rawName === 'شماره ناشناس' || rawName === 'ناشناس' || rawName === 'مخاطب خط تلفن';
            const titleHtml = isUnknown
              ? hasPhone && !isMasked
                ? `ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(formattedPh)}</bdi>`
                : isMasked
                  ? `ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(rawPh)}</bdi>`
                  : 'ناشناس · شماره دریافت نشد'
              : esc(rawName);
            const phoneLineHtml = !isUnknown
              ? `<div class="small muted"><bdi dir="ltr" class="bidi-phone">${esc(formattedPh)}</bdi></div>`
              : '';
            const targetInfo = crmMod.resolveCallTargetInfo ? crmMod.resolveCallTargetInfo(c) : { label: 'داخلی نامشخص' };
            return `
            <div class="order-card compact-row">
              <div class="order-card-top">
                <div class="min-w-0">
                  <strong>📵 ${titleHtml}</strong>
                  ${phoneLineHtml}
                  <div class="small muted">📞 ${esc(targetInfo.label)}</div>
                  <div class="small muted">تماس بی‌پاسخ خط ${c.date ? `· ${displayJalali(c.date)} ${esc(c.time || '')}` : ''}</div>
                </div>
                <button type="button" class="btn btn-sm btn-gold" data-today-act="go-crm">پیگیری</button>
              </div>
            </div>`;
          })
          .join('');
        pbxSlot.querySelectorAll('[data-today-act="go-crm"]').forEach((btn) => {
          btn.addEventListener('click', () => ctx.navigate?.('crm'));
        });
      }
    }
    const bundle = remMod.Reminders.computeDue(todayIso, {
      accData: accSnap,
      orders: state.orders || [],
      omMap: crmSnap.om || {},
    });

    const filterBucket = (arr) =>
      arr
        .map((r) => remMod.Reminders.sanitizeReminderForRole(r, role))
        .filter(Boolean);

    const overdue = filterBucket(bundle.overdue);
    const todayList = filterBucket(bundle.today);
    const upcoming = filterBucket(bundle.upcoming);

    const nowMs = Date.now();
    const canSeePromises = can(role, 'crm.view');
    const openPromises = canSeePromises ? (crmSnap.promises || []).filter((pr) => pr && !pr.doneAt) : [];
    const overduePromises = openPromises.filter((pr) => crmMod.isPromiseOverdue(pr, nowMs));
    const todayPromises = openPromises.filter(
      (pr) => !crmMod.isPromiseOverdue(pr, nowMs) && crmMod.isPromiseDueToday(pr, nowMs)
    );
    const activeDueCount = overdue.length + todayList.length + overduePromises.length + todayPromises.length;

    if (badge) {
      badge.textContent = `${faNumber(activeDueCount)} سررسید امروز/عقب‌افتاده`;
      badge.className = `pill ${overdue.length || overduePromises.length ? 'pill-bad' : todayList.length || todayPromises.length ? 'pill-warn' : 'pill-ok'}`;
    }

    const navTodayBadge = document.getElementById('nav-count-today');
    if (navTodayBadge) {
      navTodayBadge.textContent = activeDueCount > 99 ? '۹۹+' : faNumber(activeDueCount);
      navTodayBadge.hidden = activeDueCount === 0;
    }

    const allVisible = [...overdue, ...todayList, ...upcoming];
    const remById = new Map(allVisible.map((r) => [r.id, r]));

    // نمایش یادآور حقوق سررسید برای مدیر و حسابدار (Stage 5)
    let payrollAlertHtml = '';
    if (can(role, 'payroll.view') && accSnap?.payroll) {
      try {
        const prMod = await import('../core/payrollEngine.js');
        const prDue = prMod.computeDuePayrolls(accSnap, todayIso);
        if (prDue.urgentCount > 0) {
          payrollAlertHtml = `
            <div class="rem-due-card is-warn stack gap-xs">
              <div class="toolbar justify-between">
                <div>
                  <strong>👥 ${faNumber(prDue.urgentCount)} حقوق سررسید / نزدیک سررسید</strong>
                  <div class="small muted">مجموع: ${formatToman(prDue.totalDue)}${prDue.overdueCount > 0 ? ` · ${faNumber(prDue.overdueCount)} معوق` : ''}</div>
                </div>
                <button type="button" class="btn btn-sm btn-gold" data-today-act="go-payroll">مشاهده حقوق</button>
              </div>
            </div>`;
        }
      } catch { /* ignore */ }
    }

    if (!allVisible.length && !overduePromises.length && !todayPromises.length && !payrollAlertHtml) {
      body.innerHTML = '<p class="muted small">🎉 هیچ سررسید، قسط یا وعده مشتری معوق و نزدیکی وجود ندارد.</p>';
      return;
    }
    if (payrollAlertHtml && !allVisible.length && !overduePromises.length && !todayPromises.length) {
      body.innerHTML = payrollAlertHtml;
      body.querySelector('[data-today-act="go-payroll"]')?.addEventListener('click', () => ctx.navigate?.('accounting'));
      return;
    }

    const renderGroup = (title, items, tone) => {
      if (!items.length) return '';
      return `
        <div class="rem-due-group">
          <div class="toolbar justify-between">
            <strong class="small">${esc(title)} (${faNumber(items.length)})</strong>
          </div>
          ${items
            .slice(0, 8)
            .map((r) => {
              const fups = Array.isArray(r.followUps) ? r.followUps : [];
              const lastFup = fups[fups.length - 1];
              const diffDays = Math.abs(Number(r.daysUntilDue || 0));
              const fupDate = lastFup ? (lastFup.date || toJalaliISO(new Date(lastFup.at || Date.now()))) : '';
              return `
                <div class="rem-due-card is-${esc(tone)} stack gap-xs">
                  <div class="toolbar justify-between">
                    <div class="min-w-0">
                      <strong>${esc(r.title)}</strong>
                      <div class="small muted">
                        ${r.customerName ? `<span>${esc(r.customerName)}</span> · ` : ''}
                        ${r.orderCode ? `<span>سفارش #${formatCodeFa(r.orderCode)}</span> · ` : ''}
                        <span>سررسید ${displayJalali(r.dueAt)}</span>
                        ${
                          Number(r.remaining) > 0
                            ? ` · مانده: <strong>${formatToman(r.remaining)}</strong>`
                            : Number(r.amount) > 0
                              ? ` · مبلغ: <strong>${formatToman(r.amount)}</strong>`
                              : ''
                        }
                      </div>
                    </div>
                    <span class="pill pill-${esc(tone)}">
                      ${
                        r.bucket === 'overdue'
                          ? `${faNumber(diffDays)} روز تاخیر`
                          : r.bucket === 'today'
                            ? 'امروز'
                            : diffDays === 1
                              ? 'فردا'
                              : `${faNumber(diffDays)} روز دیگر`
                      }
                    </span>
                  </div>
                  ${lastFup ? `<div class="small muted">📝 آخرین پیگیری (${displayJalali(fupDate)}): ${esc(lastFup.note)}</div>` : ''}
                  <div class="toolbar justify-between gap-xs">
                    <div class="toolbar gap-xs">
                      ${
                        r.customerPhone
                          ? contactMod.contactActionsHtml({
                              phone: r.customerPhone,
                              name: r.customerName,
                              canMessage: canMsg,
                              compact: true,
                            })
                          : ''
                      }
                    </div>
                    <div class="toolbar gap-xs">
                      ${
                        r.customerPhone && canMsg
                          ? `<button type="button" class="btn btn-xs btn-gold" data-rem-msg="${esc(r.id)}">💬 پیام</button>`
                          : ''
                      }
                      ${
                        canManage
                          ? `<button type="button" class="btn btn-xs btn-primary" data-rem-done="${esc(r.id)}">${r.type === 'installment' ? '💳 ثبت دریافت' : '✓ انجام شد'}</button>
                             <button type="button" class="btn btn-xs" data-rem-snooze="${esc(r.id)}">⏳ تعویق</button>
                             <button type="button" class="btn btn-xs" data-rem-fup="${esc(r.id)}">📝 ثبت پیگیری</button>
                             <button type="button" class="btn btn-xs btn-gold" data-rem-delegate="${esc(r.id)}">👥 واگذار به همکار</button>
                             <button type="button" class="btn btn-xs btn-danger" data-rem-cancel="${esc(r.id)}">✕ لغو</button>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    const renderPromiseGroup = () => {
      const combined = [...overduePromises.map((pr) => ({ pr, overdue: true })), ...todayPromises.map((pr) => ({ pr, overdue: false }))];
      if (!combined.length) return '';
      return `
        <div class="rem-due-group">
          <div class="toolbar justify-between">
            <strong class="small">🤝 وعده‌های مشتری (${faNumber(combined.length)})</strong>
          </div>
          ${combined
            .slice(0, 6)
            .map(({ pr, overdue: isOver }) => {
              const cx = crmSnap.cx?.[pr.customerId];
              const dispPhone = crmMod.formatDisplayPhone(pr.customerId);
              const cname = cx?.name || dispPhone;
              const diffHrs = Math.max(1, Math.round(Math.abs(nowMs - Number(pr.dueAt || nowMs)) / 3600000));
              return `
                <div class="rem-due-card ${isOver ? 'is-bad promise-overdue' : 'is-warn promise-today'} stack gap-xs">
                  <div class="toolbar justify-between">
                    <div class="min-w-0">
                      <strong>${isOver ? '🔴 وعده موعدرسیده:' : '🤝 وعده امروز:'} ${esc(cname)}</strong>
                      <div class="small muted">${esc(pr.text || 'پیگیری مشتری')} · <span class="ltr">${esc(dispPhone)}</span></div>
                    </div>
                    <span class="pill ${isOver ? 'pill-bad' : 'pill-warn'}">${isOver ? `${faNumber(diffHrs)} ساعت تأخیر` : `${faNumber(diffHrs)} ساعت مانده`}</span>
                  </div>
                  <div class="toolbar justify-between gap-xs">
                    <div class="toolbar gap-xs">
                      ${contactMod.contactActionsHtml({ phone: dispPhone, name: cname, canMessage: canMsg, compact: true })}
                    </div>
                    <div class="toolbar gap-xs">
                      <button type="button" class="btn btn-xs btn-primary" data-today-prm-done="${esc(pr.id)}">✓ انجام شد</button>
                      <button type="button" class="btn btn-xs" data-today-prm-snooze="${esc(pr.id)}">⏳ +۲۴ ساعت</button>
                      <button type="button" class="btn btn-xs" data-today-prm-profile="${esc(pr.customerId)}">👤 پروفایل</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    body.innerHTML = `
      <div class="stack gap-sm">
        ${payrollAlertHtml}
        ${renderPromiseGroup()}
        ${renderGroup('🔴 عقب‌افتاده', overdue, 'bad')}
        ${renderGroup('🟡 سررسید امروز', todayList, 'warn')}
        ${renderGroup('🔵 روزهای آینده', upcoming, 'info')}
      </div>
    `;

    body.querySelector('[data-today-act="go-payroll"]')?.addEventListener('click', () => ctx.navigate?.('accounting'));
    const refresh = () => hydrateTodayRemindersPanel(root, ctx);
    const actorName = state.settings.operatorName || 'کاربر';

    body.querySelectorAll('[data-today-prm-done]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (crmMod.completeCustomerPromise(btn.dataset.todayPrmDone, { byUser: actorName })) {
          showToast('وعده مشتری انجام‌شده ثبت شد.', 'ok');
          refresh();
        }
      });
    });
    body.querySelectorAll('[data-today-prm-snooze]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (crmMod.snoozeCustomerPromise(btn.dataset.todayPrmSnooze, crmMod.DEFAULT_PROMISE_HOURS)) {
          showToast('موعد وعده ۲۴ ساعت به تعویق افتاد.', 'info');
          refresh();
        }
      });
    });
    body.querySelectorAll('[data-today-prm-profile]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.actions.openCustomerProfile?.(btn.dataset.todayPrmProfile));
    });

    body.querySelectorAll('[data-rem-done]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remDone);
        if (!rem) return;
        if (rem.type === 'installment' && rem.orderId) {
          const freshAcc = accMod.accRepo.getData();
          const ord = (ctx.store.getState().orders || []).find((o) => o.id === rem.orderId);
          const fin = freshAcc.orderFin?.[rem.orderId];
          const inst = (fin?.installments || []).find((it) => it.id === rem.installmentId);
          if (!ord || !inst) {
            showToast('اطلاعات سفارش یا قسط یافت نشد.', 'warn');
            return;
          }
          import('./remindersModal.js')
            .then((m) =>
              m.openInstallmentPaymentModal({
                order: ord,
                orderFin: fin,
                installment: inst,
                accData: freshAcc,
                actor: actorName,
                onPaid: refresh,
              })
            )
            .catch(() => showToast('خطا در باز کردن فرم دریافت قسط.', 'bad'));
        } else {
          accMod.accRepo.completeReminder(rem, {
            actor: actorName,
            note: 'تکمیل از صفحه امروز',
          });
          showToast('یادآور انجام‌شده ثبت شد.', 'ok');
          refresh();
        }
      });
    });

    body.querySelectorAll('[data-rem-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remMsg);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderMessageModal({ rem }))
          .catch(() => showToast('خطا در باز کردن پنجره پیام.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-snooze]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remSnooze);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderSnoozeModal({ rem, actor: actorName, onSnoozed: refresh }))
          .catch(() => showToast('خطا در باز کردن تعویق یادآور.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-fup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remFup);
        if (!rem) return;
        import('./remindersModal.js')
          .then((m) => m.openReminderFollowUpModal({ rem, actor: actorName, store: ctx.store, onSaved: refresh }))
          .catch(() => showToast('خطا در باز کردن ثبت پیگیری.', 'bad'));
      });
    });

    body.querySelectorAll('[data-rem-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remCancel);
        if (!rem) return;
        accMod.accRepo.cancelReminder(rem, {
          actor: state.settings.operatorName || 'کاربر',
          reason: 'لغو از صفحه امروز',
        });
        showToast('یادآور لغو شد.', 'info');
        refresh();
      });
    });

    body.querySelectorAll('[data-rem-delegate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rem = remById.get(btn.dataset.remDelegate);
        if (!rem) return;
        const isInst = rem.type === 'installment' && rem.orderId && rem.installmentId;
        import('./delegationModal.js')
          .then((m) =>
            m.openDelegateModal({
              store: ctx.store,
              refType: isInst ? 'order_installment' : 'reminder',
              refId: isInst ? `${rem.orderId}:${rem.installmentId}` : (rem.persistedId || rem.id),
              orderId: rem.orderId || '',
              installmentId: rem.installmentId || '',
              reminderId: rem.persistedId || rem.id,
              title: rem.title || 'پیگیری یادآور',
              subtitle: rem.customerName ? `مشتری: ${rem.customerName}` : '',
              dueDate: rem.dueAt || '',
              defaultActions: isInst
                ? ['view_contact', 'record_followup', 'record_payment_receipt']
                : ['view_contact', 'record_followup'],
              onDelegated: refresh,
            })
          )
          .catch(() => showToast('خطا در باز کردن پنجره واگذاری.', 'bad'));
      });
    });
  } catch {
    if (body) body.innerHTML = '<p class="muted small">امکان بارگذاری یادآورها وجود ندارد.</p>';
  }
}

let todayReminderSessionNotified = false;

export async function syncTodayReminderBadgeAndNotify(ctx, { notifyOnce = false } = {}) {
  try {
    const [remMod, accMod, crmMod] = await Promise.all([
      import('../core/reminders.js'),
      import('../core/accountingEngine.js'),
      import('../core/crmEngine.js'),
    ]);
    const state = ctx.store.getState();
    const role = ctx.store.getRoleState?.() || { permissions: ['*'], isAdmin: true };
    const accSnap = accMod.accRepo.getData();
    const crmSnap = crmMod.crmRepo.getData();
    const bundle = remMod.Reminders.computeDue(toJalaliISO(), {
      accData: accSnap,
      orders: state.orders || [],
      omMap: crmSnap.om || {},
    });
    const overdue = bundle.overdue.map((r) => remMod.Reminders.sanitizeReminderForRole(r, role)).filter(Boolean);
    const todayDue = bundle.today.map((r) => remMod.Reminders.sanitizeReminderForRole(r, role)).filter(Boolean);
    const nowMs = Date.now();
    const openPromises = can(role, 'crm.view') ? (crmSnap.promises || []).filter((pr) => pr && !pr.doneAt) : [];
    const overduePromisesCount = openPromises.filter((pr) => crmMod.isPromiseOverdue(pr, nowMs)).length;
    const todayPromisesCount = openPromises.filter(
      (pr) => !crmMod.isPromiseOverdue(pr, nowMs) && crmMod.isPromiseDueToday(pr, nowMs)
    ).length;
    const activeDueCount = overdue.length + todayDue.length + overduePromisesCount + todayPromisesCount;

    const navTodayBadge = document.getElementById('nav-count-today');
    if (navTodayBadge) {
      navTodayBadge.textContent = activeDueCount > 99 ? '۹۹+' : faNumber(activeDueCount);
      navTodayBadge.hidden = activeDueCount === 0;
    }

    if (notifyOnce && !todayReminderSessionNotified && activeDueCount > 0) {
      todayReminderSessionNotified = true;
      const promiseTotal = overduePromisesCount + todayPromisesCount;
      const msg = overdue.length
        ? `⏰ ${faNumber(overdue.length)} سررسید عقب‌افتاده و ${faNumber(todayDue.length)} سررسید امروز در انتظار پیگیری است.`
        : todayDue.length
          ? `⏰ ${faNumber(todayDue.length)} یادآور یا قسط با سررسید امروز دارید.`
          : `🤝 ${faNumber(promiseTotal)} وعده مشتری در انتظار پیگیری دارید.`;
      showToast(msg, overdue.length || overduePromisesCount ? 'warn' : 'info');
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification('امپراطور چرم · یادآور سررسیدها', { body: msg });
        }
      } catch {}
    }
  } catch {}
}
