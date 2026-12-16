/**
 * مودال‌های تفویض کار در چت تیمی (واگذاری محدود و موقت + مشاهده رکورد پاک‌سازی‌شده + ثبت رسید/نتیجه + تأیید حسابدار)
 */

import {
  esc,
  cleanText,
  uid,
  can,
  sessionStore,
} from '../core/security.js';
import {
  DELEGATION_ALLOWED_ACTIONS,
  DELEGATION_ACTION_LABELS,
} from '../core/delegationSecurity.js';
import { faNumber, formatToman, normalizePersian, toJalaliISO } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { attachJalaliPickers, attachTomanFormatter, playNotificationChime } from '../ui/jalaliPicker.js';
import { accRepo, Money } from '../core/accountingEngine.js';
import { saveReceiptPhoto, getReceiptPhoto } from '../services/photoStore.js';

export const DELEGATION_STATUS_META = Object.freeze({
  pending_approval: { label: '⏳ در انتظار تأیید مدیر', cls: 'pill-warn' },
  active: { label: '🟢 فعال', cls: 'pill-ok' },
  revoked: { label: '🚫 لغوشده', cls: 'pill-bad' },
  expired: { label: '⌛ منقضی‌شده', cls: 'pill-muted' },
  completed: { label: '✅ تکمیل‌شده', cls: 'pill-info' },
});

export function formatDelegationRemaining(d, now = Date.now()) {
  if (!d) return '';
  if (d.status === 'revoked') return 'لغو دستی';
  if (d.status === 'completed') return 'تکمیل‌شده';
  const exp = Number(d.expiresAt || 0);
  if (!exp) return 'بدون محدودیت';
  const diff = exp - now;
  if (diff <= 0) return 'منقضی‌شده';
  const hours = Math.ceil(diff / 3_600_000);
  if (hours <= 48) return `${faNumber(hours)} ساعت مانده`;
  return `${faNumber(Math.ceil(hours / 24))} روز مانده`;
}

function getColleaguesList(state, me) {
  const users = Array.isArray(state?.users) ? state.users : [];
  const sellers = Array.isArray(state?.lists?.sellers) ? state.lists.sellers : [];
  const byNorm = new Map();
  for (const u of users) {
    const name = String(u?.name || '').trim();
    if (!name) continue;
    const norm = normalizePersian(name);
    if (norm === normalizePersian(me)) continue;
    byNorm.set(norm, {
      id: u.id || name,
      name,
      email: u.email || '',
      role: u.role || 'همکار',
    });
  }
  for (const sName of sellers) {
    const name = String(sName || '').trim();
    if (!name) continue;
    const norm = normalizePersian(name);
    if (norm === normalizePersian(me) || byNorm.has(norm)) continue;
    byNorm.set(norm, { id: name, name, email: '', role: 'فروشنده' });
  }
  return Array.from(byNorm.values());
}

/**
 * باز کردن مودال «👥 واگذار به همکار» برای یادآوری، قسط یا ارسال تأمین‌کننده
 */
