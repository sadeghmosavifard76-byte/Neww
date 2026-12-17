/**
 * تب «📞 تلفنچی» در بخش ارتباط با مشتری (CRM)
 * بارگذاری تنبل (lazy) — نمایش آمار تماس‌های خط، تفکیک اپراتور (pbxCallOperator)،
 * نمودار ستونی ساده (سازگار با CSP) و لیست تماس‌ها همراه با «🎧 جزئیات و صدا»
 */

import { esc } from '../core/security.js';
import { faNumber, normalizePersian, displayJalali } from '../core/jalali.js';
import { pbxCallOperator, toCanonicalPhone, formatDisplayPhone } from '../core/crmEngine.js';

export const TELEFONCHY_PAGE_SIZE = 50;

export function formatTelefonchyDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  if (n === 0) return '۰ ثانیه';
  if (n < 60) return `${faNumber(n)} ثانیه`;
  const hours = Math.floor(n / 3600);
  const mins = Math.floor((n % 3600) / 60);
  const remSec = n % 60;
  if (hours > 0) {
    return mins > 0
      ? `${faNumber(hours)} ساعت و ${faNumber(mins)} دقیقه`
      : `${faNumber(hours)} ساعت`;
  }
  return remSec > 0
    ? `${faNumber(mins)} دقیقه و ${faNumber(remSec)} ثانیه`
    : `${faNumber(mins)} دقیقه`;
}

function classifyTelefonchyCall(call) {
  const isOut = call?.direction === 'outbound';
  if (isOut) return 'outbound';
  if (call?.missed) return 'missed';
  return 'answered';
}

