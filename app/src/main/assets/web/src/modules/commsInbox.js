/**
 * ماژول «صندوق تماس و پیامک (تفکیک یک‌کلیکی شخصی و بخش‌های کاری)»
 *
 * - خواندن و نمایش خودکار نام مخاطب از دفترچه مخاطبین واردشده (vCard/CSV/انتخابگر اندروید) + CRM
 * - تفکیک یک‌کلیکی به «شخصی‌ها» (با یادگیری خودکار شماره) یا نگه‌داشتن در «کاری»
 * - تقسیم‌بندی بخش «کاری» به پوشه‌های قابل سفارشی‌سازی (فروش، ارسال، تأمین، مالی، پشتیبانی + دلخواه)
 */

import { esc, cleanText, safeUrl } from '../core/security.js';
import { faNumber, normalizePersian, displayJalali, toJalaliISO } from '../core/jalali.js';
import { crmRepo, formatDisplayPhone, toCanonicalPhone } from '../core/crmEngine.js';
import {
  commsRepo,
  buildUnifiedCommsFeed,
  resolveContactInfo,
  addCommsItem,
  classifyCommsItem,
  addWorkSection,
  removeWorkSection,
  parseVCardText,
  importContactsList,
  parseSmsBackupXml,
  mapSpreadsheetRowsToComms,
  suggestWorkSection,
} from '../core/commsOrganizer.js';
import { readSpreadsheetFile } from '../services/xlsxService.js';
import { openDialog, showToast } from '../ui/feedback.js';

const inboxUi = {
  scope: 'work', // 'work' | 'personal' | 'all'
  workSection: 'all',
  kind: 'all', // 'all' | 'sms' | 'call'
  direction: 'all', // 'all' | 'inbound' | 'outbound'
  query: '',
};

let pendingContactCallback = null;

// اتصال امن برای دریافت مخاطب انتخاب‌شده از Android Contact Picker (بدون نیاز به مجوز خاص)
if (typeof window !== 'undefined') {
  window.__onAndroidContactPicked = (name, phone) => {
    if (typeof pendingContactCallback === 'function') {
      const cb = pendingContactCallback;
      pendingContactCallback = null;
      cb(cleanText(name || '', 80), cleanText(phone || '', 32));
    }
  };
}

function getInitial(name = '') {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '؟';
  return trimmed.charAt(0);
}

function kindDirBadge(item) {
  if (item.kind === 'sms') {
    return item.direction === 'outbound'
      ? { label: '📤 پیامک خروجی', tone: 'info' }
      : { label: '💬 پیامک ورودی', tone: 'brand' };
  }
  if (item.missed) return { label: '📵 تماس بی‌پاسخ', tone: 'bad' };
  return item.direction === 'outbound'
    ? { label: '📞 تماس خروجی', tone: 'ok' }
    : { label: '📲 تماس ورودی', tone: 'warn' };
}