export function openDelegateModal({
  store,
  refType,
  refId,
  orderId = '',
  installmentId = '',
  reminderId = '',
  supplierId = '',
  title = '',
  subtitle = '',
  dueDate = '',
  defaultActions = ['view_contact', 'record_followup'],
  onDelegated = null,
} = {}) {
  if (!store || !refType || !refId) {
    showToast('اطلاعات رکورد برای واگذاری کامل نیست.', 'bad');
    return;
  }
  const state = store.getState();
  const role = store.getRoleState?.() || {};
  const me = cleanText(state?.settings?.operatorName || 'کاربر', 60);
  const colleagues = getColleaguesList(state, me);
  if (!colleagues.length) {
    showToast('ابتدا همکاران تیم را در بخش «اعضا و دسترسی‌ها» تعریف کنید.', 'warn');
    return;
  }

  const isPrivileged = Boolean(role?.isAdmin || role?.role === 'admin' || can(role, 'acc.edit'));
  const suggestedSet = new Set(Array.isArray(defaultActions) ? defaultActions : ['view_contact', 'record_followup']);

  openDialog({
    title: '👥 واگذار به همکار (دسترسی موقت محدود)',
    bottomSheet: true,
    html: `
      <form id="del-create-form" class="stack gap-sm">
        <div class="panel pad-xs small">
          <strong>${esc(title || 'پیگیری رکورد')}</strong>
          ${subtitle ? `<div class="muted">${esc(subtitle)}</div>` : ''}
          <div class="muted">نوع رکورد: ${esc(refType)} · بدون نمایش قیمت خرید، سود و موجودی بانک</div>
        </div>

        <div class="field">
          <label for="del-assignee">انتخاب همکار مسئول *</label>
          <select class="select" id="del-assignee" required>
            ${colleagues
              .map(
                (c) =>
                  `<option value="${esc(c.id)}" data-name="${esc(c.name)}" data-email="${esc(c.email)}">${esc(c.name)} (${esc(c.role)})</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="field">
          <label for="del-title">عنوان وظیفه برای همکار *</label>
          <input class="input" id="del-title" value="${esc(title || '')}" required maxlength="140" />
        </div>

        <div class="field">
          <label>مجوزهای موقت مجاز روی این رکورد (فقط اکشن‌های انتخاب‌شده باز می‌شوند)</label>
          <div class="stack gap-xs">
            ${DELEGATION_ALLOWED_ACTIONS.map(
              (act) => `
              <label class="toolbar gap-xs small">
                <input type="checkbox" class="del-act-chk" value="${esc(act)}" ${suggestedSet.has(act) ? 'checked' : ''} />
                <span>${esc(DELEGATION_ACTION_LABELS[act] || act)}</span>
              </label>
            `
            ).join('')}
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="del-ttl">مدت اعتبار دسترسی موقت</label>
            <select class="select" id="del-ttl">
              <option value="24">۲۴ ساعت</option>
              <option value="48">۴۸ ساعت</option>
              <option value="72" selected>۷۲ ساعت (۳ روز)</option>
              <option value="168">۷ روز (۱ هفته)</option>
            </select>
          </div>
          <div class="field">
            <label for="del-due">مهلت / سررسید (شمسی)</label>
            <div class="toolbar gap-xs">
              <input class="input ltr flex-1" id="del-due" value="${esc(dueDate || toJalaliISO())}" />
              <button type="button" class="btn btn-sm" data-jalali-trigger="del-due" aria-label="تقویم">📅</button>
            </div>
          </div>
        </div>

        <div class="field">
          <label for="del-note">توضیح و دستور کار برای همکار</label>
          <textarea class="textarea" id="del-note" rows="2" placeholder="مثلاً با مشتری تماس بگیرید و تصویر رسید واریز را ثبت کنید..."></textarea>
        </div>

        ${
          !isPrivileged
            ? '<div class="pill pill-warn small">⏳ چون نقش شما مدیر/حسابدار نیست، پس از ثبت در انتظار تأیید مدیر قرار می‌گیرد.</div>'
            : ''
        }

        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="del-cancel-btn">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">📨 ارسال کارت کار به چت همکار</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      body.querySelector('#del-cancel-btn')?.addEventListener('click', close);

      let submitting = false;
      body.querySelector('#del-create-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (submitting) return;
        const sel = body.querySelector('#del-assignee');
        const opt = sel?.selectedOptions?.[0];
        const assigneeId = cleanText(sel?.value, 80);
        const assigneeName = cleanText(opt?.dataset?.name || assigneeId, 80);
        const assigneeEmail = cleanText(opt?.dataset?.email || '', 120);
        const actions = Array.from(body.querySelectorAll('.del-act-chk:checked')).map((c) => c.value);
        if (!actions.length) {
          showToast('حداقل یک مجوز موقت باید انتخاب شود.', 'bad');
          return;
        }
        const taskTitle = cleanText(body.querySelector('#del-title')?.value, 140);
        const note = cleanText(body.querySelector('#del-note')?.value, 280);
        const dueVal = cleanText(body.querySelector('#del-due')?.value, 20);
        const ttlHours = Number(body.querySelector('#del-ttl')?.value || 72) || 72;

        submitting = true;
        try {
          const taskId = uid('tsk');
          const delegation = accRepo.createDelegationProposal(
            {
              taskId,
              title: taskTitle,
              note,
              dueDate: dueVal,
              assigneeId,
              assigneeName,
              assigneeEmail,
              orderId,
              installmentId,
              reminderId,
              supplierId,
              ttlHours,
              scope: {
                refType,
                refId,
                actions,
              },
            },
            { roleState: role, actor: me }
          );

          store.update((s) => {
            if (!s.teamChat || typeof s.teamChat !== 'object') s.teamChat = { channels: [], messages: [], dms: [], tasks: [] };
            if (!Array.isArray(s.teamChat.tasks)) s.teamChat.tasks = [];
            if (!Array.isArray(s.teamChat.dms)) s.teamChat.dms = [];

            s.teamChat.tasks.unshift({
              id: taskId,
              delegationId: delegation.id,
              title: taskTitle,
              scope: 'daily',
              assignee: assigneeName,
              kind: 'assigned',
              assignedBy: me,
              dueDate: dueVal,
              note,
              done: false,
              createdAt: Date.now(),
            });

            const actionText = (Array.isArray(actions) ? actions : []).map((a) => DELEGATION_ACTION_LABELS[a] || a).join('، ');
            s.teamChat.dms.push({
              id: uid('dm'),
              peer: assigneeName,
              sender: me,
              body: `📋 کار واگذارشده: ${taskTitle}${note ? `\n${note}` : ''}`,
              card: {
                type: 'delegation',
                delegationId: delegation.id,
                taskId,
                title: taskTitle,
                refType,
                refId,
                dueDate: dueVal,
                expiresAt: delegation.expiresAt,
                status: delegation.status,
                actions,
                actionText,
              },
              createdAt: Date.now(),
            });
          }, `واگذاری کار «${taskTitle}» به ${assigneeName}`);

          if (state?.settings?.alerts?.sound !== false) playNotificationChime('chat');
          showToast(
            delegation.status === 'active'
              ? `کارت کار موقت برای «${assigneeName}» در چت تیمی ارسال شد.`
              : `درخواست واگذاری برای «${assigneeName}» ثبت شد و پس از تأیید مدیر فعال می‌شود.`,
            'ok'
          );
          close();
          onDelegated?.(delegation);
        } catch (err) {
          submitting = false;
          showToast(err?.message || 'خطا در واگذاری کار', 'bad');
        }
      });
    },
  });
}

