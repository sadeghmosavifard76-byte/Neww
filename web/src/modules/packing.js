/**
 * ماژول «بسته‌بندی و ارسال» (مرحله ۶ + ارتقای فاز ۴: گروه‌های تاشو، اسکن بارکد دوربین و برچسب QR)
 *
 * شامل:
 * - تمام سفارش‌های ارسال‌نشده (حتی روزهای قبل و قدیمی)
 * - گروه‌بندی تاشو (<details class="panel pk-group">) بر اساس تاریخ، مدل محصول، نام مشتری و شهر
 * - فیلتر صف (data-pkfl): همه، بسته‌بندی‌نشده، بسته‌بندی‌شده
 * - اسکن سریع بارکد/QR با دوربین یا بارکدخوان USB + چاپ برچسب QR روی هر بسته
 * - تیک بسته‌بندی (data-pk) قفل‌شده با مجوز w.pack
 */

import { esc, can } from '../core/security.js';
import { faNumber, formatCodeFa, displayJalali, normalizePersian, toJalaliISO } from '../core/jalali.js';
import { ordersMetaRepo, computeOrderDelayDays } from '../core/ordersEngine.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo } from '../core/accountingEngine.js';
import { calculateOrderPaymentStatus, renderPaymentStatusPillsHtml } from '../core/paymentStatus.js';
import { openCameraScannerModal } from '../services/cameraScanner.js';
import { openPrintableQrLabelDialog } from '../services/qrSvg.js';
import { openDialog, showToast, pushOverlayHistory } from '../ui/feedback.js';
import {
  getSavedViewMode,
  renderViewToggleHtml,
  bindViewToggleEvents,
  renderEntityCard,
} from '../ui/listCards.js';
import { extractTrackingCodeFromUrl, guessCarrierByCode } from '../core/carriers.js';
import { buildCarrierOptionsHtml } from '../ui/carrierUi.js';
import { renderSectionAlertsHtml } from '../ui/sectionAlerts.js';

const PACKING_PAGE_SIZE = 50;
let pkBy = 'date'; // 'date' | 'product' | 'name' | 'city'
let pkFl = 'all'; // 'all' | 'todo' | 'packing' | 'done'
let pkQuery = '';
let pkLimit = PACKING_PAGE_SIZE;
let pkSearchTimer = null;
const pkOpen = new Map(); // وضعیت باز/بسته هر گروه
const isMaskedField = (val) => String(val ?? '').trim() === '***';

