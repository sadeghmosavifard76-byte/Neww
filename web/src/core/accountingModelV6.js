/**
 * مدل داده‌ی خالص و مهاجرت خودکار حسابداری «امپراطور چرم» — نسخه ۶ (Schema v6)
 *
 * بدون وابستگی به DOM؛ شامل:
 * - پیش‌فرض‌های v6 (پلتفرم‌های قسطی با پیش‌فرض اسنپ ۱۱٪، موجودیت‌های جدید v6)
 * - اعتبارسنجی سخت‌گیرانه اعداد صحیح تومان (رد مبلغ اعشاری، منفی یا بالاتر از سقف)، تاریخ شمسی و بیس‌پوینت
 * - مهاجرت خالص و ایدمپوتنت `migrateAccData(raw, options)` از v5 به v6 بدون از دست رفتن داده
 *   و تبدیل `expenses` / `payments` (و در صورت ارسال `orders`) به دفتر ایدمپوتنت `cashTxns`
 * - محاسبه غیرتکراری `computeReceivableBatches` و موجودی حساب‌ها صرفاً از روی `cashTxns`
 */

import { cleanText } from './security.js';
import { toLatinDigits, toJalaliISO, jalaliToGregorian } from './jalali.js';
import { orderAmountToman, detectPaymentMethod } from './crmEngine.js';
import { deriveOrderLines } from './orderLines.js';

export const ACC_SCHEMA_VERSION = 6;
export const MAX_SAFE_TOMAN_V6 = 50_000_000_000;
export const LEGACY_SNAP_DEFAULT_BP = 600;
export const V6_SNAP_DEFAULT_BP = 1100; // ۱۱٪ طبق قانون کسب‌وکار نسخه ۶

export const ACCOUNT_KINDS = Object.freeze(['cash', 'bank', 'wallet', 'pos', 'platform_wallet', 'other']);
export const ACCOUNT_KIND_LABELS = Object.freeze({
  cash: 'صندوق / تنخواه',
  bank: 'کارت / حساب بانکی',
  wallet: 'کیف پول',
  pos: 'دستگاه پوز / درگاه',
  platform_wallet: 'کیف پول پلتفرم',
  other: 'سایر حساب‌ها',
});

export const IRANIAN_BANK_PRESETS = Object.freeze([
  'ملت',
  'ملی',
  'سامان',
  'پاسارگاد',
  'تجارت',
  'صادرات',
  'سپه',
  'کشاورزی',
  'بلو',
  'آینده',
  'شهر',
  'پارسیان',
  'رفاه',
]);

export const DEFAULT_ACCOUNT_CHANNELS = Object.freeze([
  { key: 'cash', label: 'فروش نقدی / کارت / پوز' },
  { key: 'snap', label: 'تسویه اسنپ‌پی' },
  { key: 'digi', label: 'تسویه دیجی‌پی' },
  { key: 'torob', label: 'تسویه ترب‌پی' },
  { key: 'supplier', label: 'پرداخت به تأمین‌کنندگان' },
  { key: 'expense', label: 'پرداخت هزینه‌ها' },
]);

export const V6_ARRAY_ENTITY_KEYS = Object.freeze([
  'platformConfigs',
  'platformSales',
  'settlements',
  'cashTxns',
  'supplierDeliveries',
  'supplierPurchases',
  'supplierDispatches',
  'supplierCharges',
  'supplierPostagePayables',
  'discountBatches',
  'reminders',
  'delegations',
]);

export const CASH_TXN_SOURCE_TYPES = Object.freeze([
  'settlement',
  'cash_sale',
  'deposit',
  'pos_fee',
  'refund',
  'expense',
  'supplier_payment',
  'supplier_refund',
  'supplier_charge',
  'owner',
  'transfer',
  'cheque',
  'manual',
  'installment',
  'discount_refund',
]);

export const SUPPLIER_CHARGE_REASONS = Object.freeze([
  'cancellation',
  'shipping',
  'return_fee',
  'delay_fine',
  'damaged_wrong',
  'other',
]);

export const SUPPLIER_CHARGE_REASON_LABELS = Object.freeze({
  cancellation: 'کنسلی سفارش',
  shipping: 'هزینه‌ی ارسال',
  return_fee: 'هزینه‌ی برگشت',
  delay_fine: 'جریمه‌ی تأخیر',
  damaged_wrong: 'کالای خراب / اشتباه',
  other: 'سایر',
});

export const SUPPLIER_CHARGE_SHARE_MODES = Object.freeze(['none', 'half', 'all', 'custom']);
export const SUPPLIER_CHARGE_STATUSES = Object.freeze(['recorded', 'voided']);

export const SETTLE_CYCLES = Object.freeze(['weekly', 'monthly', 'both']);
export const MATCH_STATUSES = Object.freeze([
  'matched',
  'unmatched',
  'unmatched_platform',
  'unmatched_system',
  'amount_diff',
  'fee_diff',
  'ignored',
]);
export const SUPPLIER_PAYABLE_STATUSES = Object.freeze(['not_due', 'due', 'paid']);
export const FULFILLMENT_STATUSES = Object.freeze(['pending', 'packed', 'shipped', 'delivered', 'returned', 'cancelled']);
export const SOURCING_MODES = Object.freeze(['supplier', 'warehouse']);
export const DELIVERY_STATES = Object.freeze([
  'ordered',
  'delivered_to_warehouse',
  'shipped_by_supplier',
  'settled',
  'returned_to_supplier',
  'cancelled',
]);

/* ============================================================================
 * ابزارهای تاریخ شمسی مستقل و دقیق (سازگار با سال کبیسه ۳۳ساله و بدون وابستگی چرخشی)
 * ============================================================================ */

function isJalaliLeapV6(jy) {
  const r = ((Number(jy) % 33) + 33) % 33;
  return [1, 5, 9, 13, 17, 22, 26, 30].includes(r);
}

function daysInJalaliMonthV6(jy, jm) {
  if (jm < 1 || jm > 12) return 0;
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isJalaliLeapV6(jy) ? 30 : 29;
}

export function parseJalaliV6(raw) {
  const s = toLatinDigits(String(raw || '')).trim().replace(/-/g, '/');
  const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1300 || y > 1500 || mo < 1 || mo > 12) return null;
  const maxD = daysInJalaliMonthV6(y, mo);
  if (d < 1 || d > maxD) return null;
  const iso = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  return { y, m: mo, d, ym: `${y}/${String(mo).padStart(2, '0')}`, iso };
}

export function toEpochDayV6(jalaliIso) {
  const p = parseJalaliV6(jalaliIso);
  if (!p) return null;
  const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
  return Math.floor(Date.UTC(gy, gm - 1, gd) / 86400000);
}

function extractLast4DigitsV6(raw) {
  const digits = toLatinDigits(String(raw || '')).replace(/\D/g, '');
  if (!digits) return '';
  return digits.slice(-4);
}

