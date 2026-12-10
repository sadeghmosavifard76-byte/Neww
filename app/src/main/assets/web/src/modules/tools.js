/**
 * ماژول «ابزارها، اتصال به سرور، اعضا و دسترسی‌ها، پشتیبان‌گیری و تنظیمات»
 *
 * طراحی ساده، منظم و موبایل‌محور (۳۹۰ پیکسل به بالا):
 * - کارت کوچک «اتصال به سرور» با نقطه وضعیت و دکمه‌های بزرگ و هم‌اندازه
 * - «اعضا و دسترسی‌ها» با کارت‌های خوانای هر عضو + صفحه ویرایش دسترسی با ۴ سطح انتخابی،
 *   دکمه‌های آماده، کپی از عضو دیگر، کلید «اطلاعات خصوصی»، جستجو و نوار ثابت پایین
 * - حفظ کامل شناسه‌ها (id)، data-attributeها و منطق ورود، همگام‌سازی و مجوزها
 */

import { esc, cleanText, uid, ROLE_PRESETS, can, sessionStore } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import {
  ordersMetaRepo,
  previewLegacyBackupMigrationAsync,
  commitLegacyBackupMigration,
  rollbackLegacyBackupMigration,
} from '../core/ordersEngine.js';
import { crmRepo } from '../core/crmEngine.js';
import { downloadBlob, exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { openSupabaseCustomerSyncModal } from './supabaseSyncModal.js';

let pendingMigrationPreview = null;
let pendingMigrationFileName = '';
let pendingMigrationFileSize = 0;
let migrationBusy = false;
let migrationProgress = null;
let lastMigrationReport = null;
const openToolCards = new Set();
let pendingScrollCard = '';

function formatFileSizeFa(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${faNumber((n / (1024 * 1024)).toFixed(2))} مگابایت`;
  if (n >= 1024) return `${faNumber(Math.round(n / 1024))} کیلوبایت`;
  return `${faNumber(n)} بایت`;
}

function buildMigrationPreviewRowsHtml(preview) {
  const cats = preview?.categories || {};
  const crmParts = cats.crmData?.parts || {};
  const bucketNames = (cats.unmapped?.buckets || []).map((b) => b.key).join('، ');
  const list = [
    { label: 'سفارش‌ها (orders)', s: cats.orders },
    { label: 'مرسوله‌های پستی (ships)', s: cats.ships },
    { label: 'تماس‌های پیگیری (calls)', s: cats.calls },
    { label: 'CRM · تولد مشتریان (crm)', s: crmParts.crm },
    { label: 'CRM · پروفایل دستی (cx)', s: crmParts.cx },
    { label: 'CRM · سلیقه و پرسشنامه (cd)', s: crmParts.cd },
    { label: 'CRM · یادآوری‌ها (rem)', s: crmParts.rem },
    { label: 'CRM · متای سفارش (om)', s: crmParts.om },
    { label: 'CRM · کدهای ثابت (codes)', s: crmParts.codes },
    { label: 'CRM · تماس‌های خط (pbxCalls)', s: crmParts.pbxCalls },
  ];
  if ((cats.templates?.inFile || 0) > 0) {
    list.push({ label: 'قالب‌های پیام (از unmapped.tpl)', s: cats.templates });
  }
  list.push({
    label: bucketNames ? `آرشیو نگاشت‌نشده (${bucketNames})` : 'آرشیو نگاشت‌نشده (legacyArchive)',
    s: cats.unmapped,
  });

  return list
    .map(({ label, s }) => {
      const inFile = s?.inFile ?? 0;
      const newCount = s?.newCount ?? 0;
      const dupCount = s?.duplicateCount ?? 0;
      const rejCount = s?.rejectedCount ?? 0;
      return `
        <tr>
          <td>${esc(label)}</td>
          <td>${faNumber(inFile)}</td>
          <td><strong>${faNumber(newCount)}</strong></td>
          <td>${faNumber(dupCount)}</td>
          <td>${rejCount > 0 ? `<span class="pill pill-danger">${faNumber(rejCount)}</span>` : faNumber(0)}</td>
        </tr>`;
    })
    .join('');
}

function buildNotImportedListHtml(notImported, downloadBtnId = '', openByDefault = true) {
  const items = Array.isArray(notImported) ? notImported : [];
  if (!items.length) {
    return '<p class="small ok mt-2">✓ همه رکوردهای فایل آماده ورود هستند و هیچ موردی رد یا حذف نمی‌شود.</p>';
  }
  return `
    <details class="mt-2" ${openByDefault ? 'open' : ''}>
      <summary class="small fw-bold" style="cursor:pointer;">
        ⚠️ فهرست کامل مواردی که وارد نمی‌شوند (${faNumber(items.length)} مورد — هیچ داده‌ای بی‌صدا حذف نشده است)
      </summary>
      <div class="table-wrap scroll-y-md mt-2">
        <table class="data-table">
          <thead>
            <tr>
              <th>دسته</th>
              <th>نام مشتری / شناسه</th>
              <th>تاریخ</th>
              <th>مبلغ (تومان)</th>
              <th>دلیل</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((r) => {
                const nameAndId = r.customerName
                  ? `${esc(r.customerName)}${r.id ? `<div class="mono small muted">${esc(r.id)}</div>` : ''}`
                  : `<span class="mono small">${esc(r.ref || r.id || '—')}</span>`;
                const amtCell =
                  r.amount !== null && r.amount !== undefined && Number.isFinite(Number(r.amount))
                    ? formatToman(r.amount)
                    : '—';
                return `
              <tr>
                <td class="small">${esc(r.categoryLabel || r.category || '—')}</td>
                <td class="small">${nameAndId}</td>
                <td class="small mono">${esc(r.date || '—')}</td>
                <td class="small">${amtCell}</td>
                <td class="small">${esc(r.reason || 'نامعتبر')}</td>
              </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      ${
        downloadBtnId
          ? `<div class="mt-2"><button type="button" class="btn btn-sm" id="${esc(downloadBtnId)}">دانلود فهرست کامل موارد واردنشده (JSON)</button></div>`
          : ''
      }
    </details>`;
}

export function openToolsCard(cardKey) {
  if (!cardKey) return;
  openToolCards.clear();
  openToolCards.add(cardKey);
  pendingScrollCard = cardKey;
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
    roleKey: 'admin',
    priv: true,
    levels: { today: 1, accounting: 4, orders: 4, parcels: 4, packing: 3, customers: 3, crm: 3 },
  },
]);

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

function inferRoleKeyFromSelection(permSet, hasPriv, fallbackRoleKey) {
  const allKeys = PERM_SECTIONS.flatMap((s) => s.items.map((i) => i.key));
  if (hasPriv && allKeys.every((k) => permSet.has(k))) return 'admin';
  if (hasPriv && permSet.has('accounting.edit')) return 'accountant';
  if (permSet.has('orders.edit') || permSet.has('o.edit') || permSet.has('crm.create')) return 'operator';
  if (permSet.has('w.pack') || permSet.has('packing.update')) return 'packer';
  if (permSet.size === 0) return 'viewer';
  return normalizeRoleKey(fallbackRoleKey);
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
 * پنجره ویرایش دسترسی یک عضو (دقیقاً مطابق الگوی تمیز فایل مرجع)
 * ============================================================================ */

function openUserPermsModal(ctx, user) {
  const state = ctx.store.getState();
  if (isSameOperatorUser(user, state)) {
    showToast('برای امنیت، تغییر دسترسی حساب فعلی خودتان امکان‌پذیر نیست.', 'bad');
    return;
  }

  let draftName = user.name || '';
  let draftJob = getUserJobLabel(user);
  let draftEmail = user.email || '';
  let draftActive = user.active !== false;
  let draftPriv = Boolean(
    user.canViewPrivate ||
      (Array.isArray(user.sections) && user.sections.includes('priv')) ||
      normalizeRoleKey(user.roleKey) === 'admin'
  );
  let draftPerms = getUserEffectivePerms(user);
  let searchQuery = '';
  let deleteArmed = false;
  const openDetails = new Set();

  const otherUsers = (state.users || []).filter((u) => u.id !== user.id);

  openDialog({
    title: `دسترسی ${user.email || user.name}`,
    html: '<div id="perm-editor-root" class="perm-editor"></div>',
    onMount(body, close) {
      const dialog = document.getElementById('app-dialog');
      dialog?.classList.add('perm-editor-dialog');
      const cleanupDialogClass = () => dialog?.classList.remove('perm-editor-dialog');
      dialog?.addEventListener('close', cleanupDialogClass, { once: true });

      const editorRoot = body.querySelector('#perm-editor-root');

      const renderEditor = () => {
        const q = searchQuery.trim().toLowerCase();
        const filteredSections = PERM_SECTIONS.map((sec) => {
          const matchingItems = q
            ? sec.items.filter(
                (it) =>
                  it.label.toLowerCase().includes(q) ||
                  sec.title.toLowerCase().includes(q)
              )
            : sec.items;
          const secMatches = !q || sec.title.toLowerCase().includes(q) || matchingItems.length > 0;
          return { sec, matchingItems, secMatches };
        }).filter((entry) => entry.secMatches);

        editorRoot.innerHTML = `
          <div class="perm-ed-scroll">
            <!-- نام، شغل و ایمیل -->
            <div class="perm-ed-identity">
              <div class="field">
                <label for="up-name">نام عضو</label>
                <input class="input" id="up-name" value="${esc(draftName)}" placeholder="مثلاً علی" />
              </div>
              <div class="field">
                <label for="up-job">شغل یا سمت</label>
                <input class="input" id="up-job" value="${esc(draftJob)}" placeholder="مثلاً اپراتور فروش" />
              </div>
              <div class="field">
                <label for="up-email">ایمیل (اختیاری)</label>
                <input class="input ltr" id="up-email" value="${esc(draftEmail)}" placeholder="staff@domain.ir" />
              </div>
            </div>

            <!-- دکمه‌های آماده -->
            <div class="perm-preset-row" aria-label="الگوهای آماده دسترسی">
              ${QUICK_PRESETS.map(
                (p) =>
                  `<button type="button" class="perm-preset-chip" data-preset-id="${esc(p.id)}">${esc(p.label)}</button>`
              ).join('')}
            </div>

            <!-- کپی دسترسی از عضو دیگر -->
            ${
              otherUsers.length
                ? `<div class="field">
                    <select class="select" id="up-copy-from" aria-label="کپی دسترسی از عضو دیگر">
                      <option value="">📋 کپی دسترسی از عضو دیگر...</option>
                      ${otherUsers
                        .map(
                          (ou) =>
                            `<option value="${esc(ou.id)}">${esc(ou.name)} (${esc(getUserJobLabel(ou))})</option>`
                        )
                        .join('')}
                    </select>
                  </div>`
                : ''
            }

            <!-- کلید اطلاعات خصوصی -->
            <div class="perm-priv-card ${draftPriv ? 'is-on' : ''}">
              <div class="perm-priv-copy">
                <strong>🔒 اطلاعات خصوصی</strong>
                <p>مشتریان و CRM، سابقه تماس‌ها، حسابداری و هزینه‌ها. اگر خاموش باشد این داده‌ها برای این عضو بسته است.</p>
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

            <!-- وضعیت فعال/غیرفعال -->
            <label class="tool-toggle">
              <span>وضعیت حساب این عضو (${draftActive ? 'فعال' : 'غیرفعال'})</span>
              <input type="checkbox" id="up-active-chk" ${draftActive ? 'checked' : ''} />
            </label>

            <!-- جستجوی دسترسی -->
            <div class="perm-search-wrap">
              <input
                type="search"
                class="input"
                id="up-search"
                value="${esc(searchQuery)}"
                placeholder="🔍 جستجوی دسترسی (مثلاً چاپ، حذف، پیامک)..."
              />
            </div>

            <!-- کارت‌های هر بخش با ۴ سطح انتخابی -->
            <div class="perm-sec-list">
              ${
                filteredSections.length
                  ? filteredSections
                      .map(({ sec, matchingItems }) => {
                        const lockedByPriv = sec.isPrivate && !draftPriv;
                        const level = lockedByPriv ? 0 : getSectionLevel(sec, draftPerms);
                        const avail = getSectionAvailableLevels(sec);
                        const statusText = lockedByPriv
                          ? 'نیاز به اطلاعات خصوصی'
                          : level === -1
                            ? '⚙️ سفارشی'
                            : sec.simple && level === 1
                              ? 'دسترسی دارد'
                              : LEVEL_META[level]?.status || 'بدون دسترسی';
                        const isDetailOpen = Boolean(q) || openDetails.has(sec.id);

                        return `
                        <section class="perm-sec-card ${level !== 0 ? 'is-active' : ''} ${lockedByPriv ? 'is-locked' : ''}" data-perm-sec="${esc(sec.id)}">
                          <div class="perm-sec-head">
                            <span class="perm-sec-title">
                              <span aria-hidden="true">${sec.icon}</span>
                              <span>${esc(sec.title)}</span>
                            </span>
                            <span class="perm-sec-status ${level === -1 ? 'is-custom' : level > 0 ? 'is-on' : ''}">${esc(statusText)}</span>
                          </div>

                          <div class="perm-seg-grid ${sec.simple ? 'is-simple' : ''}">
                            ${avail
                              .map((lv) => {
                                const selected = !lockedByPriv && level === lv;
                                const meta =
                                  sec.simple && lv === 1
                                    ? { icon: '✅', label: 'دسترسی دارد' }
                                    : LEVEL_META[lv];
                                return `
                                  <button
                                    type="button"
                                    class="perm-seg-btn ${selected ? 'is-selected' : ''}"
                                    data-sec-id="${esc(sec.id)}"
                                    data-sec-lvl="${lv}"
                                  >
                                    <span class="perm-seg-ic" aria-hidden="true">${meta.icon}</span>
                                    <span>${esc(meta.label)}</span>
                                  </button>`;
                              })
                              .join('')}
                          </div>

                          ${
                            !sec.simple && sec.items.length > 1
                              ? `<details class="perm-details" data-sec-details="${esc(sec.id)}" ${isDetailOpen ? 'open' : ''}>
                                  <summary class="perm-details-link">جزئیات: تنظیم تک‌تک کارها (${faNumber(sec.items.length)} مورد)</summary>
                                  <div class="perm-details-list">
                                    ${(q ? matchingItems : sec.items)
                                      .map((it) => {
                                        const checked = !lockedByPriv && draftPerms.has(it.key);
                                        return `
                                          <label class="tool-toggle">
                                            <span>${esc(it.label)}</span>
                                            <input
                                              type="checkbox"
                                              data-item-sec="${esc(sec.id)}"
                                              data-item-key="${esc(it.key)}"
                                              ${checked ? 'checked' : ''}
                                            />
                                          </label>`;
                                      })
                                      .join('')}
                                  </div>
                                </details>`
                              : ''
                          }
                        </section>`;
                      })
                      .join('')
                  : '<p class="muted small text-center">موردی با این عبارت پیدا نشد.</p>'
              }
            </div>
          </div>

          <!-- نوار ثابت پایین: ذخیره، انصراف، حذف عضو -->
          <div class="perm-ed-footer">
            <button type="button" class="btn btn-primary btn-lg-eq" id="up-save">ذخیره</button>
            <button type="button" class="btn btn-lg-eq" id="up-cancel">انصراف</button>
            <button type="button" class="btn btn-danger btn-lg-eq" id="up-delete">${deleteArmed ? 'تأیید حذف؟' : 'حذف عضو'}</button>
          </div>
        `;

        // اتصال رویدادهای فرم
        editorRoot.querySelector('#up-name')?.addEventListener('input', (e) => {
          draftName = e.target.value;
        });
        editorRoot.querySelector('#up-job')?.addEventListener('input', (e) => {
          draftJob = e.target.value;
        });
        editorRoot.querySelector('#up-email')?.addEventListener('input', (e) => {
          draftEmail = e.target.value;
        });
        editorRoot.querySelector('#up-active-chk')?.addEventListener('change', (e) => {
          draftActive = e.target.checked;
          renderEditor();
        });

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

        // دکمه‌های آماده
        editorRoot.querySelectorAll('[data-preset-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const preset = QUICK_PRESETS.find((p) => p.id === btn.dataset.presetId);
            if (!preset) return;
            draftPriv = preset.priv;
            draftPerms = new Set();
            for (const sec of PERM_SECTIONS) {
              const lv = preset.levels[sec.id] || 0;
              setSectionLevel(sec, draftPerms, lv);
            }
            if (draftPriv) draftPerms.add('priv.view');
            deleteArmed = false;
            renderEditor();
            showToast(`الگوی «${preset.label}» اعمال شد.`, 'ok');
          });
        });

        // کپی دسترسی از عضو دیگر
        editorRoot.querySelector('#up-copy-from')?.addEventListener('change', (e) => {
          const srcId = e.target.value;
          if (!srcId) return;
          const srcUser = otherUsers.find((u) => u.id === srcId);
          if (!srcUser) return;
          draftPriv = Boolean(
            srcUser.canViewPrivate ||
              (Array.isArray(srcUser.sections) && srcUser.sections.includes('priv')) ||
              normalizeRoleKey(srcUser.roleKey) === 'admin'
          );
          draftPerms = getUserEffectivePerms(srcUser);
          deleteArmed = false;
          renderEditor();
          showToast(`دسترسی‌های ${srcUser.name} کپی شد.`, 'ok');
        });

        // کلید روشن/خاموش اطلاعات خصوصی
        editorRoot.querySelector('#up-priv-switch')?.addEventListener('click', () => {
          draftPriv = !draftPriv;
          if (draftPriv) {
            draftPerms.add('priv.view');
          } else {
            draftPerms.delete('priv.view');
            for (const sec of PERM_SECTIONS) {
              if (sec.isPrivate) setSectionLevel(sec, draftPerms, 0);
            }
          }
          deleteArmed = false;
          renderEditor();
        });

        // انتخاب سطح هر بخش
        editorRoot.querySelectorAll('[data-sec-id][data-sec-lvl]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const sec = PERM_SECTIONS.find((s) => s.id === btn.dataset.secId);
            const lvl = Number(btn.dataset.secLvl);
            if (!sec) return;
            if (sec.isPrivate && lvl > 0 && !draftPriv) {
              draftPriv = true;
              draftPerms.add('priv.view');
            }
            setSectionLevel(sec, draftPerms, lvl);
            deleteArmed = false;
            renderEditor();
          });
        });

        // تیک‌های جزئیات هر بخش
        editorRoot.querySelectorAll('[data-item-key]').forEach((cb) => {
          cb.addEventListener('change', () => {
            const sec = PERM_SECTIONS.find((s) => s.id === cb.dataset.itemSec);
            if (sec?.isPrivate && cb.checked && !draftPriv) {
              draftPriv = true;
              draftPerms.add('priv.view');
            }
            if (cb.checked) draftPerms.add(cb.dataset.itemKey);
            else draftPerms.delete(cb.dataset.itemKey);
            deleteArmed = false;
            renderEditor();
          });
        });

        // حفظ وضعیت باز/بسته لینک جزئیات
        editorRoot.querySelectorAll('details[data-sec-details]').forEach((det) => {
          det.addEventListener('toggle', () => {
            if (det.open) openDetails.add(det.dataset.secDetails);
            else openDetails.delete(det.dataset.secDetails);
          });
        });

        // دکمه‌های ثابت پایین
        editorRoot.querySelector('#up-cancel')?.addEventListener('click', close);

        editorRoot.querySelector('#up-delete')?.addEventListener('click', () => {
          if (!deleteArmed) {
            deleteArmed = true;
            renderEditor();
            return;
          }
          ctx.store.update((s) => {
            s.users = (s.users || []).filter((x) => x.id !== user.id);
          }, `حذف عضو تیم: ${user.name}`);
          getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
          close();
          showToast('عضو از فهرست حذف شد.', 'ok');
        });

        editorRoot.querySelector('#up-save')?.addEventListener('click', () => {
          const finalName = cleanText(draftName, 60) || user.name || 'همکار';
          const finalJob = cleanText(draftJob, 60) || getUserJobLabel(user);
          const finalEmail = cleanText(draftEmail, 120).toLowerCase();

          const finalPermSet = new Set(draftPerms);
          if (!draftPriv) {
            finalPermSet.delete('priv.view');
            for (const sec of PERM_SECTIONS) {
              if (sec.isPrivate) setSectionLevel(sec, finalPermSet, 0);
            }
          } else {
            finalPermSet.add('priv.view');
          }

          const finalRoleKey = inferRoleKeyFromSelection(finalPermSet, draftPriv, user.roleKey);
          const finalSections = buildSectionsFromPerms(finalPermSet, draftPriv);
          const finalPerms = finalRoleKey === 'admin' ? ['*'] : Array.from(finalPermSet);

          ctx.store.update((s) => {
            const target = (s.users || []).find((x) => x.id === user.id);
            if (!target) return;
            target.name = finalName;
            target.job = finalJob;
            target.email = finalEmail;
            target.active = draftActive;
            target.roleKey = finalRoleKey;
            target.canViewPrivate = draftPriv;
            target.sections = finalSections;
            target.permissions = finalPerms;
          }, `ذخیره دسترسی‌های ${finalName}`);
          getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});

          close();
          showToast('دسترسی‌های عضو با موفقیت ذخیره شد.', 'ok');
        });
      };

      renderEditor();
    },
  });
}

