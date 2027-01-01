/**
 * نوار ابزار ریز و آیکونی پرونده‌ها (۳۲×۳۲ پیکسل) + منطق فیلتر/مرتب‌سازی/«در جریان»
 * - Lazy-loaded تا هیچ باری به بودجه جاوااسکریپت شروع (۱۸۵KB) اضافه نشود.
 * - یک گذر O(n) روی ۷٬۰۰۰+ سفارش، بدون دستکاری آرایه اصلی.
 * - رنگ‌ها فقط از توکن‌های تم (هیچ رنگ ثابت سفید/مشکی وجود ندارد).
 */
import { esc } from '../core/security.js';
import {
  faNumber,
  toLatinDigits,
  normalizePersian,
  toJalaliISO,
  jalaliToGregorian,
  displayJalali,
} from '../core/jalali.js';
import { pushOverlayHistory } from '../ui/feedback.js';

export const ACTIVE_WINDOW_DAYS = 7;
export const ACTIVE_WINDOW_MS = ACTIVE_WINDOW_DAYS * 86400_000;
const STORAGE_PREFIX = 'emperor_case_toolbar_v1:';

const ICO_SEARCH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const ICO_CAL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>';
const ICO_USER = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 5-6 8-6s6.5 2 8 6"/></svg>';
const ICO_CLOCK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const ICO_SORT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v16m0 0-3-3m3 3 3-3M17 20V4m0 0-3 3m3-3 3 3"/></svg>';
const ICO_CLEAR = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';

export const CASE_SORT_OPTIONS = Object.freeze([
  { key: 'newest', label: 'جدیدترین' },
  { key: 'oldest', label: 'قدیمی‌ترین' },
  { key: 'amount_desc', label: 'بیشترین مبلغ' },
  { key: 'name_asc', label: 'نام مشتری' },
]);

export const CASE_DATE_PRESETS = Object.freeze([
  { key: 'today', label: 'امروز' },
  { key: '7d', label: '۷ روز' },
  { key: 'this_month', label: 'این ماه' },
  { key: 'custom', label: 'بازه دلخواه' },
]);

export function createDefaultCaseFilterState() {
  return {
    query: '',
    datePreset: '', // '' | 'today' | '7d' | 'this_month' | 'custom'
    dateField: 'order', // 'order' | 'ship'
    dateFrom: '',
    dateTo: '',
    names: [], // multi-select customer or seller names
    activeOnly: false, // قانون «در جریان»
    sort: 'newest', // newest | oldest | amount_desc | name_asc
  };
}

function getStorageKey(scope = 'orders', userKey = 'anon') {
  return `${STORAGE_PREFIX}${String(scope || 'orders')}:${String(userKey || 'anon')}`;
}

export function loadCaseFilterState(scope = 'orders', userKey = 'anon') {
  const base = createDefaultCaseFilterState();
  try {
    const raw = globalThis.localStorage?.getItem(getStorageKey(scope, userKey));
    if (!raw) return base;
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return base;
    return {
      query: typeof p.query === 'string' ? p.query.slice(0, 120) : '',
      datePreset: ['today', '7d', 'this_month', 'custom'].includes(p.datePreset) ? p.datePreset : '',
      dateField: p.dateField === 'ship' ? 'ship' : 'order',
      dateFrom: typeof p.dateFrom === 'string' ? p.dateFrom.slice(0, 16) : '',
      dateTo: typeof p.dateTo === 'string' ? p.dateTo.slice(0, 16) : '',
      names: Array.isArray(p.names) ? p.names.filter((x) => typeof x === 'string' && x.trim()).slice(0, 30) : [],
      activeOnly: Boolean(p.activeOnly),
      sort: CASE_SORT_OPTIONS.some((o) => o.key === p.sort) ? p.sort : 'newest',
    };
  } catch {
    return base;
  }
}

export function saveCaseFilterState(scope = 'orders', userKey = 'anon', state) {
  try {
    const s = state || createDefaultCaseFilterState();
    globalThis.localStorage?.setItem(getStorageKey(scope, userKey), JSON.stringify({
      query: String(s.query || '').slice(0, 120),
      datePreset: s.datePreset || '',
      dateField: s.dateField === 'ship' ? 'ship' : 'order',
      dateFrom: s.dateFrom || '',
      dateTo: s.dateTo || '',
      names: Array.isArray(s.names) ? s.names.slice(0, 30) : [],
      activeOnly: Boolean(s.activeOnly),
      sort: s.sort || 'newest',
    }));
  } catch { /* ignore storage errors */ }
}

