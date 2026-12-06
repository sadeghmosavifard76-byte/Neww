/**
 * موتور سازماندهی هوشمند تماس‌های ورودی/خروجی و پیامک‌ها (شخصی و بخش‌های کاری)
 *
 * ویژگی‌ها:
 * - تفکیک یک‌کلیکی «شخصی» و «کاری» با یادگیری خودکار شماره مخاطب
 * - تقسیم‌بندی پیام‌ها و تماس‌های کاری به بخش‌های قابل تنظیم (فروش، ارسال، تأمین، مالی، پشتیبانی + بخش‌های سفارشی)
 * - خواندن و تطبیق نام مخاطب از دفترچه مخاطبین واردشده (vCard/CSV/انتخابگر مخاطب اندروید) + مشتریان CRM
 * - ورود گروهی تماس‌ها و پیامک‌ها از CSV/اکسل یا فایل XML پشتیبان پیامک و تماس
 */

import { cleanText, safeJsonParse, uid } from './security.js';
import { toLatinDigits, toJalaliISO, normalizePersian } from './jalali.js';
import { toCanonicalPhone, formatDisplayPhone } from './crmEngine.js';

export const COMMS_STORAGE_KEY = 'emperor_comms_organizer_v1';

export const DEFAULT_WORK_SECTIONS = Object.freeze([
  { id: 'sales', label: 'فروش و سفارش‌ها', icon: '🛍️', builtIn: true },
  { id: 'shipping', label: 'ارسال و پست', icon: '📦', builtIn: true },
  { id: 'suppliers', label: 'تأمین و کارگاه', icon: '🧵', builtIn: true },
  { id: 'finance', label: 'مالی و حسابداری', icon: '💰', builtIn: true },
  { id: 'support', label: 'پشتیبانی و VIP', icon: '👑', builtIn: true },
]);

function readStorageRaw(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageRaw(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // ignore quota errors
  }
}

export function createDefaultCommsState() {
  return {
    version: 1,
    workSections: DEFAULT_WORK_SECTIONS.map((s) => ({ ...s })),
    contactBook: {}, // { [canonPhone]: { name, scope: 'work'|'personal', workSection, source, updatedAt } }
    items: [], // [{ id, kind:'sms'|'call', direction:'inbound'|'outbound', phone, contactName, body, date, time, ts, durationSec, missed, scope, workSection, source, archived }]
    callOverrides: {}, // { [externalCallId]: { scope, workSection, contactName } }
  };
}

let memoryFallback = null;

function normalizeCommsState(raw) {
  const base = createDefaultCommsState();
  if (!raw || typeof raw !== 'object') return base;
  const sections =
    Array.isArray(raw.workSections) && raw.workSections.length
      ? raw.workSections
          .filter((s) => s && s.id && s.label)
          .map((s) => ({
            id: cleanText(s.id, 40),
            label: cleanText(s.label, 50),
            icon: cleanText(s.icon || '📁', 8) || '📁',
            builtIn: Boolean(s.builtIn),
          }))
      : base.workSections;

  return {
    version: 1,
    workSections: sections,
    contactBook: raw.contactBook && typeof raw.contactBook === 'object' ? raw.contactBook : {},
    items: Array.isArray(raw.items) ? raw.items : [],
    callOverrides: raw.callOverrides && typeof raw.callOverrides === 'object' ? raw.callOverrides : {},
  };
}

export const commsRepo = {
  getData() {
    const raw = readStorageRaw(COMMS_STORAGE_KEY);
    if (raw) {
      const parsed = safeJsonParse(raw, null);
      memoryFallback = normalizeCommsState(parsed);
      return memoryFallback;
    }
    if (!memoryFallback) memoryFallback = createDefaultCommsState();
    return memoryFallback;
  },

  save(data) {
    memoryFallback = normalizeCommsState(data);
    writeStorageRaw(COMMS_STORAGE_KEY, JSON.stringify(memoryFallback));
    return memoryFallback;
  },

  mutate(mutator) {
    const data = this.getData();
    mutator(data);
    return this.save(data);
  },

  reset() {
    memoryFallback = createDefaultCommsState();
    writeStorageRaw(COMMS_STORAGE_KEY, JSON.stringify(memoryFallback));
    return memoryFallback;
  },
};

