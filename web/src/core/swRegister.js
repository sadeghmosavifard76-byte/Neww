/**
 * سرویس‌ورکر فقط در «برنامه‌ی نصب‌شده» (اپ اندروید یا نصب‌شده روی صفحه‌ی اصلی) فعال می‌شود
 * تا کد برنامه روی گوشی بماند و باز شدن سریع باشد؛ سایت داخل مرورگر دست‌نخورده می‌ماند.
 * نسخه‌ی جدید در پس‌زمینه کامل دانلود می‌شود و با دکمه‌ی «به‌روزرسانی» اعمال می‌شود.
 */

function isInstalledApp() {
  try {
    if (window.EmperorAndroid) return true;
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.navigator.standalone === true) return true;
    return localStorage.getItem('emperor_force_sw') === '1';
  } catch {
    return false;
  }
}

function showUpdateBanner(onApply) {
  if (document.getElementById('sw-update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'sw-update-banner';
  bar.className = 'sw-update-banner';
  bar.setAttribute('role', 'status');
  const txt = document.createElement('span');
  txt.textContent = '🔄 نسخه‌ی جدید برنامه آماده است';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'به‌روزرسانی';
  btn.addEventListener('click', () => {
    btn.disabled = true;
    btn.textContent = 'در حال به‌روزرسانی…';
    onApply();
  });
  const later = document.createElement('button');
  later.type = 'button';
  later.className = 'sw-update-later';
  later.textContent = 'بعداً';
  later.addEventListener('click', () => bar.remove());
  bar.append(txt, btn, later);
  document.body.appendChild(bar);
}

export function registerAppServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:' || !isInstalledApp()) return;

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  navigator.serviceWorker
    .register('/sw.js?v=9.3', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
      const offer = (worker) => {
        if (!navigator.serviceWorker.controller) return;
        showUpdateBanner(() => worker.postMessage('SKIP_WAITING'));
      };
      if (reg.waiting) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed') offer(w);
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    })
    .catch(() => {});
}
