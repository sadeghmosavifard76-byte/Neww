/**
 * پنجره‌های مدیریت برنامه اقساط بیعانه، ثبت دریافت قسط، پیام یادآوری، تعویق و پیگیری — گام ۱۰
 */

import { esc } from '../core/security.js';
import { faNumber, formatCodeFa, formatToman, toJalaliISO } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { attachJalaliPickers, attachTomanFormatter } from '../ui/jalaliPicker.js';
import { calculateOrderPaymentStatus } from '../core/paymentStatus.js';
import {
  accRepo,
  Money,
} from '../core/accountingEngine.js';
import {
  Reminders,
  buildInstallmentSchedule,
  buildReminderWhatsAppMessage,
  addJalaliDays,
} from '../core/reminders.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { saveReceiptPhoto } from '../services/photoStore.js';
import { crmRepo, toCanonicalPhone } from '../core/crmEngine.js';

/**
 * پنجره ثبت دریافت قسط (کامل یا جزئی) + رسید بانکی
 */
export function openInstallmentPaymentModal({
  order,
  orderFin,
  installment,
  accData,
  actor = 'کاربر',
  onPaid = null,
} = {}) {
  if (!order || !installment) return;
  const totalAmt = Math.max(0, Math.round(Number(installment.amount || 0)));
  const alreadyPaid = Math.max(0, Math.round(Number(installment.paidAmount ?? (installment.status === 'paid' ? totalAmt : 0))));
  const remInst = Math.max(0, totalAmt - alreadyPaid);
  const accounts = (accData?.accounts || []).filter((a) => !a.deletedAt && a.active !== false);
  const today = toJalaliISO();
  let uploadedImgId = '';

  openDialog({
    title: `💳 ثبت دریافت قسط سفارش #${formatCodeFa(order.oc || order.code)}`,
    html: `
      <form id="inst-pay-form" class="stack gap-sm">
        <div class="panel pad-xs small">
          <div><strong>مشتری:</strong> ${esc(order.customerName)} · <strong>سررسید:</strong> ${faNumber(installment.dueDate)}</div>
          <div><strong>مبلغ قسط:</strong> ${formatToman(totalAmt)} · <strong>مانده این قسط:</strong> <strong class="bad-text">${formatToman(remInst)}</strong></div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="ip-amount">مبلغ دریافتی (امکان پرداخت جزئی) *</label>
            <input class="input ltr" id="ip-amount" data-toman-input value="${esc(String(remInst))}" required />
          </div>
          <div class="field">
            <label for="ip-date">تاریخ واریز (شمسی) *</label>
            <div class="toolbar gap-xs">
              <input class="input ltr flex-1" id="ip-date" value="${esc(today)}" required />
              <button type="button" class="btn btn-sm" data-jalali-trigger="ip-date" aria-label="تقویم">📅</button>
            </div>
          </div>
        </div>

        <div class="field">
          <label for="ip-acc">حساب مقصد (صندوق / بانک) *</label>
          <select class="select" id="ip-acc" required>
            ${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
          </select>
        </div>

        <div class="field">
          <label for="ip-receipt-file">تصویر رسید (اختیاری)</label>
          <input type="file" id="ip-receipt-file" accept="image/jpeg,image/png,image/webp" class="input" />
          <div class="small muted" id="ip-receipt-status"></div>
        </div>

        <div class="field">
          <label for="ip-note">توضیح / شماره پیگیری رسید</label>
          <input class="input" id="ip-note" placeholder="مثلاً واریز کارت‌به‌کارت قسط اول..." />
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn btn-sm" id="ip-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">✓ ثبت واریز قسط</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);

      body.querySelector('#ip-cancel')?.addEventListener('click', close);
      body.querySelector('#ip-receipt-file')?.addEventListener('change', async (ev) => {
        const f = ev.target.files?.[0];
        if (!f) return;
        try {
          const saved = await saveReceiptPhoto(f, { orderId: order.id, kind: 'installment' });
          uploadedImgId = typeof saved === 'string' ? saved : (saved?.id || '');
          const st = body.querySelector('#ip-receipt-status');
          if (st) st.textContent = '✓ تصویر رسید با موفقیت ذخیره شد.';
        } catch (err) {
          showToast(err?.message || 'خطا در ذخیره رسید', 'warn');
        }
      });

      body.querySelector('#inst-pay-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const amtParsed = Money.parseToman(body.querySelector('#ip-amount')?.value || '0');
        if (!amtParsed.ok || amtParsed.value <= 0) {
          showToast(amtParsed.error || 'مبلغ معتبر نیست.', 'bad');
          return;
        }
        try {
          const res = accRepo.recordInstallmentPayment(order.id, installment.id, {
            amount: amtParsed.value,
            accountId: body.querySelector('#ip-acc')?.value || '',
            paidAt: body.querySelector('#ip-date')?.value?.trim() || today,
            receiptImageId: uploadedImgId,
            note: body.querySelector('#ip-note')?.value?.trim() || '',
            order,
            actor,
          });
          showToast(`دریافت ${formatToman(amtParsed.value)} قسط ثبت و به صندوق/بانک افزوده شد.`, 'ok');
          close();
          onPaid?.(res);
        } catch (err) {
          showToast(err?.message || 'خطا در ثبت دریافت قسط', 'bad');
        }
      });
    },
  });
}

/**
 * پنجره تعریف و مدیریت برنامه اقساط روی سفارش بیعانه‌دار
 */
export function openInstallmentPlanModal({
  order,
  orderFin,
  om,
  accData,
  actor = 'کاربر',
  onSaved = null,
} = {}) {
  if (!order) return;
  const freshAcc = accData || accRepo.getData();
  const fin = freshAcc.orderFin?.[order.id] || orderFin || {};
  const payStatus = calculateOrderPaymentStatus(order, om || {}, fin, {
    platformConfigs: freshAcc.platformConfigs,
    settings: freshAcc.settings,
  });

  const today = toJalaliISO();
  let rows = Array.isArray(fin.installments) && fin.installments.length
    ? fin.installments.map((it) => ({ ...it }))
    : [];

  openDialog({
    title: `📅 برنامه اقساط سفارش #${formatCodeFa(order.oc || order.code)} (${esc(order.customerName)})`,
    wide: true,
    html: '<div id="iplan-root" class="stack gap-sm"></div>',
    onMount(body, close) {
      const root = body.querySelector('#iplan-root');
      if (!root) return;

      const render = () => {
        const curFin = accRepo.getData().orderFin?.[order.id] || fin;
        const curPay = calculateOrderPaymentStatus(order, om || {}, curFin, {
          platformConfigs: freshAcc.platformConfigs,
          settings: freshAcc.settings,
        });
        const unallocatedRemaining = Math.max(0, curPay.payable - curPay.deposit);
        const totalScheduled = rows.reduce((s, r) => s + Math.round(Number(r.amount || 0)), 0);

        root.innerHTML = `
          <div class="panel pad-xs toolbar justify-between small">
            <span>قابل پرداخت کل: <strong>${formatToman(curPay.payable)}</strong></span>
            <span>بیعانه اولیه: <strong>${formatToman(curPay.deposit)}</strong></span>
            <span>پرداخت‌شده تاکنون: <strong class="ok-text">${formatToman(curPay.paid)}</strong></span>
            <span>مانده مشتری: <strong class="bad-text">${formatToman(curPay.remaining)}</strong></span>
          </div>

          <form id="iplan-gen-form" class="panel pad-xs stack gap-xs">
            <strong class="small">⚡ ساخت سریع برنامه اقساط مساوی</strong>
            <div class="form-grid-4">
              <div class="field">
                <label for="ipg-count">تعداد قسط</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="ipg-count" data-min="1" data-max="24" value="${Math.max(2, rows.length || 2)}" />
              </div>
              <div class="field">
                <label for="ipg-unit">فاصله زمانی</label>
                <select class="select" id="ipg-unit">
                  <option value="days">هر X روز</option>
                  <option value="months" selected>هر X ماه</option>
                </select>
              </div>
              <div class="field">
                <label for="ipg-step">بازه (روز یا ماه)</label>
                <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="ipg-step" data-min="1" data-max="365" value="1" />
              </div>
              <div class="field">
                <label for="ipg-start">شروع اولین قسط</label>
                <div class="toolbar gap-xs">
                  <input class="input ltr flex-1" id="ipg-start" value="${esc(addJalaliDays(today, 30))}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="ipg-start" aria-label="تقویم شروع">📅</button>
                </div>
              </div>
            </div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-gold btn-sm">⚡ تولید اقساط برای مانده (${formatToman(unallocatedRemaining)})</button>
            </div>
          </form>

          <form id="iplan-save-form" class="panel pad-xs stack gap-xs">
            <div class="toolbar justify-between">
              <strong class="small">ردیف‌های اقساط (${faNumber(rows.length)} · جمع: ${formatToman(totalScheduled)})</strong>
              <button type="button" class="btn btn-sm" id="iplan-add-row">＋ افزودن قسط دستی</button>
            </div>
            <div class="stack gap-xs" id="iplan-rows">
              ${
                rows.length
                  ? rows
                      .map((r, idx) => {
                        const rowAmt = Math.max(0, Math.round(Number(r.amount || 0)));
                        const paidAmt = Math.round(Number(r.paidAmount || (r.status === 'paid' ? rowAmt : 0)));
                        const isPaid = r.status === 'paid' || (rowAmt > 0 && paidAmt >= rowAmt);
                        return `<div class="panel pad-xs toolbar justify-between gap-xs" data-ip-idx="${idx}">
                          <span class="badge">قسط ${faNumber(idx + 1)}</span>
                          <input class="input ltr w-date" data-ip-date="${idx}" value="${esc(r.dueDate || '')}" ${isPaid ? 'readonly' : ''} aria-label="سررسید قسط" />
                          <input class="input ltr w-date" data-toman-input data-ip-amt="${idx}" value="${esc(String(r.amount || 0))}" ${isPaid ? 'readonly' : ''} aria-label="مبلغ قسط" />
                          <span class="pill ${isPaid ? 'pill-ok' : paidAmt > 0 ? 'pill-info' : 'pill-warn'}">${
                            isPaid ? `✓ پرداخت (${r.paidAt || ''})` : paidAmt > 0 ? `جزئی: ${formatToman(paidAmt)}` : 'در انتظار'
                          }</span>
                          ${
                            !isPaid && r.id
                              ? `<button type="button" class="btn btn-xs btn-primary" data-ip-pay="${esc(r.id)}">💳 دریافت</button>`
                              : ''
                          }
                          ${!isPaid ? `<button type="button" class="btn btn-xs btn-danger" data-ip-del="${idx}" aria-label="حذف قسط">✕</button>` : ''}
                        </div>`;
                      })
                      .join('')
                  : '<div class="empty-state">هنوز قسطی تعریف نشده است؛ از سازنده سریع بالا استفاده کنید.</div>'
              }
            </div>
            <div class="toolbar justify-end mt-1">
              <button type="button" class="btn btn-sm" id="iplan-close">بستن</button>
              <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره برنامه اقساط</button>
            </div>
          </form>
        `;

        attachJalaliPickers(root);
        attachTomanFormatter(root);

        const syncRowsFromDom = () => {
          rows = rows.map((r, idx) => {
            const dEl = root.querySelector(`[data-ip-date="${idx}"]`);
            const aEl = root.querySelector(`[data-ip-amt="${idx}"]`);
            const parsedAmt = aEl ? Money.parseToman(aEl.value) : { ok: true, value: r.amount };
            return {
              ...r,
              dueDate: dEl ? dEl.value.trim() : r.dueDate,
              amount: parsedAmt.ok ? parsedAmt.value : r.amount,
            };
          });
        };

        root.querySelector('#iplan-close')?.addEventListener('click', close);

        root.querySelector('#iplan-gen-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            const count = Number(root.querySelector('#ipg-count')?.value || 2);
            const unit = root.querySelector('#ipg-unit')?.value || 'months';
            const step = Number(root.querySelector('#ipg-step')?.value || 1);
            const start = root.querySelector('#ipg-start')?.value?.trim() || addJalaliDays(today, 30);
            const paidExisting = rows.filter(
              (x) => x.status === 'paid' || x.status === 'partial' || Math.round(Number(x.paidAmount || 0)) > 0
            );
            const paidSum = paidExisting.reduce((s, x) => s + Math.round(Number(x.amount || 0)), 0);
            const targetRem = Math.max(0, unallocatedRemaining - paidSum);
            if (targetRem <= 0) {
              rows = [...paidExisting];
              showToast('تمامی مانده در اقساط پرداخت‌شده یا جزئی پوشش داده شده است.', 'warn');
              render();
              return;
            }
            const generated = buildInstallmentSchedule({
              payableRemaining: targetRem,
              count,
              startDate: start,
              intervalDays: unit === 'days' ? step : 30,
              intervalMonths: unit === 'months' ? step : 0,
            });
            rows = [
              ...paidExisting,
              ...generated.map((g, i) => ({ ...g, id: `inst_${paidExisting.length + i + 1}` })),
            ];
            render();
          } catch (err) {
            showToast(err?.message || 'خطا در تولید برنامه اقساط', 'bad');
          }
        });

        root.querySelector('#iplan-add-row')?.addEventListener('click', () => {
          syncRowsFromDom();
          rows.push({
            id: `inst_${rows.length + 1}_${Date.now().toString(36).slice(-4)}`,
            dueDate: addJalaliDays(rows[rows.length - 1]?.dueDate || today, 30),
            amount: Math.max(0, curRemainingFallback()),
            paidAmount: 0,
            status: 'pending',
          });
          render();
        });

        function curRemainingFallback() {
          const sum = rows.reduce((s, r) => s + Math.round(Number(r.amount || 0)), 0);
          return Math.max(0, payStatus.payable - payStatus.deposit - sum);
        }

        root.querySelectorAll('[data-ip-del]').forEach((btn) => {
          btn.addEventListener('click', () => {
            syncRowsFromDom();
            const idx = Number(btn.dataset.ipDel);
            rows.splice(idx, 1);
            render();
          });
        });

        root.querySelectorAll('[data-ip-pay]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const instId = btn.dataset.ipPay;
            const inst = (accRepo.getData().orderFin?.[order.id]?.installments || rows).find((x) => x.id === instId);
            if (!inst) return;
            openInstallmentPaymentModal({
              order,
              orderFin: accRepo.getData().orderFin?.[order.id] || curFin,
              installment: inst,
              accData: accRepo.getData(),
              actor,
              onPaid: () => {
                rows = (accRepo.getData().orderFin?.[order.id]?.installments || []).map((x) => ({ ...x }));
                onSaved?.();
                openInstallmentPlanModal({ order, orderFin: accRepo.getData().orderFin?.[order.id], om, accData: accRepo.getData(), actor, onSaved });
              },
            });
          });
        });

        root.querySelector('#iplan-save-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          syncRowsFromDom();
          try {
            accRepo.saveOrderInstallments(order.id, order.date, rows, { order, om, actor });
            showToast('برنامه اقساط سفارش با موفقیت ذخیره شد.', 'ok');
            close();
            onSaved?.();
          } catch (err) {
            showToast(err?.message || 'خطا در ذخیره اقساط', 'bad');
          }
        });
      };

      render();
    },
  });
}

