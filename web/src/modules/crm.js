/**
 * ماژول «CRM (عملیات روزانه اپراتور، صف تماس ۸گانه، سلیقه‌ها، کارت‌های CRM و ایمپورت ۱۸ ستونی)»
 *
 * پیاده‌سازی دقیق بخش‌های ۶، ۸، ۹، ۱۱ و ۱۴:
 * - ۶ زیرتب: 📞 تماس‌ها · 🎨 سلیقه‌ها · 📇 مشتریان CRM · 📊 آمار تولد و تماس · 💰 اثر تماس‌ها بر فروش · ⬆️ ایمپورت
 * - میز کار اپراتور با ساخت خودکار صف تماس روزانه در ۸ دسته دقیق
 * - فرم ثبت تماس با جستجوی زنده مشتری، نمایش سابقه، ساخت خودکار یادآوری و ویرایش هم‌زمان سلیقه
 */

import { esc, cleanText, uid, safeUrl, hasPermission } from '../core/security.js';
import {
  faNumber,
  formatToman,
  normalizePersian,
  toJalaliISO,
  displayJalali,
} from '../core/jalali.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  buildDailyCallQueue,
  collectTasteAnalytics,
  splitTasteValues,
  toCanonicalPhone,
  formatDisplayPhone,
  addDaysToJalali,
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
import { openDialog, showToast, renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import { contactActionsHtml } from '../ui/contactActions.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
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
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';
import {
  renderTelefonchyTabHtml,
  bindTelefonchyTabEvents,
  TELEFONCHY_PAGE_SIZE,
} from './crmTelefonchyTab.js';

const CRM_PAGE_SIZE = 50;
let crmCardsSearchTimer = null;

const crmUi = {
  subTab: 'calls', // 'calls' | 'telefonchy' | 'tastes' | 'cards' | 'stats' | 'sales_impact' | 'import'
  queueBucket: 'all',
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
    ],
  },
  {
    key: 'sales',
    label: '💰 فروش',
    buckets: [
      { key: 'lapsed', label: '🕰️ مشتری قدیمی', tone: 'warn' },
      { key: 'churn', label: '⚠️ ریزش', tone: 'bad' },
      { key: 'retry', label: '🔁 تلاش مجدد', tone: 'warn' },
      { key: 'lead', label: '🎯 سرنخ', tone: 'gold' },
    ],
  },
];

