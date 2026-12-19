/**
 * ماژول «کد رهگیری و رسیدهای پستی» (مرحله ۵)
 *
 * شامل:
 * - جستجوی هوشمند فارسی در مرسوله‌ها + چاپ برچسب پستی فارسی
 * - خواندن PDF رسید انبوه اداره پست (داخلی بدون اینترنت)، CSV یا متن خام
 * - تطبیق دقیق با موتور scoreOne / matchAll / applyMatch (امتیازهای ۱۰۰/۹۰/۸۰/۷۰/۶۰/۵۰/۴۰، هر بارکد یک سفارش، بررسی مجدد ارسال‌نشده‌های قدیمی)
 * - دو حالت بررسی: «همه کنار هم» و «یکی‌یکی»
 */

import { esc, safeUrl, uid, can } from '../core/security.js';
import { faNumber, formatCodeFa, normalizePersian, displayJalali, toJalaliISO } from '../core/jalali.js';
import { ordersMetaRepo, matchAll, applyMatch } from '../core/ordersEngine.js';
import { parsePostalReceiptText } from '../services/importExport.js';
import { extractReceiptFromFile, openPostalPrintModal } from '../services/pdfReceiptService.js';
import { openDialog, showToast, renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import { syncLinkOrderBack } from './ordersLinkModal.js';
import { getCarrierById } from '../core/carriers.js';
import { buildCarrierOptionsHtml, renderCarrierBadgeHtml, renderTrackingButtonHtml } from '../ui/carrierUi.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';

const PARCELS_PAGE_SIZE = 50;
let searchQuery = '';
let matchFilter = 'all'; // 'all' | 'linked' | 'unlinked'
let parcelsLimit = PARCELS_PAGE_SIZE;
let parcelsSearchTimer = null;

let PARCELS_INDEX_CACHE = { ref: null, len: -1, rev: null, hays: null, linkedCount: 0, cityBars: [] };

export function getParcelsSearchData(parcels, rev = null) {
  const list = Array.isArray(parcels) ? parcels : [];
  if (
    PARCELS_INDEX_CACHE.ref === list &&
    PARCELS_INDEX_CACHE.len === list.length &&
    PARCELS_INDEX_CACHE.rev === rev &&
    PARCELS_INDEX_CACHE.hays
  ) {
    return PARCELS_INDEX_CACHE;
  }
  const hays = new Array(list.length);
  let linkedCount = 0;
  const cityCounts = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    hays[i] = normalizePersian(`${p.name || ''} ${p.city || ''} ${p.barcode || ''}`);
    if (p.orderId) linkedCount += 1;
    const city = p.city || 'نامشخص';
    cityCounts.set(city, (cityCounts.get(city) || 0) + 1);
  }
  const cityBars = Array.from(cityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} مرسوله` }));

  PARCELS_INDEX_CACHE = { ref: list, len: list.length, rev, hays, linkedCount, cityBars };
  return PARCELS_INDEX_CACHE;
}

export function renderParcelsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canSmart = can(role, 'p.smart') || can(role, 'parcels.import');
  const canImport = can(role, 'p.pickpdf') || can(role, 'p.paste') || can(role, 'parcels.import');
  const canBarcodeQueue = can(role, 'orders.message') || can(role, 'o.sms');
  const canPrint = can(role, 'o.print') || can(role, 'p.confirm');
  const canPacking = can(role, 'packing.view');

  const { hays, linkedCount, cityBars } = getParcelsSearchData(state.parcels, state.rev);
  const q = normalizePersian(searchQuery);
  const parcels = [];
  for (let i = 0; i < state.parcels.length; i += 1) {
    const p = state.parcels[i];
    if (matchFilter === 'linked' && !p.orderId) continue;
    if (matchFilter === 'unlinked' && p.orderId) continue;
    if (q && !hays[i].includes(q)) continue;
    parcels.push(p);
  }
  const visibleParcels = parcels.slice(0, parcelsLimit);

  const viewMode = getSavedViewMode('parcels', 'c');

  const unlinkedCount = state.parcels.length - linkedCount;
  const suspiciousParcelsCnt = state.parcels.filter((p) => p?.readStatus === 'مشکوک' && !p.orderId).length;
  const activeUnshippedOrdersCnt = state.orders.filter(
    (o) => !o.archived && o.status !== 'cancelled' && o.shipStatus !== 'shipped' && !o.parcel?.barcode && !o.barcode
  ).length;
  const parcelAlerts = [];
  if (suspiciousParcelsCnt > 0) {
    parcelAlerts.push({ level: 'bad', text: `${faNumber(suspiciousParcelsCnt)} مرسوله مشکوک نیازمند بررسی و اتصال`, attrs: 'data-prc-alert="unlinked"' });
  }
  if (unlinkedCount > 0) {
    parcelAlerts.push({ level: 'warn', text: `${faNumber(unlinkedCount)} مرسوله آزاد (متصل‌نشده به سفارش)`, attrs: 'data-prc-alert="unlinked"' });
  }
  if (activeUnshippedOrdersCnt > 0) {
    parcelAlerts.push({ level: 'info', text: `${faNumber(activeUnshippedOrdersCnt)} سفارش ارسال‌نشده در انتظار ثبت بارکد`, attrs: 'data-prc-alert="packing"' });
  }

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط با سفارش و ارسال">
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
      ${canPacking ? '<button type="button" class="ws-link-pill" data-ws-nav="packing">📦 صف ارسال</button>' : ''}
      <button type="button" class="ws-link-pill active" data-ws-nav="parcels">📮 ارسال و پست</button>
    </div>

    <section class="kpi-grid mob-kpi-3">
      <div class="kpi-card info">
        <span class="kpi-label">کل مرسوله‌های ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(state.parcels.length)}</strong>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">متصل به سفارش</span>
        <strong class="kpi-value">${faNumber(linkedCount)}</strong>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">بدون سفارش در اپ</span>
        <strong class="kpi-value">${faNumber(unlinkedCount)}</strong>
      </div>
    </section>

    ${renderSectionAlertsHtml(parcelAlerts, 'هشدار ارسال و پست')}

    <section class="panel">
      <div class="panel-header">
        <h3>📮 ارسال و پست</h3>
        <div class="toolbar">
          ${canImport ? '<button type="button" class="btn btn-primary btn-sm" id="prc-import-btn">📄 ورود رسید پست</button>' : ''}
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="prc-kebab-btn" aria-label="امکانات بیشتر ارسال و پست" aria-expanded="false">⋮</button>
            <div class="mob-kebab-menu" id="prc-kebab-menu">
              ${renderViewToggleHtml('parcels', viewMode)}
              ${canBarcodeQueue ? '<button type="button" class="btn btn-sm" id="prc-barcode-queue-btn">📣 اطلاع‌رسانی بارکدها</button>' : ''}
              ${canSmart ? '<button type="button" class="btn btn-sm btn-gold" id="prc-rematch-btn">🧠 تطبیق مجدد ارسال‌نشده‌ها</button>' : ''}
              ${canPrint ? '<button type="button" class="btn btn-sm" id="prc-print-btn">🖨️ چاپ برچسب پستی</button>' : ''}
            </div>
          </div>
        </div>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="prc-search"
          placeholder="جستجوی هوشمند نام، فامیلی، شهر یا بخشی از کد رهگیری..."
          value="${esc(searchQuery)}"
        />
        <div class="chip-bar mob-subtabs-3" role="tablist">
          <button type="button" class="chip ${matchFilter === 'all' ? 'active' : ''}" data-pm="all">همه</button>
          <button type="button" class="chip ${matchFilter === 'linked' ? 'active' : ''}" data-pm="linked">متصل</button>
          <button type="button" class="chip ${matchFilter === 'unlinked' ? 'active' : ''}" data-pm="unlinked">آزاد</button>
        </div>
      </div>

      ${
        parcels.length
          ? `${
              viewMode === 'c'
                ? `<div class="u-card-grid">
                    ${visibleParcels
                      .map((p) => {
                        const cId = p.carrierId || 'post';
                        return renderEntityCard({
                          tone: p.orderId ? 'ok' : 'warn',
                          titleHtml: esc(p.name),
                          statusHtml: `<div class="toolbar gap-xs">${renderCarrierBadgeHtml(cId, state.settings?.carriers)}<span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل به سفارش' : 'آزاد'}</span></div>`,
                          metaItems: [
                            `<span>📍 ${esc(p.city || 'نامشخص')}</span>`,
                            `<span>📅 ${displayJalali(p.date)}</span>`,
                          ],
                          highlightHtml: `<span class="mono ltr fw-bold">📦 ${esc(p.barcode)}</span>`,
                          actionsHtml: `
                            <div class="toolbar gap-xs">
                              ${renderTrackingButtonHtml(cId, p.barcode, state.settings?.carriers, { cls: 'btn btn-sm btn-primary' })}
                              ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">مشاهده سفارش</button>` : ''}
                            </div>
                          `,
                        });
                      })
                      .join('')}
                  </div>`
                : `<div class="table-wrap">
                    <table class="data-table u-list-table">
                      <thead>
                        <tr>
                          <th>گیرنده</th>
                          <th class="col-hide-sm">شهر و تاریخ</th>
                          <th>کد رهگیری</th>
                          <th>وضعیت</th>
                          <th>عملیات</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${visibleParcels
                          .map((p) => {
                            const cId = p.carrierId || 'post';
                            return `<tr>
                              <td>
                                <strong>${esc(p.name)}</strong>
                                <div class="small muted show-sm-only">${esc(p.city || '—')} · ${displayJalali(p.date)}</div>
                              </td>
                              <td class="col-hide-sm small muted">${esc(p.city || '—')} · ${displayJalali(p.date)}</td>
                              <td class="mono ltr small">${esc(p.barcode)} <span class="small muted">(${esc(getCarrierById(cId, state.settings?.carriers).shortLabel)})</span></td>
                              <td><span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل' : 'آزاد'}</span></td>
                              <td>
                                <div class="toolbar gap-xs">
                                  ${renderTrackingButtonHtml(cId, p.barcode, state.settings?.carriers, { cls: 'btn btn-sm btn-primary', compact: true })}
                                  ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">سفارش</button>` : ''}
                                </div>
                              </td>
                            </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
            }
            ${
              parcels.length > visibleParcels.length
                ? `<div class="center-row mt-2">
                    <button type="button" class="btn btn-soft" id="prc-load-more">
                      نمایش بیشتر (${faNumber(parcels.length - visibleParcels.length)} مرسوله باقی‌مانده · نمایش ${faNumber(visibleParcels.length)} از ${faNumber(parcels.length)})
                    </button>
                  </div>`
                : ''
            }`
          : '<div class="empty-state"><strong>مرسوله‌ای پیدا نشد.</strong></div>'
      }
    </section>

    <section class="panel">
      <h3>شهرهای مقصد پرتکرار</h3>
      ${renderBarList(cityBars)}
    </section>
  `;

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'parcels') ctx.navigate(target);
    });
  });

  root.querySelectorAll('[data-prc-alert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.prcAlert;
      if (kind === 'packing' && canPacking) {
        ctx.navigate('packing');
        return;
      }
      matchFilter = 'unlinked';
      parcelsLimit = PARCELS_PAGE_SIZE;
      renderParcelsView(root, ctx);
    });
  });

  // تطبیق مجدد سفارش‌های ارسال‌نشده قدیمی با کل مرسوله‌های ثبت‌شده
  root.querySelector('#prc-rematch-btn')?.addEventListener('click', () => {
    const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
    let applied = 0;
    ctx.store.update((s) => {
      const matches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
      applied = applyMatch(s.orders, matches);
      for (const m of matches) {
        const prc = s.parcels.find((p) => p.barcode === m.barcode);
        if (prc) prc.orderId = m.orderId;
        const ord = s.orders.find((o) => o.id === m.orderId);
        if (ord) syncLinkOrderBack(s, ord);
      }
    }, 'اجرای تطبیق هوشمند مجدد مرسولات با سفارش‌های ارسال‌نشده');
    showToast(
      applied > 0
        ? `${faNumber(applied)} سفارش با الگوریتم هوشمند تطبیق یافت.`
        : 'تطبیق جدیدی برای تأمین‌کننده‌های مشمول یافت نشد.',
      applied > 0 ? 'ok' : 'warn'
    );
  });

  const prcKebabBtn = root.querySelector('#prc-kebab-btn');
  const prcKebabMenu = root.querySelector('#prc-kebab-menu');
  prcKebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = prcKebabMenu?.classList.toggle('is-open');
    prcKebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('prc-kebab');
  });

  root.querySelector('#prc-barcode-queue-btn')?.addEventListener('click', () => {
    prcKebabMenu?.classList.remove('is-open');
    ctx.actions.openBarcodeQueue?.();
  });
  root.querySelector('#prc-import-btn')?.addEventListener('click', () => openReceiptImportModal(ctx));
  root.querySelector('#prc-print-btn')?.addEventListener('click', () => {
    prcKebabMenu?.classList.remove('is-open');
    const printable = state.orders.filter((o) => !o.archived && o.status !== 'cancelled');
    openPostalPrintModal(printable);
  });
  root.querySelector('#prc-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(parcelsSearchTimer);
    parcelsSearchTimer = setTimeout(() => {
      searchQuery = val;
      parcelsLimit = PARCELS_PAGE_SIZE;
      renderParcelsView(root, ctx);
      const next = root.querySelector('#prc-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, 250);
  });
  root.querySelector('#prc-load-more')?.addEventListener('click', () => {
    parcelsLimit += PARCELS_PAGE_SIZE;
    renderParcelsView(root, ctx);
  });
  root.querySelectorAll('[data-pm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matchFilter = btn.dataset.pm;
      parcelsLimit = PARCELS_PAGE_SIZE;
      renderParcelsView(root, ctx);
    });
  });
  bindViewToggleEvents(root, 'parcels', () => renderParcelsView(root, ctx));
  root.querySelectorAll('[data-prc-ord]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.prcOrd));
  });
}

