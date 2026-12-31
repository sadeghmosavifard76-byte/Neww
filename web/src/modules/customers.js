/**
 * ماژول «مشتریان، تولدها، باشگاه، آمار فروش، گزارش، یادداشت‌ها و آمار تماس‌ها» (بخش‌های ۵، ۷، ۱۰، ۱۲، ۱۴)
 *
 * شامل:
 * - ۴ کارت میان‌بر صف تماس بالای صفحه (کلیک = پرش مستقیم به همان دسته در میز کار اپراتور)
 * - ۷ زیرتب کامل: مشتریان · تولدها · باشگاه · آمار فروش · گزارش · یادداشت‌ها · آمار تماس‌ها
 * - جستجوی با تأخیر ۲۰۰ms با حفظ مکان‌نما (پشتیبانی از «مشتری ۱۰۰۱»، «کد ۱۰۰۱»، «سفارش ۱۰۰۱»، نام، تلفن، شهر، محصول)
 * - ۱۵ فیلتر سگمنت خودکار، ۵ نوع مرتب‌سازی، بازه تاریخ آخرین خرید، صفحه‌بندی ۶۰تایی + نمایش بیشتر
 * - دکمه «یادآوری فردا برای همه» هنگام فعال بودن فیلتر در خطر ریزش
 */

import { esc, cleanText, uid, hasPermission } from '../core/security.js';
import {
  faNumber,
  formatCodeFa,
  formatToman,
  normalizePersian,
  toLatinDigits,
  toJalaliISO,
  displayJalali,
} from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  buildDailyCallQueue,
  toCanonicalPhone,
  parseBirthdayInput,
  addDaysToJalali,
  exportCrm18Csv,
  OM_PAYMENT_LABELS,
} from '../core/crmEngine.js';
import {
  getCachedCallAnalyticsBundle,
  renderCallAnalyticsDashboardHtml,
  bindCallAnalyticsDashboardEvents,
} from '../core/crmAnalytics.js';
import { attachJalaliPickers } from '../ui/jalaliPicker.js';
import { renderTierBadgeButton } from '../core/tiers.js';
import { formatCustomerRemainingBadge } from '../core/paymentStatus.js';
import { openDialog, showToast, renderBarList, pushOverlayHistory, showBusy, hideBusy } from '../ui/feedback.js';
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
  SEARCH_DEBOUNCE_MS,
  renderLoadMoreFooter,
  bindProgressiveList,
} from '../ui/lazyList.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';

export const CUS_PAGE_SIZE = 50;
let cusCardsDetailsOpen = false;

export const customersUi = {
  subTab: 'list', // 'list' | 'birthdays' | 'club' | 'sales' | 'report' | 'notes' | 'calls'
  query: '',
  segment: 'all',
  sortBy: 'latest', // 'latest' | 'net' | 'points' | 'orders' | 'name'
  dateFrom: '',
  dateTo: '',
  limit: CUS_PAGE_SIZE,
  clubTier: 'all',
  clubLimit: CUS_PAGE_SIZE,
  birthdaysLimit: CUS_PAGE_SIZE,
  notesLimit: CUS_PAGE_SIZE,
  callRange: { preset: '30d', from: '', to: '' },
};
const ui = customersUi;

let searchTimer = null;

const SEGMENT_STATS_CACHE = new WeakMap();
const SALES_TAB_CACHE = new WeakMap();
const REPORT_TAB_CACHE = new WeakMap();

export function getCustomerSegmentStats(allProfiles) {
  const cached = SEGMENT_STATS_CACHE.get(allProfiles);
  if (cached) return cached;

  let buyersCnt = 0;
  let leadsCnt = 0;
  let questCnt = 0;
  let refCnt = 0;
  const segCounts = {
    all: 0,
    buyer: 0,
    Gold: 0,
    Pro: 0,
    VIP: 0,
    none: 0,
    bday_7d: 0,
    has_taste: 0,
  };

  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (!p.isPhoneOnlyLead) segCounts.all += 1;
    if (p.daysToBirthday !== null && p.daysToBirthday <= 7) segCounts.bday_7d += 1;
    if (p.hasTaste) segCounts.has_taste += 1;
    if (p.isBuyer) {
      buyersCnt += 1;
      segCounts.buyer += 1;
      if (p.tier === 'Gold' || p.tier === 'Pro' || p.tier === 'VIP' || p.tier === 'none') {
        segCounts[p.tier] += 1;
      }
    } else {
      leadsCnt += 1;
    }
    if (p.hasQuestionnaire) questCnt += 1;
    if (p.hasReferral) refCnt += 1;
    const tags = p.tags;
    for (let j = 0; j < tags.length; j += 1) {
      const k = tags[j].key;
      if (k !== 'all' && k !== 'buyer' && k !== 'Gold' && k !== 'Pro' && k !== 'VIP' && k !== 'none') {
        segCounts[k] = (segCounts[k] || 0) + 1;
      }
    }
  }

  const res = { buyersCnt, leadsCnt, questCnt, refCnt, segCounts };
  SEGMENT_STATS_CACHE.set(allProfiles, res);
  return res;
}

export function setCustomersSubTab(tab = 'list') {
  const allowed = new Set(['list', 'birthdays', 'club', 'sales', 'report', 'notes', 'calls']);
  ui.subTab = allowed.has(tab) ? tab : 'list';
}

export const SEGMENT_CHIPS = [
  { key: 'all', label: 'همه' },
  { key: 'buyer', label: 'خریدار' },
  { key: 'Gold', label: 'Gold' },
  { key: 'Pro', label: 'Pro' },
  { key: 'VIP', label: 'VIP' },
  { key: 'none', label: 'بدون سطح' },
  { key: 'bday_7d', label: '🎂 تولد نزدیک' },
  { key: 'has_taste', label: '🎨 دارای سلیقه' },
  { key: 'churn', label: '⚠️ در خطر ریزش' },
  { key: 'big_spender', label: 'پرخرید' },
  { key: 'loyal', label: 'وفادار' },
  { key: 'lapsed_buyer', label: 'خریدار قدیمی' },
  { key: 'new', label: 'جدید' },
  { key: 'ret_ex', label: 'مرجوعی/تعویض' },
  { key: 'sales_lead', label: 'سرنخ فروش' },
  { key: 'questionnaire', label: 'پرسشنامه' },
  { key: 'referred', label: 'معرفی‌شده' },
  { key: 'contact', label: 'مخاطب (غیرخریدار)' },
  { key: 'phone_lead', label: 'سرنخ (فقط شماره)' },
];