/**
 * تشخیص خودکار بخش کاری پیشنهادی بر اساس متن پیامک یا خلاصه تماس
 */
export function suggestWorkSection(text = '', sections = DEFAULT_WORK_SECTIONS) {
  const norm = normalizePersian(text);
  const has = (id) => sections.some((s) => s.id === id);
  if (/(کد رهگیری|رهگیری|بارکد|پست|تیپاکس|ارسال|بسته|تحویل|پیک)/.test(norm) && has('shipping')) {
    return 'shipping';
  }
  if (/(واریز|کارت به کارت|بیعانه|فاکتور|مبلغ|حساب|تومان|ریال|تسویه|اسنپ پی)/.test(norm) && has('finance')) {
    return 'finance';
  }
  if (/(کارگاه|چرم|تامین|زیره|دوخت|قالب|تولید|سفارش کارگاه)/.test(norm) && has('suppliers')) {
    return 'suppliers';
  }
  if (/(تعویض|مرجوعی|شکایت|ناراضی|پشتیبانی|گارانتی|تعمیر|سایز بزرگ|سایز کوچک)/.test(norm) && has('support')) {
    return 'support';
  }
  return sections[0]?.id || 'sales';
}

/**
 * جستجو و خواندن نام و وضعیت مخاطب از:
 * ۱) دفترچه مخاطبین واردشده یا انتخاب‌شده از گوشی
 * ۲) مشتریان و سفارش‌های CRM امپراطور چرم
 */
export function resolveContactInfo(rawPhone, storeState, crmData, commsData) {
  const canon = toCanonicalPhone(rawPhone);
  const displayPhone = canon ? formatDisplayPhone(canon) : cleanText(String(rawPhone || ''), 24);
  if (!canon) {
    return {
      canon: '',
      displayPhone: displayPhone || 'ناشناس',
      name: displayPhone || 'مخاطب ناشناس',
      hasContactName: false,
      isCustomer: false,
      scope: 'work',
      workSection: commsData?.workSections?.[0]?.id || 'sales',
      sourceLabel: 'ناشناس',
    };
  }

  const bookEntry = commsData?.contactBook?.[canon] || null;
  let customerName = '';
  let isCustomer = false;

  const cx = crmData?.cx?.[canon];
  if (cx && cx.name) {
    customerName = cx.name;
    isCustomer = true;
  }
  if (!customerName && storeState?.customers) {
    const cus = storeState.customers.find((c) => toCanonicalPhone(c.phone) === canon);
    if (cus) {
      isCustomer = true;
      if (cus.name) customerName = cus.name;
    }
  }
  if (!customerName && storeState?.orders) {
    const ord = storeState.orders.find((o) => !o.archived && toCanonicalPhone(o.phone) === canon);
    if (ord) {
      isCustomer = true;
      if (ord.customerName) customerName = ord.customerName;
    }
  }

  const resolvedName = cleanText(bookEntry?.name || customerName, 80);
  const defaultSection = commsData?.workSections?.[0]?.id || 'sales';

  return {
    canon,
    displayPhone,
    name: resolvedName || displayPhone,
    hasContactName: Boolean(resolvedName),
    isCustomer,
    scope: bookEntry?.scope === 'personal' ? 'personal' : 'work',
    workSection: bookEntry?.workSection || defaultSection,
    sourceLabel: bookEntry?.name
      ? isCustomer
        ? 'مخاطب گوشی + مشتری'
        : 'مخاطب گوشی'
      : isCustomer
        ? 'مشتری CRM'
        : 'شماره جدید',
  };
}

/**
 * ذخیره/به‌روزرسانی مخاطب در دفترچه هوشمند (همراه با قانون شخصی یا کاری)
 */
export function upsertContactRule(rawPhone, { name, scope, workSection, source = 'manual' } = {}) {
  const canon = toCanonicalPhone(rawPhone);
  if (!canon) return null;
  let saved = null;
  commsRepo.mutate((d) => {
    const prev = d.contactBook[canon] || {};
    saved = {
      name: cleanText(name || prev.name || '', 80),
      scope: scope === 'personal' ? 'personal' : scope === 'work' ? 'work' : prev.scope || 'work',
      workSection: cleanText(workSection || prev.workSection || d.workSections[0]?.id || 'sales', 40),
      source: source || prev.source || 'manual',
      updatedAt: Date.now(),
    };
    d.contactBook[canon] = saved;
  });
  return { canon, ...saved };
}

