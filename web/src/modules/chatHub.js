/**
 * مرکز یکپارچه گفتگو و تیم (Chat Hub)
 *
 * تلفیق «🎧 چت کارشناس / پشتیبانی مشتریان» و «👥 چت تیمی، گروه و وظایف» در یک پنجره واحد تمام‌صفحه
 * با سوییچ سریع بین دو تب اصلی، بدون تکرار یا حذف هیچ قابلیت و با بارگذاری تنبل (Lazy).
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog } from '../ui/feedback.js';

export const CHAT_HUB_TABS = Object.freeze([
  { id: 'support', icon: '🎧', label: 'مشتری / پشتیبانی' },
  { id: 'team', icon: '👥', label: 'تیم و وظایف' },
]);

export function getChatHubCounts(state, metaCounts = null) {
  const openSupport = metaCounts
    ? Number(metaCounts.openSupport || 0)
    : (state?.supportChat?.threads || []).filter((t) => !t.resolved).length;
  const openTasks = metaCounts
    ? Number(metaCounts.openTasks || 0)
    : (state?.teamChat?.tasks || []).filter((t) => !t.done).length;
  return { openSupport, openTasks, totalOpen: openSupport + openTasks };
}

export async function mountChatHubInto(
  hostEl,
  ctx,
  { initialTab = 'support', initialTeamTab = 'channels', initialChannelId = '', initialPeer = '', close = () => {}, deps = null } = {}
) {
  const role = ctx?.store?.getRoleState?.();
  if (role && !hasPermission(role, 'chat.use')) {
    hostEl.innerHTML =
      '<div class="empty-state"><strong>🔒 دسترسی به چت و پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از گفتگوها را ندارد.</p></div>';
    return () => {};
  }

  if (ctx?.store?.ensureSectionsLoaded) {
    await ctx.store.ensureSectionsLoaded(['supportChat', 'teamChat']);
  }

  const [supMod, teamMod] = deps
    ? [deps.supportChat, deps.teamChat]
    : await Promise.all([import('./supportChat.js'), import('./teamChat.js')]);

  let activeHubTab = initialTab === 'team' ? 'team' : 'support';
  let activeTeamTab = initialTeamTab || 'channels';
  let supController = null;

  const renderHub = () => {
    const state = ctx?.store?.getState?.() || {};
    const mc = ctx?.store?.getMetaCounts?.() || null;
    const { openSupport, openTasks } = getChatHubCounts(state, mc);

    const counterText =
      activeHubTab === 'support'
        ? `${faNumber(openSupport)} گفتگوی باز پشتیبانی · ${faNumber(openTasks)} کار باز تیم`
        : `${faNumber(openTasks)} کار باز تیم · ${faNumber(openSupport)} گفتگوی باز پشتیبانی`;

    hostEl.innerHTML = `
      <div class="fs-chat-shell" data-chathub="1">
        <header class="fs-chat-header">
          <div class="fs-chat-brand">
            <span class="fs-chat-icon">
              <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="38px" alt="لوگوی امپراطور چرم" class="fs-chat-logo" width="38" height="38" decoding="async" />
            </span>
            <div class="fs-chat-titles">
              <strong>گفتگو و پشتیبانی</strong>
              <span class="fs-chat-counter" id="chathub-counter">${esc(counterText)}</span>
            </div>
          </div>
          <div class="fs-header-actions">
            ${activeHubTab === 'support' ? '<button type="button" class="fs-hdr-btn is-gold" id="chathub-new-support">＋ جدید</button>' : ''}
            <button type="button" class="fs-hdr-close" id="chathub-close" aria-label="بستن مرکز گفتگو">✕</button>
          </div>
        </header>

        <nav class="chathub-tabs" role="tablist" aria-label="بخش‌های گفتگو و تیم">
          <button
            type="button"
            role="tab"
            aria-selected="${activeHubTab === 'support' ? 'true' : 'false'}"
            class="chathub-tab ${activeHubTab === 'support' ? 'active' : ''}"
            data-chathub-tab="support"
          >
            <span>🎧 مشتری / پشتیبانی</span>
            ${openSupport > 0 ? `<span class="chathub-badge" id="chathub-badge-support">${faNumber(openSupport)}</span>` : '<span class="chathub-badge" id="chathub-badge-support" hidden>0</span>'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected="${activeHubTab === 'team' ? 'true' : 'false'}"
            class="chathub-tab ${activeHubTab === 'team' ? 'active' : ''}"
            data-chathub-tab="team"
          >
            <span>👥 تیم و وظایف</span>
            ${openTasks > 0 ? `<span class="chathub-badge is-gold" id="chathub-badge-team">${faNumber(openTasks)}</span>` : '<span class="chathub-badge is-gold" id="chathub-badge-team" hidden>0</span>'}
          </button>
        </nav>

        <div class="chathub-body" id="chathub-body"></div>
      </div>
    `;

    const syncCounters = () => {
      const sNow = ctx?.store?.getState?.() || {};
      const cNow = getChatHubCounts(sNow, null);
      const cntEl = hostEl.querySelector('#chathub-counter');
      if (cntEl) {
        cntEl.textContent =
          activeHubTab === 'support'
            ? `${faNumber(cNow.openSupport)} گفتگوی باز پشتیبانی · ${faNumber(cNow.openTasks)} کار باز تیم`
            : `${faNumber(cNow.openTasks)} کار باز تیم · ${faNumber(cNow.openSupport)} گفتگوی باز پشتیبانی`;
      }
      const supBadge = hostEl.querySelector('#chathub-badge-support');
      if (supBadge) {
        supBadge.textContent = faNumber(cNow.openSupport);
        supBadge.hidden = cNow.openSupport <= 0;
      }
      const teamBadge = hostEl.querySelector('#chathub-badge-team');
      if (teamBadge) {
        teamBadge.textContent = faNumber(cNow.openTasks);
        teamBadge.hidden = cNow.openTasks <= 0;
      }
    };

    const bodyHost = hostEl.querySelector('#chathub-body');
    supController = null;
    if (bodyHost) {
      if (activeHubTab === 'support') {
        supController = supMod.mountSupportChatInto(bodyHost, ctx, {
          close,
          embedded: true,
          onStatsChange: syncCounters,
        });
      } else {
        teamMod.mountTeamChatInto(bodyHost, ctx, {
          initialTab: activeTeamTab,
          initialChannelId,
          initialPeer,
          close,
          embedded: true,
          onStatsChange: syncCounters,
          onTabChange: (t) => {
            if (t) activeTeamTab = t;
          },
        });
      }
    }

    hostEl.querySelector('#chathub-close')?.addEventListener('click', close);
    hostEl.querySelector('#chathub-new-support')?.addEventListener('click', () => {
      supController?.openNewThread?.();
    });
    hostEl.querySelectorAll('[data-chathub-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.chathubTab;
        if (!next || next === activeHubTab) return;
        activeHubTab = next;
        renderHub();
      });
    });
  };

  renderHub();
  return {
    switchTab: (tabId, teamSubTab = '') => {
      activeHubTab = tabId === 'team' ? 'team' : 'support';
      if (teamSubTab) activeTeamTab = teamSubTab;
      renderHub();
    },
  };
}

export function openChatHubModal(
  ctx,
  { initialTab = 'support', initialTeamTab = 'channels', initialChannelId = '', initialPeer = '' } = {}
) {
  const role = ctx?.store?.getRoleState?.();
  if (role && !hasPermission(role, 'chat.use')) {
    openDialog({
      title: '💬 گفتگو و پشتیبانی',
      html: '<div class="empty-state"><strong>🔒 دسترسی به گفتگو و پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از چت را ندارد.</p></div>',
    });
    return;
  }

  openDialog({
    title: 'گفتگو و پشتیبانی',
    html: '',
    fullScreen: true,
    hideDefaultHeader: true,
    onMount: (bodyEl, close) => {
      bodyEl.innerHTML = '<div class="fs-chat-shell"><div class="empty-state"><div class="brand-splash-spinner" aria-hidden="true"></div><strong>در حال بارگذاری گفتگوها...</strong></div></div>';
      mountChatHubInto(bodyEl, ctx, { initialTab, initialTeamTab, initialChannelId, initialPeer, close }).catch(() => {
        bodyEl.innerHTML = '<div class="empty-state"><strong>⚠️ خطا در بارگذاری گفتگوها</strong><p class="small muted">لطفاً دوباره تلاش کنید.</p></div>';
      });
    },
  });
}
