/**
 * موتور خالص ورود داده‌های فروش پلتفرم، تطبیق ۳ سطحی، تخصیص FIFO تسویه و گزارش اختلاف (گام ۴)
 *
 * بدون هیچ وابستگی به DOM یا window — تمام محاسبات با اعداد صحیح تومان و بیس‌پوینت انجام می‌شود.
 */

import { cleanText } from './security.js';
import { toLatinDigits, toJalaliISO } from './jalali.js';
import { daysBetweenJalali, gregorianToJalali } from './jalaliMath.js';
import {
  MAX_SAFE_TOMAN_V6 as MAX_SAFE_TOMAN,
  normalizeChannelKey,
  parseJalaliV6,
  getInstallmentPlatformKeys,
  Fees,
} from './accountingModelV6.js';

function roundToman(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num);
}

/** نرمال‌سازی نام فارسی برای تطبیق سطح ۳ (ی/ک یکسان، حذف فاصله اضافه و نیم‌فاصله) */
export function normalizeFaName(raw) {
  return String(raw ?? '')
    .replace(/[يی]/g, 'ی')
    .replace(/[كک]/g, 'ک')
    .replace(/[\u200c\u200f\u200e\u0640]/g, ' ')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** نرمال‌سازی موبایل ایرانی به ۱۰ رقم آخر (9xxxxxxxxx) */
export function normalizePlatformPhone(raw) {
  const d = toLatinDigits(String(raw ?? '')).replace(/\D+/g, '');
  if (!d) return '';
  if (d.length >= 10) return d.slice(-10);
  return d;
}

/** تبدیل متن عددی فارسی/عربی/ریالی به عدد صحیح تومان با سقف امن */
export function parsePlatformNumber(raw, { isRial = false, allowNegative = false } = {}) {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: 0, empty: true };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, error: 'مقدار عددی نامعتبر است.' };
    const converted = isRial ? Math.round(raw / 10) : Math.round(raw);
    if (!allowNegative && converted < 0) return { ok: false, error: 'مبلغ نمی‌تواند منفی باشد.' };
    if (Math.abs(converted) > MAX_SAFE_TOMAN) return { ok: false, error: 'مبلغ از سقف مجاز بیشتر است.' };
    return { ok: true, value: converted, empty: false };
  }

  let s = toLatinDigits(String(raw))
    .replace(/تومان|ریال|ت|ر|IRR|IRT/gi, '')
    .replace(/[,٬،_\s]/g, '')
    .replace(/−/g, '-')
    .trim();

  if (!s) return { ok: true, value: 0, empty: true };
  // اعداد با جداکننده هزارگان نقطه‌ای (مثل 120.000 یا 1.250.000)
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    return { ok: false, error: `فرمت عدد نامعتبر: ${cleanText(raw, 40)}` };
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return { ok: false, error: 'مقدار عددی نامعتبر است.' };
  const converted = isRial ? Math.round(num / 10) : Math.round(num);
  if (!allowNegative && converted < 0) return { ok: false, error: 'مبلغ نمی‌تواند منفی باشد.' };
  if (Math.abs(converted) > MAX_SAFE_TOMAN) return { ok: false, error: 'مبلغ از سقف مجاز بیشتر است.' };
  return { ok: true, value: converted, empty: false };
}

