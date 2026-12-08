/**
 * مخزن مرکزی واکنش‌گرا (Reactive Central Store)
 *
 * ویژگی‌های کلیدی:
 * - اسکیمای نسخه‌بندی‌شده و شفاف برای کل سامانه
 * - حذف نرم (Soft Delete / Archive) — هیچ سفارش یا مشتری دائماً پاک نمی‌شود
 * - ثبت گزارش فعالیت (Audit Log) برای تغییرات مهم
 * - پشتیبان‌گیری خودکار روزانه در IndexedDB
 */

import { safeJsonParse, uid, ROLE_PRESETS } from './security.js';
import { toJalaliISO, normalizePhone } from './jalali.js';
import { APP_CONFIG } from '../../config/app.config.js';

const STORAGE_KEY = 'emperor_leather_state_v4';
const BACKUP_DB_NAME = 'EmperorLeatherBackupsV4';
const BACKUP_STORE_NAME = 'snapshots';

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

export function createInitialLists() {
  return {
    sellers: ['فرشته', 'بهار', 'سارا', 'مدیر فروش'],
    suppliers: ['کارگاه مرکزی', 'تأمین تبریز', 'تأمین مشهد', 'تأمین تهران'],
    colors: ['مشکی', 'قهوه‌ای شکلاتی', 'عسلی', 'شتری', 'زرشکی', 'سرمه‌ای'],
    sizes: ['37', '38', '39', '40', '41', '42', '43', '44', '45', 'تک‌سایز کیف'],
    callResults: ['پاسخ داد', 'عدم پاسخ', 'درخواست پیگیری مجدد', 'منجر به خرید شد', 'نیاز به تعویض'],
    callTopics: ['پیگیری ارسال', 'مشاوره سایز و رنگ', 'نظرسنجی پس از خرید', 'تبریک تولد', 'تخفیف باشگاه'],
  };
}

