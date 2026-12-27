/**
 * سرویس ورود و خروج فایل‌ها (CSV امن، JSON پشتیبان و پردازش رسیدهای پستی ۲۴ رقمی)
 */

import { sanitizeCsvCell, safeJsonParse, cleanText, uid } from '../core/security.js';
import { toLatinDigits, normalizePersian, validateIranPostBarcode, toJalaliISO } from '../core/jalali.js';
import { ORDER_STATUSES, PAYMENT_METHODS } from '../core/store.js';
import { classifyReceiptRow } from './receiptQuality.js';
import { deriveOrderLines, formatOrderLineLabel, formatOrderColorSizeSummary } from '../core/orderLines.js';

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
  'محصولات', 'بارکدها',
]);

function orderToExportRow(o) {
  const carrierId = resolveOrderCarrierId(o);
  const carrier = getCarrierById(carrierId);
  const lines = deriveOrderLines(o);
  const productsJoined = lines.length
    ? lines.map((l) => {
        const sup = l.supplier ? ` [${l.supplier}]` : '';
        return `${formatOrderLineLabel(l, o)}${sup}`;
      }).join(' | ')
    : (o.product || '');
  const parcels = Array.isArray(o.parcels) && o.parcels.length
    ? o.parcels.filter((p) => p && p.barcode)
    : [];
  const barcodesJoined = parcels.length
    ? parcels.map((p) => p.barcode).join(' | ')
    : (o.parcel?.barcode || o.barcode || '');
  const lineSups = [...new Set(lines.map((l) => l.supplier).filter(Boolean))];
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
    lines.length > 1 ? formatOrderColorSizeSummary(o) : (lines[0]?.color || o.color || ''),
    lines.length > 1 ? '' : (lines[0]?.size || o.size || ''),
    o.amountToman ?? o.amount ?? 0,
    o.deposit ?? 0,
    PAYMENT_METHODS[o.paymentMethod] || o.paymentMethod || '',
    o.seller || '',
    lineSups.length ? lineSups.join(' + ') : (Array.isArray(o.sups) && o.sups.length ? o.sups.join(' + ') : o.supplier || ''),
    o.shipStatus || ORDER_STATUSES[o.status]?.label || o.status || '',
    o.ws || '',
    carrier?.label || 'پست جمهوری اسلامی',
    o.parcel?.barcode || o.barcode || '',
    o.parcel?.date || '',
    o.delay ?? '',
    Array.isArray(o.tags) ? o.tags.join(' | ') : '',
    o.manualNote?.t || o.notes || '',
    productsJoined,
    barcodesJoined,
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
 * تبدیل فهرست سفارش‌ها به فهرست برچسب‌های پستی (هر بسته یک برچسب مستقل با لیست محصولات داخل بسته).
 * سفارش‌های قدیمی بدون `parcels[]` دقیقاً یک برچسب مثل قبل تولید می‌کنند.
 */
export function buildParcelLabelsForOrders(orders = []) {
  const labels = [];
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o) continue;
    const lines = Array.isArray(o.lines) && o.lines.length ? o.lines : [];
    const parcels = Array.isArray(o.parcels) ? o.parcels.filter((p) => p && p.barcode) : [];
    if (parcels.length === 0) {
      const bc = o.parcel?.barcode || o.barcode || '';
      const items = lines.length
        ? lines.map((l) => ({ name: l.name, qty: Math.max(1, Math.trunc(Number(l.qty) || 1)) }))
        : [{ name: o.product || 'محصول چرم', qty: Math.max(1, Math.trunc(Number(o.qty || o.quantity) || 1)) }];
      labels.push({
        order: o,
        orderCode: o.oc || o.code || '',
        parcelIndex: 1,
        parcelCount: 1,
        barcode: bc,
        carrierId: resolveOrderCarrierId(o),
        date: o.parcel?.date || o.date || '',
        items,
      });
      continue;
    }
    const lineById = new Map(lines.map((l) => [String(l.lineId), l]));
    parcels.forEach((prc, idx) => {
      const prcLineIds = Array.isArray(prc.lineIds) && prc.lineIds.length ? prc.lineIds.map(String) : [];
      const items = prcLineIds.length
        ? prcLineIds
            .map((lid) => lineById.get(lid))
            .filter(Boolean)
            .map((l) => ({ name: l.name, qty: Math.max(1, Math.trunc(Number(l.qty) || 1)) }))
        : lines.length
          ? lines.map((l) => ({ name: l.name, qty: Math.max(1, Math.trunc(Number(l.qty) || 1)) }))
          : [{ name: o.product || 'محصول چرم', qty: 1 }];
      labels.push({
        order: o,
        orderCode: o.oc || o.code || '',
        parcelId: prc.id || '',
        parcelIndex: idx + 1,
        parcelCount: parcels.length,
        barcode: prc.barcode || '',
        carrierId: prc.carrierId || resolveOrderCarrierId(o),
        date: prc.date || o.date || '',
        items: items.length ? items : [{ name: o.product || 'محصول چرم', qty: 1 }],
      });
    });
  }
  return labels;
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
 * ساخت ساختار بکاپ کامل و نسخه‌دار.
 * داده‌های مخازن جداگانه با نام مشخص نگهداری می‌شوند تا با state اصلی تداخل نداشته باشند.
 */
