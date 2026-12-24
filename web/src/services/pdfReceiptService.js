/**
 * سرویس استخراج کد رهگیری ۲۴ رقمی از فایل PDF / CSV / TXT رسید پستی + چاپ لیبل فارسی
 *
 * - خواندن رسید انبوه با PDFX و رسید تکی/متنی با pdf.js
 * - تمیزسازی نام گیرنده و تشخیص وضعیت خوانش («مطمئن» / «مشکوک»)
 * - پشتیبانی از چاپ تمیز برچسب و رسید پستی فارسی با @media print
 */

import { esc, cleanText } from '../core/security.js';
import { toLatinDigits, faNumber, formatCodeFa, toJalaliISO } from '../core/jalali.js';
import { parsePostalReceiptText } from './importExport.js';
import { PDFX } from './pdfxReceiptReader.js';
import {
  RECEIPT_NAME_STOP_WORDS,
  RECEIPT_ROW_STATUS,
  normalizeReceiptText,
  cleanReceiptName,
  classifyReceiptRow,
} from './receiptQuality.js';
import { openDialog } from '../ui/feedback.js';
import { deriveOrderLines, formatOrderLineLabel, formatOrderColorSizeSummary } from '../core/orderLines.js';

export {
  RECEIPT_NAME_STOP_WORDS,
  RECEIPT_ROW_STATUS,
  normalizeReceiptText,
  cleanReceiptName,
  classifyReceiptRow,
};

/**
 * استخراج فهرست بارکدها و گیرندگان از فایل رسید پستی (.pdf / .csv / .txt)
 * @param {File} file
 * @returns {Promise<{ entries: Array<object>, rawText: string, unknown?: number, lost?: number }>}
 */
const MAX_RECEIPT_FILE_BYTES = 15 * 1024 * 1024; // 15MB

async function loadPdfjs() {
  const pdfjs = await import('../../vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
  return pdfjs;
}

/** pdf-lib برای رمزگشایی عمومی فونت‌ها (اختیاری؛ اگر بالا نیامد، روش قبلی کار می‌کند) */
let pdfLibLoadPromise = null;

async function loadPdfLib() {
  if (globalThis.PDFLib) return true;
  if (pdfLibLoadPromise) return pdfLibLoadPromise;
  pdfLibLoadPromise = (async () => {
    try {
      const targetUrl = new URL('../../vendor/pdflib/pdf-lib.min.js', import.meta.url);
      if (typeof window !== 'undefined' && targetUrl.origin !== window.location.origin) {
        return false;
      }
      await new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = targetUrl.href;
        sc.onload = resolve;
        sc.onerror = reject;
        document.head.appendChild(sc);
      });
      return Boolean(globalThis.PDFLib);
    } catch {
      pdfLibLoadPromise = null;
      return false;
    }
  })();
  return pdfLibLoadPromise;
}

/** اگر بارکدها تصویر بودند: خواندن با BarcodeDetector مرورگر (اگر وجود داشته باشد) */
async function scanImageBarcodes(pdfjs, buffer) {
  if (typeof BarcodeDetector === 'undefined') return [];
  const out = [];
  let doc = null;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)), isEvalSupported: false }).promise;
    const det = new BarcodeDetector({ formats: ['code_128', 'itf', 'code_39'] });
    const seen = new Set();
    for (let i = 1; i <= Math.min(doc.numPages, 40); i += 1) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 2.5 });
      const c = document.createElement('canvas');
      c.width = vp.width;
      c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      for (const b of await det.detect(c)) {
        const v = String(b.rawValue || '').replace(/\D/g, '');
        if (v.length === 24 && !seen.has(v)) {
          seen.add(v);
          out.push(v);
        }
      }
    }
  } catch {
    /* بدون نتیجه */
  } finally {
    try { await doc?.destroy?.(); } catch { /* نادیده */ }
  }
  return out;
}

