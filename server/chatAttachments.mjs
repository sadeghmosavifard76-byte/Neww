/**
 * ذخیره‌سازی امن پیوست‌های چت (صدا، عکس، PDF، اکسل) خارج از مسیر عمومی وب
 * -------------------------------------------------------------------------
 * - فهرست مجاز سخت‌گیرانه (whitelist) + بررسی واقعی محتوا (magic bytes)
 * - رد صریح SVG، HTML، اسکریپت‌ها و فایل‌های اجرایی (MZ / ELF / shebang)
 * - نام فایل تصادفی UUID روی دیسک؛ جلوگیری از path traversal با بررسی مرز پوشه
 * - محدودیت حجم مستقل برای تصویر/صدا (۵MB) و سند (۸MB)
 * - ثبت متادیتا در DATA_DIR/chat_attachments/meta.json به‌صورت اتمیک
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dmThreadIdFor, isUserParticipantInThreadId, canSuperviseChats } from './chatSecurity.mjs';
import { isPackerUser } from './workflowEngine.mjs';

export const CHAT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const CHAT_MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const CHAT_MAX_DOC_BYTES = 8 * 1024 * 1024;

const DANGEROUS_EXT_RE = /\.(svg|svgz|html?|xhtml|js|mjs|cjs|ts|jsx|tsx|php\d?|phtml|exe|dll|bat|cmd|sh|bash|zsh|ps1|py|rb|pl|jar|war|apk|msi|scr|com|vbs|hta)$/i;

const ALLOWED_EXT_MAP = Object.freeze({
  '.jpg': { kind: 'image', mime: 'image/jpeg', maxBytes: CHAT_MAX_IMAGE_BYTES },
  '.jpeg': { kind: 'image', mime: 'image/jpeg', maxBytes: CHAT_MAX_IMAGE_BYTES },
  '.png': { kind: 'image', mime: 'image/png', maxBytes: CHAT_MAX_IMAGE_BYTES },
  '.webp': { kind: 'image', mime: 'image/webp', maxBytes: CHAT_MAX_IMAGE_BYTES },
  '.webm': { kind: 'audio', mime: 'audio/webm', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.ogg': { kind: 'audio', mime: 'audio/ogg', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.oga': { kind: 'audio', mime: 'audio/ogg', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.m4a': { kind: 'audio', mime: 'audio/mp4', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.wav': { kind: 'audio', mime: 'audio/wav', maxBytes: CHAT_MAX_AUDIO_BYTES },
  '.pdf': { kind: 'file', mime: 'application/pdf', maxBytes: CHAT_MAX_DOC_BYTES },
  '.xlsx': { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', maxBytes: CHAT_MAX_DOC_BYTES },
  '.xls': { kind: 'file', mime: 'application/vnd.ms-excel', maxBytes: CHAT_MAX_DOC_BYTES },
  '.csv': { kind: 'file', mime: 'text/csv; charset=utf-8', maxBytes: CHAT_MAX_DOC_BYTES },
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
    return 'فایل‌های SVG، HTML یا اسکریپت برای جلوگیری از حمله مجاز نیستند.';
  }
  return '';
}

function verifyMagicBytes(buf, ext) {
  const danger = hasExecutableOrMarkupSignature(buf);
  if (danger) return { ok: false, error: danger };

  const b = buf;
  if (ext === '.jpg' || ext === '.jpeg') {
    const ok = b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل تصویر JPEG معتبر نیست.' };
  }
  if (ext === '.png') {
    const ok =
      b.length >= 8 &&
      b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل تصویر PNG معتبر نیست.' };
  }
  if (ext === '.webp') {
    const ok =
      b.length >= 12 &&
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل تصویر WebP معتبر نیست.' };
  }
  if (ext === '.pdf') {
    const ok = b.length >= 5 && b.subarray(0, 5).toString('ascii') === '%PDF-';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل PDF معتبر نیست.' };
  }
  if (ext === '.xlsx') {
    const ok = b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
    if (!ok) return { ok: false, error: 'محتوای واقعی فایل اکسل XLSX معتبر نیست.' };
    return { ok: true };
  }
  if (ext === '.xls') {
    const ok =
      b.length >= 8 &&
      b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 &&
      b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل اکسل XLS معتبر نیست.' };
  }
  if (ext === '.csv') {
    if (b.includes(0x00)) return { ok: false, error: 'فایل CSV شامل بایت نامعتبر است.' };
    const txt = b.subarray(0, Math.min(b.length, 4096)).toString('utf8').toLowerCase();
    if (/<\s*(script|svg|iframe|object|embed|html)\b/.test(txt)) {
      return { ok: false, error: 'محتوای HTML/اسکریپت داخل فایل CSV مجاز نیست.' };
    }
    return { ok: true };
  }
  if (ext === '.webm') {
    const ok = b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل صوتی WebM معتبر نیست.' };
  }
  if (ext === '.ogg' || ext === '.oga') {
    const ok = b.length >= 4 && b.subarray(0, 4).toString('ascii') === 'OggS';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل صوتی OGG معتبر نیست.' };
  }
  if (ext === '.mp3') {
    const ok =
      b.length >= 3 &&
      (b.subarray(0, 3).toString('ascii') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0));
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل صوتی MP3 معتبر نیست.' };
  }
  if (ext === '.m4a') {
    const ok = b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل صوتی M4A معتبر نیست.' };
  }
  if (ext === '.wav') {
    const ok =
      b.length >= 12 &&
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WAVE';
    return ok ? { ok: true } : { ok: false, error: 'محتوای واقعی فایل صوتی WAV معتبر نیست.' };
  }
  return { ok: false, error: 'نوع فایل پشتیبانی نمی‌شود.' };
}

export function decodeChatAttachmentInput({ dataBase64, fileName }) {
  const displayName = sanitizeDisplayFileName(fileName);
  if (DANGEROUS_EXT_RE.test(displayName)) {
    return { ok: false, status: 400, error: 'پسوند فایل برای امنیت چت مجاز نیست.' };
  }
  const ext = path.extname(displayName).toLowerCase();
  const spec = ALLOWED_EXT_MAP[ext];
  if (!spec) {
    return { ok: false, status: 400, error: 'فرمت فایل مجاز نیست. فرمت‌های مجاز: تصویر (JPG/PNG/WebP)، صدا، PDF و اکسل.' };
  }
  const rawB64 = String(dataBase64 || '').trim();
  if (!rawB64) {
    return { ok: false, status: 400, error: 'محتوای فایل خالی است.' };
  }
  const cleaned = rawB64.includes(',') && rawB64.startsWith('data:')
    ? rawB64.slice(rawB64.indexOf(',') + 1)
    : rawB64;
  // جلوگیری از مصرف حافظه بی‌مورد پیش از decode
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
    return { ok: false, status: 400, error: 'فرمت کدگذاری فایل نامعتبر است.' };
  }
  if (!buf || !buf.length) {
    return { ok: false, status: 400, error: 'فایل خالی یا خراب است.' };
  }
  if (buf.length > spec.maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `حجم فایل بیش از حد مجاز است (حداکثر ${Math.round(spec.maxBytes / (1024 * 1024))} مگابایت).`,
    };
  }
  const magic = verifyMagicBytes(buf, ext);
  if (!magic.ok) {
    return { ok: false, status: 400, error: magic.error };
  }
  return {
    ok: true,
    buffer: buf,
    ext,
    displayName,
    kind: spec.kind,
    mime: spec.mime,
    size: buf.length,
  };
}

export function createChatAttachmentStore({ dataDir }) {
  const baseDir = path.resolve(dataDir, 'chat_attachments');
  if (!baseDir.startsWith(path.resolve(dataDir) + path.sep)) {
    throw new Error('Invalid chat_attachments confinement.');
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

  function saveAttachment({ dataBase64, fileName, scope = 'channel', channelId = '', peer = '', user }) {
    const decoded = decodeChatAttachmentInput({ dataBase64, fileName });
    if (!decoded.ok) return decoded;

    const cleanScope = scope === 'dm' ? 'dm' : 'channel';
    const cleanPeer = String(peer || '').trim().slice(0, 80);
    const dmThreadId = cleanScope === 'dm' ? dmThreadIdFor(user?.name || '', cleanPeer) : '';
    if (cleanScope === 'dm' && !dmThreadId) {
      return { ok: false, status: 400, error: 'گیرنده پیام خصوصی مشخص نیست.' };
    }

    const id = `att_${crypto.randomBytes(12).toString('hex')}`;
    const storedName = `${crypto.randomUUID()}${decoded.ext}`;
    const targetPath = resolveStoredFile(storedName);
    if (!targetPath) return { ok: false, status: 500, error: 'خطا در مسیر ذخیره‌سازی پیوست.' };

    fs.writeFileSync(targetPath, decoded.buffer, { mode: 0o600 });
    const meta = readMeta();
    const record = {
      id,
      storedName,
      fileName: decoded.displayName,
      kind: decoded.kind,
      mime: decoded.mime,
      size: decoded.size,
      scope: cleanScope,
      channelId: cleanScope === 'channel' ? String(channelId || 'ch_general').slice(0, 64) : '',
      dmThreadId,
      uploadedBy: String(user?.name || user?.email || '').slice(0, 80),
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
        scope: record.scope,
        dmThreadId: record.dmThreadId,
        url: `/api/v1/chat/attachments/${record.id}`,
      },
    };
  }

  function getAttachmentForUser(id, user) {
    const cleanId = String(id || '').trim();
    if (!/^att_[a-f0-9]{24}$/.test(cleanId)) {
      return { ok: false, status: 404, error: 'پیوست یافت نشد.' };
    }
    const meta = readMeta();
    const rec = meta[cleanId];
    if (!rec) return { ok: false, status: 404, error: 'پیوست یافت نشد.' };

    if (isPackerUser(user)) {
      const chId = String(rec.channelId || '').toLowerCase();
      if (rec.hideFromPacker === true || chId === 'ch_support' || rec.scope === 'support') {
        return { ok: false, status: 403, error: 'نقش بسته‌بندی اجازه دانلود پیوست پشتیبانی را ندارد.' };
      }
    }
    let requiresAudit = false;
    if (rec.scope === 'dm') {
      const isMember = isUserParticipantInThreadId(rec.dmThreadId, user);
      if (!isMember) {
        if (!canSuperviseChats(user)) {
          return { ok: false, status: 403, error: 'اجازه دسترسی به فایل این گفتگوی خصوصی را ندارید.' };
        }
        requiresAudit = true;
      }
    }
    const filePath = resolveStoredFile(rec.storedName);
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, status: 404, error: 'فایل پیوست روی سرور یافت نشد.' };
    }
    return { ok: true, record: rec, filePath, requiresAudit };
  }

  return { saveAttachment, getAttachmentForUser, baseDir };
}
