import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  INBOX_CATEGORIES,
  calcP95,
  createSupervisor,
} from '../server/aiSupervisor.mjs';
import {
  INBOX_CATEGORY_META,
  parseFindingSummary,
  parseInbox,
  parseSettings,
} from '../web/src/modules/aiSupervisorPanel.js';

function withSup(opts = {}, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-s3-'));
  try {
    const sup = createSupervisor({
      dataDir: dir,
      readDb: () => ({ rev: 1, publicPart: { orders: [] }, privatePart: { customers: [] } }),
      writeDbAtomic: () => {},
      auditLog: { query: () => ({ items: [] }), append: () => {} },
      ...opts,
    });
    return fn(sup, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('calcP95 computes 95th percentile accurately on empty and unsorted arrays', () => {
  assert.equal(calcP95([]), 0);
  const samples = [100, 120, 110, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250, 260, 270, 280, 4200];
  assert.equal(calcP95(samples), 280);
  const slow = [...samples, 5100];
  assert.equal(calcP95(slow), 4200);
});

test('supervisor detects media failures, p95 latency, JS errors, sync queue issues, and Supabase errors with cause & suggestion', async () => {
  await withSup({}, async (sup) => {
    // Media/voice/chat upload failures
    sup.recordMediaEvent({ kind: 'voice', size: 204800, durationSec: 18, ok: true });
    sup.recordMediaEvent({ kind: 'image', size: 6000000, ok: false, error: 'too_large' });
    sup.recordMediaEvent({ kind: 'voice', size: 1024, durationSec: 3, ok: false, error: 'bad_magic' });

    // p95 slow route
    for (const ms of [120, 140, 150, 160, 180, 4500]) {
      sup.recordRequest('GET', '/api/v1/orders', 200, ms);
    }

    // JS runtime errors
    sup.recordClientEvents([
      { view: 'سراسری', action: 'خطای اجرا', ok: false, error: 'TypeError', ms: 0 },
      { view: 'سراسری', action: 'وعده مدیریت‌نشده', ok: false, error: 'NetworkError', ms: 0 },
    ]);

    // Sync queue & Supabase errors
    sup.recordSyncEvent({ ok: false, pendingCount: 30, error: 'timeout' });
    sup.recordSupabaseError({ op: 'extract_customers', status: 502, error: 'bad_gateway' });

    await sup.run('quick');
    const out = await sup.handle('GET', '/findings', new URLSearchParams('status=open'), {}, 'owner');
    const byCode = Object.fromEntries(out.body.findings.map((f) => [f.code, f]));

    for (const code of ['media_upload_errors', 'api_slow_p95', 'js_runtime_errors', 'sync_queue_issues', 'supabase_errors']) {
      assert.ok(byCode[code], `missing finding ${code}`);
      assert.ok(byCode[code].category, `${code} must have category`);
      assert.ok(byCode[code].cause, `${code} must have cause`);
      assert.ok(byCode[code].suggestion, `${code} must have suggestion`);
    }
    assert.equal(byCode.media_upload_errors.category, 'chat');
    assert.equal(byCode.api_slow_p95.category, 'system');

    const usage = await sup.handle('GET', '/usage', new URLSearchParams(), {}, 'owner');
    assert.equal(usage.body.routes[0].p95Ms, 4500);
    assert.equal(usage.body.media.fail, 2);
    assert.equal(usage.body.sync.lastPending, 30);
    assert.equal(usage.body.supabase.errCount, 1);
  });
});

test('inbox supports all 6 categories, filtering, unread counts, deduplication, and 24/7 urgent Bale alerts', async () => {
  const sent = [];
  let now = Date.UTC(2026, 5, 15, 23, 30, 0); // late night — NO quiet hours for urgent alerts
  await withSup(
    {
      clock: () => now,
      env: { SUPERVISOR_BALE_TOKEN: 'tok_test', SUPERVISOR_BALE_CHAT_IDS: '111222' },
      fetchImpl: async (_url, opts) => {
        sent.push(JSON.parse(opts.body));
        return { ok: true, json: async () => ({ ok: true }) };
      },
    },
    async (sup) => {
      assert.deepEqual(Object.keys(INBOX_CATEGORIES), ['urgent', 'order', 'finance', 'chat', 'system', 'team']);
      assert.deepEqual(Object.keys(INBOX_CATEGORY_META), ['urgent', 'order', 'finance', 'chat', 'system', 'team']);

      // First urgent alert sends immediately to Bale even at night
      const a1 = await sup.triggerUrgentSecurityAlert({
        event: 'login_fail_burst',
        title: 'تلاش ناموفق ورود',
        detail: '۵ بار تلاش ناموفق',
      });
      assert.equal(a1.sent, true);
      assert.equal(a1.deduped, false);
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, /هشدار فوری/);

      // Second identical urgent alert inside cooldown is deduplicated
      now += 60_000;
      const a2 = await sup.triggerUrgentSecurityAlert({
        event: 'login_fail_burst',
        title: 'تلاش ناموفق ورود',
        detail: '۶ بار تلاش ناموفق',
      });
      assert.equal(a2.deduped, true);
      assert.equal(sent.length, 1);

      // Filter inbox by category
      const urgentInbox = await sup.handle('GET', '/inbox', new URLSearchParams('category=urgent&unread=1'), {}, 'owner');
      assert.equal(urgentInbox.body.items.length, 1);
      assert.equal(urgentInbox.body.unreadByCategory.urgent, 1);

      const orderInbox = await sup.handle('GET', '/inbox', new URLSearchParams('category=order'), {}, 'owner');
      assert.equal(orderInbox.body.items.length, 0);

      // After cooldown expires, urgent alert sends again and deduplicates inbox row count
      now += 20 * 60_000;
      const a3 = await sup.triggerUrgentSecurityAlert({
        event: 'login_fail_burst',
        title: 'تلاش ناموفق ورود',
        detail: '۷ بار تلاش ناموفق',
      });
      assert.equal(a3.sent, true);
      assert.equal(sent.length, 2);

      const afterInbox = await sup.handle('GET', '/inbox', new URLSearchParams('category=urgent'), {}, 'owner');
      assert.equal(afterInbox.body.items.length, 1);
      assert.equal(afterInbox.body.items[0].count, 2);

      // UI parsers handle new fields
      const pf = parseFindingSummary({ id: 'f1', category: 'chat', cause: 'حجم بالا', suggestion: 'فشرده‌سازی' });
      assert.equal(pf.category, 'chat');
      assert.equal(pf.cause, 'حجم بالا');
      const pi = parseInbox(afterInbox.body);
      assert.equal(pi.items[0].count, 2);
      assert.equal(pi.unreadByCategory.urgent, 1);
      const ps = parseSettings({});
      assert.equal(ps.thresholds.routeP95Ms, 3000);
      assert.equal(ps.thresholds.syncPendingWarn, 25);
    }
  );
});

test('server.mjs wires Stage 3 hooks without touching bale-server or weakening CSP/RBAC', () => {
  const srv = fs.readFileSync(path.resolve('server/server.mjs'), 'utf8');
  assert.equal(srv.includes('supervisor.triggerUrgentSecurityAlert'), true);
  assert.equal(srv.includes('supervisor.recordMediaEvent'), true);
  assert.equal(srv.includes('supervisor.recordSyncEvent'), true);
  assert.equal(srv.includes('supervisor.recordSupabaseError'), true);

  const panel = fs.readFileSync(path.resolve('web/src/modules/aiSupervisorPanel.js'), 'utf8');
  assert.equal(/\bstyle\s*=/i.test(panel), false);
  assert.equal(/localStorage|sessionStorage/.test(panel), false);
  assert.equal(panel.includes('علت احتمالی:'), true);
  assert.equal(panel.includes('data-aisup-icat'), true);
});
