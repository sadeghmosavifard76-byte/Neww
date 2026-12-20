import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureCommitmentsState,
  validateScheduleTotal,
  upsertCommitment,
  recordCommitmentPaymentIdempotent,
  buildUnifiedCommitmentsFeed,
  buildCreditorProfile,
} from '../web/src/core/commitmentsEngine.js';

test('Stage 6: Schedule validation, accrual rule, idempotent payment, and deduplicated 7/30/90 feed', () => {
  let accData = {
    cheques: [
      { id: 'ch_linked', dir: 'out', amount: 5_000_000, due: '1405/09/15', status: 'pending', payee: 'مالک فروشگاه' },
      { id: 'ch_free', dir: 'out', amount: 3_000_000, due: '1405/09/12', status: 'pending', payee: 'تولیدی بهار' },
    ],
    cashTxns: [],
    payroll: {
      staff: [{ id: 'e1', name: 'سارا', status: 'active', payday: 20, holidayShift: 'prev' }],
      salaryHistory: [{ id: 's1', staffId: 'e1', effectiveFrom: '1405/01/01', baseSalary: 10_000_000 }],
      payslips: [],
      config: { workerInsurancePct: 0, holidays: [] },
    },
  };

  assert.equal(validateScheduleTotal(10_000_000, [{ amount: 4_000_000 }, { amount: 6_000_000 }]).ok, true);
  assert.equal(validateScheduleTotal(10_000_000, [{ amount: 4_000_000 }, { amount: 5_000_000 }]).ok, false);

  let cState = ensureCommitmentsState(accData);
  const res = upsertCommitment(
    cState,
    {
      title: 'قرارداد اجاره فروشگاه',
      counterparty: 'مالک فروشگاه',
      type: 'rent',
      dealDate: '1405/09/01',
      totalAmount: 5_000_000,
      recurringMonthly: true,
      recurringDay: 15,
      schedule: [{ id: 'sc1', dueDate: '1405/09/15', amount: 5_000_000, paidAmount: 0, label: 'آذر', linkedChequeId: 'ch_linked' }],
    },
    'مدیر'
  );
  cState = res.state;
  // Accrual rule: commitment itself does NOT post a ledger/cash transaction
  assert.equal(res.record.ledgerRecognized, false);
  assert.equal(accData.cashTxns.length, 0);

  accData = { ...accData, commitments: cState };
  const supplierLedgers = [{ name: 'کارگاه چرم تبریز', dueBalance: 8_000_000, totalDue: 12_000_000, totalPaid: 4_000_000 }];

  const feed = buildUnifiedCommitmentsFeed({
    accData,
    supplierLedgers,
    todayJalali: '1405/09/10',
    accountBalances: 6_000_000,
  });

  // ch_linked must NOT be double-counted with sc1!
  assert.equal(feed.rows.filter((r) => r.chequeId === 'ch_linked').length, 0);
  assert.equal(feed.rows.filter((r) => r.chequeId === 'ch_free').length, 1);
  // Open supplier order + recurring next-month rent + payroll included once each
  assert.equal(feed.rows.filter((r) => r.sourceKind === 'supplier').length, 1);
  assert.equal(feed.rows.filter((r) => r.sourceKind === 'recurring_rent').length, 1);
  assert.equal(feed.rows.filter((r) => r.sourceKind === 'payroll').length, 1);
  assert.ok(feed.due30 > 6_000_000);
  assert.equal(feed.hasDeficit, true);
  assert.ok(feed.deficit30 > 0);

  // Unified creditor profile aggregates deals and timeline
  const prof = buildCreditorProfile('مالک فروشگاه', { accData, supplierLedgers, feed, todayJalali: '1405/09/10' });
  assert.equal(prof.totalDeals, 5_000_000);
  assert.ok(prof.unifiedRows.length >= 1);

  // Partial payment posts cash txn idempotently
  const pay1 = recordCommitmentPaymentIdempotent(accData, res.record.id, { amount: 2_000_000, date: '1405/09/12', paymentKey: 'pk1', actor: 'حسابدار' });
  assert.equal(pay1.existed, false);
  assert.equal(pay1.item.paidAmount, 2_000_000);
  assert.equal(pay1.accData.cashTxns.length, 1);
  const pay1Dup = recordCommitmentPaymentIdempotent(pay1.accData, res.record.id, { amount: 2_000_000, date: '1405/09/12', paymentKey: 'pk1', actor: 'حسابدار' });
  assert.equal(pay1Dup.existed, true);
  assert.equal(pay1Dup.accData.cashTxns.length, 1);
});
