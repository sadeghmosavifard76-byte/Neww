/**
 * میز پشتیبانی و گفتگوی کارشناس با مشتریان (Full-Screen Support Chat Desk)
 *
 * بازسازی تمام‌صفحه مطابق مرجع old:
 * - هدر قهوه‌ای/زرشکی تیره تمام‌عرض با شمارنده زنده گفتگوهای باز و پیام‌ها
 * - نمای تمام‌صفحه موبایل‌محور (جابجایی روان بین لیست گفتگوها و صفحه پیام‌ها) + دو ستونه در دسکتاپ
 * - حباب‌های پیام خوانا، سفارش‌های مرتبط قابل درج، پاسخ‌های آماده و نوار ورودی ثابت پایین
 * - بدون حذف هیچ قابلیت موجودی (گفتگوی جدید، پروفایل، حل‌شده/بازگشایی، ثبت پیام مشتری، واتساپ)
 */

import { store } from '../core/store.js';
import { esc, safeUrl, cleanText, uid, hasPermission } from '../core/security.js';
import { faNumber, formatCodeFa, normalizePhone, formatToman } from '../core/jalali.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { resolveOrderCarrierId, getCarrierById, getTrackingHref } from '../core/carriers.js';

const SMART_REPLIES = [
  {
    label: '📏 سایزبندی',
    text: 'سلام عزیز 🌹 برای انتخاب دقیق سایز، لطفاً طول کف پا از پاشنه تا بلندترین انگشت را به سانتی‌متر اندازه بگیرید و ارسال کنید تا دقیق‌ترین سایز قالب چرم طبیعی را به شما پیشنهاد بدهیم.',
  },
  {
    label: '🧴 نگهداری چرم',
    text: 'برای دوام چندساله چرم طبیعی، هر ۲ تا ۳ هفته یک‌بار با دستمال نرم گردگیری کرده و از واکس بی‌رنگ یا کرم تغذیه‌کننده چرم استفاده کنید و از حرارت مستقیم بخاری دور نگه دارید.',
  },
  {
    label: '📮 پیگیری ارسال',
    text: 'سفارش شما تحویل شرکت ارسال شده است و معمولاً ظرف ۲ تا ۴ روز کاری به دست شما می‌رسد. کد رهگیری و لینک پیگیری مرسوله برای شما ارسال شده است.',
  },
  {
    label: '🔄 تعویض سایز',
    text: 'در امپراطور چرم تا ۷ روز پس از تحویل، در صورت پوشیده‌نشدن در فضای بیرونی، امکان تعویض سایز یا مدل بدون دغدغه فراهم است.',
  },
];

function formatMsgTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function mountSupportChatInto(
  bodyEl,
  ctx = null,
  { close = () => {}, embedded = false, onStatsChange = null, initialView = '' } = {}
) {
  const roleCheck = ctx?.store?.getRoleState?.();
  if (roleCheck && !hasPermission(roleCheck, 'chat.use')) {
    bodyEl.innerHTML =
      '<div class="empty-state"><strong>🔒 دسترسی به پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز مشاهده چت پشتیبانی را ندارد.</p></div>';
    return () => {};
  }
  const SUP_PAGE_SIZE = 50;
  const initialThreads = store.getState().supportChat?.threads || [];
  let activeThreadId = initialThreads[0]?.id || '';
  let mobileView = initialView || (initialThreads.length ? 'list' : 'chat'); // 'list' | 'chat' | 'new'
  let filterStatus = 'all'; // 'all' | 'open' | 'resolved'
  let threadsLimit = SUP_PAGE_SIZE;
  let msgLimit = SUP_PAGE_SIZE;

  const renderModal = (hostEl, closeFn) => {
    const state = store.getState();
    const threads = state.supportChat?.threads || [];
    if (!threads.some((t) => t.id === activeThreadId)) {
      activeThreadId = threads[0]?.id || '';
    }
    const current = threads.find((t) => t.id === activeThreadId) || null;

    const openCount = threads.filter((t) => !t.resolved).length;
    const totalMessages = threads.reduce((acc, t) => acc + (t.messages?.length || 0), 0);
    onStatsChange?.({ openCount, totalMessages });

    const visibleThreads = threads.filter((t) => {
      if (filterStatus === 'open') return !t.resolved;
      if (filterStatus === 'resolved') return Boolean(t.resolved);
      return true;
    });

    const relatedOrders = current
      ? state.orders.filter(
          (o) => !o.archived && normalizePhone(o.phone) && normalizePhone(o.phone) === normalizePhone(current.phone)
        )
      : [];

    const initial = (current?.customerName || 'م').trim().charAt(0) || 'م';

    const listHtml = `
      <aside class="fs-chat-sidebar ${mobileView === 'list' ? 'is-mobile-active' : ''}" aria-label="لیست گفتگوهای پشتیبانی">
        <div class="fs-sidebar-tools">
          <div class="fs-filter-pills">
            <button type="button" class="fs-pill-btn ${filterStatus === 'all' ? 'active' : ''}" data-sup-flt="all">همه (${faNumber(threads.length)})</button>
            <button type="button" class="fs-pill-btn ${filterStatus === 'open' ? 'active' : ''}" data-sup-flt="open">باز (${faNumber(openCount)})</button>
            <button type="button" class="fs-pill-btn ${filterStatus === 'resolved' ? 'active' : ''}" data-sup-flt="resolved">حل‌شده (${faNumber(threads.length - openCount)})</button>
            ${embedded ? '<button type="button" class="fs-pill-btn is-gold-pill" id="sup-new-thread">＋ جدید</button>' : ''}
          </div>
        </div>
        <div class="fs-thread-scroll">
          ${
            visibleThreads.length
              ? visibleThreads
                  .slice(0, threadsLimit)
                  .map((t) => {
                    const lastMsg = t.messages?.[t.messages.length - 1] || null;
                    const tInit = (t.customerName || 'م').trim().charAt(0) || 'م';
                    const msgCount = t.messages?.length || 0;
                    return `
                      <button
                        type="button"
                        class="fs-thread-item ${t.id === activeThreadId ? 'active' : ''} ${t.resolved ? 'is-resolved' : ''}"
                        data-sup-thread="${esc(t.id)}"
                      >
                        <span class="fs-thread-avatar">${esc(tInit)}</span>
                        <span class="fs-thread-info">
                          <span class="fs-thread-row">
                            <strong class="fs-thread-name">${esc(t.customerName)}</strong>
                            <span class="fs-thread-time">${esc(formatMsgTime(lastMsg?.at || t.updatedAt))}</span>
                          </span>
                          <span class="fs-thread-row">
                            <span class="fs-thread-preview">${esc(lastMsg ? lastMsg.text : t.phone || 'بدون پیام')}</span>
                            <span class="fs-thread-badge ${t.resolved ? 'is-done' : ''}">
                              ${t.resolved ? '✓' : faNumber(msgCount)}
                            </span>
                          </span>
                        </span>
                      </button>
                    `;
                  })
                  .join('')
                + (
                  visibleThreads.length > threadsLimit
                    ? `<div class="toolbar justify-center mt-2">
                         <button type="button" class="btn btn-sm" id="sup-threads-more">نمایش بیشتر (${faNumber(visibleThreads.length - threadsLimit)} گفتگو)</button>
                       </div>`
                    : ''
                )
              : '<div class="fs-empty-pane"><strong>گفتگویی یافت نشد</strong><span>با دکمه «＋ جدید» گفتگوی جدید بسازید.</span></div>'
          }
        </div>
      </aside>
    `;

    let mainPaneHtml = '';
    if (mobileView === 'new') {
      mainPaneHtml = `
        <div class="fs-chat-main is-mobile-active">
          <div class="fs-chat-subhead">
            <button type="button" class="fs-back-btn" id="sup-cancel-new">← بازگشت</button>
            <strong>＋ شروع گفتگوی پشتیبانی جدید</strong>
          </div>
          <div class="fs-form-scroll">
            <form id="sup-create-form" class="fs-new-thread-form">
              <label class="field">
                <span>نام مشتری *</span>
                <input type="text" class="input" name="customerName" required placeholder="مثلاً سارا محمدی" />
              </label>
              <label class="field">
                <span>موبایل مشتری</span>
                <input type="tel" class="input ltr mono" name="phone" placeholder="0912..." />
              </label>
              <label class="field">
                <span>پیام یا سؤال اولیه مشتری</span>
                <textarea class="textarea" name="firstMsg" rows="4" placeholder="مثلاً: سلام، درباره سایز ۴۲ مدل دربی سؤال دارم..."></textarea>
              </label>
              <div class="toolbar justify-end">
                <button type="button" class="btn" id="sup-cancel-new-2">انصراف</button>
                <button type="submit" class="btn btn-primary">شروع گفتگو</button>
              </div>
            </form>
          </div>
        </div>
      `;
    } else if (current) {
      mainPaneHtml = `
        <div class="fs-chat-main ${mobileView === 'chat' ? 'is-mobile-active' : ''}">
          <div class="fs-chat-subhead">
            <button type="button" class="fs-back-btn" id="sup-back-list" aria-label="بازگشت به لیست گفتگوها">→ گفتگوها</button>
            <div class="fs-subhead-peer">
              <div class="fs-thread-avatar is-sm">${esc(initial)}</div>
              <div class="fs-subhead-ident">
                <strong>${esc(current.customerName)}</strong>
                <span class="small muted mono ltr">${esc(current.phone || 'بدون شماره')} · ${faNumber(current.messages?.length || 0)} پیام</span>
              </div>
            </div>
            <div class="fs-subhead-acts">
              ${
                current.phone && ctx?.actions?.openCustomerProfile
                  ? `<button type="button" class="btn btn-sm btn-soft" id="sup-open-profile">👤 پروفایل</button>`
                  : ''
              }
              <button type="button" class="btn btn-sm ${current.resolved ? '' : 'btn-soft'}" id="sup-toggle-resolved">
                ${current.resolved ? '↺ بازگشایی' : '✓ حل‌شده'}
              </button>
            </div>
          </div>

          ${
            relatedOrders.length
              ? `<div class="fs-orders-strip">
                  <span class="small muted">سفارش‌ها:</span>
                  ${relatedOrders
                    .slice(0, 4)
                    .map(
                      (o) => `
                    <button type="button" class="pill pill-info" data-sup-insert-order="${esc(o.id)}" title="درج وضعیت و بارکد در پیام">
                      #${formatCodeFa(o.code)} · ${esc(o.product)} (${formatToman(o.amount)})
                    </button>`
                    )
                    .join('')}
                </div>`
              : ''
          }

          <div class="fs-chat-feed" id="sup-feed">
            ${(() => {
              const msgs = current.messages || [];
              if (!msgs.length) {
                return '<div class="fs-empty-pane"><strong>هنوز پیامی ثبت نشده است</strong><span>پاسخ خود را در نوار پایین بنویسید یا از پاسخ‌های آماده انتخاب کنید.</span></div>';
              }
              const visibleMsgs = msgs.length > msgLimit ? msgs.slice(-msgLimit) : msgs;
              const moreBtn =
                msgs.length > visibleMsgs.length
                  ? `<div class="toolbar justify-center mb-2">
                       <button type="button" class="btn btn-sm" id="sup-msg-more">نمایش پیام‌های قدیمی‌تر (${faNumber(msgs.length - visibleMsgs.length)} پیام دیگر)</button>
                     </div>`
                  : '';
              return (
                moreBtn +
                visibleMsgs
                  .map(
                    (m) => `
                  <div class="fs-bubble ${m.from === 'agent' ? 'is-self' : 'is-peer'}">
                    <div class="fs-bubble-meta">
                      <strong>${m.from === 'agent' ? esc(m.sender || state.settings.operatorName || 'کارشناس') : esc(current.customerName)}</strong>
                      <span>${esc(formatMsgTime(m.at))}</span>
                    </div>
                    <div class="fs-bubble-text">${esc(m.text)}</div>
                  </div>`
                  )
                  .join('')
              );
            })()}
          </div>

          <div class="fs-quick-strip" aria-label="پاسخ‌های آماده کارشناس">
            ${SMART_REPLIES.map(
              (r, idx) => `<button type="button" class="fs-quick-chip" data-sup-quick="${idx}">${esc(r.label)}</button>`
            ).join('')}
          </div>

          <form id="sup-send-form" class="fs-composer">
            <div class="fs-composer-row">
              <textarea
                id="sup-input"
                class="fs-composer-input"
                rows="1"
                placeholder="پاسخ کارشناس را بنویسید..."
              ></textarea>
              <button type="submit" class="fs-send-btn" aria-label="ارسال پاسخ">ارسال ➤</button>
            </div>
            <div class="fs-composer-tools">
              <button type="button" class="btn btn-sm" id="sup-log-customer" title="ثبت پیام دریافت‌شده از مشتری">📩 ثبت پیام مشتری</button>
              ${
                current.phone
                  ? `<button type="button" class="btn btn-sm" id="sup-send-wa" title="کپی و ارسال مستقیم در واتساپ">🟢 ارسال واتساپ</button>`
                  : ''
              }
            </div>
          </form>
        </div>
      `;
    } else {
      mainPaneHtml = `
        <div class="fs-chat-main is-mobile-active">
          <div class="fs-empty-pane">
            <strong>گفتگویی انتخاب نشده است</strong>
            <span>برای شروع پشتیبانی، روی دکمه «＋ جدید» در بالا کلیک کنید.</span>
          </div>
        </div>
      `;
    }

    const headerHtml = embedded
      ? ''
      : `
        <header class="fs-chat-header">
          <div class="fs-chat-brand">
            <span class="fs-chat-icon"><img src="./assets/emperor-logo.webp" srcset="./assets/emperor-logo-192.webp 192w, ./assets/emperor-logo-512.webp 512w" sizes="38px" alt="لوگوی امپراطور چرم" class="fs-chat-logo" width="38" height="38" decoding="async" /></span>
            <div class="fs-chat-titles">
              <strong>چت پشتیبانی مشتریان</strong>
              <span class="fs-chat-counter">
                ${faNumber(openCount)} گفتگوی باز · ${faNumber(totalMessages)} پیام
              </span>
            </div>
          </div>
          <div class="fs-header-actions">
            <button type="button" class="fs-hdr-btn is-gold" id="sup-new-thread">＋ جدید</button>
            <button type="button" class="fs-hdr-close" id="sup-close-fs" aria-label="بستن پشتیبانی">✕</button>
          </div>
        </header>
      `;

    hostEl.innerHTML = `
      <div class="fs-chat-shell ${embedded ? 'is-embedded' : ''}">
        ${headerHtml}
        <div class="fs-chat-body">
          ${listHtml}
          ${mainPaneHtml}
        </div>
      </div>
    `;

    const feedEl = hostEl.querySelector('#sup-feed');
    if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

    hostEl.querySelector('#sup-close-fs')?.addEventListener('click', closeFn);

    hostEl.querySelector('#sup-threads-more')?.addEventListener('click', () => {
      threadsLimit += SUP_PAGE_SIZE;
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelector('#sup-msg-more')?.addEventListener('click', () => {
      msgLimit += SUP_PAGE_SIZE;
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelectorAll('[data-sup-flt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterStatus = btn.dataset.supFlt;
        threadsLimit = SUP_PAGE_SIZE;
        renderModal(hostEl, closeFn);
      });
    });

    hostEl.querySelectorAll('[data-sup-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeThreadId = btn.dataset.supThread;
        mobileView = 'chat';
        msgLimit = SUP_PAGE_SIZE;
        renderModal(hostEl, closeFn);
      });
    });

    hostEl.querySelector('#sup-back-list')?.addEventListener('click', () => {
      mobileView = 'list';
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelector('#sup-new-thread')?.addEventListener('click', () => {
      mobileView = 'new';
      renderModal(hostEl, closeFn);
    });

    const cancelNew = () => {
      mobileView = activeThreadId ? 'chat' : 'list';
      renderModal(hostEl, closeFn);
    };
    hostEl.querySelector('#sup-cancel-new')?.addEventListener('click', cancelNew);
    hostEl.querySelector('#sup-cancel-new-2')?.addEventListener('click', cancelNew);

    let supSubmitting = false;
    hostEl.querySelector('#sup-create-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (supSubmitting) return;
      const fd = new FormData(e.target);
      const name = cleanText(fd.get('customerName'), 80);
      if (!name) {
        showToast('نام مشتری الزامی است.', 'bad');
        return;
      }
      const rawPhone = cleanText(fd.get('phone'), 30);
      const normPhone = normalizePhone(rawPhone);
      if (rawPhone && !/^09\d{9}$/.test(normPhone)) {
        showToast('شماره موبایل واردشده معتبر نیست (باید ۱۱ رقم و با ۰۹ شروع شود).', 'bad');
        return;
      }
      supSubmitting = true;
      const firstMsg = cleanText(fd.get('firstMsg'), 600);
      const id = uid('sup');
      store.update((s) => {
        s.supportChat.threads.unshift({
          id,
          customerName: name,
          phone: normPhone,
          resolved: false,
          updatedAt: Date.now(),
          messages: firstMsg
            ? [{ id: uid('sm'), from: 'customer', text: firstMsg, at: Date.now() }]
            : [],
        });
      }, `ایجاد گفتگوی پشتیبانی برای ${name}`);
      showToast('گفتگوی پشتیبانی ایجاد شد.', 'ok');
      activeThreadId = id;
      mobileView = 'chat';
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelector('#sup-open-profile')?.addEventListener('click', () => {
      if (current?.phone) ctx?.actions?.openCustomerProfile?.(current.phone);
    });

    hostEl.querySelector('#sup-toggle-resolved')?.addEventListener('click', () => {
      if (!current) return;
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) t.resolved = !t.resolved;
      });
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelectorAll('[data-sup-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reply = SMART_REPLIES[Number(btn.dataset.supQuick)];
        const input = hostEl.querySelector('#sup-input');
        if (reply && input) {
          input.value = reply.text;
          input.focus();
        }
      });
    });

    hostEl.querySelectorAll('[data-sup-insert-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const o = relatedOrders.find((x) => x.id === btn.dataset.supInsertOrder);
        const input = hostEl.querySelector('#sup-input');
        if (!o || !input) return;
        const customCarriers = store.getState()?.settings?.carriers;
        const cId = resolveOrderCarrierId(o);
        const carrierObj = getCarrierById(cId, customCarriers);
        const trackUrl = o.barcode ? getTrackingHref(cId, o.barcode, customCarriers) : '';
        const info = o.barcode
          ? `سفارش #${formatCodeFa(o.code)} (${o.product}) با «${carrierObj.label}» ارسال شده است.\nکد رهگیری: ${o.barcode}${trackUrl ? `\nپیگیری: ${trackUrl}` : ''}`
          : `سفارش #${formatCodeFa(o.code)} (${o.product}) ثبت شده و در مرحله آماده‌سازی است.`;
        input.value = input.value ? `${input.value}\n${info}` : info;
        input.focus();
      });
    });

    hostEl.querySelector('#sup-log-customer')?.addEventListener('click', () => {
      const input = hostEl.querySelector('#sup-input');
      const text = cleanText(input?.value, 800);
      if (!text || !current) {
        showToast('ابتدا متن پیام مشتری را در کادر پایین بنویسید.', 'warn');
        return;
      }
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) {
          t.messages.push({ id: uid('sm'), from: 'customer', text, at: Date.now() });
          t.resolved = false;
          t.updatedAt = Date.now();
        }
      });
      renderModal(hostEl, closeFn);
    });

    hostEl.querySelector('#sup-send-wa')?.addEventListener('click', async () => {
      const text = cleanText(hostEl.querySelector('#sup-input')?.value, 800);
      if (!current?.phone) return;
      if (text) await copyToClipboard(text);
      const url = buildMessengerUrl('whatsapp', current.phone, text || 'سلام از پشتیبانی امپراطور چرم 🌹');
      const safeTarget = safeUrl(url);
      if (safeTarget !== '#') {
        window.open(safeTarget, '_blank', 'noopener,noreferrer');
      }
    });

    const inputEl = hostEl.querySelector('#sup-input');
    inputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        hostEl.querySelector('#sup-send-form')?.requestSubmit();
      }
    });

    hostEl.querySelector('#sup-send-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = cleanText(inputEl?.value, 800);
      if (!text || !current) return;
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) {
          t.messages.push({
            id: uid('sm'),
            from: 'agent',
            sender: s.settings.operatorName || 'کارشناس',
            text,
            at: Date.now(),
          });
          t.updatedAt = Date.now();
        }
      });
      if (store.getState().settings.alerts?.sound !== false) {
        playNotificationChime('chat');
      }
      renderModal(hostEl, closeFn);
      hostEl.querySelector('#sup-input')?.focus();
    });
  };

  renderModal(bodyEl, close);
  return {
    openNewThread: () => {
      mobileView = 'new';
      renderModal(bodyEl, close);
    },
    refresh: () => renderModal(bodyEl, close),
  };
}

export function openSupportChatModal(ctx = null) {
  const roleCheck = ctx?.store?.getRoleState?.();
  if (roleCheck && !hasPermission(roleCheck, 'chat.use')) {
    openDialog({
      title: '🎧 پشتیبانی مشتری‌ها',
      html: '<div class="empty-state"><strong>🔒 دسترسی به پشتیبانی محدود است</strong><p class="small muted">نقش فعلی شما مجوز مشاهده چت پشتیبانی را ندارد.</p></div>',
    });
    return;
  }

  openDialog({
    title: 'چت پشتیبانی مشتریان',
    html: '',
    fullScreen: true,
    hideDefaultHeader: true,
    onMount: (bodyEl, close) => mountSupportChatInto(bodyEl, ctx, { close, embedded: false }),
  });
}
