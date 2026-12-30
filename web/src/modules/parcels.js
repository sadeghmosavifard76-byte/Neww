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
import { faNumber, formatCodeFa, formatToman, normalizePersian, displayJalali, toJalaliISO, toLatinDigits } from '../core/jalali.js';
import { ordersMetaRepo, matchAll, applyMatch } from '../core/ordersEngine.js';
import { computeOrderShipmentCoverage } from '../core/orderLines.js';
import { accRepo, Money } from '../core/accountingEngine.js';
import { parsePostalReceiptText } from '../services/importExport.js';
import { extractReceiptFromFile, openPostalPrintModal } from '../services/pdfReceiptService.js';
import { openDialog, showToast, renderBarList, pushOverlayHistory } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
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
import {
  seedSupplierDirectory,
  resolveSupplier,
  normalizeSupplierKey,
  isNonSupplierLabel,
} from '../core/supplierDirectory.js';

export const PARCEL_SUPPLIER_SELF = 'self';

const PARCELS_PAGE_SIZE = 50;
let searchQuery = '';
let matchFilter = 'all'; // 'all' | 'linked' | 'unlinked'
let supplierFilter = 'all'; // 'all' | 'unknown' | 'self' | <supplierId>
let parcelsLimit = PARCELS_PAGE_SIZE;
let parcelsSearchTimer = null;

function getAllKnownSuppliers(state = null) {
  try {
    const accSuppliers = accRepo.getData()?.suppliers || [];
    const seed = seedSupplierDirectory({
      currentDirectory: state?.lists?.supplierDirectory || [],
      accSuppliers,
      listsSuppliers: state?.lists?.suppliers || [],
      orders: state?.orders || [],
    });
    return seed.directory;
  } catch {
    return [];
  }
}

function getActiveSuppliers(state = null) {
  return getAllKnownSuppliers(state).filter((s) => s && s.active !== false);
}

function canManageAccountingPostage(role) {
  const rName = String(role?.role || '').toLowerCase();
  return Boolean(role?.isAdmin || rName === 'admin' || rName === 'accountant' || can(role, 'acc.supplier'));
}

export function resolveParcelSupplierLabel(parcel, suppliers = []) {
  const sid = parcel?.supplierId;
  if (sid === PARCEL_SUPPLIER_SELF) return 'ارسال خودمان';
  if (sid === null || sid === undefined || sid === '') return 'نامشخص';
  const hit = resolveSupplier({ supplierId: sid }, suppliers, suppliers);
  if (hit && hit.name) return hit.active === false ? `${hit.name} (غیرفعال)` : hit.name;
  return sid;
}

export function validatePostageInput(rawVal) {
  if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') {
    return { ok: false, missing: true, error: 'هزینه ارسال باید وارد شود (یا صراحتاً ۰ قرار گیرد).' };
  }
  const latin = toLatinDigits(String(rawVal)).replace(/[,٬،\s_]/g, '').trim();
  if (!/^\d+$/.test(latin)) {
    return { ok: false, missing: false, error: 'هزینه ارسال باید عدد صحیح نامنفی به تومان باشد.' };
  }
  const parsed = Money.parseToman(latin);
  if (!parsed.ok || parsed.value < 0) {
    return { ok: false, missing: false, error: parsed.error || 'هزینه ارسال نامعتبر است.' };
  }
  return { ok: true, value: parsed.value };
}

export function doesSupplierMatchOrder(chosenSupplierId, order, suppliers = []) {
  if (!order || !chosenSupplierId || chosenSupplierId === PARCEL_SUPPLIER_SELF) return true;
  const chosenResolved = resolveSupplier({ supplierId: chosenSupplierId }, suppliers, suppliers);
  const chosenId = chosenResolved?.id || chosenSupplierId;
  const chosenKey = normalizeSupplierKey(chosenResolved?.name || '');

  // جمع‌آوری همه تأمین‌کنندگان سفارش (تک‌محصولی و چندمحصولی)
  const candidates = [];
  if (order.supplierId || order.supplier) {
    candidates.push({ supplierId: order.supplierId || '', supplier: order.supplier || '' });
  }
  if (Array.isArray(order.sups)) {
    for (const sn of order.sups) {
      if (sn && !isNonSupplierLabel(sn)) candidates.push({ supplierId: '', supplier: sn });
    }
  }
  if (Array.isArray(order.lines)) {
    for (const ln of order.lines) {
      if (!ln || ln.sourcing === 'warehouse') continue;
      if (ln.supplierId || ln.supplier) {
        candidates.push({ supplierId: ln.supplierId || '', supplier: ln.supplier || '' });
      }
    }
  }
  const validCandidates = candidates.filter((c) => c.supplierId || (c.supplier && !isNonSupplierLabel(c.supplier)));
  if (!validCandidates.length) return true;

  for (const cand of validCandidates) {
    if (cand.supplierId && String(cand.supplierId) === String(chosenId)) return true;
    const candKey = normalizeSupplierKey(cand.supplier || '');
    if (chosenKey && candKey && chosenKey === candKey) return true;
    const candResolved = resolveSupplier(cand, suppliers, suppliers);
    if (candResolved && !candResolved.isSelf && !candResolved.isWarehouse) {
      if (String(candResolved.id) === String(chosenId)) return true;
      if (chosenKey && normalizeSupplierKey(candResolved.name) === chosenKey) return true;
    }
  }
  return false;
}

function renderSupplierBadgeHtml(parcel, suppliers) {
  const sid = parcel?.supplierId;
  const label = resolveParcelSupplierLabel(parcel, suppliers);
  const cls = sid === PARCEL_SUPPLIER_SELF ? 'pill-info' : sid ? 'pill-gold' : 'pill-muted';
  return `<span class="pill ${cls}">🏭 ${esc(label)}</span>`;
}

function renderPostageBadgeHtml(parcel) {
  const sid = parcel?.supplierId;
  if (sid === null || sid === undefined || sid === '') return '';
  if (sid === PARCEL_SUPPLIER_SELF) {
    return Number(parcel?.postageCost) > 0
      ? `<span class="small muted">پست: ${esc(formatToman(parcel.postageCost))} (ارسال خودمان)</span>`
      : '';
  }
  if (parcel?.postagePaidBySupplier) {
    return `<span class="pill pill-ok">ارسال با تأمین‌کننده</span>`;
  }
  if (parcel?.postagePending) {
    const costP = Math.round(Number(parcel?.postageCost || 0));
    return `<span class="pill pill-info">بدهی پست در انتظار ثبت حسابداری${costP > 0 ? `: ${esc(formatToman(costP))}` : ''}</span>`;
  }
  const cost = Math.round(Number(parcel?.postageCost || 0));
  if (cost > 0) {
    return `<span class="pill pill-warn">بدهی پست: ${esc(formatToman(cost))}</span>`;
  }
  return `<span class="small muted">پست: ۰ تومان</span>`;
}

let PARCELS_INDEX_CACHE = { ref: null, len: -1, rev: null, supLen: -1, hays: null, linkedCount: 0, cityBars: [] };

