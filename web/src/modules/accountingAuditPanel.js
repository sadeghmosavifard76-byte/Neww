/**
 * رابط کاربری تب «کنترل و نظارت حسابداری» (مرحله C)
 * بدون style inline — تمام داده‌ها با esc() پاک‌سازی می‌شوند — سازگار با موبایل ۳۶۰px.
 */
import { esc } from '../core/security.js';
import { faNumber, toFaDigits } from '../core/jalali.js';
import { showToast } from '../ui/feedback.js';
import { getCatalogVersion } from './productsCatalog.js';
import {
  AUDIT_RULES,
  AUDIT_SEVERITY_LABELS,
  runAccountingAudit,
  clearAccountingAuditCache,
  saveAuditSettings,
  resetAuditSettings,
  dismissAuditFinding,
  restoreAuditFinding,
} from './accountingAudit.js';

const panelState = {
  severity: 'all',
  ruleId: 'all',
  showDismissed: false,
};

function checkIsAdmin(role) {
  return Boolean(role?.isAdmin || role?.role === 'admin' || (Array.isArray(role?.permissions) && role.permissions.includes('*')));
}

export function renderAccountingAuditPanel(container, shared) {
  if (!container) return;
  const { ctx, state, accData, omMap, role, actor } = shared;
  const isAdmin = checkIsAdmin(role);

  const report = runAccountingAudit({
    orders: state?.orders || [],
    accData,
    omMap,
    rev: state?.rev || 0,
    catalogVersion: getCatalogVersion(),
  });
  const s = report.settings;
  const t = s.thresholds;

  const sourceList = panelState.showDismissed ? report.findings : report.activeFindings;
  const filtered = sourceList.filter((f) => {
    if (panelState.severity !== 'all' && f.severity !== panelState.severity) return false;
    if (panelState.ruleId !== 'all' && f.ruleId !== panelState.ruleId) return false;
    return true;
  });

  const criticalAndHigh = (report.bySeverity.critical || 0) + (report.bySeverity.high || 0);
  const rerender = () => renderAccountingAuditPanel(container, shared);

  container.innerHTML = `
    <div class="audit-panel">
      <div class="audit-kpis">
        <div class="audit-kpi-card">
          <span class="small muted">موارد نیازمند بررسی</span>
          <strong>${faNumber(report.totalActive)}</strong>
        </div>
        <div class="audit-kpi-card is-alert">
          <span class="small muted">بحرانی و بالا</span>
          <strong>${faNumber(criticalAndHigh)}</strong>
        </div>
        <div class="audit-kpi-card">
          <span class="small muted">بررسی‌شده‌ها</span>
          <strong>${faNumber(report.totalDismissed)}</strong>
        </div>
        <div class="audit-kpi-card">
          <span class="small muted">قوانین فعال</span>
          <strong>${faNumber(report.enabledCount)} از ${faNumber(report.rulesCount)}</strong>
        </div>
      </div>

      <section class="panel pad-sm">
        <div class="audit-filters">
          <select class="select" id="aud-flt-sev" aria-label="فیلتر شدت">
            <option value="all">همه سطوح شدت</option>
            ${Object.entries(AUDIT_SEVERITY_LABELS).map(([k, lbl]) => `
              <option value="${esc(k)}" ${panelState.severity === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
          </select>
          <select class="select" id="aud-flt-rule" aria-label="فیلتر قانون">
            <option value="all">همه ۱۲ قانون</option>
            ${AUDIT_RULES.map((r) => `
              <option value="${esc(r.id)}" ${panelState.ruleId === r.id ? 'selected' : ''}>
                ${esc(r.title)} (${faNumber(report.byRule[r.id] || 0)})
              </option>`).join('')}
          </select>
          <label class="prod-check-row small">
            <input type="checkbox" id="aud-show-dis" ${panelState.showDismissed ? 'checked' : ''} />
            <span>نمایش بررسی‌شده‌ها</span>
          </label>
          <button type="button" class="btn btn-sm btn-soft" id="aud-refresh-btn">↻ بازخوانی</button>
        </div>
      </section>

      <section class="audit-list">
        ${filtered.length ? filtered.map((f) => {
          const sevLbl = AUDIT_SEVERITY_LABELS[f.severity] || f.severity;
          const ruleObj = AUDIT_RULES.find((r) => r.id === f.ruleId);
          return `
            <article class="audit-card audit-sev-${esc(f.severity)} ${f.isDismissed ? 'is-dismissed' : ''}">
              <div class="audit-card-head">
                <div class="audit-card-title">
                  <span class="pill ${f.severity === 'critical' || f.severity === 'high' ? 'pill-bad' : f.severity === 'medium' ? 'pill-warn' : 'pill-info'}">${esc(sevLbl)}</span>
                  <strong>${esc(f.title)}</strong>
                </div>
                <span class="small muted">${esc(ruleObj?.title || '')}</span>
              </div>
              <div class="small">${esc(toFaDigits(f.detail))}</div>
              ${f.reappearedAfterChange ? '<div class="small bad-text">⚠️ داده‌های این مورد پس از بررسی قبلی تغییر کرده است.</div>' : ''}
              ${f.actionHint ? `<div class="small muted">پیشنهاد: ${esc(f.actionHint)}</div>` : ''}
              <div class="audit-card-foot">
                ${f.isDismissed
                  ? `<span class="small muted">بررسی‌شده توسط ${esc(f.dismissedBy || 'کاربر')}</span>
                     <button type="button" class="btn btn-sm" data-aud-restore="${esc(f.id)}">بازگردانی</button>`
                  : `<button type="button" class="btn btn-sm btn-soft" data-aud-dismiss="${esc(f.id)}">✓ بررسی شد</button>`}
              </div>
            </article>`;
        }).join('') : `
          <div class="panel empty-state">
            ${report.totalActive === 0 ? '✅ مورد مشکوک یا خطای حسابداری با تنظیمات فعلی پیدا نشد.' : 'موردی با این فیلتر یافت نشد.'}
          </div>`}
      </section>

      <details class="panel pad-sm audit-settings-box">
        <summary><strong>⚙️ تنظیمات آستانه‌ها و قوانین (فقط مدیر)</strong></summary>
        ${isAdmin ? `
          <form id="aud-settings-form" class="audit-settings-form">
            <div class="prod-more-grid">
              <div class="field">
                <label for="aud-th-margin">حداقل حاشیه سود (٪)</label>
                <input class="input ltr" id="aud-th-margin" inputmode="numeric" value="${esc(String(t.lowMarginPct))}" />
              </div>
              <div class="field">
                <label for="aud-th-diff">آستانه اختلاف خرید دستی با کاتالوگ (٪)</label>
                <input class="input ltr" id="aud-th-diff" inputmode="numeric" value="${esc(String(t.costOverrideDiffPct))}" />
              </div>
              <div class="field">
                <label for="aud-th-min">کف مبلغ سفارش مشکوک (تومان)</label>
                <input class="input ltr" id="aud-th-min" inputmode="numeric" value="${esc(String(t.minOrderAmount))}" />
              </div>
              <div class="field">
                <label for="aud-th-max">سقف مبلغ سفارش مشکوک (تومان)</label>
                <input class="input ltr" id="aud-th-max" inputmode="numeric" value="${esc(String(t.maxOrderAmount))}" />
              </div>
              <div class="field">
                <label for="aud-th-stale">کهنگی قیمت خرید کاتالوگ (روز)</label>
                <input class="input ltr" id="aud-th-stale" inputmode="numeric" value="${esc(String(t.staleCostDays))}" />
              </div>
              <div class="field">
                <label for="aud-th-unsettled">عمر سفارش تسویه‌نشده (روز)</label>
                <input class="input ltr" id="aud-th-unsettled" inputmode="numeric" value="${esc(String(t.unsettledDays))}" />
              </div>
            </div>

            <div class="audit-rule-grid">
              ${AUDIT_RULES.map((r) => `
                <label class="audit-rule-item">
                  <input type="checkbox" data-aud-rule="${esc(r.id)}" ${s.enabledRules[r.id] !== false ? 'checked' : ''} />
                  <div>
                    <strong>${esc(r.title)}</strong>
                    <div class="small muted">${esc(r.description)}</div>
                  </div>
                </label>`).join('')}
            </div>

            <div class="prod-modal-actions">
              <button type="submit" class="btn btn-primary btn-sm">ذخیره تنظیمات نظارت</button>
              <button type="button" class="btn btn-sm btn-soft" id="aud-reset-btn">بازنشانی به پیش‌فرض</button>
            </div>
          </form>
        ` : `
          <div class="small muted prod-empty-note">تغییر آستانه‌ها و فعال/غیرفعال‌سازی قوانین فقط برای مدیر کل مجاز است.</div>
        `}
      </details>
    </div>
  `;

  container.querySelector('#aud-flt-sev')?.addEventListener('change', (ev) => {
    panelState.severity = ev.target.value;
    rerender();
  });
  container.querySelector('#aud-flt-rule')?.addEventListener('change', (ev) => {
    panelState.ruleId = ev.target.value;
    rerender();
  });
  container.querySelector('#aud-show-dis')?.addEventListener('change', (ev) => {
    panelState.showDismissed = Boolean(ev.target.checked);
    rerender();
  });
  container.querySelector('#aud-refresh-btn')?.addEventListener('click', () => {
    clearAccountingAuditCache();
    rerender();
    showToast('بررسی حسابداری به‌روزرسانی شد.', 'ok');
  });

  container.querySelectorAll('[data-aud-dismiss]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = report.findings.find((x) => x.id === btn.dataset.audDismiss);
      if (!f) return;
      const res = dismissAuditFinding(accData, f, { actor });
      if (!res.ok) {
        showToast(res.error, 'bad');
        return;
      }
      showToast('به‌عنوان بررسی‌شده ثبت شد.', 'ok');
      rerender();
    });
  });

  container.querySelectorAll('[data-aud-restore]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = restoreAuditFinding(accData, btn.dataset.audRestore, { actor });
      if (!res.ok) {
        showToast(res.error, 'bad');
        return;
      }
      showToast('مورد به فهرست فعال بازگردانده شد.', 'ok');
      rerender();
    });
  });

  container.querySelector('#aud-settings-form')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const enabledRules = {};
    container.querySelectorAll('[data-aud-rule]').forEach((chk) => {
      enabledRules[chk.dataset.audRule] = Boolean(chk.checked);
    });
    const res = saveAuditSettings(accData, {
      thresholds: {
        lowMarginPct: container.querySelector('#aud-th-margin')?.value,
        costOverrideDiffPct: container.querySelector('#aud-th-diff')?.value,
        minOrderAmount: container.querySelector('#aud-th-min')?.value,
        maxOrderAmount: container.querySelector('#aud-th-max')?.value,
        staleCostDays: container.querySelector('#aud-th-stale')?.value,
        unsettledDays: container.querySelector('#aud-th-unsettled')?.value,
      },
      enabledRules,
    }, { actor, isAdmin });
    if (!res.ok) {
      showToast(res.error, 'bad');
      return;
    }
    showToast('تنظیمات کنترل و نظارت ذخیره شد.', 'ok');
    ctx?.toast?.('تنظیمات کنترل و نظارت ذخیره شد.');
    rerender();
  });

  container.querySelector('#aud-reset-btn')?.addEventListener('click', () => {
    const res = resetAuditSettings(accData, { actor, isAdmin });
    if (!res.ok) {
      showToast(res.error, 'bad');
      return;
    }
    showToast('تنظیمات به مقدار پیش‌فرض بازنشانی شد.', 'ok');
    rerender();
  });
}
