/**
 * جزئیات تماس تلفنچی: نمایش خلاصه‌ی منظم تماس + همه‌ی فیلدها + پخش/دانلود لحظه‌ای صدا (ضبط مکالمه یا صندوق صوتی).
 * صدا روی سرور ما ذخیره نمی‌شود؛ هر بار از تلفنچی گرفته و فقط در همین صفحه پخش می‌شود و با بستن مودال از حافظه پاک می‌گردد.
 */
import { esc, sessionStore } from '../core/security.js';
import { faNumber, displayJalali } from '../core/jalali.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { renderVideoLoaderHtml } from '../ui/loader.js';

function apiBase() {
  const adapter = getActiveAdapter();
  return String(adapter?.baseUrl || '/api/v1').replace(/\/+$/, '');
}

function authHeaders() {
  return {
    Authorization: `Bearer ${sessionStore.getToken()}`,
    'X-Requested-With': 'EmperorLeatherApp',
  };
}

function friendlyProxyError(status, serverMsg = '') {
  if (status === 412) return 'توکن وب‌سرویس تلفنچی روی سرور ثبت نشده است (فقط مدیر سیستم می‌تواند از تنظیمات وارد کند).';
  if (status === 404) return serverMsg || 'فایل صدا یا جزئیات برای این تماس در تلفنچی یافت نشد.';
  if (status === 413) return 'حجم فایل صدا بیشتر از حد مجاز (۶۰ مگابایت) است.';
  if (status === 504) return 'پاسخ تلفنچی بیش از حد طول کشید؛ چند لحظه بعد دوباره امتحان کنید.';
  if (status === 502) return serverMsg || 'ارتباط سرور با وب‌سرویس تلفنچی برقرار نشد یا توکن معتبر نیست.';
  return serverMsg || `خطا در دریافت از تلفنچی (HTTP ${status})`;
}

function flatten(obj, prefix = '', out = [], depth = 0) {
  if (obj === null || obj === undefined) return out;
  if (typeof obj !== 'object' || depth > 4) {
    out.push([prefix, String(obj)]);
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out, depth + 1);
    else out.push([key, v === false ? 'ندارد' : String(v ?? '')]);
  }
  return out;
}

function pickField(data, keys) {
  const payload = data?.data && typeof data.data === 'object' ? { ...data, ...data.data } : data || {};
  for (const k of keys) {
    if (payload[k] !== undefined && payload[k] !== null && String(payload[k]).trim() !== '') {
      return String(payload[k]).trim();
    }
  }
  return '';
}

function buildSummaryCards(data) {
  const src = pickField(data, ['src', 'caller', 'from', 'caller_number']);
  const dst = pickField(data, ['dst', 'callee', 'to', 'ext', 'extension']);
  const disp = pickField(data, ['disposition', 'status', 'state']);
  const type = pickField(data, ['type', 'direction', 'call_type']);
  const billsec = pickField(data, ['billsec', 'talk_time', 'duration']);
  const startedAt = pickField(data, ['started_at', 'start_time', 'created_at', 'date']);
  const items = [
    src && ['شماره مبدا', src, true],
    dst && ['مقصد / داخلی', dst, true],
    type && ['جهت', type === 'incoming' || type === 'inbound' ? 'ورودی' : type === 'outgoing' || type === 'outbound' ? 'خروجی' : type, false],
    disp && ['وضعیت', disp, false],
    billsec && ['مدت مکالمه', `${faNumber(Number(billsec) || billsec)} ثانیه`, false],
    startedAt && ['زمان ثبت', startedAt.includes('140') ? displayJalali(startedAt) : startedAt, true],
  ].filter(Boolean);
  if (!items.length) return '';
  return `<div class="tf-summary-grid">${items
    .map(
      ([lbl, val, isLtr]) => `<div class="tf-summary-cell">
        <div class="small muted">${esc(lbl)}</div>
        <div class="small fw-bold ${isLtr ? 'ltr' : ''}">${esc(val)}</div>
      </div>`
    )
    .join('')}</div>`;
}

