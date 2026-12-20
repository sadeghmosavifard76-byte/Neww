/**
 * ابزارها و ثابت‌های مشترک بین زیرتب‌های حسابداری
 */
import { faNumber, toFaDigits } from '../../core/jalali.js';
import { showToast } from '../../ui/feedback.js';
import { PAYMENT_METHOD_KEYS, CHART_OF_ACCOUNTS, Money } from '../../core/accountingEngine.js';

export const PAY_LABEL = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
export const ACC_LABEL = Object.fromEntries(CHART_OF_ACCOUNTS.map((a) => [a.key, `${a.code} · ${a.label}`]));

export function fmt(n, masked, approx = false) {
  return Money.format(n, { masked, approx });
}

export function fmtShort(n, masked) {
  if (masked) return Money.format(n, { masked: true });
  const num = Number(n) || 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  const trimDec = (v) =>
    toFaDigits(v.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1').replace('.', '٫'));
  if (abs >= 1_000_000_000) return `${sign}${trimDec((abs / 1_000_000_000).toFixed(1))} میلیارد`;
  if (abs >= 1_000_000) return `${sign}${trimDec((abs / 1_000_000).toFixed(1))} میلیون`;
  if (abs >= 10_000) return `${sign}${faNumber(Math.round(abs / 1000))} هزار`;
  return `${sign}${faNumber(Math.round(abs))} تومان`;
}

export function isMob() {
  return typeof window !== 'undefined' && window.innerWidth <= 780;
}

export function bindSubKpiTaps(scope) {
  scope.querySelectorAll('.acc-kpi-tap').forEach((card) => {
    if (card.dataset.kpiTapBound) return;
    card.dataset.kpiTapBound = '1';
    card.addEventListener('click', () => {
      const valEl = card.querySelector('.kpi-value') || card;
      const expanded = card.classList.toggle('is-full-amt');
      valEl.textContent = expanded ? card.dataset.kpiFull : card.dataset.kpiShort;
      if (expanded && card.dataset.kpiFull) {
        showToast(`${card.dataset.kpiLabel || 'مبلغ دقیق'}: ${card.dataset.kpiFull}`, 'default', 2600);
      }
    });
  });
}

export const SUB_PAGE_STEP = 20;
