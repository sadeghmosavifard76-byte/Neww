/**
 * موتور تحلیل و آمار تماس‌های CRM (فاز ۱)
 *
 * توابع خالص و قابل تست برای:
 * - تجمیع تماس‌های دستی و مرکز تلفن (PBX) بدون تکرار
 * - فیلتر بازه تاریخ شمسی (۷ روز، ۳۰ روز، ماه جاری، دلخواه، همه)
 * - توزیع ساعتی (۰ تا ۲۳ + سطل «نامشخص» برای تماس‌های بدون ساعت)
 * - توزیع روز هفته (شنبه تا جمعه، شنبه اول)
 * - گزارش تماس‌های بی‌پاسخ (تعداد دفعات شماره، وضعیت تماس مجدد، نرخ پاسخ‌گویی ورودی)
 * - آمار عملکرد اپراتورها (تعداد، میانگین مدت، درصد بی‌پاسخ)
 * - اثر تماس بر سفارش (هیستوگرام ۰ تا ۳۰ روز، نرخ تبدیل ۳۰ روزه، درآمد منتسب)
 * - نمودارهای SVG خالص بدون inline style و کاملاً سازگار با CSP سخت‌گیرانه
 */

import { esc } from './security.js';
import {
  toLatinDigits,
  faNumber,
  formatToman,
  toJalaliISO,
  displayJalali,
  jalaliToGregorian,
} from './jalali.js';
import {
  toCanonicalPhone,
  formatDisplayPhone,
  addDaysToJalali,
  daysBetweenJalali,
  orderAmountToman,
  pbxCallOperator,
} from './crmEngine.js';
import { openDialog } from '../ui/feedback.js';
import { VersionedComputeCache, buildDataVersionKey } from './versionedCache.js';

const CALL_ANALYTICS_CACHE = new VersionedComputeCache(16);

export function clearCallAnalyticsCache() {
  CALL_ANALYTICS_CACHE.clear();
}

const WEEKDAY_LABELS = Object.freeze([
  'شنبه',
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنجشنبه',
  'جمعه',
]);

function normalizeJalaliDateStr(raw) {
  const clean = toLatinDigits(String(raw || '')).trim().replace(/-/g, '/');
  const m = clean.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

function extractTimeHHMM(rawTime, rawDate = '') {
  const fromTime = toLatinDigits(String(rawTime || '')).trim();
  const m1 = fromTime.match(/^(\d{1,2}):(\d{2})/);
  if (m1) {
    const h = Number(m1[1]);
    const mi = Number(m1[2]);
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) {
      return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    }
  }
  const fromDate = toLatinDigits(String(rawDate || '')).trim();
  const m2 = fromDate.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
  if (m2) {
    const h = Number(m2[1]);
    const mi = Number(m2[2]);
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) {
      return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    }
  }
  return '';
}

/**
 * استخراج ساعت تماس (۰ تا ۲۳)؛ در صورت نبود ساعت معتبر، null برمی‌گرداند تا در سطل «نامشخص» قرار گیرد.
 */
function parseCallHour(call) {
  const hhmm = extractTimeHHMM(call?.time, call?.date);
  if (hhmm) return Number(hhmm.slice(0, 2));
  const ts = Number(call?.ts);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) return d.getHours();
  }
  return null;
}

/**
 * اندیس روز هفته ایرانی برای تاریخ جلالی: ۰=شنبه، ۱=یکشنبه، ...، ۶=جمعه
 */
function getJalaliWeekdayIndex(jalaliDate) {
  const norm = normalizeJalaliDateStr(jalaliDate);
  if (!norm) return null;
  const [jy, jm, jd] = norm.split('/').map(Number);
  if (!jy || !jm || !jd) return null;
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  const utcDay = new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay(); // 0=Sun..6=Sat
  return (utcDay + 1) % 7; // 0=Sat..6=Fri
}

function isCallMissed(call) {
  if (!call) return false;
  if (call.missed === true) return true;
  const res = String(call.result || '').trim();
  return res === 'بی‌پاسخ' || res === 'عدم پاسخ';
}

function normalizeCallRecord(raw, defaultDirection = 'outbound', source = 'manual') {
  const date = normalizeJalaliDateStr(raw?.date);
  const time = extractTimeHHMM(raw?.time, raw?.date);
  const phone = toCanonicalPhone(raw?.phone);
  const direction = raw?.direction === 'inbound' ? 'inbound' : raw?.direction === 'outbound' ? 'outbound' : defaultDirection;
  const missed = isCallMissed(raw);
  const durationSec = Math.max(0, Math.round(Number(raw?.durationSec) || 0));
  const operator =
    source === 'pbx'
      ? raw?.op
        ? pbxCallOperator(raw)
        : String(raw?.operator || raw?.extName || '').trim() || pbxCallOperator(raw)
      : String(raw?.operator || raw?.extName || '').trim() || 'نامشخص';
  const result = String(raw?.result || '').trim() || (missed ? 'بی‌پاسخ' : 'پاسخ داده شد');
  const tsNum = Number(raw?.ts);

  return {
    id: String(raw?.id || ''),
    date,
    time,
    ts: Number.isFinite(tsNum) && tsNum > 0 ? tsNum : null,
    phone,
    displayPhone: phone ? formatDisplayPhone(phone) : String(raw?.phone || '—'),
    customerName: String(raw?.customerName || '').trim() || (phone ? formatDisplayPhone(phone) : 'بدون نام'),
    direction,
    result,
    missed,
    durationSec,
    operator,
    topic: String(raw?.topic || '').trim() || (source === 'pbx' ? 'تماس خط تلفن (PBX)' : 'سایر'),
    summary: String(raw?.summary || '').trim(),
    source,
  };
}

