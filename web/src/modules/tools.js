/**
 * ماژول «ابزارها، پشتیبان‌گیری، قالب‌های پیام، بایگانی، تیم و اتصال سرور»
 *
 * شامل:
 * - تعویض تمیز بین حالت محلی، Supabase و سرور داخلی ایران (Backend Adapter)
 * - ورود ایمن کاربر با نگهداری JWT صرفاً در حافظه RAM
 * - پشتیبان‌گیری JSON و اسنپ‌شات‌های IndexedDB
 * - ویرایشگر کامل قالب‌های پیام (CRUD)
 * - مدیریت بایگانی سفارش‌ها و مشتریان با بازگردانی یک‌کلیکی
 * - مدیریت اعضای تیم و سطوح دسترسی + تنظیمات هشدار فوری و دکمه دسترسی سریع
 * - گزارش ممیزی فعالیت‌ها (Audit Log)
 */

import { esc, cleanText, uid, ROLE_PRESETS, sessionStore } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import { exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';

export async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const userEmail = sessionStore.getUser()?.email || '';
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const alerts = state.settings.alerts || { enabled: true, sound: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  const dial = state.settings.dial || { enabled: true, side: 'left' };

  root.innerHTML = `
    <div class="two-col">
      <!-- Backend Connection & Migration Panel -->
      <section class="panel">
        <div class="panel-header">
          <h3>☁️ اتصال سرور و مهاجرت به سرور داخلی</h3>
          <span class="pill ${state.settings.backendMode === 'local' ? 'pill-ok' : 'pill-info'}">
            ${esc(state.settings.backendMode === 'local' ? 'حالت محلی' : state.settings.backendMode === 'supabase' ? 'Supabase' : 'سرور داخلی REST')}
          </span>
        </div>
        <p class="small muted">
          معماری این سامانه بر پایه <strong>Adapter Pattern</strong> طراحی شده است؛ هیچ کلید محرمانه‌ای در کد ذخیره نمی‌شود و توکن ورود فقط در حافظه RAM مرورگر می‌ماند.
        </p>

        <form id="backend-form" class="view-container gap-sm">
          <div class="field">
            <label for="bk-mode">حالت ذخیره‌سازی و همگام‌سازی</label>
            <select class="select" id="bk-mode">
              <option value="local" ${state.settings.backendMode === 'local' ? 'selected' : ''}>محلی و آفلاین (پیش‌فرض + IndexedDB)</option>
              <option value="supabase" ${state.settings.backendMode === 'supabase' ? 'selected' : ''}>ابر Supabase (با RLS و احراز هویت JWT)</option>
              <option value="rest" ${state.settings.backendMode === 'rest' ? 'selected' : ''}>سرور داخلی ایران (REST API استاندارد)</option>
            </select>
          </div>

          <div class="field" id="grp-sb-url" ${state.settings.backendMode !== 'supabase' ? 'hidden' : ''}>
            <label for="bk-sb-url">آدرس پروژه Supabase (HTTPS)</label>
            <input class="input ltr" id="bk-sb-url" placeholder="https://xxxx.supabase.co" value="${esc(state.settings.supabaseUrl || '')}" />
          </div>
          <div class="field" id="grp-sb-key" ${state.settings.backendMode !== 'supabase' ? 'hidden' : ''}>
            <label for="bk-sb-key">کلید عمومی Supabase (Anon / Publishable Key)</label>
            <input class="input ltr" id="bk-sb-key" placeholder="sb_publishable_..." value="${esc(state.settings.supabaseAnonKey || '')}" />
          </div>

          <div class="field" id="grp-rest-url" ${state.settings.backendMode !== 'rest' ? 'hidden' : ''}>
            <label for="bk-rest-url">آدرس API سرور داخلی (HTTPS)</label>
            <input class="input ltr" id="bk-rest-url" placeholder="https://api.emperorleather.ir/api/v1" value="${esc(state.settings.domesticBaseUrl || '')}" />
          </div>

          <div class="toolbar">
            <button type="submit" class="btn btn-primary btn-sm">ذخیره تنظیمات اتصال</button>
            <button type="button" class="btn btn-sm" id="bk-test-btn">تست اتصال</button>
            <button type="button" class="btn btn-sm" id="bk-pull-btn">⬇️ دریافت از سرور</button>
            <button type="button" class="btn btn-sm" id="bk-push-btn">⬆️ ارسال به سرور</button>
          </div>
        </form>

        ${
          state.settings.backendMode !== 'local'
            ? `<hr class="divider" />
               <form id="auth-form" class="view-container gap-sm">
                 <strong class="small">ورود امن به سرور (JWT فقط در رم مرورگر)</strong>
                 ${
                   isAuthed
                     ? `<div class="toolbar">
                          <span class="pill pill-ok">وارد شده: ${esc(userEmail)}</span>
                          <button type="button" class="btn btn-sm btn-danger" id="auth-logout-btn">خروج امن</button>
                        </div>`
                     : `<div class="form-grid-2">
                          <input class="input ltr" id="auth-email" type="email" required placeholder="email@domain.ir" />
                          <input class="input ltr" id="auth-pass" type="password" required placeholder="رمز عبور" />
                        </div>
                        <button type="submit" class="btn btn-gold btn-sm">ورود و دریافت توکن نشست</button>`
                 }
               </form>`
            : ''
        }
      </section>

      <!-- Security, RBAC & Operator Identity -->
      <section class="panel">
        <h3>🛡️ نقش کاربری (RBAC) و هویت اپراتور</h3>
        <div class="field">
          <label for="op-name-in">نام اپراتور فعال (برای ثبت در گزارش تماس و ممیزی)</label>
          <input class="input" id="op-name-in" value="${esc(state.settings.operatorName || '')}" />
        </div>
        <div class="field">
          <label for="role-select">پیش‌نمایش و انتخاب نقش دسترسی</label>
          <select class="select" id="role-select">
            ${Object.entries(ROLE_PRESETS)
              .map(([k, p]) => `<option value="${esc(k)}" ${state.settings.activeRoleKey === k ? 'selected' : ''}>${esc(p.label)}</option>`)
              .join('')}
          </select>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="save-identity-btn">ذخیره هویت و نقش</button>

        <hr class="divider" />

        <h3>💾 پشتیبان‌گیری و بازیابی امن</h3>
        <div class="toolbar">
          <button type="button" class="btn btn-sm btn-primary" id="bk-snap-now">📸 ثبت اسنپ‌شات فوری</button>
          <button type="button" class="btn btn-sm" id="bk-dl-json">⬇️ دانلود بکاپ کامل JSON</button>
          <button type="button" class="btn btn-sm" id="bk-up-json">⬆️ بازیابی از فایل JSON</button>
        </div>
        <p class="small muted">تعداد اسنپ‌شات‌های ذخیره‌شده در IndexedDB این دستگاه: ${faNumber(snapshots.length)} نسخه</p>
      </section>
    </div>

    <!-- Message Templates CRUD + Alerts/QuickDial Settings -->
    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>📝 قالب‌های پیام آماده (${faNumber(state.templates.length)})</h3>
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
      </section>

      <section class="panel">
        <h3>🔔 تنظیمات هشدارهای فوری و دکمه دسترسی سریع</h3>
        <div class="stack">
          <label class="small"><input type="checkbox" id="al-enabled" ${alerts.enabled ? 'checked' : ''} /> نمایش نوار هشدار فوری (سفارش‌های ارسال‌نشده، تماس از دست رفته و تولدها)</label>
          <label class="small"><input type="checkbox" id="al-sound" ${alerts.sound ? 'checked' : ''} /> پخش صدای ملایم اعلان هنگام ثبت سفارش یا پیام جدید</label>
          <label class="small"><input type="checkbox" id="al-unshipped" ${alerts.showUnshipped ? 'checked' : ''} /> هشدار سفارش‌های منتظر ارسال</label>
          <label class="small"><input type="checkbox" id="al-missed" ${alerts.showMissed ? 'checked' : ''} /> هشدار تماس‌های از دست رفته (PBX)</label>
          <label class="small"><input type="checkbox" id="al-bday" ${alerts.showBirthdays ? 'checked' : ''} /> هشدار تولدهای نزدیک مشتریان</label>
          <hr class="divider" />
          <label class="small"><input type="checkbox" id="dial-enabled" ${dial.enabled !== false ? 'checked' : ''} /> نمایش دکمه شناور دسترسی سریع (＋)</label>
          <div class="field">
            <label for="dial-side">محل قرارگیری دکمه شناور</label>
            <select class="select" id="dial-side">
              <option value="left" ${dial.side !== 'right' ? 'selected' : ''}>پایین سمت چپ</option>
              <option value="right" ${dial.side === 'right' ? 'selected' : ''}>پایین سمت راست</option>
            </select>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="save-ux-btn">ذخیره تنظیمات هشدار و دکمه سریع</button>
        </div>
      </section>
    </div>

    <!-- Team Members & Granular Permissions + Archive Viewer -->
    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>👥 مدیریت اعضای تیم و دسترسی‌ها</h3>
          <button type="button" class="btn btn-primary btn-sm" id="usr-add-btn">＋ افزودن همکار</button>
        </div>
        <div class="stack">
          ${(state.users || [])
            .map(
              (u) => `
            <div class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${esc(u.name)}</strong>
                  <div class="small muted">نقش: ${esc(ROLE_PRESETS[u.roleKey]?.label || u.roleKey)} · ${u.canViewPrivate ? 'دسترسی به حسابداری و داده‌های محرمانه' : 'دسترسی محدود عملیاتی'}</div>
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm" data-usr-priv="${esc(u.id)}">${u.canViewPrivate ? '🔒 بستن محرمانه' : '🔓 مجاز به محرمانه'}</button>
                  <button type="button" class="btn btn-sm btn-danger" data-usr-del="${esc(u.id)}">حذف</button>
                </div>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </section>

      <section class="panel">
        <h3>🗄️ مدیریت بایگانی (بازگردانی بدون حذف دائمی)</h3>
        <div class="stack">
          <div class="small fw-bold">سفارش‌های بایگانی‌شده (${faNumber(archivedOrders.length)})</div>
          ${
            archivedOrders.length
              ? archivedOrders
                  .map(
                    (o) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                      <div class="small muted">${esc(o.product)} · ${displayJalali(o.date)} · ${formatToman(o.amount)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-rest-ord="${esc(o.id)}">↩ بازگردانی</button>
                  </div>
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
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(c.name)}</strong>
                      <div class="small muted mono">${esc(c.phone)} · ${esc(c.city || '—')}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-rest-cus="${esc(c.id)}">↩ بازگردانی</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">مشتری در بایگانی نیست.</p>'
          }
        </div>
      </section>
    </div>

    <div class="two-col">
      <!-- Editable Lists -->
      <section class="panel">
        <h3>📋 مدیریت فهرست‌های پایه</h3>
        <div class="field">
          <label for="list-sellers">فروشندگان (با ویرگول جدا کنید)</label>
          <input class="input" id="list-sellers" value="${esc(state.lists.sellers.join('، '))}" />
        </div>
        <div class="field">
          <label for="list-suppliers">تأمین‌کنندگان (با ویرگول جدا کنید)</label>
          <input class="input" id="list-suppliers" value="${esc(state.lists.suppliers.join('، '))}" />
        </div>
        <div class="field">
          <label for="list-colors">رنگ‌های چرم (با ویرگول جدا کنید)</label>
          <input class="input" id="list-colors" value="${esc(state.lists.colors.join('، '))}" />
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="save-lists-btn">ذخیره فهرست‌ها</button>
      </section>

      <!-- Security Audit Log -->
      <section class="panel">
        <h3>📜 گزارش ممیزی فعالیت‌ها (Audit Log)</h3>
        <div class="table-wrap scroll-y-md">
          <table class="data-table">
            <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th></tr></thead>
            <tbody>
              ${state.auditLog
                .slice(0, 25)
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
      </section>
    </div>
  `;

  // Mode toggle visibility
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    root.querySelector('#grp-sb-url').hidden = val !== 'supabase';
    root.querySelector('#grp-sb-key').hidden = val !== 'supabase';
    root.querySelector('#grp-rest-url').hidden = val !== 'rest';
  });

  // Save backend config
  root.querySelector('#backend-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    ctx.store.update((s) => {
      s.settings.backendMode = modeSel.value;
      s.settings.supabaseUrl = cleanText(root.querySelector('#bk-sb-url').value, 200);
      s.settings.supabaseAnonKey = cleanText(root.querySelector('#bk-sb-key').value, 300);
      s.settings.domesticBaseUrl = cleanText(root.querySelector('#bk-rest-url').value, 200);
    }, `تغییر حالت اتصال سرور به ${modeSel.value}`);
    showToast('تنظیمات اتصال ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
  });

  // Backend test / pull / push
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

  // Auth login / logout
  root.querySelector('#auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = root.querySelector('#auth-email')?.value.trim();
    const pass = root.querySelector('#auth-pass')?.value;
    if (!email || !pass) return;
    try {
      await getActiveAdapter().login(email, pass);
      showToast('ورود امن انجام شد (توکن فقط در رم مرورگر ذخیره است).', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(`ورود ناموفق: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#auth-logout-btn')?.addEventListener('click', () => {
    sessionStore.clear();
    showToast('نشست کاربری از حافظه پاک شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderToolsView(root, ctx);
  });

  // Identity & Role
  root.querySelector('#save-identity-btn')?.addEventListener('click', () => {
    const opName = cleanText(root.querySelector('#op-name-in').value, 60) || 'کاربر';
    const roleKey = root.querySelector('#role-select').value;
    ctx.store.update((s) => {
      s.settings.operatorName = opName;
      s.settings.activeRoleKey = roleKey;
    }, `به‌روزرسانی هویت (${opName}) و نقش (${roleKey})`);
    showToast('هویت و سطح دسترسی اعمال شد.', 'ok');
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
    }, 'به‌روزرسانی تنظیمات هشدار و دکمه دسترسی سریع');
    ctx.actions.applyShellPreferences?.();
    showToast('تنظیمات هشدارها و دکمه دسترسی سریع ذخیره شد.', 'ok');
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
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="tf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">ذخیره قالب</button>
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

  // Team Users Manager
  root.querySelector('#usr-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن عضو جدید به تیم',
      html: `
        <form id="usr-form" class="view-container gap-sm">
          <div class="field"><label for="uf-name">نام همکار *</label><input class="input" id="uf-name" required /></div>
          <div class="field">
            <label for="uf-role">نقش دسترسی</label>
            <select class="select" id="uf-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <label class="small"><input type="checkbox" id="uf-priv" /> مجاز به مشاهده حسابداری و آمار محرمانه</label>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="uf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">افزودن همکار</button>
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
          ctx.store.update((s) => {
            if (!Array.isArray(s.users)) s.users = [];
            s.users.push({ id: uid('usr'), name, roleKey, canViewPrivate, active: true });
            if (!s.lists.sellers.includes(name)) s.lists.sellers.push(name);
          }, `افزودن همکار جدید: ${name}`);
          close();
          showToast('عضو جدید به تیم اضافه شد.', 'ok');
        });
      },
    });
  });

  root.querySelectorAll('[data-usr-priv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.usrPriv;
      ctx.store.update((s) => {
        const u = (s.users || []).find((x) => x.id === id);
        if (u) u.canViewPrivate = !u.canViewPrivate;
      }, 'تغییر سطح دسترسی محرمانه همکار');
    });
  });

  root.querySelectorAll('[data-usr-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.usrDel;
      ctx.store.update((s) => {
        s.users = (s.users || []).filter((x) => x.id !== id);
      }, 'حذف یک عضو تیم');
      showToast('کاربر از فهرست تیم حذف شد.', 'ok');
    });
  });

  // Restore Archived Orders & Customers
  root.querySelectorAll('[data-rest-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restOrd;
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
    showToast(ok ? 'اسنپ‌شات روزانه در IndexedDB ذخیره شد.' : 'IndexedDB در دسترس نیست.', ok ? 'ok' : 'warn');
    renderToolsView(root, ctx);
  });
  root.querySelector('#bk-dl-json')?.addEventListener('click', () => {
    exportFullBackupJson(ctx.store.getState());
    showToast('فایل پشتیبان JSON دانلود شد.', 'ok');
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
          ctx.store.replaceAll(parsed, `بازیابی بکاپ از فایل ${file.name}`);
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
    ctx.store.update((s) => {
      const sellers = splitList(root.querySelector('#list-sellers').value);
      const suppliers = splitList(root.querySelector('#list-suppliers').value);
      const colors = splitList(root.querySelector('#list-colors').value);
      if (sellers.length) s.lists.sellers = sellers;
      if (suppliers.length) s.lists.suppliers = suppliers;
      if (colors.length) s.lists.colors = colors;
    }, 'به‌روزرسانی فهرست‌های پایه سامانه');
    showToast('فهرست‌ها ذخیره شدند.', 'ok');
  });
}