const QUEUE_META = [
  ...QUEUE_GROUPS.flatMap((g) => g.buckets),
  { key: 'telefonchy_in', label: '📞 ورودی تلفنچی', tone: 'info' },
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

export function renderCrmView(root, ctx) {
  const role = ctx.store.getRoleState();
  if (!isPrivateAccessAllowed(ctx.store) || (!role?.isAdmin && !hasPermission(role, 'crm.view'))) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به میز کار CRM و تماس‌ها محدود است</strong>
        <p class="small muted">دسترسی اطلاعات خصوصی یا مشاهده‌ی تماس‌ها برای کاربر فعلی فعال نیست.</p>
      </section>
    `;
    return;
  }

  const state = ctx.store.getState();
  const needsProfiles = crmUi.subTab !== 'import';
  const profiles = needsProfiles ? buildAllCustomerProfiles(state) : [];

  let filteredCalls = null;
  let analyticsBundle = null;
  if (crmUi.subTab === 'stats' || crmUi.subTab === 'sales_impact') {
    const crmData = crmRepo.getData();
    const cachedCalls = getCachedCallAnalyticsBundle(state, crmData, crmRepo.version, crmUi.callRange, 'crmca');
    filteredCalls = cachedCalls.filteredCalls;
    analyticsBundle = cachedCalls.analyticsBundle;
  }

  let tabBody = '';
  let listCtx = null;
  if (crmUi.subTab === 'calls') {
    const queue = buildDailyCallQueue(profiles);
    const built = renderCallsDeskTab(state, queue);
    tabBody = built.html;
    listCtx = built;
  } else if (crmUi.subTab === 'telefonchy') {
    const pbxCalls = crmRepo.getData().pbxCalls || [];
    const built = renderTelefonchyTabHtml(pbxCalls, state, profiles, crmUi.tf, {
      isAdmin: Boolean(role?.isAdmin),
      manualCalls: state.calls || [],
    });
    tabBody = built.html;
    listCtx = built;
  } else if (crmUi.subTab === 'tastes') {
    const tasteStats = collectTasteAnalytics(profiles);
    const built = renderTastesTab(profiles, tasteStats);
    tabBody = built.html;
    listCtx = built;
  } else if (crmUi.subTab === 'cards') {
    const built = renderCrmCardsTab(profiles, role);
    tabBody = built.html;
    listCtx = built;
  } else if (crmUi.subTab === 'stats') {
    tabBody = renderBirthdayAndCallStatsTab(profiles, filteredCalls || [], analyticsBundle);
  } else if (crmUi.subTab === 'sales_impact') {
    tabBody = renderSalesImpactTab(profiles, analyticsBundle);
  } else {
    tabBody = renderImportTab();
  }

  const CRM_MORE_TABS = [
    { key: 'telefonchy', icon: '📞', label: 'تلفنچی' },
    { key: 'tastes', icon: '🎨', label: 'سلیقه‌ها' },
    { key: 'sales_impact', icon: '💰', label: 'اثر تماس بر فروش' },
    { key: 'import', icon: '📥', label: 'ورود فایل CRM' },
  ];
  const activeCrmMore = CRM_MORE_TABS.find((t) => t.key === crmUi.subTab) || null;

  const canExport =
    role.isAdmin ||
    role.permissions?.includes('*') ||
    role.permissions?.includes('crm.export_csv') ||
    role.permissions?.includes('crm.view');
  const canDlTpl =
    role.isAdmin ||
    role.permissions?.includes('*') ||
    role.permissions?.includes('crm.download_template') ||
    role.permissions?.includes('crm.view');

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط با مشتری‌ها و ارتباط">
      <button type="button" class="ws-link-pill" data-ws-nav="customers">👥 مشتری‌ها</button>
      <button type="button" class="ws-link-pill active" data-ws-nav="crm">💬 ارتباط با مشتری</button>
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
    </div>

    <section class="panel crm-head-panel">
      <div class="panel-header crm-top-row">
        <h3>💬 ارتباط با مشتری</h3>
        <div class="toolbar crm-top-actions">
          <button type="button" class="btn btn-primary btn-sm" id="crm-new-call-btn">＋ ثبت تماس</button>
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="crm-kebab-btn" aria-label="امکانات بیشتر ارتباط" aria-expanded="false">⋮</button>
            <div class="mob-kebab-menu" id="crm-kebab-menu">
              <button type="button" class="btn btn-sm" id="crm-single-msg-btn">✉️ پیام تکی</button>
              <button type="button" class="btn btn-gold btn-sm" id="crm-bulk-msg-btn">📨 پیام انبوه</button>
              <button type="button" class="btn btn-sm" id="crm-support-btn">🎧 پشتیبانی</button>
              ${canExport ? '<button type="button" class="btn btn-sm" id="crm-exp-18">⬇️ خروجی CRM (۱۸ ستون)</button>' : ''}
              ${canDlTpl ? '<button type="button" class="btn btn-sm" id="crm-dl-tpl18">📄 نمونه فایل CRM</button>' : ''}
            </div>
          </div>
        </div>
      </div>

      <!-- تب‌های دسکتاپ -->
      <div class="chip-bar desk-subtabs">
        <button type="button" class="chip ${crmUi.subTab === 'calls' ? 'active' : ''}" data-ksub="calls">📞 تماس‌ها و یادآورها</button>
        <button type="button" class="chip ${crmUi.subTab === 'telefonchy' ? 'active' : ''}" data-ksub="telefonchy">📞 تلفنچی</button>
        <button type="button" class="chip ${crmUi.subTab === 'cards' ? 'active' : ''}" data-ksub="cards">📇 مخاطبان CRM</button>
        <button type="button" class="chip ${crmUi.subTab === 'stats' ? 'active' : ''}" data-ksub="stats">📊 آمار تولد و تماس</button>
        <button type="button" class="chip ${crmUi.subTab === 'tastes' ? 'active' : ''}" data-ksub="tastes">🎨 سلیقه‌ها</button>
        <button type="button" class="chip ${crmUi.subTab === 'sales_impact' ? 'active' : ''}" data-ksub="sales_impact">💰 اثر تماس‌ها بر فروش</button>
        <button type="button" class="chip ${crmUi.subTab === 'import' ? 'active' : ''}" data-ksub="import">📥 ورود فایل CRM / تماس</button>
      </div>

      <!-- نوار ۴ تب فشرده موبایل (تماس‌ها · مشتریان · آمار · بیشتر ▾) -->
      <div class="mob-subtabs-4" role="tablist">
        <button type="button" class="mob-stab ${crmUi.subTab === 'calls' ? 'active' : ''}" data-mob-ksub="calls">تماس‌ها</button>
        <button type="button" class="mob-stab ${crmUi.subTab === 'cards' ? 'active' : ''}" data-mob-ksub="cards">مشتریان</button>
        <button type="button" class="mob-stab ${crmUi.subTab === 'stats' ? 'active' : ''}" data-mob-ksub="stats">آمار</button>
        <button type="button" class="mob-stab ${activeCrmMore ? 'active' : ''}" id="crm-mob-more-tabs">
          ${activeCrmMore ? esc(activeCrmMore.label) : 'بیشتر'} ▾
        </button>
      </div>
    </section>

    <div id="crm-tab-body" class="stack">${tabBody}</div>
  `;

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'crm') ctx.navigate(target);
    });
  });

  const kebabBtn = root.querySelector('#crm-kebab-btn');
  const kebabMenu = root.querySelector('#crm-kebab-menu');
  kebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = kebabMenu?.classList.toggle('is-open');
    kebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('crm-kebab');
  });

  root.querySelector('#crm-new-call-btn')?.addEventListener('click', () => openCallFormModal(ctx));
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
  root.querySelector('#crm-exp-18')?.addEventListener('click', () => {
    kebabMenu?.classList.remove('is-open');
    const allProfiles = profiles.length ? profiles : buildAllCustomerProfiles(ctx.store.getState());
    exportCrm18Csv(allProfiles);
    showToast('خروجی ۱۸ ستونی CRM با موفقیت دانلود شد.', 'ok');
  });
  root.querySelector('#crm-dl-tpl18')?.addEventListener('click', () => {
    kebabMenu?.classList.remove('is-open');
    downloadCrmEmptyTemplate();
    showToast('فایل نمونه خالی ۱۸ ستونی دانلود شد.', 'ok');
  });
  root.querySelector('#crm-mob-more-tabs')?.addEventListener('click', () => {
    openDialog({
      title: '💬 بخش‌های دیگر ارتباط با مشتری',
      bottomSheet: true,
      html: `
        <div class="old-menu-grid">
          ${CRM_MORE_TABS.map(
            (t) => `<button type="button" class="old-menu-tile ${crmUi.subTab === t.key ? 'is-fav-tile' : ''}" data-crm-mpick="${esc(t.key)}">
              <span class="old-menu-ic" aria-hidden="true">${t.icon}</span>
              <span class="old-menu-lbl">${esc(t.label)}</span>
            </button>`
          ).join('')}
        </div>
      `,
      onMount(body, close) {
        body.querySelectorAll('[data-crm-mpick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            crmUi.subTab = btn.dataset.crmMpick;
            close();
            renderCrmView(root, ctx);
          });
        });
      },
    });
  });
  root.querySelectorAll('[data-ksub], [data-mob-ksub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.subTab = btn.dataset.ksub || btn.dataset.mobKsub;
      renderCrmView(root, ctx);
    });
  });

  // رویدادهای واگذارشده برای پروفایل و ثبت گزارش تماس (پشتیبانی کامل از ردیف‌های اضافه‌شده با اسکرول)
  root.querySelector('#crm-tab-body')?.addEventListener('click', (e) => {
    const logBtn = e.target.closest('[data-q-log]');
    if (logBtn) {
      e.stopPropagation();
      openCallFormModal(ctx, {
        phone: formatDisplayPhone(logBtn.dataset.qLog),
        name: logBtn.dataset.qName,
        topic: logBtn.dataset.qTopic,
      });
      return;
    }
    const profEl = e.target.closest('[data-open-profile]');
    if (profEl) {
      ctx.actions.openCustomerProfile?.(profEl.dataset.openProfile);
    }
  });

  bindCrmSubTabEvents(root, ctx, profiles, analyticsBundle, listCtx);
}

