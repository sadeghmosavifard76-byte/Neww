/**
 * پنل «گزارش فعالیت دقیق پرسنل» (مبتنی بر قوانین و داده‌های واقعی اپ — بدون سرویس AI بیرونی)
 * - کارت جدا برای هر کارمند: ثبت/ویرایش سفارش، تماس، چت، ورود، خطاها، اولین و آخرین فعالیت، ساعت‌های فعال
 * - فیلتر بازه جلالی (روز / هفته / ماه)، مقایسه با دوره‌ی قبل، خروجی CSV ایمن (sanitizeCsvCell)
 * - فهرست همکاران متصل به ربات بله و صدور کد یکبارمصرف (فقط مالک آنلاین)
 */
import { esc, sanitizeCsvCell, sessionStore } from '../core/security.js';
import { displayJalali, faNumber, toJalaliISO } from '../core/jalali.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { showToast } from '../ui/feedback.js';

const PERIOD_OPTS = Object.freeze([
  ['day', 'امروز'],
  ['week', '۷ روز اخیر'],
  ['month', '۳۰ روز اخیر'],
]);

function isOwnerOnlineSession() {
  const u = sessionStore.getUser?.();
  return Boolean(sessionStore.isAuthenticated?.() && u && u.role === 'admin' && !u.sid);
}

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

