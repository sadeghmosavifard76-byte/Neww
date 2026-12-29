import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const lsStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => { lsStore.set(k, String(v)); },
  removeItem: (k) => { lsStore.delete(k); },
  clear: () => { lsStore.clear(); },
};

const { resolveReportRange, generateFinancialReportPdfBytes, buildAccountingPdfReportData } = await import('../web/src/modules/accountingPdfReport.js');
const {
  MISSING_AUDIT_WARNING,
  EVENTS_REPORT_SCHEMA,
  MAX_TIMELINE_PER_CATEGORY,
  MAX_HIGHLIGHTS,
  MAX_DETAILED_PDF_PAGES,
  buildEventsReportData,
  buildEventsReportJsonExport,
  buildStandaloneEventsReportHtml,
  generateEventsReportPdfBytes,
  fetchAdminAuditEvents,
  tehranDayBoundsFromJalali,
} = await import('../web/src/modules/accountingEventsReport.js');

async function loadPdfPageCount(bytes) {
  if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
  await import('../web/vendor/pdflib/pdf-lib.min.js');
  const doc = await globalThis.PDFLib.PDFDocument.load(bytes);
  return doc.getPageCount();
}

function makeRichDayFixture(dayIso = '1405/10/07') {
  const b = tehranDayBoundsFromJalali(dayIso);
  const at = (hourOffset, minOffset = 0) => b.startMs + hourOffset * 3_600_000 + minOffset * 60_000;

  // 15 finance events to test 12-line cap + overflow label
  const cashTxns = Array.from({ length: 15 }, (_, i) => ({
    id: `ct_${i}`,
    date: dayIso,
    createdAt: at(9, i * 2),
    direction: i % 2 === 0 ? 'in' : 'out',
    amount: (i + 1) * 500_000,
    status: 'confirmed',
    note: `تراکنش تست ${i + 1} <script>alert(9)</script>`,
    by: i < 8 ? 'زهرا' : 'مهدی',
  }));

  return {
    bounds: b,
    inputs: {
      orders: [
        { id: 'o1', oc: 101, date: dayIso, createdAt: at(10, 15), customerName: 'مشتری <img src=x onerror=alert(1)>', amount: 2_500_000, status: 'packing', seller: 'سارا' },
        { id: 'o2', oc: 102, date: dayIso, createdAt: at(11, 0), customerName: 'مشتری لغوشده', amount: 1_200_000, status: 'cancelled', seller: 'سارا', cancelledAt: at(12, 0), cancelReason: 'انصراف مشتری' },
        { id: 'o_before_midnight', oc: 99, date: '1405/10/06', createdAt: b.startMs - 1, customerName: 'قبل از نیمه‌شب تهران', amount: 800_000, status: 'pending', seller: 'سارا' },
        { id: 'o_after_midnight', oc: 103, date: '1405/10/08', createdAt: b.endMs + 1, customerName: 'بعد از نیمه‌شب تهران', amount: 900_000, status: 'pending', seller: 'سارا' },
      ],
      accData: {
        cashTxns,
        expenses: [
          { id: 'ex1', date: dayIso, createdAt: at(13, 0), category: 'ads', amount: 400_000, note: 'تبلیغ تست', by: 'زهرا' },
        ],
        cheques: [
          { id: 'ch1', dir: 'out', amount: 2_000_000, due: dayIso, createdAt: at(14, 0), status: 'pending', party: 'چرم تبریز' },
        ],
        settlements: [
          { id: 'st1', platformName: 'اسنپ‌پی', receivedDate: dayIso, createdAt: at(15, 0), netAmount: 3_000_000, status: 'confirmed' },
        ],
        journal: [
          { id: 'jn1', date: dayIso, createdAt: at(16, 0), desc: 'سند اصلاحی', amount: 150_000, by: 'زهرا' },
        ],
        payroll: {
          payslips: [
            { id: 'ps1', staffName: 'علی', ym: '1405/10', payDate: dayIso, paidAt: at(16, 30), paidAmount: 5_000_000, status: 'paid' },
          ],
        },
        periods: {
          '1405/09': { closedAt: at(18, 0), closedBy: 'مالک' },
        },
        supplierDispatches: [
          { id: 'dp1', date: dayIso, createdAt: at(14, 15), supplierName: 'کارگاه مرکزی', status: 'sent' },
        ],
      },
      crmData: {
        cx: {
          '989120001111': { name: 'مشتری جدید CRM', createdAt: at(10, 45), createdBy: 'بهار' },
        },
        calls: [
          { id: 'cl1', phone: '09120001111', date: dayIso, at: at(11, 20), direction: 'inbound', topic: 'پیگیری سفارش', result: 'پاسخ داده شد', extName: 'بهار' },
        ],
      },
      parcels: [
        { id: 'pr1', barcode: '123456789012345678901234', date: dayIso, createdAt: at(14, 30), customerName: 'مشتری ۱', carrier: 'پست پیشتاز' },
      ],
      auditLog: [
        { at: at(17, 0), by: 'مدیر', action: 'ویرایش تنظیمات قالب' },
      ],
      serverAuditItems: [
        { at: at(8, 30), event: 'login_ok', actor: 'owner@emperor.local', status: 'ok' },
        { at: at(8, 45), event: 'login_fail', actor: 'unknown@test', status: 'invalid_credentials', token: 'SECRET_TOKEN_XYZ' },
        { at: at(19, 0), event: 'financial_op', actor: 'owner@emperor.local', target: 'backup', status: 'ok', password: 'HIDDEN_PASSWORD' },
      ],
      serverAuditStatus: 'ok',
    },
  };
}

