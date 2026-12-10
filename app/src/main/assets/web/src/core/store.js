/**
 * مخزن مرکزی واکنش‌گرا (Reactive Central Store)
 *
 * ویژگی‌های کلیدی:
 * - اسکیمای نسخه‌بندی‌شده و شفاف برای کل سامانه
 * - حذف نرم (Soft Delete / Archive) — هیچ سفارش یا مشتری دائماً پاک نمی‌شود
 * - ثبت گزارش فعالیت (Audit Log) برای تغییرات مهم
 * - پشتیبان‌گیری خودکار روزانه در IndexedDB
 */

import { safeJsonParse, uid, ROLE_PRESETS, sessionStore } from './security.js';
import { toJalaliISO, normalizePhone } from './jalali.js';
import { APP_CONFIG } from '../../config/app.config.js';

export const STORAGE_KEY = 'emperor_leather_state_v4';
const STORAGE_OVERFLOW_KEY = 'emperor_leather_state_v4_idb';
const BACKUP_DB_NAME = 'EmperorLeatherBackupsV4';
const BACKUP_STORE_NAME = 'snapshots';
const KV_STORE_NAME = 'kv';
export const LIVE_STATE_KV_KEY = 'emperor_leather_big';
export const LEGACY_LIVE_STATE_KV_KEY = 'app_state_v4';
export const PERSIST_DEBOUNCE_MS = 400;
export const MAX_SNAPSHOTS = 10;
export const AUDIT_LOG_MAX = 100;
export const PROTECTED_SNAPSHOT_KEYS = Object.freeze(['snap_pre-legacy-migration', 'snap_pre-cleanup']);

const TRACKED_SECTIONS = [
  'orders',
  'parcels',
  'linkOrders',
  'customers',
  'calls',
  'expenses',
  'accountingSettings',
  'teamChat',
  'supportChat',
  'lists',
  'templates',
  'legacyArchive',
  'auditLog',
  'users',
  'settings',
];

export const ORDER_STATUSES = Object.freeze({
  pending: { label: 'در انتظار آماده‌سازی', tone: 'warn' },
  packing: { label: 'در حال بسته‌بندی', tone: 'info' },
  shipped: { label: 'ارسال‌شده', tone: 'ok' },
  delivered: { label: 'تحویل‌شده', tone: 'ok' },
  exchange: { label: 'تعویض سایز/مدل', tone: 'gold' },
  cancelled: { label: 'کنسل / مرجوعی', tone: 'bad' },
});

export const PAYMENT_METHODS = Object.freeze({
  card: 'کارت‌به‌کارت',
  gateway: 'درگاه اینترنتی',
  deposit: 'بیعانه / پرداخت دومرحله‌ای',
  snappay: 'اسنپ‌پی / اقساطی',
  cod: 'پرداخت در محل',
  cash: 'نقدی حضوری',
});

function createInitialLists() {
  return {
    sellers: ['فرشته', 'بهار', 'سارا', 'مدیر فروش'],
    suppliers: ['کارگاه مرکزی', 'تأمین تبریز', 'تأمین مشهد', 'تأمین تهران'],
    colors: ['مشکی', 'قهوه‌ای شکلاتی', 'عسلی', 'شتری', 'زرشکی', 'سرمه‌ای'],
    sizes: ['37', '38', '39', '40', '41', '42', '43', '44', '45', 'تک‌سایز کیف'],
    callResults: ['پاسخ داد', 'عدم پاسخ', 'درخواست پیگیری مجدد', 'منجر به خرید شد', 'نیاز به تعویض'],
    callTopics: ['پیگیری ارسال', 'مشاوره سایز و رنگ', 'نظرسنجی پس از خرید', 'تبریک تولد', 'تخفیف باشگاه'],
  };
}

function createDefaultTemplates() {
  return [
    {
      id: 'tpl_barcode',
      title: 'اطلاع‌رسانی کد رهگیری پست',
      body: 'سلام {name} عزیز 🌹\nسفارش شما ({code}) از «امپراطور چرم» با پست پیشتاز ارسال شد.\nکد رهگیری ۲۴ رقمی:\n{barcode}\nپیگیری مستقیم:\nhttps://tracking.post.ir/?id={barcode}',
    },
    {
      id: 'tpl_confirm',
      title: 'تأیید ثبت سفارش',
      body: 'سلام {name} عزیز\nسفارش {product} به کد {code} با مبلغ {amount} در امپراطور چرم ثبت شد و در صف آماده‌سازی قرار گرفت.',
    },
    {
      id: 'tpl_birthday',
      title: 'تبریک تولد باشگاه مشتریان',
      body: 'سلام {name} گرامی 🎂\nزادروزتان مبارک! به مناسبت تولد شما هدیه ویژه باشگاه مشتریان امپراطور چرم برایتان فعال شده است.',
    },
    {
      id: 'tpl_waiting',
      title: 'در انتظار ارسال سفارش',
      body: 'سلام {نام} عزیز\nسفارش {محصول} ({کد}) ثبت‌شده در تاریخ {تاریخ} در مرحله آماده‌سازی و کنترل کیفیت است و به‌زودی با پست پیشتاز ارسال می‌شود.',
    },
    {
      id: 'tpl_followup',
      title: 'پیگیری و نظرسنجی پس از خرید',
      body: 'سلام {نام} عزیز\nامیدواریم محصول {محصول} چرم طبیعی شما به سلامت رسیده باشد. خوشحال می‌شویم نظرتان درباره کیفیت و سایز را با ما به اشتراک بگذارید.',
    },
    {
      id: 'tpl_club',
      title: '🏅 امتیاز و جایگاه باشگاه مشتریان',
      body: 'سلام {نام} عزیز 🏅\nجایگاه فعلی شما در باشگاه مشتریان امپراطور چرم:\nسطح: {سطح}\nامتیاز کل: {امتیاز}\nوضعیت ارتقا: {فاصله}\nاز همراهی شما سپاسگزاریم 🌹',
    },
  ];
}