export function createUuidV6() {
  if (globalThis.crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** ساخت کلید یکتای ایدمپوتنسی برای تراکنش‌های دفتر نقدی */
export function buildCashTxnIdempotencyKey(source) {
  const type = cleanText(source?.type || 'manual', 40);
  const id = cleanText(source?.id || '', 120);
  if (!id) return '';
  return `${type}:${id}`;
}

/** استخراج امن حساب پیش‌فرض از فهرست حساب‌های موجود (بدون هاردکد) */
export function resolveDefaultAccountId(accData, preferredKind = 'bank', fallbackId = '') {
  const accounts = Array.isArray(accData?.accounts) ? accData.accounts.filter((a) => a && !a.deletedAt && a.active !== false) : [];
  const byKind = accounts.find((a) => a.kind === preferredKind);
  if (byKind) return byKind.id;
  if (fallbackId && accounts.some((a) => a.id === fallbackId)) return fallbackId;
  const bankAcc = accounts.find((a) => a.kind === 'bank');
  if (bankAcc) return bankAcc.id;
  return accounts[0]?.id || fallbackId || '';
}

/** یافتن حساب مقصد پیش‌فرض یک کانال از `settings.defaultAccounts` و `platformConfigs` */
export function resolveChannelAccountId(accData, channel = 'cash') {
  const key = normalizeChannelKey(channel);
  const accounts = Array.isArray(accData?.accounts) ? accData.accounts.filter((a) => a && !a.deletedAt && a.active !== false) : [];
  const isActiveAcc = (id) => Boolean(id) && (!accounts.length || accounts.some((a) => a.id === id));

  const configured = accData?.settings?.defaultAccounts?.[channel] || accData?.settings?.defaultAccounts?.[key];
  if (isActiveAcc(configured)) return configured;

  const cfgs = Array.isArray(accData?.platformConfigs) ? accData.platformConfigs : [];
  const hit = cfgs.find((p) => p && !p.deletedAt && p.key === key);
  if (isActiveAcc(hit?.defaultAccountId)) return hit.defaultAccountId;

  if (channel === 'cash' || key === 'cash') {
    const posOrBank = accounts.find((a) => a.kind === 'pos' || a.kind === 'bank');
    if (posOrBank) return posOrBank.id;
  }
  return resolveDefaultAccountId(accData, 'bank');
}

/** یافتن حساب مقصد پیش‌فرض یک پلتفرم از `platformConfigs` و `settings.defaultAccounts` */
export function resolvePlatformDefaultAccountId(accData, platformKey) {
  return resolveChannelAccountId(accData, normalizeChannelKey(platformKey));
}

/** فهرست کلید پلتفرم‌های اقساطی فعال (بدون cash و other) */
export function getInstallmentPlatformKeys(accData) {
  const cfgs = Array.isArray(accData?.platformConfigs) ? accData.platformConfigs : [];
  const keys = cfgs
    .filter((p) => p && !p.deletedAt && p.active !== false && p.isInstallment !== false && p.key !== 'cash' && p.key !== 'other')
    .map((p) => normalizeChannelKey(p.key));
  if (!keys.length) return ['snap', 'digi', 'torob'];
  return Array.from(new Set(keys));
}

export function normalizeChannelKey(rawPay) {
  const p = String(rawPay || '').toLowerCase().trim();
  if (!p) return 'cash';
  if (p === 'snap' || p === 'snappay') return 'snap';
  if (p === 'digi' || p === 'digipay') return 'digi';
  if (p === 'torob' || p === 'torobpay') return 'torob';
  if (p === 'cash' || p === 'card' || p === 'gateway' || p === 'deposit') return 'cash';
  if (p === 'other') return 'other';
  if (/^[a-z0-9_-]{2,32}$/.test(p)) return p;
  const detected = detectPaymentMethod(rawPay, 'cash');
  if (detected === 'snappay') return 'snap';
  if (detected === 'digipay') return 'digi';
  if (detected === 'torobpay') return 'torob';
  if (detected === 'cash') return 'cash';
  return 'other';
}

/** اعتبارسنجی سخت‌گیرانه‌ی مبلغ صحیح تومان (رد صریح عدد اعشاری، منفی و خارج از سقف) */
export function validateStrictIntToman(raw, { allowZero = false, allowNegative = false, max = MAX_SAFE_TOMAN_V6, fieldLabel = 'مبلغ' } = {}) {
  if (raw === null || raw === undefined || raw === '') {
    if (allowZero) return { ok: true, value: 0 };
    return { ok: false, error: `${fieldLabel} الزامی است.` };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { ok: false, error: `${fieldLabel} باید عدد صحیح تومان باشد (اعشار مجاز نیست).` };
    }
    if (!allowNegative && raw < 0) return { ok: false, error: `${fieldLabel} نمی‌تواند منفی باشد.` };
    if (!allowZero && raw === 0) return { ok: false, error: `${fieldLabel} باید بزرگ‌تر از صفر باشد.` };
    if (Math.abs(raw) > max) return { ok: false, error: `${fieldLabel} از سقف مجاز بیشتر است.` };
    return { ok: true, value: raw };
  }
  const latin = toLatinDigits(String(raw)).replace(/[,٬،\s_]/g, '').trim();
  if (!latin) {
    if (allowZero) return { ok: true, value: 0 };
    return { ok: false, error: `${fieldLabel} الزامی است.` };
  }
  if (latin.includes('.')) {
    return { ok: false, error: `${fieldLabel} باید عدد صحیح تومان باشد (اعشار مجاز نیست).` };
  }
  if (!/^-?\d+$/.test(latin)) {
    return { ok: false, error: `${fieldLabel} باید یک عدد صحیح معتبر باشد.` };
  }
  const num = Number(latin);
  if (!Number.isSafeInteger(num)) {
    return { ok: false, error: `${fieldLabel} خارج از محدوده ایمن عددی است.` };
  }
  if (!allowNegative && num < 0) return { ok: false, error: `${fieldLabel} نمی‌تواند منفی باشد.` };
  if (!allowZero && num === 0) return { ok: false, error: `${fieldLabel} باید بزرگ‌تر از صفر باشد.` };
  if (Math.abs(num) > max) return { ok: false, error: `${fieldLabel} از سقف مجاز بیشتر است.` };
  return { ok: true, value: num };
}

/** اعتبارسنجی بیس‌پوینت عدد صحیح (۰ تا ۱۰۰۰۰) */
export function validateStrictBp(raw, { fieldLabel = 'نرخ کارمزد' } = {}) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: 0 };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { ok: false, error: `${fieldLabel} باید عدد صحیح بیس‌پوینت باشد.` };
    }
    if (raw < 0 || raw > 10000) {
      return { ok: false, error: `${fieldLabel} باید بین ۰ تا ۱۰۰۰۰ بیس‌پوینت (۰ تا ۱۰۰٪) باشد.` };
    }
    return { ok: true, value: raw };
  }
  const latin = toLatinDigits(String(raw)).replace(/[,٬،\s_]/g, '').trim();
  if (!/^\d+$/.test(latin)) {
    return { ok: false, error: `${fieldLabel} باید عدد صحیح بیس‌پوینت باشد.` };
  }
  const num = Number(latin);
  if (!Number.isSafeInteger(num) || num < 0 || num > 10000) {
    return { ok: false, error: `${fieldLabel} باید بین ۰ تا ۱۰۰۰۰ بیس‌پوینت (۰ تا ۱۰۰٪) باشد.` };
  }
  return { ok: true, value: num };
}

/** اعتبارسنجی سخت‌گیرانه‌ی هزینه/جریمه‌ی تأمین‌کننده (عدد صحیح تومان) */
export function validateSupplierChargeV6(input) {
  const supplierId = cleanText(input?.supplierId || '', 80);
  if (!supplierId) return { ok: false, error: 'انتخاب تأمین‌کننده الزامی است.' };

  const reason = SUPPLIER_CHARGE_REASONS.includes(input?.reason) ? input.reason : 'other';
  const parsedDate = parseJalaliV6(input?.date || toJalaliISO());
  if (!parsedDate) return { ok: false, error: 'تاریخ معتبر شمسی وارد کنید (مثال: 1404/02/15).' };

  const totalCostCheck = validateStrictIntToman(input?.totalCost ?? 0, {
    allowZero: true,
    allowNegative: false,
    fieldLabel: 'کل هزینه',
  });
  if (!totalCostCheck.ok) return { ok: false, error: totalCostCheck.error };

  const shareMode = SUPPLIER_CHARGE_SHARE_MODES.includes(input?.shareMode) ? input.shareMode : 'custom';
  let supplierShareVal = input?.supplierShare;
  if (shareMode === 'none') supplierShareVal = 0;
  else if (shareMode === 'all') supplierShareVal = totalCostCheck.value;
  else if (shareMode === 'half') supplierShareVal = Math.round(totalCostCheck.value / 2);

  const shareCheck = validateStrictIntToman(supplierShareVal ?? 0, {
    allowZero: true,
    allowNegative: false,
    fieldLabel: 'سهم تأمین‌کننده',
  });
  if (!shareCheck.ok) return { ok: false, error: shareCheck.error };

  if (totalCostCheck.value === 0 && shareCheck.value === 0) {
    return { ok: false, error: 'حداقل یکی از «کل هزینه» یا «سهم تأمین‌کننده» باید بزرگ‌تر از صفر باشد.' };
  }

  const payFromAccountId = totalCostCheck.value > 0 ? cleanText(input?.payFromAccountId || '', 60) : '';
  const status = input?.status === 'voided' ? 'voided' : 'recorded';

  return {
    ok: true,
    value: {
      supplierId,
      supplierName: cleanText(input?.supplierName || '', 80),
      orderId: cleanText(input?.orderId || '', 80),
      orderCode: cleanText(input?.orderCode || '', 40),
      reason,
      totalCost: totalCostCheck.value,
      shareMode,
      supplierShare: shareCheck.value,
      payFromAccountId,
      date: parsedDate.iso,
      note: cleanText(input?.note || '', 260),
      receiptImageId: cleanText(input?.receiptImageId || '', 120),
      status,
    },
  };
}

/* ============================================================================
 * موتور خالص کارمزدهای بازه‌ای (Fees — گام ۲)
 * ============================================================================ */

