/**
 * پنل یکپارچه تیم و دسترسی‌ها (ساده‌سازی‌شده — موبایل ۳۶۰px، بدون style inline)
 * - ادغام اعضای تیم و حساب‌های ورود در یک فهرست واحد (هر ردیف ۶۴px)
 * - مدیر کل (شما) همیشه در ردیف اول با برچسب «شما» و بدون دکمه‌های ویرایش/حذف
 * - ویزارد سه‌مرحله‌ای «➕ همکار جدید» با ۵ کارت نقش بزرگ
 * - عدم دست‌کاری در APIهای موجود (/admin/users, /admin/sessions, /admin/invites, /admin/audit)
 */
import { esc, cleanText, safeJsonParse, sessionStore, ROLE_PRESETS } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { resolveServerApiBase } from '../ui/invitePage.js';
import {
  findPossibleDuplicatePerson,
  upsertDirectoryCachePerson,
  removeDirectoryCachePerson,
  writeCachedTeamDirectory,
  ensureSellerNameInList,
  normalizePersonName,
} from '../ui/teamDirectory.js';

export const LEGACY_TO_SERVER_ROLE_MAP = Object.freeze([
  { id: 'none', label: 'فقط لیست', serverRole: 'viewer', note: 'بدون دسترسی ویرایش' },
  { id: 'viewer', label: 'فقط مشاهده', serverRole: 'viewer', note: 'مشاهده با شماره پنهان' },
  { id: 'packer', label: 'بسته‌بندی', serverRole: 'packer', note: 'سفارش، ارسال و بسته‌بندی (بدون تماس/آدرس)' },
  { id: 'operator', label: 'فروش', serverRole: 'staff', note: 'سفارش، مشتری و تماس' },
  { id: 'crm_only', label: 'پیگیری و تماس', serverRole: 'staff', note: 'مشتریان و پیگیری تماس‌ها' },
  { id: 'seller', label: 'فروشنده', serverRole: 'staff', note: 'هم‌معنی فروش' },
  { id: 'accountant', label: 'حسابدار', serverRole: 'accountant', note: 'گزارش‌های مالی و مشاهده سفارش' },
  { id: 'supervisor', label: 'سرپرست', serverRole: 'staff', note: 'همکار با دسترسی گسترده‌تر' },
]);

/** ۵ کارت نقش ساده در ویزارد «➕ همکار جدید» (نگاشت خودکار نقش در پس‌زمینه) */
export const WIZARD_ROLE_CARDS = Object.freeze([
  { id: 'operator', icon: '🛒', label: 'فروش', desc: 'سفارش‌ها، مشتریان و ثبت تماس', serverRole: 'staff' },
  { id: 'packer', icon: '📦', label: 'بسته‌بندی', desc: 'آماده‌سازی، ارسال و بارکد مرسوله‌ها', serverRole: 'packer' },
  { id: 'accountant', icon: '🧾', label: 'حسابدار', desc: 'حسابداری، هزینه‌ها و مشاهده سفارش‌ها', serverRole: 'accountant' },
  { id: 'viewer', icon: '👁️', label: 'فقط مشاهده', desc: 'فقط دیدن سفارش‌ها با شماره پنهان', serverRole: 'viewer' },
  { id: 'crm_only', icon: '☎️', label: 'پیگیری و تماس', desc: 'تماس‌ها، یادآورها و پیگیری مشتریان', serverRole: 'staff' },
]);

export const SERVER_ROLE_LABELS = Object.freeze({
  accountant: '🧾 حسابدار',
  staff: '👤 همکار',
  viewer: '👁️ فقط مشاهده',
});

export const USER_STATUS_META = Object.freeze({
  invited: { label: 'دعوت‌شده', cls: 'pill-gold', dot: 'is-gold', active: true },
  active: { label: 'فعال', cls: 'pill-ok', dot: 'is-ok', active: true },
  disabled: { label: 'غیرفعال', cls: 'pill-warn', dot: 'is-off', active: false },
  blocked: { label: 'مسدود', cls: 'pill-bad', dot: 'is-bad', active: false },
  deleted: { label: 'حذف‌شده', cls: 'pill-muted', dot: 'is-off', active: false },
});

const PRESET_SHORT_LABELS = Object.freeze({
  admin: 'مدیر کل',
  operator: 'فروش',
  sales: 'فروش',
  seller: 'فروش',
  packer: 'بسته‌بندی',
  accountant: 'حسابدار',
  viewer: 'فقط مشاهده',
  crm_only: 'پیگیری و تماس',
  supervisor: 'سرپرست',
  none: 'بدون دسترسی',
});

const AUDIT_EVENT_LABELS = Object.freeze({
  login_ok: 'ورود موفق',
  login_fail: 'ورود ناموفق',
  logout: 'خروج',
  invite_accept: 'پذیرش لینک ورود',
  invite_issue: 'ساخت لینک ورود',
  invite_revoke: 'لغو لینک ورود',
  password_change: 'تغییر رمز عبور',
  user_create: 'افزودن همکار',
  user_update: 'ویرایش مشخصات',
  user_update_failed: 'خطا در تغییر دسترسی',
  role_change: 'تغییر دسترسی',
  user_status: 'تغییر وضعیت همکار',
  session_revoke: 'خروج از دستگاه',
  forbidden_403: 'تلاش غیرمجاز',
  finance_edit: 'تغییر مالی',
  backup_create: 'ساخت پشتیبان',
  backup_download: 'دانلود پشتیبان',
  backup_restore: 'بازیابی پشتیبان',
  backup_delete: 'حذف پشتیبان',
  dm_supervise_view: 'بازدید نظارتی پیام خصوصی',
  product_photo_upload: 'افزودن عکس محصول',
  product_photo_replace: 'جایگزینی عکس محصول',
  product_photo_delete: 'حذف عکس محصول',
});

