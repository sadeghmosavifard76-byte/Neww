import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  CLIENT_PROTOCOL,
  isClientVersionLocked,
  isApiV1Url,
  installClientVersionHook,
  _resetHookForTest,
} from '../web/src/core/clientVersionHook.js';

import {
  LOCK_TITLE,
  LOCK_BODY,
  validateDownloadUrl,
  isAndroidHost,
  clearCachesAndReload,
  renderClientVersionLockHtml,
  showClientVersionLock,
} from '../web/src/ui/clientVersionLock.js';

function makeFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    get size() {
      return map.size;
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeFakeDom() {
  const nodes = new Map();
  const bodyChildren = [];
  const classes = new Set();
  const winListeners = [];

  const appShell = {
    id: 'app-shell',
    inert: false,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
  };
  const quickDial = {
    id: 'quick-dial-wrap',
    hidden: false,
  };
  nodes.set('app-shell', appShell);
  nodes.set('quick-dial-wrap', quickDial);

  const doc = {
    body: {
      classList: {
        add: (c) => classes.add(c),
        contains: (c) => classes.has(c),
      },
      appendChild(el) {
        bodyChildren.push(el);
        if (el.id) nodes.set(el.id, el);
        return el;
      },
    },
    getElementById: (id) => nodes.get(id) || null,
    createElement(tag) {
      const attrs = {};
      const listeners = {};
      let _html = '';
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        setAttribute(k, v) {
          attrs[k] = v;
        },
        getAttribute(k) {
          return attrs[k];
        },
        set innerHTML(v) {
          _html = String(v);
        },
        get innerHTML() {
          return _html;
        },
        addEventListener(type, fn) {
          (listeners[type] ||= []).push(fn);
        },
        querySelector(sel) {
          if (sel === '#cvl-reload-btn' && _html.includes('id="cvl-reload-btn"')) {
            return {
              disabled: false,
              textContent: '',
              addEventListener(type, fn) {
                (listeners[`reload:${type}`] ||= []).push(fn);
              },
              click() {
                (listeners['reload:click'] || []).forEach((f) => f());
              },
            };
          }
          if (sel === '#cvl-download-btn' && _html.includes('id="cvl-download-btn"')) {
            return { focused: false, focus() { this.focused = true; } };
          }
          return null;
        },
        _triggerReloadClick() {
          (listeners['reload:click'] || []).forEach((f) => f());
        },
      };
      return el;
    },
  };

  return { doc, appShell, quickDial, bodyChildren, classes, winListeners };
}

test('CLIENT_PROTOCOL is 2 and isApiV1Url matches only /api/v1/ paths', () => {
  assert.equal(CLIENT_PROTOCOL, 2);
  assert.equal(isApiV1Url('/api/v1/orders', 'https://app.example.ir'), true);
  assert.equal(isApiV1Url('https://emperor-leather.weblines.ir/api/v1/health', 'https://app.example.ir'), true);
  assert.equal(isApiV1Url(new Request('https://app.example.ir/api/v1/state'), 'https://app.example.ir'), true);

  assert.equal(isApiV1Url('/api/v2/orders', 'https://app.example.ir'), false);
  assert.equal(isApiV1Url('/assets/app.js', 'https://app.example.ir'), false);
  assert.equal(isApiV1Url('https://example.com/foo?next=/api/v1/bar', 'https://app.example.ir'), false);
  assert.equal(isApiV1Url('', 'https://app.example.ir'), false);
});