export function getLatestScheduleFeeBp(feeSchedule, fallbackBp = 0) {
  if (!Array.isArray(feeSchedule) || feeSchedule.length === 0) {
    return Number.isInteger(fallbackBp) ? fallbackBp : Math.round(Number(fallbackBp || 0));
  }
  const open = feeSchedule.find((r) => r && (r.toDate === null || r.toDate === '' || r.toDate === undefined));
  if (open && Number.isFinite(Number(open.feeBp))) return Math.round(Number(open.feeBp));
  const sorted = [...feeSchedule].sort((a, b) => (toEpochDayV6(b.fromDate) ?? -Infinity) - (toEpochDayV6(a.fromDate) ?? -Infinity));
  return Math.round(Number(sorted[0]?.feeBp ?? fallbackBp ?? 0));
}

export const Fees = Object.freeze({
  /**
   * اعتبارسنجی جدول بازه‌های کارمزد یک پلتفرم/کانال:
   * - تاریخ شمسی معتبر (از جمله بررسی سال کبیسه)
   * - fromDate ≤ toDate
   * - حداکثر یک بازه‌ی باز (toDate === null)
   * - بدون هیچ‌گونه هم‌پوشانی بین بازه‌ها
   * - نرخ کارمزد عدد صحیح بیس‌پوینت (۰ تا ۱۰۰۰۰)
   */
  validateFeeSchedule(schedule) {
    if (!Array.isArray(schedule) || schedule.length === 0) {
      return { ok: false, error: 'جدول کارمزد باید حداقل یک بازه زمانی داشته باشد.' };
    }
    const normalized = [];
    let openCount = 0;

    for (let i = 0; i < schedule.length; i += 1) {
      const row = schedule[i];
      if (!row || typeof row !== 'object') {
        return { ok: false, error: `ردیف ${i + 1} بازه کارمزد نامعتبر است.` };
      }
      const fromParsed = parseJalaliV6(row.fromDate);
      if (!fromParsed) {
        return { ok: false, error: `تاریخ شروع بازه «${row.fromDate || 'خالی'}» تاریخ شمسی معتبر نیست.` };
      }
      const fromEpoch = toEpochDayV6(fromParsed.iso);

      const rawTo = row.toDate === undefined || row.toDate === null ? '' : String(row.toDate).trim();
      let toIso = null;
      let toEpoch = null;
      if (rawTo) {
        const toParsed = parseJalaliV6(rawTo);
        if (!toParsed) {
          return { ok: false, error: `تاریخ پایان بازه «${rawTo}» تاریخ شمسی معتبر نیست.` };
        }
        toIso = toParsed.iso;
        toEpoch = toEpochDayV6(toIso);
        if (fromEpoch > toEpoch) {
          return { ok: false, error: `تاریخ شروع (${fromParsed.iso}) نمی‌تواند بعد از تاریخ پایان (${toIso}) باشد.` };
        }
      } else {
        openCount += 1;
        if (openCount > 1) {
          return { ok: false, error: 'فقط یک بازه می‌تواند بدون تاریخ پایان (باز تا الان) باشد.' };
        }
      }

      const bpCheck = validateStrictBp(row.feeBp, { fieldLabel: `نرخ کارمزد بازه ${fromParsed.iso}` });
      if (!bpCheck.ok) return bpCheck;

      normalized.push({
        id: cleanText(row.id || createUuidV6(), 80),
        fromDate: fromParsed.iso,
        toDate: toIso,
        feeBp: bpCheck.value,
        note: cleanText(row.note || '', 160),
        _fromEpoch: fromEpoch,
        _toEpoch: toEpoch,
      });
    }

    normalized.sort((a, b) => a._fromEpoch - b._fromEpoch);

    for (let i = 1; i < normalized.length; i += 1) {
      const prev = normalized[i - 1];
      const curr = normalized[i];
      if (prev._toEpoch === null) {
        return {
          ok: false,
          error: `بازه باز از ${prev.fromDate} با بازه شروع‌شده در ${curr.fromDate} هم‌پوشانی دارد.`,
        };
      }
      if (prev._toEpoch >= curr._fromEpoch) {
        return {
          ok: false,
          error: `بازه‌های ${prev.fromDate} تا ${prev.toDate} و ${curr.fromDate} تا ${curr.toDate || 'اکنون'} هم‌پوشانی دارند.`,
        };
      }
    }

    const clean = normalized.map(({ _fromEpoch, _toEpoch, ...rest }) => rest);
    return { ok: true, value: clean };
  },

  /**
   * یافتن نرخ کارمزد (بیس‌پوینت) یک پلتفرم/کانال بر اساس **تاریخ فروش سفارش** (خالص و بدون خطای مرگبار).
   * اگر هیچ بازه‌ای تاریخ فروش را پوشش ندهد، به آخرین بازه‌ی پیشین (یا نرخ پیش‌فرض) با پرچم `isEstimatedFee: true` برمی‌گردد.
   */
  resolveFeeBp(platformKey, saleDate, platformConfigs = null, settings = null) {
    const key = normalizeChannelKey(platformKey);
    const cfgs = Array.isArray(platformConfigs) ? platformConfigs : [];
    const cfg = cfgs.find((p) => p && !p.deletedAt && normalizeChannelKey(p.key) === key);
    const saleEpoch = toEpochDayV6(saleDate);

    if (cfg && Array.isArray(cfg.feeSchedule) && cfg.feeSchedule.length > 0) {
      if (saleEpoch !== null) {
        let latestPrior = null;
        let latestPriorEpoch = -Infinity;
        for (const r of cfg.feeSchedule) {
          const fromE = toEpochDayV6(r.fromDate);
          if (fromE === null) continue;
          const toE = r.toDate ? toEpochDayV6(r.toDate) : Infinity;
          if (toE === null) continue;
          if (saleEpoch >= fromE && saleEpoch <= toE) {
            return {
              feeBp: Math.round(Number(r.feeBp || 0)),
              matched: true,
              isEstimatedFee: false,
              warning: '',
              rangeId: r.id || null,
              range: r,
            };
          }
          if (fromE <= saleEpoch && fromE > latestPriorEpoch) {
            latestPriorEpoch = fromE;
            latestPrior = r;
          }
        }
        // هیچ بازه‌ای شامل تاریخ سفارش نبود: fallback امن به آخرین بازه‌ی قبلی یا اولین بازه با برچسب تخمینی
        if (latestPrior) {
          return {
            feeBp: Math.round(Number(latestPrior.feeBp || 0)),
            matched: false,
            isEstimatedFee: true,
            warning: 'کارمزد تعریف نشده (تخمینی از آخرین بازه قبلی)',
            rangeId: latestPrior.id || null,
            range: latestPrior,
          };
        }
        const sorted = [...cfg.feeSchedule].sort((a, b) => (toEpochDayV6(a.fromDate) ?? Infinity) - (toEpochDayV6(b.fromDate) ?? Infinity));
        const fallbackRange = sorted[0];
        return {
          feeBp: Math.round(Number(fallbackRange?.feeBp ?? cfg.feeBp ?? 0)),
          matched: false,
          isEstimatedFee: true,
          warning: 'کارمزد تعریف نشده (تخمینی)',
          rangeId: null,
          range: null,
        };
      }
      // اگر تاریخ فروش نامعتبر یا خالی بود
      return {
        feeBp: getLatestScheduleFeeBp(cfg.feeSchedule, cfg.feeBp),
        matched: false,
        isEstimatedFee: true,
        warning: 'تاریخ فروش نامعتبر — کارمزد تخمینی',
        rangeId: null,
        range: null,
      };
    }

    if (cfg && Number.isFinite(Number(cfg.feeBp))) {
      return {
        feeBp: Math.round(Number(cfg.feeBp)),
        matched: true,
        isEstimatedFee: false,
        warning: '',
        rangeId: null,
        range: null,
      };
    }

    const legacyBp = Number(settings?.pct?.[key] ?? 0);
    return {
      feeBp: Number.isFinite(legacyBp) ? Math.round(legacyBp) : 0,
      matched: Boolean(settings?.pct && Object.prototype.hasOwnProperty.call(settings.pct, key)),
      isEstimatedFee: false,
      warning: '',
      rangeId: null,
      range: null,
    };
  },

  /** تشخیص ماه‌های بسته‌شده‌ای که با تغییر بین دو جدول کارمزد تداخل دارند */
  findClosedMonthsIntersectingChange(oldSchedule, newSchedule, periods = {}) {
    const closedYms = Object.keys(periods || {}).filter((ym) => periods[ym]?.closedAt);
    if (!closedYms.length) return [];

    const serializeRanges = (list) =>
      (Array.isArray(list) ? list : [])
        .map((r) => `${r.fromDate}|${r.toDate || ''}|${r.feeBp}`)
        .sort();
    const oldSet = new Set(serializeRanges(oldSchedule));
    const newSet = new Set(serializeRanges(newSchedule));

    const changedRanges = [
      ...(Array.isArray(oldSchedule) ? oldSchedule : []).filter((r) => !newSet.has(`${r.fromDate}|${r.toDate || ''}|${r.feeBp}`)),
      ...(Array.isArray(newSchedule) ? newSchedule : []).filter((r) => !oldSet.has(`${r.fromDate}|${r.toDate || ''}|${r.feeBp}`)),
    ];
    if (!changedRanges.length) return [];

    const hitMonths = [];
    for (const ym of closedYms) {
      const m = String(ym).match(/^(\d{4})\/(\d{2})$/);
      if (!m) continue;
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const mStart = toEpochDayV6(`${y}/${String(mo).padStart(2, '0')}/01`);
      const mEnd = toEpochDayV6(`${y}/${String(mo).padStart(2, '0')}/${String(daysInJalaliMonthV6(y, mo)).padStart(2, '0')}`);
      if (mStart === null || mEnd === null) continue;

      const overlaps = changedRanges.some((r) => {
        const rStart = toEpochDayV6(r.fromDate);
        const rEnd = r.toDate ? toEpochDayV6(r.toDate) : Infinity;
        if (rStart === null || rEnd === null) return false;
        return rStart <= mEnd && rEnd >= mStart;
      });
      if (overlaps) hitMonths.push(ym);
    }
    return hitMonths;
  },

  /** شمارش سفارش‌های مشمول هر بازه در جدول کارمزد یک پلتفرم/کانال */
  countOrdersByRange(orders, omMap, platformKey, feeSchedule) {
    const key = normalizeChannelKey(platformKey);
    const counts = new Map();
    for (const r of feeSchedule || []) {
      counts.set(r.id, 0);
    }
    let unmatchedCount = 0;
    const mockCfg = [{ key, feeSchedule: feeSchedule || [], deletedAt: null }];
    for (const o of orders || []) {
      if (!o || o.archived) continue;
      const om = omMap?.[o.id] || {};
      if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) continue;
      const oKey = normalizeChannelKey(om.payment || o.paymentMethod);
      if (oKey !== key) continue;
      const res = Fees.resolveFeeBp(key, o.date, mockCfg);
      if (res.matched && res.rangeId && counts.has(res.rangeId)) {
        counts.set(res.rangeId, counts.get(res.rangeId) + 1);
      } else {
        unmatchedCount += 1;
      }
    }
    return { counts, unmatchedCount };
  },
});

