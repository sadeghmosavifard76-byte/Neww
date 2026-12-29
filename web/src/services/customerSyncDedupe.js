/**
 * هم‌هویت‌سازی مشتریان در سمت کلاینت هنگام pull / 409 / push (Lazy-loaded)
 * - از normalizeName در customerIdentity.js و toCanonicalPhone در crmEngine.js استفاده می‌کند
 * - هیچ‌گونه تغییری در localStorage یا صف آفلاین نمی‌دهد (صرفاً در حافظه و روی payload)
 * - ردیف محلی با id متفاوت ولی code یا (نام نرمال‌شده + شماره استاندارد) یکسان به ردیف سرور نگاشت می‌شود
 */

import { normalizeName } from '../core/customerIdentity.js';
import { toCanonicalPhone } from '../core/crmEngine.js';

const knownServerByBase = new Map();

function latinDigits(v) {
  return String(v ?? '').replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 15));
}

export function validCustomerCode(v) {
  const n = Number(latinDigits(v).trim());
  return Number.isInteger(n) && n >= 1001 ? n : 0;
}

export function customerIdentityKeys(row) {
  const id = row?.id ? String(row.id) : '';
  const code = validCustomerCode(row?.code);
  const phone = toCanonicalPhone(row?.phone);
  const name = normalizeName(row?.name);
  const phoneNameKey = phone && name ? `${phone}|${name}` : '';
  return { id, code, phone, name, phoneNameKey };
}

