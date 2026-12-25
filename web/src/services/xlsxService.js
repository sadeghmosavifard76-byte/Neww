/**
 * سرویس استاندارد خواندن و نوشتن فایل اکسل (.xlsx و .csv) بدون هیچ کتابخانه خارجی
 *
 * ویژگی‌ها:
 * - خواندن فایل‌های .xlsx با DecompressionStream استاندارد مرورگر و DOMParser
 * - خواندن فایل‌های .csv (UTF-8)
 * - ساخت فایل نمونه استاندارد .xlsx (قالب ورود سفارش و قالب گزارش PBX)
 * - محافظت در برابر Formula Injection در خروجی‌ها
 */

import { cleanText, sanitizeCsvCell, uid } from '../core/security.js';
import { normalizePhone, parseAmount, toJalaliISO, normalizePersian } from '../core/jalali.js';
import { normalizeTrackingCode, guessCarrierByCode } from '../core/carriers.js';
import { downloadBlob } from './importExport.js';

/**
 * خواندن متن ورودی CSV به آرایه دوبعدی
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

const MAX_SPREADSHEET_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_ZIP_XML_ENTRIES = 40;
const MAX_DECOMPRESSED_XML_BYTES = 25 * 1024 * 1024; // 25MB
const MAX_SPREADSHEET_ROWS = 10000;
const MAX_SPREADSHEET_COLS = 100;

/**
 * باز کردن فایل ZIP/XLSX با DecompressionStream استاندارد مرورگر و محافظت در برابر ZIP Bomb
 * @param {ArrayBuffer} buffer
 * @returns {Promise<Map<string, string>>}
 */
async function unzipTextEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('ساختار فایل اکسل (.xlsx) معتبر نیست.');
  }
  const view = new DataView(buffer);
  const entries = new Map();

  // یافتن End of Central Directory (EOCD)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('ساختار فایل اکسل (.xlsx) معتبر نیست.');

  const cdCount = view.getUint16(eocdOffset + 10, true);
  let cdPos = view.getUint32(eocdOffset + 16, true);
  if (cdCount > 500 || cdPos >= bytes.length) {
    throw new Error('تعداد بخش‌های داخلی فایل اکسل بیش از حد مجاز است.');
  }
  const decoder = new TextDecoder('utf-8');
  let xmlEntriesRead = 0;
  let totalDecompressed = 0;

  for (let idx = 0; idx < cdCount; idx += 1) {
    if (cdPos + 46 > bytes.length || view.getUint32(cdPos, true) !== 0x02014b50) break;
    const method = view.getUint16(cdPos + 10, true);
    const compSize = view.getUint32(cdPos + 20, true);
    const uncompSize = view.getUint32(cdPos + 24, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    const localOffset = view.getUint32(cdPos + 42, true);
    if (cdPos + 46 + nameLen > bytes.length) break;
    const name = decoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
    cdPos += 46 + nameLen + extraLen + commentLen;

    if (!name.endsWith('.xml') || name.includes('..')) continue;
    xmlEntriesRead += 1;
    if (xmlEntriesRead > MAX_ZIP_XML_ENTRIES) {
      throw new Error('تعداد فایل‌های XML داخل اکسل بیش از حد مجاز است.');
    }
    if (uncompSize > MAX_DECOMPRESSED_XML_BYTES || totalDecompressed + uncompSize > MAX_DECOMPRESSED_XML_BYTES) {
      throw new Error('حجم بازشده فایل اکسل بیش از حد مجاز امنیتی است.');
    }
    if (localOffset + 30 > bytes.length) continue;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart < 0 || dataStart + compSize > bytes.length) continue;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      totalDecompressed += rawSlice.byteLength;
      if (totalDecompressed > MAX_DECOMPRESSED_XML_BYTES) {
        throw new Error('حجم بازشده فایل اکسل بیش از حد مجاز امنیتی است.');
      }
      entries.set(name, decoder.decode(rawSlice));
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([rawSlice]).stream().pipeThrough(ds);
      const reader = stream.getReader();
      const chunks = [];
      let entryBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          entryBytes += value.byteLength;
          totalDecompressed += value.byteLength;
          if (entryBytes > MAX_DECOMPRESSED_XML_BYTES || totalDecompressed > MAX_DECOMPRESSED_XML_BYTES) {
            await reader.cancel();
            throw new Error('حجم بازشده فایل اکسل بیش از حد مجاز امنیتی است.');
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const out = new Uint8Array(entryBytes);
      let offset = 0;
      for (const ch of chunks) {
        out.set(ch, offset);
        offset += ch.byteLength;
      }
      entries.set(name, decoder.decode(out));
    }
  }
  return entries;
}

function colRefToIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/gi, '').toUpperCase().slice(0, 3);
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.min(MAX_SPREADSHEET_COLS - 1, Math.max(0, n - 1));
}

/**
 * خواندن شیت اول فایل .xlsx یا .csv به آرایه‌ای از ردیف‌ها
 * @param {File} file
 * @returns {Promise<string[][]>}
 */
export async function readSpreadsheetFile(file) {
  if (!file) throw new Error('فایلی انتخاب نشده است.');
  if (Number(file.size) > MAX_SPREADSHEET_BYTES) {
    throw new Error('حجم فایل اکسل یا CSV نباید بیشتر از ۱۰ مگابایت باشد.');
  }
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    return parseCsvRows(await file.text()).slice(0, MAX_SPREADSHEET_ROWS);
  }
  if (!name.endsWith('.xlsx')) {
    throw new Error('لطفاً فایل با فرمت استاندارد .xlsx یا .csv انتخاب کنید.');
  }

  const entries = await unzipTextEntries(await file.arrayBuffer());
  const parser = new DOMParser();

  // رشته مشترک (Shared Strings)
  const sharedStrings = [];
  const ssXml = entries.get('xl/sharedStrings.xml');
  if (ssXml) {
    const ssDoc = parser.parseFromString(ssXml, 'application/xml');
    ssDoc.querySelectorAll('si').forEach((si) => {
      const parts = Array.from(si.querySelectorAll('t')).map((t) => t.textContent || '');
      sharedStrings.push(parts.join(''));
    });
  }

  const sheetXml =
    entries.get('xl/worksheets/sheet1.xml') ||
    Array.from(entries.entries()).find(([k]) => k.startsWith('xl/worksheets/sheet'))?.[1];
  if (!sheetXml) throw new Error('هیچ شیت قابل خواندنی در فایل اکسل یافت نشد.');

  const sheetDoc = parser.parseFromString(sheetXml, 'application/xml');
  const rows = [];
  const rowEls = sheetDoc.querySelectorAll('sheetData > row');
  for (const rowEl of rowEls) {
    if (rows.length >= MAX_SPREADSHEET_ROWS) break;
    const outRow = [];
    rowEl.querySelectorAll('c').forEach((cellEl) => {
      const idx = colRefToIndex(cellEl.getAttribute('r'));
      const type = cellEl.getAttribute('t');
      let value = '';
      if (type === 's') {
        const sIdx = Number(cellEl.querySelector('v')?.textContent || 0);
        value = sharedStrings[sIdx] ?? '';
      } else if (type === 'inlineStr') {
        value = cellEl.querySelector('is t')?.textContent || '';
      } else {
        value = cellEl.querySelector('v')?.textContent || '';
      }
      outRow[idx] = String(value).trim();
    });
    if (outRow.some((v) => v && v.trim() !== '')) {
      rows.push(outRow.map((v) => v ?? ''));
    }
  }
  return rows;
}

/**
 * تبدیل ردیف‌های اکسل/CSV به پیش‌نویس سفارش‌های آماده بررسی و تأیید
 */
