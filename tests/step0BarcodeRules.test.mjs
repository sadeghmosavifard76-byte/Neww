import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  deriveOrderParcels,
  computeOrderShipmentCoverage,
  attachParcelToOrderLines,
  getLineBarcodeMap,
} from '../web/src/core/orderLines.js';
import { AccountingRepository, Reports } from '../web/src/core/accountingEngine.js';

function make3LineOrder() {
  return {
    id: 'ord_s0_3',
    code: 4100,
    customerCode: 1200,
    customerName: 'مشتری آزمایشی',
    phone: '09120000001',
    city: 'تهران',
    date: '1405/03/01',
    product: 'کیف + کمربند + جاکارتی',
    amount: 3000000,
    status: 'pending',
    shipStatus: 'unshipped',
    lines: [
      { lineId: 'ord_s0_3_ln_1', name: 'کیف', qty: 1, unitPrice: 1500000, buyPrice: 900000, supplierId: 'sup_a', supplier: 'کارگاه الف', sourcing: 'supplier' },
      { lineId: 'ord_s0_3_ln_2', name: 'کمربند', qty: 1, unitPrice: 1000000, buyPrice: 600000, supplierId: 'sup_a', supplier: 'کارگاه الف', sourcing: 'supplier' },
      { lineId: 'ord_s0_3_ln_3', name: 'جاکارتی', qty: 1, unitPrice: 500000, buyPrice: 250000, supplierId: '', supplier: 'انبار خودمان', sourcing: 'warehouse' },
    ],
  };
}

test('Step 0.1a: attaching same barcode X to line 3 after lines 1 & 2 merges into ONE parcel with 3 lines', () => {
  const o0 = make3LineOrder();
  const r1 = attachParcelToOrderLines(o0, {
    barcode: 'X-100001',
    lineIds: ['ord_s0_3_ln_1', 'ord_s0_3_ln_2'],
    date: '1405/03/02',
    actor: 'تست',
  });
  assert.equal(r1.ok, true);
  const o1 = { ...o0, ...r1.patch };
  assert.equal(o1.parcels.length, 1);
  assert.deepEqual(o1.parcels[0].lineIds, ['ord_s0_3_ln_1', 'ord_s0_3_ln_2']);
  assert.equal(o1.shipStatus, 'partial');

  // Now attach the exact same barcode X (with different case/spaces/Persian digits) to line 3
  const r2 = attachParcelToOrderLines(o1, {
    barcode: ' x-۱۰۰۰۰۱ ',
    lineIds: ['ord_s0_3_ln_3'],
    date: '1405/03/03',
    actor: 'تست',
  });
  assert.equal(r2.ok, true);
  const o2 = { ...o1, ...r2.patch };
  assert.equal(o2.parcels.length, 1, 'must merge into a single parcel, not create a duplicate');
  assert.deepEqual(o2.parcels[0].lineIds, ['ord_s0_3_ln_1', 'ord_s0_3_ln_2', 'ord_s0_3_ln_3']);
  assert.equal(o2.shipStatus, 'shipped');
  assert.equal(computeOrderShipmentCoverage(o2).shippedLines, 3);
});

test('Step 0.1b: deriveOrderParcels deduplicates pre-existing duplicate barcode entries by normalized barcode', () => {
  const ordWithDupes = {
    ...make3LineOrder(),
    parcels: [
      { id: 'p1', barcode: 'BC-DUP-1', carrierId: 'post', date: '1405/03/02', lineIds: ['ord_s0_3_ln_1', 'ord_s0_3_ln_2'], notified: true },
      { id: 'p2', barcode: 'bc-dup-۱', carrierId: 'post', date: '1405/03/03', lineIds: ['ord_s0_3_ln_3'] },
    ],
  };
  const snap = JSON.stringify(ordWithDupes);
  const prcs = deriveOrderParcels(ordWithDupes);
  assert.equal(JSON.stringify(ordWithDupes), snap, 'must not mutate input order');
  assert.equal(prcs.length, 1, 'parcels must be unique by normalized barcode');
  assert.deepEqual(prcs[0].lineIds, ['ord_s0_3_ln_1', 'ord_s0_3_ln_2', 'ord_s0_3_ln_3']);
  assert.equal(prcs[0].notified, false, 'merged parcel with newly added unnotified entry must preserve accurate notified flag');
});

