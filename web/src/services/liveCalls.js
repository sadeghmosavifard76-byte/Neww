/**
 * تماس زنده: نمایش لحظه‌ای تماس ورودی تلفنچی/PortSIP در برنامه
 *
 * - سرور رویداد «ringing/answered/ended/missed» را از وبهوک تلفنچی می‌گیرد؛ این ماژول با Long-Poll آن را می‌خواند.
 * - بنر بالای صفحه نام، سطح، تعداد و مبلغ خرید، آخرین سفارش و آخرین یادداشت مشتری را فوراً نشان می‌دهد.
 * - «ثبت گزارش» همان فرم استاندارد ثبت تماس را با شماره‌ی پر شده باز می‌کند.
 * - گزارش‌هایی که اپراتور از پنجره‌ی شناور اندروید (بدون ورود به برنامه) ثبت کرده، اینجا به داده‌ی CRM اضافه می‌شود.
 */
import { store } from '../core/store.js';
import { sessionStore, esc, uid, hasPermission } from '../core/security.js';
import { faNumber, formatToman, toJalaliISO } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { resolveCallTargetInfo } from '../core/callTarget.js';

const TIER_LABEL = { vip: '👑 ویژه', repeat: '🔁 مشتری تکراری', buyer: '🛍️ خریدار', lead: '🎯 سرنخ', new: '🆕 جدید' };
const STATE_LABEL = { ringing: '📞 در حال زنگ خوردن', answered: '🟢 در حال مکالمه', ended: '✅ تماس تمام شد', missed: '📵 از دست رفته' };

let running = false;
let seq = 0;
let ctxRef = null;
let bannerEl = null;
let current = null; // { call, info }
let hideTimer = 0;

function canUse() {
  if (!sessionStore.isAuthenticated()) return false;
  const role = store.getRoleState();
  return Boolean(role?.isAdmin || hasPermission(role, 'crm.view'));
}

