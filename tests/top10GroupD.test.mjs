/**
 * Tests for Top 10 Fixes — Group D (Bug 10):
 *  - DockerRestAdapter.push() must NOT clear dirtySections that were modified while
 *    the network PUT request was in flight.
 *  - Uses a slow fake fetch, mutates 'orders' mid-flight, asserts 'orders' remains dirty
 *    after push #1 resolves, and is sent in push #2.
 *  - Also verifies unaffected sections (e.g. 'customers') ARE cleared when only 'orders'
 *    is modified mid-flight, and failed pushes keep sections dirty.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

function installBrowserShims() {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    clear: () => mem.clear(),
  };
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:9999', protocol: 'http:', host: '127.0.0.1:9999' },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    getElementById() { return null; },
  };
  return mem;
}

test('Bug 10: push() preserves mid-flight dirty section changes via generation counter and clears unchanged sections', async () => {
  installBrowserShims();
  const { sessionStore } = await import('../web/src/core/security.js');
  const { store } = await import('../web/src/core/store.js');
  const { DockerRestAdapter } = await import('../web/src/services/backendAdapter.js');

  const apiBase = 'http://127.0.0.1:9999/api/v1';
  sessionStore.set({
    token: 'fake-token-bug10',
    user: { id: 'u1', email: 'admin@test.local', role: 'admin', name: 'مدیر' },
    expiresAt: Date.now() + 3600_000,
  });
  localStorage.setItem(`emperor_sync_rev:${apiBase}`, '1');
  localStorage.setItem(`emperor_sync_ts:${apiBase}`, '1000');

  const adapter = new DockerRestAdapter(apiBase);

  // Seed initial state and mark both 'orders' and 'customers' dirty
  store.replaceAll({
    orders: [{ id: 'ord_b10', code: 1001, customerName: 'ویرایش اول', amount: 100000, updatedAt: 1100 }],
    customers: [{ id: 'cus_b10', code: 1001, name: 'مشتری ثابت', updatedAt: 1100 }],
  }, 'seed bug 10');
  store.clearDirtySections();
  store.markDirtySections(['orders', 'customers']);

  const capturedPuts = [];
  let releasePut1 = null;
  const put1Started = new Promise((resolve) => {
    globalThis.fetch = async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      capturedPuts.push({ url: String(url), method: opts.method || 'GET', body });

      if (capturedPuts.length === 1) {
        resolve();
        await new Promise((res) => { releasePut1 = res; });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            rev: 2,
            updatedAt: 1500,
            customerSync: { acceptedIds: ['cus_b10'], conflictedIds: [], rejectedIds: [], acceptedCount: 1, conflictedCount: 0, rejectedCount: 0 },
          }),
        };
      }
      if (capturedPuts.length === 2) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, rev: 3, updatedAt: 2500 }),
        };
      }
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ error: 'simulated server failure' }),
      };
    };
  });

  // Start slow push #1
  const push1Promise = adapter.push(1);
  await put1Started;

  // Mutate ONLY 'orders' while push #1 is still in flight
  store.update((s) => {
    s.orders[0].customerName = 'ویرایش حین ارسال';
    s.orders[0].updatedAt = 2000;
  }, 'mid-flight order edit', ['orders']);

  // Finish slow push #1
  releasePut1();
  const res1 = await push1Promise;
  assert.equal(res1.ok, true);
  assert.equal(capturedPuts[0].body.publicPart.orders[0].customerName, 'ویرایش اول');

  // After push #1: 'orders' MUST remain dirty because it changed mid-flight; 'customers' must be cleared
  const dirtyAfter1 = store.getDirtySections();
  assert.equal(dirtyAfter1.includes('orders'), true, `Expected 'orders' to stay dirty after mid-flight edit, got ${JSON.stringify(dirtyAfter1)}`);
  assert.equal(dirtyAfter1.includes('customers'), false, `Expected untouched 'customers' to be cleared, got ${JSON.stringify(dirtyAfter1)}`);

  // Push #2 MUST send the mid-flight edit
  const res2 = await adapter.push(1);
  assert.equal(res2.ok, true);
  assert.equal(capturedPuts.length, 2);
  assert.equal(capturedPuts[1].body.publicPart.orders[0].customerName, 'ویرایش حین ارسال');

  // After push #2 with no mid-flight edits, 'orders' must be cleared
  const dirtyAfter2 = store.getDirtySections();
  assert.equal(dirtyAfter2.includes('orders'), false, `Expected 'orders' to be cleared after clean push #2, got ${JSON.stringify(dirtyAfter2)}`);

  // Failed push #3 must keep modified section dirty
  store.update((s) => {
    s.orders[0].customerName = 'ویرایش ناموفق';
    s.orders[0].updatedAt = 3000;
  }, 'edit before failing push', ['orders']);
  await assert.rejects(() => adapter.push(1));
  assert.equal(store.getDirtySections().includes('orders'), true, 'Failed push must leave orders dirty');
});
