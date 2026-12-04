/**
 * ماژول «کد رهگیری و رسیدهای پستی»
 *
 * شامل:
 * - جستجوی هوشمند فارسی در مرسوله‌ها (بدون حساسیت به فاصله و ی/ک)
 * - چاپ برچسب و رسید پستی فارسی برای سفارش‌ها
 * - ورود رسید انبوه پست از فایل PDF / CSV / TXT یا متن خام
 * - دو حالت بررسی: «یکی‌یکی» (مشتری من / مال من نیست) و «همه کنار هم» (انتخاب مطمئن‌ها و تأیید کلی)
 */

import { esc, safeUrl, uid } from '../core/security.js';
import { faNumber, normalizePersian, displayJalali, toJalaliISO } from '../core/jalali.js';
import { parsePostalReceiptText } from '../services/importExport.js';
import { extractReceiptFromFile, openPostalPrintModal } from '../services/pdfReceiptService.js';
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
        <div class="toolbar">
          <button type="button" class="btn btn-sm" id="prc-print-btn">🖨️ چاپ برچسب پستی فارسی</button>
          <button type="button" class="btn btn-primary btn-sm" id="prc-import-btn">📄 ورود رسید پست (PDF / متن / CSV)</button>
        </div>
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
  root.querySelector('#prc-print-btn')?.addEventListener('click', () => {
    const printable = state.orders.filter((o) => !o.archived && o.status !== 'cancelled');
    openPostalPrintModal(printable);
  });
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
  let reviewMode = 'all'; // 'all' | 'one'
  let oneIdx = 0;

  openDialog({
    title: '📄 ورود و تطبیق رسید پستی (PDF / CSV / متن)',
    html: `
      <div class="stack">
        <p class="small muted">
          فایل PDF رسید انبوه اداره پست یا فایل CSV/متن را انتخاب کنید (یا متن رسید را کپی کنید). سیستم کدهای ۲۴ رقمی را استخراج و با سفارش‌های ارسال‌نشده تطبیق می‌دهد.
        </p>
        <div class="toolbar">
          <label class="btn btn-gold btn-sm">
            📂 انتخاب فایل رسید (PDF / CSV / TXT)
            <input type="file" id="rcp-file" accept=".pdf,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-primary btn-sm" id="rcp-parse-btn">🔍 تحلیل متن کادر زیر</button>
        </div>
        <div class="field">
          <label for="rcp-input">متن رسید پستی (اختیاری — هر ردیف در یک خط)</label>
          <textarea class="textarea" id="rcp-input" rows="4" placeholder="مثال:
987654321098765432101111 مریم کاظمی اصفهان
987654321098765432102222 سهیل مرادی شیراز"></textarea>
        </div>
        <div id="rcp-preview"></div>
      </div>
    `,
    onMount(body, close) {
      const previewEl = body.querySelector('#rcp-preview');

      const commitApproved = () => {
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
      };

      const renderPreview = () => {
        if (!stagedRows.length) {
          previewEl.innerHTML = '<p class="small muted">هنوز کد رهگیری ۲۴ رقمی معتبری استخراج نشده است.</p>';
          return;
        }

        const approvedCount = stagedRows.filter((r) => r.approved).length;
        const matchedCount = stagedRows.filter((r) => Boolean(r.matchedOrderId)).length;

        const headerBar = `
          <div class="toolbar justify-between mb-2">
            <div class="chip-bar">
              <button type="button" class="chip ${reviewMode === 'all' ? 'active' : ''}" id="rcp-mode-all">همه کنار هم (${faNumber(stagedRows.length)})</button>
              <button type="button" class="chip ${reviewMode === 'one' ? 'active' : ''}" id="rcp-mode-one">بررسی یکی‌یکی</button>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="rcp-pick-sure">⭐ انتخاب مطمئن‌ها (${faNumber(matchedCount)})</button>
              <button type="button" class="btn btn-primary btn-sm" id="rcp-commit-btn">✅ تأیید کلی و ثبت (${faNumber(approvedCount)})</button>
            </div>
          </div>
        `;

        if (reviewMode === 'one') {
          if (oneIdx >= stagedRows.length) oneIdx = stagedRows.length - 1;
          if (oneIdx < 0) oneIdx = 0;
          const r = stagedRows[oneIdx];
          const pct = Math.round(((oneIdx + 1) / stagedRows.length) * 100);
          previewEl.innerHTML = `
            ${headerBar}
            <div class="order-card">
              <div class="toolbar justify-between">
                <strong>مرسوله ${faNumber(oneIdx + 1)} از ${faNumber(stagedRows.length)}</strong>
                <span class="pill ${r.approved ? 'pill-ok' : 'pill-bad'}">${r.approved ? 'مشتری من (تأیید)' : 'مال من نیست (رد)'}</span>
              </div>
              <progress class="bar-progress ok" max="100" value="${pct}"></progress>
              <div class="mt-2">
                <strong>${esc(r.name)} · ${esc(r.city)}</strong>
                <div class="mono ltr small">${esc(r.barcode)}</div>
              </div>
              <div class="field mt-2">
                <label>اتصال به سفارش</label>
                <select class="select" id="rcp-one-ord">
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
              <div class="toolbar justify-between mt-2">
                <div class="toolbar">
                  <button type="button" class="btn btn-sm btn-primary" id="rcp-one-mine">✓ مشتری من است</button>
                  <button type="button" class="btn btn-sm btn-danger" id="rcp-one-notmine">✕ مال من نیست</button>
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm" id="rcp-one-prev" ${oneIdx <= 0 ? 'disabled' : ''}>قبلی</button>
                  <button type="button" class="btn btn-sm" id="rcp-one-next" ${oneIdx + 1 >= stagedRows.length ? 'disabled' : ''}>بعدی</button>
                </div>
              </div>
            </div>
          `;
        } else {
          previewEl.innerHTML = `
            ${headerBar}
            <div class="scroll-y-md bar-list">
              ${stagedRows
                .map(
                  (r, idx) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(r.name)} · ${esc(r.city)}</strong>
                      <div class="mono ltr small">${esc(r.barcode)}</div>
                    </div>
                    <label class="small"><input type="checkbox" data-rcp-chk="${idx}" ${r.approved ? 'checked' : ''} /> مشتری من</label>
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
          `;
        }

        previewEl.querySelector('#rcp-mode-all')?.addEventListener('click', () => {
          reviewMode = 'all';
          renderPreview();
        });
        previewEl.querySelector('#rcp-mode-one')?.addEventListener('click', () => {
          reviewMode = 'one';
          renderPreview();
        });
        previewEl.querySelector('#rcp-pick-sure')?.addEventListener('click', () => {
          stagedRows.forEach((r) => {
            r.approved = Boolean(r.matchedOrderId);
          });
          renderPreview();
          showToast('فقط مرسوله‌های تطبیق‌یافته با سفارش انتخاب شدند.', 'ok');
        });
        previewEl.querySelector('#rcp-commit-btn')?.addEventListener('click', commitApproved);

        previewEl.querySelector('#rcp-one-ord')?.addEventListener('change', (e) => {
          stagedRows[oneIdx].matchedOrderId = e.target.value;
        });
        previewEl.querySelector('#rcp-one-mine')?.addEventListener('click', () => {
          stagedRows[oneIdx].approved = true;
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-notmine')?.addEventListener('click', () => {
          stagedRows[oneIdx].approved = false;
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-prev')?.addEventListener('click', () => {
          if (oneIdx > 0) oneIdx -= 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-next')?.addEventListener('click', () => {
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });

        previewEl.querySelectorAll('[data-rcp-chk]').forEach((chk) => {
          chk.addEventListener('change', () => {
            stagedRows[Number(chk.dataset.rcpChk)].approved = chk.checked;
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-ord]').forEach((sel) => {
          sel.addEventListener('change', () => {
            stagedRows[Number(sel.dataset.rcpOrd)].matchedOrderId = sel.value;
          });
        });
      };

      body.querySelector('#rcp-file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const { rawText } = await extractReceiptFromFile(file);
          const inputEl = body.querySelector('#rcp-input');
          if (inputEl) inputEl.value = rawText.slice(0, 8000);
          stagedRows = parsePostalReceiptText(rawText, orders);
          oneIdx = 0;
          if (!stagedRows.length) {
            showToast('کد رهگیری ۲۴ رقمی در فایل پیدا نشد. اگر PDF اسکن‌شده است متن رسید را وارد کنید.', 'warn');
          } else {
            showToast(`${faNumber(stagedRows.length)} کد رهگیری ۲۴ رقمی استخراج شد.`, 'ok');
          }
          renderPreview();
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل رسید', 'bad');
        }
        e.target.value = '';
      });

      body.querySelector('#rcp-parse-btn')?.addEventListener('click', () => {
        const text = body.querySelector('#rcp-input').value;
        stagedRows = parsePostalReceiptText(text, orders);
        oneIdx = 0;
        renderPreview();
      });
    },
  });
}
