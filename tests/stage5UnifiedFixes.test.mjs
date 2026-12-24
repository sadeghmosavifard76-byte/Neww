import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { parsePlatformNumber, mapSpreadsheetToPlatformSales, matchPlatformSales } from '../web/src/core/platformReconcile.js';
import { previewDiscountBatch } from '../web/src/core/platformDiscounts.js';
import { Reminders } from '../web/src/core/reminders.js';
import {
  runAccountingAudit,
  getCachedAccountingAudit,
  clearAccountingAuditCache,
} from '../web/src/modules/accountingAudit.js';
import { workflowApi } from '../web/src/core/orderWorkflow.js';

// --- 5.1: orderWorkflow.js uses resolveServerApiBase ---
test('Stage 5.1: orderWorkflow.js builds /api/v1/workflow/... URLs using resolveServerApiBase', async () => {
  const src = fs.readFileSync('web/src/core/orderWorkflow.js', 'utf8');
  assert.match(src, /resolveServerApiBase/, 'orderWorkflow.js must import/use resolveServerApiBase');

  const prevFetch = globalThis.fetch;
  const calledUrls = [];
  globalThis.fetch = async (url) => {
    calledUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      blob: async () => new Blob(['ok']),
    };
  };
  try {
    const customStore = {
      getState: () => ({ settings: { domesticBaseUrl: 'https://panel.example.ir' } }),
    };
    await workflowApi.getOverview(customStore);
    await workflowApi.getOrder('ord_99', customStore);
    await workflowApi.fetchAttachmentBlob('/api/v1/workflow/attachments/att_1', customStore);

    assert.equal(calledUrls[0], 'https://panel.example.ir/api/v1/workflow/overview');
    assert.equal(calledUrls[1], 'https://panel.example.ir/api/v1/workflow/orders/ord_99');
    assert.equal(calledUrls[2], 'https://panel.example.ir/api/v1/workflow/attachments/att_1');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// --- 5.2: platformReconcile.js dot thousand separators & no false fee_diff ---
test('Stage 5.2: platformReconcile parses dot-grouped thousands (120.000, 1.250.000) and avoids false fee_diff', () => {
  const p1 = parsePlatformNumber('120.000');
  assert.equal(p1.ok, true);
  assert.equal(p1.value, 120000);

  const p2 = parsePlatformNumber('1.250.000');
  assert.equal(p2.ok, true);
  assert.equal(p2.value, 1250000);

  const p3 = parsePlatformNumber('۱.۲۵۰.۰۰۰ تومان');
  assert.equal(p3.ok, true);
  assert.equal(p3.value, 1250000);

  const p4 = parsePlatformNumber('12.345.670 ریال', { isRial: true });
  assert.equal(p4.ok, true);
  assert.equal(p4.value, 1234567);

  // Decimal numbers still parse normally
  const pDec = parsePlatformNumber('120.5');
  assert.equal(pDec.ok, true);
  assert.equal(pDec.value, 121);

  // Spreadsheet row with dot-grouped fee & gross should match cleanly without false fee_diff
  const mapped = mapSpreadsheetToPlatformSales(
    [
      {
        'کد سفارش': 'SN-DOT-1',
        'تاریخ فروش': '1405/03/01',
        'مبلغ کل': '1.250.000',
        'کارمزد': '137.500', // 11% of 1,250,000
      },
      {
        'کد سفارش': 'SN-NOFEE-1',
        'تاریخ فروش': '1405/03/02',
        'مبلغ کل': '1.000.000',
        'کارمزد': '',
        'خالص': '',
      },
    ],
    {
      platformOrderRef: 'کد سفارش',
      saleDate: 'تاریخ فروش',
      grossAmount: 'مبلغ کل',
      feeAmount: 'کارمزد',
      netAmount: 'خالص',
    },
    { platform: 'snap' }
  );
  assert.equal(mapped.errorRows.length, 0, JSON.stringify(mapped.errorRows));
  assert.equal(mapped.validRows[0].grossAmount, 1250000);
  assert.equal(mapped.validRows[0].feeAmount, 137500);

  const matchRes = matchPlatformSales(
    mapped.validRows,
    [
      { id: 'o_dot', code: '5001', date: '1405/03/01', amount: 1250000, paymentMethod: 'snap', platformOrderRef: 'SN-DOT-1' },
      { id: 'o_nofee', code: '5002', date: '1405/03/02', amount: 1000000, paymentMethod: 'snap', platformOrderRef: 'SN-NOFEE-1' },
    ],
    { platform: 'snap', settings: { pct: { snap: 1100 } } }
  );
  assert.equal(matchRes.rows[0].matchStatus, 'matched');
  assert.equal(matchRes.rows[0].feeDiff, 0);
  // Missing both fee and net must NOT produce a false fee_diff
  assert.equal(matchRes.rows[1].matchStatus, 'matched');
  assert.equal(matchRes.rows[1].feeDiff, 0);
});

// --- 5.3: platformDiscounts.js & platformDiscountModal.js ---
test('Stage 5.3: platformDiscounts distinguishes empty fee from real 0, filters platformSales by platform, and recalculates profit tax after discount', () => {
  const orders = [
    { id: 'o1', code: '101', date: '1405/03/01', amount: 2_000_000, paymentMethod: 'snap', customerName: 'علی' },
    { id: 'o2', code: '102', date: '1405/03/01', amount: 2_000_000, paymentMethod: 'snap', customerName: 'رضا' },
  ];
  const accData = {
    orderFin: {
      o1: { buy: 1_000_000, payChannel: 'snap' },
      o2: { buy: 1_000_000, payChannel: 'snap' },
    },
    platformSales: [
      // o1 has EMPTY feeAmount ('') -> must NOT be treated as 0; must fall back to 11% = 220,000
      { id: 'ps1', platform: 'snap', matchedOrderId: 'o1', feeAmount: '', matchStatus: 'matched' },
      // o2 has a platformSale from DIGI (wrong platform!) with feeAmount: 0 -> must NOT leak into snap!
      { id: 'ps2', platform: 'digi', matchedOrderId: 'o2', feeAmount: 0, matchStatus: 'matched' },
    ],
    settings: {
      taxOn: 'profit',
      pct: { snap: 1100, tax: 1000, vat: 0 }, // 11% fee, 10% tax on profit
    },
  };

  const pv = previewDiscountBatch({
    platform: 'snap',
    mode: 'bulk',
    fromDate: '1405/03/01',
    toDate: '1405/03/05',
    totalAmount: 200_000, // 100,000 discount per order
    splitMode: 'equal',
    orders,
    accData,
    settings: accData.settings,
  });

  const r1 = pv.rows.find((r) => r.orderId === 'o1');
  const r2 = pv.rows.find((r) => r.orderId === 'o2');
  assert.equal(r1.commissionBefore, 220_000, 'empty feeAmount must fall back to platform fee rate');
  assert.equal(r2.commissionBefore, 220_000, 'digi platformSale must not leak into snap preview');

  // Tax recalculation on profit:
  // Before discount: netSales=2,000,000, comm=220,000, cost=1,000,000 => taxable=780,000, tax=78,000, profit=702,000
  // After 100,000 discount: comm=120,000 => taxable=880,000, tax=88,000, profit=792,000 (delta=+90,000, NOT +100,000)
  assert.equal(r1.profitBefore, 702_000);
  assert.equal(r1.profitAfter, 792_000);
  assert.equal(pv.totals.profitDelta, 180_000);

  // Real zero fee MUST still be respected when platform matches
  const pvZero = previewDiscountBatch({
    platform: 'snap',
    mode: 'bulk',
    fromDate: '1405/03/01',
    toDate: '1405/03/05',
    totalAmount: 100_000,
    splitMode: 'equal',
    orders: [orders[0]],
    accData: {
      ...accData,
      platformSales: [{ id: 'ps_z', platform: 'snap', matchedOrderId: 'o1', feeAmount: 0, matchStatus: 'matched' }],
    },
    settings: accData.settings,
  });
  assert.equal(pvZero.rows[0].commissionBefore, 0, 'explicit feeAmount 0 on matching platform must stay 0');

  // Modal contract checks: reset selection on filter change + clear uploaded excel button
  const modalSrc = fs.readFileSync('web/src/modules/platformDiscountModal.js', 'utf8');
  assert.match(modalSrc, /selectedOrderIds\s*=\s*\[\]/, 'must reset selectedOrderIds when filter changes');
  assert.match(modalSrc, /pdisc-clear-file/, 'must provide a clear uploaded excel button');
});

// --- 5.4: reminders.js & remindersModal.js ---
test('Stage 5.4: reminders fallback avoids double-subtracting settlements and remindersModal contracts are fixed', () => {
  const res = Reminders.computeDue('1405/03/10', {
    orders: [
      // Already settled order A (1,000,000 net -> 890,000 receivable after 11%)
      { id: 'ord_settled', code: '1', date: '1405/03/01', amount: 1_000_000, paymentMethod: 'snap' },
      // Pending order B (1,000,000 -> 890,000 receivable after 11%)
      { id: 'ord_open', code: '2', date: '1405/03/02', amount: 1_000_000, paymentMethod: 'snap' },
    ],
    accData: {
      orderFin: {
        ord_settled: { settleStatus: 'settled', payChannel: 'snap' },
        ord_open: { settleStatus: 'pending', payChannel: 'snap' },
      },
      settlements: [
        // Settlement ONLY for already-settled order A
        {
          id: 'st_1',
          platform: 'snap',
          status: 'confirmed',
          amount: 890_000,
          allocations: [{ orderId: 'ord_settled', amount: 890_000 }],
        },
      ],
      platformConfigs: [{ key: 'snap', label: 'اسنپ‌پی', feeBp: 1100, settleCycle: 'weekly', isInstallment: true }],
    },
    omMap: {},
  });

  const allPlat = [...res.overdue, ...res.today, ...res.upcoming].filter((r) => r.type === 'platform_settlement');
  assert.equal(allPlat.length, 1, 'open snap order must still produce a platform_settlement reminder');
  assert.equal(allPlat[0].amount, 890_000, 'settlement allocated to already-settled order must NOT be subtracted again from open order');

  // remindersModal.js fixes
  const rmSrc = fs.readFileSync('web/src/modules/remindersModal.js', 'utf8');
  assert.match(rmSrc, /saved\?\.id|typeof saved === 'string'/, 'must store receipt photo id, not entire record object');
  assert.match(rmSrc, /status === 'partial'/, 'must preserve partial installments when regenerating schedule');
  assert.match(rmSrc, /rowAmt > 0 && paidAmt >= rowAmt|Number\(r\.amount \|\| 0\) > 0 && paidAmt >=/, 'zero-amount draft row must not be locked as paid');
  assert.match(rmSrc, /toCanonicalPhone\(/, 'must canonicalize phone for CRM notes');
  assert.match(rmSrc, /d\.cd\[/, 'must store follow-up notes in d.cd[canon].notes');
  assert.doesNotMatch(rmSrc, /d\.cx\[ph\]\.notes\.unshift/, 'must not write follow-up notes to d.cx');
});

// --- 5.5: accountingAudit.js & accountingAuditPanel.js ---
test('Stage 5.5: accountingAudit filters om.cancelled/canceled, handles amountRial/amountToman, keys cache by accVersion, and panel updates aud-load-more', () => {
  clearAccountingAuditCache();
  const orders = [
    // Cancelled via om.cancelled -> excluded
    { id: 'aud_o1', code: '1', date: '1405/03/01', status: 'delivered', amount: 1000, product: 'کفش' },
    // Cancelled via status: 'canceled' -> excluded
    { id: 'aud_o2', code: '2', date: '1405/03/01', status: 'canceled', amount: 1000, product: 'کیف' },
    // Rial order (20,000,000 rial = 2,000,000 toman) with buy 1,000,000 -> NOT negative profit!
    { id: 'aud_o3', code: '3', date: '1405/03/01', status: 'delivered', amountRial: 20_000_000, product: 'کفش چرم' },
  ];
  const accData = {
    orderFin: { aud_o3: { buy: 1_000_000 } },
    productCatalog: [],
  };
  const omMap = {
    aud_o1: { cancelled: true },
  };

  const r1 = runAccountingAudit({ orders, accData, omMap, todayIso: '1405/03/10', rev: 1, accVersion: 1 });
  assert.equal(r1.findings.some((f) => f.entityId === 'aud_o1'), false, 'om.cancelled order must be excluded');
  assert.equal(r1.findings.some((f) => f.entityId === 'aud_o2'), false, 'status=canceled order must be excluded');
  assert.equal(r1.findings.some((f) => f.entityId === 'aud_o3' && f.ruleId === 'negative_profit'), false, 'amountRial must be converted ÷10');
  assert.equal(r1.findings.some((f) => f.entityId === 'aud_o3' && f.ruleId === 'suspicious_amount'), false, '2,000,000 toman is within normal range');

  // Cache invalidation on accVersion change
  const hitSame = getCachedAccountingAudit({ orders, accData, omMap, todayIso: '1405/03/10', rev: 1, accVersion: 1 });
  const missDiff = getCachedAccountingAudit({ orders, accData, omMap, todayIso: '1405/03/10', rev: 1, accVersion: 2 });
  assert.ok(hitSame, 'cache should hit for same accVersion');
  assert.equal(missDiff, null, 'cache must miss when accVersion changes');

  // Panel contract checks
  const panelSrc = fs.readFileSync('web/src/modules/accountingAuditPanel.js', 'utf8');
  assert.match(panelSrc, /accRepo\.version/, 'accountingAuditPanel must pass accRepo.version into audit cache params');
  assert.match(panelSrc, /#aud-load-more/, 'accountingAuditPanel must keep #aud-load-more updated after dismiss');
  assert.match(panelSrc, /renderFindingsListOnly\([^)]*wrap\.children\.length|refreshLoadMore|aud-load-more'\)\s*\)\s*\{?\s*renderFindingsListOnly/, 'must refresh load-more count after dismiss');
});

test('Stage 5 ESM smoke: modified modules resolve all named exports cleanly', async () => {
  const rm = await import('../web/src/modules/remindersModal.js');
  const pdm = await import('../web/src/modules/platformDiscountModal.js');
  const aap = await import('../web/src/modules/accountingAuditPanel.js');
  assert.equal(typeof rm.openInstallmentPlanModal, 'function');
  assert.equal(typeof pdm.openPlatformDiscountModal, 'function');
  assert.equal(typeof aap.renderAccountingAuditPanel, 'function');
});
