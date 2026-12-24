/**
 * ماژول «قیف فروش ساده» (Sales Funnel — Stage 3)
 *
 * بدون ذخیره‌سازی داده جدید؛ مراحل مستقیماً از buildAllCustomerProfiles محاسبه می‌شوند:
 * ۱. سرنخ (فقط تماس، بدون سفارش)
 * ۲. در حال پیگیری (وعده / یادآوری / تماس باز بدون سفارش تحویل‌شده)
 * ۳. سفارش در جریان (در انتظار / بسته‌بندی / ارسال‌شده)
 * ۴. خریدار (حداقل یک سفارش تحویل‌شده / ۱ خرید)
 * ۵. وفادار (۲ سفارش یا بیشتر)
 * نوار جانبی: «در خطر ریزش» (مشتری قدیمی یا در معرض ریزش)
 *
 * کاملاً سازگار با CSP (بدون استایل درون‌خطی؛ عرض نوارها با SVG خالص).
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import { formatDisplayPhone } from '../core/crmEngine.js';

export const FUNNEL_STAGES = Object.freeze([
  { id: 'lead', icon: '🎯', label: 'سرنخ', desc: 'فقط تماس یا مخاطب بدون سفارش', cls: 'is-lead' },
  { id: 'followup', icon: '🤝', label: 'در حال پیگیری', desc: 'دارای وعده یا یادآوری باز', cls: 'is-followup' },
  { id: 'in_progress', icon: '📦', label: 'سفارش در جریان', desc: 'در انتظار، بسته‌بندی یا ارسال‌شده', cls: 'is-progress' },
  { id: 'buyer', icon: '🛍️', label: 'خریدار', desc: 'یک خرید موفق / تحویل‌شده', cls: 'is-buyer' },
  { id: 'loyal', icon: '👑', label: 'وفادار', desc: '۲ سفارش یا بیشتر', cls: 'is-loyal' },
]);

export const CHURN_STAGE = Object.freeze({
  id: 'churn',
  icon: '⚠️',
  label: 'در خطر ریزش',
  desc: 'مشتری قدیمی که مدت زیادی خرید نکرده',
  cls: 'is-churn',
});

let selectedFunnelStage = '';

export function resetSalesFunnelUi() {
  selectedFunnelStage = '';
}

function getLatestActivityDate(profile) {
  const ordDate = String(profile?.lastOrderDate || '').trim();
  const callDate = String(profile?.callsStats?.lastCall?.date || '').trim();
  if (ordDate && callDate) return ordDate >= callDate ? ordDate : callDate;
  return ordDate || callDate || '';
}

function classifyProfileStage(p) {
  const orders = Array.isArray(p?.orders) ? p.orders : [];
  const activeOrders = orders.filter((o) => o && !o.om?.cancelled && o.status !== 'cancelled');
  const deliveredOrders = activeOrders.filter(
    (o) => o.status === 'delivered' || o.om?.ws === 'done' || o.om?.ws === 'delivered'
  );
  const inFlightOrders = activeOrders.filter(
    (o) =>
      o.status === 'pending' ||
      o.status === 'packing' ||
      o.status === 'shipped' ||
      Boolean(o.parcel?.barcode || o.barcode)
  );
  const hasOpenFollowup =
    (Array.isArray(p?.openPromises) && p.openPromises.length > 0) ||
    (Array.isArray(p?.openReminders) && p.openReminders.length > 0);

  if (activeOrders.length >= 2 || Number(p?.successfulCount || 0) >= 2) {
    return 'loyal';
  }
  if (deliveredOrders.length >= 1 || Number(p?.successfulCount || 0) === 1) {
    return 'buyer';
  }
  if (inFlightOrders.length >= 1 || activeOrders.length >= 1) {
    return 'in_progress';
  }
  if (p?.isBuyer) {
    return 'buyer';
  }
  if (hasOpenFollowup) {
    return 'followup';
  }
  return 'lead';
}

export function computeSalesFunnelData(profiles = []) {
  const buckets = {
    lead: [],
    followup: [],
    in_progress: [],
    buyer: [],
    loyal: [],
    churn: [],
  };
  const sales = {
    lead: 0,
    followup: 0,
    in_progress: 0,
    buyer: 0,
    loyal: 0,
    churn: 0,
  };

  for (let i = 0; i < (profiles || []).length; i += 1) {
    const p = profiles[i];
    if (!p) continue;
    const st = classifyProfileStage(p);
    const amt = Math.max(0, Number(p.netSales || p.grossSales || 0));
    buckets[st].push(p);
    sales[st] += amt;
    if (p.isChurnRisk || p.isLapsedBuyer) {
      buckets.churn.push(p);
      sales.churn += amt;
    }
  }

  const totalCustomers = (profiles || []).length;
  const convertedCount = buckets.buyer.length + buckets.loyal.length;
  const conversionRatePct = totalCustomers > 0 ? Math.round((convertedCount / totalCustomers) * 100) : 0;
  const maxCount = Math.max(
    1,
    ...FUNNEL_STAGES.map((s) => buckets[s.id].length)
  );

  return {
    buckets,
    sales,
    totalCustomers,
    convertedCount,
    conversionRatePct,
    maxCount,
  };
}

function renderFunnelBarSvg(pct, cls) {
  const safePct = Math.max(4, Math.min(100, Math.round(pct)));
  return `<svg class="sf-bar-svg" viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true">
    <rect class="sf-bar-track" x="0" y="0" width="100" height="14" rx="7"></rect>
    <rect class="sf-bar-fill ${esc(cls)}" x="0" y="0" width="${safePct}" height="14" rx="7"></rect>
  </svg>`;
}

export function renderSalesFunnelTab(profiles = [], { canCreateCall = true } = {}) {
  const data = computeSalesFunnelData(profiles);
  const allStagesMap = new Map(
    [...FUNNEL_STAGES, CHURN_STAGE].map((s) => [s.id, s])
  );
  const activeStageMeta = allStagesMap.get(selectedFunnelStage) || null;
  const activeList = activeStageMeta ? data.buckets[activeStageMeta.id] || [] : [];

  const html = `
    <section class="panel sf-panel">
      <div class="panel-header">
        <div>
          <h3>📉 قیف فروش</h3>
          <p class="small muted">وضعیت تبدیل مخاطبان از اولین تماس تا خریدار وفادار (روی هر مرحله بزنید).</p>
        </div>
        <div class="sf-conv-badge">
          <span class="small muted">نرخ تبدیل سرنخ به خریدار</span>
          <strong>${faNumber(data.conversionRatePct)}٪</strong>
          <span class="small muted">${faNumber(data.convertedCount)} از ${faNumber(data.totalCustomers)}</span>
        </div>
      </div>

      <div class="sf-layout">
        <div class="sf-main-list" role="list" aria-label="مراحل قیف فروش">
          ${FUNNEL_STAGES.map((st) => {
            const list = data.buckets[st.id];
            const pct = (list.length / data.maxCount) * 100;
            const isSel = selectedFunnelStage === st.id;
            return `
              <button type="button" class="sf-stage-row ${esc(st.cls)} ${isSel ? 'is-selected' : ''}" data-sf-stage="${esc(st.id)}" aria-expanded="${isSel ? 'true' : 'false'}">
                <div class="sf-stage-head">
                  <span class="sf-stage-title">${st.icon} <strong>${esc(st.label)}</strong></span>
                  <span class="sf-stage-metrics">
                    <span class="pill pill-muted">${faNumber(list.length)} نفر</span>
                    <span class="sf-stage-sales">${formatToman(data.sales[st.id])}</span>
                  </span>
                </div>
                ${renderFunnelBarSvg(list.length > 0 ? pct : 0, st.cls)}
                <span class="small muted">${esc(st.desc)}</span>
              </button>
            `;
          }).join('')}
        </div>

        <aside class="sf-side-box" aria-label="هشدار ریزش">
          ${(() => {
            const list = data.buckets.churn;
            const isSel = selectedFunnelStage === 'churn';
            const pct = data.totalCustomers > 0 ? (list.length / data.totalCustomers) * 100 : 0;
            return `
              <button type="button" class="sf-stage-row sf-churn-card ${esc(CHURN_STAGE.cls)} ${isSel ? 'is-selected' : ''}" data-sf-stage="churn" aria-expanded="${isSel ? 'true' : 'false'}">
                <div class="sf-stage-head">
                  <span class="sf-stage-title">${CHURN_STAGE.icon} <strong>${esc(CHURN_STAGE.label)}</strong></span>
                  <span class="pill pill-bad">${faNumber(list.length)} نفر</span>
                </div>
                ${renderFunnelBarSvg(list.length > 0 ? pct : 0, CHURN_STAGE.cls)}
                <div class="sf-stage-sales">${formatToman(data.sales.churn)}</div>
                <span class="small muted">${esc(CHURN_STAGE.desc)}</span>
              </button>
            `;
          })()}
        </aside>
      </div>
    </section>

    ${
      activeStageMeta
        ? `<section class="panel sf-drill-panel" data-sf-drill="${esc(activeStageMeta.id)}">
            <div class="panel-header">
              <div>
                <h3>${activeStageMeta.icon} مشتریان مرحله «${esc(activeStageMeta.label)}» (${faNumber(activeList.length)})</h3>
                <p class="small muted">مجموع فروش: ${formatToman(data.sales[activeStageMeta.id])}</p>
              </div>
              <button type="button" class="btn btn-sm" id="sf-close-drill">بستن ✕</button>
            </div>
            ${
              activeList.length
                ? `<div class="sf-cust-list">
                    ${activeList
                      .slice(0, 60)
                      .map((p) => {
                        const dispPhone = p.displayPhone || formatDisplayPhone(p.phone || '');
                        const telHref = dispPhone ? `tel:${dispPhone.replace(/[^+\d]/g, '')}` : '';
                        const lastAct = getLatestActivityDate(p);
                        return `
                          <article class="sf-cust-card">
                            <div class="sf-cust-info">
                              <strong>${esc(p.name || 'مشتری')}</strong>
                              <span class="small muted ltr mono">${esc(dispPhone || '—')}</span>
                              <span class="small muted">آخرین فعالیت: ${lastAct ? displayJalali(lastAct) : 'ثبت‌نشده'}</span>
                            </div>
                            <div class="sf-cust-actions">
                              ${telHref ? `<a class="btn btn-sm btn-primary" href="${esc(telHref)}">📞 تماس</a>` : ''}
                              ${
                                canCreateCall
                                  ? `<button type="button" class="btn btn-sm btn-gold" data-sf-log="${esc(p.phone)}" data-sf-name="${esc(p.name || '')}">📝 ثبت گزارش</button>`
                                  : ''
                              }
                              <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
                            </div>
                          </article>
                        `;
                      })
                      .join('')}
                    ${activeList.length > 60 ? `<p class="small muted text-center">نمایش ۶۰ نفر اول از ${faNumber(activeList.length)} نفر</p>` : ''}
                  </div>`
                : '<div class="empty-state"><strong>مشتری در این مرحله ثبت نشده است.</strong></div>'
            }
          </section>`
        : ''
    }
  `;

  return { html, data };
}

export function bindSalesFunnelEvents(root, { onRerender, onLogCall } = {}) {
  root.querySelectorAll('[data-sf-stage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const stageId = btn.dataset.sfStage || '';
      selectedFunnelStage = selectedFunnelStage === stageId ? '' : stageId;
      onRerender?.();
    });
  });

  root.querySelector('#sf-close-drill')?.addEventListener('click', () => {
    selectedFunnelStage = '';
    onRerender?.();
  });

  root.querySelectorAll('[data-sf-log]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onLogCall?.({
        phone: formatDisplayPhone(btn.dataset.sfLog || ''),
        name: btn.dataset.sfName || '',
      });
    });
  });
}
