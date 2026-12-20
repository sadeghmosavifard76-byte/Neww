/**
 * موتور «تعهدات و بدهی‌های آتی» (Stage 6) — خالص، بدون وابستگی به DOM
 *
 * - یک منبع حقیقت واحد برای کل تعهدات مالی (قرارداد دستی + سفارش باز تأمین‌کننده + چک پرداختنی + حقوق‌های آتی + اجاره تکرارشونده)
 * - بدون دوبارشماری (هر منبع خودکار با کلید یکتای sourceKey شناسایی می‌شود)
 * - پیش از تحویل یا شروع خدمت سند دفتر نمی‌خورد؛ فقط پرداخت‌ها و شناسایی واقعی سند می‌شوند (accrual rule)
 */
import { toJalaliISO, faNumber } from './jalali.js';
import { cleanText } from './security.js';
import { toIntToman, diffJalaliDays, addJalaliDays, parseJalaliDateParts, computeDuePayrolls, resolvePaydayForMonth } from './payrollEngine.js';
import { normalizeSupplierName } from './crmEngine.js';

export const COMMITMENT_TYPES = Object.freeze([
  { key: 'supplier_purchase', label: 'خرید از تأمین‌کننده' },
  { key: 'contractor', label: 'پیمانکار یا خدمات' },
  { key: 'rent', label: 'اجاره' },
  { key: 'loan', label: 'وام یا قسط' },
  { key: 'cheque', label: 'چک پرداختنی' },
  { key: 'ads', label: 'تبلیغات' },
  { key: 'other', label: 'سایر' },
]);

export const COMMITMENT_STATUSES = Object.freeze({
  active: 'فعال',
  completed: 'تمام‌شده',
  cancelled: 'لغو',
  disputed: 'اختلاف',
});

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function ensureCommitmentsState(accData) {
  const c = accData && typeof accData === 'object' && accData.commitments && typeof accData.commitments === 'object'
    ? accData.commitments
    : {};
  return {
    items: Array.isArray(c.items) ? c.items : [],
  };
}

/** اعتبارسنجی انطباق جمع اقساط با مبلغ کل قرارداد */
export function validateScheduleTotal(totalAmount, schedule = []) {
  const total = Math.max(0, toIntToman(totalAmount));
  const sum = (Array.isArray(schedule) ? schedule : []).reduce((s, row) => s + Math.max(0, toIntToman(row.amount)), 0);
  const diff = sum - total;
  return { ok: diff === 0 || schedule.length === 0, sum, total, diff };
}

