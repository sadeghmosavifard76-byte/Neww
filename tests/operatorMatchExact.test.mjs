import test from 'node:test';
import assert from 'node:assert/strict';
import { operatorMatches, filterRowsByOperator } from '../server/permissions.mjs';

test('تطبیق اپراتور: نام کامل و واژه‌ی کامل', () => {
  assert.equal(operatorMatches('منصوری', 'منصوری'), true);
  assert.equal(operatorMatches('منصوری', 'علی منصوری'), true);
  assert.equal(operatorMatches('علی  منصوری', 'علی‌منصوری'.replace('‌', ' ')), true);
  assert.equal(operatorMatches('علي', 'علی'), true); // ي عربی
});

test('تطبیق اپراتور: زیررشته‌ی ساده یا نام کوتاه قاطی نمی‌شود', () => {
  assert.equal(operatorMatches('ع', 'علی منصوری'), false);
  assert.equal(operatorMatches('علی', 'علیرضا احمدی'), false);
  assert.equal(operatorMatches('رضا', 'علیرضا'), false);
  assert.equal(operatorMatches('', 'منصوری'), false);
  assert.equal(operatorMatches('احمدی', 'منصوری'), false);
});

test('فیلتر اپراتور: کارمند فقط تماس خودش و بدون‌اپراتور را می‌بیند', () => {
  const rows = [
    { id: 1, operator: 'منصوری' },
    { id: 2, operator: 'علیرضا احمدی' },
    { id: 3, operator: '' },
    { id: 4, operator: 'خط فروش' },
  ];
  const staff = { role: 'staff', name: 'علی منصوری', permissions: [] };
  assert.deepEqual(filterRowsByOperator(rows, staff).map((r) => r.id), [1, 3, 4]);
  const short = { role: 'staff', name: 'علی', permissions: [] };
  assert.deepEqual(filterRowsByOperator(rows, short).map((r) => r.id), [3, 4]);
  const admin = { role: 'admin', name: 'مدیر' };
  assert.equal(filterRowsByOperator(rows, admin).length, 4);
});
