import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Mock localStorage/window minimally before importing modules that touch sessionStore
const lsStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => { lsStore.set(k, String(v)); },
  removeItem: (k) => { lsStore.delete(k); },
  clear: () => { lsStore.clear(); },
};

const { sessionStore } = await import('../web/src/core/security.js');
const {
  isOrderSellerApproved,
  canSendOrderToAmadast,
  getAmadastStatusView,
  formatAmadastTrackingNotification,
  createAmadastClient,
} = await import('../web/src/services/amadastApi.js');
const {
  renderAmadastStatusHtml,
  renderAmadastSendButtonHtml,
} = await import('../web/src/ui/amadastUi.js');
const {
  getLinkOrderChannels,
  registerLinkOrderChannel,
} = await import('../web/src/modules/ordersLinkModal.js');
const { handleIncomingAmadastTrackingEvent } = await import('../web/src/ui/chatAlerts.js');

test('Amadast approval & send button visibility rules', () => {
  const approvedOrder = { id: 'o1', oc: 105, src: 'link', status: 'pending' };
  const approvedWfOrder = { id: 'o2', workflow: { stage: 'ready_to_pack' } };
  const withSellerOrder = { id: 'o3', workflow: { stage: 'with_seller' } };
  const holdOrder = { id: 'o4', workflow: { stage: 'on_hold_deposit' } };
  const cancelledOrder = { id: 'o5', src: 'link', status: 'cancelled' };
  const alreadySentOrder = { id: 'o6', src: 'link', amadast: { id: 'AM-12', status: 'sent' } };

  assert.equal(isOrderSellerApproved(approvedOrder), true);
  assert.equal(isOrderSellerApproved(approvedWfOrder), true);
  assert.equal(isOrderSellerApproved(withSellerOrder), false);
  assert.equal(isOrderSellerApproved(holdOrder), false);
  assert.equal(isOrderSellerApproved(cancelledOrder), false);

  assert.equal(canSendOrderToAmadast(approvedOrder, true), true);
  assert.equal(canSendOrderToAmadast(approvedOrder, false), false);
  assert.equal(canSendOrderToAmadast(alreadySentOrder, true), false);
  assert.equal(canSendOrderToAmadast(withSellerOrder, true), false);
  assert.equal(canSendOrderToAmadast(holdOrder, true), false);

  assert.match(renderAmadastSendButtonHtml(approvedOrder, true), /ارسال به آمادست/);
  assert.equal(renderAmadastSendButtonHtml(approvedOrder, false), '');
  assert.equal(renderAmadastSendButtonHtml(alreadySentOrder, true), '');
});

test('Amadast status rendering covers sent, tracked, invalid, and error', () => {
  const sentView = getAmadastStatusView({ id: 'AM-1', status: 'sent', sentAt: 1700000000000 });
  assert.equal(sentView.label, 'ارسال‌شده');
  assert.match(renderAmadastStatusHtml({ id: 'AM-1', status: 'sent' }), /ارسال‌شده/);

  const trackedHtml = renderAmadastStatusHtml({
    id: 'AM-2',
    status: 'tracked',
    courierTrackingCode: '123456789012345678901234',
    courierName: 'پست پیشتاز',
  });
  assert.match(trackedHtml, /کد رهگیری ثبت شد/);
  assert.match(trackedHtml, /123456789012345678901234/);
  assert.match(trackedHtml, /پست پیشتاز/);

  const invalidHtml = renderAmadastStatusHtml({
    status: 'invalid',
    errors: ['کد پستی نامعتبر است', 'شماره تماس گیرنده ناقص است'],
  });
  assert.match(invalidHtml, /اطلاعات ناقص است/);
  assert.match(invalidHtml, /کد پستی نامعتبر است/);
  assert.match(invalidHtml, /شماره تماس گیرنده ناقص است/);

  const errHtml = renderAmadastStatusHtml({ status: 'error', error: 'پاسخ نامعتبر از سرویس آمادست' });
  assert.match(errHtml, /خطا در ارسال به آمادست/);
  assert.match(errHtml, /پاسخ نامعتبر از سرویس آمادست/);
});

