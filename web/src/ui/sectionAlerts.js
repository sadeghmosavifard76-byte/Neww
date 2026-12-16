/**
 * نوار «هشدارهای مهم» هر بخش (همان ظاهر نوار هشدار حسابداری).
 * alerts: [{ level: 'bad'|'warn'|'info', text, attrs }]؛ attrs رشته‌ی data-attribute های از پیش escape‌شده برای هدایت.
 */
import { esc } from '../core/security.js';
import { faNumber } from '../core/jalali.js';

export function renderSectionAlertsHtml(alerts, title = 'هشدار مهم') {
  const list = (alerts || []).filter((a) => a && a.text);
  if (!list.length) return '';
  const hasBad = list.some((a) => a.level === 'bad');
  return `<details class="acc-alerts-bar no-print" ${hasBad ? 'open' : ''}>
    <summary class="acc-alerts-head">
      <span>⚠️ <strong>${faNumber(list.length)} ${esc(title)}</strong> نیازمند بررسی</span>
      <span class="acc-alerts-chev" aria-hidden="true">▾</span>
    </summary>
    <div class="acc-alerts-list">
      ${list
        .map(
          (a) => `<button type="button" class="acc-alert-row pill-${esc(a.level || 'warn')}" ${a.attrs || ''}>
            <span>${a.level === 'bad' ? '🔴' : a.level === 'info' ? 'ℹ️' : '⚠️'} ${esc(a.text)}</span>
            <span class="acc-alert-go" aria-hidden="true">←</span>
          </button>`
        )
        .join('')}
    </div>
  </details>`;
}
