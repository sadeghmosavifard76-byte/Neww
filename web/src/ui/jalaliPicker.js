/**
 * تقویم شمسی تعاملی (Jalali Date Picker)، جداکننده ۳ رقمی تومان و صدای اعلان ملایم
 * - پشتیبانی از انتخاب روز (`YYYY/MM/DD`) و ماه/سال (`YYYY/MM`)
 * - افزودن خودکار دقیقاً یک دکمه 📅 کنار هر input دارای `data-jalali-date`
 * - سازگار با CSP سخت‌گیرانه (بدون style inline و بدون اسکریپت inline) و موبایل ۳۶۰px
 */

import { esc } from '../core/security.js';
import { faNumber, toFaDigits, toJalaliISO, toLatinDigits } from '../core/jalali.js';

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

function isJalaliLeap(year) {
  const rem = ((year - 474) % 2820 + 2820) % 2820 + 474;
  return (((rem + 38) * 682) % 2816) < 682;
}

function daysInJalaliMonth(year, month) {
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  return isJalaliLeap(year) ? 30 : 29;
}

function parseJalaliParts(iso) {
  const clean = toLatinDigits(iso || '').replace(/-/g, '/').trim();
  const full = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (full) {
    return { y: Number(full[1]), m: Math.min(12, Math.max(1, Number(full[2]))), d: Math.min(31, Math.max(1, Number(full[3]))) };
  }
  const ym = clean.match(/^(\d{4})\/(\d{1,2})$/);
  if (ym) {
    return { y: Number(ym[1]), m: Math.min(12, Math.max(1, Number(ym[2]))), d: 1 };
  }
  const today = toJalaliISO().match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  return today ? { y: Number(today[1]), m: Number(today[2]), d: Number(today[3]) } : { y: 1405, m: 1, d: 1 };
}

function applyPickedValue(input, picked) {
  if (!input) return;
  input.value = picked;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * باز کردن پنجره انتخاب تاریخ یا ماه شمسی روی یک فیلد ورودی
 */
export function openJalaliDatePicker(initialValue, onSelect, { mode = 'date', inputEl = null } = {}) {
  const isMonth = mode === 'month';
  const cur = parseJalaliParts(initialValue);
  let viewYear = cur.y;
  let viewMonth = cur.m;

  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog picker-dialog';

  const render = () => {
    const today = parseJalaliParts(toJalaliISO());
    let bodyGridHtml = '';

    if (isMonth) {
      bodyGridHtml = `
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm" data-cal-yr="-1">‹ سال قبل</button>
          <strong>${toFaDigits(viewYear)}</strong>
          <button type="button" class="btn btn-sm" data-cal-yr="1">سال بعد ›</button>
        </div>
        <div class="cal-month-grid">
          ${PERSIAN_MONTHS.map((name, idx) => {
            const mNum = idx + 1;
            const isSel = viewYear === cur.y && mNum === cur.m;
            const isNow = viewYear === today.y && mNum === today.m;
            return `<button type="button" class="cal-day cal-month-btn ${isSel ? 'selected' : ''} ${isNow ? 'today' : ''}" data-month="${mNum}">${esc(name)}</button>`;
          }).join('')}
        </div>`;
    } else {
      const totalDays = daysInJalaliMonth(viewYear, viewMonth);
      let daysHtml = '';
      for (let d = 1; d <= totalDays; d += 1) {
        const isSelected = viewYear === cur.y && viewMonth === cur.m && d === cur.d;
        const isToday = viewYear === today.y && viewMonth === today.m && d === today.d;
        daysHtml += `<button type="button" class="cal-day ${isSelected ? 'selected' : ''} ${isToday ? 'today' : ''}" data-day="${d}">${faNumber(d)}</button>`;
      }
      bodyGridHtml = `
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm" data-cal-nav="-1">‹ ماه قبل</button>
          <strong>${esc(PERSIAN_MONTHS[viewMonth - 1])} ${toFaDigits(viewYear)}</strong>
          <button type="button" class="btn btn-sm" data-cal-nav="1">ماه بعد ›</button>
        </div>
        <div class="cal-grid">${daysHtml}</div>`;
    }

    dialog.innerHTML = `
      <div class="dialog-header">
        <h2>${isMonth ? '📅 انتخاب ماه شمسی' : '📅 انتخاب تاریخ شمسی'}</h2>
        <button type="button" class="icon-btn" data-cal-close aria-label="بستن">✕</button>
      </div>
      <div class="dialog-body">
        ${bodyGridHtml}
        <div class="toolbar justify-between wrap gap-xs">
          <button type="button" class="btn btn-sm btn-gold" data-cal-today>${isMonth ? 'این ماه' : 'امروز'}</button>
          ${inputEl ? '<button type="button" class="btn btn-sm" data-cal-type>⌨️ تایپ دستی</button>' : ''}
          <button type="button" class="btn btn-sm" data-cal-clear>پاک کردن</button>
        </div>
      </div>
    `;

    dialog.querySelector('[data-cal-close]')?.addEventListener('click', () => dialog.close());
    dialog.querySelectorAll('[data-cal-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMonth += Number(btn.dataset.calNav);
        if (viewMonth < 1) {
          viewMonth = 12;
          viewYear -= 1;
        } else if (viewMonth > 12) {
          viewMonth = 1;
          viewYear += 1;
        }
        render();
      });
    });

    dialog.querySelectorAll('[data-cal-yr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewYear += Number(btn.dataset.calYr);
        render();
      });
    });

    dialog.querySelector('[data-cal-today]')?.addEventListener('click', () => {
      const iso = toJalaliISO();
      onSelect(isMonth ? iso.slice(0, 7) : iso);
      dialog.close();
    });

    dialog.querySelector('[data-cal-type]')?.addEventListener('click', () => {
      dialog.close();
      try {
        inputEl?.focus();
      } catch {
        // ignore focus errors
      }
    });

    dialog.querySelector('[data-cal-clear]')?.addEventListener('click', () => {
      onSelect('');
      dialog.close();
    });

    dialog.querySelectorAll('[data-month]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = String(btn.dataset.month).padStart(2, '0');
        onSelect(`${viewYear}/${m}`);
        dialog.close();
      });
    });

    dialog.querySelectorAll('[data-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = String(btn.dataset.day).padStart(2, '0');
        const m = String(viewMonth).padStart(2, '0');
        onSelect(`${viewYear}/${m}/${d}`);
        dialog.close();
      });
    });
  };

  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  document.body.appendChild(dialog);
  render();
  dialog.showModal();
}