function formatEpochFa(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  try {
    const d = new Date(n);
    const j = displayJalali(toJalaliISO(d));
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${j} · ${faNumber(`${hh}:${mm}`)}`;
  } catch {
    return '—';
  }
}

export function buildStaffReportCsvClient(report = {}) {
  const headers = [
    'نام کارمند',
    'بازه',
    'کل فعالیت',
    'دوره قبل',
    'تغییر (٪)',
    'ثبت سفارش',
    'ویرایش سفارش',
    'تماس',
    'چت',
    'ورود',
    'خطاها',
    'ساعت‌های فعال',
    'اولین فعالیت',
    'آخرین فعالیت',
    'اتصال بله',
  ];
  const rows = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of Array.isArray(report.staff) ? report.staff : []) {
    const a = r.activity || {};
    rows.push(
      [
        r.name || '',
        report.periodLabel || '',
        a.total || 0,
        a.prevTotal || 0,
        a.trendPct || 0,
        a.orderCreate || 0,
        a.orderEdit || 0,
        a.call || 0,
        a.chat || 0,
        a.login || 0,
        a.errors || 0,
        a.activeHoursCount || 0,
        formatEpochFa(a.firstActivityAt),
        formatEpochFa(a.lastActivityAt),
        r.baleLink?.connected ? r.baleLink.baleChatId : 'متصل نیست',
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return '\uFEFF' + rows.join('\r\n');
}

function downloadCsv(csvText, filename) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyTextSafe(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    return true;
  } catch {
    return false;
  }
}

export async function mountStaffReportPanel(hostEl, ctx, opts = {}) {
  if (!hostEl) return;
  let period = ['day', 'week', 'month'].includes(opts.period) ? opts.period : 'week';
  let onceCode = null;
  let baleState = { links: [], pending: [] };
  let baleError = '';

  const token = sessionStore.getToken?.() || '';
  if (!sessionStore.isAuthenticated?.() || !token) {
    hostEl.innerHTML = `<div class="panel pad-sm">
      <h3>🧠 گزارش فعالیت دقیق پرسنل</h3>
      <p class="small muted mt-1">برای مشاهده گزارش تأییدشده‌ی مدیریتی، ابتدا با حساب مدیر وارد سرور شوید.</p>
    </div>`;
    return;
  }

  const base = resolveServerApiBase(ctx?.store);
  const authHeaders = {
    'X-Requested-With': 'EmperorLeatherApp',
    Authorization: `Bearer ${token}`,
  };
  const isOwner = isOwnerOnlineSession();

  const renderLoading = () => {
    hostEl.innerHTML = `<div class="panel pad-sm empty-state" aria-busy="true">${renderVideoLoaderHtml({ size: 'md', label: 'در حال دریافت گزارش فعالیت از سرور...' })}</div>`;
  };

  let loadSeq = 0;
  async function loadAndRender() {
    const seq = ++loadSeq;
    renderLoading();
    let data = null;
    try {
      const reqs = [fetch(`${base}/analytics/staff-report?period=${encodeURIComponent(period)}`, { headers: authHeaders })];
      if (isOwner) reqs.push(fetch(`${base}/admin/bale-links`, { headers: authHeaders }));
      const [repRes, baleRes] = await Promise.all(reqs);
      if (seq !== loadSeq) return;
      const repJson = await repRes.json().catch(() => null);
      if (seq !== loadSeq) return;
      if (repRes.status === 401 || baleRes?.status === 401) {
        sessionStore.clear('unauthorized');
        hostEl.innerHTML = `<div class="panel pad-sm">
          <h3>🔒 نشست منقضی شد</h3>
          <p class="small muted mt-1">مدت اعتبار نشست شما به پایان رسیده است؛ لطفاً دوباره وارد حساب خود شوید.</p>
        </div>`;
        return;
      }
      if (!repRes.ok) {
        hostEl.innerHTML = `<div class="panel pad-sm">
          <h3>🔒 دسترسی محدود</h3>
          <p class="small muted mt-1">${esc(repJson?.error || 'اجازه دریافت گزارش مدیریتی پرسنل را ندارید.')}</p>
        </div>`;
        return;
      }
      data = repJson?.report;
      if (isOwner && baleRes) {
        const bJson = await baleRes.json().catch(() => null);
        if (baleRes.ok) {
          baleState = {
            links: Array.isArray(bJson?.links) ? bJson.links : [],
            pending: Array.isArray(bJson?.pending) ? bJson.pending : [],
          };
          baleError = '';
        } else {
          baleError = bJson?.error || 'دریافت فهرست اتصال‌های بله ناموفق بود.';
        }
      }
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

    const baleHtml = isOwner
      ? `
        <section class="panel pad-sm mt-2" id="sr-bale-section">
          <div class="panel-header">
            <h3>🤖 همکارانی که به ربات بله وصل شده‌اند</h3>
            <span class="pill pill-info">${faNumber(baleState.links.length)} متصل</span>
          </div>
          ${baleError ? `<div class="section-alert-bar is-danger"><span>${esc(baleError)}</span></div>` : ''}
          ${onceCode ? `
            <div class="srv-invite-once stack gap-xs mb-2" role="status">
              <div class="order-card-top">
                <strong>🔑 کد اتصال یک‌بارمصرف (${esc(onceCode.userName)})</strong>
                <button type="button" class="btn btn-sm" id="sr-bale-close-code">بستن</button>
              </div>
              <p class="small">این کد فقط همین یک‌بار نمایش داده می‌شود و تا ۲۴ ساعت اعتبار دارد. همکار باید آن را در ربات بله ارسال کند.</p>
              <input class="input ltr mono" id="sr-bale-code-box" readonly value="${esc(onceCode.code)}" />
              <button type="button" class="btn btn-primary btn-sm" id="sr-bale-copy-code">📋 کپی کد اتصال</button>
            </div>
          ` : ''}
          <form id="sr-bale-issue-form" class="toolbar gap-xs mb-2">
            <input class="input" id="sr-bale-name" placeholder="نام همکار (مثلاً علی)" required />
            <input class="input ltr" id="sr-bale-email" placeholder="ایمیل حساب (اختیاری)" />
            <button type="submit" class="btn btn-gold btn-sm">صدور کد اتصال</button>
          </form>
          <div class="stack gap-xs">
            ${baleState.links.length
              ? baleState.links.map((l) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <div>
                        <strong>${esc(l.userName || l.userEmail || 'همکار')}</strong>
                        <div class="small muted">شناسه بله: <span class="ltr mono">${esc(l.baleChatId)}</span> · اتصال: ${esc(formatEpochFa(l.linkedAt))} · آخرین فعالیت: ${esc(formatEpochFa(l.lastActiveAt))}</div>
                      </div>
                      <button type="button" class="btn btn-danger btn-sm" data-sr-bale-revoke="${esc(l.id)}">قطع اتصال</button>
                    </div>
                  </div>
                `).join('')
              : '<p class="small muted">هنوز هیچ همکاری به ربات بله وصل نشده است.</p>'}
          </div>
          ${baleState.pending.length ? `
            <div class="stack gap-xs mt-2">
              <div class="small muted"><strong>کدهای منتظر استفاده (${faNumber(baleState.pending.length)})</strong></div>
              ${baleState.pending.map((p) => `
                <div class="sr-alert-row">
                  <span class="small">${esc(p.userName)} · انقضا: ${esc(formatEpochFa(p.expiresAt))}</span>
                  <button type="button" class="btn btn-sm btn-danger" data-sr-code-revoke="${esc(p.id)}">لغو کد</button>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </section>
      `
      : '';

    hostEl.innerHTML = `
      <section class="panel pad-sm">
        <div class="panel-header">
          <h3>📅 بازه گزارش (${esc(data.periodLabel || '۷ روز اخیر')})</h3>
          <div class="toolbar gap-xs">
            ${PERIOD_OPTS.map(([k, lbl]) => `<button type="button" class="chip ${period === k ? 'active' : ''}" data-sr-period="${esc(k)}">${esc(lbl)}</button>`).join('')}
            <button type="button" class="btn btn-sm" id="sr-csv-btn">📥 خروجی CSV</button>
            <button type="button" class="btn btn-sm" id="sr-refresh">🔄 به‌روزرسانی</button>
          </div>
        </div>
      </section>

      <section class="kpi-grid acc-kpi-2x2 mt-2">
        <div class="kpi-card ok">
          <span class="kpi-label">کل فعالیت‌ها در بازه</span>
          <strong class="kpi-value">${faNumber(s.totalActivity || 0)}</strong>
          <span class="kpi-sub">وظایف: ${faNumber(s.doneTasks || 0)}/${faNumber(s.totalTasks || 0)} (${faNumber(s.overallTaskPct || 0)}٪)</span>
        </div>
        <div class="kpi-card info">
          <span class="kpi-label">تماس‌های پاسخ‌داده</span>
          <strong class="kpi-value">${faNumber(s.totalAnsweredCalls || 0)}</strong>
          <span class="kpi-sub">${faNumber(s.totalMissedCalls || 0)} بی‌پاسخ · ${faNumber(s.totalNoResultCalls || 0)} بدون نتیجه</span>
        </div>
        <div class="kpi-card ${s.totalErrors > 0 || s.totalOverduePromises > 0 ? 'bad' : 'ok'}">
          <span class="kpi-label">خطاها و وعده‌های معوق</span>
          <strong class="kpi-value">${faNumber((s.totalErrors || 0) + (s.totalOverduePromises || 0))}</strong>
          <span class="kpi-sub">${faNumber(s.totalErrors || 0)} خطا · ${faNumber(s.totalOverduePromises || 0)} وعده معوق</span>
        </div>
        <div class="kpi-card ${s.alertsCount > 0 ? 'warn' : 'ok'}">
          <span class="kpi-label">هشدارهای مدیریتی</span>
          <strong class="kpi-value">${faNumber(s.alertsCount || 0)}</strong>
          <span class="kpi-sub">${faNumber(s.totalDuplicateOrders || 0)} تکراری · ${faNumber(s.totalBarcodeMismatches || 0)} خطای بارکد</span>
        </div>
      </section>

      <section class="panel pad-sm mt-2">
        <div class="panel-header">
          <h3>👥 کارت فعالیت هر کارمند</h3>
          <span class="pill pill-muted">${faNumber(staff.length)} نفر</span>
        </div>
        <div class="stack gap-xs">
          ${staff.length
            ? staff.map((r) => {
                const a = r.activity || {};
                const hoursTxt = Array.isArray(a.activeHours) && a.activeHours.length
                  ? `${faNumber(a.activeHours.length)} ساعت فعال (${faNumber(a.activeHours[0])}:۰۰ تا ${faNumber(a.activeHours[a.activeHours.length - 1])}:۰۰)`
                  : 'ثبت نشده';
                return `
                  <article class="order-card sr-staff-card">
                    <div class="order-card-top">
                      <strong>${esc(r.name)}${r.baleLink?.connected ? ' 🤖' : ''}</strong>
                      ${trendBadgeHtml(a.trendPct ?? r.calls.trendPct)}
                    </div>
                    <div class="small muted">مجموع فعالیت: ${faNumber(a.total || 0)} · دوره‌ی قبل: ${faNumber(a.prevTotal || 0)}</div>
                    <div class="sr-metrics-line">
                      <span class="pill pill-info">ثبت سفارش: ${faNumber(a.orderCreate || 0)}</span>
                      <span class="pill pill-muted">ویرایش سفارش: ${faNumber(a.orderEdit || 0)}</span>
                      <span class="pill pill-ok">تماس: ${faNumber(a.call || 0)}</span>
                      <span class="pill pill-info">چت: ${faNumber(a.chat || 0)}</span>
                      <span class="pill pill-muted">ورود: ${faNumber(a.login || 0)}</span>
                      ${a.errors > 0 ? `<span class="pill pill-bad">خطا: ${faNumber(a.errors)}</span>` : ''}
                    </div>
                    <div class="small muted">اولین فعالیت: ${esc(formatEpochFa(a.firstActivityAt))} · آخرین فعالیت: ${esc(formatEpochFa(a.lastActivityAt))} · ${esc(hoursTxt)}</div>
                    <div class="sr-prog-row">
                      <span class="small muted">انجام وظایف: ${faNumber(r.tasks.completionPct)}٪ (${faNumber(r.tasks.done)}/${faNumber(r.tasks.total)})</span>
                      <progress class="bar-progress" value="${r.tasks.completionPct}" max="100"></progress>
                    </div>
                    <div class="sr-metrics-line">
                      <span class="pill pill-ok">پاسخ: ${faNumber(r.calls.answered)} (${faNumber(r.calls.answerRatePct)}٪)</span>
                      <span class="pill pill-muted">بی‌پاسخ: ${faNumber(r.calls.missed)}</span>
                      ${r.calls.noResult > 0 ? `<span class="pill pill-warn">بدون نتیجه: ${faNumber(r.calls.noResult)}</span>` : ''}
                      ${r.promises.overdue > 0 ? `<span class="pill pill-bad">وعده معوق: ${faNumber(r.promises.overdue)}</span>` : ''}
                      <span class="pill pill-info">کل سفارش: ${faNumber(r.orders.total)}</span>
                    </div>
                  </article>
                `;
              }).join('')
            : '<p class="small muted">هنوز کارمند یا فعالیتی ثبت نشده است.</p>'}
        </div>
      </section>

      ${baleHtml}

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

    hostEl.querySelectorAll('[data-sr-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        period = btn.dataset.srPeriod || 'week';
        loadAndRender();
      });
    });
    hostEl.querySelector('#sr-refresh')?.addEventListener('click', () => loadAndRender());
    hostEl.querySelector('#sr-csv-btn')?.addEventListener('click', () => {
      downloadCsv(buildStaffReportCsvClient(data), `staff-report-${period}.csv`);
      showToast('فایل CSV گزارش آماده دانلود شد.', 'ok');
    });
    hostEl.querySelector('#sr-bale-close-code')?.addEventListener('click', () => {
      onceCode = null;
      loadAndRender();
    });
    hostEl.querySelector('#sr-bale-copy-code')?.addEventListener('click', async () => {
      const ok = await copyTextSafe(hostEl.querySelector('#sr-bale-code-box')?.value || '');
      showToast(ok ? 'کد اتصال کپی شد ✔' : 'کد را دستی کپی کنید.', ok ? 'ok' : 'warn');
    });
    hostEl.querySelector('#sr-bale-issue-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const userName = String(hostEl.querySelector('#sr-bale-name')?.value || '').trim();
      const userEmail = String(hostEl.querySelector('#sr-bale-email')?.value || '').trim();
      if (!userName) return;
      try {
        const res = await fetch(`${base}/admin/bale-links/code`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ userName, userEmail }),
        });
        const j = await res.json().catch(() => null);
        if (res.status === 401) {
          sessionStore.clear('unauthorized');
          showToast('نشست منقضی شده است؛ لطفاً دوباره وارد شوید.', 'warn');
          return;
        }
        if (!res.ok || !j?.ok) {
          showToast(j?.error || 'صدور کد اتصال ناموفق بود.', 'bad');
          return;
        }
        onceCode = { code: j.code, userName: j.pending?.userName || userName };
        showToast('کد اتصال یک‌بارمصرف صادر شد.', 'ok');
        loadAndRender();
      } catch {
        showToast('ارتباط با سرور برقرار نشد.', 'bad');
      }
    });
    hostEl.querySelectorAll('[data-sr-bale-revoke]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await fetch(`${base}/admin/bale-links/revoke`, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: btn.dataset.srBaleRevoke }),
          });
          if (res.status === 401) {
            sessionStore.clear('unauthorized');
            showToast('نشست منقضی شده است؛ لطفاً دوباره وارد شوید.', 'warn');
            return;
          }
          if (res.ok) showToast('اتصال همکار قطع شد.', 'ok');
          loadAndRender();
        } catch {
          showToast('قطع اتصال ناموفق بود.', 'bad');
        }
      });
    });
    hostEl.querySelectorAll('[data-sr-code-revoke]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await fetch(`${base}/admin/bale-links/revoke`, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ codeId: btn.dataset.srCodeRevoke }),
          });
          if (res.status === 401) {
            sessionStore.clear('unauthorized');
            showToast('نشست منقضی شده است؛ لطفاً دوباره وارد شوید.', 'warn');
            return;
          }
          if (res.ok) showToast('کد اتصال لغو شد.', 'ok');
          loadAndRender();
        } catch {
          showToast('لغو کد ناموفق بود.', 'bad');
        }
      });
    });
  }

  await loadAndRender();
}
