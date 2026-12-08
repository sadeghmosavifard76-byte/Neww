import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TIER_CONFIG,
  calculateCustomerTier,
  renderTierSvg,
  renderTierBadgeButton,
  renderTierProgressBarHtml,
} from '../web/src/core/tiers.js';
import { migrateNumberingState } from '../web/src/core/store.js';

test('calculateCustomerTier: exact formula and thresholds (VIP 0-49, Pro 50-100, Gold 101+)', () => {
  assert.equal(TIER_CONFIG.pointsPerOrder, 5);
  assert.equal(TIER_CONFIG.tomanPerPoint, 1_000_000);

  const zero = calculateCustomerTier({ orderCount: 0, totalAmount: 0 });
  assert.equal(zero.points, 0);
  assert.equal(zero.tier, 'VIP');
  assert.equal(zero.nextTier.name, 'Pro');
  assert.equal(zero.nextTier.remaining, 50);

  // 9 * 5 = 45 + floor(4_999_999 / 1_000_000) = 4 => 49 => VIP
  const edge49 = calculateCustomerTier({ orderCount: 9, totalAmount: 4_999_999 });
  assert.equal(edge49.orderPoints, 45);
  assert.equal(edge49.amountPoints, 4);
  assert.equal(edge49.points, 49);
  assert.equal(edge49.tier, 'VIP');
  assert.equal(edge49.nextTier.remaining, 1);

  // 10 * 5 = 50 + 0 => 50 => Pro
  const edge50 = calculateCustomerTier({ orderCount: 10, totalAmount: 999_999 });
  assert.equal(edge50.points, 50);
  assert.equal(edge50.tier, 'Pro');
  assert.equal(edge50.nextTier.name, 'Gold');
  assert.equal(edge50.nextTier.remaining, 51);

  // 10 * 5 = 50 + floor(50_900_000 / 1_000_000) = 50 => 100 => Pro
  const edge100 = calculateCustomerTier({ orderCount: 10, totalAmount: 50_900_000 });
  assert.equal(edge100.points, 100);
  assert.equal(edge100.tier, 'Pro');
  assert.equal(edge100.nextTier.remaining, 1);

  // 10 * 5 = 50 + 51 => 101 => Gold
  const edge101 = calculateCustomerTier({ orderCount: 10, totalAmount: 51_000_000 });
  assert.equal(edge101.points, 101);
  assert.equal(edge101.tier, 'Gold');
  assert.equal(edge101.isMaxTier, true);
  assert.equal(edge101.progressPct, 100);
});

test('calculateCustomerTier: excludes cancelled and archived orders', () => {
  const orders = [
    { id: 'o1', amount: 2_500_000, status: 'shipped', archived: false },
    { id: 'o2', amount: 90_000_000, status: 'cancelled', archived: false },
    { id: 'o3', amount: 50_000_000, status: 'pending', archived: true },
    { id: 'o4', amount: 3_600_000, status: 'pending', archived: false },
    { id: 'o5', amount: 10_000_000, status: 'pending', archived: false },
  ];
  const omMap = { o5: { cancelled: true } };
  // Eligible: o1 (2.5M) + o4 (3.6M) = 2 orders (10 pts) + floor(6.1M / 1M) = 6 pts => 16 pts (VIP)
  const res = calculateCustomerTier(orders, { omMap });
  assert.equal(res.orderCount, 2);
  assert.equal(res.totalAmount, 6_100_000);
  assert.equal(res.orderPoints, 10);
  assert.equal(res.amountPoints, 6);
  assert.equal(res.points, 16);
  assert.equal(res.tier, 'VIP');
});

test('renderTierSvg & renderTierBadgeButton render gradient SVGs and progress bar', () => {
  assert.match(renderTierSvg('Gold'), /linearGradient/);
  assert.match(renderTierSvg('Pro'), /linearGradient/);
  assert.match(renderTierSvg('VIP'), /linearGradient/);
  const info = calculateCustomerTier({ orderCount: 12, totalAmount: 60_000_000 });
  const btn = renderTierBadgeButton(info, { showPoints: true, customerName: 'علی' });
  assert.match(btn, /data-tier-breakdown="1"/);
  assert.match(btn, /tier-gold/);
  const prog = renderTierProgressBarHtml(info);
  assert.match(prog, /<progress /);
});

test('migrateNumberingState: migrates legacy data safely to 1001+ without data loss or duplicates', () => {
  const legacy = {
    customers: [
      { id: 'c1', name: 'سارا', phone: '09121111111', code: '' },
      { id: 'c2', name: 'رضا', phone: '09122222222', code: '50' },
      { id: 'c3', name: 'مینا', phone: '09123333333', code: '1005' },
    ],
    orders: [
      { id: 'o1', code: '1', customerName: 'سارا', phone: '09121111111', amount: 1_500_000 },
      { id: 'o2', code: '1002', customerName: 'رضا', phone: '09122222222', amount: 2_500_000 },
      { id: 'o3', code: '1002', customerName: 'مینا', phone: '09123333333', amount: 3_500_000 },
    ],
  };

  migrateNumberingState(legacy);

  assert.equal(legacy.customers.length, 3);
  assert.equal(legacy.orders.length, 3);

  const custCodes = legacy.customers.map((c) => Number(c.code));
  assert.equal(new Set(custCodes).size, 3, 'all customer codes must be unique');
  for (const code of custCodes) assert.ok(code >= 1001, `customer code ${code} must be >= 1001`);
  assert.equal(Number(legacy.customers[2].code), 1005, 'valid existing >=1001 customer code must be preserved');

  const ordCodes = legacy.orders.map((o) => Number(o.code));
  assert.equal(new Set(ordCodes).size, 3, 'all order codes must be unique');
  for (const code of ordCodes) assert.ok(code >= 1001, `order code ${code} must be >= 1001`);
  assert.equal(Number(legacy.orders[1].code), 1002, 'valid existing >=1001 order code must be preserved');

  assert.ok(legacy.counters.nextCustomerCode > Math.max(...custCodes));
  assert.ok(legacy.counters.nextOrderCode > Math.max(...ordCodes));

  // Linked customerCode is populated on every order
  for (const o of legacy.orders) {
    assert.ok(Number(o.customerCode) >= 1001);
  }
});
