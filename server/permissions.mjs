/**
 * ماتریس متمرکز مجوزها و تفکیک داده بر اساس نقش در سرور (Server RBAC & Role Data Filtering)
 *
 * نقش‌ها: admin | accountant | staff | viewer
 * بخش‌ها: orders | parcels | customers | calls | accounting | privateInfo | settings | backups | teamChat
 * عملیات: view | create | edit | delete | export
 */

import {
  isPackerUser,
  isOrderVisibleToUser,
  stripOrderForPacker,
  redactCustomerPiiForPacker,
} from './workflowEngine.mjs';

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
    payroll: FULL_ACCESS,
    commitments: FULL_ACCESS,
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
    payroll: FULL_ACCESS,
    commitments: FULL_ACCESS,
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
    payroll: NO_ACCESS,
    commitments: NO_ACCESS,
  }),
  packer: Object.freeze({
    orders: buildRule(true, false, false, false, false, { maskPhone: true, maskAddress: true, hideFinancials: true }),
    parcels: buildRule(true, true, true, false, false, { maskPhone: true, maskAddress: true, hideFinancials: true }),
    customers: NO_ACCESS,
    calls: NO_ACCESS,
    accounting: NO_ACCESS,
    privateInfo: NO_ACCESS,
    settings: NO_ACCESS,
    backups: NO_ACCESS,
    teamChat: buildRule(true, true, false, false, false),
    payroll: NO_ACCESS,
    commitments: NO_ACCESS,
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
    payroll: NO_ACCESS,
    commitments: NO_ACCESS,
  }),
});

/**
 * مجوزهای دقیق هر کاربر (که مدیر در «ویرایش دسترسی» تیک می‌زند) به ماتریس سرور ترجمه می‌شود.
 * کاربری که perms ندارد همچنان طبق الگوی ثابت نقش خودش کار می‌کند.
 * کلید «orders.contact» = دیدن شماره و آدرس مشتری در سفارش‌ها (بدون آن، سرور شماره/آدرس را *** می‌کند).
 */
export function deriveCustomRules(perms) {
  if (!perms || !Array.isArray(perms.keys)) return null;
  const keys = new Set(perms.keys);
  const has = (k) => keys.has(k);
  const any = (...ks) => ks.some((k) => keys.has(k));
  const contact = has('orders.contact') || any('customers.view', 'crm.view');
  return Object.freeze({
    orders: buildRule(any('orders.view', 'packing.view'), has('orders.create'), any('orders.edit', 'packing.update', 'w.pack'), has('o.listdel'), has('o.export'),
      contact ? {} : { maskPhone: true, maskAddress: true }),
    parcels: buildRule(any('parcels.view', 'packing.view'), any('parcels.import', 'p.barcode'), any('parcels.import', 'packing.update', 'w.pack', 'p.barcode'), has('p.clear'), false,
      contact ? {} : { maskPhone: true, maskAddress: true }),
    customers: buildRule(has('customers.view'), false, has('customers.edit'), false, has('crm.export_csv')),
    calls: buildRule(has('crm.view'), has('crm.create'), has('crm.create'), false, has('crm.export_csv')),
    accounting: buildRule(
      any('accounting.view', 'acc.exp', 'acc.cheque', 'acc.ledger', 'acc.supplier', 'acc.set', 'acc.audit'),
      any('accounting.edit', 'acc.add', 'acc.edit'),
      any('accounting.edit', 'acc.edit', 'acc.add', 'acc.set', 'acc.cheque', 'acc.ledger', 'acc.supplier', 'acc.miss', 'acc.settle', 'acc.close', 'acc.unlock'),
      has('acc.del'),
      has('acc.csv')
    ),
    privateInfo: buildRule(has('priv.view'), false, false, false, false),
    settings: NO_ACCESS,
    backups: NO_ACCESS,
    teamChat: buildRule(has('chat.use'), has('chat.use'), false, false, false),
    payroll: buildRule(has('payroll.view'), has('payroll.manage'), any('payroll.manage', 'payroll.pay'), has('payroll.manage'), has('payroll.view')),
    commitments: buildRule(has('commitments.view'), has('commitments.manage'), any('commitments.manage', 'commitments.pay'), has('commitments.manage'), has('commitments.view')),
  });
}

function ruleTableFor(roleOrUser) {
  if (roleOrUser && typeof roleOrUser === 'object' && roleOrUser.customRules) return roleOrUser.customRules;
  return ROLE_PERMISSIONS[normalizeRoleName(roleOrUser)] || null;
}

export function normalizeRoleName(roleOrUser) {
  const raw =
    typeof roleOrUser === 'string'
      ? roleOrUser
      : roleOrUser && typeof roleOrUser === 'object'
        ? roleOrUser.role
        : '';
  const r = String(raw || '').trim().toLowerCase();
  if (r === 'admin' || r === 'accountant' || r === 'staff' || r === 'packer' || r === 'viewer') return r;
  if (r === 'operator') return 'staff';
  return 'guest';
}

