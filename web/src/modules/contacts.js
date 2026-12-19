/**
 * مرکز واحد «مشتری و تماس» (ادغام کامل CRM + مشتری‌ها + باشگاه + تلفنچی + وعده‌های مشتری)
 *
 * بارگذاری تنبل (Lazy) برای حفظ سقف ۱۸۵KB استارتاپ app.js.
 * از توابع موتور crmEngine.js، operatorCard.js، crm.js و customers.js استفاده می‌کند.
 */

import { esc, hasPermission } from '../core/security.js';
import { faNumber, formatCodeFa, normalizePersian } from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  buildUnifiedContactQueue,
  collectTasteAnalytics,
  toCanonicalPhone,
  formatDisplayPhone,
} from '../core/crmEngine.js';
import { getCachedCallAnalyticsBundle } from '../core/crmAnalytics.js';
import { openDialog, showToast, pushOverlayHistory } from '../ui/feedback.js';
import { contactActionsHtml } from '../ui/contactActions.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderDetailsSummaryHtml,
  renderBulkDetailsBarHtml,
  bindBulkDetailsBarEvents,
  renderReasonBlockHtml,
  bindReasonToggleEvents,
} from '../ui/listCards.js';
import { renderLoadMoreFooter, bindProgressiveList } from '../ui/lazyList.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';
import { renderTelefonchyTabHtml } from './crmTelefonchyTab.js';
import { renderSalesFunnelTab, bindSalesFunnelEvents } from './salesFunnel.js';
import {
  QUICK_OUTCOMES,
  renderOperatorCardHtml,
  bindOperatorCardEvents,
} from '../ui/operatorCard.js';
import {
  CRM_PAGE_SIZE,
  crmUi,
  QUEUE_GROUPS,
  renderCrmHeaderKebabHtml,
  renderRecentCallCardHtml,
  renderTastesTab,
  renderCrmCardsTab,
  renderBirthdayAndCallStatsTab,
  renderSalesImpactTab,
  renderImportTab,
  bindCrmSubTabEvents,
  openCallFormModal,
} from './crm.js';
import {
  isPrivateAccessAllowed,
  customersUi,
  renderListTab,
  renderBirthdaysTab,
  renderClubTab,
  renderSalesTab,
  renderReportTab,
  renderNotesTab,
  renderCallStatsTab,
  bindCustomerSubTabEvents,
} from './customers.js';

const CONTACTS_QUEUE_PAGE_SIZE = CRM_PAGE_SIZE; // 40

const VIA_FILTER_PILLS = Object.freeze([
  { key: 'all', label: 'همه منابع' },
  { key: 'telefonchy', label: '📞 ورودی از تلفنچی' },
  { key: 'orders', label: '🛍️ سفارش' },
  { key: 'support_chat', label: '💬 چت پشتیبانی' },
]);

const URGENT_QUEUE_BUCKETS = new Set([
  'promise_overdue',
  'unanswered_msg',
  'pbx_missed',
  'unshipped',
  'churn',
]);
const TODAY_QUEUE_BUCKETS = new Set(['promise_today', 'reminder', 'birthday']);

let queueFastFilter = 'all'; // 'all' | 'urgent' | 'today'
let queueSearchQuery = '';
let queueDetailsOpen = false;