test('Step 0.2a: attaching barcode B to line 1 that already has barcode A is REJECTED by default', () => {
  const o0 = make3LineOrder();
  const rA = attachParcelToOrderLines(o0, {
    barcode: 'BC-A',
    lineIds: ['ord_s0_3_ln_1'],
    date: '1405/03/02',
    actor: 'تست',
  });
  assert.equal(rA.ok, true);
  const o1 = { ...o0, ...rA.patch };

  const rB = attachParcelToOrderLines(o1, {
    barcode: 'BC-B',
    lineIds: ['ord_s0_3_ln_1'],
    date: '1405/03/03',
    actor: 'تست',
  });
  assert.equal(rB.ok, false, 'must reject silently overwriting an existing barcode on the same line');
  assert.equal(rB.needsReplaceConfirm, true);
  assert.match(rB.error, /این محصول قبلاً با بارکد .*BC-A.* ارسال شده است/);
  assert.ok(Array.isArray(rB.conflictLines) && rB.conflictLines.length === 1);
  assert.equal(rB.conflictLines[0].lineId, 'ord_s0_3_ln_1');
  assert.equal(rB.conflictLines[0].existingBarcode, 'BC-A');

  // Original order untouched
  assert.equal(o1.parcels.length, 1);
  assert.equal(o1.parcels[0].barcode, 'BC-A');
  assert.deepEqual(o1.parcels[0].lineIds, ['ord_s0_3_ln_1']);
});

test('Step 0.2b: explicit replaceExisting:true detaches A from line 1, attaches B, records history & undo snapshot, keeps coverage accurate', () => {
  const o0 = make3LineOrder();
  const rA = attachParcelToOrderLines(o0, {
    barcode: 'BC-A',
    lineIds: ['ord_s0_3_ln_1', 'ord_s0_3_ln_2'],
    date: '1405/03/02',
    actor: 'تست',
  });
  const o1 = { ...o0, ...rA.patch };

  // Replace ONLY line 1 from BC-A -> BC-B; line 2 must remain on BC-A
  const rRep = attachParcelToOrderLines(o1, {
    barcode: 'BC-B',
    lineIds: ['ord_s0_3_ln_1'],
    date: '1405/03/04',
    actor: 'مدیر',
    replaceExisting: true,
  });
  assert.equal(rRep.ok, true);
  assert.deepEqual(rRep.replacedBarcodes, ['BC-A']);
  assert.equal(rRep.historyEntry.field, 'جایگزینی بارکد ارسال');
  assert.match(rRep.historyEntry.from, /BC-A/);
  assert.match(rRep.historyEntry.to, /BC-B/);
  assert.ok(Array.isArray(rRep.undoSnapshot.replacedEntries) && rRep.undoSnapshot.replacedEntries.length === 1);

  const o2 = { ...o1, ...rRep.patch };
  const bcMap = getLineBarcodeMap(o2);
  assert.equal(bcMap.get('ord_s0_3_ln_1')?.barcode, 'BC-B');
  assert.equal(bcMap.get('ord_s0_3_ln_2')?.barcode, 'BC-A');
  assert.equal(bcMap.get('ord_s0_3_ln_3'), undefined);
  assert.equal(computeOrderShipmentCoverage(o2).shippedLines, 2);
  assert.equal(computeOrderShipmentCoverage(o2).status, 'partial');

  // If BC-A only covered line 1, replacing line 1 with BC-B drops empty BC-A parcel
  const oSingleA = {
    ...o0,
    ...(attachParcelToOrderLines(o0, { barcode: 'BC-ONLY-A', lineIds: ['ord_s0_3_ln_1'], date: '1405/03/02' }).patch),
  };
  const rRepOnly = attachParcelToOrderLines(oSingleA, {
    barcode: 'BC-NEW-B',
    lineIds: ['ord_s0_3_ln_1'],
    date: '1405/03/04',
    replaceExisting: true,
  });
  assert.equal(rRepOnly.ok, true);
  const oAfter = { ...oSingleA, ...rRepOnly.patch };
  assert.equal(oAfter.parcels.length, 1);
  assert.equal(oAfter.parcels[0].barcode, 'BC-NEW-B');
  assert.deepEqual(oAfter.parcels[0].lineIds, ['ord_s0_3_ln_1']);
  assert.equal(computeOrderShipmentCoverage(oAfter).shippedLines, 1);
});

