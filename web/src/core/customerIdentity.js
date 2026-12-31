/**
 * سیاست هویت مشتری (مشترک بین سرور و مرورگر)
 * - id شناسه داخلی پایدار است و code باید یکتا باشد.
 * - شماره موبایل فقط سرنخ است؛ هیچ ادغامی فقط با شماره انجام نمی‌شود.
 * - هیچ رکورد موجودی حذف نمی‌شود؛ ردیف متعارض «جدید» قرنطینه می‌شود.
 */
// خودبسنده نگه داشته شده تا حجم بارگذاری اولیه سایت بالا نرود (معادل toCanonicalPhone)
const latinDigits = (v) =>
  String(v || '').replace(/[۰-۹٠-٩]/g, (d) => d.charCodeAt(0) & 15);
export function toCanonicalPhone(raw) {
  let d = latinDigits(raw).replace(/\D/g, '');
  if (d.startsWith('0098')) d = d.slice(2);
  if (d.startsWith('9809') && d.length === 13) d = `98${d.slice(3)}`;
  else if (d.startsWith('09') && d.length === 11) d = `98${d.slice(1)}`;
  else if (d.startsWith('9') && d.length === 10) d = `98${d}`;
  return /^989\d{9}$/.test(d) ? d : '';
}

export function validCustomerCode(v) {
  const s = latinDigits(v).trim();
  if (!s) return 0;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1001 ? n : 0;
}
const validCode = validCustomerCode;
export const normalizeName = (v) =>
  latinDigits(v).replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();

/** فقط رکوردهای دارای id یکسان یکی می‌شوند؛ دو id متفاوت هرگز ادغام نمی‌شوند. */
const collapseClones = (list) => {
  const out = [];
  const seen = new Set();
  for (const c of list) {
    if (!c) continue;
    if (c.id) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
    }
    out.push(c);
  }
  return out;
};

/** آیا سفارش به یک مشتری یکتا می‌رسد یا مبهم/متعارض است؟ */
export function resolveOrderCustomer(order, customers = []) {
  const cid = String(order?.customerId || '').trim();
  if (cid) {
    const byId = collapseClones(customers.filter((c) => c && String(c.id || '') === cid));
    if (byId.length === 1) return { customer: byId[0], conflict: null };
    return { customer: null, conflict: byId.length > 1 ? 'ambiguous_id' : 'missing_customer_id' };
  }
  const code = validCode(order?.customerCode || order?.cc);
  const phone = toCanonicalPhone(order?.phone);
  const byCode = code ? collapseClones(customers.filter((c) => c && validCode(c.code) === code)) : [];
  const byPhone = phone ? collapseClones(customers.filter((c) => c && toCanonicalPhone(c.phone) === phone)) : [];
  if (byCode.length) {
    const agree = byCode.filter((c) => {
      const p = toCanonicalPhone(c.phone);
      return !phone || !p || p === phone;
    });
    if (agree.length === 1) return { customer: agree[0], conflict: null };
    return { customer: null, conflict: agree.length ? 'ambiguous_code' : 'code_phone_mismatch' };
  }
  if (byPhone.length > 1) {
    const name = normalizeName(order?.customerName);
    const named = name ? byPhone.filter((c) => normalizeName(c.name) === name) : [];
    return named.length === 1 ? { customer: named[0], conflict: null } : { customer: null, conflict: 'ambiguous_phone' };
  }
  return { customer: byPhone[0] || null, conflict: null };
}

/**
 * ردیف‌های دریافتی را در برابر داده موجود و همین payload بررسی می‌کند.
 * رکوردهای دارای id موجود همیشه پذیرفته می‌شوند (تغییر کد به کد دیگران برگردانده می‌شود).
 */
export function screenIncomingCustomers(prevList = [], incomingList = []) {
  const prevById = new Map();
  const codeOwner = new Map();
  for (const c of prevList) {
    if (!c) continue;
    if (c.id) prevById.set(c.id, c);
    const code = validCode(c.code);
    if (code && !codeOwner.has(code)) codeOwner.set(code, c);
  }
  const accepted = [];
  const conflicts = [];
  const conflict = (row, owner, reason) => conflicts.push({ reason, existingId: owner.id || '', row });

  // اول رکوردهای موجود، تا ترتیب payload مالک کد را عوض نکند
  for (const row of incomingList) {
    if (!row || !row.id || !prevById.has(row.id)) continue;
    const old = prevById.get(row.id);
    const code = validCode(row.code);
    const owner = code && code !== validCode(old.code) ? codeOwner.get(code) : null;
    if (owner && owner.id !== row.id) {
      conflict(row, owner, 'code_change_collision');
      accepted.push({ ...row, code: old.code });
    } else {
      if (code) codeOwner.set(code, row);
      accepted.push(row);
    }
  }
  // مشتری با همان نام و شماره (حتی بدون کد یا با کد جدید) نسخه دوم همان آدم است
  const personKey = (r) => {
    const ph = toCanonicalPhone(r && r.phone);
    const nm = normalizeName(r && r.name);
    return ph && nm ? `${ph}|${nm}` : '';
  };
  const personOwner = new Map();
  for (const c of [...prevById.values(), ...accepted]) {
    const k = personKey(c);
    if (k && !personOwner.has(k)) personOwner.set(k, c);
  }
  for (const row of incomingList) {
    if (!row || (row.id && prevById.has(row.id))) continue;
    const pk = personKey(row);
    const dup = pk ? personOwner.get(pk) : null;
    if (dup && dup.id !== row.id) {
      conflict(row, dup, 'duplicate_clone');
      continue;
    }
    const code = validCode(row.code);
    const owner = code ? codeOwner.get(code) : null;
    if (owner && owner.id !== row.id) {
      const samePhone = toCanonicalPhone(owner.phone) === toCanonicalPhone(row.phone);
      const sameName = normalizeName(owner.name) === normalizeName(row.name);
      conflict(row, owner, samePhone && sameName ? 'duplicate_clone' : 'code_collision');
      continue;
    }
    if (code) codeOwner.set(code, row);
    if (pk) personOwner.set(pk, row);
    accepted.push(row);
  }
  return { customers: accepted, conflicts };
}

/** قرنطینه بدون تکرار: اجرای دوباره همان payload چیزی اضافه نمی‌کند. */
export function appendConflicts(prevConflicts = [], conflicts = [], now = Date.now()) {
  const out = Array.isArray(prevConflicts) ? [...prevConflicts] : [];
  const seen = new Set(out.map((c) => `${c.reason}|${c.row?.id}|${c.existingId}`));
  for (const c of conflicts) {
    const key = `${c.reason}|${c.row?.id}|${c.existingId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, at: now });
  }
  return out;
}
