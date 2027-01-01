/**
 * هوش مدیریتی و گزارش فعالیت دقیق پرسنل (کاملاً مبتنی بر قوانین و داده‌های واقعی اپ — بدون سرویس AI بیرونی)
 * - پشتیبانی از بازه‌های جلالی: روز (day)، هفته (week)، ماه (month) و مقایسه با دوره‌ی قبل
 * - تفکیک فعالیت‌ها: ثبت سفارش، ویرایش سفارش، تماس، چت، ورود، خطاها، اولین و آخرین فعالیت، ساعت‌های فعال
 * - فهرست همکاران متصل به ربات بله و خروجی CSV ایمن (sanitizeCsvCell)
 */
import { operatorMatches } from './permissions.mjs';

const DAY_MS = 86_400_000;
const TEHRAN_OFFSET_MS = 210 * 60_000;

export const REPORT_PERIODS = Object.freeze({
  day: { key: 'day', days: 1, label: 'امروز' },
  week: { key: 'week', days: 7, label: '۷ روز اخیر' },
  month: { key: 'month', days: 30, label: '۳۰ روز اخیر' },
});

export function normalizeReportPeriod(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (k === 'day' || k === 'today') return 'day';
  if (k === 'month' || k === '30d') return 'month';
  return 'week';
}

export function sanitizeCsvCell(value) {
  let s = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function parseJalaliDayNumber(str) {
  const m = String(str || '').trim().match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (!jy || jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  const monthDays = jm <= 6 ? (jm - 1) * 31 : 6 * 31 + (jm - 7) * 30;
  return jy * 365 + monthDays + jd;
}

function nowJalaliApproxDay(nowMs = Date.now()) {
  try {
    const fmt = new Intl.DateTimeFormat('en-US-u-ca-persian', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'Asia/Tehran',
    });
    const parts = fmt.formatToParts(new Date(nowMs));
    const y = Number(parts.find((p) => p.type === 'year')?.value || 0);
    const m = Number(parts.find((p) => p.type === 'month')?.value || 0);
    const d = Number(parts.find((p) => p.type === 'day')?.value || 0);
    if (y > 1300 && m >= 1 && d >= 1) {
      const monthDays = m <= 6 ? (m - 1) * 31 : 6 * 31 + (m - 7) * 30;
      return y * 365 + monthDays + d;
    }
  } catch {
    /* fallback */
  }
  return null;
}

function tehranHour(tsMs) {
  const d = new Date(Number(tsMs) + TEHRAN_OFFSET_MS);
  return d.getUTCHours();
}

function tehranStartOfDayMs(nowMs) {
  const shifted = Number(nowMs) + TEHRAN_OFFSET_MS;
  const startShifted = Math.floor(shifted / DAY_MS) * DAY_MS;
  return startShifted - TEHRAN_OFFSET_MS;
}

export function getPeriodWindow(periodKey = 'week', nowMs = Date.now()) {
  const p = REPORT_PERIODS[normalizeReportPeriod(periodKey)] || REPORT_PERIODS.week;
  const curEnd = nowMs;
  const curStart = p.key === 'day' ? tehranStartOfDayMs(nowMs) : nowMs - p.days * DAY_MS;
  const prevEnd = curStart - 1;
  const prevStart = curStart - p.days * DAY_MS;
  return { ...p, curStart, curEnd, prevStart, prevEnd };
}

function dayDiffFromToday(dateStr, createdAt, todayDay, nowMs) {
  if (createdAt && Number(createdAt) > 0) {
    return Math.floor((nowMs - Number(createdAt)) / DAY_MS);
  }
  const d = parseJalaliDayNumber(dateStr);
  if (d !== null && todayDay !== null) return todayDay - d;
  return null;
}

function inWindowByTsOrDate(tsRaw, dateStr, win, todayDay, nowMs) {
  const ts = Number(tsRaw || 0);
  if (ts > 1e11) {
    if (ts >= win.curStart && ts <= win.curEnd) return 'cur';
    if (ts >= win.prevStart && ts <= win.prevEnd) return 'prev';
    return '';
  }
  const diff = dayDiffFromToday(dateStr, 0, todayDay, nowMs);
  if (diff === null || diff < 0) return '';
  if (diff < win.days) return 'cur';
  if (diff < win.days * 2) return 'prev';
  return '';
}

function calcPct(num, den) {
  if (!den || den <= 0) return 0;
  return Math.round((Number(num || 0) / Number(den)) * 100);
}

function calcTrendPct(cur, prev) {
  if (prev <= 0) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 100);
}

