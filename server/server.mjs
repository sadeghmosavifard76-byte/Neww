/**
 * سرور اختصاصی و سبک «امپراطور چرم» (Docker-Ready · Zero External Dependencies)
 *
 * امکانات:
 * 1. سرو مستقیم وب‌سایت کامل امپراطور چرم از پوشه web/ با هدرهای امنیتی استاندارد
 * 2. ارائه API همگام‌سازی REST v1 برای اتصال همزمان وب‌سایت و اپلیکیشن اندروید:
 *    - GET  /api/v1/health
 *    - POST /api/v1/auth/login
 *    - GET  /api/v1/sync/snapshot
 *    - PUT  /api/v1/sync/snapshot   (قفل نسخه خوش‌بینانه rev + حفظ بایگانی + لاگ ممیزی append-only)
 *    - POST /api/v1/link-orders     (عمومی با Rate-Limit و اعتبارسنجی عکس Base64، بدون افشای سفارش دیگران)
 *    - GET  /api/v1/link-orders     (نیازمند ورود)
 *    - GET  /api/v1/backups         (فقط مدیر)
 *    - POST /api/v1/backups         (فقط مدیر — بکاپ روزانه اتمیک روی دیسک)
 * 3. ذخیره‌سازی ایمن و اتمیک داده‌ها روی Docker Volume (/data/db.json)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createAccountsStore } from './accounts.mjs';
import { createAuditLogger } from './auditLog.mjs';
import {
  canSuperviseChats,
  canViewStaffReport,
  checkDmThreadAccess,
  filterPrivateDmsForUser,
  getDmMessagesForThread,
  getChatCacheScopeToken,
} from './chatSecurity.mjs';
import { createChatAttachmentStore } from './chatAttachments.mjs';
import {
  computeStaffManagementReport,
  getPeriodWindow,
  normalizeReportPeriod,
  toStaffReportCsv,
} from './staffAnalytics.mjs';
import { createBaleLinksStore } from './baleLinks.mjs';
import { createSupervisor } from './aiSupervisor.mjs';
import { createBaleOwnerBot } from './baleOwnerBot.mjs';
import { createProductPhotoStore, canProductPhoto } from './productPhotos.mjs';
import { createRateLimitStore } from './rateLimitStore.mjs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  getSupabaseConfig,
  checkSupabaseHealth,
  extractSupabaseCustomers,
  normalizeIranPhone,
} from './supabaseCustomers.mjs';
import {
  canRole,
  deriveCustomRules,
  normalizeRoleName,
  getMaskOptionsForRole,
  sanitizeLinkOrderForRole,
  filterPublicSnapshotForRole,
  filterPrivateSnapshotForRole,
  filterPublicProductCatalog,
  isSectionAllowedInGetSnapshot,
  mergeChatObjectAppendOnly,
  getAllowedRouteRoles,
  filterRowsByOperator,
  filterLiveCallsStrict,
  normalizePersonName,
  operatorMatches,
  ACCOUNTING_PRIVATE_KEYS,
  checkAccountingSnapshotWritePermission,
} from './permissions.mjs';
import { screenIncomingCustomers, appendConflicts, normalizeName } from '../web/src/core/customerIdentity.js';
import {
  WORKFLOW_STAGES,
  STAGE_ACCESS_KEYS,
  DEFAULT_SLA_CONFIG,
  DEFAULT_AUTOCLOSE_CONFIG,
  DEFAULT_REMINDER_CONFIG,
  sanitizeSlaConfig,
  sanitizeAutoCloseConfig,
  sanitizeReminderConfig,
  getDefaultStageAccessForUser,
  userHasStageKey,
  computeOrderTotalsServer,
  isAutoCloseCandidate,
  isQuietHourTehran,
  deriveWorkflowStage,
  ensureOrderWorkflow,
  computeOverdueInfo,
  resolveEffectiveWorkflowRole,
  isPackerUser,
  isOrderVisibleToUser,
  isOrderOwnedByUser,
  hasExplicitOrderOwner,
  stripOrderForPacker,
  redactCustomerPiiForPacker,
  isAccountingStageOrLater,
  redactOrderForWorkflowDossier,
  applyWorkflowTransition,
} from './workflowEngine.mjs';
import { createWorkflowAttachmentStore } from './workflowAttachments.mjs';
import { createAmadastClient, buildAmadastOrderPayload, pickTrackingForOrder, normalizeMobile } from './amadast.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const RAW_WEB_ROOT = String(process.env.WEB_ROOT || path.join(__dirname, '..', 'web'));
if (RAW_WEB_ROOT.includes('\0')) {
  throw new Error('Invalid WEB_ROOT path: null byte is not allowed.');
}
const WEB_ROOT = path.resolve(RAW_WEB_ROOT);
const RAW_DATA_DIR = String(process.env.DATA_DIR || path.join(__dirname, 'data'));
if (RAW_DATA_DIR.includes('\0')) {
  throw new Error('Invalid DATA_DIR path: null byte is not allowed.');
}
const DATA_DIR = path.resolve(RAW_DATA_DIR);
const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
if (!BACKUPS_DIR.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid BACKUPS_DIR confinement.');
}
const DB_FILE = path.resolve(DATA_DIR, 'db.json');
const SECRET_FILE = path.resolve(DATA_DIR, '.jwt_secret');
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15MB for authenticated sync snapshots
const MAX_LINK_BODY_BYTES = 4 * 1024 * 1024; // 4MB for public link-orders
const MAX_LINK_IMAGE_BYTES = 1.5 * 1024 * 1024; // 1.5MB per data:image
const TOKEN_TTL_SECONDS = Math.max(300, Math.min(86400 * 30, Number(process.env.TOKEN_TTL_SECONDS || 86400 * 7))); // 7 روز پیش‌فرض
const LINK_RATE_WINDOW_MS = Number(process.env.LINK_RATE_WINDOW_MS || 60_000);
const LINK_RATE_MAX = Number(process.env.LINK_RATE_MAX || 10);
const API_RATE_WINDOW_MS = Number(process.env.API_RATE_WINDOW_MS || 60_000);
const API_RATE_MAX = Number(process.env.API_RATE_MAX || 240);
const BACKUP_RETENTION_DAYS = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS || 30));
const BACKUP_MAX_FILES = Math.max(2, Number(process.env.BACKUP_MAX_FILES || 60));
const BACKUP_CLEANUP_INTERVAL_MS = Math.max(60_000, Number(process.env.BACKUP_CLEANUP_INTERVAL_MS || 6 * 3600_000));
const STALE_TMP_MAX_AGE_MS = Math.max(60_000, Number(process.env.STALE_TMP_MAX_AGE_MS || 3600_000));
const BACKUP_ENCRYPTION_KEY = (process.env.BACKUP_ENCRYPTION_KEY || '').trim();
const STRICT_PASSWORD_EXIT = process.env.STRICT_PASSWORD_EXIT === '1';
const STRICT_BACKUP_KEY_EXIT = process.env.STRICT_BACKUP_KEY_EXIT === '1';
const SAFE_BACKUP_FILENAME_RE = /^(backup|auto)_[A-Za-z0-9_-]{4,80}\.json(?:\.enc)?$/;
const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1 });
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const WEAK_PASSWORDS = new Set([
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password123',
  'admin',
  'admin123',
  'admin1234',
  'root',
  'qwerty',
  'qwerty123',
  '11111111',
  '00000000',
  'changeme',
  'secret',
  'default',
  'emperor',
  'emperor123',
  'test1234',
]);

function isPrehashedScrypt(val) {
  return /^scrypt\$[0-9a-f]{32,64}\$[0-9a-f]{128}$/i.test(String(val || '').trim());
}

function isPasswordStrong(pw) {
  const s = String(pw || '').trim();
  if (!s) return false;
  if (isPrehashedScrypt(s)) return true;
  if (s.length < 8) return false;
  if (WEAK_PASSWORDS.has(s.toLowerCase())) return false;
  if (/^(.)\1+$/.test(s)) return false;
  const classes = [/[a-z]/.test(s), /[A-Z]/.test(s), /\d/.test(s), /[^A-Za-z0-9]/.test(s)].filter(Boolean).length;
  return classes >= 2;
}

function buildRoleCredential(rawSecret) {
  const s = String(rawSecret || '').trim();
  if (!s || !isPasswordStrong(s)) return null;
  if (isPrehashedScrypt(s)) {
    const [, saltHex, hashHex] = s.split('$');
    return {
      salt: Buffer.from(saltHex, 'hex'),
      hash: Buffer.from(hashHex, 'hex'),
      fingerprintSource: `${saltHex}:${hashHex}`,
    };
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(s, salt, 64, SCRYPT_PARAMS);
  // پایدارسازی نسخه رمز بدون وابستگی به نمک تصادفی هر بار راه‌اندازی
  const deterministicDigest = crypto.createHash('sha256').update(s).digest('hex');
  return {
    salt,
    hash,
    fingerprintSource: deterministicDigest,
  };
}

function verifyScryptCredential(inputPassword, cred) {
  if (!cred || typeof inputPassword !== 'string' || !inputPassword) return false;
  try {
    const derived = crypto.scryptSync(inputPassword, cred.salt, cred.hash.length, SCRYPT_PARAMS);
    return derived.length === cred.hash.length && crypto.timingSafeEqual(derived, cred.hash);
  } catch {
    return false;
  }
}

function resolveSafePath(baseDir, fileName) {
  const cleanName = String(fileName || '');
  if (!cleanName || cleanName.includes('\0') || cleanName.includes('/') || cleanName.includes('\\') || cleanName.includes('..')) {
    return null;
  }
  const baseResolved = path.resolve(baseDir);
  const resolved = path.resolve(baseResolved, cleanName);
  if (!resolved.startsWith(baseResolved + path.sep)) return null;
  try {
    if (fs.existsSync(baseResolved) && fs.existsSync(resolved)) {
      const realBase = fs.realpathSync(baseResolved);
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.startsWith(realBase + path.sep)) return null;
    }
  } catch {
    return null;
  }
  return resolved;
}

function resolveSafeBackupPath(fileName) {
  const cleanName = String(fileName || '');
  if (!SAFE_BACKUP_FILENAME_RE.test(cleanName)) return null;
  const resolved = resolveSafePath(BACKUPS_DIR, cleanName);
  if (!resolved) return null;
  try {
    if (fs.existsSync(resolved)) {
      const realBase = fs.realpathSync(BACKUPS_DIR);
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.startsWith(realBase + path.sep)) return null;
    }
  } catch {
    return null;
  }
  return resolved;
}

function safeJsonParse(raw) {
  if (
    typeof raw === 'string' &&
    !raw.includes('__proto__') &&
    !raw.includes('constructor') &&
    !raw.includes('prototype') &&
    !raw.includes('\\u')
  ) {
    return JSON.parse(raw);
  }
  return JSON.parse(raw, (key, val) => (DANGEROUS_KEYS.has(key) ? undefined : val));
}

function stripDangerousKeys(value) {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      out[k] = stripDangerousKeys(v);
    }
    return out;
  }
  return value;
}

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });

const RAW_JWT_SECRET_ENV = String(process.env.JWT_SECRET || '').trim();
const JWT_SECRET_WEAK_ENV = Boolean(RAW_JWT_SECRET_ENV && RAW_JWT_SECRET_ENV.length < 32);

function loadOrCreateJwtSecret() {
  if (RAW_JWT_SECRET_ENV.length >= 16) {
    return RAW_JWT_SECRET_ENV;
  }
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const saved = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (saved.length >= 32) return saved;
    }
  } catch {
    // fallback to fresh secret
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
  } catch {
    // ignore if read-only
  }
  return generated;
}

const JWT_SECRET = loadOrCreateJwtSecret();

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@emperor.local').trim().toLowerCase();
const ADMIN_PASSWORD_RAW = (process.env.ADMIN_PASSWORD || '').trim();
const ACCOUNTANT_EMAIL = (process.env.ACCOUNTANT_EMAIL || 'accountant@emperor.local').trim().toLowerCase();
const ACCOUNTANT_PASSWORD_RAW = (process.env.ACCOUNTANT_PASSWORD || '').trim();
const STAFF_EMAIL = (process.env.STAFF_EMAIL || 'staff@emperor.local').trim().toLowerCase();
const STAFF_PASSWORD_RAW = (process.env.STAFF_PASSWORD || '').trim();
const VIEWER_EMAIL = (process.env.VIEWER_EMAIL || 'viewer@emperor.local').trim().toLowerCase();
const VIEWER_PASSWORD_RAW = (process.env.VIEWER_PASSWORD || '').trim();

// نام نمایشی ثابت حساب‌های محیطی (برای چت تیمی و ...) تا اسم از تنظیمات محلی دستگاه گرفته نشود
const ENV_ROLE_NAMES = Object.freeze({
  admin: String(process.env.ADMIN_NAME || 'مدیر کل').trim().slice(0, 60),
  accountant: String(process.env.ACCOUNTANT_NAME || 'حسابدار').trim().slice(0, 60),
  staff: String(process.env.STAFF_NAME || 'کارمند').trim().slice(0, 60),
  viewer: String(process.env.VIEWER_NAME || 'مشاهده‌گر').trim().slice(0, 60),
});

const ROLE_CREDENTIALS = Object.freeze({
  admin: buildRoleCredential(ADMIN_PASSWORD_RAW),
  accountant: buildRoleCredential(ACCOUNTANT_PASSWORD_RAW),
  staff: buildRoleCredential(STAFF_PASSWORD_RAW),
  viewer: buildRoleCredential(VIEWER_PASSWORD_RAW),
});

// Precomputed dummy credential for constant-time login rejection when email is unknown

const ADMIN_AUTH_READY = Boolean(ROLE_CREDENTIALS.admin);
const ADMIN_PASSWORD_WEAK = Boolean(ADMIN_PASSWORD_RAW) && !ADMIN_AUTH_READY;

if (STRICT_PASSWORD_EXIT && !ADMIN_AUTH_READY) {
  console.error(
    'FATAL SECURITY ERROR: ADMIN_PASSWORD is missing or weak (min 8 chars, mixed character classes, no defaults). Refusing to start.'
  );
  process.exit(1);
}
if (STRICT_BACKUP_KEY_EXIT && !BACKUP_ENCRYPTION_KEY) {
  console.error(
    'FATAL SECURITY ERROR: BACKUP_ENCRYPTION_KEY is empty while STRICT_BACKUP_KEY_EXIT=1. Refusing to start.'
  );
  process.exit(1);
}

// مرحله‌ی A: حساب‌های کاربری مستقل (علاوه بر چهار حساب محیطی). فایل‌ها در DATA_DIR/accounts
const INVITE_TTL_SECONDS = Math.max(300, Number(process.env.INVITE_TTL_SECONDS || 86400));
const accounts = createAccountsStore({
  dataDir: DATA_DIR,
  reservedEmails: [ADMIN_EMAIL, ACCOUNTANT_EMAIL, STAFF_EMAIL, VIEWER_EMAIL],
  sessionTtlMs: TOKEN_TTL_SECONDS * 1000,
  inviteTtlMs: INVITE_TTL_SECONDS * 1000,
});
const auditLog = createAuditLogger({ dataDir: DATA_DIR });
const baleLinks = createBaleLinksStore({ dataDir: DATA_DIR });
// ناظر هوشمند: پیش‌فرض فقط‌خواندنی؛ نوشتن فقط با تأیید موردی مالک (aiSupervisor.mjs)
const supervisor = createSupervisor({
  dataDir: DATA_DIR,
  readDb: () => readDb(),
  writeDbAtomic: (next) => writeDbAtomic(next),
  auditLog,
  getUsers: () => {
    try { return accounts.listUsers(); } catch { return []; }
  },
  computeStaffReport: computeStaffManagementReport,
});
const chatAttachments = createChatAttachmentStore({ dataDir: DATA_DIR });
const workflowAttachments = createWorkflowAttachmentStore({ dataDir: DATA_DIR });
const productPhotos = createProductPhotoStore({ dataDir: DATA_DIR });
const chatTypingMap = new Map(); // key: scopeId -> Map<userName, expiresAt>

const SAFE_ACCOUNT_FILENAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ACCOUNTS_DIR = path.resolve(DATA_DIR, 'accounts');
if (!ACCOUNTS_DIR.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid ACCOUNTS_DIR confinement.');
}

const ROUTE_ROLES = getAllowedRouteRoles();

const DELEGATION_ALLOWED_ACTIONS_SRV = new Set([
  'view_contact',
  'record_followup',
  'record_payment_receipt',
  'view_order_summary',
  'confirm_supplier_dispatch',
]);

const DELEGATION_HIGH_PRIV_BLACKLIST_SRV = new Set([
  '*',
  'priv.view',
  'acc.bank',
  'acc.ledger',
  'acc.audit',
  'acc.close',
  'acc.unlock',
  'acc.set',
  'acc.edit',
  'acc.del',
  'acc.settle',
  'acc.supplier',
  'acc.cheque',
  'acc.backup',
  'accounting.edit',
  'accounting.view',
  'admin.roles',
  'view_buy_price',
  'view_profit',
  'view_bank_balance',
  'direct_ledger_write',
]);

function normalizeDelegationToken(v) {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

function userMatchesDelegation(user, d) {
  if (!user || !d) return false;
  const userTokens = new Set(
    [user.id, user.email, user.name, user.role].map(normalizeDelegationToken).filter(Boolean)
  );
  const assignTokens = [d.assigneeId, d.assigneeName, d.assigneeEmail]
    .map(normalizeDelegationToken)
    .filter(Boolean);
  return assignTokens.some((tok) => userTokens.has(tok));
}

function isDelegationActiveForUser(d, user, requiredAction = '', ref = null, now = Date.now()) {
  if (!d || typeof d !== 'object' || d.deletedAt) return false;
  if (d.status !== 'active') return false;
  const exp = Number(d.expiresAt || 0);
  if (exp > 0 && exp <= now) return false;
  if (!userMatchesDelegation(user, d)) return false;
  const scope = d.scope;
  if (!scope || !scope.refType || !scope.refId || !Array.isArray(scope.actions)) return false;
  const actions = scope.actions.filter((a) => !DELEGATION_HIGH_PRIV_BLACKLIST_SRV.has(a) && DELEGATION_ALLOWED_ACTIONS_SRV.has(a));
  if (!actions.length) return false;
  if (requiredAction) {
    if (DELEGATION_HIGH_PRIV_BLACKLIST_SRV.has(requiredAction) || !actions.includes(requiredAction)) return false;
  }
  if (ref && (String(scope.refType) !== String(ref.refType || '') || String(scope.refId) !== String(ref.refId || ''))) {
    return false;
  }
  return true;
}

function sanitizeDelegatedRecordServer(record, refType = '') {
  if (!record || typeof record !== 'object') return null;
  const type = String(refType || '').trim();
  if (type === 'installment' || type === 'order_installment') {
    const amount = Math.max(0, Math.round(Number(record.amount || 0)));
    const paidAmount = Math.max(0, Math.round(Number(record.paidAmount || 0)));
    return {
      id: String(record.id || record.installmentId || ''),
      refType: type,
      refId: String(record.refId || record.id || ''),
      orderId: String(record.orderId || ''),
      orderCode: String(record.orderCode || record.code || ''),
      installmentId: String(record.installmentId || record.id || ''),
      title: String(record.title || ''),
      customerName: String(record.customerName || ''),
      customerPhone: String(record.customerPhone || record.phone || ''),
      dueDate: String(record.dueDate || record.dueAt || ''),
      amount,
      paidAmount,
      remaining: Math.max(0, amount - paidAmount),
      status: String(record.status || 'pending'),
      note: String(record.note || ''),
    };
  }
  if (type === 'reminder') {
    return {
      id: String(record.id || ''),
      type: String(record.type || 'follow_up'),
      title: String(record.title || ''),
      dueAt: String(record.dueAt || ''),
      orderId: String(record.orderId || ''),
      orderCode: String(record.orderCode || ''),
      customerName: String(record.customerName || ''),
      customerPhone: String(record.customerPhone || ''),
      amount: Math.max(0, Math.round(Number(record.amount || 0))),
      remaining: Math.max(0, Math.round(Number(record.remaining || 0))),
      status: String(record.status || 'open'),
      note: String(record.note || ''),
      followUps: Array.isArray(record.followUps) ? record.followUps.slice(0, 10) : [],
    };
  }
  if (type === 'order') {
    const amount = Math.max(0, Math.round(Number(record.amount ?? record.amountToman ?? 0)));
    const deposit = Math.max(0, Math.round(Number(record.deposit ?? 0)));
    return {
      id: String(record.id || ''),
      code: record.oc || record.code || '',
      date: String(record.date || ''),
      customerName: String(record.customerName || ''),
      phone: String(record.displayPhone || record.phone || ''),
      city: String(record.city || ''),
      product: String(record.product || ''),
      color: String(record.color || ''),
      size: String(record.size || ''),
      amount,
      deposit,
      remaining: Math.max(0, amount - deposit),
      status: String(record.status || ''),
      carrierId: String(record.carrierId || record.parcel?.carrierId || 'post'),
      barcode: String(record.parcel?.barcode || record.barcode || ''),
      notes: String(record.notes || ''),
    };
  }
  if (type === 'supplier_dispatch') {
    return {
      id: String(record.id || ''),
      supplierId: String(record.supplierId || ''),
      supplierName: String(record.supplierName || ''),
      sentAt: String(record.sentAt || ''),
      deliveryMode: String(record.deliveryMode || ''),
      status: String(record.status || ''),
      itemCount: Array.isArray(record.lineIds) ? record.lineIds.length : Number(record.itemCount || 0),
      note: String(record.note || ''),
    };
  }
  return { id: String(record.id || ''), note: String(record.note || '') };
}

function findScopedRecordForServer(db, d) {
  const refType = String(d?.scope?.refType || '');
  const refId = String(d?.scope?.refId || '');
  const acc = db?.privatePart?.accData || {};
  const orders = Array.isArray(db?.publicPart?.orders) ? db.publicPart.orders : [];
  if (refType === 'installment' || refType === 'order_installment') {
    const parts = refId.includes(':') ? refId.split(':') : [d.orderId || '', refId];
    const orderId = String(d.orderId || parts[0] || '');
    const instId = String(d.installmentId || parts[1] || refId);
    const fin = acc.orderFin?.[orderId];
    const orderObj = orders.find((o) => String(o?.id) === orderId) || null;
    const finInstList = Array.isArray(fin?.installments)
      ? fin.installments
      : Array.isArray(fin?.paymentPlan?.installments)
        ? fin.paymentPlan.installments
        : [];
    const inst = finInstList.find((x) => x.id === instId) || null;
    if (inst) {
      return sanitizeDelegatedRecordServer(
        {
          ...inst,
          refType,
          refId,
          orderId,
          orderCode: orderObj?.oc || orderObj?.code || '',
          installmentId: inst.id,
          customerName: orderObj?.customerName || d.title || '',
          customerPhone: orderObj?.displayPhone || orderObj?.phone || '',
          title: d.title || '',
        },
        refType
      );
    }
    if (orderObj) {
      return sanitizeDelegatedRecordServer(
        {
          id: instId,
          refType,
          refId,
          orderId,
          orderCode: orderObj.oc || orderObj.code || '',
          installmentId: instId,
          customerName: orderObj.customerName || '',
          customerPhone: orderObj.displayPhone || orderObj.phone || '',
          title: d.title || '',
          amount: Number(orderObj.amount ?? 0),
          paidAmount: Number(orderObj.deposit ?? 0),
          dueDate: d.dueDate || orderObj.date || '',
        },
        refType
      );
    }
    return null;
  }
  if (refType === 'reminder') {
    const rem = (acc.reminders || []).find((r) => r && !r.deletedAt && (r.id === refId || r.sourceAutoId === refId));
    return rem ? sanitizeDelegatedRecordServer(rem, 'reminder') : null;
  }
  if (refType === 'order') {
    const ord = orders.find((o) => o && (String(o.id) === refId || String(o.oc || o.code) === refId));
    return ord ? sanitizeDelegatedRecordServer(ord, 'order') : null;
  }
  if (refType === 'supplier_dispatch') {
    const disp = (acc.supplierDispatches || []).find((s) => s && !s.deletedAt && s.id === refId);
    return disp ? sanitizeDelegatedRecordServer(disp, 'supplier_dispatch') : null;
  }
  return null;
}

function buildScopedPrivatePartForUser(db, user, now = Date.now()) {
  if (!user || user.role !== 'staff') return {};
  const acc = db?.privatePart?.accData;
  if (!acc || !Array.isArray(acc.delegations)) return {};
  const activeDels = acc.delegations.filter((d) => isDelegationActiveForUser(d, user, '', null, now));
  if (!activeDels.length) return {};

  const scopedOrderFin = {};
  const scopedReminders = [];
  const seenRemIds = new Set();

  for (const d of activeDels) {
    const rType = String(d.scope?.refType || '');
    const rId = String(d.scope?.refId || '');
    if (rType === 'installment' || rType === 'order_installment') {
      const parts = rId.includes(':') ? rId.split(':') : [d.orderId || '', rId];
      const orderId = String(d.orderId || parts[0] || '');
      const instId = String(d.installmentId || parts[1] || rId);
      const fin = acc.orderFin?.[orderId];
      const finInstList = Array.isArray(fin?.installments)
        ? fin.installments
        : Array.isArray(fin?.paymentPlan?.installments)
          ? fin.paymentPlan.installments
          : null;
      if (fin && Array.isArray(finInstList)) {
        const inst = finInstList.find((x) => x.id === instId);
        if (inst) {
          const prevEntry = scopedOrderFin[orderId] || { orderId, installments: [] };
          if (!prevEntry.installments.some((x) => x.id === inst.id)) {
            prevEntry.installments.push(sanitizeDelegatedRecordServer({ ...inst, orderId, installmentId: inst.id }, rType));
          }
          scopedOrderFin[orderId] = prevEntry;
        }
      }
    } else if (rType === 'reminder') {
      const rem = (acc.reminders || []).find((r) => r && !r.deletedAt && (r.id === rId || r.sourceAutoId === rId));
      if (rem && !seenRemIds.has(rem.id)) {
        seenRemIds.add(rem.id);
        scopedReminders.push(sanitizeDelegatedRecordServer(rem, 'reminder'));
      }
    }
  }

  return {
    accData: {
      delegations: activeDels,
      orderFin: scopedOrderFin,
      reminders: scopedReminders,
    },
  };
}

function canAccessPrivate(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'accountant'));
}

function hasRouteRole(user, routeKey) {
  const allowed = ROUTE_ROLES[routeKey];
  return Boolean(user && Array.isArray(allowed) && allowed.includes(user.role));
}

function isValidLinkImageDataUrl(val) {
  if (!val) return true;
  if (typeof val !== 'string') return false;
  if (val.length > Math.ceil(MAX_LINK_IMAGE_BYTES * 1.4)) return false;
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(val.trim());
}

// آدرس واقعی کاربر: فقط آخرین مقدار X-Forwarded-For (افزوده‌شده توسط پروکسی) و فقط وقتی اتصال از شبکه داخلی است
function clientIp(req) {
  const peer = String(req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  const fromProxy = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i.test(peer);
  const last = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return fromProxy && last ? last : peer;
}

// محدودیت تلاش ناموفق ورود و نرخ درخواست‌ها (ماندگار روی دیسک در DATA_DIR/security-rate-limits.json)
const LOGIN_WINDOW_MS = Number(process.env.LOGIN_WINDOW_MS || 15 * 60_000);
const LOGIN_MAX_PER_IP = Math.max(3, Number(process.env.LOGIN_MAX_PER_IP || 8));
const LOGIN_MAX_PER_EMAIL = Math.max(3, Number(process.env.LOGIN_MAX_PER_EMAIL || 8));
const LOGIN_MAX_TOTAL = Math.max(20, Number(process.env.LOGIN_MAX_TOTAL || 200));
const LINK_GLOBAL_PER_HOUR = Number(process.env.LINK_GLOBAL_PER_HOUR || 60);
const LINK_MAX_PENDING = 500;
const LINK_MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const MAX_LOGIN_BACKOFF_MS = Math.max(0, Number(process.env.MAX_LOGIN_BACKOFF_MS || 2500));

const rateLimits = createRateLimitStore({
  dataDir: DATA_DIR,
  loginWindowMs: LOGIN_WINDOW_MS,
  loginMaxPerIp: LOGIN_MAX_PER_IP,
  loginMaxPerEmail: LOGIN_MAX_PER_EMAIL,
  loginMaxTotal: LOGIN_MAX_TOTAL,
  linkRateWindowMs: LINK_RATE_WINDOW_MS,
  linkRateMax: LINK_RATE_MAX,
  linkGlobalPerHour: LINK_GLOBAL_PER_HOUR,
  apiRateWindowMs: API_RATE_WINDOW_MS,
  apiRateMax: API_RATE_MAX,
  maxBackoffMs: MAX_LOGIN_BACKOFF_MS,
});
const loginBlocked = (ip, email = '') => rateLimits.loginBlocked(ip, email);
const loginRetryAfterSeconds = (ip, email = '') => rateLimits.loginRetryAfterSeconds(ip, email);
const recordLoginFail = (ip, email = '') => rateLimits.recordLoginFail(ip, email);
const clearLoginFails = (ip, email = '') => rateLimits.clearLoginFails(ip, email);
const checkLinkRateLimit = (req) => rateLimits.checkLinkRateLimit(clientIp(req));
const checkApiRateLimit = (req) => rateLimits.checkApiRateLimit(clientIp(req));

/**
 * ادغام ایمن بخش عمومی:
 * - جلوگیری از حذف دائمی سفارش‌های موجود روی سرور
 * - حفظ archived: true و om[id].del: true مگر آنکه بازگردانی صریح با restoredAt جدیدتر ارسال شود
 */
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** مقدار هم‌نوع نباشد (مثلاً null به جای فهرست)، مقدار قبلی سرور حفظ می‌شود */
function keepShape(prev = {}, incoming = {}) {
  const out = stripDangerousKeys(isPlainObject(incoming) ? incoming : {});
  for (const [key, val] of Object.entries(prev)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (!(key in out)) out[key] = val;
    else if (Array.isArray(val) && !Array.isArray(out[key])) out[key] = val;
    else if (isPlainObject(val) && !isPlainObject(out[key])) out[key] = val;
  }
  return out;
}

/** هیچ ردیفی حذف نمی‌شود: ردیف‌های غایب در درخواست از سرور برگردانده می‌شوند */
function keepMissingRows(prevList, nextList) {
  if (!Array.isArray(prevList)) return nextList;
  if (!Array.isArray(nextList)) return prevList;
  const keyOf = (r) => (r && typeof r === 'object' ? r.id ?? JSON.stringify(r) : r);
  const seen = new Set(nextList.map(keyOf));
  return [...nextList, ...prevList.filter((r) => !seen.has(keyOf(r)))];
}

const PUBLIC_SYNC_SECTIONS = new Set([
  'schemaVersion',
  'orders',
  'parcels',
  'linkOrders',
  'lists',
  'templates',
  'ordersMeta',
]);

const PRIVATE_SYNC_SECTIONS = new Set([
  'customers',
  'calls',
  'expenses',
  'accountingSettings',
  'teamChat',
  'supportChat',
  'auditLog',
  'legacyArchive',
  'crmData',
  'accData',
]);

const DELTA_ARRAY_SECTIONS = new Set(['orders', 'parcels', 'linkOrders', 'customers', 'calls', 'expenses']);

// مشتری با «کد» تکراری و id متفاوت (از دستگاه/نسخه قدیمی) نباید به فهرست سرور اضافه شود
function dropCustomerRowsWithForeignCode(prevList, nextList) {
  if (!Array.isArray(prevList) || !Array.isArray(nextList)) return nextList;
  const owner = new Map();
  for (const c of prevList) {
    if (c && c.code != null && c.id && !owner.has(c.code)) owner.set(c.code, c.id);
  }
  const seenNew = new Map();
  return nextList.filter((c) => {
    if (!c || c.code == null || !c.id) return true;
    const o = owner.get(c.code);
    if (o && o !== c.id) return false;
    if (!o) {
      const first = seenNew.get(c.code);
      if (first && first !== c.id) return false;
      seenNew.set(c.code, c.id);
    }
    return true;
  });
}

function mergeRowsByIdDelta(prevList, nextList) {
  if (!Array.isArray(prevList)) return Array.isArray(nextList) ? nextList : [];
  if (!Array.isArray(nextList)) return prevList;
  const byId = new Map();
  const extras = [];
  for (const row of prevList) {
    if (row && typeof row === 'object' && row.id) byId.set(row.id, { ...row });
    else extras.push(row);
  }
  for (const row of nextList) {
    if (!row || typeof row !== 'object') continue;
    if (!row.id) {
      extras.push(row);
      continue;
    }
    const prev = byId.get(row.id);
    if (!prev) {
      byId.set(row.id, { ...row });
      continue;
    }
    const mergedRow = { ...prev, ...row };
    if (prev.archived && !row.archived) {
      const restored = Number(row.restoredAt || 0) > Number(prev.updatedAt || 0);
      if (!restored) mergedRow.archived = true;
    }
    if (prev.deletedAt && !row.deletedAt) mergedRow.deletedAt = prev.deletedAt;
    byId.set(row.id, mergedRow);
  }
  return [...byId.values(), ...extras];
}

function allocatePendingOrderCodes(prevPublic = {}, prevById = new Map(), merged = {}, assignedOut = null) {
  const prevCodesObj = isPlainObject(prevPublic?.ordersMeta?.codes) ? prevPublic.ordersMeta.codes : {};
  const nextOrdersMeta = isPlainObject(merged?.ordersMeta) ? { ...merged.ordersMeta } : {};
  const nextCodesObj = isPlainObject(nextOrdersMeta.codes) ? { ...nextOrdersMeta.codes } : { ...prevCodesObj };
  const orderCodesMap = new Map();
  if (isPlainObject(prevCodesObj.orderCodes)) {
    for (const [k, v] of Object.entries(prevCodesObj.orderCodes)) {
      if (Number.isInteger(Number(v)) && Number(v) > 0) orderCodesMap.set(k, Number(v));
    }
  }
  if (isPlainObject(nextCodesObj.orderCodes)) {
    for (const [k, v] of Object.entries(nextCodesObj.orderCodes)) {
      if (Number.isInteger(Number(v)) && Number(v) > 0) orderCodesMap.set(k, Number(v));
    }
  }

  const usedCodes = new Set();
  let maxCode = 1000;
  for (const v of orderCodesMap.values()) {
    usedCodes.add(v);
    if (v > maxCode) maxCode = v;
  }
  const collectUsed = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const o of arr) {
      if (!o || typeof o !== 'object') continue;
      const c = Number(o.code);
      if (Number.isInteger(c) && c > 0) {
        usedCodes.add(c);
        if (c > maxCode) maxCode = c;
      }
      const oc = Number(o.oc);
      if (Number.isInteger(oc) && oc > 0) {
        usedCodes.add(oc);
        if (oc > maxCode) maxCode = oc;
      }
    }
  };
  collectUsed(prevPublic?.orders);
  collectUsed(merged?.orders);

  let nextOc = Math.max(
    1001,
    Number(prevCodesObj.nextOc) || 0,
    Number(nextCodesObj.nextOc) || 0,
    maxCode + 1
  );

  let changed = false;
  const isSafeId = (id) => typeof id === 'string' && id.length > 0 && id !== '__proto__' && id !== 'constructor' && id !== 'prototype';

  for (const ord of Array.isArray(merged?.orders) ? merged.orders : []) {
    if (!ord || typeof ord !== 'object' || !isSafeId(ord.id)) continue;
    const prevOrd = prevById.get(ord.id);
    const prevValidCode = prevOrd && Number.isInteger(Number(prevOrd.code)) && Number(prevOrd.code) > 0
      ? Number(prevOrd.code)
      : (orderCodesMap.has(ord.id) ? orderCodesMap.get(ord.id) : 0);
    const incomingCode = Number(ord.code);
    const hasValidIncoming = Number.isInteger(incomingCode) && incomingCode > 0;
    const wantsAllocation = ord.pendingServerCode === true || !hasValidIncoming;

    if (prevValidCode > 0 && (wantsAllocation || ord.pendingServerCode === true)) {
      ord.code = prevValidCode;
      ord.oc = prevValidCode;
      delete ord.pendingServerCode;
      if (assignedOut) assignedOut[ord.id] = prevValidCode;
      changed = true;
      continue;
    }

    if (wantsAllocation) {
      while (usedCodes.has(nextOc)) nextOc += 1;
      const code = nextOc;
      nextOc += 1;
      usedCodes.add(code);
      ord.code = code;
      ord.oc = code;
      delete ord.pendingServerCode;
      orderCodesMap.set(ord.id, code);
      if (assignedOut) assignedOut[ord.id] = code;
      changed = true;
    } else {
      delete ord.pendingServerCode;
    }
  }

  if (changed) {
    const cleanOrderCodes = Object.create(null);
    for (const [k, v] of orderCodesMap.entries()) {
      if (isSafeId(k)) cleanOrderCodes[k] = v;
    }
    nextCodesObj.orderCodes = cleanOrderCodes;
    nextCodesObj.nextOc = nextOc;
    nextOrdersMeta.codes = nextCodesObj;
    merged.ordersMeta = nextOrdersMeta;
  }
}

