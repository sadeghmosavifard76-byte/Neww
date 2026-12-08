/**
 * میز پشتیبانی و گفتگوی کارشناس با مشتریان (Support / Expert Chat Desk)
 *
 * امکانات:
 * - نوار گفتگوهای مشتریان با وضعیت باز / حل‌شده و ساخت گفتگوی جدید
 * - هدر فشرده مشتری با نمایش سفارش‌های مرتبط و باز کردن مستقیم پروفایل مشتری
 * - پاسخ‌های آماده یک‌کلیکی کارشناس (سایزبندی چرم، نگهداری و واکس، پیگیری پست، تعویض سایز)
 * - کادر ارسال استاندارد با ثبت پیام دریافتی مشتری و ارسال مستقیم در واتساپ
 */

import { store } from '../core/store.js';
import { esc, cleanText, uid } from '../core/security.js';
import { faNumber, normalizePhone, formatToman } from '../core/jalali.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';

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
    label: '📮 پیگیری پستی',
    text: 'سفارش شما تحویل پست پیشتاز شده است و معمولاً ظرف ۲ تا ۴ روز کاری به دست شما می‌رسد. کد رهگیری ۲۴ رقمی در سایت tracking.post.ir قابل مشاهده است.',
  },
  {
    label: '🔄 تعویض سایز',
    text: 'در امپراطور چرم تا ۷ روز پس از تحویل، در صورت پوشیده‌نشدن در فضای بیرونی، امکان تعویض سایز یا مدل بدون دغدغه فراهم است.',
  },
];

