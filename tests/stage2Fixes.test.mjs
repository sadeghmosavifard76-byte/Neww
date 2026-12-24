import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { normalizeOrderFinV6 } from '../web/src/core/accountingModelV6.js';
import { deriveOrderLines, markParcelBarcodeNotified } from '../web/src/core/orderLines.js';
import { showUndoOutcomeToast } from '../web/src/ui/operatorCard.js';

// --- 2.1: supplierDispatchModal.js ---
test('Stage 2.1: supplierDispatchModal parses Persian digits in cartonCount and reads color/size via deriveOrderLines', () => {
  const src = fs.readFileSync('web/src/modules/supplierDispatchModal.js', 'utf8');
  assert.match(src, /import\s*\{[^}]*\btoLatinDigits\b[^}]*\}\s*from\s*'\.\.\/core\/jalali\.js'/, 'must import toLatinDigits');
  assert.match(src, /import\s*\{[^}]*\bderiveOrderLines\b[^}]*\}\s*from\s*'\.\.\/core\/orderLines\.js'/, 'must import deriveOrderLines');
  assert.match(src, /toLatinDigits\(/, 'must convert Persian/Arabic digits in cartonCount');
  assert.match(src, /deriveOrderLines\(/, 'must read line color/size from deriveOrderLines');
});

// --- 2.2: accountingModelV6.js normalizeOrderFinV6 ---
test('Stage 2.2: normalizeOrderFinV6 syncs color/size/supplier with orderLines.js without multi-line leakage', () => {
  const multiOrder = {
    id: 'ord_m1',
    product: 'کیف ترکیبی',
    color: 'مشکی',
    size: '42',
    supplier: 'تأمین‌کننده عمومی',
    lines: [
      { lineId: 'ord_m1_ln_1', name: 'کیف A', qty: 1, color: 'قهوه‌ای', size: 'L', supplier: 'تأمین ۱', buyPrice: 500000 },
      { lineId: 'ord_m1_ln_2', name: 'کمربند B', qty: 2, supplier: 'تأمین ۲', buyPrice: 200000 },
    ],
  };

  // Case A: derive from order.lines (no base.lines)
  const finFromOrder = normalizeOrderFinV6(multiOrder.id, {}, multiOrder);
  const derived = deriveOrderLines(multiOrder, finFromOrder);
  assert.equal(finFromOrder.lines.length, 2);
  assert.equal(finFromOrder.lines[0].color, derived[0].color);
  assert.equal(finFromOrder.lines[0].size, derived[0].size);
  assert.equal(finFromOrder.lines[0].supplier, derived[0].supplier);
  // Second line has no color/size; order-level color/size MUST NOT leak into it
  assert.equal(finFromOrder.lines[1].color, undefined);
  assert.equal(finFromOrder.lines[1].size, undefined);
  assert.equal(finFromOrder.lines[1].supplier, 'تأمین ۲');

  // Case B: preserve explicit base.lines color/size/supplier and backfill from order.lines when omitted
  const finFromBase = normalizeOrderFinV6(multiOrder.id, {
    lines: [
      { lineId: 'ord_m1_ln_1', name: 'کیف A', qty: 1, buyPrice: 500000, color: 'عسلی', size: 'XL', supplier: 'تأمین ویژه' },
      { lineId: 'ord_m1_ln_2', name: 'کمربند B', qty: 2, buyPrice: 200000 },
    ],
  }, multiOrder);
  assert.equal(finFromBase.lines[0].color, 'عسلی');
  assert.equal(finFromBase.lines[0].size, 'XL');
  assert.equal(finFromBase.lines[0].supplier, 'تأمین ویژه');
  assert.equal(finFromBase.lines[1].color, undefined);
  assert.equal(finFromBase.lines[1].size, undefined);
  assert.equal(finFromBase.lines[1].supplier, 'تأمین ۲');

  // Case C: legacy single-line order preserves order-level color/size/supplier
  const legacyOrder = {
    id: 'ord_leg1',
    product: 'کفش کلاسیک',
    color: 'زرشکی',
    size: '41',
    supplier: 'تولیدی کفش',
  };
  const finLegacy = normalizeOrderFinV6(legacyOrder.id, { buy: 800000 }, legacyOrder);
  assert.equal(finLegacy.lines.length, 1);
  assert.equal(finLegacy.lines[0].color, 'زرشکی');
  assert.equal(finLegacy.lines[0].size, '41');
  assert.equal(finLegacy.lines[0].supplier, 'تولیدی کفش');
});