/** ایجاد تنظیمات پیش‌فرض پلتفرم‌های اقساطی و کانال نقد/پوز در نسخه ۶ با جدول کارمزد بازه‌ای */
export function createDefaultPlatformConfigs({
  settingsPct = null,
  defaultAccountId = '',
  earliestDate = '1400/01/01',
  now = Date.now(),
  actor = 'سیستم',
} = {}) {
  const startDate = parseJalaliV6(earliestDate)?.iso || '1400/01/01';
  // اگر کاربر در v5 نرخ اسنپ را به عددی غیر از مقدار پیش‌فرض قدیم (600) تغییر داده بود، همان حفظ شود؛ در غیر این صورت 1100 (۱۱٪)
  const rawSnap = settingsPct && Number.isInteger(settingsPct.snap) ? settingsPct.snap : null;
  const snapFeeBp =
    rawSnap !== null && rawSnap !== LEGACY_SNAP_DEFAULT_BP ? rawSnap : V6_SNAP_DEFAULT_BP;
  const digiFeeBp =
    settingsPct && Number.isInteger(settingsPct.digi) ? settingsPct.digi : 550;
  const torobFeeBp =
    settingsPct && Number.isInteger(settingsPct.torob) ? settingsPct.torob : 400;
  const cashFeeBp =
    settingsPct && Number.isInteger(settingsPct.cash) ? settingsPct.cash : 100;

  const mkCfg = ({ id, key, label, feeBp, settleCycle, isInstallment }) => ({
    id,
    key,
    label,
    isInstallment,
    feeBp,
    feeSchedule: [
      {
        id: `fs_${key}_init`,
        fromDate: startDate,
        toDate: null,
        feeBp,
        note: 'بازه پیش‌فرض',
      },
    ],
    settleCycle,
    defaultAccountId: defaultAccountId || '',
    active: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor,
    deletedAt: null,
  });

  return [
    mkCfg({ id: 'plat_snap', key: 'snap', label: 'اسنپ‌پی', feeBp: snapFeeBp, settleCycle: 'weekly', isInstallment: true }),
    mkCfg({ id: 'plat_digi', key: 'digi', label: 'دیجی‌پی', feeBp: digiFeeBp, settleCycle: 'weekly', isInstallment: true }),
    mkCfg({ id: 'plat_torob', key: 'torob', label: 'ترب‌پی', feeBp: torobFeeBp, settleCycle: 'weekly', isInstallment: true }),
    mkCfg({ id: 'plat_cash', key: 'cash', label: 'نقد / کارت / پوز', feeBp: cashFeeBp, settleCycle: 'weekly', isInstallment: false }),
  ];
}

/** نرمال‌سازی یک رکورد orderFin برای سازگاری کامل با schema v6 */
export function normalizeOrderFinV6(orderId, fin = {}, order = null) {
  const base = fin && typeof fin === 'object' ? fin : {};
  const buy = Number.isFinite(Number(base.buy)) ? Math.round(Number(base.buy)) : 0;
  const supplierId = cleanText(base.supplierId || '', 60);
  const payChannel = base.payChannel || order?.paymentMethod
    ? normalizeChannelKey(base.payChannel || order?.paymentMethod)
    : '';

  const derivedOrderLines = order ? deriveOrderLines(order.id ? order : { ...order, id: orderId }) : [];
  const derivedById = new Map(derivedOrderLines.map((d) => [d.lineId, d]));

  let lines;
  if (Array.isArray(base.lines) && base.lines.length > 0) {
    lines = base.lines.map((ln, idx) => {
      const lineId = cleanText(ln?.lineId || `${orderId}_ln_${idx + 1}`, 80);
      const dLn = derivedById.get(lineId) || null;
      const lnColor = cleanText(ln?.color ?? dLn?.color ?? '', 40);
      const lnSize = cleanText(String(ln?.size ?? dLn?.size ?? ''), 24);
      const lnSupplier = cleanText(ln?.supplier ?? dLn?.supplier ?? '', 60);
      return {
        lineId,
        name: cleanText(ln?.name || dLn?.name || order?.product || 'کالای سفارش', 120),
        qty: Math.max(1, Math.trunc(Number(ln?.qty) || 1)),
        sourcing: SOURCING_MODES.includes(ln?.sourcing) ? ln.sourcing : 'supplier',
        supplierId: ln?.supplierId ? cleanText(ln.supplierId, 60) : (SOURCING_MODES.includes(ln?.sourcing) && ln.sourcing === 'warehouse' ? null : supplierId || null),
        warehouseItemId: ln?.warehouseItemId ? cleanText(ln.warehouseItemId, 60) : null,
        buyPrice: Math.max(0, Math.round(Number(ln?.buyPrice ?? ln?.unitBuyPrice ?? 0))),
        deliveryState: DELIVERY_STATES.includes(ln?.deliveryState) ? ln.deliveryState : undefined,
        returnedQty: Math.max(0, Math.trunc(Number(ln?.returnedQty || 0))),
        ...(lnColor ? { color: lnColor } : {}),
        ...(lnSize ? { size: lnSize } : {}),
        ...(lnSupplier ? { supplier: lnSupplier } : {}),
        ...(SUPPLIER_PAYABLE_STATUSES.includes(ln?.payableStatus) ? { payableStatus: ln.payableStatus } : {}),
        ...(ln?.dueBarcode ? { dueBarcode: cleanText(ln.dueBarcode, 80) } : {}),
        ...(ln?.dueAt ? { dueAt: cleanText(ln.dueAt, 40) } : {}),
        ...(ln?.dueCarrierId ? { dueCarrierId: cleanText(ln.dueCarrierId, 60) } : {}),
        ...(ln?.unitPrice !== undefined && ln?.unitPrice !== null && ln?.unitPrice !== ''
          ? { unitPrice: Math.max(0, Math.round(Number(ln.unitPrice) || 0)) }
          : {}),
      };
    });
  } else if (Array.isArray(order?.lines) && order.lines.length > 0) {
    lines = order.lines.map((ln, idx) => {
      const lineId = cleanText(ln?.lineId || `${orderId}_ln_${idx + 1}`, 80);
      const dLn = derivedById.get(lineId) || derivedOrderLines[idx] || null;
      const supStr = cleanText(dLn?.supplier ?? ln?.supplier ?? '', 60);
      const isWh = ln?.sourcing === 'warehouse' || /^\s*انبار\s*(خودمان|ما|فروشگاه)\s*$/.test(supStr);
      const srcMode = isWh ? 'warehouse' : 'supplier';
      const lnColor = cleanText(dLn?.color ?? '', 40);
      const lnSize = cleanText(String(dLn?.size ?? ''), 24);
      return {
        lineId,
        name: cleanText(ln?.name || dLn?.name || order?.product || 'کالای سفارش', 120),
        qty: Math.max(1, Math.trunc(Number(ln?.qty) || 1)),
        sourcing: srcMode,
        supplierId: srcMode === 'warehouse' ? null : (cleanText(ln?.supplierId || supplierId || '', 60) || null),
        warehouseItemId: null,
        buyPrice: Math.max(0, Math.round(Number(ln?.buyPrice ?? 0))),
        returnedQty: 0,
        ...(lnColor ? { color: lnColor } : {}),
        ...(lnSize ? { size: lnSize } : {}),
        ...(supStr ? { supplier: supStr } : {}),
      };
    });
  } else {
    const d0 = derivedOrderLines[0] || null;
    const defaultSourcing = SOURCING_MODES.includes(base.sourcing)
      ? base.sourcing
      : (/^\s*انبار\s*(خودمان|ما|فروشگاه)\s*$/.test(String(order?.supplier || '')) ? 'warehouse' : 'supplier');
    const lnColor = cleanText(d0?.color ?? order?.color ?? '', 40);
    const lnSize = cleanText(String(d0?.size ?? order?.size ?? ''), 24);
    const lnSupplier = cleanText(d0?.supplier ?? order?.supplier ?? '', 60);
    lines = [
      {
        lineId: `${orderId}_ln_1`,
        name: cleanText(order?.product || 'کالای سفارش', 120),
        qty: 1,
        sourcing: defaultSourcing,
        supplierId: defaultSourcing === 'warehouse' ? null : (supplierId || null),
        warehouseItemId: null,
        buyPrice: Math.max(0, buy),
        returnedQty: 0,
        ...(lnColor ? { color: lnColor } : {}),
        ...(lnSize ? { size: lnSize } : {}),
        ...(lnSupplier ? { supplier: lnSupplier } : {}),
      },
    ];
  }

  const isOrderCancelled =
    order?.status === 'cancelled' ||
    order?.status === 'canceled' ||
    base.fulfillmentStatus === 'cancelled';
  const hasBarcode = Boolean(
    order?.parcel?.barcode ||
    order?.barcode ||
    (Array.isArray(order?.parcels) && order.parcels.some((p) => p && p.barcode))
  );
  const defaultPayableStatus = base.supplierPaid
    ? 'paid'
    : isOrderCancelled
      ? 'not_due'
      : hasBarcode
        ? 'due'
        : 'not_due';
  const supplierPayableStatus =
    isOrderCancelled && base.supplierPayableStatus === 'due' && !base.supplierPaid
      ? 'not_due'
      : SUPPLIER_PAYABLE_STATUSES.includes(base.supplierPayableStatus)
        ? base.supplierPayableStatus
        : defaultPayableStatus;

  const supplierDueAt = cleanText(
    base.supplierDueAt || (supplierPayableStatus === 'due' ? order?.parcel?.shippedAt || order?.date || '' : ''),
    40
  );

  const fulfillmentStatus = FULFILLMENT_STATUSES.includes(base.fulfillmentStatus)
    ? base.fulfillmentStatus
    : order?.status === 'cancelled'
      ? 'cancelled'
      : order?.status === 'delivered'
        ? 'delivered'
        : hasBarcode
          ? 'shipped'
          : 'pending';

  return {
    ...base,
    orderId: cleanText(base.orderId || orderId, 80),
    payChannel,
    lines,
    supplierPayableStatus,
    supplierDueAt,
    fulfillmentStatus,
  };
}

