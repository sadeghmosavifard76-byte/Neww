import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveOrderLines,
  deriveDisplayLines,
  renderOrderProductsListHtml,
  formatOrderColorSizeSummary,
} from '../web/src/core/orderLines.js';

const legacy = () => ({
  id: 'o1',
  product: 'کفش الف + کیف ب',
  amount: 5000000,
  customerCode: 1001,
  productItems: [
    { name: 'کفش الف', qty: 1, color: 'مشکی', size: '42', unitPrice: null },
    { name: 'کیف ب', qty: 2, color: 'قهوه‌ای', size: '', unitPrice: null },
    { name: 'کمربند ج', qty: 1, color: '', size: '', unitPrice: null },
  ],
});

test('سفارش قدیمی چندمحصولی: نمایش هر قلم', () => {
  const d = deriveDisplayLines(legacy());
  assert.equal(d.length, 3);
  assert.deepEqual(d.map((l) => l.name), ['کفش الف', 'کیف ب', 'کمربند ج']);
  assert.equal(d[1].qty, 2);
  assert.ok(d.every((l) => l.displayOnly === true && l.unitPrice === 0 && l.buyPrice === 0));
  assert.equal(new Set(d.map((l) => l.lineId)).size, 3);
});

test('حسابداری دست‌نخورده: deriveOrderLines همچنان یک خط با کل مبلغ است', () => {
  const o = legacy();
  const before = JSON.stringify(o);
  const l = deriveOrderLines(o);
  assert.equal(l.length, 1);
  assert.equal(l[0].unitPrice, 5000000);
  deriveDisplayLines(o);
  assert.equal(JSON.stringify(o), before);
});

test('سفارش تک‌محصولی و سفارش دارای lines تغییر نمی‌کنند', () => {
  const one = { id: 'o2', product: 'کفش', amount: 100, productItems: [{ name: 'کفش', qty: 1 }] };
  assert.equal(deriveDisplayLines(one).length, 1);
  assert.equal(deriveDisplayLines(one)[0].displayOnly, undefined);
  const withLines = { id: 'o3', product: 'x', lines: [{ lineId: 'o3_ln_1', name: 'x', qty: 1, unitPrice: 10 }], productItems: [{ name: 'a' }, { name: 'b' }] };
  assert.equal(deriveDisplayLines(withLines).length, 1);
  assert.equal(deriveDisplayLines(null).length, 0);
});

test('کارت: عنوان «۳ محصول» و خلاصه رنگ/سایز', () => {
  const html = renderOrderProductsListHtml(legacy());
  assert.match(html.headerHtml, /۳ محصول/);
  assert.match(html.listHtml, /کیف ب/);
  const sum = formatOrderColorSizeSummary(legacy(), null, { display: true });
  assert.match(sum, /مشکی/);
  assert.match(sum, /قهوه‌ای/);
});

test('qty نامعتبر و لیست خیلی بلند محدود می‌شود', async () => {
  const { deriveDisplayLines } = await import('../web/src/core/orderLines.js');
  const items = Array.from({ length: 80 }, (_, i) => ({ name: 'کالا' + i, qty: i === 0 ? 'Infinity' : i === 1 ? 1e12 : -3 }));
  const l = deriveDisplayLines({ id: 'o1', productItems: items, amount: 100 });
  assert.equal(l.length, 50);
  assert.equal(l[0].qty, 1);
  assert.equal(l[1].qty, 9999);
  assert.equal(l[2].qty, 1);
});

test('کد پست ساختگی تمام‌صفر یا با صفرهای ابتدایی رد می‌شود، کد معمولی قبول', async () => {
  const { validateIranPostBarcode } = await import('../web/src/core/jalali.js');
  assert.equal(validateIranPostBarcode('0'.repeat(24)).valid, false);
  assert.equal(validateIranPostBarcode('000000000000000000001368').valid, false);
  assert.equal(validateIranPostBarcode('587692839616950619625541').valid, true);
});