// حذف نرم مرسوله‌ای که بارکدش روی سفارش ثبت شده فقط برای مدیر کل مجاز است (جلوگیری از ناهماهنگی مرسوله و سفارش)
function protectLinkedParcelsFromSoftDelete(prevParcels, nextParcels, orders) {
  if (!Array.isArray(nextParcels) || !Array.isArray(prevParcels)) return nextParcels;
  const prevById = new Map(prevParcels.filter((p) => p && p.id).map((p) => [p.id, p]));
  const orderById = new Map((Array.isArray(orders) ? orders : []).filter((o) => o && o.id).map((o) => [o.id, o]));
  return nextParcels.map((p) => {
    if (!p || !p.id || !p.deletedAt) return p;
    const prev = prevById.get(p.id);
    if (!prev || prev.deletedAt) return p;
    const ord = orderById.get(p.orderId);
    if (!ord) return p;
    const bc = String(p.barcode || '').trim();
    const linked = bc && (String(ord.barcode || '').trim() === bc || String(ord.parcel?.barcode || '').trim() === bc);
    if (!linked) return p;
    const { deletedAt, ...rest } = p;
    return { ...rest, deletedAt: prev.deletedAt };
  });
}

function normalizeSupKeyServer(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u064a\u0626]/g, '\u06cc')
    .replace(/\u0643/g, '\u06a9')
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[\u200c\u200d\u200e\u200f\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function sanitizeSupplierDirEntryServer(raw) {
  if (!isPlainObject(raw)) return null;
  const id = String(raw.id || '').trim().slice(0, 80);
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!id || !name || id === 'self') return null;
  const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Math.trunc(Number(raw.createdAt)) : Date.now();
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Math.trunc(Number(raw.updatedAt)) : createdAt;
  const aliases = Array.isArray(raw.aliases)
    ? Array.from(new Set(raw.aliases.map((a) => String(a || '').trim().slice(0, 80)).filter((a) => a && normalizeSupKeyServer(a) !== normalizeSupKeyServer(name))))
    : [];
  // هیچ مانده، مبلغ یا تلفنی در دایرکتوری عمومی ذخیره نمی‌شود
  return { id, name, aliases, active: raw.active !== false, createdAt, updatedAt };
}

function mergeSupplierDirectorySecurely(prevDir, incomingDir, { canManage = false } = {}) {
  const byId = new Map();
  for (const raw of Array.isArray(prevDir) ? prevDir : []) {
    const e = sanitizeSupplierDirEntryServer(raw);
    if (e) byId.set(e.id, e);
  }
  for (const raw of Array.isArray(incomingDir) ? incomingDir : []) {
    const e = sanitizeSupplierDirEntryServer(raw);
    if (!e) continue;
    const prev = byId.get(e.id);
    if (!prev) {
      byId.set(e.id, canManage ? e : { ...e, active: true });
      continue;
    }
    if (!canManage) continue;
    if (e.updatedAt > prev.updatedAt) {
      const mergedAliases = Array.from(new Set([
        ...(prev.aliases || []),
        ...(e.aliases || []),
        ...(normalizeSupKeyServer(prev.name) !== normalizeSupKeyServer(e.name) ? [prev.name] : []),
      ].filter((a) => a && normalizeSupKeyServer(a) !== normalizeSupKeyServer(e.name))));
      byId.set(e.id, { ...e, aliases: mergedAliases, createdAt: Math.min(prev.createdAt, e.createdAt) });
    } else if (e.updatedAt === prev.updatedAt) {
      const mergedAliases = Array.from(new Set([...(prev.aliases || []), ...(e.aliases || [])].filter((a) => a && normalizeSupKeyServer(a) !== normalizeSupKeyServer(prev.name))));
      byId.set(prev.id, { ...prev, aliases: mergedAliases });
    }
  }
  return Array.from(byId.values());
}

function deriveActiveSupplierNamesServer(dir = []) {
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(dir) ? dir : []) {
    if (!e || e.active === false || !e.name) continue;
    const k = normalizeSupKeyServer(e.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(e.name);
  }
  return out;
}

const PROTECTED_PACKER_PARCEL_FIELDS = [
  'supplierId',
  'postageCost',
  'postagePaidBySupplier',
  'postagePending',
  'postagePendingAt',
  'postageCreatedBy',
  'postageSettledAt',
  'postageReversalReason',
];

function preserveProtectedParcelFieldsForPacker(prevParcels, nextParcels) {
  if (!Array.isArray(prevParcels) || !Array.isArray(nextParcels)) return nextParcels;
  const prevById = new Map(prevParcels.filter((p) => p && p.id).map((p) => [p.id, p]));
  return nextParcels.map((p) => {
    if (!p || !p.id) return p;
    const prev = prevById.get(p.id);
    if (!prev) return p;
    const copy = { ...p };
    for (const f of PROTECTED_PACKER_PARCEL_FIELDS) {
      if (f in prev && prev[f] !== undefined && prev[f] !== null && prev[f] !== '') {
        copy[f] = prev[f];
      }
    }
    return copy;
  });
}

function mergePublicPartSecurely(prevPublic = {}, rawIncoming = {}, user = {}, { delta = false, assignedOrderCodes = null } = {}) {
  const wfRole = resolveEffectiveWorkflowRole(user);
  const canManageSuppliers = user.role === 'admin' || normalizeRoleName(user) === 'accountant' || canRole(user, 'accounting', 'edit');
  // مسئول بسته‌بندی فقط مجاز به ادغام ایمن بخش parcels است؛ سفارش‌ها و سایر کلیدها دست‌نخورده می‌مانند
  if (user.role !== 'admin' && (wfRole === 'packer' || isPackerUser(user))) {
    const incomingPublic = stripDangerousKeys(isPlainObject(rawIncoming) ? rawIncoming : {});
    if (Array.isArray(incomingPublic.parcels)) {
      const prevParcels = Array.isArray(prevPublic.parcels) ? prevPublic.parcels : [];
      const mergedParcels = delta
        ? mergeRowsByIdDelta(prevParcels, incomingPublic.parcels)
        : keepMissingRows(prevParcels, incomingPublic.parcels);
      const protectedFields = preserveProtectedParcelFieldsForPacker(prevParcels, mergedParcels);
      return { ...prevPublic, parcels: protectLinkedParcelsFromSoftDelete(prevParcels, protectedFields, prevPublic.orders) };
    }
    return prevPublic;
  }
  // حسابدار و مشاهده‌گر حق بازنویسی سفارش‌ها از مسیر sync را ندارند (تغییرات گردش‌کار فقط از /api/v1/workflow/*)
  if (user.role !== 'admin' && !canRole(user, 'orders', 'edit')) {
    if (canManageSuppliers && isPlainObject(rawIncoming) && isPlainObject(rawIncoming.lists) && Array.isArray(rawIncoming.lists.supplierDirectory)) {
      const cleanIncLists = stripDangerousKeys(rawIncoming.lists);
      const prevLists = isPlainObject(prevPublic.lists) ? prevPublic.lists : {};
      const nextDir = mergeSupplierDirectorySecurely(prevLists.supplierDirectory, cleanIncLists.supplierDirectory, { canManage: true });
      const nextLists = {
        ...prevLists,
        supplierDirectory: nextDir,
        suppliers: deriveActiveSupplierNamesServer(nextDir),
      };
      return { ...prevPublic, lists: nextLists };
    }
    return prevPublic;
  }

  const incomingPublic = keepShape(prevPublic, rawIncoming);
  const merged = { ...prevPublic, ...incomingPublic };
  const prevOrdersByIdForCodes = new Map(
    (Array.isArray(prevPublic.orders) ? prevPublic.orders : []).filter((o) => o && o.id).map((o) => [o.id, o])
  );

  if (Array.isArray(prevPublic.orders) && Array.isArray(incomingPublic.orders)) {
    const prevById = prevOrdersByIdForCodes;
    const nextById = new Map(incomingPublic.orders.filter((o) => o && o.id).map((o) => [o.id, { ...o }]));
    const hideFin = !canRole(user, 'accounting', 'edit');
    const isSeller = wfRole === 'seller';

    const stageAccessMap = prevPublic?.workflowSettings?.stageAccess || null;
    const LOCKED_WF_STAGES = new Set(['awaiting_accounting_review', 'ready_to_pack', 'shipped_awaiting_close', 'closed']);

    for (const [id, nextOrd] of nextById.entries()) {
      const prevOrd = prevById.get(id);
      // فروشنده نمی‌تواند سفارشِ فروشنده دیگر یا سفارشِ غیرقابل‌مشاهده را از sync دستکاری کند
      if (isSeller && prevOrd && !isOrderVisibleToUser(prevOrd, user, stageAccessMap)) {
        nextById.set(id, { ...prevOrd });
        continue;
      }
      if (user.role !== 'admin' && nextOrd && typeof nextOrd === 'object') {
        // تاریخچه و وضعیت گردش‌کار فقط از مسیر سرور /api/v1/workflow/* تغییر می‌کند
        if (prevOrd && 'workflow' in prevOrd) {
          nextOrd.workflow = prevOrd.workflow;
        } else if (!prevOrd && isSeller) {
          const nowTs = Date.now();
          nextOrd.sellerUserId = String(user.uid || user.id || '');
          if (!nextOrd.seller || String(nextOrd.seller).trim() === 'نامشخص') {
            nextOrd.seller = String(user.name || user.email || '').slice(0, 80);
          }
          // سفارش جدید ثبت‌شده از sync هرگز نمی‌تواند وضعیت ارسالی/بسته‌شده/بارکد را از کلاینت بگیرد
          nextOrd.status = 'pending';
          nextOrd.packed = false;
          nextOrd.shipStatus = 'unshipped';
          delete nextOrd.barcode;
          delete nextOrd.parcel;
          nextOrd.parcels = [];
          delete nextOrd.carrierId;
          const totals = computeOrderTotalsServer(nextOrd);
          if (totals.finalAmount > 0 || (Array.isArray(nextOrd.lines) && nextOrd.lines.length > 0)) {
            // قرارداد حسابداری: amount = مبلغ ناخالص (قبل از تخفیف)؛ تخفیف جدا در discountAmount است و حسابداری خودش کم می‌کند
            nextOrd.amountToman = totals.subtotal;
            nextOrd.amount = totals.subtotal;
            nextOrd.grossPrice = totals.subtotal;
            nextOrd.discountAmount = totals.discount;
            const rawPaid = Number(nextOrd.paidAmount);
            const rawDeposit = Number(nextOrd.deposit);
            const rawDepositAmt = Number(nextOrd.depositAmount);
            const clampPay = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(totals.finalAmount, Math.round(v))) : 0);
            if ('paidAmount' in nextOrd) nextOrd.paidAmount = clampPay(rawPaid);
            if ('deposit' in nextOrd) nextOrd.deposit = clampPay(rawDeposit);
            if ('depositAmount' in nextOrd) nextOrd.depositAmount = clampPay(rawDepositAmt);
            const effectivePaid = Math.max(
              'paidAmount' in nextOrd ? Number(nextOrd.paidAmount) || 0 : 0,
              'deposit' in nextOrd ? Number(nextOrd.deposit) || 0 : 0,
              'depositAmount' in nextOrd ? Number(nextOrd.depositAmount) || 0 : 0
            );
            nextOrd.remaining = Math.max(0, totals.finalAmount - effectivePaid);
          }
          const wantsHold = nextOrd.holdForDeposit === true;
          delete nextOrd.holdForDeposit;
          nextOrd.workflow = ensureOrderWorkflow(
            {
              ...nextOrd,
              workflow: {
                stage: wantsHold ? 'on_hold_deposit' : 'awaiting_warehouse',
                wfVersion: 1,
                stageEnteredAt: nowTs,
                events: [
                  {
                    id: `wfe_${crypto.randomBytes(8).toString('hex')}`,
                    at: nowTs,
                    actor: String(user.name || user.email || 'فروشنده').slice(0, 80),
                    actorId: String(user.uid || user.id || '').slice(0, 80),
                    actorRole: wfRole,
                    action: 'order_created',
                    fromStage: '',
                    toStage: wantsHold ? 'on_hold_deposit' : 'awaiting_warehouse',
                    reason: wantsHold ? 'ثبت با بیعانه / منتظر تسویه' : 'ثبت سفارش جدید',
                    note: '',
                    attachments: [],
                  },
                ],
              },
            },
            nowTs
          );
        } else {
          delete nextOrd.workflow;
        }
        // فروشنده نمی‌تواند مالکیت، وضعیت ارسال، بسته‌بندی یا بارکد را از مسیر sync دور بزند
        if (isSeller && prevOrd) {
          if ('seller' in prevOrd) nextOrd.seller = prevOrd.seller;
          if ('sellerUserId' in prevOrd) nextOrd.sellerUserId = prevOrd.sellerUserId;
          if ('sellerUserIds' in prevOrd) nextOrd.sellerUserIds = prevOrd.sellerUserIds;
          for (const lockedKey of ['status', 'packed', 'shipStatus', 'barcode', 'parcel', 'carrierId']) {
            if (lockedKey in prevOrd) nextOrd[lockedKey] = prevOrd[lockedKey];
            else delete nextOrd[lockedKey];
          }
          // قفل کامل سفارش‌های تأییدشده/بسته: به‌جای فهرست ممنوع، فقط کلیدهای غیرمالی مجاز پذیرفته می‌شوند
          const prevStage = prevOrd.workflow?.stage || '';
          if (LOCKED_WF_STAGES.has(prevStage)) {
            const ALLOWED_LOCKED_SELLER_KEYS = ['notes', 'manualNote', 'followUpDate', 'followUpNote', 'tags', 'flagged', 'updatedAt'];
            const lockedCopy = { ...prevOrd };
            for (const allowKey of ALLOWED_LOCKED_SELLER_KEYS) {
              if (allowKey in nextOrd) lockedCopy[allowKey] = nextOrd[allowKey];
            }
            nextById.set(id, lockedCopy);
            continue;
          }
        }
      }
      if (hideFin && nextOrd && typeof nextOrd === 'object') {
        delete nextOrd.accounting;
        delete nextOrd.buyCost;
        delete nextOrd.buy;
        delete nextOrd.profit;
        delete nextOrd.netProfit;
        if (prevOrd && 'accounting' in prevOrd) nextOrd.accounting = prevOrd.accounting;
        if (Array.isArray(nextOrd.lines)) {
          const prevLineById = new Map(
            (Array.isArray(prevOrd?.lines) ? prevOrd.lines : [])
              .filter((ln) => ln && ln.lineId)
              .map((ln) => [String(ln.lineId), ln])
          );
          nextOrd.lines = nextOrd.lines.map((ln) => {
            if (!ln || typeof ln !== 'object') return ln;
            const prevLn = ln.lineId ? prevLineById.get(String(ln.lineId)) : null;
            const copy = { ...ln };
            if (prevLn && 'buyPrice' in prevLn) copy.buyPrice = prevLn.buyPrice;
            else delete copy.buyPrice;
            if (prevLn && 'unitBuyPrice' in prevLn) copy.unitBuyPrice = prevLn.unitBuyPrice;
            else delete copy.unitBuyPrice;
            if (prevLn && 'payableStatus' in prevLn) copy.payableStatus = prevLn.payableStatus;
            else delete copy.payableStatus;
            return copy;
          });
        }
      }
      // ادغام هم‌زمان ایمن بسته‌های سفارش بر اساس id/barcode تا ثبت هم‌زمان دو بسته توسط دو نفر هیچ‌کدام گم نشوند
      if (prevOrd && (Array.isArray(prevOrd.parcels) || Array.isArray(nextOrd?.parcels))) {
        const prevP = Array.isArray(prevOrd.parcels) ? prevOrd.parcels : [];
        const nextP = Array.isArray(nextOrd?.parcels) ? nextOrd.parcels : [];
        const explicitDetach = Number(nextOrd?.detachedAt || 0) > Number(prevOrd?.updatedAt || 0);
        if (!explicitDetach && prevP.length > 0) {
          const byId = new Map();
          const byBc = new Map();
          const normBc = (v) => String(v || '').replace(/\s+/g, '').trim().toUpperCase();
          const pushP = (p) => {
            if (!p || typeof p !== 'object') return;
            const id = String(p.id || '').trim();
            const bc = normBc(p.barcode);
            if (!id && !bc) return;
            const existing = (id && byId.get(id)) || (bc && byBc.get(bc)) || null;
            if (!existing) {
              const copy = {
                ...p,
                lineIds: Array.isArray(p.lineIds) ? [...new Set(p.lineIds.map(String))] : [],
              };
              if (id) byId.set(id, copy);
              if (bc) byBc.set(bc, copy);
              return;
            }
            existing.lineIds = [...new Set([...(existing.lineIds || []), ...(Array.isArray(p.lineIds) ? p.lineIds.map(String) : [])])];
            if (!existing.notified && p.notified) {
              existing.notified = true;
              existing.notifiedAt = p.notifiedAt || existing.notifiedAt;
              existing.notifiedBy = p.notifiedBy || existing.notifiedBy;
            }
            if (!existing.postageCost && p.postageCost) existing.postageCost = p.postageCost;
            if (!existing.supplierId && p.supplierId) existing.supplierId = p.supplierId;
            if (!existing.date && p.date) existing.date = p.date;
          };
          for (const p of prevP) pushP(p);
          for (const p of nextP) pushP(p);
          nextOrd.parcels = [...new Set([...byId.values(), ...byBc.values()])];
          // بازمحاسبه ایمن وضعیت پوشش خطوط بعد از ادغام هم‌زمان (فقط برای مدیر؛ فروشنده از مسیر sync نمی‌تواند وضعیت ارسال را تغییر دهد)
          if (user.role === 'admin' && Array.isArray(nextOrd.lines) && nextOrd.lines.length > 1) {
            const covered = new Set();
            for (const p of nextOrd.parcels) {
              if (!p || !p.barcode) continue;
              for (const lid of Array.isArray(p.lineIds) ? p.lineIds : []) covered.add(String(lid));
            }
            if (covered.size > 0) {
              const allCovered = nextOrd.lines.every((ln) => covered.has(String(ln?.lineId || '')));
              nextOrd.shipStatus = allCovered ? 'shipped' : 'partial';
              if (allCovered) nextOrd.status = 'shipped';
              else if (nextOrd.status !== 'cancelled') nextOrd.status = 'packing';
            }
          }
        }
      }
    }

    for (const [id, prevOrd] of prevById.entries()) {
      const nextOrd = nextById.get(id);
      if (!nextOrd) {
        if (delta || (isSeller && !isOrderVisibleToUser(prevOrd, user))) {
          // در ارسال دلتا یا وقتی فروشنده سفارش دیگری را ندیده است، رکورد بدون تغییر باقی می‌ماند
          nextById.set(id, { ...prevOrd });
        } else {
          // در ارسال کامل، هیچ سفارشی دائماً پاک نمی‌شود؛ در صورت نبودن در payload، بایگانی حفظ می‌شود
          nextById.set(id, { ...prevOrd, archived: true });
        }
      } else if (prevOrd.archived && !nextOrd.archived) {
        const explicitlyRestored = Number(nextOrd.restoredAt || 0) > Number(prevOrd.updatedAt || 0);
        if (!explicitlyRestored) {
          nextOrd.archived = true;
        }
      }
    }
    merged.orders = Array.from(nextById.values());
  }

  // حفظ om[id].del: true در متادیتای سفارش
  const prevOm = prevPublic?.ordersMeta?.om;
  const nextOm = incomingPublic?.ordersMeta?.om;
  if (prevOm && typeof prevOm === 'object' && nextOm && typeof nextOm === 'object') {
    const safeOm = delta ? { ...prevOm, ...nextOm } : { ...nextOm };
    for (const [id, meta] of Object.entries(prevOm)) {
      if (meta && meta.del && !safeOm[id]?.del && !safeOm[id]?.restoredAt) {
        safeOm[id] = { ...(safeOm[id] || {}), del: true, dby: meta.dby || '' };
      }
    }
    merged.ordersMeta = { ...(delta ? prevPublic.ordersMeta : {}), ...incomingPublic.ordersMeta, om: safeOm };
  }

  if (Array.isArray(merged.orders)) {
    allocatePendingOrderCodes(prevPublic, prevOrdersByIdForCodes, merged, assignedOrderCodes);
  }

  // سفارش‌های لینکی و مرسوله‌ها فقط حذف نرم دارند
  for (const key of ['linkOrders', 'parcels']) {
    if (prevPublic[key]) {
      merged[key] = delta
        ? mergeRowsByIdDelta(prevPublic[key], incomingPublic[key])
        : keepMissingRows(prevPublic[key], incomingPublic[key]);
    }
  }
  if (user.role !== 'admin' && Array.isArray(prevPublic.parcels)) {
    merged.parcels = protectLinkedParcelsFromSoftDelete(prevPublic.parcels, merged.parcels, prevPublic.orders);
  }
  // ادغام دایرکتوری تأمین‌کنندگان با اولویت updatedAt (مدیر و حسابدار مجاز به تغییر نام و غیرفعال‌سازی)
  if (isPlainObject(prevPublic.lists) || isPlainObject(incomingPublic.lists)) {
    const prevLists = isPlainObject(prevPublic.lists) ? prevPublic.lists : {};
    const incLists = isPlainObject(incomingPublic.lists) ? incomingPublic.lists : {};
    if (Array.isArray(prevLists.supplierDirectory) || Array.isArray(incLists.supplierDirectory)) {
      const nextDir = mergeSupplierDirectorySecurely(prevLists.supplierDirectory, incLists.supplierDirectory, { canManage: canManageSuppliers });
      const lists = { ...(merged.lists || prevLists), supplierDirectory: nextDir };
      if (nextDir.length > 0) lists.suppliers = deriveActiveSupplierNamesServer(nextDir);
      merged.lists = lists;
    }
  }
  if (user.role !== 'admin') {
    for (const restricted of ['users', 'roles', 'settings', 'workflowSettings']) {
      if (restricted in prevPublic) merged[restricted] = prevPublic[restricted];
      else delete merged[restricted];
    }
    if (prevPublic.templates) merged.templates = keepMissingRows(prevPublic.templates, incomingPublic.templates);
    if (isPlainObject(prevPublic.lists)) {
      const nextDirSaved = merged.lists?.supplierDirectory;
      const lists = { ...incomingPublic.lists };
      for (const [k, v] of Object.entries(prevPublic.lists)) {
        if (k === 'supplierDirectory') continue;
        // تنظیم تأمین‌کنندگان مجاز تطبیق رسید پستی فقط توسط مدیر قابل تغییر است
        if (k === 'matchEligibleSuppliers' || k === 'matchEligibleUpdatedAt') {
          lists[k] = v;
          continue;
        }
        lists[k] = keepMissingRows(v, lists[k]);
      }
      if (Array.isArray(nextDirSaved)) {
        lists.supplierDirectory = nextDirSaved;
        if (nextDirSaved.length > 0) lists.suppliers = deriveActiveSupplierNamesServer(nextDirSaved);
      }
      if (!('matchEligibleSuppliers' in prevPublic.lists)) delete lists.matchEligibleSuppliers;
      if (!('matchEligibleUpdatedAt' in prevPublic.lists)) delete lists.matchEligibleUpdatedAt;
      merged.lists = lists;
    } else if (isPlainObject(merged.lists)) {
      delete merged.lists.matchEligibleSuppliers;
      delete merged.lists.matchEligibleUpdatedAt;
    }
  }

  return merged;
}

function mergePrivatePartSecurely(prevPrivate = {}, rawIncoming = {}, user, { delta = false, customerSyncAck = null } = {}) {
  const roleName = normalizeRoleName(user);
  const setAck = (accepted = [], conflicted = [], rejected = [], { sent = true } = {}) => {
    if (!customerSyncAck || typeof customerSyncAck !== 'object') return;
    const rawId = (v) => (v && typeof v === 'object' ? v.id : v);
    const uniq = (arr) => Array.from(new Set(arr.map(rawId).filter((v) => typeof v === 'string' && v)));
    const confSet = new Set(uniq(conflicted));
    const rejSet = new Set(uniq(rejected));
    const accIds = uniq(accepted).filter((id) => !confSet.has(id) && !rejSet.has(id));
    customerSyncAck.sent = sent;
    customerSyncAck.acceptedIds = accIds;
    customerSyncAck.conflictedIds = Array.from(confSet);
    customerSyncAck.rejectedIds = Array.from(rejSet);
    customerSyncAck.acceptedCount = accIds.length;
    customerSyncAck.conflictedCount = Math.max(confSet.size, conflicted.length);
    customerSyncAck.rejectedCount = Math.max(rejSet.size, rejected.length);
  };
  if (roleName === 'viewer' || roleName === 'guest') {
    if (Array.isArray(rawIncoming?.customers)) setAck([], [], rawIncoming.customers);
    return prevPrivate;
  }

  // کارمند و مسئول بسته‌بندی: برای بسته‌بند، پشتیبانی و کانال ch_support کاملاً بسته است
  if (roleName === 'staff' || roleName === 'packer' || isPackerUser(user)) {
    const isPackerActor = roleName === 'packer' || isPackerUser(user);
    const cleanChat = stripDangerousKeys(isPlainObject(rawIncoming) ? rawIncoming : {});
    const mergedStaffPriv = { ...prevPrivate };
    let handledStaffCustomers = false;
    if (canRole(user, 'teamChat', 'create')) {
      if (isPlainObject(cleanChat.teamChat)) {
        const incTeam = isPackerActor
          ? {
              ...cleanChat.teamChat,
              ...(Array.isArray(cleanChat.teamChat.channels)
                ? { channels: cleanChat.teamChat.channels.filter((ch) => ch && String(ch.id || '').toLowerCase() !== 'ch_support') }
                : {}),
              ...(Array.isArray(cleanChat.teamChat.messages)
                ? { messages: cleanChat.teamChat.messages.filter((m) => m && String(m.channelId || '').toLowerCase() !== 'ch_support') }
                : {}),
            }
          : cleanChat.teamChat;
        mergedStaffPriv.teamChat = mergeChatObjectAppendOnly(prevPrivate.teamChat, incTeam, { forceSender: user.name, forceSenderId: user.uid || '' });
      }
      if (!isPackerActor && isPlainObject(cleanChat.supportChat)) {
        mergedStaffPriv.supportChat = mergeChatObjectAppendOnly(prevPrivate.supportChat, cleanChat.supportChat);
      }
    }
    if (!isPackerActor && roleName === 'staff') {
      // ویرایش مشتری با مجوز customers.edit به‌صورت دلتای مبتنی بر id (غیرمخرب)
      if (canRole(user, 'customers', 'edit') && Array.isArray(cleanChat.customers)) {
        handledStaffCustomers = true;
        const prevCustomers = Array.isArray(prevPrivate.customers) ? prevPrivate.customers : [];
        const screened = screenIncomingCustomers(prevCustomers, cleanChat.customers);
        mergedStaffPriv.customers = mergeRowsByIdDelta(prevCustomers, screened.customers);
        if (screened.conflicts.length) {
          mergedStaffPriv.customerConflicts = appendConflicts(prevPrivate.customerConflicts, screened.conflicts);
        }
        setAck(
          screened.customers.map((r) => r?.id),
          screened.conflicts.map((c) => c?.row?.id),
          []
        );
      }
      // کاربر با مجوز «ثبت تماس» (crm.create): ادغام کلیدبه‌کلید و غیرمخرب crmData و افزودن تماس‌ها
      if (user && user.customRules && canRole(user, 'calls', 'create')) {
        if (Array.isArray(cleanChat.calls)) {
          const prevCalls = Array.isArray(prevPrivate.calls) ? prevPrivate.calls : [];
          const seen = new Set(prevCalls.map((c) => c && c.id));
          const added = cleanChat.calls.filter((c) => c && typeof c === 'object' && c.id && !seen.has(c.id));
          mergedStaffPriv.calls = [...added, ...prevCalls];
        }
        if (isPlainObject(cleanChat.crmData)) {
          const prevCrm = isPlainObject(prevPrivate.crmData) ? prevPrivate.crmData : {};
          const incCrm = cleanChat.crmData;
          const nextCrm = { ...prevCrm };
          const userPermKeys = Array.isArray(user.perms?.keys) ? user.perms.keys : Array.isArray(user.permissions) ? user.permissions : [];
          const canAllOps = userPermKeys.includes('*') || userPermKeys.includes('crm.view_all');
          if (Array.isArray(incCrm.promises)) {
            const prevPromises = Array.isArray(prevCrm.promises) ? prevCrm.promises : [];
            const byId = new Map();
            const extras = [];
            for (const row of prevPromises) {
              if (row && typeof row === 'object' && row.id) byId.set(row.id, row);
              else if (row !== undefined) extras.push(row);
            }
            for (const row of incCrm.promises) {
              if (!row || typeof row !== 'object' || !row.id) continue;
              const existing = byId.get(row.id);
              if (!existing) {
                byId.set(row.id, { ...row, operator: row.operator || row.op || user.name || '' });
              } else if (canAllOps || operatorMatches(existing.operator || existing.op, user.name)) {
                const prevTs = Number(existing.updatedAt || existing.at || 0);
                const incTs = Number(row.updatedAt || row.at || 0);
                if (!prevTs || incTs >= prevTs) {
                  byId.set(row.id, { ...existing, ...row, operator: existing.operator || existing.op || row.operator || '' });
                }
              }
            }
            nextCrm.promises = [...byId.values(), ...extras];
          }
          for (const mapKey of ['om', 'crm', 'cx', 'cd']) {
            if (isPlainObject(incCrm[mapKey])) {
              nextCrm[mapKey] = { ...(isPlainObject(prevCrm[mapKey]) ? prevCrm[mapKey] : {}), ...incCrm[mapKey] };
            }
          }
          if (isPlainObject(incCrm.codes)) {
            const prevCodes = isPlainObject(prevCrm.codes) ? prevCrm.codes : {};
            const incCodes = incCrm.codes;
            nextCrm.codes = {
              ...prevCodes,
              ...incCodes,
              ...(isPlainObject(prevCodes.customers) || isPlainObject(incCodes.customers)
                ? { customers: { ...(isPlainObject(prevCodes.customers) ? prevCodes.customers : {}), ...(isPlainObject(incCodes.customers) ? incCodes.customers : {}) } }
                : {}),
              ...(isPlainObject(prevCodes.orders) || isPlainObject(incCodes.orders)
                ? { orders: { ...(isPlainObject(prevCodes.orders) ? prevCodes.orders : {}), ...(isPlainObject(incCodes.orders) ? incCodes.orders : {}) } }
                : {}),
              nextCustomerCode: Math.max(Number(prevCodes.nextCustomerCode) || 1001, Number(incCodes.nextCustomerCode) || 1001),
              nextOrderCode: Math.max(Number(prevCodes.nextOrderCode) || 1001, Number(incCodes.nextOrderCode) || 1001),
            };
          }
          if (Array.isArray(incCrm.rem)) {
            nextCrm.rem = mergeRowsByIdDelta(Array.isArray(prevCrm.rem) ? prevCrm.rem : [], incCrm.rem);
          }
          if ('pbxCalls' in prevCrm) nextCrm.pbxCalls = prevCrm.pbxCalls;
          else delete nextCrm.pbxCalls;
          mergedStaffPriv.crmData = nextCrm;
        }
      }
    }
    if (!handledStaffCustomers && Array.isArray(cleanChat.customers)) {
      setAck([], [], cleanChat.customers);
    }
    // ادغام کنترل‌شده‌ی بخش‌های حسابداری فقط برای کلیدهایی که کاربر مجوز ریزدانه‌ی آن‌ها را دارد
    if (!isPackerActor && roleName === 'staff' && user?.customRules) {
      const accCheck = checkAccountingSnapshotWritePermission(user, prevPrivate, cleanChat);
      if (accCheck.ok && accCheck.authorizedAccKeys.length > 0) {
        const prevAcc = isPlainObject(prevPrivate.accData) ? prevPrivate.accData : {};
        const nextAcc = { ...prevAcc };
        let touchedAccData = false;
        for (const authKey of accCheck.authorizedAccKeys) {
          if (authKey.startsWith('accData.')) {
            const sub = authKey.slice('accData.'.length);
            if (isPlainObject(cleanChat.accData) && sub in cleanChat.accData) {
              nextAcc[sub] = cleanChat.accData[sub];
              touchedAccData = true;
            }
          } else if (authKey in cleanChat) {
            mergedStaffPriv[authKey] = cleanChat[authKey];
          }
        }
        if (touchedAccData) mergedStaffPriv.accData = nextAcc;
      }
    }
    return mergedStaffPriv;
  }

  const incomingPrivate = keepShape(prevPrivate, rawIncoming);

  // کنترل هویت مشتری: هم در برابر داده سرور و هم ردیف‌های همین payload؛ تعارض‌ها قرنطینه می‌شوند
  // صف تعارض فقط توسط سرور نوشته می‌شود
  if (Array.isArray(prevPrivate.customerConflicts)) incomingPrivate.customerConflicts = prevPrivate.customerConflicts;
  else delete incomingPrivate.customerConflicts;
  let screenedConflictedRows = [];
  if (roleName !== 'accountant' && Array.isArray(incomingPrivate.customers)) {
    const screened = screenIncomingCustomers(prevPrivate.customers || [], incomingPrivate.customers);
    incomingPrivate.customers = screened.customers;
    if (screened.conflicts.length) {
      screenedConflictedRows = screened.conflicts.map((c) => c?.row?.id);
      incomingPrivate.customerConflicts = appendConflicts(prevPrivate.customerConflicts, screened.conflicts);
    }
  }

  // حسابدار اجازه‌ی ویرایش مشتری‌ها، تماس‌ها و crmData را ندارد؛ داده‌های موجود سرور حفظ می‌شوند
  if (roleName === 'accountant') {
    if (Array.isArray(rawIncoming?.customers)) setAck([], [], rawIncoming.customers);
    for (const readOnlyKey of ['customers', 'calls', 'crmData']) {
      if (readOnlyKey in prevPrivate) incomingPrivate[readOnlyKey] = prevPrivate[readOnlyKey];
      else delete incomingPrivate[readOnlyKey];
    }
  } else if (delta) {
    for (const key of ['customers', 'calls']) {
      if (Array.isArray(prevPrivate[key]) && Array.isArray(incomingPrivate[key])) {
        const beforeRows = incomingPrivate[key];
        const rows = key === 'customers' ? dropCustomerRowsWithForeignCode(prevPrivate[key], beforeRows) : beforeRows;
        if (key === 'customers') {
          const keptSet = new Set(rows);
          const dropped = beforeRows.filter((r) => !keptSet.has(r)).map((r) => r?.id);
          setAck(rows.map((r) => r?.id), screenedConflictedRows, dropped);
        }
        incomingPrivate[key] = mergeRowsByIdDelta(prevPrivate[key], rows);
      } else if (key === 'customers' && Array.isArray(incomingPrivate.customers)) {
        setAck(incomingPrivate.customers.map((r) => r?.id), screenedConflictedRows, []);
      }
    }
  } else if (Array.isArray(incomingPrivate.customers)) {
    setAck(incomingPrivate.customers.map((r) => r?.id), screenedConflictedRows, []);
  }

  if (delta && Array.isArray(prevPrivate.expenses) && Array.isArray(incomingPrivate.expenses)) {
    incomingPrivate.expenses = mergeRowsByIdDelta(prevPrivate.expenses, incomingPrivate.expenses);
  } else if (!delta && user.role !== 'admin' && prevPrivate.expenses) {
    incomingPrivate.expenses = keepMissingRows(prevPrivate.expenses, incomingPrivate.expenses);
  }

  const prevAcc = prevPrivate?.accData;
  const nextAcc = incomingPrivate?.accData;
  const merged = { ...incomingPrivate };

  if (roleName === 'accountant') {
    if (isPlainObject(incomingPrivate.teamChat)) {
      merged.teamChat = mergeChatObjectAppendOnly(prevPrivate.teamChat, incomingPrivate.teamChat, { forceSender: user.name, forceSenderId: user.uid || '' });
    }
    if (isPlainObject(incomingPrivate.supportChat)) {
      merged.supportChat = mergeChatObjectAppendOnly(prevPrivate.supportChat, incomingPrivate.supportChat);
    }
  } else if (roleName === 'admin' && isPlainObject(incomingPrivate.teamChat)) {
    merged.teamChat = mergeChatObjectAppendOnly(prevPrivate.teamChat, incomingPrivate.teamChat, { forceSender: user.name, forceSenderId: user.uid || '' });
  } else if (isPlainObject(prevPrivate?.crmData) && isPlainObject(merged?.crmData)) {
    const prevPromises = Array.isArray(prevPrivate.crmData.promises) ? prevPrivate.crmData.promises : null;
    const nextPromises = Array.isArray(merged.crmData.promises) ? merged.crmData.promises : null;
    if (prevPromises && nextPromises) {
      merged.crmData = {
        ...merged.crmData,
        promises: delta ? mergeRowsByIdDelta(prevPromises, nextPromises) : keepMissingRows(prevPromises, nextPromises),
      };
    } else if (prevPromises && merged.crmData.promises === undefined) {
      merged.crmData = { ...merged.crmData, promises: prevPromises };
    }
  }

  // Append-only activity log enforcement
  const prevLog = Array.isArray(prevPrivate?.auditLog) ? prevPrivate.auditLog : [];
  const nextLog = Array.isArray(incomingPrivate?.auditLog) ? incomingPrivate.auditLog : [];
  if (prevLog.length || nextLog.length) {
    const seenLogIds = new Set(prevLog.map((e) => e?.id).filter(Boolean));
    const newLogs = nextLog.filter((e) => e && e.id && !seenLogIds.has(e.id));
    merged.auditLog = [...newLogs, ...prevLog].slice(0, 1000);
  }

  if (nextAcc && typeof nextAcc === 'object') {
    const safeAcc = { ...nextAcc };

    const accV6ArrayKeys = [
      'platformConfigs',
      'platformSales',
      'settlements',
      'cashTxns',
      'supplierDeliveries',
      'supplierPurchases',
      'supplierDispatches',
      'supplierCharges',
      'supplierPostagePayables',
      'discountBatches',
      'reminders',
      'delegations',
      'productCatalog',
    ];
    if (prevAcc && typeof prevAcc === 'object') {
      for (const k of accV6ArrayKeys) {
        if (delta && Array.isArray(prevAcc[k]) && Array.isArray(safeAcc[k])) {
          safeAcc[k] = mergeRowsByIdDelta(prevAcc[k], safeAcc[k]);
        } else if (safeAcc[k] === undefined && Array.isArray(prevAcc[k])) {
          safeAcc[k] = prevAcc[k];
        } else if (user.role !== 'admin' && Array.isArray(prevAcc[k]) && Array.isArray(safeAcc[k])) {
          safeAcc[k] = keepMissingRows(prevAcc[k], safeAcc[k]);
        }
      }
      if (safeAcc.schemaVersion === undefined && prevAcc.schemaVersion !== undefined) {
        safeAcc.schemaVersion = prevAcc.schemaVersion;
      }
      // فقط مدیر کل مجاز به تغییر آستانه‌ها و فعال/غیرفعال‌سازی قوانین نظارت حسابداری است
      if (user.role !== 'admin') {
        const prevAuditCfg = prevAcc.auditSettings && typeof prevAcc.auditSettings === 'object' ? prevAcc.auditSettings : null;
        const nextAuditCfg = safeAcc.auditSettings && typeof safeAcc.auditSettings === 'object' ? safeAcc.auditSettings : null;
        if (prevAuditCfg || nextAuditCfg) {
          const safeDismissed = nextAuditCfg?.dismissed && typeof nextAuditCfg.dismissed === 'object' && !Array.isArray(nextAuditCfg.dismissed)
            ? nextAuditCfg.dismissed
            : (prevAuditCfg?.dismissed && typeof prevAuditCfg.dismissed === 'object' ? prevAuditCfg.dismissed : {});
          const mergedCfg = { dismissed: safeDismissed };
          if (prevAuditCfg?.thresholds !== undefined) mergedCfg.thresholds = prevAuditCfg.thresholds;
          if (prevAuditCfg?.enabledRules !== undefined) mergedCfg.enabledRules = prevAuditCfg.enabledRules;
          safeAcc.auditSettings = mergedCfg;
        }
      }
    }

    // Append-only accounting audit log enforcement
    const prevAudit = Array.isArray(prevAcc?.audit) ? prevAcc.audit : [];
    const nextAudit = Array.isArray(nextAcc?.audit) ? nextAcc.audit : [];
    const seenIds = new Set(prevAudit.map((e) => e?.id).filter(Boolean));
    const appended = nextAudit.filter((e) => e && e.id && !seenIds.has(e.id));
    safeAcc.audit = [...appended, ...prevAudit].slice(0, 5000);

    // Non-admin users (including accountant) cannot unlock an already-closed accounting period.
    if (user.role !== 'admin' && prevAcc?.periods && typeof prevAcc.periods === 'object') {
      const nextPeriods = { ...(nextAcc.periods || {}) };
      for (const [ym, meta] of Object.entries(prevAcc.periods)) {
        if (meta && meta.closedAt && !nextPeriods[ym]?.closedAt) {
          nextPeriods[ym] = meta;
        }
      }
      safeAcc.periods = nextPeriods;
    }

    merged.accData = safeAcc;
  }

  return merged;
}

