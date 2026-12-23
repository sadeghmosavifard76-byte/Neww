/**
 * تولیدکننده خالص جاوااسکریپت QR Code (بدون کتابخانه خارجی و کاملاً سازگار با CSP سخت‌گیرانه)
 * استاندارد ISO/IEC 18004 — حالت بایت (UTF-8)، تصحیح خطای L، نسخه‌های ۱ تا ۹ (تا ۲۳۰ بایت)
 */

import { esc } from '../core/security.js';
import { faNumber, formatCodeFa, displayJalali } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { deriveOrderLines, formatOrderLineLabel, formatOrderColorSizeSummary } from '../core/orderLines.js';
import { resolveOrderCarrierId, getTrackingHref, getCarrierById } from '../core/carriers.js';

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    for (let j = 0; j < ecLen - 1; j += 1) res[j] = res[j + 1];
    res[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// جدول ظرفیت‌های نسخه ۱ تا ۹ در سطح تصحیح خطای L
const VERSION_SPEC = [
  null,
  { ver: 1, size: 21, total: 26, data: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { ver: 2, size: 25, total: 44, data: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { ver: 3, size: 29, total: 70, data: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { ver: 4, size: 33, total: 100, data: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { ver: 5, size: 37, total: 134, data: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { ver: 6, size: 41, total: 172, data: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  { ver: 7, size: 45, total: 196, data: 156, ecPerBlock: 20, blocks: 2, align: [6, 22, 38] },
  { ver: 8, size: 49, total: 242, data: 194, ecPerBlock: 24, blocks: 2, align: [6, 24, 42] },
  { ver: 9, size: 53, total: 292, data: 232, ecPerBlock: 30, blocks: 2, align: [6, 26, 46] },
];

// کدهای ۱۸ بیتی نسخه برای نسخه‌های ۷ تا ۹ (BCH(18,6))
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
};

function encodeUtf8Bytes(text) {
  if (typeof TextEncoder === 'function') {
    return Array.from(new TextEncoder().encode(String(text || '')));
  }
  const s = unescape(encodeURIComponent(String(text || '')));
  const out = [];
  for (let i = 0; i < s.length; i += 1) out.push(s.charCodeAt(i));
  return out;
}

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSION_SPEC.length; v += 1) {
    // 4 bit mode + 8 bit len = 12 bits -> نیاز به 2 بایت سربار
    if (byteLen <= VERSION_SPEC[v].data - 2) return VERSION_SPEC[v];
  }
  return VERSION_SPEC[VERSION_SPEC.length - 1];
}

function buildCodewords(bytes, spec) {
  const maxBytes = spec.data - 2;
  const payload = bytes.slice(0, maxBytes);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(payload.length, 8); // Char count (V1-V9)
  for (const b of payload) pushBits(b, 8);

  const totalDataBits = spec.data * 8;
  const term = Math.min(4, totalDataBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    dataCw.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCw.length < spec.data) {
    dataCw.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // تقسیم به بلوک‌ها و محاسبه کدهای تصحیح خطای Reed-Solomon
  const blockSize = Math.floor(spec.data / spec.blocks);
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = dataCw.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const finalCw = [];
  for (let i = 0; i < blockSize; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) finalCw.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) finalCw.push(ecBlocks[b][i]);
  }
  return finalCw;
}

function makeBaseMatrix(spec) {
  const n = spec.size;
  const mod = Array.from({ length: n }, () => new Uint8Array(n));
  const isFn = Array.from({ length: n }, () => new Uint8Array(n));

  const setFn = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    mod[r][c] = dark ? 1 : 0;
    isFn[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const border = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const center = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFn(r, c, inOuter && (border || center));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // خطوط زمان‌بندی (Timing Patterns)
  for (let i = 8; i < n - 8; i += 1) {
    if (!isFn[6][i]) setFn(6, i, i % 2 === 0);
    if (!isFn[i][6]) setFn(i, 6, i % 2 === 0);
  }

  // الگوهای هم‌ترازی (Alignment Patterns)
  for (const rCenter of spec.align) {
    for (const cCenter of spec.align) {
      if (isFn[rCenter][cCenter]) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFn(rCenter + dy, cCenter + dx, dist !== 1);
        }
      }
    }
  }

  // رزرو ناحیه فرمت (Format Info)
  for (let i = 0; i <= 8; i += 1) {
    if (!isFn[8][i]) setFn(8, i, false);
    if (!isFn[i][8]) setFn(i, 8, false);
  }
  for (let i = n - 8; i < n; i += 1) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  // ماژول ثابت تیره
  setFn(4 * spec.ver + 9, 8, true);

  // اطلاعات نسخه (V7..V9)
  if (spec.ver >= 7 && VERSION_INFO_BITS[spec.ver]) {
    const bits = VERSION_INFO_BITS[spec.ver];
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { mod, isFn };
}

function computeFormatBits(mask) {
  // EC Level L = 01
  const data = (0b01 << 3) | (mask & 7);
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function applyFormatBits(mod, mask) {
  const n = mod.length;
  const bits = computeFormatBits(mask);
  for (let i = 0; i <= 5; i += 1) mod[8][i] = (bits >> (14 - i)) & 1;
  mod[8][7] = (bits >> 8) & 1;
  mod[8][8] = (bits >> 7) & 1;
  mod[7][8] = (bits >> 6) & 1;
  for (let i = 9; i < 15; i += 1) mod[14 - i][8] = (bits >> (14 - i)) & 1;

  for (let i = 0; i < 8; i += 1) mod[8][n - 1 - i] = (bits >> i) & 1;
  for (let i = 8; i < 15; i += 1) mod[n - 15 + i][8] = (bits >> i) & 1;
}

function maskCond(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scorePenalty(mod) {
  const n = mod.length;
  let penalty = 0;
  for (let r = 0; r < n; r += 1) {
    let runColor = mod[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (mod[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mod[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = mod[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (mod[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mod[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const sum = mod[r][c] + mod[r][c + 1] + mod[r + 1][c] + mod[r + 1][c + 1];
      if (sum === 0 || sum === 4) penalty += 3;
    }
  }
  return penalty;
}

/**
 * تولید ماتریس ۲ بعدی (0/1) کد QR برای رشته ورودی
 * @param {string} text
 * @returns {{ version: number, size: number, modules: number[][] }}
 */
export function generateQrMatrix(text) {
  const bytes = encodeUtf8Bytes(text || 'EMPEROR-LEATHER');
  const spec = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  const { mod: base, isFn } = makeBaseMatrix(spec);
  const n = spec.size;

  // جایگذاری بیت‌های داده به صورت زیگزاگ از راست به چپ
  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert += 1) {
      const r = upward ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFn[r][c]) continue;
        let bit = 0;
        if (bitIdx < codewords.length * 8) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        base[r][c] = bit;
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMod = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row) => Uint8Array.from(row));
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!isFn[r][c] && maskCond(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    applyFormatBits(candidate, mask);
    const sc = scorePenalty(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestMod = candidate;
    }
  }

  return {
    version: spec.ver,
    size: n,
    mask: bestMask,
    modules: bestMod.map((row) => Array.from(row)),
  };
}

/**
 * تبدیل ماتریس QR به رشته SVG امن و سبک (بدون هیچ inline style)
 */
export function renderQrSvg(text, { size = 180, quietZone = 4, label = '' } = {}) {
  const { size: n, modules } = generateQrMatrix(text);
  const total = n + quietZone * 2;
  const cmds = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r][c]) {
        cmds.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`);
      }
    }
  }
  const safeLabel = esc(label || `کد QR برای ${String(text || '').slice(0, 60)}`);
  return `<svg class="qr-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${Number(size) || 180}" height="${Number(size) || 180}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path fill="#111111" d="${cmds.join('')}"/></svg>`;
}

/**
 * ساخت لینک یا شناسه مناسب برای QR سفارش (لینک رهگیری شرکت ارسال یا کد سفارش)
 */
export function getOrderQrPayload(order, customCarriers = null) {
  const bc = String(order?.parcel?.barcode || order?.barcode || '').trim();
  if (bc) {
    const cId = resolveOrderCarrierId(order);
    const href = getTrackingHref(cId, bc, customCarriers);
    return href || bc;
  }
  const code = order?.oc || order?.code || order?.id || '0';
  return `EMP-ORD-${code}`;
}

/**
 * دیالوگ نمایش و چاپ برچسب QR سفارش (قابل چاپ روی لیبل یا A5)
 */
export function openPrintableQrLabelDialog(order, customCarriers = null, parcel = null) {
  if (!order) return;
  const oc = order.oc || order.code || '—';
  const bc = String(parcel?.barcode || order.parcel?.barcode || order.barcode || '').trim();
  const cId = parcel?.carrierId || resolveOrderCarrierId(order);
  const carrierObj = getCarrierById(cId, customCarriers);
  const qrPayload = getOrderQrPayload(parcel ? { ...order, barcode: bc, carrierId: cId, parcel } : order, customCarriers);
  const svgMarkup = renderQrSvg(qrPayload, { size: 176, label: `برچسب QR سفارش ${oc}` });
  const lines = deriveOrderLines(order);
  const prcIds = Array.isArray(parcel?.lineIds) ? parcel.lineIds.map(String) : [];
  const pkgLines = prcIds.length
    ? lines.filter((l) => prcIds.includes(String(l.lineId)))
    : lines;
  const pkgItemsLabel = pkgLines.length > 1
    ? pkgLines.map((l) => formatOrderLineLabel(l, order)).join('، ')
    : pkgLines.length === 1
      ? (parcel
          ? formatOrderLineLabel(pkgLines[0], order)
          : `${pkgLines[0].name || order.product || '—'} (${formatOrderColorSizeSummary(order)})`)
      : `${order.product || '—'} (${order.color || '—'} / ${order.size || '—'})`;

  openDialog({
    title: `🖨️ برچسب QR سفارش #${formatCodeFa(oc)}${parcel && Array.isArray(order.parcels) && order.parcels.length > 1 ? ` · بسته` : ''}`,
    html: `
      <div class="stack">
        <div class="panel pad-sm stack" id="qr-label-card">
          <div class="toolbar justify-between">
            <strong>امپراطور چرم · سفارش #${formatCodeFa(oc)}</strong>
            <span class="pill pill-info">${displayJalali(parcel?.date || order.date)}</span>
          </div>
          <div class="qr-box">
            ${svgMarkup}
          </div>
          <div class="order-meta">
            <span><strong>گیرنده:</strong> ${esc(order.customerName || '—')}</span>
            <span><strong>موبایل:</strong> <span class="ltr mono">${esc(order.displayPhone || order.phone || '—')}</span></span>
            <span><strong>شهر:</strong> ${esc(order.city || '—')}</span>
            <span><strong>کدپستی:</strong> <span class="ltr mono">${esc(order.postal_code || '—')}</span></span>
            <span><strong>محتوای بسته:</strong> ${esc(pkgItemsLabel)}</span>
            ${bc ? `<span><strong>کد رهگیری (${esc(carrierObj.shortLabel || carrierObj.label)}):</strong> <span class="ltr mono">${esc(bc)}</span></span>` : ''}
          </div>
          <div class="small muted"><strong>آدرس:</strong> ${esc(order.address || 'ثبت نشده')}</div>
          <div class="small muted ltr mono">${esc(qrPayload)}</div>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn btn-primary btn-sm" id="qr-print-btn">🖨️ چاپ برچسب</button>
        </div>
      </div>
    `,
    onMount(body) {
      body.querySelector('#qr-print-btn')?.addEventListener('click', () => {
        const win = window.open('', '_blank', 'width=460,height=640');
        if (!win) {
          showToast('پنجره چاپ توسط مرورگر مسدود شد؛ لطفاً مجوز Pop-up را فعال کنید.', 'warn');
          return;
        }
        const doc = win.document;
        doc.documentElement.lang = 'fa';
        doc.documentElement.dir = 'rtl';
        doc.head.textContent = '';
        doc.body.textContent = '';

        const metaCharset = doc.createElement('meta');
        metaCharset.setAttribute('charset', 'UTF-8');
        const metaCsp = doc.createElement('meta');
        metaCsp.httpEquiv = 'Content-Security-Policy';
        metaCsp.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";
        const titleEl = doc.createElement('title');
        titleEl.textContent = `برچسب سفارش #${String(oc)}`;
        const styleEl = doc.createElement('style');
        styleEl.textContent =
          'body{font-family:Tahoma,sans-serif;direction:rtl;margin:16px;color:#111}' +
          '.lbl{border:2px solid #222;border-radius:10px;padding:14px;max-width:360px;margin:0 auto}' +
          '.head{display:flex;justify-content:space-between;align-items:center;border-bottom:1px dashed #999;padding-bottom:8px;margin-bottom:10px;font-weight:bold}' +
          '.qr{text-align:center;margin:10px 0}.row{font-size:13px;margin:4px 0;line-height:1.6}' +
          '.mono{font-family:monospace;direction:ltr;display:inline-block}@media print{body{margin:0}}';
        doc.head.append(metaCharset, metaCsp, titleEl, styleEl);

        const lbl = doc.createElement('div');
        lbl.className = 'lbl';

        const head = doc.createElement('div');
        head.className = 'head';
        const brandSpan = doc.createElement('span');
        brandSpan.textContent = 'امپراطور چرم';
        const ordSpan = doc.createElement('span');
        ordSpan.textContent = `سفارش #${formatCodeFa(oc)}`;
        head.append(brandSpan, ordSpan);
        lbl.appendChild(head);

        const qrWrap = doc.createElement('div');
        qrWrap.className = 'qr';
        const svgDoc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
        if (svgDoc.documentElement && svgDoc.documentElement.tagName.toLowerCase() === 'svg') {
          qrWrap.appendChild(doc.importNode(svgDoc.documentElement, true));
        }
        lbl.appendChild(qrWrap);

        const addRow = (label, value, isMono = false) => {
          const row = doc.createElement('div');
          row.className = 'row';
          const st = doc.createElement('strong');
          st.textContent = `${label}: `;
          row.appendChild(st);
          if (isMono) {
            const sp = doc.createElement('span');
            sp.className = 'mono';
            sp.textContent = String(value || '—');
            row.appendChild(sp);
          } else {
            row.appendChild(doc.createTextNode(String(value || '—')));
          }
          lbl.appendChild(row);
        };

        addRow('گیرنده', order.customerName || '—');
        addRow('موبایل', order.displayPhone || order.phone || '—', true);
        addRow('شهر / کدپستی', `${order.city || '—'} · ${order.postal_code || '—'}`);
        addRow('آدرس', order.address || '—');
        addRow('محصول', pkgItemsLabel);
        if (bc) addRow(`کد رهگیری (${carrierObj.shortLabel || carrierObj.label})`, bc, true);

        doc.body.appendChild(lbl);
        win.focus();
        setTimeout(() => {
          try {
            win.print();
          } catch {
            // ignore
          }
        }, 250);
      });
    },
  });
}
