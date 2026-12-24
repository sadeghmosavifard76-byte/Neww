import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PACKER_VIEW_ATTACHMENT_KINDS,
  applyWorkflowTransition,
  ensureOrderWorkflow,
  stripOrderForPacker,
  computeOrderTotalsServer,
  isAutoCloseCandidate,
  getDefaultStageAccessForUser,
  isOrderVisibleToUser,
  isQuietHourTehran,
} from '../server/workflowEngine.mjs';
import { computeStaffManagementReport } from '../server/staffAnalytics.mjs';
import { analyzeWorkflowMigration } from '../scripts/migrate-workflow-v2.mjs';

test('v2: payment_receipt کاملاً برای بسته‌بند بسته است اما نام تأمین‌کننده ردیف دیده می‌شود', () => {
  assert.equal(PACKER_VIEW_ATTACHMENT_KINDS.has('payment_receipt'), false);
  const s = stripOrderForPacker({
    id: 'o1',
    lines: [{ lineId: 'l1', name: 'کیف', qty: 1, unitPrice: 1000, buyPrice: 500, supplierId: 'sup_1', supplier: 'تولیدی رضایی' }],
    workflow: {
      stage: 'awaiting_warehouse',
      events: [{ id: 'e1', attachments: [{ id: 'wfa_1', kind: 'payment_receipt', hideFromPacker: false }, { id: 'wfa_2', kind: 'product_photo' }] }],
    },
  });
  assert.equal(s.lines[0].supplier, 'تولیدی رضایی');
  assert.equal(s.lines[0].supplierId, undefined);
  assert.equal(s.lines[0].buyPrice, undefined);
  assert.equal(s.workflow.events[0].attachments.length, 1);
  assert.equal(s.workflow.events[0].attachments[0].kind, 'product_photo');
});

test('v2: جلوگیری از ارسال پیش از تأیید مالی و حفظ returnTo', () => {
  const ord = {
    id: 'o2',
    seller: 'فرشته',
    lines: [{ lineId: 'l1', qty: 2, unitPrice: 1_000_000 }],
    discountAmount: 200_000,
    paidAmount: 500_000,
    workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: [] },
  };
  assert.deepEqual(computeOrderTotalsServer(ord), {
    subtotal: 2_000_000,
    discount: 200_000,
    finalAmount: 1_800_000,
    paid: 500_000,
    remaining: 1_300_000,
  });

  // انبار تأیید می‌کند -> باید برود به awaiting_accounting_review و packed=true نشود
  const wh = applyWorkflowTransition(ord, { action: 'warehouse_approve', expectedWfVersion: 1 }, { role: 'packer', name: 'انباردار' });
  assert.equal(wh.ok, true);
  assert.equal(wh.toStage, 'awaiting_accounting_review');
  assert.equal(wh.order.packed, undefined);

  // تلاش برای dispatch_ship قبل از تأیید مالی باید 400 بخورد
  const blocked = applyWorkflowTransition(wh.order, { action: 'dispatch_ship', barcode: '1234567890' }, { role: 'packer', name: 'انباردار' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 400);

  // برگشت از حسابداری -> returnTo ثبت می‌شود و پاسخ فروشنده مستقیم به حسابداری برمی‌گردد
  const accRet = applyWorkflowTransition(wh.order, { action: 'accountant_return', note: 'رسید ناقص است' }, { role: 'accountant', name: 'حسابدار' });
  assert.equal(accRet.ok, true);
  assert.equal(accRet.toStage, 'with_seller');
  assert.equal(accRet.order.workflow.returnTo, 'awaiting_accounting_review');

  const rep = applyWorkflowTransition(accRet.order, { action: 'seller_reply', note: 'رسید جدید ثبت شد' }, { role: 'staff', name: 'فرشته' });
  assert.equal(rep.ok, true);
  assert.equal(rep.toStage, 'awaiting_accounting_review');

  // تأیید مالی -> ready_to_pack و packed=true -> ارسال با هزینه پست
  const okAcc = applyWorkflowTransition(rep.order, { action: 'accountant_verify_order' }, { role: 'accountant', name: 'حسابدار' });
  assert.equal(okAcc.ok, true);
  assert.equal(okAcc.toStage, 'ready_to_pack');
  assert.equal(okAcc.order.packed, true);

  const ship1 = applyWorkflowTransition(okAcc.order, { action: 'dispatch_ship', barcode: '1122334455', postageCost: 85000 }, { role: 'packer', name: 'انباردار' });
  assert.equal(ship1.ok, true);
  assert.equal(ship1.order.postageCost, 85000);
  assert.equal(ship1.order.workflow.freightInfo.postageCost, 85000);
});

test('v2: تاریخچه بالای ۵۰۰ رویداد در آرشیو حفظ می‌شود و هرگز حذف نمی‌شود', () => {
  const many = Array.from({ length: 505 }, (_, i) => ({ id: `e_${i}`, at: i + 1 }));
  const wf = ensureOrderWorkflow({ id: 'o_hist', workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: many } });
  assert.equal(wf.events.length, 500);
  assert.equal(wf.eventsArchive.length, 5);
  assert.equal(wf.eventsArchive[0].id, 'e_0');
});

