/**
 * مودال اتصال امن و استخراج دقیق داده مشتریان و خریدها از Supabase
 *
 * - کلیدهای Supabase هرگز در مرورگر یا اپلیکیشن وارد/ذخیره نمی‌شوند (فقط در سرور .env / Secrets)
 * - تمام درخواست‌ها با توکن احراز هویت مدیر/حسابدار به مسیر /api/v1/supabase/* ارسال می‌شوند
 * - خروجی فایل پشتیبان آماده بارگذاری در اپ و سایت (JSON) + اکسل مشتریان (CSV) + اکسل خریدها (CSV)
 *   + ادغام مستقیم در سامانه و همگام‌سازی فوری با سرور
 */

import { esc, sanitizeCsvCell, sessionStore } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, normalizePersian } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { getSupabaseAdapter, applyExtractedSupabaseCustomers } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

export function buildSupabaseCustomersCsv(customers = []) {
  const headers = [
    'کد مشتری',
    'نام مشتری',
    'موبایل',
    'شهر',
    'آدرس',
    'کد پستی',
    'تولد',
    'اینستاگرام',
    'تعداد سفارش',
    'جمع خرید (تومان)',
    'اولین خرید',
    'آخرین خرید',
    'سایز',
    'رنگ محبوب',
    'یادداشت',
    'منبع جدول',
  ];

  const rows = [headers.map(sanitizeCsvCell).join(',')];
  for (const c of customers) {
    const line = [
      c.code || '',
      c.name || '',
      c.phone || '',
      c.city || '',
      c.address || '',
      c.postalCode || '',
      c.birthday || '',
      c.instagram || '',
      c.ordersCount || 0,
      c.totalSpent || 0,
      c.firstOrderDate || '',
      c.lastOrderDate || '',
      c.shoeSize || '',
      c.favoriteColor || '',
      c.notes || '',
      Array.isArray(c.sources) ? c.sources.join(' | ') : '',
    ];
    rows.push(line.map(sanitizeCsvCell).join(','));
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

export function buildSupabaseOrdersCsv(orders = []) {
  const headers = [
    'کد سفارش',
    'کد مشتری',
    'تاریخ',
    'نام مشتری',
    'موبایل',
    'شهر',
    'محصول',
    'رنگ',
    'سایز',
    'مبلغ (تومان)',
    'بیعانه (تومان)',
    'روش پرداخت',
    'فروشنده',
    'وضعیت',
    'بارکد پست',
    'یادداشت',
  ];

  const rows = [headers.map(sanitizeCsvCell).join(',')];
  for (const o of orders) {
    const oLines = Array.isArray(o.lines) && o.lines.length ? o.lines : [];
    const multi = oLines.length > 1;
    const prodText = multi
      ? oLines.map((l) => {
          const cs = [l.color || '', l.size ? `سایز ${l.size}` : ''].filter(Boolean).join('/');
          const sup = l.supplier ? ` [${l.supplier}]` : '';
          return `${l.name || 'محصول'}${cs ? ` (${cs})` : ''}${(Number(l.qty) || 1) > 1 ? ` ×${l.qty}` : ''}${sup}`;
        }).join(' | ')
      : (o.product || '');
    const colorText = multi
      ? oLines.map((l) => l.color || '—').join(' | ')
      : (oLines[0]?.color || o.color || '');
    const sizeText = multi
      ? oLines.map((l) => l.size || '—').join(' | ')
      : (oLines[0]?.size || o.size || '');
    const line = [
      o.code || '',
      o.customerCode || '',
      o.date || '',
      o.customerName || '',
      o.phone || '',
      o.city || '',
      prodText,
      colorText,
      sizeText,
      o.amount || 0,
      o.deposit || 0,
      o.paymentMethod || '',
      o.seller || '',
      o.status || '',
      o.barcode || '',
      o.notes || '',
    ];
    rows.push(line.map(sanitizeCsvCell).join(','));
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

export function openSupabaseCustomerSyncModal(ctx) {
  let statusData = null;
  let extractData = null;
  let busy = false;
  let searchQuery = '';
  let bodyEl = null;
  let closeFn = null;

  function renderBody() {
    const isAuthed = sessionStore.isAuthenticated();

    if (!isAuthed) {
      return `
        <div class="stack">
          <div class="panel">
            <strong>🔐 ورود به سرور فروشگاه لازم است</strong>
            <p class="small muted mt-2">
              برای حفظ امنیت کلیدهای Supabase، اتصال و استخراج داده مشتریان و خریدها فقط از سمت سرور و پس از ورود با حساب مدیر یا حسابدار انجام می‌شود.
            </p>
            <div class="toolbar mt-3">
              <button type="button" class="btn btn-primary btn-sm" id="sb-go-server-login">رفتن به ورود حساب ←</button>
            </div>
          </div>
        </div>
      `;
    }

    if (!statusData) {
      return `<div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بررسی اتصال سرور به Supabase...' })}</div>`;
    }

    if (!statusData.configured) {
      return `
        <div class="stack">
          <div class="panel">
            <strong>⚙️ اتصال Supabase هنوز روی سرور تنظیم نشده است</strong>
            <p class="small muted mt-2">${esc(statusData.reason || 'متغیرهای محیطی Supabase روی سرور یافت نشدند.')}</p>
            <p class="small mt-2">
              برای فعال‌سازی امن (بدون افشای کلید در مرورگر یا APK)، این دو مقدار را در فایل <code>.env</code> سرور یا بخش <strong>Secrets</strong> تنظیم و سرور را ری‌استارت کنید:
            </p>
            <div class="panel mt-2 ltr small mono">
              <div>SUPABASE_URL=https://YOUR-PROJECT.supabase.co</div>
              <div>SUPABASE_SERVICE_ROLE_KEY=eyJ...</div>
            </div>
            <div class="toolbar mt-3">
              <button type="button" class="btn btn-sm" id="sb-recheck-btn" ${busy ? 'disabled' : ''}>🔄 بررسی مجدد</button>
            </div>
          </div>
        </div>
      `;
    }

    const tables = Array.isArray(statusData.tables) ? statusData.tables : [];
    const summary = extractData?.summary || null;
    const allExtracted = Array.isArray(extractData?.customers) ? extractData.customers : [];
    const allOrders = Array.isArray(extractData?.orders) ? extractData.orders : [];
    const qNorm = normalizePersian(searchQuery);
    const filteredPreview = qNorm
      ? allExtracted.filter((c) =>
          normalizePersian(`${c.code} ${c.name} ${c.phone} ${c.city} ${c.address}`).includes(qNorm)
        )
      : allExtracted;
    const previewSlice = filteredPreview.slice(0, 40);

    return `
      <div class="stack">
        <div class="panel">
          <div class="toolbar justify-between">
            <div>
              <strong>${statusData.reachable ? '🟢 متصل به Supabase' : '🟡 خطا در ارتباط با Supabase'}</strong>
              <div class="small muted ltr">${esc(statusData.host || '')} · schema: ${esc(statusData.schema || 'public')}</div>
            </div>
            <span class="pill ${statusData.reachable ? 'pill-ok' : 'pill-warn'}">
              ${statusData.keyType === 'service_role' ? 'کلید کامل سرور' : 'کلید Anon'}
            </span>
          </div>
          ${statusData.reason ? `<p class="small muted mt-2">${esc(statusData.reason)}</p>` : ''}
          ${
            tables.length
              ? `<div class="mt-2">
                   <div class="small muted">جدول‌های شناسایی‌شده (${faNumber(tables.length)}):</div>
                   <div class="chip-bar mt-1">
                     ${tables
                       .map(
                         (t) =>
                           `<label class="chip active">
                              <input type="checkbox" class="sb-tbl-chk" value="${esc(t)}" checked />
                              <span class="ltr">${esc(t)}</span>
                            </label>`
                       )
                       .join('')}
                   </div>
                 </div>`
              : ''
          }
          <div class="toolbar mt-3">
            <button type="button" class="btn btn-primary btn-sm" id="sb-extract-btn" ${busy || !statusData.reachable ? 'disabled' : ''}>
              ${busy ? 'در حال دریافت تمام صفحات...' : '🔍 استخراج دقیق مشتریان و خریدها'}
            </button>
            <button type="button" class="btn btn-sm" id="sb-recheck-btn" ${busy ? 'disabled' : ''}>🔄 تست مجدد</button>
          </div>
        </div>

        ${
          summary
            ? `<div class="panel">
                 <div class="toolbar justify-between">
                   <strong>📊 گزارش دقیق استخراج از Supabase</strong>
                   <span class="pill pill-ok">${faNumber(summary.uniqueCustomers)} مشتری · ${faNumber(summary.uniqueOrders || 0)} خرید</span>
                 </div>
                 <div class="kpi-grid mt-2">
                   <div class="kpi-card">
                     <span class="kpi-label">کل مشتریان یکتا</span>
                     <strong class="kpi-value">${faNumber(summary.uniqueCustomers)}</strong>
                     <span class="kpi-sub">موبایل معتبر: ${faNumber(summary.withValidPhone)} · ${faNumber(summary.duplicatesMerged)} تکراری ادغام شد</span>
                   </div>
                   <div class="kpi-card">
                     <span class="kpi-label">کل خریدها و سفارش‌ها</span>
                     <strong class="kpi-value">${faNumber(summary.uniqueOrders || 0)}</strong>
                     <span class="kpi-sub">جمع خرید: ${formatToman(summary.totalRevenue || 0)}</span>
                   </div>
                   <div class="kpi-card">
                     <span class="kpi-label">خریداران یکتا</span>
                     <strong class="kpi-value">${faNumber(summary.buyers)}</strong>
                     <span class="kpi-sub">مخاطب غیرخریدار: ${faNumber(summary.nonBuyers || 0)}</span>
                   </div>
                   <div class="kpi-card">
                     <span class="kpi-label">تکمیل پروفایل</span>
                     <strong class="kpi-value">${faNumber(summary.withCityOrAddress)}</strong>
                     <span class="kpi-sub">شهر/آدرس · ${faNumber(summary.withBirthday)} تولد</span>
                   </div>
                 </div>

                 ${
                   Array.isArray(extractData.warnings) && extractData.warnings.length
                     ? `<div class="small muted mt-2">
                          ${extractData.warnings.map((w) => `<div>⚠️ ${esc(w)}</div>`).join('')}
                        </div>`
                     : ''
                 }

                 <div class="toolbar mt-3">
                   <button type="button" class="btn btn-gold btn-sm" id="sb-merge-save-btn" ${busy || (!allExtracted.length && !allOrders.length) ? 'disabled' : ''}>
                     ✅ ادغام مستقیم در سامانه و سرور
                   </button>
                   <button type="button" class="btn btn-primary btn-sm" id="sb-export-json-btn" ${!extractData.backupPayload ? 'disabled' : ''}>
                     📦 دانلود فایل پشتیبان آماده بارگذاری (JSON)
                   </button>
                   <button type="button" class="btn btn-sm" id="sb-export-csv-btn" ${!allExtracted.length ? 'disabled' : ''}>
                     ⬇️ اکسل مشتریان (CSV)
                   </button>
                   <button type="button" class="btn btn-sm" id="sb-export-orders-csv-btn" ${!allOrders.length ? 'disabled' : ''}>
                     ⬇️ اکسل خریدها (CSV)
                   </button>
                 </div>

                 <div class="mt-3">
                   <input
                     type="search"
                     class="input"
                     id="sb-preview-search"
                     placeholder="جستجو در مشتریان استخراج‌شده (نام، شماره، شهر، کد)..."
                     value="${esc(searchQuery)}"
                   />
                 </div>

                 <div class="table-wrap mt-2">
                   <table class="data-table">
                     <thead>
                       <tr>
                         <th>کد و نام</th>
                         <th>موبایل</th>
                         <th>شهر</th>
                         <th>سفارش / خرید</th>
                       </tr>
                     </thead>
                     <tbody>
                       ${
                         previewSlice.length
                           ? previewSlice
                               .map(
                                 (c) => `<tr>
                                   <td><strong>#${formatCodeFa(c.code)}</strong> ${esc(c.name)}</td>
                                   <td class="ltr mono">${esc(c.phone || '—')}</td>
                                   <td>${esc(c.city || '—')}</td>
                                   <td>${faNumber(c.ordersCount || 0)} · ${formatToman(c.totalSpent || 0)}</td>
                                 </tr>`
                               )
                               .join('')
                           : '<tr><td colspan="4" class="small muted">موردی برای نمایش یافت نشد.</td></tr>'
                       }
                     </tbody>
                   </table>
                 </div>
                 ${
                   filteredPreview.length > previewSlice.length
                     ? `<div class="small muted mt-2">نمایش ${faNumber(previewSlice.length)} از ${faNumber(filteredPreview.length)} مشتری (تمام ردیف‌ها و خریدها در فایل پشتیبان و CSV موجود است).</div>`
                     : ''
                 }
               </div>`
            : ''
        }
      </div>
    `;
  }

  function rerender() {
    if (!bodyEl) return;
    bodyEl.innerHTML = renderBody();
    bindEvents();
  }

  async function loadStatus() {
    if (!sessionStore.isAuthenticated()) {
      rerender();
      return;
    }
    busy = true;
    rerender();
    try {
      statusData = await getSupabaseAdapter().getSupabaseStatus();
    } catch (err) {
      statusData = {
        configured: false,
        reachable: false,
        reason: err?.message || 'خطا در بررسی وضعیت سرور',
        tables: [],
      };
    } finally {
      busy = false;
      rerender();
    }
  }

  function getSelectedTables() {
    if (!bodyEl) return null;
    const chks = Array.from(bodyEl.querySelectorAll('.sb-tbl-chk'));
    if (!chks.length) return null;
    return chks.filter((el) => el.checked).map((el) => el.value);
  }

  async function runExtraction(persistToServer = false) {
    busy = true;
    rerender();
    try {
      const selectedTables = getSelectedTables();
      const res = await getSupabaseAdapter().extractSupabaseCustomers({
        tables: selectedTables,
        persistToServer,
        applyToLocal: persistToServer,
      });
      extractData = res;
      if (persistToServer) {
        showToast(
          `${faNumber(res.summary?.uniqueCustomers || 0)} مشتری و ${faNumber(res.summary?.uniqueOrders || 0)} خرید در سامانه و سرور ذخیره شد.`,
          'ok'
        );
        ctx.actions.rerenderCurrentView?.();
      } else {
        showToast(
          `${faNumber(res.summary?.uniqueCustomers || 0)} مشتری و ${faNumber(res.summary?.uniqueOrders || 0)} خرید از ${faNumber(res.summary?.tablesScanned || 0)} جدول استخراج شد.`,
          'ok'
        );
      }
    } catch (err) {
      showToast(`خطا در استخراج از Supabase: ${err.message}`, 'bad');
    } finally {
      busy = false;
      rerender();
    }
  }

  function bindEvents() {
    const el = bodyEl;
    if (!el) return;

    el.querySelector('#sb-go-server-login')?.addEventListener('click', () => {
      closeFn?.();
      ctx.actions.openToolsSection?.('auth');
    });

    el.querySelector('#sb-recheck-btn')?.addEventListener('click', () => {
      loadStatus();
    });

    el.querySelector('#sb-extract-btn')?.addEventListener('click', () => {
      runExtraction(false);
    });

    el.querySelector('#sb-merge-save-btn')?.addEventListener('click', () => {
      if (extractData && extractData.persisted) {
        applyExtractedSupabaseCustomers(extractData);
        showToast('مشتریان و خریدهای استخراج‌شده با موفقیت در سامانه ادغام شدند.', 'ok');
        ctx.actions.rerenderCurrentView?.();
        return;
      }
      runExtraction(true);
    });

    el.querySelector('#sb-export-json-btn')?.addEventListener('click', () => {
      if (!extractData?.backupPayload) return;
      const stamp = new Date().toISOString().slice(0, 10);
      const json = JSON.stringify(extractData.backupPayload, null, 2);
      downloadBlob(`emperor-supabase-backup-${stamp}.json`, json, 'application/json;charset=utf-8');
      showToast('فایل پشتیبان آماده بارگذاری (JSON) دانلود شد.', 'ok');
    });

    el.querySelector('#sb-export-csv-btn')?.addEventListener('click', () => {
      if (!extractData?.customers?.length) return;
      const stamp = new Date().toISOString().slice(0, 10);
      const csv = buildSupabaseCustomersCsv(extractData.customers);
      downloadBlob(`supabase-customers-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
      showToast('فایل اکسل (CSV) دقیق مشتریان دانلود شد.', 'ok');
    });

    el.querySelector('#sb-export-orders-csv-btn')?.addEventListener('click', () => {
      if (!extractData?.orders?.length) return;
      const stamp = new Date().toISOString().slice(0, 10);
      const csv = buildSupabaseOrdersCsv(extractData.orders);
      downloadBlob(`supabase-orders-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
      showToast('فایل اکسل (CSV) دقیق خریدها و سفارش‌ها دانلود شد.', 'ok');
    });

    el.querySelector('#sb-preview-search')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      const pos = e.target.selectionStart || searchQuery.length;
      rerender();
      const inp = bodyEl?.querySelector('#sb-preview-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(pos, pos);
      }
    });
  }

  openDialog({
    title: '☁️ استخراج دقیق مشتریان و خریدها از Supabase',
    html: renderBody(),
    onMount(body, close) {
      bodyEl = body;
      closeFn = close;
      bindEvents();
      loadStatus();
    },
  });
}
