/**
 * مرکز یکپارچه «⚙️ تنظیمات و مدیریت» (Settings & Admin Hub)
 *
 * ۶ منوی اصلی یکپارچه بالای صفحه (تک‌ردیف، اسکرول افقی در موبایل):
 * ۱. مدیریت     (اعضا و دسترسی‌ها، جدول دسترسی نقش‌ها، نام و نقش شما، گزارش فعالیت)
 * ۲. ظاهر       (ظاهر/رنگ تم/انیمیشن، ویجت شناور)
 * ۳. فروشگاه    (فهرست‌های پایه، قالب‌های پیام)
 * ۴. پیام‌ها    (هشدارها و دکمه‌ی سریع، اعلان‌ها)
 * ۵. ارتباطات   (اتصالات، شرکت‌های ارسال، تلفنچی/تماس)
 * ۶. سیستم      (پشتیبان و سرور، ورود/خروج داده، پیشرفته)
 */

import { esc, hasPermission } from '../core/security.js';

export const SETTINGS_CATEGORIES = Object.freeze([
  { id: 'admin', icon: '🛡️', label: 'مدیریت', route: 'tools', card: 'perms', perm: 'admin.roles' },
  { id: 'appearance', icon: '🎨', label: 'ظاهر', route: 'tools', card: 'appearance', perm: null, nonAdminAction: 'appearance' },
  { id: 'shop', icon: '🏪', label: 'فروشگاه', route: 'tools', card: 'lists', perm: 'admin.roles' },
  { id: 'messages', icon: '🔔', label: 'پیام‌ها', route: 'tools', card: 'alerts', perm: 'admin.roles' },
  { id: 'connections', icon: '🔗', label: 'ارتباطات', route: 'tools', card: 'carriers', perm: 'admin.roles' },
  { id: 'system', icon: '💾', label: 'سیستم', route: 'tools', card: 'system', perm: 'data.view', dataRoute: 'data' },
]);

export const CARD_TO_SETTINGS_GROUP = Object.freeze({
  perms: 'admin',
  'role-matrix': 'admin',
  role: 'admin',
  audit: 'admin',
  'ai-supervisor': 'admin',
  appearance: 'appearance',
  widget: 'appearance',
  lists: 'shop',
  templates: 'shop',
  alerts: 'messages',
  carriers: 'connections',
  connections: 'connections',
  telefonchy: 'connections',
  system: 'system',
  status: 'system',
  sync: 'system',
  backup: 'system',
  archive: 'system',
  migration: 'system',
  hygiene: 'system',
  advanced: 'system',
  account: 'system',
});

export function resolveSettingsGroupForCard(cardKey) {
  return CARD_TO_SETTINGS_GROUP[String(cardKey || '').trim()] || '';
}

export function getVisibleSettingsCategories(role) {
  const perms = Array.isArray(role?.permissions) ? role.permissions : [];
  const isAdmin =
    role?.role === 'admin' ||
    Boolean(role?.isAdmin) ||
    perms.includes('*') ||
    hasPermission(role, 'admin.roles');
  return SETTINGS_CATEGORIES.filter((cat) => {
    if (cat.adminOnly && !isAdmin) return false;
    if (!cat.perm) return true;
    if (hasPermission(role, cat.perm)) return true;
    return Boolean(cat.nonAdminAction);
  });
}

export function buildActiveRoleDisplayInfo(role = null, sessionUser = null) {
  const activeLabel = role?.label || 'کاربر';
  const activeCode = String(role?.role || role?.roleKey || role?.key || '').trim().toLowerCase();
  const invitedRaw = String(sessionUser?.invitedRole || sessionUser?.inviteRole || sessionUser?.invited_role || '').trim();
  const invitedCode = invitedRaw.toLowerCase();
  const roleMismatch = Boolean(invitedCode && activeCode && invitedCode !== activeCode);
  return {
    activeLabel,
    activeCode,
    invitedRole: invitedRaw,
    roleMismatch,
    warningText: roleMismatch
      ? `هشدار: نقش دعوت (${invitedRaw}) با نقش فعال حساب (${activeLabel}) متفاوت است.`
      : '',
  };
}

export function renderUnifiedSettingsHeaderHtml({
  activeRoute = 'tools',
  activeCard = '',
  activeGroup = null,
  role = null,
  sessionUser = null,
} = {}) {
  const items = getVisibleSettingsCategories(role);
  const canTools = hasPermission(role, 'admin.roles');
  const resolvedGroup =
    activeGroup !== null
      ? activeGroup
      : activeRoute === 'data'
        ? 'system'
        : resolveSettingsGroupForCard(activeCard);
  const roleInfo = buildActiveRoleDisplayInfo(role, sessionUser);

  return `
    <section class="settings-hub-strip" data-settings-hub="1" aria-label="مرکز یکپارچه تنظیمات و مدیریت">
      <div class="settings-hub-head">
        <div>
          <strong>⚙️ تنظیمات و مدیریت</strong>
          <div class="small muted">مدیریت یکپارچه پنل امپراطور</div>
        </div>
        <span class="pill pill-gold" title="نقش فعال حساب">${esc(roleInfo.activeLabel)}</span>
      </div>
      ${roleInfo.roleMismatch ? `<div class="notice notice-warn small mt-1" role="alert">⚠️ ${esc(roleInfo.warningText)}</div>` : ''}
      <div class="settings-hub-chips" role="tablist" aria-label="منوهای اصلی تنظیمات">
        ${items
          .map((cat) => {
            const isUseModal = cat.nonAdminAction && !canTools && activeRoute !== 'tools';
            const isActive = Boolean(resolvedGroup) && resolvedGroup === cat.id;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${isActive ? 'true' : 'false'}"
                class="settings-hub-chip ${isActive ? 'active' : ''}"
                data-shub-group="${esc(cat.id)}"
                data-shub-route="${esc(isUseModal ? 'modal:appearance' : cat.route)}"
                data-shub-card="${esc(cat.card)}"
              >
                <span class="settings-hub-chip-ic" aria-hidden="true">${cat.icon}</span>
                <span class="settings-hub-chip-lbl">${esc(cat.label)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

export function bindUnifiedSettingsHeaderEvents(
  root,
  ctx,
  activeRoute,
  onSelectLocalCard = null,
  onSelectGroup = null
) {
  if (!root) return;
  root.querySelectorAll('[data-shub-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetRoute = btn.dataset.shubRoute;
      const groupId = btn.dataset.shubGroup || '';
      const card = btn.dataset.shubCard;
      if (targetRoute === 'modal:appearance') {
        ctx.actions.openAppearanceModal?.();
        return;
      }
      if (activeRoute === 'tools' && typeof onSelectGroup === 'function' && groupId) {
        onSelectGroup(groupId);
        return;
      }
      if (targetRoute === activeRoute && card) {
        const el = root.querySelector(`details[data-tool-card="${card}"], section[data-tool-card="${card}"]`);
        if (el) {
          if (el.tagName === 'DETAILS') el.open = true;
          onSelectLocalCard?.(card);
          el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      if (targetRoute === 'data') {
        ctx.actions.openDataBackupSection?.(card || 'status');
      } else if (targetRoute === 'tools') {
        if (groupId === 'system') {
          ctx.actions.openDataBackupSection?.('status');
        } else {
          ctx.actions.openToolsSection?.(card || 'perms');
        }
      }
    });
  });
}
