/**
 * پنل مدیریت کاربران سرور، لینک دعوت یک‌بارمصرف، نشست‌های فعال و گزارش فعالیت‌های سرور (مرحله ۶)
 * فقط برای مالک (ADMIN محیطی سرور) بارگذاری می‌شود (Lazy chunk).
 */
import { esc, cleanText, safeJsonParse, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { showToast } from '../ui/feedback.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

/**
 * نگاشت صریح ۸ نقش/الگوی محلی قبلی به ۳ نقش مجاز در سرور (accountant / staff / viewer)
 * توجه مهم:
 * - سرور اجازه ایجاد حساب «admin» دوم را نمی‌دهد؛ نقش‌های غیرحسابدار با «سرپرست» روی سرور
 *   به صورت ایمن به «staff» نگاشت می‌شوند (یا در صورت نیاز مالک می‌تواند «accountant» انتخاب کند).
 * - «none» روی سرور به «viewer» نگاشت می‌شود (در سرور بیننده می‌تواند سفارش‌ها را بدون شماره و مالی ببیند).
 */
export const LEGACY_TO_SERVER_ROLE_MAP = Object.freeze([
  { id: 'none', label: '🚫 هیچ دسترسی (محلی)', serverRole: 'viewer', note: 'در سرور بیننده (بدون تلفن و مالی)' },
  { id: 'viewer', label: '👁️ فقط مشاهده', serverRole: 'viewer', note: 'مشاهده سفارش/ارسال با شماره پنهان' },
  { id: 'packer', label: '📦 بسته‌بندی', serverRole: 'staff', note: 'کارمند (سفارش، ارسال، بسته‌بندی)' },
  { id: 'operator', label: '🛒 اپراتور فروش', serverRole: 'staff', note: 'کارمند (سفارش، مشتری، تماس — بدون مالی)' },
  { id: 'crm_only', label: '☎️ CRM و تماس', serverRole: 'staff', note: 'کارمند (سفارش، مشتری، تماس — بدون مالی)' },
  { id: 'seller', label: '🛍️ فروشنده (قدیمی)', serverRole: 'staff', note: 'کارمند (هم‌معنی اپراتور فروش)' },
  { id: 'accountant', label: '🧾 حسابدار', serverRole: 'accountant', note: 'دسترسی کامل مالی + مشاهده سفارش و مشتری' },
  { id: 'supervisor', label: '⭐ سرپرست / مدیر محلی', serverRole: 'staff', note: 'حساب مدیر دوم در سرور ساخته نمی‌شود؛ پیش‌فرض کارمند (یا با انتخاب دستی حسابدار)' },
]);

export const SERVER_ROLE_LABELS = Object.freeze({
  accountant: '🧾 حسابدار',
  staff: '👤 کارمند',
  viewer: '👁️ بیننده',
});

export const USER_STATUS_META = Object.freeze({
  invited: { label: 'دعوت‌شده', cls: 'pill-gold' },
  active: { label: 'فعال', cls: 'pill-ok' },
  disabled: { label: 'غیرفعال', cls: 'pill-warn' },
  blocked: { label: 'مسدود', cls: 'pill-bad' },
  deleted: { label: 'حذف‌شده', cls: 'pill-muted' },
});

const AUDIT_EVENT_LABELS = Object.freeze({
  login_ok: 'ورود موفق',
  login_fail: 'ورود ناموفق / قفل',
  logout: 'خروج',
  invite_accept: 'پذیرش دعوت‌نامه',
  invite_issue: 'صدور لینک دعوت/بازنشانی',
  invite_revoke: 'لغو دعوت‌نامه',
  password_change: 'تغییر رمز عبور',
  user_create: 'ساخت حساب همکار',
  user_update: 'ویرایش مشخصات کاربر',
  role_change: 'تغییر نقش',
  user_status: 'تغییر وضعیت کاربر',
  session_revoke: 'لغو نشست فعال',
  forbidden_403: 'تلاش غیرمجاز (۴۰۳)',
  finance_edit: 'تغییر مالی در همگام‌سازی',
  backup_create: 'ایجاد پشتیبان سرور',
  backup_download: 'دانلود پشتیبان سرور',
  backup_restore: 'بازیابی پشتیبان سرور',
  backup_delete: 'حذف پشتیبان سرور',
});

/**
 * تبدیل هر نقش/الگوی محلی قدیمی به یکی از ۳ نقش استاندارد سرور
 * @param {string} presetOrRoleKey
 * @returns {'accountant' | 'staff' | 'viewer'}
 */
export function mapPresetToServerRole(presetOrRoleKey) {
  const key = String(presetOrRoleKey || '').trim().toLowerCase();
  if (key === 'accountant') return 'accountant';
  if (key === 'viewer' || key === 'none') return 'viewer';
  if (key === 'sales' || key === 'seller' || key === 'packer' || key === 'operator' || key === 'crm_only') {
    return 'staff';
  }
  // admin / supervisor محلی -> هرگز admin سرور ساخته نمی‌شود؛ نگاشت ایمن به staff
  if (key === 'supervisor' || key === 'admin') return 'staff';
  return 'staff';
}

/**
 * بررسی تکراری نبودن ایمیل بین حساب‌های سرور (شامل دعوت‌شده و حذف‌شده برای حفظ یکتایی ایمیل)
 * @param {string} email
 * @param {Array<{email?: string}>} serverUsers
 */
export function hasDuplicateServerEmail(email, serverUsers = []) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return false;
  return (Array.isArray(serverUsers) ? serverUsers : []).some(
    (u) => String(u?.email || '').trim().toLowerCase() === norm
  );
}

