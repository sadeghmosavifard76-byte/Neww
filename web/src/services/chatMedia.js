/**
 * سرویس رسانه و ارتباط امن چت (آپلود، فشرده‌سازی عکس، دانلود با توکن، تایپ زنده و ممیزی DM)
 */
import { safeJsonParse, sessionStore } from '../core/security.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CHAT_AUDIO_BYTES = 5 * 1024 * 1024;
export const MAX_CHAT_DOC_BYTES = 8 * 1024 * 1024;

const ALLOWED_EXT_RX = /\.(jpe?g|png|webp|webm|ogg|oga|mp3|m4a|wav|pdf|xlsx|xls|csv)$/i;
const FORBIDDEN_EXT_RX = /\.(svg|svgz|html?|xhtml|js|mjs|cjs|php\d?|exe|dll|bat|cmd|sh|ps1|py|apk|msi)$/i;

const authBlobUrlCache = new Map();

/** پاک‌سازی و ابطال تمام Object URLهای کش‌شده چت هنگام خروج یا انقضای نشست */
export function clearChatMediaCache() {
  for (const objUrl of authBlobUrlCache.values()) {
    try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
  }
  authBlobUrlCache.clear();
}

sessionStore.onExpired?.(() => {
  clearChatMediaCache();
});

function getAuthHeaders(store, extra = {}) {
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

export function validateChatFileClient(file) {
  const name = String(file?.name || 'file').trim();
  if (FORBIDDEN_EXT_RX.test(name)) {
    return { ok: false, error: 'این نوع فایل برای امنیت چت مجاز نیست.' };
  }
  if (!ALLOWED_EXT_RX.test(name)) {
    return { ok: false, error: 'فرمت فایل مجاز نیست (عکس، صدا، PDF یا اکسل).' };
  }
  const size = Number(file?.size || 0);
  const isDoc = /\.(pdf|xlsx|xls|csv)$/i.test(name);
  const max = isDoc ? MAX_CHAT_DOC_BYTES : MAX_CHAT_IMAGE_BYTES;
  if (size <= 0) return { ok: false, error: 'فایل خالی است.' };
  if (size > max) {
    return { ok: false, error: `حجم فایل از حد مجاز (${Math.round(max / (1024 * 1024))} مگابایت) بیشتر است.` };
  }
  return { ok: true };
}

/** فشرده‌سازی عکس روی گوشی پیش از ارسال (حداکثر ۱۲۸۰px) */
export async function compressImageForChat(file, { maxSide = 1280, quality = 0.78 } = {}) {
  if (!file || !String(file.type || '').startsWith('image/')) return file;
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file);
    const ratio = Math.min(1, maxSide / Math.max(bmp.width || 1, bmp.height || 1));
    if (ratio === 1 && file.size <= 350 * 1024) {
      bmp.close?.();
      return file;
    }
    const w = Math.max(1, Math.round(bmp.width * ratio));
    const h = Math.max(1, Math.round(bmp.height * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const outType = file.type === 'image/png' && file.size <= 400 * 1024 ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((res) => canvas.toBlob(res, outType, quality));
    if (!blob || blob.size >= file.size) return file;
    const ext = outType === 'image/png' ? '.png' : '.jpg';
    const cleanBase = String(file.name || 'photo').replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${cleanBase}${ext}`, { type: outType });
  } catch {
    return file;
  }
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('خواندن فایل انجام نشد.'));
    reader.readAsDataURL(blob);
  });
}

export async function uploadChatAttachment(store, { file, scope = 'channel', channelId = '', peer = '' }) {
  const isImage = String(file?.type || '').startsWith('image/');
  const processed = isImage ? await compressImageForChat(file) : file;
  const check = validateChatFileClient(processed);
  if (!check.ok) throw new Error(check.error);

  const dataBase64 = await blobToBase64(processed);
  const res = await fetch(apiUrl(store, '/chat/attachments'), {
    method: 'POST',
    headers: getAuthHeaders(store, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      dataBase64,
      fileName: processed.name || 'attachment',
      scope,
      channelId,
      peer,
    }),
  });
  const text = await res.text();
  const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) throw new Error(json?.error || `خطا در ارسال فایل (${res.status})`);
  return json.attachment;
}

/** دریافت امن پیوست با هدر Authorization و تبدیل به Object URL موقت */
export async function fetchAuthenticatedAttachmentUrl(store, rawUrl) {
  const path = String(rawUrl || '').trim();
  if (!path || !path.startsWith('/api/v1/chat/attachments/')) return '';
  if (authBlobUrlCache.has(path)) return authBlobUrlCache.get(path);

  const base = resolveServerApiBase(store).replace(/\/api\/v1\/?$/, '');
  const full = `${base}${path}`;
  const res = await fetch(full, {
    method: 'GET',
    headers: getAuthHeaders(store),
  });
  if (res.status === 401) {
    sessionStore.clear('unauthorized');
    throw new Error('نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید.');
  }
  if (!res.ok) throw new Error(res.status === 403 ? 'اجازه دیدن این فایل را ندارید.' : 'دریافت فایل ناموفق بود.');
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  authBlobUrlCache.set(path, objUrl);
  return objUrl;
}

export async function sendChatTyping(store, scopeId) {
  if (!scopeId || !sessionStore.isAuthenticated?.()) return;
  try {
    await fetch(apiUrl(store, '/chat/typing'), {
      method: 'POST',
      headers: getAuthHeaders(store, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ scopeId }),
    });
  } catch { /* silent */ }
}

export async function fetchChatTyping(store, scopeId) {
  if (!scopeId || !sessionStore.isAuthenticated?.()) return [];
  try {
    const res = await fetch(apiUrl(store, `/chat/typing?scopeId=${encodeURIComponent(scopeId)}`), {
      method: 'GET',
      headers: getAuthHeaders(store),
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json?.typing) ? json.typing : [];
  } catch {
    return [];
  }
}

/** درخواست خواندن امن گفتگوی خصوصی (برای ثبت لاگ نظارت هنگام بازدید مدیر/ناظر) */
export async function fetchPrivateDmThread(store, threadId) {
  if (!threadId || !sessionStore.isAuthenticated?.()) return null;
  const res = await fetch(apiUrl(store, `/chat/dm/${encodeURIComponent(threadId)}`), {
    method: 'GET',
    headers: getAuthHeaders(store),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  return res.json();
}