const rawAllowedOrigins = (
  process.env.ALLOWED_ORIGINS ||
  'https://appassets.androidplatform.net,https://sadeghmosavifard76-byte.github.io,https://emperor-leather.weblines.ir'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (rawAllowedOrigins.includes('*')) {
  console.warn('SECURITY WARNING: Wildcard "*" in ALLOWED_ORIGINS is ignored for authenticated API safety.');
}
const ALLOWED_ORIGINS = new Set(rawAllowedOrigins.filter((o) => o !== '*'));

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
});

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64').toString('utf8');
}

const revokedTokens = new Map();
const MAX_REVOKED_TOKENS = 10_000;

function revokeTokenJti(jti, expSec) {
  if (!jti || typeof jti !== 'string') return;
  const nowSec = Math.floor(Date.now() / 1000);
  revokedTokens.set(jti, Number(expSec) || nowSec + TOKEN_TTL_SECONDS);
  if (revokedTokens.size > MAX_REVOKED_TOKENS) {
    for (const [k, exp] of revokedTokens.entries()) {
      if (exp <= nowSec) revokedTokens.delete(k);
    }
    while (revokedTokens.size > MAX_REVOKED_TOKENS) {
      const oldest = revokedTokens.keys().next().value;
      if (!oldest) break;
      revokedTokens.delete(oldest);
    }
  }
}

function isTokenRevoked(jti) {
  if (!jti || !revokedTokens.has(jti)) return false;
  const exp = revokedTokens.get(jti);
  if (exp <= Math.floor(Date.now() / 1000)) {
    revokedTokens.delete(jti);
    return false;
  }
  return true;
}

function signToken(payload) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const jti = crypto.randomBytes(12).toString('hex');
  const body = base64UrlEncode(
    JSON.stringify({ ...payload, jti, iat: now, exp: now + TOKEN_TTL_SECONDS })
  );
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsedHeader = safeJsonParse(base64UrlDecode(header));
    if (!isPlainObject(parsedHeader) || parsedHeader.alg !== 'HS256' || parsedHeader.typ !== 'JWT') {
      return null;
    }
    const data = safeJsonParse(base64UrlDecode(body));
    if (!isPlainObject(data) || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

let dbCache = { mtimeMs: -1, size: -1, data: null };
const syncResponseCache = new Map();
const SYNC_CACHE_MAX_ENTRIES = 24;

function invalidateSyncCache() {
  syncResponseCache.clear();
}

function readDb() {
  if (!fs.existsSync(DB_FILE)) {
    dbCache = { mtimeMs: -1, size: -1, data: null };
    return { publicPart: {}, privatePart: {}, rev: 1, updatedAt: Date.now() };
  }
  try {
    const st = fs.statSync(DB_FILE);
    if (dbCache.data && dbCache.mtimeMs === st.mtimeMs && dbCache.size === st.size) {
      return dbCache.data;
    }
    const parsed = safeJsonParse(fs.readFileSync(DB_FILE, 'utf8'));
    if (isPlainObject(parsed)) {
      dbCache = { mtimeMs: st.mtimeMs, size: st.size, data: parsed };
      invalidateSyncCache();
      return parsed;
    }
  } catch (err) {
    console.error('DB read failed:', err.message);
  }
  dbCache = { mtimeMs: -1, size: -1, data: null };
  invalidateSyncCache();
  // هرگز فایل خراب را خالی فرض نکن؛ وگرنه ذخیره بعدی همه چیز را پاک می‌کند
  throw Object.assign(new Error('فایل اطلاعات سرور خوانده نشد. از پشتیبان بازیابی کنید.'), { status: 503, expose: true });
}

function collectAccountsBackupFiles() {
  const out = {};
  try {
    if (!fs.existsSync(ACCOUNTS_DIR)) return out;
    for (const name of fs.readdirSync(ACCOUNTS_DIR)) {
      if (!SAFE_ACCOUNT_FILENAME_RE.test(name)) continue;
      if (name.includes('.tmp.') || name.includes('.corrupt.')) continue;
      const full = resolveSafePath(ACCOUNTS_DIR, name);
      if (!full) continue;
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > 16 * 1024 * 1024) continue;
        out[name] = fs.readFileSync(full, 'utf8');
      } catch {
        // skip unreadable account file
      }
    }
  } catch {
    // ignore missing dir
  }
  return out;
}

function computeDbContentHash(db, accountsFiles = null) {
  const acctCore = {};
  if (accountsFiles && typeof accountsFiles === 'object') {
    for (const k of ['users.json', 'sessions.json', 'invites.json']) {
      if (typeof accountsFiles[k] === 'string') acctCore[k] = accountsFiles[k];
    }
  }
  const canonical = {
    rev: Number(db?.rev) || 1,
    publicPart: db?.publicPart || {},
    privatePart: db?.privatePart || {},
    ...(Object.keys(acctCore).length ? { acctCore } : {}),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function readBackupContentHash(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = safeJsonParse(raw);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.contentHash === 'string' && parsed.contentHash.length === 64) {
        return parsed.contentHash;
      }
      if (parsed.db && typeof parsed.db === 'object') {
        return computeDbContentHash(parsed.db);
      }
      return computeDbContentHash(parsed);
    }
  } catch {
    // ignore corrupt or unreadable backup
  }
  return '';
}

function encryptBackupPayload(plainJsonString, secret, contentHash) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(secret), salt, 32, SCRYPT_PARAMS);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJsonString, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    format: 'emperor-enc-backup-v1',
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    createdAt: Date.now(),
    contentHash,
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('base64'),
  });
}

function decryptBackupPayload(rawEncJson, secret) {
  const pkg = typeof rawEncJson === 'string' ? safeJsonParse(rawEncJson) : rawEncJson;
  if (
    !isPlainObject(pkg) ||
    pkg.format !== 'emperor-enc-backup-v1' ||
    pkg.alg !== 'aes-256-gcm' ||
    typeof pkg.salt !== 'string' ||
    typeof pkg.iv !== 'string' ||
    typeof pkg.tag !== 'string' ||
    typeof pkg.ciphertext !== 'string'
  ) {
    throw Object.assign(new Error('فرمت فایل پشتیبان رمزنگاری‌شده نامعتبر است.'), { status: 400, expose: true });
  }
  const pass = String(secret || '').trim();
  if (!pass) {
    throw Object.assign(new Error('گذرواژه رمزگشایی وارد نشده است.'), { status: 400, expose: true });
  }
  try {
    const key = crypto.scryptSync(pass, Buffer.from(pkg.salt, 'hex'), 32, SCRYPT_PARAMS);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(pkg.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(pkg.tag, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(pkg.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = safeJsonParse(plain);
    if (!isPlainObject(parsed)) {
      throw new Error('invalid json');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('گذرواژه نادرست است یا فایل پشتیبان دستکاری شده است.'), { status: 400, expose: true });
  }
}

function listBackupFilesMeta(prefix = '') {
  try {
    return fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => SAFE_BACKUP_FILENAME_RE.test(f) && (!prefix || f.startsWith(prefix)))
      .map((name) => {
        const full = resolveSafeBackupPath(name);
        if (!full) return null;
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) return null;
          return { name, full, mtimeMs: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

/**
 * پاک‌سازی دوره‌ای و ایمن پشتیبان‌های قدیمی سرور (سقف ۳۰ روز و حداکثر فایل مجاز + فایل‌های موقت سرگردان)
 * همواره دست‌کم ۱ نسخه پشتیبان اخیر را حفظ می‌کند تا سرور هیچ‌گاه بدون پشتیبان نماند.
 */
function cleanupServerBackups({
  retentionDays = BACKUP_RETENTION_DAYS,
  maxFiles = BACKUP_MAX_FILES,
  now = Date.now(),
} = {}) {
  const safeDays = Math.max(1, Number(retentionDays) || BACKUP_RETENTION_DAYS);
  const safeMax = Math.max(1, Number(maxFiles) || BACKUP_MAX_FILES);
  const cutoff = now - safeDays * 86_400_000;
  const all = listBackupFilesMeta();

  const removedFiles = [];
  let freedBytes = 0;

  for (let i = 0; i < all.length; i += 1) {
    // همیشه جدیدترین پشتیبان را حفظ کن
    if (i === 0) continue;
    const item = all[i];
    const expired = item.mtimeMs < cutoff;
    const overCap = i >= safeMax;
    if (expired || overCap) {
      try {
        fs.unlinkSync(item.full);
        removedFiles.push(item.name);
        freedBytes += item.size;
      } catch {
        // ignore race conditions
      }
    }
  }

  // حذف ایمن فایل‌های موقت نیمه‌کاره (*.tmp.*) قدیمی‌تر از ۱ ساعت
  let staleTmpRemoved = 0;
  for (const dir of [DATA_DIR, BACKUPS_DIR]) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.includes('.tmp.')) continue;
        const full = resolveSafePath(dir, name);
        if (!full) continue;
        try {
          const st = fs.statSync(full);
          if (st.isFile() && now - st.mtimeMs >= STALE_TMP_MAX_AGE_MS) {
            fs.unlinkSync(full);
            staleTmpRemoved += 1;
            freedBytes += st.size;
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    retentionDays: safeDays,
    maxFiles: safeMax,
    removedCount: removedFiles.length,
    removedFiles,
    keptCount: Math.max(0, all.length - removedFiles.length),
    staleTmpRemoved,
    freedBytes,
  };
}

/** پیش از اولین تغییر هر روز یک نسخه خودکار نگه می‌دارد (با حذف تکراری، رمزنگاری اختیاری و سقف ۳۰ روز) */
function dailyAutoBackup() {
  if (!fs.existsSync(DB_FILE)) return;
  const ext = BACKUP_ENCRYPTION_KEY ? '.json.enc' : '.json';
  const fileName = `auto_${new Date().toISOString().slice(0, 10)}${ext}`;
  const target = resolveSafeBackupPath(fileName);
  if (!target || fs.existsSync(target)) return;

  try {
    const db = safeJsonParse(fs.readFileSync(DB_FILE, 'utf8'));
    const accountsFiles = collectAccountsBackupFiles();
    const currentHash = computeDbContentHash(db, accountsFiles);
    const latestAuto = listBackupFilesMeta('auto_')[0];
    if (currentHash && latestAuto && readBackupContentHash(latestAuto.full) === currentHash) {
      cleanupServerBackups();
      return;
    }
    const bundle = JSON.stringify({ createdAt: Date.now(), createdBy: 'auto', contentHash: currentHash, db, accountsFiles });
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    if (BACKUP_ENCRYPTION_KEY) {
      const enc = encryptBackupPayload(bundle, BACKUP_ENCRYPTION_KEY, currentHash);
      fs.writeFileSync(tmp, enc, { encoding: 'utf8', mode: 0o600 });
    } else {
      fs.writeFileSync(tmp, bundle, { encoding: 'utf8', mode: 0o600 });
    }
    fs.renameSync(tmp, target);
    cleanupServerBackups();
  } catch {
    // never block writeDbAtomic on auto backup failure
  }
}

function writeDbAtomic(nextData) {
  dailyAutoBackup();
  const tmpFile = `${DB_FILE}.tmp.${process.pid}.${Date.now()}`;
  const serialized = JSON.stringify(nextData);
  fs.writeFileSync(tmpFile, serialized, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DB_FILE);
  try {
    const st = fs.statSync(DB_FILE);
    dbCache = { mtimeMs: st.mtimeMs, size: st.size, data: nextData };
  } catch {
    dbCache = { mtimeMs: -1, size: -1, data: null };
  }
  invalidateSyncCache();
}

function readJsonBody(req, limit = MAX_BODY_BYTES, { requireJsonContentType = true } = {}) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks = [];
    const finishResolve = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        finishReject(Object.assign(new Error('حجم درخواست بیش از حد مجاز است.'), { status: 413 }));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      let raw = Buffer.concat(chunks);
      if (raw.length > 0 && requireJsonContentType && req.method !== 'GET' && req.method !== 'HEAD') {
        const ctype = String(req.headers['content-type'] || '').toLowerCase();
        if (!ctype.includes('json')) {
          finishReject(Object.assign(new Error('نوع محتوای درخواست باید application/json باشد.'), { status: 415 }));
          return;
        }
      }
      if (String(req.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
        try {
          raw = zlib.gunzipSync(raw, { maxOutputLength: limit });
        } catch (e) {
          const tooBig = e && e.code === 'ERR_BUFFER_TOO_LARGE';
          finishReject(Object.assign(new Error(tooBig ? 'حجم درخواست بیش از حد مجاز است.' : 'فشرده‌سازی نامعتبر است.'), { status: tooBig ? 413 : 400 }));
          return;
        }
      }
      const text = raw.toString('utf8').trim();
      if (!text) {
        finishResolve({});
        return;
      }
      try {
        const parsed = safeJsonParse(text);
        if (!parsed || typeof parsed !== 'object') throw new Error('bad');
        finishResolve(parsed);
      } catch {
        finishReject(Object.assign(new Error('ساختار JSON نامعتبر است.'), { status: 400 }));
      }
    });
    req.on('aborted', () => {
      finishReject(Object.assign(new Error('ارتباط کلاینت قطع شد.'), { status: 499, code: 'client_aborted', silent: true }));
    });
    req.on('error', (err) => {
      const code = String(err?.code || '');
      const msg = String(err?.message || '').toLowerCase();
      if (code === 'ECONNRESET' || msg.includes('aborted')) {
        finishReject(Object.assign(new Error('ارتباط کلاینت قطع شد.'), { status: 499, code: code || 'client_aborted', silent: true }));
        return;
      }
      finishReject(err);
    });
  });
}

function setCommonHeaders(req, res) {
  const origin = req.headers.origin;
  const isAllowedCrossOrigin = Boolean(origin && ALLOWED_ORIGINS.has(origin));
  if (isAllowedCrossOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Content-Encoding, Authorization, X-Requested-With, X-Emperor-Client');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', isAllowedCrossOrigin ? 'cross-origin' : 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(req, res, status, payload, { cacheKey = '' } = {}) {
  setCommonHeaders(req, res);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  };
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const acceptsBr = /\bbr\b/.test(acceptEnc);
  const acceptsGzip = /\bgzip\b/.test(acceptEnc);

  if (cacheKey && status === 200) {
    const cached = syncResponseCache.get(cacheKey);
    if (cached) {
      if (acceptsBr && cached.br) {
        headers['Content-Encoding'] = 'br';
        headers.Vary = 'Accept-Encoding';
        res.writeHead(status, headers);
        res.end(cached.br);
        return;
      }
      if (acceptsGzip && cached.gzip) {
        headers['Content-Encoding'] = 'gzip';
        headers.Vary = 'Accept-Encoding';
        res.writeHead(status, headers);
        res.end(cached.gzip);
        return;
      }
      if ((!acceptsGzip || !cached.gzip) && (!acceptsBr || !cached.br)) {
        res.writeHead(status, headers);
        res.end(cached.raw);
        return;
      }
    }
  }

  const rawBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  let gzipBuf = null;
  let brBuf = null;
  if (rawBuf.length > 2048) {
    if (acceptsBr || cacheKey) {
      try {
        brBuf = zlib.brotliCompressSync(rawBuf, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
        });
      } catch { brBuf = null; }
    }
    if (acceptsGzip || cacheKey) {
      gzipBuf = zlib.gzipSync(rawBuf, { level: 1 });
    }
  }

  if (cacheKey && status === 200) {
    if (syncResponseCache.size >= SYNC_CACHE_MAX_ENTRIES) {
      const oldestKey = syncResponseCache.keys().next().value;
      if (oldestKey !== undefined) syncResponseCache.delete(oldestKey);
    }
    syncResponseCache.set(cacheKey, { raw: rawBuf, gzip: gzipBuf, br: brBuf });
  }

  if (acceptsBr && brBuf) {
    headers['Content-Encoding'] = 'br';
    headers.Vary = 'Accept-Encoding';
    res.writeHead(status, headers);
    res.end(brBuf);
    return;
  }

  if (acceptsGzip && gzipBuf) {
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
    res.writeHead(status, headers);
    res.end(gzipBuf);
    return;
  }

  res.writeHead(status, headers);
  res.end(rawBuf);
}

// اثر انگشت رمز: با تغییر رمز، ورودهای قبلی همان نقش باطل می‌شوند
function passwordVersion(role) {
  const cred = ROLE_CREDENTIALS[role];
  return cred
    ? crypto.createHmac('sha256', JWT_SECRET).update(`pv:${role}:${cred.fingerprintSource}`).digest('hex').slice(0, 16)
    : '';
}

const envLastSeen = new Map();
function authenticate(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const user = verifyToken(auth.slice(7).trim());
  if (!user) return null;
  if (user.jti && isTokenRevoked(user.jti)) return null;
  if (user.sid) {
    // حساب مستقل: نشست و وضعیت کاربر در سرور بررسی می‌شود؛ نقش همیشه از ذخیره‌گاه می‌آید، نه از توکن
    const u = accounts.validateSession(String(user.sid), String(user.uid || ''));
    if (!u) return null;
    accounts.touchSession(String(user.sid));
    return {
      email: u.email, role: u.role, hasPrivateAccess: u.role === 'accountant',
      uid: u.id, sid: String(user.sid), name: u.name, jti: user.jti, exp: user.exp,
      perms: Array.isArray(u.permissions) ? { keys: u.permissions, sections: u.sections || [], roleKey: u.roleKey || '' } : null,
      customRules: u.role !== 'admin' && Array.isArray(u.permissions) ? deriveCustomRules({ keys: u.permissions }) : null,
    };
  }
  if (!user.pv || user.pv !== passwordVersion(user.role)) return null;
  envLastSeen.set(user.role, Date.now());
  return user.name ? user : { ...user, name: ENV_ROLE_NAMES[user.role] || '' };
}

function issueAccountLogin(req, u) {
  const session = accounts.createSession(u.id, { ip: clientIp(req), ua: req.headers['user-agent'] || '' });
  if (!session) return null;
  const user = {
    email: u.email, role: u.role, hasPrivateAccess: u.role === 'accountant',
    uid: u.id, name: u.name, mustChangePassword: Boolean(u.mustChangePassword),
    permissions: Array.isArray(u.permissions) ? u.permissions : null,
    sections: Array.isArray(u.sections) ? u.sections : null,
    roleKey: u.roleKey || '',
  };
  const accessToken = signToken({ email: u.email, uid: u.id, sid: session.id });
  return { accessToken, expiresIn: TOKEN_TTL_SECONDS, user };
}

function isAllowedMutationOrigin(req) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function cleanStr(val, max = 200) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}


// ---------- دریافت خودکار تماس‌ها از تلفنچی (CDR Webhook) ----------
const CDR_WEBHOOK_SECRET = (process.env.CDR_WEBHOOK_SECRET || '').trim();
const CDR_INBOX_FILE = path.join(RAW_DATA_DIR, 'cdr-inbox.json');

function gregorianToJalaliParts(gy, gm, gd) {
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 + 365 * gy + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return [jy, jm, jd];
}

function tehranDateTimeFromEpoch(epochSec) {
  const d = new Date((epochSec + 3.5 * 3600) * 1000);
  const [jy, jm, jd] = gregorianToJalaliParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  const p2 = (n) => String(n).padStart(2, '0');
  return {
    date: `${jy}/${p2(jm)}/${p2(jd)}`,
    time: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`,
  };
}

function cdrPhoneDigits(v) {
  return String(v ?? '').replace(/[^0-9]/g, '');
}

/** جهت تماس: از فیلد نوع، و اگر نبود از روی «داخلی کوتاه → شماره‌ی بلند» تشخیص می‌دهد */
function cdrIsOutbound(d) {
  const t = String(d.type || d.direction || d.call_type || d.calltype || d.call_direction || '').toLowerCase();
  if (t.startsWith('out') || t === 'o' || t === 'dialout') return true;
  if (t.startsWith('in') || t === 'i') return false;
  const src = cdrPhoneDigits(d.src || d.call_source);
  const dst = cdrPhoneDigits(d.dst || d.dest || d.call_dest);
  return src.length > 0 && src.length <= 6 && dst.length >= 8;
}

function cdrToPbxCall(payload) {
  const d = payload?.data && typeof payload.data === 'object' ? payload.data : payload || {};
  // فقط رویداد پایان تماس (hangup) تماس ثبت می‌کند؛ رویداد ringing فقط زنگ خوردن است
  const ev = String(d.event || '').toLowerCase();
  if (ev && ev !== 'hangup') return null;
  const callId = String(d.unique_id || d.call_id || d.cuid || d.uniqueid || '').slice(0, 64);
  if (!callId) return null;
  const outbound = cdrIsOutbound(d);
  const status = String(d.disposition || d.status || '').toUpperCase();
  const dur = Math.max(0, Math.round(Number(d.duration ?? 0) || 0));
  const wait = Math.max(0, Math.round(Number(d.wait ?? d.time_wait ?? 0) || 0));
  const bill = d.billsec ?? d.time_talk;
  const talk = Math.max(0, Math.round(Number(bill ?? 0) || 0));
  const answered = status === 'ANSWERED' || (!status && talk > 0);
  const did = cdrPhoneDigits(d.did || d.trunk_number || '');
  const stripDid = (raw) => {
    const x = cdrPhoneDigits(raw);
    if (did && x.startsWith(did) && x.length > did.length) return x.slice(did.length);
    if (did && x === did) return '';
    return x;
  };
  const cust = outbound ? cdrPhoneDigits(d.dst || d.dest || d.call_dest) : cdrPhoneDigits(d.src || d.call_source);
  if (!cust) return null;
  const own = outbound ? cdrPhoneDigits(d.src || d.call_source) : stripDid(d.dst || d.dest || d.call_dest);
  const local = cust.startsWith('98') ? `0${cust.slice(2)}` : cust.startsWith('0') ? cust : `0${cust}`;
  const intl = cust.startsWith('98') ? cust : `98${cust.replace(/^0+/, '')}`;
  let epoch = Number(String(d.cuid || callId).split('.')[0]);
  if (!(epoch > 1_000_000_000 && epoch < 4_000_000_000)) epoch = Math.floor(Date.now() / 1000);
  const { date, time } = tehranDateTimeFromEpoch(epoch);
  return {
    id: callId,
    phone: intl,
    date,
    time,
    direction: outbound ? 'outbound' : 'inbound',
    durationSec: answered ? talk || Math.max(0, dur - wait) : 0,
    missed: !answered,
    extName: own,
    extPhone: own,
    via: 'telefonchy',
    legacy: [callId, own, local, outbound ? 'o' : 'i', answered ? 'a' : status === 'BUSY' ? 'b' : 'm', wait, talk, date, time],
  };
}

function resolveCdrOperator(ownNumber) {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(TELEFONCHY_CFG_FILE, 'utf8')) || {};
  } catch {
    cfg = {};
  }
  const map = cfg.operators && typeof cfg.operators === 'object' ? cfg.operators : {};
  const last10 = (v) => cdrPhoneDigits(v).slice(-10);
  for (const [k, v] of Object.entries(map)) {
    if (last10(k) && last10(k) === last10(ownNumber)) return String(v).slice(0, 60);
  }
  return String(cfg.defaultOperator || 'منصوری').slice(0, 60);
}

function ingestCdrCall(call) {
  const opName = resolveCdrOperator(call.extPhone);
  call.op = opName;
  call.operator = opName;
  const db = readDb();
  const priv = db.privatePart || {};
  const crmData = priv.crmData && typeof priv.crmData === 'object' ? priv.crmData : {};
  const list = Array.isArray(crmData.pbxCalls) ? crmData.pbxCalls : [];
  if (list.some((c) => c && c.id === call.id)) return 'duplicate';
  writeDbAtomic({
    ...db,
    privatePart: { ...priv, crmData: { ...crmData, pbxCalls: [...list, call] } },
    rev: (db.rev || 1) + 1,
    updatedAt: Date.now(),
  });
  return 'stored';
}

function pushCdrInbox(entry) {
  try {
    let arr = [];
    try {
      arr = JSON.parse(fs.readFileSync(CDR_INBOX_FILE, 'utf8'));
    } catch {
      arr = [];
    }
    arr.unshift(entry);
    fs.writeFileSync(CDR_INBOX_FILE, JSON.stringify(arr.slice(0, 50)));
  } catch {
    /* بدون خطا برای وبهوک */
  }
}


// ---------- تماس زنده (Live Calls): زنگ خوردن تلفنچی، استعلام مشتری و ثبت سریع گزارش ----------
// جریان کار: وبهوک تلفنچی (ringing/answer/hangup) → فهرست تماس‌های زنده → Long-Poll برای وب و اپ اندروید
// پنجره‌ی شناور اندروید و بنر داخل برنامه هر دو از همین رابط‌ها می‌خوانند.
const LIVE_REPORTS_FILE = path.join(RAW_DATA_DIR, 'live-reports.json');
const LIVE_CALL_LOG_FILE = path.join(RAW_DATA_DIR, 'live-call-log.json');
const LIVE_MAX_EVENTS = 200;
const LIVE_CALL_TTL_MS = 10 * 60 * 1000;
let liveSeq = 0;
const liveEvents = []; // {seq, at, type, call}
const liveCalls = new Map(); // id -> call
const liveWaiters = new Set(); // { res, after, timer }

function liveNormalizePhone(raw) {
  const d = cdrPhoneDigits(raw);
  if (!d) return '';
  if (d.startsWith('98') && d.length >= 12) return d;
  return `98${d.replace(/^0+/, '')}`;
}

function liveLocalPhone(intl) {
  return intl.startsWith('98') ? `0${intl.slice(2)}` : intl;
}

function livePublicCall(c) {
  return {
    id: c.id,
    phone: c.phone,
    localPhone: liveLocalPhone(c.phone),
    direction: c.direction,
    state: c.state,
    ext: c.ext || '',
    operator: c.operator || '',
    startedAt: c.startedAt,
    updatedAt: c.updatedAt,
    answeredAt: c.answeredAt || 0,
    endedAt: c.endedAt || 0,
    durationSec: c.durationSec || 0,
  };
}

function liveFlushWaiters() {
  for (const w of Array.from(liveWaiters)) {
    const items = liveEvents.filter((e) => e.seq > w.after);
    if (!items.length) continue;
    liveWaiters.delete(w);
    clearTimeout(w.timer);
    w.respond(items);
  }
}

function livePublish(type, call) {
  liveSeq += 1;
  liveEvents.push({ seq: liveSeq, at: Date.now(), type, call: livePublicCall(call) });
  while (liveEvents.length > LIVE_MAX_EVENTS) liveEvents.shift();
  if (type === 'ended') liveLogEndedCall(call);
  liveFlushWaiters();
}

/** رویداد پیام چت (فقط پیش‌نمایش کوتاه؛ فیلتر هر کاربر هنگام تحویل انجام می‌شود) */
function livePublishChat(msg) {
  liveSeq += 1;
  liveEvents.push({
    seq: liveSeq,
    at: Date.now(),
    type: 'chat',
    chat: {
      id: String(msg.id || '').slice(0, 64),
      from: String(msg.sender || '').slice(0, 80),
      dmTo: String(msg.peer || '').slice(0, 80),
      channelId: String(msg.channelId || '').slice(0, 64),
      preview: String(msg.body || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    },
  });
  while (liveEvents.length > LIVE_MAX_EVENTS) liveEvents.shift();
  liveFlushWaiters();
}

/** رویداد گردش‌کار سفارش (فیلتر نقش، مالکیت و حذف اطلاعات محرمانه در زمان تحویل انجام می‌شود) */
function livePublishWorkflow(wfEvent) {
  liveSeq += 1;
  liveEvents.push({
    seq: liveSeq,
    at: Date.now(),
    type: 'workflow',
    workflow: {
      id: String(wfEvent.id || `wfl_${Date.now()}`),
      kind: String(wfEvent.kind || 'transition').slice(0, 40),
      orderId: String(wfEvent.orderId || '').slice(0, 80),
      oc: String(wfEvent.oc || '').slice(0, 40),
      stage: String(wfEvent.stage || '').slice(0, 40),
      stageLabel: String(wfEvent.stageLabel || '').slice(0, 60),
      seller: String(wfEvent.seller || '').slice(0, 80),
      sellerUserId: String(wfEvent.sellerUserId || '').slice(0, 80),
      broadcast: Boolean(wfEvent.broadcast),
      product: String(wfEvent.product || '').slice(0, 120),
      reason: String(wfEvent.reason || '').slice(0, 120),
      actor: String(wfEvent.actor || '').slice(0, 80),
      actorId: String(wfEvent.actorId || '').slice(0, 80),
      roles: Array.isArray(wfEvent.roles) ? wfEvent.roles : null,
      preview: String(wfEvent.preview || '').slice(0, 120),
    },
  });
  while (liveEvents.length > LIVE_MAX_EVENTS) liveEvents.shift();
  liveFlushWaiters();
}

// ───── آمادست: ارسال سفارش و دریافت کد رهگیری ─────
const getOrders = (db) => (Array.isArray(db?.publicPart?.orders) ? db.publicPart.orders : []);
// توکن فقط از env (AMADAST_TOKEN)؛ هرگز به کلاینت/لاگ نمی‌رود.
function amadastConfig() {
  return {
    token: String(process.env.AMADAST_TOKEN || ''),
    storeId: Number(process.env.AMADAST_STORE_ID || 0) || 0,
    senderName: String(process.env.AMADAST_SENDER_NAME || '').trim(),
    senderMobile: normalizeMobile(process.env.AMADAST_SENDER_MOBILE || ''),
  };
}
function amadastClient() {
  return createAmadastClient({ token: amadastConfig().token });
}
let amadastCitiesCache = { at: 0, list: [] };
async function amadastCities(client) {
  if (amadastCitiesCache.list.length && Date.now() - amadastCitiesCache.at < 6 * 3600_000) return amadastCitiesCache.list;
  const r = await client.listCities();
  if (r?.ok && Array.isArray(r.data)) amadastCitiesCache = { at: Date.now(), list: r.data };
  return amadastCitiesCache.list;
}
function amadastIsConfigured() {
  const c = amadastConfig();
  return Boolean(c.token && c.senderName && c.senderMobile);
}
function amadastPublicState(order) {
  const a = order?.amadast;
  if (!a) return null;
  return {
    id: a.id ?? null, sentAt: a.sentAt || null, status: a.status || '',
    errors: Array.isArray(a.errors) ? a.errors.slice(0, 8) : [],
    amadastTrackingCode: a.amadastTrackingCode || '', courierTrackingCode: a.courierTrackingCode || '',
    courierTitle: a.courierTitle || '', trackedAt: a.trackedAt || null,
  };
}
function saveAmadastOnOrder(orderId, mutate, actorEmail) {
  const prev = readDb();
  const orders = [...getOrders(prev)];
  const idx = orders.findIndex((o) => o && String(o.id) === String(orderId));
  if (idx < 0) return null;
  const o = { ...orders[idx] };
  mutate(o);
  o.updatedAt = Date.now();
  orders[idx] = o;
  writeDbAtomic({
    ...prev,
    publicPart: { ...(prev.publicPart || {}), orders },
    rev: (prev.rev || 1) + 1,
    updatedAt: Date.now(),
    updatedBy: actorEmail || 'amadast',
  });
  return o;
}
async function amadastSendOrder(orderId, actor) {
  if (!amadastIsConfigured()) return { status: 503, error: 'اتصال آمادست هنوز تنظیم نشده است.' };
  const db = readDb();
  const order = getOrders(db).find((o) => o && String(o.id) === String(orderId));
  if (!order) return { status: 404, error: 'سفارش یافت نشد.' };
  if (order.amadast?.id) return { status: 409, error: 'این سفارش قبلاً به آمادست ارسال شده است.' };
  const cfg = amadastConfig();
  const client = amadastClient();
  if (!cfg.storeId) {
    // اگر AMADAST_STORE_ID تنظیم نشده و دقیقاً یک فروشگاه در آمادست هست، همان را برمی‌داریم
    const sr = await client.listStores();
    const sl = sr?.ok ? (Array.isArray(sr.data) ? sr.data : (sr.data?.data || [])) : [];
    if (sl.length !== 1 || !Number(sl[0]?.id)) {
      return { status: 422, error: 'شناسه فروشگاه آمادست مشخص نیست؛ AMADAST_STORE_ID را تنظیم کنید.' };
    }
    cfg.storeId = Number(sl[0].id);
  }
  const cities = await amadastCities(client);
  const built = buildAmadastOrderPayload(order, { ...cfg, cities });
  if (!built.ok) {
    saveAmadastOnOrder(orderId, (o) => { o.amadast = { ...(o.amadast || {}), status: 'invalid', errors: built.errors }; }, actor?.email);
    return { status: 422, error: 'اطلاعات سفارش برای آمادست کامل نیست.', errors: built.errors };
  }
  const r = await client.createOrder(built.payload);
  if (!r?.ok) {
    saveAmadastOnOrder(orderId, (o) => { o.amadast = { ...(o.amadast || {}), status: 'error', errors: [String(r?.error || 'خطا در ارتباط با آمادست').slice(0, 300)] }; }, actor?.email);
    return { status: 502, error: String(r?.error || 'ارسال به آمادست ناموفق بود.').slice(0, 300) };
  }
  const newId = r.data?.id ?? r.data?.data?.id ?? null;
  const saved = saveAmadastOnOrder(orderId, (o) => {
    o.amadast = { id: newId, externalOrderId: built.payload.external_order_id, sentAt: Date.now(), status: 'sent', errors: [] };
  }, actor?.email);
  auditLog.append({ event: 'amadast_order_sent', actor: actor?.email || 'system', role: actor?.role || '', target: String(orderId), detail: { amadastId: newId } });
  return { status: 200, order: saved };
}
async function amadastSyncTracking(actor) {
  if (!amadastIsConfigured()) return { status: 503, error: 'اتصال آمادست هنوز تنظیم نشده است.' };
  const db = readDb();
  const pending = getOrders(db).filter((o) => o?.amadast?.id && !o.amadast.courierTrackingCode);
  if (!pending.length) return { status: 200, updated: 0, checked: 0 };
  const phones = [...new Set(pending.map((o) => normalizeMobile(o.phone || o.mobile || '')).filter(Boolean))].slice(0, 50);
  if (!phones.length) return { status: 200, updated: 0, checked: pending.length };
  const client = amadastClient();
  const rows = [];
  for (let page = 1; page <= 3; page += 1) {
    const r = await client.searchByPhones(phones, page);
    if (!r?.ok) return { status: 502, error: String(r?.error || 'دریافت رهگیری از آمادست ناموفق بود.').slice(0, 300) };
    const list = Array.isArray(r.data) ? r.data : (Array.isArray(r.data?.data) ? r.data.data : []);
    rows.push(...list);
    if (list.length < 50) break;
  }
  let updated = 0;
  for (const o of pending) {
    const t = pickTrackingForOrder(rows, o.amadast.externalOrderId);
    if (!t?.hasCourierCode) continue;
    saveAmadastOnOrder(o.id, (x) => {
      x.amadast = { ...x.amadast, status: 'tracked', amadastTrackingCode: t.amadastTrackingCode || '', courierTrackingCode: t.courierTrackingCode, courierTitle: t.courierTitle || '', trackedAt: Date.now() };
      if (!x.barcode) x.barcode = t.courierTrackingCode;
      if (!x.parcel || !x.parcel.barcode) x.parcel = { ...(x.parcel || {}), barcode: t.courierTrackingCode };
    }, actor?.email);
    auditLog.append({ event: 'amadast_tracking_registered', actor: actor?.email || 'system', role: actor?.role || '', target: String(o.id), detail: { courier: t.courierTitle || '' } });
    try {
      livePublishWorkflow({
        id: `amd_${o.id}_${Date.now()}`, kind: 'amadast_tracking', orderId: String(o.id),
        oc: o.oc || o.code || '', stage: 'shipped', stageLabel: 'کد رهگیری آمادست ثبت شد',
        seller: o.seller || '', sellerUserId: o.sellerUserId || '', broadcast: true, product: o.product || '',
        reason: 'کد رهگیری پست از آمادست دریافت و ثبت شد', actor: 'آمادست', preview: String(t.courierTrackingCode).slice(0, 40),
      });
    } catch { /* اعلان نباید ثبت اصلی را متوقف کند */ }
    updated += 1;
  }
  return { status: 200, updated, checked: pending.length };
}

// ثبت تماس‌های پاسخ‌داده‌شده برای اخطار «گزارش ثبت‌نشده» (۴۸ ساعت، روی دیسک)
const LIVE_CALL_LOG_TTL_MS = 48 * 60 * 60 * 1000;
function liveCallLogRead() {
  try {
    const arr = JSON.parse(fs.readFileSync(LIVE_CALL_LOG_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function liveCallLogWrite(arr) {
  const cutoff = Date.now() - LIVE_CALL_LOG_TTL_MS;
  const keep = arr.filter((r) => r && r.endedAt >= cutoff).slice(-500);
  try {
    fs.writeFileSync(LIVE_CALL_LOG_FILE, JSON.stringify(keep), { mode: 0o600 });
  } catch {
    /* ignore */
  }
}
function liveLogEndedCall(c) {
  if (!c || !c.id || !c.phone) return;
  if (!(c.durationSec > 0)) return;
  const list = liveCallLogRead().filter((r) => r.id !== c.id);
  list.push({
    id: c.id,
    phone: c.phone,
    direction: c.direction,
    operator: c.operator || '',
    endedAt: c.endedAt || Date.now(),
    durationSec: c.durationSec || 0,
    reported: false,
  });
  liveCallLogWrite(list);
}
function liveMarkReported(callId, phone, by) {
  const list = liveCallLogRead();
  let hit = list.find((r) => !r.reported && callId && r.id === callId);
  if (!hit) {
    const mine = String(by || '').trim();
    hit = list
      .filter((r) => !r.reported && r.phone === phone && (!r.operator || !mine || operatorMatches(r.operator, mine)))
      .sort((a, b) => b.endedAt - a.endedAt)[0];
  }
  if (hit) {
    hit.reported = true;
    liveCallLogWrite(list);
  }
}

function livePrune() {
  const now = Date.now();
  for (const [id, c] of liveCalls) {
    if (now - c.updatedAt > LIVE_CALL_TTL_MS) liveCalls.delete(id);
  }
}

/** رویداد خام تلفنچی را به وضعیت تماس زنده تبدیل می‌کند (ringing | answer | hangup) */
function handleLiveCdrEvent(payload) {
  try {
    const d = payload?.data && typeof payload.data === 'object' ? payload.data : payload || {};
    const ev = String(d.event || '').toLowerCase();
    if (!ev) return;
    const id = String(d.unique_id || d.call_id || d.cuid || d.uniqueid || '').slice(0, 64);
    if (!id) return;
    const outbound = cdrIsOutbound(d);
    const did = cdrPhoneDigits(d.did || d.trunk_number || '');
    const stripDid = (raw) => {
      const x = cdrPhoneDigits(raw);
      if (did && x.startsWith(did) && x.length > did.length) return x.slice(did.length);
      return x;
    };
    const cust = outbound ? cdrPhoneDigits(d.dst || d.dest || d.call_dest) : cdrPhoneDigits(d.src || d.call_source);
    if (!cust) return;
    const own = outbound ? cdrPhoneDigits(d.src || d.call_source) : stripDid(d.dst || d.dest || d.call_dest);
    livePrune();
    const now = Date.now();
    let c = liveCalls.get(id);
    if (!c) {
      c = {
        id,
        phone: liveNormalizePhone(cust),
        direction: outbound ? 'outbound' : 'inbound',
        state: 'ringing',
        ext: own,
        operator: resolveCdrOperator(own) || '',
        startedAt: now,
        updatedAt: now,
      };
      liveCalls.set(id, c);
    }
    c.updatedAt = now;
    if (ev === 'ringing' || ev === 'ring' || ev === 'start' || ev === 'dial') {
      c.state = 'ringing';
      livePublish('ringing', c);
    } else if (ev === 'answer' || ev === 'answered' || ev === 'bridge' || ev === 'connect') {
      c.state = 'answered';
      c.answeredAt = now;
      livePublish('answered', c);
    } else if (ev === 'hangup' || ev === 'end') {
      const status = String(d.disposition || d.status || '').toUpperCase();
      const talk = Math.max(0, Math.round(Number(d.billsec ?? d.time_talk ?? 0) || 0));
      c.state = status === 'ANSWERED' || talk > 0 ? 'ended' : 'missed';
      c.endedAt = now;
      c.durationSec = talk;
      livePublish(c.state, c);
    }
  } catch {
    /* وبهوک هرگز نباید به‌خاطر رویداد زنده خطا بدهد */
  }
}

function liveSummarizeCustomer(phoneIntl) {
  const db = readDb();
  const pub = db.publicPart || {};
  const priv = db.privatePart || {};
  const last10 = phoneIntl.slice(-10);
  const sameCust = (p) => {
    const d = cdrPhoneDigits(p);
    return d.length >= 10 && d.slice(-10) === last10;
  };
  const orders = (Array.isArray(pub.orders) ? pub.orders : []).filter((o) => o && !o.archived && sameCust(o.phone));
  const calls = (Array.isArray(pub.calls) ? pub.calls : priv.calls || []).filter((c) => c && sameCust(c.phone));
  const crmData = priv.crmData && typeof priv.crmData === 'object' ? priv.crmData : {};
  const cx = crmData.cx && typeof crmData.cx === 'object' ? crmData.cx[phoneIntl] || {} : {};
  const cd = crmData.cd && typeof crmData.cd === 'object' ? crmData.cd[phoneIntl] || {} : {};
  const done = orders.filter((o) => o.status !== 'cancelled');
  const spent = done.reduce((s, o) => s + (Number(o.amount) || 0), 0);
  const sorted = orders.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const lastOrder = sorted[0];
  const open = orders.filter((o) => ['pending', 'packing'].includes(o.status)).length;
  const recentCalls = calls
    .slice()
    .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
    .slice(0, 3)
    .map((c) => ({ date: c.date, time: c.time, topic: c.topic || '', result: c.result || '', summary: String(c.summary || '').slice(0, 120) }));
  const nm = cx.name || (lastOrder && lastOrder.customerName) || (calls[0] && calls[0].customerName) || '';
  const notes = Array.isArray(cd.notes) ? cd.notes : [];
  let tier = 'new';
  if (done.length >= 5 || spent >= 30_000_000) tier = 'vip';
  else if (done.length >= 2) tier = 'repeat';
  else if (done.length === 1) tier = 'buyer';
  else if (calls.length) tier = 'lead';
  return {
    found: Boolean(orders.length || calls.length || cx.name),
    name: String(nm || ''),
    phone: phoneIntl,
    localPhone: liveLocalPhone(phoneIntl),
    code: crmData.codes && crmData.codes[phoneIntl] ? String(crmData.codes[phoneIntl]) : '',
    tier,
    orderCount: done.length,
    totalSpent: spent,
    openOrders: open,
    lastOrder: lastOrder
      ? { date: lastOrder.date || '', product: String(lastOrder.product || lastOrder.productName || '').slice(0, 60), status: lastOrder.status || '', amount: Number(lastOrder.amount) || 0 }
      : null,
    recentCalls,
    lastNote: notes[0] ? String(notes[0].text || '').slice(0, 160) : '',
  };
}

function liveReadReports() {
  try {
    const arr = JSON.parse(fs.readFileSync(LIVE_REPORTS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function liveWriteReports(arr) {
  fs.writeFileSync(LIVE_REPORTS_FILE, JSON.stringify(arr.slice(-500)), { mode: 0o600 });
}

const LIVE_ALLOWED_RESULTS = new Set(['پاسخ داد', 'عدم پاسخ', 'درخواست پیگیری مجدد', 'منجر به خرید شد', 'نیاز به تعویض']);

async function handleLiveApi(req, res, pathname) {
  const user = authenticate(req);
  if (!user) {
    sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    return true;
  }
  const routeKey = `${req.method}:${pathname}`;
  if (!hasRouteRole(user, routeKey)) {
    auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
    sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه این کار را ندارد.' });
    return true;
  }
  // تماس زنده شماره و سوابق مشتری را برمی‌گرداند؛ فقط کسی که واقعاً دسترسی مشتریان/تماس‌ها دارد
  // استثنا: GET /api/v1/live/events برای دریافت هشدارهای چت و گردش‌کار برای حسابدار/انباردار هم باز است (بدون تماس‌ها)
  const canSeeCalls = !(
    user.role !== 'admin' &&
    !canRole(user, 'calls', 'view') &&
    !canRole(user, 'customers', 'view')
  );
  if (!canSeeCalls && !(pathname === '/api/v1/live/events' && req.method === 'GET')) {
    auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
    sendJson(req, res, 403, { error: 'دسترسی تماس زنده برای حساب شما فعال نیست.' });
    return true;
  }
  const url = new URL(req.url || '/', 'http://localhost');

  if (pathname === '/api/v1/live/events' && req.method === 'GET') {
    const after = Math.max(0, Number(url.searchParams.get('after') || 0) || 0);
    const wait = Math.min(25, Math.max(0, Number(url.searchParams.get('wait') || 0) || 0));
    livePrune();
    const scopeCalls = (rows) => (canSeeCalls ? filterLiveCallsStrict(rows, user) : []);
    const active = canSeeCalls
      ? scopeCalls(Array.from(liveCalls.values()).filter((c) => c.state === 'ringing' || c.state === 'answered')).map(livePublicCall)
      : [];
    const meName = String(user.name || '').trim();
    const meRole = resolveEffectiveWorkflowRole(user);
    // پیش‌نمایش چت فقط برای کسی که دسترسی چت تیمی دارد
    const canSeeChat = user.role === 'admin' || canRole(user, 'teamChat', 'view');
    const canSupChat = canSuperviseChats(user);
    const scopeEvents = (list) =>
      list
        .map((e) => {
          if (e.type === 'workflow') {
            const wf = e.workflow || {};
            if (wf.roles && !wf.roles.includes(meRole) && meRole !== 'admin') return null;
            if (wf.actorId && user.uid && wf.actorId === user.uid) return null;
            const isOwner = isOrderOwnedByUser({ seller: wf.seller, sellerUserId: wf.sellerUserId }, user);
            if (meRole === 'seller' && !isOwner && !wf.broadcast) return null;
            if (wf.broadcast && meRole === 'seller' && !isOwner) {
              // فقط اطلاعات محصول بدون نام/کد مشتری/مبلغ
              return {
                seq: e.seq,
                at: e.at,
                type: 'workflow',
                workflow: {
                  id: wf.id,
                  kind: 'broadcast',
                  orderId: wf.orderId,
                  product: wf.product,
                  reason: wf.reason,
                  responsibleSeller: wf.seller || 'نامشخص',
                  stage: wf.stage,
                  stageLabel: wf.stageLabel,
                },
              };
            }
            if (meRole === 'packer') {
              return {
                ...e,
                workflow: {
                  ...wf,
                  reason: redactCustomerPiiForPacker(wf.reason || ''),
                  preview: redactCustomerPiiForPacker(wf.preview || ''),
                },
              };
            }
            return e;
          }
          if (e.type !== 'chat') return canSeeCalls ? e : null;
          if (!canSeeChat) return null;
          const ch = e.chat || {};
          if (meRole === 'packer' && String(ch.channelId || '').toLowerCase() === 'ch_support') return null;
          if (ch.from && operatorMatches(ch.from, meName)) return null;
          if (ch.dmTo && !operatorMatches(ch.dmTo, meName) && !canSupChat) return null;
          const safePreview = meRole === 'packer' ? redactCustomerPiiForPacker(ch.preview || '') : ch.preview;
          return { ...e, chat: { id: ch.id, from: ch.from, channelId: ch.channelId, preview: safePreview, toMe: Boolean(ch.dmTo && operatorMatches(ch.dmTo, meName)) } };
        })
        .filter((e) => e && (e.type === 'chat' || e.type === 'workflow' || scopeCalls([e.call || {}]).length > 0));
    const reply = (items) => sendJson(req, res, 200, { seq: liveSeq, items: scopeEvents(items), active });
    // اگر کلاینت شماره‌ی خیلی بزرگ‌تری دارد (ری‌استارت سرور)، همگام شو
    if (after > liveSeq) return reply([]), true;
    const items = liveEvents.filter((e) => e.seq > after);
    if (items.length || !wait) return reply(items), true;
    await new Promise((resolve) => {
      const w = {
        after,
        timer: setTimeout(() => {
          liveWaiters.delete(w);
          reply([]);
          resolve();
        }, wait * 1000),
        respond: (list) => {
          reply(list);
          resolve();
        },
      };
      liveWaiters.add(w);
      req.on('close', () => {
        if (liveWaiters.delete(w)) {
          clearTimeout(w.timer);
          resolve();
        }
      });
    });
    return true;
  }

  if (pathname === '/api/v1/live/lookup' && req.method === 'GET') {
    const phone = liveNormalizePhone(url.searchParams.get('phone') || '');
    if (phone.length < 11) {
      sendJson(req, res, 400, { error: 'شماره تلفن نامعتبر است.' });
      return true;
    }
    sendJson(req, res, 200, liveSummarizeCustomer(phone));
    return true;
  }

  if (pathname === '/api/v1/live/report' && req.method === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const phone = liveNormalizePhone(body?.phone || '');
    if (phone.length < 11) {
      sendJson(req, res, 400, { error: 'شماره تلفن نامعتبر است.' });
      return true;
    }
    const result = LIVE_ALLOWED_RESULTS.has(body?.result) ? body.result : 'پاسخ داد';
    const rec = {
      id: `lr_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
      at: Date.now(),
      callId: cleanStr(body?.callId, 64),
      phone,
      name: cleanStr(body?.name, 80),
      topic: cleanStr(body?.topic, 60) || 'پیگیری',
      result,
      summary: cleanStr(body?.summary, 500),
      followUpDays: Math.min(60, Math.max(0, Math.round(Number(body?.followUpDays) || 0))),
      direction: body?.direction === 'outbound' ? 'outbound' : 'inbound',
      durationSec: Math.min(36000, Math.max(0, Math.round(Number(body?.durationSec) || 0))),
      by: cleanStr(user.name || user.email, 60),
    };
    const list = liveReadReports();
    list.push(rec);
    liveWriteReports(list);
    liveMarkReported(rec.callId, rec.phone, rec.by);
    auditLog.append({ event: 'live_call_report', actor: user.email, role: user.role, target: rec.phone, ip: clientIp(req) });
    sendJson(req, res, 200, { ok: true, id: rec.id });
    return true;
  }

  if (pathname === '/api/v1/live/unreported' && req.method === 'GET') {
    const cutoff = Date.now() - LIVE_CALL_LOG_TTL_MS;
    const rows = liveCallLogRead().filter((r) => !r.reported && r.endedAt >= cutoff);
    const items = filterLiveCallsStrict(rows, user)
      .sort((a, b) => b.endedAt - a.endedAt)
      .slice(0, 50)
      .map((r) => ({ id: r.id, phone: r.phone, direction: r.direction, endedAt: r.endedAt, durationSec: r.durationSec }));
    sendJson(req, res, 200, { items });
    return true;
  }

  if (pathname === '/api/v1/live/reports' && req.method === 'GET') {
    const all = liveReadReports();
    const mine = normalizeRoleName(user) === 'admin' || (user.perms?.keys || []).includes('crm.view_all')
      ? all
      : all.filter((r) => String(r.by || '').trim() === String(user.name || user.email || '').trim());
    sendJson(req, res, 200, { items: mine });
    return true;
  }

  if (pathname === '/api/v1/live/reports/ack' && req.method === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const ids = new Set(Array.isArray(body?.ids) ? body.ids.map((x) => String(x)) : []);
    const isAll = normalizeRoleName(user) === 'admin' || (user.perms?.keys || []).includes('crm.view_all');
    const me = String(user.name || user.email || '').trim();
    const left = liveReadReports().filter((r) => !ids.has(r.id) || (!isAll && String(r.by || '').trim() !== me));
    liveWriteReports(left);
    sendJson(req, res, 200, { ok: true, left: left.length });
    return true;
  }

  sendJson(req, res, 404, { error: 'پیدا نشد.' });
  return true;
}


