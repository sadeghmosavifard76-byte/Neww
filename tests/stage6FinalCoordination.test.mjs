/**
 * تست‌های مرحله ۶ — موارد جانبی و هماهنگی نهایی (۱۰ مورد)
 *
 * داده‌ها کاملاً ساختگی هستند و هیچ اطلاعات واقعی مشتری وجود ندارد.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// شبیه‌سازی حافظه سبک localStorage برای Node
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
  key: (i) => Array.from(memStorage.keys())[i] || null,
  get length() { return memStorage.size; },
};

const { isPendingStartupOrder } = await import('../web/src/core/chunkedStorage.js');
const {
  WORK_STATUSES,
  getEffectiveWorkStatus,
  computeOrderShipmentDelayDays,
} = await import('../web/src/core/ordersEngine.js');
const { normalizeOrderFinV6 } = await import('../web/src/core/accountingModelV6.js');
const { accRepo } = await import('../web/src/core/accountingEngine.js');
const {
  attachParcelToOrderLines,
  getUnnotifiedParcels,
  markParcelBarcodeNotified,
  mergeOrderParcelsById,
  checkBarcodeDuplicateForLines,
  findCustomerOrderLineCandidates,
} = await import('../web/src/core/orderLines.js');
const { syncLinkOrderBack } = await import('../web/src/modules/ordersLinkModal.js');
const {
  buildOrdersCsvString,
  parseBackupJson,
  parsePostalReceiptText,
} = await import('../web/src/services/importExport.js');

const ROOT = path.resolve(import.meta.dirname, '..');

function makeMultiLineOrder(overrides = {}) {
  return {
    id: 'ord_s6_1',
    oc: '9001',
    code: 9001,
    cc: 5001,
    date: '1404/07/01',
    customerName: 'علی کریمی',
    phone: '09121112233',
    city: 'تهران',
    address: 'تهران، خیابان نمونه، پلاک ۱',
    product: 'کفش چرم و کمربند',
    amount: 3_000_000,
    amountToman: 3_000_000,
    status: 'packing',
    shipStatus: 'partial',
    lines: [
      { lineId: 'ord_s6_1_ln_1', name: 'کفش چرم', qty: 1, unitPrice: 2_000_000, buyPrice: 1_100_000, supplierId: 'sup_a', supplier: 'کارگاه الف' },
      { lineId: 'ord_s6_1_ln_2', name: 'کمربند چرم', qty: 1, unitPrice: 1_000_000, buyPrice: 500_000, supplierId: 'sup_b', supplier: 'کارگاه ب' },
    ],
    parcels: [
      { id: 'prc_a', barcode: '111111111111111111111111', carrierId: 'post', supplierId: 'sup_a', date: '1404/07/03', lineIds: ['ord_s6_1_ln_1'], notified: true },
    ],
    barcode: '111111111111111111111111',
    barcodeNotified: true,
    ...overrides,
  };
}

test('Stage 6.1: chunkedStorage keeps partial orders and unnotified parcels in startup pending chunk + round-trip', () => {
  const partialOrder = makeMultiLineOrder({ barcodeNotified: true, parcels: [{ id: 'p1', barcode: '111111111111111111111111', lineIds: ['ord_s6_1_ln_1'], notified: true }] });
  assert.equal(isPendingStartupOrder(partialOrder), true, 'سفارش ارسال جزئی حتی با بارکد اطلاع‌داده‌شده باید در pending بماند');

  const shippedWithUnnotifiedSecond = makeMultiLineOrder({
    status: 'shipped',
    shipStatus: 'shipped',
    barcodeNotified: true,
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', lineIds: ['ord_s6_1_ln_1'], notified: true },
      { id: 'p2', barcode: '222222222222222222222222', lineIds: ['ord_s6_1_ln_2'], notified: false },
    ],
  });
  assert.equal(isPendingStartupOrder(shippedWithUnnotifiedSecond), true, 'بسته دوم اطلاع‌داده‌نشده باید سفارش را در pending نگه دارد');

  const fullyDone = makeMultiLineOrder({
    status: 'shipped',
    shipStatus: 'shipped',
    barcodeNotified: true,
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', lineIds: ['ord_s6_1_ln_1'], notified: true },
      { id: 'p2', barcode: '222222222222222222222222', lineIds: ['ord_s6_1_ln_2'], notified: true },
    ],
  });
  assert.equal(isPendingStartupOrder(fullyDone), false);

  // رفت‌وبرگشت JSON بدون از دست رفتن lines/parcels
  const restored = JSON.parse(JSON.stringify(shippedWithUnnotifiedSecond));
  assert.equal(restored.lines.length, 2);
  assert.equal(restored.parcels.length, 2);
  assert.equal(restored.parcels[1].notified, false);
});

test('Stage 6.2: barcodeNotified tracked per parcel so parcel 2 is queued without re-notifying parcel 1', () => {
  const order = makeMultiLineOrder();
  const res = attachParcelToOrderLines(order, {
    barcode: '222222222222222222222222',
    lineIds: ['ord_s6_1_ln_2'],
    carrierId: 'post',
    date: '1404/07/04',
  });
  assert.equal(res.ok, true);
  assert.equal(res.patch.barcodeNotified, false, 'با اضافه شدن بسته دوم، پرچم کل سفارش باید false شود');

  const mergedOrder = { ...order, ...res.patch };
  const unnotified = getUnnotifiedParcels(mergedOrder);
  assert.equal(unnotified.length, 1);
  assert.equal(unnotified[0].barcode, '222222222222222222222222');

  const marked = markParcelBarcodeNotified(mergedOrder, '222222222222222222222222', { actor: 'اپراتور تست' });
  assert.equal(marked.ok, true);
  assert.equal(marked.allNotified, true);
  assert.equal(mergedOrder.barcodeNotified, true);
  assert.equal(getUnnotifiedParcels(mergedOrder).length, 0);
});

test('Stage 6.3: WORK_STATUSES includes partial and SLA delay reflects unshipped lines vs final parcel date', () => {
  assert.ok(WORK_STATUSES.partial, 'وضعیت کاری partial باید تعریف شده باشد');
  const partial = makeMultiLineOrder();
  assert.equal(getEffectiveWorkStatus(partial, {}), 'partial');
  // تا تاریخ 1404/07/06 = ۵ روز تأخیر روی خط ارسال‌نشده (بسته اول روی 07/03 بسته نشده چون سفارش هنوز کامل نیست)
  assert.equal(computeOrderShipmentDelayDays(partial, '1404/07/06'), 5);

  const shipped = makeMultiLineOrder({
    status: 'shipped',
    shipStatus: 'shipped',
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', date: '1404/07/02', lineIds: ['ord_s6_1_ln_1'] },
      { id: 'p2', barcode: '222222222222222222222222', date: '1404/07/04', lineIds: ['ord_s6_1_ln_2'] },
    ],
  });
  assert.equal(getEffectiveWorkStatus(shipped, {}), 'sent');
  assert.equal(computeOrderShipmentDelayDays(shipped, '1404/07/20'), 3);
});

test('Stage 6.4: cancelled orders with barcodes never become due in normalizeOrderFinV6 and detail modal warns', () => {
  const cancelledOrder = makeMultiLineOrder({ status: 'cancelled' });
  const fin = normalizeOrderFinV6(cancelledOrder.id, { buy: 1_100_000 }, cancelledOrder);
  assert.equal(fin.supplierPayableStatus, 'not_due', 'سفارش لغوشده با بارکد نباید بدهی due بسازد');

  const finWasDue = normalizeOrderFinV6(cancelledOrder.id, { buy: 1_100_000, supplierPayableStatus: 'due' }, cancelledOrder);
  assert.equal(finWasDue.supplierPayableStatus, 'not_due', 'سفارش لغوشده پرداخت‌نشده نباید due بماند');

  const detailSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/ordersDetailModal.js'), 'utf8');
  assert.match(detailSrc, /هشدار لغو سفارش دارای کالای ارسال‌شده/);
  assert.match(detailSrc, /od-ret-line/, 'فرم مرجوعی باید انتخاب خط محصول داشته باشد');
});

test('Stage 6.5: syncLinkOrderBack returns partial status and full barcode list', () => {
  const order = makeMultiLineOrder({
    link_id: 'lnk_1',
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', date: '1404/07/03', lineIds: ['ord_s6_1_ln_1'] },
    ],
  });
  const state = { linkOrders: [{ id: 'lnk_1', order_id: order.id, status: 'approved' }] };
  const changed1 = syncLinkOrderBack(state, order);
  assert.equal(changed1, true);
  assert.equal(state.linkOrders[0].ship_status, 'partial');
  assert.equal(state.linkOrders[0].barcode, '111111111111111111111111');
  assert.deepEqual(state.linkOrders[0].barcodes, ['111111111111111111111111']);

  order.parcels.push({ id: 'p2', barcode: '222222222222222222222222', date: '1404/07/05', lineIds: ['ord_s6_1_ln_2'] });
  const changed2 = syncLinkOrderBack(state, order);
  assert.equal(changed2, true);
  assert.equal(state.linkOrders[0].ship_status, 'shipped');
  assert.equal(state.linkOrders[0].barcode, '111111111111111111111111 | 222222222222222222222222');
  assert.deepEqual(state.linkOrders[0].barcodes, ['111111111111111111111111', '222222222222222222222222']);
});

test('Stage 6.6: CSV export includes multi-line محصولات & بارکدها and parseBackupJson supports old & new backups', () => {
  const multi = makeMultiLineOrder({
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', lineIds: ['ord_s6_1_ln_1'] },
      { id: 'p2', barcode: '222222222222222222222222', lineIds: ['ord_s6_1_ln_2'] },
    ],
  });
  const csv = buildOrdersCsvString([multi]);
  assert.match(csv, /محصولات/);
  assert.match(csv, /بارکدها/);
  assert.match(csv, /کفش چرم \[کارگاه الف\] \| کمربند چرم \[کارگاه ب\]/);
  assert.match(csv, /111111111111111111111111 \| 222222222222222222222222/);

  const oldBackup = parseBackupJson(JSON.stringify({ orders: [{ id: 'old_1', product: 'کیف', barcode: '333' }] }));
  assert.equal(oldBackup.orders[0].product, 'کیف');

  const newBackup = parseBackupJson(JSON.stringify({ orders: [multi] }));
  assert.equal(newBackup.orders[0].lines.length, 2);
  assert.equal(newBackup.orders[0].parcels.length, 2);
});

test('Stage 6.7: revertOrderBarcodeDelivery rolls back supplier due status only for reverted parcel lines', () => {
  const order = makeMultiLineOrder({ id: 'ord_s6_rev', parcels: [] });
  accRepo.saveOrderFin(order.id, order.date, {
    lines: [
      { lineId: 'ord_s6_rev_ln_1', name: 'کفش چرم', qty: 1, sourcing: 'supplier', supplierId: 'sup_a', buyPrice: 1_100_000, payableStatus: 'not_due' },
      { lineId: 'ord_s6_rev_ln_2', name: 'کمربند چرم', qty: 1, sourcing: 'supplier', supplierId: 'sup_b', buyPrice: 500_000, payableStatus: 'not_due' },
    ],
  }, { actor: 'تست' });

  accRepo.registerOrderBarcodeDelivery(order.id, {
    barcode: '111111111111111111111111',
    lineIds: ['ord_s6_rev_ln_1'],
    shippedDate: '1404/07/03',
    order,
    actor: 'بسته‌بند',
  });
  let fin = accRepo.getData().orderFin[order.id];
  assert.equal(fin.lines[0].payableStatus, 'due');
  assert.equal(fin.lines[1].payableStatus, 'not_due');

  const rev = accRepo.revertOrderBarcodeDelivery(order.id, {
    barcode: '111111111111111111111111',
    lineIds: ['ord_s6_rev_ln_1'],
    order,
    actor: 'بسته‌بند',
  });
  assert.equal(rev.updated, true);
  fin = accRepo.getData().orderFin[order.id];
  assert.equal(fin.lines[0].payableStatus, 'not_due');
  assert.equal(fin.lines[0].dueBarcode, undefined);
  assert.equal(fin.supplierPayableStatus, 'not_due');
});

test('Stage 6.8: mergeOrderParcelsById keeps both concurrent parcels without loss', () => {
  const local = [{ id: 'prc_1', barcode: '111111111111111111111111', lineIds: ['ln_1'], notified: false }];
  const remote = [{ id: 'prc_2', barcode: '222222222222222222222222', lineIds: ['ln_2'], notified: true }];
  const merged = mergeOrderParcelsById(local, remote);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((p) => p.id).sort(), ['prc_1', 'prc_2']);
});

test('Stage 6.9: duplicate barcode rejected system-wide with target order code/id for quick navigation', () => {
  const existing = makeMultiLineOrder({ id: 'ord_dup_src', oc: '9100', code: 9100 });
  const target = makeMultiLineOrder({ id: 'ord_dup_dst', oc: '9101', code: 9101, parcels: [] });
  const check = checkBarcodeDuplicateForLines([existing, target], target.id, ['ord_s6_1_ln_1'], '111111111111111111111111');
  assert.equal(check.ok, false);
  assert.equal(check.duplicateOrderId, 'ord_dup_src');
  assert.match(check.error, /9100/);

  const paSrc = fs.readFileSync(path.join(ROOT, 'web/src/modules/parcelAssignModal.js'), 'utf8');
  assert.match(paSrc, /pa-dup-open/, 'دیالوگ بارکد تکراری باید دکمه باز کردن سفارش موجود را داشته باشد');
});

test('Stage 6.10: receipt matching uses phone scoring, avoids guessing on ambiguous customers, and groups by cc/phone', () => {
  const o1 = makeMultiLineOrder({ id: 'ord_amb_1', cc: 6001, customerName: 'مهدی رضایی', city: 'تهران', phone: '09120001111', parcels: [], barcode: '', status: 'pending' });
  const o2 = makeMultiLineOrder({ id: 'ord_amb_2', cc: 6002, customerName: 'مهدی رضایی', city: 'تهران', phone: '09120002222', parcels: [], barcode: '', status: 'pending' });

  const ambRes = parsePostalReceiptText('مهدی رضایی | تهران | 123456789012345678901234', [o1, o2]);
  assert.equal(ambRes.length, 1);
  assert.equal(ambRes[0].ambiguous, true, 'در تشابه دو مشتری نباید حدس خودکار زده شود');
  assert.equal(ambRes[0].approved, false);
  assert.equal(ambRes[0].matchedOrderId, '');
  assert.equal(ambRes[0].candidateOrderIds.length, 2);

  const exactByPhone = parsePostalReceiptText('مهدی رضایی | تهران | 123456789012345678901234 | 09120002222', [o1, o2]);
  assert.equal(exactByPhone[0].ambiguous, false);
  assert.equal(exactByPhone[0].matchedOrderId, 'ord_amb_2');

  const o1b = makeMultiLineOrder({ id: 'ord_amb_1b', cc: 6001, customerName: 'مهدی رضایی', city: 'تهران', phone: '+989120001111', parcels: [], barcode: '', status: 'pending' });
  const grouped = findCustomerOrderLineCandidates([o1, o1b, o2], { phone: '09120001111' });
  assert.equal(grouped.orders.length, 2);
});