/**
 * پنجره به تعویق انداختن یادآور (۱ روز / ۳ روز / ۷ روز / تاریخ دلخواه شمسی)
 */
export function openReminderSnoozeModal({ rem, actor = 'کاربر', onSnoozed = null } = {}) {
  if (!rem) return;
  const today = toJalaliISO();
  openDialog({
    title: '⏳ به تعویق انداختن یادآور',
    html: `
      <form id="rem-snooze-form" class="stack gap-sm">
        <p class="small"><strong>${esc(rem.title)}</strong></p>
        <div class="toolbar gap-xs">
          <button type="button" class="btn btn-sm" data-snz-days="1">فردا (+۱ روز)</button>
          <button type="button" class="btn btn-sm" data-snz-days="3">+۳ روز</button>
          <button type="button" class="btn btn-sm" data-snz-days="7">+۱ هفته</button>
        </div>
        <div class="field">
          <label for="snz-date">یا انتخاب تاریخ دلخواه (شمسی)</label>
          <div class="toolbar gap-xs">
            <input class="input ltr flex-1" id="snz-date" value="${esc(addJalaliDays(today, 3))}" required />
            <button type="button" class="btn btn-sm" data-jalali-trigger="snz-date" aria-label="تقویم تعویق">📅</button>
          </div>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-sm" id="snz-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">⏳ ثبت تعویق</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      body.querySelector('#snz-cancel')?.addEventListener('click', close);
      body.querySelectorAll('[data-snz-days]').forEach((btn) => {
        btn.addEventListener('click', () => {
          try {
            const days = Number(btn.dataset.snzDays || 1);
            accRepo.snoozeReminder(rem, days, { todayIso: today, actor });
            showToast(`یادآور برای ${faNumber(days)} روز به تعویق افتاد.`, 'ok');
            close();
            onSnoozed?.();
          } catch (err) {
            showToast(err?.message || 'خطا در تعویق یادآور', 'bad');
          }
        });
      });
      body.querySelector('#rem-snooze-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        try {
          const dt = body.querySelector('#snz-date')?.value?.trim() || '';
          accRepo.snoozeReminder(rem, dt, { todayIso: today, actor });
          showToast(`یادآور تا تاریخ ${faNumber(dt)} به تعویق افتاد.`, 'ok');
          close();
          onSnoozed?.();
        } catch (err) {
          showToast(err?.message || 'تاریخ تعویق معتبر نیست.', 'bad');
        }
      });
    },
  });
}

/**
 * پنجره ثبت پیگیری یادآور (یادداشت + نتیجه تماس + تاریخ بعدی اختیاری + ثبت خودکار در پروفایل مشتری CRM)
 */
export function openReminderFollowUpModal({ rem, actor = 'کاربر', store = null, onSaved = null } = {}) {
  if (!rem) return;
  const today = toJalaliISO();
  openDialog({
    title: '📝 ثبت پیگیری و نتیجه تماس',
    html: `
      <form id="rem-fup-form" class="stack gap-sm">
        <div class="panel pad-xs small">
          <strong>${esc(rem.title)}</strong>
          ${rem.customerName ? `<div>مشتری: ${esc(rem.customerName)} · تلفن: <span class="ltr mono">${esc(rem.customerPhone || '—')}</span></div>` : ''}
        </div>
        <div class="field">
          <label for="rf-result">نتیجه تماس / پیگیری</label>
          <select class="select" id="rf-result">
            <option value="قول واریز داد">قول واریز داد</option>
            <option value="پاسخ نداد">پاسخ نداد</option>
            <option value="پیام یادآوری ارسال شد">پیام یادآوری ارسال شد</option>
            <option value="نیاز به پیگیری مجدد">نیاز به پیگیری مجدد</option>
          </select>
        </div>
        <div class="field">
          <label for="rf-note">یادداشت پیگیری *</label>
          <textarea class="textarea" id="rf-note" rows="3" required placeholder="خلاصه صحبت یا زمان تعهد پرداخت مشتری..."></textarea>
        </div>
        <div class="field">
          <label for="rf-next">تاریخ یادآوری بعدی (اختیاری)</label>
          <div class="toolbar gap-xs">
            <input class="input ltr flex-1" id="rf-next" placeholder="مثلاً ${esc(addJalaliDays(today, 2))}" />
            <button type="button" class="btn btn-sm" data-jalali-trigger="rf-next" aria-label="تقویم بعدی">📅</button>
          </div>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-sm" id="rf-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">💾 ثبت پیگیری</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      body.querySelector('#rf-cancel')?.addEventListener('click', close);
      body.querySelector('#rem-fup-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const result = body.querySelector('#rf-result')?.value || 'پیگیری شد';
        const note = body.querySelector('#rf-note')?.value?.trim() || '';
        const nextDate = body.querySelector('#rf-next')?.value?.trim() || '';
        try {
          accRepo.recordReminderFollowUp(rem, { note, result, nextDate, actor });
          // همگام‌سازی خودکار روی پروفایل مشتری و تاریخچه تماس‌ها (CRM)
          if (rem.customerPhone) {
            const fullText = `[پیگیری ${rem.orderCode ? `سفارش #${rem.orderCode}` : 'قسط/بیعانه'}] ${result}: ${note}`;
            try {
              crmRepo.mutate((d) => {
                const canon = toCanonicalPhone(rem.customerPhone) || rem.customerPhone;
                if (!d.cd || typeof d.cd !== 'object') d.cd = {};
                if (!d.cd[canon]) d.cd[canon] = { notes: [] };
                if (!Array.isArray(d.cd[canon].notes)) d.cd[canon].notes = [];
                d.cd[canon].notes.unshift({
                  id: `note_${Date.now().toString(36)}`,
                  date: today,
                  text: fullText,
                  by: actor,
                  at: Date.now(),
                });
                if (nextDate && !d.rem.some((x) => !x.done && x.phone === canon && x.date === nextDate && x.text === fullText)) {
                  d.rem.unshift({
                    id: `rem_${Date.now().toString(36)}`,
                    phone: canon,
                    date: nextDate,
                    text: fullText,
                    done: false,
                  });
                }
              });
            } catch {
              // crm sync best-effort
            }
            if (store?.update) {
              store.update((s) => {
                if (!Array.isArray(s.calls)) s.calls = [];
                s.calls.unshift({
                  id: `call_${Date.now().toString(36)}`,
                  date: today,
                  time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
                  direction: 'outbound',
                  customerName: rem.customerName || 'مشتری',
                  phone: rem.customerPhone,
                  topic: 'پیگیری قسط / بیعانه',
                  result,
                  summary: note,
                  operator: actor,
                  followUpDate: nextDate || '',
                  followUpDone: !nextDate,
                  createdAt: Date.now(),
                });
              }, 'ثبت پیگیری یادآور قسط در تاریخچه تماس مشتری');
            }
          }
          showToast('پیگیری ثبت و روی پروفایل مشتری نیز ذخیره شد.', 'ok');
          close();
          onSaved?.();
        } catch (err) {
          showToast(err?.message || 'خطا در ثبت پیگیری', 'bad');
        }
      });
    },
  });
}