/** افزودن ایمن و ایدمپوتنت یک cashTxn در آرایه (در صورت تکرار کلید ایدمپوتنسی، تکراری نمی‌سازد) */
export function upsertIdempotentCashTxn(cashTxnsList, txn, { updateExisting = false } = {}) {
  const list = Array.isArray(cashTxnsList) ? cashTxnsList : [];
  const idemKey = txn.idempotencyKey || buildCashTxnIdempotencyKey(txn.source);
  if (idemKey) {
    const idx = list.findIndex((t) => (t.idempotencyKey || buildCashTxnIdempotencyKey(t.source)) === idemKey);
    if (idx >= 0) {
      if (!updateExisting) return { list, record: list[idx], existed: true };
      const updated = {
        ...list[idx],
        ...txn,
        id: list[idx].id,
        idempotencyKey: idemKey,
        createdAt: list[idx].createdAt || txn.createdAt,
        version: (list[idx].version || 1) + 1,
      };
      const next = [...list];
      next[idx] = updated;
      return { list: next, record: updated, existed: true };
    }
  }
  const created = {
    ...txn,
    id: txn.id || createUuidV6(),
    idempotencyKey: idemKey,
  };
  return { list: [created, ...list], record: created, existed: false };
}

/**
 * مهاجرت خالص و ایدمپوتنت داده‌ی حسابداری از نسخه ۵ (یا قدیمی‌تر) به نسخه ۶ (Schema v6).
 *
 * ویژگی‌ها:
 * - بدون تغییر دادن شیء ورودی (pure)
 * - ایدمپوتنت: اجرای چندباره روی داده v6 دقیقاً همان نتیجه را می‌دهد و هیچ تراکنش تکراری نمی‌سازد.
 * - حفظ نرخ دستی اسنپ در صورت تغییر توسط کاربر، و ارتقای نرخ پیش‌فرض قدیم (600) به ۱۱۰۰ (۱۱٪).
 * - تبدیل `expenses` و `payments` (و در صورت ارسال `orders`، فروش‌های نقدی/بیعانه/تسویه‌شده) به `cashTxns`
 *   با کلیدهای ایدمپوتنت تا موجودی هر حساب قبل و بعد از مهاجرت برابر بماند.
 */