/** ایجاد یا ویرایش یک قرارداد / تعهد با تاریخچه تغییرات */
export function upsertCommitment(commitState, input = {}, actor = 'کاربر') {
  const title = cleanText(input.title || '', 120);
  const counterparty = cleanText(input.counterparty || '', 100);
  if (!title) throw new Error('عنوان تعهد یا قرارداد الزامی است.');
  if (!counterparty) throw new Error('نام طرف حساب (طلبکار) الزامی است.');
  const totalAmount = Math.max(0, toIntToman(input.totalAmount));
  if (totalAmount <= 0) throw new Error('مبلغ کل باید بیشتر از صفر باشد.');

  const now = Date.now();
  const id = input.id ? String(input.id) : genId('cmt');
  const idx = commitState.items.findIndex((x) => x.id === id);
  const prev = idx >= 0 ? commitState.items[idx] : null;
  const type = COMMITMENT_TYPES.some((t) => t.key === input.type) ? input.type : (prev?.type || 'other');
  const status = Object.keys(COMMITMENT_STATUSES).includes(input.status) ? input.status : (prev?.status || 'active');
  const schedule = Array.isArray(input.schedule)
    ? input.schedule.map((s) => ({
        id: s.id || genId('sch'),
        dueDate: cleanText(s.dueDate || toJalaliISO(), 10),
        amount: Math.max(0, toIntToman(s.amount)),
        paidAmount: Math.max(0, toIntToman(s.paidAmount || 0)),
        label: cleanText(s.label || '', 80),
        linkedTxnId: cleanText(s.linkedTxnId || '', 80),
        linkedChequeId: cleanText(s.linkedChequeId || '', 80),
      }))
    : (prev?.schedule || [{ id: genId('sch'), dueDate: cleanText(input.dueDate || toJalaliISO(), 10), amount: totalAmount, paidAmount: 0, label: 'پرداخت کامل', linkedTxnId: '', linkedChequeId: '' }]);

  const historyEntry = {
    at: now,
    by: cleanText(actor, 60),
    action: prev ? 'edit' : 'create',
    summary: prev ? `ویرایش مبلغ ${faNumber(prev.totalAmount)} → ${faNumber(totalAmount)}` : `ثبت تعهد ${faNumber(totalAmount)} تومان`,
  };

  const record = {
    id,
    title,
    counterparty,
    counterpartyKey: normalizeSupplierName ? normalizeSupplierName(counterparty) : counterparty.trim().toLowerCase(),
    type,
    dealDate: cleanText(input.dealDate || prev?.dealDate || toJalaliISO(), 10),
    totalAmount,
    paidAmount: Math.max(0, toIntToman(input.paidAmount ?? prev?.paidAmount ?? 0)),
    terms: cleanText(input.terms || prev?.terms || '', 600),
    attachmentId: cleanText(input.attachmentId || prev?.attachmentId || '', 120),
    attachmentName: cleanText(input.attachmentName || prev?.attachmentName || '', 120),
    recurringMonthly: Boolean(input.recurringMonthly ?? prev?.recurringMonthly ?? false),
    recurringDay: Math.max(1, Math.min(31, Math.floor(Number(input.recurringDay ?? prev?.recurringDay ?? 1)))),
    schedule,
    status,
    note: cleanText(input.note || prev?.note || '', 400),
    payments: Array.isArray(prev?.payments) ? prev.payments : [],
    ledgerRecognized: false, // قاعده تعهدی: پیش از تحویل/شروع خدمت سند دفتر نمی‌خورد
    history: [historyEntry, ...(prev?.history || [])].slice(0, 60),
    createdAt: prev?.createdAt || now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
  };

  const items = [...commitState.items];
  if (idx >= 0) items[idx] = record;
  else items.unshift(record);
  return { state: { ...commitState, items }, record, before: prev };
}

/**
 * ثبت پرداخت روی یک تعهد/قسط به‌صورت ایدمپوتنت روی accData:
 * - فقط پرداخت واقعی تراکنش نقدی/بانکی می‌سازد (قبل از آن سند دفتر نمی‌خورد).
 */