function renderCallOnlyQueueCardHtml(row, { canCreateCall = true, openDetails = false } = {}) {
  const primary = row.primaryReason;
  const phone = String(row.phone || '');
  const displayPhone = formatDisplayPhone(phone);
  const telHref = displayPhone ? `tel:${displayPhone.replace(/[^+\d]/g, '')}` : '';
  const name = String(row.name || 'مخاطب');
  const toneClass =
    primary?.tone === 'bad'
      ? 'is-bad'
      : primary?.tone === 'warn'
        ? 'is-warn'
        : primary?.tone === 'gold'
          ? 'is-gold'
          : 'is-info';

  return `
    <article class="op-card op-card-callonly ${toneClass}" data-op-phone="${esc(phone)}">
      <div class="op-card-ident min-w-0">
        <div class="op-line-1">
          <strong class="op-card-name">${esc(name)}</strong>
          ${primary ? `<span class="pill pill-${esc(primary.tone)}">${esc(primary.label)}</span>` : ''}
        </div>
        <div class="small muted ltr mono"><bdi dir="ltr" class="bidi-phone">${esc(displayPhone || '—')}</bdi></div>
        ${primary?.text ? renderReasonBlockHtml(primary.text) : ''}
      </div>
      <div class="op-callonly-acts">
        ${telHref ? `<a class="btn btn-primary op-act-btn" href="${esc(telHref)}">📞 تماس</a>` : ''}
        ${
          canCreateCall
            ? `<button type="button" class="btn btn-gold op-act-btn" data-q-log="${esc(phone)}" data-q-name="${esc(name)}" data-q-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش و ارسال')}">📝 ثبت گزارش</button>`
            : ''
        }
      </div>
    </article>
  `;
}

function renderQueueTableRowHtml(row, { canCreateCall = true, canMessage = true, canCus = true } = {}) {
  const p = row.profile;
  const primary = row.primaryReason;
  const isTf = row.isTelefonchy || row.vias?.includes('telefonchy');
  const displayPhone = formatDisplayPhone(row.phone);
  const telHref = displayPhone ? `tel:${displayPhone.replace(/[^+\d]/g, '')}` : '';
  return `<tr data-op-row="${esc(row.phone)}">
    <td>
      <strong>${esc(row.name)}</strong>
      <div class="small muted ltr"><bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi></div>
    </td>
    <td>
      <div class="toolbar gap-xs">
        ${isTf ? '<span class="via-badge via-telefonchy">📞 ورودی از تلفنچی</span>' : ''}
        ${primary ? `<span class="pill pill-${esc(primary.tone)}">${esc(primary.label)}</span>` : ''}
      </div>
      ${primary?.text ? `<div class="mt-1">${renderReasonBlockHtml(primary.text)}</div>` : ''}
    </td>
    ${
      canCus
        ? `<td class="col-hide-sm small">
            ${p?.orders?.[0] ? `<bdi dir="ltr" class="bidi-code">#${esc(formatCodeFa(p.orders[0].stableCode))}</bdi> ${esc(p.orders[0].product)}` : '—'}
          </td>`
        : ''
    }
    <td>
      <div class="toolbar gap-xs">
        ${
          canCus
            ? `${contactActionsHtml({ phone: displayPhone, name: row.name, canMessage, compact: true })}
               ${
                 canCreateCall
                   ? `<button type="button" class="btn btn-xs op-outcome-btn is-ok" data-op-outcome="answered" data-op-phone="${esc(row.phone)}" data-op-name="${esc(row.name)}" data-op-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش')}">✓</button>
                      <button type="button" class="btn btn-xs op-outcome-btn is-bad" data-op-outcome="no_answer" data-op-phone="${esc(row.phone)}" data-op-name="${esc(row.name)}" data-op-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش')}">📵</button>`
                   : ''
               }
               <button type="button" class="btn btn-sm btn-primary" data-open-profile="${esc(row.phone)}">پروفایل</button>`
            : `${telHref ? `<a class="btn btn-sm btn-primary" href="${esc(telHref)}">📞 تماس</a>` : ''}
               ${
                 canCreateCall
                   ? `<button type="button" class="btn btn-sm btn-gold" data-q-log="${esc(row.phone)}" data-q-name="${esc(row.name)}" data-q-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش')}">📝 ثبت گزارش</button>`
                   : ''
               }`
        }
      </div>
    </td>
  </tr>`;
}

