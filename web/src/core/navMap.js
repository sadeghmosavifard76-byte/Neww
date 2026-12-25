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
  products: { id: 'products', permission: 'accounting.view', title: 'محصولات', icon: '🛍', group: 'orders', exportName: 'renderProductsView', repos: ['orders', 'acc'], sections: ['orders'] },
  packing: { id: 'packing', permission: 'packing.view', title: 'صف ارسال', icon: '📦', group: 'orders', exportName: 'renderPackingView', repos: ['orders'], sections: ['orders', 'parcels'], badgeId: 'nav-count-packing', badgeCls: 'warn' },
  parcels: { id: 'parcels', permission: 'parcels.view', title: 'ارسال و پست', icon: '📮', group: 'orders', exportName: 'renderParcelsView', repos: ['orders'], sections: ['orders', 'parcels'] },
  customers: { id: 'customers', permission: 'customers.view', title: 'مشتری‌ها', icon: '👥', group: 'customers', exportName: 'renderCustomersView', repos: ['crm', 'acc'], sections: ['orders', 'customers', 'calls'] },
  crm: { id: 'crm', permission: 'crm.view', title: 'ارتباط با مشتری', shortTitle: 'مشتری و تماس', icon: '💬', group: 'customers', exportName: 'renderCrmView', repos: ['crm', 'acc'], sections: ['orders', 'customers', 'calls'], badgeId: 'nav-count-crm', badgeCls: 'bad' },
  analytics: { id: 'analytics', permission: 'analytics.view', title: 'تحلیل و گزارش‌ها', shortTitle: 'تحلیل', icon: '📊', group: 'finance', exportName: 'renderAnalyticsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'expenses'] },
  accounting: { id: 'accounting', permission: 'accounting.view', title: 'حسابداری', icon: '🧮', group: 'finance', exportName: 'renderAccountingView', repos: ['acc'], sections: ['orders', 'customers', 'expenses'] },
  data: { id: 'data', permission: 'data.view', title: 'پشتیبان و سرور', icon: '💾', group: 'settings', exportName: 'renderDataBackupView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'customers', 'calls', 'parcels', 'expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog'] },
  tools: { id: 'tools', permission: 'admin.roles', title: 'تیم و تنظیمات', icon: '⚙️', group: 'settings', exportName: 'renderToolsView', repos: ['crm', 'acc', 'orders'], sections: ['orders', 'legacyArchive', 'auditLog'] },
});
export const NAV_ORDER = Object.freeze(['today', 'orders', 'products', 'packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'data', 'tools']);
export const NAV_ALIASES = Object.freeze({ today: 'today', orders: 'orders', products: 'products', packing: 'packing', parcels: 'parcels', customers: 'customers', crm: 'crm', contacts: 'crm', analytics: 'analytics', accounting: 'accounting', data: 'data', tools: 'tools', settings: 'tools' });

export function resolveRouteKey(rawKey, roleState, canFn) {
  const m = NAV_ALIASES[rawKey] || rawKey;
  if (rawKey === 'contacts' && typeof canFn === 'function' && roleState) {
    if (canFn(roleState, 'crm.view')) return 'crm';
    if (canFn(roleState, 'customers.view')) return 'customers';
  }
  return NAV_ROUTES[m] ? m : 'today';
}

export const DIAL_PERMS = Object.freeze({
  'phone-lookup': 'customers.view', 'new-order': 'orders.create', 'import-excel': 'o.import',
  'new-call': 'crm.create', 'import-receipt': 'parcels.import', 'bulk-msg': 'orders.message',
  'support-chat': 'chat.use', 'team-chat': 'chat.use', 'chat-hub': 'chat.use',
});

const ico = (b, c = 'stroke-linecap="round"') => `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" ${c}>${b}</svg>`;
const icoF = (b) => `<svg viewBox="0 0 24 24" width="21" height="21" fill="none">${b}</svg>`;
const rc = (x, y, h) => `<rect x="${x}" y="${y}" width="4" height="${h}" rx="1.4" fill="currentColor"/>`;

const em = (e) => `<span class="bnav-emo">${e}</span>`;

export const BOTTOM_NAV_SLOTS = Object.freeze([
  { id: 'today', route: 'today', label: 'امروز', perm: 'today.view', svg: ico('<circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none"/><path d="M12 2.4v2.1M12 19.5v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.4 12h2.1M19.5 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5"/>') },
  { id: 'orders', route: 'orders', label: 'سفارش‌ها', perm: 'orders.view', svg: icoF('<path fill="currentColor" d="M6.2 7.5A1.8 1.8 0 0 1 8 5.8h8a1.8 1.8 0 0 1 1.8 1.7l.9 11.1A2.1 2.1 0 0 1 16.6 21H7.4a2.1 2.1 0 0 1-2.1-2.4l.9-11.1Z"/><path stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M9 6.5V5.2a3 3 0 0 1 6 0v1.3"/>') },
  { id: 'crm', route: 'crm', fallbackRoute: 'customers', label: 'CRM', anyPerms: ['crm.view', 'customers.view'], badgeId: 'bnav-badge-crm', badgeCls: 'bnav-badge-bad', svg: ico('<path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19"/><circle cx="10" cy="7.5" r="3.2"/><path d="M20 8v4M22 10h-4"/>') },
  { id: 'support', action: 'support-chat', label: 'پشتیبانی', perm: 'chat.use', badgeId: 'bnav-badge-support', badgeCls: 'bnav-badge-bad', svg: ico('<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/>') },
  { id: 'products', route: 'products', label: 'محصولات', perm: 'accounting.view', svg: ico('<path d="M4 9l8-5 8 5-8 5-8-5Z"/><path d="M4 9v6l8 5 8-5V9M12 14v6"/>', 'stroke-linejoin="round"') },
  { id: 'accounting', route: 'accounting', label: 'حسابداری', perm: 'accounting.view', svg: ico('<rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 7.5h8M8 12h2M14 12h2M8 16h2M14 16h2"/>') },
  { id: 'analytics', route: 'analytics', label: 'تحلیل', perm: 'analytics.view', svg: icoF(rc(4, 13, 7) + rc(10, 9, 11) + rc(16, 4.5, 15.5)) },
  { id: 'packing', route: 'packing', label: 'صف ارسال', perm: 'packing.view', badgeId: 'bnav-badge-packing', badgeCls: 'bnav-badge-bad', svg: em('📦') },
  { id: 'parcels', route: 'parcels', label: 'پست', perm: 'parcels.view', svg: em('📮') },
  { id: 'customers', route: 'customers', label: 'مشتری‌ها', perm: 'customers.view', svg: em('👥') },
  { id: 'team', action: 'team-chat', label: 'چت تیم', perm: 'chat.use', badgeId: 'bnav-badge-team', badgeCls: 'bnav-badge-bad', svg: em('💬') },
]);

export const BNAV_PREF_KEY = 'emperor_bnav_v1';
export const BNAV_MAX = 6;
export const bnavKey = (u) => {
  const s = String(u || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_').slice(0, 48);
  return s ? `${BNAV_PREF_KEY}_${s}` : BNAV_PREF_KEY;
};
export function loadBnavPref(u = '') {
  try {
    const arr = JSON.parse(window.localStorage.getItem(bnavKey(u)) || 'null');
    return Array.isArray(arr) ? [...new Set(arr.filter((x) => typeof x === 'string'))].slice(0, BNAV_MAX) : null;
  } catch {
    return null;
  }
}

export function getAllowedBottomNavSlots(role, canFn) {
  const out = [];
  for (const s of BOTTOM_NAV_SLOTS) {
    if (s.action) { if (canFn(role, s.perm)) out.push({ ...s, targetRoute: '' }); continue; }
    let t = '';
    if (s.anyPerms) t = canFn(role, NAV_ROUTES[s.route].permission) ? s.route : (s.fallbackRoute && canFn(role, NAV_ROUTES[s.fallbackRoute].permission) ? s.fallbackRoute : '');
    else if (canFn(role, s.perm)) t = s.route;
    if (t) out.push({ ...s, targetRoute: t });
  }
  return out;
}

export function getVisibleBottomNavSlots(role, canFn, _vw, u = '') {
  const all = getAllowedBottomNavSlots(role, canFn);
  const pref = loadBnavPref(u);
  if (pref && pref.length) {
    const seen = new Set();
    const chosen = pref.map((id) => (seen.has(id) ? null : (seen.add(id), all.find((s) => s.id === id)))).filter(Boolean).slice(0, BNAV_MAX);
    if (chosen.length) return chosen;
  }
  return all.slice(0, 4);
}

export function buildPrimaryNavHtml() {
  let prev = '';
  return NAV_ORDER.map((id) => {
    const r = NAV_ROUTES[id];
    const sep = prev && prev !== r.group ? `<span class="nav-group-sep" data-sep-for="${r.group}" aria-hidden="true"></span>` : '';
    prev = r.group;
    const b = r.badgeId ? `<span class="nav-count${r.badgeCls ? ` ${r.badgeCls}` : ''}" id="${r.badgeId}"${r.badgeCls ? ' hidden' : ''}>۰</span>` : '';
    return `${sep}<button type="button" class="nav-item" data-route="${r.id}" data-nav-group="${r.group}"><span class="nav-ic" aria-hidden="true">${r.icon}</span><span>${r.title}</span>${b}</button>`;
  }).join('');
}

export function buildBottomNavHtml(role, canFn, vw, cur, u = '') {
  const slots = getVisibleBottomNavSlots(role, canFn, vw, u);
  const vis = new Set(slots.map((s) => s.targetRoute).filter(Boolean));
  const btns = slots.map((s) => {
    const b = s.badgeId ? `<span class="bnav-badge ${s.badgeCls || ''}" id="${s.badgeId}" hidden>۰</span>` : '';
    const attr = s.action ? `data-bnav-action="${s.action}" aria-label="${s.label}"` : `data-route="${s.targetRoute}"`;
    return `<button type="button" class="bnav-item${s.targetRoute && cur === s.targetRoute ? ' active' : ''}" ${attr}><span class="bnav-ic" aria-hidden="true">${s.svg}</span><small>${s.label}</small>${b}</button>`;
  }).join('');
  const more = `<button type="button" class="bnav-item bnav-menu-plus${vis.has(cur) ? '' : ' active'}" id="bnav-more-btn" aria-expanded="false" aria-label="بیشتر و همه بخش‌ها"><span class="bnav-plus-dot" aria-hidden="true"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13"/></svg></span><small>بیشتر</small></button>`;
  return { html: btns + more, cols: slots.length + 1, visibleRoutes: vis };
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
  { key: 'go-products', route: 'products', icon3d: 'box' },
  { key: 'go-parcels', route: 'parcels', icon3d: 'post' },
  { key: 'go-customers', route: 'customers', icon3d: 'team' },
  { key: 'go-crm', route: 'crm', icon3d: 'bubble' },
  { key: 'go-accounting', route: 'accounting', icon3d: 'wallet' },
  { key: 'go-analytics', route: 'analytics', icon3d: 'bars' },
]);

export const TODAY_WS_ROUTE_KEYS = Object.freeze(['orders', 'products', 'customers', 'accounting']);
