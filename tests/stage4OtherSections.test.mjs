/**
 * تست‌های جامع مرحله ۴ — پروفایل مشتری و کارت اپراتور، صف بسته‌بندی، پیام ارسال جزئی، جستجوی سراسری، برچسب هر بسته و تحلیل خط‌محور
 *
 * اجرا: node --test tests/stage4OtherSections.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { renderOperatorCardHtml, buildOrderStatusPresetText } from '../web/src/ui/operatorCard.js';
import { renderCallerPreviewCardHtml } from '../web/src/modules/phoneLookup.js';
import { runUnifiedSearch } from '../web/src/ui/globalSearch.js';
import {
  PARTIAL_SHIPMENT_TEMPLATE_ID,
  PARTIAL_SHIPMENT_TEMPLATE_BODY,
  buildPartialShipmentContext,
  renderTemplate,
} from '../web/src/services/messaging.js';
import { buildParcelLabelsForOrders } from '../web/src/services/importExport.js';
import { computeOrderLinesAnalyticsSummary } from '../web/src/modules/analytics.js';

const BC1 = '111111111111111111111111';
const BC2 = '222222222222222222222222';
const BC_LEG = '999999999999999999999999';

function makePartialOrder() {
  return {
    id: 'ord_s4_mp',
    oc: '7001',
    code: 7001,
    stableCode: '7001',
    date: '1404/06/01',
    customerName: 'سارا کریمی',
    phone: '09123334455',
    displayPhone: '09123334455',
    city: 'تهران',
    product: 'بوت چرم تبریز و ۲ کالای دیگر',
    amount: 4_500_000,
    amountToman: 4_500_000,
    status: 'packing',
    shipStatus: 'partial',
    ws: 'review',
    lines: [
      { lineId: 'ord_s4_mp_ln_1', name: 'بوت چرم تبریز', qty: 1, unitPrice: 2_000_000, supplierId: 'sup_1', supplier: 'کارگاه تبریز' },
      { lineId: 'ord_s4_mp_ln_2', name: 'کیف دستی مشهد', qty: 2, unitPrice: 800_000, supplierId: 'sup_2', supplier: 'تولیدی مشهد' },
      { lineId: 'ord_s4_mp_ln_3', name: 'کمربند چرم طبیعی', qty: 1, unitPrice: 900_000, supplierId: '', supplier: 'انبار خودمان' },
    ],
    parcels: [
      { id: 'prc_1', barcode: BC1, carrierId: 'post', supplierId: 'sup_1', date: '1404/06/02', lineIds: ['ord_s4_mp_ln_1'] },
    ],
  };
}

function makeLegacyOrder() {
  return {
    id: 'ord_s4_leg',
    oc: '7002',
    code: 7002,
    stableCode: '7002',
    date: '1404/06/03',
    customerName: 'رضا نوری',
    phone: '09129998877',
    displayPhone: '09129998877',
    city: 'اصفهان',
    product: 'کفش کلاسیک مشکی',
    color: 'مشکی',
    size: '42',
    amount: 1_500_000,
    amountToman: 1_500_000,
    status: 'shipped',
    shipStatus: 'shipped',
    ws: 'sent',
    barcode: BC_LEG,
    parcel: { barcode: BC_LEG, date: '1404/06/04', carrierId: 'post' },
  };
}

test('Stage 4.1: کارت اپراتور و کارت تماس مشتری سفارش‌های باز و ارسال جزئی را درست نمایش می‌دهند', () => {
  const partial = makePartialOrder();
  const profile = {
    phone: '989123334455',
    displayPhone: '09123334455',
    name: 'سارا کریمی',
    hasRealName: true,
    code: 101,
    orderCount: 1,
    netSales: 4_500_000,
    totalRemaining: 0,
    orders: [partial],
    openPromises: [],
    callsStats: { total: 0, lastCall: null },
  };

  const opHtml = renderOperatorCardHtml(profile, { openDetails: true });
  assert.match(opHtml, /سفارش‌های باز:/);
  assert.match(opHtml, /ارسال جزئی:/);
  assert.match(opHtml, /ارسال جزئی \(۱ از ۳\)/);

  const preset = buildOrderStatusPresetText(profile);
  assert.match(preset, /بخشی از سفارش/);
  assert.match(preset, new RegExp(BC1));

  const callerHtml = renderCallerPreviewCardHtml(profile);
  assert.match(callerHtml, /ارسال جزئی/);

  // سفارش قدیمی همچنان مثل قبل رندر می‌شود
  const legacyProfile = { ...profile, name: 'رضا نوری', orders: [makeLegacyOrder()] };
  const legacyPreset = buildOrderStatusPresetText(legacyProfile);
  assert.doesNotMatch(legacyPreset, /بخشی از سفارش/);
  assert.match(legacyPreset, new RegExp(BC_LEG));

  // بررسی پروفایل مشتری: نمایش خطوط و بج ارسال جزئی
  const profSrc = fs.readFileSync(path.resolve('web/src/modules/customerProfileModal.js'), 'utf8');
  assert.match(profSrc, /ارسال جزئی/);
  assert.match(profSrc, /prof-ord-lines/);
  assert.match(profSrc, /deriveOrderLines/);
});

test('Stage 4.2: صف بسته‌بندی واحد خط/بسته، نشان بخشی ارسال شده و جستجوی چندبارکدی دارد', () => {
  const pkSrc = fs.readFileSync(path.resolve('web/src/modules/packing.js'), 'utf8');
  assert.match(pkSrc, /بخشی ارسال شده/);
  assert.match(pkSrc, /pk-lines-list/);
  assert.match(pkSrc, /parcelBcHay/);
  assert.match(pkSrc, /lineHay/);
  assert.match(pkSrc, /deriveOrderParcels\(o\)\.some/);
});

test('Stage 4.3: قالب پیامک ارسال جزئی محصولات ارسال‌شده، باقی‌مانده و بارکد بسته را درست جایگذاری می‌کند', () => {
  assert.equal(PARTIAL_SHIPMENT_TEMPLATE_ID, 'tpl_partial');
  const partial = makePartialOrder();
  const ctx = buildPartialShipmentContext(partial);
  assert.equal(ctx.isPartial, true);
  assert.equal(ctx.barcode, BC1);
  assert.match(ctx.shippedItems, /بوت چرم تبریز/);
  assert.match(ctx.remainingItems, /کیف دستی مشهد/);
  assert.match(ctx.remainingItems, /کمربند چرم طبیعی/);

  const msg = renderTemplate(PARTIAL_SHIPMENT_TEMPLATE_BODY, {
    ...partial,
    code: partial.oc,
    barcode: ctx.barcode,
    shippedItems: ctx.shippedItems,
    remainingItems: ctx.remainingItems,
  });
  assert.match(msg, /بخشی از سفارش/);
  assert.match(msg, /بوت چرم تبریز/);
  assert.match(msg, /کیف دستی مشهد/);
  assert.match(msg, new RegExp(BC1));

  // سفارش قدیمی: isPartial === false
  const legacyCtx = buildPartialShipmentContext(makeLegacyOrder());
  assert.equal(legacyCtx.isPartial, false);
  assert.equal(legacyCtx.barcode, BC_LEG);
});

test('Stage 4.4: جستجوی سراسری نام محصول خط دوم و بارکد بسته دوم را پیدا می‌کند', () => {
  const partial = makePartialOrder();
  partial.parcels.push({
    id: 'prc_2',
    barcode: BC2,
    carrierId: 'tipax',
    supplierId: 'sup_2',
    date: '1404/06/04',
    lineIds: ['ord_s4_mp_ln_2'],
  });
  const legacy = makeLegacyOrder();
  const state = { orders: [partial, legacy], customers: [], calls: [], parcels: [] };
  const adminRole = { isAdmin: true, permissions: ['*'] };

  const byLineName = runUnifiedSearch('کیف دستی مشهد', { state, role: adminRole });
  assert.equal(byLineName.length, 1);
  assert.equal(byLineName[0].payload.orderId, partial.id);
  assert.equal(byLineName[0].reason, 'محصول خط سفارش');

  const byParcelBc = runUnifiedSearch(BC2, { state, role: adminRole });
  assert.equal(byParcelBc.length, 1);
  assert.equal(byParcelBc[0].payload.orderId, partial.id);
  assert.equal(byParcelBc[0].reason, 'کد رهگیری بسته');

  const byLegacyBc = runUnifiedSearch(BC_LEG, { state, role: adminRole });
  assert.equal(byLegacyBc.length, 1);
  assert.equal(byLegacyBc[0].payload.orderId, legacy.id);
});

test('Stage 4.5: چاپ برچسب پستی و QR برای هر بسته یک برچسب مستقل با لیست محصولات همان بسته تولید می‌کند', () => {
  const partial = makePartialOrder();
  partial.parcels.push({
    id: 'prc_2',
    barcode: BC2,
    carrierId: 'tipax',
    supplierId: 'sup_2',
    date: '1404/06/04',
    lineIds: ['ord_s4_mp_ln_2', 'ord_s4_mp_ln_3'],
  });
  const legacy = makeLegacyOrder();

  const labels = buildParcelLabelsForOrders([partial, legacy]);
  assert.equal(labels.length, 3, 'سفارش دوبسته‌ای ۲ برچسب + سفارش قدیمی ۱ برچسب = ۳ برچسب');

  assert.equal(labels[0].barcode, BC1);
  assert.equal(labels[0].parcelIndex, 1);
  assert.equal(labels[0].parcelCount, 2);
  assert.deepEqual(labels[0].items, [{ name: 'بوت چرم تبریز', qty: 1 }]);

  assert.equal(labels[1].barcode, BC2);
  assert.equal(labels[1].parcelIndex, 2);
  assert.equal(labels[1].parcelCount, 2);
  assert.equal(labels[1].items.length, 2);
  assert.equal(labels[1].items[0].name, 'کیف دستی مشهد');
  assert.equal(labels[1].items[1].name, 'کمربند چرم طبیعی');

  assert.equal(labels[2].barcode, BC_LEG);
  assert.equal(labels[2].parcelCount, 1);
  assert.equal(labels[2].items[0].name, 'کفش کلاسیک مشکی');

  const pdfSrc = fs.readFileSync(path.resolve('web/src/services/pdfReceiptService.js'), 'utf8');
  assert.match(pdfSrc, /محتوای بسته:/);
  assert.match(pdfSrc, /بسته .* از /);

  const qrSrc = fs.readFileSync(path.resolve('web/src/services/qrSvg.js'), 'utf8');
  assert.match(qrSrc, /openPrintableQrLabelDialog\(order, customCarriers = null, parcel = null\)/);
  assert.match(qrSrc, /محتوای بسته:/);
});

test('Stage 4.6: گزارش خط‌محور تحلیل بدون دوباره‌شماری سفارش‌های چندبسته‌ای و سازگار با سفارش قدیمی است', () => {
  const partial = makePartialOrder();
  partial.parcels.push({
    id: 'prc_2',
    barcode: BC2,
    carrierId: 'tipax',
    supplierId: 'sup_2',
    date: '1404/06/04',
    lineIds: ['ord_s4_mp_ln_2'],
  });
  // خط ۳ (کمربند) هنوز ارسال‌نشده است → partialOrders = 1, unshippedLines = 1
  const legacy = makeLegacyOrder();

  const summary = computeOrderLinesAnalyticsSummary([partial, legacy], '1404/06/01', '1404/06/31');
  assert.equal(summary.validOrders, 2);
  assert.equal(summary.totalLines, 4); // 3 lines + 1 legacy implicit line
  assert.equal(summary.shippedLines, 3); // ln1, ln2, legacy
  assert.equal(summary.unshippedLines, 1); // ln3
  assert.equal(summary.partialOrders, 1);
  assert.equal(summary.ordersWithUnshippedLines, 1);
  assert.equal(summary.grossSales, 6_000_000, 'جمع فروش نباید روی بسته‌ها دوباره‌شماری شود');
  assert.equal(summary.shipLineRate, 75);
  assert.equal(summary.productBars.length, 4);

  // بررسی سفارش قدیمی تنها: دقیقاً مثل ۱ خط ارسال‌شده
  const legOnly = computeOrderLinesAnalyticsSummary([legacy], '1404/06/01', '1404/06/31');
  assert.equal(legOnly.validOrders, 1);
  assert.equal(legOnly.totalLines, 1);
  assert.equal(legOnly.shippedLines, 1);
  assert.equal(legOnly.unshippedLines, 0);
  assert.equal(legOnly.grossSales, 1_500_000);
});
