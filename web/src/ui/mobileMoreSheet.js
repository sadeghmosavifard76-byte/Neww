/**
 * شیت پایینی فشرده و پین‌پذیر «بیشتر» (۳ ستونه + پرکاربردها + گروه‌های آکاردئونی)
 * و بنر هشدارهای فوری — بارگذاری تنبل (Lazy) برای حفظ حجم جاوااسکریپت شروع برنامه زیر ۱۸۰KB
 */
import { esc, hasPermission, can, resolveUserDisplayName, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { NAV_ROUTES, DIAL_PERMS, getVisibleBottomNavSlots, getAllowedBottomNavSlots, bnavKey, BNAV_MAX } from '../core/navMap.js';
import { openDialog, showToast } from './feedback.js';

const MORE_PINS_KEY = 'emperor_more_pins_v1';
export const DEFAULT_MORE_PINS = ['phone-lookup', 'packing', 'customers', 'import-receipt', 'notes'];

export function openChatChooserSheet(ctx) {
  const state = ctx.store.getState();
  const mc = ctx.store.getMetaCounts?.();
  const openTasks = mc ? Number(mc.openTasks || 0) : (state.teamChat?.tasks || []).filter((t) => !t.done).length;
  const openSupport = mc ? Number(mc.openSupport || 0) : (state.supportChat?.threads || []).filter((t) => !t.resolved).length;
  openDialog({
    title: '💬 گفتگو و پشتیبانی',
    bottomSheet: true,
    html: `
      <div class="acc-overflow-list" data-chat-chooser="1">
        <button type="button" class="acc-ov-item" id="btn-support-chat">
          <span>🎧</span>
          <span>پشتیبانی مشتری‌ها ${openSupport > 0 ? `(${faNumber(openSupport)} باز)` : ''}</span>
        </button>
        <button type="button" class="acc-ov-item" id="btn-team-chat">
          <span>👥</span>
          <span>چت تیم و وظایف ${openTasks > 0 ? `(${faNumber(openTasks)} کار باز)` : ''}</span>
        </button>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#btn-support-chat')?.addEventListener('click', () => {
        close();
        ctx.actions.openSupportChat?.();
      });
      body.querySelector('#btn-team-chat')?.addEventListener('click', () => {
        close();
        ctx.actions.openTeamChat?.();
      });
    },
  });
}

export function openMobileMoreSheetFromApp({ store, ctx, navigate, currentRoute = '' }) {
  const state = store.getState();
  const role = store.getRoleState();
  const isDark = (state.settings.theme || 'light') === 'dark';
  const vw = typeof window !== 'undefined' ? window.innerWidth : 360;
  const userKey = sessionStore.getUser()?.id || sessionStore.getUser()?.email || '';
  const bottomRoutes = new Set(getVisibleBottomNavSlots(role, hasPermission, vw, userKey).map((s) => s.targetRoute));
  const hasRoute = (r) => NAV_ROUTES[r] && hasPermission(role, NAV_ROUTES[r].permission);
  const canDial = (act) => !DIAL_PERMS[act] || hasPermission(role, DIAL_PERMS[act]);
  const canLinks = hasPermission(role, 'o.review') || hasPermission(role, 'orders.create');
  const newLinks = (state.linkOrders || []).filter((l) => l.status === 'new').length;
  const mc = store.getMetaCounts?.();
  const unshippedCount = (state.orders || []).filter((o) => !o.archived && (o.status === 'pending' || o.status === 'packing')).length;
  const openTasks = mc ? mc.openTasks : (state.teamChat?.tasks || []).filter((t) => !t.done).length;
  const openSupport = mc ? mc.openSupport : (state.supportChat?.threads || []).filter((t) => !t.resolved).length;

  const rt = (k, icon, title) => ({ icon: NAV_ROUTES[k]?.icon || icon, title: NAV_ROUTES[k]?.title || title });
  const catalog = [
    { key: 'products', grp: 'orders', route: 'products', ok: hasRoute('products') && hasPermission(role, 'accounting.view') && !bottomRoutes.has('products'), ...rt('products', '🛍', 'محصولات'), attr: 'data-more-go="products"' },
    { key: 'packing', grp: 'orders', route: 'packing', ok: hasRoute('packing') && !bottomRoutes.has('packing'), ...rt('packing', '📦', 'صف ارسال'), attr: 'data-more-go="packing"', badge: unshippedCount },
    { key: 'parcels', grp: 'orders', route: 'parcels', ok: hasRoute('parcels') && !bottomRoutes.has('parcels'), ...rt('parcels', '📮', 'ارسال و پست'), attr: 'data-more-go="parcels"' },
    { key: 'import-receipt', grp: 'orders', ok: canDial('import-receipt'), icon: '📄', title: 'ورود رسید پست', attr: 'data-more-dial="import-receipt"' },
    { key: 'import-excel', grp: 'orders', ok: canDial('import-excel'), icon: '📥', title: 'ورود اکسل', attr: 'data-more-dial="import-excel"' },
    { key: 'link-orders', grp: 'orders', ok: canLinks, icon: '🔗', title: 'سفارش لینکی', id: 'more-link-orders', sel: '#more-link-orders', badge: newLinks },
    { key: 'flagged', grp: 'orders', ok: hasPermission(role, 'orders.view'), icon: '⭐', title: 'نشان‌شده‌ها', id: 'more-flagged', sel: '#more-flagged' },
    { key: 'archive', grp: 'orders', ok: hasPermission(role, 'o.listdel'), icon: '🗄️', title: 'بایگانی', id: 'more-archive', sel: '#more-archive' },
    { key: 'customers', grp: 'customers', route: 'customers', ok: hasRoute('customers') && !bottomRoutes.has('customers'), ...rt('customers', '👥', 'مشتری‌ها'), attr: 'data-more-go="customers"' },
    { key: 'phone-lookup', grp: 'customers', ok: canDial('phone-lookup'), icon: '🔍', title: 'جستجو شماره', attr: 'data-more-dial="phone-lookup"' },
    { key: 'notes', grp: 'customers', ok: hasPermission(role, 'customers.view'), icon: '📝', title: 'یادداشت‌ها', id: 'more-notes', sel: '#more-notes' },
    { key: 'bulk-msg', grp: 'customers', ok: canDial('bulk-msg'), icon: '📨', title: 'پیام انبوه', attr: 'data-more-dial="bulk-msg"' },
    { key: 'support-chat', grp: 'customers', ok: canDial('support-chat'), icon: '🎧', title: 'پشتیبانی', attr: 'data-more-dial="support-chat"', badge: openSupport },
    { key: 'team-chat', grp: 'customers', ok: canDial('team-chat'), icon: '💬', title: 'چت تیم', attr: 'data-more-dial="team-chat"', badge: openTasks },
    { key: 'accounting', grp: 'finance', route: 'accounting', ok: hasRoute('accounting') && !bottomRoutes.has('accounting'), ...rt('accounting', '🧮', 'حسابداری'), attr: 'data-more-go="accounting"' },
    { key: 'foot-pricing', grp: 'finance', ok: true, icon: '📏', title: 'سایز پا و قیمت', id: 'more-foot-pricing', sel: '#more-foot-pricing' },
    { key: 'analytics', grp: 'finance', route: 'analytics', ok: hasRoute('analytics') && !bottomRoutes.has('analytics'), icon: NAV_ROUTES.analytics?.icon || '📊', title: 'تحلیل و گزارش‌ها', attr: 'data-more-go="analytics"' },
    { key: 'data', grp: 'settings', route: 'data', ok: hasRoute('data'), ...rt('data', '💾', 'پشتیبان و سرور'), attr: 'data-more-go="data"' },
    { key: 'tools', grp: 'settings', route: 'tools', ok: hasRoute('tools'), ...rt('tools', '⚙️', 'تیم و تنظیمات'), attr: 'data-more-go="tools"' },
    { key: 'widget-cfg', grp: 'settings', ok: true, icon: '✨', title: 'ویجت من', id: 'more-widget-cfg', sel: '#more-widget-cfg' },
    { key: 'telefonchy', grp: 'settings', ok: hasPermission(role, 'admin.roles'), icon: '📞', title: 'تنظیمات تلفنچی', id: 'more-telefonchy', sel: '#more-telefonchy' },
    { key: 'bnav-edit', grp: 'settings', ok: true, icon: '🧩', title: 'ویرایش نوار پایین', id: 'more-bnav-edit', sel: '#more-bnav-edit' },
    { key: 'appearance', grp: 'settings', ok: true, icon: '🎨', title: 'رنگ و تم برنامه', id: 'more-appearance', sel: '#more-appearance' },
    ...(typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function'
      ? [{ key: 'android-server', grp: 'settings', ok: true, icon: '📡', title: 'تنظیمات سرور اپ', id: 'more-android-server', sel: '#more-android-server' }]
      : []),
    { key: 'sound', grp: 'settings', ok: true, icon: window.localStorage?.getItem('emperor_ui_sound_v1') === '0' ? '🔇' : '🔊', title: 'صدای دکمه‌ها', id: 'more-sound-toggle', sel: '#more-sound-toggle' },
    { key: 'theme', grp: 'settings', ok: true, icon: isDark ? '☀️' : '🌙', title: isDark ? 'حالت روشن' : 'حالت تاریک', id: 'more-theme-toggle', sel: '#more-theme-toggle' },
  ];
  const groups = [
    { key: 'orders', icon: '📦', title: 'سفارش‌ها و ارسال' },
    { key: 'customers', icon: '👥', title: 'مشتری‌ها' },
    { key: 'finance', icon: '🧮', title: 'مالی' },
    { key: 'settings', icon: '⚙️', title: 'تنظیمات، سرور و پشتیبان' },
  ];
  return renderMobileMoreSheet({
    catalog,
    groups,
    dialPerms: DIAL_PERMS,
    store,
    ctx,
    navigate,
    currentRoute,
    gridClass: 'old-menu-grid',
    headClass: 'old-cat-head',
  });
}

export function loadMorePins() {
  try {
    const raw = window.localStorage.getItem(MORE_PINS_KEY);
    if (!raw) return [...DEFAULT_MORE_PINS];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [...DEFAULT_MORE_PINS];
  } catch {
    return [...DEFAULT_MORE_PINS];
  }
}

export function saveMorePins(pins) {
  try {
    window.localStorage.setItem(MORE_PINS_KEY, JSON.stringify(pins));
  } catch {
    // ignore storage errors
  }
}

export function renderMobileMoreSheet(
  {
    catalog,
    groups,
    dialPerms,
    store,
    ctx,
    navigate,
    currentRoute = '',
    gridClass = 'old-menu-grid',
    headClass = 'old-cat-head',
  },
  editMode = false
) {
  const role = store.getRoleState();
  const visible = (catalog || []).filter((it) => it.ok);
  const pins = loadMorePins();
  const pinSet = new Set(pins);
  const byKey = new Map(visible.map((it) => [it.key, it]));
  const favItems = pins.map((k) => byKey.get(k)).filter(Boolean);
  const groupList =
    Array.isArray(groups) && groups.length
      ? groups
      : [
          { key: 'orders', icon: '📦', title: 'سفارش‌ها و ارسال' },
          { key: 'customers', icon: '👥', title: 'مشتری‌ها' },
          { key: 'finance', icon: '🧮', title: 'مالی' },
          { key: 'settings', icon: '⚙️', title: 'تنظیمات، سرور و پشتیبان' },
        ];

  const tileBtn = (it, inFav = false) => {
    const pinned = pinSet.has(it.key);
    const isCurrent = Boolean(currentRoute && it.route && it.route === currentRoute);
    const icTone = it.grp ? `ic-${esc(it.grp)}` : 'ic-settings';
    const badgeHtml =
      !editMode && Number(it.badge) > 0
        ? `<span class="old-menu-badge">${Number(it.badge) > 99 ? '۹۹+' : faNumber(Number(it.badge))}</span>`
        : '';

    if (editMode) {
      return `
        <button type="button" class="old-menu-tile is-edit-tile ${pinned ? 'is-pinned' : ''}" data-pin-toggle="${esc(it.key)}" aria-pressed="${pinned ? 'true' : 'false'}">
          <span class="more-pin-mark" aria-hidden="true">${pinned ? '⭐' : '＋'}</span>
          <span class="old-menu-ic ${icTone}" aria-hidden="true">${it.icon}</span>
          <span class="old-menu-lbl">${esc(it.title)}</span>
        </button>
      `;
    }
    return `
      <button type="button" class="old-menu-tile ${inFav ? 'is-fav-tile' : ''} ${isCurrent ? 'is-current-tile' : ''}" ${it.id ? `id="${it.id}"` : ''} ${it.attr || ''}>
        ${badgeHtml}
        <span class="old-menu-ic ${icTone}" aria-hidden="true">${it.icon}</span>
        <span class="old-menu-lbl">${esc(it.title)}</span>
      </button>
    `;
  };

  const renderGroup = (grpKey, icon, title, openByDefault = false) => {
    const items = visible.filter((it) => it.grp === grpKey && (editMode || !pinSet.has(it.key)));
    if (!items.length) return '';
    return `
      <details class="more-group-acc" ${openByDefault || editMode ? 'open' : ''}>
        <summary class="${headClass}">
          <span class="old-cat-gem" aria-hidden="true">◆</span>
          <span class="old-cat-ic" aria-hidden="true">${icon}</span>
          <span class="old-cat-lbl">${esc(title)}</span>
          <span class="old-cat-count">${faNumber(items.length)}</span>
          <span class="old-cat-line" aria-hidden="true"></span>
          <span class="more-acc-chev" aria-hidden="true">▾</span>
        </summary>
        <div class="${gridClass}">${items.map((it) => tileBtn(it, false)).join('')}</div>
      </details>
    `;
  };

  const reopen = (nextEdit) =>
    renderMobileMoreSheet(
      { catalog, groups: groupList, dialPerms, store, ctx, navigate, currentRoute, gridClass, headClass },
      nextEdit
    );

  const moreBtn = document.getElementById('bnav-more-btn');
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');

  openDialog({
    title: editMode ? '📌 چیدمان پرکاربردها' : '☰ بیشتر',
    bottomSheet: true,
    html: `
      <div class="old-menu-sheet ${editMode ? 'is-pin-edit' : ''}" data-more-sheet="1">
        ${
          !editMode
            ? `<button type="button" class="more-global-search-row" id="more-global-search-btn">
                <span class="more-global-search-ic" aria-hidden="true">🔍</span>
                <span class="more-global-search-txt">
                  <strong>جستجوی بخش‌ها و تنظیمات</strong>
                  <small>پیدا کردن سریع هر صفحه، تب یا تنظیم</small>
                </span>
                <span class="more-global-search-chev" aria-hidden="true">‹</span>
              </button>`
            : ''
        }
        <div class="more-fav-bar">
          <div class="more-fav-title"><span>⭐</span><strong>پرکاربردها</strong></div>
          <div class="more-fav-actions">
            ${
              editMode
                ? '<button type="button" class="btn btn-ghost btn-xs more-pin-reset-btn" id="more-pin-reset-btn">بازگردانی</button>'
                : ''
            }
            <button type="button" class="btn btn-ghost btn-xs more-pin-edit-btn" id="more-pin-edit-btn">
              ${editMode ? '✔ ذخیره' : '📌 سنجاق'}
            </button>
          </div>
        </div>
        ${
          editMode
            ? '<p class="small muted more-edit-hint">روی هر گزینه بزنید تا به بخش «پرکاربردها» سنجاق یا از آن جدا شود.</p>'
            : favItems.length
              ? `<div class="${gridClass} more-fav-grid">${favItems.map((it) => tileBtn(it, true)).join('')}</div>`
              : '<p class="small muted more-edit-hint">برای دسترسی سریع، با دکمه «سنجاق» گزینه‌های پرکاربرد را اینجا بگذارید.</p>'
        }
        ${groupList.map((g, idx) => renderGroup(g.key, g.icon, g.title, idx === 0 && !favItems.length)).join('')}
        ${editMode ? '' : '<div class="more-version-info small muted" id="more-version-info" aria-live="polite"></div>'}
      </div>
    `,
    onMount(body, close) {
      fillVersionInfo(body.querySelector('#more-version-info'));
      body.querySelector('#more-global-search-btn')?.addEventListener('click', () => {
        ctx.actions.openGlobalSearch?.();
      });
      body.querySelector('#more-pin-edit-btn')?.addEventListener('click', () => {
        reopen(!editMode);
      });
      body.querySelector('#more-pin-reset-btn')?.addEventListener('click', () => {
        saveMorePins([...DEFAULT_MORE_PINS]);
        showToast('چیدمان پرکاربردها به حالت پیش‌فرض برگشت.', 'ok');
        reopen(true);
      });
      if (editMode) {
        body.querySelectorAll('[data-pin-toggle]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.pinToggle;
            const cur = loadMorePins();
            const idx = cur.indexOf(key);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(key);
            saveMorePins(cur);
            reopen(true);
          });
        });
        return;
      }
      body.querySelectorAll('[data-more-dial]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.moreDial;
          close();
          if (dialPerms?.[act] && !hasPermission(role, dialPerms[act])) {
            showToast('سطح دسترسی فعلی اجازه این عملیات را ندارد.', 'warn');
            return;
          }
          if (act === 'phone-lookup') ctx.actions.openPhoneLookup();
          else if (act === 'new-order') ctx.actions.openOrderForm();
          else if (act === 'import-excel') ctx.actions.openExcelImport();
          else if (act === 'new-call') ctx.actions.openCallForm();
          else if (act === 'import-receipt') ctx.actions.openReceiptImport();
          else if (act === 'bulk-msg') ctx.actions.openBulkMessaging();
          else if (act === 'support-chat') ctx.actions.openSupportChat();
          else if (act === 'team-chat') ctx.actions.openTeamChat();
        });
      });
      body.querySelectorAll('[data-more-go]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          navigate(btn.dataset.moreGo);
        });
      });
      body.querySelector('#more-link-orders')?.addEventListener('click', () => {
        close();
        ctx.actions.openLinkOrdersModal();
      });
      body.querySelector('#more-notes')?.addEventListener('click', () => {
        close();
        if (!hasPermission(role, 'customers.view')) {
          showToast('سطح دسترسی فعلی اجازه مشاهده یادداشت‌ها را ندارد.', 'warn');
          return;
        }
        ctx.actions.openCustomerNotes?.();
      });
      body.querySelector('#more-flagged')?.addEventListener('click', () => {
        close();
        if (!hasPermission(role, 'orders.view')) {
          showToast('سطح دسترسی فعلی اجازه مشاهده سفارش‌ها را ندارد.', 'warn');
          return;
        }
        ctx.actions.openOrdersFiltered?.({ onlyFlagged: true });
      });
      body.querySelector('#more-archive')?.addEventListener('click', () => {
        close();
        if (!hasPermission(role, 'o.listdel')) {
          showToast('سطح دسترسی فعلی اجازه مشاهده بایگانی را ندارد.', 'warn');
          return;
        }
        ctx.actions.openOrdersFiltered?.({ showArchived: true });
      });
      body.querySelector('#more-foot-pricing')?.addEventListener('click', () => {
        close();
        ctx.actions.openFootPricing?.('foot');
      });
      body.querySelector('#more-widget-cfg')?.addEventListener('click', () => {
        close();
        ctx.actions.openWidgetSettings('icons');
      });
      body.querySelector('#more-telefonchy')?.addEventListener('click', () => {
        close();
        ctx.actions.openTelefonchySettings?.();
      });
      body.querySelector('#more-bnav-edit')?.addEventListener('click', () => {
        close();
        openBottomNavEditor({ store, navigate, currentRoute });
      });
      body.querySelector('#more-appearance')?.addEventListener('click', () => {
        close();
        ctx.actions.openAppearanceModal?.();
      });
      body.querySelector('#more-android-server')?.addEventListener('click', () => {
        close();
        if (typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function') {
          window.EmperorAndroid.openServerSettings();
        }
      });
      body.querySelector('#more-sound-toggle')?.addEventListener('click', async () => {
        try {
          const mod = await import('./soundFx.js');
          const next = mod.toggleSoundEnabled();
          showToast(next ? '🔊 صدای تعاملی دکمه‌ها و منوها روشن شد.' : '🔇 صدای دکمه‌ها خاموش شد.', 'ok');
        } catch {
          // ignore
        }
        close();
      });
      body.querySelector('#more-theme-toggle')?.addEventListener('click', () => {
        store.update((s) => {
          s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
        });
        close();
      });
    },
  });
}

export function renderUrgentBannerDom({ el, cfg, counts, role, navigate, ctx, onDismiss }) {
  const chips = [];
  if (cfg.showUnshipped && counts.unshipped > 0 && hasPermission(role, 'packing.view')) {
    chips.push(`<button type="button" class="pill pill-warn" data-urg-go="packing">📦 ${faNumber(counts.unshipped)} سفارش ارسال‌نشده</button>`);
  }
  if (cfg.showMissed && counts.missed > 0 && hasPermission(role, 'crm.view')) {
    chips.push(`<button type="button" class="pill pill-bad" data-urg-queue="pbx_missed">📵 ${faNumber(counts.missed)} تماس از دست رفته</button>`);
  }
  if (cfg.showBirthdays && counts.bdays > 0 && hasPermission(role, 'crm.view')) {
    chips.push(`<button type="button" class="pill pill-gold" data-urg-queue="birthday">🎂 ${faNumber(counts.bdays)} تولد نزدیک</button>`);
  }
  if (!chips.length) {
    el.hidden = true;
    return false;
  }
  el.hidden = false;
  el.innerHTML = `
    <div class="toolbar urgent-chips">
      <strong>🔔 یادآور فوری:</strong>
      ${chips.join('')}
    </div>
    <button type="button" class="btn btn-sm" id="urg-dismiss" aria-label="بستن یادآور">بستن ✕</button>
  `;
  el.querySelectorAll('[data-urg-go]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.urgGo));
  });
  el.querySelectorAll('[data-urg-queue]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openCrmQueueBucket(btn.dataset.urgQueue));
  });
  el.querySelector('#urg-dismiss')?.addEventListener('click', () => {
    onDismiss?.();
    el.hidden = true;
  });
  return true;
}

export function renderUserMenuPopoverDom({
  pop,
  store,
  sessionStore,
  ctx,
  closeUserMenu,
  loadLoginGateMod,
  refreshConnectionBadge,
  renderCurrentView,
}) {
  if (!pop) return;
  const state = store.getState();
  const role = store.getRoleState();
  const isAdmin = hasPermission(role, 'admin.roles');
  const sessUser = sessionStore.getUser();
  const opName = resolveUserDisplayName(state, sessUser);
  const matchedUser = (state.users || []).find(
    (u) => (u.name || '').trim().toLowerCase() === opName.trim().toLowerCase()
  );
  const email = sessUser?.email || matchedUser?.email || '';
  const isRest = state.settings.backendMode === 'rest';
  const isAuthed = sessionStore.isAuthenticated();
  const canData = hasPermission(role, 'data.view');
  const canTools = hasPermission(role, 'admin.roles');

  pop.innerHTML = `
    <div class="um-head">
      <div class="um-avatar" aria-hidden="true">${esc(opName.trim().charAt(0) || 'ک')}</div>
      <div class="um-ident">
        <strong>${esc(opName)}</strong>
        ${email ? `<span class="um-email ltr">${esc(email)}</span>` : ''}
        <span class="pill pill-gold um-role">${esc(role.label)}</span>
      </div>
      <button type="button" class="icon-btn um-close-btn" id="um-close-btn" aria-label="بستن منوی حساب">✕</button>
    </div>
    <div class="um-list">
      ${canData ? '<button type="button" class="um-item" id="um-data-backup" role="menuitem"><span>💾</span><span>پشتیبان و سرور</span></button>' : ''}
      ${canTools ? '<button type="button" class="um-item" id="um-account" role="menuitem"><span>⚙️</span><span>تیم و تنظیمات</span></button>' : ''}
      ${(isRest ? Boolean(isAuthed && sessUser?.role === 'admin' && !sessUser?.sid) : isAdmin) ? '<button type="button" class="um-item" id="um-audit" role="menuitem"><span>📜</span><span>گزارش فعالیت‌ها</span></button>' : ''}
      ${isRest && isAuthed && sessUser?.role === 'admin' && !sessUser?.sid ? '<button type="button" class="um-item" id="um-ai-supervisor" role="menuitem"><span>🛡️</span><span>ناظر هوشمند</span></button>' : ''}
      ${isRest && isAuthed && sessUser?.role === 'admin' && !sessUser?.sid ? '<button type="button" class="um-item" id="um-server-monitor" role="menuitem"><span>🛰️</span><span>سرور و نظارت</span></button>' : ''}
      ${isAdmin ? '<button type="button" class="um-item" id="um-shop-bot" role="menuitem"><span>🤖</span><span>ربات فروشگاه (به‌زودی)</span></button>' : ''}
      ${isAuthed ? '<button type="button" class="um-item" id="um-change-pass" role="menuitem"><span>🔑</span><span>تغییر رمز من</span></button>' : ''}
      <button type="button" class="um-item" id="um-appearance" role="menuitem"><span>🎨</span><span>رنگ و تم برنامه</span></button>
      <button type="button" class="um-item" id="um-widget" role="menuitem"><span>✨</span><span>تنظیمات ویجت من</span></button>
      ${
        typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function'
          ? '<button type="button" class="um-item" id="um-android-server" role="menuitem"><span>📡</span><span>تنظیمات سرور اندروید</span></button>'
          : ''
      }
      ${
        !isAuthed && !isAdmin
          ? '<button type="button" class="um-item" id="um-local-admin" role="menuitem"><span>👑</span><span>بازگشت به حالت مدیر محلی</span></button>'
          : ''
      }
      <hr class="divider" />
      <button type="button" class="um-item um-danger" id="um-logout" role="menuitem">
        <span>🚪</span><span>${isRest && !isAuthed ? 'ورود به حساب سرور' : 'خروج از حساب'}</span>
      </button>
    </div>
  `;

  pop.querySelector('#um-close-btn')?.addEventListener('click', () => {
    closeUserMenu();
  });
  pop.querySelector('#um-data-backup')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openDataBackupSection('status');
  });
  pop.querySelector('#um-account')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('perms');
  });
  pop.querySelector('#um-audit')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('audit');
  });
  pop.querySelector('#um-ai-supervisor')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('ai-supervisor');
  });
  pop.querySelector('#um-server-monitor')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('server-monitor');
  });
  pop.querySelector('#um-shop-bot')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openToolsSection('shop-bot');
  });
  pop.querySelector('#um-change-pass')?.addEventListener('click', () => {
    closeUserMenu();
    import('./changePasswordModal.js')
      .then((m) => m.openChangePasswordModal({ store, sessionStore, showToast }))
      .catch(() => showToast('خطا در باز کردن فرم تغییر رمز.', 'bad'));
  });
  pop.querySelector('#um-appearance')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openAppearanceModal?.();
  });
  pop.querySelector('#um-widget')?.addEventListener('click', () => {
    closeUserMenu();
    ctx.actions.openWidgetSettings('icons');
  });
  pop.querySelector('#um-android-server')?.addEventListener('click', () => {
    closeUserMenu();
    if (typeof window !== 'undefined' && typeof window.EmperorAndroid?.openServerSettings === 'function') {
      window.EmperorAndroid.openServerSettings();
    }
  });
  pop.querySelector('#um-local-admin')?.addEventListener('click', () => {
    closeUserMenu();
    if (sessionStore.isAuthenticated()) return;
    store.update((s) => {
      s.settings.activeRoleKey = 'admin';
    }, 'بازگشت به نقش مدیر محلی');
    showToast('حالت محلی به «مدیر کل» بازگشت.', 'ok');
  });
  pop.querySelector('#um-logout')?.addEventListener('click', () => {
    closeUserMenu();
    if (sessionStore.isAuthenticated()) {
      loadLoginGateMod().then((m) => m.logoutAndReload());
    } else if (store.getState().settings.backendMode === 'rest') {
      loadLoginGateMod()
        .then((m) => m.requireLogin())
        .then(() => {
          refreshConnectionBadge();
          renderCurrentView();
        });
    } else if (canTools) {
      ctx.actions.openToolsSection('role');
      showToast('برای تغییر کاربر یا نقش محلی، بخش «نام و نقش شما» را ویرایش کنید.', 'ok');
    } else {
      showToast('در حالت محلی برای تغییر نقش، از گزینه «بازگشت به حالت مدیر محلی» استفاده کنید.', 'ok');
    }
  });
}

function faDateTime(ms) {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return '';
  }
}

/** تاریخ و ساعت آخرین به‌روزرسانی برنامه و آخرین همگام‌سازی داده */
function fillVersionInfo(el) {
  if (!el) return;
  let sync = 0;
  try {
    sync = Number(localStorage.getItem('emperor_last_sync_at')) || 0;
  } catch {
    sync = 0;
  }
  const render = (builtAt) => {
    const out = [];
    if (builtAt) out.push(`🆕 آخرین به‌روزرسانی برنامه: ${faDateTime(builtAt)}`);
    if (sync) out.push(`🔄 آخرین همگام‌سازی داده: ${faDateTime(sync)}`);
    el.textContent = '';
    out.forEach((t) => {
      const d = document.createElement('div');
      d.textContent = t;
      el.appendChild(d);
    });
  };
  render(0);
  if (/(?:^|\.)github\.io$/i.test(window.location?.hostname || '')) return;
  fetch('/version.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => render(Number(j?.builtAt) || 0))
    .catch(() => {});
}


export function openBottomNavEditor({ store, navigate, currentRoute = 'today' }) {
  const role = store.getRoleState();
  const userKey = sessionStore.getUser()?.id || sessionStore.getUser()?.email || '';
  const all = getAllowedBottomNavSlots(role, hasPermission);
  const byId = new Map(all.map((s) => [s.id, s]));
  const picked = getVisibleBottomNavSlots(role, hasPermission, 360, userKey).map((s) => s.id).filter((id) => byId.has(id));
  const draw = () => {
    const selHtml = picked.map((id, i) => {
      const s = byId.get(id);
      if (!s) return '';
      return `<div class="bn-edit-row is-on" data-bn-id="${esc(id)}">
        <span class="bn-edit-idx">${faNumber(i + 1)}</span>
        <strong class="bn-edit-lbl">${esc(s.label)}</strong>
        <button type="button" class="btn btn-xs btn-ghost" data-bn-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="بالا">▲</button>
        <button type="button" class="btn btn-xs btn-ghost" data-bn-down="${i}" ${i === picked.length - 1 ? 'disabled' : ''} aria-label="پایین">▼</button>
        <button type="button" class="btn btn-xs btn-ghost" data-bn-rm="${esc(id)}" aria-label="حذف">✕</button>
      </div>`;
    }).join('');
    const availHtml = all.filter((s) => !picked.includes(s.id)).map((s) =>
      `<button type="button" class="acc-ov-item" data-bn-add="${esc(s.id)}"><span>＋</span><span>${esc(s.label)}</span></button>`
    ).join('');
    return `<div class="bn-edit-picked">${selHtml || '<p class="small muted">موردی انتخاب نشده است.</p>'}</div>
      ${availHtml ? `<p class="small muted mt-1">بخش‌های مجاز دیگر:</p><div class="acc-overflow-list">${availHtml}</div>` : ''}`;
  };
  openDialog({
    title: '🧩 ویرایش نوار پایین',
    bottomSheet: true,
    html: `<p class="small muted" id="bn-hint"></p><div id="bn-list">${draw()}</div>
      <div class="toolbar mt-1 gap-xs"><button type="button" class="btn btn-primary" id="bn-save">ذخیره</button><button type="button" class="btn" id="bn-reset">پیش‌فرض</button></div>`,
    onMount(body, close) {
      const hint = body.querySelector('#bn-hint');
      const list = body.querySelector('#bn-list');
      const upd = () => {
        list.innerHTML = draw();
        hint.textContent = `تا ${faNumber(BNAV_MAX)} مورد انتخاب و مرتب کنید (الان ${faNumber(picked.length)} تا). فقط بخش‌های مجاز شما نمایش داده می‌شوند.`;
      };
      upd();
      list.addEventListener('click', (e) => {
        const up = e.target.closest('[data-bn-up]');
        if (up) {
          const i = Number(up.dataset.bnUp);
          if (i > 0) { [picked[i - 1], picked[i]] = [picked[i], picked[i - 1]]; upd(); }
          return;
        }
        const dn = e.target.closest('[data-bn-down]');
        if (dn) {
          const i = Number(dn.dataset.bnDown);
          if (i < picked.length - 1) { [picked[i + 1], picked[i]] = [picked[i], picked[i + 1]]; upd(); }
          return;
        }
        const rm = e.target.closest('[data-bn-rm]');
        if (rm) {
          const i = picked.indexOf(rm.dataset.bnRm);
          if (i >= 0) { picked.splice(i, 1); upd(); }
          return;
        }
        const add = e.target.closest('[data-bn-add]');
        if (add) {
          const id = add.dataset.bnAdd;
          if (!byId.has(id)) return;
          if (picked.length >= BNAV_MAX) { showToast(`حداکثر ${faNumber(BNAV_MAX)} مورد`, 'warn'); return; }
          if (!picked.includes(id)) { picked.push(id); upd(); }
        }
      });
      const apply = () => {
        close();
        const nav = document.getElementById('bottom-nav');
        if (nav) nav.dataset.sig = '';
        navigate(currentRoute || 'today');
      };
      body.querySelector('#bn-save')?.addEventListener('click', () => {
        if (!picked.length) { showToast('حداقل یک مورد انتخاب کن', 'warn'); return; }
        saveBnavPref(picked.filter((id) => byId.has(id)), userKey);
        apply();
      });
      body.querySelector('#bn-reset')?.addEventListener('click', () => { saveBnavPref(null, userKey); apply(); });
    },
  });
}

export function saveBnavPref(ids, userKey = '') {
  try {
    const key = bnavKey(userKey);
    if (ids) window.localStorage.setItem(key, JSON.stringify(ids.slice(0, BNAV_MAX)));
    else window.localStorage.removeItem(key);
  } catch {
  }
}