export function isPrivateAccessAllowed(store) {
  const state = store.getState();
  const role = store.getRoleState();
  if (role.isAdmin) return true;
  const activeUser = (state.users || []).find(
    (u) => normalizePersian(u.name) === normalizePersian(state.settings.operatorName)
  );
  if (activeUser && activeUser.canViewPrivate === false) return false;
  return hasPermission(role, 'customers.view');
}

function compileCustomerSearch(rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return null;
  const latin = toLatinDigits(trimmed);
  const custCodeMatch = latin.match(/(?:مشتری|کد)\s*#?(\d{4,})/);
  if (custCodeMatch) return { kind: 'custCode', val: custCodeMatch[1] };
  const ordCodeMatch = latin.match(/سفارش\s*#?(\d{4,})/);
  if (ordCodeMatch) return { kind: 'ordCode', val: ordCodeMatch[1] };
  return {
    kind: 'general',
    fourDigit: /^\d{4}$/.test(latin) ? latin : '',
    q: normalizePersian(trimmed),
  };
}

function matchesCompiledSearch(p, compiled) {
  if (!compiled) return true;
  if (compiled.kind === 'custCode') return (p._codeStr || String(p.code)) === compiled.val;
  if (compiled.kind === 'ordCode') {
    if (p._orderCodesSet) return p._orderCodesSet.has(compiled.val);
    return p.orders.some((o) => String(o.stableCode) === compiled.val);
  }
  if (compiled.fourDigit) {
    if ((p._codeStr || String(p.code)) === compiled.fourDigit) return true;
    if (p._orderCodesSet) {
      if (p._orderCodesSet.has(compiled.fourDigit)) return true;
    } else if (p.orders.some((o) => String(o.stableCode) === compiled.fourDigit)) {
      return true;
    }
  }
  const hay =
    p._searchHay !== undefined
      ? p._searchHay
      : normalizePersian(
          `${p.name} ${p.displayPhone} ${p.phone} ${p.city} ${p.instagram} ${p.lastOrderDate} ${p.orders
            .map((o) => o.product)
            .join(' ')}`
        );
  return hay.includes(compiled.q);
}

function matchesSearch(p, rawQuery) {
  return matchesCompiledSearch(p, compileCustomerSearch(rawQuery));
}

function matchesSegment(p, seg) {
  if (seg === 'all') return !p.isPhoneOnlyLead;
  if (seg === 'buyer') return p.isBuyer;
  if (seg === 'Gold' || seg === 'Pro' || seg === 'VIP' || seg === 'none') return p.isBuyer && p.tier === seg;
  if (seg === 'bday_7d') return p.daysToBirthday !== null && p.daysToBirthday <= 7;
  if (seg === 'has_taste') return Boolean(p.hasTaste);
  return p.tags.some((t) => t.key === seg);
}

let cachedContactsMod = null;
let pendingContactsLoad = null;

export function setCustomersContactsModule(mod) {
  if (mod && typeof mod.renderContactsView === 'function') cachedContactsMod = mod;
}

export function renderCustomersView(root, ctx) {
  if (!isPrivateAccessAllowed(ctx.store)) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به اطلاعات خصوصی مشتریان محدود است</strong>
        <p class="small muted">مدیر سیستم دسترسی «اطلاعات خصوصی (مشتریان، CRM و حسابداری)» را برای کاربر فعلی غیرفعال کرده است.</p>
      </section>
    `;
    return;
  }
  const initialTab = ui.subTab && ui.subTab !== 'list' ? ui.subTab : 'customers';
  if (cachedContactsMod?.renderContactsView) {
    cachedContactsMod.renderContactsView(root, ctx, { mode: 'customers', initialTab });
    return;
  }
  pendingContactsLoad = pendingContactsLoad || import('./contacts.js');
  pendingContactsLoad.then((mod) => {
    cachedContactsMod = mod;
    mod.renderContactsView(root, ctx, { mode: 'customers', initialTab });
  });
}

function renderCustomerCardHtml(p, opts = {}) {
  const isVip = p.tier === 'Gold' || p.orderCount >= 3;
  const cardTone = p.totalRemaining > 0 ? 'warn' : p.tier === 'Gold' ? 'gold' : p.isBuyer ? 'ok' : 'info';
  const remBadge = formatCustomerRemainingBadge(p.paymentTotals);
  const openDetails = Boolean(opts.openDetails);
  const metaDetails = [
    `<span class="ltr mono">${esc(p.displayPhone)}</span>`,
    p.city ? `<span>📍 ${esc(p.city)}</span>` : '',
    p.lastOrderDate ? `<span>آخرین خرید: ${displayJalali(p.lastOrderDate)}</span>` : '',
  ].filter(Boolean);
  const detailTags = p.tags.slice(0, 2).map((t) => `<span class="pill pill-${esc(t.tone)}">${esc(t.label)}</span>`).join('');
  return renderEntityCard({
    tone: cardTone,
    classes: 'clickable-card',
    attrs: `data-open-profile="${esc(p.phone)}"`,
    leadingHtml: `<div class="avatar-badge ${isVip ? 'vip' : ''}">${esc((p.name || 'م').trim().charAt(0) || 'م')}${isVip ? '<span class="avatar-crown" title="مشتری ویژه">👑</span>' : ''}</div>`,
    codeHtml: `<span class="u-code-pill">#${formatCodeFa(p.code)}</span>`,
    titleHtml: esc(p.name),
    badgeHtml: renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, showPoints: true, customerName: p.name }),
    statusHtml: remBadge || (p.isBuyer ? `<span class="pill pill-ok">${faNumber(p.orderCount)} سفارش</span>` : '<span class="pill pill-muted">مخاطب</span>'),
    bodyHtml: `<details class="op-details-acc"${openDetails ? ' open' : ''}>
      ${renderDetailsSummaryHtml('نمایش جزئیات ▾', 'بستن جزئیات ▴')}
      <div class="op-details-body">
        ${metaDetails.length ? `<div class="u-card-meta">${metaDetails.join('<span class="u-meta-dot" aria-hidden="true">·</span>')}</div>` : ''}
        <div class="u-card-fin"><div class="toolbar justify-between"><span>فروش خالص: <strong class="toman-amt">${formatToman(p.netSales)}</strong></span><span class="toolbar gap-xs">${detailTags}</span></div></div>
        ${p.lapsedSubtitle ? `<div class="u-card-strip"><div class="small pill pill-warn">🕰️ ${esc(p.lapsedSubtitle)}</div></div>` : ''}
      </div>
    </details>`,
  });
}