function normKey(raw) {
  return String(raw || '').replace(/\u064a/g, '\u06cc').replace(/\u0643/g, '\u06a9').trim().toLowerCase();
}

function classifyAuditEvent(ev) {
  const name = String(ev?.event || '').toLowerCase();
  const status = String(ev?.status || '').toLowerCase();
  const isErr = status === 'fail' || status === 'error' || status === 'bad_origin' || name.includes('fail') || name === 'forbidden_403' || name.includes('error');
  if (name === 'login_ok' || name === 'login_fail' || name === 'login') return { kind: 'login', isErr };
  if (name.includes('chat') || name.includes('message') || name.includes('attachment')) return { kind: 'chat', isErr };
  if (name.includes('order_create') || name === 'link_order') return { kind: 'orderCreate', isErr };
  if (name.includes('order_edit') || name.includes('order_update') || name.includes('workflow')) return { kind: 'orderEdit', isErr };
  if (name.includes('call') || name.includes('followup')) return { kind: 'call', isErr };
  return { kind: 'other', isErr };
}

export function computeStaffManagementReport(
  db = {},
  { nowMs = Date.now(), accountsUsers = [], period = 'week', auditEntries = [], baleLinks = [] } = {}
) {
  const pub = db?.publicPart || {};
  const priv = db?.privatePart || {};
  const orders = Array.isArray(pub.orders) ? pub.orders.filter((o) => o && !o.archived) : [];
  const calls = Array.isArray(priv.calls) ? priv.calls : [];
  const pbxCalls = Array.isArray(priv.crmData?.pbxCalls) ? priv.crmData.pbxCalls : [];
  const promises = Array.isArray(priv.crmData?.promises) ? priv.crmData.promises : [];
  const tasks = Array.isArray(priv.teamChat?.tasks) ? priv.teamChat.tasks : [];
  const teamMessages = Array.isArray(priv.teamChat?.messages) ? priv.teamChat.messages : [];
  const supportThreads = Array.isArray(priv.supportChat?.threads) ? priv.supportChat.threads : [];
  const todayDay = nowJalaliApproxDay(nowMs);
  const win = getPeriodWindow(period, nowMs);

  // نگاشت ایمیل به نام کاربر برای تطبیق دقیق لاگ‌های ممیزی
  const emailToName = new Map();
  const namesMap = new Map();
  const addName = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean || clean === 'نامشخص' || clean === 'خط فروش' || clean === 'unknown' || clean === 'سیستم' || clean.toLowerCase() === 'system') return;
    const key = normKey(clean);
    if (!namesMap.has(key)) namesMap.set(key, clean);
  };
  for (const u of accountsUsers || []) {
    if (u?.name) addName(u.name);
    if (u?.email && u?.name) emailToName.set(String(u.email).trim().toLowerCase(), String(u.name).trim());
  }
  for (const u of pub.users || []) {
    if (u?.name) addName(u.name);
    if (u?.email && u?.name && !emailToName.has(String(u.email).toLowerCase())) {
      emailToName.set(String(u.email).trim().toLowerCase(), String(u.name).trim());
    }
  }
  for (const bl of baleLinks || []) if (bl?.userName) addName(bl.userName);
  for (const t of tasks) if (t?.assignee) addName(t.assignee);
  for (const o of orders) if (o?.seller) addName(o.seller);
  for (const c of calls) if (c?.operator || c?.op) addName(c.operator || c.op);
  for (const p of promises) if (p?.operator || p?.op) addName(p.operator || p.op);
  for (const m of teamMessages) if (m?.sender) addName(m.sender);

  const actorMatchesName = (actorRaw, name) => {
    const actor = String(actorRaw || '').trim();
    if (!actor || actor === 'سیستم' || actor.toLowerCase() === 'system') return false;
    const mapped = emailToName.get(actor.toLowerCase());
    if (mapped && operatorMatches(mapped, name)) return true;
    return operatorMatches(actor, name);
  };

  // تشخیص اشتباه‌های کل داده: ثبت تکراری سفارش و بارکد تکراری/نامعتبر
  const dupOrderMap = new Map();
  const barcodeMap = new Map();
  let totalBarcodeMismatches = 0;
  let totalDuplicateOrders = 0;

  for (const o of orders) {
    const ph = String(o.phone || '').replace(/\D+/g, '').slice(-10);
    const pr = String(o.product || '').trim().toLowerCase();
    const amt = Math.round(Number(o.amount) || 0);
    const dt = String(o.date || '').trim();
    if (ph && amt > 0 && dt) {
      const sig = `${dt}|${ph}|${pr}|${amt}`;
      const list = dupOrderMap.get(sig) || [];
      list.push(o);
      dupOrderMap.set(sig, list);
    }
    const bc = String(o.barcode || o.trackingCode || '').replace(/\D+/g, '');
    if (bc) {
      if (bc.length > 0 && bc.length !== 24 && bc.length < 10) {
        totalBarcodeMismatches += 1;
      } else {
        const list = barcodeMap.get(bc) || [];
        list.push(o);
        barcodeMap.set(bc, list);
      }
    }
  }
  const dupSellers = new Map();
  for (const group of dupOrderMap.values()) {
    if (group.length > 1) {
      totalDuplicateOrders += group.length - 1;
      for (const o of group.slice(1)) {
        if (o.seller) dupSellers.set(o.seller, (dupSellers.get(o.seller) || 0) + 1);
      }
    }
  }
  const bcMismatchSellers = new Map();
  for (const group of barcodeMap.values()) {
    if (group.length > 1) {
      totalBarcodeMismatches += group.length - 1;
      for (const o of group.slice(1)) {
        if (o.seller) bcMismatchSellers.set(o.seller, (bcMismatchSellers.get(o.seller) || 0) + 1);
      }
    }
  }

  const allNames = Array.from(namesMap.values());
  const staffRows = [];
  const alerts = [];
  const safeAudits = Array.isArray(auditEntries) ? auditEntries : [];
  const safeBaleLinks = Array.isArray(baleLinks) ? baleLinks : [];

  for (const name of allNames) {
    const myTasks = tasks.filter((t) => operatorMatches(t?.assignee, name));
    const doneTasks = myTasks.filter((t) => Boolean(t.done)).length;
    const openTasks = myTasks.length - doneTasks;
    const taskCompletionPct = myTasks.length ? calcPct(doneTasks, myTasks.length) : 0;

    let firstAt = 0;
    let lastAt = 0;
    const activeHourSet = new Set();
    const touchTs = (rawTs) => {
      const ts = Number(rawTs || 0);
      if (ts <= 1e11) return;
      if (!firstAt || ts < firstAt) firstAt = ts;
      if (!lastAt || ts > lastAt) lastAt = ts;
      activeHourSet.add(tehranHour(ts));
    };

    const act = { orderCreate: 0, orderEdit: 0, call: 0, chat: 0, login: 0, errors: 0 };
    let prevTotal = 0;

    const myCalls = calls.filter((c) => operatorMatches(c?.operator || c?.op, name));
    const myPbx = pbxCalls.filter((c) => operatorMatches(c?.operator || c?.op, name));
    let answeredCalls = 0;
    let missedCalls = 0;
    let noResultCalls = 0;
    let callsThisWeek = 0;
    let callsPrevWeek = 0;

    for (const c of myCalls) {
      const diff = dayDiffFromToday(c.date, c.createdAt, todayDay, nowMs);
      if (diff !== null) {
        if (diff >= 0 && diff < 7) callsThisWeek += 1;
        else if (diff >= 7 && diff < 14) callsPrevWeek += 1;
      }
      const bucket = inWindowByTsOrDate(c.createdAt, c.date, win, todayDay, nowMs);
      if (bucket === 'cur') {
        const resTxt = String(c.result || '').trim();
        if (!resTxt) noResultCalls += 1;
        else if (resTxt.includes('بی‌پاسخ') || resTxt.includes('جواب نداد')) missedCalls += 1;
        else answeredCalls += 1;
        act.call += 1;
        touchTs(c.createdAt);
      } else if (bucket === 'prev') prevTotal += 1;
    }
    for (const p of myPbx) {
      const diff = dayDiffFromToday(p.date, p.at || p.createdAt, todayDay, nowMs);
      if (diff !== null) {
        if (diff >= 0 && diff < 7) callsThisWeek += 1;
        else if (diff >= 7 && diff < 14) callsPrevWeek += 1;
      }
      const ts = p.at || p.createdAt;
      const bucket = inWindowByTsOrDate(ts, p.date, win, todayDay, nowMs);
      if (bucket === 'cur') {
        if (p.missed) missedCalls += 1;
        else answeredCalls += 1;
        act.call += 1;
        touchTs(ts);
      } else if (bucket === 'prev') prevTotal += 1;
    }

    const totalCalls = answeredCalls + missedCalls + noResultCalls;
    const answerRatePct = calcPct(answeredCalls, answeredCalls + missedCalls);
    const callTrendPct = calcTrendPct(callsThisWeek, callsPrevWeek);

    const myPromises = promises.filter((p) => operatorMatches(p?.operator || p?.op, name));
    const openPromises = myPromises.filter((p) => !p.done && p.status !== 'done' && p.status !== 'kept');
    const keptPromises = myPromises.filter((p) => p.done || p.status === 'done' || p.status === 'kept').length;
    const overduePromises = openPromises.filter((p) => {
      const d = dayDiffFromToday(p.dueDate || p.date, null, todayDay, nowMs);
      return d !== null && d > 0;
    }).length;

    const myOrders = orders.filter((o) => operatorMatches(o?.seller, name));
    let ordersThisWeek = 0;
    let ordersPrevWeek = 0;
    for (const o of myOrders) {
      const diff = dayDiffFromToday(o.date, o.createdAt, todayDay, nowMs);
      if (diff !== null) {
        if (diff >= 0 && diff < 7) ordersThisWeek += 1;
        else if (diff >= 7 && diff < 14) ordersPrevWeek += 1;
      }
      const cBucket = inWindowByTsOrDate(o.createdAt, o.date, win, todayDay, nowMs);
      if (cBucket === 'cur') {
        act.orderCreate += 1;
        touchTs(o.createdAt);
      } else if (cBucket === 'prev') prevTotal += 1;

      if (o.updatedAt && Number(o.updatedAt) > Number(o.createdAt || 0) + 1000) {
        const eBucket = inWindowByTsOrDate(o.updatedAt, '', win, todayDay, nowMs);
        if (eBucket === 'cur') {
          act.orderEdit += 1;
          touchTs(o.updatedAt);
        } else if (eBucket === 'prev') prevTotal += 1;
      }
    }
    const orderTrendPct = calcTrendPct(ordersThisWeek, ordersPrevWeek);
    const duplicateOrders = dupSellers.get(name) || 0;
    const barcodeMismatches = bcMismatchSellers.get(name) || 0;

    // فعالیت‌های چت تیمی و پشتیبانی
    for (const m of teamMessages) {
      if (!operatorMatches(m?.sender, name)) continue;
      const bucket = inWindowByTsOrDate(m.at || m.createdAt, '', win, todayDay, nowMs);
      if (bucket === 'cur') {
        act.chat += 1;
        touchTs(m.at || m.createdAt);
      } else if (bucket === 'prev') prevTotal += 1;
    }
    for (const th of supportThreads) {
      for (const m of Array.isArray(th?.messages) ? th.messages : []) {
        if (m?.role === 'customer' || !operatorMatches(m?.sender || m?.author, name)) continue;
        const bucket = inWindowByTsOrDate(m.at || m.createdAt, '', win, todayDay, nowMs);
        if (bucket === 'cur') {
          act.chat += 1;
          touchTs(m.at || m.createdAt);
        } else if (bucket === 'prev') prevTotal += 1;
      }
    }

    // رویدادهای auditLog (ورود، خطاها، پیام و عملیات سرور — بدون رویدادهای سیستمی مثل بستن خودکار)
    for (const ev of safeAudits) {
      if (String(ev?.role || '').toLowerCase() === 'system' || ev?.actorRole === 'system') continue;
      if (!actorMatchesName(ev?.actor, name)) continue;
      const ts = Number(ev?.at || 0);
      const bucket = inWindowByTsOrDate(ts, '', win, todayDay, nowMs);
      if (!bucket) continue;
      const cls = classifyAuditEvent(ev);
      if (bucket === 'cur') {
        if (cls.isErr) act.errors += 1;
        if (cls.kind === 'login') act.login += 1;
        else if (cls.kind === 'chat') act.chat += 1;
        else if (cls.kind === 'orderCreate') act.orderCreate += 1;
        else if (cls.kind === 'orderEdit') act.orderEdit += 1;
        else if (cls.kind === 'call') act.call += 1;
        touchTs(ts);
      } else if (bucket === 'prev' && !cls.isErr) {
        prevTotal += 1;
      }
    }

    const totalActivity = act.orderCreate + act.orderEdit + act.call + act.chat + act.login;
    const activityTrendPct = calcTrendPct(totalActivity, prevTotal);
    const activeHours = Array.from(activeHourSet).sort((a, b) => a - b);

    const linkedBot = safeBaleLinks.find(
      (bl) => operatorMatches(bl?.userName, name) || (bl?.userEmail && emailToName.get(String(bl.userEmail).toLowerCase()) === name)
    );

    if (myTasks.length >= 2 && taskCompletionPct < 50) {
      alerts.push({
        severity: 'warn',
        staff: name,
        code: 'low_task_completion',
        message: `${name}: فقط ${taskCompletionPct}٪ از وظایفش را انجام داده است (${openTasks} کار باز).`,
      });
    }
    if (overduePromises > 0) {
      alerts.push({
        severity: 'bad',
        staff: name,
        code: 'overdue_promise',
        message: `${name}: ${overduePromises} وعده عقب‌افتاده بدون پیگیری دارد.`,
      });
    }
    if (noResultCalls > 0) {
      alerts.push({
        severity: 'warn',
        staff: name,
        code: 'call_no_result',
        message: `${name}: ${noResultCalls} تماس بدون ثبت نتیجه دارد.`,
      });
    }
    if (duplicateOrders > 0) {
      alerts.push({
        severity: 'warn',
        staff: name,
        code: 'duplicate_order',
        message: `${name}: ${duplicateOrders} سفارش مشکوک به ثبت تکراری دارد.`,
      });
    }
    if (barcodeMismatches > 0) {
      alerts.push({
        severity: 'bad',
        staff: name,
        code: 'barcode_mismatch',
        message: `${name}: ${barcodeMismatches} عدم تطابق/تکرار بارکد در سفارش‌هایش دیده شد.`,
      });
    }
    if (callsPrevWeek >= 3 && callTrendPct <= -30) {
      alerts.push({
        severity: 'info',
        staff: name,
        code: 'call_drop',
        message: `${name}: تعداد تماس‌های این هفته نسبت به هفته قبل ${Math.abs(callTrendPct)}٪ کاهش یافته است.`,
      });
    }

    staffRows.push({
      name,
      tasks: { total: myTasks.length, done: doneTasks, open: openTasks, completionPct: taskCompletionPct },
      calls: {
        total: totalCalls,
        answered: answeredCalls,
        missed: missedCalls,
        noResult: noResultCalls,
        answerRatePct,
        thisWeek: callsThisWeek,
        prevWeek: callsPrevWeek,
        trendPct: callTrendPct,
      },
      promises: {
        open: openPromises.length,
        overdue: overduePromises,
        kept: keptPromises,
      },
      orders: {
        total: myOrders.length,
        thisWeek: ordersThisWeek,
        prevWeek: ordersPrevWeek,
        trendPct: orderTrendPct,
        duplicateCount: duplicateOrders,
        barcodeMismatchCount: barcodeMismatches,
      },
      activity: {
        ...act,
        total: totalActivity,
        prevTotal,
        trendPct: activityTrendPct,
        firstActivityAt: firstAt || null,
        lastActivityAt: lastAt || null,
        activeHours,
        activeHoursCount: activeHours.length,
      },
      baleLink: linkedBot
        ? {
            connected: true,
            baleChatId: linkedBot.baleChatId,
            linkedAt: linkedBot.linkedAt,
            lastActiveAt: linkedBot.lastActiveAt || linkedBot.linkedAt,
          }
        : { connected: false, baleChatId: '', linkedAt: 0, lastActiveAt: 0 },
    });
  }

  staffRows.sort(
    (a, b) =>
      b.activity.total + b.calls.total + b.tasks.total + b.orders.total -
      (a.activity.total + a.calls.total + a.tasks.total + a.orders.total)
  );

  const totTasks = staffRows.reduce((s, r) => s + r.tasks.total, 0);
  const totDoneTasks = staffRows.reduce((s, r) => s + r.tasks.done, 0);
  const totAnswered = staffRows.reduce((s, r) => s + r.calls.answered, 0);
  const totMissed = staffRows.reduce((s, r) => s + r.calls.missed, 0);
  const totNoResult = staffRows.reduce((s, r) => s + r.calls.noResult, 0);
  const totOverduePromises = staffRows.reduce((s, r) => s + r.promises.overdue, 0);
  const totActivity = staffRows.reduce((s, r) => s + r.activity.total, 0);
  const totErrors = staffRows.reduce((s, r) => s + r.activity.errors, 0);

  return {
    generatedAt: nowMs,
    period: win.key,
    periodLabel: win.label,
    windowDays: win.days,
    range: { curStart: win.curStart, curEnd: win.curEnd, prevStart: win.prevStart, prevEnd: win.prevEnd },
    formulas: {
      taskCompletion: 'درصد انجام وظایف = (تعداد وظایف تیک‌خورده ÷ کل وظایف آن کارمند) × ۱۰۰',
      answerRate: 'نرخ پاسخ‌گویی = (تماس‌های پاسخ‌داده‌شده ÷ (پاسخ‌داده‌شده + بی‌پاسخ)) × ۱۰۰',
      weeklyTrend: 'روند دوره‌ای = ((تعداد در بازه‌ی انتخابی − دوره‌ی قبل) ÷ دوره‌ی قبل) × ۱۰۰',
      qualityChecks: 'اشتباه‌های احتمالی: تماس بدون نتیجه، سفارش تکراری (تاریخ+تلفن+محصول+مبلغ مشابه) و بارکد تکراری/نامعتبر.',
    },
    summary: {
      staffCount: staffRows.length,
      totalActivity: totActivity,
      totalErrors: totErrors,
      totalTasks: totTasks,
      doneTasks: totDoneTasks,
      overallTaskPct: calcPct(totDoneTasks, totTasks),
      totalAnsweredCalls: totAnswered,
      totalMissedCalls: totMissed,
      totalNoResultCalls: totNoResult,
      totalOverduePromises: totOverduePromises,
      totalDuplicateOrders,
      totalBarcodeMismatches,
      baleConnectedCount: safeBaleLinks.length,
      alertsCount: alerts.length,
    },
    staff: staffRows,
    baleLinks: safeBaleLinks,
    alerts: alerts.slice(0, 50),
  };
}

