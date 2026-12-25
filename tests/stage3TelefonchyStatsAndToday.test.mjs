import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTelefonchySummary, renderTelefonchyTabHtml } from '../web/src/modules/crmTelefonchyTab.js';
import { collectUnifiedCalls } from '../web/src/core/crmAnalytics.js';
import { computeTodayStats } from '../web/src/modules/today.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

test('آمار عمومی تماس‌ها برای pbxCalls نام اپراتور را با pbxCallOperator و منصوری هماهنگ می‌کند', () => {
  const unified = collectUnifiedCalls(
    { calls: [], orders: [] },
    {
      pbxCalls: [
        { id: 'p1', phone: '09120000001', date: '1405/09/20', time: '11:30', direction: 'inbound', missed: false, durationSec: 45 },
        { id: 'p2', phone: '09120000002', date: '1405/09/20', time: '12:00', direction: 'inbound', operator: 'سارا', missed: false, durationSec: 20 },
      ],
    }
  );
  assert.equal(unified.find((c) => c.id === 'p1')?.operator, 'منصوری');
  assert.equal(unified.find((c) => c.id === 'p2')?.operator, 'سارا');
});

test('تب تلفنچی: ساعت‌های شلوغ، بی‌پاسخ بدون پیگیری، شماره ناشناس و دکمه ثبت مشتری', () => {
  const pbxCalls = [
    { id: 'm1', phone: '09120000011', date: '1405/09/25', time: '14:10', direction: 'inbound', missed: true, durationSec: 0 },
    { id: 'm2', phone: '09120000022', date: '1405/09/25', time: '14:25', direction: 'inbound', missed: true, durationSec: 0 },
    { id: 'o1', phone: '09120000022', date: '1405/09/25', time: '15:00', direction: 'outbound', missed: false, durationSec: 50 },
    { id: 'u1', phone: '', date: '1405/09/25', time: '14:40', direction: 'inbound', missed: false, durationSec: 12 },
  ];
  const profiles = [{ phone: '989120000022', name: 'مشتری قدیمی', hasRealName: true, isBuyer: true, orders: [{ id: '1' }] }];

  const summary = computeTelefonchySummary(pbxCalls, { profiles, manualCalls: [] });
  assert.equal(summary.busyHours[0].hour, 14);
  assert.equal(summary.busyHours[0].total, 3);
  assert.equal(summary.unfollowedCount, 1);
  assert.equal(summary.unfollowedMissed[0].id, 'm1');

  const rendered = renderTelefonchyTabHtml(pbxCalls, { calls: [] }, profiles, {}, { isAdmin: true });
  assert.ok(rendered.html.includes('ساعت‌های شلوغ'));
  assert.ok(rendered.html.includes('بدون پیگیری'));
  assert.ok(rendered.html.includes('ناشناس'));
  assert.ok(rendered.html.includes('شماره دریافت نشد'));
  assert.ok(rendered.html.includes('data-tf-add-customer="989120000011"'));
  assert.ok(!rendered.html.includes('data-tf-add-customer="989120000022"'));

  // ثبت تماس پیگیری دستی باعث خارج شدن m1 از بی‌پاسخ بدون پیگیری می‌شود
  const afterManual = computeTelefonchySummary(pbxCalls, {
    profiles,
    manualCalls: [{ id: 'c1', phone: '09120000011', date: '1405/09/25', time: '16:00', direction: 'outbound', missed: false, result: 'پاسخ داده شد' }],
  });
  assert.equal(afterManual.unfollowedCount, 0);
});

test('صفحه امروز تماس‌های بی‌پاسخ بدون پیگیری تلفنچی را در آمار پیگیری حساب می‌کند', () => {
  const todayIso = toJalaliISO();
  const baseState = { rev: 1, updatedAt: 1, orders: [], calls: [], linkOrders: [], customers: [] };
  const crmData = {
    pbxCalls: [
      { id: 'x1', phone: '09120000033', date: todayIso, time: '10:00', direction: 'inbound', missed: true },
    ],
  };
  const s1 = computeTodayStats(baseState, null, crmData);
  assert.equal(s1.openFollowUpsCount, 1);
  assert.equal(s1.unfollowedPbxCount, 1);

  const s2 = computeTodayStats(
    { ...baseState, rev: 2, calls: [{ id: 'c2', phone: '09120000033', date: todayIso, time: '11:00', followUpDone: true, missed: false }] },
    null,
    crmData
  );
  assert.equal(s2.unfollowedPbxCount, 0);
  assert.equal(s2.openFollowUpsCount, 0);
});
