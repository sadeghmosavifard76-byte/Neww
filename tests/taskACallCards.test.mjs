import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveCallTargetInfo } from '../web/src/core/callTarget.js';
import { renderOperatorCardHtml } from '../web/src/ui/operatorCard.js';
import { crmRepo, buildUnifiedContactQueue } from '../web/src/core/crmEngine.js';

test('TASK A: resolveCallTargetInfo اپراتور شناخته‌شده و نامشخص را بدون فالبک گمراه‌کننده برمی‌گرداند', () => {
  assert.deepEqual(resolveCallTargetInfo({ op: 'احمدی', extPhone: '102' }), {
    operator: 'احمدی',
    ext: '102',
    known: true,
    label: 'به: احمدی (داخلی 102)',
  });

  assert.equal(resolveCallTargetInfo({ operator: 'سارا', ext: '105' }).label, 'به: سارا (داخلی 105)');
  assert.equal(resolveCallTargetInfo({ extPhone: '103', extName: '103' }).label, 'به: داخلی 103');
  assert.equal(resolveCallTargetInfo({ extName: 'داخلی ۱۰۲ (فروش)' }).label, 'به: داخلی ۱۰۲ (فروش)');

  for (const bad of [{}, null, { operator: 'خط فروش' }, { operator: 'اپراتور' }, { extName: 'نامشخص' }]) {
    const info = resolveCallTargetInfo(bad);
    assert.equal(info.known, false);
    assert.equal(info.label, 'داخلی نامشخص');
  }
});

test('TASK A: کارت تماس برای مشتری ناشناس، شماره خالی و نقش ماسک‌شده درست رندر می‌شود', () => {
  // مشتری ناشناس با اپراتور شناخته‌شده
  const unknownHtml = renderOperatorCardHtml({
    phone: '989121112233',
    name: 'شماره ناشناس',
    reasonKeys: ['pbx_missed'],
    primaryReason: { key: 'pbx_missed', label: '📵 تماس از دست رفته', tone: 'bad', text: 'بی‌پاسخ' },
    callTarget: resolveCallTargetInfo({ op: 'احمدی', extPhone: '102' }),
    profile: null,
  });
  assert.match(unknownHtml, /ناشناس/);
  assert.match(unknownHtml, /dir="ltr"/);
  assert.match(unknownHtml, /09121112233/);
  assert.match(unknownHtml, /به: احمدی \(داخلی 102\)/);
  assert.match(unknownHtml, /ثبت مشتری/);

  // شماره خالی + اپراتور نامشخص
  const emptyPhoneHtml = renderOperatorCardHtml({
    phone: '',
    name: '',
    reasonKeys: ['pbx_missed'],
    primaryReason: { key: 'pbx_missed', label: '📵 تماس از دست رفته', tone: 'bad', text: 'بی‌پاسخ' },
    callTarget: resolveCallTargetInfo({}),
    profile: null,
  });
  assert.match(emptyPhoneHtml, /شماره دریافت نشد/);
  assert.match(emptyPhoneHtml, /داخلی نامشخص/);
  assert.doesNotMatch(emptyPhoneHtml, /href="tel:/);
  assert.doesNotMatch(emptyPhoneHtml, /data-op-add-customer=/);

  // نقش ماسک‌شده: مقدار سرور بدون بازسازی نمایش داده می‌شود
  const maskedHtml = renderOperatorCardHtml({
    phone: '***',
    displayPhone: '***',
    name: 'ناشناس',
    reasonKeys: ['telefonchy_in'],
    primaryReason: { key: 'telefonchy_in', label: '📞 ورودی از تلفنچی', tone: 'info', text: 'ورودی' },
    callTarget: resolveCallTargetInfo({ op: 'سارا', ext: '104' }),
    profile: null,
  });
  assert.match(maskedHtml, /\*\*\*/);
  assert.match(maskedHtml, /به: سارا \(داخلی 104\)/);
  assert.doesNotMatch(maskedHtml, /href="tel:/);
  assert.doesNotMatch(maskedHtml, /data-op-add-customer=/);
});

test('TASK A: buildUnifiedContactQueue مقدار callTarget را از تماس‌های بی‌پاسخ به صف منتقل می‌کند', () => {
  const prevPbx = crmRepo.getData().pbxCalls;
  try {
    crmRepo.mutate((d) => {
      d.pbxCalls = [
        {
          id: 'pbx_test_op_1',
          phone: '989129998877',
          date: '1405/09/30',
          time: '11:20',
          direction: 'inbound',
          durationSec: 0,
          missed: true,
          op: 'رضایی',
          extPhone: '107',
          via: 'telefonchy',
        },
      ];
    });
    const q = buildUnifiedContactQueue([], {}, { todayIso: '1405/09/30' });
    const row = q.items.find((it) => it.phone === '989129998877');
    assert.ok(row);
    assert.equal(row.callTarget?.label, 'به: رضایی (داخلی 107)');
  } finally {
    crmRepo.mutate((d) => {
      d.pbxCalls = prevPbx;
    });
  }
});
