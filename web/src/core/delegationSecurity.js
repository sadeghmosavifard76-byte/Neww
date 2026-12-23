/**
 * قواعد امنیتی و پاک‌سازی داده برای تفویض کار محدود (Delegation Security)
 * جداشده از security.js برای سبک نگه‌داشتن باندل شروع برنامه (< 180KB)
 */

import { cleanText } from './security.js';

export const DELEGATION_ALLOWED_ACTIONS = Object.freeze([
  'view_contact',
  'record_followup',
  'record_payment_receipt',
  'view_order_summary',
  'confirm_supplier_dispatch',
]);

export const DELEGATION_ACTION_LABELS = Object.freeze({
  view_contact: 'مشاهده تماس و مشخصات مشتری',
  record_followup: 'ثبت نتیجه پیگیری / تماس',
  record_payment_receipt: 'ثبت رسید پرداخت (نیاز به تأیید حسابدار)',
  view_order_summary: 'مشاهده خلاصه سفارش (بدون قیمت خرید و سود)',
  confirm_supplier_dispatch: 'تأیید ارسال تأمین‌کننده',
});

export const DELEGATION_HIGH_PRIV_BLACKLIST = Object.freeze([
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

const HIGH_PRIV_SET = new Set(DELEGATION_HIGH_PRIV_BLACKLIST);
const ALLOWED_DELEGATED_SET = new Set(DELEGATION_ALLOWED_ACTIONS);

export function normalizeIdentityToken(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

function collectActorTokens(roleState, actorUser = null) {
  const tokens = new Set();
  const sources = [
    actorUser?.id,
    actorUser?.name,
    actorUser?.email,
    roleState?.userId,
    roleState?.operatorName,
    roleState?.name,
    roleState?.email,
  ];
  for (const s of sources) {
    const t = normalizeIdentityToken(s);
    if (t) tokens.add(t);
  }
  return tokens;
}

/**
 * بررسی دسترسی موقت و محدود همکار از طریق تفویض کار (Delegation)
 * هرگز مجوز دسترسی به قیمت خرید، سود، موجودی بانک یا دفتر کل صادر نمی‌کند.
 */
export function canDelegated(roleState, delegation, action, ref = null, { now = Date.now(), actorUser = null } = {}) {
  if (roleState?.isAdmin || roleState?.role === 'admin' || roleState?.permissions?.includes('*')) {
    return !HIGH_PRIV_SET.has(action) || Boolean(roleState?.isAdmin || roleState?.role === 'admin' || roleState?.permissions?.includes('*'));
  }
  if (!action || HIGH_PRIV_SET.has(action) || !ALLOWED_DELEGATED_SET.has(action)) {
    return false;
  }
  if (!delegation || typeof delegation !== 'object' || delegation.deletedAt) return false;
  if (delegation.status !== 'active') return false;
  const exp = Number(delegation.expiresAt || 0);
  if (exp > 0 && exp <= now) return false;

  const actorTokens = collectActorTokens(roleState, actorUser);
  if (actorTokens.size > 0) {
    const assigneeTokens = [
      delegation.assigneeId,
      delegation.assigneeName,
      delegation.assigneeEmail,
    ]
      .map(normalizeIdentityToken)
      .filter(Boolean);
    if (!assigneeTokens.some((tok) => actorTokens.has(tok))) {
      return false;
    }
  } else if (actorUser) {
    return false;
  }

  const scope = delegation.scope;
  if (!scope || !scope.refType || !scope.refId) return false;
  const scopeActs = Array.isArray(scope.actions) ? scope.actions : [];
  if (!scopeActs.includes(action)) return false;

  if (ref && typeof ref === 'object') {
    const rType = String(ref.refType || '');
    const rId = String(ref.refId || '');
    if (!rType || !rId) return false;
    if (String(scope.refType) !== rType || String(scope.refId) !== rId) {
      return false;
    }
  }
  return true;
}

const SENSITIVE_DELEGATED_KEYS = new Set([
  'buy',
  'buyCost',
  'profit',
  'netProfit',
  'grossProfit',
  'margin',
  'marginBp',
  'bankBalance',
  'openingBalance',
  'commission',
  'cashTxns',
  'accounts',
  'expenses',
  'otherCost',
  'shipCost',
  'packCost',
  'accounting',
  'unitBuyPrice',
  'payableTotal',
  'settlements',
]);

/**
 * پاک‌سازی رکورد پیش از نمایش یا ارسال به همکار عادی در قالب تفویض کار
 * (حذف کامل قیمت خرید، سود، موجودی بانک، پورسانت و سندهای دیگر)
 */
export function sanitizeDelegatedRecordForAssignee(record, refType = '') {
  if (!record || typeof record !== 'object') return null;
  const type = String(refType || record.refType || '').trim();
  if (type === 'installment' || type === 'order_installment') {
    const amount = Math.max(0, Math.round(Number(record.amount || 0)));
    const paidAmount = Math.max(0, Math.round(Number(record.paidAmount || 0)));
    return {
      id: cleanText(record.id || record.installmentId || '', 80),
      refType: type,
      refId: cleanText(record.refId || record.id || '', 80),
      orderId: cleanText(record.orderId || '', 80),
      orderCode: cleanText(record.orderCode || record.code || '', 40),
      installmentId: cleanText(record.installmentId || record.id || '', 80),
      title: cleanText(record.title || '', 140),
      customerName: cleanText(record.customerName || '', 80),
      customerPhone: cleanText(record.customerPhone || record.phone || '', 30),
      dueDate: cleanText(record.dueDate || record.dueAt || '', 20),
      amount,
      paidAmount,
      remaining: Math.max(0, amount - paidAmount),
      status: cleanText(record.status || 'pending', 30),
      note: cleanText(record.note || '', 240),
    };
  }
  if (type === 'reminder') {
    return {
      id: cleanText(record.id || '', 80),
      type: cleanText(record.type || 'follow_up', 40),
      title: cleanText(record.title || '', 140),
      dueAt: cleanText(record.dueAt || '', 20),
      orderId: cleanText(record.orderId || '', 80),
      orderCode: cleanText(record.orderCode || '', 40),
      customerName: cleanText(record.customerName || '', 80),
      customerPhone: cleanText(record.customerPhone || '', 30),
      amount: Math.max(0, Math.round(Number(record.amount || 0))),
      remaining: Math.max(0, Math.round(Number(record.remaining || 0))),
      status: cleanText(record.status || 'open', 30),
      note: cleanText(record.note || '', 240),
      followUps: Array.isArray(record.followUps) ? record.followUps.slice(0, 10) : [],
    };
  }
  if (type === 'order') {
    const amount = Math.max(0, Math.round(Number(record.amount ?? record.amountToman ?? 0)));
    const deposit = Math.max(0, Math.round(Number(record.deposit ?? 0)));
    const safeLines = Array.isArray(record.lines)
      ? record.lines.map((ln) => ({
          lineId: cleanText(ln?.lineId || '', 80),
          name: cleanText(ln?.name || '', 140),
          qty: Math.max(1, Math.trunc(Number(ln?.qty) || 1)),
          unitPrice: Math.max(0, Math.round(Number(ln?.unitPrice ?? ln?.price ?? 0))),
          ...(ln?.color ? { color: cleanText(ln.color, 40) } : {}),
          ...(ln?.size ? { size: cleanText(String(ln.size), 24) } : {}),
          ...(ln?.supplier ? { supplier: cleanText(ln.supplier, 60) } : {}),
          ...(ln?.supplierId ? { supplierId: cleanText(ln.supplierId, 60) } : {}),
          ...(ln?.sourcing ? { sourcing: ln.sourcing === 'warehouse' ? 'warehouse' : 'supplier' } : {}),
        }))
      : undefined;
    return {
      id: cleanText(record.id || '', 80),
      code: record.oc || record.code || '',
      date: cleanText(record.date || '', 20),
      customerName: cleanText(record.customerName || '', 80),
      phone: cleanText(record.displayPhone || record.phone || '', 30),
      city: cleanText(record.city || '', 40),
      product: cleanText(record.product || '', 140),
      color: cleanText(record.color || '', 40),
      size: cleanText(record.size || '', 24),
      ...(safeLines ? { lines: safeLines } : {}),
      amount,
      deposit,
      remaining: Math.max(0, amount - deposit),
      status: cleanText(record.status || '', 30),
      carrierId: cleanText(record.carrierId || record.parcel?.carrierId || 'post', 40),
      barcode: cleanText(record.parcel?.barcode || record.barcode || '', 50),
      notes: cleanText(record.notes || '', 240),
    };
  }
  if (type === 'supplier_dispatch') {
    return {
      id: cleanText(record.id || '', 80),
      supplierId: cleanText(record.supplierId || '', 80),
      supplierName: cleanText(record.supplierName || '', 80),
      sentAt: cleanText(record.sentAt || '', 20),
      deliveryMode: cleanText(record.deliveryMode || '', 40),
      status: cleanText(record.status || '', 40),
      itemCount: Array.isArray(record.lineIds) ? record.lineIds.length : Number(record.itemCount || 0),
      note: cleanText(record.note || '', 240),
    };
  }
  const out = {};
  for (const [k, v] of Object.entries(record)) {
    if (SENSITIVE_DELEGATED_KEYS.has(k)) continue;
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}