function renderCustomerTableRowHtml(p) {
  const remBadge = formatCustomerRemainingBadge(p.paymentTotals);
  return `<tr class="clickable-row" data-open-profile="${esc(p.phone)}">
    <td>
      <div class="toolbar gap-xs">
        <strong class="u-code-pill">#${formatCodeFa(p.code)}</strong>
        <strong>${esc(p.name)}</strong>
      </div>
      <div class="small muted show-sm-only ltr">${esc(p.displayPhone)}${p.city ? ` · ${esc(p.city)}` : ''}</div>
    </td>
    <td class="col-hide-sm">
      <span class="ltr mono">${esc(p.displayPhone)}</span>
      <div class="small muted">${esc(p.city || '—')}</div>
    </td>
    <td>${renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, showPoints: true, customerName: p.name })}</td>
    <td>
      <strong>${formatToman(p.netSales)}</strong>
      <div class="small muted">${faNumber(p.orderCount)} سفارش ${remBadge}</div>
    </td>
    <td class="col-hide-sm small muted">${p.lastOrderDate ? displayJalali(p.lastOrderDate) : '—'}</td>
  </tr>`;
}

export function renderListTab(allProfiles, canEdit, canExportCsv, canImportData = false, opts = {}) {
  const compiledSearch = compileCustomerSearch(ui.query);
  const seg = ui.segment;
  const dateFrom = ui.dateFrom;
  const dateTo = ui.dateTo;

  const filtered = [];
  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (!matchesSegment(p, seg)) continue;
    if (compiledSearch && !matchesCompiledSearch(p, compiledSearch)) continue;
    if (dateFrom && (!p.lastOrderDate || p.lastOrderDate < dateFrom)) continue;
    if (dateTo && (!p.lastOrderDate || p.lastOrderDate > dateTo)) continue;
    filtered.push(p);
  }
  filtered.sort((a, b) => {
    if (ui.sortBy === 'net') return b.netSales - a.netSales;
    if (ui.sortBy === 'points') return b.points - a.points;
    if (ui.sortBy === 'orders') return b.orderCount - a.orderCount;
    if (ui.sortBy === 'name') return a.name.localeCompare(b.name, 'fa');
    const ad = a.lastOrderDate || '';
    const bd = b.lastOrderDate || '';
    return bd > ad ? 1 : bd < ad ? -1 : 0;
  });

  const { buyersCnt, leadsCnt, questCnt, refCnt, segCounts } = getCustomerSegmentStats(allProfiles);
  const visible = filtered.slice(0, ui.limit);

  const viewMode = getSavedViewMode('customers', 'c');

  const html = `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>👥 فهرست واحد مشتریان و مخاطبان (${faNumber(filtered.length)})</h3>
          <p class="small muted">
            ${Number.isFinite(opts?.registeredCount) ? `مشتریان ثبت‌شده: ${faNumber(opts.registeredCount)} · ` : ''}کل پروفایل‌ها: ${faNumber(allProfiles.length)} · خریداران: ${faNumber(buyersCnt)} · مخاطبان و سرنخ‌ها: ${faNumber(leadsCnt)} · پرسشنامه: ${faNumber(questCnt)} · معرفی‌شده: ${faNumber(refCnt)}
          </p>
        </div>
        <div class="toolbar cus-head-actions">
          ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="cus-add-contact">＋ مخاطب جدید</button>' : ''}
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="cus-kebab-btn" aria-label="امکانات بیشتر مشتری‌ها" aria-expanded="false">⋮</button>
            <div class="mob-kebab-menu" id="cus-kebab-menu">
              ${renderViewToggleHtml('customers', viewMode)}
              ${canEdit && ui.segment === 'churn' && filtered.length ? '<button type="button" class="btn btn-gold btn-sm" id="cus-remind-churn">⏰ یادآوری فردا برای همه</button>' : ''}
              ${canExportCsv ? '<button type="button" class="btn btn-sm" id="cus-export-csv">⬇️ خروجی CSV</button>' : ''}
              ${canImportData ? '<button type="button" class="btn btn-sm" id="cus-go-import">📥 وارد/صادر کردن داده</button>' : ''}
            </div>
          </div>
        </div>
      </div>

      <div class="toolbar cus-search-row">
        <input
          type="search"
          class="input search-grow"
          id="cus-search"
          placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"
          value="${esc(ui.query)}"
        />
        <button type="button" class="btn btn-sm mob-flt-toggle ${ui.dateFrom || ui.dateTo || ui.sortBy !== 'latest' ? 'btn-primary' : ''}" id="cus-flt-toggle" aria-expanded="false" aria-label="فیلتر و مرتب‌سازی مشتری‌ها">🔍 فیلتر</button>
        <div class="toolbar mob-flt-body" id="cus-flt-body">
          <select class="select w-date" id="cus-sort">
            <option value="latest" ${ui.sortBy === 'latest' ? 'selected' : ''}>جدیدترین خرید</option>
            <option value="net" ${ui.sortBy === 'net' ? 'selected' : ''}>بیشترین خرید خالص</option>
            <option value="points" ${ui.sortBy === 'points' ? 'selected' : ''}>بیشترین امتیاز باشگاه</option>
            <option value="orders" ${ui.sortBy === 'orders' ? 'selected' : ''}>بیشترین تعداد سفارش</option>
            <option value="name" ${ui.sortBy === 'name' ? 'selected' : ''}>نام الفبایی (فارسی)</option>
          </select>
          <div class="toolbar">
            <input class="input ltr w-date" id="cus-dfrom" placeholder="آخرین خرید از" value="${esc(ui.dateFrom)}" / data-jalali-date>
            <button type="button" class="btn btn-sm" data-jalali-trigger="cus-dfrom" aria-label="تقویم شروع">📅</button>
            <input class="input ltr w-date" id="cus-dto" placeholder="تا تاریخ" value="${esc(ui.dateTo)}" / data-jalali-date>
            <button type="button" class="btn btn-sm" data-jalali-trigger="cus-dto" aria-label="تقویم پایان">📅</button>
          </div>
        </div>
      </div>

      <div class="mob-dropdown-bar">
        <label class="mob-dropdown-lbl" for="cus-seg-select">👥 دسته‌بندی مشتری‌ها:</label>
        <select class="select mob-dropdown-select" id="cus-seg-select" aria-label="انتخاب دسته‌بندی مشتری‌ها">
          ${SEGMENT_CHIPS.map((c) => {
            const cnt = segCounts[c.key] || 0;
            return `<option value="${esc(c.key)}" ${ui.segment === c.key ? 'selected' : ''}>${esc(c.label)} (${faNumber(cnt)})</option>`;
          }).join('')}
        </select>
      </div>

      <div class="scroll-fade-wrap desk-only-chips">
        <div class="chip-bar mob-scroll-chips scroll-fade-x">
          ${SEGMENT_CHIPS.map((c) => {
            const cnt = segCounts[c.key] || 0;
            return `<button type="button" class="chip ${ui.segment === c.key ? 'active' : ''}" data-cseg="${esc(c.key)}">
              ${esc(c.label)} (${faNumber(cnt)})
            </button>`;
          }).join('')}
        </div>
      </div>

      ${
        visible.length
          ? (viewMode === 'c'
            ? `${renderBulkDetailsBarHtml('cus-list', { label: 'جزئیات زیر کارت‌ها', allOpen: cusCardsDetailsOpen })}
              <div class="u-card-grid" id="cus-list-container">
                ${visible.map((p) => renderCustomerCardHtml(p, { openDetails: cusCardsDetailsOpen })).join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="data-table u-list-table">
                  <thead>
                    <tr>
                      <th>مشتری</th>
                      <th class="col-hide-sm">تماس و شهر</th>
                      <th>سطح</th>
                      <th>خرید و مانده</th>
                      <th class="col-hide-sm">آخرین خرید</th>
                    </tr>
                  </thead>
                  <tbody id="cus-list-container">
                    ${visible.map(renderCustomerTableRowHtml).join('')}
                  </tbody>
                </table>
              </div>`)
            + renderLoadMoreFooter({
              buttonId: 'cus-load-more',
              shown: visible.length,
              total: filtered.length,
              step: CUS_PAGE_SIZE,
              btnClass: 'btn btn-primary btn-sm',
              wrapClass: 'toolbar justify-end mt-3',
            })
          : '<div class="empty-state"><strong>مشتری یا مخاطبی با این فیلتر یافت نشد.</strong></div>'
      }
    </section>
  `;
  return { html, items: filtered, shown: visible.length, viewMode };
}