/** نرمال‌سازی متن و تبدیل یکسان اعداد فارسی/عربی/انگلیسی برای جستجو */
export function normalizeCaseQuery(input) {
  return normalizePersian(toLatinDigits(String(input ?? '')));
}

/** تبدیل تاریخ شمسی (1405/09/15) یا timestamp/ISO میلادی به epoch UTC روزانه */
export function parseAnyDateToMs(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const s = toLatinDigits(String(raw)).trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return n < 1e11 ? n * 1000 : n;
  }
  const slash = s.replace(/-/g, '/').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (slash) {
    const y = Number(slash[1]);
    const m = Number(slash[2]);
    const d = Number(slash[3]);
    if (y >= 1300 && y <= 1550) {
      const [gy, gm, gd] = jalaliToGregorian(y, m, d);
      return Date.UTC(gy, gm - 1, gd, 0, 0, 0);
    }
    if (y >= 1970 && y <= 2200) {
      return Date.UTC(y, m - 1, d, 0, 0, 0);
    }
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : null;
}

function isJalaliLeapYear(year) {
  const rem = ((year - 474) % 2820 + 2820) % 2820 + 474;
  return (((rem + 38) * 682) % 2816) < 682;
}

function maxDaysInJalaliMonth(year, month) {
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  return isJalaliLeapYear(year) ? 30 : 29;
}

/**
 * اعتبارسنجی تاریخ فیلتر شمسی (رد کردن مقادیری مثل 9999/99/99 یا ماه/روز نامعتبر)
 */
export function validateJalaliFilterDate(raw, { allowEmpty = true, allowMonth = false } = {}) {
  const s = toLatinDigits(String(raw ?? '')).trim().replace(/-/g, '/');
  if (!s) return allowEmpty ? { ok: true, normalized: '' } : { ok: false, normalized: '', error: 'تاریخ خالی است.' };
  const full = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (full) {
    const y = Number(full[1]);
    const m = Number(full[2]);
    const d = Number(full[3]);
    if (y < 1300 || y > 1550) return { ok: false, normalized: '', error: 'سال شمسی باید بین ۱۳۰۰ تا ۱۵۵۰ باشد.' };
    if (m < 1 || m > 12) return { ok: false, normalized: '', error: 'ماه باید بین ۰۱ تا ۱۲ باشد.' };
    const maxD = maxDaysInJalaliMonth(y, m);
    if (d < 1 || d > maxD) return { ok: false, normalized: '', error: `روز برای این ماه باید بین ۰۱ تا ${faNumber(maxD)} باشد.` };
    return { ok: true, normalized: `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}` };
  }
  if (allowMonth) {
    const ym = s.match(/^(\d{4})\/(\d{1,2})$/);
    if (ym) {
      const y = Number(ym[1]);
      const m = Number(ym[2]);
      if (y < 1300 || y > 1550) return { ok: false, normalized: '', error: 'سال شمسی باید بین ۱۳۰۰ تا ۱۵۵۰ باشد.' };
      if (m < 1 || m > 12) return { ok: false, normalized: '', error: 'ماه باید بین ۰۱ تا ۱۲ باشد.' };
      return { ok: true, normalized: `${y}/${String(m).padStart(2, '0')}` };
    }
  }
  return { ok: false, normalized: '', error: allowMonth ? 'فرمت تاریخ باید YYYY/MM یا YYYY/MM/DD باشد.' : 'فرمت تاریخ باید YYYY/MM/DD باشد.' };
}

/** تاریخ شمسی ISO (YYYY/MM/DD) از یک مقدار تاریخ دلخواه */
export function toJalaliDateKey(raw) {
  if (!raw) return '';
  const s = toLatinDigits(String(raw)).trim().replace(/-/g, '/');
  const jm = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (jm) {
    const chk = validateJalaliFilterDate(`${jm[1]}/${jm[2]}/${jm[3]}`, { allowEmpty: false });
    if (chk.ok) return chk.normalized;
    const y = Number(jm[1]);
    if (y < 1970 || y > 2200) return '';
  }
  const ms = parseAnyDateToMs(raw);
  if (ms === null) return '';
  return toJalaliISO(new Date(ms));
}

