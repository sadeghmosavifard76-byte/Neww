/**
 * ماژول ارسال نوبتی پیام انبوه + بانک چندتایی عکس آماده (Bulk Sequential Messaging)
 *
 * امکانات:
 * - انتخاب مخاطبان بر اساس دسته‌بندی (همه، ارسال‌نشده‌ها، اعضای طلایی/پرو/VIP، متولدین ۱۴ روز آینده، خریداران قدیمی)
 * - حذف دقیق شماره‌های تکراری بر اساس شماره نرمال‌شده (989xxxxxxxxx)
 * - پشتیبانی چندتایی از عکس (محدودیت ۲ مگابایت، فشرده‌سازی Canvas در IndexedDB) + کپی سریع هر عکس
 * - پیش‌نمایش زنده پیام با جایگذاری {name} و {code} برای اولین مخاطب
 * - صف نوبتی ماندگار با قابلیت توقف و ادامه (Resumable Queue در localStorage) + ثبت در تاریخچه پیام‌ها و Audit Log
 */

import { store } from '../core/store.js';
import { esc, safeUrl, safeImageDataUrl, safeJsonParse } from '../core/security.js';
import { faNumber, formatCodeFa, daysUntilJalaliBirthday } from '../core/jalali.js';
import { buildAllCustomerProfiles, toCanonicalPhone, formatDisplayPhone } from '../core/crmEngine.js';
import '../core/accountingEngine.js';
import { calculateCustomerTier } from '../core/tiers.js';
import { MESSENGERS, renderTemplate, buildMessengerUrl, copyToClipboard, logOutgoingMessage } from '../services/messaging.js';
import {
  listPromoPhotos,
  savePromoPhoto,
  deletePromoPhoto,
  copyDataUrlImageToClipboard,
} from '../services/photoStore.js';
import { openDialog, showToast } from '../ui/feedback.js';

const BULK_QUEUE_STORAGE_KEY = 'emperor_bulk_queue_v1';
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2MB

