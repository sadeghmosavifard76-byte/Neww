import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  deriveWorkflowStage,
  applyWorkflowTransition,
  computeOverdueInfo,
  stripOrderForPacker,
  isOrderVisibleToUser,
} from '../server/workflowEngine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@wf.test', password: 'Owner-WF-Pass-2026-xK9' };
const ACC = { email: 'acc@wf.test', password: 'Acc-WF-Pass-2026-mP2' };
const STRONG = 'Sample-WF-Pass-1234-ab';

// حداقل PNG 1x1 معتبر برای تست آپلود magic bytes
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
const FAKE_EXE_B64 = Buffer.from('MZ\x90\x00\x03\x00\x00\x00').toString('base64');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-test-'));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
  s.on('error', rej);
});

async function startServer(dataDir) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: path.join(ROOT, 'web'),
    ADMIN_EMAIL: OWNER.email,
    ADMIN_PASSWORD: OWNER.password,
    ACCOUNTANT_EMAIL: ACC.email,
    ACCOUNTANT_PASSWORD: ACC.password,
    STAFF_EMAIL: '',
    STAFF_PASSWORD: '',
    VIEWER_EMAIL: '',
    VIEWER_PASSWORD: '',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    API_RATE_MAX: '100000',
    LINK_RATE_MAX: '100000',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/v1/health`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 80));
    if (i === 99) throw new Error(`server failed to start: ${out}`);
  }
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: {
        'content-type': 'application/json',
        'X-Requested-With': 'EmperorLeatherApp',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status, json, headers: r.headers };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, call, stop };
}

async function login(s, email, password) {
  const r = await s.call('POST', '/api/v1/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

async function makeUser(s, adminTok, { email, name, role }) {
  const c = await s.call('POST', '/api/v1/admin/users', { token: adminTok, body: { email, name, role } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password: STRONG } });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return { id: c.json.user.id, token: a.json.accessToken, name };
}

test('workflowEngine: legacy order compatibility and SLA calculation', () => {
  assert.equal(deriveWorkflowStage({ status: 'pending' }), 'awaiting_warehouse');
  assert.equal(deriveWorkflowStage({ status: 'packing', packed: true }), 'ready_to_pack');
  assert.equal(deriveWorkflowStage({ status: 'shipped', barcode: '12345' }), 'shipped_awaiting_close');
  assert.equal(deriveWorkflowStage({ status: 'delivered' }), 'closed');
  assert.equal(deriveWorkflowStage({ status: 'cancelled' }), 'closed');
  assert.equal(deriveWorkflowStage({ archived: true }), 'closed');

  const now = Date.now();
  const oldOrd = { id: 'o1', workflow: { stage: 'pending_accounting_approval', wfVersion: 1, stageEnteredAt: now - 15 * 3600_000 } };
  const ov = computeOverdueInfo(oldOrd, { pending_accounting_approval: 12 }, now);
  assert.equal(ov.overdue, true);
  assert.equal(ov.limitHours, 12);

  // فروشنده اشتراکی FB
  const shared = { id: 'o_fb', seller: 'FB', workflow: { stage: 'awaiting_warehouse' } };
  assert.equal(isOrderVisibleToUser(shared, { role: 'staff', name: 'فرشته' }), true);
  assert.equal(isOrderVisibleToUser(shared, { role: 'staff', name: 'بهار' }), true);
  assert.equal(isOrderVisibleToUser(shared, { role: 'staff', name: 'بنفشه' }), false);

  // حذف کامل فیلدهای ممنوع برای packer (مبلغ سفارش و رسید غیرمخفی مجاز؛ رسید hideFromPacker و روش پرداخت/پلتفرم/خالص طلب ممنوع)
  const stripped = stripOrderForPacker({
    id: 'o_fin',
    customerName: 'مشتری نمونه',
    city: 'تهران',
    amount: 5000000,
    amountToman: 5000000,
    deposit: 1000000,
    paidAmount: 1000000,
    remaining: 4000000,
    netClaim: 4000000,
    paymentMethod: 'snapppay',
    platform: 'اسنپ‌پی',
    hideReceiptsFromPacker: true,
    paymentReceipt: 'data:image/png;base64,xxx',
    invoice: 'INV-100',
    accounting: { buyCost: 2000000 },
    product: 'کفش چرم',
    workflow: {
      stage: 'with_seller',
      wfVersion: 2,
      events: [{
        id: 'e1',
        action: 'seller_propose_change',
        note: 'مبلغ تغییر کرد',
        attachments: [
          { id: 'wfa_1', kind: 'payment_receipt', hideFromPacker: true },
          { id: 'wfa_2', kind: 'product_photo', hideFromPacker: false },
          { id: 'wfa_3', kind: 'payment_receipt', hideFromPacker: false },
        ],
      }],
    },
  });
  assert.equal(stripped.customerName, 'مشتری نمونه');
  assert.equal(stripped.city, 'تهران');
  assert.equal(stripped.amount, 5000000);
  assert.equal(stripped.amountToman, 5000000);
  assert.equal(stripped.deposit, undefined);
  assert.equal(stripped.remaining, undefined);
  assert.equal(stripped.netClaim, undefined);
  assert.equal(stripped.paymentMethod, undefined);
  assert.equal(stripped.platform, undefined);
  assert.equal(stripped.paymentReceipt, undefined);
  assert.equal(stripped.invoice, undefined);
  assert.equal(stripped.accounting, undefined);
  assert.equal(stripped.workflow.events[0].note, '');
  assert.equal(stripped.workflow.events[0].attachments.length, 1);
  assert.equal(stripped.workflow.events[0].attachments[0].kind, 'product_photo');
  assert.ok(stripped.workflow.events[0].attachments.every((a) => a.hideFromPacker !== true));

  // رد پرش غیرمجاز در state machine
  const badJump = applyWorkflowTransition(
    { id: 'o_jump', seller: 'فرشته', workflow: { stage: 'awaiting_warehouse', wfVersion: 1, events: [] } },
    { action: 'dispatch_ship', barcode: '99999', expectedWfVersion: 1 },
    { role: 'packer', name: 'انباردار' }
  );
  assert.equal(badJump.ok, false);
  assert.equal(badJump.status, 400);
});

test('workflow API E2E: RBAC, packer privacy, seller isolation, broadcast takeover, attachments, 409 conflict & immutable history', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await login(s, OWNER.email, OWNER.password);
    const acc = await login(s, ACC.email, ACC.password);
    const packer = await makeUser(s, admin.accessToken, { email: 'packer@wf.test', name: 'مسئول انبار', role: 'packer' });
    const fereshte = await makeUser(s, admin.accessToken, { email: 'fereshte@wf.test', name: 'فرشته', role: 'staff' });
    const bahar = await makeUser(s, admin.accessToken, { email: 'bahar@wf.test', name: 'بهار', role: 'staff' });

    // ثبت دو سفارش توسط مدیر (یکی برای فرشته، یکی برای بهار)
    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        publicPart: {
          schemaVersion: 5,
          orders: [
            {
              id: 'ord_f1',
              oc: 2001,
              customerName: 'مشتری محرمانه فرشته',
              phone: '09120001111',
              address: 'تهران خیابان ولیعصر پلاک ۱۲',
              postalCode: '1415511111',
              product: 'کفش کلاسیک مشکی',
              color: 'مشکی',
              size: '42',
              amount: 4500000,
              amountToman: 4500000,
              deposit: 1000000,
              paidAmount: 1000000,
              remaining: 3500000,
              paymentReceipt: 'receipt-secret-img',
              invoice: 'INV-2001',
              seller: 'فرشته',
              sellerUserId: fereshte.id,
              status: 'pending',
              accounting: { buyCost: 2200000 },
            },
            {
              id: 'ord_b1',
              oc: 2002,
              customerName: 'مشتری محرمانه بهار',
              phone: '09120002222',
              address: 'اصفهان خیابان چهارباغ',
              postalCode: '8146522222',
              product: 'کیف چرم عسلی',
              color: 'عسلی',
              size: 'تک‌سایز',
              amount: 6000000,
              seller: 'بهار',
              sellerUserId: bahar.id,
              status: 'pending',
            },
          ],
          parcels: [{ id: 'p_f1', orderId: 'ord_f1', barcode: '123456', postageCost: 95000, phone: '09120001111' }],
          linkOrders: [{ id: 'l_f1', seller: 'فرشته', sellerUserId: fereshte.id, phone: '09120001111', amount: 4500000, receipt: 'secret' }],
        },
        privatePart: { customers: [{ id: 'c1', name: 'محرمانه' }], accData: { accounts: [{ id: 'a1', balance: 99 }] } },
      },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    // ۱) حریم خصوصی سخت‌گیرانه‌ی packer در snapshot و link-orders
    const pSnap = await s.call('GET', '/api/v1/sync/snapshot', { token: packer.token });
    assert.equal(pSnap.status, 200);
    const pOrd = pSnap.json.publicPart.orders.find((o) => o.id === 'ord_f1');
    assert.equal(pOrd.phone, '***');
    assert.equal(pOrd.address, '***');
    assert.equal(pOrd.postalCode, '***');
    assert.equal(pOrd.amount, 4500000);
    assert.equal(pOrd.amountToman, 4500000);
    assert.equal(pOrd.customerName, 'مشتری محرمانه فرشته');
    assert.equal(pOrd.deposit, undefined);
    assert.equal(pOrd.paidAmount, undefined);
    assert.equal(pOrd.remaining, undefined);
    assert.equal(pOrd.accounting, undefined);
    assert.equal(pSnap.json.publicPart.parcels[0].postageCost, undefined);
    assert.equal(pSnap.json.privatePart.customers, undefined);
    assert.equal(pSnap.json.privatePart.accData, undefined);
    assert.equal(pSnap.json.privatePart.supportChat, undefined);

    const pLinks = await s.call('GET', '/api/v1/link-orders', { token: packer.token });
    assert.equal(pLinks.status, 200);
    assert.equal(pLinks.json.linkOrders[0].amount, 4500000);
    assert.equal(pLinks.json.linkOrders[0].phone, '***');

    // ۲) تفکیک مالکیت فروشنده‌ها در sync/snapshot (فرشته فقط سفارش خودش را می‌بیند، بهار فقط خودش را)
    const fSnap = await s.call('GET', '/api/v1/sync/snapshot', { token: fereshte.token });
    assert.equal(fSnap.json.publicPart.orders.length, 1);
    assert.equal(fSnap.json.publicPart.orders[0].id, 'ord_f1');
    const bSnap = await s.call('GET', '/api/v1/sync/snapshot', { token: bahar.token });
    assert.equal(bSnap.json.publicPart.orders.length, 1);
    assert.equal(bSnap.json.publicPart.orders[0].id, 'ord_b1');

    // بهار حق دسترسی مستقیم به پرونده فرشته را ندارد (403)
    const bPeek = await s.call('GET', '/api/v1/workflow/orders/ord_f1', { token: bahar.token });
    assert.equal(bPeek.status, 403);

    // ۳) امنیت آپلود فایل: رد SVG و EXE، پذیرش PNG معتبر
    const badSvg = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_f1', kind: 'product_photo', fileName: 'xss.svg', dataBase64: FAKE_SVG_B64 },
    });
    assert.equal(badSvg.status, 400);
    const badExe = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_f1', kind: 'product_photo', fileName: 'bad.png', dataBase64: FAKE_EXE_B64 },
    });
    assert.equal(badExe.status, 400);
    const goodPhoto = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_f1', kind: 'product_photo', fileName: 'shoe.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(goodPhoto.status, 201);
    const photoId = goodPhoto.json.attachment.id;

    // انباردار حق آپلود رسید پرداخت ندارد
    const pUploadRec = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_f1', kind: 'payment_receipt', fileName: 'rec.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(pUploadRec.status, 403);

    // ۴) عدم تأیید انبار با عکس محصول → ایجاد اعلان عمومی فقط‌محصول برای همه‌ی فروشنده‌ها
    const rej = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: packer.token,
      body: {
        action: 'warehouse_reject',
        reason: 'خرابی یا زدگی کالا',
        note: 'رویه کفش خط دارد، عکس ضمیمه شد.',
        attachmentIds: [photoId],
        expectedWfVersion: 1,
      },
    });
    assert.equal(rej.status, 200, JSON.stringify(rej.json));
    assert.equal(rej.json.workflow.stage, 'with_seller');
    assert.equal(rej.json.workflow.wfVersion, 2);

    // بررسی قفل نسخه خوش‌بینانه (409 WF_CONFLICT)
    const stale = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: fereshte.token,
      body: { action: 'seller_reply', note: 'تست تداخل', expectedWfVersion: 1 },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'WF_CONFLICT');

    // بهار اعلان عمومی انبار را فقط با اطلاعات محصول می‌بیند (بدون نام/شماره/آدرس/مبلغ مشتری)
    const bBc = await s.call('GET', '/api/v1/workflow/broadcasts', { token: bahar.token });
    assert.equal(bBc.status, 200);
    assert.equal(bBc.json.broadcasts.length, 1);
    const bc = bBc.json.broadcasts[0];
    assert.equal(bc.product, 'کفش کلاسیک مشکی');
    assert.equal(bc.responsibleSeller, 'فرشته');
    assert.equal(bc.customerName, undefined);
    assert.equal(bc.phone, undefined);
    assert.equal(bc.address, undefined);
    assert.equal(bc.amount, undefined);
    assert.equal(bc.photos.length, 1);

    // بهار عکس محصولِ اعلان عمومی را با توکن می‌بیند، اما بدون توکن 401 می‌گیرد
    const unauthImg = await fetch(`${s.base}${bc.photos[0].url}`);
    assert.equal(unauthImg.status, 401);
    const authImg = await fetch(`${s.base}${bc.photos[0].url}`, { headers: { Authorization: `Bearer ${bahar.token}` } });
    assert.equal(authImg.status, 200);

    // ۵) بهار درخواست «من پیگیری می‌کنم» می‌دهد و حسابدار تأیید می‌کند
    const tReq = await s.call('POST', '/api/v1/workflow/orders/ord_f1/takeover-request', {
      token: bahar.token,
      body: { note: 'مشتری با من در تماس است' },
    });
    assert.equal(tReq.status, 200);
    const tDec = await s.call('POST', '/api/v1/workflow/orders/ord_f1/takeover-decide', {
      token: acc.accessToken,
      body: { approve: true, note: 'واگذار شد' },
    });
    assert.equal(tDec.status, 200);
    assert.equal(tDec.json.order.seller, 'بهار');

    // حالا بهار مالک است و فرشته دیگر به این سفارش دسترسی ندارد (403)
    const fAfter = await s.call('GET', '/api/v1/workflow/orders/ord_f1', { token: fereshte.token });
    assert.equal(fAfter.status, 403);

    // ۶) بهار رسید پرداخت (مخفی از بسته‌بند و معمولی) آپلود می‌کند → packer مخفی را 403 و معمولی را 200 می‌گیرد!
    const recUp = await s.call('POST', '/api/v1/workflow/attachments', {
      token: bahar.token,
      body: { orderId: 'ord_f1', kind: 'payment_receipt', fileName: 'diff-receipt.png', dataBase64: TINY_PNG_B64, hideFromPacker: true },
    });
    assert.equal(recUp.status, 201);
    const recId = recUp.json.attachment.id;

    const pDownloadRec = await fetch(`${s.base}/api/v1/workflow/attachments/${recId}`, {
      headers: { Authorization: `Bearer ${packer.token}` },
    });
    assert.equal(pDownloadRec.status, 403);

    const recPubUp = await s.call('POST', '/api/v1/workflow/attachments', {
      token: bahar.token,
      body: { orderId: 'ord_f1', kind: 'payment_receipt', fileName: 'open-receipt.png', dataBase64: TINY_PNG_B64, hideFromPacker: false },
    });
    assert.equal(recPubUp.status, 201);
    const pDownloadPubRec = await fetch(`${s.base}/api/v1/workflow/attachments/${recPubUp.json.attachment.id}`, {
      headers: { Authorization: `Bearer ${packer.token}` },
    });
    assert.equal(pDownloadPubRec.status, 403, 'طبق تصمیم نسخه ۲ رسید پرداخت حتی با hideFromPacker:false برای بسته‌بند مسدود است');

    const bOrder = await s.call('GET', '/api/v1/workflow/orders/ord_f1', { token: bahar.token });
    const prop = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: bahar.token,
      body: {
        action: 'seller_propose_change',
        note: 'توافق با مدل قهوه‌ای با اختلاف ۲۰۰ هزار',
        proposedChange: { product: 'کفش کلاسیک قهوه‌ای', color: 'قهوه‌ای', size: '42', priceDiff: 200000 },
        attachmentIds: [recId],
        expectedWfVersion: bOrder.json.workflow.wfVersion,
      },
    });
    assert.equal(prop.status, 200);
    assert.equal(prop.json.workflow.stage, 'pending_accounting_approval');

    // ۷) حسابدار تأیید می‌کند → بررسی مجدد انبار → تأیید انبار → تأیید مالی اولیه → ارسال → بستن نهایی
    const aApp = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_approve', note: 'تأیید واریز مابه‌التفاوت', expectedWfVersion: prop.json.workflow.wfVersion },
    });
    assert.equal(aApp.status, 200);
    assert.equal(aApp.json.workflow.stage, 'awaiting_warehouse_recheck');
    assert.equal(aApp.json.order.amountToman, 4700000);

    const wApp = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: packer.token,
      body: { action: 'warehouse_approve', expectedWfVersion: aApp.json.workflow.wfVersion },
    });
    assert.equal(wApp.status, 200);
    assert.equal(wApp.json.workflow.stage, 'awaiting_accounting_review');

    const aVerify = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_verify_order', note: 'تأیید مالی برای ارسال', expectedWfVersion: wApp.json.workflow.wfVersion },
    });
    assert.equal(aVerify.status, 200);
    assert.equal(aVerify.json.workflow.stage, 'ready_to_pack');

    const disp = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: packer.token,
      body: { action: 'dispatch_ship', carrierId: 'post', barcode: '998877665544332211001122', expectedWfVersion: aVerify.json.workflow.wfVersion },
    });
    assert.equal(disp.status, 200);
    assert.equal(disp.json.workflow.stage, 'shipped_awaiting_close');

    const cls = await s.call('POST', '/api/v1/workflow/orders/ord_f1/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_close', note: 'تحویل و تسویه کامل', expectedWfVersion: disp.json.workflow.wfVersion },
    });
    assert.equal(cls.status, 200);
    assert.equal(cls.json.workflow.stage, 'closed');
    assert.ok(cls.json.workflow.events.length >= 7, 'همه‌ی رویدادها در تاریخچه تغییرناپذیر ثبت شده‌اند');

    // ۸) تنظیمات SLA: فروشنده/انباردار 403، حسابدار/مدیر 200
    assert.equal((await s.call('PUT', '/api/v1/workflow/settings', { token: packer.token, body: { sla: { awaiting_warehouse: 10 } } })).status, 403);
    assert.equal((await s.call('PUT', '/api/v1/workflow/settings', { token: bahar.token, body: { sla: { awaiting_warehouse: 10 } } })).status, 403);
    const slaOk = await s.call('PUT', '/api/v1/workflow/settings', { token: acc.accessToken, body: { sla: { awaiting_warehouse: 10, pending_accounting_approval: 6 } } });
    assert.equal(slaOk.status, 200);
    assert.equal(slaOk.json.sla.awaiting_warehouse, 10);
    assert.equal(slaOk.json.sla.pending_accounting_approval, 6);

    // ۹) تاریخچه تغییرناپذیر: فروشنده نمی‌تواند از مسیر sync تاریخچه گردش‌کار را پاک کند
    const bLatest = await s.call('GET', '/api/v1/sync/snapshot', { token: bahar.token });
    const tamper = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: bahar.token,
      body: {
        expectedRev: bLatest.json.rev,
        publicPart: {
          orders: [{ ...bLatest.json.publicPart.orders.find((o) => o.id === 'ord_f1'), workflow: { stage: 'closed', events: [] } }],
        },
        delta: true,
      },
    });
    assert.equal(tamper.status, 200);
    const admVerify = await s.call('GET', '/api/v1/workflow/orders/ord_f1', { token: admin.accessToken });
    assert.ok(admVerify.json.workflow.events.length >= 7, 'فروشنده نتوانست تاریخچه گردش‌کار را دستکاری کند');

    // ۱۰) مرحله ۹: آپلود فاکتور توسط فروشنده مالک (201) و مخفی‌ماندن از بسته‌بند، آپلود فاکتور ارسال توسط بسته‌بند (201) با مسدودماندن رسید پرداخت (403)
    const seed2 = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: {
        expectedRev: admVerify.json.rev || (await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken })).json.rev,
        delta: true,
        publicPart: {
          orders: [
            {
              id: 'ord_s9',
              oc: 2009,
              customerName: 'مشتری تست مرحله نه',
              phone: '09123334444',
              address: 'تهران',
              product: 'کفش چرم',
              color: 'قهوه‌ای',
              size: '43',
              amount: 3000000,
              amountToman: 3000000,
              seller: 'فرشته',
              sellerUserId: fereshte.id,
              status: 'pending',
            },
          ],
        },
      },
    });
    assert.equal(seed2.status, 200);

    const selInv = await s.call('POST', '/api/v1/workflow/attachments', {
      token: fereshte.token,
      body: { orderId: 'ord_s9', kind: 'invoice', fileName: 'seller-inv.png', dataBase64: TINY_PNG_B64, hideFromPacker: true },
    });
    assert.equal(selInv.status, 201);
    const pHiddenInv = await fetch(`${s.base}/api/v1/workflow/attachments/${selInv.json.attachment.id}`, {
      headers: { Authorization: `Bearer ${packer.token}` },
    });
    assert.equal(pHiddenInv.status, 403);

    // بسته‌بند می‌تواند فاکتور خرید/فروش ارسال را بارگذاری کند اما رسید پرداخت همچنان 403 است
    const pkInv = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_s9', kind: 'invoice', fileName: 'dispatch-inv.png', dataBase64: TINY_PNG_B64, hideFromPacker: true },
    });
    assert.equal(pkInv.status, 201);
    assert.equal(pkInv.json.attachment.hideFromPacker, false);
    const pkRecBlocked = await s.call('POST', '/api/v1/workflow/attachments', {
      token: packer.token,
      body: { orderId: 'ord_s9', kind: 'payment_receipt', fileName: 'blocked.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(pkRecBlocked.status, 403);

    // چرخه استرداد وجه با رسید حسابدار و ثبت invoiceIds در ارسال
    const wRej9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: packer.token,
      body: { action: 'warehouse_reject', reason: 'ناموجود در انبار', note: 'تعویض با مدل ارزان‌تر', expectedWfVersion: 1 },
    });
    assert.equal(wRej9.status, 200);
    const sProp9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: fereshte.token,
      body: {
        action: 'seller_propose_change',
        note: 'تعویض با مدل ارزان‌تر و استرداد مابه‌التفاوت',
        proposedChange: { product: 'کفش سبک', color: 'مشکی', size: '43', diffKind: 'refund', priceDiff: 300000 },
        attachmentIds: [selInv.json.attachment.id],
        expectedWfVersion: wRej9.json.workflow.wfVersion,
      },
    });
    assert.equal(sProp9.status, 200);
    assert.equal(sProp9.json.workflow.proposedChange.diffKind, 'refund');
    assert.equal(sProp9.json.workflow.proposedChange.priceDiff, -300000);
    assert.deepEqual(sProp9.json.workflow.proposedChange.invoiceIds, [selInv.json.attachment.id]);

    const accRec = await s.call('POST', '/api/v1/workflow/attachments', {
      token: acc.accessToken,
      body: { orderId: 'ord_s9', kind: 'payment_receipt', fileName: 'refund-paid.png', dataBase64: TINY_PNG_B64, hideFromPacker: true },
    });
    assert.equal(accRec.status, 201);
    const aApp9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: acc.accessToken,
      body: {
        action: 'accountant_approve',
        note: 'استرداد ۳۰۰ هزار انجام شد',
        attachmentIds: [accRec.json.attachment.id],
        expectedWfVersion: sProp9.json.workflow.wfVersion,
      },
    });
    assert.equal(aApp9.status, 200);
    assert.equal(aApp9.json.order.amountToman, 2700000);

    const wApp9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: packer.token,
      body: { action: 'warehouse_approve', expectedWfVersion: aApp9.json.workflow.wfVersion },
    });
    assert.equal(wApp9.status, 200);
    assert.equal(wApp9.json.workflow.stage, 'awaiting_accounting_review');
    const aVer9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: acc.accessToken,
      body: { action: 'accountant_verify_order', note: 'تأیید مالی سفارش تعویض‌شده', expectedWfVersion: wApp9.json.workflow.wfVersion },
    });
    assert.equal(aVer9.status, 200);
    assert.equal(aVer9.json.workflow.stage, 'ready_to_pack');
    const disp9 = await s.call('POST', '/api/v1/workflow/orders/ord_s9/transition', {
      token: packer.token,
      body: {
        action: 'dispatch_ship',
        carrierId: 'post',
        barcode: '554433221100998877665544',
        attachmentIds: [pkInv.json.attachment.id],
        expectedWfVersion: aVer9.json.workflow.wfVersion,
      },
    });
    assert.equal(disp9.status, 200);
    assert.deepEqual(disp9.json.workflow.freightInfo.invoiceIds, [pkInv.json.attachment.id]);
  } finally {
    await s.stop();
  }
});

test('ثبت سفارش جدید از sync: شمارهٔ سفارش یکتا از سرور، amount ناخالص و تخفیف جدا، وضعیت اولیه اجباری', async () => {
  const s = await startServer(tmp());
  try {
    const admin = await login(s, OWNER.email, OWNER.password);
    const fereshte = await makeUser(s, admin.accessToken, { email: 'fereshte-reg@wf.test', name: 'فرشته', role: 'staff' });
    const rev0 = (await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken })).json.rev;
    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: { expectedRev: rev0, delta: true, publicPart: { orders: [{ id: 'ord_old', oc: 4001, customerName: 'قدیمی', phone: '09120000001', product: 'کفش', amount: 1000000, seller: 'بهار', status: 'pending' }] } },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    const rev1 = (await s.call('GET', '/api/v1/sync/snapshot', { token: fereshte.token })).json.rev;
    const push = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: fereshte.token,
      body: {
        expectedRev: rev1,
        delta: true,
        publicPart: {
          orders: [{
            id: 'ord_new', oc: 4001, customerName: 'مشتری جدید', phone: '09120000002', product: 'کیف',
            lines: [{ lineId: 'ord_new_ln_1', name: 'کیف', qty: 2, unitPrice: 1000000 }],
            discountAmount: 200000, paidAmount: 500000, seller: 'فرشته', sellerUserId: fereshte.id,
            status: 'shipped', packed: true, shipStatus: 'shipped', barcode: '123456',
          }],
        },
      },
    });
    assert.equal(push.status, 200, JSON.stringify(push.json));
    const snap = await s.call('GET', '/api/v1/sync/snapshot', { token: admin.accessToken });
    const orders = snap.json.publicPart.orders;
    const o = orders.find((x) => x.id === 'ord_new');
    assert.ok(o, 'سفارش جدید ذخیره شد');
    assert.ok(Number(o.oc) > 4001, `شمارهٔ تکراری باید عوض شود، گرفت: ${o.oc}`);
    assert.equal(new Set(orders.map((x) => x.oc)).size, orders.length, 'شماره‌ها یکتا');
    assert.equal(o.amount, 2000000, 'amount باید ناخالص (قبل از تخفیف) باشد');
    assert.equal(o.discountAmount, 200000);
    assert.equal(o.remaining, 1300000);
    assert.equal(o.status, 'pending');
    assert.equal(o.packed, false);
    assert.equal(o.barcode, undefined);
    assert.equal(o.workflow.stage, 'awaiting_warehouse');
  } finally {
    await s.stop();
  }
});
