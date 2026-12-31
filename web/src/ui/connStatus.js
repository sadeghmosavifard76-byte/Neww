/**
 * پنجره‌ی «وضعیت اتصال و به‌روز بودن»: آنلاین/آفلاین، آخرین همگام‌سازی، آخرین تغییر روی سرور،
 * نسخه‌ی برنامه و دکمه‌ی همگام‌سازی فوری (lazy)
 */
import { esc, hasPermission, sessionStore } from '../core/security.js';
import { openDialog, closeDialog, showToast, showBusy, hideBusy } from './feedback.js';
import { renderVideoLoaderHtml } from './loader.js';
import { getActiveAdapter, getSyncInfo } from '../services/backendAdapter.js';
import { isAutoPushOn, setAutoPush, isAutoPushForced } from '../services/liveSync.js';

let bootBuild = '';
let lastHealthOk = null;

function clockFa(ms) {
  try {
    return new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  } catch {
    return '';
  }
}

/** برچسب بالای صفحه: آنلاین/آفلاین/محلی + ساعت آخرین همگام‌سازی */
export async function paintConnBadge({ isLocal, cached, authed }) {
  const btn = document.getElementById('conn-status-btn');
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  const timeEl = document.getElementById('conn-time');
  if (!dot || !label) return;
  const last = getSyncInfo().lastSyncAt;
  const recentlySynced = Boolean(last && Date.now() - last < 2 * 60_000);
  if (cached) lastHealthOk = true; // رویداد همگام‌سازی موفق = سرور در دسترس است
  else {
    const hcOk = Boolean((await getActiveAdapter().healthCheck()).ok);
    lastHealthOk = hcOk || (authed && recentlySynced);
  }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false && !(authed && recentlySynced);
  let text = 'محلی';
  let shortTime = '';
  let title = 'حالت محلی (ذخیره روی دستگاه)';
  let cls = 'conn-dot';
  if (isLocal) {
    /* پیش‌فرض */
  } else if (offline || !lastHealthOk) {
    text = 'آفلاین';
    title = 'سرور در دسترس نیست — داده‌ها روی همین دستگاه می‌مانند و بعداً همگام می‌شوند';
    cls = 'conn-dot bad';
  } else if (!authed) {
    text = 'ورود';
    title = 'نیاز به ورود به حساب سرور';
    cls = 'conn-dot warn';
  } else {
    shortTime = last ? clockFa(last) : '';
    text = shortTime ? `آنلاین ${shortTime}` : 'آنلاین';
    title = shortTime ? `آنلاین — آخرین همگام‌سازی ساعت ${shortTime}` : 'آنلاین و متصل به سرور';
    if (last && Date.now() - last > 15 * 60000) {
      cls = 'conn-dot warn';
      title += ' (بیش از ۱۵ دقیقه پیش)';
    }
  }
  dot.className = cls;
  label.textContent = text;
  if (timeEl) {
    timeEl.textContent = shortTime;
    timeEl.hidden = !shortTime;
  }
  if (btn) {
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }
}

