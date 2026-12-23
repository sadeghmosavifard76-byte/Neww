/**
 * فهرست داده‌ی جستجوی سراسری بخش‌ها، زیرتب‌ها و تنظیمات برنامه
 * شامل مترادف‌های فارسی/انگلیسی و کنترل دسترسی بر اساس نقش کاربر (بدون هیچ داده مشتری یا رمز)
 */
import { can, hasPermission, sessionStore } from '../core/security.js';
import { normalizePersian } from '../core/jalali.js';

export const SEARCH_RECENT_KEY = 'emperor_global_search_recent_v1';
export const SEARCH_RECENT_MAX = 5;

export const POPULAR_SEARCH_IDS = Object.freeze([
  'order-new',
  'orders-list',
  'packing-queue',
  'parcels-list',
  'customers-list',
  'acc-summary',
  'acc-bank',
  'settings-backup',
  'settings-appearance',
]);

export const SEARCH_FALLBACK_QUERIES = Object.freeze([
  { query: 'سفارش', label: 'سفارش' },
  { query: 'بانک', label: 'بانک و صندوق' },
  { query: 'بکاپ', label: 'پشتیبان و بکاپ' },
  { query: 'پیامک', label: 'قالب پیامک' },
  { query: 'تم', label: 'رنگ و تم' },
  { query: 'چاپ', label: 'چاپ برچسب' },
]);

