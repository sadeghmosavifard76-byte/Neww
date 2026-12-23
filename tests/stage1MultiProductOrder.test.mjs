import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  WAREHOUSE_SUPPLIER_LABEL,
  isWarehouseSupplier,
  allocateNextLineId,
  deriveOrderLines,
  computeOrderAmountFromLines,
  computeOrderBuyFromLines,
  summarizeOrderProductTitle,
  summarizeOrderSuppliers,
  validateOrderLinesInput,
  lineHasProtectedLinks,
  buildOrderFinLinesPatch,
  syncOrderFinFromOrderLines,
  deriveShipStatusFromLines,
} from '../web/src/core/orderLines.js';
import { normalizeOrderFinV6 } from '../web/src/core/accountingModelV6.js';
import { AccountingRepository } from '../web/src/core/accountingEngine.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('Stage 1.1: legacy single-product order derives implicit lineId without mutation and keeps financial numbers identical', () => {
  const legacyOrder = {
    id: 'ord_legacy_100',
    date: '1405/01/10',
    product: 'کیف دوشی چرم',
    amount: 1500000,
    supplier: 'چرم تبریز',
    sups: ['چرم تبریز'],
    color: 'مشکی',
    size: 'متوسط',
    barcode: '123456789012345678901234',
    parcel: { barcode: '123456789012345678901234', date: '1405/01/12' },
    accounting: { buyCost: 900000, shipCost: 85000 },
  };
  const snapBefore = JSON.stringify(legacyOrder);

  const lines = deriveOrderLines(legacyOrder, { buy: 900000, supplierId: 'sup_1' });
  assert.equal(JSON.stringify(legacyOrder), snapBefore, 'deriveOrderLines must not mutate legacy order');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].lineId, 'ord_legacy_100_ln_1');
  assert.equal(lines[0].name, 'کیف دوشی چرم');
  assert.equal(lines[0].qty, 1);
  assert.equal(lines[0].unitPrice, 1500000);
  assert.equal(lines[0].buyPrice, 900000);
  assert.equal(lines[0].sourcing, 'supplier');
  assert.equal(lines[0].supplierId, 'sup_1');
  assert.equal(computeOrderAmountFromLines(lines), 1500000);
  assert.equal(computeOrderBuyFromLines(lines), 900000);

  const fin = normalizeOrderFinV6(legacyOrder.id, { buy: 900000, ship: 85000, supplierId: 'sup_1' }, legacyOrder);
  assert.equal(fin.lines.length, 1);
  assert.equal(fin.lines[0].lineId, 'ord_legacy_100_ln_1');
  assert.equal(fin.lines[0].buyPrice, 900000);
  assert.equal(fin.buy, 900000);
  assert.equal(fin.supplierPayableStatus, 'due');
  assert.equal(deriveShipStatusFromLines(legacyOrder), 'shipped');
});

test('Stage 1.2: multi-product validation computes exact sum(qty * unitPrice) and buyTotal, detects warehouse sourcing', () => {
  assert.equal(isWarehouseSupplier(WAREHOUSE_SUPPLIER_LABEL), true);
  assert.equal(isWarehouseSupplier('انبار ما'), true);
  assert.equal(isWarehouseSupplier('چرم تبریز'), false);

  const res = validateOrderLinesInput([
    { name: 'کیف پول', qty: 2, unitPrice: 500000, buyPrice: 300000, supplier: 'چرم پارس', supplierId: 'sup_a' },
    { name: 'کمربند چرم', qty: 1, unitPrice: 750000, buyPrice: 400000, supplier: 'انبار خودمان' },
    { name: 'جاکارتی', qty: 3, unitPrice: 100000, buyPrice: 50000, supplier: 'چرم تبریز', supplierId: 'sup_b' },
  ], 'ord_multi_1');

  assert.equal(res.ok, true);
  assert.equal(res.lines.length, 3);
  assert.deepEqual(res.lines.map((l) => l.lineId), ['ord_multi_1_ln_1', 'ord_multi_1_ln_2', 'ord_multi_1_ln_3']);
  assert.equal(res.amount, 2 * 500000 + 750000 + 3 * 100000);
  assert.equal(res.buyTotal, 2 * 300000 + 400000 + 3 * 50000);
  assert.equal(res.lines[1].sourcing, 'warehouse');
  assert.equal(res.lines[1].supplierId, '');

  const title = summarizeOrderProductTitle(res.lines);
  assert.match(title, /کیف پول ×2/);
  assert.match(title, /1 مورد دیگر/);

  const supSum = summarizeOrderSuppliers(res.lines);
  assert.deepEqual(supSum.sups, ['چرم پارس', 'انبار خودمان', 'چرم تبریز']);
  assert.equal(supSum.primarySupplierId, '');

  // Reject negative price / zero qty / empty name
  assert.equal(validateOrderLinesInput([{ name: '', qty: 1, unitPrice: 100 }], 'ord_x').ok, false);
  assert.equal(validateOrderLinesInput([{ name: 'کیف', qty: 0, unitPrice: 100 }], 'ord_x').ok, false);
  assert.equal(validateOrderLinesInput([{ name: 'کیف', qty: 1, unitPrice: '-500' }], 'ord_x').ok, false);
  assert.equal(validateOrderLinesInput([{ name: 'کیف', qty: 1, unitPrice: 100, buyPrice: '-10' }], 'ord_x').ok, false);
});

