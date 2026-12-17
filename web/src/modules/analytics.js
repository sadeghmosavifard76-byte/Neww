/**
 * ماژول «نمای کلی و تحلیل» (فشرده و موبایل‌محور، با کارت‌های جمع‌شونده و لینک‌های فیلتر سفارش)
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, normalizePhone, displayJalali } from '../core/jalali.js';
import { ordersMetaRepo, WORK_STATUSES, SHIP_STATUSES } from '../core/ordersEngine.js';
import { crmRepo } from '../core/crmEngine.js';
import { renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import { VersionedComputeCache, buildDataVersionKey } from '../core/versionedCache.js';
import { createDebouncer, SEARCH_DEBOUNCE_MS } from '../ui/lazyList.js';

let rangeFrom = '';
let rangeTo = '';

const ANALYTICS_CACHE = new VersionedComputeCache(16);
const rangeDebouncer = createDebouncer(SEARCH_DEBOUNCE_MS);
const JALALI_DATE_RX = /^\d{4}\/\d{2}\/\d{2}$/;

export function clearAnalyticsCache() {
  ANALYTICS_CACHE.clear();
}

export function getAnalyticsCacheStats() {
  return ANALYTICS_CACHE.stats();
}

/**
 * خلاصه تماس‌های تلفنچی / PBX در بازه تاریخ برای بخش آمار عمومی
 */
export function computeAnalyticsPbxSummary(pbxCalls = [], from = '', to = '') {
  let total = 0;
  let inboundAnswered = 0;
  let missed = 0;
  let outbound = 0;
  let totalDurationSec = 0;
  for (let i = 0; i < (pbxCalls || []).length; i += 1) {
    const c = pbxCalls[i];
    if (!c) continue;
    const cd = c.date || '';
    if (from && cd < from) continue;
    if (to && cd > to) continue;
    total += 1;
    totalDurationSec += Math.max(0, Math.round(Number(c.durationSec) || 0));
    if (c.direction === 'outbound') outbound += 1;
    else if (c.missed) missed += 1;
    else inboundAnswered += 1;
  }
  const inTotal = inboundAnswered + missed;
  return {
    total,
    inboundAnswered,
    missed,
    outbound,
    totalDurationSec,
    answerRatePct: inTotal > 0 ? Math.round((inboundAnswered / inTotal) * 100) : 0,
  };
}

/**
 * محاسبه تک‌عبوری کل شاخص‌ها و نمودارهای صفحه گزارش‌ها روی سفارش‌های غنی‌شده
 */
