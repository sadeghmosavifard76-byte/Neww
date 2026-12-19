/**
 * پنجره و بخش تنظیمات یکپارچه «ظاهر» (رنگ تم، انیمیشن، نوشته‌ها و ویجت شناور)
 * قابل استفاده هم در «تنظیمات» (tools.js) و هم به‌صورت پنجره سریع برای تمام کاربران
 */

import { esc } from '../core/security.js';
import {
  THEME_PRESETS,
  normalizeHex,
  normalizeMotionMode,
  isOsReducedMotion,
  isLowSpecDevice,
  readSavedThemePrefs,
  saveThemePrefs,
  applyThemeAppearance,
} from '../core/themeEngine.js';
import {
  FONT_SIZE_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  TEXT_COLOR_OPTIONS,
  loadTypographyPrefs,
  saveTypographyPrefs,
  resetTypographyPrefs,
} from '../services/typographyPrefs.js';
import { openDialog, showToast } from './feedback.js';

const MOTION_LABELS = Object.freeze({
  full: '✨ کامل',
  mild: '🌤 ملایم',
  off: '⏸ خاموش',
});

export function buildTypographyMarkup(prefs = null) {
  const cur = prefs || loadTypographyPrefs();
  return `
    <div class="typo-controls-panel" data-typography-panel="1">
      <div class="typo-field">
        <div class="theme-section-lbl">
          <span>اندازه نوشته</span>
          <span class="small muted">${esc(FONT_SIZE_OPTIONS.find((o) => o.id === cur.fs)?.label || 'معمولی')}</span>
        </div>
        <div class="typo-opt-grid typo-fs-grid" role="group" aria-label="اندازه نوشته">
          ${FONT_SIZE_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="typo-opt-btn ${cur.fs === opt.id ? 'is-active' : ''}"
              data-typo-fs="${esc(opt.id)}"
              aria-pressed="${cur.fs === opt.id ? 'true' : 'false'}"
            >
              <span class="typo-opt-lbl">${esc(opt.label)}</span>
              <span class="typo-opt-sub ltr">${esc(opt.pct)}</span>
            </button>`
          ).join('')}
        </div>
      </div>

      <div class="typo-field">
        <div class="theme-section-lbl">
          <span>ضخامت نوشته</span>
          <span class="small muted">${esc(FONT_WEIGHT_OPTIONS.find((o) => o.id === cur.fw)?.label || 'معمولی')}</span>
        </div>
        <div class="typo-opt-grid typo-fw-grid" role="group" aria-label="ضخامت نوشته">
          ${FONT_WEIGHT_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="typo-opt-btn ${cur.fw === opt.id ? 'is-active' : ''}"
              data-typo-fw="${esc(opt.id)}"
              aria-pressed="${cur.fw === opt.id ? 'true' : 'false'}"
            >
              <span class="typo-opt-lbl" data-fw-preview="${esc(opt.id)}">${esc(opt.label)}</span>
            </button>`
          ).join('')}
        </div>
      </div>

      <div class="typo-field">
        <div class="theme-section-lbl">
          <span>رنگ متن اصلی</span>
          <span class="small muted">${esc(TEXT_COLOR_OPTIONS.find((o) => o.id === cur.tc)?.label || 'پیش‌فرض')}</span>
        </div>
        <div class="typo-color-grid" role="group" aria-label="رنگ متن اصلی">
          ${TEXT_COLOR_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="typo-color-btn ${cur.tc === opt.id ? 'is-active' : ''}"
              data-typo-tc="${esc(opt.id)}"
              aria-pressed="${cur.tc === opt.id ? 'true' : 'false'}"
            >
              <span class="typo-swatch" data-tc-swatch="${esc(opt.id)}" aria-hidden="true"></span>
              <span class="typo-color-lbl">${esc(opt.label)}</span>
            </button>`
          ).join('')}
        </div>
        <p class="theme-motion-hint">فقط رنگ متن اصلی تغییر می‌کند؛ رنگ وضعیت‌ها (سبز، زرد و قرمز) ثابت می‌ماند.</p>
      </div>

      <div class="typo-preview-box" aria-label="پیش‌نمایش نوشته">
        <div class="typo-preview-cap small muted">پیش‌نمایش زنده:</div>
        <p class="typo-preview-sample">سفارش #۱۰۰۱ — کفش دربی چرم گاوی به مبلغ ۲,۸۵۰,۰۰۰ تومان آماده ارسال است.</p>
        <div class="typo-preview-status">
          <span class="pill pill-ok">ارسال‌شده</span>
          <span class="pill pill-warn">در انتظار</span>
          <span class="pill pill-bad">پیگیری فوری</span>
        </div>
      </div>

      <div class="typo-reset-row">
        <button type="button" class="btn btn-sm" id="typo-reset-btn">↺ بازنشانی به پیش‌فرض</button>
      </div>
    </div>
  `;
}

export function buildAppearanceMarkup(stateSettings = {}, opts = {}) {
  const {
    includeWidget = false,
    dialEnabled = true,
    openSection = 'theme',
  } = opts || {};

  const saved = readSavedThemePrefs();
  const themeMode = stateSettings.theme === 'dark' ? 'dark' : 'light';
  const preset = saved.hasSavedPreset ? saved.preset : (stateSettings.themePreset || 'burgundy');
  const customColor = normalizeHex(
    saved.hasSavedCustom ? saved.customColor : (stateSettings.themeCustomColor || '#500719'),
    '#500719'
  );
  const motionMode = saved.hasSavedMotion
    ? saved.motionMode
    : stateSettings.motionMode
      ? normalizeMotionMode(stateSettings.motionMode, 'full')
      : typeof stateSettings.motion3d === 'boolean'
        ? (stateSettings.motion3d ? 'full' : 'off')
        : 'full';
  const motion3d = motionMode !== 'off';
  const osReduced = isOsReducedMotion();
  const lowSpec = isLowSpecDevice();
  const motionHint = osReduced
    ? 'تنظیم «کاهش حرکت» گوشی شما فعال است و انیمیشن‌ها به‌صورت خودکار خاموش شده‌اند.'
    : lowSpec && motionMode === 'full'
      ? 'برای روانی بیشتر روی این دستگاه، حالت ملایم به‌طور خودکار اعمال می‌شود.'
      : 'فقط با تغییرهای سبک گرافیکی (transform و opacity) بدون افت سرعت.';
  const presetList = Object.values(THEME_PRESETS);
  const presetLabel = preset === 'custom' ? 'رنگ دلخواه' : THEME_PRESETS[preset]?.label || 'زرشکی امپراطور';
  const typoPrefs = loadTypographyPrefs();
  const typoSummary = `${FONT_SIZE_OPTIONS.find((o) => o.id === typoPrefs.fs)?.label || 'معمولی'} · ${FONT_WEIGHT_OPTIONS.find((o) => o.id === typoPrefs.fw)?.label || 'معمولی'}`;

  return `
    <div class="theme-appearance-card appear-acc-stack" data-appearance-panel="1">
      <details class="appear-acc-item" data-appear-sec="theme" ${openSection === 'theme' ? 'open' : ''}>
        <summary class="appear-acc-head">
          <span class="appear-acc-title">
            <span aria-hidden="true">🎨</span>
            <span>رنگ تم</span>
            <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
          </span>
          <span class="appear-acc-end">
            <span class="tool-status">${esc(presetLabel)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="appear-acc-body">
          <div class="theme-section-lbl">
            <span>🌓 حالت نمایش</span>
            <span class="small muted">${themeMode === 'dark' ? 'حالت تاریک فعال' : 'حالت روشن فعال'}</span>
          </div>
          <div class="theme-mode-switch" role="group" aria-label="حالت روشن و تاریک">
            <button type="button" class="theme-mode-btn ${themeMode === 'light' ? 'is-active' : ''}" data-theme-mode="light" aria-pressed="${themeMode === 'light' ? 'true' : 'false'}">
              <span aria-hidden="true">☀️</span>
              <span>حالت روشن</span>
            </button>
            <button type="button" class="theme-mode-btn ${themeMode === 'dark' ? 'is-active' : ''}" data-theme-mode="dark" aria-pressed="${themeMode === 'dark' ? 'true' : 'false'}">
              <span aria-hidden="true">🌙</span>
              <span>حالت تاریک</span>
            </button>
          </div>

          <div class="theme-section-lbl">
            <span>رنگ‌بندی چرمی و طلایی کل برنامه</span>
            <span class="small muted">${esc(presetLabel)}</span>
          </div>
          <div class="theme-preset-grid" role="group" aria-label="انتخاب تم رنگی">
            ${presetList
              .map(
                (p) => `
              <button
                type="button"
                class="theme-preset-btn ${preset === p.id ? 'is-active' : ''}"
                data-theme-preset="${esc(p.id)}"
                aria-pressed="${preset === p.id ? 'true' : 'false'}"
              >
                <span class="theme-swatch" data-preset="${esc(p.id)}" aria-hidden="true"></span>
                <span class="theme-preset-name">${esc(p.label)}</span>
              </button>`
              )
              .join('')}
          </div>

          <div class="theme-custom-row">
            <div class="theme-custom-picker-wrap">
              <span class="theme-swatch" data-preset="custom" id="appearance-custom-swatch" aria-hidden="true"></span>
              <div>
                <strong class="small">انتخاب رنگ دلخواه شما</strong>
                <div class="small muted ltr" id="appearance-custom-hex">${esc(customColor.toUpperCase())}</div>
              </div>
            </div>
            <div class="theme-custom-picker-wrap">
              <input
                type="color"
                class="theme-color-input"
                id="appearance-custom-color"
                value="${esc(customColor)}"
                aria-label="انتخاب رنگ دلخواه تم"
              />
              <button
                type="button"
                class="btn btn-sm ${preset === 'custom' ? 'btn-gold' : 'btn-primary'}"
                id="appearance-apply-custom"
              >
                اعمال رنگ دلخواه
              </button>
            </div>
          </div>
        </div>
      </details>

      <details class="appear-acc-item" data-appear-sec="motion" ${openSection === 'motion' ? 'open' : ''}>
        <summary class="appear-acc-head">
          <span class="appear-acc-title">
            <span aria-hidden="true">✨</span>
            <span>انیمیشن</span>
            <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
          </span>
          <span class="appear-acc-end">
            <span class="tool-status">${esc(MOTION_LABELS[motionMode] || 'کامل')}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="appear-acc-body">
          <div class="theme-motion-row">
            <label class="tool-toggle">
              <span>✨ انیمیشن‌های سه‌بعدی و درخشش طلاکوب</span>
              <input type="checkbox" id="appearance-motion-3d" ${motion3d ? 'checked' : ''} />
            </label>
            <div class="theme-motion-modes" role="group" aria-label="شدت انیمیشن‌های سه‌بعدی">
              ${['full', 'mild', 'off']
                .map(
                  (m) => `
                <button
                  type="button"
                  class="theme-motion-btn ${motionMode === m ? 'is-active' : ''}"
                  data-motion-mode="${m}"
                  aria-pressed="${motionMode === m ? 'true' : 'false'}"
                >${MOTION_LABELS[m]}</button>`
                )
                .join('')}
            </div>
            <p class="theme-motion-hint">${esc(motionHint)}</p>
          </div>
        </div>
      </details>

      <details class="appear-acc-item" data-appear-sec="typography" ${openSection === 'typography' ? 'open' : ''}>
        <summary class="appear-acc-head">
          <span class="appear-acc-title">
            <span aria-hidden="true">🔤</span>
            <span>نوشته‌ها (اندازه، ضخامت، رنگ)</span>
            <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
          </span>
          <span class="appear-acc-end">
            <span class="tool-status" id="typo-sec-status">${esc(typoSummary)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="appear-acc-body">
          ${buildTypographyMarkup(typoPrefs)}
        </div>
      </details>

      ${
        includeWidget
          ? `<details class="appear-acc-item" data-appear-sec="widget" ${openSection === 'widget' ? 'open' : ''}>
              <summary class="appear-acc-head">
                <span class="appear-acc-title">
                  <span aria-hidden="true">🧭</span>
                  <span>ویجت شناور</span>
                  <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
                </span>
                <span class="appear-acc-end">
                  <span class="tool-status">${dialEnabled !== false ? 'فعال' : 'خاموش'}</span>
                  <span class="tool-acc-chev" aria-hidden="true">▾</span>
                </span>
              </summary>
              <div class="appear-acc-body">
                <p class="small muted">میانبرها، جایگاه و ظاهر دکمه‌ی شناور سریع خود را شخصی‌سازی کنید.</p>
                <button type="button" class="btn btn-gold btn-lg-eq" id="open-widget-settings-btn-tab">✨ تنظیمات ویجت من</button>
              </div>
            </details>`
          : ''
      }
    </div>
  `;
}

export function bindAppearanceControls({ container, ctx, onAfterChange } = {}) {
  if (!container) return;

  const syncCustomSwatch = (hex) => {
    const clean = normalizeHex(hex, '#500719');
    const swatch = container.querySelector('#appearance-custom-swatch');
    if (swatch) swatch.style.setProperty('--custom-swatch', clean);
    const hexLbl = container.querySelector('#appearance-custom-hex');
    if (hexLbl) hexLbl.textContent = clean.toUpperCase();
  };

  const syncTypoButtons = (prefs) => {
    container.querySelectorAll('[data-typo-fs]').forEach((btn) => {
      const act = btn.dataset.typoFs === prefs.fs;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    container.querySelectorAll('[data-typo-fw]').forEach((btn) => {
      const act = btn.dataset.typoFw === prefs.fw;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    container.querySelectorAll('[data-typo-tc]').forEach((btn) => {
      const act = btn.dataset.typoTc === prefs.tc;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    const statusEl = container.querySelector('#typo-sec-status');
    if (statusEl) {
      statusEl.textContent = `${FONT_SIZE_OPTIONS.find((o) => o.id === prefs.fs)?.label || 'معمولی'} · ${FONT_WEIGHT_OPTIONS.find((o) => o.id === prefs.fw)?.label || 'معمولی'}`;
    }
  };

  const saved = readSavedThemePrefs();
  const sSettings = ctx?.store?.getState?.()?.settings || {};
  const initHex = normalizeHex(sSettings.themeCustomColor || saved.customColor || '#500719', '#500719');
  syncCustomSwatch(initHex);

  const commitAppearance = (patch, toastMsg = '') => {
    const curSettings = ctx?.store?.getState?.()?.settings || {};
    const curSaved = readSavedThemePrefs();
    const nextThemeMode = patch.theme !== undefined ? patch.theme : curSettings.theme || 'light';
    const nextPreset =
      patch.themePreset !== undefined
        ? patch.themePreset
        : curSaved.hasSavedPreset
          ? curSaved.preset
          : (curSettings.themePreset || 'burgundy');
    const nextCustom = normalizeHex(
      patch.themeCustomColor !== undefined
        ? patch.themeCustomColor
        : curSaved.hasSavedCustom
          ? curSaved.customColor
          : (curSettings.themeCustomColor || '#500719'),
      '#500719'
    );
    const nextMotionMode =
      patch.motionMode !== undefined
        ? normalizeMotionMode(patch.motionMode, 'full')
        : typeof patch.motion3d === 'boolean'
          ? (patch.motion3d ? 'full' : 'off')
          : curSaved.hasSavedMotion
            ? curSaved.motionMode
            : curSettings.motionMode
              ? normalizeMotionMode(curSettings.motionMode, 'full')
              : (typeof curSettings.motion3d === 'boolean' ? (curSettings.motion3d ? 'full' : 'off') : 'full');
    const nextMotion = nextMotionMode !== 'off';

    saveThemePrefs({ preset: nextPreset, customColor: nextCustom, motionMode: nextMotionMode });
    applyThemeAppearance({
      themeMode: nextThemeMode,
      preset: nextPreset,
      customColor: nextCustom,
      motionMode: nextMotionMode,
    });

    if (ctx?.store?.update) {
      ctx.store.update((s) => {
        if (!s.settings) s.settings = {};
        s.settings.theme = nextThemeMode;
        s.settings.themePreset = nextPreset;
        s.settings.themeCustomColor = nextCustom;
        s.settings.motionMode = nextMotionMode;
        s.settings.motion3d = nextMotion;
      });
    }

    container.querySelectorAll('[data-theme-mode]').forEach((btn) => {
      const act = btn.dataset.themeMode === nextThemeMode;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    container.querySelectorAll('[data-theme-preset]').forEach((btn) => {
      const act = btn.dataset.themePreset === nextPreset;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    const customBtn = container.querySelector('#appearance-apply-custom');
    if (customBtn) {
      customBtn.classList.toggle('btn-gold', nextPreset === 'custom');
      customBtn.classList.toggle('btn-primary', nextPreset !== 'custom');
    }
    const motionChk = container.querySelector('#appearance-motion-3d');
    if (motionChk) motionChk.checked = nextMotion;
    container.querySelectorAll('[data-motion-mode]').forEach((btn) => {
      const act = btn.dataset.motionMode === nextMotionMode;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', act ? 'true' : 'false');
    });
    syncCustomSwatch(nextCustom);

    if (toastMsg) showToast(toastMsg, 'ok');
    onAfterChange?.({
      theme: nextThemeMode,
      preset: nextPreset,
      customColor: nextCustom,
      motionMode: nextMotionMode,
      motion3d: nextMotion,
    });
  };

  container.querySelectorAll('[data-theme-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.themeMode === 'dark' ? 'dark' : 'light';
      commitAppearance({ theme: mode }, mode === 'dark' ? 'حالت تاریک فعال شد.' : 'حالت روشن فعال شد.');
    });
  });

  container.querySelectorAll('[data-theme-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const presetId = btn.dataset.themePreset;
      if (!THEME_PRESETS[presetId]) return;
      commitAppearance(
        { themePreset: presetId },
        `تم «${THEME_PRESETS[presetId].label}» فعال شد.`
      );
    });
  });

  const colorInput = container.querySelector('#appearance-custom-color');
  colorInput?.addEventListener('input', () => {
    const hex = normalizeHex(colorInput.value, '#500719');
    syncCustomSwatch(hex);
    const curMode = ctx?.store?.getState?.()?.settings?.theme || 'light';
    const curMotionMode = readSavedThemePrefs().motionMode;
    applyThemeAppearance({
      themeMode: curMode,
      preset: 'custom',
      customColor: hex,
      motionMode: curMotionMode,
    });
  });

  container.querySelector('#appearance-apply-custom')?.addEventListener('click', () => {
    const hex = normalizeHex(colorInput?.value || initHex, '#500719');
    commitAppearance({ themePreset: 'custom', themeCustomColor: hex }, 'رنگ دلخواه روی کل برنامه اعمال شد.');
  });

  container.querySelector('#appearance-motion-3d')?.addEventListener('change', (e) => {
    const enabled = Boolean(e.target.checked);
    commitAppearance(
      { motionMode: enabled ? 'full' : 'off' },
      enabled ? '✨ انیمیشن‌های سه‌بعدی روشن شد.' : 'انیمیشن‌های سه‌بعدی خاموش شد.'
    );
  });

  container.querySelectorAll('[data-motion-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = normalizeMotionMode(btn.dataset.motionMode, 'full');
      const msg =
        mode === 'off'
          ? 'انیمیشن‌های سه‌بعدی خاموش شد.'
          : mode === 'mild'
            ? 'حالت انیمیشن ملایم (کم‌مصرف) فعال شد.'
            : '✨ انیمیشن‌های سه‌بعدی کامل فعال شد.';
      commitAppearance({ motionMode: mode }, msg);
    });
  });

  container.querySelectorAll('[data-typo-fs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = saveTypographyPrefs({ fs: btn.dataset.typoFs });
      syncTypoButtons(next);
      showToast('اندازه نوشته ذخیره شد.', 'ok');
    });
  });

  container.querySelectorAll('[data-typo-fw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = saveTypographyPrefs({ fw: btn.dataset.typoFw });
      syncTypoButtons(next);
      showToast('ضخامت نوشته ذخیره شد.', 'ok');
    });
  });

  container.querySelectorAll('[data-typo-tc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = saveTypographyPrefs({ tc: btn.dataset.typoTc });
      syncTypoButtons(next);
      showToast('رنگ متن اصلی ذخیره شد.', 'ok');
    });
  });

  container.querySelector('#typo-reset-btn')?.addEventListener('click', () => {
    const next = resetTypographyPrefs();
    syncTypoButtons(next);
    showToast('نوشته‌ها به حالت پیش‌فرض بازنشانی شد.', 'ok');
  });

  container.querySelector('#open-widget-settings-btn-tab')?.addEventListener('click', () => {
    ctx?.actions?.openWidgetSettings?.();
  });
}

export function openAppearanceModal(ctx) {
  const settings = ctx?.store?.getState?.()?.settings || {};
  const dial = settings.dial || { enabled: true };
  openDialog({
    title: '🎨 ظاهر، نوشته‌ها و ویجت شناور',
    bottomSheet: true,
    html: `
      <div class="view-container gap-sm">
        ${buildAppearanceMarkup(settings, { includeWidget: true, dialEnabled: dial.enabled !== false })}
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-primary btn-sm" id="appearance-modal-done">✔ بستن</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      bindAppearanceControls({ container: body, ctx });
      body.querySelector('#appearance-modal-done')?.addEventListener('click', close);
    },
  });
}