/**
 * فعال‌سازی فرمت زنده ۳ رقم ۳ رقم (تومان) روی فیلدهای عددی مبلغ
 */
export function attachTomanFormatter(container) {
  if (!container?.querySelectorAll) return;
  container.querySelectorAll('[data-toman-input]').forEach((input) => {
    const formatCurrent = () => {
      const latin = toLatinDigits(input.value).trim();
      const neg = /^[-−]/.test(latin);
      const digits = latin.replace(/\D/g, '');
      if (!digits) {
        input.value = neg ? '-' : '';
        return;
      }
      input.value = `${neg ? '-' : ''}${Number(digits).toLocaleString('en-US')}`;
    };
    formatCurrent();
    input.addEventListener('input', formatCurrent);
  });
}

/**
 * ارتقای خودکار تمام فیلدهای دارای `data-jalali-date` (بدون تکرار دکمه)
 * - مقدار `"month"` فقط ماه و سال (`YYYY/MM`) برمی‌گرداند.
 * - با لمس روی موبایل، تقویم پیش از باز شدن صفحه‌کلید نمایش داده می‌شود و امکان تایپ دستی هم حفظ است.
 */
export function enhanceJalaliDateInputs(container) {
  if (!container?.querySelectorAll) return 0;
  let added = 0;
  container.querySelectorAll('input[data-jalali-date]').forEach((input) => {
    if (input.dataset?.jalaliEnhanced === '1') return;
    if (input.id) {
      const existingTrig = container.querySelector?.(`[data-jalali-trigger="${input.id}"]`);
      if (existingTrig) {
        if (input.dataset) input.dataset.jalaliEnhanced = '1';
        return;
      }
    }
    const mode = input.dataset?.jalaliDate === 'month' ? 'month' : 'date';
    const openPicker = () => {
      openJalaliDatePicker(
        input.value,
        (picked) => applyPickedValue(input, picked),
        { mode, inputEl: input }
      );
    };

    const parent = input.parentElement;
    if (parent && typeof document !== 'undefined') {
      const hasBtn = parent.querySelector?.('[data-jalali-auto-btn]');
      if (!hasBtn) {
        const wrap = document.createElement('span');
        wrap.className = 'jalali-input-wrap';
        parent.insertBefore?.(wrap, input);
        wrap.appendChild?.(input);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm jalali-auto-btn';
        btn.dataset.jalaliAutoBtn = '1';
        btn.setAttribute('aria-label', mode === 'month' ? 'انتخاب ماه شمسی' : 'انتخاب تاریخ شمسی');
        btn.title = mode === 'month' ? 'انتخاب ماه شمسی' : 'انتخاب تاریخ شمسی';
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openPicker();
        });
        wrap.appendChild?.(btn);
        added += 1;
      }
    }

    input.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'touch') {
        ev.preventDefault();
        input.blur?.();
        openPicker();
      }
    });

    if (input.dataset) input.dataset.jalaliEnhanced = '1';
  });
  return added;
}

/**
 * فعال‌سازی دکمه انتخاب تقویم شمسی کنار فیلدهای تاریخ (قدیمی + خودکار)
 */
export function attachJalaliPickers(container) {
  if (!container?.querySelectorAll) return;
  container.querySelectorAll('[data-jalali-trigger]').forEach((btn) => {
    if (btn.dataset?.jalaliBound === '1') return;
    if (btn.dataset) btn.dataset.jalaliBound = '1';
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.jalaliTrigger;
      const input = container.querySelector(`#${targetId}`) || document.getElementById(targetId);
      if (!input) return;
      const mode = input.dataset?.jalaliDate === 'month' ? 'month' : 'date';
      openJalaliDatePicker(
        input.value,
        (picked) => applyPickedValue(input, picked),
        { mode, inputEl: input }
      );
    });
  });
  enhanceJalaliDateInputs(container);
}

/**
 * صدای اعلان ملایم بدون نیاز به فایل صوتی خارجی (Web Audio API)
 * @param {'chat'|'order'} kind
 */
export function playNotificationChime(kind = 'chat') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = kind === 'order' ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.11;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.2);
    });
  } catch {
    // ignore autoplay restriction
  }
}
