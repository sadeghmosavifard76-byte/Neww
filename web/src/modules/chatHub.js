/**
 * مرکز یکپارچه گفتگو و تیم (Chat Hub)
 *
 * تلفیق «🎧 چت کارشناس / پشتیبانی مشتریان» و «👥 چت تیمی، گروه و وظایف» در یک پنجره واحد تمام‌صفحه
 * با سوییچ سریع بین دو تب اصلی، بدون تکرار یا حذف هیچ قابلیت و با بارگذاری تنبل (Lazy).
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog, showBusy, hideBusy } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

export const CHAT_HUB_TABS = Object.freeze([
  { id: 'support', icon: '🎧', label: 'مشتری / پشتیبانی' },
  { id: 'team', icon: '👥', label: 'تیم و وظایف' },
]);

export const CHAT_HUB_MENU_TABS = Object.freeze([
  { id: 'dms', hub: 'team', teamTab: 'dms', icon: '💬', label: 'چت تیمی' },
  { id: 'channels', hub: 'team', teamTab: 'channels', icon: '👥', label: 'گروه‌ها' },
  { id: 'tasks', hub: 'team', teamTab: 'tasks', icon: '✅', label: 'وظایف' },
  { id: 'support', hub: 'support', teamTab: '', icon: '🎧', label: 'پشتیبانی مشتری' },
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
  { initialTab = 'support', initialTeamTab = 'channels', initialChannelId = '', initialPeer = '', standalone = false, close = () => {}, deps = null } = {}
) {
  const role = ctx?.store?.getRoleState?.();
  if (role && !hasPermission(role, 'chat.use')) {
    hostEl.innerHTML =
      '<div class="empty-state"><strong>🔒 دسترسی به چت و پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از گفتگوها را ندارد.</p></div>';
    return () => {};
  }

  const neededSections = ['supportChat', 'teamChat'];
  if (ctx?.store?.ensureSectionsLoaded) {
    await ctx.store.ensureSectionsLoaded(
      standalone ? [initialTab === 'team' ? 'teamChat' : 'supportChat'] : neededSections
    );
  }

  let supMod = deps?.supportChat || null;
  let teamMod = deps?.teamChat || null;
  if (!supMod && (!standalone || initialTab !== 'team')) supMod = await import('./supportChat.js');
  if (!teamMod && (!standalone || initialTab === 'team')) teamMod = await import('./teamChat.js');

  let activeHubTab = initialTab === 'team' ? 'team' : 'support';
  let activeTeamTab = initialTeamTab || 'channels';
  let supController = null;

  const ensureTabMod = async (tab) => {
    if (tab === 'team' && !teamMod) teamMod = await import('./teamChat.js');
    if (tab === 'support' && !supMod) supMod = await import('./supportChat.js');
    if (ctx?.store?.ensureSectionsLoaded) {
      await ctx.store.ensureSectionsLoaded([tab === 'team' ? 'teamChat' : 'supportChat']);
    }
  };

  const renderHub = () => {
    const state = ctx?.store?.getState?.() || {};
    const mc = ctx?.store?.getMetaCounts?.() || null;
    const { openSupport, openTasks } = getChatHubCounts(state, mc);
    const isSup = activeHubTab === 'support';
    const curNavId = isSup ? 'support' : (['dms', 'channels', 'tasks'].includes(activeTeamTab) ? activeTeamTab : 'channels');

    const headerTitle = isSup ? 'پشتیبانی مشتریان' : 'گفتگو و تیم';
    const counterText = isSup
      ? `${faNumber(openSupport)} گفتگوی باز`
      : `${faNumber(openTasks)} کار باز · ${faNumber(openSupport)} پشتیبانی`;

    const tabsHtml = CHAT_HUB_MENU_TABS.map((t) => {
      const active = t.id === curNavId;
      const badgeHtml = t.id === 'support'
        ? `<span class="chathub-badge" id="chathub-badge-support" ${openSupport > 0 ? '' : 'hidden'}>${faNumber(openSupport)}</span>`
        : t.id === 'tasks'
          ? `<span class="chathub-badge is-gold" id="chathub-badge-team" ${openTasks > 0 ? '' : 'hidden'}>${faNumber(openTasks)}</span>`
          : '';
      return `<button
        type="button"
        role="tab"
        aria-selected="${active ? 'true' : 'false'}"
        class="chathub-tab ${active ? 'active' : ''}"
        data-chathub-nav="${esc(t.id)}"
        data-chathub-tab="${esc(t.hub)}"
      >
        <span class="chathub-tab-lbl">${esc(t.label)}</span>
        ${badgeHtml}
      </button>`;
    }).join('');

    hostEl.innerHTML = `
      <div class="fs-chat-shell" data-chathub="1" data-chathub-mode="${standalone ? activeHubTab : 'hub'}">
        <header class="fs-chat-header">
          <div class="fs-chat-brand">
            <span class="fs-chat-icon">
              <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="36px" alt="لوگوی امپراطور چرم" class="fs-chat-logo" width="36" height="36" decoding="async" />
            </span>
            <div class="fs-chat-titles">
              <strong>${esc(headerTitle)}</strong>
              <span class="fs-chat-counter" id="chathub-counter">${esc(counterText)}</span>
            </div>
          </div>
          <div class="fs-header-actions">
            ${isSup ? '<button type="button" class="fs-hdr-btn is-gold" id="chathub-new-support">＋ جدید</button>' : ''}
            <button type="button" class="fs-hdr-close" id="chathub-close" aria-label="بستن">✕</button>
          </div>
        </header>

        <nav class="chathub-tabs is-quad" role="tablist" aria-label="بخش‌های گفتگو و پشتیبانی">
          ${tabsHtml}
        </nav>

        <div class="chathub-body" id="chathub-body"></div>
      </div>
    `;

    const syncCounters = () => {
      const sNow = ctx?.store?.getState?.() || {};
      const cNow = getChatHubCounts(sNow, null);
      const cntEl = hostEl.querySelector('#chathub-counter');
      if (cntEl) {
        cntEl.textContent = activeHubTab === 'support'
          ? `${faNumber(cNow.openSupport)} گفتگوی باز`
          : `${faNumber(cNow.openTasks)} کار باز · ${faNumber(cNow.openSupport)} پشتیبانی`;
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
          hideTopTabs: true,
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
    hostEl.querySelectorAll('[data-chathub-nav]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const navId = btn.dataset.chathubNav;
        const spec = CHAT_HUB_MENU_TABS.find((t) => t.id === navId);
        if (!spec) return;
        const cur = activeHubTab === 'support' ? 'support' : activeTeamTab;
        if (spec.id === cur) return;
        await ensureTabMod(spec.hub);
        activeHubTab = spec.hub;
        if (spec.teamTab) activeTeamTab = spec.teamTab;
        renderHub();
      });
    });
  };

  renderHub();
  return {
    switchTab: async (tabId, teamSubTab = '') => {
      const next = tabId === 'team' ? 'team' : 'support';
      await ensureTabMod(next);
      activeHubTab = next;
      if (teamSubTab) activeTeamTab = teamSubTab;
      renderHub();
    },
  };
}

export function openChatHubModal(
  ctx,
  { initialTab = 'support', initialTeamTab = 'channels', initialChannelId = '', initialPeer = '', standalone = false } = {}
) {
  const isTeam = initialTab === 'team';
  const dlgTitle = standalone ? (isTeam ? 'چت تیمی' : 'پشتیبانی مشتریان') : 'گفتگو و پشتیبانی';
  const role = ctx?.store?.getRoleState?.();
  if (role && !hasPermission(role, 'chat.use')) {
    openDialog({
      title: dlgTitle,
      html: '<div class="empty-state"><strong>🔒 دسترسی به گفتگو و پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از چت را ندارد.</p></div>',
    });
    return;
  }

  openDialog({
    title: dlgTitle,
    html: '',
    fullScreen: true,
    hideDefaultHeader: true,
    onMount: (bodyEl, close) => {
      const loadingMsg = standalone ? (isTeam ? 'در حال بارگذاری چت تیمی...' : 'در حال بارگذاری پشتیبانی...') : 'در حال بارگذاری گفتگوها...';
      bodyEl.innerHTML = `<div class="fs-chat-shell"><div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md' })}<strong>${loadingMsg}</strong></div></div>`;
      showBusy(loadingMsg);
      mountChatHubInto(bodyEl, ctx, { initialTab, initialTeamTab, initialChannelId, initialPeer, standalone, close })
        .catch(() => {
          bodyEl.innerHTML = '<div class="empty-state"><strong>⚠️ خطا در بارگذاری گفتگوها</strong><p class="small muted">لطفاً دوباره تلاش کنید.</p></div>';
        })
        .finally(() => hideBusy());
    },
  });
}
