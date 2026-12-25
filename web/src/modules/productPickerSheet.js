/**
 * پنجرهٔ پایینی «لیست محصولات» برای انتخاب چندتایی محصول در فرم ثبت سفارش
 * - فقط هنگام کلیک کاربر به‌صورت تنبل (dynamic import) بارگذاری می‌شود
 * - داده‌ها را دقیقاً از همان منبع صفحهٔ «محصولات» (loadCatalog + productsEngine + productsVariants) می‌خواند
 * - دکمهٔ Back اندروید (popstate) و Escape فقط همین پنجره را می‌بندند، نه صفحهٔ ثبت سفارش را
 */

import { esc, sessionStore } from '../core/security.js';
import { faNumber, toFaDigits, formatToman, toJalaliISO } from '../core/jalali.js';
import { accRepo } from '../core/accountingEngine.js';
import { loadCatalog } from './productsCatalog.js';
import { normalizeProductText, resolveCatalogPriceAtDate } from './productsEngine.js';
import { getTotalProductStock, matchesProductSearch } from './productsVariants.js';
import { fetchProductCovers, fetchProductPhotoBlobUrl } from '../services/productPhotosApi.js';
import { pushOverlayHistory, clearOverlayHistoryTag } from '../ui/feedback.js';

const ICON_BACK = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
const ICON_SEARCH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
const ICON_BAG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>';
const ICON_CHECK = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

function normKey(s) {
  return normalizeProductText(String(s || ''));
}

export function buildPickerProducts(catalog = [], jalaliDate = toJalaliISO()) {
  const out = [];
  for (const item of Array.isArray(catalog) ? catalog : []) {
    if (!item || item.active === false) continue;
    const name = String(item.name || '').trim();
    if (!name) continue;
    const resolvedPrice = resolveCatalogPriceAtDate(item, jalaliDate);
    const resolvedVal = resolvedPrice && typeof resolvedPrice === 'object' ? resolvedPrice.price : resolvedPrice;
    const unitPrice = Number.isFinite(Number(resolvedVal)) && Number(resolvedVal) > 0
      ? Math.round(Number(resolvedVal))
      : Math.max(0, Math.round(Number(item.salePrice || item.price || 0) || 0));
    const stock = getTotalProductStock(item);
    out.push({
      id: String(item.id || item.key || name),
      key: String(item.key || item.id || normKey(name)),
      name,
      code: String(item.code || '').trim(),
      category: String(item.category || '').trim(),
      supplier: String(item.supplier || '').trim(),
      unitPrice,
      stock,
      raw: item,
    });
  }
  return out;
}

export function filterPickerProducts(products = [], { search = '', category = 'all', supplier = 'all', inStockOnly = false } = {}) {
  const q = String(search || '').trim();
  return (Array.isArray(products) ? products : []).filter((p) => {
    if (category && category !== 'all' && p.category !== category) return false;
    if (supplier && supplier !== 'all' && p.supplier !== supplier) return false;
    if (inStockOnly && !(typeof p.stock === 'number' && p.stock > 0)) return false;
    if (q && !matchesProductSearch(p, p.raw || p, q)) return false;
    return true;
  });
}

