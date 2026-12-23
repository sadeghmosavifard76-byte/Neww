/**
 * موتور صدای رسمی و تعاملی «امپراطور چرم» (فایل‌های MP3 رسمی + جایگزین AudioContext)
 * - نگاشت رویدادها به ۱۰ فایل رسمی داخل web/assets/sounds/ (کاملاً آفلاین و سازگار با CSP)
 * - تکرار زنگ تماس (call) با پخش دوباره‌ی خودکار روی رویداد ended (بدون loop برای جلوگیری از وقفه‌ی mp3)
 * - صداهای ساخته‌شده با AudioContext فقط به‌عنوان جایگزین در صورت بارگذاری‌نشدن فایل صوتی
 * - کنترل روشن/خاموش و حجم صدا در localStorage + مدیریت محدودیت autoplay مرورگر و WebView
 */

const SOUND_PREF_KEY = 'emperor_ui_sound_v1';
const SOUND_VOL_KEY = 'emperor_ui_sound_vol_v1';
const SOUND_BASE = './assets/sounds/';

export const OFFICIAL_SOUND_FILES = Object.freeze({
  call: `${SOUND_BASE}call.mp3`,
  private_message: `${SOUND_BASE}private_message.mp3`,
  group_message: `${SOUND_BASE}group_message.mp3`,
  announcement: `${SOUND_BASE}announcement.mp3`,
  warning: `${SOUND_BASE}warning.mp3`,
  reminder: `${SOUND_BASE}reminder.mp3`,
  order_new: `${SOUND_BASE}order_new.mp3`,
  order_approved: `${SOUND_BASE}order_approved.mp3`,
  payment: `${SOUND_BASE}payment.mp3`,
  support: `${SOUND_BASE}support.mp3`,
});

export const EVENT_SOUND_MAP = Object.freeze({
  // تماس ورودی
  call: 'call',
  incoming_call: 'call',
  // پیام خصوصی
  private_message: 'private_message',
  dm: 'private_message',
  chat_dm: 'private_message',
  // پیام گروهی
  group_message: 'group_message',
  chat_group: 'group_message',
  team_chat: 'group_message',
  // اعلامیه و اعلان همگانی
  announcement: 'announcement',
  broadcast: 'announcement',
  // اخطار و خطا و هشدارهای ناظر
  warning: 'warning',
  warn: 'warning',
  error: 'warning',
  alert: 'warning',
  supervisor_alert: 'warning',
  // یادآور چک و قسط و پیگیری و گزارش تماس
  reminder: 'reminder',
  cheque_reminder: 'reminder',
  installment_reminder: 'reminder',
  followup: 'reminder',
  call_report: 'reminder',
  // ثبت سفارش
  order_new: 'order_new',
  // تأیید سفارش
  order_approved: 'order_approved',
  // دریافت پول و تسویه
  payment: 'payment',
  settlement: 'payment',
  // درخواست پشتیبانی
  support: 'support',
  support_request: 'support',
});

let audioCtx = null;
let installed = false;
let unlocked = false;
let lastPlayAt = 0;
let activeCallAudio = null;
let callRinging = false;
let callRetryTimer = null;
const audioCache = new Map();
const failedFiles = new Set();

export function resolveEventSoundKey(eventName) {
  const key = String(eventName || '').trim().toLowerCase();
  return EVENT_SOUND_MAP[key] || null;
}

export function resolveEventSoundUrl(eventName) {
  const key = resolveEventSoundKey(eventName);
  return key ? OFFICIAL_SOUND_FILES[key] : null;
}

let memEnabled = null;
let memVolume = 0.9;

export function isSoundEnabled() {
  try {
    const saved = window.localStorage.getItem(SOUND_PREF_KEY);
    if (saved === '0' || saved === 'false') return false;
    if (saved === '1' || saved === 'true') return true;
  } catch {
    // ignore
  }
  return memEnabled === null ? true : memEnabled;
}

export function setSoundEnabled(enabled) {
  memEnabled = Boolean(enabled);
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
  if (!enabled) stopAllEventSounds();
}

export function getSoundVolume() {
  try {
    const raw = window.localStorage.getItem(SOUND_VOL_KEY);
    if (raw !== null && raw !== '' && Number.isFinite(Number(raw))) {
      return Math.min(1, Math.max(0, Number(raw)));
    }
  } catch {
    // ignore
  }
  return memVolume;
}

export function setSoundVolume(vol) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(Number(vol)) ? Number(vol) : 0.9));
  memVolume = clamped;
  try {
    window.localStorage.setItem(SOUND_VOL_KEY, String(clamped));
  } catch {
    // ignore
  }
  if (activeCallAudio) {
    try {
      activeCallAudio.volume = clamped;
    } catch {
      // ignore
    }
  }
  return clamped;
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

