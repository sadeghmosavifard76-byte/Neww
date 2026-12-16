import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

import {
  DELEGATION_HIGH_PRIV_BLACKLIST,
  canDelegated,
  sanitizeDelegatedRecordForAssignee,
} from '../web/src/core/delegationSecurity.js';
import { accRepo } from '../web/src/core/accountingEngine.js';

function startTestServer(envOverrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-del-'));
  const port = 34000 + Math.floor(Math.random() * 14000);
  const child = spawn(process.execPath, [path.resolve('server/server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminTestPassword!99',
      STAFF_EMAIL: 'staff@test.local',
      STAFF_PASSWORD: 'StaffTestPassword!99',
      VIEWER_EMAIL: 'viewer@test.local',
      VIEWER_PASSWORD: 'ViewerTestPassword!99',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
    child.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code})`));
    });
  });

  return {
    baseUrl,
    tmpDir,
    ready,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('delegation security primitives: whitelist actions, high-priv blacklist, expiry, and sensitive field stripping', () => {
  const now = Date.now();
  const staffRole = { role: 'staff', operatorName: 'علی' };
  const otherRole = { role: 'staff', operatorName: 'رضا' };
  const staffActor = { id: 'usr_ali', name: 'علی', email: 'staff@test.local' };
  const otherActor = { id: 'usr_reza', name: 'رضا', email: 'other@test.local' };
  const activeDel = {
    id: 'del_unit_1',
    status: 'active',
    assigneeId: 'usr_ali',
    assigneeName: 'علی',
    assigneeEmail: 'staff@test.local',
    expiresAt: now + 60_000,
    scope: {
      refType: 'order_installment',
      refId: 'ord_1',
      orderId: 'ord_1',
      actions: ['view_order_summary', 'record_payment_receipt', 'record_followup'],
    },
  };

  assert.equal(canDelegated(staffRole, activeDel, 'view_order_summary', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), true);
  assert.equal(canDelegated(staffRole, activeDel, 'record_payment_receipt', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), true);
  assert.equal(canDelegated(otherRole, activeDel, 'view_order_summary', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: otherActor }), false);
  assert.equal(canDelegated(staffRole, activeDel, 'view_order_summary', { refType: 'order_installment', refId: 'ord_OTHER' }, { now, actorUser: staffActor }), false);
  assert.equal(canDelegated(staffRole, { ...activeDel, expiresAt: now - 1 }, 'view_order_summary', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), false);
  assert.equal(canDelegated(staffRole, { ...activeDel, status: 'revoked' }, 'view_order_summary', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), false);
  assert.equal(canDelegated(staffRole, { ...activeDel, status: 'pending_approval' }, 'view_order_summary', { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), false);

  for (const forbiddenAction of DELEGATION_HIGH_PRIV_BLACKLIST) {
    assert.equal(canDelegated(staffRole, activeDel, forbiddenAction, { refType: 'order_installment', refId: 'ord_1' }, { now, actorUser: staffActor }), false);
  }

  const dirtyInst = {
    id: 'inst_1',
    orderId: 'ord_1',
    customerName: 'مشتری تست',
    customerPhone: '09121112233',
    dueDate: '1405/09/20',
    amount: 1_500_000,
    paidAmount: 0,
    buy: 2_800_000,
    profit: 2_200_000,
    netProfit: 2_100_000,
    bankBalance: 90_000_000,
    status: 'pending',
  };
  const sanInst = sanitizeDelegatedRecordForAssignee(dirtyInst, 'order_installment');
  assert.equal(sanInst.buy, undefined);
  assert.equal(sanInst.profit, undefined);
  assert.equal(sanInst.netProfit, undefined);
  assert.equal(sanInst.bankBalance, undefined);
  assert.equal(sanInst.amount, 1_500_000);
  assert.equal(sanInst.remaining, 1_500_000);

  const dirtyGeneric = {
    orderId: 'ord_1',
    customerName: 'مشتری تست',
    sale: 5_000_000,
    buy: 2_800_000,
    profit: 2_200_000,
    netProfit: 2_100_000,
    bankBalance: 90_000_000,
    remainingAmount: 3_000_000,
  };
  const sanGeneric = sanitizeDelegatedRecordForAssignee(dirtyGeneric);
  assert.equal(sanGeneric.buy, undefined);
  assert.equal(sanGeneric.profit, undefined);
  assert.equal(sanGeneric.netProfit, undefined);
  assert.equal(sanGeneric.bankBalance, undefined);
  assert.equal(sanGeneric.sale, 5_000_000);
  assert.equal(sanGeneric.remainingAmount, 3_000_000);
});

test('accRepo delegation lifecycle: staff submit creates pending_accountant with zero ledger impact until accountant approves', () => {
  const backupSnapshot = JSON.stringify(accRepo.exportSnapshot());
  try {
    const cur = accRepo.getData();
    const acctCashId = cur.accounts?.[0]?.id || 'acc_cash';
    const orderId = 'ord_del_test_1';
    accRepo.saveOrderFin(
      orderId,
      '1405/09/10',
      {
        buy: 2_200_000,
        ship: 80_000,
        installments: [
          { id: 'inst_a', dueDate: '1405/09/20', amount: 1_500_000, paidAmount: 0, status: 'pending' },
          { id: 'inst_b', dueDate: '1405/10/20', amount: 1_500_000, paidAmount: 0, status: 'pending' },
        ],
      },
      { actor: 'مدیر تست' }
    );

    const beforeCashLen = accRepo.getData().cashTxns.length;
    const beforeInstPaid = accRepo.getData().orderFin[orderId].installments[0].paidAmount;

    const del = accRepo.createDelegationProposal(
      {
        title: 'پیگیری قسط اول سفارش تست',
        assigneeId: 'usr_staff_1',
        assigneeName: 'همکار تست',
        assigneeEmail: 'staff@test.local',
        orderId,
        installmentId: 'inst_a',
        dueDate: '1405/09/20',
        scope: {
          refType: 'order_installment',
          refId: `${orderId}:inst_a`,
          orderId,
          installmentId: 'inst_a',
          actions: ['view_order_summary', 'record_payment_receipt'],
        },
        ttlHours: 48,
      },
      { roleState: { isAdmin: true }, actor: 'مدیر تست' }
    );
    assert.equal(del.status, 'active');

    const staffRole = { role: 'staff', operatorName: 'همکار تست' };
    const staffActor = { id: 'usr_staff_1', name: 'همکار تست', email: 'staff@test.local' };

    // همکار فقط نسخه سانسورشده را می‌بیند
    const scoped = accRepo.getScopedRecordForDelegation(del.id, {
      roleState: staffRole,
      actorUser: staffActor,
      orders: [{ id: orderId, code: 1099, customerName: 'زهرا تست', phone: '09121112233', amount: 4_000_000, date: '1405/09/10' }],
    });
    assert.ok(scoped?.record);
    assert.equal(scoped.record.buy, undefined);
    assert.equal(scoped.record.profit, undefined);
    assert.equal(scoped.record.amount, 1_500_000);

    // ثبت نتیجه پرداخت توسط همکار -> pending_accountant و بدون اثر روی حساب یا cashTxns
    const submitted = accRepo.submitDelegatedResult(
      del.id,
      {
        resultType: 'payment_receipt',
        amount: 1_500_000,
        paidAt: '1405/09/20',
        receiptText: 'رسید کارت‌به‌کارت شماره 112233',
        note: 'مشتری قسط را واریز کرد',
      },
      { roleState: staffRole, actorUser: staffActor, actor: 'همکار تست' }
    );
    assert.equal(submitted.pendingSubmission?.approvalStatus, 'pending_accountant');
    assert.equal(accRepo.getData().cashTxns.length, beforeCashLen);
    assert.equal(accRepo.getData().orderFin[orderId].installments[0].paidAmount, beforeInstPaid);

    // تأیید حسابدار -> ثبت قسط + سند صندوق
    const approved = accRepo.approveDelegatedSubmission(del.id, {
      actor: 'حسابدار',
      roleState: { role: 'accountant', permissions: ['acc.edit'] },
      accountId: acctCashId,
    });
    assert.equal(approved.delegation.status, 'completed');
    assert.equal(approved.delegation.pendingSubmission?.approvalStatus, 'approved');
    assert.equal(accRepo.getData().cashTxns.length, beforeCashLen + 1);
    assert.equal(accRepo.getData().orderFin[orderId].installments[0].paidAmount, beforeInstPaid + 1_500_000);
    assert.equal(accRepo.getData().orderFin[orderId].installments[0].status, 'paid');
  } finally {
    accRepo.importSnapshot(JSON.parse(backupSnapshot), { keepLocal: false });
  }
});

test('server.mjs delegation API: strict server-side scoping, sanitization, tamper 403, expiry 403, and approval flow', async () => {
  const srv = startTestServer();
  await srv.ready;

  try {
    const adminLogin = await (
      await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@test.local', password: 'AdminTestPassword!99' }),
      })
    ).json();
    const staffLogin = await (
      await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'staff@test.local', password: 'StaffTestPassword!99' }),
      })
    ).json();

    const adminTok = adminLogin.accessToken;
    const staffTok = staffLogin.accessToken;

    const now = Date.now();
    const initialSnap = await (
      await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, { headers: { Authorization: `Bearer ${adminTok}` } })
    ).json();

    // ایجاد سفارش مالی با مبلغ خرید و سود محرمانه + یک واگذاری فعال و یک واگذاری منقضی
    const putAdmin = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({
        expectedRev: initialSnap.rev,
        publicPart: {
          orders: [
            { id: 'ord_srv_1', code: 1001, customerName: 'زهرا محمدی', phone: '09123334455', amount: 6_000_000, date: '1405/09/15' },
          ],
        },
        privatePart: {
          accData: {
            accounts: [{ id: 'acc_1', name: 'بانک ملت', balance: 85_000_000 }],
            orderFin: {
              ord_srv_1: {
                orderId: 'ord_srv_1',
                date: '1405/09/15',
                sale: 6_000_000,
                buy: 3_400_000,
                profit: 2_600_000,
                paidAmount: 2_000_000,
                installments: [
                  { id: 'inst_srv_1', dueDate: '1405/09/25', amount: 4_000_000, paidAmount: 0, status: 'pending' },
                ],
              },
              ord_secret_other: {
                orderId: 'ord_secret_other',
                sale: 9_000_000,
                buy: 5_000_000,
                profit: 4_000_000,
              },
            },
            delegations: [
              {
                id: 'del_srv_active',
                title: 'پیگیری قسط زهرا',
                status: 'active',
                assigneeName: 'همکار تست',
                assigneeEmail: 'staff@test.local',
                orderId: 'ord_srv_1',
                installmentId: 'inst_srv_1',
                expiresAt: now + 3_600_000,
                scope: {
                  refType: 'order_installment',
                  refId: 'ord_srv_1:inst_srv_1',
                  actions: ['view_order_summary', 'record_payment_receipt'],
                },
              },
              {
                id: 'del_srv_expired',
                title: 'کار منقضی‌شده',
                status: 'active',
                assigneeEmail: 'staff@test.local',
                expiresAt: now - 10_000,
                scope: {
                  refType: 'order_installment',
                  refId: 'ord_secret_other',
                  actions: ['view_order_summary'],
                },
              },
            ],
          },
        },
      }),
    });
    assert.equal(putAdmin.status, 200);

    // ۱. همکار در snapshot فقط رکورد واگذارشده سانسور شده را می‌بیند و ord_secret_other و خرید/سود حذف شده‌اند
    const staffSnapRes = await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, {
      headers: { Authorization: `Bearer ${staffTok}` },
    });
    assert.equal(staffSnapRes.status, 200);
    const staffSnap = await staffSnapRes.json();
    const scopedAcc = staffSnap.privatePart?.accData;
    assert.ok(scopedAcc);
    assert.equal(scopedAcc.accounts, undefined);
    assert.equal(scopedAcc.delegations.length, 1);
    assert.equal(scopedAcc.delegations[0].id, 'del_srv_active');
    assert.ok(scopedAcc.orderFin.ord_srv_1);
    assert.equal(scopedAcc.orderFin.ord_secret_other, undefined);
    assert.equal(scopedAcc.orderFin.ord_srv_1.installments[0].buy, undefined);
    assert.equal(scopedAcc.orderFin.ord_srv_1.installments[0].profit, undefined);
    assert.equal(scopedAcc.orderFin.ord_srv_1.installments[0].amount, 4_000_000);

    // ۲. همکار می‌تواند رکورد فعال خودش را از endpoint اختصاصی بخواند (بدون فیلد محرمانه)
    const okRecRes = await fetch(
      `${srv.baseUrl}/api/v1/delegations/record?delegationId=del_srv_active`,
      { headers: { Authorization: `Bearer ${staffTok}` } }
    );
    assert.equal(okRecRes.status, 200);
    const okRecJson = await okRecRes.json();
    assert.equal(okRecJson.record.buy, undefined);
    assert.equal(okRecJson.record.profit, undefined);
    assert.equal(okRecJson.record.amount, 4_000_000);

    // ۳. دسترسی به کار منقضی‌شده یا رکورد خارج از scope -> 403
    const expRes = await fetch(
      `${srv.baseUrl}/api/v1/delegations/record?delegationId=del_srv_expired`,
      { headers: { Authorization: `Bearer ${staffTok}` } }
    );
    assert.equal(expRes.status, 403);

    const otherRefRes = await fetch(
      `${srv.baseUrl}/api/v1/delegations/record?refType=order_installment&refId=ord_secret_other`,
      { headers: { Authorization: `Bearer ${staffTok}` } }
    );
    assert.equal(otherRefRes.status, 403);

    // ۴. تلاش همکار برای دستکاری cashTxns یا تأیید مستقیم -> 403
    const tamperRes = await fetch(`${srv.baseUrl}/api/v1/delegations/submit-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTok}` },
      body: JSON.stringify({
        delegationId: 'del_srv_active',
        resultType: 'payment_receipt',
        amount: 4_000_000,
        cashTxns: [{ id: 'hack', amount: 4_000_000 }],
      }),
    });
    assert.equal(tamperRes.status, 403);

    // ۵. ثبت نتیجه واقعی توسط همکار -> pending_accountant
    const subRes = await fetch(`${srv.baseUrl}/api/v1/delegations/submit-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTok}` },
      body: JSON.stringify({
        delegationId: 'del_srv_active',
        resultType: 'payment_receipt',
        amount: 4_000_000,
        paidAt: '1405/09/25',
        receiptText: 'رسید شاپرک 998877',
        note: 'واریز شد',
      }),
    });
    assert.equal(subRes.status, 200);
    const subJson = await subRes.json();
    assert.equal(subJson.delegation.pendingSubmission.approvalStatus, 'pending_accountant');

    // ۶. همکار اجازه تأیید یا لغو ندارد -> 403
    const staffApprove = await fetch(`${srv.baseUrl}/api/v1/delegations/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffTok}` },
      body: JSON.stringify({ delegationId: 'del_srv_active', decision: 'approve' }),
    });
    assert.equal(staffApprove.status, 403);

    // ۷. مدیر/حسابدار نتیجه را تأیید می‌کند -> 200
    const adminApprove = await fetch(`${srv.baseUrl}/api/v1/delegations/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({ delegationId: 'del_srv_active', decision: 'approve' }),
    });
    assert.equal(adminApprove.status, 200);
    const adminApproveJson = await adminApprove.json();
    assert.equal(adminApproveJson.delegation.status, 'completed');

    // ۸. پس از تکمیل، snapshot همکار دوباره هیچ واگذاری فعالی ندارد -> privatePart خالی
    const staffSnapAfter = await (
      await fetch(`${srv.baseUrl}/api/v1/sync/snapshot`, { headers: { Authorization: `Bearer ${staffTok}` } })
    ).json();
    assert.deepEqual(staffSnapAfter.privatePart, {});
  } finally {
    await srv.stop();
  }
});
