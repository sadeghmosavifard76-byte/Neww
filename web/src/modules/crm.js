/**
 * ماژول «CRM (عملیات روزانه اپراتور، صف تماس ۸گانه، سلیقه‌ها، کارت‌های CRM و ایمپورت ۱۸ ستونی)»
 *
 * پیاده‌سازی دقیق بخش‌های ۶، ۸، ۹، ۱۱ و ۱۴:
 * - ۶ زیرتب: 📞 تماس‌ها · 🎨 سلیقه‌ها · 📇 مشتریان CRM · 📊 آمار تولد و تماس · 💰 اثر تماس‌ها بر فروش · ⬆️ ایمپورت
 * - میز کار اپراتور با ساخت خودکار صف تماس روزانه در ۸ دسته دقیق
 * - فرم ثبت تماس با جستجوی زنده مشتری، نمایش سابقه، ساخت خودکار یادآوری و ویرایش هم‌زمان سلیقه
 */

import { esc, cleanText, uid, safeUrl, hasPermission, sessionStore } from '../core/security.js';
import '../core/accountingEngine.js';
import { parseNumericInput } from '../ui/numericInput.js';
import {
  faNumber,
  formatCodeFa,
  formatToman,
  normalizePersian,
  toJalaliISO,
  displayJalali,
} from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  collectTasteAnalytics,
  splitTasteValues,
  toCanonicalPhone,
  formatDisplayPhone,
  addDaysToJalali,
  markQueueCustomerHandled,
  exportCrm18Csv,
  downloadCrmEmptyTemplate,
  mapRowsToCrmImport,
  commitCrmImport,
  CALL_TOPICS,
  CALL_RESULTS,
  TASTE_FIELDS,
} from '../core/crmEngine.js';
import { readSpreadsheetFile, mapRowsToPbxCalls } from '../services/xlsxService.js';
import {
  getCachedCallAnalyticsBundle,
  renderCallAnalyticsDashboardHtml,
  bindCallAnalyticsDashboardEvents,
} from '../core/crmAnalytics.js';
import { isPrivateAccessAllowed } from './customers.js';
import { attachJalaliPickers } from '../ui/jalaliPicker.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
  renderDetailsSummaryHtml,
  renderBulkDetailsBarHtml,
  bindBulkDetailsBarEvents,
} from '../ui/listCards.js';
import {
  findProfilesByPhoneOrQuery,
  renderCallerPreviewCardHtml,
  bindCallerPreviewEvents,
} from './phoneLookup.js';
import {
  SEARCH_DEBOUNCE_MS,
  createDebouncer,
  renderLoadMoreFooter,
  bindProgressiveList,
} from '../ui/lazyList.js';
import { bindTelefonchyTabEvents, TELEFONCHY_PAGE_SIZE } from './crmTelefonchyTab.js';
import { showUndoOutcomeToast } from '../ui/operatorCard.js';

export const CRM_PAGE_SIZE = 40;
let crmCardsSearchTimer = null;
let crmCardsDetailsOpen = false;

export const crmUi = {
  subTab: 'calls', // 'calls' | 'telefonchy' | 'tastes' | 'cards' | 'stats' | 'sales_impact' | 'import' | 'club' | 'birthdays' | 'notes'
  queueBucket: 'all',
  queueVia: 'all',
  queueLimit: CRM_PAGE_SIZE,
  callsLimit: CRM_PAGE_SIZE,
  tastesLimit: CRM_PAGE_SIZE,
  cardsLimit: CRM_PAGE_SIZE,
  tasteField: 'favProduct',
  tasteSelectedVal: '',
  tasteOnlyWithout: false,
  cardFilter: 'all', // 'all' | 'has_taste' | 'has_note' | 'no_answer' | 'next_call' | 'feedback' | 'bought' | 'bday_month'
  cardQuery: '',
  importDrafts: [],
  callRange: { preset: '30d', from: '', to: '' },
  tf: { direction: 'all', operator: 'all', search: '', limit: TELEFONCHY_PAGE_SIZE },
};

export const QUEUE_GROUPS = [
  {
    key: 'urgent',
    label: '🔥 فوری',
    buckets: [
      { key: 'promise_overdue', label: '🤝 وعده موعدرسیده', tone: 'bad' },
      { key: 'promise_today', label: '🤝 وعده امروز', tone: 'warn' },
      { key: 'unanswered_msg', label: '💬 پیام بی‌جواب', tone: 'bad' },
      { key: 'pbx_missed', label: '📵 از دست رفته', tone: 'bad' },
      { key: 'reminder', label: '🔔 یادآوری', tone: 'warn' },
      { key: 'unshipped', label: '📦 ارسال‌نشده', tone: 'info' },
    ],
  },
  {
    key: 'occasion',
    label: '🎂 مناسبتی',
    buckets: [
      { key: 'birthday', label: '🎂 تولد', tone: 'gold' },
      { key: 'post_purchase', label: '✨ پس از خرید', tone: 'ok' },
      { key: 'feedback', label: '💡 پیشنهاد و انتقاد', tone: 'info' },
    ],
  },
  {
    key: 'sales',
    label: '💰 فروش',
    buckets: [
      { key: 'balance_due', label: '💳 بیعانه / مانده', tone: 'warn' },
      { key: 'retry', label: '🔁 تلاش مجدد', tone: 'warn' },
      { key: 'lapsed', label: '🕰️ مشتری قدیمی', tone: 'warn' },
      { key: 'churn', label: '⚠️ ریزش', tone: 'bad' },
      { key: 'lead', label: '🎯 سرنخ', tone: 'gold' },
    ],
  },
];

export function setCrmInitialState(subTab = 'calls', queueBucket = 'all') {
  crmUi.subTab = subTab;
  crmUi.queueBucket = queueBucket;
}

function resultTone(res) {
  if (res === 'بی‌پاسخ' || res === 'عدم پاسخ') return 'bad';
  if (res === 'نیاز به پیگیری' || res === 'درخواست پیگیری مجدد') return 'warn';
  return 'ok';
}

let cachedCrmContactsMod = null;
let pendingCrmContactsLoad = null;

export function setCrmContactsModule(mod) {
  if (mod && typeof mod.renderContactsView === 'function') cachedCrmContactsMod = mod;
}

export function renderCrmHeaderKebabHtml(role = {}) {
  const canCus =
    role.isAdmin ||
    role.permissions?.includes('*') ||
    role.permissions?.includes('customers.view');
  const canExport =
    canCus &&
    (role.isAdmin ||
      role.permissions?.includes('*') ||
      role.permissions?.includes('crm.export_csv') ||
      role.permissions?.includes('crm.view'));
  const canDlTpl =
    canCus &&
    (role.isAdmin ||
      role.permissions?.includes('*') ||
      role.permissions?.includes('crm.download_template') ||
      role.permissions?.includes('crm.view'));
  return `
    <div class="mob-kebab-menu" id="crm-kebab-menu">
      <button type="button" class="btn btn-sm" id="crm-single-msg-btn">✉️ پیام تکی</button>
      <button type="button" class="btn btn-gold btn-sm" id="crm-bulk-msg-btn">📨 پیام انبوه</button>
      <button type="button" class="btn btn-sm" id="crm-support-btn">🎧 پشتیبانی</button>
      ${canExport ? '<button type="button" class="btn btn-sm" id="crm-exp-18">⬇️ خروجی CRM (۱۸ ستون)</button>' : ''}
      ${canDlTpl ? '<button type="button" class="btn btn-sm" id="crm-dl-tpl18">📄 نمونه فایل CRM</button>' : ''}
    </div>
  `;
}

