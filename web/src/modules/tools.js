/**
 * ماژول «⚙️ تیم و تنظیمات»
 *
 * متمرکز بر:
 * - اعضا و دسترسی‌ها (۴ سطح ساده + کلید اطلاعات خصوصی)
 * - نام و نقش شما و گزارش فعالیت‌ها
 * - قالب‌های پیام آماده، فهرست‌های پایه فروشگاه، هشدارها و ویجت من
 *
 * تمام امور سرور، ورود/خروج حساب سرور، همگام‌سازی، پشتیبان‌گیری، بازیابی و بایگانی
 * به‌صورت یکپارچه فقط در صفحه «💾 پشتیبان و سرور» قرار دارد.
 */

import { esc, cleanText, uid, ROLE_PRESETS, can, sessionStore, safeJsonParse } from '../core/security.js';
import { faNumber, toJalaliISO, formatJalaliDateTimeFa, toFaDigits } from '../core/jalali.js';
import { ordersMetaRepo } from '../core/ordersEngine.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import { openDialog, showToast, showBusy, hideBusy } from '../ui/feedback.js';
import { accRepo } from '../core/accountingEngine.js';
import { getCarriersList, validateTrackingTemplate, isBuiltInCarrierId } from '../core/carriers.js';
import { THEME_PRESETS, readSavedThemePrefs } from '../core/themeEngine.js';
import { buildAppearanceMarkup, bindAppearanceControls } from '../ui/appearanceModal.js';
import { parseNumericInput } from '../ui/numericInput.js';
import {
  renderUnifiedSettingsHeaderHtml,
  bindUnifiedSettingsHeaderEvents,
  resolveSettingsGroupForCard,
  buildActiveRoleDisplayInfo,
} from './settingsHub.js';
import {
  seedSupplierDirectory,
  upsertDirectorySupplier,
  syncLegacySuppliersList,
  normalizeSupplierKey,
} from '../core/supplierDirectory.js';

const openToolCards = new Set();
let activeToolsGroup = '';
let pendingScrollCard = '';
let pendingAppearanceSection = 'theme';

function validateMemberName(raw) {
  const trimmed = cleanText(String(raw ?? '').replace(/\s+/g, ' '), 60);
  if (!trimmed) return { ok: false, error: 'نام همکار نمی‌تواند خالی باشد.', value: '' };
  if (!/[\p{L}]/u.test(trimmed)) {
    return { ok: false, error: 'نام همکار باید شامل حروف باشد و فقط عدد یا علامت نباشد.', value: '' };
  }
  return { ok: true, error: '', value: trimmed };
}

export function openToolsCard(cardKey) {
  if (!cardKey) return;
  if (cardKey === 'widget') {
    pendingAppearanceSection = 'widget';
  } else if (cardKey === 'appearance') {
    pendingAppearanceSection = 'theme';
  }
  const mapped = cardKey === 'connections' ? 'carriers' : (cardKey === 'widget' ? 'appearance' : cardKey);
  if (mapped === 'ai-supervisor') activeToolsGroup = 'supervisor';
  else if (mapped === 'audit') activeToolsGroup = 'audit';
  else if (mapped === 'server-monitor') activeToolsGroup = 'server-monitor';
  else if (mapped === 'shop-bot') activeToolsGroup = 'shop-bot';
  else activeToolsGroup = resolveSettingsGroupForCard(mapped) || '';
  openToolCards.clear();
  openToolCards.add(mapped);
  pendingScrollCard = mapped;
}

/* ============================================================================
 * ساختار بخش‌ها و ۴ سطح دسترسی (بدون / مشاهده / خروجی / ثبت و تغییر / حذف)
 * ============================================================================ */

const LEVEL_META = Object.freeze({
  0: { icon: '🚫', label: 'بدون', status: 'بدون دسترسی' },
  1: { icon: '👁️', label: 'مشاهده', status: 'فقط مشاهده' },
  2: { icon: '📤', label: 'خروجی', status: 'مشاهده و خروجی' },
  3: { icon: '✏️', label: 'ثبت و تغییر', status: 'ثبت و تغییر' },
  4: { icon: '🗑️', label: 'حذف', status: 'ثبت، تغییر و حذف' },
});

const PERM_SECTIONS = Object.freeze([
  {
    id: 'today',
    icon: '📅',
    title: 'امروز',
    simple: true,
    isPrivate: false,
    sectionCodes: [],
    items: [{ key: 'today.view', label: 'نمایش صفحه امروز و کارهای روزانه', level: 1 }],
  },
  {
    id: 'accounting',
    icon: '📊',
    title: 'نمای کلی و حسابداری',
    simple: false,
    isPrivate: true,
    sectionCodes: ['priv'],
    items: [
      { key: 'analytics.view', label: 'نمای کلی و نمودارهای فروش', level: 1 },
      { key: 'accounting.view', label: 'ورود به تب حسابداری', level: 1 },
      { key: 'acc.exp', label: 'مشاهده فهرست هزینه‌ها', level: 1 },
      { key: 'acc.csv', label: 'خروجی اکسل حسابداری', level: 2 },
      { key: 'acc.backup', label: 'پشتیبان‌گیری حسابداری', level: 2 },
      { key: 'tools.export', label: 'خروجی گزارش‌ها', level: 2 },
      { key: 'accounting.edit', label: 'ویرایش اطلاعات مالی', level: 3 },
      { key: 'acc.add', label: 'ثبت هزینه جدید', level: 3 },
      { key: 'acc.miss', label: 'تکمیل قیمت خریدهای ناقص', level: 3 },
      { key: 'acc.set', label: 'تنظیمات حسابداری', level: 3 },
      { key: 'acc.edit', label: 'ذخیره اعداد مالی سفارش', level: 3 },
      { key: 'acc.settle', label: 'تسویه مطالبات و پلتفرم‌ها', level: 3 },
      { key: 'acc.supplier', label: 'تسویه حساب تأمین‌کنندگان', level: 3 },
      { key: 'acc.cheque', label: 'مدیریت چک‌ها و صندوق', level: 3 },
      { key: 'acc.ledger', label: 'دفتر و سند حسابداری', level: 3 },
      { key: 'acc.close', label: 'بستن ماه حسابداری', level: 3 },
      { key: 'acc.del', label: 'حذف هزینه حسابداری', level: 4 },
      { key: 'acc.unlock', label: 'باز کردن ماه بسته‌شده', level: 4 },
      { key: 'acc.audit', label: 'مشاهده گزارش تغییرات مالی', level: 4 },
      { key: 'payroll.view', label: 'مشاهده حقوق و دستمزد پرسنل', level: 1 },
      { key: 'payroll.manage', label: 'تنظیم و تأیید فیش حقوق پرسنل', level: 3 },
      { key: 'payroll.pay', label: 'پرداخت حقوق پرسنل', level: 4 },
      { key: 'commitments.view', label: 'مشاهده تعهدات و بدهی‌های مالی', level: 1 },
      { key: 'commitments.manage', label: 'ثبت و مدیریت تعهدات مالی', level: 3 },
      { key: 'commitments.pay', label: 'ثبت پرداخت تعهدات مالی', level: 4 },
      { key: 'products.photos.view', label: 'مشاهده و دانلود عکس محصولات', level: 1 },
      { key: 'products.photos.edit', label: 'افزودن و ویرایش عکس محصولات', level: 3 },
      { key: 'products.photos.delete', label: 'حذف عکس محصولات', level: 4 },
    ],
  },
  {
    id: 'orders',
    icon: '🛍️',
    title: 'سفارش‌ها',
    simple: false,
    isPrivate: false,
    sectionCodes: ['o'],
    items: [
      { key: 'orders.view', label: 'مشاهده فهرست سفارش‌ها', level: 1 },
      { key: 'o.filter', label: 'جستجو و فیلتر پیشرفته', level: 1 },
      { key: 'o.payf', label: 'فیلتر روش پرداخت و بیعانه', level: 1 },
      { key: 'o.urgent', label: 'مشاهده هشدارهای فوری', level: 1 },
      { key: 'o.unship', label: 'مشاهده ارسال‌نشده‌ها', level: 1 },
      { key: 'o.export', label: 'خروجی اکسل سفارش‌ها', level: 2 },
      { key: 'o.copy', label: 'کپی جدول، تلفن و آدرس', level: 2 },
      { key: 'o.print', label: 'چاپ و فایل PDF سفارش‌ها', level: 2 },
      { key: 'o.sms', label: 'ارسال پیامک و پیام‌رسان', level: 2 },
      { key: 'orders.message', label: 'ارسال پیام به مشتری', level: 2 },
      { key: 'orders.view_all', label: 'دیدن سفارش‌های همهٔ فروشنده‌ها (وگرنه فقط سفارش‌های خودش)', level: 2 },
      { key: 'orders.create', label: 'ثبت سفارش جدید', level: 3 },
      { key: 'orders.edit', label: 'ویرایش اطلاعات سفارش', level: 3 },
      { key: 'o.import', label: 'ورود سفارش از فایل اکسل', level: 3 },
      { key: 'o.manual', label: 'ثبت دستی سفارش', level: 3 },
      { key: 'o.edit', label: 'تغییر وضعیت سفارش', level: 3 },
      { key: 'o.flag', label: 'نشان‌دار کردن برای پیگیری', level: 3 },
      { key: 'o.note', label: 'ثبت یادداشت سفارش', level: 3 },
      { key: 'o.pay', label: 'ثبت پرداخت، بیعانه و تعویض', level: 3 },
      { key: 'o.img', label: 'افزودن عکس به سفارش', level: 3 },
      { key: 'o.lists', label: 'ویرایش فهرست فروشنده و رنگ', level: 3 },
      { key: 'o.review', label: 'تأیید و رد سفارش‌های لینکی', level: 3 },
      { key: 'o.importdel', label: 'حذف ردیف در ورود اکسل', level: 4 },
      { key: 'o.listdel', label: 'بایگانی و حذف سفارش', level: 4 },
    ],
  },
  {
    id: 'parcels',
    icon: '📮',
    title: 'کد رهگیری',
    simple: false,
    isPrivate: false,
    sectionCodes: ['p'],
    items: [
      { key: 'parcels.view', label: 'مشاهده کدهای رهگیری', level: 1 },
      { key: 'p.smart', label: 'تطبیق هوشمند بارکدها', level: 1 },
      { key: 'p.pdfed', label: 'خواندن رسید PDF پست', level: 2 },
      { key: 'p.barcode', label: 'ثبت و کپی بارکد ۲۴ رقمی', level: 2 },
      { key: 'parcels.import', label: 'وارد کردن رسید پستی', level: 3 },
      { key: 'p.pickpdf', label: 'انتخاب فایل PDF رسید', level: 3 },
      { key: 'p.pickx', label: 'انتخاب فایل اکسل رسید', level: 3 },
      { key: 'p.confirm', label: 'تأیید نهایی رسیدها', level: 3 },
      { key: 'p.bulk', label: 'اطلاع‌رسانی گروهی بارکدها', level: 3 },
      { key: 'p.addapp', label: 'افزودن مرسوله به اپ', level: 3 },
      { key: 'p.paste', label: 'چسباندن متن رسید', level: 3 },
      { key: 'p.clear', label: 'پاک کردن یا جایگزینی بارکد', level: 4 },
    ],
  },
  {
    id: 'packing',
    icon: '📦',
    title: 'بسته‌بندی و ارسال',
    simple: false,
    isPrivate: false,
    sectionCodes: ['w'],
    items: [
      { key: 'packing.view', label: 'مشاهده صف بسته‌بندی', level: 1 },
      { key: 'packing.update', label: 'تغییر وضعیت ارسال بسته', level: 3 },
      { key: 'w.pack', label: 'تیک‌زدن بسته‌بندی انجام‌شده', level: 3 },
    ],
  },
  {
    id: 'customers',
    icon: '👥',
    title: 'مشتریان',
    simple: false,
    isPrivate: true,
    sectionCodes: ['priv'],
    items: [
      { key: 'customers.view', label: 'مشاهده فهرست و پروفایل مشتریان', level: 1 },
      { key: 'crm.export_csv', label: 'خروجی اکسل مشتریان', level: 2 },
      { key: 'customers.edit', label: 'ویرایش اطلاعات و سلیقه مشتری', level: 3 },
    ],
  },
  {
    id: 'crm',
    icon: '☎️',
    title: 'CRM و تماس‌ها',
    simple: false,
    isPrivate: true,
    sectionCodes: ['priv'],
    items: [
      { key: 'crm.view', label: 'مشاهده صف تماس و پیگیری‌ها', level: 1 },
      { key: 'chat.use', label: 'استفاده از چت تیمی و پشتیبانی', level: 1 },
      { key: 'crm.create', label: 'ثبت گزارش تماس و یادآوری', level: 3 },
      {
        key: 'crm.view_all',
        label: 'دیدن تماس و گزارش همه‌ی همکاران',
        helper: 'خاموش = فقط تماس‌های خودش',
        level: 4,
      },
      {
        key: 'chat.supervise',
        label: 'نظارت بر چت‌های خصوصی همکاران',
        helper: 'پیش‌فرض خاموش — هر بازدید در گزارش فعالیت‌ها ثبت می‌شود',
        level: 4,
      },
      {
        key: 'analytics.staff',
        label: 'مشاهده گزارش مدیریتی پرسنل',
        helper: 'پیش‌فرض خاموش — فقط با تأیید مدیر',
        level: 4,
      },
    ],
  },
]);

const QUICK_PRESETS = Object.freeze([
  {
    id: 'none',
    label: '🚫 هیچ دسترسی',
    roleKey: 'viewer',
    priv: false,
    levels: { today: 0, accounting: 0, orders: 0, parcels: 0, packing: 0, customers: 0, crm: 0 },
  },
  {
    id: 'viewer',
    label: '👁️ فقط مشاهده',
    roleKey: 'viewer',
    priv: false,
    levels: { today: 1, accounting: 0, orders: 1, parcels: 1, packing: 1, customers: 0, crm: 0 },
  },
  {
    id: 'packer',
    label: '📦 بسته‌بندی',
    roleKey: 'packer',
    priv: false,
    levels: { today: 1, accounting: 0, orders: 1, parcels: 3, packing: 3, customers: 0, crm: 0 },
  },
  {
    id: 'operator',
    label: '🛒 اپراتور فروش',
    roleKey: 'operator',
    priv: true,
    levels: { today: 1, accounting: 0, orders: 3, parcels: 3, packing: 3, customers: 3, crm: 3 },
  },
  {
    id: 'crm_only',
    label: '☎️ CRM و تماس',
    roleKey: 'operator',
    priv: true,
    levels: { today: 1, accounting: 0, orders: 1, parcels: 0, packing: 0, customers: 3, crm: 3 },
  },
  {
    id: 'accountant',
    label: '🧾 حسابدار',
    roleKey: 'accountant',
    priv: true,
    levels: { today: 1, accounting: 3, orders: 2, parcels: 0, packing: 0, customers: 1, crm: 0 },
  },
  {
    id: 'supervisor',
    label: '⭐ سرپرست',
    roleKey: 'staff',
    priv: true,
    levels: { today: 1, accounting: 4, orders: 4, parcels: 4, packing: 3, customers: 3, crm: 3 },
  },
]);

/* ============================================================================
 * ثابت‌ها و توابع کمکی صفحه‌ی یکپارچه تنظیم دسترسی عضو (بدون نقش admin)
 * ============================================================================ */

export const JOB_TITLE_HELPER_TEXT = 'فقط برای نمایش؛ دسترسی‌ها را قالب و تیک‌ها تعیین می‌کنند.';
export const OPERATOR_NAME_HELPER_TEXT =
  'برای اینکه این همکار تماس‌های خودش را در تلفنچی ببیند، نام او باید با نام اپراتور در تلفنچی یکی باشد (مثلاً «منصوری»).';
export const BASE_ROLE_HELPER_TEXT =
  'با انتخاب هر کارت، دسترسی‌های همان قالب روی این عضو تنظیم می‌شود.';
export const BASE_ROLE_CONFIRM_TEXT = 'تیک‌های فعلی عوض شود؟';
export const SERVER_SAVED_TEXT = 'روی سرور ذخیره شد ✅';
export const CRM_VIEW_ALL_HELPER_TEXT = 'خاموش = فقط تماس‌های خودش';

export const SIMPLE_ROLE_CARDS = Object.freeze([
  {
    id: 'operator',
    icon: '🧑‍💼',
    label: 'فروش و پشتیبانی',
    serverRole: 'staff',
    desc: 'سفارش ثبت و ویرایش می‌کند، با مشتری تماس می‌گیرد و گزارش می‌نویسد. حسابداری و پشتیبان‌گیری را نمی‌بیند.',
    points: [
      { ok: true, text: 'ثبت و ویرایش سفارش' },
      { ok: true, text: 'تماس و گزارش مشتری' },
      { ok: false, text: 'حسابداری و پشتیبان‌گیری را نمی‌بیند' },
    ],
  },
  {
    id: 'packer',
    icon: '📦',
    label: 'بسته‌بندی و ارسال',
    serverRole: 'packer',
    desc: 'فقط صف بسته‌بندی و ارسال. شماره و آدرس مشتری را نمی‌بیند.',
    points: [
      { ok: true, text: 'صف بسته‌بندی و ارسال' },
      { ok: true, text: 'ثبت و تطبیق کد رهگیری' },
      { ok: false, text: 'شماره و آدرس مشتری را نمی‌بیند' },
    ],
  },
  {
    id: 'accountant',
    icon: '🧾',
    label: 'حسابدار',
    serverRole: 'accountant',
    desc: 'حسابداری و گزارش مالی. تماس‌ها و گزارش مشتریان را نمی‌بیند.',
    points: [
      { ok: true, text: 'حسابداری و گزارش مالی' },
      { ok: true, text: 'مشاهده سفارش و هزینه‌ها' },
      { ok: false, text: 'تماس‌ها و گزارش مشتریان را نمی‌بیند' },
    ],
  },
  {
    id: 'viewer',
    icon: '👁️',
    label: 'فقط مشاهده',
    serverRole: 'viewer',
    desc: 'همه چیز را فقط می‌بیند، تغییر نمی‌دهد.',
    points: [
      { ok: true, text: 'دیدن سفارش و کد رهگیری' },
      { ok: true, text: 'دیدن گزارش‌های کلی' },
      { ok: false, text: 'هیچ تغییری ثبت نمی‌کند' },
    ],
  },
]);