export function getShipDateRaw(order) {
  if (!order || typeof order !== 'object') return '';
  return (
    order.parcel?.barcodeDate ||
    order.parcel?.barcodeAt ||
    order.barcodeDate ||
    order.barcodeAt ||
    order.parcel?.date ||
    order.shippedDate ||
    order.shippedAt ||
    ''
  );
}

/**
 * قانون کسب‌وکار «در جریان»:
 * - سفارش ارسال‌نشده: همیشه در جریان (true)
 * - سفارش ارسال‌شده: فقط اگر از تاریخ ثبت بارکدش (یا parcel.date) کمتر از ۷ روز گذشته باشد (true)
 * - سفارش ارسال‌شده بدون تاریخ بارکد/بسته: از جریان خارج است (false)
 */
export function isOrderActive(order, nowMs = Date.now()) {
  if (!order || typeof order !== 'object' || order.archived) return false;
  const st = String(order.shipStatus || '').toLowerCase();
  const wfStage = String(order.workflow?.stage || '').toLowerCase();
  const hasBarcode = Boolean(order.parcel?.barcode || order.barcode);
  const isShipped =
    st === 'shipped' ||
    st === 'hist' ||
    order.sent === true ||
    wfStage === 'shipped_awaiting_close' ||
    wfStage === 'closed' ||
    hasBarcode;
  if (!isShipped) return true;

  const shipDateRaw = getShipDateRaw(order);
  const shipMs = parseAnyDateToMs(shipDateRaw);
  if (shipMs === null) return false;

  // اگر تاریخ بدون ساعت (شمسی/روزانه) است، شروع روز امروز را ملاک بگذاریم تا دقیقاً < 7 روز محاسبه شود
  const isDateOnly = typeof shipDateRaw === 'string' && /^\s*[0-9۰-۹٠-٩]{4}[/-][0-9۰-۹٠-٩]{1,2}[/-][0-9۰-۹٠-٩]{1,2}\s*$/.test(shipDateRaw);
  if (isDateOnly) {
    const todayIso = toJalaliISO(new Date(nowMs));
    const todayMs = parseAnyDateToMs(todayIso);
    const diff = todayMs - shipMs;
    return diff < ACTIVE_WINDOW_MS;
  }
  return (nowMs - shipMs) < ACTIVE_WINDOW_MS;
}

/** هم‌ارز سمت کلاینت isOrderVisibleToUser برای اعمال فیلتر دسترسی روی لیست */
export function isCaseVisibleToUser(order, roleState) {
  if (!order || !roleState) return true;
  const role = String(roleState.role || roleState.roleKey || '').toLowerCase();
  if (!role || role === 'admin' || role === 'accountant' || role === 'packer' || role === 'owner') return true;
  const perms = Array.isArray(roleState.permissions) ? roleState.permissions : [];
  if (perms.includes('*') || perms.includes('orders.view_all') || perms.includes('o.all')) return true;
  if (role === 'staff' || role === 'seller' || role === 'operator') {
    const uid = String(roleState.uid || roleState.id || '').trim();
    const ordUid = String(order.sellerUserId || '').trim();
    if (uid && ordUid) return uid === ordUid;
    const myName = normalizeCaseQuery(roleState.name || '');
    const ordSeller = normalizeCaseQuery(order.seller || '');
    if (!myName || !ordSeller) return false;
    return ordSeller === myName;
  }
  return true;
}

export function resolveCaseDateRange(presetKey, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const todayIso = toJalaliISO(now);
  const [jy, jm] = todayIso.split('/').map(Number);
  const pad2 = (n) => String(n).padStart(2, '0');
  if (presetKey === 'today') return { dateFrom: todayIso, dateTo: todayIso };
  if (presetKey === '7d') return { dateFrom: toJalaliISO(new Date(nowMs - 6 * 86400_000)), dateTo: todayIso };
  if (presetKey === 'this_month') return { dateFrom: `${jy}/${pad2(jm)}/01`, dateTo: `${jy}/${pad2(jm)}/31` };
  return { dateFrom: '', dateTo: '' };
}

