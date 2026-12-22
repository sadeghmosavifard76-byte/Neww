/**
 * پنجره مدیریت تنوع (رنگ/سایز/سفارشی)، موجودی، هشدار کمبود، بارکد یکتا و منبع محصول (مرحله B)
 * بدون style inline — بدون هیچ فراخوانی شبکه خارجی — سازگار با موبایل ۳۶۰px.
 */
import { esc, cleanText, hasPermission } from '../core/security.js';
import { faNumber, toFaDigits } from '../core/jalali.js';
import { accRepo } from '../core/accountingEngine.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { parseNumericInput } from '../ui/numericInput.js';
import { loadCatalog, upsertCatalogItem } from './productsCatalog.js';
import {
  DEFAULT_COLORS,
  DEFAULT_SIZES,
  DEFAULT_LOW_STOCK_THRESHOLD,
  VARIANT_MODE_LABELS,
  supplierPanelAdapter,
  ensureProductVariantDefaults,
  generateUniqueBarcode,
  validateUniqueBarcode,
} from './productsVariants.js';
import {
  updateProductVariantConfig,
  adjustVariantStock,
  updateVariantBarcode,
  updateProductSourceSettings,
} from './productsVariantsStore.js';

function getActor(state) {
  return cleanText(state?.settings?.operatorName || 'کاربر', 60) || 'کاربر';
}

function splitValues(raw) {
  return String(raw || '')
    .split(/[،,\n]+/)
    .map((x) => cleanText(x, 40))
    .filter(Boolean);
}

/**
 * باز کردن مودال تنوع، موجودی، بارکد و منبع برای یک محصول
 */
