import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSingleReceiptText } from '../web/src/services/pdfReceiptService.js';
import { parsePostalReceiptText } from '../web/src/services/importExport.js';

test('رسید تکی پست: نام، شهر و بارکد', () => {
  const text = [
    'پیشتاز', 'اقایی', '3860735276', '052510520200380850000111', '1779985833', '1405/07/16',
    'اصغریان پیشتازعا دی', '288گرم کیفوکفش', '0', 'تهران مشتریگرامی،حسباظهارشما،اینمرسولهفاقد',
  ].join('\n');
  assert.deepEqual(parseSingleReceiptText(text), { barcode: '052510520200380850000111', name: 'اصغریان', city: 'تهران' });
});

test('خط ساخت‌یافته «نام | شهر | بارکد» شهر چندکلمه‌ای را نگه می‌دارد', () => {
  const rows = parsePostalReceiptText('شقایق رضاییان | قائم شهر | 052510520400222870049111');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'شقایق رضاییان');
  assert.equal(rows[0].city, 'قائم شهر');
});