export function canRole(roleOrUser, domain, action = 'view') {
  const perms = ruleTableFor(roleOrUser);
  if (!perms) return false;
  const rule = perms[domain];
  if (!rule) return false;
  return Boolean(rule[action]);
}

export function getMaskOptionsForRole(roleOrUser) {
  const table = ruleTableFor(roleOrUser);
  const ordRule = table?.orders;
  const prcRule = table?.parcels;
  return {
    maskPhone: Boolean(ordRule?.maskPhone || prcRule?.maskPhone),
    maskAddress: Boolean(ordRule?.maskAddress || prcRule?.maskAddress),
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
  const hasLineBuy = Array.isArray(order.lines) && order.lines.some(
    (ln) => ln && typeof ln === 'object' && ('buyPrice' in ln || 'unitBuyPrice' in ln || 'payableStatus' in ln || 'dueBarcode' in ln || 'dueAt' in ln)
  );
  if (
    !('accounting' in order) &&
    !('buyCost' in order) &&
    !('buy' in order) &&
    !('profit' in order) &&
    !('netProfit' in order) &&
    !('costOverride' in order) &&
    !('costSource' in order) &&
    !('costFromDate' in order) &&
    !('grossProfit' in order) &&
    !('marginBp' in order) &&
    !hasLineBuy
  ) {
    return order;
  }
  const copy = { ...order };
  delete copy.accounting;
  delete copy.buyCost;
  delete copy.buy;
  delete copy.profit;
  delete copy.netProfit;
  delete copy.costOverride;
  delete copy.costSource;
  delete copy.costFromDate;
  delete copy.grossProfit;
  delete copy.marginBp;
  if (Array.isArray(order.lines)) {
    copy.lines = order.lines.map((ln) => {
      if (!ln || typeof ln !== 'object') return ln;
      const lCopy = { ...ln };
      delete lCopy.buyPrice;
      delete lCopy.unitBuyPrice;
      delete lCopy.payableStatus;
      delete lCopy.dueBarcode;
      delete lCopy.dueAt;
      delete lCopy.dueCarrierId;
      return lCopy;
    });
  }
  return copy;
}

/** استخراج ایمن فقط اطلاعات عمومی محصول (نام، کد، دسته و قیمت فروش؛ بدون قیمت خرید/سود/تأمین‌کننده) */
export function sanitizeCatalogItemPublic(item) {
  if (!item || typeof item !== 'object') return null;
  let salePrice = null;
  if (Array.isArray(item.priceHistory) && item.priceHistory.length) {
    const valid = item.priceHistory
      .filter((r) => r && Number.isFinite(Number(r.price)) && Number(r.price) >= 0)
      .sort((a, b) => String(a.from || '').localeCompare(String(b.from || '')));
    if (valid.length) salePrice = Math.round(Number(valid[valid.length - 1].price));
  }
  return {
    id: String(item.id || ''),
    key: String(item.key || ''),
    name: String(item.name || ''),
    code: String(item.code || ''),
    category: String(item.category || ''),
    active: item.active !== false,
    salePrice,
  };
}

/** فیلتر فهرست محصولات برای نقش‌های غیرحسابدار/غیرمدیر */
export function filterPublicProductCatalog(catalog) {
  if (!Array.isArray(catalog)) return [];
  return catalog.map(sanitizeCatalogItemPublic).filter(Boolean);
}

const PHONE_MASK_KEYS = ['phone', 'displayPhone', 'mobile', 'tel', 'customerPhone', 'rawPhone', 'custPhone', 'receiverPhone', 'whatsapp', 'canonicalPhone'];
const ADDRESS_MASK_KEYS = ['address', 'fullAddress', 'receiverAddress', 'deliveryAddress', 'shipAddress', 'postalCode', 'postal_code', 'zip', 'zipCode'];
const RECEIPT_IMAGE_KEYS = ['receipt', 'receiptUrl', 'receiptImg', 'receiptImage', 'paymentReceipt', 'snap', 'snapUrl', 'photo', 'image', 'img', 'attachment', 'attachments', 'photos'];

function maskContactKeysInObject(target, maskPhone, maskAddress) {
  if (!target || typeof target !== 'object') return target;
  const copy = { ...target };
  if (maskPhone) {
    for (const k of PHONE_MASK_KEYS) {
      if (k in copy) copy[k] = maskPhoneValue(copy[k]);
    }
  }
  if (maskAddress) {
    for (const k of ADDRESS_MASK_KEYS) {
      if (k in copy) copy[k] = maskAddressValue(copy[k]);
    }
  }
  return copy;
}

function hasCustomerDetailImage(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const k of RECEIPT_IMAGE_KEYS) {
    const v = obj[k];
    if (Array.isArray(v) && v.length > 0) return true;
    if (typeof v === 'string' && v.trim()) return true;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) return true;
  }
  return false;
}

export function flagAttachmentPrivacy(record) {
  if (!record || typeof record !== 'object') return record;
  if (!hasCustomerDetailImage(record)) return record;
  return {
    ...record,
    containsCustomerDetails: true,
    privacyWarning: 'احتمال وجود شماره تماس یا آدرس مشتری در تصویر/پیوست وجود دارد.',
  };
}

