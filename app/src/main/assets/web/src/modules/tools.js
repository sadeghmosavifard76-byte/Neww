/**
 * ماژول «ابزارها، اتصال سرور، نقش‌ها و دسترسی‌ها، پشتیبان‌گیری و تنظیمات»
 *
 * چیدمان تمیز و جمع‌شونده (مناسب موبایل ۳۹۰ پیکسل و دسکتاپ):
 * - هر بخش درون یک کارت جمع‌شونده (در حالت عادی بسته) با عنوان ساده فارسی و نشانه وضعیت
 * - متن‌های ساده فارسی بدون اصطلاحات فنی
 * - دکمه‌های بزرگ و هم‌اندازه (دو ستون در موبایل)
 * - نمایش مجوزها به‌صورت یک ردیف برای هر نقش + کلید تیک‌دار ساده
 * - حفظ کامل شناسه‌ها (id)، data-attributeها و منطق ورود، همگام‌سازی و دسترسی‌ها
 */

import { esc, cleanText, uid, ROLE_PRESETS, PERMG, can, sessionStore } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import {
  ordersMetaRepo,
  previewLegacyBackupMigration,
  commitLegacyBackupMigration,
} from '../core/ordersEngine.js';
import { exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';

let pendingMigrationPreview = null;
let pendingMigrationFileName = '';
const openToolCards = new Set();

function isSameOperatorUser(u, state) {
  const activeOp = cleanText(state.settings.operatorName || '', 60).toLowerCase();
  const sessEmail = cleanText(sessionStore.getUser()?.email || '', 120).toLowerCase();
  const uName = cleanText(u?.name || '', 60).toLowerCase();
  const uEmail = cleanText(u?.email || '', 120).toLowerCase();
  return Boolean((activeOp && uName && activeOp === uName) || (sessEmail && uEmail && sessEmail === uEmail));
}

function getEffectiveRolePerms(roleKey, state) {
  const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.operator;
  const membersOfRole = (state.users || []).filter((u) => u.roleKey === roleKey && Array.isArray(u.permissions));
  if (roleKey === 'admin') return new Set(['*']);
  if (membersOfRole.length) {
    return new Set(membersOfRole[0].permissions);
  }
  return new Set(preset.permissions || []);
}

function openUserPermsModal(ctx, user) {
  const state = ctx.store.getState();
  if (isSameOperatorUser(user, state)) {
    showToast('برای حفظ امنیت، امکان تغییر نقش یا مجوزهای حساب خودتان وجود ندارد.', 'bad');
    return;
  }

  const preset = ROLE_PRESETS[user.roleKey] || ROLE_PRESETS.operator;
  const currentSections = new Set(Array.isArray(user.sections) ? user.sections : preset.sections || ['o', 'v2', 'w1']);
  const currentPerms = new Set(Array.isArray(user.permissions) ? user.permissions : preset.permissions || []);

  const sectionDefs = [
    ['o', 'بخش سفارش‌ها'],
    ['p', 'کد رهگیری و رسید پستی'],
    ['w', 'بسته‌بندی و ارسال'],
    ['priv', 'اطلاعات خصوصی، مشتریان و حسابداری'],
    ['v2', 'تنظیم تک‌تک مجوزها'],
    ['w1', 'اجازه ثبت و ویرایش'],
  ];

  openDialog({
    title: `🔐 دسترسی‌های ${user.name}`,
    html: `
      <form id="usr-perm-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="up-role">نقش همکار</label>
            <select class="select" id="up-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}" ${user.roleKey === k ? 'selected' : ''}>${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="up-email">ایمیل همکار (اختیاری)</label>
            <input class="input ltr" id="up-email" value="${esc(user.email || '')}" placeholder="staff@domain.ir" />
          </div>
        </div>

        <div class="card">
          <strong class="small">بخش‌های اصلی</strong>
          <div class="tool-toggle-grid mt-2">
            ${sectionDefs
              .map(
                ([code, label]) => `
              <label class="tool-toggle">
                <span>${esc(label)}</span>
                <input type="checkbox" data-sec-chk="${esc(code)}" ${currentSections.has(code) ? 'checked' : ''} />
              </label>`
              )
              .join('')}
          </div>
        </div>

        <div class="card scroll-y-md">
          <strong class="small">دسترسی‌های جزئی</strong>
          <div class="stack mt-2">
            ${PERMG.map(
              (grp) => `
              <div>
                <div class="tool-perm-group-title">${esc(grp.group)}</div>
                <div class="tool-toggle-grid">
                  ${grp.items
                    .map(
                      (item) => `
                    <label class="tool-toggle">
                      <span>${esc(item.label)}</span>
                      <input type="checkbox" data-perm-chk="${esc(item.key)}" ${currentPerms.has('*') || currentPerms.has(item.key) ? 'checked' : ''} />
                    </label>`
                    )
                    .join('')}
                </div>
              </div>`
            ).join('<hr class="divider" />')}
          </div>
        </div>

        <div class="tool-btn-grid-2">
          <button type="button" class="btn btn-lg-eq" id="up-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#up-cancel')?.addEventListener('click', close);
      body.querySelector('#up-role')?.addEventListener('change', (e) => {
        const nextPreset = ROLE_PRESETS[e.target.value];
        if (!nextPreset) return;
        const secSet = new Set(nextPreset.sections || []);
        const permSet = new Set(nextPreset.permissions || []);
        body.querySelectorAll('[data-sec-chk]').forEach((cb) => {
          cb.checked = secSet.has(cb.dataset.secChk);
        });
        body.querySelectorAll('[data-perm-chk]').forEach((cb) => {
          cb.checked = permSet.has('*') || permSet.has(cb.dataset.permChk);
        });
      });

      body.querySelector('#usr-perm-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const roleKey = body.querySelector('#up-role').value;
        const email = cleanText(body.querySelector('#up-email').value, 120).toLowerCase();
        const sections = Array.from(body.querySelectorAll('[data-sec-chk]:checked')).map((cb) => cb.dataset.secChk);
        const permissions = Array.from(body.querySelectorAll('[data-perm-chk]:checked')).map((cb) => cb.dataset.permChk);
        const canViewPrivate = sections.includes('priv') || roleKey === 'admin' || roleKey === 'accountant';

        ctx.store.update((s) => {
          const target = (s.users || []).find((x) => x.id === user.id);
          if (!target) return;
          target.roleKey = roleKey;
          target.email = email;
          target.sections = sections;
          target.permissions = permissions;
          target.canViewPrivate = canViewPrivate;
        }, `به‌روزرسانی نقش و دسترسی‌های همکار: ${user.name}`);
        getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});

        close();
        showToast('دسترسی‌های همکار ذخیره شد.', 'ok');
      });
    },
  });
}

export async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const isAdmin = role.role === 'admin' || can(role, 'admin.roles');
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const sessUser = sessionStore.getUser();
  const userEmail = sessUser?.email || '';
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const alerts = state.settings.alerts || { enabled: true, sound: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  const preMigrationSnap = snapshots.find((s) => s.key === 'snap_pre-legacy-migration');

  const isLocalMode = state.settings.backendMode === 'local';
  const connStatusTone = isLocalMode || isAuthed ? 'ok' : 'warn';
  const connStatusLabel = isLocalMode
    ? 'آفلاین روی دستگاه'
    : isAuthed
      ? 'متصل'
      : 'نیاز به ورود';

  const activeRoleLabel = ROLE_PRESETS[state.settings.activeRoleKey]?.label || role.label || 'مدیر';
  const totalArchived = archivedOrders.length + archivedCustomers.length;

  const isOpen = (key) => openToolCards.has(key);

  root.innerHTML = `
    <div class="tools-stack">
      <!-- ۱. اتصال و همگام‌سازی -->
      <details class="tool-acc" data-tool-card="sync" ${isOpen('sync') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">☁️</span>
            <span>اتصال و همگام‌سازی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${esc(connStatusTone)}">
              <span class="tool-dot" aria-hidden="true"></span>
              ${esc(connStatusLabel)}
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">تغییرات دو دستگاه با هم ادغام می‌شود و اطلاعات پاک‌شده دوباره برنمی‌گردد.</p>

          <form id="backend-form" class="stack">
            <div class="field">
              <label for="bk-mode">روش ذخیره اطلاعات</label>
              <select class="select" id="bk-mode">
                <option value="local" ${isLocalMode ? 'selected' : ''}>ذخیره روی همین دستگاه (آفلاین)</option>
                <option value="rest" ${!isLocalMode ? 'selected' : ''}>اتصال به سرور فروشگاه (همگام‌سازی چند دستگاه)</option>
              </select>
            </div>

            <div class="field" id="grp-rest-url" ${isLocalMode ? 'hidden' : ''}>
              <label for="bk-rest-url">آدرس سرور فروشگاه</label>
              <div class="toolbar">
                <input class="input ltr flex-1" id="bk-rest-url" placeholder="/api/v1 یا آدرس سایت شما" value="${esc(state.settings.domesticBaseUrl || '/api/v1')}" />
                <button type="button" class="btn btn-sm" id="bk-fill-self">همین سرور</button>
              </div>
            </div>

            <div class="tool-btn-grid-2">
              <button type="button" class="btn btn-lg-eq" id="bk-test-btn">تست اتصال</button>
              <button type="button" class="btn btn-lg-eq" id="bk-push-btn">ارسال به سرور</button>
              <button type="button" class="btn btn-lg-eq" id="bk-pull-btn">دریافت از سرور</button>
              <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره</button>
            </div>
          </form>

          ${
            !isLocalMode
              ? `<hr class="divider" />
                 <form id="auth-form" class="stack">
                   <strong class="small">ورود به حساب سرور</strong>
                   ${
                     isAuthed
                       ? `<div class="toolbar justify-between">
                            <span class="tool-status ok"><span class="tool-dot"></span>${esc(userEmail)}</span>
                            <div class="toolbar">
                              ${sessUser?.role === 'admin' ? '<button type="button" class="btn btn-sm" id="bk-server-backup">پشتیبان سرور</button>' : ''}
                              <button type="button" class="btn btn-sm btn-danger" id="auth-logout-btn">خروج</button>
                            </div>
                          </div>`
                       : `<div class="form-grid-2">
                            <input class="input ltr" id="auth-email" type="email" required placeholder="ایمیل" />
                            <input class="input ltr" id="auth-pass" type="password" required placeholder="رمز عبور" />
                          </div>
                          <button type="submit" class="btn btn-gold btn-lg-eq">ورود به سرور</button>`
                   }
                 </form>`
              : ''
          }
        </div>
      </details>

      <!-- ۲. نقش‌ها و نام همکار -->
      <details class="tool-acc" data-tool-card="role" ${isOpen('role') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">👤</span>
            <span>نقش‌ها و نام همکار</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${esc(state.settings.operatorName || 'همکار')} · ${esc(activeRoleLabel)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="field">
            <label for="op-name-in">نام شما (در ثبت سفارش و تماس نشان داده می‌شود)</label>
            <input class="input" id="op-name-in" value="${esc(state.settings.operatorName || '')}" />
          </div>
          <div class="field">
            <label for="role-select">نقش فعال شما</label>
            <select class="select" id="role-select" ${isAuthed ? 'disabled' : ''}>
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}" ${state.settings.activeRoleKey === k ? 'selected' : ''}>${esc(p.label)}</option>`)
                .join('')}
            </select>
            ${isAuthed ? '<span class="small muted">در حالت متصل به سرور، نقش هر نفر توسط مدیر تعیین می‌شود.</span>' : ''}
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="save-identity-btn">ذخیره</button>
        </div>
      </details>

      <!-- ۳. مجوزها و دسترسی‌ها (یک ردیف برای هر نقش + کلید تیک‌دار ساده + اعضا) -->
      <details class="tool-acc" data-tool-card="perms" ${isOpen('perms') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔐</span>
            <span>مجوزها و دسترسی‌ها</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(Object.keys(ROLE_PRESETS).length)} نقش · ${faNumber((state.users || []).length)} همکار</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">روی هر نقش بزنید تا دسترسی‌های آن با کلید تیک‌دار ساده باز شود.</p>

          <!-- یک ردیف جمع‌شونده برای هر نقش -->
          <div class="stack">
            ${Object.entries(ROLE_PRESETS)
              .map(([roleKey, preset]) => {
                const effPerms = getEffectiveRolePerms(roleKey, state);
                const isFull = roleKey === 'admin' || effPerms.has('*');
                const hasPriv = (preset.sections || []).includes('priv');
                const membersCount = (state.users || []).filter((u) => u.roleKey === roleKey).length;
                return `
              <details class="role-acc" data-role-acc="${esc(roleKey)}">
                <summary class="role-acc-head">
                  <span>${esc(preset.label)}</span>
                  <span class="toolbar">
                    <span class="pill ${hasPriv ? 'pill-gold' : 'pill-muted'}">${hasPriv ? '🔓 خصوصی باز' : '🌐 عمومی'}</span>
                    <span class="small muted">${faNumber(membersCount)} نفر</span>
                  </span>
                </summary>
                <div class="role-acc-body">
                  ${
                    isFull
                      ? '<p class="small muted">مدیر کل به همه بخش‌های فروشگاه دسترسی کامل دارد.</p>'
                      : PERMG.map(
                          (grp) => `
                        <div>
                          <div class="tool-perm-group-title">${esc(grp.group)}</div>
                          <div class="tool-toggle-grid">
                            ${grp.items
                              .map((item) => {
                                const checked = effPerms.has('*') || effPerms.has(item.key);
                                return `
                                <label class="tool-toggle">
                                  <span>${esc(item.label)}</span>
                                  <input
                                    type="checkbox"
                                    data-role-perm-toggle="${esc(roleKey)}"
                                    data-perm-key="${esc(item.key)}"
                                    ${checked ? 'checked' : ''}
                                    ${!isAdmin ? 'disabled' : ''}
                                  />
                                </label>`;
                              })
                              .join('')}
                          </div>
                        </div>`
                        ).join('<hr class="divider" />')
                  }
                </div>
              </details>`;
              })
              .join('')}
          </div>

          <hr class="divider" />

          <!-- فهرست همکاران -->
          <div class="toolbar justify-between">
            <strong class="small">👥 اعضای تیم (${faNumber((state.users || []).length)})</strong>
            ${isAdmin ? '<button type="button" class="btn btn-primary btn-sm" id="usr-add-btn">＋ افزودن همکار</button>' : '<span class="pill">فقط مدیر</span>'}
          </div>
          <div class="stack">
            ${(state.users || [])
              .map((u) => {
                const isSelf = isSameOperatorUser(u, state);
                return `
              <div class="tool-member-row">
                <div>
                  <strong>${esc(u.name)}</strong>
                  ${isSelf ? '<span class="pill pill-info">شما</span>' : ''}
                  <span class="pill ${u.active === false ? 'pill-bad' : 'pill-ok'}">${u.active === false ? 'غیرفعال' : 'فعال'}</span>
                  <div class="small muted mt-1">${esc(ROLE_PRESETS[u.roleKey]?.label || u.roleKey)} · ${u.canViewPrivate ? '🔓 خصوصی باز' : '🌐 فقط عمومی'}</div>
                </div>
                ${
                  isAdmin
                    ? `<div class="toolbar">
                        <button type="button" class="btn btn-sm" data-usr-perms="${esc(u.id)}" ${isSelf ? 'disabled title="تغییر دسترسی خودتان مجاز نیست"' : ''}>🔐 دسترسی</button>
                        <button type="button" class="btn btn-sm" data-usr-priv="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>${u.canViewPrivate ? '🔒 بستن خصوصی' : '🔓 خصوصی'}</button>
                        <button type="button" class="btn btn-sm" data-usr-active="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>${u.active === false ? 'فعال‌سازی' : 'غیرفعال'}</button>
                        <button type="button" class="btn btn-sm btn-danger" data-usr-del="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>حذف</button>
                      </div>`
                    : ''
                }
              </div>`;
              })
              .join('')}
          </div>
        </div>
      </details>

      <!-- ۴. پشتیبان‌گیری و بازیابی -->
      <details class="tool-acc" data-tool-card="backup" ${isOpen('backup') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">💾</span>
            <span>پشتیبان‌گیری و بازیابی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(snapshots.length)} نسخه ذخیره</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="bk-snap-now">ذخیره نسخه فوری</button>
            <button type="button" class="btn btn-lg-eq" id="bk-dl-json">دانلود فایل پشتیبان</button>
            <button type="button" class="btn btn-lg-eq" id="bk-up-json">بازیابی از فایل</button>
          </div>

          <p class="small muted">نسخه‌های خودکار روی همین دستگاه (${faNumber(snapshots.length)} مورد):</p>
          ${
            snapshots.length
              ? `<div class="stack">
                  ${snapshots
                    .slice(0, 5)
                    .map(
                      (sp) => `
                    <div class="tool-member-row">
                      <span class="small">${esc(sp.label || sp.key)} · ${esc(new Date(sp.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                      <button type="button" class="btn btn-sm" data-snap-restore="${esc(sp.key)}">↩ بازگردانی</button>
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="small muted">هنوز نسخه‌ای ذخیره نشده است.</p>'
          }
        </div>
      </details>

      <!-- ۵. انتقال اطلاعات از نسخه قدیمی -->
      <details class="tool-acc" data-tool-card="migration" ${isOpen('migration') || pendingMigrationPreview ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🚚</span>
            <span>انتقال اطلاعات از نسخه قدیمی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${pendingMigrationPreview ? 'ok' : ''}">${pendingMigrationPreview ? 'آماده انتقال' : 'پشتیبان قدیمی'}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">
            سفارش‌ها، رسیدها و یادداشت‌های فایل پشتیبان قدیمی را بدون تکراری و با حفظ شماره سفارش‌ها منتقل می‌کند. پیش از انتقال یک نسخه برگشت خودکار ذخیره می‌شود.
          </p>
          <input type="file" id="legacy-mig-file" accept=".json,application/json" hidden />
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-gold btn-lg-eq" id="legacy-mig-pick">انتخاب فایل پشتیبان</button>
            ${
              preMigrationSnap
                ? `<button type="button" class="btn btn-danger btn-lg-eq" id="legacy-mig-rollback">برگشت به قبل</button>`
                : ''
            }
          </div>
          ${
            pendingMigrationPreview
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <strong>فایل: ${esc(pendingMigrationFileName)}</strong>
                    <span class="pill pill-info">آماده انتقال</span>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">کل موارد فایل</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totalInFile)}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">سفارش جدید</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.newCount)}</strong></div>
                    <div class="kpi-card warn"><span class="kpi-label">تکراری (رد شده)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.duplicateCount)}</strong></div>
                    <div class="kpi-card info"><span class="kpi-label">کد حفظ‌شده</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.preservedCodesCount)}</strong></div>
                  </div>
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="legacy-mig-commit" ${pendingMigrationPreview.newCount === 0 ? 'disabled' : ''}>تأیید و انتقال</button>
                    <button type="button" class="btn btn-lg-eq" id="legacy-mig-cancel">انصراف</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </details>

      <!-- ۶. قالب‌های پیام آماده -->
      <details class="tool-acc" data-tool-card="templates" ${isOpen('templates') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📝</span>
            <span>قالب‌های پیام آماده</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.templates.length)} قالب</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="toolbar justify-end">
            <button type="button" class="btn btn-primary btn-sm" id="tpl-add-btn">＋ قالب جدید</button>
          </div>
          <div class="stack">
            ${state.templates
              .map(
                (t) => `
              <div class="order-card">
                <div class="order-card-top">
                  <strong>${esc(t.title)}</strong>
                  <div class="toolbar">
                    <button type="button" class="btn btn-sm" data-tpl-edit="${esc(t.id)}">ویرایش</button>
                    <button type="button" class="btn btn-sm btn-danger" data-tpl-del="${esc(t.id)}">حذف</button>
                  </div>
                </div>
                <p class="small muted">${esc(t.body)}</p>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </details>

      <!-- ۷. هشدارها و دکمه سریع -->
      <details class="tool-acc" data-tool-card="alerts" ${isOpen('alerts') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔔</span>
            <span>هشدارها و دکمه سریع</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${alerts.enabled ? 'ok' : ''}">
              <span class="tool-dot" aria-hidden="true"></span>
              ${alerts.enabled ? 'فعال' : 'خاموش'}
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="tool-toggle-grid">
            <label class="tool-toggle"><span>نوار هشدارهای فوری</span><input type="checkbox" id="al-enabled" ${alerts.enabled ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>صدای اعلان جدید</span><input type="checkbox" id="al-sound" ${alerts.sound ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار ارسال‌نشده‌ها</span><input type="checkbox" id="al-unshipped" ${alerts.showUnshipped ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار تماس بی‌پاسخ</span><input type="checkbox" id="al-missed" ${alerts.showMissed ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار تولد مشتریان</span><input type="checkbox" id="al-bday" ${alerts.showBirthdays ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>دکمه شناور سریع (＋)</span><input type="checkbox" id="dial-enabled" ${dial.enabled !== false ? 'checked' : ''} /></label>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="dial-side">محل دکمه شناور</label>
              <select class="select" id="dial-side">
                <option value="left" ${dial.side !== 'right' ? 'selected' : ''}>پایین سمت چپ</option>
                <option value="right" ${dial.side === 'right' ? 'selected' : ''}>پایین سمت راست</option>
              </select>
            </div>
            <div class="field">
              <label for="lapsed-days-in">فاصله روز «خریدار قدیمی»</label>
              <input type="number" class="input ltr" id="lapsed-days-in" min="7" max="730" value="${esc(state.settings.lapsedBuyerDays || 60)}" />
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="save-ux-btn">ذخیره</button>
        </div>
      </details>

      <!-- ۸. بایگانی -->
      <details class="tool-acc" data-tool-card="archive" ${isOpen('archive') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🗄️</span>
            <span>بایگانی و بازگردانی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(totalArchived)} مورد</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">سفارش‌های بایگانی‌شده (${faNumber(archivedOrders.length)})</div>
          ${
            archivedOrders.length
              ? archivedOrders
                  .map(
                    (o) => `
                <div class="tool-member-row">
                  <div>
                    <strong>#${faNumber(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)}</strong>
                    <div class="small muted">${esc(o.product)} · ${displayJalali(o.date)} · ${formatToman(o.amount)}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-rest-ord="${esc(o.id)}">↩ بازگردانی</button>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">سفارشی در بایگانی نیست.</p>'
          }

          <hr class="divider" />
          <div class="small fw-bold">مشتریان بایگانی‌شده (${faNumber(archivedCustomers.length)})</div>
          ${
            archivedCustomers.length
              ? archivedCustomers
                  .map(
                    (c) => `
                <div class="tool-member-row">
                  <div>
                    <strong>${esc(c.name)}</strong>
                    <div class="small muted mono">${esc(c.phone)} · ${esc(c.city || '—')}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-rest-cus="${esc(c.id)}">↩ بازگردانی</button>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">مشتری در بایگانی نیست.</p>'
          }
        </div>
      </details>

      <!-- ۹. فهرست‌های پایه -->
      <details class="tool-acc" data-tool-card="lists" ${isOpen('lists') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📋</span>
            <span>فهرست‌های پایه فروشگاه</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.lists.sellers.length)} فروشنده · ${faNumber(state.lists.colors.length)} رنگ</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="field">
            <label for="list-sellers">فروشندگان (با ویرگول جدا کنید)</label>
            <input class="input" id="list-sellers" value="${esc(state.lists.sellers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-suppliers">تأمین‌کنندگان (با ویرگول جدا کنید)</label>
            <input class="input" id="list-suppliers" value="${esc(state.lists.suppliers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-match-sups">تأمین‌کنندگان مجاز برای تطبیق رسید پستی</label>
            <input class="input" id="list-match-sups" value="${esc(eligibleSuppliers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-colors">رنگ‌های چرم (با ویرگول جدا کنید)</label>
            <input class="input" id="list-colors" value="${esc(state.lists.colors.join('، '))}" />
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="save-lists-btn">ذخیره</button>
        </div>
      </details>

      <!-- ۱۰. گزارش فعالیت‌ها -->
      <details class="tool-acc" data-tool-card="audit" ${isOpen('audit') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📜</span>
            <span>گزارش فعالیت‌ها</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.auditLog.length)} ثبت</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="table-wrap scroll-y-md">
            <table class="data-table">
              <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th></tr></thead>
              <tbody>
                ${state.auditLog
                  .slice(0, 30)
                  .map((entry) => {
                    const dt = new Date(entry.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
                    return `<tr>
                      <td class="small muted">${esc(dt)}</td>
                      <td class="small"><strong>${esc(entry.actor)}</strong></td>
                      <td class="small">${esc(entry.action)}</td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  `;

  // حفظ وضعیت باز/بسته کارت‌ها حین کار کاربر در همین نشست
  root.querySelectorAll('details[data-tool-card]').forEach((det) => {
    det.addEventListener('toggle', () => {
      if (det.open) openToolCards.add(det.dataset.toolCard);
      else openToolCards.delete(det.dataset.toolCard);
    });
  });

  // تغییر سریع کلید تیک‌دار مجوزها روی هر نقش
  root.querySelectorAll('[data-role-perm-toggle]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (!isAdmin) return;
      const rKey = chk.dataset.rolePermToggle;
      const pKey = chk.dataset.permKey;
      const preset = ROLE_PRESETS[rKey];
      if (!preset || rKey === 'admin') return;

      let affected = 0;
      ctx.store.update((s) => {
        for (const u of s.users || []) {
          if (u.roleKey !== rKey || isSameOperatorUser(u, s)) continue;
          const set = new Set(Array.isArray(u.permissions) ? u.permissions : preset.permissions || []);
          if (chk.checked) set.add(pKey);
          else set.delete(pKey);
          u.permissions = Array.from(set);
          affected += 1;
        }
      }, `تغییر دسترسی نقش ${preset.label}`);

      if (affected > 0) {
        getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
        showToast('تغییر دسترسی ذخیره شد.', 'ok');
      } else {
        showToast('همکاری با این نقش در فهرست نیست؛ پس از افزودن همکار اعمال می‌شود.', 'warn');
      }
    });
  });

  // Mode toggle visibility
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    root.querySelector('#grp-rest-url').hidden = val !== 'rest';
  });

  root.querySelector('#bk-fill-self')?.addEventListener('click', () => {
    const inp = root.querySelector('#bk-rest-url');
    if (inp) inp.value = '/api/v1';
  });

  // Save backend config
  root.querySelector('#backend-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    ctx.store.update((s) => {
      s.settings.backendMode = modeSel.value === 'rest' ? 'rest' : 'local';
      s.settings.domesticBaseUrl = cleanText(root.querySelector('#bk-rest-url').value, 200) || '/api/v1';
    }, `تغییر روش ذخیره اطلاعات به ${modeSel.value === 'rest' ? 'سرور فروشگاه' : 'محلی'}`);
    showToast('تنظیمات اتصال ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
  });

  // Backend test / pull / push / server backup
  root.querySelector('#bk-test-btn')?.addEventListener('click', async () => {
    const res = await getActiveAdapter().healthCheck();
    showToast(res.message, res.ok ? 'ok' : 'warn');
    ctx.actions.refreshConnectionBadge();
  });
  root.querySelector('#bk-pull-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().pull();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در دریافت: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-push-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().push();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در ارسال: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-server-backup')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.createServerBackup) {
        showToast('پشتیبان سرور فقط در حالت متصل به سرور در دسترس است.', 'warn');
        return;
      }
      const res = await adapter.createServerBackup();
      showToast(res.message || 'نسخه پشتیبان روی سرور ذخیره شد.', 'ok');
    } catch (err) {
      showToast(`خطا در پشتیبان سرور: ${err.message}`, 'bad');
    }
  });

  // Auth login / logout
  root.querySelector('#auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = root.querySelector('#auth-email')?.value.trim();
    const pass = root.querySelector('#auth-pass')?.value;
    if (!email || !pass) return;
    try {
      await getActiveAdapter().login(email, pass);
      showToast('ورود به سرور با موفقیت انجام شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(`ورود ناموفق: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#auth-logout-btn')?.addEventListener('click', () => {
    sessionStore.clear();
    showToast('از حساب سرور خارج شدید.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderToolsView(root, ctx);
  });

  // Identity & Role
  root.querySelector('#save-identity-btn')?.addEventListener('click', () => {
    const opName = cleanText(root.querySelector('#op-name-in').value, 60) || 'کاربر';
    const roleKey = root.querySelector('#role-select').value;
    ctx.store.update((s) => {
      s.settings.operatorName = opName;
      if (!isAuthed) {
        s.settings.activeRoleKey = roleKey;
      }
    }, `به‌روزرسانی نام و نقش (${opName})`);
    showToast('نام و نقش شما ذخیره شد.', 'ok');
  });

  // Legacy Reference Backup Migration
  const migInput = root.querySelector('#legacy-mig-file');
  root.querySelector('#legacy-mig-pick')?.addEventListener('click', () => migInput?.click());
  migInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    migInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      pendingMigrationPreview = previewLegacyBackupMigration(text, ctx.store.getState());
      pendingMigrationFileName = file.name;
      openToolCards.add('migration');
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل پشتیبان.', 'bad');
    }
  });

  root.querySelector('#legacy-mig-cancel')?.addEventListener('click', () => {
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    renderToolsView(root, ctx);
  });

  root.querySelector('#legacy-mig-commit')?.addEventListener('click', async () => {
    if (!pendingMigrationPreview) return;
    try {
      const res = await commitLegacyBackupMigration(pendingMigrationPreview, ctx);
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      showToast(
        `انتقال انجام شد: ${faNumber(res.importedOrders)} سفارش وارد و ${faNumber(res.skippedDuplicates)} مورد تکراری رد شد.`,
        'ok'
      );
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در انتقال اطلاعات.', 'bad');
    }
  });

  root.querySelector('#legacy-mig-rollback')?.addEventListener('click', async () => {
    const ok = await ctx.store.restoreSnapshot('snap_pre-legacy-migration');
    showToast(ok ? 'اطلاعات دقیقاً به وضعیت قبل از انتقال برگشت داده شد.' : 'نسخه برگشت یافت نشد.', ok ? 'ok' : 'warn');
  });

  // Snapshot Restore Buttons
  root.querySelectorAll('[data-snap-restore]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await ctx.store.restoreSnapshot(btn.dataset.snapRestore);
      showToast(ok ? 'نسخه پشتیبان با موفقیت بازگردانی شد.' : 'بازگردانی ناموفق بود.', ok ? 'ok' : 'bad');
    });
  });

  // Alerts & Quick Dial settings
  root.querySelector('#save-ux-btn')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.settings.alerts = {
        enabled: root.querySelector('#al-enabled').checked,
        sound: root.querySelector('#al-sound').checked,
        showUnshipped: root.querySelector('#al-unshipped').checked,
        showMissed: root.querySelector('#al-missed').checked,
        showBirthdays: root.querySelector('#al-bday').checked,
      };
      s.settings.dial = {
        enabled: root.querySelector('#dial-enabled').checked,
        side: root.querySelector('#dial-side').value === 'right' ? 'right' : 'left',
      };
      const lapsedVal = Math.max(7, Math.min(730, Number(root.querySelector('#lapsed-days-in')?.value) || 60));
      s.settings.lapsedBuyerDays = lapsedVal;
    }, 'به‌روزرسانی تنظیمات هشدار و دکمه سریع');
    ctx.actions.applyShellPreferences?.();
    showToast('تنظیمات ذخیره شد.', 'ok');
  });

  // Templates CRUD
  const openTemplateEditor = (existing = null) => {
    openDialog({
      title: existing ? 'ویرایش قالب پیام' : 'افزودن قالب پیام جدید',
      html: `
        <form id="tpl-form" class="view-container gap-sm">
          <div class="field"><label for="tf-title">عنوان قالب *</label><input class="input" id="tf-title" required value="${esc(existing?.title || '')}" /></div>
          <div class="field">
            <label for="tf-body">متن پیام (متغیرها: {name} {code} {product} {barcode} {amount} {city}) *</label>
            <textarea class="textarea" id="tf-body" rows="5" required>${esc(existing?.body || '')}</textarea>
          </div>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-lg-eq" id="tf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#tf-cancel')?.addEventListener('click', close);
        body.querySelector('#tpl-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#tf-title').value, 80);
          const tplBody = cleanText(body.querySelector('#tf-body').value, 800);
          if (!title || !tplBody) return;
          ctx.store.update((s) => {
            if (existing) {
              const t = s.templates.find((x) => x.id === existing.id);
              if (t) {
                t.title = title;
                t.body = tplBody;
              }
            } else {
              s.templates.push({ id: uid('tpl'), title, body: tplBody });
            }
          }, existing ? `ویرایش قالب پیام: ${title}` : `افزودن قالب پیام: ${title}`);
          close();
          showToast('قالب پیام ذخیره شد.', 'ok');
        });
      },
    });
  };

  root.querySelector('#tpl-add-btn')?.addEventListener('click', () => openTemplateEditor(null));
  root.querySelectorAll('[data-tpl-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = state.templates.find((t) => t.id === btn.dataset.tplEdit);
      if (tpl) openTemplateEditor(tpl);
    });
  });
  root.querySelectorAll('[data-tpl-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.tplDel;
      ctx.store.update((s) => {
        s.templates = s.templates.filter((t) => t.id !== id);
      }, 'حذف یک قالب پیام');
      showToast('قالب پیام حذف شد.', 'ok');
    });
  });

  // Team Users Manager (Admin-only, Self-edit forbidden)
  root.querySelector('#usr-add-btn')?.addEventListener('click', () => {
    if (!isAdmin) return;
    openDialog({
      title: 'افزودن همکار جدید',
      html: `
        <form id="usr-form" class="view-container gap-sm">
          <div class="field"><label for="uf-name">نام همکار *</label><input class="input" id="uf-name" required /></div>
          <div class="field">
            <label for="uf-role">نقش همکار</label>
            <select class="select" id="uf-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <label class="tool-toggle">
            <span>دسترسی به اطلاعات خصوصی و حسابداری</span>
            <input type="checkbox" id="uf-priv" />
          </label>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-lg-eq" id="uf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary btn-lg-eq">افزودن</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#uf-cancel')?.addEventListener('click', close);
        body.querySelector('#usr-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const name = cleanText(body.querySelector('#uf-name').value, 60);
          if (!name) return;
          const roleKey = body.querySelector('#uf-role').value;
          const canViewPrivate = body.querySelector('#uf-priv').checked;
          const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.operator;
          const sections = Array.from(new Set([...(preset.sections || ['o', 'v2', 'w1']), ...(canViewPrivate ? ['priv'] : [])]));
          ctx.store.update((s) => {
            if (!Array.isArray(s.users)) s.users = [];
            s.users.push({
              id: uid('usr'),
              name,
              roleKey,
              canViewPrivate,
              sections,
              permissions: [...(preset.permissions || [])],
              active: true,
            });
            if (!s.lists.sellers.includes(name)) s.lists.sellers.push(name);
          }, `افزودن همکار جدید: ${name}`);
          getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
          close();
          showToast('همکار جدید اضافه شد.', 'ok');
        });
      },
    });
  });

  root.querySelectorAll('[data-usr-perms]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const u = (state.users || []).find((x) => x.id === btn.dataset.usrPerms);
      if (u) openUserPermsModal(ctx, u);
    });
  });

  root.querySelectorAll('[data-usr-active]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrActive;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('غیرفعال کردن حساب خودتان مجاز نیست.', 'bad');
        return;
      }
      const nextActive = target.active === false;
      ctx.store.update((s) => {
        const u = (s.users || []).find((x) => x.id === id);
        if (u) u.active = nextActive;
      }, `${nextActive ? 'فعال‌سازی' : 'غیرفعال‌سازی'} همکار: ${target.name}`);
      getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
      showToast(nextActive ? 'همکار فعال شد.' : 'همکار غیرفعال شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-usr-priv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrPriv;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('تغییر دسترسی خودتان مجاز نیست.', 'bad');
        return;
      }
      ctx.store.update((s) => {
        const u = (s.users || []).find((x) => x.id === id);
        if (!u) return;
        u.canViewPrivate = !u.canViewPrivate;
        const sec = new Set(Array.isArray(u.sections) ? u.sections : ROLE_PRESETS[u.roleKey]?.sections || ['o', 'v2', 'w1']);
        if (u.canViewPrivate) sec.add('priv');
        else sec.delete('priv');
        u.sections = Array.from(sec);
      }, `تغییر دسترسی خصوصی همکار: ${target.name}`);
      getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
    });
  });

  root.querySelectorAll('[data-usr-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrDel;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('حذف حساب خودتان مجاز نیست.', 'bad');
        return;
      }
      ctx.store.update((s) => {
        s.users = (s.users || []).filter((x) => x.id !== id);
      }, `حذف همکار: ${target.name}`);
      getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
      showToast('همکار از فهرست حذف شد.', 'ok');
    });
  });

  // Restore Archived Orders & Customers
  root.querySelectorAll('[data-rest-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restOrd;
      ordersMetaRepo.setArchived(id, false, state.settings.operatorName);
      ctx.store.update((s) => {
        const o = s.orders.find((x) => x.id === id);
        if (o) o.archived = false;
      }, 'بازگردانی سفارش از بایگانی');
      showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-rest-cus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restCus;
      ctx.store.update((s) => {
        const c = s.customers.find((x) => x.id === id);
        if (c) c.archived = false;
      }, 'بازگردانی مشتری از بایگانی');
      showToast('مشتری از بایگانی بازگردانی شد.', 'ok');
    });
  });

  // Backups
  root.querySelector('#bk-snap-now')?.addEventListener('click', async () => {
    const ok = await ctx.store.saveSnapshot();
    showToast(ok ? 'نسخه پشتیبان روی همین دستگاه ذخیره شد.' : 'ذخیره نسخه روی دستگاه ممکن نشد.', ok ? 'ok' : 'warn');
    renderToolsView(root, ctx);
  });
  root.querySelector('#bk-dl-json')?.addEventListener('click', () => {
    exportFullBackupJson(ctx.store.getState());
    showToast('فایل پشتیبان دانلود شد.', 'ok');
  });
  root.querySelector('#bk-up-json')?.addEventListener('click', () => {
    const fileInput = document.getElementById('global-file-json');
    if (!fileInput) return;
    fileInput.addEventListener(
      'change',
      async (ev) => {
        const file = ev.target.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = parseBackupJson(text);
          await ctx.store.saveSnapshot('pre-restore');
          ctx.store.replaceAll(parsed, `بازیابی پشتیبان از فایل ${file.name}`);
          showToast('پشتیبان با موفقیت بازیابی شد.', 'ok');
        } catch (err) {
          showToast(err.message, 'bad');
        }
      },
      { once: true }
    );
    fileInput.click();
  });

  // Lists
  root.querySelector('#save-lists-btn')?.addEventListener('click', () => {
    const splitList = (val) =>
      String(val || '')
        .split(/[،,]+/)
        .map((x) => cleanText(x, 40))
        .filter(Boolean);
    const matchSups = splitList(root.querySelector('#list-match-sups').value);
    if (matchSups.length) {
      ordersMetaRepo.setMatchEligibleSuppliers(matchSups);
    }
    ctx.store.update((s) => {
      const sellers = splitList(root.querySelector('#list-sellers').value);
      const suppliers = splitList(root.querySelector('#list-suppliers').value);
      const colors = splitList(root.querySelector('#list-colors').value);
      if (sellers.length) s.lists.sellers = sellers;
      if (suppliers.length) s.lists.suppliers = suppliers;
      if (colors.length) s.lists.colors = colors;
    }, 'به‌روزرسانی فهرست‌های پایه فروشگاه');
    showToast('فهرست‌ها ذخیره شدند.', 'ok');
  });
}
