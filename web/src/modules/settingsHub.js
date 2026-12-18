/**
 * مرکز یکپارچه «⚙️ تنظیمات و مدیریت» (Settings & Admin Hub)
 *
 * ناوبری واحد و دسترسی‌پذیر بین همه ۷ گروه تنظیمی بر اساس نقش کاربری:
 * ۱. تیم و دسترسی        (admin.roles)
 * ۲. پشتیبان و سرور      (data.view)
 * ۳. ورود / خروج داده     (data.view)
 * ۴. ظاهر                 (همه یا مدیر)
 * ۵. اعلان‌ها             (admin.roles)
 * ۶. اتصالات (ارسال/تلفنچی) (admin.roles — تلفنچی فقط مدیر)
 * ۷. پیشرفته              (فقط مدیر)
 */

import { esc, hasPermission } from '../core/security.js';

export const SETTINGS_CATEGORIES = Object.freeze([
  { id: 'team', icon: '👥', label: 'تیم و دسترسی', route: 'tools', card: 'perms', perm: 'admin.roles' },
  { id: 'server', icon: '💾', label: 'پشتیبان و سرور', route: 'data', card: 'status', perm: 'data.view' },
  { id: 'io', icon: '📥', label: 'ورود/خروج داده', route: 'data', card: 'migration', perm: 'data.view' },
  { id: 'appearance', icon: '🎨', label: 'ظاهر و تم', route: 'tools', card: 'appearance', perm: null, nonAdminAction: 'appearance' },
  { id: 'alerts', icon: '🔔', label: 'اعلان‌ها', route: 'tools', card: 'alerts', perm: 'admin.roles' },
  { id: 'connections', icon: '🔗', label: 'اتصالات', route: 'tools', card: 'carriers', perm: 'admin.roles' },
  { id: 'advanced', icon: '⚙️', label: 'پیشرفته', route: 'data', card: 'advanced', perm: 'data.view', adminOnly: true },
]);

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

export function renderUnifiedSettingsHeaderHtml({ activeRoute = 'tools', activeCard = '', role = null } = {}) {
  const items = getVisibleSettingsCategories(role);
  const canTools = hasPermission(role, 'admin.roles');
  const resolvedActiveCard =
    activeCard || (activeRoute === 'data' ? 'status' : 'perms');

  return `
    <section class="settings-hub-strip" data-settings-hub="1" aria-label="مرکز یکپارچه تنظیمات و مدیریت">
      <div class="settings-hub-head">
        <div>
          <strong>⚙️ تنظیمات و مدیریت</strong>
          <div class="small muted">همه تنظیمات تیم، سرور، داده، ظاهر، اعلان و اتصالات در یک مرکز یکپارچه</div>
        </div>
        <span class="pill pill-gold">${esc(role?.label || 'کاربر')}</span>
      </div>
      <div class="settings-hub-chips" role="navigation" aria-label="بخش‌های تنظیمات">
        ${items
          .map((cat) => {
            const isUseModal = cat.nonAdminAction && !canTools;
            const isActive =
              cat.route === activeRoute &&
              (cat.card === resolvedActiveCard ||
                (cat.id === 'server' && activeRoute === 'data' && ['status', 'sync', 'backup', 'archive', 'account'].includes(resolvedActiveCard)));
            return `
              <button
                type="button"
                class="settings-hub-chip ${isActive ? 'active' : ''}"
                data-shub-route="${esc(isUseModal ? 'modal:appearance' : cat.route)}"
                data-shub-card="${esc(cat.card)}"
              >
                <span aria-hidden="true">${cat.icon}</span>
                <span>${esc(cat.label)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

export function bindUnifiedSettingsHeaderEvents(root, ctx, activeRoute, onSelectLocalCard = null) {
  if (!root) return;
  root.querySelectorAll('[data-shub-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetRoute = btn.dataset.shubRoute;
      const card = btn.dataset.shubCard;
      if (targetRoute === 'modal:appearance') {
        ctx.actions.openAppearanceModal?.();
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
        ctx.actions.openToolsSection?.(card || 'perms');
      }
    });
  });
}