/**
 * ثبت یک تماس یا پیامک جدید در سازمان‌دهنده
 */
export function addCommsItem(payload, storeState = null, crmData = null) {
  const data = commsRepo.getData();
  const canon = toCanonicalPhone(payload.phone);
  const rawPhone = cleanText(String(payload.phone || ''), 28);
  const contactInfo = resolveContactInfo(canon || rawPhone, storeState, crmData, data);
  const now = new Date();
  const body = cleanText(payload.body || '', 1200);
  const contactName = cleanText(payload.contactName || (contactInfo.hasContactName ? contactInfo.name : ''), 80);

  const scope =
    payload.scope === 'personal' || payload.scope === 'work'
      ? payload.scope
      : contactInfo.scope;
  const workSection =
    cleanText(payload.workSection || '', 40) ||
    (contactInfo.scope === 'work' && data.contactBook[canon]?.workSection
      ? data.contactBook[canon].workSection
      : suggestWorkSection(body, data.workSections));

  const item = {
    id: uid('comm'),
    kind: payload.kind === 'call' ? 'call' : 'sms',
    direction: payload.direction === 'outbound' ? 'outbound' : 'inbound',
    phone: canon || rawPhone,
    displayPhone: canon ? formatDisplayPhone(canon) : rawPhone || 'نامشخص',
    contactName: contactName || contactInfo.displayPhone,
    body,
    date: cleanText(payload.date || toJalaliISO(now), 16),
    time:
      cleanText(payload.time || '', 10) ||
      `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    ts: Number(payload.ts) || now.getTime(),
    durationSec: Math.max(0, Math.round(Number(payload.durationSec) || 0)),
    missed: Boolean(payload.missed),
    scope,
    workSection,
    source: cleanText(payload.source || 'manual', 24),
    archived: false,
  };

  commsRepo.mutate((d) => {
    d.items.unshift(item);
    if (canon && contactName && !d.contactBook[canon]?.name) {
      d.contactBook[canon] = {
        name: contactName,
        scope,
        workSection,
        source: item.source,
        updatedAt: Date.now(),
      };
    }
  });
  return item;
}

/**
 * تفکیک یک‌کلیکی:
 * - انتقال به «شخصی‌ها» یا نگه‌داشتن/انتقال به «کاری» + انتخاب بخش کاری
 * - وقتی rememberContact = true باشد، تمام پیام‌ها و تماس‌های همان مخاطب نیز یکجا مرتب می‌شوند
 */
export function classifyCommsItem(itemId, { scope, workSection, rememberContact = true, phone = '', contactName = '' } = {}) {
  const canon = toCanonicalPhone(phone);
  commsRepo.mutate((d) => {
    const targetScope = scope === 'personal' ? 'personal' : 'work';
    const validSection =
      cleanText(workSection || '', 40) || d.workSections[0]?.id || 'sales';

    // ۱) به‌روزرسانی خود آیتم در لیست پیامک/تماس
    const direct = d.items.find((x) => x.id === itemId);
    const resolvedCanon = canon || (direct ? toCanonicalPhone(direct.phone) : '');
    if (direct) {
      direct.scope = targetScope;
      if (targetScope === 'work') direct.workSection = validSection;
      if (contactName) direct.contactName = cleanText(contactName, 80);
    } else if (itemId) {
      // تماس موجود در CRM یا PBX که از طریق callOverrides مدیریت می‌شود
      d.callOverrides[itemId] = {
        ...(d.callOverrides[itemId] || {}),
        scope: targetScope,
        workSection: validSection,
        contactName: contactName ? cleanText(contactName, 80) : d.callOverrides[itemId]?.contactName || '',
      };
    }

    // ۲) یادگیری قانون مخاطب برای دفعات بعد و مرتب‌سازی هم‌زمان آیتم‌های همان شماره
    if (rememberContact && resolvedCanon) {
      const prev = d.contactBook[resolvedCanon] || {};
      d.contactBook[resolvedCanon] = {
        name: cleanText(contactName || direct?.contactName || prev.name || '', 80),
        scope: targetScope,
        workSection: targetScope === 'work' ? validSection : prev.workSection || validSection,
        source: prev.source || 'rule',
        updatedAt: Date.now(),
      };
      for (const row of d.items) {
        if (toCanonicalPhone(row.phone) === resolvedCanon) {
          row.scope = targetScope;
          if (targetScope === 'work') row.workSection = validSection;
        }
      }
    }
  });
}

/**
 * افزودن بخش کاری جدید (مثلاً «تبلیغات»، «سفارش عمده»، «همکاران»)
 */
export function addWorkSection(label, icon = '📁') {
  const cleanLabel = cleanText(label, 40);
  if (!cleanLabel) return null;
  let created = null;
  commsRepo.mutate((d) => {
    const exists = d.workSections.find((s) => normalizePersian(s.label) === normalizePersian(cleanLabel));
    if (exists) {
      created = exists;
      return;
    }
    created = {
      id: `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      label: cleanLabel,
      icon: cleanText(icon || '📁', 8) || '📁',
      builtIn: false,
    };
    d.workSections.push(created);
  });
  return created;
}

