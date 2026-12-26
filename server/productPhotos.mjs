/**
 * ذخیره‌سازی و مدیریت امن عکس محصولات (تغییر ۱۳) — بدون وابستگی خارجی
 * -------------------------------------------------------------------------
 * - حداکثر ۱۰ عکس برای هر محصول؛ حداکثر ۲۰ مگابایت برای هر عکس
 * - بررسی واقعی محتوای فایل (magic bytes)؛ رد صریح SVG، HTML، اسکریپت و فایل اجرایی
 * - حذف متادیتای GPS/EXIF از فایل‌های JPEG (نگهداری بدون افت کیفیت تصویر)
 * - ذخیره خارج از مسیر عمومی وب (DATA_DIR/product_photos) با نام تصادفی UUID
 * - ساخت فایل ZIP استاندارد (STORE بدون وابستگی خارجی) برای دانلود همه‌ی عکس‌های یک محصول
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeRoleName, canRole } from './permissions.mjs';

export const MAX_PHOTOS_PER_PRODUCT = 10;
export const MAX_PRODUCT_PHOTO_BYTES = 20 * 1024 * 1024; // 20 MB

const DANGEROUS_EXT_RE = /\.(svg|svgz|html?|xhtml|js|mjs|cjs|ts|php\d?|phtml|exe|dll|bat|cmd|sh|ps1|py|rb|jar|apk|msi|scr|com|vbs|hta)$/i;

const ALLOWED_EXT_MAP = Object.freeze({
  '.jpg': { mime: 'image/jpeg', ext: '.jpg' },
  '.jpeg': { mime: 'image/jpeg', ext: '.jpg' },
  '.png': { mime: 'image/png', ext: '.png' },
  '.webp': { mime: 'image/webp', ext: '.webp' },
  '.heic': { mime: 'image/heic', ext: '.heic' },
  '.heif': { mime: 'image/heif', ext: '.heif' },
});

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'heif']);

function getPermKeys(user) {
  if (!user || typeof user !== 'object') return [];
  if (Array.isArray(user.perms?.keys)) return user.perms.keys;
  if (Array.isArray(user.permissions)) return user.permissions;
  return [];
}

/** مجوزهای مجزای عکس محصولات: مشاهده / افزودن و ویرایش / حذف */
export function canProductPhoto(user, action = 'view') {
  if (!user || typeof user !== 'object') return false;
  const role = normalizeRoleName(user);
  if (role === 'admin') return true;
  const keys = getPermKeys(user);
  if (keys.includes('*')) return true;
  if (action === 'view') {
    if (keys.includes('products.photos.view')) return true;
    if (user.customRules) return canRole(user, 'orders', 'view') || canRole(user, 'accounting', 'view');
    return role === 'accountant' || role === 'staff' || role === 'viewer';
  }
  if (action === 'edit') {
    if (keys.includes('products.photos.edit')) return true;
    if (user.customRules) return canRole(user, 'accounting', 'edit');
    return role === 'accountant';
  }
  if (action === 'delete') {
    if (keys.includes('products.photos.delete')) return true;
    if (user.customRules) return canRole(user, 'accounting', 'delete') || canRole(user, 'accounting', 'edit');
    return role === 'accountant';
  }
  return false;
}

export function normalizeProductKey(raw) {
  const s = String(raw || '').trim().slice(0, 120);
  if (!s) return '';
  return s.replace(/[\x00-\x1f\x7f/\\]/g, '_');
}

function sanitizeDisplayFileName(rawName) {
  const base = path.basename(String(rawName || 'photo').replace(/\\/g, '/'));
  const clean = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
  return (clean || 'photo.jpg').slice(0, 120);
}

export function sanitizeDownloadBase(raw) {
  const s = String(raw || 'product')
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  return s || 'product';
}

function hasDangerSignature(buf) {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return 'فایل اجرایی (EXE/PE) مجاز نیست.';
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return 'فایل اجرایی (ELF) مجاز نیست.';
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return 'فایل اسکریپت مجاز نیست.';
  const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
  if (/<\s*svg\b|<\s*\?xml\b[^>]*svg|<\s*!\s*doctype\s+html|<\s*html\b|<\s*script\b|<\s*\?php\b/.test(head)) {
    return 'فایل‌های SVG، HTML و اسکریپت برای جلوگیری از حمله مجاز نیستند.';
  }
  return '';
}

