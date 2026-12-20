import test from 'node:test';
import assert from 'node:assert/strict';
import { filterLiveCallsStrict, normalizePersonName } from '../server/permissions.mjs';

const rows = [
  { id: 1, operator: 'فرشته' },
  { id: 2, operator: 'بهار' },
  { id: 3, operator: '' },
  { id: 4, operator: 'نامشخص' },
];
test('تماس زنده: کارمند فقط تماس خودش را می‌بیند، بی‌اپراتور برای او نمی‌آید', () => {
  const staff = { role: 'staff', name: 'فرشته' };
  assert.deepEqual(filterLiveCallsStrict(rows, staff).map((r) => r.id), [1]);
  assert.deepEqual(filterLiveCallsStrict(rows, { role: 'staff', name: '' }), []);
  assert.equal(filterLiveCallsStrict(rows, { role: 'admin', name: 'مدیر کل' }).length, 4);
});
test('نام با ي/ک عربی و نیم‌فاصله یکسان نرمال می‌شود', () => {
  assert.equal(normalizePersonName('فرشتهٔ  کلاه\u200cکج'), normalizePersonName('فرشتهٔ کلاه کج'));
  assert.equal(normalizePersonName('علي'), normalizePersonName('علی'));
});
