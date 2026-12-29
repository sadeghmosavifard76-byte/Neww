/**
 * هم‌هویت‌سازی امن مشتریان در سمت کلاینت (Lazy-loaded)
 * - F-01: code یا phone به‌تنهایی هرگز مجوز ادغام یا حذف نیست؛ تعارض‌ها حفظ و گزارش می‌شوند
 * - F-02: dedupe / pull / push / retry خودکار هرگز id یا customerCode را تغییر نمی‌دهد
 * - F-03: برنامه ارسال مجدد بعد از 409 با مقایسه محتوای واقعی + زمان (نه فقط updatedAt)
 * - F-04: baseline سرور فقط از پاسخ‌های واقعی سرور و شناسه‌های acceptedId به‌روزرسانی می‌شود
 * - F-05: snapshot خالی/ناقص هیچ‌گاه داده محلی را پاک یا dedupe نمی‌کند
 * - F-06: استفاده از یک پیاده‌سازی واحد validCustomerCode، normalizeName و toCanonicalPhone
 */

import { validCustomerCode, normalizeName, toCanonicalPhone } from '../core/customerIdentity.js';

export { validCustomerCode };

const knownServerByBase = new Map();

export function customerIdentityKeys(row) {
  const id = row?.id ? String(row.id) : '';
  const code = validCustomerCode(row?.code);
  const phone = toCanonicalPhone(row?.phone);
  const name = normalizeName(row?.name);
  const phoneNameKey = phone && name ? `${phone}|${name}` : '';
  return { id, code, phone, name, phoneNameKey };
}

/** اثرانگشت پایدار محتوای مشتری (بدون updatedAt) برای تشخیص تغییر واقعی حتی بدون timestamp */
export function customerContentHash(row) {
  if (!row || typeof row !== 'object') return '';
  const skip = new Set(['updatedAt', 'lastSyncAt']);
  const keys = Object.keys(row).filter((k) => !skip.has(k)).sort();
  const normalized = {};
  for (const k of keys) {
    if (k === 'code') normalized[k] = validCustomerCode(row[k]);
    else if (k === 'phone') normalized[k] = toCanonicalPhone(row[k]) || String(row[k] ?? '').trim();
    else if (k === 'name') normalized[k] = normalizeName(row[k]);
    else normalized[k] = row[k] === undefined ? null : row[k];
  }
  try {
    return JSON.stringify(normalized);
  } catch {
    return '';
  }
}

function mergeSameIdCustomerRow(localRow, remoteRow) {
  const localTime = Number(localRow?.updatedAt || 0);
  const remoteTime = Number(remoteRow?.updatedAt || 0);
  const winner = localTime >= remoteTime ? { ...localRow } : { ...remoteRow };

  // F-02: کد معتبر هیچ‌گاه نباید بی‌صدا به کد متفاوتی تغییر یابد؛ اگر یکی صفر/نامعتبر بود معتبر را حفظ کن
  const localCode = validCustomerCode(localRow?.code);
  const remoteCode = validCustomerCode(remoteRow?.code);
  let codeConflict = false;
  if (localCode && remoteCode && localCode !== remoteCode) {
    winner.code = localCode;
    codeConflict = true;
  } else if (localCode || remoteCode) {
    winner.code = localCode || remoteCode;
  }

  if (localRow?.archived || remoteRow?.archived) {
    const pr = +localRow?.restoredAt || 0;
    const ir = +remoteRow?.restoredAt || 0;
    const pa = +localRow?.archivedAt || 0;
    const ia = +remoteRow?.archivedAt || 0;
    const mr = Math.max(pr, ir);
    const ma = Math.max(pa, ia);
    if (
      pr > Math.max(ia, remoteTime) ||
      ir > Math.max(pa, localTime) ||
      (mr > 0 && mr > ma && mr >= Math.max(localTime, remoteTime))
    ) {
      winner.archived = false;
      winner.restoredAt = mr;
    } else {
      winner.archived = true;
    }
  }
  if (localRow?.deletedAt || remoteRow?.deletedAt) {
    winner.deletedAt = winner.deletedAt || localRow?.deletedAt || remoteRow?.deletedAt;
  }
  return { row: winner, codeConflict };
}

