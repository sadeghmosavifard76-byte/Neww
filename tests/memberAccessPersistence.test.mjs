import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { createAccountsStore } from '../server/accounts.mjs';
import { deriveCustomRules } from '../server/permissions.mjs';
import { sessionStore } from '../web/src/core/security.js';
import {
  extractServerUserPerms,
  compareMemberAccessWithServer,
  formatServerSavedJalali,
  safeDownloadUrl,
  saveMemberAccessToServer,
  buildMemberEditorHtml,
  openMemberAccessEditor,
  SERVER_SAVED_TEXT,
} from '../web/src/modules/tools.js';

function readAllPermSectionKeys() {
  const src = fs.readFileSync(path.resolve('web/src/modules/tools.js'), 'utf8');
  const m = src.match(/const PERM_SECTIONS = Object\.freeze\(\[([\s\S]*?)\n\]\);/);
  assert.ok(m, 'PERM_SECTIONS block not found in tools.js');
  const keys = [...m[1].matchAll(/key:\s*'([^']+)'/g)].map((x) => x[1]);
  return Array.from(new Set(keys));
}

function makeTempDir(prefix = 'emp-ma-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy in ${timeoutMs}ms`);
}

function startTempServer({ dataDir, port, adminEmail, adminPass }) {
  const child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: path.resolve('.'),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPass,
      JWT_SECRET: 'test-jwt-secret-member-access-461-abcdef123456',
      MIN_CLIENT_PROTOCOL: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += String(d); });
  return {
    child,
    getStderr: () => stderr,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 2500);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    },
  };
}

