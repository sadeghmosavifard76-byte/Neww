/**
 * ثبت رخدادهای امنیتی و مالی (Audit Log) به‌صورت append-only با چرخش خودکار
 * -------------------------------------------------------------------------
 * - مسیر ذخیره: DATA_DIR/accounts/audit.jsonl (مجوز پوشه 0o700 و فایل 0o600)
 * - هرگز توکن، رمز عبور، passphrase، ciphertext یا هدر Authorization را ذخیره نمی‌کند.
 * - با رسیدن حجم به سقف maxBytes (پیش‌فرض ۵ مگابایت) فایل‌ها را به audit.1.jsonl .. audit.N.jsonl می‌چرخاند.
 */

import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE_KEY_RE = /(pass(word|phrase)?|secret|token|jwt|auth(orization)?|cookie|cipher(text)?|salt|key|hash)/i;

function scrubValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return val.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]').slice(0, 240);
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (depth > 3) return '[Object]';
  if (Array.isArray(val)) return val.slice(0, 20).map((item) => scrubValue(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 30)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      out[k] = scrubValue(v, depth + 1);
    }
    return out;
  }
  return String(val).slice(0, 120);
}

export function createAuditLogger({
  dataDir,
  maxBytes = 5 * 1024 * 1024,
  maxFiles = 5,
  now = () => Date.now(),
} = {}) {
  const dir = path.resolve(dataDir, 'accounts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const mainFile = path.join(dir, 'audit.jsonl');
  const safeMaxBytes = Math.max(2048, Number(maxBytes) || 5 * 1024 * 1024);
  const safeMaxFiles = Math.max(1, Math.min(20, Number(maxFiles) || 5));

  function rotateIfNeeded(nextLineBytes) {
    try {
      if (!fs.existsSync(mainFile)) return;
      const st = fs.statSync(mainFile);
      if (st.size + nextLineBytes <= safeMaxBytes) return;
      for (let i = safeMaxFiles; i >= 1; i -= 1) {
        const src = i === 1 ? mainFile : path.join(dir, `audit.${i - 1}.jsonl`);
        const dst = path.join(dir, `audit.${i}.jsonl`);
        if (fs.existsSync(src)) {
          try {
            fs.renameSync(src, dst);
          } catch {
            // ignore rotation race
          }
        }
      }
      const overflow = path.join(dir, `audit.${safeMaxFiles + 1}.jsonl`);
      if (fs.existsSync(overflow)) {
        try { fs.unlinkSync(overflow); } catch { /* ignore */ }
      }
    } catch {
      // never crash server on audit rotation
    }
  }

  function append({ event, actor = '', role = '', target = '', status = 'ok', ip = '', detail = null } = {}) {
    try {
      const entry = {
        at: now(),
        event: String(event || 'unknown').slice(0, 60),
        actor: String(actor || '').slice(0, 120),
        role: String(role || '').slice(0, 32),
        target: String(target || '').slice(0, 120),
        status: String(status || 'ok').slice(0, 32),
        ip: String(ip || '').slice(0, 64),
        ...(detail ? { detail: scrubValue(detail) } : {}),
      };
      const line = `${JSON.stringify(entry)}\n`;
      rotateIfNeeded(Buffer.byteLength(line, 'utf8'));
      fs.appendFileSync(mainFile, line, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // audit logging must never crash request handling
    }
  }

  function listAuditFilesDesc() {
    const out = [];
    if (fs.existsSync(mainFile)) out.push(mainFile);
    for (let i = 1; i <= safeMaxFiles; i += 1) {
      const f = path.join(dir, `audit.${i}.jsonl`);
      if (fs.existsSync(f)) out.push(f);
    }
    return out;
  }

  function query({ page = 1, limit = 50, event = '', sinceMs = 0, untilMs = Infinity, actor = '' } = {}) {
    const safePage = Math.max(1, Math.floor(Number(page) || 1));
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const evFilter = String(event || '').trim().toLowerCase();
    const actorFilter = String(actor || '').trim().toLowerCase();
    const minTs = Number.isFinite(Number(sinceMs)) ? Number(sinceMs) : 0;
    const maxTs = Number.isFinite(Number(untilMs)) ? Number(untilMs) : Infinity;
    const entries = [];
    for (const f of listAuditFilesDesc()) {
      let raw = '';
      try {
        raw = fs.readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      const lines = raw.trimEnd().split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          const ts = Number(parsed.at || 0);
          if (ts < minTs || ts > maxTs) continue;
          if (evFilter && String(parsed.event || '').toLowerCase() !== evFilter) continue;
          if (actorFilter && String(parsed.actor || '').toLowerCase() !== actorFilter) continue;
          entries.push(parsed);
        } catch {
          // skip corrupt line
        }
      }
    }
    const total = entries.length;
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const clampedPage = Math.min(safePage, totalPages);
    const start = (clampedPage - 1) * safeLimit;
    return {
      items: entries.slice(start, start + safeLimit),
      total,
      page: clampedPage,
      limit: safeLimit,
      totalPages,
    };
  }

  function readRange({ sinceMs = 0, untilMs = Infinity, actor = '', maxEntries = 20000 } = {}) {
    const minTs = Number.isFinite(Number(sinceMs)) ? Number(sinceMs) : 0;
    const maxTs = Number.isFinite(Number(untilMs)) ? Number(untilMs) : Infinity;
    const actorFilter = String(actor || '').trim().toLowerCase();
    const cap = Math.max(1, Math.min(50000, Math.floor(Number(maxEntries) || 20000)));
    const entries = [];
    for (const f of listAuditFilesDesc()) {
      let raw = '';
      try {
        raw = fs.readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      const lines = raw.trimEnd().split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (entries.length >= cap) break;
        const line = lines[i].trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          const ts = Number(parsed.at || 0);
          if (ts < minTs || ts > maxTs) continue;
          if (actorFilter && String(parsed.actor || '').toLowerCase() !== actorFilter) continue;
          entries.push(parsed);
        } catch {
          // skip corrupt line
        }
      }
      if (entries.length >= cap) break;
    }
    entries.sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    return entries;
  }

  return {
    append,
    query,
    readRange,
    filePath: mainFile,
    listFileNames() {
      return listAuditFilesDesc().map((p) => path.basename(p));
    },
  };
}
