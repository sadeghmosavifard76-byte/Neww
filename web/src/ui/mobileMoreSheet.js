/**
 * شیت پایینی فشرده و پین‌پذیر «بیشتر» (۳ ستونه + پرکاربردها + گروه‌های آکاردئونی)
 * و بنر هشدارهای فوری — بارگذاری تنبل (Lazy) برای حفظ حجم جاوااسکریپت شروع برنامه زیر ۱۸۰KB
 */
import { esc, hasPermission, can } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog, showToast } from './feedback.js';

const MORE_PINS_KEY = 'emperor_more_pins_v1';
export const DEFAULT_MORE_PINS = ['phone-lookup', 'accounting', 'customers', 'import-receipt', 'analytics'];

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
  const isAdmin = role.role === 'admin' || can(role, 'admin.roles');
  const sessUser = sessionStore.getUser();
  const opName = state.settings.operatorName || 'همکار';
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
    </div>
    <div class="um-list">
      ${canData ? '<button type="button" class="um-item" id="um-data-backup" role="menuitem"><span>💾</span><span>پشتیبان و سرور</span></button>' : ''}
      ${canTools ? '<button type="button" class="um-item" id="um-account" role="menuitem"><span>⚙️</span><span>تیم و تنظیمات</span></button>' : ''}
      ${isAdmin ? '<button type="button" class="um-item" id="um-audit" role="menuitem"><span>📜</span><span>گزارش فعالیت‌ها</span></button>' : ''}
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
  const lines = [];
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
  fetch('/version.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => render(Number(j?.builtAt) || 0))
    .catch(() => {});
  return lines;
}
