// حداکثر ۲ نشست فعال برای هر حساب؛ ورود سوم قدیمی‌ترین را باطل می‌کند
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAccountsStore } from '../server/accounts.mjs';

test('حداکثر دو نشست فعال برای هر حساب', async () => {
  let t = 7_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ses2-'));
  const store = createAccountsStore({ dataDir: dir, now: () => t, sessionTtlMs: 600_000 });
  const c = store.createUser({ email: 'two@example.test', name: 'دو', role: 'staff' });
  await store.acceptToken(c.invite.token, 'Sample-Pass-1234-ab');
  const s1 = store.createSession(c.user.id); t += 10;
  const s2 = store.createSession(c.user.id); t += 10;
  const s3 = store.createSession(c.user.id);
  assert.equal(store.validateSession(s1.id, c.user.id), null, 'قدیمی‌ترین نشست باید باطل شود');
  assert.ok(store.validateSession(s2.id, c.user.id));
  assert.ok(store.validateSession(s3.id, c.user.id));
  assert.equal(store.listSessions(c.user.id).length, 2);
});
