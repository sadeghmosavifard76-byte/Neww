/**
 * تنظیمات پایه سامانه «امپراطور چرم»
 *
 * راهنمای امنیتی:
 * - هرگز کلیدهای محرمانه (service_role، رمز دیتابیس و...) را اینجا قرار ندهید.
 * - برای اتصال به Supabase یا سرور داخلی ایران، این فایل را به app.config.js کپی کنید
 *   یا مستقیماً از بخش «ابزارها و امنیت ← اتصال سرور» در رابط کاربری تنظیم نمایید.
 */
export const APP_CONFIG = {
  appName: 'امپراطور چرم',
  appVersion: '4.0.0-standard',

  /**
   * حالت ذخیره‌سازی:
   * - 'local'    : ذخیره‌سازی آفلاین در مرورگر + بکاپ خودکار IndexedDB (پیش‌فرض بدون نیاز به سرور)
   * - 'supabase' : اتصال استاندارد به Supabase (JWT در حافظه رم، بدون ذخیره توکن در localStorage)
   * - 'rest'     : اتصال به سرور داخلی ایران (REST API استاندارد /api/v1/*)
   */
  backendMode: 'local',

  supabase: {
    url: '',      // مثال: 'https://your-project.supabase.co'
    anonKey: '',  // فقط کلید عمومی (publishable/anon) — امنیت توسط RLS در دیتابیس اعمال می‌شود
  },

  domesticServer: {
    baseUrl: '',  // مثال: 'https://api.emperorleather.ir/api/v1'
    timeoutMs: 12000,
    withCredentials: false, // در صورت استفاده از کوکی HttpOnly مقدار را true بگذارید
  },

  features: {
    enableSampleDataOnEmpty: true,
    autoBackupIntervalMinutes: 30,
    photoRetentionDays: 90,
  },
};