function renderQueueCardHtml(row) {
  const isTf = row.isTelefonchy || row.type === 'telefonchy_in' || row.via === 'telefonchy';
  return renderEntityCard({
    tone: row.meta.tone === 'bad' ? 'bad' : row.meta.tone === 'warn' ? 'warn' : row.meta.tone === 'gold' ? 'gold' : row.meta.tone === 'ok' ? 'ok' : 'info',
    classes: 'queue-row',
    titleHtml: esc(row.name),
    statusHtml: `<div class="toolbar gap-xs">${isTf ? '<span class="pill pill-info">📞 ورودی تلفنچی</span>' : ''}<span class="pill pill-${esc(row.meta.tone)}">${esc(row.meta.label)}</span></div>`,
    metaItems: [
      `<span class="ltr mono">${esc(formatDisplayPhone(row.phone))}</span>`,
      `<span>موضوع: <strong>${esc(row.suggestedTopic)}</strong></span>`,
    ],
    highlightHtml: `<span class="small">${esc(row.reason)}</span>`,
    actionsHtml: `
      <div class="toolbar gap-xs">
        ${contactActionsHtml({ phone: formatDisplayPhone(row.phone), name: row.name, canMessage: true })}
        <button type="button" class="btn btn-sm btn-gold" data-q-log="${esc(row.phone)}" data-q-name="${esc(row.name)}" data-q-topic="${esc(row.suggestedTopic)}">✍️ ثبت گزارش</button>
        <button type="button" class="btn btn-sm btn-primary" data-open-profile="${esc(row.phone)}">پروفایل</button>
      </div>
    `,
  });
}

