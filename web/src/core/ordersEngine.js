/**
 * موتور هسته ماژول «سفارشات» — امپراطور چرم (مراحل ۱، ۵، ۶ و ۱۰)
 *
 * شامل:
 * - مدل داده یکپارچه سفارش و متادیتا (oc, cc, ws, rt, del, dby, notes, flags, edits, pk, match_reason, parcel, delay)
 * - همگام‌سازی کامل با کلیدهای محلی مرجع (hc_extra, hc_ships, hc_notes, hc_flags, hc_log, hc_om, hc_lists, hc_oedits, hc_tpl, hc_pk, hc_codes)
 * - تخصیص یکتا و ثابت کد سفارش (oc از ۱۰۰۱ بر اساس زودترین تاریخ) و کد مشتری (cc)
 * - الگوریتم دقیق تطبیق مرسولات پستی (scoreOne, matchAll, applyMatch) با امتیازدهی ۱۰۰/۹۰/۸۰/۷۰/۶۰/۵۰/۴۰ و قید یک بارکد = یک سفارش
 * - تشخیص خودکار شهر از آدرس، برچسب‌زنی خودکار نیاز به بررسی، و ابزار انتقال داده از فایل پشتیبان اپ مرجع با پیش‌نمایش و برگشت
 */

import { resolveOrderCustomer } from './customerIdentity.js';
import { cleanText, safeJsonParse, uid } from './security.js';
import {
  toLatinDigits,
  normalizePersian,
  toJalaliISO,
  jalaliToGregorian,
  validateIranPostBarcode,
} from './jalali.js';
import {
  crmRepo,
  toCanonicalPhone,
  formatDisplayPhone,
  daysBetweenJalali,
  orderAmountToman,
  parseBirthdayInput,
  normalizePbxCallRecord,
  pbxCallCompositeKey,
  reminderCompositeKey,
} from './crmEngine.js';

const LEGACY_ORDER_KEYS = Object.freeze({
  notes: 'hc_notes',
  flags: 'hc_flags',
  om: 'hc_om',
  lists: 'hc_lists',
  edits: 'hc_oedits',
  pk: 'hc_pk',
  codes: 'hc_codes',
});

/** کلیدهای منسوخ نسخه قدیمی که دیگر هیچ بخشی از برنامه آن‌ها را نمی‌خواند یا نمی‌نویسد */
export const DEAD_LEGACY_ORDER_LS_KEYS = Object.freeze([
  'hc_extra',
  'hc_ships',
  'hc_log',
  'hc_tpl',
]);

export const SHIP_STATUSES = Object.freeze({
  shipped: { key: 'shipped', label: 'ارسال‌شده', tone: 'ok' },
  partial: { key: 'partial', label: 'ارسال جزئی', tone: 'info' },
  suspicious: { key: 'suspicious', label: 'مشکوک', tone: 'gold' },
  unshipped: { key: 'unshipped', label: 'ارسال‌نشده', tone: 'warn' },
  hist: { key: 'hist', label: 'سابقه فروش', tone: 'muted' },
});

export const WORK_STATUSES = Object.freeze({
  review: { key: 'review', label: 'در حال بررسی', tone: 'warn' },
  partial: { key: 'partial', label: 'ارسال جزئی', tone: 'info' },
  transit: { key: 'transit', label: 'در حال ارسال', tone: 'info' },
  sent: { key: 'sent', label: 'ارسال شده', tone: 'ok' },
  cancelled: { key: 'cancelled', label: 'کنسل شده', tone: 'bad' },
});

export const FOLLOWUP_STATUSES = Object.freeze({
  '': { label: 'بدون پیگیری', tone: 'muted' },
  need: { label: 'نیاز به پیگیری', tone: 'bad' },
  waiting: { label: 'منتظر پاسخ مشتری', tone: 'warn' },
  done: { label: 'پیگیری انجام شد', tone: 'ok' },
});

export const REVIEW_TAGS = Object.freeze([
  'احتمال تکراری',
  'بیعانه',
  'نام/تلفن پیدا نشد',
  'بدون توضیحات',
  'حساب اکسل با متن فرق دارد',
  'لینک',
]);

const IRAN_CITIES = Object.freeze([
  'تهران', 'مشهد', 'اصفهان', 'کرج', 'شیراز', 'تبریز', 'قم', 'اهواز', 'کرمانشاه', 'ارومیه',
  'رشت', 'زاهدان', 'همدان', 'کرمان', 'یزد', 'اردبیل', 'بندرعباس', 'اراک', 'اسلامشهر', 'زنجان',
  'سنندج', 'قزوین', 'خرم‌آباد', 'گرگان', 'ساری', 'بجنورد', 'بوشهر', 'بیرجند', 'ایلام', 'شهرکرد',
  'یاسوج', 'سمنان', 'کاشان', 'نیشابور', 'دزفول', 'بابل', 'آمل', 'قائم‌شهر', 'خمینی‌شهر', 'نجف‌آباد',
  'سبزوار', 'سیرجان', 'بروجرد', 'آبادان', 'خرمشهر', 'ورامین', 'پاکدشت', 'شهریار', 'قدس', 'ملارد',
  'پردیس', 'دماوند', 'لاهیجان', 'انزلی', 'چالوس', 'نوشهر', 'رامسر', 'تنکابن', 'کیش', 'قشم',
  'مراغه', 'مرند', 'خوی', 'میاندوآب', 'مهاباد', 'بوکان', 'سقز', 'بانه', 'مریوان', 'جهرم',
  'مرودشت', 'فسا', 'کازرون', 'لار', 'رفسنجان', 'جیرفت', 'بم', 'شاهرود', 'دامغان', 'تربت حیدریه',
]);

function readLs(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key, val) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(val));
  } catch {
    // ignore quota errors
  }
}

/* ============================================================================
 * ۱. نرمال‌سازی، تشخیص شهر و اعتبارسنجی
 * ============================================================================ */

const SELLER_CODE_MAP = Object.freeze({ F: 'فرشته', B: 'بهار', K: 'بنفشه', FB: 'فرشته + بهار' });
const EMPTY_OM = Object.freeze({});
const EMPTY_NOTE = Object.freeze({ s: '', t: '', u: 0 });
const EMPTY_TAGS = Object.freeze([]);
const SUPPLIER_SPLIT_RE = /[+،,|/]/;

export function normalizeSellerCode(raw) {
  const s = cleanText(raw, 60);
  if (!s) return 'نامشخص';
  if (s.length <= 2) {
    const mapped = SELLER_CODE_MAP[s.toUpperCase()];
    if (mapped) return mapped;
  }
  return s;
}

const IRAN_CITIES_NORM = Object.freeze(IRAN_CITIES.map((city) => [city, normalizePersian(city)]));

export function detectCityFromAddress(address = '', explicitCity = '') {
  const cleanExplicit = cleanText(explicitCity, 40);
  if (cleanExplicit && cleanExplicit !== '—' && cleanExplicit !== 'نامشخص') return cleanExplicit;
  if (!address) return '';
  const norm = normalizePersian(address);
  if (!norm) return '';
  for (let i = 0; i < IRAN_CITIES_NORM.length; i += 1) {
    if (norm.includes(IRAN_CITIES_NORM[i][1])) return IRAN_CITIES_NORM[i][0];
  }
  return '';
}

