/**
 * تست‌های جامع مرحله ۵ — دسترسی و حریم خصوصی (قفل سخت بسته‌بند و مخفی‌سازی قیمت خرید بدون دسترسی حسابداری)
 *
 * اجرا: node --test tests/stage5PrivacyAndAccess.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  isPackerRoleState,
  canViewOrderBuyPrice,
  maskSensitiveTextForPacker,
  isSensitiveHistoryFieldForPacker,
  sanitizeOrderForClientRole,
} from '../web/src/core/orderLines.js';
import { renderOrderPackagesSectionHtml } from '../web/src/modules/parcelAssignModal.js';
import { runUnifiedSearch } from '../web/src/ui/globalSearch.js';

const SECRET_PHONE = '09123456789';
const SECRET_ADDR = 'تهران، خیابان ولیعصر، کوچه بهار، پلاک ۱۲، واحد ۳';
const SECRET_POSTAL = '1456789012';
const SECRET_BUY_1 = 1_150_000;
const SECRET_BUY_2 = 420_000;
const SECRET_POSTAGE = 78_000;

function makeFullOrder() {
  return {
    id: 'ord_s5_1',
    oc: '8001',
    code: 8001,
    date: '1404/07/01',
    customerName: 'مهدی احمدی',
    phone: SECRET_PHONE,
    displayPhone: SECRET_PHONE,
    canonicalPhone: '989123456789',
    city: 'تهران',
    address: SECRET_ADDR,
    postal_code: SECRET_POSTAL,
    product: 'کفش چرم تبریز و ۱ کالای دیگر',
    amount: 3_500_000,
    amountToman: 3_500_000,
    supplier: 'کارگاه تبریز',
    sups: ['کارگاه تبریز', 'تولیدی مشهد'],
    notes: `ارسال سریع، موبایل: ${SECRET_PHONE}، آدرس: ${SECRET_ADDR}، رنگ مشکی سایز ۴۲`,
    manualNote: { t: `کدپستی ${SECRET_POSTAL} — تحویل در بسته محکم` },
    accounting: { buyCost: SECRET_BUY_1 + SECRET_BUY_2 },
    lines: [
      {
        lineId: 'ord_s5_1_ln_1',
        name: 'کفش چرم تبریز',
        qty: 1,
        unitPrice: 2_300_000,
        buyPrice: SECRET_BUY_1,
        supplierId: 'sup_1',
        supplier: 'کارگاه تبریز',
        payableStatus: 'due',
        dueBarcode: '111111111111111111111111',
      },
      {
        lineId: 'ord_s5_1_ln_2',
        name: 'کیف مشهد',
        qty: 1,
        unitPrice: 1_200_000,
        buyPrice: SECRET_BUY_2,
        supplierId: 'sup_2',
        supplier: 'تولیدی مشهد',
        payableStatus: 'not_due',
      },
    ],
    parcels: [
      {
        id: 'prc_1',
        barcode: '111111111111111111111111',
        carrierId: 'post',
        supplierId: 'sup_1',
        date: '1404/07/02',
        lineIds: ['ord_s5_1_ln_1'],
        postageCost: SECRET_POSTAGE,
        phone: SECRET_PHONE,
        address: SECRET_ADDR,
        postal_code: SECRET_POSTAL,
      },
    ],
    history: [
      { field: 'موبایل', from: '09120000000', to: SECRET_PHONE, by: 'ادمین', date: '1404/07/01' },
      { field: 'آدرس', from: 'قدیم', to: SECRET_ADDR, by: 'ادمین', date: '1404/07/01' },
      { field: 'کدپستی', from: '1111111111', to: SECRET_POSTAL, by: 'ادمین', date: '1404/07/01' },
      { field: 'قیمت خرید', from: '1000000', to: String(SECRET_BUY_1), by: 'ادمین', date: '1404/07/01' },
      { field: 'اتصال بارکد', from: 'ارسال‌نشده', to: 'ارسال جزئی', by: 'بسته‌بند', date: '1404/07/02' },
    ],
    returns: [
      { type: 'partial', reason: 'تغییر سایز', note: `هماهنگی با ${SECRET_PHONE}` },
    ],
  };
}

test('Stage 5.1: قفل سخت buyPrice برای بسته‌بند و فروشنده بدون مجوز حسابداری', () => {
  const packerWithAccPerm = {
    role: 'packer',
    isAdmin: false,
    permissions: ['orders.view', 'packing.view', 'packing.update', 'accounting.view', 'acc.view'],
  };
  const salesNoAcc = {
    role: 'staff',
    isAdmin: false,
    permissions: ['orders.view', 'orders.create', 'orders.edit'],
  };
  const accountant = {
    role: 'accountant',
    isAdmin: false,
    permissions: ['accounting.view'],
  };
  const admin = { role: 'admin', isAdmin: true, permissions: ['*'] };

  assert.equal(isPackerRoleState(packerWithAccPerm), true);
  assert.equal(isPackerRoleState({ roleKey: 'packer', permissions: [] }), true);
  assert.equal(canViewOrderBuyPrice(packerWithAccPerm), false, 'بسته‌بند حتی با accounting.view نباید قیمت خرید ببیند');
  assert.equal(canViewOrderBuyPrice(salesNoAcc), false, 'فروشنده بدون حسابداری نباید قیمت خرید ببیند');
  assert.equal(canViewOrderBuyPrice(accountant), true);
  assert.equal(canViewOrderBuyPrice(admin), true);
});

test('Stage 5.2: ماسک متن آزاد برای یادداشت‌ها و فیلتر ردیف‌های حساس تاریخچه بسته‌بند', () => {
  const sample = `تماس با ۰۹۱۲۳۴۵۶۷۸۹ یا +989123456789 · کدپستی: 1456789012 · آدرس: خیابان انقلاب پلاک ۵ · رنگ عسلی سایز ۴۲`;
  const masked = maskSensitiveTextForPacker(sample);
  assert.doesNotMatch(masked, /۰۹۱۲۳۴۵۶۷۸۹/);
  assert.doesNotMatch(masked, /09123456789/);
  assert.doesNotMatch(masked, /1456789012/);
  assert.doesNotMatch(masked, /خیابان انقلاب/);
  assert.match(masked, /رنگ عسلی سایز ۴۲/, 'توضیحات غیرحساس محصول باید حفظ شود');

  assert.equal(isSensitiveHistoryFieldForPacker('موبایل'), true);
  assert.equal(isSensitiveHistoryFieldForPacker('آدرس پستی'), true);
  assert.equal(isSensitiveHistoryFieldForPacker('کدپستی'), true);
  assert.equal(isSensitiveHistoryFieldForPacker('قیمت خرید'), true);
  assert.equal(isSensitiveHistoryFieldForPacker('اتصال بارکد'), false);
});

test('Stage 5.3: sanitizeOrderForClientRole هیچ تلفن/آدرس/کدپستی/قیمت خریدی برای بسته‌بند نگه نمی‌دارد', () => {
  const raw = makeFullOrder();
  const packerRole = { role: 'packer', isAdmin: false, permissions: ['orders.view', 'packing.view', 'accounting.view'] };
  const safePacker = sanitizeOrderForClientRole(raw, packerRole);
  const serialized = JSON.stringify(safePacker);

  assert.doesNotMatch(serialized, new RegExp(SECRET_PHONE), 'نباید شماره تلفن وجود داشته باشد');
  assert.doesNotMatch(serialized, /خیابان ولیعصر/, 'نباید آدرس دقیق وجود داشته باشد');
  assert.doesNotMatch(serialized, new RegExp(SECRET_POSTAL), 'نباید کدپستی وجود داشته باشد');
  assert.doesNotMatch(serialized, new RegExp(String(SECRET_BUY_1)), 'نباید قیمت خرید خط ۱ وجود داشته باشد');
  assert.doesNotMatch(serialized, new RegExp(String(SECRET_BUY_2)), 'نباید قیمت خرید خط ۲ وجود داشته باشد');
  assert.doesNotMatch(serialized, new RegExp(String(SECRET_POSTAGE)), 'نباید هزینه پست مالی وجود داشته باشد');
  assert.doesNotMatch(serialized, /payableStatus/, 'نباید وضعیت بدهی تأمین‌کننده وجود داشته باشد');

  // اطلاعات مجاز برای بسته‌بند باید حفظ شوند
  assert.equal(safePacker.customerName, 'مهدی احمدی');
  assert.equal(safePacker.city, 'تهران');
  assert.equal(safePacker.amount, 3_500_000);
  assert.equal(safePacker.lines[0].unitPrice, 2_300_000);
  assert.equal(safePacker.lines[0].name, 'کفش چرم تبریز');
  assert.equal(safePacker.parcels[0].barcode, '111111111111111111111111');
  assert.equal(safePacker.history.length, 1, 'فقط تاریخچه غیرحساس باید بماند');

  // شیء اصلی نباید دستکاری شود
  assert.equal(raw.phone, SECRET_PHONE);
  assert.equal(raw.lines[0].buyPrice, SECRET_BUY_1);

  // کارمند فروش بدون حسابداری: قیمت خرید مخفی ولی اطلاعات تماس مجاز
  const salesSafe = sanitizeOrderForClientRole(raw, { role: 'staff', permissions: ['orders.view', 'orders.edit'] });
  assert.equal(salesSafe.phone, SECRET_PHONE);
  assert.equal(salesSafe.lines[0].buyPrice, undefined);
  assert.equal(salesSafe.accounting?.buyCost, undefined);
});

test('Stage 5.4: رندر بسته‌ها و جست‌وجوی سراسری برای نقش بسته‌بند هیچ تلفن/آدرس/کدپستی/قیمت خرید/هزینه پستی ندارد', () => {
  const raw = makeFullOrder();
  const safeOrder = sanitizeOrderForClientRole(raw, { role: 'packer', permissions: ['packing.view', 'orders.view'] });
  const pkgHtml = renderOrderPackagesSectionHtml(safeOrder, { canClearBarcode: false });
  assert.match(pkgHtml, /کفش چرم تبریز/);
  assert.match(pkgHtml, /کیف مشهد/);
  assert.match(pkgHtml, /111111111111111111111111/);
  assert.doesNotMatch(pkgHtml, new RegExp(SECRET_PHONE));
  assert.doesNotMatch(pkgHtml, /خیابان ولیعصر/);
  assert.doesNotMatch(pkgHtml, new RegExp(SECRET_POSTAL));
  assert.doesNotMatch(pkgHtml, new RegExp(String(SECRET_BUY_1)));
  assert.doesNotMatch(pkgHtml, new RegExp(String(SECRET_BUY_2)));
  assert.doesNotMatch(pkgHtml, new RegExp(String(SECRET_POSTAGE)));

  const packerRole = { role: 'packer', isAdmin: false, permissions: ['orders.view', 'parcels.view', 'packing.view'] };
  const state = {
    orders: [raw],
    parcels: [
      { id: 'prc_1', barcode: '111111111111111111111111', name: 'مهدی احمدی', city: 'تهران', date: '1404/07/02', postageCost: SECRET_POSTAGE, orderId: raw.id },
    ],
    customers: [{ id: 'c1', name: 'مهدی احمدی', phone: SECRET_PHONE, city: 'تهران', note: SECRET_ADDR }],
    calls: [{ id: 'cl1', customerName: 'مهدی احمدی', phone: SECRET_PHONE, topic: 'پیگیری', summary: SECRET_ADDR }],
  };

  assert.equal(runUnifiedSearch(SECRET_PHONE, { state, role: packerRole }).length, 0, 'بسته‌بند نباید با شماره تلفن جستجو کند');
  const byBc = runUnifiedSearch('111111111111111111111111', { state, role: packerRole });
  assert.ok(byBc.length >= 1);
  assert.doesNotMatch(JSON.stringify(byBc), /78,000|۷۸٬۰۰۰|78000/, 'بسته‌بند نباید هزینه پست را در نتایج جستجو ببیند');
  assert.doesNotMatch(JSON.stringify(byBc), new RegExp(SECRET_PHONE));
  assert.doesNotMatch(JSON.stringify(byBc), /خیابان ولیعصر/);
});

test('Stage 5.5: بررسی قفل سخت حریم خصوصی در کدهای ordersDetailModal، orders و packing', () => {
  const detailSrc = fs.readFileSync(path.resolve('web/src/modules/ordersDetailModal.js'), 'utf8');
  assert.match(detailSrc, /const isPacker = isPackerRoleState\(role\)/);
  assert.match(detailSrc, /const canAcc = !isPacker && can\(role, 'accounting\.view'\)/);
  assert.match(detailSrc, /const phoneMasked = isPacker \|\|/);
  assert.match(detailSrc, /const addrMasked = isPacker \|\|/);
  assert.match(detailSrc, /const postalMasked = isPacker \|\|/);
  assert.match(detailSrc, /!isPacker && \(lineDeliveryStates\.length/);
  assert.match(detailSrc, /maskSensitiveTextForPacker/);
  assert.match(detailSrc, /isSensitiveHistoryFieldForPacker/);

  const ordersSrc = fs.readFileSync(path.resolve('web/src/modules/orders.js'), 'utf8');
  assert.match(ordersSrc, /const canSeeAccCost = canViewOrderBuyPrice\(roleState\)/);

  const packingSrc = fs.readFileSync(path.resolve('web/src/modules/packing.js'), 'utf8');
  assert.match(packingSrc, /maskSensitiveTextForPacker\(shortNoteRaw\)/);
});
