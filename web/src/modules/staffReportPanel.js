/**
 * پنل «گزارش مدیریتی پرسنل» (هوش مدیریتی مبتنی بر قوانین، بدون سرویس AI بیرونی)
 * دسترسی فقط برای مدیر کل یا دارنده مجوز analytics.staff — کنترل واقعی در سرور انجام می‌شود.
 */
import { esc, sessionStore } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

function trendBadgeHtml(pct) {
  const n = Number(pct) || 0;
  if (n > 5) return `<span class="pill pill-ok">↗ پیشرفت +${faNumber(n)}٪</span>`;
  if (n < -5) return `<span class="pill pill-bad">↘ افت ${faNumber(Math.abs(n))}٪</span>`;
  return '<span class="pill pill-muted">→ ثابت</span>';
}

function alertTone(sev) {
  if (sev === 'bad') return 'pill-bad';
  if (sev === 'warn') return 'pill-warn';
  return 'pill-info';
}

function alertLabel(sev) {
  if (sev === 'bad') return 'خطر';
  if (sev === 'warn') return 'هشدار';
  return 'اطلاع';
}

export async function mountStaffReportPanel(hostEl, ctx) {
  if (!hostEl) return;
  hostEl.innerHTML = `<div class="panel pad-sm empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md', label: 'در حال دریافت گزارش مدیریتی از سرور...' })}</div>`;

  const token = sessionStore.getToken?.() || '';
  if (!sessionStore.isAuthenticated?.() || !token) {
    hostEl.innerHTML = `<div class="panel pad-sm">
      <h3>🧠 گزارش مدیریتی پرسنل</h3>
      <p class="small muted mt-1">برای مشاهده گزارش تأییدشده‌ی مدیریتی، ابتدا با حساب مدیر وارد سرور شوید.</p>
    </div>`;
    return;
  }

  let data;
  try {
    const res = await fetch(`${resolveServerApiBase(ctx?.store)}/analytics/staff-report`, {
      method: 'GET',
      headers: {
        'X-Requested-With': 'EmperorLeatherApp',
        Authorization: `Bearer ${token}`,
      },
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      hostEl.innerHTML = `<div class="panel pad-sm">
        <h3>🔒 دسترسی محدود</h3>
        <p class="small muted mt-1">${esc(json?.error || 'اجازه دریافت گزارش مدیریتی پرسنل را ندارید.')}</p>
      </div>`;
      return;
    }
    data = json?.report;
  } catch (err) {
    hostEl.innerHTML = `<div class="panel pad-sm">
      <h3>⚠️ خطا در دریافت گزارش</h3>
      <p class="small muted mt-1">${esc(err?.message || 'ارتباط با سرور برقرار نشد.')}</p>
    </div>`;
    return;
  }

  if (!data) {
    hostEl.innerHTML = '<div class="panel pad-sm"><p class="small muted">داده‌ای برای نمایش وجود ندارد.</p></div>';
    return;
  }

  const s = data.summary || {};
  const staff = Array.isArray(data.staff) ? data.staff : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const f = data.formulas || {};

  hostEl.innerHTML = `
    <section class="kpi-grid acc-kpi-2x2">
      <div class="kpi-card ok">
        <span class="kpi-label">انجام وظایف کل تیم</span>
        <strong class="kpi-value">${faNumber(s.overallTaskPct || 0)}٪</strong>
        <span class="kpi-sub">${faNumber(s.doneTasks || 0)} از ${faNumber(s.totalTasks || 0)} وظیفه</span>
      </div>
      <div class="kpi-card info">
        <span class="kpi-label">تماس‌های پاسخ‌داده</span>
        <strong class="kpi-value">${faNumber(s.totalAnsweredCalls || 0)}</strong>
        <span class="kpi-sub">${faNumber(s.totalMissedCalls || 0)} بی‌پاسخ · ${faNumber(s.totalNoResultCalls || 0)} بدون نتیجه</span>
      </div>
      <div class="kpi-card ${s.totalOverduePromises > 0 ? 'bad' : 'ok'}">
        <span class="kpi-label">وعده‌های عقب‌افتاده</span>
        <strong class="kpi-value">${faNumber(s.totalOverduePromises || 0)}</strong>
        <span class="kpi-sub">نیازمند پیگیری فوری</span>
      </div>
      <div class="kpi-card ${s.alertsCount > 0 ? 'warn' : 'ok'}">
        <span class="kpi-label">هشدارهای مدیریتی</span>
        <strong class="kpi-value">${faNumber(s.alertsCount || 0)}</strong>
        <span class="kpi-sub">${faNumber(s.totalDuplicateOrders || 0)} تکراری · ${faNumber(s.totalBarcodeMismatches || 0)} خطای بارکد</span>
      </div>
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>👥 وضعیت عملکرد هر کارمند</h3>
        <button type="button" class="btn btn-sm" id="sr-refresh">🔄 به‌روزرسانی</button>
      </div>
      <div class="stack gap-xs">
        ${staff.length
          ? staff.map((r) => `
              <article class="order-card sr-staff-card">
                <div class="order-card-top">
                  <strong>${esc(r.name)}</strong>
                  ${trendBadgeHtml(r.calls.trendPct)}
                </div>
                <div class="sr-prog-row">
                  <span class="small muted">انجام وظایف: ${faNumber(r.tasks.completionPct)}٪ (${faNumber(r.tasks.done)}/${faNumber(r.tasks.total)})</span>
                  <progress class="bar-progress" value="${r.tasks.completionPct}" max="100"></progress>
                </div>
                <div class="sr-metrics-line">
                  <span class="pill pill-ok">پاسخ: ${faNumber(r.calls.answered)} (${faNumber(r.calls.answerRatePct)}٪)</span>
                  <span class="pill pill-muted">بی‌پاسخ: ${faNumber(r.calls.missed)}</span>
                  ${r.calls.noResult > 0 ? `<span class="pill pill-warn">بدون نتیجه: ${faNumber(r.calls.noResult)}</span>` : ''}
                  ${r.promises.overdue > 0 ? `<span class="pill pill-bad">وعده معوق: ${faNumber(r.promises.overdue)}</span>` : ''}
                  <span class="pill pill-info">سفارش: ${faNumber(r.orders.total)}</span>
                </div>
              </article>
            `).join('')
          : '<p class="small muted">هنوز کارمند یا فعالیتی ثبت نشده است.</p>'}
      </div>
    </section>

    <section class="panel pad-sm mt-2">
      <div class="panel-header">
        <h3>⚠️ هشدارها و اشتباه‌های احتمالی</h3>
        <span class="pill ${alerts.length ? 'pill-warn' : 'pill-ok'}">${faNumber(alerts.length)} مورد</span>
      </div>
      <div class="stack gap-xs">
        ${alerts.length
          ? alerts.map((a) => `
              <div class="sr-alert-row">
                <span class="pill ${alertTone(a.severity)}">${alertLabel(a.severity)}</span>
                <span class="small">${esc(a.message)}</span>
              </div>
            `).join('')
          : '<p class="small ok-text">✅ مورد غیرعادی یا خطای تکراری شناسایی نشد.</p>'}
      </div>
    </section>

    <details class="panel pad-sm mt-2">
      <summary class="small"><strong>📐 فرمول محاسبه درصدها (شفاف و بدون هوش مصنوعی خارجی)</strong></summary>
      <ul class="small muted sr-formula-list">
        <li>${esc(f.taskCompletion || '')}</li>
        <li>${esc(f.answerRate || '')}</li>
        <li>${esc(f.weeklyTrend || '')}</li>
        <li>${esc(f.qualityChecks || '')}</li>
      </ul>
    </details>
  `;

  hostEl.querySelector('#sr-refresh')?.addEventListener('click', () => mountStaffReportPanel(hostEl, ctx));
}
