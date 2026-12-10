/**
 * ماژول یکپارچه «💾 داده و پشتیبان»
 *
 * تمام امکانات مربوط به اتصال، همگام‌سازی، پشتیبان‌گیری، بازیابی، بایگانی،
 * انتقال از نسخه قدیمی و تنظیمات پیشرفته سرور فقط در این صفحه متمرکز است:
 *
 * (الف) وضعیت اتصال و همگام‌سازی
 * (ب) پشتیبان‌گیری، بازیابی و بایگانی (پشتیبان کامل، پشتیبان امضادار مالی، پشتیبان‌های ذخیره‌شده، بایگانی)
 * (ج) انتقال از نسخه قدیمی
 * (د) تنظیمات پیشرفته سرور
 */

import { esc, cleanText, hasPermission, sessionStore } from '../core/security.js';
import { faNumber, formatToman, displayJalali, toJalaliISO } from '../core/jalali.js';
import {
  ordersMetaRepo,
  previewLegacyBackupMigrationAsync,
  commitLegacyBackupMigration,
  rollbackLegacyBackupMigration,
} from '../core/ordersEngine.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo, BackupCrypto } from '../core/accountingEngine.js';
import { downloadBlob, exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';
import {
  previewSafeDataCleanup,
  commitSafeDataCleanup,
  rollbackSafeDataCleanup,
  PRE_CLEANUP_SNAPSHOT_KEY,
} from '../core/dataHygiene.js';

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

const openDataCards = new Set(['sync']);
let pendingScrollCard = '';

export function openDataBackupCard(cardKey) {
  if (!cardKey) return;
  openDataCards.clear();
  openDataCards.add(cardKey);
  pendingScrollCard = cardKey;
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

function buildMigrationPreviewRowsHtml(preview) {
  const cats = preview?.categories || {};
  const crmParts = cats.crmData?.parts || {};
  const bucketNames = (cats.unmapped?.buckets || []).map((b) => b.key).join('، ');
  const list = [
    { label: 'سفارش‌ها', s: cats.orders },
    { label: 'مرسوله‌های پستی', s: cats.ships },
    { label: 'تماس‌های پیگیری', s: cats.calls },
    { label: 'تولد مشتریان (CRM)', s: crmParts.crm },
    { label: 'پروفایل دستی مشتریان', s: crmParts.cx },
    { label: 'سلیقه و پرسشنامه مشتریان', s: crmParts.cd },
    { label: 'یادآوری‌های تماس', s: crmParts.rem },
    { label: 'یادداشت و برچسب سفارش‌ها', s: crmParts.om },
    { label: 'کدهای ثابت مشتریان', s: crmParts.codes },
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
          <td>${faNumber(dupCount)}</td>
          <td>${rejCount > 0 ? `<span class="pill pill-danger">${faNumber(rejCount)}</span>` : faNumber(0)}</td>
        </tr>`;
    })
    .join('');
}

function buildNotImportedListHtml(notImported, downloadBtnId = '', openByDefault = true) {
  const items = Array.isArray(notImported) ? notImported : [];
  if (!items.length) {
    return '<p class="small ok mt-2">✓ همه اطلاعات فایل آماده انتقال هستند و هیچ موردی حذف نمی‌شود.</p>';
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
  const userEmail = sessUser?.email || '';
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const totalArchived = archivedOrders.length + archivedCustomers.length;
  const preMigrationSnap = snapshots.find((s) => s.key === 'snap_pre-legacy-migration');
  const preCleanupSnap = snapshots.find((s) => s.key === PRE_CLEANUP_SNAPSHOT_KEY);

  const isLocalMode = state.settings.backendMode !== 'rest';
  const connStatusTone = isLocalMode || isAuthed ? 'ok' : 'warn';
  const connStatusLabel = isLocalMode ? 'ذخیره روی دستگاه' : isAuthed ? 'متصل به سرور' : 'نیاز به ورود';

  const isOpen = (key) => openDataCards.has(key);

  const secHead = (badge, icon, title) => `
    <div class="tools-sec-head">
      <span class="old-cat-gem" aria-hidden="true">◆</span>
      <span class="pill pill-muted">${esc(badge)}</span>
      <span aria-hidden="true">${icon}</span>
      <span>${esc(title)}</span>
      <span class="old-cat-line" aria-hidden="true"></span>
    </div>
  `;

  root.innerHTML = `
    <div class="ws-link-strip" role="navigation" aria-label="بخش‌های سیستم">
      <span class="ws-link-pill is-active">💾 داده و پشتیبان</span>
      <button type="button" class="ws-link-pill" id="db-nav-account">🔐 حساب و دسترسی‌ها</button>
    </div>

    <div class="tools-stack">
      <!-- (الف) وضعیت اتصال و همگام‌سازی -->
      ${secHead('الف', '🔄', 'وضعیت اتصال و همگام‌سازی')}

      <details class="tool-acc" data-tool-card="sync" ${isOpen('sync') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">☁️</span>
            <span>همگام‌سازی دستگاه‌ها و Supabase</span>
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
          <div class="order-card">
            <div class="order-card-top">
              <div>
                <strong>${isLocalMode ? 'حالت ذخیره روی همین دستگاه' : 'متصل به سرور فروشگاه (چند دستگاه)'}</strong>
                <div class="small muted mt-1">
                  ${
                    isLocalMode
                      ? 'اطلاعات روی همین دستگاه نگهداری می‌شود. برای اتصال به سرور از بخش «تنظیمات پیشرفته سرور» در پایین استفاده کنید.'
                      : isAuthed
                        ? `واردشده با حساب: ${esc(userEmail)} · تغییرات دستگاه‌ها به‌صورت ایمن با هم ادغام می‌شود.`
                        : 'برای ارسال و دریافت اطلاعات با سرور، ابتدا وارد حساب خود شوید.'
                  }
                </div>
              </div>
              ${
                !isLocalMode && !isAuthed
                  ? '<button type="button" class="btn btn-gold btn-sm" id="db-go-login">ورود به حساب ←</button>'
                  : ''
              }
            </div>
          </div>

          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="bk-sync-now-btn">🔄 همگام‌سازی الان</button>
            <button type="button" class="btn btn-lg-eq" id="bk-test-btn">بررسی اتصال</button>
            <button type="button" class="btn btn-lg-eq" id="bk-pull-btn">دریافت از سرور</button>
            <button type="button" class="btn btn-lg-eq" id="bk-push-btn">ارسال به سرور</button>
          </div>

          <button type="button" class="btn btn-gold btn-lg-eq" id="bk-supabase-btn">
            ☁️ استخراج دقیق مشتریان و خریدها از Supabase
          </button>
        </div>
      </details>

      <!-- (ب) پشتیبان‌گیری، بازیابی و بایگانی -->
      ${secHead('ب', '💾', 'پشتیبان‌گیری، بازیابی و بایگانی')}

      <details class="tool-acc" data-tool-card="backup" ${isOpen('backup') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">💾</span>
            <span>پشتیبان کامل، پشتیبان امضادار مالی و نسخه‌های ذخیره‌شده</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(snapshots.length)} پشتیبان ذخیره</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">۱) پشتیبان کامل فروشگاه (سفارش‌ها، مشتریان، ارسال و تماس‌ها)</div>
          <p class="small muted">می‌توانید همین الان یک نسخه روی دستگاه ذخیره کنید، فایل پشتیبان دانلود کنید یا فایل قبلی را برگردانید.</p>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="bk-snap-now">ذخیره پشتیبان روی دستگاه</button>
            <button type="button" class="btn btn-lg-eq" id="bk-dl-json">دانلود فایل پشتیبان</button>
            <button type="button" class="btn btn-lg-eq" id="bk-up-json">بازیابی از فایل پشتیبان</button>
          </div>

          <hr class="divider" />

          <div class="small fw-bold">۲) پشتیبان امضادار و رمزگذاری‌شده حسابداری</div>
          ${
            canAccBackup
              ? `<p class="small muted">فایل پشتیبان مالی با امضای امنیتی ساخته می‌شود تا در صورت دستکاری یا خرابی خودکار شناسایی شود. اگر گذرواژه وارد کنید، فایل با رمز قفل می‌شود.</p>
                 <div class="field">
                   <label for="bk-pass">گذرواژه قفل فایل (اختیاری)</label>
                   <input class="input ltr" id="bk-pass" type="password" placeholder="خالی = بدون رمز (فقط امضای امنیتی)" />
                 </div>
                 <div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-primary btn-lg-eq" id="acc-export-bk">⬇️ دانلود پشتیبان امضادار مالی</button>
                   <label class="btn btn-lg-eq file-btn-label" for="acc-import-file">📂 انتخاب فایل پشتیبان مالی</label>
                 </div>
                 <input type="file" id="acc-import-file" accept=".json,application/json" hidden />`
              : '<p class="small muted">دسترسی پشتیبان‌گیری مالی برای نقش فعلی شما فعال نیست.</p>'
          }

          <hr class="divider" />

          <div class="small fw-bold">۳) پشتیبان‌های ذخیره‌شده روی این دستگاه (${faNumber(snapshots.length)} از ۱۰ نسخه)</div>
          ${
            snapshots.length
              ? `<div class="stack">
                  ${snapshots
                    .slice(0, 10)
                    .map(
                      (sp) => `
                    <div class="tool-member-row">
                      <span class="small">${esc(sp.label || sp.key)} · ${esc(new Date(sp.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                      <button type="button" class="btn btn-sm" data-snap-restore="${esc(sp.key)}">↩ بازگردانی</button>
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="small muted">هنوز پشتیبـانی روی این دستگاه ذخیره نشده است.</p>'
          }
        </div>
      </details>

      <!-- بایگانی موارد حذف‌شده (زیرمجموعه بازیابی) -->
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

      <!-- پاک‌سازی امن داده‌های اضافی (قبل و بعد + پشتیبان اجباری) -->
      <details class="tool-acc" data-tool-card="hygiene" ${isOpen('hygiene') || hygienePreview || lastHygieneReport ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🧹</span>
            <span>پاک‌سازی امن داده‌های اضافی و آزادسازی حافظه</span>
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
          <p class="small muted">
            ابتدا فقط گزارش «قبل و بعد» نمایش داده می‌شود. هیچ سفارش، مشتری، تماس یا بایگانی هرگز خودکار حذف نمی‌شود و پیش از هر پاک‌سازی کم‌ریسک یک پشتیبان کامل با امکان بازگشت ذخیره می‌گردد.
          </p>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="hygiene-scan-btn" ${hygieneBusy ? 'disabled' : ''}>🔍 بررسی و پیش‌نمایش قبل و بعد</button>
            ${
              preCleanupSnap
                ? `<button type="button" class="btn btn-danger btn-lg-eq" id="hygiene-rollback-btn" ${hygieneBusy ? 'disabled' : ''}>↩ بازگشت به قبل از پاک‌سازی</button>`
                : ''
            }
          </div>

          ${
            hygienePreview
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <strong>گزارش پیش‌نمایش «قبل و بعد» (بدون تغییر تا تأیید شما)</strong>
                    <span class="pill pill-info">سفارش/مشتری/تماس: ۱۰۰٪ دست‌نخورده</span>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">حجم فعلی (قبل)</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.before.totalBytes))}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">حجم پس از پاک‌سازی (بعد)</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.after.totalBytes))}</strong></div>
                    <div class="kpi-card info"><span class="kpi-label">فضای آزادشده تخمینی</span><strong class="kpi-value">${esc(formatFileSizeFa(hygienePreview.estimatedFreedBytes))}</strong></div>
                    <div class="kpi-card"><span class="kpi-label">سفارش / مشتری / تماس</span><strong class="kpi-value">${faNumber(hygienePreview.before.ordersCount)} / ${faNumber(hygienePreview.before.customersCount)} / ${faNumber(hygienePreview.before.callsCount)}</strong></div>
                  </div>

                  <div class="small fw-bold mt-2">۱) موارد با ریسک کم (قابل پاک‌سازی امن پس از پشتیبان‌گیری کامل)</div>
                  <div class="table-wrap mt-1">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>مورد</th>
                          <th>قبل</th>
                          <th>بعد</th>
                          <th>آزادسازی</th>
                          <th>ریسک</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${hygienePreview.lowRiskItems
                          .map(
                            (it) => `
                          <tr>
                            <td class="small">
                              <strong>${esc(it.label)}</strong>
                              <div class="muted">${esc(it.consumer)}</div>
                            </td>
                            <td class="small">${faNumber(it.beforeCount)}</td>
                            <td class="small"><strong>${faNumber(it.afterCount)}</strong></td>
                            <td class="small">${it.freedBytes > 0 ? esc(formatFileSizeFa(it.freedBytes)) : '—'}</td>
                            <td><span class="pill pill-ok">${esc(it.risk)}</span></td>
                          </tr>`
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>

                  <div class="small fw-bold mt-2">۲) موارد با ریسک متوسط یا زیاد (فقط گزارش — بدون حذف خودکار)</div>
                  <div class="table-wrap mt-1">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>مورد</th>
                          <th>تعداد</th>
                          <th>حجم</th>
                          <th>ریسک</th>
                          <th>اقدام</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${hygienePreview.reportOnlyItems
                          .map(
                            (it) => `
                          <tr>
                            <td class="small">
                              <strong>${esc(it.label)}</strong>
                              <div class="muted">${esc(it.note)}</div>
                            </td>
                            <td class="small">${faNumber(it.count)}</td>
                            <td class="small">${it.bytes > 0 ? esc(formatFileSizeFa(it.bytes)) : '—'}</td>
                            <td><span class="pill ${it.risk === 'زیاد' ? 'pill-danger' : 'pill-warn'}">${esc(it.risk)}</span></td>
                            <td class="small muted">فقط گزارش</td>
                          </tr>`
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>

                  <label class="small mt-2 db-check-row">
                    <input type="checkbox" id="hygiene-dl-backup" checked />
                    <span>همزمان یک فایل JSON پشتیبان کامل هم روی دستگاه دانلود شود</span>
                  </label>

                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="hygiene-commit-btn" ${!hygienePreview.hasCleanableItems || hygieneBusy ? 'disabled' : ''}>✅ تأیید: پشتیبان‌گیری و پاک‌سازی کم‌ریسک</button>
                    <button type="button" class="btn btn-lg-eq" id="hygiene-cancel-btn" ${hygieneBusy ? 'disabled' : ''}>بستن پیش‌نمایش</button>
                  </div>
                </div>`
              : ''
          }

          ${
            lastHygieneReport && !hygienePreview
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <strong>✓ پاک‌سازی امن انجام شد</strong>
                    <span class="pill pill-ok">پشتیبان برگشت ذخیره شد</span>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">قبل</span><strong class="kpi-value">${esc(formatFileSizeFa(lastHygieneReport.before.totalBytes))}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">بعد</span><strong class="kpi-value">${esc(formatFileSizeFa(lastHygieneReport.after.totalBytes))}</strong></div>
                    <div class="kpi-card info"><span class="kpi-label">آزادشده</span><strong class="kpi-value">${esc(formatFileSizeFa(lastHygieneReport.totalFreedBytes))}</strong></div>
                    <div class="kpi-card"><span class="kpi-label">موارد پاک‌شده</span><strong class="kpi-value">${faNumber(lastHygieneReport.totalRemoved)}</strong></div>
                  </div>
                  <div class="mt-2">
                    <button type="button" class="btn btn-sm" id="hygiene-clear-report">بستن گزارش</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </details>

      <!-- (ج) انتقال از نسخه قدیمی -->
      ${secHead('ج', '🚚', 'انتقال از نسخه قدیمی')}

      <details class="tool-acc" data-tool-card="migration" ${isOpen('migration') || pendingMigrationPreview || lastMigrationReport || migrationBusy ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🚚</span>
            <span>انتقال اطلاعات از نسخه قدیمی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${pendingMigrationPreview || lastMigrationReport ? 'ok' : migrationBusy ? 'warn' : ''}">
              ${
                migrationBusy
                  ? 'در حال پردازش...'
                  : pendingMigrationPreview
                    ? 'آماده تأیید'
                    : lastMigrationReport
                      ? 'انتقال انجام شد'
                      : 'انتقال کامل'
              }
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">
            سفارش‌ها، مرسوله‌ها، تماس‌ها، اطلاعات مشتریان (تولد، یادآوری، سلیقه، کدها) و اطلاعات جانبی را بدون تکراری، با تبدیل خودکار ریال به تومان و ذخیره نسخه برگشت منتقل می‌کند.
          </p>
          <input type="file" id="legacy-mig-file" accept=".json,application/json" hidden />
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-gold btn-lg-eq" id="legacy-mig-pick" ${migrationBusy ? 'disabled' : ''}>انتخاب فایل پشتیبان نسخه قدیمی</button>
            ${
              preMigrationSnap
                ? `<button type="button" class="btn btn-danger btn-lg-eq" id="legacy-mig-rollback" ${migrationBusy ? 'disabled' : ''}>↩ برگشت به قبل از انتقال</button>`
                : ''
            }
          </div>

          <div id="legacy-mig-progress" class="order-card mt-2" ${migrationBusy ? '' : 'hidden'}>
            <div class="order-card-top">
              <strong id="legacy-mig-progress-label" class="small">${esc(migrationProgress?.label || 'در حال خواندن فایل...')}</strong>
              <span id="legacy-mig-progress-pct" class="pill pill-info">${faNumber(migrationProgress?.pct ?? 0)}٪</span>
            </div>
            <progress id="legacy-mig-progress-bar" class="db-progress-native" max="100" value="${Math.max(0, Math.min(100, Number(migrationProgress?.pct) || 0))}"></progress>
          </div>

          ${
            pendingMigrationPreview && !migrationBusy
              ? `<div class="order-card mt-2">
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
                      <span class="pill pill-info">پیش‌نمایش بدون تغییر</span>
                    </div>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">کل موارد فایل</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.inFile ?? pendingMigrationPreview.totalInFile)}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">آماده ورود (جدید)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.newCount ?? pendingMigrationPreview.newCount)}</strong></div>
                    <div class="kpi-card warn"><span class="kpi-label">تکراری (شناسه یکسان)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.duplicateCount ?? pendingMigrationPreview.duplicateCount)}</strong></div>
                    <div class="kpi-card ${(pendingMigrationPreview.totals?.rejectedCount || 0) > 0 ? 'bad' : 'info'}">
                      <span class="kpi-label">ردشده / کد حفظ‌شده</span>
                      <strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.rejectedCount || 0)} / ${faNumber(pendingMigrationPreview.preservedCodesCount || 0)}</strong>
                    </div>
                  </div>
                  ${
                    (pendingMigrationPreview.suspectDuplicateOrdersCount || 0) > 0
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
                          <th>تکراری</th>
                          <th>ردشده</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${buildMigrationPreviewRowsHtml(pendingMigrationPreview)}
                      </tbody>
                    </table>
                  </div>
                  ${buildNotImportedListHtml(pendingMigrationPreview.notImported || pendingMigrationPreview.rejected, 'legacy-mig-dl-rejected', true)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="legacy-mig-commit" ${!pendingMigrationPreview.hasAnyImportable || migrationBusy ? 'disabled' : ''}>تأیید و انتقال کامل</button>
                    <button type="button" class="btn btn-lg-eq" id="legacy-mig-cancel" ${migrationBusy ? 'disabled' : ''}>انصراف</button>
                  </div>
                </div>`
              : ''
          }

          ${
            lastMigrationReport && !pendingMigrationPreview && !migrationBusy
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <div>
                      <strong>گزارش انتقال: ${esc(lastMigrationReport.fileName || 'پشتیبان قدیمی')}</strong>
                      <div class="small muted">${esc(new Date(lastMigrationReport.completedAt || Date.now()).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</div>
                    </div>
                    <div class="toolbar">
                      ${lastMigrationReport.amountsInRial ? '<span class="pill pill-warn">ریال ← تومان</span>' : ''}
                      <span class="pill ${lastMigrationReport.pushStatus?.attempted ? (lastMigrationReport.pushStatus.ok ? 'pill-ok' : 'pill-warn') : 'pill-info'}">
                        ${esc(lastMigrationReport.pushStatus?.message || 'ذخیره روی دستگاه انجام شد.')}
                      </span>
                    </div>
                  </div>
                  ${
                    (lastMigrationReport.suspectDuplicateOrdersCount || 0) > 0
                      ? `<p class="small mt-2">
                          <span class="pill pill-warn">برچسب «احتمال تکراری»: ${faNumber(lastMigrationReport.suspectDuplicateOrdersCount)} سفارش</span>
                          بدون حذف وارد شدند تا در صورت نیاز بررسی کنید.
                        </p>`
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
                  ${
                    (lastMigrationReport.unmappedBuckets || []).length
                      ? `<p class="small muted mt-2">
                          بخش‌های ذخیره‌شده در بایگانی: ${esc(lastMigrationReport.unmappedBuckets.map((b) => `${b.key} (${faNumber(b.inFile)})`).join(' · '))}
                        </p>`
                      : ''
                  }
                  ${buildNotImportedListHtml(lastMigrationReport.notImported || lastMigrationReport.rejected, 'legacy-mig-dl-rejected', false)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-dl-report">دانلود گزارش کامل انتقال</button>
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-clear-report">بستن گزارش</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </details>

      <!-- (د) تنظیمات پیشرفته سرور -->
      ${secHead('د', '🛠️', 'تنظیمات پیشرفته سرور')}

      <details class="tool-acc" data-tool-card="server" ${isOpen('server') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🛠️</span>
            <span>تنظیمات اتصال و آدرس سرور</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${isLocalMode ? 'روی دستگاه' : 'سرور فروشگاه'}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">این بخش فقط وقتی لازم است که بخواهید روش ذخیره اطلاعات یا آدرس سرور فروشگاه را تغییر دهید.</p>

          <form id="backend-form" class="stack">
            <div class="field">
              <label for="bk-mode">محل ذخیره اطلاعات</label>
              <select class="select" id="bk-mode">
                <option value="local" ${isLocalMode ? 'selected' : ''}>ذخیره روی همین دستگاه (آفلاین)</option>
                <option value="rest" ${!isLocalMode ? 'selected' : ''}>اتصال به سرور فروشگاه (چند دستگاه)</option>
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
              <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره تنظیمات سرور</button>
              <button type="button" class="btn btn-lg-eq" id="db-go-account-footer">ورود و مدیریت حساب ←</button>
            </div>
          </form>

          ${
            !isLocalMode && isAuthed && sessUser?.role === 'admin'
              ? `<hr class="divider" />
                 <div class="small fw-bold">🔒 مدیریت پشتیبان‌های سرور (فقط مدیر)</div>
                 <p class="small muted">در صورت وارد کردن گذرواژه، فایل پشتیبان سرور با رمزنگاری AES-256-GCM ذخیره می‌شود. پشتیبان‌های قدیمی‌تر از ۳۰ روز نیز به‌صورت ایمن پاک‌سازی می‌شوند.</p>
                 <div class="field">
                   <label for="bk-srv-pass">گذرواژه رمزنگاری پشتیبان سرور (اختیاری — حداقل ۸ کاراکتر)</label>
                   <input class="input ltr" id="bk-srv-pass" type="password" autocomplete="new-password" placeholder="خالی = تنظیم پیش‌فرض سرور" />
                 </div>
                 <div class="tool-btn-grid-2">
                   <button type="button" class="btn btn-primary btn-lg-eq" id="bk-server-backup">💾 ذخیره پشتیبان روی سرور</button>
                   <button type="button" class="btn btn-lg-eq" id="bk-srv-list-btn">📂 مشاهده پشتیبان‌های سرور</button>
                   <button type="button" class="btn btn-lg-eq" id="bk-srv-cleanup-btn">🧹 پاک‌سازی پشتیبان‌های قدیمی</button>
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
                              : '<p class="small muted">پشتیبان ذخیره‌شده‌ای روی سرور یافت نشد.</p>'
                          }
                        </div>`
                     : ''
                 }`
              : ''
          }
        </div>
      </details>
    </div>
  `;

  // جابه‌جایی سریع به صفحه «حساب و دسترسی‌ها»
  root.querySelector('#db-nav-account')?.addEventListener('click', () => ctx.navigate('tools'));
  root.querySelector('#db-go-login')?.addEventListener('click', () => ctx.actions.openToolsSection('auth'));
  root.querySelector('#db-go-account-footer')?.addEventListener('click', () => ctx.actions.openToolsSection('auth'));

  // حفظ وضعیت باز/بسته کارت‌ها
  root.querySelectorAll('details[data-tool-card]').forEach((det) => {
    det.addEventListener('toggle', () => {
      if (det.open) openDataCards.add(det.dataset.toolCard);
      else openDataCards.delete(det.dataset.toolCard);
    });
  });
  if (pendingScrollCard) {
    const targetCard = root.querySelector(`details[data-tool-card="${pendingScrollCard}"]`);
    pendingScrollCard = '';
    if (targetCard) {
      targetCard.open = true;
      requestAnimationFrame(() => targetCard.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }

  // (الف) همگام‌سازی کامل، بررسی اتصال، دریافت و ارسال
  root.querySelector('#bk-sync-now-btn')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (ctx.store.getState().settings.backendMode === 'rest') {
        if (!sessionStore.isAuthenticated()) {
          showToast('ابتدا وارد حساب سرور شوید.', 'warn');
          ctx.actions.openToolsSection('auth');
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
    } catch (err) {
      showToast(`خطا در همگام‌سازی: ${err.message}`, 'bad');
    }
  });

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

  root.querySelector('#bk-supabase-btn')?.addEventListener('click', () => {
    ctx.actions.openSupabaseSync?.();
  });

  // (ب) پشتیبان کامل، پشتیبان امضادار مالی و نسخه‌های ذخیره‌شده
  root.querySelector('#bk-snap-now')?.addEventListener('click', async () => {
    const ok = await ctx.store.saveSnapshot();
    showToast(ok ? 'پشتیبان روی همین دستگاه ذخیره شد.' : 'ذخیره پشتیبان روی دستگاه ممکن نشد.', ok ? 'ok' : 'warn');
    renderDataBackupView(root, ctx);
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
        if (file.size > 20 * 1024 * 1024) {
          showToast('حجم فایل پشتیبان نباید بیش از ۲۰ مگابایت باشد.', 'bad');
          return;
        }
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
        title: 'تأیید بازیابی پشتیبان امضادار مالی',
        message: `صحت و امضای فایل تأیید شد. محتوای فایل: ${faNumber(p.orderFinCount)} سفارش مالی، ${faNumber(p.expensesCount)} هزینه، ${faNumber(p.suppliersCount)} تأمین‌کننده، ${faNumber(p.chequesCount)} چک، ${faNumber(p.journalCount)} سند دستی و ${faNumber(p.periodsCount)} دوره مالی. بازیابی انجام شود؟`,
        confirmLabel: '♻️ بازیابی قطعی',
        onConfirm() {
          accRepo.replaceFromVerifiedBackup(verified.data, actor);
          showToast('پشتیبان مالی با موفقیت بازیابی شد.', 'ok');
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

  // پاک‌سازی امن داده‌های اضافی (قبل و بعد + پشتیبان اجباری)
  root.querySelector('#hygiene-scan-btn')?.addEventListener('click', async () => {
    if (hygieneBusy) return;
    hygieneBusy = true;
    openDataCards.add('hygiene');
    try {
      hygienePreview = await previewSafeDataCleanup({
        store: ctx.store,
        ordersMetaRepo,
        crmRepo,
      });
      lastHygieneReport = null;
      showToast(
        hygienePreview.hasCleanableItems
          ? `بررسی کامل شد: ${faNumber(hygienePreview.totalRemovableCount)} مورد کم‌ریسک قابل پاک‌سازی است.`
          : 'بررسی کامل شد: حافظه تمیز است و مورد اضافه کم‌ریسکی یافت نشد.',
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
        { downloadBackup: shouldDownload, exportBackupFn: exportFullBackupJson }
      );
      hygienePreview = null;
      lastHygieneReport = report;
      showToast(
        `پشتیبان کامل ذخیره شد و ${faNumber(report.totalRemoved)} مورد کم‌ریسک (${formatFileSizeFa(report.totalFreedBytes)}) پاک‌سازی شد.`,
        'ok'
      );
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
      showToast(
        ok ? 'تمام اطلاعات به نسخه پیش از پاک‌سازی بازگردانی شد.' : 'نسخه برگشت یافت نشد.',
        ok ? 'ok' : 'warn'
      );
    } finally {
      hygieneBusy = false;
      renderDataBackupView(root, ctx);
    }
  });

  root.querySelector('#hygiene-clear-report')?.addEventListener('click', () => {
    lastHygieneReport = null;
    renderDataBackupView(root, ctx);
  });

  // (ج) انتقال از نسخه قدیمی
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
    migrationBusy = true;
    migrationProgress = { label: 'در حال آماده‌سازی انتقال...', pct: 3 };
    openDataCards.add('migration');
    renderDataBackupView(root, ctx);

    try {
      const curSettings = ctx.store.getState().settings || {};
      const canAutoPush = curSettings.backendMode === 'rest' && sessionStore.isAuthenticated();
      const res = await commitLegacyBackupMigration(previewToCommit, ctx, {
        onProgress: updateMigrationProgressUi,
        fileName: fileNameToCommit,
        autoPush: canAutoPush,
        pushFn: canAutoPush ? () => getActiveAdapter().push() : null,
      });
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      lastMigrationReport = res;
      showToast(
        `انتقال کامل شد: ${faNumber(res.importedOrders)} سفارش، ${faNumber(res.importedShips)} مرسوله، ${faNumber(res.importedCalls)} تماس و اطلاعات مشتریان وارد شد.`,
        'ok'
      );
    } catch (err) {
      showToast(err.message || 'خطا در انتقال اطلاعات.', 'bad');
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
      ok ? 'تمام اطلاعات به وضعیت قبل از انتقال برگشت داده شد.' : 'نسخه برگشت یافت نشد.',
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
    showToast('گزارش کامل انتقال دانلود شد.', 'ok');
  });

  root.querySelector('#legacy-mig-clear-report')?.addEventListener('click', () => {
    lastMigrationReport = null;
    renderDataBackupView(root, ctx);
  });

  // (د) تنظیمات پیشرفته سرور
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    const grp = root.querySelector('#grp-rest-url');
    if (grp) grp.hidden = val !== 'rest';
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
    }, `تغییر محل ذخیره اطلاعات به ${modeSel.value === 'rest' ? 'سرور فروشگاه' : 'دستگاه'}`);
    showToast('تنظیمات سرور ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderDataBackupView(root, ctx);
  });

  root.querySelector('#bk-server-backup')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.createServerBackup) {
        showToast('پشتیبان سرور فقط در حالت متصل به سرور در دسترس است.', 'warn');
        return;
      }
      const pass = (root.querySelector('#bk-srv-pass')?.value || '').trim();
      const res = await adapter.createServerBackup({ encrypt: Boolean(pass), passphrase: pass });
      const passInput = root.querySelector('#bk-srv-pass');
      if (passInput) passInput.value = '';
      showToast(res.message || 'پشتیبان روی سرور ذخیره شد.', 'ok');
      if (adapter.listServerBackups) {
        serverBackupsMeta = await adapter.listServerBackups();
        renderDataBackupView(root, ctx);
      }
    } catch (err) {
      showToast(`خطا در پشتیبان سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#bk-srv-list-btn')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.listServerBackups) return;
      serverBackupsMeta = await adapter.listServerBackups();
      showToast(`${faNumber((serverBackupsMeta.backups || []).length)} فایل پشتیبان روی سرور یافت شد.`, 'ok');
      renderDataBackupView(root, ctx);
    } catch (err) {
      showToast(`خطا در دریافت فهرست پشتیبان‌های سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#bk-srv-cleanup-btn')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.cleanupServerBackups) return;
      const res = await adapter.cleanupServerBackups();
      showToast(
        res.removedCount > 0
          ? `${faNumber(res.removedCount)} پشتیبان قدیمی سرور پاک‌سازی شد (${formatFileSizeFa(res.freedBytes)} آزاد شد).`
          : 'پشتیبان قدیمی بیش از سقف ۳۰ روز روی سرور یافت نشد.',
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
        showToast(`خطا در دانلود پشتیبان سرور: ${err.message}`, 'bad');
      }
    });
  });
}
