import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenIncomingCustomers as screen, appendConflicts, resolveOrderCustomer as resolve } from '../web/src/core/customerIdentity.js';
import { migrateNumberingState } from '../web/src/core/store.js';
import { extractCustomersFromTables } from '../server/supabaseCustomers.mjs';

const c = (id, code, phone = '09120000001', name = 'نمونه الف') => ({ id, code, phone, name });

test('کد تکراری در یک payload با سرور خالی', () => {
  const r = screen([], [c('a', 1001), c('b', 1001)]);
  assert.deepEqual(r.customers.map((x) => x.id), ['a']);
  assert.equal(r.conflicts[0].reason, 'duplicate_clone');
});
test('کد یکسان، شماره متفاوت: تعارض', () => {
  const r = screen([c('a', 1001)], [c('b', 1001, '09120000002')]);
  assert.equal(r.customers.length, 0);
  assert.equal(r.conflicts[0].reason, 'code_collision');
});
test('شماره مشترک با کد متفاوت ادغام یا رد نمی‌شود', () => {
  const r = screen([c('a', 1001)], [c('b', 1002, '09120000001', 'نمونه ب')]);
  assert.equal(r.customers.length, 1);
});
test('تکراری‌های موجود سرور حذف نمی‌شوند', () => {
  const prev = [c('a', 1001), c('b', 1001)];
  assert.equal(screen(prev, prev).customers.length, 2);
});
test('تغییر کد به کد فرد دیگر برگردانده می‌شود', () => {
  const r = screen([c('a', 1001), c('b', 1002, '09120000002')], [c('b', 1001, '09120000002')]);
  assert.equal(r.customers[0].code, 1002);
});
test('قرنطینه idempotent است', () => {
  const { conflicts } = screen([c('a', 1001)], [c('b', 1001)]);
  assert.equal(appendConflicts(appendConflicts([], conflicts), conflicts).length, 1);
});
test('تعارض کد و شماره سفارش', () => {
  const list = [c('a', 1001), c('b', 1002, '09120000002')];
  assert.equal(resolve({ customerCode: 1001, phone: '09120000002' }, list).conflict, 'code_phone_mismatch');
  assert.equal(resolve({ customerCode: 1001, phone: '09120000001' }, list).customer.id, 'a');
});
test('دو شناسه متفاوت با مشخصات یکسان، سفارش را مبهم می‌کنند', () => {
  const r = resolve({ customerCode: 1001, phone: '09120000001' }, [c('a', 1001), c('b', 1001)]);
  assert.equal(r.customer, null);
  assert.equal(r.conflict, 'ambiguous_code');
});
test('migration کد تکراری معتبر را renumber نمی‌کند', () => {
  const s = { customers: [c('a', 1001), c('b', 1001), c('d', 0, '09120000003')], orders: [] };
  migrateNumberingState(s);
  assert.deepEqual(s.customers.slice(0, 2).map((x) => x.code), [1001, 1001]);
  assert.ok(s.customers[2].code > 1001);
});
test('Supabase: شماره مشترک و هم‌نام بی‌شماره ادغام نمی‌شوند', () => {
  const r = extractCustomersFromTables({
    customers: [
      { id: 'x0', phone: '09120000001', name: 'نمونه الف' },
      { id: 'x1', phone: '09120000001', name: 'نمونه ب' },
      { name: 'نمونه ج' },
      { name: 'نمونه ج' },
    ],
  });
  assert.equal(r.customers.length, 4);
});

test('نسخه دوم همان مشتری (همان نام و شماره، شناسه جدید، بدون کد) قرنطینه می‌شود', async () => {
  const { screenIncomingCustomers } = await import('../web/src/core/customerIdentity.js');
  const prev = [{ id: 'a1', code: 1001, name: 'نمونه الف', phone: '09120000001' }];
  const incoming = [
    ...prev,
    { id: 'zz9', name: 'نمونه الف', phone: '+98 912 000 0001' },
    { id: 'zz8', code: 1900, name: 'نمونه الف', phone: '09120000001' },
    { id: 'n1', name: 'نمونه ب', phone: '09120000002' },
    { id: 'n2', name: 'نمونه ب', phone: '09120000002' },
  ];
  const r = screenIncomingCustomers(prev, incoming);
  assert.deepEqual(r.customers.map((c) => c.id).sort(), ['a1', 'n1']);
  assert.equal(r.conflicts.length, 3);
});