export function mergePickedProductsIntoLines(existingLines = [], pickedItems = []) {
  const next = (Array.isArray(existingLines) ? existingLines : [])
    .filter((ln) => ln && String(ln.name || '').trim())
    .map((ln) => ({ ...ln }));

  const indexByName = new Map();
  next.forEach((ln, idx) => {
    indexByName.set(normKey(ln.name), idx);
  });

  const stamp = Date.now();
  let seq = 0;
  for (const item of Array.isArray(pickedItems) ? pickedItems : []) {
    const name = String(item?.name || '').trim();
    const addQty = Math.max(1, Math.round(Number(item?.qty) || 1));
    if (!name) continue;
    const k = normKey(name);
    if (indexByName.has(k)) {
      const target = next[indexByName.get(k)];
      target.qty = Math.min(999, Math.max(1, Number(target.qty) || 1) + addQty);
      if (!Number(target.unitPrice) && Number(item.unitPrice) > 0) {
        target.unitPrice = Math.round(Number(item.unitPrice));
      }
      if (!String(target.supplier || '').trim() && String(item.supplier || '').trim()) {
        target.supplier = String(item.supplier).trim();
      }
    } else {
      const idx = next.length;
      next.push({
        lineId: `ln_${stamp}_${seq++}`,
        name,
        color: '',
        size: '',
        qty: Math.min(999, addQty),
        unitPrice: Math.max(0, Math.round(Number(item.unitPrice) || 0)),
        supplier: String(item.supplier || '').trim(),
        note: '',
        noteOpen: false,
      });
      indexByName.set(k, idx);
    }
  }

  return next;
}