function renderBirthdayCardHtml(p, canMsg = true) {
  const when =
    p.daysToBirthday === 0
      ? 'امروز 🎉'
      : p.daysToBirthday === 1
        ? 'فردا'
        : `${faNumber(p.daysToBirthday)} روز دیگر`;
  return `
    <article class="order-card">
      <div class="order-card-top">
        <div>
          <strong>${esc(p.name)}</strong>
          <div class="small muted">🎂 ${esc(p.birthday.mmdd)}${p.age ? ` · سن ${faNumber(p.age)}` : ''}</div>
        </div>
        <span class="pill ${p.daysToBirthday === 0 ? 'pill-gold' : p.daysToBirthday <= 7 ? 'pill-warn' : 'pill-muted'}">${esc(when)}</span>
      </div>
      <div class="toolbar justify-between">
        ${p.birthdayCalledRecently ? '<span class="pill pill-ok">✓ تماس گرفته شد</span>' : '<span class="small muted">هنوز تماس تبریک ثبت نشده</span>'}
        <div class="toolbar">
          ${canMsg ? `<button type="button" class="btn btn-sm btn-gold" data-bday-msg="${esc(p.phone)}">💬 پیام تبریک</button>` : ''}
          <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
        </div>
      </div>
    </article>`;
}

export function renderBirthdaysTab(allProfiles, canMsg = true) {
  const withBday = [];
  let todayCnt = 0;
  let d7Cnt = 0;
  let d30Cnt = 0;
  let calledCnt = 0;
  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (p.daysToBirthday === null) continue;
    withBday.push(p);
    if (p.daysToBirthday === 0) todayCnt += 1;
    if (p.daysToBirthday <= 7) d7Cnt += 1;
    if (p.daysToBirthday <= 30) d30Cnt += 1;
    if (p.birthdayCalledRecently) calledCnt += 1;
  }
  withBday.sort((a, b) => a.daysToBirthday - b.daysToBirthday);
  const visibleBday = withBday.slice(0, ui.birthdaysLimit);

  const html = `
    <section class="kpi-grid">
      <div class="kpi-card gold-bar"><span class="kpi-label">🎂 تولد امروز</span><strong class="kpi-value">${faNumber(todayCnt)}</strong></div>
      <div class="kpi-card warn"><span class="kpi-label">۷ روز آینده</span><strong class="kpi-value">${faNumber(d7Cnt)}</strong></div>
      <div class="kpi-card info"><span class="kpi-label">۳۰ روز آینده</span><strong class="kpi-value">${faNumber(d30Cnt)}</strong></div>
      <div class="kpi-card ok"><span class="kpi-label">✓ تماس تبریک انجام‌شده (۳۰ روز اخیر)</span><strong class="kpi-value">${faNumber(calledCnt)}</strong></div>
    </section>

    <section class="panel">
      <h3>🎂 تقویم تولد مشتریان (مرتب بر اساس نزدیک‌ترین تولد)</h3>
      ${
        visibleBday.length
          ? `<div class="card-grid" id="cus-bday-container">
              ${visibleBday.map((p) => renderBirthdayCardHtml(p, canMsg)).join('')}
            </div>`
            + renderLoadMoreFooter({
              buttonId: 'cus-bday-more',
              shown: visibleBday.length,
              total: withBday.length,
              step: CUS_PAGE_SIZE,
              btnClass: 'btn btn-primary btn-sm',
              wrapClass: 'toolbar justify-end mt-3',
            })
          : '<div class="empty-state"><strong>تاریخ تولدی ثبت نشده است.</strong></div>'
      }
    </section>
  `;
  return { html, items: withBday, shown: visibleBday.length, canMsg };
}