test('Amadast mock client sends Authorization header and stores zero tokens in localStorage', async () => {
  lsStore.clear();
  const fakeToken = 'mem-only-token-xyz-123';
  const origGetToken = sessionStore.getToken;
  sessionStore.getToken = () => fakeToken;

  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/amadast/status')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, configured: true }) };
    }
    if (url.endsWith('/amadast/orders/ord_ok/send')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          amadast: { id: 'AM-99', sentAt: 1700000000000, status: 'sent', errors: [] },
        }),
      };
    }
    if (url.endsWith('/amadast/orders/ord_bad/send')) {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          ok: false,
          error: 'اطلاعات ارسال ناقص است',
          errors: ['آدرس گیرنده کوتاه است', 'کد پستی الزامی است'],
        }),
      };
    }
    if (url.endsWith('/amadast/sync')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, updated: 3, checked: 7 }) };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };

  try {
    const client = createAmadastClient({
      fetchFn: mockFetch,
      getBaseUrl: () => 'https://example.test/api/v1',
    });

    const st = await client.getStatus();
    assert.deepEqual(st, { ok: true, configured: true });

    const okSend = await client.sendOrder('ord_ok');
    assert.equal(okSend.ok, true);
    assert.equal(okSend.amadast.id, 'AM-99');

    const badSend = await client.sendOrder('ord_bad');
    assert.equal(badSend.ok, false);
    assert.deepEqual(badSend.errors, ['آدرس گیرنده کوتاه است', 'کد پستی الزامی است']);

    const syncRes = await client.syncTracking();
    assert.deepEqual(syncRes, { ok: true, updated: 3, checked: 7, error: '' });

    assert.equal(calls.length, 4);
    for (const c of calls) {
      assert.equal(c.opts.headers.Authorization, `Bearer ${fakeToken}`);
    }
    // No token or key persisted in localStorage
    const allLs = JSON.stringify(Array.from(lsStore.entries()));
    assert.equal(allLs.includes(fakeToken), false);
    assert.equal(/amadast.*token|amadast.*key/i.test(allLs), false);
  } finally {
    sessionStore.getToken = origGetToken;
  }
});

test('Link Orders channel registry includes Amadast and supports future extensions', () => {
  const initialKeys = getLinkOrderChannels().map((c) => c.key);
  assert.ok(initialKeys.includes('link'));
  assert.ok(initialKeys.includes('amadast'));

  assert.equal(registerLinkOrderChannel({ key: 'amadast', label: 'تکراری' }), false);
  assert.equal(registerLinkOrderChannel({ key: 'digikala_test', label: 'دیجی‌کالا' }), true);
  assert.ok(getLinkOrderChannels().some((c) => c.key === 'digikala_test' && c.label === 'دیجی‌کالا'));
});

test('Live amadast_tracking event produces exact Persian notification and deduplicates', () => {
  assert.equal(
    formatAmadastTrackingNotification({ kind: 'amadast_tracking', oc: 142 }),
    'کد رهگیری سفارش ۱۴۲ ثبت شد'
  );
  assert.equal(
    formatAmadastTrackingNotification({ kind: 'amadast_tracking', orderId: 'ORD-7' }),
    'کد رهگیری سفارش ORD-7 ثبت شد'
  );

  const toasts = [];
  const deps = { showToast: (msg, tone) => toasts.push({ msg, tone }) };
  const ev = { id: 'ev_am_1', kind: 'amadast_tracking', orderId: 'o_9', oc: 255, courierTrackingCode: '999888777' };
  assert.equal(handleIncomingAmadastTrackingEvent(ev, deps), true);
  assert.equal(handleIncomingAmadastTrackingEvent(ev, deps), false);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].msg, 'کد رهگیری سفارش ۲۵۵ ثبت شد');
});

test('Amadast CSS uses theme tokens only and static startup JS stays under 185,000 bytes', () => {
  const css = fs.readFileSync('web/styles/components.css', 'utf8');
  const start = css.indexOf('.lo-channel-bar');
  assert.ok(start > -1, 'Amadast CSS block missing');
  const end = css.indexOf('.acc-pdf-ranges', start);
  const block = css.slice(start, end > start ? end : undefined);
  assert.equal(/#fff\b|#ffffff\b|\bwhite\b/i.test(block), false, 'Hardcoded white found in Amadast CSS');

  // Static ES import graph bytes starting from web/src/app.js
  const visited = new Set();
  const stack = [path.resolve('web/src/app.js')];
  let totalBytes = 0;
  const staticImportRe = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  while (stack.length) {
    const file = stack.pop();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const code = fs.readFileSync(file, 'utf8');
    totalBytes += Buffer.byteLength(code, 'utf8');
    let m;
    staticImportRe.lastIndex = 0;
    while ((m = staticImportRe.exec(code))) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      stack.push(path.resolve(path.dirname(file), spec));
    }
  }
  assert.ok(totalBytes < 185_000, `Startup JS budget exceeded: ${totalBytes} >= 185000`);
});
