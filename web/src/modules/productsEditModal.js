/**
 * پنجره‌های ویرایش کامل محصول (A3) و تغییر گروهی تعمیم‌یافته قیمت با پیش‌نمایش و Undo (A2)
 * بدون style inline — همه‌ی داده‌های کاربر با esc() و cleanText() ایمن می‌شوند.
 */
import { esc, cleanText, hasPermission } from '../core/security.js';
import { faNumber, toFaDigits, toJalaliISO } from '../core/jalali.js';
import { accRepo, Money } from '../core/accountingEngine.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { parseNumericInput } from '../ui/numericInput.js';
import { fmtShortMoney, normalizeJalaliDate } from './productsEngine.js';
import {
  loadCatalog,
  upsertCatalogItem,
  validateUniqueProductCode,
  previewBulkSupplierCostPct,
  applyBulkSupplierCostPct,
  getLastBulkUpdateInfo,
  undoLastBulkUpdate,
} from './productsCatalog.js';
import { openProductPhotosModal } from './productPhotosPanel.js';

function getActor(state) {
  return cleanText(state?.settings?.operatorName || 'کاربر', 60) || 'کاربر';
}

/**
 * مودال ویرایش کامل محصول (نام، کد یکتا، دسته، تأمین‌کننده، توضیحات، فعال/غیرفعال)
 */
