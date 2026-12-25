/**
 * دیالوگ‌های تخصصی تب «مطالبات و تسویه‌ها» (گام ۴):
 * 1. ورود اکسل/CSV/متن فروش پلتفرم + نگاشت هوشمند ستون‌ها + تطبیق ۳ سطحی با پیش‌نمایش و اتصال دستی
 * 2. ثبت/ویرایش تسویه واریزی (هفتگی/ماهانه/دستی) با عکس و متن رسید، استخراج خودکار، FIFO/دستی و پیش‌نمایش اثر بر موجودی حساب
 * 3. گزارش اختلاف تسویه و کارمزد به تفکیک پلتفرم و سفارش + خروجی CSV امن
 * 4. نمایشگر عکس و متن رسید تسویه
 */

import { esc, safeImageDataUrl } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { readSpreadsheetFile } from '../services/xlsxService.js';
import { saveReceiptPhoto, getReceiptPhoto } from '../services/photoStore.js';
import { openDialog, showToast } from '../ui/feedback.js';
import {
  accRepo,
  Money,
  Reports,
  Reconcile,
  buildSafeCsv,
  resolvePlatformDefaultAccountId,
} from '../core/accountingEngine.js';

function fmt(n, masked) {
  return Money.format(n, { masked });
}

const MATCH_STATUS_META = Object.freeze({
  matched: { label: 'تطبیق کامل', cls: 'pill-ok' },
  fee_diff: { label: 'اختلاف کارمزد', cls: 'pill-warn' },
  amount_diff: { label: 'اختلاف مبلغ', cls: 'pill-bad' },
  unmatched_platform: { label: 'فقط در پلتفرم', cls: 'pill-bad' },
  unmatched_system: { label: 'فقط در سیستم ما', cls: 'pill-warn' },
  ignored: { label: 'نادیده‌گرفته‌شده', cls: 'pill-muted' },
});

const COL_FIELDS = Object.freeze([
  { key: 'platformOrderRef', label: 'کد سفارش / رهگیری پلتفرم *' },
  { key: 'saleDate', label: 'تاریخ فروش *' },
  { key: 'grossAmount', label: 'مبلغ کل فروش *' },
  { key: 'feeAmount', label: 'کارمزد پلتفرم' },
  { key: 'netAmount', label: 'مبلغ خالص قابل دریافت' },
  { key: 'customerName', label: 'نام مشتری' },
  { key: 'customerPhone', label: 'موبایل مشتری' },
]);

/**
 * 1) دیالوگ ورود فایل اکسل/CSV یا متن فروش پلتفرم + نگاشت ستون + تطبیق ۳ سطحی با پیش‌نمایش
 */