export function recordCommitmentPaymentIdempotent(accData, commitmentId, { amount, accountId = 'main_bank', date = '', scheduleId = '', chequeId = '', note = '', paymentKey = '', actor = 'کاربر' } = {}) {
  const cState = ensureCommitmentsState(accData);
  const item = cState.items.find((x) => x.id === commitmentId);
  if (!item) throw new Error('تعهد یافت نشد.');
  const payAmt = toIntToman(amount);
  const remaining = Math.max(0, toIntToman(item.totalAmount) - toIntToman(item.paidAmount));
  if (payAmt <= 0) throw new Error('مبلغ پرداخت باید بیشتر از صفر باشد.');
  if (payAmt > remaining) throw new Error('مبلغ پرداخت از مانده تعهد بیشتر است.');

  const payDate = cleanText(date || toJalaliISO(), 10);
  const idemKey = paymentKey ? String(paymentKey) : `cmt:${item.id}:${payAmt}:${payDate}:${(item.payments || []).length}`;
  if ((item.payments || []).some((p) => p.idemKey === idemKey)) {
    return { accData, item, cashTxn: null, existed: true };
  }

  const now = Date.now();
  const paymentId = genId('cpay');
  const txnId = `ctx_cmt_${paymentId}`;
  const cashTxn = chequeId ? null : {
    id: txnId,
    accountId: cleanText(accountId, 60),
    direction: 'out',
    amount: payAmt,
    date: payDate,
    source: { type: 'commitment', id: paymentId },
    idempotencyKey: `cmt:${idemKey}`,
    note: cleanText(`پرداخت تعهد «${item.title}» — ${item.counterparty}${note ? ` (${note})` : ''}`, 240),
    status: 'confirmed',
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
    deletedAt: null,
  };

  // تخصیص پرداخت به قسط انتخاب‌شده یا به ترتیب سررسید
  let left = payAmt;
  const nextSchedule = (item.schedule || []).map((sch) => {
    if (left <= 0) return sch;
    if (scheduleId && sch.id !== scheduleId) return sch;
    const schRem = Math.max(0, toIntToman(sch.amount) - toIntToman(sch.paidAmount));
    if (schRem <= 0) return sch;
    const take = Math.min(left, schRem);
    left -= take;
    return {
      ...sch,
      paidAmount: toIntToman(sch.paidAmount) + take,
      linkedTxnId: cashTxn ? cashTxn.id : sch.linkedTxnId,
      linkedChequeId: chequeId || sch.linkedChequeId,
    };
  });

  const nextPaid = toIntToman(item.paidAmount) + payAmt;
  const nextStatus = nextPaid >= toIntToman(item.totalAmount) ? 'completed' : item.status;
  const nextItem = {
    ...item,
    paidAmount: nextPaid,
    status: nextStatus,
    schedule: nextSchedule,
    payments: [
      { id: paymentId, idemKey, amount: payAmt, date: payDate, accountId, cashTxnId: cashTxn?.id || '', chequeId, note: cleanText(note, 180), by: cleanText(actor, 60), at: now },
      ...(item.payments || []),
    ],
    history: [{ at: now, by: cleanText(actor, 60), action: 'payment', summary: `پرداخت ${faNumber(payAmt)} تومان` }, ...(item.history || [])].slice(0, 60),
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
  };

  const nextCashTxns = cashTxn
    ? [...(accData.cashTxns || []).filter((t) => t?.idempotencyKey !== cashTxn.idempotencyKey), cashTxn]
    : (accData.cashTxns || []);

  return {
    accData: {
      ...accData,
      cashTxns: nextCashTxns,
      commitments: {
        ...cState,
        items: cState.items.map((x) => (x.id === item.id ? nextItem : x)),
      },
    },
    item: nextItem,
    cashTxn,
    existed: false,
  };
}

/**
 * جمع‌آوری یکپارچه‌ی تمام تعهدات بدون دوبارشماری:
 * ۱) قراردادهای دستی و اجاره‌های تکرارشونده
 * ۲) سفارش‌های باز تأمین‌کننده‌ها (supplierLedgers با مانده بدهی > ۰)
 * ۳) چک‌های پرداختنی تاریخ‌دار (فقط آن‌هایی که به تعهد دستی لینک نشده‌اند!)
 * ۴) حقوق‌های آتی/معوق (Stage 5)
 */
