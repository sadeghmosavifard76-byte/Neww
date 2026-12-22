import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { resolveDefaultProductPrices } from '../web/src/modules/orders.js';

test('Stage 4: resolveDefaultProductPrices handles Arabic/Persian letters, ignores cancelled/returned, prefers same supplier, and guards cost', () => {
  const catalog = [
    {
      name: 'کیف دوشی چرم',
      active: true,
      costHistory: [{ from: '1405/08/01', cost: 950000 }],
    },
  ];
  const orders = [
    { id: 'o_old', product: 'کیف دوشی چرم', date: '1405/08/10', amountToman: 1800000, status: 'delivered', supplier: 'تبریز', accounting: { buyCost: 900000 } },
    { id: 'o_cancel', product: 'كيف دوشي چرم', date: '1405/09/15', amountToman: 9999999, status: 'cancelled', supplier: 'تبریز', accounting: { buyCost: 800000 } },
    { id: 'o_ret', product: 'کیف دوشی چرم', date: '1405/09/16', amountToman: 8888888, rt: 'r', supplier: 'تبریز', accounting: { buyCost: 700000 } },
    { id: 'o_ok', product: 'كيف دوشي چرم', date: '1405/09/10', amountToman: 2100000, status: 'shipped', supplier: 'مشهد', accounting: { buyCost: 920000 } },
  ];

  // With accounting permission: catalog cost wins and returns date
  const withCost = resolveDefaultProductPrices('كيف دوشي چرم', {
    catalog,
    orders,
    includeBuy: true,
  });
  assert.equal(withCost.buyPrice, 950000);
  assert.equal(withCost.buySource, 'catalog');
  assert.equal(withCost.buyDate, '1405/08/01');
  assert.equal(withCost.salePrice, 2100000, 'Cancelled and returned orders must be ignored');
  assert.equal(withCost.saleDate, '1405/09/10');

  // Without catalog cost: prefers same supplier for last purchase price
  const supPref = resolveDefaultProductPrices('کیف دوشی چرم', {
    catalog: [],
    orders,
    supplierName: 'تبریز',
    includeBuy: true,
  });
  assert.equal(supPref.buyPrice, 900000);
  assert.equal(supPref.buySource, 'last_order_supplier');

  // Without accounting permission: MUST NOT leak buy cost
  const noCost = resolveDefaultProductPrices('کیف دوشی چرم', {
    catalog,
    orders,
    includeBuy: false,
  });
  assert.equal(noCost.buyPrice, null);
  assert.equal(noCost.salePrice, 2100000);

  // Unknown product with no history: returns null (never 0)
  const none = resolveDefaultProductPrices('محصول ناشناخته بدون سابقه', {
    catalog,
    orders,
    includeBuy: true,
  });
  assert.equal(none.buyPrice, null);
  assert.equal(none.salePrice, null);
});

test('Stage 4 & 5: manual order form markup includes searchable product picker, supplier chips, and side-by-side color/size', () => {
  const src = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  assert.match(src, /id="of-prod-dd"/);
  assert.match(src, /id="of-suppliers-chips"/);
  assert.match(src, /<select[^>]*id="of-suppliers"/);
  assert.match(src, /id="of-new-sup-row"/);
  assert.match(src, /class="field of-side-pair"/);
  assert.match(src, /<select[^>]*id="of-color"/);
  assert.match(src, /<select[^>]*id="of-size"/);
  assert.match(src, /id="of-amount-hint"/);
  assert.match(src, /id="of-buycost-hint"/);
  assert.match(src, /const o = existing \|\| \{[\s\S]*?accounting:\s*\{\s*buyCost:\s*'',/);
  assert.match(src, /id="of-buycost"[\s\S]*?placeholder="خالی در صورت نبود سابقه"/);
});
