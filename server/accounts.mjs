// امپراطور چرم — مرحله‌ی A: حساب‌های کاربری مستقل، دعوت‌نامه‌ی یک‌بارمصرف و نشست‌های قابل لغو
// ---------------------------------------------------------------------------------------
// - فقط node:crypto و node:fs (بدون بسته‌ی npm). رمز عبور با scrypt و نمک تصادفی.
// - ذخیره‌سازی فایل‌محور در DATA_DIR/accounts با نوشتن اتمی (فایل موقت + rename) و نسخه‌ی .bak.
// - همه‌ی عملیات ذخیره‌سازی همگام (synchronous) است؛ در یک فرایند Node هیچ دو عملیاتی هم‌زمان اجرا نمی‌شوند
//   و بنابراین Race Condition رخ نمی‌دهد. (اجرای هم‌زمان چند نمونه‌ی سرور روی یک پوشه پشتیبانی نمی‌شود.)
// - چهار حساب محیطی (ADMIN, ACCOUNTANT, STAFF, VIEWER) اینجا ذخیره نمی‌شوند و دست‌نخورده می‌مانند.
// - رمز خام و توکن خام هرگز ذخیره یا لاگ نمی‌شوند؛ از توکن دعوت فقط هش SHA-256 نگه‌داری می‌شود.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

export const ASSIGNABLE_ROLES = Object.freeze(['accountant', 'staff', 'packer', 'viewer']);
export const USER_STATUSES = Object.freeze(['invited', 'active', 'disabled', 'blocked', 'deleted']);

const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,190}\.[A-Za-z]{2,}$/;
const WEAK = new Set([
  'password', 'password1', '12345678', '123456789', '1234567890', 'qwertyuiop', 'admin123', 'admin1234',
  'emperor123', 'leather123', 'letmein123', 'welcome123', 'iloveyou1', 'changeme123',
]);
const MAX_SESSIONS_PER_USER = 2;
const MAX_TOTAL_SESSIONS = 2000;
const KEEP_OLD_MS = 30 * 24 * 3600_000;

const sha256hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rid = (prefix, bytes = 12) => `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
const clone = (v) => JSON.parse(JSON.stringify(v));

export function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase().slice(0, 254);
}

export function isValidEmail(email) {
  return EMAIL_RE.test(email) && !email.includes('..');
}

/** سیاست رمز عبور حساب‌های جدید: حداقل ۱۰ کاراکتر، حرف و عدد، نه رایج، نه شامل ایمیل. */
export function checkPasswordPolicy(password, email = '') {
  const pw = String(password ?? '');
  if (pw.length < 10) return 'رمز عبور باید حداقل ۱۰ کاراکتر باشد.';
  if (pw.length > 200) return 'رمز عبور بیش از حد طولانی است.';
  if (!/[A-Za-z\u0600-\u06FF]/.test(pw) || !/[0-9\u06F0-\u06F9\u0660-\u0669]/.test(pw)) {
    return 'رمز عبور باید هم حرف و هم عدد داشته باشد.';
  }
  const low = pw.toLowerCase();
  if (WEAK.has(low)) return 'این رمز بسیار رایج است. رمز دیگری انتخاب کنید.';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && low.includes(local)) return 'رمز عبور نباید شامل بخشی از ایمیل باشد.';
  if (/^(.)\1+$/.test(pw)) return 'رمز عبور نباید یک کاراکتر تکراری باشد.';
  return '';
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${Buffer.from(key).toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
    const expected = Buffer.from(hashB64, 'base64');
    const key = await scryptAsync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p),
    });
    return expected.length === key.length && crypto.timingSafeEqual(expected, Buffer.from(key));
  } catch {
    return false;
  }
}

function atomicWriteJson(file, data) {
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const body = JSON.stringify(data);
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); fs.chmodSync(`${file}.bak`, 0o600); } catch { /* نسخه‌ی کمکی اختیاری است */ }
  }
  fs.renameSync(tmp, file);
}

function readJsonSafe(file, fallback) {
  for (const candidate of [file, `${file}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (candidate !== file) {
          // فایل اصلی خراب بوده؛ نسخه‌ی خراب را نگه می‌داریم و از .bak بازیابی می‌کنیم
          try { fs.renameSync(file, `${file}.corrupt.${Date.now()}`); } catch { /* ignore */ }
        }
        return parsed;
      }
    } catch { /* به نسخه‌ی بعدی می‌رویم */ }
  }
  if (fs.existsSync(file)) {
    try { fs.renameSync(file, `${file}.corrupt.${Date.now()}`); } catch { /* ignore */ }
  }
  return fallback;
}

