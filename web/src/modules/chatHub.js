/**
 * مرکز یکپارچه گفتگو و تیم (Chat Hub)
 *
 * تلفیق «🎧 چت کارشناس / پشتیبانی مشتریان» و «👥 چت تیمی، گروه و وظایف» در یک پنجره واحد تمام‌صفحه
 * با سوییچ سریع بین دو تب اصلی، بدون تکرار یا حذف هیچ قابلیت و با بارگذاری تنبل (Lazy).
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog, showBusy, hideBusy } from '../ui/feedback.js';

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
  { initialTab = 'support', initialTeamTab = 'channels', initialChannelId = '', initialPeer = '', standalone = false, close = () => {}, deps = null } = {}
) {
  const role = ctx?.store?.getRoleState?.();
  if (role && !hasPermission(role, 'chat.use')) {
    hostEl.innerHTML =
      '<div class="empty-state"><strong>🔒 دسترسی به چت و پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز استفاده از گفتگوها را ندارد.</p></div>';
    return () => {};
  }

  const neededSections = standalone
    ? [initialTab === 'team' ? 'teamChat' : 'supportChat']
    : ['supportChat', 'teamChat'];
  if (ctx?.store?.ensureSectionsLoaded) {
    await ctx.store.ensureSectionsLoaded(neededSections);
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
  };

  const renderHub = () => {
    const state = ctx?.store?.getState?.() || {};
    const mc = ctx?.store?.getMetaCounts?.() || null;
    const { openSupport, openTasks } = getChatHubCounts(state, mc);
    const isSup = activeHubTab === 'support';

    const headerTitle = standalone ? (isSup ? 'پشتیبانی مشتریان' : 'چت تیمی') : 'گفتگو و پشتیبانی';
    const counterText = standalone
      ? (isSup ? `${faNumber(openSupport)} گفتگوی باز` : `${faNumber(openTasks)} کار باز`)
      : (isSup
          ? `${faNumber(openSupport)} گفتگوی باز پشتیبانی · ${faNumber(openTasks)} کار باز تیم`
          : `${faNumber(openTasks)} کار باز تیم · ${faNumber(openSupport)} گفتگوی باز پشتیبانی`);

    hostEl.innerHTML = `
      <div class="fs-chat-shell${standalone ? ' is-minimal' : ''}" data-chathub="1" data-chathub-mode="${standalone ? activeHubTab : 'hub'}">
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

        ${standalone ? '' : `<nav class="chathub-tabs" role="tablist" aria-label="بخش‌های گفتگو و تیم">
          <button
            type="button"
            role="tab"
            aria-selected="${isSup ? 'true' : 'false'}"
            class="chathub-tab ${isSup ? 'active' : ''}"
            data-chathub-tab="support"
          >
            <span>🎧 مشتری / پشتیبانی</span>
            ${openSupport > 0 ? `<span class="chathub-badge" id="chathub-badge-support">${faNumber(openSupport)}</span>` : '<span class="chathub-badge" id="chathub-badge-support" hidden>0</span>'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected="${!isSup ? 'true' : 'false'}"
            class="chathub-tab ${!isSup ? 'active' : ''}"
            data-chathub-tab="team"
          >
            <span>👥 تیم و وظایف</span>
            ${openTasks > 0 ? `<span class="chathub-badge is-gold" id="chathub-badge-team">${faNumber(openTasks)}</span>` : '<span class="chathub-badge is-gold" id="chathub-badge-team" hidden>0</span>'}
          </button>
        </nav>`}

        <div class="chathub-body" id="chathub-body"></div>
      </div>
    `;

    const syncCounters = () => {
      const sNow = ctx?.store?.getState?.() || {};
      const cNow = getChatHubCounts(sNow, null);
      const cntEl = hostEl.querySelector('#chathub-counter');
      if (cntEl) {
        cntEl.textContent = standalone
          ? (activeHubTab === 'support' ? `${faNumber(cNow.openSupport)} گفتگوی باز` : `${faNumber(cNow.openTasks)} کار باز`)
          : (activeHubTab === 'support'
              ? `${faNumber(cNow.openSupport)} گفتگوی باز پشتیبانی · ${faNumber(cNow.openTasks)} کار باز تیم`
              : `${faNumber(cNow.openTasks)} کار باز تیم · ${faNumber(cNow.openSupport)} گفتگوی باز پشتیبانی`);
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
      btn.addEventListener('click', async () => {
        const next = btn.dataset.chathubTab;
        if (!next || next === activeHubTab) return;
        await ensureTabMod(next);
        activeHubTab = next;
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
      bodyEl.innerHTML = `<div class="fs-chat-shell"><div class="empty-state" aria-busy="true"><img src="./assets/emperor-logo-192.webp" alt="" class="app-busy-logo" width="48" height="48"/><strong>${loadingMsg}</strong></div></div>`;
      showBusy(loadingMsg);
      mountChatHubInto(bodyEl, ctx, { initialTab, initialTeamTab, initialChannelId, initialPeer, standalone, close })
        .catch(() => {
          bodyEl.innerHTML = '<div class="empty-state"><strong>⚠️ خطا در بارگذاری گفتگوها</strong><p class="small muted">لطفاً دوباره تلاش کنید.</p></div>';
        })
        .finally(() => hideBusy());
    },
  });
}
