#!/usr/bin/env node
/**
 * بنچمارک مقیاس‌پذیری حسابداری نسخه ۶ (گام ۱۳ بند ۳):
 * ۵۰٬۰۰۰ سفارش + ۲۰٬۰۰۰ ردیف platformSales
 * سنجش زمان محاسبه مطالبات (`computeReceivables`)، تطبیق پلتفرم (`matchPlatformSales`)
 * و کش یکپارچه (`getCachedAccountingBundle` سرد و گرم).
 *
 * اجرا: node scripts/benchAccountingV6.mjs
 */

import { performance } from 'node:perf_hooks';
import {
  AccountingRepository,
  Reports,
  createDefaultSettings,
  getCachedAccountingBundle,
  clearAccountingCache,
  migrateAccData,
} from '../web/src/core/accountingEngine.js';
import * as Reconcile from '../web/src/core/platformReconcile.js';

function main() {
  const ORDER_COUNT = 50_000;
  const PLAT_SALES_COUNT = 20_000;

  const orders = new Array(ORDER_COUNT);
  const orderFin = {};
  const platformSales = new Array(PLAT_SALES_COUNT);
  const omMap = {};

  for (let i = 0; i < ORDER_COUNT; i += 1) {
    const id = `ord_b_${i + 1}`;
    const m = String((i % 12) + 1).padStart(2, '0');
    const d = String((i % 28) + 1).padStart(2, '0');
    const isPlat = i < PLAT_SALES_COUNT;
    const platKey = i % 3 === 0 ? 'snap' : i % 3 === 1 ? 'digi' : 'torob';
    const amt = (20 + (i % 40)) * 100_000;
    orders[i] = {
      id,
      oc: String(1001 + i),
      code: 1001 + i,
      date: `1405/${m}/${d}`,
      customerName: `مشتری بنچمارک ${i + 1}`,
      phone: `0912${String(1000000 + (i % 20_000)).padStart(7, '0')}`,
      product: 'کفش چرم کلاسیک',
      amount: amt,
      paymentMethod: isPlat ? platKey : 'نقد',
      supplier: i % 2 === 0 ? 'همراه چرم' : 'انبار خودمان',
      status: 'shipped',
    };
    orderFin[id] = {
      orderId: id,
      payChannel: isPlat ? platKey : 'cash',
      sourcing: i % 2 === 0 ? 'supplier' : 'warehouse',
      buy: Math.round(amt * 0.55),
      platformOrderRef: isPlat ? `PREF-${i + 1}` : '',
    };
    if (isPlat) {
      platformSales[i] = {
        id: `ps_${i + 1}`,
        platform: platKey,
        platformOrderRef: `PREF-${i + 1}`,
        saleDate: `1405/${m}/${d}`,
        grossAmount: amt,
        feeAmount: Math.round(amt * 0.11),
        netAmount: amt - Math.round(amt * 0.11),
        customerRef: `مشتری بنچمارک ${i + 1}`,
      };
    }
  }

  const accData = migrateAccData({
    schemaVersion: 6,
    settings: createDefaultSettings(),
    orderFin,
    platformSales: [],
  });

  const tMatch0 = performance.now();
  const matchRes = Reconcile.matchPlatformSales(platformSales, orders, {
    omMap,
    orderFin: accData.orderFin,
    platformConfigs: accData.platformConfigs,
    settings: accData.settings,
  });
  const matchMs = performance.now() - tMatch0;

  accData.platformSales = matchRes.rows || [];

  const tRec0 = performance.now();
  const rec = Reports.computeReceivables(orders, accData, omMap);
  const recMs = performance.now() - tRec0;

  clearAccountingCache();
  const tCold0 = performance.now();
  getCachedAccountingBundle({
    orders,
    rev: 1,
    accData,
    omMap,
    cxMap: {},
    filters: { month: '1405/06' },
    includeReceivables: true,
    includeSuppliers: true,
    includeAccountBalances: true,
    includeLedger: true,
  });
  const bundleColdMs = performance.now() - tCold0;

  const tWarm0 = performance.now();
  getCachedAccountingBundle({
    orders,
    rev: 1,
    accData,
    omMap,
    cxMap: {},
    filters: { month: '1405/06' },
    includeReceivables: true,
    includeSuppliers: true,
    includeAccountBalances: true,
    includeLedger: true,
  });
  const bundleWarmMs = performance.now() - tWarm0;

  console.log(
    JSON.stringify(
      {
        ordersCount: ORDER_COUNT,
        platformSalesCount: PLAT_SALES_COUNT,
        matchedCount: matchRes.summary.matched,
        platformsCount: rec.platforms.length,
        matchPlatformSalesMs: Number(matchMs.toFixed(1)),
        computeReceivablesMs: Number(recMs.toFixed(1)),
        getCachedAccountingBundleColdMs: Number(bundleColdMs.toFixed(1)),
        getCachedAccountingBundleWarmMs: Number(bundleWarmMs.toFixed(1)),
      },
      null,
      2
    )
  );
}

main();