export function parseSuppliersList(raw, fallbackSingle = '') {
  if (Array.isArray(raw) && raw.length > 0) {
    if (raw.length === 1) {
      const only = cleanText(raw[0], 60);
      if (only) return [only];
    } else {
      const seen = new Set();
      const arr = [];
      for (let i = 0; i < raw.length; i += 1) {
        const cleaned = cleanText(raw[i], 60);
        if (cleaned && !seen.has(cleaned)) {
          seen.add(cleaned);
          arr.push(cleaned);
        }
      }
      if (arr.length) return arr;
    }
  }
  const text = cleanText(typeof raw === 'string' && raw ? raw : fallbackSingle, 160);
  if (!text) return [];
  if (!SUPPLIER_SPLIT_RE.test(text)) {
    return [text.length > 60 ? text.slice(0, 60) : text];
  }
  const parts = text.split(SUPPLIER_SPLIT_RE);
  const seen = new Set();
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cleaned = cleanText(parts[i], 60);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export function getShipStatus(order) {
  if (!order) return 'unshipped';
  if (Array.isArray(order.parcels) && order.parcels.length > 0 && Array.isArray(order.lines) && order.lines.length > 0) {
    const covered = new Set();
    for (const p of order.parcels) {
      if (!p || !p.barcode) continue;
      for (const lid of Array.isArray(p.lineIds) ? p.lineIds : []) covered.add(String(lid));
    }
    if (!covered.size) return 'unshipped';
    return order.lines.every((ln) => covered.has(String(ln?.lineId || ''))) ? 'shipped' : 'partial';
  }
  if (order.shipStatus && SHIP_STATUSES[order.shipStatus]) return order.shipStatus;
  if (order.status === 'hist') return 'hist';
  if (order.status === 'suspicious') return 'suspicious';
  if (order.status === 'shipped' || order.status === 'delivered' || Boolean(order.parcel?.barcode || order.barcode)) {
    return 'shipped';
  }
  return 'unshipped';
}

function getDefaultWorkStatus(order, precomputedShipStatus = null) {
  if (!order) return 'review';
  if (order.status === 'cancelled') return 'cancelled';
  const shipSt = precomputedShipStatus || getShipStatus(order);
  if (shipSt === 'shipped') return 'sent';
  if (shipSt === 'partial') return 'partial';
  if (order.status === 'packing') return 'transit';
  return 'review';
}

export function getEffectiveWorkStatus(order, omEntry = null, precomputedShipStatus = null) {
  const om = omEntry || ordersMetaRepo.getOm(order?.id);
  if (om?.ws && WORK_STATUSES[om.ws]) return om.ws;
  return getDefaultWorkStatus(order, precomputedShipStatus);
}

export function isOrderArchived(order, omEntry = null) {
  const om = omEntry || ordersMetaRepo.getOm(order?.id);
  return Boolean(order?.archived || om?.del);
}

export function computeOrderDelayDays(orderDate, parcelDate) {
  if (!orderDate || !parcelDate) return null;
  const d = daysBetweenJalali(orderDate, parcelDate);
  return Number.isFinite(d) ? d : null;
}

/**
 * محاسبه تأخیر سفارش بر اساس پوشش خطوط:
 * - اگر تمام خطوط ارسال شده‌اند: فاصله تاریخ سفارش تا آخرین تاریخ بسته ارسال‌شده.
 * - اگر ارسال‌نشده یا ارسال جزئی است: فاصله تاریخ سفارش تا امروز (بر اساس خطوط ارسال‌نشده).
 */
export function computeOrderShipmentDelayDays(order, referenceTodayIso = '') {
  if (!order || !order.date || order.status === 'cancelled') return null;
  const shipSt = getShipStatus(order);
  if (shipSt === 'shipped') {
    const parcels = Array.isArray(order.parcels) ? order.parcels.filter((p) => p && p.barcode && p.date) : [];
    if (parcels.length > 0) {
      const latestDate = parcels.map((p) => String(p.date)).sort().at(-1);
      return computeOrderDelayDays(order.date, latestDate);
    }
    return computeOrderDelayDays(order.date, order.parcel?.date || order.shipDate || '');
  }
  const todayRef = referenceTodayIso || toJalaliISO();
  return computeOrderDelayDays(order.date, todayRef);
}

/**
 * اعتبارسنجی ورودی فرم ثبت/ویرایش سفارش
 */
export function validateOrderInput({
  date,
  customerName,
  product,
  amount,
  postalCode = '',
  postal_code = '',
  barcode = '',
  carrierId = 'post',
  carriers = null,
}) {
  const cleanDate = toLatinDigits(String(date || '')).trim().replace(/-/g, '/');
  if (!/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(cleanDate)) {
    return { ok: false, error: 'تاریخ سفارش باید به فرمت شمسی YYYY/MM/DD باشد (مثلاً 1405/09/20).' };
  }
  const [yr, mo, da] = cleanDate.split('/').map(Number);
  if (yr < 1000 || yr > 2000 || mo < 1 || mo > 12 || da < 1 || da > (mo <= 6 ? 31 : 30)) {
    return { ok: false, error: 'ماه یا روز تاریخ شمسی معتبر نیست.' };
  }
  if (mo === 12 && da === 30) {
    const [gy, gm, gd] = jalaliToGregorian(yr, 12, 30);
    const roundTrip = toJalaliISO(new Date(gy, gm - 1, gd, 12));
    if (roundTrip !== `${yr}/12/30`) {
      return { ok: false, error: `سال ${yr} کبیسه نیست و اسفند ۳۰ روزه ندارد.` };
    }
  }
  if (!cleanText(customerName, 80)) {
    return { ok: false, error: 'نام مشتری الزامی است.' };
  }
  if (!cleanText(product, 140)) {
    return { ok: false, error: 'نام محصول الزامی است.' };
  }
  const numAmount = Number(toLatinDigits(String(amount ?? 0)).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(numAmount) || numAmount < 0 || numAmount > 50_000_000_000) {
    return { ok: false, error: 'مبلغ سفارش باید عدد صحیح غیرمنفی و معتبر باشد.' };
  }
  const cleanPostal = toLatinDigits(String(postalCode || postal_code || '')).replace(/\D/g, '');
  if (cleanPostal && cleanPostal.length !== 10) {
    return { ok: false, error: 'کدپستی ایران باید دقیقاً ۱۰ رقم باشد (یا خالی بگذارید).' };
  }
  const resolvedCarrier = cleanText(carrierId || 'post', 40) || 'post';
  const cleanBarcode =
    resolvedCarrier === 'post'
      ? toLatinDigits(String(barcode || '')).replace(/\D/g, '')
      : normalizeOrderTrackCodeLocal(barcode, resolvedCarrier);
  const barcodeWarning =
    !cleanBarcode
      ? ''
      : resolvedCarrier === 'post'
        ? cleanBarcode.length !== 24
          ? `هشدار: بارکد واردشده ${cleanBarcode.length} رقم است (استاندارد پست ۲۴ رقم است).`
          : ''
        : validateOrderCarrierCodeLocal(resolvedCarrier, cleanBarcode, carriers);
  const normalizedDate = `${cleanDate.split('/')[0]}/${String(mo).padStart(2, '0')}/${String(da).padStart(2, '0')}`;
  return {
    ok: true,
    normalizedDate,
    amount: Math.round(numAmount),
    postalCode: cleanPostal,
    barcode: cleanBarcode,
    carrierId: resolvedCarrier,
    barcodeWarning,
    normalized: {
      date: normalizedDate,
      amount: Math.round(numAmount),
      postal_code: cleanPostal,
      barcode: cleanBarcode,
      carrierId: resolvedCarrier,
    },
  };
}

/**
 * برچسب‌زنی خودکار نیاز به بررسی روی سفارش (مرحله ۵)
 */
export function autoTagOrder(order, existingOrders = []) {
  const tags = new Set(Array.isArray(order.tags) ? order.tags : []);
  const phone = toCanonicalPhone(order.phone);
  const name = cleanText(order.customerName || order.name, 80);

  if (!name || !phone) {
    tags.add('نام/تلفن پیدا نشد');
  }
  if (!cleanText(order.notes || order.description || order.address, 200)) {
    tags.add('بدون توضیحات');
  }
  const amt = orderAmountToman(order);
  const dep = Number(order.deposit) || 0;
  if (order.paymentMethod === 'deposit' || (dep > 0 && amt > 0 && dep < amt)) {
    tags.add('بیعانه');
  }
  if (order.excelAmountMismatch) {
    tags.add('حساب اکسل با متن فرق دارد');
  }
  if (order.src === 'link') {
    tags.add('لینک');
  }

  // بررسی احتمال تکراری (همین تلفن + محصول مشابه در بازه ۷ روز)
  if (phone && order.date) {
    const prodNorm = normalizePersian(order.product || '');
    const dup = existingOrders.some((other) => {
      if (!other || other.id === order.id || isOrderArchived(other)) return false;
      if (toCanonicalPhone(other.phone) !== phone) return false;
      const d = Math.abs(daysBetweenJalali(other.date, order.date));
      if (!Number.isFinite(d) || d > 7) return false;
      return !prodNorm || normalizePersian(other.product || '') === prodNorm;
    });
    if (dup) tags.add('احتمال تکراری');
  }

  return Array.from(tags);
}

/* ============================================================================
 * ۲. مخزن متادیتای سفارش‌ها و کدگذاری یکتا و ثابت (oc و cc)
 * ============================================================================ */

class OrdersMetaRepository {
  #notes = {};
  #flags = {};
  #edits = {};
  #om = {};
  #pk = {};
  #codes = { orderCodes: {}, nextOc: 1001 };
  #matchEligibleSuppliers = ['همراه چرم', 'کارگاه مرکزی'];
  #matchEligibleExplicit = false;
  #matchEligibleUpdatedAt = 0;
  #linkConfig = { formUrl: '' };
  #listeners = new Set();
  #enrichedCache = null;
  version = 0;

  constructor() {
    this.#load();
  }

  #load() {
    this.#notes = readLs(LEGACY_ORDER_KEYS.notes, {}) || {};
    this.#flags = readLs(LEGACY_ORDER_KEYS.flags, {}) || {};
    this.#edits = readLs(LEGACY_ORDER_KEYS.edits, {}) || {};
    this.#om = readLs(LEGACY_ORDER_KEYS.om, {}) || {};
    this.#pk = readLs(LEGACY_ORDER_KEYS.pk, {}) || {};
    const savedCodes = readLs(LEGACY_ORDER_KEYS.codes, null);
    if (savedCodes && typeof savedCodes === 'object') {
      this.#codes = {
        orderCodes: savedCodes.orderCodes || savedCodes.o || {},
        nextOc: Number(savedCodes.nextOc || savedCodes.no || 1001),
      };
    }
    const savedLists = readLs(LEGACY_ORDER_KEYS.lists, null);
    if (
      savedLists &&
      Array.isArray(savedLists.matchEligibleSuppliers) &&
      (savedLists.matchEligibleSuppliers.length || savedLists.matchEligibleExplicit === true)
    ) {
      this.#matchEligibleSuppliers = savedLists.matchEligibleSuppliers;
      this.#matchEligibleExplicit = Boolean(savedLists.matchEligibleExplicit ?? true);
      this.#matchEligibleUpdatedAt = Number(savedLists.matchEligibleUpdatedAt || 0) || 0;
    }
    if (savedLists && typeof savedLists.linkFormUrl === 'string') {
      this.#linkConfig.formUrl = savedLists.linkFormUrl;
    }
  }

  #emit() {
    this.version += 1;
    this.#enrichedCache = null;
    for (const fn of this.#listeners) fn();
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  getOm(orderId) {
    return (orderId && this.#om[orderId]) || {};
  }

  setOm(orderId, patch) {
    if (!orderId) return {};
    this.#om[orderId] = { ...(this.#om[orderId] || {}), ...patch, u: Date.now() };
    writeLs(LEGACY_ORDER_KEYS.om, this.#om);
    // همگام‌سازی همزمان با crmRepo.om برای یکپارچگی کامل با CRM و حسابداری
    try {
      crmRepo.setOrderMeta(orderId, patch);
    } catch {
      // ignore if crmRepo unavailable
    }
    this.#emit();
    return this.#om[orderId];
  }

  setArchived(orderId, archived, actor = '') {
    if (!orderId) return {};
    const patch = archived
      ? { del: true, dby: cleanText(actor, 60) }
      : { del: false, restoredAt: Date.now() };
    return this.setOm(orderId, patch);
  }

  getNote(orderId) {
    return (orderId && this.#notes[orderId]) || EMPTY_NOTE;
  }

  setNote(orderId, { s = '', t = '' }) {
    if (!orderId) return null;
    const entry = { s: cleanText(s, 24), t: cleanText(t, 600), u: Date.now() };
    this.#notes[orderId] = entry;
    writeLs(LEGACY_ORDER_KEYS.notes, this.#notes);
    this.#emit();
    return entry;
  }

  isFlagged(orderId, orderObj = null) {
    if (orderId && this.#flags[orderId] !== undefined) return Boolean(this.#flags[orderId]);
    return Boolean(orderObj?.flagged);
  }

  setFlag(orderId, val) {
    if (!orderId) return false;
    const next = Boolean(val);
    this.#flags[orderId] = next;
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    this.#emit();
    return next;
  }

  toggleFlag(orderId, fallbackVal = false) {
    if (!orderId) return false;
    const next = !this.isFlagged(orderId, { flagged: fallbackVal });
    this.#flags[orderId] = next;
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    this.#emit();
    return next;
  }

  getEdits(orderId) {
    return (orderId && Array.isArray(this.#edits[orderId]) ? this.#edits[orderId] : []);
  }

  recordEdit(orderId, actor, summary, diff = null) {
    if (!orderId) return;
    if (!Array.isArray(this.#edits[orderId])) this.#edits[orderId] = [];
    this.#edits[orderId].unshift({
      at: Date.now(),
      by: cleanText(actor || 'کاربر', 60),
      summary: cleanText(summary, 200),
      diff,
    });
    if (this.#edits[orderId].length > 30) this.#edits[orderId].length = 30;
    writeLs(LEGACY_ORDER_KEYS.edits, this.#edits);
    this.#emit();
  }

  isPacked(orderId) {
    return Boolean(orderId && this.#pk[orderId]);
  }

  togglePacked(orderId) {
    if (!orderId) return false;
    const next = !this.#pk[orderId];
    if (next) this.#pk[orderId] = Date.now();
    else delete this.#pk[orderId];
    writeLs(LEGACY_ORDER_KEYS.pk, this.#pk);
    this.#emit();
    return next;
  }

  getMatchEligibleSuppliers() {
    return [...this.#matchEligibleSuppliers];
  }

  getMatchEligibleMeta() {
    return {
      suppliers: [...this.#matchEligibleSuppliers],
      explicit: this.#matchEligibleExplicit,
      updatedAt: this.#matchEligibleUpdatedAt,
    };
  }

  setMatchEligibleSuppliers(arr, { updatedAt = Date.now() } = {}) {
    const clean = (Array.isArray(arr) ? arr : []).map((x) => cleanText(x, 60)).filter(Boolean);
    this.#matchEligibleSuppliers = Array.from(new Set(clean));
    this.#matchEligibleExplicit = true;
    this.#matchEligibleUpdatedAt = Math.max(Number(updatedAt) || Date.now(), this.#matchEligibleUpdatedAt + 1);
    const lists = readLs(LEGACY_ORDER_KEYS.lists, {}) || {};
    lists.matchEligibleSuppliers = this.#matchEligibleSuppliers;
    lists.matchEligibleExplicit = true;
    lists.matchEligibleUpdatedAt = this.#matchEligibleUpdatedAt;
    writeLs(LEGACY_ORDER_KEYS.lists, lists);
    this.#emit();
  }

  getLinkFormUrl() {
    return this.#linkConfig.formUrl || '';
  }

  setLinkFormUrl(url) {
    this.#linkConfig.formUrl = cleanText(url, 300);
    const lists = readLs(LEGACY_ORDER_KEYS.lists, {}) || {};
    lists.linkFormUrl = this.#linkConfig.formUrl;
    writeLs(LEGACY_ORDER_KEYS.lists, lists);
    this.#emit();
  }

  /**
   * تخصیص یکتا و ثابت کد سفارش (oc از ۱۰۰۱ بر اساس زودترین تاریخ) و کد مشتری (cc)
   * کدها پس از تخصیص هرگز تغییر نمی‌کنند.
   */
  ensureOrderCodes(orders = []) {
    const orderCodes = this.#codes.orderCodes;
    let hasMissing = false;
    for (let i = 0; i < orders.length; i += 1) {
      const o = orders[i];
      if (o && o.id && !orderCodes[o.id]) {
        hasMissing = true;
        break;
      }
    }
    if (!hasMissing) return orderCodes;

    let changed = false;
    let maxAssigned = Math.max(1000, Number(this.#codes.nextOc || 1001) - 1);
    const usedCodes = new Set();

    for (const val of Object.values(orderCodes)) {
      const n = Number(val);
      if (Number.isInteger(n) && n >= 1001) {
        usedCodes.add(n);
        if (n > maxAssigned) maxAssigned = n;
      }
    }
    for (const o of orders) {
      if (!o || !o.id) continue;
      const existingCode = Number(o.oc || o.code);
      if (Number.isInteger(existingCode) && existingCode >= 1001) {
        if (!orderCodes[o.id] && !usedCodes.has(existingCode)) {
          orderCodes[o.id] = existingCode;
          usedCodes.add(existingCode);
          if (existingCode > maxAssigned) maxAssigned = existingCode;
          changed = true;
        }
      }
    }

    // سفارش‌های بدون کد بر اساس زودترین تاریخ مرتب شده و شماره می‌خورند
    const unassigned = orders
      .filter((o) => o && o.id && !orderCodes[o.id])
      .sort((a, b) => {
        const ad = a.date || '9999/99/99';
        const bd = b.date || '9999/99/99';
        return ad < bd ? -1 : ad > bd ? 1 : 0;
      });

    for (const o of unassigned) {
      do {
        maxAssigned += 1;
      } while (usedCodes.has(maxAssigned));
      orderCodes[o.id] = maxAssigned;
      usedCodes.add(maxAssigned);
      changed = true;
    }

    if (changed || this.#codes.nextOc <= maxAssigned) {
      this.#codes.nextOc = maxAssigned + 1;
      this.version += 1;
      this.#enrichedCache = null;
      writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    }

    return orderCodes;
  }

  getOrderCode(order) {
    if (!order) return 0;
    return this.#codes.orderCodes[order.id] || Number(order.oc || order.code) || 0;
  }

  reserveSpecificOrderCode(orderId, desiredCode) {
    const code = Number(desiredCode);
    if (!orderId || !Number.isInteger(code) || code < 1001) return null;
    const usedBy = Object.entries(this.#codes.orderCodes).find(([id, c]) => c === code && id !== orderId);
    if (usedBy) return null; // کد رزروشده قبلاً اشغال شده
    this.#codes.orderCodes[orderId] = code;
    if (code >= this.#codes.nextOc) this.#codes.nextOc = code + 1;
    this.version += 1;
    this.#enrichedCache = null;
    writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    return code;
  }

  reserveOrderCodesBatch(pairs = []) {
    if (!Array.isArray(pairs) || !pairs.length) return 0;
    if (!this.#codes || typeof this.#codes !== 'object') {
      this.#codes = { orderCodes: {}, nextOc: 1001 };
    }
    if (!this.#codes.orderCodes || typeof this.#codes.orderCodes !== 'object') {
      this.#codes.orderCodes = {};
    }
    const usedCodes = new Set(
      Object.values(this.#codes.orderCodes)
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1001)
    );
    let maxNext = Math.max(1001, Number(this.#codes.nextOc) || 1001);
    let reserved = 0;
    for (const [orderId, desiredCode] of pairs) {
      const code = Number(desiredCode);
      if (!orderId || !Number.isInteger(code) || code < 1001) continue;
      if (this.#codes.orderCodes[orderId] || usedCodes.has(code)) continue;
      this.#codes.orderCodes[orderId] = code;
      usedCodes.add(code);
      if (code >= maxNext) maxNext = code + 1;
      reserved += 1;
    }
    if (reserved > 0) {
      this.#codes.nextOc = maxNext;
      this.version += 1;
      this.#enrichedCache = null;
      writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    }
    return reserved;
  }

  getCustomerCode(phone, fallbackCode = 0) {
    const canon = toCanonicalPhone(phone);
    const fb = Number(fallbackCode);
    if (!canon) return Number.isInteger(fb) && fb >= 1001 ? fb : 0;
    const crmData = crmRepo.getData?.();
    const existing = crmData?.codes?.customers?.[canon];
    if (existing) return existing;
    return crmRepo.ensureCustomerCode ? crmRepo.ensureCustomerCode(canon, fb >= 1001 ? fb : null) : fb || 0;
  }

  /**
   * غنی‌سازی کامل یک شیء سفارش برای نمایش در لیست/جزئیات/خروجی
   */
  enrichOrder(order, _ctx = null) {
    const id = order.id;
    const om = (id && this.#om[id]) || EMPTY_OM;
    const note = (id && this.#notes[id]) || EMPTY_NOTE;
    const oc = this.#codes.orderCodes[id] || Number(order.oc || order.code) || 0;
    const canonPhone = _ctx ? _ctx.canonPhone : toCanonicalPhone(order.phone);
    let cc;
    if (_ctx) {
      if (canonPhone) {
        cc = _ctx.custMap[canonPhone] || 0;
      } else {
        const fb = Number(order.customerCode);
        cc = Number.isInteger(fb) && fb >= 1001 ? fb : 0;
      }
    } else {
      cc = this.getCustomerCode(order.phone, order.customerCode);
    }
    const shipStatus = getShipStatus(order);
    const ws = getEffectiveWorkStatus(order, om, shipStatus);
    const archived = Boolean(order.archived || om.del);
    const sups = parseSuppliersList(order.sups, order.supplier);
    const parcel =
      order.parcel ||
      (order.barcode
        ? {
            receiver: order.customerName,
            city: order.city,
            date: order.shipDate || order.date,
            barcode: order.barcode,
          }
        : null);
    const delay =
      order.delay !== undefined && order.delay !== null
        ? order.delay
        : parcel?.date
          ? computeOrderDelayDays(order.date, parcel.date)
          : null;
    const amtToman = orderAmountToman(order);
    const displayPhone = canonPhone ? `0${canonPhone.slice(2)}` : order.phone || '';
    const flagged = id && this.#flags[id] !== undefined ? Boolean(this.#flags[id]) : Boolean(order.flagged);

    return {
      ...order,
      oc,
      code: oc || order.code,
      cc,
      month: order.date ? String(order.date).slice(0, 7) : '',
      canonicalPhone: canonPhone,
      displayPhone,
      city: detectCityFromAddress(order.address, order.city),
      postal_code: order.postal_code || order.postalCode || '',
      amountToman: amtToman,
      amountRial: order.amountRial || Math.round(amtToman * 10),
      sups,
      supplier: sups[0] || order.supplier || 'نامشخص',
      seller: normalizeSellerCode(order.seller),
      shipStatus,
      ws,
      rt: om.rt || (order.status === 'exchange' ? 'x' : ''),
      archived,
      del: archived,
      dby: om.dby || order.archivedBy || '',
      flagged,
      manualNote: note,
      packed: Boolean(id && this.#pk[id]),
      parcel,
      delay,
      tags: Array.isArray(order.tags) ? order.tags : EMPTY_TAGS,
      match_reason: order.match_reason || '',
      om,
    };
  }

  /**
   * غنی‌سازی کش‌شده کل سفارش‌ها در یک عبور (به‌همراه اندیس جستجو، ماه‌ها، شمارنده‌های وضعیت و دسته‌بندی مشتری)
   * تخصیص کد مشتریانِ جدید به‌صورت یکجا (یک‌بار نوشتن در localStorage به‌جای N بار) انجام می‌شود.
   */
  getEnrichedOrdersCached(orders = [], rev = null) {
    const list = Array.isArray(orders) ? orders : [];
    const crmVer = crmRepo.version || 0;
    const hit = this.#enrichedCache;
    if (
      hit &&
      hit.ordersRef === list &&
      hit.len === list.length &&
      hit.rev === rev &&
      hit.metaVer === this.version &&
      hit.crmVer === crmVer
    ) {
      return hit.result;
    }

    this.ensureOrderCodes(list);

    // تخصیص یکجای کد مشتریانِ بدون کد تا enrichOrder موجب N بار نوشتن localStorage نشود
    const custMap = crmRepo.getData?.()?.codes?.customers || {};
    const len = list.length;
    const canonPhones = new Array(len);
    const missingCustEntries = [];
    for (let i = 0; i < len; i += 1) {
      const o = list[i];
      if (!o) {
        canonPhones[i] = '';
        continue;
      }
      const canon = toCanonicalPhone(o.phone);
      canonPhones[i] = canon;
      if (canon && !custMap[canon]) {
        const fb = Number(o.customerCode);
        missingCustEntries.push([canon, Number.isInteger(fb) && fb >= 1001 ? fb : null]);
      }
    }
    if (missingCustEntries.length > 0 && crmRepo.ensureCustomerCodesBatch) {
      crmRepo.ensureCustomerCodesBatch(missingCustEntries);
    }

    const enriched = new Array(len);
    const monthsSet = new Set();
    const ordersByCustomer = new Map();
    const wsCountsActive = { all: 0, review: 0, transit: 0, sent: 0, cancelled: 0 };
    const wsCountsArchived = { all: 0, review: 0, transit: 0, sent: 0, cancelled: 0 };
    const ctx = { canonPhone: '', custMap };

    for (let i = 0; i < len; i += 1) {
      ctx.canonPhone = canonPhones[i];
      const e = this.enrichOrder(list[i], ctx);
      enriched[i] = e;

      if (e.month) monthsSet.add(e.month);
      const bucketCounts = e.archived ? wsCountsArchived : wsCountsActive;
      bucketCounts.all += 1;
      if (bucketCounts[e.ws] !== undefined) bucketCounts[e.ws] += 1;

      if (!e.archived) {
        const custKey = e.customerId ? `id_${e.customerId}` : (e.customerConflict ? '' : (e.canonicalPhone || (e.cc ? `cc_${e.cc}` : '')));
        if (custKey) {
          let arr = ordersByCustomer.get(custKey);
          if (!arr) {
            arr = [];
            ordersByCustomer.set(custKey, arr);
          }
          arr.push(e);
        }
      }
    }

    const months = Array.from(monthsSet).sort().reverse();
    const result = {
      enriched,
      months,
      wsCountsActive,
      wsCountsArchived,
      ordersByCustomer,
    };

    this.#enrichedCache = {
      ordersRef: list,
      len,
      rev,
      metaVer: this.version,
      crmVer: crmRepo.version || 0,
      result,
    };
    return result;
  }

  exportSnapshot() {
    return {
      notes: this.#notes,
      flags: this.#flags,
      edits: this.#edits,
      om: this.#om,
      pk: this.#pk,
      codes: this.#codes,
      matchEligibleSuppliers: this.#matchEligibleSuppliers,
      matchEligibleExplicit: this.#matchEligibleExplicit,
      matchEligibleUpdatedAt: this.#matchEligibleUpdatedAt,
      linkFormUrl: this.#linkConfig.formUrl,
    };
  }

  importSnapshot(snap, { merge = true } = {}) {
    if (!snap || typeof snap !== 'object') return;
    if (merge) {
      this.#notes = { ...this.#notes, ...(snap.notes || {}) };
      this.#flags = { ...this.#flags, ...(snap.flags || {}) };
      this.#edits = { ...this.#edits, ...(snap.edits || {}) };
      // در ادغام om، اگر سفارشی بایگانی (del:true) شده، حذف/بایگانی برنگردد
      for (const [id, remoteOm] of Object.entries(snap.om || {})) {
        if (!remoteOm || typeof remoteOm !== 'object') continue;
        const localOm = this.#om[id] || {};
        const keepDel = Boolean(localOm.del || remoteOm.del);
        this.#om[id] = {
          ...(localOm.u > (remoteOm.u || 0) ? remoteOm : localOm),
          ...(localOm.u > (remoteOm.u || 0) ? localOm : remoteOm),
          ...(keepDel ? { del: true, dby: localOm.dby || remoteOm.dby || 'کاربر' } : {}),
        };
      }
      this.#pk = { ...this.#pk, ...(snap.pk || {}) };
      const incOrderCodes = snap.codes?.orderCodes || snap.codes?.o;
      if (incOrderCodes && typeof incOrderCodes === 'object') {
        this.#codes.orderCodes = { ...incOrderCodes, ...this.#codes.orderCodes };
        this.#codes.nextOc = Math.max(this.#codes.nextOc, Number(snap.codes.nextOc || snap.codes.no || 1001));
      }
    } else {
      const clone = (v, fb) => (v !== undefined ? JSON.parse(JSON.stringify(v)) : fb);
      this.#notes = clone(snap.notes, {});
      this.#flags = clone(snap.flags, {});
      this.#edits = clone(snap.edits, {});
      this.#om = clone(snap.om, {});
      this.#pk = clone(snap.pk, {});
      const rawCodes = snap.codes && typeof snap.codes === 'object' ? clone(snap.codes, {}) : {};
      const orderCodesMap =
        rawCodes.orderCodes && typeof rawCodes.orderCodes === 'object'
          ? rawCodes.orderCodes
          : rawCodes.o && typeof rawCodes.o === 'object'
            ? rawCodes.o
            : rawCodes.orders && typeof rawCodes.orders === 'object'
              ? rawCodes.orders
              : {};
      this.#codes = {
        orderCodes: { ...orderCodesMap },
        nextOc: Math.max(1001, Number(rawCodes.nextOc || rawCodes.no || rawCodes.nextOrder || 1001) || 1001),
      };
    }
    if (Array.isArray(snap.matchEligibleSuppliers)) {
      const incExplicit = snap.matchEligibleExplicit === true || Number(snap.matchEligibleUpdatedAt || 0) > 0;
      const incAt = Number(snap.matchEligibleUpdatedAt || 0) || 0;
      const shouldTake =
        !merge ||
        (incExplicit && (!this.#matchEligibleExplicit || incAt >= this.#matchEligibleUpdatedAt)) ||
        (!this.#matchEligibleExplicit && snap.matchEligibleSuppliers.length > 0);
      if (shouldTake && (snap.matchEligibleSuppliers.length > 0 || incExplicit)) {
        this.#matchEligibleSuppliers = [...snap.matchEligibleSuppliers];
        this.#matchEligibleExplicit = incExplicit;
        this.#matchEligibleUpdatedAt = Math.max(this.#matchEligibleUpdatedAt, incAt);
        const lists = readLs(LEGACY_ORDER_KEYS.lists, {}) || {};
        lists.matchEligibleSuppliers = this.#matchEligibleSuppliers;
        lists.matchEligibleExplicit = this.#matchEligibleExplicit;
        lists.matchEligibleUpdatedAt = this.#matchEligibleUpdatedAt;
        writeLs(LEGACY_ORDER_KEYS.lists, lists);
      }
    }
    if (typeof snap.linkFormUrl === 'string') {
      this.#linkConfig.formUrl = snap.linkFormUrl;
    }
    writeLs(LEGACY_ORDER_KEYS.notes, this.#notes);
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    writeLs(LEGACY_ORDER_KEYS.edits, this.#edits);
    writeLs(LEGACY_ORDER_KEYS.om, this.#om);
    writeLs(LEGACY_ORDER_KEYS.pk, this.#pk);
    writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    this.#emit();
  }

  /**
   * بررسی ورودی‌های کاملاً خالی یا بی‌اثر در متادیتای سفارش‌ها (فقط ریسک کم — بدون حذف هیچ یادداشت یا کد واقعی)
   */
  inspectLowRiskBloat(orders = []) {
    const flaggedOnOrder = new Set(
      (Array.isArray(orders) ? orders : []).filter((o) => o?.id && o.flagged === true).map((o) => o.id)
    );
    const falseFlagKeys = Object.entries(this.#flags)
      .filter(([id, val]) => val === false && !flaggedOnOrder.has(id))
      .map(([id]) => id);
    const emptyNoteKeys = Object.entries(this.#notes)
      .filter(([, val]) => !val || (!cleanText(val.s || '', 24) && !cleanText(val.t || '', 600)))
      .map(([id]) => id);
    const emptyOmKeys = Object.entries(this.#om)
      .filter(([, val]) => {
        if (!val || typeof val !== 'object') return true;
        const meaningful = Object.entries(val).filter(
          ([k, v]) => k !== 'u' && v !== '' && v !== null && v !== undefined
        );
        return meaningful.length === 0;
      })
      .map(([id]) => id);
    const emptyEditKeys = Object.entries(this.#edits)
      .filter(([, val]) => !Array.isArray(val) || val.length === 0)
      .map(([id]) => id);

    const estBytes =
      falseFlagKeys.reduce((s, k) => s + k.length + 10, 0) +
      emptyNoteKeys.reduce((s, k) => s + k.length + JSON.stringify(this.#notes[k] ?? null).length + 4, 0) +
      emptyOmKeys.reduce((s, k) => s + k.length + JSON.stringify(this.#om[k] ?? null).length + 4, 0) +
      emptyEditKeys.reduce((s, k) => s + k.length + 6, 0);

    return {
      falseFlagCount: falseFlagKeys.length,
      emptyNoteCount: emptyNoteKeys.length,
      emptyOmCount: emptyOmKeys.length,
      emptyEditCount: emptyEditKeys.length,
      totalCount: falseFlagKeys.length + emptyNoteKeys.length + emptyOmKeys.length + emptyEditKeys.length,
      estimatedBytes: estBytes,
      keys: { falseFlagKeys, emptyNoteKeys, emptyOmKeys, emptyEditKeys },
    };
  }

  /**
   * پاک‌سازی ایمن ورودی‌های کاملاً خالی در متادیتای سفارش‌ها (هرگز یادداشت، پرچم فعال، بایگانی یا کد را پاک نمی‌کند)
   */
  pruneLowRiskBloat(orders = []) {
    const info = this.inspectLowRiskBloat(orders);
    if (info.totalCount === 0) return { removedCount: 0, freedBytes: 0 };
    const beforeBytes =
      JSON.stringify(this.#flags).length +
      JSON.stringify(this.#notes).length +
      JSON.stringify(this.#om).length +
      JSON.stringify(this.#edits).length;

    for (const k of info.keys.falseFlagKeys) delete this.#flags[k];
    for (const k of info.keys.emptyNoteKeys) delete this.#notes[k];
    for (const k of info.keys.emptyOmKeys) delete this.#om[k];
    for (const k of info.keys.emptyEditKeys) delete this.#edits[k];

    if (info.keys.falseFlagKeys.length) writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    if (info.keys.emptyNoteKeys.length) writeLs(LEGACY_ORDER_KEYS.notes, this.#notes);
    if (info.keys.emptyOmKeys.length) writeLs(LEGACY_ORDER_KEYS.om, this.#om);
    if (info.keys.emptyEditKeys.length) writeLs(LEGACY_ORDER_KEYS.edits, this.#edits);

    const afterBytes =
      JSON.stringify(this.#flags).length +
      JSON.stringify(this.#notes).length +
      JSON.stringify(this.#om).length +
      JSON.stringify(this.#edits).length;
    this.#emit();
    return {
      removedCount: info.totalCount,
      freedBytes: Math.max(0, beforeBytes - afterBytes),
    };
  }
}

export const ordersMetaRepo = new OrdersMetaRepository();

/* ============================================================================
 * ۳. الگوریتم دقیق تطبیق مرسولات پستی (مرحله ۵: scoreOne, matchAll, applyMatch)
 * ============================================================================ */

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function nameSimilarityPct(nameA, nameB) {
  const a = normalizePersian(nameA).replace(/\s+/g, ' ').trim();
  const b = normalizePersian(nameB).replace(/\s+/g, ' ').trim();
  if (!a || !b) return 0;
  if (a === b) return 100;
  const maxLen = Math.max(a.length, b.length);
  const dist = levenshtein(a, b);
  return Math.round(((maxLen - dist) / maxLen) * 100);
}

function isSupplierEligible(order, eligibleSuppliers) {
  if (!Array.isArray(eligibleSuppliers) || !eligibleSuppliers.length) return true;
  const normEligible = eligibleSuppliers.map((s) => normalizePersian(s)).filter(Boolean);
  if (!normEligible.length) return true;
  const sups = parseSuppliersList(order.sups, order.supplier).map((s) => normalizePersian(s));
  if (!sups.length) return false;
  return sups.some((s) => normEligible.some((e) => s.includes(e) || e.includes(s)));
}

/**
 * امتیازدهی دقیق یک جفت (سفارش، مرسوله پستی) دقیقاً مطابق معیار مرحله ۵:
 * - فقط تأمین‌کننده مشمول (پیش‌فرض شامل «همراه چرم»)
 * - فاصله ارسال از -۲ تا ۴۵ روز
 * - امتیازها:
 *   ۱) نام کامل + شهر = ۱۰۰ (shipped)
 *   ۲) شهر + شباهت ≥ ۸۵٪ = ۹۰ (shipped)
 *   ۳) نام کامل + شهر نامعلوم تا ۱۴ روز = ۸۰ (چندکلمه‌ای) یا ۷۰ (تک‌کلمه‌ای) (shipped)
 *   ۴) نام کامل با اختلاف شهر = ۵۰ (suspicious)
 *   ۵) شباهت ≥ ۷۵٪ + شهر = ۶۰ (suspicious)
 *   ۶) بخشی از نام + شهر تا ۲۱ روز = ۴۰ (suspicious)
 */
export function scoreOne(order, parcel, { eligibleSuppliers = ['همراه چرم'] } = {}) {
  if (!order || !parcel) return null;
  if (isOrderArchived(order)) return null;
  if (!isSupplierEligible(order, eligibleSuppliers)) return null;

  const delay = daysBetweenJalali(order.date, parcel.date);
  if (!Number.isFinite(delay) || delay < -2 || delay > 45) return null;

  const oName = normalizePersian(order.customerName || order.name || '');
  const pName = normalizePersian(parcel.receiver || parcel.name || '');
  if (!oName || !pName) return null;

  const oCity = normalizePersian(detectCityFromAddress(order.address, order.city));
  const pCity = normalizePersian(parcel.city || '');
  const cityUnknown = !oCity || !pCity;
  const cityMatch = !cityUnknown && (oCity === pCity || oCity.includes(pCity) || pCity.includes(oCity));
  const cityMismatch = !cityUnknown && !cityMatch;

  const exactName = oName === pName;
  const sim = nameSimilarityPct(oName, pName);
  const oWords = oName.split(' ').filter((w) => w.length >= 2);
  const pWords = pName.split(' ').filter((w) => w.length >= 2);
  const isMultiWord = oWords.length >= 2;
  const hasPartialOverlap =
    oWords.length > 0 &&
    pWords.length > 0 &&
    (oWords.some((w) => pWords.includes(w)) || oName.includes(pName) || pName.includes(oName));

  // ۱. نام کامل + شهر = ۱۰۰ (shipped)
  if (exactName && cityMatch) {
    return { score: 100, status: 'shipped', delay, reason: 'نام کامل و شهر مطابق (۱۰۰)' };
  }
  // ۲. شهر + شباهت ≥ ۸۵٪ = ۹۰ (shipped)
  if (cityMatch && sim >= 85) {
    return { score: 90, status: 'shipped', delay, reason: `شهر مطابق و شباهت نام ${sim}٪ (۹۰)` };
  }
  // ۳. نام کامل + شهر نامعلوم تا ۱۴ روز = ۸۰ (یا ۷۰ تک‌کلمه) (shipped)
  if (exactName && cityUnknown && delay <= 14) {
    const sc = isMultiWord ? 80 : 70;
    return {
      score: sc,
      status: 'shipped',
      delay,
      reason: isMultiWord
        ? 'نام کامل (چندکلمه‌ای) با شهر نامعلوم تا ۱۴ روز (۸۰)'
        : 'نام کامل تک‌کلمه‌ای با شهر نامعلوم تا ۱۴ روز (۷۰)',
    };
  }
  // ۴. شباهت ≥ ۷۵٪ + شهر = ۶۰ (suspicious)
  if (cityMatch && sim >= 75) {
    return { score: 60, status: 'suspicious', delay, reason: `مشکوک: شهر مطابق و شباهت نام ${sim}٪` };
  }
  // ۵. نام کامل با اختلاف شهر = ۵۰ (suspicious)
  if (exactName && cityMismatch) {
    return { score: 50, status: 'suspicious', delay, reason: 'مشکوک: نام کامل با اختلاف شهر (۵۰)' };
  }
  // ۶. بخشی از نام + شهر تا ۲۱ روز = ۴۰ (suspicious)
  if (cityMatch && hasPartialOverlap && delay <= 21) {
    return { score: 40, status: 'suspicious', delay, reason: 'مشکوک: بخشی از نام و شهر مطابق تا ۲۱ روز (۴۰)' };
  }

  return null;
}

/**
 * تطبیق سراسری مرسوله‌ها با سفارش‌ها (قید اکید: هر بارکد حداکثر به یک سفارش، هر سفارش حداکثر یک بارکد)
 * سفارش‌های قدیمی ارسال‌نشده و مشکوک دوباره بررسی می‌شوند.
 */
export function matchAll(orders = [], parcels = [], { eligibleSuppliers = ['همراه چرم'] } = {}) {
  const usedBarcodes = new Set();
  const lockedOrderIds = new Set();

  // بارکدهایی که قبلاً روی سفارش‌های ارسال‌شده قطعی هستند را رزرو نگه دار
  for (const o of orders) {
    if (isOrderArchived(o)) continue;
    const bc = cleanText(o.parcel?.barcode || o.barcode, 40);
    if (bc && getShipStatus(o) === 'shipped') {
      usedBarcodes.add(bc);
      lockedOrderIds.add(o.id);
    }
  }

  const candidateOrders = orders.filter(
    (o) => !isOrderArchived(o) && !lockedOrderIds.has(o.id) && getShipStatus(o) !== 'hist'
  );
  const candidateParcels = parcels.filter((p) => {
    const bc = cleanText(p?.barcode, 40);
    return bc && !usedBarcodes.has(bc);
  });

  const pairs = [];
  for (const order of candidateOrders) {
    for (const parcel of candidateParcels) {
      const scored = scoreOne(order, parcel, { eligibleSuppliers });
      if (scored) {
        pairs.push({
          orderId: order.id,
          parcelId: parcel.id || parcel.barcode,
          barcode: cleanText(parcel.barcode, 40),
          parcel,
          ...scored,
        });
      }
    }
  }

  // اولویت: امتیاز بالاتر، سپس فاصله روز کمتر
  pairs.sort((a, b) => b.score - a.score || Math.abs(a.delay) - Math.abs(b.delay));

  const assignedOrders = new Set();
  const assignedBarcodes = new Set();
  const matches = [];

  for (const pair of pairs) {
    if (assignedOrders.has(pair.orderId) || assignedBarcodes.has(pair.barcode)) continue;
    assignedOrders.add(pair.orderId);
    assignedBarcodes.add(pair.barcode);
    matches.push(pair);
  }

  return matches;
}

/**
 * اعمال نتیجه تطبیق (applyMatch) روی آرایه سفارش‌ها و متادیتا
 */
export function applyMatch(orders = [], matches = [], { updateMeta = true } = {}) {
  const byOrderId = new Map(matches.map((m) => [m.orderId, m]));
  let appliedCount = 0;

  for (const o of orders) {
    const m = byOrderId.get(o.id);
    if (!m) continue;
    o.shipStatus = m.status;
    o.status = m.status === 'shipped' ? 'shipped' : o.status === 'pending' ? 'pending' : o.status;
    o.match_reason = m.reason;
    o.delay = m.delay;
    o.barcode = m.barcode;
    o.parcel = {
      receiver: m.parcel.receiver || m.parcel.name || o.customerName,
      city: m.parcel.city || o.city || '',
      date: m.parcel.date || toJalaliISO(),
      barcode: m.barcode,
    };
    o.updatedAt = Date.now();
    if (updateMeta && m.status === 'shipped') {
      ordersMetaRepo.setOm(o.id, { ws: 'sent' });
    }
    appliedCount += 1;
  }

  return appliedCount;
}

/**
 * سفارشِ تازه‌ثبت‌شده (حتی دیر) را با بارکدهای بدون‌سفارشِ ذخیره‌شده از رسیدهای قبلی تطبیق بده.
 * state: حالت قابل‌تغییر داخل store.update. خروجی: تعداد تطبیق (۰ یا ۱).
 */
export function lateMatchOrder(state, order, { eligibleSuppliers = ['همراه چرم'] } = {}) {
  if (!order || !Array.isArray(state?.parcels)) return 0;
  const usedBarcodes = new Set((state.orders || []).map((o) => cleanText(o.parcel?.barcode || o.barcode, 40)).filter(Boolean));
  const free = state.parcels.filter((p) => !p.orderId && p.barcode && !usedBarcodes.has(cleanText(p.barcode, 40)));
  if (!free.length) return 0;
  const matches = matchAll([order], free, { eligibleSuppliers });
  if (!matches.length) return 0;
  const n = applyMatch([order], matches);
  for (const m of matches) {
    const prc = state.parcels.find((p) => p.barcode === m.barcode);
    if (prc) prc.orderId = order.id;
  }
  return n;
}

/* ============================================================================
 * ۴. ابزار انتقال کامل داده از فایل پشتیبان اپ مرجع (مرحله ۱۰ — نسخه کامل)
 * ============================================================================ */

const KNOWN_TRANSFER_TOP_KEYS = new Set([
  'amountsInRial',
  'orders',
  'hc_extra',
  'extra',
  'ships',
  'hc_ships',
  'parcels',
  'om',
  'hc_om',
  'notes',
  'hc_notes',
  'flags',
  'hc_flags',
  'pk',
  'hc_pk',
  'codes',
  'hc_codes',
  'calls',
  'crmData',
  'unmapped',
  'main',
  'publicPart',
  'privatePart',
  'meta',
  'version',
  'schemaVersion',
  'exportedAt',
  'generatedAt',
  'createdAt',
  'source',
  'stats',
  'summary',
]);

const OM_RIAL_MONEY_FIELDS = Object.freeze(['dep', 'returnAmount', 'newPrice', 'orderCost']);

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function stableHash(input) {
  const s = String(input || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function stableFingerprint(value) {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableFingerprint).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableFingerprint(value[k])}`).join(',')}}`;
}

function parseNumericField(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: 0, provided: false };
  }
  const cleaned = toLatinDigits(String(raw)).replace(/[,٬\s]/g, '');
  if (!cleaned) return { ok: true, value: 0, provided: false };
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return { ok: false, value: 0, provided: true };
  return { ok: true, value: n, provided: true };
}

function convertOmEntryIfRial(entry, isRial) {
  if (!entry || typeof entry !== 'object') return {};
  const copy = { ...entry };
  if (isRial) {
    for (const field of OM_RIAL_MONEY_FIELDS) {
      if (copy[field] !== undefined && copy[field] !== '' && copy[field] !== null) {
        const parsed = parseNumericField(copy[field]);
        if (parsed.ok && parsed.provided) {
          copy[field] = Math.round(parsed.value / 10);
        }
      }
    }
  }
  return copy;
}

function normalizeJalaliDateLoose(raw, fallback = '') {
  const s = toLatinDigits(String(raw || '')).trim().replace(/-/g, '/');
  if (!s) return fallback;
  const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return s;
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

function buildOrderDedupeKey(date, phoneRaw, customerName, product, amountToman) {
  const canon = toCanonicalPhone(phoneRaw);
  const normProd = normalizePersian(product || '');
  if (canon) {
    return `${date}|${canon}|${normProd}|${amountToman}`;
  }
  const rawDigits = toLatinDigits(String(phoneRaw || '')).replace(/\D/g, '');
  return `${date}|${rawDigits}|${normalizePersian(customerName || '')}|${normProd}|${amountToman}`;
}

function buildCallDedupeKey(call) {
  if (!call || typeof call !== 'object') return '';
  const canon = toCanonicalPhone(call.phone);
  const rawDigits = toLatinDigits(String(call.phone || '')).replace(/\D/g, '');
  const phoneKey = canon || rawDigits;
  const date = normalizeJalaliDateLoose(call.date, '');
  const time = toLatinDigits(String(call.time || '')).trim();
  const dir = call.direction === 'inbound' ? 'inbound' : 'outbound';
  const topic = normalizePersian(call.topic || '');
  const summary = normalizePersian(call.summary || '').slice(0, 48);
  return `${date}|${time}|${phoneKey}|${dir}|${topic}|${summary}`;
}

export function countLegacyArchiveItems(archive) {
  const buckets = archive?.buckets;
  if (!buckets || typeof buckets !== 'object') return 0;
  let total = 0;
  for (const val of Object.values(buckets)) {
    if (Array.isArray(val)) total += val.length;
    else if (val && typeof val === 'object') total += Object.keys(val).length;
    else if (val !== undefined && val !== null) total += 1;
  }
  return total;
}

function extractTemplatesFromUnmapped(rawTpl) {
  const out = [];
  if (Array.isArray(rawTpl)) {
    for (const item of rawTpl) {
      if (!item || typeof item !== 'object') continue;
      const title = cleanText(item.title || item.name || item.label || '', 120);
      const body = cleanText(item.body || item.text || item.content || item.msg || '', 1200);
      if (!title || !body) continue;
      out.push({
        id: cleanText(item.id || '', 80) || `tpl_mig_${stableHash(`${normalizePersian(title)}|${normalizePersian(body)}`)}`,
        title,
        body,
      });
    }
  } else if (rawTpl && typeof rawTpl === 'object') {
    for (const [k, v] of Object.entries(rawTpl)) {
      if (typeof v === 'string' && v.trim()) {
        const title = cleanText(k, 120);
        const body = cleanText(v, 1200);
        out.push({
          id: `tpl_mig_${stableHash(`${normalizePersian(title)}|${normalizePersian(body)}`)}`,
          title,
          body,
        });
      } else if (v && typeof v === 'object') {
        const title = cleanText(v.title || v.name || k, 120);
        const body = cleanText(v.body || v.text || v.content || v.msg || '', 1200);
        if (!title || !body) continue;
        out.push({
          id: cleanText(v.id || '', 80) || `tpl_mig_${stableHash(`${normalizePersian(title)}|${normalizePersian(body)}`)}`,
          title,
          body,
        });
      }
    }
  }
  return out;
}

function captureCategoryCounts(appState, crmDataSnap) {
  const s = appState || {};
  const c = crmDataSnap || {};
  return {
    orders: Array.isArray(s.orders) ? s.orders.length : 0,
    customers: Array.isArray(s.customers) ? s.customers.length : 0,
    ships: Array.isArray(s.parcels) ? s.parcels.length : 0,
    calls: Array.isArray(s.calls) ? s.calls.length : 0,
    crm: c.crm && typeof c.crm === 'object' ? Object.keys(c.crm).length : 0,
    cx: c.cx && typeof c.cx === 'object' ? Object.keys(c.cx).length : 0,
    cd: c.cd && typeof c.cd === 'object' ? Object.keys(c.cd).length : 0,
    rem: Array.isArray(c.rem) ? c.rem.length : 0,
    om: c.om && typeof c.om === 'object' ? Object.keys(c.om).length : 0,
    codes: c.codes?.customers && typeof c.codes.customers === 'object' ? Object.keys(c.codes.customers).length : 0,
    pbxCalls: Array.isArray(c.pbxCalls) ? c.pbxCalls.length : 0,
    templates: Array.isArray(s.templates) ? s.templates.length : 0,
    legacyArchive: countLegacyArchiveItems(s.legacyArchive),
  };
}

function parseLegacyBackupRoot(rawJsonOrObj) {
  const parsed =
    typeof rawJsonOrObj === 'string'
      ? safeJsonParse(rawJsonOrObj, null)
      : rawJsonOrObj && typeof rawJsonOrObj === 'object'
        ? rawJsonOrObj
        : null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('فایل JSON پشتیبان مرجع معتبر نیست.');
  }

  const rawOrdersCandidate =
    parsed.orders ??
    parsed.hc_extra ??
    parsed.extra ??
    parsed.main?.orders ??
    parsed.publicPart?.orders;
  if (rawOrdersCandidate !== undefined && !Array.isArray(rawOrdersCandidate)) {
    throw new Error('آرایه سفارش‌ها در فایل پشتیبان مرجع معتبر نیست.');
  }
  const hasAnyKnownSection =
    Array.isArray(rawOrdersCandidate) ||
    Array.isArray(parsed.ships || parsed.hc_ships || parsed.main?.ships || parsed.parcels) ||
    Array.isArray(parsed.calls || parsed.privatePart?.calls) ||
    (parsed.crmData && typeof parsed.crmData === 'object') ||
    (parsed.unmapped && typeof parsed.unmapped === 'object');

  if (!hasAnyKnownSection) {
    throw new Error('آرایه سفارش‌ها یا بخش‌های قابل‌انتقال در فایل پشتیبان مرجع یافت نشد.');
  }

  const rawOrders = Array.isArray(rawOrdersCandidate) ? rawOrdersCandidate : [];
  const rawShipsCandidate = parsed.ships ?? parsed.hc_ships ?? parsed.main?.ships ?? parsed.parcels ?? [];
  const rawShips = Array.isArray(rawShipsCandidate) ? rawShipsCandidate : [];
  const rawCallsCandidate = parsed.calls ?? parsed.privatePart?.calls ?? [];
  const rawCalls = Array.isArray(rawCallsCandidate) ? rawCallsCandidate : [];
  const rawOm = parsed.om || parsed.hc_om || parsed.main?.om || {};
  const rawNotes = parsed.notes || parsed.hc_notes || parsed.main?.notes || {};
  const rawFlags = parsed.flags || parsed.hc_flags || parsed.main?.flags || {};
  const rawPk = parsed.pk || parsed.hc_pk || parsed.main?.pk || {};
  const rawCodes = parsed.codes || parsed.hc_codes || parsed.main?.codes || {};
  const rawCrmData = parsed.crmData && typeof parsed.crmData === 'object' ? parsed.crmData : null;

  // جمع‌آوری unmapped به‌علاوه هر کلید ناشناخته سطح اول تا هیچ داده‌ای دور ریخته نشود
  const rawUnmapped = {};
  if (parsed.unmapped && typeof parsed.unmapped === 'object' && !Array.isArray(parsed.unmapped)) {
    Object.assign(rawUnmapped, parsed.unmapped);
  } else if (Array.isArray(parsed.unmapped)) {
    rawUnmapped.items = parsed.unmapped;
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (KNOWN_TRANSFER_TOP_KEYS.has(k) || v === undefined || v === null) continue;
    if (!(k in rawUnmapped)) rawUnmapped[k] = v;
  }

  return {
    parsed,
    fileIsRial: parsed.amountsInRial === true,
    fileIsExplicitToman: parsed.amountsInRial === false,
    rawOrders,
    rawShips,
    rawCalls,
    rawOm: rawOm && typeof rawOm === 'object' ? rawOm : {},
    rawNotes: rawNotes && typeof rawNotes === 'object' ? rawNotes : {},
    rawFlags: rawFlags && typeof rawFlags === 'object' ? rawFlags : {},
    rawPk: rawPk && typeof rawPk === 'object' ? rawPk : {},
    rawCodes: rawCodes && typeof rawCodes === 'object' ? rawCodes : {},
    rawCrmData,
    rawUnmapped,
  };
}

function createMigrationAnalyzer(rawJsonOrObj, currentState, options = {}) {
  const root = parseLegacyBackupRoot(rawJsonOrObj);
  const existingState = currentState || {};
  const existingCrm = options.crmData || crmRepo.getData() || {};
  const rejected = [];
  const notImported = [];

  const pushNotImported = ({
    category,
    categoryLabel,
    kind = 'rejected',
    index = -1,
    id = '',
    customerName = '',
    date = '',
    amount = null,
    phone = '',
    reason = '',
  }) => {
    const idStr = id ? String(id) : '';
    const nameStr = customerName ? String(customerName) : '';
    const ref = idStr || nameStr || (index >= 0 ? `ردیف ${index + 1}` : '—');
    const entry = {
      category,
      categoryLabel,
      kind,
      index,
      id: idStr,
      ref,
      customerName: nameStr,
      date: date ? String(date) : '',
      amount: amount !== null && amount !== undefined && Number.isFinite(Number(amount)) ? Number(amount) : null,
      phone: phone ? String(phone) : '',
      reason,
    };
    notImported.push(entry);
    if (kind === 'rejected') {
      rejected.push(entry);
    }
  };

  const pushRejected = (category, categoryLabel, index, id, reason, meta = {}) => {
    pushNotImported({
      category,
      categoryLabel,
      kind: 'rejected',
      index,
      id,
      customerName: meta.customerName || '',
      date: meta.date || '',
      amount: meta.amount ?? null,
      phone: meta.phone || '',
      reason,
    });
  };

  // ۱) آماده‌سازی تکراری‌یاب سفارش‌ها:
  // قانون قطعی: سفارش فقط وقتی تکراری (رد/عدم ورود) محسوب می‌شود که id قدیمی آن یکسان باشد.
  // اگر محتوا (تاریخ + شماره + محصول + مبلغ) یکسان ولی id متفاوت بود، سفارش وارد می‌شود و برچسب «احتمال تکراری» می‌خورد.
  const existingOrderIds = new Set((existingState.orders || []).map((o) => o?.id).filter(Boolean));
  const existingContentKeys = new Set();
  for (const o of existingState.orders || []) {
    if (!o || typeof o !== 'object') continue;
    const d = normalizeJalaliDateLoose(o.date, '');
    existingContentKeys.add(buildOrderDedupeKey(d, o.phone, o.customerName || o.name, o.product, orderAmountToman(o)));
  }
  const missingIdContentOccurrences = new Map();

  const normalizedTopOm = {};
  for (const [oid, entry] of Object.entries(root.rawOm)) {
    if (!oid || !entry || typeof entry !== 'object') continue;
    normalizedTopOm[oid] = convertOmEntryIfRial(entry, root.fileIsRial);
  }

  const ordersStats = {
    inFile: root.rawOrders.length,
    newCount: 0,
    duplicateCount: 0,
    rejectedCount: 0,
    suspectDuplicateCount: 0,
  };
  const normalizedOrders = [];
  const statusMap = {
    shipped: 'shipped',
    suspicious: 'pending',
    unshipped: 'pending',
    hist: 'delivered',
  };

  const processOrderItem = (item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      ordersStats.rejectedCount += 1;
      pushRejected('orders', 'سفارش‌ها', idx, '', 'ساختار رکورد سفارش نامعتبر است.');
      return;
    }

    const rawName = cleanText(item.name || item.customerName || '', 80);
    const rawPhoneStr = cleanText(item.phone || '', 30);
    const rawProd = cleanText(item.product || '', 140);
    const rawId = cleanText(item.id || '', 120);
    const rawDate = normalizeJalaliDateLoose(item.date, '');

    const amtCheck = parseNumericField(item.amount);
    if (!rawName && !rawPhoneStr && !rawProd && !amtCheck.provided) {
      ordersStats.rejectedCount += 1;
      pushRejected('orders', 'سفارش‌ها', idx, rawId, 'اطلاعات اصلی سفارش (نام مشتری، تلفن، محصول و مبلغ) خالی است.', {
        customerName: rawName,
        date: rawDate,
        amount: null,
        phone: rawPhoneStr,
      });
      return;
    }

    if (!amtCheck.ok || amtCheck.value < 0) {
      ordersStats.rejectedCount += 1;
      pushRejected('orders', 'سفارش‌ها', idx, rawId || rawName, 'مبلغ سفارش نامعتبر یا منفی است.', {
        customerName: rawName,
        date: rawDate,
        amount: amtCheck.ok ? amtCheck.value : null,
        phone: rawPhoneStr,
      });
      return;
    }

    const isRial =
      root.fileIsRial ||
      item.unit === 'rial' ||
      (!root.fileIsExplicitToman && item.oc !== undefined && item.amountRial === undefined);

    const amountToman = isRial ? Math.round(amtCheck.value / 10) : Math.round(amtCheck.value);
    const amountRial = isRial ? Math.round(amtCheck.value) : amountToman * 10;

    const omRaw = (rawId && root.rawOm[rawId]) || {};
    const depRaw =
      item.dep !== undefined && item.dep !== null && item.dep !== ''
        ? item.dep
        : item.deposit !== undefined && item.deposit !== null && item.deposit !== ''
          ? item.deposit
          : omRaw.dep;
    const depCheck = parseNumericField(depRaw);
    if (!depCheck.ok || depCheck.value < 0) {
      ordersStats.rejectedCount += 1;
      pushRejected('orders', 'سفارش‌ها', idx, rawId || rawName, 'مبلغ بیعانه (dep) نامعتبر یا منفی است.', {
        customerName: rawName,
        date: rawDate,
        amount: amountToman,
        phone: rawPhoneStr,
      });
      return;
    }

    const depositToman = isRial ? Math.round(depCheck.value / 10) : Math.round(depCheck.value);

    const date = rawDate || toJalaliISO();
    const canonPhone = toCanonicalPhone(rawPhoneStr);
    const displayPhone = canonPhone ? formatDisplayPhone(canonPhone) : rawPhoneStr;
    const product = rawProd || 'محصول چرمی';
    const customerName = rawName || 'مشتری';
    const contentKey = buildOrderDedupeKey(date, rawPhoneStr, customerName, product, amountToman);

    let id = rawId;
    if (!id) {
      const baseSig = `${item.oc || ''}|${contentKey}`;
      const occ = (missingIdContentOccurrences.get(baseSig) || 0) + 1;
      missingIdContentOccurrences.set(baseSig, occ);
      id = `ord_mig_${stableHash(baseSig)}_${occ}`;
    }

    // تکراری واقعی: فقط در صورت یکسان بودن شناسه قدیمی (id)
    if (existingOrderIds.has(id)) {
      ordersStats.duplicateCount += 1;
      pushNotImported({
        category: 'orders',
        categoryLabel: 'سفارش‌ها',
        kind: 'duplicate',
        index: idx,
        id,
        customerName,
        date,
        amount: amountToman,
        phone: displayPhone,
        reason: 'تکراری (شناسه id سفارش قبلاً در برنامه یا همین فایل ثبت شده است)',
      });
      return;
    }

    // اگر محتوا مشابه ولی id متفاوت بود: سفارش را حتماً وارد کن و فقط برچسب «احتمال تکراری» بزن
    const isSuspectDuplicate = existingContentKeys.has(contentKey);
    const mergedTags = Array.isArray(item.tags) ? [...item.tags] : [];
    if (isSuspectDuplicate) {
      ordersStats.suspectDuplicateCount += 1;
      if (!mergedTags.includes('احتمال تکراری')) {
        mergedTags.push('احتمال تکراری');
      }
    }

    existingOrderIds.add(id);
    existingContentKeys.add(contentKey);
    ordersStats.newCount += 1;

    const sups = parseSuppliersList(item.sups, item.supplier);
    const omItem = normalizedTopOm[id] || {};
    const preservedOc = Number(item.oc || root.rawCodes?.orderCodes?.[id] || root.rawCodes?.o?.[id] || item.code) || 0;
    const preservedCc = Number(item.cc || item.customerCode || 0) || 0;

    normalizedOrders.push({
      id,
      code: preservedOc,
      oc: preservedOc,
      cc: preservedCc,
      customerCode: preservedCc,
      date,
      customerName,
      phone: displayPhone,
      city: detectCityFromAddress(item.address, item.city),
      address: cleanText(item.address || '', 240),
      postal_code: toLatinDigits(item.postal_code || item.postalCode || '').replace(/\D/g, ''),
      product,
      color: cleanText(item.color || '', 40),
      size: cleanText(item.size || '', 24),
      amount: amountToman,
      amountRial,
      deposit: depositToman,
      paymentMethod: item.pay || item.paymentMethod || 'card',
      seller: normalizeSellerCode(item.seller),
      supplier: sups[0] || 'نامشخص',
      sups,
      status: omItem.ws === 'cancelled' ? 'cancelled' : statusMap[item.status] || item.status || 'pending',
      shipStatus: SHIP_STATUSES[item.status] ? item.status : item.parcel?.barcode ? 'shipped' : 'unshipped',
      match_reason: cleanText(item.match_reason || '', 120),
      parcel: item.parcel || null,
      barcode: cleanText(item.parcel?.barcode || item.barcode || '', 30),
      delay: item.delay ?? null,
      tags: mergedTags,
      src: item.src || 'legacy-migration',
      link_id: item.link_id || '',
      barcodeNotified: Boolean(item.barcodeNotified),
      flagged: Boolean(root.rawFlags[id] || item.flagged),
      archived: Boolean(omItem.del || item.archived),
      notes: cleanText(item.notes || root.rawNotes[id]?.t || '', 400),
      createdAt: item.createdAt || Date.now(),
      updatedAt: Date.now(),
    });
  };

  // ۲) مرسوله‌ها (ships)
  const existingBarcodes = new Set(
    (existingState.parcels || [])
      .map((p) => toLatinDigits(p?.barcode || '').replace(/\D/g, ''))
      .filter(Boolean)
  );
  const shipsStats = { inFile: root.rawShips.length, newCount: 0, duplicateCount: 0, rejectedCount: 0 };
  const normalizedShips = [];

  const processShipItem = (sh, idx) => {
    if (!sh || typeof sh !== 'object' || Array.isArray(sh)) {
      shipsStats.rejectedCount += 1;
      pushRejected('ships', 'مرسوله‌ها', idx, '', 'ساختار رکورد مرسوله نامعتبر است.');
      return;
    }
    const bc = toLatinDigits(sh.barcode || '').replace(/\D/g, '');
    if (!bc) {
      shipsStats.rejectedCount += 1;
      pushRejected('ships', 'مرسوله‌ها', idx, sh.id || '', 'کد رهگیری (بارکد) مرسوله خالی یا فاقد رقم است.', {
        customerName: cleanText(sh.receiver || sh.name || '', 80),
        date: normalizeJalaliDateLoose(sh.date, ''),
      });
      return;
    }
    if (existingBarcodes.has(bc)) {
      shipsStats.duplicateCount += 1;
      pushNotImported({
        category: 'ships',
        categoryLabel: 'مرسوله‌ها',
        kind: 'duplicate',
        index: idx,
        id: sh.id || bc,
        customerName: cleanText(sh.receiver || sh.name || '', 80),
        date: normalizeJalaliDateLoose(sh.date, ''),
        reason: `تکراری (بارکد ${bc} قبلاً ثبت شده است)`,
      });
      return;
    }
    existingBarcodes.add(bc);
    shipsStats.newCount += 1;
    normalizedShips.push({
      id: cleanText(sh.id || '', 100) || `prc_mig_${stableHash(bc)}`,
      date: normalizeJalaliDateLoose(sh.date, toJalaliISO()),
      name: cleanText(sh.receiver || sh.name || 'نامشخص', 80),
      city: cleanText(sh.city || '', 40),
      barcode: bc,
      orderId: cleanText(sh.orderId || '', 100),
      source: 'legacy-migration',
    });
  };

  // ۳) تماس‌های پیگیری (calls)
  const existingCallIds = new Set((existingState.calls || []).map((c) => c?.id).filter(Boolean));
  const existingCallKeys = new Set(
    (existingState.calls || []).map((c) => buildCallDedupeKey(c)).filter(Boolean)
  );
  const callsStats = { inFile: root.rawCalls.length, newCount: 0, duplicateCount: 0, rejectedCount: 0 };
  const normalizedCalls = [];

  const processCallItem = (cl, idx) => {
    if (!cl || typeof cl !== 'object' || Array.isArray(cl)) {
      callsStats.rejectedCount += 1;
      pushRejected('calls', 'تماس‌ها', idx, '', 'ساختار رکورد تماس نامعتبر است.');
      return;
    }
    const rawId = cleanText(cl.id || '', 120);
    const rawPhoneStr = cleanText(cl.phone || '', 30);
    const customerName = cleanText(cl.customerName || cl.name || '', 80);
    const summary = cleanText(cl.summary || '', 1000);
    if (!rawId && !rawPhoneStr && !customerName && !summary) {
      callsStats.rejectedCount += 1;
      pushRejected('calls', 'تماس‌ها', idx, '', 'اطلاعات تماس (شناسه، تلفن، نام مشتری و خلاصه) خالی است.');
      return;
    }

    const canonPhone = toCanonicalPhone(rawPhoneStr);
    const displayPhone = canonPhone ? formatDisplayPhone(canonPhone) : rawPhoneStr;
    const date = normalizeJalaliDateLoose(cl.date, toJalaliISO());
    const time = cleanText(toLatinDigits(cl.time || '').trim(), 16);
    const direction = cl.direction === 'inbound' ? 'inbound' : 'outbound';
    const result = cleanText(cl.result || '', 80);
    const topic = cleanText(cl.topic || 'سایر', 100);
    const missed =
      typeof cl.missed === 'boolean'
        ? cl.missed
        : result === 'بی‌پاسخ' || result === 'عدم پاسخ';

    const candidate = {
      id: rawId,
      date,
      time,
      ts: Number.isFinite(Number(cl.ts)) ? Number(cl.ts) : 0,
      operator: cleanText(cl.operator || 'نامشخص', 60),
      customerName,
      phone: displayPhone,
      topic,
      result,
      direction,
      missed,
      durationSec: Number.isFinite(Number(cl.durationSec)) ? Math.max(0, Math.round(Number(cl.durationSec))) : 0,
      summary,
      product: cleanText(cl.product || '', 160),
      followUpDate: normalizeJalaliDateLoose(cl.followUpDate, ''),
      followUpDone: Boolean(cl.followUpDone),
      ...(cl.legacy !== undefined ? { legacy: cl.legacy } : {}),
      src: cl.src || 'legacy-migration',
    };

    const ck = buildCallDedupeKey(candidate);
    if (!candidate.id) {
      candidate.id = `call_mig_${stableHash(ck)}`;
    }
    if (existingCallIds.has(candidate.id) || (ck && existingCallKeys.has(ck))) {
      callsStats.duplicateCount += 1;
      pushNotImported({
        category: 'calls',
        categoryLabel: 'تماس‌ها',
        kind: 'duplicate',
        index: idx,
        id: candidate.id,
        customerName: candidate.customerName,
        date: candidate.date,
        phone: candidate.phone,
        reason: existingCallIds.has(candidate.id)
          ? 'تکراری (شناسه تماس قبلاً ثبت شده است)'
          : 'تکراری (تماس مشابه در همین تاریخ/ساعت و شماره قبلاً ثبت شده است)',
      });
      return;
    }

    existingCallIds.add(candidate.id);
    if (ck) existingCallKeys.add(ck);
    callsStats.newCount += 1;
    normalizedCalls.push(candidate);
  };

  // ۴) داده‌های CRM (crm, rem, cx, om, cd, codes, pbxCalls)
  const crmParts = {
    crm: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    rem: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    cx: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    om: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    cd: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    codes: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
    pbxCalls: { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 },
  };
  const normalizedCrmData = {
    crm: {},
    rem: [],
    cx: {},
    om: {},
    cd: {},
    codes: { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 },
    pbxCalls: [],
  };

  const existingCrmMap = (bucket) => {
    const map = new Map();
    for (const [k, v] of Object.entries(bucket || {})) {
      const ck = toCanonicalPhone(k) || k;
      if (ck) map.set(ck, v);
    }
    return map;
  };
  const curCrmBirthdays = existingCrmMap(existingCrm.crm);
  const curCrmCx = existingCrmMap(existingCrm.cx);
  const curCrmCd = existingCrmMap(existingCrm.cd);
  const curCrmOm = existingCrm.om && typeof existingCrm.om === 'object' ? existingCrm.om : {};
  const curCrmCustCodes = existingCrmMap(existingCrm.codes?.customers);
  const curCrmOrdCodes = existingCrm.codes?.orders && typeof existingCrm.codes.orders === 'object' ? existingCrm.codes.orders : {};
  const usedCrmCustCodes = new Set(Object.values(existingCrm.codes?.customers || {}).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1001));
  const curRemIds = new Set((existingCrm.rem || []).map((r) => r?.id).filter(Boolean));
  const curRemKeys = new Set((existingCrm.rem || []).map((r) => reminderCompositeKey(r)).filter(Boolean));
  const curPbxIds = new Set((existingCrm.pbxCalls || []).map((c) => c?.id).filter(Boolean));
  const curPbxKeys = new Set((existingCrm.pbxCalls || []).map((c) => pbxCallCompositeKey(c)).filter(Boolean));

  const seenCrmBirthdays = new Set();
  const seenCrmCx = new Set();
  const seenCrmCd = new Set();
  const seenCrmOm = new Set();
  const seenCrmCustCodes = new Set();
  const seenCrmOrdCodes = new Set();

  const crmEntries = {
    crm: root.rawCrmData?.crm && typeof root.rawCrmData.crm === 'object' ? Object.entries(root.rawCrmData.crm) : [],
    rem: Array.isArray(root.rawCrmData?.rem) ? root.rawCrmData.rem : [],
    cx: root.rawCrmData?.cx && typeof root.rawCrmData.cx === 'object' ? Object.entries(root.rawCrmData.cx) : [],
    om: root.rawCrmData?.om && typeof root.rawCrmData.om === 'object' ? Object.entries(root.rawCrmData.om) : [],
    cd: root.rawCrmData?.cd && typeof root.rawCrmData.cd === 'object' ? Object.entries(root.rawCrmData.cd) : [],
    codesCust:
      root.rawCrmData?.codes && typeof root.rawCrmData.codes === 'object'
        ? Object.entries(root.rawCrmData.codes.customers || root.rawCrmData.codes.c || {})
        : [],
    codesOrd:
      root.rawCrmData?.codes && typeof root.rawCrmData.codes === 'object'
        ? Object.entries(root.rawCrmData.codes.orders || root.rawCrmData.codes.o || {})
        : [],
    pbxCalls: Array.isArray(root.rawCrmData?.pbxCalls) ? root.rawCrmData.pbxCalls : [],
  };

  crmParts.crm.inFile = crmEntries.crm.length;
  crmParts.rem.inFile = crmEntries.rem.length;
  crmParts.cx.inFile = crmEntries.cx.length;
  crmParts.om.inFile = crmEntries.om.length;
  crmParts.cd.inFile = crmEntries.cd.length;
  crmParts.codes.inFile = crmEntries.codesCust.length + crmEntries.codesOrd.length;
  crmParts.pbxCalls.inFile = crmEntries.pbxCalls.length;

  if (root.rawCrmData?.codes) {
    normalizedCrmData.codes.nextCustomerCode = Math.max(
      1001,
      Number(root.rawCrmData.codes.nextCustomerCode || root.rawCrmData.codes.nc) || 1001
    );
    normalizedCrmData.codes.nextOrderCode = Math.max(
      1001,
      Number(root.rawCrmData.codes.nextOrderCode || root.rawCrmData.codes.no) || 1001
    );
  }

  const processCrmBirthday = ([rawKey, val], idx) => {
    const canon = toCanonicalPhone(rawKey);
    if (!canon) {
      crmParts.crm.rejectedCount += 1;
      pushRejected('crmData.crm', 'CRM (تولدها)', idx, rawKey, 'شماره موبایل در دفترچه تولد CRM معتبر نیست.');
      return;
    }
    let normalizedVal = null;
    if (typeof val === 'string') {
      const bp = parseBirthdayInput(val);
      if (bp.mmdd) normalizedVal = { mmdd: bp.mmdd, full: bp.full };
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      const rawBday = val.full || val.mmdd || val.bday || val.birthday || val.bd || '';
      const bp = parseBirthdayInput(
        val.birthYear && rawBday && !String(rawBday).match(/^\d{4}/) ? `${val.birthYear}/${rawBday}` : rawBday
      );
      normalizedVal = {
        ...val,
        mmdd: val.mmdd || bp.mmdd || '',
        full: val.full || bp.full || '',
      };
    }
    if (!normalizedVal || (!normalizedVal.mmdd && !normalizedVal.full && !normalizedVal.bday)) {
      crmParts.crm.rejectedCount += 1;
      pushRejected('crmData.crm', 'CRM (تولدها)', idx, rawKey, 'تاریخ تولد در رکورد CRM معتبر نیست.');
      return;
    }
    if (seenCrmBirthdays.has(canon) || curCrmBirthdays.has(canon)) {
      crmParts.crm.duplicateCount += 1;
      return;
    }
    seenCrmBirthdays.add(canon);
    crmParts.crm.newCount += 1;
    normalizedCrmData.crm[canon] = normalizedVal;
  };

  const processCrmRem = (r, idx) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      crmParts.rem.rejectedCount += 1;
      pushRejected('crmData.rem', 'CRM (یادآوری‌ها)', idx, '', 'ساختار رکورد یادآوری نامعتبر است.');
      return;
    }
    const text = cleanText(r.text || r.tp || r.note || r.msg || r.x || '', 400);
    const date = normalizeJalaliDateLoose(r.date || r.dt || r.d, '');
    const rawPhone = r.phone || r.ph || r.p || '';
    const canonPhone = toCanonicalPhone(rawPhone);
    const rawDigits = toLatinDigits(String(rawPhone)).replace(/\D/g, '');
    const phone = canonPhone || rawDigits;
    if (!text && !phone && !date) {
      crmParts.rem.rejectedCount += 1;
      pushRejected('crmData.rem', 'CRM (یادآوری‌ها)', idx, r.id || '', 'رکورد یادآوری خالی است.');
      return;
    }
    const norm = {
      ...r,
      id: r.id || r.i || undefined,
      phone,
      date: date || toJalaliISO(),
      text,
      name: cleanText(r.name || r.nm || '', 80),
      done: Boolean(r.done),
    };
    const ck = reminderCompositeKey(norm);
    if (!norm.id) norm.id = `rem_mig_${stableHash(ck)}`;
    if (curRemIds.has(norm.id) || (ck && curRemKeys.has(ck))) {
      crmParts.rem.duplicateCount += 1;
      return;
    }
    curRemIds.add(norm.id);
    if (ck) curRemKeys.add(ck);
    crmParts.rem.newCount += 1;
    normalizedCrmData.rem.push(norm);
  };

  const processCrmCx = ([rawKey, val], idx) => {
    const canon = toCanonicalPhone(rawKey);
    if (!canon) {
      crmParts.cx.rejectedCount += 1;
      pushRejected('crmData.cx', 'CRM (پروفایل مشتریان)', idx, rawKey, 'شماره موبایل در پروفایل CX معتبر نیست.');
      return;
    }
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      crmParts.cx.rejectedCount += 1;
      pushRejected('crmData.cx', 'CRM (پروفایل مشتریان)', idx, rawKey, 'مقدار پروفایل CX باید آبجکت معتبر باشد.');
      return;
    }
    if (seenCrmCx.has(canon) || curCrmCx.has(canon)) {
      crmParts.cx.duplicateCount += 1;
      return;
    }
    seenCrmCx.add(canon);
    crmParts.cx.newCount += 1;
    normalizedCrmData.cx[canon] = {
      ...val,
      expenses: Array.isArray(val.expenses) ? [...val.expenses] : [],
      del: Boolean(val.del),
    };
  };

  const processCrmOm = ([oid, val], idx) => {
    if (!oid || !val || typeof val !== 'object' || Array.isArray(val)) {
      crmParts.om.rejectedCount += 1;
      pushRejected('crmData.om', 'CRM (متای سفارش)', idx, oid, 'رکورد متادیتای سفارش (om) نامعتبر است.');
      return;
    }
    if (seenCrmOm.has(oid) || Object.prototype.hasOwnProperty.call(curCrmOm, oid)) {
      crmParts.om.duplicateCount += 1;
      return;
    }
    seenCrmOm.add(oid);
    crmParts.om.newCount += 1;
    normalizedCrmData.om[oid] = convertOmEntryIfRial(val, root.fileIsRial);
  };

  const processCrmCd = ([rawKey, val], idx) => {
    const canon = toCanonicalPhone(rawKey);
    if (!canon) {
      crmParts.cd.rejectedCount += 1;
      pushRejected('crmData.cd', 'CRM (سلیقه و پرسشنامه)', idx, rawKey, 'شماره موبایل در اطلاعات سلیقه CD معتبر نیست.');
      return;
    }
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      crmParts.cd.rejectedCount += 1;
      pushRejected('crmData.cd', 'CRM (سلیقه و پرسشنامه)', idx, rawKey, 'مقدار رکورد CD باید آبجکت معتبر باشد.');
      return;
    }
    if (seenCrmCd.has(canon) || curCrmCd.has(canon)) {
      crmParts.cd.duplicateCount += 1;
      return;
    }
    seenCrmCd.add(canon);
    crmParts.cd.newCount += 1;
    normalizedCrmData.cd[canon] = { ...val };
  };

  const processCrmCustCode = ([rawKey, rawCode], idx) => {
    const canon = toCanonicalPhone(rawKey);
    if (!canon) {
      crmParts.codes.rejectedCount += 1;
      pushRejected('crmData.codes', 'CRM (کدهای ثابت)', idx, rawKey, 'شماره موبایل در جدول کدهای مشتری معتبر نیست.');
      return;
    }
    const code = Number(rawCode);
    if (!Number.isInteger(code) || code < 1001) {
      crmParts.codes.rejectedCount += 1;
      pushRejected('crmData.codes', 'CRM (کدهای ثابت)', idx, rawKey, 'کد مشتری نامعتبر است (باید عدد صحیح ≥ ۱۰۰۱ باشد).');
      return;
    }
    if (seenCrmCustCodes.has(canon) || curCrmCustCodes.has(canon)) {
      crmParts.codes.duplicateCount += 1;
      return;
    }
    if (usedCrmCustCodes.has(code)) {
      crmParts.codes.rejectedCount += 1;
      pushRejected('crmData.codes', 'CRM (کدهای ثابت)', idx, rawKey, `کد مشتری ${code} قبلاً به شماره دیگری اختصاص یافته است.`);
      return;
    }
    seenCrmCustCodes.add(canon);
    usedCrmCustCodes.add(code);
    crmParts.codes.newCount += 1;
    normalizedCrmData.codes.customers[canon] = code;
    if (code >= normalizedCrmData.codes.nextCustomerCode) {
      normalizedCrmData.codes.nextCustomerCode = code + 1;
    }
  };

  const processCrmOrdCode = ([oid, rawCode], idx) => {
    const code = Number(rawCode);
    if (!oid || !Number.isInteger(code) || code < 1001) {
      crmParts.codes.rejectedCount += 1;
      pushRejected('crmData.codes', 'CRM (کدهای ثابت)', idx, oid, 'کد سفارش در بخش CRM نامعتبر است.');
      return;
    }
    if (seenCrmOrdCodes.has(oid) || Object.prototype.hasOwnProperty.call(curCrmOrdCodes, oid)) {
      crmParts.codes.duplicateCount += 1;
      return;
    }
    seenCrmOrdCodes.add(oid);
    crmParts.codes.newCount += 1;
    normalizedCrmData.codes.orders[oid] = code;
    if (code >= normalizedCrmData.codes.nextOrderCode) {
      normalizedCrmData.codes.nextOrderCode = code + 1;
    }
  };

  const processPbxCall = (raw, idx) => {
    const norm = normalizePbxCallRecord(raw);
    if (!norm) {
      crmParts.pbxCalls.rejectedCount += 1;
      pushRejected('crmData.pbxCalls', 'CRM (تماس‌های خط PBX)', idx, '', 'ساختار رکورد تماس خط (PBX) نامعتبر است.');
      return;
    }
    if (!norm.id && !norm.phone && !norm.date) {
      crmParts.pbxCalls.rejectedCount += 1;
      pushRejected('crmData.pbxCalls', 'CRM (تماس‌های خط PBX)', idx, '', 'شماره تماس و تاریخ رکورد مرکز تلفن (PBX) خالی است.');
      return;
    }
    const ck = pbxCallCompositeKey(norm);
    if (!norm.id) norm.id = `pbx_mig_${stableHash(ck)}`;
    if (curPbxIds.has(norm.id) || (ck && curPbxKeys.has(ck))) {
      crmParts.pbxCalls.duplicateCount += 1;
      return;
    }
    curPbxIds.add(norm.id);
    if (ck) curPbxKeys.add(ck);
    crmParts.pbxCalls.newCount += 1;
    normalizedCrmData.pbxCalls.push(norm);
  };

  // ۵) داده‌های نگاشت‌نشده (unmapped -> state.legacyArchive) + استخراج ایمن قالب‌های پیام (tpl)
  const unmappedEntries = Object.entries(root.rawUnmapped);
  const existingBuckets = existingState.legacyArchive?.buckets || {};
  const unmappedStats = { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0, buckets: [] };
  const normalizedUnmapped = {};

  const processUnmappedBucket = ([bucketKey, val]) => {
    if (val === undefined || val === null) return;
    const prevVal = existingBuckets[bucketKey];
    let inFile = 0;
    let newCount = 0;
    let duplicateCount = 0;

    if (Array.isArray(val)) {
      inFile = val.length;
      const seenIds = new Set();
      const seenFp = new Set();
      if (Array.isArray(prevVal)) {
        for (const ex of prevVal) {
          if (ex && typeof ex === 'object' && ex.id) seenIds.add(String(ex.id));
          seenFp.add(stableFingerprint(ex));
        }
      }
      const newItems = [];
      for (const item of val) {
        const hasId = item && typeof item === 'object' && item.id ? String(item.id) : '';
        const fp = stableFingerprint(item);
        if ((hasId && seenIds.has(hasId)) || seenFp.has(fp)) {
          duplicateCount += 1;
        } else {
          if (hasId) seenIds.add(hasId);
          seenFp.add(fp);
          newItems.push(item);
          newCount += 1;
        }
      }
      normalizedUnmapped[bucketKey] = { type: 'array', items: newItems };
    } else if (typeof val === 'object') {
      const entries = Object.entries(val);
      inFile = entries.length;
      const prevObj = prevVal && typeof prevVal === 'object' && !Array.isArray(prevVal) ? prevVal : {};
      const newObj = {};
      for (const [k, v] of entries) {
        if (Object.prototype.hasOwnProperty.call(prevObj, k) && stableFingerprint(prevObj[k]) === stableFingerprint(v)) {
          duplicateCount += 1;
        } else {
          newObj[k] = v;
          newCount += 1;
        }
      }
      normalizedUnmapped[bucketKey] = { type: 'object', entries: newObj };
    } else {
      inFile = 1;
      if (prevVal !== undefined && stableFingerprint(prevVal) === stableFingerprint(val)) {
        duplicateCount = 1;
      } else {
        newCount = 1;
        normalizedUnmapped[bucketKey] = { type: 'primitive', value: val };
      }
    }

    unmappedStats.inFile += inFile;
    unmappedStats.newCount += newCount;
    unmappedStats.duplicateCount += duplicateCount;
    unmappedStats.buckets.push({ key: bucketKey, inFile, newCount, duplicateCount });
  };

  // قالب‌های پیام موجود در unmapped.tpl (در صورت وجود، علاوه بر legacyArchive به state.templates هم اضافه می‌شوند)
  const templatesStats = { inFile: 0, newCount: 0, duplicateCount: 0, rejectedCount: 0 };
  const normalizedTemplates = [];
  const processTemplatesFromUnmapped = () => {
    if (!root.rawUnmapped.tpl) return;
    const candidates = extractTemplatesFromUnmapped(root.rawUnmapped.tpl);
    templatesStats.inFile = candidates.length;
    const existingTplIds = new Set((existingState.templates || []).map((t) => t?.id).filter(Boolean));
    const existingTplKeys = new Set(
      (existingState.templates || []).map((t) => `${normalizePersian(t?.title || '')}|${normalizePersian(t?.body || '')}`)
    );
    for (const tpl of candidates) {
      const tk = `${normalizePersian(tpl.title)}|${normalizePersian(tpl.body)}`;
      if (existingTplIds.has(tpl.id) || existingTplKeys.has(tk)) {
        templatesStats.duplicateCount += 1;
      } else {
        existingTplIds.add(tpl.id);
        existingTplKeys.add(tk);
        templatesStats.newCount += 1;
        normalizedTemplates.push(tpl);
      }
    }
  };

  const finalize = () => {
    const crmSummary = {
      inFile: Object.values(crmParts).reduce((s, p) => s + p.inFile, 0),
      newCount: Object.values(crmParts).reduce((s, p) => s + p.newCount, 0),
      duplicateCount: Object.values(crmParts).reduce((s, p) => s + p.duplicateCount, 0),
      rejectedCount: Object.values(crmParts).reduce((s, p) => s + p.rejectedCount, 0),
      parts: crmParts,
    };

    const totalInFileAll =
      ordersStats.inFile +
      shipsStats.inFile +
      callsStats.inFile +
      crmSummary.inFile +
      unmappedStats.inFile;
    const totalNewAll =
      ordersStats.newCount +
      shipsStats.newCount +
      callsStats.newCount +
      crmSummary.newCount +
      unmappedStats.newCount;
    const totalDuplicateAll =
      ordersStats.duplicateCount +
      shipsStats.duplicateCount +
      callsStats.duplicateCount +
      crmSummary.duplicateCount +
      unmappedStats.duplicateCount;

    const beforeCounts = captureCategoryCounts(existingState, existingCrm);
    const isFreshApp =
      beforeCounts.orders === 0 &&
      beforeCounts.ships === 0 &&
      beforeCounts.calls === 0 &&
      beforeCounts.customers === 0;
    const verification = computeOrdersImportSummary(normalizedOrders);

    return {
      // فیلدهای سازگار با نسخه قبلی
      totalInFile: ordersStats.inFile,
      newCount: ordersStats.newCount,
      duplicateCount: ordersStats.duplicateCount,
      shipsCount: shipsStats.inFile,
      preservedCodesCount: normalizedOrders.filter((o) => o.oc >= 1001).length,
      normalizedOrders,
      rawShips: normalizedShips,
      rawOm: normalizedTopOm,
      rawNotes: root.rawNotes,
      rawFlags: root.rawFlags,
      rawPk: root.rawPk,
      rawCodes: root.rawCodes,
      // فیلدهای کامل نسخه جدید
      amountsInRial: root.fileIsRial,
      isFreshApp,
      verification,
      normalizedShips,
      normalizedCalls,
      normalizedCrmData,
      normalizedUnmapped,
      normalizedTemplates,
      categories: {
        orders: ordersStats,
        ships: shipsStats,
        calls: callsStats,
        crmData: crmSummary,
        unmapped: unmappedStats,
        templates: templatesStats,
      },
      totals: {
        inFile: totalInFileAll,
        newCount: totalNewAll,
        duplicateCount: totalDuplicateAll,
        rejectedCount: rejected.length,
        notImportedCount: notImported.length,
        suspectDuplicateOrdersCount: ordersStats.suspectDuplicateCount,
      },
      suspectDuplicateOrdersCount: ordersStats.suspectDuplicateCount,
      hasAnyImportable: totalNewAll > 0 || templatesStats.newCount > 0,
      rejected,
      notImported,
      beforeCounts,
    };
  };

  return {
    root,
    crmEntries,
    unmappedEntries,
    processOrderItem,
    processShipItem,
    processCallItem,
    processCrmBirthday,
    processCrmRem,
    processCrmCx,
    processCrmOm,
    processCrmCd,
    processCrmCustCode,
    processCrmOrdCode,
    processPbxCall,
    processUnmappedBucket,
    processTemplatesFromUnmapped,
    finalize,
  };
}

/**
 * پیش‌نمایش همزمان (فقط شمارش و اعتبارسنجی، بدون هیچ تغییری در state)
 * سازگار با تست‌ها و فراخوانی‌های مستقیم
 */
export function previewLegacyBackupMigration(rawJsonOrObj, currentState, options = {}) {
  const a = createMigrationAnalyzer(rawJsonOrObj, currentState, options);
  a.root.rawOrders.forEach(a.processOrderItem);
  a.root.rawShips.forEach(a.processShipItem);
  a.root.rawCalls.forEach(a.processCallItem);
  a.crmEntries.crm.forEach(a.processCrmBirthday);
  a.crmEntries.rem.forEach(a.processCrmRem);
  a.crmEntries.cx.forEach(a.processCrmCx);
  a.crmEntries.om.forEach(a.processCrmOm);
  a.crmEntries.cd.forEach(a.processCrmCd);
  a.crmEntries.codesCust.forEach(a.processCrmCustCode);
  a.crmEntries.codesOrd.forEach(a.processCrmOrdCode);
  a.crmEntries.pbxCalls.forEach(a.processPbxCall);
  a.unmappedEntries.forEach(a.processUnmappedBucket);
  a.processTemplatesFromUnmapped();
  return a.finalize();
}

/**
 * پیش‌نمایش تکه‌تکه و غیرمسدودکننده برای فایل‌های حجیم (~۶ مگابایت) بدون قفل شدن رابط کاربری
 */
export async function previewLegacyBackupMigrationAsync(
  rawJsonOrObj,
  currentState,
  { onProgress = null, chunkSize = 350, crmData = null } = {}
) {
  onProgress?.({ stage: 'parse', label: 'در حال خواندن و بررسی ساختار فایل...', done: 0, total: 1, pct: 5 });
  await yieldToMain();

  const a = createMigrationAnalyzer(rawJsonOrObj, currentState, { crmData });
  const totalSteps = Math.max(
    1,
    a.root.rawOrders.length +
      a.root.rawShips.length +
      a.root.rawCalls.length +
      a.crmEntries.crm.length +
      a.crmEntries.rem.length +
      a.crmEntries.cx.length +
      a.crmEntries.om.length +
      a.crmEntries.cd.length +
      a.crmEntries.codesCust.length +
      a.crmEntries.codesOrd.length +
      a.crmEntries.pbxCalls.length +
      a.unmappedEntries.length
  );
  let processed = 0;

  const runChunked = async (items, fn, stage, label) => {
    for (let i = 0; i < items.length; i += chunkSize) {
      const end = Math.min(i + chunkSize, items.length);
      for (let j = i; j < end; j += 1) {
        fn(items[j], j);
      }
      processed += end - i;
      const pct = Math.min(98, Math.max(8, Math.round((processed / totalSteps) * 90) + 8));
      onProgress?.({ stage, label, done: processed, total: totalSteps, pct });
      await yieldToMain();
    }
  };

  await runChunked(a.root.rawOrders, a.processOrderItem, 'orders', 'در حال بررسی سفارش‌ها...');
  await runChunked(a.root.rawShips, a.processShipItem, 'ships', 'در حال بررسی مرسوله‌ها...');
  await runChunked(a.root.rawCalls, a.processCallItem, 'calls', 'در حال بررسی تماس‌ها...');
  await runChunked(a.crmEntries.crm, a.processCrmBirthday, 'crm', 'در حال بررسی داده‌های CRM (تولدها)...');
  await runChunked(a.crmEntries.cx, a.processCrmCx, 'crm', 'در حال بررسی پروفایل مشتریان CRM...');
  await runChunked(a.crmEntries.cd, a.processCrmCd, 'crm', 'در حال بررسی سلیقه‌ها و پرسشنامه‌ها...');
  await runChunked(a.crmEntries.rem, a.processCrmRem, 'crm', 'در حال بررسی یادآوری‌های CRM...');
  await runChunked(a.crmEntries.om, a.processCrmOm, 'crm', 'در حال بررسی متادیتای سفارش‌های CRM...');
  await runChunked(a.crmEntries.codesCust, a.processCrmCustCode, 'crm', 'در حال بررسی کدهای مشتری CRM...');
  await runChunked(a.crmEntries.codesOrd, a.processCrmOrdCode, 'crm', 'در حال بررسی کدهای سفارش CRM...');
  await runChunked(a.crmEntries.pbxCalls, a.processPbxCall, 'pbx', 'در حال بررسی تماس‌های مرکز تلفن (PBX)...');
  await runChunked(a.unmappedEntries, a.processUnmappedBucket, 'unmapped', 'در حال بررسی بخش‌های آرشیو نگاشت‌نشده...');
  a.processTemplatesFromUnmapped();

  const result = a.finalize();
  onProgress?.({ stage: 'done', label: 'پیش‌نمایش آماده شد.', done: totalSteps, total: totalSteps, pct: 100 });
  return result;
}

/**
 * بازگردانی کامل وضعیت پیش از انتقال (شامل store، crmRepo و ordersMetaRepo)
 */
export async function rollbackLegacyBackupMigration(ctx) {
  if (!ctx?.store?.restoreSnapshot) return false;
  return ctx.store.restoreSnapshot('snap_pre-legacy-migration', {
    onExtra(extra) {
      if (extra?.crmData) {
        crmRepo.importSnapshot(extra.crmData, { merge: false });
      }
      if (extra?.ordersMeta) {
        ordersMetaRepo.importSnapshot(extra.ordersMeta, { merge: false });
      }
    },
  });
}

/**
 * اجرای نهایی انتقال داده با اسنپ‌شات برگشت، پردازش تکه‌تکه بدون قفل شدن UI، و گزارش دقیق قبل و بعد
 */
export async function commitLegacyBackupMigration(
  preview,
  ctx,
  { onProgress = null, chunkSize = 350, fileName = '', autoPush = false, pushFn = null } = {}
) {
  if (!preview || !Array.isArray(preview.normalizedOrders)) {
    throw new Error('داده‌ای برای انتقال آماده نیست.');
  }

  const before = captureCategoryCounts(ctx.store.getState(), crmRepo.getData());

  onProgress?.({ stage: 'snapshot', label: 'در حال ذخیره نسخه پشتیبان برگشت...', pct: 5 });
  await yieldToMain();

  // ۱) اسنپ‌شات کامل پیش از انتقال (store + crmRepo + ordersMetaRepo) برای قابلیت برگشت ۱۰۰٪
  await ctx.store.saveSnapshot('pre-legacy-migration', {
    crmData: crmRepo.exportSnapshot(),
    ordersMeta: ordersMetaRepo.exportSnapshot(),
  });

  // ۲) رزرو دسته‌ای و سریع کدهای oc و cc پیش از ادغام (O(N))
  onProgress?.({ stage: 'codes', label: 'در حال رزرو کدهای سفارش و مشتری...', pct: 15 });
  await yieldToMain();

  const orderCodePairs = [];
  // کدهای ثابت مشتریان فایل پشتیبان اولویت دارند تا شماره‌ی مشتری هرگز عوض نشود
  const custCodePairs = Object.entries(preview.normalizedCrmData?.codes?.customers || {});
  for (const o of preview.normalizedOrders) {
    if (o.oc >= 1001) orderCodePairs.push([o.id, o.oc]);
    if (o.cc >= 1001 && toCanonicalPhone(o.phone)) custCodePairs.push([toCanonicalPhone(o.phone), o.cc]);
  }
  ordersMetaRepo.reserveOrderCodesBatch(orderCodePairs);
  if (crmRepo.setCustomerCodesBatch) {
    crmRepo.setCustomerCodesBatch(custCodePairs);
  }

  // ۳) ادغام متادیتای سفارش‌ها (om, notes, flags, pk, codes)
  onProgress?.({ stage: 'meta', label: 'در حال انتقال یادداشت‌ها، نشانه‌ها و متادیتا...', pct: 25 });
  await yieldToMain();

  ordersMetaRepo.importSnapshot(
    {
      om: preview.rawOm || {},
      notes: preview.rawNotes || {},
      flags: preview.rawFlags || {},
      pk: preview.rawPk || {},
      codes: preview.rawCodes || {},
    },
    { merge: true }
  );

  // ۴) آماده‌سازی تکه‌تکه سفارش‌ها (قانون قطعی: تکراری‌یابی فقط با id)، مشتریان (O(1) با Map)، مرسوله‌ها، تماس‌ها و آرشیو
  const curState = ctx.store.getState();
  const existingOrderIds = new Set((curState.orders || []).map((o) => o?.id).filter(Boolean));
  const ordersToAdd = [];
  for (let i = 0; i < preview.normalizedOrders.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, preview.normalizedOrders.length);
    for (let j = i; j < end; j += 1) {
      const o = preview.normalizedOrders[j];
      if (existingOrderIds.has(o.id)) continue;
      existingOrderIds.add(o.id);
      ordersToAdd.push({ ...o });
    }
    const pct = 28 + Math.round((end / Math.max(1, preview.normalizedOrders.length)) * 27);
    onProgress?.({ stage: 'orders', label: `در حال آماده‌سازی سفارش‌ها (${end} از ${preview.normalizedOrders.length})...`, pct });
    await yieldToMain();
  }

  // ساخت ایندکس O(1) مشتریان برای اتصال سریع بدون O(N^2)
  const nextCustomers = (curState.customers || []).map((c) => ({ ...c }));
  const custByPhone = new Map();
  const custByCode = new Map();
  const usedCustCodes = new Set();
  let nextCustCode = Math.max(1001, Number(curState.counters?.nextCustomerCode) || 1001);

  for (const c of nextCustomers) {
    const cp = toCanonicalPhone(c.phone);
    if (cp) custByPhone.set(cp, [...(custByPhone.get(cp) || []), c]);
    const code = Number(c.code);
    if (Number.isInteger(code) && code >= 1001) {
      custByCode.set(code, [...(custByCode.get(code) || []), c]);
      usedCustCodes.add(code);
      if (code >= nextCustCode) nextCustCode = code + 1;
    }
  }

  let addedCustomersCount = 0;
  for (let i = 0; i < ordersToAdd.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, ordersToAdd.length);
    for (let j = i; j < end; j += 1) {
      const o = ordersToAdd[j];
      const cp = toCanonicalPhone(o.phone);
      const desiredCode = Number(o.customerCode || o.cc);
      // کد و شماره با هم بررسی می‌شوند؛ در تعارض، سفارش دست‌نخورده می‌ماند و علامت می‌خورد
      const candidates = [
        ...(custByCode.get(desiredCode) || []),
        ...(cp ? custByPhone.get(cp) || [] : []),
      ];
      const match = resolveOrderCustomer(o, [...new Set(candidates)]);
      if (match.conflict) {
        o.customerConflict = match.conflict;
        continue;
      }
      let cust = match.customer;
      if (!cust && (cp || o.customerName)) {
        let assignedCode;
        if (Number.isInteger(desiredCode) && desiredCode >= 1001 && !usedCustCodes.has(desiredCode)) {
          assignedCode = desiredCode;
          if (assignedCode >= nextCustCode) nextCustCode = assignedCode + 1;
        } else {
          while (usedCustCodes.has(nextCustCode)) nextCustCode += 1;
          assignedCode = nextCustCode;
          nextCustCode += 1;
        }
        usedCustCodes.add(assignedCode);
        cust = {
          id: uid('cus'),
          code: assignedCode,
          name: o.customerName || 'مشتری',
          phone: cp ? formatDisplayPhone(cp) : o.phone || '',
          city: o.city || '',
          birthday: '',
          favoriteColor: o.color || '',
          favoriteStyle: '',
          shoeSize: o.size || '',
          bonusPoints: 0,
          archived: false,
          notes: '',
        };
        nextCustomers.push(cust);
        custByCode.set(assignedCode, [cust]);
        if (cp) custByPhone.set(cp, [...(custByPhone.get(cp) || []), cust]);
        addedCustomersCount += 1;
      } else if (cust) {
        if (!cust.city && o.city) cust.city = o.city;
        if (!cust.phone && cp) cust.phone = formatDisplayPhone(cp);
        if ((!cust.name || cust.name === 'مشتری') && o.customerName) cust.name = o.customerName;
      }
      if (cust) {
        o.customerId = cust.id;
        o.customerCode = cust.code;
        delete o.customerConflict;
      }
    }
    const pct = 55 + Math.round((end / Math.max(1, ordersToAdd.length)) * 12);
    onProgress?.({ stage: 'customers', label: 'در حال تطبیق و به‌روزرسانی مشتریان...', pct });
    await yieldToMain();
  }

  // مرسوله‌های جدید (ships)
  const existingBarcodes = new Set(
    (curState.parcels || []).map((p) => toLatinDigits(p?.barcode || '').replace(/\D/g, '')).filter(Boolean)
  );
  const incomingShips = Array.isArray(preview.normalizedShips) ? preview.normalizedShips : preview.rawShips || [];
  const shipsToAdd = [];
  for (let i = 0; i < incomingShips.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, incomingShips.length);
    for (let j = i; j < end; j += 1) {
      const sh = incomingShips[j];
      const bc = toLatinDigits(sh?.barcode || '').replace(/\D/g, '');
      if (!bc || existingBarcodes.has(bc)) continue;
      existingBarcodes.add(bc);
      shipsToAdd.push({
        id: sh.id || `prc_mig_${stableHash(bc)}`,
        date: normalizeJalaliDateLoose(sh.date, toJalaliISO()),
        name: cleanText(sh.receiver || sh.name || 'نامشخص', 80),
        city: cleanText(sh.city || '', 40),
        barcode: bc,
        orderId: sh.orderId || '',
        source: 'legacy-migration',
      });
    }
    onProgress?.({ stage: 'ships', label: 'در حال انتقال مرسوله‌های پستی...', pct: 70 });
    await yieldToMain();
  }

  // تماس‌های جدید (calls)
  const existingCallIds = new Set((curState.calls || []).map((c) => c?.id).filter(Boolean));
  const existingCallKeys = new Set((curState.calls || []).map((c) => buildCallDedupeKey(c)).filter(Boolean));
  const incomingCalls = Array.isArray(preview.normalizedCalls) ? preview.normalizedCalls : [];
  const callsToAdd = [];
  for (let i = 0; i < incomingCalls.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, incomingCalls.length);
    for (let j = i; j < end; j += 1) {
      const cl = incomingCalls[j];
      const ck = buildCallDedupeKey(cl);
      if (existingCallIds.has(cl.id) || (ck && existingCallKeys.has(ck))) continue;
      existingCallIds.add(cl.id);
      if (ck) existingCallKeys.add(ck);
      callsToAdd.push({ ...cl });
    }
    onProgress?.({ stage: 'calls', label: 'در حال انتقال تاریخچه تماس‌ها...', pct: 78 });
    await yieldToMain();
  }

  // ۵) ورود داده‌های CRM از طریق crmRepo.importSnapshot
  onProgress?.({ stage: 'crm', label: 'در حال ادغام داده‌های CRM و مرکز تلفن...', pct: 84 });
  await yieldToMain();

  if (preview.normalizedCrmData && typeof preview.normalizedCrmData === 'object') {
    crmRepo.importSnapshot(preview.normalizedCrmData, { merge: true });
  }

  // ۶) ذخیره یکپارچه در store (orders, customers, parcels, calls, templates, legacyArchive)
  onProgress?.({ stage: 'commit', label: 'در حال ذخیره نهایی اطلاعات در برنامه...', pct: 90 });
  await yieldToMain();

  let addedTemplatesCount = 0;
  let addedArchiveCount = 0;

  ctx.store.update((s) => {
    for (const o of ordersToAdd) s.orders.push(o);
    s.customers = nextCustomers;
    if (!s.counters) s.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
    s.counters.nextCustomerCode = Math.max(Number(s.counters.nextCustomerCode) || 1001, nextCustCode);

    for (const p of shipsToAdd) s.parcels.push(p);
    for (const c of callsToAdd) s.calls.push(c);

    // قالب‌های پیام استخراج‌شده از unmapped.tpl
    if (Array.isArray(preview.normalizedTemplates) && preview.normalizedTemplates.length) {
      const seenTplIds = new Set((s.templates || []).map((t) => t?.id).filter(Boolean));
      const seenTplKeys = new Set(
        (s.templates || []).map((t) => `${normalizePersian(t?.title || '')}|${normalizePersian(t?.body || '')}`)
      );
      for (const tpl of preview.normalizedTemplates) {
        const tk = `${normalizePersian(tpl.title)}|${normalizePersian(tpl.body)}`;
        if (seenTplIds.has(tpl.id) || seenTplKeys.has(tk)) continue;
        seenTplIds.add(tpl.id);
        seenTplKeys.add(tk);
        s.templates.push({ ...tpl });
        addedTemplatesCount += 1;
      }
    }

    // آرشیو غیرمخرب داده‌های نگاشت‌نشده (unmapped -> state.legacyArchive)
    const unmappedMap = preview.normalizedUnmapped || {};
    if (Object.keys(unmappedMap).length > 0) {
      if (!s.legacyArchive || typeof s.legacyArchive !== 'object') {
        s.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
      }
      if (!s.legacyArchive.buckets || typeof s.legacyArchive.buckets !== 'object') {
        s.legacyArchive.buckets = {};
      }
      if (!Array.isArray(s.legacyArchive.sources)) {
        s.legacyArchive.sources = [];
      }

      for (const [bucketKey, spec] of Object.entries(unmappedMap)) {
        if (!spec) continue;
        if (spec.type === 'array' && Array.isArray(spec.items)) {
          const prevArr = Array.isArray(s.legacyArchive.buckets[bucketKey]) ? [...s.legacyArchive.buckets[bucketKey]] : [];
          const seenIds = new Set(prevArr.map((x) => (x && typeof x === 'object' && x.id ? String(x.id) : '')).filter(Boolean));
          const seenFp = new Set(prevArr.map((x) => stableFingerprint(x)));
          for (const item of spec.items) {
            const hasId = item && typeof item === 'object' && item.id ? String(item.id) : '';
            const fp = stableFingerprint(item);
            if ((hasId && seenIds.has(hasId)) || seenFp.has(fp)) continue;
            if (hasId) seenIds.add(hasId);
            seenFp.add(fp);
            prevArr.push(item);
            addedArchiveCount += 1;
          }
          s.legacyArchive.buckets[bucketKey] = prevArr;
        } else if (spec.type === 'object' && spec.entries && typeof spec.entries === 'object') {
          const prevObj =
            s.legacyArchive.buckets[bucketKey] &&
            typeof s.legacyArchive.buckets[bucketKey] === 'object' &&
            !Array.isArray(s.legacyArchive.buckets[bucketKey])
              ? { ...s.legacyArchive.buckets[bucketKey] }
              : {};
          for (const [k, v] of Object.entries(spec.entries)) {
            if (Object.prototype.hasOwnProperty.call(prevObj, k) && stableFingerprint(prevObj[k]) === stableFingerprint(v)) {
              continue;
            }
            prevObj[k] = v;
            addedArchiveCount += 1;
          }
          s.legacyArchive.buckets[bucketKey] = prevObj;
        } else if (spec.type === 'primitive') {
          if (stableFingerprint(s.legacyArchive.buckets[bucketKey]) !== stableFingerprint(spec.value)) {
            s.legacyArchive.buckets[bucketKey] = spec.value;
            addedArchiveCount += 1;
          }
        }
      }

      s.legacyArchive.importedAt = Date.now();
      const srcLabel = cleanText(fileName || 'full-transfer.json', 120);
      if (srcLabel && !s.legacyArchive.sources.includes(srcLabel)) {
        s.legacyArchive.sources.push(srcLabel);
      }
    }
  }, `انتقال کامل از نسخه قدیمی: ${ordersToAdd.length} سفارش، ${shipsToAdd.length} مرسوله، ${callsToAdd.length} تماس و داده‌های CRM`);

  ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
  await ctx.store.flushPersistence?.();

  const after = captureCategoryCounts(ctx.store.getState(), crmRepo.getData());

  // ۷) همگام‌سازی اختیاری با سرور پس از انتقال موفق
  let pushStatus = { attempted: false, ok: false, skipped: true, message: 'ذخیره محلی انجام شد.' };
  if (autoPush && typeof pushFn === 'function') {
    onProgress?.({ stage: 'push', label: 'در حال ارسال فشرده (gzip) به سرور...', pct: 96 });
    await yieldToMain();
    try {
      const pRes = await pushFn();
      pushStatus = {
        attempted: true,
        ok: Boolean(pRes?.ok !== false),
        skipped: false,
        message: pRes?.message || 'داده‌ها با موفقیت به سرور ارسال شد.',
      };
    } catch (err) {
      pushStatus = {
        attempted: true,
        ok: false,
        skipped: false,
        message: `اطلاعات روی این دستگاه ذخیره شد، اما ارسال به سرور ناموفق بود: ${err?.message || 'خطای شبکه'}`,
      };
    }
  }

  onProgress?.({ stage: 'done', label: 'انتقال با موفقیت تکمیل شد.', pct: 100 });

  const cats = preview.categories || {};
  const crmParts = cats.crmData?.parts || {};

  const rows = [
    {
      key: 'orders',
      label: 'سفارش‌ها',
      inFile: cats.orders?.inFile ?? preview.totalInFile,
      added: ordersToAdd.length,
      duplicates: cats.orders?.duplicateCount ?? preview.duplicateCount,
      rejected: cats.orders?.rejectedCount ?? 0,
      before: before.orders,
      after: after.orders,
    },
    {
      key: 'customers',
      label: 'مشتریان (خودکار از سفارش‌ها)',
      inFile: null,
      added: addedCustomersCount,
      duplicates: 0,
      rejected: 0,
      before: before.customers,
      after: after.customers,
    },
    {
      key: 'ships',
      label: 'مرسوله‌های پستی',
      inFile: cats.ships?.inFile ?? preview.shipsCount ?? 0,
      added: shipsToAdd.length,
      duplicates: cats.ships?.duplicateCount ?? 0,
      rejected: cats.ships?.rejectedCount ?? 0,
      before: before.ships,
      after: after.ships,
    },
    {
      key: 'calls',
      label: 'تماس‌های پیگیری',
      inFile: cats.calls?.inFile ?? 0,
      added: callsToAdd.length,
      duplicates: cats.calls?.duplicateCount ?? 0,
      rejected: cats.calls?.rejectedCount ?? 0,
      before: before.calls,
      after: after.calls,
    },
    {
      key: 'crm.crm',
      label: 'CRM · تولد مشتریان (crm)',
      inFile: crmParts.crm?.inFile ?? 0,
      added: Math.max(0, after.crm - before.crm),
      duplicates: crmParts.crm?.duplicateCount ?? 0,
      rejected: crmParts.crm?.rejectedCount ?? 0,
      before: before.crm,
      after: after.crm,
    },
    {
      key: 'crm.cx',
      label: 'CRM · پروفایل دستی (cx)',
      inFile: crmParts.cx?.inFile ?? 0,
      added: Math.max(0, after.cx - before.cx),
      duplicates: crmParts.cx?.duplicateCount ?? 0,
      rejected: crmParts.cx?.rejectedCount ?? 0,
      before: before.cx,
      after: after.cx,
    },
    {
      key: 'crm.cd',
      label: 'CRM · سلیقه و پرسشنامه (cd)',
      inFile: crmParts.cd?.inFile ?? 0,
      added: Math.max(0, after.cd - before.cd),
      duplicates: crmParts.cd?.duplicateCount ?? 0,
      rejected: crmParts.cd?.rejectedCount ?? 0,
      before: before.cd,
      after: after.cd,
    },
    {
      key: 'crm.rem',
      label: 'CRM · یادآوری‌ها (rem)',
      inFile: crmParts.rem?.inFile ?? 0,
      added: Math.max(0, after.rem - before.rem),
      duplicates: crmParts.rem?.duplicateCount ?? 0,
      rejected: crmParts.rem?.rejectedCount ?? 0,
      before: before.rem,
      after: after.rem,
    },
    {
      key: 'crm.om',
      label: 'CRM · متای سفارش (om)',
      inFile: crmParts.om?.inFile ?? 0,
      added: Math.max(0, after.om - before.om),
      duplicates: crmParts.om?.duplicateCount ?? 0,
      rejected: crmParts.om?.rejectedCount ?? 0,
      before: before.om,
      after: after.om,
    },
    {
      key: 'crm.codes',
      label: 'CRM · کدهای ثابت (codes)',
      inFile: crmParts.codes?.inFile ?? 0,
      added: Math.max(0, after.codes - before.codes),
      duplicates: crmParts.codes?.duplicateCount ?? 0,
      rejected: crmParts.codes?.rejectedCount ?? 0,
      before: before.codes,
      after: after.codes,
    },
    {
      key: 'crm.pbxCalls',
      label: 'CRM · تماس‌های خط (pbxCalls)',
      inFile: crmParts.pbxCalls?.inFile ?? 0,
      added: Math.max(0, after.pbxCalls - before.pbxCalls),
      duplicates: crmParts.pbxCalls?.duplicateCount ?? 0,
      rejected: crmParts.pbxCalls?.rejectedCount ?? 0,
      before: before.pbxCalls,
      after: after.pbxCalls,
    },
    {
      key: 'templates',
      label: 'قالب‌های پیام (از tpl)',
      inFile: cats.templates?.inFile ?? 0,
      added: addedTemplatesCount,
      duplicates: cats.templates?.duplicateCount ?? 0,
      rejected: 0,
      before: before.templates,
      after: after.templates,
    },
    {
      key: 'legacyArchive',
      label: 'آرشیو موارد نگاشت‌نشده (legacyArchive)',
      inFile: cats.unmapped?.inFile ?? 0,
      added: addedArchiveCount,
      duplicates: cats.unmapped?.duplicateCount ?? 0,
      rejected: cats.unmapped?.rejectedCount ?? 0,
      before: before.legacyArchive,
      after: after.legacyArchive,
    },
  ];

  const verification = computeOrdersImportSummary(ctx.store.getState().orders);

  return {
    importedOrders: ordersToAdd.length,
    importedShips: shipsToAdd.length,
    importedCalls: callsToAdd.length,
    importedCustomers: addedCustomersCount,
    importedTemplates: addedTemplatesCount,
    importedArchive: addedArchiveCount,
    suspectDuplicateOrdersCount: cats.orders?.suspectDuplicateCount ?? preview.suspectDuplicateOrdersCount ?? 0,
    skippedDuplicates: preview.totals?.duplicateCount ?? preview.duplicateCount,
    rejectedCount: (preview.rejected || []).length,
    rejected: preview.rejected || [],
    notImported: preview.notImported || preview.rejected || [],
    amountsInRial: Boolean(preview.amountsInRial),
    isFreshApp: Boolean(preview.isFreshApp),
    verification,
    fileName: fileName || '',
    completedAt: Date.now(),
    before,
    after,
    rows: rows.map((r) => ({ ...r, skippedTotal: (r.duplicates || 0) + (r.rejected || 0) })),
    unmappedBuckets: cats.unmapped?.buckets || [],
    pushStatus,
  };
}

/**
 * محاسبه خلاصه بررسی پس از بارگذاری:
 * تعداد سفارش، جمع فروش به تومان (و میلیارد تومان)، و تعداد ارسال‌نشده + مشکوک
 */
export function computeOrdersImportSummary(orders = []) {
  let totalOrders = 0;
  let totalSalesToman = 0;
  let unshippedCount = 0;
  let suspiciousCount = 0;
  let cancelledCount = 0;
  let archivedCount = 0;

  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || typeof o !== 'object') continue;
    if (o.archived) {
      archivedCount += 1;
      continue;
    }
    totalOrders += 1;
    if (o.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    const amt = Math.round(Number(o.amount) || 0);
    if (Number.isFinite(amt) && amt > 0) totalSalesToman += amt;
    if (o.shipStatus === 'unshipped') unshippedCount += 1;
    else if (o.shipStatus === 'suspicious') suspiciousCount += 1;
  }

  return {
    totalOrders,
    totalSalesToman,
    totalSalesBillionToman: Number((totalSalesToman / 1e9).toFixed(2)),
    unshippedCount,
    suspiciousCount,
    waitingShipmentCount: unshippedCount + suspiciousCount,
    cancelledCount,
    archivedCount,
  };
}

const BUILTIN_CARRIER_RULES = Object.freeze({
  post: { pattern: /^\d{24}$/, label: 'پست', hint: '۲۴ رقم عددی (پست پیشتاز)' },
  tipax: { pattern: /^[A-Za-z0-9-]{6,32}$/, label: 'تیپاکس', hint: 'کد رهگیری یا شماره قرارداد تیپاکس' },
  chapar: { pattern: /^\d{8,20}$/, label: 'چاپار', hint: 'شماره بارنامه ۱۴ رقمی چاپار' },
  mahex: { pattern: /^[A-Za-z0-9-]{6,25}$/, label: 'ماهکس', hint: 'شماره بارنامه ماهکس' },
  snapbox: { pattern: null, label: 'اسنپ‌باکس', hint: '' },
  other: { pattern: null, label: 'باربری', hint: '' },
});

function normalizeOrderTrackCodeLocal(rawCode, carrierId = 'post') {
  let s = toLatinDigits(String(rawCode ?? '')).replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const q =
        u.searchParams.get('id') ||
        u.searchParams.get('code') ||
        u.searchParams.get('tracking') ||
        u.searchParams.get('barcode') ||
        u.searchParams.get('waybill');
      if (q) s = q.trim();
    } catch {
      // ignore URL parse failure
    }
  }
  const cleaned = s.replace(/[^\w-]/g, '').trim();
  if (carrierId === 'post') return cleaned.replace(/\D/g, '') || cleaned;
  return cleaned;
}

function validateOrderCarrierCodeLocal(carrierId, cleanCode, carriers = null) {
  if (!cleanCode) return '';
  const custom = Array.isArray(carriers) ? carriers.find((c) => c?.id === carrierId) : null;
  const def = BUILTIN_CARRIER_RULES[carrierId];
  const rawPattern = custom?.codePattern ?? null;
  let re = def?.pattern || null;
  if (rawPattern) {
    try {
      re = new RegExp(rawPattern);
    } catch {
      re = def?.pattern || null;
    }
  }
  if (re && !re.test(cleanCode)) {
    const lbl = custom?.shortLabel || custom?.label || def?.label || carrierId;
    const hint = custom?.codeHint || def?.hint || '';
    return `فرمت معمول ${lbl}${hint ? ` (${hint})` : ''} با مقدار فعلی متفاوت است؛ در صورت اطمینان قابل ثبت است.`;
  }
  return '';
}

/**
 * بررسی ایمن کد رهگیری پیش از ثبت دستی در جزئیات سفارش (مرحله ۵ + گام ۱۲ چندپیکی)
 */
export function checkManualBarcodeDuplicate(orders, currentOrderId, rawBarcode, { carrierId = 'post', carriers = null } = {}) {
  const resolvedCarrier = cleanText(carrierId || 'post', 40) || 'post';
  const bc =
    resolvedCarrier === 'post'
      ? toLatinDigits(String(rawBarcode || '')).replace(/\D/g, '')
      : normalizeOrderTrackCodeLocal(rawBarcode, resolvedCarrier);
  if (!bc) return { ok: true, barcode: '', warning: '', carrierId: resolvedCarrier };
  const clash = orders.find((o) => {
    if (o.id === currentOrderId || isOrderArchived(o)) return false;
    const oCarrier = String(o.parcel?.carrierId || o.carrierId || 'post').trim() || 'post';
    const existingBc = normalizeOrderTrackCodeLocal(o.parcel?.barcode || o.barcode, oCarrier);
    return existingBc && existingBc.toLowerCase() === bc.toLowerCase();
  });
  if (clash) {
    return {
      ok: false,
      barcode: bc,
      carrierId: resolvedCarrier,
      error: `بارکد تکراری! این کد رهگیری قبلاً روی سفارش #${ordersMetaRepo.getOrderCode(clash) || clash.code} (${clash.customerName}) ثبت شده است.`,
    };
  }
  if (resolvedCarrier === 'post') {
    const std = validateIranPostBarcode(bc);
    return {
      ok: true,
      barcode: bc,
      carrierId: resolvedCarrier,
      warning: std.valid ? '' : std.reason,
    };
  }
  return {
    ok: true,
    barcode: bc,
    carrierId: resolvedCarrier,
    warning: validateOrderCarrierCodeLocal(resolvedCarrier, bc, carriers),
  };
}
