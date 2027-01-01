import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNumericString } from '../web/src/ui/numericInput.js';

test('int qty: decimal paste is truncated, not glued (1.5 -> 1, not 15)', () => {
  assert.equal(normalizeNumericString('1.5', { allowDecimal: false, truncateAtDot: true }), '1');
  assert.equal(normalizeNumericString('۱٫۵', { allowDecimal: false, truncateAtDot: true }), '1');
  assert.equal(normalizeNumericString('12', { allowDecimal: false, truncateAtDot: true }), '12');
});
test('money paste keeps old behaviour (no truncation)', () => {
  assert.equal(normalizeNumericString('1.500', { allowDecimal: false }), '1500');
});