test('Stage 1.3: allocateNextLineId never collides with existing lineIds even after deletion', () => {
  const existing = [
    { lineId: 'ord_5_ln_1' },
    { lineId: 'ord_5_ln_3' },
  ];
  assert.equal(allocateNextLineId('ord_5', existing), 'ord_5_ln_4');
});

test('Stage 1.4: lineHasProtectedLinks flags lines with barcode, delivery, dispatch, payment, or return', () => {
  const order = {
    id: 'ord_p1',
    lines: [
      { lineId: 'ord_p1_ln_1', name: 'A' },
      { lineId: 'ord_p1_ln_2', name: 'B' },
      { lineId: 'ord_p1_ln_3', name: 'C' },
    ],
    parcels: [{ id: 'prc_1', barcode: '111122223333444455556666', lineIds: ['ord_p1_ln_1'] }],
  };
  const orderFin = {
    lines: [
      { lineId: 'ord_p1_ln_1', deliveryState: 'ordered', returnedQty: 0 },
      { lineId: 'ord_p1_ln_2', deliveryState: 'delivered_to_warehouse', returnedQty: 1 },
      { lineId: 'ord_p1_ln_3', deliveryState: 'ordered', returnedQty: 0 },
    ],
  };
  const accData = {
    supplierDeliveries: [],
    supplierDispatches: [{ id: 'disp_1', status: 'sent', lineIds: ['ord_p1_ln_3'] }],
  };

  assert.equal(lineHasProtectedLinks('ord_p1_ln_1', order, orderFin, accData).protected, true);
  assert.equal(lineHasProtectedLinks('ord_p1_ln_2', order, orderFin, accData).protected, true);
  assert.equal(lineHasProtectedLinks('ord_p1_ln_3', order, orderFin, accData).protected, true);
  assert.equal(lineHasProtectedLinks('ord_p1_ln_9', order, orderFin, accData).protected, false);
});