export function mapPresetToServerRole(presetOrRoleKey) {
  const key = String(presetOrRoleKey || '').trim().toLowerCase();
  if (key === 'accountant') return 'accountant';
  if (key === 'viewer' || key === 'none') return 'viewer';
  if (key === 'packer') return 'packer';
  if (key === 'sales' || key === 'seller' || key === 'operator' || key === 'crm_only') return 'staff';
  if (key === 'supervisor' || key === 'admin') return 'staff';
  return 'staff';
}

export function hasDuplicateServerEmail(email, serverUsers = []) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return false;
  return (Array.isArray(serverUsers) ? serverUsers : []).some(
    (u) => String(u?.email || '').trim().toLowerCase() === norm
  );
}

export function buildInviteShareUrl(invitePath = '') {
  const path = String(invitePath || '').trim();
  if (!path) return '';
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '';
  return origin ? `${origin}${path.startsWith('/') ? '' : '/'}${path}` : path;
}

function getInitialChar(name = '') {
  const s = String(name || '').trim();
  return s ? s.slice(0, 1) : '؟';
}

function normEmail(e) {
  return String(e || '').trim().toLowerCase();
}

/**
 * ادغام رکوردهای تیم و حساب‌های ورود در یک فهرست واحد (بدون ردیف تکراری)
 * ردیف اول همیشه کاربر فعلی (مدیر) است.
 */
export function buildUnifiedTeamList({ localUsers = [], serverUsers = [], currentUser = null } = {}) {
  const myEmail = normEmail(currentUser?.email);
  const myName = String(currentUser?.name || '').trim();
  const seenLocalIds = new Set();
  const byEmail = new Map();

  for (const lu of Array.isArray(localUsers) ? localUsers : []) {
    if (!lu) continue;
    const em = normEmail(lu.email);
    if (em) byEmail.set(em, lu);
  }

  const rows = [];
  let hasSelf = false;

  for (const su of Array.isArray(serverUsers) ? serverUsers : []) {
    if (!su || su.status === 'deleted') continue;
    const em = normEmail(su.email);
    const lu = em ? byEmail.get(em) : null;
    if (lu?.id) seenLocalIds.add(lu.id);
    const isSelf = Boolean((myEmail && em === myEmail) || (currentUser?.uid && su.id === currentUser.uid));
    if (isSelf) hasSelf = true;
    const roleKey = su.perms?.roleKey || su.roleKey || lu?.roleKey || su.role || 'staff';
    const jobLabel = PRESET_SHORT_LABELS[roleKey] || lu?.job || SERVER_ROLE_LABELS[su.role]?.replace(/^[^\s]+\s*/, '') || 'همکار';
    const st = USER_STATUS_META[su.status] || USER_STATUS_META.active;
    rows.push({
      key: `srv:${su.id}`,
      serverUser: su,
      localUser: lu || null,
      id: su.id,
      name: su.name || lu?.name || su.email || 'همکار',
      email: su.email || lu?.email || '',
      jobLabel,
      roleKey,
      status: su.status || 'active',
      statusLabel: st.label,
      dotCls: st.dot,
      isActive: Boolean(st.active),
      hasAccount: true,
      isSelf,
    });
  }

  for (const lu of Array.isArray(localUsers) ? localUsers : []) {
    if (!lu || seenLocalIds.has(lu.id)) continue;
    const em = normEmail(lu.email);
    const isSelf = Boolean(
      !hasSelf &&
        ((myEmail && em && em === myEmail) ||
          (myName && String(lu.name || '').trim() === myName) ||
          lu.roleKey === 'admin')
    );
    if (isSelf) hasSelf = true;
    const roleKey = lu.roleKey || 'operator';
    const isActive = lu.active !== false;
    const jobLabel = isSelf && lu.roleKey === 'admin'
      ? 'مدیر کل'
      : (PRESET_SHORT_LABELS[roleKey] || lu.job || 'همکار');
    rows.push({
      key: `loc:${lu.id}`,
      serverUser: null,
      localUser: lu,
      id: lu.id,
      name: lu.name || 'همکار',
      email: lu.email || '',
      jobLabel,
      roleKey,
      status: isActive ? 'active' : 'disabled',
      statusLabel: isActive ? 'فعال' : 'غیرفعال',
      dotCls: isActive ? 'is-ok' : 'is-off',
      isActive,
      hasAccount: isSelf && Boolean(currentUser?.role === 'admin'),
      isSelf,
    });
  }

  if (!hasSelf && currentUser && currentUser.role === 'admin') {
    rows.unshift({
      key: 'self:admin',
      serverUser: null,
      localUser: null,
      id: 'self',
      name: currentUser.name || 'مدیر کل',
      email: currentUser.email || '',
      jobLabel: 'مدیر کل',
      roleKey: 'admin',
      status: 'active',
      statusLabel: 'فعال',
      dotCls: 'is-ok',
      isActive: true,
      hasAccount: true,
      isSelf: true,
    });
  }

  // مدیر (شما) همیشه ردیف اول؛ فعال‌ها بالا، غیرفعال‌ها پایین
  rows.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
  });

  return rows;
}

async function adminFetch(store, path, options = {}) {
  const apiBase = resolveServerApiBase(store);
  const token = sessionStore.getToken();
  const res = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  const json = text ? safeJsonParse(text, null) : null;
  if (!res.ok) {
    if (res.status === 401) sessionStore.clear('unauthorized');
    const err = new Error(
      res.status === 403
        ? 'دسترسی این کار برای حساب شما فعال نیست.'
        : json?.error || 'انجام این کار ناموفق بود.'
    );
    err.status = res.status;
    throw err;
  }
  return json || {};
}

