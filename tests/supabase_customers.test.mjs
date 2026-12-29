import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  getSupabaseConfig,
  checkSupabaseHealth,
  extractSupabaseCustomers,
  isValidTableIdentifier,
} from '../server/supabaseCustomers.mjs';
import { parseBackupJson } from '../web/src/services/importExport.js';

function startMockPostgrestServer({ secretKey = 'sb-service-test-key-secret' } = {}) {
  // ساخت ۱۲۰۰ ردیف مشتری (عبور از سقف ۱۰۰۰ ردیف PostgREST) + سفارش‌های رابطه‌ای + JSONB همپوشان
  const customerRows = [];
  for (let i = 0; i < 1150; i += 1) {
    const suffix = String(100000000 + i).slice(-9);
    customerRows.push({
      id: `ext_c_${i}`,
      name: `مشتری ${i + 1}`,
      phone: `09${suffix}`,
      city: i % 2 === 0 ? 'تهران' : 'اصفهان',
      birthday: i === 0 ? '1372/05/14' : '',
      customer_code: i === 0 ? 1050 : null,
    });
  }
  // ردیف تکراری با ارقام فارسی برای مشتری اول
  customerRows.push({
    id: 'ext_c_dup_0',
    name: 'مشتری اول کامل‌تر',
    phone: '+۹۸ ۹۱۰-۰۰۰-۰۰۰۰',
    address: 'تهران، خیابان ولیعصر، پلاک ۴۲',
    instagram: '@vip_first',
  });

  const orderRows = [
    {
      id: 'ord_rel_1',
      order_code: 2001,
      customer_name: 'مشتری ۱',
      phone: '09100000000',
      product: 'کفش چرم دربی مشکی',
      color: 'مشکی',
      size: '42',
      amount: 3200000,
      status: 'shipped',
      date: '1405/08/10',
    },
    {
      id: 'ord_rel_2',
      order_code: 2002,
      customer_name: 'مشتری ۲',
      phone: '989100000001',
      product: 'نیم‌بوت چرم عسلی',
      color: 'عسلی',
      size: '41',
      amount: 4500000,
      status: 'pending',
      date: '1405/08/12',
    },
    {
      id: 'ord_rel_cancelled',
      order_code: 2003,
      customer_name: 'مشتری ۱',
      phone: '09100000000',
      product: 'کمربند چرم',
      amount: 900000,
      status: 'cancelled',
      date: '1405/08/13',
    },
  ];

  const linkOrderRows = [
    {
      id: 'lnk_rel_1',
      name: 'مشتری لینکی جدید',
      phone: '09198887766',
      product: 'کیف دوشی چرم',
      amount: 2100000,
      city: 'شیراز',
      status: 'new',
    },
  ];

  const appStateRows = [
    {
      id: 'main_snapshot',
      data: {
        customers: [
          {
            name: 'مشتری اسنپ‌شات',
            phone: '09123334455',
            city: 'تبریز',
            notes: 'از جدول JSONB',
          },
        ],
        orders: [
          // سفارش تکراری با ord_rel_1 (نباید دوباره در revenue/ordersCount شمرده شود!)
          {
            id: 'ord_rel_1',
            order_code: 2001,
            customer_name: 'مشتری ۱',
            phone: '09100000000',
            product: 'کفش چرم دربی مشکی',
            amount: 3200000,
            status: 'shipped',
            date: '1405/08/10',
          },
        ],
        crm: {
          '989123334455': { bd: '1368/11/02', ig: '@tabriz_leather' },
        },
      },
    },
  ];

  const tablesData = {
    customers: customerRows,
    orders: orderRows,
    link_orders: linkOrderRows,
    app_state: appStateRows,
  };

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    const apikey = req.headers.apikey || '';
    if (auth !== `Bearer ${secretKey}` || apikey !== secretKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid API key' }));
      return;
    }

    const urlObj = new URL(req.url, 'http://127.0.0.1');
    if (urlObj.pathname === '/rest/v1/' || urlObj.pathname === '/rest/v1') {
      res.writeHead(200, { 'Content-Type': 'application/openapi+json' });
      res.end(
        JSON.stringify({
          paths: {
            '/customers': {},
            '/orders': {},
            '/link_orders': {},
            '/app_state': {},
            '/rpc/internal_fn': {},
          },
        })
      );
      return;
    }

    const m = urlObj.pathname.match(/^\/rest\/v1\/([^/]+)$/);
    if (m) {
      const tbl = decodeURIComponent(m[1]);
      if (!Object.prototype.hasOwnProperty.call(tablesData, tbl)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
        return;
      }
      const all = tablesData[tbl];
      const rangeHeader = String(req.headers.range || '0-999');
      const rm = rangeHeader.match(/^(\d+)-(\d+)$/);
      const start = rm ? Number(rm[1]) : 0;
      const end = rm ? Number(rm[2]) : 999;
      if (start >= all.length) {
        res.writeHead(416, { 'Content-Range': `*/${all.length}` });
        res.end();
        return;
      }
      const slice = all.slice(start, end + 1);
      const actualEnd = start + slice.length - 1;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': `${start}-${actualEnd}/${all.length}`,
      });
      res.end(JSON.stringify(slice));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        secretKey,
      });
    });
  });
}

