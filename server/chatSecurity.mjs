/**
 * کنترل دسترسی سرور برای چت خصوصی (DM)، نظارت بر چت‌ها و گزارش مدیریتی پرسنل
 * بدون هیچ وابستگی خارجی.
 */
import { normalizeRoleName, operatorMatches } from './permissions.mjs';

function normName(v) {
  return String(v || '')
    .replace(/\u064a/g, '\u06cc')
    .replace(/\u0643/g, '\u06a9')
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[\u200c\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

function getUserPermKeys(user) {
  if (!user || typeof user !== 'object') return [];
  if (Array.isArray(user.perms?.keys)) return user.perms.keys;
  if (Array.isArray(user.permissions)) return user.permissions;
  return [];
}

/** آیا کاربر مدیر کل است یا دسترسی مستقل «نظارت بر چت‌ها» را دارد؟ (پیش‌فرض خاموش) */
export function canSuperviseChats(user) {
  if (!user || typeof user !== 'object') return false;
  if (normalizeRoleName(user) === 'admin') return true;
  const keys = getUserPermKeys(user);
  return keys.includes('*') || keys.includes('chat.supervise');
}

/** آیا کاربر مدیر کل است یا دسترسی مستقل «گزارش مدیریتی پرسنل» را دارد؟ (پیش‌فرض خاموش) */
export function canViewStaffReport(user) {
  if (!user || typeof user !== 'object') return false;
  if (normalizeRoleName(user) === 'admin') return true;
  const keys = getUserPermKeys(user);
  return keys.includes('*') || keys.includes('analytics.staff');
}

/** شناسه یکتای دوطرفه برای گفتگوی خصوصی بین دو نفر */
export function dmThreadIdFor(a, b) {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return '';
  const pair = [x, y].sort();
  return `dm:${pair[0]}::${pair[1]}`;
}

export function parseDmThreadParticipants(threadId) {
  const raw = String(threadId || '').trim();
  if (!raw.startsWith('dm:')) return null;
  const rest = raw.slice(3);
  const sep = rest.indexOf('::');
  if (sep <= 0) return null;
  const a = normName(rest.slice(0, sep));
  const b = normName(rest.slice(sep + 2));
  if (!a || !b) return null;
  return [a, b].sort();
}

export function isUserParticipantInThreadId(threadId, user) {
  const pair = parseDmThreadParticipants(threadId);
  if (!pair || !user) return false;
  const name = normName(user.name);
  const email = normName(user.email);
  return pair.some((p) => (name && (p === name || operatorMatches(p, name))) || (email && p === email));
}

export function isParticipantInDm(msg, user) {
  if (!msg || typeof msg !== 'object' || !user) return false;
  const uid = String(user.uid || user.id || '').trim();
  if (uid && (String(msg.senderId || '') === uid || String(msg.peerId || '') === uid)) {
    return true;
  }
  const meName = String(user.name || '').trim();
  if (meName) {
    if (operatorMatches(msg.sender, meName) || operatorMatches(msg.peer, meName)) return true;
  }
  if (msg.threadId && isUserParticipantInThreadId(msg.threadId, user)) return true;
  return false;
}

/** فیلتر سختگیرانه پیام‌های خصوصی در پاسخ سرور */
export function filterPrivateDmsForUser(teamChat, user) {
  if (!teamChat || typeof teamChat !== 'object') return teamChat;
  if (canSuperviseChats(user)) return teamChat;
  const dms = Array.isArray(teamChat.dms) ? teamChat.dms : [];
  const visibleDms = dms.filter((dm) => isParticipantInDm(dm, user));
  return { ...teamChat, dms: visibleDms };
}

/** بررسی عضویت در پیام‌رسان خصوصی + برگرداندن نیاز به ثبت لاگ نظارت */
export function checkDmThreadAccess(threadId, user) {
  const pair = parseDmThreadParticipants(threadId);
  if (!pair) return { allowed: false, valid: false, requiresAudit: false, participants: [] };
  const isParticipant = isUserParticipantInThreadId(threadId, user);
  if (isParticipant) return { allowed: true, valid: true, requiresAudit: false, participants: pair };
  if (canSuperviseChats(user)) {
    return { allowed: true, valid: true, requiresAudit: true, participants: pair };
  }
  return { allowed: false, valid: true, requiresAudit: false, participants: pair };
}

/** استخراج امن پیام‌های یک گفتگوی خصوصی بر اساس threadId */
export function getDmMessagesForThread(teamChat, threadId) {
  const target = parseDmThreadParticipants(threadId);
  if (!target || !teamChat || !Array.isArray(teamChat.dms)) return [];
  return teamChat.dms.filter((dm) => {
    if (!dm || typeof dm !== 'object') return false;
    const tid = dm.threadId ? parseDmThreadParticipants(dm.threadId) : null;
    if (tid && tid[0] === target[0] && tid[1] === target[1]) return true;
    const derived = parseDmThreadParticipants(dmThreadIdFor(dm.sender, dm.peer));
    return Boolean(derived && derived[0] === target[0] && derived[1] === target[1]);
  });
}

/** ساخت کلید ایمن برای کش snapshot بر اساس نام و مجوزهای حساس چت */
export function getChatCacheScopeToken(user) {
  const sup = canSuperviseChats(user) ? 'S1' : 'S0';
  const rpt = canViewStaffReport(user) ? 'R1' : 'R0';
  return `${sup}${rpt}:${normName(user?.name || '')}`;
}

export function sanitizeDmMessageFields(msg, senderUser) {
  if (!msg || typeof msg !== 'object') return msg;
  const sender = String(senderUser?.name || msg.sender || '').trim().slice(0, 80);
  const peer = String(msg.peer || '').trim().slice(0, 80);
  const threadId = dmThreadIdFor(sender, peer);
  return {
    ...msg,
    sender,
    senderId: String(senderUser?.uid || senderUser?.id || msg.senderId || '').slice(0, 64),
    peer,
    threadId,
  };
}