export function buildFullBackupPayload(state, extras = {}) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.orders)) {
    throw new Error('ساختار داده برای تهیه پشتیبان معتبر نیست.');
  }
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const payload = clone(state);
  const included = { crmData: false, ordersMeta: false, accountingData: false };

  for (const key of Object.keys(included)) {
    const value = extras?.[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      payload[key] = clone(value);
      included[key] = true;
    }
  }

  payload.backupMeta = {
    format: 'emperor-full-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    included,
  };
  return payload;
}

/**
 * خروجی کامل JSON برای پشتیبان‌گیری
 */
export function exportFullBackupJson(state, extras = {}) {
  const payload = buildFullBackupPayload(state, extras);
  const json = JSON.stringify(payload, null, 2);
  downloadBlob(`emperor-backup-${toJalaliISO().replace(/\//g, '-')}.json`, json, 'application/json;charset=utf-8');
  return payload;
}

/**
 * خواندن و اعتبارسنجی فایل JSON پشتیبان
 */
export function parseBackupJson(rawText) {
  const parsed = safeJsonParse(rawText, null);
  if (parsed && typeof parsed === 'object' && parsed.format === 'emperor-enc-backup-v1') {
    throw new Error('این فایل پشتیبان رمزنگاری‌شده سرور (AES-256-GCM) است و پیش از بازیابی باید با گذرواژه خود رمزگشایی شود.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.orders)) {
    throw new Error('ساختار فایل پشتیبان نامعتبر است (آرایه orders یافت نشد).');
  }
  if (parsed.backupMeta?.format === 'emperor-full-backup' && Number(parsed.backupMeta.version) !== 2) {
    throw new Error('نسخه این فایل پشتیبان کامل پشتیبانی نمی‌شود.');
  }
  for (const key of ['crmData', 'ordersMeta', 'accountingData']) {
    if (parsed[key] !== undefined && (!parsed[key] || typeof parsed[key] !== 'object' || Array.isArray(parsed[key]))) {
      throw new Error(`ساختار بخش ${key} در فایل پشتیبان نامعتبر است.`);
    }
  }
  if (parsed.accountingData !== undefined) {
    const a = parsed.accountingData;
    if (!a.settings || !Array.isArray(a.expenses) || !a.orderFin || typeof a.orderFin !== 'object' || Array.isArray(a.orderFin)) {
      throw new Error('بخش حسابداری در فایل پشتیبان ناقص است.');
    }
  }
  // سازگاری عقب‌رو با پشتیبان‌های قدیمی (بدون lines/parcels) و حفظ کامل lines/parcels در پشتیبان جدید
  parsed.orders = parsed.orders.map((o) => {
    if (!o || typeof o !== 'object') return o;
    const copy = { ...o };
    if (o.lines !== undefined && !Array.isArray(o.lines)) delete copy.lines;
    if (o.parcels !== undefined && !Array.isArray(o.parcels)) delete copy.parcels;
    return copy;
  });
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

    // جستجوی هوشمند رتبه‌بندی‌شده: تطابق بارکد، تلفن استاندارد، نام و شهر + تشخیص ابهام بین چند مشتری مشابه
    const normLine = normalizePersian(`${quality.cleanName || quality.originalName} ${guessCity}`);
    const phoneInLineMatch = lineWithoutBarcode ? toLatinDigits(lineWithoutBarcode).replace(/[\s\-()]+/g, '').match(/(?:\+?98|0098|0)?9\d{9}/) : null;
    const normPhoneLine = (raw) => {
      const d = toLatinDigits(String(raw || '')).replace(/\D+/g, '');
      if (!d) return '';
      if (d.startsWith('0098') && d.length >= 13) return `0${d.slice(4)}`;
      if (d.startsWith('98') && d.length >= 12) return `0${d.slice(2)}`;
      if (d.length === 10 && d.startsWith('9')) return `0${d}`;
      return d;
    };
    const lineCanonPhone = phoneInLineMatch ? normPhoneLine(phoneInLineMatch[0]) : '';
    const scored = [];

    for (const o of activeOrders) {
      const hasSameBc =
        o.barcode === barcode ||
        (Array.isArray(o.parcels) && o.parcels.some((p) => p && p.barcode === barcode));
      if (hasSameBc) {
        scored.push({ order: o, score: 120, exactBarcode: true });
        break;
      }
      if (o.barcode && o.status === 'shipped') continue;

      let score = 0;
      const oPhone = normPhoneLine(o.phone);
      if (lineCanonPhone && oPhone && lineCanonPhone === oPhone) score += 70;
      const oName = normalizePersian(o.customerName);
      const oCity = normalizePersian(o.city);
      const nameParts = oName.split(' ').filter((w) => w.length >= 2);
      for (const part of nameParts) {
        if (normLine.includes(part)) score += 35;
      }
      if (oCity && normLine.includes(oCity)) score += 25;
      if (score >= 35) scored.push({ order: o, score, exactBarcode: false });
    }

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0] || null;
    const second = scored[1] || null;
    const bestOrder = best?.order || null;
    const bestScore = best?.score || 0;
    const ambiguous = Boolean(best && !best.exactBarcode && second && second.score >= bestScore - 15 && second.score >= 35);
    const readReasons = ambiguous
      ? [...(quality.reasons || []), 'تشابه بین چند سفارش؛ لطفاً مشتری را دستی انتخاب کنید']
      : quality.reasons;

    const check = validateIranPostBarcode(barcode);
    results.push({
      id: uid('rcp'),
      barcode,
      valid: check.valid,
      originalName: quality.originalName,
      cleanName: quality.cleanName,
      name: quality.cleanName || quality.originalName || (!ambiguous ? bestOrder?.customerName : '') || 'نامشخص',
      city: guessCity || (!ambiguous ? bestOrder?.city : '') || '—',
      readStatus: ambiguous ? 'نیازمند بررسی' : quality.status,
      readReasons,
      matchedOrderId: !ambiguous && bestScore >= 35 ? bestOrder?.id || '' : '',
      candidateOrderIds: ambiguous ? scored.slice(0, 5).map((x) => x.order.id) : (bestOrder ? [bestOrder.id] : []),
      ambiguous,
      confidence: bestScore,
      approved: !ambiguous && quality.status === 'مطمئن' && bestScore >= 60,
      postageRaw: postageInfo.postageRaw,
      postageUnit: postageInfo.postageUnit,
      postageCost: postageInfo.postageCost,
    });
  }

  return results;
}