test('installClientVersionHook wraps fetch once and adds X-Emperor-Client only on /api/v1/', async () => {
  _resetHookForTest();
  const calls = [];
  const win = {
    location: { origin: 'https://emperor.example.ir' },
    fetch: async (input, init) => {
      calls.push({ input, init });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };

  assert.equal(installClientVersionHook(win), true);
  assert.equal(installClientVersionHook(win), false);

  await win.fetch('/api/v1/orders', { method: 'GET', headers: { 'X-Custom': '1' } });
  await win.fetch('/static/logo.png', { method: 'GET' });
  await win.fetch('https://other.example.ir/api/v1/ping', { method: 'GET' });
  await win.fetch(new Request('https://emperor.example.ir/api/v1/state', { headers: { Authorization: 'Bearer tok' } }));

  assert.equal(calls.length, 4);

  const h0 = new Headers(calls[0].init.headers);
  assert.equal(h0.get('X-Emperor-Client'), '2');
  assert.equal(h0.get('X-Custom'), '1');

  assert.equal(calls[1].init?.headers, undefined);

  const h2 = new Headers(calls[2].init.headers);
  assert.equal(h2.get('X-Emperor-Client'), '2');

  const h3 = new Headers(calls[3].init.headers);
  assert.equal(h3.get('X-Emperor-Client'), '2');
  assert.equal(h3.get('Authorization'), 'Bearer tok');
});

test('426 without client_outdated code does not lock the client', async () => {
  _resetHookForTest();
  let lockCalled = 0;
  const win = {
    location: { origin: 'https://emperor.example.ir' },
    fetch: async () =>
      new Response(JSON.stringify({ code: 'other_upgrade', error: 'nope' }), {
        status: 426,
        headers: { 'Content-Type': 'application/json' },
      }),
  };

  installClientVersionHook(win, () => { lockCalled += 1; });
  const r = await win.fetch('/api/v1/orders');
  assert.equal(r.status, 426);
  assert.equal(isClientVersionLocked(), false);
  assert.equal(lockCalled, 0);

  const r2 = await win.fetch('/api/v1/orders');
  assert.equal(r2.status, 426);
});

test('426 client_outdated locks UI, blocks subsequent /api/v1/ requests, and preserves localStorage', async () => {
  _resetHookForTest();
  const storage = makeFakeStorage({ pendingQueue: '[{"id":1}]', token: 'keep-me' });
  const fetchCalls = [];
  let lockPayload = null;

  const win = {
    location: { origin: 'https://emperor.example.ir' },
    localStorage: storage,
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      fetchCalls.push(url);
      if (url.startsWith('/api/v1/')) {
        return new Response(
          JSON.stringify({
            code: 'client_outdated',
            error: '<img src=x onerror=alert(1)> باید آپدیت کنید',
            downloadUrl: 'https://github.com/org/repo/releases/latest/download/emperor.apk',
            minProtocol: 2,
          }),
          { status: 426, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('ok', { status: 200 });
    },
  };

  installClientVersionHook(win, (d) => { lockPayload = d; });

  const res = await win.fetch('/api/v1/sync');
  assert.equal(res.status, 426);
  assert.equal(isClientVersionLocked(), true);
  assert.equal(lockPayload?.code, 'client_outdated');
  assert.equal(lockPayload?.minProtocol, 2);

  await assert.rejects(
    () => win.fetch('/api/v1/orders'),
    (err) => err && err.code === 'client_outdated' && err.status === 426
  );

  // Non-/api/v1/ requests still pass through if needed
  const assetRes = await win.fetch('/assets/icon.png');
  assert.equal(assetRes.status, 200);

  assert.deepEqual(fetchCalls, ['/api/v1/sync', '/assets/icon.png']);
  assert.deepEqual(storage.dump(), { pendingQueue: '[{"id":1}]', token: 'keep-me' });
});

test('validateDownloadUrl strictly permits only https://github.com/ without credentials', () => {
  assert.equal(
    validateDownloadUrl('https://github.com/emperor/panel/releases/latest/download/app.apk'),
    'https://github.com/emperor/panel/releases/latest/download/app.apk'
  );
  assert.equal(validateDownloadUrl('https://GITHUB.COM/org/repo/releases'), 'https://github.com/org/repo/releases');

  assert.equal(validateDownloadUrl('http://github.com/org/repo/releases'), '');
  assert.equal(validateDownloadUrl('https://evil.com/app.apk'), '');
  assert.equal(validateDownloadUrl('https://evil-github.com/app.apk'), '');
  assert.equal(validateDownloadUrl('https://github.com.evil.com/app.apk'), '');
  assert.equal(validateDownloadUrl('https://user:pass@github.com/org/repo'), '');
  assert.equal(validateDownloadUrl('javascript:alert(1)'), '');
  assert.equal(validateDownloadUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(validateDownloadUrl(''), '');
});

test('renderClientVersionLockHtml escapes untrusted text and adapts buttons for web vs Android', () => {
  const payload = {
    code: 'client_outdated',
    error: '<script>alert("xss")</script> & خطای نسخه',
    downloadUrl: 'https://github.com/emperor/app/releases/latest',
    minProtocol: 2,
  };

  const webHtml = renderClientVersionLockHtml(payload, { isAndroid: false });
  assert.ok(webHtml.includes(LOCK_TITLE));
  assert.ok(webHtml.includes(LOCK_BODY));
  assert.ok(webHtml.includes('⬇️ دانلود نسخه جدید'));
  assert.ok(webHtml.includes('target="_blank" rel="noopener noreferrer"'));
  assert.ok(webHtml.includes('بروزرسانی صفحه'));
  assert.ok(!webHtml.includes('<script>'));
  assert.ok(webHtml.includes('&lt;script&gt;'));

  const androidHtml = renderClientVersionLockHtml(payload, { isAndroid: true });
  assert.ok(androidHtml.includes('⬇️ دانلود نسخه جدید'));
  assert.ok(!androidHtml.includes('target="_blank"'));
  assert.ok(!androidHtml.includes('id="cvl-reload-btn"'));
  assert.ok(!androidHtml.includes('بروزرسانی صفحه'));

  const badUrlHtml = renderClientVersionLockHtml(
    { ...payload, downloadUrl: 'https://github.com.evil.io/bad.apk' },
    { isAndroid: false }
  );
  assert.ok(!badUrlHtml.includes('id="cvl-download-btn"'));
  assert.ok(badUrlHtml.includes('لینک دانلود معتبر در پاسخ سرور یافت نشد'));
});

test('showClientVersionLock mounts unclosable overlay, blocks Escape, is idempotent, and preserves localStorage', () => {
  const { doc, appShell, quickDial, bodyChildren, classes } = makeFakeDom();
  const storage = makeFakeStorage({ draftOrder: '{"total":500000}' });
  const keyListeners = [];
  const win = {
    localStorage: storage,
    addEventListener: (type, fn, capture) => keyListeners.push({ type, fn, capture }),
  };

  const first = showClientVersionLock(
    {
      code: 'client_outdated',
      downloadUrl: 'https://github.com/emperor/panel/releases/latest',
      minProtocol: 2,
    },
    { doc, win }
  );
  const second = showClientVersionLock({ code: 'client_outdated' }, { doc, win });

  assert.equal(first, second);
  assert.equal(bodyChildren.length, 1);
  assert.equal(first.id, 'client-version-lock');
  assert.equal(first.getAttribute('role'), 'alertdialog');
  assert.equal(first.getAttribute('aria-modal'), 'true');
  assert.equal(appShell.inert, true);
  assert.equal(quickDial.hidden, true);
  assert.equal(classes.has('client-version-locked'), true);
  assert.equal(storage.getItem('draftOrder'), '{"total":500000}');

  const escListener = keyListeners.find((l) => l.type === 'keydown' && l.capture === true);
  assert.ok(escListener);
  let prevented = false;
  let stopped = false;
  escListener.fn({
    key: 'Escape',
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
});

test('isAndroidHost detects EmperorAndroid bridge accurately', () => {
  assert.equal(isAndroidHost({}), false);
  assert.equal(isAndroidHost({ EmperorAndroid: { isAndroidHost: () => false } }), false);
  assert.equal(isAndroidHost({ EmperorAndroid: { isAndroidHost: () => true } }), true);
  assert.equal(isAndroidHost({ EmperorAndroid: {} }), true);
});

test('clearCachesAndReload unregisters SWs, deletes CacheStorage keys, reloads, and keeps localStorage', async () => {
  const storage = makeFakeStorage({ syncQueue: '[1,2,3]' });
  let unregistered = 0;
  const deletedCaches = [];
  let reloaded = false;

  const win = {
    localStorage: storage,
    navigator: {
      serviceWorker: {
        getRegistrations: async () => [
          { unregister: async () => { unregistered += 1; return true; } },
          { unregister: async () => { unregistered += 1; return true; } },
        ],
      },
    },
    caches: {
      keys: async () => ['emp-shell-v1', 'emp-data-v1'],
      delete: async (k) => { deletedCaches.push(k); return true; },
    },
    location: {
      reload: () => { reloaded = true; },
    },
  };

  await clearCachesAndReload(win);

  assert.equal(unregistered, 2);
  assert.deepEqual(deletedCaches, ['emp-shell-v1', 'emp-data-v1']);
  assert.equal(reloaded, true);
  assert.equal(storage.getItem('syncQueue'), '[1,2,3]');
});

test('clientVersionLock.js remains lazy-loaded and startup JS graph stays strictly under 185,000 bytes', () => {
  const visited = new Set();
  const stack = [path.resolve('web/src/app.js')];
  let totalBytes = 0;
  const staticImportRe = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  while (stack.length) {
    const file = stack.pop();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const code = fs.readFileSync(file, 'utf8');
    totalBytes += Buffer.byteLength(code, 'utf8');
    let m;
    staticImportRe.lastIndex = 0;
    while ((m = staticImportRe.exec(code))) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      stack.push(path.resolve(path.dirname(file), spec));
    }
  }
  assert.ok(!visited.has(path.resolve('web/src/ui/clientVersionLock.js')), 'clientVersionLock.js must stay lazy-loaded');
  assert.ok(visited.has(path.resolve('web/src/core/clientVersionHook.js')), 'clientVersionHook.js should load statically');
  assert.ok(totalBytes < 185_000, `Startup JS budget exceeded: ${totalBytes} >= 185000`);
});

test('installClientVersionHook handles getter-only window.fetch without crashing bootstrap', async () => {
  _resetHookForTest();
  let seenHeaders = null;
  const baseFetch = async (_input, init) => {
    seenHeaders = new Headers(init?.headers);
    return new Response('{}', { status: 200 });
  };
  // Configurable getter-only fetch (wraps via Object.defineProperty)
  const cfgWin = { location: { origin: 'https://emperor.example.ir' } };
  Object.defineProperty(cfgWin, 'fetch', { get: () => baseFetch, configurable: true, enumerable: true });
  assert.equal(installClientVersionHook(cfgWin), true);
  await cfgWin.fetch('/api/v1/health');
  assert.equal(seenHeaders?.get('X-Emperor-Client'), String(CLIENT_PROTOCOL));

  // Non-configurable getter-only fetch (fails gracefully instead of throwing TypeError)
  _resetHookForTest();
  const lockedWin = { location: { origin: 'https://emperor.example.ir' } };
  Object.defineProperty(lockedWin, 'fetch', { get: () => baseFetch, configurable: false, enumerable: true });
  assert.equal(installClientVersionHook(lockedWin), false);
});