export function mapRowsToDraftOrders(rows, defaults = {}) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(h));

  const findCol = (keywords) =>
    headers.findIndex((h) => keywords.some((kw) => h.includes(normalizePersian(kw))));

  const colName = findCol(['نام', 'مشتری', 'گیرنده', 'name', 'customer']);
  const colPhone = findCol(['موبایل', 'تلفن', 'شماره', 'phone', 'mobile']);
  const colCity = findCol(['شهر', 'مقصد', 'city']);
  const colAddress = findCol(['ادرس', 'آدرس', 'نشانی', 'address']);
  const colProduct = findCol(['محصول', 'کالا', 'مدل', 'product', 'item']);
  const colColor = findCol(['رنگ', 'color']);
  const colSize = findCol(['سایز', 'اندازه', 'size']);
  const colAmount = findCol(['مبلغ', 'قیمت', 'فروش', 'amount', 'price']);
  const colDeposit = findCol(['بیعانه', 'دریافتی', 'پیش پرداخت', 'deposit']);
  const colSeller = findCol(['فروشنده', 'اپراتور', 'seller']);
  const colSupplier = findCol(['تامین', 'تأمین', 'تولیدی', 'supplier']);
  const colDate = findCol(['تاریخ', 'date']);
  const colCarrier = findCol(['شرکت ارسال', 'پیک', 'حمل', 'باربری', 'carrier', 'courier']);
  const colBarcode = findCol(['بارکد', 'رهگیری', 'پست', 'barcode', 'tracking']);
  const colNotes = findCol(['یادداشت', 'توضیح', 'note']);
  const colPayMethod = findCol(['روش پرداخت', 'نحوه پرداخت', 'پرداخت', 'payment']);

  const mapPaymentCellToKey = (rawPay) => {
    const pNorm = normalizePersian(rawPay).toLowerCase();
    if (!pNorm) return '';
    if (pNorm.includes('ترب') || pNorm.includes('torob')) return 'torobpay';
    if (pNorm.includes('دیجی') || pNorm.includes('digi')) return 'digipay';
    if (pNorm.includes('اسنپ') || pNorm.includes('snapp') || pNorm.includes('اقساط')) return 'snappay';
    if (pNorm.includes('درگاه') || pNorm.includes('اینترنت') || pNorm.includes('gateway') || pNorm.includes('آنلاین')) return 'gateway';
    if (pNorm.includes('بیعانه') || pNorm.includes('دومرحله') || pNorm.includes('deposit')) return 'deposit';
    if (pNorm.includes('محل') || pNorm.includes('cod') || pNorm.includes('تحویل')) return 'cod';
    if (pNorm.includes('نقد') || pNorm.includes('حضوری') || pNorm.includes('cash')) return 'cash';
    if (pNorm.includes('کارت') || pNorm.includes('card')) return 'card';
    return '';
  };

  const mapCarrierCellToId = (rawCarrier, rawBc) => {
    const cNorm = normalizePersian(rawCarrier);
    if (cNorm) {
      if (cNorm.includes('تیپاکس') || cNorm.includes('tipax')) return 'tipax';
      if (cNorm.includes('چاپار') || cNorm.includes('chapar')) return 'chapar';
      if (cNorm.includes('ماهکس') || cNorm.includes('mahex')) return 'mahex';
      if (cNorm.includes('اسنپ') || cNorm.includes('snap')) return 'snapbox';
      if (cNorm.includes('پست') || cNorm.includes('post')) return 'post';
      if (cNorm.includes('باربری') || cNorm.includes('سایر') || cNorm.includes('other')) return 'other';
    }
    const guessed = guessCarrierByCode(rawBc);
    return guessed || 'post';
  };

  const drafts = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const get = (idx, fallback = '') => (idx >= 0 ? cleanText(r[idx], 220) : fallback);
    const customerName = get(colName >= 0 ? colName : 0);
    const phone = normalizePhone(get(colPhone >= 0 ? colPhone : 1));
    const product = get(colProduct >= 0 ? colProduct : 3);
    if (!customerName && !phone && !product) continue;

    const amount = parseAmount(get(colAmount >= 0 ? colAmount : 4, '0'));
    const depositRaw = colDeposit >= 0 ? get(colDeposit) : '';
    const deposit = depositRaw ? parseAmount(depositRaw) : amount;
    const rawCarrierCell = colCarrier >= 0 ? get(colCarrier) : '';
    const rawBarcodeCell = get(colBarcode);
    const carrierId = mapCarrierCellToId(rawCarrierCell, rawBarcodeCell);
    const barcode =
      carrierId === 'post' && !/[A-Za-z]/.test(rawBarcodeCell)
        ? rawBarcodeCell.replace(/\D/g, '').slice(0, 24)
        : normalizeTrackingCode(rawBarcodeCell, carrierId).slice(0, 40);

    const paymentMethod = colPayMethod >= 0 ? mapPaymentCellToKey(get(colPayMethod)) : '';

    drafts.push({
      id: uid('imp'),
      approved: true,
      date: get(colDate) || toJalaliISO(),
      customerName: customerName || 'بدون نام',
      phone,
      city: get(colCity >= 0 ? colCity : 2),
      address: get(colAddress),
      product: product || 'محصول چرم طبیعی',
      color: get(colColor) || defaults.color || '',
      size: get(colSize) || defaults.size || '',
      amount,
      deposit,
      paymentMethod,
      seller: get(colSeller) || defaults.seller || '',
      supplier: get(colSupplier) || defaults.supplier || '',
      carrierId,
      barcode,
      notes: get(colNotes),
    });
  }
  return drafts;
}

/**
 * تبدیل ردیف‌های گزارش خط تلفن PBX به تماس‌های CRM
 */
