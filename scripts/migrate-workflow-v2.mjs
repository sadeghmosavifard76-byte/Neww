/**
 * اسکریپت مهاجرت آزمایشی (Dry-Run) گردش‌کار نسخه ۲ برای سفارش‌های قبلی
 * ---------------------------------------------------------------------
 * - پیش‌فرض: کاملاً فقط خواندنی (Dry-Run) — هیچ فایلی تغییر نمی‌کند.
 * - برای اجرای واقعی حتماً باید هر دو پرچم `--apply --backup-confirmed` داده شود.
 * - کاملاً تکرارپذیر (Idempotent): سفارش‌هایی که `workflow.stage` معتبر دارند دوباره دست نمی‌خورند.
 * - از توابع رسمی `server/workflowEngine.mjs` استفاده می‌کند تا نگاشت کاملاً همسان باشد.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deriveWorkflowStage, ensureOrderWorkflow, getCurrentJalaliYear, isAutoCloseCandidate } from '../server/workflowEngine.mjs';

const args = new Set(process.argv.slice(2));
const applyMode = args.has('--apply');
const backupConfirmed = args.has('--backup-confirmed');
const dbArgIdx = process.argv.indexOf('--db');
const dbPath = dbArgIdx >= 0 && process.argv[dbArgIdx + 1]
  ? path.resolve(process.argv[dbArgIdx + 1])
  : path.resolve(process.env.DATA_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'server', 'data'), 'db.json');

export function analyzeWorkflowMigration(db, nowMs = Date.now()) {
  const orders = Array.isArray(db?.publicPart?.orders) ? db.publicPart.orders : [];
  const countsByStage = {};
  const countsByCurrentYear = { currentYear: getCurrentJalaliYear(nowMs), eligibleAutoClose: 0 };
  let alreadyMigrated = 0;
  let needsMigration = 0;
  let archived = 0;
  const sampleUnmapped = [];

  for (const ord of orders) {
    if (!ord || typeof ord !== 'object') continue;
    if (ord.archived) archived += 1;
    const hasValidStage = Boolean(ord.workflow && typeof ord.workflow === 'object' && ord.workflow.stage);
    if (hasValidStage) alreadyMigrated += 1;
    else needsMigration += 1;

    const stage = deriveWorkflowStage(ord);
    countsByStage[stage] = (countsByStage[stage] || 0) + 1;
    if (!hasValidStage && sampleUnmapped.length < 5) {
      sampleUnmapped.push({ id: ord.id, status: ord.status || '', shipStatus: ord.shipStatus || '', derivedStage: stage });
    }
    if (isAutoCloseCandidate(ord, { enabled: true, scope: 'current_year', days: 7 }, nowMs)) {
      countsByCurrentYear.eligibleAutoClose += 1;
    }
  }

  return {
    totalOrders: orders.length,
    archived,
    alreadyMigrated,
    needsMigration,
    countsByStage,
    autoClosePreview: countsByCurrentYear,
    sampleUnmapped,
  };
}

function main() {
  if (!fs.existsSync(dbPath)) {
    console.error(`فایل دیتابیس پیدا نشد: ${dbPath}`);
    process.exitCode = 1;
    return;
  }
  const raw = fs.readFileSync(dbPath, 'utf8');
  const db = JSON.parse(raw);
  const report = analyzeWorkflowMigration(db);
  console.log(JSON.stringify({ mode: applyMode ? 'apply' : 'dry-run', dbPath, report }, null, 2));

  if (!applyMode) return;
  if (!backupConfirmed) {
    console.error('برای اجرای واقعی مهاجرت، باید ابتدا پشتیبان بگیرید و پرچم --backup-confirmed را هم اضافه کنید.');
    process.exitCode = 2;
    return;
  }

  const nowMs = Date.now();
  const orders = Array.isArray(db?.publicPart?.orders) ? [...db.publicPart.orders] : [];
  let changed = 0;
  for (let i = 0; i < orders.length; i += 1) {
    const ord = orders[i];
    if (!ord || typeof ord !== 'object') continue;
    if (ord.workflow && ord.workflow.stage) continue;
    orders[i] = { ...ord, workflow: ensureOrderWorkflow(ord, nowMs) };
    changed += 1;
  }
  if (changed === 0) {
    console.log('هیچ سفارشی نیاز به مهاجرت نداشت (idempotent).');
    return;
  }
  const next = {
    ...db,
    publicPart: { ...(db.publicPart || {}), orders },
    rev: (db.rev || 1) + 1,
    updatedAt: nowMs,
    updatedBy: 'migration-v2',
  };
  const tmpFile = `${dbPath}.migv2.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, dbPath);
  console.log(`مهاجرت با موفقیت انجام شد: ${changed} سفارش به‌روز شد.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
