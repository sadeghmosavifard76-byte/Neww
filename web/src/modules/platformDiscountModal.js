/**
 * پنجره ثبت و اعمال تخفیف‌های ماهانه/کمپینی پلتفرم‌ها (اسنپ‌پی، دیجی‌پی، ترب‌پی) — گام ۹
 *
 * جریان اجباری ۳ مرحله‌ای:
 * ۱. ورود اطلاعات (روش الف: گروهی بازه‌ای | روش ب: لیست کد سفارش از اکسل/متن)
 * ۲. پیش‌نمایش دقیق اثر روی هر سفارش (قبل/بعد: کارمزد، خالص دریافتی، سود، موارد تسویه‌شده و ماه بسته)
 * ۳. تأیید صریح کاربر + ثبت دلیل ممیزی و اعمال قطعی
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, faOrderCode, toJalaliISO } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { attachJalaliPickers, attachTomanFormatter } from '../ui/jalaliPicker.js';
import {
  accRepo,
  Money,
  getInstallmentPlatformKeys,
  normalizeChannelKey,
  PAYMENT_METHOD_KEYS,
} from '../core/accountingEngine.js';
import {
  parseDiscountImportTextOrRows,
  previewDiscountBatch,
} from '../core/platformDiscounts.js';

function getPlatformOptions(accData) {
  const keys = getInstallmentPlatformKeys(accData);
  const labelMap = new Map(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
  for (const cfg of accData?.platformConfigs || []) {
    if (cfg && !cfg.deletedAt && cfg.key) {
      labelMap.set(normalizeChannelKey(cfg.key), cfg.label || cfg.key);
    }
  }
  return keys.map((k) => ({ key: k, label: labelMap.get(k) || k }));
}

export function openPlatformDiscountModal({
  state,
  accData,
  omMap,
  role,
  actor = 'کاربر',
  masked = false,
  defaultPlatform = 'snap',
} = {}) {
  const canApply = Boolean(role?.isAdmin || hasPermission(role, 'acc.edit') || hasPermission(role, 'acc.settle'));
  if (!canApply) {
    showToast('مجوز ثبت تخفیف پلتفرم فقط برای مدیر و حسابدار فعال است.', 'warn');
    return;
  }

  const today = toJalaliISO();
  const monthStart = `${today.slice(0, 7)}/01`;
  const platOptions = getPlatformOptions(accData);
  let activePlat = platOptions.some((p) => p.key === defaultPlatform)
    ? defaultPlatform
    : platOptions[0]?.key || 'snap';

  let mode = 'bulk'; // 'bulk' | 'by_ref'
  let fromDate = monthStart;
  let toDate = today;
  let splitMode = 'proportional';
  let totalAmountInput = '';
  let selectedOrderIds = [];
  let pastedText = '';
  let uploadedRows = null;
  let uploadedFileName = '';
  let isRial = false;
  let currentPreview = null;
  let closedPeriodMode = 'block';
  let adjustmentDate = today;
  let reason = '';
  let applying = false;

  const fmt = (v) => Money.format(v, { masked });

  const collectBulkCandidates = (platKey, fDate, tDate) => {
    return (state?.orders || []).filter((o) => {
      if (!o || o.archived) return false;
      const om = omMap?.[o.id] || {};
      if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) return false;
      const fin = accData?.orderFin?.[o.id] || {};
      const ch = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
      if (ch !== normalizeChannelKey(platKey)) return false;
      if (fDate && o.date < fDate) return false;
      if (tDate && o.date > tDate) return false;
      return true;
    });
  };

  openDialog({
    title: '🏷️ اعمال تخفیف ماهانه پلتفرم‌ها (گام ۹)',
    wide: true,
    html: '<div id="pdisc-root" class="stack gap-sm"></div>',
    onMount(body, close) {
      const root = body.querySelector('#pdisc-root');
      if (!root) return;

      const render = () => {
        const bulkCandidates = mode === 'bulk' ? collectBulkCandidates(activePlat, fromDate, toDate) : [];
        const canUnlock = hasPermission(role, 'acc.unlock');

        root.innerHTML = `
          <div class="panel pad-sm stack gap-xs">
            <div class="toolbar justify-between">
              <strong>روش ورود تخفیف پلتفرم</strong>
              <div class="toolbar gap-xs">
                <button type="button" class="btn btn-sm ${mode === 'bulk' ? 'btn-primary' : ''}" id="pdisc-mode-bulk">📊 روش الف: گروهی (مبلغ کل بازه)</button>
                <button type="button" class="btn btn-sm ${mode === 'by_ref' ? 'btn-primary' : ''}" id="pdisc-mode-ref">🧾 روش ب: کد سفارش / اکسل</button>
              </div>
            </div>
            <p class="small muted">
              تخفیف پلتفرم مبلغ فروش اصلی مشتری را تغییر نمی‌دهد؛ بلکه کارمزد پلتفرم را کاهش و خالص قابل دریافت و سود سفارش را افزایش می‌دهد.
            </p>
          </div>

          <form id="pdisc-preview-form" class="panel pad-sm stack gap-sm">
            <div class="form-grid-2">
              <div class="field">
                <label for="pdisc-plat">پلتفرم اقساطی</label>
                <select class="select" id="pdisc-plat">
                  ${platOptions
                    .map((p) => `<option value="${esc(p.key)}" ${activePlat === p.key ? 'selected' : ''}>${esc(p.label)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="pdisc-total">${mode === 'by_ref' ? 'مبلغ کل جایگزین (فقط اگر کدها بدون مبلغ باشند · تومان)' : 'مبلغ کل تخفیف پلتفرم (تومان) *'}</label>
                <input class="input ltr" id="pdisc-total" data-toman-input value="${esc(totalAmountInput)}" placeholder="مثلاً 1,500,000" ${mode === 'bulk' ? 'required' : ''} />
              </div>
            </div>

            ${
              mode === 'bulk'
                ? `<div class="form-grid-3">
                    <div class="field">
                      <label for="pdisc-from">از تاریخ (شمسی)</label>
                      <div class="toolbar gap-xs">
                        <input class="input ltr flex-1" id="pdisc-from" value="${esc(fromDate)}" required />
                        <button type="button" class="btn btn-sm" data-jalali-trigger="pdisc-from" aria-label="تقویم شروع">📅</button>
                      </div>
                    </div>
                    <div class="field">
                      <label for="pdisc-to">تا تاریخ (شمسی)</label>
                      <div class="toolbar gap-xs">
                        <input class="input ltr flex-1" id="pdisc-to" value="${esc(toDate)}" required />
                        <button type="button" class="btn btn-sm" data-jalali-trigger="pdisc-to" aria-label="تقویم پایان">📅</button>
                      </div>
                    </div>
                    <div class="field">
                      <label for="pdisc-split">نحوه تقسیم بین ${faNumber(bulkCandidates.length)} سفارش بازه</label>
                      <select class="select" id="pdisc-split">
                        <option value="proportional" ${splitMode === 'proportional' ? 'selected' : ''}>متناسب با مبلغ فروش (پیش‌فرض)</option>
                        <option value="equal" ${splitMode === 'equal' ? 'selected' : ''}>مساوی بین سفارش‌ها</option>
                        <option value="selected" ${splitMode === 'selected' ? 'selected' : ''}>فقط سفارش‌های انتخاب‌شده</option>
                      </select>
                    </div>
                  </div>
                  ${
                    splitMode === 'selected'
                      ? `<div class="panel pad-xs stack gap-xs scroll-y-sm">
                          <strong class="small">سفارش‌های واجد شرایط (${faNumber(bulkCandidates.length)})</strong>
                          ${
                            bulkCandidates.length
                              ? bulkCandidates
                                  .map((o) => {
                                    const checked = selectedOrderIds.includes(o.id) ? 'checked' : '';
                                    return `<label class="toolbar gap-xs small">
                                      <input type="checkbox" class="pdisc-sel-chk" value="${esc(o.id)}" ${checked} />
                                      <span>#${faOrderCode(o.code, o.id)} · ${esc(o.customerName)} · ${esc(o.date)} · ${fmt(o.amount)}</span>
                                    </label>`;
                                  })
                                  .join('')
                              : '<span class="small muted">در این بازه سفارشی یافت نشد.</span>'
                          }
                        </div>`
                      : ''
                  }`
                : `<div class="stack gap-xs">
                    <div class="toolbar justify-between">
                      <label for="pdisc-file" class="btn btn-sm">📤 بارگذاری فایل اکسل / CSV</label>
                      <input type="file" id="pdisc-file" accept=".xlsx,.xls,.csv,.tsv" hidden />
                      <label class="toolbar gap-xs small">
                        <input type="checkbox" id="pdisc-rial" ${isRial ? 'checked' : ''} />
                        <span>مبالغ فایل به ریال است (تبدیل ÷۱۰)</span>
                      </label>
                    </div>
                    ${uploadedFileName ? `<div class="toolbar justify-between gap-xs small ok-text"><span>✓ فایل بارگذاری شد: ${esc(uploadedFileName)} (${faNumber(uploadedRows?.length || 0)} ردیف)</span><button type="button" class="btn btn-xs btn-soft" id="pdisc-clear-file">✕ پاک‌سازی فایل</button></div>` : ''}
                    <div class="field">
                      <label for="pdisc-paste">یا چسباندن لیست (هر سطر: کد سفارش پلتفرم [فاصله یا تب] مبلغ تخفیف)</label>
                      <textarea class="textarea ltr" id="pdisc-paste" rows="4" placeholder="SNAP-9001  250000&#10;SNAP-9002  180000">${esc(pastedText)}</textarea>
                    </div>
                  </div>`
            }

            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-gold btn-sm">🔍 مرحله ۱: محاسبه و پیش‌نمایش</button>
            </div>
          </form>

          ${renderPreviewSection(currentPreview, canUnlock)}
        `;

        attachJalaliPickers(root);
        attachTomanFormatter(root);

        const syncFormFields = () => {
          const pEl = root.querySelector('#pdisc-plat');
          if (pEl) activePlat = pEl.value;
          const tEl = root.querySelector('#pdisc-total');
          if (tEl) totalAmountInput = tEl.value;
          const fEl = root.querySelector('#pdisc-from');
          if (fEl) fromDate = fEl.value.trim();
          const toEl = root.querySelector('#pdisc-to');
          if (toEl) toDate = toEl.value.trim();
          const sEl = root.querySelector('#pdisc-split');
          if (sEl) splitMode = sEl.value;
          const pTxt = root.querySelector('#pdisc-paste');
          if (pTxt) pastedText = pTxt.value;
          const rEl = root.querySelector('#pdisc-rial');
          if (rEl) isRial = rEl.checked;
        };

        root.querySelector('#pdisc-mode-bulk')?.addEventListener('click', () => {
          syncFormFields();
          mode = 'bulk';
          currentPreview = null;
          render();
        });
        root.querySelector('#pdisc-mode-ref')?.addEventListener('click', () => {
          syncFormFields();
          mode = 'by_ref';
          currentPreview = null;
          render();
        });
        root.querySelector('#pdisc-plat')?.addEventListener('change', () => {
          syncFormFields();
          selectedOrderIds = [];
          currentPreview = null;
          render();
        });
        root.querySelector('#pdisc-from')?.addEventListener('change', () => {
          syncFormFields();
          selectedOrderIds = [];
          currentPreview = null;
          if (splitMode === 'selected') render();
        });
        root.querySelector('#pdisc-to')?.addEventListener('change', () => {
          syncFormFields();
          selectedOrderIds = [];
          currentPreview = null;
          if (splitMode === 'selected') render();
        });
        root.querySelector('#pdisc-split')?.addEventListener('change', () => {
          syncFormFields();
          selectedOrderIds = [];
          currentPreview = null;
          render();
        });
        root.querySelectorAll('.pdisc-sel-chk').forEach((chk) => {
          chk.addEventListener('change', () => {
            selectedOrderIds = Array.from(root.querySelectorAll('.pdisc-sel-chk:checked')).map((el) => el.value);
          });
        });

        root.querySelector('#pdisc-file')?.addEventListener('change', async (ev) => {
          const file = ev.target.files?.[0];
          if (!file) return;
          try {
            const { readSpreadsheetFile } = await import('../services/xlsxService.js');
            const parsed = await readSpreadsheetFile(file);
            if (Array.isArray(parsed)) {
              const nonEmpty = parsed.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
              if (nonEmpty.length > 1) {
                const headers = nonEmpty[0].map((h, i) => String(h ?? '').trim() || `col_${i + 1}`);
                uploadedRows = nonEmpty.slice(1).map((r) => {
                  const obj = {};
                  headers.forEach((h, i) => { obj[h] = r[i] ?? ''; });
                  return obj;
                });
              } else {
                uploadedRows = [];
              }
            } else {
              uploadedRows = Array.isArray(parsed?.rows) ? parsed.rows : [];
            }
            uploadedFileName = file.name;
            showToast(`فایل ${file.name} با ${faNumber(uploadedRows.length)} سطر خوانده شد.`, 'ok');
            render();
          } catch (err) {
            showToast(err?.message || 'خطا در خواندن فایل اکسل', 'bad');
          }
        });
        root.querySelector('#pdisc-clear-file')?.addEventListener('click', () => {
          uploadedRows = null;
          uploadedFileName = '';
          currentPreview = null;
          render();
        });

        root.querySelector('#pdisc-preview-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          syncFormFields();
          try {
            const totalRes = Money.parseToman(totalAmountInput);
            if (!totalRes.ok) throw new Error(totalRes.error);

            let entries = [];
            let duplicateRefs = [];
            let invalidRows = [];
            if (mode === 'by_ref') {
              const sourceInput = uploadedRows?.length ? uploadedRows : pastedText;
              const parsed = parseDiscountImportTextOrRows(sourceInput, { isRial });
              entries = parsed.entries;
              duplicateRefs = parsed.duplicateRefs;
              invalidRows = parsed.invalidRows;
              if (!entries.length) {
                throw new Error('هیچ کد سفارش معتبری برای تطبیق وارد نشده است.');
              }
            }

            currentPreview = previewDiscountBatch({
              platform: activePlat,
              mode,
              fromDate: mode === 'bulk' ? fromDate : '',
              toDate: mode === 'bulk' ? toDate : '',
              totalAmount: totalRes.value,
              splitMode,
              selectedOrderIds,
              entries,
              duplicateRefs,
              invalidRows,
              orders: state?.orders || [],
              accData,
              omMap,
              settings: accData?.settings,
              isPeriodClosedFn: (dt) => accRepo.isPeriodClosed(dt),
              closedPeriodMode,
              adjustmentDate,
            });
            render();
          } catch (err) {
            showToast(err?.message || 'خطا در محاسبه پیش‌نمایش تخفیف', 'bad');
          }
        });

        root.querySelector('#pdisc-closed-mode')?.addEventListener('change', (ev) => {
          closedPeriodMode = ev.target.value;
          render();
        });
        root.querySelector('#pdisc-adj-date')?.addEventListener('change', (ev) => {
          adjustmentDate = ev.target.value.trim();
        });
        root.querySelector('#pdisc-reason')?.addEventListener('input', (ev) => {
          reason = ev.target.value;
        });

        root.querySelector('#pdisc-apply-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (applying || !currentPreview) return;
          reason = root.querySelector('#pdisc-reason')?.value || reason;
          const adjDateEl = root.querySelector('#pdisc-adj-date');
          if (adjDateEl) adjustmentDate = adjDateEl.value.trim();
          const cModeEl = root.querySelector('#pdisc-closed-mode');
          if (cModeEl) closedPeriodMode = cModeEl.value;
          const confirmChk = root.querySelector('#pdisc-confirm-chk');
          if (!confirmChk?.checked) {
            showToast('لطفاً تیک تأیید نهایی پیش‌نمایش را فعال کنید.', 'warn');
            return;
          }
          const applyBtn = ev.currentTarget?.querySelector('button[type="submit"]');
          applying = true;
          if (applyBtn) applyBtn.disabled = true;
          try {
            const batch = accRepo.applyDiscountBatch(currentPreview, {
              role,
              reason,
              closedPeriodMode,
              adjustmentDate,
              actor,
              orders: state?.orders || [],
            });
            showToast(
              `دسته تخفیف ${faNumber(batch.adjustments.length)} سفارش به مبلغ ${fmt(batch.totalAmount)} با موفقیت اعمال شد.`,
              'ok'
            );
            close();
          } catch (err) {
            applying = false;
            if (applyBtn) applyBtn.disabled = false;
            showToast(err?.message || 'خطا در اعمال دسته تخفیف', 'bad');
          }
        });
      };

      const renderPreviewSection = (pv, canUnlock) => {
        if (!pv) return '';
        const t = pv.totals;
        const hasClosed = pv.closedMonths.length > 0;
        return `
          <div class="panel pad-sm stack gap-sm">
            <div class="panel-header">
              <h3>📋 مرحله ۲: پیش‌نمایش اثر تخفیف قبل از اعمال</h3>
              <span class="pill pill-info">${faNumber(t.ordersCount)} سفارش</span>
            </div>

            <div class="kpi-grid acc-kpi-2x2">
              <div class="kpi-card">
                <span class="kpi-label">جمع کل تخفیف</span>
                <strong class="kpi-value toman-amt">${fmt(t.totalDiscount)}</strong>
              </div>
              <div class="kpi-card ok-bar">
                <span class="kpi-label">افزایش سود خالص</span>
                <strong class="kpi-value ok-text toman-amt">+${fmt(t.profitDelta)}</strong>
              </div>
              <div class="kpi-card info">
                <span class="kpi-label">افزایش طلب پلتفرم (۱۰۳)</span>
                <strong class="kpi-value toman-amt">+${fmt(t.openReceivableDelta)}</strong>
              </div>
              <div class="kpi-card warn">
                <span class="kpi-label">بستانکاری سفارش‌های تسویه‌شده</span>
                <strong class="kpi-value toman-amt">${fmt(t.settledCreditTotal)}</strong>
                <span class="kpi-sub">${faNumber(t.settledOrdersCount)} سفارش قبلاً تسویه شده</span>
              </div>
            </div>

            ${
              pv.warnings.length
                ? `<div class="panel pad-xs stack gap-xs">
                    ${pv.warnings.map((w) => `<div class="small warn-text">⚠️ ${esc(w)}</div>`).join('')}
                  </div>`
                : ''
            }

            ${
              pv.unmatched.length
                ? `<details class="panel pad-xs">
                    <summary class="small bad-text">❌ ${faNumber(pv.unmatched.length)} کد تطبیق‌نخورده (مشاهده)</summary>
                    <div class="stack gap-xs mt-1 small">
                      ${pv.unmatched.slice(0, 30).map((u) => `<div><span class="ltr mono">${esc(u.ref)}</span> — ${esc(u.reason)}</div>`).join('')}
                    </div>
                  </details>`
                : ''
            }

            <div class="acc-mob-cards">
              ${pv.rows
                .slice(0, 40)
                .map(
                  (r) => `<div class="acc-mcard">
                    <div class="acc-mcard-top">
                      <div class="acc-mcard-head">
                        <strong>#${faOrderCode(r.code, r.orderId)} · ${esc(r.customerName)}</strong>
                        <span class="small muted">${esc(r.date)} ${r.isSettled ? '· 🏦 بستانکاری تسویه‌شده' : ''} ${r.closedPeriod ? '· 🔒 ماه بسته' : ''}</span>
                      </div>
                      <strong class="ok-text toman-amt">+${fmt(r.amount)}</strong>
                    </div>
                    <div class="small muted mt-1">
                      کارمزد: ${fmt(r.commissionBefore)} → ${fmt(r.commissionAfter)} | سود: ${fmt(r.profitBefore)} → ${fmt(r.profitAfter)}
                    </div>
                  </div>`
                )
                .join('')}
            </div>

            <div class="table-wrap scroll-y-sm acc-desk-table">
              <table>
                <thead>
                  <tr>
                    <th>سفارش</th><th>تاریخ</th><th>تخفیف</th>
                    <th>کارمزد (قبل ← بعد)</th><th>خالص طلب (قبل ← بعد)</th><th>سود (قبل ← بعد)</th><th>وضعیت</th>
                  </tr>
                </thead>
                <tbody>
                  ${pv.rows
                    .map(
                      (r) => `<tr>
                        <td>#${faOrderCode(r.code, r.orderId)}<div class="small muted">${esc(r.customerName)}</div></td>
                        <td class="small">${esc(r.date)}</td>
                        <td class="ok-text toman-amt"><strong>+${fmt(r.amount)}</strong></td>
                        <td class="small toman-amt">${fmt(r.commissionBefore)} → <strong>${fmt(r.commissionAfter)}</strong></td>
                        <td class="small toman-amt">${fmt(r.receivableBefore)} → <strong>${fmt(r.receivableAfter)}</strong></td>
                        <td class="small toman-amt">${fmt(r.profitBefore)} → <strong class="ok-text">${fmt(r.profitAfter)}</strong></td>
                        <td>
                          ${r.isSettled ? '<span class="pill pill-info">بستانکاری بازگشتی</span>' : '<span class="pill pill-ok">باز</span>'}
                          ${r.closedPeriod ? '<span class="pill pill-bad">ماه بسته</span>' : ''}
                          ${r.overCap ? '<span class="pill pill-warn">بیش از ناخالص</span>' : ''}
                        </td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <form id="pdisc-apply-form" class="panel pad-sm stack gap-sm">
              ${
                hasClosed
                  ? `<div class="stack gap-xs">
                      <strong class="small bad-text">🔒 ماه بسته شناسایی شد (${pv.closedMonths.map((m) => faNumber(m)).join('، ')})</strong>
                      <div class="form-grid-2">
                        <div class="field">
                          <label for="pdisc-closed-mode">نحوه برخورد با ماه بسته</label>
                          <select class="select" id="pdisc-closed-mode">
                            <option value="block" ${closedPeriodMode === 'block' ? 'selected' : ''}>مسدود (ابتدا دوره را ${canUnlock ? 'در تنظیمات دوره باز کنید' : 'توسط سرپرست باز کنید'})</option>
                            <option value="current_month_adjustment" ${closedPeriodMode === 'current_month_adjustment' ? 'selected' : ''}>ثبت به‌عنوان «تعدیل ماه قبل» در تاریخ ماه جاری</option>
                          </select>
                        </div>
                        ${
                          closedPeriodMode === 'current_month_adjustment'
                            ? `<div class="field">
                                <label for="pdisc-adj-date">تاریخ ثبت سند تعدیل (در ماه باز)</label>
                                <div class="toolbar gap-xs">
                                  <input class="input ltr flex-1" id="pdisc-adj-date" value="${esc(adjustmentDate)}" required />
                                  <button type="button" class="btn btn-sm" data-jalali-trigger="pdisc-adj-date" aria-label="تقویم تعدیل">📅</button>
                                </div>
                              </div>`
                            : ''
                        }
                      </div>
                    </div>`
                  : ''
              }

              <div class="field">
                <label for="pdisc-reason">دلیل / توضیح دسته تخفیف (اجباری · در لاگ ممیزی ثبت می‌شود) *</label>
                <input class="input" id="pdisc-reason" value="${esc(reason)}" minlength="3" required placeholder="مثلاً تخفیف کمپین بهاره اسنپ‌پی فروردین ۱۴۰۵" />
              </div>

              <label class="toolbar gap-xs small">
                <input type="checkbox" id="pdisc-confirm-chk" />
                <strong>پیش‌نمایش ارقام را بررسی کردم و اعمال قطعی این دسته تخفیف را تأیید می‌کنم.</strong>
              </label>

              <div class="toolbar justify-end">
                <button type="submit" class="btn btn-primary btn-sm">✅ مرحله ۳: تأیید و اعمال قطعی</button>
              </div>
            </form>
          </div>
        `;
      };

      render();
    },
  });
}
