/**
 * ابزار تنبل (Lazy) برای لیست‌های بلند و جستجوی با تأخیر (Debounce)
 *
 * - فقط توسط صفحات تنبل (سفارش‌ها، مشتریان، CRM، حسابداری، بسته‌بندی، مرسولات) بارگذاری می‌شود
 *   و هیچ باری به حجم شروع برنامه اضافه نمی‌کند.
 * - ساخت تدریجی ردیف‌ها (۴۰ یا ۵۰ تا در هر گام) هم با اسکرول خودکار (IntersectionObserver)
 *   و هم با دکمه «نمایش ۵۰ تای بعدی» بدون بازسازی کل صفحه.
 * - تأخیر استاندارد ۲۵۰ میلی‌ثانیه برای جستجو و فیلتر تا با تایپ هر حرف صفحه دوباره رندر نشود.
 */

import { faNumber } from '../core/jalali.js';

export const SEARCH_DEBOUNCE_MS = 250;

/**
 * سازنده تابع debounce تمیز (پیش‌فرض ۲۵۰ میلی‌ثانیه)
 */
export function createDebouncer(delayMs = SEARCH_DEBOUNCE_MS) {
  let timer = null;
  return {
    run(fn) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, delayMs);
    },
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/**
 * ساخت HTML دکمه و نگهبان اسکرول برای «نمایش ۵۰ تای بعدی» (یا ۴۰ تای بعدی)
 */
export function renderLoadMoreFooter({
  buttonId,
  shown,
  total,
  step = 50,
  btnClass = 'btn btn-sm',
  wrapClass = 'toolbar justify-center mt-2',
} = {}) {
  const remaining = Math.max(0, (Number(total) || 0) - (Number(shown) || 0));
  if (remaining <= 0) return '';
  const nextCount = Math.min(step, remaining);
  return `<div class="${wrapClass}" data-lazy-footer="${buttonId}">
    <button type="button" class="${btnClass}" id="${buttonId}" data-lazy-more="1">
      نمایش ${faNumber(nextCount)} تای بعدی (${faNumber(shown)} از ${faNumber(total)})
    </button>
  </div>`;
}

/**
 * اتصال بارگذاری تدریجی بدون بازسازی کل صفحه:
 * - با کلیک روی دکمه یا رسیدن اسکرول به نزدیکی انتهای لیست، فقط دسته بعدی (۴۰ یا ۵۰ ردیف)
 *   به انتهای DOM اضافه می‌شود.
 * - هنگام پاک شدن دکمه از DOM یا اتمام همه ردیف‌ها، Observer به‌طور خودکار قطع می‌شود.
 */
export function bindProgressiveList({
  root,
  buttonSelector,
  items,
  initialShown,
  step = 50,
  onAppendSlice,
  onLimitChange = null,
  autoScroll = true,
  rootMargin = '280px',
}) {
  if (!root || !Array.isArray(items)) return () => {};
  let shown = Math.min(items.length, Math.max(0, Number(initialShown) || step));
  const btn = root.querySelector(buttonSelector);
  if (!btn || shown >= items.length) return () => {};

  const footer = btn.closest('[data-lazy-footer]') || btn.parentElement;
  let observer = null;
  let disposed = false;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  const loadNextBatch = () => {
    if (disposed) return;
    if (!btn.isConnected) {
      cleanup();
      return;
    }
    if (shown >= items.length) {
      footer?.remove();
      cleanup();
      return;
    }

    const nextEnd = Math.min(items.length, shown + step);
    const slice = items.slice(shown, nextEnd);
    const prevShown = shown;
    shown = nextEnd;

    if (slice.length > 0 && typeof onAppendSlice === 'function') {
      onAppendSlice(slice, prevShown, shown);
    }
    if (typeof onLimitChange === 'function') {
      onLimitChange(shown);
    }

    const remaining = items.length - shown;
    if (remaining <= 0) {
      footer?.remove();
      cleanup();
    } else {
      const nextCount = Math.min(step, remaining);
      btn.textContent = `نمایش ${faNumber(nextCount)} تای بعدی (${faNumber(shown)} از ${faNumber(items.length)})`;
    }
  };

  btn.addEventListener('click', loadNextBatch);

  if (autoScroll && typeof globalThis.IntersectionObserver === 'function') {
    observer = new globalThis.IntersectionObserver(
      (entries) => {
        if (disposed) return;
        for (let i = 0; i < entries.length; i += 1) {
          if (entries[i].isIntersecting) {
            loadNextBatch();
            break;
          }
        }
      },
      { root: null, rootMargin, threshold: 0.01 }
    );
    observer.observe(btn);
  }

  return cleanup;
}