function unlockAudioOnGesture() {
  if (unlocked) return;
  unlocked = true;
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

function tone(ctx, { freq = 520, endFreq = null, type = 'sine', start = 0, dur = 0.06, gain = 0.045 }) {
  const vol = getSoundVolume();
  if (vol <= 0) return;
  const scaledGain = Math.max(0.0002, gain * vol);
  const now = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
  }
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(scaledGain, now + Math.min(0.012, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.015);
}

function playSynthFallback(soundKey) {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    switch (soundKey) {
      case 'call':
        tone(ctx, { freq: 659.25, type: 'sine', start: 0, dur: 0.22, gain: 0.06 });
        tone(ctx, { freq: 880, type: 'sine', start: 0.24, dur: 0.24, gain: 0.055 });
        break;
      case 'private_message':
      case 'group_message':
      case 'support':
        tone(ctx, { freq: 587.33, type: 'sine', start: 0, dur: 0.08, gain: 0.04 });
        tone(ctx, { freq: 783.99, type: 'triangle', start: 0.06, dur: 0.11, gain: 0.036 });
        break;
      case 'announcement':
      case 'reminder':
        tone(ctx, { freq: 523.25, type: 'triangle', start: 0, dur: 0.09, gain: 0.04 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.08, dur: 0.13, gain: 0.038 });
        break;
      case 'order_new':
      case 'order_approved':
      case 'payment':
        tone(ctx, { freq: 523.25, type: 'sine', start: 0, dur: 0.075, gain: 0.036 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.055, dur: 0.09, gain: 0.036 });
        tone(ctx, { freq: 783.99, type: 'triangle', start: 0.11, dur: 0.14, gain: 0.032 });
        break;
      case 'warning':
      case 'warn':
        tone(ctx, { freq: 330, endFreq: 277, type: 'triangle', start: 0, dur: 0.08, gain: 0.042 });
        tone(ctx, { freq: 262, endFreq: 220, type: 'triangle', start: 0.095, dur: 0.1, gain: 0.038 });
        break;
      case 'nav':
        tone(ctx, { freq: 523.25, endFreq: 587.33, type: 'triangle', start: 0, dur: 0.055, gain: 0.036 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.038, dur: 0.08, gain: 0.032 });
        break;
      case 'open':
        tone(ctx, { freq: 440, type: 'sine', start: 0, dur: 0.07, gain: 0.03 });
        tone(ctx, { freq: 554.37, type: 'sine', start: 0.04, dur: 0.08, gain: 0.028 });
        tone(ctx, { freq: 659.25, type: 'triangle', start: 0.08, dur: 0.11, gain: 0.024 });
        break;
      case 'close':
        tone(ctx, { freq: 520, endFreq: 340, type: 'sine', start: 0, dur: 0.075, gain: 0.028 });
        break;
      case 'ok':
        tone(ctx, { freq: 523.25, type: 'sine', start: 0, dur: 0.075, gain: 0.036 });
        tone(ctx, { freq: 659.25, type: 'sine', start: 0.055, dur: 0.09, gain: 0.036 });
        tone(ctx, { freq: 783.99, type: 'triangle', start: 0.11, dur: 0.14, gain: 0.032 });
        break;
      case 'radial':
        tone(ctx, { freq: 392, endFreq: 587.33, type: 'sine', start: 0, dur: 0.09, gain: 0.034 });
        tone(ctx, { freq: 783.99, type: 'sine', start: 0.055, dur: 0.1, gain: 0.026 });
        break;
      case 'toggle':
        tone(ctx, { freq: 680, endFreq: 860, type: 'triangle', start: 0, dur: 0.04, gain: 0.03 });
        break;
      case 'tap':
      default:
        tone(ctx, { freq: 420, endFreq: 290, type: 'triangle', start: 0, dur: 0.045, gain: 0.032 });
        break;
    }
    return true;
  } catch {
    return false;
  }
}

function getOrCreateAudio(soundKey, { AudioCtor = typeof window !== 'undefined' ? window.Audio : null } = {}) {
  const url = OFFICIAL_SOUND_FILES[soundKey];
  if (!url || !AudioCtor || failedFiles.has(soundKey)) return null;
  let audio = audioCache.get(soundKey);
  if (!audio) {
    try {
      audio = new AudioCtor(url);
      audio.preload = 'auto';
      // هرگز loop=true نگذارید (mp3 در تکرار loop یک وقفه‌ی کوچک دارد)
      audio.loop = false;
      audio.addEventListener?.('error', () => {
        failedFiles.add(soundKey);
        audioCache.delete(soundKey);
      });
      audioCache.set(soundKey, audio);
    } catch {
      failedFiles.add(soundKey);
      return null;
    }
  }
  return audio;
}

