/**
 * ماژول «سفارش‌ها» (مدیریت کامل سفارش، فیلترهای پیشرفته، بارکد ۲۴ رقمی،
 * مرکز پیام، صف اطلاع‌رسانی بارکد، سفارش‌های لینک و بایگانی بدون حذف دائمی)
 */

import { esc, safeUrl, cleanText, uid, hasPermission } from '../core/security.js';
import {
  faNumber,
  formatToman,
  parseAmount,
  normalizePhone,
  normalizePersian,
  displayJalali,
  toJalaliISO,
  validateIranPostBarcode,
} from '../core/jalali.js';
import { ORDER_STATUSES, PAYMENT_METHODS } from '../core/store.js';
import { exportOrdersToCsv } from '../services/importExport.js';
import {
  readSpreadsheetFile,
  mapRowsToDraftOrders,
  downloadSampleOrdersTemplate,
} from '../services/xlsxService.js';
import {
  getOrderPhotos,
  addOrderPhoto,
  deleteOrderPhoto,
  daysUntilPhotoExpiry,
  listPromoPhotos,
  copyDataUrlImageToClipboard,
} from '../services/photoStore.js';
import { MESSENGERS, renderTemplate, buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { attachJalaliPickers, attachTomanFormatter, playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';

const filters = {
  query: '',
  status: '',
  seller: '',
  supplier: '',
  payment: '',
  dateFrom: '',
  dateTo: '',
  onlyFlagged: false,
  onlyIncomplete: false,
  showArchived: false,
  viewMode: 'cards', // 'cards' | 'table'
  showAdvanced: false,
};

function isOrderIncomplete(order) {
  return !order.phone || !order.city || !order.address || !order.product || !order.amount;
}

function getFilteredOrders(state) {
  const q = normalizePersian(filters.query);
  return state.orders
    .filter((o) => Boolean(o.archived) === filters.showArchived)
    .filter((o) => (!filters.status ? true : o.status === filters.status))
    .filter((o) => (!filters.seller ? true : o.seller === filters.seller))
    .filter((o) => (!filters.supplier ? true : o.supplier === filters.supplier))
    .filter((o) => (!filters.payment ? true : o.paymentMethod === filters.payment))
    .filter((o) => (!filters.onlyFlagged ? true : Boolean(o.flagged)))
    .filter((o) => (!filters.onlyIncomplete ? true : isOrderIncomplete(o)))
    .filter((o) => (!filters.dateFrom ? true : (o.date || '') >= filters.dateFrom))
    .filter((o) => (!filters.dateTo ? true : (o.date || '') <= filters.dateTo))
    .filter((o) => {
      if (!q) return true;
      const hay = normalizePersian(
        `${o.code} ${o.customerName} ${o.phone} ${o.city} ${o.product} ${o.barcode} ${o.seller} ${o.notes}`
      );
      return hay.includes(q);
    })
    .sort((a, b) => (b.code || 0) - (a.code || 0));
}

export function renderOrdersView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canCreate = hasPermission(role, 'orders.create');
  const canEdit = hasPermission(role, 'orders.edit');
  const list = getFilteredOrders(state);
  const activeOrders = state.orders.filter((o) => !o.archived);

  root.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>🛍️ مدیریت سفارش‌ها (${faNumber(list.length)} مورد)</h3>
          <p class="muted small">جمع فروش این نمایش: ${formatToman(list.reduce((s, o) => s + (o.amount || 0), 0))}</p>
        </div>
        <div class="toolbar">
          ${canCreate ? '<button type="button" class="btn btn-primary btn-sm" id="ord-add-btn">＋ سفارش دستی</button>' : ''}
          ${canCreate ? '<button type="button" class="btn btn-gold btn-sm" id="ord-import-xlsx-btn">📥 ورود از اکسل</button>' : ''}
          <button type="button" class="btn btn-sm" id="ord-bulk-msg-btn">💬 ارسال انبوه</button>
          <button type="button" class="btn btn-sm" id="ord-barcode-queue-btn">📲 صف پیامک بارکد</button>
          <button type="button" class="btn btn-sm" id="ord-export-csv-btn">📊 خروجی اکسل</button>
          <button type="button" class="btn btn-sm" id="ord-toggle-view-btn">
            ${filters.viewMode === 'cards' ? '☰ نمای جدولی' : '▦ نمای کارتی'}
          </button>
        </div>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="ord-search"
          placeholder="جستجو با نام، موبایل، کد سفارش، شهر، محصول یا بارکد..."
          value="${esc(filters.query)}"
        />
        <button type="button" class="btn btn-sm ${filters.showAdvanced ? 'btn-primary' : ''}" id="ord-adv-btn">
          فیلتر پیشرفته
        </button>
        <button type="button" class="btn btn-sm ${filters.onlyFlagged ? 'btn-gold' : ''}" id="ord-flag-btn">
          ★ نشان‌شده‌ها
        </button>
        <button type="button" class="btn btn-sm ${filters.onlyIncomplete ? 'btn-danger' : ''}" id="ord-inc-btn">
          ⚠️ ناقص‌ها
        </button>
        <button type="button" class="btn btn-sm ${filters.showArchived ? 'btn-primary' : ''}" id="ord-arch-btn">
          🗄️ بایگانی
        </button>
      </div>

      <div class="chip-bar" id="ord-status-chips">
        <button type="button" class="chip ${!filters.status ? 'active' : ''}" data-st="">
          همه (${faNumber(activeOrders.length)})
        </button>
        ${Object.entries(ORDER_STATUSES)
          .map(([key, meta]) => {
            const count = activeOrders.filter((o) => o.status === key).length;
            return `<button type="button" class="chip ${filters.status === key ? 'active' : ''}" data-st="${esc(key)}">
              ${esc(meta.label)} (${faNumber(count)})
            </button>`;
          })
          .join('')}
      </div>

      ${
        filters.showAdvanced
          ? `<div class="filter-grid">
              <div class="field">
                <label for="f-seller">فروشنده</label>
                <select class="select" id="f-seller">
                  <option value="">همه فروشندگان</option>
                  ${state.lists.sellers
                    .map((s) => `<option value="${esc(s)}" ${filters.seller === s ? 'selected' : ''}>${esc(s)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-supplier">تأمین‌کننده</label>
                <select class="select" id="f-supplier">
                  <option value="">همه تأمین‌کنندگان</option>
                  ${state.lists.suppliers
                    .map((s) => `<option value="${esc(s)}" ${filters.supplier === s ? 'selected' : ''}>${esc(s)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-payment">روش پرداخت</label>
                <select class="select" id="f-payment">
                  <option value="">همه روش‌ها</option>
                  ${Object.entries(PAYMENT_METHODS)
                    .map(([k, lbl]) => `<option value="${esc(k)}" ${filters.payment === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-from">از تاریخ (شمسی)</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="f-from" placeholder="1405/01/01" value="${esc(filters.dateFrom)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="f-from" aria-label="انتخاب تاریخ شروع">📅</button>
                </div>
              </div>
              <div class="field">
                <label for="f-to">تا تاریخ (شمسی)</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="f-to" placeholder="1405/12/29" value="${esc(filters.dateTo)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="f-to" aria-label="انتخاب تاریخ پایان">📅</button>
                </div>
              </div>
            </div>`
          : ''
      }
    </section>

    <section id="ord-list-area">
      ${
        !list.length
          ? `<div class="panel empty-state">
               <strong>سفارشی با این فیلتر پیدا نشد.</strong>
               <span class="small">فیلترها را پاک کنید یا یک سفارش جدید ثبت نمایید.</span>
             </div>`
          : filters.viewMode === 'cards'
            ? `<div class="card-grid">${list.map((o) => renderOrderCard(o, canEdit)).join('')}</div>`
            : renderOrdersTable(list, canEdit)
      }
    </section>
  `;

  // Bind toolbar events
  root.querySelector('#ord-add-btn')?.addEventListener('click', () => openOrderFormModal(ctx));
  root.querySelector('#ord-import-xlsx-btn')?.addEventListener('click', () => openExcelImportModal(ctx));
  root.querySelector('#ord-bulk-msg-btn')?.addEventListener('click', () => ctx.actions.openBulkMessaging?.());
  root.querySelector('#ord-barcode-queue-btn')?.addEventListener('click', () => openBarcodeQueueModal(ctx));
  root.querySelector('#ord-export-csv-btn')?.addEventListener('click', () => {
    exportOrdersToCsv(list);
    showToast('فایل CSV ایمن با کدگذاری UTF-8 دانلود شد.', 'ok');
  });
  attachJalaliPickers(root);
  root.querySelector('#ord-toggle-view-btn')?.addEventListener('click', () => {
    filters.viewMode = filters.viewMode === 'cards' ? 'table' : 'cards';
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-adv-btn')?.addEventListener('click', () => {
    filters.showAdvanced = !filters.showAdvanced;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-flag-btn')?.addEventListener('click', () => {
    filters.onlyFlagged = !filters.onlyFlagged;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-inc-btn')?.addEventListener('click', () => {
    filters.onlyIncomplete = !filters.onlyIncomplete;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-arch-btn')?.addEventListener('click', () => {
    filters.showArchived = !filters.showArchived;
    renderOrdersView(root, ctx);
  });

  const searchInput = root.querySelector('#ord-search');
  searchInput?.addEventListener('input', (e) => {
    filters.query = e.target.value;
    renderOrdersView(root, ctx);
    const next = root.querySelector('#ord-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  root.querySelectorAll('#ord-status-chips [data-st]').forEach((chip) => {
    chip.addEventListener('click', () => {
      filters.status = chip.dataset.st;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#f-seller')?.addEventListener('change', (e) => {
    filters.seller = e.target.value;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#f-supplier')?.addEventListener('change', (e) => {
    filters.supplier = e.target.value;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#f-payment')?.addEventListener('change', (e) => {
    filters.payment = e.target.value;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#f-from')?.addEventListener('change', (e) => {
    filters.dateFrom = e.target.value.trim();
    renderOrdersView(root, ctx);
  });
  root.querySelector('#f-to')?.addEventListener('change', (e) => {
    filters.dateTo = e.target.value.trim();
    renderOrdersView(root, ctx);
  });

  // Event delegation for order cards/rows
  root.querySelector('#ord-list-area')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ord-act]');
    if (!btn) return;
    const action = btn.dataset.ordAct;
    const id = btn.dataset.id;
    const order = ctx.store.getState().orders.find((o) => o.id === id);
    if (!order) return;

    if (action === 'detail') openOrderDetailModal(ctx, order.id);
    else if (action === 'edit') openOrderFormModal(ctx, order.id);
    else if (action === 'message') openMessageCenterModal(ctx, { order });
    else if (action === 'flag') {
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) target.flagged = !target.flagged;
      });
    } else if (action === 'archive') {
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) target.archived = !target.archived;
      }, order.archived ? `بازگردانی سفارش #${order.code} از بایگانی` : `بایگانی سفارش #${order.code}`);
      showToast(order.archived ? 'سفارش از بایگانی بازگردانی شد.' : 'سفارش به بایگانی منتقل شد (حذف دائمی نداریم).', 'ok');
    }
  });
}

function renderOrderCard(o, canEdit) {
  const st = ORDER_STATUSES[o.status] || { label: o.status, tone: 'muted' };
  const remaining = Math.max(0, (o.amount || 0) - (o.deposit || 0));
  return `
    <article class="order-card ${o.flagged ? 'flagged' : ''}">
      <div class="order-card-top">
        <div>
          <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
          <div class="small muted">${esc(o.city)} · ${displayJalali(o.date)} · فروشنده: ${esc(o.seller || '—')}</div>
        </div>
        <span class="pill pill-${esc(st.tone)}">${esc(st.label)}</span>
      </div>

      <div class="order-meta">
        <span><strong>محصول:</strong> ${esc(o.product)}</span>
        <span><strong>مشخصات:</strong> ${esc(o.color || '—')} / ${esc(o.size || '—')}</span>
        <span><strong>مبلغ:</strong> ${formatToman(o.amount)}</span>
        <span><strong>${remaining > 0 ? 'مانده تسویه:' : 'پرداخت:'}</strong> ${remaining > 0 ? formatToman(remaining) : esc(PAYMENT_METHODS[o.paymentMethod] || 'تسویه')}</span>
      </div>

      ${
        o.barcode
          ? `<div class="toolbar small">
               <span class="pill pill-ok mono ltr">${esc(o.barcode)}</span>
               <a href="${safeUrl(`https://tracking.post.ir/?id=${encodeURIComponent(o.barcode)}`)}" target="_blank" rel="noopener noreferrer">پیگیری پست ↗</a>
             </div>`
          : ''
      }

      <div class="order-actions">
        <button type="button" class="btn btn-sm btn-primary" data-ord-act="detail" data-id="${esc(o.id)}">جزئیات / بارکد</button>
        <button type="button" class="btn btn-sm" data-ord-act="message" data-id="${esc(o.id)}">💬 پیام</button>
        ${canEdit ? `<button type="button" class="btn btn-sm" data-ord-act="edit" data-id="${esc(o.id)}">ویرایش</button>` : ''}
        <button type="button" class="btn btn-sm" data-ord-act="flag" data-id="${esc(o.id)}" title="نشان‌گذاری">${o.flagged ? '★' : '☆'}</button>
        ${canEdit ? `<button type="button" class="btn btn-sm" data-ord-act="archive" data-id="${esc(o.id)}">${o.archived ? '↩ بازگردانی' : '🗄️ بایگانی'}</button>` : ''}
      </div>
    </article>
  `;
}

function renderOrdersTable(list, canEdit) {
  return `
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>کد</th>
              <th>مشتری</th>
              <th>محصول</th>
              <th>مبلغ</th>
              <th>وضعیت</th>
              <th>بارکد پست</th>
              <th>عملیات</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map((o) => {
                const st = ORDER_STATUSES[o.status] || { label: o.status, tone: 'muted' };
                return `<tr>
                  <td><strong>#${faNumber(o.code)}</strong><div class="small muted">${displayJalali(o.date)}</div></td>
                  <td>${esc(o.customerName)}<div class="small muted ltr">${esc(o.phone)}</div></td>
                  <td>${esc(o.product)}<div class="small muted">${esc(o.color)} · ${esc(o.size)}</div></td>
                  <td>${formatToman(o.amount)}</td>
                  <td><span class="pill pill-${esc(st.tone)}">${esc(st.label)}</span></td>
                  <td class="mono small ltr">${esc(o.barcode || '—')}</td>
                  <td>
                    <div class="toolbar">
                      <button type="button" class="btn btn-sm btn-primary" data-ord-act="detail" data-id="${esc(o.id)}">جزئیات</button>
                      ${canEdit ? `<button type="button" class="btn btn-sm" data-ord-act="edit" data-id="${esc(o.id)}">ویرایش</button>` : ''}
                    </div>
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export function openOrderFormModal(ctx, editId = null) {
  const state = ctx.store.getState();
  const existing = editId ? state.orders.find((o) => o.id === editId) : null;
  const o = existing || {
    date: toJalaliISO(),
    customerName: '',
    phone: '',
    city: '',
    address: '',
    product: '',
    color: state.lists.colors[0] || '',
    size: state.lists.sizes[4] || '',
    amount: '',
    deposit: '',
    paymentMethod: 'card',
    seller: state.lists.sellers[0] || '',
    supplier: state.lists.suppliers[0] || '',
    status: 'pending',
    barcode: '',
    notes: '',
    accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0 },
  };

  openDialog({
    title: existing ? `ویرایش سفارش #${faNumber(existing.code)}` : 'ثبت سفارش جدید',
    html: `
      <form id="order-form" class="view-container gap-md">
        <div class="form-grid-2">
          <div class="field">
            <label for="of-name">نام مشتری *</label>
            <input class="input" id="of-name" required value="${esc(o.customerName)}" />
          </div>
          <div class="field">
            <label for="of-phone">شماره موبایل *</label>
            <input class="input ltr" id="of-phone" required placeholder="0912..." value="${esc(o.phone)}" />
          </div>
          <div class="field">
            <label for="of-city">شهر</label>
            <input class="input" id="of-city" value="${esc(o.city)}" />
          </div>
          <div class="field">
            <label for="of-date">تاریخ شمسی</label>
            <div class="toolbar">
              <input class="input ltr flex-1" id="of-date" value="${esc(o.date)}" />
              <button type="button" class="btn btn-sm" data-jalali-trigger="of-date" aria-label="تقویم شمسی">📅</button>
            </div>
          </div>
        </div>

        <div class="field">
          <label for="of-address">آدرس پستی کامل</label>
          <input class="input" id="of-address" value="${esc(o.address)}" />
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="of-product">نام محصول *</label>
            <input class="input" id="of-product" required value="${esc(o.product)}" />
          </div>
          <div class="field">
            <label for="of-status">وضعیت سفارش</label>
            <select class="select" id="of-status">
              ${Object.entries(ORDER_STATUSES)
                .map(([k, m]) => `<option value="${esc(k)}" ${o.status === k ? 'selected' : ''}>${esc(m.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-color">رنگ</label>
            <select class="select" id="of-color">
              ${state.lists.colors
                .map((c) => `<option value="${esc(c)}" ${o.color === c ? 'selected' : ''}>${esc(c)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-size">سایز</label>
            <select class="select" id="of-size">
              ${state.lists.sizes
                .map((sz) => `<option value="${esc(sz)}" ${o.size === sz ? 'selected' : ''}>${esc(sz)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-amount">مبلغ کل (تومان) *</label>
            <input class="input ltr" id="of-amount" data-toman-input inputmode="numeric" required value="${esc(o.amount)}" />
          </div>
          <div class="field">
            <label for="of-deposit">مبلغ دریافتی / بیعانه (تومان)</label>
            <input class="input ltr" id="of-deposit" data-toman-input inputmode="numeric" value="${esc(o.deposit)}" />
          </div>
          <div class="field">
            <label for="of-payment">روش پرداخت</label>
            <select class="select" id="of-payment">
              ${Object.entries(PAYMENT_METHODS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${o.paymentMethod === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-seller">فروشنده</label>
            <select class="select" id="of-seller">
              ${state.lists.sellers
                .map((s) => `<option value="${esc(s)}" ${o.seller === s ? 'selected' : ''}>${esc(s)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-supplier">تأمین‌کننده</label>
            <select class="select" id="of-supplier">
              ${state.lists.suppliers
                .map((s) => `<option value="${esc(s)}" ${o.supplier === s ? 'selected' : ''}>${esc(s)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-buycost">قیمت تمام‌شده خرید کالا (حسابداری)</label>
            <input class="input ltr" id="of-buycost" data-toman-input inputmode="numeric" value="${esc(o.accounting?.buyCost ?? 0)}" />
          </div>
        </div>

        <div class="field">
          <label for="of-barcode">کد رهگیری ۲۴ رقمی پست (اختیاری)</label>
          <input class="input ltr mono" id="of-barcode" maxlength="24" value="${esc(o.barcode || '')}" />
        </div>

        <div class="field">
          <label for="of-notes">یادداشت پیگیری</label>
          <textarea class="textarea" id="of-notes">${esc(o.notes || '')}</textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="of-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">${existing ? 'ذخیره تغییرات' : 'ثبت سفارش'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);
      body.querySelector('#of-cancel')?.addEventListener('click', close);
      body.querySelector('#order-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const barcodeRaw = body.querySelector('#of-barcode').value.trim();
        if (barcodeRaw) {
          const check = validateIranPostBarcode(barcodeRaw);
          if (!check.valid) {
            showToast(check.reason, 'bad');
            return;
          }
        }
        const amount = parseAmount(body.querySelector('#of-amount').value);
        const depositInput = body.querySelector('#of-deposit').value.trim();
        const deposit = depositInput === '' ? amount : parseAmount(depositInput);

        const payload = {
          date: cleanText(body.querySelector('#of-date').value, 20) || toJalaliISO(),
          customerName: cleanText(body.querySelector('#of-name').value, 80),
          phone: normalizePhone(body.querySelector('#of-phone').value),
          city: cleanText(body.querySelector('#of-city').value, 50),
          address: cleanText(body.querySelector('#of-address').value, 220),
          product: cleanText(body.querySelector('#of-product').value, 120),
          color: cleanText(body.querySelector('#of-color').value, 40),
          size: cleanText(body.querySelector('#of-size').value, 24),
          amount,
          deposit,
          paymentMethod: body.querySelector('#of-payment').value,
          seller: body.querySelector('#of-seller').value,
          supplier: body.querySelector('#of-supplier').value,
          status: body.querySelector('#of-status').value,
          barcode: barcodeRaw ? validateIranPostBarcode(barcodeRaw).normalized : '',
          notes: cleanText(body.querySelector('#of-notes').value, 400),
          accounting: {
            buyCost: parseAmount(body.querySelector('#of-buycost').value),
            shipCost: o.accounting?.shipCost ?? 85000,
            packCost: o.accounting?.packCost ?? 45000,
            otherCost: o.accounting?.otherCost ?? 0,
          },
        };

        ctx.store.update((s) => {
          if (existing) {
            const target = s.orders.find((x) => x.id === existing.id);
            if (target) {
              Object.assign(target, payload, { updatedAt: Date.now() });
              ctx.store.ensureCustomerForOrder(target);
            }
          } else {
            const created = {
              id: uid('ord'),
              code: ctx.store.nextOrderCode(),
              ...payload,
              barcodeNotified: false,
              flagged: false,
              archived: false,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            s.orders.unshift(created);
            ctx.store.ensureCustomerForOrder(created);
          }
        }, existing ? `ویرایش سفارش #${existing.code}` : `ثبت سفارش جدید برای ${payload.customerName}`);

        close();
        if (!existing && ctx.store.getState().settings.alerts?.sound !== false) {
          playNotificationChime('order');
        }
        showToast(existing ? 'تغییرات سفارش ذخیره شد.' : 'سفارش جدید با موفقیت ثبت شد.', 'ok');
      });
    },
  });
}

export function openOrderDetailModal(ctx, orderId) {
  const order = ctx.store.getState().orders.find((o) => o.id === orderId);
  if (!order) return;
  const st = ORDER_STATUSES[order.status] || { label: order.status, tone: 'muted' };

  openDialog({
    title: `سفارش #${faNumber(order.code)} · ${order.customerName}`,
    html: `
      <div class="toolbar justify-between">
        <span class="pill pill-${esc(st.tone)}">${esc(st.label)}</span>
        <span class="small muted">${displayJalali(order.date)} · فروشنده: ${esc(order.seller)}</span>
      </div>

      <div class="order-meta">
        <span><strong>موبایل:</strong> <span class="ltr">${esc(order.phone)}</span></span>
        <span><strong>شهر:</strong> ${esc(order.city)}</span>
        <span><strong>محصول:</strong> ${esc(order.product)}</span>
        <span><strong>رنگ / سایز:</strong> ${esc(order.color)} / ${esc(order.size)}</span>
        <span><strong>مبلغ کل:</strong> ${formatToman(order.amount)}</span>
        <span><strong>دریافتی:</strong> ${formatToman(order.deposit)}</span>
      </div>

      <div class="field">
        <label>آدرس پستی</label>
        <div class="small">${esc(order.address || 'ثبت نشده')}</div>
      </div>

      <div class="panel pad-sm">
        <div class="field">
          <label for="od-barcode">ثبت یا ویرایش بارکد ۲۴ رقمی پست</label>
          <div class="toolbar">
            <input class="input ltr mono flex-1" id="od-barcode" maxlength="24" placeholder="۲۴ رقم کد رهگیری پست" value="${esc(order.barcode || '')}" />
            <button type="button" class="btn btn-primary btn-sm" id="od-save-barcode">ذخیره و ارسال‌شده</button>
          </div>
        </div>
        ${
          order.barcode
            ? `<div class="toolbar">
                 <a class="btn btn-sm" href="${safeUrl(`https://tracking.post.ir/?id=${encodeURIComponent(order.barcode)}`)}" target="_blank" rel="noopener noreferrer">🌐 استعلام در سایت پست</a>
                 <button type="button" class="btn btn-sm" id="od-copy-barcode">📋 کپی بارکد</button>
                 <button type="button" class="btn btn-sm btn-gold" id="od-send-barcode">💬 ارسال بارکد به مشتری</button>
               </div>`
            : ''
        }
      </div>

      <div class="panel pad-sm">
        <div class="toolbar justify-between mb-2">
          <strong>📷 گالری عکس‌های سفارش (حداکثر ۸ عکس · نگهداری خودکار ۹۰ روزه)</strong>
          <label class="btn btn-sm">
            ＋ افزودن عکس
            <input type="file" id="od-photo-input" accept="image/*" hidden />
          </label>
        </div>
        <div id="od-photos-area"><p class="muted small">در حال بارگذاری عکس‌ها...</p></div>
      </div>

      <div class="toolbar">
        <button type="button" class="btn btn-sm btn-gold" id="od-customer-profile">👤 پروفایل مشتری</button>
        ${hasPermission(ctx.store.getRoleState(), 'accounting.view') ? '<button type="button" class="btn btn-sm btn-primary" id="od-acc-edit">🧮 اعداد حسابداری</button>' : ''}
        <a class="btn btn-sm" href="${safeUrl(`tel:${order.phone}`)}">📞 تماس مستقیم</a>
        <button type="button" class="btn btn-sm" id="od-msg-center">💬 مرکز پیام</button>
        <button type="button" class="btn btn-sm" id="od-edit">✏️ ویرایش کامل</button>
      </div>
    `,
    onMount(body, close) {
      const photosArea = body.querySelector('#od-photos-area');
      const loadPhotos = async () => {
        if (!photosArea) return;
        const photos = await getOrderPhotos(orderId);
        if (!photos.length) {
          photosArea.innerHTML = '<p class="muted small">هنوز عکسی برای این سفارش ثبت نشده است (فشرده‌سازی خودکار روی دستگاه).</p>';
          return;
        }
        photosArea.innerHTML = `<div class="photo-grid">
          ${photos
            .map(
              (p) => `
            <div class="photo-thumb">
              <img src="${esc(p.dataUrl)}" alt="عکس سفارش" data-view-photo="${esc(p.id)}" />
              <div class="photo-thumb-bar">
                <span class="small muted">${faNumber(daysUntilPhotoExpiry(p.createdAt))} روز</span>
                <button type="button" class="btn btn-sm btn-danger" data-del-photo="${esc(p.id)}" aria-label="حذف عکس">✕</button>
              </div>
            </div>`
            )
            .join('')}
        </div>`;

        photosArea.querySelectorAll('[data-view-photo]').forEach((img) => {
          img.addEventListener('click', () => {
            const found = photos.find((x) => x.id === img.dataset.viewPhoto);
            if (!found) return;
            const lb = document.createElement('dialog');
            lb.className = 'app-dialog lightbox-dialog';
            lb.innerHTML = `
              <div class="dialog-header">
                <h2>نمای کامل عکس سفارش #${faNumber(order.code)}</h2>
                <button type="button" class="icon-btn" data-lb-close aria-label="بستن">✕</button>
              </div>
              <div class="dialog-body">
                <img src="${esc(found.dataUrl)}" alt="نمای کامل عکس سفارش" class="lightbox-img" />
              </div>
            `;
            lb.querySelector('[data-lb-close]')?.addEventListener('click', () => lb.close());
            lb.addEventListener('click', (ev) => {
              if (ev.target === lb) lb.close();
            });
            lb.addEventListener('close', () => lb.remove());
            document.body.appendChild(lb);
            lb.showModal();
          });
        });

        photosArea.querySelectorAll('[data-del-photo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await deleteOrderPhoto(btn.dataset.delPhoto);
            showToast('عکس از گالری سفارش حذف شد.', 'ok');
            loadPhotos();
          });
        });
      };

      loadPhotos();

      body.querySelector('#od-photo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          await addOrderPhoto(orderId, file);
          showToast('عکس با کیفیت بهینه فشرده و ذخیره شد.', 'ok');
          loadPhotos();
        } catch (err) {
          showToast(err.message || 'خطا در ثبت عکس', 'bad');
        }
        e.target.value = '';
      });
      body.querySelector('#od-save-barcode')?.addEventListener('click', () => {
        const raw = body.querySelector('#od-barcode').value.trim();
        const check = validateIranPostBarcode(raw);
        if (!check.valid) {
          showToast(check.reason, 'bad');
          return;
        }
        ctx.store.update((s) => {
          const target = s.orders.find((x) => x.id === orderId);
          if (target) {
            target.barcode = check.normalized;
            target.status = 'shipped';
            target.updatedAt = Date.now();
          }
          if (!s.parcels.some((p) => p.barcode === check.normalized)) {
            s.parcels.unshift({
              id: uid('prc'),
              date: toJalaliISO(),
              name: order.customerName,
              city: order.city,
              barcode: check.normalized,
              orderId: order.id,
              source: 'manual',
            });
          }
        }, `ثبت بارکد پست برای سفارش #${order.code}`);
        showToast('بارکد ثبت و وضعیت سفارش «ارسال‌شده» شد.', 'ok');
        openOrderDetailModal(ctx, orderId);
      });

      body.querySelector('#od-copy-barcode')?.addEventListener('click', async () => {
        const ok = await copyToClipboard(order.barcode);
        showToast(ok ? 'بارکد کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      });

      body.querySelector('#od-send-barcode')?.addEventListener('click', () => {
        openMessageCenterModal(ctx, { order, templateId: 'tpl_barcode' });
      });

      body.querySelector('#od-customer-profile')?.addEventListener('click', () => {
        close();
        ctx.actions.openCustomerProfile?.(order.phone);
      });

      body.querySelector('#od-acc-edit')?.addEventListener('click', () => {
        close();
        ctx.actions.openOrderFinancial?.(order.id);
      });

      body.querySelector('#od-msg-center')?.addEventListener('click', () => {
        openMessageCenterModal(ctx, { order });
      });

      body.querySelector('#od-edit')?.addEventListener('click', () => {
        close();
        openOrderFormModal(ctx, orderId);
      });
    },
  });
}

export function openMessageCenterModal(ctx, { order = null, phone = '', name = '', templateId = '', extraContext = {} } = {}) {
  const templates = ctx.store.getState().templates;
  const targetPhone = order?.phone || phone;
  const targetName = order?.customerName || name || 'مشتری';
  const defaultTpl = templates.find((t) => t.id === templateId) || templates[0];
  const mergedCtx = { ...(order || { name: targetName }), ...extraContext };
  const initialBody = renderTemplate(defaultTpl?.body || '', mergedCtx);

  openDialog({
    title: `مرکز پیام · ${targetName}`,
    html: `
      <div class="field">
        <label for="mc-tpl">انتخاب قالب آماده</label>
        <select class="select" id="mc-tpl">
          ${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === defaultTpl?.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="mc-body">متن پیام (قابل ویرایش)</label>
        <textarea class="textarea" id="mc-body" rows="5">${esc(initialBody)}</textarea>
      </div>
      <div id="mc-promo-area" class="field"></div>
      <div class="toolbar">
        ${MESSENGERS.map((m) => `<button type="button" class="btn btn-sm" data-mc-ch="${esc(m.id)}">${esc(m.icon)} ${esc(m.label)}</button>`).join('')}
        <button type="button" class="btn btn-sm btn-primary" id="mc-copy">📋 کپی متن</button>
      </div>
    `,
    onMount(body) {
      const tplSel = body.querySelector('#mc-tpl');
      const txtEl = body.querySelector('#mc-body');
      const promoArea = body.querySelector('#mc-promo-area');

      listPromoPhotos().then((photos) => {
        if (!promoArea || !photos.length) return;
        promoArea.innerHTML = `
          <label>عکس‌های آماده (کلیک برای کپی در کلیپ‌بورد)</label>
          <div class="photo-grid">
            ${photos
              .slice(0, 6)
              .map(
                (p) => `
              <button type="button" class="photo-thumb" data-mc-promo="${esc(p.id)}">
                <img src="${esc(p.dataUrl)}" alt="${esc(p.title)}" />
                <span class="small">${esc(p.title)}</span>
              </button>`
              )
              .join('')}
          </div>
        `;
        promoArea.querySelectorAll('[data-mc-promo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const p = photos.find((x) => x.id === btn.dataset.mcPromo);
            if (!p) return;
            const ok = await copyDataUrlImageToClipboard(p.dataUrl);
            showToast(ok ? 'عکس آماده کپی شد؛ در پیام‌رسان Paste کنید.' : 'کپی تصویر پشتیبانی نشد.', ok ? 'ok' : 'warn');
          });
        });
      });

      tplSel?.addEventListener('change', () => {
        const found = templates.find((t) => t.id === tplSel.value);
        if (found) txtEl.value = renderTemplate(found.body, mergedCtx);
      });

      body.querySelector('#mc-copy')?.addEventListener('click', async () => {
        await copyToClipboard(txtEl.value);
        showToast('متن پیام کپی شد.', 'ok');
      });

      body.querySelectorAll('[data-mc-ch]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ch = btn.dataset.mcCh;
          await copyToClipboard(txtEl.value);
          const url = buildMessengerUrl(ch, targetPhone, txtEl.value);
          if (order && templateId === 'tpl_barcode') {
            ctx.store.update((s) => {
              const target = s.orders.find((x) => x.id === order.id);
              if (target) target.barcodeNotified = true;
            }, `اطلاع‌رسانی بارکد سفارش #${order.code}`);
          }
          window.open(url, '_blank', 'noopener,noreferrer');
          showToast('متن کپی شد و پیام‌رسان باز شد.', 'ok');
        });
      });
    },
  });
}

/**
 * پنجره ورود سفارش از فایل اکسل (.xlsx یا .csv) با صف بررسی ردیف‌به‌ردیف پیش از ثبت
 */
export function openExcelImportModal(ctx) {
  const state = ctx.store.getState();
  let drafts = [];

  const renderStaging = (body, close) => {
    const area = body.querySelector('#xlsx-staging');
    if (!area) return;
    if (!drafts.length) {
      area.innerHTML = '<p class="muted small">پس از انتخاب فایل اکسل یا CSV، ردیف‌ها برای بررسی و تأیید اینجا نمایش داده می‌شوند.</p>';
      return;
    }
    const approvedCount = drafts.filter((d) => d.approved).length;
    area.innerHTML = `
      <div class="toolbar justify-between mb-2">
        <strong>ردیف‌های آماده ثبت: ${faNumber(approvedCount)} از ${faNumber(drafts.length)}</strong>
        <div class="toolbar">
          <button type="button" class="btn btn-sm" id="imp-all-on">تأیید همه</button>
          <button type="button" class="btn btn-primary btn-sm" id="imp-commit">✅ ثبت نهایی (${faNumber(approvedCount)} سفارش)</button>
        </div>
      </div>
      <div class="scroll-y-md stack">
        ${drafts
          .map(
            (d, idx) => `
          <div class="order-card">
            <div class="order-card-top">
              <label class="small fw-bold">
                <input type="checkbox" data-imp-chk="${idx}" ${d.approved ? 'checked' : ''} />
                ${esc(d.customerName)} · <span class="mono">${esc(d.phone || 'بدون شماره')}</span>
              </label>
              <button type="button" class="btn btn-sm btn-danger" data-imp-del="${idx}">حذف</button>
            </div>
            <div class="small muted">
              ${esc(d.product)} (${esc(d.color || '—')} / ${esc(d.size || '—')}) · ${esc(d.city || '—')} · ${formatToman(d.amount)}
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;

    area.querySelectorAll('[data-imp-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        drafts[Number(chk.dataset.impChk)].approved = chk.checked;
        renderStaging(body, close);
      });
    });

    area.querySelectorAll('[data-imp-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        drafts.splice(Number(btn.dataset.impDel), 1);
        renderStaging(body, close);
      });
    });

    area.querySelector('#imp-all-on')?.addEventListener('click', () => {
      drafts.forEach((d) => {
        d.approved = true;
      });
      renderStaging(body, close);
    });

    area.querySelector('#imp-commit')?.addEventListener('click', () => {
      const selected = drafts.filter((d) => d.approved);
      if (!selected.length) {
        showToast('حداقل یک ردیف را برای ثبت انتخاب کنید.', 'warn');
        return;
      }
      ctx.store.update((s) => {
        for (const d of selected) {
          const created = {
            id: uid('ord'),
            code: ctx.store.nextOrderCode(),
            date: d.date || toJalaliISO(),
            customerName: d.customerName,
            phone: d.phone,
            city: d.city,
            address: d.address,
            product: d.product,
            color: d.color || s.lists.colors[0] || '',
            size: d.size || '',
            amount: d.amount || 0,
            deposit: d.deposit || 0,
            paymentMethod: 'card',
            seller: d.seller || s.lists.sellers[0] || '',
            supplier: d.supplier || s.lists.suppliers[0] || '',
            status: d.barcode ? 'shipped' : 'pending',
            barcode: d.barcode || '',
            barcodeNotified: false,
            flagged: false,
            archived: false,
            notes: d.notes || 'ورود از فایل اکسل',
            accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0, exchangeDiff: 0 },
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          s.orders.unshift(created);
          ctx.store.ensureCustomerForOrder(created);
        }
      }, `ورود ${selected.length} سفارش از فایل اکسل`);
      close();
      showToast(`${faNumber(selected.length)} سفارش با موفقیت وارد سامانه شد.`, 'ok');
    });
  };

  openDialog({
    title: '📥 ورود سفارش از فایل اکسل (.xlsx / .csv)',
    html: `
      <div class="stack">
        <p class="small muted">
          فایل اکسل (.xlsx) یا CSV سفارش‌ها را انتخاب کنید. سیستم ستون‌های فارسی (نام، موبایل، شهر، محصول، رنگ، سایز، مبلغ...) را خودکار تشخیص می‌دهد و قبل از ثبت به شما نشان می‌دهد.
        </p>
        <div class="toolbar">
          <label class="btn btn-primary btn-sm">
            📂 انتخاب فایل اکسل (.xlsx / .csv)
            <input type="file" id="xlsx-file-input" accept=".xlsx,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-sm" id="xlsx-dl-template">⬇️ دانلود فایل نمونه استاندارد</button>
        </div>
        <div id="xlsx-staging"></div>
      </div>
    `,
    onMount(body, close) {
      renderStaging(body, close);
      body.querySelector('#xlsx-dl-template')?.addEventListener('click', () => {
        downloadSampleOrdersTemplate();
        showToast('فایل نمونه استاندارد دانلود شد.', 'ok');
      });
      body.querySelector('#xlsx-file-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const rows = await readSpreadsheetFile(file);
          drafts = mapRowsToDraftOrders(rows, {
            seller: state.lists.sellers[0] || '',
            supplier: state.lists.suppliers[0] || '',
            color: state.lists.colors[0] || '',
          });
          if (!drafts.length) {
            showToast('ردیف معتبری در فایل یافت نشد. سرستون‌ها را بررسی کنید.', 'warn');
          } else {
            showToast(`${faNumber(drafts.length)} ردیف برای بررسی آماده شد.`, 'ok');
          }
          renderStaging(body, close);
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل اکسل', 'bad');
        }
        e.target.value = '';
      });
    },
  });
}

