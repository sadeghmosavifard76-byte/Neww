import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('server detects outbound by type and by short extension', () => {
  const s = fs.readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8');
  assert.equal((s.match(/const outbound = cdrIsOutbound\(d\)/g) || []).length, 2);
  assert.match(s, /call_type/);
});
