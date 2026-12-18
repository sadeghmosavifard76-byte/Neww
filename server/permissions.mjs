/**
 * ماتریس متمرکز مجوزها و تفکیک داده بر اساس نقش در سرور (Server RBAC & Role Data Filtering)
 *
 * نقش‌ها: admin | accountant | staff | viewer
 * بخش‌ها: orders | parcels | customers | calls | accounting | privateInfo | settings | backups | teamChat
 * عملیات: view | create | edit | delete | export
 */

export const PERMISSION_DOMAINS = Object.freeze([
  'orders',
  'parcels',
  'customers',
  'calls',
  'accounting',
  'privateInfo',
  'settings',
  'backups',
  'teamChat',
]);

export const PERMISSION_ACTIONS = Object.freeze(['view', 'create', 'edit', 'delete', 'export']);

function buildRule(view, create, edit, deletePerm, exportPerm, extra = {}) {
  return Object.freeze({
    view: Boolean(view),
    create: Boolean(create),
    edit: Boolean(edit),
    delete: Boolean(deletePerm),
    export: Boolean(exportPerm),
    ...extra,
  });
}

const FULL_ACCESS = buildRule(true, true, true, true, true);
const NO_ACCESS = buildRule(false, false, false, false, false);

export const ROLE_PERMISSIONS = Object.freeze({
  admin: Object.freeze({
    orders: FULL_ACCESS,
    parcels: FULL_ACCESS,
    customers: FULL_ACCESS,
    calls: FULL_ACCESS,
    accounting: FULL_ACCESS,
    privateInfo: FULL_ACCESS,
    settings: FULL_ACCESS,
    backups: FULL_ACCESS,
    teamChat: FULL_ACCESS,
  }),
  accountant: Object.freeze({
    orders: buildRule(true, false, false, false, false),
    parcels: buildRule(true, false, false, false, false),
    customers: buildRule(true, false, false, false, false),
    calls: NO_ACCESS,
    accounting: FULL_ACCESS,
    privateInfo: FULL_ACCESS,
    settings: NO_ACCESS,
    backups: NO_ACCESS,
    teamChat: buildRule(true, true, false, false, false),
  }),
  staff: Object.freeze({
    orders: buildRule(true, true, true, false, false),
    parcels: buildRule(true, true, true, false, false),
    customers: buildRule(true, false, false, false, false),
    calls: buildRule(true, false, false, false, false),
    accounting: NO_ACCESS,
    privateInfo: NO_ACCESS,
    settings: NO_ACCESS,
    backups: NO_ACCESS,
    teamChat: buildRule(true, true, false, false, false),
  }),
  viewer: Object.freeze({
    orders: buildRule(true, false, false, false, false, { maskPhone: true, maskAddress: true }),
    parcels: buildRule(true, false, false, false, false, { maskPhone: true, maskAddress: true }),
    customers: NO_ACCESS,
    calls: NO_ACCESS,
    accounting: NO_ACCESS,
    privateInfo: NO_ACCESS,
    settings: NO_ACCESS,
    backups: NO_ACCESS,
    teamChat: NO_ACCESS,
  }),
});

export function normalizeRoleName(roleOrUser) {
  const raw =
    typeof roleOrUser === 'string'
      ? roleOrUser
      : roleOrUser && typeof roleOrUser === 'object'
        ? roleOrUser.role
        : '';
  const r = String(raw || '').trim().toLowerCase();
  if (r === 'admin' || r === 'accountant' || r === 'staff' || r === 'viewer') return r;
  if (r === 'operator') return 'staff';
  return 'guest';
}

export function canRole(roleOrUser, domain, action = 'view') {
  const role = normalizeRoleName(roleOrUser);
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  const rule = perms[domain];
  if (!rule) return false;
  return Boolean(rule[action]);
}

export function getMaskOptionsForRole(roleOrUser) {
  const role = normalizeRoleName(roleOrUser);
  const ordRule = ROLE_PERMISSIONS[role]?.orders;
  return {
    maskPhone: Boolean(ordRule?.maskPhone),
    maskAddress: Boolean(ordRule?.maskAddress),
  };
}