function openAssignScannedBarcodeModal(ctx, scannedCode, candidates) {
  const customCarriers = ctx.store.getState()?.settings?.carriers || [];
  const defaultCarrier = guessCarrierByCode(scannedCode) || ctx.store.getState()?.settings?.lastCarrierId || 'post';
  openDialog({
    title: `📷 ثبت بارکد اسکن‌شده (${scannedCode})`,
    html: `
      <div class="stack">
        <p class="small muted">بارکد <strong class="mono ltr">${esc(scannedCode)}</strong> در سفارش‌های فعلی پیدا نشد. شرکت ارسال را مشخص کرده و روی یکی از سفارش‌های صف بسته‌بندی بزنید:</p>
        <div class="field">
          <label for="pk-assign-carrier">شرکت ارسال</label>
          <select class="select" id="pk-assign-carrier">
            ${buildCarrierOptionsHtml(defaultCarrier, customCarriers)}
          </select>
        </div>
        <div class="scroll-y-md stack">
          ${
            candidates.length
              ? candidates
                  .slice(0, 30)
                  .map(
                    (o) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>#${formatCodeFa(o.oc || o.code)} · ${esc(o.customerName)}</strong>
                      <div class="small muted">${esc(o.product)} · ${esc(o.city || '—')} · ${displayJalali(o.date)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-assign-ord="${esc(o.id)}">✓ ثبت روی این سفارش</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">سفارش ارسال‌نشده‌ای در صف نیست.</p>'
          }
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelectorAll('[data-assign-ord]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.assignOrd;
          const today = toJalaliISO();
          const actor = ctx.store.getState().settings.operatorName || 'کاربر';
          const carrierId = body.querySelector('#pk-assign-carrier')?.value || defaultCarrier || 'post';
          ctx.store.update((s) => {
            const target = s.orders.find((x) => x.id === id);
            if (!target) return;
            const prevBc = target.parcel?.barcode || target.barcode || '—';
            target.barcode = scannedCode;
            target.carrierId = carrierId;
            target.status = 'shipped';
            target.shipStatus = 'shipped';
            target.delay = computeOrderDelayDays(target.date, today);
            target.match_reason = 'اسکن دوربین در بسته‌بندی';
            target.parcel = {
              receiver: target.customerName,
              city: target.city || '',
              date: today,
              barcode: scannedCode,
              carrierId,
            };
            if (!Array.isArray(target.history)) target.history = [];
            target.history.unshift({
              at: Date.now(),
              date: today,
              by: actor,
              field: 'بارکد (اسکن بسته‌بندی)',
              from: prevBc,
              to: scannedCode,
            });
            target.updatedAt = Date.now();
            if (!s.parcels.some((p) => p.barcode === scannedCode)) {
              s.parcels.unshift({
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                date: today,
                name: target.customerName,
                city: target.city || '',
                barcode: scannedCode,
                carrierId,
                orderId: target.id,
                source: 'packing-scan',
              });
            }
            if (!s.settings) s.settings = {};
            s.settings.lastCarrierId = carrierId;
          }, `ثبت بارکد اسکن‌شده (${scannedCode}) در بسته‌بندی`);
          ordersMetaRepo.setOm(id, { ws: 'sent' });
          const assignedOrd = ctx.store.getState().orders.find((x) => x.id === id);
          if (assignedOrd) {
            import('../core/accountingEngine.js')
              .then(({ accRepo }) => accRepo.registerOrderBarcodeDelivery(assignedOrd.id, { barcode: scannedCode, shippedDate: today, order: assignedOrd, actor }))
              .catch(() => {});
          }
          close();
          showToast('بارکد اسکن‌شده روی سفارش ثبت و وضعیت «ارسال‌شده» شد ✔', 'ok');
        });
      });
    },
  });
}

export function renderPackingView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canPack = can(role, 'w.pack') || can(role, 'packing.update');
  const canPrintLabel = can(role, 'o.print');
  const { enriched } = ordersMetaRepo.getEnrichedOrdersCached(state.orders, state.rev);

  const allUnshipped = [];
  let packedCount = 0;
  let packingCount = 0;
  for (let i = 0; i < enriched.length; i += 1) {
    const o = enriched[i];
    if (!o.archived && o.ws !== 'cancelled' && o.shipStatus !== 'shipped' && o.shipStatus !== 'hist') {
      allUnshipped.push(o);
      if (o.packed) packedCount += 1;
      else if (o.status === 'packing') packingCount += 1;
    }
  }
  allUnshipped.sort((a, b) => {
    const ad = a.date || '';
    const bd = b.date || '';
    return ad < bd ? -1 : ad > bd ? 1 : 0;
  });

  const todoCount = allUnshipped.length - packedCount - packingCount;
  const q = normalizePersian(pkQuery);

  const queue = [];
  for (let i = 0; i < allUnshipped.length; i += 1) {
    const o = allUnshipped[i];
    if (pkFl === 'todo' && (o.packed || o.status === 'packing')) continue;
    if (pkFl === 'packing' && (o.packed || o.status !== 'packing')) continue;
    if (pkFl === 'done' && !o.packed) continue;
    if (q) {
      let hay = o._searchHay;
      if (hay === undefined) {
        const safePhone = isMaskedField(o.phone) ? '' : o.phone || '';
        const safeDispPhone = isMaskedField(o.displayPhone) ? '' : o.displayPhone || '';
        const safeAddr = isMaskedField(o.address) ? '' : o.address || '';
        hay = normalizePersian(
          `${o.oc} ${o.cc} ${o.customerName || ''} ${safePhone} ${safeDispPhone} ${o.city || ''} ${safeAddr} ${o.product || ''} ${o.parcel?.barcode || o.barcode || ''} ${o.seller || ''} ${o.sups.join(' ')} ${o.manualNote?.t || o.notes || ''}`
        );
        o._searchHay = hay;
      }
      if (!hay.includes(q)) continue;
    }
    queue.push(o);
  }

  const visibleQueue = queue.slice(0, pkLimit);
  const groups = new Map();
  for (let i = 0; i < visibleQueue.length; i += 1) {
    const o = visibleQueue[i];
    const detectedCity = o.city || 'شهر نامشخص';
    const key =
      pkBy === 'date'
        ? displayJalali(o.date)
        : pkBy === 'product'
          ? o.product || 'نامشخص'
          : pkBy === 'name'
            ? o.customerName || 'نامشخص'
            : detectedCity;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...o, detectedCity });
  }

  const viewMode = getSavedViewMode('packing', 'c');
  const crmOmMap = crmRepo.getData().om || {};
  const accFinMap = accRepo.getData().orderFin || {};

  const accSnapForAlerts = accRepo.getData();
  const payOptsAlert = {
    platformConfigs: accSnapForAlerts.platformConfigs || null,
    settings: accSnapForAlerts.settings || null,
  };
  let delayedPackCnt = 0;
  let unpaidPackCnt = 0;
  let missingAddrCnt = 0;
  for (let i = 0; i < allUnshipped.length; i += 1) {
    const o = allUnshipped[i];
    const age = computeOrderDelayDays(o.date);
    if (!o.packed && age !== null && age >= 3) delayedPackCnt += 1;
    const p = calculateOrderPaymentStatus(o, crmOmMap[o.id] || {}, accFinMap[o.id] || null, payOptsAlert);
    if (p.hasRemaining) unpaidPackCnt += 1;
    if (!isMaskedField(o.address) && !String(o.address || '').trim()) missingAddrCnt += 1;
  }
  const pkAlerts = [];
  if (delayedPackCnt > 0) {
    pkAlerts.push({ level: 'bad', text: `${faNumber(delayedPackCnt)} سفارش قدیمی (۳ روز+) در انتظار بسته‌بندی`, attrs: 'data-pk-alert="todo"' });
  }
  if (todoCount > 0) {
    pkAlerts.push({ level: 'warn', text: `${faNumber(todoCount)} سفارش هنوز تیک بسته‌بندی نخورده است`, attrs: 'data-pk-alert="todo"' });
  }
  if (unpaidPackCnt > 0) {
    pkAlerts.push({ level: 'warn', text: `${faNumber(unpaidPackCnt)} سفارش در صف دارای مانده تسویه‌نشده است`, attrs: 'data-pk-alert="all"' });
  }
  if (missingAddrCnt > 0) {
    pkAlerts.push({ level: 'info', text: `${faNumber(missingAddrCnt)} سفارش در صف بدون آدرس کامل است`, attrs: 'data-pk-alert="todo"' });
  }

  root.innerHTML = `
    <div class="ws-link-strip" aria-label="بخش‌های مرتبط با سفارش و ارسال">
      <button type="button" class="ws-link-pill" data-ws-nav="orders">🛍️ سفارش‌ها</button>
      <button type="button" class="ws-link-pill active" data-ws-nav="packing">📦 صف ارسال</button>
      <button type="button" class="ws-link-pill" data-ws-nav="parcels">📮 ارسال و پست</button>
    </div>

    <section class="panel stack pk-head-panel">
      <div class="panel-header">
        <div>
          <h3>📦 صف بسته‌بندی و ارسال (${faNumber(allUnshipped.length)})</h3>
          <p class="muted small">بسته‌بندی‌شده: ${faNumber(packedCount)} · باقی‌مانده: ${faNumber(todoCount)}</p>
        </div>
        <div class="toolbar pk-top-actions">
          <button type="button" class="btn btn-sm btn-primary" id="pk-scan-btn">📷 اسکن بارکد</button>
          <div class="mob-kebab-wrap">
            <button type="button" class="btn btn-sm mob-kebab-btn" id="pk-kebab-btn" aria-label="امکانات بیشتر صف ارسال" aria-expanded="false">⋮</button>
            <div class="mob-kebab-menu" id="pk-kebab-menu">
              ${renderViewToggleHtml('packing', viewMode)}
            </div>
          </div>
        </div>
      </div>

      <div class="chip-bar mob-scroll-chips" role="tablist">
        <button type="button" class="chip ${pkFl === 'all' ? 'active' : ''}" data-pkfl="all">همه (${faNumber(allUnshipped.length)})</button>
        <button type="button" class="chip ${pkFl === 'todo' ? 'active' : ''}" data-pkfl="todo">در انتظار آماده‌سازی (${faNumber(todoCount)})</button>
        <button type="button" class="chip ${pkFl === 'packing' ? 'active' : ''}" data-pkfl="packing">در حال بسته‌بندی (${faNumber(packingCount)})</button>
        <button type="button" class="chip ${pkFl === 'done' ? 'active' : ''}" data-pkfl="done">آماده ارسال (${faNumber(packedCount)})</button>
      </div>

      <div class="toolbar pk-search-row">
        <input type="search" class="input search-grow" id="pk-search" placeholder="جستجو در صف بسته‌بندی (نام، محصول، شهر، کد سفارش)..." value="${esc(pkQuery)}" />
        <div class="chip-bar mob-scroll-chips">
          <button type="button" class="chip ${pkBy === 'date' ? 'active' : ''}" data-pkby="date">📅 تاریخ</button>
          <button type="button" class="chip ${pkBy === 'product' ? 'active' : ''}" data-pkby="product">👞 محصول</button>
          <button type="button" class="chip ${pkBy === 'name' ? 'active' : ''}" data-pkby="name">👤 مشتری</button>
          <button type="button" class="chip ${pkBy === 'city' ? 'active' : ''}" data-pkby="city">🏙️ شهر</button>
        </div>
      </div>
    </section>

    ${renderSectionAlertsHtml(pkAlerts, 'هشدار بسته‌بندی')}

    ${
      !queue.length
        ? `<section class="panel empty-state"><strong>صف بسته‌بندی با این فیلتر خالی است 🎉</strong><span>همه سفارش‌های این صف رسیدگی شده‌اند.</span></section>`
        : Array.from(groups.entries())
            .map(([label, items], idx) => {
              const gKey = `${pkBy}:${label}`;
              const isOpen = Boolean(pkQuery) || (pkOpen.has(gKey) ? pkOpen.get(gKey) : idx === 0);
              return `
          <details class="panel pk-group" data-pkgroup="${esc(gKey)}" ${isOpen ? 'open' : ''}>
            <summary>
              <h3>${esc(label)}</h3>
              <span class="pill pill-warn">${faNumber(items.length)} مورد</span>
            </summary>
            ${
              viewMode === 'c'
                ? `<div class="u-card-grid">
                    ${items
                      .map((o) => {
                        const accSnap = accRepo.getData();
                        const pay = calculateOrderPaymentStatus(o, crmOmMap[o.id] || {}, accFinMap[o.id] || null, {
                          platformConfigs: accSnap.platformConfigs || null,
                          settings: accSnap.settings || null,
                        });
                        const qty = Number(o.qty || o.quantity || 1) || 1;
                        const shortNote = String(o.manualNote?.t || o.notes || '').trim();
                        const addrMasked = isMaskedField(o.address);
                        const stripParts = [
                          !addrMasked ? `<div class="small muted">📮 ${esc(o.address || 'آدرس ثبت نشده')}</div>` : '',
                          shortNote ? `<div class="small pk-note">📝 ${esc(shortNote.slice(0, 120))}</div>` : '',
                        ].filter(Boolean);
                        return renderEntityCard({
                          tone: o.packed ? 'ok' : pay.hasRemaining ? 'bad' : 'warn',
                          classes: o.packed ? 'is-flagged' : '',
                          leadingHtml: `<label class="pk-done-chk"><input type="checkbox" data-pk="${esc(o.id)}" ${o.packed ? 'checked' : ''} ${canPack ? '' : 'disabled'} aria-label="تیک بسته شد سفارش ${formatCodeFa(o.oc || o.code)}" /><span>بسته شد</span></label>`,
                          codeHtml: `<span class="u-code-pill">#${formatCodeFa(o.oc || o.code)}</span>`,
                          titleHtml: esc(o.customerName),
                          statusHtml: `<span class="pill ${o.packed ? 'pill-ok' : o.status === 'packing' ? 'pill-info' : 'pill-warn'}">${o.packed ? 'آماده ارسال ✔' : o.status === 'packing' ? 'در حال بسته‌بندی' : 'در انتظار آماده‌سازی'}</span>`,
                          metaItems: [
                            `<span>📍 ${esc(o.detectedCity)}</span>`,
                            `<span>📅 ${displayJalali(o.date)}</span>`,
                            `<span>تعداد: ${faNumber(qty)}</span>`,
                          ],
                          highlightHtml: `<span>👞 ${esc(o.product)} <span class="small muted">(${esc(o.color || '—')} / ${esc(o.size || '—')})</span></span>`,
                          financeHtml:
                            pay.hasRemaining || pay.status === 'platform_pending'
                              ? `<div class="toolbar gap-xs">${renderPaymentStatusPillsHtml(pay, { compact: false, showWhenSettled: false })}</div>`
                              : '',
                          stripHtml: stripParts.join(''),
                          actionsHtml: `
                            <div class="toolbar gap-xs">
                              <button type="button" class="btn btn-sm btn-gold" data-pk-barcode="${esc(o.id)}">📮 جزئیات / ثبت بارکد</button>
                              ${canPrintLabel && !addrMasked ? `<button type="button" class="btn btn-sm" data-pk-qr="${esc(o.id)}">🖨️ برچسب QR</button>` : ''}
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
                          <th>✓</th>
                          <th>سفارش و مشتری</th>
                          <th class="col-hide-sm">محصول و شهر</th>
                          <th>تسویه</th>
                          <th>عملیات</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${items
                          .map((o) => {
                            const accSnap = accRepo.getData();
                            const pay = calculateOrderPaymentStatus(o, crmOmMap[o.id] || {}, accFinMap[o.id] || null, {
                              platformConfigs: accSnap.platformConfigs || null,
                              settings: accSnap.settings || null,
                            });
                            return `<tr>
                              <td><input type="checkbox" data-pk="${esc(o.id)}" ${o.packed ? 'checked' : ''} ${canPack ? '' : 'disabled'} aria-label="بسته‌بندی" /></td>
                              <td>
                                <strong class="u-code-pill">#${formatCodeFa(o.oc || o.code)}</strong>
                                <strong>${esc(o.customerName)}</strong>
                                <div class="small muted show-sm-only">${esc(o.product)} · ${esc(o.detectedCity)}</div>
                              </td>
                              <td class="col-hide-sm">
                                ${esc(o.product)} (${esc(o.color || '—')} / ${esc(o.size || '—')})
                                <div class="small muted">${esc(o.detectedCity)} · ${displayJalali(o.date)}</div>
                              </td>
                              <td>${renderPaymentStatusPillsHtml(pay, { compact: true, showWhenSettled: true })}</td>
                              <td>
                                <div class="toolbar gap-xs">
                                  <button type="button" class="btn btn-sm btn-gold" data-pk-barcode="${esc(o.id)}">📮 بارکد</button>
                                  ${canPrintLabel && !isMaskedField(o.address) ? `<button type="button" class="btn btn-sm" data-pk-qr="${esc(o.id)}">QR</button>` : ''}
                                </div>
                              </td>
                            </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
            }
          </details>`;
            })
            .join('')
    }

    ${
      queue.length > visibleQueue.length
        ? `<div class="center-row mt-2">
            <button type="button" class="btn btn-soft" id="pk-load-more">
              نمایش بیشتر (${faNumber(queue.length - visibleQueue.length)} مورد باقی‌مانده · نمایش ${faNumber(visibleQueue.length)} از ${faNumber(queue.length)})
            </button>
          </div>`
        : ''
    }
  `;

  root.querySelectorAll('[data-ws-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wsNav;
      if (target && target !== 'packing') ctx.navigate(target);
    });
  });
  root.querySelectorAll('[data-pk-alert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkFl = btn.dataset.pkAlert || 'todo';
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx);
    });
  });
  bindViewToggleEvents(root, 'packing', () => renderPackingView(root, ctx));

  const pkKebabBtn = root.querySelector('#pk-kebab-btn');
  const pkKebabMenu = root.querySelector('#pk-kebab-menu');
  pkKebabBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = pkKebabMenu?.classList.toggle('is-open');
    pkKebabBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
    if (isOpen) pushOverlayHistory('pk-kebab');
  });

  root.querySelector('#pk-scan-btn')?.addEventListener('click', () => {
    openCameraScannerModal({
      title: '📷 اسکن بارکد مرسوله یا QR سفارش در بسته‌بندی',
      onDetected: (rawCode) => {
        const cleanCode = extractTrackingCodeFromUrl(rawCode);
        const ordCode = cleanCode.replace(/^EMP-ORD-/i, '').trim();
        const enrichedAll = ctx.store.getState().orders.map((o) => ordersMetaRepo.enrichOrder(o));
        const matched = enrichedAll.find(
          (o) =>
            String(o.oc || o.code) === ordCode ||
            String(o.parcel?.barcode || o.barcode || '') === cleanCode
        );
        if (matched) {
          showToast(`سفارش #${formatCodeFa(matched.oc || matched.code)} (${matched.customerName}) پیدا شد ✔`, 'ok');
          ctx.actions.openOrderDetail(matched.id);
        } else {
          openAssignScannedBarcodeModal(ctx, cleanCode, allUnshipped);
        }
      },
    });
  });

  root.querySelectorAll('.pk-group').forEach((group) => {
    group.addEventListener('toggle', () => {
      pkOpen.set(group.dataset.pkgroup, group.open);
    });
  });

  root.querySelectorAll('[data-pkby]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkBy = btn.dataset.pkby;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx);
    });
  });

  root.querySelectorAll('[data-pkfl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkFl = btn.dataset.pkfl;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx);
    });
  });

  root.querySelector('#pk-load-more')?.addEventListener('click', () => {
    pkLimit += PACKING_PAGE_SIZE;
    renderPackingView(root, ctx);
  });

  root.querySelector('#pk-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(pkSearchTimer);
    pkSearchTimer = setTimeout(() => {
      pkQuery = val;
      pkLimit = PACKING_PAGE_SIZE;
      renderPackingView(root, ctx);
      const next = root.querySelector('#pk-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, 250);
  });

  root.querySelectorAll('[data-pk]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (!canPack) {
        showToast('مجوز تیک بسته‌بندی (w.pack) برای نقش شما فعال نیست.', 'warn');
        chk.checked = !chk.checked;
        return;
      }
      const id = chk.dataset.pk;
      const isNowPacked = ordersMetaRepo.togglePacked(id);
      ordersMetaRepo.setOm(id, { ws: isNowPacked ? 'transit' : 'review' });
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) {
          target.status = isNowPacked ? 'packing' : 'pending';
          target.updatedAt = Date.now();
        }
      }, isNowPacked ? 'تیک بسته‌بندی سفارش' : 'برداشتن تیک بسته‌بندی سفارش');
      showToast(isNowPacked ? 'سفارش بسته‌بندی‌شده ثبت شد ✔' : 'تیک بسته‌بندی برداشته شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-pk-barcode]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.pkBarcode));
  });

  root.querySelectorAll('[data-pk-qr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = queue.find((x) => x.id === btn.dataset.pkQr);
      if (ord) openPrintableQrLabelDialog(ord, ctx.store.getState()?.settings?.carriers || []);
    });
  });
}
