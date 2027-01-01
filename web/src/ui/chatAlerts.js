/**
 * ماژول تنبل اعلان‌های برجسته‌ی چت تیمی و گروه‌ها (درون برنامه و پس‌زمینه وب)
 *
 * - بدون تغییر سرور یا liveSync: پیام‌ها هم از رویداد live/events و هم از تغییرات state.teamChat پایش می‌شوند.
 * - پیام خود کاربر (پس از نرمال‌سازی ی/ک عربی، نیم‌فاصله و فاصله اضافه) هرگز اعلان نمی‌شود.
 * - پیام‌های پشت‌سرهم در یک بنر جمع می‌شوند؛ گروه بی‌صدا شده فقط نشان عددی دارد؛ پیام خصوصی همیشه اعلان می‌دهد.
 */

import { esc, sessionStore, resolveUserDisplayName, hasPermission } from '../core/security.js';
import { faNumber, formatCodeFa } from '../core/jalali.js';
import { workflowApi, resolveClientWorkflowRole } from '../core/orderWorkflow.js';
import { playNotificationChime } from './jalaliPicker.js';
import { resolveServerApiBase } from './invitePage.js';
import { formatAmadastTrackingNotification } from '../services/amadastApi.js';
import { showToast } from './feedback.js';

const MUTE_PREFIX = 'emperor_chat_mutes_v1_';
const READ_PREFIX = 'emperor_chat_read_v1_';
const NOTIF_ASKED_KEY = 'emperor_chat_notif_asked_v1';
const BANNER_TTL_MS = 6000;
const MAX_SEEN_IDS = 300;
const DEFAULT_CHANNEL_NAMES = {
  ch_general: 'گفتگوی عمومی',
  ch_orders: 'سفارش‌ها',
  ch_support: 'پشتیبانی و تماس',
  ch_announce: 'اعلان‌ها',
  ch_announcements: 'اعلان‌ها',
};

let ctxRef = null;
let started = false;
let liveSeq = 0;
let pollRunning = false;
let activeScope = ''; // '' | 'ch:<channelId>' | 'dm:<normPeer>'
let bannerEl = null;
let bannerTimer = 0;
let currentBanner = null; // { key, kind, sender, groupLabel, preview, count, channelId, peer, isDm }
let baseTitle = '';
let unreadCounts = {}; // scopeKey -> count
let seenMsgIds = new Set();
let seededFromState = false;
let unsubStore = null;
let unsubExpired = null;