export function getSimpleRoleCard(roleKey) {
  const key = String(roleKey || '').trim().toLowerCase();
  return SIMPLE_ROLE_CARDS.find((c) => c.id === key) || SIMPLE_ROLE_CARDS[0];
}

export function getPresetSelection(roleKey) {
  const card = getSimpleRoleCard(roleKey);
  const preset = ROLE_PRESETS[card.id] || ROLE_PRESETS.operator;
  const permissions = new Set((preset.permissions || []).filter((k) => k !== '*'));
  const sections = Array.isArray(preset.sections) ? [...preset.sections] : ['v2'];
  const canViewPrivate = sections.includes('priv') || permissions.has('priv.view');
  return {
    roleKey: card.id,
    serverRole: card.serverRole,
    label: card.label,
    permissions,
    sections,
    canViewPrivate,
  };
}

export function detectMatchingPreset(roleOrKey, permSet = null, serverRole = '') {
  const raw = String(roleOrKey || '').trim().toLowerCase();
  if (SIMPLE_ROLE_CARDS.some((c) => c.id === raw)) return raw;
  const sRole = String(serverRole || '').trim().toLowerCase();
  if (raw === 'accountant' || sRole === 'accountant') return 'accountant';
  if (raw === 'packer' || sRole === 'packer') return 'packer';
  if (raw === 'viewer' || raw === 'none' || sRole === 'viewer') return 'viewer';
  if (permSet && permSet.size) {
    let bestId = 'operator';
    let bestDiff = Infinity;
    for (const card of SIMPLE_ROLE_CARDS) {
      const pSet = getPresetSelection(card.id).permissions;
      let diff = 0;
      for (const k of pSet) if (!permSet.has(k)) diff++;
      for (const k of permSet) if (k !== '*' && !pSet.has(k)) diff++;
      if (diff < bestDiff) {
        bestDiff = diff;
        bestId = card.id;
      }
    }
    return bestId;
  }
  return 'operator';
}

export function diffPermsFromPreset(draftPerms, draftPriv, presetKey) {
  const preset = presetKey === 'manager' ? getManagerPresetSelection() : getPresetSelection(presetKey);
  const cur = new Set(Array.from(draftPerms || []).filter((k) => k !== '*'));
  if (draftPriv) cur.add('priv.view');
  else cur.delete('priv.view');
  const base = preset.permissions;
  const added = [];
  const removed = [];
  for (const k of cur) if (!base.has(k)) added.push(k);
  for (const k of base) if (!cur.has(k)) removed.push(k);
  const changedCount = added.length + removed.length;
  const isModified = changedCount > 0 || Boolean(draftPriv) !== preset.canViewPrivate;
  const totalChanges = isModified ? Math.max(1, changedCount) : 0;
  const summaryText = isModified
    ? `${faNumber(totalChanges)} مورد تغییر کرده`
    : `${faNumber(base.size)} دسترسی از قالب ${preset.label}، بدون تغییر`;
  return {
    presetKey: preset.roleKey,
    presetLabel: preset.label,
    presetCount: base.size,
    added,
    removed,
    changedCount: totalChanges,
    isModified,
    summaryText,
  };
}

export const SIMPLE_GROUP_DEFS = Object.freeze([
  {
    id: 'orders',
    icon: '🛍️',
    title: 'سفارش‌ها',
    isPrivate: false,
    items: () => PERM_SECTIONS.find((s) => s.id === 'orders')?.items || [],
  },
  {
    id: 'packing',
    icon: '📦',
    title: 'بسته‌بندی و ارسال',
    isPrivate: false,
    items: () => PERM_SECTIONS.find((s) => s.id === 'packing')?.items || [],
  },
  {
    id: 'parcels',
    icon: '📮',
    title: 'کد رهگیری',
    isPrivate: false,
    items: () => PERM_SECTIONS.find((s) => s.id === 'parcels')?.items || [],
  },
  {
    id: 'customers',
    icon: '👥',
    title: 'مشتریان',
    isPrivate: true,
    items: () => PERM_SECTIONS.find((s) => s.id === 'customers')?.items || [],
  },
  {
    id: 'crm',
    icon: '☎️',
    title: 'CRM و تماس‌ها',
    isPrivate: true,
    // crm.view_all همیشه در بالای گروه CRM با توضیح ساده
    items: () => {
      const raw = PERM_SECTIONS.find((s) => s.id === 'crm')?.items || [];
      const top = raw.filter((it) => it.key === 'crm.view_all');
      const rest = raw.filter((it) => it.key !== 'crm.view_all');
      return [...top, ...rest];
    },
  },
  {
    id: 'accounting',
    icon: '🧾',
    title: 'حسابداری و مالی',
    isPrivate: true,
    items: () =>
      (PERM_SECTIONS.find((s) => s.id === 'accounting')?.items || []).filter(
        (it) => it.key !== 'analytics.view' && it.key !== 'tools.export'
      ),
  },
  {
    id: 'other',
    icon: '🧩',
    title: 'سایر',
    isPrivate: false,
    items: () => [
      { key: 'today.view', label: 'نمایش صفحه امروز و کارهای روزانه', level: 1 },
      { key: 'analytics.view', label: 'نمای کلی و نمودارهای فروش', level: 1 },
      { key: 'tools.export', label: 'خروجی گزارش‌ها', level: 2 },
      { key: 'data.view', label: 'مشاهده داده‌های گزارشی حسابدار', level: 1 },
    ],
  },
]);

function getSimpleGroups() {
  return SIMPLE_GROUP_DEFS.map((g) => ({
    id: g.id,
    icon: g.icon,
    title: g.title,
    isPrivate: g.isPrivate,
    items: g.items(),
  }));
}

/* ---------- نگاشت ثابت و تست‌شده‌ی ۹ «خانه» به کلیدهای PERM_SECTIONS (بدون گم‌شدن هیچ کلید) ---------- */
export const GRID_ROLE_CARDS = Object.freeze([
  ...SIMPLE_ROLE_CARDS,
  Object.freeze({
    id: 'manager',
    icon: '⭐',
    label: 'مدیر',
    serverRole: 'staff',
    desc: 'همه‌ی خانه‌ها برای مدیریت روزانه روشن می‌شود (بدون تغییر مالک اصلی).',
    points: [
      { ok: true, text: 'دیدن و ویرایش همه‌ی بخش‌ها' },
      { ok: true, text: 'گزارش‌های مالی و مدیریتی' },
      { ok: false, text: 'حساب مالک اصلی تغییر نمی‌کند' },
    ],
  }),
]);

export const PERM_GRID_TILES = Object.freeze([
  Object.freeze({
    id: 'orders',
    icon: '🛍',
    label: 'سفارش‌ها',
    isPrivate: false,
    fineGroupId: 'orders',
    viewKeys: Object.freeze(['orders.view', 'o.filter', 'o.payf', 'o.urgent', 'o.unship', 'o.export', 'o.copy', 'o.print', 'o.sms', 'orders.message']),
    editKeys: Object.freeze(['orders.create', 'orders.edit', 'o.import', 'o.manual', 'o.edit', 'o.flag', 'o.note', 'o.pay', 'o.img', 'o.lists', 'o.review', 'o.importdel', 'o.listdel']),
    extraKeys: Object.freeze(['orders.view_all']),
    desc: Object.freeze({
      none: 'سفارش‌ها را نمی‌بیند',
      view: 'سفارش‌ها را می‌بیند، قیمت خرید را نه',
      edit: 'سفارش ثبت و ویرایش می‌کند',
    }),
  }),
  Object.freeze({
    id: 'customers',
    icon: '👥',
    label: 'مشتریان',
    isPrivate: true,
    fineGroupId: 'customers',
    viewKeys: Object.freeze(['customers.view', 'crm.export_csv']),
    editKeys: Object.freeze(['customers.edit']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'اطلاعات مشتری مخفی است',
      view: 'نام و خرید مشتری را می‌بیند',
      edit: 'سلیقه و مشخصات را ویرایش می‌کند',
    }),
  }),
  Object.freeze({
    id: 'crm',
    icon: '☎️',
    label: 'تماس و CRM',
    isPrivate: true,
    fineGroupId: 'crm',
    viewKeys: Object.freeze(['crm.view']),
    editKeys: Object.freeze(['crm.create']),
    extraKeys: Object.freeze(['crm.view_all']),
    desc: Object.freeze({
      none: 'صف تماس را نمی‌بیند',
      view: 'فقط تماس‌ها را می‌بیند',
      edit: 'گزارش تماس و پیگیری ثبت می‌کند',
    }),
  }),
  Object.freeze({
    id: 'accounting',
    icon: '🧾',
    label: 'حسابداری',
    isPrivate: true,
    fineGroupId: 'accounting',
    viewKeys: Object.freeze(['accounting.view', 'acc.exp', 'acc.csv', 'acc.backup', 'payroll.view', 'commitments.view']),
    editKeys: Object.freeze(['accounting.edit', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit', 'acc.settle', 'acc.supplier', 'acc.cheque', 'acc.ledger', 'acc.close', 'acc.del', 'acc.unlock', 'acc.audit', 'payroll.manage', 'payroll.pay', 'commitments.manage', 'commitments.pay']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'اعداد مالی و هزینه‌ها مخفی است',
      view: 'فهرست هزینه‌ها را می‌بیند',
      edit: 'هزینه، چک و تسویه ثبت می‌کند',
    }),
  }),
  Object.freeze({
    id: 'products',
    icon: '📦',
    label: 'محصولات',
    isPrivate: true,
    fineGroupId: 'accounting',
    viewKeys: Object.freeze(['products.photos.view']),
    editKeys: Object.freeze(['products.photos.edit', 'products.photos.delete']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'عکس محصولات را نمی‌بیند',
      view: 'عکس‌ها را می‌بیند و دانلود می‌کند',
      edit: 'عکس اضافه، ویرایش یا حذف می‌کند',
    }),
  }),
  Object.freeze({
    id: 'shipping',
    icon: '🚚',
    label: 'بسته‌بندی و ارسال',
    isPrivate: false,
    fineGroupId: 'packing',
    viewKeys: Object.freeze(['packing.view', 'parcels.view', 'p.smart', 'p.pdfed', 'p.barcode']),
    editKeys: Object.freeze(['packing.update', 'w.pack', 'parcels.import', 'p.pickpdf', 'p.pickx', 'p.confirm', 'p.bulk', 'p.addapp', 'p.paste', 'p.clear']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'صف ارسال و بارکد مخفی است',
      view: 'صف ارسال و کد رهگیری را می‌بیند',
      edit: 'بسته‌بندی و بارکد ثبت می‌کند',
    }),
  }),
  Object.freeze({
    id: 'analytics',
    icon: '📊',
    label: 'تحلیل',
    isPrivate: true,
    fineGroupId: 'other',
    viewKeys: Object.freeze(['analytics.view', 'tools.export', 'data.view']),
    editKeys: Object.freeze(['analytics.staff']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'نمودارها و گزارش‌ها مخفی است',
      view: 'آمار فروش را می‌بیند',
      edit: 'گزارش پرسنل را هم می‌بیند',
    }),
  }),
  Object.freeze({
    id: 'chat',
    icon: '💬',
    label: 'چت تیمی',
    isPrivate: true,
    fineGroupId: 'crm',
    viewKeys: Object.freeze(['chat.use']),
    editKeys: Object.freeze(['chat.supervise']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'چت تیمی بسته است',
      view: 'در چت و گروه‌ها پیام می‌دهد',
      edit: 'چت و نظارت مدیریتی فعال است',
    }),
  }),
  Object.freeze({
    id: 'settings_team',
    icon: '⚙️',
    label: 'تنظیمات و تیم',
    isPrivate: false,
    fineGroupId: 'other',
    viewKeys: Object.freeze(['today.view']),
    editKeys: Object.freeze(['users.manage']),
    extraKeys: Object.freeze([]),
    desc: Object.freeze({
      none: 'صفحه امروز و تنظیمات بسته است',
      view: 'صفحه امروز و کارهای روزانه باز است',
      edit: 'مدیریت همکاران و تنظیمات باز است',
    }),
  }),
]);

export function getGridTileState(tile, draftPerms, draftPriv = true) {
  if (!tile) return 'none';
  if (tile.isPrivate && !draftPriv) return 'none';
  const perms = draftPerms instanceof Set ? draftPerms : new Set(draftPerms || []);
  const hasEdit = tile.editKeys.some((k) => perms.has(k));
  if (hasEdit) return 'edit';
  const hasView = tile.viewKeys.some((k) => perms.has(k));
  if (hasView) return 'view';
  return 'none';
}

export function cycleGridTileState(currentState) {
  if (currentState === 'none') return 'view';
  if (currentState === 'view') return 'edit';
  return 'none';
}

export function applyGridTileState(tile, nextState, draftPerms, draftPriv) {
  const perms = new Set(draftPerms instanceof Set ? draftPerms : draftPerms || []);
  let priv = Boolean(draftPriv);
  if (!tile) return { permissions: perms, canViewPrivate: priv };

  if (nextState === 'none') {
    for (const k of [...tile.viewKeys, ...tile.editKeys, ...tile.extraKeys]) perms.delete(k);
  } else if (nextState === 'view') {
    if (tile.isPrivate) {
      priv = true;
      perms.add('priv.view');
    }
    for (const k of tile.viewKeys) perms.add(k);
    for (const k of tile.editKeys) perms.delete(k);
  } else if (nextState === 'edit') {
    if (tile.isPrivate) {
      priv = true;
      perms.add('priv.view');
    }
    for (const k of [...tile.viewKeys, ...tile.editKeys]) perms.add(k);
    // برای CRM، پیش‌فرض دیدن همه‌ی تماس‌ها خاموش می‌ماند تا مدیر صریح انتخاب کند
  }
  return { permissions: perms, canViewPrivate: priv };
}

export function getManagerPresetSelection() {
  const perms = new Set(['priv.view']);
  for (const sec of PERM_SECTIONS) {
    for (const it of sec.items) perms.add(it.key);
  }
  perms.add('data.view');
  perms.delete('*');
  return {
    roleKey: 'manager',
    serverRole: 'staff',
    label: 'مدیر',
    permissions: perms,
    sections: ['v2', 'o', 'p', 'w', 'priv', 'w1'],
    canViewPrivate: true,
  };
}

export function normalizeBaseRole(roleOrKey) {
  const raw = String(roleOrKey || '').trim().toLowerCase();
  if (raw === 'accountant') return 'accountant';
  if (raw === 'packer') return 'packer';
  if (raw === 'viewer' || raw === 'none') return 'viewer';
  // هر نقش دیگر (شامل admin/supervisor/operator) در رابط به admin نگاشت نمی‌شود
  return 'staff';
}

export function canOpenMemberAccessEditor(roleState, canFn = can) {
  if (!roleState) return false;
  if (roleState.isAdmin || roleState.role === 'admin') return true;
  return Boolean(canFn(roleState, 'users.manage'));
}

export function getMemberStatusBadge(status, active = true) {
  if (status === 'invited') return { label: 'دعوت‌شده', cls: 'pill-gold' };
  if (status === 'blocked') return { label: 'مسدود', cls: 'pill-bad' };
  if (status === 'disabled' || active === false) return { label: 'غیرفعال', cls: 'pill-warn' };
  return { label: 'فعال', cls: 'pill-ok' };
}

export function buildMemberAccessSummary({ perms, canViewPrivate = false } = {}) {
  const p = perms instanceof Set ? perms : new Set(Array.isArray(perms) ? perms : []);
  const hasPriv = Boolean(canViewPrivate);

  let ordersVal = 'مخفی';
  let ordersTone = 'muted';
  if (p.has('o.listdel') || p.has('o.importdel')) {
    ordersVal = 'می‌بیند، ثبت می‌کند و حذف/بایگانی دارد';
    ordersTone = 'ok';
  } else if (p.has('orders.create') || p.has('orders.edit') || p.has('o.edit')) {
    ordersVal = 'می‌بیند و ثبت می‌کند';
    ordersTone = 'ok';
  } else if (p.has('o.export') || p.has('o.print') || p.has('o.copy')) {
    ordersVal = 'مشاهده و خروجی';
    ordersTone = 'info';
  } else if (p.has('orders.view')) {
    ordersVal = 'فقط می‌بیند';
    ordersTone = 'info';
  }

  let packingVal = 'مخفی';
  let packingTone = 'muted';
  if (p.has('packing.update') || p.has('w.pack') || p.has('parcels.import')) {
    packingVal = 'می‌بیند و وضعیت ارسال را تغییر می‌دهد';
    packingTone = 'ok';
  } else if (p.has('packing.view') || p.has('parcels.view')) {
    packingVal = 'فقط می‌بیند';
    packingTone = 'info';
  }

  let custVal = 'مخفی';
  let custTone = 'muted';
  if (hasPriv && (p.has('customers.edit') || p.has('crm.create'))) {
    custVal = 'قابل مشاهده و ویرایش';
    custTone = 'ok';
  } else if (hasPriv && (p.has('customers.view') || p.has('crm.view'))) {
    custVal = 'فقط مشاهده';
    custTone = 'info';
  }

  let accVal = 'مخفی';
  let accTone = 'muted';
  if (hasPriv && (p.has('acc.del') || p.has('acc.unlock'))) {
    accVal = 'دسترسی کامل مالی';
    accTone = 'ok';
  } else if (hasPriv && (p.has('accounting.edit') || p.has('acc.add') || p.has('acc.edit'))) {
    accVal = 'مشاهده و ثبت هزینه';
    accTone = 'ok';
  } else if (hasPriv && (p.has('accounting.view') || p.has('analytics.view'))) {
    accVal = 'فقط مشاهده';
    accTone = 'info';
  }

  let callsScopeVal = 'فقط خودش';
  let callsScopeTone = 'info';
  if (hasPriv && p.has('crm.view_all')) {
    callsScopeVal = 'همه';
    callsScopeTone = 'ok';
  }

  let repVal = 'فقط صفحه امروز';
  let repTone = 'muted';
  if (p.has('tools.export') || p.has('acc.csv') || p.has('o.export') || p.has('crm.export_csv')) {
    repVal = 'گزارش و خروجی دارد (بدون مدیریت کل)';
    repTone = 'info';
  } else if (p.has('analytics.view') || p.has('chat.use')) {
    repVal = 'نمای کلی و چت تیمی';
    repTone = 'info';
  }

  return [
    { key: 'orders', label: 'سفارش‌ها', value: ordersVal, tone: ordersTone },
    { key: 'packing', label: 'ارسال و بسته‌بندی', value: packingVal, tone: packingTone },
    { key: 'customers', label: 'شماره مشتری', value: custVal, tone: custTone },
    { key: 'calls_scope', label: 'تماس‌ها', value: callsScopeVal, tone: callsScopeTone },
    { key: 'accounting', label: 'حسابداری و مالی', value: accVal, tone: accTone },
    { key: 'reports', label: 'گزارش و مدیریت', value: repVal, tone: repTone },
  ];
}