/**
 * @param {{dataDir:string, reservedEmails?:Iterable<string>, now?:()=>number,
 *          sessionTtlMs?:number, inviteTtlMs?:number}} opts
 */
export function createAccountsStore({
  dataDir,
  reservedEmails = [],
  now = () => Date.now(),
  sessionTtlMs = 7 * 24 * 3600_000,
  inviteTtlMs = 24 * 3600_000,
  maxTotalSessions = MAX_TOTAL_SESSIONS,
}) {
  const dir = path.resolve(dataDir, 'accounts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = {
    users: path.join(dir, 'users.json'),
    sessions: path.join(dir, 'sessions.json'),
    invites: path.join(dir, 'invites.json'),
  };
  const reserved = new Set([...reservedEmails].map(normalizeEmail).filter(Boolean));
  const globalSessionCap = Math.max(1, Number(maxTotalSessions) || MAX_TOTAL_SESSIONS);

  let users = readJsonSafe(files.users, { users: [] }).users || [];
  let sessions = readJsonSafe(files.sessions, { sessions: [] }).sessions || [];
  let invites = readJsonSafe(files.invites, { invites: [] }).invites || [];
  let dummyHashPromise = null;
  let opCount = 0;

  const saveUsers = () => atomicWriteJson(files.users, { v: 1, users });
  const saveSessions = () => atomicWriteJson(files.sessions, { v: 1, sessions });
  const saveInvites = () => atomicWriteJson(files.invites, { v: 1, invites });

  function prune() {
    const t = now();
    const cutoff = t - KEEP_OLD_MS;
    const s0 = sessions.length;
    sessions = sessions.filter((s) => Math.max(s.expiresAt, s.revokedAt || 0) > cutoff);
    const active = sessions
      .filter((s) => !s.revokedAt && s.expiresAt > t)
      .sort((a, b) => (a.lastSeenAt || a.createdAt) - (b.lastSeenAt || b.createdAt));
    let revokedCap = false;
    if (active.length > globalSessionCap) {
      const overflow = active.length - globalSessionCap;
      for (let i = 0; i < overflow; i += 1) {
        active[i].revokedAt = t;
        revokedCap = true;
      }
    }
    const i0 = invites.length;
    invites = invites.filter((i) => Math.max(i.expiresAt, i.usedAt || 0, i.revokedAt || 0) > cutoff);
    if (sessions.length !== s0 || revokedCap) saveSessions();
    if (invites.length !== i0) saveInvites();
  }
  prune();

  const byId = (id) => users.find((u) => u.id === id) || null;
  const byEmail = (email) => users.find((u) => u.email === email) || null;

  /** دسترسی دقیق هر کاربر (کلیدهای مجوز پنل). فقط رشته‌های امن و کوتاه پذیرفته می‌شود. */
  function sanitizePerms(patch) {
    const keyRe = /^[a-zA-Z0-9_.*]{1,48}$/;
    const clean = (arr, max) => Array.from(new Set((Array.isArray(arr) ? arr : [])
      .map((x) => String(x ?? '').trim()).filter((x) => keyRe.test(x)))).slice(0, max);
    return {
      keys: clean(patch.permissions, 400),
      sections: clean(patch.sections, 40),
      roleKey: /^[a-z]{3,20}$/.test(String(patch.roleKey || '')) ? String(patch.roleKey) : '',
    };
  }

  function publicUser(u) {
    if (!u) return null;
    return {
      id: u.id, email: u.email, name: u.name, title: u.title, role: u.role, status: u.status,
      emailVerified: Boolean(u.emailVerified), mustChangePassword: Boolean(u.mustChangePassword),
      hasPassword: Boolean(u.passwordHash), createdAt: u.createdAt, createdBy: u.createdBy,
      permissions: Array.isArray(u.perms?.keys) ? u.perms.keys : null, sections: Array.isArray(u.perms?.sections) ? u.perms.sections : null,
      roleKey: u.perms?.roleKey || '', permsUpdatedAt: u.permsUpdatedAt || null, lastLoginAt: u.lastLoginAt || null, activeSessions: sessions.filter((s) => s.userId === u.id && !s.revokedAt && s.expiresAt > now()).length,
    };
  }

  function revokeUserSessionsInternal(userId, exceptSid = '') {
    let n = 0;
    for (const s of sessions) {
      if (s.userId === userId && !s.revokedAt && s.id !== exceptSid) { s.revokedAt = now(); n += 1; }
    }
    if (n) saveSessions();
    return n;
  }

  function issueToken(user, kind) {
    for (const inv of invites) {
      if (inv.userId === user.id && inv.kind === kind && !inv.usedAt && !inv.revokedAt) inv.revokedAt = now();
    }
    const raw = crypto.randomBytes(32).toString('base64url');
    const inv = {
      id: rid('inv'), userId: user.id, kind, tokenHash: sha256hex(raw),
      createdAt: now(), expiresAt: now() + inviteTtlMs, usedAt: 0, revokedAt: 0,
    };
    invites.push(inv);
    saveInvites();
    return { token: raw, inviteId: inv.id, expiresAt: inv.expiresAt, kind };
  }

  return {
    // ---------- کاربران ----------
    listUsers() {
      return users.filter((u) => u.status !== 'deleted').map(publicUser);
    },
    getUser(id) { return publicUser(byId(id)); },

    createUser({ email, name, title = '', role, createdBy = '' }) {
      const e = normalizeEmail(email);
      if (!isValidEmail(e)) return { ok: false, code: 'bad_email', error: 'ایمیل معتبر نیست.' };
      if (reserved.has(e)) return { ok: false, code: 'reserved_email', error: 'این ایمیل برای حساب‌های اصلی سامانه رزرو است.' };
      if (byEmail(e)) return { ok: false, code: 'email_exists', error: 'برای این ایمیل قبلاً حساب ساخته شده است.' };
      if (!ASSIGNABLE_ROLES.includes(role)) return { ok: false, code: 'bad_role', error: 'نقش انتخاب‌شده معتبر نیست.' };
      const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!cleanName) return { ok: false, code: 'bad_name', error: 'نام الزامی است.' };
      const u = {
        id: rid('usr'), email: e, name: cleanName, title: String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
        role, status: 'invited', passwordHash: '', emailVerified: false, mustChangePassword: false,
        tokenVersion: 1, createdAt: now(), createdBy: String(createdBy).slice(0, 120), lastLoginAt: 0,
      };
      users.push(u);
      saveUsers();
      const invite = issueToken(u, 'invite');
      return { ok: true, user: publicUser(u), invite };
    },

    updateUser(id, patch = {}) {
      const u = byId(id);
      if (!u || u.status === 'deleted') return { ok: false, code: 'not_found', error: 'کاربر پیدا نشد.' };
      let sessionsChanged = false;
      if (patch.name !== undefined) {
        const n = String(patch.name).replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!n) return { ok: false, code: 'bad_name', error: 'نام الزامی است.' };
        u.name = n;
      }
      if (patch.title !== undefined) u.title = String(patch.title).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (patch.role !== undefined) {
        if (!ASSIGNABLE_ROLES.includes(patch.role)) return { ok: false, code: 'bad_role', error: 'نقش انتخاب‌شده معتبر نیست.' };
        if (u.role !== patch.role) { u.role = patch.role; u.tokenVersion += 1; sessionsChanged = true; }
      }
      if (patch.permissions !== undefined || patch.clearPermissions) {
        if (patch.clearPermissions) delete u.perms;
        else {
          const p2 = sanitizePerms(patch);
          // مدیر کل را نمی‌توان با مجوز سفارشی ساخت؛ نقش admin فقط از طریق role
          p2.keys = p2.keys.filter((k) => k !== '*');
          u.perms = p2;
        }
        u.permsUpdatedAt = now();
        // با تغییر دسترسی، نشست‌های فعال بسته می‌شود تا همکار با دسترسی تازه وارد شود
        u.tokenVersion += 1;
        sessionsChanged = true;
      }
      saveUsers();
      if (sessionsChanged) revokeUserSessionsInternal(u.id);
      return { ok: true, user: publicUser(u) };
    },

    setStatus(id, status) {
      const u = byId(id);
      if (!u || u.status === 'deleted') return { ok: false, code: 'not_found', error: 'کاربر پیدا نشد.' };
      if (!['active', 'disabled', 'blocked', 'deleted'].includes(status)) return { ok: false, code: 'bad_status', error: 'وضعیت نامعتبر است.' };
      if (status === 'active' && !u.passwordHash) return { ok: false, code: 'no_password', error: 'این کاربر هنوز دعوت را نپذیرفته و رمز ندارد.' };
      u.status = status;
      if (status !== 'active') { u.tokenVersion += 1; }
      if (status === 'deleted') {
        for (const inv of invites) if (inv.userId === u.id && !inv.usedAt && !inv.revokedAt) inv.revokedAt = now();
        saveInvites();
      }
      saveUsers();
      if (status !== 'active') revokeUserSessionsInternal(u.id);
      return { ok: true, user: publicUser(u) };
    },

    // ---------- دعوت‌نامه و بازنشانی ----------
    reissueInvite(id) {
      const u = byId(id);
      if (!u || u.status === 'deleted') return { ok: false, code: 'not_found', error: 'کاربر پیدا نشد.' };
      if (u.status !== 'invited') return { ok: false, code: 'not_invited', error: 'این کاربر قبلاً دعوت را پذیرفته است. از «بازنشانی رمز» استفاده کنید.' };
      return { ok: true, invite: issueToken(u, 'invite') };
    },
    issueResetLink(id) {
      const u = byId(id);
      if (!u || u.status === 'deleted') return { ok: false, code: 'not_found', error: 'کاربر پیدا نشد.' };
      if (u.status === 'blocked' || u.status === 'disabled') return { ok: false, code: 'inactive', error: 'ابتدا حساب را فعال کنید.' };
      if (u.status === 'invited') return { ok: false, code: 'invited', error: 'این کاربر هنوز دعوت را نپذیرفته است. دعوت را دوباره بفرستید.' };
      return { ok: true, invite: issueToken(u, 'reset') };
    },
    listInvites() {
      return invites.filter((i) => !i.usedAt && !i.revokedAt && i.expiresAt > now())
        .map((i) => ({ id: i.id, userId: i.userId, kind: i.kind, expiresAt: i.expiresAt, createdAt: i.createdAt }));
    },
    revokeInvite(inviteId) {
      const inv = invites.find((i) => i.id === inviteId);
      if (!inv || inv.usedAt || inv.revokedAt) return { ok: false, code: 'not_found', error: 'دعوت‌نامه‌ی فعالی پیدا نشد.' };
      inv.revokedAt = now();
      saveInvites();
      return { ok: true };
    },

    /** پذیرش دعوت یا بازنشانی رمز با توکن یک‌بارمصرف. خطای عمومی برای هر شکست (بدون افشای علت). */
    async acceptToken(rawToken, newPassword) {
      const generic = { ok: false, code: 'invalid_token', error: 'لینک نامعتبر یا منقضی شده است.' };
      const raw = String(rawToken ?? '');
      if (raw.length < 20 || raw.length > 200) return generic;
      const hash = sha256hex(raw);
      const inv = invites.find((i) => i.tokenHash === hash);
      if (!inv || inv.usedAt || inv.revokedAt || inv.expiresAt <= now()) return generic;
      const u = byId(inv.userId);
      if (!u || u.status === 'deleted' || u.status === 'blocked' || u.status === 'disabled') return generic;
      const policyError = checkPasswordPolicy(newPassword, u.email);
      if (policyError) return { ok: false, code: 'weak_password', error: policyError };
      const passwordHash = await hashPassword(newPassword);
      // بعد از await دوباره بررسی می‌کنیم (دو درخواست هم‌زمان با یک توکن)
      if (inv.usedAt || inv.revokedAt) return generic;
      inv.usedAt = now();
      u.passwordHash = passwordHash;
      u.status = 'active';
      u.emailVerified = true;
      u.mustChangePassword = false;
      u.tokenVersion += 1;
      saveInvites();
      saveUsers();
      revokeUserSessionsInternal(u.id);
      return { ok: true, user: publicUser(u), kind: inv.kind };
    },

    // ---------- ورود و نشست ----------
    /** بررسی ایمیل و رمز. زمان پاسخ برای کاربر ناموجود و رمز اشتباه تقریباً یکسان است. */
    async verifyLogin(emailRaw, password) {
      const email = normalizeEmail(emailRaw);
      const u = byEmail(email);
      if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(12).toString('hex'));
      const dummy = await dummyHashPromise;
      const ok = await verifyPassword(password, u && u.passwordHash ? u.passwordHash : dummy);
      if (!u || !ok || u.status !== 'active') return { ok: false };
      u.lastLoginAt = now();
      saveUsers();
      return { ok: true, user: publicUser(u) };
    },

    createSession(userId, { ip = '', ua = '' } = {}) {
      const u = byId(userId);
      if (!u || u.status !== 'active') return null;
      opCount += 1;
      if (opCount % 25 === 0 || sessions.length >= globalSessionCap) prune();
      const t = now();
      const mine = sessions.filter((s) => s.userId === userId && !s.revokedAt && s.expiresAt > t)
        .sort((a, b) => a.createdAt - b.createdAt);
      while (mine.length >= MAX_SESSIONS_PER_USER) mine.shift().revokedAt = t;
      const activeGlobal = sessions.filter((s) => !s.revokedAt && s.expiresAt > t)
        .sort((a, b) => (a.lastSeenAt || a.createdAt) - (b.lastSeenAt || b.createdAt));
      while (activeGlobal.length >= globalSessionCap) activeGlobal.shift().revokedAt = t;
      const s = {
        id: rid('ses', 16), userId, tv: u.tokenVersion, createdAt: t, lastSeenAt: t,
        expiresAt: t + sessionTtlMs, revokedAt: 0, ip: String(ip).slice(0, 64), ua: String(ua).slice(0, 160),
      };
      sessions.push(s);
      saveSessions();
      return { id: s.id, expiresAt: s.expiresAt };
    },

    /** نشست معتبر و کاربر فعال را برمی‌گرداند؛ نقش همیشه از ذخیره‌گاه سرور می‌آید، نه از توکن. */
    validateSession(sid, uid) {
      const s = sessions.find((x) => x.id === sid);
      if (!s || s.userId !== uid || s.revokedAt || s.expiresAt <= now()) return null;
      const u = byId(uid);
      if (!u || u.status !== 'active' || u.tokenVersion !== s.tv) return null;
      return publicUser(u);
    },

    revokeSession(sid) {
      const s = sessions.find((x) => x.id === sid);
      if (!s || s.revokedAt) return { ok: false, code: 'not_found', error: 'نشست فعالی پیدا نشد.' };
      s.revokedAt = now();
      saveSessions();
      return { ok: true };
    },
    revokeUserSessions(userId) {
      if (!byId(userId)) return { ok: false, code: 'not_found', error: 'کاربر پیدا نشد.' };
      return { ok: true, revoked: revokeUserSessionsInternal(userId) };
    },
    listSessions(userId = '') {
      return sessions
        .filter((s) => !s.revokedAt && s.expiresAt > now() && (!userId || s.userId === userId))
        .map((s) => ({ id: s.id, userId: s.userId, email: byId(s.userId)?.email || '', createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, ip: s.ip, ua: s.ua }));
    },

    async changePassword(userId, oldPassword, newPassword, currentSid = '') {
      const u = byId(userId);
      if (!u || u.status !== 'active') return { ok: false, code: 'not_found', error: 'حساب فعال نیست.' };
      if (!(await verifyPassword(oldPassword, u.passwordHash))) return { ok: false, code: 'bad_old', error: 'رمز فعلی درست نیست.' };
      const policyError = checkPasswordPolicy(newPassword, u.email);
      if (policyError) return { ok: false, code: 'weak_password', error: policyError };
      u.passwordHash = await hashPassword(newPassword);
      u.mustChangePassword = false;
      u.tokenVersion += 1;
      saveUsers();
      // همه‌ی نشست‌های قبلی باطل می‌شوند؛ نشست فعلی با نسخه‌ی جدید دوباره صادر می‌شود
      revokeUserSessionsInternal(u.id);
      const fresh = currentSid ? this.createSession(u.id) : null;
      return { ok: true, session: fresh };
    },

    touchSession(sid) {
      const s = sessions.find((x) => x.id === sid);
      if (s && now() - s.lastSeenAt > 60_000) { s.lastSeenAt = now(); try { saveSessions(); } catch { /* ignore */ } }
    },
    reload() {
      users = readJsonSafe(files.users, { users: [] }).users || [];
      sessions = readJsonSafe(files.sessions, { sessions: [] }).sessions || [];
      invites = readJsonSafe(files.invites, { invites: [] }).invites || [];
      prune();
    },
  };
}
