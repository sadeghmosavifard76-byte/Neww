/**
 * مدیریت اتصال همکاران به ربات بله با کد یکبارمصرف (همان الگوی امن توکن دعوت accounts.mjs)
 * - کد فقط یک‌بار نمایش داده می‌شود و روی دیسک تنها هش SHA-256 آن ذخیره می‌شود.
 * - ذخیره‌سازی اتمی در DATA_DIR/accounts/bale-links.json با مجوز 0o600.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function sha256Buf(v) {
  return crypto.createHash('sha256').update(String(v || '')).digest();
}
function sha256Hex(v) {
  return sha256Buf(v).toString('hex');
}
function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}
function readJsonSafe(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}
function generateReadableCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `EMP-${out.slice(0, 4)}-${out.slice(4)}`;
}
function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}
function cleanText(raw, max = 80) {
  return String(raw || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);
}
function cleanChatId(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, '');
  return /^-?\d{4,20}$/.test(s) ? s : '';
}

export function createBaleLinksStore({
  dataDir,
  defaultTtlMs = 24 * 3600_000,
  now = () => Date.now(),
} = {}) {
  const dir = path.resolve(dataDir, 'accounts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'bale-links.json');

  let state = (() => {
    const loaded = readJsonSafe(file, null);
    return {
      v: 1,
      codes: Array.isArray(loaded?.codes) ? loaded.codes : [],
      links: Array.isArray(loaded?.links) ? loaded.links : [],
    };
  })();

  const save = () => atomicWriteJson(file, state);

  function pruneOldCodes() {
    const cutoff = now() - 7 * 86_400_000;
    const before = state.codes.length;
    state.codes = state.codes.filter((c) => Math.max(c.expiresAt || 0, c.usedAt || 0, c.revokedAt || 0) > cutoff);
    if (state.codes.length !== before) save();
  }

  function publicPendingCode(c) {
    return {
      id: c.id,
      userId: c.userId || '',
      userName: c.userName || '',
      userEmail: c.userEmail || '',
      createdAt: c.createdAt,
      expiresAt: c.expiresAt,
      createdBy: c.createdBy || '',
    };
  }

  function publicLink(l) {
    return {
      id: l.id,
      userId: l.userId || '',
      userName: l.userName || '',
      userEmail: l.userEmail || '',
      baleChatId: l.baleChatId,
      baleUsername: l.baleUsername || '',
      linkedAt: l.linkedAt,
      lastActiveAt: l.lastActiveAt || l.linkedAt,
    };
  }

  return {
    filePath: file,

    issueCode({ userId = '', userName = '', userEmail = '', createdBy = '', ttlMs = defaultTtlMs } = {}) {
      pruneOldCodes();
      const name = cleanText(userName, 60);
      const email = cleanText(userEmail, 120).toLowerCase();
      const uid = cleanText(userId, 80);
      if (!name && !email) {
        return { ok: false, error: 'نام یا ایمیل همکار برای صدور کد اتصال الزامی است.' };
      }
      // لغو کدهای مصرف‌نشده‌ی قبلی همین همکار
      for (const c of state.codes) {
        if (!c.usedAt && !c.revokedAt && ((uid && c.userId === uid) || (email && c.userEmail === email))) {
          c.revokedAt = now();
        }
      }
      const code = generateReadableCode();
      const safeTtl = Math.max(5 * 60_000, Math.min(7 * 86_400_000, Number(ttlMs) || defaultTtlMs));
      const rec = {
        id: `blc_${crypto.randomBytes(6).toString('hex')}`,
        userId: uid,
        userName: name || email,
        userEmail: email,
        codeHash: sha256Hex(code),
        createdBy: cleanText(createdBy, 120),
        createdAt: now(),
        expiresAt: now() + safeTtl,
        usedAt: 0,
        revokedAt: 0,
      };
      state.codes.unshift(rec);
      save();
      return { ok: true, code, pending: publicPendingCode(rec) };
    },

    consumeCode({ code, baleChatId, baleUsername = '' } = {}) {
      const normCode = normalizeCode(code);
      const chatId = cleanChatId(baleChatId);
      if (!normCode || normCode.length < 6) return { ok: false, error: 'کد اتصال معتبر نیست.' };
      if (!chatId) return { ok: false, error: 'شناسه چت بله معتبر نیست.' };

      const givenHash = sha256Buf(normCode);
      const match = state.codes.find((c) => {
        if (typeof c.codeHash !== 'string' || !/^[0-9a-f]{64}$/i.test(c.codeHash)) return false;
        return crypto.timingSafeEqual(givenHash, Buffer.from(c.codeHash, 'hex'));
      });
      if (!match) return { ok: false, error: 'کد اتصال پیدا نشد.' };
      if (match.revokedAt) return { ok: false, error: 'این کد اتصال لغو شده است.' };
      if (match.usedAt) return { ok: false, error: 'این کد اتصال قبلاً استفاده شده است.' };
      if (match.expiresAt <= now()) return { ok: false, error: 'مهلت استفاده از این کد تمام شده است.' };

      const ts = now();
      match.usedAt = ts;
      match.usedByChatId = chatId;

      // اگر قبلاً این چت یا این کاربر وصل بوده، به‌روزرسانی کن تا تکرار ایجاد نشود
      state.links = state.links.filter(
        (l) =>
          l.baleChatId !== chatId &&
          !(match.userId && l.userId && l.userId === match.userId) &&
          !(match.userEmail && l.userEmail && l.userEmail === match.userEmail)
      );
      const link = {
        id: `bll_${crypto.randomBytes(6).toString('hex')}`,
        userId: match.userId || '',
        userName: match.userName || match.userEmail || 'همکار',
        userEmail: match.userEmail || '',
        baleChatId: chatId,
        baleUsername: cleanText(baleUsername, 64),
        linkedAt: ts,
        lastActiveAt: ts,
      };
      state.links.unshift(link);
      save();
      return { ok: true, link: publicLink(link) };
    },

    touchActivity(baleChatId) {
      const chatId = cleanChatId(baleChatId);
      if (!chatId) return false;
      const found = state.links.find((l) => l.baleChatId === chatId);
      if (!found) return false;
      found.lastActiveAt = now();
      save();
      return true;
    },

    findByChatId(baleChatId) {
      const chatId = cleanChatId(baleChatId);
      if (!chatId) return null;
      const found = state.links.find((l) => l.baleChatId === chatId);
      return found ? publicLink(found) : null;
    },

    listLinks() {
      return state.links.map(publicLink);
    },

    listPendingCodes() {
      pruneOldCodes();
      return state.codes
        .filter((c) => !c.usedAt && !c.revokedAt && c.expiresAt > now())
        .map(publicPendingCode);
    },

    revokeCode(codeId) {
      const rec = state.codes.find((c) => c.id === String(codeId || ''));
      if (!rec) return { ok: false, error: 'کد پیدا نشد.' };
      if (!rec.revokedAt) {
        rec.revokedAt = now();
        save();
      }
      return { ok: true };
    },

    revokeLink(idOrChatId) {
      const needle = String(idOrChatId || '').trim();
      const before = state.links.length;
      state.links = state.links.filter((l) => l.id !== needle && l.baleChatId !== needle);
      if (state.links.length === before) return { ok: false, error: 'اتصال همکار پیدا نشد.' };
      save();
      return { ok: true };
    },
  };
}
