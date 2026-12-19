import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TIER_CONFIG,
  calculateCustomerTier,
  getTierRank,
  renderTierSvg,
  renderTierBadgeButton,
  renderTierProgressBarHtml,
} from '../web/src/core/tiers.js';
import { migrateNumberingState } from '../web/src/core/store.js';

test('calculateCustomerTier: exact formula and thresholds (none 0-24, VIP 25-49, Pro 50-100, Gold 101+)', () => {
  assert.equal(TIER_CONFIG.pointsPerOrder, 5);
  assert.equal(TIER_CONFIG.tomanPerPoint, 1_000_000);
  assert.equal(TIER_CONFIG.levels[0].id, 'none');
  assert.equal(TIER_CONFIG.levels[0].min, 0);
  assert.equal(TIER_CONFIG.levels[0].max, 24);
  assert.equal(TIER_CONFIG.levels[0].rank, -1);
  assert.equal(TIER_CONFIG.levels[1].id, 'VIP');
  assert.equal(TIER_CONFIG.levels[1].min, 25);
  assert.equal(TIER_CONFIG.levels[1].max, 49);
  assert.equal(TIER_CONFIG.levels[1].rank, 0);
  assert.ok(getTierRank('none') < getTierRank('VIP'));
  assert.ok(getTierRank('VIP') < getTierRank('Pro'));
  assert.ok(getTierRank('Pro') < getTierRank('Gold'));

  // 0 points => none (never VIP)
  const zero = calculateCustomerTier({ orderCount: 0, totalAmount: 0 });
  assert.equal(zero.points, 0);
  assert.equal(zero.tier, 'none');
  assert.equal(zero.nextTier.name, 'VIP');
  assert.equal(zero.nextTier.remaining, 25);

  // 4 * 5 = 20 + floor(4_999_999 / 1_000_000) = 4 => 24 => none (never VIP)
  const edge24 = calculateCustomerTier({ orderCount: 4, totalAmount: 4_999_999 });
  assert.equal(edge24.points, 24);
  assert.equal(edge24.tier, 'none');
  assert.equal(edge24.nextTier.name, 'VIP');
  assert.equal(edge24.nextTier.remaining, 1);

  // 5 * 5 = 25 + 0 => 25 => VIP
  const edge25 = calculateCustomerTier({ orderCount: 5, totalAmount: 0 });
  assert.equal(edge25.points, 25);
  assert.equal(edge25.tier, 'VIP');
  assert.equal(edge25.nextTier.name, 'Pro');
  assert.equal(edge25.nextTier.remaining, 25);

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

  // Synthetic dataset check: old VIP (0-49) vs new rule (none 0-24, VIP 25-49)
  const samples = [
    { orderCount: 0, totalAmount: 0 }, // 0 -> none
    { orderCount: 1, totalAmount: 2_000_000 }, // 7 -> none
    { orderCount: 2, totalAmount: 8_000_000 }, // 18 -> none
    { orderCount: 4, totalAmount: 4_000_000 }, // 24 -> none
    { orderCount: 5, totalAmount: 0 }, // 25 -> VIP
    { orderCount: 6, totalAmount: 10_000_000 }, // 40 -> VIP
    { orderCount: 10, totalAmount: 5_000_000 }, // 55 -> Pro
    { orderCount: 10, totalAmount: 60_000_000 }, // 110 -> Gold
  ];
  const movedFromVipToNone = samples.filter((s) => calculateCustomerTier(s).tier === 'none').length;
  assert.equal(movedFromVipToNone, 4);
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
  // Eligible: o1 (2.5M) + o4 (3.6M) = 2 orders (10 pts) + floor(6.1M / 1M) = 6 pts => 16 pts (none)
  const res = calculateCustomerTier(orders, { omMap });
  assert.equal(res.orderCount, 2);
  assert.equal(res.totalAmount, 6_100_000);
  assert.equal(res.orderPoints, 10);
  assert.equal(res.amountPoints, 6);
  assert.equal(res.points, 16);
  assert.equal(res.tier, 'none');
});

test('renderTierSvg & renderTierBadgeButton render gradient SVGs, neutral none badge, and progress bar', () => {
  assert.match(renderTierSvg('Gold'), /linearGradient/);
  assert.match(renderTierSvg('Pro'), /linearGradient/);
  assert.match(renderTierSvg('VIP'), /linearGradient/);
  assert.match(renderTierSvg('none'), /tier-svg-none/);
  assert.doesNotMatch(renderTierSvg('none'), /tier-svg-vip/);
  const noneInfo = calculateCustomerTier({ orderCount: 1, totalAmount: 1_000_000 });
  const noneBtn = renderTierBadgeButton(noneInfo, { showPoints: true, customerName: 'مریم' });
  assert.match(noneBtn, /tier-none/);
  assert.match(noneBtn, /بدون سطح/);
  assert.doesNotMatch(noneBtn, />VIP</);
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
