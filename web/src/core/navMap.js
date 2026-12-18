/**
 * منبع واحد ناوبری، آیکن‌ها، مجوزها و مسیرهای جایگزین (alias) — امپراطور چرم
 */

export const NAV_GROUPS = Object.freeze([
  { key: 'today', icon: '☀️', title: 'امروز' },
  { key: 'orders', icon: '📦', title: 'سفارش‌ها و ارسال' },
  { key: 'customers', icon: '👥', title: 'مشتری و تماس' },
  { key: 'finance', icon: '🧮', title: 'مالی و تحلیل' },
  { key: 'settings', icon: '⚙️', title: 'تنظیمات، سرور و پشتیبان' },
]);

export const NAV_ROUTES = Object.freeze({
  today: { id: 'today', permission: 'today.view', title: 'امروز', icon: '☀️', group: 'today', exportName: 'renderTodayView', repos: [], sections: [], badgeId: 'nav-count-today', badgeCls: 'warn' },
  orders: { id: 'orders', permission: 'orders.view', title: 'سفارش‌ها', icon: '🛍️', group: 'orders', exportName: 'renderOrdersView', repos: ['orders', 'crm', 'acc'], sections: ['orders', 'customers', 'parcels'], badgeId: 'nav-count-orders' },
  packing: { id: 'packing', permission: 'packing.view', title: 'صف ارسال', icon: '📦', group: 'orders', exportName: 'renderPackingView', repos: ['orders'], sections: ['orders', 'parcels'], badgeId: 'nav-count-packing', badgeCls: 'warn' },
  parcels: { id: 'parcels', permission: 'parcels.view', title: 'ارسال و پست', icon: '📮', group: 'orders', exportName: 'renderParcelsView', repos: ['orders'], sections: ['orders', 'parcels'] },
  customers: { id: 'customers', permission: 'customers.view', title: 'مشتری‌ها', icon: '👥', group: 'customers', exportName: 'renderCustomersView', repos: ['crm'], sections: ['orders', 'customers', 'calls'] },
  crm: { id: 'crm', permission: 'crm.view', title: 'ارتباط با مشتری', shortTitle: 'مشتری و تماس', icon: '💬', group: 'customers', exportName: 'renderCrmView', repos: ['crm'], sections: ['orders', 'customers', 'calls'], badgeId: 'nav-count-crm', badgeCls: 'bad' },
  analytics: { id: 'analytics', permission: 'analytics.view', title: 'تحلیل و گزارش‌ها', shortTitle: 'تحلیل', icon: '📊', group: 'finance', exportName: 'renderAnalyticsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'expenses'] },
  accounting: { id: 'accounting', permission: 'accounting.view', title: 'حسابداری', icon: '🧮', group: 'finance', exportName: 'renderAccountingView', repos: ['acc'], sections: ['orders', 'customers', 'expenses'] },
  data: { id: 'data', permission: 'data.view', title: 'پشتیبان و سرور', icon: '💾', group: 'settings', exportName: 'renderDataBackupView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'calls', 'parcels', 'expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog'] },
  tools: { id: 'tools', permission: 'admin.roles', title: 'تیم و تنظیمات', icon: '⚙️', group: 'settings', exportName: 'renderToolsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'legacyArchive', 'auditLog'] },
});

export const NAV_ORDER = Object.freeze(['today', 'orders', 'packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'data', 'tools']);

export const NAV_ALIASES = Object.freeze({
  today: 'today',
  orders: 'orders',
  packing: 'packing',
  parcels: 'parcels',
  customers: 'customers',
  crm: 'crm',
  contacts: 'crm',
  analytics: 'analytics',
  accounting: 'accounting',
  data: 'data',
  tools: 'tools',
  settings: 'tools',
});

export function resolveRouteKey(rawKey, roleState, canFn) {
  const mapped = NAV_ALIASES[rawKey] || rawKey;
  if (rawKey === 'contacts' && typeof canFn === 'function' && roleState) {
    if (canFn(roleState, 'crm.view')) return 'crm';
    if (canFn(roleState, 'customers.view')) return 'customers';
  }
  return NAV_ROUTES[mapped] ? mapped : 'today';
}

export const DIAL_PERMS = Object.freeze({
  'phone-lookup': 'customers.view',
  'new-order': 'orders.create',
  'import-excel': 'o.import',
  'new-call': 'crm.create',
  'import-receipt': 'parcels.import',
  'bulk-msg': 'orders.message',
  'support-chat': 'chat.use',
  'team-chat': 'chat.use',
  'chat-hub': 'chat.use',
});

export const BOTTOM_NAV_SLOTS = Object.freeze([
  { id: 'today', route: 'today', label: 'امروز', perm: 'today.view', svg: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none"/><path d="M12 2.4v2.1M12 19.5v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.4 12h2.1M19.5 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5"/></svg>' },
  { id: 'orders', route: 'orders', label: 'سفارش‌ها', perm: 'orders.view', svg: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none"><path fill="currentColor" d="M6.2 7.5A1.8 1.8 0 0 1 8 5.8h8a1.8 1.8 0 0 1 1.8 1.7l.9 11.1A2.1 2.1 0 0 1 16.6 21H7.4a2.1 2.1 0 0 1-2.1-2.4l.9-11.1Z"/><path stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M9 6.5V5.2a3 3 0 0 1 6 0v1.3"/></svg>' },
  { id: 'crm', route: 'crm', fallbackRoute: 'customers', label: 'مشتری و تماس', anyPerms: ['crm.view', 'customers.view'], badgeId: 'bnav-badge-crm', badgeCls: 'bnav-badge-bad', svg: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19"/><circle cx="10" cy="7.5" r="3.2"/><path d="M20 8v4M22 10h-4"/></svg>' },
  { id: 'accounting', route: 'accounting', label: 'حسابداری', perm: 'accounting.view', svg: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 7.5h8M8 12h2M14 12h2M8 16h2M14 16h2"/></svg>' },
  { id: 'analytics', route: 'analytics', label: 'تحلیل', perm: 'analytics.view', svg: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none"><rect x="4" y="13" width="4" height="7" rx="1.4" fill="currentColor"/><rect x="10" y="9" width="4" height="11" rx="1.4" fill="currentColor"/><rect x="16" y="4.5" width="4" height="15.5" rx="1.4" fill="currentColor"/></svg>' },
]);

export function getVisibleBottomNavSlots(role, canFn, viewportWidth = 1024) {
  const maxRoutes = viewportWidth <= 360 ? 4 : 5;
  const list = [];
  for (const s of BOTTOM_NAV_SLOTS) {
    let targetRoute = '';
    if (s.anyPerms) {
      if (canFn(role, NAV_ROUTES[s.route].permission)) targetRoute = s.route;
      else if (s.fallbackRoute && canFn(role, NAV_ROUTES[s.fallbackRoute].permission)) targetRoute = s.fallbackRoute;
    } else if (canFn(role, s.perm)) {
      targetRoute = s.route;
    }
    if (targetRoute) list.push({ ...s, targetRoute });
  }
  return list.slice(0, maxRoutes);
}

export function buildPrimaryNavHtml() {
  let prevGrp = '';
  return NAV_ORDER.map((id) => {
    const r = NAV_ROUTES[id];
    const sep = prevGrp && prevGrp !== r.group ? `<span class="nav-group-sep" data-sep-for="${r.group}" aria-hidden="true"></span>` : '';
    prevGrp = r.group;
    const badge = r.badgeId ? `<span class="nav-count${r.badgeCls ? ` ${r.badgeCls}` : ''}" id="${r.badgeId}"${r.badgeCls ? ' hidden' : ''}>۰</span>` : '';
    return `${sep}<button type="button" class="nav-item" data-route="${r.id}" data-nav-group="${r.group}"><span class="nav-ic" aria-hidden="true">${r.icon}</span><span>${r.title}</span>${badge}</button>`;
  }).join('');
}

export function buildBottomNavHtml(role, canFn, viewportWidth, currentRoute) {
  const slots = getVisibleBottomNavSlots(role, canFn, viewportWidth);
  const visibleRoutes = new Set(slots.map((s) => s.targetRoute));
  const moreActive = !visibleRoutes.has(currentRoute);
  const btns = slots.map((s) => {
    const active = currentRoute === s.targetRoute ? ' active' : '';
    const badge = s.badgeId ? `<span class="bnav-badge ${s.badgeCls || ''}" id="${s.badgeId}" hidden>۰</span>` : '';
    return `<button type="button" class="bnav-item${active}" data-route="${s.targetRoute}"><span class="bnav-ic" aria-hidden="true">${s.svg}</span><small>${s.label}</small>${badge}</button>`;
  }).join('');
  const moreBtn = `<button type="button" class="bnav-item bnav-menu-plus${moreActive ? ' active' : ''}" id="bnav-more-btn" aria-expanded="false" aria-label="بیشتر و همه بخش‌ها"><span class="bnav-plus-dot" aria-hidden="true"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13"/></svg></span><small>بیشتر</small></button>`;
  return { html: btns + moreBtn, cols: slots.length + 1, visibleRoutes };
}

export const TODAY_SHORTCUT_SPECS = Object.freeze([
  { key: 'new-order', icon: '＋', icon3d: 'plus', label: 'سفارش جدید', accent: true, perm: 'orders.create' },
  { key: 'new-call', icon: '☎️', icon3d: 'phone', label: 'ثبت تماس', perm: 'crm.create' },
  { key: 'go-packing', icon: '📦', icon3d: 'box', route: 'packing', badgeFn: true },
  { key: 'foot-pricing', icon: '📏', icon3d: 'ruler', label: 'سایز پا و قیمت' },
  { key: 'import-excel', icon: '📥', icon3d: 'excel', label: 'ورود اکسل', perm: 'o.import' },
  { key: 'import-receipt', icon: '📄', icon3d: 'post', label: 'ورود رسید پست', perm: 'parcels.import' },
  { key: 'bulk-msg', icon: '📨', icon3d: 'bubble', label: 'پیام انبوه', anyPerms: ['orders.message', 'o.sms'] },
  { key: 'go-orders', route: 'orders', icon3d: 'box' },
  { key: 'go-parcels', route: 'parcels', icon3d: 'post' },
  { key: 'go-customers', route: 'customers', icon3d: 'team' },
  { key: 'go-crm', route: 'crm', icon3d: 'bubble' },
  { key: 'go-accounting', route: 'accounting', icon3d: 'wallet' },
  { key: 'go-analytics', route: 'analytics', icon3d: 'bars' },
]);

export const TODAY_WS_ROUTE_KEYS = Object.freeze(['orders', 'parcels', 'customers', 'accounting']);