function createStarterState() {
  const today = toJalaliISO();
  const daysAgo75 = toJalaliISO(new Date(Date.now() - 86400000 * 75));
  const demoOrders = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'ord_1001',
          code: 1001,
          customerCode: 1001,
          date: daysAgo75,
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
          product: 'کمربند و کیف پول ست چرم گاوی قهوه ای',
          color: 'قهوه‌ای',
          size: 'تک‌سایز',
          amount: 2950000,
          deposit: 2950000,
          paymentMethod: 'card',
          seller: 'فرشته',
          supplier: 'کارگاه مرکزی',
          status: 'shipped',
          barcode: '987654321012345678900001',
          barcodeNotified: true,
          flagged: false,
          archived: false,
          notes: 'سفارش قبلی موفق',
          accounting: { buyCost: 1600000, shipCost: 75000, packCost: 40000, otherCost: 0, exchangeDiff: 0 },
          createdAt: Date.now() - 86400000 * 75,
          updatedAt: Date.now() - 86400000 * 74,
        },
        {
          id: 'ord_1002',
          code: 1002,
          customerCode: 1001,
          date: today,
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
          product: 'کفش دربی چرم گاوی تمام‌دانه',
          color: 'قهوه‌ای شکلاتی',
          size: '42',
          amount: 4850000,
          deposit: 4850000,
          paymentMethod: 'card',
          seller: 'فرشته',
          supplier: 'کارگاه مرکزی',
          status: 'shipped',
          barcode: '987654321012345678901234',
          barcodeNotified: true,
          flagged: false,
          archived: false,
          notes: 'مشتری خوش‌حساب، ارسال با جعبه کادویی',
          accounting: { buyCost: 2650000, shipCost: 85000, packCost: 45000, otherCost: 0, exchangeDiff: 0 },
          createdAt: Date.now() - 86400000 * 2,
          updatedAt: Date.now() - 3600000 * 5,
        },
        {
          id: 'ord_1003',
          code: 1003,
          customerCode: 1002,
          date: today,
          customerName: 'مریم کاظمی',
          phone: '09351122334',
          city: 'اصفهان',
          address: 'اصفهان، خیابان چهارباغ بالا، مجتمع کوثر',
          product: 'کیف دوشی چرم فلوتر عسلی',
          color: 'عسلی',
          size: 'تک‌سایز کیف',
          amount: 3900000,
          deposit: 1500000,
          paymentMethod: 'deposit',
          seller: 'بهار',
          supplier: 'تأمین تبریز',
          status: 'packing',
          barcode: '',
          barcodeNotified: false,
          flagged: true,
          archived: false,
          notes: 'مانده تسویه پیش از تحویل به پست چک شود',
          accounting: { buyCost: 2100000, shipCost: 90000, packCost: 50000, otherCost: 0 },
          createdAt: Date.now() - 3600000 * 14,
          updatedAt: Date.now() - 3600000 * 2,
        },
        {
          id: 'ord_1004',
          code: 1004,
          customerCode: 1003,
          date: today,
          customerName: 'سهیل مرادی',
          phone: '09198765432',
          city: 'شیراز',
          address: 'شیراز، معالی‌آباد، کوچه ۱۱',
          product: 'نیم‌بوت چرم هورس واکسی زیره ویبرام',
          color: 'مشکی',
          size: '43',
          amount: 6200000,
          deposit: 6200000,
          paymentMethod: 'gateway',
          seller: 'فرشته',
          supplier: 'تأمین مشهد',
          status: 'pending',
          barcode: '',
          barcodeNotified: false,
          flagged: false,
          archived: false,
          notes: 'درخواست ارسال فوری',
          accounting: { buyCost: 3500000, shipCost: 95000, packCost: 55000, otherCost: 0 },
          createdAt: Date.now() - 3600000 * 4,
          updatedAt: Date.now() - 3600000 * 4,
        },
      ]
    : [];

  const demoCustomers = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'cus_1',
          code: 1001,
          name: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          birthday: today.slice(5), // تولد امروز برای تست هشدار تولد
          favoriteColor: 'قهوه‌ای شکلاتی',
          favoriteStyle: 'رسمی و اداری',
          shoeSize: '42',
          bonusPoints: 35,
          archived: false,
          notes: 'ترجیح زیره TPU ضدلغزش دارد',
        },
        {
          id: 'cus_2',
          code: 1002,
          name: 'مریم کاظمی',
          phone: '09351122334',
          city: 'اصفهان',
          birthday: '1374/10/12',
          favoriteColor: 'عسلی',
          favoriteStyle: 'اسمارت‌کژوال',
          shoeSize: '38',
          bonusPoints: 65,
          archived: false,
          notes: 'علاقه‌مند به چرم فلوتر بدون خط‌وخش',
        },
        {
          id: 'cus_3',
          code: 1003,
          name: 'سهیل مرادی',
          phone: '09198765432',
          city: 'شیراز',
          birthday: '',
          favoriteColor: 'مشکی',
          favoriteStyle: 'کلاسیک',
          shoeSize: '43',
          bonusPoints: 0,
          archived: false,
          notes: '',
        },
      ]
    : [];

  const demoCalls = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'call_1',
          date: today,
          time: '11:30',
          operator: 'فرشته',
          customerName: 'مریم کاظمی',
          phone: '09351122334',
          topic: 'پیگیری ارسال',
          result: 'درخواست پیگیری مجدد',
          followUpDate: today,
          followUpDone: false,
          direction: 'outbound',
          missed: false,
          summary: 'هماهنگی تسویه مابقی بیعانه پیش از ارسال امروز.',
        },
      ]
    : [];

  const demoLinkOrders = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'lnk_1',
          createdAt: Date.now() - 1800000,
          name: 'نیلوفر شریفی',
          phone: '09120001122',
          city: 'رشت',
          address: 'رشت، گلسار، بلوار دیلمان',
          product: 'لوفر چرم بزی مشکی سایز ۳۹',
          amount: 3450000,
          seller: 'بهار',
          status: 'new',
        },
      ]
    : [];

  return {
    schemaVersion: 4,
    rev: 1,
    updatedAt: Date.now(),
    orders: demoOrders,
    parcels: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
      {
        id: 'prc_1',
        date: today,
        name: 'امیرحسین رضایی',
        city: 'تهران',
        barcode: '987654321012345678901234',
        orderId: 'ord_1001',
        source: 'manual',
      },
    ]
      : [],
    customers: demoCustomers,
    calls: demoCalls,
    expenses: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
          {
            id: 'exp_1',
            date: today,
            category: 'بسته‌بندی و کارتن',
            title: 'خرید جعبه چرم و ساک دستی ماهانه',
            amount: 1200000,
            recurring: true,
          },
        ]
      : [],
    accountingSettings: {
      commissionRate: 5,
      taxRate: 0,
      gatewayFeeRate: 1,
    },
    linkOrders: demoLinkOrders,
    counters: {
      nextCustomerCode: 1004,
      nextOrderCode: 1005,
    },
    teamChat: {
      channels: [
        { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬', category: 'عمومی' },
        { id: 'ch_orders', name: 'سفارش‌ها', icon: '📦', category: 'کار روزانه' },
        { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️', category: 'کار روزانه' },
        { id: 'ch_announcements', name: 'اعلان‌ها', icon: '📣', category: 'مدیریت' },
      ],
      messages: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
        {
          id: 'msg_1',
          channelId: 'ch_orders',
          sender: 'مدیر کل',
          body: 'سفارش‌های بیعانه‌ای پیش از تحویل به پست حتماً با مشتری نهایی شوند.',
          createdAt: Date.now() - 3600000,
        },
        {
          id: 'msg_2',
          channelId: 'ch_announcements',
          sender: 'مدیر کل',
          body: 'لطفاً کد رهگیری تمام مرسولات امروز تا ساعت ۱۷ ثبت شود.',
          createdAt: Date.now() - 5400000,
        },
      ]
      : [],
      dms: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
        {
          id: 'dm_1',
          peer: 'فرشته',
          sender: 'فرشته',
          body: 'سلام، بسته سفارش #۱۰۰۳ آماده شد؛ منتظر تسویه مانده بیعانه هستیم.',
          createdAt: Date.now() - 2400000,
        },
      ]
      : [],
      tasks: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
        {
          id: 'tsk_1',
          title: 'ثبت بارکد ۲۴ رقمی مرسولات ارسالی امروز',
          scope: 'daily',
          kind: 'assigned',
          assignee: 'فرشته',
          assignedBy: 'مدیر کل',
          weekday: 0,
          reminderTime: '17:00',
          done: false,
          createdAt: Date.now() - 7200000,
        },
        {
          id: 'tsk_2',
          title: 'بررسی موجودی جعبه‌های کادویی و ساک چرم',
          scope: 'weekly',
          kind: 'self',
          assignee: 'مدیر کل',
          assignedBy: 'مدیر کل',
          weekday: 3,
          reminderTime: '',
          done: false,
          createdAt: Date.now() - 3600000,
        },
      ]
      : [],
    },
    supportChat: {
      threads: APP_CONFIG.features.enableSampleDataOnEmpty
      ? [
        {
          id: 'sup_1',
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          resolved: false,
          updatedAt: Date.now() - 1800000,
          messages: [
            {
              id: 'sm_1',
              from: 'customer',
              text: 'سلام وقت بخیر، درباره مراقبت از کفش چرم گاوی و زمان تحویل بسته سوال داشتم.',
              at: Date.now() - 1800000,
            },
          ],
        },
      ]
      : [],
    },
    users: [
      { id: 'usr_1', name: 'مدیر کل', job: 'صاحب مغازه', roleKey: 'admin', canViewPrivate: true, active: true },
      { id: 'usr_2', name: 'فرشته', job: 'اپراتور فروش', roleKey: 'operator', canViewPrivate: false, active: true },
      { id: 'usr_3', name: 'بهار', job: 'اپراتور فروش', roleKey: 'operator', canViewPrivate: false, active: true },
      { id: 'usr_4', name: 'مسئول بسته‌بندی', job: 'بسته‌بندی و ارسال', roleKey: 'packer', canViewPrivate: false, active: true },
    ],
    lists: createInitialLists(),
    templates: createDefaultTemplates(),
    legacyArchive: {
      importedAt: 0,
      sources: [],
      buckets: {},
    },
    auditLog: [
      {
        id: 'log_init',
        at: Date.now(),
        actor: 'سیستم',
        action: 'راه‌اندازی نسخه استاندارد ۴.۰',
      },
    ],
    settings: {
      theme: 'light',
      operatorName: 'مدیر کل',
      activeRoleKey: 'admin',
      backendMode: APP_CONFIG.backendMode,
      domesticBaseUrl: APP_CONFIG.domesticServer.baseUrl,
      lapsedBuyerDays: 60,
      alerts: {
        enabled: true,
        sound: true,
        showUnshipped: true,
        showMissed: true,
        showBirthdays: true,
      },
      dial: {
        enabled: true,
        side: 'left',
      },
    },
  };
}