export function createDefaultTemplates() {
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
          id: 'ord_1000',
          code: 1000,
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
          id: 'ord_1001',
          code: 1001,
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
          id: 'ord_1002',
          code: 1002,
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
          id: 'ord_1003',
          code: 1003,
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
    parcels: [
      {
        id: 'prc_1',
        date: today,
        name: 'امیرحسین رضایی',
        city: 'تهران',
        barcode: '987654321012345678901234',
        orderId: 'ord_1001',
        source: 'manual',
      },
    ],
    customers: demoCustomers,
    calls: demoCalls,
    expenses: [
      {
        id: 'exp_1',
        date: today,
        category: 'بسته‌بندی و کارتن',
        title: 'خرید جعبه چرم و ساک دستی ماهانه',
        amount: 1200000,
        recurring: true,
      },
    ],
    accountingSettings: {
      commissionRate: 5,
      taxRate: 0,
      gatewayFeeRate: 1,
    },
    linkOrders: demoLinkOrders,
    teamChat: {
      channels: [
        { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬' },
        { id: 'ch_orders', name: 'سفارش‌ها و ارسال', icon: '📦' },
        { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️' },
      ],
      messages: [
        {
          id: 'msg_1',
          channelId: 'ch_orders',
          sender: 'مدیر فروش',
          body: 'سفارش‌های بیعانه‌ای پیش از تحویل به پست حتماً با مشتری نهایی شوند.',
          createdAt: Date.now() - 3600000,
        },
      ],
      dms: [
        {
          id: 'dm_1',
          peer: 'فرشته',
          sender: 'فرشته',
          body: 'سلام، بسته سفارش #۱۰0۲ آماده شد؛ منتظر تسویه مانده بیعانه هستیم.',
          createdAt: Date.now() - 2400000,
        },
      ],
      tasks: [
        {
          id: 'tsk_1',
          title: 'ثبت بارکد ۲۴ رقمی مرسولات ارسالی امروز',
          scope: 'daily',
          assignee: 'فرشته',
          done: false,
          createdAt: Date.now() - 7200000,
        },
        {
          id: 'tsk_2',
          title: 'بررسی موجودی جعبه‌های کادویی و ساک چرم',
          scope: 'weekly',
          assignee: 'بهار',
          done: false,
          createdAt: Date.now() - 3600000,
        },
      ],
    },
    supportChat: {
      threads: [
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
      ],
    },
    users: [
      { id: 'usr_1', name: 'مدیر کل', job: 'صاحب مغازه', roleKey: 'admin', canViewPrivate: true, active: true },
      { id: 'usr_2', name: 'فرشته', job: 'اپراتور فروش', roleKey: 'operator', canViewPrivate: false, active: true },
      { id: 'usr_3', name: 'بهار', job: 'اپراتور فروش', roleKey: 'operator', canViewPrivate: false, active: true },
      { id: 'usr_4', name: 'مسئول بسته‌بندی', job: 'بسته‌بندی و ارسال', roleKey: 'packer', canViewPrivate: false, active: true },
    ],
    lists: createInitialLists(),
    templates: createDefaultTemplates(),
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

  if (prevVer < 5) {
    s.schemaVersion = 5;
  }
  return s;
}

class AppStore {
  #state;
  #listeners = new Set();

  constructor() {
    this.#state = this.#loadFromStorage();
  }

  #loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createStarterState();
      const parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
        return createStarterState();
      }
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
    } catch {
      return migrateStateToV5(createStarterState());
    }
  }

  getState() {
    return this.#state;
  }

  getRoleState() {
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

  #persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#state));
    } catch {
      // Storage quota fallback: state stays live in memory
    }
  }

  #notify() {
    for (const fn of this.#listeners) {
      fn(this.#state);
    }
  }

  update(mutator, auditAction = '') {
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
      if (this.#state.auditLog.length > 300) {
        this.#state.auditLog.length = 300;
      }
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
    }
    this.#persist();
    this.#notify();
  }

  nextOrderCode() {
    const max = this.#state.orders.reduce((acc, o) => Math.max(acc, Number(o.code) || 1000), 1000);
    return max + 1;
  }

  ensureCustomerForOrder(order) {
    const phone = normalizePhone(order.phone);
    if (!phone) return;
    const exists = this.#state.customers.find((c) => normalizePhone(c.phone) === phone);
    if (!exists) {
      this.#state.customers.push({
        id: uid('cus'),
        name: order.customerName,
        phone,
        city: order.city || '',
        birthday: '',
        favoriteColor: order.color || '',
        favoriteStyle: '',
        shoeSize: order.size || '',
        bonusPoints: 0,
        archived: false,
        notes: '',
      });
    } else if (!exists.city && order.city) {
      exists.city = order.city;
    }
  }

  /**
   * ذخیره اسنپ‌شات خودکار در IndexedDB (بکاپ روزانه بدون اشغال localStorage)
   */
  async saveSnapshot(label = toJalaliISO()) {
    if (!globalThis.indexedDB) return false;
    try {
      const db = await openBackupDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readwrite');
        tx.objectStore(BACKUP_STORE_NAME).put({
          key: `snap_${label}`,
          label,
          createdAt: Date.now(),
          payload: JSON.stringify(this.#state),
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  async listSnapshots() {
    if (!globalThis.indexedDB) return [];
    try {
      const db = await openBackupDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
        const req = tx.objectStore(BACKUP_STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = (req.result || []).sort((a, b) => b.createdAt - a.createdAt);
          resolve(items);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async restoreSnapshot(key) {
    if (!globalThis.indexedDB || !key) return false;
    try {
      const db = await openBackupDb();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
        const req = tx.objectStore(BACKUP_STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (!record || !record.payload) return false;
      const parsed = safeJsonParse(record.payload, null);
      if (!parsed || typeof parsed !== 'object') return false;
      this.replaceAll(parsed, `بازگردانی اسنپ‌شات محلی (${record.label || key})`);
      return true;
    } catch {
      return false;
    }
  }
}

function openBackupDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BACKUP_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BACKUP_STORE_NAME)) {
        db.createObjectStore(BACKUP_STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const store = new AppStore();
