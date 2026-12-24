/**
 * موتور خالص یادآور اقساط مشتریان، سررسید چک‌ها، تسویه پلتفرم‌ها و بدهی تأمین‌کنندگان — گام ۱۰
 *
 * بدون هیچ وابستگی به DOM یا window؛ تمام محاسبات تقویم شمسی دقیق (ماه ۳۱ روزه، کبیسه ۱۴۰۳/۱۴۰۸ و تغییر سال)
 * و تصفیه حریم خصوصی برای همکاران عادی در این فایل انجام می‌شود.
 */

import { cleanText, hasPermission } from './security.js';
import { toLatinDigits, toJalaliISO, jalaliToGregorian, faNumber, formatCodeFa, formatToman } from './jalali.js';
import { gregorianToJalali, daysBetweenJalali } from './jalaliMath.js';
import { calculateOrderPaymentStatus } from './paymentStatus.js';
import { getInstallmentPlatformKeys, normalizeChannelKey } from './accountingModelV6.js';

export const REMINDER_TYPE_LABELS = Object.freeze({
  installment: 'قسط مشتری',
  cheque_due: 'سررسید چک',
  platform_settlement: 'تسویه پلتفرم',
  supplier_settle: 'تسویه تأمین‌کننده',
  follow_up: 'پیگیری بیعانه/مشتری',
  custom: 'یادآور دستی',
});

export function isJalaliLeapYear(jy) {
  const y = Number(jy);
  if (!Number.isFinite(y) || y < 1200 || y > 1600) return false;
  const g = jalaliToGregorian(y, 12, 30);
  if (!Array.isArray(g)) return false;
  const back = gregorianToJalali(g[0], g[1], g[2]);
  return Boolean(back && back.jy === y && back.jm === 12 && back.jd === 30);
}

export function daysInJalaliMonth(jy, jm) {
  const m = Number(jm);
  if (m >= 1 && m <= 6) return 31;
  if (m >= 7 && m <= 11) return 30;
  if (m === 12) return isJalaliLeapYear(jy) ? 30 : 29;
  return 30;
}

export function parseStrictJalali(raw) {
  if (!raw) return null;
  if (raw instanceof Date) {
    return parseStrictJalali(toJalaliISO(raw));
  }
  const clean = toLatinDigits(String(raw)).trim().split(/[T\s]+/)[0].replace(/[-.]/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1300 || y > 1599 || mo < 1 || mo > 12) return null;
  const maxD = daysInJalaliMonth(y, mo);
  if (d < 1 || d > maxD) return null;
  const iso = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  return { y, m: mo, d, ym: iso.slice(0, 7), iso };
}

