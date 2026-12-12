// نوار پیشرفت واقعی هنگام شروع برنامه: تا بارگذاری کامل داده‌ها صفحه ورودی می‌ماند.
const STEPS = [
  ['orders_history', 'سفارش‌ها'],
  ['customers', 'مشتریان'],
  ['calls', 'تماس‌ها'],
  ['orders_archived', 'بایگانی'],
  ['parcels', 'مرسولات'],
  ['expenses', 'هزینه‌ها'],
  ['teamChat', 'گفتگوها'],
  ['supportChat', 'پشتیبانی'],
  ['legacyArchive', 'داده‌های قدیمی'],
  ['auditLog', 'گزارش تغییرات'],
];

function paint(pct, text) {
  const fill = document.getElementById('boot-bar-fill');
  const bar = document.getElementById('boot-bar');
  const label = document.getElementById('boot-label');
  const v = Math.max(0, Math.min(100, Math.round(pct)));
  if (fill) fill.style.width = `${v}%`;
  if (bar) bar.setAttribute('aria-valuenow', String(v));
  if (label && text) label.textContent = `${text} (${v}٪)`.replace(/\d+/g, (d) => d.replace(/\d/g, (x) => '۰۱۲۳۴۵۶۷۸۹'[x]));
}

// store: فروشگاه داده، syncFn: تابع دریافت از سرور (اختیاری)؛ هر خطا بی‌صدا رد می‌شود
export async function runBootProgress({ store, syncFn, maxMs = 30000 }) {
  const started = Date.now();
  const timeLeft = () => maxMs - (Date.now() - started) > 0;
  paint(15, 'داده‌های دستگاه خوانده شد');
  const localShare = syncFn ? 60 : 85;
  let done = 0;
  for (const [name, title] of STEPS) {
    if (!timeLeft()) break;
    paint(15 + (localShare * done) / STEPS.length, `بارگذاری ${title}`);
    try {
      await store.ensureSectionsLoaded([name]);
    } catch {
      /* ادامه */
    }
    done += 1;
  }
  paint(15 + localShare, syncFn ? 'دریافت تغییرات از سرور' : 'تقریباً آماده');
  if (syncFn && timeLeft()) {
    try {
      await Promise.race([syncFn(), new Promise((r) => setTimeout(r, Math.max(1000, maxMs - (Date.now() - started))))]);
    } catch {
      /* سرور در دسترس نبود؛ داده‌های دستگاه نمایش داده می‌شود */
    }
  }
  paint(100, 'آماده شد');
}