/** خواندن درست متن PDF با pdf.js (فونت‌های فارسی، ترتیب راست‌به‌چپ، ردیف‌ها) */
export async function extractTextWithPdfJs(buffer) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  }).promise;
  const lines = [];
  const maxPages = Math.min(doc.numPages, 60);
  for (let n = 1; n <= maxPages; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const rows = [];
    for (const it of content.items) {
      const raw = String(it.str || '');
      if (!raw || !it.transform) continue;
      const y = it.transform[5];
      const x = it.transform[4];
      let row = rows.find((r) => Math.abs(r.y - y) <= 3);
      if (!row) {
        row = { y, parts: [] };
        rows.push(row);
      }
      row.parts.push({
        x,
        w: Number(it.width) || 0,
        size: Math.abs(Number(it.height) || Number(it.transform[0]) || 10),
        // اشکال ارائه‌ی عربی (ﺘ ﺴ ﯿ) به حروف معمولی تبدیل می‌شوند
        str: raw.normalize('NFKC'),
      });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      // فارسی راست‌به‌چپ است؛ ارقام و لاتین داخل متن چپ‌به‌راست‌اند
      r.parts.sort((a, b) => b.x - a.x);
      const isLtr = (t) => /^[0-9\u06F0-\u06F9\u0660-\u0669A-Za-z.:/\-]+$/.test(t.trim());
      const tokens = [];
      let run = [];
      const flush = () => {
        if (run.length) {
          tokens.push(run.reverse().map((q) => q.str.trim()).join(''));
          run = [];
        }
      };
      let prev = null;
      for (const part of r.parts) {
        const gap = prev ? prev.x - (part.x + part.w) : 0;
        const wide = prev && gap > prev.size * 0.35;
        if (isLtr(part.str)) {
          if (wide) {
            flush();
            tokens.push(' ');
          }
          run.push(part);
        } else {
          flush();
          const t = part.str;
          if (t.trim() === '') {
            tokens.push(' ');
          } else {
            if (wide) tokens.push(' ');
            tokens.push(t);
          }
        }
        prev = part;
      }
      flush();
      const line = tokens.join('').replace(/\s+/g, ' ').trim();
      if (line) lines.push(line);
    }
  }
  try { await (doc.destroy ? doc.destroy() : null); } catch { /* مهم نیست */ }
  return toLatinDigits(lines.join('\n'));
}

/** رسید تکی پست (چاپ‌شده از سایت post.ir): نام، شهر و بارکد را از متن خطی درمی‌آورد */
export function parseSingleReceiptText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bi = lines.findIndex((l) => /(^|\D)\d{24}(\D|$)/.test(toLatinDigits(l)));
  if (bi < 0) return null;
  const barcode = toLatinDigits(lines[bi]).match(/\d{24}/)[0];
  const gi = lines.findIndex((l, i) => i > bi && /گرم/.test(l));
  if (gi < 1) return { barcode, name: '', city: '' };
  const name = lines[gi - 1].replace(/\s*(پیشتاز|سفارشی|ویژه).*$/, '').trim();
  let city = '';
  for (let i = gi + 1; i < Math.min(gi + 4, lines.length); i += 1) {
    const m = lines[i].match(/^(.+?)\s*مشتری/);
    if (m) {
      city = m[1].trim();
      break;
    }
  }
  return { barcode, name, city };
}

/** خواندن رسید پستی با PDFX (رسید انبوه) و pdf.js (رسید تکی و متنی)؛ خروجی: خط‌های «نام | شهر | بارکد» */
/** عکس کوچک یک ردیف رسید (برای بررسی چشمی موارد مشکوک)؛ در صورت خطا رشته‌ی خالی */
async function renderRowSnap(doc, info) {
  try {
    const page = await doc.getPage(info.page);
    const viewport = page.getViewport({ scale: 2 });
    const [, y, , h] = info.box;
    const pw = page.view[2] - page.view[0];
    // تبدیل دستی مختصات PDF (مبدأ پایین-چپ) به پیکسل: viewport.transform = [a,b,c,d,e,f]
    const t = viewport.transform;
    const toVp = (px, py) => [t[0] * px + t[2] * py + t[4], t[1] * px + t[3] * py + t[5]];
    const [vx1, vy1] = toVp(Number.isFinite(info.x0) ? info.x0 : 14, y - 20);
    const [vx2, vy2] = toVp(Math.min(pw - 6, info.box[0] + info.box[2] + 6), y + h + 3);
    const left = Math.min(vx1, vx2);
    const top = Math.min(vy1, vy2);
    const width = Math.max(40, Math.ceil(Math.abs(vx2 - vx1)));
    const height = Math.max(20, Math.ceil(Math.abs(vy2 - vy1)));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx2d = canvas.getContext('2d');
    ctx2d.fillStyle = '#fff';
    ctx2d.fillRect(0, 0, width, height);
    await page.render({ canvasContext: ctx2d, viewport, transform: [1, 0, 0, 1, -left, -top] }).promise;
    return canvas.toDataURL('image/jpeg', 0.55);
  } catch (err) {
    console.warn('snap', err?.message || err);
    return '';
  }
}