export function openSupportChatModal(ctx = null) {
  let activeThreadId = store.getState().supportChat?.threads?.[0]?.id || '';

  const renderModal = (bodyEl) => {
    const state = store.getState();
    const threads = state.supportChat?.threads || [];
    if (!activeThreadId && threads.length) activeThreadId = threads[0].id;
    const current = threads.find((t) => t.id === activeThreadId) || null;

    // یافتن سفارش‌های مرتبط با مشتری این گفتگو
    const relatedOrders = current
      ? state.orders.filter(
          (o) => !o.archived && normalizePhone(o.phone) && normalizePhone(o.phone) === normalizePhone(current.phone)
        )
      : [];

    const initial = (current?.customerName || 'م').trim().charAt(0) || 'م';

    bodyEl.innerHTML = `
      <div class="sup-shell">
        <div class="sup-thread-bar">
          <div class="sup-thread-list" role="tablist" aria-label="گفتگوهای پشتیبانی">
            ${
              threads.length
                ? threads
                    .map(
                      (t) => `
                  <button type="button" class="chip ${t.id === activeThreadId ? 'active' : ''}" data-sup-thread="${esc(t.id)}">
                    ${t.resolved ? '✓' : '●'} ${esc(t.customerName)}
                  </button>`
                    )
                    .join('')
                : '<span class="small muted">گفتگویی ثبت نشده</span>'
            }
          </div>
          <button type="button" class="btn btn-sm btn-gold" id="sup-new-thread">＋ جدید</button>
        </div>

        ${
          current
            ? `
          <div class="sup-customer-bar">
            <div class="sup-customer-top">
              <div class="row-head-flex">
                <div class="avatar-badge">${esc(initial)}</div>
                <div>
                  <strong>${esc(current.customerName)}</strong>
                  <div class="small muted mono ltr">${esc(current.phone || 'بدون شماره')}</div>
                </div>
              </div>
              <div class="toolbar">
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
                ? `<div class="sup-orders-strip">
                    <span class="small muted">سفارش‌ها:</span>
                    ${relatedOrders
                      .slice(0, 4)
                      .map(
                        (o) => `
                      <button type="button" class="pill pill-info" data-sup-insert-order="${esc(o.id)}" title="درج وضعیت و بارکد در پیام">
                        #${faNumber(o.code)} · ${esc(o.product)} (${formatToman(o.amount)})
                      </button>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </div>

          <div class="chat-feed" id="sup-feed">
            ${
              (current.messages || []).length
                ? current.messages
                    .map(
                      (m) => `
                  <div class="chat-bubble ${m.from === 'agent' ? 'self' : ''}">
                    <div class="chat-meta">
                      <strong>${m.from === 'agent' ? esc(m.sender || state.settings.operatorName || 'کارشناس') : esc(current.customerName)}</strong>
                      <span>${new Date(m.at).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                    <div>${esc(m.text)}</div>
                  </div>`
                    )
                    .join('')
                : '<p class="muted small">هنوز پیامی در این گفتگو ثبت نشده است.</p>'
            }
          </div>

          <div class="sup-quick-strip" aria-label="پاسخ‌های آماده کارشناس">
            ${SMART_REPLIES.map(
              (r, idx) => `<button type="button" class="chip" data-sup-quick="${idx}">${esc(r.label)}</button>`
            ).join('')}
          </div>

          <form id="sup-send-form" class="sup-composer">
            <textarea
              id="sup-input"
              class="textarea"
              rows="2"
              placeholder="پاسخ کارشناس را بنویسید یا از پاسخ‌های آماده بالا انتخاب کنید..."
            ></textarea>
            <div class="sup-composer-actions">
              <div class="sup-composer-tools">
                <button type="button" class="btn btn-sm" id="sup-log-customer" title="ثبت پیام دریافت‌شده از مشتری">📩 پیام مشتری</button>
                ${
                  current.phone
                    ? `<button type="button" class="btn btn-sm" id="sup-send-wa" title="کپی و ارسال مستقیم در واتساپ">🟢 واتساپ</button>`
                    : ''
                }
              </div>
              <button type="submit" class="btn btn-primary btn-sm sup-send-btn">ارسال پاسخ ➤</button>
            </div>
          </form>`
            : '<div class="empty-state"><strong>گفتگویی وجود ندارد</strong><span>برای شروع، دکمه «＋ جدید» در بالا را بزنید.</span></div>'
        }
      </div>
    `;

    // اسکرول خودکار به آخرین پیام
    const feedEl = bodyEl.querySelector('#sup-feed');
    if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

    bodyEl.querySelectorAll('[data-sup-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeThreadId = btn.dataset.supThread;
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelector('#sup-open-profile')?.addEventListener('click', () => {
      if (current?.phone) ctx?.actions?.openCustomerProfile?.(current.phone);
    });

    bodyEl.querySelector('#sup-new-thread')?.addEventListener('click', () => {
      bodyEl.innerHTML = `
        <form id="sup-create-form" class="stack">
          <div class="form-grid">
            <label class="field">
              <span>نام مشتری *</span>
              <input type="text" class="input" name="customerName" required />
            </label>
            <label class="field">
              <span>موبایل مشتری</span>
              <input type="tel" class="input ltr mono" name="phone" placeholder="0912..." />
            </label>
            <label class="field full">
              <span>پیام یا سوال اولیه مشتری</span>
              <textarea class="textarea" name="firstMsg" rows="3" placeholder="مثلاً: سلام، درباره سایز ۴۲ مدل دربی سوال دارم..."></textarea>
            </label>
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="sup-cancel-new">بازگشت</button>
            <button type="submit" class="btn btn-primary">شروع گفتگو</button>
          </div>
        </form>
      `;

      bodyEl.querySelector('#sup-cancel-new')?.addEventListener('click', () => renderModal(bodyEl));
      bodyEl.querySelector('#sup-create-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const name = cleanText(fd.get('customerName'), 80);
        if (!name) return;
        const firstMsg = cleanText(fd.get('firstMsg'), 600);
        const id = uid('sup');
        store.update((s) => {
          s.supportChat.threads.unshift({
            id,
            customerName: name,
            phone: normalizePhone(fd.get('phone')),
            resolved: false,
            updatedAt: Date.now(),
            messages: firstMsg
              ? [{ id: uid('sm'), from: 'customer', text: firstMsg, at: Date.now() }]
              : [],
          });
        }, `ایجاد گفتگوی پشتیبانی برای ${name}`);
        activeThreadId = id;
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelector('#sup-toggle-resolved')?.addEventListener('click', () => {
      if (!current) return;
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) t.resolved = !t.resolved;
      });
      renderModal(bodyEl);
    });

    bodyEl.querySelectorAll('[data-sup-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reply = SMART_REPLIES[Number(btn.dataset.supQuick)];
        const input = bodyEl.querySelector('#sup-input');
        if (reply && input) {
          input.value = reply.text;
          input.focus();
        }
      });
    });

    bodyEl.querySelectorAll('[data-sup-insert-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const o = relatedOrders.find((x) => x.id === btn.dataset.supInsertOrder);
        const input = bodyEl.querySelector('#sup-input');
        if (!o || !input) return;
        const info = o.barcode
          ? `سفارش #${faNumber(o.code)} (${o.product}) با کد رهگیری ${o.barcode} ارسال شده است.`
          : `سفارش #${faNumber(o.code)} (${o.product}) ثبت شده و در مرحله آماده‌سازی است.`;
        input.value = input.value ? `${input.value}\n${info}` : info;
        input.focus();
      });
    });

    bodyEl.querySelector('#sup-log-customer')?.addEventListener('click', () => {
      const input = bodyEl.querySelector('#sup-input');
      const text = cleanText(input?.value, 800);
      if (!text || !current) {
        showToast('ابتدا متن پیام مشتری را در کادر بنویسید.', 'warn');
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
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#sup-send-wa')?.addEventListener('click', async () => {
      const text = cleanText(bodyEl.querySelector('#sup-input')?.value, 800);
      if (!current?.phone) return;
      if (text) await copyToClipboard(text);
      const url = buildMessengerUrl('whatsapp', current.phone, text || 'سلام از پشتیبانی امپراطور چرم 🌹');
      window.open(url, '_blank', 'noopener,noreferrer');
    });

    bodyEl.querySelector('#sup-send-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = bodyEl.querySelector('#sup-input');
      const text = cleanText(input?.value, 800);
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
      renderModal(bodyEl);
    });
  };

  openDialog({
    title: '🎧 گفتگوی کارشناس و پشتیبانی',
    html: '',
    onMount: (bodyEl) => renderModal(bodyEl),
  });
}