export function computeAnalyticsSummary(enrichedOrders, calls = [], from = '', to = '', pbxCalls = []) {
  const calledPhones = new Set();
  for (let i = 0; i < (calls || []).length; i += 1) {
    const p = normalizePhone(calls[i]?.phone);
    if (p) calledPhones.add(p);
  }
  for (let i = 0; i < (pbxCalls || []).length; i += 1) {
    const c = pbxCalls[i];
    if (!c) continue;
    const cd = c.date || '';
    if (from && cd < from) continue;
    if (to && cd > to) continue;
    const p = normalizePhone(c.phone);
    if (p) calledPhones.add(p);
  }

  let validCount = 0;
  let shippedCount = 0;
  let unshippedCount = 0;
  let suspiciousCount = 0;
  let grossSales = 0;
  let attributedCount = 0;
  let attributedRevenue = 0;

  const wsCounts = {};
  for (const key of Object.keys(WORK_STATUSES)) wsCounts[key] = 0;
  const shipCounts = {};
  for (const key of Object.keys(SHIP_STATUSES)) shipCounts[key] = 0;

  const sellerMap = new Map();
  const unshippedByDate = new Map();
  const dailyMap = new Map();
  const colorMap = new Map();
  const sizeMap = new Map();

  for (let i = 0; i < enrichedOrders.length; i += 1) {
    const o = enrichedOrders[i];
    if (o.archived) continue;
    const d = o.date || '';
    if (from && d < from) continue;
    if (to && d > to) continue;

    if (wsCounts[o.ws] !== undefined) wsCounts[o.ws] += 1;
    if (shipCounts[o.shipStatus] !== undefined) shipCounts[o.shipStatus] += 1;
    if (o.shipStatus === 'shipped' || o.ws === 'sent') shippedCount += 1;

    if (o.ws !== 'cancelled') {
      validCount += 1;
      const amt = o.amountToman || 0;
      grossSales += amt;

      if (o.shipStatus === 'unshipped') {
        unshippedCount += 1;
        const dk = d || 'نامشخص';
        unshippedByDate.set(dk, (unshippedByDate.get(dk) || 0) + 1);
      } else if (o.shipStatus === 'suspicious') {
        suspiciousCount += 1;
      }

      const normPhone = o.displayPhone || normalizePhone(o.phone);
      if (calledPhones.size > 0 && calledPhones.has(normPhone)) {
        attributedCount += 1;
        attributedRevenue += amt;
      }

      const sellerKey = o.seller || 'نامشخص';
      sellerMap.set(sellerKey, (sellerMap.get(sellerKey) || 0) + amt);

      const dayKey = d || 'نامشخص';
      dailyMap.set(dayKey, (dailyMap.get(dayKey) || 0) + 1);

      const colorKey = o.color || 'نامشخص';
      colorMap.set(colorKey, (colorMap.get(colorKey) || 0) + 1);

      const sizeKey = o.size || 'نامشخص';
      sizeMap.set(sizeKey, (sizeMap.get(sizeKey) || 0) + 1);
    }
  }

  const shipRate = validCount ? Math.round((shippedCount / validCount) * 100) : 0;

  const wsSummary = Object.entries(WORK_STATUSES).map(([key, meta]) => ({
    key,
    label: meta.label,
    tone: meta.tone,
    count: wsCounts[key] || 0,
  }));

  const sellerList = Array.from(sellerMap.entries()).sort((a, b) => b[1] - a[1]);
  const maxSeller = sellerList[0]?.[1] || 1;
  const unshippedDays = Array.from(unshippedByDate.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const dailyRows = Array.from(dailyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 10);
  const maxDaily = Math.max(1, ...dailyRows.map(([, c]) => c));

  const colorBars = Array.from(colorMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));

  const sizeBars = Array.from(sizeMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label: `سایز ${label}`, value, display: `${faNumber(value)} عدد` }));

  return {
    validCount,
    shippedCount,
    unshippedCount,
    suspiciousCount,
    shipRate,
    grossSales,
    attributedCount,
    attributedRevenue,
    wsSummary,
    shipCounts,
    sellerList,
    maxSeller,
    unshippedDays,
    dailyRows,
    maxDaily,
    colorBars,
    sizeBars,
  };
}