function renderClubRowHtml(p, rankIdx, canMsg = true) {
  return `
    <tr>
      <td><strong>#${faNumber(rankIdx + 1)}</strong></td>
      <td><strong>${esc(p.name)}</strong><div class="small muted ltr">${esc(p.displayPhone)}</div></td>
      <td>${renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, customerName: p.name })}</td>
      <td><strong>${faNumber(p.points)}</strong></td>
      <td>${faNumber(p.orderCount)}</td>
      <td>${formatToman(p.netSales)}</td>
      <td>
        <div class="toolbar">
          ${canMsg ? `<button type="button" class="btn btn-sm btn-gold" data-club-msg="${esc(p.phone)}">🏅 پیام امتیاز</button>` : ''}
          <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
        </div>
      </td>
    </tr>`;
}

function renderClubCardHtml(p, rankIdx, canMsg = true) {
  const cardTone = p.tier === 'Gold' ? 'gold' : p.tier === 'Pro' ? 'info' : p.tier === 'VIP' ? 'warn' : 'muted';
  return renderEntityCard({
    tone: cardTone,
    classes: 'club-rank-card clickable-card',
    attrs: `data-open-profile="${esc(p.phone)}"`,
    codeHtml: `<span class="u-code-pill">#${faNumber(rankIdx + 1)}</span>`,
    titleHtml: esc(p.name),
    badgeHtml: renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, customerName: p.name }),
    statusHtml: `<span class="pill pill-${esc(cardTone)}">${faNumber(p.points)} امتیاز</span>`,
    metaItems: [
      `<span class="ltr mono">${esc(p.displayPhone)}</span>`,
      `<span>${faNumber(p.orderCount)} خرید غیرلغو</span>`,
    ],
    financeHtml: `<div class="toolbar justify-between"><span>فروش خالص: <strong class="toman-amt">${formatToman(p.netSales)}</strong></span></div>`,
    actionsHtml: `
      <div class="toolbar gap-xs">
        ${canMsg ? `<button type="button" class="btn btn-sm btn-gold" data-club-msg="${esc(p.phone)}">🏅 پیام امتیاز</button>` : ''}
        <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
      </div>
    `,
  });
}

