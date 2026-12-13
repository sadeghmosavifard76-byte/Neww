/**
 * کش نسخه‌محور (Versioned Compute Cache) برای محاسبه‌های سنگین تحلیل و حسابداری
 *
 * - فقط وقتی شماره‌ی نسخه‌ی داده تغییر کرده باشد دوباره حساب می‌کند.
 * - در صورت ثابت بودن نسخه، نتیجه را با O(1) برمی‌گرداند و هنگام تغییر نسخه،
 *   مقادیر قدیمی را خودکار پاک می‌کند تا حافظه رشد بی‌رویه نکند.
 */

export class VersionedComputeCache {
  constructor(maxEntries = 24) {
    this._maxEntries = Math.max(4, Number(maxEntries) || 24);
    this._version = '';
    this._entries = new Map();
    this._hits = 0;
    this._misses = 0;
  }

  get version() {
    return this._version;
  }

  getOrCompute(versionKey, subKey, computeFn) {
    const ver = String(versionKey ?? '');
    const key = String(subKey ?? '');
    if (this._version !== ver) {
      this._version = ver;
      this._entries.clear();
    }
    if (this._entries.has(key)) {
      this._hits += 1;
      const val = this._entries.get(key);
      // تازه کردن ترتیب LRU
      this._entries.delete(key);
      this._entries.set(key, val);
      return val;
    }
    this._misses += 1;
    const computed = computeFn();
    if (this._entries.size >= this._maxEntries) {
      const oldestKey = this._entries.keys().next().value;
      this._entries.delete(oldestKey);
    }
    this._entries.set(key, computed);
    return computed;
  }

  clear() {
    this._version = '';
    this._entries.clear();
    this._hits = 0;
    this._misses = 0;
  }

  stats() {
    return {
      version: this._version,
      size: this._entries.size,
      hits: this._hits,
      misses: this._misses,
    };
  }
}

/**
 * ساخت امضای یکتا از شماره‌ی نسخه‌ی داده‌های برنامه
 */
export function buildDataVersionKey(parts = []) {
  return parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('|');
}
