/**
 * اسکنر بارکد و QR با دوربین مرورگر (getUserMedia + BarcodeDetector)
 * با Fallback کامل برای اسکنر USB/بلوتوث و ورود دستی در مرورگرهای بدون پشتیبانی BarcodeDetector
 *
 * نکته معماری مهم:
 * این ماژول از یک <dialog id="scanner-dialog"> مستقل در لایه بالاتر استفاده می‌کند
 * تا هرگز محتوای #app-dialog (مثل فرم ثبت سفارش) را بازنویسی یا بسته نکند!
 */

import { esc } from '../core/security.js';
import { toLatinDigits, faNumber } from '../core/jalali.js';
import { showToast } from '../ui/feedback.js';

export function isCameraScanSupported() {
  return Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);
}

export function isNativeBarcodeDetectorSupported() {
  return typeof globalThis.BarcodeDetector === 'function';
}

function getOrCreateScannerDialog() {
  let dlg = document.getElementById('scanner-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'scanner-dialog';
    dlg.className = 'app-dialog scanner-dialog';
    dlg.setAttribute('aria-modal', 'true');
    dlg.innerHTML = `
      <div class="dialog-header">
        <h2 id="scanner-dialog-title">📷 اسکن بارکد / QR</h2>
        <button type="button" class="icon-btn" id="scanner-dialog-close" aria-label="بستن اسکنر">✕</button>
      </div>
      <div class="dialog-body" id="scanner-dialog-body"></div>
    `;
    document.body.appendChild(dlg);
  }
  return dlg;
}

/**
 * باز کردن مودال مستقل اسکنر بارکد / QR (بدون بستن یا بازنویسی مودال والد)
 * @param {{ title?: string, hint?: string, continuous?: boolean, onDetected: (code: string, meta?: { continuous: boolean }) => void, onClose?: () => void }} options
 */
