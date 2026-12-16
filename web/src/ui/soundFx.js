/**
 * موتور صدای تعاملی نرم و اختصاصی امپراطور چرم (Web Audio API · 100% آفلاین و سازگار با CSP)
 * - بدون نیاز به فایل صوتی خارجی یا لینک شبکه
 * - لحن صوتی مجزا و دلنشین برای هر نوع تعامل (دکمه، ناوبری، بازشدن پنجره، موفقیت، هشدار، ویجت شناور)
 * - قابل قطع و وصل فوری از منوی بیشتر (ذخیره در localStorage)
 */

const SOUND_PREF_KEY = 'emperor_ui_sound_v1';

let audioCtx = null;
let installed = false;
let lastPlayAt = 0;

export function isSoundEnabled() {
  try {
    const saved = window.localStorage.getItem(SOUND_PREF_KEY);
    if (saved === '0' || saved === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled) {
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function toggleSoundEnabled() {
  const next = !isSoundEnabled();
  setSoundEnabled(next);
  if (next) playUiSound('ok');
  return next;
}

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function tone(ctx, { freq = 520, endFreq = null, type = 'sine', start = 0, dur = 0.06, gain = 0.045 }) {
  const now = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
  }
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(gain, now + Math.min(0.012, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.015);
}

/**
 * پخش صدای تعاملی نرم متناسب با نوع عمل کاربر
 * @param {'tap'|'nav'|'open'|'close'|'ok'|'warn'|'toggle'|'radial'} kind
 */
export function playUiSound(kind = 'tap') {
  if (!isSoundEnabled()) return;
  const nowMs = Date.now();
  if (nowMs - lastPlayAt < 38) return;
  lastPlayAt = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    switch (kind) {
      case 'nav':
        // دو نت گرم و کوتاه برای جابه‌جایی بخش و تب
        tone(ctx, { freq: 523.25, endFreq: 587.33, type: 'triangle', start: 0, dur: 0.055, gain: 0.036 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.038, dur: 0.08, gain: 0.032 });
        break;
      case 'open':
        // آرپژ مخملی ملایم برای بازشدن شیت، منو و پنجره
        tone(ctx, { freq: 440, type: 'sine', start: 0, dur: 0.07, gain: 0.03 });
        tone(ctx, { freq: 554.37, type: 'sine', start: 0.04, dur: 0.08, gain: 0.028 });
        tone(ctx, { freq: 659.25, type: 'triangle', start: 0.08, dur: 0.11, gain: 0.024 });
        break;
      case 'close':
        // صدای نرم بسته شدن
        tone(ctx, { freq: 520, endFreq: 340, type: 'sine', start: 0, dur: 0.075, gain: 0.028 });
        break;
      case 'ok':
        // آکورد طلایی تأیید و ثبت موفق
        tone(ctx, { freq: 523.25, type: 'sine', start: 0, dur: 0.075, gain: 0.036 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.055, dur: 0.09, gain: 0.036 });
        tone(ctx, { freq: 783.99, type: 'triangle', start: 0.11, dur: 0.14, gain: 0.032 });
        break;
      case 'warn':
        // دو ضربه کوتاه و ملایم برای هشدار
        tone(ctx, { freq: 330, endFreq: 277, type: 'triangle', start: 0, dur: 0.08, gain: 0.038 });
        tone(ctx, { freq: 262, endFreq: 220, type: 'triangle', start: 0.095, dur: 0.1, gain: 0.034 });
        break;
      case 'radial':
        // باز شدن دایره‌ای ویجت شناور
        tone(ctx, { freq: 392, endFreq: 587.33, type: 'sine', start: 0, dur: 0.09, gain: 0.034 });
        tone(ctx, { freq: 783.99, type: 'sine', start: 0.055, dur: 0.1, gain: 0.026 });
        break;
      case 'toggle':
        // کلیک مکانیکی تمیز برای منوی کشویی و سوییچ
        tone(ctx, { freq: 680, endFreq: 860, type: 'triangle', start: 0, dur: 0.04, gain: 0.03 });
        break;
      case 'tap':
      default:
        // کلیک نرم و باکیفیت روی دکمه‌ها و کارت‌ها
        tone(ctx, { freq: 420, endFreq: 290, type: 'triangle', start: 0, dur: 0.045, gain: 0.032 });
        break;
    }
  } catch {
    // ignore browser audio restriction errors
  }
}

export function installGlobalUiSounds() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target?.closest?.(
        'button, a.btn, summary, .bnav-item, .nav-item, .mob-stab, .acc-mtab, .quick-tile, .old-menu-tile, .today-chat-card, .hc-dial, .hc-dpi, .kpi-card'
      );
      if (!target || target.disabled) return;
      if (target.id === 'more-sound-toggle') return; // خودش صدا را پخش می‌کند

      if (target.id === 'dialog-close-btn' || target.classList.contains('hc-dx')) {
        playUiSound('close');
      } else if (target.classList.contains('hc-dial')) {
        playUiSound(target.classList.contains('is-open') ? 'close' : 'radial');
      } else if (target.id === 'bnav-more-btn' || target.classList.contains('mob-kebab-btn') || target.id === 'btn-user-menu') {
        playUiSound('open');
      } else if (
        target.classList.contains('bnav-item') ||
        target.classList.contains('nav-item') ||
        target.classList.contains('mob-stab') ||
        target.classList.contains('acc-mtab') ||
        target.classList.contains('fp-tab-btn')
      ) {
        playUiSound('nav');
      } else if (target.type === 'submit' || target.classList.contains('btn-primary') || target.classList.contains('btn-gold')) {
        playUiSound('ok');
      } else {
        playUiSound('tap');
      }
    },
    true
  );

  document.addEventListener(
    'change',
    (e) => {
      const t = e.target;
      if (!t) return;
      if (t.tagName === 'SELECT' || t.type === 'checkbox' || t.type === 'radio') {
        playUiSound('toggle');
      }
    },
    true
  );
}
