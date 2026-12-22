import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeNumericString,
  parseNumericInput,
  validateNumericBounds,
  computePreservedCaret,
  enhanceNumericInputs,
} from '../web/src/ui/numericInput.js';

const ROOT = process.cwd();

function walkJsFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJsFiles(full));
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function makeFakeInput({
  value = '',
  dataset = {},
  attrs = {},
  selectionStart = null,
  selectionEnd = null,
} = {}) {
  const listeners = new Map();
  const attrMap = new Map(Object.entries(attrs));
  let customValidity = '';
  const el = {
    value,
    dataset: { ...dataset },
    selectionStart: selectionStart === null ? value.length : selectionStart,
    selectionEnd: selectionEnd === null ? value.length : selectionEnd,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const fns = listeners.get(ev.type) || [];
      for (const fn of fns) fn(ev);
    },
    getAttribute(k) {
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    removeAttribute(k) {
      attrMap.delete(k);
    },
    setSelectionRange(s, e) {
      el.selectionStart = s;
      el.selectionEnd = e;
    },
    setCustomValidity(msg) {
      customValidity = msg;
    },
    get customValidity() {
      return customValidity;
    },
    fire(type, extra = {}) {
      let prevented = false;
      const ev = {
        type,
        preventDefault() {
          prevented = true;
        },
        ...extra,
      };
      el.dispatchEvent(ev);
      return { prevented, ev };
    },
  };
  return el;
}

function makeFakeContainer({ numeric = [], digits = [], toman = [] } = {}) {
  return {
    querySelectorAll(sel) {
      if (sel === 'input[data-numeric]') return numeric;
      if (sel === 'input[data-digits-only], input[type="tel"]') return digits;
      if (sel === 'input[data-toman-input]') return toman;
      return [];
    },
  };
}

test('R5: normalizeNumericString و parseNumericInput ارقام فارسی/عربی، ممیز و هزارگان را درست تبدیل می‌کنند', () => {
  assert.equal(normalizeNumericString('۰۱۲۳۴۵۶۷۸۹', { allowDecimal: false }), '0123456789');
  assert.equal(normalizeNumericString('٠١٢٣٤٥٦٧٨٩', { allowDecimal: false }), '0123456789');
  assert.equal(normalizeNumericString('۱٬۲۳۴٬۵۶۷', { allowDecimal: false }), '1234567');
  assert.equal(normalizeNumericString('۲،۵۰۰،۰۰۰', { allowDecimal: false }), '2500000');
  assert.equal(normalizeNumericString('۱۲٫۵۰'), '12.50');
  assert.equal(normalizeNumericString('۳۶٫۷۵ سانت'), '36.75');
  assert.equal(normalizeNumericString('−۴۵۰', { allowNegative: true }), '-450');
  assert.equal(normalizeNumericString('۱۲٫۳٫۴'), '12.34');
  assert.equal(normalizeNumericString('abc۱۲۳def', { allowDecimal: false }), '123');

  assert.equal(parseNumericInput('۱٬۲۵۰٬۰۰۰'), 1250000);
  assert.equal(parseNumericInput('٢٤٫٥'), 24.5);
  assert.equal(parseNumericInput({ value: '−۵۰' }), -50);
  assert.ok(Number.isNaN(parseNumericInput('')));
  assert.equal(parseNumericInput('', { fallback: 0 }), 0);
});

test('R5: validateNumericBounds محدوده min/max را با ارقام فارسی بررسی می‌کند', () => {
  assert.deepEqual(validateNumericBounds('', { min: 1, max: 100 }), { ok: true, value: null, error: '' });
  assert.deepEqual(validateNumericBounds('۵۰', { min: 1, max: 100 }), { ok: true, value: 50, error: '' });

  const low = validateNumericBounds('۰', { min: 1, max: 100 });
  assert.equal(low.ok, false);
  assert.equal(low.value, 0);
  assert.match(low.error, /کمتر از 1/);

  const high = validateNumericBounds('۱۲۰', { min: 1, max: 100 });
  assert.equal(high.ok, false);
  assert.equal(high.value, 120);
  assert.match(high.error, /بیشتر از 100/);
});

test('R5: computePreservedCaret مکان نشانگر را پس از تبدیل ارقام و حذف حروف حفظ می‌کند', () => {
  assert.equal(computePreservedCaret('۱۲', '1234', { allowDecimal: false }), 2);
  assert.equal(computePreservedCaret('۱۲a۳', '1234', { allowDecimal: false }), 3);
  assert.equal(computePreservedCaret('۱٬۲', '1234', { allowDecimal: false }), 2);
  assert.equal(computePreservedCaret('۰۹۱۲-', '09123456789', { digitsOnly: true }), 4);
});