test('Stage 1.5: single unified sync preserves accounting line state and hidden buyPrice on non-accounting edits', () => {
  const today = toJalaliISO();
  const repo = new AccountingRepository();
  const order = {
    id: 'ord_sync_1',
    date: today,
    product: 'کیف + کمربند',
    amount: 1200000,
    lines: [
      { lineId: 'ord_sync_1_ln_1', name: 'کیف', qty: 1, unitPrice: 800000, buyPrice: 500000, supplierId: 'sup_1', supplier: 'تأمین ۱', sourcing: 'supplier' },
      { lineId: 'ord_sync_1_ln_2', name: 'کمربند', qty: 2, unitPrice: 200000, buyPrice: 100000, supplierId: '', supplier: 'انبار خودمان', sourcing: 'warehouse' },
    ],
  };

  const saved1 = syncOrderFinFromOrderLines({ order, accRepo: repo, orderDate: today, shipCost: 85000, actor: 'tester' });
  assert.equal(saved1.buy, 700000);
  assert.equal(saved1.ship, 85000);
  assert.deepEqual(saved1.lines.map((l) => l.lineId), ['ord_sync_1_ln_1', 'ord_sync_1_ln_2']);
  assert.equal(saved1.lines[1].sourcing, 'warehouse');

  // Simulate deliveryState & returnedQty already set on line 1
  repo.saveOrderFin(order.id, today, {
    lines: saved1.lines.map((l, i) => (i === 0 ? { ...l, deliveryState: 'delivered_to_warehouse', returnedQty: 1, warehouseItemId: 'wh_9' } : l)),
  }, { actor: 'tester' });

  // Non-accounting user edits product name with buyPrice: 0 in form
  const editedBySales = {
    ...order,
    lines: [
      { ...order.lines[0], name: 'کیف چرم ویرایش‌شده', buyPrice: 0 },
      { ...order.lines[1], buyPrice: 0 },
    ],
  };
  const saved2 = syncOrderFinFromOrderLines({
    order: editedBySales,
    accRepo: repo,
    orderDate: today,
    preserveBuyWhenHidden: true,
    actor: 'sales',
  });
  assert.equal(saved2.lines[0].name, 'کیف چرم ویرایش‌شده');
  assert.equal(saved2.lines[0].buyPrice, 500000, 'hidden buyPrice must not be wiped');
  assert.equal(saved2.lines[1].buyPrice, 100000, 'hidden buyPrice must not be wiped');
  assert.equal(saved2.buy, 700000, 'aggregate buy must not be wiped');
  assert.equal(saved2.lines[0].deliveryState, 'delivered_to_warehouse');
  assert.equal(saved2.lines[0].returnedQty, 1);
  assert.equal(saved2.lines[0].warehouseItemId, 'wh_9');
});

test('Stage 1.6: normalizeOrderFinV6 falls back to order.lines when orderFin.lines is missing', () => {
  const ord = {
    id: 'ord_fb_1',
    product: 'کیف + کمربند',
    amount: 1000000,
    lines: [
      { lineId: 'ord_fb_1_ln_1', name: 'کیف', qty: 1, unitPrice: 600000, buyPrice: 350000, supplier: 'چرم ۱', supplierId: 'sup_1', sourcing: 'supplier' },
      { lineId: 'ord_fb_1_ln_2', name: 'کمربند', qty: 1, unitPrice: 400000, buyPrice: 200000, supplier: 'انبار خودمان', sourcing: 'warehouse' },
    ],
  };
  const fin = normalizeOrderFinV6(ord.id, {}, ord);
  assert.equal(fin.lines.length, 2);
  assert.equal(fin.lines[0].lineId, 'ord_fb_1_ln_1');
  assert.equal(fin.lines[0].buyPrice, 350000);
  assert.equal(fin.lines[1].sourcing, 'warehouse');
  assert.equal(fin.lines[1].supplierId, null);
});

test('Stage 1.7: UI wiring checks in orders.js, ordersDetailModal.js, and customerProfileModal.js', () => {
  const ordersSrc = fs.readFileSync(path.resolve('web/src/modules/orders.js'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve('web/src/modules/ordersDetailModal.js'), 'utf8');
  const profSrc = fs.readFileSync(path.resolve('web/src/modules/customerProfileModal.js'), 'utf8');

  assert.equal(ordersSrc.includes('id="of-add-line-btn"'), true);
  assert.equal(ordersSrc.includes('id="of-multi-lines-wrap"'), true);
  assert.equal(ordersSrc.includes('syncOrderFinFromOrderLines('), true);
  assert.equal(ordersSrc.includes('preserveBuyWhenHidden: !canSeeAccCost'), true);
  assert.match(ordersSrc, /canSeeAccCost\s*\?\s*`<div class="field" id="of-buycost-wrap">/);
  assert.equal(ordersSrc.includes('placeholder="خالی در صورت نبود سابقه"'), true);
  assert.equal(detailSrc.includes('id="od-repeat-order"'), true);
  assert.equal(detailSrc.includes('ثبت سفارش دیگر برای همین مشتری'), true);
  assert.equal(profSrc.includes('address: p.address || \'\''), true);
  assert.equal(profSrc.includes('postal_code: p.postal_code || \'\''), true);
});