/**
 * پنجره پیام یادآوری مودبانه با متن قابل ویرایش و ارسال از پیامک / واتساپ
 */
export function openReminderMessageModal({ rem } = {}) {
  if (!rem) return;
  const phone = rem.customerPhone || '';
  const initialMsg = buildReminderWhatsAppMessage(rem);
  openDialog({
    title: '💬 ارسال پیام یادآوری به مشتری',
    html: `
      <form id="rem-msg-form" class="stack gap-sm">
        <div class="small muted">مشتری: <strong>${esc(rem.customerName || 'مشتری')}</strong> · تلفن: <span class="ltr mono">${esc(phone || 'ثبت‌نشده')}</span></div>
        <div class="field">
          <label for="rm-text">متن پیام (قابل ویرایش)</label>
          <textarea class="textarea" id="rm-text" rows="5">${esc(initialMsg)}</textarea>
        </div>
        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="rm-copy">📋 کپی متن</button>
          <button type="button" class="btn btn-sm" id="rm-sms" ${phone ? '' : 'disabled'}>📩 باز کردن پیامک</button>
          <button type="button" class="btn btn-primary btn-sm" id="rm-wa" ${phone ? '' : 'disabled'}>🟢 ارسال در واتساپ</button>
        </div>
      </form>
    `,
    onMount(body) {
      const getText = () => body.querySelector('#rm-text')?.value || '';
      body.querySelector('#rem-msg-form')?.addEventListener('submit', (ev) => ev.preventDefault());
      body.querySelector('#rm-copy')?.addEventListener('click', async () => {
        const ok = await copyToClipboard(getText());
        showToast(ok ? 'متن پیام کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      });
      body.querySelector('#rm-sms')?.addEventListener('click', () => {
        if (!phone) return;
        const url = buildMessengerUrl('sms', phone, getText());
        const a = document.createElement('a');
        a.href = url;
        a.click();
      });
      body.querySelector('#rm-wa')?.addEventListener('click', () => {
        if (!phone) return;
        const url = buildMessengerUrl('whatsapp', phone, getText());
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.click();
      });
    },
  });
}

/**
 * افزودن یادآور دستی جدید (مالی / پیگیری مشتری)
 */
export function openNewCustomReminderModal({
  actor = 'کاربر',
  defaultPhone = '',
  defaultName = '',
  defaultOrderId = '',
  defaultOrderCode = '',
  onSaved = null,
} = {}) {
  const today = toJalaliISO();
  openDialog({
    title: '⏰ ثبت یادآور جدید',
    html: `
      <form id="new-rem-form" class="stack gap-sm">
        <div class="field">
          <label for="nr-title">عنوان یادآور *</label>
          <input class="input" id="nr-title" required placeholder="مثلاً تماس جهت تسویه مابقی کفش چرم" />
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="nr-due">تاریخ سررسید (شمسی) *</label>
            <div class="toolbar gap-xs">
              <input class="input ltr flex-1" id="nr-due" value="${esc(addJalaliDays(today, 1))}" required />
              <button type="button" class="btn btn-sm" data-jalali-trigger="nr-due" aria-label="تقویم">📅</button>
            </div>
          </div>
          <div class="field">
            <label for="nr-type">نوع یادآور</label>
            <select class="select" id="nr-type">
              <option value="follow_up">پیگیری مشتری / بیعانه</option>
              <option value="custom">یادآور دستی عمومی</option>
            </select>
          </div>
        </div>
        <div class="form-grid-2">
          <div class="field">
            <label for="nr-cname">نام مشتری (اختیاری)</label>
            <input class="input" id="nr-cname" value="${esc(defaultName)}" />
          </div>
          <div class="field">
            <label for="nr-cphone">شماره تماس (اختیاری)</label>
            <input class="input ltr" id="nr-cphone" value="${esc(defaultPhone)}" />
          </div>
        </div>
        <div class="field">
          <label for="nr-detail">توضیحات</label>
          <input class="input" id="nr-detail" placeholder="توضیح تکمیلی..." />
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-sm" id="nr-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">💾 ثبت یادآور</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      body.querySelector('#nr-cancel')?.addEventListener('click', close);
      body.querySelector('#new-rem-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        try {
          accRepo.saveReminder(
            {
              type: body.querySelector('#nr-type')?.value || 'follow_up',
              title: body.querySelector('#nr-title')?.value?.trim() || '',
              dueAt: body.querySelector('#nr-due')?.value?.trim() || '',
              detail: body.querySelector('#nr-detail')?.value?.trim() || '',
              customerName: body.querySelector('#nr-cname')?.value?.trim() || '',
              customerPhone: body.querySelector('#nr-cphone')?.value?.trim() || '',
              orderId: defaultOrderId,
              orderCode: defaultOrderCode,
              remindBeforeDays: [0, 1],
              status: 'open',
            },
            { actor }
          );
          showToast('یادآور جدید ثبت شد.', 'ok');
          close();
          onSaved?.();
        } catch (err) {
          showToast(err?.message || 'خطا در ثبت یادآور', 'bad');
        }
      });
    },
  });
}
