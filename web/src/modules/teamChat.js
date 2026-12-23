/**
 * ماژول تمام‌صفحه «گروه و کانال‌ها، چت تیمی خصوصی و وظایف روزانه/هفتگی»
 *
 * بازسازی مطابق مرجع old:
 * ۱) هدر قهوه‌ای/زرشکی تیره تمام‌صفحه با شمارنده پیام/وظیفه
 * ۲) بخش گروه (channels): ۴ کانال دسته‌بندی‌شده (عمومی: گفتگوی عمومی؛ کار روزانه: سفارش‌ها، پشتیبانی و تماس؛ مدیریت: اعلان‌ها) + فهرست همکاران با شروع گفتگوی مستقیم
 * ۳) بخش چت تیمی (dms): فهرست همکاران + حباب پیام و نوار ورودی ثابت پایین
 * ۴) بخش وظایف (tasks): تمام‌صفحه و بدون سرریز افقی در موبایل، تب‌های «وظایف من»، «از طرف مدیر» و «تعیین برای همکاران»، دسته‌بندی «روزانه / هفتگی» و فرم واکنش‌گرای «وظیفهٔ جدید»
 */

import { esc, cleanText, uid, can, sessionStore, ROLE_PRESETS, resolveUserDisplayName } from '../core/security.js';
import { DELEGATION_ACTION_LABELS } from '../core/delegationSecurity.js';
import { faNumber, normalizePersian, toJalaliISO } from '../core/jalali.js';
import { playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';
import {
  dmThreadIdClient,
  highlightMentionsHtml,
  renderReplyQuoteHtml,
  renderAttachmentBubbleHtml,
  renderLinkedEntityHtml,
  filterTeamChatMessages,
  renderRichComposerExtrasHtml,
} from '../ui/teamChatRich.js';
import {
  uploadChatAttachment,
  fetchAuthenticatedAttachmentUrl,
  sendChatTyping,
  fetchChatTyping,
  fetchPrivateDmThread,
} from '../services/chatMedia.js';
import {
  getLastReadAt,
  markScopeRead,
  setActiveChatScope,
  isChannelMuted,
  setChannelMute,
  sortChannelsUnreadFirst,
  normalizeChatAccountName,
  checkDueTaskReminders,
  computeTaskDueMs,
} from '../ui/chatAlerts.js';
import {
  readCachedTeamDirectory,
  fetchTeamDirectory,
  normalizePersonName,
} from '../ui/teamDirectory.js';

let _accEnginePromise = null;
let _accEngineMod = null;
let _delModalMod = null;

function ensureDelegationModules(onReady) {
  if (_accEngineMod && _delModalMod) return;
  if (!_accEnginePromise) {
    _accEnginePromise = Promise.all([
      import('../core/accountingEngine.js'),
      import('./delegationModal.js'),
    ])
      .then(([accMod, delMod]) => {
        _accEngineMod = accMod;
        _delModalMod = delMod;
        try {
          accMod.accRepo.expireDueDelegations();
        } catch {
          /* ignore */
        }
        onReady?.();
      })
      .catch(() => {
        _accEnginePromise = null;
      });
  }
}

function getLiveDelegationsMap() {
  try {
    const list = _accEngineMod?.accRepo?.getData()?.delegations || [];
    return new Map(list.filter((d) => d?.id && !d.deletedAt).map((d) => [d.id, d]));
  } catch {
    return new Map();
  }
}

function renderDelegationBubbleCardHtml(card, delivMap, isPrivActor) {
  if (!card || card.type !== 'delegation' || !card.delegationId) return '';
  const live = delivMap.get(card.delegationId);
  const status = live?.status || card.status || 'active';
  const exp = Number(live?.expiresAt ?? card.expiresAt ?? 0);
  const now = Date.now();
  const effStatus = (status === 'active' || status === 'pending_approval') && exp > 0 && exp <= now ? 'expired' : status;
  const stMetaMap = _delModalMod?.DELEGATION_STATUS_META || {
    pending_approval: { label: '⏳ در انتظار تأیید مدیر', cls: 'pill-warn' },
    active: { label: '🟢 فعال', cls: 'pill-ok' },
    revoked: { label: '🚫 لغوشده', cls: 'pill-bad' },
    expired: { label: '⌛ منقضی‌شده', cls: 'pill-muted' },
    completed: { label: '✅ تکمیل‌شده', cls: 'pill-info' },
  };
  const stMeta = stMetaMap[effStatus] || { label: effStatus, cls: 'pill-muted' };
  const remTxt = live && _delModalMod?.formatDelegationRemaining
    ? _delModalMod.formatDelegationRemaining(live, now)
    : exp > now
      ? `${faNumber(Math.max(1, Math.ceil((exp - now) / 3_600_000)))} ساعت مانده`
      : effStatus === 'expired'
        ? 'منقضی‌شده'
        : '';
  const scopeActions = Array.isArray(live?.scope?.actions) ? live.scope.actions : (Array.isArray(card.actions) ? card.actions : []);
  const actionLabels = scopeActions.map((a) => DELEGATION_ACTION_LABELS[a] || a).join('، ');
  const sub = live?.pendingSubmission;
  const isActive = effStatus === 'active';
  const isPendingAcc = effStatus === 'pending_approval';
  const hasPendingSub = sub?.approvalStatus === 'pending_accountant';

  return `
    <div class="tc-task-card-bubble stack gap-xs">
      <div class="toolbar justify-between">
        <span class="pill ${esc(stMeta.cls)}">${esc(stMeta.label)}</span>
        ${remTxt ? `<span class="small muted">${esc(remTxt)}</span>` : ''}
      </div>
      ${card.dueDate ? `<div class="small muted">📅 سررسید: ${faNumber(card.dueDate)}</div>` : ''}
      ${actionLabels ? `<div class="small muted">🔐 مجوزها: ${esc(actionLabels)}</div>` : ''}
      ${
        sub
          ? `<div class="small ${sub.approvalStatus === 'pending_accountant' ? 'warn-text' : sub.approvalStatus === 'approved' ? 'ok-text' : 'bad-text'}">
               ${
                 sub.approvalStatus === 'pending_accountant'
                   ? `⏳ نتیجه ثبت‌شده (${esc(sub.submittedBy)}) در انتظار تأیید حسابدار است.`
                   : sub.approvalStatus === 'approved'
                     ? `✅ توسط ${esc(sub.reviewedBy || 'حسابدار')} تأیید نهایی شد.`
                     : `✕ رد شده: ${esc(sub.rejectReason || '')}`
               }
             </div>`
          : ''
      }
      <div class="tc-card-actions toolbar gap-xs">
        ${isActive ? `<button type="button" class="btn btn-xs" data-del-open="${esc(card.delegationId)}">📂 باز کردن رکورد</button>` : ''}
        ${isActive ? `<button type="button" class="btn btn-xs btn-primary" data-del-submit="${esc(card.delegationId)}">📝 ثبت نتیجه / رسید</button>` : ''}
        ${isPrivActor && isPendingAcc ? `<button type="button" class="btn btn-xs btn-gold" data-del-approve-acc="${esc(card.delegationId)}">✓ تأیید دسترسی</button>` : ''}
        ${isPrivActor && hasPendingSub ? `<button type="button" class="btn btn-xs btn-gold" data-del-review="${esc(card.delegationId)}">🧾 بررسی و تأیید نتیجه</button>` : ''}
        ${isPrivActor && (isActive || isPendingAcc) ? `<button type="button" class="btn btn-xs btn-danger" data-del-revoke="${esc(card.delegationId)}">🚫 لغو فوری</button>` : ''}
      </div>
    </div>
  `;
}

const CHANNEL_CATEGORIES = Object.freeze([
  { key: 'عمومی', label: 'عمومی' },
  { key: 'کار روزانه', label: 'کار روزانه' },
  { key: 'مدیریت', label: 'مدیریت' },
]);

const WEEKDAYS = Object.freeze(['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه']);

const TC_FEED_PAGE_SIZE = 50;

let activeTab = 'channels'; // 'channels' | 'dms' | 'tasks'
let activeChannelId = 'ch_general';
let activePeer = '';
let mobilePane = 'list'; // 'list' | 'chat'
let taskTab = 'mine'; // 'mine' | 'given' | 'mgr'
let taskScopeFilter = 'all'; // 'all' | 'daily' | 'weekly'
let feedLimit = TC_FEED_PAGE_SIZE;
let chatSearchQuery = '';
let chatSearchOpen = false;
let listSearchQuery = '';
let replyDraft = null; // { id, sender, body }
let linkDraft = null; // { type: 'order'|'customer', id, label }
let mentionBarOpen = false;
let typingUsers = [];
let typingTimer = null;
let lastTypingSentAt = 0;
let activeRecorder = null;
let activeRecChunks = [];
let activeRecStartedAt = 0;
let activeRecTick = null;
let isRecordingVoice = false;
let recSeconds = 0;
let muteMenuOpen = false;
const auditedDmThreads = new Set();

function formatMsgTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function formatLastSeenFa(lastSeenAt, nowMs = Date.now()) {
  if (!lastSeenAt) return '';
  const ts = typeof lastSeenAt === 'number' ? lastSeenAt : Date.parse(String(lastSeenAt));
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = nowMs - ts;
  if (diff < 120_000) return 'آنلاین';
  try {
    const seenDate = new Date(ts);
    const todayIso = toJalaliISO(new Date(nowMs));
    const seenIso = toJalaliISO(seenDate);
    const hm = seenDate.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    if (seenIso === todayIso) return `آخرین بازدید امروز ساعت ${hm}`;
    const yest = new Date(nowMs - 86_400_000);
    if (seenIso === toJalaliISO(yest)) return `آخرین بازدید دیروز ساعت ${hm}`;
    return `آخرین بازدید ${faNumber(seenIso)} ساعت ${hm}`;
  } catch {
    return '';
  }
}

function samePerson(a, b) {
  const na = normalizePersonName(a || '');
  const nb = normalizePersonName(b || '');
  return Boolean(na && nb && na === nb);
}

function isCurrentUserPerson(personName, me, sessionUser, isAdmin) {
  if (!personName) return true;
  if (samePerson(personName, me)) return true;
  if (sessionUser?.name && samePerson(personName, sessionUser.name)) return true;
  if (sessionUser?.email && samePerson(personName, sessionUser.email)) return true;
  if (isAdmin && /^(مدیر\s*کل|admin|ادمین)$/i.test(normalizePersonName(personName))) return true;
  return false;
}

function ensureChannelsList(rawChannels) {
  const defaults = [
    { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬', category: 'عمومی' },
    { id: 'ch_orders', name: 'سفارش‌ها', icon: '📦', category: 'کار روزانه' },
    { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️', category: 'کار روزانه' },
    { id: 'ch_announce', name: 'اعلان‌ها', icon: '📣', category: 'مدیریت' },
  ];
  const map = new Map();
  for (const ch of Array.isArray(rawChannels) ? rawChannels : []) {
    if (ch?.id) map.set(ch.id, { ...ch });
  }
  const merged = [];
  for (const def of defaults) {
    const cur = map.get(def.id);
    merged.push(cur ? { ...def, ...cur, category: cur.category || def.category } : def);
    map.delete(def.id);
  }
  for (const extra of map.values()) {
    merged.push({ ...extra, category: extra.category || 'عمومی' });
  }
  return merged;
}

export function mountTeamChatInto(
  hostEl,
  ctx,
  { initialTab = '', initialChannelId = '', initialPeer = '', close = () => {}, embedded = false, hideTopTabs = false, onStatsChange = null, onTabChange = null } = {}
) {
  const roleCheck = ctx?.store?.getRoleState?.();
  if (roleCheck && !can(roleCheck, 'chat.use')) {
    hostEl.innerHTML =
      '<div class="empty-state"><strong>🔒 دسترسی به چت تیمی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از چت تیمی را ندارد.</p></div>';
    return () => {};
  }
  if (initialTab) activeTab = initialTab;
  if (initialChannelId) {
    activeTab = 'channels';
    activeChannelId = initialChannelId;
    mobilePane = 'chat';
  } else if (initialPeer) {
    activeTab = 'dms';
    activePeer = initialPeer;
    mobilePane = 'chat';
  } else {
    mobilePane = 'list';
  }
  feedLimit = TC_FEED_PAGE_SIZE;
  muteMenuOpen = false;
  const wrappedClose = () => {
    setActiveChatScope('');
    close();
  };
  document.getElementById('app-dialog')?.addEventListener('close', () => setActiveChatScope(''), { once: true });

  const renderInto = (bodyEl, closeFn) => {
    const state = ctx.store.getState();
    const role = ctx.store.getRoleState();
    const isAdmin = Boolean(role?.isAdmin || role?.role === 'admin' || can(role, 'admin.roles'));
    const canSupervise = Boolean(isAdmin || can(role, 'chat.supervise'));
    const isPrivActor = Boolean(isAdmin || can(role, 'acc.edit'));
    const me = resolveUserDisplayName(state, sessionStore.getUser());
    const myRoleLabel = String(role?.label || 'همکار').trim();

    ensureDelegationModules(() => {
      if (bodyEl.isConnected) renderInto(bodyEl, close);
    });
    if (_accEngineMod) {
      try {
        _accEngineMod.accRepo.expireDueDelegations();
      } catch {
        /* ignore */
      }
    }
    const delivMap = getLiveDelegationsMap();

    const tc = state.teamChat || {};
    const channels = ensureChannelsList(tc.channels);
    const messages = Array.isArray(tc.messages) ? tc.messages : [];
    const dms = Array.isArray(tc.dms) ? tc.dms : [];
    const tasks = Array.isArray(tc.tasks) ? tc.tasks : [];

    // فهرست همکاران فقط از منبع واحد (/api/v1/team/directory و کش آفلاین؛ بدون state.users یا lists.sellers)
    const dirPeople = readCachedTeamDirectory();
    if (!bodyEl.dataset.dirFetched) {
      bodyEl.dataset.dirFetched = '1';
      fetchTeamDirectory(ctx.store).then((res) => {
        if (res?.people?.length && bodyEl.isConnected) {
          const prevKey = dirPeople.map((p) => p.name).join('|');
          const nextKey = res.people.map((p) => p.name).join('|');
          if (prevKey !== nextKey) renderInto(bodyEl, close);
        }
      }).catch(() => {});
    }
    const sessionUser = sessionStore.getUser();
    const userRoleMap = new Map();
    const userLastSeenMap = new Map();
    for (const u of dirPeople) {
      if (u?.name) {
        const lbl = u.title || ROLE_PRESETS[u.roleKey]?.label || u.role || 'همکار';
        const nk = normalizePersonName(u.name);
        userRoleMap.set(nk, lbl);
        userRoleMap.set(normalizePersian(u.name), lbl);
        if (u.lastSeenAt) {
          userLastSeenMap.set(nk, u.lastSeenAt);
          userLastSeenMap.set(normalizePersian(u.name), u.lastSeenAt);
        }
      }
    }
    userRoleMap.set(normalizePersonName(me), myRoleLabel);
    userRoleMap.set(normalizePersian(me), myRoleLabel);
    const seenCol = new Set();
    const colleagues = [];
    for (const p of dirPeople) {
      const n = String(p?.name || '').trim();
      const nk = normalizePersonName(n);
      if (!n || !nk || seenCol.has(nk) || isCurrentUserPerson(n, me, sessionUser, isAdmin)) continue;
      seenCol.add(nk);
      colleagues.push(n);
    }
    checkDueTaskReminders(tasks, me);

    if (!channels.some((c) => c.id === activeChannelId) && channels[0]) {
      activeChannelId = channels[0].id;
    }
    if ((!activePeer || !colleagues.includes(activePeer)) && colleagues[0]) {
      activePeer = colleagues[0];
    }

    const activeChannel = channels.find((c) => c.id === activeChannelId) || channels[0];
    const openTasksCount = tasks.filter((t) => !t.done).length;
    const givenOpenCount = tasks.filter((t) => !t.done && t.kind === 'assigned' && samePerson(t.assignee, me)).length;
    const mineOpenCount = tasks.filter((t) => !t.done && t.kind !== 'assigned' && samePerson(t.assignee, me)).length;

    let headerIcon = '👥';
    let headerTitle = 'گروه و کانال‌ها';
    let headerCounter = `${faNumber(channels.length)} کانال · ${faNumber(messages.length)} پیام`;
    if (activeTab === 'dms') {
      headerIcon = '💬';
      headerTitle = 'چت تیمی همکاران';
      headerCounter = `${faNumber(colleagues.length)} همکار · ${faNumber(dms.length)} پیام`;
    } else if (activeTab === 'tasks') {
      headerIcon = '✅';
      headerTitle = 'وظایف روزانه و هفتگی';
      headerCounter = `${faNumber(openTasksCount)} انجام‌نشده از ${faNumber(tasks.length)}`;
    }

    let contentHtml = '';

    const pinnedMap = tc.pinned && typeof tc.pinned === 'object' ? tc.pinned : {};
    const receiptsMap = tc.readReceipts && typeof tc.readReceipts === 'object' ? tc.readReceipts : {};
    const currentScopeKey = activeTab === 'dms' ? dmThreadIdClient(me, activePeer) : `ch:${activeChannelId}`;

    const renderBubbleInner = (m, isDmScope) => {
      const mine = samePerson(m.sender, me);
      const sRole = mine
        ? myRoleLabel
        : userRoleMap.get(normalizePersian(m.sender)) || 'همکار';
      const isPinned = pinnedMap[currentScopeKey] === m.id;
      const peerReceipt = isDmScope ? receiptsMap[`${currentScopeKey}|${normalizePersian(activePeer)}`] || 0 : 0;
      const seenTick = mine && isDmScope ? (peerReceipt >= (m.createdAt || 0) ? '✓✓ دیده شد' : '✓ ارسال شد') : '';
      return `
        <div class="fs-bubble ${mine ? 'is-self' : 'is-peer'} ${isPinned ? 'is-pinned' : ''}">
          <div class="fs-bubble-meta">
            <span class="tc-sender-line">
              <strong>${esc(m.sender)}</strong>
              <span class="tc-role-chip">${esc(sRole)}</span>
              ${isPinned ? '<span class="tc-pin-tag">📌 سنجاق</span>' : ''}
            </span>
            <span class="tc-meta-right">
              <span>${esc(formatMsgTime(m.createdAt))}</span>
              ${seenTick ? `<span class="tc-seen-tick">${esc(seenTick)}</span>` : ''}
            </span>
          </div>
          ${renderReplyQuoteHtml(m.replyTo)}
          ${m.body ? `<div class="fs-bubble-text">${highlightMentionsHtml(m.body, colleagues)}</div>` : ''}
          ${renderAttachmentBubbleHtml(m.attachment)}
          ${renderLinkedEntityHtml(m.link)}
          ${isDmScope ? renderDelegationBubbleCardHtml(m.card, delivMap, isPrivActor) : ''}
          <div class="tc-bubble-tools">
            <button type="button" class="tc-mini-act" data-tc-reply="${esc(m.id)}" data-tc-reply-sender="${esc(m.sender)}" data-tc-reply-body="${esc(String(m.body || m.attachment?.fileName || '').slice(0, 80))}">↩ پاسخ</button>
            <button type="button" class="tc-mini-act" data-tc-pin="${esc(m.id)}">${isPinned ? 'برداشتن سنجاق' : '📌 سنجاق'}</button>
          </div>
        </div>
      `;
    };

    const renderPinnedBanner = (list) => {
      const pid = pinnedMap[currentScopeKey];
      if (!pid) return '';
      const msg = (list || []).find((x) => x.id === pid);
      if (!msg) return '';
      return `<div class="tc-pinned-bar">
        <span>📌 <strong>${esc(msg.sender)}:</strong> ${esc(String(msg.body || msg.attachment?.fileName || '').slice(0, 80))}</span>
        <button type="button" class="btn btn-xs" data-tc-pin="${esc(msg.id)}" aria-label="حذف سنجاق">✕</button>
      </div>`;
    };

    const renderSearchBar = () =>
      chatSearchOpen
        ? `<div class="tc-inchat-search">
            <input class="input" id="tc-search-inp" type="search" value="${esc(chatSearchQuery)}" placeholder="جستجو در پیام‌های این گفتگو..." />
            <button type="button" class="btn btn-xs" id="tc-search-clear">✕</button>
          </div>`
        : '';

    const renderRichComposerControls = (placeholder, formId, inputId) => `
      <div class="tc-upload-status" id="tc-upload-status" hidden></div>
      ${renderRichComposerExtrasHtml({
        replyDraft,
        linkDraft,
        recording: isRecordingVoice,
        recordSec: recSeconds,
        showMentionBar: mentionBarOpen,
        colleagues,
      })}
      <form ${formId === 'tc-dm-form' ? 'id="tc-dm-form"' : 'id="tc-form"'} class="fs-composer">
        <div class="fs-composer-row tc-composer-rich">
          <button type="button" class="tc-ico-btn" id="tc-attach-btn" title="ارسال فایل یا عکس" aria-label="پیوست فایل">📎</button>
          <input type="file" id="tc-file-inp" accept="image/jpeg,image/png,image/webp,application/pdf,.xlsx,.xls,.csv,audio/*" hidden />
          <button type="button" class="tc-ico-btn" id="tc-cam-btn" title="گرفتن عکس با دوربین" aria-label="دوربین">📷</button>
          <input type="file" id="tc-cam-inp" accept="image/jpeg,image/png,image/webp" capture="environment" hidden />
          <button type="button" class="tc-ico-btn ${isRecordingVoice ? 'is-rec' : ''}" id="tc-voice-btn" title="ضبط پیام صوتی" aria-label="ضبط صدا">🎙</button>
          <button type="button" class="tc-ico-btn" id="tc-mention-btn" title="منشن همکار" aria-label="منشن همکار">@</button>
          <input
            class="fs-composer-input"
            id="${inputId}"
            placeholder="${esc(placeholder)}"
            autocomplete="off"
          />
          <button type="submit" class="fs-send-btn" aria-label="ارسال">➤</button>
        </div>
      </form>
    `;

    const renderListSearchHtml = () => `
      <div class="tc-list-search-wrap">
        <input type="search" class="input tc-list-search-in" id="tc-list-search" value="${esc(listSearchQuery)}" placeholder="جستجو در گفتگوها..." aria-label="جستجو در گفتگوها" />
      </div>
    `;
    const listNormQ = normalizePersonName(listSearchQuery);
    const matchesListQuery = (label) => !listNormQ || normalizePersonName(label).includes(listNormQ);

    // ─── ۱) بخش گروه: کانال‌ها + فهرست همکاران ───
    if (activeTab === 'channels') {
      const chStats = new Map();
      const feed = [];
      for (let i = 0; i < messages.length; i += 1) {
        const m = messages[i];
        let st = chStats.get(m.channelId);
        if (!st) {
          st = { count: 0, last: null };
          chStats.set(m.channelId, st);
        }
        st.count += 1;
        st.last = m;
        if (m.channelId === activeChannelId) feed.push(m);
      }
      const dmCountsByPeer = new Map();
      for (let i = 0; i < dms.length; i += 1) {
        const k = normalizePersian(dms[i].peer || '');
        if (k) dmCountsByPeer.set(k, (dmCountsByPeer.get(k) || 0) + 1);
      }
      const filteredFeed = filterTeamChatMessages(feed, chatSearchQuery);
      const visibleFeed = filteredFeed.length > feedLimit ? filteredFeed.slice(-feedLimit) : filteredFeed;
      const chScope = `ch:${activeChannelId}`;
      const chLastReadBefore = getLastReadAt(chScope);
      const chUnreadMap = {};
      for (const ch of channels) {
        const sc = `ch:${ch.id}`;
        const lr = getLastReadAt(sc);
        let uc = 0;
        for (let i = 0; i < messages.length; i += 1) {
          const m = messages[i];
          if (m.channelId === ch.id && !samePerson(m.sender, me) && Number(m.createdAt || 0) > lr) uc += 1;
        }
        chUnreadMap[sc] = uc;
      }
      const chMuted = isChannelMuted(activeChannelId, false);
      if (mobilePane === 'chat') {
        setActiveChatScope(chScope);
      } else {
        setActiveChatScope('');
      }
      const orderedChannels = sortChannelsUnreadFirst(channels, chUnreadMap);
      const unreadTop = orderedChannels.filter((c) => chUnreadMap[`ch:${c.id}`] > 0);
      const renderChItem = (ch) => {
        if (!matchesListQuery(ch.name)) return '';
        const st = chStats.get(ch.id);
        const unread = chUnreadMap[`ch:${ch.id}`] || 0;
        const muted = isChannelMuted(ch.id, false);
        const last = st ? st.last : null;
        return `
          <button
            type="button"
            class="fs-thread-item tc-min-row ${ch.id === activeChannelId ? 'active' : ''} ${unread > 0 ? 'is-unread' : ''}"
            data-tc-ch="${esc(ch.id)}"
          >
            <span class="fs-thread-avatar is-ch">${esc(ch.icon || '💬')}</span>
            <span class="fs-thread-info">
              <span class="fs-thread-row">
                <strong class="fs-thread-name">${esc(ch.name)}${muted ? ' 🔕' : ''}</strong>
                <span class="tc-row-time">${esc(last ? formatMsgTime(last.createdAt) : '')}</span>
              </span>
              <span class="fs-thread-row">
                <span class="fs-thread-preview">${esc(last ? `${last.sender}: ${last.body || last.attachment?.fileName || 'فایل'}` : 'بدون پیام')}</span>
                ${unread > 0 ? `<span class="fs-thread-badge is-unread-cnt">${faNumber(unread)}</span>` : ''}
              </span>
            </span>
          </button>
        `;
      };
      const unreadSectionHtml = unreadTop.length
        ? `<div class="fs-cat-group"><div class="fs-cat-title">خوانده‌نشده (${faNumber(unreadTop.length)})</div>${unreadTop.map(renderChItem).join('')}</div>`
        : '';
      const groupedChannelsHtml =
        unreadSectionHtml +
        CHANNEL_CATEGORIES.map((cat) => {
          const list = channels.filter((c) => (c.category || 'عمومی') === cat.key && !(chUnreadMap[`ch:${c.id}`] > 0));
          if (!list.length) return '';
          return `
            <div class="fs-cat-group">
              <div class="fs-cat-title">${esc(cat.label)}</div>
              ${list.map(renderChItem).join('')}
            </div>
          `;
        }).join('');
      const renderFeedWithUnreadDivider = (list, lastReadTs, isDmScope) => {
        let inserted = false;
        return list
          .map((m) => {
            const isNew = !inserted && lastReadTs > 0 && !samePerson(m.sender, me) && Number(m.createdAt || 0) > lastReadTs;
            if (isNew) inserted = true;
            return `${isNew ? '<div class="tc-unread-divider"><span>پیام‌های جدید</span></div>' : ''}${renderBubbleInner(m, isDmScope)}`;
          })
          .join('');
      };

      const colleaguesInGroupHtml = `
        <div class="fs-cat-group">
          <div class="fs-cat-title">فهرست همکاران (${faNumber(colleagues.length)})</div>
          ${
            colleagues.length
              ? colleagues
                  .map((peer) => {
                    const pInit = peer.charAt(0) || 'ه';
                    const pNorm = normalizePersian(peer);
                    const pRole = userRoleMap.get(pNorm) || 'همکار تیم';
                    const dmCount = dmCountsByPeer.get(pNorm) || 0;
                    return `
                      <button type="button" class="fs-thread-item" data-tc-jump-dm="${esc(peer)}">
                        <span class="fs-thread-avatar is-peer">${esc(pInit)}</span>
                        <span class="fs-thread-info">
                          <span class="fs-thread-row">
                            <strong class="fs-thread-name">${esc(peer)}</strong>
                            ${dmCount ? `<span class="fs-thread-badge">${faNumber(dmCount)}</span>` : '<span class="fs-peer-tag">چت خصوصی</span>'}
                          </span>
                          <span class="fs-thread-preview">${esc(pRole)}</span>
                        </span>
                      </button>
                    `;
                  })
                  .join('')
              : '<p class="small muted fs-pad">همکاری ثبت نشده است.</p>'
          }
        </div>
      `;

      contentHtml = `
        <div class="fs-chat-body">
          <aside class="fs-chat-sidebar ${mobilePane === 'list' ? 'is-mobile-active' : ''}" aria-label="کانال‌های گروه و فهرست همکاران">
            ${renderListSearchHtml()}
            <div class="fs-thread-scroll">
              ${groupedChannelsHtml}
              ${colleaguesInGroupHtml}
            </div>
            <button type="button" class="tc-fab" id="tc-new-chat-fab" aria-label="گفتگوی جدید" title="گفتگوی جدید">＋</button>
          </aside>

          <div class="fs-chat-main ${mobilePane === 'chat' ? 'is-mobile-active' : ''}">
            <div class="fs-chat-subhead">
              <button type="button" class="fs-back-btn" id="tc-back-list">→ کانال‌ها</button>
              <div class="fs-subhead-peer">
                <span class="fs-thread-avatar is-ch is-sm">${esc(activeChannel?.icon || '💬')}</span>
                <div class="fs-subhead-ident">
                  <strong>${esc(activeChannel?.name || 'کانال')}</strong>
                  <span class="small muted">${typingUsers.length ? `${esc(typingUsers.join('، '))} در حال تایپ…` : `${esc(activeChannel?.category || 'عمومی')} · ${faNumber(feed.length)} پیام`}</span>
                </div>
              </div>
              <div class="tc-mute-row">
                <button type="button" class="tc-ico-btn" id="tc-mute-toggle" title="بی‌صدا کردن گروه" aria-label="بی‌صدا کردن گروه">${chMuted ? '🔕' : '🔔'}</button>
                <button type="button" class="tc-ico-btn" id="tc-search-toggle" aria-label="جستجو در کانال">🔍</button>
              </div>
            </div>
            ${
              muteMenuOpen
                ? `<div class="tc-mute-menu" id="tc-mute-menu">
                    <button type="button" class="btn btn-xs" data-tc-mute="1h">۱ ساعت</button>
                    <button type="button" class="btn btn-xs" data-tc-mute="today">امروز</button>
                    <button type="button" class="btn btn-xs" data-tc-mute="forever">همیشه</button>
                    ${chMuted ? '<button type="button" class="btn btn-xs btn-gold" data-tc-mute="off">روشن کردن اعلان</button>' : ''}
                  </div>`
                : ''
            }
            ${renderSearchBar()}
            ${renderPinnedBanner(feed)}

            <div class="fs-chat-feed" id="tc-feed">
              ${
                filteredFeed.length > visibleFeed.length
                  ? `<div class="toolbar justify-center mb-2">
                       <button type="button" class="btn btn-sm" id="tc-feed-more">نمایش پیام‌های قدیمی‌تر (${faNumber(filteredFeed.length - visibleFeed.length)} پیام دیگر)</button>
                     </div>`
                  : ''
              }
              ${
                visibleFeed.length
                  ? renderFeedWithUnreadDivider(visibleFeed, chLastReadBefore, false)
                  : '<div class="fs-empty-pane"><strong>پیامی پیدا نشد</strong><span>اولین پیام تیمی را بنویسید.</span></div>'
              }
            </div>

            ${renderRichComposerControls(`پیام در کانال «${activeChannel?.name || ''}»...`, 'tc-form', 'tc-input')}
          </div>
        </div>
      `;
    } else if (activeTab === 'dms') {
      // ─── ۲) چت تیمی خصوصی (همکاران) ───
      const activePeerNorm = normalizePersian(activePeer || '');
      const meNorm = normalizePersian(me || '');
      const dmStats = new Map();
      const dmFeed = [];
      for (let i = 0; i < dms.length; i += 1) {
        const d = dms[i];
        const sN = normalizePersian(d.sender || '');
        const pN = normalizePersian(d.peer || '');
        const otherKey = samePerson(sN, meNorm) ? pN : (samePerson(pN, meNorm) ? sN : pN);
        const isMineOrToMe = samePerson(sN, meNorm) || samePerson(pN, meNorm);
        if (!isMineOrToMe && !canSupervise) continue;
        if (otherKey) {
          let st = dmStats.get(otherKey);
          if (!st) {
            st = { count: 0, last: null };
            dmStats.set(otherKey, st);
          }
          st.count += 1;
          st.last = d;
          if (otherKey === activePeerNorm || (canSupervise && (pN === activePeerNorm || sN === activePeerNorm))) dmFeed.push(d);
        }
      }
      const filteredDmFeed = filterTeamChatMessages(dmFeed, chatSearchQuery);
      const visibleDmFeed = filteredDmFeed.length > feedLimit ? filteredDmFeed.slice(-feedLimit) : filteredDmFeed;
      const dmScope = `dm:${normalizeChatAccountName(activePeer || '')}`;
      const dmLastReadBefore = getLastReadAt(dmScope);
      if (mobilePane === 'chat' && activePeer) {
        setActiveChatScope(dmScope);
      } else {
        setActiveChatScope('');
      }

      const activePeerSeen = formatLastSeenFa(userLastSeenMap.get(normalizePersonName(activePeer || '')) || userLastSeenMap.get(activePeerNorm) || null);
      const dmUnreadByPeer = new Map();
      for (const peer of colleagues) {
        const pNorm = normalizePersian(peer);
        const lr = getLastReadAt(`dm:${normalizeChatAccountName(peer)}`);
        let uc = 0;
        for (let i = 0; i < dms.length; i += 1) {
          const d = dms[i];
          if (normalizePersian(d.sender || '') === pNorm && samePerson(d.peer, me) && Number(d.createdAt || 0) > lr) {
            uc += 1;
          }
        }
        dmUnreadByPeer.set(pNorm, uc);
      }

      contentHtml = `
        <div class="fs-chat-body">
          <aside class="fs-chat-sidebar ${mobilePane === 'list' ? 'is-mobile-active' : ''}" aria-label="فهرست همکاران">
            ${renderListSearchHtml()}
            <div class="fs-thread-scroll">
              <div class="fs-cat-group">
                ${
                  colleagues.length
                    ? colleagues
                        .filter((peer) => matchesListQuery(peer))
                        .map((peer) => {
                          const pNorm = normalizePersian(peer);
                          const st = dmStats.get(pNorm);
                          const unread = dmUnreadByPeer.get(pNorm) || 0;
                          const last = st ? st.last : null;
                          const seenTxt = formatLastSeenFa(userLastSeenMap.get(normalizePersonName(peer)) || userLastSeenMap.get(pNorm) || null);
                          const isOnline = seenTxt === 'آنلاین';
                          const pRole = userRoleMap.get(pNorm) || 'همکار تیم';
                          return `
                            <button
                              type="button"
                              class="fs-thread-item tc-min-row ${pNorm === activePeerNorm ? 'active' : ''} ${unread > 0 ? 'is-unread' : ''}"
                              data-tc-peer="${esc(peer)}"
                            >
                              <span class="fs-thread-avatar is-peer">${esc(peer.charAt(0) || 'ه')}${isOnline ? '<span class="tc-online-dot" aria-label="آنلاین"></span>' : ''}</span>
                              <span class="fs-thread-info">
                                <span class="fs-thread-row">
                                  <strong class="fs-thread-name">${esc(peer)}</strong>
                                  <span class="tc-row-time">${esc(last ? formatMsgTime(last.createdAt) : '')}</span>
                                </span>
                                <span class="fs-thread-row">
                                  <span class="fs-thread-preview">${esc(last ? (last.body || last.attachment?.fileName || 'فایل') : (seenTxt || pRole))}</span>
                                  ${unread > 0 ? `<span class="fs-thread-badge is-unread-cnt">${faNumber(unread)}</span>` : ''}
                                </span>
                              </span>
                            </button>
                          `;
                        })
                        .join('')
                    : '<div class="fs-empty-pane"><strong>همکاری ثبت نشده است</strong><span>از بخش اعضا و دسترسی‌ها همکاران را اضافه کنید.</span></div>'
                }
              </div>
            </div>
            <button type="button" class="tc-fab" id="tc-new-chat-fab" aria-label="گفتگوی جدید" title="گفتگوی جدید">＋</button>
          </aside>

          <div class="fs-chat-main ${mobilePane === 'chat' ? 'is-mobile-active' : ''}">
            <div class="fs-chat-subhead">
              <button type="button" class="fs-back-btn" id="tc-back-list">→</button>
              <div class="fs-subhead-peer">
                <span class="fs-thread-avatar is-peer is-sm">${esc((activePeer || 'ه').charAt(0))}</span>
                <div class="fs-subhead-ident">
                  <strong>${esc(activePeer || 'انتخاب همکار')}</strong>
                  <span class="small muted">${typingUsers.length ? `${esc(typingUsers.join('، '))} در حال تایپ…` : esc(activePeerSeen)}</span>
                </div>
              </div>
              <button type="button" class="tc-ico-btn" id="tc-search-toggle" aria-label="جستجو در گفتگو">🔍</button>
            </div>
            ${canSupervise && activePeer && dmFeed.some((d) => !samePerson(d.sender, me) && !samePerson(d.peer, me)) ? '<div class="tc-sup-banner">👁 شما به عنوان مدیر/ناظر این گفتگوی خصوصی را می‌بینید (در گزارش فعالیت‌ها ثبت می‌شود).</div>' : ''}
            ${renderSearchBar()}
            ${renderPinnedBanner(dmFeed)}

            <div class="fs-chat-feed" id="tc-feed">
              ${
                filteredDmFeed.length > visibleDmFeed.length
                  ? `<div class="toolbar justify-center mb-2">
                       <button type="button" class="btn btn-sm" id="tc-feed-more">نمایش پیام‌های قدیمی‌تر (${faNumber(filteredDmFeed.length - visibleDmFeed.length)} پیام دیگر)</button>
                     </div>`
                  : ''
              }
              ${
                visibleDmFeed.length
                  ? (() => {
                      let inserted = false;
                      return visibleDmFeed
                        .map((m) => {
                          const isNew = !inserted && dmLastReadBefore > 0 && !samePerson(m.sender, me) && Number(m.createdAt || 0) > dmLastReadBefore;
                          if (isNew) inserted = true;
                          return `${isNew ? '<div class="tc-unread-divider"><span>پیام‌های جدید</span></div>' : ''}${renderBubbleInner(m, true)}`;
                        })
                        .join('');
                    })()
                  : `<div class="fs-empty-pane"><strong>گفتگوی خصوصی با «${esc(activePeer || 'همکار')}»</strong><span>هنوز پیامی ردوبدل نشده است.</span></div>`
              }
            </div>

            ${renderRichComposerControls(`پیام خصوصی به ${activePeer || 'همکار'}...`, 'tc-dm-form', 'tc-dm-input')}
          </div>
        </div>
      `;
    } else {
      // ─── ۳) صفحه تمام‌صفحه وظایف (روزانه / هفتگی + وظایف من / از طرف مدیر / تعیین برای همکاران) ───
      if (taskTab === 'mgr' && !isAdmin && !colleagues.length) {
        taskTab = 'mine';
      }

      const tabFiltered = tasks.filter((t) => {
        if (taskTab === 'mine') {
          return t.kind !== 'assigned' && (samePerson(t.assignee, me) || !t.assignee);
        }
        if (taskTab === 'given') {
          return t.kind === 'assigned' && samePerson(t.assignee, me);
        }
        // mgr: وظایف تعیین‌شده برای همکاران یا همه وظایف تیم
        return t.kind === 'assigned' || !samePerson(t.assignee, me);
      });

      const scopeFiltered = tabFiltered.filter((t) =>
        taskScopeFilter === 'all' ? true : (t.scope || 'daily') === taskScopeFilter
      );
      const sortByDue = (arr) =>
        [...arr].sort((a, b) => {
          if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
          const da = computeTaskDueMs(a) || Number.MAX_SAFE_INTEGER;
          const db = computeTaskDueMs(b) || Number.MAX_SAFE_INTEGER;
          if (da !== db) return da - db;
          return Number(b.createdAt || 0) - Number(a.createdAt || 0);
        });
      const dailyTasks = sortByDue(scopeFiltered.filter((t) => (t.scope || 'daily') === 'daily'));
      const weeklyTasks = sortByDue(scopeFiltered.filter((t) => t.scope === 'weekly'));

      const renderTaskCard = (t) => {
        const owner = t.createdBy || t.assignedBy || '';
        const isCreator = owner ? samePerson(owner, me) : t.kind !== 'assigned';
        const canManage = isAdmin || isCreator;
        const delObj = t.delegationId ? delivMap.get(t.delegationId) : null;
        const reps = Array.isArray(t.reports) ? t.reports : [];
        const dueMs = computeTaskDueMs(t);
        const isOverdue = !t.done && dueMs > 0 && dueMs < Date.now();
        return `
          <div class="fs-task-card ${t.done ? 'is-done' : ''} ${isOverdue ? 'is-overdue' : ''}">
            <label class="fs-task-check-wrap">
              <input type="checkbox" class="fs-task-chk" data-tsk-toggle="${esc(t.id)}" ${t.done ? 'checked' : ''} />
              <span class="fs-task-body">
                <strong class="fs-task-title">${esc(t.title)}</strong>
                <span class="fs-task-meta">
                  <span class="pill ${t.scope === 'weekly' ? 'pill-gold' : 'pill-info'}">${t.scope === 'weekly' ? '🗓 هفتگی' : '📅 روزانه'}</span>
                  ${t.dueDate ? `<span class="pill ${isOverdue ? 'pill-bad' : 'pill-warn'} ltr">📅 ${faNumber(t.dueDate)}</span>` : ''}
                  ${t.weekday ? `<span class="pill pill-muted">${esc(t.weekday)}</span>` : ''}
                  ${t.reminderTime ? `<span class="pill pill-warn ltr">⏰ ${faNumber(t.reminderTime)}</span>` : ''}
                  ${t.assignee ? `<span class="pill pill-muted">👤 ${esc(t.assignee)}</span>` : ''}
                  ${owner ? `<span class="pill pill-brand">سازنده: ${esc(owner)}</span>` : ''}
                  ${delObj ? `<span class="pill pill-gold">🔐 دسترسی محدود</span>` : ''}
                </span>
                ${t.delegationId ? renderDelegationBubbleCardHtml({ type: 'delegation', delegationId: t.delegationId, dueDate: t.dueDate }, delivMap, isPrivActor) : ''}
              </span>
            </label>
            <div class="tc-task-actions">
              <button type="button" class="btn btn-xs" data-tsk-report="${esc(t.id)}">📝 ثبت گزارش${reps.length ? ` (${faNumber(reps.length)})` : ''}</button>
              ${canManage ? `<button type="button" class="btn btn-xs" data-tsk-edit="${esc(t.id)}" aria-label="ویرایش وظیفه">✏️ ویرایش</button>` : ''}
              ${canManage ? `<button type="button" class="fs-task-del" data-tsk-del="${esc(t.id)}" aria-label="حذف وظیفه">✕</button>` : ''}
            </div>
            ${
              reps.length
                ? `<div class="tc-task-reports">
                     ${reps
                       .map(
                         (r) => `<div class="tc-task-rep-item">
                           <div class="small"><strong>${esc(r.by || 'همکار')}</strong> · <span class="muted">${esc(formatMsgTime(r.at))}</span></div>
                           ${r.text ? `<div class="small">${esc(r.text)}</div>` : ''}
                           ${Array.isArray(r.photos) && r.photos.length
                             ? `<div class="tc-task-rep-photos">${r.photos.map((ph) => renderAttachmentBubbleHtml(ph)).join('')}</div>`
                             : ''}
                         </div>`
                       )
                       .join('')}
                   </div>`
                : ''
            }
          </div>
        `;
      };

      const showNewTaskForm = taskTab === 'mine' || taskTab === 'mgr';
      const allAssignees = Array.from(new Set([me, ...colleagues]));

      contentHtml = `
        <div class="fs-tasks-wrap">
          <div class="fs-tasks-inner">
            ${
              showNewTaskForm
                ? `
              <form id="tc-task-form" class="fs-task-form tc-task-form-compact">
                <div class="tc-task-compact-row">
                  <input
                    type="text"
                    class="input grow"
                    id="tc-task-title"
                    placeholder="${taskTab === 'mgr' ? 'وظیفه برای همکار...' : 'عنوان وظیفه جدید...'}"
                    required
                  />
                  <button type="submit" class="btn btn-primary btn-sm">＋ ثبت</button>
                </div>
                <div class="tc-task-compact-opts">
                  <select class="select" id="tc-task-scope" aria-label="بازه تکرار">
                    <option value="daily">روزانه</option>
                    <option value="weekly">هفتگی</option>
                  </select>
                  <input type="date" class="input ltr" id="tc-task-due" aria-label="تاریخ سررسید" />
                  <input type="time" class="input ltr" id="tc-task-time" aria-label="ساعت یادآوری" />
                  <select class="select" id="tc-task-weekday" aria-label="روز هفته">
                    <option value="">همه روزها</option>
                    ${WEEKDAYS.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('')}
                  </select>
                  <select class="select" id="tc-task-assignee" aria-label="مسئول وظیفه">
                    ${taskTab === 'mgr'
                      ? (colleagues.length ? colleagues : allAssignees).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')
                      : `<option value="${esc(me)}">${esc(me)} (خودم)</option>${colleagues.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}`}
                  </select>
                </div>
              </form>
            `
                : `
              <div class="fs-task-info-note">
                📌 وظایفی که مدیر یا همکار برای شما ثبت کرده اینجا هستند؛ می‌توانید انجام آن را تیک بزنید یا گزارش ثبت کنید.
              </div>
            `
            }

            <div class="fs-task-subtabs" role="tablist" aria-label="دسته وظایف">
              <button type="button" class="fs-subtab ${taskTab === 'mine' ? 'active' : ''}" data-tsk-tab="mine">
                📋 من <span class="fs-subtab-cnt">${faNumber(mineOpenCount)}</span>
              </button>
              <button type="button" class="fs-subtab ${taskTab === 'given' ? 'active' : ''}" data-tsk-tab="given">
                📌 محول‌شده <span class="fs-subtab-cnt">${faNumber(givenOpenCount)}</span>
              </button>
              <button type="button" class="fs-subtab ${taskTab === 'mgr' ? 'active' : ''}" data-tsk-tab="mgr">
                👔 برای همکاران
              </button>
            </div>

            <div class="fs-task-scope-row">
              <div class="fs-filter-pills">
                <button type="button" class="fs-pill-btn ${taskScopeFilter === 'all' ? 'active' : ''}" data-tsk-scope="all">همه (${faNumber(tabFiltered.length)})</button>
                <button type="button" class="fs-pill-btn ${taskScopeFilter === 'daily' ? 'active' : ''}" data-tsk-scope="daily">روزانه</button>
                <button type="button" class="fs-pill-btn ${taskScopeFilter === 'weekly' ? 'active' : ''}" data-tsk-scope="weekly">هفتگی</button>
              </div>
              <span class="pill pill-warn">باز: ${faNumber(tabFiltered.filter((t) => !t.done).length)}</span>
            </div>

            <div class="fs-task-sections">
              ${
                taskScopeFilter !== 'weekly'
                  ? `
                <section class="fs-task-section">
                  <div class="fs-task-sec-head">
                    <strong>📅 وظایف روزانه</strong>
                    <span class="small muted">${faNumber(dailyTasks.length)} مورد</span>
                  </div>
                  <div class="fs-task-list">
                    ${
                      dailyTasks.length
                        ? dailyTasks.map(renderTaskCard).join('')
                        : '<p class="small muted fs-pad">وظیفهٔ روزانه‌ای در این بخش نیست.</p>'
                    }
                  </div>
                </section>`
                  : ''
              }

              ${
                taskScopeFilter !== 'daily'
                  ? `
                <section class="fs-task-section">
                  <div class="fs-task-sec-head">
                    <strong>🗓 وظایف هفتگی</strong>
                    <span class="small muted">${faNumber(weeklyTasks.length)} مورد</span>
                  </div>
                  <div class="fs-task-list">
                    ${
                      weeklyTasks.length
                        ? weeklyTasks.map(renderTaskCard).join('')
                        : '<p class="small muted fs-pad">وظیفهٔ هفتگی‌ای در این بخش نیست.</p>'
                    }
                  </div>
                </section>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    }

    onStatsChange?.({ openTasksCount, messagesCount: messages.length, dmsCount: dms.length, activeTab });

    const teamHeaderHtml = embedded
      ? ''
      : `
        <header class="fs-chat-header">
          <div class="fs-chat-brand">
            <span class="fs-chat-icon" aria-hidden="true">${headerIcon}</span>
            <div class="fs-chat-titles">
              <strong>${esc(headerTitle)}</strong>
              <span class="fs-chat-counter">${esc(headerCounter)}</span>
            </div>
          </div>
          <div class="fs-header-actions">
            <button type="button" class="fs-hdr-close" id="tc-close-fs" aria-label="بستن">✕</button>
          </div>
        </header>
      `;

    bodyEl.innerHTML = `
      <div class="fs-chat-shell tc-minimal-shell ${embedded ? 'is-embedded' : ''}">
        ${teamHeaderHtml}

        ${hideTopTabs ? '' : `<nav class="fs-mode-bar tc-slim-tabs" aria-label="بخش‌های ارتباط تیمی">
          <button type="button" class="fs-mode-btn ${activeTab === 'channels' ? 'active' : ''}" data-tc-tab="channels">
            گروه‌ها
          </button>
          <button type="button" class="fs-mode-btn ${activeTab === 'dms' ? 'active' : ''}" data-tc-tab="dms">
            چت تیمی
          </button>
          <button type="button" class="fs-mode-btn ${activeTab === 'tasks' ? 'active' : ''}" data-tc-tab="tasks">
            وظایف (${faNumber(openTasksCount)})
          </button>
        </nav>`}

        ${contentHtml}
      </div>
    `;

    const feedEl = bodyEl.querySelector('#tc-feed');
    if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

    bodyEl.querySelector('#tc-close-fs')?.addEventListener('click', wrappedClose);

    bodyEl.querySelector('#tc-mute-toggle')?.addEventListener('click', () => {
      muteMenuOpen = !muteMenuOpen;
      renderInto(bodyEl, closeFn);
    });
    bodyEl.querySelectorAll('[data-tc-mute]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.tcMute || 'off';
        setChannelMute(activeChannelId, mode);
        muteMenuOpen = false;
        const msg =
          mode === '1h'
            ? 'اعلان این گروه ۱ ساعت بی‌صدا شد.'
            : mode === 'today'
              ? 'اعلان این گروه تا پایان امروز بی‌صدا شد.'
              : mode === 'forever'
                ? 'اعلان این گروه بی‌صدا شد (نشان عددی می‌ماند).'
                : 'اعلان این گروه دوباره روشن شد.';
        showToast(msg, 'ok');
        renderInto(bodyEl, closeFn);
      });
    });

    bodyEl.querySelector('#tc-feed-more')?.addEventListener('click', () => {
      feedLimit += TC_FEED_PAGE_SIZE;
      renderInto(bodyEl, closeFn);
    });

    bodyEl.querySelectorAll('[data-tc-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tcTab;
        mobilePane = 'list';
        muteMenuOpen = false;
        feedLimit = TC_FEED_PAGE_SIZE;
        setActiveChatScope('');
        onTabChange?.(activeTab);
        renderInto(bodyEl, closeFn);
      });
    });

    bodyEl.querySelectorAll('[data-tc-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeChannelId = btn.dataset.tcCh;
        mobilePane = 'chat';
        muteMenuOpen = false;
        feedLimit = TC_FEED_PAGE_SIZE;
        markScopeRead(`ch:${activeChannelId}`, Date.now());
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelectorAll('[data-tc-jump-dm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePeer = btn.dataset.tcJumpDm;
        activeTab = 'dms';
        mobilePane = 'chat';
        muteMenuOpen = false;
        feedLimit = TC_FEED_PAGE_SIZE;
        markScopeRead(`dm:${normalizeChatAccountName(activePeer)}`, Date.now());
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelectorAll('[data-tc-peer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePeer = btn.dataset.tcPeer;
        mobilePane = 'chat';
        muteMenuOpen = false;
        feedLimit = TC_FEED_PAGE_SIZE;
        markScopeRead(`dm:${normalizeChatAccountName(activePeer)}`, Date.now());
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelector('#tc-back-list')?.addEventListener('click', () => {
      mobilePane = 'list';
      muteMenuOpen = false;
      setActiveChatScope('');
      renderInto(bodyEl, close);
    });

    bodyEl.querySelector('#tc-list-search')?.addEventListener('input', (e) => {
      listSearchQuery = e.target.value;
      renderInto(bodyEl, close);
      const inp = bodyEl.querySelector('#tc-list-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });

    bodyEl.querySelector('#tc-new-chat-fab')?.addEventListener('click', () => {
      if (!colleagues.length) {
        showToast('همکاری در فهرست تیم ثبت نشده است.', 'info');
        return;
      }
      openDialog({
        title: 'گفتگوی جدید',
        bottomSheet: true,
        html: `<div class="stack gap-xs">${colleagues
          .map(
            (p) =>
              `<button type="button" class="btn justify-between" data-fab-peer="${esc(p)}"><span>${esc(p)}</span><span class="small muted">${esc(userRoleMap.get(normalizePersian(p)) || 'همکار')}</span></button>`
          )
          .join('')}</div>`,
        onMount(dlgBody, dlgClose) {
          dlgBody.querySelectorAll('[data-fab-peer]').forEach((b) => {
            b.addEventListener('click', () => {
              activePeer = b.dataset.fabPeer;
              activeTab = 'dms';
              mobilePane = 'chat';
              markScopeRead(`dm:${normalizeChatAccountName(activePeer)}`, Date.now());
              dlgClose();
              renderInto(bodyEl, close);
            });
          });
        },
      });
    });

    const pushRichChatMessage = ({ text = '', attachment = null }) => {
      const bodyTxt = cleanText(text, 500);
      if (!bodyTxt && !attachment) return;
      const isDm = activeTab === 'dms';
      if (isDm && !activePeer) return;
      const rec = {
        id: uid(isDm ? 'dm' : 'msg'),
        ...(isDm ? { peer: activePeer, threadId: dmThreadIdClient(me, activePeer) } : { channelId: activeChannelId }),
        sender: me,
        body: bodyTxt,
        ...(attachment ? { attachment } : {}),
        ...(replyDraft ? { replyTo: { ...replyDraft } } : {}),
        ...(linkDraft ? { link: { ...linkDraft } } : {}),
        createdAt: Date.now(),
      };
      ctx.store.update((s) => {
        if (!s.teamChat) s.teamChat = {};
        if (isDm) {
          if (!Array.isArray(s.teamChat.dms)) s.teamChat.dms = [];
          s.teamChat.dms.push(rec);
        } else {
          if (!Array.isArray(s.teamChat.messages)) s.teamChat.messages = [];
          s.teamChat.messages.push(rec);
        }
      });
      const hadExtras = Boolean(replyDraft || linkDraft || mentionBarOpen);
      replyDraft = null;
      linkDraft = null;
      mentionBarOpen = false;
      if (state.settings.alerts?.sound !== false) playNotificationChime('chat');

      const feedNow = bodyEl.querySelector('#tc-feed');
      if (feedNow && !hadExtras) {
        feedNow.querySelector('.fs-empty-pane')?.remove();
        feedNow.insertAdjacentHTML('beforeend', renderBubbleInner(rec, isDm));
        feedNow.scrollTop = feedNow.scrollHeight;
        const inp = bodyEl.querySelector(isDm ? '#tc-dm-input' : '#tc-input');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        const previewSel = isDm
          ? `[data-tc-peer="${CSS.escape(activePeer)}"] .fs-thread-preview`
          : `[data-tc-ch="${CSS.escape(activeChannelId)}"] .fs-thread-preview`;
        const prevEl = bodyEl.querySelector(previewSel);
        if (prevEl) prevEl.textContent = rec.body || rec.attachment?.fileName || 'فایل';
      } else {
        renderInto(bodyEl, close);
        bodyEl.querySelector(isDm ? '#tc-dm-input' : '#tc-input')?.focus();
      }
    };

    // ثبت «دیده شده» در گفتگوی خصوصی هنگام باز کردن صفحه
    if (activeTab === 'dms' && activePeer && currentScopeKey) {
      const myReceiptKey = `${currentScopeKey}|${normalizePersian(me)}`;
      const nowMs = Date.now();
      if ((state.teamChat?.readReceipts?.[myReceiptKey] || 0) < nowMs - 10_000) {
        try {
          ctx.store.update((s) => {
            if (!s.teamChat) s.teamChat = {};
            if (!s.teamChat.readReceipts || typeof s.teamChat.readReceipts !== 'object') s.teamChat.readReceipts = {};
            s.teamChat.readReceipts[myReceiptKey] = nowMs;
          });
        } catch { /* ignore */ }
      }
      if (canSupervise && !auditedDmThreads.has(currentScopeKey) && sessionStore.isAuthenticated?.()) {
        auditedDmThreads.add(currentScopeKey);
        fetchPrivateDmThread(ctx.store, currentScopeKey).catch(() => {});
      }
    }

    // بررسی وضعیت «در حال تایپ...»
    if ((activeTab === 'channels' || activeTab === 'dms') && sessionStore.isAuthenticated?.()) {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        if (!bodyEl.isConnected) return;
        fetchChatTyping(ctx.store, currentScopeKey).then((list) => {
          if (!bodyEl.isConnected) return;
          const prev = typingUsers.join(',');
          typingUsers = list;
          if (list.join(',') !== prev) {
            const sub = bodyEl.querySelector('.fs-subhead-ident span.small');
            if (sub) {
              sub.textContent = list.length ? `${list.join('، ')} در حال تایپ…` : (activeTab === 'dms' ? 'گفتگوی خصوصی' : (activeChannel?.category || 'عمومی'));
            }
          }
        }).catch(() => {});
      }, 2200);
    }

    bodyEl.querySelector('#tc-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      pushRichChatMessage({ text: bodyEl.querySelector('#tc-input')?.value || '' });
    });

    bodyEl.querySelector('#tc-dm-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      pushRichChatMessage({ text: bodyEl.querySelector('#tc-dm-input')?.value || '' });
    });

    const activeInp = bodyEl.querySelector('#tc-input') || bodyEl.querySelector('#tc-dm-input');
    activeInp?.addEventListener('input', () => {
      const now = Date.now();
      if (now - lastTypingSentAt > 2500) {
        lastTypingSentAt = now;
        sendChatTyping(ctx.store, currentScopeKey);
      }
      if (activeInp.value.endsWith('@') && !mentionBarOpen) {
        mentionBarOpen = true;
        renderInto(bodyEl, close);
        const reInp = bodyEl.querySelector('#tc-input') || bodyEl.querySelector('#tc-dm-input');
        if (reInp) {
          reInp.value = activeInp.value;
          reInp.focus();
        }
      }
    });

    bodyEl.querySelector('#tc-search-toggle')?.addEventListener('click', () => {
      chatSearchOpen = !chatSearchOpen;
      if (!chatSearchOpen) chatSearchQuery = '';
      renderInto(bodyEl, close);
      bodyEl.querySelector('#tc-search-inp')?.focus();
    });
    bodyEl.querySelector('#tc-search-inp')?.addEventListener('input', (e) => {
      chatSearchQuery = e.target.value;
      renderInto(bodyEl, close);
      const inp = bodyEl.querySelector('#tc-search-inp');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    bodyEl.querySelector('#tc-search-clear')?.addEventListener('click', () => {
      chatSearchQuery = '';
      chatSearchOpen = false;
      renderInto(bodyEl, close);
    });

    bodyEl.querySelectorAll('[data-tc-reply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        replyDraft = {
          id: btn.dataset.tcReply,
          sender: btn.dataset.tcReplySender || 'پیام',
          body: btn.dataset.tcReplyBody || '',
        };
        renderInto(bodyEl, close);
        (bodyEl.querySelector('#tc-input') || bodyEl.querySelector('#tc-dm-input'))?.focus();
      });
    });
    bodyEl.querySelector('[data-tc-clear-reply]')?.addEventListener('click', () => {
      replyDraft = null;
      renderInto(bodyEl, close);
    });
    bodyEl.querySelector('[data-tc-clear-link]')?.addEventListener('click', () => {
      linkDraft = null;
      renderInto(bodyEl, close);
    });

    bodyEl.querySelectorAll('[data-tc-pin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msgId = btn.dataset.tcPin;
        ctx.store.update((s) => {
          if (!s.teamChat) s.teamChat = {};
          if (!s.teamChat.pinned || typeof s.teamChat.pinned !== 'object') s.teamChat.pinned = {};
          if (s.teamChat.pinned[currentScopeKey] === msgId) delete s.teamChat.pinned[currentScopeKey];
          else s.teamChat.pinned[currentScopeKey] = msgId;
        });
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelector('#tc-mention-btn')?.addEventListener('click', () => {
      mentionBarOpen = !mentionBarOpen;
      renderInto(bodyEl, close);
    });
    bodyEl.querySelectorAll('[data-tc-mention-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const who = btn.dataset.tcMentionPick || '';
        const inp = bodyEl.querySelector('#tc-input') || bodyEl.querySelector('#tc-dm-input');
        const curVal = inp?.value || '';
        const nextVal = curVal.endsWith('@') ? `${curVal}${who} ` : `${curVal}${curVal ? ' ' : ''}@${who} `;
        mentionBarOpen = false;
        renderInto(bodyEl, close);
        const reInp = bodyEl.querySelector('#tc-input') || bodyEl.querySelector('#tc-dm-input');
        if (reInp) {
          reInp.value = nextVal;
          reInp.focus();
        }
      });
    });

    const uploadFileHelper = async (file, label = 'فایل') => {
      const statusEl = bodyEl.querySelector('#tc-upload-status');
      try {
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = `در حال ارسال ${label}...`;
        }
        const att = await uploadChatAttachment(ctx.store, {
          file,
          scope: activeTab === 'dms' ? 'dm' : 'channel',
          channelId: activeChannelId,
          peer: activePeer,
        });
        if (statusEl) statusEl.hidden = true;
        pushRichChatMessage({ text: '', attachment: att });
        showToast(`${label} ارسال شد.`, 'ok');
      } catch (err) {
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = err?.message || `ارسال ${label} ناموفق بود.`;
          setTimeout(() => { if (statusEl) statusEl.hidden = true; }, 4500);
        }
        showToast(err?.message || `ارسال ${label} ناموفق بود.`, 'bad');
      }
    };

    bodyEl.querySelector('#tc-attach-btn')?.addEventListener('click', () => {
      bodyEl.querySelector('#tc-file-inp')?.click();
    });
    bodyEl.querySelector('#tc-file-inp')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await uploadFileHelper(file, file.type.startsWith('image/') ? 'عکس' : 'فایل');
    });
    bodyEl.querySelector('#tc-cam-btn')?.addEventListener('click', () => {
      bodyEl.querySelector('#tc-cam-inp')?.click();
    });
    bodyEl.querySelector('#tc-cam-inp')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await uploadFileHelper(file, 'عکس دوربین');
    });

    bodyEl.querySelector('#tc-voice-btn')?.addEventListener('click', async () => {
      if (isRecordingVoice) return;
      if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        showToast('ضبط صدا در این مرورگر پشتیبانی نمی‌شود.', 'warn');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
        activeRecChunks = [];
        activeRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        activeRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) activeRecChunks.push(ev.data);
        };
        activeRecorder.start();
        isRecordingVoice = true;
        recSeconds = 0;
        activeRecStartedAt = Date.now();
        clearInterval(activeRecTick);
        activeRecTick = setInterval(() => {
          recSeconds = Math.floor((Date.now() - activeRecStartedAt) / 1000);
          const lbl = bodyEl.querySelector('.tc-rec-bar strong');
          if (lbl) lbl.textContent = `در حال ضبط صدا... ${faNumber(recSeconds)} ثانیه`;
        }, 500);
        renderInto(bodyEl, close);
      } catch (err) {
        const name = String(err?.name || '');
        const msg =
          name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? 'دسترسی میکروفون رد شد. از تنظیمات مرورگر یا گوشی مجوز میکروفون را فعال کنید.'
            : name === 'NotFoundError' || name === 'DevicesNotFoundError'
              ? 'میکروفونی روی این دستگاه پیدا نشد.'
              : name === 'NotReadableError' || name === 'TrackStartError'
                ? 'میکروفون توسط برنامه دیگری در حال استفاده است.'
                : name === 'SecurityError'
                  ? 'ضبط صدا فقط روی اتصال امن (HTTPS) فعال است.'
                  : `ضبط صدا ممکن نشد: ${err?.message || 'خطای ناشناخته'}`;
        showToast(msg, 'bad');
      }
    });

    const stopRecTracks = () => {
      clearInterval(activeRecTick);
      isRecordingVoice = false;
      activeRecorder?.stream?.getTracks?.().forEach((t) => t.stop());
    };
    bodyEl.querySelector('[data-tc-rec-cancel]')?.addEventListener('click', () => {
      try { activeRecorder?.stop(); } catch { /* ignore */ }
      stopRecTracks();
      activeRecorder = null;
      activeRecChunks = [];
      renderInto(bodyEl, close);
    });
    bodyEl.querySelector('[data-tc-rec-stop]')?.addEventListener('click', () => {
      const rec = activeRecorder;
      if (!rec) return;
      rec.onstop = async () => {
        stopRecTracks();
        const blob = new Blob(activeRecChunks, { type: rec.mimeType || 'audio/webm' });
        activeRecorder = null;
        activeRecChunks = [];
        if (blob.size < 200) {
          showToast('صدایی ضبط نشد.', 'warn');
          renderInto(bodyEl, close);
          return;
        }
        const ext = (rec.mimeType || '').includes('ogg') ? '.ogg' : '.webm';
        const file = new File([blob], `voice-${Date.now()}${ext}`, { type: rec.mimeType || 'audio/webm' });
        try {
          showToast('در حال ارسال پیام صوتی...', 'info');
          const att = await uploadChatAttachment(ctx.store, {
            file,
            scope: activeTab === 'dms' ? 'dm' : 'channel',
            channelId: activeChannelId,
            peer: activePeer,
          });
          pushRichChatMessage({ text: '', attachment: att });
          renderInto(bodyEl, close);
        } catch (err) {
          showToast(err?.message || 'ارسال پیام صوتی ناموفق بود.', 'bad');
          renderInto(bodyEl, close);
        }
      };
      try { rec.stop(); } catch { stopRecTracks(); renderInto(bodyEl, close); }
    });

    // اتصال پیام به سفارش یا مشتری
    bodyEl.querySelector('#tc-link-btn')?.addEventListener('click', () => {
      const recentOrders = (state.orders || []).filter((o) => o && !o.archived).slice(0, 8);
      const recentCus = (state.customers || []).slice(0, 6);
      openDialog({
        title: '🔗 اتصال پیام به سفارش یا مشتری',
        bottomSheet: true,
        html: `<div class="stack gap-xs">
          <div class="small muted">سفارش‌های اخیر</div>
          ${recentOrders.map((o) => `<button type="button" class="btn btn-sm justify-between" data-pick-link-type="order" data-pick-link-id="${esc(o.id)}" data-pick-link-label="سفارش #${esc(o.oc || o.code)} (${esc(o.customerName || 'مشتری')})"><span>🛍 سفارش #${esc(o.oc || o.code)} — ${esc(o.customerName || 'مشتری')}</span></button>`).join('') || '<span class="small muted">سفارشی نیست.</span>'}
          <div class="small muted mt-1">مشتری‌ها</div>
          ${recentCus.map((c) => `<button type="button" class="btn btn-sm justify-between" data-pick-link-type="customer" data-pick-link-id="${esc(c.phone || '')}" data-pick-link-label="${esc(c.name || c.phone)}"><span>👤 ${esc(c.name || 'مشتری')} (${esc(c.phone || '')})</span></button>`).join('') || '<span class="small muted">مشتری‌ای نیست.</span>'}
        </div>`,
        onMount(dlgBody, dlgClose) {
          dlgBody.querySelectorAll('[data-pick-link-id]').forEach((b) => {
            b.addEventListener('click', () => {
              linkDraft = {
                type: b.dataset.pickLinkType,
                id: b.dataset.pickLinkId,
                label: b.dataset.pickLinkLabel,
              };
              dlgClose();
              renderInto(bodyEl, close);
            });
          });
        },
      });
    });

    // باز کردن لینک سفارش/مشتری از داخل حباب پیام
    bodyEl.querySelectorAll('[data-tc-open-order]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.actions?.openOrderDetail?.(btn.dataset.tcOpenOrder));
    });
    bodyEl.querySelectorAll('[data-tc-open-customer]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.actions?.openCustomerProfile?.(btn.dataset.tcOpenCustomer));
    });

    // بارگذاری امن عکس/صدا/فایل با توکن Bearer
    bodyEl.querySelectorAll('[data-auth-load]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const url = btn.dataset.authLoad;
        try {
          btn.disabled = true;
          btn.textContent = 'در حال دریافت...';
          const objUrl = await fetchAuthenticatedAttachmentUrl(ctx.store, url);
          const wrap = btn.closest('.tc-att');
          const media = wrap?.querySelector('[data-auth-att]');
          if (media && objUrl) {
            media.src = objUrl;
            media.hidden = false;
            btn.hidden = true;
          }
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'تلاش مجدد';
          showToast(err?.message || 'دریافت فایل ناموفق بود.', 'bad');
        }
      });
    });
    bodyEl.querySelectorAll('[data-auth-dl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const objUrl = await fetchAuthenticatedAttachmentUrl(ctx.store, btn.dataset.authDl);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = btn.dataset.attName || 'file';
          document.body.appendChild(a);
          a.click();
          a.remove();
        } catch (err) {
          showToast(err?.message || 'دانلود ناموفق بود.', 'bad');
        }
      });
    });

    bodyEl.querySelectorAll('[data-tsk-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        taskTab = btn.dataset.tskTab;
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelectorAll('[data-tsk-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        taskScopeFilter = btn.dataset.tskScope;
        renderInto(bodyEl, close);
      });
    });

    let taskSubmitting = false;
    bodyEl.querySelector('#tc-task-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (taskSubmitting) return;
      const title = cleanText(bodyEl.querySelector('#tc-task-title')?.value, 160);
      if (!title) {
        showToast('عنوان وظیفه الزامی است.', 'bad');
        return;
      }
      taskSubmitting = true;
      const scope = bodyEl.querySelector('#tc-task-scope')?.value || 'daily';
      const dueDate = cleanText(bodyEl.querySelector('#tc-task-due')?.value, 20);
      const weekday = cleanText(bodyEl.querySelector('#tc-task-weekday')?.value, 20);
      const reminderTime = cleanText(bodyEl.querySelector('#tc-task-time')?.value, 10);
      const assignee = cleanText(bodyEl.querySelector('#tc-task-assignee')?.value, 60) || me;
      const kind = taskTab === 'mgr' || !samePerson(assignee, me) ? 'assigned' : 'self';
      const dueAt = computeTaskDueMs({ dueDate, reminderTime }) || 0;

      ctx.store.update((s) => {
        if (!Array.isArray(s.teamChat.tasks)) s.teamChat.tasks = [];
        s.teamChat.tasks.unshift({
          id: uid('tsk'),
          title,
          scope,
          assignee,
          kind,
          createdBy: me,
          assignedBy: kind === 'assigned' ? me : '',
          dueDate,
          dueAt,
          weekday,
          reminderTime,
          reports: [],
          done: false,
          createdAt: Date.now(),
        });
      }, `ثبت وظیفه تیمی: ${title}`);
      showToast('وظیفه جدید ثبت شد.', 'ok');
      renderInto(bodyEl, close);
    });

    bodyEl.querySelectorAll('[data-tsk-toggle]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.tskToggle;
        ctx.store.update((s) => {
          const t = (s.teamChat.tasks || []).find((x) => x.id === id);
          if (t) {
            t.done = chk.checked;
            t.doneAt = chk.checked ? Date.now() : 0;
            t.completedBy = chk.checked ? me : '';
          }
        });
        renderInto(bodyEl, close);
      });
    });

    bodyEl.querySelectorAll('[data-tsk-report]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tskReport;
        const task = (ctx.store.getState().teamChat?.tasks || []).find((x) => x.id === id);
        if (!task) return;
        const uploadedPhotos = [];
        openDialog({
          title: `📝 گزارش وظیفه`,
          bottomSheet: true,
          html: `<div class="stack gap-sm">
            <div class="small muted">${esc(task.title)}</div>
            <textarea class="input" id="tsk-rep-text" rows="3" placeholder="توضیح انجام کار..."></textarea>
            <div class="toolbar gap-xs">
              <button type="button" class="btn btn-sm" id="tsk-rep-photo-btn">📷 افزودن عکس</button>
              <input type="file" id="tsk-rep-photo-inp" accept="image/jpeg,image/png,image/webp" multiple hidden />
              <span class="small muted" id="tsk-rep-photo-cnt">بدون عکس</span>
            </div>
            <button type="button" class="btn btn-primary" id="tsk-rep-save">ثبت گزارش</button>
          </div>`,
          onMount(dlgBody, dlgClose) {
            dlgBody.querySelector('#tsk-rep-photo-btn')?.addEventListener('click', () => {
              dlgBody.querySelector('#tsk-rep-photo-inp')?.click();
            });
            dlgBody.querySelector('#tsk-rep-photo-inp')?.addEventListener('change', async (ev) => {
              const files = Array.from(ev.target.files || []);
              ev.target.value = '';
              const cntEl = dlgBody.querySelector('#tsk-rep-photo-cnt');
              for (const f of files) {
                try {
                  if (cntEl) cntEl.textContent = 'در حال ارسال عکس...';
                  const att = await uploadChatAttachment(ctx.store, {
                    file: f,
                    scope: 'channel',
                    channelId: 'ch_general',
                    peer: '',
                  });
                  uploadedPhotos.push(att);
                  if (cntEl) cntEl.textContent = `${faNumber(uploadedPhotos.length)} عکس آماده`;
                } catch (err) {
                  showToast(err?.message || 'آپلود عکس ناموفق بود.', 'bad');
                }
              }
            });
            dlgBody.querySelector('#tsk-rep-save')?.addEventListener('click', () => {
              const txt = cleanText(dlgBody.querySelector('#tsk-rep-text')?.value, 600);
              if (!txt && !uploadedPhotos.length) {
                showToast('متن یا عکس گزارش را وارد کنید.', 'warn');
                return;
              }
              ctx.store.update((s) => {
                const t = (s.teamChat.tasks || []).find((x) => x.id === id);
                if (!t) return;
                if (!Array.isArray(t.reports)) t.reports = [];
                t.reports.push({ by: me, at: Date.now(), text: txt, photos: [...uploadedPhotos] });
              }, `ثبت گزارش برای وظیفه: ${task.title}`);
              showToast('گزارش وظیفه ثبت شد.', 'ok');
              dlgClose();
              renderInto(bodyEl, close);
            });
          },
        });
      });
    });

    bodyEl.querySelectorAll('[data-tsk-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tskEdit;
        const task = (ctx.store.getState().teamChat?.tasks || []).find((x) => x.id === id);
        if (!task) return;
        const owner = task.createdBy || task.assignedBy || '';
        const allowed = isAdmin || (owner ? samePerson(owner, me) : task.kind !== 'assigned');
        if (!allowed) {
          showToast('فقط سازنده یا مدیر می‌تواند وظیفه را ویرایش کند.', 'bad');
          return;
        }
        openDialog({
          title: '✏️ ویرایش وظیفه',
          bottomSheet: true,
          html: `<div class="stack gap-sm">
            <input class="input" id="tsk-ed-title" value="${esc(task.title)}" placeholder="عنوان وظیفه" />
            <div class="tc-task-compact-opts">
              <select class="select" id="tsk-ed-scope">
                <option value="daily" ${task.scope !== 'weekly' ? 'selected' : ''}>روزانه</option>
                <option value="weekly" ${task.scope === 'weekly' ? 'selected' : ''}>هفتگی</option>
              </select>
              <input type="date" class="input ltr" id="tsk-ed-due" value="${esc(task.dueDate || '')}" />
              <input type="time" class="input ltr" id="tsk-ed-time" value="${esc(task.reminderTime || '')}" />
            </div>
            <button type="button" class="btn btn-primary" id="tsk-ed-save">ذخیره تغییرات</button>
          </div>`,
          onMount(dlgBody, dlgClose) {
            dlgBody.querySelector('#tsk-ed-save')?.addEventListener('click', () => {
              const nextTitle = cleanText(dlgBody.querySelector('#tsk-ed-title')?.value, 160);
              if (!nextTitle) {
                showToast('عنوان الزامی است.', 'warn');
                return;
              }
              const nextScope = dlgBody.querySelector('#tsk-ed-scope')?.value || 'daily';
              const nextDue = cleanText(dlgBody.querySelector('#tsk-ed-due')?.value, 20);
              const nextTime = cleanText(dlgBody.querySelector('#tsk-ed-time')?.value, 10);
              ctx.store.update((s) => {
                const t = (s.teamChat.tasks || []).find((x) => x.id === id);
                if (!t) return;
                t.title = nextTitle;
                t.scope = nextScope;
                t.dueDate = nextDue;
                t.reminderTime = nextTime;
                t.dueAt = computeTaskDueMs({ dueDate: nextDue, reminderTime: nextTime }) || 0;
              }, `ویرایش وظیفه: ${nextTitle}`);
              showToast('تغییرات ذخیره شد.', 'ok');
              dlgClose();
              renderInto(bodyEl, close);
            });
          },
        });
      });
    });

    bodyEl.querySelectorAll('[data-tsk-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tskDel;
        const task = (ctx.store.getState().teamChat?.tasks || []).find((x) => x.id === id);
        if (!task) return;
        const owner = task.createdBy || task.assignedBy || '';
        const allowed = isAdmin || (owner ? samePerson(owner, me) : task.kind !== 'assigned');
        if (!allowed) {
          showToast('فقط سازنده یا مدیر می‌تواند وظیفه را حذف کند.', 'bad');
          return;
        }
        ctx.store.update((s) => {
          s.teamChat.tasks = (s.teamChat.tasks || []).filter((x) => x.id !== id);
        });
        showToast('وظیفه حذف شد.', 'ok');
        renderInto(bodyEl, close);
      });
    });

    const loadDelMods = async () => {
      const [accMod, delMod] = await Promise.all([
        _accEngineMod ? Promise.resolve(_accEngineMod) : import('../core/accountingEngine.js'),
        _delModalMod ? Promise.resolve(_delModalMod) : import('./delegationModal.js'),
      ]);
      _accEngineMod = accMod;
      _delModalMod = delMod;
      return { accMod, delMod };
    };

    bodyEl.querySelectorAll('[data-del-open]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { accMod, delMod } = await loadDelMods();
        const del = (accMod.accRepo.getData()?.delegations || []).find((d) => d.id === btn.dataset.delOpen);
        if (!del) {
          showToast('رکورد واگذاری یافت نشد.', 'bad');
          return;
        }
        delMod.openDelegatedRecordViewerModal({
          delegation: del,
          store: ctx.store,
          onUpdated: () => renderInto(bodyEl, close),
        });
      });
    });

    bodyEl.querySelectorAll('[data-del-submit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { accMod, delMod } = await loadDelMods();
        const del = (accMod.accRepo.getData()?.delegations || []).find((d) => d.id === btn.dataset.delSubmit);
        if (!del) {
          showToast('رکورد واگذاری یافت نشد.', 'bad');
          return;
        }
        delMod.openDelegatedSubmitResultModal({
          delegation: del,
          store: ctx.store,
          onSubmitted: () => renderInto(bodyEl, close),
        });
      });
    });

    bodyEl.querySelectorAll('[data-del-approve-acc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const { accMod } = await loadDelMods();
          accMod.accRepo.approveDelegation(btn.dataset.delApproveAcc, { roleState: role, actor: me });
          showToast('دسترسی موقت واگذاری تأیید و فعال شد.', 'ok');
          renderInto(bodyEl, close);
        } catch (err) {
          showToast(err?.message || 'خطا در تأیید دسترسی', 'bad');
        }
      });
    });

    bodyEl.querySelectorAll('[data-del-review]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { accMod, delMod } = await loadDelMods();
        const del = (accMod.accRepo.getData()?.delegations || []).find((d) => d.id === btn.dataset.delReview);
        if (!del) return;
        delMod.openDelegationReviewModal({
          delegation: del,
          store: ctx.store,
          onReviewed: () => renderInto(bodyEl, close),
        });
      });
    });

    bodyEl.querySelectorAll('[data-del-revoke]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const { accMod } = await loadDelMods();
          accMod.accRepo.revokeDelegation(btn.dataset.delRevoke, { roleState: role, actor: me, reason: 'لغو فوری از چت تیمی' });
          showToast('دسترسی موقت لغو شد.', 'info');
          renderInto(bodyEl, close);
        } catch (err) {
          showToast(err?.message || 'خطا در لغو دسترسی', 'bad');
        }
      });
    });
  };

  renderInto(hostEl, close);
  return {
    setTab: (nextTab) => {
      if (nextTab) activeTab = nextTab;
      mobilePane = 'list';
      feedLimit = TC_FEED_PAGE_SIZE;
      renderInto(hostEl, close);
    },
    refresh: () => renderInto(hostEl, close),
  };
}

export function openTeamChatModal(ctx, initialTab = '') {
  const roleCheck = ctx?.store?.getRoleState?.();
  if (roleCheck && !can(roleCheck, 'chat.use')) {
    openDialog({
      title: '💬 چت تیمی',
      html: '<div class="empty-state"><strong>🔒 دسترسی به چت تیمی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از چت تیمی را ندارد.</p></div>',
    });
    return;
  }

  openDialog({
    title: 'چت تیمی، گروه و وظایف',
    html: '',
    fullScreen: true,
    hideDefaultHeader: true,
    onMount: (bodyEl, close) => mountTeamChatInto(bodyEl, ctx, { initialTab, close, embedded: false }),
  });
}
