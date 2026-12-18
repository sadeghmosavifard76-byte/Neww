/**
 * داده‌های نمونه اختیاری (فقط اگر APP_CONFIG.features.enableSampleDataOnEmpty فعال باشد)
 * به صورت تنبل از store.js جدا شده تا حجم جاوااسکریپت شروع برنامه پایین بماند.
 */
import { toJalaliISO } from './jalali.js';

export function buildDemoStarterExtras() {
  const today = toJalaliISO();
  const daysAgo75 = toJalaliISO(new Date(Date.now() - 86400000 * 75));
  return {
    orders: [
      {
        id: 'ord_1001', code: 1001, customerCode: 1001, date: daysAgo75, customerName: 'امیرحسین رضایی',
        phone: '09123456789', city: 'تهران', address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
        product: 'کمربند و کیف پول ست چرم گاوی قهوه ای', color: 'قهوه‌ای', size: 'تک‌سایز',
        amount: 2950000, deposit: 2950000, paymentMethod: 'card', seller: 'فرشته', supplier: 'کارگاه مرکزی',
        status: 'shipped', barcode: '987654321012345678900001', barcodeNotified: true, flagged: false, archived: false,
        notes: 'سفارش قبلی موفق', accounting: { buyCost: 1600000, shipCost: 75000, packCost: 40000, otherCost: 0, exchangeDiff: 0 },
        createdAt: Date.now() - 86400000 * 75, updatedAt: Date.now() - 86400000 * 74,
      },
      {
        id: 'ord_1002', code: 1002, customerCode: 1001, date: today, customerName: 'امیرحسین رضایی',
        phone: '09123456789', city: 'تهران', address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
        product: 'کفش دربی چرم گاوی تمام‌دانه', color: 'قهوه‌ای شکلاتی', size: '42',
        amount: 4850000, deposit: 4850000, paymentMethod: 'card', seller: 'فرشته', supplier: 'کارگاه مرکزی',
        status: 'shipped', barcode: '987654321012345678901234', barcodeNotified: true, flagged: false, archived: false,
        notes: 'مشتری خوش‌حساب، ارسال با جعبه کادویی', accounting: { buyCost: 2650000, shipCost: 85000, packCost: 45000, otherCost: 0, exchangeDiff: 0 },
        createdAt: Date.now() - 86400000 * 2, updatedAt: Date.now() - 3600000 * 5,
      },
      {
        id: 'ord_1003', code: 1003, customerCode: 1002, date: today, customerName: 'مریم کاظمی',
        phone: '09351122334', city: 'اصفهان', address: 'اصفهان، خیابان چهارباغ بالا، مجتمع کوثر',
        product: 'کیف دوشی چرم فلوتر عسلی', color: 'عسلی', size: 'تک‌سایز کیف',
        amount: 3900000, deposit: 1500000, paymentMethod: 'deposit', seller: 'بهار', supplier: 'تأمین تبریز',
        status: 'packing', barcode: '', barcodeNotified: false, flagged: true, archived: false,
        notes: 'مانده تسویه پیش از تحویل به پست چک شود', accounting: { buyCost: 2100000, shipCost: 90000, packCost: 50000, otherCost: 0 },
        createdAt: Date.now() - 3600000 * 14, updatedAt: Date.now() - 3600000 * 2,
      },
      {
        id: 'ord_1004', code: 1004, customerCode: 1003, date: today, customerName: 'سهیل مرادی',
        phone: '09198765432', city: 'شیراز', address: 'شیراز، معالی‌آباد، کوچه ۱۱',
        product: 'نیم‌بوت چرم هورس واکسی زیره ویبرام', color: 'مشکی', size: '43',
        amount: 6200000, deposit: 6200000, paymentMethod: 'gateway', seller: 'فرشته', supplier: 'تأمین مشهد',
        status: 'pending', barcode: '', barcodeNotified: false, flagged: false, archived: false,
        notes: 'درخواست ارسال فوری', accounting: { buyCost: 3500000, shipCost: 95000, packCost: 55000, otherCost: 0 },
        createdAt: Date.now() - 3600000 * 4, updatedAt: Date.now() - 3600000 * 4,
      },
    ],
    customers: [
      { id: 'cus_1', code: 1001, name: 'امیرحسین رضایی', phone: '09123456789', city: 'تهران', birthday: today.slice(5), favoriteColor: 'قهوه‌ای شکلاتی', favoriteStyle: 'رسمی و اداری', shoeSize: '42', bonusPoints: 35, archived: false, notes: 'ترجیح زیره TPU ضدلغزش دارد' },
      { id: 'cus_2', code: 1002, name: 'مریم کاظمی', phone: '09351122334', city: 'اصفهان', birthday: '1374/10/12', favoriteColor: 'عسلی', favoriteStyle: 'اسمارت‌کژوال', shoeSize: '38', bonusPoints: 65, archived: false, notes: 'علاقه‌مند به چرم فلوتر بدون خط‌وخش' },
      { id: 'cus_3', code: 1003, name: 'سهیل مرادی', phone: '09198765432', city: 'شیراز', birthday: '', favoriteColor: 'مشکی', favoriteStyle: 'کلاسیک', shoeSize: '43', bonusPoints: 0, archived: false, notes: '' },
    ],
    calls: [
      { id: 'call_1', date: today, time: '11:30', operator: 'فرشته', customerName: 'مریم کاظمی', phone: '09351122334', topic: 'پیگیری ارسال', result: 'درخواست پیگیری مجدد', followUpDate: today, followUpDone: false, direction: 'outbound', missed: false, summary: 'هماهنگی تسویه مابقی بیعانه پیش از ارسال امروز.' },
    ],
    linkOrders: [
      { id: 'lnk_1', createdAt: Date.now() - 1800000, name: 'نیلوفر شریفی', phone: '09120001122', city: 'رشت', address: 'رشت، گلسار، بلوار دیلمان', product: 'لوفر چرم بزی مشکی سایز ۳۹', amount: 3450000, seller: 'بهار', status: 'new' },
    ],
    parcels: [
      { id: 'prc_1', date: today, name: 'امیرحسین رضایی', city: 'تهران', barcode: '987654321012345678901234', orderId: 'ord_1001', source: 'manual' },
    ],
    expenses: [
      { id: 'exp_1', date: today, category: 'بسته‌بندی و کارتن', title: 'خرید جعبه چرم و ساک دستی ماهانه', amount: 1200000, recurring: true },
    ],
    teamMessages: [
      { id: 'msg_1', channelId: 'ch_orders', sender: 'مدیر کل', body: 'سفارش‌های بیعانه‌ای پیش از تحویل به پست حتماً با مشتری نهایی شوند.', createdAt: Date.now() - 3600000 },
      { id: 'msg_2', channelId: 'ch_announcements', sender: 'مدیر کل', body: 'لطفاً کد رهگیری تمام مرسولات امروز تا ساعت ۱۷ ثبت شود.', createdAt: Date.now() - 5400000 },
    ],
    teamDms: [
      { id: 'dm_1', peer: 'فرشته', sender: 'فرشته', body: 'سلام، بسته سفارش #۱۰۰۳ آماده شد؛ منتظر تسویه مانده بیعانه هستیم.', createdAt: Date.now() - 2400000 },
    ],
    teamTasks: [
      { id: 'tsk_1', title: 'ثبت بارکد ۲۴ رقمی مرسولات ارسالی امروز', scope: 'daily', kind: 'assigned', assignee: 'فرشته', assignedBy: 'مدیر کل', weekday: 0, reminderTime: '17:00', done: false, createdAt: Date.now() - 7200000 },
      { id: 'tsk_2', title: 'بررسی موجودی جعبه‌های کادویی و ساک چرم', scope: 'weekly', kind: 'self', assignee: 'مدیر کل', assignedBy: 'مدیر کل', weekday: 3, reminderTime: '', done: false, createdAt: Date.now() - 3600000 },
    ],
    supportThreads: [
      { id: 'sup_1', customerName: 'امیرحسین رضایی', phone: '09123456789', resolved: false, updatedAt: Date.now() - 1800000, messages: [{ id: 'sm_1', from: 'customer', text: 'سلام وقت بخیر، درباره مراقبت از کفش چرم گاوی و زمان تحویل بسته سوال داشتم.', at: Date.now() - 1800000 }] },
    ],
  };
}
