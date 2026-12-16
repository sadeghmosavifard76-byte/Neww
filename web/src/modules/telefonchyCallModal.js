/**
 * جزئیات تماس تلفنچی: همه‌ی اطلاعات تماس + پخش/دانلود لحظه‌ای صدا (ضبط مکالمه یا صندوق صوتی).
 * صدا روی سرور ما ذخیره نمی‌شود؛ هر بار از تلفنچی گرفته و فقط در همین صفحه پخش می‌شود.
 */
import { esc, sessionStore } from '../core/security.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';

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

async function apiJson(path, init = {}) {
  const res = await fetch(`${apiBase()}${path}`, { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `خطا (HTTP ${res.status})`);
  return data;
}

export function openTelefonchySettings() {
  openTelefonchyCallModal('', { title: '📞 تنظیمات تلفنچی' });
}

export function openTelefonchyCallModal(callId, { title = 'جزئیات تماس تلفنچی' } = {}) {
  const isAdmin = sessionStore.getUser?.()?.role === 'admin';
  openDialog({
    title,
    html: `
      <div class="view-container gap-sm">
        <div class="small muted" id="tf-state">در حال دریافت از تلفنچی…</div>
        <div id="tf-audio" class="stack"></div>
        <div id="tf-details" class="stack"></div>
        ${
          isAdmin
            ? `<details class="tool-acc" ${callId ? '' : 'open'}><summary class="small fw-bold">⚙️ توکن تلفنچی (فقط مدیر)</summary>
                <div class="stack mt-1">
                  <input class="input ltr" id="tf-token" type="password" autocomplete="off" placeholder="webservice-token را اینجا بگذارید" />
                  <button type="button" class="btn btn-sm btn-primary" id="tf-save">ذخیره روی سرور</button>
                  <label class="small fw-bold" for="tf-ops">👤 اپراتورها (هر خط: شماره و نام)</label>
                  <textarea class="input ltr" id="tf-ops" rows="4" placeholder="09123456789 منصوری"></textarea>
                  <p class="small muted">تماسی که این شماره جواب بدهد به نام او ثبت می‌شود. بقیه‌ی تماس‌ها به نام «منصوری» می‌رود.</p>
                  <button type="button" class="btn btn-sm btn-primary" id="tf-ops-save">ذخیره‌ی اپراتورها</button>
                  <p class="small muted">توکن فقط روی سرور نگه‌داری می‌شود و هرگز به گوشی‌ها برنمی‌گردد.</p>
                </div></details>`
            : ''
        }
      </div>`,
    onMount(body) {
      const stateEl = body.querySelector('#tf-state');
      const audioEl = body.querySelector('#tf-audio');
      const detEl = body.querySelector('#tf-details');
      const q = encodeURIComponent(callId);
      const hasCall = Boolean(callId);

      const playBtn = (kind, label) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-lg-eq';
        b.textContent = label;
        b.addEventListener('click', async () => {
          b.disabled = true;
          showToast('در حال دریافت صدا…', 'ok');
          try {
            const res = await fetch(`${apiBase()}/telefonchy/audio?call_id=${q}&kind=${kind}`, { headers: authHeaders() });
            if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `خطا (HTTP ${res.status})`);
            const url = URL.createObjectURL(await res.blob());
            const wrap = document.createElement('div');
            wrap.className = 'stack';
            const au = document.createElement('audio');
            au.controls = true;
            au.src = url;
            au.style.width = '100%';
            const dl = document.createElement('a');
            dl.className = 'btn btn-sm';
            dl.href = url;
            dl.download = `telefonchy-${callId}.mp3`;
            dl.textContent = '⬇️ دانلود صدا';
            wrap.append(au, dl);
            b.replaceWith(wrap);
            au.play().catch(() => {});
          } catch (e) {
            showToast(e.message, 'bad');
            b.disabled = false;
          }
        });
        audioEl.appendChild(b);
      };
      if (hasCall) {
        playBtn('call', '🎧 پخش صدای مکالمه');
        playBtn('voicemail', '📼 پخش صندوق صوتی');
      } else {
        stateEl.textContent = 'توکن و اپراتورهای تلفنچی را از اینجا تنظیم کنید.';
      }

      (hasCall ? apiJson(`/telefonchy/call?call_id=${q}`) : Promise.resolve(null))
        .then((data) => {
          if (!data) return;
          stateEl.textContent = '';
          const rows = flatten(data);
          detEl.innerHTML = rows.length
            ? `<div class="stack">${rows
                .map(([k, v]) => `<div class="toolbar justify-between small"><span class="muted ltr">${esc(k)}</span><span>${esc(v)}</span></div>`)
                .join('')}</div>`
            : '<p class="muted small">اطلاعاتی برنگشت.</p>';
        })
        .catch((e) => {
          stateEl.textContent = e.message;
        });

      apiJson('/telefonchy/config')
        .then((c) => {
          const ta = body.querySelector('#tf-ops');
          if (ta) ta.value = Object.entries(c.operators || {}).map(([k, v]) => `${k} ${v}`).join('\n');
        })
        .catch(() => {});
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