function renderQueueTableRowHtml(row) {
  const isTf = row.isTelefonchy || row.type === 'telefonchy_in' || row.via === 'telefonchy';
  return `<tr>
    <td>
      <strong>${esc(row.name)}</strong>
      <div class="small muted ltr">${esc(formatDisplayPhone(row.phone))}</div>
    </td>
    <td>
      <div class="toolbar gap-xs">
        ${isTf ? '<span class="pill pill-info">📞 ورودی تلفنچی</span>' : ''}
        <span class="pill pill-${esc(row.meta.tone)}">${esc(row.meta.label)}</span>
      </div>
      <div class="small muted mt-1">${esc(row.reason)}</div>
    </td>
    <td class="col-hide-sm small">${esc(row.suggestedTopic)}</td>
    <td>
      <div class="toolbar gap-xs">
        ${contactActionsHtml({ phone: formatDisplayPhone(row.phone), name: row.name, canMessage: true, compact: true })}
        <button type="button" class="btn btn-sm btn-gold" data-q-log="${esc(row.phone)}" data-q-name="${esc(row.name)}" data-q-topic="${esc(row.suggestedTopic)}">✍️</button>
        <button type="button" class="btn btn-sm btn-primary" data-open-profile="${esc(row.phone)}">پروفایل</button>
      </div>
    </td>
  </tr>`;
}

function renderRecentCallCardHtml(c) {
  const isTf = c?.via === 'telefonchy' || String(c?.topic || '').includes('تلفنچی');
  return `
    <article class="order-card">
      <div class="order-card-top">
        <div>
          <strong>${c.direction === 'inbound' ? '📲' : '📞'} ${esc(c.customerName)}</strong>
          <div class="small muted"><span class="ltr">${esc(formatDisplayPhone(c.phone))}</span> · اپراتور: ${esc(c.operator)} · ${displayJalali(c.date)} ${esc(c.time || '')}</div>
        </div>
        <div class="toolbar gap-xs">
          ${isTf ? '<span class="pill pill-info">📞 ورودی تلفنچی</span>' : ''}
          <span class="pill pill-${esc(resultTone(c.result))}">${esc(c.result || '—')}</span>
        </div>
      </div>
      <div class="small"><strong>${esc(c.topic)}:</strong> ${esc(c.summary || 'بدون توضیح')}</div>
      <div class="order-actions">
        <button type="button" class="btn btn-sm" data-open-profile="${esc(toCanonicalPhone(c.phone))}">باز کردن پروفایل</button>
      </div>
    </article>`;
}