async function api(path, options = {}) {
  const token = sessionStore.getToken();
  const res = await fetch(`${resolveServerApiBase(store)}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (res.status === 401) {
    sessionStore.clear('unauthorized');
    throw Object.assign(new Error('unauthorized'), { status: 401 });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function ensureBanner() {
  if (bannerEl && bannerEl.isConnected) return bannerEl;
  bannerEl = document.createElement('section');
  bannerEl.id = 'live-call-banner';
  bannerEl.className = 'live-call-banner';
  bannerEl.setAttribute('role', 'status');
  bannerEl.setAttribute('aria-live', 'polite');
  bannerEl.hidden = true;
  document.body.appendChild(bannerEl);
  bannerEl.addEventListener('click', onBannerClick);
  return bannerEl;
}

function hideBanner() {
  if (bannerEl) bannerEl.hidden = true;
  current = null;
  clearTimeout(hideTimer);
}

function renderBanner() {
  const el = ensureBanner();
  if (!current) {
    el.hidden = true;
    return;
  }
  const { call, info } = current;
  const tier = TIER_LABEL[info?.tier] || '';
  const lo = info?.lastOrder;
  const rows = [];
  if (info?.found) {
    rows.push(`<span>🛍️ ${faNumber(info.orderCount || 0)} خرید · ${esc(formatToman(info.totalSpent || 0))}</span>`);
    if (info.openOrders) rows.push(`<span class="lcb-warn">📦 ${faNumber(info.openOrders)} سفارش در جریان</span>`);
    if (lo) rows.push(`<span>آخرین: ${esc(lo.product || 'سفارش')} · ${esc(lo.date || '')}</span>`);
    if (info.lastNote) rows.push(`<span class="muted">📝 ${esc(info.lastNote)}</span>`);
  } else {
    rows.push('<span class="muted">این شماره هنوز در سامانه ثبت نشده است.</span>');
  }
  const rawPhone = String(call.localPhone || call.phone || '').trim();
  const isMasked = /[*•]/.test(rawPhone);
  const phoneLabel = rawPhone || 'شماره دریافت نشد';
  const target = resolveCallTargetInfo(call);
  const isUnknown = !info?.name;
  const whoHtml = isUnknown
    ? `<strong>ناشناس · <bdi dir="ltr" class="bidi-phone">${esc(phoneLabel)}</bdi></strong>`
    : `<strong>${esc(info.name)}</strong> <bdi dir="ltr" class="bidi-phone">${esc(phoneLabel)}</bdi>`;
  el.innerHTML = `
    <div class="lcb-head">
      <span class="lcb-state lcb-${esc(call.state)}">${esc(STATE_LABEL[call.state] || '')}</span>
      <button type="button" class="lcb-x" data-lcb="close" aria-label="بستن">✕</button>
    </div>
    <div class="lcb-who">
      ${whoHtml}
      ${tier ? `<span class="lcb-tier">${esc(tier)}</span>` : ''}
    </div>
    <div class="lcb-target small muted">📞 ${esc(target.label)}</div>
    <div class="lcb-rows">${rows.join('')}</div>
    <div class="lcb-actions">
      <button type="button" class="btn btn-primary btn-sm" data-lcb="report">📝 ثبت گزارش</button>
      <button type="button" class="btn btn-sm" data-lcb="profile">👤 پروفایل</button>
      ${isUnknown && !isMasked && rawPhone ? '<button type="button" class="btn btn-sm" data-lcb="add-cus">👤 ثبت مشتری</button>' : ''}
    </div>`;
  el.hidden = false;
}

async function onBannerClick(e) {
  const btn = e.target.closest('[data-lcb]');
  if (!btn || !current || !ctxRef) return;
  const act = btn.dataset.lcb;
  if (act === 'close') return hideBanner();
  const phone = current.call.localPhone || current.call.phone;
  if (act === 'report') {
    const mod = await import('../modules/crm.js');
    mod.openCallFormModal(ctxRef, { phone, name: current.info?.name || '', direction: current.call.direction });
  } else if (act === 'profile') {
    const mod = await import('../modules/customerProfileModal.js');
    mod.openCustomerProfileModal(ctxRef, phone);
  } else if (act === 'add-cus') {
    const mod = await import('../modules/crm.js');
    mod.openQuickCustomerFromTelefonchy(document.body, ctxRef, phone, () => {});
  }
}

async function showCall(call) {
  current = { call, info: null };
  renderBanner();
  try {
    const info = await api(`/live/lookup?phone=${encodeURIComponent(call.phone)}`);
    if (current && current.call.id === call.id) {
      current.info = info;
      renderBanner();
    }
  } catch {
    /* بنر بدون اطلاعات مشتری هم نمایش داده می‌شود */
  }
}

function onEvents(data) {
  for (const ev of data.items || []) {
    seq = Math.max(seq, ev.seq);
    const c = ev.call;
    if (c.direction !== 'inbound') continue;
    if (ev.type === 'ringing') {
      clearTimeout(hideTimer);
      showCall(c);
    } else if (current && current.call.id === c.id) {
      current.call = c;
      renderBanner();
      if (ev.type === 'ended' || ev.type === 'missed') {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hideBanner, 90_000); // فرصت ثبت گزارش بعد از قطع تماس
      }
    } else if (ev.type === 'answered') {
      showCall(c);
    }
  }
  seq = Math.max(seq, data.seq || 0);
}

/** گزارش‌های ثبت‌شده از پنجره‌ی شناور اندروید را به داده‌ی CRM همین دستگاه اضافه می‌کند */
export async function ingestPendingLiveReports() {
  if (!canUse()) return 0;
  const { items = [] } = await api('/live/reports');
  if (!items.length) return 0;
  const [{ crmRepo, toCanonicalPhone, formatDisplayPhone, addDaysToJalali }] = await Promise.all([import('../core/crmEngine.js')]);
  const today = toJalaliISO(new Date());
  const done = [];
  for (const r of items) {
    const canon = toCanonicalPhone(r.phone);
    if (!canon) { done.push(r.id); continue; }
    const when = new Date(r.at || Date.now());
    const timeStr = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    const dateStr = toJalaliISO(when);
    const result = r.result || 'پاسخ داد';
    store.update((s) => {
      if (!Array.isArray(s.calls)) s.calls = [];
      if (s.calls.some((c) => c && c.liveReportId === r.id)) return;
      s.calls.unshift({
        id: uid('call'), liveReportId: r.id, date: dateStr, time: timeStr, ts: r.at || Date.now(),
        direction: r.direction || 'inbound', operator: r.operator || r.by || '',
        customerName: r.name || 'مخاطب جدید', phone: formatDisplayPhone(canon), topic: r.topic || 'پیگیری',
        productAsked: '', orderId: '', result, durationSec: r.durationSec || 0,
        followUpDate: r.followUpDays > 0 ? addDaysToJalali(today, r.followUpDays) : '',
        followUpDone: result === 'منجر به خرید شد' || result === 'پاسخ داد',
        missed: result === 'عدم پاسخ', summary: r.summary || '',
      });
    }, `گزارش تماس زنده (${r.topic || 'پیگیری'})`);
    crmRepo.mutate((d) => {
      crmRepo.ensureCustomerCode(canon);
      const cx = d.cx[canon] || { name: '', city: '', instagram: '', note: '', expenses: [], del: false };
      if (!cx.name && r.name) cx.name = r.name;
      cx.del = false;
      d.cx[canon] = cx;
      const cd = d.cd[canon] || { sourceMask: 8, taste: {}, notes: [] };
      cd.sourceMask = (cd.sourceMask || 0) | 8;
      if (r.summary) {
        cd.notes = Array.isArray(cd.notes) ? cd.notes : [];
        cd.notes.unshift({ date: dateStr, text: `${r.topic || 'تماس'}: ${r.summary}` });
      }
      d.cd[canon] = cd;
      if (r.followUpDays > 0) {
        d.rem.unshift({ id: uid('rem'), phone: canon, date: addDaysToJalali(today, r.followUpDays), text: `${r.topic || 'پیگیری'}${r.summary ? ` — ${r.summary.slice(0, 80)}` : ''}`, done: false });
      }
    });
    done.push(r.id);
  }
  if (done.length) await api('/live/reports/ack', { method: 'POST', body: JSON.stringify({ ids: done }) });
  return done.length;
}

async function loop() {
  let fails = 0;
  while (running) {
    try {
      if (!canUse() || document.visibilityState === 'hidden') {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      const data = await api(`/live/events?after=${seq}&wait=20`);
      if (data.seq < seq) seq = 0; // سرور ری‌استارت شده
      fails = 0;
      onEvents(data);
      if ((data.items || []).some((e) => e.type === 'ended' || e.type === 'missed')) {
        ingestPendingLiveReports().catch(() => {});
      }
    } catch (err) {
      fails += 1;
      if (err?.status === 401) {
        running = false;
        hideBanner();
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(30000, 2000 * fails)));
    }
  }
}

export function startLiveCalls(ctx) {
  ctxRef = ctx;
  if (running) return;
  running = true;
  loop();
  setTimeout(() => ingestPendingLiveReports().catch(() => {}), 4000);
  window.addEventListener('emperor:synced', () => ingestPendingLiveReports().catch(() => {}));
}

export function stopLiveCalls() {
  running = false;
  hideBanner();
}
