/**
 * ذخیره‌سازی امن پیوست‌های گردش‌کار سفارش (عکس محصول، رسید پرداخت، فاکتور، بارنامه، تأیید تحویل)
 * -------------------------------------------------------------------------------------------
 * - ذخیره‌سازی خارج از مسیر عمومی وب در DATA_DIR/workflow_attachments
 * - فهرست مجاز سخت‌گیرانه + بررسی magic bytes + رد SVG/HTML/اسکریپت/اجرایی
 * - کنترل نقش و مالکیت فروشنده روی آپلود و دانلود
 * - غیرفروشنده / فروشنده‌ی دیگر فقط مجاز به دیدن product_photo اعلان انبار است
 * - مسئول بسته‌بندی فقط product_photo / freight_receipt / delivery_proof را می‌بیند و هرگز رسید پرداخت/فاکتور نمی‌بیند
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ALL_ATTACHMENT_KINDS,
  PACKER_ALLOWED_ATTACHMENT_KINDS,
  PACKER_VIEW_ATTACHMENT_KINDS,
  resolveEffectiveWorkflowRole,
  isOrderOwnedByUser,
  deriveWorkflowStage,
  isAccountingStageOrLater,
} from './workflowEngine.mjs';

export const WF_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const WF_MAX_DOC_BYTES = 8 * 1024 * 1024;
export const WF_MAX_PER_ORDER_ATTACHMENTS = 40;
export const WF_MAX_STORE_BYTES = 500 * 1024 * 1024;

const DANGEROUS_EXT_RE = /\.(svg|svgz|html?|xhtml|js|mjs|cjs|ts|jsx|tsx|php\d?|phtml|exe|dll|bat|cmd|sh|bash|zsh|ps1|py|rb|pl|jar|war|apk|msi|scr|com|vbs|hta)$/i;

const ALLOWED_EXT_MAP = Object.freeze({
  '.jpg': { mime: 'image/jpeg', isDoc: false, maxBytes: WF_MAX_IMAGE_BYTES },
  '.jpeg': { mime: 'image/jpeg', isDoc: false, maxBytes: WF_MAX_IMAGE_BYTES },
  '.png': { mime: 'image/png', isDoc: false, maxBytes: WF_MAX_IMAGE_BYTES },
  '.webp': { mime: 'image/webp', isDoc: false, maxBytes: WF_MAX_IMAGE_BYTES },
  '.pdf': { mime: 'application/pdf', isDoc: true, maxBytes: WF_MAX_DOC_BYTES },
});

function sanitizeDisplayFileName(rawName) {
  const base = path.basename(String(rawName || 'file').replace(/\\/g, '/'));
  const clean = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
  return (clean || 'attachment').slice(0, 120);
}

function hasExecutableOrMarkupSignature(buf) {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return 'فایل اجرایی (PE/EXE) مجاز نیست.';
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return 'فایل اجرایی (ELF) مجاز نیست.';
  }
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return 'فایل اسکریپت مجاز نیست.';
  const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
  if (/<\s*svg\b|<\s*\?xml\b[^>]*svg|<\s*!\s*doctype\s+html|<\s*html\b|<\s*script\b|<\s*\?php\b/.test(head)) {
    return 'فایل‌های SVG، HTML یا اسکریپت مجاز نیستند.';
  }
  return '';
}

function verifyMagicBytes(buf, ext) {
  const danger = hasExecutableOrMarkupSignature(buf);
  if (danger) return { ok: false, error: danger };

  if (ext === '.jpg' || ext === '.jpeg') {
    const ok = buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی تصویر JPEG معتبر نیست.' };
  }
  if (ext === '.png') {
    const ok =
      buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی تصویر PNG معتبر نیست.' };
  }
  if (ext === '.webp') {
    const ok =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی تصویر WebP معتبر نیست.' };
  }
  if (ext === '.pdf') {
    const ok = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل PDF معتبر نیست.' };
  }
  return { ok: false, error: 'فرمت فایل پشتیبانی نمی‌شود.' };
}

export function decodeWorkflowAttachmentInput({ dataBase64, fileName, kind }) {
  const cleanKind = String(kind || '').trim();
  if (!ALL_ATTACHMENT_KINDS.includes(cleanKind)) {
    return { ok: false, status: 400, error: 'نوع پیوست گردش‌کار معتبر نیست.' };
  }
  const displayName = sanitizeDisplayFileName(fileName);
  if (DANGEROUS_EXT_RE.test(displayName)) {
    return { ok: false, status: 400, error: 'پسوند فایل مجاز نیست.' };
  }
  const ext = path.extname(displayName).toLowerCase();
  const spec = ALLOWED_EXT_MAP[ext];
  if (!spec) {
    return { ok: false, status: 400, error: 'فرمت مجاز: تصویر (JPG/PNG/WebP) یا PDF.' };
  }
  const rawB64 = String(dataBase64 || '').trim();
  if (!rawB64) return { ok: false, status: 400, error: 'محتوای فایل خالی است.' };
  const cleaned = rawB64.includes(',') && rawB64.startsWith('data:')
    ? rawB64.slice(rawB64.indexOf(',') + 1)
    : rawB64;
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
  if (estimatedBytes > spec.maxBytes + 64) {
    return {
      ok: false,
      status: 413,
      error: `حجم فایل بیش از حد مجاز است (حداکثر ${Math.round(spec.maxBytes / (1024 * 1024))} مگابایت).`,
    };
  }
  let buf;
  try {
    buf = Buffer.from(cleaned, 'base64');
  } catch {
    return { ok: false, status: 400, error: 'کدگذاری فایل نامعتبر است.' };
  }
  if (!buf || !buf.length) return { ok: false, status: 400, error: 'فایل خالی یا خراب است.' };
  if (buf.length > spec.maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `حجم فایل بیش از حد مجاز است (حداکثر ${Math.round(spec.maxBytes / (1024 * 1024))} مگابایت).`,
    };
  }
  const magic = verifyMagicBytes(buf, ext);
  if (!magic.ok) return { ok: false, status: 400, error: magic.error };

  return {
    ok: true,
    buffer: buf,
    ext,
    displayName,
    kind: cleanKind,
    mime: spec.mime,
    size: buf.length,
  };
}

export function canUploadWorkflowAttachment(user, order, kind) {
  const wfRole = resolveEffectiveWorkflowRole(user);
  if (wfRole === 'admin' || wfRole === 'accountant') return true;
  if (wfRole === 'packer') {
    return PACKER_ALLOWED_ATTACHMENT_KINDS.has(kind);
  }
  if (wfRole === 'seller') {
    if (!order || !isOrderOwnedByUser(order, user)) return false;
    return kind === 'product_photo' || kind === 'payment_receipt' || kind === 'invoice';
  }
  return false;
}

export function canDownloadWorkflowAttachment(user, record, order) {
  const wfRole = resolveEffectiveWorkflowRole(user);
  if (wfRole === 'admin') return true;
  if (wfRole === 'accountant') {
    if (record.kind === 'payment_receipt' || record.kind === 'invoice') {
      if (!order || !isAccountingStageOrLater(deriveWorkflowStage(order))) return false;
    }
    return true;
  }
  if (wfRole === 'packer') {
    if (record.hideFromPacker === true) return false;
    return PACKER_VIEW_ATTACHMENT_KINDS.has(record.kind);
  }
  if (wfRole === 'seller') {
    if (order && isOrderOwnedByUser(order, user)) return true;
    // سایر فروشنده‌ها فقط می‌توانند عکس محصولِ اعلان فعال انبار را ببینند
    if (record.kind === 'product_photo') {
      const bcPhotos = order?.workflow?.broadcast?.photos;
      if (order?.workflow?.broadcast?.active && Array.isArray(bcPhotos)) {
        if (bcPhotos.some((p) => p && p.id === record.id)) return true;
      }
    }
    return false;
  }
  return false;
}

export function createWorkflowAttachmentStore({ dataDir }) {
  const baseDir = path.resolve(dataDir, 'workflow_attachments');
  if (!baseDir.startsWith(path.resolve(dataDir) + path.sep)) {
    throw new Error('Invalid workflow_attachments confinement.');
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

  function resolveStoredFile(storedName) {
    const safeName = path.basename(String(storedName || ''));
    const full = path.resolve(baseDir, safeName);
    if (!full.startsWith(baseDir + path.sep)) return '';
    return full;
  }

  const lockDir = path.resolve(baseDir, '.meta.lock');

  function acquireMetaLock() {
    const start = Date.now();
    while (true) {
      try {
        fs.mkdirSync(lockDir, { mode: 0o700 });
        return true;
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          try {
            const st = fs.statSync(lockDir);
            if (Date.now() - st.mtimeMs > 10_000) {
              fs.rmdirSync(lockDir);
              continue;
            }
          } catch { /* ignore stale stat race */ }
          if (Date.now() - start > 3000) return false;
          const waitUntil = Date.now() + 10;
          while (Date.now() < waitUntil) { /* brief spin wait */ }
          continue;
        }
        return false;
      }
    }
  }

  function releaseMetaLock() {
    try { fs.rmdirSync(lockDir); } catch { /* ignore */ }
  }

  function saveAttachment({ dataBase64, fileName, kind, hideFromPacker = false, order, user }) {
    const decoded = decodeWorkflowAttachmentInput({ dataBase64, fileName, kind });
    if (!decoded.ok) return decoded;
    if (!order || !order.id) return { ok: false, status: 404, error: 'سفارش یافت نشد.' };
    if (!canUploadWorkflowAttachment(user, order, decoded.kind)) {
      return { ok: false, status: 403, error: 'اجازه بارگذاری این نوع پیوست روی این سفارش را ندارید.' };
    }

    const wfRole = resolveEffectiveWorkflowRole(user);
    const id = `wfa_${crypto.randomBytes(12).toString('hex')}`;
    const storedName = `${crypto.randomUUID()}${decoded.ext}`;
    const targetPath = resolveStoredFile(storedName);
    if (!targetPath) return { ok: false, status: 500, error: 'خطا در مسیر ذخیره‌سازی پیوست.' };

    const isHideableDoc = decoded.kind === 'payment_receipt' || decoded.kind === 'invoice';
    const hideFlag = isHideableDoc && wfRole !== 'packer' ? Boolean(hideFromPacker) : false;

    const locked = acquireMetaLock();
    if (!locked) {
      return { ok: false, status: 503, error: 'سرور در حال ذخیره فایل دیگری است؛ لحظه‌ای بعد دوباره تلاش کنید.' };
    }
    let fileWritten = false;
    try {
      const meta = readMeta();
      const orderIdStr = String(order.id);
      let orderCount = 0;
      let totalBytes = 0;
      for (const rec of Object.values(meta)) {
        if (!rec || typeof rec !== 'object') continue;
        if (String(rec.orderId) === orderIdStr) orderCount += 1;
        totalBytes += Number(rec.size) || 0;
      }
      if (orderCount >= WF_MAX_PER_ORDER_ATTACHMENTS) {
        return {
          ok: false,
          status: 429,
          error: `سقف مجاز تعداد پیوست برای هر سفارش (${WF_MAX_PER_ORDER_ATTACHMENTS} فایل) تکمیل شده است.`,
        };
      }
      if (totalBytes + decoded.size > WF_MAX_STORE_BYTES) {
        return {
          ok: false,
          status: 507,
          error: 'فضای ذخیره‌سازی پیوست‌های گردش‌کار تکمیل شده است.',
        };
      }

      fs.writeFileSync(targetPath, decoded.buffer, { mode: 0o600 });
      fileWritten = true;
      const record = {
        id,
        storedName,
        fileName: decoded.displayName,
        kind: decoded.kind,
        mime: decoded.mime,
        size: decoded.size,
        hideFromPacker: hideFlag,
        orderId: orderIdStr,
        uploadedBy: String(user?.name || user?.email || '').slice(0, 80),
        uploadedById: String(user?.uid || user?.id || '').slice(0, 80),
        uploadedByEmail: String(user?.email || '').slice(0, 120),
        uploadedAt: Date.now(),
      };
      meta[id] = record;
      writeMeta(meta);
      return {
        ok: true,
        attachment: {
          id: record.id,
          kind: record.kind,
          mime: record.mime,
          fileName: record.fileName,
          size: record.size,
          hideFromPacker: record.hideFromPacker,
          orderId: record.orderId,
          url: `/api/v1/workflow/attachments/${record.id}`,
        },
      };
    } catch {
      if (fileWritten) {
        try { fs.unlinkSync(targetPath); } catch { /* ignore */ }
      }
      return { ok: false, status: 500, error: 'ذخیره‌سازی فایل پیوست ناموفق بود.' };
    } finally {
      releaseMetaLock();
    }
  }

  function resolveMetaByIds(ids, orderId) {
    if (!Array.isArray(ids) || !ids.length) return [];
    const meta = readMeta();
    const out = [];
    for (const rawId of ids.slice(0, 10)) {
      const id = String(rawId || '').trim();
      if (!/^wfa_[a-f0-9]{24}$/.test(id)) continue;
      const rec = meta[id];
      if (!rec || rec.orderId !== String(orderId)) continue;
      out.push({
        id: rec.id,
        kind: rec.kind,
        fileName: rec.fileName,
        mime: rec.mime,
        size: rec.size,
        hideFromPacker: Boolean(rec.hideFromPacker),
        url: `/api/v1/workflow/attachments/${rec.id}`,
      });
    }
    return out;
  }

  function getAttachmentForUser(id, user, getOrderById) {
    const cleanId = String(id || '').trim();
    if (!/^wfa_[a-f0-9]{24}$/.test(cleanId)) {
      return { ok: false, status: 404, error: 'پیوست یافت نشد.' };
    }
    const meta = readMeta();
    const rec = meta[cleanId];
    if (!rec) return { ok: false, status: 404, error: 'پیوست یافت نشد.' };
    const order = typeof getOrderById === 'function' ? getOrderById(rec.orderId) : null;
    if (!canDownloadWorkflowAttachment(user, rec, order)) {
      return { ok: false, status: 403, error: 'اجازه مشاهده این فایل پیوست را ندارید.' };
    }
    const filePath = resolveStoredFile(rec.storedName);
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, status: 404, error: 'فایل پیوست روی سرور یافت نشد.' };
    }
    return { ok: true, record: rec, filePath };
  }

  return { saveAttachment, resolveMetaByIds, getAttachmentForUser, baseDir };
}
