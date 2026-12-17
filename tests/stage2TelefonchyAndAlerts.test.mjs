import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  computeTelefonchySummary,
  buildTelefonchyChartSvg,
  renderTelefonchyTabHtml,
} from '../web/src/modules/crmTelefonchyTab.js';
import { computeAnalyticsSummary, computeAnalyticsPbxSummary } from '../web/src/modules/analytics.js';
import { QUEUE_GROUPS } from '../web/src/modules/crm.js';
import { DEFAULT_PBX_OPERATOR, pbxCallOperator, buildAllCustomerProfiles, buildDailyCallQueue, crmRepo } from '../web/src/core/crmEngine.js';
import { filterSearchItems } from '../web/src/ui/searchIndex.js';
import { toJalaliISO } from '../web/src/core/jalali.js';

const ROOT = process.cwd();

test('تب تلفنچی: محاسبه آمار ورودی پاسخ‌داده، بی‌پاسخ، خروجی، مجموع مدت، درصد پاسخ‌گویی و تفکیک اپراتور', () => {
  const sampleCalls = [
    { id: 'c1', phone: '989121111111', date: '1405/09/20', time: '10:00', direction: 'inbound', missed: false, durationSec: 90, via: 'telefonchy' },
    { id: 'c2', phone: '989122222222', date: '1405/09/20', time: '11:00', direction: 'inbound', missed: true, durationSec: 15, via: 'telefonchy', op: 'احمدی' },
    { id: 'c3', phone: '989123333333', date: '1405/09/21', time: '12:00', direction: 'outbound', missed: false, durationSec: 45, op: 'احمدی' },
    { id: 'c4', phone: '989124444444', date: '1405/09/21', time: '13:00', direction: 'inbound', missed: false, durationSec: 60 },
  ];

  assert.equal(pbxCallOperator(sampleCalls[0]), DEFAULT_PBX_OPERATOR);
  assert.equal(pbxCallOperator(sampleCalls[1]), 'احمدی');

  const summary = computeTelefonchySummary(sampleCalls);
  assert.equal(summary.total, 4);
  assert.equal(summary.inboundAnswered, 2);
  assert.equal(summary.missed, 1);
  assert.equal(summary.outbound, 1);
  assert.equal(summary.totalDurationSec, 210);
  assert.equal(summary.answerRatePct, 67);
  assert.equal(summary.byOperator.length, 2);

  const mansouri = summary.byOperator.find((o) => o.operator === DEFAULT_PBX_OPERATOR);
  const ahmadi = summary.byOperator.find((o) => o.operator === 'احمدی');
  assert.equal(mansouri.inboundAnswered, 2);
  assert.equal(mansouri.missed, 0);
  assert.equal(mansouri.answerRatePct, 100);
  assert.equal(ahmadi.missed, 1);
  assert.equal(ahmadi.outbound, 1);
  assert.equal(ahmadi.totalDurationSec, 60);

  const svgHtml = buildTelefonchyChartSvg(summary.dailyBuckets);
  assert.ok(svgHtml.includes('<svg'));
  assert.ok(!svgHtml.includes('style='), 'نمودار SVG نباید inline style داشته باشد (CSP)');

  const { html } = renderTelefonchyTabHtml(sampleCalls, {}, [], {}, { isAdmin: true });
  assert.ok(html.includes('ورودی پاسخ‌داده'));
  assert.ok(html.includes('بی‌پاسخ'));
  assert.ok(html.includes('خروجی'));
  assert.ok(html.includes('مجموع مدت'));
  assert.ok(html.includes('درصد پاسخ‌گویی'));
  assert.ok(html.includes('🎧 جزئیات و صدا'));
  assert.ok(html.includes('data-tf-detail="c1"'));
  assert.ok(html.includes('📞 ورودی تلفنچی'));
  assert.ok(!html.includes('style='), 'خروجی HTML تب تلفنچی نباید inline style داشته باشد');
});

