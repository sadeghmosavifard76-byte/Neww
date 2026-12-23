/**
 * تب «حقوق پرسنل» (حسابداری ← پول ← حقوق پرسنل) — Stage 5
 * - اول موبایل (۳۶۰px)، راست‌به‌چپ، بدون inline style (CSP سخت)
 * - پرونده پرسنل، حکم با تاریخ اعمال، فیش حقوقی (پیش‌نویس ← تأیید ← پرداخت ایدمپوتنت)،
 *   قوانین و نرخ‌های قابل ویرایش، گزارش/CSV/چاپ A4، و دسترسی payroll.view/manage/pay
 */
import { esc, hasPermission } from '../../core/security.js';
import { faNumber, toJalaliISO } from '../../core/jalali.js';
import { downloadBlob } from '../../services/importExport.js';
import { showToast } from '../../ui/feedback.js';
import { openAccountingFormDialog } from './shared.js';
import { accRepo, Money } from '../../core/accountingEngine.js';
import {
  PAYROLL_PAY_METHODS,
  PAYROLL_SLIP_STATUSES,
  ensurePayrollState,
  isPayrollConfigIncomplete,
  getEffectiveSalaryVersion,
  upsertStaffMember,
  addSalaryRevision,
  createMonthlyPayslip,
  approvePayslip,
  payPayslipIdempotent,
  computeDuePayrolls,
  buildPayrollCsv,
} from '../../core/payrollEngine.js';

let payrollSubTab = 'due'; // due | staff | rules | reports

function fmt(n, masked) {
  return Money.format(n, { masked });
}

function payMethodLabel(key) {
  return PAYROLL_PAY_METHODS.find((p) => p.key === key)?.label || key;
}