export function maskPhoneValue(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!s) return '';
  return '***';
}

export function maskAddressValue(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!s) return '';
  return '***';
}

function stripOrderFinancials(order) {
  if (!order || typeof order !== 'object') return order;
  if (
    !('accounting' in order) &&
    !('buyCost' in order) &&
    !('buy' in order) &&
    !('profit' in order) &&
    !('netProfit' in order)
  ) {
    return order;
  }
  const copy = { ...order };
  delete copy.accounting;
  delete copy.buyCost;
  delete copy.buy;
  delete copy.profit;
  delete copy.netProfit;
  return copy;
}

export function sanitizeOrderForRole(order, roleOrUser) {
  if (!order || typeof order !== 'object') return order;
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return order;

  const hideFin = !canRole(role, 'accounting', 'view');
  const { maskPhone, maskAddress } = getMaskOptionsForRole(role);
  if (!hideFin && !maskPhone && !maskAddress) return order;

  let copy = hideFin ? stripOrderFinancials(order) : order;
  if (maskPhone || maskAddress) {
    if (copy === order) copy = { ...order };
    if (maskPhone) {
      if ('phone' in copy) copy.phone = maskPhoneValue(copy.phone);
      if ('displayPhone' in copy) copy.displayPhone = maskPhoneValue(copy.displayPhone);
      if ('mobile' in copy) copy.mobile = maskPhoneValue(copy.mobile);
      if ('tel' in copy) copy.tel = maskPhoneValue(copy.tel);
      if ('customerPhone' in copy) copy.customerPhone = maskPhoneValue(copy.customerPhone);
    }
    if (maskAddress) {
      if ('address' in copy) copy.address = maskAddressValue(copy.address);
      if ('fullAddress' in copy) copy.fullAddress = maskAddressValue(copy.fullAddress);
      if ('postalCode' in copy) copy.postalCode = maskAddressValue(copy.postalCode);
      if ('postal_code' in copy) copy.postal_code = maskAddressValue(copy.postal_code);
    }
  }
  return copy;
}

export function sanitizeParcelForRole(parcel, roleOrUser) {
  if (!parcel || typeof parcel !== 'object') return parcel;
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  if (!maskPhone && !maskAddress) return parcel;
  const copy = { ...parcel };
  if (maskPhone) {
    if ('phone' in copy) copy.phone = maskPhoneValue(copy.phone);
    if ('mobile' in copy) copy.mobile = maskPhoneValue(copy.mobile);
    if ('tel' in copy) copy.tel = maskPhoneValue(copy.tel);
  }
  if (maskAddress) {
    if ('address' in copy) copy.address = maskAddressValue(copy.address);
    if ('postalCode' in copy) copy.postalCode = maskAddressValue(copy.postalCode);
    if ('postal_code' in copy) copy.postal_code = maskAddressValue(copy.postal_code);
  }
  return copy;
}

export function sanitizeLinkOrderForRole(linkOrder, roleOrUser) {
  if (!linkOrder || typeof linkOrder !== 'object') return linkOrder;
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  if (!maskPhone && !maskAddress) return linkOrder;
  const copy = { ...linkOrder };
  if (maskPhone && 'phone' in copy) copy.phone = maskPhoneValue(copy.phone);
  if (maskAddress) {
    if ('address' in copy) copy.address = maskAddressValue(copy.address);
    if ('postal_code' in copy) copy.postal_code = maskAddressValue(copy.postal_code);
    if ('postalCode' in copy) copy.postalCode = maskAddressValue(copy.postalCode);
  }
  return copy;
}

function sanitizeOrdersMetaForViewer(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  if (!meta.edits || typeof meta.edits !== 'object') return meta;
  const nextEdits = {};
  for (const [k, v] of Object.entries(meta.edits)) {
    if (!v || typeof v !== 'object') {
      nextEdits[k] = v;
      continue;
    }
    const copy = { ...v };
    if ('phone' in copy) copy.phone = maskPhoneValue(copy.phone);
    if ('address' in copy) copy.address = maskAddressValue(copy.address);
    if ('postal_code' in copy) copy.postal_code = maskAddressValue(copy.postal_code);
    if ('postalCode' in copy) copy.postalCode = maskAddressValue(copy.postalCode);
    nextEdits[k] = copy;
  }
  return { ...meta, edits: nextEdits };
}

