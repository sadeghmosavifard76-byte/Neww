import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizePersonName,
  stripPersonHonorifics,
  areLikelySamePerson,
  findPossibleDuplicatePerson,
  dedupeTeamPeople,
  readCachedTeamDirectory,
  writeCachedTeamDirectory,
  upsertDirectoryCachePerson,
  removeDirectoryCachePerson,
  clearTeamDirectoryCache,
  fetchTeamDirectory,
  ensureSellerNameInList,
} from '../web/src/ui/teamDirectory.js';
import {
  GRID_ROLE_CARDS,
  PERM_GRID_TILES,
  SIMPLE_GROUP_DEFS,
  getGridTileState,
  cycleGridTileState,
  applyGridTileState,
  getManagerPresetSelection,
  diffPermsFromPreset,
  buildMemberEditorHtml,
  getPresetSelection,
} from '../web/src/modules/tools.js';
import { sessionStore } from '../web/src/core/security.js';

const read = (p) => fs.readFileSync(p, 'utf8');

function withMockStorage(fn) {
  const prev = globalThis.localStorage;
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.localStorage = prev;
      clearTeamDirectoryCache();
    });
}

test('Name normalization and duplicate person detection handle Arabic letters, ZWNJ, and honorifics', () => {
  assert.equal(normalizePersonName('علي\u200cرضا كلاه\u200cكج'), 'علیرضا کلاهکج');
  assert.equal(stripPersonHonorifics('خانم فرشته کلاه کج'), 'فرشته کلاه کج');
  assert.equal(areLikelySamePerson('فرشته', 'خانم فرشته کلاه کج'), true);
  assert.equal(areLikelySamePerson('آقای منصوری', 'منصوری'), true);
  assert.equal(areLikelySamePerson('فرشته', 'مریم رضایی'), false);

  const dup = findPossibleDuplicatePerson('فرشته', [
    { name: 'خانم فرشته کلاه کج', title: 'فروش' },
    { name: 'علی رضایی', title: 'بسته‌بندی' },
  ]);
  assert.ok(dup);
  assert.equal(dup.name, 'خانم فرشته کلاه کج');

  const deduped = dedupeTeamPeople([
    { name: 'منصوري', role: 'staff', roleKey: 'operator', title: '' },
    { name: 'منصوری', role: 'staff', roleKey: 'operator', title: 'فروش' },
    { name: 'مدیر کل', role: 'admin', roleKey: 'admin', title: 'مالک' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped.find((p) => p.name.includes('منصور'))?.title, 'فروش');

  const sellers = ensureSellerNameInList(['فرشته'], 'فرشته');
  assert.equal(sellers.length, 1);
  ensureSellerNameInList(sellers, 'منصوری');
  assert.equal(sellers.length, 2);
});

test('fetchTeamDirectory uses /api/v1/team/directory, caches offline, and falls back to /admin/users without emails on 404 for admin', async () => {
  await withMockStorage(async () => {
    clearTeamDirectoryCache();
    const prevUser = sessionStore.getUser();
    const prevToken = sessionStore.getToken();
    const fakeStore = { getState: () => ({ settings: { apiBaseUrl: 'https://example.test/api/v1' } }) };
    try {
      sessionStore.set({
        accessToken: 'tok-1',
        user: { uid: 'u1', email: 'owner@example.test', name: 'مالک', role: 'admin' },
      });

      // 1) Primary endpoint /team/directory
      const okDir = await fetchTeamDirectory(fakeStore, {
        force: true,
        fetchFn: async (url) => {
          assert.ok(url.endsWith('/team/directory'));
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                ok: true,
                people: [
                  { name: 'مدیر کل', title: 'مالک', role: 'admin', roleKey: 'admin' },
                  { name: 'منصوری', title: 'فروش', role: 'staff', roleKey: 'operator' },
                ],
              }),
          };
        },
      });
      assert.equal(okDir.source, 'directory');
      assert.equal(okDir.people.length, 2);
      assert.equal('email' in okDir.people[0], false);

      // 2) Offline -> reads cached successful directory
      const offline = await fetchTeamDirectory(fakeStore, {
        force: true,
        fetchFn: async () => {
          throw new Error('offline');
        },
      });
      assert.equal(offline.source, 'cache');
      assert.equal(offline.people.length, 2);

      // 3) 404 fallback for online admin strips emails & filters only active
      clearTeamDirectoryCache();
      const fb = await fetchTeamDirectory(fakeStore, {
        force: true,
        fetchFn: async (url) => {
          if (url.endsWith('/team/directory')) {
            return { ok: false, status: 404, text: async () => '{}' };
          }
          assert.ok(url.endsWith('/admin/users'));
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                users: [
                  { name: 'سارا', email: 'sara@secret.test', role: 'staff', status: 'active', perms: { roleKey: 'packer' } },
                  { name: 'حذف‌شده', email: 'old@secret.test', role: 'staff', status: 'disabled' },
                ],
              }),
          };
        },
      });
      assert.equal(fb.source, 'admin-users');
      assert.equal(fb.people.length, 1);
      assert.equal(fb.people[0].name, 'سارا');
      assert.equal('email' in fb.people[0], false);

      // 4) Cache upsert & remove keep directory synced instantly
      upsertDirectoryCachePerson({ name: 'زهرا', title: 'حسابدار', role: 'accountant', roleKey: 'accountant' });
      assert.equal(readCachedTeamDirectory().length, 2);
      removeDirectoryCachePerson('زهرا');
      assert.equal(readCachedTeamDirectory().length, 1);
      writeCachedTeamDirectory([]);
      assert.equal(readCachedTeamDirectory().length, 0);
    } finally {
      if (prevUser && prevToken) sessionStore.set({ accessToken: prevToken, user: prevUser });
      else sessionStore.clear('test');
    }
  });
});