/** افزودن N روز دقیق به تاریخ شمسی با پشتیبانی از ماه‌های ۳۱ روزه، کبیسه و تغییر سال */
export function addJalaliDays(isoDate, deltaDays = 0) {
  const p = parseStrictJalali(isoDate);
  if (!p) return '';
  const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
  const dt = new Date(Date.UTC(gy, gm - 1, gd + Math.trunc(Number(deltaDays) || 0)));
  const j = gregorianToJalali(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  if (!j) return '';
  return `${j.jy}/${String(j.jm).padStart(2, '0')}/${String(j.jd).padStart(2, '0')}`;
}

/** افزودن N ماه دقیق شمسی با تنظیم خودکار روزهای پایان ماه (مثلاً ۳۱ شهریور + ۱ ماه = ۳۰ مهر) */
export function addJalaliMonths(isoDate, deltaMonths = 1) {
  const p = parseStrictJalali(isoDate);
  if (!p) return '';
  const totalMonths = p.y * 12 + (p.m - 1) + Math.trunc(Number(deltaMonths) || 0);
  const ny = Math.floor(totalMonths / 12);
  const nm = (totalMonths % 12 + 12) % 12 + 1;
  const nd = Math.min(p.d, daysInJalaliMonth(ny, nm));
  return `${ny}/${String(nm).padStart(2, '0')}/${String(nd).padStart(2, '0')}`;
}

/**
 * ساخت سریع برنامه اقساط مساوی (هر X روز یا هر X ماه) با درج اختلاف گردکردن روی آخرین قسط
 * تضمین: `sum(installments.amount) === payableRemaining` و `sum + deposit <= totalPayable`.
 */
export function buildInstallmentSchedule({
  payableRemaining = 0,
  totalPayable = 0,
  deposit = 0,
  count = 2,
  startDate = toJalaliISO(),
  intervalDays = 30,
  intervalMonths = 0,
} = {}) {
  const cnt = Math.trunc(Number(count) || 0);
  if (cnt < 1 || cnt > 36) {
    throw new Error('تعداد اقساط باید بین ۱ تا ۳۶ قسط باشد.');
  }
  const pStart = parseStrictJalali(startDate);
  if (!pStart) {
    throw new Error('تاریخ شروع اقساط معتبر نیست.');
  }

  const target = payableRemaining > 0
    ? Math.round(Number(payableRemaining))
    : Math.max(0, Math.round(Number(totalPayable || 0)) - Math.round(Number(deposit || 0)));

  if (!Number.isSafeInteger(target) || target <= 0) {
    throw new Error('مانده قابل تقسیط برای این سفارش صفر است.');
  }

  const base = Math.floor(target / cnt);
  let distributed = 0;
  const items = [];
  const stepDays = Math.max(1, Math.trunc(Number(intervalDays) || 30));
  const stepMonths = Math.max(0, Math.trunc(Number(intervalMonths) || 0));

  for (let i = 0; i < cnt; i += 1) {
    const amount = i === cnt - 1 ? target - distributed : base;
    distributed += amount;
    const dueDate = stepMonths > 0
      ? addJalaliMonths(pStart.iso, i * stepMonths)
      : addJalaliDays(pStart.iso, i * stepDays);
    items.push({
      id: `inst_${i + 1}`,
      dueDate,
      amount,
      paidAmount: 0,
      status: 'pending',
      paidAt: '',
      cashTxnId: '',
      note: `قسط ${faNumber(i + 1)} از ${faNumber(cnt)}`,
    });
  }
  return items;
}

/**
 * ساخت متن پیش‌فرض مودبانه پیامک/واتساپ یادآوری قسط یا بدهی مشتری (قابل ویرایش در UI)
 */
export function buildReminderWhatsAppMessage(rem = {}) {
  const name = cleanText(rem.customerName || 'مشتری', 80);
  const code = rem.orderCode ? `#${formatCodeFa(rem.orderCode)}` : '';
  const dueStr = rem.dueAt ? faNumber(rem.dueAt) : '';
  const amtStr = rem.amount > 0 ? formatToman(rem.amount) : '';
  const remStr = rem.remaining > 0 && rem.remaining !== rem.amount ? ` (مانده کل سفارش: ${formatToman(rem.remaining)})` : '';

  if (rem.type === 'installment') {
    return `سلام ${name} عزیز 🌹\nیادآوری سررسید قسط سفارش ${code}${amtStr ? ` به مبلغ ${amtStr}` : ''}${dueStr ? ` در تاریخ ${dueStr}` : ''}${remStr}.\nدر صورت واریز، لطفاً رسید آن را ارسال فرمایید.\nامپراطور چرم 👑`;
  }
  if (rem.type === 'follow_up') {
    return `سلام ${name} عزیز 🌹\nپیگیری وضعیت سفارش بیعانه‌دار ${code}${rem.remaining > 0 ? ` با مانده ${formatToman(rem.remaining)}` : ''}.\nلطفاً برای تکمیل و ارسال هماهنگی بفرمایید.\nامپراطور چرم 👑`;
  }
  return `سلام ${name} عزیز 🌹\n${rem.title || 'یادآوری پیگیری سفارش'} ${code}${amtStr ? ` — ${amtStr}` : ''}.\nامپراطور چرم 👑`;
}

function getOrderDepositBaselineDate(order, fin) {
  return parseStrictJalali(fin?.updatedAt ? new Date(fin.updatedAt) : null)?.iso || parseStrictJalali(order?.date)?.iso || '';
}

function computeDueInstallments(orders, accData, omMap, todayIso) {
  const list = [];
  const platformConfigs = accData?.platformConfigs || null;
  const settings = accData?.settings || null;

  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap?.[o.id] || {};
    const fin = accData?.orderFin?.[o.id] || null;
    const payStatus = calculateOrderPaymentStatus(o, om, fin, { platformConfigs, settings });
    if (payStatus.cancelled) continue;

    const installments = Array.isArray(fin?.installments) ? fin.installments : [];
    const code = String(o.stableCode || o.code || o.oc || '').trim();
    const customerName = cleanText(o.customerName || o.customer || 'مشتری', 80);
    const customerPhone = cleanText(o.phone || o.mobile || '', 30);

    let hasOpenInstallment = false;
    installments.forEach((inst, idx) => {
      if (!inst || inst.status === 'cancelled') return;
      const totalAmt = Math.max(0, Math.round(Number(inst.amount) || 0));
      const paidAmt = Math.max(0, Math.round(Number(inst.paidAmount ?? (inst.status === 'paid' ? totalAmt : 0))));
      const dueRemaining = Math.max(0, totalAmt - paidAmt);
      if (inst.status === 'paid' || dueRemaining <= 0) return;

      const parsedDue = parseStrictJalali(inst.dueDate);
      if (!parsedDue) return;
      hasOpenInstallment = true;

      list.push({
        id: `auto_inst_${o.id}_${inst.id || idx + 1}`,
        sourceAuto: true,
        type: 'installment',
        refType: 'order_installment',
        refId: `${o.id}:${inst.id || idx + 1}`,
        orderId: o.id,
        installmentId: inst.id || `inst_${idx + 1}`,
        installmentNumber: idx + 1,
        installmentsCount: installments.length,
        orderCode: code,
        customerName,
        customerPhone,
        title: `قسط ${faNumber(idx + 1)} از ${faNumber(installments.length)} — ${customerName} (#${formatCodeFa(code || o.id)})`,
        detail: `${paidAmt > 0 ? `پرداخت جزئی: ${formatToman(paidAmt)} · ` : ''}سررسید: ${faNumber(parsedDue.iso)}`,
        dueAt: parsedDue.iso,
        remindBeforeDays: [0, 1, 3],
        amount: dueRemaining,
        installmentTotal: totalAmt,
        paidSoFar: payStatus.paid,
        remaining: payStatus.remaining,
        status: daysBetweenJalali(parsedDue.iso, todayIso) > 0 ? 'late' : 'open',
        isSensitiveFinance: false,
      });
    });

    // سفارش‌های depositOnly قدیمی بدون حرکت و بدون برنامه قسط فعال
    if (payStatus.depositOnly && payStatus.remaining > 0 && !hasOpenInstallment) {
      const baseDate = getOrderDepositBaselineDate(o, fin);
      const staleDays = baseDate ? daysBetweenJalali(baseDate, todayIso) : null;
      if (staleDays !== null && staleDays >= 7) {
        const expectedDue = addJalaliDays(baseDate, 7);
        list.push({
          id: `auto_dep_${o.id}`,
          sourceAuto: true,
          type: 'follow_up',
          refType: 'order_deposit',
          refId: o.id,
          orderId: o.id,
          orderCode: code,
          customerName,
          customerPhone,
          title: `پیگیری بیعانه معطل — ${customerName} (#${formatCodeFa(code || o.id)})`,
          detail: `${faNumber(staleDays)} روز بدون حرکت · مانده: ${formatToman(payStatus.remaining)}`,
          dueAt: expectedDue || baseDate,
          remindBeforeDays: [0],
          amount: payStatus.remaining,
          paidSoFar: payStatus.paid,
          remaining: payStatus.remaining,
          status: 'open',
          isSensitiveFinance: false,
        });
      }
    }
  }
  return list;
}