/**
 * حذف بخش کاری سفارشی (آیتم‌های آن به اولین بخش کاری منتقل می‌شوند تا هیچ داده‌ای گم نشود)
 */
export function removeWorkSection(sectionId) {
  let removed = false;
  commsRepo.mutate((d) => {
    const target = d.workSections.find((s) => s.id === sectionId);
    if (!target || target.builtIn || d.workSections.length <= 1) return;
    d.workSections = d.workSections.filter((s) => s.id !== sectionId);
    const fallbackId = d.workSections[0].id;
    for (const item of d.items) {
      if (item.workSection === sectionId) item.workSection = fallbackId;
    }
    for (const key of Object.keys(d.contactBook)) {
      if (d.contactBook[key].workSection === sectionId) d.contactBook[key].workSection = fallbackId;
    }
    for (const key of Object.keys(d.callOverrides)) {
      if (d.callOverrides[key].workSection === sectionId) d.callOverrides[key].workSection = fallbackId;
    }
    removed = true;
  });
  return removed;
}

/**
 * ساخت فید یکپارچه همه تماس‌های ورودی/خروجی و پیامک‌ها با نام دقیق مخاطب
 */
export function buildUnifiedCommsFeed(storeState, crmData, commsData = commsRepo.getData()) {
  const out = [];
  const defaultSection = commsData.workSections[0]?.id || 'sales';

  // ۱) پیامک‌ها و تماس‌های ثبت‌شده در سازمان‌دهنده
  for (const item of commsData.items) {
    if (item.archived) continue;
    const info = resolveContactInfo(item.phone, storeState, crmData, commsData);
    const book = info.canon ? commsData.contactBook[info.canon] : null;
    const effectiveScope = item.scope || book?.scope || 'work';
    const effectiveSection = item.workSection || book?.workSection || defaultSection;
    out.push({
      ...item,
      canonPhone: info.canon,
      displayPhone: info.displayPhone,
      resolvedName: info.hasContactName ? info.name : item.contactName || info.displayPhone,
      hasContactName: info.hasContactName || Boolean(item.contactName && item.contactName !== info.displayPhone),
      isCustomer: info.isCustomer,
      sourceLabel: info.sourceLabel,
      scope: effectiveScope,
      workSection: effectiveSection,
      origin: 'organizer',
    });
  }

  // ۲) تماس‌های ثبت‌شده در CRM (سفارش/اپراتور)
  for (const c of storeState?.calls || []) {
    const info = resolveContactInfo(c.phone, storeState, crmData, commsData);
    const ov = commsData.callOverrides[c.id];
    const book = info.canon ? commsData.contactBook[info.canon] : null;
    const scope = ov?.scope || book?.scope || 'work';
    const workSection = ov?.workSection || book?.workSection || suggestWorkSection(`${c.topic || ''} ${c.summary || ''}`, commsData.workSections);
    out.push({
      id: c.id,
      kind: 'call',
      direction: c.direction === 'inbound' ? 'inbound' : 'outbound',
      phone: info.canon || c.phone,
      canonPhone: info.canon,
      displayPhone: info.displayPhone,
      contactName: ov?.contactName || c.customerName || info.name,
      resolvedName: info.hasContactName ? info.name : c.customerName || info.displayPhone,
      hasContactName: info.hasContactName || Boolean(c.customerName),
      isCustomer: info.isCustomer,
      sourceLabel: info.sourceLabel,
      body: [c.topic, c.summary || c.result].filter(Boolean).join(' — '),
      date: c.date || '',
      time: c.time || '',
      ts: Number(c.ts) || 0,
      durationSec: Number(c.durationSec) || 0,
      missed: Boolean(c.missed),
      scope,
      workSection,
      origin: 'crm_call',
    });
  }

  // ۳) تماس‌های واردشده از مرکز تلفن (PBX)
  for (const p of crmData?.pbxCalls || []) {
    const info = resolveContactInfo(p.phone, storeState, crmData, commsData);
    const ov = commsData.callOverrides[p.id];
    const book = info.canon ? commsData.contactBook[info.canon] : null;
    const scope = ov?.scope || book?.scope || 'work';
    const workSection = ov?.workSection || book?.workSection || defaultSection;
    out.push({
      id: p.id,
      kind: 'call',
      direction: p.direction === 'outbound' ? 'outbound' : 'inbound',
      phone: info.canon || p.phone,
      canonPhone: info.canon,
      displayPhone: info.displayPhone,
      contactName: ov?.contactName || info.name,
      resolvedName: info.name,
      hasContactName: info.hasContactName,
      isCustomer: info.isCustomer,
      sourceLabel: info.sourceLabel,
      body: p.missed ? 'تماس بی‌پاسخ خط تلفن (PBX)' : `${p.topic || 'تماس خط تلفن'} · ${p.operator || ''}`.trim(),
      date: p.date || '',
      time: p.time || '',
      ts: Number(p.ts) || 0,
      durationSec: Number(p.durationSec) || 0,
      missed: Boolean(p.missed),
      scope,
      workSection,
      origin: 'pbx_call',
    });
  }

  out.sort((a, b) => (b.ts || 0) - (a.ts || 0) || String(b.date).localeCompare(String(a.date)));
  return out;
}

