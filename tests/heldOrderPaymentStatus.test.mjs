import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateOrderPaymentStatus } from '../web/src/core/paymentStatus.js';

test('سفارش «کنار بگذار» (dpo) تسویه‌شده حساب نمی‌شود', () => {
  const order = { id: 'o1', amountToman: 5000000, deposit: 0 };
  const held = calculateOrderPaymentStatus(order, { dpo: true });
  const normal = calculateOrderPaymentStatus(order, {});
  assert.equal(held.depositOnly, true);
  assert.notEqual(held.status, 'settled');
  assert.equal(normal.status, 'settled');
});
