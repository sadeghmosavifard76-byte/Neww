/**
 * پنجره گالری و مدیریت عکس محصولات (تغییر ۱۳) — بارگذاری تنبل (Lazy)
 * - حداکثر ۱۰ عکس برای هر محصول، انتخاب چندتایی از گالری یا دوربین
 * - مرتب‌سازی، تعیین عکس اصلی (کاور)، جایگزین، حذف با تأیید و برگشت کوتاه‌مدت، چرخش و برش مربعی
 * - دانلود تکی با انتخاب کیفیت (اصل / بالا / متوسط / کم) + تخمین حجم + دانلود همه (ZIP)
 * بدون style inline — تمام داده‌های کاربر با esc() ایمن می‌شوند.
 */
import { esc, hasPermission, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import {
  MAX_PHOTOS_PER_PRODUCT,
  PHOTO_QUALITIES,
  getPreferredDownloadQuality,
  savePreferredDownloadQuality,
  formatPhotoSizeFa,
  estimatePhotoSizeBytes,
  listProductPhotos,
  uploadProductPhoto,
  replaceProductPhoto,
  reorderProductPhotos,
  deleteProductPhoto,
  fetchProductPhotoBlobUrl,
  fetchProductPhotoBlob,
  transformImageBlob,
  downloadProductPhoto,
  downloadProductPhotosZip,
} from '../services/productPhotosApi.js';

function getPhotoPermissions(role) {
  const user = sessionStore.getUser?.() || null;
  const isAdmin = user?.role === 'admin' || role?.role === 'admin' || Boolean(role?.isAdmin);
  if (isAdmin) return { canView: true, canEdit: true, canDelete: true };
  const keys = Array.isArray(user?.perms?.keys) ? user.perms.keys : [];
  const hasKey = (k) => keys.includes('*') || keys.includes(k) || hasPermission(role, k);
  return {
    canView: hasKey('products.photos.view') || hasPermission(role, 'orders.view') || hasPermission(role, 'accounting.view'),
    canEdit: hasKey('products.photos.edit') || hasPermission(role, 'accounting.edit'),
    canDelete: hasKey('products.photos.delete') || hasPermission(role, 'accounting.edit'),
  };
}

function openRotateCropDialog(ctx, photo, { onSaved }) {
  let rotateDeg = 0;
  let cropSquare = false;
  let srcBlob = null;
  let previewUrl = '';

  openDialog({
    title: 'چرخش و برش ساده عکس',
    bottomSheet: true,
    html: `
      <div class="pph-crop-wrap">
        <div class="pph-crop-stage">
          <img id="pph-crop-img" class="pph-crop-img" alt="پیش‌نمایش ویرایش عکس" />
          <div id="pph-crop-loading" class="small muted inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال آماده‌سازی تصویر...' })}</div>
        </div>
        <div class="pph-crop-actions">
          <button type="button" class="btn btn-sm" id="pph-rot-left">↺ ۹۰° چپ</button>
          <button type="button" class="btn btn-sm" id="pph-rot-right">↻ ۹۰° راست</button>
          <label class="pph-crop-chk">
            <input type="checkbox" id="pph-sq-chk" />
            <span>برش مربعی (وسط)</span>
          </label>
        </div>
        <div class="pph-modal-footer">
          <button type="button" class="btn btn-primary prod-btn-lg" id="pph-crop-save" disabled>ذخیره تغییرات روی عکس</button>
        </div>
      </div>
    `,
    async onMount(body, close) {
      const img = body.querySelector('#pph-crop-img');
      const loading = body.querySelector('#pph-crop-loading');
      const saveBtn = body.querySelector('#pph-crop-save');
      const sqChk = body.querySelector('#pph-sq-chk');

      const updatePreview = () => {
        if (!img) return;
        img.classList.toggle('is-rot-90', ((rotateDeg % 360) + 360) % 360 === 90);
        img.classList.toggle('is-rot-180', ((rotateDeg % 360) + 360) % 360 === 180);
        img.classList.toggle('is-rot-270', ((rotateDeg % 360) + 360) % 360 === 270);
        img.classList.toggle('is-sq', cropSquare);
      };

      try {
        srcBlob = await fetchProductPhotoBlob(ctx.store, photo.id, 'high');
        previewUrl = URL.createObjectURL(srcBlob);
        if (img) img.src = previewUrl;
        if (loading) loading.hidden = true;
        if (saveBtn) saveBtn.disabled = false;
      } catch (err) {
        if (loading) loading.textContent = err?.message || 'خطا در بارگذاری تصویر.';
      }

      body.querySelector('#pph-rot-left')?.addEventListener('click', () => {
        rotateDeg = (rotateDeg + 270) % 360;
        updatePreview();
      });
      body.querySelector('#pph-rot-right')?.addEventListener('click', () => {
        rotateDeg = (rotateDeg + 90) % 360;
        updatePreview();
      });
      sqChk?.addEventListener('change', () => {
        cropSquare = Boolean(sqChk.checked);
        updatePreview();
      });

      saveBtn?.addEventListener('click', async () => {
        if (!srcBlob) return;
        if (rotateDeg === 0 && !cropSquare) {
          close();
          return;
        }
        saveBtn.textContent = 'در حال ذخیره...';
        showBusy('در حال ذخیره تغییرات عکس...', saveBtn);
        try {
          const payload = await transformImageBlob(srcBlob, {
            rotateDeg,
            cropSquare,
            fileName: photo.fileName || 'photo.jpg',
          });
          await replaceProductPhoto(ctx.store, photo.id, payload);
          showToast('تغییرات عکس ذخیره شد.', 'ok');
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          close();
          onSaved?.();
        } catch (err) {
          showToast(err?.message || 'ذخیره تغییرات عکس انجام نشد.', 'bad');
          saveBtn.textContent = 'ذخیره تغییرات روی عکس';
        } finally {
          hideBusy(saveBtn);
        }
      });
    },
  });
}

export function openProductPhotosModal(ctx, { productKey, productName = '', productCode = '', onChanged = null } = {}) {
  const key = String(productKey || '').trim();
  if (!key) {
    showToast('ابتدا محصول را ذخیره کنید تا شناسه آن ساخته شود.', 'warn');
    return;
  }
  if (!sessionStore.isAuthenticated?.()) {
    showToast('برای مشاهده و بارگذاری عکس محصولات ابتدا وارد حساب سرور شوید.', 'warn');
    return;
  }

  const role = ctx.store.getRoleState?.() || {};
  const perms = getPhotoPermissions(role);
  if (!perms.canView) {
    showToast('اجازه مشاهده عکس محصولات را ندارید.', 'bad');
    return;
  }

  let photos = [];
  let dlQuality = getPreferredDownloadQuality();
  let busy = false;
  let replaceTargetId = '';
  let pendingDelete = null; // { photo, timerId }
  let confirmDeleteId = '';

  openDialog({
    title: `عکس‌های محصول: ${productName || key}`,
    bottomSheet: true,
    html: `
      <div class="pph-root" id="pph-root">
        <div class="pph-toolbar">
          <span class="pill pill-info" id="pph-count-badge">۰ / ۱۰ عکس</span>
          <div class="pph-dl-controls">
            <label class="small muted" for="pph-quality-sel">کیفیت دانلود:</label>
            <select class="select select-sm" id="pph-quality-sel">
              ${PHOTO_QUALITIES.map((q) => `<option value="${esc(q.key)}" ${q.key === dlQuality ? 'selected' : ''}>${esc(q.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        ${perms.canEdit ? `
          <div class="pph-upload-row">
            <label class="btn btn-primary btn-sm pph-file-btn" for="pph-gallery-inp">🖼️ افزودن از گالری</label>
            <input type="file" id="pph-gallery-inp" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden />
            <label class="btn btn-sm pph-file-btn" for="pph-cam-inp">📷 دوربین</label>
            <input type="file" id="pph-cam-inp" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" capture="environment" hidden />
            <input type="file" id="pph-replace-inp" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden />
            <button type="button" class="btn btn-sm btn-soft" id="pph-zip-btn" hidden>📦 دانلود همه (ZIP)</button>
          </div>` : `
          <div class="pph-upload-row">
            <button type="button" class="btn btn-sm btn-soft" id="pph-zip-btn" hidden>📦 دانلود همه (ZIP)</button>
          </div>`}
        <div class="pph-undo-bar" id="pph-undo-bar" hidden>
          <span class="small">یک عکس حذف شد.</span>
          <button type="button" class="btn btn-sm btn-gold" id="pph-undo-btn">↩️ بازگردانی</button>
        </div>
        <div id="pph-status" class="small muted pph-status" hidden></div>
        <div id="pph-grid" class="pph-grid">
          ${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بارگذاری عکس‌ها...' })}
        </div>
      </div>
    `,
    onMount(body) {
      const countBadge = body.querySelector('#pph-count-badge');
      const statusEl = body.querySelector('#pph-status');
      const grid = body.querySelector('#pph-grid');
      const zipBtn = body.querySelector('#pph-zip-btn');
      const undoBar = body.querySelector('#pph-undo-bar');
      const qualitySel = body.querySelector('#pph-quality-sel');
      const replaceInp = body.querySelector('#pph-replace-inp');

      const setStatus = (msg, isErr = false) => {
        if (!statusEl) return;
        statusEl.hidden = !msg;
        statusEl.textContent = msg || '';
        statusEl.classList.toggle('bad-text', Boolean(isErr));
      };

      const renderList = () => {
        const visible = photos.filter((p) => !pendingDelete || p.id !== pendingDelete.photo.id);
        if (countBadge) {
          countBadge.textContent = `${faNumber(visible.length)} / ${faNumber(MAX_PHOTOS_PER_PRODUCT)} عکس`;
        }
        if (zipBtn) zipBtn.hidden = visible.length === 0;
        if (!grid) return;
        if (!visible.length) {
          grid.innerHTML = '<div class="pph-empty small muted">هنوز عکسی برای این محصول ثبت نشده است. حداکثر ۱۰ عکس با کیفیت بالا می‌توانید اضافه کنید.</div>';
          return;
        }
        grid.innerHTML = visible.map((p, idx) => {
          const estBytes = estimatePhotoSizeBytes(p, dlQuality);
          const estLabel = estBytes ? `حدود ${formatPhotoSizeFa(estBytes)}` : '';
          return `
            <article class="pph-card ${p.isCover ? 'is-cover' : ''}" data-pph-id="${esc(p.id)}">
              <div class="pph-thumb-wrap">
                <img class="pph-thumb" data-pph-src="${esc(p.thumbUrl)}" alt="${esc(p.fileName || productName || 'عکس محصول')}" loading="lazy" />
                ${p.isCover ? '<span class="pph-cover-tag">عکس اصلی</span>' : ''}
              </div>
              <div class="pph-meta">
                <div class="pph-name small">${esc(p.fileName || `عکس ${faNumber(idx + 1)}`)}</div>
                <div class="small muted">${estLabel ? esc(estLabel) : ''}</div>
              </div>
              <div class="pph-actions">
                <button type="button" class="btn btn-xs btn-primary" data-pph-dl="${esc(p.id)}">⬇️ دانلود</button>
                ${perms.canEdit && !p.isCover ? `<button type="button" class="btn btn-xs" data-pph-cover="${esc(p.id)}">⭐ کاور</button>` : ''}
                ${perms.canEdit && idx > 0 ? `<button type="button" class="btn btn-xs" data-pph-up="${esc(p.id)}" aria-label="جلوتر">↑</button>` : ''}
                ${perms.canEdit && idx < visible.length - 1 ? `<button type="button" class="btn btn-xs" data-pph-down="${esc(p.id)}" aria-label="عقب‌تر">↓</button>` : ''}
                ${perms.canEdit ? `<button type="button" class="btn btn-xs" data-pph-crop="${esc(p.id)}">✂️ چرخش/برش</button>` : ''}
                ${perms.canEdit ? `<button type="button" class="btn btn-xs" data-pph-rep="${esc(p.id)}">🔄 جایگزین</button>` : ''}
                ${perms.canDelete ? `<button type="button" class="btn btn-xs btn-danger" data-pph-del="${esc(p.id)}">${confirmDeleteId === p.id ? 'تأیید حذف؟' : '🗑️'}</button>` : ''}
              </div>
            </article>
          `;
        }).join('');

        // بارگذاری امن تصاویر بندانگشتی با توکن
        grid.querySelectorAll('img[data-pph-src]').forEach(async (img) => {
          const url = await fetchProductPhotoBlobUrl(ctx.store, img.dataset.pphSrc);
          if (url && img.isConnected) img.src = url;
        });

        grid.querySelectorAll('[data-pph-dl]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const p = photos.find((x) => x.id === btn.dataset.pphDl);
            if (!p) return;
            try {
              setStatus('در حال دانلود...');
              await downloadProductPhoto(ctx.store, p.id, dlQuality, `${productCode || productName || key}.jpg`);
              setStatus('');
            } catch (err) {
              setStatus(err?.message || 'خطا در دانلود عکس.', true);
            }
          });
        });

        grid.querySelectorAll('[data-pph-cover]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              photos = await reorderProductPhotos(ctx.store, {
                productKey: key,
                orderedIds: photos.map((x) => x.id),
                coverId: btn.dataset.pphCover,
              });
              renderList();
              onChanged?.();
              showToast('عکس اصلی تغییر کرد.', 'ok');
            } catch (err) {
              setStatus(err?.message || 'خطا در تغییر عکس اصلی.', true);
            }
          });
        });

        const movePhoto = async (photoId, dir) => {
          const ids = photos.map((x) => x.id);
          const idx = ids.indexOf(photoId);
          const nextIdx = idx + dir;
          if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
          const tmp = ids[idx];
          ids[idx] = ids[nextIdx];
          ids[nextIdx] = tmp;
          try {
            photos = await reorderProductPhotos(ctx.store, { productKey: key, orderedIds: ids });
            renderList();
            onChanged?.();
          } catch (err) {
            setStatus(err?.message || 'خطا در جابه‌جایی ترتیب.', true);
          }
        };

        grid.querySelectorAll('[data-pph-up]').forEach((btn) => {
          btn.addEventListener('click', () => movePhoto(btn.dataset.pphUp, -1));
        });
        grid.querySelectorAll('[data-pph-down]').forEach((btn) => {
          btn.addEventListener('click', () => movePhoto(btn.dataset.pphDown, 1));
        });

        grid.querySelectorAll('[data-pph-crop]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const p = photos.find((x) => x.id === btn.dataset.pphCrop);
            if (!p) return;
            openRotateCropDialog(ctx, p, { onSaved: refresh });
          });
        });

        grid.querySelectorAll('[data-pph-rep]').forEach((btn) => {
          btn.addEventListener('click', () => {
            replaceTargetId = btn.dataset.pphRep || '';
            replaceInp?.click();
          });
        });

        grid.querySelectorAll('[data-pph-del]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.pphDel;
            const p = photos.find((x) => x.id === id);
            if (!p) return;
            if (confirmDeleteId !== id) {
              confirmDeleteId = id;
              renderList();
              return;
            }
            confirmDeleteId = '';
            // نهایی‌سازی حذف قبلی اگر هنوز معلق است
            if (pendingDelete) {
              clearTimeout(pendingDelete.timerId);
              deleteProductPhoto(ctx.store, pendingDelete.photo.id).catch(() => {});
            }
            const timerId = setTimeout(async () => {
              try {
                await deleteProductPhoto(ctx.store, p.id);
                photos = photos.filter((x) => x.id !== p.id);
              } catch (err) {
                setStatus(err?.message || 'حذف عکس ناموفق بود.', true);
              } finally {
                pendingDelete = null;
                if (undoBar) undoBar.hidden = true;
                renderList();
                onChanged?.();
              }
            }, 5000);
            pendingDelete = { photo: p, timerId };
            if (undoBar) undoBar.hidden = false;
            renderList();
          });
        });
      };

      const refresh = async () => {
        try {
          photos = await listProductPhotos(ctx.store, key);
          setStatus('');
          renderList();
          onChanged?.();
        } catch (err) {
          setStatus(err?.message || 'خطا در دریافت عکس‌ها.', true);
          if (grid) grid.innerHTML = '';
        }
      };

      const handleUploadFiles = async (fileList) => {
        const files = Array.from(fileList || []).filter(Boolean);
        if (!files.length || busy) return;
        const remaining = MAX_PHOTOS_PER_PRODUCT - photos.length;
        if (remaining <= 0) {
          setStatus('حداکثر ۱۰ عکس برای هر محصول مجاز است. برای افزودن عکس جدید ابتدا یکی را حذف کنید.', true);
          showToast('حداکثر ۱۰ عکس برای هر محصول مجاز است.', 'bad');
          return;
        }
        const toUpload = files.slice(0, remaining);
        if (files.length > remaining) {
          showToast(`فقط ${faNumber(remaining)} عکس اول اضافه می‌شوند (سقف ۱۰ عکس).`, 'warn');
        }
        busy = true;
        const gInp = body.querySelector('#pph-gallery-inp');
        const cInp = body.querySelector('#pph-cam-inp');
        if (gInp) gInp.disabled = true;
        if (cInp) cInp.disabled = true;
        showBusy('در حال بارگذاری عکس‌ها...');
        try {
          for (let i = 0; i < toUpload.length; i += 1) {
            const msg = `در حال بارگذاری عکس ${faNumber(i + 1)} از ${faNumber(toUpload.length)}...`;
            setStatus(msg);
            await uploadProductPhoto(ctx.store, {
              productKey: key,
              productName,
              productCode,
              file: toUpload[i],
            });
          }
          await refresh();
          showToast(`${faNumber(toUpload.length)} عکس اضافه شد.`, 'ok');
        } catch (err) {
          setStatus(err?.message || 'بارگذاری عکس ناموفق بود.', true);
          showToast(err?.message || 'بارگذاری عکس ناموفق بود.', 'bad');
        } finally {
          hideBusy();
          if (gInp) gInp.disabled = false;
          if (cInp) cInp.disabled = false;
          busy = false;
        }
      };

      body.querySelector('#pph-gallery-inp')?.addEventListener('change', (ev) => {
        handleUploadFiles(ev.target.files);
        ev.target.value = '';
      });
      body.querySelector('#pph-cam-inp')?.addEventListener('change', (ev) => {
        handleUploadFiles(ev.target.files);
        ev.target.value = '';
      });

      replaceInp?.addEventListener('change', async (ev) => {
        const f = ev.target.files?.[0];
        ev.target.value = '';
        if (!f || !replaceTargetId) return;
        const id = replaceTargetId;
        replaceTargetId = '';
        try {
          setStatus('در حال جایگزینی عکس...');
          await replaceProductPhoto(ctx.store, id, { file: f });
          await refresh();
          showToast('عکس جایگزین شد.', 'ok');
        } catch (err) {
          setStatus(err?.message || 'جایگزینی عکس ناموفق بود.', true);
          showToast(err?.message || 'جایگزینی عکس ناموفق بود.', 'bad');
        }
      });

      body.querySelector('#pph-undo-btn')?.addEventListener('click', () => {
        if (!pendingDelete) return;
        clearTimeout(pendingDelete.timerId);
        pendingDelete = null;
        if (undoBar) undoBar.hidden = true;
        renderList();
        showToast('حذف عکس لغو شد.', 'ok');
      });

      qualitySel?.addEventListener('change', () => {
        dlQuality = savePreferredDownloadQuality(qualitySel.value);
        renderList();
      });

      zipBtn?.addEventListener('click', async () => {
        try {
          setStatus('در حال آماده‌سازی فایل ZIP...');
          await downloadProductPhotosZip(ctx.store, key, dlQuality, `${productCode || productName || key}-photos.zip`);
          setStatus('');
        } catch (err) {
          setStatus(err?.message || 'دانلود همه عکس‌ها ناموفق بود.', true);
        }
      });

      refresh();
    },
  });
}