export const MEMBER_ACCESS_TIMEOUT_MS = 20_000;

export function extractServerUserPerms(serverUser) {
  if (!serverUser || typeof serverUser !== 'object') {
    return { permissions: null, sections: null, roleKey: '', permsUpdatedAt: null };
  }
  const permissions = Array.isArray(serverUser.permissions)
    ? serverUser.permissions
    : Array.isArray(serverUser.perms?.keys)
      ? serverUser.perms.keys
      : null;
  const sections = Array.isArray(serverUser.sections)
    ? serverUser.sections
    : Array.isArray(serverUser.perms?.sections)
      ? serverUser.perms.sections
      : null;
  const roleKey = String(serverUser.roleKey || serverUser.perms?.roleKey || '').trim();
  const rawTs = serverUser.permsUpdatedAt ?? serverUser.perms?.updatedAt ?? null;
  const permsUpdatedAt = rawTs && Number.isFinite(Number(rawTs)) ? Number(rawTs) : (typeof rawTs === 'string' && rawTs.trim() ? rawTs : null);
  return { permissions, sections, roleKey, permsUpdatedAt };
}

export function formatServerSavedJalali(ts) {
  if (ts === null || ts === undefined || ts === '') return '';
  const d = typeof ts === 'number' ? new Date(ts) : new Date(Number.isFinite(Number(ts)) ? Number(ts) : String(ts));
  if (!Number.isFinite(d.getTime()) || d.getTime() <= 0) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    const dateStr = `${get('year')}/${get('month').padStart(2, '0')}/${get('day').padStart(2, '0')}`;
    const hr = get('hour') === '24' ? '00' : get('hour').padStart(2, '0');
    const timeStr = `${hr}:${get('minute').padStart(2, '0')}`;
    return formatJalaliDateTimeFa(dateStr, timeStr);
  } catch {
    return toFaDigits(toJalaliISO(d));
  }
}

export function safeDownloadUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch { /* invalid url */ }
  return '';
}

export function formatMemberAccessHttpError(status, json = null) {
  const code = String(json?.code || status || 'http_error');
  const downloadUrl = status === 426 ? safeDownloadUrl(json?.downloadUrl) : '';
  if (status === 426) {
    return {
      code,
      status: 426,
      downloadUrl,
      message: 'این نسخه از برنامه قدیمی است و امکان ذخیره دسترسی وجود ندارد. لطفاً نسخه جدید را دانلود و نصب کنید.',
    };
  }
  if (status === 403) {
    return {
      code,
      status: 403,
      downloadUrl: '',
      message: json?.error || 'اجازه تغییر دسترسی همکاران برای این حساب تأیید نشد (خطای ۴۰۳). لطفاً با حساب مدیر کل وارد شوید.',
    };
  }
  if (status === 429) {
    return {
      code,
      status: 429,
      downloadUrl: '',
      message: 'تعداد درخواست‌ها بیش از حد مجاز است (خطای ۴۲۹). چند لحظه صبر کنید و دوباره تلاش کنید.',
    };
  }
  if (status === 401) {
    return {
      code,
      status: 401,
      downloadUrl: '',
      message: json?.error || 'نشست شما منقضی شده است (خطای ۴۰۱). لطفاً دوباره وارد حساب شوید.',
    };
  }
  if (status === 404) {
    return {
      code,
      status: 404,
      downloadUrl: '',
      message: json?.error || 'حساب همکار روی سرور پیدا نشد (خطای ۴۰۴).',
    };
  }
  return {
    code,
    status,
    downloadUrl: '',
    message: json?.error || `ذخیره روی سرور انجام نشد (HTTP ${status}).`,
  };
}

function normSortedKeys(arr) {
  return Array.from(new Set((Array.isArray(arr) ? arr : []).map((k) => String(k || '').trim()).filter((k) => k && k !== '*'))).sort();
}

export function compareMemberAccessWithServer(expected, serverUser) {
  const actual = extractServerUserPerms(serverUser);
  const expPerms = normSortedKeys(expected?.permissions);
  const actPerms = normSortedKeys(actual.permissions);
  const expSecs = normSortedKeys(expected?.sections);
  const actSecs = normSortedKeys(actual.sections);
  const expRoleKey = String(expected?.roleKey || '').trim();
  const actRoleKey = String(actual.roleKey || '').trim();

  const actPermSet = new Set(actPerms);
  const expPermSet = new Set(expPerms);
  const missingPerms = expPerms.filter((k) => !actPermSet.has(k));
  const extraPerms = actPerms.filter((k) => !expPermSet.has(k));

  const actSecSet = new Set(actSecs);
  const expSecSet = new Set(expSecs);
  const missingSecs = expSecs.filter((k) => !actSecSet.has(k));
  const extraSecs = actSecs.filter((k) => !expSecSet.has(k));

  const mismatchedFields = [];
  if (missingPerms.length || extraPerms.length) mismatchedFields.push('permissions');
  if (missingSecs.length || extraSecs.length) mismatchedFields.push('sections');
  if (expRoleKey && expRoleKey !== actRoleKey) mismatchedFields.push('roleKey');

  const missingKeys = [
    ...missingPerms,
    ...missingSecs.map((s) => `section:${s}`),
    ...(expRoleKey && expRoleKey !== actRoleKey ? [`roleKey:${expRoleKey}→${actRoleKey || 'خالی'}`] : []),
  ];

  return {
    ok: mismatchedFields.length === 0,
    missingKeys,
    extraKeys: [...extraPerms, ...extraSecs.map((s) => `section:${s}`)],
    mismatchedFields,
  };
}

function classifyFetchError(err) {
  const name = String(err?.name || '');
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  if (code === 'timeout' || name === 'AbortError' || msg.includes('timeout') || msg.includes('abort')) {
    return {
      reason: 'timeout',
      code: 'timeout',
      message: 'مهلت ارتباط با سرور (۲۰ ثانیه) تمام شد. اینترنت را بررسی کنید و دوباره تلاش کنید.',
      isNetwork: false,
    };
  }
  return {
    reason: 'network',
    code: 'network',
    message: 'ارتباط با سرور برقرار نشد. اتصال اینترنت یا روشن بودن سرور را بررسی و دوباره تلاش کنید.',
    isNetwork: true,
  };
}

