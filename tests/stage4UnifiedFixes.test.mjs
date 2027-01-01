import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { sessionStore } from '../web/src/core/security.js';
import {
  fetchAuthenticatedAttachmentUrl,
} from '../web/src/services/chatMedia.js';
import {
  fetchProductCovers,
  fetchProductPhotoBlobUrl,
} from '../web/src/services/productPhotosApi.js';

test('4.1a: chatMedia.js revokes and clears authBlobUrlCache on logout/expiration', async () => {
  const prevFetch = globalThis.fetch;
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  const revoked = [];
  let createdCount = 0;

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    blob: async () => ({ size: 10, type: 'image/jpeg' }),
  });
  URL.createObjectURL = () => `blob:chat-${++createdCount}`;
  URL.revokeObjectURL = (u) => revoked.push(u);

  const fakeStore = { getState: () => ({ settings: { backendMode: 'rest', serverUrl: 'https://srv.test' } }) };
  try {
    sessionStore.set({ accessToken: 'tok_chat_1', user: { id: 'u1', role: 'admin' }, expiresIn: 3600 });
    const url1 = await fetchAuthenticatedAttachmentUrl(fakeStore, '/api/v1/chat/attachments/a1');
    assert.equal(url1, 'blob:chat-1');
    // Cached hit returns same URL
    const url1b = await fetchAuthenticatedAttachmentUrl(fakeStore, '/api/v1/chat/attachments/a1');
    assert.equal(url1b, 'blob:chat-1');

    // Clear session (logout) must revoke object URL and clear cache
    sessionStore.clear('logout');
    assert.ok(revoked.includes('blob:chat-1'), 'باید Object URL کش چت هنگام خروج revoke شود');

    // Re-login fetches fresh URL instead of stale revoked URL
    sessionStore.set({ accessToken: 'tok_chat_2', user: { id: 'u2', role: 'admin' }, expiresIn: 3600 });
    const url2 = await fetchAuthenticatedAttachmentUrl(fakeStore, '/api/v1/chat/attachments/a1');
    assert.equal(url2, 'blob:chat-2', 'پس از خروج نباید Object URL کاربر قبلی برگردد');
  } finally {
    sessionStore.clear();
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  }
});

test('4.1b: productPhotosApi.js revokes authThumbCache and clears coverMapCache on logout/expiration', async () => {
  const prevFetch = globalThis.fetch;
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  const revoked = [];
  let createdCount = 0;
  let coverCalls = 0;

  globalThis.fetch = async (url) => {
    if (String(url).includes('/covers')) {
      coverCalls += 1;
      return { ok: true, status: 200, json: async () => ({ covers: { 'model:a': `/api/v1/products/photos/p${coverCalls}` } }) };
    }
    return { ok: true, status: 200, blob: async () => ({ size: 12, type: 'image/jpeg' }) };
  };
  URL.createObjectURL = () => `blob:prod-${++createdCount}`;
  URL.revokeObjectURL = (u) => revoked.push(u);

  const fakeStore = { getState: () => ({ settings: { backendMode: 'rest', serverUrl: 'https://srv.test' } }) };
  try {
    sessionStore.set({ accessToken: 'tok_prod_1', user: { id: 'u1', role: 'admin' }, expiresIn: 3600 });
    const c1 = await fetchProductCovers(fakeStore);
    assert.equal(c1['model:a'], '/api/v1/products/photos/p1');
    const t1 = await fetchProductPhotoBlobUrl(fakeStore, '/api/v1/products/photos/p1');
    assert.equal(t1, 'blob:prod-1');

    sessionStore.clear('expired');
    assert.ok(revoked.includes('blob:prod-1'), 'باید authThumbCache هنگام انقضای نشست revoke شود');

    sessionStore.set({ accessToken: 'tok_prod_2', user: { id: 'u2', role: 'admin' }, expiresIn: 3600 });
    const c2 = await fetchProductCovers(fakeStore);
    assert.equal(coverCalls, 2, 'coverMapCache باید پس از انقضای نشست پاک شود');
    assert.equal(c2['model:a'], '/api/v1/products/photos/p2');
    const t2 = await fetchProductPhotoBlobUrl(fakeStore, '/api/v1/products/photos/p1');
    assert.equal(t2, 'blob:prod-2', 'authThumbCache نباید URL منقضی قبلی را برگرداند');
  } finally {
    sessionStore.clear();
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  }
});