export function renderCommsInboxHtml(storeState) {
  const crmData = crmRepo.getData();
  const commsData = commsRepo.getData();
  const feed = buildUnifiedCommsFeed(storeState, crmData, commsData);
  const sections = commsData.workSections;
  const sectionMap = new Map(sections.map((s) => [s.id, s]));

  const workItems = feed.filter((x) => x.scope !== 'personal');
  const personalItems = feed.filter((x) => x.scope === 'personal');
  const contactCount = Object.keys(commsData.contactBook || {}).length;

  const q = normalizePersian(inboxUi.query);
  const visible = feed.filter((item) => {
    if (inboxUi.scope === 'work' && item.scope === 'personal') return false;
    if (inboxUi.scope === 'personal' && item.scope !== 'personal') return false;
    if (inboxUi.scope !== 'personal' && inboxUi.workSection !== 'all' && item.workSection !== inboxUi.workSection) {
      return false;
    }
    if (inboxUi.kind !== 'all' && item.kind !== inboxUi.kind) return false;
    if (inboxUi.direction !== 'all' && item.direction !== inboxUi.direction) return false;
    if (q) {
      const hay = normalizePersian(`${item.resolvedName} ${item.displayPhone} ${item.body}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const hasAndroidContactPicker =
    typeof window !== 'undefined' && typeof window.EmperorAndroid?.pickContact === 'function';

  return `
    <section class="kpi-grid">
      <button type="button" class="kpi-card hero-kpi" data-cm-scope="work">
        <span class="kpi-label">💼 تماس‌ها و پیامک‌های کاری</span>
        <strong class="kpi-value">${faNumber(workItems.length)} مورد</strong>
        <span class="kpi-sub">تقسیم‌شده در ${faNumber(sections.length)} بخش کاری</span>
      </button>
      <button type="button" class="kpi-card info" data-cm-scope="personal">
        <span class="kpi-label">👤 بایگانی شخصی‌ها</span>
        <strong class="kpi-value">${faNumber(personalItems.length)} مورد</strong>
        <span class="kpi-sub">جداشده با یک کلیک</span>
      </button>
      <div class="kpi-card gold-bar">
        <span class="kpi-label">📇 دفترچه مخاطبین شناسایی‌شده</span>
        <strong class="kpi-value">${faNumber(contactCount)} مخاطب</strong>
        <span class="kpi-sub">تطبیق خودکار نام مخاطب و CRM</span>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📨 سازماندهی تماس‌های ورودی/خروجی و پیامک‌ها</h3>
        <div class="toolbar">
          <button type="button" class="btn btn-primary btn-sm" id="cm-add-btn">＋ ثبت پیامک / تماس</button>
          <button type="button" class="btn btn-gold btn-sm" id="cm-manage-sec-btn">🗂️ بخش‌های کاری</button>
          <label class="btn btn-sm">
            📇 ورود مخاطبین (.vcf / CSV)
            <input type="file" id="cm-import-vcf" accept=".vcf,.csv,.xlsx,.txt" hidden />
          </label>
          <label class="btn btn-sm">
            📥 ورود پیامک/تماس (XML / اکسل)
            <input type="file" id="cm-import-comms" accept=".xml,.csv,.xlsx,.txt" hidden />
          </label>
          ${
            hasAndroidContactPicker
              ? '<button type="button" class="btn btn-soft btn-sm" id="cm-pick-android-contact">📱 افزودن مخاطب گوشی</button>'
              : ''
          }
        </div>
      </div>

      <!-- تفکیک اصلی: کاری در برابر شخصی -->
      <div class="chip-bar">
        <button type="button" class="chip ${inboxUi.scope === 'work' ? 'active' : ''}" data-cm-scope="work">
          💼 کاری (${faNumber(workItems.length)})
        </button>
        <button type="button" class="chip ${inboxUi.scope === 'personal' ? 'active' : ''}" data-cm-scope="personal">
          👤 شخصی‌ها (${faNumber(personalItems.length)})
        </button>
        <button type="button" class="chip ${inboxUi.scope === 'all' ? 'active' : ''}" data-cm-scope="all">
          همه (${faNumber(feed.length)})
        </button>
      </div>

      <!-- زیربخش‌های کاری -->
      ${
        inboxUi.scope !== 'personal'
          ? `<div class="chip-bar">
              <button type="button" class="chip ${inboxUi.workSection === 'all' ? 'active' : ''}" data-cm-wsec="all">
                همه بخش‌های کاری (${faNumber(workItems.length)})
              </button>
              ${sections
                .map((sec) => {
                  const cnt = workItems.filter((x) => x.workSection === sec.id).length;
                  return `<button type="button" class="chip ${inboxUi.workSection === sec.id ? 'active' : ''}" data-cm-wsec="${esc(sec.id)}">
                    ${esc(sec.icon)} ${esc(sec.label)} (${faNumber(cnt)})
                  </button>`;
                })
                .join('')}
            </div>`
          : ''
      }

      <!-- فیلتر نوع، جهت و جستجو -->
      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="cm-search"
          placeholder="جستجو در نام مخاطب، شماره موبایل یا متن پیامک..."
          value="${esc(inboxUi.query)}"
        />
        <select class="select w-date" id="cm-kind-sel" aria-label="فیلتر نوع">
          <option value="all" ${inboxUi.kind === 'all' ? 'selected' : ''}>پیامک و تماس</option>
          <option value="sms" ${inboxUi.kind === 'sms' ? 'selected' : ''}>💬 فقط پیامک‌ها</option>
          <option value="call" ${inboxUi.kind === 'call' ? 'selected' : ''}>📞 فقط تماس‌ها</option>
        </select>
        <select class="select w-date" id="cm-dir-sel" aria-label="فیلتر جهت">
          <option value="all" ${inboxUi.direction === 'all' ? 'selected' : ''}>ورودی و خروجی</option>
          <option value="inbound" ${inboxUi.direction === 'inbound' ? 'selected' : ''}>📲 فقط ورودی</option>
          <option value="outbound" ${inboxUi.direction === 'outbound' ? 'selected' : ''}>📤 فقط خروجی</option>
        </select>
      </div>

      ${
        visible.length
          ? `<div class="card-grid">
              ${visible
                .slice(0, 80)
                .map((item) => {
                  const badge = kindDirBadge(item);
                  const secObj = sectionMap.get(item.workSection) || sections[0];
                  const isPersonal = item.scope === 'personal';
                  return `
                    <article class="order-card ${isPersonal ? 'personal-card' : 'work-card'}">
                      <div class="order-card-top">
                        <div class="row-head-flex">
                          <div class="avatar-badge ${item.isCustomer ? 'vip' : ''}">
                            ${esc(getInitial(item.resolvedName))}
                            ${item.isCustomer ? '<span class="avatar-crown" title="مشتری CRM">★</span>' : ''}
                          </div>
                          <div>
                            <strong>${esc(item.resolvedName)}</strong>
                            <div class="small muted">
                              <span class="ltr">${esc(item.displayPhone)}</span> · ${esc(item.sourceLabel)}
                            </div>
                          </div>
                        </div>
                        <span class="pill pill-${esc(badge.tone)}">${esc(badge.label)}</span>
                      </div>

                      <div class="toolbar">
                        ${
                          isPersonal
                            ? '<span class="pill pill-info">👤 شخصی</span>'
                            : `<span class="pill pill-brand">${esc(secObj?.icon || '💼')} ${esc(secObj?.label || 'کاری')}</span>`
                        }
                        <span class="small muted">${item.date ? displayJalali(item.date) : ''} ${esc(item.time || '')}</span>
                        ${item.durationSec ? `<span class="small muted">(${faNumber(item.durationSec)} ثانیه)</span>` : ''}
                      </div>

                      ${item.body ? `<div class="comms-body-preview">${esc(item.body)}</div>` : ''}

                      <div class="order-actions">
                        ${
                          isPersonal
                            ? `<button type="button" class="btn btn-sm btn-primary" data-cm-to-work="${esc(item.id)}" data-cm-phone="${esc(item.phone)}" data-cm-name="${esc(item.resolvedName)}">💼 انتقال به کاری</button>`
                            : `<button type="button" class="btn btn-sm" data-cm-to-personal="${esc(item.id)}" data-cm-phone="${esc(item.phone)}" data-cm-name="${esc(item.resolvedName)}">👤 انتقال به شخصی</button>
                               <select class="select w-date" data-cm-move-sec="${esc(item.id)}" data-cm-phone="${esc(item.phone)}" data-cm-name="${esc(item.resolvedName)}" aria-label="تغییر بخش کاری">
                                 ${sections
                                   .map(
                                     (s) =>
                                       `<option value="${esc(s.id)}" ${item.workSection === s.id ? 'selected' : ''}>${esc(s.icon)} ${esc(s.label)}</option>`
                                   )
                                   .join('')}
                               </select>`
                        }
                        ${
                          item.displayPhone && item.displayPhone !== 'ناشناس'
                            ? `<a class="btn btn-sm" href="${safeUrl(`tel:${item.displayPhone}`)}">📞 تماس</a>
                               <a class="btn btn-sm" href="${safeUrl(`sms:${item.displayPhone}`)}">💬 پیامک</a>`
                            : ''
                        }
                        ${
                          item.canonPhone
                            ? `<button type="button" class="btn btn-sm btn-soft" data-open-profile="${esc(item.canonPhone)}">پروفایل</button>`
                            : ''
                        }
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
          : `<div class="empty-state">
              <strong>${inboxUi.scope === 'personal' ? 'بخش شخصی‌ها خالی است' : 'موردی در این فیلتر یافت نشد'}</strong>
              <p class="small muted">می‌توانید پیامک یا تماس جدید ثبت کنید، فایل مخاطبین گوشی (.vcf) را وارد کنید تا نام‌ها خودکار خوانده شوند، یا از خروجی SMS/اکسل ورود گروهی بزنید.</p>
            </div>`
      }
    </section>
  `;
}

export function bindCommsInboxEvents(root, ctx, onRerender) {
  root.querySelectorAll('[data-cm-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      inboxUi.scope = btn.dataset.cmScope;
      if (inboxUi.scope === 'personal') inboxUi.workSection = 'all';
      onRerender();
    });
  });

  root.querySelectorAll('[data-cm-wsec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      inboxUi.workSection = btn.dataset.cmWsec;
      onRerender();
    });
  });

  root.querySelector('#cm-kind-sel')?.addEventListener('change', (e) => {
    inboxUi.kind = e.target.value;
    onRerender();
  });

  root.querySelector('#cm-dir-sel')?.addEventListener('change', (e) => {
    inboxUi.direction = e.target.value;
    onRerender();
  });

  root.querySelector('#cm-search')?.addEventListener('input', (e) => {
    inboxUi.query = e.target.value;
    const pos = e.target.selectionStart ?? e.target.value.length;
    onRerender();
    const next = root.querySelector('#cm-search');
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });

  // یک کلیک → انتقال به شخصی‌ها (و یادگیری مخاطب)
  root.querySelectorAll('[data-cm-to-personal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      classifyCommsItem(btn.dataset.cmToPersonal, {
        scope: 'personal',
        rememberContact: true,
        phone: btn.dataset.cmPhone,
        contactName: btn.dataset.cmName,
      });
      showToast(`«${btn.dataset.cmName || 'مخاطب'}» با یک کلیک به بخش شخصی‌ها منتقل شد.`, 'ok');
      onRerender();
    });
  });

  // یک کلیک → برگشت به کاری
  root.querySelectorAll('[data-cm-to-work]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const firstSec = commsRepo.getData().workSections[0]?.id || 'sales';
      classifyCommsItem(btn.dataset.cmToWork, {
        scope: 'work',
        workSection: firstSec,
        rememberContact: true,
        phone: btn.dataset.cmPhone,
        contactName: btn.dataset.cmName,
      });
      showToast(`«${btn.dataset.cmName || 'مخاطب'}» به بخش کاری منتقل شد.`, 'ok');
      onRerender();
    });
  });

  // تغییر بخش کاری
  root.querySelectorAll('[data-cm-move-sec]').forEach((sel) => {
    sel.addEventListener('change', () => {
      classifyCommsItem(sel.dataset.cmMoveSec, {
        scope: 'work',
        workSection: sel.value,
        rememberContact: true,
        phone: sel.dataset.cmPhone,
        contactName: sel.dataset.cmName,
      });
      showToast('بخش کاری این مخاطب به‌روزرسانی شد.', 'ok');
      onRerender();
    });
  });

  root.querySelector('#cm-add-btn')?.addEventListener('click', () => {
    openCommsAddModal(ctx, {}, onRerender);
  });

  root.querySelector('#cm-manage-sec-btn')?.addEventListener('click', () => {
    openWorkSectionsModal(onRerender);
  });

  root.querySelector('#cm-pick-android-contact')?.addEventListener('click', () => {
    if (typeof window.EmperorAndroid?.pickContact !== 'function') return;
    pendingContactCallback = (name, phone) => {
      if (!phone) {
        showToast('شماره معتبری از مخاطب دریافت نشد.', 'warn');
        return;
      }
      openCommsAddModal(ctx, { contactName: name, phone }, onRerender);
    };
    window.EmperorAndroid.pickContact();
  });

  // ورود مخاطبین گوشی (.vcf / CSV / اکسل)
  root.querySelector('#cm-import-vcf')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let contacts = [];
      if (file.name.toLowerCase().endsWith('.vcf')) {
        const text = await file.text();
        contacts = parseVCardText(text);
      } else {
        const rows = await readSpreadsheetFile(file);
        contacts = rows
          .map((r) => {
            const vals = Object.entries(r);
            const nameEntry = vals.find(([k]) => /نام|name|contact|مخاطب/i.test(k));
            const phoneEntry = vals.find(([k]) => /شماره|موبایل|تلفن|phone|mobile|tel/i.test(k));
            return { name: nameEntry?.[1] || '', phone: phoneEntry?.[1] || '' };
          })
          .filter((c) => c.name && c.phone);
      }
      const added = importContactsList(contacts);
      showToast(`${faNumber(added)} مخاطب در دفترچه هوشمند ثبت شد — نام تماس‌ها و پیامک‌ها خودکار نمایش داده می‌شود.`, added ? 'ok' : 'warn');
      onRerender();
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل مخاطبین', 'bad');
    }
    e.target.value = '';
  });

  // ورود گروهی پیامک/تماس (XML / CSV / Excel)
  root.querySelector('#cm-import-comms')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const storeState = ctx.store.getState();
      const crmData = crmRepo.getData();
      let entries = [];
      if (file.name.toLowerCase().endsWith('.xml')) {
        const text = await file.text();
        entries = parseSmsBackupXml(text);
      } else {
        const rows = await readSpreadsheetFile(file);
        entries = mapSpreadsheetRowsToComms(rows);
      }
      let added = 0;
      for (const entry of entries.slice(0, 500)) {
        addCommsItem(entry, storeState, crmData);
        added += 1;
      }
      showToast(`${faNumber(added)} پیامک و تماس وارد و خودکار دسته‌بندی شد.`, added ? 'ok' : 'warn');
      onRerender();
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل پیامک/تماس', 'bad');
    }
    e.target.value = '';
  });
}

export function openCommsAddModal(ctx, preset = {}, onSaved = null) {
  const storeState = ctx.store.getState();
  const crmData = crmRepo.getData();
  const commsData = commsRepo.getData();
  const sections = commsData.workSections;
  const hasAndroidContactPicker =
    typeof window !== 'undefined' && typeof window.EmperorAndroid?.pickContact === 'function';

  openDialog({
    title: '📨 ثبت و دسته‌بندی پیامک یا تماس',
    html: `
      <form id="cm-add-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="cmf-kind">نوع ارتباط</label>
            <select class="select" id="cmf-kind">
              <option value="sms" ${preset.kind !== 'call' ? 'selected' : ''}>💬 پیامک (SMS)</option>
              <option value="call" ${preset.kind === 'call' ? 'selected' : ''}>📞 تماس تلفنی</option>
            </select>
          </div>
          <div class="field">
            <label for="cmf-dir">جهت</label>
            <select class="select" id="cmf-dir">
              <option value="inbound" ${preset.direction !== 'outbound' ? 'selected' : ''}>📲 ورودی (دریافتی)</option>
              <option value="outbound" ${preset.direction === 'outbound' ? 'selected' : ''}>📤 خروجی (ارسالی)</option>
            </select>
          </div>
          <div class="field">
            <label for="cmf-phone">شماره مخاطب *</label>
            <input class="input ltr" id="cmf-phone" required placeholder="0912..." value="${esc(preset.phone || '')}" />
          </div>
          <div class="field">
            <label for="cmf-name">نام مخاطب</label>
            <input class="input" id="cmf-name" placeholder="تشخیص خودکار یا ورود دستی" value="${esc(preset.contactName || '')}" />
          </div>
          <div class="field">
            <label for="cmf-scope">دسته‌بندی اصلی</label>
            <select class="select" id="cmf-scope">
              <option value="work" ${preset.scope !== 'personal' ? 'selected' : ''}>💼 کاری (در پنل بماند)</option>
              <option value="personal" ${preset.scope === 'personal' ? 'selected' : ''}>👤 شخصی (انتقال به شخصی‌ها)</option>
            </select>
          </div>
          <div class="field">
            <label for="cmf-wsec">بخش کاری</label>
            <select class="select" id="cmf-wsec">
              ${sections
                .map((s) => `<option value="${esc(s.id)}">${esc(s.icon)} ${esc(s.label)}</option>`)
                .join('')}
            </select>
          </div>
        </div>

        ${
          hasAndroidContactPicker
            ? '<button type="button" class="btn btn-soft btn-sm" id="cmf-pick-contact">📱 انتخاب مستقیم از مخاطبین گوشی</button>'
            : ''
        }

        <div id="cmf-contact-hint" class="card small muted">شماره را وارد کنید تا نام مخاطب و سابقه شخصی/کاری او خودکار خوانده شود.</div>

        <div class="field">
          <label for="cmf-body">متن پیامک یا خلاصه مکالمه</label>
          <textarea class="textarea" id="cmf-body" rows="3" placeholder="متن پیامک یا خلاصه تماس...">${esc(preset.body || '')}</textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cmf-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره و سازماندهی</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const phoneEl = body.querySelector('#cmf-phone');
      const nameEl = body.querySelector('#cmf-name');
      const scopeEl = body.querySelector('#cmf-scope');
      const wsecEl = body.querySelector('#cmf-wsec');
      const bodyEl = body.querySelector('#cmf-body');
      const hintEl = body.querySelector('#cmf-contact-hint');

      const updateHint = () => {
        const info = resolveContactInfo(phoneEl.value, storeState, crmData, commsRepo.getData());
        if (!info.canon) {
          hintEl.textContent = 'شماره را وارد کنید تا نام مخاطب از دفترچه گوشی یا CRM خوانده شود.';
          return;
        }
        if (!nameEl.value.trim() && info.hasContactName) nameEl.value = info.name;
        scopeEl.value = info.scope;
        if (info.workSection) wsecEl.value = info.workSection;
        hintEl.innerHTML = `<strong>${esc(info.name)}</strong> · ${esc(info.sourceLabel)} · وضعیت فعلی: <strong>${
          info.scope === 'personal' ? '👤 شخصی' : '💼 کاری'
        }</strong>`;
      };

      phoneEl.addEventListener('input', updateHint);
      bodyEl.addEventListener('blur', () => {
        if (scopeEl.value === 'work' && bodyEl.value.trim()) {
          wsecEl.value = suggestWorkSection(bodyEl.value, commsRepo.getData().workSections);
        }
      });
      updateHint();

      body.querySelector('#cmf-pick-contact')?.addEventListener('click', () => {
        if (typeof window.EmperorAndroid?.pickContact !== 'function') return;
        pendingContactCallback = (name, phone) => {
          if (phone) phoneEl.value = formatDisplayPhone(phone);
          if (name) nameEl.value = name;
          updateHint();
        };
        window.EmperorAndroid.pickContact();
      });

      body.querySelector('#cmf-cancel')?.addEventListener('click', close);
      body.querySelector('#cm-add-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const rawPhone = cleanText(phoneEl.value, 28);
        if (!rawPhone) {
          showToast('لطفاً شماره تماس را وارد کنید.', 'bad');
          return;
        }
        const scope = scopeEl.value === 'personal' ? 'personal' : 'work';
        const workSection = wsecEl.value;
        const contactName = cleanText(nameEl.value, 80);

        addCommsItem(
          {
            kind: body.querySelector('#cmf-kind').value,
            direction: body.querySelector('#cmf-dir').value,
            phone: rawPhone,
            contactName,
            body: bodyEl.value,
            date: toJalaliISO(),
            scope,
            workSection,
            source: preset.source || 'manual',
          },
          storeState,
          crmData
        );

        // ذخیره قانون مخاطب اگر شخصی یا کاری مشخص شد
        const canon = toCanonicalPhone(rawPhone);
        if (canon) {
          commsRepo.mutate((d) => {
            const prev = d.contactBook[canon] || {};
            d.contactBook[canon] = {
              name: contactName || prev.name || '',
              scope,
              workSection,
              source: prev.source || 'manual',
              updatedAt: Date.now(),
            };
          });
        }

        close();
        showToast(
          scope === 'personal' ? 'در بخش شخصی‌ها ذخیره شد.' : 'در بخش کاری سازماندهی شد.',
          'ok'
        );
        if (typeof onSaved === 'function') onSaved();
      });
    },
  });
}

