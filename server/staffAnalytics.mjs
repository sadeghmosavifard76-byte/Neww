/**
 * هوش مدیریتی پرسنل (کاملاً مبتنی بر قوانین و داده‌های واقعی اپ — بدون هیچ سرویس هوش مصنوعی بیرونی)
 * فرمول هر درصد شفاف و قابل بررسی همراه پاسخ برگردانده می‌شود.
 */
import { operatorMatches } from './permissions.mjs';

function parseJalaliDayNumber(str) {
  const m = String(str || '').trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (!jy || jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  // تقریبی خطی دقیق برای مقایسه بازه ۷ روزه و اختلاف روز
  const monthDays = jm <= 6 ? (jm - 1) * 31 : 6 * 31 + (jm - 7) * 30;
  return jy * 365 + monthDays + jd;
}

function nowJalaliApproxDay(nowMs = Date.now()) {
  try {
    const fmt = new Intl.DateTimeFormat('en-US-u-ca-persian', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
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
    /* fallback below */
  }
  return null;
}

function dayDiffFromToday(dateStr, createdAt, todayDay, nowMs) {
  if (createdAt && Number(createdAt) > 0) {
    return Math.floor((nowMs - Number(createdAt)) / 86_400_000);
  }
  const d = parseJalaliDayNumber(dateStr);
  if (d !== null && todayDay !== null) return todayDay - d;
  return null;
}

function calcPct(num, den) {
  if (!den || den <= 0) return 0;
  return Math.round((Number(num || 0) / Number(den)) * 100);
}

function calcTrendPct(cur, prev) {
  if (prev <= 0) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 100);
}

export function computeStaffManagementReport(db = {}, { nowMs = Date.now(), accountsUsers = [] } = {}) {
  const pub = db?.publicPart || {};
  const priv = db?.privatePart || {};
  const orders = Array.isArray(pub.orders) ? pub.orders.filter((o) => o && !o.archived) : [];
  const calls = Array.isArray(priv.calls) ? priv.calls : [];
  const pbxCalls = Array.isArray(priv.crmData?.pbxCalls) ? priv.crmData.pbxCalls : [];
  const promises = Array.isArray(priv.crmData?.promises) ? priv.crmData.promises : [];
  const tasks = Array.isArray(priv.teamChat?.tasks) ? priv.teamChat.tasks : [];
  const todayDay = nowJalaliApproxDay(nowMs);

  // جمع‌آوری فهرست همکاران واقعی (کاربران سرور، کاربران لیست اپ، مسئولان وظایف، فروشنده‌ها، اپراتورها)
  const namesMap = new Map();
  const addName = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean || clean === 'نامشخص' || clean === 'خط فروش' || clean === 'unknown') return;
    const key = clean.replace(/\u064a/g, '\u06cc').replace(/\u0643/g, '\u06a9').trim().toLowerCase();
    if (!namesMap.has(key)) namesMap.set(key, clean);
  };
  for (const u of accountsUsers || []) if (u?.name) addName(u.name);
  for (const u of pub.users || []) if (u?.name) addName(u.name);
  for (const t of tasks) if (t?.assignee) addName(t.assignee);
  for (const o of orders) if (o?.seller) addName(o.seller);
  for (const c of calls) if (c?.operator) addName(c.operator);
  for (const p of promises) if (p?.operator) addName(p.operator);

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

  for (const name of allNames) {
    const myTasks = tasks.filter((t) => operatorMatches(t?.assignee, name));
    const doneTasks = myTasks.filter((t) => Boolean(t.done)).length;
    const openTasks = myTasks.length - doneTasks;
    const taskCompletionPct = myTasks.length ? calcPct(doneTasks, myTasks.length) : 0;

    const myCalls = calls.filter((c) => operatorMatches(c?.operator, name));
    const myPbx = pbxCalls.filter((c) => operatorMatches(c?.operator, name));
    let answeredCalls = 0;
    let missedCalls = 0;
    let noResultCalls = 0;
    let callsThisWeek = 0;
    let callsPrevWeek = 0;

    for (const c of myCalls) {
      const resTxt = String(c.result || '').trim();
      if (!resTxt) noResultCalls += 1;
      else if (resTxt.includes('بی‌پاسخ') || resTxt.includes('جواب نداد')) missedCalls += 1;
      else answeredCalls += 1;

      const diff = dayDiffFromToday(c.date, c.createdAt, todayDay, nowMs);
      if (diff !== null) {
        if (diff >= 0 && diff < 7) callsThisWeek += 1;
        else if (diff >= 7 && diff < 14) callsPrevWeek += 1;
      }
    }
    for (const p of myPbx) {
      if (p.missed) missedCalls += 1;
      else answeredCalls += 1;
      const diff = dayDiffFromToday(p.date, p.at || p.createdAt, todayDay, nowMs);
      if (diff !== null) {
        if (diff >= 0 && diff < 7) callsThisWeek += 1;
        else if (diff >= 7 && diff < 14) callsPrevWeek += 1;
      }
    }

    const totalCalls = answeredCalls + missedCalls + noResultCalls;
    const answerRatePct = calcPct(answeredCalls, answeredCalls + missedCalls);
    const callTrendPct = calcTrendPct(callsThisWeek, callsPrevWeek);

    const myPromises = promises.filter((p) => operatorMatches(p?.operator, name));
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
    }
    const orderTrendPct = calcTrendPct(ordersThisWeek, ordersPrevWeek);
    const duplicateOrders = dupSellers.get(name) || 0;
    const barcodeMismatches = bcMismatchSellers.get(name) || 0;

    // هشدارهای مدیریتی و اشتباه‌های احتمالی بر اساس قوانین روشن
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
    });
  }

  staffRows.sort((a, b) => b.calls.total + b.tasks.total + b.orders.total - (a.calls.total + a.tasks.total + a.orders.total));

  const totTasks = staffRows.reduce((s, r) => s + r.tasks.total, 0);
  const totDoneTasks = staffRows.reduce((s, r) => s + r.tasks.done, 0);
  const totAnswered = staffRows.reduce((s, r) => s + r.calls.answered, 0);
  const totMissed = staffRows.reduce((s, r) => s + r.calls.missed, 0);
  const totNoResult = staffRows.reduce((s, r) => s + r.calls.noResult, 0);
  const totOverduePromises = staffRows.reduce((s, r) => s + r.promises.overdue, 0);

  return {
    generatedAt: nowMs,
    windowDays: 7,
    formulas: {
      taskCompletion: 'درصد انجام وظایف = (تعداد وظایف تیک‌خورده ÷ کل وظایف آن کارمند) × ۱۰۰',
      answerRate: 'نرخ پاسخ‌گویی = (تماس‌های پاسخ‌داده‌شده ÷ (پاسخ‌داده‌شده + بی‌پاسخ)) × ۱۰۰',
      weeklyTrend: 'روند هفتگی = ((تعداد ۷ روز اخیر − ۷ روز قبل) ÷ ۷ روز قبل) × ۱۰۰',
      qualityChecks: 'اشتباه‌های احتمالی: تماس بدون نتیجه، سفارش تکراری (تاریخ+تلفن+محصول+مبلغ مشابه) و بارکد تکراری/نامعتبر.',
    },
    summary: {
      staffCount: staffRows.length,
      totalTasks: totTasks,
      doneTasks: totDoneTasks,
      overallTaskPct: calcPct(totDoneTasks, totTasks),
      totalAnsweredCalls: totAnswered,
      totalMissedCalls: totMissed,
      totalNoResultCalls: totNoResult,
      totalOverduePromises: totOverduePromises,
      totalDuplicateOrders,
      totalBarcodeMismatches,
      alertsCount: alerts.length,
    },
    staff: staffRows,
    alerts: alerts.slice(0, 50),
  };
}
