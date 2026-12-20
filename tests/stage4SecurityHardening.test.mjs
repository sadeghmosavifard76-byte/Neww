import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRateLimitStore } from '../server/rateLimitStore.mjs';

test('Stage 4: rateLimitStore persists lockouts across restarts and grows progressive backoff', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epanel-rl-'));
  try {
    const store1 = createRateLimitStore({ dataDir: tmpDir, loginMaxPerIp: 4, maxBackoffMs: 2000 });
    assert.equal(store1.loginBlocked('10.0.0.1', 'u@test.local'), false);
    assert.equal(store1.getLoginBackoffMs('10.0.0.1', 'u@test.local'), 0);

    store1.recordLoginFail('10.0.0.1', 'u@test.local');
    store1.recordLoginFail('10.0.0.1', 'u@test.local');
    const b2 = store1.getLoginBackoffMs('10.0.0.1', 'u@test.local');
    store1.recordLoginFail('10.0.0.1', 'u@test.local');
    const b3 = store1.getLoginBackoffMs('10.0.0.1', 'u@test.local');
    store1.recordLoginFail('10.0.0.1', 'u@test.local');
    assert.ok(b2 > 0 && b3 > b2, `Expected progressive backoff (${b2} -> ${b3})`);
    assert.equal(store1.loginBlocked('10.0.0.1', 'u@test.local'), true);

    // Reload from disk simulating server restart
    const store2 = createRateLimitStore({ dataDir: tmpDir, loginMaxPerIp: 4, maxBackoffMs: 2000 });
    assert.equal(store2.loginBlocked('10.0.0.1', 'u@test.local'), true);
    assert.ok(store2.loginRetryAfterSeconds('10.0.0.1', 'u@test.local') > 0);
    store2.clearLoginFails('10.0.0.1', 'u@test.local');

    const store3 = createRateLimitStore({ dataDir: tmpDir, loginMaxPerIp: 4, maxBackoffMs: 2000 });
    assert.equal(store3.loginBlocked('10.0.0.1', 'u@test.local'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 4: STRICT_BACKUP_KEY_EXIT=1 refuses startup when BACKUP_ENCRYPTION_KEY is empty', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epanel-bk-'));
  try {
    const res = spawnSync(process.execPath, ['server/server.mjs'], {
      env: {
        ...process.env,
        DATA_DIR: tmpDir,
        PORT: '0',
        ADMIN_PASSWORD: 'Strong!Password#2026',
        JWT_SECRET: 'stage4-strict-backup-key-test-0123456789abcdef',
        BACKUP_ENCRYPTION_KEY: '',
        STRICT_BACKUP_KEY_EXIT: '1',
      },
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /BACKUP_ENCRYPTION_KEY/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 4: Android security configs, WebView bridge origin gate, and CI least privilege', () => {
  const netCfg = fs.readFileSync('app/src/main/res/xml/network_security_config.xml', 'utf8');
  assert.match(netCfg, /cleartextTrafficPermitted="false"/);

  const backupRules = fs.readFileSync('app/src/main/res/xml/backup_rules.xml', 'utf8');
  assert.match(backupRules, /emperor_live_secure\.xml/);
  assert.match(backupRules, /emperor_bio\.xml/);

  const extractRules = fs.readFileSync('app/src/main/res/xml/data_extraction_rules.xml', 'utf8');
  assert.match(extractRules, /<cloud-backup>[\s\S]*emperor_live_secure\.xml[\s\S]*<\/cloud-backup>/);
  assert.match(extractRules, /<device-transfer>[\s\S]*emperor_bio\.xml[\s\S]*<\/device-transfer>/);

  const webViewKt = fs.readFileSync('app/src/main/java/com/example/ui/EmperorWebView.kt', 'utf8');
  assert.match(webViewKt, /private fun isTrusted\(\): Boolean/);
  assert.match(webViewKt, /scheme == "https"/);

  const androidCi = fs.readFileSync('.github/workflows/android-build.yml', 'utf8');
  assert.match(androidCi, /permissions:\s*\n\s*contents:\s*read/);
});