function openStaffModal(payrollState, existing, actor, onDone) {
  const s = existing || {};
  const body = `
    <div class="form-grid">
      <label class="field"><span>نام و نام خانوادگی *</span><input id="pr-name" type="text" value="${esc(s.name || '')}" required /></label>
      <label class="field"><span>سمت / عنوان شغلی</span><input id="pr-role" type="text" value="${esc(s.roleTitle || '')}" /></label>
      <label class="field"><span>روش پرداخت</span>
        <select id="pr-method">${PAYROLL_PAY_METHODS.map((m) => `<option value="${esc(m.key)}" ${s.payMethod === m.key ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
      </label>
      <label class="field"><span>تاریخ شروع همکاری</span><input id="pr-start" type="text" placeholder="1405/01/01" value="${esc(s.startDate || toJalaliISO())}" / data-jalali-date></label>
      <label class="field"><span>تاریخ پایان (اختیاری)</span><input id="pr-end" type="text" placeholder="YYYY/MM/DD" value="${esc(s.endDate || '')}" /></label>
      <label class="field"><span>روز پرداخت ماهانه (۳۱ = آخر ماه)</span><input id="pr-payday" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="31" value="${esc(s.payday ?? 31)}" /></label>
      <label class="field"><span>انتقال در جمعه/تعطیل</span>
        <select id="pr-shift">
          <option value="prev" ${s.holidayShift !== 'next' ? 'selected' : ''}>روز کاری قبل</option>
          <option value="next" ${s.holidayShift === 'next' ? 'selected' : ''}>روز کاری بعد</option>
        </select>
      </label>
      <label class="field"><span>تعداد فرزند</span><input id="pr-children" type="text" inputmode="numeric" data-numeric="int" data-min="0" data-max="15" value="${esc(s.childCount ?? 0)}" /></label>
      <label class="field"><span>نام بانک / صاحب حساب</span><input id="pr-bank" type="text" value="${esc(s.bankLabel || '')}" /></label>
      <label class="field"><span>۴ رقم آخر کارت/حساب</span><input id="pr-last4" type="text" maxlength="4" value="${esc(s.bankLast4 || '')}" /></label>
      <label class="field"><span>مانده مساعده (تومان)</span><input id="pr-adv" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(s.advanceBalance ?? 0)}" /></label>
      <label class="field"><span>مانده وام (تومان)</span><input id="pr-loan" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(s.loanRemaining ?? 0)}" /></label>
      <label class="field"><span>وضعیت</span>
        <select id="pr-status">
          <option value="active" ${s.status !== 'inactive' ? 'selected' : ''}>فعال</option>
          <option value="inactive" ${s.status === 'inactive' ? 'selected' : ''}>غیرفعال</option>
        </select>
      </label>
      <label class="field"><span>یادداشت</span><input id="pr-note" type="text" value="${esc(s.note || '')}" /></label>
    </div>
  `;
  const dlg = openAccountingFormDialog({
    title: existing ? `ویرایش پرونده ${s.name}` : 'ثبت پرسنل جدید',
    bodyHtml: body,
    confirmText: 'ذخیره پرونده',
    onConfirm: (el) => {
      const name = el.querySelector('#pr-name')?.value?.trim();
      if (!name) {
        showToast('نام پرسنل الزامی است.', 'warn');
        return false;
      }
      const res = upsertStaffMember(payrollState, {
        id: existing?.id,
        name,
        roleTitle: el.querySelector('#pr-role')?.value,
        payMethod: el.querySelector('#pr-method')?.value,
        startDate: el.querySelector('#pr-start')?.value,
        endDate: el.querySelector('#pr-end')?.value,
        payday: el.querySelector('#pr-payday')?.value,
        holidayShift: el.querySelector('#pr-shift')?.value,
        childCount: el.querySelector('#pr-children')?.value,
        bankLabel: el.querySelector('#pr-bank')?.value,
        bankLast4: el.querySelector('#pr-last4')?.value,
        advanceBalance: el.querySelector('#pr-adv')?.value,
        loanRemaining: el.querySelector('#pr-loan')?.value,
        status: el.querySelector('#pr-status')?.value,
        note: el.querySelector('#pr-note')?.value,
      }, actor);
      accRepo.mutateWithAudit(
        (draft) => ({ ...draft, payroll: res.state }),
        { actor, entity: 'payroll_staff', entityId: res.record.id, action: existing ? 'update' : 'create', before: res.before, after: res.record }
      );
      showToast('پرونده پرسنل ذخیره شد.', 'ok');
      onDone?.();
      return true;
    },
  });
  return dlg;
}

function openSalaryRevisionModal(payrollState, staff, actor, onDone) {
  const cur = getEffectiveSalaryVersion(payrollState.salaryHistory, staff.id, toJalaliISO()) || {};
  openAccountingFormDialog({
    title: `ثبت حکم حقوق جدید — ${staff.name}`,
    bodyHtml: `
      <p class="small muted">تغییر حقوق فقط با تاریخ اعمال جدید ثبت می‌شود و سوابق قبلی هرگز پاک نمی‌شوند.</p>
      <div class="form-grid">
        <label class="field"><span>از تاریخ (YYYY/MM/DD) *</span><input id="sr-from" type="text" value="${esc(toJalaliISO())}" / data-jalali-date></label>
        <label class="field"><span>حقوق پایه ماهانه (تومان)</span><input id="sr-base" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.baseSalary ?? 0)}" /></label>
        <label class="field"><span>نرخ ساعتی (تومان، برای ساعتی)</span><input id="sr-hour" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.hourlyRate ?? 0)}" /></label>
        <label class="field"><span>حق مسکن (تومان)</span><input id="sr-house" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.housingAllowance ?? payrollState.config?.housingAllowance ?? 0)}" /></label>
        <label class="field"><span>بن کارگری (تومان)</span><input id="sr-groc" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.groceryBonus ?? payrollState.config?.groceryBonus ?? 0)}" /></label>
        <label class="field"><span>حق اولاد کل (خالی = از نرخ تنظیمات)</span><input id="sr-child" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.childAllowance ?? '')}" /></label>
        <label class="field"><span>پاداش ثابت (تومان)</span><input id="sr-bonus" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cur.bonus ?? 0)}" /></label>
        <label class="field"><span>درصد بیمه کارگر اختصاصی (اختیاری)</span><input id="sr-ins" type="text" inputmode="decimal" data-numeric="decimal" data-min="0" data-max="100" data-step="0.1" value="${esc(cur.workerInsurancePctOverride ?? '')}" /></label>
        <label class="field"><span>توضیح حکم</span><input id="sr-note" type="text" value="" /></label>
      </div>
    `,
    confirmText: 'ثبت حکم جدید',
    onConfirm: (el) => {
      try {
        const res = addSalaryRevision(payrollState, {
          staffId: staff.id,
          effectiveFrom: el.querySelector('#sr-from')?.value,
          baseSalary: el.querySelector('#sr-base')?.value,
          hourlyRate: el.querySelector('#sr-hour')?.value,
          housingAllowance: el.querySelector('#sr-house')?.value,
          groceryBonus: el.querySelector('#sr-groc')?.value,
          childAllowance: el.querySelector('#sr-child')?.value,
          bonus: el.querySelector('#sr-bonus')?.value,
          workerInsurancePctOverride: el.querySelector('#sr-ins')?.value,
          note: el.querySelector('#sr-note')?.value,
        }, actor);
        accRepo.mutateWithAudit(
          (draft) => ({ ...draft, payroll: res.state }),
          { actor, entity: 'payroll_revision', entityId: res.record.id, action: 'create', before: cur, after: res.record }
        );
        showToast('حکم حقوق جدید ثبت شد.', 'ok');
        onDone?.();
        return true;
      } catch (err) {
        showToast(err?.message || 'خطا در ثبت حکم حقوق.', 'bad');
        return false;
      }
    },
  });
}

function openCreateSlipModal(payrollState, staff, ymDefault, actor, onDone) {
  openAccountingFormDialog({
    title: `صدور فیش حقوق — ${staff.name}`,
    bodyHtml: `
      <div class="form-grid">
        <label class="field"><span>ماه (YYYY/MM)</span><input id="ps-ym" type="text" value="${esc(ymDefault)}" /></label>
        <label class="field"><span>ساعات کارکرد (برای ساعتی)</span><input id="ps-hrs" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>پورسانت (تومان)</span><input id="ps-comm" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>اضافه‌کار (تومان)</span><input id="ps-ot" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>پاداش این ماه (تومان)</span><input id="ps-bonus" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>کسر مساعده (مانده: ${faNumber(staff.advanceBalance || 0)})</span><input id="ps-adv" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>کسر قسط وام (مانده: ${faNumber(staff.loanRemaining || 0)})</span><input id="ps-loan" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(staff.loanInstallment || 0)}" /></label>
        <label class="field"><span>سایر کسورات (تومان)</span><input id="ps-oth" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="0" /></label>
        <label class="field"><span>مالیات دستی (خالی = از پله‌های مالیاتی)</span><input id="ps-tax" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="" /></label>
        <label class="field"><span>یادداشت</span><input id="ps-note" type="text" value="" /></label>
      </div>
    `,
    confirmText: 'ایجاد پیش‌نویس فیش',
    onConfirm: (el) => {
      try {
        const res = createMonthlyPayslip(payrollState, {
          staffId: staff.id,
          ym: el.querySelector('#ps-ym')?.value?.trim(),
          actor,
          extras: {
            hoursWorked: el.querySelector('#ps-hrs')?.value,
            commissionAmount: el.querySelector('#ps-comm')?.value,
            overtime: el.querySelector('#ps-ot')?.value,
            bonus: el.querySelector('#ps-bonus')?.value,
            advanceDeduction: el.querySelector('#ps-adv')?.value,
            loanDeduction: el.querySelector('#ps-loan')?.value,
            otherDeduction: el.querySelector('#ps-oth')?.value,
            taxOverride: el.querySelector('#ps-tax')?.value,
            note: el.querySelector('#ps-note')?.value,
          },
        });
        accRepo.mutateWithAudit(
          (draft) => ({ ...draft, payroll: res.state }),
          { actor, entity: 'payroll_slip', entityId: res.slip.id, action: res.before ? 'update' : 'create', before: res.before, after: res.slip }
        );
        showToast('فیش حقوقی ثبت شد.', 'ok');
        onDone?.();
        return true;
      } catch (err) {
        showToast(err?.message || 'خطا در صدور فیش.', 'bad');
        return false;
      }
    },
  });
}

function openPaySlipModal(slip, accData, actor, onDone) {
  const remaining = Math.max(0, (Number(slip.netPay) || 0) - (Number(slip.paidAmount) || 0));
  const accounts = (accData.accounts || []).filter((a) => a && !a.deletedAt);
  const accOpts = accounts.length
    ? accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label || a.name || a.id)}</option>`).join('')
    : '<option value="main_bank">حساب اصلی / صندوق</option>';

  openAccountingFormDialog({
    title: `پرداخت حقوق — ${slip.staffName} (${slip.ym})`,
    bodyHtml: `
      <p class="small muted">پرداخت به‌صورت خودکار یک ردیف هزینه در دسته‌ی «حقوق و دستمزد (pay)» و یک تراکنش بانکی می‌سازد و با هزینه دستی دوبار شمرده نمی‌شود.</p>
      <div class="form-grid">
        <label class="field"><span>مبلغ پرداخت (مانده: ${faNumber(remaining)} تومان)</span><input id="pp-amt" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="${remaining}" value="${remaining}" /></label>
        <label class="field"><span>حساب پرداخت</span><select id="pp-acc">${accOpts}</select></label>
        <label class="field"><span>تاریخ پرداخت (YYYY/MM/DD)</span><input id="pp-date" type="text" value="${esc(toJalaliISO())}" / data-jalali-date></label>
        <label class="field"><span>یادداشت</span><input id="pp-note" type="text" value="" /></label>
      </div>
    `,
    confirmText: 'ثبت پرداخت',
    onConfirm: (el) => {
      try {
        let outSlip = null;
        accRepo.mutateWithAudit(
          (draft) => {
            const res = payPayslipIdempotent(draft, slip.id, {
              amount: el.querySelector('#pp-amt')?.value,
              accountId: el.querySelector('#pp-acc')?.value,
              date: el.querySelector('#pp-date')?.value,
              note: el.querySelector('#pp-note')?.value,
              actor,
            });
            outSlip = res.slip;
            return res.accData;
          },
          { actor, entity: 'payroll_payment', entityId: slip.id, action: 'pay', before: { paidAmount: slip.paidAmount, status: slip.status }, after: { paidAmount: outSlip?.paidAmount, status: outSlip?.status } }
        );
        showToast('پرداخت حقوق با موفقیت در دفتر ثبت شد.', 'ok');
        onDone?.();
        return true;
      } catch (err) {
        showToast(err?.message || 'خطا در پرداخت حقوق.', 'bad');
        return false;
      }
    },
  });
}

