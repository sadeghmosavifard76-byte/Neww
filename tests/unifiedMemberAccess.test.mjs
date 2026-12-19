import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BASE_ROLES,
  JOB_TITLE_HELPER_TEXT,
  OPERATOR_NAME_HELPER_TEXT,
  BASE_ROLE_HELPER_TEXT,
  BASE_ROLE_CONFIRM_TEXT,
  SERVER_SAVED_TEXT,
  CRM_VIEW_ALL_HELPER_TEXT,
  normalizeBaseRole,
  canOpenMemberAccessEditor,
  getBaseRoleDefaults,
  buildMemberAccessSummary,
  saveMemberAccessToServer,
} from '../web/src/modules/tools.js';
import { renderTelefonchyTabHtml } from '../web/src/modules/crmTelefonchyTab.js';
import { sessionStore } from '../web/src/core/security.js';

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

test('BASE_ROLES exposes only accountant, staff, and viewer (never admin)', () => {
  assert.deepEqual(
    BASE_ROLES.map((r) => r.id),
    ['accountant', 'staff', 'viewer']
  );
  assert.equal(normalizeBaseRole('admin'), 'staff');
  assert.equal(normalizeBaseRole('supervisor'), 'staff');
  assert.equal(normalizeBaseRole('accountant'), 'accountant');
  assert.equal(normalizeBaseRole('viewer'), 'viewer');
  assert.equal(BASE_ROLE_CONFIRM_TEXT, 'تیک‌های فعلی عوض شود؟');
  assert.equal(JOB_TITLE_HELPER_TEXT, 'فقط برای نمایش؛ دسترسی‌ها را تیک‌ها تعیین می‌کنند.');
  assert.equal(
    OPERATOR_NAME_HELPER_TEXT,
    'باید دقیقاً همان نامی باشد که در تنظیمات تلفنچی برای داخلی شما ثبت شده، وگرنه تماس‌های شما دیده نمی‌شود.'
  );
  assert.equal(
    BASE_ROLE_HELPER_TEXT,
    'نقش، نقطه‌ی شروع دسترسی‌هاست. دسترسی دقیق را پایین‌تر خودتان تنظیم می‌کنید.'
  );
  assert.equal(
    CRM_VIEW_ALL_HELPER_TEXT,
    'روشن = این همکار تماس‌های همه را می‌بیند. خاموش = فقط مال خودش.'
  );
});

test('getBaseRoleDefaults resets ticks cleanly and keeps crm.view_all off by default', () => {
  const acc = getBaseRoleDefaults('accountant');
  assert.equal(acc.baseRole, 'accountant');
  assert.equal(acc.canViewPrivate, true);
  assert.equal(acc.permissions.has('accounting.edit'), true);
  assert.equal(acc.permissions.has('crm.view_all'), false);

  const staff = getBaseRoleDefaults('staff');
  assert.equal(staff.baseRole, 'staff');
  assert.equal(staff.canViewPrivate, true);
  assert.equal(staff.permissions.has('orders.create'), true);
  assert.equal(staff.permissions.has('accounting.edit'), false);
  assert.equal(staff.permissions.has('crm.view_all'), false);

  const viewer = getBaseRoleDefaults('viewer');
  assert.equal(viewer.baseRole, 'viewer');
  assert.equal(viewer.canViewPrivate, false);
  assert.equal(viewer.permissions.has('orders.view'), true);
  assert.equal(viewer.permissions.has('orders.create'), false);
  assert.equal(viewer.permissions.has('crm.view_all'), false);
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

  const publicOnlySummary = buildMemberAccessSummary({
    perms: new Set(['crm.view_all', 'customers.view']),
    canViewPrivate: false,
  });
  assert.equal(publicOnlySummary.find((r) => r.key === 'calls_scope')?.value, 'فقط خودش');
  assert.equal(publicOnlySummary.find((r) => r.key === 'customers')?.value, 'مخفی');
});

test('canOpenMemberAccessEditor blocks users without users.manage permission', () => {
  const mockCan = (role, key) => Array.isArray(role?.permissions) && role.permissions.includes(key);
  assert.equal(canOpenMemberAccessEditor(null, mockCan), false);
  assert.equal(canOpenMemberAccessEditor({ role: 'staff', isAdmin: false, permissions: ['orders.view'] }, mockCan), false);
  assert.equal(canOpenMemberAccessEditor({ role: 'staff', isAdmin: false, permissions: ['users.manage'] }, mockCan), true);
  assert.equal(canOpenMemberAccessEditor({ role: 'admin', isAdmin: true, permissions: [] }, mockCan), true);
});

