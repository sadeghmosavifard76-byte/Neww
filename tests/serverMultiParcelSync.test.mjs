/**
 * تست‌های سمت سرور برای سفارش چندمحصولی، چندبارکدی و حریم خصوصی بسته‌بند
 * (permissions.mjs, workflowEngine.mjs, server.mjs sync merge)
 *
 * داده‌ها کاملاً ساختگی هستند.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const {
  stripOrderForPacker,
  deriveWorkflowStage,
  applyWorkflowTransition,
} = await import('../server/workflowEngine.mjs');
const { sanitizeOrderForRole } = await import('../server/permissions.mjs');

const ROOT = path.resolve(import.meta.dirname, '..');

function makeServerOrder(overrides = {}) {
  return {
    id: 'ord_srv_1',
    oc: '7001',
    code: 7001,
    customerName: 'سارا حسینی',
    phone: '09123334455',
    city: 'شیراز',
    address: 'شیراز، بلوار زند، پلاک ۲۰',
    postal_code: '7134567890',
    amount: 3_200_000,
    buyCost: 1_800_000,
    status: 'packing',
    shipStatus: 'partial',
    lines: [
      {
        lineId: 'ord_srv_1_ln_1',
        name: 'کیف دوشی',
        qty: 1,
        unitPrice: 2_000_000,
        buyPrice: 1_100_000,
        supplierId: 'sup_1',
        supplier: 'کارگاه الف',
        payableStatus: 'due',
        dueBarcode: '111111111111111111111111',
      },
      {
        lineId: 'ord_srv_1_ln_2',
        name: 'جاکلیدی چرم',
        qty: 1,
        unitPrice: 1_200_000,
        buyPrice: 700_000,
        supplierId: 'sup_2',
        supplier: 'کارگاه ب',
        payableStatus: 'not_due',
      },
    ],
    parcels: [
      {
        id: 'prc_1',
        barcode: '111111111111111111111111',
        carrierId: 'post',
        supplierId: 'sup_1',
        date: '1404/07/03',
        lineIds: ['ord_srv_1_ln_1'],
        postageCost: 65_000,
        phone: '09123334455',
        address: 'شیراز، بلوار زند، پلاک ۲۰',
        postal_code: '7134567890',
      },
    ],
    barcode: '111111111111111111111111',
    parcel: {
      barcode: '111111111111111111111111',
      postageCost: 65_000,
      supplierId: 'sup_1',
      phone: '09123334455',
      address: 'شیراز، بلوار زند، پلاک ۲۰',
    },
    workflow: { stage: 'ready_to_pack', wfVersion: 1, stageEnteredAt: 1000, events: [] },
    ...overrides,
  };
}

test('Server 1: stripOrderForPacker removes lines[].buyPrice, supplier*, payableStatus and parcels[] PII/postage', () => {
  const raw = makeServerOrder();
  const stripped = stripOrderForPacker(raw);
  const nestedJson = JSON.stringify({ lines: stripped.lines, parcels: stripped.parcels, parcel: stripped.parcel });

  assert.doesNotMatch(nestedJson, /1100000/);
  assert.doesNotMatch(nestedJson, /700000/);
  assert.doesNotMatch(nestedJson, /65000/);
  assert.doesNotMatch(nestedJson, /supplierId/);
  assert.doesNotMatch(nestedJson, /payableStatus/);
  assert.doesNotMatch(nestedJson, /09123334455/);
  assert.doesNotMatch(nestedJson, /بلوار زند/);
  assert.doesNotMatch(nestedJson, /7134567890/);
  assert.equal(stripped.lines[0].unitPrice, 2_000_000, 'قیمت فروش خط باید حفظ شود');
  assert.equal(stripped.parcels[0].barcode, '111111111111111111111111', 'بارکد بسته باید حفظ شود');
});

test('Server 2: sanitizeOrderForRole masks packer even with extra accounting perm, hides buyPrice from sales', () => {
  const raw = makeServerOrder();
  const packerWithAcc = { role: 'packer', permissions: ['orders.view', 'packing.view', 'accounting.view'] };
  const safePacker = sanitizeOrderForRole(raw, packerWithAcc);
  assert.equal(safePacker.phone, '***');
  assert.equal(safePacker.address, '***');
  assert.equal(safePacker.postal_code, '***');
  assert.equal(safePacker.parcels[0].phone, undefined);
  assert.equal(safePacker.parcels[0].address, undefined);
  assert.equal(safePacker.parcels[0].postageCost, undefined);
  assert.equal(safePacker.lines[0].buyPrice, undefined);

  const salesNoAcc = { role: 'staff', permissions: ['orders.view', 'orders.edit'] };
  const safeSales = sanitizeOrderForRole(raw, salesNoAcc);
  assert.equal(safeSales.phone, '09123334455');
  assert.equal(safeSales.lines[0].buyPrice, undefined);
  assert.equal(safeSales.lines[0].payableStatus, undefined);
  assert.equal(safeSales.lines[0].unitPrice, 2_000_000);
});

test('Server 3: deriveWorkflowStage keeps partial orders out of shipped_awaiting_close', () => {
  const partial = makeServerOrder({ workflow: undefined, status: 'packing', shipStatus: 'partial' });
  assert.equal(deriveWorkflowStage(partial), 'ready_to_pack');

  const full = makeServerOrder({
    workflow: undefined,
    status: 'shipped',
    shipStatus: 'shipped',
    parcels: [
      { id: 'prc_1', barcode: '111111111111111111111111', lineIds: ['ord_srv_1_ln_1'] },
      { id: 'prc_2', barcode: '222222222222222222222222', lineIds: ['ord_srv_1_ln_2'] },
    ],
  });
  assert.equal(deriveWorkflowStage(full), 'shipped_awaiting_close');

  const legacySingle = {
    id: 'ord_legacy',
    product: 'کمربند',
    barcode: '999999999999999999999999',
    status: 'shipped',
  };
  assert.equal(deriveWorkflowStage(legacySingle), 'shipped_awaiting_close');
});

test('Server 4: dispatch_ship keeps partial order in ready_to_pack until all lines are covered', () => {
  const order = makeServerOrder({ parcels: [], barcode: '', parcel: null, shipStatus: 'unshipped', status: 'packing' });
  const packer = { uid: 'u_pack', role: 'packer', name: 'بسته‌بند', email: 'pack@example.local' };

  const step1 = applyWorkflowTransition(order, {
    action: 'dispatch_ship',
    barcode: '111111111111111111111111',
    carrierId: 'post',
    shipDate: '1404/07/03',
    lineIds: ['ord_srv_1_ln_1'],
  }, packer);
  assert.equal(step1.ok, true);
  assert.equal(step1.order.shipStatus, 'partial');
  assert.equal(step1.order.status, 'packing');
  assert.equal(step1.toStage, 'ready_to_pack');
  assert.equal(step1.order.workflow.stage, 'ready_to_pack');

  const step2 = applyWorkflowTransition(step1.order, {
    action: 'dispatch_ship',
    barcode: '222222222222222222222222',
    carrierId: 'post',
    shipDate: '1404/07/04',
    lineIds: ['ord_srv_1_ln_2'],
  }, packer);
  assert.equal(step2.ok, true);
  assert.equal(step2.order.shipStatus, 'shipped');
  assert.equal(step2.order.status, 'shipped');
  assert.equal(step2.toStage, 'shipped_awaiting_close');
  assert.equal(step2.order.workflow.stage, 'shipped_awaiting_close');
});

test('Server 5: server sync merge unions order.parcels by id/barcode and preserves hidden line buyPrice', () => {
  const srvSrc = fs.readFileSync(path.join(ROOT, 'server/server.mjs'), 'utf8');
  assert.match(srvSrc, /nextOrd\.parcels = \[\.\.\.new Set\(\[\.\.\.byId\.values\(\), \.\.\.byBc\.values\(\)\]\)];/);
  assert.match(srvSrc, /if \(prevLn && 'buyPrice' in prevLn\) copy\.buyPrice = prevLn\.buyPrice;/);
});