export function renderCrmView(root, ctx) {
  const role = ctx.store.getRoleState();
  const canCrm = Boolean(role?.isAdmin) || hasPermission(role, 'crm.view');
  if (!canCrm) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به میز کار CRM و تماس‌ها محدود است</strong>
        <p class="small muted">دسترسی مشاهده‌ی تماس‌ها برای کاربر فعلی فعال نیست.</p>
      </section>
    `;
    return;
  }
  const initialTab = crmUi.subTab || 'calls';
  if (cachedCrmContactsMod?.renderContactsView) {
    cachedCrmContactsMod.renderContactsView(root, ctx, { mode: 'crm', initialTab });
    return;
  }
  pendingCrmContactsLoad = pendingCrmContactsLoad || import('./contacts.js');
  pendingCrmContactsLoad.then((mod) => {
    cachedCrmContactsMod = mod;
    mod.renderContactsView(root, ctx, { mode: 'crm', initialTab });
  });
}

export function renderRecentCallCardHtml(c, { canCus = true } = {}) {
  const isTf = c?.via === 'telefonchy' || String(c?.topic || '').includes('تلفنچی');
  const rawPh = String(c?.phone || '').trim();
  const isMasked = /[*•]/.test(rawPh);
  const displayPh = !rawPh ? 'شماره دریافت نشد' : isMasked ? rawPh : formatDisplayPhone(rawPh);
  const safePh = displayPh === '—' ? 'شماره دریافت نشد' : displayPh;
  const rawName = String(c?.customerName || '').trim();
  const isUnknown = !rawName || rawName === 'شماره ناشناس' || rawName === 'ناشناس' || rawName === 'مخاطب خط تلفن';
  const titleHtml = isUnknown
    ? rawPh
      ? `ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(safePh)}</bdi>`
      : 'ناشناس · شماره دریافت نشد'
    : esc(rawName);
  return `
    <article class="order-card">
      <div class="order-card-top">
        <div>
          <strong>${c.direction === 'inbound' ? '📲' : '📞'} ${titleHtml}</strong>
          <div class="small muted"><bdi dir="ltr" class="bidi-phone">${esc(safePh)}</bdi> · اپراتور: ${esc(c.operator)} · ${displayJalali(c.date)} ${esc(c.time || '')}</div>
        </div>
        <div class="toolbar gap-xs">
          ${isTf ? '<span class="pill pill-info">📞 ورودی تلفنچی</span>' : ''}
          <span class="pill pill-${esc(resultTone(c.result))}">${esc(c.result || '—')}</span>
        </div>
      </div>
      <div class="small"><strong>${esc(c.topic)}:</strong> ${esc(c.summary || 'بدون توضیح')}</div>
      ${
        canCus
          ? `<div class="order-actions">
              <button type="button" class="btn btn-sm" data-open-profile="${esc(toCanonicalPhone(c.phone))}">باز کردن پروفایل</button>
            </div>`
          : ''
      }
    </article>`;
}

export function renderTasteCardHtml(p) {
  return `
    <article class="order-card clickable-card" data-open-profile="${esc(p.phone)}">
      <div class="order-card-top">
        <strong>${esc(p.name)}</strong>
        <span class="small muted ltr">${esc(p.displayPhone)}</span>
      </div>
      <div class="small">
        ${p.taste.favProduct ? `<div>❤️ علاقه: ${esc(p.taste.favProduct)}</div>` : ''}
        ${p.taste.color ? `<div>🎨 رنگ: ${esc(p.taste.color)}</div>` : ''}
        ${p.taste.excludes ? `<div class="pill pill-bad mt-1">🚫 حذفی: ${esc(p.taste.excludes)}</div>` : ''}
        ${!p.hasTaste ? '<span class="muted">سلیقه‌ای ثبت نشده — کلیک برای تکمیل</span>' : ''}
      </div>
    </article>`;
}

export function renderTastesTab(profiles, tasteStats) {
  const chips = tasteStats.byField[crmUi.tasteField]?.top24Chips || [];
  let matching = profiles;
  if (crmUi.tasteOnlyWithout) {
    matching = profiles.filter((p) => p.isBuyer && !p.hasTaste);
  } else if (crmUi.tasteSelectedVal) {
    matching = profiles.filter((p) =>
      splitTasteValues(p.taste[crmUi.tasteField], crmUi.tasteField === 'excludes').includes(crmUi.tasteSelectedVal)
    );
  } else {
    matching = profiles.filter((p) => p.hasTaste);
  }
  const pagedTastes = matching.slice(0, crmUi.tastesLimit);

  const html = `
    <section class="kpi-grid">
      <button type="button" class="kpi-card ok" id="tst-with-btn">
        <span class="kpi-label">🎨 مشتری با سلیقه‌ی ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(tasteStats.withTasteCount)} نفر</strong>
        <span class="kpi-sub">کلیک برای نمایش</span>
      </button>
      <button type="button" class="kpi-card warn" id="tst-without-btn">
        <span class="kpi-label">⚠️ خریدار بدون سلیقه</span>
        <strong class="kpi-value">${faNumber(tasteStats.buyerWithoutTasteCount)} نفر</strong>
        <span class="kpi-sub">کلیک برای فیلتر و تکمیل سلیقه</span>
      </button>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🎨 تحلیل و فیلتر سلیقه‌های مشتریان</h3>
        <select class="select w-date" id="tst-field-sel">
          ${TASTE_FIELDS.map(
            (f) => `<option value="${esc(f.key)}" ${crmUi.tasteField === f.key ? 'selected' : ''}>${esc(f.label)}</option>`
          ).join('')}
        </select>
      </div>

      <div class="mob-dropdown-bar">
        <label class="mob-dropdown-lbl" for="crm-taste-val-select">🎨 مقدار سلیقه:</label>
        <select class="select mob-dropdown-select" id="crm-taste-val-select" aria-label="انتخاب مقدار سلیقه">
          <option value="" ${!crmUi.tasteSelectedVal && !crmUi.tasteOnlyWithout ? 'selected' : ''}>همه مقادیر</option>
          ${chips
            .map(
              (ch) => `<option value="${esc(ch.val)}" ${crmUi.tasteSelectedVal === ch.val && !crmUi.tasteOnlyWithout ? 'selected' : ''}>${esc(ch.val)} (${faNumber(ch.count)})</option>`
            )
            .join('')}
        </select>
      </div>

      <div class="scroll-fade-wrap desk-only-chips">
        <div class="chip-bar mob-scroll-chips scroll-fade-x">
          <button type="button" class="chip ${!crmUi.tasteSelectedVal && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="">همه مقادیر</button>
          ${chips
            .map(
              (ch) => `<button type="button" class="chip ${crmUi.tasteSelectedVal === ch.val && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="${esc(ch.val)}">
                ${esc(ch.val)} (${faNumber(ch.count)})
              </button>`
            )
            .join('')}
        </div>
      </div>

      <div class="card-grid" id="crm-tastes-container">
        ${
          pagedTastes.length
            ? pagedTastes.map(renderTasteCardHtml).join('')
            : '<div class="empty-state"><strong>موردی یافت نشد.</strong></div>'
        }
      </div>
      ${renderLoadMoreFooter({
        buttonId: 'crm-tastes-more',
        shown: pagedTastes.length,
        total: matching.length,
        step: CRM_PAGE_SIZE,
      })}
    </section>
  `;
  return { html, tasteItems: matching, tasteShown: pagedTastes.length };
}

export function renderCrmCardHtml(p, opts = {}) {
  const hasDetails = Boolean(p.taste.budget || p.feedback || p.expertNotes[0]);
  const openDetails = Boolean(opts.openDetails);
  return renderEntityCard({
    tone: p.hasNoAnswerNote ? 'bad' : p.totalRemaining > 0 ? 'warn' : p.isBuyer ? 'ok' : 'info',
    classes: 'clickable-card',
    attrs: `data-open-profile="${esc(p.phone)}"`,
    codeHtml: `<span class="u-code-pill">#${formatCodeFa(p.code)}</span>`,
    titleHtml: esc(p.name),
    statusHtml: p.hasNoAnswerNote
      ? '<span class="pill pill-bad">جواب نداده</span>'
      : p.totalRemaining > 0
        ? `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(p.totalRemaining)}</span>`
        : '',
    metaItems: [
      `<span class="ltr mono">${esc(p.displayPhone)}</span>`,
      p.city ? `<span>📍 ${esc(p.city)}</span>` : '',
    ],
    highlightHtml: p.taste.favProduct
      ? `<span>❤️ ${esc(p.taste.favProduct)}${p.taste.color ? ` (${esc(p.taste.color)})` : ''}</span>`
      : '',
    bodyHtml: hasDetails
      ? `<details class="op-details-acc"${openDetails ? ' open' : ''}>
          ${renderDetailsSummaryHtml('نمایش جزئیات ▾', 'بستن جزئیات ▴')}
          <div class="op-details-body small">
            ${p.taste.budget ? `<div>💰 بودجه: ${esc(p.taste.budget)}</div>` : ''}
            ${p.feedback ? `<div>💬 نظر: ${esc(p.feedback)}</div>` : ''}
            ${p.expertNotes[0] ? `<div class="muted">📝 ${esc(p.expertNotes[0].text)}</div>` : ''}
          </div>
        </details>`
      : '',
  });
}