function buildSearchHay(o) {
  if (o._caseHay !== undefined) return o._caseHay;
  const lines = Array.isArray(o.lines)
    ? o.lines.map((ln) => `${ln?.name || ''} ${ln?.product || ''}`).join(' ')
    : '';
  const parcelBcs = Array.isArray(o.parcels)
    ? o.parcels.map((p) => p?.barcode || '').join(' ')
    : '';
  const hay = normalizeCaseQuery(
    `${o.customerName || ''} ${o.phone || ''} ${o.displayPhone || ''} ${o.oc || ''} ${o.code || ''} ${o.cc || ''} ${o.customerCode || ''} ${o.product || ''} ${o.city || ''} ${o.seller || ''} ${lines} ${o.parcel?.barcode || o.barcode || ''} ${parcelBcs}`
  );
  try { o._caseHay = hay; } catch { /* frozen object */ }
  return hay;
}

/**
 * فیلتر ترکیبی + مرتب‌سازی در یک گذر O(n) روی ۷٬۰۰۰+ سفارش
 */
export function filterAndSortCases(orders, filterState = {}, opts = {}) {
  const list = Array.isArray(orders) ? orders : [];
  const f = filterState || {};
  const nowMs = opts.nowMs ?? Date.now();
  const roleState = opts.roleState || null;

  const q = normalizeCaseQuery(f.query || '');
  const activeOnly = Boolean(f.activeOnly);
  const dateField = f.dateField === 'ship' ? 'ship' : 'order';
  let dateFrom = f.dateFrom ? toJalaliDateKey(f.dateFrom) : '';
  let dateTo = f.dateTo ? toJalaliDateKey(f.dateTo) : '';
  if (f.datePreset && f.datePreset !== 'custom' && !dateFrom && !dateTo) {
    const r = resolveCaseDateRange(f.datePreset, nowMs);
    dateFrom = r.dateFrom;
    dateTo = r.dateTo;
  }
  const hasDate = Boolean(dateFrom || dateTo);
  const nameSet = Array.isArray(f.names) && f.names.length
    ? new Set(f.names.map((n) => normalizeCaseQuery(n)).filter(Boolean))
    : null;

  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const o = list[i];
    if (!o) continue;
    if (roleState && !isCaseVisibleToUser(o, roleState)) continue;
    if (activeOnly && !isOrderActive(o, nowMs)) continue;
    if (hasDate) {
      const key = dateField === 'ship'
        ? toJalaliDateKey(getShipDateRaw(o))
        : toJalaliDateKey(o.date || o.createdAt);
      if (!key) continue;
      if (dateFrom && key < dateFrom) continue;
      if (dateTo && key > dateTo) continue;
    }
    if (nameSet) {
      const cName = normalizeCaseQuery(o.customerName || '');
      const sName = normalizeCaseQuery(o.seller || '');
      if (!nameSet.has(cName) && !nameSet.has(sName)) continue;
    }
    if (q && !buildSearchHay(o).includes(q)) continue;
    out.push(o);
  }

  const sortKey = f.sort || 'newest';
  out.sort((a, b) => {
    if (sortKey === 'oldest') {
      const ad = toJalaliDateKey(a.date || a.createdAt) || '';
      const bd = toJalaliDateKey(b.date || b.createdAt) || '';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return (Number(a.oc || a.code) || 0) - (Number(b.oc || b.code) || 0);
    }
    if (sortKey === 'amount_desc') {
      return (Number(b.amountToman ?? b.amount) || 0) - (Number(a.amountToman ?? a.amount) || 0);
    }
    if (sortKey === 'name_asc') {
      return String(a.customerName || '').localeCompare(String(b.customerName || ''), 'fa');
    }
    const ad = toJalaliDateKey(a.date || a.createdAt) || '';
    const bd = toJalaliDateKey(b.date || b.createdAt) || '';
    if (bd !== ad) return bd > ad ? 1 : -1;
    return (Number(b.oc || b.code) || 0) - (Number(a.oc || a.code) || 0);
  });

  return out;
}

