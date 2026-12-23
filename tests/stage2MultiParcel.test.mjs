import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  deriveOrderParcels,
  computeOrderShipmentCoverage,
  checkBarcodeDuplicateForLines,
  findCustomerOrderLineCandidates,
  attachParcelToOrderLines,
  detachBarcodeFromLine,
} from '../web/src/core/orderLines.js';
import { SHIP_STATUSES, getShipStatus } from '../web/src/core/ordersEngine.js';

function make3LineOrder() {
  return {
    id: 'ord_m3',
    code: 2050,
    customerCode: 1010,
    customerName: 'سارا رضایی',
    phone: '09121112233',
    city: 'تهران',
    date: '1405/02/01',
    product: 'کیف + کمربند + جاکارتی',
    amount: 2000000,
    status: 'pending',
    shipStatus: 'unshipped',
    lines: [
      { lineId: 'ord_m3_ln_1', name: 'کیف', qty: 1, unitPrice: 1200000, supplierId: 'sup_1', supplier: 'چرم ۱', sourcing: 'supplier' },
      { lineId: 'ord_m3_ln_2', name: 'کمربند', qty: 1, unitPrice: 600000, supplierId: 'sup_2', supplier: 'چرم ۲', sourcing: 'supplier' },
      { lineId: 'ord_m3_ln_3', name: 'جاکارتی', qty: 1, unitPrice: 200000, supplierId: '', supplier: 'انبار خودمان', sourcing: 'warehouse' },
    ],
  };
}

