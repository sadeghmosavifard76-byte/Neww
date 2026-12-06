/**
 * اسکنر بارکد و QR با دوربین مرورگر (getUserMedia + BarcodeDetector)
 * با Fallback کامل برای اسکنر USB/بلوتوث و ورود دستی در مرورگرهای بدون پشتیبانی BarcodeDetector
 */

import { esc } from '../core/security.js';
import { toLatinDigits } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';

export function isCameraScanSupported() {
  return Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);
}

export function isNativeBarcodeDetectorSupported() {
  return typeof globalThis.BarcodeDetector === 'function';
}

/**
 * باز کردن مودال اسکنر بارکد / QR
 * @param {{ title?: string, hint?: string, onDetected: (code: string) => void }} options
 */
export function openCameraScannerModal({
  title = '📷 اسکن بارکد / QR',
  hint = 'دوربین را روی بارکد ۲۴ رقمی پست یا برچسب QR بگیرید؛ یا با اسکنر USB/دستی وارد کنید.',
  onDetected,
} = {}) {
  const hasCam = isCameraScanSupported();
  const hasDetector = isNativeBarcodeDetectorSupported();

  let stream = null;
  let rafId = 0;
  let stopped = false;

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

  openDialog({
    title,
    html: `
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
    `,
    onMount(body, close) {
      const videoEl = body.querySelector('#cam-video');
      const statusPill = body.querySelector('#cam-status-pill');
      const manualInput = body.querySelector('#cam-manual-in');

      const dialogEl = body.closest('dialog');
      dialogEl?.addEventListener('close', stopCamera, { once: true });

      const deliver = (rawVal) => {
        const cleaned = toLatinDigits(String(rawVal || '')).trim();
        if (!cleaned) return;
        stopCamera();
        close();
        onDetected?.(cleaned);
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
                  showToast('بارکد با موفقیت اسکن شد ✔', 'ok');
                  deliver(first.rawValue);
                  return;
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

      body.querySelector('#cam-retry-btn')?.addEventListener('click', startCamera);
      body.querySelector('#cam-manual-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = manualInput?.value.trim();
        if (!val) {
          showToast('ابتدا بارکد یا کد را وارد کنید.', 'warn');
          return;
        }
        deliver(val);
      });

      if (hasCam) startCamera();
      setTimeout(() => manualInput?.focus(), 80);
    },
  });
}