/**
 * پنجره ثبت نتیجه پیگیری یا رسید پرداخت توسط همکار روی کار واگذارشده
 */
export function openDelegatedSubmitResultModal({
  delegation,
  store,
  onSubmitted = null,
} = {}) {
  if (!delegation || !store) return;
  const state = store.getState();
  const role = store.getRoleState?.() || {};
  const actorUser = sessionStore.getUser?.() || null;
  const me = cleanText(state?.settings?.operatorName || actorUser?.name || 'همکار', 60);
  const scopeActs = Array.isArray(delegation.scope?.actions) ? delegation.scope.actions : [];
  const allowReceipt = scopeActs.includes('record_payment_receipt');
  const isSupplier = delegation.scope?.refType === 'supplier_dispatch' && scopeActs.includes('confirm_supplier_dispatch');
  const today = toJalaliISO();
  let uploadedImgId = '';

  openDialog({
    title: '📝 ثبت نتیجه / رسید کار واگذارشده',
    bottomSheet: true,
    html: `
      <form id="del-sub-form" class="stack gap-sm">
        <div class="panel pad-xs small">
          <strong>${esc(delegation.title || 'کار واگذارشده')}</strong>
          <div class="muted">ثبت شما به صورت موقت ذخیره می‌شود و پس از تأیید حسابدار در اسناد مالی اعمال خواهد شد.</div>
        </div>

        <div class="field">
          <label for="ds-type">نوع نتیجه</label>
          <select class="select" id="ds-type">
            ${allowReceipt ? '<option value="payment_receipt">💳 ثبت رسید واریز / پرداخت مشتری</option>' : ''}
            <option value="followup">📞 ثبت نتیجه تماس و پیگیری</option>
            ${isSupplier ? '<option value="supplier_dispatch">🚚 تأیید ارسال/تحویل تأمین‌کننده</option>' : ''}
          </select>
        </div>

        <div id="ds-receipt-box" class="stack gap-xs" ${allowReceipt ? '' : 'hidden'}>
          <div class="form-grid-2">
            <div class="field">
              <label for="ds-amt">مبلغ واریزی (تومان)</label>
              <input class="input ltr" id="ds-amt" data-toman-input placeholder="مثلاً 1500000" />
            </div>
            <div class="field">
              <label for="ds-paid-at">تاریخ واریز (شمسی)</label>
              <div class="toolbar gap-xs">
                <input class="input ltr flex-1" id="ds-paid-at" value="${esc(today)}" />
                <button type="button" class="btn btn-sm" data-jalali-trigger="ds-paid-at" aria-label="تقویم">📅</button>
              </div>
            </div>
          </div>
          <div class="field">
            <label for="ds-receipt-text">کد پیگیری / ۴ رقم کارت / توضیح رسید</label>
            <input class="input" id="ds-receipt-text" placeholder="شماره ارجاع یا کارت..." />
          </div>
        </div>

        <div class="field">
          <label for="ds-file">تصویر رسید یا مدرک (اختیاری)</label>
          <input type="file" id="ds-file" accept="image/jpeg,image/png,image/webp" class="input" />
          <div class="small muted" id="ds-file-st"></div>
        </div>

        <div class="field">
          <label for="ds-next-date">تاریخ پیگیری بعدی (در صورت نیاز به تعویق)</label>
          <div class="toolbar gap-xs">
            <input class="input ltr flex-1" id="ds-next-date" placeholder="اختیاری · مثال: ${esc(today)}" />
            <button type="button" class="btn btn-sm" data-jalali-trigger="ds-next-date" aria-label="تقویم">📅</button>
          </div>
        </div>

        <div class="field">
          <label for="ds-note">شرح نتیجه و توضیحات *</label>
          <textarea class="textarea" id="ds-note" rows="3" placeholder="نتیجه تماس یا جزئیات پرداخت را بنویسید..."></textarea>
        </div>

        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="ds-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary btn-sm">⏳ ارسال برای تأیید حسابدار</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);

      const typeSel = body.querySelector('#ds-type');
      const rBox = body.querySelector('#ds-receipt-box');
      const syncBox = () => {
        if (rBox && typeSel) rBox.hidden = typeSel.value !== 'payment_receipt';
      };
      syncBox();
      typeSel?.addEventListener('change', syncBox);

      body.querySelector('#ds-cancel')?.addEventListener('click', close);

      body.querySelector('#ds-file')?.addEventListener('change', async (ev) => {
        const f = ev.target.files?.[0];
        if (!f) return;
        try {
          uploadedImgId = await saveReceiptPhoto(f, {
            orderId: delegation.orderId || delegation.scope?.refId || '',
            kind: 'delegated_submission',
          });
          const st = body.querySelector('#ds-file-st');
          if (st) st.textContent = '✓ تصویر رسید ضمیمه شد.';
        } catch (err) {
          showToast(err?.message || 'خطا در ذخیره تصویر رسید', 'warn');
        }
      });

      body.querySelector('#del-sub-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const rType = typeSel?.value || 'followup';
        let amountVal = 0;
        if (rType === 'payment_receipt') {
          const rawAmt = body.querySelector('#ds-amt')?.value || '';
          if (rawAmt.trim()) {
            const p = Money.parseToman(rawAmt);
            if (!p.ok) {
              showToast(p.error || 'مبلغ نامعتبر است.', 'bad');
              return;
            }
            amountVal = p.value;
          }
        }
        try {
          const updated = accRepo.submitDelegatedResult(
            delegation.id,
            {
              resultType: rType,
              amount: amountVal,
              paidAt: body.querySelector('#ds-paid-at')?.value?.trim() || today,
              receiptImageId: uploadedImgId,
              receiptText: body.querySelector('#ds-receipt-text')?.value?.trim() || '',
              nextDate: body.querySelector('#ds-next-date')?.value?.trim() || '',
              note: body.querySelector('#ds-note')?.value?.trim() || '',
            },
            { roleState: role, actorUser, actor: me }
          );

          store.update((s) => {
            if (!Array.isArray(s.teamChat?.dms)) return;
            const peer = delegation.grantedBy || delegation.assigneeName || me;
            const msgParts = [
              `⏳ نتیجه کار «${delegation.title || delegation.scope?.refId}» برای تأیید حسابدار ارسال شد:`,
              amountVal > 0 ? `مبلغ رسید: ${formatToman(amountVal)}` : '',
              updated.pendingSubmission?.note ? `توضیح: ${updated.pendingSubmission.note}` : '',
            ].filter(Boolean);
            s.teamChat.dms.push({
              id: uid('dm'),
              peer,
              sender: me,
              body: msgParts.join('\n'),
              card: {
                type: 'delegation_submission',
                delegationId: delegation.id,
                title: delegation.title,
                amount: amountVal,
              },
              createdAt: Date.now(),
            });
          });

          showToast('نتیجه با موفقیت ثبت شد و در صف تأیید حسابدار قرار گرفت.', 'ok');
          close();
          onSubmitted?.(updated);
        } catch (err) {
          showToast(err?.message || 'خطا در ثبت نتیجه واگذاری', 'bad');
        }
      });
    },
  });
}

/**
 * مشاهده امن رکورد متصل به واگذاری (فقط فیلدهای مجاز و پاک‌سازی‌شده)
 */
export function openDelegatedRecordViewerModal({
  delegation,
  store,
  onUpdated = null,
} = {}) {
  if (!delegation || !store) return;
  const state = store.getState();
  const role = store.getRoleState?.() || {};
  const actorUser = sessionStore.getUser?.() || null;

  let res;
  try {
    res = accRepo.getScopedRecordForDelegation(delegation.id, {
      roleState: role,
      actorUser,
      orders: state.orders || [],
    });
  } catch (err) {
    showToast(err?.message || 'دسترسی به این رکورد مجاز نیست.', 'bad');
    return;
  }

  const { delegation: freshDel, record } = res;
  const refType = freshDel.scope?.refType || '';
  const scopeActs = Array.isArray(freshDel.scope?.actions) ? freshDel.scope.actions : [];
  const canSubmit = scopeActs.includes('record_followup') || scopeActs.includes('record_payment_receipt') || scopeActs.includes('confirm_supplier_dispatch');
  const stMeta = DELEGATION_STATUS_META[freshDel.status] || { label: freshDel.status, cls: 'pill-muted' };

  const detailsHtml = Object.entries(record || {})
    .filter(([k, v]) => !['followUps', 'id', 'refType', 'refId', 'orderId', 'installmentId'].includes(k) && v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => {
      const labelMap = {
        title: 'عنوان',
        customerName: 'مشتری',
        customerPhone: 'شماره تماس',
        phone: 'شماره تماس',
        orderCode: 'کد سفارش',
        code: 'کد سفارش',
        dueDate: 'سررسید',
        dueAt: 'سررسید',
        amount: 'مبلغ کل',
        paidAmount: 'پرداخت‌شده',
        deposit: 'بیعانه',
        remaining: 'مانده',
        status: 'وضعیت',
        city: 'شهر',
        product: 'محصول',
        color: 'رنگ',
        size: 'سایز',
        carrierId: 'ارسال',
        barcode: 'کد رهگیری',
        supplierName: 'تأمین‌کننده',
        sentAt: 'تاریخ ارسال',
        deliveryMode: 'نحوه تحویل',
        itemCount: 'تعداد اقلام',
        note: 'توضیح',
        notes: 'توضیح',
      };
      const isMoney = ['amount', 'paidAmount', 'deposit', 'remaining'].includes(k);
      const valStr = isMoney ? formatToman(Number(v) || 0) : String(v);
      return `<div class="toolbar justify-between small">
        <span class="muted">${esc(labelMap[k] || k)}:</span>
        <strong class="${k.toLowerCase().includes('phone') || k === 'barcode' ? 'ltr mono' : ''}">${esc(valStr)}</strong>
      </div>`;
    })
    .join('');

  openDialog({
    title: '📂 مشاهده رکورد واگذارشده (نمای محدود)',
    bottomSheet: true,
    html: `
      <div class="stack gap-sm">
        <div class="toolbar justify-between">
          <span class="pill ${esc(stMeta.cls)}">${esc(stMeta.label)}</span>
          <span class="pill pill-info">${esc(formatDelegationRemaining(freshDel))}</span>
        </div>

        <div class="panel pad-sm stack gap-xs">
          ${detailsHtml || '<p class="small muted">اطلاعاتی یافت نشد.</p>'}
        </div>

        ${
          freshDel.pendingSubmission
            ? `<div class="panel pad-xs small">
                <strong>آخرین نتیجه ثبت‌شده (${esc(freshDel.pendingSubmission.approvalStatus === 'pending_accountant' ? '⏳ منتظر تأیید حسابدار' : freshDel.pendingSubmission.approvalStatus)}):</strong>
                <div>${esc(freshDel.pendingSubmission.note || '—')}</div>
                ${freshDel.pendingSubmission.amount > 0 ? `<div>مبلغ اعلامی: <strong>${formatToman(freshDel.pendingSubmission.amount)}</strong></div>` : ''}
              </div>`
            : ''
        }

        <div class="toolbar justify-end gap-xs">
          <button type="button" class="btn btn-sm" id="dv-close">بستن</button>
          ${canSubmit && freshDel.status === 'active' ? '<button type="button" class="btn btn-primary btn-sm" id="dv-submit-btn">📝 ثبت نتیجه / رسید</button>' : ''}
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#dv-close')?.addEventListener('click', close);
      body.querySelector('#dv-submit-btn')?.addEventListener('click', () => {
        close();
        openDelegatedSubmitResultModal({
          delegation: freshDel,
          store,
          onSubmitted: onUpdated,
        });
      });
    },
  });
}