/**
 * مهاجرت غیرمخرب اسکیمای داده به نسخه ۵ (حفظ کامل IndexedDB و بکاپ‌های قبلی)
 */
export function migrateStateToV5(rawState) {
  const s = rawState && typeof rawState === 'object' ? { ...rawState } : createStarterState();
  const prevVer = Number(s.schemaVersion || 1);

  s.orders = Array.isArray(s.orders)
    ? s.orders.map((o) => {
        if (!o || typeof o !== 'object') return o;
        return {
          ...o,
          history: Array.isArray(o.history) ? o.history : [],
          returns: Array.isArray(o.returns) ? o.returns : [],
          barcodeNotifiedAt: o.barcodeNotifiedAt || (o.barcodeNotified ? o.updatedAt || '' : ''),
          barcodeNotifiedBy: o.barcodeNotifiedBy || '',
        };
      })
    : [];

  s.calls = Array.isArray(s.calls)
    ? s.calls.map((c) => {
        if (!c || typeof c !== 'object') return c;
        const time = typeof c.time === 'string' ? c.time.trim() : '';
        const ts = Number.isFinite(Number(c.ts)) ? Number(c.ts) : 0;
        const direction = c.direction === 'inbound' || c.direction === 'outbound' ? c.direction : 'outbound';
        const missed =
          typeof c.missed === 'boolean'
            ? c.missed
            : c.result === 'بی‌پاسخ' || c.result === 'عدم پاسخ';
        return {
          ...c,
          date: c.date || toJalaliISO(),
          time,
          ts,
          direction,
          missed,
          durationSec: Number.isFinite(Number(c.durationSec)) ? Math.max(0, Math.round(Number(c.durationSec))) : 0,
          operator: c.operator || 'نامشخص',
          topic: c.topic || 'سایر',
        };
      })
    : [];

  s.expenses = Array.isArray(s.expenses)
    ? s.expenses.map((e) => {
        if (!e || typeof e !== 'object') return e;
        return {
          ...e,
          date: e.date || toJalaliISO(),
          title: e.title || e.note || 'هزینه',
          amount: Math.max(0, Math.round(Number(e.amount) || 0)),
          category: e.category || e.type || 'سایر',
          customerPhone: e.customerPhone || '',
          orderId: e.orderId || '',
        };
      })
    : [];

  s.users = Array.isArray(s.users)
    ? s.users.map((u) => ({
        ...u,
        active: u?.active !== false,
      }))
    : [];

  s.settings = {
    ...(s.settings || {}),
    lapsedBuyerDays: Number(s.settings?.lapsedBuyerDays) >= 7 ? Number(s.settings.lapsedBuyerDays) : 60,
  };

  // مهاجرت امن کانال‌های گروهی (حفظ پیام‌های قبلی و افزودن کانال اعلان‌ها و دسته‌بندی‌ها)
  const requiredChannels = [
    { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬', category: 'عمومی' },
    { id: 'ch_orders', name: 'سفارش‌ها', icon: '📦', category: 'کار روزانه' },
    { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️', category: 'کار روزانه' },
    { id: 'ch_announcements', name: 'اعلان‌ها', icon: '📣', category: 'مدیریت' },
  ];
  const existingCh = Array.isArray(s.teamChat?.channels) ? s.teamChat.channels : [];
  const mergedChannels = [];
  for (const def of requiredChannels) {
    const found = existingCh.find((c) => c?.id === def.id);
    mergedChannels.push(found ? { ...def, ...found, category: found.category || def.category } : { ...def });
  }
  for (const extra of existingCh) {
    if (extra?.id && !mergedChannels.some((c) => c.id === extra.id)) {
      mergedChannels.push({ category: 'عمومی', ...extra });
    }
  }
  if (!s.teamChat || typeof s.teamChat !== 'object') s.teamChat = {};
  s.teamChat.channels = mergedChannels;
  s.teamChat.tasks = Array.isArray(s.teamChat.tasks)
    ? s.teamChat.tasks.map((t) => ({
        ...t,
        scope: t?.scope === 'weekly' ? 'weekly' : 'daily',
        kind: t?.kind === 'assigned' || t?.kind === 'self' ? t.kind : 'self',
        assignedBy: t?.assignedBy || '',
        weekday: Number.isInteger(Number(t?.weekday)) ? Number(t.weekday) : 0,
        reminderTime: typeof t?.reminderTime === 'string' ? t.reminderTime : '',
      }))
    : [];

  // حفظ غیرمخرب آرشیو داده‌های نگاشت‌نشده نسخه قدیمی
  if (!s.legacyArchive || typeof s.legacyArchive !== 'object' || Array.isArray(s.legacyArchive)) {
    s.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
  } else {
    s.legacyArchive = {
      importedAt: Number(s.legacyArchive.importedAt) || 0,
      sources: Array.isArray(s.legacyArchive.sources) ? s.legacyArchive.sources : [],
      buckets:
        s.legacyArchive.buckets && typeof s.legacyArchive.buckets === 'object' && !Array.isArray(s.legacyArchive.buckets)
          ? s.legacyArchive.buckets
          : {},
    };
  }

  // مهاجرت امن شماره‌گذاری مشتری و سفارش (شروع از ۱۰۰۱، یکتا و غیرتکراری بدون از دست رفتن هیچ داده‌ای)
  migrateNumberingState(s);

  if (prevVer < 5) {
    s.schemaVersion = 5;
  }
  return s;
}

/**
 * مهاجرت امن و غیرمخرب شماره‌گذاری مشتریان و سفارش‌ها (شروع از ۱۰۰۱، یکتا و افزایشی ماندگار)
 * - هیچ مشتری یا سفارشی حذف نمی‌شود.
 * - کدهای معتبر موجود (>= 1001) حفظ می‌شوند و کدهای زیر ۱۰۰۱ یا تکراری یا خالی به‌صورت یکتا شماره‌گذاری می‌شوند.
 * - شمارنده‌ها در state.counters ذخیره می‌شوند تا پس از حذف یا ایمپورت اکسل هرگز شماره تکراری تولید نشود.
 */
export function migrateNumberingState(s) {
  if (!s || typeof s !== 'object') return s;
  if (!Array.isArray(s.customers)) s.customers = [];
  if (!Array.isArray(s.orders)) s.orders = [];

  const prevCounters = s.counters && typeof s.counters === 'object' ? s.counters : {};
  let nextCust = Math.max(1001, Number(prevCounters.nextCustomerCode) || 1001);
  let nextOrd = Math.max(1001, Number(prevCounters.nextOrderCode) || 1001);

  // ۱) یکتاسازی و مهاجرت کد مشتریان از ۱۰۰۱
  const usedCustCodes = new Set();
  const phoneToCust = new Map();

  for (const c of s.customers) {
    if (!c || typeof c !== 'object') continue;
    const ph = normalizePhone(c.phone);
    const cur = Number(c.code);
    if (Number.isInteger(cur) && cur >= 1001 && !usedCustCodes.has(cur)) {
      c.code = cur;
      usedCustCodes.add(cur);
      if (cur >= nextCust) nextCust = cur + 1;
    } else {
      c.code = 0; // نیاز به تخصیص جدید در گام بعد
    }
    if (ph && !phoneToCust.has(ph)) phoneToCust.set(ph, c);
  }

  for (const c of s.customers) {
    if (!c || typeof c !== 'object') continue;
    if (!Number.isInteger(Number(c.code)) || Number(c.code) < 1001) {
      while (usedCustCodes.has(nextCust)) nextCust += 1;
      c.code = nextCust;
      usedCustCodes.add(nextCust);
      nextCust += 1;
    }
  }

  // ۲) یکتاسازی و مهاجرت کد سفارش‌ها از ۱۰۰۱ (مرتب بر اساس تاریخ برای حفظ ترتیب زمانی)
  const usedOrdCodes = new Set();
  for (const o of s.orders) {
    if (!o || typeof o !== 'object') continue;
    const cur = Number(o.code);
    if (Number.isInteger(cur) && cur >= 1001 && !usedOrdCodes.has(cur)) {
      o.code = cur;
      usedOrdCodes.add(cur);
      if (cur >= nextOrd) nextOrd = cur + 1;
    } else {
      o.code = 0;
    }
  }

  const ordersNeedingCode = s.orders
    .filter((o) => o && typeof o === 'object' && (!Number.isInteger(Number(o.code)) || Number(o.code) < 1001))
    .sort((a, b) => String(a.date || '9999/99/99').localeCompare(String(b.date || '9999/99/99')));

  for (const o of ordersNeedingCode) {
    while (usedOrdCodes.has(nextOrd)) nextOrd += 1;
    o.code = nextOrd;
    usedOrdCodes.add(nextOrd);
    nextOrd += 1;
  }

  // ۳) اتصال شماره مشتری (customerCode) روی تمام سفارش‌ها و ساخت رکورد مشتری برای سفارش‌های بدون رکورد در customers
  const byCustCode = new Map(s.customers.filter((c) => c?.code >= 1001).map((c) => [Number(c.code), c]));
  const ordersChrono = [...s.orders]
    .filter((o) => o && typeof o === 'object')
    .sort((a, b) => String(a.date || '9999/99/99').localeCompare(String(b.date || '9999/99/99')));

  for (const o of ordersChrono) {
    const ph = normalizePhone(o.phone);
    let cust = null;
    if (Number.isInteger(Number(o.customerCode)) && byCustCode.has(Number(o.customerCode))) {
      cust = byCustCode.get(Number(o.customerCode));
    } else if (ph && phoneToCust.has(ph)) {
      cust = phoneToCust.get(ph);
    }

    if (!cust && (ph || o.customerName)) {
      let desired = Number(o.customerCode);
      if (!Number.isInteger(desired) || desired < 1001 || usedCustCodes.has(desired)) {
        while (usedCustCodes.has(nextCust)) nextCust += 1;
        desired = nextCust;
        nextCust += 1;
      } else if (desired >= nextCust) {
        nextCust = desired + 1;
      }
      usedCustCodes.add(desired);
      cust = {
        id: uid('cus'),
        code: desired,
        name: o.customerName || 'مشتری',
        phone: ph || '',
        city: o.city || '',
        birthday: '',
        favoriteColor: o.color || '',
        favoriteStyle: '',
        shoeSize: o.size || '',
        bonusPoints: 0,
        archived: false,
        notes: '',
      };
      s.customers.push(cust);
      byCustCode.set(cust.code, cust);
      if (ph) phoneToCust.set(ph, cust);
    }

    if (cust) {
      o.customerCode = cust.code;
    }
  }

  s.counters = {
    nextCustomerCode: Math.max(1001, nextCust),
    nextOrderCode: Math.max(1001, nextOrd),
  };

  return s;
}

function mergeHydratedState(parsed) {
  const starter = createStarterState();
  const mergedTemplates = Array.isArray(parsed.templates) ? [...parsed.templates] : [...starter.templates];
  starter.templates.forEach((tpl) => {
    if (!mergedTemplates.some((existing) => existing.id === tpl.id)) {
      mergedTemplates.push(tpl);
    }
  });
  return migrateStateToV5({
    ...starter,
    ...parsed,
    templates: mergedTemplates,
    lists: { ...starter.lists, ...(parsed.lists || {}) },
    accountingSettings: { ...starter.accountingSettings, ...(parsed.accountingSettings || {}) },
    settings: {
      ...starter.settings,
      ...(parsed.settings || {}),
      backendMode: parsed.settings?.backendMode === 'rest' ? 'rest' : 'local',
      domesticBaseUrl: parsed.settings?.domesticBaseUrl || starter.settings.domesticBaseUrl,
      alerts: { ...starter.settings.alerts, ...(parsed.settings?.alerts || {}) },
      dial: { ...starter.settings.dial, ...(parsed.settings?.dial || {}) },
    },
    teamChat: {
      ...starter.teamChat,
      ...(parsed.teamChat || {}),
      dms: Array.isArray(parsed.teamChat?.dms) ? parsed.teamChat.dms : starter.teamChat.dms,
      tasks: Array.isArray(parsed.teamChat?.tasks) ? parsed.teamChat.tasks : starter.teamChat.tasks,
    },
    supportChat: {
      ...starter.supportChat,
      ...(parsed.supportChat || {}),
      threads: Array.isArray(parsed.supportChat?.threads)
        ? parsed.supportChat.threads
        : starter.supportChat.threads,
    },
    users: Array.isArray(parsed.users) && parsed.users.length ? parsed.users : starter.users,
  });
}

function sectionFingerprint(val) {
  if (Array.isArray(val)) {
    const first = val[0];
    const last = val[val.length - 1];
    return `a:${val.length}:${first?.id || ''}:${first?.updatedAt || first?.at || ''}:${last?.id || ''}:${last?.updatedAt || last?.at || ''}`;
  }
  if (val && typeof val === 'object') {
    const keys = Object.keys(val);
    return `o:${keys.length}:${val.updatedAt || val.importedAt || ''}`;
  }
  return `v:${String(val ?? '')}`;
}

export class AppStore {
  #state;
  #listeners = new Set();
  #persistErrorListeners = new Set();
  #memorySnapshots = new Map();
  #pendingPersist = Promise.resolve(true);
  #persistTimer = null;
  #hasPendingWrite = false;
  #dirtySections = new Set();
  #hydrated = false;
  #hadLegacyLocalStorage = false;
  #legacyUpdatedAt = 0;
  #lastSavedAt = 0;
  #lastPersistError = '';
  #storageBackend = 'memory';
  #debounceMs = PERSIST_DEBOUNCE_MS;

  constructor({ debounceMs = PERSIST_DEBOUNCE_MS, autoHydrate = true } = {}) {
    this.#debounceMs = Math.max(0, Number(debounceMs) || 0);
    this.#state = this.#loadFromStorage();
    this.#bindUnloadFlush();
    if (autoHydrate && globalThis.indexedDB) {
      this.hydrateFromIndexedDb().catch(() => {});
    }
  }

  #bindUnloadFlush() {
    if (typeof globalThis.addEventListener !== 'function') return;
    const flushNow = () => {
      if (this.#hasPendingWrite || this.#persistTimer) {
        this.flushPersistence().catch(() => {});
      }
    };
    globalThis.addEventListener('pagehide', flushNow);
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', () => {
        if (globalThis.document.visibilityState === 'hidden') flushNow();
      });
    }
  }

  #loadFromStorage() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return createStarterState();
      const parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
        return createStarterState();
      }
      this.#hadLegacyLocalStorage = true;
      this.#legacyUpdatedAt = Number(parsed.updatedAt) || 0;
      this.#storageBackend = 'localStorage';
      return mergeHydratedState(parsed);
    } catch {
      return migrateStateToV5(createStarterState());
    }
  }

  getState() {
    return this.#state;
  }

  getPersistenceInfo() {
    return {
      key: LIVE_STATE_KV_KEY,
      backend: this.#storageBackend,
      debounceMs: this.#debounceMs,
      lastSavedAt: this.#lastSavedAt,
      lastError: this.#lastPersistError,
      pending: this.#hasPendingWrite || Boolean(this.#persistTimer),
    };
  }

  getDirtySections() {
    return Array.from(this.#dirtySections);
  }

  markDirtySections(sections = []) {
    for (const s of sections) {
      if (s && typeof s === 'string') this.#dirtySections.add(s);
    }
  }

  clearDirtySections(sections = null) {
    if (!sections) {
      this.#dirtySections.clear();
      return;
    }
    for (const s of sections) this.#dirtySections.delete(s);
  }

  getRoleState() {
    if (sessionStore.isAuthenticated()) {
      const serverRole = String(sessionStore.getUser()?.role || 'staff').toLowerCase();
      const mappedKey =
        serverRole === 'admin'
          ? 'admin'
          : serverRole === 'accountant'
            ? 'accountant'
            : serverRole === 'viewer'
              ? 'viewer'
              : 'operator';
      const authPreset = ROLE_PRESETS[mappedKey] || ROLE_PRESETS.operator;
      return {
        key: mappedKey,
        role: mappedKey,
        label: authPreset.label,
        isAdmin: mappedKey === 'admin',
        sections: [...(authPreset.sections || [])],
        permissions: [...(authPreset.permissions || [])],
      };
    }

    const key = this.#state.settings.activeRoleKey || 'admin';
    const preset = ROLE_PRESETS[key] || ROLE_PRESETS.admin;
    const activeName = this.#state.settings.operatorName || '';
    const matchedUser = (this.#state.users || []).find(
      (u) => u.name === activeName && (Array.isArray(u.sections) || Array.isArray(u.customSections))
    );
    const effKey = matchedUser?.roleKey && ROLE_PRESETS[matchedUser.roleKey] ? matchedUser.roleKey : key;
    const effPreset = ROLE_PRESETS[effKey] || preset;
    return {
      key: effKey,
      role: effKey,
      label: effPreset.label,
      isAdmin: effKey === 'admin',
      sections: matchedUser?.sections || matchedUser?.customSections || effPreset.sections || [],
      permissions: matchedUser?.permissions || matchedUser?.customPermissions || effPreset.permissions,
    };
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onPersistError(listener) {
    this.#persistErrorListeners.add(listener);
    return () => this.#persistErrorListeners.delete(listener);
  }

  #emitPersistError(message, err = null) {
    this.#lastPersistError = message;
    for (const fn of this.#persistErrorListeners) {
      try {
        fn(message, err);
      } catch {
        // ignore listener errors
      }
    }
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      try {
        globalThis.dispatchEvent(new CustomEvent('emperor:storage-error', { detail: { message, error: err?.message || '' } }));
      } catch {
        // ignore event dispatch errors
      }
    }
  }

  #persist() {
    this.#hasPendingWrite = true;
    if (this.#persistTimer) {
      clearTimeout(this.#persistTimer);
      this.#persistTimer = null;
    }
    const delay = this.#debounceMs;
    if (delay <= 0) {
      this.#enqueueWriteNow();
      return;
    }
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = null;
      this.#enqueueWriteNow();
    }, delay);
  }

  #enqueueWriteNow() {
    this.#pendingPersist = this.#pendingPersist
      .catch(() => false)
      .then(() => this.#writeNow());
    return this.#pendingPersist;
  }

  async #writeNow() {
    this.#hasPendingWrite = false;
    let serialized = '';
    try {
      serialized = JSON.stringify(this.#state);
    } catch (err) {
      this.#emitPersistError('خطا در آماده‌سازی داده‌ها برای ذخیره روی دستگاه. لطفاً از بخش ابزارها نسخه پشتیبان بگیرید.', err);
      return false;
    }

    const stamp = this.#state.updatedAt || Date.now();
    const rev = this.#state.rev || 1;

    // مسیر اصلی: ذخیره غیرمسدودکننده در IndexedDB با کلید emperor_leather_big (بدون محدودیت ۵ مگابایت localStorage)
    if (globalThis.indexedDB) {
      const idbResult = await writeKvRecord(LIVE_STATE_KV_KEY, { updatedAt: stamp, rev, payload: serialized });
      if (idbResult.ok) {
        this.#storageBackend = 'indexeddb';
        this.#lastSavedAt = Date.now();
        this.#lastPersistError = '';
        try {
          globalThis.localStorage?.removeItem(STORAGE_KEY);
          globalThis.localStorage?.setItem(
            STORAGE_OVERFLOW_KEY,
            JSON.stringify({ updatedAt: stamp, rev, storage: 'indexeddb', key: LIVE_STATE_KV_KEY })
          );
        } catch {
          // نشانگر کوچک اختیاری است؛ داده اصلی در IndexedDB ذخیره شده است
        }
        return true;
      }

      // در صورت خطای IndexedDB، تلاش برای ذخیره اضطراری در localStorage و در صورت شکست، نمایش خطای واضح
      try {
        if (globalThis.localStorage) {
          globalThis.localStorage.setItem(STORAGE_KEY, serialized);
          this.#storageBackend = 'localStorage';
          this.#lastSavedAt = Date.now();
          this.#emitPersistError(
            'ذخیره در IndexedDB با خطا مواجه شد؛ داده‌ها موقتاً در localStorage ذخیره شدند. لطفاً نسخه پشتیبان تهیه کنید.',
            idbResult.error
          );
          return true;
        }
      } catch (lsErr) {
        this.#emitPersistError(
          'خطا در ذخیره اطلاعات روی دستگاه! حافظه IndexedDB و localStorage قابل نوشتن نیست. لطفاً فوراً از بخش ابزارها نسخه پشتیبان بگیرید.',
          lsErr || idbResult.error
        );
        return false;
      }

      this.#emitPersistError(
        'خطا در ذخیره اطلاعات در IndexedDB! تغییرات شما ممکن است با بستن صفحه از بین برود. لطفاً نسخه پشتیبان بگیرید.',
        idbResult.error
      );
      return false;
    }

    // محیط بدون IndexedDB (مانند تست‌های Node.js یا مرورگر محدود)
    if (globalThis.localStorage) {
      try {
        globalThis.localStorage.setItem(STORAGE_KEY, serialized);
        this.#storageBackend = 'localStorage';
        this.#lastSavedAt = Date.now();
        this.#lastPersistError = '';
        return true;
      } catch (err) {
        this.#emitPersistError(
          'خطا در ذخیره اطلاعات در حافظه مرورگر (احتمال پر شدن سهمیه localStorage). لطفاً نسخه پشتیبان بگیرید.',
          err
        );
        return false;
      }
    }

    this.#storageBackend = 'memory';
    this.#lastSavedAt = Date.now();
    return true;
  }

  async flushPersistence() {
    if (this.#persistTimer) {
      clearTimeout(this.#persistTimer);
      this.#persistTimer = null;
      return this.#enqueueWriteNow();
    }
    if (this.#hasPendingWrite) {
      return this.#enqueueWriteNow();
    }
    try {
      return await this.#pendingPersist;
    } catch {
      return false;
    }
  }

  async hydrateFromIndexedDb() {
    if (this.#hydrated || !globalThis.indexedDB) return false;
    this.#hydrated = true;
    try {
      let rec = await readKvRecord(LIVE_STATE_KV_KEY);
      let migratedLegacyKey = false;
      if (!rec || !rec.payload) {
        const oldRec = await readKvRecord(LEGACY_LIVE_STATE_KV_KEY);
        if (oldRec && oldRec.payload) {
          rec = oldRec;
          migratedLegacyKey = true;
        }
      }

      const idbUpdatedAt = Number(rec?.updatedAt) || 0;
      const localUpdatedAt = this.#hadLegacyLocalStorage ? this.#legacyUpdatedAt : 0;
      const inMemoryUpdatedAt = Number(this.#state?.updatedAt) || 0;

      // اگر نسخه IndexedDB جدیدتر یا برابر بود و داده معتبر داشت، آن را بارگذاری کن
      const shouldUseIdb =
        Boolean(rec?.payload) &&
        (idbUpdatedAt >= localUpdatedAt || !this.#hadLegacyLocalStorage) &&
        (idbUpdatedAt >= inMemoryUpdatedAt || !this.#hadLegacyLocalStorage);

      let loadedFromIdb = false;
      if (shouldUseIdb) {
        const parsed = safeJsonParse(rec.payload, null);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.orders)) {
          this.#state = mergeHydratedState(parsed);
          this.#storageBackend = 'indexeddb';
          loadedFromIdb = true;
        }
      }

      // مهاجرت یک‌باره از localStorage (یا کلید قدیمی app_state_v4) به emperor_leather_big در IndexedDB
      if (this.#hadLegacyLocalStorage || migratedLegacyKey) {
        const migratedOk = await this.#writeNow();
        if (migratedOk) {
          this.#hadLegacyLocalStorage = false;
          try {
            globalThis.localStorage?.removeItem(STORAGE_KEY);
          } catch {
            // ignore
          }
          if (migratedLegacyKey) {
            await deleteKvRecord(LEGACY_LIVE_STATE_KV_KEY);
          }
        }
      }

      if (loadedFromIdb) {
        this.#notify();
        return true;
      }
      return false;
    } catch (err) {
      this.#emitPersistError('خطا در خواندن اطلاعات از IndexedDB. در حال استفاده از حافظه موقت.', err);
      return false;
    }
  }

  #notify() {
    for (const fn of this.#listeners) {
      fn(this.#state);
    }
  }

  update(mutator, auditAction = '', sectionHints = null) {
    const beforeRefs = {};
    const beforePrints = {};
    for (const key of TRACKED_SECTIONS) {
      beforeRefs[key] = this.#state[key];
      beforePrints[key] = sectionFingerprint(this.#state[key]);
    }

    mutator(this.#state);
    this.#state.updatedAt = Date.now();
    this.#state.rev = (this.#state.rev || 1) + 1;

    if (auditAction) {
      this.#state.auditLog.unshift({
        id: uid('log'),
        at: Date.now(),
        actor: this.#state.settings.operatorName || 'کاربر',
        action: auditAction,
      });
      if (this.#state.auditLog.length > AUDIT_LOG_MAX) {
        this.#state.auditLog.length = AUDIT_LOG_MAX;
      }
      this.#dirtySections.add('auditLog');
    }

    if (Array.isArray(sectionHints) && sectionHints.length) {
      this.markDirtySections(sectionHints);
    } else if (typeof sectionHints === 'string' && sectionHints) {
      this.#dirtySections.add(sectionHints);
    }

    let detectedAny = false;
    for (const key of TRACKED_SECTIONS) {
      if (this.#state[key] !== beforeRefs[key] || sectionFingerprint(this.#state[key]) !== beforePrints[key]) {
        this.#dirtySections.add(key);
        detectedAny = true;
      }
    }
    // اگر داخل یک آرایه یا شیء به‌صورت in-place تغییر رخ داد (بدون تغییر طول/اول/آخر)، همگام‌سازی کامل امن را نشانه‌گذاری کن
    if (!detectedAny && !sectionHints) {
      this.#dirtySections.add('*');
    }

    this.#persist();
    this.#notify();
  }

  replaceAll(newState, auditAction = 'بازیابی نسخه پشتیبان') {
    const starter = createStarterState();
    this.#state = migrateStateToV5({
      ...starter,
      ...newState,
      updatedAt: Date.now(),
    });
    if (auditAction) {
      this.#state.auditLog.unshift({
        id: uid('log'),
        at: Date.now(),
        actor: this.#state.settings.operatorName || 'کاربر',
        action: auditAction,
      });
      if (this.#state.auditLog.length > AUDIT_LOG_MAX) {
        this.#state.auditLog.length = AUDIT_LOG_MAX;
      }
    }
    this.#dirtySections.add('*');
    this.#persist();
    this.#notify();
  }

  nextOrderCode() {
    const used = new Set(this.#state.orders.map((o) => Number(o?.code)).filter((n) => Number.isInteger(n) && n >= 1001));
    let next = Math.max(
      1001,
      Number(this.#state.counters?.nextOrderCode) || 1001,
      ...Array.from(used, (n) => n + 1)
    );
    while (used.has(next)) next += 1;
    if (!this.#state.counters) this.#state.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
    this.#state.counters.nextOrderCode = next + 1;
    return next;
  }

  peekNextOrderCode() {
    const used = new Set(this.#state.orders.map((o) => Number(o?.code)).filter((n) => Number.isInteger(n) && n >= 1001));
    let next = Math.max(
      1001,
      Number(this.#state.counters?.nextOrderCode) || 1001,
      ...Array.from(used, (n) => n + 1)
    );
    while (used.has(next)) next += 1;
    return next;
  }

  nextCustomerCode() {
    const used = new Set(this.#state.customers.map((c) => Number(c?.code)).filter((n) => Number.isInteger(n) && n >= 1001));
    let next = Math.max(
      1001,
      Number(this.#state.counters?.nextCustomerCode) || 1001,
      ...Array.from(used, (n) => n + 1)
    );
    while (used.has(next)) next += 1;
    if (!this.#state.counters) this.#state.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
    this.#state.counters.nextCustomerCode = next + 1;
    return next;
  }

  peekNextCustomerCode() {
    const used = new Set(this.#state.customers.map((c) => Number(c?.code)).filter((n) => Number.isInteger(n) && n >= 1001));
    let next = Math.max(
      1001,
      Number(this.#state.counters?.nextCustomerCode) || 1001,
      ...Array.from(used, (n) => n + 1)
    );
    while (used.has(next)) next += 1;
    return next;
  }

  findCustomerByCode(customerCode) {
    const code = Number(customerCode);
    if (!Number.isInteger(code) || code < 1001) return null;
    return this.#state.customers.find((c) => Number(c?.code) === code) || null;
  }

  ensureCustomerForOrder(order) {
    const phone = normalizePhone(order.phone);
    const desiredCode = Number(order.customerCode);
    let exists = null;

    if (Number.isInteger(desiredCode) && desiredCode >= 1001) {
      exists = this.#state.customers.find((c) => Number(c?.code) === desiredCode) || null;
    }
    if (!exists && phone) {
      exists = this.#state.customers.find((c) => normalizePhone(c.phone) === phone) || null;
    }

    if (!exists) {
      const used = new Set(this.#state.customers.map((c) => Number(c?.code)).filter((n) => Number.isInteger(n) && n >= 1001));
      let assignedCode;
      if (Number.isInteger(desiredCode) && desiredCode >= 1001 && !used.has(desiredCode)) {
        assignedCode = desiredCode;
        if (!this.#state.counters) this.#state.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
        if (assignedCode >= (Number(this.#state.counters.nextCustomerCode) || 1001)) {
          this.#state.counters.nextCustomerCode = assignedCode + 1;
        }
      } else {
        assignedCode = this.nextCustomerCode();
      }
      exists = {
        id: uid('cus'),
        code: assignedCode,
        name: order.customerName || 'مشتری',
        phone: phone || '',
        city: order.city || '',
        birthday: '',
        favoriteColor: order.color || '',
        favoriteStyle: '',
        shoeSize: order.size || '',
        bonusPoints: 0,
        archived: false,
        notes: '',
      };
      this.#state.customers.push(exists);
    } else {
      if (!exists.city && order.city) exists.city = order.city;
      if (!exists.phone && phone) exists.phone = phone;
      if ((!exists.name || exists.name === 'مشتری') && order.customerName) exists.name = order.customerName;
    }

    order.customerCode = exists.code;
    return exists;
  }

  /**
   * ذخیره اسنپ‌شات خودکار در IndexedDB (بکاپ روزانه و اسنپ‌شات برگشت با سقف حداکثر MAX_SNAPSHOTS نسخه)
   */
  async saveSnapshot(label = toJalaliISO(), extra = null) {
    const key = `snap_${label}`;
    const record = {
      key,
      label,
      createdAt: Date.now(),
      payload: JSON.stringify(this.#state),
      extra: extra ? JSON.stringify(extra) : '',
    };
    this.#memorySnapshots.set(key, record);
    if (globalThis.indexedDB) {
      try {
        const db = await openBackupDb();
        await new Promise((resolve, reject) => {
          const tx = db.transaction(BACKUP_STORE_NAME, 'readwrite');
          tx.objectStore(BACKUP_STORE_NAME).put(record);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        });
      } catch {
        // fallback kept in memorySnapshots
      }
    }
    await this.pruneSnapshots(MAX_SNAPSHOTS);
    return true;
  }

  async deleteSnapshot(key) {
    if (!key) return false;
    this.#memorySnapshots.delete(key);
    if (!globalThis.indexedDB) return true;
    try {
      const db = await openBackupDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readwrite');
        tx.objectStore(BACKUP_STORE_NAME).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  /**
   * حذف ایمن اسنپ‌شات‌های قدیمی‌تر از سقف مجاز (با اولویت حفظ نسخه‌های برگشت بحرانی)
   */
  async pruneSnapshots(maxKeep = MAX_SNAPSHOTS) {
    const limit = Math.max(1, Number(maxKeep) || MAX_SNAPSHOTS);
    const all = await this.listSnapshots();
    if (all.length <= limit) {
      return { removedCount: 0, removedKeys: [], freedBytes: 0, remaining: all.length };
    }
    const protectedSet = new Set(PROTECTED_SNAPSHOT_KEYS);
    const protectedItems = all.filter((s) => protectedSet.has(s.key));
    const regularItems = all.filter((s) => !protectedSet.has(s.key));
    const keepRegularCount = Math.max(0, limit - protectedItems.length);
    const toRemove = regularItems.slice(keepRegularCount);

    let freedBytes = 0;
    const removedKeys = [];
    for (const item of toRemove) {
      const bytes = (item.payload?.length || 0) + (item.extra?.length || 0);
      await this.deleteSnapshot(item.key);
      removedKeys.push(item.key);
      freedBytes += bytes;
    }
    return {
      removedCount: removedKeys.length,
      removedKeys,
      freedBytes,
      remaining: all.length - removedKeys.length,
    };
  }

  async inspectLegacyKvRecord() {
    const rec = await readKvRecord(LEGACY_LIVE_STATE_KV_KEY);
    if (!rec) return { exists: false, bytes: 0, liveExists: Boolean(await readKvRecord(LIVE_STATE_KV_KEY)) };
    const liveRec = await readKvRecord(LIVE_STATE_KV_KEY);
    return {
      exists: true,
      bytes: JSON.stringify(rec).length,
      liveExists: Boolean(liveRec?.payload),
    };
  }

  async deleteLegacyKvRecordIfSafe() {
    const liveRec = await readKvRecord(LIVE_STATE_KV_KEY);
    if (!liveRec?.payload) {
      return { deleted: false, bytes: 0 };
    }
    const oldRec = await readKvRecord(LEGACY_LIVE_STATE_KV_KEY);
    if (!oldRec) return { deleted: false, bytes: 0 };
    const bytes = JSON.stringify(oldRec).length;
    const ok = await deleteKvRecord(LEGACY_LIVE_STATE_KV_KEY);
    return { deleted: ok, bytes: ok ? bytes : 0 };
  }

  trimAuditLog(maxKeep = AUDIT_LOG_MAX) {
    const limit = Math.max(10, Number(maxKeep) || AUDIT_LOG_MAX);
    const beforeCount = Array.isArray(this.#state.auditLog) ? this.#state.auditLog.length : 0;
    if (beforeCount <= limit) return { removedCount: 0, freedBytes: 0, beforeCount, afterCount: beforeCount };
    const removed = this.#state.auditLog.slice(limit);
    const freedBytes = JSON.stringify(removed).length;
    this.update((s) => {
      s.auditLog = s.auditLog.slice(0, limit);
    }, '', ['auditLog']);
    return { removedCount: removed.length, freedBytes, beforeCount, afterCount: limit };
  }

  async listSnapshots() {
    const byKey = new Map();
    for (const [k, v] of this.#memorySnapshots.entries()) {
      byKey.set(k, v);
    }
    if (globalThis.indexedDB) {
      try {
        const db = await openBackupDb();
        const dbItems = await new Promise((resolve, reject) => {
          const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
          const req = tx.objectStore(BACKUP_STORE_NAME).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
        for (const item of dbItems) {
          if (item?.key) byKey.set(item.key, item);
        }
      } catch {
        // fallback to memory snapshots
      }
    }
    return Array.from(byKey.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async restoreSnapshot(key, { onExtra } = {}) {
    if (!key) return false;
    let record = null;
    if (globalThis.indexedDB) {
      try {
        const db = await openBackupDb();
        record = await new Promise((resolve, reject) => {
          const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
          const req = tx.objectStore(BACKUP_STORE_NAME).get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
      } catch {
        record = null;
      }
    }
    if (!record) {
      record = this.#memorySnapshots.get(key) || null;
    }
    if (!record || !record.payload) return false;
    const parsed = safeJsonParse(record.payload, null);
    if (!parsed || typeof parsed !== 'object') return false;
    this.replaceAll(parsed, `بازگردانی اسنپ‌شات محلی (${record.label || key})`);
    if (record.extra && typeof onExtra === 'function') {
      const parsedExtra = safeJsonParse(record.extra, null);
      if (parsedExtra && typeof parsedExtra === 'object') {
        try {
          onExtra(parsedExtra);
        } catch {
          // ignore extra restore errors
        }
      }
    }
    return true;
  }
}

function openBackupDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BACKUP_DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BACKUP_STORE_NAME)) {
        db.createObjectStore(BACKUP_STORE_NAME, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(KV_STORE_NAME)) {
        db.createObjectStore(KV_STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function writeKvRecord(key, value) {
  if (!globalThis.indexedDB) return { ok: false, error: new Error('IndexedDB unavailable') };
  try {
    const db = await openBackupDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(KV_STORE_NAME, 'readwrite');
      tx.objectStore(KV_STORE_NAME).put({ key, ...value });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error };
  }
}

async function readKvRecord(key) {
  if (!globalThis.indexedDB) return null;
  try {
    const db = await openBackupDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(KV_STORE_NAME, 'readonly');
      const req = tx.objectStore(KV_STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function deleteKvRecord(key) {
  if (!globalThis.indexedDB) return false;
  try {
    const db = await openBackupDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(KV_STORE_NAME, 'readwrite');
      tx.objectStore(KV_STORE_NAME).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}

export const store = new AppStore();
