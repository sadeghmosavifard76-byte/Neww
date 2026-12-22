import test from 'node:test';
import assert from 'node:assert/strict';

import { sessionStore } from '../web/src/core/security.js';
import { store } from '../web/src/core/store.js';
import { resolveClientWorkflowRole, isClientPackerRole } from '../web/src/core/orderWorkflow.js';
import { handleIncomingWorkflowEvent, stopChatAlerts } from '../web/src/ui/chatAlerts.js';
import {
  sanitizeOrderForRole,
  filterPublicSnapshotForRole,
} from '../server/permissions.mjs';
import { applyWorkflowTransition } from '../server/workflowEngine.mjs';

test('TASK B: store.getRoleState و resolveClientWorkflowRole حساب بسته‌بند را با role یا roleKey می‌شناسند', () => {
  const prevUser = sessionStore.getUser();
  const prevToken = sessionStore.getToken();
  try {
    // حالت ۱: role مستقیم packer
    sessionStore.set({
      accessToken: 'tok-packer-1',
      user: {
        uid: 'u_kh',
        name: 'خ',
        email: 'kh@example.com',
        role: 'packer',
        roleKey: 'packer',
        permissions: ['packing.view', 'w.pack'],
        sections: ['packing'],
      },
    });
    const rs1 = store.getRoleState();
    assert.equal(rs1.role, 'packer');
    assert.equal(rs1.roleKey, 'packer');
    assert.equal(resolveClientWorkflowRole(rs1), 'packer');
    assert.equal(isClientPackerRole(rs1), true);

    // حالت ۲: server role='staff' ولی roleKey='packer' (مثل حساب «خ» که قبلاً به operator تبدیل می‌شد)
    sessionStore.set({
      accessToken: 'tok-packer-2',
      user: {
        uid: 'u_kh',
        name: 'خ',
        email: 'kh@example.com',
        role: 'staff',
        roleKey: 'packer',
        permissions: ['packing.view', 'w.pack'],
        sections: ['packing'],
      },
    });
    const rs2 = store.getRoleState();
    assert.equal(rs2.role, 'packer');
    assert.equal(rs2.roleKey, 'packer');
    assert.equal(resolveClientWorkflowRole(rs2), 'packer');
    assert.equal(isClientPackerRole(rs2), true);
  } finally {
    if (prevToken && prevUser) sessionStore.set({ accessToken: prevToken, user: prevUser });
    else sessionStore.clear();
  }
});

test('TASK B: سرور برای بسته‌بند فیلدهای netClaim و paymentPlatform و paymentMethod و phone و address را حذف/ماسک می‌کند', () => {
  const rawOrder = {
    id: 'ord_sec_1',
    oc: 1756,
    product: 'کیف چرم',
    customerName: 'علی رضایی',
    city: 'تهران',
    seller: 'فرشته',
    amount: 2500000,
    amountToman: 2500000,
    netClaim: 2400000,
    paymentPlatform: 'snapp_pay',
    platform: 'snapp_pay',
    platformName: 'اسنپ‌پی',
    paymentMethod: 'اقساطی',
    phone: '09123456789',
    address: 'تهران، خیابان ولیعصر، پلاک ۱۲',
    postalCode: '1415512345',
    workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: [] },
  };

  for (const packerUser of [
    { uid: 'u1', role: 'packer', name: 'خ' },
    { uid: 'u2', role: 'staff', roleKey: 'packer', name: 'خ' },
  ]) {
    const clean = sanitizeOrderForRole(rawOrder, packerUser);
    assert.equal('netClaim' in clean, false);
    assert.equal('paymentPlatform' in clean, false);
    assert.equal('platform' in clean, false);
    assert.equal('platformName' in clean, false);
    assert.equal('paymentMethod' in clean, false);
    assert.equal(clean.phone, '***');
    assert.equal(clean.address, '***');
    assert.equal(clean.postalCode, '***');

    const snap = filterPublicSnapshotForRole({ orders: [rawOrder] }, packerUser);
    assert.equal(snap.orders.length, 1);
    const so = snap.orders[0];
    assert.equal('netClaim' in so, false);
    assert.equal('paymentPlatform' in so, false);
    assert.equal('paymentMethod' in so, false);
    assert.equal(so.phone, '***');
    assert.equal(so.address, '***');
  }
});