async function fetchVersion() {
  try {
    if (/(?:^|\.)github\.io$/i.test(window.location?.hostname || '')) return null;
    const r = await fetch('/version.json', { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** نسخه‌ای که هنگام باز شدن برنامه اجرا شده (برای تشخیص «نسخه‌ی جدیدتر روی سرور») */
export async function noteBootBuild() {
  const v = await fetchVersion();
  if (v?.build) bootBuild = v.build;
}

async function runningBuild() {
  try {
    if (navigator.serviceWorker?.controller && window.caches) {
      const key = (await caches.keys()).find((k) => k.startsWith('emperor-app-'));
      if (key) return key.slice('emperor-app-'.length);
    }
  } catch {
    /* ignore */
  }
  return bootBuild;
}

function faDateTime(ms) {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return '';
  }
}

function ago(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return 'همین الان';
  if (m < 60) return `${m.toLocaleString('fa-IR')} دقیقه پیش`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h.toLocaleString('fa-IR')} ساعت پیش`;
  return `${Math.round(h / 24).toLocaleString('fa-IR')} روز پیش`;
}

const row = (icon, title, value, tone = '') =>
  `<div class="cs-row ${tone}"><span class="cs-ic" aria-hidden="true">${icon}</span><span class="cs-main"><strong>${esc(title)}</strong><small>${esc(value)}</small></span></div>`;

export function openConnStatusSheet(ctx) {
  const isLocal = ctx.store.getState().settings.backendMode !== 'rest';
  openDialog({
    title: '📶 وضعیت اتصال و به‌روز بودن',
    bottomSheet: true,
    html: `<div class="cs-sheet" id="cs-body"><div class="inline-busy">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال بررسی…' })}</div></div>`,
    onMount: (body) => {
      const box = body.querySelector('#cs-body');

      const render = async () => {
        const rows = [];
        if (isLocal) {
          rows.push(row('📱', 'حالت محلی', 'داده‌ها فقط روی همین دستگاه ذخیره می‌شوند و به سرور نمی‌روند.', 'warn'));
        } else {
          const t0 = performance.now();
          let ok = false;
          try {
            ok = Boolean((await getActiveAdapter().healthCheck()).ok);
          } catch {
            ok = false;
          }
          const ms = Math.round(performance.now() - t0);
          const offline = navigator.onLine === false;
          const authed = sessionStore.isAuthenticated();
          if (offline || !ok) {
            rows.push(row('🔴', 'آفلاین', 'سرور در دسترس نیست. کارها روی گوشی ذخیره می‌شوند و بعد از اتصال همگام می‌شوند.', 'bad'));
          } else if (!authed) {
            rows.push(row('🟡', 'آنلاین ولی وارد نشده‌اید', 'برای همگام‌سازی باید وارد حساب شوید.', 'warn'));
          } else {
            rows.push(row('🟢', 'آنلاین', `سرور پاسخ می‌دهد (${ms.toLocaleString('fa-IR')} میلی‌ثانیه)`, 'ok'));
          }
          const info = getSyncInfo();
          rows.push(
            row(
              '🔄',
              'آخرین همگام‌سازی این دستگاه',
              info.lastSyncAt ? `${faDateTime(info.lastSyncAt)} (${ago(info.lastSyncAt)})` : 'هنوز انجام نشده',
              info.lastSyncAt && Date.now() - info.lastSyncAt > 15 * 60000 ? 'warn' : ''
            )
          );
          rows.push(
            row('🗄️', 'آخرین تغییر داده روی سرور', info.serverDataAt ? `${faDateTime(info.serverDataAt)} (${ago(info.serverDataAt)})` : 'نامشخص')
          );
        }

        const v = await fetchVersion();
        const run = await runningBuild();
        let newer = false;
        if (v?.builtAt) {
          newer = Boolean(run && v.build && run !== v.build);
          rows.push(
            row(
              newer ? '🆕' : '✅',
              newer ? 'نسخهٔ جدید برنامه آماده است' : 'برنامه به‌روز است',
              `آخرین به‌روزرسانی سرور: ${faDateTime(v.builtAt)}`,
              newer ? 'warn' : ''
            )
          );
        }

        const admin = hasPermission(ctx.store.getRoleState(), 'data.view');
        box.innerHTML = `
          <div class="cs-list">${rows.join('')}</div>
          <div class="cs-actions">
            ${isLocal ? '' : '<button type="button" class="btn btn-primary" id="cs-sync">🔄 همگام‌سازی حالا</button>'}
            ${
              isLocal
                ? ''
                : isAutoPushForced()
                  ? '<div class="cs-readonly-row">🔄 <strong>همگام‌سازی خودکار:</strong> <span>همیشه روشن</span></div>'
                  : `<label class="cs-toggle"><input type="checkbox" id="cs-autopush" ${isAutoPushOn() ? 'checked' : ''} /> <span>ارسال خودکار تغییرات این دستگاه به سرور<small>دریافت از سرور همیشه هر ۳۰ ثانیه خودکار است.</small></span></label>`
            }
            ${newer ? '<button type="button" class="btn btn-primary" id="cs-reload">⬆️ بارگذاری نسخهٔ جدید</button>' : ''}
            ${admin ? '<button type="button" class="btn btn-ghost" id="cs-settings">⚙️ تنظیمات اتصال</button>' : ''}
          </div>`;
        box.querySelector('#cs-sync')?.addEventListener('click', async (e) => {
          const b = e.currentTarget;
          b.textContent = 'در حال همگام‌سازی…';
          showBusy('در حال همگام‌سازی…', b);
          try {
            const res = await getActiveAdapter().pull({});
            showToast(res?.unchanged ? 'اطلاعات این دستگاه به‌روز است.' : 'همگام‌سازی انجام شد.', 'ok');
          } catch (err) {
            showToast(`همگام‌سازی نشد: ${err?.message || 'خطا'}`, 'error');
          } finally {
            hideBusy(b);
          }
          ctx.actions.refreshConnectionBadge?.();
          render();
        });
        box.querySelector('#cs-autopush')?.addEventListener('change', (e) => {
          setAutoPush(e.target.checked);
          showToast(e.target.checked ? 'ارسال خودکار روشن شد.' : 'ارسال خودکار خاموش شد.', 'ok');
        });
        box.querySelector('#cs-reload')?.addEventListener('click', async (e) => {
          const b = e.currentTarget;
          showBusy('در حال بارگذاری نسخهٔ جدید…', b);
          try {
            const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
            await Promise.all(regs.map((r) => r.update().catch(() => {})));
            const waiting = regs.find((r) => r.waiting);
            if (waiting) {
              waiting.waiting.postMessage('SKIP_WAITING');
              return;
            }
          } catch {
            /* ignore */
          } finally {
            hideBusy(b);
          }
          window.location.reload();
        });
        box.querySelector('#cs-settings')?.addEventListener('click', () => {
          closeDialog();
          setTimeout(() => ctx.actions.openDataBackupSection?.('status'), 60);
        });
      };
      render();
    },
  });
}