/* ---------- پارسرهای استاندارد مخاطبین (vCard) و پیامک/تماس (CSV/XML) ---------- */

function decodeQuotedPrintableUtf8(str) {
  try {
    const cleaned = String(str || '').replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < cleaned.length; i += 1) {
      if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
        bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(cleaned.charCodeAt(i));
      }
    }
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  } catch {
    return str;
  }
}

/**
 * خواندن فایل مخاطبین گوشی (.vcf / vCard 2.1 / 3.0 / 4.0) شامل نام‌های فارسی Quoted-Printable
 */
export function parseVCardText(vcfText) {
  const unfolded = String(vcfText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n[ \t]/g, '');
  const cards = unfolded.split(/BEGIN:VCARD/i).slice(1);
  const contacts = [];

  for (const card of cards) {
    const lines = card.split('\n');
    let fn = '';
    const phones = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || /^END:VCARD/i.test(line)) continue;
      const sep = line.indexOf(':');
      if (sep < 0) continue;
      const meta = line.slice(0, sep).toUpperCase();
      let val = line.slice(sep + 1).trim();

      if (meta.startsWith('FN')) {
        if (meta.includes('QUOTED-PRINTABLE')) val = decodeQuotedPrintableUtf8(val);
        fn = cleanText(val, 80);
      } else if (meta.startsWith('TEL')) {
        const canon = toCanonicalPhone(val);
        if (canon && !phones.includes(canon)) phones.push(canon);
      }
    }

    if (fn && phones.length) {
      for (const phone of phones) {
        contacts.push({ phone, name: fn });
      }
    }
  }
  return contacts;
}

export function importContactsList(contacts, defaultScope = null) {
  let count = 0;
  commsRepo.mutate((d) => {
    for (const c of contacts) {
      const canon = toCanonicalPhone(c.phone);
      const name = cleanText(c.name, 80);
      if (!canon || !name) continue;
      const prev = d.contactBook[canon] || {};
      d.contactBook[canon] = {
        name,
        scope: defaultScope || prev.scope || 'work',
        workSection: prev.workSection || d.workSections[0]?.id || 'sales',
        source: 'vcard',
        updatedAt: Date.now(),
      };
      count += 1;
    }
  });
  return count;
}

/**
 * خواندن فایل XML خروجی «SMS Backup & Restore» (پیامک‌ها و تماس‌های اندروید)
 */