test('teamChat reads strictly from teamDirectory cache/endpoint and serverUsersPanel collapses legacy accountless rows', () => {
  const chatSrc = read('web/src/modules/teamChat.js');
  const chatCodeOnly = chatSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(chatCodeOnly.includes('teamDirectory.js'));
  assert.ok(chatCodeOnly.includes('readCachedTeamDirectory'));
  assert.ok(chatCodeOnly.includes('fetchTeamDirectory'));
  assert.equal(/\bstate\.users\b/.test(chatCodeOnly), false, 'teamChat must not read state.users');
  assert.equal(/\blists\?\.sellers\b|\blists\.sellers\b/.test(chatCodeOnly), false, 'teamChat must not read lists.sellers');

  const srvSrc = read('web/src/modules/serverUsersPanel.js');
  assert.ok(srvSrc.includes('tm-legacy-box'));
  assert.ok(srvSrc.includes('قدیمی‌ها بدون حساب'));
  assert.ok(srvSrc.includes('tm-dup-merge'));
  assert.ok(srvSrc.includes('ensureSellerNameInList'));
  assert.ok(srvSrc.includes('upsertDirectoryCachePerson'));
});

test('PERM_GRID_TILES covers 100% of PERM_SECTIONS keys with zero lost permissions and 3-state tile cycling', () => {
  assert.equal(GRID_ROLE_CARDS.length, 5);
  assert.deepEqual(
    GRID_ROLE_CARDS.map((c) => c.id),
    ['operator', 'packer', 'accountant', 'viewer', 'manager']
  );
  assert.equal(PERM_GRID_TILES.length, 9);

  // Extract every key declared in PERM_SECTIONS inside tools.js
  const toolsSrc = read('web/src/modules/tools.js');
  const secMatch = toolsSrc.match(/const PERM_SECTIONS = Object\.freeze\(\[([\s\S]*?)\n\]\);/);
  assert.ok(secMatch, 'PERM_SECTIONS declaration missing');
  const sectionKeys = Array.from(secMatch[1].matchAll(/key:\s*'([^']+)'/g)).map((m) => m[1]);
  assert.ok(sectionKeys.length >= 40);

  const mappedKeys = new Set();
  for (const tile of PERM_GRID_TILES) {
    for (const k of [...tile.viewKeys, ...tile.editKeys, ...tile.extraKeys]) {
      assert.equal(mappedKeys.has(k), false, `duplicate key ${k} in PERM_GRID_TILES`);
      mappedKeys.add(k);
    }
  }

  for (const key of sectionKeys) {
    assert.ok(mappedKeys.has(key), `PERM_SECTIONS key "${key}" missing from PERM_GRID_TILES`);
  }
  assert.ok(mappedKeys.has('data.view'), 'data.view must be mapped');
  assert.ok(mappedKeys.has('users.manage'), 'users.manage must be mapped');

  // Verify every key in SIMPLE_GROUP_DEFS is also covered
  for (const grp of SIMPLE_GROUP_DEFS) {
    for (const it of grp.items()) {
      assert.ok(mappedKeys.has(it.key), `SIMPLE_GROUP_DEFS key "${it.key}" missing from PERM_GRID_TILES`);
    }
  }

  // 3-state cycle: none -> view -> edit -> none
  assert.equal(cycleGridTileState('none'), 'view');
  assert.equal(cycleGridTileState('view'), 'edit');
  assert.equal(cycleGridTileState('edit'), 'none');

  // CRM tile keeps crm.view_all OFF by default when turned on
  const crmTile = PERM_GRID_TILES.find((t) => t.id === 'crm');
  const afterView = applyGridTileState(crmTile, 'view', new Set(), false);
  assert.equal(getGridTileState(crmTile, afterView.permissions, afterView.canViewPrivate), 'view');
  assert.equal(afterView.permissions.has('crm.view_all'), false);
  const afterEdit = applyGridTileState(crmTile, 'edit', afterView.permissions, afterView.canViewPrivate);
  assert.equal(getGridTileState(crmTile, afterEdit.permissions, afterEdit.canViewPrivate), 'edit');
  assert.equal(afterEdit.permissions.has('crm.view_all'), false);
  const afterNone = applyGridTileState(crmTile, 'none', afterEdit.permissions, afterEdit.canViewPrivate);
  assert.equal(getGridTileState(crmTile, afterNone.permissions, afterNone.canViewPrivate), 'none');

  // Manager preset keeps serverRole safe as 'staff' and diffPermsFromPreset works cleanly
  const mgr = getManagerPresetSelection();
  assert.equal(mgr.serverRole, 'staff');
  assert.equal(mgr.permissions.has('*'), false);
  const mgrDiff = diffPermsFromPreset(mgr.permissions, mgr.canViewPrivate, 'manager');
  assert.equal(mgrDiff.isModified, false);
  assert.equal(mgrDiff.presetLabel, 'مدیر');
});

