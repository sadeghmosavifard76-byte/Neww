import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { exportFullBackupJson, parseBackupJson } from '../web/src/services/importExport.js';

test('full CRM backup export includes separately persisted CRM and order metadata without mutating app state', () => {
  const previousWindow = globalThis.window;
  let saved = null;
  globalThis.window = {
    EmperorAndroid: {
      saveTextFile(filename, content, mimeType) {
        saved = { filename, content, mimeType };
      },
    },
  };

  try {
    const state = {
      orders: [{ id: 'ord_1', amount: 1250000, discountAmount: 100000 }],
      customers: [{ code: 1001, name: 'مشتری نمونه' }],
      calls: [],
      parcels: [],
      expenses: [],
      counters: { nextCustomerCode: 1002, nextOrderCode: 1002 },
      auditLog: [],
    };
    const crmData = { pbxCalls: [{ id: 'call_1', missed: true }], promises: [] };
    const ordersMeta = { notes: { ord_1: 'یادداشت' }, codes: { orderCodes: { ord_1: 1001 } } };

    exportFullBackupJson(state, { crmData, ordersMeta });

    assert.ok(saved);
    assert.match(saved.filename, /^emperor-backup-/);
    assert.equal(saved.mimeType, 'application/json;charset=utf-8');
    assert.equal(state.crmData, undefined);
    assert.equal(state.ordersMeta, undefined);

    const restored = parseBackupJson(saved.content);
    assert.deepEqual(restored.orders, state.orders);
    assert.deepEqual(restored.crmData, crmData);
    assert.deepEqual(restored.ordersMeta, ordersMeta);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('legacy state-only backups remain readable and do not invent optional metadata', () => {
  const parsed = parseBackupJson(JSON.stringify({ orders: [{ id: 'ord_old' }] }));
  assert.deepEqual(parsed.orders, [{ id: 'ord_old' }]);
  assert.equal(parsed.crmData, undefined);
  assert.equal(parsed.ordersMeta, undefined);
});

test('malformed optional CRM metadata is rejected before restore', () => {
  assert.throws(
    () => parseBackupJson(JSON.stringify({ orders: [], crmData: [] })),
    /اطلاعات CRM/
  );
  assert.throws(
    () => parseBackupJson(JSON.stringify({ orders: [], ordersMeta: [] })),
    /اطلاعات تکمیلی سفارش‌ها/
  );
});


test('backup UI exports and restores CRM/order metadata while preserving pre-restore metadata', () => {
  const source = fs.readFileSync(new URL('../web/src/modules/dataBackup.js', import.meta.url), 'utf8');
  assert.match(source, /exportFullBackupJson\(ctx\.store\.getState\(\),\s*\{[\s\S]*?crmData:\s*crmRepo\.exportSnapshot\(\)[\s\S]*?ordersMeta:\s*ordersMetaRepo\.exportSnapshot\(\)/);
  assert.match(source, /const\s+\{\s*crmData,\s*ordersMeta,\s*\.\.\.stateData\s*\}\s*=\s*parsed/);
  assert.match(source, /saveSnapshot\('pre-restore',\s*\{[\s\S]*?crmData:\s*crmRepo\.exportSnapshot\(\)[\s\S]*?ordersMeta:\s*ordersMetaRepo\.exportSnapshot\(\)/);
  assert.match(source, /if\s*\(crmData\)\s*crmRepo\.importSnapshot\(crmData,\s*\{\s*merge:\s*false\s*\}\)/);
  assert.match(source, /if\s*\(ordersMeta\)\s*ordersMetaRepo\.importSnapshot\(ordersMeta,\s*\{\s*merge:\s*false\s*\}\)/);
});