// --- 2.3: operatorCard.js showUndoOutcomeToast pagehide & visibilitychange ---
function createFakeDom() {
  const winListeners = new Map();
  const docListeners = new Map();
  const addTo = (map, ev, fn) => {
    if (!map.has(ev)) map.set(ev, new Set());
    map.get(ev).add(fn);
  };
  const removeFrom = (map, ev, fn) => {
    map.get(ev)?.delete(fn);
  };
  const emit = (map, ev) => {
    for (const fn of [...(map.get(ev) || [])]) fn();
  };

  const stack = {
    children: [],
    appendChild(el) {
      this.children.push(el);
    },
  };
  const makeEl = (tag) => {
    const elListeners = new Map();
    return {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      type: '',
      attrs: {},
      children: [],
      removed: false,
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      appendChild(c) {
        this.children.push(c);
      },
      addEventListener(ev, fn) {
        addTo(elListeners, ev, fn);
      },
      click() {
        emit(elListeners, 'click');
      },
      remove() {
        this.removed = true;
      },
    };
  };

  const fakeDoc = {
    visibilityState: 'visible',
    getElementById(id) {
      return id === 'toast-stack' ? stack : null;
    },
    createElement: makeEl,
    addEventListener: (ev, fn) => addTo(docListeners, ev, fn),
    removeEventListener: (ev, fn) => removeFrom(docListeners, ev, fn),
  };
  const fakeWin = {
    addEventListener: (ev, fn) => addTo(winListeners, ev, fn),
    removeEventListener: (ev, fn) => removeFrom(winListeners, ev, fn),
  };
  return {
    fakeDoc,
    fakeWin,
    winListeners,
    docListeners,
    stack,
    emitPageHide: () => emit(winListeners, 'pagehide'),
    emitVisibility: (state) => {
      fakeDoc.visibilityState = state;
      emit(docListeners, 'visibilitychange');
    },
  };
}

