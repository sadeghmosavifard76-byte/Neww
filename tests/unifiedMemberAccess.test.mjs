import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SIMPLE_ROLE_CARDS,
  SIMPLE_GROUP_DEFS,
  SERVER_SAVED_TEXT,
  CRM_VIEW_ALL_HELPER_TEXT,
  normalizeBaseRole,
  canOpenMemberAccessEditor,
  getPresetSelection,
  detectMatchingPreset,
  diffPermsFromPreset,
  buildMemberEditorHtml,
  buildMemberAccessSummary,
  saveMemberAccessToServer,
} from '../web/src/modules/tools.js';
import { renderTelefonchyTabHtml } from '../web/src/modules/crmTelefonchyTab.js';
import { ROLE_PRESETS, sessionStore } from '../web/src/core/security.js';
import { buildUnifiedTeamList, WIZARD_ROLE_CARDS } from '../web/src/modules/serverUsersPanel.js';

const read = (p) => fs.readFileSync(p, 'utf8');

function checkKotlinBalance(code) {
  let i = 0;
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"') {
      if (code.slice(i, i + 3) === '"""') {
        i += 3;
        while (i < n && code.slice(i, i + 3) !== '"""') i++;
        i += 3;
      } else {
        i++;
        while (i < n && code[i] !== '"') {
          if (code[i] === '\\') i += 2;
          else i++;
        }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      i++;
      if (code[i] === '\\') i += 2;
      else i++;
      if (code[i] === "'") i++;
      continue;
    }
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
    i++;
  }
  return { braces, parens, brackets, ok: braces === 0 && parens === 0 && brackets === 0 };
}

test('SIMPLE_ROLE_CARDS exposes exactly 4 ROLE_PRESETS cards and never admin', () => {
  assert.deepEqual(
    SIMPLE_ROLE_CARDS.map((c) => c.id),
    ['operator', 'packer', 'accountant', 'viewer']
  );
  assert.equal(SIMPLE_ROLE_CARDS.some((c) => c.id === 'admin'), false);
  assert.equal(normalizeBaseRole('admin'), 'staff');
  assert.equal(normalizeBaseRole('supervisor'), 'staff');
  assert.equal(normalizeBaseRole('packer'), 'packer');
  assert.equal(normalizeBaseRole('accountant'), 'accountant');
  assert.equal(normalizeBaseRole('viewer'), 'viewer');
  assert.equal(CRM_VIEW_ALL_HELPER_TEXT, 'خاموش = فقط تماس‌های خودش');
  assert.equal(SERVER_SAVED_TEXT, 'روی سرور ذخیره شد ✅');
});

test('Selecting each of the 4 cards sets permissions strictly equal to ROLE_PRESETS', () => {
  for (const card of SIMPLE_ROLE_CARDS) {
    const sel = getPresetSelection(card.id);
    const expected = new Set((ROLE_PRESETS[card.id].permissions || []).filter((k) => k !== '*'));
    assert.deepEqual(sel.permissions, expected, `preset ${card.id} permissions mismatch`);
    assert.deepEqual(sel.sections, ROLE_PRESETS[card.id].sections, `preset ${card.id} sections mismatch`);
    assert.equal(sel.permissions.has('crm.view_all'), false, `${card.id} must keep crm.view_all off by default`);
    const diff = diffPermsFromPreset(sel.permissions, sel.canViewPrivate, card.id);
    assert.equal(diff.isModified, false);
    assert.equal(diff.changedCount, 0);
    assert.ok(diff.summaryText.includes('بدون تغییر'));
    assert.ok(diff.summaryText.includes(card.label));
  }

  // Verify diff counter when user changes permissions
  const op = getPresetSelection('operator');
  const tweaked = new Set(op.permissions);
  tweaked.add('crm.view_all');
  tweaked.delete('o.sms');
  const diffTweaked = diffPermsFromPreset(tweaked, op.canViewPrivate, 'operator');
  assert.equal(diffTweaked.isModified, true);
  assert.equal(diffTweaked.changedCount, 2);
  assert.ok(diffTweaked.summaryText.includes('مورد تغییر کرده'));

  assert.equal(detectMatchingPreset('packer'), 'packer');
  assert.equal(detectMatchingPreset('accountant'), 'accountant');
  assert.equal(detectMatchingPreset('viewer'), 'viewer');
});