export function parseSmsBackupXml(xmlText) {
  const text = String(xmlText || '');
  const entries = [];

  const readAttr = (tag, attr) => {
    const re = new RegExp(`\\b${attr}="([^"]*)"`, 'i');
    const m = tag.match(re);
    if (!m) return '';
    return m[1]
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  };

  const smsTags = text.match(/<sms\b[^>]*>/gi) || [];
  for (const tag of smsTags) {
    const address = readAttr(tag, 'address');
    const body = readAttr(tag, 'body');
    const type = readAttr(tag, 'type'); // 1=inbox, 2=sent
    const ts = Number(readAttr(tag, 'date')) || Date.now();
    const contactName = readAttr(tag, 'contact_name');
    const dt = new Date(ts);
    entries.push({
      kind: 'sms',
      direction: type === '2' ? 'outbound' : 'inbound',
      phone: address,
      contactName: contactName && contactName !== '(Unknown)' ? contactName : '',
      body,
      date: toJalaliISO(dt),
      time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
      ts,
      durationSec: 0,
      missed: false,
      source: 'import',
    });
  }

  const callTags = text.match(/<call\b[^>]*>/gi) || [];
  for (const tag of callTags) {
    const number = readAttr(tag, 'number');
    const type = readAttr(tag, 'type'); // 1=incoming, 2=outgoing, 3=missed
    const duration = Number(readAttr(tag, 'duration')) || 0;
    const ts = Number(readAttr(tag, 'date')) || Date.now();
    const contactName = readAttr(tag, 'contact_name');
    const dt = new Date(ts);
    entries.push({
      kind: 'call',
      direction: type === '2' ? 'outbound' : 'inbound',
      phone: number,
      contactName: contactName && contactName !== '(Unknown)' ? contactName : '',
      body: type === '3' ? 'تماس بی‌پاسخ' : type === '2' ? 'تماس خروجی' : 'تماس ورودی',
      date: toJalaliISO(dt),
      time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
      ts,
      durationSec: duration,
      missed: type === '3',
      source: 'import',
    });
  }

  return entries;
}

/**
 * تبدیل ردیف‌های اکسل/CSV به تماس و پیامک قابل سازماندهی
 */
export function mapSpreadsheetRowsToComms(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const get = (patterns) => {
      for (const [k, v] of Object.entries(row)) {
        const nk = normalizePersian(k).toLowerCase();
        if (patterns.some((p) => nk.includes(p)) && v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
      return '';
    };

    const phone = get(['شماره', 'موبایل', 'تلفن', 'phone', 'number', 'address', 'mobile']);
    if (!phone) continue;
    const contactName = get(['نام', 'مخاطب', 'مشتری', 'name', 'contact']);
    const body = get(['متن', 'پیام', 'توضیح', 'خلاصه', 'body', 'message', 'text', 'summary']);
    const kindRaw = normalizePersian(get(['نوع', 'kind', 'channel'])).toLowerCase();
    const dirRaw = normalizePersian(get(['جهت', 'direction', 'type'])).toLowerCase();
    const dateRaw = get(['تاریخ', 'date']);
    const timeRaw = get(['ساعت', 'زمان', 'time']);
    const durRaw = Number(toLatinDigits(get(['مدت', 'duration'])) || 0);
    const scopeRaw = normalizePersian(get(['دسته', 'بخش', 'scope', 'category'])).toLowerCase();

    const kind =
      kindRaw.includes('تماس') || kindRaw.includes('call')
        ? 'call'
        : kindRaw.includes('پیام') || kindRaw.includes('sms') || body
          ? 'sms'
          : 'call';
    const direction =
      dirRaw.includes('خروجی') || dirRaw.includes('ارسال') || dirRaw.includes('out') || dirRaw.includes('sent')
        ? 'outbound'
        : 'inbound';

    entries.push({
      kind,
      direction,
      phone,
      contactName,
      body,
      date: dateRaw ? toLatinDigits(dateRaw).replace(/-/g, '/') : toJalaliISO(),
      time: toLatinDigits(timeRaw),
      ts: Date.now() - entries.length * 1000,
      durationSec: Number.isFinite(durRaw) ? Math.max(0, Math.round(durRaw)) : 0,
      missed: dirRaw.includes('بی پاسخ') || dirRaw.includes('missed') || dirRaw.includes('از دست'),
      scope: scopeRaw.includes('شخصی') || scopeRaw.includes('personal') ? 'personal' : undefined,
      source: 'import',
    });
  }
  return entries;
}
