import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAuditLogger } from '../server/auditLog.mjs';
import { createBaleLinksStore } from '../server/baleLinks.mjs';
import {
  computeStaffManagementReport,
  getPeriodWindow,
  normalizeReportPeriod,
  sanitizeCsvCell,
  toStaffReportCsv,
} from '../server/staffAnalytics.mjs';
import { buildStaffReportCsvClient } from '../web/src/modules/staffReportPanel.js';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-s2-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('auditLog.readRange and query filter by sinceMs, untilMs, and actor', () => {
  withTempDir((dir) => {
    let clock = 1_750_000_000_000;
    const logger = createAuditLogger({ dataDir: dir, now: () => clock });

    logger.append({ event: 'login_ok', actor: 'Ali@Example.com', role: 'staff', status: 'ok' });
    clock += 10_000;
    logger.append({ event: 'order_create', actor: 'Sara@Example.com', role: 'staff', status: 'ok' });
    clock += 10_000;
    logger.append({ event: 'login_fail', actor: 'ali@example.com', role: 'staff', status: 'fail' });

    const range = logger.readRange({
      sinceMs: 1_750_000_005_000,
      untilMs: 1_750_000_020_000,
    });
    assert.equal(range.length, 2);
    assert.equal(range[0].event, 'order_create');
    assert.equal(range[1].event, 'login_fail');

    const byActor = logger.query({ actor: 'ALI@example.com' });
    assert.equal(byActor.total, 2);
    assert.equal(byActor.items[0].event, 'login_fail');
    assert.equal(byActor.items[1].event, 'login_ok');
  });
});