export function renderAnalyticsView(root, ctx) {
  const state = ctx.store.getState();
  const crmData = crmRepo.getData();
  const pbxCalls = Array.isArray(crmData?.pbxCalls) ? crmData.pbxCalls : [];
  const { enriched } = ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev);
  const versionKey = buildDataVersionKey([
    state.rev,
    ordersMetaRepo.version,
    crmRepo.version,
    state.orders.length,
    state.calls.length,
    pbxCalls.length,
  ]);
  const rangeKey = `${rangeFrom}|${rangeTo}`;
  const stats = ANALYTICS_CACHE.getOrCompute(versionKey, rangeKey, () =>
    computeAnalyticsSummary(enriched, state.calls, rangeFrom, rangeTo, pbxCalls)
  );
  const pbxSummary = computeAnalyticsPbxSummary(pbxCalls, rangeFrom, rangeTo);

  const {
    validCount,
    shippedCount,
    unshippedCount,
    suspiciousCount,
    shipRate,
    grossSales,
    attributedCount,
    attributedRevenue,
    wsSummary,
    shipCounts,
    sellerList,
    maxSeller,
    unshippedDays,
    dailyRows,
    maxDaily,
    colorBars,
    sizeBars,
  } = stats;

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط با گزارش‌ها و حسابداری">
      <button type="button" class="ws-link-pill active" data-ws-nav="analytics">📊 گزارش‌ها و آمار</button>
      <button type="button" class="ws-link-pill" data-ws-nav="accounting">🧮 حسابداری</button>
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
    </div>

    <section class="panel pad-sm">
      <div class="panel-header">
        <h3>📊 گزارش‌ها و آمار</h3>
        <button type="button" class="btn btn-sm mob-flt-toggle ${rangeFrom || rangeTo ? 'btn-primary' : ''}" id="an-flt-toggle" aria-expanded="false">🔍 بازه تاریخ</button>
        <div class="toolbar mob-flt-body" id="an-flt-body">
          <input class="input ltr w-date" id="an-from" placeholder="از 1405/01/01" value="${esc(rangeFrom)}" />
          <input class="input ltr w-date" id="an-to" placeholder="تا 1405/12/29" value="${esc(rangeTo)}" />
          ${rangeFrom || rangeTo ? '<button type="button" class="btn btn-sm" id="an-reset">پاک‌سازی</button>' : '<button type="button" class="btn btn-sm" id="an-reset" hidden>پاک‌سازی</button>'}
        </div>
      </div>
    </section>

    <section class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card hero-kpi" data-go="all">
        <span class="kpi-label">فروش بازه</span>
        <strong class="kpi-value toman-amt">${formatToman(grossSales)}</strong>
        <span class="kpi-sub">${faNumber(validCount)} سفارش مؤثر</span>
      </button>
      <button type="button" class="kpi-card ok" data-go="ship:shipped">
        <span class="kpi-label">نرخ ارسال</span>
        <strong class="kpi-value">${faNumber(shipRate)}٪</strong>
        <span class="kpi-sub">${faNumber(shippedCount)} مرسوله ارسال‌شده</span>
      </button>
      <button type="button" class="kpi-card warn" data-go="ship:unshipped">
        <span class="kpi-label">ارسال‌نشده / مشکوک</span>
        <strong class="kpi-value">${faNumber(unshippedCount)} / ${faNumber(suspiciousCount)}</strong>
        <span class="kpi-sub">مشاهده صف ارسال</span>
      </button>
      <div class="kpi-card">
        <span class="kpi-label">فروش با سابقه تماس</span>
        <strong class="kpi-value toman-amt">${formatToman(attributedRevenue)}</strong>
        <span class="kpi-sub">${faNumber(attributedCount)} سفارش مرتبط</span>
      </div>
    </section>

    ${
      pbxSummary.total > 0
        ? `<section class="panel pad-sm">
            <div class="panel-header">
              <h3>📞 خلاصه تماس‌های تلفنچی و خط در بازه (${faNumber(pbxSummary.total)})</h3>
            </div>
            <div class="kpi-grid">
              <div class="kpi-card ok">
                <span class="kpi-label">ورودی پاسخ‌داده</span>
                <strong class="kpi-value">${faNumber(pbxSummary.inboundAnswered)}</strong>
              </div>
              <div class="kpi-card bad">
                <span class="kpi-label">بی‌پاسخ</span>
                <strong class="kpi-value">${faNumber(pbxSummary.missed)}</strong>
              </div>
              <div class="kpi-card info">
                <span class="kpi-label">خروجی</span>
                <strong class="kpi-value">${faNumber(pbxSummary.outbound)}</strong>
              </div>
              <div class="kpi-card gold-bar">
                <span class="kpi-label">درصد پاسخ‌گویی</span>
                <strong class="kpi-value">${faNumber(pbxSummary.answerRatePct)}٪</strong>
              </div>
            </div>
          </section>`
        : ''
    }

    <section class="panel pad-sm">
      <div class="panel-header">
        <h3>سهم وضعیت سفارش‌ها</h3>
      </div>
      <div class="an-status-grid">
        ${wsSummary
          .map(
            (item) => `
          <button type="button" class="btn btn-sm justify-between" data-go="wf:${esc(item.key)}">
            <span>${esc(item.label)}</span>
            <span class="pill pill-${esc(item.tone)}">${faNumber(item.count)}</span>
          </button>`
          )
          .join('')}
      </div>
      <div class="chip-bar mob-scroll-chips">
        ${Object.entries(SHIP_STATUSES)
          .map(([k, meta]) => {
            const cnt = shipCounts[k] || 0;
            return `<button type="button" class="chip" data-go="ship:${esc(k)}">${esc(meta.label)} (${faNumber(cnt)})</button>`;
          })
          .join('')}
      </div>
    </section>

    <div class="tools-stack analytics-acc-stack">
      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">👤</span>
            <span>عملکرد فروشندگان</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(sellerList.length)} فروشنده</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="stack">
            ${
              sellerList.length
                ? sellerList
                    .map(([seller, amt]) => {
                      const pct = Math.max(4, Math.round((amt / maxSeller) * 100));
                      return `
                    <button type="button" class="order-card" data-go="seller:${esc(seller)}">
                      <div class="order-card-top">
                        <strong>${esc(seller)}</strong>
                        <span class="small">${formatToman(amt)}</span>
                      </div>
                      <progress class="bar-progress" value="${pct}" max="100"></progress>
                    </button>`;
                    })
                    .join('')
                : '<p class="small muted">فروشی در این بازه ثبت نشده است.</p>'
            }
          </div>
        </div>
      </details>

      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📆</span>
            <span>روند روزانه و روزهای ارسال‌نشده</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${unshippedDays.length ? 'warn' : 'ok'}">${faNumber(unshippedDays.length)} روز باز</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="two-col">
            <div class="stack">
              <strong class="small muted">سفارش‌های روزانه اخیر</strong>
              ${
                dailyRows.length
                  ? dailyRows
                      .map(([day, count]) => {
                        const pct = Math.max(8, Math.round((count / maxDaily) * 100));
                        return `
                      <button type="button" class="order-card" data-go="day:${esc(day)}">
                        <div class="order-card-top">
                          <span>${displayJalali(day)}</span>
                          <span class="pill pill-info">${faNumber(count)} سفارش</span>
                        </div>
                        <progress class="bar-progress" value="${pct}" max="100"></progress>
                      </button>`;
                      })
                      .join('')
                  : '<p class="small muted">سفارشی در این بازه نیست.</p>'
              }
            </div>
            <div class="stack">
              <strong class="small muted">روزهای دارای ارسال‌نشده</strong>
              ${
                unshippedDays.length
                  ? unshippedDays
                      .map(
                        ([day, count]) => `
                    <button type="button" class="btn btn-sm justify-between" data-go="unshipped_day:${esc(day)}">
                      <span>${displayJalali(day)}</span>
                      <span class="pill pill-warn">${faNumber(count)} ارسال‌نشده</span>
                    </button>`
                      )
                      .join('')
                  : '<p class="small muted">🎉 هیچ روز ارسال‌نشده‌ای باقی نمانده است.</p>'
              }
            </div>
          </div>
        </div>
      </details>

      <details class="tool-acc">
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🎨</span>
            <span>رنگ‌ها و سایزهای پرطرفدار</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">آمار بیشتر</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="two-col">
            <div>
              <h4 class="small muted mb-2">رنگ‌های پرطرفدار چرم</h4>
              ${renderBarList(colorBars)}
            </div>
            <div>
              <h4 class="small muted mb-2">توزیع سایز سفارش‌ها</h4>
              ${renderBarList(sizeBars)}
            </div>
          </div>
        </div>
      </details>
    </div>
  `;

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'analytics') ctx.navigate(target);
    });
  });

  const anFltToggle = root.querySelector('#an-flt-toggle');
  const anFltBody = root.querySelector('#an-flt-body');
  anFltToggle?.addEventListener('click', () => {
    const isOpen = anFltBody?.classList.toggle('is-open');
    anFltToggle.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('an-flt');
  });

  const fromInp = root.querySelector('#an-from');
  const toInp = root.querySelector('#an-to');
  const scheduleDateFilter = () => {
    rangeDebouncer.run(() => {
      const f = (fromInp?.value || '').trim();
      const t = (toInp?.value || '').trim();
      if ((f && !JALALI_DATE_RX.test(f)) || (t && !JALALI_DATE_RX.test(t))) return;
      if (f === rangeFrom && t === rangeTo) return;
      rangeFrom = f;
      rangeTo = t;
      renderAnalyticsView(root, ctx);
    });
  };
  fromInp?.addEventListener('input', scheduleDateFilter);
  toInp?.addEventListener('input', scheduleDateFilter);
  fromInp?.addEventListener('change', (e) => {
    rangeDebouncer.cancel();
    rangeFrom = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  toInp?.addEventListener('change', (e) => {
    rangeDebouncer.cancel();
    rangeTo = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  root.querySelector('#an-reset')?.addEventListener('click', () => {
    rangeDebouncer.cancel();
    rangeFrom = '';
    rangeTo = '';
    renderAnalyticsView(root, ctx);
  });

  // کلیک روی data-go -> رفتن مستقیم به سفارش‌ها با فیلتر آماده
  root.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = el.dataset.go || '';
      const base = { dateFrom: rangeFrom, dateTo: rangeTo };
      if (target === 'all') {
        ctx.actions.openOrdersFiltered?.(base);
      } else if (target.startsWith('wf:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, wf: target.slice(3) });
      } else if (target.startsWith('ship:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, shipStatus: target.slice(5) });
      } else if (target.startsWith('seller:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, seller: target.slice(7) });
      } else if (target.startsWith('day:')) {
        const d = target.slice(4);
        ctx.actions.openOrdersFiltered?.({ dateFrom: d, dateTo: d });
      } else if (target.startsWith('unshipped_day:')) {
        const d = target.slice(14);
        ctx.actions.openOrdersFiltered?.({ dateFrom: d, dateTo: d, shipStatus: 'unshipped' });
      }
    });
  });
}
