import test from 'node:test';
import assert from 'node:assert/strict';
import {
  jalaliMonthLength,
  isFridayJalali,
  resolvePaydayForMonth,
  upsertStaffMember,
  addSalaryRevision,
  getEffectiveSalaryVersion,
  createMonthlyPayslip,
  approvePayslip,
  payPayslipIdempotent,
  computeDuePayrolls,
  buildPayrollCsv,
  ensurePayrollState,
  isPayrollConfigIncomplete,
} from '../web/src/core/payrollEngine.js';
import { can, ROLE_PRESETS } from '../web/src/core/security.js';
import { canRole, filterPrivateSnapshotForRole } from '../server/permissions.mjs';

test('Stage 5: Jalali month lengths (29/30/31 + leap Esfand) and Friday/holiday payday shift', () => {
  assert.equal(jalaliMonthLength(1405, 1), 31); // Farvardin
  assert.equal(jalaliMonthLength(1405, 7), 30); // Mehr
  assert.equal(jalaliMonthLength(1403, 12), 30); // Leap year Esfand
  assert.equal(jalaliMonthLength(1404, 12), 29); // Non-leap Esfand
  assert.equal(jalaliMonthLength(1405, 12), 29); // Non-leap Esfand

  // End-of-month payday=31 clamps to actual month length
  const endEsfand = resolvePaydayForMonth(1405, 12, 31, 'prev');
  assert.match(endEsfand, /^1405\/12\/(2[0-9])$/);
  const [jy, jm, jd] = endEsfand.split('/').map(Number);
  assert.equal(isFridayJalali(jy, jm, jd), false);

  // Holiday shift moves to non-holiday working day
  const shifted = resolvePaydayForMonth(1405, 1, 1, 'next', ['1405/01/01', '1405/01/02']);
  assert.notEqual(shifted, '1405/01/01');
  assert.notEqual(shifted, '1405/01/02');
});

