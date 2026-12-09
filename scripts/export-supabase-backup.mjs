#!/usr/bin/env node
/**
 * اسکریپت استخراج کامل و دقیق مشتریان و خریدها از Supabase
 *
 * اجرا:
 *   SUPABASE_URL="https://YOUR-PROJECT.supabase.co" \
 *   SUPABASE_SERVICE_ROLE_KEY="YOUR-SERVICE-ROLE-KEY" \
 *   node scripts/export-supabase-backup.mjs [outDir]
 *
 * خروجی‌ها در پوشه خروجی (پیش‌فرض: exports/):
 * 1. emperor-supabase-backup-YYYY-MM-DD.json -> فایل پشتیبان آماده بارگذاری مستقیم در اپ و سایت
 * 2. supabase-customers-YYYY-MM-DD.csv       -> اکسل دقیق مشتریان یکتا (UTF-8 BOM)
 * 3. supabase-orders-YYYY-MM-DD.csv          -> اکسل دقیق خریدها و سفارش‌ها (UTF-8 BOM)
 */

import fs from 'node:fs';
import path from 'node:path';
import { getSupabaseConfig, extractSupabaseCustomers } from '../server/supabaseCustomers.mjs';

function sanitizeCsvCell(val) {
  let s = String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  if (/^[=+\-@|]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(r.map(sanitizeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

async function main() {
  const cfg = getSupabaseConfig(process.env);
  if (!cfg.configured) {
    console.error(`❌ ${cfg.reason}`);
    console.error('مثال اجرا:');
    console.error('  SUPABASE_URL="https://xxxx.supabase.co" SUPABASE_SERVICE_ROLE_KEY="eyJ..." node scripts/export-supabase-backup.mjs');
    process.exit(1);
  }

  const outDir = path.resolve(process.argv[2] || 'exports');
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`🔄 در حال اتصال به Supabase (${cfg.host}) و دریافت تمام صفحات...`);
  const result = await extractSupabaseCustomers(cfg);
  const stamp = new Date().toISOString().slice(0, 10);

  const backupPath = path.join(outDir, `emperor-supabase-backup-${stamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(result.backupPayload, null, 2), 'utf8');

  const customersCsv = toCsv(
    ['کد مشتری', 'نام', 'موبایل', 'شهر', 'آدرس', 'کدپستی', 'تولد', 'اینستاگرام', 'تعداد سفارش', 'جمع خرید', 'اولین خرید', 'آخرین خرید', 'یادداشت'],
    result.customers.map((c) => [
      c.code, c.name, c.phone, c.city, c.address, c.postalCode, c.birthday, c.instagram,
      c.ordersCount, c.totalSpent, c.firstOrderDate, c.lastOrderDate, c.notes,
    ])
  );
  const customersCsvPath = path.join(outDir, `supabase-customers-${stamp}.csv`);
  fs.writeFileSync(customersCsvPath, customersCsv, 'utf8');

  const ordersCsv = toCsv(
    ['کد سفارش', 'کد مشتری', 'تاریخ', 'نام مشتری', 'موبایل', 'شهر', 'محصول', 'رنگ', 'سایز', 'مبلغ', 'بیعانه', 'روش پرداخت', 'فروشنده', 'وضعیت', 'بارکد', 'یادداشت'],
    result.orders.map((o) => [
      o.code, o.customerCode, o.date, o.customerName, o.phone, o.city, o.product, o.color,
      o.size, o.amount, o.deposit, o.paymentMethod, o.seller, o.status, o.barcode, o.notes,
    ])
  );
  const ordersCsvPath = path.join(outDir, `supabase-orders-${stamp}.csv`);
  fs.writeFileSync(ordersCsvPath, ordersCsv, 'utf8');

  console.log('✅ استخراج دقیق با موفقیت انجام شد:');
  console.log(`   - مشتریان یکتا: ${result.summary.uniqueCustomers} (موبایل معتبر: ${result.summary.withValidPhone} | تکراری ادغام‌شده: ${result.summary.duplicatesMerged})`);
  console.log(`   - سفارش‌ها و خریدها: ${result.summary.uniqueOrders} (جمع خرید: ${result.summary.totalRevenue.toLocaleString('fa-IR')} تومان)`);
  console.log(`   - فایل پشتیبان آماده بارگذاری در اپ و سایت: ${backupPath}`);
  console.log(`   - فایل CSV مشتریان: ${customersCsvPath}`);
  console.log(`   - فایل CSV خریدها: ${ordersCsvPath}`);
}

main().catch((err) => {
  console.error('❌ خطا در استخراج از Supabase:', err.message);
  process.exit(1);
});