export function renderClubTab(allProfiles, canMsg = true) {
  const buyers = [];
  let goldCnt = 0;
  let proCnt = 0;
  let vipCnt = 0;
  let noneCnt = 0;
  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (!p.isBuyer) continue;
    buyers.push(p);
    if (p.tier === 'Gold') goldCnt += 1;
    else if (p.tier === 'Pro') proCnt += 1;
    else if (p.tier === 'VIP') vipCnt += 1;
    else noneCnt += 1;
  }
  buyers.sort((a, b) => b.points - a.points);

  const filtered = ui.clubTier === 'all' ? buyers : buyers.filter((p) => p.tier === ui.clubTier);
  const visible = filtered.slice(0, ui.clubLimit);

  const html = `
    <section class="kpi-grid mob-kpi-3 club-tier-kpis">
      <button type="button" class="kpi-card gold-bar ${ui.clubTier === 'Gold' ? 'is-active-tier' : ''}" data-club-tier="Gold">
        <span class="kpi-label">👑 Gold · ۱۰۱+</span>
        <strong class="kpi-value">${faNumber(goldCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card info ${ui.clubTier === 'Pro' ? 'is-active-tier' : ''}" data-club-tier="Pro">
        <span class="kpi-label">💎 Pro · ۵۰–۱۰۰</span>
        <strong class="kpi-value">${faNumber(proCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card warn ${ui.clubTier === 'VIP' ? 'is-active-tier' : ''}" data-club-tier="VIP">
        <span class="kpi-label">⭐ VIP · ۲۵–۴۹</span>
        <strong class="kpi-value">${faNumber(vipCnt)} نفر</strong>
      </button>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🏅 رتبه‌بندی باشگاه مشتریان (${faNumber(filtered.length)} عضو)</h3>
        <div class="scroll-fade-wrap">
          <div class="chip-bar mob-scroll-chips scroll-fade-x">
            <button type="button" class="chip ${ui.clubTier === 'all' ? 'active' : ''}" data-club-tier="all">همه</button>
            <button type="button" class="chip ${ui.clubTier === 'Gold' ? 'active' : ''}" data-club-tier="Gold">Gold</button>
            <button type="button" class="chip ${ui.clubTier === 'Pro' ? 'active' : ''}" data-club-tier="Pro">Pro</button>
            <button type="button" class="chip ${ui.clubTier === 'VIP' ? 'active' : ''}" data-club-tier="VIP">VIP</button>
            <button type="button" class="chip ${ui.clubTier === 'none' ? 'active' : ''}" data-club-tier="none">بدون سطح (${faNumber(noneCnt)})</button>
          </div>
        </div>
      </div>
      ${
        visible.length
          ? `<div class="u-card-grid u-list-mobile-cards club-mobile-cards" id="cus-club-mobile-container">
              ${visible.map((p, idx) => renderClubCardHtml(p, idx, canMsg)).join('')}
            </div>
            <div class="table-wrap u-list-desktop-table club-desktop-table">
              <table class="data-table">
                <thead>
                  <tr><th>رتبه</th><th>مشتری</th><th>سطح</th><th>امتیاز</th><th>خرید غیرلغو</th><th>فروش خالص</th><th>عملیات</th></tr>
                </thead>
                <tbody id="cus-club-container">
                  ${visible.map((p, idx) => renderClubRowHtml(p, idx, canMsg)).join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state"><strong>هنوز خریداری در این سطح ثبت نشده است.</strong></div>'
      }
      ${renderLoadMoreFooter({
        buttonId: 'club-load-more',
        shown: visible.length,
        total: filtered.length,
        step: CUS_PAGE_SIZE,
        btnClass: 'btn btn-primary btn-sm',
        wrapClass: 'toolbar justify-end mt-2',
      })}
    </section>
  `;
  return { html, items: filtered, shown: visible.length, canMsg };
}

export function renderSalesTab(allProfiles) {
  let cached = SALES_TAB_CACHE.get(allProfiles);
  if (!cached) {
    let gross = 0;
    let returns = 0;
    let net = 0;
    let costs = 0;
    const payMap = new Map();
    const prodMap = new Map();
    for (let i = 0; i < allProfiles.length; i += 1) {
      const p = allProfiles[i];
      gross += p.grossSales;
      returns += p.totalReturns;
      net += p.netSales;
      costs += p.totalCosts;
      for (let j = 0; j < p.orders.length; j += 1) {
        const o = p.orders[j];
        if (o.om.cancelled) continue;
        const lbl = OM_PAYMENT_LABELS[o.om.payment] || 'ثبت‌نشده';
        payMap.set(lbl, (payMap.get(lbl) || 0) + o.amountToman);
        if (o.product) prodMap.set(o.product, (prodMap.get(o.product) || 0) + 1);
      }
    }
    const payBars = Array.from(payMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, value]) => ({ label, value, display: formatToman(value) }));
    const prodBars = Array.from(prodMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));
    cached = { gross, returns, net, costs, payBars, prodBars };
    SALES_TAB_CACHE.set(allProfiles, cached);
  }
  const { gross, returns, net, costs, payBars, prodBars } = cached;

  return `
    <section class="kpi-grid">
      <div class="kpi-card info"><span class="kpi-label">خرید ناخالص کل</span><strong class="kpi-value">${formatToman(gross)}</strong></div>
      <div class="kpi-card warn"><span class="kpi-label">مجموع برگشتی مرجوعی/تعویض</span><strong class="kpi-value">${formatToman(returns)}</strong></div>
      <div class="kpi-card ok"><span class="kpi-label">فروش خالص کل</span><strong class="kpi-value">${formatToman(net)}</strong></div>
      <div class="kpi-card bad"><span class="kpi-label">ارزش خالص (پس از هزینه‌ها)</span><strong class="kpi-value">${formatToman(net - costs)}</strong></div>
    </section>
    <div class="two-col">
      <section class="panel"><h3>💳 روش‌های پرداخت مشتریان</h3>${renderBarList(payBars, 'ok')}</section>
      <section class="panel"><h3>👞 پرفروش‌ترین محصولات</h3>${renderBarList(prodBars)}</section>
    </div>
  `;
}

export function renderReportTab(allProfiles) {
  let cached = REPORT_TAB_CACHE.get(allProfiles);
  if (!cached) {
    const { segCounts: cachedSegCounts } = getCustomerSegmentStats(allProfiles);
    const segCounts = SEGMENT_CHIPS.filter((c) => c.key !== 'all')
      .map((c) => {
        const cnt = cachedSegCounts[c.key] || 0;
        return { label: c.label, value: cnt, display: `${faNumber(cnt)} نفر` };
      })
      .filter((x) => x.value > 0);

    const srcMap = new Map();
    for (const p of allProfiles) {
      for (const s of p.sources) srcMap.set(s, (srcMap.get(s) || 0) + 1);
    }
    const srcBars = Array.from(srcMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, value]) => ({ label, value, display: `${faNumber(value)} پروفایل` }));
    cached = { segCounts, srcBars };
    REPORT_TAB_CACHE.set(allProfiles, cached);
  }
  const { segCounts, srcBars } = cached;

  return `
    <div class="two-col">
      <section class="panel"><h3>🏷️ توزیع برچسب‌های خودکار (سگمنت‌ها)</h3>${renderBarList(segCounts)}</section>
      <section class="panel"><h3>🗂️ توزیع منابع اطلاعات (بیت‌ماسک)</h3>${renderBarList(srcBars, 'ok')}</section>
    </div>
  `;
}

function renderNoteCardHtml(it) {
  return `
    <article class="order-card">
      <div class="order-card-top">
        <div>
          <strong>${esc(it.name)}</strong>
          <span class="pill pill-info">${esc(it.kind)}</span>
          ${it.date ? `<span class="small muted">${displayJalali(it.date)}</span>` : ''}
        </div>
        <button type="button" class="btn btn-sm" data-open-profile="${esc(it.phone)}">باز کردن پروفایل</button>
      </div>
      <p class="small">${esc(it.text)}</p>
    </article>`;
}

export function renderNotesTab(allProfiles) {
  const items = [];
  for (const p of allProfiles) {
    if (p.note) items.push({ phone: p.phone, name: p.name, kind: 'یادداشت پروفایل', date: '', text: p.note });
    if (p.feedback) items.push({ phone: p.phone, name: p.name, kind: 'پیشنهاد و انتقاد', date: '', text: p.feedback });
    for (const n of p.expertNotes) {
      items.push({ phone: p.phone, name: p.name, kind: 'یادداشت کارشناس', date: n.date || '', text: n.text });
    }
  }
  const visibleItems = items.slice(0, ui.notesLimit);

  const html = `
    <section class="panel">
      <h3>📝 همه یادداشت‌ها و پیشنهادهای مشتریان (${faNumber(items.length)})</h3>
      ${
        visibleItems.length
          ? `<div class="stack" id="cus-notes-container">
              ${visibleItems.map(renderNoteCardHtml).join('')}
            </div>`
            + renderLoadMoreFooter({
              buttonId: 'cus-notes-more',
              shown: visibleItems.length,
              total: items.length,
              step: CUS_PAGE_SIZE,
              btnClass: 'btn btn-primary btn-sm',
              wrapClass: 'toolbar justify-end mt-3',
            })
          : '<div class="empty-state"><strong>یادداشتی ثبت نشده است.</strong></div>'
      }
    </section>
  `;
  return { html, items, shown: visibleItems.length };
}

export function renderCallStatsTab(filteredCalls, analyticsBundle) {
  const topicMap = new Map();
  for (const c of filteredCalls) {
    const t = c.topic || 'سایر';
    topicMap.set(t, (topicMap.get(t) || 0) + 1);
  }
  const topicBars = Array.from(topicMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} تماس` }));

  return `
    ${renderCallAnalyticsDashboardHtml({ ...analyticsBundle, mode: 'full' })}
    <section class="panel">
      <h3>📞 فراوانی موضوع تماس‌های بازه</h3>
      ${renderBarList(topicBars)}
    </section>
  `;
}

