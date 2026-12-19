/**
 * نوار «هشدارهای مهم» هر بخش — تاشو، با نمایش ۳ مورد مهم اول.
 * alerts: [{ level: 'bad'|'warn'|'info', text, attrs }]؛ attrs رشته‌ی data-attribute های از پیش escape‌شده برای هدایت.
 */
import { esc } from '../core/security.js';
import { faNumber } from '../core/jalali.js';

const PRIORITY_RANK = Object.freeze({ bad: 0, warn: 1, info: 2 });

export function renderSectionAlertsHtml(alerts, title = 'هشدار') {
  const list = (alerts || [])
    .filter((a) => a && a.text)
    .slice()
    .sort((a, b) => (PRIORITY_RANK[a.level] ?? 1) - (PRIORITY_RANK[b.level] ?? 1));
  if (!list.length) return '';

  const topThree = list.slice(0, 3);
  const rest = list.slice(3);

  const renderRow = (a) => `<button type="button" class="acc-alert-row pill-${esc(a.level || 'warn')}" ${a.attrs || ''}>
    <span>${a.level === 'bad' ? '🔴' : a.level === 'info' ? 'ℹ️' : '⚠️'} ${esc(a.text)}</span>
    <span class="acc-alert-go" aria-hidden="true">←</span>
  </button>`;

  return `<details class="acc-alerts-bar no-print">
    <summary class="acc-alerts-head">
      <span>⚠️ <strong>${faNumber(list.length)} ${esc(title)}</strong> نیازمند بررسی</span>
      <span class="acc-alerts-chev" aria-hidden="true">▾</span>
    </summary>
    <div class="acc-alerts-list">
      ${topThree.map(renderRow).join('')}
      ${
        rest.length
          ? `<details class="acc-alerts-more">
              <summary class="small muted">مشاهده ${faNumber(rest.length)} هشدار دیگر ▾</summary>
              <div class="acc-alerts-list">${rest.map(renderRow).join('')}</div>
            </details>`
          : ''
      }
    </div>
  </details>`;
}