export function openVariantsAndStockModal(ctx, { item = null, seed = null, onSaved = null } = {}) {
  const role = ctx.store.getRoleState?.() || {};
  if (!hasPermission(role, 'accounting.edit')) {
    showToast('برای مدیریت تنوع و موجودی دسترسی accounting.edit لازم است.', 'warn');
    return;
  }

  const state = ctx.store.getState();
  const actor = getActor(state);
  const accData = accRepo.getData();
  let catalog = loadCatalog(accData);

  // اگر محصول هنوز در کاتالوگ ثبت نشده باشد، ابتدا رکورد پایه ساخته می‌شود
  let target = item?.id ? catalog.find((x) => x.id === item.id) : null;
  if (!target && seed?.key) {
    target = catalog.find((x) => x.key === seed.key) || null;
  }
  if (!target) {
    if (!seed?.name) {
      showToast('ابتدا محصول را در کاتالوگ ثبت کنید.', 'warn');
      return;
    }
    target = upsertCatalogItem({
      key: seed.key,
      name: seed.name,
      category: seed.category || 'کفش',
      code: seed.code || '',
    }, { actor, accDataOverride: accData });
    catalog = loadCatalog(accData);
  }
  ensureProductVariantDefaults(target);

  const selectedColors = new Set(target.variantConfig.colors || []);
  const selectedSizes = new Set(target.variantConfig.sizes || []);
  const customColorsInit = (target.variantConfig.colors || []).filter((c) => !DEFAULT_COLORS.includes(c));
  const modeInit = target.variantConfig.mode || 'none';
  const thrInit = Number.isInteger(target.lowStockThreshold) ? target.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD;
  const allowNegState = { checked: false };

  const renderVariantRowsHtml = () => {
    const vars = Array.isArray(target.variants) ? target.variants : [];
    const thr = Number.isInteger(target.lowStockThreshold) ? target.lowStockThreshold : DEFAULT_LOW_STOCK_THRESHOLD;
    if (!vars.length) {
      return '<div class="small muted prod-empty-note">هنوز ترکیبی ساخته نشده است. از بخش بالا حالت تنوع را انتخاب و «ساخت / به‌روزرسانی ترکیب‌ها» را بزنید.</div>';
    }
    return `
      <div class="prod-var-list">
        ${vars.map((v) => {
          const isLow = (Number(v.stock) || 0) <= thr;
          const isNeg = (Number(v.stock) || 0) < 0;
          return `
            <div class="prod-var-card ${isLow ? 'is-low' : ''}" data-var-id="${esc(v.id)}">
              <div class="prod-var-head">
                <strong>${esc(v.label || 'پیش‌فرض')}</strong>
                <span class="pill ${isNeg ? 'pill-bad' : isLow ? 'pill-warn' : 'pill-ok'}">
                  ${isNeg ? 'منفی' : isLow ? 'کمبود' : 'موجود'}: ${faNumber(v.stock || 0)}
                </span>
              </div>
              <div class="prod-var-controls">
                <div class="prod-stock-stepper">
                  <button type="button" class="btn btn-sm" data-var-dec="${esc(v.id)}" aria-label="کاهش موجودی">−</button>
                  <input class="input ltr prod-stock-inp" data-var-stock="${esc(v.id)}" inputmode="numeric" value="${esc(String(v.stock || 0))}" aria-label="موجودی ${esc(v.label)}" />
                  <button type="button" class="btn btn-sm" data-var-inc="${esc(v.id)}" aria-label="افزایش موجودی">＋</button>
                  <button type="button" class="btn btn-sm btn-soft" data-var-save-stock="${esc(v.id)}">ثبت</button>
                </div>
                <div class="prod-barcode-row">
                  <input class="input ltr prod-bc-inp" data-var-bc="${esc(v.id)}" maxlength="40" value="${esc(v.barcode || '')}" placeholder="بارکد یکتا" aria-label="بارکد ${esc(v.label)}" />
                  <button type="button" class="btn btn-sm" data-var-gen-bc="${esc(v.id)}">تولید</button>
                  <button type="button" class="btn btn-sm btn-soft" data-var-save-bc="${esc(v.id)}">ذخیره</button>
                </div>
                <div class="small bad-text" data-var-err="${esc(v.id)}" hidden></div>
              </div>
            </div>`;
        }).join('')}
      </div>
    `;
  };

  openDialog({
    title: `تنوع، موجودی و بارکد: ${target.name}`,
    bottomSheet: true,
    html: `
      <div class="prod-modal-form">
        <section class="prod-drawer-sec">
          <h4>۱. پیکربندی تنوع و هشدار موجودی</h4>
          <div class="prod-more-grid">
            <div class="field">
              <label for="pv-mode">حالت تنوع</label>
              <select class="select" id="pv-mode">
                ${Object.entries(VARIANT_MODE_LABELS).map(([k, lbl]) => `
                  <option value="${esc(k)}" ${modeInit === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="pv-thr">آستانه هشدار کمبود</label>
              <input class="input ltr" id="pv-thr" inputmode="numeric" value="${esc(String(thrInit))}" />
            </div>
          </div>

          <div id="pv-color-box" class="field">
            <label>رنگ‌های پیش‌فرض</label>
            <div class="prod-chip-picker">
              ${DEFAULT_COLORS.slice(0, 18).map((c) => `
                <button type="button" class="prod-pick-chip ${selectedColors.has(c) ? 'active' : ''}" data-pick-color="${esc(c)}">${esc(c)}</button>`).join('')}
            </div>
            <input class="input" id="pv-color-custom" value="${esc(customColorsInit.join('، '))}" placeholder="رنگ‌های دلخواه (با ویرگول جدا کنید)" />
          </div>

          <div id="pv-size-box" class="field">
            <label>سایزها (۳۴ تا ۴۶)</label>
            <div class="prod-chip-picker">
              ${DEFAULT_SIZES.map((s) => `
                <button type="button" class="prod-pick-chip ${selectedSizes.has(s) ? 'active' : ''}" data-pick-size="${esc(s)}">${esc(toFaDigits(s))}</button>`).join('')}
            </div>
          </div>

          <div id="pv-custom-box" class="prod-more-grid">
            <div class="field">
              <label for="pv-custom-label">نام ویژگی سفارشی</label>
              <input class="input" id="pv-custom-label" maxlength="30" value="${esc(target.variantConfig.customLabel || '')}" placeholder="مثلاً جنس بند" />
            </div>
            <div class="field">
              <label for="pv-custom-vals">مقادیر (با ویرگول جدا کنید)</label>
              <input class="input" id="pv-custom-vals" value="${esc((target.variantConfig.customValues || []).join('، '))}" placeholder="مثلاً کوتاه، بلند" />
            </div>
          </div>

          <div class="prod-modal-actions">
            <button type="button" class="btn btn-primary prod-btn-lg" id="pv-rebuild-btn">ساخت / به‌روزرسانی ترکیب‌ها</button>
          </div>
          <div class="small muted">موجودی و بارکد ترکیب‌های قبلی هنگام به‌روزرسانی حفظ می‌شوند.</div>
        </section>

        <section class="prod-drawer-sec">
          <div class="prod-sec-head">
            <h4>۲. موجودی و بارکد ترکیب‌ها</h4>
            <label class="prod-check-row small">
              <input type="checkbox" id="pv-allow-neg" />
              <span>اجازه موجودی منفی</span>
            </label>
          </div>
          <div id="pv-variants-wrap">${renderVariantRowsHtml()}</div>
        </section>

        <section class="prod-drawer-sec">
          <div class="prod-sec-head">
            <h4>۳. منبع محصول</h4>
            <span class="pill pill-info">${esc(supplierPanelAdapter.statusLabel)}</span>
          </div>
          <div class="prod-more-grid">
            <div class="field">
              <label for="pv-source">نوع منبع</label>
              <select class="select" id="pv-source">
                <option value="manual" ${target.source !== 'linked' ? 'selected' : ''}>دستی (manual)</option>
                <option value="linked" ${target.source === 'linked' ? 'selected' : ''}>متصل به پنل تأمین‌کننده (به‌زودی)</option>
              </select>
            </div>
            <div class="field">
              <label for="pv-sup-ref">شناسه پنل تأمین‌کننده</label>
              <input class="input ltr" id="pv-sup-ref" maxlength="80" value="${esc(target.supplierRef || '')}" placeholder="اختیاری" />
            </div>
          </div>
          <div class="field">
            <label for="pv-ext-id">کد محصول در تأمین‌کننده (externalId)</label>
            <input class="input ltr" id="pv-ext-id" maxlength="80" value="${esc(target.externalId || '')}" placeholder="اختیاری" />
          </div>
          <div class="small muted">آخرین همگام‌سازی: ${target.lastSyncAt ? esc(toFaDigits(new Date(target.lastSyncAt).toLocaleString('fa-IR'))) : 'هنوز انجام نشده'}</div>
          <div class="prod-modal-actions">
            <button type="button" class="btn btn-soft prod-btn-lg" id="pv-save-source-btn">ذخیره تنظیمات منبع</button>
          </div>
        </section>
      </div>
    `,
    onMount(body) {
      const modeSel = body.querySelector('#pv-mode');
      const colorBox = body.querySelector('#pv-color-box');
      const sizeBox = body.querySelector('#pv-size-box');
      const customBox = body.querySelector('#pv-custom-box');
      const wrap = body.querySelector('#pv-variants-wrap');
      const allowNegInp = body.querySelector('#pv-allow-neg');

      const syncVisibility = () => {
        const m = modeSel?.value || 'none';
        if (colorBox) colorBox.hidden = m !== 'color' && m !== 'both';
        if (sizeBox) sizeBox.hidden = m !== 'size' && m !== 'both';
        if (customBox) customBox.hidden = m !== 'custom';
      };
      modeSel?.addEventListener('change', syncVisibility);
      syncVisibility();

      allowNegInp?.addEventListener('change', () => {
        allowNegState.checked = Boolean(allowNegInp.checked);
      });

      body.querySelectorAll('[data-pick-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const c = btn.dataset.pickColor;
          if (selectedColors.has(c)) selectedColors.delete(c);
          else selectedColors.add(c);
          btn.classList.toggle('active', selectedColors.has(c));
        });
      });

      body.querySelectorAll('[data-pick-size]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = btn.dataset.pickSize;
          if (selectedSizes.has(s)) selectedSizes.delete(s);
          else selectedSizes.add(s);
          btn.classList.toggle('active', selectedSizes.has(s));
        });
      });

      const bindVariantRowEvents = () => {
        const setErr = (varId, msg) => {
          const el = wrap.querySelector(`[data-var-err="${varId}"]`);
          if (!el) return;
          el.hidden = !msg;
          el.textContent = msg || '';
        };

        const saveStock = (varId, nextVal) => {
          const res = adjustVariantStock(target.id, varId, {
            nextStock: nextVal,
            allowNegative: allowNegState.checked,
            actor,
            accDataOverride: accData,
          });
          if (!res.ok) {
            setErr(varId, res.error);
            showToast(res.error, res.needsConfirmNegative ? 'warn' : 'bad');
            return;
          }
          setErr(varId, '');
          wrap.innerHTML = renderVariantRowsHtml();
          bindVariantRowEvents();
          showToast(res.lowStock ? `موجودی ثبت شد (هشدار کمبود: ${faNumber(res.stock)}).` : 'موجودی به‌روزرسانی شد.', res.lowStock ? 'warn' : 'ok');
          if (typeof onSaved === 'function') onSaved(target);
        };

        wrap.querySelectorAll('[data-var-dec]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const vid = btn.dataset.varDec;
            const inp = wrap.querySelector(`[data-var-stock="${vid}"]`);
            const next = parseNumericInput(inp?.value, { fallback: 0, allowDecimal: false }) - 1;
            saveStock(vid, next);
          });
        });
        wrap.querySelectorAll('[data-var-inc]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const vid = btn.dataset.varInc;
            const inp = wrap.querySelector(`[data-var-stock="${vid}"]`);
            const next = parseNumericInput(inp?.value, { fallback: 0, allowDecimal: false }) + 1;
            saveStock(vid, next);
          });
        });
        wrap.querySelectorAll('[data-var-save-stock]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const vid = btn.dataset.varSaveStock;
            const inp = wrap.querySelector(`[data-var-stock="${vid}"]`);
            saveStock(vid, inp?.value ?? 0);
          });
        });
        wrap.querySelectorAll('[data-var-gen-bc]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const vid = btn.dataset.varGenBc;
            const inp = wrap.querySelector(`[data-var-bc="${vid}"]`);
            if (!inp) return;
            inp.value = generateUniqueBarcode(loadCatalog(accData), target, 1);
            setErr(vid, '');
          });
        });
        wrap.querySelectorAll('[data-var-bc]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const vid = inp.dataset.varBc;
            const chk = validateUniqueBarcode(loadCatalog(accData), inp.value, {
              excludeItemId: target.id,
              excludeVariantId: vid,
            });
            setErr(vid, chk.ok ? '' : chk.error);
          });
        });
        wrap.querySelectorAll('[data-var-save-bc]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const vid = btn.dataset.varSaveBc;
            const inp = wrap.querySelector(`[data-var-bc="${vid}"]`);
            const res = updateVariantBarcode(target.id, vid, inp?.value || '', {
              actor,
              accDataOverride: accData,
            });
            if (!res.ok) {
              setErr(vid, res.error);
              showToast(res.error, 'bad');
              return;
            }
            setErr(vid, '');
            if (inp) inp.value = res.barcode;
            showToast('بارکد یکتا ذخیره شد.', 'ok');
            if (typeof onSaved === 'function') onSaved(target);
          });
        });
      };

      bindVariantRowEvents();

      body.querySelector('#pv-rebuild-btn')?.addEventListener('click', () => {
        const mode = modeSel?.value || 'none';
        const customColors = splitValues(body.querySelector('#pv-color-custom')?.value || '');
        const colors = [...selectedColors, ...customColors];
        const sizes = [...selectedSizes];
        const customLabel = cleanText(body.querySelector('#pv-custom-label')?.value || '', 30);
        const customValues = splitValues(body.querySelector('#pv-custom-vals')?.value || '');
        const lowStockThreshold = body.querySelector('#pv-thr')?.value ?? DEFAULT_LOW_STOCK_THRESHOLD;

        if ((mode === 'color' || mode === 'both') && !colors.length) {
          showToast('حداقل یک رنگ انتخاب یا وارد کنید.', 'warn');
          return;
        }
        if ((mode === 'size' || mode === 'both') && !sizes.length) {
          showToast('حداقل یک سایز انتخاب کنید.', 'warn');
          return;
        }
        if (mode === 'custom' && !customValues.length) {
          showToast('حداقل یک مقدار برای ویژگی سفارشی وارد کنید.', 'warn');
          return;
        }

        try {
          target = updateProductVariantConfig(target.id, {
            mode,
            colors,
            sizes,
            customLabel,
            customValues,
            lowStockThreshold,
          }, { actor, accDataOverride: accData });
          wrap.innerHTML = renderVariantRowsHtml();
          bindVariantRowEvents();
          showToast(`${faNumber(target.variants.length)} ترکیب به‌روزرسانی شد.`, 'ok');
          if (typeof onSaved === 'function') onSaved(target);
        } catch (err) {
          showToast(err?.message || 'خطا در ذخیره تنوع‌ها.', 'bad');
        }
      });

      body.querySelector('#pv-save-source-btn')?.addEventListener('click', () => {
        const res = updateProductSourceSettings(target.id, {
          source: body.querySelector('#pv-source')?.value || 'manual',
          supplierRef: body.querySelector('#pv-sup-ref')?.value || '',
          externalId: body.querySelector('#pv-ext-id')?.value || '',
          lowStockThreshold: body.querySelector('#pv-thr')?.value ?? target.lowStockThreshold,
        }, { actor, accDataOverride: accData });
        if (!res.ok) {
          showToast(res.error, 'bad');
          return;
        }
        showToast('تنظیمات منبع ذخیره شد.', 'ok');
        if (typeof onSaved === 'function') onSaved(target);
      });
    },
  });
}
