import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseInviteHashToken,
  evaluatePasswordRules,
} from '../web/src/ui/invitePage.js';
import {
  LEGACY_TO_SERVER_ROLE_MAP,
  mapPresetToServerRole,
  hasDuplicateServerEmail,
  buildInviteShareUrl,
} from '../web/src/modules/serverUsersPanel.js';
import { checkPasswordPolicy } from '../server/accounts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'web');

function walkStaticImportGraph(entryFile) {
  const visited = new Set();
  const queue = [path.resolve(entryFile)];
  const staticImportRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file) || !fs.existsSync(file)) continue;
    visited.add(file);
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(staticImportRe)) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      if (fs.existsSync(target)) queue.push(target);
    }
  }
  let totalBytes = 0;
  for (const f of visited) totalBytes += fs.statSync(f).size;
  return { files: Array.from(visited), totalBytes };
}

test('Stage 6: parseInviteHashToken extracts valid invite tokens and rejects malformed hashes', () => {
  const valid = 'abcDEF_1234567890-xyzABC';
  assert.equal(parseInviteHashToken(`#/invite/${valid}`), valid);
  assert.equal(parseInviteHashToken(`#/invite/${valid}?foo=1`), valid);
  assert.equal(parseInviteHashToken('#/invite/short'), '');
  assert.equal(parseInviteHashToken('#/orders'), '');
  assert.equal(parseInviteHashToken(''), '');
});

test('Stage 6: client password rules stay aligned with server checkPasswordPolicy', () => {
  const email = 'ahmadreza@example.test';
  const cases = [
    'short1',
    'onlylettersabcdef',
    '1234567890',
    'password1',
    'emperor123',
    'aaaaaaaaaa',
    'ahmadreza-9999',
    'Strong-Pass-2026-x9',
  ];
  for (const pw of cases) {
    const srvErr = checkPasswordPolicy(pw, email);
    const cliRes = evaluatePasswordRules(pw, email);
    assert.equal(cliRes.ok, srvErr === '', `Mismatch for password "${pw}": server="${srvErr}" client="${cliRes.error}"`);
  }
});

test('Stage 6: explicit 8-to-3 role mapping never produces secondary admin and handles all presets', () => {
  assert.equal(LEGACY_TO_SERVER_ROLE_MAP.length, 8);
  const expected = {
    none: 'viewer',
    viewer: 'viewer',
    packer: 'packer',
    operator: 'staff',
    crm_only: 'staff',
    seller: 'staff',
    sales: 'staff',
    accountant: 'accountant',
    supervisor: 'staff',
    admin: 'staff',
  };
  for (const [preset, srvRole] of Object.entries(expected)) {
    assert.equal(mapPresetToServerRole(preset), srvRole, `Preset ${preset} should map to ${srvRole}`);
  }
});

test('Stage 6: duplicate server email prevention and invite share URL formatting', () => {
  const serverUsers = [
    { id: 'usr_1', email: 'sara@example.test', status: 'active' },
    { id: 'usr_2', email: 'old@example.test', status: 'deleted' },
  ];
  assert.equal(hasDuplicateServerEmail('Sara@Example.test ', serverUsers), true);
  assert.equal(hasDuplicateServerEmail('OLD@example.test', serverUsers), true);
  assert.equal(hasDuplicateServerEmail('new@example.test', serverUsers), false);
  assert.equal(buildInviteShareUrl('/#/invite/token12345'), '/#/invite/token12345');
});

test('Stage 6: all new UI modules stay lazy-loaded and static startup graph stays under 185KB', () => {
  const appSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'app.js'), 'utf8');
  const moreSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'ui', 'mobileMoreSheet.js'), 'utf8');
  const toolsSrc = fs.readFileSync(path.join(WEB_DIR, 'src', 'modules', 'tools.js'), 'utf8');

  assert.ok(appSrc.includes("import('./ui/invitePage.js')"));
  assert.ok(moreSrc.includes("import('./changePasswordModal.js')"));
  assert.ok(toolsSrc.includes("import('./serverUsersPanel.js')"));

  const graph = walkStaticImportGraph(path.join(WEB_DIR, 'src', 'app.js'));
  const relFiles = graph.files.map((f) => path.relative(WEB_DIR, f).replace(/\\/g, '/'));
  for (const lazyOnly of [
    'src/ui/invitePage.js',
    'src/ui/changePasswordModal.js',
    'src/modules/serverUsersPanel.js',
  ]) {
    assert.equal(relFiles.includes(lazyOnly), false, `${lazyOnly} must NOT be statically imported at startup`);
  }
  assert.ok(graph.totalBytes < 185_000, `Expected startup JS < 185KB, got ${graph.totalBytes} bytes`);
});
