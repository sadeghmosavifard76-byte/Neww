#!/usr/bin/env node
/**
 * همگام‌سازی یک‌طرفه و ایمن پوشه web/ به دارایی‌های اندروید (app/src/main/assets/web/)
 * بدون کپی کردن README.md یا فایل‌های موقت.
 */

import fs from 'node:fs';
import path from 'node:path';

const SRC_DIR = path.resolve('web');
const DST_DIR = path.resolve('app/src/main/assets/web');
const SKIP_NAMES = new Set(['README.md', '.DS_Store', 'Thumbs.db']);

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      count += copyRecursive(sPath, dPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(sPath, dPath);
      count += 1;
    }
  }
  return count;
}

function pruneRemoved(src, dst) {
  if (!fs.existsSync(dst)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(dst, { withFileTypes: true })) {
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dst, entry.name);
    if (SKIP_NAMES.has(entry.name) || !fs.existsSync(sPath)) {
      fs.rmSync(dPath, { recursive: true, force: true });
      removed += 1;
    } else if (entry.isDirectory()) {
      removed += pruneRemoved(sPath, dPath);
    }
  }
  return removed;
}

if (!fs.existsSync(SRC_DIR)) {
  console.error('Source web/ directory not found:', SRC_DIR);
  process.exit(1);
}

const pruned = pruneRemoved(SRC_DIR, DST_DIR);
const copied = copyRecursive(SRC_DIR, DST_DIR);
console.log(`Synced ${copied} files from web/ -> app/src/main/assets/web/ (pruned ${pruned} stale entries).`);