async function readPostReceiptPdf(buffer) {
  const lines = [];
  let unknown = 0;
  let lost = 0;
  let r = null;
  let keepDocForSnap = false;
  try {
    const pdfjs = await loadPdfjs();
    await loadPdfLib();
    r = await PDFX.read(pdfjs, new Uint8Array(buffer.slice(0)));
    unknown = r.unk.length;
    lost = r.lost.length;
    if (r.rows.some((x) => x.barcode && x.name)) {
      const extras = {};
      for (const x of r.rows) {
        if (!x.barcode) continue;
        lines.push(`${x.name || x.phone || ''} | ${x.city} | ${x.barcode}`);
        if (x.cust || x.phone || x.postageRaw) {
          extras[x.barcode] = {
            cust: x.cust || '',
            phone: x.phone || '',
            ...(x.postageRaw
              ? {
                  postageRaw: x.postageRaw,
                  postageUnit: x.postageUnit || '',
                  postageCost:
                    x.postageUnit === 'rial'
                      ? String(Math.round(Number(x.postageRaw) / 10))
                      : x.postageUnit === 'toman'
                        ? String(Number(x.postageRaw))
                        : '',
                }
              : {}),
          };
        }
      }
      const boxes = new Map(r.rows.filter((x) => x.barcode && x.box).map((x) => [x.barcode, { page: x.page, box: x.box, x0: x.nameX0 }]));
      const snapCache = new Map();
      const docRef = r.doc;
      let disposed = false;
      const dispose = async () => {
        if (disposed) return;
        disposed = true;
        try { await docRef?.destroy?.(); } catch { /* نادیده */ }
      };
      const snap = async (barcode) => {
        const info = boxes.get(barcode);
        if (!info || !docRef || disposed) return '';
        if (!snapCache.has(barcode)) snapCache.set(barcode, renderRowSnap(docRef, info));
        return snapCache.get(barcode);
      };
      if (boxes.size && docRef) keepDocForSnap = true;
      return { rawText: lines.join('\n'), unknown, lost, snap, extras, dispose };
    }
  } catch {
    // اگر خواندن با PDFX نشد، خواندن متنی pdf.js امتحان می‌شود
  } finally {
    if (!keepDocForSnap) {
      try { await r?.doc?.destroy?.(); } catch { /* نادیده */ }
    }
  }
  try {
    const text = await extractTextWithPdfJs(buffer);
    const one = parseSingleReceiptText(text);
    if (one && one.name) {
      return { rawText: `${one.name} | ${one.city} | ${one.barcode}`, unknown: 0, lost: 0 };
    }
    if (text) {
      return { rawText: text, unknown: 0, lost: 0 };
    }
  } catch {
    // خطای خواندن pdf.js
  }
  try {
    const codes = await scanImageBarcodes(await loadPdfjs(), buffer);
    if (codes.length) return { rawText: codes.map((c) => ` |  | ${c}`).join('\n'), unknown: 0, lost: 0, imageOnly: true };
  } catch {
    /* ادامه */
  }
  return null;
}

export async function extractReceiptFromFile(file) {
  if (!file) throw new Error('فایلی انتخاب نشده است.');
  if (Number(file.size) > MAX_RECEIPT_FILE_BYTES) {
    throw new Error('حجم فایل رسید نباید بیشتر از ۱۵ مگابایت باشد.');
  }
  const lower = String(file.name || '').toLowerCase();
  if (!lower.endsWith('.pdf')) {
    const rawText = await file.text();
    return { entries: parsePostalReceiptText(rawText), rawText };
  }

  const buffer = await file.arrayBuffer();
  const post = await readPostReceiptPdf(buffer);
  if (post) {
    return {
      entries: parsePostalReceiptText(post.rawText),
      rawText: post.rawText,
      unknown: post.unknown,
      lost: post.lost,
      snap: post.snap || null,
      dispose: post.dispose || null,
      extras: post.extras || {},
      imageOnly: Boolean(post.imageOnly),
    };
  }
  return { entries: [], rawText: '', unknown: 0, lost: 0 };
}

/**
 * پنجره ویرایش و چاپ برچسب پستی فارسی برای سفارش‌های انتخاب‌شده
 */