export function bindCustomerSubTabEvents(root, ctx, allProfiles, analyticsBundle, listCtx = null, opts = {}) {
  const rerender = typeof opts.onRerender === 'function' ? opts.onRerender : () => renderCustomersView(root, ctx);
  const subKey = opts.activeSubTab || ui.subTab;
  attachJalaliPickers(root);
  bindViewToggleEvents(root, 'customers', rerender);
  if (subKey === 'calls' && analyticsBundle) {
    bindCallAnalyticsDashboardEvents(root, {
      ...analyticsBundle,
      onRerender: rerender,
      onOpenProfile: (phone) => ctx.actions.openCustomerProfile?.(phone),
      onRegisterCallback: (preset) => ctx.actions.openCallForm?.(preset),
    });
  }

  // جستجو با تأخیر ۲۵۰ms و حفظ مکان‌نما
  const searchEl = root.querySelector('#cus-search');
  searchEl?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      ui.query = val;
      ui.limit = CUS_PAGE_SIZE;
      rerender();
      const next = root.querySelector('#cus-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, SEARCH_DEBOUNCE_MS);
  });

  const cusKebabBtn = root.querySelector('#cus-kebab-btn');
  const cusKebabMenu = root.querySelector('#cus-kebab-menu');
  cusKebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = cusKebabMenu?.classList.toggle('is-open');
    cusKebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('cus-kebab');
  });
  cusKebabMenu?.addEventListener('click', (e) => {
    if (e.target.closest('button')) {
      cusKebabMenu.classList.remove('is-open');
      cusKebabBtn?.setAttribute('aria-expanded', 'false');
    }
  });
  const cusFltToggle = root.querySelector('#cus-flt-toggle');
  const cusFltBody = root.querySelector('#cus-flt-body');
  cusFltToggle?.addEventListener('click', () => {
    const isOpen = cusFltBody?.classList.toggle('is-open');
    cusFltToggle.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('cus-flt');
  });

  root.querySelector('#cus-sort')?.addEventListener('change', (e) => {
    ui.sortBy = e.target.value;
    rerender();
  });
  root.querySelector('#cus-dfrom')?.addEventListener('change', (e) => {
    ui.dateFrom = e.target.value.trim();
    rerender();
  });
  root.querySelector('#cus-dto')?.addEventListener('change', (e) => {
    ui.dateTo = e.target.value.trim();
    rerender();
  });

  root.querySelector('#cus-seg-select')?.addEventListener('change', (e) => {
    ui.segment = e.target.value || 'all';
    ui.limit = CUS_PAGE_SIZE;
    rerender();
  });

  root.querySelectorAll('[data-cseg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.segment = btn.dataset.cseg;
      ui.limit = CUS_PAGE_SIZE;
      rerender();
    });
  });

  // بارگذاری تدریجی با اسکرول و دکمه «نمایش ۵۰ تای بعدی» بدون بازسازی کل صفحه
  if (subKey === 'list' && listCtx) {
    bindBulkDetailsBarEvents(root, 'cus-list', '#cus-list-container', (isOpen) => {
      cusCardsDetailsOpen = isOpen;
    });
    bindProgressiveList({
      root,
      buttonSelector: '#cus-load-more',
      items: listCtx.items,
      initialShown: listCtx.shown,
      step: CUS_PAGE_SIZE,
      onLimitChange: (n) => {
        ui.limit = n;
      },
      onAppendSlice: (slice) => {
        const box = root.querySelector('#cus-list-container');
        if (!box) return;
        const html = slice
          .map((p) => (listCtx.viewMode === 'c' ? renderCustomerCardHtml(p, { openDetails: cusCardsDetailsOpen }) : renderCustomerTableRowHtml(p)))
          .join('');
        box.insertAdjacentHTML('beforeend', html);
      },
    });
  } else if (subKey === 'birthdays' && listCtx) {
    bindProgressiveList({
      root,
      buttonSelector: '#cus-bday-more',
      items: listCtx.items,
      initialShown: listCtx.shown,
      step: CUS_PAGE_SIZE,
      onLimitChange: (n) => {
        ui.birthdaysLimit = n;
      },
      onAppendSlice: (slice) => {
        root.querySelector('#cus-bday-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map((p) => renderBirthdayCardHtml(p, listCtx.canMsg)).join('')
        );
      },
    });
  } else if (subKey === 'club' && listCtx) {
    bindProgressiveList({
      root,
      buttonSelector: '#club-load-more',
      items: listCtx.items,
      initialShown: listCtx.shown,
      step: CUS_PAGE_SIZE,
      onLimitChange: (n) => {
        ui.clubLimit = n;
      },
      onAppendSlice: (slice, prevShown) => {
        root.querySelector('#cus-club-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map((p, idx) => renderClubRowHtml(p, prevShown + idx, listCtx.canMsg)).join('')
        );
        root.querySelector('#cus-club-mobile-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map((p, idx) => renderClubCardHtml(p, prevShown + idx, listCtx.canMsg)).join('')
        );
      },
    });
  } else if (subKey === 'notes' && listCtx) {
    bindProgressiveList({
      root,
      buttonSelector: '#cus-notes-more',
      items: listCtx.items,
      initialShown: listCtx.shown,
      step: CUS_PAGE_SIZE,
      onLimitChange: (n) => {
        ui.notesLimit = n;
      },
      onAppendSlice: (slice) => {
        root.querySelector('#cus-notes-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map(renderNoteCardHtml).join('')
        );
      },
    });
  }

  // یادآوری فردا برای همه مشتریان در خطر ریزش (بخش ۸)
  root.querySelector('#cus-remind-churn')?.addEventListener('click', () => {
    const tomorrow = addDaysToJalali(toJalaliISO(), 1);
    const targets = allProfiles.filter((p) => matchesSegment(p, 'churn'));
    let added = 0;
    crmRepo.mutate((d) => {
      for (const p of targets) {
        const exists = d.rem.some((r) => !r.done && r.phone === p.phone && r.date === tomorrow);
        if (!exists) {
          d.rem.unshift({
            id: uid('rem'),
            phone: p.phone,
            date: tomorrow,
            text: 'پیگیری مشتری در خطر ریزش (یادآوری گروهی)',
            done: false,
          });
          added += 1;
        }
      }
    });
    showToast(`برای ${faNumber(added)} مشتری در خطر ریزش، یادآوری فردا ثبت شد.`, 'ok');
  });

  root.querySelector('#cus-add-contact')?.addEventListener('click', () => openNewContactModal(ctx));

  root.querySelector('#cus-export-csv')?.addEventListener('click', () => {
    const filtered = allProfiles.filter((p) => matchesSegment(p, ui.segment) && matchesSearch(p, ui.query));
    exportCrm18Csv(filtered);
    showToast('خروجی استاندارد CSV (UTF-8 با BOM) دانلود شد.', 'ok');
  });

  root.querySelector('#cus-go-import')?.addEventListener('click', () => {
    ctx.actions.openDataBackupSection?.('migration');
  });

  root.querySelectorAll('[data-club-tier]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.clubTier = btn.dataset.clubTier;
      ui.clubLimit = CUS_PAGE_SIZE;
      rerender();
    });
  });
}