function renderUnifiedQueueTab(state, role, unified, profiles, { canCus = true } = {}) {
  const canCreateCall = Boolean(role?.isAdmin) || hasPermission(role, 'crm.create');
  const canMessage = Boolean(role?.isAdmin) || hasPermission(role, 'orders.message') || hasPermission(role, 'o.sms');
  const canViewAllCalls = Boolean(role?.isAdmin) || hasPermission(role, 'crm.view_all');
  const bucketKey = crmUi.queueBucket || 'all';
  const viaKey = crmUi.queueVia || 'all';
  const normSearch = normalizePersian(queueSearchQuery || '');
  const searchDigits = String(queueSearchQuery || '').replace(/\D+/g, '');

  const urgentCount = unified.items.filter((it) =>
    (it.reasonKeys || []).some((k) => URGENT_QUEUE_BUCKETS.has(k))
  ).length;
  const todayCount = unified.items.filter((it) =>
    (it.reasonKeys || []).some((k) => TODAY_QUEUE_BUCKETS.has(k))
  ).length;

  const visibleRows = unified.items.filter((item) => {
    const matchBucket = bucketKey === 'all' || item.reasonKeys.includes(bucketKey);
    const matchVia = viaKey === 'all' || item.vias.includes(viaKey);
    const matchFast =
      queueFastFilter === 'all'
        ? true
        : queueFastFilter === 'urgent'
          ? item.reasonKeys.some((k) => URGENT_QUEUE_BUCKETS.has(k))
          : item.reasonKeys.some((k) => TODAY_QUEUE_BUCKETS.has(k));
    const matchSearch =
      !normSearch && !searchDigits
        ? true
        : normalizePersian(item.name || '').includes(normSearch) ||
          (searchDigits && String(item.phone || '').replace(/\D+/g, '').includes(searchDigits)) ||
          String(formatDisplayPhone(item.phone || '')).includes(queueSearchQuery.trim());
    return matchBucket && matchVia && matchFast && matchSearch;
  });

  const activeFilterCount = (bucketKey !== 'all' ? 1 : 0) + (viaKey !== 'all' ? 1 : 0);

  const pagedQueue = visibleRows.slice(0, crmUi.queueLimit);
  const pagedCalls = (state.calls || []).slice(0, crmUi.callsLimit);
  const viewMode = getSavedViewMode('crm', 'c');

  const crmAlerts = [];
  if (unified.overduePromiseCount > 0) {
    crmAlerts.push({
      level: 'bad',
      text: `${faNumber(unified.overduePromiseCount)} وعده موعدرسیده در انتظار اقدام فوری`,
      attrs: 'data-qbuck="promise_overdue"',
    });
  }
  const addAlert = (key, level, text) => {
    const n = unified.bucketCounts[key] || 0;
    if (n) crmAlerts.push({ level, text: `${faNumber(n)} ${text}`, attrs: `data-qbuck="${key}"` });
  };
  addAlert('unanswered_msg', 'bad', 'پیام پشتیبانی بی‌جواب');
  addAlert('pbx_missed', 'bad', 'تماس ورودی از دست رفته');
  if (unified.viaCounts.telefonchy > 0) {
    crmAlerts.push({
      level: 'info',
      text: `${faNumber(unified.viaCounts.telefonchy)} مورد دارای تماس ورودی از تلفنچی`,
      attrs: 'data-qvia="telefonchy"',
    });
  }
  addAlert('reminder', 'warn', 'پیگیری یا یادآوری باز');
  addAlert('birthday', 'warn', 'تولد مشتری در ۷ روز آینده');
  addAlert('unshipped', 'warn', 'سفارش ارسال‌نشده دیرکرده');
  addAlert('churn', 'warn', 'مشتری در خطر ریزش');

  const profilesByPhone = new Map(profiles.map((p) => [p.phone, p]));

  const html = `
    ${renderSectionAlertsHtml(crmAlerts, 'هشدار مشتری و تماس')}
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>📋 کار امروز من: <span id="op-queue-total-count">${faNumber(unified.todayTaskCount || 0)}</span> نفر</h3>
          <p class="small muted">هر شماره فقط یک بار می‌آید؛ ثبت نتیجه سریع تماس، ردیف را فوراً از صف امروز می‌بندد.</p>
        </div>
        ${renderViewToggleHtml('crm', viewMode)}
      </div>

      ${
        !canViewAllCalls
          ? '<div class="tf-own-scope-bar small" role="status">فقط تماس‌های خودتان نمایش داده می‌شود</div>'
          : ''
      }

      <div class="crm-q-fast-chips" role="group" aria-label="فیلتر سریع صف من">
        <button type="button" class="chip crm-q-fast-btn ${queueFastFilter === 'urgent' ? 'active is-urgent' : ''}" data-qfast="urgent">
          🔥 فوری (${faNumber(urgentCount)})
        </button>
        <button type="button" class="chip crm-q-fast-btn ${queueFastFilter === 'today' ? 'active' : ''}" data-qfast="today">
          📅 امروز (${faNumber(todayCount)})
        </button>
        <button type="button" class="chip crm-q-fast-btn ${queueFastFilter === 'all' ? 'active' : ''}" data-qfast="all">
          همه (${faNumber(unified.items.length)})
        </button>
      </div>

      <div class="crm-q-search-row">
        <input
          type="search"
          id="crm-queue-search"
          class="input crm-q-search-in"
          placeholder="جستجو بر اساس نام یا شماره مشتری..."
          value="${esc(queueSearchQuery)}"
          aria-label="جستجوی نام یا شماره در صف من"
        >
        <button type="button" class="btn btn-sm crm-q-filter-btn ${activeFilterCount ? 'btn-gold' : ''}" id="crm-queue-filter-btn" aria-haspopup="dialog">
          ⚙️ فیلتر${activeFilterCount ? ` (${faNumber(activeFilterCount)})` : ''}
        </button>
      </div>

      <div class="mob-dropdown-bar">
        <label class="mob-dropdown-lbl" for="crm-queue-select">📋 صف من:</label>
        <select class="select mob-dropdown-select" id="crm-queue-select" aria-label="انتخاب دسته صف تماس">
          <option value="all" ${bucketKey === 'all' ? 'selected' : ''}>همه · کار امروز: ${faNumber(unified.todayTaskCount || 0)}</option>
          ${QUEUE_GROUPS.map(
            (g) => `<optgroup label="${esc(g.label)}">
              ${g.buckets
                .map(
                  (m) => `<option value="${esc(m.key)}" ${bucketKey === m.key ? 'selected' : ''}>${esc(m.label)} (${faNumber(unified.bucketCounts[m.key] || 0)})</option>`
                )
                .join('')}
            </optgroup>`
          ).join('')}
        </select>
      </div>

      ${
        pagedQueue.length
          ? viewMode === 'c'
            ? `${renderBulkDetailsBarHtml('crm-queue', { label: 'جزئیات زیر کارت‌ها', allOpen: queueDetailsOpen })}
              <div class="u-card-grid op-cards-grid" id="crm-queue-container">
                ${pagedQueue
                  .map((row) =>
                    canCus
                      ? renderOperatorCardHtml(row, { canCreateCall, canMessage, openDetails: queueDetailsOpen })
                      : renderCallOnlyQueueCardHtml(row, { canCreateCall, openDetails: queueDetailsOpen })
                  )
                  .join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="data-table u-list-table">
                  <thead>
                    <tr>
                      <th>مشتری</th>
                      <th>دلیل و منبع</th>
                      ${canCus ? '<th class="col-hide-sm">آخرین سفارش</th>' : ''}
                      <th>اقدام سریع</th>
                    </tr>
                  </thead>
                  <tbody id="crm-queue-container">
                    ${pagedQueue.map((row) => renderQueueTableRowHtml(row, { canCreateCall, canMessage, canCus })).join('')}
                  </tbody>
                </table>
              </div>`
          : !canViewAllCalls && unified.items.length === 0
            ? '<div class="empty-state"><strong>فعلاً تماسی به نام شما ثبت نشده.</strong></div>'
            : '<div class="empty-state"><strong>عالی! 🎉</strong><span>صف این فیلتر برای امروز خالی است.</span></div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'crm-queue-more',
        shown: pagedQueue.length,
        total: visibleRows.length,
        step: CONTACTS_QUEUE_PAGE_SIZE,
      })}
    </section>

    <section class="panel">
      <h3>📞 آخرین تماس‌های ثبت‌شده (${faNumber((state.calls || []).length)})</h3>
      ${
        pagedCalls.length
          ? `<div class="stack" id="crm-calls-container">
              ${pagedCalls.map((c) => renderRecentCallCardHtml(c, { canCus })).join('')}
            </div>
            ${renderLoadMoreFooter({
              buttonId: 'crm-calls-more',
              shown: pagedCalls.length,
              total: (state.calls || []).length,
              step: CONTACTS_QUEUE_PAGE_SIZE,
            })}`
          : `<p class="muted small">${canViewAllCalls ? 'هنوز تماسی ثبت نشده است.' : 'فعلاً تماسی به نام شما ثبت نشده.'}</p>`
      }
    </section>
  `;

  return {
    html,
    unified,
    queueItems: visibleRows,
    queueShown: pagedQueue.length,
    callsItems: state.calls || [],
    callsShown: pagedCalls.length,
    viewMode,
    profilesByPhone,
    canCreateCall,
    canMessage,
    canCus,
  };
}

function normalizeActiveTab(mode, initialTab, canCrm, canCus = true) {
  if (canCrm && !canCus) {
    const t = initialTab || crmUi.subTab || 'calls';
    if (t === 'telefonchy' || t === 'stats' || t === 'import') return t;
    return 'calls';
  }
  if (mode === 'customers') {
    const t = initialTab || customersUi.subTab || 'list';
    if (t === 'funnel' && !canCus) return 'list';
    if (!canCrm && (t === 'calls' || t === 'queue' || t === 'telefonchy' || t === 'tastes' || t === 'import')) {
      return 'list';
    }
    return t === 'customers' ? 'list' : t;
  }
  const t = initialTab || crmUi.subTab || 'calls';
  if (!canCrm) return 'list';
  if (t === 'funnel' && !canCus) return 'calls';
  if (t === 'queue') return 'calls';
  return t;
}

export function renderContactsView(root, ctx, { mode = 'crm', initialTab } = {}) {
  const role = ctx.store.getRoleState();
  const canCrm = Boolean(role?.isAdmin) || hasPermission(role, 'crm.view');
  const canCus = Boolean(role?.isAdmin) || hasPermission(role, 'customers.view');

  if ((!canCrm && !canCus) || (!canCrm && !isPrivateAccessAllowed(ctx.store))) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به اطلاعات مشتری و تماس محدود است</strong>
        <p class="small muted">دسترسی اطلاعات خصوصی یا مشاهده‌ی تماس‌ها برای کاربر فعلی فعال نیست.</p>
      </section>
    `;
    return;
  }

  const effectiveMode = !canCus && canCrm ? 'crm' : mode === 'customers' || !canCrm ? 'customers' : 'crm';
  const activeTab = normalizeActiveTab(effectiveMode, initialTab, canCrm, canCus);
  if (effectiveMode === 'crm') crmUi.subTab = activeTab;
  else if (['list', 'birthdays', 'club', 'sales', 'report', 'notes', 'calls'].includes(activeTab)) {
    customersUi.subTab = activeTab;
  }

  const state = ctx.store.getState();
  const needsProfiles = activeTab !== 'import';
  const profiles = needsProfiles ? buildAllCustomerProfiles(state) : [];

  const canEditCus = Boolean(role?.isAdmin) || hasPermission(role, 'customers.edit');
  const canCreateCall = Boolean(role?.isAdmin) || hasPermission(role, 'crm.create');
  const canExportCsv =
    Boolean(role?.isAdmin) || role?.permissions?.includes('*') || hasPermission(role, 'crm.export_csv');
  const canImportData = Boolean(role?.isAdmin) || hasPermission(role, 'data.import');
  const canMsg = Boolean(role?.isAdmin) || hasPermission(role, 'orders.message') || hasPermission(role, 'o.sms');

  let filteredCalls = null;
  let analyticsBundle = null;
  if (activeTab === 'stats' || activeTab === 'sales_impact' || activeTab === 'calls_stats') {
    const crmData = crmRepo.getData();
    const cached = getCachedCallAnalyticsBundle(state, crmData, crmRepo.version, crmUi.callRange, 'crmca');
    filteredCalls = cached.filteredCalls;
    analyticsBundle = cached.analyticsBundle;
  }

  let tabBody = '';
  let crmListCtx = null;
  let cusListCtx = null;

  if (activeTab === 'calls' && effectiveMode === 'crm') {
    const unified = buildUnifiedContactQueue(profiles, state);
    const built = renderUnifiedQueueTab(state, role, unified, profiles, { canCus });
    tabBody = built.html;
    crmListCtx = built;
  } else if (activeTab === 'list') {
    const built = renderListTab(profiles, canEditCus, canExportCsv, canImportData);
    tabBody = built.html;
    cusListCtx = built;
  } else if (activeTab === 'cards') {
    const built = renderCrmCardsTab(profiles, role);
    tabBody = built.html;
    crmListCtx = built;
  } else if (activeTab === 'funnel' && canCus) {
    const built = renderSalesFunnelTab(profiles, { canCreateCall });
    tabBody = built.html;
  } else if (activeTab === 'club') {
    const built = renderClubTab(profiles, canMsg);
    tabBody = built.html;
    cusListCtx = built;
  } else if (activeTab === 'telefonchy' && canCrm) {
    const pbxCalls = crmRepo.getData().pbxCalls || [];
    const canViewAllCalls = Boolean(role?.isAdmin) || hasPermission(role, 'crm.view_all');
    const built = renderTelefonchyTabHtml(pbxCalls, state, profiles, crmUi.tf, {
      isAdmin: Boolean(role?.isAdmin),
      canViewAll: canViewAllCalls,
      manualCalls: state.calls || [],
    });
    tabBody = built.html;
    crmListCtx = built;
  } else if (activeTab === 'tastes' && canCrm) {
    const tasteStats = collectTasteAnalytics(profiles);
    const built = renderTastesTab(profiles, tasteStats);
    tabBody = built.html;
    crmListCtx = built;
  } else if (activeTab === 'birthdays') {
    const built = renderBirthdaysTab(profiles, canMsg);
    tabBody = built.html;
    cusListCtx = built;
  } else if (activeTab === 'notes') {
    const built = renderNotesTab(profiles);
    tabBody = built.html;
    cusListCtx = built;
  } else if (activeTab === 'sales') {
    tabBody = renderSalesTab(profiles);
  } else if (activeTab === 'report') {
    tabBody = renderReportTab(profiles);
  } else if (activeTab === 'stats') {
    tabBody = renderBirthdayAndCallStatsTab(profiles, filteredCalls || [], analyticsBundle);
  } else if (activeTab === 'sales_impact' && canCrm) {
    tabBody = renderSalesImpactTab(profiles, analyticsBundle);
  } else if (activeTab === 'calls_stats') {
    tabBody = renderCallStatsTab(filteredCalls || [], analyticsBundle);
  } else if (activeTab === 'import' && canCrm) {
    tabBody = renderImportTab();
  } else {
    const built = renderListTab(profiles, canEditCus, canExportCsv, canImportData);
    tabBody = built.html;
    cusListCtx = built;
  }

  const CRM_MORE_TABS = [
    { key: 'club', icon: '👑', label: 'باشگاه', show: canCus },
    { key: 'tastes', icon: '🎨', label: 'سلیقه‌ها', show: canCus },
    { key: 'notes', icon: '📝', label: 'یادداشت‌ها', show: canCus },
    { key: 'telefonchy', icon: '📞', label: 'تلفنچی', show: true },
    { key: 'birthdays', icon: '🎂', label: 'تولدها', show: canCus },
    { key: 'sales_impact', icon: '💰', label: 'اثر تماس بر فروش', show: canCus },
    { key: 'stats', icon: '📊', label: 'آمار تماس', show: true },
    { key: 'import', icon: '📥', label: 'ورود فایل CRM', show: canCus },
  ].filter((t) => t.show);

  const CUS_MORE_TABS = [
    { key: 'club', icon: '👑', label: 'باشگاه', show: true },
    { key: 'birthdays', icon: '🎂', label: 'تولدها', show: true },
    { key: 'notes', icon: '📝', label: 'یادداشت‌ها', show: true },
    { key: 'sales', icon: '🛍️', label: 'آمار فروش', show: true },
    { key: 'report', icon: '📊', label: 'گزارش جامع', show: true },
    { key: 'tastes', icon: '🎨', label: 'سلیقه‌ها', show: canCrm },
    { key: 'telefonchy', icon: '📞', label: 'تلفنچی', show: canCrm },
  ].filter((t) => t.show);

  const moreList = effectiveMode === 'crm' ? CRM_MORE_TABS : CUS_MORE_TABS;
  const activeMore = moreList.find((t) => t.key === activeTab) || null;

  const topActionsHtml =
    effectiveMode === 'crm'
      ? `<div class="toolbar crm-top-actions">
          ${canCreateCall ? '<button type="button" class="btn btn-primary btn-sm" id="crm-new-call-btn">＋ ثبت تماس</button>' : ''}
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="crm-kebab-btn" aria-label="امکانات بیشتر مشتری و تماس" aria-expanded="false">⋮</button>
            ${renderCrmHeaderKebabHtml(role)}
          </div>
        </div>`
      : '';

  const primaryTabsHtml =
    effectiveMode === 'crm'
      ? `
        <div class="chip-bar desk-subtabs" id="cus-subtabs" role="tablist">
          <button type="button" class="chip ${activeTab === 'calls' ? 'active' : ''}" data-ksub="calls">صف من</button>
          ${canCus ? `<button type="button" class="chip ${activeTab === 'cards' || activeTab === 'list' ? 'active' : ''}" data-ksub="cards">مشتریان</button>` : ''}
          ${canCus ? `<button type="button" class="chip ${activeTab === 'funnel' ? 'active' : ''}" data-ksub="funnel">قیف فروش</button>` : ''}
          ${moreList.length ? `<button type="button" class="chip ${activeMore ? 'active' : ''}" id="crm-desk-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>` : ''}
        </div>
        <div class="mob-subtabs-4" role="tablist">
          <button type="button" class="mob-stab ${activeTab === 'calls' ? 'active' : ''}" data-mob-ksub="calls">صف من</button>
          ${canCus ? `<button type="button" class="mob-stab ${activeTab === 'cards' || activeTab === 'list' ? 'active' : ''}" data-mob-ksub="cards">مشتریان</button>` : ''}
          ${canCus ? `<button type="button" class="mob-stab ${activeTab === 'funnel' ? 'active' : ''}" data-mob-ksub="funnel">قیف فروش</button>` : ''}
          ${moreList.length ? `<button type="button" class="mob-stab ${activeMore ? 'active' : ''}" id="crm-mob-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>` : ''}
        </div>`
      : `
        <div class="chip-bar desk-subtabs" id="cus-subtabs" role="tablist">
          ${canCrm ? '<button type="button" class="chip" data-csub="queue">صف من</button>' : ''}
          <button type="button" class="chip ${activeTab === 'list' ? 'active' : ''}" data-csub="list">مشتریان</button>
          ${canCus ? `<button type="button" class="chip ${activeTab === 'funnel' ? 'active' : ''}" data-csub="funnel">قیف فروش</button>` : ''}
          <button type="button" class="chip ${activeMore ? 'active' : ''}" id="cus-desk-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>
        </div>
        <div class="mob-subtabs-4" role="tablist">
          ${canCrm ? '<button type="button" class="mob-stab" data-mob-csub="queue">صف من</button>' : ''}
          <button type="button" class="mob-stab ${activeTab === 'list' ? 'active' : ''}" data-mob-csub="list">مشتریان</button>
          ${canCus ? `<button type="button" class="mob-stab ${activeTab === 'funnel' ? 'active' : ''}" data-mob-csub="funnel">قیف فروش</button>` : ''}
          <button type="button" class="mob-stab ${activeMore ? 'active' : ''}" id="cus-mob-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>
        </div>`;

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط">
      ${canCus ? `<button type="button" class="ws-link-pill ${effectiveMode === 'customers' ? 'active' : ''}" data-ws-nav="customers">👥 مشتری‌ها</button>` : ''}
      ${canCrm ? `<button type="button" class="ws-link-pill ${effectiveMode === 'crm' ? 'active' : ''}" data-ws-nav="crm">💬 صف تماس و پیگیری</button>` : ''}
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
    </div>

    <section class="panel crm-head-panel">
      <div class="panel-header crm-top-row">
        <h3>💬 مشتری و تماس</h3>
        ${topActionsHtml}
      </div>
      ${primaryTabsHtml}
    </section>

    <div id="crm-tab-body" class="stack">${tabBody}</div>
  `;

  const rerender = () => renderContactsView(root, ctx, { mode: effectiveMode });

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== effectiveMode) ctx.navigate(target);
    });
  });

  // منوی بیشتر (دسکتاپ و موبایل)
  const openMorePicker = () => {
    const attrName = effectiveMode === 'crm' ? 'data-crm-mpick' : 'data-cus-mpick';
    openDialog({
      title: '💬 بخش‌های بیشتر مشتری و تماس',
      bottomSheet: true,
      html: `
        <div class="old-menu-grid">
          ${moreList
            .map(
              (t) => `<button type="button" class="old-menu-tile ${activeTab === t.key ? 'is-fav-tile' : ''}" ${attrName}="${esc(t.key)}">
                <span class="old-menu-ic" aria-hidden="true">${t.icon}</span>
                <span class="old-menu-lbl">${esc(t.label)}</span>
              </button>`
            )
            .join('')}
        </div>
      `,
      onMount(body, close) {
        body.querySelectorAll(`[${attrName}]`).forEach((btn) => {
          btn.addEventListener('click', () => {
            const pick = btn.getAttribute(attrName);
            close();
            if (effectiveMode === 'crm') {
              crmUi.subTab = pick;
              renderContactsView(root, ctx, { mode: 'crm', initialTab: pick });
            } else {
              renderContactsView(root, ctx, { mode: 'customers', initialTab: pick });
            }
          });
        });
      },
    });
  };
  root.querySelector('#crm-mob-more-tabs')?.addEventListener('click', openMorePicker);
  root.querySelector('#crm-desk-more-tabs')?.addEventListener('click', openMorePicker);
  root.querySelector('#cus-mob-more-tabs')?.addEventListener('click', openMorePicker);
  root.querySelector('#cus-desk-more-tabs')?.addEventListener('click', openMorePicker);

  // سوییچ تب‌های بالا
  root.querySelectorAll('[data-ksub], [data-mob-ksub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.ksub || btn.dataset.mobKsub || 'calls';
      crmUi.subTab = target;
      renderContactsView(root, ctx, { mode: 'crm', initialTab: target });
    });
  });
  root.querySelectorAll('[data-csub], [data-mob-csub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.csub || btn.dataset.mobCsub || 'list';
      if (target === 'queue') {
        crmUi.subTab = 'calls';
        renderContactsView(root, ctx, { mode: 'crm', initialTab: 'calls' });
        return;
      }
      renderContactsView(root, ctx, { mode: 'customers', initialTab: target });
    });
  });

  // دکمه‌های هدر CRM
  const kebabBtn = root.querySelector('#crm-kebab-btn');
  const kebabMenu = root.querySelector('#crm-kebab-menu');
  kebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = kebabMenu?.classList.toggle('is-open');
    kebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('crm-kebab');
  });
  root.querySelector('#crm-new-call-btn')?.addEventListener('click', () => {
    if (!canCreateCall) return;
    openCallFormModal(ctx);
  });
  root.querySelector('#crm-single-msg-btn')?.addEventListener('click', () => {
    kebabMenu?.classList.remove('is-open');
    ctx.actions.openMessageCenter?.({});
  });
  root.querySelector('#crm-bulk-msg-btn')?.addEventListener('click', () => {
    kebabMenu?.classList.remove('is-open');
    ctx.actions.openBulkMessaging?.();
  });
  root.querySelector('#crm-support-btn')?.addEventListener('click', () => {
    kebabMenu?.classList.remove('is-open');
    ctx.actions.openSupportChat?.();
  });
  root.querySelector('#crm-exp-18')?.addEventListener('click', async () => {
    kebabMenu?.classList.remove('is-open');
    const mod = await import('../core/crmEngine.js');
    const allProfiles = profiles.length ? profiles : mod.buildAllCustomerProfiles(ctx.store.getState());
    mod.exportCrm18Csv(allProfiles);
    showToast('خروجی ۱۸ ستونی CRM با موفقیت دانلود شد.', 'ok');
  });
  root.querySelector('#crm-dl-tpl18')?.addEventListener('click', async () => {
    kebabMenu?.classList.remove('is-open');
    const mod = await import('../core/crmEngine.js');
    mod.downloadCrmEmptyTemplate();
    showToast('فایل نمونه خالی ۱۸ ستونی دانلود شد.', 'ok');
  });

  // رویدادهای صف یکپارچه و کارت اپراتور
  const tabBodyEl = root.querySelector('#crm-tab-body');
  bindReasonToggleEvents(tabBodyEl);
  tabBodyEl?.addEventListener('click', (e) => {
    const qBtn = e.target.closest('[data-q-log]');
    if (qBtn) {
      e.stopPropagation();
      openCallFormModal(ctx, {
        phone: formatDisplayPhone(qBtn.dataset.qLog),
        name: qBtn.dataset.qName,
        topic: qBtn.dataset.qTopic,
      });
      return;
    }
    if (e.target.closest('button, a, summary, details.op-details-acc')) return;
    if (!canCus) return;
    const profEl = e.target.closest('[data-open-profile]');
    if (profEl) ctx.actions.openCustomerProfile?.(profEl.dataset.openProfile);
  });

  // دکمه‌های صریح پروفایل یا پیام تولد حتی داخل button
  tabBodyEl?.addEventListener('click', (e) => {
    const profBtn = e.target.closest('button[data-open-profile], tr[data-open-profile]');
    if (profBtn && !e.target.closest('a, .oc-mini-btn')) {
      if (!canCus) return;
      ctx.actions.openCustomerProfile?.(profBtn.dataset.openProfile);
      return;
    }
    const bdayMsgBtn = e.target.closest('[data-bday-msg]');
    if (bdayMsgBtn) {
      e.stopPropagation();
      const canon = toCanonicalPhone(bdayMsgBtn.dataset.bdayMsg);
      const p = profiles.find((x) => x.phone === canon);
      if (p) ctx.actions.openMessageCenter({ phone: p.displayPhone, name: p.name, templateId: 'tpl_birthday' });
    }
  });

  if (activeTab === 'calls' && crmListCtx) {
    bindViewToggleEvents(root, 'crm', rerender);
    bindBulkDetailsBarEvents(root, 'crm-queue', '#crm-queue-container', (isOpen) => {
      queueDetailsOpen = isOpen;
    });
    root.querySelectorAll('[data-qfast]').forEach((btn) => {
      btn.addEventListener('click', () => {
        queueFastFilter = btn.dataset.qfast || 'all';
        crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
        rerender();
      });
    });
    const searchIn = root.querySelector('#crm-queue-search');
    searchIn?.addEventListener('input', (e) => {
      queueSearchQuery = e.target.value || '';
      crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
      clearTimeout(searchIn._qTimer);
      searchIn._qTimer = setTimeout(() => {
        const pos = searchIn.selectionStart || queueSearchQuery.length;
        rerender();
        const next = root.querySelector('#crm-queue-search');
        if (next) {
          next.focus();
          try {
            next.setSelectionRange(pos, pos);
          } catch {}
        }
      }, 180);
    });
    root.querySelector('#crm-queue-filter-btn')?.addEventListener('click', () => {
      const uni = crmListCtx.unified;
      const curBucket = crmUi.queueBucket || 'all';
      const curVia = crmUi.queueVia || 'all';
      openDialog({
        title: '⚙️ فیلترهای صف من',
        bottomSheet: true,
        html: `
          <div class="stack gap-sm">
            <div>
              <h4 class="small fw-bold mb-1">منبع ورودی</h4>
              <div class="chip-bar">
                ${VIA_FILTER_PILLS.map(
                  (vp) => `<button type="button" class="chip ${curVia === vp.key ? 'active' : ''}" data-bs-via="${esc(vp.key)}">${esc(vp.label)} (${faNumber(uni.viaCounts[vp.key] || 0)})</button>`
                ).join('')}
              </div>
            </div>
            <div>
              <h4 class="small fw-bold mb-1">دسته‌بندی صف</h4>
              <div class="chip-bar mb-1">
                <button type="button" class="chip ${curBucket === 'all' ? 'active' : ''}" data-bs-buck="all">همه · کار امروز: ${faNumber(uni.todayTaskCount || 0)}</button>
              </div>
              ${QUEUE_GROUPS.map(
                (g) => `<div class="mt-1">
                  <div class="small muted fw-bold mb-1">${esc(g.label)}</div>
                  <div class="chip-bar">
                    ${g.buckets
                      .map(
                        (m) => `<button type="button" class="chip ${curBucket === m.key ? 'active' : ''}" data-bs-buck="${esc(m.key)}">${esc(m.label)} (${faNumber(uni.bucketCounts[m.key] || 0)})</button>`
                      )
                      .join('')}
                  </div>
                </div>`
              ).join('')}
            </div>
            <div class="toolbar mt-1">
              <button type="button" class="btn btn-sm" id="crm-bs-reset">پاک کردن فیلترها</button>
              <button type="button" class="btn btn-primary btn-sm" id="crm-bs-close">بستن</button>
            </div>
          </div>
        `,
        onMount(body, close) {
          body.querySelectorAll('[data-bs-buck]').forEach((b) => {
            b.addEventListener('click', () => {
              crmUi.queueBucket = b.dataset.bsBuck || 'all';
              crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
              close();
              rerender();
            });
          });
          body.querySelectorAll('[data-bs-via]').forEach((b) => {
            b.addEventListener('click', () => {
              crmUi.queueVia = b.dataset.bsVia || 'all';
              crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
              close();
              rerender();
            });
          });
          body.querySelector('#crm-bs-reset')?.addEventListener('click', () => {
            crmUi.queueBucket = 'all';
            crmUi.queueVia = 'all';
            queueFastFilter = 'all';
            queueSearchQuery = '';
            crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
            close();
            rerender();
          });
          body.querySelector('#crm-bs-close')?.addEventListener('click', close);
        },
      });
    });
    root.querySelector('#crm-queue-select')?.addEventListener('change', (e) => {
      crmUi.queueBucket = e.target.value || 'all';
      crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
      rerender();
    });
    root.querySelectorAll('[data-qbuck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        crmUi.queueBucket = btn.dataset.qbuck || 'all';
        crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
        rerender();
      });
    });
    root.querySelectorAll('[data-qvia]').forEach((btn) => {
      btn.addEventListener('click', () => {
        crmUi.queueVia = btn.dataset.qvia || 'all';
        crmUi.queueLimit = CONTACTS_QUEUE_PAGE_SIZE;
        rerender();
      });
    });

    const queueBox = root.querySelector('#crm-queue-container');
    if (queueBox) {
      bindOperatorCardEvents(queueBox, ctx, {
        profilesByPhone: crmListCtx.profilesByPhone,
        onChanged: rerender,
        onRowRemoved: () => {
          const totalEl = root.querySelector('#op-queue-total-count');
          if (totalEl) {
            const left = queueBox.querySelectorAll('[data-op-phone], [data-op-row]').length;
            totalEl.textContent = faNumber(left);
          }
          ctx.actions.refreshHeaderBadges?.();
        },
      });
    }

    bindProgressiveList({
      root,
      buttonSelector: '#crm-queue-more',
      items: crmListCtx.queueItems,
      initialShown: crmListCtx.queueShown,
      step: CONTACTS_QUEUE_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.queueLimit = n;
      },
      onAppendSlice: (slice) => {
        if (!queueBox) return;
        const htmlSlice =
          crmListCtx.viewMode === 'c'
            ? slice
                .map((row) =>
                  crmListCtx.canCus
                    ? renderOperatorCardHtml(row, {
                        canCreateCall: crmListCtx.canCreateCall,
                        canMessage: crmListCtx.canMessage,
                        openDetails: queueDetailsOpen,
                      })
                    : renderCallOnlyQueueCardHtml(row, {
                        canCreateCall: crmListCtx.canCreateCall,
                        openDetails: queueDetailsOpen,
                      })
                )
                .join('')
            : slice
                .map((row) =>
                  renderQueueTableRowHtml(row, {
                    canCreateCall: crmListCtx.canCreateCall,
                    canMessage: crmListCtx.canMessage,
                    canCus: crmListCtx.canCus,
                  })
                )
                .join('');
        queueBox.insertAdjacentHTML('beforeend', htmlSlice);
      },
    });
    bindProgressiveList({
      root,
      buttonSelector: '#crm-calls-more',
      items: crmListCtx.callsItems,
      initialShown: crmListCtx.callsShown,
      step: CONTACTS_QUEUE_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.callsLimit = n;
      },
      onAppendSlice: (slice) => {
        root.querySelector('#crm-calls-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map((c) => renderRecentCallCardHtml(c, { canCus: crmListCtx.canCus })).join('')
        );
      },
    });
  }

  // زیرتب‌های مشتری‌محور، قیف فروش و CRM-محور با rerender یکپارچه
  if (activeTab === 'funnel' && canCus) {
    bindSalesFunnelEvents(root, {
      onRerender: () => renderContactsView(root, ctx, { mode: effectiveMode, initialTab: 'funnel' }),
      onLogCall: ({ phone, name }) => {
        if (!canCreateCall) return;
        openCallFormModal(ctx, { phone, name, topic: 'پیگیری قیف فروش' });
      },
    });
  } else if (['list', 'club', 'birthdays', 'notes', 'calls_stats'].includes(activeTab)) {
    bindCustomerSubTabEvents(root, ctx, profiles, analyticsBundle, cusListCtx, {
      onRerender: rerender,
      activeSubTab: activeTab === 'calls_stats' ? 'calls' : activeTab,
    });
  } else if (['cards', 'tastes', 'telefonchy', 'stats', 'sales_impact', 'import'].includes(activeTab)) {
    bindCrmSubTabEvents(root, ctx, profiles, analyticsBundle, crmListCtx, {
      onRerender: rerender,
      activeSubTab: activeTab,
    });
  }
}

export { QUICK_OUTCOMES };