async function fetchWithTimeoutAndRetry(
  fetchFn,
  url,
  options = {},
  { timeoutMs = MEMBER_ACCESS_TIMEOUT_MS, retryOnNetworkError = true } = {}
) {
  const maxAttempts = retryOnNetworkError ? 2 : 1;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    let timedOut = false;
    try {
      if (controller && timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
      }
      const res = await fetchFn(url, {
        ...options,
        ...(controller ? { signal: controller.signal } : {}),
      });
      return res;
    } catch (err) {
      lastErr = timedOut
        ? Object.assign(new Error('timeout'), { name: 'AbortError', code: 'timeout' })
        : err;
      const cls = classifyFetchError(lastErr);
      if (!cls.isNetwork || attempt >= maxAttempts) {
        throw Object.assign(new Error(cls.message), {
          reason: cls.reason,
          code: cls.code,
          isTimeout: cls.reason === 'timeout',
          isNetwork: cls.isNetwork,
          cause: lastErr,
        });
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastErr;
}

export async function fetchMemberAccessFromServer(
  store,
  targetServerId,
  { fetchFn = globalThis.fetch, timeoutMs = MEMBER_ACCESS_TIMEOUT_MS } = {}
) {
  const srvId = String(targetServerId || '').trim();
  if (!srvId) return { ok: false, reason: 'no_id', code: 'no_id', message: 'شناسه سرور همکار نامشخص است.' };
  const me = sessionStore.getUser();
  if (!sessionStore.isAuthenticated() || me?.role !== 'admin' || me?.sid) {
    return { ok: false, reason: 'not_admin', code: 'not_admin', message: 'فقط مدیر کل می‌تواند اطلاعات دسترسی را از سرور بخواند.' };
  }
  const apiBase = resolveServerApiBase(store);
  const token = sessionStore.getToken();
  const headers = {
    'X-Requested-With': 'EmperorLeatherApp',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  try {
    const res = await fetchWithTimeoutAndRetry(
      fetchFn,
      `${apiBase}/admin/users/${encodeURIComponent(srvId)}`,
      { method: 'GET', headers },
      { timeoutMs, retryOnNetworkError: true }
    );
    const text = await res.text();
    const json = text ? safeJsonParse(text, null) : null;
    if (!res.ok) {
      const info = formatMemberAccessHttpError(res.status, json);
      return { ok: false, reason: 'http', status: info.status, code: info.code, downloadUrl: info.downloadUrl, message: info.message };
    }
    if (!json?.user) {
      return { ok: false, reason: 'empty', code: 'empty', message: 'پاسخ سرور برای اطلاعات همکار خالی بود.' };
    }
    return { ok: true, user: json.user };
  } catch (err) {
    const cls = classifyFetchError(err);
    return { ok: false, reason: cls.reason, status: 0, code: cls.code, downloadUrl: '', message: err?.message || cls.message };
  }
}

export async function saveMemberAccessToServer(
  store,
  payload,
  {
    fetchFn = globalThis.fetch,
    targetServerId = '',
    timeoutMs = MEMBER_ACCESS_TIMEOUT_MS,
    verifyAfterPatch = true,
  } = {}
) {
  try {
    const me = sessionStore.getUser();
    if (!sessionStore.isAuthenticated() || me?.role !== 'admin' || me?.sid) {
      return { ok: false, reason: 'not_admin', code: 'not_admin', status: 403, message: 'فقط مدیر کل می‌تواند روی سرور ذخیره کند.' };
    }
    const email = String(payload?.email || '').trim().toLowerCase();
    if (!targetServerId && !email) {
      return { ok: false, reason: 'no_email', code: 'no_email', status: 0, message: 'برای ذخیره روی سرور، ایمیل عضو باید ثبت باشد.' };
    }
    const apiBase = resolveServerApiBase(store);
    const token = sessionStore.getToken();
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };

    let srvId = String(targetServerId || '').trim();
    if (!srvId) {
      const listRes = await fetchWithTimeoutAndRetry(
        fetchFn,
        `${apiBase}/admin/users`,
        { method: 'GET', headers },
        { timeoutMs, retryOnNetworkError: true }
      );
      const listText = await listRes.text();
      const listJson = listText ? safeJsonParse(listText, null) : null;
      if (!listRes.ok) {
        const info = formatMemberAccessHttpError(listRes.status, listJson);
        return { ok: false, reason: 'http', status: info.status, code: info.code, downloadUrl: info.downloadUrl, message: info.message };
      }
      const acc = (listJson?.users || []).find((u) => String(u?.email || '').trim().toLowerCase() === email);
      if (!acc) {
        return { ok: false, reason: 'no_account', code: 'no_account', status: 404, message: 'حساب سرور با این ایمیل پیدا نشد.' };
      }
      if (acc.role === 'admin') {
        return { ok: true, skipped: true, message: 'این حساب مدیر کل است و محدودیتی ندارد.' };
      }
      srvId = acc.id;
    }

    const safeRole = normalizeBaseRole(payload?.role || payload?.roleKey);
    const safeRoleKey = SIMPLE_ROLE_CARDS.some((c) => c.id === payload?.roleKey) ? payload.roleKey : safeRole;
    const patchBody = {
      name: payload?.name,
      title: payload?.title ?? '',
      role: safeRole,
      permissions: (Array.isArray(payload?.permissions) ? payload.permissions : []).filter((k) => k !== '*'),
      sections: Array.isArray(payload?.sections) ? payload.sections : [],
      roleKey: safeRoleKey,
    };

    const res = await fetchWithTimeoutAndRetry(
      fetchFn,
      `${apiBase}/admin/users/${encodeURIComponent(srvId)}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify(patchBody),
      },
      { timeoutMs, retryOnNetworkError: true }
    );
    const text = await res.text();
    const json = text ? safeJsonParse(text, null) : null;
    if (!res.ok) {
      const info = formatMemberAccessHttpError(res.status, json);
      return { ok: false, reason: 'http', status: info.status, code: info.code, downloadUrl: info.downloadUrl, message: info.message };
    }

    let confirmedUser = json?.user || null;
    if (verifyAfterPatch) {
      const getRes = await fetchWithTimeoutAndRetry(
        fetchFn,
        `${apiBase}/admin/users/${encodeURIComponent(srvId)}`,
        { method: 'GET', headers },
        { timeoutMs, retryOnNetworkError: true }
      );
      const getText = await getRes.text();
      const getJson = getText ? safeJsonParse(getText, null) : null;
      if (!getRes.ok) {
        const info = formatMemberAccessHttpError(getRes.status, getJson);
        return {
          ok: false,
          reason: 'verify_failed',
          status: info.status,
          code: info.code,
          downloadUrl: info.downloadUrl,
          message: `تغییر ارسال شد اما تأیید مجدد از سرور ناموفق بود: ${info.message}`,
        };
      }
      if (!getJson?.user) {
        return {
          ok: false,
          reason: 'verify_failed',
          status: getRes.status,
          code: 'verify_empty',
          downloadUrl: '',
          message: 'تغییر ارسال شد اما پاسخ بررسی مجدد سرور خالی بود.',
        };
      }
      const cmp = compareMemberAccessWithServer(patchBody, getJson.user);
      if (!cmp.ok) {
        const listPreview = cmp.missingKeys.slice(0, 12).join('، ');
        const extraNote = cmp.missingKeys.length > 12 ? ` و ${faNumber(cmp.missingKeys.length - 12)} مورد دیگر` : '';
        return {
          ok: false,
          reason: 'mismatch',
          status: getRes.status,
          code: 'verify_mismatch',
          downloadUrl: '',
          missingKeys: cmp.missingKeys,
          mismatchedFields: cmp.mismatchedFields,
          user: getJson.user,
          message: `سرور تغییر را کامل نگرفت${listPreview ? ` — کلیدهای ناقص: ${listPreview}${extraNote}` : ''}`,
        };
      }
      confirmedUser = getJson.user;
    }

    return { ok: true, user: confirmedUser, message: SERVER_SAVED_TEXT };
  } catch (err) {
    const cls = classifyFetchError(err);
    return {
      ok: false,
      reason: cls.reason,
      status: 0,
      code: cls.code,
      downloadUrl: '',
      message: err?.message || cls.message,
    };
  }
}

function normalizeRoleKey(roleKey) {
  if (ROLE_PRESETS[roleKey]) return roleKey;
  if (roleKey === 'seller' || roleKey === 'sales') return 'operator';
  return 'operator';
}

function getUserJobLabel(user) {
  if (user?.job && String(user.job).trim()) return String(user.job).trim();
  const rKey = normalizeRoleKey(user?.roleKey);
  const map = {
    admin: 'صاحب مغازه',
    accountant: 'حسابدار',
    operator: 'اپراتور فروش',
    packer: 'مسئول بسته‌بندی',
    viewer: 'مشاهده‌گر',
  };
  return map[rKey] || 'همکار';
}

function isSameOperatorUser(u, state) {
  const activeOp = cleanText(state.settings.operatorName || '', 60).toLowerCase();
  const sessEmail = cleanText(sessionStore.getUser()?.email || '', 120).toLowerCase();
  const uName = cleanText(u?.name || '', 60).toLowerCase();
  const uEmail = cleanText(u?.email || '', 120).toLowerCase();
  return Boolean((activeOp && uName && activeOp === uName) || (sessEmail && uEmail && sessEmail === uEmail));
}

function getUserEffectivePerms(user) {
  const rKey = normalizeRoleKey(user?.roleKey);
  const preset = ROLE_PRESETS[rKey] || ROLE_PRESETS.operator;
  const raw = Array.isArray(user?.permissions) ? user.permissions : preset.permissions || [];
  const out = new Set();
  if (rKey === 'admin' || raw.includes('*')) {
    for (const sec of PERM_SECTIONS) {
      for (const it of sec.items) out.add(it.key);
    }
    out.add('priv.view');
    return out;
  }
  for (const k of raw) out.add(k);
  return out;
}

function getSectionAvailableLevels(sec) {
  if (sec.simple) return [0, 1];
  const lvls = new Set([0, 1]);
  for (const it of sec.items) lvls.add(it.level);
  return Array.from(lvls).sort((a, b) => a - b);
}

function getSectionLevel(sec, permSet) {
  const keys = sec.items.map((i) => i.key);
  const activeCount = keys.filter((k) => permSet.has(k)).length;
  if (activeCount === 0) return 0;
  if (sec.simple) return 1;
  const avail = getSectionAvailableLevels(sec).filter((l) => l > 0);
  for (const lvl of avail) {
    const exactMatch = sec.items.every((it) => (it.level <= lvl) === permSet.has(it.key));
    if (exactMatch) return lvl;
  }
  return -1; // سفارشی
}

function setSectionLevel(sec, permSet, level) {
  for (const it of sec.items) {
    if (level > 0 && it.level <= level) permSet.add(it.key);
    else permSet.delete(it.key);
  }
}

function countUserActiveSections(user) {
  const permSet = getUserEffectivePerms(user);
  const hasPriv = Boolean(user?.canViewPrivate || normalizeRoleKey(user?.roleKey) === 'admin');
  return PERM_SECTIONS.filter((sec) => {
    if (sec.isPrivate && !hasPriv) return false;
    return sec.items.some((it) => permSet.has(it.key));
  }).length;
}

function buildSectionsFromPerms(permSet, hasPriv) {
  const secSet = new Set(['v2']);
  let hasWrite = false;
  for (const sec of PERM_SECTIONS) {
    if (sec.isPrivate && !hasPriv) continue;
    const active = sec.items.filter((it) => permSet.has(it.key));
    if (!active.length) continue;
    for (const code of sec.sectionCodes) secSet.add(code);
    if (active.some((it) => it.level >= 3)) hasWrite = true;
  }
  if (hasPriv) secSet.add('priv');
  if (hasWrite) secSet.add('w1');
  return Array.from(secSet);
}

/* ============================================================================
 * پنجره سه‌قدمی و بسیار ساده تنظیم دسترسی یک عضو (فقط ۳ کارت، بدون شلوغی)
 * ============================================================================ */

export function buildMemberEditorHtml({
  draftName = '',
  draftEmail = '',
  draftJob = '',
  draftActive = true,
  initialStatus = 'active',
  hasServerUser = false,
  draftRoleKey = 'operator',
  draftPerms = new Set(),
  draftPriv = false,
  advancedOpen = false,
  searchQuery = '',
  openGroups = new Set(),
  summaryOpen = false,
  saveArmed = false,
  deleteArmed = false,
  isSaving = false,
  canDeleteLocal = false,
  otherUsers = [],
  serverStatus = '',
  serverUpdatedLabel = '',
  serverSyncLoading = false,
  serverDiffWarning = '',
  saveError = null,
} = {}) {
  const statusBadge = getMemberStatusBadge(
    hasServerUser ? serverStatus || (draftActive ? initialStatus : 'disabled') : '',
    draftActive
  );
  const diff = diffPermsFromPreset(draftPerms, draftPriv, draftRoleKey);
  const q = String(searchQuery || '').trim().toLowerCase();
  const groups = getSimpleGroups();
  const filteredGroups = groups
    .map((grp) => {
      const matchingItems = q
        ? grp.items.filter(
            (it) =>
              it.label.toLowerCase().includes(q) ||
              grp.title.toLowerCase().includes(q) ||
              (it.helper && it.helper.toLowerCase().includes(q))
          )
        : grp.items;
      const matches = !q || grp.title.toLowerCase().includes(q) || matchingItems.length > 0;
      return { grp, matchingItems, matches };
    })
    .filter((entry) => entry.matches);

  const summaryRows = buildMemberAccessSummary({ perms: draftPerms, canViewPrivate: draftPriv });
  const srvEffectiveStatus = hasServerUser ? serverStatus || initialStatus : '';

  const crmTileState = getGridTileState(
    PERM_GRID_TILES.find((t) => t.id === 'crm'),
    draftPerms,
    draftPriv
  );
  const crmViewAllOn = draftPriv && draftPerms.has('crm.view_all');

  const safeErrDlUrl = saveError?.downloadUrl ? safeDownloadUrl(saveError.downloadUrl) : '';

  return `
    <div class="perm-ed-scroll ua-simple-scroll">
      ${
        serverUpdatedLabel || serverSyncLoading
          ? `<div class="perm-srv-meta" role="status" aria-live="polite">
              ${serverSyncLoading ? '<span class="small muted">در حال بررسی آخرین نسخه روی سرور...</span>' : `<span class="small">آخرین ذخیره روی سرور: <strong>${esc(serverUpdatedLabel)}</strong></span>`}
             </div>`
          : ''
      }
      ${
        serverDiffWarning
          ? `<div class="perm-srv-warn" role="alert">
              <span class="small">${esc(serverDiffWarning)}</span>
             </div>`
          : ''
      }
      <!-- قدم ۱ — «این همکار کیست؟» (فقط ۳ فیلد + دکمه کوچک «بیشتر ⋮») -->
      <section class="ua-step-card" aria-label="قدم ۱: این همکار کیست؟">
        <div class="ua-step-head">
          <div class="ua-step-title-wrap">
            <span class="ua-step-num" aria-hidden="true">۱</span>
            <h3 class="ua-step-title">این همکار کیست؟</h3>
          </div>
          <details class="ua-more-menu" id="ua-more-menu">
            <summary class="ua-more-btn" aria-label="گزینه‌های بیشتر">بیشتر ⋮</summary>
            <div class="ua-more-popover">
              <div class="ua-more-status-row">
                <span class="small muted">وضعیت فعلی</span>
                <span class="pill ${statusBadge.cls}">${esc(statusBadge.label)}</span>
              </div>
              ${
                !hasServerUser
                  ? `<label class="tool-toggle ua-more-toggle">
                      <span>${draftActive ? 'فعال' : 'غیرفعال'}</span>
                      <input type="checkbox" id="up-active-chk" ${draftActive ? 'checked' : ''} />
                    </label>`
                  : `
                    ${
                      srvEffectiveStatus === 'active' || srvEffectiveStatus === 'disabled'
                        ? `<button type="button" class="btn btn-sm ua-more-action" data-ua-srv-act="reset-link">🔑 بازنشانی رمز با لینک</button>`
                        : ''
                    }
                    ${
                      srvEffectiveStatus === 'active'
                        ? `<button type="button" class="btn btn-sm ua-more-action" data-ua-srv-act="disable">⏸ غیرفعال کردن</button>
                           <button type="button" class="btn btn-sm btn-warn ua-more-action" data-ua-srv-act="block">⛔ مسدود کردن</button>`
                        : srvEffectiveStatus === 'disabled' || srvEffectiveStatus === 'blocked'
                          ? `<button type="button" class="btn btn-sm btn-primary ua-more-action" data-ua-srv-act="enable">▶ فعال‌سازی دوباره</button>`
                          : ''
                    }
                  `
              }
              ${
                canDeleteLocal
                  ? `<button type="button" class="btn btn-sm btn-danger ua-more-action" id="up-delete" ${isSaving ? 'disabled' : ''}>${deleteArmed ? 'تأیید حذف؟' : '🗑 حذف عضو'}</button>`
                  : ''
              }
            </div>
          </details>
        </div>

        <div class="ua-step-fields">
          <div class="field">
            <label for="up-name">نام (نام اپراتور در تلفنچی)</label>
            <input class="input" id="up-name" value="${esc(draftName)}" placeholder="مثلاً علی رضایی" />
            <p class="ua-field-helper">${esc(OPERATOR_NAME_HELPER_TEXT)}</p>
          </div>
          <div class="field">
            <label for="up-email">ایمیل</label>
            <input class="input ltr" id="up-email" type="email" value="${esc(draftEmail)}" placeholder="staff@domain.ir" ${hasServerUser ? 'readonly' : ''} />
          </div>
          <div class="field">
            <label for="up-job">عنوان شغلی (اختیاری)</label>
            <input class="input" id="up-job" value="${esc(draftJob)}" placeholder="مثلاً مسئول بسته‌بندی" />
          </div>
        </div>
      </section>

      <!-- قدم ۲ — ۵ کارت شغل -->
      <section class="ua-step-card" aria-label="قدم ۲: کارش چیست؟">
        <div class="ua-step-head">
          <div class="ua-step-title-wrap">
            <span class="ua-step-num" aria-hidden="true">۲</span>
            <h3 class="ua-step-title">کارش چیست؟</h3>
          </div>
        </div>
        <div class="ua-role-chips-5" role="radiogroup" aria-label="انتخاب قالب شغل">
          ${GRID_ROLE_CARDS.map((card) => {
            const isSelected = draftRoleKey === card.id;
            return `
              <button
                type="button"
                class="ua-role-chip5 ${isSelected ? 'is-selected' : ''}"
                data-role-card="${esc(card.id)}"
                role="radio"
                aria-checked="${isSelected ? 'true' : 'false'}"
              >
                <span class="ua-preset-icon" aria-hidden="true">${card.icon}</span>
                <span class="ua-role-chip5-lbl">${esc(card.label)}</span>
              </button>`;
          }).join('')}
        </div>

        <!-- شبکه‌ی ۲ ستونه‌ی «خانه‌خانه‌ای» -->
        <div class="perm-tile-legend tiny muted">
          <span class="pt-leg-dot is-none"></span> بسته
          <span class="pt-leg-dot is-view"></span> فقط دیدن
          <span class="pt-leg-dot is-edit"></span> دیدن و ویرایش
        </div>

        <div class="perm-tile-grid" role="group" aria-label="خانه‌های دسترسی بخش‌های برنامه">
          ${PERM_GRID_TILES.map((tile) => {
            const st = getGridTileState(tile, draftPerms, draftPriv);
            const stLabel = st === 'edit' ? 'دیدن و ویرایش' : st === 'view' ? 'فقط دیدن' : 'بدون دسترسی';
            return `
              <div class="perm-tile is-${st}" data-tile-wrap="${esc(tile.id)}">
                <button
                  type="button"
                  class="perm-tile-tap"
                  data-tile-cycle="${esc(tile.id)}"
                  aria-label="${esc(tile.label)}: ${esc(stLabel)} — لمس برای تغییر"
                >
                  <span class="perm-tile-top">
                    <span class="perm-tile-icon" aria-hidden="true">${tile.icon}</span>
                    <span class="perm-tile-badge">${esc(stLabel)}</span>
                  </span>
                  <strong class="perm-tile-title">${esc(tile.label)}</strong>
                  <span class="perm-tile-desc">${esc(tile.desc[st])}</span>
                </button>
                <button
                  type="button"
                  class="perm-tile-fine-btn"
                  data-tile-fine="${esc(tile.id)}"
                  aria-label="تنظیم ریز ${esc(tile.label)}"
                >ریز</button>
              </div>
            `;
          }).join('')}

          <button
            type="button"
            class="perm-tile perm-tile-adv ${advancedOpen ? 'is-open' : ''}"
            id="ua-adv-toggle"
            aria-expanded="${advancedOpen ? 'true' : 'false'}"
            aria-controls="ua-adv-body"
          >
            <span class="perm-tile-icon" aria-hidden="true">🎛️</span>
            <strong class="perm-tile-title">تنظیم دقیق‌تر</strong>
            <span class="perm-tile-desc">${advancedOpen ? 'بستن کلیدهای ریز ▴' : 'کلیدهای ریز و جستجو ▾'}</span>
          </button>
        </div>

        ${
          crmTileState !== 'none'
            ? `<div class="perm-crm-scope-prompt" role="group" aria-label="محدوده تماس‌های همکار">
                <strong class="small">☎️ محدوده دیدن تماس‌ها:</strong>
                <div class="toolbar gap-xs mt-1">
                  <button type="button" class="btn btn-xs ${!crmViewAllOn ? 'btn-primary' : ''}" data-crm-scope="own">فقط تماس‌های خودش (پیش‌فرض)</button>
                  <button type="button" class="btn btn-xs ${crmViewAllOn ? 'btn-gold' : ''}" data-crm-scope="all">همه‌ی تماس‌ها</button>
                </div>
              </div>`
            : ''
        }

        <div class="ua-adv-bar mt-1">
          <p class="ua-adv-summary ${diff.isModified ? 'is-modified' : ''}" id="ua-adv-summary" aria-live="polite">
            ${esc(diff.summaryText)}
          </p>
          ${
            diff.isModified
              ? `<button type="button" class="btn btn-sm" id="ua-reset-preset">برگشت به قالب</button>`
              : ''
          }
        </div>
      </section>

      <!-- کلیدهای ریز (فقط با باز کردن خانه‌ی «تنظیم دقیق‌تر») -->
      <section class="ua-step-card ua-adv-section" aria-label="تنظیم دقیق‌تر">

        ${
          advancedOpen
            ? `<div class="ua-adv-body" id="ua-adv-body">
                <div class="ua-adv-tools">
                  <div class="perm-summary-strip" aria-live="polite">
                    <span class="pill pill-gold">✅ ${faNumber(draftPerms.size)} دسترسی فعال</span>
                    <span class="small muted">${draftPriv ? '🔒 همراه با اطلاعات خصوصی' : '🌐 فقط بخش‌های عمومی'}</span>
                  </div>

                  <div class="perm-priv-card ${draftPriv ? 'is-on' : ''}">
                    <div class="perm-priv-copy">
                      <strong>🔓 اجازهٔ دیدن بخش‌های خصوصی</strong>
                      <p>روشن = مشتریان، تماس‌ها و حسابداری باز می‌شود (<code>priv.view</code>). نمایش شماره/آدرس مشتری در سفارش‌ها با مجوز جداگانهٔ تماس (<code>orders.contact</code>) کنترل می‌شود و این گزینه آن را باز نمی‌کند. برای نقش «بسته‌بند»، سرور به‌صورت قفل سخت هر دو مجوز را همیشه نادیده می‌گیرد.</p>
                    </div>
                    <button
                      type="button"
                      class="perm-switch ${draftPriv ? 'on' : ''}"
                      id="up-priv-switch"
                      role="switch"
                      aria-checked="${draftPriv ? 'true' : 'false'}"
                      aria-label="اطلاعات خصوصی"
                    ></button>
                  </div>

                  <input
                    type="search"
                    class="input"
                    id="up-search"
                    value="${esc(searchQuery)}"
                    placeholder="🔍 جستجو در دسترسی‌ها..."
                  />

                  ${
                    otherUsers.length
                      ? `<select class="select" id="up-copy-from" aria-label="کپی دسترسی از عضو دیگر">
                          <option value="">📋 کپی دسترسی از عضو دیگر...</option>
                          ${otherUsers
                            .map((ou) => `<option value="${esc(ou.id)}">${esc(ou.name)} (${esc(getUserJobLabel(ou))})</option>`)
                            .join('')}
                        </select>`
                      : ''
                  }
                </div>

                <div class="ua-group-list">
                  ${
                    filteredGroups.length
                      ? filteredGroups
                          .map(({ grp, matchingItems }) => {
                            const lockedByPriv = grp.isPrivate && !draftPriv;
                            const activeCount = lockedByPriv
                              ? 0
                              : grp.items.filter((it) => draftPerms.has(it.key)).length;
                            const allOn = activeCount === grp.items.length && grp.items.length > 0;
                            const isGrpOpen = Boolean(q) || openGroups.has(grp.id);
                            return `
                              <details class="ua-group-acc ${activeCount > 0 ? 'is-active' : ''}" data-grp-details="${esc(grp.id)}" ${isGrpOpen ? 'open' : ''}>
                                <summary class="ua-group-head">
                                  <span class="ua-group-title">
                                    <span aria-hidden="true">${grp.icon}</span>
                                    <strong>${esc(grp.title)}</strong>
                                    <span class="ua-group-count">${faNumber(activeCount)}/${faNumber(grp.items.length)}</span>
                                  </span>
                                  <span class="ua-group-head-end">
                                    <span class="ua-group-chev" aria-hidden="true">▾</span>
                                  </span>
                                </summary>
                                <div class="ua-group-inner">
                                  <div class="ua-group-bulk-row">
                                    <button
                                      type="button"
                                      class="btn btn-sm ua-group-toggle-all ${allOn ? 'is-on' : ''}"
                                      data-grp-toggle="${esc(grp.id)}"
                                    >
                                      ${allOn ? '✓ کل این بخش روشن است' : 'کل این بخش'}
                                    </button>
                                    <div class="perm-bulk-btns" role="group" aria-label="انتخاب سریع ${esc(grp.title)}">
                                      <button type="button" class="perm-bulk-btn" data-sec-all="${esc(grp.id)}">همه</button>
                                      <button type="button" class="perm-bulk-btn" data-sec-none="${esc(grp.id)}">هیچ</button>
                                    </div>
                                  </div>
                                  <div class="perm-details-list">
                                    ${(q ? matchingItems : grp.items)
                                      .map((it) => {
                                        const checked = !lockedByPriv && draftPerms.has(it.key);
                                        const isTopCrmFlag = it.key === 'crm.view_all';
                                        return `
                                          <label class="tool-toggle perm-item-toggle ${it.helper ? 'has-helper' : ''} ${isTopCrmFlag ? 'ua-crm-top-flag' : ''}">
                                            <span class="perm-item-copy">
                                              <span>${esc(it.label)}</span>
                                              ${it.helper ? `<small class="ua-item-helper">${esc(it.helper)}</small>` : ''}
                                            </span>
                                            <span class="perm-switch-wrap">
                                              <input
                                                type="checkbox"
                                                class="perm-item-chk"
                                                data-item-sec="${esc(grp.id)}"
                                                data-item-key="${esc(it.key)}"
                                                ${checked ? 'checked' : ''}
                                              />
                                              <span class="perm-switch-ui" aria-hidden="true"></span>
                                            </span>
                                          </label>`;
                                      })
                                      .join('')}
                                  </div>
                                </div>
                              </details>`;
                          })
                          .join('')
                      : '<p class="muted small text-center">موردی پیدا نشد.</p>'
                  }
                </div>

                <!-- خلاصه «این عضو چه می‌بیند» فقط زیر دکمه «تنظیم دقیق‌تر» و به‌صورت بسته -->
                <details class="ua-summary-acc" id="ua-summary-acc" ${summaryOpen ? 'open' : ''}>
                  <summary class="ua-summary-acc-head">
                    <strong>این عضو چه می‌بیند</strong>
                    <span class="ua-group-chev" aria-hidden="true">▾</span>
                  </summary>
                  <div class="ua-summary-list">
                    ${summaryRows
                      .map(
                        (row) => `
                          <div class="ua-summary-row" data-summary-key="${esc(row.key)}">
                            <span class="ua-summary-label">${esc(row.label)}</span>
                            <span class="pill pill-${esc(row.tone)}">${esc(row.value)}</span>
                          </div>`
                      )
                      .join('')}
                  </div>
                </details>
              </div>`
            : ''
        }
      </section>
    </div>

    ${
      saveError
        ? `<div class="perm-err-panel" id="up-error-panel" role="alert" aria-live="assertive">
             <div class="perm-err-head">
               <strong class="perm-err-title">ذخیره انجام نشد</strong>
               <span class="perm-err-code ltr">کد: ${esc(String(saveError.code || 'error'))}</span>
             </div>
             <p class="perm-err-msg">${esc(saveError.message || 'خطای نامشخص هنگام ارتباط با سرور.')}</p>
             <div class="perm-err-actions">
               ${
                 safeErrDlUrl
                   ? `<a class="btn btn-sm btn-primary perm-err-dl" href="${esc(safeErrDlUrl)}" target="_blank" rel="noopener noreferrer">دانلود نسخه جدید</a>`
                   : ''
               }
               <button type="button" class="btn btn-sm btn-warn" id="up-retry" ${isSaving ? 'disabled' : ''}>تلاش دوباره</button>
             </div>
           </div>`
        : ''
    }

    ${
      saveArmed && !saveError
        ? `<div class="perm-confirm-bar" role="alert">
             <span>تغییرات <strong>${esc(cleanText(draftName, 60) || draftEmail || 'این همکار')}</strong> (${esc(diff.presetLabel)}) ذخیره شود؟</span>
           </div>`
        : ''
    }

    <!-- پایین صفحه: دکمه بزرگ «ذخیره» و کنارش «انصراف» -->
    <div class="perm-ed-footer is-two-col">
      <button type="button" class="btn btn-primary btn-lg-eq ua-save-big" id="up-save" ${isSaving ? 'disabled' : ''}>
        ${isSaving ? 'در حال ذخیره...' : saveArmed ? 'تأیید و ذخیره' : 'ذخیره'}
      </button>
      <button type="button" class="btn btn-lg-eq" id="up-cancel" ${isSaving ? 'disabled' : ''}>
        ${saveArmed ? 'بازگشت' : 'انصراف'}
      </button>
    </div>
  `;
}

export function openMemberAccessEditor(
  ctx,
  targetUser,
  { serverUser = null, onSaved = null, onServerAction = null, fetchFn = globalThis.fetch } = {}
) {
  const state = ctx.store.getState();
  const roleState = ctx.store.getRoleState?.() || ctx.role;
  if (!canOpenMemberAccessEditor(roleState)) {
    showToast('برای تغییر دسترسی اعضا، مجوز مدیریت اعضا (users.manage) لازم است.', 'bad');
    return false;
  }

  const localUsers = Array.isArray(state.users) ? state.users : [];
  const targetEmailNorm = cleanText(targetUser?.email || serverUser?.email || '', 120).toLowerCase();
  const matchedLocal =
    localUsers.find((u) => targetUser?.id && u.id === targetUser.id) ||
    (serverUser?.id ? localUsers.find((u) => u.serverUserId === serverUser.id) : null) ||
    (targetEmailNorm ? localUsers.find((u) => cleanText(u?.email || '', 120).toLowerCase() === targetEmailNorm) : null) ||
    null;
  const user = matchedLocal || targetUser || serverUser;
  if (!user) return false;

  if (isSameOperatorUser(user, state) || (serverUser && isSameOperatorUser(serverUser, state))) {
    showToast('برای امنیت، تغییر دسترسی حساب فعلی خودتان امکان‌پذیر نیست.', 'bad');
    return false;
  }

  const effectiveSrvId = serverUser?.id || matchedLocal?.serverUserId || '';
  const initialStatus = serverUser?.status || (user.active === false ? 'disabled' : 'active');
  let srvStatusState = serverUser?.status || '';

  const srvExtracted = extractServerUserPerms(serverUser);
  const serverPermKeys = srvExtracted.permissions;
  const serverSections = srvExtracted.sections;
  const serverRoleKey = srvExtracted.roleKey;
  let permsUpdatedAtState = srvExtracted.permsUpdatedAt || matchedLocal?.permsUpdatedAt || null;
  let serverUpdatedLabel = permsUpdatedAtState ? formatServerSavedJalali(permsUpdatedAtState) : '';
  let serverSyncLoading = false;
  let serverDiffWarning = '';
  let saveError = null;
  let userEdited = false;

  const rawInitialPerms =
    serverPermKeys !== null
      ? new Set(serverPermKeys.filter((k) => k !== '*'))
      : matchedLocal
        ? getUserEffectivePerms(matchedLocal)
        : null;

  let draftRoleKey = detectMatchingPreset(
    serverRoleKey || matchedLocal?.roleKey || user?.roleKey,
    rawInitialPerms,
    serverUser?.role || user?.role
  );
  const initialPreset =
    draftRoleKey === 'manager' ? getManagerPresetSelection() : getPresetSelection(draftRoleKey);

  let draftName = serverUser?.name || user.name || '';
  let draftJob = serverUser?.title || (user.job ? String(user.job).trim() : '');
  let draftEmail = serverUser?.email || user.email || '';
  let draftActive = serverUser ? serverUser.status === 'active' : user.active !== false;
  let draftPerms =
    rawInitialPerms && (serverPermKeys !== null || user.roleKey !== 'admin')
      ? new Set(Array.from(rawInitialPerms).filter((k) => k !== '*'))
      : new Set(initialPreset.permissions);
  let draftPriv =
    serverSections !== null
      ? Boolean(serverSections.includes('priv') || draftPerms.has('priv.view'))
      : Boolean(
          user.canViewPrivate ||
            (Array.isArray(user.sections) && user.sections.includes('priv')) ||
            draftPerms.has('priv.view') ||
            initialPreset.canViewPrivate
        );
  if (user.roleKey === 'admin' && serverPermKeys === null) {
    draftPerms = new Set(initialPreset.permissions);
    draftPriv = initialPreset.canViewPrivate;
  }

  let advancedOpen = false;
  let summaryOpen = false;
  let searchQuery = '';
  let deleteArmed = false;
  let saveArmed = false;
  let isSaving = false;
  const openGroups = new Set();

  const otherUsers = localUsers.filter((u) => !matchedLocal || u.id !== matchedLocal.id);
  const canDeleteLocal = Boolean(matchedLocal);

  const checkLocalDiffFromServer = (srvUserObj) => {
    if (!matchedLocal || !srvUserObj) return false;
    const ext = extractServerUserPerms(srvUserObj);
    if (ext.permissions === null) return false;
    const localPerms = normSortedKeys(Array.from(getUserEffectivePerms(matchedLocal)));
    const srvPerms = normSortedKeys(ext.permissions);
    if (localPerms.join('|') !== srvPerms.join('|')) return true;
    if (ext.sections !== null) {
      const localSecs = normSortedKeys(matchedLocal.sections);
      const srvSecs = normSortedKeys(ext.sections);
      if (localSecs.join('|') !== srvSecs.join('|')) return true;
    }
    if (ext.roleKey && matchedLocal.roleKey && ext.roleKey !== matchedLocal.roleKey) return true;
    return false;
  };

  if (serverUser && checkLocalDiffFromServer(serverUser)) {
    serverDiffWarning = 'دسترسی‌های ثبت‌شده روی سرور با نسخه این دستگاه متفاوت بود؛ نسخه سرور نمایش داده می‌شود.';
  }

  openDialog({
    title: `دسترسی همکار: ${draftName || draftEmail || 'عضو'}`,
    html: '<div id="perm-editor-root" class="perm-editor"></div>',
    onMount(body, close) {
      const dialog = document.getElementById('app-dialog');
      const dialogCloseBtn = document.getElementById('dialog-close-btn');
      dialog?.classList.add('perm-editor-dialog');

      const guardCancel = (e) => {
        if (isSaving) e.preventDefault();
      };
      const guardBackdropClick = (e) => {
        if (isSaving && e.target === dialog) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      };
      const syncExitLock = () => {
        if (dialogCloseBtn) dialogCloseBtn.disabled = isSaving;
      };
      dialog?.addEventListener('cancel', guardCancel);
      dialog?.addEventListener('click', guardBackdropClick, true);

      let dialogClosed = false;
      const cleanupDialog = () => {
        dialogClosed = true;
        if (dialogCloseBtn) dialogCloseBtn.disabled = false;
        dialog?.removeEventListener('cancel', guardCancel);
        dialog?.removeEventListener('click', guardBackdropClick, true);
        dialog?.classList.remove('perm-editor-dialog');
      };
      dialog?.addEventListener('close', cleanupDialog, { once: true });

      const editorRoot = body.querySelector('#perm-editor-root');

      const runSave = async ({ skipConfirm = false } = {}) => {
        if (isSaving) return;
        const checkName = validateMemberName(draftName);
        if (!checkName.ok) {
          showToast(checkName.error, 'bad');
          editorRoot.querySelector('#up-name')?.focus();
          return;
        }
        if (!skipConfirm && !saveArmed) {
          saveArmed = true;
          deleteArmed = false;
          saveError = null;
          renderEditor();
          return;
        }

        const finalName = checkName.value;
        const finalJob = cleanText(draftJob, 60);
        const finalEmail = cleanText(draftEmail, 120).toLowerCase();
        const presetSel = draftRoleKey === 'manager' ? getManagerPresetSelection() : getPresetSelection(draftRoleKey);
        const diffNow = diffPermsFromPreset(draftPerms, draftPriv, draftRoleKey);

        let finalPermSet;
        let finalSections;
        if (!diffNow.isModified) {
          finalPermSet = new Set(presetSel.permissions);
          finalSections = [...presetSel.sections];
        } else {
          finalPermSet = new Set(draftPerms);
          finalPermSet.delete('*');
          if (!draftPriv) {
            finalPermSet.delete('priv.view');
            for (const sec of PERM_SECTIONS) {
              if (sec.isPrivate) setSectionLevel(sec, finalPermSet, 0);
            }
          } else {
            finalPermSet.add('priv.view');
          }
          finalSections = buildSectionsFromPerms(finalPermSet, draftPriv);
        }
        const finalPerms = Array.from(finalPermSet);
        const serverRole = normalizeBaseRole(presetSel.serverRole || presetSel.roleKey);
        const finalCanViewPrivate = diffNow.isModified ? draftPriv : presetSel.canViewPrivate;

        const commitLocal = async (confirmedServerUser = null) => {
          if (!matchedLocal) return;
          const srvExt = extractServerUserPerms(confirmedServerUser);
          const nextPerms = srvExt.permissions !== null ? srvExt.permissions.filter((k) => k !== '*') : finalPerms;
          const nextSecs = srvExt.sections !== null ? srvExt.sections : finalSections;
          const nextRoleKey = srvExt.roleKey || presetSel.roleKey;
          const nextPriv = srvExt.sections !== null ? nextSecs.includes('priv') || nextPerms.includes('priv.view') : finalCanViewPrivate;
          const nextUpdatedAt = srvExt.permsUpdatedAt || Date.now();

          ctx.store.update((s) => {
            const target = (s.users || []).find((x) => x.id === matchedLocal.id);
            if (!target) return;
            target.name = confirmedServerUser?.name || finalName;
            target.job = confirmedServerUser?.title ?? finalJob;
            target.email = confirmedServerUser?.email || finalEmail;
            target.active = confirmedServerUser ? confirmedServerUser.status === 'active' : draftActive;
            target.roleKey = nextRoleKey;
            target.canViewPrivate = nextPriv;
            target.sections = nextSecs;
            target.permissions = nextPerms;
            target.permsUpdatedAt = nextUpdatedAt;
            if (confirmedServerUser?.id) target.serverUserId = confirmedServerUser.id;
          }, `ذخیره دسترسی‌های ${finalName}`);

          try {
            const localRes = await getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users);
            if (localRes && localRes.ok === false) {
              console.warn('saveTeamUsers failed:', localRes);
              showToast(localRes.message || 'به‌روزرسانی حافظه محلی همکاران انجام نشد.', 'warn');
            }
          } catch (persistErr) {
            console.error('saveTeamUsers error:', persistErr);
            showToast(`به‌روزرسانی حافظه محلی با خطا روبه‌رو شد: ${persistErr?.message || 'خطای نامشخص'}`, 'warn');
          }
        };

        if (sessionStore.isAuthenticated()) {
          isSaving = true;
          saveError = null;
          syncExitLock();
          renderEditor();
          showBusy('در حال ذخیره دسترسی‌ها...');
          let r;
          try {
            r = await saveMemberAccessToServer(
              ctx.store,
              {
                name: finalName,
                title: finalJob,
                email: finalEmail,
                role: serverRole,
                permissions: finalPerms,
                sections: finalSections,
                roleKey: presetSel.roleKey,
              },
              { targetServerId: effectiveSrvId, fetchFn }
            );
          } finally {
            hideBusy();
            isSaving = false;
            syncExitLock();
          }
          if (r.ok) {
            if (!r.skipped) {
              await commitLocal(r.user || null);
            }
            if (!dialogClosed) close();
            showToast(r.skipped ? r.message : SERVER_SAVED_TEXT, 'ok');
            if (typeof onSaved === 'function') await onSaved(r);
          } else {
            // سرور تغییر را قبول نکرد یا تأیید مجدد نخواند: حافظه محلی دست‌نخورده و دیالوگ باز می‌ماند
            saveError = {
              code: r.status || r.code || 'error',
              message: r.message || 'ذخیره روی سرور انجام نشد.',
              downloadUrl: r.downloadUrl || '',
              missingKeys: Array.isArray(r.missingKeys) ? r.missingKeys : [],
            };
            saveArmed = true;
            if (!dialogClosed) renderEditor();
            showToast(saveError.message, 'bad');
          }
        } else {
          await commitLocal(null);
          if (!dialogClosed) close();
          showToast('دسترسی‌ها در این دستگاه ذخیره شد.', 'ok');
          if (typeof onSaved === 'function') await onSaved({ ok: true, localOnly: true });
        }
      };

      const renderEditor = () => {
        const prevScrollEl = editorRoot.querySelector('.perm-ed-scroll');
        const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;
        editorRoot.innerHTML = buildMemberEditorHtml({
          draftName,
          draftEmail,
          draftJob,
          draftActive,
          initialStatus,
          hasServerUser: Boolean(serverUser || effectiveSrvId),
          draftRoleKey,
          draftPerms,
          draftPriv,
          advancedOpen,
          searchQuery,
          openGroups,
          summaryOpen,
          saveArmed,
          deleteArmed,
          isSaving,
          canDeleteLocal,
          otherUsers,
          serverStatus: srvStatusState,
          serverUpdatedLabel,
          serverSyncLoading,
          serverDiffWarning,
          saveError,
        });
        const nextScrollEl = editorRoot.querySelector('.perm-ed-scroll');
        if (nextScrollEl && prevScrollTop > 0) nextScrollEl.scrollTop = prevScrollTop;

        editorRoot.querySelector('#up-name')?.addEventListener('input', (e) => {
          userEdited = true;
          draftName = e.target.value;
        });
        editorRoot.querySelector('#up-email')?.addEventListener('input', (e) => {
          userEdited = true;
          draftEmail = e.target.value;
        });
        editorRoot.querySelector('#up-job')?.addEventListener('input', (e) => {
          userEdited = true;
          draftJob = e.target.value;
        });
        editorRoot.querySelector('#up-active-chk')?.addEventListener('change', (e) => {
          userEdited = true;
          draftActive = e.target.checked;
          renderEditor();
        });

        // انتخاب یکی از ۵ کارت شغل
        editorRoot.querySelectorAll('[data-role-card]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            const cardId = btn.dataset.roleCard;
            const nextPreset = cardId === 'manager' ? getManagerPresetSelection() : getPresetSelection(cardId);
            draftRoleKey = nextPreset.roleKey;
            draftPerms = new Set(nextPreset.permissions);
            draftPriv = nextPreset.canViewPrivate;
            saveArmed = false;
            deleteArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        // چرخش سه‌حالته‌ی هر «خانه» (خاکستری -> طلایی -> سبز)
        editorRoot.querySelectorAll('[data-tile-cycle]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            const tile = PERM_GRID_TILES.find((t) => t.id === btn.dataset.tileCycle);
            if (!tile) return;
            const cur = getGridTileState(tile, draftPerms, draftPriv);
            const next = cycleGridTileState(cur);
            const applied = applyGridTileState(tile, next, draftPerms, draftPriv);
            draftPerms = applied.permissions;
            draftPriv = applied.canViewPrivate;
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        // دکمه‌ی «ریز» روی هر خانه -> باز کردن کشوی تنظیم دقیق‌تر روی همان بخش
        editorRoot.querySelectorAll('[data-tile-fine]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const tile = PERM_GRID_TILES.find((t) => t.id === btn.dataset.tileFine);
            if (!tile) return;
            advancedOpen = true;
            if (tile.fineGroupId) openGroups.add(tile.fineGroupId);
            renderEditor();
            editorRoot.querySelector(`[data-grp-details="${tile.fineGroupId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          });
        });

        // انتخاب صریح محدوده تماس‌ها وقتی خانه‌ی CRM روشن است
        editorRoot.querySelectorAll('[data-crm-scope]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            if (btn.dataset.crmScope === 'all') {
              draftPriv = true;
              draftPerms.add('priv.view');
              draftPerms.add('crm.view_all');
            } else {
              draftPerms.delete('crm.view_all');
            }
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        // باز و بسته کردن تنظیم دقیق‌تر
        editorRoot.querySelector('#ua-adv-toggle')?.addEventListener('click', () => {
          advancedOpen = !advancedOpen;
          renderEditor();
        });

        // برگشت به قالب انتخاب‌شده
        editorRoot.querySelector('#ua-reset-preset')?.addEventListener('click', () => {
          userEdited = true;
          const preset = draftRoleKey === 'manager' ? getManagerPresetSelection() : getPresetSelection(draftRoleKey);
          draftPerms = new Set(preset.permissions);
          draftPriv = preset.canViewPrivate;
          saveArmed = false;
          saveError = null;
          renderEditor();
          showToast(`دسترسی‌ها به قالب «${preset.label}» برگشت.`, 'ok');
        });

        // عملیات سرور در منوی «بیشتر ⋮»
        editorRoot.querySelectorAll('[data-ua-srv-act]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const act = btn.dataset.uaSrvAct;
            if (!effectiveSrvId || typeof onServerAction !== 'function') return;
            const res = await onServerAction(effectiveSrvId, act);
            if (res?.ok) {
              if (act === 'disable') {
                srvStatusState = 'disabled';
                draftActive = false;
              } else if (act === 'block') {
                srvStatusState = 'blocked';
                draftActive = false;
              } else if (act === 'enable') {
                srvStatusState = 'active';
                draftActive = true;
              }
              if (act === 'reset-link') close();
              else renderEditor();
            }
          });
        });

        // ابزارهای داخل قدم ۳
        const searchEl = editorRoot.querySelector('#up-search');
        searchEl?.addEventListener('input', (e) => {
          const pos = e.target.selectionStart;
          searchQuery = e.target.value;
          renderEditor();
          const nextSearch = editorRoot.querySelector('#up-search');
          if (nextSearch) {
            nextSearch.focus();
            if (typeof pos === 'number') nextSearch.setSelectionRange(pos, pos);
          }
        });

        editorRoot.querySelector('#up-copy-from')?.addEventListener('change', (e) => {
          const srcId = e.target.value;
          if (!srcId) return;
          const srcUser = otherUsers.find((u) => u.id === srcId);
          if (!srcUser) return;
          userEdited = true;
          draftPriv = Boolean(
            srcUser.canViewPrivate ||
              (Array.isArray(srcUser.sections) && srcUser.sections.includes('priv'))
          );
          draftPerms = getUserEffectivePerms(srcUser);
          draftPerms.delete('*');
          draftRoleKey = detectMatchingPreset(srcUser.roleKey, draftPerms);
          saveArmed = false;
          saveError = null;
          renderEditor();
          showToast(`دسترسی‌های ${srcUser.name} کپی شد.`, 'ok');
        });

        editorRoot.querySelector('#up-priv-switch')?.addEventListener('click', () => {
          userEdited = true;
          draftPriv = !draftPriv;
          const groups = getSimpleGroups();
          if (draftPriv) {
            draftPerms.add('priv.view');
          } else {
            draftPerms.delete('priv.view');
            for (const grp of groups) {
              if (grp.isPrivate) for (const it of grp.items) draftPerms.delete(it.key);
            }
          }
          saveArmed = false;
          saveError = null;
          renderEditor();
        });

        const groups = getSimpleGroups();
        const findGrp = (id) => groups.find((g) => g.id === id);

        editorRoot.querySelectorAll('[data-grp-toggle]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            const grp = findGrp(btn.dataset.grpToggle);
            if (!grp) return;
            const locked = grp.isPrivate && !draftPriv;
            const allOn = !locked && grp.items.every((it) => draftPerms.has(it.key));
            if (allOn) {
              for (const it of grp.items) draftPerms.delete(it.key);
            } else {
              if (grp.isPrivate && !draftPriv) {
                draftPriv = true;
                draftPerms.add('priv.view');
              }
              for (const it of grp.items) draftPerms.add(it.key);
            }
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        editorRoot.querySelectorAll('[data-sec-all]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            const grp = findGrp(btn.dataset.secAll);
            if (!grp) return;
            if (grp.isPrivate && !draftPriv) {
              draftPriv = true;
              draftPerms.add('priv.view');
            }
            for (const it of grp.items) draftPerms.add(it.key);
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        editorRoot.querySelectorAll('[data-sec-none]').forEach((btn) => {
          btn.addEventListener('click', () => {
            userEdited = true;
            const grp = findGrp(btn.dataset.secNone);
            if (!grp) return;
            for (const it of grp.items) draftPerms.delete(it.key);
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        editorRoot.querySelectorAll('[data-item-key]').forEach((cb) => {
          cb.addEventListener('change', () => {
            userEdited = true;
            const grp = findGrp(cb.dataset.itemSec);
            if (grp?.isPrivate && cb.checked && !draftPriv) {
              draftPriv = true;
              draftPerms.add('priv.view');
            }
            if (cb.checked) draftPerms.add(cb.dataset.itemKey);
            else draftPerms.delete(cb.dataset.itemKey);
            saveArmed = false;
            saveError = null;
            renderEditor();
          });
        });

        editorRoot.querySelectorAll('details[data-grp-details]').forEach((det) => {
          det.addEventListener('toggle', () => {
            if (det.open) openGroups.add(det.dataset.grpDetails);
            else openGroups.delete(det.dataset.grpDetails);
          });
        });

        editorRoot.querySelector('#ua-summary-acc')?.addEventListener('toggle', (e) => {
          summaryOpen = e.currentTarget.open;
        });

        // دکمه‌های ثابت پایین
        editorRoot.querySelector('#up-cancel')?.addEventListener('click', () => {
          if (isSaving) return;
          if (saveArmed) {
            saveArmed = false;
            saveError = null;
            renderEditor();
            return;
          }
          close();
        });

        editorRoot.querySelector('#up-delete')?.addEventListener('click', async () => {
          if (isSaving || !matchedLocal) return;
          if (!deleteArmed) {
            deleteArmed = true;
            saveArmed = false;
            renderEditor();
            return;
          }
          ctx.store.update((s) => {
            s.users = (s.users || []).filter((x) => x.id !== matchedLocal.id);
          }, `حذف عضو تیم: ${matchedLocal.name}`);
          try {
            const localRes = await getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users);
            if (localRes && localRes.ok === false) {
              console.warn('saveTeamUsers delete failed:', localRes);
              showToast(localRes.message || 'ذخیره حذف در حافظه محلی انجام نشد.', 'warn');
            }
          } catch (persistErr) {
            console.error('saveTeamUsers delete error:', persistErr);
            showToast(`ذخیره حذف در حافظه محلی با خطا روبه‌رو شد: ${persistErr?.message || 'خطای نامشخص'}`, 'warn');
          }
          close();
          showToast('عضو از فهرست حذف شد.', 'ok');
        });

        editorRoot.querySelector('#up-retry')?.addEventListener('click', () => {
          runSave({ skipConfirm: true });
        });

        editorRoot.querySelector('#up-save')?.addEventListener('click', () => {
          runSave({ skipConfirm: false });
        });
      };

      renderEditor();

      // سرور منبع حقیقت است: هنگام باز کردن ویرایشگر برای همکاری که شناسه سرور دارد، آخرین نسخه را از GET /admin/users/:id بخوان
      const me = sessionStore.getUser();
      if (effectiveSrvId && sessionStore.isAuthenticated() && me?.role === 'admin' && !me?.sid) {
        serverSyncLoading = true;
        renderEditor();
        fetchMemberAccessFromServer(ctx.store, effectiveSrvId, { fetchFn }).then((res) => {
          serverSyncLoading = false;
          if (dialogClosed) return;
          if (res.ok && res.user) {
            const fresh = res.user;
            const ext = extractServerUserPerms(fresh);
            srvStatusState = fresh.status || srvStatusState;
            permsUpdatedAtState = ext.permsUpdatedAt;
            serverUpdatedLabel = ext.permsUpdatedAt
              ? formatServerSavedJalali(ext.permsUpdatedAt)
              : 'ثبت نشده';
            if (!userEdited) {
              const differs = checkLocalDiffFromServer(fresh);
              if (differs) {
                serverDiffWarning = 'دسترسی‌های ثبت‌شده روی سرور با نسخه این دستگاه متفاوت بود؛ نسخه سرور نمایش داده می‌شود.';
              } else {
                serverDiffWarning = '';
              }
              draftName = fresh.name || draftName;
              draftJob = fresh.title ?? draftJob;
              draftEmail = fresh.email || draftEmail;
              draftActive = fresh.status === 'active';
              if (ext.permissions !== null) {
                const srvSet = new Set(ext.permissions.filter((k) => k !== '*'));
                draftPerms = srvSet;
                draftRoleKey = detectMatchingPreset(ext.roleKey, srvSet, fresh.role);
                draftPriv = ext.sections !== null
                  ? ext.sections.includes('priv') || srvSet.has('priv.view')
                  : srvSet.has('priv.view');
              } else {
                const fallbackRole = detectMatchingPreset(ext.roleKey, null, fresh.role);
                const fallbackPreset = fallbackRole === 'manager' ? getManagerPresetSelection() : getPresetSelection(fallbackRole);
                draftRoleKey = fallbackRole;
                draftPerms = new Set(fallbackPreset.permissions);
                draftPriv = fallbackPreset.canViewPrivate;
              }
            }
          } else if (res.message) {
            serverUpdatedLabel = '';
            serverDiffWarning = `خواندن آخرین نسخه از سرور انجام نشد: ${res.message}`;
          }
          renderEditor();
        });
      }
    },
  });
  return true;
}

/* ============================================================================
 * نمای اصلی صفحه «حساب و دسترسی‌ها»
 * ============================================================================ */

export const ROLE_ACCESS_MATRIX = Object.freeze([
  {
    area: 'امروز (داشبورد)',
    admin: 'کامل',
    accountant: 'خلاصه و گزارش‌ها',
    operator: 'کامل (بدون مالی)',
    viewer: 'فقط مشاهده',
  },
  {
    area: 'سفارش‌ها',
    admin: 'مشاهده، ثبت، ویرایش، بایگانی',
    accountant: 'فقط مشاهده و خروجی',
    operator: 'مشاهده، ثبت، ویرایش، پیام',
    viewer: 'فقط مشاهده',
  },
  {
    area: 'صف ارسال و پست',
    admin: 'کامل (چاپ، بارکد، رسید)',
    accountant: 'مخفی',
    operator: 'کامل (چاپ، بارکد، رسید)',
    viewer: 'فقط مشاهده پست',
  },
  {
    area: 'مشتری‌ها و ارتباط با مشتری',
    admin: 'کامل (پروفایل، تماس، پیام، چت)',
    accountant: 'فقط مشاهده مشتری‌ها',
    operator: 'کامل (پروفایل، تماس، پیام، چت)',
    viewer: 'مخفی',
  },
  {
    area: 'گزارش‌ها و آمار',
    admin: 'مشاهده کامل',
    accountant: 'مشاهده کامل',
    operator: 'مشاهده آمار فروش',
    viewer: 'فقط مشاهده',
  },
  {
    area: 'حسابداری و کمیسیون',
    admin: 'کامل + بازگشایی دوره',
    accountant: 'کامل (بدون بازگشایی قفل)',
    operator: 'مخفی (مسدود در سرور)',
    viewer: 'مخفی (مسدود در سرور)',
  },
  {
    area: 'پشتیبان و سرور',
    admin: 'کامل (سرور، بک‌آپ، Supabase، ریست)',
    accountant: 'همگام‌سازی و پشتیبان مالی',
    operator: 'مخفی (مسدود در سرور)',
    viewer: 'مخفی (مسدود در سرور)',
  },
  {
    area: 'تیم، اعضا و تنظیمات',
    admin: 'کامل (نقش‌ها، قالب‌ها، فهرست‌ها)',
    accountant: 'مخفی',
    operator: 'مخفی',
    viewer: 'مخفی',
  },
  {
    area: 'ویجت شناور من',
    admin: 'همه میانبرها',
    accountant: 'میانبرهای مالی و گزارش',
    operator: 'میانبرهای فروش و مشتری',
    viewer: 'فقط میانبرهای مشاهده',
  },
]);

export async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const isAuthed = sessionStore.isAuthenticated();
  const sessUser = isAuthed ? sessionStore.getUser() : null;
  const isOwnerOnline = Boolean(state.settings?.backendMode === 'rest' && isAuthed && sessUser?.role === 'admin' && !sessUser?.sid);
  const isAdmin = role?.role === 'admin' || Boolean(role?.isAdmin) || can(role, 'admin.roles');
  if (role && !isAdmin) {
    const savedTheme = readSavedThemePrefs();
    const curPresetId = state.settings?.themePreset || savedTheme.preset || 'burgundy';
    const curPresetLabel =
      curPresetId === 'custom'
        ? 'رنگ دلخواه'
        : THEME_PRESETS[curPresetId]?.label || 'زرشکی امپراطور';
    const displayOpName = isAuthed
      ? (sessionStore.getUser()?.name || state.settings.operatorName || 'همکار')
      : (state.settings.operatorName || 'همکار');

    const roleDisp = buildActiveRoleDisplayInfo(role, sessUser);

    root.innerHTML = `
      <div class="tools-page-shell">
        ${renderUnifiedSettingsHeaderHtml({ activeRoute: 'tools', activeGroup: 'appearance', role, sessionUser: sessUser })}
        <div class="tools-submenu-scroll">
          <div class="tools-stack">
            <details class="tool-acc" data-tool-card="appearance" open>
              <summary class="tool-acc-head">
                <span class="tool-acc-title">
                  <span class="tool-acc-icon" aria-hidden="true">🎨</span>
                  <span>ظاهر</span>
                  <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
                </span>
                <span class="tool-acc-end">
                  <span class="tool-status">${esc(curPresetLabel)}</span>
                  <span class="tool-acc-chev" aria-hidden="true">▾</span>
                </span>
              </summary>
              <div class="tool-acc-body" id="tools-appearance-body">
                ${buildAppearanceMarkup(state.settings, { includeWidget: true, dialEnabled: state.settings?.dial?.enabled !== false, openSection: pendingAppearanceSection })}
              </div>
            </details>

            <details class="tool-acc" data-tool-card="role" open>
              <summary class="tool-acc-head">
                <span class="tool-acc-title">
                  <span class="tool-acc-icon" aria-hidden="true">👤</span>
                  <span>نام و نقش شما</span>
                  <span class="settings-scope-badge is-personal">فقط‌خواندنی</span>
                </span>
                <span class="tool-acc-end">
                  <span class="tool-status">${esc(displayOpName)} · ${esc(role.label || 'همکار')}</span>
                  <span class="tool-acc-chev" aria-hidden="true">▾</span>
                </span>
              </summary>
              <div class="tool-acc-body">
                <div class="field">
                  <label for="op-name-in">نام شما</label>
                  <input class="input" id="op-name-in" value="${esc(displayOpName)}" readonly aria-readonly="true" />
                </div>
                <div class="field">
                  <label for="role-readonly-in">نقش فعال حساب شما</label>
                  <input class="input" id="role-readonly-in" value="${esc(roleDisp.activeLabel)}" readonly aria-readonly="true" />
                </div>
                ${roleDisp.roleMismatch ? `<div class="notice notice-warn small mt-1" role="alert">⚠️ ${esc(roleDisp.warningText)}</div>` : ''}
                <p class="small muted">تنظیمات مدیریتی فروشگاه و همگام‌سازی خودکار توسط مدیر مدیریت می‌شود.</p>
              </div>
            </details>
          </div>
        </div>
      </div>
    `;
    bindUnifiedSettingsHeaderEvents(root, ctx, 'tools');
    bindAppearanceControls({
      container: root.querySelector('#tools-appearance-body'),
      ctx,
    });
    return;
  }
  const alerts = state.settings.alerts || { enabled: true, sound: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();

  const activeRoleLabel = ROLE_PRESETS[normalizeRoleKey(state.settings.activeRoleKey)]?.label || role.label || 'مدیر کل';
  const usersList = state.users || [];

  const isOpen = (key) => openToolCards.has(key);

  const secHead = (icon, title) => `
    <div class="tools-sec-head">
      <span class="old-cat-gem" aria-hidden="true">◆</span>
      <span aria-hidden="true">${icon}</span>
      <span>${esc(title)}</span>
      <span class="old-cat-line" aria-hidden="true"></span>
    </div>
  `;

  const groupEmptyPromptHtml = `
    <section class="panel tools-empty-prompt" data-tools-empty="1">
      <div class="tools-empty-gear" aria-hidden="true">⚙️</div>
      <strong>لطفاً یک منوی اصلی را انتخاب کنید</strong>
      <p class="small muted">برای مشاهده تنظیمات بیشتر، از بالا یکی از بخش‌ها را انتخاب نمایید.</p>
    </section>
  `;

  const activeCardKey = Array.from(openToolCards)[0] || '';
  const showGrp = (g) => activeToolsGroup === g;

  root.innerHTML = `
    <div class="tools-page-shell">
      ${renderUnifiedSettingsHeaderHtml({
        activeRoute: 'tools',
        activeCard: activeCardKey,
        activeGroup: activeToolsGroup,
        role,
        sessionUser: sessUser,
      })}

      <div class="tools-submenu-scroll">
        ${!activeToolsGroup ? groupEmptyPromptHtml : ''}
        <div class="tools-stack" ${!activeToolsGroup ? 'hidden' : ''}>
          ${showGrp('admin') ? `<section class="tool-acc tm-page-card" data-tool-card="perms">
            <div class="tm-card-head">
              <div class="tm-card-title-row">
                <span aria-hidden="true">👥</span>
                <h3 class="tm-card-title">مدیریت اعضا و حساب‌ها</h3>
                <button type="button" class="tm-help-btn" id="tm-help-btn" aria-label="راهنمای نقش‌ها و دسترسی‌ها">❓</button>
              </div>
            </div>
            <div class="tool-acc-body">
              <div id="tools-server-users-slot"></div>
            </div>
          </section>` : ''}

          ${showGrp('audit') && (isOwnerOnline || (state.settings?.backendMode !== 'rest' && isAdmin)) ? `<section class="tool-acc tm-audit-acc" data-tool-card="audit">
            <div class="tm-card-head">
              <div class="tm-card-title-row">
                <span aria-hidden="true">📜</span>
                <h3 class="tm-card-title">گزارش فعالیت‌ها</h3>
                <span class="settings-scope-badge is-personal">فقط مالک</span>
              </div>
              <button type="button" class="btn btn-sm" data-tools-back-admin="1">← مدیریت اعضا</button>
            </div>
            <div class="tool-acc-body">
              <div class="small muted mb-2">${faNumber(state.auditLog.length)} ثبت محلی</div>
              <div class="table-wrap scroll-y-md">
                <table class="data-table">
                  <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th></tr></thead>
                  <tbody>
                    ${state.auditLog
                      .slice(0, 30)
                      .map((entry) => {
                        const dt = new Date(entry.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
                        return `<tr>
                          <td class="small muted">${esc(dt)}</td>
                          <td class="small"><strong>${esc(entry.actor)}</strong></td>
                          <td class="small">${esc(entry.action)}</td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
              <div id="tools-server-audit-slot"></div>
            </div>
          </section>` : ''}

          ${showGrp('supervisor') && isOwnerOnline ? `<section class="tool-acc" data-tool-card="ai-supervisor">
            <div class="tm-card-head">
              <div class="tm-card-title-row">
                <span aria-hidden="true">🛡️</span>
                <h3 class="tm-card-title">ناظر هوشمند</h3>
                <span class="badge-dot" id="ai-sup-entry-badge" hidden>0</span>
                <span class="settings-scope-badge is-personal">فقط مالک</span>
              </div>
              <button type="button" class="btn btn-sm" data-tools-go-grp="server-monitor">⚙️ سرور و نظارت</button>
            </div>
            <div class="tool-acc-body">
              <div id="tools-ai-supervisor-slot"></div>
            </div>
          </section>` : ''}

          ${showGrp('server-monitor') && isOwnerOnline ? `<section class="tool-acc" data-tool-card="server-monitor">
            <div class="tm-card-head">
              <div class="tm-card-title-row">
                <span aria-hidden="true">🛰️</span>
                <h3 class="tm-card-title">سرور و نظارت</h3>
                <span class="settings-scope-badge is-personal">فقط مالک</span>
              </div>
              <button type="button" class="btn btn-sm" data-tools-go-grp="supervisor">🛡️ ناظر هوشمند</button>
            </div>
            <div class="tool-acc-body">
              <p class="small muted mb-2">تنظیمات رله Gemini، مدل، کلیدها، ربات مالک بله، مدیران مورد اعتماد، آستانه‌ها و سطح اطلاعات ارسالی به AI در یک جا.</p>
              <div id="tools-server-monitor-slot"></div>
            </div>
          </section>` : ''}

          ${showGrp('shop-bot') && isAdmin ? `<section class="tool-acc" data-tool-card="shop-bot">
            <div class="tm-card-head">
              <div class="tm-card-title-row">
                <span aria-hidden="true">🤖</span>
                <h3 class="tm-card-title">پنل ربات فروشگاه</h3>
                <span class="settings-scope-badge is-team">به‌زودی</span>
              </div>
            </div>
            <div class="tool-acc-body">
              <p class="small muted">مدیریت محصولات و سفارش‌های ربات فروشگاه در مرحله‌ی بعدی و به‌صورت کاملاً جدا از ربات مالک و سرور ربات فروشگاه اضافه می‌شود.</p>
            </div>
          </section>` : ''}

      ${showGrp('appearance') ? secHead('🎨', 'ظاهر') : ''}

      <!-- ظاهر یکپارچه: رنگ تم، انیمیشن، نوشته‌ها و ویجت شناور -->
      ${showGrp('appearance') ? (() => {
        const savedTheme = readSavedThemePrefs();
        const curPresetId = state.settings?.themePreset || savedTheme.preset || 'burgundy';
        const curPresetLabel =
          curPresetId === 'custom'
            ? 'رنگ دلخواه'
            : THEME_PRESETS[curPresetId]?.label || 'زرشکی امپراطور';
        return `
      <details class="tool-acc" data-tool-card="appearance" open>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🎨</span>
            <span>ظاهر</span>
            <span class="settings-scope-badge is-personal">فقط برای حساب شما</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${esc(curPresetLabel)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body" id="tools-appearance-body">
          ${buildAppearanceMarkup(state.settings, { includeWidget: true, dialEnabled: dial.enabled !== false, openSection: pendingAppearanceSection })}
        </div>
      </details>`;
      })() : ''}

      ${showGrp('shop') ? secHead('🏪', 'تنظیمات فروشگاه') : ''}

      <!-- ۸. قالب‌های پیام آماده -->
      ${showGrp('shop') ? `<details class="tool-acc" data-tool-card="templates" ${isOpen('templates') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📝</span>
            <span>قالب‌های پیام آماده</span>
            <span class="settings-scope-badge is-team">برای همه‌ی تیم</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.templates.length)} قالب</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          ${
            isAdmin
              ? `<div class="toolbar justify-end">
                   <button type="button" class="btn btn-primary btn-sm" id="tpl-add-btn">＋ قالب جدید</button>
                 </div>`
              : ''
          }
          <div class="stack">
            ${state.templates
              .map(
                (t) => `
              <div class="order-card">
                <div class="order-card-top">
                  <strong>${esc(t.title)}</strong>
                  ${
                    isAdmin
                      ? `<div class="toolbar">
                           <button type="button" class="btn btn-sm" data-tpl-edit="${esc(t.id)}">ویرایش</button>
                           <button type="button" class="btn btn-sm btn-danger" data-tpl-del="${esc(t.id)}">حذف</button>
                         </div>`
                      : ''
                  }
                </div>
                <p class="small muted">${esc(t.body)}</p>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </details>` : ''}

      <!-- ۹. فهرست‌های پایه -->
      ${showGrp('shop') ? `<details class="tool-acc" data-tool-card="lists" ${isOpen('lists') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📋</span>
            <span>فهرست‌های پایه فروشگاه</span>
            <span class="settings-scope-badge is-team">برای همه‌ی تیم</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.lists.sellers.length)} فروشنده · ${faNumber(state.lists.colors.length)} رنگ</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="field">
            <label for="list-sellers">فروشندگان (با ویرگول جدا کنید)</label>
            <input class="input" id="list-sellers" value="${esc(state.lists.sellers.join('، '))}" ${isAdmin ? '' : 'disabled'} />
          </div>
          <div class="field">
            <label for="list-suppliers">تأمین‌کنندگان (با ویرگول جدا کنید — حذف نام یعنی غیرفعال‌سازی، بدون حذف سوابق)</label>
            <input class="input" id="list-suppliers" value="${esc((() => {
              const sd = seedSupplierDirectory({
                currentDirectory: state.lists?.supplierDirectory || [],
                accSuppliers: (() => { try { return accRepo.getData()?.suppliers || []; } catch { return []; } })(),
                listsSuppliers: state.lists?.suppliers || [],
                orders: state.orders || [],
              });
              return sd.legacySuppliers.join('، ');
            })())}" ${isAdmin ? '' : 'disabled'} />
          </div>
          <div class="field">
            <label>تأمین‌کنندگان مجاز برای تطبیق هوشمند رسید پستی (مستقل از فهرست رسید — فقط مدیر)</label>
            <div class="toolbar gap-sm" id="list-match-sups-wrap">
              ${(() => {
                const sd = seedSupplierDirectory({
                  currentDirectory: state.lists?.supplierDirectory || [],
                  accSuppliers: (() => { try { return accRepo.getData()?.suppliers || []; } catch { return []; } })(),
                  listsSuppliers: state.lists?.suppliers || [],
                  orders: state.orders || [],
                });
                const curMatch = Array.isArray(state.lists?.matchEligibleSuppliers) && state.lists.matchEligibleSuppliers.length
                  ? state.lists.matchEligibleSuppliers
                  : eligibleSuppliers;
                const curKeys = new Set(curMatch.map(normalizeSupplierKey));
                const optNames = [];
                const seen = new Set();
                for (const d of sd.directory) {
                  if (!d || d.active === false) continue;
                  const k = normalizeSupplierKey(d.name);
                  if (!k || seen.has(k)) continue;
                  seen.add(k);
                  optNames.push(d.name);
                }
                for (const m of curMatch) {
                  const k = normalizeSupplierKey(m);
                  if (!k || seen.has(k)) continue;
                  seen.add(k);
                  optNames.push(m);
                }
                return optNames.map((nm) => `<label class="db-check-row small"><input type="checkbox" data-match-sup-chk="${esc(nm)}" ${curKeys.has(normalizeSupplierKey(nm)) ? 'checked' : ''} ${isAdmin ? '' : 'disabled'} /><span>${esc(nm)}</span></label>`).join('') || '<span class="small muted">تأمین‌کننده‌ای ثبت نشده است.</span>';
              })()}
            </div>
          </div>
          <div class="field">
            <label for="list-colors">رنگ‌های چرم (با ویرگول جدا کنید)</label>
            <input class="input" id="list-colors" value="${esc(state.lists.colors.join('، '))}" ${isAdmin ? '' : 'disabled'} />
          </div>
          ${isAdmin ? '<button type="button" class="btn btn-primary btn-lg-eq" id="save-lists-btn">ذخیره</button>' : ''}
        </div>
      </details>` : ''}

      ${showGrp('messages') ? secHead('🔔', 'پیام‌ها، هشدارها و اعلان‌ها') : ''}

      <!-- ۱۰. هشدارها و دکمه سریع -->
      ${showGrp('messages') ? `<details class="tool-acc" data-tool-card="alerts" ${isOpen('alerts') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔔</span>
            <span>هشدارها و دکمه سریع</span>
            <span class="settings-scope-badge is-team">برای همه‌ی تیم</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${alerts.enabled ? 'ok' : ''}">
              <span class="tool-dot" aria-hidden="true"></span>
              ${alerts.enabled ? 'فعال' : 'خاموش'}
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="tool-toggle-grid">
            <label class="tool-toggle"><span>نوار هشدارهای فوری</span><input type="checkbox" id="al-enabled" ${alerts.enabled ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>صدای اعلان جدید</span><input type="checkbox" id="al-sound" ${alerts.sound ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار ارسال‌نشده‌ها</span><input type="checkbox" id="al-unshipped" ${alerts.showUnshipped ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار تماس بی‌پاسخ</span><input type="checkbox" id="al-missed" ${alerts.showMissed ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>هشدار تولد مشتریان</span><input type="checkbox" id="al-bday" ${alerts.showBirthdays ? 'checked' : ''} /></label>
            <label class="tool-toggle"><span>دکمه شناور سریع (＋)</span><input type="checkbox" id="dial-enabled" ${dial.enabled !== false ? 'checked' : ''} /></label>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="dial-side">محل دکمه شناور</label>
              <select class="select" id="dial-side">
                <option value="left" ${dial.side !== 'right' ? 'selected' : ''}>پایین سمت چپ</option>
                <option value="right" ${dial.side === 'right' ? 'selected' : ''}>پایین سمت راست</option>
              </select>
            </div>
            <div class="field">
              <label for="lapsed-days-in">فاصله روز «خریدار قدیمی»</label>
              <input type="text" inputmode="numeric" data-numeric="int" class="input ltr" id="lapsed-days-in" data-min="7" data-max="730" value="${esc(state.settings.lapsedBuyerDays || 60)}" />
            </div>
          </div>
          <div class="tool-btn-grid-2">
            ${isAdmin ? '<button type="button" class="btn btn-primary btn-lg-eq" id="save-ux-btn">ذخیره</button>' : ''}
            <button type="button" class="btn btn-gold btn-lg-eq" id="open-widget-settings-btn">✨ تنظیمات ویجت من</button>
          </div>
        </div>
      </details>` : ''}

      ${showGrp('connections') ? secHead('🔗', 'ارتباطات، ارسال و تلفنچی') : ''}

      <!-- ۱۱. اتصالات، شرکت‌های ارسال و تلفنچی -->
      ${showGrp('connections') ? (() => {
        const carriersAll = getCarriersList(state.settings?.carriers);
        const enabledCnt = carriersAll.filter((c) => c.enabled !== false).length;
        return `
      <details class="tool-acc" data-tool-card="carriers" ${isOpen('carriers') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔗</span>
            <span>اتصالات، شرکت‌های ارسال و تلفنچی</span>
            <span class="settings-scope-badge is-team">برای همه‌ی تیم</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(enabledCnt)} شرکت فعال</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          ${
            isAdmin
              ? `<div class="order-card mb-2">
                   <div class="order-card-top">
                     <div>
                       <strong>📞 اتصال تلفنچی و مرکز تماس</strong>
                       <div class="small muted">تنظیم توکن وب‌سرویس تلفنچی، خطوط و نگاشت اپراتورها (فقط مدیر)</div>
                     </div>
                     <button type="button" class="btn btn-gold btn-sm" id="tools-telefonchy-btn">تنظیمات تلفنچی ←</button>
                   </div>
                 </div>
                 ${isOwnerOnline ? `<div class="order-card mb-2">
                   <div class="order-card-top">
                     <div>
                       <strong>🛰️ سرور و نظارت (ربات مالک و رله Gemini)</strong>
                       <div class="small muted">توکن ربات مالک، شناسه‌ها، کلید، آدرس رله، مدل، آستانه‌ها و سطح اطلاعات AI (فقط مالک)</div>
                     </div>
                     <button type="button" class="btn btn-gold btn-sm" id="tools-go-server-monitor">سرور و نظارت ←</button>
                   </div>
                 </div>` : ''}
                 <div class="order-card mb-2">
                   <div class="order-card-top">
                     <div>
                       <strong>🤖 پنل ربات فروشگاه</strong>
                       <div class="small muted">محصولات و سفارش‌های ربات فروشگاه — جدا از ناظر (به‌زودی)</div>
                     </div>
                     <button type="button" class="btn btn-sm" id="tools-go-shop-bot">مشاهده ←</button>
                   </div>
                 </div>`
              : ''
          }
          ${(() => {
            const android = typeof window !== 'undefined' ? window.EmperorAndroid : null;
            if (!android || typeof android.startCallMonitor !== 'function') return '';
            let permStatus = null;
            if (typeof android.permissionStatus === 'function') {
              try {
                const raw = android.permissionStatus();
                permStatus = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
              } catch {
                permStatus = null;
              }
            }
            const enabled = Boolean(
              permStatus?.monitor ?? (android.isCallMonitorEnabled?.() || android.isCallMonitorRunning?.())
            );
            const hasNotifPerm = Boolean(permStatus?.notifications);
            const hasOverlay = Boolean(permStatus?.overlay ?? android.canDrawOverlays?.());
            const portSipOn = Boolean(android.isPortSipFallbackEnabled?.());
            const hasNotifAccess = Boolean(android.hasNotificationListenerPermission?.());
            const ignoringBattery = Boolean(
              permStatus?.battery ?? android.isIgnoringBatteryOptimizations?.()
            );
            const lastErr = String(android.getCallMonitorError?.() || '').trim();
            const statusItems = [
              { label: 'اعلان‌ها', ok: hasNotifPerm },
              { label: 'نمایش روی برنامه‌ها', ok: hasOverlay },
              { label: 'باتری (بدون محدودیت)', ok: ignoringBattery },
              { label: 'پایش تماس زنده', ok: enabled },
            ];
            return `
              <div class="order-card mb-2 live-android-card" id="android-live-card">
                <div class="order-card-top">
                  <div>
                    <strong>🫧 حباب شناور تماس زنده (اندروید)</strong>
                    <div class="small muted">نمایش شناور نام، سوابق و ثبت سریع گزارش هنگام تماس ورودی</div>
                  </div>
                  <label class="tool-toggle">
                    <span>پایش تماس زنده</span>
                    <input type="checkbox" id="android-live-toggle" ${enabled ? 'checked' : ''} />
                  </label>
                </div>
                <div class="live-android-checklist" id="android-perm-checklist">
                  ${statusItems
                    .map(
                      (item) => `
                        <div class="live-android-check-item ${item.ok ? 'is-ok' : ''}">
                          <span aria-hidden="true">${item.ok ? '✅' : '⬜'}</span>
                          <span>${esc(item.label)}</span>
                        </div>
                      `
                    )
                    .join('')}
                </div>
                <div class="live-android-row">
                  <button type="button" class="btn btn-gold btn-sm live-android-btn" id="android-wizard-restart-btn">راه‌اندازی دوباره</button>
                  ${
                    !hasOverlay
                      ? `<button type="button" class="btn btn-sm live-android-btn" id="android-overlay-btn">مجوز نمایش روی برنامه‌ها</button>`
                      : ''
                  }
                </div>
                ${
                  lastErr
                    ? `<div class="live-android-warn">${esc(lastErr)}</div>`
                    : ''
                }
                <div class="live-android-sep"></div>
                <div class="order-card-top">
                  <div>
                    <strong>📲 پشتیبان اعلان PortSIP UC (اختیاری)</strong>
                    <div class="small muted">پیش‌فرض خاموش. فقط وقتی اعلان از PortSIP بیاید شماره موقتاً در حافظه خوانده می‌شود؛ هیچ متن اعلانی ذخیره یا لاگ نمی‌شود.</div>
                  </div>
                  <label class="tool-toggle">
                    <span>فعال</span>
                    <input type="checkbox" id="android-portsip-toggle" ${portSipOn ? 'checked' : ''} />
                  </label>
                </div>
                ${
                  portSipOn && !hasNotifAccess
                    ? `<div class="live-android-row">
                         <span class="small muted">برای خواندن اعلان PortSIP، دسترسی اعلان‌ها را فعال کنید.</span>
                         <button type="button" class="btn btn-sm live-android-btn" id="android-notif-listener-btn">تنظیم دسترسی اعلان‌ها</button>
                       </div>`
                    : ''
                }
                <details class="live-android-guide">
                  <summary>راهنمای بهینه‌سازی باتری و اجرای پس‌زمینه</summary>
                  <p class="small muted">برای جلوگیری از بسته‌شدن پایش تماس در پس‌زمینه، برنامه را در بخش «بهینه‌سازی باتری» بدون محدودیت قرار دهید و در گوشی‌های شیائومی/هوآوی/سامسونگ گزینه «شروع خودکار (Autostart)» را فعال کنید.</p>
                  <div class="live-android-row">
                    <span class="small muted">${ignoringBattery ? '✔ برنامه از محدودیت باتری مستثنی است.' : 'در صورت قطع شدن پایش در پس‌زمینه، محدودیت باتری را خاموش کنید.'}</span>
                    <button type="button" class="btn btn-sm live-android-btn" id="android-battery-btn">تنظیمات باتری</button>
                  </div>
                </details>
              </div>`;
          })()}
          <p class="small muted">
            لینک رهگیری مستقیم هر شرکت ارسال را مدیریت کنید. برای شرکت‌هایی که لینک مستقیم با کد ندارند، هنگام باز کردن صفحه رهگیری کد به‌صورت خودکار کپی می‌شود.
          </p>
          <div class="stack gap-xs" id="carrier-list-box">
            ${carriersAll
              .map(
                (c) => `
              <div class="carrier-row-item">
                <div class="stack gap-xs">
                  <strong>${esc(c.icon || '🚚')} ${esc(c.label)} <span class="small muted">(${esc(c.shortLabel || c.id)})</span></strong>
                  <div class="small muted ltr">${c.trackUrlTemplate ? esc(c.trackUrlTemplate) : 'فقط کپی کد رهگیری (بدون لینک)'}</div>
                </div>
                <div class="toolbar gap-xs">
                  <label class="tool-toggle">
                    <span>فعال</span>
                    <input type="checkbox" data-carrier-toggle="${esc(c.id)}" ${c.enabled !== false ? 'checked' : ''} ${isAdmin ? '' : 'disabled'} />
                  </label>
                  ${
                    isAdmin && !isBuiltInCarrierId(c.id)
                      ? `<button type="button" class="btn btn-sm btn-danger" data-carrier-del="${esc(c.id)}">حذف</button>`
                      : ''
                  }
                </div>
              </div>`
              )
              .join('')}
          </div>
          ${
            isAdmin
              ? `<form id="carrier-add-form" class="panel pad-sm stack gap-xs mt-2">
                  <strong class="small">＋ افزودن شرکت ارسال جدید</strong>
                  <div class="form-grid-2">
                    <div class="field">
                      <label for="car-label">نام شرکت *</label>
                      <input class="input" id="car-label" required placeholder="مثلاً باکس‌پست" />
                    </div>
                    <div class="field">
                      <label for="car-icon">آیکون (اختیاری)</label>
                      <input class="input" id="car-icon" maxlength="6" placeholder="🚚" value="🚚" />
                    </div>
                  </div>
                  <div class="field">
                    <label for="car-tpl">الگوی لینک رهگیری (حتماً با https://؛ از {code} استفاده کنید)</label>
                    <input class="input ltr" id="car-tpl" placeholder="https://example.ir/track?code={code}" />
                  </div>
                  <div class="field">
                    <label for="car-hint">راهنمای فرمت کد (اختیاری)</label>
                    <input class="input" id="car-hint" placeholder="مثلاً کد ۱۰ رقمی عددی" />
                  </div>
                  <div class="toolbar justify-between">
                    <button type="button" class="btn btn-sm" id="carrier-reset-btn">↺ بازگردانی پیش‌فرض</button>
                    <button type="submit" class="btn btn-primary btn-sm">＋ افزودن شرکت</button>
                  </div>
                </form>`
              : ''
          }
        </div>
      </details>`;
      })() : ''}

      ${showGrp('system') ? `
        ${secHead('💾', 'سیستم، پشتیبان و داده')}
        <button type="button" class="tool-acc tools-nav-card" id="tools-go-data-backup">
          <span class="tool-acc-head">
            <span class="tool-acc-title">
              <span class="tool-acc-icon" aria-hidden="true">💾</span>
              <span>پشتیبان و سرور</span>
            </span>
            <span class="tool-acc-end">
              <span class="tool-status">باز کردن</span>
              <span class="tool-acc-chev" aria-hidden="true">←</span>
            </span>
          </span>
        </button>
        <button type="button" class="tool-acc tools-nav-card" id="tools-go-data-migration">
          <span class="tool-acc-head">
            <span class="tool-acc-title">
              <span class="tool-acc-icon" aria-hidden="true">📥</span>
              <span>ورود / خروج داده</span>
            </span>
            <span class="tool-acc-end">
              <span class="tool-status">باز کردن</span>
              <span class="tool-acc-chev" aria-hidden="true">←</span>
            </span>
          </span>
        </button>
        <button type="button" class="tool-acc tools-nav-card" id="tools-go-data-advanced">
          <span class="tool-acc-head">
            <span class="tool-acc-title">
              <span class="tool-acc-icon" aria-hidden="true">⚙️</span>
              <span>پیشرفته</span>
            </span>
            <span class="tool-acc-end">
              <span class="tool-status">فقط مدیر</span>
              <span class="tool-acc-chev" aria-hidden="true">←</span>
            </span>
          </span>
        </button>
      ` : ''}
        </div>
      </div>
    </div>
  `;

  // جابه‌جایی سریع به صفحه «پشتیبان و سرور» و نوار یکپارچه تنظیمات
  bindUnifiedSettingsHeaderEvents(
    root,
    ctx,
    'tools',
    (card) => {
      openToolCards.add(card);
    },
    (groupId) => {
      activeToolsGroup = groupId;
      openToolCards.clear();
      renderToolsView(root, ctx);
    }
  );
  root.querySelector('#tools-nav-data')?.addEventListener('click', () => ctx.navigate('data'));
  root.querySelector('#tools-go-data-backup')?.addEventListener('click', () => ctx.actions.openDataBackupSection('status'));
  root.querySelector('#tools-go-data-migration')?.addEventListener('click', () => ctx.actions.openDataBackupSection('migration'));
  root.querySelector('#tools-go-data-advanced')?.addEventListener('click', () => ctx.actions.openDataBackupSection('advanced'));
  root.querySelector('#tools-telefonchy-btn')?.addEventListener('click', () => ctx.actions.openTelefonchySettings?.());
  root.querySelector('#tools-go-server-monitor')?.addEventListener('click', () => {
    activeToolsGroup = 'server-monitor';
    openToolCards.clear();
    renderToolsView(root, ctx);
  });
  root.querySelector('#tools-go-shop-bot')?.addEventListener('click', () => {
    activeToolsGroup = 'shop-bot';
    openToolCards.clear();
    renderToolsView(root, ctx);
  });
  root.querySelectorAll('[data-tools-back-admin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeToolsGroup = 'admin';
      openToolCards.clear();
      renderToolsView(root, ctx);
    });
  });
  root.querySelectorAll('[data-tools-go-grp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeToolsGroup = btn.dataset.toolsGoGrp || 'admin';
      openToolCards.clear();
      renderToolsView(root, ctx);
    });
  });

  // حفظ وضعیت باز/بسته کارت‌ها حین کار کاربر
  root.querySelectorAll('details[data-tool-card]').forEach((det) => {
    det.addEventListener('toggle', () => {
      if (det.open) openToolCards.add(det.dataset.toolCard);
      else openToolCards.delete(det.dataset.toolCard);
    });
  });
  if (pendingScrollCard) {
    const targetCard = root.querySelector(`details[data-tool-card="${pendingScrollCard}"]`);
    pendingScrollCard = '';
    if (targetCard) {
      targetCard.open = true;
      requestAnimationFrame(() => targetCard.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }

  // ظاهر، رنگ‌بندی کل برنامه و انیمیشن سه‌بعدی
  bindAppearanceControls({
    container: root.querySelector('#tools-appearance-body'),
    ctx,
  });

  // فهرست یکپارچه تیم و گزارش فعالیت‌ها (بارگذاری تنبل — مشترک برای حالت آنلاین و محلی)
  const srvUsersSlot = root.querySelector('#tools-server-users-slot');
  const srvAuditSlot = root.querySelector('#tools-server-audit-slot');
  if (srvUsersSlot || srvAuditSlot) {
    import('./serverUsersPanel.js')
      .then((m) => {
        root.querySelector('#tm-help-btn')?.addEventListener('click', () => m.openTeamHelpDialog?.());
        if (srvUsersSlot) {
          m.mountServerUsersSection({
            container: srvUsersSlot,
            ctx,
            openAccessEditor: (targetUser, opts) =>
              openMemberAccessEditor(ctx, targetUser, { ...(opts || {}) }),
          });
        }
        if (srvAuditSlot && isAuthed) m.mountServerAuditSection({ container: srvAuditSlot, ctx });
      })
      .catch(() => {});
  }

  const aiSupSlot = root.querySelector('#tools-ai-supervisor-slot');
  if (aiSupSlot && isOwnerOnline) {
    import('./aiSupervisorPanel.js')
      .then((m) => m.mountAiSupervisorSection({ container: aiSupSlot, ctx }))
      .catch(() => {});
  }

  const srvMonSlot = root.querySelector('#tools-server-monitor-slot');
  if (srvMonSlot && isOwnerOnline) {
    import('./aiSupervisorPanel.js')
      .then((m) => m.mountAiSupervisorSection({ container: srvMonSlot, ctx, initialTab: 'settings', settingsOnly: true }))
      .catch(() => {});
  }

  // هشدارها و دکمه سریع
  root.querySelector('#save-ux-btn')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.settings.alerts = {
        enabled: root.querySelector('#al-enabled').checked,
        sound: root.querySelector('#al-sound').checked,
        showUnshipped: root.querySelector('#al-unshipped').checked,
        showMissed: root.querySelector('#al-missed').checked,
        showBirthdays: root.querySelector('#al-bday').checked,
      };
      s.settings.dial = {
        enabled: root.querySelector('#dial-enabled').checked,
        side: root.querySelector('#dial-side').value === 'right' ? 'right' : 'left',
      };
      const lapsedParsed = parseNumericInput(root.querySelector('#lapsed-days-in'), { fallback: 60, allowDecimal: false, allowNegative: false });
      const lapsedVal = Math.max(7, Math.min(730, Math.round(Number.isFinite(lapsedParsed) ? lapsedParsed : 60)));
      s.settings.lapsedBuyerDays = lapsedVal;
    }, 'به‌روزرسانی تنظیمات هشدار و دکمه سریع');
    ctx.actions.applyShellPreferences?.();
    showToast('تنظیمات ذخیره شد.', 'ok');
  });

  // قالب‌های پیام آماده
  const openTemplateEditor = (existing = null) => {
    openDialog({
      title: existing ? 'ویرایش قالب پیام' : 'افزودن قالب پیام جدید',
      html: `
        <form id="tpl-form" class="view-container gap-sm">
          <div class="field"><label for="tf-title">عنوان قالب *</label><input class="input" id="tf-title" required value="${esc(existing?.title || '')}" /></div>
          <div class="field">
            <label for="tf-body">متن پیام (متغیرها: {name} {code} {product} {barcode} {amount} {city}) *</label>
            <textarea class="textarea" id="tf-body" rows="5" required>${esc(existing?.body || '')}</textarea>
          </div>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-lg-eq" id="tf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        let submitting = false;
        body.querySelector('#tf-cancel')?.addEventListener('click', close);
        body.querySelector('#tpl-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          if (submitting) return;
          const title = cleanText(body.querySelector('#tf-title').value, 80);
          const tplBody = cleanText(body.querySelector('#tf-body').value, 800);
          if (!title || !tplBody) {
            showToast('عنوان و متن قالب پیام هر دو الزامی هستند.', 'bad');
            return;
          }
          submitting = true;
          const submitBtn = body.querySelector('#tpl-form button[type="submit"]');
          if (submitBtn) submitBtn.disabled = true;
          ctx.store.update((s) => {
            if (existing) {
              const t = s.templates.find((x) => x.id === existing.id);
              if (t) {
                t.title = title;
                t.body = tplBody;
              }
            } else {
              s.templates.push({ id: uid('tpl'), title, body: tplBody });
            }
          }, existing ? `ویرایش قالب پیام: ${title}` : `افزودن قالب پیام: ${title}`);
          close();
          showToast('قالب پیام ذخیره شد.', 'ok');
        });
      },
    });
  };

  root.querySelector('#tpl-add-btn')?.addEventListener('click', () => openTemplateEditor(null));
  root.querySelectorAll('[data-tpl-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = state.templates.find((t) => t.id === btn.dataset.tplEdit);
      if (tpl) openTemplateEditor(tpl);
    });
  });
  root.querySelectorAll('[data-tpl-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.tplDel;
      ctx.store.update((s) => {
        s.templates = s.templates.filter((t) => t.id !== id);
      }, 'حذف یک قالب پیام');
      showToast('قالب پیام حذف شد.', 'ok');
    });
  });

  // فهرست‌های پایه
  root.querySelector('#save-lists-btn')?.addEventListener('click', () => {
    if (!isAdmin) {
      showToast('فقط مدیر مجاز به ویرایش فهرست‌های پایه است.', 'warn');
      return;
    }
    const splitList = (val) =>
      String(val || '')
        .split(/[،,]+/)
        .map((x) => cleanText(x, 60))
        .filter(Boolean);
    const matchSups = Array.from(root.querySelectorAll('[data-match-sup-chk]:checked'))
      .map((el) => cleanText(el.dataset.matchSupChk || '', 60))
      .filter(Boolean);
    const matchUpdatedAt = Date.now();
    ordersMetaRepo.setMatchEligibleSuppliers(matchSups, { updatedAt: matchUpdatedAt });
    ctx.store.update((s) => {
      const sellers = splitList(root.querySelector('#list-sellers').value);
      const rawSuppliers = splitList(root.querySelector('#list-suppliers').value);
      const colors = splitList(root.querySelector('#list-colors').value);
      const seeded = seedSupplierDirectory({
        currentDirectory: s.lists?.supplierDirectory || [],
        accSuppliers: (() => { try { return accRepo.getData()?.suppliers || []; } catch { return []; } })(),
        listsSuppliers: s.lists?.suppliers || [],
        orders: s.orders || [],
      });
      let nextDir = seeded.directory;
      const wantedKeys = new Set(rawSuppliers.map(normalizeSupplierKey).filter(Boolean));
      // افزودن یا فعال‌سازی مجدد موارد جدید
      for (const nm of rawSuppliers) {
        const res = upsertDirectorySupplier(nextDir, { name: nm, reactivate: true });
        if (res.ok) nextDir = res.directory;
      }
      // مواردی که از متن حذف شده‌اند غیرفعال می‌شوند (بدون حذف سوابق)
      for (const e of [...nextDir]) {
        if (!e || e.active === false) continue;
        const ek = normalizeSupplierKey(e.name);
        const aliasHit = (e.aliases || []).some((a) => wantedKeys.has(normalizeSupplierKey(a)));
        if (!wantedKeys.has(ek) && !aliasHit) {
          const deact = upsertDirectorySupplier(nextDir, { id: e.id, name: e.name, active: false });
          if (deact.ok) nextDir = deact.directory;
        }
      }
      if (sellers.length) s.lists.sellers = sellers;
      s.lists.supplierDirectory = nextDir;
      s.lists.suppliers = syncLegacySuppliersList(nextDir);
      s.lists.matchEligibleSuppliers = Array.from(new Set(matchSups));
      s.lists.matchEligibleUpdatedAt = matchUpdatedAt;
      if (colors.length) s.lists.colors = colors;
    }, 'به‌روزرسانی فهرست‌های پایه فروشگاه');
    showToast('فهرست‌ها ذخیره شدند (حذف نام باعث غیرفعال‌سازی می‌شود و سوابق حفظ می‌شوند).', 'ok');
  });

  // باز کردن تنظیمات ویجت من از بخش تیم و تنظیمات
  root.querySelector('#open-widget-settings-btn')?.addEventListener('click', () => {
    ctx.actions.openWidgetSettings?.();
  });

  // تنظیمات حباب شناور تماس زنده (فقط درون اپلیکیشن اندروید)
  const androidBridge = typeof window !== 'undefined' ? window.EmperorAndroid : null;
  if (androidBridge && typeof androidBridge.startCallMonitor === 'function') {
    const resolveBaseOrigin = () => {
      const raw = String(state.settings?.domesticBaseUrl || '').trim();
      if (/^https:\/\//i.test(raw)) {
        return raw.replace(/\/api\/v1\/?$/i, '').replace(/\/+$/, '');
      }
      return String(window.location.origin || '').replace(/\/+$/, '');
    };
    root.querySelector('#android-live-toggle')?.addEventListener('change', (ev) => {
      const chk = ev.currentTarget;
      if (chk.checked) {
        const token = sessionStore.getToken();
        const origin = resolveBaseOrigin();
        if (!token) {
          chk.checked = false;
          showToast('ابتدا وارد حساب سرور شوید.', 'warn');
          return;
        }
        if (!/^https:\/\//i.test(origin)) {
          chk.checked = false;
          showToast('پایش تماس زنده فقط با اتصال امن HTTPS فعال می‌شود.', 'bad');
          return;
        }
        const user = sessionStore.getUser() || {};
        const email = String(user.email || '').trim().toLowerCase();
        const name = String(user.name || user.displayName || email).trim();
        const started =
          typeof androidBridge.syncAccountSession === 'function'
            ? Boolean(androidBridge.syncAccountSession(origin, token, email, name, true))
            : Boolean(androidBridge.startCallMonitor(origin, token));
        if (!started) {
          chk.checked = false;
          showToast('فعال‌سازی پایش تماس زنده ناموفق بود.', 'bad');
          return;
        }
        showToast('پایش تماس زنده فعال شد ✔', 'ok');
      } else {
        androidBridge.stopCallMonitor?.();
        showToast('پایش تماس زنده متوقف شد.', 'ok');
      }
      openToolCards.add('carriers');
      renderToolsView(root, ctx);
    });
    root.querySelector('#android-wizard-restart-btn')?.addEventListener('click', () => {
      import('../ui/androidSetupWizard.js')
        .then((m) =>
          m.openAndroidSetupWizard(
            {
              ...ctx,
              actions: {
                ...ctx.actions,
                onAndroidWizardUpdate: () => {
                  openToolCards.add('carriers');
                  renderToolsView(root, ctx);
                },
              },
            },
            { force: true }
          )
        )
        .catch(() => {
          showToast('باز کردن راهنمای مجوزها انجام نشد.', 'bad');
        });
    });
    root.querySelector('#android-overlay-btn')?.addEventListener('click', () => {
      androidBridge.requestOverlayPermission?.();
    });
    root.querySelector('#android-portsip-toggle')?.addEventListener('change', (ev) => {
      const chk = ev.currentTarget;
      androidBridge.setPortSipFallbackEnabled?.(Boolean(chk.checked));
      showToast(chk.checked ? 'پشتیبان اعلان PortSIP فعال شد.' : 'پشتیبان اعلان PortSIP خاموش شد.', 'ok');
      openToolCards.add('carriers');
      renderToolsView(root, ctx);
    });
    root.querySelector('#android-notif-listener-btn')?.addEventListener('click', () => {
      androidBridge.requestNotificationListenerPermission?.();
    });
    root.querySelector('#android-battery-btn')?.addEventListener('click', () => {
      if (typeof androidBridge.requestBatteryExemption === 'function') {
        androidBridge.requestBatteryExemption();
      } else {
        androidBridge.openBatteryOptimizationSettings?.();
      }
    });
  }

  // شرکت‌های ارسال و لینک رهگیری (گام ۱۲)
  root.querySelectorAll('[data-carrier-toggle]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (!isAdmin) return;
      const cid = chk.dataset.carrierToggle;
      ctx.store.update((s) => {
        if (!s.settings) s.settings = {};
        const merged = getCarriersList(s.settings.carriers).map((c) =>
          c.id === cid ? { ...c, enabled: chk.checked } : c
        );
        s.settings.carriers = merged;
      }, `تغییر وضعیت شرکت ارسال (${cid})`);
      showToast('وضعیت شرکت ارسال ذخیره شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-carrier-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const cid = btn.dataset.carrierDel;
      if (isBuiltInCarrierId(cid)) return;
      ctx.store.update((s) => {
        if (!s.settings) s.settings = {};
        s.settings.carriers = (Array.isArray(s.settings.carriers) ? s.settings.carriers : []).filter(
          (c) => c.id !== cid
        );
      }, `حذف شرکت ارسال سفارشی (${cid})`);
      showToast('شرکت ارسال حذف شد.', 'ok');
      renderToolsView(root, ctx);
    });
  });

  root.querySelector('#carrier-reset-btn')?.addEventListener('click', () => {
    if (!isAdmin) return;
    ctx.store.update((s) => {
      if (!s.settings) s.settings = {};
      s.settings.carriers = [];
    }, 'بازگردانی شرکت‌های ارسال به حالت پیش‌فرض');
    showToast('لیست شرکت‌های ارسال به حالت پیش‌فرض برگشت.', 'ok');
    renderToolsView(root, ctx);
  });

  root.querySelector('#carrier-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!isAdmin) return;
    const label = cleanText(root.querySelector('#car-label')?.value || '', 60);
    const icon = cleanText(root.querySelector('#car-icon')?.value || '🚚', 6) || '🚚';
    const rawTpl = String(root.querySelector('#car-tpl')?.value || '').trim();
    const codeHint = cleanText(root.querySelector('#car-hint')?.value || '', 100);
    if (!label) {
      showToast('نام شرکت ارسال الزامی است.', 'bad');
      return;
    }
    const tplCheck = validateTrackingTemplate(rawTpl);
    if (!tplCheck.ok) {
      showToast(tplCheck.error, 'bad');
      return;
    }
    const newId = uid('car');
    ctx.store.update((s) => {
      if (!s.settings) s.settings = {};
      const list = Array.isArray(s.settings.carriers) ? [...s.settings.carriers] : [];
      list.push({
        id: newId,
        label,
        shortLabel: label,
        icon,
        trackUrlTemplate: tplCheck.template,
        codeHint: codeHint || 'کد رهگیری مرسوله',
        enabled: true,
        builtIn: false,
      });
      s.settings.carriers = list;
    }, `افزودن شرکت ارسال جدید: ${label}`);
    showToast(`شرکت ارسال «${label}» اضافه شد ✔`, 'ok');
    openToolCards.add('carriers');
    renderToolsView(root, ctx);
  });
}
