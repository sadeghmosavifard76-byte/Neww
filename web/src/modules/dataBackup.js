/**
 * ماژول واحد «💾 پشتیبان و سرور»
 *
 * همه امکانات سرور، ورود/خروج حساب، همگام‌سازی، پشتیبان‌گیری، ورود/خروج داده،
 * ابزار Supabase، پاک‌سازی کامل و اثر انگشت در همین صفحه و در ۶ بخش منظم جمع شده‌اند:
 *
 * ۱. وضعیت و حساب سرور: متصل/محلی، آدرس سرور فعال، ورود/خروج حساب سرور، آخرین همگام‌سازی
 * ۲. مرکز سرور و همگام‌سازی: ارسال/دریافت سریع (دلتا) و دریافت کامل، تنظیم آدرس/روش سرور و بک‌آپ‌های سرور (فقط مدیر)
 * ۳. پشتیبان‌گیری روی دستگاه: دانلود، پشتیبان‌های ذخیره‌شده، پشتیبان مالی و بایگانی
 * ۴. وارد/صادر کردن داده: اکسل/CSV، فایل پشتیبان قدیمی (full-transfer.json)، پاک‌سازی امن
 * ۵. پیشرفته (به‌صورت پیش‌فرض بسته — فقط مدیر): Supabase و پاک‌سازی کامل با هشدار قرمز
 * ۶. امنیت دستگاه: اثر انگشت و اطلاعات کاربر فعلی
 */

import { APP_CONFIG } from '../../config/app.config.js';
import { esc, cleanText, hasPermission, sessionStore } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, displayJalali, toJalaliISO, toFaDigits } from '../core/jalali.js';
import {
  ordersMetaRepo,
  previewLegacyBackupMigrationAsync,
  commitLegacyBackupMigration,
  rollbackLegacyBackupMigration,
} from '../core/ordersEngine.js';
import { crmRepo, buildAllCustomerProfiles, exportCrm18Csv } from '../core/crmEngine.js';
import { accRepo, BackupCrypto } from '../core/accountingEngine.js';
import {
  downloadBlob,
  buildFullBackupPayload,
  exportFullBackupJson,
  exportOrdersToCsv,
  parseBackupJson,
} from '../services/importExport.js';
import { collectFullBackupExtras } from '../services/fullBackup.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { logoutAndReload } from '../ui/loginGate.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import {
  previewSafeDataCleanup,
  commitSafeDataCleanup,
  rollbackSafeDataCleanup,
  PRE_CLEANUP_SNAPSHOT_KEY,
} from '../core/dataHygiene.js';
import { renderUnifiedSettingsHeaderHtml, bindUnifiedSettingsHeaderEvents } from './settingsHub.js';
import { fetchProductPhotoStats } from '../services/productPhotosApi.js';

let pendingMigrationPreview = null;
let pendingMigrationFileName = '';
let pendingMigrationFileSize = 0;
let migrationBusy = false;
let migrationProgress = null;
let lastMigrationReport = null;

let hygienePreview = null;
let lastHygieneReport = null;
let hygieneBusy = false;
let serverBackupsMeta = null;
let productPhotosStats = null;
let productPhotosStatsLoaded = false;

const openDataCards = new Set(['status', 'sync']);
let pendingScrollCard = '';
let freshStartNotice = false;

export function openDataBackupCard(cardKey, opts = {}) {
  if (!cardKey) return;
  const mapped = cardKey === 'server' ? 'sync' : cardKey === 'auth' ? 'status' : cardKey;
  openDataCards.clear();
  openDataCards.add('status');
  openDataCards.add(mapped);
  pendingScrollCard = mapped;
  if (opts && opts.freshStart) {
    freshStartNotice = true;
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    pendingMigrationFileSize = 0;
    lastMigrationReport = null;
  }
}

function getLastSyncTimestamp(baseUrl) {
  try {
    const clean = String(baseUrl || '/api/v1').replace(/\/+$/, '');
    const raw = globalThis.localStorage?.getItem(`emperor_sync_ts:${clean}`);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function formatBillionTomanFa(toman) {
  const n = Math.round(Number(toman) || 0);
  if (n >= 1_000_000_000) {
    return `${toFaDigits((n / 1_000_000_000).toFixed(2).replace('.', '٫'))} میلیارد تومان`;
  }
  if (n >= 1_000_000) {
    return `${toFaDigits((n / 1_000_000).toFixed(1).replace('.', '٫'))} میلیون تومان`;
  }
  return formatToman(n);
}

function formatFileSizeFa(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${faNumber((n / (1024 * 1024)).toFixed(2))} مگابایت`;
  if (n >= 1024) return `${faNumber(Math.round(n / 1024))} کیلوبایت`;
  return `${faNumber(n)} بایت`;
}

function openRestoreConfirmDialog({ title, message, confirmLabel, onConfirm }) {
  openDialog({
    title,
    html: `
      <div class="view-container gap-sm">
        <p>${esc(message)}</p>
        <div class="tool-btn-grid-2">
          <button type="button" class="btn btn-lg-eq" id="db-cf-cancel">انصراف</button>
          <button type="button" class="btn btn-primary btn-lg-eq" id="db-cf-ok">${esc(confirmLabel || 'تأیید')}</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#db-cf-cancel')?.addEventListener('click', close);
      body.querySelector('#db-cf-ok')?.addEventListener('click', () => {
        close();
        onConfirm?.();
      });
    },
  });
}

function buildMigrationPreviewRowsHtml(preview, { hideDuplicateCol = false } = {}) {
  const cats = preview?.categories || {};
  const crmParts = cats.crmData?.parts || {};
  const bucketNames = (cats.unmapped?.buckets || []).map((b) => b.key).join('، ');
  const list = [
    { label: 'سفارش‌ها', s: cats.orders },
    { label: 'مرسوله‌های پستی', s: cats.ships },
    { label: 'تماس‌های پیگیری', s: cats.calls },
    { label: 'تولد مشتری‌ها (CRM)', s: crmParts.crm },
    { label: 'پروفایل دستی مشتری‌ها', s: crmParts.cx },
    { label: 'سلیقه و پرسشنامه مشتری‌ها', s: crmParts.cd },
    { label: 'یادآورهای تماس', s: crmParts.rem },
    { label: 'یادداشت و برچسب سفارش‌ها', s: crmParts.om },
    { label: 'کدهای ثابت مشتری‌ها', s: crmParts.codes },
    { label: 'تماس‌های خط تلفن', s: crmParts.pbxCalls },
  ];
  if ((cats.templates?.inFile || 0) > 0) {
    list.push({ label: 'قالب‌های پیام آماده', s: cats.templates });
  }
  list.push({
    label: bucketNames ? `بایگانی اطلاعات جانبی (${bucketNames})` : 'بایگانی اطلاعات جانبی',
    s: cats.unmapped,
  });

  return list
    .map(({ label, s }) => {
      const inFile = s?.inFile ?? 0;
      const newCount = s?.newCount ?? 0;
      const dupCount = s?.duplicateCount ?? 0;
      const rejCount = s?.rejectedCount ?? 0;
      return `
        <tr>
          <td>${esc(label)}</td>
          <td>${faNumber(inFile)}</td>
          <td><strong>${faNumber(newCount)}</strong></td>
          ${hideDuplicateCol ? '' : `<td>${faNumber(dupCount)}</td>`}
          <td>${rejCount > 0 ? `<span class="pill pill-danger">${faNumber(rejCount)}</span>` : faNumber(0)}</td>
        </tr>`;
    })
    .join('');
}