export function openCameraScannerModal({
  title = '📷 اسکن بارکد / QR',
  hint = 'دوربین را روی بارکد ۲۴ رقمی پست یا برچسب QR بگیرید؛ یا با اسکنر USB/دستی وارد کنید.',
  continuous = false,
  onDetected,
  onClose,
} = {}) {
  const hasCam = isCameraScanSupported();
  const hasDetector = isNativeBarcodeDetectorSupported();

  const dlg = getOrCreateScannerDialog();
  const titleEl = dlg.querySelector('#scanner-dialog-title');
  const body = dlg.querySelector('#scanner-dialog-body');
  const closeBtn = dlg.querySelector('#scanner-dialog-close');

  let stream = null;
  let rafId = 0;
  let stopped = false;
  let continuousMode = Boolean(continuous);
  let lastScanCode = '';
  let lastScanAt = 0;
  let scanCount = 0;

  const stopCamera = () => {
    stopped = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      stream = null;
    }
  };

  const closeScanner = () => {
    stopCamera();
    if (dlg.open) dlg.close();
    onClose?.();
  };

  if (titleEl) titleEl.textContent = title;
  if (body) {
    body.innerHTML = `
      <div class="stack">
        <p class="small muted">${esc(hint)}</p>
        <div id="cam-status-box" class="toolbar justify-between">
          <span class="pill ${hasCam && hasDetector ? 'pill-info' : 'pill-warn'}" id="cam-status-pill">
            ${
              !hasCam
                ? 'دوربین در دسترس نیست — حالت دستی/اسکنر USB فعال است'
                : !hasDetector
                  ? 'مرورگر شما BarcodeDetector ندارد — از اسکنر USB یا کادر دستی استفاده کنید'
                  : 'در حال روشن کردن دوربین...'
            }
          </span>
          ${hasCam ? '<button type="button" class="btn btn-sm" id="cam-retry-btn">🔄 تلاش مجدد دوربین</button>' : ''}
        </div>

        ${hasCam ? '<video id="cam-video" class="scan-video" autoplay playsinline muted></video>' : ''}

        <label class="tool-toggle">
          <span>اسکن پشت‌سرهم (بسته نشدن اسکنر بعد از هر بارکد)</span>
          <input type="checkbox" id="cam-continuous-chk" ${continuousMode ? 'checked' : ''} />
        </label>

        <div id="cam-scan-history" class="small muted" hidden></div>

        <form id="cam-manual-form" class="panel pad-sm stack">
          <label class="field">
            <span>ورود مستقیم یا اسکن با بارکدخوان USB / بلوتوث (Enter بزنید)</span>
            <div class="toolbar">
              <input class="input ltr mono flex-1" id="cam-manual-in" autocomplete="off" placeholder="شماره بارکد یا کد سفارش (مثلاً 1001 یا بارکد ۲۴ رقمی)" />
              <button type="submit" class="btn btn-primary btn-sm">✓ تأیید کد</button>
            </div>
          </label>
        </form>
      </div>
    `;
  }

  const videoEl = body?.querySelector('#cam-video');
  const statusPill = body?.querySelector('#cam-status-pill');
  const manualInput = body?.querySelector('#cam-manual-in');
  const contChk = body?.querySelector('#cam-continuous-chk');
  const historyEl = body?.querySelector('#cam-scan-history');

  const onBackdropClick = (e) => {
    if (e.target === dlg) closeScanner();
  };
  const onDlgClose = () => {
    stopCamera();
    dlg.removeEventListener('click', onBackdropClick);
    closeBtn?.removeEventListener('click', closeScanner);
  };

  closeBtn?.addEventListener('click', closeScanner);
  dlg.addEventListener('click', onBackdropClick);
  dlg.addEventListener('close', onDlgClose, { once: true });

  contChk?.addEventListener('change', () => {
    continuousMode = Boolean(contChk.checked);
  });

  const deliver = (rawVal) => {
    const cleaned = toLatinDigits(String(rawVal || '')).trim();
    if (!cleaned) return;
    const now = Date.now();
    if (cleaned === lastScanCode && now - lastScanAt < 950) return;
    lastScanCode = cleaned;
    lastScanAt = now;
    scanCount += 1;

    if (continuousMode) {
      if (historyEl) {
        historyEl.hidden = false;
        historyEl.textContent = `آخرین بارکد ثبت‌شده (${faNumber(scanCount)}): ${cleaned}`;
      }
      if (manualInput) {
        manualInput.value = '';
        manualInput.focus();
      }
      onDetected?.(cleaned, { continuous: true });
      showToast(`بارکد ${faNumber(scanCount)} ثبت شد — آماده اسکن بعدی ✔`, 'ok', 1800);
      return;
    }

    closeScanner();
    onDetected?.(cleaned, { continuous: false });
  };

  const startCamera = async () => {
    if (!hasCam || !videoEl) return;
    stopCamera();
    stopped = false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (stopped) {
        stopCamera();
        return;
      }
      videoEl.srcObject = stream;
      await videoEl.play().catch(() => {});

      if (!hasDetector) {
        if (statusPill) {
          statusPill.className = 'pill pill-warn';
          statusPill.textContent = 'دوربین روشن است، اما این مرورگر خوانش خودکار بارکد ندارد — کد را پایین وارد کنید';
        }
        return;
      }

      if (statusPill) {
        statusPill.className = 'pill pill-ok';
        statusPill.textContent = 'دوربین آماده است — بارکد یا QR را مقابل کادر بگیرید';
      }

      const detector = new globalThis.BarcodeDetector({
        formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'],
      });

      const scanLoop = async () => {
        if (stopped) return;
        try {
          if (videoEl.readyState >= 2) {
            const hits = await detector.detect(videoEl);
            const first = hits?.find((h) => h?.rawValue);
            if (first?.rawValue) {
              if (!continuousMode) {
                showToast('بارکد با موفقیت اسکن شد ✔', 'ok');
              }
              deliver(first.rawValue);
              if (!continuousMode) return;
            }
          }
        } catch {
          // ignore transient frame error
        }
        if (!stopped) rafId = requestAnimationFrame(scanLoop);
      };
      rafId = requestAnimationFrame(scanLoop);
    } catch (err) {
      if (statusPill) {
        statusPill.className = 'pill pill-warn';
        statusPill.textContent =
          err?.name === 'NotAllowedError'
            ? 'دسترسی دوربین رد شد — می‌توانید از اسکنر USB یا کادر دستی استفاده کنید'
            : 'دوربین در دسترس نیست — از اسکنر USB یا کادر دستی استفاده کنید';
      }
    }
  };

  body?.querySelector('#cam-retry-btn')?.addEventListener('click', startCamera);
  body?.querySelector('#cam-manual-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const val = manualInput?.value.trim();
    if (!val) {
      showToast('ابتدا بارکد یا کد را وارد کنید.', 'warn');
      return;
    }
    deliver(val);
  });

  if (!dlg.open) dlg.showModal();
  if (hasCam) startCamera();
  window.setTimeout(() => manualInput?.focus(), 80);
}