/**
 * پخش صدای رسمی یکی از رویدادهای برنامه از فایل MP3 با جایگزین AudioContext
 */
export function playEventSound(eventName, { AudioCtor } = {}) {
  const soundKey = resolveEventSoundKey(eventName);
  if (!soundKey || !isSoundEnabled()) return false;
  const vol = getSoundVolume();
  if (vol <= 0) return false;

  if (soundKey === 'call') {
    return startCallRingtone({ AudioCtor });
  }

  const audio = getOrCreateAudio(soundKey, { AudioCtor });
  if (!audio) return playSynthFallback(soundKey);

  try {
    audio.volume = vol;
    audio.loop = false;
    audio.currentTime = 0;
    const p = audio.play?.();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        if (err?.name === 'NotAllowedError') return; // محدودیت autoplay مرورگر/WebView
        failedFiles.add(soundKey);
        playSynthFallback(soundKey);
      });
    }
    return true;
  } catch {
    return playSynthFallback(soundKey);
  }
}

/**
 * شروع زنگ تماس ورودی: تکرار خودکار روی رویداد ended (بدون loop) تا زمانی که stopCallRingtone صدا زده شود
 */
export function startCallRingtone({ AudioCtor } = {}) {
  if (!isSoundEnabled() || getSoundVolume() <= 0) return false;
  if (callRinging) return true;
  callRinging = true;

  const audio = getOrCreateAudio('call', { AudioCtor });
  if (!audio) {
    const tick = () => {
      if (!callRinging || !isSoundEnabled()) return;
      playSynthFallback('call');
      callRetryTimer = setTimeout(tick, 1400);
    };
    tick();
    return true;
  }

  activeCallAudio = audio;
  const onEnded = () => {
    if (!callRinging || !isSoundEnabled()) return;
    try {
      audio.currentTime = 0;
      audio.volume = getSoundVolume();
      const p = audio.play?.();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch {
      // ignore
    }
  };
  audio.__empCallEnded = onEnded;
  audio.loop = false;
  audio.removeEventListener?.('ended', onEnded);
  audio.addEventListener?.('ended', onEnded);

  try {
    audio.volume = getSoundVolume();
    audio.currentTime = 0;
    const p = audio.play?.();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        if (err?.name === 'NotAllowedError') return;
        if (callRinging) playSynthFallback('call');
      });
    }
  } catch {
    playSynthFallback('call');
  }
  return true;
}

/**
 * قطع فوری زنگ تماس ورودی (پس از پاسخ یا رد تماس)
 */
export function stopCallRingtone() {
  callRinging = false;
  if (callRetryTimer !== null) {
    clearTimeout(callRetryTimer);
    callRetryTimer = null;
  }
  if (activeCallAudio) {
    try {
      if (activeCallAudio.__empCallEnded) {
        activeCallAudio.removeEventListener?.('ended', activeCallAudio.__empCallEnded);
      }
      activeCallAudio.pause?.();
      activeCallAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeCallAudio = null;
  }
}

export function isCallRingtoneActive() {
  return callRinging;
}

export function stopAllEventSounds() {
  stopCallRingtone();
  for (const audio of audioCache.values()) {
    try {
      audio.pause?.();
      audio.currentTime = 0;
    } catch {
      // ignore
    }
  }
}

/**
 * پخش صدای تعاملی نرم متناسب با نوع عمل کاربر
 * @param {'tap'|'nav'|'open'|'close'|'ok'|'warn'|'toggle'|'radial'|string} kind
 */
export function playUiSound(kind = 'tap') {
  if (!isSoundEnabled()) return;
  const nowMs = Date.now();
  if (nowMs - lastPlayAt < 38) return;
  lastPlayAt = nowMs;

  if (EVENT_SOUND_MAP[kind]) {
    playEventSound(kind);
    return;
  }
  playSynthFallback(kind);
}

export function installGlobalUiSounds() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener('pointerdown', unlockAudioOnGesture, { once: true, passive: true });
  document.addEventListener('keydown', unlockAudioOnGesture, { once: true, passive: true });

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target?.closest?.(
        'button, a.btn, summary, .bnav-item, .nav-item, .mob-stab, .acc-mtab, .quick-tile, .old-menu-tile, .today-chat-card, .hc-dial, .hc-dpi, .kpi-card'
      );
      if (!target || target.disabled) return;
      if (target.id === 'more-sound-toggle') return;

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