function renderCallsDeskTab(state, queue) {
  const tfPhones = new Set(
    (queue.telefonchy_in || []).map((r) => toCanonicalPhone(r.phone)).filter(Boolean)
  );
  for (const c of crmRepo.getData().pbxCalls || []) {
    if (c?.via === 'telefonchy' && c.phone) {
      const canon = toCanonicalPhone(c.phone);
      if (canon) tfPhones.add(canon);
    }
  }

  const allRows = QUEUE_META.flatMap((m) =>
    (queue[m.key] || []).map((r) => ({
      ...r,
      meta: m,
      isTelefonchy: r.type === 'telefonchy_in' || r.via === 'telefonchy' || tfPhones.has(toCanonicalPhone(r.phone)),
    }))
  );
  const visibleRows =
    crmUi.queueBucket === 'all'
      ? allRows
      : allRows.filter((r) => r.type === crmUi.queueBucket);
  const pagedQueue = visibleRows.slice(0, crmUi.queueLimit);
  const pagedCalls = state.calls.slice(0, crmUi.callsLimit);
  const viewMode = getSavedViewMode('crm', 'c');

  const crmAlerts = [];
  const qa = (key, level, text) => {
    const n = (queue[key] || []).length;
    if (n) crmAlerts.push({ level, text: `${faNumber(n)} ${text}`, attrs: `data-qbuck="${key}"` });
  };
  qa('pbx_missed', 'bad', 'تماس ورودی از دست رفته (بدون پاسخ‌گویی)');
  if ((queue.telefonchy_in || []).length) {
    crmAlerts.push({
      level: 'info',
      text: `${faNumber(queue.telefonchy_in.length)} تماس ورودی تلفنچی در انتظار پیگیری`,
      attrs: 'data-go-ksub="telefonchy"',
    });
  }
  qa('reminder', 'warn', 'پیگیری موعد امروز');
  qa('birthday', 'warn', 'تولد مشتری در ۷ روز آینده');
  qa('unshipped', 'warn', 'سفارش ارسال‌نشده بدون پیگیری');
  qa('churn', 'warn', 'مشتری در خطر ریزش');
  qa('retry', 'info', 'تماس بی‌پاسخ برای تماس مجدد');

  const html = `
    ${renderSectionAlertsHtml(crmAlerts, 'هشدار ارتباط')}
    <section class="panel">
      <div class="panel-header">
        <h3>📋 صف تماس روزانه خودکار اپراتور (${faNumber(allRows.length)} مورد)</h3>
        ${renderViewToggleHtml('crm', viewMode)}
      </div>

      <div class="mob-dropdown-bar">
        <label class="mob-dropdown-lbl" for="crm-queue-select">📋 صف تماس:</label>
        <select class="select mob-dropdown-select" id="crm-queue-select" aria-label="انتخاب دسته صف تماس">
          <option value="all" ${crmUi.queueBucket === 'all' ? 'selected' : ''}>همه صف (${faNumber(allRows.length)})</option>
          ${QUEUE_GROUPS.map(
            (g) => `<optgroup label="${esc(g.label)}">
              ${g.buckets
                .map(
                  (m) => `<option value="${esc(m.key)}" ${crmUi.queueBucket === m.key ? 'selected' : ''}>${esc(m.label)} (${faNumber((queue[m.key] || []).length)})</option>`
                )
                .join('')}
            </optgroup>`
          ).join('')}
        </select>
      </div>

      <div class="scroll-fade-wrap desk-only-chips">
        <div class="chip-bar mob-scroll-chips scroll-fade-x">
          <button type="button" class="chip ${crmUi.queueBucket === 'all' ? 'active' : ''}" data-qbuck="all">
            همه صف (${faNumber(allRows.length)})
          </button>
          ${QUEUE_GROUPS.map(
            (g) => `<span class="small muted fw-bold">${esc(g.label)}</span>${g.buckets
              .map(
                (m) => `<button type="button" class="chip ${crmUi.queueBucket === m.key ? 'active' : ''}" data-qbuck="${esc(m.key)}">
                  ${esc(m.label)} (${faNumber((queue[m.key] || []).length)})
                </button>`
              )
              .join('')}`
          ).join('')}
        </div>
      </div>

      ${
        pagedQueue.length
          ? viewMode === 'c'
            ? `<div class="u-card-grid" id="crm-queue-container">
                ${pagedQueue.map(renderQueueCardHtml).join('')}
              </div>`
            : `<div class="table-wrap">
                <table class="data-table u-list-table">
                  <thead>
                    <tr>
                      <th>مشتری</th>
                      <th>دسته و علت</th>
                      <th class="col-hide-sm">موضوع پیشنهادی</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody id="crm-queue-container">
                    ${pagedQueue.map(renderQueueTableRowHtml).join('')}
                  </tbody>
                </table>
              </div>`
          : '<div class="empty-state"><strong>عالی! 🎉</strong><span>صف تماس این دسته خالی است.</span></div>'
      }
      ${
        visibleRows.length > pagedQueue.length
          ? `<div class="toolbar justify-center mt-2" data-lazy-footer="crm-queue-more">
              <button type="button" class="btn btn-sm" id="crm-queue-more" data-lazy-more="1">نمایش ${faNumber(Math.min(CRM_PAGE_SIZE, visibleRows.length - pagedQueue.length))} تای بعدی (${faNumber(pagedQueue.length)} از ${faNumber(visibleRows.length)})</button>
            </div>`
          : ''
      }
    </section>

    <section class="panel">
      <h3>📞 آخرین تماس‌های ثبت‌شده (${faNumber(state.calls.length)})</h3>
      ${
        pagedCalls.length
          ? `<div class="stack" id="crm-calls-container">
              ${pagedCalls.map(renderRecentCallCardHtml).join('')}
            </div>
            ${
              state.calls.length > pagedCalls.length
                ? `<div class="toolbar justify-center mt-2" data-lazy-footer="crm-calls-more">
                    <button type="button" class="btn btn-sm" id="crm-calls-more" data-lazy-more="1">نمایش ${faNumber(Math.min(CRM_PAGE_SIZE, state.calls.length - pagedCalls.length))} تای بعدی (${faNumber(pagedCalls.length)} از ${faNumber(state.calls.length)})</button>
                  </div>`
                : ''
            }`
          : '<p class="muted small">هنوز تماسی ثبت نشده است.</p>'
      }
    </section>
  `;
  return {
    html,
    queueItems: visibleRows,
    queueShown: pagedQueue.length,
    callsItems: state.calls,
    callsShown: pagedCalls.length,
    viewMode,
  };
}

