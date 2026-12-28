/**
 * رمزگذاری و رمزگشایی سمت کلاینت بکاپ کامل (Lazy-loaded فقط با import())
 * الگوریتم: AES-GCM 256 + کلید مشتق‌شده با PBKDF2-SHA256 (۲۰۰٬۰۰۰ تکرار)
 * هیچ کلید یا گذرواژه‌ای ذخیره، لاگ یا داخل پاکت خروجی قرار نمی‌گیرد.
 */

export const ENC_FULL_BACKUP_FORMAT = 'emperor-enc-full-backup';
export const ENC_FULL_BACKUP_VERSION = 1;
export const ENC_FULL_BACKUP_KDF = 'PBKDF2-SHA256';
export const ENC_FULL_BACKUP_ITERATIONS = 200_000;
export const ENC_MIN_PASSWORD_LEN = 8;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const WRONG_PASS_OR_CORRUPT_MSG = 'گذرواژه اشتباه است یا فایل آسیب دیده است.';

function getSubtleCrypto() {
  const c = globalThis.crypto;
  if (!c?.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('مرورگر یا محیط فعلی از رمزنگاری امن (Web Crypto) پشتیبانی نمی‌کند.');
  }
  return c;
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || !b64.length) {
    throw new Error(WRONG_PASS_OR_CORRUPT_MSG);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(password, saltBytes, iterations) {
  const cryptoApi = getSubtleCrypto();
  const enc = new TextEncoder();
  const passBytes = enc.encode(password);
  let keyMaterial = null;
  try {
    keyMaterial = await cryptoApi.subtle.importKey(
      'raw',
      passBytes,
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return await cryptoApi.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } finally {
    passBytes.fill(0);
    keyMaterial = null;
  }
}

export function isEncryptedFullBackupEnvelope(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.format === ENC_FULL_BACKUP_FORMAT
  );
}

/**
 * رمزگذاری متن JSON بکاپ کامل با گذرواژه (حداقل ۸ نویسه).
 * خروجی پاکت JSON دقیقاً مطابق استاندارد emperor-enc-full-backup است.
 */
export async function encryptBackupJson(jsonText, password) {
  if (typeof jsonText !== 'string' || !jsonText.length) {
    throw new Error('محتوای پشتیبان برای رمزگذاری خالی است.');
  }
  const pwd = typeof password === 'string' ? password : '';
  if (pwd.length < ENC_MIN_PASSWORD_LEN) {
    throw new Error('گذرواژه باید حداقل ۸ نویسه باشد.');
  }

  const cryptoApi = getSubtleCrypto();
  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  cryptoApi.getRandomValues(salt);
  cryptoApi.getRandomValues(iv);

  const key = await deriveAesKey(pwd, salt, ENC_FULL_BACKUP_ITERATIONS);
  const plainBytes = new TextEncoder().encode(jsonText);
  const cipherBuf = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes
  );
  plainBytes.fill(0);

  return {
    format: ENC_FULL_BACKUP_FORMAT,
    version: ENC_FULL_BACKUP_VERSION,
    kdf: ENC_FULL_BACKUP_KDF,
    iterations: ENC_FULL_BACKUP_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

/**
 * رمزگشایی پاکت emperor-enc-full-backup به متن JSON اصلی.
 * هرگونه رمز غلط یا دستکاری حتی یک بایت موجب پرتاب خطای فارسی روشن می‌شود.
 */
export async function decryptBackupJson(envelope, password) {
  const pwd = typeof password === 'string' ? password : '';
  if (!pwd.length) {
    throw new Error('گذرواژه را وارد کنید.');
  }

  let env = envelope;
  if (typeof env === 'string') {
    try {
      env = JSON.parse(env);
    } catch {
      throw new Error(WRONG_PASS_OR_CORRUPT_MSG);
    }
  }
  if (
    !env ||
    typeof env !== 'object' ||
    env.format !== ENC_FULL_BACKUP_FORMAT ||
    env.version !== ENC_FULL_BACKUP_VERSION ||
    env.kdf !== ENC_FULL_BACKUP_KDF ||
    !Number.isInteger(env.iterations) ||
    env.iterations < 100_000
  ) {
    throw new Error(WRONG_PASS_OR_CORRUPT_MSG);
  }

  try {
    const salt = base64ToBytes(env.salt);
    const iv = base64ToBytes(env.iv);
    const data = base64ToBytes(env.data);
    if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || data.length < 16) {
      throw new Error(WRONG_PASS_OR_CORRUPT_MSG);
    }
    const key = await deriveAesKey(pwd, salt, env.iterations);
    const plainBuf = await getSubtleCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      data
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    throw new Error(WRONG_PASS_OR_CORRUPT_MSG);
  }
}
