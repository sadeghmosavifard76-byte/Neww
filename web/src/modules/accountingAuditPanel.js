/**
 * رابط کاربری تب «کنترل و نظارت حسابداری» (مرحله C)
 * بدون style inline — تمام داده‌ها با esc() پاک‌سازی می‌شوند — سازگار با موبایل ۳۶۰px.
 */
import { esc } from '../core/security.js';
import { faNumber, toFaDigits } from '../core/jalali.js';
import { showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';
import { renderLoadMoreFooter, bindProgressiveList } from '../ui/lazyList.js';
import { accRepo } from '../core/accountingEngine.js';
import { getCatalogVersion } from './productsCatalog.js';
import {
  AUDIT_RULES,
  AUDIT_SEVERITY_LABELS,
  normalizeAuditSettings,
  getCachedAccountingAudit,
  runAccountingAuditAsync,
  syncReportDismissState,
  clearAccountingAuditCache,
  saveAuditSettings,
  resetAuditSettings,
  dismissAuditFinding,
  restoreAuditFinding,
} from './accountingAudit.js';

export const AUDIT_PAGE_SIZE = 30;

const AUDIT_RULES_MAP = new Map(AUDIT_RULES.map((r) => [r.id, r]));

const panelState = {
  severity: 'all',
  ruleId: 'all',
  showDismissed: false,
};

const containerStateMap = new WeakMap();

function checkIsAdmin(role) {
  return Boolean(role?.isAdmin || role?.role === 'admin' || (Array.isArray(role?.permissions) && role.permissions.includes('*')));
}

function renderFindingCard(f) {
  const sevLbl = AUDIT_SEVERITY_LABELS[f.severity] || f.severity;
  const ruleObj = AUDIT_RULES_MAP.get(f.ruleId);
  const pillCls = f.severity === 'critical' || f.severity === 'high'
    ? 'pill-bad'
    : f.severity === 'medium'
      ? 'pill-warn'
      : 'pill-info';
  return `
    <article class="audit-card audit-sev-${esc(f.severity)} ${f.isDismissed ? 'is-dismissed' : ''}" data-aud-card="${esc(f.id)}">
      <div class="audit-card-head">
        <div class="audit-card-title">
          <span class="pill ${pillCls}">${esc(sevLbl)}</span>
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
}

function renderLoadingMarkup() {
  return `
    <div class="panel audit-loading" role="status" aria-live="polite">
      ${renderVideoLoaderHtml({ size: 'md' })}
      <span class="small muted">در حال بررسی ۱۲ قانون روی سفارش‌ها و کاتالوگ...</span>
    </div>`;
}

function filterFindings(report) {
  const sourceList = panelState.showDismissed ? report.findings : report.activeFindings;
  if (panelState.severity === 'all' && panelState.ruleId === 'all') return sourceList;
  const out = [];
  for (let i = 0; i < sourceList.length; i += 1) {
    const f = sourceList[i];
    if (panelState.severity !== 'all' && f.severity !== panelState.severity) continue;
    if (panelState.ruleId !== 'all' && f.ruleId !== panelState.ruleId) continue;
    out.push(f);
  }
  return out;
}

function renderRuleOptionsHtml(report) {
  const byRule = report?.byRule || null;
  const allOpt = `<option value="all"${panelState.ruleId === 'all' ? ' selected' : ''}>همه ۱۲ قانون</option>`;
  const ruleOpts = AUDIT_RULES.map((r) => {
    const cntSuffix = byRule ? ` (${faNumber(byRule[r.id] || 0)})` : '';
    return `<option value="${esc(r.id)}"${panelState.ruleId === r.id ? ' selected' : ''}>${esc(r.title)}${cntSuffix}</option>`;
  }).join('');
  return allOpt + ruleOpts;
}

function buildFindingsListHtml(report, filtered, visibleCount = AUDIT_PAGE_SIZE) {
  if (!filtered.length) {
    return `<div class="panel empty-state">
      ${report.totalActive === 0 ? '✅ مورد مشکوک یا خطای حسابداری با تنظیمات فعلی پیدا نشد.' : 'موردی با این فیلتر یافت نشد.'}
    </div>`;
  }
  const initialShown = Math.min(filtered.length, Math.max(AUDIT_PAGE_SIZE, visibleCount));
  const initialSlice = filtered.slice(0, initialShown);
  const cardsHtml = initialSlice.map(renderFindingCard).join('');
  const footerHtml = renderLoadMoreFooter({
    buttonId: 'aud-load-more',
    shown: initialSlice.length,
    total: filtered.length,
    step: AUDIT_PAGE_SIZE,
    btnClass: 'btn btn-sm btn-soft',
    wrapClass: 'audit-more-wrap',
  });
  return `<div class="audit-cards-wrap" id="aud-cards-wrap">${cardsHtml}</div>${footerHtml}`;
}

export function renderAccountingAuditPanel(container, shared) {
  if (!container) return;
  const { ctx, state, accData, omMap, role, actor } = shared;
  const isAdmin = checkIsAdmin(role);

  const prevMeta = containerStateMap.get(container);
  if (prevMeta?.abortController) prevMeta.abortController.abort();
  if (prevMeta?.cleanupLazy) prevMeta.cleanupLazy();

  const seq = (prevMeta?.seq || 0) + 1;
  const abortController = typeof AbortController === 'function' ? new AbortController() : null;
  const meta = {
    seq,
    abortController,
    cleanupLazy: null,
    report: null,
    findingsById: new Map(),
    filteredCount: 0,
  };
  containerStateMap.set(container, meta);

  const auditParams = {
    orders: state?.orders || [],
    accData,
    omMap,
    rev: state?.rev || 0,
    catalogVersion: getCatalogVersion(),
    accVersion: accRepo.version,
  };

  const cachedReport = getCachedAccountingAudit(auditParams);
  const s = cachedReport?.settings || normalizeAuditSettings(accData?.auditSettings);
  const t = s.thresholds;
  const enabledCount = cachedReport
    ? cachedReport.enabledCount
    : AUDIT_RULES.filter((r) => s.enabledRules[r.id] !== false).length;

  const initialFiltered = cachedReport ? filterFindings(cachedReport) : [];
  const criticalAndHigh = cachedReport ? (cachedReport.bySeverity.critical || 0) + (cachedReport.bySeverity.high || 0) : 0;

  container.innerHTML = `
    <div class="audit-panel">
      <div class="audit-kpis">
        <div class="audit-kpi-card">
          <span class="small muted">موارد نیازمند بررسی</span>
          <strong id="aud-kpi-active">${cachedReport ? faNumber(cachedReport.totalActive) : '...'}</strong>
        </div>
        <div class="audit-kpi-card is-alert">
          <span class="small muted">بحرانی و بالا</span>
          <strong id="aud-kpi-alert">${cachedReport ? faNumber(criticalAndHigh) : '...'}</strong>
        </div>
        <div class="audit-kpi-card">
          <span class="small muted">بررسی‌شده‌ها</span>
          <strong id="aud-kpi-dismissed">${cachedReport ? faNumber(cachedReport.totalDismissed) : '...'}</strong>
        </div>
        <div class="audit-kpi-card">
          <span class="small muted">قوانین فعال</span>
          <strong id="aud-kpi-enabled">${faNumber(enabledCount)} از ${faNumber(AUDIT_RULES.length)}</strong>
        </div>
      </div>

      <section class="panel pad-sm">
        <div class="audit-filters">
          <select class="select" id="aud-flt-sev" aria-label="فیلتر شدت">
            <option value="all"${panelState.severity === 'all' ? ' selected' : ''}>همه سطوح شدت</option>
            ${Object.entries(AUDIT_SEVERITY_LABELS).map(([k, lbl]) => `
              <option value="${esc(k)}"${panelState.severity === k ? ' selected' : ''}>${esc(lbl)}</option>`).join('')}
          </select>
          <select class="select" id="aud-flt-rule" aria-label="فیلتر قانون">
            ${renderRuleOptionsHtml(cachedReport)}
          </select>
          <label class="prod-check-row small">
            <input type="checkbox" id="aud-show-dis"${panelState.showDismissed ? ' checked' : ''} />
            <span>نمایش بررسی‌شده‌ها</span>
          </label>
          <button type="button" class="btn btn-sm btn-soft" id="aud-refresh-btn">↻ بازخوانی</button>
        </div>
      </section>

      <section class="audit-list" id="aud-list">
        ${cachedReport ? buildFindingsListHtml(cachedReport, initialFiltered) : renderLoadingMarkup()}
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

  const listEl = container.querySelector('#aud-list');
  const ruleSelectEl = container.querySelector('#aud-flt-rule');
  const kpiActiveEl = container.querySelector('#aud-kpi-active');
  const kpiAlertEl = container.querySelector('#aud-kpi-alert');
  const kpiDismissedEl = container.querySelector('#aud-kpi-dismissed');
  const kpiEnabledEl = container.querySelector('#aud-kpi-enabled');

  const updateKpisAndRules = (report) => {
    if (!report) return;
    const alertCnt = (report.bySeverity.critical || 0) + (report.bySeverity.high || 0);
    if (kpiActiveEl) kpiActiveEl.textContent = faNumber(report.totalActive);
    if (kpiAlertEl) kpiAlertEl.textContent = faNumber(alertCnt);
    if (kpiDismissedEl) kpiDismissedEl.textContent = faNumber(report.totalDismissed);
    if (kpiEnabledEl) kpiEnabledEl.textContent = `${faNumber(report.enabledCount)} از ${faNumber(report.rulesCount)}`;
    if (ruleSelectEl) ruleSelectEl.innerHTML = renderRuleOptionsHtml(report);
  };

  const renderFindingsListOnly = (visibleCount = AUDIT_PAGE_SIZE) => {
    const report = meta.report;
    if (!listEl || !report) return;
    if (meta.cleanupLazy) {
      meta.cleanupLazy();
      meta.cleanupLazy = null;
    }
    const filtered = filterFindings(report);
    const shownCount = Math.min(filtered.length, Math.max(AUDIT_PAGE_SIZE, visibleCount));
    meta.filteredCount = filtered.length;
    listEl.innerHTML = buildFindingsListHtml(report, filtered, shownCount);
    if (filtered.length > shownCount) {
      const wrap = listEl.querySelector('#aud-cards-wrap');
      meta.cleanupLazy = bindProgressiveList({
        root: listEl,
        buttonSelector: '#aud-load-more',
        items: filtered,
        initialShown: shownCount,
        step: AUDIT_PAGE_SIZE,
        onAppendSlice: (slice) => {
          if (wrap && typeof wrap.insertAdjacentHTML === 'function') {
            wrap.insertAdjacentHTML('beforeend', slice.map(renderFindingCard).join(''));
          }
        },
      });
    }
  };

  const applyReport = (report) => {
    meta.report = report;
    meta.findingsById = new Map();
    for (let i = 0; i < report.findings.length; i += 1) {
      const f = report.findings[i];
      meta.findingsById.set(f.id, f);
    }
    updateKpisAndRules(report);
    renderFindingsListOnly();
  };

  const runAsyncLoad = () => {
    const loadParams = {
      orders: state?.orders || [],
      accData,
      omMap,
      rev: state?.rev || 0,
      catalogVersion: getCatalogVersion(),
      accVersion: accRepo.version,
    };
    const refreshBtn = container.querySelector('#aud-refresh-btn');
    if (refreshBtn) refreshBtn.disabled = true;
    runAccountingAuditAsync(loadParams, {
      signal: abortController?.signal || null,
    })
      .then((report) => {
        if (!report) return;
        const latest = containerStateMap.get(container);
        if (!latest || latest.seq !== seq) return;
        if (container.isConnected === false) return;
        applyReport(report);
      })
      .catch(() => {
        const latest = containerStateMap.get(container);
        if (!latest || latest.seq !== seq) return;
        if (listEl) {
          listEl.innerHTML = '<div class="panel empty-state">خطا در اجرای کنترل و نظارت حسابداری. لطفاً دوباره بازخوانی کنید.</div>';
        }
      })
      .finally(() => {
        const latest = containerStateMap.get(container);
        if (latest && latest.seq === seq && refreshBtn) refreshBtn.disabled = false;
      });
  };

  const rerenderFull = () => renderAccountingAuditPanel(container, shared);

  if (cachedReport) {
    applyReport(cachedReport);
  } else {
    runAsyncLoad();
  }

  // فیلترها فقط لیست موجود در حافظه را بازفیلتر می‌کنند (بدون بازمحاسبه موتور)
  container.querySelector('#aud-flt-sev')?.addEventListener('change', (ev) => {
    panelState.severity = ev.target.value;
    renderFindingsListOnly();
  });
  ruleSelectEl?.addEventListener('change', (ev) => {
    panelState.ruleId = ev.target.value;
    renderFindingsListOnly();
  });
  container.querySelector('#aud-show-dis')?.addEventListener('change', (ev) => {
    panelState.showDismissed = Boolean(ev.target.checked);
    renderFindingsListOnly();
  });

  container.querySelector('#aud-refresh-btn')?.addEventListener('click', () => {
    clearAccountingAuditCache();
    if (listEl) listEl.innerHTML = renderLoadingMarkup();
    runAsyncLoad();
    showToast('در حال به‌روزرسانی بررسی حسابداری...', 'ok');
  });

  // Event delegation برای بررسی شد / بازگردانی بدون بازمحاسبه کل گزارش
  listEl?.addEventListener('click', (ev) => {
    const target = ev.target?.closest?.('[data-aud-dismiss], [data-aud-restore]');
    if (!target || !meta.report) return;

    const dismissId = target.dataset?.audDismiss;
    const restoreId = target.dataset?.audRestore;

    if (dismissId) {
      const f = meta.findingsById.get(dismissId);
      if (!f) return;
      target.disabled = true;
      const res = dismissAuditFinding(accData, f, { actor });
      if (!res.ok) {
        target.disabled = false;
        showToast(res.error, 'bad');
        return;
      }
      syncReportDismissState(meta.report, accData.auditSettings);
      updateKpisAndRules(meta.report);
      const card = target.closest('[data-aud-card]');
      if (panelState.showDismissed) {
        if (card) card.outerHTML = renderFindingCard(f);
      } else {
        card?.remove();
        const wrap = listEl.querySelector('#aud-cards-wrap');
        if (wrap && (wrap.children.length === 0 || listEl.querySelector('#aud-load-more'))) {
          renderFindingsListOnly(wrap.children.length);
        }
      }
      showToast('به‌عنوان بررسی‌شده ثبت شد.', 'ok');
      return;
    }

    if (restoreId) {
      const f = meta.findingsById.get(restoreId);
      if (!f) return;
      target.disabled = true;
      const res = restoreAuditFinding(accData, restoreId, { actor });
      if (!res.ok) {
        target.disabled = false;
        showToast(res.error, 'bad');
        return;
      }
      syncReportDismissState(meta.report, accData.auditSettings);
      updateKpisAndRules(meta.report);
      const card = target.closest('[data-aud-card]');
      if (card) card.outerHTML = renderFindingCard(f);
      showToast('مورد به فهرست فعال بازگردانده شد.', 'ok');
    }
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
    rerenderFull();
  });

  container.querySelector('#aud-reset-btn')?.addEventListener('click', () => {
    const res = resetAuditSettings(accData, { actor, isAdmin });
    if (!res.ok) {
      showToast(res.error, 'bad');
      return;
    }
    showToast('تنظیمات به مقدار پیش‌فرض بازنشانی شد.', 'ok');
    rerenderFull();
  });
}
