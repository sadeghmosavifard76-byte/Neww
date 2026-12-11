import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSingleReceiptText,
  extractReceiptFromFile,
  RECEIPT_NAME_STOP_WORDS,
  RECEIPT_ROW_STATUS,
  normalizeReceiptText,
  cleanReceiptName,
  classifyReceiptRow,
} from '../web/src/services/pdfReceiptService.js';
import { parsePostalReceiptText } from '../web/src/services/importExport.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SERVICES_DIR = path.resolve(__dirname, '../web/src/services');

test('رسید تکی پست: نام، شهر و بارکد', () => {
  const text = [
    'پیشتاز', 'اقایی', '3860735276', '052510520200380850000111', '1779985833', '1405/07/16',
    'نمونه پیشتازعا دی', '288گرم کیفوکفش', '0', 'تهران مشتریگرامی،حسباظهارشما،اینمرسولهفاقد',
  ].join('\n');
  assert.deepEqual(parseSingleReceiptText(text), {
    barcode: '052510520200380850000111',
    name: 'نمونه',
    city: 'تهران',
  });
});

test('خط ساخت‌یافته «نام | شهر | بارکد» شهر چندکلمه‌ای را نگه می‌دارد و وضعیت مطمئن می‌دهد', () => {
  const rows = parsePostalReceiptText('کاربر نمونه | قائم شهر | 052510520400222870049111');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].originalName, 'کاربر نمونه');
  assert.equal(rows[0].cleanName, 'کاربر نمونه');
  assert.equal(rows[0].name, 'کاربر نمونه');
  assert.equal(rows[0].city, 'قائم شهر');
  assert.equal(rows[0].readStatus, RECEIPT_ROW_STATUS.CONFIDENT);
  assert.deepEqual(rows[0].readReasons, []);
});

test('تمیز کردن اسم: حذف کلمه‌های اضافه، یکسان‌سازی حروف/نیم‌فاصله/ارقام و نگهداری نام اصلی و تمیزشده', () => {
  // بررسی وجود فهرست ثابت و قابل ویرایش کلمه‌های اضافه
  assert.ok(Array.isArray(RECEIPT_NAME_STOP_WORDS));
  for (const w of [
    'فروشگاه',
    'چرم',
    'آقای',
    'خانم',
    'اقایی',
    'فرستنده',
    'گیرنده',
    'پیشتاز',
    'عادی',
    'شرکت',
  ]) {
    assert.ok(RECEIPT_NAME_STOP_WORDS.includes(w), `کلمهٔ «${w}» باید در ثابت وجود داشته باشد`);
  }

  const raw = 'فرستنده: فروشگاه چرم آقای كابر\u200cآزمايشي پیشتاز عادی';
  const res = cleanReceiptName(raw);
  assert.equal(res.original, raw);
  assert.equal(res.cleaned, 'کابر ازمایشی');

  const raw2 = 'شرکت گیرنده خانم اقایی نمونة آذر ۱۲۳٤٥';
  const res2 = cleanReceiptName(raw2);
  assert.equal(res2.original, raw2);
  assert.equal(res2.cleaned, 'نمونه اذر 12345');

  // یکسان‌سازی مستقیم کاراکترها
  assert.equal(normalizeReceiptText('ي ك ة آ ۱۲۳٤٥ الف\u200cب'), 'ی ک ه ا 12345 الف ب');

  // قابلیت ویرایش/سفارشی‌سازی فهرست کلمات اضافه
  const custom = cleanReceiptName('بسته ویژه کاربر تستی', {
    stopWords: [...RECEIPT_NAME_STOP_WORDS, 'بسته', 'ویژه'],
  });
  assert.equal(custom.original, 'بسته ویژه کاربر تستی');
  assert.equal(custom.cleaned, 'کاربر تستی');
});

test('تشخیص وضعیت «مطمئن» برای ردیف‌های سالم فارسی (با نام و شهر ترکیبی)', () => {
  const validCases = [
    { name: 'آقای کاربر آزمایشی', city: 'تهران' },
    { name: 'خانم نمونه\u200cتستی', city: 'قائم\u200cشهر' },
    { name: 'فروشگاه چرم سارا فرضی', city: 'بندر عباس' },
    { name: 'گل نمونه تستی', city: 'قم' },
    { name: 'مه لقا تستی', city: 'آب سرد' },
  ];

  for (const item of validCases) {
    const res = classifyReceiptRow(item);
    assert.equal(res.status, 'مطمئن', `انتظار وضعیت مطمئن برای «${item.name} | ${item.city}» ولی دلایل: ${res.reasons.join('، ')}`);
    assert.deepEqual(res.reasons, []);
    assert.equal(res.originalName, item.name);
    assert.ok(res.cleanName.length > 0);
  }
});