/**
 * ادغام ایمن مشتریان به همراه گزارش تعارض‌ها (بدون حذف یا تغییر خودکار کد/شناسه).
 * - فقط ردیف‌های با id دقیقاً یکسان ادغام می‌شوند.
 * - ردیف‌های فاقد id یا دارای تعارض code / نام+تلفن حفظ می‌شوند و در conflicts ثبت می‌گردند.
 * - اگر remoteArr خالی باشد، localArr بدون هیچ تغییری و بدون dedupe برگردانده می‌شود (F-05).
 */
export function mergeCustomersWithReport(localArr = [], remoteArr = []) {
  const conflicts = [];
  if (!Array.isArray(remoteArr) || !remoteArr.length) {
    const safeLocal = Array.isArray(localArr) ? [...localArr] : [];
    return { customers: safeLocal, conflicts };
  }
  if (!Array.isArray(localArr) || !localArr.length) {
    return { customers: [...remoteArr], conflicts };
  }

  const result = [];
  const remoteById = new Map();
  const codeOwner = new Map();
  const phoneNameOwner = new Map();
  const seenRemoteIds = new Set();

  for (const r of remoteArr) {
    if (!r || typeof r !== 'object') continue;
    if (!r.id) {
      conflicts.push({ reason: 'missing_id', source: 'remote', existingId: '', rowId: '' });
      result.push(r);
      continue;
    }
    const k = customerIdentityKeys(r);
    if (seenRemoteIds.has(k.id)) {
      conflicts.push({ reason: 'internal_duplicate_id', source: 'remote', existingId: k.id, rowId: k.id });
      result.push(r);
      continue;
    }
    seenRemoteIds.add(k.id);
    const idx = result.length;
    result.push(r);
    remoteById.set(k.id, idx);
    if (k.code && !codeOwner.has(k.code)) codeOwner.set(k.code, { id: k.id, phone: k.phone, name: k.name });
    if (k.phoneNameKey && !phoneNameOwner.has(k.phoneNameKey)) phoneNameOwner.set(k.phoneNameKey, { id: k.id, code: k.code });
  }

  const seenLocalIds = new Set();
  for (const l of localArr) {
    if (!l || typeof l !== 'object') continue;
    if (!l.id) {
      conflicts.push({ reason: 'missing_id', source: 'local', existingId: '', rowId: '' });
      result.push(l);
      continue;
    }
    const k = customerIdentityKeys(l);
    if (seenLocalIds.has(k.id)) {
      conflicts.push({ reason: 'internal_duplicate_id', source: 'local', existingId: k.id, rowId: k.id });
      result.push(l);
      continue;
    }
    seenLocalIds.add(k.id);

    if (remoteById.has(k.id)) {
      const idx = remoteById.get(k.id);
      const { row: merged, codeConflict } = mergeSameIdCustomerRow(l, result[idx]);
      result[idx] = merged;
      if (codeConflict) {
        conflicts.push({ reason: 'same_id_code_mismatch', source: 'local', existingId: k.id, rowId: k.id });
      }
      continue;
    }

    // F-01 / F-02: id متفاوت -> هرگز ادغام یا حذف نشود؛ فقط تعارض ثبت شود و هر دو ردیف حفظ شوند
    if (k.code && codeOwner.has(k.code)) {
      const owner = codeOwner.get(k.code);
      const sameIdentity = Boolean(k.phone && owner.phone && k.phone === owner.phone && k.name && owner.name && k.name === owner.name);
      conflicts.push({
        reason: sameIdentity ? 'candidate_conflict' : 'code_collision',
        source: 'local',
        existingId: owner.id,
        rowId: k.id,
      });
    } else if (k.phoneNameKey && phoneNameOwner.has(k.phoneNameKey)) {
      const owner = phoneNameOwner.get(k.phoneNameKey);
      conflicts.push({
        reason: 'candidate_conflict',
        source: 'local',
        existingId: owner.id,
        rowId: k.id,
      });
    } else {
      if (k.code) codeOwner.set(k.code, { id: k.id, phone: k.phone, name: k.name });
      if (k.phoneNameKey) phoneNameOwner.set(k.phoneNameKey, { id: k.id, code: k.code });
    }
    result.push(l);
  }

  return { customers: result, conflicts };
}

/**
 * ادغام ایمن مشتریان: فقط آرایه نتیجه را برمی‌گرداند (سازگار با فراخوانی قبلی).
 */
export function mergeCustomersByIdentity(localArr = [], remoteArr = []) {
  return mergeCustomersWithReport(localArr, remoteArr).customers;
}

