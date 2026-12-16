/**
 * سرویس تولید PDF واقعی با `pdf-lib` (`web/vendor/pdflib/pdf-lib.min.js`)
 *
 * - در مرورگر: خطوط فارسی راست‌به‌چپ روی Canvas با کیفیت بالا (A4) رسم و به‌صورت PNG
 *   درون سند واقعی PDFDocument (pdf-lib) درج می‌شوند تا متن فارسی کاملاً خوانا و بدون به‌هم‌ریختگی باشد.
 * - در محیط Node/تست یا در صورت نبود Canvas: یک سند معتبر `%PDF` توسط `PDFLib` ساخته می‌شود.
 */

import { cleanText } from '../core/security.js';
import { faNumber, toJalaliISO } from '../core/jalali.js';

let cachedPdfLibPromise = null;

async function ensurePdfLib() {
  if (globalThis.PDFLib?.PDFDocument) return globalThis.PDFLib;
  if (typeof document === 'undefined') {
    if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
    const mod = await import('../../vendor/pdflib/pdf-lib.min.js');
    return globalThis.PDFLib || mod?.default || mod;
  }
  if (!cachedPdfLibPromise) {
    cachedPdfLibPromise = (async () => {
      const targetUrl = new URL('../../vendor/pdflib/pdf-lib.min.js', import.meta.url);
      if (typeof window !== 'undefined' && targetUrl.origin !== window.location.origin) {
        return null;
      }
      await new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = targetUrl.href;
        sc.onload = resolve;
        sc.onerror = reject;
        document.head.appendChild(sc);
      });
      return globalThis.PDFLib || null;
    })();
  }
  return cachedPdfLibPromise;
}

function wrapTextLines(ctx2d, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i += 1) {
    const next = `${cur} ${words[i]}`;
    if (ctx2d.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      lines.push(cur);
      cur = words[i];
    }
  }
  lines.push(cur);
  return lines;
}

async function loadBrandLogoForPdf() {
  if (typeof Image === 'undefined') return null;
  try {
    const imgUrl = new URL('../../assets/emperor-logo-192.png', import.meta.url).href;
    return await new Promise((resolve) => {
      const img = new Image();
      const timer = setTimeout(() => resolve(null), 1200);
      img.onload = () => {
        clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = imgUrl;
    });
  } catch {
    return null;
  }
}

function renderPersianPagesToPngDataUrls({ title = '', subtitle = '', rows = [], footer = '', logoImg = null }) {
  const W = 1240;
  const H = 1754;
  const padX = 72;
  const maxTextW = W - padX * 2;
  const pages = [];

  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);
    g.direction = 'rtl';
    g.textAlign = 'right';
    return { c, g };
  };

  let pageNum = 1;
  let { c, g } = makeCanvas();

  const drawHeader = (ctx2d, isFirst) => {
    ctx2d.fillStyle = '#5a0e24';
    ctx2d.fillRect(0, 0, W, isFirst ? 154 : 92);
    const logoSize = isFirst ? 76 : 52;
    const textRightOffset = logoImg ? padX + logoSize + 18 : padX;
    if (logoImg) {
      const ly = isFirst ? 36 : 20;
      const lx = W - padX - logoSize;
      ctx2d.drawImage(logoImg, lx, ly, logoSize, logoSize);
    }
    ctx2d.fillStyle = '#fff9f0';
    ctx2d.font = 'bold 34px Vazirmatn, Tahoma, sans-serif';
    ctx2d.fillText(cleanText(title || 'گزارش امپراطور چرم', 100), W - textRightOffset, isFirst ? 66 : 56);
    if (isFirst && subtitle) {
      ctx2d.fillStyle = '#f3d9a4';
      ctx2d.font = '22px Vazirmatn, Tahoma, sans-serif';
      ctx2d.fillText(cleanText(subtitle, 140), W - textRightOffset, 112);
    }
    ctx2d.fillStyle = '#e7d5b5';
    ctx2d.font = '20px Vazirmatn, Tahoma, sans-serif';
    ctx2d.textAlign = 'left';
    ctx2d.fillText(`صفحه ${faNumber(pageNum)} · ${toJalaliISO()}`, padX, 54);
    ctx2d.textAlign = 'right';
    return isFirst ? 200 : 136;
  };

  let y = drawHeader(g, true);
  const maxBottom = H - 110;

  for (const rawRow of rows || []) {
    const rowObj = typeof rawRow === 'string' ? { text: rawRow } : rawRow || {};
    const isHeading = Boolean(rowObj.heading);
    const isMuted = Boolean(rowObj.muted);
    g.font = isHeading ? 'bold 26px Vazirmatn, Tahoma, sans-serif' : '22px Vazirmatn, Tahoma, sans-serif';
    const wrapped = wrapTextLines(g, cleanText(rowObj.text || '', 400), maxTextW - 24);
    const blockH = wrapped.length * (isHeading ? 38 : 34) + (isHeading ? 18 : 12);

    if (y + blockH > maxBottom) {
      pages.push(c.toDataURL('image/png'));
      pageNum += 1;
      ({ c, g } = makeCanvas());
      y = drawHeader(g, false);
    }

    if (rowObj.divider) {
      g.strokeStyle = '#d8cfd2';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(padX, y - 6);
      g.lineTo(W - padX, y - 6);
      g.stroke();
      y += 14;
    }

    g.fillStyle = isHeading ? '#5a0e24' : isMuted ? '#665b5e' : '#1f1619';
    g.font = isHeading ? 'bold 26px Vazirmatn, Tahoma, sans-serif' : '22px Vazirmatn, Tahoma, sans-serif';
    for (const line of wrapped) {
      g.fillText(line, W - padX, y);
      y += isHeading ? 38 : 34;
    }
    y += isHeading ? 10 : 6;
  }

  if (footer) {
    g.fillStyle = '#665b5e';
    g.font = '20px Vazirmatn, Tahoma, sans-serif';
    g.fillText(cleanText(footer, 180), W - padX, H - 46);
  }
  pages.push(c.toDataURL('image/png'));
  return pages;
}

