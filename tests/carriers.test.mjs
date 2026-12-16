import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CARRIERS,
  validateTrackingTemplate,
  extractTrackingCodeFromUrl,
  normalizeTrackingCode,
  getCarriersList,
  getCarrierById,
  buildTrackingUrl,
  guessCarrierByCode,
  validateCarrierCode,
  resolveOrderCarrierId,
} from '../web/src/core/carriers.js';
import { renderTemplate } from '../web/src/services/messaging.js';
import { getOrderQrPayload } from '../web/src/services/qrSvg.js';
import { buildOrdersCsvString } from '../web/src/services/importExport.js';
import { mapRowsToDraftOrders } from '../web/src/services/xlsxService.js';
import { checkManualBarcodeDuplicate, validateOrderInput } from '../web/src/core/ordersEngine.js';

test('built-in carriers cover Post, Tipax, Chapar, Mahex, Snapbox, and Other with HTTPS-only template guard', () => {
  const ids = DEFAULT_CARRIERS.map((c) => c.id);
  assert.deepEqual(ids, ['post', 'tipax', 'chapar', 'mahex', 'snapbox', 'other']);

  // Reject unsafe templates
  assert.equal(validateTrackingTemplate('javascript:alert(1)').ok, false);
  assert.equal(validateTrackingTemplate('http://tracking.post.ir/?id={code}').ok, false);
  assert.equal(validateTrackingTemplate('https://user:pass@evil.ir/?id={code}').ok, false);
  assert.equal(validateTrackingTemplate('https://boxpost.ir/track?code={code}').ok, true);
  assert.equal(validateTrackingTemplate('').ok, true);
});

test('custom carriers CRUD merge and direct vs copy-and-open link builder', () => {
  const customCarriers = [
    { id: 'boxpost', label: 'باکس‌پست', shortLabel: 'باکس‌پست', icon: '📦', trackUrlTemplate: 'https://boxpost.ir/t/{code}', enabled: true },
    { id: 'unsafe_c', label: 'خطرناک', trackUrlTemplate: 'javascript:alert(1)', enabled: true },
  ];
  const merged = getCarriersList(customCarriers);
  const box = getCarrierById('boxpost', merged);
  assert.equal(box.label, 'باکس‌پست');
  const boxLink = buildTrackingUrl('boxpost', 'BP-123456', merged);
  assert.equal(boxLink.url, 'https://boxpost.ir/t/BP-123456');
  assert.equal(boxLink.isDirectCodeLink, true);
  assert.equal(boxLink.copyRequired, false);

  // Tipax has portal URL without {code} -> copyRequired: true
  const tipaxLink = buildTrackingUrl('tipax', 'TPX-۹۸۷۶۵۴', merged);
  assert.equal(tipaxLink.url, 'https://tipaxco.com/tracking');
  assert.equal(tipaxLink.isDirectCodeLink, false);
  assert.equal(tipaxLink.copyRequired, true);
  assert.equal(tipaxLink.normalizedCode, 'TPX-987654');

  // Other has no tracking URL -> copy-only mode
  const otherLink = buildTrackingUrl('other', 'BAR-5544', merged);
  assert.equal(otherLink.url, '');
  assert.equal(otherLink.copyRequired, true);

  // Unsafe custom carrier URL gets sanitized to empty
  const unsafeLink = buildTrackingUrl('unsafe_c', 'ABC', merged);
  assert.equal(unsafeLink.url, '');
});