export function getActiveCaseChips(f = {}) {
  const chips = [];
  if (f.query) chips.push({ key: 'query', label: `جستجو: ${String(f.query).slice(0, 20)}` });
  if (f.datePreset && f.datePreset !== 'custom') {
    const lbl = CASE_DATE_PRESETS.find((p) => p.key === f.datePreset)?.label || f.datePreset;
    chips.push({ key: 'date', label: `${f.dateField === 'ship' ? 'ارسال' : 'ثبت'}: ${lbl}` });
  } else if (f.dateFrom || f.dateTo) {
    const range = `${f.dateFrom ? displayJalali(f.dateFrom) : '…'} تا ${f.dateTo ? displayJalali(f.dateTo) : '…'}`;
    chips.push({ key: 'date', label: `${f.dateField === 'ship' ? 'ارسال' : 'ثبت'}: ${range}` });
  }
  if (Array.isArray(f.names)) {
    for (const n of f.names) chips.push({ key: `name:${n}`, label: n });
  }
  if (f.activeOnly) chips.push({ key: 'activeOnly', label: 'در جریان' });
  if (f.sort && f.sort !== 'newest') {
    const lbl = CASE_SORT_OPTIONS.find((s) => s.key === f.sort)?.label || f.sort;
    chips.push({ key: 'sort', label: `مرتب: ${lbl}` });
  }
  return chips;
}

export function renderCaseToolbarHtml({ idPrefix = 'ctb', state, resultCount = 0, hasExternalFilters = false } = {}) {
  const f = state || createDefaultCaseFilterState();
  const chips = getActiveCaseChips(f);
  const hasAny = chips.length > 0 || Boolean(hasExternalFilters) || Boolean(String(f.query || '').trim());
  const dateActive = Boolean(f.datePreset || f.dateFrom || f.dateTo);
  const namesActive = Array.isArray(f.names) && f.names.length > 0;
  const sortActive = Boolean(f.sort && f.sort !== 'newest');

  return `
    <div class="case-toolbar-wrap" id="${esc(idPrefix)}-wrap">
      <div class="case-icon-bar" role="toolbar" aria-label="ابزار فیلتر و مرتب‌سازی پرونده‌ها">
        <button type="button" class="case-ico-btn ${f.query ? 'is-active' : ''}" data-ctb-act="search" title="جستجو" aria-label="جستجو">${ICO_SEARCH}</button>
        <button type="button" class="case-ico-btn ${dateActive ? 'is-active' : ''}" data-ctb-act="date" title="فیلتر تاریخ" aria-label="فیلتر تاریخ">${ICO_CAL}</button>
        <button type="button" class="case-ico-btn ${namesActive ? 'is-active' : ''}" data-ctb-act="names" title="فیلتر نام مشتری یا فروشنده" aria-label="فیلتر نام">${ICO_USER}</button>
        <button type="button" class="case-ico-btn ${f.activeOnly ? 'is-active' : ''}" data-ctb-act="active" title="فقط پرونده‌های در جریان" aria-label="در جریان" aria-pressed="${f.activeOnly ? 'true' : 'false'}">${ICO_CLOCK}</button>
        <button type="button" class="case-ico-btn ${sortActive ? 'is-active' : ''}" data-ctb-act="sort" title="مرتب‌سازی" aria-label="مرتب‌سازی">${ICO_SORT}</button>
        <button type="button" class="case-ico-btn" data-ctb-act="clear" title="پاک کردن فیلترها" aria-label="پاک کردن فیلترها" ${hasAny ? '' : 'disabled'}>${ICO_CLEAR}</button>
        <span class="case-count-badge" id="${esc(idPrefix)}-count" aria-live="polite">${faNumber(resultCount)}</span>
      </div>
      <div class="case-pop-host" id="${esc(idPrefix)}-pop" hidden></div>
      ${chips.length ? `<div class="case-chips-row">${chips.map((c) => `<button type="button" class="case-chip" data-ctb-rm="${esc(c.key)}" aria-label="حذف فیلتر ${esc(c.label)}">${esc(c.label)} ×</button>`).join('')}</div>` : ''}
    </div>
  `;
}

let openPopCleanup = null;

