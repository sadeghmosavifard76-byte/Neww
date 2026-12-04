/**
 * ماژول «CRM و مرکز تماس» (میز کار اپراتور، ثبت گزارش تماس، پیگیری‌ها و تماس‌های از دست رفته PBX)
 */

import { esc, cleanText, uid, safeUrl } from '../core/security.js';
import { faNumber, normalizePhone, normalizePersian, toJalaliISO, displayJalali } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';

let callSearch = '';
let callFilter = 'all'; // 'all' | 'open' | 'missed'

export function renderCrmView(root, ctx) {
  const state = ctx.store.getState();
  const q = normalizePersian(callSearch);
  const calls = state.calls.filter((c) => {
    if (callFilter === 'open' && c.followUpDone) return false;
    if (callFilter === 'missed' && !c.missed) return false;
    if (!q) return true;
    return normalizePersian(`${c.customerName} ${c.phone} ${c.topic} ${c.result} ${c.summary} ${c.operator}`).includes(q);
  });

  const openCount = state.calls.filter((c) => !c.followUpDone).length;
  const missedCount = state.calls.filter((c) => c.missed && !c.followUpDone).length;
  const convertedCount = state.calls.filter((c) => c.result === 'منجر به خرید شد').length;

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">کل تماس‌های ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(state.calls.length)}</strong>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">پیگیری‌های باز</span>
        <strong class="kpi-value">${faNumber(openCount)}</strong>
      </div>
      <div class="kpi-card bad">
        <span class="kpi-label">تماس از دست رفته (پاسخ‌داده‌نشده)</span>
        <strong class="kpi-value">${faNumber(missedCount)}</strong>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">تماس منجر به خرید</span>
        <strong class="kpi-value">${faNumber(convertedCount)}</strong>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>☎️ میز کار اپراتور و گزارش تماس‌ها</h3>
        <button type="button" class="btn btn-primary btn-sm" id="crm-new-call">＋ ثبت گزارش تماس جدید</button>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="crm-search"
          placeholder="جستجو در نام مشتری، شماره، موضوع یا خلاصه تماس..."
          value="${esc(callSearch)}"
        />
        <div class="chip-bar">
          <button type="button" class="chip ${callFilter === 'all' ? 'active' : ''}" data-cf="all">همه</button>
          <button type="button" class="chip ${callFilter === 'open' ? 'active' : ''}" data-cf="open">پیگیری باز</button>
          <button type="button" class="chip ${callFilter === 'missed' ? 'active' : ''}" data-cf="missed">از دست رفته (PBX)</button>
        </div>
      </div>

      ${
        calls.length
          ? `<div class="bar-list">
              ${calls
                .map(
                  (c) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${c.missed ? '📵' : '☎️'} ${esc(c.customerName)}</strong>
                      <div class="small muted">
                        <span class="ltr">${esc(c.phone)}</span> · اپراتور: ${esc(c.operator)} · ${displayJalali(c.date)} ${esc(c.time || '')}
                      </div>
                    </div>
                    <span class="pill ${c.followUpDone ? 'pill-ok' : c.missed ? 'pill-bad' : 'pill-warn'}">
                      ${c.followUpDone ? 'بسته‌شده' : esc(c.result || 'نیازمند پیگیری')}
                    </span>
                  </div>
                  <div class="small">
                    <strong>${esc(c.topic)}:</strong> ${esc(c.summary || 'بدون توضیح اضافه')}
                  </div>
                  <div class="order-actions">
                    <a class="btn btn-sm" href="${safeUrl(`tel:${c.phone}`)}">📞 تماس</a>
                    <button type="button" class="btn btn-sm" data-call-msg="${esc(c.id)}">💬 پیام</button>
                    <button type="button" class="btn btn-sm btn-primary" data-call-toggle="${esc(c.id)}">
                      ${c.followUpDone ? '↩ بازگشایی پیگیری' : '✔ تکمیل پیگیری'}
                    </button>
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>تماسی در این دسته‌بندی ثبت نشده است.</strong></div>'
      }
    </section>
  `;

  root.querySelector('#crm-new-call')?.addEventListener('click', () => openCallFormModal(ctx));
  root.querySelector('#crm-search')?.addEventListener('input', (e) => {
    callSearch = e.target.value;
    renderCrmView(root, ctx);
    const next = root.querySelector('#crm-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });
  root.querySelectorAll('[data-cf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callFilter = btn.dataset.cf;
      renderCrmView(root, ctx);
    });
  });
  root.querySelectorAll('[data-call-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.callToggle;
      ctx.store.update((s) => {
        const item = s.calls.find((c) => c.id === id);
        if (item) item.followUpDone = !item.followUpDone;
      }, 'تغییر وضعیت پیگیری تماس');
    });
  });
  root.querySelectorAll('[data-call-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const call = state.calls.find((c) => c.id === btn.dataset.callMsg);
      if (call) ctx.actions.openMessageCenter({ phone: call.phone, name: call.customerName });
    });
  });
}

export function openCallFormModal(ctx) {
  const state = ctx.store.getState();
  openDialog({
    title: 'ثبت گزارش تماس جدید (CRM)',
    html: `
      <form id="call-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field"><label for="cl-name">نام مشتری *</label><input class="input" id="cl-name" required /></div>
          <div class="field"><label for="cl-phone">شماره تماس *</label><input class="input ltr" id="cl-phone" required placeholder="09..." /></div>
          <div class="field">
            <label for="cl-topic">موضوع تماس</label>
            <select class="select" id="cl-topic">
              ${state.lists.callTopics.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="cl-result">نتیجه تماس</label>
            <select class="select" id="cl-result">
              ${state.lists.callResults.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label for="cl-op">نام اپراتور</label><input class="input" id="cl-op" value="${esc(state.settings.operatorName || '')}" /></div>
          <div class="field"><label for="cl-fdate">تاریخ پیگیری بعدی (اختیاری)</label><input class="input ltr" id="cl-fdate" placeholder="1405/09/15" /></div>
        </div>
        <label class="small"><input type="checkbox" id="cl-missed" /> تماس از دست رفته (نیازمند برگشت تماس فوری)</label>
        <div class="field"><label for="cl-summary">خلاصه مکالمه و سلیقه مشتری</label><textarea class="textarea" id="cl-summary"></textarea></div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cl-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ثبت گزارش تماس</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#cl-cancel')?.addEventListener('click', close);
      body.querySelector('#call-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const now = new Date();
        const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const call = {
          id: uid('call'),
          date: toJalaliISO(now),
          time: timeStr,
          operator: cleanText(body.querySelector('#cl-op').value, 50) || state.settings.operatorName,
          customerName: cleanText(body.querySelector('#cl-name').value, 80),
          phone: normalizePhone(body.querySelector('#cl-phone').value),
          topic: body.querySelector('#cl-topic').value,
          result: body.querySelector('#cl-result').value,
          followUpDate: cleanText(body.querySelector('#cl-fdate').value, 20),
          followUpDone: body.querySelector('#cl-result').value === 'منجر به خرید شد',
          missed: body.querySelector('#cl-missed').checked,
          summary: cleanText(body.querySelector('#cl-summary').value, 400),
        };
        ctx.store.update((s) => {
          s.calls.unshift(call);
        }, `ثبت گزارش تماس با ${call.customerName}`);
        close();
        showToast('گزارش تماس در CRM ثبت شد.', 'ok');
      });
    },
  });
}