export function computeTelefonchySummary(
  pbxCalls = [],
  { directionFilter = 'all', operatorFilter = 'all', search = '', profiles = [] } = {}
) {
  const list = Array.isArray(pbxCalls) ? pbxCalls : [];
  const nameByPhone = new Map();
  for (let i = 0; i < (profiles || []).length; i += 1) {
    const p = profiles[i];
    if (!p?.phone || !p?.name) continue;
    const c = toCanonicalPhone(p.phone);
    if (c && !nameByPhone.has(c)) nameByPhone.set(c, p.name);
  }

  let inboundAnswered = 0;
  let missed = 0;
  let outbound = 0;
  let totalDurationSec = 0;

  const opMap = new Map();
  const dayMap = new Map();
  const enriched = [];

  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (!c) continue;
    const kind = classifyTelefonchyCall(c);
    const dur = Math.max(0, Math.round(Number(c.durationSec) || 0));
    const operator = pbxCallOperator(c);
    const canonPhone = toCanonicalPhone(c.phone);
    const customerName = (canonPhone && nameByPhone.get(canonPhone)) || c.customerName || '';

    totalDurationSec += dur;
    if (kind === 'answered') inboundAnswered += 1;
    else if (kind === 'missed') missed += 1;
    else outbound += 1;

    if (!opMap.has(operator)) {
      opMap.set(operator, {
        operator,
        total: 0,
        inboundAnswered: 0,
        missed: 0,
        outbound: 0,
        totalDurationSec: 0,
      });
    }
    const opRow = opMap.get(operator);
    opRow.total += 1;
    opRow.totalDurationSec += dur;
    if (kind === 'answered') opRow.inboundAnswered += 1;
    else if (kind === 'missed') opRow.missed += 1;
    else opRow.outbound += 1;

    const dateKey = String(c.date || '').trim() || 'نامشخص';
    if (!dayMap.has(dateKey)) {
      dayMap.set(dateKey, {
        key: dateKey,
        label: dateKey !== 'نامشخص' && dateKey.length >= 10 ? displayJalali(dateKey).slice(5) : dateKey,
        answered: 0,
        missed: 0,
        outbound: 0,
        total: 0,
      });
    }
    const dayRow = dayMap.get(dateKey);
    dayRow.total += 1;
    dayRow[kind] += 1;

    enriched.push({
      ...c,
      id: c.id || `pbx_${i}`,
      canonPhone,
      displayPhone: canonPhone ? formatDisplayPhone(canonPhone) : String(c.phone || ''),
      customerName,
      operator,
      kind,
      durationSec: dur,
    });
  }

  const inboundTotal = inboundAnswered + missed;
  const answerRatePct = inboundTotal > 0 ? Math.round((inboundAnswered / inboundTotal) * 100) : 0;

  const byOperator = Array.from(opMap.values())
    .map((r) => {
      const opIn = r.inboundAnswered + r.missed;
      return {
        ...r,
        answerRatePct: opIn > 0 ? Math.round((r.inboundAnswered / opIn) * 100) : 0,
      };
    })
    .sort((a, b) => b.total - a.total || b.inboundAnswered - a.inboundAnswered);

  const dailyBuckets = Array.from(dayMap.values())
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(-14);

  const q = normalizePersian(search);
  const items = enriched
    .filter((item) => {
      if (directionFilter === 'answered' && item.kind !== 'answered') return false;
      if (directionFilter === 'missed' && item.kind !== 'missed') return false;
      if (directionFilter === 'outbound' && item.kind !== 'outbound') return false;
      if (operatorFilter && operatorFilter !== 'all' && item.operator !== operatorFilter) return false;
      if (q) {
        const hay = normalizePersian(
          `${item.customerName} ${item.displayPhone} ${item.phone} ${item.operator} ${item.extName || ''} ${item.date || ''} ${item.result || ''}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));

  return {
    total: enriched.length,
    inboundAnswered,
    missed,
    outbound,
    inboundTotal,
    answerRatePct,
    totalDurationSec,
    byOperator,
    dailyBuckets,
    items,
  };
}

export function buildTelefonchyChartSvg(dailyBuckets = []) {
  if (!dailyBuckets.length) {
    return '<p class="small muted">هنوز تماسی برای رسم نمودار ثبت نشده است.</p>';
  }
  const maxVal = Math.max(1, ...dailyBuckets.map((b) => b.total));
  const barW = 36;
  const gap = 14;
  const padX = 16;
  const topPad = 18;
  const plotH = 120;
  const bottomPad = 28;
  const width = Math.max(320, padX * 2 + dailyBuckets.length * (barW + gap));
  const height = topPad + plotH + bottomPad;
  const baseY = topPad + plotH;

  const barsSvg = dailyBuckets
    .map((b, idx) => {
      const x = padX + idx * (barW + gap);
      const hAns = Math.round((b.answered / maxVal) * plotH);
      const hMiss = Math.round((b.missed / maxVal) * plotH);
      const hOut = Math.round((b.outbound / maxVal) * plotH);
      const yAns = baseY - hAns;
      const yMiss = yAns - hMiss;
      const yOut = yMiss - hOut;
      const topY = Math.min(yAns, yMiss, yOut);

      return `
        <g>
          <title>${esc(b.label)} — کل: ${faNumber(b.total)} | پاسخ‌داده: ${faNumber(b.answered)} | بی‌پاسخ: ${faNumber(b.missed)} | خروجی: ${faNumber(b.outbound)}</title>
          ${hAns > 0 ? `<rect class="svg-bar-ans" x="${x}" y="${yAns}" width="${barW}" height="${hAns}" rx="2"></rect>` : ''}
          ${hMiss > 0 ? `<rect class="svg-bar-miss" x="${x}" y="${yMiss}" width="${barW}" height="${hMiss}" rx="2"></rect>` : ''}
          ${hOut > 0 ? `<rect class="svg-bar-out" x="${x}" y="${yOut}" width="${barW}" height="${hOut}" rx="2"></rect>` : ''}
          ${b.total > 0 ? `<text class="svg-val-text" x="${x + barW / 2}" y="${Math.max(12, topY - 4)}" text-anchor="middle">${faNumber(b.total)}</text>` : ''}
          <text class="svg-axis-text" x="${x + barW / 2}" y="${baseY + 16}" text-anchor="middle">${esc(b.label)}</text>
        </g>`;
    })
    .join('');

  return `
    <div class="svg-chart-scroll">
      <svg class="svg-call-chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="نمودار تماس‌های تلفنچی و مرکز تلفن">
        <line class="svg-axis-line" x1="${padX}" y1="${baseY}" x2="${width - padX}" y2="${baseY}"></line>
        ${barsSvg}
      </svg>
    </div>
    <div class="svg-legend small">
      <span><i class="legend-dot svg-bar-ans"></i> ورودی پاسخ‌داده</span>
      <span><i class="legend-dot svg-bar-miss"></i> بی‌پاسخ</span>
      <span><i class="legend-dot svg-bar-out"></i> خروجی</span>
    </div>
  `;
}

function renderTelefonchyCallRowHtml(c) {
  const kindLabel =
    c.kind === 'outbound'
      ? 'خروجی'
      : c.kind === 'missed'
        ? 'بی‌پاسخ'
        : 'پاسخ‌داده';
  const kindTone = c.kind === 'missed' ? 'bad' : c.kind === 'outbound' ? 'gold' : 'ok';
  const dirIcon = c.direction === 'outbound' ? '📤' : c.kind === 'missed' ? '📵' : '📲';
  const titleText = c.customerName || c.displayPhone || 'تماس ناشناس';

  return `
    <article class="order-card" data-tf-row="${esc(c.id)}">
      <div class="order-card-top">
        <div>
          <strong>${dirIcon} ${esc(titleText)}</strong>
          <div class="small muted">
            <span class="ltr">${esc(c.displayPhone || c.phone || '—')}</span>
            · اپراتور: <strong>${esc(c.operator)}</strong>
            ${c.date ? `· ${displayJalali(c.date)} ${esc(c.time || '')}` : ''}
          </div>
        </div>
        <div class="toolbar gap-xs">
          ${c.via === 'telefonchy' ? '<span class="pill pill-info">📞 ورودی تلفنچی</span>' : ''}
          <span class="pill pill-${esc(kindTone)}">${esc(kindLabel)}</span>
        </div>
      </div>
      <div class="small muted">
        ⏱️ مدت مکالمه: <strong>${formatTelefonchyDuration(c.durationSec)}</strong>
        ${c.extName ? ` · داخلی: <span class="ltr">${esc(c.extName)}</span>` : ''}
      </div>
      <div class="order-actions">
        <button type="button" class="btn btn-sm btn-gold" data-tf-detail="${esc(c.id)}">🎧 جزئیات و صدا</button>
        ${c.canonPhone ? `<button type="button" class="btn btn-sm" data-open-profile="${esc(c.canonPhone)}">پروفایل</button>` : ''}
      </div>
    </article>`;
}

export function renderTelefonchyTabHtml(pbxCalls = [], state = {}, profiles = [], tfUi = {}, { isAdmin = false } = {}) {
  const directionFilter = tfUi.direction || 'all';
  const operatorFilter = tfUi.operator || 'all';
  const search = tfUi.search || '';
  const limit = tfUi.limit || TELEFONCHY_PAGE_SIZE;

  const summary = computeTelefonchySummary(pbxCalls, {
    directionFilter,
    operatorFilter,
    search,
    profiles,
  });
  const pagedItems = summary.items.slice(0, limit);

  const html = `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>📞 گزارش تماس‌های تلفنچی و خط تلفن (${faNumber(summary.total)})</h3>
          <p class="small muted">آمار تماس‌های ورودی پاسخ‌داده، بی‌پاسخ، خروجی، عملکرد هر اپراتور و پخش صدای مکالمه</p>
        </div>
        ${isAdmin ? '<button type="button" class="btn btn-sm btn-primary" id="tf-open-settings">⚙️ تنظیمات تلفنچی</button>' : ''}
      </div>

      <div class="kpi-grid">
        <div class="kpi-card ok">
          <span class="kpi-label">✅ ورودی پاسخ‌داده</span>
          <strong class="kpi-value">${faNumber(summary.inboundAnswered)}</strong>
        </div>
        <div class="kpi-card bad">
          <span class="kpi-label">📵 بی‌پاسخ</span>
          <strong class="kpi-value">${faNumber(summary.missed)}</strong>
        </div>
        <div class="kpi-card info">
          <span class="kpi-label">📤 خروجی</span>
          <strong class="kpi-value">${faNumber(summary.outbound)}</strong>
        </div>
        <div class="kpi-card gold-bar">
          <span class="kpi-label">📊 درصد پاسخ‌گویی</span>
          <strong class="kpi-value">${faNumber(summary.answerRatePct)}٪</strong>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">⏱️ مجموع مدت</span>
          <strong class="kpi-value">${formatTelefonchyDuration(summary.totalDurationSec)}</strong>
        </div>
      </div>
    </section>

    <section class="panel">
      <h3>👥 آمار به تفکیک اپراتور</h3>
      ${
        summary.byOperator.length
          ? `<div class="table-wrap">
              <table class="data-table u-list-table">
                <thead>
                  <tr>
                    <th>اپراتور</th>
                    <th>پاسخ‌داده</th>
                    <th>بی‌پاسخ</th>
                    <th>خروجی</th>
                    <th>پاسخ‌گویی</th>
                    <th class="col-hide-sm">مجموع مدت</th>
                  </tr>
                </thead>
                <tbody>
                  ${summary.byOperator
                    .map(
                      (op) => `<tr class="clickable-row" data-tf-op-pick="${esc(op.operator)}">
                        <td>
                          <strong>${esc(op.operator)}</strong>
                          <div class="small muted show-sm-only">${formatTelefonchyDuration(op.totalDurationSec)}</div>
                        </td>
                        <td><span class="pill pill-ok">${faNumber(op.inboundAnswered)}</span></td>
                        <td><span class="pill ${op.missed ? 'pill-bad' : 'pill-muted'}">${faNumber(op.missed)}</span></td>
                        <td>${faNumber(op.outbound)}</td>
                        <td><strong>${faNumber(op.answerRatePct)}٪</strong></td>
                        <td class="col-hide-sm small">${formatTelefonchyDuration(op.totalDurationSec)}</td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<p class="small muted">هنوز آماری برای اپراتورها ثبت نشده است.</p>'
      }
    </section>

    <section class="panel">
      <h3>📈 نمودار تماس‌های اخیر</h3>
      ${buildTelefonchyChartSvg(summary.dailyBuckets)}
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📋 لیست تماس‌ها (${faNumber(summary.items.length)})</h3>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="tf-search"
          placeholder="جستجوی نام مشتری، شماره تماس یا اپراتور..."
          value="${esc(search)}"
        />
        <select class="select w-date" id="tf-op-filter" aria-label="فیلتر اپراتور">
          <option value="all" ${operatorFilter === 'all' ? 'selected' : ''}>همه اپراتورها</option>
          ${summary.byOperator
            .map(
              (op) => `<option value="${esc(op.operator)}" ${operatorFilter === op.operator ? 'selected' : ''}>${esc(op.operator)} (${faNumber(op.total)})</option>`
            )
            .join('')}
        </select>
      </div>

      <div class="chip-bar mob-scroll-chips">
        <button type="button" class="chip ${directionFilter === 'all' ? 'active' : ''}" data-tf-dir="all">همه (${faNumber(summary.total)})</button>
        <button type="button" class="chip ${directionFilter === 'answered' ? 'active' : ''}" data-tf-dir="answered">پاسخ‌داده (${faNumber(summary.inboundAnswered)})</button>
        <button type="button" class="chip ${directionFilter === 'missed' ? 'active' : ''}" data-tf-dir="missed">بی‌پاسخ (${faNumber(summary.missed)})</button>
        <button type="button" class="chip ${directionFilter === 'outbound' ? 'active' : ''}" data-tf-dir="outbound">خروجی (${faNumber(summary.outbound)})</button>
      </div>

      <div class="stack" id="tf-calls-list">
        ${
          pagedItems.length
            ? pagedItems.map(renderTelefonchyCallRowHtml).join('')
            : '<div class="empty-state"><strong>تماسی در این فیلتر ثبت نشده است.</strong></div>'
        }
      </div>

      ${
        summary.items.length > pagedItems.length
          ? `<div class="toolbar justify-center mt-2">
              <button type="button" class="btn btn-sm" id="tf-load-more">نمایش ${faNumber(Math.min(TELEFONCHY_PAGE_SIZE, summary.items.length - pagedItems.length))} تای بعدی (${faNumber(pagedItems.length)} از ${faNumber(summary.items.length)})</button>
            </div>`
          : ''
      }
    </section>
  `;

  return { html, totalFiltered: summary.items.length, shown: pagedItems.length, summary };
}

let tfSearchTimer = null;

export function bindTelefonchyTabEvents(root, { tfUi, onRerender }) {
  root.querySelector('#tf-open-settings')?.addEventListener('click', async () => {
    const { openTelefonchySettings } = await import('./telefonchyCallModal.js');
    openTelefonchySettings();
  });

  root.querySelector('#tf-calls-list')?.addEventListener('click', async (e) => {
    const detailBtn = e.target.closest('[data-tf-detail]');
    if (!detailBtn) return;
    e.stopPropagation();
    const callId = detailBtn.dataset.tfDetail;
    const { openTelefonchyCallModal } = await import('./telefonchyCallModal.js');
    openTelefonchyCallModal(callId);
  });

  root.querySelectorAll('[data-tf-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tfUi.direction = btn.dataset.tfDir || 'all';
      tfUi.limit = TELEFONCHY_PAGE_SIZE;
      onRerender();
    });
  });

  root.querySelector('#tf-op-filter')?.addEventListener('change', (e) => {
    tfUi.operator = e.target.value || 'all';
    tfUi.limit = TELEFONCHY_PAGE_SIZE;
    onRerender();
  });

  root.querySelectorAll('[data-tf-op-pick]').forEach((row) => {
    row.addEventListener('click', () => {
      const op = row.dataset.tfOpPick || 'all';
      tfUi.operator = tfUi.operator === op ? 'all' : op;
      tfUi.limit = TELEFONCHY_PAGE_SIZE;
      onRerender();
    });
  });

  root.querySelector('#tf-load-more')?.addEventListener('click', () => {
    tfUi.limit = (tfUi.limit || TELEFONCHY_PAGE_SIZE) + TELEFONCHY_PAGE_SIZE;
    onRerender();
  });

  root.querySelector('#tf-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(tfSearchTimer);
    tfSearchTimer = setTimeout(() => {
      tfUi.search = val;
      tfUi.limit = TELEFONCHY_PAGE_SIZE;
      onRerender();
      const next = root.querySelector('#tf-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, 220);
  });
}