test('baleLinks stores SHA-256 hash only, enforces one-time use, and supports revoke', () => {
  withTempDir((dir) => {
    let clock = 1_750_000_000_000;
    const store = createBaleLinksStore({ dataDir: dir, defaultTtlMs: 3_600_000, now: () => clock });

    const first = store.issueCode({ userId: 'u1', userName: 'علی', userEmail: 'ali@test.ir', createdBy: 'owner' });
    assert.equal(first.ok, true);
    assert.match(first.code, /^EMP-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Issuing a second code for the same user revokes the previous unused code
    const second = store.issueCode({ userId: 'u1', userName: 'علی', userEmail: 'ali@test.ir', createdBy: 'owner' });
    assert.equal(second.ok, true);
    assert.notEqual(second.code, first.code);

    const diskRaw = fs.readFileSync(store.filePath, 'utf8');
    assert.equal(diskRaw.includes(first.code), false);
    assert.equal(diskRaw.includes(second.code), false);
    assert.match(diskRaw, /"codeHash":\s*"[0-9a-f]{64}"/);

    // First (revoked) code fails
    const badOld = store.consumeCode({ code: first.code, baleChatId: '123456' });
    assert.equal(badOld.ok, false);

    // Invalid code fails
    const badRand = store.consumeCode({ code: 'EMP-ZZZZ-ZZZZ', baleChatId: '123456' });
    assert.equal(badRand.ok, false);

    // Valid code connects once
    const consumed = store.consumeCode({ code: second.code.toLowerCase(), baleChatId: '987654321', baleUsername: 'ali_bale' });
    assert.equal(consumed.ok, true);
    assert.equal(consumed.link.baleChatId, '987654321');
    assert.equal(consumed.link.userName, 'علی');

    // Reusing the same code fails
    const reuse = store.consumeCode({ code: second.code, baleChatId: '111222333' });
    assert.equal(reuse.ok, false);

    // Touch activity updates lastActiveAt
    clock += 60_000;
    assert.equal(store.touchActivity('987654321'), true);
    assert.equal(store.findByChatId('987654321').lastActiveAt, clock);

    // Expired code fails
    const exp = store.issueCode({ userId: 'u2', userName: 'مریم', createdBy: 'owner' });
    assert.equal(exp.ok, true);
    clock += 2 * 3_600_000;
    const expConsume = store.consumeCode({ code: exp.code, baleChatId: '555666777' });
    assert.equal(expConsume.ok, false);

    // Revoke link and revoke pending code
    const c3 = store.issueCode({ userId: 'u3', userName: 'رضا', createdBy: 'owner' });
    assert.equal(store.revokeCode(c3.pending.id).ok, true);
    assert.equal(store.listPendingCodes().length, 0);

    assert.equal(store.revokeLink(consumed.link.id).ok, true);
    assert.equal(store.listLinks().length, 0);
  });
});

test('computeStaffManagementReport computes period breakdown, trends, hours, errors, and baleLink', () => {
  const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
  const hourMs = 3_600_000;
  const dayMs = 86_400_000;

  assert.equal(normalizeReportPeriod('today'), 'day');
  assert.equal(normalizeReportPeriod('30d'), 'month');
  assert.equal(normalizeReportPeriod('weird'), 'week');

  const winWeek = getPeriodWindow('week', nowMs);
  assert.equal(winWeek.days, 7);

  const db = {
    publicPart: {
      users: [{ name: 'علی', email: 'ali@shop.ir' }],
      orders: [
        {
          id: 'o1',
          seller: 'علی',
          product: 'کیف',
          phone: '09120001122',
          amount: 1000000,
          createdAt: nowMs - 2 * hourMs,
          updatedAt: nowMs - hourMs,
        },
        {
          id: 'o2',
          seller: 'علی',
          product: 'کمربند',
          phone: '09120003344',
          amount: 500000,
          createdAt: nowMs - 9 * dayMs, // previous week
        },
      ],
    },
    privatePart: {
      calls: [
        { operator: 'علی', result: 'پاسخ داد', createdAt: nowMs - 3 * hourMs },
      ],
      teamChat: {
        messages: [{ sender: 'علی', text: 'سلام', at: nowMs - hourMs }],
        tasks: [{ assignee: 'علی', done: true }],
      },
      supportChat: {
        threads: [
          {
            messages: [
              { role: 'customer', sender: 'مشتری', at: nowMs - hourMs },
              { role: 'staff', sender: 'علی', at: nowMs - 30 * 60_000 },
            ],
          },
        ],
      },
    },
  };

  const auditEntries = [
    { at: nowMs - 4 * hourMs, event: 'login_ok', actor: 'ali@shop.ir', status: 'ok' },
    { at: nowMs - 2 * hourMs, event: 'login_fail', actor: 'ali@shop.ir', status: 'fail' },
    { at: nowMs - 8 * dayMs, event: 'login_ok', actor: 'ali@shop.ir', status: 'ok' },
  ];

  const baleLinks = [
    { id: 'bll_1', userName: 'علی', userEmail: 'ali@shop.ir', baleChatId: '777888999', linkedAt: nowMs - dayMs, lastActiveAt: nowMs - hourMs },
  ];

  const rep = computeStaffManagementReport(db, {
    nowMs,
    accountsUsers: [{ name: 'علی', email: 'ali@shop.ir' }],
    period: 'week',
    auditEntries,
    baleLinks,
  });

  assert.equal(rep.period, 'week');
  assert.equal(rep.summary.baleConnectedCount, 1);
  assert.equal(rep.summary.totalErrors, 1);

  const ali = rep.staff.find((s) => s.name === 'علی');
  assert.ok(ali);
  assert.equal(ali.activity.orderCreate, 1);
  assert.equal(ali.activity.orderEdit, 1);
  assert.equal(ali.activity.call, 1);
  assert.equal(ali.activity.chat, 2);
  assert.equal(ali.activity.login, 2);
  assert.equal(ali.activity.errors, 1);
  assert.equal(ali.activity.total, 7);
  assert.equal(ali.activity.prevTotal, 2); // 1 prev order + 1 prev login
  assert.equal(ali.activity.trendPct, 250);
  assert.ok(ali.activity.firstActivityAt <= ali.activity.lastActivityAt);
  assert.ok(ali.activity.activeHoursCount >= 2);
  assert.equal(ali.baleLink.connected, true);
  assert.equal(ali.baleLink.baleChatId, '777888999');

  // Day filter excludes older week entries
  const dayRep = computeStaffManagementReport(db, { nowMs, period: 'day', auditEntries, baleLinks });
  assert.equal(dayRep.period, 'day');
  assert.equal(dayRep.windowDays, 1);
  const aliDay = dayRep.staff.find((s) => s.name === 'علی');
  assert.ok(aliDay);
  assert.equal(aliDay.activity.prevTotal, 0);

  // Month filter includes the 9-day-old order in current window
  const monthRep = computeStaffManagementReport(db, { nowMs, period: 'month', auditEntries, baleLinks });
  const aliMonth = monthRep.staff.find((s) => s.name === 'علی');
  assert.equal(aliMonth.activity.orderCreate, 2);
});

test('CSV export neutralizes formula injection on both server and client', () => {
  assert.equal(sanitizeCsvCell('=CMD|"/c calc"!A0'), '"\'=CMD|""/c calc""!A0"');
  assert.equal(sanitizeCsvCell('+1+1'), "'+1+1");
  assert.equal(sanitizeCsvCell('-5'), "'-5");
  assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");

  const maliciousReport = {
    periodLabel: '۷ روز اخیر',
    staff: [
      {
        name: '=HYPERLINK("http://evil")',
        activity: { total: 3, prevTotal: 1, trendPct: 200, orderCreate: 1, orderEdit: 0, call: 1, chat: 1, login: 0, errors: 0, activeHoursCount: 2, firstActivityAt: 0, lastActivityAt: 0 },
        tasks: { done: 1, total: 1 },
        calls: { answerRatePct: 100 },
        baleLink: { connected: true, baleChatId: '+9812345' },
      },
    ],
  };

  const serverCsv = toStaffReportCsv(maliciousReport);
  assert.ok(serverCsv.startsWith('\uFEFF'));
  assert.equal(serverCsv.includes('"\'=HYPERLINK'), true);
  assert.equal(serverCsv.includes("'+9812345"), true);

  const clientCsv = buildStaffReportCsvClient(maliciousReport);
  assert.ok(clientCsv.startsWith('\uFEFF'));
  assert.equal(clientCsv.includes('"\'=HYPERLINK'), true);
  assert.equal(clientCsv.includes("'+9812345"), true);
});

test('staffReportPanel.js satisfies CSP and escaping hygiene and server routes are owner-gated', () => {
  const panelSrc = fs.readFileSync(path.resolve('web/src/modules/staffReportPanel.js'), 'utf8');
  assert.equal(/\bstyle\s*=/i.test(panelSrc), false, 'must not contain inline style=');
  assert.equal(panelSrc.includes('localStorage'), false, 'must not use localStorage');
  assert.equal(panelSrc.includes('esc('), true, 'must escape dynamic output with esc()');
  assert.equal(panelSrc.includes('sanitizeCsvCell'), true, 'must use sanitizeCsvCell');

  const srvSrc = fs.readFileSync(path.resolve('server/server.mjs'), 'utf8');
  const gateIdx = srvSrc.indexOf("owner.role !== 'admin' || owner.sid");
  const baleListIdx = srvSrc.indexOf("pathname === '/api/v1/admin/bale-links'");
  const baleCodeIdx = srvSrc.indexOf("pathname === '/api/v1/admin/bale-links/code'");
  const baleRevokeIdx = srvSrc.indexOf("pathname === '/api/v1/admin/bale-links/revoke'");
  assert.ok(gateIdx > 0, 'owner gate must exist');
  assert.ok(baleListIdx > gateIdx, 'GET bale-links must be behind owner gate');
  assert.ok(baleCodeIdx > gateIdx, 'POST bale-links/code must be behind owner gate');
  assert.ok(baleRevokeIdx > gateIdx, 'POST bale-links/revoke must be behind owner gate');
  assert.equal(srvSrc.includes('bale_link_code_issued'), true);
  assert.equal(srvSrc.includes('bale_link_revoked'), true);
  assert.equal(srvSrc.includes('/api/v1/analytics/staff-report/csv'), true);
});