test('Server accountsStore persists all PERM_SECTIONS keys across restart, strips wildcard *, and returns permsUpdatedAt', async () => {
  const dir = makeTempDir('emp-acc-');
  try {
    const allKeys = readAllPermSectionKeys();
    assert.ok(allKeys.length >= 70, `Expected at least 70 PERM_SECTIONS keys, got ${allKeys.length}`);

    const store1 = createAccountsStore({ dataDir: dir });
    const created = store1.createUser({
      email: 'colleague@example.test',
      name: 'همکار تستی',
      title: 'فروش',
      role: 'staff',
      createdBy: 'owner@example.test',
    });
    assert.equal(created.ok, true);
    const uid = created.user.id;

    const accepted = await store1.acceptToken(created.invite.token, 'StrongPass!9988');
    assert.equal(accepted.ok, true);

    const sections = ['v2', 'o', 'p', 'w', 'priv', 'w1'];
    const upd = store1.updateUser(uid, {
      role: 'staff',
      roleKey: 'operator',
      permissions: [...allKeys, '*'],
      sections,
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.user.permissions.includes('*'), false, 'wildcard * must be stripped');
    assert.equal(typeof upd.user.permsUpdatedAt, 'number');
    assert.ok(upd.user.permsUpdatedAt > 0);
    assert.equal(upd.user.permissions.length, allKeys.length);

    // Simulated restart: fresh createAccountsStore on same dataDir
    const store2 = createAccountsStore({ dataDir: dir });
    const reloaded = store2.getUser(uid);
    assert.ok(reloaded);
    assert.deepEqual([...reloaded.permissions].sort(), [...allKeys].sort());
    assert.deepEqual([...reloaded.sections].sort(), [...sections].sort());
    assert.equal(reloaded.roleKey, 'operator');
    assert.equal(reloaded.permsUpdatedAt, upd.user.permsUpdatedAt);

    // Verify wildcard cannot leak into deriveCustomRules
    const rules = deriveCustomRules({ keys: reloaded.permissions, sections: reloaded.sections });
    assert.ok(rules);
    assert.equal(rules.settings.view, false);
    assert.equal(rules.backups.view, false);
    assert.equal(rules.orders.view, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Live HTTP server: PATCH persists across restart, user accesses allowed endpoint and gets 403 on disallowed, and failures log user_update_failed without payload', async () => {
  const dir = makeTempDir('emp-srv-ma-');
  const port = 43100 + Math.floor(Math.random() * 500);
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const adminEmail = 'owner@test.local';
  const adminPass = 'OwnerPass!12345';
  const allKeys = readAllPermSectionKeys();
  const sections = ['v2', 'o', 'p', 'w'];
  let srv = startTempServer({ dataDir: dir, port, adminEmail, adminPass });
  try {
    await waitForHealth(baseUrl);

    const adminLoginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
      body: JSON.stringify({ email: adminEmail, password: adminPass }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminLogin = await adminLoginRes.json();
    const adminHeaders = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      Authorization: `Bearer ${adminLogin.accessToken}`,
    };

    // Create colleague and accept invite
    const createRes = await fetch(`${baseUrl}/admin/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ email: 'sara@test.local', name: 'سارا رضایی', title: 'اپراتور', role: 'staff' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const userId = created.user.id;

    const acceptRes = await fetch(`${baseUrl}/auth/invite/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
      body: JSON.stringify({ token: created.invite.token, password: 'ValidColleague!9988' }),
    });
    assert.equal(acceptRes.status, 200);

    // PATCH with all PERM_SECTIONS keys + wildcard *
    const patchRes = await fetch(`${baseUrl}/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({
        role: 'staff',
        roleKey: 'operator',
        permissions: [...allKeys, '*'],
        sections,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.user.permissions.includes('*'), false);
    assert.equal(typeof patchJson.user.permsUpdatedAt, 'number');
    assert.equal(patchJson.user.perms, undefined, 'publicUser returns flat permissions, not nested perms');

    // Trigger a failing PATCH (invalid role) to verify user_update_failed audit event
    const badPatchRes = await fetch(`${baseUrl}/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ role: 'admin', name: 'SECRET_BODY_SHOULD_NOT_LOG' }),
    });
    assert.equal(badPatchRes.status, 400);

    // Restart server
    await srv.stop();
    srv = startTempServer({ dataDir: dir, port, adminEmail, adminPass });
    await waitForHealth(baseUrl);

    const adminLogin2 = await (await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
      body: JSON.stringify({ email: adminEmail, password: adminPass }),
    })).json();
    const adminHeaders2 = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      Authorization: `Bearer ${adminLogin2.accessToken}`,
    };

    const getAfterRestart = await (await fetch(`${baseUrl}/admin/users/${encodeURIComponent(userId)}`, {
      headers: adminHeaders2,
    })).json();
    assert.deepEqual([...getAfterRestart.user.permissions].sort(), [...allKeys].sort());
    assert.deepEqual([...getAfterRestart.user.sections].sort(), [...sections].sort());
    assert.equal(getAfterRestart.user.permsUpdatedAt, patchJson.user.permsUpdatedAt);

    // Login as colleague: allowed endpoint (sync/snapshot) -> 200, disallowed endpoint (admin/users) -> 403
    const userLoginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmperorLeatherApp' },
      body: JSON.stringify({ email: 'sara@test.local', password: 'ValidColleague!9988' }),
    });
    assert.equal(userLoginRes.status, 200);
    const userLogin = await userLoginRes.json();
    const userHeaders = {
      'X-Requested-With': 'EmperorLeatherApp',
      Authorization: `Bearer ${userLogin.accessToken}`,
    };

    const allowedRes = await fetch(`${baseUrl}/sync/snapshot`, { headers: userHeaders });
    assert.equal(allowedRes.status, 200, 'Colleague should access allowed snapshot endpoint');

    const deniedRes = await fetch(`${baseUrl}/admin/users`, { headers: userHeaders });
    assert.equal(deniedRes.status, 403, 'Colleague must be denied admin endpoint');

    // Audit log must record user_update_failed with status/code only (no body content)
    const auditRes = await (await fetch(`${baseUrl}/admin/audit?event=user_update_failed`, { headers: adminHeaders2 })).json();
    const auditEvents = auditRes.items || auditRes.events || auditRes.entries || [];
    const failedEvent = auditEvents.find((e) => e && e.event === 'user_update_failed');
    assert.ok(failedEvent, 'Expected user_update_failed audit event');
    assert.equal(failedEvent.detail?.status, 400);
    assert.equal(failedEvent.detail?.code, 'bad_role');
    assert.equal(JSON.stringify(failedEvent).includes('SECRET_BODY_SHOULD_NOT_LOG'), false);
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saveMemberAccessToServer handles success, mismatch, 403, 426, 429, network retry, and timeout accurately', async () => {
  const fakeStore = { getState: () => ({ settings: { apiBaseUrl: 'https://example.test/api/v1' } }) };
  const prevUser = sessionStore.getUser();
  const prevToken = sessionStore.getToken();

  try {
    sessionStore.set({
      accessToken: 'test-token',
      user: { uid: 'owner_1', email: 'owner@example.test', name: 'مالک', role: 'admin' },
    });

    const basePayload = {
      name: 'مریم',
      title: 'فروش',
      email: 'maryam@example.test',
      role: 'staff',
      roleKey: 'operator',
      permissions: ['orders.view', 'orders.edit'],
      sections: ['v2', 'o'],
    };

    // 1. Success + post-PATCH GET verification
    const methods = [];
    const okRes = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async (_url, opts) => {
        methods.push(opts?.method || 'GET');
        if (opts?.method === 'PATCH') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ user: { id: 'usr_123', ...basePayload, permsUpdatedAt: 1700000000000 } }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ user: { id: 'usr_123', ...basePayload, permsUpdatedAt: 1700000000000 } }) };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.message, SERVER_SAVED_TEXT);
    assert.deepEqual(methods, ['PATCH', 'GET']);
    assert.equal(okRes.user.permsUpdatedAt, 1700000000000);

    // 2. Post-PATCH GET mismatch
    const mismatchRes = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async (_url, opts) => {
        if (opts?.method === 'PATCH') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ user: { id: 'usr_123', ...basePayload } }) };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ user: { id: 'usr_123', roleKey: 'operator', permissions: ['orders.view'], sections: ['v2'] } }),
        };
      },
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.code, 'verify_mismatch');
    assert.ok(mismatchRes.message.includes('سرور تغییر را کامل نگرفت'));
    assert.ok(mismatchRes.missingKeys.includes('orders.edit'));
    assert.ok(mismatchRes.missingKeys.includes('section:o'));

    // 3. HTTP 403 (must NOT retry)
    let calls403 = 0;
    const res403 = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async () => {
        calls403 += 1;
        return { ok: false, status: 403, text: async () => JSON.stringify({ error: '' }) };
      },
    });
    assert.equal(res403.ok, false);
    assert.equal(res403.status, 403);
    assert.equal(calls403, 1);
    assert.ok(res403.message.includes('۴۰۳'));

    // 4. HTTP 426 with downloadUrl (must NOT retry)
    let calls426 = 0;
    const res426 = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async () => {
        calls426 += 1;
        return {
          ok: false,
          status: 426,
          text: async () => JSON.stringify({
            error: 'قدیمی',
            code: 'client_outdated',
            downloadUrl: 'https://example.test/releases/latest.apk',
          }),
        };
      },
    });
    assert.equal(res426.ok, false);
    assert.equal(res426.status, 426);
    assert.equal(res426.downloadUrl, 'https://example.test/releases/latest.apk');
    assert.equal(calls426, 1);
    assert.ok(res426.message.includes('قدیمی'));

    // 5. HTTP 429 (must NOT retry)
    let calls429 = 0;
    const res429 = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async () => {
        calls429 += 1;
        return { ok: false, status: 429, text: async () => JSON.stringify({ code: 'rate_limited' }) };
      },
    });
    assert.equal(res429.ok, false);
    assert.equal(res429.status, 429);
    assert.equal(calls429, 1);
    assert.ok(res429.message.includes('۴۲۹'));

    // 6. Network failure retries ONCE then returns network error
    let netCalls = 0;
    const resNet = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      fetchFn: async () => {
        netCalls += 1;
        throw new TypeError('Failed to fetch');
      },
    });
    assert.equal(resNet.ok, false);
    assert.equal(resNet.code, 'network');
    assert.equal(netCalls, 2, 'Network error must retry exactly once');

    // 7. Timeout aborts and returns timeout code
    let timeoutCalls = 0;
    const resTimeout = await saveMemberAccessToServer(fakeStore, basePayload, {
      targetServerId: 'usr_123',
      timeoutMs: 25,
      fetchFn: async (_url, opts) => {
        timeoutCalls += 1;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
          });
        });
      },
    });
    assert.equal(resTimeout.ok, false);
    assert.equal(resTimeout.code, 'timeout');
    assert.equal(timeoutCalls, 1);
  } finally {
    if (prevUser && prevToken) sessionStore.set({ accessToken: prevToken, user: prevUser });
    else sessionStore.clear('test');
  }
});