export function openProductPickerSheet({ store, onConfirm, catalogOverride = null } = {}) {
  const prev = document.getElementById('pp-sheet-bd');
  if (prev) prev.remove();

  const accData = (() => { try { return accRepo.getData(); } catch { return null; } })();
  const catalog = Array.isArray(catalogOverride) ? catalogOverride : loadCatalog(accData);
  const allProducts = buildPickerProducts(catalog, toJalaliISO());
  const categories = [...new Set(allProducts.map((p) => p.category).filter(Boolean))].sort();
  const suppliers = [...new Set(allProducts.map((p) => p.supplier).filter(Boolean))].sort();

  const selected = new Map(); // id -> { product, qty }
  const coverBlobUrls = new Map();
  let coverMetaByKey = new Map();
  const filters = { search: '', category: 'all', supplier: 'all', inStockOnly: false };
  let closed = false;

  const bd = document.createElement('div');
  bd.id = 'pp-sheet-bd';
  bd.className = 'ro-sheet-backdrop pp-backdrop';
  bd.setAttribute('role', 'dialog');
  bd.setAttribute('aria-modal', 'true');
  bd.setAttribute('aria-label', 'انتخاب از لیست محصولات');

  bd.innerHTML = `
    <div class="ro-sheet pp-sheet">
      <div class="ro-sheet-handle" aria-hidden="true"></div>
      <header class="pp-header">
        <div class="pp-header-title-wrap">
          <h3 class="pp-title">انتخاب محصول</h3>
          <span class="pp-sel-badge" id="pp-selected-count">${faNumber(0)} انتخاب‌شده</span>
        </div>
        <button type="button" class="pp-back-top" id="pp-back-top" aria-label="بازگشت به سفارش">${ICON_BACK} <span>بازگشت به سفارش</span></button>
      </header>

      <div class="pp-filters">
        <div class="pp-search-box">
          <span class="pp-search-ico" aria-hidden="true">${ICON_SEARCH}</span>
          <input class="ro-input pp-search-input" id="pp-search" type="search" placeholder="جستجو نام، کد یا تأمین‌کننده..." />
        </div>
        <div class="pp-filter-row">
          <select class="ro-select pp-filter-sel" id="pp-cat" aria-label="فیلتر دسته‌بندی">
            <option value="all">همه دسته‌بندی‌ها</option>
            ${categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
          <select class="ro-select pp-filter-sel" id="pp-sup" aria-label="فیلتر تأمین‌کننده">
            <option value="all">همه تأمین‌کننده‌ها</option>
            ${suppliers.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
          </select>
          <label class="pp-stock-check">
            <input type="checkbox" id="pp-instock" />
            <span>فقط موجود</span>
          </label>
        </div>
      </div>

      <div class="pp-list" id="pp-list" role="list"></div>

      <footer class="pp-footer">
        <button type="button" class="ro-sheet-btn-main pp-confirm-btn" id="pp-confirm-btn" disabled>${ICON_CHECK} <span id="pp-confirm-lbl">افزودن ${faNumber(0)} محصول به سفارش</span></button>
        <button type="button" class="ro-sheet-btn-sec pp-cancel-btn" id="pp-cancel-btn">بازگشت</button>
      </footer>
    </div>
  `;

  document.body.appendChild(bd);

  const listEl = bd.querySelector('#pp-list');
  const selCountEl = bd.querySelector('#pp-selected-count');
  const confirmBtn = bd.querySelector('#pp-confirm-btn');
  const confirmLbl = bd.querySelector('#pp-confirm-lbl');

  const cleanupUrls = () => {
    for (const u of coverBlobUrls.values()) {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    }
    coverBlobUrls.clear();
  };

  const close = ({ fromPopState = false } = {}) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('popstate', onPopState, true);
    cleanupUrls();
    bd.remove();
    const hasParentRegister = Boolean(document.getElementById('wf-v2-register-page'));
    if (fromPopState) {
      if (hasParentRegister) pushOverlayHistory('order-register');
    } else if (!hasParentRegister) {
      clearOverlayHistoryTag();
    }
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    }
  };
  const onPopState = (ev) => {
    if (ev && typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
    close({ fromPopState: true });
  };

  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('popstate', onPopState, true);
  pushOverlayHistory('product-picker');

  const updateSelectionCounters = () => {
    const count = selected.size;
    selCountEl.textContent = `${faNumber(count)} انتخاب‌شده`;
    confirmLbl.textContent = `افزودن ${faNumber(count)} محصول به سفارش`;
    confirmBtn.disabled = count === 0;
  };

  const loadThumbInto = async (el, prod) => {
    if (!el || !prod) return;
    const keys = [normKey(prod.key), normKey(prod.name), normKey(prod.code)].filter(Boolean);
    const hitKey = keys.find((k) => coverBlobUrls.has(k));
    if (hitKey) {
      el.innerHTML = `<img src="${coverBlobUrls.get(hitKey)}" alt="${esc(prod.name)}" />`;
      return;
    }
    const meta = keys.map((k) => coverMetaByKey.get(k)).find(Boolean);
    if (meta?.url && sessionStore.isAuthenticated()) {
      try {
        const objUrl = await fetchProductPhotoBlobUrl(store, meta.url);
        if (objUrl && !closed) {
          coverBlobUrls.set(keys[0] || prod.id, objUrl);
          if (el.isConnected) el.innerHTML = `<img src="${objUrl}" alt="${esc(prod.name)}" />`;
        }
      } catch { /* fallback icon */ }
    }
  };

  const renderList = () => {
    const filtered = filterPickerProducts(allProducts, filters);
    if (!filtered.length) {
      listEl.innerHTML = '<div class="pp-empty">محصولی پیدا نشد</div>';
      return;
    }
    listEl.innerHTML = filtered.map((p) => {
      const selEntry = selected.get(p.id);
      const qty = selEntry?.qty || 0;
      const stockTxt = typeof p.stock === 'number'
        ? (p.stock > 0 ? `موجودی: ${faNumber(p.stock)}` : 'ناموجود')
        : 'موجودی: نامشخص';
      const stockCls = typeof p.stock === 'number' ? (p.stock > 0 ? 'is-ok' : 'is-out') : 'is-na';
      const metaParts = [p.code ? `کد ${toFaDigits(p.code)}` : '', p.category, p.supplier].filter(Boolean);
      return `
        <div class="pp-item ${qty > 0 ? 'is-selected' : ''}" data-pp-id="${esc(p.id)}" role="listitem">
          <div class="pp-item-thumb" data-pp-thumb="${esc(p.id)}" aria-hidden="true">${ICON_BAG}</div>
          <div class="pp-item-info">
            <div class="pp-item-name">${esc(p.name)}</div>
            ${metaParts.length ? `<div class="pp-item-meta">${esc(metaParts.join(' · '))}</div>` : ''}
            <div class="pp-item-bottom">
              <strong class="pp-item-price">${p.unitPrice > 0 ? formatToman(p.unitPrice) : 'بدون قیمت'}</strong>
              <span class="pp-stock-pill ${stockCls}">${stockTxt}</span>
            </div>
          </div>
          <div class="pp-item-act">
            ${qty > 0
              ? `<div class="pp-qty-step">
                  <button type="button" class="pp-qty-btn" data-pp-dec="${esc(p.id)}" aria-label="کاهش تعداد">−</button>
                  <span class="pp-qty-num">${faNumber(qty)}</span>
                  <button type="button" class="pp-qty-btn" data-pp-inc="${esc(p.id)}" aria-label="افزایش تعداد">+</button>
                </div>`
              : `<button type="button" class="pp-add-btn" data-pp-add="${esc(p.id)}">+ افزودن</button>`}
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-pp-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = allProducts.find((x) => x.id === btn.dataset.ppAdd);
        if (!p) return;
        selected.set(p.id, { product: p, qty: 1 });
        updateSelectionCounters();
        renderList();
      });
    });
    listEl.querySelectorAll('[data-pp-inc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = selected.get(btn.dataset.ppInc);
        if (!entry) return;
        entry.qty = Math.min(999, entry.qty + 1);
        updateSelectionCounters();
        renderList();
      });
    });
    listEl.querySelectorAll('[data-pp-dec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.ppDec;
        const entry = selected.get(id);
        if (!entry) return;
        if (entry.qty <= 1) selected.delete(id);
        else entry.qty -= 1;
        updateSelectionCounters();
        renderList();
      });
    });
    listEl.querySelectorAll('[data-pp-thumb]').forEach((el) => {
      const p = allProducts.find((x) => x.id === el.dataset.ppThumb);
      if (p) loadThumbInto(el, p);
    });
  };

  bd.querySelector('#pp-search').addEventListener('input', (ev) => {
    filters.search = ev.target.value;
    renderList();
  });
  bd.querySelector('#pp-cat').addEventListener('change', (ev) => {
    filters.category = ev.target.value;
    renderList();
  });
  bd.querySelector('#pp-sup').addEventListener('change', (ev) => {
    filters.supplier = ev.target.value;
    renderList();
  });
  bd.querySelector('#pp-instock').addEventListener('change', (ev) => {
    filters.inStockOnly = Boolean(ev.target.checked);
    renderList();
  });

  bd.querySelector('#pp-back-top').addEventListener('click', () => close());
  bd.querySelector('#pp-cancel-btn').addEventListener('click', () => close());
  bd.addEventListener('click', (ev) => {
    if (ev.target === bd) close();
  });

  confirmBtn.addEventListener('click', () => {
    if (!selected.size) return;
    const picked = Array.from(selected.values()).map(({ product, qty }) => ({
      id: product.id,
      key: product.key,
      name: product.name,
      code: product.code,
      supplier: product.supplier,
      unitPrice: product.unitPrice,
      qty,
    }));
    close();
    onConfirm?.(picked);
  });

  renderList();
  updateSelectionCounters();

  if (sessionStore.isAuthenticated()) {
    fetchProductCovers(store).then((res) => {
      if (closed) return;
      const covers = res?.covers || res || {};
      const nextMap = new Map();
      if (covers && typeof covers === 'object') {
        for (const [k, v] of Object.entries(covers)) {
          if (v?.productName) nextMap.set(normKey(v.productName), v);
          nextMap.set(normKey(k), v);
        }
      }
      coverMetaByKey = nextMap;
      listEl.querySelectorAll('[data-pp-thumb]').forEach((el) => {
        const p = allProducts.find((x) => x.id === el.dataset.ppThumb);
        if (p) loadThumbInto(el, p);
      });
    }).catch(() => {});
  }

  return { close };
}
