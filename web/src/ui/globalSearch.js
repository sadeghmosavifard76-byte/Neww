/**
 * جستجوی مادر (یک جستجوی کامل برای کل اپ):
 * بخش‌ها و تنظیمات (از searchIndex.js) + مشتری‌ها + سفارش‌ها + تماس‌ها + یادداشت‌ها
 * با فیلتر موضوعی و کنترل دسترسی کامل بر اساس نقش کاربر (RBAC).
 */
import { esc, can } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, normalizePersian, toLatinDigits } from '../core/jalali.js';
import { deriveOrderLines } from '../core/orderLines.js';
import { crmRepo, toCanonicalPhone } from '../core/crmEngine.js';
import { openDialog, closeDialog, showToast } from './feedback.js';
import {
  SEARCH_RECENT_KEY,
  SEARCH_RECENT_MAX,
  filterSearchItems,
  getFallbackSuggestions,
  getPopularSearchItems,
  getSearchItemById,
  isSearchItemAllowed,
} from './searchIndex.js';

export const UNIFIED_SEARCH_FILTERS = Object.freeze([
  { key: 'all', label: 'همه' },
  { key: 'customer', label: 'مشتری' },
  { key: 'order', label: 'سفارش' },
  { key: 'parcel', label: 'مرسوله' },
  { key: 'call', label: 'تماس' },
  { key: 'note', label: 'یادداشت' },
  { key: 'section', label: 'بخش‌ها' },
]);

const TYPE_META = Object.freeze({
  section: { label: 'بخش', tone: 'muted' },
  customer: { label: 'مشتری', tone: 'info' },
  order: { label: 'سفارش', tone: 'gold' },
  parcel: { label: 'مرسوله', tone: 'info' },
  call: { label: 'تماس', tone: 'ok' },
  note: { label: 'یادداشت', tone: 'warn' },
});