export function filterPublicSnapshotForRole(publicPart = {}, roleOrUser) {
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return publicPart;
  if (!canRole(role, 'orders', 'view') && !canRole(role, 'parcels', 'view')) {
    return {};
  }

  const out = {};
  if ('schemaVersion' in publicPart) out.schemaVersion = publicPart.schemaVersion;

  if (canRole(role, 'orders', 'view') && Array.isArray(publicPart.orders)) {
    const src = publicPart.orders;
    const hideFin = !canRole(role, 'accounting', 'view');
    const { maskPhone, maskAddress } = getMaskOptionsForRole(role);
    if (!hideFin && !maskPhone && !maskAddress) {
      out.orders = src;
    } else {
      const dst = new Array(src.length);
      for (let i = 0; i < src.length; i += 1) {
        dst[i] = sanitizeOrderForRole(src[i], role);
      }
      out.orders = dst;
    }
  }

  if (canRole(role, 'parcels', 'view') && Array.isArray(publicPart.parcels)) {
    const src = publicPart.parcels;
    const { maskPhone, maskAddress } = getMaskOptionsForRole(role);
    if (!maskPhone && !maskAddress) {
      out.parcels = src;
    } else {
      const dst = new Array(src.length);
      for (let i = 0; i < src.length; i += 1) {
        dst[i] = sanitizeParcelForRole(src[i], role);
      }
      out.parcels = dst;
    }
  }

  if (canRole(role, 'orders', 'view') && Array.isArray(publicPart.linkOrders)) {
    const src = publicPart.linkOrders;
    const { maskPhone, maskAddress } = getMaskOptionsForRole(role);
    if (!maskPhone && !maskAddress) {
      out.linkOrders = src;
    } else {
      const dst = new Array(src.length);
      for (let i = 0; i < src.length; i += 1) {
        dst[i] = sanitizeLinkOrderForRole(src[i], role);
      }
      out.linkOrders = dst;
    }
  }

  if ('lists' in publicPart) out.lists = publicPart.lists;
  if (role !== 'viewer' && 'templates' in publicPart) out.templates = publicPart.templates;
  if ('ordersMeta' in publicPart) {
    out.ordersMeta = role === 'viewer' ? sanitizeOrdersMetaForViewer(publicPart.ordersMeta) : publicPart.ordersMeta;
  }

  // تنظیمات و لیست کاربران/نقش‌ها هرگز برای غیرمدیر ارسال نمی‌شود
  return out;
}

const ACCOUNTANT_PRIVATE_KEYS = new Set([
  'customers',
  'expenses',
  'accountingSettings',
  'accData',
  'accState',
  'auditLog',
  'legacyArchive',
  'teamChat',
  'supportChat',
]);

const STAFF_PRIVATE_KEYS = new Set([
  'customers',
  'calls',
  'crmData',
  'teamChat',
  'supportChat',
]);

export function filterPrivateSnapshotForRole(privatePart = {}, roleOrUser, scopedPriv = null) {
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return privatePart;
  if (role === 'viewer' || role === 'guest') return {};

  const out = {};

  if (role === 'accountant') {
    for (const key of Object.keys(privatePart)) {
      if (ACCOUNTANT_PRIVATE_KEYS.has(key)) {
        out[key] = privatePart[key];
      }
    }
    if ('crmData' in privatePart && privatePart.crmData && typeof privatePart.crmData === 'object') {
      // حسابدار به آمار کد مشتری/فایل نیاز دارد ولی تماس‌ها و گزارش‌های تلفنچی حذف می‌شوند
      const restCrm = { ...privatePart.crmData };
      delete restCrm.pbxCalls;
      delete restCrm.calls;
      delete restCrm.promises;
      out.crmData = restCrm;
    }
    return out;
  }

  if (role === 'staff') {
    for (const key of Object.keys(privatePart)) {
      if (STAFF_PRIVATE_KEYS.has(key)) {
        out[key] = privatePart[key];
      }
    }
    if (scopedPriv && typeof scopedPriv === 'object' && scopedPriv.accData?.delegations?.length) {
      out.accData = scopedPriv.accData;
    }
    return out;
  }

  return {};
}