export function buildInviteShareUrl(invitePath = '') {
  const path = String(invitePath || '').trim();
  if (!path) return '';
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '';
  return origin ? `${origin}${path.startsWith('/') ? '' : '/'}${path}` : path;
}

async function adminFetch(store, path, options = {}) {
  const apiBase = resolveServerApiBase(store);
  const token = sessionStore.getToken();
  const res = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) {
    if (res.status === 401) sessionStore.clear('unauthorized');
    const err = new Error(
      res.status === 403
        ? 'دسترسی این کار برای حساب شما فعال نیست.'
        : json?.error || `HTTP ${res.status}`
    );
    err.status = res.status;
    throw err;
  }
  return json || {};
}

async function copyTextSafe(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'visually-hidden';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * رندر بخش مدیریت حساب‌های سرور داخل کارت «اعضا و دسترسی‌ها»
 */
export async function mountServerUsersSection({ container, ctx, openAccessEditor = null }) {
  if (!container) return;
  const sessUser = sessionStore.getUser();
  const isAuthenticated = sessionStore.isAuthenticated();

  if (!isAuthenticated) {
    container.innerHTML = '';
    return;
  }

  if (!sessUser || sessUser.role !== 'admin' || sessUser.sid) {
    container.innerHTML = `
      <hr class="divider" />
      <div class="section-alert-bar is-info">
        <strong>🔐 حساب‌های ورود به سرور</strong>
        <p class="small">مدیریت دعوت‌نامه‌ها، نقش‌های سرور و نشست‌های فعال فقط وقتی با حساب مالک اصلی سرور (ADMIN) وارد شده باشید فعال است.</p>
      </div>
    `;
    return;
  }

  let serverUsers = [];
  let pendingInvites = [];
  let activeSessions = [];
  let oneTimeInvite = null; // فقط تا وقتی صفحه باز است نگهداری می‌شود
  let attachTargetLocalUserId = '';
  let confirmDeleteUserId = '';
  let loadError = '';

  const loadData = async () => {
    try {
      const [uRes, sRes] = await Promise.all([
        adminFetch(ctx.store, '/admin/users'),
        adminFetch(ctx.store, '/admin/sessions'),
      ]);
      serverUsers = Array.isArray(uRes.users) ? uRes.users : [];
      pendingInvites = Array.isArray(uRes.invites) ? uRes.invites : [];
      activeSessions = Array.isArray(sRes.sessions) ? sRes.sessions : [];
      loadError = '';
    } catch (err) {
      loadError = err?.message || 'خطا در دریافت لیست حساب‌های سرور';
    }
  };

  await loadData();

  const render = () => {
    const localUsers = Array.isArray(ctx.store.getState().users) ? ctx.store.getState().users : [];
    const serverEmailSet = new Set(serverUsers.map((u) => String(u.email || '').trim().toLowerCase()).filter(Boolean));
    const unlinkedLocal = localUsers.filter((lu) => {
      const mail = String(lu?.email || '').trim().toLowerCase();
      return !mail || !serverEmailSet.has(mail);
    });

    const inviteByUser = new Map();
    for (const inv of pendingInvites) {
      if (inv && inv.userId && inv.status === 'pending') {
        inviteByUser.set(inv.userId, inv);
      }
    }

    const sessionsByUser = new Map();
    for (const s of activeSessions) {
      if (!s || !s.userId) continue;
      if (!sessionsByUser.has(s.userId)) sessionsByUser.set(s.userId, []);
      sessionsByUser.get(s.userId).push(s);
    }

    const activeUsersList = serverUsers.filter((u) => u.status !== 'deleted');
    const deletedUsersList = serverUsers.filter((u) => u.status === 'deleted');
    const attachTarget = unlinkedLocal.find((u) => u.id === attachTargetLocalUserId) || null;

    const inviteBannerHtml = oneTimeInvite
      ? `
        <div class="srv-invite-once stack gap-xs" role="status">
          <div class="order-card-top">
            <strong>🔗 لینک یک‌بارمصرف ${oneTimeInvite.kind === 'reset' ? 'بازنشانی رمز' : 'دعوت عضو جدید'} (${esc(oneTimeInvite.email || '')})</strong>
            <button type="button" class="btn btn-sm" id="srv-close-invite-once">بستن</button>
          </div>
          <p class="small">⚠️ این لینک <strong>فقط همین یک‌بار</strong> نمایش داده می‌شود و تا ۲۴ ساعت اعتبار دارد. آن را کپی کنید و برای همکار بفرستید:</p>
          <input class="input ltr" id="srv-invite-url-box" readonly value="${esc(buildInviteShareUrl(oneTimeInvite.path))}" />
          <div class="toolbar">
            <button type="button" class="btn btn-primary btn-sm" id="srv-copy-invite-once">📋 کپی لینک دعوت</button>
          </div>
        </div>
      `
      : '';

    const unlinkedHtml = unlinkedLocal.length
      ? `
        <div class="panel pad-sm stack gap-xs">
          <strong class="small">👥 اعضای قبلی تیم بدون حساب سرور (${faNumber(unlinkedLocal.length)} نفر)</strong>
          <p class="small muted">برای اینکه این همکاران بدون ساخت عضو تکراری بتوانند وارد سرور شوند، روی «اتصال و ساخت حساب سرور» بزنید:</p>
          <div class="stack gap-xs">
            ${unlinkedLocal
              .map((lu) => {
                const mapped = mapPresetToServerRole(lu.roleKey);
                return `
                  <div class="carrier-row-item">
                    <div>
                      <strong>${esc(lu.name)}</strong>
                      <span class="small muted">· ${esc(lu.job || lu.roleKey || '')} ← در سرور: ${esc(SERVER_ROLE_LABELS[mapped])}</span>
                      ${lu.email ? `<div class="small muted ltr">${esc(lu.email)}</div>` : ''}
                    </div>
                    <button type="button" class="btn btn-sm btn-gold" data-srv-attach="${esc(lu.id)}">🔗 اتصال و ساخت حساب سرور</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      : '';

    const presetLabels = {
      operator: '🧑‍💼 فروش و پشتیبانی',
      packer: '📦 بسته‌بندی و ارسال',
      accountant: '🧾 حسابدار',
      viewer: '👁️ فقط مشاهده',
    };
    const usersCardsHtml = activeUsersList.length
      ? activeUsersList
          .map((u) => {
            const st = USER_STATUS_META[u.status] || { label: u.status, cls: 'pill-muted' };
            const inv = inviteByUser.get(u.id);
            const uSessions = sessionsByUser.get(u.id) || [];
            const isConfirmDel = confirmDeleteUserId === u.id;
            const roleKey = u.perms?.roleKey || u.roleKey || '';
            const roleLabel =
              presetLabels[roleKey] || SERVER_ROLE_LABELS[u.role] || u.role;
            return `
              <article class="member-card member-row-simple" data-srv-user="${esc(u.id)}">
                <div class="member-row-main">
                  <strong class="member-row-name">${esc(u.name || u.email)}</strong>
                  <div class="member-row-meta">
                    <span class="pill pill-muted">${esc(roleLabel)}</span>
                    <span class="pill ${st.cls}">${esc(st.label)}</span>
                  </div>
                </div>
                <div class="member-row-actions">
                  <button type="button" class="btn btn-sm btn-gold member-row-edit-btn" data-srv-edit-access="${esc(u.id)}">ویرایش</button>
                  <details class="srv-more-details">
                    <summary class="ua-more-btn" aria-label="گزینه‌های بیشتر ${esc(u.name || u.email)}">⋮</summary>
                    <div class="srv-more-body stack gap-xs">
                      <div class="member-email ltr small muted">${esc(u.email)}</div>
                      ${
                        inv
                          ? `<div class="small muted">دعوت‌نامه در انتظار پذیرش (اعتبار تا ${esc(new Date(inv.expiresAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))})</div>`
                          : ''
                      }
                      <div class="toolbar gap-xs">
                        ${
                          u.status === 'invited' || inv
                            ? `<button type="button" class="btn btn-sm" data-srv-act="invite" data-id="${esc(u.id)}">📨 ارسال مجدد دعوت</button>`
                            : ''
                        }
                        ${
                          inv
                            ? `<button type="button" class="btn btn-sm btn-warn" data-srv-revoke-inv="${esc(inv.id)}">✖ لغو دعوت</button>`
                            : ''
                        }
                        ${
                          u.status === 'active' || u.status === 'disabled'
                            ? `<button type="button" class="btn btn-sm" data-srv-act="reset-link" data-id="${esc(u.id)}">🔑 بازنشانی رمز با لینک</button>`
                            : ''
                        }
                        ${
                          u.status === 'active'
                            ? `<button type="button" class="btn btn-sm" data-srv-act="disable" data-id="${esc(u.id)}">⏸ غیرفعال</button>
                               <button type="button" class="btn btn-sm btn-warn" data-srv-act="block" data-id="${esc(u.id)}">⛔ مسدود</button>`
                            : u.status === 'disabled' || u.status === 'blocked'
                              ? `<button type="button" class="btn btn-sm btn-primary" data-srv-act="enable" data-id="${esc(u.id)}">▶ فعال‌سازی</button>`
                              : ''
                        }
                        ${
                          isConfirmDel
                            ? `<button type="button" class="btn btn-sm btn-danger" data-srv-act="delete" data-id="${esc(u.id)}">تأیید حذف؟</button>
                               <button type="button" class="btn btn-sm" data-srv-cancel-del="${esc(u.id)}">انصراف</button>`
                            : `<button type="button" class="btn btn-sm btn-danger" data-srv-ask-del="${esc(u.id)}">🗑 حذف</button>`
                        }
                      </div>
                      ${
                        uSessions.length
                          ? `<div class="panel pad-sm stack gap-xs">
                              <div class="order-card-top">
                                <span class="small"><strong>نشست‌های فعال: ${faNumber(uSessions.length)}</strong></span>
                                <button type="button" class="btn btn-sm btn-warn" data-srv-act="revoke-sessions" data-id="${esc(u.id)}">لغو همه</button>
                              </div>
                              ${uSessions
                                .slice(0, 5)
                                .map(
                                  (ses) => `
                                <div class="audit-meta-row small muted">
                                  <span>${esc(new Date(ses.lastSeenAt || ses.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                                  ${ses.ip ? `<span class="ltr">(${esc(ses.ip)})</span>` : ''}
                                  <button type="button" class="btn btn-sm" data-srv-revoke-ses="${esc(ses.id)}">لغو</button>
                                </div>`
                                )
                                .join('')}
                            </div>`
                          : `<div class="small muted">نشست فعالی روی سرور ندارد.</div>`
                      }
                    </div>
                  </details>
                </div>
              </article>
            `;
          })
          .join('')
      : '<p class="small muted">هنوز حساب مستقلی برای همکاران روی سرور ساخته نشده است.</p>';

    container.innerHTML = `
      <hr class="divider" />
      <div class="stack gap-sm">
        <div class="order-card-top">
          <strong>🔐 حساب‌های ورود به سرور (${faNumber(activeUsersList.length)} حساب)</strong>
          <button type="button" class="btn btn-sm" id="srv-refresh-users">↻ به‌روزرسانی</button>
        </div>
        <p class="small muted">
          هر همکار با ایمیل و رمز شخصی خودش وارد می‌شود. لینک دعوت یک‌بارمصرف است و برای امنیت بیشتر پس از بسته شدن دوباره نمایش داده نمی‌شود.
        </p>

        ${loadError ? `<div class="section-alert-bar is-danger"><strong>خطا:</strong> <span>${esc(loadError)}</span></div>` : ''}
        ${inviteBannerHtml}
        ${unlinkedHtml}

        <div class="stack gap-xs">${usersCardsHtml}</div>

        ${
          deletedUsersList.length
            ? `<details class="panel pad-sm">
                <summary class="small muted">حساب‌های حذف‌شدۀ سابق (${faNumber(deletedUsersList.length)} مورد — ایمیل برای حفظ سابقه رزرو می‌ماند)</summary>
                <div class="stack gap-xs mt-2">
                  ${deletedUsersList
                    .map((du) => `<div class="small muted">${esc(du.name)} — <span class="ltr">${esc(du.email)}</span></div>`)
                    .join('')}
                </div>
              </details>`
            : ''
        }

        <form id="srv-create-user-form" class="panel pad-sm stack gap-xs">
          <strong>${attachTarget ? `🔗 ساخت حساب سرور و اتصال به «${esc(attachTarget.name)}»` : '＋ ساخت حساب سرور جدید و لینک دعوت'}</strong>
          ${
            attachTarget
              ? `<div class="toolbar justify-between">
                  <span class="small muted">این حساب به پروفایل تیمی قبلی متصل می‌شود (بدون عضو تکراری).</span>
                  <button type="button" class="btn btn-sm" id="srv-cancel-attach">لغو اتصال</button>
                </div>`
              : ''
          }
          <div class="form-grid-2">
            <div class="field">
              <label for="srv-u-name">نام در تلفنچی (اپراتور) *</label>
              <input class="input" id="srv-u-name" required value="${esc(attachTarget?.name || '')}" placeholder="مثلاً منصوری" />
              <p class="ua-field-helper">برای اینکه این همکار تماس‌های خودش را در تلفنچی ببیند، نام او باید با نام اپراتور در تلفنچی یکی باشد (مثلاً «منصوری»).</p>
            </div>
            <div class="field">
              <label for="srv-u-title">عنوان شغلی (اختیاری)</label>
              <input class="input" id="srv-u-title" value="${esc(attachTarget?.job || '')}" placeholder="مثلاً مسئول بسته‌بندی" />
              <p class="ua-field-helper">فقط برای نمایش؛ دسترسی‌ها را تیک‌ها تعیین می‌کنند.</p>
            </div>
          </div>
          <div class="field">
            <label for="srv-u-email">ایمیل کاری (برای ورود) *</label>
            <input class="input ltr" id="srv-u-email" type="email" required value="${esc(attachTarget?.email || '')}" placeholder="colleague@example.com" />
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="srv-u-preset">الگوی آشنای قبلی (راهنما)</label>
              <select class="select" id="srv-u-preset">
                ${LEGACY_TO_SERVER_ROLE_MAP.map(
                  (m) =>
                    `<option value="${esc(m.id)}" ${
                      attachTarget?.roleKey === m.id ? 'selected' : ''
                    }>${esc(m.label)} ← ${esc(SERVER_ROLE_LABELS[m.serverRole])}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field">
              <label for="srv-u-role">نقش واقعی در سرور *</label>
              <select class="select" id="srv-u-role">
                ${Object.entries(SERVER_ROLE_LABELS)
                  .map(([rKey, rLbl]) => {
                    const targetRole = attachTarget ? mapPresetToServerRole(attachTarget.roleKey) : 'staff';
                    return `<option value="${esc(rKey)}" ${targetRole === rKey ? 'selected' : ''}>${esc(rLbl)}</option>`;
                  })
                  .join('')}
              </select>
            </div>
          </div>
          <p class="small muted" id="srv-role-hint">
            جدول ۸ نقش به ۳ نقش: «حسابدار» ↦ حسابدار | «اپراتور/فروشنده/بسته‌بندی/CRM/سرپرست» ↦ کارمند | «فقط مشاهده/هیچ دسترسی» ↦ بیننده. (حساب مدیر دوم در سرور ساخته نمی‌شود.)
          </p>
          <button type="submit" class="btn btn-primary btn-lg-eq">ساخت حساب و دریافت لینک دعوت</button>
        </form>
      </div>
    `;

    // Bind events
    container.querySelector('#srv-refresh-users')?.addEventListener('click', async () => {
      await loadData();
      render();
    });

    container.querySelector('#srv-close-invite-once')?.addEventListener('click', () => {
      oneTimeInvite = null;
      render();
    });

    container.querySelector('#srv-copy-invite-once')?.addEventListener('click', async () => {
      const val = container.querySelector('#srv-invite-url-box')?.value || '';
      const ok = await copyTextSafe(val);
      showToast(ok ? 'لینک دعوت کپی شد ✔' : 'لینک را به‌صورت دستی از کادر بالا کپی کنید.', ok ? 'ok' : 'warn');
    });

    container.querySelector('#srv-cancel-attach')?.addEventListener('click', () => {
      attachTargetLocalUserId = '';
      render();
    });

    container.querySelectorAll('[data-srv-attach]').forEach((btn) => {
      btn.addEventListener('click', () => {
        attachTargetLocalUserId = btn.dataset.srvAttach || '';
        render();
        container.querySelector('#srv-u-email')?.focus();
      });
    });

    const presetSel = container.querySelector('#srv-u-preset');
    const roleSel = container.querySelector('#srv-u-role');
    presetSel?.addEventListener('change', () => {
      if (roleSel) roleSel.value = mapPresetToServerRole(presetSel.value);
    });

    container.querySelector('#srv-create-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = cleanText(String(container.querySelector('#srv-u-name')?.value || '').replace(/\s+/g, ' '), 60);
      const title = cleanText(container.querySelector('#srv-u-title')?.value || '', 60);
      const email = cleanText(container.querySelector('#srv-u-email')?.value || '', 254).toLowerCase();
      const role = String(container.querySelector('#srv-u-role')?.value || 'staff');

      if (!name || !email) {
        showToast('نام و ایمیل همکار الزامی است.', 'bad');
        return;
      }
      if (!/[\p{L}]/u.test(name)) {
        showToast('نام همکار باید شامل حروف باشد و فقط عدد یا علامت نباشد.', 'bad');
        container.querySelector('#srv-u-name')?.focus();
        return;
      }
      if (hasDuplicateServerEmail(email, serverUsers)) {
        showToast('برای این ایمیل قبلاً حساب سرور ثبت شده است.', 'bad');
        return;
      }

      try {
        const created = await adminFetch(ctx.store, '/admin/users', {
          method: 'POST',
          body: JSON.stringify({ name, title, email, role }),
        });

        // همگام‌سازی عضو متناظر محلی بدون ایجاد ردیف تکراری
        const curLocal = Array.isArray(ctx.store.getState().users) ? ctx.store.getState().users : [];
        const matchedIdx = attachTargetLocalUserId
          ? curLocal.findIndex((x) => x.id === attachTargetLocalUserId)
          : curLocal.findIndex((x) => String(x?.email || '').trim().toLowerCase() === email);

        ctx.store.update((s) => {
          if (!Array.isArray(s.users)) s.users = [];
          if (matchedIdx >= 0 && s.users[matchedIdx]) {
            s.users[matchedIdx].email = created.user?.email || email;
            s.users[matchedIdx].name = name;
            if (title) s.users[matchedIdx].job = title;
            s.users[matchedIdx].serverUserId = created.user?.id;
          }
        }, `اتصال حساب سرور: ${name}`);

        attachTargetLocalUserId = '';
        oneTimeInvite = created.invite ? { ...created.invite, email: created.user?.email || email } : null;
        await loadData();
        render();
        showToast('حساب سرور ساخته شد و لینک دعوت آماده کپی است ✔', 'ok');
      } catch (err) {
        showToast(err?.message || 'ساخت حساب سرور انجام نشد.', 'bad');
      }
    });

    const runServerUserAction = async (id, act) => {
      try {
        const res = await adminFetch(ctx.store, `/admin/users/${encodeURIComponent(id)}/${act}`, {
          method: 'POST',
          body: '{}',
        });
        confirmDeleteUserId = '';
        if (res.invite) {
          const targetUser = serverUsers.find((x) => x.id === id);
          oneTimeInvite = { ...res.invite, email: targetUser?.email || '' };
          showToast('لینک جدید صادر شد — فقط همین یک‌بار نمایش داده می‌شود ✔', 'ok');
        } else {
          showToast('عملیات با موفقیت انجام شد ✔', 'ok');
        }
        await loadData();
        render();
        return { ok: true, res };
      } catch (err) {
        showToast(err?.message || 'اجرای عملیات انجام نشد.', 'bad');
        return { ok: false, error: err };
      }
    };

    container.querySelectorAll('[data-srv-edit-access]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.srvEditAccess;
        const srvUser = serverUsers.find((u) => u.id === id);
        if (!srvUser) return;
        const editorOpts = {
          onSaved: async () => {
            await loadData();
            render();
          },
          onServerAction: runServerUserAction,
        };
        if (typeof openAccessEditor === 'function') {
          openAccessEditor(srvUser, editorOpts);
          return;
        }
        import('./tools.js')
          .then((m) =>
            m.openMemberAccessEditor(ctx, srvUser, {
              serverUser: srvUser,
              ...editorOpts,
            })
          )
          .catch(() => showToast('باز کردن صفحه‌ی دسترسی انجام نشد.', 'bad'));
      });
    });

    container.querySelectorAll('[data-srv-ask-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteUserId = btn.dataset.srvAskDel || '';
        render();
      });
    });
    container.querySelectorAll('[data-srv-cancel-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteUserId = '';
        render();
      });
    });

    container.querySelectorAll('[data-srv-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runServerUserAction(btn.dataset.id, btn.dataset.srvAct);
      });
    });

    container.querySelectorAll('[data-srv-revoke-inv]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const invId = btn.dataset.srvRevokeInv;
        try {
          await adminFetch(ctx.store, `/admin/invites/${encodeURIComponent(invId)}/revoke`, {
            method: 'POST',
            body: '{}',
          });
          showToast('دعوت‌نامه لغو شد.', 'ok');
          await loadData();
          render();
        } catch (err) {
          showToast(err?.message || 'لغو دعوت‌نامه انجام نشد.', 'bad');
        }
      });
    });

    container.querySelectorAll('[data-srv-revoke-ses]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sesId = btn.dataset.srvRevokeSes;
        try {
          await adminFetch(ctx.store, `/admin/sessions/${encodeURIComponent(sesId)}/revoke`, {
            method: 'POST',
            body: '{}',
          });
          showToast('نشست کاربر لغو شد.', 'ok');
          await loadData();
          render();
        } catch (err) {
          showToast(err?.message || 'لغو نشست انجام نشد.', 'bad');
        }
      });
    });
  };

  render();
}

/**
 * رندر گزارش فعالیت‌های امنیتی سرور (Audit Log) داخل کارت «گزارش فعالیت‌ها»
 */
export async function mountServerAuditSection({ container, ctx }) {
  if (!container) return;
  const sessUser = sessionStore.getUser();
  if (!sessionStore.isAuthenticated() || !sessUser || sessUser.role !== 'admin' || sessUser.sid) {
    container.innerHTML = '';
    return;
  }

  let page = 1;
  let eventFilter = '';
  let data = { items: [], total: 0, page: 1, pages: 1 };
  let loadError = '';

  const load = async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (eventFilter) params.set('event', eventFilter);
      data = await adminFetch(ctx.store, `/admin/audit?${params.toString()}`);
      loadError = '';
    } catch (err) {
      loadError = err?.message || 'خطا در دریافت گزارش فعالیت‌های سرور';
    }
  };

  await load();

  const render = () => {
    const items = Array.isArray(data.items) ? data.items : [];
    const total = Number(data.total || 0);
    const pages = Math.max(1, Number(data.pages || 1));

    container.innerHTML = `
      <hr class="divider" />
      <div class="stack gap-xs">
        <div class="order-card-top">
          <strong>🛡️ گزارش امنیتی سرور (${faNumber(total)} رویداد)</strong>
          <div class="toolbar gap-xs">
            <select class="select" id="srv-audit-filter" aria-label="فیلتر نوع رویداد">
              <option value="">همه رویدادها</option>
              ${Object.entries(AUDIT_EVENT_LABELS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${eventFilter === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
            <button type="button" class="btn btn-sm" id="srv-audit-refresh">↻</button>
          </div>
        </div>
        ${loadError ? `<div class="section-alert-bar is-danger"><span>${esc(loadError)}</span></div>` : ''}
        <div class="table-wrap scroll-y-md">
          <table class="data-table">
            <thead>
              <tr>
                <th>زمان</th>
                <th>رویداد</th>
                <th>کاربر</th>
                <th>هدف / توضیح</th>
              </tr>
            </thead>
            <tbody>
              ${
                items.length
                  ? items
                      .map((it) => {
                        const dt = it.ts ? new Date(it.ts).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
                        const evLbl = AUDIT_EVENT_LABELS[it.event] || it.event || 'رویداد';
                        const tgt = [it.target, it.status, it.ip].filter(Boolean).join(' · ');
                        return `
                          <tr>
                            <td class="small muted">${esc(dt)}</td>
                            <td class="small"><strong>${esc(evLbl)}</strong></td>
                            <td class="small ltr">${esc(it.actor || '—')}</td>
                            <td class="small muted">${esc(tgt || '—')}</td>
                          </tr>
                        `;
                      })
                      .join('')
                  : '<tr><td colspan="4" class="small muted">رویدادی با این فیلتر ثبت نشده است.</td></tr>'
              }
            </tbody>
          </table>
        </div>
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm" id="srv-audit-prev" ${page <= 1 ? 'disabled' : ''}>قبلی ›</button>
          <span class="small muted">صفحه ${faNumber(page)} از ${faNumber(pages)}</span>
          <button type="button" class="btn btn-sm" id="srv-audit-next" ${page >= pages ? 'disabled' : ''}>‹ بعدی</button>
        </div>
      </div>
    `;

    container.querySelector('#srv-audit-filter')?.addEventListener('change', async (e) => {
      eventFilter = e.target.value || '';
      page = 1;
      await load();
      render();
    });
    container.querySelector('#srv-audit-refresh')?.addEventListener('click', async () => {
      await load();
      render();
    });
    container.querySelector('#srv-audit-prev')?.addEventListener('click', async () => {
      if (page <= 1) return;
      page -= 1;
      await load();
      render();
    });
    container.querySelector('#srv-audit-next')?.addEventListener('click', async () => {
      if (page >= pages) return;
      page += 1;
      await load();
      render();
    });
  };

  render();
}