function readRecent() {
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function pushRecent(id) {
  try {
    const next = [id, ...readRecent().filter((x) => x !== id)].slice(0, SEARCH_RECENT_MAX);
    localStorage.setItem(SEARCH_RECENT_KEY, JSON.stringify(next));
  } catch { /* ذخیره‌ی اختیاری است */ }
}

function digitsOnly(val) {
  return toLatinDigits(String(val || '')).replace(/\D+/g, '');
}

/**
 * اجرای جستجوی یکپارچه روی بخش‌ها و داده‌های زنده برنامه با رعایت کامل دسترسی‌ها
 */
export function runUnifiedSearch(query, ctxOrState, { filter = 'all', limit = 30 } = {}) {
  const qRaw = String(query || '').trim();
  const qNorm = normalizePersian(qRaw);
  const qDigits = digitsOnly(qRaw);
  if (!qNorm && !qDigits) return [];

  const isCtx = Boolean(ctxOrState && typeof ctxOrState.store?.getState === 'function');
  const state = isCtx ? ctxOrState.store.getState() : (ctxOrState?.state || ctxOrState || {});
  const role = isCtx ? ctxOrState.store.getRoleState?.() : (ctxOrState?.role || { isAdmin: true, permissions: ['*'] });

  const isPacker = String(role?.role || '').toLowerCase() === 'packer' || String(role?.roleKey || '').toLowerCase() === 'packer';
  const canCus = !isPacker && (Boolean(role?.isAdmin) || can(role, 'customers.view'));
  const canOrd = Boolean(role?.isAdmin) || can(role, 'orders.view');
  const canPrc = Boolean(role?.isAdmin) || can(role, 'parcels.view');
  const canCrm = !isPacker && (Boolean(role?.isAdmin) || can(role, 'crm.view'));
  const want = (k) => filter === 'all' || filter === k;
  const maxPerType = filter === 'all' ? Math.max(6, Math.ceil(limit / 3)) : limit;
  const out = [];

  // ۱) بخش‌ها و تنظیمات (از searchIndex.js)
  if (want('section')) {
    const secs = filterSearchItems(qRaw, role).slice(0, maxPerType);
    for (const it of secs) {
      out.push({
        type: 'section',
        id: it.id,
        icon: it.icon || '•',
        title: it.title,
        subtitle: it.subtitle || '',
        parentTitle: it.parentTitle || '',
        reason: 'نام بخش / کلیدواژه',
        score: 90,
        payload: { sectionId: it.id },
      });
    }
  }

  // ۲) مشتریان
  if (want('customer') && canCus) {
    let added = 0;
    const customers = Array.isArray(state.customers) ? state.customers : [];
    for (let i = 0; i < customers.length && added < maxPerType; i += 1) {
      const c = customers[i];
      if (!c) continue;
      const nm = normalizePersian(c.name || '');
      const ct = normalizePersian(c.city || '');
      const phD = digitsOnly(c.phone || c.displayPhone || '');
      const codeD = digitsOnly(c.code || c.customerCode || '');
      let reason = '';
      let score = 0;
      if (qDigits && qDigits.length >= 3 && phD.includes(qDigits)) {
        reason = 'شماره';
        score = phD.endsWith(qDigits) ? 110 : 95;
      } else if (qDigits && codeD && codeD === qDigits) {
        reason = 'کد مشتری';
        score = 105;
      } else if (qNorm && nm.includes(qNorm)) {
        reason = 'نام';
        score = nm.startsWith(qNorm) ? 100 : 85;
      } else if (qNorm && ct.includes(qNorm)) {
        reason = 'شهر';
        score = 65;
      }
      if (!reason) continue;
      const phone = String(c.displayPhone || c.phone || '').trim();
      out.push({
        type: 'customer',
        id: `cus_${c.id || phone}`,
        icon: '👤',
        title: c.name || 'مشتری',
        subtitle: [phone, c.city].filter(Boolean).join(' · '),
        parentTitle: c.code ? `کد #${formatCodeFa(c.code)}` : 'پرونده مشتری',
        reason,
        score,
        payload: { phone: c.phone || phone },
      });
      added += 1;
    }
  }

  // ۳) سفارش‌ها
  if (want('order') && canOrd) {
    let added = 0;
    const orders = Array.isArray(state.orders) ? state.orders : [];
    for (let i = 0; i < orders.length && added < maxPerType; i += 1) {
      const o = orders[i];
      if (!o || o.archived) continue;
      const codeD = digitsOnly(o.oc || o.code || '');
      const bcList = [
        o.barcode || '',
        o.parcel?.barcode || '',
        o.trackingCode || '',
        ...(Array.isArray(o.parcels) ? o.parcels.map((p) => p?.barcode || '') : []),
      ]
        .map((x) => digitsOnly(x))
        .filter(Boolean);
      const derivedLines = deriveOrderLines(o);
      const lineSearchTexts = derivedLines
        .map((l) => normalizePersian(`${l?.name || ''} ${l?.color || ''} ${l?.size || ''} ${isPacker ? '' : (l?.supplier || '')}`))
        .filter(Boolean);
      const nm = normalizePersian(o.customerName || '');
      const pr = normalizePersian(o.product || '');
      const phD = isPacker ? '' : digitsOnly(o.phone || o.displayPhone || '');
      let reason = '';
      let score = 0;
      if (qDigits && codeD && codeD === qDigits) {
        reason = 'کد سفارش';
        score = 115;
      } else if (qDigits && qDigits.length >= 4 && bcList.some((b) => b.includes(qDigits))) {
        reason = bcList.length > 1 ? 'کد رهگیری بسته' : 'کد رهگیری';
        score = 112;
      } else if (!isPacker && qDigits && qDigits.length >= 4 && phD.includes(qDigits)) {
        reason = 'شماره';
        score = 92;
      } else if (qNorm && nm.includes(qNorm)) {
        reason = 'نام مشتری';
        score = 84;
      } else if (qNorm && pr.includes(qNorm)) {
        reason = 'محصول';
        score = 72;
      } else if (qNorm && lineSearchTexts.some((ln) => ln.includes(qNorm))) {
        reason = 'محصول خط سفارش';
        score = 70;
      } else if (qDigits && codeD && codeD.includes(qDigits)) {
        reason = 'کد سفارش';
        score = 80;
      }
      if (!reason) continue;
      const lineSummary =
        derivedLines.length > 1
          ? derivedLines
              .map((l) => {
                const cs = [l.color || '', l.size ? `سایز ${l.size}` : ''].filter(Boolean).join('/');
                return `${l.name}${cs ? ` (${cs})` : ''}`;
              })
              .filter(Boolean)
              .join('، ')
          : (o.product || '');
      out.push({
        type: 'order',
        id: `ord_${o.id}`,
        icon: '🛍️',
        title: `سفارش #${formatCodeFa(o.oc || o.code)} · ${o.customerName || o.product || 'سفارش'}`,
        subtitle: [lineSummary, (o.amountToman || o.amount) ? formatToman(o.amountToman || o.amount) : ''].filter(Boolean).join(' · '),
        parentTitle: o.city ? `شهر: ${o.city}` : 'سفارش',
        reason,
        score,
        payload: { orderId: o.id },
      });
      added += 1;
    }
  }

  // ۳-ب) مرسوله‌ها (جستجو با بارکد، نام گیرنده، شهر یا نام مالک/تأمین‌کننده)
  if (want('parcel') && canPrc) {
    let added = 0;
    const parcels = Array.isArray(state.parcels) ? state.parcels : [];
    const suppliers = Array.isArray(ctxOrState?.suppliers)
      ? ctxOrState.suppliers
      : Array.isArray(state.suppliers)
        ? state.suppliers
        : [];
    const supNameById = new Map(suppliers.filter((s) => s && s.id).map((s) => [s.id, s.name || s.id]));
    const ownerLabel = (p) => {
      if (p?.supplierId === 'self') return 'ارسال خودمان';
      if (!p?.supplierId) return 'نامشخص';
      return supNameById.get(p.supplierId) || p.supplierName || p.supplierId;
    };
    for (let i = 0; i < parcels.length && added < maxPerType; i += 1) {
      const p = parcels[i];
      if (!p) continue;
      const bcD = digitsOnly(p.barcode || '');
      const owner = ownerLabel(p);
      const ownerNorm = normalizePersian(owner);
      const nm = normalizePersian(p.name || '');
      const ct = normalizePersian(p.city || '');
      let reason = '';
      let score = 0;
      if (qDigits && qDigits.length >= 4 && bcD.includes(qDigits)) {
        reason = 'بارکد';
        score = bcD === qDigits ? 118 : 112;
      } else if (qNorm && ownerNorm.includes(qNorm)) {
        reason = 'تأمین‌کننده / مالک';
        score = ownerNorm === qNorm ? 104 : 88;
      } else if (qNorm && nm.includes(qNorm)) {
        reason = 'گیرنده';
        score = 80;
      } else if (qNorm && ct.includes(qNorm)) {
        reason = 'شهر';
        score = 62;
      }
      if (!reason) continue;
      out.push({
        type: 'parcel',
        id: `prc_${p.id || p.barcode}`,
        icon: '📮',
        title: `${p.name || 'مرسوله'} · ${p.barcode || ''}`,
        subtitle: [p.city || '', p.date || '', !isPacker && Number(p.postageCost) > 0 ? `پست: ${formatToman(p.postageCost)}` : ''].filter(Boolean).join(' · '),
        parentTitle: `مالک: ${owner}`,
        reason,
        score,
        payload: { orderId: p.orderId || '', barcode: p.barcode || '' },
      });
      added += 1;
    }
  }

  // ۴) تماس‌ها
  if (want('call') && canCrm) {
    let added = 0;
    const calls = Array.isArray(state.calls) ? state.calls : [];
    for (let i = 0; i < calls.length && added < maxPerType; i += 1) {
      const c = calls[i];
      if (!c) continue;
      const nm = normalizePersian(c.customerName || '');
      const phD = digitsOnly(c.phone || '');
      const tp = normalizePersian(c.topic || '');
      const sm = normalizePersian(c.summary || '');
      let reason = '';
      let score = 0;
      if (qDigits && qDigits.length >= 4 && phD.includes(qDigits)) {
        reason = 'شماره';
        score = 86;
      } else if (qNorm && nm.includes(qNorm)) {
        reason = 'نام';
        score = 80;
      } else if (qNorm && tp.includes(qNorm)) {
        reason = 'موضوع تماس';
        score = 70;
      } else if (qNorm && sm.includes(qNorm)) {
        reason = 'خلاصه تماس';
        score = 62;
      }
      if (!reason) continue;
      out.push({
        type: 'call',
        id: `call_${c.id || i}`,
        icon: '📞',
        title: `${c.customerName || c.phone || 'تماس'}`,
        subtitle: [c.topic || '', c.result || '', c.date || ''].filter(Boolean).join(' · '),
        parentTitle: c.operator ? `اپراتور: ${c.operator}` : 'گزارش تماس',
        reason,
        score,
        payload: { phone: canCus ? c.phone : '' },
      });
      added += 1;
    }
  }

  // ۵) یادداشت‌ها (مشتری، تماس و سفارش)
  if (want('note') && (canCus || canCrm) && qNorm.length >= 2) {
    let added = 0;
    if (canCus) {
      for (const c of state.customers || []) {
        if (added >= maxPerType) break;
        const txt = String(c?.note || '').trim();
        if (!txt || !normalizePersian(txt).includes(qNorm)) continue;
        out.push({
          type: 'note',
          id: `ncus_${c.id || c.phone}`,
          icon: '📝',
          title: c.name || 'مشتری',
          subtitle: txt.slice(0, 90),
          parentTitle: 'یادداشت مشتری',
          reason: 'متن یادداشت',
          score: 68,
          payload: { phone: c.phone || '' },
        });
        added += 1;
      }

      const crmData = ctxOrState?.crmData || crmRepo.getData?.();
      const cdMap = crmData && typeof crmData.cd === 'object' && crmData.cd ? crmData.cd : null;
      if (cdMap && added < maxPerType) {
        const seenCanon = new Set();
        const matchNote = (entry) => {
          const notes = Array.isArray(entry?.notes) ? entry.notes : [];
          return notes.find((n) => {
            const text = typeof n === 'string' ? n : String(n?.text || n?.note || '');
            return text && normalizePersian(text).includes(qNorm);
          });
        };
        for (const c of state.customers || []) {
          if (added >= maxPerType) break;
          const canon = toCanonicalPhone(c?.phone || c?.displayPhone || '');
          if (!canon || seenCanon.has(canon)) continue;
          const hit = matchNote(cdMap[canon]);
          if (!hit) continue;
          seenCanon.add(canon);
          const hitTxt = (typeof hit === 'string' ? hit : String(hit?.text || hit?.note || '')).trim();
          out.push({
            type: 'note',
            id: `ncd_${canon}`,
            icon: '📝',
            title: c?.name || c?.displayPhone || c?.phone || 'مشتری',
            subtitle: hitTxt.slice(0, 90),
            parentTitle: 'یادداشت پرونده مشتری',
            reason: 'متن یادداشت',
            score: 69,
            payload: { phone: c?.displayPhone || c?.phone || canon },
          });
          added += 1;
        }
        for (const [rawKey, entry] of Object.entries(cdMap)) {
          if (added >= maxPerType) break;
          const canon = toCanonicalPhone(rawKey) || rawKey;
          if (!canon || seenCanon.has(canon)) continue;
          const hit = matchNote(entry);
          if (!hit) continue;
          seenCanon.add(canon);
          const hitTxt = (typeof hit === 'string' ? hit : String(hit?.text || hit?.note || '')).trim();
          const dispPhone = canon.startsWith('98') ? `0${canon.slice(2)}` : canon;
          out.push({
            type: 'note',
            id: `ncd_${canon}`,
            icon: '📝',
            title: dispPhone,
            subtitle: hitTxt.slice(0, 90),
            parentTitle: 'یادداشت پرونده مشتری',
            reason: 'متن یادداشت',
            score: 67,
            payload: { phone: dispPhone },
          });
          added += 1;
        }
      }
    }
    if (canCrm) {
      for (const c of state.calls || []) {
        if (added >= maxPerType) break;
        const txt = String(c?.note || c?.feedback || '').trim();
        if (!txt || !normalizePersian(txt).includes(qNorm)) continue;
        out.push({
          type: 'note',
          id: `ncall_${c.id}`,
          icon: '📝',
          title: c.customerName || c.phone || 'تماس',
          subtitle: txt.slice(0, 90),
          parentTitle: 'یادداشت تماس',
          reason: 'متن یادداشت',
          score: 64,
          payload: { phone: canCus ? c.phone : '' },
        });
        added += 1;
      }
    }
    if (canOrd && !isPacker) {
      for (const o of state.orders || []) {
        if (added >= maxPerType) break;
        if (!o || o.archived) continue;
        const txt = String(o.note || '').trim();
        if (!txt || !normalizePersian(txt).includes(qNorm)) continue;
        out.push({
          type: 'note',
          id: `nord_${o.id}`,
          icon: '📝',
          title: `سفارش #${formatCodeFa(o.oc || o.code)} · ${o.customerName || 'مشتری'}`,
          subtitle: txt.slice(0, 90),
          parentTitle: 'یادداشت سفارش',
          reason: 'متن یادداشت',
          score: 63,
          payload: { orderId: o.id },
        });
        added += 1;
      }
    }
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

function unifiedRowHtml(res, i) {
  const tm = TYPE_META[res.type] || TYPE_META.section;
  return `<button type="button" class="gs-row" data-gs-type="${esc(res.type)}" data-gs-id="${esc(res.id)}" data-gs-phone="${esc(res.payload?.phone || '')}" data-gs-order="${esc(res.payload?.orderId || '')}" data-gs-i="${i}">
    <span class="gs-row-ic" aria-hidden="true">${esc(res.icon || '•')}</span>
    <span class="gs-row-main">
      <span class="gs-row-top">
        <span class="gs-row-title">${esc(res.title)}</span>
        <span class="pill pill-${esc(tm.tone)} gs-type-badge">${esc(tm.label)}</span>
      </span>
      <span class="gs-meta-line">
        ${res.parentTitle ? `<span class="gs-parent">${esc(res.parentTitle)}</span>` : ''}
        ${res.reason ? `<span class="gs-match-reason">تطبیق: ${esc(res.reason)}</span>` : ''}
      </span>
      ${res.subtitle ? `<span class="gs-sub">${esc(res.subtitle)}</span>` : ''}
    </span>
    <span class="gs-row-go" aria-hidden="true">‹</span>
  </button>`;
}

export function renderUnifiedSearchResultsHtml(results) {
  if (!Array.isArray(results) || !results.length) {
    return '<div class="gs-empty"><div class="gs-empty-ic">🔎</div><div class="gs-empty-title">چیزی پیدا نشد</div></div>';
  }
  return `<div class="gs-sec-head">${faNumber(results.length)} نتیجه</div><div class="gs-list">${results.map(unifiedRowHtml).join('')}</div>`;
}

function sectionItemToUnified(it) {
  return {
    type: 'section',
    id: it.id,
    icon: it.icon || '•',
    title: it.title,
    subtitle: it.subtitle || '',
    parentTitle: it.parentTitle || '',
    reason: '',
    payload: { sectionId: it.id },
  };
}

function highlightTarget(selector) {
  if (!selector) return;
  let tries = 0;
  const t = setInterval(() => {
    tries += 1;
    const el = document.querySelector(selector);
    if (el) {
      clearInterval(t);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('gs-target-highlight');
      setTimeout(() => el.classList.remove('gs-target-highlight'), 2600);
    } else if (tries > 12) {
      clearInterval(t);
    }
  }, 150);
}

export async function openUnifiedSearchResult(ctx, btn) {
  const type = btn.getAttribute('data-gs-type') || 'section';
  if (type === 'customer' || type === 'call' || type === 'note') {
    const phone = btn.getAttribute('data-gs-phone') || '';
    const orderId = btn.getAttribute('data-gs-order') || '';
    if (phone && ctx.actions?.openCustomerProfile) {
      ctx.actions.openCustomerProfile(phone);
      return;
    }
    if (orderId && ctx.actions?.openOrderDetail) {
      ctx.actions.openOrderDetail(orderId);
      return;
    }
    ctx.navigate('crm');
    return;
  }
  if (type === 'order') {
    const orderId = btn.getAttribute('data-gs-order') || '';
    if (orderId && ctx.actions?.openOrderDetail) ctx.actions.openOrderDetail(orderId);
    else ctx.navigate('orders');
    return;
  }
  if (type === 'parcel') {
    const orderId = btn.getAttribute('data-gs-order') || '';
    if (orderId && ctx.actions?.openOrderDetail) ctx.actions.openOrderDetail(orderId);
    else ctx.navigate('parcels');
    return;
  }
  const id = btn.getAttribute('data-gs-id') || '';
  const item = getSearchItemById(id);
  const role = ctx.store.getRoleState?.();
  if (!item || !isSearchItemAllowed(item, role)) return;
  pushRecent(item.id);
  await go(ctx, item);
}

async function go(ctx, item) {
  const a = item.action || {};
  const act = ctx.actions || {};
  const lazy = async (path) => import(path);
  try {
    switch (a.type) {
      case 'route':
        ctx.navigate(a.route);
        break;
      case 'fn':
        if (typeof act[a.name] === 'function') await act[a.name]();
        else showToast('این بخش هنوز در این نسخه نیست.', 'warn');
        break;
      case 'crmTab': {
        const m = await lazy('../modules/crm.js');
        m.setCrmInitialState(a.tab, 'all');
        ctx.navigate('crm');
        break;
      }
      case 'cusTab': {
        const m = await lazy('../modules/customers.js');
        m.setCustomersSubTab(a.tab);
        ctx.navigate('customers');
        break;
      }
      case 'accTab': {
        const m = await lazy('../modules/accounting.js');
        m.setAccountingSubTab(a.tab);
        ctx.navigate('accounting');
        break;
      }
      case 'dataCard':
      case 'archiveSmart':
        await act.openDataBackupSection?.(a.card || 'archive');
        break;
      case 'toolsCard':
        await act.openToolsSection?.(a.card);
        break;
      default:
        showToast('مقصد پیدا نشد.', 'warn');
    }
  } catch (err) {
    showToast(`باز نشد: ${err?.message || 'خطا'}`, 'error');
    return;
  }
  highlightTarget(item.highlight);
}

export function openGlobalSearchSheet(ctx, { initialQuery = '', initialFilter = 'all' } = {}) {
  const role = ctx.store.getRoleState();
  let curFilter = initialFilter || 'all';
  let loadedSuppliers = [];

  openDialog({
    title: '🔍 جستجوی مادر (کل برنامه)',
    bottomSheet: true,
    html: `<div class="gs-sheet">
      <div class="gs-search-wrap">
        <span class="gs-search-ic" aria-hidden="true">🔍</span>
        <input class="gs-input" id="gs-q" type="search" autocomplete="off" value="${esc(initialQuery)}" placeholder="نام، شماره، کد سفارش، بارکد، یادداشت یا بخش…" />
        <button type="button" class="gs-clear-btn" id="gs-clear" ${initialQuery ? '' : 'hidden'} aria-label="پاک کردن">✕</button>
      </div>
      <div class="chip-bar gs-filter-chips" role="group" aria-label="فیلتر موضوع جستجو">
        ${UNIFIED_SEARCH_FILTERS.map(
          (f) => `<button type="button" class="chip ${curFilter === f.key ? 'active' : ''}" data-gs-flt="${esc(f.key)}">${esc(f.label)}</button>`
        ).join('')}
      </div>
      <div class="gs-results-area" id="gs-out"></div>
    </div>`,
    onMount: (body) => {
      const input = body.querySelector('#gs-q');
      const out = body.querySelector('#gs-out');
      const clear = body.querySelector('#gs-clear');
      let active = -1;

      const bind = () => {
        out.querySelectorAll('[data-gs-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            closeDialog();
            setTimeout(() => openUnifiedSearchResult(ctx, btn), 60);
          });
        });
        out.querySelectorAll('[data-gs-q]').forEach((b) => {
          b.addEventListener('click', () => {
            input.value = b.dataset.gsQ;
            render();
            input.focus();
          });
        });
      };

      const render = () => {
        const q = input.value.trim();
        clear.hidden = !q;
        active = -1;
        if (!q) {
          const recent = readRecent()
            .map((id) => getSearchItemById(id))
            .filter((it) => it && isSearchItemAllowed(it, role))
            .map(sectionItemToUnified);
          const popular = getPopularSearchItems(role).map(sectionItemToUnified);
          const sec = (title, items) =>
            items.length
              ? `<div class="gs-sec-head">${esc(title)}</div><div class="gs-list">${items.map(unifiedRowHtml).join('')}</div>`
              : '';
          out.innerHTML = sec('آخرین جستجوها', recent) + sec('پرکاربردها', popular);
        } else {
          const searchInput = loadedSuppliers.length
            ? { state: ctx.store.getState(), role, suppliers: loadedSuppliers }
            : ctx;
          const res = runUnifiedSearch(q, searchInput, { filter: curFilter, limit: 35 });
          if (res.length) {
            out.innerHTML = renderUnifiedSearchResultsHtml(res);
          } else {
            const sugs = getFallbackSuggestions(role);
            out.innerHTML = `<div class="gs-empty"><div class="gs-empty-ic">🔎</div>
              <div class="gs-empty-title">چیزی پیدا نشد</div>
              ${sugs.length ? `<div class="gs-sug-wrap"><div class="gs-sug-chips">${sugs
                .map((s) => `<button type="button" class="gs-sug-chip" data-gs-q="${esc(s.query)}">${esc(s.label)}</button>`)
                .join('')}</div></div>` : ''}</div>`;
          }
        }
        bind();
      };

      body.querySelectorAll('[data-gs-flt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          curFilter = btn.dataset.gsFlt || 'all';
          body.querySelectorAll('[data-gs-flt]').forEach((b) => b.classList.toggle('active', b === btn));
          render();
        });
      });

      input.addEventListener('input', render);
      clear.addEventListener('click', () => {
        input.value = '';
        render();
        input.focus();
      });
      input.addEventListener('keydown', (e) => {
        const rows = [...out.querySelectorAll('.gs-row')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!rows.length) return;
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
          rows.forEach((r, i) => r.classList.toggle('is-kbd-active', i === active));
          rows[active].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          (rows[active] || rows[0])?.click();
        }
      });
      if (Boolean(role?.isAdmin) || can(role, 'parcels.view')) {
        import('../core/accountingEngine.js')
          .then((m) => {
            const list = m.accRepo?.getData?.()?.suppliers;
            if (Array.isArray(list) && list.length) {
              loadedSuppliers = list;
              if (input.isConnected && input.value.trim()) render();
            }
          })
          .catch(() => {});
      }
      ctx.store.ensureSectionsLoaded?.(['orders', 'customers', 'calls', 'parcels']).then(() => {
        if (input.isConnected && input.value.trim()) render();
      }).catch(() => {});
      render();
      setTimeout(() => input.focus(), 80);
    },
  });
}
