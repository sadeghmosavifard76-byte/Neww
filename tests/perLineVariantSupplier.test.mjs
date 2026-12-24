/**
 * تست‌های یکپارچه ویژگی «تأمین‌کننده، رنگ و سایز برای هر محصول سفارش»
 * (همه‌ی داده‌ها ساختگی هستند)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
  key: (i) => Array.from(memStorage.keys())[i] || null,
  get length() { return memStorage.size; },
};

const {
  deriveOrderLines,
  validateOrderLinesInput,
  summarizeOrderSuppliers,
  summarizeOrderUniformColorSize,
  formatOrderLineLabel,
  formatOrderColorSizeSummary,
  buildOrderFinLinesPatch,
  lineHasProtectedLinks,
  canViewOrderBuyPrice,
} = await import('../web/src/core/orderLines.js');
const { SupplierDelivery } = await import('../web/src/core/supplierDelivery.js');
const { SupplierDispatch } = await import('../web/src/core/supplierDispatch.js');
const { Reports } = await import('../web/src/core/accountingEngine.js');
const { sanitizeDelegatedRecordForAssignee } = await import('../web/src/core/delegationSecurity.js');
const { buildProductStats } = await import('../web/src/modules/productsEngine.js');

test('۱) سه محصول با سه تأمین‌کننده و رنگ/سایز متفاوت (بدون نشت بین خطوط)', () => {
  const rawLines = [
    {
      name: 'کتانی چرم',
      qty: 1,
      unitPrice: 2_000_000,
      buyPrice: 1_200_000,
      color: 'مشکی',
      size: '42',
      supplier: 'تولیدی الف',
      supplierId: 'sup_a',
    },
    {
      name: 'کیف دوشی',
      qty: 2,
      unitPrice: 1_500_000,
      buyPrice: 800_000,
      color: 'عسلی',
      size: '', // کیف سایز ندارد؛ نباید ۴۲ یا ۴۴ را بگیرد!
      supplier: 'تولیدی ب',
      supplierId: 'sup_b',
    },
    {
      name: 'کالج کلاسیک',
      qty: 1,
      unitPrice: 2_500_000,
      buyPrice: 1_400_000,
      color: 'قهوه‌ای',
      size: '44',
      supplier: 'تولیدی ج',
      supplierId: 'sup_c',
    },
  ];

  const v = validateOrderLinesInput(rawLines, 'ord_m3');
  assert.equal(v.ok, true);
  assert.equal(v.lines.length, 3);
  assert.equal(v.lines[0].color, 'مشکی');
  assert.equal(v.lines[0].size, '42');
  assert.equal(v.lines[1].color, 'عسلی');
  assert.equal('size' in v.lines[1], false, 'خط بدون سایز نباید فیلد size بگیرد');
  assert.equal(v.lines[2].color, 'قهوه‌ای');
  assert.equal(v.lines[2].size, '44');

  const supSum = summarizeOrderSuppliers(v.lines);
  assert.deepEqual(supSum.sups, ['تولیدی الف', 'تولیدی ب', 'تولیدی ج']);
  assert.equal(supSum.primarySupplierId, '', 'در چند تأمین‌کننده، supplierId سطح سفارش باید خالی بماند');

  const uniform = summarizeOrderUniformColorSize(v.lines);
  assert.equal(uniform.color, '');
  assert.equal(uniform.size, '');

  const order = {
    id: 'ord_m3',
    code: 9801,
    date: '1405/04/10',
    product: 'کتانی چرم + کیف دوشی + ۱ مورد دیگر',
    color: 'مشکی', // حتی اگر روی سفارش قدیمی رنگ مانده باشد، نباید به کیف نشت کند
    size: '42',
    supplier: 'تولیدی الف',
    supplierId: '',
    sups: supSum.sups,
    amount: v.amount,
    amountToman: v.amount,
    lines: v.lines,
  };

  // بررسی deriveOrderLines بدون نشت رنگ/سایز
  const derived = deriveOrderLines(order);
  assert.equal(derived[1].color, 'عسلی');
  assert.equal(derived[1].size, undefined, 'خط کیف نباید سایز ۴۲ سفارش را به ارث ببرد');

  // بررسی برچسب خط کیف بدون سایز
  const bagLabel = formatOrderLineLabel(derived[1], order);
  assert.equal(bagLabel.includes('42'), false);
  assert.ok(bagLabel.includes('عسلی'));

  // بررسی تفکیک ارسال تأمین‌کننده: هر تأمین‌کننده فقط قلم خودش را با رنگ/سایز خودش می‌گیرد
  const accData = {
    suppliers: [
      { id: 'sup_a', name: 'تولیدی الف' },
      { id: 'sup_b', name: 'تولیدی ب' },
      { id: 'sup_c', name: 'تولیدی ج' },
    ],
    orderFin: {
      ord_m3: buildOrderFinLinesPatch('ord_m3', v.lines, { supplierId: 'sup_old' }),
    },
    supplierDeliveries: [],
    supplierDispatches: [],
  };
  assert.equal(accData.orderFin.ord_m3.supplierId, '', 'supplierId قدیمی در چند تأمین‌کننده نباید باقی بماند');

  const forA = SupplierDispatch.collectDispatchEligibleLines([order], accData, {}, { supplierId: 'sup_a' });
  const forB = SupplierDispatch.collectDispatchEligibleLines([order], accData, {}, { supplierId: 'sup_b' });
  const forC = SupplierDispatch.collectDispatchEligibleLines([order], accData, {}, { supplierId: 'sup_c' });
  assert.equal(forA.length, 1);
  assert.equal(forA[0].product, 'کتانی چرم');
  assert.equal(forA[0].color, 'مشکی');
  assert.equal(forA[0].size, '42');
  assert.equal(forB.length, 1);
  assert.equal(forB[0].product, 'کیف دوشی');
  assert.equal(forB[0].color, 'عسلی');
  assert.equal(forB[0].size, '');
  assert.equal(forC.length, 1);
  assert.equal(forC[0].product, 'کالج کلاسیک');
  assert.equal(forC[0].color, 'قهوه‌ای');
  assert.equal(forC[0].size, '44');

  // بررسی uniform color/size وقتی همه خطوط یکسان باشند
  const sameUniform = summarizeOrderUniformColorSize([
    { color: 'مشکی', size: '42' },
    { color: 'مشکی', size: '42' },
  ]);
  assert.deepEqual(sameUniform, { color: 'مشکی', size: '42' });
});

test('۲ و ۳) حذف خط، برگشت به تک‌محصولی، ویرایش دوباره و حفظ مقادیر هر خط', () => {
  const ordersSrc = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  // کنترل مخفی شدن کادرهای پایینی در چندمحصولی و انتقال دوطرفه
  assert.match(ordersSrc, /if\s*\(singleSupWrap\)\s*singleSupWrap\.hidden\s*=\s*multi;/);
  assert.match(ordersSrc, /if\s*\(singleColorSizeWrap\)\s*singleColorSizeWrap\.hidden\s*=\s*multi;/);
  assert.match(ordersSrc, /data-ln-color="/);
  assert.match(ordersSrc, /data-ln-size="/);
  assert.match(ordersSrc, /value="__new__">＋ تأمین‌کننده جدید/);
  assert.match(ordersSrc, /addConfirmedNewSupplier\(typed,\s*\{\s*lineIdx:\s*idx\s*\}\)/);
  assert.match(ordersSrc, /confirmProtectedLineChange/);
  assert.match(ordersSrc, /modifiedProtectedLogs/);
  assert.match(ordersSrc, /const resolvedSupplierId = sups\.length === 1 \? \(primarySupObj\?\.id \|\| ''\) : '';/);

  // شبیه‌سازی ویرایش دوباره و حفظ lineId + color + size + supplier
  const existingLines = [
    { lineId: 'ord_e_ln_1', name: 'کفش ۱', qty: 1, unitPrice: 1_000_000, buyPrice: 600_000, color: 'مشکی', size: '41', supplier: 'الف', supplierId: 's1' },
    { lineId: 'ord_e_ln_2', name: 'کیف ۲', qty: 2, unitPrice: 900_000, buyPrice: 500_000, color: 'زرشکی', supplier: 'ب', supplierId: 's2' },
  ];
  const revalidated = validateOrderLinesInput(existingLines, 'ord_e', { existingLines });
  assert.equal(revalidated.ok, true);
  assert.deepEqual(
    revalidated.lines.map((l) => ({ id: l.lineId, color: l.color, size: l.size, sup: l.supplierId })),
    [
      { id: 'ord_e_ln_1', color: 'مشکی', size: '41', sup: 's1' },
      { id: 'ord_e_ln_2', color: 'زرشکی', size: undefined, sup: 's2' },
    ]
  );

  // بررسی تشخیص خط دارای سابقه متصل (lineHasProtectedLinks)
  const ordWithParcel = {
    id: 'ord_e',
    lines: revalidated.lines,
    parcels: [{ id: 'p1', barcode: '123456789012345678901234', lineIds: ['ord_e_ln_1'] }],
  };
  assert.equal(lineHasProtectedLinks('ord_e_ln_1', ordWithParcel, {}, {}).protected, true);
  assert.equal(lineHasProtectedLinks('ord_e_ln_2', ordWithParcel, {}, {}).protected, false);
});

test('۴) سفارش قدیمی بدون order.lines به درستی با رنگ، سایز و تأمین‌کننده خودش خوانده می‌شود', () => {
  const legacyOrder = {
    id: 'ord_leg_9',
    date: '1403/11/10',
    product: 'نیم‌بوت چرم',
    color: 'قهوه‌ای',
    size: '43',
    supplier: 'تولیدی قدیم',
    supplierId: 'sup_old',
    sups: ['تولیدی قدیم'],
    amount: 3_200_000,
    amountToman: 3_200_000,
  };
  const derived = deriveOrderLines(legacyOrder, { buy: 1_900_000 });
  assert.equal(derived.length, 1);
  assert.equal(derived[0].color, 'قهوه‌ای');
  assert.equal(derived[0].size, '43');
  assert.equal(derived[0].supplier, 'تولیدی قدیم');
  assert.equal(derived[0].supplierId, 'sup_old');
  assert.equal(derived[0].buyPrice, 1_900_000);
  assert.equal(formatOrderColorSizeSummary(legacyOrder), 'قهوه‌ای / 43');
});

test('۵) یکی بودن جمع خرید، بدهی تأمین‌کنندگان و گزارش فروش/سود قبل و بعد از ذخیره دوباره', () => {
  const lines = [
    { lineId: 'ord_eq_ln_1', name: 'کفش ۱', qty: 1, unitPrice: 2_000_000, buyPrice: 1_100_000, color: 'مشکی', size: '42', supplier: 'الف', supplierId: 'sup_a', sourcing: 'supplier' },
    { lineId: 'ord_eq_ln_2', name: 'کیف ۲', qty: 2, unitPrice: 1_000_000, buyPrice: 500_000, color: 'عسلی', supplier: 'ب', supplierId: 'sup_b', sourcing: 'supplier' },
  ];
  const order = {
    id: 'ord_eq',
    date: '1405/04/15',
    product: 'کفش ۱ + کیف ۲ ×2',
    amount: 4_000_000,
    amountToman: 4_000_000,
    supplier: 'الف',
    supplierId: '',
    sups: ['الف', 'ب'],
    lines,
  };
  const finPatch1 = buildOrderFinLinesPatch('ord_eq', lines, null);
  const accData1 = {
    suppliers: [
      { id: 'sup_a', name: 'الف' },
      { id: 'sup_b', name: 'ب' },
    ],
    orderFin: { ord_eq: finPatch1 },
    supplierDeliveries: [],
    supplierPayments: [],
    supplierCharges: [],
  };

  // ذخیره دوباره بدون تغییر -> نباید خرید یا بدهی دو برابر شود یا تغییر کند
  const finPatch2 = buildOrderFinLinesPatch('ord_eq', lines, finPatch1);
  const accData2 = { ...accData1, orderFin: { ord_eq: finPatch2 } };

  const ledgers1 = SupplierDelivery.computeSupplierLedgersV6([order], accData1, {});
  const ledgers2 = SupplierDelivery.computeSupplierLedgersV6([order], accData2, {});

  const totalOrdered1 = ledgers1.reduce((s, x) => s + x.totalOrdered, 0);
  const totalOrdered2 = ledgers2.reduce((s, x) => s + x.totalOrdered, 0);
  assert.equal(totalOrdered1, 2_100_000);
  assert.equal(totalOrdered2, 2_100_000);
  assert.equal(finPatch1.buy, 2_100_000);
  assert.equal(finPatch2.buy, 2_100_000);
  assert.equal(ledgers1.find((x) => x.id === 'sup_a').totalOrdered, 1_100_000);
  assert.equal(ledgers1.find((x) => x.id === 'sup_b').totalOrdered, 1_000_000);

  // بررسی Reports.groupBreakdownByLines: جمع فروش و سود بدون دوباره‌شماری دقیقاً برابر کل سفارش است
  const fakeRow = { order, cancelled: false, depositOnly: false, netSales: 4_000_000, profit: 1_900_000, returnAmount: 0, om: {} };
  const bySup = Reports.groupBreakdownByLines(
    [fakeRow],
    (r) => deriveOrderLines(r.order, accData2.orderFin[r.order.id]),
    (r, ln) => ln?.supplier || 'نامشخص'
  );
  assert.equal(bySup.reduce((s, g) => s + g.sales, 0), 4_000_000);
  assert.equal(bySup.reduce((s, g) => s + g.profit, 0), 1_900_000);
  assert.equal(bySup.find((g) => g.label === 'الف').sales, 2_000_000);
  assert.equal(bySup.find((g) => g.label === 'ب').sales, 2_000_000);

  // بررسی buildProductStats بر اساس تفکیک خط‌به‌خط هر محصول سفارش
  const pStats = buildProductStats([order], { range: 'all', includePending: true, accData: accData2, catalog: [] });
  assert.equal(pStats.totals.qty, 3, 'جمع تعداد باید برابر مجموع qty خطوط (۱ + ۲ = ۳) باشد');
  assert.equal(pStats.allProducts.length, 2, 'دو محصول مجزا باید در دو ردیف جدا ثبت شوند');
  const shoeProd = pStats.allProducts.find((p) => String(p.name).includes('کفش'));
  const bagProd = pStats.allProducts.find((p) => String(p.name).includes('کیف'));
  assert.ok(shoeProd, 'ردیف کفش ۱ باید وجود داشته باشد');
  assert.ok(bagProd, 'ردیف کیف ۲ باید وجود داشته باشد');
  assert.equal(shoeProd.qty, 1);
  assert.equal(shoeProd.revenue, 2_000_000);
  assert.equal(shoeProd.cogs, 1_100_000);
  assert.equal(shoeProd.byColor['مشکی'], 1);
  assert.equal(shoeProd.bySize['42'], 1);
  assert.equal(shoeProd.bySupplier['الف'], 1);
  assert.equal(shoeProd.byColor['عسلی'] || 0, 0, 'رنگ کیف نباید به کفش نشت کند');
  assert.equal(shoeProd.bySupplier['ب'] || 0, 0, 'تأمین‌کننده کیف نباید به کفش نشت کند');
  assert.equal(bagProd.qty, 2);
  assert.equal(bagProd.revenue, 2_000_000);
  assert.equal(bagProd.cogs, 1_000_000);
  assert.equal(bagProd.byColor['عسلی'], 2);
  assert.equal(bagProd.bySupplier['ب'], 2);
  assert.equal(bagProd.byColor['مشکی'] || 0, 0, 'رنگ کفش نباید به کیف نشت کند');
  assert.equal(bagProd.bySupplier['الف'] || 0, 0, 'تأمین‌کننده کفش نباید به کیف نشت کند');
});

test('۶) محدودیت نقش بسته‌بند حفظ می‌شود (عدم افشای قیمت خرید و تأمین‌کننده)', () => {
  const packerRole = { role: 'packer', permissions: ['packing.view', 'packing.update'] };
  assert.equal(canViewOrderBuyPrice(packerRole), false);

  const delegated = sanitizeDelegatedRecordForAssignee({
    id: 'ord_pk_1',
    code: 1001,
    product: 'کفش + کیف',
    lines: [
      { lineId: 'ord_pk_1_ln_1', name: 'کفش', qty: 1, unitPrice: 1_000_000, buyPrice: 600_000, color: 'مشکی', size: '42', supplier: 'تولیدی الف' },
    ],
    amount: 1_000_000,
    deposit: 200_000,
  }, 'order');
  assert.equal(delegated.lines.length, 1);
  assert.equal(delegated.lines[0].color, 'مشکی');
  assert.equal(delegated.lines[0].size, '42');
  assert.equal('buyPrice' in delegated.lines[0], false, 'قیمت خرید نباید در رکورد واگذارشده نشت کند');

  const detailSrc = fs.readFileSync('web/src/modules/ordersDetailModal.js', 'utf8');
  assert.match(detailSrc, /!isPacker && ln\.supplier/);
  const wfSrc = fs.readFileSync('web/src/modules/packingWorkflowModal.js', 'utf8');
  assert.match(wfSrc, /!isPacker && \(ord\.amountToman \|\| ord\.amount\)/);
});