test('TASK B: مجوزهای انبار روی سرور — packer و admin مجاز، سایرین ۴۰۳، و رد بدون دلیل ۴۰۰', () => {
  const mkOrd = () => ({
    id: 'ord_wf_1',
    oc: 1756,
    product: 'کفش چرم',
    seller: 'فرشته',
    sellerUserId: 'u_seller_1',
    workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: [] },
  });

  // رد بدون دلیل باید 400 برگرداند
  const rEmpty = applyWorkflowTransition(
    mkOrd(),
    { action: 'warehouse_reject', reason: '', note: '', expectedWfVersion: 1 },
    { uid: 'u_pk', role: 'staff', roleKey: 'packer', name: 'خ' }
  );
  assert.equal(rEmpty.ok, false);
  assert.equal(rEmpty.status, 400);

  // packer با دلیل «ناموجود در انبار» باید موفق شود و broadcast بسازد
  const rOk = applyWorkflowTransition(
    mkOrd(),
    { action: 'warehouse_reject', reason: 'ناموجود در انبار', note: 'سایز ۴۲ تمام شده', expectedWfVersion: 1 },
    { uid: 'u_pk', role: 'staff', roleKey: 'packer', name: 'خ' }
  );
  assert.equal(rOk.ok, true);
  assert.equal(rOk.toStage, 'with_seller');
  assert.equal(rOk.broadcastCreated, true);

  // فروشنده، حسابدار و مشاهده‌گر نباید اجازه warehouse_approve داشته باشند
  for (const deniedUser of [
    { uid: 'u_seller_1', role: 'staff', name: 'فرشته' },
    { uid: 'u_acc', role: 'accountant', name: 'مریم' },
    { uid: 'u_view', role: 'viewer', name: 'بازدید' },
  ]) {
    const rDen = applyWorkflowTransition(
      mkOrd(),
      { action: 'warehouse_approve', expectedWfVersion: 1 },
      deniedUser
    );
    assert.equal(rDen.ok, false);
    assert.equal(rDen.status, 403);
  }
});

test('TASK B: handleIncomingWorkflowEvent فروشنده سفارش و مدیر را مطلع می‌کند و اقدام خود کاربر را نادیده می‌گیرد', () => {
  stopChatAlerts();
  const makeCtx = (roleObj) => ({
    store: {
      getState: () => ({ settings: { alerts: { sound: false } } }),
      getRoleState: () => roleObj,
    },
  });

  const wfEvent = {
    id: 'ev_101',
    kind: 'broadcast',
    orderId: 'ord_1756',
    oc: 1756,
    stage: 'with_seller',
    stageLabel: 'نزد فروشنده',
    seller: 'فرشته',
    sellerUserId: 'u_fer',
    broadcast: true,
    product: 'کیف چرم مشکی',
    reason: 'ناموجود در انبار',
    actor: 'خ',
    actorId: 'u_kh',
    preview: 'سایز تمام شده',
  };

  // خودِ بسته‌بند اعلان نمی‌گیرد
  const selfNotify = handleIncomingWorkflowEvent(wfEvent, {
    ctx: makeCtx({ role: 'packer', isAdmin: false }),
    user: { uid: 'u_kh', name: 'خ', role: 'packer' },
  });
  assert.equal(selfNotify, false);

  // فروشنده سفارش اعلان می‌گیرد
  const sellerNotify = handleIncomingWorkflowEvent(wfEvent, {
    ctx: makeCtx({ role: 'operator', isAdmin: false }),
    user: { uid: 'u_fer', name: 'فرشته', role: 'staff' },
  });
  assert.equal(sellerNotify, true);

  // رویداد تکراری دوباره اعلان نمی‌شود
  const dupNotify = handleIncomingWorkflowEvent(wfEvent, {
    ctx: makeCtx({ role: 'operator', isAdmin: false }),
    user: { uid: 'u_fer', name: 'فرشته', role: 'staff' },
  });
  assert.equal(dupNotify, false);
  stopChatAlerts();
});