test('آمار عمومی (analytics): تماس‌های pbxCalls در فروش منتسب و آمار تماس محاسبه می‌شوند', () => {
  const orders = [
    { id: 'o1', phone: '09121112233', date: '1405/09/21', amountToman: 5_000_000, ws: 'sent', shipStatus: 'shipped', archived: false },
    { id: 'o2', phone: '09129998877', date: '1405/09/21', amountToman: 2_000_000, ws: 'review', shipStatus: 'unshipped', archived: false },
  ];
  const pbxCalls = [
    { id: 'p1', phone: '989121112233', date: '1405/09/20', direction: 'inbound', missed: false, durationSec: 50, via: 'telefonchy' },
    { id: 'p2', phone: '989120001111', date: '1405/09/21', direction: 'inbound', missed: true, durationSec: 0, via: 'telefonchy' },
    { id: 'p3', phone: '989120002222', date: '1405/08/01', direction: 'outbound', missed: false, durationSec: 30 },
  ];

  const stats = computeAnalyticsSummary(orders, [], '1405/09/01', '1405/09/30', pbxCalls);
  const pbxSummary = computeAnalyticsPbxSummary(pbxCalls, '1405/09/01', '1405/09/30');
  assert.equal(stats.attributedCount, 1);
  assert.equal(stats.attributedRevenue, 5_000_000);
  assert.equal(pbxSummary.total, 2);
  assert.equal(pbxSummary.inboundAnswered, 1);
  assert.equal(pbxSummary.missed, 1);
  assert.equal(pbxSummary.outbound, 0);
  assert.equal(pbxSummary.answerRatePct, 50);
});

test('گروه‌بندی صف‌های CRM ۳ دسته دارد، telefonchy_in در گزینه‌ها جدا نیست ولی کلیدهای داخلی حفظ شده‌اند', () => {
  assert.deepEqual(
    QUEUE_GROUPS.map((g) => g.label),
    ['🔥 فوری', '🎂 مناسبتی', '💰 فروش']
  );
  const allBucketKeys = QUEUE_GROUPS.flatMap((g) => g.buckets.map((b) => b.key));
  assert.ok(!allBucketKeys.includes('telefonchy_in'), 'ورودی تلفنچی نباید دسته جدا در کشویی باشد');
  assert.ok(allBucketKeys.includes('pbx_missed'));
  assert.ok(allBucketKeys.includes('reminder'));
  assert.ok(allBucketKeys.includes('unshipped'));
  assert.ok(allBucketKeys.includes('birthday'));
  assert.ok(allBucketKeys.includes('lapsed'));
  assert.ok(allBucketKeys.includes('churn'));
  assert.ok(allBucketKeys.includes('retry'));

  // کلیدهای داخلی buildDailyCallQueue دست‌نخورده است
  const today = toJalaliISO();
  const snap = crmRepo.exportSnapshot();
  try {
    crmRepo.importSnapshot(
      {
        ...snap,
        pbxCalls: [
          { id: 'tf_k1', phone: '989121234567', date: today, time: '12:00:00', direction: 'inbound', missed: false, durationSec: 25, via: 'telefonchy' },
        ],
      },
      { merge: false }
    );
    const profiles = buildAllCustomerProfiles({
      settings: {},
      customers: [],
      calls: [],
      orders: [{ id: 'ord_k1', phone: '09121234567', customerName: 'تست', date: today, amount: 1, status: 'shipped', archived: false }],
    });
    const q = buildDailyCallQueue(profiles);
    assert.ok(Array.isArray(q.telefonchy_in) && q.telefonchy_in.length === 1);
    assert.ok(Array.isArray(q.pbx_missed));
  } finally {
    crmRepo.importSnapshot(snap, { merge: false });
  }
});

test('نوار هشدار مهم (renderSectionAlertsHtml) در سفارش‌ها، ارسال و پست، مشتری‌ها و بسته‌بندی و جستجو تب تلفنچی فعال است', () => {
  const sections = ['orders.js', 'parcels.js', 'customers.js', 'packing.js'];
  for (const fname of sections) {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/modules', fname), 'utf8');
    assert.ok(src.includes('renderSectionAlertsHtml'), `${fname} باید از renderSectionAlertsHtml استفاده کند`);
  }

  const hits = filterSearchItems('تلفنچی', { isAdmin: false, permissions: ['crm.view'] });
  const tfEntry = hits.find((x) => x.id === 'crm-telefonchy');
  assert.ok(tfEntry, 'جستجوی «تلفنچی» باید به تب تلفنچی CRM لینک دهد');
  assert.equal(tfEntry.action?.type, 'crmTab');
  assert.equal(tfEntry.action?.tab, 'telefonchy');
});

test('حجم گراف استارتاپ جاوااسکریپت از app.js همچنان زیر ۱۸۵KB مانده است', () => {
  const visited = new Set();
  const queue = [path.join(ROOT, 'web/src/app.js')];
  let totalBytes = 0;

  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const code = fs.readFileSync(file, 'utf8');
    totalBytes += Buffer.byteLength(code, 'utf8');
    const staticImports = code.matchAll(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm);
    for (const m of staticImports) {
      const target = path.resolve(path.dirname(file), m[1]);
      queue.push(target);
    }
  }

  assert.ok(
    totalBytes < 185_000,
    `حجم جاوااسکریپت شروع (${Math.round(totalBytes / 1024)}KB) از سقف ۱۸۵KB بیشتر شده است`
  );
});