function computeDueCheques(accData) {
  const list = [];
  for (const chq of accData?.cheques || []) {
    if (!chq || chq.deletedAt) continue;
    if (!['pending', 'deposited'].includes(chq.status)) continue;
    const due = parseStrictJalali(chq.dueDate || chq.due);
    if (!due) continue;
    const amt = Math.max(0, Math.round(Number(chq.amount || 0)));
    const dirLbl = chq.dir === 'in' ? 'چک دریافتی' : 'چک پرداختی';
    list.push({
      id: `auto_chq_${chq.id}`,
      sourceAuto: true,
      type: 'cheque_due',
      refType: 'cheque',
      refId: chq.id,
      title: `${dirLbl} #${cleanText(chq.no || chq.number || chq.serial || '', 40)} — ${cleanText(chq.partyName || chq.party || chq.bank || 'نامشخص', 60)}`,
      detail: `${amt > 0 ? formatToman(amt) : ''} · سررسید ${faNumber(due.iso)}`,
      dueAt: due.iso,
      remindBeforeDays: [0, 1, 3],
      amount: amt,
      remaining: amt,
      status: 'open',
      isSensitiveFinance: true,
    });
  }
  return list;
}

function computeDuePlatformSettlements(orders, accData, omMap, receivables) {
  const list = [];
  if (receivables && Array.isArray(receivables.platforms)) {
    for (const p of receivables.platforms) {
      if (!p || Math.round(Number(p.remaining || 0)) <= 0 || !p.nextExpectedSettlementDate) continue;
      const due = parseStrictJalali(p.nextExpectedSettlementDate);
      if (!due) continue;
      list.push({
        id: `auto_plat_${p.platform}_${due.iso}`,
        sourceAuto: true,
        type: 'platform_settlement',
        refType: 'platform',
        refId: p.platform,
        title: `تسویه مورد انتظار ${cleanText(p.label || p.platform, 60)}`,
        detail: `مانده طلب: ${formatToman(Math.round(p.remaining))} · سررسید چرخه: ${faNumber(due.iso)}`,
        dueAt: due.iso,
        remindBeforeDays: [0, 1],
        amount: Math.round(p.remaining),
        remaining: Math.round(p.remaining),
        status: 'open',
        isSensitiveFinance: true,
      });
    }
    return list;
  }

  // محاسبه سبک در صورتی که reports آماده پاس داده نشده باشد
  const instKeys = new Set(getInstallmentPlatformKeys(accData));
  const grouped = new Map();
  const unsettledIdsByPlat = new Map();
  const settledSumByPlat = new Map();
  for (const o of orders || []) {
    if (!o || o.archived) continue;
    const om = omMap?.[o.id] || {};
    const fin = accData?.orderFin?.[o.id] || {};
    if (om.cancelled || o.status === 'cancelled' || o.status === 'canceled' || om.depositOnly) continue;
    const ch = normalizeChannelKey(fin.payChannel || om.payment || o.paymentMethod);
    if (!instKeys.has(ch)) continue;
    const pay = calculateOrderPaymentStatus(o, om, fin, { platformConfigs: accData?.platformConfigs, settings: accData?.settings });
    if (pay.platformReceivable <= 0) continue;
    if (fin.settleStatus === 'settled') {
      settledSumByPlat.set(ch, (settledSumByPlat.get(ch) || 0) + pay.platformReceivable);
      continue;
    }
    const cur = grouped.get(ch) || { amount: 0, earliestDate: o.date || '' };
    cur.amount += pay.platformReceivable;
    if (o.date && (!cur.earliestDate || o.date < cur.earliestDate)) cur.earliestDate = o.date;
    grouped.set(ch, cur);
    if (!unsettledIdsByPlat.has(ch)) unsettledIdsByPlat.set(ch, new Set());
    unsettledIdsByPlat.get(ch).add(o.id);
  }
  const confirmedAllocatedToUnsettled = new Map();
  const legacyConfirmedByPlat = new Map();
  for (const st of accData?.settlements || []) {
    if (!st || st.deletedAt || st.status !== 'confirmed') continue;
    const k = normalizeChannelKey(st.platform);
    const stAmt = Math.round(Number(st.amount || 0));
    if (Array.isArray(st.allocations) && st.allocations.length > 0) {
      const unsettledSet = unsettledIdsByPlat.get(k);
      let allocTotal = 0;
      let allocToUnsettled = 0;
      for (const al of st.allocations) {
        const alAmt = Math.round(Number(al?.amount || 0));
        if (alAmt <= 0) continue;
        allocTotal += alAmt;
        if (unsettledSet?.has(al.orderId)) allocToUnsettled += alAmt;
      }
      const unallocated = Math.max(0, stAmt - allocTotal);
      confirmedAllocatedToUnsettled.set(
        k,
        (confirmedAllocatedToUnsettled.get(k) || 0) + allocToUnsettled + unallocated
      );
    } else {
      legacyConfirmedByPlat.set(k, (legacyConfirmedByPlat.get(k) || 0) + stAmt);
    }
  }
  for (const [k, info] of grouped.entries()) {
    const legacyExcess = Math.max(0, (legacyConfirmedByPlat.get(k) || 0) - (settledSumByPlat.get(k) || 0));
    const deducted = (confirmedAllocatedToUnsettled.get(k) || 0) + legacyExcess;
    const netRem = Math.max(0, info.amount - deducted);
    if (netRem <= 0) continue;
    const cfg = (accData?.platformConfigs || []).find((p) => p && !p.deletedAt && normalizeChannelKey(p.key) === k);
    const cycleDays = cfg?.settleCycle === 'monthly' ? 30 : 7;
    const dueIso = addJalaliDays(info.earliestDate, cycleDays);
    if (!dueIso) continue;
    list.push({
      id: `auto_plat_${k}_${dueIso}`,
      sourceAuto: true,
      type: 'platform_settlement',
      refType: 'platform',
      refId: k,
      title: `تسویه مورد انتظار ${cleanText(cfg?.label || k, 60)}`,
      detail: `مانده طلب: ${formatToman(netRem)} · سررسید: ${faNumber(dueIso)}`,
      dueAt: dueIso,
      remindBeforeDays: [0, 1],
      amount: netRem,
      remaining: netRem,
      status: 'open',
      isSensitiveFinance: true,
    });
  }
  return list;
}