export function toStaffReportCsv(report = {}) {
  const headers = [
    'نام کارمند',
    'بازه',
    'کل فعالیت',
    'دوره قبل',
    'تغییر (٪)',
    'ثبت سفارش',
    'ویرایش سفارش',
    'تماس',
    'چت',
    'ورود',
    'خطاها',
    'تعداد ساعت فعال',
    'اولین فعالیت',
    'آخرین فعالیت',
    'وظایف انجام‌شده',
    'کل وظایف',
    'نرخ پاسخ تماس (٪)',
    'اتصال بله',
  ];
  const fmtIso = (ts) => (ts ? new Date(Number(ts) + TEHRAN_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 16) : '');
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of Array.isArray(report.staff) ? report.staff : []) {
    const a = r.activity || {};
    lines.push(
      [
        r.name || '',
        report.periodLabel || '',
        a.total || 0,
        a.prevTotal || 0,
        a.trendPct || 0,
        a.orderCreate || 0,
        a.orderEdit || 0,
        a.call || 0,
        a.chat || 0,
        a.login || 0,
        a.errors || 0,
        a.activeHoursCount || 0,
        fmtIso(a.firstActivityAt),
        fmtIso(a.lastActivityAt),
        r.tasks?.done || 0,
        r.tasks?.total || 0,
        r.calls?.answerRatePct || 0,
        r.baleLink?.connected ? r.baleLink.baleChatId : 'متصل نیست',
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}
