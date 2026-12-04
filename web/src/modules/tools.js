/**
 * ماژول «ابزارها، پشتیبان‌گیری، کنترل دسترسی (RBAC) و اتصال سرور»
 *
 * شامل:
 * - تعویض تمیز بین حالت محلی، Supabase و سرور داخلی ایران (Backend Adapter)
 * - ورود ایمن کاربر با نگهداری JWT صرفاً در حافظه RAM
 * - پشتیبان‌گیری JSON و اسنپ‌شات‌های IndexedDB
 * - ویرایش فهرست‌های پایه (فروشندگان، تأمین‌کنندگان، رنگ‌ها) و قالب‌های پیام
 * - نمایش گزارش ممیزی فعالیت‌ها (Audit Log)
 */

import { esc, cleanText, ROLE_PRESETS, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { showToast } from '../ui/feedback.js';

export async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const userEmail = sessionStore.getUser()?.email || '';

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
