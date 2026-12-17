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
import { openDialog, showToast, renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import {
  SEARCH_DEBOUNCE_MS,
  renderLoadMoreFooter,
  bindProgressiveList,
} from '../ui/lazyList.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';

const CUS_PAGE_SIZE = 50;

const ui = {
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
  };

  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (!p.isPhoneOnlyLead) segCounts.all += 1;
    if (p.isBuyer) {
      buyersCnt += 1;
      segCounts.buyer += 1;
      if (p.tier === 'Gold' || p.tier === 'Pro' || p.tier === 'VIP') {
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
      if (k !== 'all' && k !== 'buyer' && k !== 'Gold' && k !== 'Pro' && k !== 'VIP') {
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

const SEGMENT_CHIPS = [
  { key: 'all', label: 'همه' },
  { key: 'buyer', label: 'خریدار' },
  { key: 'Gold', label: 'Gold' },
  { key: 'Pro', label: 'Pro' },
  { key: 'VIP', label: 'VIP' },
  { key: 'big_spender', label: 'پرخرید' },
  { key: 'loyal', label: 'وفادار' },
  { key: 'lapsed_buyer', label: 'خریدار قدیمی' },
  { key: 'churn', label: 'در خطر ریزش' },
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
  if (seg === 'Gold' || seg === 'Pro' || seg === 'VIP') return p.isBuyer && p.tier === seg;
  return p.tags.some((t) => t.key === seg);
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

  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canEdit = hasPermission(role, 'customers.edit');
  const canExportCsv = role.isAdmin || hasPermission(role, 'crm.export_csv') || hasPermission(role, 'customers.view');

  const allProfiles = buildAllCustomerProfiles(state);
  const queue = buildDailyCallQueue(allProfiles);

  const shortcutBar = `
    <section class="mob-dropdown-bar cus-mob-jump-bar">
      <label class="mob-dropdown-lbl" for="cus-jump-queue-select">⚡ پرش سریع به صف:</label>
      <select class="select mob-dropdown-select" id="cus-jump-queue-select" aria-label="پرش سریع به صف تماس">
        <option value="">— انتخاب صف تماس امروز —</option>
        <option value="birthday">🎂 تولد ۷ روز (${faNumber(queue.birthday.length)})</option>
        <option value="reminder">🔔 پیگیری امروز (${faNumber(queue.reminder.length)})</option>
        <option value="churn">⚠️ خطر ریزش (${faNumber(queue.churn.length)})</option>
        <option value="unshipped">📦 ارسال‌نشده ۷ روز+ (${faNumber(queue.unshipped.length)})</option>
      </select>
    </section>
    <div class="scroll-fade-wrap desk-only-grid">
      <section class="kpi-grid cus-shortcut-strip scroll-fade-x">
        <button type="button" class="kpi-card gold-bar" data-jump-queue="birthday">
          <span class="kpi-label">🎂 تولد ۷ روز</span>
          <strong class="kpi-value">${faNumber(queue.birthday.length)}</strong>
          <span class="kpi-sub">صف تماس تولد</span>
        </button>
        <button type="button" class="kpi-card warn" data-jump-queue="reminder">
          <span class="kpi-label">🔔 پیگیری امروز</span>
          <strong class="kpi-value">${faNumber(queue.reminder.length)}</strong>
          <span class="kpi-sub">یادآوری‌های باز</span>
        </button>
        <button type="button" class="kpi-card bad" data-jump-queue="churn">
          <span class="kpi-label">⚠️ خطر ریزش</span>
          <strong class="kpi-value">${faNumber(queue.churn.length)}</strong>
          <span class="kpi-sub">بیشترین فروش</span>
        </button>
        <button type="button" class="kpi-card info" data-jump-queue="unshipped">
          <span class="kpi-label">📦 ارسال‌نشده</span>
          <strong class="kpi-value">${faNumber(queue.unshipped.length)}</strong>
          <span class="kpi-sub">۷ روز+ بدون پیگیری</span>
        </button>
      </section>
    </div>
  `;

  const CUS_MORE_TABS = [
    { key: 'sales', icon: '💰', label: 'آمار فروش' },
    { key: 'report', icon: '📊', label: 'گزارش' },
    { key: 'notes', icon: '📝', label: 'یادداشت‌ها' },
    { key: 'calls', icon: '📞', label: 'آمار تماس‌ها' },
  ];
  const activeCusMore = CUS_MORE_TABS.find((t) => t.key === ui.subTab) || null;

  const subTabsBar = `
    <div class="chip-bar desk-subtabs" id="cus-subtabs">
      <button type="button" class="chip ${ui.subTab === 'list' ? 'active' : ''}" data-csub="list">👥 مشتریان</button>
      <button type="button" class="chip ${ui.subTab === 'birthdays' ? 'active' : ''}" data-csub="birthdays">🎂 تولدها</button>
      <button type="button" class="chip ${ui.subTab === 'club' ? 'active' : ''}" data-csub="club">🏅 باشگاه</button>
      <button type="button" class="chip ${ui.subTab === 'sales' ? 'active' : ''}" data-csub="sales">💰 آمار فروش</button>
      <button type="button" class="chip ${ui.subTab === 'report' ? 'active' : ''}" data-csub="report">📊 گزارش</button>
      <button type="button" class="chip ${ui.subTab === 'notes' ? 'active' : ''}" data-csub="notes">📝 یادداشت‌ها</button>
      <button type="button" class="chip ${ui.subTab === 'calls' ? 'active' : ''}" data-csub="calls">📞 آمار تماس‌ها</button>
    </div>
    <div class="mob-subtabs-4" role="tablist">
      <button type="button" class="mob-stab ${ui.subTab === 'list' ? 'active' : ''}" data-mob-csub="list">مشتریان</button>
      <button type="button" class="mob-stab ${ui.subTab === 'birthdays' ? 'active' : ''}" data-mob-csub="birthdays">تولدها</button>
      <button type="button" class="mob-stab ${ui.subTab === 'club' ? 'active' : ''}" data-mob-csub="club">باشگاه</button>
      <button type="button" class="mob-stab ${activeCusMore ? 'active' : ''}" id="cus-mob-more-tabs">
        ${activeCusMore ? esc(activeCusMore.label) : 'بیشتر'} ▾
      </button>
    </div>
  `;

  let filteredCalls = null;
  let analyticsBundle = null;
  if (ui.subTab === 'calls') {
    const crmData = crmRepo.getData();
    const cachedCalls = getCachedCallAnalyticsBundle(state, crmData, crmRepo.version, ui.callRange, 'cusca');
    filteredCalls = cachedCalls.filteredCalls;
    analyticsBundle = cachedCalls.analyticsBundle;
  }

  const canImportData = hasPermission(role, 'data.view');
  const canMsg = hasPermission(role, 'orders.message') || hasPermission(role, 'o.sms');
  const canCrm = hasPermission(role, 'crm.view');

  let bodyHtml = '';
  let listCtx = null;
  if (ui.subTab === 'list') {
    const built = renderListTab(allProfiles, canEdit, canExportCsv, canImportData);
    bodyHtml = built.html;
    listCtx = built;
  } else if (ui.subTab === 'birthdays') {
    const built = renderBirthdaysTab(allProfiles, canMsg);
    bodyHtml = built.html;
    listCtx = built;
  } else if (ui.subTab === 'club') {
    const built = renderClubTab(allProfiles, canMsg);
    bodyHtml = built.html;
    listCtx = built;
  } else if (ui.subTab === 'sales') bodyHtml = renderSalesTab(allProfiles);
  else if (ui.subTab === 'report') bodyHtml = renderReportTab(allProfiles);
  else if (ui.subTab === 'notes') {
    const built = renderNotesTab(allProfiles);
    bodyHtml = built.html;
    listCtx = built;
  } else bodyHtml = renderCallStatsTab(filteredCalls || [], analyticsBundle);

  const cusAlerts = [];
  if (canCrm && queue.pbx_missed.length > 0) {
    cusAlerts.push({
      level: 'bad',
      text: `${faNumber(queue.pbx_missed.length)} تماس از دست رفته خط در انتظار پیگیری`,
      attrs: 'data-cus-alert-q="pbx_missed"',
    });
  }
  if (canCrm && queue.reminder.length > 0) {
    cusAlerts.push({
      level: 'warn',
      text: `${faNumber(queue.reminder.length)} یادآوری پیگیری مشتری سررسید شده`,
      attrs: 'data-cus-alert-q="reminder"',
    });
  }
  if (queue.churn.length > 0) {
    cusAlerts.push({
      level: 'warn',
      text: `${faNumber(queue.churn.length)} مشتری وفادار در خطر ریزش`,
      attrs: 'data-cus-alert-seg="churn"',
    });
  }
  const unpaidProfilesCnt = allProfiles.filter((p) => p.totalRemaining > 0).length;
  if (unpaidProfilesCnt > 0) {
    cusAlerts.push({
      level: 'info',
      text: `${faNumber(unpaidProfilesCnt)} مشتری دارای مانده حساب تسویه‌نشده`,
      attrs: 'data-cus-alert-seg="buyer"',
    });
  }
  if (queue.birthday.length > 0) {
    cusAlerts.push({
      level: 'info',
      text: `${faNumber(queue.birthday.length)} تولد مشتری در ۷ روز آینده`,
      attrs: 'data-cus-alert-tab="birthdays"',
    });
  }

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="فضای کاری مشتری‌ها و ارتباط">
      <button type="button" class="ws-link-pill is-active" data-cus-ws="customers">👥 مشتری‌ها</button>
      ${canCrm ? '<button type="button" class="ws-link-pill" data-cus-ws="crm">💬 ارتباط با مشتری</button>' : ''}
      <button type="button" class="ws-link-pill" data-cus-ws="orders">🛍️ سفارش‌ها</button>
    </div>
    ${canCrm ? shortcutBar : ''}
    <section class="panel pad-sm">
      ${subTabsBar}
    </section>
    ${renderSectionAlertsHtml(cusAlerts, 'هشدار مشتری‌ها')}
    <div id="cus-tab-body" class="stack">${bodyHtml}</div>
  `;

  root.querySelectorAll('[data-cus-ws]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.cusWs;
      if (target && target !== 'customers') ctx.navigate(target);
    });
  });

  root.querySelectorAll('[data-cus-alert-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.actions.openCrmQueueBucket?.(btn.dataset.cusAlertQ);
    });
  });
  root.querySelectorAll('[data-cus-alert-seg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.subTab = 'list';
      ui.segment = btn.dataset.cusAlertSeg || 'all';
      ui.limit = CUS_PAGE_SIZE;
      renderCustomersView(root, ctx);
    });
  });
  root.querySelectorAll('[data-cus-alert-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.subTab = btn.dataset.cusAlertTab || 'list';
      renderCustomersView(root, ctx);
    });
  });

  // پرش به صف تماس در CRM
  root.querySelector('#cus-jump-queue-select')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (val) ctx.actions.openCrmQueueBucket?.(val);
  });
  root.querySelectorAll('[data-jump-queue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.actions.openCrmQueueBucket?.(btn.dataset.jumpQueue);
    });
  });

  // تغییر زیرتب
  root.querySelectorAll('[data-csub], [data-mob-csub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.subTab = btn.dataset.csub || btn.dataset.mobCsub;
      ui.birthdaysLimit = CUS_PAGE_SIZE;
      ui.notesLimit = CUS_PAGE_SIZE;
      renderCustomersView(root, ctx);
    });
  });

  root.querySelector('#cus-mob-more-tabs')?.addEventListener('click', () => {
    openDialog({
      title: '👥 بخش‌های دیگر مشتری‌ها',
      bottomSheet: true,
      html: `
        <div class="old-menu-grid">
          ${CUS_MORE_TABS.map(
            (t) => `<button type="button" class="old-menu-tile ${ui.subTab === t.key ? 'is-fav-tile' : ''}" data-cus-mpick="${esc(t.key)}">
              <span class="old-menu-ic" aria-hidden="true">${t.icon}</span>
              <span class="old-menu-lbl">${esc(t.label)}</span>
            </button>`
          ).join('')}
        </div>
      `,
      onMount(body, close) {
        body.querySelectorAll('[data-cus-mpick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            ui.subTab = btn.dataset.cusMpick;
            ui.birthdaysLimit = CUS_PAGE_SIZE;
            ui.notesLimit = CUS_PAGE_SIZE;
            close();
            renderCustomersView(root, ctx);
          });
        });
      },
    });
  });

  // رویدادهای واگذار‌شده (Event Delegation) برای پروفایل، تبریک تولد و پیام باشگاه
  root.querySelector('#cus-tab-body')?.addEventListener('click', (e) => {
    const bdayBtn = e.target.closest('[data-bday-msg]');
    if (bdayBtn) {
      const p = allProfiles.find((x) => x.phone === bdayBtn.dataset.bdayMsg);
      if (p) ctx.actions.openMessageCenter({ phone: p.displayPhone, name: p.name, templateId: 'tpl_birthday' });
      return;
    }
    const clubBtn = e.target.closest('[data-club-msg]');
    if (clubBtn) {
      const p = allProfiles.find((x) => x.phone === clubBtn.dataset.clubMsg);
      if (!p) return;
      ctx.actions.openMessageCenter({
        phone: p.displayPhone,
        name: p.name,
        templateId: 'tpl_club',
        extraContext: {
          tier: p.tier,
          points: faNumber(p.points),
          nextGap:
            p.nextTier && p.nextTier.remaining > 0
              ? `${faNumber(p.nextTier.remaining)} امتیاز تا سطح ${p.nextTier.name}`
              : 'بالاترین سطح باشگاه (Gold) 👑',
          code: p.code,
        },
      });
      return;
    }
    if (e.target.closest('[data-tier-breakdown]')) return;
    const profEl = e.target.closest('[data-open-profile]');
    if (profEl) {
      ctx.actions.openCustomerProfile?.(profEl.dataset.openProfile);
    }
  });

  bindSubTabEvents(root, ctx, allProfiles, analyticsBundle, listCtx);
}

function renderCustomerCardHtml(p) {
  const isVip = p.tier === 'Gold' || p.orderCount >= 3;
  const cardTone = p.totalRemaining > 0 ? 'warn' : p.tier === 'Gold' ? 'gold' : p.isBuyer ? 'ok' : 'info';
  const remBadge = formatCustomerRemainingBadge(p.paymentTotals);
  return renderEntityCard({
    tone: cardTone,
    classes: 'clickable-card',
    attrs: `data-open-profile="${esc(p.phone)}"`,
    leadingHtml: `<div class="avatar-badge ${isVip ? 'vip' : ''}">${esc((p.name || 'م').trim().charAt(0) || 'م')}${isVip ? '<span class="avatar-crown" title="مشتری ویژه">👑</span>' : ''}</div>`,
    codeHtml: `<span class="u-code-pill">#${faNumber(p.code)}</span>`,
    titleHtml: esc(p.name),
    badgeHtml: renderTierBadgeButton(p.tierInfo || { orderCount: p.orderCount, totalAmount: p.netSales }, { compact: true, showPoints: true, customerName: p.name }),
    statusHtml: remBadge || (p.isBuyer ? `<span class="pill pill-ok">${faNumber(p.orderCount)} سفارش</span>` : '<span class="pill pill-muted">مخاطب</span>'),
    metaItems: [
      `<span class="ltr mono">${esc(p.displayPhone)}</span>`,
      p.city ? `<span>📍 ${esc(p.city)}</span>` : '',
      p.lastOrderDate ? `<span>آخرین خرید: ${displayJalali(p.lastOrderDate)}</span>` : '',
    ],
    financeHtml: `<div class="toolbar justify-between"><span>فروش خالص: <strong class="toman-amt">${formatToman(p.netSales)}</strong></span><span class="toolbar gap-xs">${p.tags.slice(0, 2).map((t) => `<span class="pill pill-${esc(t.tone)}">${esc(t.label)}</span>`).join('')}</span></div>`,
    stripHtml: p.lapsedSubtitle ? `<div class="small pill pill-warn">🕰️ ${esc(p.lapsedSubtitle)}</div>` : '',
  });
}

function renderCustomerTableRowHtml(p) {
  const remBadge = formatCustomerRemainingBadge(p.paymentTotals);
  return `<tr class="clickable-row" data-open-profile="${esc(p.phone)}">
    <td>
      <div class="toolbar gap-xs">
        <strong class="u-code-pill">#${faNumber(p.code)}</strong>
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

function renderListTab(allProfiles, canEdit, canExportCsv, canImportData = false) {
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
            کل پروفایل‌ها: ${faNumber(allProfiles.length)} · خریداران: ${faNumber(buyersCnt)} · مخاطبان و سرنخ‌ها: ${faNumber(leadsCnt)} · پرسشنامه: ${faNumber(questCnt)} · معرفی‌شده: ${faNumber(refCnt)}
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
            <input class="input ltr w-date" id="cus-dfrom" placeholder="آخرین خرید از" value="${esc(ui.dateFrom)}" />
            <button type="button" class="btn btn-sm" data-jalali-trigger="cus-dfrom" aria-label="تقویم شروع">📅</button>
            <input class="input ltr w-date" id="cus-dto" placeholder="تا تاریخ" value="${esc(ui.dateTo)}" />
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
            ? `<div class="u-card-grid" id="cus-list-container">
                ${visible.map(renderCustomerCardHtml).join('')}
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

function renderBirthdaysTab(allProfiles, canMsg = true) {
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
  const cardTone = p.tier === 'Gold' ? 'gold' : p.tier === 'Pro' ? 'info' : 'warn';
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

function renderClubTab(allProfiles, canMsg = true) {
  const buyers = [];
  let goldCnt = 0;
  let proCnt = 0;
  let vipCnt = 0;
  for (let i = 0; i < allProfiles.length; i += 1) {
    const p = allProfiles[i];
    if (!p.isBuyer) continue;
    buyers.push(p);
    if (p.tier === 'Gold') goldCnt += 1;
    else if (p.tier === 'Pro') proCnt += 1;
    else if (p.tier === 'VIP') vipCnt += 1;
  }
  buyers.sort((a, b) => b.points - a.points);

  const filtered = ui.clubTier === 'all' ? buyers : buyers.filter((p) => p.tier === ui.clubTier);
  const visible = filtered.slice(0, ui.clubLimit);

  const html = `
    <section class="kpi-grid mob-kpi-3 club-tier-kpis">
      <button type="button" class="kpi-card gold-bar ${ui.clubTier === 'Gold' ? 'is-active-tier' : ''}" data-club-tier="Gold">
        <span class="kpi-label">👑 Gold · ۱۰۰+</span>
        <strong class="kpi-value">${faNumber(goldCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card info ${ui.clubTier === 'Pro' ? 'is-active-tier' : ''}" data-club-tier="Pro">
        <span class="kpi-label">💎 Pro · ۵۰–۱۰۰</span>
        <strong class="kpi-value">${faNumber(proCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card warn ${ui.clubTier === 'VIP' ? 'is-active-tier' : ''}" data-club-tier="VIP">
        <span class="kpi-label">⭐ VIP · ۰–۴۹</span>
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

function renderSalesTab(allProfiles) {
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

function renderReportTab(allProfiles) {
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

function renderNotesTab(allProfiles) {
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

function renderCallStatsTab(filteredCalls, analyticsBundle) {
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

function bindSubTabEvents(root, ctx, allProfiles, analyticsBundle, listCtx = null) {
  attachJalaliPickers(root);
  bindViewToggleEvents(root, 'customers', () => renderCustomersView(root, ctx));
  if (ui.subTab === 'calls' && analyticsBundle) {
    bindCallAnalyticsDashboardEvents(root, {
      ...analyticsBundle,
      onRerender: () => renderCustomersView(root, ctx),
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
      renderCustomersView(root, ctx);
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
    renderCustomersView(root, ctx);
  });
  root.querySelector('#cus-dfrom')?.addEventListener('change', (e) => {
    ui.dateFrom = e.target.value.trim();
    renderCustomersView(root, ctx);
  });
  root.querySelector('#cus-dto')?.addEventListener('change', (e) => {
    ui.dateTo = e.target.value.trim();
    renderCustomersView(root, ctx);
  });

  root.querySelector('#cus-seg-select')?.addEventListener('change', (e) => {
    ui.segment = e.target.value || 'all';
    ui.limit = CUS_PAGE_SIZE;
    renderCustomersView(root, ctx);
  });

  root.querySelectorAll('[data-cseg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.segment = btn.dataset.cseg;
      ui.limit = CUS_PAGE_SIZE;
      renderCustomersView(root, ctx);
    });
  });

  // بارگذاری تدریجی با اسکرول و دکمه «نمایش ۵۰ تای بعدی» بدون بازسازی کل صفحه
  if (ui.subTab === 'list' && listCtx) {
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
          .map(listCtx.viewMode === 'c' ? renderCustomerCardHtml : renderCustomerTableRowHtml)
          .join('');
        box.insertAdjacentHTML('beforeend', html);
      },
    });
  } else if (ui.subTab === 'birthdays' && listCtx) {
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
  } else if (ui.subTab === 'club' && listCtx) {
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
  } else if (ui.subTab === 'notes' && listCtx) {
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
      renderCustomersView(root, ctx);
    });
  });
}

function openNewContactModal(ctx) {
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
        submitting = true;
        const submitBtn = body.querySelector('#nc-form button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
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
        ctx.actions.openCustomerProfile?.(phone);
      });
    },
  });
}
