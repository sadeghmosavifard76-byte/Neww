import { esc, safeJsonParse, sessionStore } from '../core/security.js';
import { displayJalali, faNumber, toJalaliISO } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { closeDialog, openDialog, showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

const AREA_META = Object.freeze({
  orders: { label: 'سفارش‌ها', route: 'orders' },
  customers: { label: 'مشتریان', route: 'customers' },
  crm: { label: 'CRM', route: 'crm' },
  chat: { label: 'چت و پشتیبانی', route: 'chat' },
  products: { label: 'محصولات', route: 'products' },
  staff: { label: 'همکاران', route: 'analytics' },
  security: { label: 'امنیت', route: 'tools' },
  server: { label: 'سرور', route: 'data' },
  buttons: { label: 'دکمه‌ها و مسیرها', route: '' },
});

export const INBOX_CATEGORY_META = Object.freeze({
  urgent: 'فوری',
  order: 'سفارش',
  finance: 'مالی',
  chat: 'چت و پشتیبانی',
  system: 'سیستم و ناظر',
  team: 'تیم',
});

const SEV_META = Object.freeze({
  bad: { label: 'فوری', cls: 'is-bad' },
  warn: { label: 'هشدار', cls: 'is-warn' },
  info: { label: 'اطلاع', cls: 'is-info' },
});

const STATUS_OPTS = Object.freeze([
  ['open', 'باز'],
  ['snoozed', 'یادآوری'],
  ['dismissed', 'نادیده‌گرفته'],
  ['resolved', 'برطرف‌شده'],
  ['all', 'همه'],
]);

export const DEFAULT_GEMINI_BASE_URL = 'https://uivlfxbtrsxwmolgrkjr.supabase.co/functions/v1/Gemini-relay';
export const DEFAULT_SUPERVISOR_MODEL = 'gemini-3.5-flash-lite';

export const AI_DATA_LEVEL_OPTS = Object.freeze([
  ['full', 'کامل (نام، شماره، آدرس و سفارش‌های لازم)'],
  ['masked', 'شماره و آدرس ناقص'],
  ['summary', 'فقط خلاصه (بدون مشخصات فردی)'],
]);

const THRESHOLD_LABELS = Object.freeze({
  pendingOrderDays: 'ماندن در انتظار (روز)',
  packingOrderDays: 'ماندن در بسته‌بندی (روز)',
  backupMaxHours: 'حداکثر سن پشتیبان (ساعت)',
  route5xxPct: 'آستانه خطای سرور (٪)',
  routeP95Ms: 'آستانه کندی مسیر p95 (میلی‌ثانیه)',
  buttonErrPct: 'آستانه خطای کلید (٪)',
  syncPendingWarn: 'آستانه انباشت صف همگام‌سازی',
});

const asObj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asArr = (v) => (Array.isArray(v) ? v : []);
const asNum = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const asStr = (v, d = '') => (v === null || v === undefined ? d : String(v));

export function isOwnerOnline(store) {
  const mode = store?.getState?.()?.settings?.backendMode;
  if (mode !== 'rest') return false;
  if (!sessionStore.isAuthenticated()) return false;
  const u = sessionStore.getUser();
  return Boolean(u && u.role === 'admin' && !u.sid);
}

export function formatEpochJalali(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  try {
    const d = new Date(n);
    const j = displayJalali(toJalaliISO(d));
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${j} · ${faNumber(`${hh}:${mm}`)}`;
  } catch {
    return '—';
  }
}

export function parseOverview(raw) {
  const o = asObj(raw);
  const c = asObj(o.counts);
  const lr = o.lastRun ? asObj(o.lastRun) : null;
  const nar = lr?.narrative ? asObj(lr.narrative) : null;
  return {
    settings: parseSettings(o.settings),
    counts: {
      open: asNum(c.open),
      bad: asNum(c.bad),
      warn: asNum(c.warn),
      info: asNum(c.info),
    },
    unread: asNum(o.unread),
    running: Boolean(o.running),
    aiConfigured: Boolean(o.aiConfigured),
    baleConfigured: Boolean(o.baleConfigured),
    top: asArr(o.top).map(parseFindingSummary),
    lastRun: lr
      ? {
          id: asStr(lr.id),
          at: asNum(lr.at),
          mode: asStr(lr.mode, 'quick'),
          durationMs: asNum(lr.durationMs),
          counts: {
            open: asNum(asObj(lr.counts).open),
            bad: asNum(asObj(lr.counts).bad),
            warn: asNum(asObj(lr.counts).warn),
            info: asNum(asObj(lr.counts).info),
          },
          newCount: asNum(lr.newCount),
          resolved: asNum(lr.resolved),
          llm: asStr(lr.llm, 'off'),
          llmError: asStr(lr.llmError),
          baleSent: Boolean(lr.baleSent),
          narrative: nar
            ? {
                summary: asStr(nar.summary),
                priorities: asArr(nar.priorities).map((p) => ({
                  findingId: asStr(asObj(p).findingId),
                  why: asStr(asObj(p).why),
                  action: asStr(asObj(p).action),
                })),
                observations: asArr(nar.observations).map((x) => asStr(x)).filter(Boolean),
                questions: asArr(nar.questions).map((x) => asStr(x)).filter(Boolean),
              }
            : null,
        }
      : null,
  };
}

export function parseFindingSummary(raw) {
  const f = asObj(raw);
  const sev = SEV_META[f.severity] ? f.severity : 'info';
  return {
    id: asStr(f.id),
    area: asStr(f.area, 'server'),
    category: INBOX_CATEGORY_META[f.category] ? f.category : 'system',
    code: asStr(f.code),
    severity: sev,
    title: asStr(f.title, 'یافته'),
    detail: asStr(f.detail),
    cause: asStr(f.cause),
    suggestion: asStr(f.suggestion),
    count: asNum(f.count),
    staff: asStr(f.staff),
    status: asStr(f.status, 'open'),
    firstSeenAt: asNum(f.firstSeenAt),
    lastSeenAt: asNum(f.lastSeenAt),
    snoozedUntil: f.snoozedUntil ? asNum(f.snoozedUntil) : null,
    seenCount: asNum(f.seenCount, 1),
    fixableCount: asNum(f.fixableCount),
  };
}

export function parseFindingDetail(raw) {
  const o = asObj(raw);
  const f = asObj(o.finding || o);
  return {
    ...parseFindingSummary(f),
    items: asArr(f.items).map((x) => {
      const it = asObj(x);
      return {
        id: asStr(it.id),
        label: asStr(it.label),
        fixable: Boolean(it.fixable),
        fixLabel: asStr(it.fixLabel),
        fixedAt: it.fixedAt ? asNum(it.fixedAt) : null,
      };
    }),
  };
}

export function parseGrants(raw) {
  return asArr(asObj(raw).grants).map((x) => {
    const g = asObj(x);
    return {
      id: asStr(g.id),
      findingId: asStr(g.findingId),
      action: asStr(g.action),
      collection: asStr(g.collection),
      targetId: asStr(g.targetId),
      createdAt: asNum(g.createdAt),
      usedAt: asNum(g.usedAt || g.createdAt),
      actor: asStr(g.actor),
      undone: Boolean(g.undone),
      before: asObj(g.before),
      after: asObj(g.after),
    };
  });
}

export function parseInbox(raw) {
  const o = asObj(raw);
  return {
    unread: asNum(o.unread),
    unreadByCategory: asObj(o.unreadByCategory),
    items: asArr(o.items).map((x) => {
      const it = asObj(x);
      return {
        id: asStr(it.id),
        at: asNum(it.at),
        read: Boolean(it.read),
        count: Math.max(1, asNum(it.count, 1)),
        kind: asStr(it.kind, 'alert'),
        category: INBOX_CATEGORY_META[it.category] ? it.category : 'system',
        severity: SEV_META[it.severity] ? it.severity : 'info',
        title: asStr(it.title, 'اعلان'),
        body: asStr(it.body),
        findingId: asStr(it.findingId),
      };
    }),
  };
}


export function parseUiAuditReport(raw) {
  const r = asObj(asObj(raw).report || raw);
  const summary = asObj(r.summary);
  if (!r.id) return null;
  return {
    id: asStr(r.id),
    receivedAt: asNum(r.receivedAt || r.createdAt),
    baseOrigin: asStr(r.baseOrigin),
    browser: asStr(r.browser, 'Chromium'),
    summary: Object.fromEntries([
      'pages', 'buttons', 'links', 'forms', 'clicked', 'passed', 'failed',
      'skipped', 'inventoryOnly', 'disabled', 'brokenLinks', 'consoleErrors', 'pageErrors', 'requestFailures', 'productionOriginBlocked',
    ].map((k) => [k, asNum(summary[k])])),
    elements: asArr(r.elements).slice(0, 1200).map((x) => ({
      id: asStr(asObj(x).id),
      type: asStr(asObj(x).type),
      route: asStr(asObj(x).route),
      label: asStr(asObj(x).label),
      status: asStr(asObj(x).status),
      reason: asStr(asObj(x).reason),
      hrefPath: asStr(asObj(x).hrefPath),
      httpStatus: asNum(asObj(x).httpStatus),
    })),
    findings: asArr(r.findings).slice(0, 200).map((x) => ({
      severity: SEV_META[asObj(x).severity] ? asObj(x).severity : 'warn',
      code: asStr(asObj(x).code),
      title: asStr(asObj(x).title),
      detail: asStr(asObj(x).detail),
      route: asStr(asObj(x).route),
    })),
    truncated: Boolean(r.truncated),
  };
}

export function parseSettings(raw) {
  const s = asObj(raw);
  const th = asObj(s.thresholds);
  const lvl = ['full', 'masked', 'summary'].includes(s.aiDataLevel) ? s.aiDataLevel : 'masked';
  const managers = asArr(s.trustedManagers)
    .map((m) => ({
      name: asStr(asObj(m).name).slice(0, 60).trim() || 'مدیر',
      baleChatId: asStr(asObj(m).baleChatId).slice(0, 32).replace(/\s+/g, ''),
    }))
    .filter((m) => /^-?\d{4,20}$/.test(m.baleChatId))
    .slice(0, 20);
  return {
    enabled: s.enabled !== false,
    baleEnabled: s.baleEnabled !== false,
    llmEnabled: s.llmEnabled !== false,
    geminiBaseUrl: asStr(s.geminiBaseUrl).slice(0, 260).trim() || DEFAULT_GEMINI_BASE_URL,
    geminiModel: asStr(s.geminiModel).slice(0, 80).trim() || DEFAULT_SUPERVISOR_MODEL,
    aiDataLevel: lvl,
    trustedManagers: managers,
    dailyHour: asNum(s.dailyHour, 8),
    quickEveryMin: asNum(s.quickEveryMin, 60),
    notifyMinSeverity: SEV_META[s.notifyMinSeverity] ? s.notifyMinSeverity : 'warn',
    thresholds: {
      pendingOrderDays: asNum(th.pendingOrderDays, 3),
      packingOrderDays: asNum(th.packingOrderDays, 4),
      backupMaxHours: asNum(th.backupMaxHours, 48),
      route5xxPct: asNum(th.route5xxPct, 5),
      routeP95Ms: asNum(th.routeP95Ms, 3000),
      buttonErrPct: asNum(th.buttonErrPct, 20),
      syncPendingWarn: asNum(th.syncPendingWarn, 25),
    },
  };
}

export function parseSecrets(raw) {
  const s = asObj(asObj(raw).secrets || raw);
  const gk = asObj(s.geminiKey);
  const bt = asObj(s.baleToken);
  const mk = asObj(s.monitorKey);
  return {
    geminiKey: { set: Boolean(gk.set), hint: asStr(gk.hint) },
    baleToken: { set: Boolean(bt.set), hint: asStr(bt.hint) },
    baleChatIds: asStr(s.baleChatIds),
    baleListen: Boolean(s.baleListen),
    monitorKey: { set: Boolean(mk.set), createdAt: asNum(mk.createdAt) },
  };
}

export function supervisorErrorMessage(status, serverMsg = '', context = '') {
  const clean = asStr(serverMsg).trim();
  if (status === 429) return context === 'run' ? 'کمی بعد دوباره امتحان کنید.' : clean || 'درخواست‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید.';
  if (status === 409) {
    if (context === 'run') return 'بررسی در حال انجام است.';
    if (context === 'undo') return clean || 'امکان بازگردانی خودکار نیست (مهلت ۲۴ ساعت گذشته یا رکورد بعداً تغییر کرده است).';
    return clean || 'تداخل نسخه یا تغییر قبلی رخ داده است؛ دوباره بررسی کنید.';
  }
  if (status === 403) return clean || 'این کار فقط برای مالک سامانه مجاز است.';
  if (status === 404) return clean || 'مورد پیدا نشد.';
  if (status === 401) return 'نشست شما منقضی شده؛ دوباره وارد شوید.';
  return clean || 'ارتباط با ناظر هوشمند ناموفق بود.';
}

async function supFetch(store, sub, { method = 'GET', body = null, context = '', fetchImpl = globalThis.fetch } = {}) {
  const base = resolveServerApiBase(store);
  const token = sessionStore.getToken();
  const res = await fetchImpl(`${base}/admin/supervisor${sub}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== null && method !== 'GET' ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) {
    if (res.status === 401) sessionStore.clear('unauthorized');
    const err = new Error(supervisorErrorMessage(res.status, json?.error, context));
    err.status = res.status;
    throw err;
  }
  return json || { ok: true };
}

export async function fetchSupervisorBadge(store, fetchImpl = globalThis.fetch) {
  if (!isOwnerOnline(store)) return { ok: false, unread: 0, bad: 0 };
  try {
    const raw = await supFetch(store, '/overview', { fetchImpl });
    const ov = parseOverview(raw);
    return { ok: true, unread: ov.unread, bad: ov.counts.bad };
  } catch {
    return { ok: false, unread: 0, bad: 0 };
  }
}

function summarizeFields(obj) {
  const entries = Object.entries(asObj(obj)).filter(([k]) => k !== 'updatedAt');
  if (!entries.length) return '—';
  return entries.map(([k, v]) => `${k}: ${v === null ? 'خالی' : String(v)}`).join(' · ');
}

function barHeightClass(val, max) {
  if (!max || !val) return 'aisup-bar-0';
  const pct = Math.round((val / max) * 10);
  return `aisup-bar-${Math.max(1, Math.min(10, pct))}`;
}

export function openFixConfirmDialog({ fixLabel, onConfirm }) {
  openDialog({
    title: 'تأیید اصلاح یک مورد',
    html: `
      <div class="aisup-confirm-box">
        <p class="small">آیا اجازه می‌دهید <strong>فقط همین یک مورد</strong> اصلاح شود؟</p>
        <div class="aisup-fix-quote">${esc(fixLabel || 'اصلاح پیشنهادی')}</div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-primary" id="aisup-fix-ok">تأیید و اصلاح</button>
          <button type="button" class="btn btn-secondary" id="aisup-fix-cancel">انصراف</button>
        </div>
      </div>
    `,
  });
  document.getElementById('aisup-fix-cancel')?.addEventListener('click', () => closeDialog());
  document.getElementById('aisup-fix-ok')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      await onConfirm();
      closeDialog();
    } catch (err) {
      btn.disabled = false;
      showToast(err?.message || 'اصلاح ناموفق بود.', 'error');
    }
  });
}

