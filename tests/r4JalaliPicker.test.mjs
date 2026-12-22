import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { enhanceJalaliDateInputs } from '../web/src/ui/jalaliPicker.js';

function createMiniDomForPicker() {
  const createdButtons = [];
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      type: '',
      id: '',
      value: '',
      textContent: '',
      title: '',
      dataset: {},
      attrs: {},
      children: [],
      listeners: {},
      parentElement: null,
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
      dispatchEvent(ev) {
        const list = this.listeners[ev.type] || [];
        for (const fn of list) fn(ev);
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        newNode.parentElement = this;
        const idx = this.children.indexOf(refNode);
        if (idx >= 0) this.children.splice(idx, 0, newNode);
        else this.children.push(newNode);
        return newNode;
      },
      querySelector(sel) {
        if (sel === '[data-jalali-auto-btn]') {
          return this.children.find((c) => c.dataset?.jalaliAutoBtn) || null;
        }
        return null;
      },
    };
    if (tag === 'button') createdButtons.push(el);
    return el;
  };
  return { makeEl, createdButtons };
}

test('R4: enhanceJalaliDateInputs adds exactly one button per input (idempotent) and skips inputs with existing trigger', () => {
  const prevDoc = globalThis.document;
  const { makeEl, createdButtons } = createMiniDomForPicker();
  globalThis.document = {
    createElement: makeEl,
    body: makeEl('body'),
    getElementById: () => null,
  };

  try {
    const parent1 = makeEl('div');
    const inp1 = makeEl('input');
    inp1.id = 'pk-qw-followup';
    inp1.dataset.jalaliDate = '';
    parent1.appendChild(inp1);

    const parent2 = makeEl('div');
    const inp2 = makeEl('input');
    inp2.id = 'of-date';
    inp2.dataset.jalaliDate = '';
    parent2.appendChild(inp2);

    const container = {
      querySelectorAll(sel) {
        if (sel === 'input[data-jalali-date]') return [inp1, inp2];
        return [];
      },
      querySelector(sel) {
        if (sel === '[data-jalali-trigger="of-date"]') return { dataset: { jalaliTrigger: 'of-date' } };
        return null;
      },
    };

    const added1 = enhanceJalaliDateInputs(container);
    const added2 = enhanceJalaliDateInputs(container);
    assert.equal(added1, 1, 'Should add exactly 1 button for #pk-qw-followup and skip #of-date which already has trigger');
    assert.equal(added2, 0, 'Second call must be idempotent and add 0 buttons');
    assert.equal(createdButtons.length, 1);
    assert.equal(inp1.dataset.jalaliEnhanced, '1');
    assert.equal(inp2.dataset.jalaliEnhanced, '1');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('R4: scan ensures every class="input ltr" Jalali date input in web/src has data-jalali-date or an explicit trigger', () => {
  const allowIds = new Set([
    'cfg-hol',      // comma-separated list of holiday dates
    'as-fystart',   // MM/DD fiscal year start (no year)
  ]);

  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  }

  const missing = [];
  const dateHintRe = /1405\/|شمسی|toJalaliISO\(|addJalaliDays\(|addDaysToJalali\(/;

  for (const file of walk('web/src')) {
    const src = fs.readFileSync(file, 'utf8');
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.includes('<input')) continue;
      if (!/class="[^"]*input ltr/.test(line)) continue;
      if (/type="(?:checkbox|radio|file|color|hidden|password|date)"/.test(line)) continue;
      if (!dateHintRe.test(line)) continue;

      const idMatch = line.match(/\bid="([^"]+)"/);
      const id = idMatch ? idMatch[1] : '';
      if (allowIds.has(id)) continue;
      if (/data-jalali-date/.test(line)) continue;
      if (id && src.includes(`data-jalali-trigger="${id}"`)) continue;

      missing.push(`${file}:${i + 1} (#${id || 'no-id'})`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    `Found Jalali date inputs missing data-jalali-date or data-jalali-trigger:\n${missing.join('\n')}`
  );
});

test('R4: packing delay/note modal and workflow modal mark their follow-up date inputs with data-jalali-date', () => {
  const packing = fs.readFileSync('web/src/modules/packing.js', 'utf8');
  const wfModal = fs.readFileSync('web/src/modules/packingWorkflowModal.js', 'utf8');
  assert.match(packing, /id="pk-qw-followup"[^>]*data-jalali-date/);
  assert.match(packing, /id="pk-date-filter"[^>]*data-jalali-date="month"/);
  assert.match(wfModal, /id="wf-wh-followup"[^>]*data-jalali-date/);
});

test('R4: feedback openDialog and app view-root auto-wire enhanceJalaliDateInputs for new forms', () => {
  const fb = fs.readFileSync('web/src/ui/feedback.js', 'utf8');
  const app = fs.readFileSync('web/src/app.js', 'utf8');
  assert.match(fb, /enhanceJalaliDateInputs\(be\)/);
  assert.match(app, /enhanceJalaliDateInputs\(root\)/);
});
