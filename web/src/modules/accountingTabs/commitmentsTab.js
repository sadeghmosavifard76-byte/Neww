/**
 * تب «تعهدات و بدهی‌ها» (حسابداری ← پول ← تعهدات و بدهی‌ها) — Stage 6
 * - اول موبایل (۳۶۰px)، راست‌به‌چپ، بدون inline style (CSP سخت)
 * - داشبورد ۷ / ۳۰ / ۹۰ روز آینده + مقایسه با موجودی نقد و بانک و هشدار «کسری نقدینگی»
 * - فهرست یکپارچه بدون دوبارشماری (قرارداد دستی + سفارش باز تأمین‌کننده + چک پرداختنی + حقوق‌های آتی + اجاره تکرارشونده)
 * - پروفایل یکپارچه‌ی طلبکار (بدون حذف امکانات فعلی تب تأمین‌کننده‌ها)
 * - قاعده تعهدی: تعهد پیش از تحویل یا شروع خدمت سند دفتر نمی‌خورد؛ فقط پرداخت واقعی سند می‌شود.
 */
import { esc, hasPermission } from '../../core/security.js';
import { faNumber, toJalaliISO } from '../../core/jalali.js';
import { showToast } from '../../ui/feedback.js';
import { openAccountingFormDialog } from './shared.js';
import { accRepo, Money, Reports } from '../../core/accountingEngine.js';
import {
  COMMITMENT_TYPES,
  COMMITMENT_STATUSES,
  ensureCommitmentsState,
  validateScheduleTotal,
  upsertCommitment,
  recordCommitmentPaymentIdempotent,
  buildUnifiedCommitmentsFeed,
  buildCreditorProfile,
} from '../../core/commitmentsEngine.js';

let activeCreditorKey = '';

function fmt(n, masked) {
  return Money.format(n, { masked });
}

function typeLabel(key) {
  return COMMITMENT_TYPES.find((t) => t.key === key)?.label || key;
}