test('Grid permissions editor UI renders 5 role chips, 9 square tiles, crm.view_all prompt, collapsed fine drawer, and preserves scroll', () => {
  const op = getPresetSelection('operator');
  // Without private flag enabled, CRM tile stays closed so scope prompt is hidden
  const htmlClosed = buildMemberEditorHtml({
    draftName: 'علی رضایی',
    draftEmail: 'ali@example.test',
    draftRoleKey: 'operator',
    draftPerms: op.permissions,
    draftPriv: false,
    advancedOpen: false,
  });
  assert.equal(htmlClosed.includes('data-crm-scope="own"'), false);

  // With private flag enabled and CRM active, explicit own/all prompt is shown
  const html = buildMemberEditorHtml({
    draftName: 'علی رضایی',
    draftEmail: 'ali@example.test',
    draftRoleKey: 'operator',
    draftPerms: op.permissions,
    draftPriv: true,
    advancedOpen: false,
  });
  assert.equal((html.match(/data-role-card="/g) || []).length, 5);
  assert.equal((html.match(/data-tile-cycle="/g) || []).length, 9);
  assert.equal((html.match(/data-tile-fine="/g) || []).length, 9);
  assert.ok(html.includes('perm-tile-grid'));
  assert.ok(html.includes('تنظیم دقیق‌تر'));
  assert.ok(html.includes('data-crm-scope="own"'));
  assert.ok(html.includes('data-crm-scope="all"'));
  assert.equal(html.includes('id="ua-adv-body"'), false);

  const toolsSrc = read('web/src/modules/tools.js');
  assert.ok(toolsSrc.includes('const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;'));
  assert.ok(toolsSrc.includes('nextScrollEl.scrollTop = prevScrollTop;'));

  const css = read('web/styles/components.css');
  assert.match(css, /\.perm-tile-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.perm-tile\s*\{[^}]*min-height:\s*(?:9[6-9]|1[0-9]{2})px/);

  // Zero inline style= or <style> in newly added/edited JS modules
  for (const rel of ['web/src/ui/teamDirectory.js', 'web/src/modules/teamChat.js']) {
    const src = read(rel);
    assert.equal(/\bstyle\s*=/.test(src), false, `${rel} must not contain inline style=`);
    assert.equal(/<style\b/i.test(src), false, `${rel} must not contain <style>`);
  }
});
