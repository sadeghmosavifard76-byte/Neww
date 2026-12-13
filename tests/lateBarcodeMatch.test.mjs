import test from 'node:test';
import assert from 'node:assert/strict';
import { lateMatchOrder } from '../web/src/core/ordersEngine.js';

const mk = (over = {}) => ({
  id: 'o1', code: 1500, customerName: 'مریم کاظمی', phone: '09120000000', city: 'اصفهان', address: 'اصفهان خیابان تست',
  date: '1405/09/10', supplier: 'همراه چرم', sups: ['همراه چرم'], status: 'pending', shipStatus: 'unshipped', archived: false, ...over,
});

test('سفارش دیر ثبت‌شده با بارکد آزاد ذخیره‌شده تطبیق می‌خورد', () => {
  const state = {
    orders: [],
    parcels: [{ id: 'p1', barcode: '987654321098765432101111', name: 'مریم کاظمی', receiver: 'مریم کاظمی', city: 'اصفهان', date: '1405/09/12', orderId: '', unclaimed: true }],
  };
  const o = mk();
  state.orders.unshift(o);
  assert.equal(lateMatchOrder(state, o), 1);
  assert.equal(o.barcode, '987654321098765432101111');
  assert.equal(o.shipStatus, 'shipped');
  assert.equal(state.parcels[0].orderId, 'o1');
});

test('بارکدی که روی سفارش دیگری است یا نام نامرتبط دارد به سفارش نمی‌چسبد', () => {
  const taken = mk({ id: 'o0', barcode: '111111111111111111111111', shipStatus: 'shipped' });
  const state = {
    orders: [taken],
    parcels: [
      { id: 'p1', barcode: '111111111111111111111111', name: 'مریم کاظمی', city: 'اصفهان', date: '1405/09/12', orderId: '' },
      { id: 'p2', barcode: '222222222222222222222222', name: 'علی رضایی', city: 'شیراز', date: '1405/09/12', orderId: '' },
    ],
  };
  const o = mk();
  state.orders.unshift(o);
  assert.equal(lateMatchOrder(state, o), 0);
  assert.ok(!o.barcode);
});