test('Member editor helpers handle flat publicUser, error panel, retry button, exit lock, and safe URLs', () => {
  const flat = extractServerUserPerms({
    id: 'usr_1',
    roleKey: 'accountant',
    permissions: ['accounting.view', 'orders.view'],
    sections: ['v2', 'priv'],
    permsUpdatedAt: 1700000000000,
  });
  assert.deepEqual(flat.permissions, ['accounting.view', 'orders.view']);
  assert.deepEqual(flat.sections, ['v2', 'priv']);
  assert.equal(flat.roleKey, 'accountant');
  assert.equal(flat.permsUpdatedAt, 1700000000000);

  const cmp = compareMemberAccessWithServer(
    { permissions: ['orders.view', 'orders.edit'], sections: ['v2', 'o'], roleKey: 'operator' },
    { permissions: ['orders.view'], sections: ['v2'], roleKey: 'viewer' }
  );
  assert.equal(cmp.ok, false);
  assert.ok(cmp.missingKeys.includes('orders.edit'));
  assert.ok(cmp.missingKeys.includes('section:o'));
  assert.ok(cmp.missingKeys.some((k) => k.startsWith('roleKey:')));

  assert.equal(safeDownloadUrl('javascript:alert(1)'), '');
  assert.equal(safeDownloadUrl('https://example.test/app.apk'), 'https://example.test/app.apk');

  const jalaliLbl = formatServerSavedJalali(1700000000000);
  assert.ok(jalaliLbl.length > 5 && jalaliLbl.includes('/'));

  const htmlErr = buildMemberEditorHtml({
    draftName: 'سارا',
    draftEmail: 'sara@example.test',
    hasServerUser: true,
    serverUpdatedLabel: jalaliLbl,
    serverDiffWarning: 'نسخه سرور نمایش داده می‌شود.',
    saveError: {
      code: 426,
      message: 'نسخه قدیمی است.',
      downloadUrl: 'https://example.test/latest.apk',
    },
    isSaving: false,
  });
  assert.ok(htmlErr.includes('آخرین ذخیره روی سرور:'));
  assert.ok(htmlErr.includes('نسخه سرور نمایش داده می‌شود.'));
  assert.ok(htmlErr.includes('id="up-error-panel"'));
  assert.ok(htmlErr.includes('id="up-retry"'));
  assert.ok(htmlErr.includes('تلاش دوباره'));
  assert.ok(htmlErr.includes('href="https:&#x2F;&#x2F;example.test&#x2F;latest.apk"'));
  assert.equal(/\bstyle\s*=/.test(htmlErr), false);

  const htmlSaving = buildMemberEditorHtml({
    draftName: 'سارا',
    isSaving: true,
    canDeleteLocal: true,
  });
  assert.match(htmlSaving, /id="up-save"[^>]*disabled/);
  assert.match(htmlSaving, /id="up-cancel"[^>]*disabled/);
  assert.match(htmlSaving, /id="up-delete"[^>]*disabled/);
});