test('v2: بستن خودکار پیش‌فرض سال جاری ۱۴۰۵ و قابل تنظیم + خروج سیستم از آمار کارمندان', () => {
  const now = Date.now();
  const oldMs = now - 10 * 86_400_000;
  const shipped1405 = {
    id: 'o_1405',
    date: '1405/09/10',
    status: 'shipped',
    shipStatus: 'shipped',
    barcode: '999999999999',
    workflow: { stage: 'shipped_awaiting_close', wfVersion: 3, stageEnteredAt: oldMs, freightInfo: { dispatchedAt: oldMs, shipDate: '1405/09/10' }, events: [] },
  };
  const shipped1404 = {
    id: 'o_1404',
    date: '1404/11/20',
    status: 'shipped',
    shipStatus: 'shipped',
    barcode: '888888888888',
    workflow: { stage: 'shipped_awaiting_close', wfVersion: 3, stageEnteredAt: oldMs, freightInfo: { dispatchedAt: oldMs, shipDate: '1404/11/20' }, events: [] },
  };

  assert.equal(isAutoCloseCandidate(shipped1405, { enabled: true, scope: 'current_year', days: 7 }, now), true);
  assert.equal(isAutoCloseCandidate(shipped1404, { enabled: true, scope: 'current_year', days: 7 }, now), false);
  assert.equal(isAutoCloseCandidate(shipped1404, { enabled: true, scope: 'all_years', days: 7 }, now), true);

  // آمار کارمندان نباید کاربر «سیستم» را بسازد
  const rep = computeStaffManagementReport(
    { publicPart: { orders: [] }, privatePart: {} },
    { auditEntries: [{ event: 'workflow_auto_close', actor: 'سیستم', role: 'system', at: now }], nowMs: now }
  );
  assert.equal(rep.staff.some((s) => s.name === 'سیستم' || s.name === 'system'), false);
});

test('v2: دسترسی مرحله‌ای پیش‌فرض بر اساس نقش + قابل ویرایش + ساعات سکوت + Dry-Run مهاجرت', () => {
  assert.ok(getDefaultStageAccessForUser({ role: 'packer' }).includes('stage_1_warehouse'));
  assert.ok(getDefaultStageAccessForUser({ role: 'accountant' }).includes('stage_2_accounting'));
  assert.ok(getDefaultStageAccessForUser({ role: 'staff' }).includes('stage_0_create'));

  // کارمند فروش با مجوز stage_1_warehouse می‌تواند سفارش‌های مرحله انبار را ببیند
  const otherOrd = { id: 'o_x', seller: 'بهار', workflow: { stage: 'awaiting_warehouse' } };
  const fer = { uid: 'u_fer', role: 'staff', name: 'فرشته' };
  assert.equal(isOrderVisibleToUser(otherOrd, fer, null), false);
  assert.equal(isOrderVisibleToUser(otherOrd, fer, { u_fer: ['stage_0_create', 'stage_1_warehouse'] }), true);

  // ساعات سکوت ۲۲ تا ۸ تهران
  const tehran23 = Date.UTC(2026, 0, 1, 19, 30); // 23:00 Tehran
  const tehran12 = Date.UTC(2026, 0, 1, 8, 30);  // 12:00 Tehran
  assert.equal(isQuietHourTehran(tehran23, { quietStartHour: 22, quietEndHour: 8 }), true);
  assert.equal(isQuietHourTehran(tehran12, { quietStartHour: 22, quietEndHour: 8 }), false);

  // Dry-Run مهاجرت
  const mig = analyzeWorkflowMigration({
    publicPart: {
      orders: [
        { id: 'm1', status: 'pending' },
        { id: 'm2', status: 'shipped', barcode: '123456' },
      ],
    },
  });
  assert.equal(mig.totalOrders, 2);
  assert.equal(mig.needsMigration, 2);
  assert.equal(mig.countsByStage.awaiting_warehouse, 1);
  assert.equal(mig.countsByStage.shipped_awaiting_close, 1);
});

test('v2: چرخه on_hold_deposit، تعویض ۴مرحله‌ای و بازگشایی سفارش بسته‌شده', () => {
  const base = { id: 'o_ex', seller: 'فرشته', status: 'pending', workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: [] } };
  const h = applyWorkflowTransition(base, { action: 'hold_deposit', note: 'بیعانه پرداخت شد' }, { role: 'staff', name: 'فرشته' });
  assert.equal(h.ok, true);
  assert.equal(h.toStage, 'on_hold_deposit');

  const rel = applyWorkflowTransition(h.order, { action: 'release_deposit_hold' }, { role: 'staff', name: 'فرشته' });
  assert.equal(rel.ok, true);
  assert.equal(rel.toStage, 'awaiting_warehouse');

  const closedOrd = { id: 'o_cl', seller: 'فرشته', status: 'delivered', workflow: { stage: 'closed', wfVersion: 5, events: [] } };
  const ex1 = applyWorkflowTransition(closedOrd, { action: 'exchange_request', reason: 'تعویض سایز', exchange: { targetSize: '43', priceDiff: 100000 } }, { role: 'staff', name: 'فرشته' });
  assert.equal(ex1.ok, true);
  assert.equal(ex1.toStage, 'shipped_awaiting_close');
  assert.equal(ex1.order.workflow.after_sales.exchange.status, 'requested');

  const ex2 = applyWorkflowTransition(ex1.order, { action: 'exchange_warehouse_check' }, { role: 'packer', name: 'انباردار' });
  assert.equal(ex2.order.workflow.after_sales.exchange.status, 'warehouse_checked');

  const ex3 = applyWorkflowTransition(ex2.order, { action: 'exchange_accounting_approve' }, { role: 'accountant', name: 'حسابدار' });
  assert.equal(ex3.order.workflow.after_sales.exchange.status, 'accounting_approved');

  const ex4 = applyWorkflowTransition(ex3.order, { action: 'exchange_reship', barcode: 'EX99887766' }, { role: 'packer', name: 'انباردار' });
  assert.equal(ex4.order.workflow.after_sales.exchange.status, 'reshipped');
});
