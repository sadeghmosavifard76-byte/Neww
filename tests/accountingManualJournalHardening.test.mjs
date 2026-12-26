import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger, AccountingRepository } from '../web/src/core/accountingEngine.js';

const valid = () => ({
  date: '1405/09/27',
  desc: 'سند آزمایشی معتبر',
  lines: [
    { account: 'bank', debit: 125000, credit: 0 },
    { account: 'sales', debit: 0, credit: 125000 },
  ],
});

test('manual journal accepts a balanced integer-Toman entry with known accounts', () => {
  const result = Ledger.validateEntry(valid());
  assert.deepEqual({ ok: result.ok, debit: result.debit, credit: result.credit }, { ok: true, debit: 125000, credit: 125000 });
});

test('manual journal rejects unknown account keys even when totals balance', () => {
  const entry = valid();
  entry.lines[0].account = 'bank_typo';
  assert.equal(Ledger.validateEntry(entry).ok, false);
  assert.throws(() => new AccountingRepository().addManualJournal(entry), /تعریف نشده/);
});

test('manual journal rejects floats, numeric strings, negatives, and unsafe/oversized values', () => {
  for (const invalid of [100.5, '100', -1, Number.MAX_SAFE_INTEGER + 1, 50_000_000_001]) {
    const entry = valid();
    entry.lines[0].debit = invalid;
    entry.lines[1].credit = invalid;
    assert.equal(Ledger.validateEntry(entry).ok, false, `expected ${String(invalid)} to be rejected`);
  }
});

test('manual journal rejects a row with both debit and credit or with neither side', () => {
  const bothSides = valid();
  bothSides.lines[0].credit = 1;
  bothSides.lines[1].credit -= 1;
  assert.equal(Ledger.validateEntry(bothSides).ok, false);

  const emptySide = valid();
  emptySide.lines[0].debit = 0;
  assert.equal(Ledger.validateEntry(emptySide).ok, false);
});

test('manual journal caps line count and validates line objects', () => {
  const tooMany = valid();
  tooMany.lines = Array.from({ length: 101 }, () => ({ account: 'bank', debit: 1, credit: 0 }));
  assert.equal(Ledger.validateEntry(tooMany).ok, false);

  const malformed = valid();
  malformed.lines[0] = null;
  assert.equal(Ledger.validateEntry(malformed).ok, false);
});