function computeDueSuppliers(accData, supplierLedgers, todayIso) {
  const list = [];
  if (supplierLedgers && Array.isArray(supplierLedgers.suppliers)) {
    for (const sup of supplierLedgers.suppliers) {
      const dueBal = Math.round(Number(sup.dueBalance || 0));
      if (dueBal <= 0) continue;
      const dueIso = parseStrictJalali(sup.earliestDueDate)?.iso || todayIso;
      list.push({
        id: `auto_sup_${sup.supplierId || sup.supplierName}`,
        sourceAuto: true,
        type: 'supplier_settle',
        refType: 'supplier',
        refId: sup.supplierId || sup.supplierName,
        title: `بدهی تسویه‌نشده تأمین‌کننده: ${cleanText(sup.supplierName || sup.supplierId, 80)}`,
        detail: `بدهی سررسیدشده: ${formatToman(dueBal)}`,
        dueAt: dueIso,
        remindBeforeDays: [0],
        amount: dueBal,
        remaining: dueBal,
        status: 'open',
        isSensitiveFinance: true,
      });
    }
    return list;
  }

  // fallback سبک از روی supplierDeliveries و payments تأمین‌کننده
  const dueBySup = new Map();
  for (const d of accData?.supplierDeliveries || []) {
    if (!d || d.deletedAt) continue;
    const amt = Math.round(Number(d.recordedTotal || d.totalBuyAmount || d.totalAmount || d.invoiceAmount || 0));
    if (amt <= 0) continue;
    const key = cleanText(d.supplierId || d.supplierName || 'supplier', 80);
    const dDate = d.deliveredAt || d.date || todayIso;
    const cur = dueBySup.get(key) || { name: d.supplierName || key, due: 0, earliestDate: dDate };
    cur.due += amt;
    if (dDate && dDate < cur.earliestDate) cur.earliestDate = dDate;
    dueBySup.set(key, cur);
  }
  for (const p of accData?.payments || []) {
    if (!p || p.deletedAt || p.kind !== 'supplier') continue;
    const key = cleanText(p.supplierId || p.to || p.party || '', 80);
    if (key && dueBySup.has(key)) {
      dueBySup.get(key).due -= Math.round(Number(p.amount || 0));
    }
  }
  for (const [key, info] of dueBySup.entries()) {
    if (info.due <= 0) continue;
    const dueIso = parseStrictJalali(info.earliestDate)?.iso || todayIso;
    list.push({
      id: `auto_sup_${key}`,
      sourceAuto: true,
      type: 'supplier_settle',
      refType: 'supplier',
      refId: key,
      title: `بدهی تسویه‌نشده تأمین‌کننده: ${cleanText(info.name, 80)}`,
      detail: `بدهی سررسیدشده: ${formatToman(info.due)}`,
      dueAt: dueIso,
      remindBeforeDays: [0],
      amount: info.due,
      remaining: info.due,
      status: 'open',
      isSensitiveFinance: true,
    });
  }
  return list;
}