/* ============================================================================
 * نمای اصلی صفحه «ابزارها»
 * ============================================================================ */

export async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const isAdmin = role.role === 'admin' || can(role, 'admin.roles');
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const sessUser = sessionStore.getUser();
  const userEmail = sessUser?.email || '';
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const alerts = state.settings.alerts || { enabled: true, sound: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  const preMigrationSnap = snapshots.find((s) => s.key === 'snap_pre-legacy-migration');

  const isLocalMode = state.settings.backendMode === 'local';
  const connStatusTone = isLocalMode || isAuthed ? 'ok' : 'warn';
  const connStatusLabel = isLocalMode ? 'ذخیره روی دستگاه' : isAuthed ? 'متصل' : 'نیاز به ورود';

  const activeRoleLabel = ROLE_PRESETS[normalizeRoleKey(state.settings.activeRoleKey)]?.label || role.label || 'مدیر کل';
  const totalArchived = archivedOrders.length + archivedCustomers.length;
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

  root.innerHTML = `
    <div class="tools-stack">
      ${secHead('☁️', 'سرور، پشتیبان‌گیری و انتقال داده')}

      <!-- ۱. اتصال به سرور و Supabase -->
      <details class="tool-acc" data-tool-card="sync" ${isOpen('sync') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">☁️</span>
            <span>اتصال به سرور و Supabase</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${esc(connStatusTone)}">
              <span class="tool-dot" aria-hidden="true"></span>
              ${esc(connStatusLabel)}
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">تغییرات دو دستگاه با هم ادغام می‌شود و اطلاعات پاک‌شده دوباره برنمی‌گردد.</p>

          <form id="backend-form" class="stack">
            <div class="field">
              <label for="bk-mode">روش ذخیره اطلاعات</label>
              <select class="select" id="bk-mode">
                <option value="local" ${isLocalMode ? 'selected' : ''}>ذخیره روی همین دستگاه (آفلاین)</option>
                <option value="rest" ${!isLocalMode ? 'selected' : ''}>اتصال به سرور فروشگاه (چند دستگاه)</option>
              </select>
            </div>

            <div class="field" id="grp-rest-url" ${isLocalMode ? 'hidden' : ''}>
              <label for="bk-rest-url">آدرس سرور فروشگاه</label>
              <div class="toolbar">
                <input class="input ltr flex-1" id="bk-rest-url" placeholder="/api/v1 یا آدرس سایت شما" value="${esc(state.settings.domesticBaseUrl || '/api/v1')}" />
                <button type="button" class="btn btn-sm" id="bk-fill-self">همین سرور</button>
              </div>
            </div>

            <div class="tool-btn-grid-2">
              <button type="button" class="btn btn-lg-eq" id="bk-test-btn">تست اتصال</button>
              <button type="button" class="btn btn-lg-eq" id="bk-push-btn">ارسال به سرور</button>
              <button type="button" class="btn btn-lg-eq" id="bk-pull-btn">دریافت از سرور</button>
              <button type="submit" class="btn btn-primary btn-lg-eq">ذخیره</button>
            </div>
            <button type="button" class="btn btn-gold btn-lg-eq" id="bk-supabase-btn">
              ☁️ اتصال و استخراج دقیق مشتریان و خریدها از Supabase
            </button>
          </form>

          ${
            !isLocalMode
              ? `<hr class="divider" />
                 <form id="auth-form" class="stack auth-login-card">
                   <div class="auth-brand-head">
                     <img src="./assets/emperor-logo.webp" alt="لوگوی امپراطور چرم" class="auth-brand-logo" width="52" height="52" />
                     <div>
                       <strong class="auth-brand-title">ورود به حساب امپراطور چرم</strong>
                       <div class="small muted">اتصال امن به سرور و همگام‌سازی چند دستگاه</div>
                     </div>
                   </div>
                   ${
                     isAuthed
                       ? `<div class="toolbar justify-between">
                            <span class="tool-status ok"><span class="tool-dot"></span>${esc(userEmail)}</span>
                            <div class="toolbar">
                              ${sessUser?.role === 'admin' ? '<button type="button" class="btn btn-sm" id="bk-server-backup">پشتیبان سرور</button>' : ''}
                              <button type="button" class="btn btn-sm btn-danger" id="auth-logout-btn">خروج</button>
                            </div>
                          </div>`
                       : `<div class="form-grid-2">
                            <input class="input ltr" id="auth-email" type="email" required placeholder="ایمیل" />
                            <input class="input ltr" id="auth-pass" type="password" required placeholder="رمز عبور" />
                          </div>
                          <button type="submit" class="btn btn-gold btn-lg-eq">ورود به سرور</button>`
                   }
                 </form>`
              : ''
          }
        </div>
      </details>

      <!-- ۲. پشتیبان‌گیری و بازیابی (JSON) -->
      <details class="tool-acc" data-tool-card="backup" ${isOpen('backup') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">💾</span>
            <span>پشتیبان‌گیری و بازیابی (JSON)</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(snapshots.length)} نسخه ذخیره</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="bk-snap-now">ذخیره نسخه فوری</button>
            <button type="button" class="btn btn-lg-eq" id="bk-dl-json">دانلود فایل پشتیبان</button>
            <button type="button" class="btn btn-lg-eq" id="bk-up-json">بارگذاری / بازیابی از فایل</button>
          </div>

          <p class="small muted">نسخه‌های خودکار روی همین دستگاه (${faNumber(snapshots.length)} مورد):</p>
          ${
            snapshots.length
              ? `<div class="stack">
                  ${snapshots
                    .slice(0, 5)
                    .map(
                      (sp) => `
                    <div class="tool-member-row">
                      <span class="small">${esc(sp.label || sp.key)} · ${esc(new Date(sp.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                      <button type="button" class="btn btn-sm" data-snap-restore="${esc(sp.key)}">↩ بازگردانی</button>
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="small muted">هنوز نسخه‌ای ذخیره نشده است.</p>'
          }
        </div>
      </details>

      <!-- ۳. انتقال اطلاعات از نسخه قدیمی -->
      <details class="tool-acc" data-tool-card="migration" ${isOpen('migration') || pendingMigrationPreview || lastMigrationReport || migrationBusy ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🚚</span>
            <span>انتقال اطلاعات از نسخه قدیمی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status ${pendingMigrationPreview || lastMigrationReport ? 'ok' : migrationBusy ? 'warn' : ''}">
              ${
                migrationBusy
                  ? 'در حال پردازش...'
                  : pendingMigrationPreview
                    ? 'آماده تأیید'
                    : lastMigrationReport
                      ? 'انتقال انجام شد'
                      : 'پشتیبان کامل'
              }
            </span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <p class="small muted">
            سفارش‌ها، مرسوله‌ها، تماس‌ها، داده‌های CRM (تولد، پروفایل، سلیقه، یادآوری، متا، کدها و خط تلفن) و داده‌های نگاشت‌نشده (آرشیو) را بدون تکراری، با تبدیل خودکار ریال به تومان و ذخیره نسخه برگشت منتقل می‌کند.
          </p>
          <input type="file" id="legacy-mig-file" accept=".json,application/json" hidden />
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-gold btn-lg-eq" id="legacy-mig-pick" ${migrationBusy ? 'disabled' : ''}>انتخاب فایل پشتیبان (JSON)</button>
            ${
              preMigrationSnap
                ? `<button type="button" class="btn btn-danger btn-lg-eq" id="legacy-mig-rollback" ${migrationBusy ? 'disabled' : ''}>↩ برگشت به قبل از انتقال</button>`
                : ''
            }
          </div>

          <div id="legacy-mig-progress" class="order-card mt-2" ${migrationBusy ? '' : 'hidden'}>
            <div class="order-card-top">
              <strong id="legacy-mig-progress-label" class="small">${esc(migrationProgress?.label || 'در حال پردازش فایل...')}</strong>
              <span id="legacy-mig-progress-pct" class="pill pill-info">${faNumber(migrationProgress?.pct ?? 0)}٪</span>
            </div>
            <div style="height:8px;border-radius:999px;background:var(--surface-2,#e9e3d8);overflow:hidden;margin-top:8px;">
              <div id="legacy-mig-progress-bar" style="height:100%;width:${Math.max(0, Math.min(100, Number(migrationProgress?.pct) || 0))}%;background:var(--brand,#7b1e34);transition:width .18s ease;"></div>
            </div>
          </div>

          ${
            pendingMigrationPreview && !migrationBusy
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <div>
                      <strong>فایل: ${esc(pendingMigrationFileName)}</strong>
                      ${pendingMigrationFileSize ? `<div class="small muted">حجم: ${esc(formatFileSizeFa(pendingMigrationFileSize))}</div>` : ''}
                    </div>
                    <div class="toolbar">
                      ${
                        pendingMigrationPreview.amountsInRial
                          ? '<span class="pill pill-warn">تبدیل ریال به تومان (÷۱۰)</span>'
                          : '<span class="pill">مبالغ به تومان</span>'
                      }
                      <span class="pill pill-info">پیش‌نمایش بدون تغییر</span>
                    </div>
                  </div>
                  <div class="kpi-grid mt-2">
                    <div class="kpi-card"><span class="kpi-label">کل رکوردهای فایل</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.inFile ?? pendingMigrationPreview.totalInFile)}</strong></div>
                    <div class="kpi-card ok"><span class="kpi-label">آماده ورود (جدید)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.newCount ?? pendingMigrationPreview.newCount)}</strong></div>
                    <div class="kpi-card warn"><span class="kpi-label">تکراری (شناسه id یکسان)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.duplicateCount ?? pendingMigrationPreview.duplicateCount)}</strong></div>
                    <div class="kpi-card ${(pendingMigrationPreview.totals?.rejectedCount || 0) > 0 ? 'bad' : 'info'}">
                      <span class="kpi-label">ردشده / کد حفظ‌شده</span>
                      <strong class="kpi-value">${faNumber(pendingMigrationPreview.totals?.rejectedCount || 0)} / ${faNumber(pendingMigrationPreview.preservedCodesCount || 0)}</strong>
                    </div>
                  </div>
                  ${
                    (pendingMigrationPreview.suspectDuplicateOrdersCount || 0) > 0
                      ? `<p class="small mt-2">
                          <span class="pill pill-warn">احتمال تکراری: ${faNumber(pendingMigrationPreview.suspectDuplicateOrdersCount)} سفارش</span>
                          این سفارش‌ها شناسه متفاوت اما محتوای مشابه دارند؛ <strong>هیچ‌کدام حذف نمی‌شوند</strong> و با برچسب «احتمال تکراری» وارد می‌شوند.
                        </p>`
                      : ''
                  }
                  <div class="table-wrap mt-2">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>دسته داده</th>
                          <th>در فایل</th>
                          <th>وارد می‌شود</th>
                          <th>تکراری (id)</th>
                          <th>ردشده</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${buildMigrationPreviewRowsHtml(pendingMigrationPreview)}
                      </tbody>
                    </table>
                  </div>
                  ${buildNotImportedListHtml(pendingMigrationPreview.notImported || pendingMigrationPreview.rejected, 'legacy-mig-dl-rejected', true)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-primary btn-lg-eq" id="legacy-mig-commit" ${!pendingMigrationPreview.hasAnyImportable || migrationBusy ? 'disabled' : ''}>تأیید و انتقال کامل</button>
                    <button type="button" class="btn btn-lg-eq" id="legacy-mig-cancel" ${migrationBusy ? 'disabled' : ''}>انصراف</button>
                  </div>
                </div>`
              : ''
          }

          ${
            lastMigrationReport && !pendingMigrationPreview && !migrationBusy
              ? `<div class="order-card mt-2">
                  <div class="order-card-top">
                    <div>
                      <strong>گزارش انتقال: ${esc(lastMigrationReport.fileName || 'پشتیبان قدیمی')}</strong>
                      <div class="small muted">${esc(new Date(lastMigrationReport.completedAt || Date.now()).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</div>
                    </div>
                    <div class="toolbar">
                      ${lastMigrationReport.amountsInRial ? '<span class="pill pill-warn">ریال ← تومان</span>' : ''}
                      <span class="pill ${lastMigrationReport.pushStatus?.attempted ? (lastMigrationReport.pushStatus.ok ? 'pill-ok' : 'pill-warn') : 'pill-info'}">
                        ${esc(lastMigrationReport.pushStatus?.message || 'ذخیره محلی انجام شد.')}
                      </span>
                    </div>
                  </div>
                  ${
                    (lastMigrationReport.suspectDuplicateOrdersCount || 0) > 0
                      ? `<p class="small mt-2">
                          <span class="pill pill-warn">برچسب «احتمال تکراری»: ${faNumber(lastMigrationReport.suspectDuplicateOrdersCount)} سفارش</span>
                          بدون حذف وارد شدند تا در صورت نیاز بررسی کنید.
                        </p>`
                      : ''
                  }
                  <div class="table-wrap mt-2">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>دسته داده</th>
                          <th>در فایل</th>
                          <th>وارد شد</th>
                          <th>رد شد</th>
                          <th>قبل</th>
                          <th>کل در برنامه (بعد)</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${(lastMigrationReport.rows || [])
                          .map((r) => {
                            const skippedTotal = r.skippedTotal ?? (r.duplicates || 0) + (r.rejected || 0);
                            return `
                          <tr>
                            <td>${esc(r.label)}</td>
                            <td>${r.inFile === null || r.inFile === undefined ? '—' : faNumber(r.inFile)}</td>
                            <td><strong>${faNumber(r.added)}</strong></td>
                            <td>${skippedTotal > 0 ? `<span class="pill ${r.rejected > 0 ? 'pill-danger' : 'pill-warn'}">${faNumber(skippedTotal)}</span>` : faNumber(0)}</td>
                            <td>${faNumber(r.before)}</td>
                            <td><strong>${faNumber(r.after)}</strong></td>
                          </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                  ${
                    (lastMigrationReport.unmappedBuckets || []).length
                      ? `<p class="small muted mt-2">
                          بخش‌های ذخیره‌شده در آرشیو (legacyArchive): ${esc(lastMigrationReport.unmappedBuckets.map((b) => `${b.key} (${faNumber(b.inFile)})`).join(' · '))}
                        </p>`
                      : ''
                  }
                  ${buildNotImportedListHtml(lastMigrationReport.notImported || lastMigrationReport.rejected, 'legacy-mig-dl-rejected', false)}
                  <div class="tool-btn-grid-2 mt-2">
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-dl-report">دانلود گزارش کامل (JSON)</button>
                    <button type="button" class="btn btn-sm btn-lg-eq" id="legacy-mig-clear-report">بستن گزارش</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </details>

      <!-- ۴. بایگانی و بازگردانی -->
      <details class="tool-acc" data-tool-card="archive" ${isOpen('archive') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🗄️</span>
            <span>بایگانی و بازگردانی</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(totalArchived)} مورد</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="small fw-bold">سفارش‌های بایگانی‌شده (${faNumber(archivedOrders.length)})</div>
          ${
            archivedOrders.length
              ? archivedOrders
                  .map(
                    (o) => `
                <div class="tool-member-row">
                  <div>
                    <strong>#${faNumber(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)}</strong>
                    <div class="small muted">${esc(o.product)} · ${displayJalali(o.date)} · ${formatToman(o.amount)}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-rest-ord="${esc(o.id)}">↩ بازگردانی</button>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">سفارشی در بایگانی نیست.</p>'
          }

          <hr class="divider" />
          <div class="small fw-bold">مشتریان بایگانی‌شده (${faNumber(archivedCustomers.length)})</div>
          ${
            archivedCustomers.length
              ? archivedCustomers
                  .map(
                    (c) => `
                <div class="tool-member-row">
                  <div>
                    <strong>${esc(c.name)}</strong>
                    <div class="small muted mono">${esc(c.phone)} · ${esc(c.city || '—')}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-rest-cus="${esc(c.id)}">↩ بازگردانی</button>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">مشتری در بایگانی نیست.</p>'
          }
        </div>
      </details>

      ${secHead('👥', 'تیم، دسترسی‌ها و امنیت')}

      <!-- ۵. اعضا و دسترسی‌ها (الگوی ساده و منظم مرجع) -->
      <details class="tool-acc" data-tool-card="perms" ${isOpen('perms') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">👥</span>
            <span>اعضا و دسترسی‌ها</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(usersList.length)} عضو</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="perm-legend">
            <span class="perm-legend-pill">🌐 عمومی: سفارش‌ها، ارسال و بسته‌بندی</span>
            <span class="perm-legend-pill is-priv">🔒 خصوصی: مشتریان، تماس‌ها، CRM و حسابداری</span>
          </div>
          <p class="small muted">
            هر عضو فقط بخش‌هایی را می‌بیند که برایش باز کرده‌اید. برای تنظیم یا تغییر، روی «ویرایش دسترسی» بزنید.
          </p>

          <div class="member-card-list">
            ${usersList
              .map((u) => {
                const isSelf = isSameOperatorUser(u, state);
                const rKey = normalizeRoleKey(u.roleKey);
                const isMemberAdmin = rKey === 'admin';
                const hasPriv = Boolean(
                  u.canViewPrivate ||
                    (Array.isArray(u.sections) && u.sections.includes('priv')) ||
                    isMemberAdmin
                );
                const secCount = countUserActiveSections(u);
                const jobLabel = getUserJobLabel(u);

                return `
                  <article class="member-card ${u.active === false ? 'is-inactive' : ''}">
                    <div class="member-card-top">
                      <div class="member-info">
                        <div class="member-name-row">
                          <strong>${esc(u.name)}</strong>
                          <span class="member-job">· ${esc(jobLabel)}</span>
                          ${isSelf ? '<span class="pill pill-info">شما</span>' : ''}
                          ${u.active === false ? '<span class="pill pill-bad">غیرفعال</span>' : ''}
                        </div>
                        ${u.email ? `<div class="member-email ltr">${esc(u.email)}</div>` : ''}
                      </div>

                      <div class="member-badges">
                        ${
                          isMemberAdmin
                            ? '<span class="pill pill-gold">👑 مدیر کل · همه‌چیز</span>'
                            : `
                              <span class="pill pill-muted">${faNumber(secCount)} بخش</span>
                              <span class="pill ${hasPriv ? 'pill-gold' : 'pill-muted'}">${hasPriv ? '🔒 خصوصی' : '🌐 فقط عمومی'}</span>
                            `
                        }
                      </div>
                    </div>

                    ${
                      isAdmin && !isSelf
                        ? `<button type="button" class="btn btn-gold btn-lg-eq member-edit-btn" data-usr-perms="${esc(u.id)}">ویرایش دسترسی ‹</button>`
                        : ''
                    }
                  </article>`;
              })
              .join('')}
          </div>

          ${
            isAdmin
              ? '<button type="button" class="btn btn-lg-eq member-add-btn" id="usr-add-btn">＋ افزودن عضو جدید</button>'
              : '<p class="small muted">تغییر دسترسی اعضا فقط برای مدیر کل فعال است.</p>'
          }
        </div>
      </details>

      <!-- ۶. نام و نقش شما -->
      <details class="tool-acc" data-tool-card="role" ${isOpen('role') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">👤</span>
            <span>نام و نقش شما</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${esc(state.settings.operatorName || 'همکار')} · ${esc(activeRoleLabel)}</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="field">
            <label for="op-name-in">نام شما (در ثبت سفارش و تماس نشان داده می‌شود)</label>
            <input class="input" id="op-name-in" value="${esc(state.settings.operatorName || '')}" />
          </div>
          <div class="field">
            <label for="role-select">نقش فعال شما</label>
            <select class="select" id="role-select" ${isAuthed ? 'disabled' : ''}>
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}" ${normalizeRoleKey(state.settings.activeRoleKey) === k ? 'selected' : ''}>${esc(p.label)}</option>`)
                .join('')}
            </select>
            ${isAuthed ? '<span class="small muted">در حالت متصل به سرور، نقش هر نفر توسط مدیر تعیین می‌شود.</span>' : ''}
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="save-identity-btn">ذخیره</button>
        </div>
      </details>

      <!-- ۷. گزارش فعالیت‌ها -->
      <details class="tool-acc" data-tool-card="audit" ${isOpen('audit') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📜</span>
            <span>گزارش فعالیت‌ها</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.auditLog.length)} ثبت</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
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
        </div>
      </details>

      ${secHead('🧩', 'قالب‌ها، فهرست‌ها و تنظیمات برنامه')}

      <!-- ۸. قالب‌های پیام آماده -->
      <details class="tool-acc" data-tool-card="templates" ${isOpen('templates') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📝</span>
            <span>قالب‌های پیام آماده</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.templates.length)} قالب</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="toolbar justify-end">
            <button type="button" class="btn btn-primary btn-sm" id="tpl-add-btn">＋ قالب جدید</button>
          </div>
          <div class="stack">
            ${state.templates
              .map(
                (t) => `
              <div class="order-card">
                <div class="order-card-top">
                  <strong>${esc(t.title)}</strong>
                  <div class="toolbar">
                    <button type="button" class="btn btn-sm" data-tpl-edit="${esc(t.id)}">ویرایش</button>
                    <button type="button" class="btn btn-sm btn-danger" data-tpl-del="${esc(t.id)}">حذف</button>
                  </div>
                </div>
                <p class="small muted">${esc(t.body)}</p>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </details>

      <!-- ۹. فهرست‌های پایه -->
      <details class="tool-acc" data-tool-card="lists" ${isOpen('lists') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">📋</span>
            <span>فهرست‌های پایه فروشگاه</span>
          </span>
          <span class="tool-acc-end">
            <span class="tool-status">${faNumber(state.lists.sellers.length)} فروشنده · ${faNumber(state.lists.colors.length)} رنگ</span>
            <span class="tool-acc-chev" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="tool-acc-body">
          <div class="field">
            <label for="list-sellers">فروشندگان (با ویرگول جدا کنید)</label>
            <input class="input" id="list-sellers" value="${esc(state.lists.sellers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-suppliers">تأمین‌کنندگان (با ویرگول جدا کنید)</label>
            <input class="input" id="list-suppliers" value="${esc(state.lists.suppliers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-match-sups">تأمین‌کنندگان مجاز برای تطبیق رسید پستی</label>
            <input class="input" id="list-match-sups" value="${esc(eligibleSuppliers.join('، '))}" />
          </div>
          <div class="field">
            <label for="list-colors">رنگ‌های چرم (با ویرگول جدا کنید)</label>
            <input class="input" id="list-colors" value="${esc(state.lists.colors.join('، '))}" />
          </div>
          <button type="button" class="btn btn-primary btn-lg-eq" id="save-lists-btn">ذخیره</button>
        </div>
      </details>

      <!-- ۱۰. هشدارها و دکمه سریع -->
      <details class="tool-acc" data-tool-card="alerts" ${isOpen('alerts') ? 'open' : ''}>
        <summary class="tool-acc-head">
          <span class="tool-acc-title">
            <span class="tool-acc-icon" aria-hidden="true">🔔</span>
            <span>هشدارها و دکمه سریع</span>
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
              <input type="number" class="input ltr" id="lapsed-days-in" min="7" max="730" value="${esc(state.settings.lapsedBuyerDays || 60)}" />
            </div>
          </div>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-primary btn-lg-eq" id="save-ux-btn">ذخیره</button>
            <button type="button" class="btn btn-gold btn-lg-eq" id="open-widget-settings-btn">✨ تنظیمات ویجت من</button>
          </div>
        </div>
      </details>
    </div>
  `;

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

  // تغییر روش ذخیره (آفلاین / سرور)
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    root.querySelector('#grp-rest-url').hidden = val !== 'rest';
  });

  root.querySelector('#bk-fill-self')?.addEventListener('click', () => {
    const inp = root.querySelector('#bk-rest-url');
    if (inp) inp.value = '/api/v1';
  });

  // ذخیره تنظیمات اتصال
  root.querySelector('#backend-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    ctx.store.update((s) => {
      s.settings.backendMode = modeSel.value === 'rest' ? 'rest' : 'local';
      s.settings.domesticBaseUrl = cleanText(root.querySelector('#bk-rest-url').value, 200) || '/api/v1';
    }, `تغییر روش ذخیره اطلاعات به ${modeSel.value === 'rest' ? 'سرور فروشگاه' : 'دستگاه'}`);
    showToast('تنظیمات اتصال ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
  });

  // تست اتصال، ارسال، دریافت، پشتیبان سرور
  root.querySelector('#bk-test-btn')?.addEventListener('click', async () => {
    const res = await getActiveAdapter().healthCheck();
    showToast(res.message, res.ok ? 'ok' : 'warn');
    ctx.actions.refreshConnectionBadge();
  });
  root.querySelector('#bk-pull-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().pull();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در دریافت: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-push-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().push();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در ارسال: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-server-backup')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.createServerBackup) {
        showToast('پشتیبان سرور فقط در حالت متصل به سرور در دسترس است.', 'warn');
        return;
      }
      const res = await adapter.createServerBackup();
      showToast(res.message || 'نسخه پشتیبان روی سرور ذخیره شد.', 'ok');
    } catch (err) {
      showToast(`خطا در پشتیبان سرور: ${err.message}`, 'bad');
    }
  });

  root.querySelector('#bk-supabase-btn')?.addEventListener('click', () => {
    openSupabaseCustomerSyncModal(ctx);
  });

  // ورود و خروج سرور
  root.querySelector('#auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = root.querySelector('#auth-email')?.value.trim();
    const pass = root.querySelector('#auth-pass')?.value;
    if (!email || !pass) return;
    try {
      await getActiveAdapter().login(email, pass);
      showToast('ورود به سرور با موفقیت انجام شد.', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(`ورود ناموفق: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#auth-logout-btn')?.addEventListener('click', () => {
    sessionStore.clear();
    showToast('از حساب سرور خارج شدید.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderToolsView(root, ctx);
  });

  // نام و نقش فعال
  root.querySelector('#save-identity-btn')?.addEventListener('click', () => {
    const opName = cleanText(root.querySelector('#op-name-in').value, 60) || 'کاربر';
    const roleKey = root.querySelector('#role-select').value;
    ctx.store.update((s) => {
      s.settings.operatorName = opName;
      if (!sessionStore.isAuthenticated()) {
        s.settings.activeRoleKey = roleKey;
      }
    }, `به‌روزرسانی نام و نقش (${opName})`);
    showToast('نام و نقش شما ذخیره شد.', 'ok');
  });

  // افزودن عضو جدید
  root.querySelector('#usr-add-btn')?.addEventListener('click', () => {
    if (!isAdmin) return;
    openDialog({
      title: 'افزودن عضو جدید',
      html: `
        <form id="usr-form" class="view-container gap-sm">
          <div class="field"><label for="uf-name">نام عضو *</label><input class="input" id="uf-name" required placeholder="مثلاً علی" /></div>
          <div class="field"><label for="uf-job">شغل یا سمت</label><input class="input" id="uf-job" placeholder="مثلاً اپراتور فروش یا حسابدار" /></div>
          <div class="field"><label for="uf-email">ایمیل (اختیاری)</label><input class="input ltr" id="uf-email" type="email" placeholder="staff@domain.ir" /></div>
          <div class="field">
            <label for="uf-role">الگوی اولیه دسترسی</label>
            <select class="select" id="uf-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <label class="tool-toggle">
            <span>دسترسی به اطلاعات خصوصی (مشتریان، CRM و حسابداری)</span>
            <input type="checkbox" id="uf-priv" />
          </label>
          <div class="tool-btn-grid-2">
            <button type="button" class="btn btn-lg-eq" id="uf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary btn-lg-eq">افزودن و تنظیم دسترسی</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#uf-cancel')?.addEventListener('click', close);
        body.querySelector('#usr-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const name = cleanText(body.querySelector('#uf-name').value, 60);
          if (!name) return;
          const job = cleanText(body.querySelector('#uf-job').value, 60);
          const email = cleanText(body.querySelector('#uf-email').value, 120).toLowerCase();
          const roleKey = normalizeRoleKey(body.querySelector('#uf-role').value);
          const canViewPrivate = body.querySelector('#uf-priv').checked || roleKey === 'admin' || roleKey === 'accountant';
          const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.operator;
          const sections = Array.from(new Set([...(preset.sections || ['o', 'v2', 'w1']), ...(canViewPrivate ? ['priv'] : [])]));
          const newUser = {
            id: uid('usr'),
            name,
            job: job || getUserJobLabel({ roleKey }),
            email,
            roleKey,
            canViewPrivate,
            sections,
            permissions: [...(preset.permissions || [])],
            active: true,
          };
          ctx.store.update((s) => {
            if (!Array.isArray(s.users)) s.users = [];
            s.users.push(newUser);
            if (!s.lists.sellers.includes(name)) s.lists.sellers.push(name);
          }, `افزودن عضو جدید: ${name}`);
          getActiveAdapter().saveTeamUsers?.(ctx.store.getState().users).catch(() => {});
          close();
          showToast('عضو جدید اضافه شد.', 'ok');
          openUserPermsModal(ctx, newUser);
        });
      },
    });
  });

  // باز کردن صفحه ویرایش دسترسی یک عضو
  root.querySelectorAll('[data-usr-perms]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const u = (state.users || []).find((x) => x.id === btn.dataset.usrPerms);
      if (u) openUserPermsModal(ctx, u);
    });
  });

  // انتقال از پشتیبان نسخه قدیمی (تکه‌تکه، کامل، با پیش‌نمایش و گزارش قبل و بعد)
  const updateMigrationProgressUi = (info) => {
    migrationProgress = info;
    const box = root.querySelector('#legacy-mig-progress');
    if (box) box.hidden = false;
    const lbl = root.querySelector('#legacy-mig-progress-label');
    if (lbl && info?.label) lbl.textContent = info.label;
    const pctEl = root.querySelector('#legacy-mig-progress-pct');
    const pct = Math.max(0, Math.min(100, Number(info?.pct) || 0));
    if (pctEl) pctEl.textContent = `${faNumber(pct)}٪`;
    const bar = root.querySelector('#legacy-mig-progress-bar');
    if (bar) bar.style.width = `${pct}%`;
  };

  const migInput = root.querySelector('#legacy-mig-file');
  root.querySelector('#legacy-mig-pick')?.addEventListener('click', () => {
    if (migrationBusy) return;
    migInput?.click();
  });
  migInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    migInput.value = '';
    if (!file || migrationBusy) return;
    if (file.size > 30 * 1024 * 1024) {
      showToast('حجم فایل پشتیبان نباید بیش از ۳۰ مگابایت باشد.', 'bad');
      return;
    }
    migrationBusy = true;
    lastMigrationReport = null;
    pendingMigrationPreview = null;
    pendingMigrationFileName = file.name;
    pendingMigrationFileSize = file.size;
    migrationProgress = { label: 'در حال خواندن فایل پشتیبان...', pct: 2 };
    openToolCards.add('migration');
    renderToolsView(root, ctx);

    try {
      const text = await file.text();
      pendingMigrationPreview = await previewLegacyBackupMigrationAsync(text, ctx.store.getState(), {
        onProgress: updateMigrationProgressUi,
      });
    } catch (err) {
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      showToast(err.message || 'خطا در خواندن فایل پشتیبان.', 'bad');
    } finally {
      migrationBusy = false;
      migrationProgress = null;
      renderToolsView(root, ctx);
    }
  });

  root.querySelector('#legacy-mig-cancel')?.addEventListener('click', () => {
    if (migrationBusy) return;
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    pendingMigrationFileSize = 0;
    renderToolsView(root, ctx);
  });

  root.querySelector('#legacy-mig-commit')?.addEventListener('click', async () => {
    if (!pendingMigrationPreview || migrationBusy) return;
    const previewToCommit = pendingMigrationPreview;
    const fileNameToCommit = pendingMigrationFileName;
    migrationBusy = true;
    migrationProgress = { label: 'در حال آماده‌سازی انتقال...', pct: 3 };
    openToolCards.add('migration');
    renderToolsView(root, ctx);

    try {
      const curSettings = ctx.store.getState().settings || {};
      const canAutoPush = curSettings.backendMode === 'rest' && sessionStore.isAuthenticated();
      const res = await commitLegacyBackupMigration(previewToCommit, ctx, {
        onProgress: updateMigrationProgressUi,
        fileName: fileNameToCommit,
        autoPush: canAutoPush,
        pushFn: canAutoPush ? () => getActiveAdapter().push() : null,
      });
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      lastMigrationReport = res;
      showToast(
        `انتقال کامل شد: ${faNumber(res.importedOrders)} سفارش، ${faNumber(res.importedShips)} مرسوله، ${faNumber(res.importedCalls)} تماس و داده‌های CRM وارد شد.`,
        'ok'
      );
    } catch (err) {
      showToast(err.message || 'خطا در انتقال اطلاعات.', 'bad');
    } finally {
      migrationBusy = false;
      migrationProgress = null;
      renderToolsView(root, ctx);
    }
  });

  root.querySelector('#legacy-mig-rollback')?.addEventListener('click', async () => {
    if (migrationBusy) return;
    const ok = await rollbackLegacyBackupMigration(ctx);
    if (ok) {
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      pendingMigrationFileSize = 0;
      lastMigrationReport = null;
    }
    showToast(
      ok ? 'تمام اطلاعات (سفارش‌ها، تماس‌ها، CRM و آرشیو) به وضعیت قبل از انتقال برگشت داده شد.' : 'نسخه برگشت یافت نشد.',
      ok ? 'ok' : 'warn'
    );
    renderToolsView(root, ctx);
  });

  root.querySelector('#legacy-mig-dl-rejected')?.addEventListener('click', () => {
    const items =
      pendingMigrationPreview?.notImported ||
      pendingMigrationPreview?.rejected ||
      lastMigrationReport?.notImported ||
      lastMigrationReport?.rejected ||
      [];
    if (!items.length) return;
    downloadBlob(
      `emperor-migration-not-imported-${Date.now()}.json`,
      JSON.stringify({ count: items.length, items }, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('فهرست کامل موارد واردنشده دانلود شد.', 'ok');
  });

  root.querySelector('#legacy-mig-dl-report')?.addEventListener('click', () => {
    if (!lastMigrationReport) return;
    downloadBlob(
      `emperor-migration-report-${Date.now()}.json`,
      JSON.stringify(lastMigrationReport, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('گزارش کامل انتقال دانلود شد.', 'ok');
  });

  root.querySelector('#legacy-mig-clear-report')?.addEventListener('click', () => {
    lastMigrationReport = null;
    renderToolsView(root, ctx);
  });

  // بازگردانی نسخه‌های محلی (با پشتیبانی از بازگردانی همزمان CRM و متادیتا در اسنپ‌شات انتقال)
  root.querySelectorAll('[data-snap-restore]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await ctx.store.restoreSnapshot(btn.dataset.snapRestore, {
        onExtra(extra) {
          if (extra?.crmData) crmRepo.importSnapshot(extra.crmData, { merge: false });
          if (extra?.ordersMeta) ordersMetaRepo.importSnapshot(extra.ordersMeta, { merge: false });
        },
      });
      showToast(ok ? 'نسخه پشتیبان با موفقیت بازگردانی شد.' : 'بازگردانی ناموفق بود.', ok ? 'ok' : 'bad');
    });
  });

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
      const lapsedVal = Math.max(7, Math.min(730, Number(root.querySelector('#lapsed-days-in')?.value) || 60));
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
        body.querySelector('#tf-cancel')?.addEventListener('click', close);
        body.querySelector('#tpl-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#tf-title').value, 80);
          const tplBody = cleanText(body.querySelector('#tf-body').value, 800);
          if (!title || !tplBody) return;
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

  // بازگردانی از بایگانی
  root.querySelectorAll('[data-rest-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restOrd;
      ordersMetaRepo.setArchived(id, false, state.settings.operatorName);
      ctx.store.update((s) => {
        const o = s.orders.find((x) => x.id === id);
        if (o) o.archived = false;
      }, 'بازگردانی سفارش از بایگانی');
      showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-rest-cus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restCus;
      ctx.store.update((s) => {
        const c = s.customers.find((x) => x.id === id);
        if (c) c.archived = false;
      }, 'بازگردانی مشتری از بایگانی');
      showToast('مشتری از بایگانی بازگردانی شد.', 'ok');
    });
  });

  // پشتیبان‌گیری
  root.querySelector('#bk-snap-now')?.addEventListener('click', async () => {
    const ok = await ctx.store.saveSnapshot();
    showToast(ok ? 'نسخه پشتیبان روی همین دستگاه ذخیره شد.' : 'ذخیره نسخه روی دستگاه ممکن نشد.', ok ? 'ok' : 'warn');
    renderToolsView(root, ctx);
  });
  root.querySelector('#bk-dl-json')?.addEventListener('click', () => {
    exportFullBackupJson(ctx.store.getState());
    showToast('فایل پشتیبان دانلود شد.', 'ok');
  });
  root.querySelector('#bk-up-json')?.addEventListener('click', () => {
    const fileInput = document.getElementById('global-file-json');
    if (!fileInput) return;
    fileInput.addEventListener(
      'change',
      async (ev) => {
        const file = ev.target.files?.[0];
        fileInput.value = '';
        if (!file) return;
        if (file.size > 20 * 1024 * 1024) {
          showToast('حجم فایل پشتیبان نباید بیش از ۲۰ مگابایت باشد.', 'bad');
          return;
        }
        try {
          const text = await file.text();
          const parsed = parseBackupJson(text);
          await ctx.store.saveSnapshot('pre-restore');
          ctx.store.replaceAll(parsed, `بازیابی پشتیبان از فایل ${file.name}`);
          showToast('پشتیبان با موفقیت بازیابی شد.', 'ok');
        } catch (err) {
          showToast(err.message, 'bad');
        }
      },
      { once: true }
    );
    fileInput.click();
  });

  // فهرست‌های پایه
  root.querySelector('#save-lists-btn')?.addEventListener('click', () => {
    const splitList = (val) =>
      String(val || '')
        .split(/[،,]+/)
        .map((x) => cleanText(x, 40))
        .filter(Boolean);
    const matchSups = splitList(root.querySelector('#list-match-sups').value);
    if (matchSups.length) {
      ordersMetaRepo.setMatchEligibleSuppliers(matchSups);
    }
    ctx.store.update((s) => {
      const sellers = splitList(root.querySelector('#list-sellers').value);
      const suppliers = splitList(root.querySelector('#list-suppliers').value);
      const colors = splitList(root.querySelector('#list-colors').value);
      if (sellers.length) s.lists.sellers = sellers;
      if (suppliers.length) s.lists.suppliers = suppliers;
      if (colors.length) s.lists.colors = colors;
    }, 'به‌روزرسانی فهرست‌های پایه فروشگاه');
    showToast('فهرست‌ها ذخیره شدند.', 'ok');
  });

  // باز کردن تنظیمات ویجت من از بخش ابزارها
  root.querySelector('#open-widget-settings-btn')?.addEventListener('click', () => {
    ctx.actions.openWidgetSettings?.();
  });
}