/**
 * پنجره بررسی و تأیید نهایی رسید/نتیجه توسط حسابدار یا مدیر
 */
export async function openDelegationReviewModal({
  delegation,
  store,
  onReviewed = null,
} = {}) {
  if (!delegation || !store) return;
  const sub = delegation.pendingSubmission;
  if (!sub) return;
  const state = store.getState();
  const role = store.getRoleState?.() || {};
  const actor = cleanText(state?.settings?.operatorName || 'حسابدار', 60);
  const accData = accRepo.getData();
  const accounts = (accData.accounts || []).filter((a) => !a.deletedAt && a.active !== false);
  const receiptUrl = sub.receiptImageId ? await getReceiptPhoto(sub.receiptImageId).catch(() => '') : '';

  openDialog({
    title: '🧾 بررسی حسابدار روی نتیجه همکار',
    bottomSheet: true,
    html: `
      <div class="stack gap-sm">
        <div class="panel pad-sm stack gap-xs small">
          <div><strong>کار:</strong> ${esc(delegation.title || delegation.scope?.refId)}</div>
          <div><strong>همکار ثبت‌کننده:</strong> ${esc(sub.submittedBy)} · <strong>نوع:</strong> ${esc(sub.type)}</div>
          ${sub.amount > 0 ? `<div><strong>مبلغ اعلامی:</strong> <strong class="ok-text">${formatToman(sub.amount)}</strong></div>` : ''}
          ${sub.paidAt ? `<div><strong>تاریخ اعلامی:</strong> ${faNumber(sub.paidAt)}</div>` : ''}
          ${sub.receiptText ? `<div><strong>شماره پیگیری / کارت:</strong> <span class="ltr mono">${esc(sub.receiptText)}</span></div>` : ''}
          <div><strong>توضیحات همکار:</strong> ${esc(sub.note || '—')}</div>
        </div>

        ${
          receiptUrl
            ? `<div class="panel pad-xs">
                 <div class="small muted mb-1">تصویر رسید ضمیمه‌شده:</div>
                 <img src="${esc(receiptUrl)}" alt="تصویر رسید" class="receipt-preview-img" />
               </div>`
            : ''
        }

        ${
          sub.type === 'payment_receipt' && sub.amount > 0
            ? `<div class="field">
                 <label for="dr-acc">حساب واریزی در حسابداری</label>
                 <select class="select" id="dr-acc">
                   ${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
                 </select>
               </div>`
            : ''
        }

        <div class="field">
          <label for="dr-rej-reason">دلیل رد (در صورت عدم تأیید)</label>
          <input class="input" id="dr-rej-reason" placeholder="مثلاً مبلغ در حساب دیده نشد یا رسید ناقص است..." />
        </div>

        <div class="toolbar justify-between gap-xs">
          <button type="button" class="btn btn-sm btn-danger" id="dr-reject-btn">✕ رد نتیجه</button>
          <div class="toolbar gap-xs">
            <button type="button" class="btn btn-sm" id="dr-cancel-btn">انصراف</button>
            <button type="button" class="btn btn-primary btn-sm" id="dr-approve-btn">✓ تأیید و ثبت نهایی در حسابداری</button>
          </div>
        </div>
      </div>
    `,
    onMount(body, close) {
      body.querySelector('#dr-cancel-btn')?.addEventListener('click', close);

      body.querySelector('#dr-approve-btn')?.addEventListener('click', () => {
        try {
          const accountId = body.querySelector('#dr-acc')?.value || '';
          const res = accRepo.approveDelegatedSubmission(delegation.id, {
            accountId,
            orders: state.orders || [],
            roleState: role,
            actor,
          });
          if (delegation.taskId) {
            store.update((s) => {
              const t = (s.teamChat?.tasks || []).find((x) => x.id === delegation.taskId || x.delegationId === delegation.id);
              if (t) t.done = true;
            });
          }
          showToast('نتیجه تأیید و در اسناد حسابداری ثبت نهایی شد.', 'ok');
          close();
          onReviewed?.(res);
        } catch (err) {
          showToast(err?.message || 'خطا در تأیید نتیجه', 'bad');
        }
      });

      body.querySelector('#dr-reject-btn')?.addEventListener('click', () => {
        try {
          const reason = body.querySelector('#dr-rej-reason')?.value?.trim() || 'نیاز به بررسی مجدد';
          const res = accRepo.rejectDelegatedSubmission(delegation.id, {
            reason,
            roleState: role,
            actor,
          });
          showToast('نتیجه همکار رد شد و در سوابق ثبت گردید.', 'info');
          close();
          onReviewed?.(res);
        } catch (err) {
          showToast(err?.message || 'خطا در رد نتیجه', 'bad');
        }
      });
    },
  });
}