export function migrateAccData(raw, { orders = null, omMap = null, defaultSettings = null, actor = 'سیستم' } = {}) {
  const now = Date.now();
  const src = raw && typeof raw === 'object' ? JSON.parse(JSON.stringify(raw)) : {};
  const prevSchemaVersion = Number(src.schemaVersion || src.settings?.v || 5);

  const accounts = Array.isArray(src.accounts) ? src.accounts.map((a, idx) => ({
    ...a,
    name: cleanText(a.name || `حساب ${idx + 1}`, 70),
    kind: ACCOUNT_KINDS.includes(a.kind) ? a.kind : 'bank',
    bankName: cleanText(a.bankName || '', 50),
    last4: extractLast4DigitsV6(a.last4),
    ownerName: cleanText(a.ownerName || '', 70),
    openingBalance: Math.round(Number(a.openingBalance || 0)),
    openingDate: parseJalaliV6(a.openingDate)?.iso || '',
    currency: 'toman',
    active: a.active !== false,
    sortOrder: Number.isFinite(Number(a.sortOrder)) ? Math.trunc(Number(a.sortOrder)) : (idx + 1) * 10,
    note: cleanText(a.note || '', 200),
    reconciledBalance: a.reconciledBalance ?? null,
    reconciledAt: cleanText(a.reconciledAt || '', 20),
    version: Number(a.version || 1),
    createdAt: Number(a.createdAt || now),
    updatedAt: Number(a.updatedAt || now),
    updatedBy: cleanText(a.updatedBy || actor, 60),
    deletedAt: a.deletedAt ?? null,
  })) : [];

  const defaultBankId = resolveDefaultAccountId({ accounts }, 'bank');
  const defaultWalletId = resolveDefaultAccountId({ accounts }, 'wallet', defaultBankId);

  const rawPct = { ...(defaultSettings?.pct || {}), ...(src.settings?.pct || {}) };
  // ارتقای نرخ پیش‌فرض اسنپ از 600 به 1100 فقط در مهاجرت از v5→v6 وقتی هنوز مقدار پیش‌فرض قدیم است
  if (prevSchemaVersion < ACC_SCHEMA_VERSION && rawPct.snap === LEGACY_SNAP_DEFAULT_BP) {
    rawPct.snap = V6_SNAP_DEFAULT_BP;
  }

  // یافتن قدیمی‌ترین تاریخ سفارش برای شروع بازه‌ی پیش‌فرض کارمزد در مهاجرت
  let earliestOrderDate = '1400/01/01';
  if (Array.isArray(orders) && orders.length > 0) {
    let minEpoch = Infinity;
    let minIso = '';
    for (const o of orders) {
      const p = parseJalaliV6(o?.date);
      if (!p) continue;
      const ep = toEpochDayV6(p.iso);
      if (ep !== null && ep < minEpoch) {
        minEpoch = ep;
        minIso = p.iso;
      }
    }
    if (minIso) earliestOrderDate = minIso;
  }

  const rawDefAcc = {
    ...(defaultSettings?.defaultAccounts || {}),
    ...(src.settings?.defaultAccounts || {}),
  };
  const validAccId = (id) => (id && accounts.some((a) => !a.deletedAt && a.id === id) ? id : defaultBankId);
  const defaultAccounts = {
    cash: validAccId(rawDefAcc.cash),
    snap: validAccId(rawDefAcc.snap),
    digi: validAccId(rawDefAcc.digi),
    torob: validAccId(rawDefAcc.torob),
    supplier: validAccId(rawDefAcc.supplier),
    expense: validAccId(rawDefAcc.expense),
  };

  const settings = {
    ...(defaultSettings || {}),
    ...(src.settings || {}),
    v: ACC_SCHEMA_VERSION,
    pct: rawPct,
    defaultAccounts,
  };

  // ۱) platformConfigs (به همراه جدول بازه‌های زمانی کارمزد feeSchedule)
  let platformConfigs;
  if (Array.isArray(src.platformConfigs) && src.platformConfigs.length > 0) {
    platformConfigs = src.platformConfigs.map((p) => {
      const k = normalizeChannelKey(p.key);
      const isInstallment = p.isInstallment !== undefined ? Boolean(p.isInstallment) : (k !== 'cash' && k !== 'other');
      const fallbackBp = Number.isInteger(p.feeBp) ? p.feeBp : Math.round(Number(p.feeBp || rawPct[k] || 0));
      let schedule = Array.isArray(p.feeSchedule) && p.feeSchedule.length > 0 ? p.feeSchedule : null;
      if (!schedule) {
        schedule = [
          {
            id: `fs_${k}_mig`,
            fromDate: earliestOrderDate,
            toDate: null,
            feeBp: fallbackBp,
            note: 'بازه مهاجرت خودکار',
          },
        ];
      }
      const latestBp = getLatestScheduleFeeBp(schedule, fallbackBp);
      return {
        id: cleanText(p.id || createUuidV6(), 80),
        key: k,
        label: cleanText(p.label || k, 60),
        isInstallment,
        feeBp: latestBp,
        feeSchedule: schedule.map((r, rIdx) => ({
          id: cleanText(r.id || `fs_${k}_${rIdx + 1}`, 80),
          fromDate: parseJalaliV6(r.fromDate)?.iso || earliestOrderDate,
          toDate: r.toDate ? (parseJalaliV6(r.toDate)?.iso || null) : null,
          feeBp: Number.isInteger(r.feeBp) ? r.feeBp : Math.round(Number(r.feeBp || 0)),
          note: cleanText(r.note || '', 160),
        })),
        settleCycle: SETTLE_CYCLES.includes(p.settleCycle) ? p.settleCycle : 'weekly',
        defaultAccountId: cleanText(p.defaultAccountId || defaultAccounts[k] || defaultBankId, 60),
        active: p.active !== false,
        version: Number(p.version || 1),
        createdAt: Number(p.createdAt || now),
        updatedAt: Number(p.updatedAt || now),
        updatedBy: cleanText(p.updatedBy || actor, 60),
        deletedAt: p.deletedAt ?? null,
      };
    });
    // اطمینان از وجود ردیف کارمزد پوز/درگاه برای فروش نقدی (cash)
    if (!platformConfigs.some((p) => !p.deletedAt && p.key === 'cash')) {
      const cashBp = Number.isInteger(rawPct.cash) ? rawPct.cash : 100;
      platformConfigs.push({
        id: 'plat_cash',
        key: 'cash',
        label: 'نقد / کارت / پوز',
        isInstallment: false,
        feeBp: cashBp,
        feeSchedule: [
          {
            id: 'fs_cash_init',
            fromDate: earliestOrderDate,
            toDate: null,
            feeBp: cashBp,
            note: 'بازه پیش‌فرض پوز/درگاه',
          },
        ],
        settleCycle: 'weekly',
        defaultAccountId: defaultAccounts.cash || defaultBankId,
        active: true,
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      });
    }
  } else {
    platformConfigs = createDefaultPlatformConfigs({
      settingsPct: src.settings?.pct || null,
      defaultAccountId: defaultBankId,
      earliestDate: earliestOrderDate,
      now,
      actor,
    });
  }

  // ۲) orderFin (ارتقای تک‌تک رکوردها با فیلدهای v6)
  const orderMap = new Map();
  if (Array.isArray(orders)) {
    for (const o of orders) {
      if (o?.id) orderMap.set(o.id, o);
    }
  }
  const orderFin = {};
  for (const [oid, fin] of Object.entries(src.orderFin || {})) {
    orderFin[oid] = normalizeOrderFinV6(oid, fin, orderMap.get(oid) || null);
  }

  // ۳) آرایه‌های موجودیت‌های جدید v6
  const ensureEntityList = (list) =>
    Array.isArray(list)
      ? list.map((item) => ({
          ...item,
          id: cleanText(item?.id || createUuidV6(), 80),
          version: Number(item?.version || 1),
          createdAt: Number(item?.createdAt || now),
          updatedAt: Number(item?.updatedAt || now),
          updatedBy: cleanText(item?.updatedBy || actor, 60),
          deletedAt: item?.deletedAt ?? null,
        }))
      : [];

  const platformSales = ensureEntityList(src.platformSales);
  const settlements = ensureEntityList(src.settlements);
  let cashTxns = ensureEntityList(src.cashTxns).map((t) => ({
    ...t,
    idempotencyKey: t.idempotencyKey || buildCashTxnIdempotencyKey(t.source),
    status: t.status === 'draft' ? 'draft' : t.status === 'reversed' || t.status === 'cancelled' ? t.status : 'confirmed',
  }));
  const supplierDeliveries = ensureEntityList(src.supplierDeliveries);
  const supplierPurchases = ensureEntityList(src.supplierPurchases);
  const supplierDispatches = ensureEntityList(src.supplierDispatches);
  const supplierCharges = ensureEntityList(src.supplierCharges).map((ch) => ({
    ...ch,
    supplierId: cleanText(ch.supplierId || '', 80),
    supplierName: cleanText(ch.supplierName || '', 80),
    orderId: cleanText(ch.orderId || '', 80),
    orderCode: cleanText(ch.orderCode || '', 40),
    reason: SUPPLIER_CHARGE_REASONS.includes(ch.reason) ? ch.reason : 'other',
    totalCost: Math.max(0, Math.round(Number(ch.totalCost || 0))),
    shareMode: SUPPLIER_CHARGE_SHARE_MODES.includes(ch.shareMode) ? ch.shareMode : 'custom',
    supplierShare: Math.max(0, Math.round(Number(ch.supplierShare || 0))),
    payFromAccountId: cleanText(ch.payFromAccountId || '', 60),
    date: cleanText(ch.date || toJalaliISO(), 20),
    note: cleanText(ch.note || '', 260),
    receiptImageId: cleanText(ch.receiptImageId || '', 120),
    status: ch.status === 'voided' ? 'voided' : 'recorded',
    voidReason: cleanText(ch.voidReason || '', 200),
    voidedAt: ch.voidedAt ?? null,
    voidedBy: cleanText(ch.voidedBy || '', 60),
  }));
  const supplierPostagePayables = ensureEntityList(src.supplierPostagePayables).map((pp) => ({
    ...pp,
    supplierId: cleanText(pp.supplierId || '', 80),
    parcelId: cleanText(pp.parcelId || '', 80),
    barcode: cleanText(toLatinDigits(String(pp.barcode || '')).replace(/\s+/g, ''), 80),
    amount: Math.max(0, Math.round(Number(pp.amount || 0))),
    date: cleanText(pp.date || toJalaliISO(), 20),
    note: cleanText(pp.note || '', 200),
    orderId: cleanText(pp.orderId || '', 80),
  }));
  const discountBatches = ensureEntityList(src.discountBatches);
  const reminders = ensureEntityList(src.reminders);
  const delegations = ensureEntityList(src.delegations).map((d) => ({
    ...d,
    taskId: cleanText(d.taskId || '', 80),
    title: cleanText(d.title || '', 160),
    note: cleanText(d.note || '', 300),
    dueDate: cleanText(d.dueDate || '', 20),
    assigneeId: cleanText(d.assigneeId || '', 80),
    assigneeName: cleanText(d.assigneeName || '', 80),
    assigneeEmail: cleanText(d.assigneeEmail || '', 120),
    grantedBy: cleanText(d.grantedBy || actor, 80),
    orderId: cleanText(d.orderId || '', 80),
    installmentId: cleanText(d.installmentId || '', 80),
    reminderId: cleanText(d.reminderId || '', 80),
    supplierId: cleanText(d.supplierId || '', 80),
    scope: d.scope && typeof d.scope === 'object'
      ? {
          refType: cleanText(d.scope.refType || '', 40),
          refId: cleanText(d.scope.refId || '', 80),
          actions: (Array.isArray(d.scope.actions) ? d.scope.actions : []).map((a) => cleanText(a, 40)).filter(Boolean),
        }
      : { refType: '', refId: '', actions: [] },
    expiresAt: Number(d.expiresAt || 0) || 0,
    status: ['pending_approval', 'active', 'revoked', 'expired', 'completed'].includes(d.status)
      ? d.status
      : 'pending_approval',
    pendingSubmission: d.pendingSubmission && typeof d.pendingSubmission === 'object' ? { ...d.pendingSubmission } : null,
    approvedBy: cleanText(d.approvedBy || '', 80),
    approvedAt: Number(d.approvedAt || 0) || 0,
    revokedBy: cleanText(d.revokedBy || '', 80),
    revokedAt: Number(d.revokedAt || 0) || 0,
    revokeReason: cleanText(d.revokeReason || '', 200),
    completedAt: Number(d.completedAt || 0) || 0,
    resultNote: cleanText(d.resultNote || '', 300),
    resultType: cleanText(d.resultType || '', 40),
  }));

  // ۴) تبدیل expenses قدیمی v5 به cashTxns ایدمپوتنت
  const expenses = Array.isArray(src.expenses) ? src.expenses : [];
  for (const exp of expenses) {
    if (!exp || exp.deletedAt || !exp.id) continue;
    const amt = Math.round(Number(exp.amount || 0));
    if (amt <= 0) continue;
    const accId = cleanText(exp.accountId || defaultBankId, 60);
    const res = upsertIdempotentCashTxn(cashTxns, {
      accountId: accId,
      direction: 'out',
      amount: amt,
      date: cleanText(exp.date || toJalaliISO(), 20),
      source: { type: 'expense', id: exp.id },
      note: cleanText(exp.note || exp.title || `هزینه ${exp.type || ''}`, 220),
      receiptImageId: '',
      receiptText: '',
      status: 'confirmed',
      version: 1,
      createdAt: Number(exp.updatedAt || now),
      updatedAt: Number(exp.updatedAt || now),
      updatedBy: cleanText(exp.updatedBy || actor, 60),
      deletedAt: null,
    });
    cashTxns = res.list;
  }

  // ۵) تبدیل payments قدیمی v5 به cashTxns ایدمپوتنت
  const payments = Array.isArray(src.payments) ? src.payments : [];
  for (const p of payments) {
    if (!p || p.deletedAt || !p.id) continue;
    const amt = Math.round(Number(p.amount || 0));
    if (amt <= 0) continue;
    const pDate = cleanText(p.date || toJalaliISO(), 20);
    const pNote = cleanText(p.note || p.kind || '', 220);

    if (p.kind === 'transfer') {
      const fromAcc = cleanText(p.from || defaultBankId, 60);
      const toAcc = cleanText(p.to || defaultBankId, 60);
      if (fromAcc) {
        cashTxns = upsertIdempotentCashTxn(cashTxns, {
          accountId: fromAcc,
          direction: 'out',
          amount: amt,
          date: pDate,
          source: { type: 'transfer', id: `${p.id}:out` },
          note: pNote || 'انتقال بین حساب‌ها (خروج)',
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        }).list;
      }
      if (toAcc) {
        cashTxns = upsertIdempotentCashTxn(cashTxns, {
          accountId: toAcc,
          direction: 'in',
          amount: amt,
          date: pDate,
          source: { type: 'transfer', id: `${p.id}:in` },
          note: pNote || 'انتقال بین حساب‌ها (ورود)',
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        }).list;
      }
    } else if (p.kind === 'owner_invest') {
      cashTxns = upsertIdempotentCashTxn(cashTxns, {
        accountId: cleanText(p.to || defaultBankId, 60),
        direction: 'in',
        amount: amt,
        date: pDate,
        source: { type: 'owner', id: p.id },
        note: pNote || 'آورده مالک',
        receiptImageId: '',
        receiptText: '',
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    } else if (p.kind === 'supplier_refund') {
      cashTxns = upsertIdempotentCashTxn(cashTxns, {
        accountId: cleanText(p.to || defaultBankId, 60),
        direction: 'in',
        amount: amt,
        date: pDate,
        source: { type: 'supplier_refund', id: p.id },
        note: pNote || 'دریافت پول / بازگشت وجه از تأمین‌کننده',
        receiptImageId: cleanText(p.receiptImageId || '', 120),
        receiptText: cleanText(p.receiptText || '', 500),
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    } else {
      const srcType = p.kind === 'supplier' ? 'supplier_payment' : 'owner';
      cashTxns = upsertIdempotentCashTxn(cashTxns, {
        accountId: cleanText(p.from || defaultBankId, 60),
        direction: 'out',
        amount: amt,
        date: pDate,
        source: { type: srcType, id: p.id },
        note: pNote || (p.kind === 'supplier' ? 'پرداخت به تأمین‌کننده' : 'برداشت'),
        receiptImageId: '',
        receiptText: '',
        status: 'confirmed',
        version: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      }).list;
    }
  }

  // ۶) اگر در زمان مهاجرت از v5 فهرست سفارش‌ها هم ارسال شده باشد، تراکنش‌های نقدی/بیعانه/تسویه قدیمی را ایدمپوتنت بساز
  if (prevSchemaVersion < ACC_SCHEMA_VERSION && Array.isArray(orders) && orders.length > 0) {
    const platKeys = new Set(
      platformConfigs
        .filter((p) => !p.deletedAt && p.isInstallment !== false && p.key !== 'cash' && p.key !== 'other')
        .map((p) => p.key)
    );
    const legacyPct = src.settings?.pct || {};
    for (const o of orders) {
      if (!o || o.archived || !o.id) continue;
      const om = omMap?.[o.id] || {};
      if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled') continue;
      const fin = orderFin[o.id] || {};
      const gross = Math.round(Number(orderAmountToman(o) || 0));
      const oDate = cleanText(o.date || toJalaliISO(), 20);

      if (om.depositOnly) {
        const dep = o.depositRial > 0
          ? Math.round(Number(o.depositRial) / 10)
          : Math.round(Number(o.depositToman || o.deposit || 0));
        if (dep > 0) {
          cashTxns = upsertIdempotentCashTxn(cashTxns, {
            accountId: defaultBankId,
            direction: 'in',
            amount: dep,
            date: oDate,
            source: { type: 'deposit', id: o.id },
            note: `بیعانه سفارش #${o.code || o.id}`,
            receiptImageId: '',
            receiptText: '',
            status: 'confirmed',
            version: 1,
            createdAt: now,
            updatedAt: now,
            updatedBy: actor,
            deletedAt: null,
          }).list;
        }
        continue;
      }

      // محاسبه‌ی فروش خالص و کارمزد دقیقاً مطابق v5 برای برابری کامل موجودی پیش و پس از مهاجرت
      let returnAmount = 0;
      const orderReturnsSum = Array.isArray(o.returns)
        ? o.returns.reduce((acc, ret) => acc + Math.round(Number(ret?.refundAmount || 0)), 0)
        : 0;
      if (om.type === 'return') {
        const omRet = Math.round(Number(om.returnAmount) > 0 ? Number(om.returnAmount) : gross);
        returnAmount = orderReturnsSum > 0 ? Math.min(gross, Math.max(omRet, orderReturnsSum)) : omRet;
      } else if (om.type === 'exchange') {
        const oldVal = Math.round(Number(om.returnAmount) > 0 ? Number(om.returnAmount) : gross);
        const newVal = Math.round(Number(om.newPrice) || 0);
        returnAmount = oldVal - newVal;
      } else if (orderReturnsSum > 0) {
        returnAmount = Math.min(gross, orderReturnsSum);
      }
      const netSales = gross - returnAmount;
      const payKey = normalizeChannelKey(om.payment || o.paymentMethod);
      const payBp = Number(legacyPct[payKey] ?? 0);
      const commission = Math.round((Math.trunc(netSales) * Math.trunc(payBp)) / 10000);
      const expectedNet = Math.max(0, netSales - commission);

      if (platKeys.has(payKey)) {
        if (fin.settleStatus === 'settled') {
          const settledAmt = Math.round(Number(fin.settledAmount || expectedNet));
          if (settledAmt > 0) {
            const targetAcc = resolvePlatformDefaultAccountId({ accounts, platformConfigs }, payKey);
            cashTxns = upsertIdempotentCashTxn(cashTxns, {
              accountId: targetAcc,
              direction: 'in',
              amount: settledAmt,
              date: cleanText(fin.settledAt || oDate, 20),
              source: { type: 'settlement', id: `legacy_ord_${o.id}` },
              note: `تسویه پلتفرم سفارش #${o.code || o.id}`,
              receiptImageId: '',
              receiptText: '',
              status: 'confirmed',
              version: 1,
              createdAt: now,
              updatedAt: now,
              updatedBy: actor,
              deletedAt: null,
            }).list;
          }
        } else if (expectedNet > 0 && accounts.some((a) => a.kind === 'wallet')) {
          cashTxns = upsertIdempotentCashTxn(cashTxns, {
            accountId: defaultWalletId,
            direction: 'in',
            amount: expectedNet,
            date: oDate,
            source: { type: 'settlement', id: `legacy_pending_wallet_${o.id}` },
            note: `مطالبه در جریان پلتفرم سفارش #${o.code || o.id}`,
            receiptImageId: '',
            receiptText: '',
            status: 'confirmed',
            version: 1,
            createdAt: now,
            updatedAt: now,
            updatedBy: actor,
            deletedAt: null,
          }).list;
        }
      } else if (expectedNet > 0) {
        cashTxns = upsertIdempotentCashTxn(cashTxns, {
          accountId: defaultBankId,
          direction: 'in',
          amount: expectedNet,
          date: oDate,
          source: { type: 'cash_sale', id: o.id },
          note: `فروش نقدی سفارش #${o.code || o.id}`,
          receiptImageId: '',
          receiptText: '',
          status: 'confirmed',
          version: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
          deletedAt: null,
        }).list;
      }
    }
  }

  // ۷) تضمین وجود تراکنش نقدی برای تسویه‌های تأییدشده‌ی v6
  for (const st of settlements) {
    if (!st || st.deletedAt || st.status !== 'confirmed') continue;
    const amt = Math.round(Number(st.amount || 0));
    if (amt <= 0) continue;
    const targetAcc = st.accountId || resolvePlatformDefaultAccountId({ accounts, platformConfigs }, st.platform);
    cashTxns = upsertIdempotentCashTxn(cashTxns, {
      accountId: targetAcc,
      direction: 'in',
      amount: amt,
      date: cleanText(st.receivedDate || toJalaliISO(), 20),
      source: { type: 'settlement', id: st.id },
      note: cleanText(st.note || `تسویه پلتفرم ${st.platform}`, 220),
      receiptImageId: cleanText(st.receiptImageId || '', 120),
      receiptText: cleanText(st.receiptText || '', 500),
      status: 'confirmed',
      version: 1,
      createdAt: Number(st.createdAt || now),
      updatedAt: Number(st.updatedAt || now),
      updatedBy: cleanText(st.updatedBy || actor, 60),
      deletedAt: null,
    }).list;
  }

  return {
    ...src,
    schemaVersion: ACC_SCHEMA_VERSION,
    settings,
    accounts,
    orderFin,
    expenses,
    suppliers: Array.isArray(src.suppliers) ? src.suppliers : [],
    payments,
    cheques: Array.isArray(src.cheques) ? src.cheques : [],
    journal: Array.isArray(src.journal) ? src.journal : [],
    inventory: Array.isArray(src.inventory) ? src.inventory : [],
    periods: src.periods && typeof src.periods === 'object' ? src.periods : {},
    audit: Array.isArray(src.audit) ? src.audit : [],
    platformConfigs,
    platformSales,
    settlements,
    cashTxns,
    supplierDeliveries,
    supplierPurchases,
    supplierDispatches,
    supplierCharges,
    supplierPostagePayables,
    discountBatches,
    reminders,
    delegations,
  };
}

/**
 * محاسبه‌ی موجودی حساب‌ها صرفاً بر اساس openingBalance + مجموع cashTxns تأییدشده و حذف‌نشده
 * (بدون هیچ شناسه‌ی هاردکد)
 */
export function computeBalancesFromCashTxns(accData) {
  const accounts = Array.isArray(accData?.accounts) ? accData.accounts : [];
  const map = new Map();
  for (const a of accounts) {
    if (!a || a.deletedAt) continue;
    map.set(a.id, {
      ...a,
      computedBalance: Math.round(Number(a.openingBalance || 0)),
      inflowTotal: 0,
      outflowTotal: 0,
      txnCount: 0,
    });
  }

  const txns = Array.isArray(accData?.cashTxns) ? accData.cashTxns : [];
  const seenKeys = new Set();
  for (const t of txns) {
    if (!t || t.deletedAt || t.status !== 'confirmed') continue;
    const idemKey = t.idempotencyKey || buildCashTxnIdempotencyKey(t.source);
    if (idemKey) {
      if (seenKeys.has(idemKey)) continue;
      seenKeys.add(idemKey);
    }
    const acc = map.get(t.accountId);
    if (!acc) continue;
    const amt = Math.round(Number(t.amount || 0));
    if (amt <= 0) continue;
    acc.txnCount += 1;
    if (t.direction === 'in') {
      acc.computedBalance += amt;
      acc.inflowTotal += amt;
    } else if (t.direction === 'out') {
      acc.computedBalance -= amt;
      acc.outflowTotal += amt;
    }
  }

  return Array.from(map.values())
    .sort((a, b) => (Number(a.sortOrder ?? 999) - Number(b.sortOrder ?? 999)) || String(a.name || '').localeCompare(String(b.name || ''), 'fa'))
    .map((a) => ({
      ...a,
      variance:
        a.reconciledBalance !== null && a.reconciledBalance !== undefined
          ? Math.round(Number(a.reconciledBalance)) - a.computedBalance
          : null,
    }));
}

/**
 * محاسبه‌ی خلاصه‌ی مطالبات هر پلتفرم (`receivableBatches`) به‌صورت مشتق و بدون ذخیره‌ی تکراری
 * منبع حقیقت فقط `platformSales` و `settlements` تأییدشده است.
 */
export function computeReceivableBatches(accData, { startDate = '', endDate = '', isInRangeFn = null } = {}) {
  const configs = (accData?.platformConfigs || []).filter(
    (p) => p && !p.deletedAt && p.isInstallment !== false && p.key !== 'cash' && p.key !== 'other'
  );
  const byPlatform = new Map();

  const ensureBucket = (key, label = '') => {
    const k = normalizeChannelKey(key);
    if (!byPlatform.has(k)) {
      const cfg = configs.find((c) => c.key === k);
      byPlatform.set(k, {
        platform: k,
        label: cfg?.label || label || k,
        feeBp: cfg?.feeBp ?? 0,
        settleCycle: cfg?.settleCycle || 'weekly',
        defaultAccountId: cfg?.defaultAccountId || '',
        salesCount: 0,
        grossTotal: 0,
        feeTotal: 0,
        netTotal: 0,
        settledTotal: 0,
        draftSettlementTotal: 0,
        remainingBalance: 0,
        settlementsCount: 0,
      });
    }
    return byPlatform.get(k);
  };

  for (const cfg of configs) {
    ensureBucket(cfg.key, cfg.label);
  }

  const inRange = (d) => {
    if (!startDate && !endDate) return true;
    if (typeof isInRangeFn === 'function') return isInRangeFn(d, startDate, endDate);
    if (startDate && String(d || '') < startDate) return false;
    if (endDate && String(d || '') > endDate) return false;
    return true;
  };

  for (const sale of accData?.platformSales || []) {
    if (!sale || sale.deletedAt || sale.matchStatus === 'ignored') continue;
    if (!inRange(sale.saleDate)) continue;
    const b = ensureBucket(sale.platform);
    const gross = Math.round(Number(sale.grossAmount || 0));
    const fee = Math.round(Number(sale.feeAmount || 0));
    const net = Number.isFinite(Number(sale.netAmount)) ? Math.round(Number(sale.netAmount)) : Math.max(0, gross - fee);
    b.salesCount += 1;
    b.grossTotal += gross;
    b.feeTotal += fee;
    b.netTotal += net;
  }

  for (const st of accData?.settlements || []) {
    if (!st || st.deletedAt) continue;
    if (!inRange(st.receivedDate)) continue;
    const b = ensureBucket(st.platform);
    const amt = Math.round(Number(st.amount || 0));
    if (st.status === 'confirmed') {
      b.settledTotal += amt;
      b.settlementsCount += 1;
    } else {
      b.draftSettlementTotal += amt;
    }
  }

  const batches = Array.from(byPlatform.values()).map((b) => ({
    ...b,
    remainingBalance: b.netTotal - b.settledTotal,
  }));

  return {
    batches,
    totals: {
      salesCount: batches.reduce((a, x) => a + x.salesCount, 0),
      grossTotal: batches.reduce((a, x) => a + x.grossTotal, 0),
      feeTotal: batches.reduce((a, x) => a + x.feeTotal, 0),
      netTotal: batches.reduce((a, x) => a + x.netTotal, 0),
      settledTotal: batches.reduce((a, x) => a + x.settledTotal, 0),
      remainingBalance: batches.reduce((a, x) => a + x.remainingBalance, 0),
    },
  };
}