export function renderCrmTableRowHtml(p) {
  return `<tr class="clickable-row" data-open-profile="${esc(p.phone)}">
    <td>
      <strong class="u-code-pill">#${formatCodeFa(p.code)}</strong>
      <strong>${esc(p.name)}</strong>
      <div class="small muted ltr">${esc(p.displayPhone)} · ${esc(p.city || '—')}</div>
    </td>
    <td class="col-hide-sm small">
      ${p.taste.favProduct ? `❤️ ${esc(p.taste.favProduct)}` : '—'}
      ${p.taste.budget ? `<div class="muted">💰 ${esc(p.taste.budget)}</div>` : ''}
    </td>
    <td class="small">
      ${p.hasNoAnswerNote ? '<span class="pill pill-bad">جواب نداده</span> ' : ''}
      ${p.totalRemaining > 0 ? `<span class="pill pill-bad pay-rem-pill">مانده: ${formatToman(p.totalRemaining)}</span> ` : ''}
      <div class="muted">${esc(p.expertNotes[0]?.text || p.feedback || '—')}</div>
    </td>
  </tr>`;
}

export function renderCrmCardsTab(profiles, role) {
  const curMonth = toJalaliISO().slice(5, 7);
  const curMonthPrefix = `${curMonth}/`;
  const filters = [
    { key: 'all', label: 'همه', test: () => true },
    { key: 'has_taste', label: 'دارای سلیقه', test: (p) => p.hasTaste },
    { key: 'has_note', label: 'یادداشت اپراتور', test: (p) => p.expertNotes.length > 0 || Boolean(p.note) },
    { key: 'no_answer', label: 'جواب نداده', test: (p) => p.hasNoAnswerNote },
    { key: 'next_call', label: 'تماس بعدی', test: (p) => Boolean(p.nextCall) || p.openReminders.length > 0 },
    { key: 'feedback', label: 'پیشنهاد و انتقاد', test: (p) => Boolean(p.feedback) },
    { key: 'bought', label: 'قبلاً خرید کرده', test: (p) => p.isBuyer },
    { key: 'bday_month', label: 'تولد این ماه', test: (p) => p.birthday.mmdd.startsWith(curMonthPrefix) },
  ];

  const q = normalizePersian(crmUi.cardQuery);
  const filterCounts = {
    all: profiles.length,
    has_taste: 0,
    has_note: 0,
    no_answer: 0,
    next_call: 0,
    feedback: 0,
    bought: 0,
    bday_month: 0,
  };
  const visible = [];
  const activeKey = crmUi.cardFilter;
  for (let i = 0; i < profiles.length; i += 1) {
    const p = profiles[i];
    const isHasTaste = p.hasTaste;
    const isHasNote = p.expertNotes.length > 0 || Boolean(p.note);
    const isNoAnswer = p.hasNoAnswerNote;
    const isNextCall = Boolean(p.nextCall) || p.openReminders.length > 0;
    const isFeedback = Boolean(p.feedback);
    const isBought = p.isBuyer;
    const isBdayMonth = p.birthday.mmdd.startsWith(curMonthPrefix);

    if (isHasTaste) filterCounts.has_taste += 1;
    if (isHasNote) filterCounts.has_note += 1;
    if (isNoAnswer) filterCounts.no_answer += 1;
    if (isNextCall) filterCounts.next_call += 1;
    if (isFeedback) filterCounts.feedback += 1;
    if (isBought) filterCounts.bought += 1;
    if (isBdayMonth) filterCounts.bday_month += 1;

    let matchFilter = true;
    if (activeKey === 'has_taste') matchFilter = isHasTaste;
    else if (activeKey === 'has_note') matchFilter = isHasNote;
    else if (activeKey === 'no_answer') matchFilter = isNoAnswer;
    else if (activeKey === 'next_call') matchFilter = isNextCall;
    else if (activeKey === 'feedback') matchFilter = isFeedback;
    else if (activeKey === 'bought') matchFilter = isBought;
    else if (activeKey === 'bday_month') matchFilter = isBdayMonth;

    if (!matchFilter) continue;
    if (q) {
      const hay =
        p._crmCardHay !== undefined
          ? p._crmCardHay
          : normalizePersian(
              `${p.name} ${p.displayPhone} ${p.city} ${Object.values(p.taste).join(' ')} ${p.note} ${p.feedback} ${p.expertNotes
                .map((n) => n.text)
                .join(' ')}`
            );
      if (!hay.includes(q)) continue;
    }
    visible.push(p);
  }

  const viewMode = getSavedViewMode('crm', 'c');
  const pagedCards = visible.slice(0, crmUi.cardsLimit);
  const activeFilterMeta = filters.find((f) => f.key === crmUi.cardFilter) || filters[0];
  const hasExpandableCards = pagedCards.some((p) => Boolean(p.taste.budget || p.feedback || p.expertNotes[0]));

  const html = `
    <section class="panel">
      <div class="panel-header">
        <h3>📇 کارت‌های مشتریان CRM (${visible.length > pagedCards.length ? `${faNumber(pagedCards.length)} از ${faNumber(visible.length)}` : faNumber(visible.length)})</h3>
        <div class="toolbar">
          ${renderViewToggleHtml('crm', viewMode)}
        </div>
      </div>

      <div class="crm-search-filter-row">
        <input
          type="search"
          class="input"
          id="crm-cards-search"
          placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"
          value="${esc(crmUi.cardQuery)}"
        />
        <details class="crm-filter-panel"${crmUi.cardFilter !== 'all' ? ' open' : ''}>
          <summary class="btn btn-sm crm-filter-toggle">
            <span>⚙️ فیلترها${crmUi.cardFilter !== 'all' ? ' (۱)' : ''}</span>
          </summary>
          <div class="crm-filter-grid" role="group" aria-label="فیلترهای کارت مشتریان">
            ${filters
              .map((f) => {
                const cnt = filterCounts[f.key] || 0;
                return `<button type="button" class="chip ${crmUi.cardFilter === f.key ? 'active' : ''}" data-cflt="${esc(f.key)}">
                  ${esc(f.label)} (${faNumber(cnt)})
                </button>`;
              })
              .join('')}
          </div>
        </details>
      </div>

      ${
        crmUi.cardFilter !== 'all'
          ? `<div class="crm-active-filter-bar" role="status">
              <span class="chip active">فیلتر فعال: ${esc(activeFilterMeta.label)} (${faNumber(filterCounts[activeFilterMeta.key] || 0)})</span>
              <button type="button" class="btn btn-sm" data-cflt="all">× نمایش همه</button>
            </div>`
          : ''
      }

      ${
        pagedCards.length
          ? viewMode === 'c'
            ? `${hasExpandableCards ? renderBulkDetailsBarHtml('crm-cards', { label: 'جزئیات زیر کارت‌ها', allOpen: crmCardsDetailsOpen }) : ''}
              <div class="u-card-grid" id="crm-cards-container">
                ${pagedCards.map((p) => renderCrmCardHtml(p, { openDetails: crmCardsDetailsOpen })).join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="data-table u-list-table">
                  <thead>
                    <tr>
                      <th>مشتری</th>
                      <th class="col-hide-sm">سلیقه / بودجه</th>
                      <th>یادداشت و وضعیت</th>
                    </tr>
                  </thead>
                  <tbody id="crm-cards-container">
                    ${pagedCards.map(renderCrmTableRowHtml).join('')}
                  </tbody>
                </table>
              </div>`
          : '<div class="empty-state"><strong>کارتی در این فیلتر یافت نشد.</strong></div>'
      }
      ${
        visible.length > pagedCards.length
          ? `<div class="toolbar justify-center mt-2" data-lazy-footer="crm-cards-more">
              <button type="button" class="btn btn-sm" id="crm-cards-more" data-lazy-more="1">نمایش ${faNumber(Math.min(CRM_PAGE_SIZE, visible.length - pagedCards.length))} تای بعدی (${faNumber(pagedCards.length)} از ${faNumber(visible.length)})</button>
            </div>`
          : ''
      }
    </section>
  `;
  return { html, cardItems: visible, cardShown: pagedCards.length, viewMode };
}

export function renderBirthdayAndCallStatsTab(profiles, calls, analyticsBundle) {
  const bdaysMonth = profiles.filter((p) => p.daysToBirthday !== null && p.daysToBirthday <= 30);
  const bdayCalled = bdaysMonth.filter((p) => p.birthdayCalledRecently).length;
  const resMap = new Map();
  for (const c of calls) resMap.set(c.result || 'سایر', (resMap.get(c.result || 'سایر') || 0) + 1);
  const resBars = Array.from(resMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} تماس` }));

  return `
    <section class="kpi-grid">
      <div class="kpi-card gold-bar"><span class="kpi-label">تولدهای ۳۰ روز آینده</span><strong class="kpi-value">${faNumber(bdaysMonth.length)}</strong></div>
      <div class="kpi-card ok"><span class="kpi-label">تماس تبریک انجام‌شده</span><strong class="kpi-value">${faNumber(bdayCalled)}</strong></div>
      <div class="kpi-card info"><span class="kpi-label">کل گزارش‌های تماس بازه</span><strong class="kpi-value">${faNumber(calls.length)}</strong></div>
    </section>
    ${renderCallAnalyticsDashboardHtml({ ...analyticsBundle, mode: 'full' })}
    <section class="panel">
      <h3>📊 توزیع نتایج تماس‌های بازه</h3>
      ${renderBarList(resBars, 'ok')}
    </section>
  `;
}

export function renderSalesImpactTab(profiles, analyticsBundle) {
  let calledBuyers = 0;
  let attributedRevenue = 0;
  const rows = [];

  for (const p of profiles) {
    if (!p.calls.length || !p.isBuyer) continue;
    calledBuyers += 1;
    attributedRevenue += p.netSales;
    rows.push({ label: `${p.name} (${faNumber(p.calls.length)} تماس)`, value: p.netSales, display: formatToman(p.netSales) });
  }
  rows.sort((a, b) => b.value - a.value);

  return `
    ${renderCallAnalyticsDashboardHtml({ ...analyticsBundle, mode: 'impact_only' })}
    <section class="kpi-grid">
      <div class="kpi-card ok"><span class="kpi-label">کل مشتریان خریدار با سابقه تماس CRM</span><strong class="kpi-value">${faNumber(calledBuyers)} نفر</strong></div>
      <div class="kpi-card gold-bar"><span class="kpi-label">مجموع فروش خالص مشتریان پیگیری‌شده</span><strong class="kpi-value">${formatToman(attributedRevenue)}</strong></div>
    </section>
    <section class="panel">
      <h3>💰 بیشترین فروش در میان مشتریان پیگیری‌شده</h3>
      ${renderBarList(rows.slice(0, 10), 'ok')}
    </section>
  `;
}

export function renderImportTab() {
  return `
    <div class="two-col">
      <section class="panel">
        <h3>⬆️ ایمپورت ۱۸ ستونی مشتریان CRM (ادغام غیرمخرب)</h3>
        <p class="small muted">
          سرستون‌های فارسی (نام، تلفن/موبایل، تولد، شهر، نحوه آشنایی، محصول علاقه، سبک، رنگ، معیار، دلیل، بودجه، حذفی‌ها، تماس بعدی، پیشنهاد/انتقاد، یادداشت کارشناس) خودکار تشخیص داده می‌شوند. اطلاعات قبلی پاک نمی‌شود و یادداشت‌های تکراری (۲۲ نویسه اول) ادغام می‌شوند.
        </p>
        <div class="toolbar">
          <label class="btn btn-primary btn-sm">
            📂 انتخاب فایل اکسل (.xlsx / .csv)
            <input type="file" id="crm-imp18-file" accept=".xlsx,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-sm" id="crm-imp18-tpl">📄 دانلود نمونه ۱۸ ستونی</button>
        </div>

        ${
          crmUi.importDrafts.length
            ? `<div class="stack mt-2">
                <div class="toolbar justify-between">
                  <strong>پیش‌نمایش پیش از ثبت: ${faNumber(crmUi.importDrafts.length)} ردیف معتبر</strong>
                  <button type="button" class="btn btn-gold btn-sm" id="crm-imp18-commit">✅ تأیید و ادغام در CRM</button>
                </div>
                <div class="scroll-y-md stack">
                  ${crmUi.importDrafts
                    .slice(0, 40)
                    .map(
                      (d) => `
                    <div class="item-check-row small">
                      <strong>${esc(d.name || 'بدون نام')}</strong> · <span class="mono">${esc(d.displayPhone)}</span> · ${esc(d.city || '—')}
                      ${d.taste.favProduct ? ` · ❤️ ${esc(d.taste.favProduct)}` : ''}
                      ${d.note ? `<div class="muted">📝 ${esc(d.note)}</div>` : ''}
                    </div>`
                    )
                    .join('')}
                </div>
              </div>`
            : '<p class="small muted">فایلی انتخاب نشده است.</p>'
        }
      </section>

      <section class="panel">
        <h3>☎️ ورود گزارش خط تلفن (PBX اکسل / CSV)</h3>
        <p class="small muted">
          فایل خروجی مرکز تلفن را انتخاب کنید تا تماس‌های ورودی/خروجی و تماس‌های بی‌پاسخ ۷ روز اخیر به پروفایل مشتریان و صف تماس روزانه اضافه شوند.
        </p>
        <label class="btn btn-gold btn-sm">
          📥 انتخاب فایل گزارش PBX (.xlsx / .csv)
          <input type="file" id="crm-pbx-imp" accept=".xlsx,.csv,.txt" hidden />
        </label>
      </section>
    </div>
  `;
}

export function bindCrmSubTabEvents(root, ctx, profiles, analyticsBundle, listCtx = null, opts = {}) {
  const rerender = typeof opts.onRerender === 'function' ? opts.onRerender : () => renderCrmView(root, ctx);
  const subKey = opts.activeSubTab || crmUi.subTab;
  attachJalaliPickers(root);
  bindViewToggleEvents(root, 'crm', rerender);
  if (subKey === 'telefonchy') {
    bindTelefonchyTabEvents(root, {
      tfUi: crmUi.tf,
      onRerender: rerender,
      onRegisterFollowUp: (preset) =>
        openCallFormModal(ctx, {
          direction: 'outbound',
          phone: preset?.phone ? formatDisplayPhone(preset.phone) : '',
          name: preset?.name || '',
          topic: 'پیگیری تماس از دست‌رفته',
        }),
      onAddCustomer: (canonPhone) => openQuickCustomerFromTelefonchy(root, ctx, canonPhone, rerender),
    });
  }
  if (subKey === 'stats' || subKey === 'sales_impact') {
    bindCallAnalyticsDashboardEvents(root, {
      ...analyticsBundle,
      onRerender: rerender,
      onOpenProfile: (phone) => ctx.actions.openCustomerProfile?.(phone),
      onRegisterCallback: (preset) => openCallFormModal(ctx, preset),
    });
  }

  root.querySelectorAll('[data-go-ksub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.subTab = btn.dataset.goKsub || 'calls';
      rerender();
    });
  });

  root.querySelector('#crm-taste-val-select')?.addEventListener('change', (e) => {
    crmUi.tasteOnlyWithout = false;
    crmUi.tasteSelectedVal = e.target.value || '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    rerender();
  });

  // زیرتب سلیقه‌ها
  root.querySelector('#tst-with-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = false;
    crmUi.tasteSelectedVal = '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    rerender();
  });
  root.querySelector('#tst-without-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = true;
    crmUi.tasteSelectedVal = '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    rerender();
  });
  root.querySelector('#tst-field-sel')?.addEventListener('change', (e) => {
    crmUi.tasteField = e.target.value;
    crmUi.tasteSelectedVal = '';
    crmUi.tasteOnlyWithout = false;
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    rerender();
  });
  root.querySelectorAll('[data-tval]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.tasteOnlyWithout = false;
      crmUi.tasteSelectedVal = btn.dataset.tval;
      crmUi.tastesLimit = CRM_PAGE_SIZE;
      rerender();
    });
  });
  if (subKey === 'tastes' && listCtx) {
    bindProgressiveList({
      root,
      buttonSelector: '#crm-tastes-more',
      items: listCtx.tasteItems,
      initialShown: listCtx.tasteShown,
      step: CRM_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.tastesLimit = n;
      },
      onAppendSlice: (slice) => {
        root.querySelector('#crm-tastes-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map(renderTasteCardHtml).join('')
        );
      },
    });
  }

  // زیرتب مشتریان CRM
  root.querySelectorAll('[data-cflt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.cardFilter = btn.dataset.cflt;
      crmUi.cardsLimit = CRM_PAGE_SIZE;
      rerender();
    });
  });
  if (subKey === 'cards' && listCtx) {
    bindBulkDetailsBarEvents(root, 'crm-cards', '#crm-cards-container', (isOpen) => {
      crmCardsDetailsOpen = isOpen;
    });
    bindProgressiveList({
      root,
      buttonSelector: '#crm-cards-more',
      items: listCtx.cardItems,
      initialShown: listCtx.cardShown,
      step: CRM_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.cardsLimit = n;
      },
      onAppendSlice: (slice) => {
        const box = root.querySelector('#crm-cards-container');
        if (!box) return;
        box.insertAdjacentHTML(
          'beforeend',
          slice
            .map((p) => (listCtx.viewMode === 'c' ? renderCrmCardHtml(p, { openDetails: crmCardsDetailsOpen }) : renderCrmTableRowHtml(p)))
            .join('')
        );
      },
    });
  }
  root.querySelector('#crm-cards-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(crmCardsSearchTimer);
    crmCardsSearchTimer = setTimeout(() => {
      crmUi.cardQuery = val;
      crmUi.cardsLimit = CRM_PAGE_SIZE;
      rerender();
      const next = root.querySelector('#crm-cards-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, SEARCH_DEBOUNCE_MS);
  });

  // زیرتب ایمپورت
  root.querySelector('#crm-imp18-tpl')?.addEventListener('click', () => {
    downloadCrmEmptyTemplate();
    showToast('فایل نمونه خالی ۱۸ ستونی دانلود شد.', 'ok');
  });
  root.querySelector('#crm-imp18-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetFile(file);
      crmUi.importDrafts = mapRowsToCrmImport(rows);
      showToast(`${faNumber(crmUi.importDrafts.length)} ردیف برای پیش‌نمایش آماده شد.`, crmUi.importDrafts.length ? 'ok' : 'warn');
      rerender();
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل CRM', 'bad');
    }
    e.target.value = '';
  });
  root.querySelector('#crm-imp18-commit')?.addEventListener('click', () => {
    const cnt = commitCrmImport(crmUi.importDrafts);
    crmUi.importDrafts = [];
    showToast(`${faNumber(cnt)} پروفایل با موفقیت ادغام و ذخیره شد.`, 'ok');
    rerender();
  });
  root.querySelector('#crm-pbx-imp')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetFile(file);
      const imported = mapRowsToPbxCalls(rows, ctx.store.getState().settings.operatorName || 'خط تلفن');
      if (!imported.length) {
        showToast('ردیف معتبری در فایل PBX یافت نشد.', 'warn');
        return;
      }
      let addedCount = 0;
      let skippedCount = 0;
      crmRepo.mutate((d) => {
        if (!Array.isArray(d.pbxCalls)) d.pbxCalls = [];
        const makePbxKey = (x) => {
          const ph = toCanonicalPhone(x?.phone || '');
          const dt = String(x?.date || '').trim();
          const tm = String(x?.time || '').trim();
          const dir = x?.direction === 'outbound' ? 'outbound' : 'inbound';
          const dur = Math.trunc(Number(x?.durationSec) || 0);
          return `${ph}|${dt}|${tm}|${dir}|${dur}`;
        };
        const seenKeys = new Set(d.pbxCalls.map(makePbxKey));
        for (const c of imported) {
          const canon = toCanonicalPhone(c.phone);
          if (!canon) continue;
          const dir = c.direction === 'outbound' ? 'outbound' : 'inbound';
          const dur = Math.trunc(Number(c.durationSec) || 0);
          const key = `${canon}|${String(c.date || '').trim()}|${String(c.time || '').trim()}|${dir}|${dur}`;
          if (seenKeys.has(key)) {
            skippedCount += 1;
            continue;
          }
          seenKeys.add(key);
          d.pbxCalls.unshift({
            id: c.id,
            phone: canon,
            date: c.date,
            time: c.time || '',
            ts: c.ts || null,
            direction: dir,
            durationSec: dur,
            missed: Boolean(c.missed),
            result: c.result || (c.missed ? 'بی‌پاسخ' : 'پاسخ داده شد'),
            topic: c.topic || 'تماس خط تلفن (PBX)',
            operator: c.operator || '',
            extName: c.operator || '',
          });
          addedCount += 1;
        }
      });
      if (addedCount > 0) {
        ctx.store.update(() => {}, `ایمپورت ${faNumber(addedCount)} تماس خط تلفن (PBX)`);
      }
      showToast(
        skippedCount > 0
          ? `${faNumber(addedCount)} تماس جدید وارد شد (${faNumber(skippedCount)} مورد تکراری رد شد).`
          : `${faNumber(addedCount)} تماس خط تلفن (PBX) وارد شد.`,
        addedCount > 0 ? 'ok' : 'info'
      );
      rerender();
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل PBX', 'bad');
    }
    e.target.value = '';
  });
}

/**
 * فرم کامل ثبت گزارش تماس (بخش ۹) با جستجوی زنده مشتری، نمایش سابقه، ساخت خودکار یادآوری و ویرایش هم‌زمان سلیقه
 */
export function openCallFormModal(ctx, preset = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canCreateOrder = Boolean(role?.isAdmin) || hasPermission(role, 'orders.create');
  const allProfiles = buildAllCustomerProfiles(state);
  const tasteStats = collectTasteAnalytics(allProfiles);
  const authName = cleanText(sessionStore.getUser?.()?.name || '', 60);
  const activeOp = authName || state.settings.operatorName || 'اپراتور';
  const isAdminOp = Boolean(role?.isAdmin);
  const rememberedOp = isAdminOp
    ? localStorage.getItem('emperor_last_call_op') || activeOp
    : activeOp;
  const now = new Date();
  const defaultTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const presetDir = preset.direction === 'inbound' ? 'inbound' : 'outbound';
  const initTopic = CALL_TOPICS.includes(preset.topic) ? preset.topic : CALL_TOPICS[0];
  const initResult = CALL_RESULTS[0];
  const initDur = Number(preset.durationSec ?? 0) || 0;
  const isSaleResult = (r) => String(r || '') === 'سفارش ثبت شد' || String(r || '').includes('خرید');

  const REM_CHIPS = [
    { val: '0', label: 'بدون' },
    { val: '1', label: 'فردا' },
    { val: '3', label: '۳ روز' },
    { val: '7', label: '۱ هفته' },
  ];
  const DUR_CHIPS = [
    { val: '60', label: '۱ دقیقه' },
    { val: '180', label: '۳ دقیقه' },
    { val: '300', label: '۵ دقیقه' },
    { val: '600', label: '۱۰ دقیقه' },
  ];

  openDialog({
    title: '☎️ ثبت سریع گزارش تماس',
    html: `
      <form id="call-form-v2" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="cf2-phone">شماره تماس (جستجوی زنده) *</label>
            <input class="input ltr" id="cf2-phone" required placeholder="0912..." value="${esc(preset.phone || '')}" />
          </div>
          <div class="field">
            <label for="cf2-name">نام مشتری *</label>
            <input class="input" id="cf2-name" required value="${esc(preset.name || '')}" />
          </div>
        </div>

        <div id="cf2-live-history" class="card small muted">شماره را وارد کنید تا سابقه خرید و سلیقه مشتری نمایش داده شود.</div>

        <div class="cf2-quick-box" aria-label="ثبت سریع">
          <div class="cf2-quick-group">
            <span class="cf2-quick-lbl">موضوع تماس</span>
            <div class="cf2-quick-chips" role="group" aria-label="انتخاب سریع موضوع">
              ${CALL_TOPICS.map(
                (t) => `<button type="button" class="chip cf2-qchip ${initTopic === t ? 'active' : ''}" data-cf2-qtopic="${esc(t)}">${esc(t)}</button>`
              ).join('')}
            </div>
          </div>
          <div class="cf2-quick-group">
            <span class="cf2-quick-lbl">نتیجه تماس</span>
            <div class="cf2-quick-chips" role="group" aria-label="انتخاب سریع نتیجه">
              ${CALL_RESULTS.map(
                (r) => `<button type="button" class="chip cf2-qchip ${initResult === r ? 'active' : ''}" data-cf2-qres="${esc(r)}">${esc(r)}</button>`
              ).join('')}
            </div>
          </div>
          <div class="cf2-quick-group">
            <span class="cf2-quick-lbl">یادآوری پیگیری</span>
            <div class="cf2-quick-chips" role="group" aria-label="انتخاب سریع یادآوری">
              ${REM_CHIPS.map(
                (rc) => `<button type="button" class="chip cf2-qchip ${rc.val === '0' ? 'active' : ''}" data-cf2-qrem="${esc(rc.val)}">${esc(rc.label)}</button>`
              ).join('')}
            </div>
          </div>
          <div class="cf2-quick-group">
            <span class="cf2-quick-lbl">مدت مکالمه</span>
            <div class="cf2-quick-chips" role="group" aria-label="انتخاب سریع مدت مکالمه">
              ${DUR_CHIPS.map(
                (dc) => `<button type="button" class="chip cf2-qchip ${String(initDur) === dc.val ? 'active' : ''}" data-cf2-qdur="${esc(dc.val)}">${esc(dc.label)}</button>`
              ).join('')}
            </div>
          </div>
        </div>

        <div id="cf2-quick-sale-box" class="cf2-sale-box" ${isSaleResult(initResult) ? '' : 'hidden'}>
          <strong class="small">🎉 اطلاعات فروش سریع (اختیاری)</strong>
          <div class="form-grid-2">
            <div class="field">
              <label for="cf2-qs-prod">محصول</label>
              <input class="input" id="cf2-qs-prod" placeholder="نام محصول..." />
            </div>
            <div class="field">
              <label for="cf2-qs-amt">مبلغ تقریبی (تومان)</label>
              <input class="input ltr" id="cf2-qs-amt" inputmode="numeric" placeholder="مثلاً 2500000" />
            </div>
          </div>
          ${
            canCreateOrder
              ? `<button type="button" class="btn btn-gold btn-sm" id="cf2-open-full-order">🛍️ ثبت سفارش کامل</button>`
              : ''
          }
        </div>

        <div class="field">
          <label for="cf2-sum">توضیح کوتاه مکالمه</label>
          <textarea class="textarea" id="cf2-sum" rows="2" placeholder="خلاصه کوتاه نتیجه یا درخواست مشتری..."></textarea>
        </div>

        <details class="prof-section cf2-more-details">
          <summary class="prof-summary"><span>⚙️ جزئیات بیشتر ▾</span></summary>
          <div class="prof-section-body stack">
            <div class="form-grid-2">
              <div class="field">
                <label for="cf2-dir">جهت تماس</label>
                <select class="select" id="cf2-dir">
                  <option value="outbound" ${presetDir === 'outbound' ? 'selected' : ''}>📞 خروجی (تماس ما با مشتری)</option>
                  <option value="inbound" ${presetDir === 'inbound' ? 'selected' : ''}>📲 ورودی (تماس مشتری با ما)</option>
                </select>
              </div>
              <div class="field">
                <label for="cf2-op">نام اپراتور ${isAdminOp ? '(قابل انتخاب برای مدیر)' : '(فقط خواندنی)'}</label>
                <input class="input" id="cf2-op" value="${esc(rememberedOp)}" ${isAdminOp ? '' : 'readonly disabled'} />
              </div>
              <div class="field">
                <label for="cf2-time">ساعت تماس (HH:MM)</label>
                <input class="input ltr" id="cf2-time" value="${esc(preset.time || defaultTime)}" placeholder="14:30" />
              </div>
              <div class="field">
                <label for="cf2-dur">مدت مکالمه (ثانیه)</label>
                <input class="input ltr" id="cf2-dur" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(String(initDur))}" />
              </div>
              <div class="field">
                <label for="cf2-topic">موضوع تماس</label>
                <select class="select" id="cf2-topic">
                  ${CALL_TOPICS.map((t) => `<option value="${esc(t)}" ${initTopic === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="cf2-res">نتیجه تماس</label>
                <select class="select" id="cf2-res">
                  ${CALL_RESULTS.map((r) => `<option value="${esc(r)}" ${initResult === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="cf2-prod">محصول مورد سوال</label>
                <input class="input" id="cf2-prod" placeholder="مثلاً نیم‌بوت چرم هورس" />
              </div>
              <div class="field">
                <label for="cf2-ord">سفارش مربوطه (اختیاری)</label>
                <select class="select" id="cf2-ord"><option value="">— انتخاب سفارش —</option></select>
              </div>
              <div class="field">
                <label for="cf2-rem">یادآوری پیگیری خودکار</label>
                <select class="select" id="cf2-rem">
                  <option value="0">نیاز ندارد</option>
                  <option value="1">فردا</option>
                  <option value="3">۳ روز دیگر</option>
                  <option value="7">یک هفته دیگر</option>
                </select>
              </div>
            </div>

            <div class="stack">
              <strong class="small">🎨 ویرایش هم‌زمان سلیقه‌های مشتری</strong>
              <div class="form-grid-2">
                ${TASTE_FIELDS.map(
                  (f) => `
                  <div class="field">
                    <label for="cf2-t-${esc(f.key)}">${esc(f.label)}</label>
                    <input class="input" id="cf2-t-${esc(f.key)}" list="cf2-dl-${esc(f.key)}" placeholder="${esc(f.placeholder)}" />
                    <datalist id="cf2-dl-${esc(f.key)}">
                      ${(tasteStats.byField[f.key]?.top25 || []).map((v) => `<option value="${esc(v)}"></option>`).join('')}
                    </datalist>
                  </div>`
                ).join('')}
              </div>
            </div>
          </div>
        </details>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cf2-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ثبت گزارش تماس و ذخیره سلیقه</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const phoneEl = body.querySelector('#cf2-phone');
      const nameEl = body.querySelector('#cf2-name');
      const ordSel = body.querySelector('#cf2-ord');
      const histBox = body.querySelector('#cf2-live-history');
      const topicSel = body.querySelector('#cf2-topic');
      const resSel = body.querySelector('#cf2-res');
      const remSel = body.querySelector('#cf2-rem');
      const durEl = body.querySelector('#cf2-dur');
      const saleBox = body.querySelector('#cf2-quick-sale-box');

      const syncQuickActive = (attr, value) => {
        body.querySelectorAll(`[${attr}]`).forEach((btn) => {
          btn.classList.toggle('active', btn.getAttribute(attr) === String(value));
        });
      };
      const updateSaleVisibility = () => {
        if (saleBox) saleBox.hidden = !isSaleResult(resSel?.value);
      };

      body.querySelectorAll('[data-cf2-qtopic]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (topicSel) topicSel.value = btn.dataset.cf2Qtopic;
          syncQuickActive('data-cf2-qtopic', btn.dataset.cf2Qtopic);
        });
      });
      body.querySelectorAll('[data-cf2-qres]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (resSel) resSel.value = btn.dataset.cf2Qres;
          syncQuickActive('data-cf2-qres', btn.dataset.cf2Qres);
          updateSaleVisibility();
        });
      });
      body.querySelectorAll('[data-cf2-qrem]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (remSel) remSel.value = btn.dataset.cf2Qrem;
          syncQuickActive('data-cf2-qrem', btn.dataset.cf2Qrem);
        });
      });
      body.querySelectorAll('[data-cf2-qdur]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (durEl) durEl.value = btn.dataset.cf2Qdur;
          syncQuickActive('data-cf2-qdur', btn.dataset.cf2Qdur);
        });
      });

      topicSel?.addEventListener('change', () => syncQuickActive('data-cf2-qtopic', topicSel.value));
      resSel?.addEventListener('change', () => {
        syncQuickActive('data-cf2-qres', resSel.value);
        updateSaleVisibility();
      });
      remSel?.addEventListener('change', () => syncQuickActive('data-cf2-qrem', remSel.value));
      durEl?.addEventListener('input', () => syncQuickActive('data-cf2-qdur', durEl.value));

      body.querySelector('#cf2-open-full-order')?.addEventListener('click', () => {
        const prefill = {
          phone: phoneEl?.value?.trim() || '',
          customerName: nameEl?.value?.trim() || '',
          product: body.querySelector('#cf2-qs-prod')?.value?.trim() || body.querySelector('#cf2-prod')?.value?.trim() || '',
        };
        ctx.actions.openOrderForm?.(null, { prefill });
      });

      const lookupLive = () => {
        const raw = phoneEl.value.trim();
        const canon = toCanonicalPhone(raw);
        let found = canon ? allProfiles.find((x) => x.phone === canon) : null;
        if (!found && raw.replace(/\D/g, '').length >= 4) {
          const partialMatches = findProfilesByPhoneOrQuery(allProfiles, raw, 1);
          if (partialMatches.length === 1) found = partialMatches[0];
        }
        if (!found) {
          histBox.className = 'card small muted';
          histBox.textContent = canon
            ? 'شماره جدید است — با ثبت تماس، پروفایل مخاطب جدید خودکار ساخته می‌شود.'
            : 'شماره موبایل (یا ۴ رقم آخر) را وارد کنید تا پروفایل، خریدها و سلیقه مشتری فوراً نمایش داده شود.';
          ordSel.innerHTML = '<option value="">— انتخاب سفارش —</option>';
          return;
        }
        if (!nameEl.value.trim() && found.hasRealName) nameEl.value = found.name;
        histBox.className = '';
        histBox.innerHTML = renderCallerPreviewCardHtml(found, { compact: true });
        bindCallerPreviewEvents(histBox, ctx);
        ordSel.innerHTML = `<option value="">— انتخاب سفارش —</option>${found.orders
          .map((o) => `<option value="${esc(o.id)}">#${formatCodeFa(o.stableCode)} · ${esc(o.product)} (${displayJalali(o.date)})</option>`)
          .join('')}`;
        for (const f of TASTE_FIELDS) {
          const inp = body.querySelector(`#cf2-t-${f.key}`);
          if (inp && !inp.value && found.taste[f.key]) inp.value = found.taste[f.key];
        }
      };

      const liveDebouncer = createDebouncer(SEARCH_DEBOUNCE_MS);
      phoneEl.addEventListener('input', () => liveDebouncer.run(lookupLive));
      lookupLive();

      let callSubmitting = false;
      body.querySelector('#cf2-cancel')?.addEventListener('click', close);
      body.querySelector('#call-form-v2')?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (callSubmitting) return;
        const canon = toCanonicalPhone(phoneEl.value);
        if (!canon) {
          showToast('لطفاً شماره موبایل معتبر ایران وارد کنید.', 'bad');
          phoneEl?.focus();
          return;
        }
        const rawDurStr = String(durEl?.value ?? '').trim();
        const rawDurNum = rawDurStr === '' ? 0 : Number(rawDurStr);
        if (!Number.isFinite(rawDurNum) || rawDurNum < 0) {
          showToast('مدت تماس نمی‌تواند منفی باشد.', 'bad');
          durEl?.focus();
          return;
        }
        callSubmitting = true;
        const submitBtn = body.querySelector('#call-form-v2 button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        const nowSave = new Date();
        const today = toJalaliISO(nowSave);
        const timeInput = cleanText(body.querySelector('#cf2-time')?.value, 10);
        const timeStr =
          timeInput || `${String(nowSave.getHours()).padStart(2, '0')}:${String(nowSave.getMinutes()).padStart(2, '0')}`;
        const durationSec = Math.max(0, Math.round(rawDurNum));
        const op = isAdminOp
          ? cleanText(body.querySelector('#cf2-op')?.value, 50) || activeOp
          : activeOp;
        if (isAdminOp) {
          try {
            localStorage.setItem('emperor_last_call_op', op);
          } catch {
            // ignore
          }
        }

        const customerName = cleanText(nameEl.value, 80) || 'مخاطب جدید';
        const topic = topicSel.value;
        const result = resSel.value;
        const remDays = parseNumericInput(remSel.value, { fallback: 0, allowDecimal: false });
        const qsProd = cleanText(body.querySelector('#cf2-qs-prod')?.value, 100);
        const qsAmtRaw = cleanText(body.querySelector('#cf2-qs-amt')?.value, 30).replace(/[^\d۰-۹٠-٩]/g, '');
        const rawSummary = cleanText(body.querySelector('#cf2-sum').value, 500);
        const summary =
          isSaleResult(result) && qsAmtRaw
            ? `${rawSummary ? `${rawSummary} ` : ''}(مبلغ تقریبی: ${qsAmtRaw} تومان)`
            : rawSummary;
        const productAsked = cleanText(body.querySelector('#cf2-prod').value, 100) || (isSaleResult(result) ? qsProd : '');
        const orderId = body.querySelector('#cf2-ord').value;
        const direction = body.querySelector('#cf2-dir').value;

        const callId = uid('call');
        ctx.store.update((s) => {
          s.calls.unshift({
            id: callId,
            date: today,
            time: timeStr,
            ts: nowSave.getTime(),
            direction,
            operator: op,
            customerName,
            phone: formatDisplayPhone(canon),
            topic,
            productAsked,
            orderId,
            result,
            durationSec,
            followUpDate: remDays > 0 ? addDaysToJalali(today, remDays) : '',
            followUpDone: result === 'سفارش ثبت شد' || result === 'پاسخ داده شد',
            missed: result === 'بی‌پاسخ',
            summary: productAsked ? `[${productAsked}] ${summary}` : summary,
          });
        }, `ثبت گزارش تماس (${topic}) با ${customerName}`);

        const addedRemId = remDays > 0 ? uid('rem') : '';
        const prevTasteSnap = {};
        // ذخیره هم‌زمان مخاطب جدید، یادآوری خودکار و سلیقه‌های ویرایش‌شده
        crmRepo.mutate((d) => {
          crmRepo.ensureCustomerCode(canon);
          const curCx = d.cx[canon] || { name: '', city: '', instagram: '', note: '', expenses: [], del: false };
          if (!curCx.name && customerName) curCx.name = customerName;
          curCx.del = false;
          d.cx[canon] = curCx;

          const curCd = d.cd[canon] || { sourceMask: 8, taste: {}, notes: [] };
          curCd.sourceMask = (curCd.sourceMask || 0) | 8;
          curCd.taste = curCd.taste || {};
          for (const f of TASTE_FIELDS) {
            prevTasteSnap[f.key] = curCd.taste[f.key];
            const v = cleanText(body.querySelector(`#cf2-t-${f.key}`)?.value, 160);
            if (v) curCd.taste[f.key] = v;
          }
          if (summary) {
            curCd.notes = Array.isArray(curCd.notes) ? curCd.notes : [];
            curCd.notes.unshift({ date: today, text: `${topic}: ${summary}` });
          }
          d.cd[canon] = curCd;

          if (remDays > 0) {
            d.rem.unshift({
              id: addedRemId,
              phone: canon,
              date: addDaysToJalali(today, remDays),
              text: `${topic}${summary ? ` — ${summary.slice(0, 80)}` : ''}`,
              done: false,
            });
          }
        });

        const safePhoneSel = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(canon) : canon;
        const pendingCards = typeof document !== 'undefined'
          ? Array.from(document.querySelectorAll(`[data-op-phone="${safePhoneSel}"]`))
          : [];
        pendingCards.forEach((c) => c.classList.add('is-undo-pending'));

        let queueFinalized = false;
        let queueUndone = false;
        const cleanupFlushListeners = () => {
          if (typeof window !== 'undefined') window.removeEventListener('pagehide', flushQueueOutcome);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisChange);
        };
        const flushQueueOutcome = () => {
          if (queueFinalized || queueUndone) return;
          queueFinalized = true;
          cleanupFlushListeners();
          markQueueCustomerHandled(canon, { outcome: result, byUser: op, todayIso: today });
          pendingCards.forEach((c) => c.remove());
        };
        const onVisChange = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            flushQueueOutcome();
          }
        };
        if (typeof window !== 'undefined') window.addEventListener('pagehide', flushQueueOutcome);
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisChange);

        close();
        showUndoOutcomeToast(
          `گزارش تماس «${result}» ثبت شد. پس از ۸ ثانیه از صف برداشته می‌شود.`,
          () => {
            if (queueUndone) return;
            queueUndone = true;
            cleanupFlushListeners();
            ctx.store.update((s) => {
              if (Array.isArray(s.calls)) {
                const idx = s.calls.findIndex((c) => c?.id === callId);
                if (idx >= 0) s.calls.splice(idx, 1);
              }
            }, `برگردان گزارش تماس (${topic}) با ${customerName}`);
            crmRepo.mutate((d) => {
              const curCd = d.cd?.[canon];
              if (curCd) {
                for (const f of TASTE_FIELDS) {
                  if (prevTasteSnap[f.key] === undefined) delete curCd.taste?.[f.key];
                  else if (curCd.taste) curCd.taste[f.key] = prevTasteSnap[f.key];
                }
                if (summary && Array.isArray(curCd.notes) && curCd.notes[0]?.text === `${topic}: ${summary}`) {
                  curCd.notes.shift();
                }
              }
              if (addedRemId && Array.isArray(d.rem)) {
                const rIdx = d.rem.findIndex((r) => r?.id === addedRemId);
                if (rIdx >= 0) d.rem.splice(rIdx, 1);
              }
            });
            pendingCards.forEach((c) => c.classList.remove('is-undo-pending'));
            showToast('ثبت نتیجه لغو شد و کارت در صف ماند.', 'info');
          },
          flushQueueOutcome,
          8000
        );
      });
    },
  });
}