export function openBarcodeQueueModal(ctx) {
  const queue = ctx.store
    .getState()
    .orders.filter((o) => !o.archived && o.barcode && !o.barcodeNotified);

  openDialog({
    title: `صف اطلاع‌رسانی نوبتی بارکد (${faNumber(queue.length)} مورد)`,
    html: queue.length
      ? `<div class="bar-list">
          ${queue
            .map(
              (o) => `
            <div class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                  <div class="small muted mono ltr">${esc(o.barcode)}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-bq-send="${esc(o.id)}">ارسال پیامک/واتساپ</button>
              </div>
            </div>`
            )
            .join('')}
        </div>`
      : '<div class="empty-state"><strong>همه بارکدها اطلاع‌رسانی شده‌اند ✔</strong></div>',
    onMount(body) {
      body.querySelectorAll('[data-bq-send]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ord = ctx.store.getState().orders.find((o) => o.id === btn.dataset.bqSend);
          if (ord) openMessageCenterModal(ctx, { order: ord, templateId: 'tpl_barcode' });
        });
      });
    },
  });
}

export function openLinkOrdersModal(ctx) {
  const links = ctx.store.getState().linkOrders;
  openDialog({
    title: `سفارش‌های ثبت‌شده از لینک آنلاین (${faNumber(links.length)})`,
    html: links.length
      ? `<div class="bar-list">
          ${links
            .map(
              (l) => `
            <div class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${esc(l.name)}</strong>
                  <span class="pill ${l.status === 'new' ? 'pill-gold' : 'pill-ok'}">${l.status === 'new' ? 'جدید' : 'تبدیل به سفارش'}</span>
                  <div class="small muted">${esc(l.product)} · ${esc(l.city)} · ${formatToman(l.amount)}</div>
                </div>
                ${
                  l.status === 'new'
                    ? `<button type="button" class="btn btn-sm btn-primary" data-lo-approve="${esc(l.id)}">✔ ثبت در سفارش‌ها</button>`
                    : ''
                }
              </div>
            </div>`
            )
            .join('')}
        </div>`
      : '<div class="empty-state"><strong>سفارش لینکی ثبت نشده است.</strong></div>',
    onMount(body) {
      body.querySelectorAll('[data-lo-approve]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.loApprove;
          ctx.store.update((s) => {
            const item = s.linkOrders.find((x) => x.id === id);
            if (!item || item.status !== 'new') return;
            item.status = 'imported';
            const created = {
              id: uid('ord'),
              code: ctx.store.nextOrderCode(),
              date: toJalaliISO(),
              customerName: item.name,
              phone: normalizePhone(item.phone),
              city: item.city || '',
              address: item.address || '',
              product: item.product || 'محصول چرم طبیعی',
              color: s.lists.colors[0] || '',
              size: '',
              amount: Number(item.amount) || 0,
              deposit: Number(item.amount) || 0,
              paymentMethod: 'gateway',
              seller: item.seller || s.lists.sellers[0] || '',
              supplier: s.lists.suppliers[0] || '',
              status: 'pending',
              barcode: '',
              barcodeNotified: false,
              flagged: false,
              archived: false,
              notes: 'تبدیل‌شده از لینک سفارش آنلاین',
              accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0 },
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            s.orders.unshift(created);
            ctx.store.ensureCustomerForOrder(created);
          }, 'تبدیل سفارش لینک آنلاین به سفارش رسمی');
          showToast('سفارش لینک به لیست سفارش‌ها اضافه شد.', 'ok');
          openLinkOrdersModal(ctx);
        });
      });
    },
  });
}