export function buildUnifiedCommitmentsFeed({
  accData = {},
  supplierLedgers = [],
  todayJalali = toJalaliISO(),
  accountBalances = null,
} = {}) {
  const cState = ensureCommitmentsState(accData);
  const rows = [];
  const linkedChequeIds = new Set();
  const seenKeys = new Set();

  const pushUnique = (row) => {
    if (!row || !row.sourceKey || seenKeys.has(row.sourceKey)) return;
    if (row.remaining <= 0) return;
    seenKeys.add(row.sourceKey);
    const daysLeft = diffJalaliDays(todayJalali, row.dueDate || todayJalali);
    rows.push({
      ...row,
      daysLeft,
      urgencyLabel: daysLeft < 0 ? 'معوق' : daysLeft === 0 ? 'امروز' : daysLeft === 1 ? 'فردا' : `${faNumber(daysLeft)} روز دیگر`,
      tone: daysLeft < 0 ? 'bad' : daysLeft <= 7 ? 'warn' : daysLeft <= 30 ? 'info' : 'muted',
    });
  };

  // ۱) قراردادهای دستی
  for (const item of cState.items) {
    if (!item || item.status === 'cancelled' || item.status === 'completed') continue;
    for (const sch of item.schedule || []) {
      if (sch.linkedChequeId) linkedChequeIds.add(sch.linkedChequeId);
      const schRem = Math.max(0, toIntToman(sch.amount) - toIntToman(sch.paidAmount));
      if (schRem <= 0) continue;
      pushUnique({
        sourceKey: `manual:${item.id}:${sch.id}`,
        sourceKind: 'manual',
        commitmentId: item.id,
        scheduleId: sch.id,
        title: item.title + (sch.label ? ` · ${sch.label}` : ''),
        counterparty: item.counterparty,
        counterpartyKey: item.counterpartyKey,
        type: item.type,
        dueDate: sch.dueDate || item.dealDate,
        totalAmount: toIntToman(sch.amount),
        paidAmount: toIntToman(sch.paidAmount),
        remaining: schRem,
        status: item.status,
      });
    }
    // پیش‌بینی قسط اجاره ماه بعد اگر تکرارشونده است
    if (item.recurringMonthly && item.type === 'rent') {
      const p = parseJalaliDateParts(todayJalali);
      if (p) {
        const nextYm = p.jm === 12 ? { jy: p.jy + 1, jm: 1 } : { jy: p.jy, jm: p.jm + 1 };
        const nextDue = resolvePaydayForMonth(nextYm.jy, nextYm.jm, item.recurringDay || 1, 'next', accData?.payroll?.config?.holidays || []);
        const alreadyIn = (item.schedule || []).some((s) => String(s.dueDate || '').slice(0, 7) === nextDue.slice(0, 7));
        if (!alreadyIn) {
          pushUnique({
            sourceKey: `rent_next:${item.id}:${nextDue.slice(0, 7)}`,
            sourceKind: 'recurring_rent',
            commitmentId: item.id,
            title: `${item.title} (اجاره ماه آینده)`,
            counterparty: item.counterparty,
            counterpartyKey: item.counterpartyKey,
            type: 'rent',
            dueDate: nextDue,
            totalAmount: toIntToman(item.totalAmount),
            paidAmount: 0,
            remaining: toIntToman(item.totalAmount),
            status: 'active',
          });
        }
      }
    }
  }

  // ۲) سفارش‌های باز تأمین‌کننده‌ها
  for (const sup of Array.isArray(supplierLedgers) ? supplierLedgers : []) {
    const dueBal = toIntToman(sup?.dueBalance ?? sup?.balance ?? 0);
    if (dueBal <= 0) continue;
    const sKey = normalizeSupplierName ? normalizeSupplierName(sup.name || '') : String(sup.name || '').toLowerCase();
    pushUnique({
      sourceKey: `supplier:${sKey}`,
      sourceKind: 'supplier',
      title: `مانده خرید باز تأمین‌کننده`,
      counterparty: sup.name || 'تأمین‌کننده',
      counterpartyKey: sKey,
      type: 'supplier_purchase',
      dueDate: todayJalali,
      totalAmount: toIntToman(sup.totalDue || dueBal),
      paidAmount: Math.max(0, toIntToman(sup.totalPaid || 0)),
      remaining: dueBal,
      status: 'active',
    });
  }

  // ۳) چک‌های پرداختنی تاریخ‌دار (فقط لینک‌نشده‌ها برای جلوگیری از دوبارشماری)
  for (const ch of accData.cheques || []) {
    if (!ch || ch.deletedAt || ch.dir !== 'out' || ch.status === 'cleared' || ch.status === 'bounced') continue;
    if (linkedChequeIds.has(ch.id)) continue;
    const chAmt = toIntToman(ch.amount || 0);
    if (chAmt <= 0) continue;
    const cp = ch.payee || ch.party || ch.counterparty || 'چک پرداختنی';
    pushUnique({
      sourceKey: `cheque:${ch.id}`,
      sourceKind: 'cheque',
      chequeId: ch.id,
      title: `چک پرداختنی ${ch.number ? `#${ch.number}` : ''}`.trim(),
      counterparty: cp,
      counterpartyKey: normalizeSupplierName ? normalizeSupplierName(cp) : String(cp).toLowerCase(),
      type: 'cheque',
      dueDate: ch.due || todayJalali,
      totalAmount: chAmt,
      paidAmount: 0,
      remaining: chAmt,
      status: 'active',
    });
  }

  // ۴) حقوق‌های آتی/معوق پرسنل (Stage 5)
  const payrollDue = computeDuePayrolls(accData, todayJalali);
  for (const pr of payrollDue.items) {
    if (pr.amount <= 0) continue;
    pushUnique({
      sourceKey: `payroll:${pr.id}`,
      sourceKind: 'payroll',
      slipId: pr.slipId,
      title: `حقوق ${pr.ym}`,
      counterparty: pr.staffName,
      counterpartyKey: `emp:${pr.staffId}`,
      type: 'other',
      dueDate: pr.dueDate,
      totalAmount: pr.amount,
      paidAmount: 0,
      remaining: pr.amount,
      status: pr.status,
    });
  }

  rows.sort((a, b) => a.daysLeft - b.daysLeft || b.remaining - a.remaining);

  const due7 = rows.filter((r) => r.daysLeft <= 7).reduce((s, r) => s + r.remaining, 0);
  const due30 = rows.filter((r) => r.daysLeft <= 30).reduce((s, r) => s + r.remaining, 0);
  const due90 = rows.filter((r) => r.daysLeft <= 90).reduce((s, r) => s + r.remaining, 0);
  const totalRemaining = rows.reduce((s, r) => s + r.remaining, 0);

  const availableLiquidity = Array.isArray(accountBalances)
    ? accountBalances.reduce((s, a) => s + toIntToman(a.balance || 0), 0)
    : toIntToman(accountBalances?.totalBalance ?? accountBalances ?? 0);

  const deficit7 = Math.max(0, due7 - availableLiquidity);
  const deficit30 = Math.max(0, due30 - availableLiquidity);
  const deficit90 = Math.max(0, due90 - availableLiquidity);

  return {
    rows,
    due7,
    due30,
    due90,
    totalRemaining,
    availableLiquidity,
    deficit7,
    deficit30,
    deficit90,
    hasDeficit: deficit30 > 0 || deficit7 > 0,
  };
}