test('URL code extraction, Persian digits normalization, carrier suggestion, and backward compatibility', () => {
  assert.equal(extractTrackingCodeFromUrl('https://tracking.post.ir/?id=۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲۳۴'), '123456789012345678901234');
  assert.equal(extractTrackingCodeFromUrl('https://boxpost.ir/t?code=BP-8899'), 'BP-8899');
  assert.equal(normalizeTrackingCode('TPX-۰۰۱۲۳', 'tipax'), 'TPX-00123');
  assert.equal(normalizeTrackingCode('۱۲۳۴-۵۶۷۸', 'post'), '12345678');

  assert.equal(guessCarrierByCode('123456789012345678901234'), 'post');
  assert.equal(guessCarrierByCode('12345678901234'), 'chapar');
  assert.equal(guessCarrierByCode('TPX-778899'), 'tipax');

  // Legacy orders without carrierId default cleanly to 'post'
  assert.equal(resolveOrderCarrierId({ id: 'o1', barcode: '123456789012345678901234' }), 'post');
  assert.equal(
    getOrderQrPayload({ oc: 1055, barcode: '123456789012345678901234' }),
    'https://tracking.post.ir/?id=123456789012345678901234'
  );
  assert.equal(
    getOrderQrPayload({ oc: 1056, carrierId: 'boxpost', barcode: 'BP-777' }, [
      { id: 'boxpost', label: 'باکس‌پست', trackUrlTemplate: 'https://boxpost.ir/track/{code}', enabled: true },
    ]),
    'https://boxpost.ir/track/BP-777'
  );
});

test('messaging template rendering supports {carrier} and {trackUrl}', () => {
  const custom = [
    { id: 'boxpost', label: 'باکس‌پست', shortLabel: 'باکس‌پست', trackUrlTemplate: 'https://boxpost.ir/track/{code}', enabled: true },
  ];
  const tpl = 'سلام {name}، سفارش #{code} با {carrier} ارسال شد. کد: {barcode} لینک: {trackUrl}';
  const outPost = renderTemplate(tpl, {
    customerName: 'سارا',
    code: 1020,
    barcode: '123456789012345678901234',
  });
  assert.match(outPost, /پست جمهوری اسلامی/);
  assert.match(outPost, /https:\/\/tracking\.post\.ir\/\?id=123456789012345678901234/);

  const outBox = renderTemplate(tpl, {
    customerName: 'سارا',
    code: 1021,
    carrierId: 'boxpost',
    barcode: 'BP999',
    carriers: custom,
  });
  assert.match(outBox, /باکس‌پست/);
  assert.match(outBox, /https:\/\/boxpost\.ir\/track\/BP999/);
});

test('ordersEngine validation, duplicate check, CSV export, and XLSX mapping preserve alphanumeric multi-carrier tracking codes', () => {
  const tipaxValid = validateOrderInput({
    date: '1405/09/20',
    customerName: 'مریم',
    product: 'کیف چرم',
    amount: 3200000,
    carrierId: 'tipax',
    barcode: 'TPX-445566',
  });
  assert.equal(tipaxValid.ok, true);
  assert.equal(tipaxValid.barcode, 'TPX-445566');
  assert.equal(tipaxValid.barcodeWarning, '');

  const postCheck = validateCarrierCode('post', '12345');
  assert.ok(postCheck.warning);

  const dup = checkManualBarcodeDuplicate(
    [{ id: 'o1', code: 101, customerName: 'علی', carrierId: 'tipax', barcode: 'TPX-445566', archived: false }],
    'o2',
    'TPX-445566',
    { carrierId: 'tipax' }
  );
  assert.equal(dup.ok, false);

  const csv = buildOrdersCsvString([
    { code: 101, customerName: 'علی', product: 'کفش', amount: 1000000, carrierId: 'tipax', barcode: 'TPX-445566' },
  ]);
  assert.match(csv, /شرکت ارسال/);
  assert.match(csv, /تیپاکس/);
  assert.match(csv, /TPX-445566/);

  const drafts = mapRowsToDraftOrders([
    ['نام مشتری', 'موبایل', 'شهر', 'محصول', 'مبلغ', 'شرکت ارسال', 'بارکد'],
    ['رضا', '09121112233', 'تهران', 'بوت چرم', '5000000', 'تیپاکس', 'TPX-881122'],
  ]);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].carrierId, 'tipax');
  assert.equal(drafts[0].barcode, 'TPX-881122');
});
