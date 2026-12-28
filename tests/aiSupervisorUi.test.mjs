import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sessionStore } from '../web/src/core/security.js';
import {
  isOwnerOnline,
  parseOverview,
  parseFindingSummary,
  parseFindingDetail,
  parseGrants,
  parseInbox,
  parseUiAuditReport,
  parseSettings,
  parseSecrets,
  supervisorErrorMessage,
  fetchSupervisorBadge,
} from '../web/src/modules/aiSupervisorPanel.js';
import {
  reportUiEvent,
  trackAction,
  sanitizeTelemetryError,
  flushUiEvents,
  _getTelemetryQueueForTest,
  _resetTelemetryForTest,
} from '../web/src/services/uiTelemetry.js';
import { getSearchItemById, isSearchItemAllowed } from '../web/src/ui/searchIndex.js';
import { resolveSettingsGroupForCard } from '../web/src/modules/settingsHub.js';

const mkStore = (backendMode = 'rest') => ({
  getState: () => ({ settings: { backendMode, domesticBaseUrl: '/api/v1' } }),
});

test('aiSupervisor UI: visible strictly to authenticated owner without sid in online mode', () => {
  sessionStore.clear();
  assert.equal(isOwnerOnline(mkStore('rest')), false);

  sessionStore.set({ accessToken: 'tok1', user: { role: 'admin', email: 'owner@test.ir' }, expiresIn: 3600 });
  assert.equal(isOwnerOnline(mkStore('rest')), true);
  assert.equal(isOwnerOnline(mkStore('local')), false);

  const searchItem = getSearchItemById('settings-ai-supervisor');
  assert.ok(searchItem);
  assert.equal(isSearchItemAllowed(searchItem, { role: 'admin', isAdmin: true, permissions: ['*'] }), true);

  sessionStore.set({ accessToken: 'tok2', user: { role: 'admin', sid: 's1', email: 'sub@test.ir' }, expiresIn: 3600 });
  assert.equal(isOwnerOnline(mkStore('rest')), false);
  assert.equal(isSearchItemAllowed(searchItem, { role: 'admin', isAdmin: true, permissions: ['*'] }), false);

  for (const role of ['accountant', 'staff', 'packer', 'viewer']) {
    sessionStore.set({ accessToken: 'tok3', user: { role, email: `${role}@test.ir` }, expiresIn: 3600 });
    assert.equal(isOwnerOnline(mkStore('rest')), false);
  }
  sessionStore.clear();
  assert.equal(resolveSettingsGroupForCard('ai-supervisor'), 'admin');
});

test('aiSupervisor UI: defensive parsers handle empty, missing, and unknown fields', () => {
  const ov = parseOverview({ unexpected: 123 });
  assert.equal(ov.counts.bad, 0);
  assert.equal(ov.unread, 0);
  assert.equal(ov.lastRun, null);
  assert.equal(ov.settings.enabled, true);

  const f = parseFindingSummary({ severity: 'weird', extra: true });
  assert.equal(f.severity, 'info');
  assert.equal(f.area, 'server');

  const det = parseFindingDetail({ finding: { id: 'a', items: [{ id: '1', label: 'x', fixable: 1 }] } });
  assert.equal(det.items.length, 1);
  assert.equal(det.items[0].fixable, true);

  assert.deepEqual(parseGrants({}), []);
  assert.deepEqual(parseInbox({}), { unread: 0, unreadByCategory: {}, items: [] });
  assert.equal(parseSettings({ dailyHour: 9 }).dailyHour, 9);

  const sc = parseSecrets({ secrets: { geminiKey: { set: true, hint: '••••1234', rawValue: 'LEAK' } } });
  assert.equal(sc.geminiKey.set, true);
  assert.equal(sc.geminiKey.hint, '••••1234');
  assert.ok(!JSON.stringify(sc).includes('LEAK'));
});

test('aiSupervisor UI: error messages cover 403/404/409/429 accurately', () => {
  assert.match(supervisorErrorMessage(403), /مالک/);
  assert.equal(supervisorErrorMessage(403, 'دسترسی رد شد.'), 'دسترسی رد شد.');
  assert.match(supervisorErrorMessage(404), /پیدا نشد/);
  assert.match(supervisorErrorMessage(409, '', 'run'), /در حال انجام/);
  assert.match(supervisorErrorMessage(409, '', 'undo'), /۲۴ ساعت/);
  assert.match(supervisorErrorMessage(429, '', 'run'), /کمی بعد/);
  assert.match(supervisorErrorMessage(429, 'صبر کنید.'), /صبر کنید/);
});

test('aiSupervisor UI: panel never persists secrets, uses CSP-safe markup, and has single-item confirm only', () => {
  const src = fs.readFileSync(new URL('../web/src/modules/aiSupervisorPanel.js', import.meta.url), 'utf8');
  assert.ok(!/localStorage|sessionStorage|console\.log/.test(src));
  assert.ok(!/style\s*=/.test(src));
  assert.ok(src.includes('autocomplete="off"'));
  assert.ok(src.includes('type="password"'));
  assert.ok(src.includes('فقط همین یک مورد'));
  assert.ok(src.includes('فقط یک‌بار نمایش داده می‌شود'));
  assert.ok(!src.includes('اصلاح همه'));
  assert.ok(!src.includes('خاموش = هیچ داده‌ای به هوش مصنوعی بیرونی نمی‌رود') === false);
});

