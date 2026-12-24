/**
 * سرویس امن مدیریت عکس محصولات (تغییر ۱۳)
 * - بارگذاری بدون افت کیفیت اصل عکس + ساخت نسخه‌های نمایشی (thumb/high/medium/low) در مرورگر
 * - دریافت و دانلود تمام عکس‌ها صرفاً با توکن ورود (بدون لینک عمومی)
 * - ذخیره آخرین کیفیت دانلود انتخابی در localStorage
 */
import { safeJsonParse, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

export const MAX_PHOTOS_PER_PRODUCT = 10;
export const MAX_PRODUCT_PHOTO_BYTES = 20 * 1024 * 1024;
export const DL_QUALITY_STORAGE_KEY = 'emperor_photo_dl_quality_v1';

export const PHOTO_QUALITIES = Object.freeze([
  { key: 'original', label: 'اصل (بدون تغییر)' },
  { key: 'high', label: 'بالا' },
  { key: 'medium', label: 'متوسط' },
  { key: 'low', label: 'کم (مناسب پیام‌رسان)' },
]);

const ALLOWED_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;
const FORBIDDEN_EXT_RE = /\.(svg|svgz|html?|xhtml|js|mjs|cjs|ts|php\d?|phtml|exe|dll|bat|cmd|sh|ps1|py|apk|msi)$/i;

const authThumbCache = new Map();
let coverMapCache = null;

/** پاک‌سازی و ابطال کش بندانگشتی و کاور محصولات هنگام خروج یا انقضای نشست */
export function clearProductPhotosCache() {
  for (const objUrl of authThumbCache.values()) {
    try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
  }
  authThumbCache.clear();
  coverMapCache = null;
}

sessionStore.onExpired?.(() => {
  clearProductPhotosCache();
});

function getAuthHeaders(extra = {}) {
  const token = sessionStore.getToken?.() || '';
  return {
    'X-Requested-With': 'EmperorLeatherApp',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

function apiUrl(store, path) {
  return `${resolveServerApiBase(store)}${path}`;
}

export function getPreferredDownloadQuality() {
  try {
    const saved = String(globalThis.localStorage?.getItem(DL_QUALITY_STORAGE_KEY) || '').trim();
    if (PHOTO_QUALITIES.some((q) => q.key === saved)) return saved;
  } catch { /* ignore */ }
  return 'original';
}

export function savePreferredDownloadQuality(quality) {
  const q = PHOTO_QUALITIES.some((x) => x.key === quality) ? quality : 'original';
  try {
    globalThis.localStorage?.setItem(DL_QUALITY_STORAGE_KEY, q);
  } catch { /* ignore */ }
  return q;
}

export function formatPhotoSizeFa(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${faNumber((n / (1024 * 1024)).toFixed(1))} مگابایت`;
  if (n >= 1024) return `${faNumber(Math.max(1, Math.round(n / 1024)))} کیلوبایت`;
  return `${faNumber(n)} بایت`;
}

export function estimatePhotoSizeBytes(photo, quality = 'original') {
  const sizes = photo?.sizes || {};
  if (Number(sizes[quality]) > 0) return Number(sizes[quality]);
  const orig = Number(sizes.original || 0);
  if (!orig) return 0;
  if (quality === 'high') return Math.round(orig * 0.55);
  if (quality === 'medium') return Math.round(orig * 0.25);
  if (quality === 'low') return Math.round(orig * 0.1);
  return orig;
}

export function validateProductPhotoClient(file) {
  const name = String(file?.name || 'photo').trim();
  if (FORBIDDEN_EXT_RE.test(name)) {
    return { ok: false, error: 'فایل‌های SVG، HTML و اجرایی برای امنیت سامانه مجاز نیستند.' };
  }
  if (!ALLOWED_EXT_RE.test(name)) {
    return { ok: false, error: 'فرمت عکس مجاز نیست. فرمت‌های مجاز: JPG، PNG، WebP و HEIC.' };
  }
  const size = Number(file?.size || 0);
  if (size <= 0) return { ok: false, error: 'فایل عکس خالی است.' };
  if (size > MAX_PRODUCT_PHOTO_BYTES) {
    return { ok: false, error: 'حجم هر عکس نباید بیشتر از ۲۰ مگابایت باشد.' };
  }
  return { ok: true };
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(new Error('خواندن فایل عکس انجام نشد.'));
    reader.readAsDataURL(blob);
  });
}

function renderCanvasVariant(srcBmp, { maxSide, quality, rotateDeg = 0, cropSquare = false }) {
  const deg = ((rotateDeg % 360) + 360) % 360;
  const srcW = srcBmp.width || 1;
  const srcH = srcBmp.height || 1;
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (cropSquare) {
    const side = Math.min(srcW, srcH);
    sx = Math.round((srcW - side) / 2);
    sy = Math.round((srcH - side) / 2);
    sw = side;
    sh = side;
  }
  const rotated = deg === 90 || deg === 270;
  const baseW = rotated ? sh : sw;
  const baseH = rotated ? sw : sh;
  const ratio = Math.min(1, maxSide / Math.max(baseW, baseH));
  const outW = Math.max(1, Math.round(baseW * ratio));
  const outH = Math.max(1, Math.round(baseH * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((deg * Math.PI) / 180);
  const drawW = rotated ? outH : outW;
  const drawH = rotated ? outW : outH;
  ctx.drawImage(srcBmp, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}

/**
 * ساخت ۴ نسخه نمایشی/دانلودی (thumb, high, medium, low) با حذف خودکار متادیتای GPS
 * در صورت نبود پشتیبانی مرورگر از HEIC، آپلود اصل عکس بدون توقف ادامه می‌یابد.
 */
export async function generateImageVariants(file) {
  const out = {};
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return out;
  let bmp = null;
  try {
    bmp = await createImageBitmap(file);
    const specs = [
      { key: 'thumb', maxSide: 320, quality: 0.72 },
      { key: 'low', maxSide: 640, quality: 0.62 },
      { key: 'medium', maxSide: 1080, quality: 0.76 },
      { key: 'high', maxSide: 1680, quality: 0.88 },
    ];
    for (const s of specs) {
      const blob = await renderCanvasVariant(bmp, s);
      if (blob) out[s.key] = await blobToBase64(blob);
    }
  } catch {
    return {};
  } finally {
    bmp?.close?.();
  }
  return out;
}

/** اعمال چرخش و/یا برش مربعی روی یک عکس و تولید فایل جدید + واریانت‌ها */
export async function transformImageBlob(blob, { rotateDeg = 0, cropSquare = false, fileName = 'edited.jpg' } = {}) {
  const bmp = await createImageBitmap(blob);
  try {
    const editedBlob = await renderCanvasVariant(bmp, {
      maxSide: Math.max(bmp.width || 1, bmp.height || 1),
      quality: 0.94,
      rotateDeg,
      cropSquare,
    });
    if (!editedBlob) throw new Error('تبدیل عکس انجام نشد.');
    const cleanBase = String(fileName || 'photo').replace(/\.[^.]+$/, '') || 'photo';
    const file = new File([editedBlob], `${cleanBase}.jpg`, { type: 'image/jpeg' });
    const variants = await generateImageVariants(file);
    const dataBase64 = await blobToBase64(file);
    return { fileName: file.name, dataBase64, variants };
  } finally {
    bmp.close?.();
  }
}

async function parseResp(res) {
  const txt = await res.text();
  const json = txt ? safeJsonParse(txt, null) : null;
  if (!res.ok) throw new Error(json?.error || `خطای سرور (${res.status})`);
  return json || {};
}

export async function listProductPhotos(store, productKey) {
  const res = await fetch(apiUrl(store, `/products/photos?productKey=${encodeURIComponent(productKey)}`), {
    method: 'GET',
    headers: getAuthHeaders(),
  });
  const json = await parseResp(res);
  return Array.isArray(json.photos) ? json.photos : [];
}

export async function fetchProductCovers(store, { force = false } = {}) {
  if (!sessionStore.isAuthenticated?.()) return {};
  if (coverMapCache && !force) return coverMapCache;
  try {
    const res = await fetch(apiUrl(store, '/products/photos/covers'), {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    if (res.status === 401) {
      sessionStore.clear('unauthorized');
      return {};
    }
    if (!res.ok) return {};
    const json = await res.json();
    coverMapCache = json?.covers && typeof json.covers === 'object' ? json.covers : {};
    return coverMapCache;
  } catch {
    return coverMapCache || {};
  }
}

export function invalidateProductCoversCache() {
  coverMapCache = null;
}

export async function uploadProductPhoto(store, { productKey, productName = '', productCode = '', file }) {
  const check = validateProductPhotoClient(file);
  if (!check.ok) throw new Error(check.error);
  const [dataBase64, variants] = await Promise.all([
    blobToBase64(file),
    generateImageVariants(file),
  ]);
  const res = await fetch(apiUrl(store, '/products/photos'), {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      productKey,
      productName,
      productCode,
      fileName: file.name || 'photo.jpg',
      dataBase64,
      variants,
    }),
  });
  const json = await parseResp(res);
  invalidateProductCoversCache();
  return json.photo;
}

export async function replaceProductPhoto(store, photoId, payload) {
  const body = payload.file
    ? {
        fileName: payload.file.name || 'photo.jpg',
        dataBase64: await blobToBase64(payload.file),
        variants: await generateImageVariants(payload.file),
      }
    : {
        fileName: payload.fileName || 'edited.jpg',
        dataBase64: payload.dataBase64,
        variants: payload.variants || {},
      };
  const res = await fetch(apiUrl(store, `/products/photos/${encodeURIComponent(photoId)}/replace`), {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const json = await parseResp(res);
  // پاک‌سازی کش پیش‌نمایش برای عکس جایگزین‌شده
  for (const key of Array.from(authThumbCache.keys())) {
    if (key.includes(photoId)) {
      URL.revokeObjectURL(authThumbCache.get(key));
      authThumbCache.delete(key);
    }
  }
  invalidateProductCoversCache();
  return json.photo;
}

export async function reorderProductPhotos(store, { productKey, orderedIds, coverId = '' }) {
  const res = await fetch(apiUrl(store, '/products/photos/reorder'), {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ productKey, orderedIds, coverId }),
  });
  const json = await parseResp(res);
  invalidateProductCoversCache();
  return Array.isArray(json.photos) ? json.photos : [];
}

export async function deleteProductPhoto(store, photoId) {
  const res = await fetch(apiUrl(store, `/products/photos/${encodeURIComponent(photoId)}`), {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  const json = await parseResp(res);
  invalidateProductCoversCache();
  return json;
}

export async function fetchProductPhotoBlobUrl(store, photoUrl) {
  const raw = String(photoUrl || '').trim();
  if (!raw || !raw.startsWith('/api/v1/products/photos/')) return '';
  if (authThumbCache.has(raw)) return authThumbCache.get(raw);
  const base = resolveServerApiBase(store).replace(/\/api\/v1\/?$/, '');
  const res = await fetch(`${base}${raw}`, { method: 'GET', headers: getAuthHeaders() });
  if (res.status === 401) {
    sessionStore.clear('unauthorized');
    return '';
  }
  if (!res.ok) return '';
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  authThumbCache.set(raw, objUrl);
  return objUrl;
}

export async function fetchProductPhotoBlob(store, photoId, quality = 'original') {
  const res = await fetch(
    apiUrl(store, `/products/photos/${encodeURIComponent(photoId)}/file?quality=${encodeURIComponent(quality)}`),
    { method: 'GET', headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(res.status === 403 ? 'اجازه دریافت این عکس را ندارید.' : 'دریافت عکس ناموفق بود.');
  return res.blob();
}

function triggerDownloadBlob(blob, fileName) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fileName;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}

function parseContentDispositionName(headerVal, fallback) {
  const s = String(headerVal || '');
  const m = s.match(/filename\*=UTF-8''([^;]+)/i);
  if (m && m[1]) {
    try { return decodeURIComponent(m[1]); } catch { /* fallback */ }
  }
  return fallback;
}

export async function downloadProductPhoto(store, photoId, quality = 'original', fallbackName = 'photo.jpg') {
  const res = await fetch(
    apiUrl(store, `/products/photos/${encodeURIComponent(photoId)}/file?quality=${encodeURIComponent(quality)}&download=1`),
    { method: 'GET', headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(res.status === 403 ? 'اجازه دانلود این عکس را ندارید.' : 'دانلود عکس ناموفق بود.');
  const fileName = parseContentDispositionName(res.headers.get('Content-Disposition'), fallbackName);
  const blob = await res.blob();
  triggerDownloadBlob(blob, fileName);
  return fileName;
}

export async function downloadProductPhotosZip(store, productKey, quality = 'original', fallbackName = 'product-photos.zip') {
  const res = await fetch(
    apiUrl(store, `/products/photos/zip?productKey=${encodeURIComponent(productKey)}&quality=${encodeURIComponent(quality)}`),
    { method: 'GET', headers: getAuthHeaders() }
  );
  if (!res.ok) throw new Error(res.status === 403 ? 'اجازه دانلود عکس‌ها را ندارید.' : 'ساخت فایل فشرده ناموفق بود.');
  const fileName = parseContentDispositionName(res.headers.get('Content-Disposition'), fallbackName);
  const blob = await res.blob();
  triggerDownloadBlob(blob, fileName);
  return fileName;
}

export async function fetchProductPhotoStats(store) {
  if (!sessionStore.isAuthenticated?.()) return null;
  try {
    const res = await fetch(apiUrl(store, '/products/photos/stats'), {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.stats || null;
  } catch {
    return null;
  }
}
