/**
 * تست‌های TDD پرامپت ۲ — قفل ماه، لغو عملیات (Undo)، تسویه گروهی و تاریخچه کارمزد
 * (همه‌ی داده‌ها ساختگی هستند)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
  key: (i) => Array.from(memStorage.keys())[i] || null,
  get length() { return memStorage.size; },
};

const {
  accRepo,
  PeriodLockedError,
  Dates,
} = await import('../web/src/core/accountingEngine.js');
const { toJalaliISO, jalaliToGregorian } = await import('../web/src/core/jalali.js');
const { Fees } = await import('../web/src/core/accountingModelV6.js');

const ADMIN_ROLE = { role: 'owner', permissions: ['*'] };

function shiftJalaliDays(iso, delta) {
  const p = Dates.parseJalali(iso);
  const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
  return toJalaliISO(new Date(Date.UTC(gy, gm - 1, gd + delta)));
}

test('Prompt 2.1: saveCheque و updateChequeStatus قفل ماه را برای تاریخ وصول و تراکنش قبلی رعایت می‌کنند', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    const accId = accRepo.getData().accounts?.[0]?.id || 'main_bank';
    accRepo.closePeriod('1404/01', 'مدیر', ADMIN_ROLE);

    // ایجاد چک وصول‌شده در ماه بسته باید خطای PeriodLockedError بدهد
    assert.throws(
      () =>
        accRepo.saveCheque(
          {
            dir: 'in',
            no: 'CHQ-CLOSED-1',
            bank: 'ملی',
            amount: 500_000,
            due: '1404/01/15',
            status: 'cleared',
            partyName: 'مشتری تست',
            accountId: accId,
          },
          'مدیر'
        ),
      PeriodLockedError
    );

    // ایجاد چک در جریان در ماه باز -> سپس تلاش برای وصول در ماه بسته باید رد شود
    const chq1 = accRepo.saveCheque(
      {
        dir: 'in',
        no: 'CHQ-OPEN-1',
        bank: 'ملت',
        amount: 700_000,
        due: '1404/02/15',
        status: 'pending',
        partyName: 'مشتری ۲',
        accountId: accId,
      },
      'مدیر'
    );
    assert.throws(
      () => accRepo.updateChequeStatus(chq1.id, 'cleared', { clearedAt: '1404/01/20', actor: 'مدیر' }),
      PeriodLockedError
    );
    assert.equal(accRepo.getData().cheques.find((c) => c.id === chq1.id).status, 'pending');

    // چک در ماه باز وصول می‌شود، سپس آن ماه بسته می‌شود -> برگشت/تغییر وضعیت باید رد شود (تراکنش قبلی در ماه بسته است)
    const chq2 = accRepo.saveCheque(
      {
        dir: 'out',
        no: 'CHQ-PREV-TXN',
        bank: 'صادرات',
        amount: 900_000,
        due: '1404/03/10',
        status: 'pending',
        partyName: 'تأمین‌کننده',
        accountId: accId,
      },
      'مدیر'
    );
    accRepo.updateChequeStatus(chq2.id, 'cleared', { clearedAt: '1404/03/10', actor: 'مدیر' });
    accRepo.closePeriod('1404/03', 'مدیر', ADMIN_ROLE);

    assert.throws(
      () => accRepo.updateChequeStatus(chq2.id, 'bounced', { actor: 'مدیر' }),
      PeriodLockedError
    );
    assert.equal(accRepo.getData().cheques.find((c) => c.id === chq2.id).status, 'cleared');

    // همچنین در UI (bankChequeTab.js) باید خطا catch شود، showToast نمایش داده شود و select به مقدار قبلی برگردد
    const tabSrc = fs.readFileSync('web/src/modules/accountingTabs/bankChequeTab.js', 'utf8');
    const handlerStart = tabSrc.indexOf("querySelector('#chq-list-body')?.addEventListener('change'");
    assert.ok(handlerStart >= 0, 'هندلر تغییر وضعیت چک یافت نشد');
    const handlerSlice = tabSrc.slice(handlerStart, handlerStart + 700);
    assert.match(handlerSlice, /try\s*\{[\s\S]*updateChequeStatus[\s\S]*\}\s*catch/, 'باید try/catch دور updateChequeStatus باشد');
    assert.match(handlerSlice, /sel\.value\s*=\s*prev/, 'باید در خطا مقدار قبلی select برگردانده شود');
    assert.match(handlerSlice, /showToast\([\s\S]*['"]bad['"]/, 'باید خطا با showToast نمایش داده شود');
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});

test('Prompt 2.2: undoLast نباید عملیاتی که به ماه بسته مربوط است را لغو کند و باید روی استک باقی بماند', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    const exp = accRepo.saveExpense(
      {
        type: 'oth',
        title: 'هزینه تست قفل Undo',
        amount: 250_000,
        date: '1404/04/12',
        note: 'برای تست قفل ماه در undoLast',
      },
      { actor: 'مدیر' }
    );
    const labelBefore = accRepo.getLastUndoLabel();
    assert.ok(labelBefore, 'عملیات ثبت هزینه باید روی استک undo باشد');

    // پس از ثبت هزینه، ماه بسته می‌شود
    accRepo.closePeriod('1404/04', 'مدیر', ADMIN_ROLE);

    assert.throws(
      () => accRepo.undoLast('مدیر'),
      PeriodLockedError
    );

    // عملیات همچنان باید روی استک بماند و هزینه حذف نشده باشد
    assert.equal(accRepo.getLastUndoLabel(), labelBefore);
    const stillExists = accRepo.getData().expenses.some((e) => e.id === exp.id && !e.deletedAt);
    assert.equal(stillExists, true);

    // پس از بازگشایی ماه، undo باید دوباره با موفقیت کار کند
    accRepo.reopenPeriod('1404/04', 'تست بازگشایی برای بررسی undo', 'مدیر', ADMIN_ROLE);
    const undone = accRepo.undoLast('مدیر');
    assert.equal(undone, labelBefore);
    assert.equal(accRepo.getData().expenses.some((e) => e.id === exp.id && !e.deletedAt), false);

    // بررسی مدیریت خطا در accounting.js برای هر دو دکمه undo
    const accSrc = fs.readFileSync('web/src/modules/accounting.js', 'utf8');
    const ovStart = accSrc.indexOf("querySelector('#acc-ov-undo')?.addEventListener('click'");
    const btnStart = accSrc.indexOf("querySelector('#acc-undo-btn')?.addEventListener('click'");
    assert.ok(ovStart >= 0 && btnStart >= 0, 'هر دو دکمه undo باید وجود داشته باشند');
    const ovSlice = accSrc.slice(ovStart, ovStart + 450);
    const btnSlice = accSrc.slice(btnStart, btnStart + 450);
    assert.match(ovSlice, /try\s*\{[\s\S]*undoLast[\s\S]*\}\s*catch[\s\S]*showToast/, '#acc-ov-undo باید خطا را با showToast نشان دهد');
    assert.match(btnSlice, /try\s*\{[\s\S]*undoLast[\s\S]*\}\s*catch[\s\S]*showToast/, '#acc-undo-btn باید خطا را با showToast نشان دهد');
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});

test('Prompt 2.3: settleBatchOrders تخصیص نسبتی و با جمع دقیق انجام می‌دهد', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    // ۱) سه سفارش برابر -> ۱٬۰۰۰٬۰۰۰ باید دقیقاً جمع ۱٬۰۰۰٬۰۰۰ بدهد (نه ۹۹۹٬۹۹۹)
    const eqIds = ['ord_sb_eq_1', 'ord_sb_eq_2', 'ord_sb_eq_3'];
    accRepo.settleBatchOrders(eqIds, {
      settledTotal: 1_000_000,
      realFeeTotal: 100_000,
      settledAt: '1404/05/10',
      actor: 'مدیر',
    });
    const fin = accRepo.getData().orderFin;
    const eqSum = eqIds.reduce((s, id) => s + Number(fin[id]?.settledAmount || 0), 0);
    const eqFeeSum = eqIds.reduce((s, id) => s + Number(fin[id]?.realFee || 0), 0);
    assert.equal(eqSum, 1_000_000);
    assert.equal(eqFeeSum, 100_000);

    // ۲) سه سفارش نابرابر -> تخصیص متناسب با مبلغ مورد انتظار و جمع دقیق
    const propIds = ['ord_sb_pr_1', 'ord_sb_pr_2', 'ord_sb_pr_3'];
    accRepo.settleBatchOrders(propIds, {
      settledTotal: 1_000_000,
      realFeeTotal: 50_000,
      settledAt: '1404/05/12',
      expectedByOrderId: {
        ord_sb_pr_1: 200_000,
        ord_sb_pr_2: 300_000,
        ord_sb_pr_3: 500_000,
      },
      actor: 'مدیر',
    });
    const fin2 = accRepo.getData().orderFin;
    assert.equal(fin2.ord_sb_pr_1.settledAmount, 200_000);
    assert.equal(fin2.ord_sb_pr_2.settledAmount, 300_000);
    assert.equal(fin2.ord_sb_pr_3.settledAmount, 500_000);
    assert.equal(fin2.ord_sb_pr_1.realFee, 10_000);
    assert.equal(fin2.ord_sb_pr_2.realFee, 15_000);
    assert.equal(fin2.ord_sb_pr_3.realFee, 25_000);

    // ۳) نسبت نابرابر همراه با رند شدن اعشاری (جمع کل دقیقاً برابر settledTotal و realFeeTotal)
    const oddIds = ['ord_sb_od_1', 'ord_sb_od_2', 'ord_sb_od_3'];
    accRepo.settleBatchOrders(oddIds, {
      settledTotal: 1_000_000,
      realFeeTotal: 10_000,
      settledAt: '1404/05/15',
      expectedByOrderId: {
        ord_sb_od_1: 100_000,
        ord_sb_od_2: 200_000,
        ord_sb_od_3: 400_000,
      },
      actor: 'مدیر',
    });
    const fin3 = accRepo.getData().orderFin;
    const oddSum = oddIds.reduce((s, id) => s + Number(fin3[id]?.settledAmount || 0), 0);
    const oddFeeSum = oddIds.reduce((s, id) => s + Number(fin3[id]?.realFee || 0), 0);
    assert.equal(oddSum, 1_000_000);
    assert.equal(oddFeeSum, 10_000);
    assert.ok(fin3.ord_sb_od_3.settledAmount > fin3.ord_sb_od_2.settledAmount);
    assert.ok(fin3.ord_sb_od_2.settledAmount > fin3.ord_sb_od_1.settledAmount);
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});

test('Prompt 2.4: savePlatformConfig با تغییر feeBp بدون feeSchedule بازه قبلی را می‌بندد و بازه جدید از امروز می‌سازد', () => {
  const prevSnap = accRepo.exportSnapshot();
  try {
    const todayIso = toJalaliISO();
    const yesterdayIso = shiftJalaliDays(todayIso, -1);

    const cfg1 = accRepo.savePlatformConfig(
      { key: 'p2testplat', label: 'پلتفرم تست ۲', feeBp: 1500, settleCycle: 'weekly' },
      { actor: 'مدیر' }
    );
    assert.equal(cfg1.feeBp, 1500);
    assert.equal(cfg1.feeSchedule.length, 1);
    assert.equal(cfg1.feeSchedule[0].toDate, null);

    // تغییر فقط feeBp بدون ارسال feeSchedule
    const cfg2 = accRepo.savePlatformConfig(
      { id: cfg1.id, key: 'p2testplat', label: 'پلتفرم تست ۲', feeBp: 1850, settleCycle: 'weekly' },
      { actor: 'مدیر' }
    );
    assert.equal(cfg2.feeBp, 1850);
    assert.equal(cfg2.feeSchedule.length, 2, 'باید بازه قبلی بسته و بازه جدید اضافه شود');
    assert.equal(cfg2.feeSchedule[0].feeBp, 1500);
    assert.equal(cfg2.feeSchedule[0].toDate, yesterdayIso);
    assert.equal(cfg2.feeSchedule[1].feeBp, 1850);
    assert.equal(cfg2.feeSchedule[1].fromDate, todayIso);
    assert.equal(cfg2.feeSchedule[1].toDate, null);

    // نرخ تاریخ‌های قبلی نباید تغییر کند
    const oldRate = Fees.resolveFeeBp('p2testplat', yesterdayIso, [cfg2], { pct: {} });
    const todayRate = Fees.resolveFeeBp('p2testplat', todayIso, [cfg2], { pct: {} });
    assert.equal(oldRate.feeBp, 1500);
    assert.equal(todayRate.feeBp, 1850);

    // تغییر مجدد در همان روز نباید بازه نامعتبر یا هم‌پوشان بسازد
    const cfg3 = accRepo.savePlatformConfig(
      { id: cfg1.id, key: 'p2testplat', label: 'پلتفرم تست ۲', feeBp: 2000, settleCycle: 'weekly' },
      { actor: 'مدیر' }
    );
    assert.equal(cfg3.feeSchedule.length, 2);
    assert.equal(cfg3.feeSchedule[0].feeBp, 1500);
    assert.equal(cfg3.feeSchedule[1].feeBp, 2000);
    assert.equal(cfg3.feeSchedule[1].fromDate, todayIso);
    assert.equal(cfg3.feeSchedule[1].toDate, null);
    assert.equal(Fees.validateFeeSchedule(cfg3.feeSchedule).ok, true);
  } finally {
    accRepo.importSnapshot(prevSnap);
  }
});