test('aiSupervisor UI: fetchSupervisorBadge refuses non-owner and parses valid overview', async () => {
  sessionStore.clear();
  assert.deepEqual(await fetchSupervisorBadge(mkStore('rest')), { ok: false, unread: 0, bad: 0 });

  sessionStore.set({ accessToken: 'tok_owner', user: { role: 'admin', email: 'o@t.ir' }, expiresIn: 3600 });
  const r = await fetchSupervisorBadge(mkStore('rest'), async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, unread: 3, counts: { bad: 2, warn: 1, info: 0 } }),
  }));
  assert.deepEqual(r, { ok: true, unread: 3, bad: 2 });
  sessionStore.clear();
});

test('uiTelemetry: enforces static Persian allowlist, sanitizes errors, preserves trackAction behavior, and batches max 50', async () => {
  _resetTelemetryForTest(mkStore('rest'));
  sessionStore.set({ accessToken: 'tok_u', user: { role: 'staff', email: 's@t.ir' }, expiresIn: 3600 });

  assert.equal(reportUiEvent({ view: 'نام مشتری علی', action: 'ذخیره سفارش' }), false);
  assert.equal(reportUiEvent({ view: 'سفارش‌ها', action: 'متن آزاد' }), false);
  assert.equal(reportUiEvent({ view: 'سفارش‌ها', action: 'ذخیره سفارش', ok: true, ms: 45 }), true);

  const sanitized = sanitizeTelemetryError('fail 09123456789 a@b.com https://evil.test/x ' + 'z'.repeat(200));
  assert.ok(!sanitized.includes('09123456789'));
  assert.ok(!sanitized.includes('a@b.com'));
  assert.ok(!sanitized.includes('evil.test'));
  assert.ok(sanitized.length <= 120);

  const syncVal = trackAction('سفارش‌ها', 'ویرایش سفارش', () => 42);
  assert.equal(syncVal, 42);
  assert.throws(() => trackAction('سفارش‌ها', 'لغو سفارش', () => { throw new Error('boom'); }), /boom/);
  const asyncVal = await trackAction('مشتریان', 'ثبت مشتری', async () => 'ok');
  assert.equal(asyncVal, 'ok');
  await assert.rejects(() => trackAction('CRM', 'ثبت تماس', async () => { throw new Error('net'); }), /net/);

  for (let i = 0; i < 65; i += 1) {
    reportUiEvent({ view: 'حسابداری', action: 'ثبت سند حسابداری', ok: true, ms: 1 });
  }
  const sent = [];
  const count = await flushUiEvents({
    fetchImpl: async (_url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true };
    },
  });
  assert.equal(count, 50);
  assert.equal(sent[0].events.length, 50);
  assert.ok(_getTelemetryQueueForTest().length > 0);
  sessionStore.clear();
});

test('tools.js keeps supervisor role id separate from ai-supervisor panel card', () => {
  const tools = fs.readFileSync(new URL('../web/src/modules/tools.js', import.meta.url), 'utf8');
  assert.ok(tools.includes("id: 'supervisor'"));
  assert.ok(tools.includes('data-tool-card="ai-supervisor"'));
  assert.ok(tools.includes("import('./aiSupervisorPanel.js')"));
});


test('AI Supervisor UI: UI audit parser bounds report fields and exposes status counters', () => {
  const parsed = parseUiAuditReport({
    report: {
      id: 'uiqa-123', receivedAt: 123456, baseOrigin: 'https://emperor-test.weblines.ir',
      summary: { pages: 9, buttons: 42, links: 18, failed: 2, skipped: 7 },
      elements: [{ id: 'b1', type: 'button', route: '/orders', label: 'ثبت آزمایشی', status: 'skipped', reason: 'mutation' }],
      findings: [{ severity: 'bad', title: 'Broken route', detail: '404', route: '/orders' }],
    },
  });
  assert.equal(parsed.id, 'uiqa-123');
  assert.equal(parsed.summary.buttons, 42);
  assert.equal(parsed.elements[0].status, 'skipped');
  assert.equal(parsed.findings[0].severity, 'bad');
  assert.equal(parseUiAuditReport({ report: null }), null);
});

test('AI Supervisor UI: browser QA tab and full-screen affordance are wired without inline scripts', () => {
  const source = fs.readFileSync(new URL('../web/src/modules/aiSupervisorPanel.js', import.meta.url), 'utf8');
  assert.ok(source.includes("['ui-audit', 'تست جامع']"));
  assert.match(source, /aisup-fullscreen-toggle/);
  assert.match(source, /aisup-ui-audit-refresh/);
  assert.ok(source.includes('/ui-audit/latest'));
  assert.match(source, /تغییردهنده فقط در سناریوهای مستقل/);
});