/** پروفایل یکپارچه‌ی طلبکار/طرف حساب (ادغام معاملات، تأمین‌کننده، چک‌ها و پرداخت‌ها) */
export function buildCreditorProfile(counterpartyKey, { accData = {}, supplierLedgers = [], feed = null, todayJalali = toJalaliISO() } = {}) {
  const normKey = String(counterpartyKey || '').trim().toLowerCase();
  const cState = ensureCommitmentsState(accData);
  const contracts = cState.items.filter((x) => (x.counterpartyKey || '').toLowerCase() === normKey || String(x.counterparty || '').trim().toLowerCase() === normKey);
  const supplierMatch = (supplierLedgers || []).find((s) => (normalizeSupplierName ? normalizeSupplierName(s.name || '') : String(s.name || '').toLowerCase()) === normKey) || null;
  const cheques = (accData.cheques || []).filter((c) => !c.deletedAt && c.dir === 'out' && String(c.payee || c.party || '').trim().toLowerCase().includes(normKey));
  const unifiedRows = (feed?.rows || []).filter((r) => (r.counterpartyKey || '').toLowerCase() === normKey);

  const totalDeals = contracts.reduce((s, c) => s + toIntToman(c.totalAmount), 0) + toIntToman(supplierMatch?.totalDue || 0);
  const totalPaid = contracts.reduce((s, c) => s + toIntToman(c.paidAmount), 0) + toIntToman(supplierMatch?.totalPaid || 0);
  const totalRemaining = unifiedRows.reduce((s, r) => s + r.remaining, 0);
  const nextDue = unifiedRows[0]?.dueDate || '';
  const paymentTimeline = contracts.flatMap((c) => (c.payments || []).map((p) => ({ ...p, title: c.title }))).sort((a, b) => (b.at || 0) - (a.at || 0));

  return {
    name: contracts[0]?.counterparty || supplierMatch?.name || unifiedRows[0]?.counterparty || counterpartyKey,
    counterpartyKey: normKey,
    isSupplier: Boolean(supplierMatch),
    supplier: supplierMatch,
    contracts,
    cheques,
    unifiedRows,
    totalDeals,
    totalPaid,
    totalRemaining,
    nextDue,
    paymentTimeline,
    todayJalali,
  };
}
