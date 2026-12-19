import test from 'node:test';
import assert from 'node:assert/strict';
import { filterRowsByOperator, filterPrivateSnapshotForRole } from '../server/permissions.mjs';

const rows = [
  { id: 1, operator: 'فرشته', phone: '09120000001' },
  { id: 2, operator: 'بهار', phone: '09120000002' },
  { id: 3, operator: 'نامشخص', phone: '09120000003' },
  { id: 4, operator: '', phone: '09120000004' },
];
const staff = (name, keys = []) => ({ role: 'staff', name, perms: { keys } });

test('کارمند فقط ردیف‌های خودش و بدون‌اپراتور را می‌بیند', () => {
  const ids = filterRowsByOperator(rows, staff('فرشته')).map((r) => r.id);
  assert.deepEqual(ids, [1, 3, 4]);
});

test('با crm.view_all همه را می‌بیند و مدیر هم', () => {
  assert.equal(filterRowsByOperator(rows, staff('فرشته', ['crm.view_all'])).length, 4);
  assert.equal(filterRowsByOperator(rows, { role: 'admin', name: 'x' }).length, 4);
});

test('اسنپ‌شات خصوصی کارمند تماس‌های اپراتور دیگر را ندارد', () => {
  const priv = { calls: rows, crmData: { pbxCalls: rows, promises: rows, cx: {} } };
  const out = filterPrivateSnapshotForRole(priv, staff('بهار'));
  assert.deepEqual((out.calls || []).map((r) => r.id), [2, 3, 4]);
  assert.deepEqual((out.crmData?.pbxCalls || []).map((r) => r.id), [2, 3, 4]);
  assert.equal(priv.calls.length, 4);
});
