/**
 * ماژول تنبل اعلان‌های برجسته‌ی چت تیمی و گروه‌ها (درون برنامه و پس‌زمینه وب)
 *
 * - بدون تغییر سرور یا liveSync: پیام‌ها هم از رویداد live/events و هم از تغییرات state.teamChat پایش می‌شوند.
 * - پیام خود کاربر (پس از نرمال‌سازی ی/ک عربی، نیم‌فاصله و فاصله اضافه) هرگز اعلان نمی‌شود.
 * - پیام‌های پشت‌سرهم در یک بنر جمع می‌شوند؛ گروه بی‌صدا شده فقط نشان عددی دارد؛ پیام خصوصی همیشه اعلان می‌دهد.
 */

import { esc, sessionStore, resolveUserDisplayName, hasPermission } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { playNotificationChime } from './jalaliPicker.js';
import { resolveServerApiBase } from './invitePage.js';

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
export function handleIncomingWorkflowEvent(wf, deps = null) {
  if (!wf || typeof wf !== 'object') return false;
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

  if (state?.settings?.alerts?.sound !== false) {
    playNotificationChime('chat');
  }
  try {
    navigator.vibrate?.([90, 50, 90]);
  } catch {
    // ignore unsupported vibration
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
          if (evType === 'workflow' && ev.workflow) {
            handleIncomingWorkflowEvent(ev.workflow);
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

export function startChatAlerts(ctx) {
  ctxRef = ctx;
  if (started) return;
  started = true;
  if (typeof document !== 'undefined') {
    baseTitle = document.title.replace(/^\([۰-۹0-9]+\)\s*پیام جدید\s*—\s*/, '') || 'امپراطور پنل';
    document.addEventListener('visibilitychange', () => {
      syncBadgeAndTitle({ pulse: false });
    });
  }
  if (ctx?.store?.getState) {
    seedAndScanStore(ctx.store.getState());
  }
  if (ctx?.store?.subscribe) {
    unsubStore = ctx.store.subscribe((nextState) => seedAndScanStore(nextState));
  }
  if (typeof fetch === 'function') {
    pollLiveChatEvents().catch(() => {});
  }
}

export function stopChatAlerts() {
  pollRunning = false;
  started = false;
  if (typeof unsubStore === 'function') {
    unsubStore();
    unsubStore = null;
  }
  hideChatAlertBanner();
  seenMsgIds.clear();
  unreadCounts = {};
  seededFromState = false;
}