test('Stage 5: Versioned salary history, payslip workflow, idempotent pay expense, and CSV safety', () => {
  let accData = { expenses: [], cashTxns: [], accounts: [{ id: 'b1', label: 'بانک اصلی' }] };
  let p = ensurePayrollState(accData);
  assert.equal(isPayrollConfigIncomplete(p.config), true, 'Uncertain legal rates must start empty with warning');

  p.config = { ...p.config, minimumWage: 10_000_000, workerInsurancePct: 7, employerInsurancePct: 20, taxBrackets: [{ upTo: 12_000_000, ratePct: 0 }, { upTo: null, ratePct: 10 }], updatedAt: '1405/01/01' };
  const sRes = upsertStaffMember(p, { name: 'علی رضایی', roleTitle: 'فروشنده', payday: 5, advanceBalance: 1_000_000, loanRemaining: 5_000_000, loanInstallment: 1_000_000 }, 'مدیر');
  p = sRes.state;

  // Version 1 & Version 2 (history preserved)
  p = addSalaryRevision(p, { staffId: sRes.record.id, effectiveFrom: '1405/01/01', baseSalary: 12_000_000, housingAllowance: 1_000_000, groceryBonus: 1_000_000 }, 'مدیر').state;
  p = addSalaryRevision(p, { staffId: sRes.record.id, effectiveFrom: '1405/06/01', baseSalary: 15_000_000, housingAllowance: 1_000_000, groceryBonus: 1_000_000 }, 'مدیر').state;
  assert.equal(p.salaryHistory.length, 2);
  assert.equal(getEffectiveSalaryVersion(p.salaryHistory, sRes.record.id, '1405/03/01').baseSalary, 12_000_000);
  assert.equal(getEffectiveSalaryVersion(p.salaryHistory, sRes.record.id, '1405/08/01').baseSalary, 15_000_000);

  // Create -> Approve -> Partial Pay -> Final Pay (idempotent)
  const slRes = createMonthlyPayslip(p, { staffId: sRes.record.id, ym: '1405/09', extras: { advanceDeduction: 500_000, loanDeduction: 1_000_000 }, actor: 'حسابدار' });
  p = slRes.state;
  assert.equal(slRes.slip.status, 'draft');
  assert.ok(slRes.slip.netPay > 0);
  assert.ok(slRes.slip.formulaLines.length >= 4);

  p = approvePayslip(p, slRes.slip.id, 'حسابدار').state;
  accData = { ...accData, payroll: p };

  const due = computeDuePayrolls(accData, '1405/09/05');
  assert.equal(due.items.length, 1);
  assert.equal(due.items[0].amount, slRes.slip.netPay);

  const half = Math.floor(slRes.slip.netPay / 2);
  const pay1 = payPayslipIdempotent(accData, slRes.slip.id, { amount: half, accountId: 'b1', date: '1405/09/05', paymentKey: 'k1', actor: 'حسابدار' });
  assert.equal(pay1.existed, false);
  assert.equal(pay1.slip.status, 'partial');
  assert.equal(pay1.accData.expenses.filter((e) => e.category === 'pay').length, 1);

  // Retry with same idempotency key does NOT double-count
  const pay1Dup = payPayslipIdempotent(pay1.accData, slRes.slip.id, { amount: half, accountId: 'b1', date: '1405/09/05', paymentKey: 'k1', actor: 'حسابدار' });
  assert.equal(pay1Dup.existed, true);
  assert.equal(pay1Dup.accData.expenses.filter((e) => e.category === 'pay').length, 1);

  const rem = slRes.slip.netPay - half;
  const pay2 = payPayslipIdempotent(pay1.accData, slRes.slip.id, { amount: rem, accountId: 'b1', date: '1405/09/10', paymentKey: 'k2', actor: 'حسابدار' });
  assert.equal(pay2.slip.status, 'paid');
  assert.equal(pay2.accData.payroll.staff[0].advanceBalance, 500_000);
  assert.equal(pay2.accData.payroll.staff[0].loanRemaining, 4_000_000);
  assert.equal(pay2.accData.expenses.filter((e) => e.category === 'pay').length, 2);
  assert.equal(pay2.accData.cashTxns.filter((t) => t.source?.type === 'payroll').length, 2);

  // CSV formula neutralization
  const csv = buildPayrollCsv([{ ...pay2.slip, staffName: '=CMD()' }]);
  assert.ok(!csv.includes(',=CMD()'), 'CSV must neutralize leading = formula');
});

test('Stage 5 & 6 RBAC: payroll and commitments allowed only for admin and accountant (client + server)', () => {
  for (const key of ['payroll.view', 'payroll.manage', 'payroll.pay', 'commitments.view', 'commitments.manage', 'commitments.pay']) {
    assert.equal(can({ role: 'admin', isAdmin: true, permissions: ['*'] }, key), true);
    assert.equal(can({ role: 'accountant', ...ROLE_PRESETS.accountant }, key), true);
    assert.equal(can({ role: 'staff', ...ROLE_PRESETS.operator }, key), false, `staff must NOT have ${key}`);
    assert.equal(can({ role: 'viewer', ...ROLE_PRESETS.viewer }, key), false, `viewer must NOT have ${key}`);
  }

  assert.equal(canRole('admin', 'payroll', 'view'), true);
  assert.equal(canRole('accountant', 'payroll', 'edit'), true);
  assert.equal(canRole('staff', 'payroll', 'view'), false);
  assert.equal(canRole('viewer', 'payroll', 'view'), false);
  assert.equal(canRole('staff', 'commitments', 'view'), false);
  assert.equal(canRole('viewer', 'commitments', 'view'), false);

  // Custom role with accounting.view but WITHOUT payroll.view/commitments.view gets stripped on server
  const priv = { accData: { expenses: [], payroll: { staff: [{ name: 'secret' }] }, commitments: { items: [{ title: 'rent' }] } } };
  const customUser = { role: 'staff', customRules: { accounting: { view: true }, payroll: { view: false }, commitments: { view: false } } };
  const filtered = filterPrivateSnapshotForRole(priv, customUser);
  assert.equal(filtered.accData.payroll, undefined);
  assert.equal(filtered.accData.commitments, undefined);
});