// ---------- پراکسی امن تلفنچی (جزئیات تماس و صدا؛ صدا ذخیره نمی‌شود) ----------
const TELEFONCHY_CFG_FILE = path.join(RAW_DATA_DIR, 'telefonchy.json');
function resolveTelefonchyBase() {
  const raw = String(process.env.TELEFONCHY_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return 'https://panel.telefonchy.com/webservice/v1';
  try {
    const u = new URL(raw);
    const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback)) {
      return u.toString().replace(/\/+$/, '');
    }
  } catch {
    // fallback to official Telefonchy host
  }
  return 'https://panel.telefonchy.com/webservice/v1';
}
const TELEFONCHY_BASE = resolveTelefonchyBase();
const TELEFONCHY_MAX_AUDIO = 60 * 1024 * 1024;

function readTelefonchyCfg() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(TELEFONCHY_CFG_FILE, 'utf8')) || {};
  } catch {
    cfg = {};
  }
  const token = String(process.env.TELEFONCHY_TOKEN || cfg.token || '').trim();
  return { token, serviceId: String(cfg.serviceId || process.env.TELEFONCHY_SERVICE_ID || '').trim(), operators: cfg.operators || {}, defaultOperator: String(cfg.defaultOperator || 'منصوری') };
}

async function telefonchyFetch(pathAndQuery, { binary = false } = {}) {
  const { token } = readTelefonchyCfg();
  if (!token) throw Object.assign(new Error('توکن تلفنچی هنوز در تنظیمات سرور ذخیره نشده است.'), { status: 412 });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(`${TELEFONCHY_BASE}${pathAndQuery}`, {
      headers: { 'webservice-token': token, Accept: binary ? 'audio/*, application/octet-stream, */*' : 'application/json' },
      signal: ctl.signal,
    });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) {
        throw Object.assign(new Error('توکن وب‌سرویس تلفنچی نامعتبر یا منقضی شده است.'), { status: 502 });
      }
      if (r.status === 404) {
        throw Object.assign(new Error('اطلاعات یا فایل صوتی برای این تماس در تلفنچی پیدا نشد.'), { status: 404 });
      }
      throw Object.assign(new Error(`خطا در پاسخ سرور تلفنچی (کد ${r.status}).`), { status: 502 });
    }
    if (binary) {
      const cType = String(r.headers.get('content-type') || '').toLowerCase();
      if (cType.includes('application/json') || cType.includes('text/html') || cType.includes('text/plain')) {
        throw Object.assign(new Error('فایل صوتی معتبری برای این تماس در تلفنچی ثبت نشده است.'), { status: 404 });
      }
      const len = Number(r.headers.get('content-length') || 0);
      if (len > TELEFONCHY_MAX_AUDIO) throw Object.assign(new Error('حجم فایل صوتی بیشتر از سقف مجاز (۶۰ مگابایت) است.'), { status: 413 });
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) throw Object.assign(new Error('فایل صوتی خالی بود.'), { status: 404 });
      if (buf.length > TELEFONCHY_MAX_AUDIO) throw Object.assign(new Error('حجم فایل صوتی بیشتر از سقف مجاز (۶۰ مگابایت) است.'), { status: 413 });
      return { buf, type: cType || 'audio/mpeg' };
    }
    return await r.json();
  } catch (e) {
    if (e?.name === 'AbortError') throw Object.assign(new Error('پاسخ سرور تلفنچی دیر آمد؛ کمی بعد دوباره تلاش کنید.'), { status: 504 });
    if (e?.status) throw e;
    throw Object.assign(new Error('ارتباط با سرور تلفنچی برقرار نشد.'), { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

function findDeepKey(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return '';
  const list = Array.isArray(keys) ? keys : [keys];
  for (const key of list) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== false && obj[key] !== '') return obj[key];
  }
  for (const v of Object.values(obj)) {
    const r = findDeepKey(v, list, depth + 1);
    if (r) return r;
  }
  return '';
}

function cleanCallIdParam(v) {
  const id = String(v || '').trim();
  return /^[A-Za-z0-9._-]{3,80}$/.test(id) ? id : '';
}

const ACCOUNT_ERROR_STATUS = {
  not_found: 404, email_exists: 409, reserved_email: 409, bad_email: 400, bad_role: 400, bad_name: 400,
  bad_status: 400, no_password: 409, not_invited: 409, invited: 409, inactive: 409,
  weak_password: 400, invalid_token: 400, bad_old: 400,
};
const USER_ID_RE = /^usr_[0-9a-f]{24}$/;
const SESSION_ID_RE = /^ses_[0-9a-f]{32}$/;
const INVITE_ID_RE = /^inv_[0-9a-f]{24}$/;

function accountFail(req, res, result) {
  return sendJson(req, res, ACCOUNT_ERROR_STATUS[result.code] || 400, { error: result.error, code: result.code });
}
function invitePayload(inv) {
  // توکن خام فقط همین یک بار برمی‌گردد و در سرور ذخیره نمی‌شود
  return { token: inv.token, kind: inv.kind, expiresAt: inv.expiresAt, inviteId: inv.inviteId, path: `/#/invite/${inv.token}` };
}

// درخواست ورود از دستگاه سوم: تا تأیید یکی از دو نشست فعال همان حساب یا مدیر، نشست صادر نمی‌شود
const MAX_ACTIVE_SESSIONS = 2;
const SESSION_APPROVAL_ON = process.env.SESSION_APPROVAL === '1'; // تا آماده شدن رابط کاربری تأیید، پیش‌فرض خاموش
const SESSION_REQUEST_TTL_MS = 10 * 60 * 1000;
const sessionRequests = new Map();
function pruneSessionRequests() {
  const t = Date.now();
  for (const [id, r] of sessionRequests) if (r.expiresAt <= t || (r.status !== 'pending' && t - r.decidedAt > 120000)) sessionRequests.delete(id);
}
function createSessionRequest(req, u) {
  pruneSessionRequests();
  for (const [id, r] of sessionRequests) if (r.userId === u.id) sessionRequests.delete(id);
  const r = {
    id: crypto.randomBytes(10).toString('hex'), secret: crypto.randomBytes(24).toString('hex'),
    userId: u.id, email: u.email, name: u.name || '', status: 'pending', code: String(crypto.randomInt(100000, 1000000)), codeTries: 0, createdAt: Date.now(),
    expiresAt: Date.now() + SESSION_REQUEST_TTL_MS, decidedAt: 0, claimed: false,
    ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 160),
  };
  sessionRequests.set(r.id, r);
  return r;
}
const publicSessionRequest = (r) => ({ code: r.code, id: r.id, name: r.name, email: r.email, createdAt: r.createdAt, expiresAt: r.expiresAt, ip: r.ip, ua: r.ua });

/** مسیرهای حساب‌های مستقل. true یعنی درخواست رسیدگی شد. */
async function handleAccountsApi(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/v1/auth/login/status' && method === 'GET') {
    pruneSessionRequests();
    const q = new URL(req.url, 'http://x').searchParams;
    const r = sessionRequests.get(String(q.get('id') || ''));
    const given = Buffer.from(String(q.get('secret') || ''));
    const real = Buffer.from(r ? r.secret : '');
    if (!r || given.length !== real.length || !crypto.timingSafeEqual(given, real)) {
      return sendJson(req, res, 404, { status: 'expired' }), true;
    }
    if (r.status === 'approved' && !r.claimed) {
      const acct = accounts.getUser ? accounts.getUser(r.userId) : accounts.listUsers().find((x) => x.id === r.userId);
      const login = acct && acct.status === 'active' ? issueAccountLogin(req, acct) : null;
      r.claimed = true;
      sessionRequests.delete(r.id);
      if (!login) return sendJson(req, res, 403, { status: 'denied' }), true;
      auditLog.append({ event: 'login_ok', actor: acct.email, role: acct.role, ip: clientIp(req), status: 'approved_device' });
      return sendJson(req, res, 200, { status: 'approved', ...login }), true;
    }
    return sendJson(req, res, 200, { status: r.status }), true;
  }

  // تأیید با کد: مدیر یا نشست فعال کاربر کد ۶ رقمی را می‌بیند و به کاربر می‌دهد؛ کاربر روی دستگاه جدید وارد می‌کند
  if (pathname === '/api/v1/auth/login/code' && method === 'POST') {
    pruneSessionRequests();
    const body = await readJsonBody(req, 1024);
    const r = sessionRequests.get(String(body.id || ''));
    const given = Buffer.from(String(body.secret || ''));
    const real = Buffer.from(r ? r.secret : '');
    if (!r || r.status !== 'pending' || given.length !== real.length || !crypto.timingSafeEqual(given, real)) {
      return sendJson(req, res, 404, { error: 'درخواست پیدا نشد یا منقضی شده است.' }), true;
    }
    r.codeTries += 1;
    if (r.codeTries > 5) { r.status = 'denied'; r.decidedAt = Date.now(); }
    else if (String(body.code || '').trim() === r.code) {
      r.status = 'approved'; r.decidedAt = Date.now();
      auditLog.append({ event: 'session_approved', actor: r.email, target: r.email, status: 'code', ip: clientIp(req) });
      return sendJson(req, res, 200, { ok: true, status: 'approved' }), true;
    }
    return sendJson(req, res, 400, { error: r.status === 'denied' ? 'تعداد تلاش بیش از حد بود. درخواست رد شد.' : 'کد درست نیست.' }), true;
  }

  if (pathname === '/api/v1/auth/session-requests' && method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'نشست کاربری معتبر نیست.' }), true;
    pruneSessionRequests();
    const isOwner = user.role === 'admin' && !user.sid;
    const list = [...sessionRequests.values()].filter((r) => r.status === 'pending' && (isOwner || r.userId === user.uid));
    return sendJson(req, res, 200, { requests: list.map(publicSessionRequest) }), true;
  }

  const srm = pathname.match(/^\/api\/v1\/auth\/session-requests\/([a-f0-9]{20})\/(approve|deny)$/);
  if (srm && method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'نشست کاربری معتبر نیست.' }), true;
    pruneSessionRequests();
    const r = sessionRequests.get(srm[1]);
    const isOwner = user.role === 'admin' && !user.sid;
    if (!r || r.status !== 'pending' || !(isOwner || r.userId === user.uid)) {
      return sendJson(req, res, 404, { error: 'درخواست پیدا نشد یا منقضی شده است.' }), true;
    }
    r.status = srm[2] === 'approve' ? 'approved' : 'denied';
    r.decidedAt = Date.now();
    auditLog.append({ event: srm[2] === 'approve' ? 'session_approved' : 'session_denied', actor: user.email, target: r.email, ip: clientIp(req) });
    return sendJson(req, res, 200, { ok: true, status: r.status }), true;
  }

  if (pathname === '/api/v1/auth/me' && method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'نشست کاربری معتبر نیست.' }), true;
    const { customRules: _cr, perms: _pm, ...safeMe } = user;
    safeMe.permissions = _pm ? _pm.keys : null;
    safeMe.sections = _pm ? _pm.sections : null;
    safeMe.roleKey = _pm ? _pm.roleKey : '';
    return sendJson(req, res, 200, { user: safeMe }), true;
  }

  if (pathname === '/api/v1/auth/invite/accept' && method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) {
      const retryAfterSec = loginRetryAfterSeconds(ip);
      res.setHeader('Retry-After', String(retryAfterSec));
      auditLog.append({ event: 'login_fail', status: 'rate_limited', ip, target: 'invite_accept' });
      return sendJson(req, res, 429, {
        error: 'تلاش ناموفق زیاد بود. ۱۵ دقیقه دیگر دوباره امتحان کنید.',
        code: 'rate_limited',
        retryAfterSec,
      }), true;
    }
    const body = await readJsonBody(req, 4096);
    const result = await accounts.acceptToken(String(body.token || ''), String(body.password || ''));
    if (!result.ok) {
      if (result.code === 'invalid_token') recordLoginFail(ip);
      auditLog.append({ event: 'login_fail', status: result.code || 'bad', ip, target: 'invite_accept' });
      return accountFail(req, res, result), true;
    }
    auditLog.append({
      event: result.kind === 'reset' ? 'password_change' : 'invite_accept',
      actor: result.user.email,
      role: result.user.role,
      target: result.user.id,
      ip,
    });
    const login = issueAccountLogin(req, result.user);
    return sendJson(req, res, 200, login || { ok: true }), true;
  }

  if (pathname === '/api/v1/auth/password/change' && method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'نشست کاربری معتبر نیست.' }), true;
    if (!user.sid) {
      return sendJson(req, res, 400, { error: 'رمز حساب‌های اصلی سامانه از تنظیمات سرور تغییر می‌کند.', code: 'env_account' }), true;
    }
    const body = await readJsonBody(req, 4096);
    const result = await accounts.changePassword(user.uid, String(body.oldPassword || ''), String(body.newPassword || ''), user.sid);
    if (!result.ok) {
      auditLog.append({ event: 'password_change', actor: user.email, role: user.role, status: result.code || 'fail', ip: clientIp(req) });
      return accountFail(req, res, result), true;
    }
    if (user.jti) revokeTokenJti(user.jti, user.exp);
    auditLog.append({ event: 'password_change', actor: user.email, role: user.role, target: user.uid, ip: clientIp(req) });
    const fresh = result.session
      ? { accessToken: signToken({ email: user.email, uid: user.uid, sid: result.session.id }), expiresIn: TOKEN_TTL_SECONDS }
      : {};
    return sendJson(req, res, 200, { ok: true, ...fresh }), true;
  }

  if (!pathname.startsWith('/api/v1/admin/')) return false;

  // ---- فقط مالک (حساب ADMIN محیطی). حساب‌های مستقل هرگز مدیر نمی‌شوند ----
  const owner = authenticate(req);
  if (!owner) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' }), true;
  if (owner.role !== 'admin' || owner.sid) {
    auditLog.append({ event: 'forbidden_403', actor: owner.email, role: owner.role, target: pathname, ip: clientIp(req) });
    return sendJson(req, res, 403, { error: 'این بخش فقط برای مالک سامانه است.' }), true;
  }

  if (pathname === '/api/v1/admin/supervisor' || pathname.startsWith('/api/v1/admin/supervisor/')) {
    const qs = new URL(req.url || '/', 'http://localhost').searchParams;
    const supervisorSub = pathname.slice('/api/v1/admin/supervisor'.length);
    const bodyLimit = supervisorSub === '/ui-audit' ? 200_000 : 65_536;
    const body = method === 'GET' ? {} : await readJsonBody(req, bodyLimit);
    const out = await supervisor.handle(method, supervisorSub, qs, body, owner.email);
    return sendJson(req, res, out.status, out.body), true;
  }

  if (pathname === '/api/v1/admin/audit' && method === 'GET') {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const page = Number(reqUrl.searchParams.get('page') || 1);
    const limit = Number(reqUrl.searchParams.get('limit') || 50);
    const event = String(reqUrl.searchParams.get('event') || '').trim();
    const actor = String(reqUrl.searchParams.get('actor') || '').trim();
    const sinceMs = Number(reqUrl.searchParams.get('since') || 0);
    const untilMs = reqUrl.searchParams.get('until') ? Number(reqUrl.searchParams.get('until')) : Infinity;
    return sendJson(req, res, 200, { ok: true, ...auditLog.query({ page, limit, event, actor, sinceMs, untilMs }) }), true;
  }

  if (pathname === '/api/v1/admin/bale-links' && method === 'GET') {
    return sendJson(req, res, 200, { ok: true, links: baleLinks.listLinks(), pending: baleLinks.listPendingCodes() }), true;
  }
  if (pathname === '/api/v1/admin/bale-links/code' && method === 'POST') {
    const body = await readJsonBody(req, 4096);
    const out = baleLinks.issueCode({
      userId: body?.userId || '',
      userName: body?.userName || '',
      userEmail: body?.userEmail || '',
      createdBy: owner.email,
      ttlMs: body?.ttlMinutes ? Number(body.ttlMinutes) * 60_000 : undefined,
    });
    if (!out.ok) return sendJson(req, res, 400, out), true;
    auditLog.append({
      event: 'bale_link_code_issued',
      actor: owner.email,
      role: owner.role,
      target: out.pending?.userName || out.pending?.userEmail || out.pending?.id,
      ip: clientIp(req),
    });
    return sendJson(req, res, 201, {
      ok: true,
      code: out.code,
      pending: out.pending,
      note: 'این کد اتصال یک‌بارمصرف فقط همین یک‌بار نمایش داده می‌شود.',
    }), true;
  }
  if (pathname === '/api/v1/admin/bale-links/revoke' && method === 'POST') {
    const body = await readJsonBody(req, 4096);
    const resRevoke = body?.codeId
      ? baleLinks.revokeCode(body.codeId)
      : baleLinks.revokeLink(body?.id || body?.baleChatId || '');
    if (!resRevoke.ok) return sendJson(req, res, 404, resRevoke), true;
    auditLog.append({
      event: 'bale_link_revoked',
      actor: owner.email,
      role: owner.role,
      target: String(body?.codeId || body?.id || body?.baleChatId || '').slice(0, 80),
      ip: clientIp(req),
    });
    return sendJson(req, res, 200, { ok: true, links: baleLinks.listLinks(), pending: baleLinks.listPendingCodes() }), true;
  }

  if (pathname === '/api/v1/admin/users' && method === 'GET') {
    return sendJson(req, res, 200, { users: accounts.listUsers(), invites: accounts.listInvites() }), true;
  }
  if (pathname === '/api/v1/admin/users' && method === 'POST') {
    const body = await readJsonBody(req, 4096);
    const result = accounts.createUser({
      email: body.email, name: body.name, title: body.title, role: String(body.role || ''), createdBy: owner.email,
    });
    if (!result.ok) return accountFail(req, res, result), true;
    auditLog.append({
      event: 'user_create',
      actor: owner.email,
      role: owner.role,
      target: result.user.email,
      ip: clientIp(req),
      detail: { assignedRole: result.user.role, inviteId: result.invite.inviteId },
    });
    return sendJson(req, res, 201, { user: result.user, invite: invitePayload(result.invite) }), true;
  }
  if (pathname === '/api/v1/admin/sessions' && method === 'GET') {
    return sendJson(req, res, 200, { sessions: accounts.listSessions() }), true;
  }

  let m = pathname.match(/^\/api\/v1\/admin\/sessions\/([^/]+)\/revoke$/);
  if (m && method === 'POST') {
    if (!SESSION_ID_RE.test(m[1])) return sendJson(req, res, 404, { error: 'نشست پیدا نشد.' }), true;
    const result = accounts.revokeSession(m[1]);
    if (result.ok) auditLog.append({ event: 'session_revoke', actor: owner.email, role: owner.role, target: m[1], ip: clientIp(req) });
    return (result.ok ? sendJson(req, res, 200, { ok: true }) : accountFail(req, res, result)), true;
  }
  m = pathname.match(/^\/api\/v1\/admin\/invites\/([^/]+)\/revoke$/);
  if (m && method === 'POST') {
    if (!INVITE_ID_RE.test(m[1])) return sendJson(req, res, 404, { error: 'دعوت‌نامه پیدا نشد.' }), true;
    const result = accounts.revokeInvite(m[1]);
    if (result.ok) auditLog.append({ event: 'invite_revoke', actor: owner.email, role: owner.role, target: m[1], ip: clientIp(req) });
    return (result.ok ? sendJson(req, res, 200, { ok: true }) : accountFail(req, res, result)), true;
  }

  m = pathname.match(/^\/api\/v1\/admin\/users\/([^/]+)(?:\/([a-z-]+))?$/);
  if (m) {
    const id = m[1];
    const action = m[2] || '';
    if (!USER_ID_RE.test(id)) return sendJson(req, res, 404, { error: 'کاربر پیدا نشد.' }), true;
    if (!action && method === 'GET') {
      const u = accounts.getUser(id);
      return (u ? sendJson(req, res, 200, { user: u }) : sendJson(req, res, 404, { error: 'کاربر پیدا نشد.' })), true;
    }
    if (!action && method === 'PATCH') {
      const before = accounts.getUser(id);
      let body;
      try {
        body = await readJsonBody(req, 32768);
      } catch (err) {
        const errStatus = Number(err?.status) || (err?.code === 'ECONNRESET' || String(err?.message || '').toLowerCase().includes('aborted') ? 499 : 400);
        const errCode = String(err?.code || (errStatus === 499 ? 'client_aborted' : 'body_read_failed')).slice(0, 40);
        auditLog.append({
          event: 'user_update_failed',
          actor: owner.email,
          role: owner.role,
          target: id,
          ip: clientIp(req),
          detail: { status: errStatus, code: errCode },
        });
        if (errStatus === 499) {
          if (!res.headersSent) sendJson(req, res, 499, { error: 'ارتباط قطع شد.', code: errCode });
          return true;
        }
        throw err;
      }
      const patch = {};
      for (const k of ['name', 'title', 'role', 'permissions', 'sections', 'roleKey', 'clearPermissions']) if (body[k] !== undefined) patch[k] = body[k];
      const result = accounts.updateUser(id, patch);
      if (result.ok) {
        const ev = before && patch.role !== undefined && before.role !== result.user.role ? 'role_change' : 'user_update';
        auditLog.append({
          event: ev,
          actor: owner.email,
          role: owner.role,
          target: result.user.email,
          ip: clientIp(req),
          detail: { fromRole: before?.role, toRole: result.user.role },
        });
      } else {
        const failStatus = ACCOUNT_ERROR_STATUS[result.code] || 400;
        auditLog.append({
          event: 'user_update_failed',
          actor: owner.email,
          role: owner.role,
          target: id,
          ip: clientIp(req),
          detail: { status: failStatus, code: String(result.code || 'update_failed').slice(0, 40) },
        });
      }
      return (result.ok ? sendJson(req, res, 200, { user: result.user }) : accountFail(req, res, result)), true;
    }
    if (method === 'POST') {
      const statusMap = { disable: 'disabled', enable: 'active', block: 'blocked', delete: 'deleted' };
      let result = null;
      if (statusMap[action]) result = accounts.setStatus(id, statusMap[action]);
      else if (action === 'revoke-sessions') result = accounts.revokeUserSessions(id);
      else if (action === 'invite') result = accounts.reissueInvite(id);
      else if (action === 'reset-link') result = accounts.issueResetLink(id);
      if (result) {
        if (!result.ok) return accountFail(req, res, result), true;
        const ev = statusMap[action]
          ? 'user_status'
          : action === 'revoke-sessions'
            ? 'session_revoke'
            : 'invite_issue';
        auditLog.append({
          event: ev,
          actor: owner.email,
          role: owner.role,
          target: id,
          ip: clientIp(req),
          detail: { action, status: result.user?.status, kind: result.invite?.kind },
        });
        const out = { ok: true };
        if (result.user) out.user = result.user;
        if (result.invite) out.invite = invitePayload(result.invite);
        if (result.revoked !== undefined) out.revoked = result.revoked;
        return sendJson(req, res, 200, out), true;
      }
    }
  }
  return sendJson(req, res, 404, { error: 'مسیر API یافت نشد.' }), true;
}