test('Tehran midnight boundary strictly includes 00:00:00.000..23:59:59.999 and excludes adjacent milliseconds', () => {
  const { inputs } = makeRichDayFixture('1405/10/07');
  const range = resolveReportRange('today', { todayIso: '1405/10/07' });
  const data = buildEventsReportData(range, { isAdmin: true, role: 'admin' }, inputs);

  const titles = data.events.map((e) => e.title);
  assert.equal(titles.some((t) => t.includes('#99')), false, 'Event 1ms before Tehran midnight must be excluded');
  assert.equal(titles.some((t) => t.includes('#103')), false, 'Event 1ms after Tehran midnight must be excluded');
  assert.equal(titles.some((t) => t.includes('#101')), true);

  // Sorted ascending by ts
  for (let i = 1; i < data.events.length; i += 1) {
    assert.ok(data.events[i].ts >= data.events[i - 1].ts, 'Events must be sorted ascending by ts');
  }
});

test('RBAC restricts accountant to orders and finance only and never calls /api/v1/admin/audit', async () => {
  const { inputs } = makeRichDayFixture('1405/10/07');
  const range = resolveReportRange('today', { todayIso: '1405/10/07' });

  const accData = buildEventsReportData(range, { isAdmin: false, role: 'accountant' }, inputs);
  assert.equal(accData.allowed, true);
  assert.deepEqual(accData.allowedCategories.map((c) => c.key).sort(), ['finance', 'orders']);
  assert.ok(accData.events.every((e) => e.category === 'orders' || e.category === 'finance'));
  assert.equal(accData.events.some((e) => e.source === 'server.audit'), false);

  // Verify fetchAdminAuditEvents short-circuits for accountant
  let called = false;
  const res = await fetchAdminAuditEvents(range, { isAdmin: false, role: 'accountant' }, {
    token: 'dummy',
    fetchImpl: async () => { called = true; throw new Error('must not call'); },
  });
  assert.equal(called, false);
  assert.equal(res.status, 'skipped_rbac');

  // Verify admin sees all 6 categories
  const adminData = buildEventsReportData(range, { isAdmin: true, role: 'admin' }, inputs);
  assert.equal(adminData.allowedCategories.length, 6);
  for (const cat of ['orders', 'finance', 'crm', 'shipping', 'team', 'security']) {
    assert.ok((adminData.categoryCounts[cat] || 0) >= 1, `Expected >=1 event in category ${cat}`);
  }
});

test('Timeline caps each category at 12 lines with overflow label and highlights cap at 8 items', () => {
  const { inputs } = makeRichDayFixture('1405/10/07');
  const range = resolveReportRange('today', { todayIso: '1405/10/07' });
  const data = buildEventsReportData(range, { isAdmin: true, role: 'admin' }, inputs);

  const finGroup = data.timelineByCategory.find((g) => g.category === 'finance');
  assert.ok(finGroup);
  assert.equal(finGroup.items.length, MAX_TIMELINE_PER_CATEGORY);
  assert.ok(finGroup.overflowCount > 0);
  assert.match(finGroup.overflowLabel, /^… و .+ مورد دیگر$/);

  assert.equal(data.highlights.length, MAX_HIGHLIGHTS);
  assert.ok(
    data.highlights.some((h) => h.title.includes('ورود ناموفق')),
    'Failed login must be prioritized in highlights'
  );
  assert.ok(data.actorSummary.length >= 2);
});