/**
 * تجمیع تماس‌های ثبت‌شده در state.calls و تماس‌های PBX در crmData.pbxCalls
 */
export function collectUnifiedCalls(appState, crmData = null) {
  const seen = new Set();
  const out = [];
  const nameByPhone = new Map();

  for (const o of appState?.orders || []) {
    const p = toCanonicalPhone(o.phone);
    if (p && o.customerName && !nameByPhone.has(p)) nameByPhone.set(p, o.customerName);
  }
  for (const [p, cx] of Object.entries(crmData?.cx || {})) {
    const canon = toCanonicalPhone(p);
    if (canon && cx?.name) nameByPhone.set(canon, cx.name);
  }

  for (const c of appState?.calls || []) {
    const rec = normalizeCallRecord(c, 'outbound', 'manual');
    if (rec.id && seen.has(rec.id)) continue;
    if (rec.id) seen.add(rec.id);
    if ((!rec.customerName || rec.customerName === rec.displayPhone) && rec.phone && nameByPhone.has(rec.phone)) {
      rec.customerName = nameByPhone.get(rec.phone);
    }
    out.push(rec);
  }

  for (const c of crmData?.pbxCalls || []) {
    const rec = normalizeCallRecord(c, 'inbound', 'pbx');
    if (rec.id && seen.has(rec.id)) continue;
    if (rec.id) seen.add(rec.id);
    if (rec.phone && nameByPhone.has(rec.phone)) {
      rec.customerName = nameByPhone.get(rec.phone);
    }
    out.push(rec);
  }

  out.sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
  return out;
}

/**
 * فیلتر تماس‌ها بر اساس بازه تاریخ شمسی
 */
export function filterCallsByRange(calls, rangeSpec = { preset: '30d' }, todayIso = toJalaliISO()) {
  const preset = rangeSpec?.preset || '30d';
  if (preset === 'all') return [...calls];

  let from = '';
  let to = '';
  if (preset === '7d') {
    from = addDaysToJalali(todayIso, -6);
    to = todayIso;
  } else if (preset === '30d') {
    from = addDaysToJalali(todayIso, -29);
    to = todayIso;
  } else if (preset === 'month') {
    from = `${todayIso.slice(0, 7)}/01`;
    to = `${todayIso.slice(0, 7)}/31`;
  } else if (preset === 'custom') {
    from = normalizeJalaliDateStr(rangeSpec.from);
    to = normalizeJalaliDateStr(rangeSpec.to);
  }

  return calls.filter((c) => {
    const d = normalizeJalaliDateStr(c.date);
    if (!d) return false;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  });
}

function classifyStack(call) {
  if (isCallMissed(call)) return 'missed';
  if (call.direction === 'outbound') return 'outbound';
  return 'answered';
}

function makeEmptyBucket(key, label) {
  return { key: String(key), label, answered: 0, missed: 0, outbound: 0, total: 0, calls: [] };
}

function pushToBucket(bucket, call) {
  const cls = classifyStack(call);
  bucket[cls] += 1;
  bucket.total += 1;
  bucket.calls.push(call);
}

/**
 * توزیع ساعتی تماس‌ها (۰ تا ۲۳) + سطل «نامشخص»
 * تضمین: مجموع سطل‌های ۰..۲۳ + unknown.total همیشه برابر calls.length است.
 */
export function buildHourlyDistribution(calls) {
  const buckets = Array.from({ length: 24 }, (_, h) =>
    makeEmptyBucket(String(h).padStart(2, '0'), `${faNumber(h)}`)
  );
  const unknown = makeEmptyBucket('unknown', 'نامشخص');

  for (const c of calls) {
    const h = parseCallHour(c);
    if (h === null || h < 0 || h > 23) {
      pushToBucket(unknown, c);
    } else {
      pushToBucket(buckets[h], c);
    }
  }

  return { buckets, unknown, total: calls.length };
}

/**
 * توزیع روز هفته تماس‌ها (شنبه تا جمعه، شنبه اول) + سطل نامشخص
 */
export function buildWeekdayDistribution(calls) {
  const buckets = WEEKDAY_LABELS.map((label, idx) => makeEmptyBucket(String(idx), label));
  const unknown = makeEmptyBucket('unknown', 'نامشخص');

  for (const c of calls) {
    const wd = getJalaliWeekdayIndex(c.date);
    if (wd === null || wd < 0 || wd > 6) {
      pushToBucket(unknown, c);
    } else {
      pushToBucket(buckets[wd], c);
    }
  }

  return { buckets, unknown, total: calls.length };
}

/**
 * گزارش تماس‌های از دست رفته (Missed) + وضعیت تماس مجدد و نرخ پاسخ‌گویی ورودی
 */