async function handleApi(req, res, pathname) {
  if (req.method === 'OPTIONS') {
    setCommonHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname !== '/api/v1/health' && !checkApiRateLimit(req)) {
    res.setHeader('Retry-After', String(Math.ceil(API_RATE_WINDOW_MS / 1000)));
    return sendJson(req, res, 429, { error: 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.', code: 'rate_limited' });
  }

  if (
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    pathname !== '/api/v1/link-orders' &&
    !pathname.startsWith('/api/v1/cdr/telefonchy/') &&
    !isAllowedMutationOrigin(req)
  ) {
    auditLog.append({ event: 'forbidden_403', target: pathname, status: 'bad_origin', ip: clientIp(req) });
    return sendJson(req, res, 403, { error: 'مبدا درخواست (Origin) مجاز نیست.' });
  }

  // ───── قفل نسخه‌های قدیمی کلاینت ─────
  // با MIN_CLIENT_PROTOCOL=2 (یا بالاتر) فقط کلاینت‌هایی که هدر X-Emperor-Client با این شماره یا بیشتر می‌فرستند اجازه نوشتن/همگام‌سازی دارند.
  // پیش‌فرض خاموش (0). لینک دانلود: APK_DOWNLOAD_URL
  {
    const minProto = Number(process.env.MIN_CLIENT_PROTOCOL || 0) || 0;
    if (minProto > 0) {
      const mutating = req.method !== 'GET' && req.method !== 'HEAD';
      const exempt =
        pathname.startsWith('/api/v1/auth/') ||
        pathname === '/api/v1/health' ||
        pathname === '/api/v1/link-orders' ||
        pathname.startsWith('/api/v1/cdr/') ||
        pathname.startsWith('/api/v1/monitor/') ||
        pathname.startsWith('/api/v1/live/') ||
        pathname === '/api/v1/supervisor/client-events' ||
        pathname === '/api/v1/products/public';
      const gated = !exempt && (mutating || pathname === '/api/v1/sync/snapshot');
      const hasBearer = /^Bearer\s/i.test(String(req.headers.authorization || ''));
      if (gated && hasBearer) {
        const clientProto = Number(req.headers['x-emperor-client'] || 0) || 0;
        if (clientProto < minProto) {
          const url = String(process.env.APK_DOWNLOAD_URL || 'https://github.com/sadeghmosavifard76-byte/Neww/releases/download/latest-apk/emperor-leather.apk');
          auditLog.append({ event: 'client_outdated_blocked', target: pathname, status: 'blocked', ip: clientIp(req), detail: { clientProto } });
          return sendJson(req, res, 426, {
            error: `این نسخه از برنامه قدیمی است و قفل شده. نسخه جدید را از این لینک دانلود و نصب کنید: ${url}`,
            code: 'client_outdated',
            minProtocol: minProto,
            downloadUrl: url,
          });
        }
      }
    }
  }

  if (pathname === '/api/v1/monitor/summary' && req.method === 'GET') {
    if (loginBlocked(clientIp(req), 'monitor')) return sendJson(req, res, 429, { ok: false, error: 'rate_limited' });
    const given = String(req.headers['x-monitor-key'] || '').trim();
    if (!supervisor.verifyMonitorKey(given)) {
      recordLoginFail(clientIp(req), 'monitor');
      return sendJson(req, res, 401, { ok: false, error: 'unauthorized' });
    }
    return sendJson(req, res, 200, supervisor.monitorSummary());
  }

  if (pathname === '/api/v1/health' && req.method === 'GET') {
    return sendJson(req, res, 200, {
      ok: true,
      ...(ADMIN_AUTH_READY ? {} : { authConfigured: false }),
    });
  }

  if (pathname === '/api/v1/auth/login' && req.method === 'POST') {
    if (!ADMIN_AUTH_READY) {
      auditLog.append({ event: 'login_fail', status: 'auth_closed', ip: clientIp(req) });
      return sendJson(req, res, 503, {
        error: ADMIN_PASSWORD_WEAK
          ? 'رمز ورود مدیر (ADMIN_PASSWORD) ضعیف یا پیش‌فرض است (حداقل ۸ کاراکتر ترکیبی نیاز است). ورود مسدود شد.'
          : 'رمز ورود مدیر (ADMIN_PASSWORD) در فایل تنظیمات سرور (.env) تعیین نشده است.',
        code: 'auth_closed',
      });
    }
    const ip = clientIp(req);
    if (loginBlocked(ip)) {
      const retryAfterSec = loginRetryAfterSeconds(ip);
      res.setHeader('Retry-After', String(retryAfterSec));
      auditLog.append({ event: 'login_fail', status: 'rate_limited', ip });
      return sendJson(req, res, 429, {
        error: 'تلاش ناموفق زیاد بود. ۱۵ دقیقه دیگر دوباره امتحان کنید.',
        code: 'rate_limited',
        retryAfterSec,
      });
    }
    const body = await readJsonBody(req, 4096);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
    const password = String(body.password || '');
    // بررسی دوباره پس از دریافت بدنه (هم IP و هم ایمیل) تا درخواست‌های هم‌زمان از سقف رد نشوند
    if (loginBlocked(ip, email)) {
      const retryAfterSec = loginRetryAfterSeconds(ip, email);
      res.setHeader('Retry-After', String(retryAfterSec));
      auditLog.append({ event: 'login_fail', target: email, status: 'rate_limited', ip });
      return sendJson(req, res, 429, {
        error: 'تلاش ناموفق زیاد بود. ۱۵ دقیقه دیگر دوباره امتحان کنید.',
        code: 'rate_limited',
        retryAfterSec,
      });
    }

    let candidateRole = '';
    let candidateCred = null;
    if (email === ADMIN_EMAIL && ROLE_CREDENTIALS.admin) {
      candidateRole = 'admin';
      candidateCred = ROLE_CREDENTIALS.admin;
    } else if (ROLE_CREDENTIALS.accountant && email === ACCOUNTANT_EMAIL) {
      candidateRole = 'accountant';
      candidateCred = ROLE_CREDENTIALS.accountant;
    } else if (ROLE_CREDENTIALS.staff && email === STAFF_EMAIL) {
      candidateRole = 'staff';
      candidateCred = ROLE_CREDENTIALS.staff;
    } else if (ROLE_CREDENTIALS.viewer && email === VIEWER_EMAIL) {
      candidateRole = 'viewer';
      candidateCred = ROLE_CREDENTIALS.viewer;
    }

    // یک scrypt در هر مسیر: حساب محیطی همین‌جا، حساب‌های مستقل در accounts.verifyLogin (با هش ساختگی)
    const verified = candidateCred ? verifyScryptCredential(password, candidateCred) : false;
    const role = verified ? candidateRole : '';

    if (!role && !candidateCred) {
      const acct = await accounts.verifyLogin(email, password);
      if (acct.ok) {
        if (SESSION_APPROVAL_ON && accounts.listSessions(acct.user.id).length >= MAX_ACTIVE_SESSIONS) {
          const pr = createSessionRequest(req, acct.user);
          clearLoginFails(ip, email);
          auditLog.append({ event: 'login_pending', actor: acct.user.email, ip });
          return sendJson(req, res, 202, { pending: true, requestId: pr.id, secret: pr.secret, expiresInSec: Math.round(SESSION_REQUEST_TTL_MS / 1000), message: 'این حساب روی دو دستگاه وارد است. ورود شما باید از یکی از آن دو دستگاه یا از طرف مدیر تأیید شود.' });
        }
        const login = issueAccountLogin(req, acct.user);
        if (login) {
          clearLoginFails(ip, email);
          auditLog.append({ event: 'login_ok', actor: acct.user.email, role: acct.user.role, ip });
          return sendJson(req, res, 200, login);
        }
      }
    }

    if (!role) {
      recordLoginFail(ip, email);
      const backoffMs = rateLimits.getLoginBackoffMs(ip, email);
      auditLog.append({ event: 'login_fail', target: email, status: 'invalid_credentials', ip, backoffMs });
      const burstBackoffThresholdMs = MAX_LOGIN_BACKOFF_MS > 0 ? Math.min(MAX_LOGIN_BACKOFF_MS, 1200) : 0;
      if (burstBackoffThresholdMs > 0 && backoffMs >= burstBackoffThresholdMs) {
        supervisor.triggerUrgentSecurityAlert({
          event: 'login_fail_burst',
          title: 'تلاش‌های ناموفق پی‌درپی برای ورود',
          detail: `تلاش ناموفق ورود برای ${email || 'حساب ناشناس'} (آی‌پی: ${ip || '—'})`,
        }).catch(() => {});
      }
      if (backoffMs > 0 && process.env.DISABLE_LOGIN_BACKOFF !== '1') {
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
      return sendJson(req, res, 401, { error: 'ایمیل یا رمز عبور نادرست است.' });
    }

    clearLoginFails(ip, email);
    const user = { email, role, name: ENV_ROLE_NAMES[role] || '', hasPrivateAccess: role === 'admin' || role === 'accountant' };
    const accessToken = signToken({ ...user, pv: passwordVersion(role) });
    auditLog.append({ event: 'login_ok', actor: email, role, ip });
    return sendJson(req, res, 200, {
      accessToken,
      expiresIn: TOKEN_TTL_SECONDS,
      user,
    });
  }

  if (pathname === '/api/v1/auth/logout' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'نشست کاربری معتبر نیست.' });
    }
    if (user.jti) revokeTokenJti(user.jti, user.exp);
    if (user.sid) accounts.revokeSession(user.sid);
    auditLog.append({ event: 'logout', actor: user.email, role: user.role, ip: clientIp(req) });
    return sendJson(req, res, 200, { ok: true });
  }

  if (pathname.startsWith('/api/v1/auth/') || pathname.startsWith('/api/v1/admin/')) {
    if (await handleAccountsApi(req, res, pathname)) return;
  }

  // Stage 7: Public rate-limited customer link-order submission (INSERT ONLY, never returns other orders)
  // دریافت تماس از تلفنچی: آدرس شامل کلید مخفی است
  if (pathname.startsWith('/api/v1/cdr/telefonchy/')) {
    const rest = pathname.slice('/api/v1/cdr/telefonchy/'.length).split('/');
    const given = Buffer.from(decodeURIComponent(rest[0] || ''));
    const want = Buffer.from(CDR_WEBHOOK_SECRET);
    if (!CDR_WEBHOOK_SECRET || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return sendJson(req, res, 404, { error: 'پیدا نشد.' });
    }
    if (req.method === 'GET' && rest[1] === 'inbox') {
      let arr = [];
      try {
        arr = JSON.parse(fs.readFileSync(CDR_INBOX_FILE, 'utf8'));
      } catch {
        arr = [];
      }
      return sendJson(req, res, 200, { count: arr.length, items: arr });
    }
    if (req.method === 'GET' && rest[1] === 'reprocess') {
      let arr = [];
      try {
        arr = JSON.parse(fs.readFileSync(CDR_INBOX_FILE, 'utf8'));
      } catch {
        arr = [];
      }
      let stored = 0;
      let skipped = 0;
      for (const it of arr.slice().reverse()) {
        const call = cdrToPbxCall(it?.body);
        if (!call) {
          skipped += 1;
          continue;
        }
        if (ingestCdrCall(call) === 'stored') stored += 1;
      }
      return sendJson(req, res, 200, { ok: true, stored, skipped });
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req, 64 * 1024, { requireJsonContentType: false });
      handleLiveCdrEvent(body);
      const call = cdrToPbxCall(body);
      pushCdrInbox({ at: Date.now(), parsed: Boolean(call), body });
      if (!call) return sendJson(req, res, 200, { ok: true, stored: false });
      return sendJson(req, res, 200, { ok: true, stored: ingestCdrCall(call) === 'stored' });
    }
    return sendJson(req, res, 405, { error: 'روش درخواست مجاز نیست.' });
  }

  if (pathname.startsWith('/api/v1/live/')) {
    if (await handleLiveApi(req, res, pathname)) return;
  }

  // ---- مرحله ۳: چت خصوصی واقعی، تایپ زنده، پیوست امن و گزارش مدیریتی پرسنل ----
  if (pathname.startsWith('/api/v1/chat/')) {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (normalizeRoleName(user) !== 'admin' && !canRole(user, 'teamChat', 'view')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'دسترسی چت تیمی برای حساب شما فعال نیست.' });
    }

    // ۱) خواندن امن یک گفتگوی خصوصی با بررسی عضویت در سرور + لاگ نظارت
    const dmMatch = pathname.match(/^\/api\/v1\/chat\/dm\/(.+)$/);
    if (dmMatch && req.method === 'GET') {
      const threadId = decodeURIComponent(dmMatch[1] || '').trim();
      const access = checkDmThreadAccess(threadId, user);
      if (!access.valid) return sendJson(req, res, 400, { error: 'شناسه گفتگوی خصوصی نامعتبر است.' });
      if (!access.allowed) {
        auditLog.append({ event: 'dm_forbidden', actor: user.email, role: user.role, target: threadId, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'شما عضو این گفتگوی خصوصی نیستید.' });
      }
      if (access.requiresAudit) {
        auditLog.append({
          event: 'dm_supervise_view',
          actor: user.email,
          role: user.role,
          target: threadId,
          ip: clientIp(req),
          detail: { participants: access.participants },
        });
      }
      const db = readDb();
      const messages = getDmMessagesForThread(db?.privatePart?.teamChat, threadId);
      return sendJson(req, res, 200, { ok: true, threadId, supervised: access.requiresAudit, messages });
    }

    // ۲) وضعیت «در حال تایپ...» (موقت در حافظه با بررسی عضویت)
    if (pathname === '/api/v1/chat/typing' && req.method === 'POST') {
      const body = await readJsonBody(req, 4096);
      const scopeId = String(body.scopeId || '').trim().slice(0, 160);
      if (!scopeId) return sendJson(req, res, 400, { error: 'شناسه گفتگو الزامی است.' });
      if (scopeId.startsWith('dm:')) {
        const access = checkDmThreadAccess(scopeId, user);
        if (!access.allowed) return sendJson(req, res, 403, { error: 'شما عضو این گفتگوی خصوصی نیستید.' });
      }
      const now = Date.now();
      let room = chatTypingMap.get(scopeId);
      if (!room) {
        room = new Map();
        chatTypingMap.set(scopeId, room);
      }
      const who = String(user.name || user.email || '').trim().slice(0, 80);
      if (who) room.set(who, now + 5000);
      for (const [k, exp] of room.entries()) if (exp <= now) room.delete(k);
      return sendJson(req, res, 200, { ok: true });
    }

    if (pathname === '/api/v1/chat/typing' && req.method === 'GET') {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const scopeId = String(reqUrl.searchParams.get('scopeId') || '').trim().slice(0, 160);
      if (!scopeId) return sendJson(req, res, 200, { ok: true, typing: [] });
      if (scopeId.startsWith('dm:')) {
        const access = checkDmThreadAccess(scopeId, user);
        if (!access.allowed) return sendJson(req, res, 403, { error: 'شما عضو این گفتگوی خصوصی نیستید.' });
      }
      const now = Date.now();
      const me = String(user.name || user.email || '').trim();
      const room = chatTypingMap.get(scopeId);
      const typing = [];
      if (room) {
        for (const [k, exp] of room.entries()) {
          if (exp <= now) room.delete(k);
          else if (!operatorMatches(k, me)) typing.push(k);
        }
      }
      return sendJson(req, res, 200, { ok: true, typing });
    }

    // ۳) آپلود امن پیوست چت (صدا، عکس، PDF، اکسل) با بررسی magic bytes و سقف حجم
    if (pathname === '/api/v1/chat/attachments' && req.method === 'POST') {
      if (normalizeRoleName(user) !== 'admin' && !canRole(user, 'teamChat', 'create')) {
        return sendJson(req, res, 403, { error: 'اجازه ارسال فایل در چت را ندارید.' });
      }
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const saved = chatAttachments.saveAttachment({
        dataBase64: body.dataBase64,
        fileName: body.fileName,
        scope: body.scope === 'dm' ? 'dm' : 'channel',
        channelId: body.channelId,
        peer: body.peer,
        user,
      });
      if (!saved.ok) {
        const approxSize = Math.floor(((String(body?.dataBase64 || '').length) * 3) / 4);
        supervisor.recordMediaEvent({
          kind: String(body?.kind || (/\.(mp3|ogg|oga|webm|m4a|wav)$/i.test(String(body?.fileName || '')) ? 'voice' : /\.(jpe?g|png|webp)$/i.test(String(body?.fileName || '')) ? 'image' : 'file')),
          size: approxSize,
          durationSec: Number(body?.durationSec) || 0,
          ok: false,
          error: saved.error || 'upload_rejected',
        });
        return sendJson(req, res, saved.status || 400, { error: saved.error });
      }
      supervisor.recordMediaEvent({
        kind: saved.attachment.kind,
        size: saved.attachment.size,
        durationSec: Number(body?.durationSec) || 0,
        ok: true,
      });
      auditLog.append({
        event: 'chat_attachment_upload',
        actor: user.email,
        role: user.role,
        target: saved.attachment.id,
        ip: clientIp(req),
        detail: { kind: saved.attachment.kind, size: saved.attachment.size, scope: saved.attachment.scope },
      });
      return sendJson(req, res, 201, { ok: true, attachment: saved.attachment });
    }

    // ۴) دانلود/مشاهده امن پیوست چت (فقط برای اعضای مجاز همان گفتگو)
    const attMatch = pathname.match(/^\/api\/v1\/chat\/attachments\/([A-Za-z0-9_-]+)$/);
    if (attMatch && req.method === 'GET') {
      const attId = attMatch[1];
      const found = chatAttachments.getAttachmentForUser(attId, user);
      if (!found.ok) {
        if (found.status === 403) {
          auditLog.append({ event: 'dm_attachment_forbidden', actor: user.email, role: user.role, target: attId, ip: clientIp(req) });
        }
        return sendJson(req, res, found.status || 404, { error: found.error });
      }
      if (found.requiresAudit) {
        auditLog.append({
          event: 'dm_attachment_supervise_view',
          actor: user.email,
          role: user.role,
          target: attId,
          ip: clientIp(req),
          detail: { dmThreadId: found.record.dmThreadId },
        });
      }
      const { record, filePath } = found;
      const disp = record.kind === 'image' || record.kind === 'audio' ? 'inline' : 'attachment';
      const safeEncodedName = encodeURIComponent(record.fileName || 'file');
      const maskOpts = getMaskOptionsForRole(user);
      res.writeHead(200, {
        'Content-Type': record.mime,
        'Content-Length': record.size,
        'Content-Disposition': `${disp}; filename*=UTF-8''${safeEncodedName}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'private, no-store',
        ...(maskOpts.maskPhone || maskOpts.maskAddress
          ? { 'X-Privacy-Warning': 'contains-customer-details-check-required' }
          : {}),
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    return sendJson(req, res, 404, { error: 'مسیر چت یافت نشد.' });
  }

  // ---- گردش‌کار مشترک سفارش‌ها («بسته‌بندی و ارسال» هوشمند) ----
  if (pathname.startsWith('/api/v1/workflow/')) {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    const wfRole = resolveEffectiveWorkflowRole(user);
    if (wfRole === 'guest' || wfRole === 'viewer') {
      return sendJson(req, res, 403, { error: 'نقش شما اجازه دسترسی به گردش‌کار سفارش را ندارد.' });
    }

    const readSla = (db) => sanitizeSlaConfig(db?.publicPart?.workflowSettings?.sla || DEFAULT_SLA_CONFIG);
    const readAutoClose = (db) => sanitizeAutoCloseConfig(db?.publicPart?.workflowSettings?.autoClose || DEFAULT_AUTOCLOSE_CONFIG);
    const readReminders = (db) => sanitizeReminderConfig(db?.publicPart?.workflowSettings?.reminders || DEFAULT_REMINDER_CONFIG);
    const readStageAccess = (db) => (db?.publicPart?.workflowSettings?.stageAccess && typeof db.publicPart.workflowSettings.stageAccess === 'object' ? db.publicPart.workflowSettings.stageAccess : {});
    const getOrders = (db) => (Array.isArray(db?.publicPart?.orders) ? db.publicPart.orders : []);
    const sanitizeOrderOut = (ord, stageAccessMap = null) => {
      const canPostAddr = wfRole === 'packer' && Boolean(stageAccessMap && userHasStageKey(user, 'stage_3_post_address', stageAccessMap));
      return redactOrderForWorkflowDossier(ord, wfRole, { canPostAddr });
    };
    const computeUnassignedStages = (stageAccessMap = {}) => {
      const counts = Object.fromEntries(STAGE_ACCESS_KEYS.map((k) => [k, 0]));
      let allUsers = [];
      try {
        allUsers = accounts.listUsers ? accounts.listUsers() : [];
      } catch { allUsers = []; }
      for (const u of allUsers) {
        if (!u || u.disabled) continue;
        const roleEff = resolveEffectiveWorkflowRole(u);
        if (roleEff === 'admin') {
          for (const k of STAGE_ACCESS_KEYS) counts[k] += 1;
          continue;
        }
        const custom = stageAccessMap[u.id] || stageAccessMap[u.uid] || stageAccessMap[String(u.email || '').toLowerCase()];
        const keys = Array.isArray(custom) ? custom : getDefaultStageAccessForUser(u);
        for (const k of keys) {
          if (k in counts) counts[k] += 1;
        }
      }
      return STAGE_ACCESS_KEYS.filter((k) => counts[k] === 0);
    };

    // ۱) تنظیمات گردش‌کار: زمان مجاز (SLA)، بستن خودکار قابل‌تنظیم، یادآوری‌ها و ماتریس دسترسی مرحله‌ای
    if (pathname === '/api/v1/workflow/settings' && req.method === 'GET') {
      const db = readDb();
      const stageAccess = readStageAccess(db);
      return sendJson(req, res, 200, {
        ok: true,
        sla: readSla(db),
        autoClose: {
          ...readAutoClose(db),
          envEnabled: process.env.WORKFLOW_AUTOCLOSE === '1',
        },
        reminders: readReminders(db),
        stageAccess: wfRole === 'admin' ? stageAccess : undefined,
        myStageAccess: Array.from(
          wfRole === 'admin'
            ? STAGE_ACCESS_KEYS
            : (stageAccess[user.uid] || stageAccess[user.id] || stageAccess[String(user.email || '').toLowerCase()] || getDefaultStageAccessForUser(user))
        ),
        unassignedStages: wfRole === 'admin' ? computeUnassignedStages(stageAccess) : [],
        defaults: DEFAULT_SLA_CONFIG,
      });
    }
    if (pathname === '/api/v1/workflow/settings' && req.method === 'PUT') {
      if (wfRole !== 'admin' && wfRole !== 'accountant') {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'فقط مدیر یا حسابدار می‌تواند تنظیمات گردش‌کار را ویرایش کند.' });
      }
      const body = await readJsonBody(req, 64 * 1024);
      const prev = readDb();
      const prevWs = prev?.publicPart?.workflowSettings || {};
      const nextSla = body?.sla || (!body?.autoClose && !body?.reminders && !body?.stageAccess ? body : null)
        ? sanitizeSlaConfig(body?.sla || body)
        : readSla(prev);
      const nextAutoClose = body?.autoClose && wfRole === 'admin'
        ? sanitizeAutoCloseConfig({
            ...readAutoClose(prev),
            ...body.autoClose,
            rolloutAt: prevWs?.autoClose?.rolloutAt || Date.now(),
          })
        : readAutoClose(prev);
      const nextReminders = body?.reminders && wfRole === 'admin'
        ? sanitizeReminderConfig({ ...readReminders(prev), ...body.reminders })
        : readReminders(prev);
      let nextStageAccess = readStageAccess(prev);
      if (body?.stageAccess && typeof body.stageAccess === 'object') {
        if (wfRole !== 'admin') {
          return sendJson(req, res, 403, { error: 'فقط مدیر کل می‌تواند دسترسی مراحل کاربران را تغییر دهد.' });
        }
        const cleaned = {};
        for (const [k, list] of Object.entries(body.stageAccess)) {
          if (!Array.isArray(list)) continue;
          cleaned[String(k).trim()] = list.filter((s) => STAGE_ACCESS_KEYS.includes(s));
        }
        nextStageAccess = cleaned;
      }
      const next = {
        ...prev,
        publicPart: {
          ...(prev.publicPart || {}),
          workflowSettings: {
            ...prevWs,
            sla: nextSla,
            autoClose: nextAutoClose,
            reminders: nextReminders,
            stageAccess: nextStageAccess,
            updatedAt: Date.now(),
            updatedBy: user.email,
          },
        },
        rev: (prev.rev || 1) + 1,
        updatedAt: Date.now(),
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      auditLog.append({ event: 'workflow_settings_update', actor: user.email, role: user.role, ip: clientIp(req), detail: { sla: nextSla, autoClose: nextAutoClose } });
      return sendJson(req, res, 200, {
        ok: true,
        sla: nextSla,
        autoClose: { ...nextAutoClose, envEnabled: process.env.WORKFLOW_AUTOCLOSE === '1' },
        reminders: nextReminders,
        stageAccess: wfRole === 'admin' ? nextStageAccess : undefined,
        unassignedStages: wfRole === 'admin' ? computeUnassignedStages(nextStageAccess) : [],
        rev: next.rev,
      });
    }

    // ۲) اعلان‌های عمومی انبار (فقط اطلاعات محصول — بدون نام/شماره/آدرس/مبلغ مشتری)
    if (pathname === '/api/v1/workflow/broadcasts' && req.method === 'GET') {
      const db = readDb();
      const orders = getOrders(db);
      const broadcasts = [];
      for (const o of orders) {
        if (!o || o.archived) continue;
        const bc = o.workflow?.broadcast;
        if (!bc || !bc.active) continue;
        const isOwner = isOrderOwnedByUser(o, user);
        const tr = o.workflow?.takeoverRequest;
        broadcasts.push({
          id: bc.id,
          orderId: o.id,
          oc: bc.oc || o.oc || o.code || '',
          product: bc.product || o.product || '',
          color: bc.color || o.color || '',
          size: bc.size || o.size || '',
          qty: bc.qty || 1,
          reason: wfRole === 'packer' ? redactCustomerPiiForPacker(bc.reason || '') : (bc.reason || ''),
          note: wfRole === 'packer' ? redactCustomerPiiForPacker(bc.note || '') : (bc.note || ''),
          followUpDate: bc.followUpDate || '',
          responsibleSeller: bc.responsibleSeller || o.seller || 'نامشخص',
          photos: Array.isArray(bc.photos) ? bc.photos : [],
          stage: o.workflow.stage,
          stageLabel: WORKFLOW_STAGES[o.workflow.stage]?.label || o.workflow.stage,
          at: bc.at || 0,
          isMine: isOwner,
          pendingTakeover: tr && tr.status === 'pending' ? {
            requestedBy: tr.requestedBy,
            requestedById: tr.requestedById,
            requestedAt: tr.requestedAt,
            isMineRequest: Boolean(user.uid && tr.requestedById === user.uid),
          } : null,
        });
      }
      broadcasts.sort((a, b) => (b.at || 0) - (a.at || 0));
      return sendJson(req, res, 200, { ok: true, broadcasts });
    }

    // ۳) نمای کلی، شمارنده‌ها و هشدارهای تأخیر (فیلتر بر اساس نقش و مالکیت)
    if ((pathname === '/api/v1/workflow/overview' || pathname === '/api/v1/workflow/alerts') && req.method === 'GET') {
      const db = readDb();
      const sla = readSla(db);
      const now = Date.now();
      const orders = getOrders(db);
      const stageAccess = readStageAccess(db);
      const counts = { review: 0, pack: 0, reply: 0, shipped: 0, closed: 0, overdue: 0, takeovers: 0, broadcasts: 0 };
      const overdue = [];
      const takeovers = [];
      for (const o of orders) {
        if (!o || o.archived) continue;
        const wf = ensureOrderWorkflow(o, now);
        if (wf.broadcast?.active) counts.broadcasts += 1;
        if ((wfRole === 'admin' || wfRole === 'accountant') && wf.takeoverRequest?.status === 'pending') {
          counts.takeovers += 1;
          takeovers.push({
            orderId: o.id,
            oc: o.oc || o.code || '',
            product: o.product || '',
            currentSeller: o.seller || 'نامشخص',
            requestedBy: wf.takeoverRequest.requestedBy,
            requestedById: wf.takeoverRequest.requestedById,
            requestedAt: wf.takeoverRequest.requestedAt,
            note: wf.takeoverRequest.note || '',
          });
        }
        if (!isOrderVisibleToUser(o, user, stageAccess)) continue;
        const st = wf.stage;
        if (st === 'closed') counts.closed += 1;
        else {
          const tab = WORKFLOW_STAGES[st]?.tab || 'review';
          if (tab in counts) counts[tab] += 1;
        }
        const ov = computeOverdueInfo(o, sla, now);
        if (ov.overdue) {
          counts.overdue += 1;
          overdue.push({
            orderId: o.id,
            oc: o.oc || o.code || '',
            product: o.product || '',
            seller: o.seller || 'نامشخص',
            stage: st,
            stageLabel: WORKFLOW_STAGES[st]?.label || st,
            ageHours: ov.ageHours,
            limitHours: ov.limitHours,
            dueDate: ov.dueDate || '',
          });
        }
      }
      overdue.sort((a, b) => (b.ageHours || 0) - (a.ageHours || 0));
      return sendJson(req, res, 200, { ok: true, counts, overdue: overdue.slice(0, 100), takeovers, sla });
    }

    // ۳-ب) کارهای منتظر اقدام همین کاربر («اعلان شناور کار من») با رعایت کامل حریم هر نقش
    if (pathname === '/api/v1/workflow/my-tasks' && req.method === 'GET') {
      const db = readDb();
      const sla = readSla(db);
      const stageAccess = readStageAccess(db);
      const now = Date.now();
      const orders = getOrders(db);
      const items = [];
      for (const o of orders) {
        if (!o || o.archived) continue;
        const hadStoredStage = Boolean(o.workflow && o.workflow.stage);
        const wf = ensureOrderWorkflow(o, now);
        const st = wf.stage;
        if (st === 'closed') continue;

        let reason = '';
        let matches = false;
        const ov = computeOverdueInfo(o, sla, now);

        if (wfRole === 'packer') {
          if (st === 'awaiting_warehouse') {
            matches = true;
            reason = 'بررسی موجودی و تأیید اقلام';
          } else if (st === 'awaiting_warehouse_recheck') {
            matches = true;
            reason = 'بررسی مجدد موجودی پس از تغییر';
          } else if (st === 'ready_to_pack') {
            matches = true;
            reason = 'بسته‌بندی و ثبت ارسال';
          }
        } else if (wfRole === 'accountant') {
          if (st === 'awaiting_accounting_review') {
            matches = true;
            reason = 'بررسی مالی و تأیید رسید';
          } else if (st === 'pending_accounting_approval') {
            matches = true;
            reason = wf.proposedChange?.cancelRequested
              ? 'بررسی درخواست لغو سفارش'
              : 'بررسی مالی تغییر مدل سفارش';
          }
        } else if (wfRole === 'seller') {
          if (!isOrderVisibleToUser(o, user, stageAccess)) continue;
          if (['awaiting_warehouse', 'awaiting_warehouse_recheck'].includes(st) && userHasStageKey(user, 'stage_1_warehouse', stageAccess)) {
            matches = true;
            reason = st === 'awaiting_warehouse_recheck' ? 'بررسی مجدد اقلام در انبار' : 'بررسی موجودی و تأیید اقلام';
          } else if (['awaiting_accounting_review', 'pending_accounting_approval'].includes(st) && userHasStageKey(user, 'stage_2_accounting', stageAccess)) {
            matches = true;
            reason = st === 'pending_accounting_approval' ? 'بررسی تغییر یا درخواست لغو سفارش' : 'بررسی مالی و تأیید سفارش';
          } else if (st === 'ready_to_pack' && userHasStageKey(user, 'stage_3_shipping', stageAccess)) {
            matches = true;
            reason = 'بسته‌بندی و ثبت ارسال';
          } else if (st === 'with_seller') {
            matches = true;
            reason = wf.rejectReason
              ? `برگشت انبار: ${String(wf.rejectReason).slice(0, 60)}`
              : 'برگشت انبار؛ هماهنگی با مشتری';
          } else if (st === 'awaiting_seller_reply') {
            matches = true;
            reason = 'پیگیری و پاسخ به یادداشت انبار';
          } else if (st === 'on_hold_deposit') {
            matches = true;
            reason = 'پیگیری تکمیل تسویه / بیعانه';
          }
        } else if (wfRole === 'admin') {
          // سفارش‌های قدیمیِ بدون مرحله‌ی گردش کار (ادغام‌شده) در «کار من» مدیر نمی‌آیند
          if (!hadStoredStage) continue;
          if (ov.overdue) {
            matches = true;
            const stLabel = WORKFLOW_STAGES[st]?.label || st;
            const toFa = (v) => String(v ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
            reason = `دیرکرد در مرحله «${stLabel}» (${toFa(ov.ageHours)} از ${toFa(ov.limitHours)} ساعت)`;
          } else if (st === 'awaiting_accounting_review') {
            matches = true;
            reason = 'در انتظار تأیید مالی';
          } else if (st === 'pending_accounting_approval') {
            matches = true;
            reason = wf.proposedChange?.cancelRequested
              ? 'بررسی درخواست لغو سفارش'
              : 'بررسی مالی تغییر مدل سفارش';
          } else if (st === 'awaiting_warehouse_recheck') {
            matches = true;
            reason = 'بررسی مجدد موجودی پس از تغییر';
          } else if (st === 'with_seller') {
            matches = true;
            reason = wf.rejectReason
              ? `برگشت انبار: ${String(wf.rejectReason).slice(0, 60)}`
              : 'برگشت انبار؛ هماهنگی با مشتری';
          } else if (st === 'on_hold_deposit') {
            matches = true;
            reason = 'پیگیری تکمیل تسویه / بیعانه';
          }
        }

        if (!matches) continue;
        const safeOrder = sanitizeOrderOut(o, stageAccess);
        const stageEnteredAt = Number(wf.stageEnteredAt || o.createdAt || now);
        const waitingMs = Math.max(0, now - stageEnteredAt);
        const safeReason = wfRole === 'packer' ? redactCustomerPiiForPacker(reason) : reason;

        items.push({
          orderId: o.id,
          oc: o.oc || o.code || '',
          stage: st,
          stageLabel: WORKFLOW_STAGES[st]?.label || st,
          customerName: safeOrder.customerName || 'مشتری',
          city: safeOrder.city || '',
          product: safeOrder.product || '',
          reason: safeReason,
          stageEnteredAt,
          waitingMs,
          overdue: Boolean(ov.overdue),
          kind: ov.overdue ? 'overdue' : 'review',
          ageHours: ov.ageHours,
          limitHours: ov.limitHours,
          order: safeOrder,
        });
      }

      items.sort((a, b) => {
        if (Boolean(a.overdue) !== Boolean(b.overdue)) return a.overdue ? -1 : 1;
        return (b.waitingMs || 0) - (a.waitingMs || 0);
      });

      return sendJson(req, res, 200, {
        ok: true,
        role: wfRole,
        count: items.length,
        items: items.slice(0, 50),
      });
    }

    // ۴) آپلود امن پیوست گردش‌کار
    if (pathname === '/api/v1/workflow/attachments' && req.method === 'POST') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const orderId = String(body?.orderId || '').trim();
      const db = readDb();
      const order = getOrders(db).find((o) => o && String(o.id) === orderId);
      if (!order) return sendJson(req, res, 404, { error: 'سفارش یافت نشد.' });
      const saved = workflowAttachments.saveAttachment({
        dataBase64: body?.dataBase64,
        fileName: body?.fileName,
        kind: body?.kind,
        hideFromPacker: Boolean(body?.hideFromPacker),
        order,
        user,
      });
      if (!saved.ok) {
        if (saved.status === 403) {
          auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: `wf_att_upload:${orderId}:${body?.kind}`, ip: clientIp(req) });
        }
        return sendJson(req, res, saved.status || 400, { error: saved.error });
      }
      auditLog.append({
        event: 'workflow_attachment_upload',
        actor: user.email,
        role: user.role,
        target: saved.attachment.id,
        ip: clientIp(req),
        detail: { orderId, kind: saved.attachment.kind, size: saved.attachment.size },
      });
      return sendJson(req, res, 201, { ok: true, attachment: saved.attachment });
    }

    // ۵) دانلود امن پیوست گردش‌کار
    const wfAttMatch = pathname.match(/^\/api\/v1\/workflow\/attachments\/([A-Za-z0-9_-]+)$/);
    if (wfAttMatch && req.method === 'GET') {
      const attId = wfAttMatch[1];
      const db = readDb();
      const orders = getOrders(db);
      const found = workflowAttachments.getAttachmentForUser(
        attId,
        user,
        (oid) => orders.find((o) => o && String(o.id) === String(oid)) || null
      );
      if (!found.ok) {
        if (found.status === 403) {
          auditLog.append({ event: 'wf_attachment_forbidden', actor: user.email, role: user.role, target: attId, ip: clientIp(req) });
        }
        return sendJson(req, res, found.status || 404, { error: found.error });
      }
      const { record, filePath } = found;
      const disp = record.mime.startsWith('image/') ? 'inline' : 'attachment';
      const safeEncodedName = encodeURIComponent(record.fileName || 'file');
      res.writeHead(200, {
        'Content-Type': record.mime,
        'Content-Length': record.size,
        'Content-Disposition': `${disp}; filename*=UTF-8''${safeEncodedName}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'private, no-store',
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    // ۶) دریافت پرونده گردش‌کار یک سفارش
    const wfOrdGetMatch = pathname.match(/^\/api\/v1\/workflow\/orders\/([^/]+)$/);
    if (wfOrdGetMatch && req.method === 'GET') {
      const orderId = decodeURIComponent(wfOrdGetMatch[1]);
      const db = readDb();
      const ord = getOrders(db).find((o) => o && String(o.id) === orderId);
      if (!ord) return sendJson(req, res, 404, { error: 'سفارش یافت نشد.' });
      const stageAccessMap = readStageAccess(db);
      if (!isOrderVisibleToUser(ord, user, stageAccessMap)) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: `wf_order:${orderId}`, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه مشاهده این پرونده را ندارید.' });
      }
      const sla = readSla(db);
      const wf = ensureOrderWorkflow(ord);
      const safeOrder = sanitizeOrderOut({ ...ord, workflow: wf }, stageAccessMap);
      const canSeeTotals =
        wfRole === 'admin' ||
        wfRole === 'seller' ||
        (wfRole === 'accountant' && isAccountingStageOrLater(wf.stage));
      return sendJson(req, res, 200, {
        ok: true,
        order: safeOrder,
        workflow: safeOrder.workflow,
        totals: canSeeTotals ? computeOrderTotalsServer(ord) : undefined,
        overdue: computeOverdueInfo({ ...ord, workflow: wf }, sla),
      });
    }

    // ۷) انتقال وضعیت با قفل نسخه خوش‌بینانه wfVersion و تاریخچه تغییرناپذیر
    const wfTransMatch = pathname.match(/^\/api\/v1\/workflow\/orders\/([^/]+)\/transition$/);
    if (wfTransMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(wfTransMatch[1]);
      const body = await readJsonBody(req, 256 * 1024);
      const prev = readDb();
      const orders = [...getOrders(prev)];
      const idx = orders.findIndex((o) => o && String(o.id) === orderId);
      if (idx < 0) return sendJson(req, res, 404, { error: 'سفارش یافت نشد.' });

      const stageAccessMap = readStageAccess(prev);
      const verifiedAtts = workflowAttachments.resolveMetaByIds(body?.attachmentIds, orderId);
      const resTr = applyWorkflowTransition(orders[idx], body || {}, user, {
        verifiedAttachments: verifiedAtts,
        stageAccessMap,
      });
      if (!resTr.ok) {
        if (resTr.status === 403) {
          auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: `wf_transition:${orderId}:${body?.action}`, ip: clientIp(req) });
        }
        return sendJson(req, res, resTr.status || 400, {
          error: resTr.error,
          ...(resTr.code ? { code: resTr.code } : {}),
          ...(resTr.serverWfVersion ? { serverWfVersion: resTr.serverWfVersion } : {}),
        });
      }

      orders[idx] = resTr.order;
      const next = {
        ...prev,
        publicPart: {
          ...(prev.publicPart || {}),
          orders,
        },
        rev: (prev.rev || 1) + 1,
        updatedAt: Date.now(),
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      auditLog.append({
        event: 'workflow_transition',
        actor: user.email,
        role: user.role,
        target: orderId,
        ip: clientIp(req),
        detail: {
          action: body?.action,
          fromStage: resTr.fromStage,
          toStage: resTr.toStage,
          wfVersion: resTr.order.workflow.wfVersion,
        },
      });
      try {
        livePublishWorkflow({
          id: resTr.event.id,
          kind: resTr.broadcastCreated ? 'broadcast' : 'transition',
          orderId,
          oc: resTr.order.oc || resTr.order.code || '',
          stage: resTr.toStage,
          stageLabel: WORKFLOW_STAGES[resTr.toStage]?.label || resTr.toStage,
          seller: resTr.order.seller || 'نامشخص',
          sellerUserId: resTr.order.sellerUserId || '',
          broadcast: resTr.broadcastCreated,
          product: resTr.order.product || '',
          reason: resTr.event.reason || '',
          actor: user.name || user.email,
          actorId: user.uid || '',
          preview: resTr.event.note || resTr.event.reason || '',
        });
      } catch { /* خطای رویداد زنده نباید ثبت اصلی را متوقف کند */ }
      // آمادست: بعد از تأیید انباردار (خروج از «منتظر بررسی انبار» به مرحله بعد) سفارش خودکار به آمادست می‌رود.
      // خاموش کردن: AMADAST_AUTO_SEND=0
      if (
        process.env.AMADAST_AUTO_SEND !== '0' &&
        resTr.fromStage === 'awaiting_warehouse' &&
        (resTr.toStage === 'awaiting_accounting_review' || resTr.toStage === 'ready_to_pack') &&
        amadastIsConfigured()
      ) {
        amadastSendOrder(orderId, { email: 'amadast-auto', role: 'system' }).catch(() => {});
      }
      const safeOrder = sanitizeOrderOut(resTr.order, stageAccessMap);
      const safeEvent = Array.isArray(safeOrder.workflow?.events)
        ? safeOrder.workflow.events[safeOrder.workflow.events.length - 1]
        : resTr.event;
      return sendJson(req, res, 200, {
        ok: true,
        rev: next.rev,
        order: safeOrder,
        workflow: safeOrder.workflow,
        event: safeEvent,
      });
    }

    // ۸) درخواست «من پیگیری می‌کنم» توسط فروشنده
    const wfTakeReqMatch = pathname.match(/^\/api\/v1\/workflow\/orders\/([^/]+)\/takeover-request$/);
    if (wfTakeReqMatch && req.method === 'POST') {
      if (wfRole !== 'seller' && wfRole !== 'admin' && wfRole !== 'accountant') {
        return sendJson(req, res, 403, { error: 'فقط فروشنده می‌تواند درخواست پیگیری ثبت کند.' });
      }
      const orderId = decodeURIComponent(wfTakeReqMatch[1]);
      const body = await readJsonBody(req, 16 * 1024);
      const prev = readDb();
      const orders = [...getOrders(prev)];
      const idx = orders.findIndex((o) => o && String(o.id) === orderId);
      if (idx < 0) return sendJson(req, res, 404, { error: 'سفارش یافت نشد.' });
      const ord = orders[idx];
      const wf = ensureOrderWorkflow(ord);
      if (!wf.broadcast?.active) {
        return sendJson(req, res, 400, { error: 'اعلان فعالی از انبار برای این سفارش ثبت نشده است.' });
      }
      if (isOrderOwnedByUser(ord, user)) {
        return sendJson(req, res, 400, { error: 'این سفارش هم‌اکنون متعلق به شماست.' });
      }
      const now = Date.now();
      const reqObj = {
        status: 'pending',
        requestedBy: String(user.name || user.email || '').slice(0, 80),
        requestedById: String(user.uid || user.id || '').slice(0, 80),
        requestedByEmail: String(user.email || '').slice(0, 120),
        note: String(body?.note || '').trim().slice(0, 300),
        requestedAt: now,
      };
      const ev = {
        id: `wfe_${crypto.randomBytes(8).toString('hex')}`,
        at: now,
        actor: reqObj.requestedBy,
        actorId: reqObj.requestedById,
        actorRole: wfRole,
        action: 'takeover_request',
        fromStage: wf.stage,
        toStage: wf.stage,
        reason: 'درخواست پیگیری توسط فروشنده دیگر',
        note: reqObj.note,
        attachments: [],
      };
      orders[idx] = {
        ...ord,
        updatedAt: now,
        workflow: {
          ...wf,
          wfVersion: wf.wfVersion + 1,
          takeoverRequest: reqObj,
          events: [...wf.events, ev],
        },
      };
      const next = {
        ...prev,
        publicPart: { ...(prev.publicPart || {}), orders },
        rev: (prev.rev || 1) + 1,
        updatedAt: now,
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      auditLog.append({ event: 'workflow_takeover_request', actor: user.email, role: user.role, target: orderId, ip: clientIp(req) });
      try {
        livePublishWorkflow({
          id: ev.id,
          kind: 'takeover_request',
          orderId,
          oc: ord.oc || ord.code || '',
          stage: wf.stage,
          stageLabel: WORKFLOW_STAGES[wf.stage]?.label || wf.stage,
          product: ord.product || '',
          actor: reqObj.requestedBy,
          actorId: reqObj.requestedById,
          roles: ['admin', 'accountant'],
          preview: `${reqObj.requestedBy} درخواست پیگیری سفارش ${ord.product || ''} را ثبت کرد`,
        });
      } catch { /* ignore */ }
      return sendJson(req, res, 200, { ok: true, rev: next.rev, takeoverRequest: { status: 'pending', requestedBy: reqObj.requestedBy, requestedAt: now } });
    }

    // ۹) تأیید یا رد درخواست «من پیگیری می‌کنم» توسط مدیر یا حسابدار
    const wfTakeDecMatch = pathname.match(/^\/api\/v1\/workflow\/orders\/([^/]+)\/takeover-decide$/);
    if (wfTakeDecMatch && req.method === 'POST') {
      if (wfRole !== 'admin' && wfRole !== 'accountant') {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'فقط مدیر یا حسابدار می‌تواند انتقال مسئولیت را تأیید یا رد کند.' });
      }
      const orderId = decodeURIComponent(wfTakeDecMatch[1]);
      const body = await readJsonBody(req, 16 * 1024);
      const approve = Boolean(body?.approve);
      const decideNote = String(body?.note || '').trim().slice(0, 300);
      const prev = readDb();
      const orders = [...getOrders(prev)];
      const idx = orders.findIndex((o) => o && String(o.id) === orderId);
      if (idx < 0) return sendJson(req, res, 404, { error: 'سفارش یافت نشد.' });
      const ord = orders[idx];
      const wf = ensureOrderWorkflow(ord);
      const tr = wf.takeoverRequest;
      if (!tr || tr.status !== 'pending') {
        return sendJson(req, res, 400, { error: 'درخواست پیگیری معلقی برای این سفارش وجود ندارد.' });
      }
      const now = Date.now();
      const ev = {
        id: `wfe_${crypto.randomBytes(8).toString('hex')}`,
        at: now,
        actor: String(user.name || user.email || '').slice(0, 80),
        actorId: String(user.uid || user.id || '').slice(0, 80),
        actorRole: wfRole,
        action: approve ? 'takeover_approved' : 'takeover_rejected',
        fromStage: wf.stage,
        toStage: wf.stage,
        reason: approve ? `واگذاری مسئولیت به ${tr.requestedBy}` : `رد درخواست پیگیری ${tr.requestedBy}`,
        note: decideNote,
        attachments: [],
      };
      orders[idx] = {
        ...ord,
        ...(approve ? { seller: tr.requestedBy, sellerUserId: tr.requestedById } : {}),
        updatedAt: now,
        workflow: {
          ...wf,
          wfVersion: wf.wfVersion + 1,
          takeoverRequest: { ...tr, status: approve ? 'approved' : 'rejected', decidedAt: now, decidedBy: user.name || user.email, decideNote },
          events: [...wf.events, ev],
        },
      };
      const next = {
        ...prev,
        publicPart: { ...(prev.publicPart || {}), orders },
        rev: (prev.rev || 1) + 1,
        updatedAt: now,
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      auditLog.append({ event: approve ? 'workflow_takeover_approved' : 'workflow_takeover_rejected', actor: user.email, role: user.role, target: orderId, ip: clientIp(req), detail: { to: tr.requestedBy } });
      try {
        livePublishWorkflow({
          id: ev.id,
          kind: approve ? 'takeover_approved' : 'takeover_rejected',
          orderId,
          oc: ord.oc || ord.code || '',
          stage: wf.stage,
          stageLabel: WORKFLOW_STAGES[wf.stage]?.label || wf.stage,
          seller: approve ? tr.requestedBy : ord.seller || 'نامشخص',
          sellerUserId: approve ? tr.requestedById : ord.sellerUserId || '',
          product: ord.product || '',
          actor: user.name || user.email,
          actorId: user.uid || '',
          preview: ev.reason,
        });
      } catch { /* ignore */ }
      const safeDecOrder = sanitizeOrderOut(orders[idx], readStageAccess(next));
      return sendJson(req, res, 200, { ok: true, rev: next.rev, order: safeDecOrder, approved: approve });
    }

    return sendJson(req, res, 404, { error: 'مسیر گردش‌کار یافت نشد.' });
  }

  // ---- مرحله ۳ (#8): گزارش مدیریتی پرسنل (فقط مدیر کل یا مجوز صریح analytics.staff) ----
  // گزارش رویداد کلیدها از وب/اپ (هر کاربر واردشده؛ فقط شمارش، بدون محتوای کاربر)
  if (pathname === '/api/v1/supervisor/client-events' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' });
    const body = await readJsonBody(req, 32768);
    const accepted = supervisor.recordClientEvents(body?.events, user.role);
    if (Array.isArray(body?.mediaEvents)) {
      for (const mv of body.mediaEvents.slice(0, 20)) {
        supervisor.recordMediaEvent(mv);
      }
    }
    if (body?.sync && typeof body.sync === 'object') {
      supervisor.recordSyncEvent(body.sync);
    }
    return sendJson(req, res, 200, { ok: true, accepted });
  }

  if ((pathname === '/api/v1/analytics/staff-report' || pathname === '/api/v1/analytics/staff-report/csv') && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!canViewStaffReport(user)) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'دسترسی به گزارش مدیریتی پرسنل فقط برای مدیر کل یا دارای مجوز است.' });
    }
    const qs = new URL(req.url || '/', 'http://localhost').searchParams;
    const period = normalizeReportPeriod(qs.get('period') || 'week');
    const win = getPeriodWindow(period);
    const db = readDb();
    const report = computeStaffManagementReport(db, {
      accountsUsers: accounts.listUsers(),
      period,
      auditEntries: auditLog.readRange({ sinceMs: win.prevStart, untilMs: win.curEnd }),
      baleLinks: baleLinks.listLinks(),
    });
    if (pathname.endsWith('/csv')) {
      const csv = toStaffReportCsv(report);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="staff-report-${period}.csv"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }
    return sendJson(req, res, 200, { ok: true, report });
  }

  if (pathname.startsWith('/api/v1/telefonchy/') && pathname !== '/api/v1/telefonchy/') {
    const sub = pathname.slice('/api/v1/telefonchy/'.length);
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!hasRouteRole(user, `${req.method}:/api/v1/telefonchy/${sub}`)) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه این کار را ندارد.' });
    }
    try {
      if (sub === 'config' && req.method === 'GET') {
        const c = readTelefonchyCfg();
        return sendJson(req, res, 200, { configured: Boolean(c.token), serviceId: c.serviceId, operators: c.operators, defaultOperator: c.defaultOperator });
      }
      if (sub === 'config' && req.method === 'PUT') {
        const body = await readJsonBody(req, 8 * 1024);
        const token = String(body.token || '').trim().slice(0, 200);
        const serviceId = String(body.serviceId || '').trim().slice(0, 80);
        const prev = readTelefonchyCfg();
        let operators = prev.operators;
        if (body.operators && typeof body.operators === 'object') {
          operators = {};
          for (const [k, v] of Object.entries(body.operators).slice(0, 40)) {
            const key = cdrPhoneDigits(k).slice(0, 20);
            const name = String(v || '').trim().slice(0, 60);
            if (key && name) operators[key] = name;
          }
        }
        const defaultOperator = body.defaultOperator ? String(body.defaultOperator).trim().slice(0, 60) : prev.defaultOperator;
        fs.writeFileSync(TELEFONCHY_CFG_FILE, JSON.stringify({ token: token || prev.token, serviceId: serviceId || prev.serviceId, operators, defaultOperator }), { mode: 0o600 });
        return sendJson(req, res, 200, { ok: true, configured: Boolean(token || prev.token) });
      }
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const callId = cleanCallIdParam(reqUrl.searchParams.get('call_id'));
      if (!callId) return sendJson(req, res, 400, { error: 'شناسه تماس نامعتبر است.' });
      if (sub === 'call' && req.method === 'GET') {
        const data = await telefonchyFetch(`/call?call_id=${encodeURIComponent(callId)}`);
        return sendJson(req, res, 200, data);
      }
      if (sub === 'audio' && req.method === 'GET') {
        const kind = reqUrl.searchParams.get('kind') === 'voicemail' ? 'voicemail' : 'call';
        const asDownload = reqUrl.searchParams.get('download') === '1';
        const detail = await telefonchyFetch(`/call?call_id=${encodeURIComponent(callId)}`);
        const vmObj = findDeepKey(detail, ['voicemail', 'voicemail_data', 'voice_mail']);
        const fileId = kind === 'voicemail'
          ? String(
              (vmObj && typeof vmObj === 'object' ? findDeepKey(vmObj, ['file_id', 'voice_file_id', 'record_id']) : '') ||
              findDeepKey(detail, ['voicemail_file_id', 'voice_file_id', 'voicemail_id']) ||
              findDeepKey(detail, ['file_id'])
            ).trim().slice(0, 120)
          : String(findDeepKey(detail, ['file_id', 'file_record', 'record_id'])).trim().slice(0, 120);
        const cuid = String(findDeepKey(detail, ['cuid', 'call_id', 'unique_id']) || callId).trim().slice(0, 120);
        if (!fileId) {
          return sendJson(req, res, 404, {
            error: kind === 'voicemail'
              ? 'برای این تماس پیام صندوق صوتی ثبت نشده است.'
              : 'برای این تماس فایل صوتی ضبط نشده است.',
          });
        }
        const upstreamPath = kind === 'voicemail'
          ? `/calls/voicemail/voice?file_id=${encodeURIComponent(fileId)}`
          : `/calls/record?file_id=${encodeURIComponent(fileId)}&cuid=${encodeURIComponent(cuid)}`;
        const audio = await telefonchyFetch(upstreamPath, { binary: true });
        setCommonHeaders(req, res);
        const safeAudioName = `telefonchy-${kind}-${callId.replace(/[^A-Za-z0-9._-]/g, '_')}.mp3`;
        const outHeaders = {
          'Content-Type': /^audio\//i.test(audio.type) ? audio.type : 'audio/mpeg',
          'Content-Length': audio.buf.length,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        };
        if (asDownload) {
          outHeaders['Content-Disposition'] = `attachment; filename="${safeAudioName}"`;
        }
        res.writeHead(200, outHeaders);
        res.end(audio.buf);
        return;
      }
      return sendJson(req, res, 405, { error: 'روش درخواست مجاز نیست.' });
    } catch (e) {
      return sendJson(req, res, e?.status || 502, { error: e?.message || 'ارتباط با تلفنچی ناموفق بود.' });
    }
  }

  // ───── آمادست ─────
  if (pathname === '/api/v1/amadast/status' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' });
    if (!hasRouteRole(user, 'GET:/api/v1/amadast/status')) return sendJson(req, res, 403, { error: 'دسترسی ندارید.' });
    return sendJson(req, res, 200, { ok: true, configured: amadastIsConfigured() });
  }
  if (pathname === '/api/v1/amadast/stores' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' });
    if (!hasRouteRole(user, 'GET:/api/v1/amadast/stores')) return sendJson(req, res, 403, { error: 'دسترسی ندارید.' });
    if (!amadastConfig().token) return sendJson(req, res, 503, { error: 'کلید آمادست (AMADAST_TOKEN) هنوز تنظیم نشده است.' });
    try {
      const r = await amadastClient().listStores();
      if (!r?.ok) return sendJson(req, res, 502, { error: String(r?.error || 'خطا در آمادست').slice(0, 300) });
      const list = (Array.isArray(r.data) ? r.data : (r.data?.data || [])).slice(0, 50).map((x) => ({ id: x.id, title: String(x.title || '').slice(0, 80), type: x.type ?? null }));
      return sendJson(req, res, 200, { ok: true, stores: list });
    } catch { return sendJson(req, res, 502, { error: 'ارتباط با آمادست ناموفق بود.' }); }
  }
  const amdSendMatch = pathname.match(/^\/api\/v1\/amadast\/orders\/([^/]+)\/send$/);
  if (amdSendMatch && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' });
    if (!hasRouteRole(user, 'POST:/api/v1/amadast/orders/send')) return sendJson(req, res, 403, { error: 'دسترسی ندارید.' });
    const orderId = decodeURIComponent(amdSendMatch[1]);
    const dbNow = readDb();
    const ord = getOrders(dbNow).find((o) => o && String(o.id) === orderId);
    if (ord && normalizeRoleName(user) === 'staff' && !isOrderVisibleToUser(ord, user)) {
      return sendJson(req, res, 403, { error: 'این سفارش متعلق به شما نیست.' });
    }
    try {
      const r = await amadastSendOrder(orderId, user);
      if (r.status !== 200) return sendJson(req, res, r.status, { error: r.error, ...(r.errors ? { errors: r.errors } : {}) });
      return sendJson(req, res, 200, { ok: true, amadast: amadastPublicState(r.order) });
    } catch (e) {
      return sendJson(req, res, 502, { error: 'ارتباط با آمادست ناموفق بود.' });
    }
  }
  if (pathname === '/api/v1/amadast/sync' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا وارد شوید.' });
    if (!hasRouteRole(user, 'POST:/api/v1/amadast/sync')) return sendJson(req, res, 403, { error: 'دسترسی ندارید.' });
    try {
      const r = await amadastSyncTracking(user);
      if (r.status !== 200) return sendJson(req, res, r.status, { error: r.error });
      return sendJson(req, res, 200, { ok: true, updated: r.updated, checked: r.checked });
    } catch (e) {
      return sendJson(req, res, 502, { error: 'ارتباط با آمادست ناموفق بود.' });
    }
  }

  if (pathname === '/api/v1/link-orders' && req.method === 'POST') {
    if (!checkLinkRateLimit(req)) {
      res.setHeader('Retry-After', String(Math.ceil(LINK_RATE_WINDOW_MS / 1000)));
      return sendJson(req, res, 429, { error: 'تعداد درخواست‌های ثبت سفارش بیش از حد مجاز است. کمی بعد تلاش کنید.' });
    }
    const toLatin = (v) => String(v ?? '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const parseSrvAmt = (v) => {
      const c = toLatin(v).replace(/\u066B/g, '.').replace(/\u2212/g, '-').replace(/[\u066C\u060C,\s]+/g, '');
      const n = Number(c);
      return c && Number.isFinite(n) ? n : 0;
    };
    const body = await readJsonBody(req, MAX_LINK_BODY_BYTES);
    const name = cleanStr(body.name, 80);
    const phone = cleanStr(toLatin(body.phone), 24);
    const product = cleanStr(body.product, 160);
    const amount = parseSrvAmt(body.amount);

    if (!name || !phone || !product) {
      return sendJson(req, res, 400, { error: 'نام، شماره تماس و محصول الزامی است.' });
    }
    if (!Number.isFinite(amount) || amount < 0 || amount > 50_000_000_000) {
      return sendJson(req, res, 400, { error: 'مبلغ نامعتبر است.' });
    }

    const photo = body.photo || '';
    const receipt = body.receipt || '';
    const images = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
    if (
      !isValidLinkImageDataUrl(photo) ||
      !isValidLinkImageDataUrl(receipt) ||
      images.some((img) => !isValidLinkImageDataUrl(img))
    ) {
      return sendJson(req, res, 400, { error: 'فرمت یا حجم تصویر پیوست نامعتبر است (فقط JPEG/PNG/WebP مجاز است).' });
    }

    const db = readDb();
    const list = Array.isArray(db.publicPart?.linkOrders) ? [...db.publicPart.linkOrders] : [];
    const newItem = {
      id: `lnk_${crypto.randomBytes(16).toString('hex')}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      name,
      phone,
      city: cleanStr(body.city, 40),
      address: cleanStr(body.address, 260),
      postal_code: cleanStr(body.postal_code || body.postalCode, 14),
      product,
      color: cleanStr(body.color, 40),
      size: cleanStr(body.size, 24),
      amount: Math.round(amount),
      seller: cleanStr(body.seller || body.s, 40),
      note: cleanStr(body.note, 300),
      photo,
      receipt,
      images,
      status: 'new',
    };
    const pending = list.filter((l) => l?.status === 'new' && !l.deletedAt).length;
    if (pending >= LINK_MAX_PENDING || JSON.stringify(list).length + JSON.stringify(newItem).length > LINK_MAX_TOTAL_BYTES) {
      return sendJson(req, res, 429, { error: 'ظرفیت دریافت سفارش آنلاین پر است. با فروشگاه تماس بگیرید.' });
    }
    list.unshift(newItem);

    const next = {
      ...db,
      publicPart: { ...(db.publicPart || {}), linkOrders: list },
      rev: (db.rev || 1) + 1,
      updatedAt: Date.now(),
    };
    writeDbAtomic(next);
    return sendJson(req, res, 201, { ok: true, id: newItem.id, createdAt: newItem.createdAt });
  }

  // Authenticated read of link orders
  if (pathname === '/api/v1/link-orders' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/link-orders')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه مشاهده سفارش‌های آنلاین را ندارد.' });
    }
    const db = readDb();
    const rawLinks = Array.isArray(db.publicPart?.linkOrders) ? db.publicPart.linkOrders : [];
    const packerMode = isPackerUser(user);
    const sellerScoped = normalizeRoleName(user) === 'staff' && !packerMode;
    const scopedLinks = sellerScoped
      ? rawLinks.filter((item) => item && (isOrderVisibleToUser(item, user) || (!item.seller && !item.sellerUserId)))
      : rawLinks;
    const maskOpts = getMaskOptionsForRole(user);
    const safeLinks = packerMode || maskOpts.maskPhone || maskOpts.maskAddress
      ? scopedLinks.map((item) => sanitizeLinkOrderForRole(item, user))
      : scopedLinks;
    return sendJson(req, res, 200, {
      ok: true,
      linkOrders: safeLinks,
    });
  }

  // فهرست عمومی محصولات (فقط نام، کد، دسته و قیمت فروش — بدون قیمت خرید، سود یا تأمین‌کننده)
  if (pathname === '/api/v1/products/public' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/products/public')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه مشاهده محصولات را ندارد.' });
    }
    const db = readDb();
    const catalog = Array.isArray(db.privatePart?.accData?.productCatalog)
      ? db.privatePart.accData.productCatalog
      : [];
    return sendJson(req, res, 200, {
      ok: true,
      items: filterPublicProductCatalog(catalog),
    });
  }

  // منبع واحد فهرست همکاران فعال (برای همه‌ی کاربران واردشده، بدون ایمیل؛ مدیر کل همیشه در لیست است)
  if (pathname === '/api/v1/team/directory' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/team/directory')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه مشاهده فهرست همکاران را ندارد.' });
    }
    const seen = new Set();
    const people = [];
    const pushPerson = (raw) => {
      const name = String(raw?.name || '').replace(/\s+/g, ' ').trim();
      const key = normalizePersonName(name);
      if (!name || !key || seen.has(key)) return;
      seen.add(key);
      people.push({
        name,
        title: String(raw?.title || '').replace(/\s+/g, ' ').trim(),
        role: String(raw?.role || 'staff').trim().toLowerCase() || 'staff',
        roleKey: String(raw?.roleKey || raw?.role || 'staff').trim().toLowerCase() || 'staff',
        lastSeenAt: Number(raw?.lastSeenAt) || 0,
      });
    };
    pushPerson({
      name: ENV_ROLE_NAMES.admin,
      title: 'مدیر کل',
      role: 'admin',
      roleKey: 'admin',
      lastSeenAt: envLastSeen.get('admin') || 0,
    });
    const lastSeenByUser = new Map();
    for (const ss of accounts.listSessions()) {
      lastSeenByUser.set(ss.userId, Math.max(lastSeenByUser.get(ss.userId) || 0, Number(ss.lastSeenAt) || 0));
    }
    for (const u of accounts.listUsers()) {
      if (!u || u.status !== 'active') continue;
      pushPerson({
        name: u.name,
        title: u.title || '',
        role: u.role || 'staff',
        roleKey: u.perms?.roleKey || u.role || 'staff',
        lastSeenAt: lastSeenByUser.get(u.id) || 0,
      });
    }
    return sendJson(req, res, 200, { ok: true, people });
  }

  // کاتالوگ کامل محصولات (شامل قیمت خرید و تاریخچه — صرفاً مدیر و حسابدار با مجوز accounting.view)
  if (pathname === '/api/v1/products' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!canRole(user, 'accounting', 'view')) {
      return sendJson(req, res, 403, { error: 'دسترسی به قیمت خرید و سود محصولات فقط برای مدیر و حسابدار مجاز است.' });
    }
    const db = readDb();
    const catalog = Array.isArray(db.privatePart?.accData?.productCatalog)
      ? db.privatePart.accData.productCatalog
      : [];
    return sendJson(req, res, 200, {
      ok: true,
      items: catalog,
    });
  }

  // ---- تغییر ۱۳: مدیریت امن عکس محصولات (ذخیره خارج از وب‌روت با احراز هویت و مجوز مجزا) ----
  if (pathname === '/api/v1/products/photos' || pathname.startsWith('/api/v1/products/photos/')) {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    const url = new URL(req.url || '/', 'http://localhost');

    // آمار فضای دیسک عکس‌ها — فقط مدیر کل
    if (pathname === '/api/v1/products/photos/stats' && req.method === 'GET') {
      if (normalizeRoleName(user) !== 'admin') {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'مشاهده آمار فضای عکس‌ها فقط برای مدیر کل مجاز است.' });
      }
      return sendJson(req, res, 200, { ok: true, stats: productPhotos.getStats() });
    }

    // نقشه کاور همه محصولات دارای عکس (برای نمایش تنبل تصویر بندانگشتی)
    if (pathname === '/api/v1/products/photos/covers' && req.method === 'GET') {
      if (!canProductPhoto(user, 'view')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه مشاهده عکس محصولات را ندارید.' });
      }
      return sendJson(req, res, 200, { ok: true, covers: productPhotos.listCoverMap() });
    }

    // دانلود ZIP همه‌ی عکس‌های یک محصول با کیفیت انتخابی
    if (pathname === '/api/v1/products/photos/zip' && req.method === 'GET') {
      if (!canProductPhoto(user, 'view')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه دانلود عکس محصولات را ندارید.' });
      }
      const productKey = url.searchParams.get('productKey') || '';
      const quality = url.searchParams.get('quality') || 'original';
      const zipRes = productPhotos.buildProductZip(productKey, quality);
      if (!zipRes.ok) return sendJson(req, res, zipRes.status || 404, { error: zipRes.error });
      auditLog.append({
        event: 'product_photo_zip_download',
        actor: user.email,
        role: user.role,
        target: productKey,
        ip: clientIp(req),
        detail: { quality, size: zipRes.buffer.length },
      });
      const safeEncoded = encodeURIComponent(zipRes.zipName);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipRes.buffer.length,
        'Content-Disposition': `attachment; filename*=UTF-8''${safeEncoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'private, no-store',
      });
      res.end(zipRes.buffer);
      return;
    }

    // فهرست عکس‌های یک محصول
    if (pathname === '/api/v1/products/photos' && req.method === 'GET') {
      if (!canProductPhoto(user, 'view')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه مشاهده عکس محصولات را ندارید.' });
      }
      const productKey = url.searchParams.get('productKey') || '';
      return sendJson(req, res, 200, { ok: true, photos: productPhotos.listPhotos(productKey) });
    }

    // آپلود عکس جدید (حداکثر ۱۰ عکس در محصول، ۲۰ مگابایت هر عکس، بررسی واقعی محتوا)
    if (pathname === '/api/v1/products/photos' && req.method === 'POST') {
      if (!canProductPhoto(user, 'edit')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه افزودن یا ویرایش عکس محصولات را ندارید.' });
      }
      const body = await readJsonBody(req, 36 * 1024 * 1024);
      const added = productPhotos.addPhoto({
        productKey: body.productKey,
        productName: body.productName,
        productCode: body.productCode,
        fileName: body.fileName,
        dataBase64: body.dataBase64,
        variants: body.variants && typeof body.variants === 'object' ? body.variants : {},
        user,
      });
      if (!added.ok) return sendJson(req, res, added.status || 400, { error: added.error });
      auditLog.append({
        event: 'product_photo_upload',
        actor: user.email,
        role: user.role,
        target: added.photo.productKey,
        ip: clientIp(req),
        detail: { photoId: added.photo.id, size: added.photo.sizes?.original || 0, fileName: added.photo.fileName },
      });
      return sendJson(req, res, 201, { ok: true, photo: added.photo });
    }

    // تغییر ترتیب یا تعیین عکس اصلی (کاور)
    if (pathname === '/api/v1/products/photos/reorder' && req.method === 'POST') {
      if (!canProductPhoto(user, 'edit')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه ویرایش ترتیب عکس محصولات را ندارید.' });
      }
      const body = await readJsonBody(req, 32 * 1024);
      const r = productPhotos.reorderOrSetCover(body.productKey, {
        orderedIds: Array.isArray(body.orderedIds) ? body.orderedIds : [],
        coverId: typeof body.coverId === 'string' ? body.coverId : '',
      });
      if (!r.ok) return sendJson(req, res, r.status || 400, { error: r.error });
      auditLog.append({
        event: 'product_photo_reorder',
        actor: user.email,
        role: user.role,
        target: String(body.productKey || ''),
        ip: clientIp(req),
        detail: { coverId: body.coverId || '' },
      });
      return sendJson(req, res, 200, { ok: true, photos: r.photos });
    }

    // جایگزینی عکس موجود (یا ذخیره نسخه چرخیده/برش‌خورده)
    const replaceMatch = pathname.match(/^\/api\/v1\/products\/photos\/(pph_[a-f0-9]{20})\/replace$/);
    if (replaceMatch && req.method === 'PUT') {
      if (!canProductPhoto(user, 'edit')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه جایگزینی عکس محصولات را ندارید.' });
      }
      const body = await readJsonBody(req, 36 * 1024 * 1024);
      const rep = productPhotos.replacePhoto(replaceMatch[1], {
        fileName: body.fileName,
        dataBase64: body.dataBase64,
        variants: body.variants && typeof body.variants === 'object' ? body.variants : {},
        user,
      });
      if (!rep.ok) return sendJson(req, res, rep.status || 400, { error: rep.error });
      auditLog.append({
        event: 'product_photo_replace',
        actor: user.email,
        role: user.role,
        target: rep.photo.productKey,
        ip: clientIp(req),
        detail: { photoId: rep.photo.id, size: rep.photo.sizes?.original || 0 },
      });
      return sendJson(req, res, 200, { ok: true, photo: rep.photo });
    }

    // دریافت/دانلود یک عکس با کیفیت انتخابی (بدون لینک عمومی)
    const fileMatch = pathname.match(/^\/api\/v1\/products\/photos\/(pph_[a-f0-9]{20})\/file$/);
    if (fileMatch && req.method === 'GET') {
      if (!canProductPhoto(user, 'view')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه مشاهده یا دانلود عکس محصولات را ندارید.' });
      }
      const quality = url.searchParams.get('quality') || 'original';
      const asDownload = url.searchParams.get('download') === '1';
      const found = productPhotos.getPhotoFile(fileMatch[1], quality);
      if (!found.ok) return sendJson(req, res, found.status || 404, { error: found.error });
      if (asDownload) {
        auditLog.append({
          event: 'product_photo_download',
          actor: user.email,
          role: user.role,
          target: found.rec.productKey,
          ip: clientIp(req),
          detail: { photoId: found.rec.id, quality: found.quality, size: found.size },
        });
      }
      const disp = asDownload ? 'attachment' : 'inline';
      const safeEncoded = encodeURIComponent(found.downloadName);
      res.writeHead(200, {
        'Content-Type': found.mime,
        'Content-Length': found.size,
        'Content-Disposition': `${disp}; filename*=UTF-8''${safeEncoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'private, no-store',
      });
      if (found.buffer) {
        res.end(found.buffer);
      } else {
        fs.createReadStream(found.filePath).pipe(res);
      }
      return;
    }

    // حذف عکس (مجوز جداگانه products.photos.delete)
    const delMatch = pathname.match(/^\/api\/v1\/products\/photos\/(pph_[a-f0-9]{20})$/);
    if (delMatch && req.method === 'DELETE') {
      if (!canProductPhoto(user, 'delete')) {
        auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
        return sendJson(req, res, 403, { error: 'اجازه حذف عکس محصولات را ندارید.' });
      }
      const del = productPhotos.deletePhoto(delMatch[1]);
      if (!del.ok) return sendJson(req, res, del.status || 404, { error: del.error });
      auditLog.append({
        event: 'product_photo_delete',
        actor: user.email,
        role: user.role,
        target: del.productKey,
        ip: clientIp(req),
        detail: { photoId: del.removedId },
      });
      return sendJson(req, res, 200, { ok: true, removedId: del.removedId });
    }

    return sendJson(req, res, 404, { error: 'مسیر عکس محصول یافت نشد.' });
  }

  // Stage 8: Admin-only daily backups (with SHA-256 deduplication, optional AES-256-GCM encryption, accounts bundle & 30-day retention)
  if (pathname === '/api/v1/backups' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/backups')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به ایجاد پشتیبان سرور است.' });
    }
    const body = await readJsonBody(req, 4096);
    const reqPassphrase = typeof body?.passphrase === 'string' ? body.passphrase.trim() : '';
    const wantEncrypt = body?.encrypt === true || Boolean(reqPassphrase) || Boolean(BACKUP_ENCRYPTION_KEY);
    const encSecret = reqPassphrase || BACKUP_ENCRYPTION_KEY;
    if (wantEncrypt && !isPasswordStrong(encSecret)) {
      return sendJson(req, res, 400, {
        error: 'کلید رمزنگاری پشتیبان باید حداقل ۸ کاراکتر ترکیبی و غیرپیش‌فرض باشد.',
      });
    }

    const db = readDb();
    const accountsFiles = collectAccountsBackupFiles();
    const contentHash = computeDbContentHash(db, accountsFiles);
    const latestManual = listBackupFilesMeta('backup_')[0];
    if (
      latestManual &&
      Boolean(latestManual.name.endsWith('.enc')) === Boolean(wantEncrypt) &&
      readBackupContentHash(latestManual.full) === contentHash
    ) {
      const cleanup = cleanupServerBackups();
      return sendJson(req, res, 201, {
        ok: true,
        file: latestManual.name,
        rev: db.rev || 1,
        encrypted: wantEncrypt,
        deduplicated: true,
        cleanup,
      });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeRev = Math.max(1, Math.floor(Number(db.rev) || 1));
    const fileName = `backup_${stamp}_rev${safeRev}.json${wantEncrypt ? '.enc' : ''}`;
    const filePath = resolveSafeBackupPath(fileName);
    if (!filePath) {
      return sendJson(req, res, 500, { error: 'نام فایل پشتیبان نامعتبر است.' });
    }
    const coverage = { scope: 'db_and_accounts_only', fullVolume: false, includes: ['db', 'accountsFiles'] };
    const plainPayload = JSON.stringify({ createdAt: Date.now(), createdBy: user.email, contentHash, coverage, db, accountsFiles });
    const toWrite = wantEncrypt ? encryptBackupPayload(plainPayload, encSecret, contentHash) : plainPayload;
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, toWrite, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    auditLog.append({
      event: 'backup_create',
      actor: 'owner',
      role: user.role,
      target: 'backup',
      detail: { encrypted: wantEncrypt, accountsFiles: Object.keys(accountsFiles).length, scope: coverage.scope, fullVolume: false },
    });
    const cleanup = cleanupServerBackups();
    return sendJson(req, res, 201, {
      ok: true,
      file: fileName,
      rev: safeRev,
      encrypted: wantEncrypt,
      deduplicated: false,
      coverage,
      cleanup,
    });
  }

  if (pathname === '/api/v1/backups' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/backups')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به مشاهده فهرست پشتیبان‌های سرور است.' });
    }
    const files = listBackupFilesMeta().slice(0, 30).map((f) => f.name);
    return sendJson(req, res, 200, {
      ok: true,
      backups: files,
      retentionDays: BACKUP_RETENTION_DAYS,
      maxFiles: BACKUP_MAX_FILES,
      encryptionEnabled: Boolean(BACKUP_ENCRYPTION_KEY),
    });
  }

  if (pathname === '/api/v1/backups/restore' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (user.role !== 'admin' || user.sid) {
      auditLog.append({ event: 'forbidden_403', actor: 'non_owner', role: user.role, target: 'backups_restore' });
      return sendJson(req, res, 403, { error: 'فقط مالک سامانه مجاز به بازیابی پشتیبان سرور است.' });
    }
    const body = await readJsonBody(req, 4096);
    const isDryRun = body?.dryRun === true;
    if (!isDryRun && process.env.ALLOW_BACKUP_RESTORE !== 'true') {
      auditLog.append({ event: 'forbidden_423', actor: 'owner', role: user.role, target: 'backups_restore', detail: { reason: 'flag_disabled' } });
      return sendJson(req, res, 423, {
        error: 'بازیابی پشتیبان سرور قفل است (ALLOW_BACKUP_RESTORE=true فعال نیست). برای بازیابی اضطراری از روش خارج از برنامه استفاده کنید.',
        code: 'RESTORE_LOCKED',
      });
    }
    const fileName = typeof body?.file === 'string' ? body.file.trim() : '';
    const targetPath = resolveSafeBackupPath(fileName);
    if (!targetPath) {
      return sendJson(req, res, 400, { error: 'نام فایل پشتیبان نامعتبر است.' });
    }
    if (!fs.existsSync(targetPath)) {
      return sendJson(req, res, 404, { error: 'فایل پشتیبان یافت نشد.' });
    }
    const rawFile = fs.readFileSync(targetPath, 'utf8');
    let parsedPkg;
    if (fileName.endsWith('.enc')) {
      const secret = typeof body?.passphrase === 'string' && body.passphrase.trim()
        ? body.passphrase.trim()
        : BACKUP_ENCRYPTION_KEY;
      try {
        parsedPkg = decryptBackupPayload(rawFile, secret);
      } catch {
        return sendJson(req, res, 400, { error: 'رمزگشایی فایل پشتیبان ناموفق بود.' });
      }
    } else {
      parsedPkg = safeJsonParse(rawFile);
    }
    const nextDb = isPlainObject(parsedPkg?.db)
      ? parsedPkg.db
      : isPlainObject(parsedPkg?.publicPart) || isPlainObject(parsedPkg?.privatePart)
        ? parsedPkg
        : null;
    if (!nextDb) {
      return sendJson(req, res, 400, { error: 'ساختار فایل پشتیبان برای بازیابی معتبر نیست.' });
    }

    const cleanDb = stripDangerousKeys(nextDb);
    const prevDb = readDb();
    const currentRev = Math.max(1, Math.floor(Number(prevDb.rev) || 1));
    const backupRev = Math.max(1, Math.floor(Number(cleanDb.rev) || 1));
    const nextRev = Math.max(currentRev, backupRev) + 1;
    const rawAccounts = isPlainObject(parsedPkg?.accountsFiles) ? parsedPkg.accountsFiles : {};
    const validAccountEntries = Object.entries(rawAccounts).filter(
      ([name, content]) =>
        SAFE_ACCOUNT_FILENAME_RE.test(name) &&
        !name.includes('.tmp.') &&
        !name.includes('.corrupt.') &&
        typeof content === 'string'
    );
    const computedHash = computeDbContentHash(nextDb, rawAccounts);
    const hashValid = parsedPkg?.contentHash ? parsedPkg.contentHash === computedHash : null;
    const coverage = {
      scope: typeof parsedPkg?.coverage?.scope === 'string' ? parsedPkg.coverage.scope : 'db_and_accounts_only',
      fullVolume: parsedPkg?.coverage?.fullVolume === true,
      includes: Array.isArray(parsedPkg?.coverage?.includes) ? parsedPkg.coverage.includes : ['db', 'accountsFiles'],
    };
    const nextPub = isPlainObject(cleanDb.publicPart) ? cleanDb.publicPart : {};
    const nextPriv = isPlainObject(cleanDb.privatePart) ? cleanDb.privatePart : {};
    const sections = {
      orders: Array.isArray(nextPub.orders) ? nextPub.orders.length : 0,
      parcels: Array.isArray(nextPub.parcels) ? nextPub.parcels.length : 0,
      customers: Array.isArray(nextPriv.customers) ? nextPriv.customers.length : 0,
      calls: Array.isArray(nextPriv.calls) ? nextPriv.calls.length : 0,
      accountFiles: validAccountEntries.length,
    };

    if (isDryRun) {
      return sendJson(req, res, 200, {
        ok: true,
        dryRun: true,
        file: fileName,
        schemaVersion: Number(nextPub.schemaVersion || 0) || null,
        rev: backupRev,
        currentRev,
        nextRev,
        hashValid,
        sections,
        coverage,
        restoreBlockedReason: coverage.fullVolume ? '' : 'missing_full_volume_coverage_marker',
      });
    }

    if (body?.confirm !== 'RESTORE') {
      return sendJson(req, res, 400, { error: 'تأیید صریح بازیابی (confirm: "RESTORE") الزامی است.', code: 'CONFIRM_REQUIRED' });
    }
    const expectedRaw = body?.expectedRev;
    if (expectedRaw === undefined || expectedRaw === null || !Number.isInteger(Number(expectedRaw))) {
      return sendJson(req, res, 400, { error: 'ارسال expectedRev معتبر برای بازیابی الزامی است.', code: 'EXPECTED_REV_REQUIRED' });
    }
    if (Number(expectedRaw) !== currentRev) {
      return sendJson(req, res, 409, { error: 'تداخل نسخه سرور هنگام بازیابی پشتیبان.', code: 'CONFLICT', serverRev: currentRev });
    }
    if (!coverage.fullVolume) {
      return sendJson(req, res, 412, {
        error: 'این پشتیبان فقط شامل پایگاه داده و فایل حساب‌هاست (full-volume marker ندارد) و بازیابی کامل آن مسدود است.',
        code: 'MISSING_FULL_VOLUME_COVERAGE',
        coverage,
      });
    }
    if (hashValid === false) {
      return sendJson(req, res, 400, { error: 'بررسی یکپارچگی (hash) فایل پشتیبان ناموفق بود.', code: 'HASH_MISMATCH' });
    }
    // ۱) ذخیره rollback backup تازه پیش از هرگونه تغییر
    const prevAccounts = collectAccountsBackupFiles();
    const rollbackFile = `backup_rollback_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}_rev${currentRev}.json`;
    const rollbackPath = resolveSafeBackupPath(rollbackFile);
    if (rollbackPath) {
      const rbTmp = `${rollbackPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(rbTmp, JSON.stringify({ createdAt: Date.now(), reason: 'pre_restore_rollback', db: prevDb, accountsFiles: prevAccounts }), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(rbTmp, rollbackPath);
    }

    // ۲) staging فایل‌های حساب و اعتبارسنجی پیش از swap نهایی
    const stagedFiles = [];
    const createdPrevAbsent = [];
    let dbSwapped = false;
    try {
      if (validAccountEntries.length) {
        fs.mkdirSync(ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
        for (const [name, content] of validAccountEntries) {
          const dst = resolveSafePath(ACCOUNTS_DIR, name);
          if (!dst) throw new Error(`مسیر نامعتبر فایل حساب: ${name}`);
          const tmp = `${dst}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
          if (!(name in prevAccounts)) createdPrevAbsent.push(dst);
          stagedFiles.push({ name, tmp, dst });
        }
      }
      writeDbAtomic({
        publicPart: nextPub,
        privatePart: nextPriv,
        rev: nextRev,
        updatedAt: Date.now(),
        updatedBy: user.email,
      });
      dbSwapped = true;

      for (const item of stagedFiles) {
        fs.renameSync(item.tmp, item.dst);
      }
      if (stagedFiles.length) accounts.reload();
    } catch (restoreErr) {
      for (const item of stagedFiles) {
        try { if (fs.existsSync(item.tmp)) fs.unlinkSync(item.tmp); } catch { /* ignore */ }
      }
      if (dbSwapped) {
        try { writeDbAtomic(prevDb); } catch { /* best-effort rollback */ }
      }
      for (const [name, oldContent] of Object.entries(prevAccounts)) {
        try {
          const dst = resolveSafePath(ACCOUNTS_DIR, name);
          if (dst && typeof oldContent === 'string') {
            const rbTmp = `${dst}.rb.${process.pid}.${Date.now()}`;
            fs.writeFileSync(rbTmp, oldContent, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(rbTmp, dst);
          }
        } catch { /* best-effort rollback */ }
      }
      for (const dst of createdPrevAbsent) {
        try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch { /* ignore */ }
      }
      try { accounts.reload(); } catch { /* ignore */ }
      auditLog.append({ event: 'backup_restore_failed', actor: 'owner', role: user.role, target: 'backups_restore', detail: { rolledBack: true } });
      return sendJson(req, res, 500, { error: 'خطا در میانه بازیابی؛ وضعیت قبلی بازگردانی (rollback) شد.', code: 'RESTORE_ROLLED_BACK' });
    }

    auditLog.append({
      event: 'backup_restore',
      actor: 'owner',
      role: user.role,
      target: 'backups_restore',
      detail: { rev: nextRev, previousRev: currentRev, restoredAccountFiles: stagedFiles.length, rollbackFile },
    });
    return sendJson(req, res, 200, { ok: true, file: fileName, rev: nextRev, previousRev: currentRev, restoredAccountFiles: stagedFiles.length, rollbackFile });
  }

  if (pathname.startsWith('/api/v1/backups/') && pathname !== '/api/v1/backups/cleanup' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/backups/download')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به دریافت فایل پشتیبان سرور است.' });
    }
    let requestedName = '';
    try {
      requestedName = decodeURIComponent(pathname.slice('/api/v1/backups/'.length));
    } catch {
      return sendJson(req, res, 400, { error: 'نام فایل پشتیبان نامعتبر است.' });
    }
    const targetPath = resolveSafeBackupPath(requestedName);
    if (!targetPath) {
      return sendJson(req, res, 400, { error: 'نام فایل پشتیبان غیرمجاز است.' });
    }
    if (!fs.existsSync(targetPath)) {
      return sendJson(req, res, 404, { error: 'فایل پشتیبان یافت نشد.' });
    }
    auditLog.append({ event: 'backup_download', actor: user.email, role: user.role, target: requestedName, ip: clientIp(req) });
    setCommonHeaders(req, res);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${requestedName}"`,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    });
    streamFileSafely(targetPath, res);
    return;
  }

  if (pathname === '/api/v1/backups/cleanup' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/backups/cleanup')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به پاک‌سازی پشتیبان‌های قدیمی سرور است.' });
    }
    const result = cleanupServerBackups();
    auditLog.append({ event: 'backup_cleanup', actor: user.email, role: user.role, ip: clientIp(req), detail: { removedCount: result.removedCount } });
    return sendJson(req, res, 200, { ok: true, ...result });
  }

  if (pathname === '/api/v1/backups/decrypt' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/backups/decrypt')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم مجاز به رمزگشایی پشتیبان سرور است.' });
    }
    const body = await readJsonBody(req, 4096);
    const fileName = typeof body?.file === 'string' ? body.file.trim() : '';
    const targetPath = resolveSafeBackupPath(fileName);
    if (!targetPath || !fileName.endsWith('.enc')) {
      return sendJson(req, res, 400, { error: 'نام فایل پشتیبان رمزنگاری‌شده نامعتبر است.' });
    }
    if (!fs.existsSync(targetPath)) {
      return sendJson(req, res, 404, { error: 'فایل پشتیبان یافت نشد.' });
    }
    const secret = typeof body?.passphrase === 'string' && body.passphrase.trim()
      ? body.passphrase.trim()
      : BACKUP_ENCRYPTION_KEY;
    const decrypted = decryptBackupPayload(fs.readFileSync(targetPath, 'utf8'), secret);
    auditLog.append({ event: 'backup_decrypt', actor: user.email, role: user.role, target: fileName, ip: clientIp(req) });
    return sendJson(req, res, 200, { ok: true, file: fileName, data: decrypted });
  }

  if (pathname === '/api/v1/sync/snapshot' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/sync/snapshot')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه دریافت اطلاعات سرور را ندارد.' });
    }
    const db = readDb();
    const currentRev = db.rev || 1;
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const sinceRevParam = reqUrl.searchParams.get('sinceRev');
    if (sinceRevParam !== null && sinceRevParam !== '') {
      const sinceRev = Number(sinceRevParam);
      if (Number.isInteger(sinceRev) && sinceRev > 0 && sinceRev === currentRev) {
        return sendJson(req, res, 200, {
          unchanged: true,
          rev: currentRev,
          updatedAt: db.updatedAt || Date.now(),
        });
      }
    }

    const sinceUpdatedAtRaw = Number(reqUrl.searchParams.get('sinceUpdatedAt') || 0);
    const sinceUpdatedAt = Number.isFinite(sinceUpdatedAtRaw) && sinceUpdatedAtRaw > 0 ? sinceUpdatedAtRaw : 0;
    const sectionsParam = String(reqUrl.searchParams.get('sections') || '').trim();
    const requestedSections = sectionsParam
      ? sectionsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
      : null;

    const filterSectionValue = (key, val) => {
      if (!sinceUpdatedAt || !DELTA_ARRAY_SECTIONS.has(key) || !Array.isArray(val)) return val;
      return val.filter((item) => {
        if (!item || typeof item !== 'object') return false;
        const ts = Number(item.updatedAt || item.createdAt || item.at || 0);
        return ts === 0 || ts >= sinceUpdatedAt;
      });
    };

    // کلید کش باید شامل دسترسی دقیق همان کاربر، مالکیت فروشنده، نقش انباردار و مجوز نظارت چت باشد
    const chatScope = getChatCacheScopeToken(user);
    const ownerScope = isPackerUser(user) ? 'packer' : (normalizeRoleName(user) === 'staff' ? `s:${user.uid || ''}:${user.name || ''}` : 'all');
    const roleScope = user.customRules
      ? `${normalizeRoleName(user)}#${crypto.createHash('sha1').update(JSON.stringify([user.perms?.keys || [], chatScope, ownerScope])).digest('hex').slice(0, 12)}`
      : `${normalizeRoleName(user)}@${crypto.createHash('sha1').update(`${chatScope}|${ownerScope}`).digest('hex').slice(0, 12)}`;
    const scopedPriv = normalizeRoleName(user) === 'staff' ? buildScopedPrivatePartForUser(db, user) : null;
    const hasScopedPriv = normalizeRoleName(user) === 'staff' && Boolean(scopedPriv?.accData?.delegations?.length);
    const fullPub = filterPublicSnapshotForRole(db.publicPart || {}, user);
    const rawFullPriv = filterPrivateSnapshotForRole(db.privatePart || {}, user, scopedPriv);
    const fullPriv = rawFullPriv?.teamChat
      ? { ...rawFullPriv, teamChat: filterPrivateDmsForUser(rawFullPriv.teamChat, user) }
      : rawFullPriv;

    if (!requestedSections || !requestedSections.length) {
      const fullCacheKey = !sinceUpdatedAt && !hasScopedPriv ? `${currentRev}:${roleScope}:*` : '';
      if (fullCacheKey && syncResponseCache.has(fullCacheKey)) {
        return sendJson(req, res, 200, null, { cacheKey: fullCacheKey });
      }
      let publicPart = fullPub;
      let privatePart = fullPriv;
      if (sinceUpdatedAt) {
        publicPart = {};
        for (const [k, v] of Object.entries(fullPub)) publicPart[k] = filterSectionValue(k, v);
        privatePart = {};
        for (const [k, v] of Object.entries(fullPriv)) privatePart[k] = filterSectionValue(k, v);
      }
      return sendJson(
        req,
        res,
        200,
        {
          publicPart,
          privatePart,
          rev: currentRev,
          updatedAt: db.updatedAt || Date.now(),
          ...(sinceUpdatedAt ? { delta: true } : {}),
        },
        { cacheKey: fullCacheKey }
      );
    }

    const sortedSecKey = Array.from(new Set(requestedSections)).sort().join(',');
    const secCacheKey = !sinceUpdatedAt && !hasScopedPriv ? `${currentRev}:${roleScope}:${sortedSecKey}` : '';
    if (secCacheKey && syncResponseCache.has(secCacheKey)) {
      return sendJson(req, res, 200, null, { cacheKey: secCacheKey });
    }

    const publicPart = {};
    const privatePart = {};
    const servedSections = [];
    const deniedAccSections = [];
    for (const sec of requestedSections) {
      if (!isSectionAllowedInGetSnapshot(sec, user, { hasScopedDelegation: hasScopedPriv })) {
        if (ACCOUNTING_PRIVATE_KEYS.includes(sec)) deniedAccSections.push(sec);
        continue;
      }
      if (PUBLIC_SYNC_SECTIONS.has(sec) && sec in fullPub) {
        publicPart[sec] = filterSectionValue(sec, fullPub[sec]);
        servedSections.push(sec);
      } else if (PRIVATE_SYNC_SECTIONS.has(sec) && sec in fullPriv) {
        privatePart[sec] = filterSectionValue(sec, fullPriv[sec]);
        servedSections.push(sec);
      }
    }
    if (deniedAccSections.length > 0 && servedSections.length === 0) {
      auditLog.append({
        event: 'forbidden_403',
        actor: user.email,
        role: user.role,
        target: `${pathname}?sections=${deniedAccSections.join(',')}`,
        ip: clientIp(req),
      });
      return sendJson(req, res, 403, {
        error: 'دسترسی به بخش حسابداری برای نقش کاربری شما مجاز نیست.',
        code: 'ACCOUNTING_FORBIDDEN',
        denied: deniedAccSections,
      });
    }

    return sendJson(
      req,
      res,
      200,
      {
        publicPart,
        privatePart,
        sections: servedSections,
        partial: true,
        ...(sinceUpdatedAt ? { delta: true } : {}),
        rev: currentRev,
        updatedAt: db.updatedAt || Date.now(),
      },
      { cacheKey: secCacheKey }
    );
  }

  if (pathname === '/api/v1/sync/snapshot' && req.method === 'PUT') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'PUT:/api/v1/sync/snapshot')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'حساب کاربری شما فقط دسترسی مشاهده دارد و مجاز به ثبت تغییر روی سرور نیست.' });
    }
    const body = await readJsonBody(req);
    const prev = readDb();
    const currentRev = prev.rev || 1;
    const isDelta = body?.delta === true;
    const isReset = body?.reset === true;

    if (isReset) {
      if (user.role !== 'admin' || user.sid) {
        auditLog.append({ event: 'forbidden_403', actor: 'non_owner', role: user.role, target: 'PUT:/sync/snapshot:reset' });
        return sendJson(req, res, 403, { error: 'فقط مالک اصلی سامانه مجاز به پاک‌سازی کامل داده‌های سرور است.' });
      }
      if (process.env.ALLOW_SNAPSHOT_RESET !== 'true') {
        auditLog.append({ event: 'forbidden_423', actor: 'owner', role: user.role, target: 'PUT:/sync/snapshot:reset', detail: { reason: 'flag_disabled' } });
        return sendJson(req, res, 423, {
          error: 'پاک‌سازی کامل سرور قفل است (ALLOW_SNAPSHOT_RESET=true فعال نیست).',
          code: 'RESET_LOCKED',
        });
      }
      if (body.expectedRev === undefined || body.expectedRev === null || !Number.isInteger(Number(body.expectedRev))) {
        return sendJson(req, res, 400, {
          error: 'ارسال expectedRev معتبر برای پاک‌سازی سرور حتی در نسخه ۱ الزامی است.',
          code: 'EXPECTED_REV_REQUIRED',
        });
      }
    }

    // Optimistic concurrency check: reject stale client writes with 409 Conflict
    if (isReset || currentRev > 1 || (body.expectedRev !== undefined && body.expectedRev !== null)) {
      const expected = Number(body.expectedRev);
      if (!Number.isInteger(expected) || expected !== currentRev) {
        return sendJson(req, res, 409, {
          error: 'تداخل همزمانی: داده از دستگاه دیگری ویرایش شده است. ابتدا نسخه جدید را دریافت کنید.',
          code: 'CONFLICT',
          serverRev: currentRev,
        });
      }
    }

    let nextPublic;
    let nextPrivate;
    const assignedOrderCodes = Object.create(null);
    let customerSyncAck = null;
    if (isReset) {
      if (!isPlainObject(body.publicPart) || !isPlainObject(body.privatePart) || !Array.isArray(body.privatePart.customers)) {
        return sendJson(req, res, 400, {
          error: 'ساختار payload پاک‌سازی ناقص است؛ وجود publicPart، privatePart و آرایه صریح customers الزامی است.',
          code: 'INVALID_RESET_PAYLOAD',
        });
      }
      const existingBackups = listBackupFilesMeta('backup_');
      if (!existingBackups.length) {
        return sendJson(req, res, 412, {
          error: 'برای پاک‌سازی سرور ابتدا یک پشتیبان معتبر روی سرور ایجاد کنید.',
          code: 'BACKUP_REQUIRED',
        });
      }
      const incPub = stripDangerousKeys(body.publicPart);
      const incPriv = stripDangerousKeys(body.privatePart);
      const prevPub = prev.publicPart || {};
      const prevPriv = prev.privatePart || {};
      nextPublic = {
        ...prevPub,
        ...incPub,
        orders: Array.isArray(incPub.orders) ? incPub.orders : [],
        parcels: Array.isArray(incPub.parcels) ? incPub.parcels : [],
        linkOrders: Array.isArray(incPub.linkOrders) ? incPub.linkOrders : [],
        ordersMeta: isPlainObject(incPub.ordersMeta)
          ? incPub.ordersMeta
          : { notes: {}, flags: {}, edits: {}, om: {}, pk: {}, codes: { orderCodes: {}, nextOc: 1001 } },
      };
      const prevLog = Array.isArray(prevPriv.auditLog) ? prevPriv.auditLog : [];
      const resetLogEntry = {
        id: `aud_reset_${Date.now()}`,
        at: Date.now(),
        actor: 'owner',
        action: 'پاک‌سازی کامل داده‌های سرور با مجوز مالک',
      };
      nextPrivate = {
        ...prevPriv,
        ...incPriv,
        customers: incPriv.customers,
        calls: Array.isArray(incPriv.calls) ? incPriv.calls : [],
        legacyArchive: isPlainObject(incPriv.legacyArchive)
          ? incPriv.legacyArchive
          : { importedAt: 0, sources: [], buckets: {} },
        crmData: isPlainObject(incPriv.crmData)
          ? incPriv.crmData
          : {
              crm: {},
              rem: [],
              cx: {},
              om: {},
              cd: {},
              codes: { customers: {}, orders: {}, nextCustomerCode: 1001, nextOrderCode: 1001 },
              pbxCalls: [],
              promises: [],
            },
        auditLog: [resetLogEntry, ...prevLog].slice(0, 1000),
      };
    } else {
      if (isPackerUser(user) || normalizeRoleName(user) === 'packer') {
        const incPriv = isPlainObject(body.privatePart) ? body.privatePart : {};
        // حضور خالی/پیش‌فرض supportChat در payload (کلاینت بسته‌بند) خطا نیست؛ فقط محتوای واقعی رد می‌شود و ادغام آن را نادیده می‌گیرد
        const supIn = incPriv.supportChat;
        const hasSupportWrite = isPlainObject(supIn) && Object.values(supIn).some((v) => (Array.isArray(v) ? v.length > 0 : isPlainObject(v) ? Object.keys(v).length > 0 : false));
        const incTeam = isPlainObject(incPriv.teamChat) ? incPriv.teamChat : null;
        const prevMsgIds = new Set((Array.isArray(prev.privatePart?.teamChat?.messages) ? prev.privatePart.teamChat.messages : []).map((m) => m?.id).filter(Boolean));
        const prevChIds = new Set((Array.isArray(prev.privatePart?.teamChat?.channels) ? prev.privatePart.teamChat.channels : []).map((c) => c?.id).filter(Boolean));
        const hasNewChSupportMsg = Boolean(
          incTeam && Array.isArray(incTeam.messages) &&
          incTeam.messages.some((m) => m && String(m.channelId || '').toLowerCase() === 'ch_support' && (!m.id || !prevMsgIds.has(m.id)))
        );
        const hasNewChSupportChannel = Boolean(
          incTeam && Array.isArray(incTeam.channels) &&
          incTeam.channels.some((c) => c && String(c.id || '').toLowerCase() === 'ch_support' && !prevChIds.has(c.id))
        );
        if (hasSupportWrite || hasNewChSupportMsg || hasNewChSupportChannel) {
          auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: 'PUT:/sync/snapshot:supportChat', ip: clientIp(req) });
          return sendJson(req, res, 403, { error: 'نقش بسته‌بندی مجاز به دسترسی یا ارسال پیام در بخش پشتیبانی نیست.' });
        }
      }
      if (body.privatePart && typeof body.privatePart === 'object') {
        const accWritePerm = checkAccountingSnapshotWritePermission(user, prev.privatePart || {}, body.privatePart);
        if (!accWritePerm.ok) {
          auditLog.append({
            event: 'forbidden_403',
            actor: user.email,
            role: user.role,
            target: `PUT:/sync/snapshot:${accWritePerm.denied.join(',')}`.slice(0, 120),
            ip: clientIp(req),
          });
          return sendJson(req, res, 403, {
            error: 'نقش کاربری شما مجوز ثبت یا تغییر اطلاعات حسابداری را ندارد.',
            code: 'ACCOUNTING_FORBIDDEN',
            denied: accWritePerm.denied,
          });
        }
      }
      nextPublic =
        body.publicPart && typeof body.publicPart === 'object'
          ? mergePublicPartSecurely(prev.publicPart || {}, body.publicPart, user, { delta: isDelta, assignedOrderCodes })
          : prev.publicPart || {};

      customerSyncAck = {};
      nextPrivate =
        body.privatePart && typeof body.privatePart === 'object'
          ? mergePrivatePartSecurely(prev.privatePart || {}, body.privatePart, user, { delta: isDelta, customerSyncAck })
          : prev.privatePart || {};
    }

    const next = {
      publicPart: nextPublic,
      privatePart: nextPrivate,
      rev: currentRev + 1,
      updatedAt: Date.now(),
      updatedBy: user.email,
    };
    writeDbAtomic(next);
    try {
      const pc = prev?.privatePart?.teamChat || {};
      const nc = nextPrivate?.teamChat || {};
      for (const k of ['messages', 'dms']) {
        const known = new Set((Array.isArray(pc[k]) ? pc[k] : []).map((r) => r && r.id));
        for (const r of Array.isArray(nc[k]) ? nc[k] : []) {
          if (r && r.id && !known.has(r.id) && !isReset) livePublishChat(r);
        }
      }
    } catch {
      /* رویداد چت نباید ذخیره‌ی داده را خراب کند */
    }
    const privInc = isPlainObject(body.privatePart) ? body.privatePart : {};
    if (isReset || ('accData' in privInc) || ('expenses' in privInc) || ('accountingSettings' in privInc)) {
      if (canRole(user, 'accounting', 'edit') || isReset) {
        auditLog.append({
          event: 'financial_op',
          actor: user.email,
          role: user.role,
          target: isReset ? 'snapshot_reset' : 'snapshot_accounting',
          ip: clientIp(req),
          detail: { rev: next.rev, delta: isDelta, reset: isReset },
        });
      }
    }
    const hasAssignedCodes = Object.keys(assignedOrderCodes).length > 0;
    return sendJson(req, res, 200, {
      ok: true,
      rev: next.rev,
      updatedAt: next.updatedAt,
      delta: isDelta,
      reset: isReset,
      ...(hasAssignedCodes ? { assignedOrderCodes } : {}),
      ...(customerSyncAck?.sent ? {
        customerSync: {
          acceptedIds: customerSyncAck.acceptedIds,
          conflictedIds: customerSyncAck.conflictedIds,
          rejectedIds: customerSyncAck.rejectedIds,
          acceptedCount: customerSyncAck.acceptedCount,
          conflictedCount: customerSyncAck.conflictedCount,
          rejectedCount: customerSyncAck.rejectedCount,
        },
      } : {}),
    });
  }

  // وضعیت اتصال Supabase (فقط مدیر و حسابدار — بدون افشای کلیدها)
  if (pathname === '/api/v1/supabase/status' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'GET:/api/v1/supabase/status')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم و حسابدار مجاز به بررسی اتصال Supabase هستند.' });
    }
    const cfg = getSupabaseConfig(process.env);
    const health = await checkSupabaseHealth(cfg, { timeoutMs: 12000 });
    return sendJson(req, res, 200, { ok: true, ...health });
  }

  // استخراج دقیق و صفحه‌بندی‌شده داده مشتریان از Supabase (فقط مدیر و حسابدار)
  if (pathname === '/api/v1/supabase/customers/extract' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) {
      return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    }
    if (!hasRouteRole(user, 'POST:/api/v1/supabase/customers/extract')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر سیستم و حسابدار مجاز به استخراج داده مشتریان از Supabase هستند.' });
    }
    const cfg = getSupabaseConfig(process.env);
    if (!cfg.configured) {
      return sendJson(req, res, 503, { error: cfg.reason });
    }

    const body = await readJsonBody(req, 64 * 1024);
    const requestedTables = Array.isArray(body?.tables)
      ? body.tables.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 25)
      : null;
    const persistToServer = body?.persistToServer === true;
    // تا تکمیل تطبیق مشتریان و سفارش‌ها، ذخیره مستقیم روی سرور بسته است (fail-closed)
    if (persistToServer && process.env.ALLOW_SUPABASE_PERSIST !== 'true') {
      return sendJson(req, res, 409, { error: 'ذخیره مستقیم روی سرور فعلاً غیرفعال است؛ فقط پیش‌نمایش مجاز است.' });
    }

    let result;
    try {
      result = await extractSupabaseCustomers(cfg, { tables: requestedTables });
    } catch (err) {
      const msg = cleanStr(err?.message, 220) || 'خطا در دریافت داده از Supabase';
      const status = msg.includes('نام جدول غیرمجاز') ? 400 : 502;
      if (status >= 500) supervisor.recordSupabaseError({ op: 'extract_customers', status, error: msg });
      return sendJson(req, res, status, { error: msg });
    }

    let persisted = false;
    let newRev = null;
    if (persistToServer && (result.customers.length > 0 || result.orders.length > 0)) {
      const prev = readDb();
      const prevPub = prev.publicPart && typeof prev.publicPart === 'object' ? prev.publicPart : {};
      const prevPriv = prev.privatePart && typeof prev.privatePart === 'object' ? prev.privatePart : {};

      // ۱) ادغام ایمن سفارش‌ها بدون بازگردانی بایگانی‌ها
      const existingOrders = Array.isArray(prevPub.orders) ? prevPub.orders : [];
      const ordersById = new Map();
      const ordersByCode = new Map();
      for (const o of existingOrders) {
        if (!o || typeof o !== 'object') continue;
        const copy = { ...o };
        if (copy.id) ordersById.set(copy.id, copy);
        if (Number(copy.code) >= 1001) ordersByCode.set(Number(copy.code), copy);
      }
      for (const incOrd of result.backupPayload?.orders || []) {
        const cur = (incOrd.id && ordersById.get(incOrd.id)) || (Number(incOrd.code) >= 1001 && ordersByCode.get(Number(incOrd.code))) || null;
        if (!cur) {
          const added = { ...incOrd, updatedAt: Date.now() };
          ordersById.set(added.id, added);
          if (Number(added.code) >= 1001) ordersByCode.set(Number(added.code), added);
        } else {
          const mergedOrd = {
            ...incOrd,
            ...cur,
            archived: Boolean(cur.archived || incOrd.archived),
            updatedAt: Date.now(),
          };
          ordersById.set(cur.id, mergedOrd);
        }
      }

      // ۲) ادغام ایمن سفارش‌های لینکی
      const existingLinks = Array.isArray(prevPub.linkOrders) ? prevPub.linkOrders : [];
      const linksById = new Map(existingLinks.filter((l) => l && l.id).map((l) => [l.id, { ...l }]));
      for (const lnk of result.linkOrders || []) {
        if (lnk && lnk.id && !linksById.has(lnk.id)) {
          linksById.set(lnk.id, { ...lnk });
        }
      }

      // ۳) ادغام ایمن مشتریان
      const existingCustomers = Array.isArray(prevPriv.customers) ? prevPriv.customers : [];
      const byPhoneOrId = new Map();

      for (const c of existingCustomers) {
        if (!c || typeof c !== 'object') continue;
        const ph = normalizeIranPhone(c.phone);
        const k = ph ? `ph:${ph}|${normalizeName(c.name)}` : c.id ? `id:${c.id}` : '';
        if (k) byPhoneOrId.set(byPhoneOrId.has(k) ? `${k}|${c.id}` : k, { ...c });
      }

      for (const incoming of result.customers) {
        const ph = incoming.canonicalPhone || normalizeIranPhone(incoming.phone);
        const k = ph ? `ph:${ph}|${normalizeName(incoming.name)}` : `id:${incoming.id}`;
        const cur = byPhoneOrId.get(k);
        if (!cur) {
          byPhoneOrId.set(k, {
            id: incoming.id,
            code: incoming.code,
            name: incoming.name,
            phone: incoming.phone,
            city: incoming.city,
            address: incoming.address,
            postalCode: incoming.postalCode,
            birthday: incoming.birthday,
            instagram: incoming.instagram,
            email: incoming.email,
            favoriteColor: incoming.favoriteColor,
            favoriteStyle: incoming.favoriteStyle,
            shoeSize: incoming.shoeSize,
            bonusPoints: incoming.bonusPoints,
            archived: incoming.archived,
            notes: incoming.notes,
            updatedAt: Date.now(),
          });
        } else {
          byPhoneOrId.set(k, {
            ...cur,
            code: cur.code >= 1001 ? cur.code : incoming.code,
            name: cur.name && cur.name !== 'مشتری' ? cur.name : incoming.name,
            phone: cur.phone || incoming.phone,
            city: cur.city || incoming.city,
            address: cur.address || incoming.address,
            postalCode: cur.postalCode || incoming.postalCode,
            birthday: cur.birthday || incoming.birthday,
            instagram: cur.instagram || incoming.instagram,
            email: cur.email || incoming.email,
            favoriteColor: cur.favoriteColor || incoming.favoriteColor,
            favoriteStyle: cur.favoriteStyle || incoming.favoriteStyle,
            shoeSize: cur.shoeSize || incoming.shoeSize,
            notes: cur.notes || incoming.notes,
            updatedAt: Date.now(),
          });
        }
      }

      const prevCrm = prevPriv.crmData && typeof prevPriv.crmData === 'object' ? prevPriv.crmData : {};
      const mergedCrmData = {
        ...prevCrm,
        crm: { ...(result.crmData?.crm || {}), ...(prevCrm.crm || {}) },
        cx: { ...(result.crmData?.cx || {}), ...(prevCrm.cx || {}) },
        cd: { ...(result.crmData?.cd || {}), ...(prevCrm.cd || {}) },
        codes: {
          ...(prevCrm.codes || {}),
          customers: { ...(result.crmData?.codes?.customers || {}), ...(prevCrm.codes?.customers || {}) },
        },
      };

      const prevAudit = Array.isArray(prevPriv.auditLog) ? prevPriv.auditLog : [];
      const auditEntry = {
        id: `aud_${crypto.randomBytes(6).toString('hex')}`,
        at: Date.now(),
        actor: user.email,
        action: `استخراج و ادغام ${result.customers.length} مشتری و ${result.orders.length} سفارش از Supabase (${cfg.host})`,
      };

      const next = {
        ...prev,
        publicPart: {
          ...prevPub,
          orders: Array.from(ordersById.values()),
          linkOrders: Array.from(linksById.values()),
        },
        privatePart: {
          ...prevPriv,
          customers: Array.from(byPhoneOrId.values()),
          crmData: mergedCrmData,
          auditLog: [auditEntry, ...prevAudit].slice(0, 500),
        },
        rev: (prev.rev || 1) + 1,
        updatedAt: Date.now(),
        updatedBy: user.email,
      };
      writeDbAtomic(next);
      persisted = true;
      newRev = next.rev;
    }

    return sendJson(req, res, 200, {
      ...result,
      persisted,
      rev: newRev,
    });
  }

  if (pathname === '/api/v1/delegations/record' && req.method === 'GET') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!hasRouteRole(user, 'GET:/api/v1/delegations/record')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه مشاهده رکورد واگذاری را ندارد.' });
    }
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const delegationId = String(reqUrl.searchParams.get('delegationId') || '').trim();
    const refType = String(reqUrl.searchParams.get('refType') || '').trim();
    const refId = String(reqUrl.searchParams.get('refId') || '').trim();
    const db = readDb();
    const delegations = Array.isArray(db?.privatePart?.accData?.delegations) ? db.privatePart.accData.delegations : [];
    const d = delegationId
      ? delegations.find((x) => x && !x.deletedAt && x.id === delegationId)
      : delegations.find(
          (x) =>
            x &&
            !x.deletedAt &&
            String(x.scope?.refType || '') === refType &&
            String(x.scope?.refId || '') === refId &&
            (canAccessPrivate(user) || isDelegationActiveForUser(x, user, '', { refType, refId }))
        );
    if (!d) {
      return sendJson(req, res, 403, { error: 'واگذاری معتبر برای این رکورد وجود ندارد.' });
    }
    const isPriv = canAccessPrivate(user);
    if (!isPriv) {
      const refCheck = refType && refId ? { refType, refId } : null;
      if (!isDelegationActiveForUser(d, user, '', refCheck)) {
        return sendJson(req, res, 403, { error: 'دسترسی موقت این کار منقضی، لغو یا خارج از محدوده مجاز است.' });
      }
    }
    const record = findScopedRecordForServer(db, d);
    if (!record) {
      return sendJson(req, res, 404, { error: 'رکورد متصل به واگذاری یافت نشد.' });
    }
    return sendJson(req, res, 200, { ok: true, delegation: d, record });
  }

  if (pathname === '/api/v1/delegations/submit-result' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!hasRouteRole(user, 'POST:/api/v1/delegations/submit-result')) {
      return sendJson(req, res, 403, { error: 'نقش کاربری شما اجازه ثبت نتیجه واگذاری را ندارد.' });
    }
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object') {
      return sendJson(req, res, 400, { error: 'بدنه درخواست نامعتبر است.' });
    }
    // جلوگیری از دستکاری مستقیم مالی/حسابداری یا تأیید خودکار از سمت همکار
    for (const forbidden of ['cashTxns', 'accounts', 'journal', 'buy', 'profit', 'approved', 'approvalStatus']) {
      if (forbidden in body && body[forbidden] !== undefined && body[forbidden] !== 'pending_accountant') {
        return sendJson(req, res, 403, { error: 'تغییر مستقیم اسناد مالی یا تأیید حسابداری توسط همکار مجاز نیست.' });
      }
    }
    const delegationId = String(body.delegationId || '').trim();
    if (!delegationId) return sendJson(req, res, 400, { error: 'شناسه واگذاری الزامی است.' });

    const prev = readDb();
    const prevPriv = prev.privatePart || {};
    const accData = prevPriv.accData && typeof prevPriv.accData === 'object' ? { ...prevPriv.accData } : {};
    const delegations = Array.isArray(accData.delegations) ? [...accData.delegations] : [];
    const idx = delegations.findIndex((x) => x && !x.deletedAt && x.id === delegationId);
    if (idx < 0) {
      return sendJson(req, res, 403, { error: 'واگذاری معتبر یافت نشد.' });
    }
    const cur = delegations[idx];
    const reqType = String(body.resultType || 'followup').trim();
    const reqAction =
      reqType === 'payment_receipt'
        ? 'record_payment_receipt'
        : cur.scope?.refType === 'supplier_dispatch' && reqType === 'supplier_dispatch'
          ? 'confirm_supplier_dispatch'
          : 'record_followup';

    const refCheck =
      body.refType && body.refId ? { refType: String(body.refType), refId: String(body.refId) } : null;

    if (!canAccessPrivate(user) && !isDelegationActiveForUser(cur, user, reqAction, refCheck)) {
      return sendJson(req, res, 403, { error: 'این واگذاری منقضی یا لغو شده یا مجوز ثبت این عملیات برای شما فعال نیست.' });
    }

    const rawAmtSrv = String(body.amount ?? '').replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\u066B/g, '.').replace(/[\u066C\u060C,\s]+/g, '');
    const amountVal = Math.max(0, Math.round(Number(rawAmtSrv) || 0));
    const noteVal = String(body.note || '').trim().slice(0, 300);
    const receiptTextVal = String(body.receiptText || '').trim().slice(0, 400);
    const receiptImageIdVal = String(body.receiptImageId || '').trim().slice(0, 120);
    if (reqAction === 'record_payment_receipt' && amountVal <= 0 && !receiptTextVal && !receiptImageIdVal) {
      return sendJson(req, res, 400, { error: 'ثبت مبلغ یا مشخصات رسید پرداخت الزامی است.' });
    }
    if (reqAction !== 'record_payment_receipt' && !noteVal && !receiptImageIdVal) {
      return sendJson(req, res, 400, { error: 'ثبت شرح نتیجه پیگیری الزامی است.' });
    }

    const now = Date.now();
    const submission = {
      id: `sub_${crypto.randomBytes(6).toString('hex')}`,
      type: reqType.slice(0, 40),
      action: reqAction,
      amount: amountVal,
      paidAt: String(body.paidAt || '').trim().slice(0, 20),
      accountHint: String(body.accountHint || '').trim().slice(0, 80),
      receiptImageId: receiptImageIdVal,
      receiptText: receiptTextVal,
      note: noteVal,
      nextDate: String(body.nextDate || '').trim().slice(0, 20),
      submittedBy: user.email,
      submittedAt: now,
      approvalStatus: 'pending_accountant',
      reviewedBy: '',
      reviewedAt: 0,
      rejectReason: '',
    };

    const nextDel = {
      ...cur,
      pendingSubmission: submission,
      resultNote: noteVal,
      resultType: submission.type,
      version: (cur.version || 0) + 1,
      updatedAt: now,
      updatedBy: user.email,
    };
    delegations[idx] = nextDel;
    accData.delegations = delegations;
    const prevAudit = Array.isArray(accData.audit) ? accData.audit : [];
    accData.audit = [
      {
        id: `aud_del_${crypto.randomBytes(6).toString('hex')}`,
        at: now,
        by: user.email,
        action: 'submit_delegated_result',
        entity: 'delegation',
        entityId: nextDel.id,
        after: { submissionId: submission.id, approvalStatus: 'pending_accountant', amount: amountVal },
      },
      ...prevAudit,
    ].slice(0, 5000);

    const next = {
      ...prev,
      privatePart: { ...prevPriv, accData },
      rev: (prev.rev || 1) + 1,
      updatedAt: now,
      updatedBy: user.email,
    };
    writeDbAtomic(next);
    return sendJson(req, res, 200, { ok: true, delegation: nextDel, rev: next.rev });
  }

  if (pathname === '/api/v1/delegations/approve' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!hasRouteRole(user, 'POST:/api/v1/delegations/approve')) {
      return sendJson(req, res, 403, { error: 'فقط مدیر یا حسابدار مجاز به تأیید واگذاری است.' });
    }
    const body = await readJsonBody(req);
    const delegationId = String(body?.delegationId || '').trim();
    const mode = String(body?.mode || 'submission').trim();
    if (!delegationId) return sendJson(req, res, 400, { error: 'شناسه واگذاری الزامی است.' });

    const prev = readDb();
    const prevPriv = prev.privatePart || {};
    const accData = prevPriv.accData && typeof prevPriv.accData === 'object' ? { ...prevPriv.accData } : {};
    const delegations = Array.isArray(accData.delegations) ? [...accData.delegations] : [];
    const idx = delegations.findIndex((x) => x && !x.deletedAt && x.id === delegationId);
    if (idx < 0) return sendJson(req, res, 404, { error: 'واگذاری یافت نشد.' });

    const cur = delegations[idx];
    const now = Date.now();
    let nextDel;
    if (mode === 'access') {
      const ttlHours = Math.max(1, Math.min(720, Number(body?.ttlHours || 72) || 72));
      nextDel = {
        ...cur,
        status: 'active',
        expiresAt: cur.expiresAt > now && !body?.ttlHours ? cur.expiresAt : now + ttlHours * 3_600_000,
        approvedBy: user.email,
        approvedAt: now,
        version: (cur.version || 0) + 1,
        updatedAt: now,
        updatedBy: user.email,
      };
    } else {
      const sub = cur.pendingSubmission;
      if (!sub || sub.approvalStatus !== 'pending_accountant') {
        return sendJson(req, res, 400, { error: 'نتیجه منتظر تأییدی برای این واگذاری وجود ندارد.' });
      }
      const approveDecision = body?.decision === 'reject' ? 'rejected' : 'approved';
      nextDel = {
        ...cur,
        status: approveDecision === 'approved' ? 'completed' : cur.status,
        completedAt: approveDecision === 'approved' ? now : cur.completedAt || 0,
        pendingSubmission: {
          ...sub,
          approvalStatus: approveDecision,
          reviewedBy: user.email,
          reviewedAt: now,
          rejectReason: approveDecision === 'rejected' ? String(body?.reason || '').trim().slice(0, 200) : '',
        },
        version: (cur.version || 0) + 1,
        updatedAt: now,
        updatedBy: user.email,
      };
    }

    delegations[idx] = nextDel;
    accData.delegations = delegations;
    const prevAudit = Array.isArray(accData.audit) ? accData.audit : [];
    accData.audit = [
      {
        id: `aud_del_${crypto.randomBytes(6).toString('hex')}`,
        at: now,
        by: user.email,
        action: mode === 'access' ? 'approve_delegation' : 'review_delegated_submission',
        entity: 'delegation',
        entityId: nextDel.id,
        after: { status: nextDel.status, approvalStatus: nextDel.pendingSubmission?.approvalStatus || '' },
      },
      ...prevAudit,
    ].slice(0, 5000);

    const next = {
      ...prev,
      privatePart: { ...prevPriv, accData },
      rev: (prev.rev || 1) + 1,
      updatedAt: now,
      updatedBy: user.email,
    };
    writeDbAtomic(next);
    auditLog.append({
      event: 'financial_op',
      actor: user.email,
      role: user.role,
      target: `delegation:${delegationId}`,
      ip: clientIp(req),
      detail: { mode, decision: nextDel.pendingSubmission?.approvalStatus || nextDel.status },
    });
    return sendJson(req, res, 200, { ok: true, delegation: nextDel, rev: next.rev });
  }

  if (pathname === '/api/v1/delegations/revoke' && req.method === 'POST') {
    const user = authenticate(req);
    if (!user) return sendJson(req, res, 401, { error: 'ابتدا با حساب کاربری خود وارد سرور شوید.' });
    if (!hasRouteRole(user, 'POST:/api/v1/delegations/revoke')) {
      auditLog.append({ event: 'forbidden_403', actor: user.email, role: user.role, target: pathname, ip: clientIp(req) });
      return sendJson(req, res, 403, { error: 'فقط مدیر یا حسابدار مجاز به لغو واگذاری است.' });
    }
    const body = await readJsonBody(req);
    const delegationId = String(body?.delegationId || '').trim();
    if (!delegationId) return sendJson(req, res, 400, { error: 'شناسه واگذاری الزامی است.' });

    const prev = readDb();
    const prevPriv = prev.privatePart || {};
    const accData = prevPriv.accData && typeof prevPriv.accData === 'object' ? { ...prevPriv.accData } : {};
    const delegations = Array.isArray(accData.delegations) ? [...accData.delegations] : [];
    const idx = delegations.findIndex((x) => x && !x.deletedAt && x.id === delegationId);
    if (idx < 0) return sendJson(req, res, 404, { error: 'واگذاری یافت نشد.' });

    const cur = delegations[idx];
    const now = Date.now();
    const nextDel = {
      ...cur,
      status: 'revoked',
      revokedBy: user.email,
      revokedAt: now,
      revokeReason: String(body?.reason || 'لغو دستی').trim().slice(0, 200),
      version: (cur.version || 0) + 1,
      updatedAt: now,
      updatedBy: user.email,
    };
    delegations[idx] = nextDel;
    accData.delegations = delegations;
    const prevAudit = Array.isArray(accData.audit) ? accData.audit : [];
    accData.audit = [
      {
        id: `aud_del_${crypto.randomBytes(6).toString('hex')}`,
        at: now,
        by: user.email,
        action: 'revoke_delegation',
        entity: 'delegation',
        entityId: nextDel.id,
        after: { status: 'revoked', reason: nextDel.revokeReason },
      },
      ...prevAudit,
    ].slice(0, 5000);

    const next = {
      ...prev,
      privatePart: { ...prevPriv, accData },
      rev: (prev.rev || 1) + 1,
      updatedAt: now,
      updatedBy: user.email,
    };
    writeDbAtomic(next);
    auditLog.append({
      event: 'financial_op',
      actor: user.email,
      role: user.role,
      target: `delegation_revoke:${delegationId}`,
      ip: clientIp(req),
    });
    return sendJson(req, res, 200, { ok: true, delegation: nextDel, rev: next.rev });
  }

  return sendJson(req, res, 404, { error: 'مسیر API یافت نشد.' });
}

