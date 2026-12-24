/**
 * مرکز یکپارچه «تحلیل و گزارش‌ها» (Lazy Analytics Hub — Stage 10.3)
 *
 * ۶ تب با سطح دسترسی دقیق بر اساس نقش:
 * - نمای کلی          (فقط مدیر)
 * - مشتری و تماس      (فقط مدیر — از CRM / crmAnalytics)
 * - عملکرد تیم        (مدیر: همه تیم | کارمند/اپراتور: فقط «عملکرد من» بدون آمار بقیه)
 * - فروش و سفارش      (مدیر + فقط‌مشاهده — بدون قیمت خرید و سود)
 * - ارسال             (مدیر + فقط‌مشاهده)
 * - مالی              (مدیر + حسابدار — مستقیم از accountingEngine بدون دوباره‌شماری)
 */

import { esc, sessionStore, hasPermission } from '../core/security.js';
import { faNumber, formatToman, displayJalali, normalizePersian, toJalaliISO } from '../core/jalali.js';
import { ordersMetaRepo, WORK_STATUSES, SHIP_STATUSES } from '../core/ordersEngine.js';
import { crmRepo, buildAllCustomerProfiles, addDaysToJalali } from '../core/crmEngine.js';
import { getCachedCallAnalyticsBundle, collectUnifiedCalls } from '../core/crmAnalytics.js';
import { accRepo, getAccountingContextHelpers, getCachedAccountingBundle } from '../core/accountingEngine.js';
import { buildDataVersionKey } from '../core/versionedCache.js';
import { renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import { createDebouncer, SEARCH_DEBOUNCE_MS } from '../ui/lazyList.js';
import { buildProductStats, fmtShortMoney } from './productsEngine.js';
import { loadCatalog, getCatalogVersion } from './productsCatalog.js';

export const ANALYTICS_TABS = Object.freeze([
  { id: 'overview', icon: '📊', label: 'نمای کلی' },
  { id: 'crm_calls', icon: '💬', label: 'مشتری و تماس' },
  { id: 'team', icon: '👤', label: 'عملکرد تیم' },
  { id: 'orders_sales', icon: '🛍️', label: 'فروش و سفارش' },
  { id: 'shipping', icon: '📦', label: 'ارسال' },
  { id: 'finance', icon: '🧮', label: 'مالی' },
  { id: 'staff_mgr', icon: '🧠', label: 'گزارش پرسنل' },
]);

let activeTab = '';
let rangeFrom = '';
let rangeTo = '';
let selectedTeamStaff = '';
const rangeDebouncer = createDebouncer(SEARCH_DEBOUNCE_MS);
const JALALI_DATE_RX = /^\d{4}\/\d{2}\/\d{2}$/;

export function resetAnalyticsHubUiState() {
  activeTab = '';
  rangeFrom = '';
  rangeTo = '';
  selectedTeamStaff = '';
}

export function getAllowedAnalyticsTabs(roleState) {
  const roleKey = String(roleState?.role || '').toLowerCase();
  const perms = Array.isArray(roleState?.permissions) ? roleState.permissions : [];
  const isAdmin = Boolean(
    roleState?.isAdmin ||
    roleKey === 'admin' ||
    perms.includes('*') ||
    perms.includes('admin.roles')
  );
  if (isAdmin) {
    return ANALYTICS_TABS.map((t) => ({ ...t }));
  }
  const isAccountant =
    roleKey === 'accountant' ||
    (!roleKey && perms.includes('accounting.view') && !perms.includes('crm.view'));
  if (isAccountant) {
    return ANALYTICS_TABS.filter((t) => t.id === 'finance').map((t) => ({ ...t }));
  }
  const isViewer =
    roleKey === 'viewer' ||
    (!roleKey && !perms.includes('orders.create') && !perms.includes('crm.view') && !perms.includes('w.pack'));
  if (isViewer) {
    return ANALYTICS_TABS.filter((t) => t.id === 'orders_sales' || t.id === 'shipping').map((t) => ({ ...t }));
  }
  // operator / staff / packer -> فقط عملکرد شخصی خودش (+ گزارش مدیریتی اگر مجوز صریح داده شده)
  const canStaffMgr = perms.includes('analytics.staff');
  return ANALYTICS_TABS.filter((t) => t.id === 'team' || (canStaffMgr && t.id === 'staff_mgr')).map((t) =>
    t.id === 'team' ? { ...t, label: 'عملکرد من' } : { ...t }
  );
}

export function normalizePersonName(raw) {
  return normalizePersian(String(raw || ''))
    .replace(/[\u200c\u200e\u200f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function sameActor(a, b) {
  const na = normalizePersonName(a);
  const nb = normalizePersonName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const stripTitle = (v) => v.replace(/^(آقای|خانم)\s+/, '').trim();
  const sa = stripTitle(na);
  const sb = stripTitle(nb);
  return Boolean(sa && sb && sa === sb);
}

export function filterTeamMetricsForActor({ sellerList = [], operatorStats = [], actorName = '', isAdmin = false } = {}) {
  if (isAdmin) {
    return {
      sellers: Array.isArray(sellerList) ? sellerList : [],
      operators: Array.isArray(operatorStats) ? operatorStats : [],
    };
  }
  const cleanActor = String(actorName || '').trim();
  if (!cleanActor) {
    return { sellers: [], operators: [] };
  }
  return {
    sellers: (sellerList || []).filter(([seller]) => sameActor(seller, cleanActor)),
    operators: (operatorStats || []).filter((op) => sameActor(op?.operator, cleanActor)),
  };
}

function formatDurationFa(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min <= 0) return `${faNumber(rem)} ثانیه`;
  return `${faNumber(min)} دق ${rem ? `${faNumber(rem)} ث` : ''}`.trim();
}

export function renderAnalyticsHubView(root, ctx, engineDeps) {
  const { computeAnalyticsSummary, computeAnalyticsPbxSummary, ANALYTICS_CACHE } = engineDeps;
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState?.() || { role: 'viewer', isAdmin: false, label: 'مشاهده‌گر', permissions: [] };
  const isAdmin = Boolean(role.isAdmin || String(role.role || '').toLowerCase() === 'admin');
  const isViewer = String(role.role || '').toLowerCase() === 'viewer';
  const actorName = String(state.settings?.operatorName || sessionStore.getUser()?.name || '').trim();

  const allowedTabs = getAllowedAnalyticsTabs(role);
  if (!allowedTabs.some((t) => t.id === activeTab)) {
    activeTab = allowedTabs[0]?.id || 'orders_sales';
  }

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

  const needsCallBundle = activeTab === 'overview' || activeTab === 'crm_calls' || activeTab === 'team';
  const callBundleRes = needsCallBundle
    ? getCachedCallAnalyticsBundle(
        state,
        crmData,
        crmRepo.version,
        rangeFrom || rangeTo ? { preset: 'custom', from: rangeFrom, to: rangeTo } : { preset: 'all', from: '', to: '' },
        'anhub'
      )
    : null;
  const callBundle = callBundleRes?.analyticsBundle || null;

  const needsAccBundle = activeTab === 'overview' || activeTab === 'finance';
  const accCtxHelpers = needsAccBundle ? getAccountingContextHelpers() : null;
  const accBundle = needsAccBundle
    ? getCachedAccountingBundle({
        orders: state.orders || [],
        rev: state.rev,
        accData: accRepo.getData(),
        omMap: accCtxHelpers?.omMap || {},
        cxMap: accCtxHelpers?.cxMap || crmData.cx || {},
        filters: {
          startDate: rangeFrom || '',
          endDate: rangeTo || '',
        },
        includeSummaryExtras: true,
      })
    : null;

  const profiles = activeTab === 'crm_calls' || activeTab === 'overview' ? buildAllCustomerProfiles(state) : [];

  const renderOverviewTab = () => {
    const accSum = accBundle?.summary || {};
    const marginPct = ((Number(accSum.marginBp) || 0) / 100).toFixed(1).replace('.', '٫');
    return `
      <section class="kpi-grid acc-kpi-2x2">
        <button type="button" class="kpi-card hero-kpi" data-go="all">
          <span class="kpi-label">فروش بازه</span>
          <strong class="kpi-value toman-amt">${formatToman(stats.grossSales)}</strong>
          <span class="kpi-sub">${faNumber(stats.validCount)} سفارش مؤثر</span>
        </button>
        <div class="kpi-card ok">
          <span class="kpi-label">سود خالص حسابداری</span>
          <strong class="kpi-value toman-amt">${formatToman(accSum.finalProfit || 0)}</strong>
          <span class="kpi-sub">حاشیه سود ${faNumber(marginPct)}٪</span>
        </div>
        <button type="button" class="kpi-card info" data-go="ship:shipped">
          <span class="kpi-label">نرخ ارسال</span>
          <strong class="kpi-value">${faNumber(stats.shipRate)}٪</strong>
          <span class="kpi-sub">${faNumber(stats.shippedCount)} مرسوله ارسال‌شده</span>
        </button>
        <div class="kpi-card gold-bar">
          <span class="kpi-label">تماس‌های بازه و تبدیل</span>
          <strong class="kpi-value">${faNumber(pbxSummary.total || callBundle?.totalFiltered || 0)}</strong>
          <span class="kpi-sub">${faNumber(stats.attributedCount)} فروش منتسب (${formatToman(stats.attributedRevenue)})</span>
        </div>
      </section>

      <section class="panel pad-sm">
        <div class="panel-header">
          <h3>🧭 جمع‌بندی اجرایی بخش‌ها</h3>
          <span class="small muted">${faNumber(profiles.length)} پروفایل مشتری</span>
        </div>
        <div class="tool-btn-grid-2">
          <button type="button" class="btn btn-sm justify-between" data-an-jump="finance">
            <span>🧮 سود و هزینه دقیق</span>
            <span class="pill pill-info">${formatToman(accSum.expensesTotal || 0)} هزینه</span>
          </button>
          <button type="button" class="btn btn-sm justify-between" data-an-jump="shipping">
            <span>📦 صف ارسال و معوق</span>
            <span class="pill pill-warn">${faNumber(stats.unshippedCount)} ارسال‌نشده</span>
          </button>
          <button type="button" class="btn btn-sm justify-between" data-an-jump="crm_calls">
            <span>💬 نرخ پاسخگویی تماس</span>
            <span class="pill pill-ok">${faNumber(pbxSummary.answerRatePct)}٪</span>
          </button>
          <button type="button" class="btn btn-sm justify-between" data-an-jump="team">
            <span>👤 عملکرد فروشنده‌ها</span>
            <span class="pill pill-muted">${faNumber(stats.sellerList.length)} همکار</span>
          </button>
        </div>
      </section>

      ${(() => {
        if (!hasPermission(role, 'orders.view')) return '';
        const pStats = buildProductStats(state.orders || [], {
          range: rangeFrom || rangeTo ? 'custom' : 'all',
          rangeFrom,
          rangeTo,
          catalog: loadCatalog(accRepo.getData()),
          omMap: accCtxHelpers?.omMap || {},
          accData: accRepo.getData(),
          rev: state.rev || 0,
          catalogVersion: getCatalogVersion(),
        });
        const top = pStats.topByQty.slice(0, 5);
        return `
          <section class="panel pad-sm mt-2">
            <div class="panel-header">
              <h3>🛍 محصولات برتر</h3>
              <button type="button" class="btn btn-sm btn-soft" data-ws-nav="products">صفحه محصولات ←</button>
            </div>
            ${top.length
              ? `<div class="stack gap-xs">${top.map((p) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <strong>${esc(p.name)}</strong>
                      <span class="small muted">${faNumber(p.qty)} عدد · ${esc(fmtShortMoney(p.revenue))}</span>
                    </div>
                  </div>`).join('')}</div>`
              : '<p class="small muted">فروش ثبت‌شده‌ای در این بازه نیست.</p>'}
          </section>`;
      })()}
    `;
  };

  const renderCrmCallsTab = () => {
    const mr = callBundle?.missedReport || {};
    const imp = callBundle?.impact || {};
    const tierCounts = profiles.reduce((acc, p) => {
      const k = p.tier || 'none';
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});
    const tierBars = [
      { label: 'طلایی (Gold)', value: tierCounts.Gold || 0, display: `${faNumber(tierCounts.Gold || 0)} نفر` },
      { label: 'پرو (Pro)', value: tierCounts.Pro || 0, display: `${faNumber(tierCounts.Pro || 0)} نفر` },
      { label: 'ویژه (VIP)', value: tierCounts.VIP || 0, display: `${faNumber(tierCounts.VIP || 0)} نفر` },
      { label: 'بدون سطح (۰–۲۴)', value: tierCounts.none || 0, display: `${faNumber(tierCounts.none || 0)} نفر` },
    ];
    return `
      <section class="kpi-grid acc-kpi-2x2">
        <div class="kpi-card">
          <span class="kpi-label">کل تماس‌های بازه</span>
          <strong class="kpi-value">${faNumber(pbxSummary.total || callBundle?.totalFiltered || 0)}</strong>
          <span class="kpi-sub">مدت مکالمه: ${esc(formatDurationFa(pbxSummary.totalDurationSec))}</span>
        </div>
        <div class="kpi-card ok">
          <span class="kpi-label">پاسخ‌داده / نرخ پاسخ</span>
          <strong class="kpi-value">${faNumber(pbxSummary.answerRatePct || mr.answerRatePct || 0)}٪</strong>
          <span class="kpi-sub">${faNumber(pbxSummary.inboundAnswered)} ورودی پاسخ‌داده‌شده</span>
        </div>
        <div class="kpi-card bad">
          <span class="kpi-label">تماس‌های بی‌پاسخ</span>
          <strong class="kpi-value">${faNumber(pbxSummary.missed)}</strong>
          <span class="kpi-sub">${faNumber(pbxSummary.outbound)} تماس خروجی</span>
        </div>
        <div class="kpi-card gold-bar">
          <span class="kpi-label">اثر تماس بر فروش</span>
          <strong class="kpi-value toman-amt">${formatToman(stats.attributedRevenue)}</strong>
          <span class="kpi-sub">${faNumber(stats.attributedCount)} سفارش · تبدیل ۳۰ روزه ${faNumber(imp.conversionRatePct || 0)}٪</span>
        </div>
      </section>

      <section class="panel pad-sm mt-2">
        <div class="panel-header">
          <h3>👥 ترکیب باشگاه مشتریان (${faNumber(profiles.length)} نفر)</h3>
          <button type="button" class="btn btn-sm btn-soft" data-ws-nav="crm">باز کردن مشتری و تماس ←</button>
        </div>
        ${renderBarList(tierBars)}
      </section>
    `;
  };

  const renderTeamTab = () => {
    const allCalls = collectUnifiedCalls(state, crmData);
    const crmReports = Array.isArray(state.calls) ? state.calls : [];
    const allOrders = Array.isArray(enriched) ? enriched : [];
    const allTasks = Array.isArray(state.teamChat?.tasks) ? state.teamChat.tasks : [];

    const teamSellerMap = new Map();
    for (const o of allOrders) {
      if (!o || o.archived || o.cancelled || o.om?.cancelled || o.ws === 'cancelled' || o.depositOnly || o.om?.depositOnly) continue;
      const d = String(o.date || '').slice(0, 10);
      if (rangeFrom && d < rangeFrom) continue;
      if (rangeTo && d > rangeTo) continue;
      const sellerKey = o.seller || 'نامشخص';
      teamSellerMap.set(sellerKey, (teamSellerMap.get(sellerKey) || 0) + Number(o.amountToman || o.amount || o.total || 0));
    }
    const teamSellerList = Array.from(teamSellerMap.entries()).sort((a, b) => b[1] - a[1]);

    const staffSet = new Map();
    const registerStaff = (name) => {
      const clean = String(name || '').trim();
      const key = normalizePersonName(clean);
      if (!key || staffSet.has(key)) return;
      staffSet.set(key, clean);
    };
    if (isAdmin) {
      for (const [sName] of teamSellerList) registerStaff(sName);
      for (const op of callBundle?.operatorStats || []) registerStaff(op?.operator);
      for (const c of allCalls) registerStaff(c?.operator);
      for (const t of allTasks) {
        registerStaff(t?.assignee);
        registerStaff(t?.completedBy);
      }
      for (const u of state.users || []) registerStaff(u?.name);
    }
    const staffOptions = [...staffSet.entries()].sort((a, b) => a[1].localeCompare(b[1], 'fa'));
    if (isAdmin && selectedTeamStaff && !staffSet.has(normalizePersonName(selectedTeamStaff))) {
      selectedTeamStaff = '';
    }
    const targetPerson = isAdmin ? selectedTeamStaff : actorName;

    const todayIso = toJalaliISO();
    const weekStartIso = addDaysToJalali(todayIso, -6);
    const monthStartIso = `${todayIso.slice(0, 7)}/01`;

    const matchesTarget = (name) => (!targetPerson && isAdmin) || sameActor(name, targetPerson);
    const countWindow = (fromIso, toIso) => {
      let inbound = 0;
      let outbound = 0;
      let answered = 0;
      let missed = 0;
      for (const c of allCalls) {
        const d = String(c?.date || '').slice(0, 10);
        if (!d || d < fromIso || d > toIso) continue;
        if (!matchesTarget(c?.operator)) continue;
        if (c.direction === 'outbound') outbound += 1;
        else inbound += 1;
        const isMissed = Boolean(c.missed || /بی.?پاسخ|عدم پاسخ|از دست/i.test(String(c.result || '')));
        if (isMissed) missed += 1;
        else answered += 1;
      }
      let crmLogged = 0;
      for (const r of crmReports) {
        const d = String(r?.date || '').slice(0, 10);
        if (!d || d < fromIso || d > toIso) continue;
        if (matchesTarget(r?.operator)) crmLogged += 1;
      }
      let ordersCount = 0;
      let ordersAmount = 0;
      for (const o of allOrders) {
        if (!o || o.archived || o.cancelled || o.om?.cancelled || o.ws === 'cancelled' || o.depositOnly || o.om?.depositOnly) continue;
        const d = String(o.date || '').slice(0, 10);
        if (!d || d < fromIso || d > toIso) continue;
        if (matchesTarget(o.seller) || matchesTarget(o.createdBy)) {
          ordersCount += 1;
          ordersAmount += Number(o.amountToman || o.amount || o.total || 0);
        }
      }
      let tasksDone = 0;
      for (const t of allTasks) {
        const isDone = Boolean(t?.done || t?.status === 'done');
        if (!isDone) continue;
        const doneDate = t?.doneAt ? toJalaliISO(new Date(Number(t.doneAt))) : String(t?.dueDate || '').slice(0, 10);
        if (!doneDate || doneDate < fromIso || doneDate > toIso) continue;
        if (matchesTarget(t?.completedBy || t?.assignee)) tasksDone += 1;
      }
      return { inbound, outbound, answered, missed, totalCalls: inbound + outbound, crmLogged, ordersCount, ordersAmount, tasksDone };
    };

    const winToday = countWindow(todayIso, todayIso);
    const winWeek = countWindow(weekStartIso, todayIso);
    const winMonth = countWindow(monthStartIso, todayIso);

    const renderWinCard = (title, w) => `
      <div class="kpi-card">
        <span class="kpi-label">${esc(title)}</span>
        <strong class="kpi-value">${faNumber(w.totalCalls)} تماس</strong>
        <span class="kpi-sub">ورودی ${faNumber(w.inbound)} · خروجی ${faNumber(w.outbound)}</span>
        <span class="kpi-sub">پاسخ ${faNumber(w.answered)} · بی‌پاسخ ${faNumber(w.missed)}</span>
        <span class="kpi-sub">گزارش CRM: ${faNumber(w.crmLogged)} · سفارش: ${faNumber(w.ordersCount)} · وظیفه: ${faNumber(w.tasksDone)}</span>
      </div>`;

    const filtered = filterTeamMetricsForActor({
      sellerList: teamSellerList,
      operatorStats: callBundle?.operatorStats || [],
      actorName: targetPerson,
      isAdmin: isAdmin && !targetPerson,
    });
    const maxSeller = filtered.sellers[0]?.[1] || 1;
    const totalPersonalSales = filtered.sellers.reduce((acc, [, amt]) => acc + (Number(amt) || 0), 0);
    const totalPersonalCalls = filtered.operators.reduce((acc, op) => acc + (Number(op.total) || 0), 0);

    return `
      ${
        isAdmin
          ? `<section class="panel pad-sm mb-2">
               <div class="toolbar justify-between gap-xs">
                 <label for="an-team-staff-sel" class="small fw-bold">انتخاب همکار:</label>
                 <select class="select" id="an-team-staff-sel" aria-label="انتخاب همکار برای مشاهده عملکرد">
                   <option value="" ${!selectedTeamStaff ? 'selected' : ''}>همه تیم</option>
                   ${staffOptions.map(([, label]) => `<option value="${esc(label)}" ${sameActor(selectedTeamStaff, label) ? 'selected' : ''}>${esc(label)}</option>`).join('')}
                 </select>
               </div>
             </section>`
          : `<section class="kpi-grid acc-kpi-2x2 mb-2">
               <div class="kpi-card hero-kpi">
                 <span class="kpi-label">فروش ثبت‌شده من (${esc(actorName || 'همکار')})</span>
                 <strong class="kpi-value toman-amt">${formatToman(totalPersonalSales)}</strong>
                 <span class="kpi-sub">فقط آمار شخصی شما نمایش داده می‌شود</span>
               </div>
               <div class="kpi-card info">
                 <span class="kpi-label">تماس‌های ثبت‌شده من</span>
                 <strong class="kpi-value">${faNumber(totalPersonalCalls)}</strong>
                 <span class="kpi-sub">ورودی، خروجی و پیگیری‌ها</span>
               </div>
             </section>`
      }

      <section class="panel pad-sm mb-2">
        <div class="panel-header">
          <h3>📅 خلاصه عملکرد ${esc(targetPerson ? targetPerson : 'کل تیم')}</h3>
        </div>
        <div class="kpi-grid">
          ${renderWinCard('امروز', winToday)}
          ${renderWinCard('این هفته (۷ روز)', winWeek)}
          ${renderWinCard('این ماه', winMonth)}
        </div>
      </section>

      <section class="panel pad-sm mt-2">
        <div class="panel-header">
          <h3>${isAdmin && !targetPerson ? '👤 عملکرد فروشندگان' : '👤 آمار فروش'}</h3>
          <span class="pill pill-muted">${faNumber(filtered.sellers.length)} مورد</span>
        </div>
        <div class="stack">
          ${
            filtered.sellers.length
              ? filtered.sellers
                  .map(([seller, amt]) => {
                    const pct = Math.max(4, Math.round((amt / maxSeller) * 100));
                    return `
                      <button type="button" class="order-card" data-go="seller:${esc(seller)}">
                        <div class="order-card-top">
                          <strong>${esc(seller)}</strong>
                          <span class="small toman-amt">${formatToman(amt)}</span>
                        </div>
                        <progress class="bar-progress" value="${pct}" max="100"></progress>
                      </button>`;
                  })
                  .join('')
              : `<p class="small muted">${isAdmin ? 'فروشی در این بازه ثبت نشده است.' : 'فروش ثبت‌شده‌ای به نام شما در این بازه یافت نشد.'}</p>`
          }
        </div>
      </section>

      <section class="panel pad-sm mt-2">
        <div class="panel-header">
          <h3>${isAdmin && !targetPerson ? '☎️ عملکرد تماس اپراتورها' : '☎️ عملکرد تماس'}</h3>
          <span class="pill pill-muted">${faNumber(filtered.operators.length)} اپراتور</span>
        </div>
        <div class="stack gap-xs">
          ${
            filtered.operators.length
              ? filtered.operators
                  .map(
                    (op) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <strong>${esc(op.operator)}</strong>
                      <span class="pill pill-ok">پاسخ‌گویی ${faNumber(op.answerRatePct)}٪</span>
                    </div>
                    <div class="small muted mt-1">
                      کل تماس: ${faNumber(op.total)} · پاسخ‌داده: ${faNumber(op.answered)} · بی‌پاسخ: ${faNumber(op.missed)} · خروجی: ${faNumber(op.outbound)} · مدت: ${esc(formatDurationFa(op.totalDurationSec))}
                    </div>
                  </div>`
                  )
                  .join('')
              : `<p class="small muted">${isAdmin ? 'تماسی در این بازه ثبت نشده است.' : 'تماسی به نام شما در این بازه ثبت نشده است.'}</p>`
          }
        </div>
      </section>
    `;
  };

  const renderOrdersSalesTab = () => `
    <section class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card hero-kpi" data-go="all">
        <span class="kpi-label">فروش بازه</span>
        <strong class="kpi-value toman-amt">${formatToman(stats.grossSales)}</strong>
        <span class="kpi-sub">${faNumber(stats.validCount)} سفارش مؤثر</span>
      </button>
      ${
        !isViewer
          ? `<div class="kpi-card">
               <span class="kpi-label">فروش با سابقه تماس</span>
               <strong class="kpi-value toman-amt">${formatToman(stats.attributedRevenue)}</strong>
               <span class="kpi-sub">${faNumber(stats.attributedCount)} سفارش مرتبط</span>
             </div>`
          : `<button type="button" class="kpi-card ok" data-go="ship:shipped">
               <span class="kpi-label">ارسال‌شده در بازه</span>
               <strong class="kpi-value">${faNumber(stats.shippedCount)}</strong>
               <span class="kpi-sub">${faNumber(stats.shipRate)}٪ نرخ ارسال</span>
             </button>`
      }
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>سهم وضعیت سفارش‌ها</h3>
      </div>
      <div class="an-status-grid">
        ${stats.wsSummary
          .map(
            (item) => `
          <button type="button" class="btn btn-sm justify-between" data-go="wf:${esc(item.key)}">
            <span>${esc(item.label)}</span>
            <span class="pill pill-${esc(item.tone)}">${faNumber(item.count)}</span>
          </button>`
          )
          .join('')}
      </div>
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>📆 سفارش‌های روزانه اخیر</h3>
      </div>
      <div class="stack gap-xs">
        ${
          stats.dailyRows.length
            ? stats.dailyRows
                .map(([day, count]) => {
                  const pct = Math.max(8, Math.round((count / stats.maxDaily) * 100));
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
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>🎨 رنگ‌ها و سایزهای پرطرفدار</h3>
      </div>
      <div class="two-col">
        <div>
          <h4 class="small muted mb-2">رنگ‌های پرطرفدار چرم</h4>
          ${renderBarList(stats.colorBars)}
        </div>
        <div>
          <h4 class="small muted mb-2">توزیع سایز سفارش‌ها</h4>
          ${renderBarList(stats.sizeBars)}
        </div>
      </div>
    </section>
  `;

  const renderShippingTab = () => `
    <section class="kpi-grid acc-kpi-2x2">
      <button type="button" class="kpi-card ok" data-go="ship:shipped">
        <span class="kpi-label">نرخ ارسال</span>
        <strong class="kpi-value">${faNumber(stats.shipRate)}٪</strong>
        <span class="kpi-sub">${faNumber(stats.shippedCount)} مرسوله ارسال‌شده</span>
      </button>
      <button type="button" class="kpi-card warn" data-go="ship:unshipped">
        <span class="kpi-label">ارسال‌نشده / مشکوک</span>
        <strong class="kpi-value">${faNumber(stats.unshippedCount)} / ${faNumber(stats.suspiciousCount)}</strong>
        <span class="kpi-sub">مشاهده صف ارسال</span>
      </button>
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>📦 تفکیک وضعیت ارسال مرسوله‌ها</h3>
      </div>
      <div class="chip-bar mob-scroll-chips">
        ${Object.entries(SHIP_STATUSES)
          .map(([k, meta]) => {
            const cnt = stats.shipCounts[k] || 0;
            return `<button type="button" class="chip" data-go="ship:${esc(k)}">${esc(meta.label)} (${faNumber(cnt)})</button>`;
          })
          .join('')}
      </div>
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>⏳ روزهای دارای سفارش ارسال‌نشده</h3>
        <span class="pill ${stats.unshippedDays.length ? 'pill-warn' : 'pill-ok'}">${faNumber(stats.unshippedDays.length)} روز باز</span>
      </div>
      <div class="stack gap-xs">
        ${
          stats.unshippedDays.length
            ? stats.unshippedDays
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
    </section>
  `;

  const renderFinanceTab = () => {
    const s = accBundle?.summary || {};
    const extras = accBundle?.summaryExtras || {};
    const paySplit = Array.isArray(extras.paySplit) ? extras.paySplit : [];
    const marginPct = ((Number(s.marginBp) || 0) / 100).toFixed(1).replace('.', '٫');
    return `
      <section class="kpi-grid acc-kpi-2x2">
        <div class="kpi-card hero-kpi">
          <span class="kpi-label">فروش خالص حسابداری</span>
          <strong class="kpi-value toman-amt">${formatToman(s.netSales || 0)}</strong>
          <span class="kpi-sub">${faNumber(s.orderCount || 0)} سفارش مؤثر · مرجوعی ${formatToman(s.totalReturns || 0)}</span>
        </div>
        <div class="kpi-card ok">
          <span class="kpi-label">سود خالص دوره</span>
          <strong class="kpi-value toman-amt">${formatToman(s.finalProfit || 0)}</strong>
          <span class="kpi-sub">حاشیه سود ${faNumber(marginPct)}٪</span>
        </div>
        <div class="kpi-card warn">
          <span class="kpi-label">بهای خرید + کارمزد + هزینه‌ها</span>
          <strong class="kpi-value toman-amt">${formatToman((s.totalBuy || 0) + (s.totalCommission || 0) + (s.expensesTotal || 0))}</strong>
          <span class="kpi-sub">خرید ${formatToman(s.totalBuy || 0)} · هزینه ${formatToman(s.expensesTotal || 0)}</span>
        </div>
        <div class="kpi-card info">
          <span class="kpi-label">بیعانه‌های باز / سربه‌سر</span>
          <strong class="kpi-value toman-amt">${formatToman(s.openDepositsTotal || 0)}</strong>
          <span class="kpi-sub">${faNumber(s.openDepositsCount || 0)} بیعانه · سربه‌سر ${formatToman(s.breakEvenSales || 0)}</span>
        </div>
      </section>

      <section class="panel pad-sm mt-2">
        <div class="panel-header">
          <h3>💳 سهم روش‌های پرداخت و سود</h3>
          <button type="button" class="btn btn-sm btn-soft" data-ws-nav="accounting">باز کردن حسابداری ←</button>
        </div>
        <div class="stack gap-xs">
          ${
            paySplit.length
              ? paySplit
                  .map(
                    (p) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <strong>${esc(p.label)} (${faNumber(p.ordersCount)} سفارش)</strong>
                      <span class="small toman-amt">${formatToman(p.sales)}</span>
                    </div>
                    <div class="small muted mt-1">سود سفارش‌ها: ${formatToman(p.profit)}</div>
                  </div>`
                  )
                  .join('')
              : '<p class="small muted">داده پرداختی در این بازه ثبت نشده است.</p>'
          }
        </div>
      </section>
    `;
  };

  let tabBodyHtml = '';
  if (activeTab === 'overview') tabBodyHtml = renderOverviewTab();
  else if (activeTab === 'crm_calls') tabBodyHtml = renderCrmCallsTab();
  else if (activeTab === 'team') tabBodyHtml = renderTeamTab();
  else if (activeTab === 'shipping') tabBodyHtml = renderShippingTab();
  else if (activeTab === 'finance') tabBodyHtml = renderFinanceTab();
  else if (activeTab === 'staff_mgr') tabBodyHtml = '<div id="an-staff-mgr-host"></div>';
  else tabBodyHtml = renderOrdersSalesTab();

  const isReversedRange = Boolean(
    rangeFrom &&
    rangeTo &&
    JALALI_DATE_RX.test(rangeFrom) &&
    JALALI_DATE_RX.test(rangeTo) &&
    rangeFrom > rangeTo
  );

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط">
      <button type="button" class="ws-link-pill active" data-ws-nav="analytics">📊 تحلیل و گزارش‌ها</button>
      ${hasPermission(role, 'accounting.view') ? '<button type="button" class="ws-link-pill" data-ws-nav="accounting">🧮 حسابداری</button>' : ''}
      ${hasPermission(role, 'orders.view') ? '<button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>' : ''}
      ${hasPermission(role, 'accounting.view') ? '<button type="button" class="ws-link-pill" data-ws-nav="products">🛍 محصولات</button>' : ''}
    </div>

    <section class="panel pad-sm">
      <div class="panel-header">
        <h3>📊 تحلیل و گزارش‌ها</h3>
        <button type="button" class="btn btn-sm mob-flt-toggle ${rangeFrom || rangeTo ? 'btn-primary' : ''}" id="an-flt-toggle" aria-expanded="false">🔍 بازه تاریخ</button>
        <div class="toolbar mob-flt-body" id="an-flt-body">
          <input class="input ltr w-date" id="an-from" placeholder="از 1405/01/01" value="${esc(rangeFrom)}" / data-jalali-date>
          <input class="input ltr w-date" id="an-to" placeholder="تا 1405/12/29" value="${esc(rangeTo)}" / data-jalali-date>
          ${rangeFrom || rangeTo ? '<button type="button" class="btn btn-sm" id="an-reset">پاک‌سازی</button>' : '<button type="button" class="btn btn-sm" id="an-reset" hidden>پاک‌سازی</button>'}
        </div>
      </div>
      ${isReversedRange ? '<p class="small pill pill-warn mt-1" id="an-range-warn" role="alert">بازه تاریخ معکوس است: تاریخ شروع نباید بعد از تاریخ پایان باشد.</p>' : ''}
    </section>

    <div class="an-tabs-wrap">
      <nav class="an-tabs" role="tablist" aria-label="تب‌های تحلیل">
        ${allowedTabs
          .map(
            (t) => `
          <button
            type="button"
            role="tab"
            aria-selected="${t.id === activeTab ? 'true' : 'false'}"
            class="an-tab ${t.id === activeTab ? 'active' : ''}"
            data-an-tab="${esc(t.id)}"
          >
            <span aria-hidden="true">${t.icon}</span>
            <span>${esc(t.label)}</span>
          </button>`
          )
          .join('')}
      </nav>
    </div>

    <div id="an-tab-panel">${tabBodyHtml}</div>
  `;

  if (activeTab === 'staff_mgr') {
    const host = root.querySelector('#an-staff-mgr-host');
    if (host) {
      import('./staffReportPanel.js')
        .then((m) => m.mountStaffReportPanel(host, ctx))
        .catch(() => {
          host.innerHTML = '<div class="panel pad-sm"><p class="small muted">خطا در بارگذاری گزارش پرسنل.</p></div>';
        });
    }
  }

  root.querySelector('#an-team-staff-sel')?.addEventListener('change', (e) => {
    selectedTeamStaff = String(e.target.value || '').trim();
    renderAnalyticsHubView(root, ctx, engineDeps);
  });

  root.querySelectorAll('[data-an-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.anTab;
      if (!next || next === activeTab) return;
      activeTab = next;
      renderAnalyticsHubView(root, ctx, engineDeps);
    });
  });

  root.querySelectorAll('[data-an-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.anJump;
      if (next && allowedTabs.some((t) => t.id === next)) {
        activeTab = next;
        renderAnalyticsHubView(root, ctx, engineDeps);
      }
    });
  });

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
      renderAnalyticsHubView(root, ctx, engineDeps);
    });
  };
  fromInp?.addEventListener('input', scheduleDateFilter);
  toInp?.addEventListener('input', scheduleDateFilter);
  fromInp?.addEventListener('change', (e) => {
    rangeDebouncer.cancel();
    rangeFrom = e.target.value.trim();
    renderAnalyticsHubView(root, ctx, engineDeps);
  });
  toInp?.addEventListener('change', (e) => {
    rangeDebouncer.cancel();
    rangeTo = e.target.value.trim();
    renderAnalyticsHubView(root, ctx, engineDeps);
  });
  root.querySelector('#an-reset')?.addEventListener('click', () => {
    rangeDebouncer.cancel();
    rangeFrom = '';
    rangeTo = '';
    renderAnalyticsHubView(root, ctx, engineDeps);
  });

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