test('No permissions deleted: CRM puts crm.view_all first and low-priority keys live in other group', () => {
  const crmGroup = SIMPLE_GROUP_DEFS.find((g) => g.id === 'crm');
  assert.ok(crmGroup, 'crm group missing');
  const crmItems = crmGroup.items();
  assert.equal(crmItems[0].key, 'crm.view_all', 'crm.view_all must be at top of CRM group');
  assert.equal(crmItems[0].helper, 'خاموش = فقط تماس‌های خودش');

  const otherGroup = SIMPLE_GROUP_DEFS.find((g) => g.id === 'other');
  assert.ok(otherGroup, 'other (سایر) group missing');
  const otherKeys = otherGroup.items().map((i) => i.key);
  assert.ok(otherKeys.includes('today.view'));
  assert.ok(otherKeys.includes('analytics.view'));
  assert.ok(otherKeys.includes('tools.export'));
  assert.ok(otherKeys.includes('data.view'));

  // Ensure every non-wildcard key in all non-admin ROLE_PRESETS exists in SIMPLE_GROUP_DEFS
  const allUiKeys = new Set(SIMPLE_GROUP_DEFS.flatMap((g) => g.items().map((i) => i.key)));
  for (const key of ['operator', 'packer', 'accountant', 'viewer']) {
    for (const perm of ROLE_PRESETS[key].permissions) {
      if (perm === '*' || perm === 'priv.view') continue;
      assert.ok(allUiKeys.has(perm), `permission ${perm} from ${key} must not be deleted from UI`);
    }
  }
});