const STATIC_COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.webmanifest']);
const STATIC_ENTRY_CACHE = new Map();
const MAX_STATIC_CACHE_ENTRIES = 500;
const WEB_ROOT_REAL = fs.existsSync(WEB_ROOT) ? fs.realpathSync(WEB_ROOT) : WEB_ROOT;

function getStaticEntry(filePath) {
  try {
    const st = fs.statSync(filePath);
    const cached = STATIC_ENTRY_CACHE.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
    if (st.size > 8 * 1024 * 1024) return null;
    const raw = fs.readFileSync(filePath);
    const gz = raw.length > 800 ? zlib.gzipSync(raw, { level: 9 }) : null;
    let br = null;
    if (raw.length > 800) {
      try {
        br = zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
        });
      } catch { br = null; }
    }
    const etag = `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20)}"`;
    const entry = { mtimeMs: st.mtimeMs, size: st.size, raw, gz, br, etag };
    if (STATIC_ENTRY_CACHE.size >= MAX_STATIC_CACHE_ENTRIES) {
      const oldestKey = STATIC_ENTRY_CACHE.keys().next().value;
      if (oldestKey) STATIC_ENTRY_CACHE.delete(oldestKey);
    }
    STATIC_ENTRY_CACHE.set(filePath, entry);
    return entry;
  } catch {
    return null;
  }
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    setCommonHeaders(req, res);
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (decoded.includes('\0') || decoded.includes('\\') || /(^|[\\/])\./.test(decoded)) {
    setCommonHeaders(req, res);
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(WEB_ROOT, relative);

  if (resolved !== WEB_ROOT && !resolved.startsWith(WEB_ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    filePath = path.join(WEB_ROOT, 'index.html');
  }

  try {
    const realFile = fs.realpathSync(filePath);
    if (realFile !== WEB_ROOT_REAL && !realFile.startsWith(WEB_ROOT_REAL + path.sep)) {
      setCommonHeaders(req, res);
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    filePath = realFile;
  } catch {
    setCommonHeaders(req, res);
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  setCommonHeaders(req, res);
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self';"
  );
  const isCodeAsset = ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css';
  const reqQuery = String(req.url || '').includes('?v=');
  const cachePolicy =
    ext === '.html'
      ? 'no-cache'
      : reqQuery && (ext === '.js' || ext === '.mjs' || ext === '.css' || ext === '.woff2' || ext === '.webp' || ext === '.png')
        ? 'public, max-age=31536000, immutable'
        : isCodeAsset
          ? 'no-cache'
          : 'public, max-age=86400';
  res.setHeader('Cache-Control', cachePolicy);

  // فایل‌های متنی: فشرده‌سازی brotli/gzip و ETag تا بارگذاری روی اینترنت موبایل سریع باشد
  // و فایل‌های نسخه‌دار (?v=...) با immutable بدون درخواست اضافه از کش مرورگر خوانده شوند.
  if (STATIC_COMPRESSIBLE.has(ext)) {
    const entry = getStaticEntry(filePath);
    if (entry) {
      res.setHeader('ETag', entry.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      if (req.headers['if-none-match'] === entry.etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const acceptsBr = /\bbr\b/.test(acceptEnc);
      const acceptsGzip = /\bgzip\b/.test(acceptEnc);
      let body = entry.raw;
      if (acceptsBr && entry.br) {
        body = entry.br;
        res.setHeader('Content-Encoding', 'br');
      } else if (acceptsGzip && entry.gz) {
        body = entry.gz;
        res.setHeader('Content-Encoding', 'gzip');
      }
      res.setHeader('Content-Length', body.length);
      res.writeHead(200, { 'Content-Type': contentType });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(body);
      return;
    }
  }

  res.writeHead(200, { 'Content-Type': contentType });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  streamFileSafely(filePath, res);
}

function streamFileSafely(filePath, res) {
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

/* ---------- سرویس‌ورکر برنامه (نسخه‌بندی‌شده؛ کد برنامه روی گوشی می‌ماند) ---------- */
const SW_PRECACHE_DIRS = ['src', 'styles', 'config', 'assets'];
let swCache = { at: 0, body: '', build: '', builtAt: 0 };

function listSwFiles(dirAbs, relBase, out) {
  let items = [];
  try {
    items = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const it of items) {
    if (it.name.startsWith('.')) continue;
    const abs = path.join(dirAbs, it.name);
    const rel = `${relBase}/${it.name}`;
    if (it.isDirectory()) listSwFiles(abs, rel, out);
    else if (it.isFile()) out.push({ abs, rel });
  }
}

function buildServiceWorkerSource() {
  const now = Date.now();
  if (swCache.body && now - swCache.at < 30_000) return swCache.body;
  const files = [];
  for (const d of SW_PRECACHE_DIRS) listSwFiles(path.join(WEB_ROOT, d), `/${d}`, files);
  files.push({ abs: path.join(WEB_ROOT, 'index.html'), rel: '/index.html' });
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  const h = crypto.createHash('sha1');
  const urls = [];
  let builtAt = 0;
  for (const f of files) {
    const entry = getStaticEntry(f.abs);
    if (!entry) continue;
    urls.push(f.rel);
    h.update(`${f.rel}:${entry.etag}\n`);
    try {
      builtAt = Math.max(builtAt, fs.statSync(f.abs).mtimeMs);
    } catch {
      /* ignore */
    }
  }
  const build = h.digest('hex').slice(0, 16);
  const body = `/* Emperor service worker — build ${build} */
const BUILD = ${JSON.stringify(build)};
const APP_CACHE = 'emperor-app-' + BUILD;
const VENDOR_CACHE = 'emperor-vendor-v1';
const PRECACHE = ${JSON.stringify(urls)};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    for (let i = 0; i < PRECACHE.length; i += 8) {
      await Promise.all(PRECACHE.slice(i, i + 8).map(async (u) => {
        const res = await fetch(u, { cache: 'reload' });
        if (!res.ok) throw new Error('precache failed: ' + u);
        await cache.put(u, res);
      }));
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('emperor-app-') && k !== APP_CACHE).map((k) => caches.delete(k)));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p.startsWith('/api/') || p === '/sw.js' || p === '/version.json') return;
  if (p.startsWith('/vendor/')) {
    event.respondWith((async () => {
      const cache = await caches.open(VENDOR_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(APP_CACHE);
    const key = req.mode === 'navigate' ? '/index.html' : req;
    const hit = await cache.match(key, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
`;
  swCache = { at: now, body, build, builtAt: Math.round(builtAt) };
  return body;
}

function serveVersionInfo(req, res) {
  buildServiceWorkerSource();
  setCommonHeaders(req, res);
  const body = Buffer.from(JSON.stringify({ build: swCache.build, builtAt: swCache.builtAt }), 'utf8');
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function serveServiceWorker(req, res) {
  setCommonHeaders(req, res);
  const body = Buffer.from(buildServiceWorkerSource(), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'no-cache, max-age=0',
    'Service-Worker-Allowed': '/',
    'Content-Length': body.length,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname.startsWith('/api/v1/')) {
      const t0 = Date.now();
      res.on('finish', () => supervisor.recordRequest(req.method || 'GET', url.pathname, res.statusCode, Date.now() - t0));
      await handleApi(req, res, url.pathname);
    } else if (url.pathname.startsWith('/api/')) {
      sendJson(req, res, 404, { error: 'مسیر API یافت نشد.' });
    } else if (url.pathname === '/version.json' && (req.method === 'GET' || req.method === 'HEAD')) {
      serveVersionInfo(req, res);
    } else if (url.pathname === '/sw.js' && (req.method === 'GET' || req.method === 'HEAD')) {
      serveServiceWorker(req, res);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    const isAborted =
      err?.status === 499 ||
      err?.silent === true ||
      err?.code === 'ECONNRESET' ||
      String(err?.message || '').toLowerCase().includes('aborted');
    if (isAborted) {
      if (!res.headersSent) sendJson(req, res, 499, { error: 'ارتباط قطع شد.', code: 'client_aborted' });
      return;
    }
    const status = err?.status || 500;
    if (status >= 500) console.error(err);
    const safe = status < 500 || err?.expose;
    if (!res.headersSent) sendJson(req, res, status, { error: safe ? err.message : 'خطای داخلی سرور' });
  }
});
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;
server.requestTimeout = 300_000;

server.listen(PORT, HOST, () => {
  try {
    const initCleanup = cleanupServerBackups();
    if (initCleanup.removedCount > 0 || initCleanup.staleTmpRemoved > 0) {
      console.log(
        `Startup backup retention cleanup: removed ${initCleanup.removedCount} old backup(s) and ${initCleanup.staleTmpRemoved} stale temp file(s).`
      );
    }
  } catch (err) {
    console.warn('Startup backup cleanup warning:', err?.message || err);
  }
  const cleanupTimer = setInterval(() => {
    try {
      cleanupServerBackups();
    } catch (err) {
      console.warn('Periodic backup cleanup warning:', err?.message || err);
    }
  }, BACKUP_CLEANUP_INTERVAL_MS);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  // زمان‌بند ساعتی بستن خودکار سفارش‌ها (پیش‌فرض کاملاً خاموش مگر WORKFLOW_AUTOCLOSE=1)
  const autoCloseEnabledByEnv = process.env.WORKFLOW_AUTOCLOSE === '1';
  const runWorkflowAutoCloseCycle = () => {
    if (!autoCloseEnabledByEnv) return 0;
    try {
      const prev = readDb();
      const orders = Array.isArray(prev?.publicPart?.orders) ? [...prev.publicPart.orders] : [];
      if (!orders.length) return 0;
      const acCfg = sanitizeAutoCloseConfig(prev?.publicPart?.workflowSettings?.autoClose || DEFAULT_AUTOCLOSE_CONFIG);
      if (!acCfg.enabled) return 0;
      const nowMs = Date.now();
      let closedCount = 0;
      for (let i = 0; i < orders.length; i += 1) {
        const ord = orders[i];
        if (!isAutoCloseCandidate(ord, acCfg, nowMs)) continue;
        const r = applyWorkflowTransition(
          ord,
          { action: 'auto_close', note: `بستن خودکار پس از ${acCfg.days} روز از ارسال کامل` },
          { role: 'system', name: 'سیستم', uid: 'system' },
          { now: nowMs }
        );
        if (r.ok) {
          orders[i] = r.order;
          closedCount += 1;
        }
      }
      if (closedCount > 0) {
        const next = {
          ...prev,
          publicPart: { ...(prev.publicPart || {}), orders },
          rev: (prev.rev || 1) + 1,
          updatedAt: nowMs,
          updatedBy: 'system',
        };
        writeDbAtomic(next);
        auditLog.append({ event: 'workflow_auto_close', actor: 'سیستم', role: 'system', detail: { closedCount, scope: acCfg.scope, days: acCfg.days } });
        console.log(`Workflow auto-close: closed ${closedCount} order(s).`);
      }
      return closedCount;
    } catch (err) {
      console.warn('Workflow auto-close warning:', err?.message || err);
      return 0;
    }
  };
  if (autoCloseEnabledByEnv) {
    const acTimer = setInterval(runWorkflowAutoCloseCycle, 3600_000);
    if (typeof acTimer.unref === 'function') acTimer.unref();
  }

  // زمان‌بند یادآوری سفارش‌های تأخیردار (درون‌برنامه‌ای + بله اختیاری با رعایت ساعات سکوت تهران)
  let lastAppReminderAt = 0;
  let lastBaleReminderAt = 0;
  const runWorkflowReminderCycle = async () => {
    try {
      const db = readDb();
      const orders = Array.isArray(db?.publicPart?.orders) ? db.publicPart.orders : [];
      if (!orders.length) return 0;
      const slaCfg = sanitizeSlaConfig(db?.publicPart?.workflowSettings?.sla || DEFAULT_SLA_CONFIG);
      const remCfg = sanitizeReminderConfig(db?.publicPart?.workflowSettings?.reminders || DEFAULT_REMINDER_CONFIG);
      const nowMs = Date.now();
      const overdue = [];
      for (const ord of orders) {
        if (!ord || ord.archived || ord.status === 'cancelled') continue;
        const ov = computeOverdueInfo(ord, slaCfg, nowMs);
        if (ov?.overdue) overdue.push({ ord, ov });
      }
      if (!overdue.length) return 0;

      const appCooldownMs = Math.max(5, Number(remCfg.appIntervalMinutes) || 10) * 60_000;
      if (nowMs - lastAppReminderAt >= appCooldownMs) {
        lastAppReminderAt = nowMs;
        const top = overdue[0];
        try {
          livePublishWorkflow({
            id: `wfrem_${nowMs}`,
            kind: 'overdue_reminder',
            orderId: top.ord.id,
            oc: top.ord.oc || top.ord.code || '',
            stage: top.ov.stage,
            stageLabel: WORKFLOW_STAGES[top.ov.stage]?.label || top.ov.stage,
            seller: top.ord.seller || 'نامشخص',
            sellerUserId: top.ord.sellerUserId || '',
            broadcast: true,
            product: top.ord.product || '',
            reason: `${overdue.length} سفارش از زمان مجاز عبور کرده است`,
            actor: 'سیستم',
            actorId: 'system',
            preview: `یادآوری تأخیر گردش‌کار (${overdue.length} سفارش)`,
          });
        } catch { /* خطای انتشار یادآور زنده نباید سرور را متوقف کند */ }
      }

      const baleToken = String(process.env.SUPERVISOR_BALE_TOKEN || process.env.BALE_BOT_TOKEN || '').trim();
      const baleChatIds = String(process.env.BALE_WORKFLOW_CHAT_IDS || process.env.BALE_CHAT_IDS || '').split(/[,\s]+/).filter((x) => /^-?\d+$/.test(x));
      const baleCooldownMs = Math.max(10, Number(remCfg.baleIntervalMinutes) || 60) * 60_000;
      if (baleToken && baleChatIds.length && !isQuietHourTehran(nowMs, remCfg) && (nowMs - lastBaleReminderAt >= baleCooldownMs)) {
        lastBaleReminderAt = nowMs;
        const baleBase = String(process.env.BALE_API_BASE || 'https://tapi.bale.ai').trim().replace(/\/+$/, '');
        const summary = overdue.slice(0, 5).map(({ ord, ov }) => `• #${ord.oc || ord.code || ord.id} — ${WORKFLOW_STAGES[ov.stage]?.label || ov.stage}`).join('\n');
        const text = `⏰ یادآوری گردش‌کار سفارش‌ها\n${overdue.length} سفارش از زمان مجاز عبور کرده است:\n${summary}`;
        for (const chatId of baleChatIds) {
          try {
            await fetch(`${baleBase}/bot${baleToken}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900) }),
              signal: AbortSignal.timeout(15000),
            });
          } catch { /* خطای بله نباید سرور را متوقف کند */ }
        }
      }
      return overdue.length;
    } catch {
      return 0;
    }
  };
  // یادآور تأخیر: پیش‌فرض خاموش. با WORKFLOW_REMINDERS=1 روشن می‌شود (تا سفارش‌های قدیمی سیل اعلان نسازند)
  if (process.env.WORKFLOW_REMINDERS === '1') {
    const remTimer = setInterval(runWorkflowReminderCycle, 5 * 60_000);
    if (typeof remTimer.unref === 'function') remTimer.unref();
  }

  // همگام‌سازی خودکار رهگیری آمادست: فقط با AMADAST_AUTO_SYNC=1 و وقتی اتصال تنظیم شده
  if (process.env.AMADAST_AUTO_SYNC === '1') {
    const amdTimer = setInterval(() => { amadastSyncTracking(null).catch(() => {}); }, 10 * 60_000);
    if (typeof amdTimer.unref === 'function') amdTimer.unref();
  }

  supervisor.start();
  createBaleOwnerBot({ supervisor, baleLinks }).start();
  console.log(`Emperor Panel Server listening on http://${HOST}:${PORT}`);
  console.log(`Workflow auto-close env gate: ${autoCloseEnabledByEnv ? 'ENABLED (WORKFLOW_AUTOCLOSE=1)' : 'DISABLED (default off)'}`);
  console.log(`Serving web from: ${WEB_ROOT}`);
  console.log(`Data volume path: ${DATA_DIR}`);
  console.log(`Backup retention policy: ${BACKUP_RETENTION_DAYS} days (max ${BACKUP_MAX_FILES} files)`);
  if (BACKUP_ENCRYPTION_KEY) {
    console.log('Server backup encryption: AES-256-GCM (scrypt) enabled.');
  } else if (process.env.NODE_ENV === 'production') {
    console.error('CRITICAL SECURITY WARNING: BACKUP_ENCRYPTION_KEY is empty in production! Set BACKUP_ENCRYPTION_KEY or STRICT_BACKUP_KEY_EXIT=1.');
  } else {
    console.warn('SECURITY WARNING: BACKUP_ENCRYPTION_KEY is empty. Server backups are stored unencrypted.');
  }
  if (JWT_SECRET_WEAK_ENV) {
    console.warn('SECURITY WARNING: JWT_SECRET in .env is shorter than 32 characters.');
  }
  if (!CDR_WEBHOOK_SECRET) {
    console.warn('SECURITY WARNING: CDR_WEBHOOK_SECRET is empty. Telefonchy CDR webhook endpoint is disabled.');
  }
  if (!ADMIN_AUTH_READY) {
    console.warn(
      ADMIN_PASSWORD_WEAK
        ? 'SECURITY WARNING: ADMIN_PASSWORD is weak or default. Login endpoint is CLOSED until a strong password (min 8 mixed chars) is set in .env.'
        : 'SECURITY WARNING: ADMIN_PASSWORD is not set. Login endpoint is CLOSED until ADMIN_PASSWORD is configured in .env.'
    );
  }
});
