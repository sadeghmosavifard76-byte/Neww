// منوی واحد «ارتباط» با مشتری؛ بدون راه ارتباط پیش‌فرض (واتساپ برجسته نیست)
// یک کامپوننت مشترک برای کارت‌ها، پروفایل، سفارش‌ها، استعلام شماره و یادآورها
import { esc, safeUrl } from '../core/security.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { openDialog, closeDialog, showToast } from './feedback.js';

let handlersInstalled = false;

function buildBaleCopyText(phone, name) {
  const hello = `سلام ${name || 'مشتری'} عزیز 🌹`;
  return `${phone}\n${hello}`;
}

export function buildContactMenuHtml({ phone, name = '', canMessage = true, address = '' } = {}) {
  const ph = String(phone || '').trim();
  if (!ph || !/\d/.test(ph)) return '';
  const addr = String(address || '').trim();
  const safeAddr = addr && addr !== '***' ? addr : '';
  const hello = `سلام ${name || 'مشتری'} عزیز 🌹`;
  const logAttrs = (channel, body) =>
    `data-log-phone="${esc(ph)}" data-log-name="${esc(name)}" data-log-channel="${esc(channel)}" data-log-body="${esc(body)}"`;

  const items = [];
  items.push(
    `<a class="cm-item" href="${safeUrl(`tel:${ph}`)}" data-cm-close="1">
      <span class="cm-ic" aria-hidden="true">📞</span>
      <span class="cm-copy"><strong>تماس تلفنی</strong><small class="ltr">${esc(ph)}</small></span>
    </a>`
  );
  if (canMessage) {
    items.push(
      `<a class="cm-item" ${logAttrs('sms', '')} href="${safeUrl(buildMessengerUrl('sms', ph, ''))}" data-cm-close="1">
        <span class="cm-ic" aria-hidden="true">📩</span>
        <span class="cm-copy"><strong>پیامک</strong><small>ارسال پیامک از گوشی</small></span>
      </a>`
    );
    items.push(
      `<a class="cm-item" ${logAttrs('whatsapp', hello)} href="${safeUrl(buildMessengerUrl('whatsapp', ph, hello))}" target="_blank" rel="noopener noreferrer" data-cm-close="1">
        <span class="cm-ic" aria-hidden="true">🟢</span>
        <span class="cm-copy"><strong>واتساپ</strong><small>باز کردن گفتگو با متن سلام</small></span>
      </a>`
    );
    items.push(
      `<a class="cm-item" ${logAttrs('bale', hello)} href="${safeUrl(buildMessengerUrl('bale', ph, hello))}" target="_blank" rel="noopener noreferrer" data-bale-phone="${esc(ph)}" data-bale-name="${esc(name)}" data-cm-close="1">
        <span class="cm-ic" aria-hidden="true">💚</span>
        <span class="cm-copy"><strong>بله</strong><small>کپی شماره و متن، سپس باز شدن وب بله</small></span>
      </a>`
    );
  }
  items.push(
    `<button type="button" class="cm-item" data-copy="${esc(ph)}" data-copy-label="شماره تماس" data-cm-close="1">
      <span class="cm-ic" aria-hidden="true">📋</span>
      <span class="cm-copy"><strong>کپی شماره</strong><small class="ltr">${esc(ph)}</small></span>
    </button>`
  );
  if (safeAddr) {
    items.push(
      `<button type="button" class="cm-item" data-copy="${esc(safeAddr)}" data-copy-label="آدرس" data-cm-close="1">
        <span class="cm-ic" aria-hidden="true">📍</span>
        <span class="cm-copy"><strong>کپی آدرس</strong><small>ذخیره آدرس مشتری در کلیپ‌بورد</small></span>
      </button>`
    );
  }
  return `<div class="cm-menu-list" role="menu" aria-label="انتخاب راه ارتباط">${items.join('')}</div>`;
}

export function openContactMenuSheet({ phone, name = '', canMessage = true, address = '' } = {}) {
  const html = buildContactMenuHtml({ phone, name, canMessage, address });
  if (!html) {
    showToast('شماره تماس معتبری برای ارتباط ثبت نشده است.', 'warn');
    return;
  }
  const titleName = String(name || '').trim();
  openDialog({
    title: `ارتباط${titleName ? ` با ${titleName}` : ''}`,
    bottomSheet: true,
    html,
    onMount(body) {
      body.addEventListener('click', (e) => {
        const el = e.target instanceof Element ? e.target.closest('[data-cm-close]') : null;
        if (!el) return;
        setTimeout(() => {
          try {
            closeDialog();
          } catch { /* ignore */ }
        }, 120);
      });
    },
  });
}

function installContactHandlers() {
  if (handlersInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  handlersInstalled = true;

  document.addEventListener('click', async (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;

    const menuBtn = t.closest('[data-contact-menu]');
    if (menuBtn) {
      e.preventDefault();
      e.stopPropagation();
      openContactMenuSheet({
        phone: menuBtn.getAttribute('data-cm-phone') || '',
        name: menuBtn.getAttribute('data-cm-name') || '',
        canMessage: menuBtn.getAttribute('data-cm-msg') !== '0',
        address: menuBtn.getAttribute('data-cm-addr') || '',
      });
      return;
    }

    const baleLink = t.closest('[data-bale-phone]');
    if (baleLink) {
      const ph = baleLink.getAttribute('data-bale-phone') || '';
      const nm = baleLink.getAttribute('data-bale-name') || '';
      const ok = await copyToClipboard(buildBaleCopyText(ph, nm));
      showToast(
        ok ? 'شماره و متن سلام کپی شد؛ در بله جستجو و ارسال کنید.' : 'وب بله باز شد؛ شماره را دستی وارد کنید.',
        ok ? 'ok' : 'info'
      );
      return;
    }

    const copyBtn = t.closest('[data-copy]');
    if (!copyBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const val = copyBtn.getAttribute('data-copy') || '';
    if (!val) {
      showToast('مقداری برای کپی ثبت نشده است.', 'warn');
      return;
    }
    const ok = await copyToClipboard(val);
    showToast(ok ? `${copyBtn.getAttribute('data-copy-label') || 'متن'} کپی شد.` : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
  });
}
installContactHandlers();

/**
 * دکمه واحد «ارتباط» — هیچ راه ارتباطی به‌صورت پیش‌فرض یا برجسته نمایش داده نمی‌شود
 */
export function contactActionsHtml({ phone, name = '', canMessage = true, address = '', compact = false } = {}) {
  const ph = String(phone || '').trim();
  if (!ph || !/\d/.test(ph)) return '';
  const addr = String(address || '').trim();
  const safeAddr = addr && addr !== '***' ? addr : '';
  const cls = compact ? 'oc-mini-btn cm-trigger-compact' : 'btn btn-sm cm-trigger-btn';
  const label = compact ? '📞' : '📞 ارتباط ▾';
  return `<button type="button" class="${cls}" data-contact-menu="1" data-cm-phone="${esc(ph)}" data-cm-name="${esc(name)}" data-cm-msg="${canMessage ? '1' : '0'}" data-cm-addr="${esc(safeAddr)}" aria-label="انتخاب راه ارتباط با ${esc(name || ph)}" title="ارتباط (تماس، پیامک، واتساپ، بله، کپی)">${label}</button>`;
}