export function openNewContactModal(ctx) {
  openDialog({
    title: '＋ افزودن مخاطب جدید به پروفایل یکپارچه',
    html: `
      <form id="nc-form" class="stack">
        <div class="form-grid-2">
          <div class="field"><label for="nc-name">نام و نام خانوادگی *</label><input class="input" id="nc-name" required /></div>
          <div class="field"><label for="nc-phone">شماره موبایل (09...) *</label><input class="input ltr" id="nc-phone" required placeholder="09123456789" /></div>
          <div class="field"><label for="nc-bday">تولد (ماه/روز یا سال/ماه/روز)</label><input class="input ltr" id="nc-bday" placeholder="1374/09/14" /></div>
          <div class="field"><label for="nc-city">شهر</label><input class="input" id="nc-city" /></div>
          <div class="field"><label for="nc-ig">آیدی اینستاگرام</label><input class="input ltr" id="nc-ig" placeholder="username" /></div>
        </div>
        <div class="field"><label for="nc-note">یادداشت اولیه</label><textarea class="textarea" id="nc-note"></textarea></div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="nc-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ثبت و باز کردن پروفایل</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      let submitting = false;
      body.querySelector('#nc-cancel')?.addEventListener('click', close);
      body.querySelector('#nc-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (submitting) return;
        const name = cleanText(body.querySelector('#nc-name').value, 80);
        if (!name) {
          showToast('نام و نام خانوادگی مشتری الزامی است.', 'bad');
          body.querySelector('#nc-name')?.focus();
          return;
        }
        const phone = toCanonicalPhone(body.querySelector('#nc-phone').value);
        if (!phone) {
          showToast('شماره موبایل معتبر ایران (۱۱ رقمی با ۰۹) وارد کنید.', 'bad');
          body.querySelector('#nc-phone')?.focus();
          return;
        }
        // شماره موجود: روی پروفایل قبلی نوشته نمی‌شود
        const exists =
          (ctx.store.getState().customers || []).some((c) => toCanonicalPhone(c.phone) === phone) ||
          Boolean(crmRepo.getData().cx?.[phone]?.name);
        if (exists) {
          showToast('این شماره قبلاً ثبت شده؛ پروفایل موجود باز شد.', 'bad');
          close();
          ctx.actions.openCustomerProfile?.(phone);
          return;
        }
        submitting = true;
        let saved = false;
        const submitBtn = body.querySelector('#nc-form button[type="submit"]');
        showBusy('در حال ذخیره مشتری…', submitBtn);
        try {
          const city = cleanText(body.querySelector('#nc-city').value, 50);
          const instagram = cleanText(body.querySelector('#nc-ig').value, 50).replace(/^@+/, '');
          const note = cleanText(body.querySelector('#nc-note').value, 500);
          const bp = parseBirthdayInput(body.querySelector('#nc-bday').value);

          crmRepo.mutate((d) => {
            crmRepo.ensureCustomerCode(phone);
            d.cx[phone] = {
              ...(d.cx[phone] || { expenses: [] }),
              name,
              city,
              instagram,
              note,
              del: false,
            };
            if (bp.mmdd) d.crm[phone] = { mmdd: bp.mmdd, full: bp.full };
            d.cd[phone] = {
              ...(d.cd[phone] || { taste: {}, notes: [] }),
              sourceMask: (d.cd[phone]?.sourceMask || 0) | 1 | (bp.mmdd ? 2 : 0),
            };
          });
          close();
          showToast('مخاطب جدید ثبت شد.', 'ok');
          saved = true;
          ctx.actions.openCustomerProfile?.(phone);
        } finally {
          hideBusy(submitBtn);
          if (!saved) submitting = false;
        }
      });
    },
  });
}