export function getParcelsSearchData(parcels, rev = null, suppliers = []) {
  const list = Array.isArray(parcels) ? parcels : [];
  const supList = Array.isArray(suppliers) ? suppliers : [];
  if (
    PARCELS_INDEX_CACHE.ref === list &&
    PARCELS_INDEX_CACHE.len === list.length &&
    PARCELS_INDEX_CACHE.rev === rev &&
    PARCELS_INDEX_CACHE.supLen === supList.length &&
    PARCELS_INDEX_CACHE.hays
  ) {
    return PARCELS_INDEX_CACHE;
  }
  const hays = new Array(list.length);
  let linkedCount = 0;
  const cityCounts = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    const supLabel = resolveParcelSupplierLabel(p, supList);
    hays[i] = normalizePersian(`${p.name || ''} ${p.city || ''} ${p.barcode || ''} ${supLabel}`);
    if (p.orderId) linkedCount += 1;
    const city = p.city || 'نامشخص';
    cityCounts.set(city, (cityCounts.get(city) || 0) + 1);
  }
  const cityBars = Array.from(cityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} مرسوله` }));

  PARCELS_INDEX_CACHE = { ref: list, len: list.length, rev, supLen: supList.length, hays, linkedCount, cityBars };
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
  const canEditParcel = Boolean(role?.isAdmin) || can(role, 'p.confirm') || can(role, 'parcels.import') || can(role, 'acc.supplier');

  const allSuppliers = getAllKnownSuppliers(state);
  const activeSuppliers = allSuppliers.filter((s) => s.active !== false);
  const canPostageAcc = canManageAccountingPostage(role);
  if (canPostageAcc && Array.isArray(state.parcels) && state.parcels.some((p) => p && p.postagePending === true)) {
    try {
      const actorName = state.settings?.operatorName || 'مدیر';
      const rec = accRepo.reconcilePendingPostageParcels(state.parcels, { actor: actorName, directory: allSuppliers });
      if (rec.convertedParcelIds.length > 0) {
        ctx.store.update((s) => {
          const doneSet = new Set(rec.convertedParcelIds);
          for (const p of s.parcels || []) if (p && doneSet.has(p.id)) p.postagePending = false;
        }, `ثبت ${faNumber(rec.created.length)} بدهی هزینه ارسال از مرسوله‌های در انتظار`);
      }
      if (rec.warnings.length) showToast(rec.warnings[0], 'warn');
    } catch { /* ignore */ }
  }
  const suppliers = allSuppliers.filter((s) => s.active !== false || (state.parcels || []).some((p) => p && p.supplierId === s.id));
  const { hays, linkedCount, cityBars } = getParcelsSearchData(state.parcels, state.rev, allSuppliers);
  const q = normalizePersian(searchQuery);
  const parcels = [];
  for (let i = 0; i < state.parcels.length; i += 1) {
    const p = state.parcels[i];
    if (matchFilter === 'linked' && !p.orderId) continue;
    if (matchFilter === 'unlinked' && p.orderId) continue;
    if (supplierFilter === 'unknown' && p.supplierId !== null && p.supplierId !== undefined && p.supplierId !== '') continue;
    if (supplierFilter === 'self' && p.supplierId !== PARCEL_SUPPLIER_SELF) continue;
    if (supplierFilter !== 'all' && supplierFilter !== 'unknown' && supplierFilter !== 'self' && p.supplierId !== supplierFilter) continue;
    if (q && !hays[i].includes(q)) continue;
    parcels.push(p);
  }
  const visibleParcels = parcels.slice(0, parcelsLimit);

  const viewMode = getSavedViewMode('parcels', 'c');

  const unlinkedCount = state.parcels.length - linkedCount;
  const suspiciousParcelsCnt = state.parcels.filter((p) => p?.readStatus === 'مشکوک' && !p.orderId).length;
  const partialOrders = state.orders.filter(
    (o) => !o.archived && o.status !== 'cancelled' && computeOrderShipmentCoverage(o).status === 'partial'
  );
  const activeUnshippedOrdersCnt = state.orders.filter(
    (o) => !o.archived && o.status !== 'cancelled' && o.shipStatus !== 'shipped' && !o.parcel?.barcode && !o.barcode
  ).length;
  const parcelAlerts = [];
  if (partialOrders.length > 0) {
    parcelAlerts.push({ level: 'info', text: `${faNumber(partialOrders.length)} سفارش ارسال جزئی (در انتظار ارسال بقیه محصولات)`, attrs: 'data-prc-alert="partial"' });
  }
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
          <button type="button" class="chip ${matchFilter === 'partial' ? 'active' : ''}" data-pm="partial">ارسال جزئی${partialOrders.length ? ` (${faNumber(partialOrders.length)})` : ''}</button>
        </div>
        <select class="select" id="prc-sup-filter" aria-label="فیلتر تأمین‌کننده مرسوله‌ها">
          <option value="all" ${supplierFilter === 'all' ? 'selected' : ''}>همه تأمین‌کننده‌ها</option>
          <option value="unknown" ${supplierFilter === 'unknown' ? 'selected' : ''}>نامشخص (قدیمی)</option>
          <option value="self" ${supplierFilter === 'self' ? 'selected' : ''}>ارسال خودمان</option>
          ${suppliers.map((s) => `<option value="${esc(s.id)}" ${supplierFilter === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
      </div>

      ${
        matchFilter === 'partial'
          ? `<div class="stack gap-xs" id="prc-partial-list">
              ${
                partialOrders.length
                  ? partialOrders
                      .map((ord) => {
                        const cov = computeOrderShipmentCoverage(ord);
                        return renderEntityCard({
                          tone: 'info',
                          titleHtml: `#${formatCodeFa(ord.oc || ord.code)} · ${esc(ord.customerName || '—')}`,
                          statusHtml: `<span class="pill pill-info">${esc(cov.label)}</span>`,
                          metaItems: [`<span>📍 ${esc(ord.city || 'نامشخص')}</span>`, `<span>📅 ${displayJalali(ord.date)}</span>`],
                          highlightHtml: `<span class="small">${esc(ord.product || '—')}</span>`,
                          actionsHtml: `<button type="button" class="btn btn-sm btn-primary" data-prc-ord="${esc(ord.id)}">مشاهده و ثبت بسته بعدی</button>`,
                        });
                      })
                      .join('')
                  : '<p class="small muted card">هیچ سفارش «ارسال جزئی» وجود ندارد.</p>'
              }
            </div>`
          : parcels.length
          ? `${
              viewMode === 'c'
                ? `<div class="u-card-grid">
                    ${visibleParcels
                      .map((p) => {
                        const cId = p.carrierId || 'post';
                        const postageHtml = renderPostageBadgeHtml(p);
                        return renderEntityCard({
                          tone: p.orderId ? 'ok' : 'warn',
                          titleHtml: esc(p.name),
                          statusHtml: `<div class="toolbar gap-xs">${renderCarrierBadgeHtml(cId, state.settings?.carriers)}${renderSupplierBadgeHtml(p, suppliers)}<span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل به سفارش' : 'آزاد'}</span></div>`,
                          metaItems: [
                            `<span>📍 ${esc(p.city || 'نامشخص')}</span>`,
                            `<span>📅 ${displayJalali(p.date)}</span>`,
                            postageHtml,
                          ].filter(Boolean),
                          highlightHtml: `<span class="mono ltr fw-bold">📦 ${esc(p.barcode)}</span>`,
                          actionsHtml: `
                            <div class="toolbar gap-xs">
                              ${renderTrackingButtonHtml(cId, p.barcode, state.settings?.carriers, { cls: 'btn btn-sm btn-primary' })}
                              ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">مشاهده سفارش</button>` : (canEditParcel ? `<button type="button" class="btn btn-sm btn-gold" data-prc-assign="${esc(p.id)}">اتصال به محصول</button>` : '')}
                              ${canEditParcel ? `<button type="button" class="btn btn-sm" data-prc-edit="${esc(p.id)}">ویرایش</button><button type="button" class="btn btn-sm btn-danger" data-prc-del="${esc(p.id)}">حذف</button>` : ''}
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
                          <th>تأمین‌کننده و پست</th>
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
                              <td>
                                <div class="stack gap-xs">
                                  ${renderSupplierBadgeHtml(p, suppliers)}
                                  ${renderPostageBadgeHtml(p)}
                                </div>
                              </td>
                              <td class="mono ltr small">${esc(p.barcode)} <span class="small muted">(${esc(getCarrierById(cId, state.settings?.carriers).shortLabel)})</span></td>
                              <td><span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل' : 'آزاد'}</span></td>
                              <td>
                                <div class="toolbar gap-xs">
                                  ${renderTrackingButtonHtml(cId, p.barcode, state.settings?.carriers, { cls: 'btn btn-sm btn-primary', compact: true })}
                                  ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">سفارش</button>` : ''}
                                  ${canEditParcel ? `<button type="button" class="btn btn-sm" data-prc-edit="${esc(p.id)}">ویرایش</button><button type="button" class="btn btn-sm btn-danger" data-prc-del="${esc(p.id)}">حذف</button>` : ''}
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
      matchFilter = kind === 'partial' ? 'partial' : 'unlinked';
      parcelsLimit = PARCELS_PAGE_SIZE;
      renderParcelsView(root, ctx);
    });
  });

  // تطبیق مجدد سفارش‌های ارسال‌نشده قدیمی با کل مرسوله‌های ثبت‌شده (بدون ایجاد بدهی تکراری)
  root.querySelector('#prc-rematch-btn')?.addEventListener('click', () => {
    const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
    const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';
    let applied = 0;
    const matchedPairs = [];
    ctx.store.update((s) => {
      const matches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
      applied = applyMatch(s.orders, matches);
      for (const m of matches) {
        const prc = s.parcels.find((p) => p.barcode === m.barcode);
        if (prc) prc.orderId = m.orderId;
        const ord = s.orders.find((o) => o.id === m.orderId);
        if (ord) {
          syncLinkOrderBack(s, ord);
          matchedPairs.push({ ord, prc });
        }
      }
    }, 'اجرای تطبیق هوشمند مجدد مرسولات با سفارش‌های ارسال‌نشده');

    const accErrors = [];
    for (const { ord, prc } of matchedPairs) {
      try {
        accRepo.registerOrderBarcodeDelivery(ord.id, {
          barcode: ord.parcel?.barcode || ord.barcode,
          shippedDate: ord.parcel?.date || toJalaliISO(),
          order: ord,
          actor: actorName,
        });
      } catch (err) {
        accErrors.push(`سفارش #${ord.code || ord.id}: ${err?.message || 'خطای حسابداری'}`);
      }
      if (prc && prc.supplierId && prc.supplierId !== PARCEL_SUPPLIER_SELF && !prc.postagePaidBySupplier && Number(prc.postageCost) > 0) {
        try {
          accRepo.upsertSupplierPostagePayable(
            {
              parcelId: prc.id,
              barcode: prc.barcode,
              supplierId: prc.supplierId,
              amount: prc.postageCost,
              date: prc.date || toJalaliISO(),
              postagePaidBySupplier: false,
              orderId: ord.id,
            },
            { actor: actorName }
          );
        } catch (err) {
          accErrors.push(`بارکد ${prc.barcode}: ${err?.message || 'خطای ثبت هزینه ارسال'}`);
        }
      }
    }

    if (accErrors.length) {
      showToast(`تطبیق انجام شد، اما خطای حسابداری رخ داد: ${accErrors.join(' | ')}`, 'bad');
    } else {
      showToast(
        applied > 0
          ? `${faNumber(applied)} سفارش با الگوریتم هوشمند تطبیق یافت.`
          : 'تطبیق جدیدی برای تأمین‌کننده‌های مشمول یافت نشد.',
        applied > 0 ? 'ok' : 'warn'
      );
    }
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
  root.querySelector('#prc-sup-filter')?.addEventListener('change', (e) => {
    supplierFilter = e.target.value || 'all';
    parcelsLimit = PARCELS_PAGE_SIZE;
    renderParcelsView(root, ctx);
  });
  bindViewToggleEvents(root, 'parcels', () => renderParcelsView(root, ctx));
  root.querySelectorAll('[data-prc-ord]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.prcOrd));
  });
  root.querySelectorAll('[data-prc-assign]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prc = (ctx.store.getState().parcels || []).find((p) => p && p.id === btn.dataset.prcAssign);
      if (!prc) return;
      import('./parcelAssignModal.js')
        .then(({ openAssignBarcodeToLinesModal }) => {
          openAssignBarcodeToLinesModal(ctx, {
            barcode: prc.barcode,
            carrierId: prc.carrierId || 'post',
            prefillDate: prc.date || '',
            customerHint: { name: prc.name || '', city: prc.city || '' },
            source: 'parcel-assign',
            onDone: () => renderParcelsView(root, ctx),
          });
        })
        .catch(() => showToast('خطا در بارگذاری فرم اتصال بارکد.', 'bad'));
    });
  });
  root.querySelectorAll('[data-prc-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openParcelEditModal(ctx, btn.dataset.prcEdit, () => renderParcelsView(root, ctx)));
  });
  root.querySelectorAll('[data-prc-del]').forEach((btn) => {
    btn.addEventListener('click', () => openParcelDeleteModal(ctx, btn.dataset.prcDel, () => renderParcelsView(root, ctx)));
  });
}