test('Step 0.2c: accounting dueBarcode syncs to replacement barcode B without double-counting supplier debt', () => {
  const repo = new AccountingRepository({ fresh: true });
  const o0 = make3LineOrder();
  repo.saveOrderFin(o0.id, o0.date, {
    lines: o0.lines.map((l) => ({
      lineId: l.lineId,
      name: l.name,
      qty: l.qty,
      unitPrice: l.unitPrice,
      buyPrice: l.buyPrice,
      supplierId: l.supplierId,
      supplier: l.supplier,
      sourcing: l.sourcing,
    })),
  }, { actor: 'مدیر' });

  // Attach BC-A to line 1 (supplier) and line 3 (warehouse)
  const r1 = repo.registerOrderBarcodeDelivery(o0.id, {
    barcode: 'BC-A',
    carrierId: 'post',
    shippedDate: '1405/03/02',
    lineIds: ['ord_s0_3_ln_1', 'ord_s0_3_ln_3'],
    order: o0,
    actor: 'مدیر',
  });
  assert.equal(r1.updated, true);

  const ledgerBefore = Reports.computeSupplierLedgers([o0], repo.getData(), {}).find((s) => s.id === 'sup_a');
  const debtBefore = ledgerBefore?.totalDue || ledgerBefore?.remaining || 0;

  // Replace BC-A -> BC-B on line 1 and line 3
  const r2 = repo.registerOrderBarcodeDelivery(o0.id, {
    barcode: 'BC-B',
    carrierId: 'tipax',
    shippedDate: '1405/03/03',
    lineIds: ['ord_s0_3_ln_1', 'ord_s0_3_ln_3'],
    order: o0,
    replaceExisting: true,
    actor: 'مدیر',
  });
  assert.equal(r2.updated, true);

  const fin = repo.getData().orderFin[o0.id];
  const ln1 = fin.lines.find((l) => l.lineId === 'ord_s0_3_ln_1');
  const ln2 = fin.lines.find((l) => l.lineId === 'ord_s0_3_ln_2');
  const ln3 = fin.lines.find((l) => l.lineId === 'ord_s0_3_ln_3');
  assert.equal(ln1.dueBarcode, 'BC-B');
  assert.equal(ln1.payableStatus, 'due');
  assert.equal(ln2.dueBarcode || '', '');
  assert.equal(ln3.dueBarcode, 'BC-B', 'warehouse line dueBarcode should also sync on explicit replacement');

  const ledgerAfter = Reports.computeSupplierLedgers([o0], repo.getData(), {}).find((s) => s.id === 'sup_a');
  const debtAfter = ledgerAfter?.totalDue || ledgerAfter?.remaining || 0;
  assert.equal(debtAfter, debtBefore, 'replacing barcode must NOT double-count supplier debt');
});

test('Step 0.2d: parcelAssignModal handles replacement confirmation dialog and undo restore', () => {
  const modalSrc = fs.readFileSync(path.resolve('web/src/modules/parcelAssignModal.js'), 'utf8');
  assert.equal(modalSrc.includes('needsReplaceConfirm'), true);
  assert.equal(modalSrc.includes('جایگزین کردن'), true);
  assert.equal(modalSrc.includes('replaceExisting'), true);
  assert.equal(modalSrc.includes('replacedEntries'), true);
});