export function mapRowsToPbxCalls(rows, defaultOperator = 'اپراتور خط') {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(h));
  const findCol = (kws) => headers.findIndex((h) => kws.some((k) => h.includes(normalizePersian(k))));

  const cDate = findCol(['تاریخ', 'date', 'زمان']);
  const cTime = findCol(['ساعت', 'time']);
  const cPhone = findCol(['شماره', 'مبدا', 'تماس گیرنده', 'caller', 'phone', 'src']);
  const cStatus = findCol(['وضعیت', 'نتیجه', 'disposition', 'status']);
  const cDir = findCol(['جهت', 'نوع تماس', 'direction', 'type']);
  const cDur = findCol(['مدت', 'ثانیه', 'duration']);
  const cOp = findCol(['اپراتور', 'داخلی', 'پاسخگو', 'operator', 'ext', 'agent']);
  const cTopic = findCol(['موضوع', 'topic']);
  const cName = findCol(['نام', 'مشتری', 'name']);

  const parseDuration = (raw) => {
    const s = String(raw || '').trim();
    const mmss = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (mmss) {
      if (mmss[3] !== undefined) {
        return Number(mmss[1]) * 3600 + Number(mmss[2]) * 60 + Number(mmss[3]);
      }
      return Number(mmss[1]) * 60 + Number(mmss[2]);
    }
    return Number(s.replace(/\D/g, '')) || 0;
  };

  const list = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const phone = normalizePhone(r[cPhone >= 0 ? cPhone : 0]);
    if (!phone) continue;

    const rawDateCell = cleanText(cDate >= 0 ? r[cDate] : '', 32);
    const rawTimeCell = cleanText(cTime >= 0 ? r[cTime] : '', 16);
    const timeMatch = (rawTimeCell || rawDateCell).match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
    const timeStr = timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : '';
    const dateMatch = rawDateCell.replace(/-/g, '/').match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    const dateStr = dateMatch
      ? `${dateMatch[1]}/${dateMatch[2].padStart(2, '0')}/${dateMatch[3].padStart(2, '0')}`
      : toJalaliISO();

    const statusRaw = normalizePersian(cStatus >= 0 ? r[cStatus] : '');
    const dirRaw = normalizePersian(cDir >= 0 ? r[cDir] : '');
    const direction =
      dirRaw.includes('خروجی') || dirRaw.includes('outbound') || dirRaw === 'out' ? 'outbound' : 'inbound';
    const dur = parseDuration(cDur >= 0 ? r[cDur] : '0');
    const operator = cleanText(cOp >= 0 ? r[cOp] : '', 50) || defaultOperator;
    const topic = cleanText(cTopic >= 0 ? r[cTopic] : '', 80) || 'تماس خط تلفن (PBX)';

    const missed =
      statusRaw.includes('از دست') ||
      statusRaw.includes('بی پاسخ') ||
      statusRaw.includes('no answer') ||
      statusRaw.includes('missed') ||
      statusRaw.includes('busy') ||
      (direction === 'inbound' && cDur >= 0 && dur === 0 && !statusRaw.includes('پاسخ'));

    list.push({
      id: uid('pbx'),
      date: dateStr,
      time: timeStr,
      ts: null,
      operator,
      customerName: cleanText(cName >= 0 ? r[cName] : '', 80) || 'تماس ورودی خط تلفن',
      phone,
      topic,
      result: missed ? 'بی‌پاسخ' : 'پاسخ داده شد',
      followUpDate: missed ? toJalaliISO() : '',
      followUpDone: !missed,
      missed,
      direction,
      durationSec: dur,
      summary: missed ? 'تماس از دست رفته ثبت‌شده از فایل PBX (نیازمند تماس مجدد)' : `مکالمه خط تلفن (${dur} ثانیه)`,
    });
  }
  return list;
}

/**
 * دانلود فایل قالب استاندارد ورود سفارش (CSV UTF-8 آماده باز شدن در اکسل)
 */
export function downloadSampleOrdersTemplate() {
  const headers = [
    'نام مشتری', 'موبایل', 'شهر', 'آدرس', 'محصول', 'رنگ', 'سایز',
    'مبلغ', 'بیعانه', 'فروشنده', 'تأمین‌کننده', 'تاریخ', 'شرکت ارسال', 'بارکد', 'یادداشت',
  ];
  const sample = [
    'علی محمدی', '09121112233', 'تهران', 'تهران، ونک، خیابان ملاصدرا',
    'کفش آکسفورد چرم گاوی', 'مشکی', '42', '4950000', '4950000',
    'فرشته', 'کارگاه مرکزی', toJalaliISO(), 'پست جمهوری اسلامی', '', 'نمونه قابل ویرایش',
  ];
  const csv =
    '\uFEFF' +
    [headers.map(sanitizeCsvCell).join(','), sample.map(sanitizeCsvCell).join(',')].join('\r\n');
  downloadBlob('emperor-orders-template.csv', csv, 'text/csv;charset=utf-8');
}