function openParcelEditModal(ctx, parcelId, onDone) {
  const parcel = (ctx.store.getState().parcels || []).find((p) => p && p.id === parcelId);
  if (!parcel) {
    showToast('مرسوله یافت نشد.', 'warn');
    return;
  }
  const stateSnap = ctx.store.getState();
  const roleSnap = ctx.store.getRoleState();
  const canPostageAcc = canManageAccountingPostage(roleSnap);
  const allSuppliers = getAllKnownSuppliers(stateSnap);
  const curSup = parcel.supplierId ?? '';
  const suppliers = allSuppliers.filter((s) => s.active !== false || (curSup && s.id === curSup));
  const hasCurSupInOpts = !curSup || curSup === PARCEL_SUPPLIER_SELF || suppliers.some((s) => s.id === curSup);
  const curCost = parcel.postageCost !== undefined && parcel.postageCost !== null ? String(parcel.postageCost) : '';
  const curPaidBySup = Boolean(parcel.postagePaidBySupplier);
  const existingPayable = canPostageAcc ? accRepo.getSupplierPostagePayableByBarcode(parcel.barcode) : null;

  openDialog({
    title: '✏️ ویرایش مرسوله و هزینه ارسال',
    html: `
      <form id="prc-edit-form" class="stack gap-sm">
        <div class="small muted mono ltr">📦 ${esc(parcel.barcode)}</div>
        <div class="form-grid-2">
          <div class="field">
            <label for="pe-name">نام گیرنده</label>
            <input class="input" id="pe-name" value="${esc(parcel.name || '')}" required />
          </div>
          <div class="field">
            <label for="pe-city">شهر</label>
            <input class="input" id="pe-city" value="${esc(parcel.city || '')}" />
          </div>
          <div class="field">
            <label for="pe-date">تاریخ ارسال (شمسی)</label>
            <input class="input ltr" id="pe-date" value="${esc(parcel.date || toJalaliISO())}" required / data-jalali-date>
          </div>
          <div class="field">
            <label for="pe-sup">تأمین‌کننده مرسوله</label>
            <select class="select" id="pe-sup">
              <option value="" ${curSup === '' ? 'selected' : ''}>نامشخص</option>
              <option value="${PARCEL_SUPPLIER_SELF}" ${curSup === PARCEL_SUPPLIER_SELF ? 'selected' : ''}>ارسال خودمان</option>
              ${suppliers.map((s) => `<option value="${esc(s.id)}" ${curSup === s.id ? 'selected' : ''}>${esc(s.active === false ? `${s.name} (غیرفعال)` : s.name)}</option>`).join('')}
              ${!hasCurSupInOpts ? `<option value="${esc(curSup)}" selected>${esc(resolveParcelSupplierLabel(parcel, allSuppliers))}</option>` : ''}
            </select>
          </div>
          <div class="field">
            <label for="pe-cost">هزینه ارسال (تومان)</label>
            <input class="input ltr" id="pe-cost" inputmode="numeric" value="${esc(curCost)}" placeholder="مثلاً 65000 یا 0" />
          </div>
          <div class="field">
            <label class="db-check-row mt-2">
              <input type="checkbox" id="pe-paid-by-sup" ${curPaidBySup ? 'checked' : ''} />
              <span>هزینه ارسال با خود تأمین‌کننده</span>
            </label>
          </div>
        </div>
        ${
          existingPayable
            ? `<div class="panel pad-sm stack gap-xs">
                 <strong class="small">↩️ حذف دستی بدهی هزینه ارسال ثبت‌شده (${esc(formatToman(existingPayable.amount))})</strong>
                 <p class="small muted">در صورت مرجوعی یا لغو سفارش، بدهی پست باقی می‌ماند و فقط با دلیل مشخص و ثبت در گزارش حسابرسی قابل حذف دستی است.</p>
                 <div class="toolbar gap-xs">
                   <input class="input flex-1" id="pe-rev-reason" placeholder="دلیل حذف دستی بدهی پست (الزامی)..." />
                   <button type="button" class="btn btn-sm btn-danger" id="pe-rev-btn">حذف بدهی پست</button>
                 </div>
               </div>`
            : ''
        }
        <div id="pe-err" class="small bad-text" hidden></div>
        <div class="toolbar justify-end gap-xs">
          <button type="submit" class="btn btn-primary">💾 ذخیره تغییرات</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const form = body.querySelector('#prc-edit-form');
      const errEl = body.querySelector('#pe-err');
      const showErr = (msg) => {
        if (errEl) {
          errEl.textContent = msg;
          errEl.hidden = false;
        }
        showToast(msg, 'bad');
      };
      body.querySelector('#pe-rev-btn')?.addEventListener('click', () => {
        if (!existingPayable) return;
        if (errEl) errEl.hidden = true;
        const revReason = String(body.querySelector('#pe-rev-reason')?.value || '').trim();
        if (!revReason) {
          showErr('ثبت دلیل برای حذف دستی بدهی هزینه ارسال الزامی است.');
          body.querySelector('#pe-rev-reason')?.focus();
          return;
        }
        const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';
        try {
          accRepo.reverseSupplierPostagePayable(
            {
              parcelId: parcel.id,
              barcode: parcel.barcode,
              expectedVersion: existingPayable.version,
              reason: revReason,
              requireReason: true,
            },
            { actor: actorName }
          );
        } catch (err) {
          showErr(err?.message || 'خطا در حذف دستی بدهی هزینه ارسال');
          return;
        }
        ctx.store.update((s) => {
          const target = s.parcels.find((p) => p && p.id === parcel.id);
          if (!target) return;
          target.postageCost = 0;
          target.postageReversalReason = revReason;
        }, `حذف دستی بدهی پست ${parcel.barcode}: ${revReason}`);
        showToast('بدهی هزینه ارسال با دلیل ثبت و در گزارش حسابرسی ذخیره شد.', 'ok');
        close();
        if (typeof onDone === 'function') onDone();
      });
      form?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (errEl) errEl.hidden = true;
        const nextSupRaw = body.querySelector('#pe-sup')?.value || '';
        const nextSupplierId = nextSupRaw === '' ? null : nextSupRaw;
        const nextPaidBySup = Boolean(body.querySelector('#pe-paid-by-sup')?.checked);
        const rawCost = body.querySelector('#pe-cost')?.value ?? '';
        let nextCost = 0;

        if (nextSupplierId && nextSupplierId !== PARCEL_SUPPLIER_SELF && !nextPaidBySup) {
          const check = validatePostageInput(rawCost);
          if (!check.ok) {
            showErr(check.error);
            return;
          }
          nextCost = check.value;
        } else if (String(rawCost).trim() !== '') {
          const check = validatePostageInput(rawCost);
          if (!check.ok) {
            showErr(check.error);
            return;
          }
          nextCost = check.value;
        }

        const nextName = String(body.querySelector('#pe-name')?.value || '').trim();
        const nextCity = String(body.querySelector('#pe-city')?.value || '').trim();
        const nextDate = String(body.querySelector('#pe-date')?.value || '').trim();
        const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';

        const needsPendingFlag = Boolean(
          !canPostageAcc &&
          nextSupplierId &&
          nextSupplierId !== PARCEL_SUPPLIER_SELF &&
          !nextPaidBySup &&
          nextCost > 0
        );
        if (canPostageAcc) {
          try {
            accRepo.upsertSupplierPostagePayable(
              {
                parcelId: parcel.id,
                barcode: parcel.barcode,
                supplierId: nextSupplierId,
                amount: nextCost,
                date: nextDate,
                postagePaidBySupplier: nextPaidBySup,
                orderId: parcel.orderId || '',
              },
              { actor: actorName }
            );
          } catch (err) {
            showErr(err?.message || 'خطا در به‌روزرسانی بدهی هزینه ارسال');
            return;
          }
        }

        ctx.store.update((s) => {
          const target = s.parcels.find((p) => p && p.id === parcel.id);
          if (!target) return;
          target.name = nextName || target.name;
          target.city = nextCity;
          target.date = nextDate || target.date;
          target.supplierId = nextSupplierId;
          target.postageCost = nextCost;
          target.postagePaidBySupplier = nextPaidBySup;
          if (!canPostageAcc) {
            target.postagePending = needsPendingFlag;
            if (needsPendingFlag) {
              target.postagePendingAt = Date.now();
              target.postageCreatedBy = actorName;
            }
          }
        }, `ویرایش مرسوله ${parcel.barcode}`);

        showToast(canPostageAcc ? 'مرسوله و سند هزینه ارسال به‌روزرسانی شد.' : 'مرسوله ذخیره شد؛ بدهی هزینه ارسال در صف ثبت حسابداری قرار گرفت.', 'ok');
        close();
        if (typeof onDone === 'function') onDone();
      });
    },
  });
}

function openParcelDeleteModal(ctx, parcelId, onDone) {
  const parcel = (ctx.store.getState().parcels || []).find((p) => p && p.id === parcelId);
  if (!parcel) {
    showToast('مرسوله یافت نشد.', 'warn');
    return;
  }
  const suppliers = getActiveSuppliers();
  const existingPayable = accRepo.getSupplierPostagePayableByBarcode(parcel.barcode);
  openDialog({
    title: '🗑️ حذف مرسوله',
    html: `
      <div class="stack gap-sm">
        <p>آیا از حذف مرسوله زیر مطمئن هستید؟</p>
        <div class="panel small">
          <div><strong>${esc(parcel.name)}</strong> · ${esc(parcel.city || '—')}</div>
          <div class="mono ltr">${esc(parcel.barcode)}</div>
          <div>تأمین‌کننده: <strong>${esc(resolveParcelSupplierLabel(parcel, suppliers))}</strong></div>
          ${existingPayable ? `<div class="warn-text">بدهی هزینه ارسال ثبت‌شده (${esc(formatToman(existingPayable.amount))}) همزمان برگشت داده می‌شود.</div>` : ''}
        </div>
        <div id="pd-err" class="small bad-text" hidden></div>
        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="pd-cancel">انصراف</button>
          <button type="button" class="btn btn-sm btn-danger" id="pd-confirm">حذف قطعی</button>
        </div>
      </div>
    `,
    onMount(body, close) {
      const errEl = body.querySelector('#pd-err');
      body.querySelector('#pd-cancel')?.addEventListener('click', close);
      body.querySelector('#pd-confirm')?.addEventListener('click', () => {
        if (errEl) errEl.hidden = true;
        const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';
        try {
          accRepo.reverseSupplierPostagePayable(
            { parcelId: parcel.id, barcode: parcel.barcode, reason: 'حذف مرسوله' },
            { actor: actorName }
          );
        } catch (err) {
          const msg = err?.message || 'خطا در برگشت بدهی هزینه ارسال';
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = false;
          }
          showToast(msg, 'bad');
          return;
        }
        ctx.store.update((s) => {
          s.parcels = s.parcels.filter((p) => p && p.id !== parcel.id);
        }, `حذف مرسوله ${parcel.barcode}`);
        showToast('مرسوله حذف و بدهی مرتبط (در صورت وجود) برگشت داده شد.', 'ok');
        close();
        if (typeof onDone === 'function') onDone();
      });
    },
  });
}

export function openReceiptImportModal(ctx) {
  const stateSnap = ctx.store.getState();
  const roleSnap = ctx.store.getRoleState();
  const canPostageAcc = canManageAccountingPostage(roleSnap);
  const orders = stateSnap.orders.filter((o) => !o.archived);
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  const allSuppliers = getAllKnownSuppliers(stateSnap);
  const suppliers = allSuppliers.filter((s) => s.active !== false);
  const ordersById = new Map(orders.map((o) => [o.id, o]));
  let stagedRows = [];
  let reviewMode = 'all'; // 'all' | 'one' | 'sus'
  let oneIdx = 0;
  let snapFn = null;
  let susList = [];
  let batchSupplierId = '';
  let batchPaidBySupplier = false;
  let loadedFileName = '';
  const rowSupId = (r) => r?.supplierOverrideId || batchSupplierId || '';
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
      const base = {
        ...r,
        postageRaw: r.postageRaw ?? '',
        postageUnit: r.postageUnit ?? '',
        postageSuggestedCost: r.postageSuggestedCost ?? r.postageCost ?? '',
        postageCost: '',
        postagePaidBySupplier: r.postagePaidBySupplier !== undefined ? Boolean(r.postagePaidBySupplier) : batchPaidBySupplier,
        postageOverride: Boolean(r.postageOverride),
      };
      if (m) {
        return {
          ...base,
          matchedOrderId: m.orderId,
          confidence: m.score,
          matchStatus: m.status,
          matchReason: m.reason,
          delay: m.delay,
          approved: !isSuspiciousRead && m.status === 'shipped',
        };
      }
      return {
        ...base,
        matchStatus: r.matchedOrderId ? 'suspicious' : '',
        matchReason: r.matchedOrderId ? 'تطبیق عمومی نام' : '',
        approved: isSuspiciousRead ? false : r.approved,
      };
    });
  };

  const renderSupplierMismatchHtml = (r) => {
    const effSupId = rowSupId(r);
    if (!effSupId || effSupId === PARCEL_SUPPLIER_SELF || !r.matchedOrderId) return '';
    const ord = ordersById.get(r.matchedOrderId);
    if (!ord || doesSupplierMatchOrder(effSupId, ord, allSuppliers)) return '';
    const lineSups = Array.isArray(ord.lines)
      ? Array.from(new Set(ord.lines.filter((ln) => ln && ln.sourcing !== 'warehouse' && ln.supplier).map((ln) => ln.supplier)))
      : [];
    const ordSup = lineSups.length ? lineSups.join('، ') : (ord.supplier || ord.supplierId || 'نامشخص');
    return `<div class="small warn-text">⚠️ تأمین‌کننده انتخاب‌شده با تأمین‌کننده سفارش (${esc(ordSup)}) متفاوت است.</div>`;
  };

  const renderRowSupplierSelectHtml = (r, idx, isOne = false) => {
    const effSupId = rowSupId(r);
    const idAttr = isOne ? 'id="rcp-one-sup"' : `data-rcp-sup="${idx}"`;
    return `
      <div class="field">
        <label>تأمین‌کننده این ردیف</label>
        <select class="select" ${idAttr}>
          <option value="">(پیش‌فرض فایل)</option>
          <option value="${PARCEL_SUPPLIER_SELF}" ${r.supplierOverrideId === PARCEL_SUPPLIER_SELF ? 'selected' : ''}>ارسال خودمان</option>
          ${suppliers.map((s) => `<option value="${esc(s.id)}" ${r.supplierOverrideId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
        ${effSupId ? `<span class="small muted">مؤثر: ${esc(resolveParcelSupplierLabel({ supplierId: effSupId }, allSuppliers))}</span>` : ''}
      </div>
    `;
  };

  const renderPostageRowControlsHtml = (r, idx, isOne = false) => {
    const idPrefix = isOne ? 'rcp-one' : `rcp-row-${idx}`;
    const effSupId = rowSupId(r);
    const needsUnitConfirm = Boolean(r.postageRaw) && !r.postageUnit;
    const isRialExtracted = Boolean(r.postageRaw) && r.postageUnit === 'rial';
    const needsFill = Boolean(effSupId && effSupId !== PARCEL_SUPPLIER_SELF && !r.postagePaidBySupplier && String(r.postageCost ?? '').trim() === '');
    const hasSuggestion = Boolean(r.postageSuggestedCost) && String(r.postageCost ?? '').trim() === '';
    const sugLabel = isRialExtracted
      ? `پیشنهاد از رسید: ${faNumber(r.postageSuggestedCost)} تومان (از ${esc(r.postageRaw)} ریال ÷ ۱۰)`
      : `پیشنهاد از رسید: ${faNumber(r.postageSuggestedCost)} تومان`;
    return `
      ${renderRowSupplierSelectHtml(r, idx, isOne)}
      <div class="form-grid-2 mt-1">
        <div class="field">
          <label for="${idPrefix}-postage">هزینه ارسال (تومان)${needsFill ? ' *' : ''}</label>
          <input class="input ltr ${needsFill ? 'input-warn' : ''}" id="${idPrefix}-postage" data-rcp-postage="${idx}" inputmode="numeric" placeholder="ورود دستی الزامی (یا ۰)" value="${esc(r.postageCost ?? '')}" />
          ${
            hasSuggestion
              ? `<div class="toolbar gap-xs mt-1">
                   <button type="button" class="btn btn-xs btn-gold" data-rcp-apply-sug="${idx}">اعمال ${sugLabel}</button>
                 </div>`
              : ''
          }
          ${
            needsUnitConfirm
              ? `<div class="toolbar gap-xs mt-1">
                   <span class="small warn-text">عدد استخراج‌شده بدون واحد: ${esc(r.postageRaw)}</span>
                   <button type="button" class="btn btn-xs" data-rcp-unit-toman="${idx}">تومان است</button>
                   <button type="button" class="btn btn-xs" data-rcp-unit-rial="${idx}">ریال ÷ ۱۰</button>
                 </div>`
              : ''
          }
        </div>
        <div class="field">
          <label class="db-check-row mt-2">
            <input type="checkbox" data-rcp-suppaid="${idx}" ${r.postagePaidBySupplier ? 'checked' : ''} />
            <span>هزینه ارسال با خود تأمین‌کننده</span>
          </label>
        </div>
      </div>
    `;
  };

  openDialog({
    title: '📄 ورود و تطبیق هوشمند رسید پستی (PDF / CSV / متن)',
    html: `
      <div class="stack">
        <div class="rcp-hero" id="rcp-hero">
          <label class="rcp-drop" id="rcp-drop">
            <span class="rcp-drop-ic">📄</span>
            <strong>PDF رسید پستی را اینجا بگذار یا انتخاب کن</strong>
            <span class="small muted">هر فایل رسید متعلق به یک تأمین‌کننده است؛ فایل هر تأمین‌کننده را جداگانه وارد کنید · بدون اینترنت خوانده می‌شود</span>
            <input type="file" id="rcp-file" accept=".pdf,.csv,.txt" hidden />
            <span class="btn btn-gold btn-sm">📂 انتخاب فایل</span>
          </label>
          <div class="rcp-steps small muted">یک فایل را انتخاب کن ← تأمین‌کننده را یک‌بار مشخص کن ← هزینه ارسال را بررسی و ثبت کن</div>
          <div id="rcp-summary" class="rcp-summary"></div>
        </div>
        <details class="rcp-text-opt">
          <summary class="small">یا متن رسید را بچسبان (اختیاری)</summary>
          <div class="field">
            <textarea class="textarea" id="rcp-input" rows="4" placeholder="987654321098765432101111 مریم کاظمی اصفهان"></textarea>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="rcp-parse-btn">🔍 تحلیل و تطبیق متن</button>
        </details>
        <div class="form-grid-2">
          <div class="field">
            <label for="rcp-supplier">تأمین‌کننده این رسید (الزامی) *</label>
            <select class="select" id="rcp-supplier" required>
              <option value="">انتخاب کنید (الزامی)...</option>
              <option value="${PARCEL_SUPPLIER_SELF}">ارسال خودمان</option>
              ${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="rcp-carrier">شرکت ارسال این رسید</label>
            <select class="select" id="rcp-carrier">
              ${buildCarrierOptionsHtml('post', ctx.store.getState()?.settings?.carriers)}
            </select>
          </div>
        </div>
        <label class="db-check-row small">
          <input type="checkbox" id="rcp-paid-by-sup" />
          <span>هزینه ارسال با خود تأمین‌کننده (پیش‌فرض کل رسید — قابل تغییر برای هر ردیف)</span>
        </label>
        <div id="rcp-err" class="small bad-text" hidden></div>
        <p class="small muted">تأمین‌کننده پیش‌فرض روی همه ردیف‌ها اعمال می‌شود و برای هر ردیف می‌توان تأمین‌کننده متفاوتی انتخاب کرد. تطبیق دقیق روی تأمین‌کننده‌های مجاز (${esc(eligibleSuppliers.join('، ') || 'تنظیم‌نشده')}) انجام می‌شود.${canPostageAcc ? '' : ' بدهی پستی ثبت‌شده شما در صف تأیید حسابداری ذخیره می‌شود.'}</p>
        <div id="rcp-preview"></div>
      </div>
    `,
    onMount(body, close) {
      const previewEl = body.querySelector('#rcp-preview');
      const rcpCarrierEl = body.querySelector('#rcp-carrier');
      const rcpSupplierEl = body.querySelector('#rcp-supplier');
      const rcpPaidBySupEl = body.querySelector('#rcp-paid-by-sup');
      const rcpErrEl = body.querySelector('#rcp-err');

      const showErr = (msg) => {
        if (rcpErrEl) {
          rcpErrEl.textContent = msg;
          rcpErrEl.hidden = false;
        }
        showToast(msg, 'bad');
      };

      rcpSupplierEl?.addEventListener('change', () => {
        batchSupplierId = rcpSupplierEl.value || '';
        if (rcpErrEl) rcpErrEl.hidden = true;
        renderPreview();
      });

      rcpPaidBySupEl?.addEventListener('change', () => {
        batchPaidBySupplier = Boolean(rcpPaidBySupEl.checked);
        stagedRows.forEach((r) => {
          if (!r.postageOverride) r.postagePaidBySupplier = batchPaidBySupplier;
        });
        renderPreview();
      });

      const commitApproved = () => {
        if (rcpErrEl) rcpErrEl.hidden = true;
        const chosenCarrierId = rcpCarrierEl?.value || 'post';
        const defaultSupId = rcpSupplierEl?.value || '';
        if (!stagedRows.length) {
          showToast('ردیفی برای ثبت نیست.', 'warn');
          return;
        }
        // بررسی تأمین‌کننده مؤثر هر ردیف
        const effectiveSupMap = new Map();
        for (const row of stagedRows) {
          const effSup = row.supplierOverrideId || defaultSupId;
          if (!effSup) {
            showErr(`ابتدا تأمین‌کننده پیش‌فرض فایل یا تأمین‌کننده ردیف بارکد ${row.barcode} را انتخاب کنید.`);
            rcpSupplierEl?.focus();
            return;
          }
          effectiveSupMap.set(row.barcode, effSup);
        }

        // اعتبارسنجی هزینه ارسال برای همه ردیف‌ها بر اساس تأمین‌کننده همان ردیف
        const parsedPostages = new Map();
        for (const row of stagedRows) {
          const effSup = effectiveSupMap.get(row.barcode);
          const isPaidBySup = Boolean(row.postagePaidBySupplier);
          const mustFill = effSup !== PARCEL_SUPPLIER_SELF && !isPaidBySup;
          if (mustFill) {
            const check = validatePostageInput(row.postageCost);
            if (!check.ok) {
              showErr(`بارکد ${row.barcode}: ${check.error}`);
              return;
            }
            parsedPostages.set(row.barcode, check.value);
          } else if (String(row.postageCost ?? '').trim() !== '') {
            const check = validatePostageInput(row.postageCost);
            if (!check.ok) {
              showErr(`بارکد ${row.barcode}: ${check.error}`);
              return;
            }
            parsedPostages.set(row.barcode, check.value);
          } else {
            parsedPostages.set(row.barcode, 0);
          }
        }

        // پیش‌بررسی قفل دوره و تسویه‌نشدن بدهی قبلی (فقط برای مدیر و حسابدار)
        const actorName = ctx.store.getState().settings?.operatorName || 'کاربر';
        if (canPostageAcc) {
          for (const row of stagedRows) {
            const effSup = effectiveSupMap.get(row.barcode);
            const amt = parsedPostages.get(row.barcode) || 0;
            const rowDate = row.date || toJalaliISO();
            const existing = accRepo.getSupplierPostagePayableByBarcode(row.barcode);
            const willCreateOrUpdate = effSup !== PARCEL_SUPPLIER_SELF && !row.postagePaidBySupplier && amt > 0;
            const willReverse = Boolean(existing) && !willCreateOrUpdate;
            if (willCreateOrUpdate || willReverse) {
              try {
                if (willCreateOrUpdate) accRepo.assertPeriodOpen(rowDate);
                if (existing) {
                  accRepo.assertPeriodOpen(existing.date);
                  const changed =
                    willReverse ||
                    existing.supplierId !== effSup ||
                    Math.round(Number(existing.amount || 0)) !== amt ||
                    existing.date !== rowDate;
                  if (changed && accRepo.getPostagePayablePaidAmount(existing.id) > 0) {
                    throw new Error('این ردیف هزینه ارسال قبلاً تسویه شده است.');
                  }
                }
              } catch (err) {
                showErr(`خطای حسابداری برای بارکد ${row.barcode}: ${err?.message || 'دوره بسته یا قفل است'}`);
                return;
              }
            }
          }
        }

        const approved = stagedRows.filter((r) => r.approved);
        const rest = stagedRows.filter((r) => !r.approved);
        const savedParcelsByBarcode = new Map();

        ctx.store.update((s) => {
          const usedBarcodes = new Set(s.orders.map((o) => o.parcel?.barcode || o.barcode).filter(Boolean));
          const upsertParcelObj = (row, isRest) => {
            const effSup = effectiveSupMap.get(row.barcode) || defaultSupId;
            const pCost = parsedPostages.get(row.barcode) || 0;
            const pPaidBySup = Boolean(row.postagePaidBySupplier);
            const isPendingForAcc = Boolean(
              !canPostageAcc && effSup && effSup !== PARCEL_SUPPLIER_SELF && !pPaidBySup && pCost > 0
            );
            const existing = s.parcels.find((p) => p.barcode === row.barcode);
            if (existing) {
              existing.supplierId = effSup;
              existing.postageCost = pCost;
              existing.postagePaidBySupplier = pPaidBySup;
              existing.carrierId = chosenCarrierId;
              if (!canPostageAcc) {
                existing.postagePending = isPendingForAcc;
                if (isPendingForAcc) {
                  existing.postagePendingAt = Date.now();
                  existing.postageCreatedBy = actorName;
                }
              }
              if (!isRest && row.matchedOrderId && !existing.orderId) existing.orderId = row.matchedOrderId;
              savedParcelsByBarcode.set(row.barcode, existing);
              return;
            }
            const nextParcel = {
              id: uid('prc'),
              date: row.date || toJalaliISO(),
              name: row.cleanName || row.name,
              originalName: row.originalName || row.name,
              cleanName: row.cleanName || row.name,
              readStatus: row.readStatus || 'مطمئن',
              city: row.city,
              barcode: row.barcode,
              carrierId: chosenCarrierId,
              supplierId: effSup,
              postageCost: pCost,
              postagePaidBySupplier: pPaidBySup,
              ...(isPendingForAcc ? { postagePending: true, postagePendingAt: Date.now(), postageCreatedBy: actorName } : {}),
              orderId: isRest ? '' : (row.matchedOrderId || ''),
              ...(isRest ? { unclaimed: true } : {}),
              source: 'receipt-import',
              ...(loadedFileName ? { sourceFile: loadedFileName } : {}),
              ...(row.snapUrl ? { snap: row.snapUrl } : {}),
              ...(row.phone ? { phone: row.phone } : {}),
              ...(row.cust ? { cust: row.cust } : {}),
            };
            s.parcels.unshift(nextParcel);
            savedParcelsByBarcode.set(row.barcode, nextParcel);
          };

          for (const row of approved) {
            upsertParcelObj(row, false);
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
          // بقیه‌ی بارکدها (تأییدنشده / بدون تطبیق) هم با تأمین‌کننده و هزینه ارسال ذخیره می‌شوند
          for (const row of rest) {
            if (!row.barcode) continue;
            upsertParcelObj(row, true);
          }
          // بازبررسی سفارش‌های قدیمی ارسال‌نشده با رسیدهای تازه ثبت‌شده
          const extraMatches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
          applyMatch(s.orders, extraMatches);
          for (const m of extraMatches) {
            const prc = s.parcels.find((x) => x.barcode === m.barcode);
            if (prc) prc.orderId = m.orderId;
          }
        }, `ثبت ${approved.length} بارکد از رسید پستی با تطبیق هوشمند (+${rest.length} ذخیره برای بعد)`);

        // ثبت ایدمپوتنت بدهی هزینه ارسال فقط توسط مدیر و حسابدار (بقیه با postagePending همگام می‌شوند)
        const accErrors = [];
        if (canPostageAcc) {
          for (const row of stagedRows) {
            const effSup = effectiveSupMap.get(row.barcode) || defaultSupId;
            const savedPrc = savedParcelsByBarcode.get(row.barcode);
            const amt = parsedPostages.get(row.barcode) || 0;
            try {
              accRepo.upsertSupplierPostagePayable(
                {
                  parcelId: savedPrc?.id || row.id,
                  barcode: row.barcode,
                  supplierId: effSup,
                  amount: amt,
                  date: row.date || toJalaliISO(),
                  postagePaidBySupplier: Boolean(row.postagePaidBySupplier),
                  orderId: savedPrc?.orderId || row.matchedOrderId || '',
                },
                { actor: actorName }
              );
            } catch (err) {
              accErrors.push(`بارکد ${row.barcode}: ${err?.message || 'خطای ثبت بدهی هزینه ارسال'}`);
            }
          }

          // ثبت بارکد روی سفارش‌ها -> بدهی کالای تأمین‌کننده (بدون دوباره‌شماری)
          const latestOrders = ctx.store.getState().orders || [];
          const shippedMatched = latestOrders.filter(
            (o) => o && (o.parcel?.barcode || o.barcode) && (approved.some((r) => r.matchedOrderId === o.id) || o.shipStatus === 'shipped')
          );
          for (const ord of shippedMatched) {
            try {
              accRepo.registerOrderBarcodeDelivery(ord.id, {
                barcode: ord.parcel?.barcode || ord.barcode,
                shippedDate: ord.parcel?.date || toJalaliISO(),
                order: ord,
                actor: actorName,
              });
            } catch (err) {
              accErrors.push(`سفارش #${ord.code || ord.id}: ${err?.message || 'خطای ثبت تحویل بارکد'}`);
            }
          }
        }

        if (accErrors.length) {
          showErr(`خطا در ثبت اسناد حسابداری:\n${accErrors.join(' | ')}`);
          return;
        }
        close();
        showToast(`${faNumber(approved.length)} بارکد ثبت و تطبیق شد${rest.length ? ` و ${faNumber(rest.length)} بارکد دیگر با تأمین‌کننده و هزینه ارسال ذخیره شد` : ''}.`, 'ok');
      };

      const renderPreview = () => {
        if (!stagedRows.length) {
          previewEl.innerHTML = '<p class="small muted">هنوز کد رهگیری ۲۴ رقمی معتبری استخراج نشده است.</p>';
          return;
        }
        const approvedCount = stagedRows.filter((r) => r.approved).length;
        const matchedCount = stagedRows.filter((r) => Boolean(r.matchedOrderId)).length;

        const chosenSupLabel = batchSupplierId
          ? resolveParcelSupplierLabel({ supplierId: batchSupplierId }, suppliers)
          : '';
        const headerBar = `
          <div class="card mb-2">
            <div class="toolbar justify-between">
              <span class="small">${loadedFileName ? `فایل: <strong>${esc(loadedFileName)}</strong> · ` : ''}تأمین‌کننده پیش‌فرض فایل: ${chosenSupLabel ? `<span class="pill pill-gold">${esc(chosenSupLabel)}</span>` : '<span class="pill pill-bad">انتخاب نشده (الزامی مگر ردیف مشخص شود)</span>'}</span>
              <span class="small muted">در صورت نیاز می‌توانید تأمین‌کننده هر ردیف را جداگانه تغییر دهید.</span>
            </div>
          </div>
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
          const rIdx = idxs[oneIdx];
          const r = stagedRows[rIdx];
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
              ${snapFn && (r.matchedOrderId || reviewMode === 'sus') ? `<div class="rcp-snap-box mt-2"><img id="rcp-snap-img" alt="عکس ردیف از PDF" class="rcp-snap" hidden /><span class="small muted inline-busy" id="rcp-snap-wait">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال آماده‌سازی عکس…' })}</span></div><div class="small muted">برای بزرگ‌کردن، روی عکس بزن.</div>` : ''}
              <div class="grid-2 mt-2">
                <div class="field"><label>نام گیرنده (دقیق)</label><input class="input" id="rcp-one-name" value="${esc(r.cleanName || r.name)}" /></div>
                <div class="field"><label>شهر (دقیق)</label><input class="input" id="rcp-one-city" value="${esc(r.city)}" /></div>
              </div>
              <div class="mt-2">
                <strong>${esc(r.cleanName || r.name)} · ${esc(r.city)}</strong>
                ${r.originalName && r.originalName !== (r.cleanName || r.name) ? `<div class="small muted">نام اصلی: ${esc(r.originalName)}</div>` : ''}
                ${r.readStatus === 'مشکوک' && r.readReasons?.length ? `<div class="small muted">⚠️ ${esc(r.readReasons.join(' · '))}</div>` : ''}
                <div class="mono ltr small">${esc(r.barcode)}</div>
                ${renderSupplierMismatchHtml(r)}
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
              ${renderPostageRowControlsHtml(r, rIdx, true)}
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
                      ${renderSupplierMismatchHtml(r)}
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
                  ${renderPostageRowControlsHtml(r, idx, false)}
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
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-sup')?.addEventListener('change', (e) => {
          stagedRows[curRi()].supplierOverrideId = e.target.value || '';
          renderPreview();
        });
        previewEl.querySelectorAll('[data-rcp-sup]').forEach((sel) => {
          sel.addEventListener('change', () => {
            stagedRows[Number(sel.dataset.rcpSup)].supplierOverrideId = sel.value || '';
            renderPreview();
          });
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
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-postage]').forEach((inp) => {
          inp.addEventListener('input', () => {
            stagedRows[Number(inp.dataset.rcpPostage)].postageCost = inp.value;
            if (rcpErrEl) rcpErrEl.hidden = true;
          });
        });
        previewEl.querySelectorAll('[data-rcp-suppaid]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const row = stagedRows[Number(chk.dataset.rcpSuppaid)];
            if (row) {
              row.postagePaidBySupplier = chk.checked;
              row.postageOverride = true;
            }
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-apply-sug]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const row = stagedRows[Number(btn.dataset.rcpApplySug)];
            if (!row || !row.postageSuggestedCost) return;
            row.postageCost = String(row.postageSuggestedCost);
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-unit-toman]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const row = stagedRows[Number(btn.dataset.rcpUnitToman)];
            if (!row || !row.postageRaw) return;
            row.postageUnit = 'toman';
            row.postageCost = String(Math.round(Number(row.postageRaw)));
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-unit-rial]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const row = stagedRows[Number(btn.dataset.rcpUnitRial)];
            if (!row || !row.postageRaw) return;
            row.postageUnit = 'rial';
            row.postageCost = String(Math.round(Number(row.postageRaw) / 10));
            renderPreview();
          });
        });
      };

      const readFiles = async (files) => {
        if (!files.length) return;
        const extraSkipped = files.length > 1;
        const targetFile = files[0];
        loadedFileName = targetFile?.name || '';
        const sumEl = body.querySelector('#rcp-summary');
        if (extraSkipped) {
          showToast('هر فایل رسید متعلق به یک تأمین‌کننده است؛ فقط اولین فایل بارگذاری شد. فایل‌های بعدی را جداگانه وارد کنید.', 'warn');
        }
        const texts = [];
        const snaps = [];
        const extrasAll = {};
        let unknownSum = 0;
        let lostSum = 0;
        const failed = [];
        if (sumEl) sumEl.innerHTML = `<span class="pill pill-gold">در حال خواندن فایل ${esc(loadedFileName)}…</span>`;
        try {
          const r = await extractReceiptFromFile(targetFile);
          if (!r.rawText) {
            failed.push(targetFile.name);
          } else {
            texts.push(r.rawText);
            if (r.snap) snaps.push(r.snap);
            Object.assign(extrasAll, r.extras || {});
            unknownSum += r.unknown || 0;
            lostSum += r.lost || 0;
          }
        } catch (err) {
          failed.push(targetFile.name);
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
        stagedRows = enrichStagedWithSmartMatch(parsePostalReceiptText(rawText, orders)).map((r) => {
          const ex = extrasAll[r.barcode] || {};
          return {
            ...r,
            cust: ex.cust || '',
            phone: ex.phone || '',
            postageRaw: ex.postageRaw ?? r.postageRaw ?? '',
            postageUnit: ex.postageUnit ?? r.postageUnit ?? '',
            postageSuggestedCost: ex.postageCost ?? r.postageSuggestedCost ?? '',
            postageCost: '',
          };
        });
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
