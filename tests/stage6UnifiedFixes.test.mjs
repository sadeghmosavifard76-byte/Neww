import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';

import { persistAccData, importCatalogSeed } from '../web/src/modules/productsCatalog.js';
import { computeSalesFunnelData } from '../web/src/modules/salesFunnel.js';
import { readSpreadsheetFile } from '../web/src/services/xlsxService.js';
import {
  reportUiEvent,
  flushUiEvents,
  _getTelemetryQueueForTest,
  _resetTelemetryForTest,
} from '../web/src/services/uiTelemetry.js';
import { sessionStore } from '../web/src/core/security.js';
import { runUnifiedSearch } from '../web/src/ui/globalSearch.js';

// Build a minimal valid ZIP buffer with a single deflate-raw XML entry whose header lies about uncompSize
function buildFakeZipBuffer(entryName, rawUncompressedBytes, declaredUncompSize = 10) {
  const nameBytes = Buffer.from(entryName, 'utf8');
  const compBytes = deflateRawSync(rawUncompressedBytes);
  const localHeader = Buffer.alloc(30 + nameBytes.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt32LE(compBytes.length, 18);
  localHeader.writeUInt32LE(declaredUncompSize, 22);
  localHeader.writeUInt16LE(nameBytes.length, 26);
  localHeader.writeUInt16LE(0, 28);
  nameBytes.copy(localHeader, 30);

  const cdOffset = localHeader.length + compBytes.length;
  const cdHeader = Buffer.alloc(46 + nameBytes.length);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(8, 10); // deflate
  cdHeader.writeUInt32LE(compBytes.length, 20);
  cdHeader.writeUInt32LE(declaredUncompSize, 24);
  cdHeader.writeUInt16LE(nameBytes.length, 28);
  cdHeader.writeUInt16LE(0, 30);
  cdHeader.writeUInt16LE(0, 32);
  cdHeader.writeUInt32LE(0, 42); // local header offset
  nameBytes.copy(cdHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdHeader.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, compBytes, cdHeader, eocd]);
}

test('6.1a: persistAccData reports QuotaExceededError instead of silently swallowing it', () => {
  const prevLs = globalThis.localStorage;
  const prevWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new Error('Storage full');
      err.name = 'QuotaExceededError';
      err.code = 22;
      throw err;
    },
    removeItem: () => {},
  };
  try {
    const res = persistAccData({ productCatalog: [] });
    assert.ok(res && typeof res === 'object', 'persistAccData باید نتیجه را برگرداند');
    assert.equal(res.ok, false);
    assert.equal(res.quotaExceeded, true);
    assert.ok(warnings.length > 0, 'باید هشدار QuotaExceededError ثبت شود');
  } finally {
    globalThis.localStorage = prevLs;
    console.warn = prevWarn;
  }
});

test('6.1b: importCatalogSeed rejects __proto__/constructor/prototype keys and validates priceHistory', () => {
  const accData = { productCatalog: [], audit: [] };
  const malicious = JSON.parse(
    '[{"key":"__proto__","name":"bad1"},{"key":"constructor","name":"bad2"},{"key":"prototype","name":"bad3"},{"key":"model:pollute","name":"bad4","variantConfig":{"__proto__":{"polluted":true}}},{"key":"model:ok","name":"مدل تست","priceHistory":[{"price":150000,"from":"1405/09/10","note":"نرخ جدید"},{"price":"","from":"1405/09/10"},{"price":null,"from":"1405/09/10"},{"price":-50,"from":"1405/09/10"},{"price":200000,"from":"invalid-date"},{"price":250000}]}]'
  );
  const res = importCatalogSeed(malicious, { actor: 'تستر', accDataOverride: accData });
  assert.equal(({}).polluted, undefined, 'آلودگی prototype نباید رخ دهد');
  assert.equal(res.added, 1);
  assert.equal(res.skipped, 4);
  const okItem = accData.productCatalog.find((x) => x.key === 'model:ok');
  assert.ok(okItem);
  assert.equal(okItem.priceHistory.length, 1);
  assert.equal(okItem.priceHistory[0].price, 150000);
  assert.equal(okItem.priceHistory[0].from, '1405/09/10');
});