test('saveMemberAccessToServer reports server-saved message strictly on real HTTP 2xx', async () => {
  const fakeStore = { getState: () => ({ settings: { apiBaseUrl: 'https://example.test/api/v1' } }) };
  const prevUser = sessionStore.getUser();
  const prevToken = sessionStore.getToken();

  try {
    sessionStore.set({
      accessToken: 'test-token',
      user: { uid: 'owner_1', email: 'owner@example.test', name: 'مالک', role: 'admin' },
    });

    let capturedBody = null;
    const okRes = await saveMemberAccessToServer(
      fakeStore,
      {
        name: 'علی رضایی',
        title: 'مسئول بسته‌بندی',
        email: 'ali@example.test',
        role: 'admin', // باید در payload به staff تبدیل شود
        permissions: ['orders.view', '*'],
        sections: ['v2', 'o'],
      },
      {
        targetServerId: 'usr_ali',
        fetchFn: async (_url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, user: { id: 'usr_ali', role: 'staff' } }),
          };
        },
      }
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.message, SERVER_SAVED_TEXT);
    assert.equal(capturedBody.role, 'staff');
    assert.equal(capturedBody.permissions.includes('*'), false);
    assert.equal(capturedBody.name, 'علی رضایی');
    assert.equal(capturedBody.title, 'مسئول بسته‌بندی');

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

    const noEmailRes = await saveMemberAccessToServer(
      fakeStore,
      { name: 'علی', email: '', role: 'staff', permissions: [] },
      { fetchFn: async () => { throw new Error('should not fetch'); } }
    );
    assert.equal(noEmailRes.ok, false);
    assert.equal(noEmailRes.reason, 'no_email');
  } finally {
    if (prevUser && prevToken) sessionStore.set({ accessToken: prevToken, user: prevUser });
    else sessionStore.clear('test');
  }
});

test('serverUsersPanel routes editing to unified editor with no duplicate role dropdown', () => {
  const srvSrc = read('web/src/modules/serverUsersPanel.js');
  const toolsSrc = read('web/src/modules/tools.js');
  assert.equal(srvSrc.includes('data-srv-role='), false, 'duplicate inline role select must be removed');
  assert.ok(srvSrc.includes('data-srv-edit-access='), 'unified edit access button missing in server panel');
  assert.ok(toolsSrc.includes('openAccessEditor:'), 'tools.js must pass openAccessEditor to serverUsersPanel');
  assert.ok(toolsSrc.includes('export function openMemberAccessEditor'), 'tools.js must export openMemberAccessEditor');
});

test('Telefonchy tab hides operator filter for scoped staff and shows own-scope copy', () => {
  const scoped = renderTelefonchyTabHtml([], {}, [], { operator: 'سارا' }, { isAdmin: false, canViewAll: false });
  assert.equal(scoped.html.includes('id="tf-op-filter"'), false, 'operator filter must be hidden for scoped staff');
  assert.ok(scoped.html.includes('فقط تماس‌های خودتان نمایش داده می‌شود'));
  assert.ok(scoped.html.includes('فعلاً تماسی به نام شما ثبت نشده.'));

  const withPerm = renderTelefonchyTabHtml([], {}, [], { operator: 'all' }, { isAdmin: false, canViewAll: true });
  assert.ok(withPerm.html.includes('id="tf-op-filter"'), 'operator filter must show with crm.view_all');

  const adminView = renderTelefonchyTabHtml([], {}, [], { operator: 'all' }, { isAdmin: true, canViewAll: false });
  assert.ok(adminView.html.includes('id="tf-op-filter"'), 'operator filter must show for admin');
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
  assert.ok(crmSrc.includes("readonly disabled"), 'call form operator field must be locked for non-admin staff');
  assert.ok(crmSrc.includes('sessionStore.getUser?.()?.name'), 'call form must prefer authenticated user name');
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
  assert.ok(svc.includes('isDisplayableCall'), 'CallMonitorService must accept both inbound and outbound calls');
  assert.equal(svc.includes('ev.call.operator =='), false, 'must not filter by operator on Android client');
  assert.ok(read('app/src/main/java/com/example/live/LiveNotifications.kt').includes('تماس خروجی'));
  assert.ok(read('app/src/main/java/com/example/live/QuickReportPanel.kt').includes('if (call.isOutbound) "outbound" else "inbound"'));
  assert.ok(
    read('app/src/main/java/com/example/live/QuickReportPanel.kt').includes('lookup.restricted -> if (call.isOutbound) "تماس خروجی" else "تماس ورودی"'),
    'QuickReportPanel restricted title must distinguish outbound vs inbound'
  );
  const toolsSrc = read('web/src/modules/tools.js');
  const viewAllMatches = toolsSrc.match(/key:\s*'crm\.view_all'/g) || [];
  assert.equal(viewAllMatches.length, 1, 'crm.view_all must appear exactly once in PERM_SECTIONS');
  assert.equal(
    read('web/src/modules/contacts.js').includes('فعلاً تماسی به نام شما ثبت نشده.'),
    true,
    'My Queue empty state must show scoped message for staff'
  );
});
