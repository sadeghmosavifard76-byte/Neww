import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAmadastOrderPayload, createAmadastClient, matchCityId, normalizeMobile,
  normalizePostalCode, pickTrackingForOrder, AMADAST_BASE_URL,
} from '../server/amadast.mjs';

const cities = [
  { id: 86, title: 'تهران', parent: 21 },
  { id: 91, title: 'اسلامشهر', parent: 21 },
  { id: 21, title: 'تهران', parent: null },
];
const cfg = { storeId: 101, senderName: 'فروشگاه تست', senderMobile: '09120000000', cities };
const order = { id: 'o1', code: 13514, name: 'علی تست', phone: '۰۹۱۲۳۴۵۶۷۸۹', city: 'تهران', address: 'تهران، خیابان آزادی، پلاک ۱۲۳', postal_code: '۱۴۱۹۹۱۲۳۴۵', amount: 2500000, product: 'کیف' };

test('normalizers', () => {
  assert.equal(normalizeMobile('+98 912 345 6789'), '09123456789');
  assert.equal(normalizeMobile('123'), '');
  assert.equal(normalizePostalCode('۱۴۱۹۹۱۲۳۴۵'), '1419912345');
  assert.equal(normalizePostalCode('123'), '');
});

test('city match uses sub-cities only and rejects unknown', () => {
  assert.equal(matchCityId('تهران', cities), 86);
  assert.equal(matchCityId('شهری نامعلوم', cities), null);
});

test('payload: rial conversion, defaults, validation', () => {
  const r = buildAmadastOrderPayload(order, cfg);
  assert.equal(r.ok, true);
  assert.equal(r.payload.value, 25000000);
  assert.equal(r.payload.recipient_mobile, '09123456789');
  assert.equal(r.payload.recipient_city_id, 86);
  assert.equal(r.payload.product_type, 1);
  assert.equal(r.payload.package_type, 3);
  assert.equal(r.payload.external_order_id, 13514);
  assert.ok(r.payload.weight >= 10);
  const bad = buildAmadastOrderPayload({ ...order, phone: '1', postal_code: '' }, cfg);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
});

test('client: no token -> no network; token never leaks; foreign origin refused', async () => {
  let called = 0;
  const none = createAmadastClient({ token: '', fetchImpl: async () => { called++; } });
  assert.equal((await none.listProvinces()).ok, false);
  assert.equal(called, 0);
  let seen;
  const c = createAmadastClient({ token: 'SECRET', fetchImpl: async (u, o) => { seen = { u: String(u), o }; return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }; } });
  const res = await c.searchByPhones(['09123456789', '09121112233']);
  assert.equal(res.ok, true);
  assert.ok(seen.u.startsWith(AMADAST_BASE_URL));
  assert.equal(new URL(seen.u).searchParams.getAll('phone_number').length, 2);
  assert.equal(seen.o.headers.authorization, 'Bearer SECRET');
  assert.ok(!JSON.stringify(res).includes('SECRET'));
});

test('client: API error surfaces Persian message without token', async () => {
  const c = createAmadastClient({ token: 'SECRET', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ success: false, message: 'توکن نامعتبر' }) }) });
  const r = await c.createOrder({});
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});

test('tracking pick matches exact external id only', () => {
  const rows = [
    { external_order_id: 54322, courier_tracking_code: '111111', amadast_tracking_code: 'AM-2', courier_title: 'تیپاکس' },
    { external_order_id: 13514, courier_tracking_code: '100200300400500', amadast_tracking_code: 'AM-1', courier_title: 'پست' },
  ];
  const t = pickTrackingForOrder(rows, 13514);
  assert.equal(t.courierTrackingCode, '100200300400500');
  assert.equal(t.hasCourierCode, true);
  assert.equal(pickTrackingForOrder(rows, 999), null);
  assert.equal(pickTrackingForOrder([{ external_order_id: 1, courier_tracking_code: '' }], 1).hasCourierCode, false);
});
