import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyAuditLink,
  normalizeAuditSearch,
  sanitizeAuditPath,
  summarizeAuditElements,
  validateAuditTarget,
} from '../scripts/uiAuditCore.mjs';
import { sanitizeUiAuditReport } from '../server/aiSupervisor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('QA target accepts only HTTPS staging hosts or loopback and strips query/hash', () => {
  assert.deepEqual(validateAuditTarget('https://emperor-test.weblines.ir/app?token=never#x'), {
    appUrl: 'https://emperor-test.weblines.ir/app',
    origin: 'https://emperor-test.weblines.ir',
    hostname: 'emperor-test.weblines.ir',
  });
  assert.throws(() => validateAuditTarget('https://emperor-leather.weblines.ir'), /اجرای تست روی سرور اصلی/);
  assert.throws(() => validateAuditTarget('https://emperor-leather.weblines.ir', { allowNonTestHost: true }), /اجرای تست روی سرور اصلی/);
  assert.throws(() => validateAuditTarget('https://user:pass@emperor-test.weblines.ir'), /اطلاعات ورود در URL ممنوع/);
  assert.throws(() => validateAuditTarget('http://emperor-test.weblines.ir'), /فقط HTTPS/);
  assert.equal(validateAuditTarget('http://127.0.0.1:3000').origin, 'http://127.0.0.1:3000');
});

test('link classifier blocks production/API/mutation routes and does not probe external links by default', () => {
  const origin = 'https://emperor-test.weblines.ir';
  assert.equal(classifyAuditLink('/orders', origin, origin).action, 'get');
  assert.equal(classifyAuditLink('/api/v1/admin/delete', origin, origin).status, 'blocked');
  assert.equal(classifyAuditLink('/logout', origin, origin).status, 'blocked');
  assert.equal(classifyAuditLink('/orders?id=12345678', origin, origin).status, 'inventory_only');
  assert.equal(classifyAuditLink('https://emperor-leather.weblines.ir/api/v1/orders', origin, origin).status, 'blocked');
  assert.equal(classifyAuditLink('https://example.org/help', origin, origin).status, 'inventory_only');
  assert.equal(classifyAuditLink('https://example.org/help', origin, origin, { checkExternal: true }).action, 'head');
  assert.equal(classifyAuditLink('javascript:alert(1)', origin, origin).status, 'blocked');
  assert.equal(classifyAuditLink('tel:+989121234567', origin, origin).hrefType, 'tel');
  assert.equal(classifyAuditLink('https://user:pass@example.org/private', origin, origin, { checkExternal: true }).status, 'blocked');
  assert.equal(classifyAuditLink('#orders', origin, origin).action, 'anchor');
});

test('coverage summary distinguishes tested, skipped, inventory-only and disabled controls', () => {
  const summary = summarizeAuditElements([
    { type: 'route', status: 'tested' },
    { type: 'button', status: 'tested' },
    { type: 'button', status: 'skipped' },
    { type: 'link', status: 'failed' },
    { type: 'form', status: 'inventory_only' },
    { type: 'input', status: 'disabled' },
    { type: 'link', status: 'blocked' },
  ], 2);
  assert.deepEqual(summary, {
    pages: 1, buttons: 2, links: 2, forms: 1,
    passed: 2, failed: 3, skipped: 2, inventoryOnly: 1,
    disabled: 1, brokenLinks: 1,
  });
});

test('path sanitizer removes encoded email/phone and opaque record identifiers', () => {
  assert.equal(sanitizeAuditPath('/customers/test%40example.com/09121234567/123e4567-e89b-12d3-a456-426614174000'), '/customers/[email]/[شماره]/[id]');
});

test('search normalization handles Persian spacing and Unicode compatibility', () => {
  assert.equal(normalizeAuditSearch('  ناظر‌   هوشمند  '), 'ناظر هوشمند');
});

test('server sanitizer redacts encoded PII, JWTs and preserves new coverage counters', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature_signature';
  const report = sanitizeUiAuditReport({
    id: 'uiqa-sanitize-01',
    baseUrl: 'https://emperor-test.weblines.ir',
    summary: { buttons: 3, inventoryOnly: 2, productionOriginBlocked: 1 },
    elements: [{ id: 'a', type: 'link', route: '/customers/test%40example.com', label: `secret ${jwt}`, status: 'blocked' }],
  });
  const text = JSON.stringify(report);
  assert.ok(!text.includes('test@example.com'));
  assert.ok(!text.includes(jwt));
  assert.equal(report.summary.inventoryOnly, 2);
  assert.equal(report.summary.productionOriginBlocked, 1);
});

test('runner is wired to npm and blocks production origin while avoiding route-click duplication', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const runner = fs.readFileSync(path.join(root, 'scripts/run-ui-audit.mjs'), 'utf8');
  assert.equal(pkg.scripts['test:ui-audit'], 'node scripts/run-ui-audit.mjs');
  assert.ok(fs.existsSync(path.join(root, '.github/workflows/ui-audit.yml')));
  assert.match(runner, /productionOriginBlocked/);
  assert.match(runner, /clickedSafe\.add\(candidate\.key\)/);
  const safeSelectorBlock = runner.match(/const safeSelector = \[([\s\S]*?)\]\.join/);
  assert.ok(safeSelectorBlock);
  assert.doesNotMatch(safeSelectorBlock[1], /nav-item|bnav-item/);
});
