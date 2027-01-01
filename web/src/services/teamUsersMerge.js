/**
 * ادغام ایمن فهرست کاربران با حفظ دسترسی‌های جدیدتر سرور بر اساس permsUpdatedAt
 */
export function mergeUsersByPermsUpdatedAt(prevUsers, nextUsers) {
  const prevArr = Array.isArray(prevUsers) ? prevUsers : [];
  const nextArr = Array.isArray(nextUsers) ? nextUsers : [];
  if (!prevArr.length) return nextArr;
  const prevBySrvId = new Map();
  for (const u of prevArr) {
    if (u && u.serverUserId) prevBySrvId.set(String(u.serverUserId), u);
  }
  return nextArr.map((incoming) => {
    if (!incoming || !incoming.serverUserId) return incoming;
    const existing = prevBySrvId.get(String(incoming.serverUserId));
    if (!existing) return incoming;
    const prevTs = Number(existing.permsUpdatedAt || 0);
    const nextTs = Number(incoming.permsUpdatedAt || 0);
    if (prevTs > 0 && prevTs > nextTs) {
      return {
        ...incoming,
        roleKey: existing.roleKey,
        canViewPrivate: existing.canViewPrivate,
        sections: Array.isArray(existing.sections) ? [...existing.sections] : [],
        permissions: Array.isArray(existing.permissions) ? [...existing.permissions] : [],
        permsUpdatedAt: existing.permsUpdatedAt,
      };
    }
    return incoming;
  });
}