/**
 * محاسبه جامع و خالص یادآورهای سررسیدشده، امروز، آینده و معوق‌شده
 */
export function computeDue(nowInput = new Date(), data = {}) {
  const parsedNow = parseStrictJalali(nowInput) || parseStrictJalali(toJalaliISO(nowInput instanceof Date ? nowInput : new Date()));
  const todayIso = parsedNow?.iso || toJalaliISO();
  const accData = data.accData || data || {};
  const orders = Array.isArray(data.orders) ? data.orders : [];
  const omMap = data.omMap || {};
  const staleDepositDays = Number(data.staleDepositDays) > 0 ? Number(data.staleDepositDays) : 7;

  const autoCandidates = [
    ...computeDueInstallments(orders, accData, omMap, todayIso),
    ...computeDueCheques(accData),
    ...computeDuePlatformSettlements(orders, accData, omMap, data.receivables || null),
    ...computeDueSuppliers(accData, data.supplierLedgers || null, todayIso),
  ];

  const persistedMap = new Map();
  const manualReminders = [];
  for (const r of accData.reminders || []) {
    if (!r || r.deletedAt) continue;
    const autoKey = r.sourceAutoId || (String(r.id || '').startsWith('auto_') ? r.id : '');
    if (autoKey) {
      persistedMap.set(autoKey, r);
    } else {
      manualReminders.push({
        ...r,
        sourceAuto: false,
        isSensitiveFinance: ['cheque_due', 'platform_settlement', 'supplier_settle'].includes(r.type),
      });
    }
  }

  const merged = [];
  for (const autoItem of autoCandidates) {
    const saved = persistedMap.get(autoItem.id);
    if (saved) {
      if (saved.status === 'cancelled') continue;
      merged.push({
        ...autoItem,
        persistedId: saved.id,
        status: saved.status || autoItem.status,
        snoozedUntil: saved.snoozedUntil || '',
        assigneeId: saved.assigneeId || '',
        note: saved.note || '',
        followUps: Array.isArray(saved.followUps) ? saved.followUps : [],
        updatedAt: saved.updatedAt || 0,
      });
    } else {
      merged.push({ ...autoItem, persistedId: '', followUps: [] });
    }
  }

  for (const mr of manualReminders) {
    if (mr.status === 'cancelled') continue;
    merged.push(mr);
  }

  const overdue = [];
  const today = [];
  const upcoming = [];
  const snoozed = [];
  const done = [];

  for (const rem of merged) {
    const dueParsed = parseStrictJalali(rem.dueAt);
    const dueIso = dueParsed?.iso || todayIso;

    if (rem.status === 'done') {
      done.push({ ...rem, dueAt: dueIso, bucket: 'done', daysUntilDue: 0 });
      continue;
    }

    const snoozeParsed = rem.snoozedUntil ? parseStrictJalali(rem.snoozedUntil) : null;
    if (rem.status === 'snoozed' && snoozeParsed) {
      const cmp = daysBetweenJalali(todayIso, snoozeParsed.iso);
      if (cmp !== null && cmp > 0) {
        snoozed.push({ ...rem, dueAt: dueIso, snoozedUntil: snoozeParsed.iso, bucket: 'snoozed', daysUntilDue: cmp });
        continue;
      }
      // تعویق منقضی شده — تاریخ مؤثر امروز یا تاریخ پایان تعویق می‌شود
      const wakeDays = daysBetweenJalali(todayIso, snoozeParsed.iso) ?? 0;
      const item = {
        ...rem,
        dueAt: dueIso,
        effectiveDueAt: snoozeParsed.iso,
        status: wakeDays < 0 ? 'late' : 'open',
        bucket: wakeDays < 0 ? 'overdue' : 'today',
        daysUntilDue: wakeDays,
        wokeFromSnooze: true,
      };
      if (item.bucket === 'overdue') overdue.push(item);
      else today.push(item);
      continue;
    }

    const diff = daysBetweenJalali(todayIso, dueIso) ?? 0;
    const beforeArr = Array.isArray(rem.remindBeforeDays) ? rem.remindBeforeDays : [0];

    if (diff < 0) {
      overdue.push({ ...rem, dueAt: dueIso, bucket: 'overdue', daysUntilDue: diff });
    } else if (diff === 0 || (diff > 0 && beforeArr.includes(diff))) {
      today.push({
        ...rem,
        dueAt: dueIso,
        bucket: 'today',
        daysUntilDue: diff,
        isPreAlert: diff > 0,
      });
    } else if (diff <= 30) {
      upcoming.push({ ...rem, dueAt: dueIso, bucket: 'upcoming', daysUntilDue: diff });
    }
  }

  overdue.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
  today.sort((a, b) => (a.daysUntilDue - b.daysUntilDue) || String(a.dueAt).localeCompare(String(b.dueAt)));
  upcoming.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));

  const items = [...overdue, ...today, ...upcoming];
  return {
    todayIso,
    items,
    overdue,
    today,
    upcoming,
    snoozed,
    done,
    activeDueCount: overdue.length + today.length,
    counts: {
      overdue: overdue.length,
      today: today.length,
      upcoming: upcoming.length,
      snoozed: snoozed.length,
      done: done.length,
      totalActive: items.length,
    },
  };
}