test('R5: enhanceNumericInputs تایپ و paste ارقام فارسی/عربی و idempotent بودن را پشتیبانی می‌کند', () => {
  const qty = makeFakeInput({
    dataset: { numeric: 'int', min: '1', max: '10' },
  });
  const dec = makeFakeInput({
    dataset: { numeric: 'decimal', step: '0.1', min: '0', max: '50' },
  });
  const tel = makeFakeInput({ value: '' });
  const toman = makeFakeInput({ value: '' });

  const box = makeFakeContainer({ numeric: [qty, dec], digits: [tel], toman: [toman] });
  assert.equal(enhanceNumericInputs(box), 4);
  // اجرای دوباره نباید شنونده تکراری اضافه کند
  assert.equal(enhanceNumericInputs(box), 0);

  // تایپ فارسی + حرف مزاحم + حفظ مکان نشانگر
  qty.value = '۱۲a۳';
  qty.selectionStart = 3;
  qty.fire('input');
  assert.equal(qty.value, '123');
  assert.equal(qty.selectionStart, 2);
  assert.equal(qty.getAttribute('aria-invalid'), 'true');
  assert.match(qty.customValidity, /بیشتر از 10/);

  // عدد منفی فارسی نباید بی‌صدا مثبت شود — باید نامعتبر علامت بخورد
  qty.value = '−۵';
  qty.selectionStart = 2;
  qty.fire('input');
  assert.equal(qty.value, '-5');
  assert.equal(qty.getAttribute('aria-invalid'), 'true');
  assert.match(qty.customValidity, /کمتر از 1/);

  // paste عدد معتبر فارسی
  qty.value = '';
  qty.selectionStart = 0;
  qty.selectionEnd = 0;
  const pQty = qty.fire('paste', {
    clipboardData: { getData: () => '۵ عدد' },
  });
  assert.equal(pQty.prevented, true);
  assert.equal(qty.value, '5');
  assert.equal(qty.customValidity, '');
  assert.equal(qty.getAttribute('aria-invalid'), null);

  // فیلد اعشاری با ممیز فارسی
  dec.value = '۲۵٫۵';
  dec.selectionStart = 4;
  dec.fire('input');
  assert.equal(dec.value, '25.5');
  assert.equal(dec.customValidity, '');

  // فیلد تلفن/کد با ارقام عربی و paste
  tel.fire('paste', {
    clipboardData: { getData: () => '٠٩١٢-٣٤٥-٦٧٨٩' },
  });
  assert.equal(tel.value, '09123456789');

  // فیلد مبلغ با جداکننده هزارگان فارسی
  toman.fire('paste', {
    clipboardData: { getData: () => '۱٬۵۰۰٬۰۰۰ تومان' },
  });
  assert.equal(toman.value, '1500000');
});

test('R5: اسکن نگهبان — هیچ input با type="number" در web/src باقی نمانده است', () => {
  const files = walkJsFiles(path.join(ROOT, 'web/src'));
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const lines = src.split('\n');
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      if (/type\s*=\s*["']number["']/.test(line)) {
        hits.push(`${path.relative(ROOT, f)}:${idx + 1}: ${trimmed}`);
      }
    });
  }
  assert.deepEqual(hits, [], `فیلدهای type="number" باقی‌مانده:\n${hits.join('\n')}`);
});

test('R5: هر ۷ ماژول خواندن مستقیم مقدار عددی از parseNumericInput استفاده می‌کنند', () => {
  const targets = [
    'web/src/modules/footPricingTool.js',
    'web/src/modules/productsEditModal.js',
    'web/src/modules/productsVariantModal.js',
    'web/src/modules/supplierDeliveryModal.js',
    'web/src/modules/crm.js',
    'web/src/modules/accountingBankModals.js',
    'web/src/modules/accounting.js',
  ];
  for (const rel of targets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /parseNumericInput/, `${rel} باید از parseNumericInput استفاده کند`);
  }

  // اطمینان از این‌که supplierDeliveryModal دیگر فقط روی inp.max تکیه نمی‌کند
  const sdm = fs.readFileSync(path.join(ROOT, 'web/src/modules/supplierDeliveryModal.js'), 'utf8');
  assert.match(sdm, /dataset\?\.\s*max/);
});

test('R5: اتصال خودکار enhanceNumericInputs در feedback.js و app.js برقرار است', () => {
  const fb = fs.readFileSync(path.join(ROOT, 'web/src/ui/feedback.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'web/src/app.js'), 'utf8');
  assert.match(fb, /numericInput\.js/);
  assert.match(fb, /enhanceNumericInputs\(be\)/);
  assert.match(app, /numericInput\.js/);
  assert.match(app, /enhanceNumericInputs/);
});

test('R5: سرور نیز در link-orders و record_payment_receipt ارقام فارسی/عربی را نرمال می‌کند', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server/server.mjs'), 'utf8');
  const linkIdx = srv.indexOf("if (pathname === '/api/v1/link-orders' && req.method === 'POST')");
  assert.ok(linkIdx > -1, 'route link-orders پیدا نشد');
  const linkSlice = srv.slice(linkIdx, linkIdx + 1200);
  assert.match(linkSlice, /toLatin\(body\.phone\)/);
  assert.match(linkSlice, /parseSrvAmt\(body\.amount\)/);

  const recIdx = srv.indexOf("reqType === 'payment_receipt'");
  assert.ok(recIdx > -1, 'record_payment_receipt پیدا نشد');
  const recSlice = srv.slice(recIdx, recIdx + 1200);
  assert.match(recSlice, /rawAmtSrv/);
  assert.match(recSlice, /\[۰-۹\]/);
  assert.match(recSlice, /\[٠-٩\]/);
});
