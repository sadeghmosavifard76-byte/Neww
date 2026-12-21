/**
 * سرویس ورود و خروج فایل‌ها (CSV امن، JSON پشتیبان و پردازش رسیدهای پستی ۲۴ رقمی)
 */

import { sanitizeCsvCell, safeJsonParse, cleanText, uid } from '../core/security.js';
import { toLatinDigits, normalizePersian, validateIranPostBarcode, toJalaliISO } from '../core/jalali.js';
import { ORDER_STATUSES, PAYMENT_METHODS } from '../core/store.js';
import { classifyReceiptRow } from './receiptQuality.js';

/**
 * دانلود ایمن فایل در مرورگر بدون هیچ لینک ناامن
 */
export function downloadBlob(filename, content, mimeType = 'text/plain;charset=utf-8') {
  if (typeof window !== 'undefined' && window.EmperorAndroid?.saveTextFile) {
    window.EmperorAndroid.saveTextFile(String(filename), String(content), String(mimeType));
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

import { getCarrierById, resolveOrderCarrierId } from '../core/carriers.js';

/**
 * ستون‌های استاندارد خروجی سفارش‌ها (مطابق جدول HD سامانه مرجع + شرکت ارسال)
 */
const ORDER_EXPORT_HEADERS = Object.freeze([
  'کد سفارش', 'کد مشتری', 'تاریخ', 'نام مشتری', 'موبایل', 'شهر', 'کدپستی', 'آدرس',
  'محصول', 'رنگ', 'سایز', 'مبلغ (تومان)', 'بیعانه (تومان)',
  'روش پرداخت', 'فروشنده', 'تأمین‌کننده', 'وضعیت ارسال', 'وضعیت کاری',
  'شرکت ارسال', 'کد رهگیری پست', 'تاریخ ارسال', 'تأخیر (روز)', 'برچسب‌ها', 'یادداشت',
]);

function orderToExportRow(o) {
  const carrierId = resolveOrderCarrierId(o);
  const carrier = getCarrierById(carrierId);
  return [
    o.oc || o.code || '',
    o.cc || '',
    o.date || '',
    o.customerName || o.name || '',
    o.displayPhone || o.phone || '',
    o.city || '',
    o.postal_code || o.postalCode || '',
    o.address || '',
    o.product || '',
    o.color || '',
    o.size || '',
    o.amountToman ?? o.amount ?? 0,
    o.deposit ?? 0,
    PAYMENT_METHODS[o.paymentMethod] || o.paymentMethod || '',
    o.seller || '',
    Array.isArray(o.sups) && o.sups.length ? o.sups.join(' + ') : o.supplier || '',
    o.shipStatus || ORDER_STATUSES[o.status]?.label || o.status || '',
    o.ws || '',
    carrier?.label || 'پست جمهوری اسلامی',
    o.parcel?.barcode || o.barcode || '',
    o.parcel?.date || '',
    o.delay ?? '',
    Array.isArray(o.tags) ? o.tags.join(' | ') : '',
    o.manualNote?.t || o.notes || '',
  ];
}

/**
 * خروجی استاندارد اکسل (CSV UTF-8 با BOM و محافظت Formula Injection)
 */
export function buildOrdersCsvString(orders) {
  const rows = orders.map((o) => orderToExportRow(o).map(sanitizeCsvCell).join(','));
  return '\uFEFF' + [ORDER_EXPORT_HEADERS.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
}

export function exportOrdersToCsv(orders) {
  const csv = buildOrdersCsvString(orders);
  downloadBlob(`emperor-orders-${toJalaliISO().replace(/\//g, '-')}.csv`, csv, 'text/csv;charset=utf-8');
}

/**
 * کپی ایمن برای چسباندن مستقیم داخل اکسل (TSV با محافظ Formula Injection)
 */
export function buildOrdersTsvString(orders) {
  const safeTsv = (val) => {
    let s = String(val ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[\t\r\n]+/g, ' ')
      .trim();
    if (/^[=+\-@|]/.test(s)) s = `'${s}`;
    return s;
  };
  const head = ORDER_EXPORT_HEADERS.map(safeTsv).join('\t');
  const lines = orders.map((o) => orderToExportRow(o).map(safeTsv).join('\t'));
  return [head, ...lines].join('\n');
}

export async function copyOrdersForExcel(orders) {
  const tsv = buildOrdersTsvString(orders);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(tsv);
      return true;
    }
  } catch {
    // fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = tsv;
  ta.setAttribute('readonly', '');
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

export async function shareOrdersSummary(orders) {
  const total = orders.reduce((s, o) => s + (Number(o.amountToman ?? o.amount) || 0), 0);
  const text = `گزارش سفارش‌های امپراطور چرم (${orders.length} سفارش — جمع ${total.toLocaleString('fa-IR')} تومان)\n` +
    orders.slice(0, 20).map((o) => `#${o.oc || o.code} | ${o.customerName} | ${o.product} | ${o.city || '—'}`).join('\n');
  if (typeof navigator !== 'undefined' && navigator.share) {
    await navigator.share({ title: 'گزارش سفارش‌های امپراطور چرم', text });
    return { shared: true };
  }
  await copyOrdersForExcel(orders);
  return { shared: false };
}

export function printOrdersReport(orders) {
  if (typeof window === 'undefined') return;
  window.print();
}

/**
 * خروجی کامل JSON برای پشتیبان‌گیری
 */
export function exportFullBackupJson(state) {
  const json = JSON.stringify(state, null, 2);
  downloadBlob(`emperor-backup-${toJalaliISO().replace(/\//g, '-')}.json`, json, 'application/json;charset=utf-8');
}

/**
 * خواندن و اعتبارسنجی فایل JSON پشتیبان
 */
export function parseBackupJson(rawText) {
  const parsed = safeJsonParse(rawText, null);
  if (parsed && typeof parsed === 'object' && parsed.format === 'emperor-enc-backup-v1') {
    throw new Error('این فایل پشتیبان رمزنگاری‌شده سرور (AES-256-GCM) است و پیش از بازیابی باید با گذرواژه خود رمزگشایی شود.');
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
    throw new Error('ساختار فایل پشتیبان نامعتبر است (آرایه orders یافت نشد).');
  }
  return parsed;
}

/**
 * استخراج غیرحدسی هزینه ارسال از متن یک سطر رسید.
 * فقط در صورت وجود برچسب یا واحد پول صریح («تومان» / «ریال») عدد استخراج می‌شود؛
 * در غیر این صورت مقدار خالی برگردانده می‌شود و کاربر باید آن را دستی وارد یا ۰ ثبت کند.
 */
export function extractPostageFromText(rawLine) {
  const s = toLatinDigits(String(rawLine || ''))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\b\d{24}\b/g, ' ');

  // ۱) عدد همراه با واحد صریح پول (ریال / تومان) و کلیدواژه هزینه/کرایه/پستی
  const kwWithUnit = s.match(/(?:کرایه|هزینه\s*ارسال|هزینه\s*پست|مبلغ\s*پست|حق\s*پست|پست(?:ی)?|ارسال)\s*[:\-]?\s*(\d{1,3}(?:[,\u066C،\s]\d{3})+|\d{3,9})\s*(ریال|تومان|rial|toman)/i);
  if (kwWithUnit) {
    const rawVal = Number(kwWithUnit[1].replace(/[,\u066C،\s]/g, ''));
    const unitRaw = kwWithUnit[2].toLowerCase();
    const isRial = unitRaw === 'ریال' || unitRaw === 'rial';
    if (Number.isSafeInteger(rawVal) && rawVal >= 0) {
      return {
        postageRaw: String(rawVal),
        postageUnit: isRial ? 'rial' : 'toman',
        postageCost: isRial ? String(Math.round(rawVal / 10)) : String(rawVal),
      };
    }
  }

  // ۲) کلیدواژه هزینه ارسال همراه با عدد بدون واحد — واحد حدس زده نمی‌شود
  const kwNoUnit = s.match(/(?:کرایه|هزینه\s*ارسال|هزینه\s*پست|مبلغ\s*پست|حق\s*پست)\s*[:\-]?\s*(\d{1,3}(?:[,\u066C،\s]\d{3})+|\d{3,9})(?!\d)/i);
  if (kwNoUnit) {
    const rawVal = Number(kwNoUnit[1].replace(/[,\u066C،\s]/g, ''));
    if (Number.isSafeInteger(rawVal) && rawVal >= 0) {
      return {
        postageRaw: String(rawVal),
        postageUnit: '',
        postageCost: '',
      };
    }
  }

  // ۳) فقط واحد صریح پول بدون کلیدواژه (در سطرهای ساخت‌یافته با |)
  const unitOnly = s.match(/(?:^|[|،,;])\s*(\d{1,3}(?:[,\u066C،\s]\d{3})+|\d{3,9})\s*(ریال|تومان|rial|toman)\s*(?:$|[|،,;])/i);
  if (unitOnly) {
    const rawVal = Number(unitOnly[1].replace(/[,\u066C،\s]/g, ''));
    const unitRaw = unitOnly[2].toLowerCase();
    const isRial = unitRaw === 'ریال' || unitRaw === 'rial';
    if (Number.isSafeInteger(rawVal) && rawVal >= 0) {
      return {
        postageRaw: String(rawVal),
        postageUnit: isRial ? 'rial' : 'toman',
        postageCost: isRial ? String(Math.round(rawVal / 10)) : String(rawVal),
      };
    }
  }

  return { postageRaw: '', postageUnit: '', postageCost: '' };
}

/**
 * استخراج هوشمند ردیف‌های رسید پست (از متن کپی‌شده رسید یا فایل CSV/TXT)
 * هر خط شامل کد رهگیری ۲۴ رقمی و نام/شهر را تشخیص داده و با سفارش‌های ارسال‌نشده تطبیق می‌دهد.
 */
export function parsePostalReceiptText(rawText, orders = []) {
  const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const activeOrders = orders.filter((o) => !o.archived);
  const results = [];
  const seenBarcodes = new Set();

  for (const line of lines) {
    const latin = toLatinDigits(line);
    const barcodeMatch = latin.match(/\b\d{24}\b/);
    if (!barcodeMatch) continue;

    const barcode = barcodeMatch[0];
    if (seenBarcodes.has(barcode)) continue;
    seenBarcodes.add(barcode);

    const cols = line.split('|').map((x) => x.trim());
    const structured = cols.length >= 3 && toLatinDigits(cols[2]) === barcode;
    const postageInfo = extractPostageFromText(structured && cols.length >= 4 ? cols.slice(3).join(' | ') : line);
    const lineWithoutBarcode = line.replace(/[0-9\u06F0-\u06F9\u0660-\u0669]{24}/, '');
    const rest = cleanText(lineWithoutBarcode.replace(/[|,;\t]+/g, ' ').replace(/^\s*\d{1,4}[.)\-]?\s+/, ''), 120);
    const tokens = rest.split(' ').filter(Boolean);
    const guessCity = structured ? cols[1] : tokens.length > 1 ? tokens[tokens.length - 1] : '';
    const rawGuessName = structured ? cols[0] : tokens.length > 1 ? tokens.slice(0, -1).join(' ') : rest;
    const quality = classifyReceiptRow({ name: rawGuessName, city: guessCity, barcode });

    // جستجوی هوشمند بهترین سفارش کاندیدا بر اساس نام تمیزشده و شهر
    const normLine = normalizePersian(`${quality.cleanName || quality.originalName} ${guessCity}`);
    let bestOrder = null;
    let bestScore = 0;

    for (const o of activeOrders) {
      if (o.barcode === barcode) {
        bestOrder = o;
        bestScore = 100;
        break;
      }
      if (o.barcode && o.status === 'shipped') continue;

      let score = 0;
      const oName = normalizePersian(o.customerName);
      const oCity = normalizePersian(o.city);
      const nameParts = oName.split(' ').filter((w) => w.length >= 2);
      for (const part of nameParts) {
        if (normLine.includes(part)) score += 35;
      }
      if (oCity && normLine.includes(oCity)) score += 25;
      if (score > bestScore) {
        bestScore = score;
        bestOrder = o;
      }
    }

    const check = validateIranPostBarcode(barcode);
    results.push({
      id: uid('rcp'),
      barcode,
      valid: check.valid,
      originalName: quality.originalName,
      cleanName: quality.cleanName,
      name: quality.cleanName || quality.originalName || bestOrder?.customerName || 'نامشخص',
      city: guessCity || bestOrder?.city || '—',
      readStatus: quality.status,
      readReasons: quality.reasons,
      matchedOrderId: bestScore >= 35 ? bestOrder?.id || '' : '',
      confidence: bestScore,
      approved: quality.status === 'مطمئن' && bestScore >= 60,
      postageRaw: postageInfo.postageRaw,
      postageUnit: postageInfo.postageUnit,
      postageCost: postageInfo.postageCost,
    });
  }

  return results;
}