/**
 * تصفیه حریم خصوصی برای همکاران عادی:
 * کاربر بدون دسترسی حسابداری فقط نام مشتری، تلفن، شماره سفارش، مبلغ قسط و مانده را می‌بیند
 * (بدون سود، بدون قیمت خرید، بدون موجودی بانک و بدهی‌های حساس).
 */
export function sanitizeReminderForRole(rem, roleState) {
  if (!rem) return null;
  const hasFinance = Boolean(
    hasPermission(roleState, 'accounting.view') ||
    hasPermission(roleState, 'acc.supplier') ||
    roleState?.isAdmin
  );
  if (hasFinance) return rem;

  if (rem.isSensitiveFinance || ['cheque_due', 'platform_settlement', 'supplier_settle'].includes(rem.type)) {
    return null;
  }

  return {
    id: rem.id,
    persistedId: rem.persistedId || '',
    sourceAuto: Boolean(rem.sourceAuto),
    sourceAutoId: rem.sourceAutoId || '',
    type: rem.type,
    refType: rem.refType || '',
    refId: rem.refId || '',
    orderId: rem.orderId || '',
    installmentId: rem.installmentId || '',
    installmentNumber: rem.installmentNumber || 0,
    installmentsCount: rem.installmentsCount || 0,
    orderCode: rem.orderCode || '',
    customerName: rem.customerName || '',
    customerPhone: rem.customerPhone || '',
    title: rem.title || '',
    detail: rem.detail || '',
    dueAt: rem.dueAt || '',
    snoozedUntil: rem.snoozedUntil || '',
    amount: Math.max(0, Math.round(Number(rem.amount || 0))),
    remaining: Math.max(0, Math.round(Number(rem.remaining || 0))),
    status: rem.status || 'open',
    bucket: rem.bucket || 'today',
    daysUntilDue: rem.daysUntilDue ?? 0,
    note: rem.note || '',
    followUps: Array.isArray(rem.followUps) ? rem.followUps : [],
    assigneeId: rem.assigneeId || '',
    privacySanitized: true,
  };
}

export const Reminders = Object.freeze({
  REMINDER_TYPE_LABELS,
  isJalaliLeapYear,
  daysInJalaliMonth,
  parseStrictJalali,
  addJalaliDays,
  addJalaliMonths,
  buildInstallmentSchedule,
  buildReminderWhatsAppMessage,
  computeDue,
  sanitizeReminderForRole,
});