export function bindCaseToolbar({
  root,
  idPrefix = 'ctb',
  state,
  orders = [],
  sellers = [],
  onChange,
  onClearAll,
} = {}) {
  const wrap = root?.querySelector?.(`#${idPrefix}-wrap`);
  const pop = root?.querySelector?.(`#${idPrefix}-pop`);
  if (!wrap || !pop) return;

  let currentPop = '';
  let searchTimer = null;

  const closePop = ({ fromPopState = false } = {}) => {
    pop.hidden = true;
    pop.innerHTML = '';
    currentPop = '';
    if (openPopCleanup) {
      const fn = openPopCleanup;
      openPopCleanup = null;
      if (!fromPopState) fn();
    }
  };

  const openPop = (kind, html, onMount) => {
    if (currentPop === kind && !pop.hidden) {
      closePop();
      return;
    }
    closePop();
    currentPop = kind;
    pop.innerHTML = html;
    pop.hidden = false;
    pushOverlayHistory('case-pop');
    const onPopState = () => closePop({ fromPopState: true });
    const onEsc = (e) => { if (e.key === 'Escape') closePop(); };
    const onOutside = (e) => { if (!wrap.contains(e.target)) closePop(); };
    window.addEventListener('popstate', onPopState, { once: true });
    document.addEventListener('keydown', onEsc);
    setTimeout(() => document.addEventListener('click', onOutside), 0);
    openPopCleanup = () => {
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('keydown', onEsc);
      document.removeEventListener('click', onOutside);
    };
    onMount?.(pop, closePop);
  };

  const emit = (patch) => {
    Object.assign(state, patch);
    onChange?.({ ...state });
  };

  wrap.querySelectorAll('[data-ctb-rm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.ctbRm || '';
      if (k === 'query') emit({ query: '' });
      else if (k === 'date') emit({ datePreset: '', dateFrom: '', dateTo: '' });
      else if (k === 'activeOnly') emit({ activeOnly: false });
      else if (k === 'sort') emit({ sort: 'newest' });
      else if (k.startsWith('name:')) {
        const target = k.slice(5);
        emit({ names: (state.names || []).filter((x) => x !== target) });
      }
    });
  });

  wrap.querySelectorAll('[data-ctb-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.dataset.ctbAct;
      if (act === 'active') {
        emit({ activeOnly: !state.activeOnly });
        return;
      }
      if (act === 'clear') {
        closePop();
        if (typeof onClearAll === 'function') onClearAll();
        else emit(createDefaultCaseFilterState());
        return;
      }
      if (act === 'search') {
        openPop('search', `
          <div class="case-pop-card">
            <input type="search" class="case-pop-input" id="${esc(idPrefix)}-q" placeholder="نام، تلفن، کد سفارش، مشتری یا محصول..." value="${esc(state.query || '')}" />
          </div>
        `, (el) => {
          const inp = el.querySelector(`#${idPrefix}-q`);
          inp?.focus();
          inp?.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => emit({ query: inp.value }), 150);
          });
        });
        return;
      }
      if (act === 'date') {
        openPop('date', `
          <div class="case-pop-card stack gap-xs">
            <div class="case-seg">
              <button type="button" class="case-seg-btn ${state.dateField !== 'ship' ? 'is-active' : ''}" data-df="order">تاریخ ثبت</button>
              <button type="button" class="case-seg-btn ${state.dateField === 'ship' ? 'is-active' : ''}" data-df="ship">تاریخ ارسال</button>
            </div>
            <div class="case-chip-grid">
              ${CASE_DATE_PRESETS.map((p) => `<button type="button" class="case-chip ${state.datePreset === p.key ? 'is-active' : ''}" data-dp="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
            </div>
            <div class="case-date-range" id="${esc(idPrefix)}-dr" ${state.datePreset === 'custom' ? '' : 'hidden'}>
              <input type="text" class="case-pop-input ltr" id="${esc(idPrefix)}-from" data-jalali-date placeholder="1405/01/01" value="${esc(state.dateFrom || '')}" aria-label="از تاریخ" />
              <input type="text" class="case-pop-input ltr" id="${esc(idPrefix)}-to" data-jalali-date placeholder="1405/12/29" value="${esc(state.dateTo || '')}" aria-label="تا تاریخ" />
              <p class="case-date-err small bad-text" id="${esc(idPrefix)}-dr-err" role="alert" hidden></p>
              <button type="button" class="case-mini-apply" id="${esc(idPrefix)}-dr-ok">اعمال</button>
            </div>
          </div>
        `, (el, close) => {
          el.querySelectorAll('[data-df]').forEach((b) => {
            b.addEventListener('click', () => {
              state.dateField = b.dataset.df === 'ship' ? 'ship' : 'order';
              el.querySelectorAll('[data-df]').forEach((x) => x.classList.toggle('is-active', x === b));
              onChange?.({ ...state });
            });
          });
          el.querySelectorAll('[data-dp]').forEach((b) => {
            b.addEventListener('click', () => {
              const key = b.dataset.dp;
              if (key === 'custom') {
                state.datePreset = 'custom';
                const dr = el.querySelector(`#${idPrefix}-dr`);
                if (dr) dr.hidden = false;
                return;
              }
              const range = resolveCaseDateRange(key);
              close();
              emit({ datePreset: key, dateFrom: range.dateFrom, dateTo: range.dateTo });
            });
          });
          el.querySelector(`#${idPrefix}-dr-ok`)?.addEventListener('click', () => {
            const fromInp = el.querySelector(`#${idPrefix}-from`);
            const toInp = el.querySelector(`#${idPrefix}-to`);
            const errEl = el.querySelector(`#${idPrefix}-dr-err`);
            const fChk = validateJalaliFilterDate(fromInp?.value || '');
            const tChk = validateJalaliFilterDate(toInp?.value || '');
            if (!fChk.ok || !tChk.ok) {
              if (errEl) {
                errEl.textContent = !fChk.ok ? fChk.error : tChk.error;
                errEl.hidden = false;
              }
              if (!fChk.ok) fromInp?.setAttribute('aria-invalid', 'true');
              else fromInp?.removeAttribute('aria-invalid');
              if (!tChk.ok) toInp?.setAttribute('aria-invalid', 'true');
              else toInp?.removeAttribute('aria-invalid');
              return;
            }
            if (errEl) errEl.hidden = true;
            fromInp?.removeAttribute('aria-invalid');
            toInp?.removeAttribute('aria-invalid');
            close();
            emit({ datePreset: 'custom', dateFrom: fChk.normalized, dateTo: tChk.normalized });
          });
        });
        return;
      }
      if (act === 'names') {
        const nameSet = new Set();
        for (const s of sellers || []) if (s) nameSet.add(String(s).trim());
        for (let i = 0; i < orders.length && nameSet.size < 200; i += 1) {
          const o = orders[i];
          if (o?.seller) nameSet.add(String(o.seller).trim());
          if (o?.customerName) nameSet.add(String(o.customerName).trim());
        }
        const allNames = Array.from(nameSet).filter(Boolean).sort((a, b) => a.localeCompare(b, 'fa'));
        const selected = new Set(state.names || []);
        const renderNames = (qStr = '') => {
          const nq = normalizeCaseQuery(qStr);
          const subset = nq ? allNames.filter((n) => normalizeCaseQuery(n).includes(nq)) : allNames.slice(0, 60);
          if (!subset.length) return '<p class="small muted">موردی یافت نشد</p>';
          return subset.map((n) => `
            <label class="case-name-opt">
              <input type="checkbox" value="${esc(n)}" ${selected.has(n) ? 'checked' : ''} />
              <span>${esc(n)}</span>
            </label>
          `).join('');
        };
        openPop('names', `
          <div class="case-pop-card stack gap-xs">
            <input type="search" class="case-pop-input" id="${esc(idPrefix)}-nf" placeholder="فیلتر نام..." />
            <div class="case-names-list" id="${esc(idPrefix)}-nl">${renderNames()}</div>
            <button type="button" class="case-mini-apply" id="${esc(idPrefix)}-n-ok">اعمال</button>
          </div>
        `, (el, close) => {
          const listEl = el.querySelector(`#${idPrefix}-nl`);
          const bindCbs = () => {
            listEl?.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
              cb.addEventListener('change', () => {
                if (cb.checked) selected.add(cb.value);
                else selected.delete(cb.value);
              });
            });
          };
          bindCbs();
          let t = null;
          el.querySelector(`#${idPrefix}-nf`)?.addEventListener('input', (ev) => {
            clearTimeout(t);
            t = setTimeout(() => {
              if (listEl) listEl.innerHTML = renderNames(ev.target.value);
              bindCbs();
            }, 150);
          });
          el.querySelector(`#${idPrefix}-n-ok`)?.addEventListener('click', () => {
            close();
            emit({ names: Array.from(selected) });
          });
        });
        return;
      }
      if (act === 'sort') {
        openPop('sort', `
          <div class="case-pop-card is-end stack gap-xs">
            ${CASE_SORT_OPTIONS.map((o) => `<button type="button" class="case-sort-opt ${state.sort === o.key ? 'is-active' : ''}" data-sort="${esc(o.key)}">${esc(o.label)}</button>`).join('')}
          </div>
        `, (el, close) => {
          el.querySelectorAll('[data-sort]').forEach((b) => {
            b.addEventListener('click', () => {
              close();
              emit({ sort: b.dataset.sort });
            });
          });
        });
      }
    });
  });
}