function openWorkSectionsModal(onChanged) {
  const renderModal = () => {
    const sections = commsRepo.getData().workSections;
    openDialog({
      title: '🗂️ مدیریت بخش‌های کاری پیامک و تماس',
      html: `
        <div class="stack">
          <p class="small muted">بخش‌های کاری دلخواه بسازید تا تماس‌ها و پیامک‌های کاری دقیق‌تر دسته‌بندی شوند.</p>
          <form id="cm-add-sec-form" class="toolbar">
            <input class="input w-short" id="cms-icon" value="📁" maxlength="4" aria-label="آیکون بخش" />
            <input class="input search-grow" id="cms-label" required placeholder="نام بخش کاری جدید (مثلاً سفارش عمده، تبلیغات، همکاران...)" />
            <button type="submit" class="btn btn-primary btn-sm">＋ افزودن</button>
          </form>
          <div class="stack">
            ${sections
              .map(
                (s) => `
              <div class="item-check-row toolbar justify-between">
                <strong>${esc(s.icon)} ${esc(s.label)}</strong>
                ${
                  s.builtIn
                    ? '<span class="pill pill-muted">پیش‌فرض</span>'
                    : `<button type="button" class="btn btn-danger btn-sm" data-del-sec="${esc(s.id)}">حذف</button>`
                }
              </div>`
              )
              .join('')}
          </div>
        </div>
      `,
      onMount(body) {
        body.querySelector('#cm-add-sec-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const label = body.querySelector('#cms-label').value;
          const icon = body.querySelector('#cms-icon').value || '📁';
          if (!cleanText(label, 40)) return;
          addWorkSection(label, icon);
          showToast('بخش کاری جدید اضافه شد.', 'ok');
          if (typeof onChanged === 'function') onChanged();
          renderModal();
        });
        body.querySelectorAll('[data-del-sec]').forEach((btn) => {
          btn.addEventListener('click', () => {
            removeWorkSection(btn.dataset.delSec);
            showToast('بخش سفارشی حذف و موارد آن به بخش اول منتقل شد.', 'ok');
            if (typeof onChanged === 'function') onChanged();
            renderModal();
          });
        });
      },
    });
  };
  renderModal();
}