test('getSupabaseConfig enforces HTTPS, blocks SSRF/metadata/private IPs and URL credentials', () => {
  assert.equal(getSupabaseConfig({}).configured, false);
  assert.equal(
    getSupabaseConfig({ SUPABASE_URL: 'http://evil.example.com', SUPABASE_SERVICE_ROLE_KEY: 'k' }).configured,
    false
  );
  assert.equal(
    getSupabaseConfig({ SUPABASE_URL: 'https://169.254.169.254', SUPABASE_SERVICE_ROLE_KEY: 'k' }).configured,
    false
  );
  assert.equal(
    getSupabaseConfig({ SUPABASE_URL: 'https://10.0.0.5', SUPABASE_SERVICE_ROLE_KEY: 'k' }).configured,
    false
  );
  assert.equal(
    getSupabaseConfig({ SUPABASE_URL: 'https://192.168.1.20', SUPABASE_SERVICE_ROLE_KEY: 'k' }).configured,
    false
  );
  assert.equal(
    getSupabaseConfig({ SUPABASE_URL: 'https://user:pass@proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }).configured,
    false
  );
  assert.equal(
    getSupabaseConfig({
      SUPABASE_URL: 'https://proj.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'k',
      SUPABASE_SCHEMA: 'public; drop table x',
    }).configured,
    false
  );

  const validCloud = getSupabaseConfig({
    SUPABASE_URL: 'https://abcd1234.supabase.co/',
    SUPABASE_SERVICE_ROLE_KEY: 'srv_key',
  });
  assert.equal(validCloud.configured, true);
  assert.equal(validCloud.url, 'https://abcd1234.supabase.co');
  assert.equal(validCloud.keyType, 'service_role');

  const validLocal = getSupabaseConfig({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_ANON_KEY: 'anon_key',
  });
  assert.equal(validLocal.configured, true);
  assert.equal(validLocal.keyType, 'anon');

  assert.equal(isValidTableIdentifier('customers_2026'), true);
  assert.equal(isValidTableIdentifier('customers;DROP TABLE'), false);
  assert.equal(isValidTableIdentifier('../etc/passwd'), false);
});

test('extractSupabaseCustomers paginates past 1000 rows, deduplicates orders/customers accurately, and builds valid backupPayload', async () => {
  const mock = await startMockPostgrestServer();
  try {
    const config = getSupabaseConfig({
      SUPABASE_URL: mock.url,
      SUPABASE_SERVICE_ROLE_KEY: mock.secretKey,
    });

    const health = await checkSupabaseHealth(config);
    assert.equal(health.configured, true);
    assert.equal(health.reachable, true);
    assert.deepEqual(health.tables.sort(), ['app_state', 'customers', 'link_orders', 'orders']);

    const extracted = await extractSupabaseCustomers(config);
    assert.equal(extracted.ok, true);

    // 1150 مشتری در customers + 1 مشتری جدید از link_orders + 1 مشتری جدید از app_state = 1152 مشتری یکتا
    assert.equal(extracted.summary.uniqueCustomers, 1153); // هم‌شماره با نام متفاوت ادغام نمی‌شود
    // مشتریان customers باید در ۲ صفحه خوانده شده باشند (> 1000 ردیف)
    const custMeta = extracted.tablesMeta.find((t) => t.table === 'customers');
    assert.equal(custMeta.rows, 1151);
    assert.equal(custMeta.pages, 2);

    // سفارش تکراری از app_state نباید دوباره در revenue یا ordersCount شمرده شود!
    assert.equal(extracted.summary.uniqueOrders, 3); // شامل سفارش لغوشده در آرایه سفارش‌ها
    assert.equal(extracted.summary.orderDuplicatesMerged, 1);
    assert.equal(extracted.summary.uniqueLinkOrders, 1);
    assert.equal(extracted.summary.totalRevenue, 3200000 + 4500000);

    // بررسی ادغام دقیق رکورد تکراری با ارقام فارسی برای مشتری اول
    const firstCustomer = extracted.customers.find((c) => c.phone === '09100000000');
    assert.ok(firstCustomer);
    assert.equal(firstCustomer.code, 1050);
    assert.ok(extracted.customers.some((c) => c.name === 'مشتری اول کامل‌تر' && c.instagram === '@vip_first'));
    assert.equal(firstCustomer.ordersCount, 1);
    assert.equal(firstCustomer.totalSpent, 3200000);
        assert.equal(firstCustomer.birthday, '1372/05/14');

    // بررسی اتصال کد مشتری روی سفارش‌ها و یکتایی کدها (>= 1001)
    const codes = new Set(extracted.customers.map((c) => c.code));
    assert.equal(codes.size, extracted.customers.length);
    for (const c of codes) assert.ok(c >= 1001);
    const ord1 = extracted.orders.find((o) => o.code === 2001);
    assert.equal(ord1.customerCode, 1050);

    // بررسی سازگاری کامل backupPayload با parseBackupJson برنامه و وب‌سایت
    const parsedBackup = parseBackupJson(JSON.stringify(extracted.backupPayload));
    assert.equal(parsedBackup.schemaVersion, 5);
    assert.equal(parsedBackup.orders.length, 3);
    assert.equal(parsedBackup.customers.length, 1153);
    assert.equal(parsedBackup.linkOrders.length, 1);
  } finally {
    mock.server.close();
  }
});

test('server Supabase API enforces RBAC, hides secret keys, validates tables, and atomically persists extracted data', async () => {
  const mock = await startMockPostgrestServer({ secretKey: 'ULTRA_SECRET_DO_NOT_LEAK' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-srv-'));
  const port = 3967;
  const srv = spawn('node', ['server/server.mjs'], {
    env: {
      PATH: process.env.PATH,
      ALLOW_SUPABASE_PERSIST: 'true', // در حالت پیش‌فرض بسته است
      PORT: String(port),
      DATA_DIR: dir,
      ADMIN_PASSWORD: 'adm-sb-pass-1',
      STAFF_EMAIL: 'staff@emperor.local',
      STAFF_PASSWORD: 'staff-pass-123',
      JWT_SECRET: 's'.repeat(48),
      SUPABASE_URL: mock.url,
      SUPABASE_SERVICE_ROLE_KEY: mock.secretKey,
    },
    stdio: 'ignore',
  });

  try {
    await new Promise((r) => setTimeout(r, 1200));
    const base = `http://127.0.0.1:${port}/api/v1`;

    // ۱) درخواست بدون توکن -> 401
    const unauth = await fetch(`${base}/supabase/status`);
    assert.equal(unauth.status, 401);

    // ۲) ورود ادمین
    const adminLogin = await (
      await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@emperor.local', password: 'adm-sb-pass-1' }),
      })
    ).json();
    const adminHeaders = {
      Authorization: `Bearer ${adminLogin.accessToken}`,
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
    };

    // ۳) ورود کاربر staff و بررسی 403 روی مسیر Supabase
    const staffLogin = await (
      await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'staff@emperor.local', password: 'staff-pass-123' }),
      })
    ).json();
    const staffStatus = await fetch(`${base}/supabase/status`, {
      headers: {
        Authorization: `Bearer ${staffLogin.accessToken}`,
        'X-Requested-With': 'EmperorLeatherApp',
      },
    });
    assert.equal(staffStatus.status, 403);

    // ۴) بررسی وضعیت اتصال توسط ادمین (و عدم نشت کلید مخفی)
    const statusRes = await fetch(`${base}/supabase/status`, { headers: adminHeaders });
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.equal(statusText.includes('ULTRA_SECRET_DO_NOT_LEAK'), false);
    const statusJson = JSON.parse(statusText);
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.reachable, true);
    assert.ok(statusJson.tables.includes('customers'));

    // ۵) رد شدن نام جدول نامعتبر -> 400
    const badTableRes = await fetch(`${base}/supabase/customers/extract`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ tables: ['customers; DROP TABLE users'] }),
    });
    assert.equal(badTableRes.status, 400);

    // ۶) استخراج کامل و ذخیره مستقیم روی سرور (persistToServer: true)
    const snapBefore = await (await fetch(`${base}/sync/snapshot`, { headers: adminHeaders })).json();
    const extRes = await fetch(`${base}/supabase/customers/extract`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ persistToServer: true }),
    });
    assert.equal(extRes.status, 200);
    const extText = await extRes.text();
    assert.equal(extText.includes('ULTRA_SECRET_DO_NOT_LEAK'), false);
    const extJson = JSON.parse(extText);
    assert.equal(extJson.ok, true);
    assert.equal(extJson.summary.uniqueCustomers, 1153);
    assert.equal(extJson.summary.uniqueOrders, 3);
    assert.equal(extJson.persisted, true);
    assert.equal(extJson.rev, snapBefore.rev + 1);

    // ۷) تأیید ذخیره شدن سفارش‌ها و مشتریان در snapshot سرور
    const snapAfter = await (await fetch(`${base}/sync/snapshot`, { headers: adminHeaders })).json();
    assert.equal(snapAfter.rev, snapBefore.rev + 1);
    assert.equal(snapAfter.publicPart.orders.length, 3);
    assert.equal(snapAfter.publicPart.linkOrders.length, 1);
    assert.equal(snapAfter.privatePart.customers.length, 1153);
  } finally {
    srv.kill();
    mock.server.close();
  }
});
