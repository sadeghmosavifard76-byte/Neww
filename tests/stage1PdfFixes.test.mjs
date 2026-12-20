import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveUserDisplayName } from '../web/src/core/security.js';
import { buildStackedCallSvg, renderCallAnalyticsDashboardHtml } from '../web/src/core/crmAnalytics.js';

test('#3 resolveUserDisplayName prefers session user name over stale operatorName', () => {
  const staleState = { settings: { operatorName: 'مسئول بسته‌بندی' } };
  assert.equal(resolveUserDisplayName(staleState, { name: 'امیر مدیر', email: 'admin@emperor.local' }), 'امیر مدیر');
});

test('#3 resolveUserDisplayName falls back to email when session user name is empty', () => {
  const staleState = { settings: { operatorName: 'مسئول بسته‌بندی' } };
  assert.equal(resolveUserDisplayName(staleState, { name: '   ', email: 'admin@emperor.local' }), 'admin@emperor.local');
});

test('#3 resolveUserDisplayName falls back to local operatorName only when unauthenticated', () => {
  const localState = { settings: { operatorName: 'بهار' } };
  assert.equal(resolveUserDisplayName(localState, null), 'بهار');
  assert.equal(resolveUserDisplayName({ settings: {} }, null), 'کاربر');
});

test('#3 app.js, mobileMoreSheet.js, teamChat.js, today.js, operatorCard.js use resolveUserDisplayName', () => {
  const files = [
    'web/src/app.js',
    'web/src/ui/mobileMoreSheet.js',
    'web/src/modules/teamChat.js',
    'web/src/modules/today.js',
    'web/src/ui/operatorCard.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(src.includes('resolveUserDisplayName'), `${f} must use resolveUserDisplayName`);
  }
  const appSrc = fs.readFileSync('web/src/app.js', 'utf8');
  assert.ok(appSrc.includes('await loginMod.requireLogin();\n            syncOperatorIdentity();'));
});

test('#6 weekday call chart SVG fits inside 360px with all 7 days and no fixed wide width', () => {
  const days = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'].map((label, i) => ({
    key: String(i),
    label,
    total: 10 + i,
    answered: 5,
    missed: 3,
    outbound: 2 + i,
  }));
  const html = buildStackedCallSvg(days, { chartKind: 'weekday' });
  assert.ok(html.includes('svg-chart-scroll is-fit'));
  assert.ok(html.includes('svg-call-chart-fit'));
  assert.ok(html.includes('width="100%"'));
  const m = html.match(/viewBox="0 0 (\d+)/);
  assert.ok(m, 'viewBox must exist');
  assert.ok(Number(m[1]) <= 360, `weekday SVG viewBox width ${m[1]} should fit inside 360px`);
  for (const d of days) {
    assert.ok(html.includes(d.label), `missing day label ${d.label}`);
  }
});

test('#6 missed calls dashboard renders mobile stacked cards with callback and profile actions', () => {
  const html = renderCallAnalyticsDashboardHtml({
    rangeState: { preset: '30d', from: '', to: '' },
    hourly: { buckets: [], unknown: { total: 0 } },
    weekday: { buckets: [], unknown: { total: 0 } },
    missedReport: {
      missedTotal: 1,
      inboundAnswered: 4,
      inboundTotal: 5,
      calledBackCount: 0,
      answerRatePct: 80,
      rows: [
        {
          customerName: 'مشتری آزمایشی',
          displayPhone: '09123456789',
          phone: '09123456789',
          date: '1405/09/28',
          time: '12:30',
          missedCountForPhone: 2,
          calledBack: false,
        },
      ],
    },
    operatorStats: [],
    impact: {
      calledPhonesCount: 0,
      conversionRatePct: 0,
      convertedPhonesCount: 0,
      attributedSales: 0,
      attributedOrderCount: 0,
      histogram: [],
    },
    totalFiltered: 1,
    mode: 'full',
  });
  assert.ok(html.includes('ca-missed-cards'));
  assert.ok(html.includes('ca-missed-card'));
  assert.ok(html.includes('ca-missed-table'));
  assert.ok(html.includes('data-ca-callback="09123456789"'));
  assert.ok(html.includes('data-open-profile="09123456789"'));
  assert.ok(html.includes('ثبت تماس مجدد'));
});

test('#9 crm.js hides empty bulk details bar and uses collapsible wrapped filter panel', () => {
  const src = fs.readFileSync('web/src/modules/crm.js', 'utf8');
  assert.ok(src.includes('hasExpandableCards'));
  assert.ok(src.includes("hasExpandableCards ? renderBulkDetailsBarHtml('crm-cards'"));
  assert.ok(src.includes('crm-filter-panel'));
  assert.ok(src.includes('crm-filter-grid'));
  assert.ok(src.includes('crm-active-filter-bar'));
  assert.ok(!src.includes('crm-cards-search"\n        placeholder="جست‌وجوی نام، شماره، شهر، یادداشت"\n        value="${esc(crmUi.cardQuery)}"\n      />\n\n      <div class="scroll-fade-wrap">'));
});

test('#12 orders.js uses true compact row for mobile list view mode and lazy-appended slices', () => {
  const src = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  assert.ok(src.includes('export function renderOrderCompactRow('));
  assert.ok(src.includes('ord-compact-row'));
  assert.ok(src.includes('ord-compact-list'));
  assert.ok(src.includes('const mobileRowsHtml = list\n    .map((o) => renderOrderCompactRow(o, { getPayForOrder }))'));
  assert.ok(src.includes("area.querySelector('.u-list-mobile-cards')?.insertAdjacentHTML('beforeend', compactRowsHtml)"));
});

test('Stage 1 CSS rules avoid inline styles and cover mobile 360px rules', () => {
  const css = fs.readFileSync('web/styles/components.css', 'utf8');
  assert.ok(css.includes('.svg-call-chart-fit'));
  assert.ok(css.includes('.ca-missed-cards'));
  assert.ok(css.includes('.crm-filter-panel'));
  assert.ok(css.includes('.ord-compact-row'));
});