export function buildMissedCallsReport(filteredCalls, allCalls = filteredCalls) {
  const inboundCalls = filteredCalls.filter((c) => c.direction === 'inbound');
  const inboundAnswered = inboundCalls.filter((c) => !isCallMissed(c)).length;
  const inboundMissed = inboundCalls.length - inboundAnswered;
  const answerRatePct = inboundCalls.length > 0 ? Math.round((inboundAnswered / inboundCalls.length) * 100) : 0;

  const missedCalls = filteredCalls.filter((c) => isCallMissed(c));
  const missedCountMap = new Map();
  for (const c of missedCalls) {
    const key = c.phone || c.displayPhone;
    missedCountMap.set(key, (missedCountMap.get(key) || 0) + 1);
  }

  // فقط تماس موفق بعدی، پیگیری محسوب می‌شود؛ تلاش خروجیِ بی‌پاسخ پیگیری موفق نیست.
  // اگر تاریخ/ساعت قابل اتکا وجود نداشته باشد، ترتیب زمانی حدس زده نمی‌شود.
  const callMoment = (call) => {
    const ts = Number(call?.ts);
    if (Number.isFinite(ts) && ts > 0) return ts;
    const date = normalizeJalaliDateStr(call?.date);
    const time = extractTimeHHMM(call?.time, call?.date);
    if (!date || !time) return null;
    const [jy, jm, jd] = date.split('/').map(Number);
    const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
    const [hh, mm] = time.split(':').map(Number);
    return Date.UTC(gy, gm - 1, gd, hh, mm);
  };
  const callbackMomentsByPhone = new Map();
  for (const c of allCalls) {
    if (!c?.phone || isCallMissed(c)) continue;
    const moment = callMoment(c);
    if (moment === null) continue;
    const list = callbackMomentsByPhone.get(c.phone) || [];
    list.push(moment);
    callbackMomentsByPhone.set(c.phone, list);
  }

  const rows = missedCalls.map((c) => {
    const missedMoment = callMoment(c);
    const moments = c.phone ? callbackMomentsByPhone.get(c.phone) || [] : [];
    const calledBack = missedMoment !== null && moments.some((moment) => moment > missedMoment);
    return {
      ...c,
      missedCountForPhone: missedCountMap.get(c.phone || c.displayPhone) || 1,
      calledBack,
    };
  });

  return {
    rows,
    missedTotal: rows.length,
    inboundTotal: inboundCalls.length,
    inboundAnswered,
    inboundMissed,
    answerRatePct,
    calledBackCount: rows.filter((r) => r.calledBack).length,
  };
}

/**
 * آمار عملکرد به تفکیک اپراتور
 */
