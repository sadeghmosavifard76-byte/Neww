/**
 * ارسال «دسترسی دقیق» هر همکار به حساب سرور او.
 * بدون این مرحله سرور فقط ۴ نقش ثابت را می‌شناخت و تیک‌های «ویرایش دسترسی» روی داده‌ها اثری نداشت.
 * تطبیق حساب سرور و عضو تیم با ایمیل انجام می‌شود.
 */
import { safeJsonParse, sessionStore } from '../core/security.js';
import { resolveServerApiBase } from '../ui/invitePage.js';

async function adminCall(store, path, options = {}) {
  const token = sessionStore.getToken();
  const res = await fetch(`${resolveServerApiBase(store)}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const text = await res.text();
  const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json || {};
}

/** خروجی: { ok, reason? } — هرگز استثنا پرتاب نمی‌کند */
export async function pushAccountPermissions(store, member) {
  try {
    const me = sessionStore.getUser();
    if (!sessionStore.isAuthenticated() || me?.role !== 'admin' || me?.sid) return { ok: false, reason: 'not_admin' };
    const email = String(member?.email || '').trim().toLowerCase();
    if (!email) return { ok: false, reason: 'no_email' };
    const list = await adminCall(store, '/admin/users');
    const acc = (list.users || []).find((u) => String(u.email || '').toLowerCase() === email);
    if (!acc) return { ok: false, reason: 'no_account' };
    if (acc.role === 'admin') return { ok: true, skipped: true };
    const isAdminPreset = member.roleKey === 'admin' || (member.permissions || []).includes('*');
    if (isAdminPreset) return { ok: false, reason: 'admin_preset_needs_server_role' };
    await adminCall(store, `/admin/users/${encodeURIComponent(acc.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        permissions: member.permissions || [],
        sections: member.sections || [],
        roleKey: member.roleKey || '',
      }),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'error', message: err?.message || '' };
  }
}