test('6.1c & 6.1d: products.js preserves #prod-search focus/cursor; productsEditModal.js guards #bk-apply double-click', () => {
  const productsSrc = fs.readFileSync('web/src/modules/products.js', 'utf8');
  assert.ok(
    productsSrc.includes('selectionStart') && productsSrc.includes('setSelectionRange'),
    'products.js باید فوکوس و مکان‌نمای #prod-search را حفظ کند'
  );
  const modalSrc = fs.readFileSync('web/src/modules/productsEditModal.js', 'utf8');
  assert.ok(
    /applying|isApplying|disabled\s*=\s*true/.test(modalSrc.slice(modalSrc.indexOf('#bk-apply'))),
    'productsEditModal.js باید محافظ کلیک مکرر روی #bk-apply داشته باشد'
  );
});

test('6.2a: analyticsHub.js warns on reversed date range and excludes depositOnly from team performance', () => {
  const hubSrc = fs.readFileSync('web/src/modules/analyticsHub.js', 'utf8');
  assert.ok(
    hubSrc.includes('rangeFrom > rangeTo') && hubSrc.includes('an-range-warn'),
    'analyticsHub.js باید هشدار بازه تاریخ معکوس نمایش دهد'
  );
  const teamStart = hubSrc.indexOf('const renderTeamTab =');
  const teamEnd = hubSrc.indexOf('const renderOrdersSalesTab =');
  const teamSrc = hubSrc.slice(teamStart, teamEnd);
  assert.ok(
    teamSrc.includes('depositOnly'),
    'analyticsHub.js باید سفارش‌های depositOnly را از آمار عملکرد تیم کسر کند'
  );
});

test('6.2b: salesFunnel.js checks in_progress before isBuyer', () => {
  const profiles = [
    {
      phone: '09120001111',
      name: 'خریدار در جریان',
      isBuyer: true,
      successfulCount: 0,
      orders: [{ id: 'o1', status: 'pending', om: {} }],
      openPromises: [],
      openReminders: [],
    },
    {
      phone: '09120002222',
      name: 'تحویل شده',
      isBuyer: true,
      successfulCount: 1,
      orders: [{ id: 'o2', status: 'delivered', om: { ws: 'done' } }],
      openPromises: [],
      openReminders: [],
    },
  ];
  const funnel = computeSalesFunnelData(profiles);
  assert.equal(funnel.buckets.in_progress.length, 1, 'سفارش در جریان نباید با isBuyer در سطل خریدار بیفتد');
  assert.equal(funnel.buckets.in_progress[0].phone, '09120001111');
  assert.equal(funnel.buckets.buyer.length, 1);
  assert.equal(funnel.buckets.buyer[0].phone, '09120002222');
});

test('6.3a: pdfReceiptService.js calls doc.destroy() in finally', () => {
  const src = fs.readFileSync('web/src/services/pdfReceiptService.js', 'utf8');
  assert.ok(
    src.includes('finally') && /r\.doc\?\.destroy\?\.\(\)|r\?\.doc\?\.destroy\?\.\(\)/.test(src),
    'pdfReceiptService.js باید r.doc?.destroy?.() را در finally صدا بزند'
  );
});

test('6.3b: xlsxService.js enforces 25MB limit while streaming via getReader()', async () => {
  const src = fs.readFileSync('web/src/services/xlsxService.js', 'utf8');
  assert.ok(
    src.includes('getReader()') && src.includes('reader.cancel()'),
    'xlsxService.js باید stream را با getReader() بخواند و در عبور از سقف ۲۵MB لغو کند'
  );
  // Real zip bomb test: claims 10 bytes uncompressed, actually 26MB of zeros
  const huge = Buffer.alloc(26 * 1024 * 1024, 0x20);
  const zipBuf = buildFakeZipBuffer('xl/sharedStrings.xml', huge, 10);
  const fakeFile = {
    name: 'bomb.xlsx',
    size: zipBuf.byteLength,
    arrayBuffer: async () => zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.byteLength),
  };
  await assert.rejects(() => readSpreadsheetFile(fakeFile), /حجم بازشده فایل اکسل بیش از حد مجاز امنیتی است/);
});