export function openQuickCustomerFromTelefonchy(root, ctx, rawPhone, onSaved) {
  const canon = toCanonicalPhone(rawPhone);
  if (!canon) return;
  openDialog({
    title: '👤 ثبت مشتری از تماس تلفنچی',
    html: `
      <form id="tf-quick-cus-form" class="stack">
        <div class="field">
          <label for="tfqc-phone">شماره تماس</label>
          <input class="input ltr" id="tfqc-phone" readonly value="${esc(formatDisplayPhone(canon))}" />
        </div>
        <div class="field">
          <label for="tfqc-name">نام مشتری *</label>
          <input class="input" id="tfqc-name" required placeholder="نام و نام خانوادگی" />
        </div>
        <div class="field">
          <label for="tfqc-city">شهر</label>
          <input class="input" id="tfqc-city" placeholder="تهران..." />
        </div>
        <div class="field">
          <label for="tfqc-note">یادداشت اولیه</label>
          <textarea class="textarea" id="tfqc-note" rows="2"></textarea>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="tfqc-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره مشتری</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#tfqc-cancel')?.addEventListener('click', close);
      body.querySelector('#tf-quick-cus-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = cleanText(body.querySelector('#tfqc-name')?.value, 80);
        if (!name) {
          showToast('نام مشتری را وارد کنید.', 'bad');
          body.querySelector('#tfqc-name')?.focus();
          return;
        }
        const city = cleanText(body.querySelector('#tfqc-city')?.value, 50);
        const note = cleanText(body.querySelector('#tfqc-note')?.value, 300);
        crmRepo.mutate((d) => {
          crmRepo.ensureCustomerCode(canon);
          d.cx[canon] = {
            ...(d.cx[canon] || { expenses: [] }),
            name,
            city: city || d.cx[canon]?.city || '',
            note: note || d.cx[canon]?.note || '',
            del: false,
          };
          d.cd[canon] = {
            ...(d.cd[canon] || { taste: {}, notes: [] }),
            sourceMask: (d.cd[canon]?.sourceMask || 0) | 1,
          };
        });
        close();
        showToast('مشتری در پروفایل یکپارچه ثبت شد.', 'ok');
        if (typeof onSaved === 'function') onSaved();
        else renderCrmView(root, ctx);
      });
    },
  });
}