export function isSectionAllowedInGetSnapshot(sectionKey, roleOrUser, { hasScopedDelegation = false } = {}) {
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return true;
  if (role === 'viewer') {
    return (
      sectionKey === 'schemaVersion' ||
      sectionKey === 'orders' ||
      sectionKey === 'parcels' ||
      sectionKey === 'linkOrders' ||
      sectionKey === 'lists' ||
      sectionKey === 'ordersMeta'
    );
  }
  if (role === 'accountant') {
    if (sectionKey === 'calls') return false;
    return true;
  }
  if (role === 'staff') {
    if (
      sectionKey === 'schemaVersion' ||
      sectionKey === 'orders' ||
      sectionKey === 'parcels' ||
      sectionKey === 'linkOrders' ||
      sectionKey === 'lists' ||
      sectionKey === 'templates' ||
      sectionKey === 'ordersMeta' ||
      sectionKey === 'customers' ||
      sectionKey === 'calls' ||
      sectionKey === 'crmData' ||
      sectionKey === 'teamChat' ||
      sectionKey === 'supportChat'
    ) {
      return true;
    }
    if (sectionKey === 'accData' && hasScopedDelegation) return true;
    return false;
  }
  return false;
}

function mergeArrayRowsAppendOnly(prevList = [], nextList = []) {
  if (!Array.isArray(prevList)) return Array.isArray(nextList) ? nextList : [];
  if (!Array.isArray(nextList)) return prevList;
  const keyOf = (r) => (r && typeof r === 'object' ? r.id ?? JSON.stringify(r) : r);
  const seen = new Set(nextList.map(keyOf));
  return [...nextList, ...prevList.filter((r) => !seen.has(keyOf(r)))];
}

export function mergeChatObjectAppendOnly(prevChat = {}, nextChat = {}) {
  const prev = prevChat && typeof prevChat === 'object' ? prevChat : {};
  const next = nextChat && typeof nextChat === 'object' ? nextChat : {};
  const out = { ...prev };
  for (const arrKey of ['channels', 'messages', 'dms', 'tasks', 'threads']) {
    if (arrKey in prev || arrKey in next) {
      out[arrKey] = mergeArrayRowsAppendOnly(
        Array.isArray(prev[arrKey]) ? prev[arrKey] : [],
        Array.isArray(next[arrKey]) ? next[arrKey] : []
      );
    }
  }
  return out;
}

export function getAllowedRouteRoles() {
  return Object.freeze({
    'GET:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff', 'viewer'],
    'PUT:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff'],
    'GET:/api/v1/link-orders': ['admin', 'accountant', 'staff', 'viewer'],
    'GET:/api/v1/backups': ['admin'],
    'GET:/api/v1/backups/download': ['admin'],
    'POST:/api/v1/backups': ['admin'],
    'POST:/api/v1/backups/cleanup': ['admin'],
    'POST:/api/v1/backups/decrypt': ['admin'],
    'GET:/api/v1/supabase/status': ['admin', 'accountant'],
    'POST:/api/v1/supabase/customers/extract': ['admin'],
    'GET:/api/v1/telefonchy/call': ['admin', 'staff'],
    'GET:/api/v1/telefonchy/audio': ['admin'],
    'GET:/api/v1/telefonchy/config': ['admin', 'staff'],
    'PUT:/api/v1/telefonchy/config': ['admin'],
    'GET:/api/v1/delegations/record': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/delegations/submit-result': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/delegations/approve': ['admin', 'accountant'],
    'POST:/api/v1/delegations/revoke': ['admin', 'accountant'],
  });
}
