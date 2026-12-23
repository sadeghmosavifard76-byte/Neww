/**
 * موتور حقوق و دستمزد پرسنل (Stage 5) — خالص، بدون وابستگی به DOM
 * - مبلغ‌ها همه عدد صحیح تومان
 * - تاریخ‌ها همه شمسی (YYYY/MM/DD) با رعایت دقیق طول ماه ۲۹/۳۰/۳۱ و سال کبیسه از طریق jalaliToGregorian
 * - هیچ نرخ قانونی یا مالیاتی در کد ثابت (hardcode) نمی‌شود؛ همه‌ی نرخ‌ها در config قابل ویرایش‌اند
 * - پرداخت فیش به‌صورت ایدمپوتنت به هزینه‌ی دسته‌ی pay و تراکنش نقدی متصل می‌شود (بدون دوبارشماری)
 */
import { jalaliToGregorian, toJalaliISO, faNumber } from './jalali.js';
import { cleanText } from './security.js';
import { buildSafeCsv } from './accountingEngine.js';

export const PAYROLL_PAY_METHODS = Object.freeze([
  { key: 'monthly_fixed', label: 'ثابت ماهانه' },
  { key: 'hourly', label: 'ساعتی' },
  { key: 'commission', label: 'پورسانتی' },
]);

export const PAYROLL_SLIP_STATUSES = Object.freeze({
  draft: 'پیش‌نویس',
  approved: 'تأییدشده',
  partial: 'پرداخت جزئی',
  paid: 'پرداخت‌شده',
});

export function createDefaultPayrollConfig() {
  return {
    minimumWage: null,           // باید توسط مدیر با نرخ مصوب سال وارد شود
    housingAllowance: null,      // حق مسکن مصوب
    groceryBonus: null,          // بن کارگری مصوب
    childAllowancePerChild: null,// حق اولاد به‌ازای هر فرزند
    workerInsurancePct: null,    // سهم بیمه‌ی کارگر (مثلاً 7) — خالی تا مدیر تأیید کند
    employerInsurancePct: null,  // سهم بیمه‌ی کارفرما (مثلاً 20 یا 23) — خالی تا مدیر تأیید کند
    taxBrackets: [],             // [{ upTo: number|null, ratePct: number }]
    overtimeMultiplier: 1.4,     // قابل ویرایش توسط مدیر
    eidDaysFactor: null,         // ضریب عیدی (مثلاً 60 روز)
    severanceDaysPerYear: null,  // سنوات (مثلاً 30 روز)
    warnDaysBeforeDue: 5,
    holidays: [],                // ['1405/01/01', ...]
    updatedAt: '',
    note: 'مقادیر قانونی (حداقل حقوق، بن، حق مسکن، بیمه و پله‌های مالیات) عمداً ثابت‌گذاری نشده‌اند؛ پیش از صدور فیش رسمی نرخ‌های سال جاری را اینجا وارد و تاریخ به‌روزرسانی را ثبت کنید.',
  };
}

export function isPayrollConfigIncomplete(cfg) {
  if (!cfg || typeof cfg !== 'object') return true;
  return (
    cfg.minimumWage === null ||
    cfg.minimumWage === undefined ||
    cfg.workerInsurancePct === null ||
    cfg.workerInsurancePct === undefined
  );
}

export function ensurePayrollState(accData) {
  if (!accData || typeof accData !== 'object') {
    return { staff: [], salaryHistory: [], payslips: [], config: createDefaultPayrollConfig() };
  }
  const p = accData.payroll && typeof accData.payroll === 'object' ? accData.payroll : {};
  return {
    staff: Array.isArray(p.staff) ? p.staff : [],
    salaryHistory: Array.isArray(p.salaryHistory) ? p.salaryHistory : [],
    payslips: Array.isArray(p.payslips) ? p.payslips : [],
    config: {
      ...createDefaultPayrollConfig(),
      ...(p.config && typeof p.config === 'object' ? p.config : {}),
      taxBrackets: Array.isArray(p.config?.taxBrackets) ? p.config.taxBrackets : [],
      holidays: Array.isArray(p.config?.holidays) ? p.config.holidays : [],
    },
  };
}