function verifyImageMagic(buf, ext) {
  const danger = hasDangerSignature(buf);
  if (danger) return { ok: false, error: danger };
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
      ? { ok: true }
      : { ok: false, error: 'محتوای واقعی فایل تصویر JPEG معتبر نیست.' };
  }
  if (ext === '.png') {
    return buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
      ? { ok: true }
      : { ok: false, error: 'محتوای واقعی فایل تصویر PNG معتبر نیست.' };
  }
  if (ext === '.webp') {
    return buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
      ? { ok: true }
      : { ok: false, error: 'محتوای واقعی فایل تصویر WebP معتبر نیست.' };
  }
  if (ext === '.heic' || ext === '.heif') {
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
      if (HEIF_BRANDS.has(brand)) return { ok: true };
    }
    return { ok: false, error: 'محتوای واقعی فایل HEIC/HEIF معتبر نیست.' };
  }
  return { ok: false, error: 'فرمت تصویر پشتیبانی نمی‌شود.' };
}

/**
 * حذف بخش‌های APP1 (EXIF/GPS/XMP) و APP13 از فایل JPEG بدون افت کیفیت پیکسل‌ها
 */
export function stripJpegMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const parts = [buf.subarray(0, 2)]; // SOI
  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) {
      parts.push(buf.subarray(pos));
      break;
    }
    const marker = buf[pos + 1];
    // SOS (شروع داده تصویر) یا EOI — ادامه را بدون دستکاری حفظ کن
    if (marker === 0xda || marker === 0xd9) {
      parts.push(buf.subarray(pos));
      break;
    }
    // مارکرهای بدون طول (RST0-7, TEM)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(buf.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    const len = buf.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > buf.length) {
      parts.push(buf.subarray(pos));
      break;
    }
    // حذف APP1 (0xE1: EXIF/GPS/XMP) و APP13 (0xED: IPTC)
    if (marker === 0xe1 || marker === 0xed) {
      pos += 2 + len;
      continue;
    }
    parts.push(buf.subarray(pos, pos + 2 + len));
    pos += 2 + len;
  }
  return Buffer.concat(parts);
}

export function decodeProductPhotoBase64(dataBase64, fileName, { maxBytes = MAX_PRODUCT_PHOTO_BYTES, stripGps = false } = {}) {
  const displayName = sanitizeDisplayFileName(fileName);
  if (DANGEROUS_EXT_RE.test(displayName)) {
    return { ok: false, status: 400, error: 'پسوند فایل برای امنیت سامانه مجاز نیست (SVG و فایل‌های اجرایی رد می‌شوند).' };
  }
  const rawExt = path.extname(displayName).toLowerCase();
  const spec = ALLOWED_EXT_MAP[rawExt];
  if (!spec) {
    return { ok: false, status: 400, error: 'فرمت تصویر مجاز نیست. فرمت‌های مجاز: JPG، PNG، WebP و HEIC.' };
  }
  const rawB64 = String(dataBase64 || '').trim();
  if (!rawB64) return { ok: false, status: 400, error: 'محتوای تصویر خالی است.' };
  const cleaned = rawB64.includes(',') && rawB64.startsWith('data:')
    ? rawB64.slice(rawB64.indexOf(',') + 1)
    : rawB64;
  const est = Math.floor((cleaned.length * 3) / 4);
  if (est > maxBytes + 128) {
    return { ok: false, status: 413, error: `حجم عکس بیش از حد مجاز است (حداکثر ${Math.round(maxBytes / (1024 * 1024))} مگابایت).` };
  }
  let buf = Buffer.from(cleaned, 'base64');
  if (!buf.length) return { ok: false, status: 400, error: 'فایل تصویر خالی یا خراب است.' };
  if (buf.length > maxBytes) {
    return { ok: false, status: 413, error: `حجم عکس بیش از حد مجاز است (حداکثر ${Math.round(maxBytes / (1024 * 1024))} مگابایت).` };
  }
  const magic = verifyImageMagic(buf, rawExt);
  if (!magic.ok) return { ok: false, status: 400, error: magic.error };
  if (stripGps && spec.ext === '.jpg') {
    buf = stripJpegMetadata(buf);
  }
  return { ok: true, buffer: buf, mime: spec.mime, ext: spec.ext, displayName, size: buf.length };
}