/**
 * ذخیره حافظه‌ای baseline مشتریان شناخته‌شده و تأییدشده سرور (بدون تغییر localStorage یا صف آفلاین).
 * فقط metadata لازم و hash محتوا ذخیره می‌شود.
 */
export function rememberServerCustomers(baseUrl, list = [], { merge = false } = {}) {
  const key = String(baseUrl || '/api/v1');
  if (!Array.isArray(list)) return;
  const slim = (arr) =>
    arr
      .filter((r) => r && typeof r === 'object' && r.id)
      .map((r) => ({
        id: String(r.id),
        code: validCustomerCode(r.code),
        phone: toCanonicalPhone(r.phone),
        name: normalizeName(r.name),
        updatedAt: Number(r.updatedAt || 0),
        hash: customerContentHash(r),
      }));

  if (!merge) {
    knownServerByBase.set(key, slim(list));
    return;
  }
  const byId = new Map();
  for (const prev of knownServerByBase.get(key) || []) {
    if (prev && prev.id) byId.set(prev.id, prev);
  }
  for (const next of slim(list)) {
    byId.set(next.id, next);
  }
  knownServerByBase.set(key, Array.from(byId.values()));
}

export function getKnownServerCustomers(baseUrl) {
  return knownServerByBase.get(String(baseUrl || '/api/v1')) || [];
}

export function _clearKnownServerCustomersForTest() {
  knownServerByBase.clear();
}

/**
 * برنامه‌ریزی ارسال مجدد بعد از 409 (F-03):
 * - ردیف same-id بدون تغییر محتوا و بدون updatedAt جدیدتر (یا قدیمی‌تر از سرور) دوباره ارسال نمی‌شود.
 * - ردیف same-id با ویرایش واقعی یا updatedAt جدیدتر حتماً ارسال می‌شود.
 * - ردیف با id متفاوت (جدید یا کاندیدای تعارض) حفظ و ارسال می‌شود تا مسیر quarantine سرور آن را ثبت کند.
 */
export function planCustomersForConflictRetry(localCustomers = [], knownServer = []) {
  if (!Array.isArray(localCustomers) || !localCustomers.length) {
    return { toSend: [], skippedStaleIds: [] };
  }
  const serverById = new Map();
  for (const s of Array.isArray(knownServer) ? knownServer : []) {
    if (s && s.id) serverById.set(String(s.id), s);
  }

  const toSend = [];
  const skippedStaleIds = [];
  for (const row of localCustomers) {
    if (!row || typeof row !== 'object') continue;
    if (!row.id) {
      toSend.push(row);
      continue;
    }
    const srv = serverById.get(String(row.id));
    if (!srv) {
      toSend.push(row);
      continue;
    }
    const localHash = customerContentHash(row);
    const serverHash = srv.hash || '';
    const localTs = Number(row.updatedAt || 0);
    const serverTs = Number(srv.updatedAt || 0);

    const contentUnchanged = Boolean(localHash && serverHash && localHash === serverHash);
    const strictlyStaleTs = localTs > 0 && serverTs > 0 && localTs < serverTs;

    if (contentUnchanged && localTs <= serverTs) {
      skippedStaleIds.push(String(row.id));
      continue;
    }
    if (strictlyStaleTs && contentUnchanged) {
      skippedStaleIds.push(String(row.id));
      continue;
    }
    toSend.push(row);
  }

  return { toSend, skippedStaleIds };
}

/**
 * فیلتر صرفاً گزارشی برای شناسایی تکراری‌ها بدون حذف یا تغییر هیچ id/code (F-01 / F-02).
 * در حالت newOnly صرفاً ردیف‌هایی که id آن‌ها در سرور نیست برگردانده می‌شوند (نه حذف بر مبنای code).
 */
export function filterCustomersAgainstServer(localCustomers = [], knownServer = [], { newOnly = true } = {}) {
  if (!Array.isArray(localCustomers) || !localCustomers.length) return [];
  if (newOnly) {
    const serverIds = new Set(
      (Array.isArray(knownServer) ? knownServer : []).filter((s) => s && s.id).map((s) => String(s.id))
    );
    return localCustomers.filter((row) => row && typeof row === 'object' && (!row.id || !serverIds.has(String(row.id))));
  }
  return planCustomersForConflictRetry(localCustomers, knownServer).toSend;
}