export function openPostalPrintModal(orders = []) {
  let senderName = 'فروشگاه امپراطور چرم';
  let senderPhone = '021-00000000';
  let senderAddress = 'تهران — دفتر مرکزی ارسال امپراطور چرم';

  const rawOrders = orders.length ? orders : [];
  const list = [];
  for (const o of rawOrders) {
    if (!o) continue;
    const lines = deriveOrderLines(o);
    const parcels = Array.isArray(o.parcels) ? o.parcels.filter((p) => p && p.barcode) : [];
    if (!parcels.length) {
      const itemsText = lines.length > 1
        ? lines.map((l) => formatOrderLineLabel(l, o)).join('، ')
        : `${o.product || lines[0]?.name || 'محصول'} (${formatOrderColorSizeSummary(o)})`;
      list.push({
        o,
        barcode: o.parcel?.barcode || o.barcode || '',
        date: o.parcel?.date || o.date || toJalaliISO(),
        parcelTag: '',
        itemsText,
      });
    } else {
      const lineById = new Map(lines.map((l) => [String(l.lineId), l]));
      parcels.forEach((prc, idx) => {
        const matched = (Array.isArray(prc.lineIds) ? prc.lineIds : [])
          .map((lid) => lineById.get(String(lid)))
          .filter(Boolean);
        const itemsText = matched.length
          ? matched.map((l) => formatOrderLineLabel(l, o)).join('، ')
          : lines.length > 1
            ? lines.map((l) => formatOrderLineLabel(l, o)).join('، ')
            : `${o.product || 'محصول'} (${formatOrderColorSizeSummary(o)})`;
        list.push({
          o,
          barcode: prc.barcode || '',
          date: prc.date || o.date || toJalaliISO(),
          parcelTag: parcels.length > 1 ? ` · بسته ${faNumber(idx + 1)} از ${faNumber(parcels.length)}` : '',
          itemsText,
        });
      });
    }
  }

  const renderPreview = (bodyEl) => {
    bodyEl.innerHTML = `
      <div class="stack">
        <div class="no-print form-grid">
          <label class="field">
            <span>نام فرستنده</span>
            <input type="text" id="pr-sender" value="${esc(senderName)}" />
          </label>
          <label class="field">
            <span>تلفن فرستنده</span>
            <input type="text" id="pr-phone" class="mono" value="${esc(senderPhone)}" />
          </label>
          <label class="field full">
            <span>آدرس فرستنده</span>
            <input type="text" id="pr-addr" value="${esc(senderAddress)}" />
          </label>
        </div>

        <div class="toolbar justify-between no-print">
          <span class="muted small">تعداد برچسب آماده چاپ: ${faNumber(list.length)} عدد</span>
          <button type="button" class="btn btn-primary" id="pr-print-now">🖨️ چاپ برچسب‌های پستی</button>
        </div>

        <div class="print-sheet" id="print-sheet">
          ${
            list.length
              ? list
                  .map(
                    ({ o, barcode, date, parcelTag, itemsText }) => `
              <article class="postal-label-card">
                <div class="postal-label-head">
                  <strong class="postal-brand-title"><img src="./assets/emperor-logo-192.png" alt="لوگوی امپراطور چرم" class="postal-brand-logo" width="22" height="22" decoding="async" /> ${esc(senderName)}</strong>
                  <span class="small">سفارش #${formatCodeFa(o.code)}${esc(parcelTag)} · ${esc(date)}</span>
                </div>
                <div class="postal-label-sec">
                  <div class="small muted">فرستنده: ${esc(senderName)} (${esc(senderPhone)}) — ${esc(senderAddress)}</div>
                </div>
                <div class="postal-label-sec">
                  <div><strong>گیرنده: ${esc(o.customerName)}</strong></div>
                  <div>موبایل: <span class="mono">${esc(o.phone || '—')}</span> · شهر: <strong>${esc(o.city || '—')}</strong></div>
                  <div>نشانی: ${esc(o.address || 'نشانی ثبت نشده')}</div>
                </div>
                <div class="postal-label-foot">
                  <span>محتوای بسته: ${esc(itemsText)}</span>
                  ${barcode ? `<span class="mono">کد پست: ${esc(barcode)}</span>` : ''}
                </div>
              </article>`
                  )
                  .join('')
              : '<p class="muted">هیچ سفارشی برای چاپ انتخاب نشده است.</p>'
          }
        </div>
      </div>
    `;

    const syncSender = () => {
      senderName = cleanText(bodyEl.querySelector('#pr-sender')?.value, 80) || 'امپراطور چرم';
      senderPhone = cleanText(bodyEl.querySelector('#pr-phone')?.value, 30);
      senderAddress = cleanText(bodyEl.querySelector('#pr-addr')?.value, 180);
    };

    bodyEl.querySelector('#pr-sender')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-phone')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-addr')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-print-now')?.addEventListener('click', () => {
      syncSender();
      window.print();
    });
  };

  openDialog({
    title: '🖨️ چاپ برچسب و رسید پستی فارسی',
    html: '',
    onMount: (bodyEl) => renderPreview(bodyEl),
  });
}