test('تشخیص وضعیت «مشکوک» برای هر ۵ نشانهٔ خرابی متن رسید', () => {
  // ۱. علامت ناشناخته \uFFFD
  const withReplacement = classifyReceiptRow({ name: 'کاربر \uFFFD نمونه', city: 'تهران' });
  assert.equal(withReplacement.status, 'مشکوک');
  assert.ok(withReplacement.reasons.some((r) => r.includes('\uFFFD')));

  // ۲. رقم وسط حروف (مثل چالو8 یا ارقام فارسی)
  const digitInCity = classifyReceiptRow({ name: 'کاربر نمونه', city: 'چالو8' });
  assert.equal(digitInCity.status, 'مشکوک');
  assert.ok(digitInCity.reasons.some((r) => r.includes('رقم وسط حروف')));

  const digitInName = classifyReceiptRow({ name: 'نمون۸تست', city: 'تهران' });
  assert.equal(digitInName.status, 'مشکوک');
  assert.ok(digitInName.reasons.some((r) => r.includes('رقم وسط حروف')));

  // ۳. اسمی که فقط عدد است
  const digitsOnly = classifyReceiptRow({ name: 'آقای ۰۹۱۲۳۴۵۶۷۸۹', city: 'تهران' });
  assert.equal(digitsOnly.status, 'مشکوک');
  assert.ok(digitsOnly.reasons.some((r) => r.includes('فقط عدد')));

  // ۴. حرف تکی بین دو فاصله
  const singleCharBetweenSpaces = classifyReceiptRow({ name: 'کاربر ت نمونه', city: 'تهران' });
  assert.equal(singleCharBetweenSpaces.status, 'مشکوک');
  assert.ok(singleCharBetweenSpaces.reasons.some((r) => r.includes('حرف تکی بین دو فاصله')));

  // ۵. فاصلهٔ بی‌جا وسط کلمه (ابتدا/انتهای تک‌حرفی، پسوند جداشده، یا شکستن کلمه به تکه‌های دوحرفی)
  for (const broken of [
    { name: 'ک اربر نمونه', city: 'تهران' },
    { name: 'کاربر نمون ه', city: 'تهران' },
    { name: 'نمونه یان', city: 'تهران' },
    { name: 'مح مد نمونه', city: 'تهران' },
    { name: 'کاربر نمونه', city: 'تهر ان' },
  ]) {
    const res = classifyReceiptRow(broken);
    assert.equal(res.status, 'مشکوک', `انتظار مشکوک برای «${broken.name} | ${broken.city}»`);
    assert.ok(res.reasons.some((r) => r.includes('فاصلهٔ بی‌جا وسط کلمه')));
  }
});

test('parsePostalReceiptText هر دو نام اصلی/تمیزشده و وضعیت مطمئن/مشکوک را روی هر ردیف می‌گذارد', () => {
  const sampleText = [
    'فروشگاه چرم آقای کاربر\u200cنمونه پیشتاز | تهران | 052510520400222870049101',
    'کاربر تستی | چالو8 | 052510520400222870049102',
    '12345678 | شیراز | 052510520400222870049103',
    'کاربر ر تستی | اصفهان | 052510520400222870049104',
  ].join('\n');

  const rows = parsePostalReceiptText(sampleText);
  assert.equal(rows.length, 4);

  assert.equal(rows[0].originalName, 'فروشگاه چرم آقای کاربر\u200cنمونه پیشتاز');
  assert.equal(rows[0].cleanName, 'کاربر نمونه');
  assert.equal(rows[0].name, 'کاربر نمونه');
  assert.equal(rows[0].readStatus, 'مطمئن');

  assert.equal(rows[1].readStatus, 'مشکوک');
  assert.equal(rows[1].approved, false);

  assert.equal(rows[2].readStatus, 'مشکوک');
  assert.equal(rows[2].approved, false);

  assert.equal(rows[3].readStatus, 'مشکوک');
  assert.equal(rows[3].approved, false);
});

test('حذف کدهای مرده قدیمی خواندن PDF بدون دست‌کاری PDFX و جدول BASE', async () => {
  const serviceSrc = fs.readFileSync(path.join(WEB_SERVICES_DIR, 'pdfReceiptService.js'), 'utf8');
  for (const deadSymbol of [
    'decodePdfLiteralString',
    'decodeHexToText',
    'tryInflateStream',
    'extractReadableTokens',
    'DecompressionStream',
    'endstream',
  ]) {
    assert.equal(serviceSrc.includes(deadSymbol), false, `کد مردهٔ ${deadSymbol} باید حذف شده باشد`);
  }

  // خواندن فایل متنی مصنوعی از طریق extractReceiptFromFile
  const fakeTxtFile = {
    name: 'sample-receipt.txt',
    size: 128,
    text: async () => 'خانم کاربر آزمایشی | رشت | 052510520400222870049199',
  };
  const extracted = await extractReceiptFromFile(fakeTxtFile);
  assert.equal(extracted.entries.length, 1);
  assert.equal(extracted.entries[0].originalName, 'خانم کاربر آزمایشی');
  assert.equal(extracted.entries[0].cleanName, 'کاربر ازمایشی');
  assert.equal(extracted.entries[0].readStatus, 'مطمئن');
});
