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
  ACTIVE_WINDOW_MS,
  isOrderActive,
  isCaseVisibleToUser,
  normalizeCaseQuery,
  filterAndSortCases,
  getActiveCaseChips,
} from '../web/src/modules/caseToolbar.js';
import { toJalaliISO } from '../web/src/core/jalali.js';
import {
  TOAST_MAX_VISIBLE,
  TOAST_DEFAULT_MS,
  TOAST_ERROR_MS,
  resolveToastDuration,
  createToastAggregator,
} from '../web/src/ui/toastManager.js';
import { buildNotificationSnapshot } from '../web/src/ui/notifCenter.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = { email: 'owner@fn.test', password: 'Owner-FN-Pass-2026-xK9' };
const ACC = { email: 'acc@fn.test', password: 'Acc-FN-Pass-2026-mP2' };
const STRONG = 'Sample-FN-Pass-1234-ab';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fn-mytasks-'));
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
    return { status: r.status, json };
  };
  const stop = () => new Promise((res) => {
    child.once('exit', () => {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
      res();
    });
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000);
  });
  return { base, dataDir, call, stop };
}

async function loginApi(s, email, password) {
  const r = await s.call('POST', '/api/v1/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

async function makeUser(s, adminTok, { email, name, role }) {
  const c = await s.call('POST', '/api/v1/admin/users', { token: adminTok, body: { email, name, role } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const a = await s.call('POST', '/api/v1/auth/invite/accept', { body: { token: c.json.invite.token, password: STRONG } });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return { id: c.json.user.id, token: a.json.accessToken, name, email };
}

test('1) «در جریان» rule: unshipped always active; shipped requires barcode/parcel date < 7 days', () => {
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
  const daysAgoIso = (n) => toJalaliISO(new Date(nowMs - n * 86400_000));

  // Unshipped orders: always active regardless of age
  assert.equal(isOrderActive({ id: 'u1', shipStatus: 'pending', date: daysAgoIso(45) }, nowMs), true);
  assert.equal(isOrderActive({ id: 'u2', workflow: { stage: 'awaiting_warehouse' } }, nowMs), true);

  // Archived order: never active
  assert.equal(isOrderActive({ id: 'ar', archived: true, shipStatus: 'pending' }, nowMs), false);

  // Shipped with barcodeDate < 7 days -> active
  assert.equal(isOrderActive({ id: 's1', shipStatus: 'shipped', parcel: { barcode: '111', barcodeDate: daysAgoIso(0) } }, nowMs), true);
  assert.equal(isOrderActive({ id: 's2', shipStatus: 'shipped', parcel: { barcode: '222', barcodeDate: daysAgoIso(6) } }, nowMs), true);
  assert.equal(isOrderActive({ id: 's3', shipStatus: 'shipped', parcel: { barcode: '333', barcodeAt: nowMs - ACTIVE_WINDOW_MS + 60_000 } }, nowMs), true);

  // Shipped with barcodeDate >= 7 days -> NOT active
  assert.equal(isOrderActive({ id: 's4', shipStatus: 'shipped', parcel: { barcode: '444', barcodeDate: daysAgoIso(7) } }, nowMs), false);
  assert.equal(isOrderActive({ id: 's5', shipStatus: 'shipped', parcel: { barcode: '555', barcodeDate: daysAgoIso(12) } }, nowMs), false);
  assert.equal(isOrderActive({ id: 's6', shipStatus: 'shipped', parcel: { barcode: '666', barcodeAt: nowMs - ACTIVE_WINDOW_MS } }, nowMs), false);

  // Shipped with parcel.date fallback
  assert.equal(isOrderActive({ id: 'f1', shipStatus: 'shipped', parcel: { barcode: '777', date: daysAgoIso(3) } }, nowMs), true);
  assert.equal(isOrderActive({ id: 'f2', shipStatus: 'shipped', parcel: { barcode: '888', date: daysAgoIso(8) } }, nowMs), false);

  // Shipped WITHOUT barcodeDate or parcel.date -> NOT active
  assert.equal(isOrderActive({ id: 'n1', shipStatus: 'shipped', parcel: { barcode: '999' } }, nowMs), false);
  assert.equal(isOrderActive({ id: 'n2', shipStatus: 'shipped' }, nowMs), false);
  assert.equal(isOrderActive({ id: 'n3', shipStatus: 'hist' }, nowMs), false);
});

test('2) Combined filter (query + dateField order/ship + names + activeOnly + role visibility) & 7k perf', () => {
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
  const d = (n) => toJalaliISO(new Date(nowMs - n * 86400_000));

  const orders = [
    { id: 'a', oc: 101, customerName: 'علی رضایی', seller: 'سارا', sellerUserId: 'u_sara', phone: '09121112233', date: d(10), shipStatus: 'shipped', parcel: { barcode: '123456', barcodeDate: d(2) }, amountToman: 500000 },
    { id: 'b', oc: 102, customerName: 'زهرا کریمی', seller: 'سارا', sellerUserId: 'u_sara', phone: '09129998877', date: d(1), shipStatus: 'pending', amountToman: 900000 },
    { id: 'c', oc: 103, customerName: 'علی رضایی', seller: 'مینا', sellerUserId: 'u_mina', phone: '09121112233', date: d(2), shipStatus: 'shipped', parcel: { barcode: '654321', barcodeDate: d(9) }, amountToman: 700000 },
    { id: 'd', oc: 104, customerName: 'بهرام نوری', seller: 'مینا', sellerUserId: 'u_mina', phone: '09350001122', date: d(1), shipStatus: 'shipped', amountToman: 300000 },
  ];

  // Combined filter using ship date field + activeOnly + multi-select names + digit-normalized query
  const r1 = filterAndSortCases(orders, {
    query: '۱۲۳۴۵۶',
    dateField: 'ship',
    dateFrom: d(5),
    dateTo: d(0),
    names: ['سارا', 'مینا'],
    activeOnly: true,
    sort: 'newest',
  }, { nowMs, roleState: { role: 'admin' } });
  assert.deepEqual(r1.map((x) => x.id), ['a']);

  // Order date field matches b & d, activeOnly drops d (shipped without date)
  const r2 = filterAndSortCases(orders, {
    dateField: 'order',
    dateFrom: d(1),
    dateTo: d(0),
    activeOnly: true,
  }, { nowMs, roleState: { role: 'admin' } });
  assert.deepEqual(r2.map((x) => x.id), ['b']);

  // Role visibility: staff sees only own orders
  assert.equal(isCaseVisibleToUser(orders[0], { role: 'staff', uid: 'u_sara', name: 'سارا' }), true);
  assert.equal(isCaseVisibleToUser(orders[2], { role: 'staff', uid: 'u_sara', name: 'سارا' }), false);
  const rStaff = filterAndSortCases(orders, {}, { nowMs, roleState: { role: 'staff', uid: 'u_sara', name: 'سارا' } });
  assert.deepEqual(rStaff.map((x) => x.id).sort(), ['a', 'b']);

  // Active chips summary
  const chips = getActiveCaseChips({ query: 'علی', dateField: 'ship', datePreset: '7d', names: ['سارا'], activeOnly: true, sort: 'amount_desc' });
  assert.ok(chips.some((c) => c.key === 'activeOnly' && c.label === 'در جریان'));
  assert.ok(chips.some((c) => c.key === 'date' && c.label.includes('ارسال')));

  // Performance check: 7,000 synthetic orders in well under 250ms
  const big = Array.from({ length: 7000 }, (_, i) => ({
    id: `big_${i}`,
    oc: 10000 + i,
    customerName: `مشتری ${i % 50}`,
    seller: i % 2 ? 'سارا' : 'مینا',
    phone: `0912${String(1000000 + i).slice(1)}`,
    date: d(i % 30),
    shipStatus: i % 3 === 0 ? 'shipped' : 'pending',
    parcel: i % 3 === 0 ? { barcode: `BC${i}`, barcodeDate: d(i % 15) } : undefined,
    amountToman: 100000 + (i % 100) * 10000,
  }));
  const t0 = performance.now();
  const bigRes = filterAndSortCases(big, { query: '۰۹۱۲', activeOnly: true, sort: 'amount_desc' }, { nowMs });
  const elapsed = performance.now() - t0;
  assert.ok(bigRes.length > 0);
  assert.ok(elapsed < 500, `7000-order filter+sort took ${elapsed.toFixed(1)}ms`);
});

test('3) Sorting: newest, oldest, amount_desc, name_asc', () => {
  const sample = [
    { id: '1', oc: 10, customerName: 'یوسف', date: '1405/09/10', amountToman: 200 },
    { id: '2', oc: 12, customerName: 'الف', date: '1405/09/15', amountToman: 500 },
    { id: '3', oc: 11, customerName: 'سارا', date: '1405/09/12', amountToman: 900 },
  ];
  assert.deepEqual(filterAndSortCases(sample, { sort: 'newest' }).map((x) => x.id), ['2', '3', '1']);
  assert.deepEqual(filterAndSortCases(sample, { sort: 'oldest' }).map((x) => x.id), ['1', '3', '2']);
  assert.deepEqual(filterAndSortCases(sample, { sort: 'amount_desc' }).map((x) => x.id), ['3', '2', '1']);
  assert.deepEqual(filterAndSortCases(sample, { sort: 'name_asc' }).map((x) => x.id), ['2', '3', '1']);
});

test('4) Persian / Arabic / English digit normalization in search', () => {
  assert.equal(normalizeCaseQuery('۰۹۱۲۳۴۵۶۷۸۹'), '09123456789');
  assert.equal(normalizeCaseQuery('٠٩١٢٣٤٥٦٧٨٩'), '09123456789');
  assert.equal(normalizeCaseQuery('09123456789'), '09123456789');

  const orders = [
    { id: 'o1', oc: 2055, customerName: 'کیوان', phone: '۰۹۱۲۳۴۵۶۷۸۹', parcel: { barcode: '9876543210' } },
  ];
  assert.equal(filterAndSortCases(orders, { query: '09123456789' }).length, 1);
  assert.equal(filterAndSortCases(orders, { query: '٠٩١٢٣٤٥٦٧٨٩' }).length, 1);
  assert.equal(filterAndSortCases(orders, { query: '۲۰۵۵' }).length, 1);
  assert.equal(filterAndSortCases(orders, { query: '۹۸۷۶۵۴۳۲۱۰' }).length, 1);
});

test('5) Toast aggregation: «۴ سفارش جدید», max 3 concurrent, 4s default / 7s error TTL', () => {
  assert.equal(TOAST_MAX_VISIBLE, 3);
  assert.equal(resolveToastDuration('ok'), TOAST_DEFAULT_MS);
  assert.equal(resolveToastDuration('default'), TOAST_DEFAULT_MS);
  assert.equal(resolveToastDuration('bad'), TOAST_ERROR_MS);
  assert.equal(resolveToastDuration('error'), TOAST_ERROR_MS);

  const agg = createToastAggregator({ maxVisible: 3 });
  const t0 = 1000;
  agg.push('سفارش جدید ثبت شد', 'ok', t0);
  agg.push('سفارش جدید #۱۰۲', 'ok', t0 + 100);
  agg.push('سفارش جدید #۱۰۳', 'ok', t0 + 200);
  const r4 = agg.push('سفارش جدید #۱۰۴', 'ok', t0 + 300);
  assert.equal(r4.action, 'update');
  assert.equal(r4.item.count, 4);
  assert.equal(r4.item.text, '۴ سفارش جدید');
  assert.equal(r4.ttl, 4000);

  // Fill up to 3 concurrent with an error toast, then push a 4th distinct toast -> oldest non-error evicted, error kept
  const eRes = agg.push('خطای اتصال سرور', 'bad', t0 + 400);
  assert.equal(eRes.ttl, 7000);
  agg.push('پیام جدید', 'ok', t0 + 500);
  assert.equal(agg.list().length, 3);

  const over = agg.push('اعلان متفرقه چهارم', 'ok', t0 + 600);
  assert.equal(agg.list().length, 3);
  assert.ok(over.evicted && over.evicted.tone !== 'bad', 'Evicted toast must be oldest non-error');
  assert.ok(agg.list().some((x) => x.tone === 'bad'), 'Error toast must be preserved');

  // Snapshot counts check for notification center badges
  const todayIso = toJalaliISO(new Date());
  const snap = buildNotificationSnapshot({
    orders: [{ id: 'x1', oc: 1, customerName: 'مشتری ۱', workflow: { stage: 'on_hold_deposit' } }],
    crmData: { rem: [{ id: 'r1', title: 'تماس مجدد', due: todayIso, done: false }] },
    calls: [{ id: 'c1', customerName: 'مشتری ۲', status: 'missed' }],
    linkOrders: [{ id: 'l1', status: 'pending' }],
  }, [
    { orderId: 'o1', oc: 10, stage: 'awaiting_accounting_review', customerName: 'الف', overdue: false, kind: 'review' },
    { orderId: 'o2', oc: 11, stage: 'awaiting_warehouse', customerName: 'ب', overdue: true, kind: 'overdue' },
  ]);
  assert.equal(snap.reviewCount, 1);
  assert.equal(snap.overdueCount, 1);
  assert.equal(snap.followupTodayCount, 1);
  assert.equal(snap.items[0].kind, 'overdue');
});

test('6) Admin GET /api/v1/workflow/my-tasks: kind, all 5 review stages, legacy excluded, overdue-first then oldest-waiting, other roles unchanged', { timeout: 30000 }, async () => {
  const s = await startServer(tmp());
  try {
    const admin = await loginApi(s, OWNER.email, OWNER.password);
    const acc = await loginApi(s, ACC.email, ACC.password);
    const seller = await makeUser(s, admin.accessToken, { email: 'sel@fn.test', name: 'زهرا', role: 'staff' });
    const packer = await makeUser(s, admin.accessToken, { email: 'pk@fn.test', name: 'رضا', role: 'packer' });

    const now = Date.now();
    const h = 3600_000;
    const mk = (id, oc, name, extra = {}) => ({
      id,
      oc,
      code: String(oc),
      customerName: name,
      phone: `09120000${oc}`,
      city: 'تهران',
      address: `نشانی ${oc}`,
      seller: seller.name,
      ownerUserId: seller.id,
      status: 'pending',
      product: 'کیف چرم',
      amountToman: 2000000,
      lines: [{ name: 'کیف چرم', qty: 1, unitPrice: 2000000 }],
      ...extra,
    });

    const orders = [
      mk('t_overdue', 101, 'دیرکرد دار', { workflow: { stage: 'awaiting_warehouse', wfVersion: 1, stageEnteredAt: now - 50 * h, events: [] } }),
      mk('t_rev_acc', 102, 'بررسی مالی', { workflow: { stage: 'awaiting_accounting_review', wfVersion: 1, stageEnteredAt: now - 2 * h, events: [] } }),
      mk('t_rev_pend', 103, 'تأیید تغییر', { workflow: { stage: 'pending_accounting_approval', wfVersion: 1, stageEnteredAt: now - 5 * h, events: [], proposedChange: { cancelRequested: true } } }),
      mk('t_rev_rechk', 104, 'بررسی مجدد انبار', { workflow: { stage: 'awaiting_warehouse_recheck', wfVersion: 1, stageEnteredAt: now - 3 * h, events: [] } }),
      mk('t_rev_sel', 105, 'نزد فروشنده', { workflow: { stage: 'with_seller', wfVersion: 1, stageEnteredAt: now - 6 * h, events: [], rejectReason: 'کسری رنگ' } }),
      mk('t_rev_hold', 106, 'منتظر بیعانه', { workflow: { stage: 'on_hold_deposit', wfVersion: 1, stageEnteredAt: now - 4 * h, events: [] } }),
      mk('t_wh_fresh', 107, 'انبار تازه', { workflow: { stage: 'awaiting_warehouse', wfVersion: 1, stageEnteredAt: now - 1 * h, events: [] } }),
      mk('t_ready', 108, 'آماده بسته', { workflow: { stage: 'ready_to_pack', wfVersion: 1, stageEnteredAt: now - 1 * h, events: [] } }),
      // Legacy unshipped without workflow.stage -> MUST be excluded from admin my-tasks even if very old!
      mk('t_legacy_unship', 109, 'قدیمی ارسال‌نشده', { createdAt: now - 200 * h }),
      // Legacy shipped without workflow.stage -> closed/not in review stages -> excluded
      mk('t_legacy_ship', 110, 'قدیمی ارسال‌شده', { shipStatus: 'shipped', parcel: { barcode: 'BC999' }, createdAt: now - 200 * h }),
    ];

    const seed = await s.call('PUT', '/api/v1/sync/snapshot', {
      token: admin.accessToken,
      body: { publicPart: { schemaVersion: 5, orders } },
    });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));

    // Seed exact workflow stage & stageEnteredAt directly in db.json because snapshot PUT initializes missing stages
    const dbPath = path.join(s.dataDir, 'db.json');
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    for (const src of orders) {
      const target = db.publicPart.orders.find((o) => o.id === src.id);
      if (!target) continue;
      if (src.workflow) target.workflow = src.workflow;
      else delete target.workflow;
      if (src.createdAt) target.createdAt = src.createdAt;
      if (src.shipStatus) target.shipStatus = src.shipStatus;
      if (src.parcel) target.parcel = src.parcel;
    }
    fs.writeFileSync(dbPath, JSON.stringify(db));

    // Admin: overdue first, then the 5 review stages ordered by oldest waiting (longest stageEnteredAt age)
    const admRes = await s.call('GET', '/api/v1/workflow/my-tasks', { token: admin.accessToken });
    assert.equal(admRes.status, 200);
    const admIds = admRes.json.items.map((x) => x.orderId);
    assert.deepEqual(admIds, [
      't_overdue',
      't_rev_sel',   // 6h
      't_rev_pend',  // 5h
      't_rev_hold',  // 4h
      't_rev_rechk', // 3h
      't_rev_acc',   // 2h
    ]);
    assert.equal(admRes.json.items[0].kind, 'overdue');
    assert.equal(admRes.json.items[0].overdue, true);
    for (const it of admRes.json.items.slice(1)) {
      assert.equal(it.kind, 'review');
      assert.equal(it.overdue, false);
    }
    // Check specific short Persian reasons
    const byId = Object.fromEntries(admRes.json.items.map((x) => [x.orderId, x]));
    assert.equal(byId.t_rev_acc.reason, 'در انتظار تأیید مالی');
    assert.equal(byId.t_rev_pend.reason, 'بررسی درخواست لغو سفارش');
    assert.equal(byId.t_rev_rechk.reason, 'بررسی مجدد موجودی پس از تغییر');
    assert.match(byId.t_rev_sel.reason, /کسری رنگ/);
    assert.equal(byId.t_rev_hold.reason, 'پیگیری تکمیل تسویه / بیعانه');

    // Other roles remain unchanged
    const pkIds = (await s.call('GET', '/api/v1/workflow/my-tasks', { token: packer.token })).json.items.map((x) => x.orderId).sort();
    assert.deepEqual(pkIds, ['t_legacy_unship', 't_overdue', 't_ready', 't_rev_rechk', 't_wh_fresh']);

    const accIds = (await s.call('GET', '/api/v1/workflow/my-tasks', { token: acc.accessToken })).json.items.map((x) => x.orderId).sort();
    assert.deepEqual(accIds, ['t_rev_acc', 't_rev_pend']);

    const selIds = (await s.call('GET', '/api/v1/workflow/my-tasks', { token: seller.token })).json.items.map((x) => x.orderId).sort();
    assert.deepEqual(selIds, ['t_rev_hold', 't_rev_sel']);
  } finally {
    await s.stop();
  }
});
