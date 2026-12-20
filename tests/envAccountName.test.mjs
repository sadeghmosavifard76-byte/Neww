import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('env accounts get a fixed display name (chat must not use local operatorName)', () => {
  const s = fs.readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8');
  assert.match(s, /const ENV_ROLE_NAMES/);
  assert.match(s, /name: ENV_ROLE_NAMES\[role\]/);
  assert.match(s, /name: ENV_ROLE_NAMES\[user\.role\]/);
});
