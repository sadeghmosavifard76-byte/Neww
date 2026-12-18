import test from 'node:test';
import assert from 'node:assert/strict';
import { countUnfollowedMissedPbx } from '../web/src/modules/today.js';

const TODAY = '1405/09/28';
const miss = (phone, date, extra = {}) => ({ phone, date, time: '10:00:00', direction: 'inbound', missed: true, ...extra });

test('تماس بی‌پاسخ از شماره‌ی داخلی (کمتر از ۱۰ رقم) در کارهای امروز نمی‌آید', () => {
  const out = countUnfollowedMissedPbx([miss('824555', '1405/09/27'), miss('391940', '1405/09/28')], [], TODAY);
  assert.equal(out.length, 0);
});

test('تماس بی‌پاسخ قدیمی‌تر از ۷ روز کار امروز نیست؛ تازه می‌ماند', () => {
  const out = countUnfollowedMissedPbx(
    [miss('09120000001', '1405/05/06'), miss('09120000002', '1405/09/26')],
    [],
    TODAY
  );
  assert.deepEqual(out.map((c) => c.phone), ['09120000002']);
});

test('اگر بعدش پیگیری دستی ثبت شده باشد حذف می‌شود', () => {
  const manual = [{ phone: '09120000002', date: '1405/09/27', time: '12:00', result: 'پاسخ داد' }];
  const out = countUnfollowedMissedPbx([miss('09120000002', '1405/09/26')], manual, TODAY);
  assert.equal(out.length, 0);
});
