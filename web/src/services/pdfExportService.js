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

function renderPersianPagesToPngDataUrls({
  title = '',
  subtitle = '',
  rows = [],
  footer = '',
  logoImg = null,
  compact = false,
  maxPages = 0,
}) {
  const W = 1240;
  const H = 1754;
  const padX = compact ? 54 : 72;
  const maxTextW = W - padX * 2;
  const pages = [];
  const capPages = Number(maxPages) > 0 ? Math.max(1, Math.floor(Number(maxPages))) : Infinity;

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
    const hdrH = compact ? (isFirst ? 118 : 74) : (isFirst ? 154 : 92);
    ctx2d.fillStyle = '#5a0e24';
    ctx2d.fillRect(0, 0, W, hdrH);
    const logoSize = compact ? (isFirst ? 60 : 42) : (isFirst ? 76 : 52);
    const textRightOffset = logoImg ? padX + logoSize + 16 : padX;
    if (logoImg) {
      const ly = Math.round((hdrH - logoSize) / 2);
      const lx = W - padX - logoSize;
      ctx2d.drawImage(logoImg, lx, ly, logoSize, logoSize);
    }
    ctx2d.fillStyle = '#fff9f0';
    ctx2d.font = compact
      ? 'bold 28px Vazirmatn, Tahoma, sans-serif'
      : 'bold 34px Vazirmatn, Tahoma, sans-serif';
    ctx2d.fillText(cleanText(title || 'گزارش امپراطور چرم', 100), W - textRightOffset, isFirst ? (compact ? 50 : 66) : (compact ? 45 : 56));
    if (isFirst && subtitle) {
      ctx2d.fillStyle = '#f3d9a4';
      ctx2d.font = compact ? '18px Vazirmatn, Tahoma, sans-serif' : '22px Vazirmatn, Tahoma, sans-serif';
      ctx2d.fillText(cleanText(subtitle, 160), W - textRightOffset, compact ? 88 : 112);
    }
    ctx2d.fillStyle = '#e7d5b5';
    ctx2d.font = compact ? '16px Vazirmatn, Tahoma, sans-serif' : '20px Vazirmatn, Tahoma, sans-serif';
    ctx2d.textAlign = 'left';
    ctx2d.fillText(`صفحه ${faNumber(pageNum)} · ${toJalaliISO()}`, padX, compact ? 42 : 54);
    ctx2d.textAlign = 'right';
    return hdrH + (compact ? 34 : 46);
  };

  const drawFooter = (ctx2d) => {
    if (!footer) return;
    ctx2d.fillStyle = '#665b5e';
    ctx2d.font = compact ? '15px Vazirmatn, Tahoma, sans-serif' : '20px Vazirmatn, Tahoma, sans-serif';
    ctx2d.fillText(cleanText(footer, 180), W - padX, H - 34);
  };

  let y = drawHeader(g, true);
  const maxBottom = H - (compact ? 72 : 110);
  const bodySize = compact ? 17 : 22;
  const headingSize = compact ? 21 : 26;
  const lineHBody = compact ? 25 : 34;
  const lineHHeading = compact ? 30 : 38;
  let truncated = false;

  const pushPageAndStartNew = () => {
    if (pages.length + 1 >= capPages) {
      truncated = true;
      return false;
    }
    drawFooter(g);
    pages.push(c.toDataURL('image/png'));
    pageNum += 1;
    ({ c, g } = makeCanvas());
    y = drawHeader(g, false);
    return true;
  };

  for (const rawRow of rows || []) {
    if (truncated) break;
    const rowObj = typeof rawRow === 'string' ? { text: rawRow } : rawRow || {};

    if (rowObj.pageBreak) {
      if (pages.length < capPages - 1) {
        pushPageAndStartNew();
      }
      continue;
    }

    if (Array.isArray(rowObj.kpiCards) && rowObj.kpiCards.length) {
      const cards = rowObj.kpiCards.slice(0, 8);
      const cols = Math.min(4, Math.max(2, Number(rowObj.cols) || 4));
      const gap = 12;
      const cardW = (maxTextW - gap * (cols - 1)) / cols;
      const cardH = compact ? 66 : 80;
      const totalRows = Math.ceil(cards.length / cols);
      const neededH = totalRows * cardH + (totalRows - 1) * gap + 14;
      if (y + neededH > maxBottom && !pushPageAndStartNew()) break;
      for (let i = 0; i < cards.length; i += 1) {
        const card = cards[i] || {};
        const r = Math.floor(i / cols);
        const colFromRight = i % cols;
        const cx = W - padX - (colFromRight + 1) * cardW - colFromRight * gap;
        const cy = y + r * (cardH + gap);
        g.fillStyle = '#fbf8f3';
        g.strokeStyle = '#dfd3c3';
        g.lineWidth = 1.5;
        g.fillRect(cx, cy, cardW, cardH);
        g.strokeRect(cx, cy, cardW, cardH);
        g.fillStyle = '#6b5358';
        g.font = `${compact ? 14 : 16}px Vazirmatn, Tahoma, sans-serif`;
        g.fillText(cleanText(card.label || '', 40), cx + cardW - 10, cy + (compact ? 23 : 26));
        g.fillStyle = card.tone === 'bad' ? '#8c1d18' : card.tone === 'ok' ? '#1b5e20' : '#1f1619';
        g.font = `bold ${compact ? 18 : 21}px Vazirmatn, Tahoma, sans-serif`;
        g.fillText(cleanText(card.value ?? '', 40), cx + cardW - 10, cy + (compact ? 51 : 58));
      }
      y += neededH;
      continue;
    }

    if (Array.isArray(rowObj.barChart) && rowObj.barChart.length) {
      const bars = rowObj.barChart.slice(0, 31);
      const chartH = compact ? 150 : 185;
      if (y + chartH + 40 > maxBottom && !pushPageAndStartNew()) break;
      const maxVal = Math.max(1, ...bars.map((b) => Number(b?.value) || 0));
      const chartTop = y + 8;
      const chartBottom = chartTop + chartH - 30;
      const usableH = chartBottom - chartTop - 16;
      const gap = bars.length > 16 ? 3 : 6;
      const barW = Math.max(8, (maxTextW - gap * (bars.length - 1)) / bars.length);
      g.fillStyle = '#fbf8f3';
      g.fillRect(padX, chartTop - 6, maxTextW, chartH + 14);
      g.strokeStyle = '#dfd3c3';
      g.lineWidth = 1;
      g.strokeRect(padX, chartTop - 6, maxTextW, chartH + 14);
      for (let i = 0; i < bars.length; i += 1) {
        const b = bars[i];
        const v = Math.max(0, Number(b?.value) || 0);
        const h = Math.round((v / maxVal) * usableH);
        const bx = W - padX - (i + 1) * barW - i * gap;
        g.fillStyle = b?.highlight ? '#c9a14e' : '#5a0e24';
        if (h > 0) g.fillRect(bx, chartBottom - h, barW, h);
        if (bars.length <= 14 || i % 2 === 0 || i === bars.length - 1) {
          g.fillStyle = '#5b4d4f';
          g.font = '12px Vazirmatn, Tahoma, sans-serif';
          g.textAlign = 'center';
          g.fillText(cleanText(b?.label || '', 10), bx + barW / 2, chartBottom + 18);
        }
        if (v > 0 && bars.length <= 14) {
          g.fillStyle = '#1f1619';
          g.font = 'bold 12px Vazirmatn, Tahoma, sans-serif';
          g.textAlign = 'center';
          g.fillText(faNumber(v), bx + barW / 2, Math.max(chartTop + 12, chartBottom - h - 5));
        }
      }
      g.textAlign = 'right';
      y = chartTop + chartH + 22;
      continue;
    }

    const isHeading = Boolean(rowObj.heading);
    const isMuted = Boolean(rowObj.muted);
    const isWarn = Boolean(rowObj.warn);
    g.font = isHeading
      ? `bold ${headingSize}px Vazirmatn, Tahoma, sans-serif`
      : `${bodySize}px Vazirmatn, Tahoma, sans-serif`;
    const wrapped = wrapTextLines(g, cleanText(rowObj.text || '', 420), maxTextW - 18);
    const blockH = wrapped.length * (isHeading ? lineHHeading : lineHBody) + (isHeading ? (compact ? 10 : 18) : (compact ? 6 : 12));

    if (y + blockH > maxBottom) {
      if (!pushPageAndStartNew()) break;
    }

    if (rowObj.divider) {
      g.strokeStyle = '#d8cfd2';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(padX, y - 4);
      g.lineTo(W - padX, y - 4);
      g.stroke();
      y += compact ? 8 : 14;
    }

    if (isWarn) {
      g.fillStyle = '#fff3cd';
      g.fillRect(padX, y - (compact ? 18 : 22), maxTextW, blockH + 2);
      g.strokeStyle = '#e0b84e';
      g.lineWidth = 1.2;
      g.strokeRect(padX, y - (compact ? 18 : 22), maxTextW, blockH + 2);
    }

    g.fillStyle = isWarn ? '#664d03' : isHeading ? '#5a0e24' : isMuted ? '#665b5e' : '#1f1619';
    g.font = isHeading
      ? `bold ${headingSize}px Vazirmatn, Tahoma, sans-serif`
      : `${bodySize}px Vazirmatn, Tahoma, sans-serif`;
    for (const line of wrapped) {
      g.fillText(line, W - padX - (isWarn ? 8 : 0), y);
      y += isHeading ? lineHHeading : lineHBody;
    }
    y += isHeading ? (compact ? 5 : 10) : (compact ? 2 : 6);
  }

  drawFooter(g);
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
  compact = false,
  maxPages = 0,
} = {}) {
  const PDFLib = await ensurePdfLib();
  if (!PDFLib?.PDFDocument) {
    throw new Error('کتابخانه pdf-lib در دسترس نیست.');
  }

  const pdfDoc = await PDFLib.PDFDocument.create();
  pdfDoc.setTitle(cleanText(title, 100));
  pdfDoc.setCreator('Emperor Panel System');

  const canCanvas =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    Boolean(document.createElement('canvas')?.getContext?.('2d'));

  if (canCanvas) {
    if (document.fonts?.ready) {
      try { await document.fonts.ready; } catch { /* ignore */ }
    }
    const logoImg = await loadBrandLogoForPdf();
    const pngDataUrls = renderPersianPagesToPngDataUrls({
      title,
      subtitle,
      rows,
      footer,
      logoImg,
      compact,
      maxPages,
    });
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
    // Fallback ساختاریافته در محیط تست بدون DOM/Canvas (پشتیبانی از pageBreak و maxPages)
    const capPages = Number(maxPages) > 0 ? Math.max(1, Math.floor(Number(maxPages))) : Infinity;
    const perPage = compact ? 42 : 35;
    let page = pdfDoc.addPage([595.28, 841.89]);
    let pageCount = 1;
    page.drawText('Emperor Panel PDF Export', { x: 40, y: 800, size: 13 });
    let py = 776;
    let drawnOnPage = 0;

    const addNextPage = () => {
      if (pageCount >= capPages) return false;
      page = pdfDoc.addPage([595.28, 841.89]);
      pageCount += 1;
      py = 800;
      drawnOnPage = 0;
      return true;
    };

    const emitLine = (raw) => {
      const asciiSafe = String(raw || '').replace(/[^\x20-\x7E]/g, '?').slice(0, 92);
      if (!asciiSafe) return true;
      if (drawnOnPage >= perPage || py < 56) {
        if (!addNextPage()) return false;
      }
      page.drawText(asciiSafe, { x: 40, y: py, size: compact ? 9 : 10 });
      py -= compact ? 16 : 18;
      drawnOnPage += 1;
      return true;
    };

    for (const r of rows || []) {
      const obj = typeof r === 'string' ? { text: r } : r || {};
      if (obj.pageBreak) {
        if (drawnOnPage > 0 && !addNextPage()) break;
        continue;
      }
      if (Array.isArray(obj.kpiCards)) {
        const summary = obj.kpiCards.map((k) => `${k.label || ''}: ${k.value ?? ''}`).join(' | ');
        if (!emitLine(summary)) break;
        continue;
      }
      if (Array.isArray(obj.barChart)) {
        const summary = `Chart (${obj.barChart.length} points)`;
        if (!emitLine(summary)) break;
        continue;
      }
      if (obj.text && !emitLine(obj.text)) break;
    }
  }

  return pdfDoc.save();
}