export const SEARCH_CATALOG = Object.freeze([
  /* ---------------- صفحه‌های اصلی و کارهای روزانه ---------------- */
  {
    id: 'today-home',
    icon: '☀️',
    title: 'صفحه امروز (داشبورد)',
    subtitle: 'خلاصه فروش روز، کارهای فوری، کلیدهای سریع و یادآورها',
    parentTitle: 'بخش‌های اصلی',
    keywords: ['امروز', 'داشبورد', 'خانه', 'صفحه اصلی', 'نمای کلی روز', 'خلاصه امروز', 'کلید سریع'],
    perm: 'today.view',
    action: { type: 'route', route: 'today' },
    highlight: '.today-hero',
  },
  {
    id: 'order-new',
    icon: '➕',
    title: 'ثبت سفارش جدید',
    subtitle: 'ساخت سفارش تازه با انتخاب مشتری، مدل چرم، مبلغ و بیعانه',
    parentTitle: 'سفارش‌ها › عملیات',
    keywords: ['سفارش جدید', 'ثبت سفارش', 'فروش جدید', 'فاکتور جدید', 'ثبت خرید'],
    perm: 'orders.create',
    action: { type: 'fn', name: 'openOrderForm' },
  },
  {
    id: 'orders-list',
    icon: '🛍️',
    title: 'لیست سفارش‌ها',
    subtitle: 'مشاهده، جستجو، فیلتر وضعیت و ویرایش همه‌ی سفارش‌ها',
    parentTitle: 'سفارش‌ها',
    keywords: ['سفارش', 'سفارش ها', 'فاکتور', 'فروش', 'لیست سفارش', 'تغییر وضعیت'],
    perm: 'orders.view',
    action: { type: 'route', route: 'orders' },
    highlight: '#view-root .panel',
  },
  {
    id: 'orders-excel',
    icon: '📥',
    title: 'ورود سفارش از اکسل',
    subtitle: 'وارد کردن دسته‌ای سفارش‌ها از فایل اکسل یا CSV',
    parentTitle: 'سفارش‌ها › ورود داده',
    keywords: ['ورود اکسل', 'اکسل سفارش', 'ایمپورت سفارش', 'بارگذاری اکسل', 'excel'],
    perm: 'o.import',
    action: { type: 'fn', name: 'openExcelImport' },
  },
  {
    id: 'orders-links',
    icon: '🔗',
    title: 'سفارش‌های لینکی',
    subtitle: 'بررسی و تأیید سفارش‌های ثبت‌شده از لینک فرم مشتری',
    parentTitle: 'سفارش‌ها › لینک فرم',
    keywords: ['سفارش لینکی', 'لینک سفارش', 'فرم مشتری', 'تایید لینک', 'لینک خرید'],
    perm: (role) => can(role, 'o.review') || can(role, 'orders.create'),
    action: { type: 'fn', name: 'openLinkOrdersModal' },
  },
  {
    id: 'orders-flagged',
    icon: '⭐',
    title: 'سفارش‌های نشان‌شده',
    subtitle: 'نمایش فقط سفارش‌هایی که برای پیگیری ویژه ستاره‌دار شده‌اند',
    parentTitle: 'سفارش‌ها › فیلترها',
    keywords: ['نشان شده', 'ستاره دار', 'پیگیری ویژه', 'فیلتر نشان', 'flagged'],
    perm: 'orders.view',
    action: { type: 'fn', name: 'openOrdersFlagged' },
    highlight: '#view-root .panel',
  },
  {
    id: 'packing-queue',
    icon: '📦',
    title: 'صف ارسال و بسته‌بندی',
    subtitle: 'مدیریت سفارش‌های آماده ارسال، اسکن بارکد و تیک بسته‌بندی',
    parentTitle: 'ارسال و بسته‌بندی',
    keywords: ['صف ارسال', 'بسته بندی', 'آماده ارسال', 'ارسال نشده', 'اسکنر', 'qr'],
    perm: 'packing.view',
    action: { type: 'route', route: 'packing' },
    highlight: '#view-root .panel',
  },
  {
    id: 'parcels-list',
    icon: '📮',
    title: 'ارسال و پست (کدهای رهگیری)',
    subtitle: 'لیست مرسوله‌ها، بارکد ۲۴ رقمی پست و تطبیق هوشمند با سفارش‌ها',
    parentTitle: 'ارسال و پست',
    keywords: ['ارسال و پست', 'پست', 'مرسوله', 'کد رهگیری', 'بارکد', 'تطبیق بارکد', 'تیپاکس'],
    perm: 'parcels.view',
    action: { type: 'route', route: 'parcels' },
    highlight: '#view-root .panel',
  },
  {
    id: 'parcels-import',
    icon: '📄',
    title: 'ورود رسید پست (PDF یا اکسل)',
    subtitle: 'استخراج خودکار کدهای رهگیری از فایل PDF رسید یا اکسل پست',
    parentTitle: 'ارسال و پست › ورود رسید',
    keywords: ['ورود رسید', 'رسید پست', 'فایل پی دی اف', 'pdf پست', 'بارکد خوان', 'استخراج بارکد'],
    perm: 'parcels.import',
    action: { type: 'fn', name: 'openReceiptImport' },
  },
  {
    id: 'parcels-notify',
    icon: '📣',
    title: 'اطلاع‌رسانی بارکدها به مشتری',
    subtitle: 'ارسال کد رهگیری پستی برای سفارش‌های ارسال‌شده و منتظر پیام',
    parentTitle: 'ارسال و پست › پیامک',
    keywords: ['صف پیامک بارکد', 'اطلاع رسانی بارکد', 'پیامک کد رهگیری', 'بارکد منتظر پیام'],
    perm: (role) => can(role, 'orders.message') || can(role, 'o.sms'),
    action: { type: 'fn', name: 'openBarcodeQueue' },
  },

  /* ---------------- مشتری‌ها ---------------- */
  {
    id: 'customers-list',
    icon: '👥',
    title: 'فهرست مشتری‌ها',
    subtitle: 'پروفایل مشتریان، سابقه خرید، جمع پرداخت‌ها و امتیاز وفاداری',
    parentTitle: 'مشتری‌ها',
    keywords: ['مشتری', 'مشتریان', 'پروفایل مشتری', 'لیست مشتری', 'خریدار'],
    perm: 'customers.view',
    action: { type: 'cusTab', tab: 'list' },
    highlight: '#cus-subtabs',
  },
  {
    id: 'customers-club',
    icon: '🏅',
    title: 'باشگاه مشتریان',
    subtitle: 'سطوح برنزی تا الماسی و خریداران وفادار امپراطور چرم',
    parentTitle: 'مشتری‌ها › باشگاه',
    keywords: ['باشگاه', 'وفاداری', 'تیر', 'سطح مشتری', 'الماسی', 'طلایی', 'club'],
    perm: 'customers.view',
    action: { type: 'cusTab', tab: 'club' },
    highlight: '#cus-subtabs',
  },
  {
    id: 'customers-birthdays',
    icon: '🎂',
    title: 'تولدهای مشتریان',
    subtitle: 'تولدهای نزدیک و ارسال پیام تبریک مناسبتی',
    parentTitle: 'مشتری‌ها › تولدها',
    keywords: ['تولد', 'تبریک تولد', 'مناسبت', 'جشن تولد'],
    perm: 'customers.view',
    action: { type: 'cusTab', tab: 'birthdays' },
    highlight: '#cus-subtabs',
  },
  {
    id: 'customers-notes',
    icon: '📝',
    title: 'یادداشت‌های مشتریان',
    subtitle: 'مشاهده و پیگیری یادداشت‌های ثبت‌شده روی پرونده مشتریان',
    parentTitle: 'مشتری‌ها › یادداشت‌ها',
    keywords: ['یادداشت', 'کامنت', 'نکته مشتری', 'توضیحات مشتری'],
    perm: 'customers.view',
    action: { type: 'cusTab', tab: 'notes' },
    highlight: '#cus-subtabs',
  },
  {
    id: 'phone-lookup',
    icon: '🔎',
    title: 'استعلام سریع شماره مشتری',
    subtitle: 'جستجوی آنی پرونده مشتری با شماره موبایل یا کد',
    parentTitle: 'مشتری‌ها › استعلام',
    keywords: ['استعلام شماره', 'جستجو شماره', 'شماره موبایل', '0912', 'پیدا کردن مشتری'],
    perm: 'customers.view',
    action: { type: 'fn', name: 'openPhoneLookup' },
  },
  {
    id: 'foot-pricing',
    icon: '📏',
    title: 'تبدیل سایز پا و محاسبه قیمت',
    subtitle: 'تبدیل طول پا به سایز اروپایی و محاسبه سریع قیمت با تخفیف و سود',
    parentTitle: 'ابزار فروش › محاسبه‌گر',
    keywords: ['سایز پا', 'اندازه پا', 'محاسبه قیمت', 'تخفیف', 'کفش', 'بوت'],
    perm: null,
    action: { type: 'fn', name: 'openFootPricing' },
  },

  /* ---------------- ارتباط با مشتری (CRM) ---------------- */
  {
    id: 'crm-calls',
    icon: '📞',
    title: 'صف تماس و پیگیری‌ها',
    subtitle: 'فهرست تماس‌های روزانه، تولدها، خریداران قدیمی و تماس‌های بی‌پاسخ',
    parentTitle: 'ارتباط با مشتری › صف تماس',
    keywords: ['crm', 'ارتباط با مشتری', 'صف تماس', 'پیگیری', 'تماس امروز', 'ریزش'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'calls' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'crm-tastes',
    icon: '🎨',
    title: 'سلیقه‌های مشتریان',
    subtitle: 'رنگ، مدل و سایزهای محبوب مشتریان بر اساس سوابق خرید و تماس',
    parentTitle: 'ارتباط با مشتری › سلیقه‌ها',
    keywords: ['سلیقه', 'علاقه مندی', 'رنگ محبوب', 'مدل چرم', 'پیشنهاد مدل'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'tastes' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'crm-sales-impact',
    icon: '💰',
    title: 'اثر تماس بر فروش',
    subtitle: 'بررسی میزان تبدیل تماس‌های پیگیری به خرید واقعی مشتریان',
    parentTitle: 'ارتباط با مشتری › اثر تماس بر فروش',
    keywords: ['اثر تماس', 'تبدیل تماس به فروش', 'بازده تماس', 'نرخ تبدیل'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'sales_impact' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'crm-import',
    icon: '📥',
    title: 'ورود فایل CRM و تماس‌ها',
    subtitle: 'بارگذاری فایل اکسل یا CSV گزارش تماس‌ها و سرنخ‌ها',
    parentTitle: 'ارتباط با مشتری › ورود فایل CRM',
    keywords: ['ورود crm', 'فایل تماس', 'ایمپورت تماس', 'اکسل crm'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'import' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'crm-stats',
    icon: '📈',
    title: 'آمار تولد و تماس‌های CRM',
    subtitle: 'گزارش تعداد تماس‌های موفق، بی‌پاسخ و عملکرد پیگیری‌ها',
    parentTitle: 'ارتباط با مشتری › آمار تماس',
    keywords: ['آمار تماس', 'گزارش تماس', 'نتیجه تماس'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'stats' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'crm-new-call',
    icon: '☎️',
    title: 'ثبت تماس جدید',
    subtitle: 'ثبت نتیجه تماس با مشتری و تنظیم تاریخ یادآوری پیگیری بعدی',
    parentTitle: 'ارتباط با مشتری › عملیات',
    keywords: ['ثبت تماس', 'تماس جدید', 'گزارش مکالمه', 'یادآوری تماس'],
    perm: 'crm.create',
    action: { type: 'fn', name: 'openCallForm' },
  },
  {
    id: 'bulk-messaging',
    icon: '📨',
    title: 'پیام انبوه و ارسال گروهی',
    subtitle: 'ارسال پیامک یا متن آماده برای گروه‌های هدف مشتریان و باشگاه',
    parentTitle: 'ارتباط با مشتری › پیامک',
    keywords: ['پیام انبوه', 'اس ام اس گروهی', 'ارسال گروهی', 'کمپین پیامکی', 'پیامک'],
    perm: (role) => can(role, 'orders.message') || can(role, 'o.sms'),
    action: { type: 'fn', name: 'openBulkMessaging' },
  },

  /* ---------------- حسابداری و تمام بخش‌های ۵ تب آن ---------------- */
  {
    id: 'acc-summary',
    icon: '🧮',
    title: 'خلاصه مالی و سود و زیان',
    subtitle: 'نمای کلی درآمد، سود خالص، هزینه‌ها و وضعیت دوره ماهانه',
    parentTitle: 'حسابداری › خلاصه',
    keywords: ['حسابداری', 'خلاصه مالی', 'سود و زیان', 'درآمد ماهانه', 'نمای مالی'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'summary' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-orders',
    icon: '🧾',
    title: 'حسابداری سفارش‌ها',
    subtitle: 'ثبت قیمت خرید، سود هر سفارش، بیعانه و مانده حساب مشتریان',
    parentTitle: 'حسابداری › فروش › سفارش‌ها',
    keywords: ['سفارش مالی', 'قیمت خرید', 'سود سفارش', 'مانده سفارش', 'بیعانه'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'orders' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-expenses',
    icon: '💸',
    title: 'هزینه‌ها و مخارج',
    subtitle: 'ثبت و دسته‌بندی هزینه‌های جاری فروشگاه، اجاره، بسته‌بندی و تبلیغات',
    parentTitle: 'حسابداری › پول › هزینه‌ها',
    keywords: ['هزینه', 'مخارج', 'ثبت هزینه', 'خرج کرد', 'قبض', 'تبلیغات'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'expenses' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-receivables',
    icon: '💳',
    title: 'مطالبات، اقساط و اسنپ‌پی',
    subtitle: 'پیگیری بستانکاری و بدهکاری سفارش‌ها، تسویه پلتفرم‌ها و سررسید اقساط',
    parentTitle: 'حسابداری › فروش › مطالبات',
    keywords: ['مطالبات', 'بدهی', 'طلب', 'اقساط', 'قسط', 'اسنپ پی', 'دریافتنی', 'تسویه پلتفرم'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'receivables' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-suppliers',
    icon: '🏭',
    title: 'حساب تأمین‌کننده‌ها و تولیدی‌ها',
    subtitle: 'مانده بدهی، پرداخت‌ها و گردش حساب با کارگاه‌ها و تأمین‌کنندگان',
    parentTitle: 'حسابداری › تأمین‌کننده‌ها',
    keywords: ['تامین کننده', 'تولیدی', 'کارگاه', 'بدهی تولیدی', 'تسویه تامین'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'suppliers' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-bank',
    icon: '🏦',
    title: 'بانک، صندوق و چک',
    subtitle: 'موجودی حساب‌های بانکی، کارتخوان، نقدی صندوق و مدیریت چک‌ها',
    parentTitle: 'حسابداری › پول › صندوق و بانک',
    keywords: ['بانک', 'صندوق', 'چک', 'حساب بانکی', 'شماره کارت', 'کارتخوان', 'واریزی', 'نقدی'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'bank' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-ledger',
    icon: '📒',
    title: 'دفتر روزنامه و سند حسابداری',
    subtitle: 'ریز اسناد مالی، گردش حساب‌ها و جستجو در دفتر کل',
    parentTitle: 'حسابداری › بیشتر › دفتر',
    keywords: ['دفتر', 'دفتر روزنامه', 'سند حسابداری', 'گردش حساب', 'تراکنش'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'ledger' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-reports',
    icon: '📈',
    title: 'گزارش‌های مالی و بستن ماه',
    subtitle: 'تراز ماهانه، گزارش تغییرات مالی و قفل یا بازگشایی دوره',
    parentTitle: 'حسابداری › بیشتر › گزارش‌ها',
    keywords: ['گزارش مالی', 'بستن ماه', 'تراز', 'حسابرسی', 'سود خالص ماه'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'reports' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'acc-audit',
    icon: '🛡️',
    title: 'کنترل و نظارت حسابداری',
    subtitle: '۱۲ قانون کنترلی، موارد مشکوک، اختلاف قیمت خرید، موجودی و سفارش قدیمی',
    parentTitle: 'حسابداری › بیشتر › کنترل و نظارت',
    keywords: ['کنترل', 'نظارت', 'ممیزی', 'خطای حسابداری', 'سود منفی', 'تکراری', 'audit'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'audit' },
    highlight: '#acc-tab-body',
  },
  {
    id: 'products-view',
    icon: '🛍',
    title: 'محصولات، کاتالوگ، تنوع و بارکد',
    subtitle: 'آمار فروش محصولات، قیمت خرید/فروش، تنوع رنگ و سایز، موجودی و بارکد یکتا',
    parentTitle: 'محصولات',
    keywords: ['محصولات', 'کاتالوگ', 'بارکد', 'موجودی', 'تنوع', 'قیمت خرید', 'products'],
    perm: 'accounting.view',
    action: { type: 'route', route: 'products' },
    highlight: '#view-root .prod-page',
  },
  {
    id: 'acc-settings',
    icon: '⚙️',
    title: 'تنظیمات حسابداری و کارمزدها',
    subtitle: 'تعریف حساب‌های بانکی، درصد کارمزد پلتفرم‌ها و روش‌های پرداخت',
    parentTitle: 'حسابداری › بیشتر › تنظیمات',
    keywords: ['تنظیمات حسابداری', 'کارمزد', 'تعریف بانک', 'حساب پیش فرض'],
    perm: 'accounting.view',
    action: { type: 'accTab', tab: 'settings' },
    highlight: '#acc-tab-body',
  },

  /* ---------------- آمار و چت ---------------- */
  {
    id: 'analytics-view',
    icon: '📊',
    title: 'گزارش‌ها و آمار فروش',
    subtitle: 'نمودار فروش روزانه، عملکرد فروشندگان، رنگ‌ها و سایزهای پرفروش',
    parentTitle: 'گزارش‌ها و آمار',
    keywords: ['آمار', 'گزارش', 'نمودار فروش', 'پرفروش', 'تحلیل فروش', 'analytics'],
    perm: 'analytics.view',
    action: { type: 'route', route: 'analytics' },
    highlight: '#view-root .panel',
  },
  {
    id: 'support-chat',
    icon: '🎧',
    title: 'چت کارشناس و پشتیبانی',
    subtitle: 'گفتگوهای پشتیبانی با مشتری‌ها و پیگیری تیکت‌های باز',
    parentTitle: 'ارتباطات › پشتیبانی',
    keywords: ['چت پشتیبانی', 'پشتیبانی', 'کارشناس', 'تیکت', 'گفتگو مشتری'],
    perm: 'chat.use',
    action: { type: 'fn', name: 'openSupportChat' },
  },
  {
    id: 'team-chat',
    icon: '💬',
    title: 'چت تیمی، کانال‌ها و کارها',
    subtitle: 'گفتگوی همکاران، کانال‌های گروهی و مدیریت وظایف روزانه تیم',
    parentTitle: 'ارتباطات › چت تیم',
    keywords: ['چت تیم', 'چت تیمی', 'گروه همکاران', 'کانال', 'تسک', 'وظایف'],
    perm: 'chat.use',
    action: { type: 'fn', name: 'openTeamChat' },
  },

  /* ---------------- همه‌ی تنظیمات ---------------- */
  {
    id: 'settings-appearance',
    icon: '🎨',
    title: 'رنگ، تم و حالت سه‌بعدی برنامه',
    subtitle: 'تغییر رنگ اصلی پنل، حالت روشن/تاریک و روشن یا خاموش کردن افکت سه‌بعدی',
    parentTitle: 'تنظیمات › ظاهر برنامه',
    keywords: ['رنگ', 'تم', 'پوسته', 'ظاهر', 'تاریک', 'روشن', 'دارک مود', 'سه بعدی', 'theme', 'dark'],
    perm: null,
    action: { type: 'fn', name: 'openAppearanceModal' },
  },
  {
    id: 'settings-widget',
    icon: '✨',
    title: 'تنظیمات ویجت سریع من',
    subtitle: 'انتخاب آیکن‌های میان‌بر ویجت کناری صفحه و سمت چپ یا راست بودن آن',
    parentTitle: 'تنظیمات › ویجت شناور',
    keywords: ['ویجت', 'دکمه شناور', 'میانبر کناری', 'شخصی سازی ویجت'],
    perm: null,
    action: { type: 'fn', name: 'openWidgetSettings' },
  },
  {
    id: 'settings-backup',
    icon: '💾',
    title: 'پشتیبان‌گیری و بازگردانی (بکاپ)',
    subtitle: 'دانلود فایل پشتیبان کامل، ذخیره نسخه خودکار و بازگردانی بکاپ JSON یا مالی',
    parentTitle: 'تنظیمات › پشتیبان و سرور',
    keywords: ['بکاپ', 'پشتیبان', 'پشتیبان گیری', 'ذخیره', 'بازگردانی', 'بازیابی', 'فایل پشتیبان', 'backup', 'restore', 'json'],
    perm: 'data.view',
    action: { type: 'dataCard', card: 'backup' },
    highlight: '[data-tool-card="backup"]',
  },
  {
    id: 'settings-replace-server',
    icon: '🛠️',
    title: 'جایگزینی کامل داده‌ی سرور',
    subtitle: 'بارگذاری فایل اصلاح‌شده روی کل پایگاه داده‌ی سرور (فقط مدیر)',
    parentTitle: 'تنظیمات › پشتیبان و سرور',
    keywords: ['جایگزینی', 'داده سرور', 'فایل اصلاح شده', 'ریپلیس سرور', 'بارگذاری کامل سرور', 'replace'],
    perm: (role) => can(role, 'data.view') && (role.isAdmin || can(role, 'admin.roles')),
    action: { type: 'dataCard', card: 'backup' },
    highlight: 'label[for="bk-replace-file"]',
  },
  {
    id: 'settings-server-sync',
    icon: '🔄',
    title: 'سرور، آدرس اتصال و همگام‌سازی',
    subtitle: 'تنظیم آدرس سرور، تغییر حالت محلی/آنلاین و همگام‌سازی دوطرفه با سرور',
    parentTitle: 'تنظیمات › پشتیبان و سرور',
    keywords: ['سرور', 'اتصال', 'همگام سازی', 'سینک', 'آدرس سرور', 'متصل', 'محلی', 'لینک سرور', 'sync', 'server'],
    perm: 'data.view',
    action: { type: 'dataCard', card: 'sync' },
    highlight: '[data-tool-card="sync"]',
  },
  {
    id: 'settings-archive',
    icon: '🗄️',
    title: 'بایگانی و بازگردانی موارد حذف‌شده',
    subtitle: 'مشاهده سفارش‌ها و مشتری‌های حذف/بایگانی‌شده و برگرداندن آن‌ها',
    parentTitle: 'تنظیمات › پشتیبان و سرور',
    keywords: ['بایگانی', 'حذف شده', 'سطل زباله', 'بازیابی حذف شده', 'آرشیو', 'archive'],
    perm: (role) => can(role, 'data.view') || can(role, 'o.listdel'),
    action: { type: 'archiveSmart' },
    highlight: '[data-tool-card="archive"]',
  },
  {
    id: 'settings-migration',
    icon: '📥',
    title: 'ورود فایل پشتیبان قدیمی و اکسل',
    subtitle: 'انتقال داده‌ها از فایل‌های قدیمی سیستم یا ایمپورت اکسل',
    parentTitle: 'تنظیمات › پشتیبان و سرور',
    keywords: ['مهاجرت داده', 'فایل قدیمی', 'full-transfer', 'ورود فایل پشتیبان'],
    perm: 'data.view',
    action: { type: 'dataCard', card: 'migration' },
    highlight: '[data-tool-card="migration"]',
  },
  {
    id: 'settings-advanced-wipe',
    icon: '🧹',
    title: 'ابزار Supabase و پاک‌سازی کامل',
    subtitle: 'اتصال یا همگام‌سازی از Supabase و پاک‌سازی کامل داده‌های دستگاه',
    parentTitle: 'تنظیمات › پیشرفته',
    keywords: ['سوپابیس', 'supabase', 'پاکسازی کامل', 'ریست', 'ریست کارخانه', 'حذف کل داده'],
    perm: 'admin.roles',
    action: { type: 'dataCard', card: 'advanced' },
    highlight: '[data-tool-card="advanced"]',
  },
  {
    id: 'settings-alerts',
    icon: '🔔',
    title: 'تنظیمات اعلان‌ها و هشدارها',
    subtitle: 'روشن/خاموش کردن صدای اعلان، هشدار تولد، تماس بی‌پاسخ و ارسال‌نشده‌ها',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['اعلان', 'نوتیفیکیشن', 'هشدار', 'زنگ', 'صدای اعلان', 'دکمه سریع'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'alerts' },
    highlight: '[data-tool-card="alerts"]',
  },
  {
    id: 'settings-users',
    icon: '👮',
    title: 'کاربران، اعضا و دسترسی‌ها',
    subtitle: 'افزودن همکار جدید و تعیین سطح دسترسی هر کاربر در بخش‌های برنامه',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['کاربر', 'کاربران', 'همکار', 'اعضا', 'دسترسی', 'نقش', 'مجوز', 'rbac', 'افزودن کاربر'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'perms' },
    highlight: '[data-tool-card="perms"]',
  },
  {
    id: 'settings-role-matrix',
    icon: '📋',
    title: 'جدول مقایسه دسترسی ۴ نقش',
    subtitle: 'مشاهده تفاوت دسترسی مدیر کل، حسابدار، کارمند و مشاهده‌گر',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['جدول دسترسی', 'ماتریس دسترسی', 'نقش ها', 'دسترسی مشاهده گر'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'role-matrix' },
    highlight: '[data-tool-card="role-matrix"]',
  },
  {
    id: 'settings-audit',
    icon: '📜',
    title: 'گزارش فعالیت‌ها و لاگ تغییرات',
    subtitle: 'تاریخچه عملیات انجام‌شده توسط کاربران و ثبت زمان تغییرات (فقط مالک)',
    parentTitle: 'تنظیمات › گزارش فعالیت‌ها (فقط مالک)',
    keywords: ['گزارش فعالیت', 'لاگ', 'تاریخچه تغییرات', 'audit', 'کی تغییر داد'],
    perm: (role) => {
      if (!can(role, 'admin.roles')) return false;
      if (!sessionStore.isAuthenticated()) return true;
      const u = sessionStore.getUser();
      return Boolean(u?.role === 'admin' && !u?.sid);
    },
    action: { type: 'toolsCard', card: 'audit' },
    highlight: '[data-tool-card="audit"]',
  },
  {
    id: 'settings-ai-supervisor',
    icon: '🛡️',
    title: 'ناظر هوشمند',
    subtitle: 'بررسی خودکار سلامت پنل، یافته‌ها، اصلاحات موردی و گزارش ناظر (فقط مالک)',
    parentTitle: 'تنظیمات › ناظر هوشمند (فقط مالک)',
    keywords: ['ناظر هوشمند', 'ناظر', 'هوش مصنوعی', 'مانیتور', 'بله', 'supervisor', 'monitor'],
    perm: (role) => {
      const u = sessionStore.getUser();
      return Boolean(can(role, 'admin.roles') && sessionStore.isAuthenticated() && u?.role === 'admin' && !u?.sid);
    },
    action: { type: 'toolsCard', card: 'ai-supervisor' },
    highlight: '[data-tool-card="ai-supervisor"]',
  },
  {
    id: 'settings-server-monitor',
    icon: '🛰️',
    title: 'سرور و نظارت',
    subtitle: 'آدرس رله Gemini، مدل، کلیدها، ربات مالک بله، مدیران مورد اعتماد و سطح اطلاعات AI',
    parentTitle: 'تنظیمات › ارتباطات › سرور و نظارت',
    keywords: ['سرور و نظارت', 'رله', 'gemini', 'ربات مالک', 'توکن بله', 'آستانه', 'حریم خصوصی'],
    perm: (role) => {
      const u = sessionStore.getUser();
      return Boolean(can(role, 'admin.roles') && sessionStore.isAuthenticated() && u?.role === 'admin' && !u?.sid);
    },
    action: { type: 'toolsCard', card: 'server-monitor' },
    highlight: '[data-tool-card="server-monitor"]',
  },
  {
    id: 'settings-shop-bot',
    icon: '🤖',
    title: 'پنل ربات فروشگاه (به‌زودی)',
    subtitle: 'مدیریت محصولات و سفارش‌های ربات فروشگاه — جدا از ناظر',
    parentTitle: 'تنظیمات › پنل ربات فروشگاه',
    keywords: ['ربات فروشگاه', 'بله فروشگاه', 'محصولات ربات', 'سفارش ربات'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'shop-bot' },
    highlight: '[data-tool-card="shop-bot"]',
  },
  {
    id: 'settings-security-bio',
    icon: '🔐',
    title: 'رمز، امنیت حساب و اثر انگشت',
    subtitle: 'ورود سریع با اثر انگشت گوشی، مدیریت حساب کاربری و رمز فایل پشتیبان',
    parentTitle: 'تنظیمات › امنیت دستگاه',
    keywords: ['رمز', 'پسورد', 'گذرواژه', 'اثر انگشت', 'فینگرپرینت', 'بیومتریک', 'امنیت', 'قفل', 'ورود', 'password', 'pin'],
    perm: 'data.view',
    action: { type: 'dataCard', card: 'account' },
    highlight: '#db-bio-btn',
  },
  {
    id: 'settings-telefonchy',
    icon: '📞',
    title: 'تلفنچی (توکن و اپراتورها)',
    subtitle: 'تنظیم توکن وب‌سرویس تلفنچی و نگاشت شماره و نام اپراتورها',
    parentTitle: 'تنظیمات › تلفنچی',
    keywords: ['تلفنچی', 'خط تلفن', 'توکن تلفنچی', 'اپراتور تلفنچی', 'ویپ', 'telefonchy'],
    perm: 'admin.roles',
    action: { type: 'fn', name: 'openTelefonchySettings' },
  },
  {
    id: 'crm-telefonchy',
    icon: '📞',
    title: 'تب تلفنچی (آمار تماس‌ها و صوت)',
    subtitle: 'گزارش تماس‌های ورودی و خروجی تلفنچی، آمار اپراتورها و پخش صدا',
    parentTitle: 'ارتباط با مشتری › تلفنچی',
    keywords: ['تماس ورودی تلفنچی', 'ضبط مکالمه', 'صندوق صوتی', 'تلفنچی', 'گزارش تلفنچی', 'telefonchy'],
    perm: 'crm.view',
    action: { type: 'crmTab', tab: 'telefonchy' },
    highlight: '#crm-tab-body',
  },
  {
    id: 'settings-sms-templates',
    icon: '✉️',
    title: 'قالب پیامک و متن‌های آماده',
    subtitle: 'ساخت و ویرایش متن‌های آماده برای ارسال پیامک تایید سفارش و کد رهگیری',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['قالب پیامک', 'پیامک', 'اس ام اس', 'اس‌ام‌اس', 'متن آماده', 'الگو پیام', 'sms', 'template'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'templates' },
    highlight: '[data-tool-card="templates"]',
  },
  {
    id: 'settings-lists',
    icon: '🗂️',
    title: 'فهرست‌های پایه (فروشنده، تأمین‌کننده، رنگ)',
    subtitle: 'مدیریت نام فروشندگان، کارگاه‌های تأمین و رنگ‌های چرم فروشگاه',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['فهرست پایه', 'فروشنده ها', 'تامین کننده ها', 'رنگ چرم', 'لیست ها'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'lists' },
    highlight: '[data-tool-card="lists"]',
  },
  {
    id: 'settings-carriers',
    icon: '🚚',
    title: 'شرکت‌های ارسال و لینک رهگیری',
    subtitle: 'تنظیم لینک پیگیری پست، تیپاکس، ماهکس، چاپار و پیک موتوری',
    parentTitle: 'تنظیمات › تیم و تنظیمات',
    keywords: ['شرکت ارسال', 'تیپاکس', 'پست پیشتاز', 'چاپار', 'ماهکس', 'لینک رهگیری'],
    perm: 'admin.roles',
    action: { type: 'toolsCard', card: 'carriers' },
    highlight: '[data-tool-card="carriers"]',
  },
  {
    id: 'settings-postal-print',
    icon: '🖨️',
    title: 'چاپ و برچسب پستی',
    subtitle: 'چاپ لیبل و برچسب آدرس پستی برای بسته‌های ارسالی',
    parentTitle: 'ارسال و پست › چاپ',
    keywords: ['چاپ', 'پرینت', 'برچسب پستی', 'لیبل پستی', 'چاپ آدرس', 'print', 'label'],
    perm: 'parcels.view',
    action: { type: 'route', route: 'parcels' },
    highlight: '#prc-print-btn',
  },
  {
    id: 'settings-orders-print',
    icon: '🧾',
    title: 'چاپ لیست و فایل PDF سفارش‌ها',
    subtitle: 'دریافت خروجی چاپی یا PDF از لیست سفارش‌های فیلترشده',
    parentTitle: 'سفارش‌ها › چاپ',
    keywords: ['چاپ سفارش', 'پرینت سفارش', 'خروجی pdf', 'فاکتور چاپی'],
    perm: (role) => can(role, 'orders.view') && can(role, 'o.print'),
    action: { type: 'route', route: 'orders' },
    highlight: '#ord-kebab-btn',
  },
]);

const CATALOG_BY_ID = new Map(SEARCH_CATALOG.map((it) => [it.id, it]));

function compactText(normStr) {
  return String(normStr || '').replace(/\s+/g, '');
}

const PREINDEXED = SEARCH_CATALOG.map((item) => {
  const titleNorm = normalizePersian(item.title);
  const subNorm = normalizePersian(item.subtitle);
  const parentNorm = normalizePersian(item.parentTitle);
  const kwNorms = (item.keywords || []).map((k) => normalizePersian(k)).filter(Boolean);
  const hayNorm = `${titleNorm} ${parentNorm} ${subNorm} ${kwNorms.join(' ')}`;
  return {
    item,
    titleNorm,
    titleCompact: compactText(titleNorm),
    subNorm,
    parentNorm,
    kwNorms,
    kwCompact: kwNorms.map(compactText),
    hayNorm,
    hayCompact: compactText(hayNorm),
  };
});

export function isSearchItemAllowed(item, role) {
  if (!item) return false;
  if (!item.perm) return true;
  if (typeof item.perm === 'function') return Boolean(item.perm(role));
  if (Array.isArray(item.perm)) return item.perm.some((p) => hasPermission(role, p));
  return hasPermission(role, item.perm);
}

export function getAllowedSearchCatalog(role) {
  return SEARCH_CATALOG.filter((it) => isSearchItemAllowed(it, role));
}

export function getSearchItemById(id) {
  return CATALOG_BY_ID.get(id) || null;
}

export function getPopularSearchItems(role) {
  return POPULAR_SEARCH_IDS.map((id) => CATALOG_BY_ID.get(id)).filter((it) => it && isSearchItemAllowed(it, role));
}

export function getFallbackSuggestions(role) {
  const allowed = getAllowedSearchCatalog(role);
  return SEARCH_FALLBACK_QUERIES.filter((sug) => {
    const res = filterSearchItems(sug.query, role, allowed);
    return res.length > 0;
  }).slice(0, 5);
}

export function filterSearchItems(query, role) {
  const qNorm = normalizePersian(query || '');
  if (!qNorm) return [];
  const qTokens = qNorm.split(' ').filter(Boolean);
  const qCompact = compactText(qNorm);

  const scored = [];
  for (let i = 0; i < PREINDEXED.length; i += 1) {
    const row = PREINDEXED[i];
    if (!isSearchItemAllowed(row.item, role)) continue;

    const allTokensMatch = qTokens.every(
      (tok) => row.hayNorm.includes(tok) || row.hayCompact.includes(tok)
    );
    const compactMatch = qCompact.length >= 2 && row.hayCompact.includes(qCompact);
    if (!allTokensMatch && !compactMatch) continue;

    let score = 0;
    if (row.titleNorm === qNorm || row.titleCompact === qCompact) score += 120;
    else if (row.titleNorm.startsWith(qNorm) || row.titleCompact.startsWith(qCompact)) score += 75;
    else if (row.titleNorm.includes(qNorm) || row.titleCompact.includes(qCompact)) score += 45;

    if (row.kwNorms.some((k) => k === qNorm) || row.kwCompact.some((k) => k === qCompact)) {
      score += 55;
    } else if (row.kwNorms.some((k) => k.includes(qNorm)) || row.kwCompact.some((k) => k.includes(qCompact))) {
      score += 30;
    }

    if (row.parentNorm.includes(qNorm)) score += 18;
    if (row.subNorm.includes(qNorm)) score += 10;
    if (allTokensMatch) score += 8;

    scored.push({ item: row.item, score, idx: i });
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.item);
}