export function openPlatformImportModal({ state, accData, omMap, actor, masked, defaultPlatform = 'snap' }) {
  const platforms = (accData.platformConfigs || []).filter((p) => p && !p.deletedAt && p.isInstallment !== false);
  const initialPlat = platforms.some((p) => p.key === defaultPlatform) ? defaultPlatform : (platforms[0]?.key || 'snap');

  let rawHeaders = [];
  let rawRows = [];
  let currentMapping = {};
  let currentPreview = null; // { mapped, recon }
  let activeFilter = 'all';

  openDialog({
    title: '📥 ورود داده‌های فروش پلتفرم و تطبیق ۳ سطحی',
    bottomSheet: true,
    html: `
      <div class="view-container gap-sm" id="plat-imp-root">
        <div class="form-grid-2">
          <div class="field">
            <label for="pi-plat">پلتفرم قسطی *</label>
            <select class="select" id="pi-plat">
              ${platforms.map((p) => `<option value="${esc(p.key)}" ${p.key === initialPlat ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="pi-file">آپلود فایل اکسل / CSV پلتفرم</label>
            <input type="file" class="input" id="pi-file" accept=".xlsx,.xls,.csv,.txt" />
          </div>
        </div>

        <div class="field">
          <label for="pi-paste">یا چسباندن مستقیم ردیف‌های جدول (با سطر عنوان ستون‌ها)</label>
          <textarea class="textarea ltr" id="pi-paste" rows="3" placeholder="کد سفارش&#9;تاریخ&#9;مبلغ کل&#9;کارمزد&#9;موبایل&#9;نام مشتری"></textarea>
        </div>

        <div class="toolbar justify-between">
          <label class="checkbox-inline small">
            <input type="checkbox" id="pi-is-rial" />
            <span>مبالغ فایل به <strong>ریال</strong> است (تبدیل خودکار ÷۱۰ به تومان)</span>
          </label>
          <button type="button" class="btn btn-sm" id="pi-parse-paste-btn">📋 خواندن متن چسبانده‌شده</button>
        </div>

        <div id="pi-mapping-box" class="panel" hidden>
          <div class="panel-header">
            <h4>🧭 نگاشت ستون‌ها (ذخیره خودکار برای دفعات بعد)</h4>
            <button type="button" class="btn btn-primary btn-sm" id="pi-run-recon-btn">🔍 اجرای تطبیق و پیش‌نمایش</button>
          </div>
          <div class="form-grid-2" id="pi-mapping-fields"></div>
        </div>

        <div id="pi-preview-box" class="view-container gap-sm" hidden>
          <div id="pi-summary-bar" class="toolbar gap-xs"></div>
          <div class="toolbar gap-xs" id="pi-filter-bar">
            <button type="button" class="btn btn-sm btn-primary" data-pi-flt="all">همه</button>
            <button type="button" class="btn btn-sm" data-pi-flt="matched">تطبیق کامل</button>
            <button type="button" class="btn btn-sm" data-pi-flt="fee_diff">اختلاف کارمزد</button>
            <button type="button" class="btn btn-sm" data-pi-flt="amount_diff">اختلاف مبلغ</button>
            <button type="button" class="btn btn-sm" data-pi-flt="unmatched_platform">فقط در پلتفرم</button>
            <button type="button" class="btn btn-sm" data-pi-flt="unmatched_system">فقط در سیستم</button>
          </div>
          <div id="pi-preview-list" class="u-card-grid"></div>
          <div class="toolbar justify-end">
            <button type="button" class="btn btn-primary" id="pi-confirm-apply-btn">✅ تأیید و ثبت تطبیق</button>
          </div>
        </div>
      </div>
    `,
    onMount(body, close) {
      const platSel = body.querySelector('#pi-plat');
      const fileInp = body.querySelector('#pi-file');
      const pasteInp = body.querySelector('#pi-paste');
      const rialChk = body.querySelector('#pi-is-rial');
      const mapBox = body.querySelector('#pi-mapping-box');
      const mapFieldsEl = body.querySelector('#pi-mapping-fields');
      const prevBox = body.querySelector('#pi-preview-box');
      const sumBar = body.querySelector('#pi-summary-bar');
      const listEl = body.querySelector('#pi-preview-list');

      const buildOrderOptions = (platKey, selectedOrderId) => {
        const opts = ['<option value="">— بدون اتصال به سفارش —</option>'];
        for (const o of state.orders || []) {
          if (!o || o.archived) continue;
          const om = omMap?.[o.id] || {};
          if (om.cancelled || o.status === 'cancelled' || om.depositOnly) continue;
          opts.push(
            `<option value="${esc(o.id)}" ${selectedOrderId === o.id ? 'selected' : ''}>#${faOrderCode(o.code, o.id)} · ${esc(o.customerName)} · ${esc(o.date)} (${esc(fmt(o.amount, masked))})</option>`
          );
        }
        return opts.join('');
      };

      const renderMappingUI = () => {
        const platKey = platSel.value;
        const savedMap = accData.settings?.platformColumnMappings?.[platKey] || null;
        currentMapping = Reconcile.detectPlatformColumns(rawHeaders, savedMap);
        mapFieldsEl.innerHTML = COL_FIELDS.map(
          (f) => `
            <div class="field">
              <label for="pmap-${esc(f.key)}">${esc(f.label)}</label>
              <select class="select" id="pmap-${esc(f.key)}" data-pmap-key="${esc(f.key)}">
                <option value="">— انتخاب نشده —</option>
                ${rawHeaders.map((h) => `<option value="${esc(h)}" ${currentMapping[f.key] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}
              </select>
            </div>
          `
        ).join('');
        mapBox.hidden = false;
        prevBox.hidden = true;
        currentPreview = null;
      };

      const renderPreviewList = () => {
        if (!currentPreview) return;
        const { mapped, recon } = currentPreview;
        const s = recon.summary;

        sumBar.innerHTML = `
          <span class="pill pill-info">ردیف معتبر: ${faNumber(mapped.summary.validCount)}</span>
          ${mapped.summary.duplicateCount ? `<span class="pill pill-warn">تکراری ردشده: ${faNumber(mapped.summary.duplicateCount)}</span>` : ''}
          ${mapped.summary.errorCount ? `<span class="pill pill-bad">خطادار: ${faNumber(mapped.summary.errorCount)}</span>` : ''}
          <span class="pill pill-ok">تطبیق کامل: ${faNumber(s.matched)}</span>
          ${s.feeDiff ? `<span class="pill pill-warn">اختلاف کارمزد: ${faNumber(s.feeDiff)}</span>` : ''}
          ${s.amountDiff ? `<span class="pill pill-bad">اختلاف مبلغ: ${faNumber(s.amountDiff)}</span>` : ''}
          ${s.unmatchedPlatform ? `<span class="pill pill-bad">فقط در پلتفرم: ${faNumber(s.unmatchedPlatform)}</span>` : ''}
          ${s.unmatchedSystem ? `<span class="pill pill-warn">فقط در سیستم: ${faNumber(s.unmatchedSystem)}</span>` : ''}
        `;

        const platKey = platSel.value;
        if (activeFilter === 'unmatched_system') {
          listEl.innerHTML = recon.unmatchedSystem.length
            ? recon.unmatchedSystem
                .map(
                  (u) => `<article class="u-card tone-warn">
                    <div class="toolbar justify-between">
                      <strong>#${faOrderCode(u.code, u.orderId)} · ${esc(u.customerName)}</strong>
                      <span class="pill pill-warn">فقط در سیستم ما</span>
                    </div>
                    <div class="small muted">📅 ${esc(u.date)} · ${esc(u.product)}</div>
                    <div class="pay-inline-grid small">
                      <span>فروش: <strong>${esc(fmt(u.systemGross, masked))}</strong></span>
                      <span>کارمزد انتظاری: <strong>${esc(fmt(u.systemExpectedFee, masked))}</strong></span>
                      <span>خالص: <strong>${esc(fmt(u.expectedNet, masked))}</strong></span>
                    </div>
                  </article>`
                )
                .join('')
            : '<div class="empty-state">همه‌ی سفارش‌های سیستم در فایل پلتفرم یافت شدند 🎉</div>';
          return;
        }

        const filtered = recon.rows.filter((r) => activeFilter === 'all' || r.matchStatus === activeFilter);
        listEl.innerHTML = filtered.length
          ? filtered
              .map((r, idx) => {
                const origIdx = recon.rows.indexOf(r);
                const meta = MATCH_STATUS_META[r.matchStatus] || { label: r.matchStatus, cls: 'pill-muted' };
                return `<article class="u-card tone-${r.matchStatus === 'matched' ? 'ok' : r.matchStatus === 'fee_diff' ? 'warn' : 'bad'}">
                  <div class="toolbar justify-between">
                    <strong class="ltr">#${esc(r.platformOrderRef)}</strong>
                    <span class="pill ${esc(meta.cls)}">${esc(meta.label)}</span>
                  </div>
                  <div class="small muted">
                    📅 ${esc(r.saleDate)} ${r.customerRef ? `· 👤 ${esc(r.customerRef)}` : ''}
                    ${r.matchReason ? `· ${esc(r.matchReason)}` : ''}
                  </div>
                  <div class="pay-inline-grid small">
                    <span>مبلغ پلتفرم: <strong class="toman-amt">${esc(fmt(r.grossAmount, masked))}</strong></span>
                    <span>کارمزد واقعی: <strong class="toman-amt">${esc(fmt(r.feeAmount, masked))}</strong></span>
                    <span>خالص: <strong class="toman-amt">${esc(fmt(r.netAmount, masked))}</strong></span>
                  </div>
                  ${
                    r.amountDiff !== 0 || r.feeDiff !== 0
                      ? `<div class="small">
                          ${r.amountDiff !== 0 ? `<span class="bad-text">اختلاف مبلغ: ${esc(fmt(r.amountDiff, masked))}</span> ` : ''}
                          ${r.feeDiff !== 0 ? `<span class="warn-text">اختلاف کارمزد: ${esc(fmt(r.feeDiff, masked))}</span>` : ''}
                        </div>`
                      : ''
                  }
                  <div class="field">
                    <label for="pi-link-${idx}" class="small">اتصال به سفارش سیستم (اصلاح دستی)</label>
                    <select class="select" id="pi-link-${idx}" data-pi-link-idx="${origIdx}">
                      ${buildOrderOptions(platKey, r.matchedOrderId)}
                    </select>
                  </div>
                </article>`;
              })
              .join('')
          : '<div class="empty-state">ردیفی در این فیلتر وجود ندارد.</div>';

        listEl.querySelectorAll('[data-pi-link-idx]').forEach((sel) => {
          sel.addEventListener('change', () => {
            const idx = Number(sel.dataset.piLinkIdx);
            const row = currentPreview?.recon?.rows?.[idx];
            if (!row) return;
            const chosenId = sel.value || null;
            row.matchedOrderId = chosenId;
            if (!chosenId) {
              row.matchStatus = 'unmatched_platform';
              row.matchReason = 'قطع اتصال دستی';
            } else {
              const ord = (state.orders || []).find((o) => o.id === chosenId);
              const ordGross = Math.round(Number(ord?.amount || 0));
              row.amountDiff = row.grossAmount - ordGross;
              row.matchStatus = row.amountDiff !== 0 ? 'amount_diff' : 'matched';
              row.matchReason = 'اتصال دستی توسط کاربر';
            }
            renderPreviewList();
          });
        });
      };

      const runRecon = () => {
        if (!rawRows.length) {
          showToast('ابتدا فایل اکسل/CSV را انتخاب یا متن جدول را بچسبانید.', 'warn');
          return;
        }
        const mapping = {};
        mapFieldsEl.querySelectorAll('[data-pmap-key]').forEach((sel) => {
          mapping[sel.dataset.pmapKey] = sel.value;
        });
        currentMapping = mapping;
        if (!mapping.platformOrderRef || !mapping.saleDate || !mapping.grossAmount) {
          showToast('ستون‌های «کد سفارش پلتفرم»، «تاریخ فروش» و «مبلغ کل» الزامی هستند.', 'bad');
          return;
        }
        const platKey = platSel.value;
        const mapped = Reconcile.mapSpreadsheetToPlatformSales(rawRows, mapping, {
          platform: platKey,
          isRial: Boolean(rialChk.checked),
          existingSales: accData.platformSales || [],
        });
        if (!mapped.validRows.length) {
          const msg = mapped.summary.duplicateCount
            ? `همه ${faNumber(mapped.summary.duplicateCount)} ردیف قبلاً ثبت شده‌اند (تکراری).`
            : mapped.errorRows[0]?.reason || 'هیچ ردیف معتبری یافت نشد.';
          showToast(msg, 'warn');
          return;
        }
        const recon = Reconcile.matchPlatformSales(mapped.validRows, state.orders || [], {
          platform: platKey,
          omMap,
          orderFin: accData.orderFin || {},
          platformConfigs: accData.platformConfigs || null,
          settings: accData.settings || null,
          existingSales: accData.platformSales || [],
        });
        currentPreview = { mapped, recon };
        activeFilter = 'all';
        prevBox.hidden = false;
        renderPreviewList();
      };

      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        try {
          const parsed = await readSpreadsheetFile(file);
          let headers = [];
          let rows = [];
          if (Array.isArray(parsed)) {
            const nonEmpty = parsed.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
            if (nonEmpty.length > 1) {
              headers = nonEmpty[0].map((h, i) => String(h ?? '').trim() || `col_${i + 1}`);
              rows = nonEmpty.slice(1).map((r) => {
                const obj = {};
                headers.forEach((h, i) => { obj[h] = r[i] ?? ''; });
                return obj;
              });
            }
          } else if (Array.isArray(parsed?.rows)) {
            rows = parsed.rows;
            headers = parsed.headers || Object.keys(rows[0] || {});
          }
          if (!rows.length) {
            showToast('فایل انتخاب‌شده ردیف داده‌ای ندارد.', 'warn');
            return;
          }
          rawHeaders = headers;
          rawRows = rows;
          renderMappingUI();
          showToast(`${faNumber(rawRows.length)} ردیف از فایل خوانده شد. نگاشت ستون‌ها را بررسی و تطبیق را اجرا کنید.`, 'ok');
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل.', 'bad');
        }
      });

      body.querySelector('#pi-parse-paste-btn')?.addEventListener('click', () => {
        const parsed = Reconcile.parsePastedDelimitedText(pasteInp.value);
        if (!parsed.rows.length) {
          showToast('حداقل یک سطر عنوان و یک سطر داده در کادر متن بچسبانید.', 'warn');
          return;
        }
        rawHeaders = parsed.headers;
        rawRows = parsed.rows;
        renderMappingUI();
        showToast(`${faNumber(rawRows.length)} ردیف از متن استخراج شد.`, 'ok');
      });

      platSel?.addEventListener('change', () => {
        if (rawHeaders.length) renderMappingUI();
      });

      body.querySelector('#pi-run-recon-btn')?.addEventListener('click', runRecon);

      body.querySelectorAll('[data-pi-flt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeFilter = btn.dataset.piFlt || 'all';
          body.querySelectorAll('[data-pi-flt]').forEach((b) => b.classList.toggle('btn-primary', b === btn));
          renderPreviewList();
        });
      });

      let applying = false;
      body.querySelector('#pi-confirm-apply-btn')?.addEventListener('click', () => {
        if (applying || !currentPreview?.recon?.rows?.length) return;
        applying = true;
        try {
          const platKey = platSel.value;
          accRepo.savePlatformColumnMapping(platKey, currentMapping, { actor });
          const res = accRepo.applyMatchedPlatformSales(currentPreview.recon.rows, {
            platform: platKey,
            actor,
          });
          showToast(
            `تطبیق ثبت شد: ${faNumber(res.inserted.length)} جدید، ${faNumber(res.updated.length)} به‌روزرسانی، ${faNumber(res.skipped.length + currentPreview.mapped.summary.duplicateCount)} تکراری.`,
            'ok'
          );
          close();
        } catch (err) {
          applying = false;
          showToast(err.message, 'bad');
        }
      });
    },
  });
}

/**
 * 2) دیالوگ ثبت / ویرایش تسویه واریزی پلتفرم (با عکس و متن رسید، FIFO/دستی و پیش‌نمایش اثر بر موجودی)
 */
export function openSettlementEntryModal({
  state,
  accData,
  omMap,
  rec,
  actor,
  masked,
  editingSettlement = null,
  defaultPlatform = 'snap',
}) {
  const isEdit = Boolean(editingSettlement);
  const platforms = (accData.platformConfigs || []).filter((p) => p && !p.deletedAt && p.isInstallment !== false);
  const activeAccounts = (accData.accounts || []).filter((a) => a && !a.deletedAt && a.active !== false);
  const balances = Reports.computeAccountBalances(state.orders || [], accData, omMap);
  const balanceByAccId = new Map(balances.map((b) => [b.id, b.computedBalance ?? b.balance ?? 0]));

  const initPlat = editingSettlement?.platform || (platforms.some((p) => p.key === defaultPlatform) ? defaultPlatform : (platforms[0]?.key || 'snap'));
  const initAccId = editingSettlement?.accountId || resolvePlatformDefaultAccountId(accData, initPlat);

  let uploadedReceiptId = editingSettlement?.receiptImageId || '';
  let allocMode = editingSettlement?.allocations?.length ? 'manual' : 'fifo';

  openDialog({
    title: isEdit ? '✏️ ویرایش تسویه پلتفرم' : '💰 ثبت تسویه واریزی پلتفرم (با رسید)',
    bottomSheet: true,
    html: `
      <form id="plat-settle-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="ps-plat">پلتفرم *</label>
            <select class="select" id="ps-plat" ${isEdit ? 'disabled' : ''}>
              ${platforms.map((p) => `<option value="${esc(p.key)}" ${p.key === initPlat ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="ps-kind">نوع تسویه</label>
            <select class="select" id="ps-kind">
              <option value="weekly" ${(editingSettlement?.kind || 'weekly') === 'weekly' ? 'selected' : ''}>هفتگی</option>
              <option value="monthly" ${editingSettlement?.kind === 'monthly' ? 'selected' : ''}>ماهانه</option>
              <option value="manual" ${editingSettlement?.kind === 'manual' ? 'selected' : ''}>دستی / موردی</option>
            </select>
          </div>
          <div class="field">
            <label for="ps-date">تاریخ واریز (شمسی) *</label>
            <input class="input ltr" id="ps-date" value="${esc(editingSettlement?.receivedDate || toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="ps-amount">مبلغ واریزی واقعی (تومان) *</label>
            <input class="input ltr" id="ps-amount" value="${editingSettlement?.amount || ''}" placeholder="مثلاً 4450000" required />
          </div>
          <div class="field">
            <label for="ps-acc">حساب مقصد واریز *</label>
            <select class="select" id="ps-acc" required>
              ${activeAccounts
                .map(
                  (a) =>
                    `<option value="${esc(a.id)}" ${a.id === initAccId ? 'selected' : ''}>${esc(a.name)}${a.last4 ? ` (****${faNumber(a.last4)})` : ''}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="ps-note">توضیح / شماره پیگیری</label>
            <input class="input" id="ps-note" value="${esc(editingSettlement?.note || '')}" placeholder="مثلاً تسویه هفته دوم خرداد" />
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="ps-receipt-file">ضمیمه عکس رسید (JPG/PNG/WebP)</label>
            <input type="file" class="input" id="ps-receipt-file" accept="image/jpeg,image/png,image/webp" />
            <div class="small muted" id="ps-receipt-status">${uploadedReceiptId ? '✅ رسید پیوست شده است' : 'اختیاری — برای مستندسازی واریز'}</div>
          </div>
          <div class="field">
            <label for="ps-receipt-text">متن رسید (پیامک بانکی / متن PDF)</label>
            <textarea class="textarea" id="ps-receipt-text" rows="2" placeholder="متن پیامک یا رسید واریز را اینجا بچسبانید...">${esc(editingSettlement?.receiptText || '')}</textarea>
            <button type="button" class="btn btn-sm" id="ps-extract-receipt-btn">🔍 استخراج مبلغ/تاریخ از متن رسید</button>
          </div>
        </div>
        <div id="ps-extract-hint" class="small muted" hidden></div>

        <div class="panel">
          <div class="panel-header">
            <h4>🔗 تخصیص تسویه به سفارش‌ها</h4>
            <div class="toolbar gap-xs">
              <button type="button" class="btn btn-sm ${allocMode === 'fifo' ? 'btn-primary' : ''}" id="ps-mode-fifo">خودکار (FIFO قدیمی‌ترین اول)</button>
              <button type="button" class="btn btn-sm ${allocMode === 'manual' ? 'btn-primary' : ''}" id="ps-mode-manual">انتخاب دستی سفارش‌ها</button>
            </div>
          </div>
          <div id="ps-alloc-preview" class="small"></div>
          <div id="ps-manual-orders" class="view-container gap-xs" hidden></div>
        </div>

        <div id="ps-balance-impact" class="panel small"></div>

        <div class="toolbar justify-end gap-xs">
          ${!isEdit || editingSettlement?.status === 'draft' ? '<button type="button" class="btn btn-sm" id="ps-save-draft-btn">💾 ذخیره به‌عنوان پیش‌نویس</button>' : ''}
          <button type="submit" class="btn btn-primary">${isEdit && editingSettlement?.status === 'confirmed' ? '✅ ذخیره اصلاح تسویه' : '✅ ثبت و تأیید نهایی (اثر روی موجودی)'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const platSel = body.querySelector('#ps-plat');
      const kindSel = body.querySelector('#ps-kind');
      const dateInp = body.querySelector('#ps-date');
      const amtInp = body.querySelector('#ps-amount');
      const accSel = body.querySelector('#ps-acc');
      const noteInp = body.querySelector('#ps-note');
      const recFileInp = body.querySelector('#ps-receipt-file');
      const recStatusEl = body.querySelector('#ps-receipt-status');
      const recTextInp = body.querySelector('#ps-receipt-text');
      const hintBox = body.querySelector('#ps-extract-hint');
      const allocPrevEl = body.querySelector('#ps-alloc-preview');
      const manualBox = body.querySelector('#ps-manual-orders');
      const impactBox = body.querySelector('#ps-balance-impact');
      const btnFifo = body.querySelector('#ps-mode-fifo');
      const btnManual = body.querySelector('#ps-mode-manual');

      const manualSelectedIds = new Set((editingSettlement?.allocations || []).map((a) => a.orderId).filter(Boolean));

      const getPendingForPlatform = (platKey) => {
        const bucket = (rec.platforms || []).find((p) => p.platform === platKey);
        if (!bucket) return [];
        return (bucket.orders || []).filter((o) => o.remainingOrderNet > 0 || manualSelectedIds.has(o.orderId));
      };

      const computeCurrentAllocations = () => {
        const parsed = Money.parseToman(amtInp.value, { strictInt: true });
        const amtVal = parsed.ok ? parsed.value : 0;
        const pend = getPendingForPlatform(platSel.value);
        if (allocMode === 'manual') {
          const chosen = pend.filter((o) => manualSelectedIds.has(o.orderId));
          return Reconcile.allocateSettlementFIFO(amtVal, chosen);
        }
        return Reconcile.allocateSettlementFIFO(amtVal, pend);
      };

      const renderManualList = () => {
        const pend = getPendingForPlatform(platSel.value);
        if (allocMode !== 'manual') {
          manualBox.hidden = true;
          return;
        }
        manualBox.hidden = false;
        manualBox.innerHTML = pend.length
          ? pend
              .map(
                (o) => `<label class="checkbox-inline small">
                  <input type="checkbox" class="ps-man-chk" value="${esc(o.orderId)}" ${manualSelectedIds.has(o.orderId) ? 'checked' : ''} />
                  <span>#${faOrderCode(o.code, o.orderId)} · ${esc(o.date)} · ${esc(o.customerName)} — مانده: <strong>${esc(fmt(o.remainingOrderNet || o.expectedNet, masked))}</strong></span>
                </label>`
              )
              .join('')
          : '<div class="small muted">سفارش تسویه‌نشده‌ای برای این پلتفرم وجود ندارد.</div>';

        manualBox.querySelectorAll('.ps-man-chk').forEach((chk) => {
          chk.addEventListener('change', () => {
            if (chk.checked) manualSelectedIds.add(chk.value);
            else manualSelectedIds.delete(chk.value);
            refreshPreviews();
          });
        });
      };

      const refreshPreviews = () => {
        const parsed = Money.parseToman(amtInp.value, { strictInt: true });
        const amtVal = parsed.ok ? parsed.value : 0;
        const allocRes = computeCurrentAllocations();

        allocPrevEl.innerHTML = `
          <div>تخصیص به <strong>${faNumber(allocRes.allocations.length)}</strong> سفارش: <strong class="ok-text toman-amt">${esc(fmt(allocRes.allocatedTotal, masked))}</strong></div>
          ${
            allocRes.unallocatedAmount > 0
              ? `<div class="warn-text">پیش‌دریافت از پلتفرم (مبلغ تخصیص‌نیافته): <strong class="toman-amt">${esc(fmt(allocRes.unallocatedAmount, masked))}</strong></div>`
              : ''
          }
        `;

        const accObj = activeAccounts.find((a) => a.id === accSel.value);
        const curBal = balanceByAccId.get(accSel.value) ?? 0;
        const prevContribution =
          isEdit && editingSettlement?.status === 'confirmed' && editingSettlement?.accountId === accSel.value
            ? Number(editingSettlement.amount || 0)
            : 0;
        const delta = amtVal - prevContribution;
        const nextBal = curBal + delta;

        impactBox.innerHTML = `
          <strong>🏦 پیش‌نمایش اثر بر موجودی حساب «${esc(accObj?.name || 'انتخابی')}» پس از تأیید:</strong>
          <div class="pay-inline-grid mt-1">
            <span>موجودی فعلی: <strong class="toman-amt">${esc(fmt(curBal, masked))}</strong></span>
            <span>تغییر موجودی: <strong class="${delta >= 0 ? 'ok-text' : 'bad-text'} toman-amt">${delta >= 0 ? '+' : ''}${esc(fmt(delta, masked))}</strong></span>
            <span>موجودی جدید: <strong class="toman-amt">${esc(fmt(nextBal, masked))}</strong></span>
          </div>
        `;
      };

      platSel?.addEventListener('change', () => {
        const defAcc = resolvePlatformDefaultAccountId(accData, platSel.value);
        if (defAcc && activeAccounts.some((a) => a.id === defAcc)) accSel.value = defAcc;
        manualSelectedIds.clear();
        renderManualList();
        refreshPreviews();
      });

      amtInp?.addEventListener('input', refreshPreviews);
      accSel?.addEventListener('change', refreshPreviews);

      btnFifo?.addEventListener('click', () => {
        allocMode = 'fifo';
        btnFifo.classList.add('btn-primary');
        btnManual.classList.remove('btn-primary');
        renderManualList();
        refreshPreviews();
      });

      btnManual?.addEventListener('click', () => {
        allocMode = 'manual';
        btnManual.classList.add('btn-primary');
        btnFifo.classList.remove('btn-primary');
        renderManualList();
        refreshPreviews();
      });

      recFileInp?.addEventListener('change', async () => {
        const file = recFileInp.files?.[0];
        if (!file) return;
        try {
          recStatusEl.textContent = 'در حال فشرده‌سازی و ذخیره رسید...';
          const saved = await saveReceiptPhoto(file, { kind: 'settlement', caption: `رسید تسویه ${platSel.value}` });
          uploadedReceiptId = saved.id;
          recStatusEl.textContent = '✅ عکس رسید با موفقیت ذخیره شد.';
          showToast('عکس رسید پیوست شد.', 'ok');
        } catch (err) {
          recStatusEl.textContent = '⚠️ خطا در پیوست عکس رسید';
          showToast(err.message, 'bad');
        }
      });

      body.querySelector('#ps-extract-receipt-btn')?.addEventListener('click', () => {
        const res = Reconcile.extractSettlementReceiptHints(recTextInp.value);
        if (res.amount && res.amount > 0) amtInp.value = String(res.amount);
        if (res.date) dateInp.value = res.date;
        if (res.trackingCode && !noteInp.value.trim()) noteInp.value = `کد پیگیری: ${res.trackingCode}`;
        const confLabel = res.confidence === 'high' ? 'اطمینان بالا' : res.confidence === 'medium' ? 'اطمینان متوسط' : 'اطمینان پایین ⚠️';
        hintBox.hidden = false;
        hintBox.innerHTML = `
          <span class="pill ${res.confidence === 'high' ? 'pill-ok' : res.confidence === 'medium' ? 'pill-info' : 'pill-warn'}">${esc(confLabel)}</span>
          ${res.warnings.length ? `<span class="small warn-text">${esc(res.warnings.join(' · '))}</span>` : '<span class="small ok-text">مقادیر از متن رسید استخراج شد؛ لطفاً بررسی و تأیید کنید.</span>'}
        `;
        refreshPreviews();
      });

      let submitting = false;
      const persistSettlement = (confirmNow) => {
        if (submitting) return;
        const amtParsed = Money.parseToman(amtInp.value, { strictInt: true });
        if (!amtParsed.ok || amtParsed.value <= 0) {
          showToast(amtParsed.ok ? 'مبلغ واریزی باید بزرگ‌تر از صفر باشد.' : amtParsed.error, 'bad');
          return;
        }
        const allocRes = computeCurrentAllocations();
        submitting = true;
        try {
          const saved = accRepo.saveSettlement(
            {
              id: editingSettlement?.id,
              platform: platSel.value,
              kind: kindSel.value,
              receivedDate: dateInp.value.trim(),
              amount: amtParsed.value,
              accountId: accSel.value,
              receiptImageId: uploadedReceiptId,
              receiptText: recTextInp.value.trim(),
              allocations: allocRes.allocations,
              note: noteInp.value.trim(),
            },
            { expectedVersion: editingSettlement?.version ?? null, actor }
          );
          if (confirmNow && saved.status !== 'confirmed') {
            accRepo.confirmSettlement(saved.id, { expectedVersion: saved.version, actor });
            showToast('تسویه ثبت و تأیید نهایی شد؛ موجودی حساب به‌روزرسانی گردید.', 'ok');
          } else {
            showToast(confirmNow ? 'اصلاح تسویه تأییدشده ذخیره شد.' : 'پیش‌نویس تسویه ذخیره شد (تا تأیید، روی موجودی اثر ندارد).', 'ok');
          }
          close();
        } catch (err) {
          submitting = false;
          showToast(err.message, 'bad');
        }
      };

      body.querySelector('#ps-save-draft-btn')?.addEventListener('click', () => persistSettlement(false));
      body.querySelector('#plat-settle-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        persistSettlement(true);
      });

      renderManualList();
      refreshPreviews();
    },
  });
}

/**
 * 3) دیالوگ گزارش اختلاف تسویه و کارمزد به تفکیک پلتفرم و سفارش
 */
export function openDiscrepancyReportModal({ rec, accData, masked, canCsv }) {
  const report = Reconcile.computeDiscrepancyReport(rec, accData);

  openDialog({
    title: '⚠️ گزارش اختلاف تسویه و کارمزد پلتفرم‌ها',
    bottomSheet: true,
    html: `
      <div class="view-container gap-sm">
        <div class="kpi-grid acc-kpi-2x2">
          <div class="kpi-card">
            <span class="kpi-label">خالص مورد انتظار</span>
            <strong class="kpi-value toman-amt">${esc(fmt(report.totals.totalExpectedNet, masked))}</strong>
          </div>
          <div class="kpi-card ok-bar">
            <span class="kpi-label">واریز تأییدشده</span>
            <strong class="kpi-value toman-amt">${esc(fmt(report.totals.totalConfirmedSettled, masked))}</strong>
          </div>
          <div class="kpi-card warn-bar">
            <span class="kpi-label">اختلاف تسویه (مانده)</span>
            <strong class="kpi-value toman-amt">${esc(fmt(report.totals.totalSettlementGap, masked))}</strong>
          </div>
          <div class="kpi-card ${report.totals.totalFeeVariance > 0 ? 'bad-bar' : 'ok-bar'}">
            <span class="kpi-label">اختلاف کارمزد کل</span>
            <strong class="kpi-value toman-amt">${esc(fmt(report.totals.totalFeeVariance, masked))}</strong>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h4>🏦 مقایسه به تفکیک پلتفرم</h4>
            ${canCsv ? '<button type="button" class="btn btn-sm" id="disc-csv-btn">⬇️ خروجی CSV اختلاف‌ها</button>' : ''}
          </div>
          <div class="u-card-grid">
            ${report.platformSummary
              .map(
                (p) => `<article class="u-card tone-${p.settlementGap > 0 ? 'warn' : 'ok'}">
                  <div class="toolbar justify-between">
                    <strong>${esc(p.label)}</strong>
                    <span class="pill pill-info">${faNumber(p.ordersCount)} سفارش</span>
                  </div>
                  <div class="pay-inline-grid small">
                    <span>خالص مورد انتظار: <strong class="toman-amt">${esc(fmt(p.expectedNetTotal, masked))}</strong></span>
                    <span>واریزی واقعی: <strong class="ok-text toman-amt">${esc(fmt(p.confirmedSettled, masked))}</strong></span>
                    <span>مانده / اختلاف: <strong class="${p.settlementGap > 0 ? 'warn-text' : 'ok-text'} toman-amt">${esc(fmt(p.settlementGap, masked))}</strong></span>
                    <span>اختلاف کارمزد: <strong class="${p.feeVarianceTotal > 0 ? 'bad-text' : 'ok-text'} toman-amt">${esc(fmt(p.feeVarianceTotal, masked))}</strong></span>
                  </div>
                </article>`
              )
              .join('')}
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h4>🔎 سفارش‌های دارای اختلاف کارمزد یا مبلغ (${faNumber(report.orderVariances.length)})</h4>
          </div>
          ${
            report.orderVariances.length
              ? `<div class="u-card-grid">
                  ${report.orderVariances
                    .slice(0, 60)
                    .map(
                      (v) => `<article class="u-card tone-${v.grossVariance !== 0 || v.feeVariance > 0 ? 'bad' : 'warn'}">
                        <div class="toolbar justify-between">
                          <strong>#${faOrderCode(v.code, v.orderId)} · ${esc(v.customerName)}</strong>
                          <span class="pill pill-info">${esc(v.platformLabel)}</span>
                        </div>
                        <div class="small muted">📅 ${esc(v.date)} ${v.platformOrderRef ? `· کد پلتفرم: ${esc(v.platformOrderRef)}` : ''}</div>
                        <div class="pay-inline-grid small">
                          <span>کارمزد بازه‌ای: <strong class="toman-amt">${esc(fmt(v.estimatedFee, masked))}</strong></span>
                          <span>کارمزد واقعی: <strong class="toman-amt">${esc(fmt(v.realFee, masked))}</strong></span>
                          <span>اختلاف کارمزد: <strong class="${v.feeVariance > 0 ? 'bad-text' : 'ok-text'} toman-amt">${esc(fmt(v.feeVariance, masked))}</strong></span>
                          ${v.grossVariance !== 0 ? `<span>اختلاف فروش: <strong class="bad-text toman-amt">${esc(fmt(v.grossVariance, masked))}</strong></span>` : ''}
                        </div>
                      </article>`
                    )
                    .join('')}
                </div>`
              : '<div class="empty-state">هیچ اختلاف کارمزد یا مبلغی در سفارش‌ها یافت نشد 🎉</div>'
          }
        </div>
      </div>
    `,
    onMount(body) {
      body.querySelector('#disc-csv-btn')?.addEventListener('click', () => {
        const headers = ['پلتفرم', 'کد سفارش', 'تاریخ', 'مشتری', 'کد پلتفرم', 'فروش سیستم', 'فروش پلتفرم', 'اختلاف فروش', 'کارمزد بازه‌ای', 'کارمزد واقعی', 'اختلاف کارمزد'];
        const rows = report.orderVariances.map((v) => [
          v.platformLabel,
          v.code || v.orderId,
          v.date,
          v.customerName,
          v.platformOrderRef,
          v.systemGross,
          v.platformGross,
          v.grossVariance,
          v.estimatedFee,
          v.realFee,
          v.feeVariance,
        ]);
        downloadBlob(`emperor-discrepancy-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
      });
    },
  });
}

/**
 * 4) نمایشگر عکس و متن رسید تسویه
 */
export async function openReceiptPreviewModal(settlement) {
  const photo = settlement?.receiptImageId ? await getReceiptPhoto(settlement.receiptImageId) : null;
  const safeSrc = photo?.dataUrl ? safeImageDataUrl(photo.dataUrl) : '';
  openDialog({
    title: `🧾 رسید تسویه · ${settlement?.receivedDate || ''}`,
    bottomSheet: true,
    html: `
      <div class="view-container gap-sm">
        ${
          safeSrc
            ? `<div class="receipt-img-wrap"><img src="${safeSrc}" alt="تصویر رسید تسویه" class="receipt-preview-img" /></div>`
            : '<div class="small muted">تصویر رسیدی روی این دستگاه ذخیره نشده است.</div>'
        }
        ${
          settlement?.receiptText
            ? `<div class="panel">
                <h4>متن رسید</h4>
                <p class="small">${esc(settlement.receiptText)}</p>
              </div>`
            : ''
        }
        ${settlement?.note ? `<div class="small muted">یادداشت: ${esc(settlement.note)}</div>` : ''}
      </div>
    `,
  });
}
