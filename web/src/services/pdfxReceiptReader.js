/* خواندن «رسید مرسولات انبوه» پست؛ از نسخهٔ قدیمی اپ (تشخیص حرف از روی شکل فونت + رمزگشایی بارکد CODE128) */
const PDFX_IMPL = (() => {
  function ttfGlyphSig(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength),
      T = {},
      n = dv.getUint16(4);
    for (let i = 0; i < n; i++) {
      const o = 12 + i * 16;
      T[String.fromCharCode(data[o], data[o + 1], data[o + 2], data[o + 3])] = {
        o: dv.getUint32(o + 8),
        l: dv.getUint32(o + 12),
      };
    }
    if (!T.glyf || !T.loca || !T.cmap || !T.head) return null;
    const lf = dv.getInt16(T.head.o + 50),
      loca = (i) => (lf ? dv.getUint32(T.loca.o + i * 4) : dv.getUint16(T.loca.o + i * 2) * 2);
    const cm = new Map(),
      co = T.cmap.o,
      nt = dv.getUint16(co + 2);
    for (let t = 0; t < nt; t++) {
      const so = co + dv.getUint32(co + 4 + t * 8 + 4),
        fmt = dv.getUint16(so);
      if (fmt === 4) {
        const sc = dv.getUint16(so + 6) / 2,
          e = so + 14,
          s = e + sc * 2 + 2,
          d = s + sc * 2,
          r = d + sc * 2;
        for (let k = 0; k < sc; k++) {
          const a = dv.getUint16(s + k * 2),
            b = dv.getUint16(e + k * 2),
            dl = dv.getInt16(d + k * 2),
            ro = dv.getUint16(r + k * 2);
          for (let c = a; c <= b && c !== 0xffff; c++) {
            let g;
            if (!ro) g = (c + dl) & 0xffff;
            else {
              const p = r + k * 2 + ro + (c - a) * 2;
              g = dv.getUint16(p);
              if (g) g = (g + dl) & 0xffff;
            }
            if (!cm.has(c)) cm.set(c, g);
          }
        }
      } else if (fmt === 12) {
        const ng = dv.getUint32(so + 12);
        for (let k = 0; k < ng; k++) {
          const b = so + 16 + k * 12,
            a = dv.getUint32(b),
            z = dv.getUint32(b + 4),
            g = dv.getUint32(b + 8);
          for (let c = a; c <= z; c++) if (!cm.has(c)) cm.set(c, g + c - a);
        }
      }
    }
    const memo = {};
    const h = (s) => {
      let x = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) {
        x ^= s.charCodeAt(i);
        x = Math.imul(x, 16777619) >>> 0;
      }
      return x.toString(36);
    };
    function gs(g, depth) {
      if (g in memo) return memo[g];
      if (depth > 6) return 'x';
      const a = loca(g),
        b = loca(g + 1);
      if (b <= a) return (memo[g] = 'E');
      const o = T.glyf.o + a,
        nc = dv.getInt16(o);
      let s;
      if (nc >= 0) {
        const ins = dv.getUint16(o + 10 + nc * 2); // بدون دستورالعمل‌ها
        let str = 'S' + nc;
        for (let i = 0; i < 10 + nc * 2; i++) str += ',' + data[o + i];
        const st = o + 12 + nc * 2 + ins;
        for (let i = st; i < o + (b - a); i++) str += ',' + data[i];
        s = h(str);
      } else {
        let p = o + 10,
          str = 'C';
        for (;;) {
          const fl = dv.getUint16(p),
            gi = dv.getUint16(p + 2);
          p += 4;
          const al = fl & 1 ? 4 : 2;
          str += '|' + (fl & ~0x100) + ':' + gs(gi, depth + 1) + ':';
          for (let i = 0; i < al; i++) str += data[p + i] + ',';
          p += al;
          const tl = fl & 8 ? 2 : fl & 0x40 ? 4 : fl & 0x80 ? 8 : 0;
          for (let i = 0; i < tl; i++) str += data[p + i] + ',';
          p += tl;
          if (!(fl & 0x20)) break;
        }
        s = h(str);
      }
      return (memo[g] = s);
    }
    return (fc) => {
      const g = cm.get(fc);
      return g === undefined ? null : gs(g, 0);
    };
  }

  const BASE = {
      'ل': 'tpp71f 10pd5hy eton1l 1edf2qh 8uwono c0vxxa jtbhmh 1a67zsl 186xn2h',
      'ا': 'tunmo7 1bh0u61 y1iv6u rwnxi1',
      'ی': '107aikn 1j1rxr4 1bluynn 12zjdw3 1bmaqef 1ikp8zt d8zkfn',
      'ر': 'akjnhe 5ye1ti d7ezqg 1ripq2q',
      'غ': '9bqed9 ftl9wa 1r7pu8d 1wr5gqx',
      'ب': 'k1bjdp c9jrjb fjfu7r avr308 evj7i5 1m91bd3 etbmfr',
      'م': 'tiyyh9 1dwgon1 1nbtafo ryuf7n 13jr3lc vtgjbd 19k4cwk 1tcytz3 jlrh7x 1l20f4t',
      'ه': '17syvia 17p4tr9 1hq7qzy 1odf51j 1rwphut',
      'ت': '1mlu3ub zuyl75 3hw8qt 1g81bqw 1cirxg3 w7yyqt 7ykewo',
      'س': 'duudgs 110qwxh gwegfa s7zzkb 1fo718s pukd11 nmgxzf',
      'ن': '1s47x67 1qh60jm 1nyzwqe 92zhv nbgeb3 3i4l7m 1rt9dg6 13d8xn7 1l07uzn',
      'ز': '4wicm1 q0pk34 1u7tfi1 1lwbt3',
      'د': '19e1i5y 8xxwxb 1d4b57a 1f5ssp8 19kn2r3',
      'ق': 'ifmgbz 181luu1 956trr deh6z4 1x0q8qz 9rkdyx 18iu11z',
      'ط': 'r15vy4 6zade2 eqpdnh qhygrg',
      'ح': '1pdjhf6 1p4v9l1 pv4xqz 1h5fghx 195xokx',
      'پ': '1ih1on9 rhm83h 1qq2a6a 1t4imal 1ao88g6',
      'ش': '1femhez 4nywj0 15mkqjs c6ky4g 1rjvgq3 1koe7ud bo0tnk',
      'ظ': 'vlgy7d g6ng35 gd6581 1et0yh5',
      'و': '1j3j3g 1xni2l phsjdp',
      'ص': '56d8zz 2h6iwe 1bx21vz',
      'ک': '1dv54gv 11o1dve 1nj7dun z5gtqd',
      'گ': 'pv7iql pzq2j5 1h5dfv 1m64pzl',
      'ف': '1vwkcj6 e6lhu6 g07fp1 1a4p775 1c3vovi 1ws7zap',
      'آ': '14rbd94',
      'خ': '151h9zm qrk9hq gi3b51 9qtr8y rh9vd2',
      'ع': '727lfb gb65gv 1sfyct4 msj5ci ltyui7 10bm2ia',
      'ض': 'hh3zsr usebur stasv7',
      'لا': 'mlsmcm 3wnf7z jlbewz h12q6z se5q9y 1j3ke1b',
      'ج': '1d3vt3m w3wf4d 1d1fqp8 duso0z 7kjn1 1dse2x6',
      'ث': 'vje177 urfbg3',
      'چ': '1fuffcx 1cnogbq',
      'ذ': '2s1yom nu3kqx',
      'ء': '1fytfmy 14cx9c5 djes8',
      '(': '1nanktj 3nek07',
      ')': 'd3da9n eh9rl6',
      'ژ': 'c24r8k',
      'ئ': '1q9tsc2',
    },
    SIG = {};
  for (const k in BASE) BASE[k].split(' ').forEach((s) => (SIG[s] = k));
  const KEY = 'hc_glyph';
  let LRN = {};
  try {
    LRN = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch (e) {}
  function learn(sig, ch) {
    if (ch) LRN[sig] = ch;
    else delete LRN[sig];
    try {
      localStorage.setItem(KEY, JSON.stringify(LRN));
    } catch (e) {}
  }
  const cv = (s) =>
    [...s].map((c) => {
      const o = c.codePointAt(0);
      return o < 127 ? o - 32 : o - 100;
    });
  function chk(v) {
    if (v.length < 4 || v[0] !== 105 || v[v.length - 1] !== 106) return null;
    const d = v.slice(1, -2);
    if (d.some((x) => x < 0 || x > 99)) return null;
    let s = 105;
    d.forEach((x, i) => (s += (i + 1) * x));
    return {
      code: d.map((x) => String(x).padStart(2, '0')).join(''),
      ok: s % 103 === v[v.length - 2],
    };
  }
  function bar(parts, known) {
    const v0 = parts.join('');
    if (v0.includes("''")) {
      const r = bar0(
        parts.map((p) => p.replace(/''/g, "'")),
        known,
      );
      if (r && r.ok) return r;
    }
    return bar0(parts, known);
  }
  function bar0(parts, known) {
    // parts: رشته‌ها به ترتیب x؛ فاصله‌های حذف‌شده بازسازی می‌شود
    if (parts.length === 1) return chk(cv(parts[0]));
    const a = parts[0],
      b = parts.slice(1).join('');
    let best = null;
    for (let k = 0; k <= 10; k++) {
      const r = chk(cv(a + ' '.repeat(k) + b));
      if (r && r.ok) {
        if (known.has(r.code)) return Object.assign(r, { fixed: k });
        best = best || Object.assign(r, { fixed: k });
      }
    }
    return best || chk(cv(parts.join(' ')));
  }
  const TITLE = /^(?:آقای|اقای|آقایی|اقایی|خانم|آقا|اقا)\s+/;
  async function read(lib, data) {
    const doc = await lib.getDocument({ data, fontExtraProperties: true, isEvalSupported: false })
      .promise;
    const raw = [],
      unk = new Map();
    let PUA = false;
    let cols = null; // ستون‌های جدول؛ صفحه‌های بعدی سرستون ندارند و همان را به ارث می‌برند
    let date = '';
    const digits = new Set(),
      dpos = new Map();
    for (let pn = 1; pn <= doc.numPages; pn++) {
      const pg = await doc.getPage(pn),
        tc = await pg.getTextContent();
      await pg.getOperatorList();
      const F = {};
      const font = (n) => {
        if (!(n in F)) {
          let fo = null;
          try {
            fo = pg.commonObjs.get(n);
          } catch (e) {}
          F[n] = fo;
          if (fo && fo.data && !fo._sig) {
            try {
              fo._sig = ttfGlyphSig(fo.data);
              const m = fo.toUnicode && fo.toUnicode._map;
              fo._rev = new Map();
              fo._pua = false;
              if (Array.isArray(m))
                m.forEach((u, i) => {
                  if (u && !fo._rev.has(u)) fo._rev.set(u, i);
                  if (u && /[\uE000-\uF8FF]/.test(u)) fo._pua = true;
                });
            } catch (e) {}
          }
        }
        return F[n];
      };
      const it = tc.items
        .filter((i) => i.str)
        .map((i) => {
          const fo = font(i.fontName);
          return {
            s: i.str,
            x: i.transform[4],
            y: i.transform[5],
            w: i.width,
            h: Math.abs(i.transform[3]) || 8,
            fo,
            fn: (fo && fo.name) || '',
          };
        });
      if (!date) {
        const L = {};
        it.forEach((i) => {
          const k = Math.round(i.y);
          (L[k] = L[k] || new Map()).set(i.x.toFixed(1) + i.s, i);
        });
        for (const k in L) {
          const m = [...L[k].values()]
            .sort((a, b) => a.x - b.x)
            .map((i) => i.s)
            .join('')
            .match(/14\d\d\/\d\d\/\d\d/);
          if (m) {
            date = m[0];
            break;
          }
        }
      }
      if (!PUA && it.some((i) => /Nazanin/i.test(i.fn) && /[\uE000-\uF8FF]/.test(i.s))) PUA = true;
      it.forEach((i) => {
        if (/^\d{24}$/.test(i.s)) {
          digits.add(i.s);
          if (!dpos.has(i.s)) dpos.set(i.s, { page: pn, x: i.x, y: i.y });
        }
      });
      const dec = (i, row) => {
        let o = '';
        for (const c of [...i.s].reverse()) {
          const u = c.codePointAt(0);
          if (c === ' ') {
            o += ' ';
            continue;
          }
          if (PUA && !(u >= 0xe000 && u <= 0xf8ff)) {
            o += c;
            continue;
          }
          let sg = null;
          if (i.fo && i.fo._sig) {
            const cid = i.fo._rev.has(c) ? i.fo._rev.get(c) : u,
              fc = i.fo.toFontChar && i.fo.toFontChar[cid];
            if (fc !== undefined) sg = i.fo._sig(fc);
          }
          const m = sg && (LRN[sg] ?? SIG[sg]);
          if (m !== undefined && m !== null) {
            o += m;
            continue;
          }
          if ((u >= 0xe000 && u <= 0xf8ff) || /[A-Za-z]/.test(c) || u >= 0x7f) {
            const k = sg || 'c' + u;
            if (row >= 0) {
              if (!unk.has(k)) unk.set(k, { sig: k, page: pn, box: [i.x, i.y, i.w, i.h], row });
              unk.get(k).n = (unk.get(k).n || 0) + 1;
            }
            o += '\uFFFD';
          } else o += c;
        }
        return o;
      };
      // جدولی که ستون «فرستنده» و «گیرنده» دارد: فقط ستون گیرنده نام مشتری است
      {
        const hs = it.filter((i) => /Nazanin/i.test(i.fn) && i.s.trim() && i.s.length <= 8);
        const hd = hs.map((i) => ({ i, t: dec(i, -1) }));
        const a = hd.find((h) => h.t === 'فرستنده');
        const b = hd.find((h) => h.t === 'گیرنده' && a && Math.abs(h.i.y - a.i.y) < 2);
        if (a && b) cols = { split: (a.i.x + b.i.x) / 2 };
      }
      const bi = it.filter((i) => /CODE128/i.test(i.fn) && i.s.trim());
      const ys = [];
      bi.forEach((i) => {
        if (!ys.some((y) => Math.abs(y - i.y) < 1.5)) ys.push(i.y);
      });
      for (const y of ys) {
        const ps = bi.filter((i) => Math.abs(i.y - y) < 1.5).sort((a, b) => a.x - b.x);
        const bx = ps[0].x;
        const fa = it
          .filter(
            (i) =>
              /Nazanin/i.test(i.fn) &&
              i.s.trim() &&
              i.x > 455 &&
              i.x + i.w < bx - 2 &&
              i.y - y > 2 &&
              i.y - y < 14,
          )
          .sort((a, b) => b.x - a.x);
        raw.push({ ps: ps.map((p) => p.s.trim()), fa, page: pn, y, bx, dec, cols });
      }
    }
    const rows = [];
    for (const r of raw) {
      const d = bar(r.ps, digits),
        row = rows.length;
      const city = [],
        name = [];
      r.fa.forEach((i) => {
        if (r.cols && i.x >= r.cols.split) return; // ستون فرستنده نادیده گرفته می‌شود
        (i.x + i.w > 530 ? name : city).push(i);
      });
      const ct = city
          .map((i) => r.dec(i, row))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
        nm = name
          .map((i) => r.dec(i, row))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(TITLE, '');
      const o = {
        name: nm,
        city: ct,
        barcode: d ? d.code : '',
        page: r.page,
        box: [455, r.y - 4, r.bx + 90 - 455, 22],
        nameX0: Math.max(14, Math.min(455, ...[...city, ...name].map((i) => i.x)) - 6),
        flags: [],
      };
      if (!d) o.flags.push('بارکد خوانده نشد');
      else {
        if (!d.ok) o.flags.push('چک‌سام نادرست');
        if (d.code.length !== 24) o.flags.push('بارکد ' + d.code.length + ' رقمی');
        if (!digits.has(d.code)) o.flags.push('در فهرست چاپی نیست');
      }
      if (/\uFFFD/.test(nm + ct)) o.flags.push('حرف ناشناخته');
      rows.push(o);
    }
    const seen = new Set(),
      out = [],
      dups = [];
    rows.forEach((r) => {
      if (r.barcode && seen.has(r.barcode)) {
        dups.push({ barcode: r.barcode, name: r.name, city: r.city, page: r.page });
        return;
      }
      if (r.barcode) seen.add(r.barcode);
      r.date = date;
      out.push(r);
    });
    const lost = [...digits].filter((x) => !seen.has(x));
    return {
      doc,
      rows: out,
      unk: [...unk.values()],
      date,
      lost,
      digits: [...digits],
      dpos: Object.fromEntries(dpos),
      dups,
    };
  }
  function prep(fo) {
    if (fo && fo.data && !fo._sig) {
      try {
        fo._sig = ttfGlyphSig(fo.data);
        const m = fo.toUnicode && fo.toUnicode._map;
        fo._rev = new Map();
        if (Array.isArray(m))
          m.forEach((u, i) => {
            if (u && !fo._rev.has(u)) fo._rev.set(u, i);
          });
      } catch (e) {}
    }
    return fo;
  }
  function fix(fo, s) {
    if (!/[-]/.test(s)) return /[ﭐ-﷿ﹰ-﻿]/.test(s) ? s.normalize('NFKC') : s;
    prep(fo);
    let o = '';
    for (const c of [...s].reverse()) {
      const u = c.codePointAt(0);
      if (c === ' ') {
        o += ' ';
        continue;
      }
      let sg = null;
      if (fo && fo._sig && fo._rev) {
        const cid = fo._rev.has(c) ? fo._rev.get(c) : u,
          fc = fo.toFontChar && fo.toFontChar[cid];
        if (fc !== undefined) sg = fo._sig(fc);
      }
      const m = sg && (LRN[sg] ?? SIG[sg]);
      if (m !== undefined && m !== null) {
        o += m;
        continue;
      }
      o += u >= 0xe000 && u <= 0xf8ff ? '�' : c;
    }
    return o;
  }
  const dump = () => JSON.stringify(LRN),
    load = (t) => {
      const o = JSON.parse(t);
      if (o && typeof o === 'object') {
        Object.assign(LRN, o);
        try {
          localStorage.setItem(KEY, JSON.stringify(LRN));
        } catch (e) {}
      }
      return Object.keys(LRN).length;
    };
  return { read, learn, fix, dump, load };
})();

export const PDFX = PDFX_IMPL;