async function copyTextSafe(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'visually-hidden';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** باز کردن پنجره راهنمای ساده نقش‌ها (جایگزین جدول شلوغ قبلی) */
export function openTeamHelpDialog() {
  openDialog({
    title: 'راهنمای دسترسی همکاران',
    bottomSheet: true,
    html: `
      <div class="stack gap-xs">
        <p class="small"><strong>🛒 فروش:</strong> سفارش‌ها، مشتریان و ثبت تماس‌های خودش را می‌بیند.</p>
        <p class="small"><strong>📦 بسته‌بندی:</strong> صف بسته‌بندی، ارسال‌ها و بارکد مرسوله‌ها را مدیریت می‌کند.</p>
        <p class="small"><strong>🧾 حسابدار:</strong> حسابداری و گزارش‌های مالی را می‌بیند و سفارش‌ها را بررسی می‌کند.</p>
        <p class="small"><strong>👁️ فقط مشاهده:</strong> فقط فهرست سفارش‌ها را می‌بیند (بدون شماره و بدون اطلاعات مالی).</p>
        <p class="small muted">روی نام هر همکار بزنید تا دسترسی‌هایش را در بخش «تنظیم دقیق‌تر» تغییر دهید.</p>
      </div>
    `,
  });
}

/**
 * ویزارد سه‌مرحله‌ای «➕ همکار جدید» (با پشتیبانی از ساخت حساب و دریافت لینک ورود)
 */
export function openNewColleagueWizard({
  ctx,
  serverUsers = [],
  prefillMember = null,
  onCreated = null,
} = {}) {
  let step = 1;
  let draftName = String(prefillMember?.name || '').trim();
  let draftEmail = String(prefillMember?.email || '').trim().toLowerCase();
  let draftRoleKey = WIZARD_ROLE_CARDS.some((c) => c.id === prefillMember?.roleKey)
    ? prefillMember.roleKey
    : 'operator';
  let createdInvite = null;
  let busy = false;
  let dupCandidate = null;
  let ignoreDupOnce = false;

  const isOnlineAdmin = () => {
    const u = sessionStore.getUser();
    return Boolean(sessionStore.isAuthenticated() && u && u.role === 'admin' && !u.sid);
  };

  openDialog({
    title: prefillMember ? `ساخت حساب برای «${prefillMember.name}»` : '➕ همکار جدید',
    bottomSheet: true,
    html: `<div id="tm-wiz-host" class="stack gap-sm"></div>`,
    onMount(body, close) {
      const host = body.querySelector('#tm-wiz-host');
      if (!host) return;

      const renderStep = () => {
        if (createdInvite) {
          const shareUrl = buildInviteShareUrl(createdInvite.path);
          host.innerHTML = `
            <div class="srv-invite-once stack gap-xs" role="status">
              <strong>✅ لینک ورود آماده است (${esc(draftName)})</strong>
              <p class="small">این لینک فقط همین یک‌بار نمایش داده می‌شود و تا ۲۴ ساعت اعتبار دارد.</p>
              <input class="input ltr" id="tm-wiz-url" readonly value="${esc(shareUrl)}" />
              <div class="tool-btn-grid-2">
                <button type="button" class="btn btn-primary btn-lg-eq" id="tm-wiz-copy">📋 کپی لینک</button>
                <button type="button" class="btn btn-lg-eq" id="tm-wiz-done">تمام</button>
              </div>
            </div>
          `;
          host.querySelector('#tm-wiz-copy')?.addEventListener('click', async () => {
            const ok = await copyTextSafe(shareUrl);
            showToast(ok ? 'لینک ورود کپی شد ✔' : 'لینک را از کادر بالا کپی کنید.', ok ? 'ok' : 'warn');
          });
          host.querySelector('#tm-wiz-done')?.addEventListener('click', close);
          return;
        }

        const roleCard = WIZARD_ROLE_CARDS.find((c) => c.id === draftRoleKey) || WIZARD_ROLE_CARDS[0];
        const online = isOnlineAdmin();

        host.innerHTML = `
          <div class="tm-wiz-steps" aria-label="مراحل افزودن همکار">
            <span class="tm-wiz-dot ${step >= 1 ? 'is-on' : ''}">۱</span>
            <span class="tm-wiz-line"></span>
            <span class="tm-wiz-dot ${step >= 2 ? 'is-on' : ''}">۲</span>
            <span class="tm-wiz-line"></span>
            <span class="tm-wiz-dot ${step >= 3 ? 'is-on' : ''}">۳</span>
          </div>

          <form id="usr-form" class="stack gap-sm">
            ${step === 1 ? `
              <div class="field">
                <label for="uf-name">نام همکار (نام اپراتور در تلفنچی) *</label>
                <input class="input" id="uf-name" required maxlength="60" value="${esc(draftName)}" placeholder="مثلاً منصوری" />
              </div>
              <div class="field">
                <label for="uf-email">ایمیل برای ورود${online ? ' *' : ' (اختیاری)'}</label>
                <input class="input ltr" id="uf-email" type="email" maxlength="120" value="${esc(draftEmail)}" placeholder="name@example.com" ${online ? 'required' : ''} />
              </div>
              ${
                dupCandidate
                  ? `<div class="tm-dup-suggest stack gap-xs" role="alert">
                      <p class="small"><strong>⚠️ نام مشابه پیدا شد:</strong> «${esc(dupCandidate.name)}» قبلاً ثبت شده است. می‌خواهید با همین نفر ادغام شود؟</p>
                      <div class="toolbar gap-xs">
                        <button type="button" class="btn btn-sm btn-gold" id="tm-dup-merge">✓ ادغام با «${esc(dupCandidate.name)}»</button>
                        <button type="button" class="btn btn-sm" id="tm-dup-ignore">نفر جدید است</button>
                      </div>
                    </div>`
                  : ''
              }
              <div class="tool-btn-grid-2">
                <button type="button" class="btn btn-lg-eq" id="tm-wiz-cancel">انصراف</button>
                <button type="submit" class="btn btn-primary btn-lg-eq" id="tm-wiz-next1">${online ? 'ادامه ←' : 'افزودن همکار'}</button>
              </div>
            ` : ''}

            ${step === 2 ? `
              <div class="small muted">نقش اصلی ${esc(draftName)} را انتخاب کنید:</div>
              <div class="tm-role-grid">
                ${WIZARD_ROLE_CARDS.map((c) => `
                  <button type="button" class="tm-role-card ${draftRoleKey === c.id ? 'is-selected' : ''}" data-wiz-role="${esc(c.id)}">
                    <span class="tm-role-ic" aria-hidden="true">${c.icon}</span>
                    <span class="tm-role-copy">
                      <strong>${esc(c.label)}</strong>
                      <span class="small muted">${esc(c.desc)}</span>
                    </span>
                  </button>
                `).join('')}
              </div>
              <div class="tool-btn-grid-2">
                <button type="button" class="btn btn-lg-eq" id="tm-wiz-back2">→ قبلی</button>
                <button type="button" class="btn btn-primary btn-lg-eq" id="tm-wiz-next2">ادامه ←</button>
              </div>
            ` : ''}

            ${step === 3 ? `
              <div class="tm-wiz-summary">
                <div><span class="muted">نام:</span> <strong>${esc(draftName)}</strong></div>
                <div><span class="muted">ایمیل:</span> <strong class="ltr">${esc(draftEmail || '—')}</strong></div>
                <div><span class="muted">نقش:</span> <strong>${roleCard.icon} ${esc(roleCard.label)}</strong></div>
              </div>
              <div class="tool-btn-grid-2">
                <button type="button" class="btn btn-lg-eq" id="tm-wiz-back3" ${busy ? 'disabled' : ''}>→ قبلی</button>
                <button type="submit" class="btn btn-primary btn-lg-eq" id="tm-wiz-submit" ${busy ? 'disabled' : ''}>${busy ? 'در حال ساخت...' : 'ساخت و دریافت لینک ورود'}</button>
              </div>
            ` : ''}
          </form>
        `;

        host.querySelector('#tm-wiz-cancel')?.addEventListener('click', close);
        host.querySelector('#tm-dup-merge')?.addEventListener('click', () => {
          if (dupCandidate?.name) {
            draftName = dupCandidate.name;
            if (!draftEmail && dupCandidate.email) draftEmail = dupCandidate.email;
            if (dupCandidate.id && !prefillMember) prefillMember = dupCandidate;
          }
          dupCandidate = null;
          ignoreDupOnce = true;
          renderStep();
        });
        host.querySelector('#tm-dup-ignore')?.addEventListener('click', () => {
          dupCandidate = null;
          ignoreDupOnce = true;
          renderStep();
        });
        host.querySelector('#tm-wiz-back2')?.addEventListener('click', () => { step = 1; renderStep(); });
        host.querySelector('#tm-wiz-back3')?.addEventListener('click', () => { step = 2; renderStep(); });
        host.querySelector('#tm-wiz-next2')?.addEventListener('click', () => { step = 3; renderStep(); });

        host.querySelectorAll('[data-wiz-role]').forEach((btn) => {
          btn.addEventListener('click', () => {
            draftRoleKey = btn.dataset.wizRole || 'operator';
            renderStep();
          });
        });

        host.querySelector('#usr-form')?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (busy) return;

          if (step === 1) {
            const rawName = cleanText(String(host.querySelector('#uf-name')?.value || '').replace(/\s+/g, ' '), 60);
            const rawEmail = cleanText(host.querySelector('#uf-email')?.value || '', 120).toLowerCase();
            if (!rawName || !/[\p{L}]/u.test(rawName)) {
              showToast('نام همکار باید شامل حروف باشد.', 'bad');
              host.querySelector('#uf-name')?.focus();
              return;
            }
            draftName = rawName;
            draftEmail = rawEmail;

            // بررسی تکراری‌های احتمالی با نرمال‌سازی فارسی/عربی و القاب
            if (!ignoreDupOnce && !prefillMember) {
              const localList = Array.isArray(ctx.store.getState().users) ? ctx.store.getState().users : [];
              const candidates = [
                ...(Array.isArray(serverUsers) ? serverUsers.filter((u) => u && u.status !== 'deleted') : []),
                ...localList.filter((u) => u && u.roleKey !== 'admin'),
              ];
              const hit = findPossibleDuplicatePerson(draftName, candidates);
              if (hit && normalizePersonName(hit.name) !== '') {
                dupCandidate = hit;
                renderStep();
                return;
              }
            }

            if (online) {
              if (!draftEmail) {
                showToast('ایمیل همکار برای ساخت لینک ورود الزامی است.', 'bad');
                host.querySelector('#uf-email')?.focus();
                return;
              }
              if (hasDuplicateServerEmail(draftEmail, serverUsers)) {
                showToast('این ایمیل قبلاً برای همکار دیگری ثبت شده است.', 'bad');
                host.querySelector('#uf-email')?.focus();
                return;
              }
              step = 2;
              renderStep();
              return;
            }

            // حالت آفلاین / محلی (بدون اتصال مدیریتی)
            await saveLocalOnlyMember();
            return;
          }

          if (step === 3 && online) {
            await createOnlineMember();
          }
        });
      };

      const saveLocalOnlyMember = async () => {
        busy = true;
        try {
          const id = prefillMember?.id || `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          const preset = ROLE_PRESETS[draftRoleKey] || ROLE_PRESETS.operator || {};
          const basePermissions = Array.isArray(preset.permissions)
            ? preset.permissions.filter((k) => k && k !== '*')
            : [];
          const baseSections = Array.isArray(preset.sections) && preset.sections.length
            ? [...preset.sections]
            : (draftRoleKey === 'accountant' ? ['o', 'priv', 'v2'] : ['o', 'v2', 'w1']);
          const newUser = {
            id,
            name: draftName,
            job: PRESET_SHORT_LABELS[draftRoleKey] || 'همکار',
            email: draftEmail,
            roleKey: draftRoleKey,
            canViewPrivate:
              draftRoleKey === 'accountant' ||
              draftRoleKey === 'crm_only' ||
              baseSections.includes('priv') ||
              basePermissions.includes('priv.view'),
            sections: baseSections,
            permissions: basePermissions,
            active: true,
          };
          ctx.store.update((s) => {
            if (!Array.isArray(s.users)) s.users = [];
            const idx = s.users.findIndex((x) => x.id === id);
            if (idx >= 0) s.users[idx] = { ...s.users[idx], ...newUser };
            else s.users.push(newUser);
            if (Array.isArray(s.lists?.sellers) && !s.lists.sellers.includes(draftName)) {
              s.lists.sellers.push(draftName);
            }
          }, `افزودن عضو جدید: ${draftName}`);
          showToast('عضو جدید اضافه شد.', 'ok');
          close();
          await onCreated?.(newUser);
        } finally {
          busy = false;
        }
      };

      const createOnlineMember = async () => {
        busy = true;
        renderStep();
        try {
          const roleCard = WIZARD_ROLE_CARDS.find((c) => c.id === draftRoleKey) || WIZARD_ROLE_CARDS[0];
          const created = await adminFetch(ctx.store, '/admin/users', {
            method: 'POST',
            body: JSON.stringify({
              name: draftName,
              title: roleCard.label,
              email: draftEmail,
              role: roleCard.serverRole,
            }),
          });

          // ادغام با رکورد موجود بدون ساخت ردیف تکراری
          const curLocal = Array.isArray(ctx.store.getState().users) ? ctx.store.getState().users : [];
          const matchIdx = prefillMember?.id
            ? curLocal.findIndex((x) => x.id === prefillMember.id)
            : curLocal.findIndex((x) => normEmail(x?.email) === draftEmail);

          ctx.store.update((s) => {
            if (!Array.isArray(s.users)) s.users = [];
            if (matchIdx >= 0 && s.users[matchIdx]) {
              s.users[matchIdx].email = created.user?.email || draftEmail;
              s.users[matchIdx].name = draftName;
              s.users[matchIdx].job = roleCard.label;
              s.users[matchIdx].roleKey = draftRoleKey;
              s.users[matchIdx].serverUserId = created.user?.id;
            }
            if (!s.lists) s.lists = {};
            s.lists.sellers = ensureSellerNameInList(s.lists.sellers, draftName);
          }, `افزودن همکار: ${draftName}`);

          // همگام‌سازی فوری با کش منبع واحد چت و گروه‌ها
          upsertDirectoryCachePerson({
            name: draftName,
            title: roleCard.label,
            role: roleCard.serverRole,
            roleKey: draftRoleKey,
          });

          createdInvite = created.invite || null;
          showToast('همکار اضافه شد؛ در چت، گروه‌ها و فروشنده‌ها هم در دسترس است ✔', 'ok');
          await onCreated?.(created.user || null);
          if (createdInvite) {
            renderStep();
          } else {
            close();
          }
        } catch (err) {
          showToast(err?.message || 'ساخت حساب انجام نشد.', 'bad');
          busy = false;
          renderStep();
        }
      };

      renderStep();
    },
  });
}

/**
 * رندر یکپارچه فهرست تیم و دسترسی‌ها داخل کارت اصلی «تیم»
 */
export async function mountServerUsersSection({ container, ctx, openAccessEditor = null }) {
  if (!container) return;
  const sessUser = sessionStore.getUser();
  const isAuthenticated = sessionStore.isAuthenticated();
  const isOnlineAdmin = Boolean(isAuthenticated && sessUser && sessUser.role === 'admin' && !sessUser.sid);

  let serverUsers = [];
  let pendingInvites = [];
  let oneTimeInvite = null;
  let confirmDeleteId = '';
  let searchTerm = '';
  let loadError = '';

  const loadData = async () => {
    if (!isOnlineAdmin) return;
    try {
      const uRes = await adminFetch(ctx.store, '/admin/users');
      serverUsers = Array.isArray(uRes.users) ? uRes.users : [];
      pendingInvites = Array.isArray(uRes.invites) ? uRes.invites : [];
      // همگام‌سازی کش منبع واحد چت با حساب‌های فعال سرور (بدون ایمیل)
      writeCachedTeamDirectory(
        serverUsers
          .filter((u) => u && u.status === 'active')
          .map((u) => ({
            name: u.name,
            title: u.title || '',
            role: u.role || 'staff',
            roleKey: u.roleKey || u.perms?.roleKey || u.role || 'staff',
          }))
      );
      loadError = '';
    } catch (err) {
      loadError = err?.message || 'خطا در دریافت فهرست همکاران.';
    }
  };

  await loadData();

  const renderRow = (row) => {
    const isConfirmDel = confirmDeleteId === row.key;
    const inv = row.serverUser ? pendingInvites.find((i) => i && i.userId === row.serverUser.id && i.status === 'pending') : null;
    const canManage = !row.isSelf;
    return `
      <article class="member-card member-row-simple tm-row ${row.isActive ? '' : 'is-inactive'}" data-srv-user="${esc(row.id)}" ${row.isSelf ? 'data-tm-self="1"' : ''}>
        <button type="button" class="tm-row-tap" ${canManage ? `data-srv-edit-access="${esc(row.id)}" data-tm-key="${esc(row.key)}"` : 'disabled'}>
          <span class="tm-avatar" aria-hidden="true">${esc(getInitialChar(row.name))}</span>
          <span class="member-row-main">
            <span class="tm-name-line">
              <strong class="member-row-name">${esc(row.name)}</strong>
              ${row.isSelf ? '<span class="pill pill-info">شما</span>' : ''}
              ${!row.hasAccount && !row.isSelf ? '<span class="pill pill-muted">بدون حساب</span>' : ''}
            </span>
            <span class="tm-sub-line small muted">
              <span class="tm-status-dot ${esc(row.dotCls)}" aria-hidden="true"></span>
              <span>${esc(row.jobLabel)} · ${esc(row.statusLabel)}</span>
            </span>
          </span>
        </button>
        ${canManage ? `
          <details class="srv-more-details">
            <summary class="ua-more-btn" aria-label="گزینه‌های ${esc(row.name)}">⋮</summary>
            <div class="srv-more-body stack gap-xs">
              ${row.email ? `<div class="member-email ltr small muted">${esc(row.email)}</div>` : ''}
              <div class="toolbar gap-xs">
                ${row.hasAccount ? `
                  <button type="button" class="btn btn-sm" data-srv-act="${row.status === 'invited' || inv ? 'invite' : 'reset-link'}" data-id="${esc(row.id)}">🔑 لینک ورود جدید</button>
                  ${row.status === 'active'
                    ? `<button type="button" class="btn btn-sm" data-srv-act="disable" data-id="${esc(row.id)}">غیرفعال کردن</button>`
                    : `<button type="button" class="btn btn-sm btn-primary" data-srv-act="enable" data-id="${esc(row.id)}">فعال کردن</button>`}
                  <button type="button" class="btn btn-sm btn-warn" data-srv-act="revoke-sessions" data-id="${esc(row.id)}">خروج از همه‌ی دستگاه‌ها</button>
                  ${isConfirmDel
                    ? `<button type="button" class="btn btn-sm btn-danger" data-srv-act="delete" data-id="${esc(row.id)}">تأیید حذف؟</button>
                       <button type="button" class="btn btn-sm" data-srv-cancel-del="1">انصراف</button>`
                    : `<button type="button" class="btn btn-sm btn-danger" data-srv-ask-del="${esc(row.key)}">حذف</button>`}
                ` : `
                  <button type="button" class="btn btn-sm btn-gold" data-tm-create-acct="${esc(row.localUser?.id || '')}">ساخت حساب و لینک ورود</button>
                  ${row.localUser ? `
                    <button type="button" class="btn btn-sm" data-tm-toggle-loc="${esc(row.localUser.id)}">${row.isActive ? 'غیرفعال کردن' : 'فعال کردن'}</button>
                    ${isConfirmDel
                      ? `<button type="button" class="btn btn-sm btn-danger" data-tm-del-loc="${esc(row.localUser.id)}">تأیید حذف؟</button>
                         <button type="button" class="btn btn-sm" data-srv-cancel-del="1">انصراف</button>`
                      : `<button type="button" class="btn btn-sm btn-danger" data-srv-ask-del="${esc(row.key)}">حذف</button>`}
                  ` : ''}
                `}
              </div>
            </div>
          </details>
        ` : ''}
      </article>
    `;
  };

  const render = () => {
    const localUsers = Array.isArray(ctx.store.getState().users) ? ctx.store.getState().users : [];
    const allRows = buildUnifiedTeamList({
      localUsers,
      serverUsers,
      currentUser: isOnlineAdmin ? sessUser : { name: ctx.store.getState().settings?.operatorName, role: 'admin' },
    });

    const activeCount = allRows.filter((r) => r.isActive).length;
    const showSearch = allRows.length > 8;
    const q = searchTerm.trim().toLowerCase();
    const filtered = q
      ? allRows.filter((r) => `${r.name} ${r.email} ${r.jobLabel}`.toLowerCase().includes(q))
      : allRows;

    const activeRows = filtered.filter((r) => r.isActive && (r.hasAccount || r.isSelf || !isOnlineAdmin));
    const inactiveRows = filtered.filter((r) => !r.isActive && (r.hasAccount || !isOnlineAdmin));
    const legacyLocalRows = isOnlineAdmin
      ? filtered.filter((r) => !r.hasAccount && !r.isSelf)
      : [];

    const inviteBannerHtml = oneTimeInvite
      ? `
        <div class="srv-invite-once stack gap-xs" role="status">
          <div class="order-card-top">
            <strong>🔗 لینک ورود جدید (${esc(oneTimeInvite.email || '')})</strong>
            <button type="button" class="btn btn-sm" id="srv-close-invite-once">بستن</button>
          </div>
          <p class="small">این لینک فقط همین یک‌بار نمایش داده می‌شود و تا ۲۴ ساعت اعتبار دارد.</p>
          <input class="input ltr" id="srv-invite-url-box" readonly value="${esc(buildInviteShareUrl(oneTimeInvite.path))}" />
          <button type="button" class="btn btn-primary btn-sm" id="srv-copy-invite-once">📋 کپی لینک ورود</button>
        </div>
      `
      : '';

    const renderLegacyRow = (row) => {
      const isConfirmDel = confirmDeleteId === row.key;
      return `
        <article class="member-card member-row-simple tm-row is-legacy" data-tm-legacy="${esc(row.id)}">
          <div class="tm-row-tap">
            <span class="tm-avatar" aria-hidden="true">${esc(getInitialChar(row.name))}</span>
            <span class="member-row-main">
              <strong class="member-row-name">${esc(row.name)}</strong>
              <span class="tm-sub-line small muted">${esc(row.jobLabel)} · بدون حساب (در چت نمایش داده نمی‌شود)</span>
            </span>
          </div>
          <div class="toolbar gap-xs">
            <button type="button" class="btn btn-sm btn-gold" data-tm-create-acct="${esc(row.localUser?.id || '')}">ساخت حساب</button>
            ${
              isConfirmDel
                ? `<button type="button" class="btn btn-sm btn-danger" data-tm-del-loc="${esc(row.localUser?.id || '')}">تأیید حذف؟</button>
                   <button type="button" class="btn btn-sm" data-srv-cancel-del="1">انصراف</button>`
                : `<button type="button" class="btn btn-sm btn-danger" data-srv-ask-del="${esc(row.key)}">حذف</button>`
            }
          </div>
        </article>
      `;
    };

    container.innerHTML = `
      <div class="stack gap-sm">
        <div class="tm-summary-line small muted">${faNumber(activeRows.length + inactiveRows.length)} همکار با حساب · ${faNumber(activeRows.length)} فعال</div>
        ${showSearch ? `<input class="input" id="tm-search-in" type="search" placeholder="جستجو در نام یا شغل همکاران..." value="${esc(searchTerm)}" />` : ''}
        ${loadError ? `<div class="section-alert-bar is-danger"><span>${esc(loadError)}</span></div>` : ''}
        ${inviteBannerHtml}
        <div class="stack gap-xs">
          ${activeRows.length ? activeRows.map(renderRow).join('') : '<p class="small muted">همکاری با این جستجو پیدا نشد.</p>'}
        </div>
        ${inactiveRows.length ? `
          <div class="tm-inactive-group stack gap-xs">
            <div class="small muted fw-bold">غیرفعال‌ها (${faNumber(inactiveRows.length)})</div>
            ${inactiveRows.map(renderRow).join('')}
          </div>
        ` : ''}
        ${legacyLocalRows.length ? `
          <details class="tm-legacy-box">
            <summary class="btn btn-sm">قدیمی‌ها بدون حساب (${faNumber(legacyLocalRows.length)})</summary>
            <div class="stack gap-xs mt-1">
              <p class="tiny muted">این ردیف‌های قدیمی حساب ورود ندارند و در فهرست همکاران چت نمی‌آیند. می‌توانید برایشان حساب بسازید یا حذف کنید.</p>
              ${legacyLocalRows.map(renderLegacyRow).join('')}
            </div>
          </details>
        ` : ''}
        <button type="button" class="btn btn-primary btn-lg-eq member-add-btn" id="usr-add-btn">➕ همکار جدید</button>
      </div>
    `;

    container.querySelector('#tm-search-in')?.addEventListener('input', (ev) => {
      searchTerm = ev.target.value || '';
      render();
      const el = container.querySelector('#tm-search-in');
      if (el) { el.focus(); el.setSelectionRange(searchTerm.length, searchTerm.length); }
    });

    container.querySelector('#srv-close-invite-once')?.addEventListener('click', () => {
      oneTimeInvite = null;
      render();
    });

    container.querySelector('#srv-copy-invite-once')?.addEventListener('click', async () => {
      const ok = await copyTextSafe(container.querySelector('#srv-invite-url-box')?.value || '');
      showToast(ok ? 'لینک ورود کپی شد ✔' : 'لینک را از کادر بالا کپی کنید.', ok ? 'ok' : 'warn');
    });

    container.querySelector('#usr-add-btn')?.addEventListener('click', () => {
      openNewColleagueWizard({
        ctx,
        serverUsers,
        onCreated: async () => {
          await loadData();
          render();
        },
      });
    });

    const runServerUserAction = async (id, act) => {
      try {
        const res = await adminFetch(ctx.store, `/admin/users/${encodeURIComponent(id)}/${act}`, {
          method: 'POST',
          body: '{}',
        });
        confirmDeleteId = '';
        if (res.invite) {
          const targetUser = serverUsers.find((x) => x.id === id);
          oneTimeInvite = { ...res.invite, email: targetUser?.email || '' };
          showToast('لینک جدید آماده کپی است ✔', 'ok');
        } else {
          showToast('تغییرات ذخیره شد ✔', 'ok');
        }
        if (act === 'delete' || act === 'disable' || act === 'block') {
          const targetUser = serverUsers.find((x) => x.id === id);
          if (targetUser?.name) removeDirectoryCachePerson(targetUser.name);
        }
        await loadData();
        render();
        return { ok: true, res };
      } catch (err) {
        showToast(err?.message || 'اجرای عملیات انجام نشد.', 'bad');
        return { ok: false, error: err };
      }
    };

    container.querySelectorAll('[data-srv-edit-access]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rowKey = btn.dataset.tmKey || '';
        const row = allRows.find((r) => r.key === rowKey);
        if (!row || row.isSelf) return;
        const target = row.serverUser || row.localUser;
        if (!target) return;
        const opts = {
          serverUser: row.serverUser || undefined,
          onSaved: async () => {
            await loadData();
            render();
          },
          onServerAction: runServerUserAction,
        };
        if (typeof openAccessEditor === 'function') {
          openAccessEditor(target, opts);
          return;
        }
        import('./tools.js')
          .then((m) => m.openMemberAccessEditor(ctx, target, opts))
          .catch(() => showToast('باز کردن صفحه دسترسی انجام نشد.', 'bad'));
      });
    });

    container.querySelectorAll('[data-tm-create-acct]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const locId = btn.dataset.tmCreateAcct;
        const lu = localUsers.find((u) => u.id === locId);
        if (!lu) return;
        openNewColleagueWizard({
          ctx,
          serverUsers,
          prefillMember: lu,
          onCreated: async () => {
            await loadData();
            render();
          },
        });
      });
    });

    container.querySelectorAll('[data-tm-toggle-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const locId = btn.dataset.tmToggleLoc;
        ctx.store.update((s) => {
          const u = (s.users || []).find((x) => x.id === locId);
          if (u) u.active = u.active === false;
        }, 'تغییر وضعیت همکار');
        render();
        showToast('وضعیت همکار تغییر کرد ✔', 'ok');
      });
    });

    container.querySelectorAll('[data-tm-del-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const locId = btn.dataset.tmDelLoc;
        confirmDeleteId = '';
        ctx.store.update((s) => {
          s.users = (s.users || []).filter((x) => x.id !== locId);
        }, 'حذف همکار');
        render();
        showToast('همکار حذف شد.', 'ok');
      });
    });

    container.querySelectorAll('[data-srv-ask-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteId = btn.dataset.srvAskDel || '';
        render();
      });
    });
    container.querySelectorAll('[data-srv-cancel-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteId = '';
        render();
      });
    });
    container.querySelectorAll('[data-srv-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runServerUserAction(btn.dataset.id, btn.dataset.srvAct);
      });
    });
  };

  render();
}

/**
 * رندر گزارش فعالیت‌ها (فقط برای مدیر کل داخل آکاردئون جمع‌شده در پایین صفحه)
 */
export async function mountServerAuditSection({ container, ctx }) {
  if (!container) return;
  const sessUser = sessionStore.getUser();
  if (!sessionStore.isAuthenticated() || !sessUser || sessUser.role !== 'admin' || sessUser.sid) {
    container.innerHTML = '';
    return;
  }

  let page = 1;
  let eventFilter = '';
  let data = { items: [], total: 0, page: 1, pages: 1 };
  let loadError = '';

  const load = async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (eventFilter) params.set('event', eventFilter);
      data = await adminFetch(ctx.store, `/admin/audit?${params.toString()}`);
      loadError = '';
    } catch (err) {
      loadError = err?.message || 'خطا در دریافت گزارش فعالیت‌ها.';
    }
  };

  await load();

  const render = () => {
    const items = Array.isArray(data.items) ? data.items : [];
    const total = Number(data.total || 0);
    const pages = Math.max(1, Number(data.pages || 1));

    container.innerHTML = `
      <hr class="divider" />
      <div class="stack gap-xs">
        <div class="order-card-top">
          <strong>گزارش امنیتی (${faNumber(total)} رویداد)</strong>
          <div class="toolbar gap-xs">
            <select class="select" id="srv-audit-filter" aria-label="فیلتر رویداد">
              <option value="">همه رویدادها</option>
              ${Object.entries(AUDIT_EVENT_LABELS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${eventFilter === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
            <button type="button" class="btn btn-sm" id="srv-audit-refresh">↻</button>
          </div>
        </div>
        ${loadError ? `<div class="section-alert-bar is-danger"><span>${esc(loadError)}</span></div>` : ''}
        <div class="table-wrap scroll-y-md">
          <table class="data-table">
            <thead>
              <tr><th>زمان</th><th>رویداد</th><th>کاربر</th><th>توضیح</th></tr>
            </thead>
            <tbody>
              ${items.length
                ? items.map((it) => {
                    const dt = it.ts ? new Date(it.ts).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
                    const evLbl = AUDIT_EVENT_LABELS[it.event] || it.event || 'رویداد';
                    const tgt = [it.target, it.status, it.ip].filter(Boolean).join(' · ');
                    return `
                      <tr>
                        <td class="small muted">${esc(dt)}</td>
                        <td class="small"><strong>${esc(evLbl)}</strong></td>
                        <td class="small ltr">${esc(it.actor || '—')}</td>
                        <td class="small muted">${esc(tgt || '—')}</td>
                      </tr>`;
                  }).join('')
                : '<tr><td colspan="4" class="small muted">رویدادی ثبت نشده است.</td></tr>'}
            </tbody>
          </table>
        </div>
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm" id="srv-audit-prev" ${page <= 1 ? 'disabled' : ''}>قبلی ›</button>
          <span class="small muted">صفحه ${faNumber(page)} از ${faNumber(pages)}</span>
          <button type="button" class="btn btn-sm" id="srv-audit-next" ${page >= pages ? 'disabled' : ''}>‹ بعدی</button>
        </div>
      </div>
    `;

    container.querySelector('#srv-audit-filter')?.addEventListener('change', async (e) => {
      eventFilter = e.target.value || '';
      page = 1;
      await load();
      render();
    });
    container.querySelector('#srv-audit-refresh')?.addEventListener('click', async () => {
      await load();
      render();
    });
    container.querySelector('#srv-audit-prev')?.addEventListener('click', async () => {
      if (page <= 1) return;
      page -= 1;
      await load();
      render();
    });
    container.querySelector('#srv-audit-next')?.addEventListener('click', async () => {
      if (page >= pages) return;
      page += 1;
      await load();
      render();
    });
  };

  render();
}
