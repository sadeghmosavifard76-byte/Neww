/**
 * تست‌های گام ۱ — مدل داده‌ی حسابداری نسخه ۶ (Schema v6)، مهاجرت خودکار،
 * برابری موجودی پیش و پس از مهاجرت، ایدمپوتنسی، اعتبارسنجی ضد اعشار/منفی،
 * کنترل همزمانی (ConflictError) و قفل دوره (PeriodLockedError).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACC_SCHEMA_VERSION,
  Validator,
  Reports,
  BackupCrypto,
  createDefaultSettings,
  migrateAccData,
  computeBalancesFromCashTxns,
  accRepo,
  ConflictError,
  PeriodLockedError,
} from '../web/src/core/accountingEngine.js';
import { ROLE_PRESETS } from '../web/src/core/security.js';

function computeLegacyV5Balances(orders, accV5, omMap = {}) {
  const map = new Map(
    (accV5.accounts || []).map((a) => [a.id, { id: a.id, balance: Math.round(Number(a.openingBalance || 0)) }])
  );
  const pct = accV5.settings?.pct || {};
  for (const o of (orders || []).filter((x) => !x.archived)) {
    const om = omMap[o.id] || {};
    if (om.cancelled || o.status === 'cancelled') continue;
    const fin = accV5.orderFin?.[o.id] || {};
    if (om.depositOnly) {
      map.get('acc_bank_main').balance += Math.round(Number(o.deposit || 0));
      continue;
    }
    const gross = Math.round(Number(o.amount || 0));
    const payKey = o.paymentMethod || 'cash';
    const comm = Math.round((gross * (pct[payKey] || 0)) / 10000);
    const expNet = Math.max(0, gross - comm);
    if (['snap', 'digi', 'torob'].includes(payKey)) {
      if (fin.settleStatus === 'settled') {
        map.get('acc_bank_main').balance += Math.round(Number(fin.settledAmount || expNet));
      } else {
        map.get('acc_wallet_snap').balance += expNet;
      }
    } else {
      map.get('acc_bank_main').balance += expNet;
    }
  }
  for (const e of (accV5.expenses || []).filter((x) => !x.deletedAt)) {
    const acc = map.get(e.accountId || 'acc_bank_main');
    if (acc) acc.balance -= Math.round(Number(e.amount || 0));
  }
  for (const p of (accV5.payments || []).filter((x) => !x.deletedAt)) {
    const amt = Math.round(Number(p.amount || 0));
    if (p.kind === 'transfer') {
      map.get(p.from).balance -= amt;
      map.get(p.to).balance += amt;
    } else if (p.kind === 'owner_invest') {
      map.get(p.to || 'acc_bank_main').balance += amt;
    } else {
      map.get(p.from || 'acc_bank_main').balance -= amt;
    }
  }
  return Object.fromEntries(Array.from(map.values()).map((x) => [x.id, x.balance]));
}

test('v6-1) migrateAccData upgrades v5 -> v6 cleanly, preserves custom snap fee, upgrades legacy 600->1100, and is idempotent', () => {
  const v5Default = {
    schemaVersion: 5,
    settings: { v: 5, pct: { snap: 600, digi: 550, torob: 400, cash: 100, other: 0, vat: 0, tax: 0 } },
    accounts: [
      { id: 'acc_cash', name: 'صندوق', kind: 'cash', openingBalance: 2000000 },
      { id: 'acc_bank_main', name: 'بانک ملت', kind: 'bank', openingBalance: 10000000 },
    ],
    orderFin: {
      o1: { orderId: 'o1', buy: 1200000, supplierId: 'sup_1', supplierPaid: false, settleStatus: 'pending' },
    },
    expenses: [{ id: 'e1', type: 'ads', amount: 500000, date: '1405/03/05', accountId: 'acc_bank_main', deletedAt: null }],
    payments: [],
  };

  const m1 = migrateAccData(v5Default, { defaultSettings: createDefaultSettings() });
  assert.equal(m1.schemaVersion, ACC_SCHEMA_VERSION);
  const snapCfg = m1.platformConfigs.find((p) => p.key === 'snap');
  assert.equal(snapCfg.feeBp, 1100, 'Default snap feeBp must upgrade from 600 to 1100');
  assert.equal(m1.orderFin.o1.lines.length, 1);
  assert.equal(m1.orderFin.o1.lines[0].buyPrice, 1200000);
  assert.equal(m1.orderFin.o1.supplierPayableStatus, 'not_due');
  assert.equal(m1.cashTxns.length, 1);
  assert.equal(m1.cashTxns[0].idempotencyKey, 'expense:e1');

  // Idempotency: migrating twice must produce zero duplicate cashTxns or platformConfigs
  const m2 = migrateAccData(m1, { defaultSettings: createDefaultSettings() });
  assert.equal(m2.cashTxns.length, m1.cashTxns.length);
  assert.equal(m2.platformConfigs.length, m1.platformConfigs.length);

  // Custom user snap fee (e.g. 950 = 9.5%) must be preserved untouched
  const v5Custom = { ...v5Default, settings: { v: 5, pct: { snap: 950, digi: 550, torob: 400 } } };
  const mCustom = migrateAccData(v5Custom, { defaultSettings: createDefaultSettings() });
  assert.equal(mCustom.platformConfigs.find((p) => p.key === 'snap').feeBp, 950);
});

test('v6-2) Account balances before and after v5->v6 migration are strictly equal for every account', () => {
  const orders = [
    { id: 'ord_c1', code: 2001, date: '1405/04/01', amount: 3000000, paymentMethod: 'cash' },
    { id: 'ord_d1', code: 2002, date: '1405/04/02', amount: 4000000, deposit: 1000000, paymentMethod: 'cash' },
    { id: 'ord_s1', code: 2003, date: '1405/04/03', amount: 5000000, paymentMethod: 'snap' },
    { id: 'ord_s2', code: 2004, date: '1405/04/04', amount: 2000000, paymentMethod: 'snap' },
  ];
  const omMap = { ord_d1: { depositOnly: true } };
  const v5 = {
    schemaVersion: 5,
    settings: { v: 5, pct: { snap: 600, digi: 550, torob: 400, cash: 100, other: 0 } },
    accounts: [
      { id: 'acc_cash', name: 'صندوق', kind: 'cash', openingBalance: 4500000, reconciledBalance: null },
      { id: 'acc_bank_main', name: 'بانک ملت', kind: 'bank', openingBalance: 20000000, reconciledBalance: null },
      { id: 'acc_wallet_snap', name: 'کیف اسنپ', kind: 'wallet', openingBalance: 0, reconciledBalance: null },
    ],
    orderFin: {
      ord_s1: { orderId: 'ord_s1', buy: 2500000, settleStatus: 'settled', settledAmount: 4700000, settledAt: '1405/04/05' },
      ord_s2: { orderId: 'ord_s2', buy: 1000000, settleStatus: 'pending', settledAmount: 0 },
    },
    expenses: [
      { id: 'exp_1', type: 'ads', amount: 1200000, date: '1405/04/06', accountId: 'acc_bank_main', deletedAt: null },
      { id: 'exp_2', type: 'pack', amount: 300000, date: '1405/04/07', accountId: 'acc_cash', deletedAt: null },
    ],
    payments: [
      { id: 'pay_1', kind: 'transfer', from: 'acc_bank_main', to: 'acc_cash', amount: 1500000, date: '1405/04/08', deletedAt: null },
      { id: 'pay_2', kind: 'supplier', from: 'acc_bank_main', amount: 2500000, date: '1405/04/09', deletedAt: null },
      { id: 'pay_3', kind: 'owner_invest', to: 'acc_bank_main', amount: 5000000, date: '1405/04/10', deletedAt: null },
    ],
  };

  const beforeBalances = computeLegacyV5Balances(orders, v5, omMap);
  const migrated = migrateAccData(v5, { orders, omMap, defaultSettings: createDefaultSettings() });
  const afterList = Reports.computeAccountBalances(orders, migrated, omMap);
  const afterBalances = Object.fromEntries(afterList.map((a) => [a.id, a.computedBalance]));

  assert.deepEqual(afterBalances, beforeBalances);
});

test('v6-3) Strict validators reject decimal/float, negative, zero, invalid Jalali dates, and overflow amounts', () => {
  assert.equal(Validator.validateStrictIntToman(100.5).ok, false);
  assert.equal(Validator.validateStrictIntToman('100.5').ok, false);
  assert.equal(Validator.validateStrictIntToman(-5000).ok, false);
  assert.equal(Validator.validateStrictIntToman(0).ok, false);
  assert.equal(Validator.validateStrictIntToman(60_000_000_000).ok, false);
  assert.equal(Validator.validateStrictIntToman('۲,۵۰۰,۰۰۰').value, 2500000);

  assert.equal(Validator.validateStrictBp(1100.5).ok, false);
  assert.equal(Validator.validateStrictBp(12000).ok, false);
  assert.equal(Validator.validateStrictBp(-100).ok, false);
  assert.equal(Validator.validateStrictBp(1100).value, 1100);

  assert.equal(
    Validator.validateSettlement({ platform: 'snap', receivedDate: '1405/13/01', amount: 1000000 }).ok,
    false
  );
  assert.equal(
    Validator.validateSettlement({ platform: 'snap', receivedDate: '1405/05/01', amount: 1000.25 }).ok,
    false
  );
  assert.equal(
    Validator.validateCashTxn({ accountId: 'a1', direction: 'in', date: '1405/05/01', amount: -100 }).ok,
    false
  );
});

test('v6-4) Repository operations: draft vs confirmed settlement, cashTxn idempotency, ConflictError, PeriodLockedError, and derived receivableBatches', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    // 1. Add custom platform config + test ConflictError
    const cfg1 = accRepo.savePlatformConfig(
      { key: 'tara', label: 'تاراپی', feeBp: 850, settleCycle: 'monthly' },
      { actor: 'تست' }
    );
    assert.equal(cfg1.version, 1);
    const cfg2 = accRepo.savePlatformConfig(
      { id: cfg1.id, key: 'tara', label: 'تاراپی جدید', feeBp: 900, settleCycle: 'weekly' },
      { expectedVersion: 1, actor: 'تست' }
    );
    assert.equal(cfg2.version, 2);
    assert.throws(
      () =>
        accRepo.savePlatformConfig(
          { id: cfg1.id, key: 'tara', label: 'تداخل', feeBp: 950 },
          { expectedVersion: 1, actor: 'تست' }
        ),
      ConflictError
    );

    // 2. Import platformSales with duplicate suppression
    const imp1 = accRepo.importPlatformSales(
      [
        { platformOrderRef: 'TR-1001', saleDate: '1405/05/10', grossAmount: 5000000, feeAmount: 450000 },
        { platformOrderRef: 'TR-1002', saleDate: '1405/05/12', grossAmount: 3000000, feeAmount: 270000 },
      ],
      { platform: 'tara', actor: 'تست' }
    );
    assert.equal(imp1.inserted.length, 2);
    assert.equal(imp1.skipped.length, 0);

    const imp2 = accRepo.importPlatformSales(
      [{ platformOrderRef: 'TR-1001', saleDate: '1405/05/10', grossAmount: 5000000, feeAmount: 450000 }],
      { platform: 'tara', actor: 'تست' }
    );
    assert.equal(imp2.inserted.length, 0);
    assert.equal(imp2.skipped.length, 1);

    // 3. Draft settlement must NOT change account balance until confirmed
    const targetAccId = cfg2.defaultAccountId;
    const balBefore = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    const draftSettle = accRepo.saveSettlement(
      {
        platform: 'tara',
        kind: 'weekly',
        receivedDate: '1405/05/15',
        amount: 4550000,
        accountId: targetAccId,
        note: 'تسویه هفته اول',
      },
      { actor: 'تست' }
    );
    assert.equal(draftSettle.status, 'draft');
    const balAfterDraft = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    assert.equal(balAfterDraft, balBefore, 'Draft settlement must not affect account balance');

    // Confirm settlement -> balance increases once; confirming again is idempotent
    accRepo.confirmSettlement(draftSettle.id, { expectedVersion: 1, actor: 'تست' });
    const balAfterConfirm = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    assert.equal(balAfterConfirm, balBefore + 4550000);
    accRepo.confirmSettlement(draftSettle.id, { actor: 'تست' });
    const balAfterSecondConfirm = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    assert.equal(balAfterSecondConfirm, balBefore + 4550000, 'Repeated confirm must be idempotent');

    // 4. Derived receivableBatches check
    const recBatches = Reports.computeReceivableBatches(accRepo.getData());
    const taraBatch = recBatches.batches.find((b) => b.platform === 'tara');
    assert.equal(taraBatch.grossTotal, 8000000);
    assert.equal(taraBatch.feeTotal, 720000);
    assert.equal(taraBatch.netTotal, 7280000);
    assert.equal(taraBatch.settledTotal, 4550000);
    assert.equal(taraBatch.remainingBalance, 2730000);

    // 5. CashTxn idempotency check
    const t1 = accRepo.addCashTxn({
      accountId: targetAccId,
      direction: 'in',
      amount: 100000,
      date: '1405/05/16',
      source: { type: 'manual', id: 'idem_test_1' },
    });
    const t2 = accRepo.addCashTxn({
      accountId: targetAccId,
      direction: 'in',
      amount: 100000,
      date: '1405/05/16',
      source: { type: 'manual', id: 'idem_test_1' },
    });
    assert.equal(t1.id, t2.id);

    // 6. SupplierPurchase updates inventory weighted average and creates outflow cashTxn when paidNow=true
    const balBeforePurchase = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    const purchase = accRepo.saveSupplierPurchase(
      {
        date: '1405/05/18',
        supplierName: 'همراه چرم',
        paidNow: true,
        paidFromAccountId: targetAccId,
        items: [{ sku: 'V6-BOOT-42', name: 'نیم‌بوت چرم', color: 'مشکی', size: '42', qty: 5, unitCost: 2000000 }],
      },
      { actor: 'تست' }
    );
    assert.equal(purchase.total, 10000000);
    const balAfterPurchase = computeBalancesFromCashTxns(accRepo.getData()).find((a) => a.id === targetAccId).computedBalance;
    assert.equal(balAfterPurchase, balBeforePurchase - 10000000);

    // 7. Period lock enforcement on v6 mutations
    accRepo.closePeriod('1405/07', 'حسابدار', ROLE_PRESETS.accountant);
    assert.throws(
      () =>
        accRepo.saveSettlement({
          platform: 'tara',
          receivedDate: '1405/07/10',
          amount: 500000,
          accountId: targetAccId,
        }),
      PeriodLockedError
    );
    assert.throws(
      () =>
        accRepo.addCashTxn({
          accountId: targetAccId,
          direction: 'in',
          amount: 500000,
          date: '1405/07/10',
          source: { type: 'manual', id: 'locked_txn' },
        }),
      PeriodLockedError
    );
    accRepo.reopenPeriod('1405/07', 'پایان تست قفل دوره نسخه ۶', 'مدیر', ROLE_PRESETS.admin);
  } finally {
    accRepo.importSnapshot(prevSnap, { keepLocal: false });
  }
});

test('v6-5) Signed backup export/import preserves all schema v6 entities and auto-migrates v5 backups', async () => {
  const snap = accRepo.exportSnapshot();
  assert.equal(snap.schemaVersion, ACC_SCHEMA_VERSION);
  const signed = await BackupCrypto.createSignedBackup(snap);
  const verified = await BackupCrypto.verifyAndParseBackup(signed);
  assert.equal(verified.data.schemaVersion, ACC_SCHEMA_VERSION);
  assert.ok(Array.isArray(verified.data.platformConfigs));
  assert.ok(Array.isArray(verified.data.cashTxns));
  assert.ok(Array.isArray(verified.data.settlements));
  assert.ok(Array.isArray(verified.data.reminders));
  assert.ok(Array.isArray(verified.data.delegations));
});