export function buildOperatorStats(calls) {
  const map = new Map();
  for (const c of calls) {
    const op = String(c.operator || '').trim() || 'نامشخص';
    if (!map.has(op)) {
      map.set(op, {
        operator: op,
        total: 0,
        answered: 0,
        missed: 0,
        outbound: 0,
        durationSum: 0,
        durationCount: 0,
        calls: [],
      });
    }
    const row = map.get(op);
    row.total += 1;
    row.calls.push(c);
    const cls = classifyStack(c);
    row[cls] += 1;
    if (Number(c.durationSec) > 0) {
      row.durationSum += Number(c.durationSec);
      row.durationCount += 1;
    }
  }

  return Array.from(map.values())
    .map((r) => ({
      ...r,
      avgDurationSec: r.durationCount > 0 ? Math.round(r.durationSum / r.durationCount) : 0,
      missedRatePct: r.total > 0 ? Math.round((r.missed / r.total) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);
}

/**
 * اثر تماس بر سفارش: فاصله آخرین تماس تا اولین سفارش بعدی (۰ تا maxDays روز)
 */
export function buildCallToOrderImpact(filteredCalls, orders = [], omMap = {}, maxDays = 30) {
  const callsByPhone = new Map();
  for (const c of filteredCalls) {
    if (!c.phone || !c.date) continue;
    const list = callsByPhone.get(c.phone) || [];
    list.push(c);
    callsByPhone.set(c.phone, list);
  }
  for (const list of callsByPhone.values()) {
    list.sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`));
  }

  const validOrders = (orders || [])
    .filter((o) => !o.archived && o.status !== 'cancelled' && !omMap[o.id]?.cancelled)
    .map((o) => ({
      order: o,
      phone: toCanonicalPhone(o.phone),
      date: normalizeJalaliDateStr(o.date),
      amount: orderAmountToman(o),
    }))
    .filter((x) => x.phone && x.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const histogram = Array.from({ length: maxDays + 1 }, (_, day) => ({
    day,
    label: day === 0 ? 'همان‌روز' : `${faNumber(day)} روز`,
    count: 0,
    sales: 0,
    orders: [],
    calls: [],
  }));

  const convertedPhones = new Set();
  const attributedOrders = [];
  let attributedSales = 0;

  // برای هر شماره، هر تماس را به اولین سفارش بعدی یا هر سفارش را به آخرین تماس قبلی (۰ تا ۳۰ روز) نگاشت می‌کنیم
  for (const item of validOrders) {
    const pCalls = callsByPhone.get(item.phone);
    if (!pCalls || !pCalls.length) continue;

    // آخرین تماس قبل یا هم‌زمان با تاریخ سفارش
    let bestCall = null;
    let bestDiff = null;
    for (const c of pCalls) {
      const diff = daysBetweenJalali(c.date, item.date);
      if (diff !== null && diff >= 0 && diff <= maxDays) {
        if (bestDiff === null || diff <= bestDiff) {
          bestDiff = diff;
          bestCall = c;
        }
      }
    }

    if (bestCall && bestDiff !== null) {
      convertedPhones.add(item.phone);
      attributedSales += item.amount;
      attributedOrders.push({ order: item.order, call: bestCall, lagDays: bestDiff, amount: item.amount });
      const bin = histogram[bestDiff];
      bin.count += 1;
      bin.sales += item.amount;
      bin.orders.push(item.order);
      if (!bin.calls.some((x) => x.id === bestCall.id)) bin.calls.push(bestCall);
    }
  }

  const calledPhonesCount = callsByPhone.size;
  const convertedPhonesCount = convertedPhones.size;
  const conversionRatePct = calledPhonesCount > 0 ? Math.round((convertedPhonesCount / calledPhonesCount) * 100) : 0;

  return {
    calledPhonesCount,
    convertedPhonesCount,
    conversionRatePct,
    attributedOrderCount: attributedOrders.length,
    attributedSales,
    histogram,
    attributedOrders,
  };
}

function formatDurationSec(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  if (n === 0) return '۰ ثانیه';
  if (n < 60) return `${faNumber(n)} ثانیه`;
  const m = Math.floor(n / 60);
  const s = n % 60;
  return s > 0 ? `${faNumber(m)} دقیقه و ${faNumber(s)} ثانیه` : `${faNumber(m)} دقیقه`;
}

/**
 * نمودار ستونی انباشته SVG (پاسخ‌داده / بی‌پاسخ / خروجی) — کاملاً سازگار با CSP بدون inline style
 */
export function buildStackedCallSvg(buckets, { chartKind = 'hourly', includeUnknown = null } = {}) {
  const items = includeUnknown && includeUnknown.total > 0 ? [...buckets, includeUnknown] : [...buckets];
  const isFit = chartKind === 'weekday';
  const maxVal = Math.max(1, ...items.map((b) => b.total));
  const barW = chartKind === 'hourly' ? 20 : 34;
  const gap = chartKind === 'hourly' ? 6 : 10;
  const padX = isFit ? 10 : 16;
  const topPad = 18;
  const plotH = 128;
  const bottomPad = 28;
  const width = Math.max(
    isFit ? 310 : 320,
    padX * 2 + items.length * barW + Math.max(0, items.length - 1) * gap
  );
  const height = topPad + plotH + bottomPad;

  const barsSvg = items
    .map((b, idx) => {
      const x = padX + idx * (barW + gap);
      const hAns = Math.round((b.answered / maxVal) * plotH);
      const hMiss = Math.round((b.missed / maxVal) * plotH);
      const hOut = Math.round((b.outbound / maxVal) * plotH);
      const baseY = topPad + plotH;

      const yAns = baseY - hAns;
      const yMiss = yAns - hMiss;
      const yOut = yMiss - hOut;
      const totalY = Math.min(yAns, yMiss, yOut);

      return `
        <g class="svg-clickable" data-call-drill-kind="${esc(chartKind)}" data-call-drill-key="${esc(b.key)}" tabindex="0" role="button" aria-label="${esc(b.label)}: ${faNumber(b.total)} تماس">
          <title>${esc(b.label)} — کل: ${faNumber(b.total)} | پاسخ‌داده: ${faNumber(b.answered)} | بی‌پاسخ: ${faNumber(b.missed)} | خروجی: ${faNumber(b.outbound)}</title>
          <rect x="${x}" y="${topPad}" width="${barW}" height="${plotH}" fill="transparent"></rect>
          ${hAns > 0 ? `<rect class="svg-bar-ans" x="${x}" y="${yAns}" width="${barW}" height="${hAns}" rx="2"></rect>` : ''}
          ${hMiss > 0 ? `<rect class="svg-bar-miss" x="${x}" y="${yMiss}" width="${barW}" height="${hMiss}" rx="2"></rect>` : ''}
          ${hOut > 0 ? `<rect class="svg-bar-out" x="${x}" y="${yOut}" width="${barW}" height="${hOut}" rx="2"></rect>` : ''}
          ${b.total > 0 ? `<text class="svg-val-text" x="${x + barW / 2}" y="${Math.max(12, totalY - 4)}" text-anchor="middle">${faNumber(b.total)}</text>` : ''}
          <text class="svg-axis-text${isFit ? ' svg-axis-text-sm' : ''}" x="${x + barW / 2}" y="${baseY + 16}" text-anchor="middle">${esc(b.label)}</text>
        </g>`;
    })
    .join('');

  return `
    <div class="svg-chart-scroll${isFit ? ' is-fit' : ''}">
      <svg class="svg-call-chart${isFit ? ' svg-call-chart-fit' : ''}" viewBox="0 0 ${width} ${height}" ${isFit ? 'width="100%"' : `width="${width}" height="${height}"`} role="img" aria-label="نمودار توزیع تماس‌ها">
        <line class="svg-axis-line" x1="${padX}" y1="${topPad + plotH}" x2="${width - padX}" y2="${topPad + plotH}"></line>
        ${barsSvg}
      </svg>
    </div>
    <div class="svg-legend small">
      <span><i class="legend-dot svg-bar-ans"></i> پاسخ‌داده ورودی</span>
      <span><i class="legend-dot svg-bar-miss"></i> بی‌پاسخ</span>
      <span><i class="legend-dot svg-bar-out"></i> خروجی</span>
    </div>
  `;
}

/**
 * نمودار هیستوگرام فاصله تماس تا سفارش (۰ تا ۳۰ روز)
 */
export function buildHistogramSvg(histogram) {
  const maxVal = Math.max(1, ...histogram.map((b) => b.count));
  const barW = 14;
  const gap = 5;
  const padX = 14;
  const topPad = 18;
  const plotH = 112;
  const bottomPad = 26;
  const width = padX * 2 + histogram.length * (barW + gap);
  const height = topPad + plotH + bottomPad;

  const barsSvg = histogram
    .map((b, idx) => {
      const x = padX + idx * (barW + gap);
      const h = b.count > 0 ? Math.max(4, Math.round((b.count / maxVal) * plotH)) : 0;
      const baseY = topPad + plotH;
      const y = baseY - h;
      const showLabel = idx === 0 || idx % 5 === 0 || idx === histogram.length - 1;
      return `
        <g class="svg-clickable" data-call-drill-kind="impact" data-call-drill-key="${idx}" tabindex="0" role="button" aria-label="روز ${faNumber(idx)}: ${faNumber(b.count)} سفارش">
          <title>${esc(b.label)} — ${faNumber(b.count)} سفارش (${formatToman(b.sales)})</title>
          <rect x="${x}" y="${topPad}" width="${barW}" height="${plotH}" fill="transparent"></rect>
          ${h > 0 ? `<rect class="svg-bar-hist" x="${x}" y="${y}" width="${barW}" height="${h}" rx="2"></rect>` : ''}
          ${b.count > 0 ? `<text class="svg-val-text" x="${x + barW / 2}" y="${Math.max(12, y - 3)}" text-anchor="middle">${faNumber(b.count)}</text>` : ''}
          ${showLabel ? `<text class="svg-axis-text" x="${x + barW / 2}" y="${baseY + 15}" text-anchor="middle">${faNumber(idx)}</text>` : ''}
        </g>`;
    })
    .join('');

  return `
    <div class="svg-chart-scroll">
      <svg class="svg-call-chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="هیستوگرام فاصله تماس تا خرید">
        <line class="svg-axis-line" x1="${padX}" y1="${topPad + plotH}" x2="${width - padX}" y2="${topPad + plotH}"></line>
        ${barsSvg}
      </svg>
    </div>
  `;
}

/**
 * مودال نمایش لیست دقیق تماس‌های یک سطل (کلیک روی ستون نمودار یا ردیف اپراتور)
 */
function openCallsDrilldownDialog(title, calls, { onOpenProfile, onRegisterCallback } = {}) {
  openDialog({
    title: `${title} (${faNumber(calls.length)} تماس)`,
    html: calls.length
      ? `
        <div class="stack scroll-y-lg">
          ${calls
            .slice(0, 120)
            .map(
              (c) => `
            <article class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${c.direction === 'inbound' ? '📲' : '📞'} ${esc(c.customerName)}</strong>
                  <div class="small muted">
                    <span class="ltr">${esc(c.displayPhone)}</span> · ${displayJalali(c.date)} ${c.time ? `ساعت ${esc(c.time)}` : '(ساعت نامشخص)'} · اپراتور: ${esc(c.operator)}
                    ${c.durationSec > 0 ? ` · مدت: ${esc(formatDurationSec(c.durationSec))}` : ''}
                  </div>
                </div>
                <span class="pill ${c.missed ? 'pill-bad' : c.direction === 'outbound' ? 'pill-info' : 'pill-ok'}">${esc(c.result)}</span>
              </div>
              <div class="small">${esc(c.topic)}${c.summary ? ` — ${esc(c.summary)}` : ''}</div>
              <div class="order-actions">
                ${c.phone ? `<button type="button" class="btn btn-sm" data-drill-prof="${esc(c.phone)}">پروفایل</button>` : ''}
                ${c.phone ? `<button type="button" class="btn btn-sm btn-gold" data-drill-cb="${esc(c.displayPhone)}" data-drill-name="${esc(c.customerName)}">✍️ ثبت تماس مجدد</button>` : ''}
              </div>
            </article>`
            )
            .join('')}
        </div>
      `
      : '<div class="empty-state"><strong>تماسی در این سطل وجود ندارد.</strong></div>',
    onMount(body, close) {
      body.querySelectorAll('[data-drill-prof]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          onOpenProfile?.(btn.dataset.drillProf);
        });
      });
      body.querySelectorAll('[data-drill-cb]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          onRegisterCallback?.({
            phone: btn.dataset.drillCb,
            name: btn.dataset.drillName,
            direction: 'outbound',
            topic: 'پیگیری سفارش و ارسال',
          });
        });
      });
    },
  });
}

/**
 * تولید HTML کامل داشبورد ۶گانه تحلیل تماس‌ها برای استفاده مشترک در CRM و مشتریان
 */
export function renderCallAnalyticsDashboardHtml({
  rangeState,
  hourly,
  weekday,
  missedReport,
  operatorStats,
  impact,
  totalFiltered,
  idPrefix = 'ca',
  mode = 'full', // 'full' | 'impact_only'
}) {
  const presets = [
    { key: '7d', label: '۷ روز اخیر' },
    { key: '30d', label: '۳۰ روز اخیر' },
    { key: 'month', label: 'ماه جاری' },
    { key: 'all', label: 'همه بازه' },
    { key: 'custom', label: 'بازه دلخواه' },
  ];

  const filterBar = `
    <section class="panel">
      <div class="panel-header">
        <h3>📅 بازه زمانی تحلیل تماس‌ها (${faNumber(totalFiltered)} تماس)</h3>
        <div class="chip-bar">
          ${presets
            .map(
              (p) => `<button type="button" class="chip ${rangeState.preset === p.key ? 'active' : ''}" data-ca-preset="${esc(p.key)}">${esc(p.label)}</button>`
            )
            .join('')}
        </div>
      </div>
      ${
        rangeState.preset === 'custom'
          ? `<div class="toolbar mt-2">
               <input class="input ltr w-date" id="${esc(idPrefix)}-from" placeholder="از تاریخ (۱۴۰۵/۰۱/۰۱)" value="${esc(rangeState.from || '')}" />
               <button type="button" class="btn btn-sm" data-jalali-trigger="${esc(idPrefix)}-from" aria-label="تقویم شروع">📅</button>
               <input class="input ltr w-date" id="${esc(idPrefix)}-to" placeholder="تا تاریخ (۱۴۰۵/۰۱/۳۱)" value="${esc(rangeState.to || '')}" />
               <button type="button" class="btn btn-sm" data-jalali-trigger="${esc(idPrefix)}-to" aria-label="تقویم پایان">📅</button>
               <button type="button" class="btn btn-primary btn-sm" data-ca-apply="1">اعمال بازه</button>
             </div>`
          : ''
      }
    </section>
  `;

  const impactSection = `
    <section class="panel">
      <div class="panel-header">
        <h3>💰 اثر تماس بر سفارش (۰ تا ۳۰ روز پس از تماس)</h3>
        <span class="small muted">کلیک روی هر ستون = نمایش تماس‌ها و سفارش‌های آن روز</span>
      </div>
      <div class="kpi-grid">
        <div class="kpi-card info"><span class="kpi-label">مخاطبین تماس‌گرفته‌شده</span><strong class="kpi-value">${faNumber(impact.calledPhonesCount)} نفر</strong></div>
        <div class="kpi-card ok"><span class="kpi-label">نرخ تبدیل ۳۰ روزه</span><strong class="kpi-value">${faNumber(impact.conversionRatePct)}٪</strong><span class="kpi-sub">${faNumber(impact.convertedPhonesCount)} خریدار تبدیل‌شده</span></div>
        <div class="kpi-card gold-bar"><span class="kpi-label">درآمد منتسب به تماس‌ها</span><strong class="kpi-value">${formatToman(impact.attributedSales)}</strong><span class="kpi-sub">${faNumber(impact.attributedOrderCount)} سفارش</span></div>
      </div>
      <div class="mt-2">${buildHistogramSvg(impact.histogram)}</div>
    </section>
  `;

  if (mode === 'impact_only') {
    return `${filterBar}${impactSection}`;
  }

  return `
    ${filterBar}
    <section class="kpi-grid">
      <div class="kpi-card info"><span class="kpi-label">کل تماس‌های بازه</span><strong class="kpi-value">${faNumber(totalFiltered)}</strong></div>
      <div class="kpi-card ok">
        <span class="kpi-label">نرخ پاسخ‌گویی ورودی</span>
        <strong class="kpi-value">${faNumber(missedReport.answerRatePct)}٪</strong>
        <span class="kpi-sub">${faNumber(missedReport.inboundAnswered)} پاسخ از ${faNumber(missedReport.inboundTotal)} ورودی</span>
      </div>
      <div class="kpi-card bad">
        <span class="kpi-label">تماس‌های بی‌پاسخ</span>
        <strong class="kpi-value">${faNumber(missedReport.missedTotal)}</strong>
        <span class="kpi-sub">${faNumber(missedReport.calledBackCount)} مورد تماس مجدد شد</span>
      </div>
      <div class="kpi-card gold-bar">
        <span class="kpi-label">تبدیل ۳۰ روزه تماس ← خرید</span>
        <strong class="kpi-value">${faNumber(impact.conversionRatePct)}٪</strong>
        <span class="kpi-sub">${formatToman(impact.attributedSales)}</span>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🕒 توزیع ساعتی تماس‌ها (۰ تا ۲۳)</h3>
        <span class="small muted">کلیک روی هر ستون = لیست تماس‌های همان ساعت${hourly.unknown.total ? ` · ${faNumber(hourly.unknown.total)} مورد بدون ساعت در «نامشخص»` : ''}</span>
      </div>
      ${buildStackedCallSvg(hourly.buckets, { chartKind: 'hourly', includeUnknown: hourly.unknown })}
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📆 توزیع روز هفته تماس‌ها (شنبه تا جمعه)</h3>
        <span class="small muted">کلیک روی هر ستون = لیست تماس‌های همان روز</span>
      </div>
      ${buildStackedCallSvg(weekday.buckets, { chartKind: 'weekday', includeUnknown: weekday.unknown })}
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📵 تماس‌های از دست رفته (${faNumber(missedReport.missedTotal)})</h3>
        <span class="small muted">نرخ پاسخ‌گویی ورودی: ${faNumber(missedReport.answerRatePct)}٪</span>
      </div>
      ${
        missedReport.rows.length
          ? `<div class="ca-missed-cards">
              ${missedReport.rows
                .slice(0, 60)
                .map(
                  (r) => `
                <article class="ca-missed-card">
                  <div class="ca-mc-head">
                    <div class="ca-mc-who">
                      <strong>${esc(r.customerName)}</strong>
                      <span class="small muted ltr mono">${esc(r.displayPhone)}</span>
                    </div>
                    <span class="pill ${r.missedCountForPhone > 1 ? 'pill-bad' : 'pill-warn'}">${faNumber(r.missedCountForPhone)} بار</span>
                  </div>
                  <div class="ca-mc-meta small">
                    <span>${displayJalali(r.date)} ${r.time ? `<span class="ltr">${esc(r.time)}</span>` : '<span class="muted">نامشخص</span>'}</span>
                    ${r.calledBack ? '<span class="pill pill-ok">✓ تماس مجدد شد</span>' : '<span class="pill pill-bad">نیازمند تماس مجدد</span>'}
                  </div>
                  <div class="ca-mc-acts">
                    <button type="button" class="btn btn-sm btn-gold" data-ca-callback="${esc(r.displayPhone)}" data-ca-cbname="${esc(r.customerName)}">✍️ ثبت تماس مجدد</button>
                    ${r.phone ? `<button type="button" class="btn btn-sm" data-open-profile="${esc(r.phone)}">پروفایل</button>` : ''}
                  </div>
                </article>`
                )
                .join('')}
            </div>
            <div class="table-wrap ca-missed-table">
              <table class="data-table">
                <thead>
                  <tr><th>مشتری / شماره</th><th>تاریخ و ساعت</th><th>دفعات بی‌پاسخ</th><th>وضعیت تماس مجدد</th><th>عملیات</th></tr>
                </thead>
                <tbody>
                  ${missedReport.rows
                    .slice(0, 60)
                    .map(
                      (r) => `
                    <tr>
                      <td><strong>${esc(r.customerName)}</strong><div class="small muted ltr">${esc(r.displayPhone)}</div></td>
                      <td>${displayJalali(r.date)} ${r.time ? `<span class="ltr">${esc(r.time)}</span>` : '<span class="muted">نامشخص</span>'}</td>
                      <td><span class="pill ${r.missedCountForPhone > 1 ? 'pill-bad' : 'pill-warn'}">${faNumber(r.missedCountForPhone)} بار</span></td>
                      <td>${r.calledBack ? '<span class="pill pill-ok">✓ تماس مجدد شد</span>' : '<span class="pill pill-bad">نیازمند تماس مجدد</span>'}</td>
                      <td>
                        <div class="toolbar">
                          <button type="button" class="btn btn-sm btn-gold" data-ca-callback="${esc(r.displayPhone)}" data-ca-cbname="${esc(r.customerName)}">✍️ ثبت تماس مجدد</button>
                          ${r.phone ? `<button type="button" class="btn btn-sm" data-open-profile="${esc(r.phone)}">پروفایل</button>` : ''}
                        </div>
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state"><strong>عالی! 🎉</strong><span>تماس بی‌پاسخی در این بازه ثبت نشده است.</span></div>'
      }
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>👤 عملکرد اپراتورها (${faNumber(operatorStats.length)})</h3>
        <span class="small muted">کلیک روی هر ردیف = مشاهده تماس‌های همان اپراتور</span>
      </div>
      ${
        operatorStats.length
          ? `<div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>اپراتور</th><th>کل تماس‌ها</th><th>پاسخ‌داده / خروجی</th><th>بی‌پاسخ</th><th>درصد بی‌پاسخ</th><th>میانگین مدت</th></tr>
                </thead>
                <tbody>
                  ${operatorStats
                    .map(
                      (op, idx) => `
                    <tr class="clickable-row" data-call-drill-kind="operator" data-call-drill-key="${idx}" tabindex="0">
                      <td><strong>${esc(op.operator)}</strong></td>
                      <td><strong>${faNumber(op.total)}</strong></td>
                      <td>${faNumber(op.answered + op.outbound)}</td>
                      <td>${faNumber(op.missed)}</td>
                      <td><span class="pill ${op.missedRatePct >= 25 ? 'pill-bad' : op.missedRatePct > 0 ? 'pill-warn' : 'pill-ok'}">${faNumber(op.missedRatePct)}٪</span></td>
                      <td>${esc(formatDurationSec(op.avgDurationSec))}</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<p class="small muted">تماسی برای تحلیل اپراتورها در این بازه وجود ندارد.</p>'
      }
    </section>

    ${impactSection}
  `;
}

/**
 * اتصال رویدادهای داشبورد تحلیل تماس (تغییر بازه، کلیک ستون‌ها، کلیک اپراتور، ثبت تماس مجدد)
 */
export function bindCallAnalyticsDashboardEvents(
  root,
  { rangeState, hourly, weekday, operatorStats, impact, idPrefix = 'ca', onRerender, onOpenProfile, onRegisterCallback }
) {
  root.querySelectorAll('[data-ca-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rangeState.preset = btn.dataset.caPreset;
      onRerender();
    });
  });

  root.querySelector('[data-ca-apply]')?.addEventListener('click', () => {
    rangeState.from = root.querySelector(`#${idPrefix}-from`)?.value?.trim() || '';
    rangeState.to = root.querySelector(`#${idPrefix}-to`)?.value?.trim() || '';
    onRerender();
  });

  root.querySelectorAll('[data-ca-callback]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onRegisterCallback?.({
        phone: btn.dataset.caCallback,
        name: btn.dataset.caCbname,
        direction: 'outbound',
        topic: 'پیگیری سفارش و ارسال',
      });
    });
  });

  const handleDrill = (el) => {
    const kind = el.dataset.callDrillKind;
    const key = el.dataset.callDrillKey;
    if (kind === 'hourly') {
      const bucket = key === 'unknown' ? hourly.unknown : hourly.buckets.find((b) => b.key === key);
      if (bucket) {
        const title = key === 'unknown' ? 'تماس‌های بدون ساعت ثبت‌شده' : `تماس‌های ساعت ${faNumber(Number(key))}:۰۰ تا ${faNumber(Number(key))}:۵۹`;
        openCallsDrilldownDialog(title, bucket.calls, { onOpenProfile, onRegisterCallback });
      }
    } else if (kind === 'weekday') {
      const bucket = key === 'unknown' ? weekday.unknown : weekday.buckets.find((b) => b.key === key);
      if (bucket) {
        openCallsDrilldownDialog(`تماس‌های روز ${bucket.label}`, bucket.calls, { onOpenProfile, onRegisterCallback });
      }
    } else if (kind === 'operator') {
      const op = operatorStats[Number(key)];
      if (op) {
        openCallsDrilldownDialog(`تماس‌های اپراتور: ${op.operator}`, op.calls, { onOpenProfile, onRegisterCallback });
      }
    } else if (kind === 'impact') {
      const bin = impact.histogram[Number(key)];
      if (bin) {
        openCallsDrilldownDialog(
          `تماس‌های منجر به سفارش با فاصله ${bin.label} (${faNumber(bin.count)} سفارش · ${formatToman(bin.sales)})`,
          bin.calls,
          { onOpenProfile, onRegisterCallback }
        );
      }
    }
  };

  root.querySelectorAll('[data-call-drill-kind]').forEach((el) => {
    el.addEventListener('click', () => handleDrill(el));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleDrill(el);
      }
    });
  });
}