export function sanitizeOrderForRole(order, roleOrUser) {
  if (!order || typeof order !== 'object') return order;
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return order;

  const packerMode = isPackerUser(roleOrUser);
  const hideFin = packerMode || !canRole(roleOrUser, 'accounting', 'view');
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  const effectiveMaskPhone = packerMode || maskPhone;
  const effectiveMaskAddress = packerMode || maskAddress;
  if (!hideFin && !effectiveMaskPhone && !effectiveMaskAddress) return order;

  let copy = packerMode ? stripOrderForPacker(order) : (hideFin ? stripOrderFinancials(order) : order);
  if (effectiveMaskPhone || effectiveMaskAddress) {
    copy = maskContactKeysInObject(copy === order ? order : copy, effectiveMaskPhone, effectiveMaskAddress);
    for (const nestedKey of ['parcel', 'customer', 'shipping', 'billing', 'meta']) {
      if (copy[nestedKey] && typeof copy[nestedKey] === 'object' && !Array.isArray(copy[nestedKey])) {
        copy[nestedKey] = maskContactKeysInObject(copy[nestedKey], effectiveMaskPhone, effectiveMaskAddress);
      }
    }
    if (packerMode && copy.parcel && typeof copy.parcel === 'object') {
      const pCopy = { ...copy.parcel };
      delete pCopy.postageCost;
      delete pCopy.postagePaidBySupplier;
      delete pCopy.supplierId;
      copy.parcel = pCopy;
    }
    if (Array.isArray(copy.parcels)) {
      copy.parcels = copy.parcels.map((prc) => {
        if (!prc || typeof prc !== 'object') return prc;
        const pCopy = maskContactKeysInObject(prc, effectiveMaskPhone, effectiveMaskAddress);
        if (packerMode) {
          delete pCopy.postageCost;
          delete pCopy.postagePaidBySupplier;
          delete pCopy.supplierId;
          delete pCopy.amount;
          delete pCopy.receipt;
          delete pCopy.receiptUrl;
        }
        return pCopy;
      });
    }
    if (hasCustomerDetailImage(copy)) {
      copy.containsCustomerDetails = true;
      copy.privacyWarning = 'احتمال وجود شماره تماس یا آدرس مشتری در تصویر/رسید وجود دارد.';
    }
  }
  return copy;
}

export function sanitizeParcelForRole(parcel, roleOrUser) {
  if (!parcel || typeof parcel !== 'object') return parcel;
  const packerMode = isPackerUser(roleOrUser);
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  const effectiveMaskPhone = packerMode || maskPhone;
  const effectiveMaskAddress = packerMode || maskAddress;
  if (!effectiveMaskPhone && !effectiveMaskAddress) return parcel;
  const copy = maskContactKeysInObject(parcel, effectiveMaskPhone, effectiveMaskAddress);
  if (packerMode) {
    delete copy.postageCost;
    delete copy.postagePaidBySupplier;
    delete copy.amount;
    delete copy.receipt;
    delete copy.receiptUrl;
    for (const txtKey of ['note', 'notes', 'rawLine', 'description', 'sender', 'receiver']) {
      if (typeof copy[txtKey] === 'string') copy[txtKey] = redactCustomerPiiForPacker(copy[txtKey]);
    }
  }
  if (hasCustomerDetailImage(copy)) {
    copy.containsCustomerDetails = true;
    copy.privacyWarning = 'احتمال وجود شماره تماس یا آدرس مشتری در تصویر رسید پستی وجود دارد.';
  }
  return copy;
}

export function sanitizeLinkOrderForRole(linkOrder, roleOrUser) {
  if (!linkOrder || typeof linkOrder !== 'object') return linkOrder;
  const packerMode = isPackerUser(roleOrUser);
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  const effectiveMaskPhone = packerMode || maskPhone;
  const effectiveMaskAddress = packerMode || maskAddress;
  if (!effectiveMaskPhone && !effectiveMaskAddress) return linkOrder;
  const copy = maskContactKeysInObject(linkOrder, effectiveMaskPhone, effectiveMaskAddress);
  if (packerMode) {
    delete copy.deposit;
    delete copy.paymentMethod;
    delete copy.platform;
    delete copy.platformName;
    if (copy.hideReceiptsFromPacker === true) {
      delete copy.receipt;
      delete copy.receiptUrl;
      delete copy.receiptImg;
      delete copy.paymentReceipt;
      delete copy.snap;
      delete copy.snapUrl;
    }
  }
  if (hasCustomerDetailImage(copy)) {
    copy.containsCustomerDetails = true;
    copy.privacyWarning = 'احتمال وجود شماره تماس یا آدرس مشتری در تصویر پیوست وجود دارد.';
  }
  return copy;
}