function loadSavedQueue() {
  try {
    const raw = globalThis.localStorage?.getItem(BULK_QUEUE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse(raw, null);
    if (!parsed || !Array.isArray(parsed.queue) || parsed.queue.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveQueueState(payload) {
  try {
    if (!payload) {
      globalThis.localStorage?.removeItem(BULK_QUEUE_STORAGE_KEY);
    } else {
      globalThis.localStorage?.setItem(BULK_QUEUE_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function buildRecipientPool(segment, stateOverride = null) {
  const state = stateOverride || store.getState();
  const activeOrders = (state.orders || []).filter((o) => !o.archived);
  const activeCustomers = (state.customers || []).filter((c) => !c.archived);

  const spendByPhone = new Map();
  const latestOrderByPhone = new Map();
  for (const o of activeOrders) {
    const p = toCanonicalPhone(o.phone);
    if (!p) continue;
    if (o.status !== 'cancelled') {
      spendByPhone.set(p, (spendByPhone.get(p) || 0) + (Number(o.amount) || 0));
    }
    const prev = latestOrderByPhone.get(p);
    if (!prev || (o.createdAt || 0) > (prev.createdAt || 0)) {
      latestOrderByPhone.set(p, o);
    }
  }

  const mapByPhone = new Map();
  const addEntry = (item) => {
    const canon = toCanonicalPhone(item.phone);
    if (!canon || mapByPhone.has(canon)) return;
    const latest = latestOrderByPhone.get(canon);
    mapByPhone.set(canon, {
      phone: formatDisplayPhone(canon),
      canonPhone: canon,
      name: item.name || item.customerName || 'مشتری گرامی',
      city: item.city || latest?.city || '',
      code: item.code || latest?.code || '',
      product: item.product || latest?.product || '',
      barcode: item.barcode || latest?.parcel?.barcode || latest?.barcode || '',
      amount: item.amount || latest?.amount || 0,
      spend: spendByPhone.get(canon) || 0,
      birthday: item.birthday || '',
      subtitle: item.subtitle || '',
    });
  };

  if (segment === 'lapsed_buyer') {
    const profiles = buildAllCustomerProfiles(state);
    profiles
      .filter((p) => p.isLapsedBuyer)
      .sort((a, b) => (b.netSales || 0) - (a.netSales || 0))
      .forEach((p) =>
        addEntry({
          phone: p.phone,
          name: p.name,
          city: p.city,
          code: p.code,
          subtitle: p.lapsedSubtitle,
        })
      );
  } else if (segment === 'unshipped') {
    activeOrders
      .filter((o) => o.status === 'pending' || o.status === 'packing')
      .forEach(addEntry);
  } else if (segment === 'vip' || segment === 'club_top' || segment === 'tier_none') {
    const ordersByPhone = new Map();
    for (const o of activeOrders) {
      const p = toCanonicalPhone(o.phone);
      if (!p) continue;
      if (!ordersByPhone.has(p)) ordersByPhone.set(p, []);
      ordersByPhone.get(p).push(o);
    }
    activeCustomers.forEach((c) => {
      const p = toCanonicalPhone(c.phone);
      const tierInfo = calculateCustomerTier(ordersByPhone.get(p) || []);
      if (segment === 'vip' && tierInfo.tier === 'VIP') addEntry(c);
      else if (segment === 'club_top' && (tierInfo.tier === 'Gold' || tierInfo.tier === 'Pro')) addEntry(c);
      else if (segment === 'tier_none' && tierInfo.tier === 'none') addEntry(c);
    });
  } else if (segment === 'birthdays') {
    activeCustomers.forEach((c) => {
      const days = daysUntilJalaliBirthday(c.birthday);
      if (days !== null && days <= 14) addEntry(c);
    });
  } else {
    activeCustomers.forEach(addEntry);
    activeOrders.forEach(addEntry);
  }

  return Array.from(mapByPhone.values());
}

export async function openBulkMessagingModal(initialSegment = 'all') {
  let segment = initialSegment;
  let channel = 'whatsapp';
  let templateBody = store.getState().templates[0]?.body || 'سلام {name} عزیز 🌹\nپیام ویژه از امپراطور چرم (کد: {code}):';
  let selectedPhones = new Set();
  let selectedPhotoIds = new Set();
  let promoPhotos = await listPromoPhotos();

  let queue = [];
  let queueIdx = 0;
  let sentSet = new Set();

  const BULK_POOL_PAGE_SIZE = 50;
  let poolLimit = BULK_POOL_PAGE_SIZE;

  const syncPool = () => {
    const nextPool = buildRecipientPool(segment);
    selectedPhones = new Set(nextPool.map((r) => r.canonPhone));
    poolLimit = BULK_POOL_PAGE_SIZE;
    return nextPool;
  };

  let pool = syncPool();

  const persistCurrentQueue = () => {
    if (!queue.length) {
      saveQueueState(null);
      return;
    }
    saveQueueState({
      segment,
      channel,
      templateBody,
      photoIds: Array.from(selectedPhotoIds),
      queue,
      queueIdx,
      sentPhones: Array.from(sentSet),
      updatedAt: Date.now(),
    });
  };

  const recordBulkSent = (recipient, msgText) => {
    logOutgoingMessage({
      phone: recipient.canonPhone || toCanonicalPhone(recipient.phone) || recipient.phone,
      name: recipient.name,
      channel,
      body: msgText,
      extra: { bulk: true },
    });
  };

  const renderModal = (bodyEl, closeDialog) => {
    const state = store.getState();
    const attachedPhotos = promoPhotos.filter((p) => selectedPhotoIds.has(p.id));
    const savedQueue = loadSavedQueue();

    if (queue.length > 0) {
      const current = queue[queueIdx] || queue[0];
      const msgText = renderTemplate(templateBody, current);
      const url = buildMessengerUrl(channel, current.phone, msgText);
      const pct = Math.round((sentSet.size / queue.length) * 100);

      bodyEl.innerHTML = `
        <div class="stack">
          <div class="card">
            <div class="toolbar justify-between">
              <strong>ارسال نوبتی: نفر ${faNumber(queueIdx + 1)} از ${faNumber(queue.length)}</strong>
              <span class="pill pill-ok">ارسال‌شده: ${faNumber(sentSet.size)}</span>
            </div>
            <progress class="bar-progress ok mt-2" max="100" value="${pct}"></progress>
          </div>

          <div class="card">
            <div class="toolbar justify-between">
              <div>
                <strong>${esc(current.name)}</strong>
                <div class="muted small mono">${esc(current.phone)} · ${esc(current.city || '—')} ${current.code ? `· کد #${formatCodeFa(current.code)}` : ''}</div>
              </div>
              <span class="pill ${sentSet.has(current.canonPhone) ? 'pill-ok' : 'pill-warn'}">
                ${sentSet.has(current.canonPhone) ? 'ارسال شد ✔' : 'در نوبت'}
              </span>
            </div>
            <label class="field mt-2">
              <span>متن شخصی‌سازی‌شده برای این مشتری</span>
              <textarea id="bulk-step-text" rows="4">${esc(msgText)}</textarea>
            </label>
            ${
              attachedPhotos.length
                ? `<div class="stack mt-2">
                    <div class="small fw-bold">🖼️ عکس‌های پیوست (${faNumber(attachedPhotos.length)} مورد — برای Paste کپی کنید)</div>
                    <div class="photo-grid">
                      ${attachedPhotos
                        .map((ph) => {
                          const safeSrc = safeImageDataUrl(ph.dataUrl);
                          if (!safeSrc) return '';
                          return `
                        <div class="photo-thumb selected">
                          <img src="${esc(safeSrc)}" alt="${esc(ph.title)}" />
                          <div class="photo-thumb-bar">
                            <span class="small">${esc(ph.title)}</span>
                            <button type="button" class="btn btn-sm" data-bulk-copy-photo="${esc(ph.id)}">📋 کپی</button>
                          </div>
                        </div>`;
                        })
                        .join('')}
                    </div>
                  </div>`
                : ''
            }
          </div>

          <div class="toolbar justify-between">
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bulk-prev" ${queueIdx <= 0 ? 'disabled' : ''}>قبلی</button>
              <button type="button" class="btn btn-sm" id="bulk-copy-text">📋 کپی متن</button>
              <a class="btn btn-primary btn-sm" id="bulk-open-link" href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">
                🚀 باز کردن در ${esc(MESSENGERS.find((m) => m.id === channel)?.label || channel)}
              </a>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-gold btn-sm" id="bulk-next">
                ${queueIdx + 1 < queue.length ? '✓ ارسال شد و بعدی' : '✓ ارسال شد و پایان'}
              </button>
              <button type="button" class="btn btn-sm" id="bulk-pause">⏸ توقف موقت</button>
              <button type="button" class="btn btn-sm btn-danger" id="bulk-abort">لغو صف</button>
            </div>
          </div>
        </div>
      `;

      bodyEl.querySelector('#bulk-copy-text')?.addEventListener('click', async () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        const ok = await copyToClipboard(txt);
        showToast(ok ? 'متن در کلیپ‌بورد کپی شد.' : 'کپی ناموفق بود.', ok ? 'ok' : 'bad');
      });

      bodyEl.querySelectorAll('[data-bulk-copy-photo]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ph = attachedPhotos.find((x) => x.id === btn.dataset.bulkCopyPhoto);
          if (!ph) return;
          const ok = await copyDataUrlImageToClipboard(ph.dataUrl);
          showToast(
            ok ? 'عکس در کلیپ‌بورد کپی شد؛ در پیام‌رسان Paste کنید.' : 'مرورگر کپی مستقیم عکس را پشتیبانی نکرد.',
            ok ? 'ok' : 'warn'
          );
        });
      });

      bodyEl.querySelector('#bulk-open-link')?.addEventListener('click', () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        copyToClipboard(txt);
        recordBulkSent(current, txt);
      });

      bodyEl.querySelector('#bulk-prev')?.addEventListener('click', () => {
        if (queueIdx > 0) {
          queueIdx -= 1;
          persistCurrentQueue();
          renderModal(bodyEl, closeDialog);
        }
      });

      bodyEl.querySelector('#bulk-next')?.addEventListener('click', () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        if (!sentSet.has(current.canonPhone)) {
          sentSet.add(current.canonPhone);
          recordBulkSent(current, txt);
        }
        if (queueIdx + 1 < queue.length) {
          queueIdx += 1;
          persistCurrentQueue();
          renderModal(bodyEl, closeDialog);
        } else {
          const count = sentSet.size;
          queue = [];
          sentSet = new Set();
          saveQueueState(null);
          showToast(`ارسال نوبتی برای ${faNumber(count)} مخاطب تکمیل و در تاریخچه ثبت شد ✔`, 'ok');
          renderModal(bodyEl, closeDialog);
        }
      });

      bodyEl.querySelector('#bulk-pause')?.addEventListener('click', () => {
        persistCurrentQueue();
        showToast('صف ذخیره شد؛ هر زمان دوباره باز کنید می‌توانید از همین نفر ادامه دهید.', 'info');
        closeDialog?.();
      });

      bodyEl.querySelector('#bulk-abort')?.addEventListener('click', () => {
        queue = [];
        sentSet = new Set();
        saveQueueState(null);
        renderModal(bodyEl, closeDialog);
      });
      return;
    }

    const firstSelected = pool.find((r) => selectedPhones.has(r.canonPhone)) || pool[0] || {
      name: 'امیرحسین رضایی',
      code: 1001,
      product: 'نیم‌بوت چرم طبیعی',
      city: 'تهران',
    };
    const previewText = renderTemplate(templateBody, firstSelected);

    bodyEl.innerHTML = `
      <div class="stack">
        ${
          savedQueue
            ? `<div class="alert-warn-panel toolbar justify-between">
                <div class="small">
                  <strong>⏸ صف ارسال ناتمام ذخیره شده است</strong>
                  (${faNumber(savedQueue.sentPhones?.length || 0)} از ${faNumber(savedQueue.queue.length)} نفر ارسال شده)
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-primary btn-sm" id="bulk-resume-saved">▶ ادامه صف قبلی</button>
                  <button type="button" class="btn btn-sm btn-danger" id="bulk-discard-saved">پاک کردن</button>
                </div>
              </div>`
            : ''
        }

        <div class="form-grid">
          <label class="field">
            <span>دسته مخاطبان</span>
            <select id="bulk-seg">
              <option value="all" ${segment === 'all' ? 'selected' : ''}>همه مشتریان و خریداران فعال</option>
              <option value="lapsed_buyer" ${segment === 'lapsed_buyer' ? 'selected' : ''}>خریداران قدیمی (≥ ۲ خرید و مدت طولانی نیامده)</option>
              <option value="unshipped" ${segment === 'unshipped' ? 'selected' : ''}>سفارش‌های ارسال‌نشده</option>
              <option value="club_top" ${segment === 'club_top' ? 'selected' : ''}>اعضای سطح Gold و Pro باشگاه (۵۰+ امتیاز)</option>
              <option value="vip" ${segment === 'vip' ? 'selected' : ''}>اعضای سطح VIP باشگاه (۲۵ تا ۴۹ امتیاز)</option>
              <option value="tier_none" ${segment === 'tier_none' ? 'selected' : ''}>مشتریان بدون سطح (۰ تا ۲۴ امتیاز)</option>
              <option value="birthdays" ${segment === 'birthdays' ? 'selected' : ''}>متولدین ۱۴ روز آینده</option>
            </select>
          </label>
          <label class="field">
            <span>پیام‌رسان مقصد</span>
            <select id="bulk-channel">
              ${MESSENGERS.map((m) => `<option value="${esc(m.id)}" ${channel === m.id ? 'selected' : ''}>${esc(m.icon)} ${esc(m.label)}</option>`).join('')}
            </select>
          </label>
          <label class="field full">
            <span>قالب آماده</span>
            <select id="bulk-tpl">
              <option value="">— انتخاب از قالب‌های ذخیره‌شده —</option>
              ${state.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}
            </select>
          </label>
          <label class="field full">
            <span>متن پیام (متغیرها: {name} {code} {product} {barcode} {amount} {city})</span>
            <textarea id="bulk-body" rows="4">${esc(templateBody)}</textarea>
          </label>
        </div>

        <div class="panel pad-sm stack">
          <div class="small fw-bold">👁️ پیش‌نمایش زنده (نمونه برای: ${esc(firstSelected.name)})</div>
          <div class="small muted" id="bulk-live-preview">${esc(previewText)}</div>
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>🖼️ پیوست عکس‌های آماده (${faNumber(selectedPhotoIds.size)} انتخاب‌شده از ${faNumber(promoPhotos.length)})</strong>
            <label class="btn btn-sm">
              ＋ افزودن عکس (چندتایی · تا ۲ مگابایت)
              <input type="file" id="bulk-photo-upload" accept="image/jpeg,image/png,image/webp" multiple hidden />
            </label>
          </div>
          ${
            promoPhotos.length
              ? `<div class="photo-grid">
                  ${promoPhotos
                    .map((p) => {
                      const safeSrc = safeImageDataUrl(p.dataUrl);
                      if (!safeSrc) return '';
                      return `
                    <div class="photo-thumb ${selectedPhotoIds.has(p.id) ? 'selected' : ''}">
                      <img src="${esc(safeSrc)}" alt="${esc(p.title)}" data-pick-promo="${esc(p.id)}" />
                      <div class="photo-thumb-bar">
                        <span class="small">${selectedPhotoIds.has(p.id) ? '✔ ' : ''}${esc(p.title)}</span>
                        <button type="button" class="btn btn-sm btn-danger" data-del-promo="${esc(p.id)}" aria-label="حذف عکس">✕</button>
                      </div>
                    </div>`;
                    })
                    .join('')}
                </div>`
              : '<p class="muted small">هنوز عکسی ذخیره نشده است. می‌توانید یک یا چند عکس محصول/بنر اضافه کنید (فشرده‌سازی خودکار روی دستگاه).</p>'
          }
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>مخاطبان یکتا: ${faNumber(selectedPhones.size)} از ${faNumber(pool.length)} (شماره‌های تکراری حذف شدند)</strong>
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bulk-sel-all">انتخاب همه</button>
              <button type="button" class="btn btn-sm" id="bulk-sel-none">لغو همه</button>
            </div>
          </div>
          <div class="scroll-y-md stack">
            ${
              pool.length
                ? pool
                    .slice(0, poolLimit)
                    .map(
                      (r) => `
                  <label class="toolbar justify-between item-check-row">
                    <span>
                      <input type="checkbox" data-bulk-phone="${esc(r.canonPhone)}" ${selectedPhones.has(r.canonPhone) ? 'checked' : ''} />
                      <strong>${esc(r.name)}</strong>
                      <span class="muted small mono">${esc(r.phone)}</span>
                      ${r.subtitle ? `<span class="pill pill-warn">${esc(r.subtitle)}</span>` : ''}
                    </span>
                    <span class="muted small">${esc(r.city || '—')}</span>
                  </label>`
                    )
                    .join('')
                  + (
                    pool.length > poolLimit
                      ? `<div class="toolbar justify-center mt-2">
                           <button type="button" class="btn btn-sm" id="bulk-pool-more">نمایش بیشتر (${faNumber(pool.length - poolLimit)} مخاطب دیگر)</button>
                         </div>`
                      : ''
                  )
                : '<p class="muted small">مخاطبی در این دسته‌بندی یافت نشد.</p>'
            }
          </div>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn btn-primary" id="bulk-start-btn" ${selectedPhones.size === 0 ? 'disabled' : ''}>
            🚀 شروع ارسال نوبتی (${faNumber(selectedPhones.size)} نفر)
          </button>
        </div>
      </div>
    `;

    bodyEl.querySelector('#bulk-resume-saved')?.addEventListener('click', () => {
      if (!savedQueue) return;
      segment = savedQueue.segment || segment;
      channel = savedQueue.channel || channel;
      templateBody = savedQueue.templateBody || templateBody;
      selectedPhotoIds = new Set(savedQueue.photoIds || []);
      queue = savedQueue.queue || [];
      queueIdx = Math.min(savedQueue.queueIdx || 0, Math.max(0, queue.length - 1));
      sentSet = new Set(savedQueue.sentPhones || []);
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelector('#bulk-discard-saved')?.addEventListener('click', () => {
      saveQueueState(null);
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelector('#bulk-seg')?.addEventListener('change', (e) => {
      segment = e.target.value;
      pool = syncPool();
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelector('#bulk-channel')?.addEventListener('change', (e) => {
      channel = e.target.value;
    });

    const updateLivePreview = () => {
      const prevEl = bodyEl.querySelector('#bulk-live-preview');
      if (prevEl) prevEl.textContent = renderTemplate(templateBody, firstSelected);
    };

    bodyEl.querySelector('#bulk-tpl')?.addEventListener('change', (e) => {
      const tpl = state.templates.find((t) => t.id === e.target.value);
      if (tpl) {
        templateBody = tpl.body;
        const ta = bodyEl.querySelector('#bulk-body');
        if (ta) ta.value = tpl.body;
        updateLivePreview();
      }
    });

    bodyEl.querySelector('#bulk-body')?.addEventListener('input', (e) => {
      templateBody = e.target.value;
      updateLivePreview();
    });

    bodyEl.querySelector('#bulk-photo-upload')?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      let added = 0;
      for (const file of files) {
        if (file.size > MAX_UPLOAD_BYTES) {
          showToast(`فایل «${file.name}» بیش از ۲ مگابایت است و رد شد.`, 'warn');
          continue;
        }
        try {
          const rec = await savePromoPhoto(file);
          selectedPhotoIds.add(rec.id);
          added += 1;
        } catch (err) {
          showToast(err.message || 'خطا در ذخیره عکس', 'bad');
        }
      }
      if (added > 0) {
        promoPhotos = await listPromoPhotos();
        showToast(`${faNumber(added)} عکس فشرده و پیوست شد ✔`, 'ok');
        renderModal(bodyEl, closeDialog);
      }
      e.target.value = '';
    });

    bodyEl.querySelectorAll('[data-pick-promo]').forEach((img) => {
      img.addEventListener('click', () => {
        const id = img.dataset.pickPromo;
        if (selectedPhotoIds.has(id)) selectedPhotoIds.delete(id);
        else selectedPhotoIds.add(id);
        renderModal(bodyEl, closeDialog);
      });
    });

    bodyEl.querySelectorAll('[data-del-promo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await deletePromoPhoto(btn.dataset.delPromo);
        selectedPhotoIds.delete(btn.dataset.delPromo);
        promoPhotos = await listPromoPhotos();
        renderModal(bodyEl, closeDialog);
      });
    });

    bodyEl.querySelector('#bulk-pool-more')?.addEventListener('click', () => {
      poolLimit += BULK_POOL_PAGE_SIZE;
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelector('#bulk-sel-all')?.addEventListener('click', () => {
      selectedPhones = new Set(pool.map((r) => r.canonPhone));
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelector('#bulk-sel-none')?.addEventListener('click', () => {
      selectedPhones.clear();
      renderModal(bodyEl, closeDialog);
    });

    bodyEl.querySelectorAll('[data-bulk-phone]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) selectedPhones.add(chk.dataset.bulkPhone);
        else selectedPhones.delete(chk.dataset.bulkPhone);
        const startBtn = bodyEl.querySelector('#bulk-start-btn');
        if (startBtn) {
          startBtn.disabled = selectedPhones.size === 0;
          startBtn.textContent = `🚀 شروع ارسال نوبتی (${faNumber(selectedPhones.size)} نفر)`;
        }
      });
    });

    bodyEl.querySelector('#bulk-start-btn')?.addEventListener('click', () => {
      queue = pool.filter((r) => selectedPhones.has(r.canonPhone));
      if (!queue.length) return;
      queueIdx = 0;
      sentSet = new Set();
      persistCurrentQueue();
      renderModal(bodyEl, closeDialog);
    });
  };

  openDialog({
    title: '💬 ارسال نوبتی پیام انبوه و پیوست عکس',
    html: '',
    onMount: (bodyEl, close) => renderModal(bodyEl, close),
  });
}
