import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { Calc, Ledger, Money } from '../web/src/core/accountingEngine.js';
import { buildProductStats } from '../web/src/modules/productsEngine.js';

test('Stage 1.1: buildProductStats counts multi-line order line-by-line with exact total qty & proportional revenue', () => {
  const order = {
    id: 'ord_s1_ml',
    code: 5100,
    date: '1405/05/01',
    product: 'کفش ۱ + کیف ۲ ×2',
    amount: 4_000_000,
    status: 'shipped',
    lines: [
      { lineId: 'ord_s1_ml_ln_1', name: 'کفش ۱', qty: 1, unitPrice: 2_000_000, buyPrice: 1_100_000, color: 'مشکی', size: '42', supplier: 'الف', supplierId: 'sup_a' },
      { lineId: 'ord_s1_ml_ln_2', name: 'کیف ۲', qty: 2, unitPrice: 1_000_000, buyPrice: 500_000, color: 'عسلی', supplier: 'ب', supplierId: 'sup_b' },
    ],
  };
  const stats = buildProductStats([order], {
    range: 'all',
    includePending: true,
    accData: { orderFin: { ord_s1_ml: { buy: 2_100_000 } }, settings: {} },
    catalog: [],
  });
  assert.equal(stats.totals.qty, 3);
  assert.equal(stats.totals.revenue, 4_000_000);
  assert.equal(stats.allProducts.length, 2);
});

test('Stage 1.2a: shared discount FULL return with customerRefund=4,000,000 reverses 100% settlementBase & commission', () => {
  const order = {
    id: 'ord_sd_full',
    code: 5201,
    date: '1405/05/10',
    product: 'کفش مجلسی',
    amount: 5_000_000,
    amountToman: 5_000_000,
    discountAmount: 1_000_000,
    platformDiscountShareBp: 5000, // 50% platform share -> settlementBase = 4,500,000
    paymentMethod: 'snappay',
    status: 'delivered',
  };
  const settings = {
    pct: { vat: 0, tax: 0 },
    comm: { snappay: 1000 }, // 10% -> commission = 450,000
  };
  const om = {
    type: 'return',
    returnAmount: 4_000_000, // actual amount refunded to customer
  };
  const fin = Calc.calculateOrderFinancial(order, settings, { buy: 2_000_000 }, om, 5500, {
    platformConfigs: [{ key: 'snappay', label: 'اسنپ‌پی', feeBp: 1000, feeSchedule: [] }],
  });
  assert.equal(fin.netSales, 0, 'full customer refund (4M on 5M-1M) must leave 0 netSales');
  assert.equal(fin.commission, 0, 'full customer refund must reverse 100% commission');
  assert.equal(fin.customerRefundAmount, 4_000_000);
  assert.equal(fin.grossReturnedAmount, 5_000_000);
  assert.equal(fin.sharedDiscountReturnBreakdown.settlementBaseReversed, 4_500_000);
  assert.equal(fin.sharedDiscountReturnBreakdown.commissionReversed, 450_000);
});

test('Stage 1.2b: shared discount 50% return with customerRefund=2,000,000 reverses 50% and cash refund outflow is strictly 2,000,000', () => {
  const order = {
    id: 'ord_sd_half',
    code: 5202,
    date: '1405/05/11',
    product: 'کیف چرم',
    amount: 5_000_000,
    amountToman: 5_000_000,
    discountAmount: 1_000_000,
    platformDiscountShareBp: 5000, // customerPays = 4,000,000, settlementBase = 4,500,000
    paymentMethod: 'card',
    status: 'delivered',
  };
  const settings = {
    pct: { vat: 0, tax: 0, cash: 1000 },
  };
  const extraCtx = {
    platformConfigs: [],
  };
  const omCustomer = {
    type: 'return',
    returnAmount: 2_000_000, // 50% of customerPays (4,000,000)
  };
  const rCust = Calc.calculateOrderFinancial(order, settings, { buy: 2_000_000 }, omCustomer, 5500, extraCtx);
  assert.equal(rCust.netSales, 2_250_000, '50% return must reverse 50% of settlementBase (4.5M -> 2.25M)');
  assert.equal(rCust.commission, 225_000, '50% return must reverse 50% of commission (450k -> 225k)');
  assert.equal(rCust.customerRefundAmount, 2_000_000);
  assert.equal(rCust.grossReturnedAmount, 2_500_000);

  // Even when grossReturned basis (2,500,000) is passed, cash refund outflow must be 2,000,000 NOT 2,500,000
  const omGross = {
    type: 'return',
    returnAmount: 2_500_000,
    returnAmountBasis: 'gross',
  };
  const rGross = Calc.calculateOrderFinancial(order, settings, { buy: 2_000_000 }, omGross, 5500, extraCtx);
  assert.equal(rGross.netSales, 2_250_000);
  assert.equal(rGross.commission, 225_000);
  assert.equal(rGross.customerRefundAmount, 2_000_000);
  assert.equal(rGross.grossReturnedAmount, 2_500_000);

  const accData = {
    settings,
    platformConfigs: [],
    accounts: [{ id: 'acc_card', name: 'کارت', type: 'bank', isDefault: true }],
    paymentChannels: [{ key: 'card', accountId: 'acc_card' }],
    orderFin: { ord_sd_half: { buy: 2_000_000, payChannel: 'card', cashAccountId: 'acc_card' } },
    cashTxns: [],
  };
  const txnsCust = Ledger.computeOrderCashTxns(order, accData, { ord_sd_half: omCustomer });
  const refTxnCust = txnsCust.find((t) => t.source?.type === 'refund');
  assert.ok(refTxnCust, 'refund cash txn must be created');
  assert.equal(refTxnCust.amount, 2_000_000);

  const txnsGross = Ledger.computeOrderCashTxns(order, accData, { ord_sd_half: omGross });
  const refTxnGross = txnsGross.find((t) => t.source?.type === 'refund');
  assert.ok(refTxnGross, 'refund cash txn must be created');
  assert.equal(refTxnGross.amount, 2_000_000, 'cash refund outflow must equal customerRefund (2M), NOT grossReturned (2.5M)');
});

test('Stage 1.4: Money.parseToman keeps default decimal compat while order & accounting forms enforce strictInt:true', () => {
  assert.equal(Money.parseToman('1500.5').ok, true);
  assert.equal(Money.parseToman('1500.5').value, 1501);
  assert.equal(Money.parseToman('1500.5', { strictInt: true }).ok, false);
  assert.equal(Money.parseToman('1500٫5', { strictInt: true }).ok, false);
  assert.equal(Money.parseToman('1٬500٬000', { strictInt: true }).value, 1_500_000);

  const files = [
    'web/src/modules/orders.js',
    'web/src/modules/ordersDetailModal.js',
    'web/src/modules/accounting.js',
    'web/src/modules/accountingBankModals.js',
    'web/src/modules/accountingReceivablesModals.js',
    'web/src/modules/accountingTabs/ledgerTab.js',
    'web/src/modules/accountingTabs/receivablesTab.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.match(src, /strictInt:\s*true/, `${rel} must use strictInt: true for user money inputs`);
  }
});