test('6.3c: uiTelemetry.js restores batch to queue on network error and when token is missing', async () => {
  const fakeStore = { getState: () => ({ settings: { backendMode: 'rest', serverUrl: 'https://example.test' } }) };
  _resetTelemetryForTest(fakeStore);
  const prevGetToken = sessionStore.getToken;
  let tokenValue = 'tok_test_1';
  sessionStore.getToken = () => tokenValue;

  try {
    // Verify batch survives network failure and is sent on next attempt
    assert.equal(reportUiEvent({ view: 'سفارش‌ها', action: 'ذخیره سفارش', ok: true, ms: 12 }), true);
    let sentBatches = [];
    const sent0 = await flushUiEvents({
      fetchImpl: async () => {
        throw new Error('network down');
      },
    });
    assert.equal(sent0, 0);
    assert.equal(_getTelemetryQueueForTest().length, 1, 'batch پس از خطای شبکه باید به صف برگردد');
    const sent1 = await flushUiEvents({
      fetchImpl: async (_url, opts) => {
        sentBatches.push(JSON.parse(opts.body).events);
        return { ok: true, status: 200 };
      },
    });
    assert.equal(sent1, 1, 'batch پس از خطای شبکه نباید گم شود');
    assert.equal(sentBatches[0].length, 1);
    assert.equal(sentBatches[0][0].view, 'سفارش‌ها');

    // Verify batch survives missing token
    tokenValue = '';
    assert.equal(reportUiEvent({ view: 'CRM', action: 'ثبت تماس', ok: true, ms: 5 }), true);
    const sentNoTok = await flushUiEvents({ fetchImpl: async () => ({ ok: true, status: 200 }) });
    assert.equal(sentNoTok, 0);
    assert.equal(_getTelemetryQueueForTest().length, 1, 'batch وقتی توکن خالی است باید در صف بماند');
    tokenValue = 'tok_test_2';
    sentBatches = [];
    const sentAfterTok = await flushUiEvents({
      fetchImpl: async (_url, opts) => {
        sentBatches.push(JSON.parse(opts.body).events);
        return { ok: true, status: 200 };
      },
    });
    assert.equal(sentAfterTok, 1, 'batch وقتی توکن برگردد باید ارسال شود');
  } finally {
    sessionStore.getToken = prevGetToken;
    _resetTelemetryForTest(null);
  }
});

test('6.3d: globalSearch.js searches crmData.cd[canon].notes in note filter and respects packer privacy', () => {
  const sampleState = {
    customers: [{ id: 'c1', name: 'علی امیری', phone: '09123456789', note: '' }],
    calls: [],
    orders: [],
  };
  const crmData = {
    cd: {
      '989123456789': {
        notes: [{ date: '1405/09/10', text: 'ارسال فقط با تیپاکس ویژه زعفرانیه' }],
      },
    },
  };
  const adminRes = runUnifiedSearch(
    'زعفرانیه',
    { state: sampleState, crmData, role: { isAdmin: true, permissions: ['*'] } },
    { filter: 'note' }
  );
  assert.ok(adminRes.length >= 1, 'یادداشت داخل crmData.cd[canon].notes باید در جستجوی یادداشت پیدا شود');
  assert.equal(adminRes[0].type, 'note');
  assert.ok(adminRes[0].subtitle.includes('زعفرانیه'));

  const packerRes = runUnifiedSearch(
    'زعفرانیه',
    { state: sampleState, crmData, role: { role: 'packer', isAdmin: false, permissions: ['parcels.view', 'orders.view'] } },
    { filter: 'note' }
  );
  assert.equal(packerRes.length, 0, 'بسته‌بند نباید به یادداشت پرونده مشتری دسترسی داشته باشد');
});

test('Stage 6 ESM import smoke test for modified modules', async () => {
  const mods = [
    '../web/src/modules/productsCatalog.js',
    '../web/src/modules/products.js',
    '../web/src/modules/productsEditModal.js',
    '../web/src/modules/analyticsHub.js',
    '../web/src/modules/salesFunnel.js',
    '../web/src/services/pdfReceiptService.js',
    '../web/src/services/xlsxService.js',
    '../web/src/services/uiTelemetry.js',
    '../web/src/ui/globalSearch.js',
  ];
  for (const m of mods) {
    const loaded = await import(m);
    assert.ok(loaded && typeof loaded === 'object', `بارگذاری ${m} موفق باشد`);
  }
});