export function sanitizeOrdersMetaForRole(meta, roleOrUser) {
  if (!meta || typeof meta !== 'object') return meta;
  const packerMode = isPackerUser(roleOrUser);
  const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
  const effectiveMaskPhone = packerMode || maskPhone;
  const effectiveMaskAddress = packerMode || maskAddress;
  if (!effectiveMaskPhone && !effectiveMaskAddress) return meta;
  if (!meta.edits || typeof meta.edits !== 'object') return meta;
  const nextEdits = {};
  for (const [k, v] of Object.entries(meta.edits)) {
    if (!v || typeof v !== 'object') {
      nextEdits[k] = v;
      continue;
    }
    const clean = maskContactKeysInObject(v, effectiveMaskPhone, effectiveMaskAddress);
    if (packerMode && typeof clean.note === 'string') clean.note = redactCustomerPiiForPacker(clean.note);
    nextEdits[k] = clean;
  }
  return { ...meta, edits: nextEdits };
}

function sanitizeOrdersMetaForViewer(meta) {
  return sanitizeOrdersMetaForRole(meta, 'viewer');
}

export function filterPublicSnapshotForRole(publicPart = {}, roleOrUser) {
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return publicPart;
  if (!canRole(roleOrUser, 'orders', 'view') && !canRole(roleOrUser, 'parcels', 'view')) {
    return {};
  }

  const isObjUser = Boolean(roleOrUser && typeof roleOrUser === 'object');
  const packerMode = isPackerUser(roleOrUser);
  const sellerScoped = isObjUser && role === 'staff' && !packerMode;
  const visibleOrderIds = new Set();

  const out = {};
  if ('schemaVersion' in publicPart) out.schemaVersion = publicPart.schemaVersion;

  const stageAccessMap = publicPart?.workflowSettings?.stageAccess || null;

  if (canRole(roleOrUser, 'orders', 'view') && Array.isArray(publicPart.orders)) {
    const src = publicPart.orders;
    const hideFin = packerMode || !canRole(roleOrUser, 'accounting', 'view');
    const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
    const shouldTransform = hideFin || packerMode || maskPhone || maskAddress;
    const dst = [];
    for (let i = 0; i < src.length; i += 1) {
      const ord = src[i];
      if (sellerScoped && !isOrderVisibleToUser(ord, roleOrUser, stageAccessMap)) continue;
      if (ord && ord.id) visibleOrderIds.add(String(ord.id));
      dst.push(shouldTransform ? sanitizeOrderForRole(ord, roleOrUser) : ord);
    }
    out.orders = dst;
  }

  if (canRole(roleOrUser, 'parcels', 'view') && Array.isArray(publicPart.parcels)) {
    const src = publicPart.parcels;
    const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
    const dst = [];
    for (let i = 0; i < src.length; i += 1) {
      const p = src[i];
      if (sellerScoped && p && p.orderId && Array.isArray(publicPart.orders)) {
        const linkedOrd = publicPart.orders.find((o) => o && String(o.id) === String(p.orderId));
        if (linkedOrd && !isOrderVisibleToUser(linkedOrd, roleOrUser, stageAccessMap)) continue;
      }
      if (packerMode && p && typeof p === 'object') {
        const pSafe = sanitizeParcelForRole(p, roleOrUser);
        const pCopy = { ...pSafe };
        delete pCopy.postageCost;
        delete pCopy.postagePaidBySupplier;
        delete pCopy.amount;
        delete pCopy.receipt;
        delete pCopy.receiptUrl;
        dst.push(pCopy);
      } else {
        dst.push((maskPhone || maskAddress) ? sanitizeParcelForRole(p, roleOrUser) : p);
      }
    }
    out.parcels = dst;
  }

  if (canRole(roleOrUser, 'orders', 'view') && Array.isArray(publicPart.linkOrders)) {
    const src = publicPart.linkOrders;
    const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
    const dst = [];
    for (let i = 0; i < src.length; i += 1) {
      const l = src[i];
      if (sellerScoped && l && !isOrderVisibleToUser(l, roleOrUser) && (l.seller || l.sellerUserId)) continue;
      if (packerMode && l && typeof l === 'object') {
        dst.push(sanitizeLinkOrderForRole(l, roleOrUser));
      } else {
        dst.push((maskPhone || maskAddress) ? sanitizeLinkOrderForRole(l, roleOrUser) : l);
      }
    }
    out.linkOrders = dst;
  }

  if ('lists' in publicPart) out.lists = publicPart.lists;
  if (role !== 'viewer' && 'templates' in publicPart) out.templates = publicPart.templates;
  if ('ordersMeta' in publicPart) {
    const { maskPhone, maskAddress } = getMaskOptionsForRole(roleOrUser);
    out.ordersMeta = (packerMode || maskPhone || maskAddress) ? sanitizeOrdersMetaForRole(publicPart.ordersMeta, roleOrUser) : publicPart.ordersMeta;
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

export const ACCOUNTING_PRIVATE_KEYS = Object.freeze([
  'expenses',
  'accountingSettings',
  'accData',
  'accState',
  'auditLog',
  'legacyArchive',
]);
const CUSTOM_ACC_KEYS = ACCOUNTING_PRIVATE_KEYS;

function hasFinePerm(user, keys = []) {
  if (!user || typeof user !== 'object') return false;
  const role = normalizeRoleName(user);
  if (role === 'admin' || role === 'accountant') return true;
  const rawKeys = Array.isArray(user.perms?.keys) ? user.perms.keys : Array.isArray(user.permissions) ? user.permissions : [];
  if (rawKeys.includes('*')) return true;
  return keys.some((k) => rawKeys.includes(k));
}

function isNonEmptyAccountingValue(v) {
  if (v === null || v === undefined || v === '' || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.values(v).some((item) => isNonEmptyAccountingValue(item));
  return true;
}

function accountingValChanged(prevVal, incVal) {
  if (!isNonEmptyAccountingValue(incVal)) return false;
  try {
    return JSON.stringify(prevVal) !== JSON.stringify(incVal);
  } catch {
    return true;
  }
}

/**
 * بررسی دقیق مجوز نوشتن بخش‌های حسابداری در PUT /api/v1/sync/snapshot.
 * - مدیر و حسابدار: مجاز.
 * - کارمند فروش/پشتیبانی، انباردار یا بیننده: فقط در صورت داشتن مجوز ریزدانه‌ی همان زیربخش مجاز است؛ در غیر این صورت 403 برمی‌گردد.
 */
export function checkAccountingSnapshotWritePermission(user, prevPrivate = {}, incomingPrivate = {}) {
  const role = normalizeRoleName(user);
  if (role === 'admin' || role === 'accountant') return { ok: true, denied: [], authorizedAccKeys: [] };
  if (!incomingPrivate || typeof incomingPrivate !== 'object') return { ok: true, denied: [], authorizedAccKeys: [] };

  const denied = [];
  const authorizedAccKeys = [];

  for (const key of ACCOUNTING_PRIVATE_KEYS) {
    if (!(key in incomingPrivate)) continue;
    const incVal = incomingPrivate[key];
    const prevVal = prevPrivate?.[key];
    if (!accountingValChanged(prevVal, incVal)) continue;

    if (key === 'accData' && incVal && typeof incVal === 'object' && !Array.isArray(incVal)) {
      const prevAcc = prevVal && typeof prevVal === 'object' ? prevVal : {};
      for (const [subKey, subVal] of Object.entries(incVal)) {
        if (!accountingValChanged(prevAcc[subKey], subVal)) continue;
        let allowed = false;
        if (subKey === 'payroll') {
          allowed = hasFinePerm(user, ['payroll.manage', 'payroll.pay']);
        } else if (subKey === 'commitments') {
          allowed = hasFinePerm(user, ['commitments.manage', 'commitments.pay']);
        } else if (subKey === 'settings') {
          allowed = hasFinePerm(user, ['acc.set', 'accounting.edit']);
        } else if (subKey === 'cheques') {
          allowed = hasFinePerm(user, ['acc.cheque', 'acc.edit', 'accounting.edit']);
        } else if (subKey === 'expenses') {
          allowed = hasFinePerm(user, ['acc.add', 'acc.edit', 'acc.del', 'accounting.edit']);
        } else if (subKey === 'journal' || subKey === 'manualEntries' || subKey === 'ledger') {
          allowed = hasFinePerm(user, ['acc.ledger', 'acc.edit', 'accounting.edit']);
        } else if (subKey === 'suppliers' || subKey === 'supplierPayments' || subKey === 'supplierDeliveries' || subKey === 'supplierDispatches') {
          allowed = hasFinePerm(user, ['acc.supplier', 'acc.edit', 'accounting.edit']);
        } else {
          allowed = hasFinePerm(user, ['accounting.edit', 'acc.edit', 'acc.add', 'acc.settle', 'acc.miss', 'acc.close', 'acc.unlock']);
        }
        if (allowed) authorizedAccKeys.push(`accData.${subKey}`);
        else denied.push(`accData.${subKey}`);
      }
      continue;
    }

    let keyAllowed = false;
    if (key === 'expenses') keyAllowed = hasFinePerm(user, ['acc.add', 'acc.edit', 'acc.del', 'accounting.edit']);
    else if (key === 'accountingSettings') keyAllowed = hasFinePerm(user, ['acc.set', 'accounting.edit']);
    else keyAllowed = hasFinePerm(user, ['accounting.edit']);

    if (keyAllowed) authorizedAccKeys.push(key);
    else denied.push(key);
  }

  return {
    ok: denied.length === 0,
    denied,
    authorizedAccKeys,
  };
}

function customPrivateKeyAllowed(key, user) {
  if (CUSTOM_ACC_KEYS.includes(key)) {
    if (key === 'accountingSettings') return hasFinePerm(user, ['acc.set', 'accounting.view']);
    if (key === 'expenses') return hasFinePerm(user, ['acc.exp', 'accounting.view']);
    return canRole(user, 'accounting', 'view') || canRole(user, 'payroll', 'view') || canRole(user, 'commitments', 'view');
  }
  if (key === 'customers') return canRole(user, 'customers', 'view') || canRole(user, 'accounting', 'view');
  if (key === 'calls') return canRole(user, 'calls', 'view');
  if (key === 'crmData') return canRole(user, 'calls', 'view') || canRole(user, 'customers', 'view') || canRole(user, 'accounting', 'view');
  if (key === 'teamChat') return canRole(user, 'teamChat', 'view');
  if (key === 'supportChat') return !isPackerUser(user) && canRole(user, 'teamChat', 'view');
  return false;
}

/** تماس/گزارش/وعده‌های متعلق به اپراتورهای دیگر برای کارمند بدون مجوز «crm.view_all» پنهان می‌شود. */
function canViewAllOperators(user) {
  if (!user || typeof user !== 'object') return false;
  if (normalizeRoleName(user) === 'admin') return true;
  const perms = Array.isArray(user.perms?.keys) ? user.perms.keys : Array.isArray(user.permissions) ? user.permissions : [];
  return perms.includes('*') || perms.includes('crm.view_all');
}
const UNATTRIBUTED_OPERATORS = new Set(['', 'نامشخص', 'خط فروش', 'unknown']);
export function normalizePersonName(v) {
  return normOp(v);
}
function normOp(v) {
  return String(v || '')
    .replace(/\u064a/g, '\u06cc') // ي عربی → ی
    .replace(/\u0643/g, '\u06a9') // ك عربی → ک
    .replace(/[\u064b-\u065f\u0670]/g, '') // اعراب
    .replace(/[\u200c\s]+/g, ' ')
    .trim()
    .toLowerCase();
}
/**
 * تطبیق دقیق نام اپراتور: یا دو نام کاملاً برابرند، یا همه‌ی «واژه‌های» نام کوتاه‌تر
 * (هر واژه حداقل ۲ حرف) به‌صورت واژه‌ی کامل در نام بلندتر باشند (مثلاً «منصوری» با «علی منصوری»).
 * زیررشته‌ی ساده (includes) دیگر کافی نیست تا «ع» یا «علی» با نام‌های دیگر قاطی نشود.
 */
export function operatorMatches(a, b) {
  const x = normOp(a);
  const y = normOp(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const tx = x.split(' ').filter(Boolean);
  const ty = y.split(' ').filter(Boolean);
  const [short, long] = tx.length <= ty.length ? [tx, ty] : [ty, tx];
  if (short.some((t) => t.length < 2)) return false;
  const set = new Set(long);
  return short.every((t) => set.has(t));
}
/** تماس زنده: فقط تماس‌های خود اپراتور (تماسِ بی‌اپراتور فقط برای مدیر/دارنده‌ی crm.view_all) */
export function filterLiveCallsStrict(rows, user) {
  if (!Array.isArray(rows)) return rows;
  if (canViewAllOperators(user)) return rows;
  const mine = normOp(user?.name);
  if (!mine) return [];
  return rows.filter((r) => r && typeof r === 'object' && operatorMatches(normOp(r.operator || r.op), mine));
}
export function filterRowsByOperator(rows, user) {
  if (!Array.isArray(rows)) return rows;
  if (canViewAllOperators(user)) return rows;
  const mine = normOp(user?.name);
  if (!mine) return rows.filter((r) => r && UNATTRIBUTED_OPERATORS.has(normOp(r.operator || r.op)));
  return rows.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    const op = normOp(r.operator || r.op);
    return UNATTRIBUTED_OPERATORS.has(op) || operatorMatches(op, mine);
  });
}
function scopeCrmRows(priv, user) {
  if (!priv || typeof priv !== 'object') return priv;
  const out = { ...priv };
  if (Array.isArray(out.calls)) out.calls = filterRowsByOperator(out.calls, user);
  if (out.crmData && typeof out.crmData === 'object') {
    const crm = { ...out.crmData };
    if (Array.isArray(crm.pbxCalls)) crm.pbxCalls = filterRowsByOperator(crm.pbxCalls, user);
    if (Array.isArray(crm.promises)) crm.promises = filterRowsByOperator(crm.promises, user);
    out.crmData = crm;
  }
  return out;
}

/** پاک‌سازی پیام‌های چت تیمی برای نقش بسته‌بند (حذف کانال پشتیبانی و اطلاعات تماس/مالی پیوندهای داخل پیام) */
export function sanitizeTeamChatForPacker(teamChat) {
  if (!teamChat || typeof teamChat !== 'object') return teamChat;
  const cleanMsg = (m) => {
    if (!m || typeof m !== 'object') return m;
    const copy = { ...m };
    if (typeof copy.body === 'string') copy.body = redactCustomerPiiForPacker(copy.body);
    if (copy.link && typeof copy.link === 'object') {
      const l = { ...copy.link };
      if (l.type === 'customer') {
        delete l.phone;
        delete l.address;
        delete l.postalCode;
        delete l.subtitle;
      } else {
        for (const k of PHONE_MASK_KEYS) if (k in l) l[k] = '***';
        for (const k of ADDRESS_MASK_KEYS) if (k in l) l[k] = '***';
      }
      copy.link = l;
    }
    if (Array.isArray(copy.links)) {
      copy.links = copy.links.map((lk) => {
        if (!lk || typeof lk !== 'object') return lk;
        const l = { ...lk };
        for (const k of PHONE_MASK_KEYS) if (k in l) l[k] = '***';
        for (const k of ADDRESS_MASK_KEYS) if (k in l) l[k] = '***';
        if (l.type === 'customer') delete l.subtitle;
        return l;
      });
    }
    if (copy.attachment && typeof copy.attachment === 'object' && copy.attachment.hideFromPacker === true) {
      delete copy.attachment;
    }
    return copy;
  };
  const out = { ...teamChat };
  if (Array.isArray(out.channels)) {
    out.channels = out.channels.filter((ch) => ch && String(ch.id || '').toLowerCase() !== 'ch_support');
  }
  if (Array.isArray(out.messages)) {
    out.messages = out.messages
      .filter((m) => m && String(m.channelId || '').toLowerCase() !== 'ch_support')
      .map(cleanMsg);
  }
  if (Array.isArray(out.dms)) {
    out.dms = out.dms.map(cleanMsg);
  }
  return out;
}

function filterPrivateSnapshotForRoleInner(privatePart = {}, roleOrUser, scopedPriv = null) {
  const role = normalizeRoleName(roleOrUser);
  if (role === 'admin') return privatePart;
  if (role === 'guest') return {};

  // قفل سخت نقش بسته‌بند: همیشه قبل از customRules اجرا می‌شود تا حتی با priv.view یا orders.contact دور زده نشود
  if (isPackerUser(roleOrUser) || role === 'packer') {
    const outP = {};
    if ('teamChat' in privatePart) {
      outP.teamChat = sanitizeTeamChatForPacker(privatePart.teamChat);
    }
    return outP;
  }

  if (role === 'viewer' && !(roleOrUser && roleOrUser.customRules)) return {};

  if (roleOrUser && roleOrUser.customRules) {
    const outC = {};
    for (const key of Object.keys(privatePart)) {
      if (customPrivateKeyAllowed(key, roleOrUser)) outC[key] = privatePart[key];
    }
    if (outC.crmData && typeof outC.crmData === 'object' && !canRole(roleOrUser, 'calls', 'view')) {
      const restCrm = { ...outC.crmData };
      delete restCrm.pbxCalls;
      delete restCrm.calls;
      delete restCrm.promises;
      outC.crmData = restCrm;
    }
    if (outC.accData && typeof outC.accData === 'object') {
      const stripPayroll = !canRole(roleOrUser, 'payroll', 'view');
      const stripCommit = !canRole(roleOrUser, 'commitments', 'view');
      if (stripPayroll || stripCommit) {
        const nextAcc = { ...outC.accData };
        if (stripPayroll) delete nextAcc.payroll;
        if (stripCommit) delete nextAcc.commitments;
        outC.accData = nextAcc;
      }
    }
    if (scopedPriv && typeof scopedPriv === 'object' && scopedPriv.accData?.delegations?.length && !outC.accData) {
      outC.accData = scopedPriv.accData;
    }
    return outC;
  }
  if (role === 'viewer') return {};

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
  if (roleOrUser && roleOrUser.customRules) {
    if (['schemaVersion', 'lists', 'ordersMeta'].includes(sectionKey)) return canRole(roleOrUser, 'orders', 'view') || canRole(roleOrUser, 'parcels', 'view');
    if (sectionKey === 'orders' || sectionKey === 'linkOrders') return canRole(roleOrUser, 'orders', 'view');
    if (sectionKey === 'parcels') return canRole(roleOrUser, 'parcels', 'view');
    if (sectionKey === 'templates') return canRole(roleOrUser, 'orders', 'view');
    if (sectionKey === 'accData' && hasScopedDelegation) return true;
    return customPrivateKeyAllowed(sectionKey, roleOrUser);
  }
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
  if (role === 'packer') {
    return (
      sectionKey === 'schemaVersion' ||
      sectionKey === 'orders' ||
      sectionKey === 'parcels' ||
      sectionKey === 'linkOrders' ||
      sectionKey === 'lists' ||
      sectionKey === 'ordersMeta' ||
      sectionKey === 'teamChat'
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

export function mergeChatObjectAppendOnly(prevChat = {}, nextChat = {}, { forceSender = '', forceSenderId = '' } = {}) {
  const prev = prevChat && typeof prevChat === 'object' ? prevChat : {};
  let next = nextChat && typeof nextChat === 'object' ? nextChat : {};
  // هویت فرستنده و شناسه گفتگوی خصوصی را سرور از حساب واردشده تعیین می‌کند
  const fs = String(forceSender || '').trim().slice(0, 80);
  const fsid = String(forceSenderId || '').trim().slice(0, 64);
  if (fs || fsid) {
    next = { ...next };
    for (const k of ['messages', 'dms']) {
      if (!Array.isArray(next[k])) continue;
      const known = new Set((Array.isArray(prev[k]) ? prev[k] : []).map((r) => r && r.id));
      next[k] = next[k].map((r) => {
        if (!r || typeof r !== 'object' || known.has(r.id)) return r;
        const patched = { ...r };
        if (fs) patched.sender = fs;
        if (fsid) patched.senderId = fsid;
        if (k === 'dms' && patched.sender && patched.peer) {
          const a = normOp(patched.sender);
          const b = normOp(patched.peer);
          if (a && b) patched.threadId = `dm:${[a, b].sort().join('::')}`;
        }
        return patched;
      });
    }
  }
  const out = { ...prev };
  for (const arrKey of ['channels', 'messages', 'dms', 'tasks', 'threads']) {
    if (arrKey in prev || arrKey in next) {
      out[arrKey] = mergeArrayRowsAppendOnly(
        Array.isArray(prev[arrKey]) ? prev[arrKey] : [],
        Array.isArray(next[arrKey]) ? next[arrKey] : []
      );
    }
  }
  // حفظ فهرست سنجاق‌شده و خوانده‌شده کانال/گفتگو
  if (next.pinned && typeof next.pinned === 'object') {
    out.pinned = { ...(prev.pinned && typeof prev.pinned === 'object' ? prev.pinned : {}), ...next.pinned };
  }
  if (next.readReceipts && typeof next.readReceipts === 'object') {
    out.readReceipts = { ...(prev.readReceipts && typeof prev.readReceipts === 'object' ? prev.readReceipts : {}), ...next.readReceipts };
  }
  return out;
}

export function getAllowedRouteRoles() {
  return Object.freeze({
    'GET:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'PUT:/api/v1/sync/snapshot': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/products/public': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/team/directory': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/products': ['admin', 'accountant'],
    'GET:/api/v1/products/photos': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/products/photos/covers': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/products/photos/stats': ['admin'],
    'GET:/api/v1/products/photos/zip': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'POST:/api/v1/products/photos': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/products/photos/reorder': ['admin', 'accountant', 'staff'],
    'PUT:/api/v1/products/photos/replace': ['admin', 'accountant', 'staff'],
    'DELETE:/api/v1/products/photos': ['admin', 'accountant', 'staff'],
    'GET:/api/v1/products/photos/file': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/link-orders': ['admin', 'accountant', 'staff', 'packer', 'viewer'],
    'GET:/api/v1/amadast/status': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/amadast/orders/send': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/amadast/sync': ['admin', 'accountant', 'staff'],
    'GET:/api/v1/amadast/stores': ['admin'],
    'GET:/api/v1/backups': ['admin'],
    'GET:/api/v1/backups/download': ['admin'],
    'POST:/api/v1/backups': ['admin'],
    'POST:/api/v1/backups/cleanup': ['admin'],
    'POST:/api/v1/backups/decrypt': ['admin'],
    'GET:/api/v1/supabase/status': ['admin', 'accountant'],
    'POST:/api/v1/supabase/customers/extract': ['admin'],
    'GET:/api/v1/live/events': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/live/lookup': ['admin', 'staff'],
    'POST:/api/v1/live/report': ['admin', 'staff'],
    'GET:/api/v1/live/reports': ['admin', 'staff'],
    'GET:/api/v1/live/unreported': ['admin', 'staff'],
    'POST:/api/v1/live/reports/ack': ['admin', 'staff'],
    'GET:/api/v1/telefonchy/call': ['admin', 'staff'],
    'GET:/api/v1/telefonchy/audio': ['admin'],
    'GET:/api/v1/telefonchy/config': ['admin', 'staff'],
    'PUT:/api/v1/telefonchy/config': ['admin'],
    'GET:/api/v1/delegations/record': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/delegations/submit-result': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/delegations/approve': ['admin', 'accountant'],
    'POST:/api/v1/delegations/revoke': ['admin', 'accountant'],
    'GET:/api/v1/chat/dm': ['admin', 'accountant', 'staff', 'packer'],
    'POST:/api/v1/chat/typing': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/chat/typing': ['admin', 'accountant', 'staff', 'packer'],
    'POST:/api/v1/chat/attachments': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/chat/attachments': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/analytics/staff-report': ['admin', 'accountant', 'staff'],
    'GET:/api/v1/workflow/overview': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/workflow/broadcasts': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/workflow/alerts': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/workflow/settings': ['admin', 'accountant', 'staff', 'packer'],
    'PUT:/api/v1/workflow/settings': ['admin', 'accountant'],
    'GET:/api/v1/workflow/order': ['admin', 'accountant', 'staff', 'packer'],
    'POST:/api/v1/workflow/transition': ['admin', 'accountant', 'staff', 'packer'],
    'POST:/api/v1/workflow/takeover-request': ['admin', 'accountant', 'staff'],
    'POST:/api/v1/workflow/takeover-decide': ['admin', 'accountant'],
    'POST:/api/v1/workflow/attachments': ['admin', 'accountant', 'staff', 'packer'],
    'GET:/api/v1/workflow/attachments': ['admin', 'accountant', 'staff', 'packer'],
  });
}

export function filterPrivateSnapshotForRole(privatePart = {}, roleOrUser, scopedPriv = null) {
  const out = filterPrivateSnapshotForRoleInner(privatePart, roleOrUser, scopedPriv);
  if (roleOrUser && typeof roleOrUser === 'object' && normalizeRoleName(roleOrUser) === 'staff') {
    return scopeCrmRows(out, roleOrUser);
  }
  return out;
}
