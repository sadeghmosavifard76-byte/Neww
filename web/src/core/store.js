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
      title: 'اطلاع‌رسانی کد رهگیری ارسال',
      body: 'سلام {name} عزیز 🌹\nسفارش شما ({code}) از «امپراطور چرم» با «{carrier}» ارسال شد.\nکد رهگیری:\n{barcode}\nلینک پیگیری:\n{trackUrl}',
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
      themePreset: 'burgundy',
      themeCustomColor: '#500719',
      motion3d: true,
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
  const alreadyV5 = prevVer >= 5;

  if (!Array.isArray(s.orders)) s.orders = [];
  if (!Array.isArray(s.calls)) s.calls = [];
  if (!Array.isArray(s.expenses)) s.expenses = [];
  if (!Array.isArray(s.users)) s.users = [];

  if (!alreadyV5) {
    const today = toJalaliISO();
    for (let i = 0; i < s.orders.length; i += 1) {
      const o = s.orders[i];
      if (!o || typeof o !== 'object') continue;
      if (!Array.isArray(o.history)) o.history = [];
      if (!Array.isArray(o.returns)) o.returns = [];
      if (o.barcodeNotifiedAt === undefined) o.barcodeNotifiedAt = o.barcodeNotified ? o.updatedAt || '' : '';
      if (o.barcodeNotifiedBy === undefined) o.barcodeNotifiedBy = '';
    }
    for (let i = 0; i < s.calls.length; i += 1) {
      const c = s.calls[i];
      if (!c || typeof c !== 'object') continue;
      c.date = c.date || today;
      c.time = typeof c.time === 'string' ? c.time.trim() : '';
      c.ts = Number.isFinite(Number(c.ts)) ? Number(c.ts) : 0;
      c.direction = c.direction === 'inbound' || c.direction === 'outbound' ? c.direction : 'outbound';
      c.missed = typeof c.missed === 'boolean' ? c.missed : c.result === 'بی‌پاسخ' || c.result === 'عدم پاسخ';
      c.durationSec = Number.isFinite(Number(c.durationSec)) ? Math.max(0, Math.round(Number(c.durationSec))) : 0;
      c.operator = c.operator || 'نامشخص';
      c.topic = c.topic || 'سایر';
    }
    for (let i = 0; i < s.expenses.length; i += 1) {
      const e = s.expenses[i];
      if (!e || typeof e !== 'object') continue;
      e.date = e.date || today;
      e.title = e.title || e.note || 'هزینه';
      e.amount = Math.max(0, Math.round(Number(e.amount) || 0));
      e.category = e.category || e.type || 'سایر';
      if (e.customerPhone === undefined) e.customerPhone = '';
      if (e.orderId === undefined) e.orderId = '';
    }
    for (let i = 0; i < s.users.length; i += 1) {
      if (s.users[i] && s.users[i].active === undefined) s.users[i].active = true;
    }
  }

  s.settings = {
    ...(s.settings || {}),
    themePreset: s.settings?.themePreset || 'burgundy',
    themeCustomColor: s.settings?.themeCustomColor || '#500719',
    motion3d: typeof s.settings?.motion3d === 'boolean' ? s.settings.motion3d : true,
    lapsedBuyerDays: Number(s.settings?.lapsedBuyerDays) >= 7 ? Number(s.settings.lapsedBuyerDays) : 60,
  };

  if (!s.teamChat || typeof s.teamChat !== 'object') s.teamChat = {};
  const existingCh = Array.isArray(s.teamChat.channels) ? s.teamChat.channels : [];
  if (!alreadyV5 || existingCh.length < 4) {
    const requiredChannels = [
      { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬', category: 'عمومی' },
      { id: 'ch_orders', name: 'سفارش‌ها', icon: '📦', category: 'کار روزانه' },
      { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️', category: 'کار روزانه' },
      { id: 'ch_announcements', name: 'اعلان‌ها', icon: '📣', category: 'مدیریت' },
    ];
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
    s.teamChat.channels = mergedChannels;
  }
  if (!Array.isArray(s.teamChat.tasks)) s.teamChat.tasks = [];
  else if (!alreadyV5) {
    for (let i = 0; i < s.teamChat.tasks.length; i += 1) {
      const t = s.teamChat.tasks[i];
      if (!t) continue;
      t.scope = t.scope === 'weekly' ? 'weekly' : 'daily';
      t.kind = t.kind === 'assigned' || t.kind === 'self' ? t.kind : 'self';
      t.assignedBy = t.assignedBy || '';
      t.weekday = Number.isInteger(Number(t.weekday)) ? Number(t.weekday) : 0;
      t.reminderTime = typeof t.reminderTime === 'string' ? t.reminderTime : '';
    }
  }

  if (!s.legacyArchive || typeof s.legacyArchive !== 'object' || Array.isArray(s.legacyArchive)) {
    s.legacyArchive = { importedAt: 0, sources: [], buckets: {} };
  }

  // در نسخه ۵ اگر شماره‌گذاری مشتریان و سفارش‌ها از قبل معتبر باشد، از مرتب‌سازی سنگین صرف‌نظر کن
  let needsNumbering = !alreadyV5 || !(s.counters?.nextOrderCode >= 1001 && s.counters?.nextCustomerCode >= 1001);
  if (!needsNumbering) {
    const custs = Array.isArray(s.customers) ? s.customers : [];
    for (let i = 0; i < custs.length; i += 1) {
      const c = custs[i];
      if (c && (!Number.isInteger(c.code) || c.code < 1001)) {
        needsNumbering = true;
        break;
      }
    }
  }
  if (!needsNumbering) {
    for (let i = 0; i < s.orders.length; i += 1) {
      const o = s.orders[i];
      if (o && (!Number.isInteger(o.code) || o.code < 1001 || (o.phone && (!Number.isInteger(o.customerCode) || o.customerCode < 1001)))) {
        needsNumbering = true;
        break;
      }
    }
  }
  if (needsNumbering) {
    migrateNumberingState(s);
  }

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

  const cmpDate = (a, b) => {
    const ad = String(a.date || '9999/99/99');
    const bd = String(b.date || '9999/99/99');
    return ad < bd ? -1 : ad > bd ? 1 : 0;
  };

  const ordersNeedingCode = s.orders
    .filter((o) => o && typeof o === 'object' && (!Number.isInteger(Number(o.code)) || Number(o.code) < 1001))
    .sort(cmpDate);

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
    .sort(cmpDate);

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
      themePreset: parsed.settings?.themePreset || starter.settings.themePreset,
      themeCustomColor: parsed.settings?.themeCustomColor || starter.settings.themeCustomColor,
      motion3d: typeof parsed.settings?.motion3d === 'boolean' ? parsed.settings.motion3d : starter.settings.motion3d,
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

// ادغام داده‌ی دیسک با تغییرات درون‌حافظه‌ای پیش از پایان بارگذاری تنبل (بر پایه‌ی id؛ موارد درون‌حافظه جلو می‌مانند)
function unionById(mem, disk) {
  if (!Array.isArray(disk) || !disk.length) return { list: Array.isArray(mem) ? mem : [], merged: false };
  if (!Array.isArray(mem) || !mem.length) return { list: disk, merged: false };
  const ids = new Set();
  for (const x of mem) if (x && x.id !== undefined) ids.add(x.id);
  const extra = disk.filter((x) => !(x && x.id !== undefined && ids.has(x.id)));
  return { list: extra.length ? [...mem, ...extra] : mem, merged: true };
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
  #pendingIdbSections = new Set();
  #dirtySections = new Set();
  #hydrated = false;
  #hydratePromise = null;
  #hydrateDone = false;
  #preHydrateQueue = [];
  #chunkedMode = false;
  #loadedDeferred = new Set(['orders_history', 'orders_archived', 'customers', 'calls', 'parcels', 'expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog']);
  #deferredLoadPromise = null;
  #metaCounts = null;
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
      chunked: this.#chunkedMode,
      debounceMs: this.#debounceMs,
      lastSavedAt: this.#lastSavedAt,
      lastError: this.#lastPersistError,
      pending: this.#hasPendingWrite || Boolean(this.#persistTimer),
    };
  }

  getMetaCounts() {
    const ordersHistoryLoaded = !this.#chunkedMode || this.#loadedDeferred.has('orders_history');
    const callsLoaded = !this.#chunkedMode || this.#loadedDeferred.has('calls');
    const customersLoaded = !this.#chunkedMode || this.#loadedDeferred.has('customers');
    const m = this.#chunkedMode && this.#metaCounts ? this.#metaCounts : null;
    const openTasks = !this.#chunkedMode || this.#loadedDeferred.has('teamChat')
      ? (this.#state.teamChat?.tasks || []).filter((t) => t && !t.done).length
      : m?.openTasks || 0;
    const openSupport = !this.#chunkedMode || this.#loadedDeferred.has('supportChat')
      ? (this.#state.supportChat?.threads || []).filter((t) => t && !t.resolved).length
      : m?.openSupport || 0;
    return {
      openTasks,
      openSupport,
      ordersHistoryLoaded,
      callsLoaded,
      customersLoaded,
      historyActiveCount: ordersHistoryLoaded ? 0 : m?.historyActiveCount || 0,
      historySales: ordersHistoryLoaded ? 0 : m?.historySales || 0,
      openFollowUpsCount: m?.openFollowUpsCount || 0,
      missedCallsCount: m?.missedCallsCount || 0,
      topFollowUps: m?.topFollowUps || [],
      bdaysDate: m?.bdaysDate || '',
      bdays3Count: m?.bdays3Count || 0,
      upcomingBirthdays: m?.upcomingBirthdays || [],
    };
  }

  isSectionLoaded(sectionName) {
    if (!this.#chunkedMode) return true;
    if (sectionName === 'orders') {
      return this.#loadedDeferred.has('orders_history') && this.#loadedDeferred.has('orders_archived');
    }
    return this.#loadedDeferred.has(sectionName);
  }

  async ensureSectionsLoaded(sections = []) {
    if (!this.#chunkedMode || !globalThis.indexedDB) return true;
    const needed = [];
    for (const s of sections) {
      const expanded = s === 'orders' ? ['orders_history', 'orders_archived'] : [s];
      for (const key of expanded) {
        if (key && !this.#loadedDeferred.has(key) && DEFERRED_NAMES.has(key) && !needed.includes(key)) {
          needed.push(key);
        }
      }
    }
    if (!needed.length) return true;
    try {
      const [db, mod] = await Promise.all([openBackupDb(), loadChunkedMod()]);
      const recs = await mod.readDeferredChunkRecords(db, KV_STORE_NAME, needed);
      let changed = false;
      let existingOrderIds = null;
      for (const name of needed) {
        if (this.#loadedDeferred.has(name)) continue;
        this.#loadedDeferred.add(name);
        const val = recs[name];
        if (val === undefined) continue;
        if ((name === 'orders_history' || name === 'orders_archived') && Array.isArray(val) && val.length) {
          if (!existingOrderIds) {
            existingOrderIds = new Set(this.#state.orders.map((o) => o?.id));
          }
          for (let i = 0; i < val.length; i += 1) {
            const o = val[i];
            if (o && !existingOrderIds.has(o.id)) {
              existingOrderIds.add(o.id);
              this.#state.orders.push(o);
              changed = true;
            }
          }
        } else if (name === 'customers' && Array.isArray(val)) {
          const u = unionById(this.#state.customers, val);
          this.#state.customers = u.list;
          if (u.merged) {
            this.#dirtySections.add('customers');
            this.#pendingIdbSections.add('customers');
          }
          changed = true;
        } else if (name === 'calls' && Array.isArray(val)) {
          const u = unionById(this.#state.calls, val);
          this.#state.calls = u.list;
          if (u.merged) {
            this.#dirtySections.add('calls');
            this.#pendingIdbSections.add('calls');
          }
          changed = true;
        } else if (name === 'parcels' && Array.isArray(val)) {
          const u = unionById(this.#state.parcels, val);
          this.#state.parcels = u.list;
          if (u.merged) {
            this.#dirtySections.add('parcels');
            this.#pendingIdbSections.add('parcels');
          }
          changed = true;
        } else if (name === 'expenses' && Array.isArray(val)) {
          const u = unionById(this.#state.expenses, val);
          this.#state.expenses = u.list;
          if (u.merged) {
            this.#dirtySections.add('expenses');
            this.#pendingIdbSections.add('expenses');
          }
          changed = true;
        } else if (name === 'teamChat' && val && typeof val === 'object') {
          const memTc = this.#state.teamChat || {};
          const mergedTc = { ...memTc, ...val };
          let tcMerged = false;
          for (const k of ['messages', 'dms', 'tasks']) {
            const u = unionById(memTc[k], val[k]);
            mergedTc[k] = u.list;
            if (u.merged) tcMerged = true;
          }
          this.#state.teamChat = mergedTc;
          if (tcMerged) {
            this.#dirtySections.add('teamChat');
            this.#pendingIdbSections.add('teamChat');
          }
          changed = true;
        } else if (name === 'supportChat' && val && typeof val === 'object') {
          const memSc = this.#state.supportChat || {};
          const mergedSc = { ...memSc, ...val };
          const us = unionById(memSc.threads, val.threads);
          mergedSc.threads = us.list;
          this.#state.supportChat = mergedSc;
          if (us.merged) {
            this.#dirtySections.add('supportChat');
            this.#pendingIdbSections.add('supportChat');
          }
          changed = true;
        } else if (name === 'legacyArchive' && val && typeof val === 'object') {
          this.#state.legacyArchive = val;
          changed = true;
        } else if (name === 'auditLog' && Array.isArray(val)) {
          if (this.#state.auditLog.length <= 1) this.#state.auditLog = val;
          changed = true;
        }
      }
      return changed;
    } catch {
      return false;
    }
  }

  async ensureAllLoaded() {
    return this.ensureSectionsLoaded(Array.from(DEFERRED_NAMES));
  }

  #scheduleDeferredHydration() {
    if (!this.#chunkedMode || this.#deferredLoadPromise) return;
    const batches = [
      ['orders_history'],
      ['customers'],
      ['calls'],
      ['orders_archived', 'parcels'],
      ['expenses', 'teamChat', 'supportChat', 'legacyArchive', 'auditLog'],
    ];
    let idx = 0;
    const scheduleNext = (delayMs) => {
      if (idx >= batches.length) {
        this.#deferredLoadPromise = null;
        return;
      }
      const runBatch = () => {
        const batch = batches[idx++];
        this.#deferredLoadPromise = this.ensureSectionsLoaded(batch)
          .catch(() => false)
          .finally(() => scheduleNext(250));
      };
      setTimeout(() => {
        if (typeof globalThis.requestIdleCallback === 'function') {
          globalThis.requestIdleCallback(runBatch, { timeout: 2500 });
        } else {
          runBatch();
        }
      }, delayMs);
    };
    scheduleNext(350);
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
    this.#hasPendingWrite = false;
    this.#pendingPersist = this.#pendingPersist
      .catch(() => false)
      .then(async () => {
        // هرگز قبل از پایان بارگذاری اولیه چیزی ننویس (وضعیت ناقص نباید جای داده‌ی کامل را بگیرد)
        if (this.#hydratePromise && !this.#hydrateDone) {
          try { await this.#hydratePromise; } catch { /* ignore */ }
        }
        return this.#writeNow();
      });
    return this.#pendingPersist;
  }

  async #writeNow() {
    this.#hasPendingWrite = false;
    const dirtyNow = Array.from(this.#pendingIdbSections);
    this.#pendingIdbSections.clear();

    const stamp = this.#state.updatedAt || Date.now();
    const rev = this.#state.rev || 1;

    // مسیر سریع و تکه‌ای در IndexedDB برای داده‌های بزرگ (فقط بخش‌های تغییرکرده ذخیره می‌شوند، نه کل ۱۰ مگابایت)
    if (globalThis.indexedDB && (this.#chunkedMode || this.#isLargeState())) {
      try {
        const [db, mod] = await Promise.all([openBackupDb(), loadChunkedMod()]);
        const writeAll = !this.#chunkedMode || dirtyNow.includes('*');
        const res = await mod.writeChangedChunks(db, KV_STORE_NAME, LIVE_STATE_KV_KEY, this.#state, dirtyNow, {
          writeAll,
          loadedDeferred: this.#loadedDeferred,
          prevMetaCounts: this.#metaCounts,
        });
        this.#chunkedMode = true;
        if (res?.metaCounts) this.#metaCounts = res.metaCounts;
        this.#storageBackend = 'indexeddb-chunked';
        this.#lastSavedAt = Date.now();
        this.#lastPersistError = '';
        try {
          globalThis.localStorage?.removeItem(STORAGE_KEY);
          globalThis.localStorage?.setItem(
            STORAGE_OVERFLOW_KEY,
            JSON.stringify({ updatedAt: stamp, rev, storage: 'indexeddb-chunked', key: LIVE_STATE_KV_KEY })
          );
        } catch {
          // نشانگر اختیاری
        }
        return true;
      } catch (chunkErr) {
        // در صورت شکست مسیر تکه‌ای، به مسیر استاندارد fallback می‌کنیم
        this.#lastPersistError = chunkErr?.message || '';
      }
    }

    let serialized = '';
    try {
      serialized = JSON.stringify(this.#state);
    } catch (err) {
      this.#emitPersistError('خطا در آماده‌سازی داده‌ها برای ذخیره روی دستگاه. لطفاً از بخش ابزارها نسخه پشتیبان بگیرید.', err);
      return false;
    }

    // مسیر استاندارد برای داده‌های کوچک و سازگاری با کلید emperor_leather_big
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
          // نشانگر اختیاری
        }
        return true;
      }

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

  #isLargeState() {
    const s = this.#state;
    return (
      (s.orders?.length || 0) +
      (s.customers?.length || 0) +
      (s.parcels?.length || 0) +
      (s.calls?.length || 0) >= 200
    );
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

  hydrateFromIndexedDb() {
    if (!globalThis.indexedDB) return Promise.resolve(false);
    if (this.#hydratePromise) return this.#hydratePromise;
    this.#hydrated = true;
    // تغییرهایی که قبل از پایان بارگذاری انجام می‌شوند در صف می‌مانند و بعد از آن دوباره اعمال می‌شوند
    // (تا هیچ‌وقت وضعیت ناقص روی داده‌ی کامل نوشته نشود)
    this.#hydratePromise = this.#doHydrateFromIndexedDb().then(
      (r) => this.#finishHydrate(r),
      (e) => { this.#finishHydrate(false); throw e; }
    );
    return this.#hydratePromise;
  }

  #finishHydrate(result) {
    this.#hydrateDone = true;
    const queued = this.#preHydrateQueue;
    this.#preHydrateQueue = [];
    for (const q of queued) {
      try {
        this.update(q.mutator, q.auditAction, q.sectionHints);
      } catch {
        // ignore
      }
    }
    return result;
  }

  async #doHydrateFromIndexedDb() {
    try {
      const db = await openBackupDb();
      const chunkMeta = await readKvRecordFromDb(db, 'chunk:meta');
      const localUpdatedAt = this.#hadLegacyLocalStorage ? this.#legacyUpdatedAt : 0;

      // ۱) مسیر فوق‌سریع تکه‌ای: فقط متادیتا + سفارش‌های ارسال‌نشده + لینک‌های خرید خوانده می‌شود
      if (chunkMeta && chunkMeta.chunkVersion === 2 && (Number(chunkMeta.updatedAt) || 0) >= localUpdatedAt) {
        const mod = await loadChunkedMod();
        const chunked = await mod.readChunkedStartup(db, KV_STORE_NAME);
        if (chunked && chunked.meta) {
          const starter = createStarterState();
          const m = chunked.meta;
          this.#state = {
            ...starter,
            schemaVersion: m.schemaVersion || 5,
            rev: m.rev || 1,
            updatedAt: m.updatedAt || Date.now(),
            orders: chunked.ordersPending,
            customers: [],
            calls: [],
            linkOrders: chunked.linkOrders,
            parcels: [],
            expenses: [],
            teamChat: { ...starter.teamChat, messages: [], dms: [], tasks: [] },
            supportChat: { threads: [] },
            legacyArchive: { importedAt: 0, sources: [], buckets: {} },
            auditLog: [],
            counters: m.counters || starter.counters,
            accountingSettings: { ...starter.accountingSettings, ...(m.accountingSettings || {}) },
            users: Array.isArray(m.users) && m.users.length ? m.users : starter.users,
            lists: { ...starter.lists, ...(m.lists || {}) },
            templates: Array.isArray(m.templates) && m.templates.length ? m.templates : starter.templates,
            settings: {
              ...starter.settings,
              ...(m.settings || {}),
              themePreset: m.settings?.themePreset || starter.settings.themePreset,
              themeCustomColor: m.settings?.themeCustomColor || starter.settings.themeCustomColor,
              motion3d: typeof m.settings?.motion3d === 'boolean' ? m.settings.motion3d : starter.settings.motion3d,
              backendMode: m.settings?.backendMode === 'rest' ? 'rest' : 'local',
              domesticBaseUrl: m.settings?.domesticBaseUrl || starter.settings.domesticBaseUrl,
              alerts: { ...starter.settings.alerts, ...(m.settings?.alerts || {}) },
              dial: { ...starter.settings.dial, ...(m.settings?.dial || {}) },
            },
          };
          this.#chunkedMode = true;
          this.#metaCounts = m.metaCounts || null;
          this.#loadedDeferred = new Set();
          this.#storageBackend = 'indexeddb-chunked';
          this.#notify();
          this.#scheduleDeferredHydration();
          return true;
        }
      }

      // ۲) مسیر خواندن از کلید یکپارچه قدیمی emperor_leather_big (با JSON.parse سریع بومی بدون reviver)
      let rec = await readKvRecordFromDb(db, LIVE_STATE_KV_KEY);
      let migratedLegacyKey = false;
      if (!rec || !rec.payload) {
        const oldRec = await readKvRecordFromDb(db, LEGACY_LIVE_STATE_KV_KEY);
        if (oldRec && oldRec.payload) {
          rec = oldRec;
          migratedLegacyKey = true;
        }
      }

      const idbUpdatedAt = Number(rec?.updatedAt) || 0;
      const inMemoryUpdatedAt = Number(this.#state?.updatedAt) || 0;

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

      // مهاجرت یک‌باره از localStorage یا کلید قدیمی
      if (this.#hadLegacyLocalStorage || migratedLegacyKey) {
        this.#pendingIdbSections.add('*');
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
      } else if (loadedFromIdb && this.#isLargeState()) {
        // تبدیل غیرمسدودکننده داده بزرگ به ساختار تکه‌ای در زمان بی‌کاری تا شروع‌های بعدی زیر ۱ ثانیه شوند
        const migrateInIdle = () => {
          if (this.#chunkedMode) return;
          loadChunkedMod()
            .then((mod) =>
              mod.writeChangedChunks(db, KV_STORE_NAME, LIVE_STATE_KV_KEY, this.#state, ['*'], {
                writeAll: true,
                loadedDeferred: this.#loadedDeferred,
              })
            )
            .then((res) => {
              this.#chunkedMode = true;
              if (res?.metaCounts) this.#metaCounts = res.metaCounts;
              this.#storageBackend = 'indexeddb-chunked';
            })
            .catch(() => {});
        };
        setTimeout(() => {
          if (typeof globalThis.requestIdleCallback === 'function') {
            globalThis.requestIdleCallback(migrateInIdle, { timeout: 3000 });
          } else {
            migrateInIdle();
          }
        }, 4000);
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
    if (this.#hydratePromise && !this.#hydrateDone) {
      this.#preHydrateQueue.push({ mutator, auditAction, sectionHints });
    }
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
      this.#pendingIdbSections.add('auditLog');
    }

    const hasSectionHints =
      (Array.isArray(sectionHints) && sectionHints.length > 0) ||
      (typeof sectionHints === 'string' && sectionHints.length > 0);
    if (Array.isArray(sectionHints) && sectionHints.length) {
      this.markDirtySections(sectionHints);
      for (const s of sectionHints) if (s) this.#pendingIdbSections.add(s);
    } else if (typeof sectionHints === 'string' && sectionHints) {
      this.#dirtySections.add(sectionHints);
      this.#pendingIdbSections.add(sectionHints);
    }

    let detectedAny = false;
    for (const key of TRACKED_SECTIONS) {
      if (this.#state[key] !== beforeRefs[key] || sectionFingerprint(this.#state[key]) !== beforePrints[key]) {
        this.#dirtySections.add(key);
        this.#pendingIdbSections.add(key);
        detectedAny = true;
      }
    }
    // اثر انگشت فقط طول و اولین/آخرین عنصر را می‌بیند؛ ویرایش وسط لیست را نمی‌بیند.
    // پس بدون راهنمای بخش، هر تغییری (حتی اگر بخش دیگری تشخیص داده شد یا auditLog عوض شد) همه‌ی تکه‌ها را می‌نویسد.
    if (!hasSectionHints) {
      this.#dirtySections.add('*');
      this.#pendingIdbSections.add('*');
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
    this.#loadedDeferred = new Set(DEFERRED_NAMES);
    this.#dirtySections.add('*');
    this.#pendingIdbSections.add('*');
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
  async hasSnapshot(label = toJalaliISO()) {
    const key = `snap_${label}`;
    if (this.#memorySnapshots.has(key)) return true;
    if (!globalThis.indexedDB) return false;
    try {
      const db = await openBackupDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
        const os = tx.objectStore(BACKUP_STORE_NAME);
        const req = typeof os.getKey === 'function' ? os.getKey(key) : os.get(key);
        req.onsuccess = () => resolve(Boolean(req.result));
        req.onerror = () => resolve(false);
      });
    } catch {
      return false;
    }
  }

  async saveSnapshot(label = toJalaliISO(), extra = null, { onlyIfMissing = false } = {}) {
    if (onlyIfMissing && (await this.hasSnapshot(label))) {
      return false;
    }
    await this.ensureAllLoaded();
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
    const liveRec = await readKvRecord(LIVE_STATE_KV_KEY);
    const liveExists = Boolean(liveRec?.payload || liveRec?.chunked);
    if (!rec) return { exists: false, bytes: 0, liveExists };
    return {
      exists: true,
      bytes: JSON.stringify(rec).length,
      liveExists,
    };
  }

  async deleteLegacyKvRecordIfSafe() {
    const liveRec = await readKvRecord(LIVE_STATE_KV_KEY);
    if (!liveRec?.payload && !liveRec?.chunked) {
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

const DEFERRED_NAMES = new Set([
  'orders_history',
  'orders_archived',
  'customers',
  'calls',
  'parcels',
  'expenses',
  'teamChat',
  'supportChat',
  'legacyArchive',
  'auditLog',
]);

let chunkedModPromise = null;
function loadChunkedMod() {
  if (!chunkedModPromise) chunkedModPromise = import('./chunkedStorage.js');
  return chunkedModPromise;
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

function readKvRecordFromDb(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV_STORE_NAME, 'readonly');
    const req = tx.objectStore(KV_STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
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
    return await readKvRecordFromDb(db, key);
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