export function renderPayrollTab(container, shared) {
  const { accData, role, actor, masked, ctx } = shared;
  const canView = hasPermission(role, 'payroll.view');
  const canManage = hasPermission(role, 'payroll.manage');
  const canPay = hasPermission(role, 'payroll.pay');

  if (!canView) {
    container.innerHTML = '<div class="panel"><p class="muted">دسترسی به بخش حقوق پرسنل فقط برای مدیر کل و حسابدار مجاز است.</p></div>';
    return;
  }

  const payroll = ensurePayrollState(accData);
  const cfg = payroll.config;
  const cfgIncomplete = isPayrollConfigIncomplete(cfg);
  const todayIso = toJalaliISO();
  const curYm = todayIso.slice(0, 7);
  const due = computeDuePayrolls(accData, todayIso);
  const rerender = () => renderPayrollTab(container, { ...shared, accData: accRepo.getData() });

  const dueHtml = due.items.length
    ? due.items
        .map(
          (it) => `
          <div class="order-card compact-row">
            <div class="order-card-top">
              <div class="min-w-0">
                <strong>${esc(it.staffName)}</strong>
                <div class="small muted">${esc(it.roleTitle || 'پرسنل')} · ماه ${esc(it.ym)} · سررسید ${esc(it.dueDate)}</div>
              </div>
              <span class="pill pill-${esc(it.tone)}">${esc(it.urgencyLabel)}</span>
            </div>
            <div class="order-card-top mt-2">
              <strong class="mono">${esc(fmt(it.amount, masked))}</strong>
              <div class="btn-row">
                ${
                  it.kind === 'payslip' && canManage && it.status === 'draft'
                    ? `<button type="button" class="btn btn-sm btn-soft" data-pr-approve="${esc(it.slipId)}">تأیید فیش</button>`
                    : ''
                }
                ${
                  it.kind === 'payslip' && canPay
                    ? `<button type="button" class="btn btn-sm btn-gold" data-pr-pay="${esc(it.slipId)}">پرداخت</button>`
                    : ''
                }
                ${
                  it.kind === 'projected' && canManage
                    ? `<button type="button" class="btn btn-sm btn-gold" data-pr-gen-slip="${esc(it.staffId)}" data-pr-ym="${esc(it.ym)}">صدور فیش</button>`
                    : ''
                }
              </div>
            </div>
          </div>`
        )
        .join('')
    : '<p class="muted small">هیچ حقوق سررسید یا پیش‌بینی‌شده‌ای ثبت نشده است.</p>';

  const staffHtml = payroll.staff.length
    ? payroll.staff
        .map((st) => {
          const ver = getEffectiveSalaryVersion(payroll.salaryHistory, st.id, todayIso);
          const histCount = payroll.salaryHistory.filter((h) => h.staffId === st.id).length;
          return `
          <div class="order-card">
            <div class="order-card-top">
              <div class="min-w-0">
                <strong>${esc(st.name)}</strong>
                <div class="small muted">${esc(st.roleTitle || 'بدون سمت')} · ${esc(payMethodLabel(st.payMethod))} · پرداخت روز ${faNumber(st.payday)}</div>
                <div class="small muted">مساعده: ${esc(fmt(st.advanceBalance || 0, masked))} · مانده وام: ${esc(fmt(st.loanRemaining || 0, masked))} · احکام: ${faNumber(histCount)}</div>
              </div>
              <span class="pill ${st.status === 'active' ? 'pill-ok' : 'pill-muted'}">${st.status === 'active' ? 'فعال' : 'غیرفعال'}</span>
            </div>
            <div class="order-card-top mt-2">
              <span class="small">${ver ? `پایه فعلی (از ${esc(ver.effectiveFrom)}): ${esc(fmt(ver.baseSalary || ver.hourlyRate || 0, masked))}` : 'حکم حقوق ثبت نشده'}</span>
              <div class="btn-row">
                ${canManage ? `<button type="button" class="btn btn-sm btn-soft" data-pr-edit-staff="${esc(st.id)}">ویرایش</button>` : ''}
                ${canManage ? `<button type="button" class="btn btn-sm btn-soft" data-pr-new-rev="${esc(st.id)}">حکم جدید</button>` : ''}
                ${canManage ? `<button type="button" class="btn btn-sm btn-gold" data-pr-gen-slip="${esc(st.id)}" data-pr-ym="${esc(curYm)}">فیش ماه</button>` : ''}
              </div>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="muted small">هنوز پرسنلی ثبت نشده است.</p>';

  const rulesHtml = `
    <div class="panel">
      <h4>قوانین و نرخ‌های حقوق (قابل ویرایش)</h4>
      <p class="small muted">${esc(cfg.note || '')}</p>
      ${cfg.updatedAt ? `<p class="small">آخرین به‌روزرسانی: <strong>${esc(cfg.updatedAt)}</strong></p>` : '<p class="small warn-text">هنوز تاریخ به‌روزرسانی ثبت نشده است.</p>'}
      <div class="form-grid mt-2">
        <label class="field"><span>حداقل حقوق ماهانه (تومان)</span><input id="cfg-min" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cfg.minimumWage ?? '')}" /></label>
        <label class="field"><span>حق مسکن مصوب (تومان)</span><input id="cfg-house" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cfg.housingAllowance ?? '')}" /></label>
        <label class="field"><span>بن کارگری مصوب (تومان)</span><input id="cfg-groc" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cfg.groceryBonus ?? '')}" /></label>
        <label class="field"><span>حق اولاد هر فرزند (تومان)</span><input id="cfg-child" type="text" inputmode="numeric" data-numeric="int" data-min="0" value="${esc(cfg.childAllowancePerChild ?? '')}" /></label>
        <label class="field"><span>سهم بیمه کارگر (٪)</span><input id="cfg-wins" type="text" inputmode="decimal" data-numeric="decimal" data-min="0" data-max="100" data-step="0.1" value="${esc(cfg.workerInsurancePct ?? '')}" /></label>
        <label class="field"><span>سهم بیمه کارفرما (٪)</span><input id="cfg-eins" type="text" inputmode="decimal" data-numeric="decimal" data-min="0" data-max="100" data-step="0.1" value="${esc(cfg.employerInsurancePct ?? '')}" /></label>
        <label class="field"><span>ضریب اضافه‌کار</span><input id="cfg-ot" type="text" inputmode="decimal" data-numeric="decimal" data-min="1" data-step="0.05" value="${esc(cfg.overtimeMultiplier ?? 1.4)}" /></label>
        <label class="field"><span>هشدار چند روز قبل سررسید</span><input id="cfg-warn" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="30" value="${esc(cfg.warnDaysBeforeDue ?? 5)}" /></label>
        <label class="field"><span>تاریخ‌های تعطیل رسمی (با ویرگول)</span><input id="cfg-hol" type="text" placeholder="1405/01/01, 1405/01/02" value="${esc((cfg.holidays || []).join(', '))}" /></label>
      </div>
      ${canManage ? '<div class="btn-row mt-2"><button type="button" class="btn btn-gold" id="pr-save-cfg">ذخیره نرخ‌ها و قوانین</button></div>' : ''}
    </div>
  `;

  const slipsHtml = payroll.payslips.length
    ? payroll.payslips
        .map(
          (sl) => `
          <div class="order-card">
            <div class="order-card-top">
              <div class="min-w-0">
                <strong>${esc(sl.staffName)} · ${esc(sl.ym)}</strong>
                <div class="small muted">سررسید ${esc(sl.dueDate)} · خالص ${esc(fmt(sl.netPay, masked))} · پرداخت‌شده ${esc(fmt(sl.paidAmount || 0, masked))}</div>
              </div>
              <span class="pill pill-${sl.status === 'paid' ? 'ok' : sl.status === 'approved' ? 'info' : 'warn'}">${esc(PAYROLL_SLIP_STATUSES[sl.status] || sl.status)}</span>
            </div>
            <div class="small muted mt-2">${(sl.formulaLines || []).map((line) => `<div>• ${esc(line)}</div>`).join('')}</div>
          </div>`
        )
        .join('')
    : '<p class="muted small">هنوز فیش حقوقی صادر نشده است.</p>';

  container.innerHTML = `
    <div class="acc-section">
      ${
        cfgIncomplete
          ? '<div class="panel alert-warn"><p class="small">⚠️ نرخ‌های مصوب حقوق و بیمه هنوز توسط مدیر تکمیل نشده‌اند. پیش از صدور فیش رسمی، وارد زیربخش «قوانین و نرخ‌ها» شوید.</p></div>'
          : ''
      }
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">پرسنل فعال</div><div class="kpi-value">${faNumber(payroll.staff.filter((s) => s.status === 'active').length)}</div></div>
        <div class="kpi-card"><div class="kpi-label">کل حقوق سررسید</div><div class="kpi-value">${esc(fmt(due.totalDue, masked))}</div></div>
        <div class="kpi-card"><div class="kpi-label">معوق</div><div class="kpi-value">${faNumber(due.overdueCount)}</div></div>
        <div class="kpi-card"><div class="kpi-label">نزدیک سررسید</div><div class="kpi-value">${faNumber(due.urgentCount)}</div></div>
      </div>

      <div class="btn-row mt-2">
        <button type="button" class="btn btn-sm ${payrollSubTab === 'due' ? 'btn-gold' : 'btn-soft'}" data-pr-tab="due">سررسیدها</button>
        <button type="button" class="btn btn-sm ${payrollSubTab === 'staff' ? 'btn-gold' : 'btn-soft'}" data-pr-tab="staff">پرسنل (${faNumber(payroll.staff.length)})</button>
        <button type="button" class="btn btn-sm ${payrollSubTab === 'rules' ? 'btn-gold' : 'btn-soft'}" data-pr-tab="rules">قوانین و نرخ‌ها</button>
        <button type="button" class="btn btn-sm ${payrollSubTab === 'reports' ? 'btn-gold' : 'btn-soft'}" data-pr-tab="reports">فیش‌ها و گزارش</button>
        ${canManage ? '<button type="button" class="btn btn-sm btn-gold" id="pr-add-staff">＋ پرسنل جدید</button>' : ''}
      </div>

      <div class="mt-2" id="pr-tab-body">
        ${payrollSubTab === 'due' ? dueHtml : ''}
        ${payrollSubTab === 'staff' ? staffHtml : ''}
        ${payrollSubTab === 'rules' ? rulesHtml : ''}
        ${
          payrollSubTab === 'reports'
            ? `<div class="btn-row mb-2"><button type="button" class="btn btn-sm btn-soft" id="pr-export-csv">خروجی CSV</button><button type="button" class="btn btn-sm btn-soft" id="pr-print-a4">چاپ A4</button></div>${slipsHtml}`
            : ''
        }
      </div>
    </div>
  `;

  container.querySelectorAll('[data-pr-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      payrollSubTab = btn.dataset.prTab;
      rerender();
    });
  });

  container.querySelector('#pr-add-staff')?.addEventListener('click', () => openStaffModal(payroll, null, actor, rerender));
  container.querySelectorAll('[data-pr-edit-staff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = payroll.staff.find((s) => s.id === btn.dataset.prEditStaff);
      if (st) openStaffModal(payroll, st, actor, rerender);
    });
  });
  container.querySelectorAll('[data-pr-new-rev]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = payroll.staff.find((s) => s.id === btn.dataset.prNewRev);
      if (st) openSalaryRevisionModal(payroll, st, actor, rerender);
    });
  });
  container.querySelectorAll('[data-pr-gen-slip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = payroll.staff.find((s) => s.id === btn.dataset.prGenSlip);
      if (st) openCreateSlipModal(payroll, st, btn.dataset.prYm || curYm, actor, rerender);
    });
  });
  container.querySelectorAll('[data-pr-approve]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = approvePayslip(payroll, btn.dataset.prApprove, actor);
      accRepo.mutateWithAudit(
        (draft) => ({ ...draft, payroll: res.state }),
        { actor, entity: 'payroll_slip', entityId: res.slip.id, action: 'approve', before: res.before, after: res.slip }
      );
      showToast('فیش حقوق تأیید شد.', 'ok');
      rerender();
    });
  });
  container.querySelectorAll('[data-pr-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sl = payroll.payslips.find((s) => s.id === btn.dataset.prPay);
      if (sl) openPaySlipModal(sl, accRepo.getData(), actor, rerender);
    });
  });
  container.querySelector('#pr-save-cfg')?.addEventListener('click', () => {
    const parseOptNum = (id) => {
      const raw = container.querySelector(id)?.value?.trim();
      if (raw === '' || raw === undefined || raw === null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    const nextCfg = {
      ...cfg,
      minimumWage: parseOptNum('#cfg-min'),
      housingAllowance: parseOptNum('#cfg-house'),
      groceryBonus: parseOptNum('#cfg-groc'),
      childAllowancePerChild: parseOptNum('#cfg-child'),
      workerInsurancePct: parseOptNum('#cfg-wins'),
      employerInsurancePct: parseOptNum('#cfg-eins'),
      overtimeMultiplier: parseOptNum('#cfg-ot') || 1.4,
      warnDaysBeforeDue: Math.max(1, Math.min(30, parseOptNum('#cfg-warn') || 5)),
      holidays: String(container.querySelector('#cfg-hol')?.value || '')
        .split(/[،,]/)
        .map((x) => x.trim())
        .filter(Boolean),
      updatedAt: toJalaliISO(),
    };
    accRepo.mutateWithAudit(
      (draft) => ({ ...draft, payroll: { ...payroll, config: nextCfg } }),
      { actor, entity: 'payroll_config', entityId: 'config', action: 'update', before: cfg, after: nextCfg }
    );
    showToast('قوانین و نرخ‌های حقوق ذخیره شد.', 'ok');
    rerender();
  });
  container.querySelector('#pr-export-csv')?.addEventListener('click', () => {
    const csv = buildPayrollCsv(payroll.payslips);
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `payroll-${curYm.replace('/', '-')}.csv`);
  });
  container.querySelector('#pr-print-a4')?.addEventListener('click', () => {
    ctx?.toast?.('در حال آماده‌سازی چاپ A4…', 'info');
    window.print();
  });
}