test('4.2: chatAlerts.js and staffReportPanel.js clear session with unauthorized and stop loop on HTTP 401', () => {
  const alertsSrc = fs.readFileSync('web/src/ui/chatAlerts.js', 'utf8');
  assert.ok(
    alertsSrc.includes("sessionStore.clear('unauthorized')") && /res\.status === 401[\s\S]{0,120}break;/.test(alertsSrc),
    'chatAlerts.js باید روی 401 نشست را پاک کند و حلقه را متوقف سازد'
  );

  const srSrc = fs.readFileSync('web/src/modules/staffReportPanel.js', 'utf8');
  assert.ok(
    srSrc.includes("sessionStore.clear('unauthorized')") && srSrc.includes('401'),
    'staffReportPanel.js باید روی 401 نشست را با unauthorized پاک کند'
  );

  // Confirm liveCalls.js (protected) was NOT modified unexpectedly by Stage 4
  const liveSrc = fs.readFileSync('web/src/services/liveCalls.js', 'utf8');
  assert.ok(liveSrc.includes('err?.status === 401'), 'ساختار فایل محافظت‌شده liveCalls.js باید سالم بماند');
});

test('4.3: floatingWidget.js reloads cfg and selectedIds when active user changes', () => {
  const src = fs.readFileSync('web/src/modules/floatingWidget.js', 'utf8');
  assert.ok(
    src.includes('loadUserPrefs') && src.includes('syncActiveUser'),
    'floatingWidget.js باید هنگام تغییر حساب کاربر تنظیمات و selectedIds را مجدداً بارگذاری کند'
  );
  assert.ok(
    /onExpired\s*\?\.\(/.test(src) || src.includes('subscribe'),
    'floatingWidget.js باید به تغییر نشست/حساب گوش دهد'
  );
});

test('4.4: tools.js rolls back local user on server error, uses parseNumericInput for #lapsed-days-in, and serverUsersPanel.js populates base permissions', () => {
  const toolsSrc = fs.readFileSync('web/src/modules/tools.js', 'utf8');
  assert.ok(
    toolsSrc.includes('parseNumericInput') &&
      /lapsed-days-in[\s\S]{0,120}|parseNumericInput\([^)]*lapsed-days-in/.test(toolsSrc) &&
      toolsSrc.includes("parseNumericInput(root.querySelector('#lapsed-days-in')"),
    'tools.js باید #lapsed-days-in را با parseNumericInput بخواند'
  );
  assert.equal(
    toolsSrc.includes('prevLocalSnapshot'),
    false,
    'tools.js نباید پیش از تأیید سرور حافظه محلی را تغییر دهد یا از prevLocalSnapshot استفاده کند'
  );
  assert.ok(
    toolsSrc.includes('commitLocal(r.user || null)'),
    'tools.js باید تنها پس از پاسخ موفق سرور، حافظه محلی را از روی کاربر تأییدشده سرور به‌روزرسانی کند'
  );

  const srvUsersSrc = fs.readFileSync('web/src/modules/serverUsersPanel.js', 'utf8');
  assert.ok(
    srvUsersSrc.includes('ROLE_PRESETS') && !/permissions:\s*\[\]\s*,/.test(srvUsersSrc.slice(srvUsersSrc.indexOf('saveLocalOnlyMember'), srvUsersSrc.indexOf('saveLocalOnlyMember') + 600)),
    'serverUsersPanel.js نباید کاربر محلی را با permissions: [] بدون مجوز پایه ذخیره کند'
  );
});

test('Stage 4 ESM import smoke test for modified modules', async () => {
  const mods = [
    '../web/src/services/chatMedia.js',
    '../web/src/services/productPhotosApi.js',
    '../web/src/ui/chatAlerts.js',
    '../web/src/modules/staffReportPanel.js',
    '../web/src/modules/floatingWidget.js',
    '../web/src/modules/tools.js',
    '../web/src/modules/serverUsersPanel.js',
  ];
  for (const m of mods) {
    const loaded = await import(m);
    assert.ok(loaded && typeof loaded === 'object', `بارگذاری ${m} باید موفق باشد`);
  }
});