function openCommitmentModal(commitState, existing, actor, onDone) {
  const c = existing || {};
  const firstDue = c.schedule?.[0]?.dueDate || toJalaliISO();
  openAccountingFormDialog({
    title: existing ? `ویرایش تعهد — ${c.title}` : 'ثبت تعهد / قرارداد جدید',
    bodyHtml: `
      <p class="small muted">یادداشت حسابداری: ثبت تعهد یا قرارداد پیش از تحویل یا شروع خدمت سند دفتر نمی‌خورد؛ تنها پرداخت واقعی در حساب‌ها سند می‌شود.</p>
      <div class="form-grid">
        <label class="field"><span>عنوان تعهد یا قرارداد *</span><input id="cm-title" type="text" value="${esc(c.title || '')}" /></label>
        <label class="field"><span>نام طلبکار / طرف حساب *</span><input id="cm-party" type="text" value="${esc(c.counterparty || '')}" /></label>
        <label class="field"><span>نوع تعهد</span>
          <select id="cm-type">${COMMITMENT_TYPES.map((t) => `<option value="${esc(t.key)}" ${c.type === t.key ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
        </label>
        <label class="field"><span>تاریخ معامله (YYYY/MM/DD)</span><input id="cm-date" type="text" value="${esc(c.dealDate || toJalaliISO())}" / data-jalali-date></label>
        <label class="field"><span>مبلغ کل (تومان) *</span><input id="cm-total" type="text" inputmode="numeric" data-numeric="int" data-min="1" value="${esc(c.totalAmount || '')}" /></label>
        <label class="field"><span>سررسید پرداخت (یا قسط اول)</span><input id="cm-due" type="text" value="${esc(firstDue)}" / data-jalali-date></label>
        <label class="field"><span>وضعیت</span>
          <select id="cm-status">${Object.entries(COMMITMENT_STATUSES).map(([k, lbl]) => `<option value="${esc(k)}" ${c.status === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}</select>
        </label>
        <label class="field"><span>نام/شناسه فایل قرارداد (اختیاری)</span><input id="cm-att" type="text" value="${esc(c.attachmentName || '')}" /></label>
        <label class="field"><span>اجاره ماهانه تکرارشونده؟</span>
          <select id="cm-rec">
            <option value="0" ${!c.recurringMonthly ? 'selected' : ''}>خیر</option>
            <option value="1" ${c.recurringMonthly ? 'selected' : ''}>بله (پیش‌بینی خودکار ماه بعد)</option>
          </select>
        </label>
        <label class="field"><span>شرایط قرارداد</span><input id="cm-terms" type="text" value="${esc(c.terms || '')}" /></label>
        <label class="field"><span>یادداشت</span><input id="cm-note" type="text" value="${esc(c.note || '')}" /></label>
      </div>
    `,
    confirmText: 'ذخیره تعهد',
    onConfirm: (el) => {
      try {
        const totalAmount = Number(el.querySelector('#cm-total')?.value || 0);
        const dueDate = el.querySelector('#cm-due')?.value?.trim() || toJalaliISO();
        const schedule = existing?.schedule?.length
          ? existing.schedule
          : [{ dueDate, amount: totalAmount, paidAmount: 0, label: 'پرداخت کامل' }];
        const chk = validateScheduleTotal(totalAmount, schedule);
        if (!chk.ok) {
          showToast(`هشدار: جمع اقساط (${faNumber(chk.sum)}) با مبلغ کل (${faNumber(chk.total)}) برابر نیست.`, 'warn');
        }
        const res = upsertCommitment(commitState, {
          id: existing?.id,
          title: el.querySelector('#cm-title')?.value,
          counterparty: el.querySelector('#cm-party')?.value,
          type: el.querySelector('#cm-type')?.value,
          dealDate: el.querySelector('#cm-date')?.value,
          totalAmount,
          dueDate,
          status: el.querySelector('#cm-status')?.value,
          attachmentName: el.querySelector('#cm-att')?.value,
          recurringMonthly: el.querySelector('#cm-rec')?.value === '1',
          recurringDay: Number(dueDate.split('/')[2]) || 1,
          terms: el.querySelector('#cm-terms')?.value,
          note: el.querySelector('#cm-note')?.value,
          schedule,
        }, actor);
        accRepo.mutateWithAudit(
          (draft) => ({ ...draft, commitments: res.state }),
          { actor, entity: 'commitment', entityId: res.record.id, action: existing ? 'update' : 'create', before: res.before, after: res.record }
        );
        showToast('تعهد ذخیره شد.', 'ok');
        onDone?.();
        return true;
      } catch (err) {
        showToast(err?.message || 'خطا در ذخیره تعهد.', 'bad');
        return false;
      }
    },
  });
}

function openPayCommitmentModal(item, accData, actor, onDone) {
  const rem = Math.max(0, (Number(item.totalAmount) || 0) - (Number(item.paidAmount) || 0));
  const accounts = (accData.accounts || []).filter((a) => a && !a.deletedAt);
  const accOpts = accounts.length
    ? accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label || a.name || a.id)}</option>`).join('')
    : '<option value="main_bank">حساب اصلی / صندوق</option>';

  openAccountingFormDialog({
    title: `ثبت پرداخت — ${item.title}`,
    bodyHtml: `
      <div class="form-grid">
        <label class="field"><span>مبلغ پرداخت (مانده: ${faNumber(rem)} تومان)</span><input id="cp-amt" type="text" inputmode="numeric" data-numeric="int" data-min="1" data-max="${rem}" value="${rem}" /></label>
        <label class="field"><span>حساب پرداخت</span><select id="cp-acc">${accOpts}</select></label>
        <label class="field"><span>تاریخ پرداخت (YYYY/MM/DD)</span><input id="cp-date" type="text" value="${esc(toJalaliISO())}" / data-jalali-date></label>
        <label class="field"><span>یادداشت</span><input id="cp-note" type="text" value="" /></label>
      </div>
    `,
    confirmText: 'ثبت پرداخت',
    onConfirm: (el) => {
      try {
        let afterItem = null;
        accRepo.mutateWithAudit(
          (draft) => {
            const res = recordCommitmentPaymentIdempotent(draft, item.id, {
              amount: el.querySelector('#cp-amt')?.value,
              accountId: el.querySelector('#cp-acc')?.value,
              date: el.querySelector('#cp-date')?.value,
              note: el.querySelector('#cp-note')?.value,
              actor,
            });
            afterItem = res.item;
            return res.accData;
          },
          { actor, entity: 'commitment_payment', entityId: item.id, action: 'pay', before: { paidAmount: item.paidAmount, status: item.status }, after: { paidAmount: afterItem?.paidAmount, status: afterItem?.status } }
        );
        showToast('پرداخت با موفقیت ثبت شد.', 'ok');
        onDone?.();
        return true;
      } catch (err) {
        showToast(err?.message || 'خطا در ثبت پرداخت.', 'bad');
        return false;
      }
    },
  });
}

export function renderCommitmentsTab(container, shared) {
  const { accData, role, actor, masked, supplierLedgers = [], accountBalances = null } = shared;
  const canView = hasPermission(role, 'commitments.view');
  const canManage = hasPermission(role, 'commitments.manage');
  const canPay = hasPermission(role, 'commitments.pay');

  if (!canView) {
    container.innerHTML = '<div class="panel"><p class="muted">دسترسی به بخش تعهدات و بدهی‌ها فقط برای مدیر کل و حسابدار مجاز است.</p></div>';
    return;
  }

  const todayIso = toJalaliISO();
  const cState = ensureCommitmentsState(accData);
  const feed = buildUnifiedCommitmentsFeed({
    accData,
    supplierLedgers,
    todayJalali: todayIso,
    accountBalances: accountBalances || (Reports.computeAccountBalances ? Reports.computeAccountBalances(accData) : 0),
  });
  const rerender = () => renderCommitmentsTab(container, { ...shared, accData: accRepo.getData() });

  // اگر پروفایل یک طلبکار باز است، نمایش یکپارچه
  if (activeCreditorKey) {
    const prof = buildCreditorProfile(activeCreditorKey, { accData, supplierLedgers, feed, todayJalali: todayIso });
    container.innerHTML = `
      <div class="acc-section">
        <div class="btn-row mb-2">
          <button type="button" class="btn btn-sm btn-soft" id="cm-back-list">← بازگشت به فهرست تعهدات</button>
          ${canManage ? '<button type="button" class="btn btn-sm btn-gold" id="cm-new-for-creditor">＋ معامله جدید</button>' : ''}
        </div>
        <div class="panel">
          <h3>${esc(prof.name)} ${prof.isSupplier ? '<span class="pill pill-info">تأمین‌کننده</span>' : ''}</h3>
          <div class="kpi-grid mt-2">
            <div class="kpi-card"><div class="kpi-label">کل معاملات</div><div class="kpi-value">${esc(fmt(prof.totalDeals, masked))}</div></div>
            <div class="kpi-card"><div class="kpi-label">پرداخت‌شده</div><div class="kpi-value">${esc(fmt(prof.totalPaid, masked))}</div></div>
            <div class="kpi-card"><div class="kpi-label">مانده بدهی</div><div class="kpi-value">${esc(fmt(prof.totalRemaining, masked))}</div></div>
            <div class="kpi-card"><div class="kpi-label">سررسید بعدی</div><div class="kpi-value">${esc(prof.nextDue || '—')}</div></div>
          </div>
        </div>
        <h4 class="mt-2">تعهدات و معاملات (${faNumber(prof.unifiedRows.length)})</h4>
        ${prof.unifiedRows.map((r) => `
          <div class="order-card compact-row">
            <div class="order-card-top">
              <div><strong>${esc(r.title)}</strong><div class="small muted">${esc(typeLabel(r.type))} · سررسید ${esc(r.dueDate)}</div></div>
              <span class="pill pill-${esc(r.tone)}">${esc(r.urgencyLabel)}</span>
            </div>
            <div class="small mt-2">مانده: <strong>${esc(fmt(r.remaining, masked))}</strong></div>
          </div>`).join('') || '<p class="muted small">مورد بازی وجود ندارد.</p>'}
        <h4 class="mt-2">خط زمانی پرداخت‌ها (${faNumber(prof.paymentTimeline.length)})</h4>
        ${prof.paymentTimeline.map((p) => `
          <div class="order-card compact-row">
            <div class="small"><strong>${esc(p.title)}</strong> · ${esc(fmt(p.amount, masked))} · ${esc(p.date)} · ${esc(p.by || '')}</div>
          </div>`).join('') || '<p class="muted small">پرداخت ثبت‌شده‌ای وجود ندارد.</p>'}
      </div>
    `;
    container.querySelector('#cm-back-list')?.addEventListener('click', () => {
      activeCreditorKey = '';
      rerender();
    });
    container.querySelector('#cm-new-for-creditor')?.addEventListener('click', () => {
      openCommitmentModal(cState, { counterparty: prof.name, type: prof.isSupplier ? 'supplier_purchase' : 'other' }, actor, rerender);
    });
    return;
  }

  const rowsHtml = feed.rows.length
    ? feed.rows
        .map((r) => {
          const itemObj = r.commitmentId ? cState.items.find((x) => x.id === r.commitmentId) : null;
          return `
          <div class="order-card">
            <div class="order-card-top">
              <div class="min-w-0">
                <strong>${esc(r.title)}</strong>
                <div class="small muted">${esc(r.counterparty)} · ${esc(typeLabel(r.type))} · سررسید ${esc(r.dueDate)}</div>
              </div>
              <span class="pill pill-${esc(r.tone)}">${esc(r.urgencyLabel)}</span>
            </div>
            <div class="order-card-top mt-2">
              <strong class="mono">${esc(fmt(r.remaining, masked))}</strong>
              <div class="btn-row">
                <button type="button" class="btn btn-sm btn-soft" data-cm-prof="${esc(r.counterpartyKey)}">پروفایل طلبکار</button>
                ${itemObj && canManage ? `<button type="button" class="btn btn-sm btn-soft" data-cm-edit="${esc(itemObj.id)}">ویرایش</button>` : ''}
                ${itemObj && canPay ? `<button type="button" class="btn btn-sm btn-gold" data-cm-pay="${esc(itemObj.id)}">ثبت پرداخت</button>` : ''}
              </div>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="muted small">🎉 هیچ تعهد، چک پرداختنی یا بدهی بازی ثبت نشده است.</p>';

  container.innerHTML = `
    <div class="acc-section">
      <div class="panel">
        <p class="small muted">دفتر یکپارچه تعهدات بدون دوبارشماری: سفارش‌های باز تأمین‌کننده‌ها، چک‌های پرداختنی، حقوق‌های آتی، اجاره‌ها و قراردادها. پیش از تحویل یا شروع خدمت سند دفتر نمی‌خورد.</p>
      </div>
      ${
        feed.hasDeficit
          ? `<div class="panel alert-warn mt-2"><p class="small">⚠️ هشدار کسری نقدینگی: در ۳۰ روز آینده <strong>${esc(fmt(feed.deficit30, masked))}</strong> کمتر از تعهدات موجود نقدینگی دارید.</p></div>`
          : ''
      }
      <div class="kpi-grid mt-2">
        <div class="kpi-card"><div class="kpi-label">سررسید ۷ روز آینده</div><div class="kpi-value">${esc(fmt(feed.due7, masked))}</div></div>
        <div class="kpi-card"><div class="kpi-label">سررسید ۳۰ روز آینده</div><div class="kpi-value">${esc(fmt(feed.due30, masked))}</div></div>
        <div class="kpi-card"><div class="kpi-label">سررسید ۹۰ روز آینده</div><div class="kpi-value">${esc(fmt(feed.due90, masked))}</div></div>
        <div class="kpi-card"><div class="kpi-label">موجودی نقد و بانک</div><div class="kpi-value">${esc(fmt(feed.availableLiquidity, masked))}</div></div>
      </div>

      <div class="btn-row mt-2">
        ${canManage ? '<button type="button" class="btn btn-sm btn-gold" id="cm-add-btn">＋ تعهد / قرارداد جدید</button>' : ''}
        <span class="small muted">کل بدهی باقی‌مانده: <strong>${esc(fmt(feed.totalRemaining, masked))}</strong></span>
      </div>

      <div class="mt-2">${rowsHtml}</div>
    </div>
  `;

  container.querySelector('#cm-add-btn')?.addEventListener('click', () => openCommitmentModal(cState, null, actor, rerender));
  container.querySelectorAll('[data-cm-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = cState.items.find((x) => x.id === btn.dataset.cmEdit);
      if (it) openCommitmentModal(cState, it, actor, rerender);
    });
  });
  container.querySelectorAll('[data-cm-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = cState.items.find((x) => x.id === btn.dataset.cmPay);
      if (it) openPayCommitmentModal(it, accRepo.getData(), actor, rerender);
    });
  });
  container.querySelectorAll('[data-cm-prof]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCreditorKey = btn.dataset.cmProf || '';
      rerender();
    });
  });
}