test('Stage 2.1: 0 / 1 / 2 / all lines transition unshipped -> partial -> partial -> shipped', () => {
  const o0 = make3LineOrder();
  const c0 = computeOrderShipmentCoverage(o0);
  assert.equal(c0.status, 'unshipped');
  assert.equal(c0.shippedLines, 0);
  assert.equal(c0.totalLines, 3);
  assert.equal(getShipStatus(o0), 'unshipped');

  // Attach barcode 1 (supplier 1) to line 1
  const r1 = attachParcelToOrderLines(o0, {
    barcode: '111111111111111111111111',
    lineIds: ['ord_m3_ln_1'],
    supplierId: 'sup_1',
    date: '1405/02/02',
    actor: 'بسته‌بند',
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.isFullShip, false);
  assert.equal(r1.coverage.status, 'partial');
  assert.equal(r1.coverage.label, 'ارسال جزئی (1 از 3 محصول)');
  assert.equal(r1.patch.status, 'packing', 'partial ship must NOT mark order status as shipped');
  const o1 = { ...o0, ...r1.patch };
  assert.equal(getShipStatus(o1), 'partial');

  // Attach barcode 2 (supplier 2) to line 2
  const r2 = attachParcelToOrderLines(o1, {
    barcode: '222222222222222222222222',
    lineIds: ['ord_m3_ln_2'],
    supplierId: 'sup_2',
    date: '1405/02/03',
    actor: 'بسته‌بند',
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.isFullShip, false);
  assert.equal(r2.coverage.shippedLines, 2);
  assert.equal(r2.coverage.label, 'ارسال جزئی (2 از 3 محصول)');
  const o2 = { ...o1, ...r2.patch };
  assert.equal(o2.parcels.length, 2);
  assert.equal(o2.parcels[0].supplierId, 'sup_1');
  assert.equal(o2.parcels[1].supplierId, 'sup_2');
  assert.equal(getShipStatus(o2), 'partial');

  // Attach barcode 3 (warehouse) to line 3 -> FULL SHIP!
  const r3 = attachParcelToOrderLines(o2, {
    barcode: '333333333333333333333333',
    lineIds: ['ord_m3_ln_3'],
    supplierId: '',
    date: '1405/02/04',
    actor: 'بسته‌بند',
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.isFullShip, true);
  assert.equal(r3.coverage.status, 'shipped');
  assert.equal(r3.patch.status, 'shipped');
  const o3 = { ...o2, ...r3.patch };
  assert.equal(o3.parcels.length, 3);
  assert.equal(getShipStatus(o3), 'shipped');
});

test('Stage 2.2: legacy single-barcode order without parcels[] derives 1 implicit parcel covering ln_1', () => {
  const legacy = {
    id: 'ord_leg_bc',
    code: 1005,
    product: 'کفش چرم',
    barcode: '999988887777666655554444',
    parcel: { barcode: '999988887777666655554444', date: '1405/01/05', carrierId: 'post' },
    shipStatus: 'shipped',
    status: 'shipped',
  };
  const snap = JSON.stringify(legacy);
  const prcs = deriveOrderParcels(legacy);
  assert.equal(JSON.stringify(legacy), snap, 'must not mutate legacy order');
  assert.equal(prcs.length, 1);
  assert.deepEqual(prcs[0].lineIds, ['ord_leg_bc_ln_1']);
  assert.equal(computeOrderShipmentCoverage(legacy).status, 'shipped');
});

test('Stage 2.3: duplicate barcode rejected on same line and on different order, allowed across same-customer grouped orders', () => {
  const ordA = make3LineOrder();
  const r1 = attachParcelToOrderLines(ordA, {
    barcode: '444444444444444444444444',
    lineIds: ['ord_m3_ln_1'],
    date: '1405/02/02',
  });
  const ordAShipped1 = { ...ordA, ...r1.patch };

  // Same barcode on SAME line -> REJECT
  const dupSameLine = checkBarcodeDuplicateForLines([ordAShipped1], ordA.id, ['ord_m3_ln_1'], '444444444444444444444444');
  assert.equal(dupSameLine.ok, false);
  assert.match(dupSameLine.error, /قبلاً روی همین محصول/);

  // Same barcode on DIFFERENT order (without allowOrderIds) -> REJECT
  const ordB = { id: 'ord_other', code: 2051, customerCode: 1099, phone: '09129998877', product: 'کلاه', status: 'pending' };
  const dupOther = checkBarcodeDuplicateForLines([ordAShipped1, ordB], ordB.id, ['ord_other_ln_1'], '444444444444444444444444');
  assert.equal(dupOther.ok, false);
  assert.match(dupOther.error, /#2050/);

  // Same barcode grouped across two orders of SAME customer -> ALLOW
  const dupGrouped = checkBarcodeDuplicateForLines(
    [ordAShipped1, ordB],
    ordB.id,
    ['ord_other_ln_1'],
    '444444444444444444444444',
    { allowOrderIds: [ordAShipped1.id, ordB.id] }
  );
  assert.equal(dupGrouped.ok, true);
});

test('Stage 2.4: detachBarcodeFromLine downgrades shipped -> partial -> unshipped cleanly', () => {
  const o0 = {
    id: 'ord_det',
    code: 3001,
    customerName: 'علی',
    city: 'شیراز',
    date: '1405/02/01',
    status: 'pending',
    lines: [
      { lineId: 'ord_det_ln_1', name: 'کیف', qty: 1, unitPrice: 500000 },
      { lineId: 'ord_det_ln_2', name: 'کمربند', qty: 1, unitPrice: 300000 },
    ],
  };
  const r1 = attachParcelToOrderLines(o0, { barcode: 'BC-A', lineIds: ['ord_det_ln_1'], date: '1405/02/02' });
  const r2 = attachParcelToOrderLines({ ...o0, ...r1.patch }, { barcode: 'BC-B', lineIds: ['ord_det_ln_2'], date: '1405/02/03' });
  const full = { ...o0, ...r2.patch };
  assert.equal(computeOrderShipmentCoverage(full).status, 'shipped');

  // Detach BC-B from line 2 -> partial
  const d1 = detachBarcodeFromLine(full, { barcode: 'BC-B', lineId: 'ord_det_ln_2', actor: 'مدیر' });
  assert.equal(d1.ok, true);
  assert.equal(d1.coverage.status, 'partial');
  assert.equal(d1.patch.status, 'packing');
  assert.equal(d1.patch.barcode, 'BC-A');

  // Detach BC-A from line 1 -> unshipped
  const d2 = detachBarcodeFromLine({ ...full, ...d1.patch }, { barcode: 'BC-A', lineId: 'ord_det_ln_1', actor: 'مدیر' });
  assert.equal(d2.ok, true);
  assert.equal(d2.coverage.status, 'unshipped');
  assert.equal(d2.patch.status, 'pending');
  assert.equal(d2.patch.barcode, '');
  assert.equal(d2.patch.parcel, null);
});

test('Stage 2.5: findCustomerOrderLineCandidates autoDirect only when 1 single-line unshipped order exists', () => {
  const single = { id: 'o_s1', customerCode: 1020, phone: '09123334455', product: 'کیف', status: 'pending' };
  const c1 = findCustomerOrderLineCandidates([single], { phone: '09123334455' });
  assert.equal(c1.autoDirect, true);
  assert.equal(c1.singleOrder.id, 'o_s1');

  const multi = make3LineOrder();
  const c2 = findCustomerOrderLineCandidates([multi], { customerCode: 1010 });
  assert.equal(c2.autoDirect, false);

  const single2 = { id: 'o_s2', customerCode: 1020, phone: '09123334455', product: 'کمربند', status: 'pending' };
  const c3 = findCustomerOrderLineCandidates([single, single2], { phone: '09123334455' });
  assert.equal(c3.autoDirect, false);
});

test('Stage 2.6: all 3 entry points use shared parcelAssignModal, SHIP_STATUSES has partial, and modal hides private fields', () => {
  assert.ok(SHIP_STATUSES.partial);
  assert.equal(SHIP_STATUSES.partial.label, 'ارسال جزئی');

  const packingSrc = fs.readFileSync(path.resolve('web/src/modules/packing.js'), 'utf8');
  const parcelsSrc = fs.readFileSync(path.resolve('web/src/modules/parcels.js'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve('web/src/modules/ordersDetailModal.js'), 'utf8');
  const modalSrc = fs.readFileSync(path.resolve('web/src/modules/parcelAssignModal.js'), 'utf8');

  assert.equal(packingSrc.includes('./parcelAssignModal.js'), true);
  assert.equal(parcelsSrc.includes('./parcelAssignModal.js'), true);
  assert.equal(detailSrc.includes('./parcelAssignModal.js'), true);
  assert.equal(parcelsSrc.includes('data-pm="partial"'), true);
  assert.equal(parcelsSrc.includes('data-prc-assign='), true);
  assert.equal(detailSrc.includes('renderOrderPackagesSectionHtml('), true);

  // Privacy: packer-safe picker HTML must NOT display buyPrice, phone, postal_code, or address
  const modalHtmlMatch = modalSrc.match(/openDialog\(\{[\s\S]*?html:\s*`([\s\S]*?)`,\s*onMount/);
  assert.ok(modalHtmlMatch);
  assert.equal(/buyPrice|postal_code|\.phone|\.address/.test(modalHtmlMatch[1]), false, 'parcelAssignModal HTML must not leak private fields');
});