export function normalizeChatAccountName(raw) {
  return String(raw || '')
    .replace(/[\u064A\u0649]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/[\u200C\u200E\u200F\u2066-\u2069]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isOwnChatMessage({ sender, senderEmail }, { myName, myEmail }) {
  const s = normalizeChatAccountName(sender);
  const se = normalizeChatAccountName(senderEmail);
  const mn = normalizeChatAccountName(myName);
  const me = normalizeChatAccountName(myEmail);
  if (!mn && !me) return false;
  if (s && ((mn && s === mn) || (me && s === me))) return true;
  if (se && me && se === me) return true;
  return false;
}

export function isAnnouncementChannel(channelId) {
  const id = String(channelId || '').trim().toLowerCase();
  return id === 'ch_announce' || id === 'ch_announcements';
}

export function resolveChatKind({ isDm = false, channelId = '' } = {}) {
  if (isDm) return 'dm';
  if (isAnnouncementChannel(channelId)) return 'announce';
  return 'group';
}

export function getChatScopeKey({ isDm = false, channelId = '', peer = '' } = {}) {
  if (isDm) return `dm:${normalizeChatAccountName(peer)}`;
  return `ch:${String(channelId || 'ch_general').trim() || 'ch_general'}`;
}

export function resolveChannelLabel(state, channelId, isDm = false) {
  if (isDm) return 'پیام خصوصی';
  const id = String(channelId || 'ch_general').trim();
  const list = state?.teamChat?.channels || [];
  const found = Array.isArray(list) ? list.find((c) => c?.id === id) : null;
  if (found?.name) return String(found.name);
  return DEFAULT_CHANNEL_NAMES[id] || 'گروه تیم';
}

function getStorageKey(prefix) {
  const u = sessionStore.getUser();
  const raw = String(u?.id || u?.email || 'anon').trim().toLowerCase();
  const safe = raw.replace(/[^a-z0-9._-]/g, '_').slice(0, 64) || 'anon';
  return `${prefix}${safe}`;
}

function readJsonMap(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonMap(key, map) {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function getChannelMuteUntil(channelId, nowMs = Date.now()) {
  const id = String(channelId || '').trim();
  if (!id) return 0;
  const map = readJsonMap(getStorageKey(MUTE_PREFIX));
  const until = Number(map[id] || 0);
  if (until > 0 && until !== -1 && until <= nowMs) {
    delete map[id];
    writeJsonMap(getStorageKey(MUTE_PREFIX), map);
    return 0;
  }
  return until;
}

export function isChannelMuted(channelId, isDm = false, nowMs = Date.now()) {
  if (isDm) return false; // پیام خصوصی همیشه اعلان می‌دهد
  const until = getChannelMuteUntil(channelId, nowMs);
  if (until === -1) return true;
  return until > nowMs;
}

/**
 * بی‌صدا کردن یک گروه: '1h' | 'today' | 'forever' | 'off'
 */
export function setChannelMute(channelId, mode = 'off', nowMs = Date.now()) {
  const id = String(channelId || '').trim();
  if (!id) return 0;
  const map = readJsonMap(getStorageKey(MUTE_PREFIX));
  let until = 0;
  if (mode === '1h') {
    until = nowMs + 60 * 60 * 1000;
  } else if (mode === 'today') {
    const end = new Date(nowMs);
    end.setHours(23, 59, 59, 999);
    until = end.getTime();
  } else if (mode === 'forever') {
    until = -1;
  }
  if (until === 0) delete map[id];
  else map[id] = until;
  writeJsonMap(getStorageKey(MUTE_PREFIX), map);
  return until;
}

export function getLastReadAt(scopeKey) {
  const map = readJsonMap(getStorageKey(READ_PREFIX));
  return Number(map[scopeKey] || 0);
}

const TASK_REM_PREFIX = 'emperor_task_rem_v1_';

export function markScopeRead(scopeKey, ts = Date.now()) {
  if (!scopeKey) return;
  const raw = String(scopeKey).trim();
  const normKey = raw.startsWith('dm:') ? `dm:${normalizeChatAccountName(raw.slice(3))}` : raw;
  const map = readJsonMap(getStorageKey(READ_PREFIX));
  const prev = Number(map[normKey] || 0);
  const advanced = ts > prev;
  if (ts >= prev) {
    map[normKey] = ts;
    writeJsonMap(getStorageKey(READ_PREFIX), map);
  }
  let cleared = false;
  if (unreadCounts[normKey]) {
    delete unreadCounts[normKey];
    cleared = true;
  }
  if (raw !== normKey && unreadCounts[raw]) {
    delete unreadCounts[raw];
    cleared = true;
  }
  if (cleared || advanced) {
    syncBadgeAndTitle({ pulse: false });
    ctxRef?.actions?.refreshHeaderBadges?.();
  }
}

export function computeTaskDueMs(task) {
  if (!task || task.done) return 0;
  if (Number(task.dueAt) > 0) return Number(task.dueAt);
  const dueStr = String(task.dueDate || '').trim();
  if (!dueStr) return 0;
  if (/^\d{4}-\d{2}-\d{2}/.test(dueStr)) {
    const t = String(task.reminderTime || '09:00').trim();
    const dt = new Date(`${dueStr.slice(0, 10)}T${/^\d{2}:\d{2}/.test(t) ? t : '09:00'}:00`);
    return Number.isNaN(dt.getTime()) ? 0 : dt.getTime();
  }
  return 0;
}

export function checkDueTaskReminders(tasks = [], myName = '', nowMs = Date.now()) {
  const meNorm = normalizeChatAccountName(myName);
  if (!meNorm || !Array.isArray(tasks) || !tasks.length) return [];
  const sentMap = readJsonMap(getStorageKey(TASK_REM_PREFIX));
  const fired = [];
  for (const t of tasks) {
    if (!t || t.done || !t.id) continue;
    const assNorm = normalizeChatAccountName(t.assignee);
    if (assNorm && assNorm !== meNorm) continue;
    const dueMs = computeTaskDueMs(t);
    if (!dueMs) continue;
    const diff = dueMs - nowMs;
    let stage = '';
    let label = '';
    if (diff <= 0) {
      stage = 'overdue';
      label = 'تأخیر وظیفه';
    } else if (diff <= 3_600_000) {
      stage = '1h';
      label = 'یادآوری ۱ ساعت مانده';
    } else if (diff <= 86_400_000) {
      stage = '1d';
      label = 'یادآوری ۱ روز مانده';
    }
    if (!stage) continue;
    const key = `${t.id}|${stage}`;
    if (sentMap[key]) continue;
    sentMap[key] = nowMs;
    fired.push({ taskId: t.id, stage, label, title: String(t.title || 'وظیفه') });
    if (typeof document !== 'undefined') {
      const payload = {
        key: `task:${t.id}`,
        kind: stage === 'overdue' ? 'announce' : 'group',
        sender: label,
        groupLabel: 'وظایف تیمی',
        preview: String(t.title || 'وظیفه نیازمند انجام است').slice(0, 120),
        channelId: '',
        peer: '',
        isDm: false,
      };
      currentBanner = mergeBannerPayload(currentBanner, payload);
      renderBanner(currentBanner);
    }
  }
  if (fired.length) {
    writeJsonMap(getStorageKey(TASK_REM_PREFIX), sentMap);
  }
  return fired;
}

export function getUnreadCountForScope(scopeKey) {
  return Number(unreadCounts[scopeKey] || 0);
}

export function countUnreadFromState(state) {
  try {
    const tc = state?.teamChat || {};
    const me = normalizeChatAccountName(resolveUserDisplayName(state, sessionStore.getUser()));
    if (!me) return 0;
    const map = readJsonMap(getStorageKey(READ_PREFIX));
    let n = 0;
    for (const m of Array.isArray(tc.messages) ? tc.messages : []) {
      if (!m || normalizeChatAccountName(m.sender) === me) continue;
      if (Number(m.createdAt || 0) > Number(map[`ch:${m.channelId}`] || 0)) n += 1;
    }
    for (const d of Array.isArray(tc.dms) ? tc.dms : []) {
      if (!d || normalizeChatAccountName(d.peer) !== me) continue;
      const snd = normalizeChatAccountName(d.sender);
      if (!snd || snd === me) continue;
      if (Number(d.createdAt || 0) > Number(map[`dm:${snd}`] || 0)) n += 1;
    }
    return n;
  } catch {
    return 0;
  }
}

export function getTotalUnreadChatCount() {
  let sum = 0;
  for (const k of Object.keys(unreadCounts)) {
    sum += Number(unreadCounts[k] || 0);
  }
  return sum;
}

export function setActiveChatScope(scope = '') {
  activeScope = String(scope || '').trim();
  try {
    window.EmperorAndroid?.setActiveChatScope?.(activeScope);
  } catch {
    // ignore outside Android host
  }
  if (activeScope) {
    markScopeRead(activeScope, Date.now());
    if (currentBanner && currentBanner.key === activeScope) {
      hideChatAlertBanner();
    }
  }
}

export function getActiveChatScope() {
  return activeScope;
}

export function sortChannelsUnreadFirst(channels, unreadMap) {
  const list = Array.isArray(channels) ? [...channels] : [];
  return list
    .map((ch, idx) => ({
      ch,
      idx,
      unread: Number(unreadMap?.[`ch:${ch?.id}`] || unreadMap?.[ch?.id] || 0),
    }))
    .sort((a, b) => {
      const aHas = a.unread > 0 ? 1 : 0;
      const bHas = b.unread > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      return a.idx - b.idx;
    })
    .map((x) => x.ch);
}

function rememberSeenId(id) {
  const k = String(id || '').trim();
  if (!k) return false;
  if (seenMsgIds.has(k)) return false;
  seenMsgIds.add(k);
  if (seenMsgIds.size > MAX_SEEN_IDS) {
    const first = seenMsgIds.values().next().value;
    if (first !== undefined) seenMsgIds.delete(first);
  }
  return true;
}

export function syncBadgeAndTitle({ pulse = false } = {}) {
  const totalUnread = getTotalUnreadChatCount();
  const btn = typeof document !== 'undefined' ? document.getElementById('btn-chat-hub') : null;
  const badge = typeof document !== 'undefined' ? document.getElementById('chat-hub-unread-badge') : null;
  if (btn) {
    btn.classList.toggle('has-chat-unread', totalUnread > 0);
    if (pulse && totalUnread > 0) {
      btn.classList.remove('is-chat-pulsing');
      // force reflow to replay 3-pulse animation
      void btn.offsetWidth;
      btn.classList.add('is-chat-pulsing');
      window.setTimeout(() => btn.classList.remove('is-chat-pulsing'), 2600);
    }
  }
  if (badge && totalUnread > 0) {
    badge.textContent = totalUnread > 99 ? '۹۹+' : faNumber(totalUnread);
    badge.hidden = false;
  } else if (badge && !badge.dataset.baseCount) {
    // حفظ عدد پیشین (پشتیبانی/وظایف) اگر از app.js مقدار داده شده باشد
    ctxRef?.actions?.refreshHeaderBadges?.();
  }

  if (typeof document !== 'undefined') {
    if (!baseTitle) {
      baseTitle = document.title.replace(/^\([۰-۹0-9]+\)\s*پیام جدید\s*—\s*/, '') || 'امپراطور پنل';
    }
    if (totalUnread > 0 && document.hidden) {
      document.title = `(${faNumber(totalUnread)}) پیام جدید — ${baseTitle}`;
    } else if (document.title !== baseTitle && (totalUnread === 0 || !document.hidden)) {
      document.title = baseTitle;
    }
  }
}

function ensureBannerEl() {
  if (bannerEl && bannerEl.isConnected) return bannerEl;
  const el = document.createElement('aside');
  el.id = 'chat-alert-banner';
  el.className = 'chat-alert-banner';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;

  let startY = null;
  el.addEventListener('touchstart', (e) => {
    startY = e.touches?.[0]?.clientY ?? null;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = (e.touches?.[0]?.clientY ?? startY) - startY;
    if (dy < -36) {
      startY = null;
      hideChatAlertBanner();
    }
  }, { passive: true });
  el.addEventListener('touchend', () => {
    startY = null;
  }, { passive: true });

  el.addEventListener('click', (e) => {
    if (e.target?.closest?.('[data-ca-close]')) {
      e.stopPropagation();
      hideChatAlertBanner();
      return;
    }
    if (!currentBanner) return;
    const target = { ...currentBanner };
    hideChatAlertBanner();
    if (target.isWorkflow) {
      ctxRef?.navigate?.('packing');
    } else if (target.isDm) {
      ctxRef?.actions?.openTeamChat?.({ tab: 'dms', peer: target.peer || target.sender });
    } else {
      ctxRef?.actions?.openTeamChat?.({ tab: 'channels', channelId: target.channelId || 'ch_general' });
    }
  });

  document.body.appendChild(el);
  bannerEl = el;
  return el;
}

export function hideChatAlertBanner() {
  clearTimeout(bannerTimer);
  bannerTimer = 0;
  currentBanner = null;
  if (bannerEl) {
    bannerEl.classList.remove('is-open');
    bannerEl.hidden = true;
  }
}

export function mergeBannerPayload(prev, incoming) {
  if (prev && prev.key === incoming.key) {
    const nextCount = (Number(prev.count) || 1) + 1;
    return {
      ...incoming,
      count: nextCount,
      titleText: `${faNumber(nextCount)} پیام جدید از ${incoming.sender}`,
    };
  }
  return {
    ...incoming,
    count: 1,
    titleText: incoming.sender,
  };
}

function renderBanner(payload) {
  if (typeof document === 'undefined') return;
  const el = ensureBannerEl();
  el.className = `chat-alert-banner is-${payload.kind} is-open`;
  const init = String(payload.sender || 'ه').trim().charAt(0) || 'ه';
  const tagHtml =
    payload.kind === 'dm'
      ? '<span class="ca-tag is-dm">برای شما</span>'
      : payload.kind === 'announce'
        ? '<span class="ca-tag is-announce">📣 اعلان</span>'
        : '';

  const showNotifPrompt =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'default' &&
    (() => {
      try { return localStorage.getItem(NOTIF_ASKED_KEY) !== '1'; } catch { return false; }
    })();

  el.innerHTML = `
    <div class="ca-avatar" aria-hidden="true">${payload.kind === 'announce' ? '📣' : esc(init)}</div>
    <div class="ca-content">
      <div class="ca-head">
        <strong class="ca-sender">${esc(payload.titleText || payload.sender)}</strong>
        ${tagHtml}
        <span class="ca-group">${esc(payload.groupLabel)}</span>
      </div>
      <div class="ca-preview">${esc(payload.preview || 'یک پیام جدید ارسال شد')}</div>
      ${
        showNotifPrompt
          ? '<button type="button" class="ca-notif-optin" data-ca-notif="1">فعال‌سازی اعلان مرورگر</button>'
          : ''
      }
    </div>
    <button type="button" class="ca-close" data-ca-close="1" aria-label="بستن اعلان">✕</button>
  `;
  el.querySelector('[data-ca-notif]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    try { localStorage.setItem(NOTIF_ASKED_KEY, '1'); } catch { /* ignore */ }
    Notification.requestPermission?.().catch(() => {});
    e.currentTarget.remove();
  });
  el.hidden = false;

  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(hideChatAlertBanner, BANNER_TTL_MS);
}

function triggerBrowserNotification(payload) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(`${payload.sender} · ${payload.groupLabel}`, {
      body: payload.preview || 'یک پیام جدید ارسال شد',
      tag: `emperor-chat-${payload.key}`,
      renotify: true,
    });
    n.onclick = () => {
      try { window.focus(); } catch { /* ignore */ }
      if (payload.isDm) {
        ctxRef?.actions?.openTeamChat?.({ tab: 'dms', peer: payload.peer || payload.sender });
      } else {
        ctxRef?.actions?.openTeamChat?.({ tab: 'channels', channelId: payload.channelId || 'ch_general' });
      }
      n.close();
    };
  } catch {
    // ignore browser restriction
  }
}

export function handleIncomingChatMessage({
  id = '',
  sender = '',
  senderEmail = '',
  isDm = false,
  dmTo = '',
  channelId = 'ch_general',
  preview = '',
  createdAt = Date.now(),
} = {}) {
  const state = ctxRef?.store?.getState?.() || {};
  const role = ctxRef?.store?.getRoleState?.() || null;
  if (role && !hasPermission(role, 'chat.use')) return false;

  const myUser = sessionStore.getUser?.() || {};
  const myName = resolveUserDisplayName(state, myUser);
  const myEmail = String(myUser.email || '').trim().toLowerCase();

  // پیام خود کاربر هرگز اعلان نمی‌شود
  if (isOwnChatMessage({ sender, senderEmail }, { myName, myEmail })) return false;

  // اگر پیام خصوصی است و گیرنده من نیستم، اعلان نمی‌شود
  if (isDm && dmTo) {
    const targetNorm = normalizeChatAccountName(dmTo);
    const myNameNorm = normalizeChatAccountName(myName);
    const myEmailNorm = normalizeChatAccountName(myEmail);
    if (targetNorm && targetNorm !== myNameNorm && targetNorm !== myEmailNorm) return false;
  }

  if (id && !rememberSeenId(id)) return false;

  const peer = isDm ? sender : '';
  const scopeKey = getChatScopeKey({ isDm, channelId, peer });
  if (activeScope && activeScope === scopeKey && (typeof document === 'undefined' || !document.hidden)) {
    markScopeRead(scopeKey, createdAt || Date.now());
    return false;
  }

  unreadCounts[scopeKey] = (unreadCounts[scopeKey] || 0) + 1;
  syncBadgeAndTitle({ pulse: true });

  // گروه بی‌صدا شده: فقط نشان عددی آپدیت می‌شود، بنر/صدا/اعلان خاموش است
  if (isChannelMuted(channelId, isDm)) return false;

  const kind = resolveChatKind({ isDm, channelId });
  const groupLabel = resolveChannelLabel(state, channelId, isDm);
  const cleanPreview = String(preview || '').trim().slice(0, 140) || 'یک پیام جدید ارسال شد';
  const payload = {
    key: scopeKey,
    kind,
    sender: String(sender || 'همکار').trim(),
    groupLabel,
    preview: cleanPreview,
    channelId: isDm ? '' : String(channelId || 'ch_general'),
    peer,
    isDm,
  };
  currentBanner = mergeBannerPayload(currentBanner, payload);
  renderBanner(currentBanner);

  // صدا و لرزش جدا از صدای تماس (با احترام به تنظیم صدا)
  if (state?.settings?.alerts?.sound !== false) {
    playNotificationChime('chat');
  }
  try {
    navigator.vibrate?.(isDm ? [90, 50, 90] : [60]);
  } catch {
    // ignore unsupported vibration
  }

  triggerBrowserNotification(payload);
  return true;
}

function seedAndScanStore(state) {
  const tc = state?.teamChat;
  if (!tc || typeof tc !== 'object') return;
  const msgs = Array.isArray(tc.messages) ? tc.messages : [];
  const dms = Array.isArray(tc.dms) ? tc.dms : [];
  if (!seededFromState) {
    for (const m of msgs) if (m?.id) rememberSeenId(m.id);
    for (const d of dms) if (d?.id) rememberSeenId(d.id);
    seededFromState = true;
    return;
  }
  for (const m of msgs.slice(-15)) {
    if (!m?.id || seenMsgIds.has(m.id)) continue;
    handleIncomingChatMessage({
      id: m.id,
      sender: m.sender || '',
      channelId: m.channelId || 'ch_general',
      isDm: false,
      preview: m.body || m.attachment?.fileName || '',
      createdAt: Number(m.createdAt || Date.now()),
    });
  }
  for (const d of dms.slice(-15)) {
    if (!d?.id || seenMsgIds.has(d.id)) continue;
    handleIncomingChatMessage({
      id: d.id,
      sender: d.sender || '',
      dmTo: d.peer || '',
      isDm: true,
      preview: d.body || d.attachment?.fileName || '',
      createdAt: Number(d.createdAt || Date.now()),
    });
  }
  const myName = resolveUserDisplayName(state, sessionStore.getUser?.());
  checkDueTaskReminders(tc.tasks || [], myName);
}

/**
 * دریافت رویداد زنده گردش‌کار انبار (رد، یادداشت/تأخیر، اعلان محصولی)
 * و نمایش هشدار/نشان روی همان سیستم اعلان چت.
 */
/**
 * دریافت رویداد زنده ثبت کد رهگیری آمادست (kind: 'amadast_tracking')
 * و نمایش اعلان: «کد رهگیری سفارش X ثبت شد».
 */
export function handleIncomingAmadastTrackingEvent(ev, deps = null) {
  if (!ev || typeof ev !== 'object') return false;
  const ctx = deps?.ctx || ctxRef;
  const state = ctx?.store?.getState?.() || {};
  const trackingCode = String(ev.courierTrackingCode || ev.trackingCode || ev.barcode || '').trim();
  const dedupKey = `amadast:${String(ev.id || ev.orderId || ev.oc || '').trim()}:${trackingCode}`;
  if (!rememberSeenId(dedupKey)) return false;

  const message = formatAmadastTrackingNotification(ev);
  const scopeKey = `amadast:${String(ev.orderId || ev.oc || 'general')}`;
  const notifyFn = typeof deps?.showToast === 'function' ? deps.showToast : showToast;
  try {
    notifyFn(message, 'ok');
  } catch { /* ignore */ }

  const payload = {
    key: scopeKey,
    kind: 'announce',
    sender: 'آمادست',
    groupLabel: 'کد رهگیری ثبت شد',
    preview: message,
    channelId: '',
    peer: '',
    isDm: false,
    isWorkflow: true,
    orderId: String(ev.orderId || ''),
  };
  currentBanner = mergeBannerPayload(currentBanner, payload);
  renderBanner(currentBanner);

  if (state?.settings?.alerts?.enabled !== false && state?.settings?.alerts?.sound !== false) {
    playNotificationChime('chat');
  }
  triggerBrowserNotification(payload);
  return true;
}

export function handleIncomingWorkflowEvent(wf, deps = null) {
  if (!wf || typeof wf !== 'object') return false;
  if (wf.kind === 'amadast_tracking') {
    return handleIncomingAmadastTrackingEvent(wf, deps);
  }
  const ctx = deps?.ctx || ctxRef;
  const state = ctx?.store?.getState?.() || {};
  const role = ctx?.store?.getRoleState?.() || null;
  const myUser = deps?.user || sessionStore.getUser?.() || {};
  const myId = String(myUser.uid || myUser.id || '').trim();
  const myName = resolveUserDisplayName(state, myUser);
  const myNameNorm = normalizeChatAccountName(myName);

  // اقدام خود کاربر اعلان نمی‌شود
  if (myId && wf.actorId && String(wf.actorId).trim() === myId) return false;
  if (myNameNorm && normalizeChatAccountName(wf.actor || '') === myNameNorm) return false;

  const myRole = String(role?.role || myUser.role || '').trim().toLowerCase();
  const isAdminOrAcc = Boolean(role?.isAdmin) || myRole === 'admin' || myRole === 'accountant';
  const isOrderOwner = Boolean(
    (myId && wf.sellerUserId && String(wf.sellerUserId).trim() === myId) ||
    (myNameNorm && wf.seller && normalizeChatAccountName(wf.seller) === myNameNorm)
  );
  const isSellerRole = !isAdminOrAcc && myRole !== 'packer' && myRole !== 'viewer';
  const shouldNotify = isOrderOwner || isAdminOrAcc || (Boolean(wf.broadcast) && isSellerRole);
  if (!shouldNotify) return false;

  const evId = wf.id ? `wf:${wf.id}` : `wf:${wf.orderId || ''}:${wf.stage || ''}:${wf.reason || ''}`;
  if (!rememberSeenId(evId)) return false;

  const scopeKey = `wf:${String(wf.orderId || 'general')}`;
  unreadCounts[scopeKey] = (unreadCounts[scopeKey] || 0) + 1;
  syncBadgeAndTitle({ pulse: true });

  const ocLabel = wf.oc ? `#${faNumber(wf.oc)}` : '';
  const titleSender = wf.stage === 'with_seller'
    ? `رد انبار ${ocLabel}`.trim()
    : wf.stage === 'awaiting_seller_reply'
      ? `یادداشت/تأخیر انبار ${ocLabel}`.trim()
      : `تغییر وضعیت انبار ${ocLabel}`.trim();
  const detailParts = [
    wf.product ? String(wf.product).trim() : '',
    wf.reason ? String(wf.reason).trim() : '',
    wf.preview && wf.preview !== wf.reason ? String(wf.preview).trim() : '',
  ].filter(Boolean);
  const payload = {
    key: scopeKey,
    kind: wf.stage === 'with_seller' || wf.broadcast ? 'announce' : 'group',
    sender: titleSender,
    groupLabel: wf.stageLabel || 'بسته‌بندی و ارسال',
    preview: (detailParts.join(' · ') || 'سفارش نیازمند بررسی فروشنده است').slice(0, 140),
    channelId: '',
    peer: '',
    isDm: false,
    isWorkflow: true,
    orderId: String(wf.orderId || ''),
  };
  currentBanner = mergeBannerPayload(currentBanner, payload);
  renderBanner(currentBanner);

  if (state?.settings?.alerts?.enabled !== false) {
    if (state?.settings?.alerts?.sound !== false) {
      playNotificationChime('chat');
    }
    try {
      if (state?.settings?.alerts?.vibrate !== false) {
        navigator.vibrate?.([90, 50, 90]);
      }
    } catch {
      // ignore unsupported vibration
    }
  }
  triggerBrowserNotification(payload);
  return true;
}

async function pollLiveChatEvents() {
  if (pollRunning) return;
  pollRunning = true;
  let fails = 0;
  while (pollRunning) {
    try {
      const state = ctxRef?.store?.getState?.() || {};
      const role = ctxRef?.store?.getRoleState?.() || null;
      const myRole = String(role?.role || '').trim().toLowerCase();
      const canChat = !role || (myRole !== 'viewer' && hasPermission(role, 'chat.use'));
      const canPack = !role || (myRole !== 'viewer' && (hasPermission(role, 'packing.view') || hasPermission(role, 'w.pack')));
      if (
        !sessionStore.isAuthenticated?.() ||
        state?.settings?.backendMode !== 'rest' ||
        (!canChat && !canPack)
      ) {
        await new Promise((r) => setTimeout(r, 8000));
        continue;
      }
      const token = sessionStore.getToken();
      const res = await fetch(`${resolveServerApiBase(ctxRef.store)}/live/events?after=${liveSeq}&wait=20`, {
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'EmperorLeatherApp',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (res.status === 401) {
        pollRunning = false;
        sessionStore.clear('unauthorized');
        break;
      }
      if (res.status === 403) {
        await new Promise((r) => setTimeout(r, 20000));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const prevSeq = liveSeq;
      if (Number(data.seq || 0) < liveSeq) liveSeq = 0;
      liveSeq = Math.max(liveSeq, Number(data.seq || 0));
      fails = 0;
      if (prevSeq > 0) {
        for (const ev of data.items || []) {
          const evType = String(ev?.type || '').toLowerCase();
          if (
            ev?.kind === 'amadast_tracking' ||
            ev?.workflow?.kind === 'amadast_tracking' ||
            evType === 'amadast_tracking'
          ) {
            const payloadEv = ev?.kind === 'amadast_tracking'
              ? ev
              : (ev?.workflow?.kind === 'amadast_tracking' ? ev.workflow : (ev?.amadast || ev));
            handleIncomingAmadastTrackingEvent(payloadEv);
            continue;
          }
          if (evType === 'workflow' && ev.workflow) {
            handleIncomingWorkflowEvent(ev.workflow);
            refreshMyTasks({ triggerAlert: true, reason: 'live' }).catch(() => {});
            continue;
          }
          if (evType !== 'chat' || !ev.chat || !canChat) continue;
          const c = ev.chat;
          handleIncomingChatMessage({
            id: c.id || '',
            sender: c.from || '',
            dmTo: c.dmTo || '',
            isDm: Boolean(c.dmTo),
            channelId: c.channelId || 'ch_general',
            preview: c.preview || '',
            createdAt: Date.now(),
          });
        }
      }
    } catch {
      fails += 1;
      await new Promise((r) => setTimeout(r, Math.min(30000, 3000 * fails)));
    }
  }
}

/* ============================================================================
 * اعلان شناور «کار من» (Stage 2)
 * ============================================================================ */
const MY_TASKS_SNOOZE_PREFIX = 'emperor_my_tasks_snooze_v1_';
const MY_TASKS_SNOOZE_MS = 10 * 60 * 1000;
const MY_TASKS_POLL_MS = 60 * 1000;

const MT_ICO_BOX = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>';
const MT_ICO_TRUCK = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>';
const MT_ICO_CALC = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="11" x2="8.01" y2="11"/><line x1="12" y1="11" x2="12.01" y2="11"/><line x1="16" y1="11" x2="16.01" y2="11"/><line x1="8" y1="15" x2="8.01" y2="15"/><line x1="12" y1="15" x2="12.01" y2="15"/><line x1="16" y1="15" x2="16.01" y2="15"/></svg>';
const MT_ICO_USER = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const MT_ICO_CLOCK = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const MT_ICO_CLOCK_SM = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const MT_ICO_BELL_SM = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
const MT_ICO_OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5-7 7 7 7"/></svg>';

let myTasksItems = [];
let myTasksFloatEl = null;
let myTasksLastSig = '';
let myTasksFetching = false;
let myTasksSnoozeTimer = 0;
let myTasksPollTimer = 0;
let myTasksObserver = null;
let myTasksVisHandler = null;
let myTasksFocusHandler = null;
let myTasksWfUpdatedHandler = null;
let myTasksRefreshQueued = false;

export function formatWaitingFa(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const mins = Math.floor(safeMs / 60000);
  if (mins < 1) return 'کمتر از ۱ دقیقه';
  if (mins < 60) return `${faNumber(mins)} دقیقه`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `${faNumber(hours)} ساعت و ${faNumber(remMins)} دقیقه` : `${faNumber(hours)} ساعت`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${faNumber(days)} روز و ${faNumber(remHours)} ساعت` : `${faNumber(days)} روز`;
}

function getStageIconSvg(stage, overdue = false) {
  if (overdue && (stage === 'shipped_awaiting_close' || stage === 'closed')) return MT_ICO_CLOCK;
  if (stage === 'awaiting_warehouse' || stage === 'awaiting_warehouse_recheck') return MT_ICO_BOX;
  if (stage === 'ready_to_pack') return MT_ICO_TRUCK;
  if (stage === 'awaiting_accounting_review' || stage === 'pending_accounting_approval') return MT_ICO_CALC;
  if (stage === 'with_seller' || stage === 'awaiting_seller_reply' || stage === 'on_hold_deposit') return MT_ICO_USER;
  return MT_ICO_CLOCK;
}

function getMyTasksSnoozeUntil(nowMs = Date.now()) {
  try {
    const raw = localStorage.getItem(getStorageKey(MY_TASKS_SNOOZE_PREFIX));
    const until = Number(raw || 0);
    if (until > 0 && until <= nowMs) {
      localStorage.removeItem(getStorageKey(MY_TASKS_SNOOZE_PREFIX));
      return 0;
    }
    return until;
  } catch {
    return 0;
  }
}

export function snoozeMyTasks(durationMs = MY_TASKS_SNOOZE_MS, nowMs = Date.now()) {
  const until = nowMs + Math.max(1000, Number(durationMs) || MY_TASKS_SNOOZE_MS);
  try {
    localStorage.setItem(getStorageKey(MY_TASKS_SNOOZE_PREFIX), String(until));
  } catch { /* ignore */ }
  clearTimeout(myTasksSnoozeTimer);
  myTasksSnoozeTimer = window.setTimeout(() => {
    clearMyTasksSnooze();
  }, Math.max(1000, until - nowMs));
  renderMyTasksFloat({ animate: false });
  return until;
}

export function clearMyTasksSnooze() {
  clearTimeout(myTasksSnoozeTimer);
  myTasksSnoozeTimer = 0;
  try {
    localStorage.removeItem(getStorageKey(MY_TASKS_SNOOZE_PREFIX));
  } catch { /* ignore */ }
  renderMyTasksFloat({ animate: true });
}

export function hasBlockingOverlay() {
  if (typeof document === 'undefined') return false;
  const selectors = [
    '#login-gate',
    '#wf-v2-register-page',
    '#wf-dossier-page',
    '.pp-backdrop',
    '.dialog-backdrop',
    '.modal-backdrop',
    '.scanner-overlay',
    '.camera-overlay',
    '#qr-scanner-modal',
    '#barcode-scanner-modal',
    '[data-camera-open="1"]',
    'dialog.app-dialog[open]',
    '[role="dialog"]',
  ];
  for (const sel of selectors) {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      if (!el || el.id === 'my-tasks-float' || el.closest?.('#my-tasks-float')) continue;
      if (el.hidden) continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
      return true;
    }
  }
  return false;
}

function ensureMyTasksFloatEl() {
  if (myTasksFloatEl && myTasksFloatEl.isConnected) return myTasksFloatEl;
  const el = document.createElement('aside');
  el.id = 'my-tasks-float';
  el.className = 'my-tasks-float';
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;
  document.body.appendChild(el);
  myTasksFloatEl = el;
  return el;
}

let myTasksDismissCleanup = null;

function detachMyTasksDismissListeners() {
  if (myTasksDismissCleanup) {
    const fn = myTasksDismissCleanup;
    myTasksDismissCleanup = null;
    fn();
  }
}

function attachMyTasksDismissListeners(el) {
  detachMyTasksDismissListeners();
  const onEsc = (e) => {
    if (e.key === 'Escape' && el && !el.hidden && el.classList.contains('is-card')) {
      snoozeMyTasks(MY_TASKS_SNOOZE_MS);
    }
  };
  const onOutside = (e) => {
    if (el && !el.hidden && el.classList.contains('is-card') && !el.contains(e.target)) {
      snoozeMyTasks(MY_TASKS_SNOOZE_MS);
    }
  };
  document.addEventListener('keydown', onEsc);
  const timer = window.setTimeout(() => document.addEventListener('click', onOutside), 0);
  myTasksDismissCleanup = () => {
    clearTimeout(timer);
    document.removeEventListener('keydown', onEsc);
    document.removeEventListener('click', onOutside);
  };
}

function hideMyTasksFloat() {
  detachMyTasksDismissListeners();
  if (!myTasksFloatEl) return;
  myTasksFloatEl.hidden = true;
  myTasksFloatEl.classList.remove('is-open', 'is-pill', 'is-entering');
}

function playMyTasksAlertFeedback(state, overdue = false) {
  if (state?.settings?.alerts?.enabled === false) return;
  if (state?.settings?.alerts?.sound !== false) {
    playNotificationChime('chat');
  }
  try {
    if (state?.settings?.alerts?.vibrate !== false) {
      navigator.vibrate?.(overdue ? [110, 60, 110] : [75, 45, 75]);
    }
  } catch { /* ignore */ }
}

export function setMyTasksItemsForRender(items, { animate = false } = {}) {
  myTasksItems = Array.isArray(items) ? items : [];
  renderMyTasksFloat({ animate });
}

export function renderMyTasksFloat({ animate = false } = {}) {
  if (typeof document === 'undefined') return;
  if (!myTasksItems.length || hasBlockingOverlay()) {
    hideMyTasksFloat();
    return;
  }
  const el = ensureMyTasksFloatEl();
  const now = Date.now();
  const snoozeUntil = getMyTasksSnoozeUntil(now);
  const count = myTasksItems.length;

  if (snoozeUntil > now) {
    detachMyTasksDismissListeners();
    el.className = 'my-tasks-float is-pill is-open';
    el.innerHTML = `
      <button type="button" class="mt-pill-btn" data-mt-expand="1" aria-label="نمایش کار من">
        <span class="mt-pill-ico" aria-hidden="true">${MT_ICO_BELL_SM}</span>
        <span>کار من</span>
        <span class="mt-pill-count">${faNumber(count)}</span>
      </button>
    `;
    el.querySelector('[data-mt-expand]')?.addEventListener('click', () => {
      clearMyTasksSnooze();
    });
    el.hidden = false;
    return;
  }

  const top = myTasksItems[0];
  const ocLabel = top.oc ? `#${formatCodeFa(top.oc)}` : '';
  const moreCount = count - 1;
  const waitText = formatWaitingFa(top.waitingMs || (top.stageEnteredAt ? now - top.stageEnteredAt : 0));
  const stageIco = getStageIconSvg(top.stage, Boolean(top.overdue));

  el.className = `my-tasks-float is-card is-open${top.overdue ? ' is-overdue' : ''}${animate ? ' is-entering' : ''}`;
  el.innerHTML = `
    <div class="mt-top">
      <div class="mt-stage-ico" aria-hidden="true">${stageIco}</div>
      <div class="mt-meta">
        <div class="mt-title-row">
          <strong class="mt-title">پرونده ${esc(ocLabel)} منتظر شماست</strong>
          ${moreCount > 0 ? `<span class="mt-more">+${faNumber(moreCount)} دیگر</span>` : ''}
          <button type="button" class="mt-close-btn" data-mt-close="1" aria-label="بستن">×</button>
        </div>
        <div class="mt-sub">
          <span class="mt-customer">${esc(top.customerName || 'مشتری')}</span>
          <span class="mt-dot" aria-hidden="true">·</span>
          <span class="mt-wait">${MT_ICO_CLOCK_SM}<span>${esc(waitText)}</span></span>
        </div>
        <div class="mt-reason">${esc(top.reason || top.stageLabel || 'نیازمند اقدام شما')}</div>
      </div>
    </div>
    <div class="mt-actions">
      <button type="button" class="mt-btn-open" data-mt-open="${esc(top.orderId)}">${MT_ICO_OPEN}<span>باز کردن پرونده</span></button>
      <button type="button" class="mt-btn-snooze" data-mt-snooze="1">بعداً</button>
    </div>
  `;

  el.querySelector('[data-mt-close]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    snoozeMyTasks(MY_TASKS_SNOOZE_MS);
  });
  el.querySelector('[data-mt-snooze]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    snoozeMyTasks(MY_TASKS_SNOOZE_MS);
  });
  el.querySelector('[data-mt-open]')?.addEventListener('click', async (e) => {
    const orderId = e.currentTarget?.dataset?.mtOpen || '';
    if (!orderId || !ctxRef) return;
    hideMyTasksFloat();
    try {
      const { openOrderWorkflowModal } = await import('../modules/packingWorkflowModal.js');
      await openOrderWorkflowModal(ctxRef, orderId, {
        onUpdated: () => {
          refreshMyTasks({ triggerAlert: false, reason: 'action' }).catch(() => {});
        },
      });
    } finally {
      refreshMyTasks({ triggerAlert: false, reason: 'close' }).catch(() => {});
    }
  });
  el.hidden = false;
  attachMyTasksDismissListeners(el);
}

export async function refreshMyTasks({ triggerAlert = false, reason = '' } = {}) {
  if (typeof document === 'undefined' || !ctxRef?.store) return [];
  const state = ctxRef.store.getState?.() || {};
  const roleState = ctxRef.store.getRoleState?.() || null;
  const wfRole = resolveClientWorkflowRole(roleState);
  if (
    !sessionStore.isAuthenticated?.() ||
    state?.settings?.backendMode !== 'rest' ||
    wfRole === 'guest' ||
    wfRole === 'viewer'
  ) {
    myTasksItems = [];
    myTasksLastSig = '';
    hideMyTasksFloat();
    return [];
  }
  if (reason === 'login' && !pollRunning && typeof fetch === 'function') {
    pollLiveChatEvents().catch(() => {});
  }
  if (myTasksFetching) {
    myTasksRefreshQueued = true;
    return myTasksItems;
  }
  myTasksFetching = true;
  try {
    const res = await workflowApi.getMyTasks(ctxRef.store);
    if (!res?.ok) return myTasksItems;
    const nextItems = Array.isArray(res.data?.items) ? res.data.items : [];
    const nextSig = nextItems.map((it) => `${it.orderId}:${it.stage}`).join('|');
    const hadNew = Boolean(nextItems.length && nextSig !== myTasksLastSig);
    const shouldAlert = Boolean(
      nextItems.length &&
      triggerAlert &&
      (hadNew || reason === 'login' || reason === 'visibility') &&
      getMyTasksSnoozeUntil() <= Date.now() &&
      !hasBlockingOverlay()
    );
    myTasksItems = nextItems;
    myTasksLastSig = nextSig;
    renderMyTasksFloat({ animate: shouldAlert });
    if (shouldAlert) {
      playMyTasksAlertFeedback(state, Boolean(nextItems[0]?.overdue));
    }
    return myTasksItems;
  } catch {
    return myTasksItems;
  } finally {
    myTasksFetching = false;
    if (myTasksRefreshQueued) {
      myTasksRefreshQueued = false;
      window.setTimeout(() => {
        refreshMyTasks({ triggerAlert: false, reason: 'queued' }).catch(() => {});
      }, 200);
    }
  }
}

export function startChatAlerts(ctx) {
  ctxRef = ctx;
  if (started) return;
  started = true;
  if (typeof document !== 'undefined') {
    baseTitle = document.title.replace(/^\([۰-۹0-9]+\)\s*پیام جدید\s*—\s*/, '') || 'امپراطور پنل';
    myTasksVisHandler = () => {
      syncBadgeAndTitle({ pulse: false });
      if (!document.hidden) {
        refreshMyTasks({ triggerAlert: true, reason: 'visibility' }).catch(() => {});
      }
    };
    myTasksFocusHandler = () => {
      if (!document.hidden) {
        refreshMyTasks({ triggerAlert: false, reason: 'focus' }).catch(() => {});
      }
    };
    myTasksWfUpdatedHandler = () => {
      refreshMyTasks({ triggerAlert: false, reason: 'action' }).catch(() => {});
    };
    document.addEventListener('visibilitychange', myTasksVisHandler);
    window.addEventListener('focus', myTasksFocusHandler);
    window.addEventListener('emperor:workflow-updated', myTasksWfUpdatedHandler);

    if (typeof MutationObserver !== 'undefined' && document.body) {
      myTasksObserver = new MutationObserver(() => {
        if (!myTasksItems.length) return;
        const blocked = hasBlockingOverlay();
        if (blocked && myTasksFloatEl && !myTasksFloatEl.hidden) {
          hideMyTasksFloat();
        } else if (!blocked && (!myTasksFloatEl || myTasksFloatEl.hidden)) {
          renderMyTasksFloat({ animate: false });
        }
      });
      myTasksObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'open', 'style', 'class', 'data-camera-open'],
      });
    }
  }
  if (ctx?.store?.getState) {
    seedAndScanStore(ctx.store.getState());
  }
  if (ctx?.store?.subscribe) {
    unsubStore = ctx.store.subscribe((nextState) => seedAndScanStore(nextState));
  }
  if (typeof sessionStore.onExpired === 'function' && !unsubExpired) {
    unsubExpired = sessionStore.onExpired(() => {
      myTasksItems = [];
      myTasksLastSig = '';
      hideMyTasksFloat();
      hideChatAlertBanner();
    });
  }
  if (typeof fetch === 'function') {
    pollLiveChatEvents().catch(() => {});
    refreshMyTasks({ triggerAlert: true, reason: 'login' }).catch(() => {});
    if (typeof window !== 'undefined') {
      const remSnooze = getMyTasksSnoozeUntil() - Date.now();
      if (remSnooze > 0) {
        myTasksSnoozeTimer = window.setTimeout(() => clearMyTasksSnooze(), remSnooze);
      }
      myTasksPollTimer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        refreshMyTasks({ triggerAlert: true, reason: 'poll' }).catch(() => {});
      }, MY_TASKS_POLL_MS);
    }
  }
}