/** تبدیل عدد صحیح تومان (پشتیبانی از ارقام فارسی/عربی و جداکننده‌های هزارگان نقطه/ویرگول) */
export function toIntToman(val) {
  if (typeof val === 'number') {
    const n = Math.round(val);
    return Number.isFinite(n) ? n : 0;
  }
  if (val === null || val === undefined) return 0;
  let s = String(val)
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\s\u00a0,،٬_]/g, '')
    .trim();
  if (!s) return 0;
  // اگر نقطه به‌عنوان جداکننده هزارگان به‌کار رفته (مثل 120.000 یا 1.250.000) حذف شود
  if (/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(s) || (s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  const n = Math.round(Number(s));
  return Number.isFinite(n) ? n : 0;
}

/** ساخت آی‌دی کوتاه */
function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** تجزیه تاریخ شمسی YYYY/MM/DD */
export function parseJalaliDateParts(iso) {
  const m = String(iso || '').trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  return { jy, jm, jd };
}

export function formatJalaliParts(jy, jm, jd) {
  return `${String(jy).padStart(4, '0')}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
}

export function jalaliToEpochDay(jy, jm, jd) {
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  return Math.floor(Date.UTC(gy, gm - 1, gd) / 86_400_000);
}

/** طول دقیق ماه شمسی (۲۹ / ۳۰ / ۳۱) با احتساب سال کبیسه */
export function jalaliMonthLength(jy, jm) {
  if (jm >= 1 && jm <= 6) return 31;
  if (jm >= 7 && jm <= 11) return 30;
  if (jm === 12) {
    const startEsfand = jalaliToEpochDay(jy, 12, 1);
    const startNextFarvardin = jalaliToEpochDay(jy + 1, 1, 1);
    return startNextFarvardin - startEsfand; // 29 یا 30
  }
  return 30;
}

/** آیا تاریخ شمسی جمعه است؟ (در JS روز ۵ = جمعه) */
export function isFridayJalali(jy, jm, jd) {
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  return new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay() === 5;
}

/** اختلاف روز بین دو تاریخ شمسی: b - a */
export function diffJalaliDays(aIso, bIso) {
  const a = parseJalaliDateParts(aIso);
  const b = parseJalaliDateParts(bIso);
  if (!a || !b) return 0;
  return jalaliToEpochDay(b.jy, b.jm, b.jd) - jalaliToEpochDay(a.jy, a.jm, a.jd);
}

/** جمع/کم روز روی تاریخ شمسی */
export function addJalaliDays(iso, deltaDays) {
  const p = parseJalaliDateParts(iso);
  if (!p) return iso;
  const [gy, gm, gd] = jalaliToGregorian(p.jy, p.jm, p.jd);
  const d = new Date(Date.UTC(gy, gm - 1, gd + Number(deltaDays || 0)));
  return toJalaliISO(d);
}

/**
 * تعیین تاریخ پرداخت واقعی در یک ماه شمسی:
 * - payday=31 یعنی «آخر ماه» (۲۹/۳۰/۳۱ واقعی)
 * - اگر روز پرداخت جمعه یا در فهرست تعطیلات باشد، طبق holidayShift به روز کاری قبل/بعد منتقل می‌شود
 */
export function resolvePaydayForMonth(jy, jm, payday = 31, holidayShift = 'prev', holidays = []) {
  const maxDay = jalaliMonthLength(jy, jm);
  const targetDay = Math.max(1, Math.min(maxDay, Number(payday) || maxDay));
  const holidaySet = new Set(Array.isArray(holidays) ? holidays : []);
  let cur = formatJalaliParts(jy, jm, targetDay);
  const step = holidayShift === 'next' ? 1 : -1;
  for (let i = 0; i < 7; i += 1) {
    const parts = parseJalaliDateParts(cur);
    if (!parts) break;
    if (!isFridayJalali(parts.jy, parts.jm, parts.jd) && !holidaySet.has(cur)) break;
    cur = addJalaliDays(cur, step);
  }
  return cur;
}

/** دریافت آخرین حکم حقوق فعال در یک تاریخ مشخص (تاریخچه هرگز حذف/بازنویسی نمی‌شود) */
export function getEffectiveSalaryVersion(salaryHistory = [], staffId, asOfDate) {
  const rows = (Array.isArray(salaryHistory) ? salaryHistory : [])
    .filter((r) => r && r.staffId === staffId && r.effectiveFrom && (!asOfDate || String(r.effectiveFrom) <= String(asOfDate)))
    .sort((a, b) => String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)) || (b.createdAt || 0) - (a.createdAt || 0));
  return rows[0] || null;
}

/** محاسبه مالیات پلکانی بر اساس taxBrackets قابل تنظیم */
export function computeProgressiveTax(taxableMonthly, taxBrackets = []) {
  const income = Math.max(0, toIntToman(taxableMonthly));
  if (!income || !Array.isArray(taxBrackets) || !taxBrackets.length) return 0;
  const sorted = [...taxBrackets]
    .filter((b) => b && Number.isFinite(Number(b.ratePct)) && Number(b.ratePct) >= 0)
    .sort((a, b) => (a.upTo === null || a.upTo === undefined ? Infinity : Number(a.upTo)) - (b.upTo === null || b.upTo === undefined ? Infinity : Number(b.upTo)));
  let prev = 0;
  let tax = 0;
  for (const br of sorted) {
    const cap = br.upTo === null || br.upTo === undefined || br.upTo === '' ? Infinity : Number(br.upTo);
    if (income <= prev) break;
    const slice = Math.min(income, cap) - prev;
    if (slice > 0) tax += Math.round((slice * Number(br.ratePct)) / 100);
    prev = cap;
  }
  return toIntToman(tax);
}

/**
 * محاسبه‌ی شفاف یک فیش حقوقی به‌همراه فرمول توضیحی برای نمایش در رابط
 */
export function calculatePayslipAmounts(staff = {}, version = null, config = {}, extras = {}) {
  const cfg = { ...createDefaultPayrollConfig(), ...(config || {}) };
  const v = version || {};
  const payMethod = staff.payMethod || 'monthly_fixed';

  const baseSalary = payMethod === 'hourly'
    ? toIntToman((Number(extras.hoursWorked || 0)) * (Number(v.hourlyRate || v.baseSalary || 0)))
    : toIntToman(v.baseSalary || 0);
  const commission = payMethod === 'commission' ? toIntToman(extras.commissionAmount ?? v.commissionAmount ?? 0) : toIntToman(extras.commissionAmount || 0);
  const housing = toIntToman(v.housingAllowance ?? 0);
  const grocery = toIntToman(v.groceryBonus ?? 0);
  const childCount = Math.max(0, Math.floor(Number(staff.childCount || v.childCount || 0)));
  const childUnit = toIntToman(v.childAllowance ?? (cfg.childAllowancePerChild || 0));
  const child = v.childAllowance !== undefined && v.childAllowance !== null ? toIntToman(v.childAllowance) : toIntToman(childCount * childUnit);
  const bonus = toIntToman(extras.bonus ?? v.bonus ?? 0);
  const overtime = toIntToman(extras.overtime ?? 0);

  const gross = baseSalary + commission + housing + grocery + child + bonus + overtime;
  const insurableBase = baseSalary + housing + grocery;
  const workerInsPct = Number.isFinite(Number(v.workerInsurancePctOverride)) && v.workerInsurancePctOverride !== null && v.workerInsurancePctOverride !== ''
    ? Number(v.workerInsurancePctOverride)
    : Number.isFinite(Number(cfg.workerInsurancePct)) && cfg.workerInsurancePct !== null
      ? Number(cfg.workerInsurancePct)
      : 0;
  const employerInsPct = Number.isFinite(Number(cfg.employerInsurancePct)) && cfg.employerInsurancePct !== null
    ? Number(cfg.employerInsurancePct)
    : 0;

  const workerInsurance = Math.round((insurableBase * workerInsPct) / 100);
  const employerInsuranceMemo = Math.round((insurableBase * employerInsPct) / 100);
  const tax = extras.taxOverride !== undefined && extras.taxOverride !== null && extras.taxOverride !== ''
    ? toIntToman(extras.taxOverride)
    : computeProgressiveTax(gross - workerInsurance, cfg.taxBrackets);
  const advanceDeduction = Math.max(0, toIntToman(extras.advanceDeduction || 0));
  const loanDeduction = Math.max(0, toIntToman(extras.loanDeduction || 0));
  const otherDeduction = Math.max(0, toIntToman(extras.otherDeduction || 0));

  const totalDeductions = workerInsurance + tax + advanceDeduction + loanDeduction + otherDeduction;
  const netPay = Math.max(0, gross - totalDeductions);

  const formulaLines = [
    `ناخالص = پایه/ساعتی (${faNumber(baseSalary)}) + پورسانت (${faNumber(commission)}) + مسکن (${faNumber(housing)}) + بن (${faNumber(grocery)}) + اولاد (${faNumber(child)}) + پاداش (${faNumber(bonus)}) + اضافه‌کار (${faNumber(overtime)}) = ${faNumber(gross)} تومان`,
    `بیمه سهم کارگر (${faNumber(workerInsPct)}٪ از ${faNumber(insurableBase)}) = ${faNumber(workerInsurance)} تومان`,
    `مالیات = ${faNumber(tax)} تومان | مساعده = ${faNumber(advanceDeduction)} | قسط وام = ${faNumber(loanDeduction)} | سایر کسورات = ${faNumber(otherDeduction)}`,
    `خالص پرداختی = ${faNumber(gross)} − ${faNumber(totalDeductions)} = ${faNumber(netPay)} تومان`,
  ];
  if (employerInsPct > 0) {
    formulaLines.push(`اطلاعاتی: بیمه سهم کارفرما (${faNumber(employerInsPct)}٪) = ${faNumber(employerInsuranceMemo)} تومان`);
  }

  return {
    baseSalary,
    commission,
    housing,
    grocery,
    child,
    bonus,
    overtime,
    gross,
    workerInsurance,
    employerInsuranceMemo,
    tax,
    advanceDeduction,
    loanDeduction,
    otherDeduction,
    totalDeductions,
    netPay,
    formulaLines,
  };
}

/** ایجاد یا به‌روزرسانی امن پرونده پرسنل */
export function upsertStaffMember(payrollState, input = {}, actor = 'کاربر') {
  const name = cleanText(input.name || '', 80);
  if (!name) throw new Error('نام پرسنل الزامی است.');
  const now = Date.now();
  const id = input.id ? String(input.id) : genId('emp');
  const existingIdx = payrollState.staff.findIndex((s) => s.id === id);
  const prev = existingIdx >= 0 ? payrollState.staff[existingIdx] : null;
  const rawCard = String(input.bankLast4 || prev?.bankLast4 || '').replace(/\D/g, '').slice(-4);
  const record = {
    id,
    name,
    roleTitle: cleanText(input.roleTitle || prev?.roleTitle || '', 60),
    startDate: cleanText(input.startDate || prev?.startDate || toJalaliISO(), 10),
    endDate: cleanText(input.endDate || prev?.endDate || '', 10),
    payMethod: ['monthly_fixed', 'hourly', 'commission'].includes(input.payMethod)
      ? input.payMethod
      : (prev?.payMethod || 'monthly_fixed'),
    bankLabel: cleanText(input.bankLabel || prev?.bankLabel || '', 60),
    bankLast4: rawCard,
    childCount: Math.max(0, Math.floor(Number(input.childCount ?? prev?.childCount ?? 0))),
    payday: Math.max(1, Math.min(31, Math.floor(Number(input.payday ?? prev?.payday ?? 31)))),
    holidayShift: input.holidayShift === 'next' ? 'next' : (input.holidayShift === 'prev' ? 'prev' : (prev?.holidayShift || 'prev')),
    status: input.status === 'inactive' ? 'inactive' : (input.status === 'active' ? 'active' : (prev?.status || 'active')),
    advanceBalance: Math.max(0, toIntToman(input.advanceBalance ?? prev?.advanceBalance ?? 0)),
    loanRemaining: Math.max(0, toIntToman(input.loanRemaining ?? prev?.loanRemaining ?? 0)),
    loanInstallment: Math.max(0, toIntToman(input.loanInstallment ?? prev?.loanInstallment ?? 0)),
    note: cleanText(input.note || prev?.note || '', 300),
    createdAt: prev?.createdAt || now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
  };
  const staff = [...payrollState.staff];
  if (existingIdx >= 0) staff[existingIdx] = record;
  else staff.push(record);
  return { state: { ...payrollState, staff }, record, before: prev };
}

/** افزودن حکم/تغییر حقوق با تاریخ اعمال (تاریخچه قبلی دست‌نخورده می‌ماند) */
export function addSalaryRevision(payrollState, input = {}, actor = 'کاربر') {
  const staffId = String(input.staffId || '');
  const staff = payrollState.staff.find((s) => s.id === staffId);
  if (!staff) throw new Error('پرسنل یافت نشد.');
  const effectiveFrom = cleanText(input.effectiveFrom || '', 10);
  if (!parseJalaliDateParts(effectiveFrom)) throw new Error('تاریخ اعمال حکم (YYYY/MM/DD) نامعتبر است.');
  const record = {
    id: genId('sal'),
    staffId,
    effectiveFrom,
    baseSalary: Math.max(0, toIntToman(input.baseSalary || 0)),
    hourlyRate: Math.max(0, toIntToman(input.hourlyRate || 0)),
    housingAllowance: Math.max(0, toIntToman(input.housingAllowance || 0)),
    groceryBonus: Math.max(0, toIntToman(input.groceryBonus || 0)),
    childAllowance: input.childAllowance === '' || input.childAllowance === null || input.childAllowance === undefined
      ? null
      : Math.max(0, toIntToman(input.childAllowance)),
    bonus: Math.max(0, toIntToman(input.bonus || 0)),
    workerInsurancePctOverride:
      input.workerInsurancePctOverride === '' || input.workerInsurancePctOverride === null || input.workerInsurancePctOverride === undefined
        ? null
        : Math.max(0, Math.min(100, Number(input.workerInsurancePctOverride))),
    note: cleanText(input.note || '', 200),
    createdAt: Date.now(),
    createdBy: cleanText(actor, 60),
  };
  return {
    state: { ...payrollState, salaryHistory: [record, ...payrollState.salaryHistory] },
    record,
  };
}

/** ساخت فیش حقوقی ماهانه (پیش‌نویس) */
export function createMonthlyPayslip(payrollState, { staffId, ym, extras = {}, actor = 'کاربر' } = {}) {
  const staff = payrollState.staff.find((s) => s.id === staffId);
  if (!staff) throw new Error('پرسنل یافت نشد.');
  const m = String(ym || '').match(/^(\d{4})\/(\d{1,2})$/);
  if (!m) throw new Error('ماه حقوق (YYYY/MM) نامعتبر است.');
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const ymNorm = `${jy}/${String(jm).padStart(2, '0')}`;
  const dueDate = resolvePaydayForMonth(jy, jm, staff.payday, staff.holidayShift, payrollState.config?.holidays);
  const version = getEffectiveSalaryVersion(payrollState.salaryHistory, staffId, dueDate);
  const calc = calculatePayslipAmounts(staff, version, payrollState.config, extras);
  const paidExisting = payrollState.payslips.find((s) => s.staffId === staffId && s.ym === ymNorm && s.status === 'paid');
  if (paidExisting) {
    throw new Error(`برای ${staff.name} در ماه ${ymNorm} قبلاً فیش پرداخت‌شده ثبت شده است.`);
  }
  const existing = payrollState.payslips.find((s) => s.staffId === staffId && s.ym === ymNorm && s.status !== 'paid');
  const now = Date.now();
  const slip = {
    id: existing?.id || genId('slip'),
    staffId,
    staffName: staff.name,
    roleTitle: staff.roleTitle || '',
    ym: ymNorm,
    dueDate,
    status: existing?.status === 'partial' ? 'partial' : 'draft',
    salaryVersionId: version?.id || '',
    ...calc,
    paidAmount: existing?.paidAmount || 0,
    payments: Array.isArray(existing?.payments) ? existing.payments : [],
    note: cleanText(extras.note || existing?.note || '', 240),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
  };
  const payslips = existing
    ? payrollState.payslips.map((s) => (s.id === existing.id ? slip : s))
    : [slip, ...payrollState.payslips];
  return { state: { ...payrollState, payslips }, slip, before: existing || null };
}

/** تغییر وضعیت فیش: draft -> approved */
export function approvePayslip(payrollState, slipId, actor = 'کاربر') {
  const slip = payrollState.payslips.find((s) => s.id === slipId);
  if (!slip) throw new Error('فیش یافت نشد.');
  if (slip.status === 'paid') return { state: payrollState, slip, before: slip };
  const before = { ...slip };
  const nextSlip = { ...slip, status: 'approved', approvedAt: Date.now(), approvedBy: cleanText(actor, 60), updatedAt: Date.now() };
  return {
    state: { ...payrollState, payslips: payrollState.payslips.map((s) => (s.id === slipId ? nextSlip : s)) },
    slip: nextSlip,
    before,
  };
}

/**
 * پرداخت کامل یا قسطی فیش حقوقی به‌صورت ایدمپوتنت روی accData:
 * - یک ردیف هزینه در دسته‌ی `pay` (متصل به payrollSlipId) ایجاد می‌کند تا با هزینه‌ی دستی دوبار شمرده نشود.
 * - یک تراکنش نقدی خروجی در حساب انتخاب‌شده ثبت می‌کند.
 */
export function payPayslipIdempotent(accData, slipId, { amount, accountId = 'main_bank', date = '', note = '', paymentKey = '', actor = 'کاربر' } = {}) {
  const payroll = ensurePayrollState(accData);
  const slip = payroll.payslips.find((s) => s.id === slipId);
  if (!slip) throw new Error('فیش حقوقی یافت نشد.');
  const remaining = Math.max(0, toIntToman(slip.netPay) - toIntToman(slip.paidAmount));
  const payAmt = toIntToman(amount);
  if (payAmt <= 0) throw new Error('مبلغ پرداخت باید بیشتر از صفر باشد.');
  if (payAmt > remaining) throw new Error('مبلغ پرداخت از مانده فیش بیشتر است.');

  const payDate = cleanText(date || toJalaliISO(), 10);
  const idemKey = paymentKey ? String(paymentKey) : `payroll:${slip.id}:${payAmt}:${payDate}:${(slip.payments || []).length}`;
  if ((slip.payments || []).some((p) => p.idemKey === idemKey)) {
    return { accData, slip, expense: null, cashTxn: null, existed: true };
  }

  const now = Date.now();
  const paymentId = genId('ppay');
  const expenseId = `exp_pay_${paymentId}`;
  const txnId = `ctx_pay_${paymentId}`;
  const label = `حقوق ${slip.staffName} (${slip.ym})`;

  const expense = {
    id: expenseId,
    title: label,
    category: 'pay',
    amount: payAmt,
    date: payDate,
    accountId: cleanText(accountId, 60),
    note: cleanText(note || `پرداخت فیش حقوقی ${slip.ym}`, 240),
    payrollSlipId: slip.id,
    payrollPaymentId: paymentId,
    source: 'payroll',
    idempotencyKey: idemKey,
    createdAt: now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
    deletedAt: null,
  };

  const cashTxn = {
    id: txnId,
    accountId: cleanText(accountId, 60),
    direction: 'out',
    amount: payAmt,
    date: payDate,
    source: { type: 'payroll', id: paymentId },
    idempotencyKey: `payroll:${idemKey}`,
    note: cleanText(`${label}${note ? ` — ${note}` : ''}`, 240),
    status: 'confirmed',
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
    deletedAt: null,
  };

  const newPaid = toIntToman(slip.paidAmount) + payAmt;
  const newStatus = newPaid >= toIntToman(slip.netPay) ? 'paid' : 'partial';
  const nextSlip = {
    ...slip,
    paidAmount: newPaid,
    status: newStatus,
    payments: [...(slip.payments || []), { id: paymentId, idemKey, amount: payAmt, date: payDate, accountId, expenseId, cashTxnId: txnId, note: cleanText(note, 180), by: cleanText(actor, 60), at: now }],
    updatedAt: now,
    updatedBy: cleanText(actor, 60),
  };

  // کسر مساعده و قسط وام هنگام تسویه نهایی فیش (یک‌بار)
  let nextStaff = payroll.staff;
  if (newStatus === 'paid' && !slip.deductionsApplied) {
    nextSlip.deductionsApplied = true;
    nextStaff = payroll.staff.map((st) => {
      if (st.id !== slip.staffId) return st;
      return {
        ...st,
        advanceBalance: Math.max(0, toIntToman(st.advanceBalance) - toIntToman(slip.advanceDeduction || 0)),
        loanRemaining: Math.max(0, toIntToman(st.loanRemaining) - toIntToman(slip.loanDeduction || 0)),
      };
    });
  }

  const nextPayroll = {
    ...payroll,
    staff: nextStaff,
    payslips: payroll.payslips.map((s) => (s.id === slip.id ? nextSlip : s)),
  };

  const nextExpenses = [...(accData.expenses || []).filter((e) => e?.idempotencyKey !== idemKey), expense];
  const nextCashTxns = [...(accData.cashTxns || []).filter((t) => t?.idempotencyKey !== `payroll:${idemKey}`), cashTxn];

  return {
    accData: {
      ...accData,
      expenses: nextExpenses,
      cashTxns: nextCashTxns,
      payroll: nextPayroll,
    },
    slip: nextSlip,
    expense,
    cashTxn,
    existed: false,
  };
}

/**
 * فهرست «حقوق‌های سررسید» مرتب‌شده بر اساس نزدیکی:
 * برچسب‌ها: معوق / امروز / فردا / نزدیک (≤ warnDays) / آتی
 */
export function computeDuePayrolls(accData, todayJalali = toJalaliISO(), warnDays = null) {
  const payroll = ensurePayrollState(accData);
  const wDays = warnDays === null ? Math.max(1, Number(payroll.config?.warnDaysBeforeDue || 5)) : Number(warnDays);
  const todayParts = parseJalaliDateParts(todayJalali) || parseJalaliDateParts(toJalaliISO());
  const curYm = `${todayParts.jy}/${String(todayParts.jm).padStart(2, '0')}`;
  const items = [];

  // ۱) فیش‌های پرداخت‌نشده
  const coveredStaffYm = new Set();
  for (const slip of payroll.payslips) {
    if (!slip) continue;
    coveredStaffYm.add(`${slip.staffId}:${slip.ym}`);
    if (slip.status === 'paid') continue;
    const rem = Math.max(0, toIntToman(slip.netPay) - toIntToman(slip.paidAmount));
    if (rem <= 0) continue;
    const daysLeft = diffJalaliDays(todayJalali, slip.dueDate);
    items.push({
      id: `slip:${slip.id}`,
      kind: 'payslip',
      slipId: slip.id,
      staffId: slip.staffId,
      staffName: slip.staffName,
      roleTitle: slip.roleTitle || '',
      ym: slip.ym,
      dueDate: slip.dueDate,
      amount: rem,
      status: slip.status,
      daysLeft,
      urgencyLabel: daysLeft < 0 ? 'معوق' : daysLeft === 0 ? 'امروز' : daysLeft === 1 ? 'فردا' : daysLeft <= wDays ? `${faNumber(daysLeft)} روز مانده` : 'آتی',
      tone: daysLeft < 0 ? 'bad' : daysLeft <= 1 ? 'warn' : daysLeft <= wDays ? 'info' : 'muted',
    });
  }

  // ۲) پرسنل فعال بدون فیش در ماه جاری (پیش‌بینی خودکار سررسید)
  for (const st of payroll.staff) {
    if (!st || st.status !== 'active') continue;
    if (coveredStaffYm.has(`${st.id}:${curYm}`)) continue;
    const dueDate = resolvePaydayForMonth(todayParts.jy, todayParts.jm, st.payday, st.holidayShift, payroll.config?.holidays);
    const ver = getEffectiveSalaryVersion(payroll.salaryHistory, st.id, dueDate);
    const est = ver ? calculatePayslipAmounts(st, ver, payroll.config).netPay : 0;
    const daysLeft = diffJalaliDays(todayJalali, dueDate);
    items.push({
      id: `est:${st.id}:${curYm}`,
      kind: 'projected',
      slipId: '',
      staffId: st.id,
      staffName: st.name,
      roleTitle: st.roleTitle || '',
      ym: curYm,
      dueDate,
      amount: est,
      status: 'projected',
      daysLeft,
      urgencyLabel: daysLeft < 0 ? 'معوق' : daysLeft === 0 ? 'امروز' : daysLeft === 1 ? 'فردا' : daysLeft <= wDays ? `${faNumber(daysLeft)} روز مانده` : 'آتی',
      tone: daysLeft < 0 ? 'bad' : daysLeft <= 1 ? 'warn' : daysLeft <= wDays ? 'info' : 'muted',
    });
  }

  items.sort((a, b) => a.daysLeft - b.daysLeft || b.amount - a.amount);
  const totalDue = items.reduce((s, x) => s + x.amount, 0);
  const urgentCount = items.filter((x) => x.daysLeft <= wDays).length;
  return { items, totalDue, urgentCount, overdueCount: items.filter((x) => x.daysLeft < 0).length };
}

/** خروجی CSV امن (خنثی‌سازی فرمول اکسل) */
export function buildPayrollCsv(payslips = []) {
  const headers = ['ماه', 'نام پرسنل', 'سمت', 'سررسید', 'وضعیت', 'ناخالص (تومان)', 'بیمه کارگر', 'مالیات', 'سایر کسورات', 'خالص پرداختی', 'پرداخت‌شده', 'مانده'];
  const rows = payslips.map((s) => [
    s.ym || '',
    s.staffName || '',
    s.roleTitle || '',
    s.dueDate || '',
    PAYROLL_SLIP_STATUSES[s.status] || s.status || '',
    toIntToman(s.gross),
    toIntToman(s.workerInsurance),
    toIntToman(s.tax),
    toIntToman(s.advanceDeduction) + toIntToman(s.loanDeduction) + toIntToman(s.otherDeduction),
    toIntToman(s.netPay),
    toIntToman(s.paidAmount),
    Math.max(0, toIntToman(s.netPay) - toIntToman(s.paidAmount)),
  ]);
  return buildSafeCsv(headers, rows);
}