test('Grid permissions editor shows 5 role cards, 9 square tiles, and keeps fine-grained keys collapsed', () => {
  const op = getPresetSelection('operator');
  const collapsedHtml = buildMemberEditorHtml({
    draftName: 'علی رضایی',
    draftEmail: 'ali@example.test',
    draftJob: 'فروش',
    draftRoleKey: 'operator',
    draftPerms: op.permissions,
    draftPriv: op.canViewPrivate,
    advancedOpen: false,
    hasServerUser: true,
    serverStatus: 'active',
  });

  // Hide advanced checkboxes and "این عضو چه می‌بیند" summary while fine-grained drawer is closed
  assert.equal(collapsedHtml.includes('id="ua-adv-body"'), false);
  assert.equal(collapsedHtml.includes('id="ua-summary-acc"'), false);
  assert.equal(collapsedHtml.includes('data-item-key='), false);
  assert.ok(collapsedHtml.includes('این همکار کیست؟'));
  assert.ok(collapsedHtml.includes('کارش چیست؟'));
  assert.ok(collapsedHtml.includes('perm-tile-grid'));
  assert.ok(collapsedHtml.includes('تنظیم دقیق‌تر'));
  assert.ok(collapsedHtml.includes('کلیدهای ریز و جستجو ▾'));
  assert.ok(collapsedHtml.includes('بدون تغییر'));
  assert.equal(collapsedHtml.includes('مدیر کل'), false);

  assert.equal((collapsedHtml.match(/data-role-card="/g) || []).length, 5, '5 role chips at top');
  assert.equal((collapsedHtml.match(/data-tile-cycle="/g) || []).length, 9, '9 permission grid tiles');
  assert.equal((collapsedHtml.match(/data-tile-fine="/g) || []).length, 9, '9 fine-tune buttons');

  // When fine-grained drawer is expanded, groups start collapsed and summary card is inside (closed)
  const expandedHtml = buildMemberEditorHtml({
    draftName: 'علی رضایی',
    draftEmail: 'ali@example.test',
    draftRoleKey: 'operator',
    draftPerms: op.permissions,
    draftPriv: op.canViewPrivate,
    advancedOpen: true,
  });
  assert.ok(expandedHtml.includes('id="ua-adv-body"'));
  assert.ok(expandedHtml.includes('id="ua-summary-acc"'));
  assert.equal(/<details class="ua-summary-acc"[^>]*\bopen\b/.test(expandedHtml), false);
  assert.equal(/<details class="ua-group-acc[^>]*\bopen\b/.test(expandedHtml), false);
});

test('buildMemberAccessSummary returns plain-Persian rows including calls scope', () => {
  const ownSummary = buildMemberAccessSummary({
    perms: new Set(['orders.view', 'orders.create', 'customers.view']),
    canViewPrivate: true,
  });
  assert.equal(ownSummary.length, 6);
  assert.equal(ownSummary.find((r) => r.key === 'orders')?.value, 'می‌بیند و ثبت می‌کند');
  assert.equal(ownSummary.find((r) => r.key === 'customers')?.value, 'فقط مشاهده');
  assert.equal(ownSummary.find((r) => r.key === 'calls_scope')?.value, 'فقط خودش');
  assert.equal(ownSummary.find((r) => r.key === 'accounting')?.value, 'مخفی');

  const allSummary = buildMemberAccessSummary({
    perms: new Set(['crm.view_all', 'crm.view', 'accounting.view']),
    canViewPrivate: true,
  });
  assert.equal(allSummary.find((r) => r.key === 'calls_scope')?.value, 'همه');
  assert.equal(allSummary.find((r) => r.key === 'accounting')?.value, 'فقط مشاهده');
});

test('canOpenMemberAccessEditor blocks users without users.manage permission', () => {
  const mockCan = (role, key) => Array.isArray(role?.permissions) && role.permissions.includes(key);
  assert.equal(canOpenMemberAccessEditor(null, mockCan), false);
  assert.equal(canOpenMemberAccessEditor({ role: 'staff', isAdmin: false, permissions: ['orders.view'] }, mockCan), false);
  assert.equal(canOpenMemberAccessEditor({ role: 'staff', isAdmin: false, permissions: ['users.manage'] }, mockCan), true);
  assert.equal(canOpenMemberAccessEditor({ role: 'admin', isAdmin: true, permissions: [] }, mockCan), true);
});

test('Saving unmodified preset sends exact ROLE_PRESETS permissions and reports real HTTP 2xx only', async () => {
  const fakeStore = { getState: () => ({ settings: { apiBaseUrl: 'https://example.test/api/v1' } }) };
  const prevUser = sessionStore.getUser();
  const prevToken = sessionStore.getToken();

  try {
    sessionStore.set({
      accessToken: 'test-token',
      user: { uid: 'owner_1', email: 'owner@example.test', name: 'مالک', role: 'admin' },
    });

    const packerPreset = getPresetSelection('packer');
    let capturedBody = null;
    const okRes = await saveMemberAccessToServer(
      fakeStore,
      {
        name: 'سارا محمدی',
        title: 'بسته‌بندی',
        email: 'sara@example.test',
        role: packerPreset.serverRole,
        roleKey: packerPreset.roleKey,
        permissions: Array.from(packerPreset.permissions),
        sections: packerPreset.sections,
      },
      {
        targetServerId: 'usr_sara',
        fetchFn: async (_url, opts) => {
          if (opts?.method === 'PATCH') {
            capturedBody = JSON.parse(opts.body);
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({ ok: true, user: { id: 'usr_sara', ...capturedBody } }),
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ user: { id: 'usr_sara', ...capturedBody } }),
          };
        },
      }
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.message, SERVER_SAVED_TEXT);
    assert.equal(capturedBody.role, 'packer');
    assert.equal(capturedBody.roleKey, 'packer');
    assert.deepEqual(
      [...capturedBody.permissions].sort(),
      [...ROLE_PRESETS.packer.permissions].sort()
    );
    assert.deepEqual(capturedBody.sections, ROLE_PRESETS.packer.sections);

    // Admin role must still be mapped safely to staff and wildcard stripped
    let adminBody = null;
    await saveMemberAccessToServer(
      fakeStore,
      {
        name: 'تست',
        email: 'test@example.test',
        role: 'admin',
        permissions: ['orders.view', '*'],
        sections: ['v2', 'o'],
      },
      {
        targetServerId: 'usr_test',
        fetchFn: async (_url, opts) => {
          if (opts?.method === 'PATCH') {
            adminBody = JSON.parse(opts.body);
            return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, user: { id: 'usr_test', ...adminBody } }) };
          }
          return { ok: true, status: 200, text: async () => JSON.stringify({ user: { id: 'usr_test', ...adminBody } }) };
        },
      }
    );
    assert.equal(adminBody.role, 'staff');
    assert.equal(adminBody.permissions.includes('*'), false);

    const failRes = await saveMemberAccessToServer(
      fakeStore,
      { name: 'علی', email: 'ali@example.test', role: 'staff', permissions: [] },
      {
        targetServerId: 'usr_ali',
        fetchFn: async () => ({
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ error: 'خطای داخلی سرور' }),
        }),
      }
    );
    assert.equal(failRes.ok, false);
    assert.notEqual(failRes.message, SERVER_SAVED_TEXT);
    assert.equal(failRes.message, 'خطای داخلی سرور');
  } finally {
    if (prevUser && prevToken) sessionStore.set({ accessToken: prevToken, user: prevUser });
    else sessionStore.clear('test');
  }
});

test('Member lists are simplified and route to one unified editor with 360px-safe CSS', () => {
  const srvSrc = read('web/src/modules/serverUsersPanel.js');
  const toolsSrc = read('web/src/modules/tools.js');
  const css = read('web/styles/components.css');

  assert.equal(srvSrc.includes('data-srv-role='), false);
  assert.ok(srvSrc.includes('data-srv-edit-access='));
  assert.ok(srvSrc.includes('member-row-simple'));
  assert.ok(srvSrc.includes('srv-more-details'));
  assert.ok(toolsSrc.includes('tools-server-users-slot'));
  assert.ok(toolsSrc.includes('openAccessEditor:'));
  assert.ok(toolsSrc.includes('export function openMemberAccessEditor'));

  // 360px responsive safety checks
  assert.match(css, /@media\s*\(max-width:\s*680px\)[\s\S]*\.ua-preset-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.ua-simple-scroll\s*\{[^}]*overflow-x:\s*hidden/);
  assert.match(css, /\.member-row-edit-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.ua-more-popover\s*\{[^}]*calc\(100vw - 44px\)/);
});

test('Telefonchy tab hides operator filter for scoped staff and shows own-scope copy', () => {
  const scoped = renderTelefonchyTabHtml([], {}, [], { operator: 'سارا' }, { isAdmin: false, canViewAll: false });
  assert.equal(scoped.html.includes('id="tf-op-filter"'), false);
  assert.ok(scoped.html.includes('فقط تماس‌های خودتان نمایش داده می‌شود'));
  assert.ok(scoped.html.includes('فعلاً تماسی به نام شما ثبت نشده.'));

  const withPerm = renderTelefonchyTabHtml([], {}, [], { operator: 'all' }, { isAdmin: false, canViewAll: true });
  assert.ok(withPerm.html.includes('id="tf-op-filter"'));

  const adminView = renderTelefonchyTabHtml([], {}, [], { operator: 'all' }, { isAdmin: true, canViewAll: false });
  assert.ok(adminView.html.includes('id="tf-op-filter"'));
});

test('Zero inline style attributes in touched web JS modules and call form locks operator for staff', () => {
  for (const rel of [
    'web/src/modules/tools.js',
    'web/src/modules/serverUsersPanel.js',
    'web/src/modules/crmTelefonchyTab.js',
    'web/src/modules/contacts.js',
    'web/src/modules/crm.js',
    'web/src/ui/operatorCard.js',
  ]) {
    const src = read(rel);
    assert.equal(/\bstyle\s*=/.test(src), false, `${rel} must not contain inline style=`);
    assert.equal(/<style\b/i.test(src), false, `${rel} must not contain <style>`);
  }

  const crmSrc = read('web/src/modules/crm.js');
  assert.ok(crmSrc.includes('readonly disabled'));
  assert.ok(crmSrc.includes('sessionStore.getUser?.()?.name'));
});

test('Android outgoing call support compiles structurally with zero Log calls and no client operator filter', () => {
  for (const rel of [
    'app/src/main/java/com/example/live/LiveModels.kt',
    'app/src/main/java/com/example/live/CallMonitorService.kt',
    'app/src/main/java/com/example/live/FloatingBubbleManager.kt',
    'app/src/main/java/com/example/live/LiveNotifications.kt',
    'app/src/main/java/com/example/live/QuickReportPanel.kt',
  ]) {
    const kt = read(rel);
    const bal = checkKotlinBalance(kt);
    assert.equal(bal.ok, true, `${rel} has unbalanced delimiters: ${JSON.stringify(bal)}`);
    assert.equal(/\bLog\.[dvieaw]\s*\(/.test(kt), false, `${rel} must not call Android Log.*`);
  }

  const svc = read('app/src/main/java/com/example/live/CallMonitorService.kt');
  assert.ok(svc.includes('isDisplayableCall'));
  assert.equal(svc.includes('ev.call.operator =='), false);
  assert.ok(read('app/src/main/java/com/example/live/LiveNotifications.kt').includes('تماس خروجی'));
  assert.ok(read('app/src/main/java/com/example/live/QuickReportPanel.kt').includes('if (call.isOutbound) "outbound" else "inbound"'));
  assert.ok(
    read('app/src/main/java/com/example/live/QuickReportPanel.kt').includes('lookup.restricted -> if (call.isOutbound) "تماس خروجی" else "تماس ورودی"')
  );
  const toolsSrc = read('web/src/modules/tools.js');
  const viewAllMatches = toolsSrc.match(/key:\s*'crm\.view_all'/g) || [];
  assert.equal(viewAllMatches.length, 1, 'crm.view_all must appear exactly once in PERM_SECTIONS');
  assert.equal(
    read('web/src/modules/contacts.js').includes('فعلاً تماسی به نام شما ثبت نشده.'),
    true
  );
});

test('Simplified Team screen merges local/server records, puts admin first, exposes 5 wizard cards, and removes duplicate sections', () => {
  assert.equal(WIZARD_ROLE_CARDS.length, 5);
  const unified = buildUnifiedTeamList({
    localUsers: [
      { id: 'loc_1', name: 'بهار', email: 'bahar@test.local', roleKey: 'packer', active: true },
      { id: 'loc_2', name: 'قدیمی', email: '', roleKey: 'operator', active: false },
    ],
    serverUsers: [
      { id: 'srv_admin', name: 'مدیر کل', email: 'admin@test.local', role: 'admin', status: 'active' },
      { id: 'srv_bahar', name: 'بهار', email: 'bahar@test.local', role: 'staff', status: 'active', perms: { roleKey: 'packer' } },
      { id: 'srv_off', name: 'غیرفعال', email: 'off@test.local', role: 'viewer', status: 'disabled' },
    ],
    currentUser: { uid: 'srv_admin', name: 'مدیر کل', email: 'admin@test.local', role: 'admin' },
  });

  // No duplicate row for bahar@test.local
  assert.equal(unified.length, 4);
  assert.equal(unified[0].isSelf, true, 'Admin/current user must always be first');
  assert.equal(unified[1].name, 'بهار');
  assert.equal(unified[1].hasAccount, true);
  assert.equal(unified[2].isActive, false, 'Inactive members must be grouped at the bottom');
  assert.equal(unified[3].isActive, false);

  const srvSrc = read('web/src/modules/serverUsersPanel.js');
  const toolsSrc = read('web/src/modules/tools.js');
  assert.equal(srvSrc.includes('اعضای قبلی تیم بدون حساب سرور'), false);
  assert.equal(srvSrc.includes('حساب‌های ورود به سرور'), false);
  assert.equal(toolsSrc.includes('data-tool-card="role-matrix"'), false);
  assert.ok(toolsSrc.includes('id="tm-help-btn"'));
});

