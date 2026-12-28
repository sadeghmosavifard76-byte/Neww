const TEST_HOST_RE = /(^|[-.])(test|staging|qa)([-.]|$)/i;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
const RISKY_PATH_RE = /(?:^|\/)(?:logout|signout|delete|remove|destroy|archive|restore|cancel|payment|pay|settle|checkout|import|export|download|upload|send|submit|confirm|approve|reject)(?:\/|$)/i;

export const DEFAULT_PRODUCTION_ORIGIN = 'https://emperor-leather.weblines.ir';

export function validateAuditTarget(raw, { allowNonTestHost = false, productionOrigin = DEFAULT_PRODUCTION_ORIGIN } = {}) {
  const value = String(raw || '').trim();
  if (!value) throw new Error('QA_BASE_URL تنظیم نشده است.');
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('فقط HTTP/HTTPS مجاز است.');
  if (url.username || url.password) throw new Error('قرار دادن اطلاعات ورود در URL ممنوع است.');
  if (url.protocol !== 'https:' && !LOOPBACK.has(url.hostname)) throw new Error('برای دامنه عمومی فقط HTTPS مجاز است.');
  if (url.origin === productionOrigin) throw new Error('اجرای تست روی سرور اصلی مطلقاً ممنوع است.');
  if (!LOOPBACK.has(url.hostname) && !TEST_HOST_RE.test(url.hostname) && !allowNonTestHost) {
    throw new Error('برای جلوگیری از اجرای ناخواسته روی نسخه اصلی، دامنه باید شامل test/staging/qa باشد.');
  }
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return {
    appUrl: `${url.origin}${url.pathname === '/' ? '' : url.pathname}`,
    origin: url.origin,
    hostname: url.hostname,
  };
}

export function classifyAuditLink(raw, pageUrl, siteOrigin, {
  checkExternal = false,
  productionOrigin = DEFAULT_PRODUCTION_ORIGIN,
} = {}) {
  const href = String(raw || '').trim();
  if (!href) return { action: 'skip', status: 'blocked', hrefType: 'invalid', reason: 'href خالی است.' };
  if (/^mailto:/i.test(href)) return { action: 'skip', status: 'inventory_only', hrefType: 'mailto', reason: 'طرح ایمیل معتبر است؛ برای جلوگیری از ارسال باز نشد.' };
  if (/^tel:/i.test(href)) return { action: 'skip', status: 'inventory_only', hrefType: 'tel', reason: 'طرح تماس معتبر است؛ تماس واقعی برقرار نشد.' };
  if (/^javascript:/i.test(href) || /^(?:data|file|blob):/i.test(href)) {
    return { action: 'skip', status: 'blocked', hrefType: 'invalid', reason: 'پروتکل اجرایی/محلی ناامن مسدود شد.' };
  }
  if (href.startsWith('#')) return { action: 'anchor', hrefType: 'hash', hash: href.slice(1) };

  let url;
  try { url = new URL(href, pageUrl); }
  catch { return { action: 'skip', status: 'failed', hrefType: 'invalid', reason: 'آدرس لینک قابل تجزیه نیست.' }; }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return { action: 'skip', status: 'blocked', hrefType: 'invalid', reason: 'پروتکل لینک پشتیبانی نمی‌شود.' };
  }
  if (url.username || url.password) {
    return { action: 'skip', status: 'blocked', hrefType: 'invalid', reason: 'لینک دارای اطلاعات ورود در URL است و باز نشد.' };
  }

  const isProduction = url.origin === productionOrigin && url.origin !== siteOrigin;
  if (isProduction) {
    return { action: 'skip', status: 'blocked', hrefType: 'external', hrefPath: `/${url.hostname}`, reason: 'لینک به سرور اصلی اشاره می‌کند؛ برای حفاظت از داده واقعی باز نشد.' };
  }

  if (url.origin === siteOrigin) {
    if (url.search) return { action: 'skip', status: 'inventory_only', hrefType: 'internal', hrefPath: url.pathname, reason: 'لینک دارای query است؛ برای جلوگیری از ارسال شناسه/پارامتر حساس درخواست خودکار نشد.' };
    if (/\/api(?:\/|$)/i.test(url.pathname) || RISKY_PATH_RE.test(url.pathname)) {
      return { action: 'skip', status: 'blocked', hrefType: 'internal', hrefPath: url.pathname, reason: 'مسیر API یا دارای نام عملیات تغییردهنده است؛ درخواست خودکار اجرا نشد.' };
    }
    return { action: 'get', hrefType: 'internal', hrefPath: url.pathname, url: url.href };
  }

  if (!checkExternal) {
    return { action: 'skip', status: 'inventory_only', hrefType: 'external', hrefPath: `/${url.hostname}`, reason: 'لینک خارجی فهرست شد؛ بررسی شبکه‌ای خارجی به‌صورت پیش‌فرض خاموش است.' };
  }
  return { action: 'head', hrefType: 'external', hrefPath: `/${url.hostname}`, url: url.href };
}


export function sanitizeAuditPath(value, baseUrl = 'https://audit.invalid') {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, baseUrl);
    let decoded = url.pathname;
    try { decoded = decodeURIComponent(decoded); } catch { /* preserve malformed escapes */ }
    decoded = decoded
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/[id]')
      .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[شماره]')
      .replace(/\/\d{5,}(?=\/|$)/g, '/[id]')
      .replace(/\s+/g, ' ');
    return decoded.startsWith('/') ? decoded.slice(0, 180) : `/${decoded.slice(0, 179)}`;
  } catch {
    return raw.split(/[?#]/, 1)[0].slice(0, 180);
  }
}

export function normalizeAuditSearch(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase('fa').replace(/[\u200c\s]+/g, ' ').trim();
}

export function summarizeAuditElements(elements = [], runtimeErrors = 0) {
  const rows = Array.isArray(elements) ? elements : [];
  const count = (type) => rows.filter((x) => x?.type === type).length;
  const statusCount = (status) => rows.filter((x) => x?.status === status).length;
  return {
    pages: count('route'),
    buttons: count('button'),
    links: count('link'),
    forms: count('form'),
    passed: statusCount('tested'),
    failed: statusCount('failed') + Math.max(0, Number(runtimeErrors) || 0),
    skipped: statusCount('skipped') + statusCount('blocked'),
    inventoryOnly: statusCount('inventory_only'),
    disabled: statusCount('disabled'),
    brokenLinks: rows.filter((x) => x?.type === 'link' && x?.status === 'failed').length,
  };
}
