import test from 'node:test';
import assert from 'node:assert/strict';

import { buildFullBackupPayload, parseBackupJson } from '../web/src/services/importExport.js';
import { buildMissedCallsReport } from '../web/src/core/crmAnalytics.js';
import { collectFullBackupExtras } from '../web/src/services/fullBackup.js';

test('full backup v2 includes all separate repositories without mutating the primary store', () => {
  const state = {
    schemaVersion: 5,
    orders: [{ id: 'o1', amount: 1250000 }],
    customers: [{ id: 'c1' }],
    calls: [{ id: 'call1' }],
    parcels: [{ id: 'p1' }],
    expenses: [],
    counters: { nextOrderCode: 1002 },
    auditLog: [{ id: 'a1' }],
  };
  const extras = {
    crmData: { pbxCalls: [{ id: 'pbx1' }], rem: [{ id: 'r1' }] },
    ordersMeta: { notes: { o1: 'یادداشت' }, codes: { nextOc: 1002 } },
    accountingData: { settings: {}, expenses: [{ id: 'e1', amount: 50000 }], orderFin: { o1: {} }, audit: [{ id: 'fa1' }] },
  };

  const payload = buildFullBackupPayload(state, extras);
  assert.equal(payload.backupMeta.format, 'emperor-full-backup');
  assert.equal(payload.backupMeta.version, 2);
  assert.deepEqual(payload.backupMeta.included, { crmData: true, ordersMeta: true, accountingData: true });
  assert.equal(payload.crmData.pbxCalls[0].id, 'pbx1');
  assert.equal(payload.ordersMeta.notes.o1, 'یادداشت');
  assert.equal(payload.accountingData.expenses[0].amount, 50000);
  assert.equal(state.crmData, undefined);
  assert.equal(state.backupMeta, undefined);
});


test('full backup collector exposes CRM, order metadata, and accounting repositories', () => {
  const extras = collectFullBackupExtras();
  assert.ok(extras.crmData && typeof extras.crmData === 'object');
  assert.ok(Array.isArray(extras.crmData.pbxCalls));
  assert.ok(extras.ordersMeta && typeof extras.ordersMeta === 'object');
  assert.ok(extras.accountingData && typeof extras.accountingData === 'object');
  assert.ok(Array.isArray(extras.accountingData.expenses));
  assert.ok(extras.accountingData.orderFin && typeof extras.accountingData.orderFin === 'object');
});

test('parseBackupJson keeps full-backup repository payloads and remains backward compatible', () => {
  const payload = buildFullBackupPayload(
    { orders: [{ id: 'o1', lines: [], parcels: [] }], customers: [], calls: [], parcels: [], expenses: [], counters: {}, auditLog: [] },
    {
      crmData: { pbxCalls: [] },
      ordersMeta: { notes: {} },
      accountingData: { settings: {}, expenses: [], orderFin: {} },
    }
  );
  const parsed = parseBackupJson(JSON.stringify(payload));
  assert.equal(parsed.backupMeta.version, 2);
  assert.deepEqual(parsed.crmData, { pbxCalls: [] });
  assert.deepEqual(parsed.ordersMeta, { notes: {} });
  assert.deepEqual(parsed.accountingData.expenses, []);

  const legacy = parseBackupJson(JSON.stringify({ orders: [{ id: 'legacy' }] }));
  assert.equal(legacy.orders[0].id, 'legacy');
  assert.equal(legacy.crmData, undefined);

  assert.throws(
    () => parseBackupJson(JSON.stringify({
      orders: [],
      accountingData: { expenses: [], orderFin: {} },
    })),
    /حسابداری.*ناقص/
  );
});

test('missed-call follow-up requires a later successful contact, not a missed outbound attempt', () => {
  const missedInbound = {
    id: 'missed-1', phone: '09120000001', date: '1405/09/01', time: '10:00',
    direction: 'inbound', missed: true,
  };
  const missedOutbound = {
    id: 'missed-out-1', phone: '09120000001', date: '1405/09/01', time: '11:00',
    direction: 'outbound', missed: true,
  };
  const reportWithoutSuccess = buildMissedCallsReport(
    [missedInbound],
    [missedInbound, missedOutbound]
  );
  assert.equal(reportWithoutSuccess.calledBackCount, 0);
  assert.equal(reportWithoutSuccess.rows[0].calledBack, false);

  const answeredOutbound = {
    id: 'answered-out-1', phone: '09120000001', date: '1405/09/01', time: '12:00',
    direction: 'outbound', missed: false,
  };
  const reportWithSuccess = buildMissedCallsReport(
    [missedInbound],
    [missedInbound, missedOutbound, answeredOutbound]
  );
  assert.equal(reportWithSuccess.calledBackCount, 1);
  assert.equal(reportWithSuccess.rows[0].calledBack, true);
});

test('missed-call follow-up does not infer call ordering when time is missing', () => {
  const missed = { id: 'm', phone: '09120000002', date: '1405/09/01', direction: 'inbound', missed: true };
  const laterWithoutTime = { id: 'a', phone: '09120000002', date: '1405/09/01', direction: 'outbound', missed: false };
  const report = buildMissedCallsReport([missed], [missed, laterWithoutTime]);
  assert.equal(report.rows[0].calledBack, false);
});