function buildNotImportedListHtml(notImported, downloadBtnId = '', openByDefault = true) {
  const items = Array.isArray(notImported) ? notImported : [];
  if (!items.length) {
    return '<p class="small ok mt-2">✓ همه اطلاعات فایل آماده ورود هستند و هیچ موردی حذف نمی‌شود.</p>';
  }
  return `
    <details class="mt-2" ${openByDefault ? 'open' : ''}>
      <summary class="small fw-bold db-summary-link">
        ⚠️ فهرست موارد واردنشده (${faNumber(items.length)} مورد — هیچ داده‌ای بی‌صدا حذف نشده است)
      </summary>
      <div class="table-wrap scroll-y-md mt-2">
        <table class="data-table">
          <thead>
            <tr>
              <th>بخش</th>
              <th>نام مشتری / شناسه</th>
              <th>تاریخ</th>
              <th>مبلغ (تومان)</th>
              <th>دلیل</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((r) => {
                const nameAndId = r.customerName
                  ? `${esc(r.customerName)}${r.id ? `<div class="mono small muted">${esc(r.id)}</div>` : ''}`
                  : `<span class="mono small">${esc(r.ref || r.id || '—')}</span>`;
                const amtCell =
                  r.amount !== null && r.amount !== undefined && Number.isFinite(Number(r.amount))
                    ? formatToman(r.amount)
                    : '—';
                return `
              <tr>
                <td class="small">${esc(r.categoryLabel || r.category || '—')}</td>
                <td class="small">${nameAndId}</td>
                <td class="small mono">${esc(r.date || '—')}</td>
                <td class="small">${amtCell}</td>
                <td class="small">${esc(r.reason || 'نامعتبر')}</td>
              </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      ${
        downloadBtnId
          ? `<div class="mt-2"><button type="button" class="btn btn-sm" id="${esc(downloadBtnId)}">دانلود فهرست موارد واردنشده</button></div>`
          : ''
      }
    </details>`;
}

export async function renderDataBackupView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canAccBackup = hasPermission(role, 'acc.backup');
  const actor = state.settings.operatorName || 'اپراتور';
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const sessUser = sessionStore.getUser();
  if (isAuthed && sessUser?.role === 'admin' && !productPhotosStatsLoaded) {
    productPhotosStatsLoaded = true;
    fetchProductPhotoStats(ctx.store).then((st) => {
      if (st) {
        productPhotosStats = st;
        if (root?.isConnected) {
          const box = root.querySelector('#db-prod-photos-stats');
          if (box) {
            box.textContent = `عکس محصولات روی سرور: ${faNumber(st.photosCount)} عکس در ${faNumber(st.productsCount)} محصول · حجم کل: ${formatFileSizeFa(st.totalBytes)} (نسخه‌های نمایشی فشرده: ${formatFileSizeFa(st.displayVariantBytes)})`;
          }
        }
      }
    }).catch(() => {});
  }
  const userEmail = sessUser?.email || '';
  const isAdmin = isAuthed
    ? sessUser?.role === 'admin'
    : role.role === 'admin' || Boolean(role.isAdmin);
  const isViewer = (isAuthed ? sessUser?.role : role.role) === 'viewer';
  const canWrite = !isViewer;

  const activeOrders = state.orders.filter((o) => !o.archived);
  const activeCustomers = state.customers.filter((c) => !c.archived);
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const totalArchived = archivedOrders.length + archivedCustomers.length;
  const preMigrationSnap = snapshots.find((s) => s.key === 'snap_pre-legacy-migration');
  const preCleanupSnap = snapshots.find((s) => s.key === PRE_CLEANUP_SNAPSHOT_KEY);
  const crmHealth = crmRepo.getStorageHealth?.() || { saveErrorCount: 0, lastSaveOkAt: 0, lastSaveError: null };
  const crmLastOkLabel = crmHealth.lastSaveOkAt
    ? new Date(crmHealth.lastSaveOkAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' })
    : 'هنوز ثبت نشده';

  const isLocalMode = state.settings.backendMode !== 'rest';
  const baseUrl = state.settings.domesticBaseUrl || '/api/v1';
  const lastSyncTs = getLastSyncTimestamp(baseUrl);
  const lastSyncLabel = lastSyncTs
    ? new Date(lastSyncTs).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' })
    : 'هنوز انجام نشده';

  const connStatusTone = isLocalMode || isAuthed ? 'ok' : 'warn';
  const connStatusLabel = isLocalMode ? 'محلی' : isAuthed ? 'متصل' : 'نیاز به ورود';

  const androidBridge = typeof window !== 'undefined' && window.EmperorAndroid ? window.EmperorAndroid : null;
  const androidBio =
    androidBridge &&
    typeof androidBridge.biometricAvailable === 'function' &&
    androidBridge.biometricAvailable()
      ? androidBridge
      : null;
  const hasAndroidServerSettings = typeof androidBridge?.openServerSettings === 'function';
  const bioEnabled = Boolean(androidBio?.biometricEnabled?.());

  const isOpen = (key) => openDataCards.has(key);

  const secHead = (num, icon, title) => `
    <div class="tools-sec-head">
      <span class="old-cat-gem" aria-hidden="true">◆</span>
      <span class="pill pill-muted">${esc(num)}</span>
      <span aria-hidden="true">${icon}</span>
      <span>${esc(title)}</span>
      <span class="old-cat-line" aria-hidden="true"></span>
    </div>
  `;

  const activeDataCard = Array.from(openDataCards).find((c) => c !== 'status') || 'status';
  root.innerHTML = `
    <div class="ws-link-strip" role="navigation" aria-label="بخش‌های سیستم">
      <span class="ws-link-pill is-active">💾 پشتیبان و سرور</span>
      ${isAdmin ? '<button type="button" class="ws-link-pill" id="db-nav-account">⚙️ تیم و تنظیمات</button>' : ''}
    </div>

    ${renderUnifiedSettingsHeaderHtml({ activeRoute: 'data', activeCard: activeDataCard, role: { ...role, isAdmin } })}

    <div class="tools-stack">
      <!-- ۱. وضعیت و حساب سرور -->
      ${secHead('۱', '📡', 'وضعیت و حساب سرور')}

      <section class="panel" data-tool-card="status">
        <div class="order-card-top">
          <div>
            <strong>${isLocalMode ? 'حالت محلی (روی همین دستگاه)' : isAuthed ? 'متصل به سرور فروشگاه' : 'نیاز به ورود به حساب سرور'}</strong>
            <div class="small muted mt-1">
              ${
                isLocalMode
                  ? 'اطلاعات به‌صورت خودکار روی همین دستگاه ذخیره می‌شوند.'
                  : isAuthed
                    ? `حساب فعال: ${esc(userEmail)} · آدرس سرور: <span class="mono ltr">${esc(baseUrl)}</span>`
                    : `آدرس سرور: <span class="mono ltr">${esc(baseUrl)}</span> — برای همگام‌سازی وارد شوید.`
              }
            </div>
          </div>
          <span class="tool-status ${esc(connStatusTone)}">
            <span class="tool-dot" aria-hidden="true"></span>
            ${esc(connStatusLabel)}
          </span>
        </div>

        <div class="kpi-grid acc-kpi-2x2 mt-2" id="db-status-kpis">
          <div class="kpi-card ${isLocalMode || isAuthed ? 'ok' : 'warn'}">
            <span class="kpi-label">وضعیت اتصال</span>
            <strong class="kpi-value">${esc(connStatusLabel)}</strong>
          </div>
          <div class="kpi-card info">
            <span class="kpi-label">آخرین همگام‌سازی</span>
            <strong class="kpi-value small">${esc(lastSyncLabel)}</strong>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">تعداد سفارش‌ها</span>
            <strong class="kpi-value">${faNumber(activeOrders.length)}</strong>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">تعداد مشتری‌ها</span>
            <strong class="kpi-value">${faNumber(activeCustomers.length)}</strong>
          </div>
        </div>
        ${
          !isLocalMode && !isAuthed
            ? `<form id="db-login-form" class="stack auth-login-card mt-2">
                 <div class="auth-brand-head">
                   <img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="44px" alt="لوگوی امپراطور چرم" class="auth-brand-logo" width="44" height="44" decoding="async" />
                   <div>
                     <strong class="auth-brand-title">ورود به حساب سرور امپراطور چرم</strong>
                     <div class="small muted">ورود امن برای همگام‌سازی خودکار بین دستگاه‌ها</div>
                   </div>
                 </div>
                 <div class="form-grid-2">
                   <input class="input ltr" id="db-login-email" type="email" required placeholder="ایمیل حساب سرور" />
                   <input class="input ltr" id="db-login-pass" type="password" required placeholder="رمز عبور" />
                 </div>
                 <button type="submit" class="btn btn-gold btn-lg-eq">🔐 ورود به حساب سرور</button>
               </form>`
            : !isLocalMode && isAuthed
              ? `<div class="toolbar justify-between mt-2">
                   <span class="small muted">ورود امن به سرور برقرار است (${esc(userEmail)} · ${esc(role.label)})</span>
                   <button type="button" class="btn btn-sm btn-danger" id="db-logout-btn">🚪 خروج از حساب</button>
                 </div>`
              : ''
        }
        ${
          hasAndroidServerSettings
            ? `<div class="mt-2">
                 <button type="button" class="btn btn-gold btn-sm" id="db-android-server-btn">📡 تنظیمات آدرس سرور اپلیکیشن اندروید</button>
               </div>`
            : ''
        }
      </section>

      <!-- ۲. مرکز تنظیمات و همگام‌سازی سرور -->
      ${secHead('۲', '🔄', 'مرکز تنظیمات و همگام‌سازی سرور')}

      <details class="tool-acc" data-tool-card="sync" ${isOpen('sync') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔄</span>
            <span>همگام‌سازی، آدرس سرور و بک‌آپ‌های سرور</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${esc(connStatusTone)}">${esc(connStatusLabel)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">۱) همگام‌سازی با سرور</div>
          <p class="small muted">به‌صورت پیش‌فرض فقط تغییرات جدید دریافت می‌شوند تا همگام‌سازی سریع و کم‌حجم باشد.</p>
          <div class="tool-btn-grid-2">
            ${canWrite ? '<button type="button" class="btn btn-primary btn-lg-eq" id="bk-push-btn">⬆️ ارسال به سرور</button>' : ''}
            <button type="button" class="btn btn-gold btn-lg-eq" id="bk-pull-btn">⬇️ گرفتن تغییرات جدید</button>
          </div>
          <div class="tool-btn-grid-2 mt-2">
            ${canWrite ? '<button type="button" class="btn btn-lg-eq" id="bk-sync-now-btn">🔄 همگام‌سازی دوطرفه</button>' : ''}
            <button type="button" class="btn btn-lg-eq" id="bk-test-btn">بررسی اتصال</button>
          </div>
          ${
            !isLocalMode
              ? `<div class="mt-2">
                   <button type="button" class="btn btn-sm" id="bk-pull-full-btn">📥 دریافت کامل همه اطلاعات از سرور (بدون دلتا)</button>
                 </div>`
              : ''
          }

          ${
            isAdmin
              ? `<hr class="divider" />
                 <div class="small fw-bold">۲) آدرس و روش اتصال به سرور (فقط مدیر)</div>
                 <form id="backend-form" class="stack mt-1">
                   <div class="field">
                     <label for="bk-mode">محل ذخیره اطلاعات</label>
                     <select class="select" id="bk-mode">
                       <option value="local" ${isLocalMode ? 'selected' : ''}>محلی (روی همین دستگاه)</option>
                       <option value="rest" ${!isLocalMode ? 'selected' : ''}>سرور فروشگاه (چند دستگاه)</option>
                     </select>
                   </div>

                   <div class="field" id="grp-rest-url" ${isLocalMode ? 'hidden' : ''}>
                     <label for="bk-rest-url">آدرس سرور فروشگاه</label>
                     <div class="toolbar">
                       <input class="input ltr flex-1" id="bk-rest-url" placeholder="https://emperor-leather.weblines.ir/api/v1" value="${esc(baseUrl)}" />
                       <button type="button" class="btn btn-sm" id="bk-fill-weblines">☁️ سرور وب‌لاینز</button>
                       <button type="button" class="btn btn-sm" id="bk-fill-self">همین سرور</button>
                     </div>
                   </div>

                   <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره تنظیمات سرور</button>
                 </form>`
              : ''
          }

          ${
            isAdmin && !isLocalMode && isAuthed
              ? `<hr class="divider" />
                 <div class="small fw-bold" id="db-server-backups-box">۳) 🔒 بک‌آپ‌های روی سرور (فقط مدیر)</div>
                 <p class="small muted">پشتیبان‌های سرور به‌صورت امن نگهداری می‌شوند و نسخه‌های قدیمی‌تر از ۳۰ روز خودکار پاک‌سازی می‌شوند.</p>
                 <div class="field">
                   <label for="bk-srv-pass">گذرواژه رمزنگاری بک‌آپ سرور (اختیاری — حداقل ۸ کاراکتر)</label>
                   <input class="input ltr" id="bk-srv-pass" type="password" autocomplete="new-password" placeholder="خالی = تنظیم پیش‌فرض سرور" />
                 </div>
                 <div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-primary btn-lg-eq" id="bk-server-backup">💾 ساخت بک‌آپ روی سرور</button>
                   <button type="button" class="btn btn-lg-eq" id="bk-srv-list-btn">📂 مشاهده بک‌آپ‌های سرور</button>
                   <button type="button" class="btn btn-lg-eq" id="bk-srv-cleanup-btn">🧹 پاک‌سازی بک‌آپ‌های قدیمی</button>
                 </div>
                 ${
                   serverBackupsMeta
                     ? `<div class="stack mt-2">
                          <div class="small muted">نگهداری: ${faNumber(serverBackupsMeta.retentionDays || 30)} روز · رمزنگاری خودکار سرور: ${serverBackupsMeta.encryptionEnabled ? 'فعال 🔒' : 'اختیاری'}</div>
                          ${
                            (serverBackupsMeta.backups || []).length
                              ? serverBackupsMeta.backups
                                  .slice(0, 15)
                                  .map(
                                    (f) => `
                                  <div class="tool-member-row">
                                    <span class="small mono ltr">${f.endsWith('.enc') ? '🔒 ' : ''}${esc(f)}</span>
                                    <button type="button" class="btn btn-sm" data-srv-bk-dl="${esc(f)}">⬇️ دانلود</button>
                                  </div>`
                                  )
                                  .join('')
                              : '<p class="small muted">بک‌آپی روی سرور یافت نشد.</p>'
                          }
                        </div>`
                     : ''
                 }
                 <div class="small muted mt-2" id="db-prod-photos-stats">
                   ${
                     productPhotosStats
                       ? `عکس محصولات روی سرور: ${faNumber(productPhotosStats.photosCount)} عکس در ${faNumber(productPhotosStats.productsCount)} محصول · حجم کل: ${esc(formatFileSizeFa(productPhotosStats.totalBytes))} (نسخه‌های نمایشی فشرده: ${esc(formatFileSizeFa(productPhotosStats.displayVariantBytes))})`
                       : 'عکس محصولات خارج از فایل JSON و در مسیر اختصاصی سرور (DATA_DIR/product_photos) نگهداری می‌شوند.'
                   }
                 </div>`
              : ''
          }
        </div>
      </details>

      <!-- ۳. پشتیبان‌گیری روی دستگاه -->
      ${secHead('۳', '💾', 'پشتیبان‌گیری روی دستگاه')}

      <details class="tool-acc" data-tool-card="backup" ${isOpen('backup') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">💾</span>
            <span>دانلود پشتیبان، پشتیبان‌های ذخیره‌شده و مالی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(snapshots.length)} نسخه ذخیره</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">۱) پشتیبان کامل (دانلود، پشتیبان خودکار و بازگردانی)</div>
          <p class="small muted">پشتیبان خودکار روزانه روی دستگاه ذخیره می‌شود. هر زمان بخواهید می‌توانید فایل JSON دانلود یا بازیابی کنید.</p>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="bk-dl-json">⬇️ دانلود پشتیبان کامل</button>
            ${canWrite ? '<button type="button" class="btn btn-lg-eq" id="bk-snap-now">💾 ذخیره پشتیبان روی دستگاه</button>' : ''}
            ${canWrite ? '<button type="button" class="btn btn-lg-eq" id="bk-up-json">♻️ بازگردانی از فایل پشتیبان</button>' : ''}
            ${isAdmin ? '<label class="btn btn-lg-eq file-btn-label" for="bk-replace-file">🛠️ جایگزینی کامل داده‌ی سرور (فایل اصلاح‌شده)</label><input type="file" id="bk-replace-file" hidden />' : ''}
          </div>
          <div class="bk-enc-box">
            <label class="small db-check-row">
              <input type="checkbox" id="bk-enc-toggle" />
              <span>🔒 رمزگذاری با گذرواژه (AES-256-GCM)</span>
            </label>
            <div class="bk-enc-fields" id="bk-enc-fields" hidden>
              <input class="input ltr" id="bk-enc-pass" type="password" autocomplete="new-password" placeholder="گذرواژه (حداقل ۸ نویسه)" aria-label="گذرواژه رمزگذاری پشتیبان" />
              <input class="input ltr" id="bk-enc-pass2" type="password" autocomplete="new-password" placeholder="تکرار گذرواژه" aria-label="تکرار گذرواژه رمزگذاری پشتیبان" />
            </div>
            <p class="small muted" id="bk-enc-warn">هشدار حریم خصوصی: پشتیبان بدون رمز شامل اطلاعات مشتری‌ها، تماس‌ها و مالی است؛ آن را در مکان عمومی ذخیره نکنید.</p>
          </div>

          <hr class="divider" />

          <div class="small fw-bold">۲) پشتیبان‌های ذخیره‌شده روی این دستگاه (${faNumber(snapshots.length)} از ۱۰ نسخه)</div>
          ${
            snapshots.length
              ? `<div class="stack mt-1">
                  ${snapshots
                    .slice(0, 10)
                    .map(
                      (sp) => `
                    <div class="tool-member-row">
                      <span class="small">${esc(sp.label || sp.key)} · ${esc(new Date(sp.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                      ${canWrite ? `<button type="button" class="btn btn-sm" data-snap-restore="${esc(sp.key)}">↩ بازگردانی</button>` : ''}
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="small muted">هنوز پشتیبـانی روی این دستگاه ذخیره نشده است.</p>'
          }

          ${
            canAccBackup
              ? `<hr class="divider" />
                 <div class="small fw-bold">۳) پشتیبان امضادار و رمزگذاری‌شده حسابداری</div>
                 <p class="small muted">فایل مالی با امضای امنیتی ساخته می‌شود؛ در صورت وارد کردن گذرواژه، فایل قفل می‌شود.</p>
                 <div class="field">
                   <label for="bk-pass">گذرواژه قفل فایل (اختیاری)</label>
                   <input class="input ltr" id="bk-pass" type="password" placeholder="خالی = بدون رمز (فقط امضای امنیتی)" />
                 </div>
                 <div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-primary btn-lg-eq" id="acc-export-bk">⬇️ دانلود پشتیبان مالی</button>
                   <label class="btn btn-lg-eq file-btn-label" for="acc-import-file">📂 بازگردانی پشتیبان مالی</label>
                 </div>
                 <input type="file" id="acc-import-file" accept=".json,application/json" hidden />`
              : ''
          }
        </div>
      </details>

      <!-- بایگانی موارد حذف‌شده -->
      <details class="tool-acc" data-tool-card="archive" ${isOpen('archive') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🗄️</span>
            <span>بایگانی و بازگردانی موارد حذف‌شده</span>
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
                    <strong>#${formatCodeFa(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)}</strong>
                    <div class="small muted">${esc(o.product)} · ${displayJalali(o.date)} · ${formatToman(o.amount)}</div>
                  </div>
                  ${canWrite ? `<button type="button" class="btn btn-sm btn-primary" data-rest-ord="${esc(o.id)}">↩ بازگردانی</button>` : ''}
                </div>`
                  )
                  .join('')
              : '<p class="muted small">سفارشی در بایگانی نیست.</p>'
          }

          <hr class="divider" />
          <div class="small fw-bold">مشتری‌های بایگانی‌شده (${faNumber(archivedCustomers.length)})</div>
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
                  ${canWrite ? `<button type="button" class="btn btn-sm btn-primary" data-rest-cus="${esc(c.id)}">↩ بازگردانی</button>` : ''}
                </div>`
                  )
                  .join('')
              : '<p class="muted small">مشتری در بایگانی نیست.</p>'
          }
        </div>
      </details>

      <!-- ۴. وارد/صادر کردن داده -->
      ${secHead('۴', '📥', 'وارد/صادر کردن داده')}

      <details class="tool-acc" data-tool-card="migration" ${isOpen('migration') || pendingMigrationPreview || lastMigrationReport || migrationBusy || freshStartNotice ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📥</span>
            <span>ورود فایل پشتیبان (JSON / فایل قدیمی) و اکسل</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${pendingMigrationPreview || lastMigrationReport ? 'ok' : migrationBusy || freshStartNotice ? 'warn' : ''}">
              ${
                migrationBusy
                  ? 'در حال پردازش...'
                  : pendingMigrationPreview
                    ? 'آماده تأیید'
                    : lastMigrationReport
                      ? 'بارگذاری انجام شد'
                      : freshStartNotice
                        ? 'آماده بارگذاری تازه'
                        : 'JSON و اکسل'
              }
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          ${
            freshStartNotice && !pendingMigrationPreview && !lastMigrationReport && !migrationBusy
              ? `<div class="order-card">
                  <div class="order-card-top">
                    <strong>✅ پاک‌سازی کامل انجام شد!</strong>
                    <span class="pill pill-ok">آماده بارگذاری تازه</span>
                  </div>
                  <p class="small mt-1">
                    حالا روی دکمهٔ <strong>«انتخاب فایل پشتیبان»</strong> بزنید و فایل <code>full-transfer.json</code> را انتخاب کنید تا اطلاعات به‌صورت تکه‌تکه و بدون هنگ کردن وارد شوند.
                  </p>
                </div>`
              : ''
          }

          <div class="small fw-bold">۱) وارد کردن فایل پشتیبان (JSON یا نسخه قدیمی)</div>
          <p class="small muted">
            سفارش‌ها، ارسال‌ها، تماس‌ها، مشتری‌ها، یادآورها و کدها را به‌صورت تکه‌تکه با تبدیل خودکار ریال به تومان وارد و به سرور ارسال می‌کند.
          </p>
          ${
            canWrite
              ? `<input type="file" id="legacy-mig-file" accept=".json,application/json" hidden />
                 <div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-gold btn-lg-eq" id="legacy-mig-pick" ${migrationBusy ? 'disabled' : ''}>📂 انتخاب فایل پشتیبان</button>
                   ${
                     preMigrationSnap
                       ? `<button type="button" class="btn btn-danger btn-lg-eq" id="legacy-mig-rollback" ${migrationBusy ? 'disabled' : ''}>↩ برگشت به قبل از ورود</button>`
                       : ''
                   }
                 </div>`
              : '<p class="small muted">نقش فقط‌مشاهده اجازه وارد کردن فایل پشتیبان را ندارد.</p>'
          }

          <div id="legacy-mig-progress" class="order-card mt-2" ${migrationBusy ? '' : 'hidden'}>
            <div class="order-card-top">
              <strong id="legacy-mig-progress-label" class="small">${esc(migrationProgress?.label || 'در حال خواندن فایل...')}</strong>
              <span id="legacy-mig-progress-pct" class="pill pill-info">${faNumber(migrationProgress?.pct ?? 0)}٪</span>
            </div>
            <progress id="legacy-mig-progress-bar" class="db-progress-native" max="100" value="${Math.max(0, Math.min(100, Number(migrationProgress?.pct) || 0))}"></progress>
          </div>

          ${
            pendingMigrationPreview && !migrationBusy
              ? (() => {
                  const hideDupUi = Boolean(
                    pendingMigrationPreview.isFreshApp &&
                      (pendingMigrationPreview.totals?.duplicateCount || 0) === 0
                  );
                  const pv = pendingMigrationPreview.verification || {
                    totalOrders: pendingMigrationPreview.newCount || 0,
                    totalSalesToman: 0,
                    unshippedCount: 0,
                    suspiciousCount: 0,
                    waitingShipmentCount: 0,
                  };
                  return `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <div>
                      <strong>فایل: ${esc(pendingMigrationFileName)}</strong>
                      ${pendingMigrationFileSize ? `<div class="small muted">حجم: ${esc(formatFileSizeFa(pendingMigrationFileSize))}</div>` : ''}
                    </div>
                    <div class="toolbar">
                      ${
                        pendingMigrationPreview.amountsInRial
                          ? '<span class="pill pill-warn">تبدیل ریال به تومان (÷۱۰)</span>'
                          : '<span class="pill">مبالغ به تومان</span>'
                      }
                      ${
                        hideDupUi
                          ? '<span class="pill pill-ok">✨ بارگذاری تازه</span>'
                          : '<span class="pill pill-info">پیش‌نمایش بدون تغییر</span>'
                      }
                    </div>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card ok"><span class="kpi-label">تعداد سفارش آماده ورود</span><strong class="kpi-value">${faNumber(pv.totalOrders)}</strong></div>
                    <div class="kpi-card info"><span class="kpi-label">جمع فروش (تومان)</span><strong class="kpi-value">${esc(formatBillionTomanFa(pv.totalSalesToman))}</strong></div>
                    <div class="kpi-card"><span class="kpi-label">ارسال‌نشده + مشکوک</span><strong class="kpi-value">${faNumber(pv.unshippedCount)} + ${faNumber(pv.suspiciousCount)}</strong></div>
                    ${
                      hideDupUi
                        ? `<div class="kpi-card ok"><span class="kpi-label">وضعیت ورود</span><strong class="kpi-value">بارگذاری تازه ✓</strong></div>`
                        : `<div class="kpi-card warn"><span class="kpi-label">تکراری (شناسه یکسان)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.duplicateCount ?? pendingMigrationPreview.duplicateCount)}</strong></div>`
                    }
                  </div>
                  ${
                    !hideDupUi && (pendingMigrationPreview.suspectDuplicateOrdersCount || 0) > 0
                      ? `<p class="small mt-2">
                          <span class="pill pill-warn">احتمال تکراری: ${faNumber(pendingMigrationPreview.suspectDuplicateOrdersCount)} سفارش</span>
                          این سفارش‌ها شناسه متفاوت اما محتوای مشابه دارند؛ <strong>هیچ‌کدام حذف نمی‌شوند</strong> و با برچسب «احتمال تکراری» وارد می‌شوند.
                        </p>`
                      : ''
                  }
                  <div class="table-wrap mt-2">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>بخش</th>
                          <th>در فایل</th>
                          <th>وارد می‌شود</th>
                          ${hideDupUi ? '' : '<th>تکراری</th>'}
                          <th>ردشده</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${buildMigrationPreviewRowsHtml(pendingMigrationPreview, { hideDuplicateCol: hideDupUi })}
                      </tbody>
                    </table>
                  </div>
                  ${buildNotImportedListHtml(pendingMigrationPreview.notImported || pendingMigrationPreview.rejected, 'legacy-mig-dl-rejected', true)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="legacy-mig-commit" ${!pendingMigrationPreview.hasAnyImportable || migrationBusy ? 'disabled' : ''}>✅ تأیید و وارد کردن اطلاعات</button>
                    <button type="button" class="btn btn-lg-eq" id="legacy-mig-cancel" ${migrationBusy ? 'disabled' : ''}>انصراف</button>
                  </div>
                </div>`;
                })()
              : ''
          }

          ${
            lastMigrationReport && !pendingMigrationPreview && !migrationBusy
              ? (() => {
                  const rv = lastMigrationReport.verification || {
                    totalOrders: lastMigrationReport.after?.orders ?? lastMigrationReport.importedOrders ?? 0,
                    totalSalesToman: 0,
                    unshippedCount: 0,
                    suspiciousCount: 0,
                    waitingShipmentCount: 0,
                  };
                  const ps = lastMigrationReport.pushStatus || { attempted: false, ok: false, message: '' };
                  const pushCardClass = ps.attempted ? (ps.ok ? 'ok' : 'bad') : 'info';
                  const pushHeadline = ps.attempted ? (ps.ok ? '✅ ارسال شد' : '❌ خطا در ارسال') : 'ذخیره محلی';
                  return `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <div>
                      <strong>✅ بررسی نتیجه بارگذاری: ${esc(lastMigrationReport.fileName || 'فایل پشتیبان')}</strong>
                      <div class="small muted">${esc(new Date(lastMigrationReport.completedAt || Date.now()).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</div>
                    </div>
                    <div class="toolbar">
                      ${lastMigrationReport.amountsInRial ? '<span class="pill pill-warn">ریال ← تومان</span>' : ''}
                      <span class="pill ${ps.attempted ? (ps.ok ? 'pill-ok' : 'pill-danger') : 'pill-info'}">
                        ${esc(pushHeadline)}
                      </span>
                    </div>
                  </div>
                  <div class="kpi-grid mt-2" id="legacy-mig-verify-grid">
                    <div class="kpi-card ok">
                      <span class="kpi-label">تعداد سفارش</span>
                      <strong class="kpi-value">${faNumber(rv.totalOrders)}</strong>
                    </div>
                    <div class="kpi-card info">
                      <span class="kpi-label">جمع فروش به تومان</span>
                      <strong class="kpi-value">${esc(formatBillionTomanFa(rv.totalSalesToman))}</strong>
                      <span class="small muted">${esc(formatToman(rv.totalSalesToman))}</span>
                    </div>
                    <div class="kpi-card warn">
                      <span class="kpi-label">تعداد ارسال‌نشده</span>
                      <strong class="kpi-value">${faNumber(rv.unshippedCount)} + ${faNumber(rv.suspiciousCount)} مشکوک</strong>
                      <span class="small muted">مجموع در انتظار: ${faNumber(rv.waitingShipmentCount)}</span>
                    </div>
                    <div class="kpi-card ${pushCardClass}">
                      <span class="kpi-label">وضعیت سرور</span>
                      <strong class="kpi-value">${esc(pushHeadline)}</strong>
                      <span class="small muted">${esc(ps.message || 'ذخیره روی دستگاه انجام شد.')}</span>
                    </div>
                  </div>
                  ${
                    ps.attempted && !ps.ok
                      ? `<div class="mt-2">
                          <button type="button" class="btn btn-primary btn-lg-eq" id="legacy-mig-retry-push">🔄 تلاش مجدد ارسال به سرور</button>
                        </div>`
                      : ''
                  }
                  <div class="table-wrap mt-2">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>بخش</th>
                          <th>در فایل</th>
                          <th>وارد شد</th>
                          <th>رد شد</th>
                          <th>قبل</th>
                          <th>بعد در برنامه</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${(lastMigrationReport.rows || [])
                          .map((r) => {
                            const skippedTotal = r.skippedTotal ?? (r.duplicates || 0) + (r.rejected || 0);
                            return `
                          <tr>
                            <td>${esc(r.label)}</td>
                            <td>${r.inFile === null || r.inFile === undefined ? '—' : faNumber(r.inFile)}</td>
                            <td><strong>${faNumber(r.added)}</strong></td>
                            <td>${skippedTotal > 0 ? `<span class="pill ${r.rejected > 0 ? 'pill-danger' : 'pill-warn'}">${faNumber(skippedTotal)}</span>` : faNumber(0)}</td>
                            <td>${faNumber(r.before)}</td>
                            <td><strong>${faNumber(r.after)}</strong></td>
                          </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                  ${buildNotImportedListHtml(lastMigrationReport.notImported || lastMigrationReport.rejected, 'legacy-mig-dl-rejected', false)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-dl-report">دانلود گزارش کامل</button>
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-clear-report">بستن گزارش</button>
                  </div>
                </div>`;
                })()
              : ''
          }

          <hr class="divider" />

          <div class="small fw-bold">۲) ورود و خروجی اکسل (CSV)</div>
          <div class="tool-btn-grid-2 mt-1">
            ${canWrite ? '<button type="button" class="btn btn-lg-eq" id="db-import-excel">📥 ورود سفارش از اکسل</button>' : ''}
            <button type="button" class="btn btn-lg-eq" id="db-export-orders-csv">📤 خروجی اکسل سفارش‌ها</button>
            <button type="button" class="btn btn-lg-eq" id="db-export-customers-csv">📤 خروجی اکسل مشتری‌ها</button>
            ${canWrite ? '<button type="button" class="btn btn-lg-eq" id="db-import-crm-btn">⬆️ ورود فایل مخاطبان CRM</button>' : ''}
          </div>
        </div>
      </details>

      <!-- پاک‌سازی امن داده‌های اضافی -->
      <details class="tool-acc" data-tool-card="hygiene" ${isOpen('hygiene') || hygienePreview || lastHygieneReport ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">✨</span>
            <span>آزادسازی حافظه (پاک‌سازی امن داده‌های اضافی)</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${hygienePreview?.hasCleanableItems ? 'warn' : 'ok'}">
              ${
                hygienePreview
                  ? hygienePreview.hasCleanableItems
                    ? `${faNumber(hygienePreview.totalRemovableCount)} مورد کم‌ریسک`
                    : 'حافظه بهینه است'
                  : 'بررسی بدون حذف'
              }
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="crm-health-row" id="crm-storage-health-row">
            <span>آخرین ذخیره‌ی موفق CRM: <strong>${esc(crmLastOkLabel)}</strong></span>
            <span>تعداد خطای ذخیره: <strong class="${crmHealth.saveErrorCount > 0 ? 'bad' : 'ok'}">${faNumber(crmHealth.saveErrorCount)}</strong></span>
            ${crmHealth.lastSaveError?.key ? `<span class="small muted mono">(${esc(crmHealth.lastSaveError.key)})</span>` : ''}
          </div>
          <p class="small muted">
            ابتدا گزارش «قبل و بعد» را نشان می‌دهد. هیچ سفارش، مشتری یا تماسی هرگز خودکار حذف نمی‌شود.
          </p>
          ${
            canWrite
              ? `<div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-primary btn-lg-eq" id="hygiene-scan-btn" ${hygieneBusy ? 'disabled' : ''}>🔍 بررسی حافظه</button>
                   ${
                     preCleanupSnap
                       ? `<button type="button" class="btn btn-danger btn-lg-eq" id="hygiene-rollback-btn" ${hygieneBusy ? 'disabled' : ''}>↩ بازگشت به قبل از پاک‌سازی</button>`
                       : ''
                   }
                 </div>`
              : '<p class="small muted">نقش فقط‌مشاهده اجازه پاک‌سازی حافظه را ندارد.</p>'
          }

          ${
            hygienePreview
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <strong>گزارش پیش‌نمایش «قبل و بعد»</strong>
                    <span class="pill pill-info">سفارش/مشتری/تماس: ۱۰۰٪ دست‌نخورده</span>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">قبل</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.before.totalBytes))}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">بعد</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.after.totalBytes))}</strong></div>
                    <div class="kpi-card info"><span class="kpi-label">آزادسازی</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.estimatedFreedBytes))}</strong></div>
                    <div class="kpi-card"><span class="kpi-label">موارد کم‌ریسک</span><strong class="kpi-value">${faNumber(hygienePreview.totalRemovableCount)}</strong></div>
                  </div>
                  <label class="small mt-2 db-check-row">
                    <input type="checkbox" id="hygiene-dl-backup" checked />
                    <span>همزمان فایل JSON پشتیبان کامل هم دانلود شود</span>
                  </label>
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="hygiene-commit-btn" ${!hygienePreview.hasCleanableItems || hygieneBusy ? 'disabled' : ''}>✅ تأیید پاک‌سازی کم‌ریسک</button>
                    <button type="button" class="btn btn-lg-eq" id="hygiene-cancel-btn" ${hygieneBusy ? 'disabled' : ''}>بستن</button>
                  </div>
                </div>`
              : ''
          }

          ${
            lastHygieneReport && !hygienePreview
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <strong>✓ پاک‌سازی امن انجام شد</strong>
                    <span class="pill pill-ok">${esc(formatFileSizeFa(lastHygieneReport.totalFreedBytes))} آزاد شد</span>
                  </div>
                  <div class="mt-2">
                    <button type="button" class="btn btn-sm" id="hygiene-clear-report">بستن گزارش</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </details>

      ${
        isAdmin
          ? `
      <!-- ۵. پیشرفته (به‌صورت پیش‌فرض بسته — فقط برای مدیر) -->
      ${secHead('۵', '🛠️', 'پیشرفته')}

      <details class="tool-acc" data-tool-card="advanced" ${isOpen('advanced') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🛠️</span>
            <span>Supabase و پاک‌سازی کامل (فقط مدیر)</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">ابزارهای مدیر</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">۱) ابزار Supabase (فقط مدیر)</div>
          <p class="small muted">استخراج و ادغام مشتری‌ها و خریدها از پایگاه داده Supabase.</p>
          <button type="button" class="btn btn-gold btn-lg-eq" id="bk-supabase-btn">☁️ باز کردن ابزار Supabase</button>

          <hr class="divider" />

          <div class="order-card" id="db-danger-wipe-box">
            <div class="order-card-top">
              <strong>⚠️ پاک‌سازی کامل و بارگذاری تازه</strong>
              <span class="pill pill-danger">هشدار قرمز</span>
            </div>
            <p class="small muted mt-1">
              ابتدا فایل پشتیبان فعلی را خودکار دانلود می‌کند، بعد از تأیید دو مرحله‌ای (نوشتن کلمهٔ «پاک») همهٔ سفارش‌ها، ارسال‌ها، مشتری‌ها، تماس‌ها، یادآورها و کدها را پاک می‌کند و مستقیم صفحهٔ «وارد کردن فایل پشتیبان» را باز می‌کند.
            </p>
            <button type="button" class="btn btn-danger btn-lg-eq mt-2" id="tools-full-reset-btn">🧹 پاک‌سازی کامل و بارگذاری تازه</button>
          </div>
        </div>
      </details>
      `
          : ''
      }

      <!-- ۶. امنیت دستگاه -->
      ${secHead(isAdmin ? '۶' : '۵', '🔐', 'امنیت دستگاه')}

      <details class="tool-acc" data-tool-card="account" ${isOpen('account') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔐</span>
            <span>اثر انگشت و اطلاعات کاربر فعلی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${isAuthed ? 'ok' : ''}">${isAuthed ? esc(userEmail) : esc(role.label)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="order-card">
            <div class="order-card-top">
              <div>
                <strong>${esc(actor)}</strong>
                <div class="small muted">${userEmail ? esc(userEmail) : 'کاربر محلی'} · ${esc(role.label)}</div>
              </div>
              <span class="pill ${isAdmin ? 'pill-gold' : 'pill-muted'}">${esc(role.label)}</span>
            </div>
          </div>

          <div class="order-card mt-2">
            <div class="order-card-top">
              <div>
                <strong>👆 ورود با اثر انگشت</strong>
                <div class="small muted">
                  ${
                    androidBio
                      ? bioEnabled
                        ? 'اثر انگشت برای ورود سریع فعال است.'
                        : 'اثر انگشت هنوز فعال نشده است.'
                      : 'در اپلیکیشن اندروید (گوشی‌های دارای اثر انگشت) قابل فعال‌سازی است.'
                  }
                </div>
              </div>
              <button type="button" class="btn btn-sm ${bioEnabled ? 'btn-danger' : 'btn-primary'}" id="db-bio-btn">
                ${androidBio ? (bioEnabled ? 'غیرفعال کردن' : 'فعال کردن') : 'وضعیت اثر انگشت'}
              </button>
            </div>
          </div>

          <div class="tool-btn-grid-2 mt-2">
            ${
              isLocalMode
                ? '<button type="button" class="btn btn-danger btn-lg-eq" id="db-logout-btn">🚪 تغییر کاربر محلی</button>'
                : ''
            }
            ${isAdmin ? '<button type="button" class="btn btn-lg-eq" id="db-go-account-footer">⚙️ تیم و تنظیمات ←</button>' : ''}
          </div>
        </div>
      </details>
    </div>
  `;

  // جابه‌جایی سریع به صفحه «تیم و تنظیمات»، نوار یکپارچه تنظیمات و تنظیمات سرور اپ اندروید
  bindUnifiedSettingsHeaderEvents(root, ctx, 'data', (card) => {
    openDataCards.add(card);
  });
  root.querySelector('#db-nav-account')?.addEventListener('click', () => ctx.navigate('tools'));
  root.querySelector('#db-go-account-footer')?.addEventListener('click', () => ctx.navigate('tools'));
  root.querySelector('#db-android-server-btn')?.addEventListener('click', () => {
    androidBridge?.openServerSettings?.();
  });

  // حفظ وضعیت باز/بسته کارت‌ها
  root.querySelectorAll('details[data-tool-card]').forEach((det) => {
    det.addEventListener('toggle', () => {
      if (det.open) openDataCards.add(det.dataset.toolCard);
      else openDataCards.delete(det.dataset.toolCard);
    });
  });
  if (pendingScrollCard) {
    const targetCard = root.querySelector(`[data-tool-card="${pendingScrollCard}"]`);
    pendingScrollCard = '';
    if (targetCard) {
      if (targetCard.tagName === 'DETAILS') targetCard.open = true;
      requestAnimationFrame(() => targetCard.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }

  // ۲. همگام‌سازی
  root.querySelector('#bk-push-btn')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    showBusy('در حال ارسال به سرور…', b);
    try {
      const res = await getActiveAdapter().push();
      showToast(res.message || 'به سرور ارسال شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در ارسال به سرور: ${err.message}`, 'bad');
    } finally {
      hideBusy(b);
    }
  });

  root.querySelector('#bk-pull-btn')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    showBusy('در حال دریافت از سرور…', b);
    try {
      const res = await getActiveAdapter().pull();
      showToast(res.message || 'اطلاعات از سرور دریافت شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در گرفتن از سرور: ${err.message}`, 'bad');
    } finally {
      hideBusy(b);
    }
  });

  root.querySelector('#bk-pull-full-btn')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    showBusy('در حال دریافت کامل از سرور…', b);
    try {
      const res = await getActiveAdapter().pull({ forceFull: true });
      showToast(res.message || 'دریافت کامل اطلاعات از سرور انجام شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در دریافت کامل از سرور: ${err.message}`, 'bad');
    } finally {
      hideBusy(b);
    }
  });

  root.querySelector('#bk-sync-now-btn')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    showBusy('در حال همگام‌سازی…', b);
    try {
      const adapter = getActiveAdapter();
      if (ctx.store.getState().settings.backendMode === 'rest') {
        if (!sessionStore.isAuthenticated()) {
          showToast('ابتدا از بخش «وضعیت و حساب سرور» در بالا وارد شوید.', 'warn');
          openDataBackupCard('status');
          renderDataBackupView(root, ctx);
          return;
        }
        await adapter.pull();
        const res = await adapter.push();
        showToast(res.message || 'همگام‌سازی کامل انجام شد.', 'ok');
      } else {
        const res = await adapter.push();
        showToast(res.message || 'پشتیبان روی همین دستگاه ذخیره شد.', 'ok');
      }
      ctx.actions.refreshConnectionBadge();
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در همگام‌سازی: ${err.message}`, 'bad');
    } finally {
      hideBusy(b);
    }
  });

  root.querySelector('#bk-test-btn')?.addEventListener('click', async () => {
    const res = await getActiveAdapter().healthCheck();
    showToast(res.message, res.ok ? 'ok' : 'warn');
    ctx.actions.refreshConnectionBadge();
  });

  // ۳. پشتیبان‌گیری
  root.querySelector('#bk-snap-now')?.addEventListener('click', async () => {
    const ok = await ctx.store.saveSnapshot();
    showToast(ok ? 'پشتیبان روی همین دستگاه ذخیره شد.' : 'ذخیره پشتیبان روی دستگاه ممکن نشد.', ok ? 'ok' : 'warn');
    renderDataBackupView(root, ctx);
  });

  const encToggle = root.querySelector('#bk-enc-toggle');
  const encFields = root.querySelector('#bk-enc-fields');
  const encWarn = root.querySelector('#bk-enc-warn');
  encToggle?.addEventListener('change', () => {
    const on = Boolean(encToggle.checked);
    if (encFields) encFields.hidden = !on;
    if (encWarn) encWarn.hidden = on;
    if (!on) {
      const p1 = root.querySelector('#bk-enc-pass');
      const p2 = root.querySelector('#bk-enc-pass2');
      if (p1) p1.value = '';
      if (p2) p2.value = '';
    }
  });

  root.querySelector('#bk-dl-json')?.addEventListener('click', async () => {
    await ctx.store.ensureAllLoaded?.();
    const useEnc = Boolean(root.querySelector('#bk-enc-toggle')?.checked);
    const extras = collectFullBackupExtras();
    if (!useEnc) {
      exportFullBackupJson(ctx.store.getState(), extras);
      showToast('فایل پشتیبان کامل (شامل CRM، متادیتای سفارش‌ها و حسابداری) دانلود شد.', 'ok');
      return;
    }
    const p1El = root.querySelector('#bk-enc-pass');
    const p2El = root.querySelector('#bk-enc-pass2');
    let pass = p1El?.value || '';
    let pass2 = p2El?.value || '';
    if (pass.length < 8) {
      showToast('گذرواژه باید حداقل ۸ نویسه باشد.', 'bad');
      return;
    }
    if (pass !== pass2) {
      showToast('گذرواژه و تکرار آن یکسان نیستند.', 'bad');
      return;
    }
    try {
      const { encryptBackupJson } = await import('../services/backupCrypto.js');
      const payload = buildFullBackupPayload(ctx.store.getState(), extras);
      const envelope = await encryptBackupJson(JSON.stringify(payload, null, 2), pass);
      downloadBlob(
        `emperor-backup-${toJalaliISO().replace(/\//g, '-')}.enc.json`,
        JSON.stringify(envelope, null, 2),
        'application/json;charset=utf-8'
      );
      showToast('فایل پشتیبان کامل رمزگذاری‌شده (.enc.json) دانلود شد.', 'ok');
    } catch (err) {
      showToast(err?.message || 'خطا در رمزگذاری فایل پشتیبان.', 'bad');
    } finally {
      pass = '';
      pass2 = '';
      if (p1El) p1El.value = '';
      if (p2El) p2El.value = '';
    }
  });

  // جایگزینی کامل داده‌ی سرور با فایل اصلاح‌شده (فقط مدیر؛ فرمت فایل خروجی سرور: publicPart/privatePart)
  (() => {
    const fileInput = root.querySelector('#bk-replace-file');
    if (!fileInput) return;
    fileInput.addEventListener(
      'change',
      async (ev) => {
        const file = ev.target.files?.[0];
        fileInput.value = '';
        if (!file) return;
        showToast('فایل خوانده می‌شود…', 'ok');
        try {
          if (file.size > 14 * 1024 * 1024) throw new Error('حجم فایل بیش از ۱۴ مگابایت است.');
          if (!sessionStore.isAuthenticated() || sessionStore.getUser()?.role !== 'admin') {
            throw new Error('فقط مدیر واردشده به سرور می‌تواند این کار را انجام دهد.');
          }
          const parsed = JSON.parse(await file.text());
          showToast('فایل درست است؛ منتظر تأیید…', 'ok');
          const pub = parsed?.publicPart;
          const priv = parsed?.privatePart;
          if (!pub || !Array.isArray(pub.orders) || !priv || !Array.isArray(priv.customers) || !Array.isArray(priv.calls) || !priv.crmData) {
            throw new Error('این فایل، فایل کامل داده‌ی سرور نیست (publicPart/privatePart پیدا نشد).');
          }
          const summary = `سفارش‌ها ${faNumber(pub.orders.length)} · مشتریان ${faNumber(priv.customers.length)} · تماس‌ها ${faNumber(priv.calls.length)}`;
          openRestoreConfirmDialog({
            title: 'جایگزینی کامل داده‌ی سرور',
            message: `همه‌ی داده‌ی فعلی سرور با این فایل عوض می‌شود (${summary}). یک پشتیبان روی همین دستگاه هم ذخیره می‌شود. ادامه می‌دهید؟`,
            confirmLabel: 'بله، جایگزین کن',
            onConfirm: async () => {
              try {
                const adapter = getActiveAdapter();
                const cleanBase = String(adapter?.baseUrl || ctx.store.getState().settings.domesticBaseUrl || '/api/v1').replace(/\/+$/, '');
                const headers = {
                  Authorization: `Bearer ${sessionStore.getToken()}`,
                  'Content-Type': 'application/json',
                  'X-Requested-With': 'EmperorLeatherApp',
                };
                showToast('در حال ارسال به سرور؛ صبر کنید…', 'ok');
                await ctx.store.saveSnapshot('pre-server-replace');
                const cur = await fetch(`${cleanBase}/sync/snapshot?sections=orders`, { headers });
                if (!cur.ok) throw new Error(`خواندن نسخه‌ی سرور ناموفق بود (HTTP ${cur.status}).`);
                const expectedRev = Number((await cur.json())?.rev) || 1;
                const put = await fetch(`${cleanBase}/sync/snapshot`, {
                  method: 'PUT',
                  headers,
                  body: JSON.stringify({ reset: true, expectedRev, publicPart: pub, privatePart: priv }),
                });
                const pb = await put.json().catch(() => ({}));
                if (!put.ok) throw new Error(pb?.error || `جایگزینی ناموفق بود (HTTP ${put.status}).`);
                // داده‌ی قدیمیِ همین دستگاه پاک می‌شود تا با داده‌ی تازه قاطی نشود
                ctx.store.update(
                  (st) => {
                    st.orders = [];
                    st.parcels = [];
                    st.linkOrders = [];
                    st.customers = [];
                    st.calls = [];
                    st.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
                  },
                  'پاک‌سازی داده‌ی محلی پس از جایگزینی سرور',
                  ['orders', 'parcels', 'linkOrders', 'customers', 'calls', 'legacyArchive']
                );
                crmRepo.importSnapshot({ crm: {}, rem: [], cx: {}, om: {}, cd: {}, codes: { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 }, pbxCalls: [] }, { merge: false });
                ordersMetaRepo.importSnapshot({ notes: {}, flags: {}, edits: {}, om: {}, pk: {}, codes: { orderCodes: {}, nextOc: 1001 } }, { merge: false });
                await ctx.store.flushPersistence?.();
                await adapter.pull({ forceFull: true });
                showToast('داده‌ی سرور با فایل اصلاح‌شده جایگزین شد.', 'ok');
                renderDataBackupView(root, ctx);
              } catch (err) {
                showToast(err.message, 'bad');
              }
            },
          });
        } catch (err) {
          showToast(err.message, 'bad');
        }
      },
    );
  })();

  const proceedRestoreParsedBackup = (rawJsonText, fileName) => {
    const parsed = parseBackupJson(rawJsonText);
    const { crmData, ordersMeta, accountingData, backupMeta: _bm, ...stateData } = parsed;
    const ordCnt = Array.isArray(parsed.orders) ? parsed.orders.length : 0;
    const cusCnt = Array.isArray(parsed.customers) ? parsed.customers.length : 0;
    const callCnt = Array.isArray(parsed.calls) ? parsed.calls.length : 0;
    const extraParts = [];
    if (crmData) extraParts.push('CRM');
    if (ordersMeta) extraParts.push('متادیتای سفارش‌ها');
    if (accountingData) extraParts.push('حسابداری');
    const crmFlag = extraParts.length ? `شامل ${extraParts.join('، ')}` : 'بدون بخش‌های تکمیلی (داده‌های فعلی حفظ می‌شوند)';
    openRestoreConfirmDialog({
      title: 'تأیید بازگردانی پشتیبان کامل',
      message: `محتوای فایل ${fileName}: ${faNumber(ordCnt)} سفارش، ${faNumber(cusCnt)} مشتری، ${faNumber(callCnt)} تماس (${crmFlag}). پیش از بازگردانی، یک نسخه snapshot روی دستگاه ذخیره می‌شود. ادامه می‌دهید؟`,
      confirmLabel: '♻️ بازگردانی قطعی',
      async onConfirm() {
        try {
          await ctx.store.saveSnapshot('pre-restore', collectFullBackupExtras());
          ctx.store.replaceAll(stateData, `بازیابی پشتیبان از فایل ${fileName}`);
          // Older backups do not contain these optional sections; in that case
          // retain the current local CRM/accounting metadata instead of wiping it.
          if (crmData) crmRepo.importSnapshot(crmData, { merge: false });
          if (ordersMeta) ordersMetaRepo.importSnapshot(ordersMeta, { merge: false });
          if (accountingData) accRepo.importSnapshot(accountingData);
          showToast('پشتیبان با موفقیت بازگردانی شد.', 'ok');
          renderDataBackupView(root, ctx);
        } catch (err) {
          showToast(err?.message || 'خطا در بازیابی پشتیبان.', 'bad');
        }
      },
    });
  };

  root.querySelector('#bk-up-json')?.addEventListener('click', () => {
    const fileInput = document.getElementById('global-file-json');
    if (!fileInput) return;
    fileInput.addEventListener(
      'change',
      async (ev) => {
        const file = ev.target.files?.[0];
        fileInput.value = '';
        if (!file) return;
        if (file.size > 25 * 1024 * 1024) {
          showToast('حجم فایل پشتیبان نباید بیش از ۲۵ مگابایت باشد.', 'bad');
          return;
        }
        try {
          const text = await file.text();
          let peek = null;
          try { peek = JSON.parse(text); } catch { peek = null; }
          if (peek && typeof peek === 'object' && peek.format === 'emperor-enc-full-backup') {
            openDialog({
              title: 'رمزگشایی فایل پشتیبان',
              html: `
                <form id="bk-dec-form" class="view-container gap-sm">
                  <p class="small muted">این فایل با گذرواژه قفل شده است. برای مشاهده پیش‌نمایش و بازگردانی، گذرواژه را وارد کنید.</p>
                  <div class="field">
                    <label for="bk-dec-pass">گذرواژه پشتیبان</label>
                    <input class="input ltr" id="bk-dec-pass" type="password" autocomplete="current-password" required />
                  </div>
                  <p class="small bad" id="bk-dec-err" hidden></p>
                  <div class="tool-btn-grid-2">
                    <button type="button" class="btn btn-lg-eq" id="bk-dec-cancel">انصراف</button>
                    <button type="submit" class="btn btn-primary btn-lg-eq" id="bk-dec-ok">🔓 بازگشایی</button>
                  </div>
                </form>
              `,
              onMount(body, close) {
                const inp = body.querySelector('#bk-dec-pass');
                const errEl = body.querySelector('#bk-dec-err');
                const okBtn = body.querySelector('#bk-dec-ok');
                inp?.focus();
                body.querySelector('#bk-dec-cancel')?.addEventListener('click', () => {
                  if (inp) inp.value = '';
                  close();
                });
                body.querySelector('#bk-dec-form')?.addEventListener('submit', async (fe) => {
                  fe.preventDefault();
                  let pass = inp?.value || '';
                  if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
                  if (okBtn) okBtn.disabled = true;
                  try {
                    const { decryptBackupJson } = await import('../services/backupCrypto.js');
                    const plainText = await decryptBackupJson(peek, pass);
                    pass = '';
                    if (inp) inp.value = '';
                    close();
                    proceedRestoreParsedBackup(plainText, file.name);
                  } catch (err) {
                    pass = '';
                    if (inp) inp.value = '';
                    if (errEl) {
                      errEl.textContent = err?.message || 'گذرواژه اشتباه است یا فایل آسیب دیده است.';
                      errEl.hidden = false;
                    }
                  } finally {
                    pass = '';
                    if (inp) inp.value = '';
                    if (okBtn) okBtn.disabled = false;
                  }
                });
              },
            });
            return;
          }
          proceedRestoreParsedBackup(text, file.name);
        } catch (err) {
          showToast(err.message, 'bad');
        }
      },
      { once: true }
    );
    fileInput.click();
  });

  root.querySelector('#acc-export-bk')?.addEventListener('click', async () => {
    try {
      const pass = root.querySelector('#bk-pass')?.value || '';
      const json = await BackupCrypto.createSignedBackup(accRepo.exportSnapshot(), pass);
      downloadBlob(`emperor-accounting-backup-${toJalaliISO().replace(/\//g, '-')}.json`, json, 'application/json;charset=utf-8');
      showToast(pass ? 'پشتیبان مالی امضادار و رمزگذاری‌شده آماده شد.' : 'پشتیبان مالی امضادار آماده شد.', 'ok');
    } catch (err) {
      showToast(err.message, 'bad');
    }
  });

  root.querySelector('#acc-import-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      showToast('حجم فایل پشتیبان مالی نباید بیش از ۲۰ مگابایت باشد.', 'bad');
      ev.target.value = '';
      return;
    }
    try {
      const raw = await file.text();
      const pass = root.querySelector('#bk-pass')?.value || '';
      const verified = await BackupCrypto.verifyAndParseBackup(raw, pass);
      const p = verified.preview;
      openRestoreConfirmDialog({
        title: 'تأیید بازگردانی پشتیبان مالی',
        message: `صحت و امضای فایل تأیید شد. محتوای فایل: ${faNumber(p.orderFinCount)} سفارش مالی، ${faNumber(p.expensesCount)} هزینه، ${faNumber(p.suppliersCount)} تأمین‌کننده، ${faNumber(p.chequesCount)} چک. بازگردانی انجام شود؟`,
        confirmLabel: '♻️ بازگردانی قطعی',
        onConfirm() {
          accRepo.replaceFromVerifiedBackup(verified.data, actor);
          showToast('پشتیبان مالی با موفقیت بازگردانی شد.', 'ok');
        },
      });
    } catch (err) {
      showToast(err.message, 'bad');
    }
    ev.target.value = '';
  });

  root.querySelectorAll('[data-snap-restore]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await ctx.store.restoreSnapshot(btn.dataset.snapRestore, {
        onExtra(extra) {
          if (extra?.crmData) crmRepo.importSnapshot(extra.crmData, { merge: false });
          if (extra?.ordersMeta) ordersMetaRepo.importSnapshot(extra.ordersMeta, { merge: false });
        },
      });
      showToast(ok ? 'پشتیبان ذخیره‌شده با موفقیت بازگردانی شد.' : 'بازگردانی ناموفق بود.', ok ? 'ok' : 'bad');
    });
  });

  root.querySelectorAll('[data-rest-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restOrd;
      const now = Date.now();
      ordersMetaRepo.setArchived(id, false, state.settings.operatorName);
      ctx.store.update((s) => {
        const o = s.orders.find((x) => x.id === id);
        if (o) {
          o.archived = false;
          o.restoredAt = now;
          o.updatedAt = now;
        }
      }, 'بازگردانی سفارش از بایگانی', ['orders']);
      showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-rest-cus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restCus;
      const now = Date.now();
      ctx.store.update((s) => {
        const c = s.customers.find((x) => x.id === id);
        if (c) {
          c.archived = false;
          c.restoredAt = now;
          c.updatedAt = now;
        }
      }, 'بازگردانی مشتری از بایگانی', ['customers']);
      showToast('مشتری از بایگانی بازگردانی شد.', 'ok');
    });
  });

  // بک‌آپ‌های سرور (فقط مدیر)
  root.querySelector('#bk-server-backup')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.createServerBackup) {
        showToast('بک‌آپ سرور فقط در حالت متصل به سرور در دسترس است.', 'warn');
        return;
      }
      const pass = (root.querySelector('#bk-srv-pass')?.value || '').trim();
      const res = await adapter.createServerBackup({ encrypt: Boolean(pass), passphrase: pass });
      const passInput = root.querySelector('#bk-srv-pass');
      if (passInput) passInput.value = '';
      showToast(res.message || 'بک‌آپ روی سرور ذخیره شد.', 'ok');
      if (adapter.listServerBackups) {
        serverBackupsMeta = await adapter.listServerBackups();
        renderDataBackupView(root, ctx);
      }
    } catch (err) {
      showToast(`خطا در بک‌آپ سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#bk-srv-list-btn')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.listServerBackups) return;
      serverBackupsMeta = await adapter.listServerBackups();
      showToast(`${faNumber((serverBackupsMeta.backups || []).length)} فایل بک‌آپ روی سرور یافت شد.`, 'ok');
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در دریافت فهرست بک‌آپ‌های سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#bk-srv-cleanup-btn')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.cleanupServerBackups) return;
      const res = await adapter.cleanupServerBackups();
      showToast(
        res.removedCount > 0
          ? `${faNumber(res.removedCount)} بک‌آپ قدیمی سرور پاک‌سازی شد (${formatFileSizeFa(res.freedBytes)} آزاد شد).`
          : 'بک‌آپ قدیمی بیش از ۳۰ روز روی سرور یافت نشد.',
        'ok'
      );
      if (adapter.listServerBackups) {
        serverBackupsMeta = await adapter.listServerBackups();
        renderDataBackupView(root, ctx);
      }
    } catch (err) {
      showToast(`خطا در پاک‌سازی سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelectorAll('[data-srv-bk-dl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fileName = btn.dataset.srvBkDl;
      if (!fileName) return;
      try {
        const adapter = getActiveAdapter();
        const content = await adapter.downloadServerBackup(fileName);
        downloadBlob(fileName, content, 'application/json;charset=utf-8');
        showToast(`فایل ${fileName} دانلود شد.`, 'ok');
      } catch (err) {
        showToast(`خطا در دانلود بک‌آپ سرور: ${err.message}`, 'bad');
      }
    });
  });

  // ۴. وارد/صادر کردن داده (JSON / اکسل / CRM / پاک‌سازی امن)
  root.querySelector('#db-import-excel')?.addEventListener('click', () => {
    ctx.actions.openExcelImport?.();
  });
  root.querySelector('#db-export-orders-csv')?.addEventListener('click', async () => {
    await ctx.store.ensureAllLoaded?.();
    exportOrdersToCsv(ctx.store.getState().orders.filter((o) => !o.archived));
    showToast('فایل اکسل سفارش‌ها دانلود شد.', 'ok');
  });
  root.querySelector('#db-export-customers-csv')?.addEventListener('click', async () => {
    await ctx.store.ensureAllLoaded?.();
    const profiles = buildAllCustomerProfiles(ctx.store.getState());
    exportCrm18Csv(profiles);
    showToast('فایل اکسل مشتری‌ها دانلود شد.', 'ok');
  });
  root.querySelector('#db-import-crm-btn')?.addEventListener('click', () => {
    ctx.actions.openCrmImportTab?.();
  });

  const updateMigrationProgressUi = (info) => {
    migrationProgress = info;
    const box = root.querySelector('#legacy-mig-progress');
    if (box) box.hidden = false;
    const lbl = root.querySelector('#legacy-mig-progress-label');
    if (lbl && info?.label) lbl.textContent = info.label;
    const pctEl = root.querySelector('#legacy-mig-progress-pct');
    const pct = Math.max(0, Math.min(100, Number(info?.pct) || 0));
    if (pctEl) pctEl.textContent = `${faNumber(pct)}٪`;
    const bar = root.querySelector('#legacy-mig-progress-bar');
    if (bar) bar.value = pct;
  };

  const migInput = root.querySelector('#legacy-mig-file');
  root.querySelector('#legacy-mig-pick')?.addEventListener('click', () => {
    if (migrationBusy) return;
    migInput?.click();
  });

  migInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    migInput.value = '';
    if (!file || migrationBusy) return;
    if (file.size > 30 * 1024 * 1024) {
      showToast('حجم فایل پشتیبان نباید بیش از ۳۰ مگابایت باشد.', 'bad');
      return;
    }
    migrationBusy = true;
    lastMigrationReport = null;
    pendingMigrationPreview = null;
    pendingMigrationFileName = file.name;
    pendingMigrationFileSize = file.size;
    migrationProgress = { label: 'در حال خواندن فایل پشتیبان...', pct: 2 };
    openDataCards.add('migration');
    renderDataBackupView(root, ctx);

    try {
      const text = await file.text();
      pendingMigrationPreview = await previewLegacyBackupMigrationAsync(text, ctx.store.getState(), {
        onProgress: updateMigrationProgressUi,
      });
    } catch (err) {
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      showToast(err.message || 'خطا در خواندن فایل پشتیبان.', 'bad');
    } finally {
      migrationBusy = false;
      migrationProgress = null;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#legacy-mig-cancel')?.addEventListener('click', () => {
    if (migrationBusy) return;
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    pendingMigrationFileSize = 0;
    renderDataBackupView(root, ctx);
  });

  root.querySelector('#legacy-mig-commit')?.addEventListener('click', async () => {
    if (!pendingMigrationPreview || migrationBusy) return;
    const previewToCommit = pendingMigrationPreview;
    const fileNameToCommit = pendingMigrationFileName;
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    pendingMigrationFileSize = 0;
    migrationBusy = true;
    migrationProgress = { label: 'در حال آماده‌سازی ورود اطلاعات...', pct: 3 };
    openDataCards.add('migration');
    renderDataBackupView(root, ctx);

    try {
      const curSettings = ctx.store.getState().settings || {};
      const canAutoPush = curSettings.backendMode === 'rest' && sessionStore.isAuthenticated();
      const res = await commitLegacyBackupMigration(previewToCommit, ctx, {
        onProgress: updateMigrationProgressUi,
        fileName: fileNameToCommit,
        autoPush: canAutoPush,
        pushFn: canAutoPush ? () => getActiveAdapter().push(3, { forceFull: true }) : null,
      });
      freshStartNotice = false;
      lastMigrationReport = res;
      const pushNote = res.pushStatus?.attempted
        ? res.pushStatus.ok
          ? ' · ✅ ارسال شد.'
          : ` · ⚠️ خطا در ارسال به سرور: ${res.pushStatus.message}`
        : '';
      showToast(
        `بارگذاری کامل شد: ${faNumber(res.verification?.totalOrders ?? res.importedOrders)} سفارش${pushNote}`,
        res.pushStatus?.attempted && !res.pushStatus.ok ? 'warn' : 'ok'
      );
    } catch (err) {
      showToast(err.message || 'خطا در وارد کردن اطلاعات.', 'bad');
    } finally {
      migrationBusy = false;
      migrationProgress = null;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#legacy-mig-retry-push')?.addEventListener('click', async () => {
    if (!lastMigrationReport || migrationBusy) return;
    migrationBusy = true;
    migrationProgress = { label: 'در حال ارسال فشرده به سرور...', pct: 70 };
    renderDataBackupView(root, ctx);
    try {
      const pRes = await getActiveAdapter().push(3, { forceFull: true });
      lastMigrationReport = {
        ...lastMigrationReport,
        pushStatus: {
          attempted: true,
          ok: Boolean(pRes?.ok !== false),
          skipped: false,
          message: pRes?.message || 'داده‌ها با موفقیت به سرور ارسال شد.',
        },
      };
      showToast('✅ ارسال شد.', 'ok');
    } catch (err) {
      lastMigrationReport = {
        ...lastMigrationReport,
        pushStatus: {
          attempted: true,
          ok: false,
          skipped: false,
          message: err?.message || 'خطا در ارسال به سرور',
        },
      };
      showToast(`خطا در ارسال به سرور: ${err.message}`, 'bad');
    } finally {
      migrationBusy = false;
      migrationProgress = null;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#legacy-mig-rollback')?.addEventListener('click', async () => {
    if (migrationBusy) return;
    const ok = await rollbackLegacyBackupMigration(ctx);
    if (ok) {
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      lastMigrationReport = null;
    }
    showToast(
      ok ? 'تمام اطلاعات به وضعیت قبل از ورود برگشت داده شد.' : 'نسخه برگشت یافت نشد.',
      ok ? 'ok' : 'warn'
    );
    renderDataBackupView(root, ctx);
  });

  root.querySelector('#legacy-mig-dl-rejected')?.addEventListener('click', () => {
    const items =
      pendingMigrationPreview?.notImported ||
      pendingMigrationPreview?.rejected ||
      lastMigrationReport?.notImported ||
      lastMigrationReport?.rejected ||
      [];
    if (!items.length) return;
    downloadBlob(
      `emperor-migration-not-imported-${Date.now()}.json`,
      JSON.stringify({ count: items.length, items }, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('فهرست موارد واردنشده دانلود شد.', 'ok');
  });

  root.querySelector('#legacy-mig-dl-report')?.addEventListener('click', () => {
    if (!lastMigrationReport) return;
    downloadBlob(
      `emperor-migration-report-${Date.now()}.json`,
      JSON.stringify(lastMigrationReport, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('گزارش کامل دانلود شد.', 'ok');
  });

  root.querySelector('#legacy-mig-clear-report')?.addEventListener('click', () => {
    lastMigrationReport = null;
    renderDataBackupView(root, ctx);
  });

  // پاک‌سازی امن داده‌های اضافی
  root.querySelector('#hygiene-scan-btn')?.addEventListener('click', async () => {
    if (hygieneBusy) return;
    hygieneBusy = true;
    openDataCards.add('hygiene');
    try {
      hygienePreview = await previewSafeDataCleanup({ store: ctx.store, ordersMetaRepo, crmRepo });
      lastHygieneReport = null;
      showToast(
        hygienePreview.hasCleanableItems
          ? `بررسی کامل شد: ${faNumber(hygienePreview.totalRemovableCount)} مورد کم‌ریسک قابل پاک‌سازی است.`
          : 'حافظه تمیز است و مورد اضافه کم‌ریسکی یافت نشد.',
        'ok'
      );
    } catch (err) {
      showToast(err.message || 'خطا در بررسی حافظه.', 'bad');
    } finally {
      hygieneBusy = false;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#hygiene-cancel-btn')?.addEventListener('click', () => {
    hygienePreview = null;
    renderDataBackupView(root, ctx);
  });

  root.querySelector('#hygiene-commit-btn')?.addEventListener('click', async () => {
    if (hygieneBusy || !hygienePreview?.hasCleanableItems) return;
    hygieneBusy = true;
    const shouldDownload = Boolean(root.querySelector('#hygiene-dl-backup')?.checked);
    openDataCards.add('hygiene');
    try {
      const report = await commitSafeDataCleanup(
        { store: ctx.store, ordersMetaRepo, crmRepo },
        {
          downloadBackup: shouldDownload,
          exportBackupFn: (backupState) => exportFullBackupJson(backupState, {
            crmData: crmRepo.exportSnapshot(),
            ordersMeta: ordersMetaRepo.exportSnapshot(),
          }),
        }
      );
      hygienePreview = null;
      lastHygieneReport = report;
      showToast(`پشتیبان ذخیره شد و ${formatFileSizeFa(report.totalFreedBytes)} آزاد شد.`, 'ok');
    } catch (err) {
      showToast(err.message || 'خطا در پاک‌سازی امن.', 'bad');
    } finally {
      hygieneBusy = false;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#hygiene-rollback-btn')?.addEventListener('click', async () => {
    if (hygieneBusy) return;
    hygieneBusy = true;
    try {
      const ok = await rollbackSafeDataCleanup({ store: ctx.store, crmRepo, ordersMetaRepo });
      if (ok) {
        hygienePreview = null;
        lastHygieneReport = null;
      }
      showToast(ok ? 'اطلاعات به قبل از پاک‌سازی برگشت.' : 'نسخه برگشت یافت نشد.', ok ? 'ok' : 'warn');
    } finally {
      hygieneBusy = false;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#hygiene-clear-report')?.addEventListener('click', () => {
    lastHygieneReport = null;
    renderDataBackupView(root, ctx);
  });

  // ۵. پیشرفته (فقط مدیر): آدرس سرور، Supabase، پاک‌سازی کامل و بارگذاری تازه
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    const grp = root.querySelector('#grp-rest-url');
    if (grp) grp.hidden = val !== 'rest';
  });

  root.querySelector('#bk-fill-weblines')?.addEventListener('click', () => {
    const inp = root.querySelector('#bk-rest-url');
    const grp = root.querySelector('#grp-rest-url');
    if (modeSel) modeSel.value = 'rest';
    if (grp) grp.hidden = false;
    if (inp) {
      inp.value = APP_CONFIG.domesticServer?.defaultApiBaseUrl || 'https://emperor-leather.weblines.ir/api/v1';
    }
  });

  root.querySelector('#bk-fill-self')?.addEventListener('click', () => {
    const inp = root.querySelector('#bk-rest-url');
    if (inp) inp.value = '/api/v1';
  });

  root.querySelector('#backend-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    ctx.store.update((s) => {
      s.settings.backendMode = modeSel.value === 'rest' ? 'rest' : 'local';
      s.settings.domesticBaseUrl = cleanText(root.querySelector('#bk-rest-url')?.value || '', 200) || '/api/v1';
    }, `تغییر محل ذخیره به ${modeSel.value === 'rest' ? 'سرور فروشگاه' : 'محلی'}`);
    showToast('تنظیمات سرور ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderDataBackupView(root, ctx);
  });

  root.querySelector('#bk-supabase-btn')?.addEventListener('click', () => {
    ctx.actions.openSupabaseSync?.();
  });

  root.querySelector('#tools-full-reset-btn')?.addEventListener('click', async () => {
    if (!isAdmin) return;
    try {
      const { downloadPreResetBackup, isValidWipeConfirmation, executeFullWipe } = await import(
        '../core/fullReset.js'
      );

      // مرحله ۱: دانلود خودکار فایل پشتیبان JSON از همه داده‌های فعلی
      const bk = await downloadPreResetBackup(ctx.store);
      showToast(`فایل پشتیبان فعلی دانلود شد (${bk.fileName}).`, 'ok');

      const curSettings = ctx.store.getState().settings || {};
      const willWipeServer =
        curSettings.backendMode === 'rest' &&
        sessionStore.isAuthenticated() &&
        sessionStore.getUser()?.role === 'admin';

      // مرحله ۲: پیام تأیید دو مرحله‌ای با تایپ کلمه «پاک»
      openDialog({
        title: 'پاک‌سازی کامل و بارگذاری تازه',
        html: `
          <div id="wipe-step-1" class="view-container gap-sm">
            <div class="order-card">
              <span class="pill pill-ok">✓ مرحله ۱ انجام شد: فایل پشتیبان دانلود شد (آزمایش بازیابی نشده)</span>
              <p class="small mt-2">
                همهٔ داده‌های این دستگاه شامل <strong>سفارش‌ها، ارسال‌ها، مشتری‌ها، تماس‌ها، یادآورها و کدها</strong> پاک می‌شوند.
              </p>
              <p class="small muted mt-1">
                ${
                  willWipeServer
                    ? 'ابتدا پاک‌سازی سرور بررسی و اجرا می‌شود؛ تا وقتی سرور آن را تأیید نکند، دادهٔ این دستگاه دست‌نخورده می‌ماند. (عملیات مخرب سرور به‌صورت پیش‌فرض قفل است مگر مالک مجوز ALLOW_SNAPSHOT_RESET را فعال کند.)'
                    : 'این عملیات فقط داده‌های همین دستگاه را پاک می‌کند و جایگزین پاک‌سازی کامل سرور نیست.'
                }
              </p>
            </div>
            <div class="tool-btn-grid-2">
              <button type="button" class="btn btn-lg-eq" id="wipe-cancel-1">انصراف</button>
              <button type="button" class="btn btn-danger btn-lg-eq" id="wipe-next-btn">ادامه به مرحله ۲ ←</button>
            </div>
          </div>

          <div id="wipe-step-2" class="view-container gap-sm" hidden>
            <p class="small">
              <strong>تأیید نهایی (مرحله ۲ از ۲):</strong> برای پاک شدن همهٔ اطلاعات و رفتن به صفحهٔ «وارد کردن فایل پشتیبان»، کلمهٔ <strong>پاک</strong> را دقیقاً در کادر زیر بنویسید:
            </p>
            <div class="field">
              <label for="wipe-confirm-input">کلمهٔ تأیید</label>
              <input type="text" class="input" id="wipe-confirm-input" placeholder="پاک" autocomplete="off" />
            </div>
            <div class="tool-btn-grid-2">
              <button type="button" class="btn btn-lg-eq" id="wipe-back-btn">بازگشت</button>
              <button type="button" class="btn btn-danger btn-lg-eq" id="wipe-exec-btn" disabled>تأیید و پاک‌سازی کامل</button>
            </div>
          </div>
        `,
        onMount(body, close) {
          const step1 = body.querySelector('#wipe-step-1');
          const step2 = body.querySelector('#wipe-step-2');
          const input = body.querySelector('#wipe-confirm-input');
          const execBtn = body.querySelector('#wipe-exec-btn');

          body.querySelector('#wipe-cancel-1')?.addEventListener('click', close);
          body.querySelector('#wipe-next-btn')?.addEventListener('click', () => {
            if (step1) step1.hidden = true;
            if (step2) step2.hidden = false;
            input?.focus();
          });
          body.querySelector('#wipe-back-btn')?.addEventListener('click', () => {
            if (step2) step2.hidden = true;
            if (step1) step1.hidden = false;
          });
          input?.addEventListener('input', () => {
            if (execBtn) execBtn.disabled = !isValidWipeConfirmation(input.value);
          });
          execBtn?.addEventListener('click', async () => {
            if (!isValidWipeConfirmation(input?.value || '')) return;
            execBtn.disabled = true;
            execBtn.textContent = 'در حال پاک‌سازی...';
            try {
              const res = await executeFullWipe({
                storeInstance: ctx.store,
                adapter: getActiveAdapter(),
              });
              if (!res || res.ok === false) {
                execBtn.disabled = false;
                execBtn.textContent = 'تأیید و پاک‌سازی کامل';
                showToast(`پاک‌سازی متوقف شد و داده‌های این دستگاه دست‌نخورده ماند: ${res?.serverWipe?.message || 'عملیات روی سرور مجاز نبود.'}`, 'bad');
                return;
              }
              close();
              ctx.actions.refreshConnectionBadge?.();
              if (res.serverWipe.attempted && res.serverWipe.ok) {
                showToast('همهٔ داده‌های دستگاه و سرور پاک شد. حالا فایل پشتیبان را انتخاب کنید.', 'ok');
              } else {
                showToast('همهٔ داده‌های محلی پاک شد. حالا فایل پشتیبان را انتخاب کنید.', 'ok');
              }
              openDataBackupCard('migration', { freshStart: true });
              renderDataBackupView(root, ctx);
            } catch (err) {
              execBtn.disabled = false;
              execBtn.textContent = 'تأیید و پاک‌سازی کامل';
              showToast(`خطا در پاک‌سازی کامل: ${err.message}`, 'bad');
            }
          });
        },
      });
    } catch (err) {
      showToast(`خطا در شروع پاک‌سازی کامل: ${err.message}`, 'bad');
    }
  });

  // ۶. حساب کاربری: اثر انگشت، ورود و خروج
  root.querySelector('#db-bio-btn')?.addEventListener('click', () => {
    if (!androidBio) {
      showToast('اثر انگشت روی گوشی‌های اندروید هنگام ورود به برنامه فعال می‌شود.', 'ok');
      return;
    }
    if (bioEnabled) {
      androidBio.biometricDisable?.();
      showToast('ورود با اثر انگشت غیرفعال شد.', 'ok');
      renderDataBackupView(root, ctx);
    } else {
      showToast('برای فعال‌سازی اثر انگشت، یک بار خارج شده و با رمز وارد شوید تا گزینهٔ اثر انگشت نمایش داده شود.', 'ok');
    }
  });

  root.querySelector('#db-login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = root.querySelector('#db-login-email')?.value.trim();
    const pass = root.querySelector('#db-login-pass')?.value;
    if (!email || !pass) return;
    try {
      await getActiveAdapter().login(email, pass);
      showToast('ورود به حساب سرور انجام شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`ورود ناموفق: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#db-logout-btn')?.addEventListener('click', () => {
    if (sessionStore.isAuthenticated() || ctx.store.getState().settings.backendMode === 'rest') {
      logoutAndReload();
    } else {
      ctx.actions.openToolsSection('role');
      showToast('در حالت محلی، نام و نقش شما از «تیم و تنظیمات» تغییر می‌کند.', 'ok');
    }
  });
}
