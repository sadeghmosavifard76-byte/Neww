/**
 * اتصال به آمادست (Amadast) — فقط سمت سرور.
 * - توکن فقط از متغیر محیطی AMADAST_TOKEN خوانده می‌شود و هرگز ثبت/ارسال به کلاینت نمی‌شود.
 * - آدرس پایه ثابت است؛ هیچ آدرس دیگری از ورودی کاربر پذیرفته نمی‌شود.
 * - مبلغ به ریال و وزن به گرم ارسال می‌شود (طبق مستندات آمادست).
 */

export const AMADAST_BASE_URL = 'https://shop-integration.amadast.com';
const REQUEST_TIMEOUT_MS = 15_000;

// پیش‌فرض: پوشاک + کارتن سایز ۳
export const DEFAULT_PRODUCT_TYPE = 1;
export const DEFAULT_PACKAGE_TYPE = 3;

const faToEn = (s) => String(s ?? '')
  .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

export function normalizeMobile(raw) {
  let d = faToEn(raw).replace(/\D+/g, '');
  if (d.startsWith('0098')) d = d.slice(4);
  else if (d.startsWith('98') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('9')) d = `0${d}`;
  return /^09\d{9}$/.test(d) ? d : '';
}

export function normalizePostalCode(raw) {
  const d = faToEn(raw).replace(/\D+/g, '');
  return d.length === 10 ? d : '';
}

function normCityName(s) {
  return String(s ?? '')
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** شناسهٔ شهر آمادست را از روی نام شهر پیدا می‌کند؛ اگر نامشخص یا چندمعنایی باشد null. */
export function matchCityId(cityName, cities) {
  const want = normCityName(cityName);
  if (!want || !Array.isArray(cities)) return null;
  const hits = cities.filter((c) => c && normCityName(c.title) === want && c.parent);
  if (hits.length === 1) return Number(hits[0].id);
  return null;
}

const TOMAN_TO_RIAL = 10;

/**
 * ساخت بدنهٔ POST /v1/orders از روی سفارش.
 * خروجی: { ok:true, payload } یا { ok:false, errors:[...] } با پیام فارسی.
 */
export function buildAmadastOrderPayload(order, cfg) {
  const errors = [];
  const o = order || {};
  const customer = o.customer && typeof o.customer === 'object' ? o.customer : {};
  const name = String(o.customerName || o.name || customer.name || '').trim();
  const mobile = normalizeMobile(o.customerPhone || o.phone || customer.phone);
  const address = String(o.address || customer.address || '').trim();
  const postal = normalizePostalCode(o.postal_code || o.postalCode || o.postal || customer.postal);
  const cityName = String(o.city || customer.city || '').trim();
  const cityId = Number.isInteger(o.amadastCityId) ? o.amadastCityId : matchCityId(cityName, cfg?.cities);
  const externalId = Number(String(faToEn(o.code ?? o.oc ?? o.orderCode ?? o.id ?? '')).replace(/\D+/g, ''));
  const gross = Math.round(Number(o.amount) || 0);

  if (!name) errors.push('نام گیرنده ثبت نشده است.');
  if (!mobile) errors.push('شمارهٔ موبایل گیرنده معتبر نیست.');
  if (!address || address.length < 8) errors.push('آدرس گیرنده کامل نیست.');
  if (!postal) errors.push('کد پستی ۱۰ رقمی گیرنده ثبت نشده است.');
  if (!cityId) errors.push('شهر گیرنده با شهرهای آمادست تطبیق نکرد؛ شهر را اصلاح یا انتخاب کنید.');
  if (!Number.isInteger(externalId) || externalId <= 0) errors.push('شمارهٔ عددی سفارش پیدا نشد.');
  if (!cfg?.storeId) errors.push('شناسهٔ فروشگاه آمادست تنظیم نشده است.');
  if (!cfg?.senderName || !cfg?.senderMobile) errors.push('نام یا موبایل فرستنده تنظیم نشده است.');
  const valueRial = gross * TOMAN_TO_RIAL;
  if (valueRial < 10_000) errors.push('ارزش مرسوله از حداقل آمادست کمتر است.');
  const weight = Math.max(10, Math.round(Number(o.weightGram ?? cfg?.defaultWeightGram ?? 1000)));

  if (errors.length) return { ok: false, errors };

  const title = String(o.product || o.title || 'محصول چرمی').trim().slice(0, 120);
  return {
    ok: true,
    payload: {
      store_id: Number(cfg.storeId),
      external_order_id: externalId,
      recipient_name: name.slice(0, 100),
      sender_name: String(cfg.senderName).slice(0, 100),
      recipient_mobile: mobile,
      sender_mobile: normalizeMobile(cfg.senderMobile),
      recipient_city_id: cityId,
      recipient_address: address.slice(0, 400),
      weight,
      value: valueRial,
      product_type: Number(cfg.productType || DEFAULT_PRODUCT_TYPE),
      package_type: Number(cfg.packageType || DEFAULT_PACKAGE_TYPE),
      recipient_postal_code: postal,
      products: [{
        external_product_id: externalId,
        price: valueRial,
        quantity: 1,
        weight,
        title,
      }],
      description: String(o.note || '').slice(0, 300) || undefined,
    },
  };
}

export function createAmadastClient({ token, fetchImpl = globalThis.fetch, baseUrl = AMADAST_BASE_URL } = {}) {
  const tok = String(token || '').trim();
  async function call(method, path, { query, body } = {}) {
    if (!tok) return { ok: false, status: 0, error: 'توکن آمادست روی سرور تنظیم نشده است.' };
    const url = new URL(path, baseUrl);
    if (url.origin !== new URL(baseUrl).origin) return { ok: false, status: 0, error: 'آدرس نامعتبر.' };
    for (const [k, v] of Object.entries(query || {})) {
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, String(x)));
      else if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
          authorization: `Bearer ${tok}`,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
        redirect: 'error',
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok || (data && data.success === false)) {
        const msg = (data && (data.message || data.error)) || `خطای آمادست (${res.status})`;
        return { ok: false, status: res.status, error: String(msg).slice(0, 300), data };
      }
      return { ok: true, status: res.status, data };
    } catch (e) {
      return { ok: false, status: 0, error: e?.name === 'AbortError' ? 'پاسخ آمادست دیر رسید.' : 'اتصال به آمادست برقرار نشد.' };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    configured: Boolean(tok),
    listProvinces: () => call('GET', '/v1/cities'),
    listCities: (provinceId) => call('GET', '/v1/cities', { query: { province_id: provinceId } }),
    listStores: () => call('GET', '/v1/stores', { query: { per_page: 50 } }),
    createOrder: (payload) => call('POST', '/v1/orders', { body: payload }),
    searchByPhones: (phones, page = 1) => call('GET', '/v1/orders/search', { query: { phone_number: phones, page, per_page: 100 } }),
  };
}

/**
 * از پاسخ جستجو، رکورد مربوط به یک سفارش را پیدا می‌کند (تطبیق دقیق با external_order_id).
 */
export function pickTrackingForOrder(rows, externalOrderId) {
  const id = Number(externalOrderId);
  const hit = (Array.isArray(rows) ? rows : []).find((r) => Number(r?.external_order_id) === id);
  if (!hit) return null;
  const courierCode = String(hit.courier_tracking_code || '').trim();
  return {
    amadastTrackingCode: String(hit.amadast_tracking_code || '').trim(),
    courierTrackingCode: courierCode,
    courierTitle: String(hit.courier_title || '').trim(),
    hasCourierCode: /^[0-9A-Za-z-]{6,40}$/.test(courierCode),
  };
}