export function openReceiptImportModal(ctx) {
  const orders = ctx.store.getState().orders.filter((o) => !o.archived);
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  let stagedRows = [];
  let reviewMode = 'all'; // 'all' | 'one' | 'sus'
  let oneIdx = 0;
  let snapFn = null;
  let susList = [];
  const viewIdxs = () => (reviewMode === 'sus' ? susList : stagedRows.map((_, i) => i));
  const curRi = () => viewIdxs()[oneIdx] ?? 0;

  const enrichStagedWithSmartMatch = (rows) => {
    const asParcels = rows.map((r) => ({
      id: r.id,
      receiver: r.cleanName || r.name,
      name: r.cleanName || r.name,
      city: r.city,
      date: r.date || toJalaliISO(),
      barcode: r.barcode,
    }));
    const smartMatches = matchAll(orders, asParcels, { eligibleSuppliers });
    const byBarcode = new Map(smartMatches.map((m) => [m.barcode, m]));
    return rows.map((r) => {
      const isSuspiciousRead = r.readStatus === 'مشکوک';
      const m = byBarcode.get(r.barcode);
      if (m) {
        return {
          ...r,
          matchedOrderId: m.orderId,
          confidence: m.score,
          matchStatus: m.status,
          matchReason: m.reason,
          delay: m.delay,
          approved: !isSuspiciousRead && m.status === 'shipped',
        };
      }
      return {
        ...r,
        matchStatus: r.matchedOrderId ? 'suspicious' : '',
        matchReason: r.matchedOrderId ? 'تطبیق عمومی نام' : '',
        approved: isSuspiciousRead ? false : r.approved,
      };
    });
  };

  openDialog({
    title: '📄 ورود و تطبیق هوشمند رسید پستی (PDF / CSV / متن)',
    html: `
      <div class="stack">
        <div class="rcp-hero" id="rcp-hero">
          <label class="rcp-drop" id="rcp-drop">
            <span class="rcp-drop-ic">📄</span>
            <strong>PDF رسید پستی را اینجا بگذار یا انتخاب کن</strong>
            <span class="small muted">چند فایل را می‌شود یک‌جا انتخاب کرد · بدون اینترنت خوانده می‌شود</span>
            <input type="file" id="rcp-file" accept=".pdf,.csv,.txt" multiple hidden />
            <span class="btn btn-gold btn-sm">📂 انتخاب فایل</span>
          </label>
          <div class="rcp-steps small muted">فایل را بده ← ردیف‌ها را با عکس ببین ← تأیید و ثبت</div>
          <div id="rcp-summary" class="rcp-summary"></div>
        </div>
        <details class="rcp-text-opt">
          <summary class="small">یا متن رسید را بچسبان (اختیاری)</summary>
          <div class="field">
            <textarea class="textarea" id="rcp-input" rows="4" placeholder="987654321098765432101111 مریم کاظمی اصفهان"></textarea>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="rcp-parse-btn">🔍 تحلیل و تطبیق متن</button>
        </details>
        <div class="field">
          <label for="rcp-carrier">شرکت ارسال این رسید</label>
          <select class="select" id="rcp-carrier">
            ${buildCarrierOptionsHtml('post', ctx.store.getState()?.settings?.carriers)}
          </select>
        </div>
        <p class="small muted">تطبیق دقیق روی تأمین‌کننده‌های مشمول (${esc(eligibleSuppliers.join('، '))}) انجام می‌شود.</p>
        <div id="rcp-preview"></div>
      </div>
    `,
    onMount(body, close) {
      const previewEl = body.querySelector('#rcp-preview');
      const rcpCarrierEl = body.querySelector('#rcp-carrier');

      const commitApproved = () => {
        const chosenCarrierId = rcpCarrierEl?.value || 'post';
        const approved = stagedRows.filter((r) => r.approved);
        const rest = stagedRows.filter((r) => !r.approved);
        if (!stagedRows.length) {
          showToast('ردیفی برای ثبت نیست.', 'warn');
          return;
        }
        ctx.store.update((s) => {
          const usedBarcodes = new Set(s.orders.map((o) => o.parcel?.barcode || o.barcode).filter(Boolean));
          for (const row of approved) {
            if (!s.parcels.some((p) => p.barcode === row.barcode)) {
              s.parcels.unshift({
                id: uid('prc'),
                date: row.date || toJalaliISO(),
                name: row.cleanName || row.name,
                originalName: row.originalName || row.name,
                cleanName: row.cleanName || row.name,
                readStatus: row.readStatus || 'مطمئن',
                city: row.city,
                barcode: row.barcode,
                carrierId: chosenCarrierId,
                orderId: row.matchedOrderId || '',
                source: 'receipt-import',
                ...(row.snapUrl ? { snap: row.snapUrl } : {}),
                ...(row.phone ? { phone: row.phone } : {}),
                ...(row.cust ? { cust: row.cust } : {}),
              });
            }
            if (row.matchedOrderId && !usedBarcodes.has(row.barcode)) {
              const ord = s.orders.find((o) => o.id === row.matchedOrderId);
              if (ord) {
                usedBarcodes.add(row.barcode);
                const nextShip = row.matchStatus === 'suspicious' ? 'suspicious' : 'shipped';
                ord.barcode = row.barcode;
                ord.carrierId = chosenCarrierId;
                ord.shipStatus = nextShip;
                ord.status = nextShip === 'shipped' ? 'shipped' : ord.status;
                ord.match_reason = row.matchReason || 'تطبیق رسید پستی';
                ord.delay = row.delay ?? null;
                ord.parcel = {
                  receiver: row.name,
                  city: row.city,
                  date: row.date || toJalaliISO(),
                  barcode: row.barcode,
                  carrierId: chosenCarrierId,
                };
                ord.updatedAt = Date.now();
                if (nextShip === 'shipped') ordersMetaRepo.setOm(ord.id, { ws: 'sent' });
                syncLinkOrderBack(s, ord);
              }
            }
          }
          // بقیه‌ی بارکدها (تأییدنشده / «مال من نیست») هم برای تطبیق بعدی ذخیره می‌شوند
          for (const row of rest) {
            if (!row.barcode || s.parcels.some((p) => p.barcode === row.barcode)) continue;
            s.parcels.unshift({
              id: uid('prc'),
              date: row.date || toJalaliISO(),
              name: row.cleanName || row.name,
              originalName: row.originalName || row.name,
              cleanName: row.cleanName || row.name,
              readStatus: row.readStatus || 'مطمئن',
              city: row.city,
              barcode: row.barcode,
              orderId: '',
              unclaimed: true,
              source: 'receipt-import',
              ...(row.snapUrl ? { snap: row.snapUrl } : {}),
                ...(row.phone ? { phone: row.phone } : {}),
                ...(row.cust ? { cust: row.cust } : {}),
            });
          }
          // بازبررسی سفارش‌های قدیمی ارسال‌نشده با رسیدهای تازه ثبت‌شده
          const extraMatches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
          applyMatch(s.orders, extraMatches);
          for (const m of extraMatches) {
            const prc = s.parcels.find((x) => x.barcode === m.barcode);
            if (prc) prc.orderId = m.orderId;
          }
        }, `ثبت ${approved.length} بارکد از رسید پستی با تطبیق هوشمند (+${rest.length} ذخیره برای بعد)`);
        // گام ۶: ثبت بارکد روی سفارش‌ها، بدهی خط تأمین‌کننده را به‌صورت خودکار و یک‌باره قابل تسویه (due) می‌کند
        const latestOrders = ctx.store.getState().orders || [];
        const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';
        const shippedMatched = latestOrders.filter(
          (o) => o && (o.parcel?.barcode || o.barcode) && (approved.some((r) => r.matchedOrderId === o.id) || o.shipStatus === 'shipped')
        );
        if (shippedMatched.length) {
          import('../core/accountingEngine.js')
            .then(({ accRepo }) => {
              for (const ord of shippedMatched) {
                try {
                  accRepo.registerOrderBarcodeDelivery(ord.id, {
                    barcode: ord.parcel?.barcode || ord.barcode,
                    shippedDate: ord.parcel?.date || toJalaliISO(),
                    order: ord,
                    actor: actorName,
                  });
                } catch {
                  // خطای قفل دوره یا سفارش غیرتأمین‌کننده‌ای نباید ثبت بارکد را متوقف کند
                }
              }
            })
            .catch(() => {});
        }
        close();
        showToast(`${faNumber(approved.length)} بارکد ثبت و تطبیق شد${rest.length ? ` و ${faNumber(rest.length)} بارکد دیگر برای تطبیق بعدی ذخیره شد` : ''}.`, 'ok');
      };

      const renderPreview = () => {
        if (!stagedRows.length) {
          previewEl.innerHTML = '<p class="small muted">هنوز کد رهگیری ۲۴ رقمی معتبری استخراج نشده است.</p>';
          return;
        }
        const approvedCount = stagedRows.filter((r) => r.approved).length;
        const matchedCount = stagedRows.filter((r) => Boolean(r.matchedOrderId)).length;

        const headerBar = `
          <div class="toolbar justify-between mb-2">
            <div class="chip-bar">
              <button type="button" class="chip ${reviewMode === 'all' ? 'active' : ''}" id="rcp-mode-all">همه کنار هم (${faNumber(stagedRows.length)})</button>
              <button type="button" class="chip ${reviewMode === 'one' ? 'active' : ''}" id="rcp-mode-one">بررسی یکی‌یکی</button>
              <button type="button" class="chip ${reviewMode === 'sus' ? 'active' : ''}" id="rcp-mode-sus">⚠️ فقط مشکوک‌ها با عکس (${faNumber(stagedRows.filter((x) => x.readStatus === 'مشکوک').length)})</button>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="rcp-pick-sure">⭐ انتخاب مطمئن‌ها (${faNumber(matchedCount)})</button>
              <button type="button" class="btn btn-primary btn-sm" id="rcp-commit-btn">✅ تأیید و ثبت (${faNumber(approvedCount)})</button>
            </div>
          </div>
        `;

        if (reviewMode === 'one' || reviewMode === 'sus') {
          const idxs = viewIdxs();
          if (!idxs.length) {
            previewEl.innerHTML = `${headerBar}<p class="small muted">مورد مشکوکی نمانده است. 👌</p>`;
            previewEl.querySelector('#rcp-mode-all')?.addEventListener('click', () => { reviewMode = 'all'; renderPreview(); });
            previewEl.querySelector('#rcp-commit-btn')?.addEventListener('click', commitApproved);
            return;
          }
          oneIdx = Math.max(0, Math.min(oneIdx, idxs.length - 1));
          const r = stagedRows[idxs[oneIdx]];
          const pct = Math.round(((oneIdx + 1) / idxs.length) * 100);
          previewEl.innerHTML = `
            ${headerBar}
            <div class="order-card">
              <div class="toolbar justify-between">
                <strong>مرسوله ${faNumber(oneIdx + 1)} از ${faNumber(idxs.length)}</strong>
                <div class="toolbar gap-xs">
                  <span class="pill ${r.readStatus === 'مشکوک' ? 'pill-warn' : 'pill-ok'}">${esc(r.readStatus || 'مطمئن')}</span>
                  <span class="pill ${r.matchStatus === 'shipped' ? 'pill-ok' : r.matchStatus === 'suspicious' ? 'pill-gold' : 'pill-muted'}">
                    ${r.matchReason ? esc(r.matchReason) : 'بدون تطبیق خودکار'}
                  </span>
                </div>
              </div>
              <progress class="bar-progress ok" max="100" value="${pct}"></progress>
              ${snapFn && (r.matchedOrderId || reviewMode === 'sus') ? '<div class="rcp-snap-box mt-2"><img id="rcp-snap-img" alt="عکس ردیف از PDF" class="rcp-snap" hidden /><span class="small muted" id="rcp-snap-wait">در حال آماده‌سازی عکس…</span></div><div class="small muted">برای بزرگ‌کردن، روی عکس بزن.</div>' : ''}
              <div class="grid-2 mt-2">
                <div class="field"><label>نام گیرنده (دقیق)</label><input class="input" id="rcp-one-name" value="${esc(r.cleanName || r.name)}" /></div>
                <div class="field"><label>شهر (دقیق)</label><input class="input" id="rcp-one-city" value="${esc(r.city)}" /></div>
              </div>
              <div class="mt-2">
                <strong>${esc(r.cleanName || r.name)} · ${esc(r.city)}</strong>
                ${r.originalName && r.originalName !== (r.cleanName || r.name) ? `<div class="small muted">نام اصلی: ${esc(r.originalName)}</div>` : ''}
                ${r.readStatus === 'مشکوک' && r.readReasons?.length ? `<div class="small muted">⚠️ ${esc(r.readReasons.join(' · '))}</div>` : ''}
                <div class="mono ltr small">${esc(r.barcode)}</div>
              </div>
              <div class="field mt-2">
                <label>اتصال به سفارش</label>
                <select class="select" id="rcp-one-ord">
                  <option value="">بدون اتصال به سفارش</option>
                  ${orders
                    .map(
                      (o) => `<option value="${esc(o.id)}" ${r.matchedOrderId === o.id ? 'selected' : ''}>
                        #${formatCodeFa(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)} (${esc(o.city)})
                      </option>`
                    )
                    .join('')}
                </select>
              </div>
              <div class="toolbar justify-between mt-2">
                <div class="toolbar">
                  <button type="button" class="btn btn-sm btn-gold" id="rcp-one-save">💾 ذخیره اصلاح</button>
                  <button type="button" class="btn btn-sm btn-primary" id="rcp-one-mine">✓ مشتری من است</button>
                  <button type="button" class="btn btn-sm btn-danger" id="rcp-one-notmine">✕ مال من نیست</button>
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm" id="rcp-one-prev" ${oneIdx <= 0 ? 'disabled' : ''}>قبلی</button>
                  <button type="button" class="btn btn-sm" id="rcp-one-next" ${oneIdx + 1 >= idxs.length ? 'disabled' : ''}>بعدی</button>
                </div>
              </div>
            </div>
          `;
        } else {
          previewEl.innerHTML = `
            ${headerBar}
            <div class="scroll-y-md bar-list">
              ${stagedRows
                .map(
                  (r, idx) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <div class="toolbar gap-xs">
                        <strong>${esc(r.cleanName || r.name)} · ${esc(r.city)}</strong>
                        <span class="pill ${r.readStatus === 'مشکوک' ? 'pill-warn' : 'pill-ok'}">${esc(r.readStatus || 'مطمئن')}</span>
                      </div>
                      ${r.originalName && r.originalName !== (r.cleanName || r.name) ? `<div class="small muted">نام اصلی: ${esc(r.originalName)}</div>` : ''}
                      ${r.readStatus === 'مشکوک' && r.readReasons?.length ? `<div class="small muted">⚠️ ${esc(r.readReasons.join(' · '))}</div>` : ''}
                      <div class="mono ltr small">${esc(r.barcode)}</div>
                      ${(() => {
                        const safePhone = String(r.phone || '').trim() === '***' ? '' : r.phone;
                        return r.cust || safePhone
                          ? `<div class="small muted">${r.cust ? `کد: ${esc(r.cust)}` : ''}${r.cust && safePhone ? ' · ' : ''}${safePhone ? `موبایل: <span class="ltr">${esc(safePhone)}</span>` : ''}</div>`
                          : '';
                      })()}
                      ${r.matchReason ? `<div class="small muted">${esc(r.matchReason)}</div>` : ''}
                      ${snapFn && r.matchedOrderId ? `<div class="rcp-snap-box mt-1"><img class="rcp-snap" data-snap-bc="${esc(r.barcode)}" alt="عکس ردیف از PDF" hidden /></div>` : ''}
                    </div>
                    <label class="small"><input type="checkbox" data-rcp-chk="${idx}" ${r.approved ? 'checked' : ''} /> تأیید</label>
                  </div>
                  <div class="field">
                    <label>اتصال به سفارش</label>
                    <select class="select" data-rcp-ord="${idx}">
                      <option value="">بدون اتصال به سفارش</option>
                      ${orders
                        .map(
                          (o) => `<option value="${esc(o.id)}" ${r.matchedOrderId === o.id ? 'selected' : ''}>
                            #${formatCodeFa(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)} (${esc(o.city)})
                          </option>`
                        )
                        .join('')}
                    </select>
                  </div>
                </div>`
                )
                .join('')}
            </div>
          `;
        }

        previewEl.querySelector('#rcp-mode-all')?.addEventListener('click', () => {
          reviewMode = 'all';
          renderPreview();
        });
        // عکس ردیف برای همه‌ی کارت‌ها؛ فقط وقتی به صفحه نزدیک شدند ساخته می‌شود تا گوشی سنگین نشود
        if (reviewMode === 'all' && snapFn && 'IntersectionObserver' in window) {
          const io = new IntersectionObserver(
            (entries) => {
              for (const en of entries) {
                if (!en.isIntersecting) continue;
                const box = en.target;
                io.unobserve(box);
                const im = box.querySelector('img[data-snap-bc]');
                if (!im) continue;
                const bc = im.getAttribute('data-snap-bc');
                snapFn(bc).then((url) => {
                  if (!url || !document.body.contains(im)) return;
                  const row = stagedRows.find((x) => x.barcode === bc);
                  if (row) row.snapUrl = url;
                  im.src = url;
                  im.hidden = false;
                });
              }
            },
            { rootMargin: '300px' }
          );
          previewEl.querySelectorAll('img[data-snap-bc]').forEach((im) => {
            im.addEventListener('click', () => im.classList.toggle('zoom'));
            io.observe(im.parentElement);
          });
        }
        previewEl.querySelector('#rcp-mode-one')?.addEventListener('click', () => {
          reviewMode = 'one';
          oneIdx = 0;
          renderPreview();
        });
        previewEl.querySelector('#rcp-mode-sus')?.addEventListener('click', () => {
          susList = stagedRows.map((x, i) => (x.readStatus === 'مشکوک' ? i : -1)).filter((i) => i >= 0);
          reviewMode = 'sus';
          oneIdx = 0;
          renderPreview();
        });
        // عکس ردیف از PDF (فقط برای ردیف در حال بررسی)
        if ((reviewMode === 'one' || reviewMode === 'sus') && snapFn) {
          const cur = stagedRows[curRi()];
          const imgEl = previewEl.querySelector('#rcp-snap-img');
          const waitEl = previewEl.querySelector('#rcp-snap-wait');
          if (cur && imgEl) {
            imgEl.addEventListener('click', () => imgEl.classList.toggle('zoom'));
            snapFn(cur.barcode).then((url) => {
              if (!document.body.contains(imgEl)) return;
              if (url) {
                cur.snapUrl = url;
                imgEl.src = url;
                imgEl.hidden = false;
                if (waitEl) waitEl.remove();
              } else if (waitEl) {
                waitEl.textContent = 'عکس این ردیف در دسترس نیست.';
              }
            });
          }
        }
        previewEl.querySelector('#rcp-one-save')?.addEventListener('click', () => {
          const cur = stagedRows[curRi()];
          const nm = String(previewEl.querySelector('#rcp-one-name')?.value || '').trim();
          const ct = String(previewEl.querySelector('#rcp-one-city')?.value || '').trim();
          if (!nm) {
            showToast('نام گیرنده را وارد کنید.', 'warn');
            return;
          }
          cur.cleanName = nm;
          cur.name = nm;
          cur.city = ct;
          cur.readStatus = 'اصلاح‌شده';
          cur.fixed = true;
          const [upd] = enrichStagedWithSmartMatch([cur]);
          Object.assign(cur, upd);
          showToast('اصلاح ذخیره شد.', 'ok');
          renderPreview();
        });
        previewEl.querySelector('#rcp-pick-sure')?.addEventListener('click', () => {
          stagedRows.forEach((r) => {
            r.approved = r.readStatus !== 'مشکوک' && (r.matchStatus === 'shipped' || Boolean(r.matchedOrderId));
          });
          renderPreview();
        });
        previewEl.querySelector('#rcp-commit-btn')?.addEventListener('click', commitApproved);
        previewEl.querySelector('#rcp-one-ord')?.addEventListener('change', (e) => {
          stagedRows[curRi()].matchedOrderId = e.target.value;
        });
        previewEl.querySelector('#rcp-one-mine')?.addEventListener('click', () => {
          stagedRows[curRi()].approved = true;
          if (oneIdx + 1 < viewIdxs().length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-notmine')?.addEventListener('click', () => {
          stagedRows[curRi()].approved = false;
          if (oneIdx + 1 < viewIdxs().length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-prev')?.addEventListener('click', () => {
          if (oneIdx > 0) oneIdx -= 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-next')?.addEventListener('click', () => {
          if (oneIdx + 1 < viewIdxs().length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelectorAll('[data-rcp-chk]').forEach((chk) => {
          chk.addEventListener('change', () => {
            stagedRows[Number(chk.dataset.rcpChk)].approved = chk.checked;
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-ord]').forEach((sel) => {
          sel.addEventListener('change', () => {
            stagedRows[Number(sel.dataset.rcpOrd)].matchedOrderId = sel.value;
          });
        });
      };

      const readFiles = async (files) => {
        if (!files.length) return;
        const texts = [];
        const snaps = [];
        const extrasAll = {};
        let unknownSum = 0;
        let lostSum = 0;
        const failed = [];
        const sumEl = body.querySelector('#rcp-summary');
        for (let i = 0; i < files.length; i += 1) {
          if (sumEl) sumEl.innerHTML = `<span class="pill pill-gold">در حال خواندن فایل ${faNumber(i + 1)} از ${faNumber(files.length)}…</span>`;
          try {
            const r = await extractReceiptFromFile(files[i]);
            if (!r.rawText) {
              failed.push(files[i].name);
              continue;
            }
            texts.push(r.rawText);
            if (r.snap) snaps.push(r.snap);
            Object.assign(extrasAll, r.extras || {});
            unknownSum += r.unknown || 0;
            lostSum += r.lost || 0;
          } catch (err) {
            failed.push(files[i].name);
          }
        }
        snapFn = snaps.length
          ? async (bc) => {
              for (const f of snaps) {
                const u = await f(bc);
                if (u) return u;
              }
              return '';
            }
          : null;
        const rawText = texts.join('\n');
        const inputEl = body.querySelector('#rcp-input');
        if (inputEl) inputEl.value = rawText.slice(0, 8000);
        stagedRows = enrichStagedWithSmartMatch(parsePostalReceiptText(rawText, orders)).map((r) => ({
          ...r,
          cust: extrasAll[r.barcode]?.cust || '',
          phone: extrasAll[r.barcode]?.phone || '',
        }));
        oneIdx = 0;
        const sure = stagedRows.filter((r) => r.readStatus !== 'مشکوک').length;
        const sus = stagedRows.length - sure;
        const linked = stagedRows.filter((r) => r.matchedOrderId).length;
        if (sumEl) {
          sumEl.innerHTML = stagedRows.length
            ? `<span class="pill pill-ok">${faNumber(stagedRows.length)} رسید</span>
               <span class="pill pill-ok">${faNumber(sure)} مطمئن</span>
               <span class="pill ${sus ? 'pill-warn' : 'pill-muted'}">${faNumber(sus)} مشکوک</span>
               <span class="pill pill-gold">${faNumber(linked)} وصل به سفارش</span>
               ${failed.length ? `<span class="pill pill-bad">خوانده نشد: ${esc(failed.join('، '))}</span>` : ''}`
            : `<span class="pill pill-bad">رسیدی پیدا نشد${failed.length ? `: ${esc(failed.join('، '))}` : ''}. متن PDF را در بخش «متن رسید» بچسبان.</span>`;
        }
        showToast(
          stagedRows.length
            ? `${faNumber(stagedRows.length)} کد رهگیری استخراج و تطبیق شد.${unknownSum ? ` ⚠️ ${faNumber(unknownSum)} حرف ناشناخته.` : ''}${lostSum ? ` ⚠️ ${faNumber(lostSum)} بارکد چاپ‌شده ردیف نگرفت.` : ''}`
            : 'کد رهگیری ۲۴ رقمی یافت نشد.',
          stagedRows.length && !unknownSum && !lostSum ? 'ok' : 'warn'
        );
        renderPreview();
      };
      body.querySelector('#rcp-file')?.addEventListener('change', async (e) => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        await readFiles(files);
      });
      const dropEl = body.querySelector('#rcp-drop');
      if (dropEl) {
        ['dragover', 'dragenter'].forEach((ev) => dropEl.addEventListener(ev, (e) => { e.preventDefault(); dropEl.classList.add('over'); }));
        ['dragleave', 'drop'].forEach((ev) => dropEl.addEventListener(ev, () => dropEl.classList.remove('over')));
        dropEl.addEventListener('drop', async (e) => {
          e.preventDefault();
          await readFiles([...(e.dataTransfer?.files || [])]);
        });
      }

      body.querySelector('#rcp-parse-btn')?.addEventListener('click', () => {
        const text = body.querySelector('#rcp-input').value;
        stagedRows = enrichStagedWithSmartMatch(parsePostalReceiptText(text, orders));
        oneIdx = 0;
        renderPreview();
      });
    },
  });
}
