import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSupervisor } from '../server/aiSupervisor.mjs';

function mk(extraEnv = {}, fetchImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-'));
  let db = {
    rev: 1,
    publicPart: { orders: [
      { id: 'o1', code: '1', customerName: 'تست', status: 'shipped', phone: '09120000001', address: 'x', amountToman: 10, seller: 'الف' },
      { id: 'o2', code: '2', customerName: 'تست۲', status: 'pending', phone: '9120000002', address: 'y', amountToman: 0, seller: '' },
    ] },
    privatePart: { customers: [] },
  };
  const writes = [];
  const sup = createSupervisor({
    dataDir: dir, readDb: () => db, writeDbAtomic: (n) => { db = n; writes.push(n); },
    auditLog: { query: () => ({ items: [] }), append: () => {} }, env: extraEnv, fetchImpl,
  });
  return { sup, dir, writes, getDb: () => db };
}

test('supervisor: scan is read-only and finds issues; no LLM without key', async () => {
  let called = 0;
  const { sup, writes } = mk({}, async () => { called += 1; return { ok: true }; });
  const r = await sup.run('full');
  assert.equal(r.ok, true);
  assert.equal(writes.length, 0);
  assert.equal(called, 0);
  const out = await sup.handle('GET', '/findings', new URLSearchParams(), {}, 'owner');
  const codes = out.body.findings.map((f) => f.code);
  assert.ok(codes.includes('shipped_no_barcode'));
  assert.ok(codes.includes('order_no_amount'));
});

test('supervisor: apply fix needs explicit item, is whitelisted, and can be undone', async () => {
  const { sup, getDb } = mk();
  await sup.run('quick');
  const list = await sup.handle('GET', '/findings', new URLSearchParams('status=open'), {}, 'owner');
  const bp = list.body.findings.find((f) => f.code === 'order_bad_phone');
  assert.ok(bp);
  const full = await sup.handle('GET', `/findings/${bp.id}`, new URLSearchParams(), {}, 'owner');
  const item = full.body.finding.items.find((x) => x.fixable);
  assert.ok(item);
  const bad = await sup.handle('POST', `/findings/${bp.id}/apply`, new URLSearchParams(), {}, 'owner');
  assert.equal(bad.status, 400);
  const ap = await sup.handle('POST', `/findings/${bp.id}/apply`, new URLSearchParams(), { itemId: item.id }, 'owner');
  assert.equal(ap.status, 200);
  assert.equal(getDb().publicPart.orders[1].phone, '09120000002');
  const un = await sup.handle('POST', `/grants/${ap.body.grant.id}/undo`, new URLSearchParams(), {}, 'owner');
  assert.equal(un.status, 200);
  assert.equal(getDb().publicPart.orders[1].phone, '9120000002');
});

test('supervisor: LLM digest never contains customer names or long phone numbers', async () => {
  let sent = '';
  const { sup } = mk({ GEMINI_API_KEY: 'k' }, async (_u, opt) => { sent = opt.body; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"summary":"ok"}' }] } }] }) }; });
  await sup.run('full');
  assert.ok(sent.length > 0);
  assert.ok(!sent.includes('تست۲'));
  assert.ok(!/\d{10,}/.test(sent));
});

test('server wires supervisor to owner-only admin route', () => {
  const s = fs.readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8');
  const i = s.indexOf("if (owner.role !== 'admin' || owner.sid)");
  const j = s.indexOf("/api/v1/admin/supervisor'");
  assert.ok(i > 0 && j > i);
});

test('supervisor: secrets saved via API are never returned, are file-private, and clear on empty', async () => {
  const { sup, dir } = mk();
  const put = await sup.handle('PUT', '/secrets', new URLSearchParams(), { geminiKey: 'AIza-secret-1234', baleToken: '123:tok-abcd', baleChatIds: '111, 222 x', baleListen: true }, 'owner');
  assert.equal(put.status, 200);
  const txt = JSON.stringify(put.body);
  assert.ok(!txt.includes('AIza-secret') && !txt.includes('tok-abcd'));
  assert.equal(put.body.secrets.geminiKey.hint, '••••1234');
  assert.equal(put.body.secrets.baleChatIds, '111,222');
  assert.equal(fs.statSync(path.join(dir, 'supervisor-secrets.json')).mode & 0o077, 0);
  const ov = await sup.handle('GET', '/overview', new URLSearchParams(), {}, 'owner');
  assert.equal(ov.body.aiConfigured, true);
  assert.ok(!JSON.stringify(ov.body).includes('AIza'));
  await sup.handle('PUT', '/secrets', new URLSearchParams(), { geminiKey: '' }, 'owner');
  assert.equal((await sup.handle('GET', '/secrets', new URLSearchParams(), {}, 'owner')).body.secrets.geminiKey.set, false);
});

test('supervisor: monitor key is shown once, stored only as hash, verifies, and revokes', async () => {
  const { sup, dir } = mk();
  assert.equal(sup.verifyMonitorKey('mon_' + 'a'.repeat(48)), false);
  const made = await sup.handle('POST', '/monitor-key', new URLSearchParams(), {}, 'owner');
  const key = made.body.key;
  assert.match(key, /^mon_[a-f0-9]{48}$/);
  assert.ok(!fs.readFileSync(path.join(dir, 'supervisor-secrets.json'), 'utf8').includes(key));
  assert.equal(sup.verifyMonitorKey(key), true);
  assert.equal(sup.verifyMonitorKey(key + 'x'), false);
  const sum = sup.monitorSummary();
  assert.equal(sum.orders, 2);
  assert.ok(!JSON.stringify(sum).includes('تست'));
  assert.equal((await sup.handle('GET', '/secrets', new URLSearchParams(), {}, 'owner')).body.secrets.monitorKey.set, true);
  await sup.handle('POST', '/monitor-key/revoke', new URLSearchParams(), {}, 'owner');
  assert.equal(sup.verifyMonitorKey(key), false);
});
