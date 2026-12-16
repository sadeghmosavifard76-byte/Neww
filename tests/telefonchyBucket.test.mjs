import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAllCustomerProfiles, buildDailyCallQueue, crmRepo, normalizePbxCallRecord } from '../web/src/core/crmEngine.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('تماس ورودی تلفنچی در دسته‌ی «ورودی از تلفنچی» می‌آید و برچسب via حفظ می‌شود', () => {
  const norm = normalizePbxCallRecord({ id: 'x1', phone: '989121110000', date: '1405/09/25', time: '10:00:00', direction: 'inbound', durationSec: 30, missed: false, via: 'telefonchy' });
  assert.equal(norm.via, 'telefonchy');
  assert.equal(normalizePbxCallRecord({ id: 'x2', phone: '989121110000', date: '1405/09/25', direction: 'inbound', via: 'evil' }).via, undefined);

  const today = toJalaliISO();
  const snap = crmRepo.exportSnapshot();
  crmRepo.importSnapshot({ ...snap, pbxCalls: [
    { id: 't1', phone: '989121110000', date: today, time: '10:00:00', direction: 'inbound', durationSec: 30, missed: false, extName: '1', via: 'telefonchy' },
    { id: 't2', phone: '989122220000', date: today, time: '11:00:00', direction: 'inbound', durationSec: 30, missed: false, extName: '1' },
  ] }, { merge: false });
  const state = { settings: {}, customers: [], calls: [], orders: [
    { id: 'o1', phone: '09121110000', customerName: 'الف', date: today, amount: 1, status: 'shipped', archived: false },
    { id: 'o2', phone: '09122220000', customerName: 'ب', date: today, amount: 1, status: 'shipped', archived: false },
  ] };
  const q = buildDailyCallQueue(buildAllCustomerProfiles(state));
  const rows = q.telefonchy_in.map((r) => r.phone);
  assert.deepEqual(rows, ['989121110000']);
  crmRepo.importSnapshot(snap, { merge: false });
});