function renderTasteCardHtml(p) {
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

function renderTastesTab(profiles, tasteStats) {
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

      <div class="chip-bar desk-only-chips">
        <button type="button" class="chip ${!crmUi.tasteSelectedVal && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="">همه مقادیر</button>
        ${chips
          .map(
            (ch) => `<button type="button" class="chip ${crmUi.tasteSelectedVal === ch.val && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="${esc(ch.val)}">
              ${esc(ch.val)} (${faNumber(ch.count)})
            </button>`
          )
          .join('')}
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

function renderCrmCardHtml(p) {
  return renderEntityCard({
    tone: p.hasNoAnswerNote ? 'bad' : p.totalRemaining > 0 ? 'warn' : p.isBuyer ? 'ok' : 'info',
    classes: 'clickable-card',
    attrs: `data-open-profile="${esc(p.phone)}"`,
    codeHtml: `<span class="u-code-pill">#${faNumber(p.code)}</span>`,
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
    bodyHtml: `
      <div class="small stack">
        ${p.taste.budget ? `<div>💰 بودجه: ${esc(p.taste.budget)}</div>` : ''}
        ${p.feedback ? `<div>💬 نظر: ${esc(p.feedback)}</div>` : ''}
        ${p.expertNotes[0] ? `<div class="muted">📝 ${esc(p.expertNotes[0].text)}</div>` : ''}
      </div>
    `,
  });
}

function renderCrmTableRowHtml(p) {
  return `<tr class="clickable-row" data-open-profile="${esc(p.phone)}">
    <td>
      <strong class="u-code-pill">#${faNumber(p.code)}</strong>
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

function renderCrmCardsTab(profiles, role) {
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

  const html = `
    <section class="panel">
      <div class="panel-header">
        <h3>📇 کارت‌های مشتریان CRM (${faNumber(visible.length)})</h3>
        <div class="toolbar">
          ${renderViewToggleHtml('crm', viewMode)}
        </div>
      </div>

      <input
        type="search"
        class="input"
        id="crm-cards-search"
        placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"
        value="${esc(crmUi.cardQuery)}"
      />

      <div class="scroll-fade-wrap">
        <div class="chip-bar mob-scroll-chips scroll-fade-x">
          ${filters
            .map((f) => {
              const cnt = filterCounts[f.key] || 0;
              return `<button type="button" class="chip ${crmUi.cardFilter === f.key ? 'active' : ''}" data-cflt="${esc(f.key)}">
                ${esc(f.label)} (${faNumber(cnt)})
              </button>`;
            })
            .join('')}
        </div>
      </div>

      ${
        pagedCards.length
          ? viewMode === 'c'
            ? `<div class="u-card-grid" id="crm-cards-container">
                ${pagedCards.map(renderCrmCardHtml).join('')}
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

function renderBirthdayAndCallStatsTab(profiles, calls, analyticsBundle) {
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

function renderSalesImpactTab(profiles, analyticsBundle) {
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

function renderImportTab() {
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

function bindCrmSubTabEvents(root, ctx, profiles, analyticsBundle, listCtx = null) {
  attachJalaliPickers(root);
  bindViewToggleEvents(root, 'crm', () => renderCrmView(root, ctx));
  if (crmUi.subTab === 'telefonchy') {
    bindTelefonchyTabEvents(root, {
      tfUi: crmUi.tf,
      onRerender: () => renderCrmView(root, ctx),
      onRegisterFollowUp: (preset) =>
        openCallFormModal(ctx, {
          direction: 'outbound',
          phone: preset?.phone ? formatDisplayPhone(preset.phone) : '',
          name: preset?.name || '',
          topic: 'پیگیری تماس از دست‌رفته',
        }),
      onAddCustomer: (canonPhone) => openQuickCustomerFromTelefonchy(root, ctx, canonPhone),
    });
  }
  if (crmUi.subTab === 'stats' || crmUi.subTab === 'sales_impact') {
    bindCallAnalyticsDashboardEvents(root, {
      ...analyticsBundle,
      onRerender: () => renderCrmView(root, ctx),
      onOpenProfile: (phone) => ctx.actions.openCustomerProfile?.(phone),
      onRegisterCallback: (preset) => openCallFormModal(ctx, preset),
    });
  }

  root.querySelectorAll('[data-go-ksub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.subTab = btn.dataset.goKsub || 'calls';
      renderCrmView(root, ctx);
    });
  });

  root.querySelector('#crm-queue-select')?.addEventListener('change', (e) => {
    crmUi.queueBucket = e.target.value || 'all';
    crmUi.queueLimit = CRM_PAGE_SIZE;
    renderCrmView(root, ctx);
  });
  root.querySelector('#crm-taste-val-select')?.addEventListener('change', (e) => {
    crmUi.tasteOnlyWithout = false;
    crmUi.tasteSelectedVal = e.target.value || '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    renderCrmView(root, ctx);
  });

  root.querySelectorAll('[data-qbuck]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.queueBucket = btn.dataset.qbuck;
      crmUi.queueLimit = CRM_PAGE_SIZE;
      renderCrmView(root, ctx);
    });
  });

  if (crmUi.subTab === 'calls' && listCtx) {
    bindProgressiveList({
      root,
      buttonSelector: '#crm-queue-more',
      items: listCtx.queueItems,
      initialShown: listCtx.queueShown,
      step: CRM_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.queueLimit = n;
      },
      onAppendSlice: (slice) => {
        const box = root.querySelector('#crm-queue-container');
        if (!box) return;
        box.insertAdjacentHTML(
          'beforeend',
          slice.map(listCtx.viewMode === 'c' ? renderQueueCardHtml : renderQueueTableRowHtml).join('')
        );
      },
    });
    bindProgressiveList({
      root,
      buttonSelector: '#crm-calls-more',
      items: listCtx.callsItems,
      initialShown: listCtx.callsShown,
      step: CRM_PAGE_SIZE,
      onLimitChange: (n) => {
        crmUi.callsLimit = n;
      },
      onAppendSlice: (slice) => {
        root.querySelector('#crm-calls-container')?.insertAdjacentHTML(
          'beforeend',
          slice.map(renderRecentCallCardHtml).join('')
        );
      },
    });
  }

  // زیرتب سلیقه‌ها
  root.querySelector('#tst-with-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = false;
    crmUi.tasteSelectedVal = '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    renderCrmView(root, ctx);
  });
  root.querySelector('#tst-without-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = true;
    crmUi.tasteSelectedVal = '';
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    renderCrmView(root, ctx);
  });
  root.querySelector('#tst-field-sel')?.addEventListener('change', (e) => {
    crmUi.tasteField = e.target.value;
    crmUi.tasteSelectedVal = '';
    crmUi.tasteOnlyWithout = false;
    crmUi.tastesLimit = CRM_PAGE_SIZE;
    renderCrmView(root, ctx);
  });
  root.querySelectorAll('[data-tval]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.tasteOnlyWithout = false;
      crmUi.tasteSelectedVal = btn.dataset.tval;
      crmUi.tastesLimit = CRM_PAGE_SIZE;
      renderCrmView(root, ctx);
    });
  });
  if (crmUi.subTab === 'tastes' && listCtx) {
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
      renderCrmView(root, ctx);
    });
  });
  if (crmUi.subTab === 'cards' && listCtx) {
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
          slice.map(listCtx.viewMode === 'c' ? renderCrmCardHtml : renderCrmTableRowHtml).join('')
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
      renderCrmView(root, ctx);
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
      renderCrmView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل CRM', 'bad');
    }
    e.target.value = '';
  });
  root.querySelector('#crm-imp18-commit')?.addEventListener('click', () => {
    const cnt = commitCrmImport(crmUi.importDrafts);
    crmUi.importDrafts = [];
    showToast(`${faNumber(cnt)} پروفایل با موفقیت ادغام و ذخیره شد.`, 'ok');
    renderCrmView(root, ctx);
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
      crmRepo.mutate((d) => {
        for (const c of imported) {
          const canon = toCanonicalPhone(c.phone);
          if (!canon) continue;
          d.pbxCalls.unshift({
            id: c.id,
            phone: canon,
            date: c.date,
            time: c.time || '',
            ts: c.ts || null,
            direction: c.direction === 'outbound' ? 'outbound' : 'inbound',
            durationSec: c.durationSec || 0,
            missed: Boolean(c.missed),
            result: c.result || (c.missed ? 'بی‌پاسخ' : 'پاسخ داده شد'),
            topic: c.topic || 'تماس خط تلفن (PBX)',
            operator: c.operator || 'خط فروش',
            extName: c.operator || 'خط فروش',
          });
        }
      });
      ctx.store.update(() => {}, `ایمپورت ${faNumber(imported.length)} تماس خط تلفن (PBX)`);
      showToast(`${faNumber(imported.length)} تماس خط تلفن (PBX) وارد شد.`, 'ok');
      renderCrmView(root, ctx);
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
  const allProfiles = buildAllCustomerProfiles(state);
  const tasteStats = collectTasteAnalytics(allProfiles);
  const activeOp = state.settings.operatorName || 'اپراتور';
  const rememberedOp = role.isAdmin
    ? localStorage.getItem('emperor_last_call_op') || activeOp
    : activeOp;
  const now = new Date();
  const defaultTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const presetDir = preset.direction === 'inbound' ? 'inbound' : 'outbound';

  openDialog({
    title: '☎️ ثبت گزارش تماس (با جستجوی زنده مشتری و ویرایش سلیقه)',
    html: `
      <form id="call-form-v2" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="cf2-dir">جهت تماس</label>
            <select class="select" id="cf2-dir">
              <option value="outbound" ${presetDir === 'outbound' ? 'selected' : ''}>📞 خروجی (تماس ما با مشتری)</option>
              <option value="inbound" ${presetDir === 'inbound' ? 'selected' : ''}>📲 ورودی (تماس مشتری با ما)</option>
            </select>
          </div>
          <div class="field">
            <label for="cf2-phone">شماره تماس (جستجوی زنده) *</label>
            <input class="input ltr" id="cf2-phone" required placeholder="0912..." value="${esc(preset.phone || '')}" />
          </div>
          <div class="field">
            <label for="cf2-name">نام مشتری *</label>
            <input class="input" id="cf2-name" required value="${esc(preset.name || '')}" />
          </div>
          <div class="field">
            <label for="cf2-op">نام اپراتور ${role.isAdmin ? '(قابل ویرایش برای مدیر)' : '(فقط خواندنی)'}</label>
            <input class="input" id="cf2-op" value="${esc(rememberedOp)}" ${role.isAdmin ? '' : 'readonly'} />
          </div>
          <div class="field">
            <label for="cf2-time">ساعت تماس (HH:MM)</label>
            <input class="input ltr" id="cf2-time" value="${esc(preset.time || defaultTime)}" placeholder="14:30" />
          </div>
          <div class="field">
            <label for="cf2-dur">مدت مکالمه (ثانیه)</label>
            <input class="input ltr" id="cf2-dur" type="number" min="0" value="${esc(String(preset.durationSec ?? 0))}" />
          </div>
          <div class="field">
            <label for="cf2-topic">موضوع تماس</label>
            <select class="select" id="cf2-topic">
              ${CALL_TOPICS.map((t) => `<option value="${esc(t)}" ${preset.topic === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="cf2-res">نتیجه تماس</label>
            <select class="select" id="cf2-res">
              ${CALL_RESULTS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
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

        <div id="cf2-live-history" class="card small muted">شماره را وارد کنید تا سابقه خرید و سلیقه مشتری نمایش داده شود.</div>

        <div class="field">
          <label for="cf2-sum">گزارش و توضیحات مکالمه</label>
          <textarea class="textarea" id="cf2-sum" rows="3"></textarea>
        </div>

        <details class="prof-section">
          <summary class="prof-summary"><span>🎨 ویرایش هم‌زمان سلیقه‌های مشتری حین تماس</span></summary>
          <div class="prof-section-body form-grid-2">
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
          .map((o) => `<option value="${esc(o.id)}">#${faNumber(o.stableCode)} · ${esc(o.product)} (${displayJalali(o.date)})</option>`)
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
        const rawDurStr = String(body.querySelector('#cf2-dur')?.value ?? '').trim();
        const rawDurNum = rawDurStr === '' ? 0 : Number(rawDurStr);
        if (!Number.isFinite(rawDurNum) || rawDurNum < 0) {
          showToast('مدت تماس نمی‌تواند منفی باشد.', 'bad');
          body.querySelector('#cf2-dur')?.focus();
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
        const op = role.isAdmin
          ? cleanText(body.querySelector('#cf2-op').value, 50) || activeOp
          : activeOp;
        if (role.isAdmin) {
          try {
            localStorage.setItem('emperor_last_call_op', op);
          } catch {
            // ignore
          }
        }

        const customerName = cleanText(nameEl.value, 80) || 'مخاطب جدید';
        const topic = body.querySelector('#cf2-topic').value;
        const result = body.querySelector('#cf2-res').value;
        const remDays = Number(body.querySelector('#cf2-rem').value) || 0;
        const summary = cleanText(body.querySelector('#cf2-sum').value, 500);
        const productAsked = cleanText(body.querySelector('#cf2-prod').value, 100);
        const orderId = body.querySelector('#cf2-ord').value;
        const direction = body.querySelector('#cf2-dir').value;

        ctx.store.update((s) => {
          s.calls.unshift({
            id: uid('call'),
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
              id: uid('rem'),
              phone: canon,
              date: addDaysToJalali(today, remDays),
              text: `${topic}${summary ? ` — ${summary.slice(0, 80)}` : ''}`,
              done: false,
            });
          }
        });

        close();
        showToast('گزارش تماس، سلیقه و یادآوری پیگیری ثبت شد.', 'ok');
      });
    },
  });
}

function openQuickCustomerFromTelefonchy(root, ctx, rawPhone) {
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
        renderCrmView(root, ctx);
      });
    },
  });
}