/**
 * کش نسخه‌محور برای تمام تحلیل‌های تماس‌ها (ساعتی، روز هفته، بی‌پاسخ‌ها، عملکرد اپراتورها، اثر بر فروش)
 * فقط وقتی rev، طول سفارش‌ها/تماس‌ها یا نسخه crm تغییر کند دوباره محاسبه می‌شود.
 */
export function getCachedCallAnalyticsBundle(
  state,
  crmData,
  crmVersion,
  rangeState,
  idPrefix = 'crmca'
) {
  const verKey = buildDataVersionKey([
    state?.rev,
    state?.orders?.length || 0,
    state?.calls?.length || 0,
    crmVersion ?? '',
    crmData?.pbxCalls?.length || 0,
    toJalaliISO(),
  ]);
  const unifiedCalls = CALL_ANALYTICS_CACHE.getOrCompute(verKey, 'unifiedCalls', () =>
    collectUnifiedCalls(state, crmData)
  );
  const rangeKey = buildDataVersionKey([
    'range',
    rangeState?.preset || '30d',
    rangeState?.from || '',
    rangeState?.to || '',
  ]);
  const computed = CALL_ANALYTICS_CACHE.getOrCompute(verKey, rangeKey, () => {
    const filteredCalls = filterCallsByRange(unifiedCalls, rangeState);
    return {
      filteredCalls,
      hourly: buildHourlyDistribution(filteredCalls),
      weekday: buildWeekdayDistribution(filteredCalls),
      missedReport: buildMissedCallsReport(filteredCalls, unifiedCalls),
      operatorStats: buildOperatorStats(filteredCalls),
      impact: buildCallToOrderImpact(filteredCalls, state?.orders || [], crmData?.om || {}, 30),
    };
  });
  return {
    filteredCalls: computed.filteredCalls,
    analyticsBundle: {
      rangeState,
      hourly: computed.hourly,
      weekday: computed.weekday,
      missedReport: computed.missedReport,
      operatorStats: computed.operatorStats,
      impact: computed.impact,
      totalFiltered: computed.filteredCalls.length,
      idPrefix,
    },
  };
}