test('Stage 2.3: showUndoOutcomeToast finalizes once on pagehide and visibilitychange(hidden), undo stays intact', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  try {
    // (a) pagehide flushes onExpire exactly once
    {
      const env = createFakeDom();
      globalThis.document = env.fakeDoc;
      globalThis.window = env.fakeWin;
      let expired = 0;
      let undone = 0;
      const cancel = showUndoOutcomeToast('msg', () => { undone += 1; }, () => { expired += 1; }, 60_000);
      env.emitPageHide();
      env.emitVisibility('hidden');
      assert.equal(expired, 1, 'pagehide must finalize onExpire once');
      assert.equal(undone, 0);
      assert.equal(env.winListeners.get('pagehide')?.size || 0, 0, 'pagehide listener cleaned up');
      assert.equal(env.docListeners.get('visibilitychange')?.size || 0, 0, 'visibilitychange listener cleaned up');
      cancel?.();
    }

    // (b) visibilitychange -> visible does NOT finalize; hidden DOES finalize once
    {
      const env = createFakeDom();
      globalThis.document = env.fakeDoc;
      globalThis.window = env.fakeWin;
      let expired = 0;
      showUndoOutcomeToast('msg', () => {}, () => { expired += 1; }, 60_000);
      env.emitVisibility('visible');
      assert.equal(expired, 0, 'visible state must not finalize');
      env.emitVisibility('hidden');
      env.emitPageHide();
      assert.equal(expired, 1, 'hidden must finalize once without duplicate call');
    }

    // (c) clicking undo cancels finalization, cleans listeners, never triggers onExpire
    {
      const env = createFakeDom();
      globalThis.document = env.fakeDoc;
      globalThis.window = env.fakeWin;
      let expired = 0;
      let undone = 0;
      showUndoOutcomeToast('msg', () => { undone += 1; }, () => { expired += 1; }, 60_000);
      const toastEl = env.stack.children[0];
      const undoBtn = toastEl.children.find((c) => c.tagName === 'BUTTON');
      assert.ok(undoBtn, 'undo button must exist');
      undoBtn.click();
      env.emitPageHide();
      env.emitVisibility('hidden');
      assert.equal(undone, 1, 'undo must run once');
      assert.equal(expired, 0, 'onExpire must not run after undo');
      assert.equal(env.winListeners.get('pagehide')?.size || 0, 0, 'pagehide listener cleaned up after undo');
      assert.equal(env.docListeners.get('visibilitychange')?.size || 0, 0, 'visibilitychange listener cleaned up after undo');
    }
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

// --- 2.4: orders.js openMessageCenterModal must NOT overwrite s.orders[targetIdx] ---
test('Stage 2.4: openMessageCenterModal calls markParcelBarcodeNotified without overwriting order object', () => {
  const ordersSrc = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  const start = ordersSrc.indexOf('export function openMessageCenterModal(');
  assert.ok(start > 0, 'openMessageCenterModal must exist');
  const end = ordersSrc.indexOf('\nexport function openExcelImportModal(', start);
  const fnSrc = ordersSrc.slice(start, end > start ? end : start + 6000);

  assert.match(fnSrc, /markParcelBarcodeNotified\(/, 'openMessageCenterModal must use markParcelBarcodeNotified');
  assert.doesNotMatch(
    fnSrc,
    /s\.orders\[\s*targetIdx\s*\]\s*=\s*markParcelBarcodeNotified\(/,
    'CRITICAL: must NOT assign markParcelBarcodeNotified return value ({ok, allNotified, parcels}) onto s.orders[targetIdx]'
  );

  // Also verify markParcelBarcodeNotified behavior on multi-parcel orders directly
  const order = {
    id: 'ord_mp_1',
    customerName: 'مشتری آزمایشی',
    amount: 3_000_000,
    parcels: [
      { id: 'p1', barcode: '11112222333344445555', notified: false },
      { id: 'p2', barcode: '99998888777766665555', notified: false },
    ],
  };
  const r1 = markParcelBarcodeNotified(order, '11112222333344445555', { actor: 'اپراتور', at: 1000 });
  assert.equal(r1.ok, true);
  assert.equal(r1.allNotified, false);
  assert.equal(order.id, 'ord_mp_1');
  assert.equal(order.barcodeNotified, false);
  assert.equal(order.parcels[0].notified, true);
  assert.equal(order.parcels[1].notified, false);

  const r2 = markParcelBarcodeNotified(order, '99998888777766665555', { actor: 'اپراتور', at: 2000 });
  assert.equal(r2.ok, true);
  assert.equal(r2.allNotified, true);
  assert.equal(order.barcodeNotified, true);
  assert.equal(order.parcels.every((p) => p.notified), true);
});

// --- 2.6: Cache-busting version bump ?v=9.3 ---
test('Stage 2.6: web/index.html and swRegister.js bump asset cache version to 9.3', () => {
  const html = fs.readFileSync('web/index.html', 'utf8');
  assert.doesNotMatch(html, /\?v=9\.2\b/, 'web/index.html must not contain stale ?v=9.2');
  for (const asset of ['tokens.css', 'base.css', 'layout.css', 'components.css', 'app.js']) {
    assert.ok(html.includes(`${asset}?v=9.3`), `web/index.html must reference ${asset}?v=9.3`);
  }
  const swReg = fs.readFileSync('web/src/core/swRegister.js', 'utf8');
  assert.match(swReg, /\.register\('\/sw\.js\?v=9\.3'/, 'swRegister.js must register /sw.js?v=9.3');
});