// جدول CRC32 استاندارد برای ساخت فایل ZIP بدون وابستگی خارجی
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ساخت ZIP استاندارد (روش STORE — مناسب تصاویر فشرده‌شده JPG/PNG/WebP، بدون هیچ پکیج خارجی) */
export function buildZipStoreBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries || []) {
    const nameBuf = Buffer.from(String(entry.name || 'photo.jpg'), 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || []);
    const crc = crc32(dataBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); // local header signature
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lh.writeUInt16LE(0, 8); // method: STORE
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(dataBuf.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, dataBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); // central header signature
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); // UTF-8
    ch.writeUInt16LE(0, 10); // STORE
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(dataBuf.length, 20);
    ch.writeUInt32LE(dataBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function publicPhotoMeta(rec) {
  return {
    id: rec.id,
    productKey: rec.productKey,
    productName: rec.productName || '',
    productCode: rec.productCode || '',
    fileName: rec.origName || '',
    mime: rec.mime,
    ext: rec.ext,
    isCover: Boolean(rec.isCover),
    order: Number(rec.order) || 0,
    sizes: rec.sizes || { original: rec.origSize || 0 },
    uploadedBy: rec.uploadedBy || '',
    uploadedAt: rec.uploadedAt || 0,
    thumbUrl: `/api/v1/products/photos/${rec.id}/file?quality=thumb`,
    fileUrl: `/api/v1/products/photos/${rec.id}/file`,
  };
}

export function createProductPhotoStore({ dataDir }) {
  const baseDir = path.resolve(dataDir, 'product_photos');
  if (!baseDir.startsWith(path.resolve(dataDir) + path.sep)) {
    throw new Error('Invalid product_photos confinement.');
  }
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const metaFile = path.resolve(baseDir, 'meta.json');

  function readMeta() {
    try {
      if (!fs.existsSync(metaFile)) return {};
      const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeMeta(meta) {
    const tmp = `${metaFile}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, metaFile);
  }

  function safePath(storedName) {
    const base = path.basename(String(storedName || ''));
    if (!base) return '';
    const full = path.resolve(baseDir, base);
    return full.startsWith(baseDir + path.sep) ? full : '';
  }

  function unlinkQuiet(storedName) {
    const p = safePath(storedName);
    if (p && fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }

  function getOrderedList(meta, key) {
    const list = Array.isArray(meta[key]) ? meta[key] : [];
    return [...list].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || (a.uploadedAt || 0) - (b.uploadedAt || 0));
  }

  function listPhotos(productKey) {
    const key = normalizeProductKey(productKey);
    if (!key) return [];
    const meta = readMeta();
    return getOrderedList(meta, key).map(publicPhotoMeta);
  }

  function listCoverMap() {
    const meta = readMeta();
    const out = {};
    for (const [k, raw] of Object.entries(meta)) {
      const list = Array.isArray(raw) ? raw : [];
      if (!list.length) continue;
      const ordered = [...list].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      const cover = ordered.find((x) => x.isCover) || ordered[0];
      out[k] = {
        count: ordered.length,
        coverId: cover.id,
        thumbUrl: `/api/v1/products/photos/${cover.id}/file?quality=thumb`,
      };
    }
    return out;
  }

  function savePhotoFiles({ original, variants = {} }) {
    const storedOriginal = `${crypto.randomUUID()}${original.ext}`;
    fs.writeFileSync(safePath(storedOriginal), original.buffer, { mode: 0o600 });
    const stored = { original: storedOriginal };
    const sizes = { original: original.size };

    for (const q of ['thumb', 'high', 'medium', 'low']) {
      const b64 = variants?.[q];
      if (!b64) continue;
      const vRes = decodeProductPhotoBase64(b64, `${q}.jpg`, { maxBytes: 8 * 1024 * 1024, stripGps: true });
      if (!vRes.ok) continue;
      const name = `${crypto.randomUUID()}.${q}${vRes.ext}`;
      fs.writeFileSync(safePath(name), vRes.buffer, { mode: 0o600 });
      stored[q] = name;
      sizes[q] = vRes.size;
    }
    return { stored, sizes };
  }

  function addPhoto({ productKey, productName = '', productCode = '', fileName, dataBase64, variants = {}, user }) {
    const key = normalizeProductKey(productKey);
    if (!key) return { ok: false, status: 400, error: 'شناسه محصول مشخص نیست.' };
    const meta = readMeta();
    const list = getOrderedList(meta, key);
    if (list.length >= MAX_PHOTOS_PER_PRODUCT) {
      return { ok: false, status: 400, error: 'حداکثر ۱۰ عکس برای هر محصول مجاز است.' };
    }
    const orig = decodeProductPhotoBase64(dataBase64, fileName, { maxBytes: MAX_PRODUCT_PHOTO_BYTES, stripGps: false });
    if (!orig.ok) return orig;

    const { stored, sizes } = savePhotoFiles({ original: orig, variants });
    const id = `pph_${crypto.randomBytes(10).toString('hex')}`;
    const rec = {
      id,
      productKey: key,
      productName: String(productName || '').trim().slice(0, 120),
      productCode: String(productCode || '').trim().slice(0, 40),
      origName: orig.displayName,
      mime: orig.mime,
      ext: orig.ext,
      origSize: orig.size,
      stored,
      sizes,
      isCover: list.length === 0,
      order: list.length,
      uploadedBy: String(user?.name || user?.email || '').slice(0, 80),
      uploadedAt: Date.now(),
    };
    meta[key] = [...list, rec];
    writeMeta(meta);
    return { ok: true, photo: publicPhotoMeta(rec) };
  }

  function findPhoto(meta, photoId) {
    const cleanId = String(photoId || '').trim();
    if (!/^pph_[a-f0-9]{20}$/.test(cleanId)) return null;
    for (const [k, list] of Object.entries(meta)) {
      if (!Array.isArray(list)) continue;
      const idx = list.findIndex((p) => p && p.id === cleanId);
      if (idx >= 0) return { key: k, list, idx, rec: list[idx] };
    }
    return null;
  }

  function replacePhoto(photoId, { fileName, dataBase64, variants = {}, user }) {
    const meta = readMeta();
    const hit = findPhoto(meta, photoId);
    if (!hit) return { ok: false, status: 404, error: 'عکس پیدا نشد.' };
    const orig = decodeProductPhotoBase64(dataBase64, fileName, { maxBytes: MAX_PRODUCT_PHOTO_BYTES, stripGps: false });
    if (!orig.ok) return orig;

    const oldStored = hit.rec.stored || {};
    const { stored, sizes } = savePhotoFiles({ original: orig, variants });
    const updated = {
      ...hit.rec,
      origName: orig.displayName,
      mime: orig.mime,
      ext: orig.ext,
      origSize: orig.size,
      stored,
      sizes,
      uploadedBy: String(user?.name || user?.email || '').slice(0, 80),
      uploadedAt: Date.now(),
    };
    hit.list[hit.idx] = updated;
    meta[hit.key] = hit.list;
    writeMeta(meta);
    for (const f of Object.values(oldStored)) unlinkQuiet(f);
    return { ok: true, photo: publicPhotoMeta(updated) };
  }

  function reorderOrSetCover(productKey, { orderedIds = [], coverId = '' } = {}) {
    const key = normalizeProductKey(productKey);
    const meta = readMeta();
    const list = getOrderedList(meta, key);
    if (!list.length) return { ok: false, status: 404, error: 'عکسی برای این محصول ثبت نشده است.' };

    const byId = new Map(list.map((p) => [p.id, p]));
    const nextList = [];
    const seen = new Set();
    for (const id of Array.isArray(orderedIds) ? orderedIds : []) {
      if (byId.has(id) && !seen.has(id)) {
        nextList.push(byId.get(id));
        seen.add(id);
      }
    }
    for (const p of list) if (!seen.has(p.id)) nextList.push(p);

    const activeCover = coverId && byId.has(coverId) ? coverId : (nextList.find((x) => x.isCover)?.id || nextList[0].id);
    meta[key] = nextList.map((p, idx) => ({ ...p, order: idx, isCover: p.id === activeCover }));
    writeMeta(meta);
    return { ok: true, photos: meta[key].map(publicPhotoMeta) };
  }

  function deletePhoto(photoId) {
    const meta = readMeta();
    const hit = findPhoto(meta, photoId);
    if (!hit) return { ok: false, status: 404, error: 'عکس پیدا نشد.' };
    const [removed] = hit.list.splice(hit.idx, 1);
    if (hit.list.length) {
      const hasCover = hit.list.some((p) => p.isCover);
      meta[hit.key] = hit.list.map((p, idx) => ({
        ...p,
        order: idx,
        isCover: hasCover ? Boolean(p.isCover) : idx === 0,
      }));
    } else {
      delete meta[hit.key];
    }
    writeMeta(meta);
    for (const f of Object.values(removed.stored || {})) unlinkQuiet(f);
    return { ok: true, removedId: removed.id, productKey: hit.key };
  }

  function getPhotoFile(photoId, quality = 'original') {
    const meta = readMeta();
    const hit = findPhoto(meta, photoId);
    if (!hit) return { ok: false, status: 404, error: 'عکس پیدا نشد.' };
    const q = ['original', 'high', 'medium', 'low', 'thumb'].includes(quality) ? quality : 'original';
    const storedName = hit.rec.stored?.[q] || (q === 'thumb' ? hit.rec.stored?.low : '') || hit.rec.stored?.original;
    const fp = safePath(storedName);
    if (!fp || !fs.existsSync(fp)) return { ok: false, status: 404, error: 'فایل تصویر روی سرور پیدا نشد.' };
    const st = fs.statSync(fp);
    const ordered = getOrderedList(meta, hit.key);
    const idxNum = Math.max(1, ordered.findIndex((x) => x.id === hit.rec.id) + 1);
    const ext = path.extname(storedName) || hit.rec.ext || '.jpg';
    const mime = q === 'original' ? hit.rec.mime : (ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
    const dlBase = sanitizeDownloadBase(hit.rec.productCode || hit.rec.productName || hit.rec.productKey);
    const downloadName = `${dlBase}-${idxNum}${ext}`;
    const isJpeg = ext.toLowerCase() === '.jpg' || ext.toLowerCase() === '.jpeg' || mime === 'image/jpeg';
    if (isJpeg) {
      const cleanBuf = stripJpegMetadata(fs.readFileSync(fp));
      return { ok: true, filePath: fp, buffer: cleanBuf, size: cleanBuf.length, mime, downloadName, rec: hit.rec, quality: q };
    }
    return { ok: true, filePath: fp, size: st.size, mime, downloadName, rec: hit.rec, quality: q };
  }

  function buildProductZip(productKey, quality = 'original') {
    const key = normalizeProductKey(productKey);
    const meta = readMeta();
    const list = getOrderedList(meta, key);
    if (!list.length) return { ok: false, status: 404, error: 'عکسی برای دانلود وجود ندارد.' };
    const entries = [];
    for (const p of list) {
      const f = getPhotoFile(p.id, quality);
      if (!f.ok) continue;
      entries.push({ name: f.downloadName, data: f.buffer || fs.readFileSync(f.filePath) });
    }
    if (!entries.length) return { ok: false, status: 404, error: 'فایل‌های عکس در دسترس نیستند.' };
    const dlBase = sanitizeDownloadBase(list[0].productCode || list[0].productName || key);
    return {
      ok: true,
      zipName: `${dlBase}-photos.zip`,
      buffer: buildZipStoreBuffer(entries),
    };
  }

  function getStats() {
    const meta = readMeta();
    let productsCount = 0;
    let photosCount = 0;
    let totalBytes = 0;
    let displayVariantBytes = 0;
    for (const list of Object.values(meta)) {
      if (!Array.isArray(list) || !list.length) continue;
      productsCount += 1;
      for (const rec of list) {
        photosCount += 1;
        totalBytes += Number(rec.sizes?.original || rec.origSize || 0);
        for (const q of ['thumb', 'high', 'medium', 'low']) {
          if (rec.sizes?.[q]) {
            totalBytes += Number(rec.sizes[q]);
            displayVariantBytes += Number(rec.sizes[q]);
          }
        }
      }
    }
    return { productsCount, photosCount, totalBytes, displayVariantBytes };
  }

  return {
    baseDir,
    listPhotos,
    listCoverMap,
    addPhoto,
    replacePhoto,
    reorderOrSetCover,
    deletePhoto,
    getPhotoFile,
    buildProductZip,
    getStats,
  };
}