export function stopChatAlerts() {
  pollRunning = false;
  started = false;
  if (typeof unsubStore === 'function') {
    unsubStore();
    unsubStore = null;
  }
  if (typeof unsubExpired === 'function') {
    unsubExpired();
    unsubExpired = null;
  }
  if (myTasksVisHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', myTasksVisHandler);
    myTasksVisHandler = null;
  }
  if (myTasksFocusHandler && typeof window !== 'undefined') {
    window.removeEventListener('focus', myTasksFocusHandler);
    myTasksFocusHandler = null;
  }
  if (myTasksWfUpdatedHandler && typeof window !== 'undefined') {
    window.removeEventListener('emperor:workflow-updated', myTasksWfUpdatedHandler);
    myTasksWfUpdatedHandler = null;
  }
  if (myTasksObserver) {
    myTasksObserver.disconnect();
    myTasksObserver = null;
  }
  clearTimeout(myTasksSnoozeTimer);
  myTasksSnoozeTimer = 0;
  clearInterval(myTasksPollTimer);
  myTasksPollTimer = 0;
  myTasksItems = [];
  myTasksLastSig = '';
  hideMyTasksFloat();
  hideChatAlertBanner();
  seenMsgIds.clear();
  unreadCounts = {};
  seededFromState = false;
}