test('Missing server audit logs emit warning without fabricating records', () => {
  const { inputs } = makeRichDayFixture('1405/08/10');
  const range = resolveReportRange('today', { todayIso: '1405/08/10' });
  const data = buildEventsReportData(range, { isAdmin: true, role: 'admin' }, {
    ...inputs,
    serverAuditItems: [],
    serverAuditStatus: 'empty',
  });
  assert.equal(data.auditWarning, MISSING_AUDIT_WARNING);
  assert.equal(data.events.some((e) => e.source === 'server.audit'), false);
  const html = buildStandaloneEventsReportHtml(data);
  assert.ok(html.includes(MISSING_AUDIT_WARNING));
  assert.equal(html.includes('<script>alert(9)</script>'), false);
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
  assert.equal(/https?:\/\/|cdn\.|fonts\.googleapis/i.test(html), false);
});

test('Week/month reports include daily series, previous period comparison, and SHA-256 JSON without secrets', async () => {
  const { inputs } = makeRichDayFixture('1405/10/07');
  const weekRange = resolveReportRange('this_week', { todayIso: '1405/10/07' });
  const data = buildEventsReportData(weekRange, { isAdmin: true, role: 'admin' }, {
    ...inputs,
    detailed: true,
  });
  assert.equal(data.isSingleDay, false);
  assert.equal(data.dailySeries.length, 7);
  assert.ok(data.previousPeriod);
  assert.equal(data.previousPeriod.range.endIso, '1405/10/04');
  assert.ok(data.detailedDays.length > 0 && data.detailedDays.length <= MAX_DETAILED_PDF_PAGES);

  const jsonExport = await buildEventsReportJsonExport(data);
  assert.equal(jsonExport.schema, EVENTS_REPORT_SCHEMA);
  assert.ok(jsonExport.range.startIso === '1405/10/05');
  assert.ok(jsonExport.generatedAt);
  assert.match(jsonExport.sha256, /^[a-f0-9]{64}$/);
  const serialized = JSON.stringify(jsonExport);
  assert.equal(serialized.includes('SECRET_TOKEN_XYZ'), false);
  assert.equal(serialized.includes('HIDDEN_PASSWORD'), false);

  // Verify sha256 matches canonical payload without sha256 field
  const { sha256, ...withoutHash } = jsonExport;
  const expected = crypto.createHash('sha256').update(JSON.stringify(withoutHash)).digest('hex');
  assert.equal(sha256, expected);
});

test('Single-day events PDF has <= 2 pages via pdf-lib and financial/detailed PDFs are valid %PDF files', async () => {
  const { inputs } = makeRichDayFixture('1405/10/07');
  const dayRange = resolveReportRange('today', { todayIso: '1405/10/07' });
  const dayData = buildEventsReportData(dayRange, { isAdmin: true, role: 'admin' }, inputs);
  const dayPdf = await generateEventsReportPdfBytes(dayData);
  assert.equal(new TextDecoder().decode(dayPdf.slice(0, 5)), '%PDF-');
  const dayPages = await loadPdfPageCount(dayPdf);
  assert.ok(dayPages >= 1 && dayPages <= 2, `Expected 1..2 pages on single day, got ${dayPages}`);

  const monthRange = resolveReportRange('this_month', { todayIso: '1405/10/07' });
  const monthData = buildEventsReportData(monthRange, { isAdmin: true, role: 'admin' }, { ...inputs, detailed: true });
  const monthPdf = await generateEventsReportPdfBytes(monthData);
  assert.equal(new TextDecoder().decode(monthPdf.slice(0, 5)), '%PDF-');
  const monthPages = await loadPdfPageCount(monthPdf);
  assert.ok(monthPages >= 1 && monthPages <= MAX_DETAILED_PDF_PAGES, `Expected <=12 pages, got ${monthPages}`);

  const finData = buildAccountingPdfReportData({
    orders: inputs.orders,
    accData: inputs.accData,
    role: { isAdmin: true, role: 'admin' },
    range: dayRange,
  });
  const finPdf = await generateFinancialReportPdfBytes(finData);
  assert.equal(new TextDecoder().decode(finPdf.slice(0, 5)), '%PDF-');
  const finPages = await loadPdfPageCount(finPdf);
  assert.ok(finPages >= 1);

  // Version bump sanity check
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(pkg.version, '4.6.0');
});