function openOneTimeKeyDialog(rawKey) {
  let shownKey = String(rawKey || '');
  openDialog({
    title: 'کلید ناظر سایت (فقط یک‌بار)',
    html: `
      <div class="aisup-confirm-box">
        <p class="small aisup-warn-text">این کلید فقط یک‌بار نمایش داده می‌شود و پس از بستن این پنجره دیگر قابل بازیابی نیست. آن را در متغیر محیطی MONITOR_KEY سرور بله قرار دهید.</p>
        <input type="text" class="input aisup-mono-in" id="aisup-once-key" readonly autocomplete="off" spellcheck="false" />
        <div class="dialog-actions">
          <button type="button" class="btn btn-primary" id="aisup-copy-key">کپی کلید</button>
          <button type="button" class="btn btn-secondary" id="aisup-close-key">بستم، یادداشت شد</button>
        </div>
      </div>
    `,
  });
  const inp = document.getElementById('aisup-once-key');
  if (inp) inp.value = shownKey;
  document.getElementById('aisup-copy-key')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shownKey);
      showToast('کلید کپی شد.', 'ok');
    } catch {
      inp?.select?.();
      showToast('کپی خودکار نشد؛ دستی کپی کنید.', 'warn');
    }
  });
  const dlg = document.getElementById('app-dialog');
  const wipe = () => {
    shownKey = '';
    if (inp) inp.value = '';
  };
  dlg?.addEventListener('close', wipe, { once: true });
  document.getElementById('aisup-close-key')?.addEventListener('click', () => {
    wipe();
    closeDialog();
  });
}

