import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
};

const { markParcelBarcodeNotified } = await import('../web/src/core/orderLines.js');
const { PAYMENT_METHODS } = await import('../web/src/core/store.js');
const { mapRowsToDraftOrders } = await import('../web/src/services/xlsxService.js');
const { resolveDefaultProductPrices } = await import('../web/src/modules/orders.js');
const crm = await import('../web/src/core/crmEngine.js');
const read = (p) => fs.readFileSync(p, 'utf8');

test('1: order is never replaced by helper result', () => {
  assert.doesNotMatch(read('web/src/modules/orders.js'), /s\.orders\[[^\]]+\]\s*=\s*markParcelBarcodeNotified/);
  const order = { id: 'o1', parcels: [{ id: 'p1', barcode: '111111111111111111111111' }] };
  assert.equal(markParcelBarcodeNotified(order, '111111111111111111111111', { actor: 'x', at: 5 }).ok, true);
  assert.equal(order.id, 'o1');
  assert.equal(order.parcels[0].notified, true);
});

test('2: digipay/torobpay in form and excel', () => {
  assert.equal(PAYMENT_METHODS.digipay, 'دیجی‌پی');
  assert.equal(PAYMENT_METHODS.torobpay, 'ترب‌پی');
  const pays = ['دیجی‌پی', 'ترب پی', 'اسنپ‌پی', 'اقساطی', 'Digipay', 'اقساطی ترب‌پی'];
  const rows = [['نام', 'موبایل', 'محصول', 'مبلغ', 'روش پرداخت'],
    ...pays.map((p, i) => ['الف', `0912000000${i + 1}`, 'کیف', '1000000', p])];
  assert.deepEqual(mapRowsToDraftOrders(rows, {}).map((d) => d.paymentMethod),
    ['digipay', 'torobpay', 'snappay', 'snappay', 'digipay', 'torobpay']);
});

test('3: sale price history never becomes buy price', () => {
  const catalog = [{ name: 'بوت', active: true, priceHistory: [
    { from: '1404/01/01', price: 1000 }, { from: '1405/01/01', price: 1200 }, { from: '1499/01/01', price: 9999 }] }];
  const r = resolveDefaultProductPrices('بوت', { catalog, orders: [] });
  assert.equal(r.buyPrice, null);
  assert.equal(r.salePrice, 1200);
  const r2 = resolveDefaultProductPrices('بوت', { catalog, orders: [{ id: 'a', product: 'بوت', date: '1405/02/01', amountToman: 3000 }] });
  assert.equal(r2.salePrice, 3000);
});

test('4: CRM reads orderFin through provider', async () => {
  const { accRepo } = await import('../web/src/core/accountingEngine.js');
  const state = { rev: 1, updatedAt: 1, settings: {}, customers: [], calls: [], orders: [
    { id: 'o_inst', code: 1500, customerName: 'ب', phone: '09121112233', amount: 1000000, deposit: 200000, paymentMethod: 'deposit', status: 'pending', date: '1405/09/01' }] };
  const pick = () => crm.buildAllCustomerProfiles(state).find((p) => p.orders?.length).orders[0].payment.remaining;
  assert.equal(pick(), 800000);
  accRepo.saveOrderFin('o_inst', '1405/09/01', { installments: [{ id: 'i1', amount: 800000, paidAmount: 800000, status: 'paid', dueDate: '1405/09/20' }] }, { actor: 'test' });
  assert.equal(pick(), 0);
});

test('4b: CRM modules load accounting engine', () => {
  for (const f of ['contacts.js', 'crm.js', 'bulkMessaging.js', 'phoneLookup.js']) {
    assert.match(read(`web/src/modules/${f}`), /import '\.\.\/core\/accountingEngine\.js';/, f);
  }
});

test('5: normal load seeds no fake money', async () => {
  const { AccountingRepository } = await import('../web/src/core/accountingEngine.js');
  mem.clear();
  const d = new AccountingRepository().getData();
  assert.deepEqual(Object.keys(d.orderFin), []);
  for (const k of ['expenses', 'cheques', 'suppliers', 'inventory']) assert.equal(d[k].length, 0, k);
  assert.equal(d.accounts.reduce((s, a) => s + a.openingBalance, 0), 0);
  mem.clear();
  mem.set('emperor_acc_v6', JSON.stringify({ schemaVersion: 6, settings: {}, expenses: [] }));
  assert.equal(new AccountingRepository().getData().cheques.length, 0);
  assert.ok(new AccountingRepository({ fresh: true }).getData().orderFin.ord_1000);
});