/** تبدیل تاریخ شمسی یا میلادی به فرمت استاندارد شمسی YYYY/MM/DD */
export function normalizePlatformDate(raw) {
  const s = toLatinDigits(String(raw ?? '')).trim();
  if (!s) return '';
  // اگر تاریخ به همراه ساعت است، بخش تاریخ را جدا کن
  const datePart = s.split(/[T\s]+/)[0].replace(/[-.]/g, '/');

  // تاریخ شمسی مستقیم (سال ۱۳۰۰ تا ۱۴۹۹)
  const direct = parseJalaliV6(datePart);
  if (direct && direct.y >= 1300 && direct.y <= 1499) {
    return direct.iso;
  }

  // تاریخ میلادی YYYY/MM/DD (سال ۱۹۹۰ تا ۲۰۹۹)
  const gMatch = datePart.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (gMatch) {
    const gy = Number(gMatch[1]);
    const gm = Number(gMatch[2]);
    const gd = Number(gMatch[3]);
    if (gy >= 1990 && gy <= 2099 && gm >= 1 && gm <= 12 && gd >= 1 && gd <= 31) {
      const j = gregorianToJalali(gy, gm, gd);
      if (j) {
        const iso = `${j.jy}/${String(j.jm).padStart(2, '0')}/${String(j.jd).padStart(2, '0')}`;
        if (parseJalaliV6(iso)) return iso;
      }
    }
  }

  // تاریخ DD/MM/YYYY شمسی یا میلادی معکوس
  const revMatch = datePart.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (revMatch) {
    const d = Number(revMatch[1]);
    const m = Number(revMatch[2]);
    const y = Number(revMatch[3]);
    if (y >= 1300 && y <= 1499) {
      const iso = `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
      if (parseJalaliV6(iso)) return iso;
    }
    if (y >= 1990 && y <= 2099) {
      const j = gregorianToJalali(y, m, d);
      if (j) {
        const iso = `${j.jy}/${String(j.jm).padStart(2, '0')}/${String(j.jd).padStart(2, '0')}`;
        if (parseJalaliV6(iso)) return iso;
      }
    }
  }

  return '';
}

const COLUMN_PATTERNS = Object.freeze({
  platformOrderRef: [
    /کد\s*سفارش/i, /شماره\s*سفارش/i, /کد\s*رهگیری/i, /شماره\s*پیگیری/i, /شناسه\s*سفارش/i,
    /مرجع/i, /order[_\s-]?id/i, /order[_\s-]?ref/i, /platform[_\s-]?ref/i, /tracking/i, /reference/i, /^ref$/i, /^id$/i, /شناسه/i,
  ],
  saleDate: [
    /تاریخ\s*فروش/i, /تاریخ\s*ثبت/i, /تاریخ\s*سفارش/i, /تاریخ\s*تراکنش/i, /تاریخ/i,
    /sale[_\s-]?date/i, /created[_\s-]?at/i, /order[_\s-]?date/i, /^date$/i,
  ],
  grossAmount: [
    /مبلغ\s*کل/i, /مبلغ\s*فروش/i, /مبلغ\s*سفارش/i, /مبلغ\s*ناخالص/i, /مبلغ\s*فاکتور/i, /جمع\s*کل/i,
    /gross/i, /total[_\s-]?amount/i, /order[_\s-]?amount/i, /^amount$/i, /مبلغ/i, /قیمت/i,
  ],
  feeAmount: [
    /کارمزد/i, /کمیسیون/i, /پورسانت\s*پلتفرم/i, /کسر\s*کارمزد/i,
    /fee/i, /commission/i,
  ],
  netAmount: [
    /خالص/i, /قابل\s*پرداخت/i, /قابل\s*دریافت/i, /مبلغ\s*واریزی/i, /مبلغ\s*تسویه/i, /سهم\s*فروشنده/i,
    /net[_\s-]?amount/i, /payable/i, /settlement/i, /^net$/i,
  ],
  customerName: [
    /نام\s*مشتری/i, /نام\s*خریدار/i, /خریدار/i, /مشتری/i, /تحویل\s*گیرنده/i,
    /customer[_\s-]?name/i, /buyer/i, /^customer$/i, /^name$/i, /نام/i,
  ],
  customerPhone: [
    /موبایل/i, /شماره\s*همراه/i, /تلفن/i, /شماره\s*تماس/i, /همراه/i,
    /phone/i, /mobile/i, /tel/i,
  ],
});

/** حدس هوشمند نگاشت ستون‌های فایل اکسل/CSV پلتفرم */
export function detectPlatformColumns(headers = [], savedMapping = null) {
  const list = Array.isArray(headers) ? headers.map((h) => String(h ?? '').trim()).filter(Boolean) : [];
  const headerSet = new Set(list);
  const mapping = {
    platformOrderRef: '',
    saleDate: '',
    grossAmount: '',
    feeAmount: '',
    netAmount: '',
    customerName: '',
    customerPhone: '',
  };

  // اولویت با نگاشت ذخیره‌شده قبلی کاربر (اگر ستون در فایل جدید موجود باشد)
  if (savedMapping && typeof savedMapping === 'object') {
    for (const k of Object.keys(mapping)) {
      if (savedMapping[k] && headerSet.has(savedMapping[k])) {
        mapping[k] = savedMapping[k];
      }
    }
  }

  const used = new Set(Object.values(mapping).filter(Boolean));
  for (const [field, patterns] of Object.entries(COLUMN_PATTERNS)) {
    if (mapping[field]) continue;
    for (const pat of patterns) {
      const found = list.find((h) => !used.has(h) && pat.test(h));
      if (found) {
        mapping[field] = found;
        used.add(found);
        break;
      }
    }
  }

  return mapping;
}

/** پارس ساده متن چسبانده‌شده (TSV/CSV) به آرایه ردیف‌های شیء‌دار */
export function parsePastedDelimitedText(text) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!raw) return { headers: [], rows: [] };
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return { headers: [], rows: [] };

  const first = lines[0];
  const sep = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ',';
  const splitLine = (line) =>
    line.split(sep).map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"'));

  const headers = splitLine(lines[0]).map((h, i) => h || `ستون ${i + 1}`);
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitLine(lines[i]);
    const obj = {};
    let hasValue = false;
    headers.forEach((h, idx) => {
      const val = cells[idx] ?? '';
      if (val !== '') hasValue = true;
      obj[h] = val;
    });
    if (hasValue) rows.push(obj);
  }
  return { headers, rows };
}

/**
 * تبدیل ردیف‌های خام اکسل/CSV به پیش‌نویس ردیف‌های platformSales با اعتبارسنجی،
 * تبدیل ریال→تومان و تشخیص تکراری‌های درون فایل و داده‌های موجود.
 */
export function mapSpreadsheetToPlatformSales(
  rows = [],
  mapping = {},
  { platform = 'snap', isRial = false, existingSales = [] } = {}
) {
  const platKey = normalizeChannelKey(platform);
  const existingRefs = new Set(
    (existingSales || [])
      .filter((s) => s && !s.deletedAt && normalizeChannelKey(s.platform) === platKey)
      .map((s) => String(s.platformOrderRef || '').trim())
      .filter(Boolean)
  );
  const seenInFile = new Set();

  const validRows = [];
  const duplicateRows = [];
  const errorRows = [];

  (rows || []).forEach((row, index) => {
    const rowNum = index + 2; // ردیف اول هدر است
    const refRaw = mapping.platformOrderRef ? row[mapping.platformOrderRef] : '';
    const dateRaw = mapping.saleDate ? row[mapping.saleDate] : '';
    const grossRaw = mapping.grossAmount ? row[mapping.grossAmount] : '';
    const feeRaw = mapping.feeAmount ? row[mapping.feeAmount] : '';
    const netRaw = mapping.netAmount ? row[mapping.netAmount] : '';
    const nameRaw = mapping.customerName ? row[mapping.customerName] : '';
    const phoneRaw = mapping.customerPhone ? row[mapping.customerPhone] : '';

    const platformOrderRef = cleanText(toLatinDigits(String(refRaw ?? '')).trim(), 80);
    if (!platformOrderRef) {
      errorRows.push({ rowNum, reason: 'کد سفارش پلتفرم خالی است.', raw: row });
      return;
    }

    if (existingRefs.has(platformOrderRef)) {
      duplicateRows.push({ rowNum, platformOrderRef, reason: 'قبلاً در سیستم ثبت شده است.' });
      return;
    }
    if (seenInFile.has(platformOrderRef)) {
      duplicateRows.push({ rowNum, platformOrderRef, reason: 'در همین فایل تکرار شده است.' });
      return;
    }
    seenInFile.add(platformOrderRef);

    const saleDate = normalizePlatformDate(dateRaw);
    if (!saleDate) {
      errorRows.push({ rowNum, platformOrderRef, reason: `تاریخ نامعتبر: ${cleanText(dateRaw, 30)}`, raw: row });
      return;
    }

    const grossParsed = parsePlatformNumber(grossRaw, { isRial });
    if (!grossParsed.ok || grossParsed.empty || grossParsed.value <= 0) {
      errorRows.push({
        rowNum,
        platformOrderRef,
        reason: grossParsed.ok ? 'مبلغ کل فروش باید بزرگ‌تر از صفر باشد.' : grossParsed.error,
        raw: row,
      });
      return;
    }

    const feeParsed = parsePlatformNumber(feeRaw, { isRial });
    if (!feeParsed.ok) {
      errorRows.push({ rowNum, platformOrderRef, reason: `کارمزد نامعتبر: ${feeParsed.error}`, raw: row });
      return;
    }

    const netParsed = parsePlatformNumber(netRaw, { isRial });
    if (!netParsed.ok) {
      errorRows.push({ rowNum, platformOrderRef, reason: `مبلغ خالص نامعتبر: ${netParsed.error}`, raw: row });
      return;
    }

    const grossAmount = grossParsed.value;
    let feeAmount = feeParsed.empty ? 0 : feeParsed.value;
    let netAmount = netParsed.empty ? 0 : netParsed.value;

    if (feeParsed.empty && !netParsed.empty) {
      feeAmount = Math.max(0, grossAmount - netAmount);
    } else if (netParsed.empty) {
      netAmount = Math.max(0, grossAmount - feeAmount);
    }

    if (feeAmount > grossAmount) {
      errorRows.push({ rowNum, platformOrderRef, reason: 'مبلغ کارمزد بیشتر از مبلغ کل فروش است.', raw: row });
      return;
    }

    const customerName = cleanText(nameRaw, 80);
    const customerPhone = normalizePlatformPhone(phoneRaw);
    const customerRef = cleanText([customerName, customerPhone].filter(Boolean).join(' · '), 120);

    validRows.push({
      rowNum,
      platform: platKey,
      platformOrderRef,
      saleDate,
      grossAmount,
      feeAmount,
      netAmount,
      feeSpecified: !(feeParsed.empty && netParsed.empty),
      customerName,
      customerPhone,
      customerRef,
      raw: row,
    });
  });

  return {
    validRows,
    duplicateRows,
    errorRows,
    summary: {
      totalInput: (rows || []).length,
      validCount: validRows.length,
      duplicateCount: duplicateRows.length,
      errorCount: errorRows.length,
      totalGross: validRows.reduce((s, r) => s + r.grossAmount, 0),
      totalFee: validRows.reduce((s, r) => s + r.feeAmount, 0),
      totalNet: validRows.reduce((s, r) => s + r.netAmount, 0),
    },
  };
}

/** محاسبه مبلغ فروش خالص سفارش (پس از مرجوعی/تعویض) بدون وابستگی به accountingEngine */
function orderNetSalesToman(order, om = {}) {
  if (!order) return 0;
  const rial = Number(order.amountRial || 0);
  const gross = rial > 0
    ? Math.round(rial / 10)
    : Number(order.amountToman || 0) > 0
      ? Math.round(Number(order.amountToman))
      : Math.round(Number(order.amount || 0));
  const type = om?.type || (order?.status === 'exchange' ? 'exchange' : 'none');
  let returnAmount = 0;
  if (type === 'return') {
    returnAmount = Number(om?.returnAmount) > 0 ? Math.round(Number(om.returnAmount)) : gross;
  } else if (type === 'exchange') {
    const newPrice = Number(om?.newPrice) > 0 ? Math.round(Number(om.newPrice)) : 0;
    if (newPrice > 0) returnAmount = gross - newPrice;
    else if (om?.returnAmount !== undefined && om?.returnAmount !== '' && Number(om.returnAmount) !== 0) {
      returnAmount = Math.round(Number(om.returnAmount));
    }
  } else if (Array.isArray(order?.returns) && order.returns.length > 0) {
    returnAmount = order.returns.reduce((s, r) => s + Math.max(0, Math.round(Number(r?.refundAmount) || 0)), 0);
  }
  return Math.max(0, gross - returnAmount);
}

/**
 * موتور خالص تطبیق ۳ سطحی ردیف‌های فروش پلتفرم با سفارش‌های سیستم:
 *
 * ترتیب اولویت تطبیق:
 * 1. کد سفارش/رهگیری پلتفرم (`platformOrderRef` روی `orderFin` یا سفارش یا کد سفارش)
 * 2. موبایل + مبلغ + تاریخ (±۳ روز پیش‌فرض)
 * 3. نام مشتری + مبلغ
 * (و در صورت تطبیق کد/موبایل+تاریخ با اختلاف مبلغ → وضعیت `amount_diff`)
 *
 * وضعیت‌های خروجی هر ردیف:
 * - `matched`: تطبیق کامل (مبلغ و کارمزد مطابق انتظار)
 * - `fee_diff`: سفارش و مبلغ فروش منطبق است اما کارمزد واقعی با کارمزد بازه‌ای تفاوت دارد
 * - `amount_diff`: سفارش منطبق است اما مبلغ فروش پلتفرم با سیستم تفاوت دارد
 * - `unmatched_platform`: در فایل پلتفرم هست ولی در سیستم ما یافت نشد
 * به‌علاوه `unmatchedSystem[]` (`unmatched_system`): در سیستم ما پلتفرمی است ولی در پلتفرم یافت نشد.
 */
export function matchPlatformSales(
  sales = [],
  orders = [],
  {
    platform = '',
    omMap = {},
    orderFin = {},
    platformConfigs = null,
    settings = null,
    existingSales = [],
    maxDateDiffDays = 3,
  } = {}
) {
  const filterPlat = platform ? normalizeChannelKey(platform) : '';
  const installmentKeys = new Set(getInstallmentPlatformKeys({ platformConfigs }));

  // آماده کردن سفارش‌های واجد شرایط سیستم
  const sysOrders = [];
  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap?.[o.id] || {};
    if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) continue;
    const fin = orderFin?.[o.id] || {};
    const payKey = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
    if (filterPlat) {
      if (payKey !== filterPlat) continue;
    } else if (!installmentKeys.has(payKey)) {
      continue;
    }
    const netSales = orderNetSalesToman(o, om);
    const feeRes = Fees.resolveFeeBp(payKey, o.date, platformConfigs, settings);
    const expectedFee = Math.round((netSales * feeRes.feeBp) / 10000);
    sysOrders.push({
      order: o,
      orderId: o.id,
      code: String(o.stableCode || o.code || '').trim(),
      payKey,
      date: o.date || '',
      netSales,
      expectedFee,
      expectedNet: Math.max(0, netSales - expectedFee),
      phone10: normalizePlatformPhone(o.phone || o.mobile),
      normName: normalizeFaName(o.customerName || o.customer),
      storedRef: cleanText(toLatinDigits(String(fin.platformOrderRef || o.platformOrderRef || '')).trim(), 80),
    });
  }

  // نمایه سازی برای تطبیق O(N+M) در مقیاس ۵۰٬۰۰۰ سفارش و ۲۰٬۰۰۰ ردیف
  const pushIndex = (map, key, item) => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push(item);
  };
  const byPlatStoredRef = new Map();
  const byPlatCode = new Map();
  const byPlatPhone = new Map();
  const byPlatNameAmount = new Map();
  const byPlatAmount = new Map();
  for (let i = 0; i < sysOrders.length; i += 1) {
    const c = sysOrders[i];
    if (c.storedRef) pushIndex(byPlatStoredRef, `${c.payKey}|${c.storedRef}`, c);
    if (c.code) pushIndex(byPlatCode, `${c.payKey}|${c.code}`, c);
    if (c.phone10) pushIndex(byPlatPhone, `${c.payKey}|${c.phone10}`, c);
    if (c.normName) pushIndex(byPlatNameAmount, `${c.payKey}|${c.normName}|${c.netSales}`, c);
    pushIndex(byPlatAmount, `${c.payKey}|${c.netSales}`, c);
  }

  // شناسه سفارش‌هایی که قبلاً در existingSales به ردیف دیگری متصل شده‌اند
  const alreadyMatchedOrderIds = new Set(
    (existingSales || [])
      .filter((s) => s && !s.deletedAt && s.matchedOrderId && s.matchStatus !== 'ignored')
      .map((s) => s.matchedOrderId)
  );
  const usedOrderIds = new Set();

  const jalaliDiffCache = new Map();
  const dateDiffAbs = (d1, d2) => {
    const k = `${d1 || ''}|${d2 || ''}`;
    let diff = jalaliDiffCache.get(k);
    if (diff === undefined) {
      const raw = daysBetweenJalali(d1, d2);
      diff = raw === null ? Infinity : Math.abs(raw);
      if (jalaliDiffCache.size < 50000) jalaliDiffCache.set(k, diff);
    }
    return diff;
  };

  const results = [];

  for (const sale of sales || []) {
    const salePlat = normalizeChannelKey(sale.platform || filterPlat || 'snap');
    const saleRef = cleanText(toLatinDigits(String(sale.platformOrderRef || '')).trim(), 80);
    const salePhone = normalizePlatformPhone(sale.customerPhone || sale.customerRef);
    const saleName = normalizeFaName(sale.customerName || sale.customerRef);
    const saleGross = roundToman(sale.grossAmount);
    const saleFee = roundToman(sale.feeAmount);
    const saleDate = normalizePlatformDate(sale.saleDate) || sale.saleDate || '';

    let matched = null;
    let matchTier = 'none';
    let matchReason = '';

    // سطح ۱: تطبیق دقیق با کد سفارش پلتفرم ذخیره‌شده روی سفارش یا کد سفارش
    if (saleRef) {
      const refBucket = byPlatStoredRef.get(`${salePlat}|${saleRef}`);
      if (refBucket) {
        for (const c of refBucket) {
          if (!usedOrderIds.has(c.orderId)) {
            matched = c;
            break;
          }
        }
      }
      if (!matched) {
        const codeBucket = byPlatCode.get(`${salePlat}|${saleRef}`);
        if (codeBucket) {
          for (const c of codeBucket) {
            if (!usedOrderIds.has(c.orderId) && (c.netSales === saleGross || dateDiffAbs(saleDate, c.date) <= maxDateDiffDays)) {
              matched = c;
              break;
            }
          }
        }
      }
      if (matched) {
        matchTier = 'tier1_ref';
        matchReason = 'تطبیق با کد سفارش/رهگیری پلتفرم';
      }
    }

    // سطح ۲: موبایل + مبلغ + تاریخ (±۳ روز)
    if (!matched && salePhone) {
      const phoneBucket = byPlatPhone.get(`${salePlat}|${salePhone}`);
      if (phoneBucket) {
        let best = null;
        let bestDiff = Infinity;
        for (const c of phoneBucket) {
          if (usedOrderIds.has(c.orderId) || c.netSales !== saleGross) continue;
          const diff = dateDiffAbs(saleDate, c.date);
          if (diff <= maxDateDiffDays && diff < bestDiff) {
            best = c;
            bestDiff = diff;
          }
        }
        if (best) {
          matched = best;
          matchTier = 'tier2_phone_amount_date';
          matchReason = `تطبیق موبایل + مبلغ + تاریخ (±${maxDateDiffDays} روز)`;
        }
      }
    }

    // سطح ۳: نام مشتری + مبلغ
    if (!matched && saleName) {
      let best = null;
      let bestDiff = Infinity;
      const exactBucket = byPlatNameAmount.get(`${salePlat}|${saleName}|${saleGross}`);
      if (exactBucket) {
        for (const c of exactBucket) {
          if (usedOrderIds.has(c.orderId)) continue;
          const diff = dateDiffAbs(saleDate, c.date);
          if (!best || diff < bestDiff) {
            best = c;
            bestDiff = diff;
          }
        }
      }
      if (!best && saleName.length >= 4) {
        const amtBucket = byPlatAmount.get(`${salePlat}|${saleGross}`);
        if (amtBucket) {
          for (const c of amtBucket) {
            if (usedOrderIds.has(c.orderId) || !c.normName) continue;
            if (c.normName === saleName || c.normName.includes(saleName) || saleName.includes(c.normName)) {
              const diff = dateDiffAbs(saleDate, c.date);
              if (!best || diff < bestDiff) {
                best = c;
                bestDiff = diff;
              }
            }
          }
        }
      }
      if (best) {
        matched = best;
        matchTier = 'tier3_name_amount';
        matchReason = 'تطبیق نام مشتری + مبلغ فروش';
      }
    }

    // سطح ۴ (کمکی تشخیص اختلاف مبلغ): موبایل + تاریخ (±۳ روز) یکتا ولی مبلغ متفاوت
    if (!matched && salePhone) {
      const phoneBucket = byPlatPhone.get(`${salePlat}|${salePhone}`);
      if (phoneBucket) {
        const diffCandidates = [];
        for (const c of phoneBucket) {
          if (!usedOrderIds.has(c.orderId) && dateDiffAbs(saleDate, c.date) <= maxDateDiffDays) {
            diffCandidates.push(c);
          }
        }
        if (diffCandidates.length === 1) {
          matched = diffCandidates[0];
          matchTier = 'tier4_phone_date_amount_diff';
          matchReason = 'تطبیق موبایل و تاریخ با اختلاف مبلغ';
        }
      }
    }

    if (matched) {
      usedOrderIds.add(matched.orderId);
      const amountDiff = saleGross - matched.netSales;
      const feeMissing =
        sale.feeSpecified === false
        || sale.feeAmount === null
        || sale.feeAmount === undefined
        || (typeof sale.feeAmount === 'string' && sale.feeAmount.trim() === '');
      const feeDiff = feeMissing ? 0 : saleFee - matched.expectedFee;
      let matchStatus = 'matched';
      if (amountDiff !== 0) {
        matchStatus = 'amount_diff';
      } else if (feeDiff !== 0) {
        matchStatus = 'fee_diff';
      }
      results.push({
        ...sale,
        platform: salePlat,
        platformOrderRef: saleRef,
        saleDate,
        grossAmount: saleGross,
        feeAmount: saleFee,
        netAmount: roundToman(sale.netAmount ?? Math.max(0, saleGross - saleFee)),
        matchedOrderId: matched.orderId,
        matchedOrderCode: matched.code,
        matchedCustomerName: matched.order.customerName || matched.order.customer || '',
        matchedOrderDate: matched.date,
        systemGross: matched.netSales,
        systemExpectedFee: matched.expectedFee,
        amountDiff,
        feeDiff,
        matchTier,
        matchReason,
        matchStatus,
      });
    } else {
      results.push({
        ...sale,
        platform: salePlat,
        platformOrderRef: saleRef,
        saleDate,
        grossAmount: saleGross,
        feeAmount: saleFee,
        netAmount: roundToman(sale.netAmount ?? Math.max(0, saleGross - saleFee)),
        matchedOrderId: null,
        matchedOrderCode: '',
        matchedCustomerName: '',
        matchedOrderDate: '',
        systemGross: 0,
        systemExpectedFee: 0,
        amountDiff: 0,
        feeDiff: 0,
        matchTier: 'none',
        matchReason: 'سفارش متناظر در سیستم یافت نشد',
        matchStatus: 'unmatched_platform',
      });
    }
  }

  // سفارش‌های سیستم که در فایل پلتفرم (و ردیف‌های قبلی) یافت نشدند
  const unmatchedSystem = sysOrders
    .filter((c) => !usedOrderIds.has(c.orderId) && !alreadyMatchedOrderIds.has(c.orderId))
    .map((c) => ({
      orderId: c.orderId,
      code: c.code,
      date: c.date,
      customerName: c.order.customerName || c.order.customer || '',
      phone: c.order.phone || '',
      product: c.order.product || '',
      platform: c.payKey,
      systemGross: c.netSales,
      systemExpectedFee: c.expectedFee,
      expectedNet: c.expectedNet,
      matchStatus: 'unmatched_system',
    }));

  const summary = {
    total: results.length,
    matched: results.filter((r) => r.matchStatus === 'matched').length,
    feeDiff: results.filter((r) => r.matchStatus === 'fee_diff').length,
    amountDiff: results.filter((r) => r.matchStatus === 'amount_diff').length,
    unmatchedPlatform: results.filter((r) => r.matchStatus === 'unmatched_platform').length,
    unmatchedSystem: unmatchedSystem.length,
    totalGrossDiff: results.reduce((s, r) => s + r.amountDiff, 0),
    totalFeeDiff: results.reduce((s, r) => s + r.feeDiff, 0),
  };

  return { rows: results, unmatchedSystem, summary };
}

/**
 * تخصیص خودکار FIFO (قدیمی‌ترین سفارش‌های تسویه‌نشده اول) برای یک تسویه واریزی پلتفرم
 *
 * همیشه دقیق و بدون اعشار: `sum(allocations.amount) + unallocatedAmount === amount`.
 */
export function allocateSettlementFIFO(amount, pendingOrders = []) {
  const totalAmount = Math.max(0, roundToman(amount));
  const sorted = [...(pendingOrders || [])]
    .filter((o) => o && Math.max(0, roundToman(o.remainingOrderNet ?? o.expectedNet ?? 0)) > 0)
    .sort((a, b) => {
      const dCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dCmp !== 0) return dCmp;
      return String(a.code || a.orderId || '').localeCompare(String(b.code || b.orderId || ''));
    });

  let remaining = totalAmount;
  const allocations = [];

  for (const ord of sorted) {
    if (remaining <= 0) break;
    const due = Math.max(0, roundToman(ord.remainingOrderNet ?? ord.expectedNet ?? 0));
    if (due <= 0) continue;
    const take = Math.min(remaining, due);
    allocations.push({
      orderId: ord.orderId,
      platformSaleId: ord.platformSaleId || null,
      amount: take,
      expectedNet: due,
      fullySettled: take >= due,
    });
    remaining -= take;
  }

  return {
    allocations,
    allocatedTotal: totalAmount - remaining,
    unallocatedAmount: remaining, // پیش‌دریافت از پلتفرم در صورت مازاد
  };
}

/**
 * استخراج هوشمند مبلغ، تاریخ و شماره پیگیری از متن رسید بانکی/پلتفرم (با سطح اطمینان)
 */
export function extractSettlementReceiptHints(rawText = '') {
  const text = toLatinDigits(String(rawText ?? '')).trim();
  if (!text) {
    return {
      amount: null,
      isRialDetected: false,
      date: '',
      trackingCode: '',
      confidence: 'low',
      warnings: ['متن رسید خالی است.'],
    };
  }

  const warnings = [];
  let amount = null;
  let isRialDetected = false;
  let score = 0;

  // استخراج تاریخ شمسی
  let date = '';
  const dateMatch = text.match(/\b(1[34]\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  if (dateMatch) {
    const iso = `${dateMatch[1]}/${String(dateMatch[2]).padStart(2, '0')}/${String(dateMatch[3]).padStart(2, '0')}`;
    if (parseJalaliV6(iso)) {
      date = iso;
      score += 1;
    }
  } else {
    warnings.push('تاریخ شمسی معتبر در متن رسید یافت نشد.');
  }

  // استخراج شماره پیگیری / مرجع / ارجاع
  let trackingCode = '';
  const trackMatch = text.match(/(?:پیگیری|مرجع|ارجاع|شماره\s*رسید|سند|ref|rrn|trace)\s*[:：\-]?\s*([A-Za-z0-9\-]{5,32})/i);
  if (trackMatch) {
    trackingCode = trackMatch[1].trim();
    score += 1;
  }

  // استخراج مبلغ با واحد مشخص (ریال یا تومان)
  const amtWithUnit = text.match(/(?:مبلغ|واریز|واریزی|بهای|جمع)?\s*[:：]?\s*(\d{1,3}(?:[,٬،]\d{3})+|\d{5,12})\s*(ریال|تومان|IRR|IRT)/i);
  if (amtWithUnit) {
    const unit = amtWithUnit[2].toLowerCase();
    isRialDetected = unit === 'ریال' || unit === 'irr';
    const parsed = parsePlatformNumber(amtWithUnit[1], { isRial: isRialDetected });
    if (parsed.ok && parsed.value > 0) {
      amount = parsed.value;
      score += 2;
      if (isRialDetected) {
        warnings.push('واحد «ریال» تشخیص داده شد و مبلغ به تومان (÷۱۰) تبدیل شد؛ لطفاً بررسی کنید.');
      }
    }
  } else {
    // جستجوی عدد کنار کلمه «مبلغ» بدون واحد صریح
    const amtLabelled = text.match(/(?:مبلغ|واریز|واریزی)\s*[:：]?\s*(\d{1,3}(?:[,٬،]\d{3})+|\d{5,12})/);
    if (amtLabelled) {
      const parsed = parsePlatformNumber(amtLabelled[1], { isRial: false });
      if (parsed.ok && parsed.value > 0) {
        amount = parsed.value;
        score += 1;
        warnings.push('واحد مبلغ (ریال یا تومان) مشخص نبود؛ به‌صورت تومان در نظر گرفته شد (اطمینان پایین).');
      }
    } else {
      warnings.push('مبلغ مشخصی در متن رسید تشخیص داده نشد.');
    }
  }

  const confidence = score >= 4 ? 'high' : score >= 2 ? 'medium' : 'low';
  if (confidence === 'low' && warnings.length === 0) {
    warnings.push('اطمینان استخراج پایین است؛ لطفاً مقادیر را دستی بررسی کنید.');
  }

  return {
    amount,
    isRialDetected,
    date,
    trackingCode,
    confidence,
    warnings,
  };
}

/**
 * گزارش اختلاف تسویه و کارمزد:
 * مقایسه مبلغ مورد انتظار تسویه در مقابل واریزی واقعی + اختلاف کارمزد و مبلغ فروش به تفکیک سفارش
 */
export function computeDiscrepancyReport(receivables, accData = {}) {
  const platforms = Array.isArray(receivables?.platforms) ? receivables.platforms : [];
  const platformSummary = platforms.map((p) => ({
    platform: p.platform,
    label: p.label,
    expectedNetTotal: p.netSales,
    confirmedSettled: p.confirmedSettled,
    settlementGap: p.remaining, // مثبت = هنوز طلب داریم، منفی = مازاد واریز/پیش‌دریافت
    feeVarianceTotal: p.totalFeeVariance,
    ordersCount: p.ordersCount,
  }));

  const orderVariances = [];
  for (const p of platforms) {
    for (const o of p.orders || []) {
      const hasFeeVar = Math.round(o.feeVariance || 0) !== 0;
      const hasGrossVar = Math.round(o.grossVariance || 0) !== 0;
      if (hasFeeVar || hasGrossVar) {
        orderVariances.push({
          platform: p.platform,
          platformLabel: p.label,
          orderId: o.orderId,
          code: o.code,
          date: o.date,
          customerName: o.customerName,
          systemGross: o.netSales,
          platformGross: o.platformGross ?? o.netSales,
          grossVariance: Math.round(o.grossVariance || 0),
          estimatedFee: o.scheduleFee ?? o.estimatedFee,
          realFee: o.realFee || o.estimatedFee,
          feeVariance: Math.round(o.feeVariance || 0),
          platformOrderRef: o.platformOrderRef || '',
        });
      }
    }
  }

  const unmatchedPlatformSales = (accData?.platformSales || [])
    .filter((ps) => ps && !ps.deletedAt && (!ps.matchedOrderId || ps.matchStatus === 'unmatched' || ps.matchStatus === 'unmatched_platform' || ps.matchStatus === 'amount_diff'))
    .map((ps) => ({
      id: ps.id,
      platform: ps.platform,
      platformOrderRef: ps.platformOrderRef,
      saleDate: ps.saleDate,
      grossAmount: ps.grossAmount,
      feeAmount: ps.feeAmount,
      netAmount: ps.netAmount,
      matchStatus: ps.matchStatus,
      customerRef: ps.customerRef || '',
    }));

  return {
    platformSummary,
    orderVariances: orderVariances.sort((a, b) => Math.abs(b.feeVariance) + Math.abs(b.grossVariance) - (Math.abs(a.feeVariance) + Math.abs(a.grossVariance))),
    unmatchedPlatformSales,
    totals: {
      totalExpectedNet: platformSummary.reduce((s, p) => s + p.expectedNetTotal, 0),
      totalConfirmedSettled: platformSummary.reduce((s, p) => s + p.confirmedSettled, 0),
      totalSettlementGap: platformSummary.reduce((s, p) => s + p.settlementGap, 0),
      totalFeeVariance: orderVariances.reduce((s, x) => s + x.feeVariance, 0),
      totalGrossVariance: orderVariances.reduce((s, x) => s + x.grossVariance, 0),
      varianceOrdersCount: orderVariances.length,
      unmatchedPlatformCount: unmatchedPlatformSales.length,
    },
  };
}

export const Reconcile = Object.freeze({
  normalizeFaName,
  normalizePlatformPhone,
  parsePlatformNumber,
  normalizePlatformDate,
  detectPlatformColumns,
  parsePastedDelimitedText,
  mapSpreadsheetToPlatformSales,
  matchPlatformSales,
  allocateSettlementFIFO,
  extractSettlementReceiptHints,
  computeDiscrepancyReport,
});