function mergeTwoCustomerRows(localRow, remoteRow, { mappedFromDifferentId = false } = {}) {
  const localTime = Number(localRow?.updatedAt || 0);
  const remoteTime = Number(remoteRow?.updatedAt || 0);
  // اگر id متفاوت باشد، سرور همیشه مبنای id و code است؛ فقط فیلدهای تازه‌تر بدون تکرار ترکیب می‌شوند
  const winner = mappedFromDifferentId
    ? (localTime > remoteTime ? { ...remoteRow, ...localRow } : { ...localRow, ...remoteRow })
    : (localTime >= remoteTime ? { ...localRow } : { ...remoteRow });

  if (mappedFromDifferentId && remoteRow?.id) {
    winner.id = remoteRow.id;
    const remoteCode = validCustomerCode(remoteRow.code);
    if (remoteCode) winner.code = remoteCode;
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
  return winner;
}

/**
 * ادغام مشتریان با نگاشت ردیف‌های محلی هم‌هویت (code یا phone+name) روی id سرور.
 * هیچ ردیف سروری حذف نمی‌شود و هیچ ردیف محلی هم‌هویت دوباره اضافه نمی‌گردد.
 */
export function mergeCustomersByIdentity(localArr = [], remoteArr = []) {
  if (!Array.isArray(remoteArr) || !remoteArr.length) {
    if (!Array.isArray(localArr)) return [];
    const seenIds = new Set();
    const seenCodes = new Set();
    const seenPn = new Set();
    const out = [];
    for (const row of localArr) {
      if (!row || !row.id) continue;
      const k = customerIdentityKeys(row);
      if (seenIds.has(k.id) || (k.code && seenCodes.has(k.code)) || (k.phoneNameKey && seenPn.has(k.phoneNameKey))) {
        continue;
      }
      seenIds.add(k.id);
      if (k.code) seenCodes.add(k.code);
      if (k.phoneNameKey) seenPn.add(k.phoneNameKey);
      out.push(row);
    }
    return out;
  }
  if (!Array.isArray(localArr) || !localArr.length) {
    return remoteArr.filter((item) => item && item.id);
  }

  // ابتدا همه ردیف‌های سرور را مبنا قرار بده (با حفظ idهای متمایز سرور)
  const result = [];
  const byId = new Map();
  const byCode = new Map();
  const byPhoneName = new Map();

  for (const r of remoteArr) {
    if (!r || !r.id) continue;
    const idx = result.length;
    result.push(r);
    const k = customerIdentityKeys(r);
    if (!byId.has(k.id)) byId.set(k.id, idx);
    if (k.code && !byCode.has(k.code)) byCode.set(k.code, idx);
    if (k.phoneNameKey && !byPhoneName.has(k.phoneNameKey)) byPhoneName.set(k.phoneNameKey, idx);
  }

  // سپس ردیف‌های محلی را روی ردیف هم‌هویت سرور نگاشت کن یا اگر کاملاً جدید بود اضافه کن
  for (const l of localArr) {
    if (!l || !l.id) continue;
    const k = customerIdentityKeys(l);
    let targetIdx = byId.has(k.id) ? byId.get(k.id) : -1;
    let mappedFromDifferentId = false;

    if (targetIdx < 0 && k.code && byCode.has(k.code)) {
      targetIdx = byCode.get(k.code);
      mappedFromDifferentId = true;
    }
    if (targetIdx < 0 && k.phoneNameKey && byPhoneName.has(k.phoneNameKey)) {
      targetIdx = byPhoneName.get(k.phoneNameKey);
      mappedFromDifferentId = true;
    }

    if (targetIdx >= 0) {
      const merged = mergeTwoCustomerRows(l, result[targetIdx], { mappedFromDifferentId });
      result[targetIdx] = merged;
      const mk = customerIdentityKeys(merged);
      if (mk.id && !byId.has(mk.id)) byId.set(mk.id, targetIdx);
      if (mk.code && !byCode.has(mk.code)) byCode.set(mk.code, targetIdx);
      if (mk.phoneNameKey && !byPhoneName.has(mk.phoneNameKey)) byPhoneName.set(mk.phoneNameKey, targetIdx);
      continue;
    }

    const idx = result.length;
    result.push(l);
    byId.set(k.id, idx);
    if (k.code) byCode.set(k.code, idx);
    if (k.phoneNameKey) byPhoneName.set(k.phoneNameKey, idx);
  }

  return result;
}

/** ذخیره حافظه‌ای خلاصه مشتریان شناخته‌شده سرور (بدون تغییر localStorage یا صف آفلاین) */
export function rememberServerCustomers(baseUrl, list = [], { merge = false } = {}) {
  const key = String(baseUrl || '/api/v1');
  if (!Array.isArray(list)) return;
  const slim = (arr) =>
    arr
      .filter((r) => r && r.id)
      .map((r) => ({
        id: String(r.id),
        code: validCustomerCode(r.code),
        phone: String(r.phone || ''),
        name: String(r.name || ''),
        updatedAt: Number(r.updatedAt || 0),
      }));
  if (!merge) {
    knownServerByBase.set(key, slim(list));
    return;
  }
  const prev = knownServerByBase.get(key) || [];
  const merged = mergeCustomersByIdentity(prev, slim(list));
  knownServerByBase.set(key, merged);
}

export function getKnownServerCustomers(baseUrl) {
  return knownServerByBase.get(String(baseUrl || '/api/v1')) || [];
}

export function _clearKnownServerCustomersForTest() {
  knownServerByBase.clear();
}

/**
 * فیلتر کردن صف/لیست مشتریان پیش از ارسال به سرور:
 * - برای mode='newOnly' (مثل push بعد از 409): فقط ردیف‌هایی که سرور ندارد (نه id، نه code، نه phone+name).
 * - برای mode='queue' (پیش از ارسال دلتا/آفلاین): ردیف‌های هم‌هویت با id متفاوت یا کاملاً تکراری/قدیمی‌تر از سرور حذف می‌شوند؛
 *   ویرایش‌های جدیدتر روی همان id سرور (updatedAt > server.updatedAt) حفظ می‌شوند.
 */
export function filterCustomersAgainstServer(localCustomers = [], knownServer = [], { newOnly = true } = {}) {
  if (!Array.isArray(localCustomers) || !localCustomers.length) return [];
  const serverById = new Map();
  const serverCodes = new Set();
  const serverPhoneNames = new Set();

  for (const s of Array.isArray(knownServer) ? knownServer : []) {
    if (!s) continue;
    const sk = customerIdentityKeys(s);
    if (sk.id) serverById.set(sk.id, s);
    if (sk.code) serverCodes.add(sk.code);
    if (sk.phoneNameKey) serverPhoneNames.add(sk.phoneNameKey);
  }

  const out = [];
  const seenIds = new Set();
  const seenCodes = new Set();
  const seenPhoneNames = new Set();

  for (const row of localCustomers) {
    if (!row || typeof row !== 'object' || !row.id) continue;
    const k = customerIdentityKeys(row);

    const sameIdServer = serverById.get(k.id);
    if (sameIdServer) {
      if (newOnly) continue;
      // در صف آفلاین: اگر با نسخه شناخته‌شده سرور هم‌زمان یا قدیمی‌تر است، حذف شود
      const localTs = Number(row.updatedAt || 0);
      const serverTs = Number(sameIdServer.updatedAt || 0);
      if (localTs <= serverTs) continue;
    } else {
      // id متفاوت ولی همان code یا همان (نام نرمال‌شده + شماره استاندارد) → هم‌هویت با سرور؛ هرگز ارسال نشود
      if (k.code && serverCodes.has(k.code)) continue;
      if (k.phoneNameKey && serverPhoneNames.has(k.phoneNameKey)) continue;
    }

    // حذف تکرار داخلی در خود payload ارسالی
    if (seenIds.has(k.id)) continue;
    if (k.code && seenCodes.has(k.code)) continue;
    if (k.phoneNameKey && seenPhoneNames.has(k.phoneNameKey)) continue;

    seenIds.add(k.id);
    if (k.code) seenCodes.add(k.code);
    if (k.phoneNameKey) seenPhoneNames.add(k.phoneNameKey);
    out.push(row);
  }

  return out;
}