async function apiJson(path, init = {}) {
  const res = await fetch(`${apiBase()}${path}`, { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(friendlyProxyError(res.status, data?.error));
  return data;
}

export function openTelefonchySettings() {
  openTelefonchyCallModal('', { title: '📞 تنظیمات تلفنچی' });
}

export function openTelefonchyCallModal(callId, { title = 'جزئیات تماس تلفنچی' } = {}) {
  const isAdmin = sessionStore.getUser?.()?.role === 'admin';
  const createdObjectUrls = [];
  const revokeAll = () => {
    while (createdObjectUrls.length) {
      const u = createdObjectUrls.pop();
      try {
        URL.revokeObjectURL(u);
      } catch {
        // ignore
      }
    }
  };

  openDialog({
    title,
    html: `
      <div class="view-container gap-sm">
        <div class="small muted inline-busy" id="tf-state">${renderVideoLoaderHtml({ size: 'sm', inline: true, label: 'در حال دریافت از تلفنچی…' })}</div>
        <div id="tf-audio" class="stack"></div>
        <div id="tf-details" class="stack"></div>
        ${
          isAdmin
            ? `<details class="tool-acc" ${callId ? '' : 'open'}><summary class="small fw-bold">⚙️ توکن تلفنچی (فقط مدیر)</summary>
                <div class="stack mt-1">
                  <input class="input ltr" id="tf-token" type="password" autocomplete="off" placeholder="webservice-token را اینجا بگذارید" />
                  <button type="button" class="btn btn-sm btn-primary" id="tf-save">ذخیره روی سرور</button>
                  <label class="small fw-bold" for="tf-ops">👤 اپراتورها (هر خط: شماره و نام)</label>
                  <textarea class="input ltr" id="tf-ops" rows="4" placeholder="09120000001 منصوری"></textarea>
                  <p class="small muted">تماسی که این شماره جواب بدهد به نام او ثبت می‌شود. بقیه‌ی تماس‌ها به نام «منصوری» می‌رود.</p>
                  <button type="button" class="btn btn-sm btn-primary" id="tf-ops-save">ذخیره‌ی اپراتورها</button>
                  <p class="small muted">توکن فقط روی سرور نگه‌داری می‌شود و هرگز به گوشی‌ها برنمی‌گردد.</p>
                </div></details>`
            : ''
        }
      </div>`,
    onMount(body) {
      const dlg = document.getElementById('app-dialog');
      dlg?.addEventListener('close', revokeAll, { once: true });

      const stateEl = body.querySelector('#tf-state');
      const audioEl = body.querySelector('#tf-audio');
      const detEl = body.querySelector('#tf-details');
      const q = encodeURIComponent(callId);
      const hasCall = Boolean(callId);

      const fetchAudioBlob = async (kind, download = false) => {
        const res = await fetch(
          `${apiBase()}/telefonchy/audio?call_id=${q}&kind=${kind}${download ? '&download=1' : ''}`,
          { headers: authHeaders() }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(friendlyProxyError(res.status, data?.error));
        }
        return await res.blob();
      };

      const triggerDownload = (url, kind) => {
        const a = document.createElement('a');
        a.href = url;
        a.download = `telefonchy-${kind}-${String(callId).replace(/[^\w.-]/g, '_')}.mp3`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      };

      const addAudioControl = (kind, playLabel, dlLabel) => {
        const row = document.createElement('div');
        row.className = 'toolbar gap-xs';

        const bPlay = document.createElement('button');
        bPlay.type = 'button';
        bPlay.className = 'btn btn-lg-eq';
        bPlay.textContent = playLabel;

        const bDl = document.createElement('button');
        bDl.type = 'button';
        bDl.className = 'btn btn-sm';
        bDl.textContent = dlLabel;

        bPlay.addEventListener('click', async () => {
          bPlay.disabled = true;
          showToast('در حال دریافت صدا…', 'ok');
          try {
            const blob = await fetchAudioBlob(kind, false);
            const url = URL.createObjectURL(blob);
            createdObjectUrls.push(url);
            const wrap = document.createElement('div');
            wrap.className = 'stack gap-xs';
            const au = document.createElement('audio');
            au.controls = true;
            au.className = 'tf-audio-player';
            au.src = url;
            const dl = document.createElement('a');
            dl.className = 'btn btn-sm';
            dl.href = url;
            dl.download = `telefonchy-${kind}-${String(callId).replace(/[^\w.-]/g, '_')}.mp3`;
            dl.textContent = '⬇️ ذخیره فایل صوتی';
            wrap.append(au, dl);
            row.replaceWith(wrap);
            au.play().catch(() => {});
          } catch (e) {
            showToast(e.message, 'bad');
            bPlay.disabled = false;
          }
        });

        bDl.addEventListener('click', async () => {
          bDl.disabled = true;
          try {
            const blob = await fetchAudioBlob(kind, true);
            const url = URL.createObjectURL(blob);
            createdObjectUrls.push(url);
            triggerDownload(url, kind);
            showToast('فایل صدا آماده دانلود شد.', 'ok');
          } catch (e) {
            showToast(e.message, 'bad');
          } finally {
            bDl.disabled = false;
          }
        });

        row.append(bPlay, bDl);
        audioEl.appendChild(row);
      };

      if (hasCall) {
        if (isAdmin) {
          addAudioControl('call', '🎧 پخش صدای مکالمه', '⬇️ دانلود مکالمه');
          addAudioControl('voicemail', '📼 پخش صندوق صوتی', '⬇️ دانلود صوتی');
        } else {
          const note = document.createElement('p');
          note.className = 'small muted';
          note.textContent = '🎧 شنیدن و دانلود صدای مکالمه فقط برای مدیر سیستم فعال است.';
          audioEl.appendChild(note);
        }
      } else {
        stateEl.textContent = 'توکن و اپراتورهای تلفنچی را از اینجا تنظیم کنید.';
      }

      (hasCall ? apiJson(`/telefonchy/call?call_id=${q}`) : Promise.resolve(null))
        .then((data) => {
          if (!data) return;
          stateEl.textContent = '';
          const summaryHtml = buildSummaryCards(data);
          const rows = flatten(data);
          detEl.innerHTML = rows.length
            ? `${summaryHtml}
              <details class="tool-acc">
                <summary class="small fw-bold">📋 همه‌ی فیلدهای خام تلفنچی (${faNumber(rows.length)})</summary>
                <div class="stack mt-1">
                  ${rows
                    .map(([k, v]) => `<div class="toolbar justify-between small"><span class="muted ltr">${esc(k)}</span><span>${esc(v)}</span></div>`)
                    .join('')}
                </div>
              </details>`
            : '<p class="muted small">اطلاعاتی از تلفنچی برنگشت.</p>';
        })
        .catch((e) => {
          stateEl.textContent = e.message;
        });

      if (isAdmin) {
        apiJson('/telefonchy/config')
          .then((c) => {
            const ta = body.querySelector('#tf-ops');
            if (ta) ta.value = Object.entries(c.operators || {}).map(([k, v]) => `${k} ${v}`).join('\n');
          })
          .catch(() => {});
      }

      body.querySelector('#tf-ops-save')?.addEventListener('click', async () => {
        const operators = {};
        for (const line of String(body.querySelector('#tf-ops')?.value || '').split('\n')) {
          const m = line.trim().match(/^([+\d\s‪‏-]+?)\s+(\S.*)$/);
          const num = m ? m[1].replace(/\D/g, '') : '';
          if (num.length >= 10) operators[num] = m[2].trim();
        }
        try {
          await apiJson('/telefonchy/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operators }),
          });
          showToast('اپراتورها ذخیره شد.', 'ok');
        } catch (e) {
          showToast(e.message, 'bad');
        }
      });

      body.querySelector('#tf-save')?.addEventListener('click', async () => {
        const token = body.querySelector('#tf-token')?.value.trim();
        if (!token) return showToast('توکن را وارد کنید.', 'bad');
        try {
          await apiJson('/telefonchy/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
          });
          body.querySelector('#tf-token').value = '';
          showToast('توکن ذخیره شد. دوباره باز کنید.', 'ok');
        } catch (e) {
          showToast(e.message, 'bad');
        }
      });
    },
  });
}