function openRevokeConfirmDialog(onConfirm) {
  openDialog({
    title: 'ابطال کلید ناظر سایت',
    html: `
      <div class="aisup-confirm-box">
        <p class="small">پس از ابطال، کلید فعلی بلافاصله از کار می‌افتد و ربات ناظر تا ثبت کلید جدید پاسخ ۴۰۱ می‌گیرد.</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-danger" id="aisup-revoke-ok">تأیید ابطال</button>
          <button type="button" class="btn btn-secondary" id="aisup-revoke-cancel">انصراف</button>
        </div>
      </div>
    `,
  });
  document.getElementById('aisup-revoke-cancel')?.addEventListener('click', () => closeDialog());
  document.getElementById('aisup-revoke-ok')?.addEventListener('click', async () => {
    await onConfirm();
    closeDialog();
  });
}

export async function mountAiSupervisorSection({ container, ctx, onBadgeUpdate, initialTab = 'today', settingsOnly = false } = {}) {
  if (!container) return;
  if (!isOwnerOnline(ctx?.store)) {
    container.innerHTML = '';
    return;
  }

  let tab = settingsOnly ? 'settings' : (initialTab || 'today');
  let overview = null;
  let findings = [];
  let expandedFindingId = '';
  let findingDetails = new Map();
  let filterStatus = 'open';
  let filterArea = '';
  let filterSev = '';
  let grants = [];
  let inbox = { unread: 0, unreadByCategory: {}, items: [] };
  let inboxCat = '';
  let inboxUnreadOnly = false;
  let settings = null;
  let secrets = null;
  let historyRuns = [];
  let usage = { routes: [], buttons: [], media: {}, sync: {}, supabase: {} };
  let uiAudit = null;
  let uiAuditSearch = '';
  let isFullscreen = false;
  let loading = false;
  let advLoaded = false;
  let advOpen = false;
  let statusMsg = '';
  let askQ = '';
  let askBusy = false;
  let askReply = null;
  let askErr = '';

  const store = ctx.store;
  const syncBadge = (ov) => {
    if (!ov) return;
    onBadgeUpdate?.({ unread: ov.unread, bad: ov.counts.bad });
    ctx?.actions?.syncAiSupervisorBadge?.({ unread: ov.unread, bad: ov.counts.bad });
  };

  async function loadOverview() {
    overview = parseOverview(await supFetch(store, '/overview'));
    settings = overview.settings;
    syncBadge(overview);
  }

  async function loadFindings() {
    const qs = new URLSearchParams({ status: filterStatus });
    if (filterArea) qs.set('area', filterArea);
    if (filterSev) qs.set('severity', filterSev);
    const raw = await supFetch(store, `/findings?${qs.toString()}`);
    findings = asArr(raw.findings).map(parseFindingSummary);
  }

  async function loadGrantsAndInbox() {
    const qs = new URLSearchParams({ limit: '50' });
    if (inboxCat) qs.set('category', inboxCat);
    if (inboxUnreadOnly) qs.set('unread', '1');
    const [gRaw, iRaw] = await Promise.all([
      supFetch(store, '/grants'),
      supFetch(store, `/inbox?${qs.toString()}`),
    ]);
    grants = parseGrants(gRaw);
    inbox = parseInbox(iRaw);
  }

  async function loadSettingsAndSecrets() {
    const [stRaw, scRaw] = await Promise.all([
      supFetch(store, '/settings'),
      supFetch(store, '/secrets'),
    ]);
    settings = parseSettings(stRaw.settings);
    secrets = parseSecrets(scRaw);
  }

  async function loadUiAudit() {
    const raw = await supFetch(store, '/ui-audit/latest');
    uiAudit = parseUiAuditReport(raw.report);
  }

  async function loadAdvanced() {
    const [hRaw, uRaw] = await Promise.all([
      supFetch(store, '/history'),
      supFetch(store, '/usage'),
    ]);
    historyRuns = asArr(hRaw.runs).map((r) => ({
      at: asNum(asObj(r).at),
      counts: asObj(asObj(r).counts),
    }));
    usage = {
      routes: asArr(uRaw.routes).map(asObj),
      buttons: asArr(uRaw.buttons).map(asObj),
      media: asObj(uRaw.media),
      sync: asObj(uRaw.sync),
      supabase: asObj(uRaw.supabase),
    };
    advLoaded = true;
  }

  async function refreshCurrentTab() {
    loading = true;
    statusMsg = '';
    render();
    try {
      if (tab === 'today') await loadOverview();
      else if (tab === 'findings') await loadFindings();
      else if (tab === 'fixes') await loadGrantsAndInbox();
      else if (tab === 'settings') await loadSettingsAndSecrets();
      else if (tab === 'ui-audit') await loadUiAudit();
    } catch (err) {
      statusMsg = err?.message || 'بارگذاری ناموفق بود.';
    } finally {
      loading = false;
      render();
    }
  }

  function renderTabs() {
    const defs = [
      ['today', 'امروز'],
      ['findings', 'یافته‌ها'],
      ['fixes', `اصلاحات${inbox.unread ? ` (${faNumber(inbox.unread)})` : ''}`],
      ['ui-audit', 'تست جامع'],
      ['settings', 'تنظیمات'],
    ];
    return `<div class="aisup-tabs" role="tablist">${defs
      .map(
        ([k, lbl]) =>
          `<button type="button" role="tab" aria-selected="${tab === k ? 'true' : 'false'}" class="chip ${tab === k ? 'active' : ''}" data-aisup-tab="${esc(k)}">${esc(lbl)}</button>`
      )
      .join('')}</div>`;
  }

  function renderToday() {
    if (!overview) return `<div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال دریافت وضعیت…' })}</div>`;
    const c = overview.counts;
    const lr = overview.lastRun;
    const nar = lr?.narrative;
    return `
      <div class="aisup-kpi-row">
        <div class="aisup-kpi is-bad"><strong>${faNumber(c.bad)}</strong><span>فوری</span></div>
        <div class="aisup-kpi is-warn"><strong>${faNumber(c.warn)}</strong><span>هشدار</span></div>
        <div class="aisup-kpi is-info"><strong>${faNumber(c.info)}</strong><span>اطلاع</span></div>
      </div>
      <div class="aisup-run-bar">
        <span class="small muted">آخرین بررسی: ${esc(formatEpochJalali(lr?.at))}</span>
        <button type="button" class="btn btn-primary btn-sm" id="aisup-run-btn" ${overview.running ? 'disabled' : ''}>${overview.running ? 'در حال بررسی…' : 'بررسی الان'}</button>
      </div>
      ${
        lr?.llm === 'off'
          ? `<div class="aisup-note">تحلیل هوشمند خاموش است.</div>`
          : nar?.summary
            ? `<div class="aisup-summary"><strong>خلاصهٔ ناظر</strong><p>${esc(nar.summary)}</p></div>`
            : `<div class="aisup-note">هنوز خلاصه‌ای از تحلیل هوشمند ثبت نشده است.</div>`
      }
      ${
        nar?.priorities?.length
          ? `<div class="aisup-list-block"><strong>اولویت‌ها</strong>${nar.priorities
              .map(
                (p) =>
                  `<button type="button" class="aisup-prio-btn" data-aisup-open-finding="${esc(p.findingId)}"><span>${esc(p.action || p.why)}</span><small>${esc(p.why)}</small></button>`
              )
              .join('')}</div>`
          : ''
      }
      ${
        nar?.observations?.length
          ? `<details class="aisup-sub-acc"><summary>مشاهدات (${faNumber(nar.observations.length)})</summary><ul>${nar.observations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`
          : ''
      }
      ${
        nar?.questions?.length
          ? `<details class="aisup-sub-acc"><summary>سؤال‌ها (${faNumber(nar.questions.length)})</summary><ul>${nar.questions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`
          : ''
      }
      <div class="aisup-section">
        <div class="aisup-sec-head">
          <strong>🤖 پرسش از دستیار هوشمند (فقط‌خواندنی)</strong>
          <span class="pill pill-muted">${esc((AI_DATA_LEVEL_OPTS.find(([k]) => k === (overview.settings?.aiDataLevel || 'masked')) || AI_DATA_LEVEL_OPTS.find(([k]) => k === 'masked') || AI_DATA_LEVEL_OPTS[0])[1])}</span>
        </div>
        <form id="aisup-ask-form" class="aisup-secret-row">
          <input class="input" type="text" id="aisup-ask-in" autocomplete="off" placeholder="مثلاً: سفارش‌های مانده در بسته‌بندی کدام‌ها هستند؟" value="${esc(askQ)}" />
          <button type="submit" class="btn btn-primary btn-sm" ${askBusy ? 'disabled' : ''}>${askBusy ? 'در حال پاسخ…' : 'بپرس'}</button>
        </form>
        ${askErr ? `<p class="small aisup-warn-text">${esc(askErr)}</p>` : ''}
        ${askReply ? `<div class="aisup-summary"><p>${esc(askReply.answer)}</p><small class="muted">داده‌های استفاده‌شده: ${esc((askReply.dataTypes || []).join('، '))} · سطح: ${esc(askReply.aiDataLevel || 'masked')}</small></div>` : ''}
      </div>
    `;
  }


  function renderUiAudit() {
    const r = uiAudit;
    if (!r) {
      return `
        <section class="aisup-audit-hero">
          <div class="aisup-audit-hero-copy">
            <span class="aisup-audit-eyebrow">QA · Browser automation</span>
            <h3>تست جامع رابط کاربری</h3>
            <p>فهرست‌برداری از تمام دکمه‌ها، لینک‌ها، فرم‌ها و مسیرهای قابل مشاهده؛ کلیک ایمن روی کنترل‌های ناوبری و بررسی لینک‌ها. عملیات تغییردهنده فقط در سناریوهای مستقل با داده ساختگی اجرا می‌شوند.</p>
          </div>
          <div class="aisup-audit-empty">
            <strong>هنوز گزارشی دریافت نشده است.</strong>
            <p>از ریشه پروژه، پس از نصب وابستگی‌ها و Chromium، تست را اجرا کنید. گزارش به‌صورت خودکار به همین ناظر ارسال می‌شود.</p>
            <code>npm run test:ui-audit</code>
          </div>
          <div class="aisup-card-acts">
            <button type="button" class="btn btn-secondary btn-sm" id="aisup-ui-audit-refresh">بازخوانی گزارش</button>
            <button type="button" class="btn btn-secondary btn-sm" id="aisup-ui-audit-copy">کپی دستور اجرا</button>
          </div>
        </section>
      `;
    }
    const c = r.summary;
    const statusLabel = (status) => ({
      tested: 'تست شد', failed: 'ناموفق', skipped: 'رد شد', disabled: 'غیرفعال',
      inventory_only: 'فهرست شد', blocked: 'مسدود ایمن',
    }[status] || 'فهرست شد');
    const statusClass = (status) => status === 'failed' ? 'is-bad' : ['skipped', 'blocked'].includes(status) ? 'is-warn' : 'is-info';
    return `
      <section class="aisup-audit-hero">
        <div class="aisup-audit-hero-copy">
          <span class="aisup-audit-eyebrow">آخرین اجرای مرورگر</span>
          <h3>تست جامع رابط کاربری</h3>
          <p>محیط: <bdi class="ltr">${esc(r.baseOrigin || 'نامشخص')}</bdi> · مرورگر: ${esc(r.browser)} · دریافت: ${esc(formatEpochJalali(r.receivedAt))}</p>
        </div>
        <div class="aisup-audit-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="aisup-ui-audit-refresh">بازخوانی</button>
          <button type="button" class="btn btn-secondary btn-sm" id="aisup-ui-audit-copy">کپی دستور اجرا</button>
        </div>
      </section>
      <div class="aisup-audit-kpis">
        ${[['pages','صفحه'],['buttons','دکمه'],['links','لینک'],['forms','فرم'],['clicked','کلیک ایمن'],['passed','موفق'],['failed','ناموفق'],['skipped','نیازمند سناریو'],['inventoryOnly','فقط فهرست‌شده'],['disabled','غیرفعال']].map(([k,l]) => `<div class="aisup-audit-kpi"><strong>${faNumber(c[k])}</strong><span>${l}</span></div>`).join('')}
      </div>
      <div class="aisup-audit-health">
        <span>لینک شکسته: <b>${faNumber(c.brokenLinks)}</b></span>
        <span>خطای کنسول: <b>${faNumber(c.consoleErrors)}</b></span>
        <span>خطای JS: <b>${faNumber(c.pageErrors)}</b></span>
        <span>درخواست ناموفق: <b>${faNumber(c.requestFailures)}</b></span>
        <span>صرفاً فهرست‌شده: <b>${faNumber(c.inventoryOnly)}</b></span>
        <span>درخواست مسدودشده به سرور اصلی: <b>${faNumber(c.productionOriginBlocked)}</b></span>
      </div>
      ${r.truncated ? '<div class="aisup-note">گزارش به دلیل محدودیت حجم، بخشی از فهرست را خلاصه کرده است.</div>' : ''}
      ${r.findings.length ? `<div class="aisup-section"><strong>یافته‌های این اجرا</strong>${r.findings.map((f) => `<article class="aisup-card ${f.severity === 'bad' ? 'is-bad' : f.severity === 'warn' ? 'is-warn' : ''}"><div class="aisup-card-head"><span class="aisup-sev-tag ${f.severity === 'bad' ? 'is-bad' : f.severity === 'warn' ? 'is-warn' : ''}">${esc(SEV_META[f.severity].label)}</span><b>${esc(f.title)}</b></div><p class="small">${esc(f.detail)}</p><small class="muted">${esc(f.route)}</small></article>`).join('')}</div>` : '<div class="aisup-note">یافته خطادار از گزارش مرورگر دریافت نشده است؛ موارد ردشده یا صرفاً فهرست‌شده را در جدول زیر ببینید.</div>'}
      <details class="aisup-sub-acc" open>
        <summary>فهرست کنترل‌ها (${faNumber(r.elements.length)})</summary>
        <div class="aisup-audit-search-row"><input class="input" id="aisup-ui-audit-search" type="search" value="${esc(uiAuditSearch)}" placeholder="جستجو در دکمه، لینک، فرم، صفحه و خطا…" aria-label="جستجو در گزارش تست" /><span class="small muted">فیلتر زنده</span></div>
        <div class="aisup-audit-table-wrap">
          <table class="aisup-audit-table">
            <thead><tr><th>نوع</th><th>صفحه</th><th>عنوان</th><th>نتیجه</th><th>توضیح</th></tr></thead>
            <tbody>${r.elements.slice(0, 1200).map((x) => { const searchText = [x.type, x.route, x.label, x.status, x.reason, x.hrefPath].join(' '); return `<tr data-aisup-audit-row data-search="${esc(searchText)}"><td>${esc(x.type)}</td><td><bdi>${esc(x.route)}</bdi></td><td>${esc(x.label || 'بدون عنوان')}</td><td><span class="aisup-sev-tag ${statusClass(x.status)}">${esc(statusLabel(x.status))}</span></td><td>${esc(x.reason || x.hrefPath || (x.httpStatus ? `HTTP ${x.httpStatus}` : '—'))}</td></tr>`; }).join('')}</tbody>
          </table>
        </div>
      </details>
      <div class="aisup-note">توجه: کنترل‌هایی که می‌توانند اطلاعات را ثبت، حذف، پرداخت، ارسال یا تسویه کنند بدون سناریوی اختصاصی کلیک نمی‌شوند. این موارد در تست‌های E2E روی دیتابیس موقت بررسی می‌شوند؛ «فهرست شد» به معنی موفقیت عملکردی نیست.</div>
    `;
  }

  function renderFindings() {
    return `
      <div class="aisup-filters">
        <select class="select" id="aisup-f-status" aria-label="وضعیت">${STATUS_OPTS.map(([k, l]) => `<option value="${esc(k)}" ${filterStatus === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <select class="select" id="aisup-f-area" aria-label="ناحیه"><option value="">همه ناحیه‌ها</option>${Object.entries(AREA_META).map(([k, v]) => `<option value="${esc(k)}" ${filterArea === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
        <select class="select" id="aisup-f-sev" aria-label="شدت"><option value="">همه شدت‌ها</option>${Object.entries(SEV_META).map(([k, v]) => `<option value="${esc(k)}" ${filterSev === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
      </div>
      ${
        !findings.length
          ? `<div class="aisup-note">موردی با این فیلتر پیدا نشد.</div>`
          : findings
              .map((f) => {
                const sm = SEV_META[f.severity] || SEV_META.info;
                const am = AREA_META[f.area] || { label: f.area, route: '' };
                const isExp = expandedFindingId === f.id;
                const det = findingDetails.get(f.id);
                return `
                  <article class="aisup-card ${sm.cls}">
                    <div class="aisup-card-head">
                      <span class="aisup-sev-tag ${sm.cls}">${esc(sm.label)}</span>
                      <span class="pill pill-muted">${esc(INBOX_CATEGORY_META[f.category] || am.label)}</span>
                      <strong>${esc(f.title)}</strong>
                      ${f.count ? `<span class="aisup-cnt">${faNumber(f.count)}</span>` : ''}
                    </div>
                    <p class="small">${esc(f.detail)}</p>
                    ${f.cause ? `<p class="small muted">علت احتمالی: ${esc(f.cause)}</p>` : ''}
                    ${f.suggestion ? `<p class="small muted">پیشنهاد رفع: ${esc(f.suggestion)}</p>` : ''}
                    <div class="aisup-card-acts">
                      <button type="button" class="btn btn-secondary btn-sm" data-aisup-detail="${esc(f.id)}">${isExp ? 'بستن موارد' : 'نمایش موارد'}</button>
                      ${am.route ? `<button type="button" class="btn btn-secondary btn-sm" data-aisup-goto="${esc(am.route)}">برو به ${esc(am.label)}</button>` : ''}
                      ${f.status !== 'dismissed' ? `<button type="button" class="btn btn-secondary btn-sm" data-aisup-act="dismiss" data-aisup-id="${esc(f.id)}">نادیده بگیر</button>` : ''}
                      ${f.status === 'open' ? `<button type="button" class="btn btn-secondary btn-sm" data-aisup-act="snooze" data-aisup-id="${esc(f.id)}">۳ روز بعد یادآوری کن</button>` : ''}
                      ${f.status !== 'open' ? `<button type="button" class="btn btn-secondary btn-sm" data-aisup-act="reopen" data-aisup-id="${esc(f.id)}">دوباره باز کن</button>` : ''}
                    </div>
                    ${
                      isExp
                        ? `<div class="aisup-items-box">${
                            !det
                              ? `<div class="inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال دریافت…' })}</div>`
                              : !det.items.length
                                ? `<p class="small muted">مورد جزئی ثبت نشده است.</p>`
                                : det.items
                                    .map(
                                      (it) => `<div class="aisup-item-row"><span class="small">${esc(it.label)}</span>${
                                        it.fixable && !it.fixedAt
                                          ? `<button type="button" class="btn btn-primary btn-sm" data-aisup-apply="${esc(f.id)}" data-aisup-item="${esc(it.id)}" data-aisup-fixlabel="${esc(it.fixLabel)}">اجازهٔ اصلاح همین مورد</button>`
                                          : it.fixedAt
                                            ? `<span class="small muted">اصلاح شد</span>`
                                            : ''
                                      }</div>`
                                    )
                                    .join('')
                          }</div>`
                        : ''
                    }
                  </article>
                `;
              })
              .join('')
      }
    `;
  }

  function renderFixes() {
    const now = Date.now();
    return `
      <div class="aisup-section">
        <div class="aisup-sec-head">
          <strong>صندوق اعلان‌ها</strong>
          <button type="button" class="btn btn-secondary btn-sm" id="aisup-read-all" ${inbox.unread ? '' : 'disabled'}>علامت همه خوانده</button>
        </div>
        <div class="aisup-filters">
          <button type="button" class="chip ${!inboxCat ? 'active' : ''}" data-aisup-icat="">همه</button>
          ${Object.entries(INBOX_CATEGORY_META).map(([k, lbl]) => {
            const cnt = asNum(inbox.unreadByCategory?.[k]);
            return `<button type="button" class="chip ${inboxCat === k ? 'active' : ''}" data-aisup-icat="${esc(k)}">${esc(lbl)}${cnt ? ` (${faNumber(cnt)})` : ''}</button>`;
          }).join('')}
          <label class="aisup-check"><input type="checkbox" id="aisup-i-unread" ${inboxUnreadOnly ? 'checked' : ''} /><span>فقط نخوانده</span></label>
        </div>
        ${
          !inbox.items.length
            ? `<p class="small muted">اعلانی با این فیلتر ثبت نشده است.</p>`
            : inbox.items
                .map(
                  (it) => `<div class="aisup-inbox-row ${it.read ? '' : 'is-unread'}">
                    <span class="aisup-dot ${SEV_META[it.severity]?.cls || 'is-info'}" aria-hidden="true"></span>
                    <div class="aisup-inbox-copy">
                      <div class="aisup-card-head">
                        <span class="pill pill-muted">${esc(INBOX_CATEGORY_META[it.category] || 'سیستم و ناظر')}</span>
                        <strong>${esc(it.title)}</strong>
                        ${it.count > 1 ? `<span class="aisup-cnt">×${faNumber(it.count)}</span>` : ''}
                      </div>
                      <p class="small muted">${esc(it.body)}</p>
                      <small class="muted">${esc(formatEpochJalali(it.at))}</small>
                    </div>
                  </div>`
                )
                .join('')
        }
      </div>
      <div class="aisup-section">
        <strong>تاریخچه اصلاحات</strong>
        ${
          !grants.length
            ? `<p class="small muted">هنوز اصلاحی با تأیید شما انجام نشده است.</p>`
            : grants
                .map((g) => {
                  const canUndo = !g.undone && now - g.usedAt <= 86_400_000;
                  return `<div class="aisup-grant-row">
                    <div>
                      <strong>${esc(g.collection)} · ${esc(g.action)}</strong>
                      <div class="small muted">${esc(formatEpochJalali(g.usedAt))} · قبل: ${esc(summarizeFields(g.before))} · بعد: ${esc(summarizeFields(g.after))}</div>
                    </div>
                    ${
                      g.undone
                        ? `<span class="small muted">بازگردانده شده</span>`
                        : canUndo
                          ? `<button type="button" class="btn btn-secondary btn-sm" data-aisup-undo="${esc(g.id)}">بازگردانی</button>`
                          : `<span class="small muted">مهلت تمام شد</span>`
                    }
                  </div>`;
                })
                .join('')
        }
      </div>
    `;
  }

  function renderSettings() {
    if (!settings) return `<div class="empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال دریافت تنظیمات…' })}</div>`;
    const sc = secrets || { geminiKey: { set: false, hint: '' }, baleToken: { set: false, hint: '' }, baleChatIds: '', baleListen: false, monitorKey: { set: false, createdAt: 0 } };
    const maxRun = historyRuns.reduce((m, r) => Math.max(m, asNum(r.counts?.open)), 1);
    return `
      <form class="aisup-form" id="aisup-settings-form">
        <label class="aisup-check"><input type="checkbox" id="aisup-s-enabled" ${settings.enabled ? 'checked' : ''} /><span>ناظر هوشمند فعال باشد</span></label>
        <label class="aisup-check"><input type="checkbox" id="aisup-s-bale" ${settings.baleEnabled ? 'checked' : ''} /><span>ارسال گزارش به بله</span></label>
        <label class="aisup-check"><input type="checkbox" id="aisup-s-llm" ${settings.llmEnabled ? 'checked' : ''} /><span>تحلیل هوش مصنوعی</span></label>
        <p class="small muted">خاموش = هیچ داده‌ای به هوش مصنوعی بیرونی نمی‌رود</p>
        <div class="aisup-grid-2">
          <div class="field">
            <label for="aisup-s-relay">آدرس رله Gemini</label>
            <input class="input ltr" type="url" id="aisup-s-relay" autocomplete="off" value="${esc(settings.geminiBaseUrl)}" placeholder="${esc(DEFAULT_GEMINI_BASE_URL)}" />
          </div>
          <div class="field">
            <label for="aisup-s-model">مدل پیش‌فرض</label>
            <input class="input ltr" type="text" id="aisup-s-model" autocomplete="off" value="${esc(settings.geminiModel)}" placeholder="${esc(DEFAULT_SUPERVISOR_MODEL)}" />
          </div>
          <div class="field">
            <label for="aisup-s-datalevel">سطح اطلاعات ارسالی به AI</label>
            <select class="select" id="aisup-s-datalevel">${AI_DATA_LEVEL_OPTS.map(([k, lbl]) => `<option value="${esc(k)}" ${settings.aiDataLevel === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}</select>
          </div>
          <div class="field"><label for="aisup-s-hour">ساعت گزارش روزانه</label><input class="input" type="text" inputmode="numeric" data-numeric="int" data-min="0" data-max="23" id="aisup-s-hour" value="${esc(settings.dailyHour)}" /></div>
          <div class="field"><label for="aisup-s-min">فاصله بررسی سریع (دقیقه)</label><input class="input" type="text" inputmode="numeric" data-numeric="int" data-min="15" data-max="1440" id="aisup-s-min" value="${esc(settings.quickEveryMin)}" /></div>
          <div class="field"><label for="aisup-s-sev">حداقل شدت اعلان</label><select class="select" id="aisup-s-sev">${Object.entries(SEV_META).map(([k, v]) => `<option value="${esc(k)}" ${settings.notifyMinSeverity === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></div>
        </div>
        <div class="aisup-grid-2">
          ${Object.entries(THRESHOLD_LABELS)
            .map(
              ([k, lbl]) =>
                `<div class="field"><label for="aisup-th-${esc(k)}">${esc(lbl)}</label><input class="input" type="text" inputmode="numeric" data-numeric="int" id="aisup-th-${esc(k)}" value="${esc(settings.thresholds[k])}" /></div>`
            )
            .join('')}
        </div>
        <div class="aisup-section">
          <strong>مدیران مورد اعتماد (خواندن و پرسش در ربات مالک)</strong>
          <p class="small muted">مدیران فقط خواندن و پرسش دارند؛ تأیید اقدام نوشتنی و حذف فقط در اختیار مالک است.</p>
          <div class="aisup-usage-list" id="aisup-mgr-list">
            ${(settings.trustedManagers || []).length
              ? settings.trustedManagers.map((m, idx) => `<div class="aisup-usage-row"><span>${esc(m.name)} · <span class="ltr">${esc(m.baleChatId)}</span></span><button type="button" class="btn btn-danger btn-sm" data-aisup-del-mgr="${idx}">حذف</button></div>`).join('')
              : '<p class="small muted">هنوز مدیری اضافه نشده است.</p>'}
          </div>
          <div class="aisup-grid-2">
            <div class="field"><label for="aisup-mgr-name">نام مدیر</label><input class="input" type="text" id="aisup-mgr-name" autocomplete="off" placeholder="مثلاً علی" /></div>
            <div class="field"><label for="aisup-mgr-id">شناسه چت بله</label><input class="input ltr" type="text" inputmode="numeric" data-digits-only="1" id="aisup-mgr-id" autocomplete="off" placeholder="مثلاً 123456789" /></div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="aisup-add-mgr">افزودن مدیر</button>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">ذخیره تنظیمات</button>
      </form>

      <div class="aisup-section aisup-secrets-card">
        <strong>اتصال‌ها (بله و هوش مصنوعی)</strong>
        <p class="small aisup-warn-text">⚠️ ربات مالک باید توکن جدا از ربات فروشگاه داشته باشد؛ توکن مشترک باعث تداخل getUpdates می‌شود.</p>
        <div class="field">
          <label for="aisup-sec-gemini">کلید Gemini</label>
          <div class="aisup-secret-row">
            <input class="input" type="password" id="aisup-sec-gemini" autocomplete="off" placeholder="برای تغییر وارد کنید" />
            <button type="button" class="btn btn-secondary btn-sm" id="aisup-clr-gemini">پاک کردن</button>
          </div>
          <small class="muted">${sc.geminiKey.set ? `تنظیم شده ${esc(faNumber(sc.geminiKey.hint))}` : 'تنظیم نشده'}</small>
        </div>
        <div class="field">
          <label for="aisup-sec-bale">توکن ربات بله</label>
          <div class="aisup-secret-row">
            <input class="input" type="password" id="aisup-sec-bale" autocomplete="off" placeholder="برای تغییر وارد کنید" />
            <button type="button" class="btn btn-secondary btn-sm" id="aisup-clr-bale">پاک کردن</button>
          </div>
          <small class="muted">${sc.baleToken.set ? `تنظیم شده ${esc(faNumber(sc.baleToken.hint))}` : 'تنظیم نشده'}</small>
        </div>
        <div class="field">
          <label for="aisup-sec-chats">شناسه چت‌های مجاز بله (با ویرگول)</label>
          <input class="input" type="text" id="aisup-sec-chats" autocomplete="off" value="${esc(sc.baleChatIds)}" placeholder="111,222" />
        </div>
        <label class="aisup-check"><input type="checkbox" id="aisup-sec-listen" ${sc.baleListen ? 'checked' : ''} /><span>ربات به دستورهای بله جواب بدهد</span></label>
        <p class="small muted">دستورهای ربات در بله: /status · /today · /report · /run · /help (اصلاح و تأیید فقط داخل پنل است)</p>
        <button type="button" class="btn btn-primary btn-sm" id="aisup-save-secrets">ذخیره اتصال‌ها</button>

        <div class="aisup-monitor-box">
          <strong>کلید ناظر سایت (برای ربات بله)</strong>
          <p class="small muted">${sc.monitorKey.set ? `تنظیم شده · ساخته‌شده در ${esc(formatEpochJalali(sc.monitorKey.createdAt))}` : 'تنظیم نشده'}</p>
          <div class="aisup-card-acts">
            <button type="button" class="btn btn-secondary btn-sm" id="aisup-mk-create">ساخت کلید تازه</button>
            <button type="button" class="btn btn-danger btn-sm" id="aisup-mk-revoke" ${sc.monitorKey.set ? '' : 'disabled'}>ابطال کلید</button>
          </div>
        </div>
      </div>

      <details class="aisup-sub-acc" id="aisup-adv-det" ${advOpen ? 'open' : ''}>
        <summary>پیشرفته (تاریخچه و آمار کلیدها)</summary>
        ${
          !advLoaded
            ? `<p class="small muted">برای دریافت آمار باز کنید…</p>`
            : `
              <div class="aisup-bars">${historyRuns
                .slice(0, 14)
                .reverse()
                .map((r) => `<span class="aisup-bar ${barHeightClass(asNum(r.counts?.open), maxRun)}" title="${esc(`${formatEpochJalali(r.at)}: ${asNum(r.counts?.open)}`)}"></span>`)
                .join('')}</div>
              <div class="small muted">پراستفاده‌ترین کلیدها:</div>
              <div class="aisup-usage-list">${usage.buttons.slice(0, 10).map((b) => `<div class="aisup-usage-row"><span>${esc(b.view)} ← ${esc(b.action)}</span><small>${faNumber(asNum(b.n))} بار · ${faNumber(asNum(b.err))} خطا</small></div>`).join('') || '<p class="small muted">داده‌ای نیست.</p>'}</div>
              <div class="small muted">مسیرهای سرور (میانگین و p95):</div>
              <div class="aisup-usage-list">${usage.routes.slice(0, 10).map((r) => `<div class="aisup-usage-row"><span>${esc(r.route)}</span><small>${faNumber(asNum(r.n))} · میانگین ${faNumber(asNum(r.avgMs))}ms · p95 ${faNumber(asNum(r.p95Ms))}ms</small></div>`).join('') || '<p class="small muted">داده‌ای نیست.</p>'}</div>
              <div class="small muted">رسانه، صف همگام‌سازی و Supabase:</div>
              <div class="aisup-usage-list">
                <div class="aisup-usage-row"><span>پیوست‌های چت (عکس/ویس/فایل)</span><small>${faNumber(asNum(usage.media?.total))} ارسال · ${faNumber(asNum(usage.media?.fail))} ناموفق</small></div>
                <div class="aisup-usage-row"><span>صف همگام‌سازی</span><small>${faNumber(asNum(usage.sync?.lastPending))} منتظر · ${faNumber(asNum(usage.sync?.errCount))} خطا</small></div>
                <div class="aisup-usage-row"><span>Supabase</span><small>${faNumber(asNum(usage.supabase?.errCount))} خطا</small></div>
              </div>
            `
        }
      </details>
    `;
  }

  function render() {
    container.innerHTML = `
      <div class="aisup-root${isFullscreen ? ' is-fullscreen' : ''}">
        ${settingsOnly ? '' : `<div class="aisup-main-head"><div><span class="aisup-audit-eyebrow">EMPEROR · INTELLIGENCE</span><h2>ناظر هوشمند</h2><p>مرکز پایش، تحلیل و کنترل کیفیت امپراطور چرم</p></div><button type="button" class="btn btn-secondary btn-sm" id="aisup-fullscreen-toggle">${isFullscreen ? 'خروج از تمام‌صفحه' : 'نمایش تمام‌صفحه'}</button></div>${renderTabs()}`}
        ${statusMsg ? `<div class="aisup-err">${esc(statusMsg)}</div>` : ''}
        ${loading ? `<div class="inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال دریافت…' })}</div>` : ''}
        <div class="aisup-body">
          ${settingsOnly || tab === 'settings' ? renderSettings() : tab === 'today' ? renderToday() : tab === 'findings' ? renderFindings() : tab === 'ui-audit' ? renderUiAudit() : renderFixes()}
        </div>
      </div>
    `;
    bind();
  }

  function bind() {
    container.querySelector('#aisup-fullscreen-toggle')?.addEventListener('click', () => {
      isFullscreen = !isFullscreen;
      render();
    });
    container.querySelector('#aisup-ui-audit-refresh')?.addEventListener('click', async () => {
      try { await loadUiAudit(); render(); }
      catch (err) { showToast(err?.message || 'دریافت گزارش تست ناموفق بود.', 'warn'); }
    });
    const auditSearchInput = container.querySelector('#aisup-ui-audit-search');
    if (auditSearchInput) {
      const applyAuditSearch = () => {
        uiAuditSearch = String(auditSearchInput.value || '');
        const q = uiAuditSearch.normalize('NFKC').toLocaleLowerCase('fa').replace(/[\u200c\s]+/g, ' ').trim();
        container.querySelectorAll('[data-aisup-audit-row]').forEach((row) => {
          const haystack = String(row.getAttribute('data-search') || '').normalize('NFKC').toLocaleLowerCase('fa').replace(/[\u200c\s]+/g, ' ');
          row.hidden = Boolean(q && !haystack.includes(q));
        });
      };
      auditSearchInput.addEventListener('input', applyAuditSearch);
      applyAuditSearch();
    }
    container.querySelector('#aisup-ui-audit-copy')?.addEventListener('click', async () => {
      const command = 'QA_BASE_URL=https://emperor-test.weblines.ir QA_EMAIL=<test-admin-email> QA_PASSWORD=<test-admin-password> npm run test:ui-audit';
      try {
        await navigator.clipboard.writeText(command);
        showToast('دستور اجرا کپی شد؛ مقادیر حساب تست را فقط در محیط محلی وارد کنید.', 'ok');
      } catch {
        showToast('کپی خودکار در دسترس نیست؛ دستور در راهنمای QA آمده است.', 'warn');
      }
    });
    container.querySelectorAll('[data-aisup-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tab = btn.dataset.aisupTab;
        refreshCurrentTab();
      });
    });

    container.querySelector('#aisup-run-btn')?.addEventListener('click', async () => {
      try {
        await supFetch(store, '/run', { method: 'POST', body: { mode: 'full' }, context: 'run' });
        showToast('بررسی انجام شد.', 'ok');
        await loadOverview();
      } catch (err) {
        showToast(err?.message || 'بررسی ناموفق بود.', 'warn');
      }
      render();
    });

    container.querySelector('#aisup-ask-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const q = String(container.querySelector('#aisup-ask-in')?.value || '').trim();
      if (!q || askBusy) return;
      askQ = q;
      askBusy = true;
      askErr = '';
      render();
      try {
        const res = await supFetch(store, '/ask', { method: 'POST', body: { question: q } });
        askReply = { answer: asStr(res.answer), dataTypes: asArr(res.dataTypes).map((x) => asStr(x)), aiDataLevel: asStr(res.aiDataLevel) };
      } catch (err) {
        askErr = err?.message || 'پاسخ دستیار ناموفق بود.';
        askReply = null;
      } finally {
        askBusy = false;
        render();
      }
    });

    container.querySelectorAll('[data-aisup-open-finding]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.aisupOpenFinding;
        tab = 'findings';
        expandedFindingId = id || '';
        await refreshCurrentTab();
        if (id) {
          try {
            findingDetails.set(id, parseFindingDetail(await supFetch(store, `/findings/${encodeURIComponent(id)}`)));
            render();
          } catch (err) {
            showToast(err?.message || 'دریافت جزئیات ناموفق بود.', 'error');
          }
        }
      });
    });

    container.querySelector('#aisup-f-status')?.addEventListener('change', (e) => { filterStatus = e.target.value; refreshCurrentTab(); });
    container.querySelector('#aisup-f-area')?.addEventListener('change', (e) => { filterArea = e.target.value; refreshCurrentTab(); });
    container.querySelector('#aisup-f-sev')?.addEventListener('change', (e) => { filterSev = e.target.value; refreshCurrentTab(); });

    container.querySelectorAll('[data-aisup-detail]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.aisupDetail;
        if (expandedFindingId === id) { expandedFindingId = ''; render(); return; }
        expandedFindingId = id;
        render();
        try {
          findingDetails.set(id, parseFindingDetail(await supFetch(store, `/findings/${encodeURIComponent(id)}`)));
        } catch (err) {
          showToast(err?.message || 'دریافت موارد ناموفق بود.', 'error');
        }
        render();
      });
    });

    container.querySelectorAll('[data-aisup-goto]').forEach((btn) => {
      btn.addEventListener('click', () => ctx?.navigate?.(btn.dataset.aisupGoto));
    });

    container.querySelectorAll('[data-aisup-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.aisupId;
        const act = btn.dataset.aisupAct;
        try {
          await supFetch(store, `/findings/${encodeURIComponent(id)}/${act}`, {
            method: 'POST',
            body: act === 'snooze' ? { days: 3 } : {},
          });
          showToast('انجام شد.', 'ok');
          await loadFindings();
          render();
        } catch (err) {
          showToast(err?.message || 'ناموفق بود.', 'error');
        }
      });
    });

    container.querySelectorAll('[data-aisup-apply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.aisupApply;
        const itemId = btn.dataset.aisupItem;
        const fixLabel = btn.dataset.aisupFixlabel || '';
        openFixConfirmDialog({
          fixLabel,
          onConfirm: async () => {
            await supFetch(store, `/findings/${encodeURIComponent(fid)}/apply`, {
              method: 'POST',
              body: { itemId },
            });
            showToast('اصلاح این مورد انجام شد.', 'ok');
            findingDetails.set(fid, parseFindingDetail(await supFetch(store, `/findings/${encodeURIComponent(fid)}`)));
            await loadFindings();
            render();
          },
        });
      });
    });

    container.querySelectorAll('[data-aisup-icat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        inboxCat = btn.dataset.aisupIcat || '';
        refreshCurrentTab();
      });
    });
    container.querySelector('#aisup-i-unread')?.addEventListener('change', (ev) => {
      inboxUnreadOnly = Boolean(ev.currentTarget?.checked);
      refreshCurrentTab();
    });

    container.querySelector('#aisup-read-all')?.addEventListener('click', async () => {
      try {
        await supFetch(store, '/inbox/read', { method: 'POST', body: { all: true } });
        inbox.unread = 0;
        inbox.unreadByCategory = {};
        inbox.items = inbox.items.map((x) => ({ ...x, read: true }));
        syncBadge({ unread: 0, counts: overview?.counts || { bad: 0 } });
        render();
      } catch (err) {
        showToast(err?.message || 'ناموفق بود.', 'error');
      }
    });

    container.querySelectorAll('[data-aisup-undo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await supFetch(store, `/grants/${encodeURIComponent(btn.dataset.aisupUndo)}/undo`, {
            method: 'POST',
            body: {},
            context: 'undo',
          });
          showToast('بازگردانی انجام شد.', 'ok');
          await loadGrantsAndInbox();
          render();
        } catch (err) {
          showToast(err?.message || 'بازگردانی ناموفق بود.', 'warn');
        }
      });
    });

    container.querySelector('#aisup-add-mgr')?.addEventListener('click', () => {
      const name = String(container.querySelector('#aisup-mgr-name')?.value || '').trim() || 'مدیر';
      const baleChatId = String(container.querySelector('#aisup-mgr-id')?.value || '').replace(/\s+/g, '');
      if (!/^-?\d{4,20}$/.test(baleChatId)) {
        showToast('شناسه چت بله معتبر نیست (فقط عدد).', 'warn');
        return;
      }
      const list = Array.isArray(settings.trustedManagers) ? [...settings.trustedManagers] : [];
      if (!list.some((m) => m.baleChatId === baleChatId)) {
        list.push({ name, baleChatId });
        settings.trustedManagers = list;
      }
      render();
    });

    container.querySelectorAll('[data-aisup-del-mgr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.aisupDelMgr);
        settings.trustedManagers = (settings.trustedManagers || []).filter((_, i) => i !== idx);
        render();
      });
    });

    container.querySelector('#aisup-settings-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const body = {
        enabled: Boolean(container.querySelector('#aisup-s-enabled')?.checked),
        baleEnabled: Boolean(container.querySelector('#aisup-s-bale')?.checked),
        llmEnabled: Boolean(container.querySelector('#aisup-s-llm')?.checked),
        geminiBaseUrl: String(container.querySelector('#aisup-s-relay')?.value || '').trim() || DEFAULT_GEMINI_BASE_URL,
        geminiModel: String(container.querySelector('#aisup-s-model')?.value || '').trim() || DEFAULT_SUPERVISOR_MODEL,
        aiDataLevel: container.querySelector('#aisup-s-datalevel')?.value || 'masked',
        trustedManagers: settings.trustedManagers || [],
        dailyHour: Number(container.querySelector('#aisup-s-hour')?.value),
        quickEveryMin: Number(container.querySelector('#aisup-s-min')?.value),
        notifyMinSeverity: container.querySelector('#aisup-s-sev')?.value,
        thresholds: Object.fromEntries(
          Object.keys(THRESHOLD_LABELS).map((k) => [k, Number(container.querySelector(`#aisup-th-${k}`)?.value)])
        ),
      };
      try {
        const res = await supFetch(store, '/settings', { method: 'PUT', body });
        settings = parseSettings(res.settings);
        showToast('تنظیمات ذخیره شد.', 'ok');
        render();
      } catch (err) {
        showToast(err?.message || 'ذخیره ناموفق بود.', 'error');
      }
    });

    const saveSecretPatch = async (patch, inputsToClear = []) => {
      try {
        const res = await supFetch(store, '/secrets', { method: 'PUT', body: patch });
        secrets = parseSecrets(res);
        inputsToClear.forEach((el) => { if (el) el.value = ''; });
        showToast('تنظیمات اتصال ذخیره شد.', 'ok');
        await loadOverview().catch(() => {});
        render();
      } catch (err) {
        showToast(err?.message || 'ذخیره اتصال ناموفق بود.', 'error');
      }
    };

    container.querySelector('#aisup-save-secrets')?.addEventListener('click', async () => {
      const gEl = container.querySelector('#aisup-sec-gemini');
      const bEl = container.querySelector('#aisup-sec-bale');
      const cEl = container.querySelector('#aisup-sec-chats');
      const lEl = container.querySelector('#aisup-sec-listen');
      const patch = {};
      if (gEl && gEl.value.trim()) patch.geminiKey = gEl.value.trim();
      if (bEl && bEl.value.trim()) patch.baleToken = bEl.value.trim();
      if (cEl) patch.baleChatIds = cEl.value.trim();
      if (lEl) patch.baleListen = Boolean(lEl.checked);
      await saveSecretPatch(patch, [gEl, bEl]);
    });

    container.querySelector('#aisup-clr-gemini')?.addEventListener('click', () => saveSecretPatch({ geminiKey: '' }, [container.querySelector('#aisup-sec-gemini')]));
    container.querySelector('#aisup-clr-bale')?.addEventListener('click', () => saveSecretPatch({ baleToken: '' }, [container.querySelector('#aisup-sec-bale')]));

    container.querySelector('#aisup-mk-create')?.addEventListener('click', async () => {
      try {
        const res = await supFetch(store, '/monitor-key', { method: 'POST', body: {} });
        openOneTimeKeyDialog(res.key || '');
        const sc = await supFetch(store, '/secrets');
        secrets = parseSecrets(sc);
        render();
      } catch (err) {
        showToast(err?.message || 'ساخت کلید ناموفق بود.', 'error');
      }
    });

    container.querySelector('#aisup-mk-revoke')?.addEventListener('click', () => {
      openRevokeConfirmDialog(async () => {
        const res = await supFetch(store, '/monitor-key/revoke', { method: 'POST', body: {} });
        secrets = parseSecrets(res);
        showToast('کلید ناظر ابطال شد.', 'ok');
        render();
      });
    });

    container.querySelector('#aisup-adv-det')?.addEventListener('toggle', async (ev) => {
      advOpen = Boolean(ev.currentTarget?.open);
      if (advOpen && !advLoaded) {
        try {
          await loadAdvanced();
          render();
        } catch (err) {
          showToast(err?.message || 'دریافت آمار ناموفق بود.', 'error');
        }
      }
    });
  }

  await refreshCurrentTab();
}