test('openMemberAccessEditor keeps dialog open on error, leaves local store untouched, and shows retry button', async () => {
  const prevDoc = globalThis.document;
  const prevUser = sessionStore.getUser();
  const prevToken = sessionStore.getToken();

  // Lightweight DOM harness sufficient for openDialog + openMemberAccessEditor
  const listenersMap = new WeakMap();
  const makeEl = (tag = 'div', id = '') => {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      open: false,
      disabled: false,
      dataset: {},
      scrollTop: 0,
      _html: '',
      _children: [],
      classList: {
        _set: new Set(),
        add(...cs) { cs.forEach((c) => this._set.add(c)); },
        remove(...cs) { cs.forEach((c) => this._set.delete(c)); },
        toggle(c, v) { if (v) this._set.add(c); else this._set.delete(c); },
      },
      addEventListener(type, fn) {
        let m = listenersMap.get(el);
        if (!m) { m = new Map(); listenersMap.set(el, m); }
        const arr = m.get(type) || [];
        arr.push(fn);
        m.set(type, arr);
      },
      removeEventListener(type, fn) {
        const m = listenersMap.get(el);
        if (!m) return;
        const arr = (m.get(type) || []).filter((f) => f !== fn);
        m.set(type, arr);
      },
      dispatch(type, evt = {}) {
        const m = listenersMap.get(el);
        const arr = m?.get(type) || [];
        arr.forEach((fn) => fn({ target: el, currentTarget: el, preventDefault() {}, stopImmediatePropagation() {}, ...evt }));
      },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch('close'); },
      focus() {},
      scrollIntoView() {},
      querySelector(sel) {
        if (sel === '#perm-editor-root') return editorRoot;
        if (sel === '#up-save') return saveBtn;
        if (sel === '#up-cancel') return cancelBtn;
        if (sel === '#up-retry') return this._html.includes('id="up-retry"') ? retryBtn : null;
        if (sel === '#up-error-panel') return this._html.includes('id="up-error-panel"') ? errPanel : null;
        return null;
      },
      querySelectorAll() { return []; },
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v || ''); },
    };
    return el;
  };

  const dialog = makeEl('dialog', 'app-dialog');
  const titleEl = makeEl('h2', 'dialog-title');
  const closeBtn = makeEl('button', 'dialog-close-btn');
  const bodyEl = makeEl('div', 'dialog-body');
  const editorRoot = makeEl('div', 'perm-editor-root');
  const saveBtn = makeEl('button', 'up-save');
  const cancelBtn = makeEl('button', 'up-cancel');
  const retryBtn = makeEl('button', 'up-retry');
  const errPanel = makeEl('div', 'up-error-panel');

  globalThis.document = {
    getElementById(id) {
      if (id === 'app-dialog') return dialog;
      if (id === 'dialog-title') return titleEl;
      if (id === 'dialog-close-btn') return closeBtn;
      if (id === 'dialog-body') return bodyEl;
      return null;
    },
    createElement(tag) { return makeEl(tag); },
    body: makeEl('body'),
  };

  try {
    sessionStore.set({
      accessToken: 'owner-tok',
      user: { uid: 'owner_1', email: 'owner@example.test', name: 'مالک', role: 'admin' },
    });

    const initialUsers = [
      {
        id: 'u_local_1',
        serverUserId: 'usr_srv_1',
        name: 'سارا رضایی',
        email: 'sara@example.test',
        job: 'فروش',
        roleKey: 'viewer',
        canViewPrivate: false,
        sections: ['v2'],
        permissions: ['orders.view'],
        active: true,
      },
    ];
    let updateCalls = 0;
    const fakeStore = {
      getState: () => ({ users: initialUsers, settings: { apiBaseUrl: 'https://example.test/api/v1' } }),
      getRoleState: () => ({ isAdmin: true, role: 'admin' }),
      update(fn) {
        updateCalls += 1;
        fn({ users: initialUsers });
      },
    };

    const opened = openMemberAccessEditor(
      { store: fakeStore, role: { isAdmin: true, role: 'admin' } },
      initialUsers[0],
      {
        serverUser: {
          id: 'usr_srv_1',
          name: 'سارا رضایی',
          email: 'sara@example.test',
          role: 'viewer',
          roleKey: 'viewer',
          status: 'active',
          permissions: ['orders.view'],
          sections: ['v2'],
          permsUpdatedAt: 1700000000000,
        },
        fetchFn: async (_url, opts) => {
          if (opts?.method === 'PATCH') {
            return {
              ok: false,
              status: 403,
              text: async () => JSON.stringify({ error: 'غیرمجاز' }),
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              user: {
                id: 'usr_srv_1',
                name: 'سارا رضایی',
                email: 'sara@example.test',
                role: 'viewer',
                roleKey: 'viewer',
                status: 'active',
                permissions: ['orders.view'],
                sections: ['v2'],
                permsUpdatedAt: 1700000000000,
              },
            }),
          };
        },
      }
    );

    assert.equal(opened, true);
    assert.equal(dialog.open, true);

    // Wait for initial GET /admin/users/:id
    await new Promise((r) => setTimeout(r, 20));
    // First click arms confirm, second click runs PATCH
    saveBtn.dispatch('click');
    saveBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 30));

    // Must stay open, show error panel + retry button, and NEVER mutate local store
    assert.equal(dialog.open, true, 'Dialog must stay open on save failure');
    assert.equal(updateCalls, 0, 'Local store must NOT be mutated on failed save');
    assert.ok(editorRoot.innerHTML.includes('id="up-error-panel"'), 'Fixed error panel must render');
    assert.ok(editorRoot.innerHTML.includes('id="up-retry"'), 'Retry button must render');
    assert.ok(editorRoot.innerHTML.includes('تلاش دوباره'));
    assert.equal(closeBtn.disabled, false, 'Close button unlocks after request finishes');
  } finally {
    globalThis.document = prevDoc;
    if (prevUser && prevToken) sessionStore.set({ accessToken: prevToken, user: prevUser });
    else sessionStore.clear('test');
  }
});

test('Zero inline styles in member access modules', () => {
  for (const rel of [
    'web/src/modules/tools.js',
    'web/src/modules/serverUsersPanel.js',
    'web/src/ui/teamDirectory.js',
  ]) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(/\bstyle\s*=/.test(src), false, `${rel} must not contain inline style=`);
    assert.equal(/<style\b/i.test(src), false, `${rel} must not contain <style>`);
  }
});