export function openFullProductEditModal(ctx, {
  item = null,
  initialName = '',
  initialKey = '',
  initialCategory = 'کفش',
  initialCode = '',
  initialSupplier = '',
  onSaved = null,
} = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || {};
  if (!hasPermission(role, 'accounting.edit')) {
    showToast('برای ویرایش محصول دسترسی accounting.edit لازم است.', 'warn');
    return;
  }

  const accData = accRepo.getData();
  const catalog = loadCatalog(accData);
  const actor = getActor(state);
  const isEdit = Boolean(item?.id);
  const categories = [...new Set(['کفش', 'بوت', 'کتونی', 'صندل', 'کیف', 'کیف پول', 'کمربند', ...catalog.map((x) => x?.category).filter(Boolean)])];
  const suppliers = [...new Set(catalog.map((x) => x?.supplier).filter(Boolean))].sort();

  const catListHtml = categories.map((c) => `<option value="${esc(c)}"></option>`).join('');
  const supListHtml = suppliers.map((s) => `<option value="${esc(s)}"></option>`).join('');

  openDialog({
    title: isEdit ? `ویرایش کامل محصول: ${item.name}` : 'افزودن محصول جدید به کاتالوگ',
    bottomSheet: true,
    html: `
      <form id="pe-form" class="prod-modal-form">
        <div class="field">
          <label for="pe-name">نام محصول *</label>
          <input class="input" id="pe-name" required maxlength="120" value="${esc(item?.name || initialName)}" placeholder="مثلاً بوفالو" />
        </div>
        <div class="prod-more-grid">
          <div class="field">
            <label for="pe-code">کد محصول (یکتا)</label>
            <input class="input ltr" id="pe-code" maxlength="40" value="${esc(item?.code ?? initialCode)}" placeholder="مثلاً 151f" />
            <div class="small bad-text" id="pe-code-err" hidden></div>
          </div>
          <div class="field">
            <label for="pe-cat">دسته‌بندی</label>
            <input class="input" id="pe-cat" list="pe-cat-list" maxlength="60" value="${esc(item?.category || initialCategory || 'کفش')}" />
            <datalist id="pe-cat-list">${catListHtml}</datalist>
          </div>
        </div>
        <div class="field">
          <label for="pe-sup">تأمین‌کننده</label>
          <input class="input" id="pe-sup" list="pe-sup-list" maxlength="80" value="${esc(item?.supplier ?? initialSupplier)}" placeholder="نام کارگاه یا تأمین‌کننده" />
          <datalist id="pe-sup-list">${supListHtml}</datalist>
        </div>
        <div class="field">
          <label for="pe-note">توضیحات</label>
          <textarea class="textarea" id="pe-note" rows="2" maxlength="400" placeholder="یادداشت داخلی محصول...">${esc(item?.note || '')}</textarea>
        </div>
        <label class="prod-toggle-lbl">
          <input type="checkbox" id="pe-active" ${item?.active !== false ? 'checked' : ''} />
          <span>محصول فعال است (در غیرفعال‌سازی سابقه فروش و قیمت حفظ می‌شود)</span>
        </label>
        <div class="prod-modal-actions">
          ${(item?.key || initialKey) ? '<button type="button" class="btn btn-soft" id="pe-photos-btn">📷 عکس‌های محصول</button>' : ''}
          <button type="submit" class="btn btn-primary prod-btn-lg">ذخیره تغییرات</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const codeInp = body.querySelector('#pe-code');
      const codeErr = body.querySelector('#pe-code-err');

      const checkCode = () => {
        const res = validateUniqueProductCode(catalog, codeInp?.value || '', item?.id || null);
        if (codeErr) {
          codeErr.hidden = res.ok;
          codeErr.textContent = res.ok ? '' : res.error;
        }
        return res;
      };

      codeInp?.addEventListener('input', checkCode);
      checkCode();

      body.querySelector('#pe-photos-btn')?.addEventListener('click', () => {
        openProductPhotosModal(ctx, {
          productKey: item?.key || initialKey,
          productName: body.querySelector('#pe-name')?.value || item?.name || initialName,
          productCode: body.querySelector('#pe-code')?.value || item?.code || initialCode,
          onChanged: onSaved,
        });
      });

      body.querySelector('#pe-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const codeRes = checkCode();
        if (!codeRes.ok) {
          showToast(codeRes.error, 'bad');
          return;
        }
        try {
          const saved = upsertCatalogItem({
            ...(isEdit ? { id: item.id, key: item.key } : (initialKey ? { key: initialKey } : {})),
            name: body.querySelector('#pe-name')?.value || '',
            code: body.querySelector('#pe-code')?.value || '',
            category: body.querySelector('#pe-cat')?.value || 'کفش',
            supplier: body.querySelector('#pe-sup')?.value || '',
            note: body.querySelector('#pe-note')?.value || '',
            active: Boolean(body.querySelector('#pe-active')?.checked),
          }, { actor, accDataOverride: accData });
          showToast(isEdit ? 'اطلاعات محصول ذخیره شد.' : 'محصول جدید به کاتالوگ اضافه شد.', 'ok');
          close();
          if (typeof onSaved === 'function') onSaved(saved);
        } catch (err) {
          showToast(err?.message || 'خطا در ذخیره محصول.', 'bad');
        }
      });
    },
  });
}

/**
 * مودال تعمیم‌یافته تغییر گروهی قیمت (خرید/فروش/هر دو، درصد/مبلغ ثابت، تأمین‌کننده/دسته/منتخب)
 * با پیش‌نمایش قبل/بعد و دکمه Undo آخرین تغییر گروهی
 */
export function openBulkPriceUpdateModal(ctx, { onSaved = null } = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || {};
  if (!hasPermission(role, 'accounting.edit')) {
    showToast('برای تغییر گروهی قیمت دسترسی accounting.edit لازم است.', 'warn');
    return;
  }

  const accData = accRepo.getData();
  const catalog = loadCatalog(accData).filter((x) => x && x.active !== false);
  const suppliers = [...new Set(catalog.map((x) => x.supplier).filter(Boolean))].sort();
  const categories = [...new Set(catalog.map((x) => x.category).filter(Boolean))].sort();
  const today = normalizeJalaliDate(toJalaliISO()) || toJalaliISO();
  const actor = getActor(state);
  const lastBulk = getLastBulkUpdateInfo(accData);

  const supOpts = suppliers.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  const catOpts = categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const prodChecks = catalog.map((p) => `
    <label class="prod-bulk-check">
      <input type="checkbox" class="bk-prod-cb" value="${esc(p.id)}" />
      <span>${esc(p.name)}${p.code ? ` (${esc(p.code)})` : ''}</span>
    </label>
  `).join('');

  openDialog({
    title: 'تغییر گروهی قیمت محصولات',
    bottomSheet: true,
    html: `
      <div class="prod-modal-form">
        ${lastBulk ? `
          <div class="prod-undo-bar">
            <span class="small">آخرین تغییر: <strong>${esc(lastBulk.summary)}</strong> (${faNumber(lastBulk.count)} محصول)</span>
            <button type="button" class="btn btn-sm btn-soft" id="bk-undo-btn">↩️ برگشت به قبل</button>
          </div>` : ''}
        <div class="prod-more-grid">
          <div class="field">
            <label for="bk-scope">محدوده اعمال</label>
            <select class="select" id="bk-scope">
              <option value="supplier">همه محصولات یک تأمین‌کننده</option>
              <option value="category">همه محصولات یک دسته</option>
              <option value="selected">انتخاب چند محصول</option>
            </select>
          </div>
          <div class="field">
            <label for="bk-target">چه قیمتی تغییر کند؟</label>
            <select class="select" id="bk-target">
              <option value="cost">فقط قیمت خرید</option>
              <option value="price">فقط قیمت فروش</option>
              <option value="both">هر دو (خرید و فروش)</option>
            </select>
          </div>
        </div>
        <div class="field" id="bk-sup-wrap">
          <label for="bk-sup">تأمین‌کننده</label>
          <select class="select" id="bk-sup">${supOpts || '<option value="">تأمین‌کننده‌ای ثبت نشده</option>'}</select>
        </div>
        <div class="field" id="bk-cat-wrap" hidden>
          <label for="bk-cat">دسته‌بندی</label>
          <select class="select" id="bk-cat">${catOpts || '<option value="">دسته‌ای ثبت نشده</option>'}</select>
        </div>
        <div class="field" id="bk-sel-wrap" hidden>
          <label>انتخاب محصولات</label>
          <div class="prod-bulk-checklist">${prodChecks || '<div class="small muted">محصول فعالی در کاتالوگ نیست.</div>'}</div>
        </div>
        <div class="prod-more-grid">
          <div class="field">
            <label for="bk-mode">روش تغییر</label>
            <select class="select" id="bk-mode">
              <option value="pct">درصدی (مثلاً 10 یا -5)</option>
              <option value="fixed">مبلغ ثابت تومان (مثلاً 50000 یا -20000)</option>
            </select>
          </div>
          <div class="field">
            <label for="bk-val" id="bk-val-lbl">مقدار درصد</label>
            <input class="input ltr" id="bk-val" inputmode="decimal" value="10" />
          </div>
        </div>
        <div class="field">
          <label for="bk-from">تاریخ شروع اعمال</label>
          <input class="input ltr" id="bk-from" value="${esc(today)}" placeholder="1405/09/13" / data-jalali-date>
        </div>
        <div id="bk-preview" class="prod-preview-box small muted">برای مشاهده پیش‌نمایش تغییر، تنظیمات را انتخاب کنید.</div>
        <div class="prod-modal-actions">
          <button type="button" class="btn btn-primary prod-btn-lg" id="bk-apply">تأیید و اعمال تغییر</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      const scopeEl = body.querySelector('#bk-scope');
      const targetEl = body.querySelector('#bk-target');
      const modeEl = body.querySelector('#bk-mode');
      const valEl = body.querySelector('#bk-val');
      const valLbl = body.querySelector('#bk-val-lbl');
      const supWrap = body.querySelector('#bk-sup-wrap');
      const catWrap = body.querySelector('#bk-cat-wrap');
      const selWrap = body.querySelector('#bk-sel-wrap');
      const supEl = body.querySelector('#bk-sup');
      const catEl = body.querySelector('#bk-cat');
      const fromEl = body.querySelector('#bk-from');
      const prevEl = body.querySelector('#bk-preview');

      const readOpts = () => {
        const parsedRaw = modeEl.value === 'fixed'
          ? Money.parseToman(valEl.value, { allowNegative: true })
          : { ok: true, value: parseNumericInput(valEl.value, { fallback: NaN }) };
        const productIds = [...body.querySelectorAll('.bk-prod-cb:checked')].map((cb) => cb.value);
        return {
          scope: scopeEl.value,
          supplier: supEl?.value || '',
          category: catEl?.value || '',
          productIds,
          target: targetEl.value,
          mode: modeEl.value,
          value: parsedRaw.ok ? parsedRaw.value : NaN,
          fromDate: fromEl?.value || today,
          actor,
          accDataOverride: accData,
        };
      };

      const syncVisibility = () => {
        supWrap.hidden = scopeEl.value !== 'supplier';
        catWrap.hidden = scopeEl.value !== 'category';
        selWrap.hidden = scopeEl.value !== 'selected';
        valLbl.textContent = modeEl.value === 'fixed' ? 'مبلغ تغییر (تومان)' : 'مقدار درصد';
      };

      const refreshPreview = () => {
        syncVisibility();
        const opts = readOpts();
        const rows = previewBulkSupplierCostPct(opts);
        if (!rows.length) {
          prevEl.textContent = 'محصولی با قیمت ثبت‌شده در این محدوده پیدا نشد.';
          return;
        }
        const itemsHtml = rows.slice(0, 15).map((r) => {
          const parts = [];
          if (r.nextCost !== null) {
            parts.push(`خرید: ${esc(fmtShortMoney(r.prevCost))} ← ${esc(fmtShortMoney(r.nextCost))} (${r.deltaPct > 0 ? '+' : ''}${faNumber(r.deltaPct)}٪)`);
          }
          if (r.nextPrice !== null) {
            parts.push(`فروش: ${esc(fmtShortMoney(r.prevPrice))} ← ${esc(fmtShortMoney(r.nextPrice))} (${r.priceDeltaPct > 0 ? '+' : ''}${faNumber(r.priceDeltaPct)}٪)`);
          }
          return `<div class="prod-bulk-row"><strong>${esc(r.name)}</strong><span>${parts.join(' · ')}</span></div>`;
        }).join('');
        prevEl.innerHTML = `<div class="prod-bulk-list">${itemsHtml}</div>${rows.length > 15 ? `<div class="small muted">و ${faNumber(rows.length - 15)} محصول دیگر...</div>` : ''}`;
      };

      [scopeEl, targetEl, modeEl, supEl, catEl].forEach((el) => el?.addEventListener('change', refreshPreview));
      [valEl, fromEl].forEach((el) => el?.addEventListener('input', refreshPreview));
      body.querySelectorAll('.bk-prod-cb').forEach((cb) => cb.addEventListener('change', refreshPreview));
      refreshPreview();

      body.querySelector('#bk-undo-btn')?.addEventListener('click', () => {
        const res = undoLastBulkUpdate({ actor, accDataOverride: accData });
        if (res.ok) {
          showToast(`تغییر قبلی برای ${faNumber(res.count)} محصول برگردانده شد.`, 'ok');
          close();
          if (typeof onSaved === 'function') onSaved();
        } else {
          showToast(res.error || 'خطا در برگشت.', 'warn');
        }
      });

      let applying = false;
      const applyBtn = body.querySelector('#bk-apply');
      applyBtn?.addEventListener('click', () => {
        if (applying || applyBtn.disabled) return;
        const opts = readOpts();
        if (!Number.isFinite(opts.value) || opts.value === 0) {
          showToast('مقدار معتبر (درصد یا مبلغ غیرصفر) وارد کنید.', 'bad');
          return;
        }
        applying = true;
        applyBtn.disabled = true;
        try {
          const res = applyBulkSupplierCostPct(opts);
          showToast(res.count ? `${faNumber(res.count)} محصول به‌روزرسانی شد (قابل برگشت).` : 'موردی تغییر نکرد.', res.count ? 'ok' : 'warn');
          close();
          if (typeof onSaved === 'function') onSaved();
        } catch (err) {
          applying = false;
          applyBtn.disabled = false;
          throw err;
        }
      });
    },
  });
}
