/**
 * مرکز واحد «مشتری و تماس» (ادغام کامل CRM + مشتری‌ها + باشگاه + تلفنچی + وعده‌های مشتری)
 *
 * بارگذاری تنبل (Lazy) برای حفظ سقف ۱۸۵KB استارتاپ app.js.
 * از توابع موتور crmEngine.js، operatorCard.js، crm.js و customers.js استفاده می‌کند.
 */

import { esc, hasPermission, sessionStore, resolveUserDisplayName } from '../core/security.js';
import { faNumber, formatCodeFa, normalizePersian, toJalaliISO } from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  buildUnifiedContactQueue,
  collectTasteAnalytics,
  toCanonicalPhone,
  formatDisplayPhone,
  TODAY_REASON_OPTIONS,
  getTodayReasonSettings,
  saveTodayReasonSettings,
  resetTodayReasonSettings,
  describeCallOrderSummary,
  resolveCallTargetInfo,
} from '../core/crmEngine.js';
import { getCachedCallAnalyticsBundle } from '../core/crmAnalytics.js';
import '../core/accountingEngine.js';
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
  openQuickCustomerFromTelefonchy,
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
let queueSearchTimer = null;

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

const CRM_PINS_KEY_PREFIX = 'emperor_crm_pins_v1:';
function getCrmPinsAccountKey(state) {
  const u = sessionStore.getUser?.();
  return String(u?.id || u?.email || resolveUserDisplayName(state, u) || 'local').trim().toLowerCase();
}
export function loadCrmPinnedTabs(state = null) {
  try {
    const raw = globalThis.localStorage?.getItem(`${CRM_PINS_KEY_PREFIX}${getCrmPinsAccountKey(state)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}
export function saveCrmPinnedTabs(keys, state = null) {
  const clean = Array.from(new Set((Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string')));
  try {
    globalThis.localStorage?.setItem(`${CRM_PINS_KEY_PREFIX}${getCrmPinsAccountKey(state)}`, JSON.stringify(clean));
  } catch { /* ignore */ }
  return clean;
}

let queueFastFilter = 'all'; // 'all' | 'urgent' | 'today'
let queueSearchQuery = '';
let queueDetailsOpen = false;

function renderCallOnlyQueueCardHtml(row, { canCreateCall = true, openDetails = false, turnNumber = 0, isNext = false } = {}) {
  const primary = row.primaryReason;
  const phone = String(row.phone || '').trim();
  const isMasked = /[*•]/.test(phone);
  const rawDisplay = !phone ? 'شماره دریافت نشد' : isMasked ? phone : formatDisplayPhone(phone);
  const displayPhone = rawDisplay === '—' ? 'شماره دریافت نشد' : rawDisplay;
  const canTel = Boolean(!isMasked && displayPhone && displayPhone !== 'شماره دریافت نشد');
  const telHref = canTel ? `tel:${displayPhone.replace(/[^+\d]/g, '')}` : '';
  const rawName = String(row.name || '').trim();
  const isUnknown = !rawName || rawName === 'شماره ناشناس' || rawName === 'ناشناس' || rawName === 'مخاطب';
  const name = isUnknown ? 'ناشناس' : rawName;
  const isCallCard = Boolean(
    row.callTarget ||
    (row.reasonKeys || []).some((k) => k === 'pbx_missed' || k === 'telefonchy_in' || k === 'retry')
  );
  const callTarget = isCallCard ? (row.callTarget || resolveCallTargetInfo(row.profile?.pbxCalls?.[0] || row.profile?.calls?.[0] || null)) : null;
  const titleHtml = isUnknown
    ? `ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi>`
    : isCallCard
      ? `${esc(name)} · <bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi>`
      : esc(name);
  const nextFlag = Boolean(isNext || turnNumber === 1);
  const toneClass =
    primary?.tone === 'bad'
      ? 'is-bad'
      : primary?.tone === 'warn'
        ? 'is-warn'
        : primary?.tone === 'gold'
          ? 'is-gold'
          : 'is-info';

  return `
    <article class="op-card op-card-callonly ${toneClass}${nextFlag && turnNumber ? ' is-next-turn' : ''}" data-op-phone="${esc(phone)}">
      <div class="op-card-ident min-w-0">
        <div class="op-line-1">
          ${turnNumber ? `<span class="op-turn-badge" aria-label="نوبت ${faNumber(turnNumber)}">${faNumber(turnNumber)}</span>` : ''}
          ${nextFlag && turnNumber ? '<span class="op-next-tag">بعدی</span>' : ''}
          <strong class="op-card-name">${titleHtml}</strong>
          ${primary ? `<span class="pill pill-${esc(primary.tone)}">${esc(primary.label)}</span>` : ''}
        </div>
        ${!isUnknown && !isCallCard ? `<div class="small muted ltr mono"><bdi dir="ltr" class="bidi-phone">${esc(displayPhone)}</bdi></div>` : ''}
        ${callTarget ? `<div class="small muted op-card-target">📞 ${esc(callTarget.label)}</div>` : ''}
        ${primary?.text ? renderReasonBlockHtml(primary.text) : ''}
      </div>
      <div class="op-callonly-acts">
        ${telHref ? `<a class="btn btn-primary op-act-btn" href="${esc(telHref)}">📞 تماس</a>` : ''}
        ${
          canCreateCall
            ? `<button type="button" class="btn btn-gold op-act-btn" data-q-log="${esc(phone)}" data-q-name="${esc(name)}" data-q-topic="${esc(primary?.suggestedTopic || 'پیگیری سفارش و ارسال')}">📝 ثبت گزارش</button>`
            : ''
        }
        ${
          isUnknown && canTel
            ? `<button type="button" class="btn btn-sm op-act-btn" data-op-add-customer="${esc(phone)}">👤 ثبت مشتری</button>`
            : ''
        }
      </div>
    </article>
  `;
}

function renderQueueTableRowHtml(row, { canCreateCall = true, canMessage = true, canCus = true, turnNumber = 0, isNext = false } = {}) {
  const p = row.profile;
  const primary = row.primaryReason;
  const isTf = row.isTelefonchy || row.vias?.includes('telefonchy');
  const rawPh = String(row.phone || '').trim();
  const isMasked = /[*•]/.test(rawPh);
  const rawDisplay = !rawPh ? 'شماره دریافت نشد' : isMasked ? rawPh : formatDisplayPhone(rawPh);
  const displayPhone = rawDisplay === '—' ? 'شماره دریافت نشد' : rawDisplay;
  const telHref = !isMasked && displayPhone !== 'شماره دریافت نشد' ? `tel:${displayPhone.replace(/[^+\d]/g, '')}` : '';
  const nextFlag = Boolean(isNext || turnNumber === 1);
  return `<tr data-op-row="${esc(row.phone)}" class="${nextFlag && turnNumber ? 'is-next-turn-row' : ''}">
    <td>
      <div class="toolbar gap-xs">
        ${turnNumber ? `<span class="op-turn-badge">${faNumber(turnNumber)}</span>` : ''}
        ${nextFlag && turnNumber ? '<span class="op-next-tag">بعدی</span>' : ''}
        <strong>${esc(row.name)}</strong>
      </div>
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
  const operatorKey = crmUi.queueOperator || 'all';
  const normSearch = normalizePersian(queueSearchQuery || '');
  const searchDigits = String(queueSearchQuery || '').replace(/\D+/g, '');

  // ساخت لیست فیلتر اپراتور با همان منطق تب تلفنچی
  const qOpCounts = new Map();
  for (const item of unified.items) {
    if (!item.callTarget) continue;
    const opKey = item.callTarget.operator || (item.callTarget.ext ? `داخلی ${item.callTarget.ext}` : 'داخلی نامشخص');
    qOpCounts.set(opKey, (qOpCounts.get(opKey) || 0) + 1);
  }
  const queueOperatorOptions = Array.from(qOpCounts.entries())
    .map(([operator, count]) => ({ operator, count }))
    .sort((a, b) => b.count - a.count || a.operator.localeCompare(b.operator, 'fa'));

  const urgentCount = unified.items.filter((it) =>
    (it.reasonKeys || []).some((k) => URGENT_QUEUE_BUCKETS.has(k))
  ).length;
  const todayCount = unified.items.filter((it) => Boolean(it.hasTodayTask)).length;
  const todayIso = toJalaliISO();
  const crmHandledToday = Object.keys(crmRepo.getData()?.dailyHandled?.[todayIso] || {}).length;
  const myNameNorm = normalizePersian(resolveUserDisplayName(state, sessionStore.getUser?.()));
  const myDoneToday = (state.calls || []).filter(
    (c) => c.date === todayIso && myNameNorm && normalizePersian(c.operator || '') === myNameNorm
  ).length;
  const todayTotalWork = todayCount + crmHandledToday;

  const visibleRows = unified.items.filter((item) => {
    const matchBucket = bucketKey === 'all' || item.reasonKeys.includes(bucketKey);
    const matchVia = viaKey === 'all' || item.vias.includes(viaKey);
    const itemOpKey = item.callTarget
      ? (item.callTarget.operator || (item.callTarget.ext ? `داخلی ${item.callTarget.ext}` : 'داخلی نامشخص'))
      : '';
    const matchOp = operatorKey === 'all' || itemOpKey === operatorKey;
    const matchFast =
      queueFastFilter === 'all'
        ? true
        : queueFastFilter === 'urgent'
          ? item.reasonKeys.some((k) => URGENT_QUEUE_BUCKETS.has(k))
          : Boolean(item.hasTodayTask);
    const matchSearch =
      !normSearch && !searchDigits
        ? true
        : normalizePersian(item.name || '').includes(normSearch) ||
          (searchDigits && String(item.phone || '').replace(/\D+/g, '').includes(searchDigits)) ||
          String(formatDisplayPhone(item.phone || '')).includes(queueSearchQuery.trim());
    return matchBucket && matchVia && matchOp && matchFast && matchSearch;
  });

  const activeRows = visibleRows.filter((item) => !item.orderDisabled);
  const otherRows = visibleRows.filter((item) => item.orderDisabled);
  const nextItem = activeRows[0] || null;
  const orderSummaryText = describeCallOrderSummary(unified.callOrder);

  const activeFilterCount =
    (bucketKey !== 'all' ? 1 : 0) +
    (viaKey !== 'all' ? 1 : 0) +
    (operatorKey !== 'all' ? 1 : 0);

  const pagedQueue = activeRows.slice(0, crmUi.queueLimit);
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
    <div class="crm-sticky-calls-head" role="region" aria-label="خلاصه عملکرد تماس امروز">
      <div class="crm-sch-item"><span>امروز</span><strong>${faNumber(todayTotalWork)}</strong></div>
      <div class="crm-sch-item is-ok"><span>انجام‌شده</span><strong>${faNumber(crmHandledToday)}</strong></div>
      <div class="crm-sch-item is-warn"><span>باقی‌مانده</span><strong id="op-queue-sticky-rem">${faNumber(todayCount)}</strong></div>
      <div class="crm-sch-item is-info"><span>ثبت‌شده من</span><strong>${faNumber(myDoneToday)}</strong></div>
    </div>
    <section class="panel">
      <div class="panel-header">
        <div class="min-w-0">
          <div class="toolbar gap-xs">
            <h3>📋 ${queueFastFilter === 'today' ? `کار امروز من: <span id="op-queue-total-count">${faNumber(activeRows.length)}</span> نفر` : `صف پیگیری: <span id="op-queue-total-count">${faNumber(activeRows.length)}</span> نفر (امروز: ${faNumber(unified.todayTaskCount || 0)})`}</h3>
            ${
              canViewAllCalls
                ? '<button type="button" class="btn btn-xs" id="crm-call-order-btn" aria-haspopup="dialog">⚙️ ترتیب تماس</button>'
                : ''
            }
          </div>
          <div class="crm-order-summary-bar small muted">
            <span id="crm-order-summary-text">${esc(orderSummaryText)}</span>
            <button type="button" class="crm-order-info-btn" id="crm-order-info-btn" aria-label="توضیح ترتیب تماس">ℹ️</button>
          </div>
        </div>
        ${renderViewToggleHtml('crm', viewMode)}
      </div>

      ${
        nextItem
          ? `<div class="crm-next-call-bar">
              <button type="button" class="btn btn-gold crm-next-call-btn" id="crm-next-call-btn" data-next-phone="${esc(nextItem.phone)}" data-next-name="${esc(nextItem.name || 'مشتری')}" data-next-topic="${esc(nextItem.primaryReason?.suggestedTopic || 'پیگیری سفارش و ارسال')}">
                📞 تماس با نفر بعدی: <span id="crm-next-call-name">${esc(nextItem.name || formatDisplayPhone(nextItem.phone))}</span>
              </button>
            </div>`
          : ''
      }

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
      ${
        queueOperatorOptions.length
          ? `<div class="mob-dropdown-bar">
              <label class="mob-dropdown-lbl" for="crm-queue-op-filter">📞 اپراتور:</label>
              <select class="select mob-dropdown-select" id="crm-queue-op-filter" aria-label="فیلتر اپراتور صف پیگیری">
                <option value="all" ${operatorKey === 'all' ? 'selected' : ''}>همه اپراتورها</option>
                ${queueOperatorOptions
                  .map(
                    (op) => `<option value="${esc(op.operator)}" ${operatorKey === op.operator ? 'selected' : ''}>${esc(op.operator)} (${faNumber(op.count)})</option>`
                  )
                  .join('')}
              </select>
            </div>`
          : ''
      }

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
                  .map((row, idx) =>
                    canCus
                      ? renderOperatorCardHtml(row, { canCreateCall, canMessage, openDetails: queueDetailsOpen, turnNumber: idx + 1, isNext: idx === 0 })
                      : renderCallOnlyQueueCardHtml(row, { canCreateCall, openDetails: queueDetailsOpen, turnNumber: idx + 1, isNext: idx === 0 })
                  )
                  .join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="data-table u-list-table">
                  <thead>
                    <tr>
                      <th>نوبت و مشتری</th>
                      <th>دلیل و منبع</th>
                      ${canCus ? '<th class="col-hide-sm">آخرین سفارش</th>' : ''}
                      <th>اقدام سریع</th>
                    </tr>
                  </thead>
                  <tbody id="crm-queue-container">
                    ${pagedQueue.map((row, idx) => renderQueueTableRowHtml(row, { canCreateCall, canMessage, canCus, turnNumber: idx + 1, isNext: idx === 0 })).join('')}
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
        total: activeRows.length,
        step: CONTACTS_QUEUE_PAGE_SIZE,
      })}
      ${
        otherRows.length
          ? `<details class="crm-other-queue-box mt-2">
              <summary class="btn btn-sm">بقیه (${faNumber(otherRows.length)}) — دسته‌های خاموش‌شده در ترتیب تماس</summary>
              <div class="u-card-grid op-cards-grid mt-2" id="crm-other-queue-container">
                ${otherRows
                  .slice(0, 30)
                  .map((row) =>
                    canCus
                      ? renderOperatorCardHtml(row, { canCreateCall, canMessage, openDetails: false })
                      : renderCallOnlyQueueCardHtml(row, { canCreateCall, openDetails: false })
                  )
                  .join('')}
              </div>
              ${otherRows.length > 30 ? `<p class="small muted mt-1">${faNumber(otherRows.length - 30)} مورد دیگر هم در فهرست «بقیه» هست.</p>` : ''}
            </details>`
          : ''
      }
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
    queueItems: activeRows,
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
    const regIds = new Set();
    let registeredCount = 0;
    for (const c of state.customers || []) {
      if (!c || c.archived) continue;
      const cid = String(c.id || '').trim();
      if (cid) {
        if (regIds.has(cid)) continue;
        regIds.add(cid);
      }
      registeredCount += 1;
    }
    const built = renderListTab(profiles, canEditCus, canExportCsv, canImportData, { registeredCount });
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
      callOrder: state?.settings?.callOrder,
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
    const regIds = new Set();
    let registeredCount = 0;
    for (const c of state.customers || []) {
      if (!c || c.archived) continue;
      const cid = String(c.id || '').trim();
      if (cid) {
        if (regIds.has(cid)) continue;
        regIds.add(cid);
      }
      registeredCount += 1;
    }
    const built = renderListTab(profiles, canEditCus, canExportCsv, canImportData, { registeredCount });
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
  const savedPins = effectiveMode === 'crm' ? loadCrmPinnedTabs(state) : [];
  const moreByKey = new Map(moreList.map((t) => [t.key, t]));
  const pinnedTabs = savedPins.map((k) => moreByKey.get(k)).filter(Boolean);
  const pinnedSet = new Set(pinnedTabs.map((t) => t.key));
  const unpinnedMoreList = moreList.filter((t) => !pinnedSet.has(t.key));
  const activeMore = unpinnedMoreList.find((t) => t.key === activeTab) || null;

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

  const pinnedDeskHtml = pinnedTabs
    .map((t) => `<button type="button" class="chip ${activeTab === t.key ? 'active' : ''}" data-ksub="${esc(t.key)}">${t.icon} ${esc(t.label)}</button>`)
    .join('');
  const pinnedMobHtml = pinnedTabs
    .map((t) => `<button type="button" class="mob-stab ${activeTab === t.key ? 'active' : ''}" data-mob-ksub="${esc(t.key)}">${esc(t.label)}</button>`)
    .join('');

  const primaryTabsHtml =
    effectiveMode === 'crm'
      ? `
        <div class="chip-bar desk-subtabs crm-tabs-scroll" id="cus-subtabs" role="tablist">
          <button type="button" class="chip ${activeTab === 'calls' ? 'active' : ''}" data-ksub="calls">صف من</button>
          ${canCus ? `<button type="button" class="chip ${activeTab === 'cards' || activeTab === 'list' ? 'active' : ''}" data-ksub="cards">مشتریان</button>` : ''}
          ${canCus ? `<button type="button" class="chip ${activeTab === 'funnel' ? 'active' : ''}" data-ksub="funnel">قیف فروش</button>` : ''}
          ${pinnedDeskHtml}
          ${moreList.length ? `<button type="button" class="chip ${activeMore ? 'active' : ''}" id="crm-desk-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>` : ''}
        </div>
        <div class="mob-subtabs-4 crm-tabs-scroll" role="tablist">
          <button type="button" class="mob-stab ${activeTab === 'calls' ? 'active' : ''}" data-mob-ksub="calls">صف من</button>
          ${canCus ? `<button type="button" class="mob-stab ${activeTab === 'cards' || activeTab === 'list' ? 'active' : ''}" data-mob-ksub="cards">مشتریان</button>` : ''}
          ${canCus ? `<button type="button" class="mob-stab ${activeTab === 'funnel' ? 'active' : ''}" data-mob-ksub="funnel">قیف فروش</button>` : ''}
          ${pinnedMobHtml}
          ${moreList.length ? `<button type="button" class="mob-stab ${activeMore ? 'active' : ''}" id="crm-mob-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>` : ''}
        </div>`
      : `
        <div class="chip-bar desk-subtabs crm-tabs-scroll" id="cus-subtabs" role="tablist">
          ${canCrm ? '<button type="button" class="chip" data-csub="queue">صف من</button>' : ''}
          <button type="button" class="chip ${activeTab === 'list' ? 'active' : ''}" data-csub="list">مشتریان</button>
          ${canCus ? `<button type="button" class="chip ${activeTab === 'funnel' ? 'active' : ''}" data-csub="funnel">قیف فروش</button>` : ''}
          <button type="button" class="chip ${activeMore ? 'active' : ''}" id="cus-desk-more-tabs">${activeMore ? esc(activeMore.label) : 'بیشتر'} ▾</button>
        </div>
        <div class="mob-subtabs-4 crm-tabs-scroll" role="tablist">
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

  // منوی بیشتر + سنجاق کردن و مرتب‌سازی تب‌های CRM مخصوص همین حساب
  const openMorePicker = () => {
    const attrName = effectiveMode === 'crm' ? 'data-crm-mpick' : 'data-cus-mpick';
    const isCrmMode = effectiveMode === 'crm';
    const renderSheet = (body, close) => {
      const pins = isCrmMode ? loadCrmPinnedTabs(state) : [];
      const pinSet = new Set(pins);
      body.innerHTML = `
        <div class="stack gap-sm">
          ${isCrmMode ? '<p class="small muted">هر بخشی را می‌خواهید سنجاق کنید تا کنار تب‌های بالای CRM بماند (مخصوص حساب شما).</p>' : ''}
          <div class="crm-more-pin-list">
            ${moreList
              .map((t) => {
                const pinned = pinSet.has(t.key);
                const pIdx = pins.indexOf(t.key);
                return `<div class="crm-mp-row${activeTab === t.key ? ' is-active' : ''}">
                  <button type="button" class="crm-mp-open" ${attrName}="${esc(t.key)}">
                    <span class="old-menu-ic" aria-hidden="true">${t.icon}</span>
                    <span>${esc(t.label)}</span>
                  </button>
                  ${
                    isCrmMode
                      ? `<div class="crm-mp-actions">
                          ${pinned && pIdx > 0 ? `<button type="button" class="btn btn-xs" data-crm-move="-1" data-crm-pin-key="${esc(t.key)}" aria-label="انتقال به جلو">↑</button>` : ''}
                          ${pinned && pIdx < pins.length - 1 ? `<button type="button" class="btn btn-xs" data-crm-move="1" data-crm-pin-key="${esc(t.key)}" aria-label="انتقال به عقب">↓</button>` : ''}
                          <button type="button" class="btn btn-xs ${pinned ? 'btn-gold' : ''}" data-crm-pin-toggle="${esc(t.key)}">${pinned ? '📌 سنجاق‌شده' : 'سنجاق'}</button>
                        </div>`
                      : ''
                  }
                </div>`;
              })
              .join('')}
          </div>
        </div>
      `;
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
      body.querySelectorAll('[data-crm-pin-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.crmPinToggle;
          const cur = loadCrmPinnedTabs(state);
          const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
          saveCrmPinnedTabs(next, state);
          renderSheet(body, close);
          rerender();
        });
      });
      body.querySelectorAll('[data-crm-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.crmPinKey;
          const dir = Number(btn.dataset.crmMove || 0);
          const cur = loadCrmPinnedTabs(state);
          const idx = cur.indexOf(key);
          const target = idx + dir;
          if (idx < 0 || target < 0 || target >= cur.length) return;
          [cur[idx], cur[target]] = [cur[target], cur[idx]];
          saveCrmPinnedTabs(cur, state);
          renderSheet(body, close);
          rerender();
        });
      });
    };
    openDialog({
      title: '💬 بخش‌های بیشتر CRM و سنجاق',
      bottomSheet: true,
      html: '<div id="crm-more-pin-host"></div>',
      onMount(body, close) {
        renderSheet(body, close);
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
    const bdayMsgBtn = e.target.closest('[data-bday-msg]');
    if (bdayMsgBtn) {
      e.stopPropagation();
      const canon = toCanonicalPhone(bdayMsgBtn.dataset.bdayMsg);
      const p = profiles.find((x) => x.phone === canon);
      if (p) ctx.actions.openMessageCenter({ phone: p.displayPhone, name: p.name, templateId: 'tpl_birthday' });
      return;
    }
    const addCusBtn = e.target.closest('[data-op-add-customer]');
    if (addCusBtn) {
      e.stopPropagation();
      openQuickCustomerFromTelefonchy(root, ctx, addCusBtn.dataset.opAddCustomer || '', rerender);
      return;
    }
    const explicitProfBtn = e.target.closest('button[data-open-profile], tr[data-open-profile]');
    if (explicitProfBtn && !e.target.closest('a, .oc-mini-btn')) {
      if (!canCus) return;
      ctx.actions.openCustomerProfile?.(explicitProfBtn.dataset.openProfile);
      return;
    }
    if (e.target.closest('button, a, summary, details.op-details-acc')) return;
    if (!canCus) return;
    const profEl = e.target.closest('[data-open-profile]');
    if (profEl) ctx.actions.openCustomerProfile?.(profEl.dataset.openProfile);
  });

  if (activeTab === 'calls' && crmListCtx) {
    root.querySelector('#crm-call-order-btn')?.addEventListener('click', async () => {
      const mod = await import('../ui/callOrderModal.js');
      mod.openCallOrderSettingsModal(ctx, {
        queueItems: crmListCtx.unified?.items || [],
        onSaved: rerender,
      });
    });
    root.querySelector('#crm-order-info-btn')?.addEventListener('click', () => {
      openDialog({
        title: 'ℹ️ ترتیب تماس چطور کار می‌کند؟',
        bottomSheet: true,
        html: `
          <div class="stack gap-sm small">
            <p>${esc(describeCallOrderSummary(crmListCtx.unified?.callOrder))}</p>
            <p>هر مشتری با چند دلیل فقط یک‌بار و در بالاترین اولویتش می‌آید. شماره‌ی نوبت (۱، ۲، ۳…) روی هر کارت مشخص است و بعد از ثبت گزارش، نفر بعدی بدون پرش صفحه جایگزین نفر ۱ می‌شود.</p>
            <p class="muted">مدیر یا کاربر دارای دسترسی همه‌ی تماس‌ها می‌تواند این ترتیب را از دکمه‌ی «⚙️ ترتیب تماس» عوض کند.</p>
          </div>
        `,
      });
    });
    root.querySelector('#crm-next-call-btn')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const phone = btn.dataset.nextPhone || '';
      const name = btn.dataset.nextName || 'مشتری';
      const topic = btn.dataset.nextTopic || 'پیگیری سفارش و ارسال';
      if (!phone) return;
      const displayPhone = formatDisplayPhone(phone);
      const telHref = displayPhone ? `tel:${displayPhone.replace(/[^+\d]/g, '')}` : '';
      const firstCard = root.querySelector('#crm-queue-container [data-op-phone], #crm-queue-container [data-op-row]');
      firstCard?.classList.add('is-next-turn');
      if (telHref) {
        const a = document.createElement('a');
        a.href = telHref;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      if (crmListCtx.canCreateCall) {
        openCallFormModal(ctx, { phone: displayPhone, name, topic });
      }
    });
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
      clearTimeout(queueSearchTimer);
      queueSearchTimer = setTimeout(() => {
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
            ${
              role?.isAdmin || hasPermission(role, 'admin.roles')
                ? `<details class="crm-today-cfg-box mt-1">
                    <summary class="btn btn-sm">🛠️ تنظیم دلایل «امروز» (مدیر)</summary>
                    <div class="crm-today-cfg-grid mt-1">
                      ${TODAY_REASON_OPTIONS.map((opt) => {
                        const checked = getTodayReasonSettings().includes(opt.key);
                        return `<label class="crm-tcfg-item small">
                          <input type="checkbox" data-today-rsn="${esc(opt.key)}" ${checked ? 'checked' : ''} />
                          <span>${esc(opt.label)}</span>
                        </label>`;
                      }).join('')}
                    </div>
                    <div class="toolbar mt-1 gap-xs">
                      <button type="button" class="btn btn-sm btn-primary" id="crm-tcfg-save">ذخیره دلایل امروز</button>
                      <button type="button" class="btn btn-sm" id="crm-tcfg-reset">بازگشت به پیش‌فرض</button>
                    </div>
                  </details>`
                : ''
            }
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
          body.querySelector('#crm-tcfg-save')?.addEventListener('click', () => {
            const keys = Array.from(body.querySelectorAll('[data-today-rsn]:checked')).map((el) => el.dataset.todayRsn);
            saveTodayReasonSettings(keys);
            showToast('دلایل نمایش در «امروز» ذخیره شد.', 'ok');
            close();
            rerender();
          });
          body.querySelector('#crm-tcfg-reset')?.addEventListener('click', () => {
            resetTodayReasonSettings();
            showToast('دلایل «امروز» به پیش‌فرض برگشت.', 'info');
            close();
            rerender();
          });
          body.querySelector('#crm-bs-reset')?.addEventListener('click', () => {
            crmUi.queueBucket = 'all';
            crmUi.queueVia = 'all';
            crmUi.queueOperator = 'all';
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
    root.querySelector('#crm-queue-op-filter')?.addEventListener('change', (e) => {
      crmUi.queueOperator = e.target.value || 'all';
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
    const syncTurnBadges = () => {
      if (!queueBox) return;
      const cards = Array.from(queueBox.querySelectorAll('[data-op-phone], [data-op-row]'));
      cards.forEach((el, idx) => {
        const isFirst = idx === 0;
        el.classList.toggle('is-next-turn', isFirst && el.matches('[data-op-phone]'));
        el.classList.toggle('is-next-turn-row', isFirst && el.matches('tr[data-op-row]'));
        const badge = el.querySelector('.op-turn-badge');
        if (badge) {
          badge.textContent = faNumber(idx + 1);
          badge.setAttribute('aria-label', `نوبت ${faNumber(idx + 1)}`);
        }
        const existingTag = el.querySelector('.op-next-tag');
        if (isFirst && !existingTag && badge) {
          badge.insertAdjacentHTML('afterend', '<span class="op-next-tag">بعدی</span>');
        } else if (!isFirst && existingTag) {
          existingTag.remove();
        }
      });
      const nextBtn = root.querySelector('#crm-next-call-btn');
      const firstEl = cards[0] || null;
      if (nextBtn) {
        if (!firstEl) {
          nextBtn.closest('.crm-next-call-bar')?.remove();
        } else {
          const nextPhone = firstEl.dataset.opPhone || firstEl.dataset.opRow || '';
          const nextNameEl = firstEl.querySelector('.op-card-name, strong');
          const nextName = nextNameEl?.textContent?.trim() || formatDisplayPhone(nextPhone);
          const logBtn = firstEl.querySelector('[data-q-log]');
          nextBtn.dataset.nextPhone = nextPhone;
          nextBtn.dataset.nextName = nextName;
          nextBtn.dataset.nextTopic = logBtn?.dataset?.qTopic || 'پیگیری سفارش و ارسال';
          const nameSpan = root.querySelector('#crm-next-call-name');
          if (nameSpan) nameSpan.textContent = nextName;
        }
      }
    };
    if (queueBox) {
      bindOperatorCardEvents(queueBox, ctx, {
        profilesByPhone: crmListCtx.profilesByPhone,
        onChanged: rerender,
        onRowRemoved: () => {
          syncTurnBadges();
          const totalEl = root.querySelector('#op-queue-total-count');
          if (totalEl) {
            const left = queueBox.querySelectorAll('[data-op-phone], [data-op-row]').length;
            totalEl.textContent = faNumber(left);
          }
          ctx.actions.refreshHeaderBadges?.();
        },
      });
    }
    const otherBox = root.querySelector('#crm-other-queue-container');
    if (otherBox) {
      bindOperatorCardEvents(otherBox, ctx, {
        profilesByPhone: crmListCtx.profilesByPhone,
        onChanged: rerender,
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
      onAppendSlice: (slice, offset) => {
        if (!queueBox) return;
        const startIdx = Number(offset) >= 0 ? Number(offset) : queueBox.querySelectorAll('[data-op-phone], [data-op-row]').length;
        const htmlSlice =
          crmListCtx.viewMode === 'c'
            ? slice
                .map((row, idx) =>
                  crmListCtx.canCus
                    ? renderOperatorCardHtml(row, {
                        canCreateCall: crmListCtx.canCreateCall,
                        canMessage: crmListCtx.canMessage,
                        openDetails: queueDetailsOpen,
                        turnNumber: startIdx + idx + 1,
                        isNext: startIdx + idx === 0,
                      })
                    : renderCallOnlyQueueCardHtml(row, {
                        canCreateCall: crmListCtx.canCreateCall,
                        openDetails: queueDetailsOpen,
                        turnNumber: startIdx + idx + 1,
                        isNext: startIdx + idx === 0,
                      })
                )
                .join('')
            : slice
                .map((row, idx) =>
                  renderQueueTableRowHtml(row, {
                    canCreateCall: crmListCtx.canCreateCall,
                    canMessage: crmListCtx.canMessage,
                    canCus: crmListCtx.canCus,
                    turnNumber: startIdx + idx + 1,
                    isNext: startIdx + idx === 0,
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
