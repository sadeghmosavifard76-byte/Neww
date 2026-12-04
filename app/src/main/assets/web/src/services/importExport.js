/**
 * سرویس ورود و خروج فایل‌ها (CSV امن، JSON پشتیبان و پردازش رسیدهای پستی ۲۴ رقمی)
 */

import { sanitizeCsvCell, safeJsonParse, cleanText, uid } from '../core/security.js';
import { toLatinDigits, normalizePersian, validateIranPostBarcode, toJalaliISO } from '../core/jalali.js';
import { ORDER_STATUSES, PAYMENT_METHODS } from '../core/store.js';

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

/**
 * خروجی استاندارد اکسل (CSV UTF-8 با BOM و محافظت Formula Injection)
 */
export function exportOrdersToCsv(orders) {
  const headers = [
    'کد سفارش', 'تاریخ', 'نام مشتری', 'موبایل', 'شهر', 'آدرس',
    'محصول', 'رنگ', 'سایز', 'مبلغ (تومان)', 'بیعانه (تومان)',
    'روش پرداخت', 'فروشنده', 'تأمین‌کننده', 'وضعیت', 'کد رهگیری پست', 'یادداشت',
  ];
  const rows = orders.map((o) => [
    o.code,
    o.date,
    o.customerName,
    o.phone,
    o.city,
    o.address,
    o.product,
    o.color,
    o.size,
    o.amount,
    o.deposit,
    PAYMENT_METHODS[o.paymentMethod] || o.paymentMethod,
    o.seller,
    o.supplier,
    ORDER_STATUSES[o.status]?.label || o.status,
    o.barcode || '',
    o.notes || '',
  ].map(sanitizeCsvCell).join(','));

  const bom = '\uFEFF';
  const csv = bom + [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
  downloadBlob(`emperor-orders-${toJalaliISO().replace(/\//g, '-')}.csv`, csv, 'text/csv;charset=utf-8');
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
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
    throw new Error('ساختار فایل پشتیبان نامعتبر است (آرایه orders یافت نشد).');
  }
  return parsed;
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

    const rest = cleanText(line.replace(barcodeMatch[0], '').replace(/[|,;\t]+/g, ' '), 120);
    const tokens = rest.split(' ').filter(Boolean);
    const guessCity = tokens.length > 1 ? tokens[tokens.length - 1] : '';
    const guessName = tokens.length > 1 ? tokens.slice(0, -1).join(' ') : rest;

    // جستجوی هوشمند بهترین سفارش کاندیدا بر اساس نام و شهر
    const normLine = normalizePersian(rest);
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
      name: guessName || bestOrder?.customerName || 'نامشخص',
      city: guessCity || bestOrder?.city || '—',
      matchedOrderId: bestScore >= 35 ? bestOrder?.id || '' : '',
      confidence: bestScore,
      approved: bestScore >= 60,
    });
  }

  return results;
}