/**
 * ساخت فایل PDF استاندارد از سطرهای فارسی با `pdf-lib`
 * @returns {Promise<Uint8Array>}
 */
export async function generatePersianPdfBytes({
  title = 'گزارش امپراطور چرم',
  subtitle = '',
  rows = [],
  footer = '',
} = {}) {
  const PDFLib = await ensurePdfLib();
  if (!PDFLib?.PDFDocument) {
    throw new Error('کتابخانه pdf-lib در دسترس نیست.');
  }

  const pdfDoc = await PDFLib.PDFDocument.create();
  pdfDoc.setTitle(cleanText(title, 100));
  pdfDoc.setCreator('Emperor Leather System');

  const canCanvas =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    Boolean(document.createElement('canvas')?.getContext?.('2d'));

  if (canCanvas) {
    const logoImg = await loadBrandLogoForPdf();
    const pngDataUrls = renderPersianPagesToPngDataUrls({ title, subtitle, rows, footer, logoImg });
    for (const dataUrl of pngDataUrls) {
      const pngImage = await pdfDoc.embedPng(dataUrl);
      const page = pdfDoc.addPage([595.28, 841.89]); // A4 pt
      page.drawImage(pngImage, {
        x: 0,
        y: 0,
        width: 595.28,
        height: 841.89,
      });
    }
  } else {
    // Fallback ساختاریافته در محیط تست بدون DOM/Canvas
    const page = pdfDoc.addPage([595.28, 841.89]);
    page.drawText('Emperor Leather PDF Export', { x: 40, y: 800, size: 14 });
    let py = 770;
    for (const r of (rows || []).slice(0, 35)) {
      const txt = typeof r === 'string' ? r : r?.text || '';
      const asciiSafe = String(txt).replace(/[^\x20-\x7E]/g, '?').slice(0, 88);
      if (asciiSafe) {
        page.drawText(asciiSafe, { x: 40, y: py, size: 10 });
        py -= 18;
      }
      if (py < 60) break;
    }
  }

  return pdfDoc.save();
}
