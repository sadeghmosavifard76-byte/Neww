/**
 * ماژول «کد رهگیری و رسیدهای پستی»
 *
 * شامل:
 * - جستجوی هوشمند فارسی در مرسوله‌ها (بدون حساسیت به فاصله و ی/ک)
 * - آمار مرسوله‌های متصل و بدون سفارش
 * - ایمپورت هوشمند رسید مرسولات انبوه پست (تشخیص بارکد ۲۴ رقمی و تطبیق ردیف‌به‌ردیف با سفارش‌ها)
 */

import { esc, safeUrl, uid } from '../core/security.js';
import { faNumber, normalizePersian, displayJalali, toJalaliISO } from '../core/jalali.js';
import { parsePostalReceiptText } from '../services/importExport.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';

let searchQuery = '';
let matchFilter = 'all'; // 'all' | 'linked' | 'unlinked'

export function renderParcelsView(root, ctx) {
  const state = ctx.store.getState();
  const q = normalizePersian(searchQuery);
  const parcels = state.parcels.filter((p) => {
    if (matchFilter === 'linked' && !p.orderId) return false;
    if (matchFilter === 'unlinked' && p.orderId) return false;
    if (!q) return true;
    return normalizePersian(`${p.name} ${p.city} ${p.barcode}`).includes(q);
  });

  const linkedCount = state.parcels.filter((p) => Boolean(p.orderId)).length;
  const cityCounts = new Map();
  for (const p of state.parcels) {
    const city = p.city || 'نامشخص';
    cityCounts.set(city, (cityCounts.get(city) || 0) + 1);
  }
  const cityBars = Array.from(cityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} مرسوله` }));

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">کل مرسوله‌های ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(state.parcels.length)}</strong>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">متصل به سفارش</span>
        <strong class="kpi-value">${faNumber(linkedCount)}</strong>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">بدون سفارش در اپ</span>
        <strong class="kpi-value">${faNumber(state.parcels.length - linkedCount)}</strong>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📮 جستجو و ورود رسیدهای پستی</h3>
        <button type="button" class="btn btn-primary btn-sm" id="prc-import-btn">📄 ورود رسید انبوه پست (۲۴ رقمی)</button>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="prc-search"
          placeholder="جستجوی هوشمند نام، فامیلی، شهر یا بخشی از کد رهگیری..."
          value="${esc(searchQuery)}"
        />
        <div class="chip-bar">
          <button type="button" class="chip ${matchFilter === 'all' ? 'active' : ''}" data-pm="all">همه</button>
          <button type="button" class="chip ${matchFilter === 'linked' ? 'active' : ''}" data-pm="linked">متصل به سفارش</button>
          <button type="button" class="chip ${matchFilter === 'unlinked' ? 'active' : ''}" data-pm="unlinked">بدون سفارش</button>
        </div>
      </div>

      ${
        parcels.length
          ? `<div class="card-grid">
              ${parcels
                .map(
                  (p) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(p.name)}</strong>
                      <div class="small muted">${esc(p.city)} · ${displayJalali(p.date)}</div>
                    </div>
                    <span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل به سفارش' : 'آزاد'}</span>
                  </div>
                  <div class="mono ltr small fw-bold">${esc(p.barcode)}</div>
                  <div class="order-actions">
                    <a class="btn btn-sm btn-primary" href="${safeUrl(`https://tracking.post.ir/?id=${encodeURIComponent(p.barcode)}`)}" target="_blank" rel="noopener noreferrer">پیگیری در پست ↗</a>
                    ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">مشاهده سفارش</button>` : ''}
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>مرسوله‌ای پیدا نشد.</strong></div>'
      }
    </section>

    <section class="panel">
      <h3>شهرهای مقصد پرتکرار</h3>
      ${renderBarList(cityBars)}
    </section>
  `;

  root.querySelector('#prc-import-btn')?.addEventListener('click', () => openReceiptImportModal(ctx));
  root.querySelector('#prc-search')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderParcelsView(root, ctx);
    const next = root.querySelector('#prc-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });
  root.querySelectorAll('[data-pm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matchFilter = btn.dataset.pm;
      renderParcelsView(root, ctx);
    });
  });
  root.querySelectorAll('[data-prc-ord]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.prcOrd));
  });
}

export function openReceiptImportModal(ctx) {
  const orders = ctx.store.getState().orders.filter((o) => !o.archived);
  let stagedRows = [];

  openDialog({
    title: 'ورود و بررسی ردیف‌به‌ردیف رسید مرسولات پست',
    html: `
      <p class="small muted">
        متن رسید پستی یا فایل CSV شامل کدهای ۲۴ رقمی، نام گیرنده و شهر را در کادر زیر وارد کنید تا سیستم به صورت خودکار بارکدها را اعتبارسنجی و با سفارش‌های ارسال‌نشده تطبیق دهد.
      </p>
      <div class="field">
        <label for="rcp-input">متن رسید پستی (هر ردیف در یک خط)</label>
        <textarea class="textarea" id="rcp-input" rows="5" placeholder="مثال:
987654321098765432101111 مریم کاظمی اصفهان
987654321098765432102222 سهیل مرادی شیراز"></textarea>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary btn-sm" id="rcp-parse-btn">🔍 تحلیل و تطبیق خودکار</button>
      </div>
      <div id="rcp-preview"></div>
    `,
    onMount(body, close) {
      const previewEl = body.querySelector('#rcp-preview');
      const renderPreview = () => {
        if (!stagedRows.length) {
          previewEl.innerHTML = '<p class="small muted">هنوز کد رهگیری ۲۴ رقمی معتبری استخراج نشده است.</p>';
          return;
        }
        previewEl.innerHTML = `
          <div class="bar-list">
            ${stagedRows
              .map(
                (r, idx) => `
              <div class="order-card">
                <div class="order-card-top">
                  <div>
                    <strong>${esc(r.name)} · ${esc(r.city)}</strong>
                    <div class="mono ltr small">${esc(r.barcode)}</div>
                  </div>
                  <label class="small"><input type="checkbox" data-rcp-chk="${idx}" ${r.approved ? 'checked' : ''} /> تأیید ثبت</label>
                </div>
                <div class="field">
                  <label>اتصال به سفارش</label>
                  <select class="select" data-rcp-ord="${idx}">
                    <option value="">بدون اتصال به سفارش</option>
                    ${orders
                      .map(
                        (o) => `<option value="${esc(o.id)}" ${r.matchedOrderId === o.id ? 'selected' : ''}>
                          #${faNumber(o.code)} · ${esc(o.customerName)} (${esc(o.city)})
                        </option>`
                      )
                      .join('')}
                  </select>
                </div>
              </div>`
              )
              .join('')}
          </div>
          <div class="toolbar mt-3 justify-end">
            <button type="button" class="btn btn-primary" id="rcp-commit-btn">✅ ثبت نهایی موارد تأییدشده</button>
          </div>
        `;

        previewEl.querySelectorAll('[data-rcp-chk]').forEach((chk) => {
          chk.addEventListener('change', () => {
            stagedRows[Number(chk.dataset.rcpChk)].approved = chk.checked;
          });
        });
        previewEl.querySelectorAll('[data-rcp-ord]').forEach((sel) => {
          sel.addEventListener('change', () => {
            stagedRows[Number(sel.dataset.rcpOrd)].matchedOrderId = sel.value;
          });
        });
        previewEl.querySelector('#rcp-commit-btn')?.addEventListener('click', () => {
          const approved = stagedRows.filter((r) => r.approved);
          if (!approved.length) {
            showToast('هیچ ردیفی برای ثبت انتخاب نشده است.', 'warn');
            return;
          }
          ctx.store.update((s) => {
            for (const row of approved) {
              if (!s.parcels.some((p) => p.barcode === row.barcode)) {
                s.parcels.unshift({
                  id: uid('prc'),
                  date: toJalaliISO(),
                  name: row.name,
                  city: row.city,
                  barcode: row.barcode,
                  orderId: row.matchedOrderId || '',
                  source: 'receipt-import',
                });
              }
              if (row.matchedOrderId) {
                const ord = s.orders.find((o) => o.id === row.matchedOrderId);
                if (ord) {
                  ord.barcode = row.barcode;
                  ord.status = 'shipped';
                  ord.updatedAt = Date.now();
                }
              }
            }
          }, `ثبت ${approved.length} بارکد از رسید پستی`);
          close();
          showToast(`${faNumber(approved.length)} بارکد پستی با موفقیت ثبت شد.`, 'ok');
        });
      };

      body.querySelector('#rcp-parse-btn')?.addEventListener('click', () => {
        const text = body.querySelector('#rcp-input').value;
        stagedRows = parsePostalReceiptText(text, orders);
        renderPreview();
      });
    },
  });
}
