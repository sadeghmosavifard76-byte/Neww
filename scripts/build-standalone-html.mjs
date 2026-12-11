/**
 * سازنده نسخه تک‌فایلی کامل (Standalone HTML) سامانه «امپراطور چرم»
 * تمام CSSها و ماژول‌های JS داخل web/ را بدون نیاز به وب‌سرور و با پشتیبانی کامل از اجرای مستقیم (file://)
 * در یک فایل مستقل emperor-leather-standalone.html بسته‌بندی می‌کند.
 *
 * اجرا: node scripts/build-standalone-html.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const WEB_DIR = path.join(ROOT, 'web');
const SRC_DIR = path.join(WEB_DIR, 'src');
const OUT_FILE = path.join(ROOT, 'emperor-leather-standalone.html');

function walkJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'vendor') out.push(...walkJs(full)); }
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out.sort();
}

function toModuleId(absPath) {
  return './' + path.relative(WEB_DIR, absPath).split(path.sep).join('/');
}

function resolveDep(fromAbs, spec) {
  const target = path.resolve(path.dirname(fromAbs), spec);
  return toModuleId(target);
}

function transformModule(absPath, code) {
  const exportedNames = new Set();

  // 1) Transform named imports (single-line or multi-line)
  let out = code.replace(
    /^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_match, bindings, spec) => {
      const depId = resolveDep(absPath, spec);
      const destructured = bindings
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const asMatch = item.match(/^(\w+)\s+as\s+(\w+)$/);
          return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : item;
        })
        .join(', ');
      return `const { ${destructured} } = __require(${JSON.stringify(depId)});`;
    }
  );

  // 2) Transform named exports: export [async] function Name
  out = out.replace(
    /^export\s+(async\s+)?function\s+(\w+)/gm,
    (_m, asyncKw, name) => {
      exportedNames.add(name);
      return `${asyncKw || ''}function ${name}`;
    }
  );

  // 3) Transform named exports: export class Name
  out = out.replace(/^export\s+class\s+(\w+)/gm, (_m, name) => {
    exportedNames.add(name);
    return `class ${name}`;
  });

  // 4) Transform named exports: export const|let|var Name
  out = out.replace(/^export\s+(const|let|var)\s+(\w+)/gm, (_m, kw, name) => {
    exportedNames.add(name);
    return `${kw} ${name}`;
  });

  // 0a) Dynamic imports -> bundled modules (vendor files are not bundled)
  out = out.replace(/import\(\s*(['"])(\.[^'"]+)\1\s*\)/g, (_m, _q, spec) => {
    const target = path.resolve(path.dirname(absPath), spec);
    if (toModuleId(target) === './vendor/pdfjs/pdf.min.js') {
      return 'globalThis.__standalonePdfjs.loadLib()';
    }
    if (!fs.existsSync(target) || toModuleId(target).startsWith('./vendor/')) {
      return `Promise.reject(new Error('در نسخه تک‌فایل این بخش (خواندن PDF) در دسترس نیست'))`;
    }
    return `Promise.resolve().then(() => __require(${JSON.stringify(toModuleId(target))}))`;
  });
  out = out.replace(/new URL\(\s*'\.\.\/\.\.\/vendor\/pdfjs\/pdf\.worker\.min\.js'\s*,\s*import\.meta\.url\s*\)\.href/g, 'globalThis.__standalonePdfjs.workerUrl');
  // 0b) Web Workers cannot load from a single file: use the main-thread fallback
  out = out.replace("if (typeof Worker !== 'function') return null;", 'return null;');

  // 0) import.meta is not allowed in a classic script
  out = out.replace(/import\.meta\.url/g, 'document.baseURI');

  // 4b) Local export lists: export { a, b as c };  (no "from")
  out = out.replace(/^export\s*\{([^}]*)\}[ \t]*;?[ \t]*$/gm, (_m, bindings) => {
    const names = bindings.split(',').map((s) => s.trim()).filter(Boolean);
    const lines = names.map((item) => {
      const asMatch = item.match(/^(\w+)\s+as\s+(\w+)$/);
      return asMatch ? `__exports.${asMatch[2]} = ${asMatch[1]};` : (exportedNames.add(item), '');
    });
    return lines.join(' ');
  });

  // 5) Transform re-exports: export { a, b as c } from './dep.js';
  out = out.replace(
    /^export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_m, bindings, spec) => {
      const depId = resolveDep(absPath, spec);
      const assigns = bindings
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const asMatch = item.match(/^(\w+)\s+as\s+(\w+)$/);
          return asMatch
            ? `__exports.${asMatch[2]} = __re.${asMatch[1]};`
            : `__exports.${item} = __re.${item};`;
        })
        .join(' ');
      return `{ const __re = __require(${JSON.stringify(depId)}); ${assigns} }`;
    }
  );

  // Safety check: ensure no leftover raw ES import/export statements at line starts
  const leftover = out.match(/^(import|export)\s/m);
  if (leftover) {
    throw new Error(`Unsupported ES module syntax in ${toModuleId(absPath)}: ${leftover[0]}`);
  }

  const exportLines = Array.from(exportedNames)
    .map((n) => `__exports.${n} = ${n};`)
    .join('\n');

  return `${out}\n${exportLines}\n`;
}

// 1. Collect & bundle CSS
const cssFiles = ['tokens.css', 'base.css', 'layout.css', 'components.css'];
const bundledCss = cssFiles
  .map((f) => {
    const content = fs.readFileSync(path.join(WEB_DIR, 'styles', f), 'utf8');
    return `/* ===== ${f} ===== */\n${content}`;
  })
  .join('\n\n')
  .replace(/<\/style/gi, '<\\/style');

// 2. Collect & bundle all JS modules (src/ + config/)
const jsFiles = walkJs(WEB_DIR);
const moduleDefs = jsFiles.map((absPath) => {
  const id = toModuleId(absPath);
  const src = fs.readFileSync(absPath, 'utf8');
  const transformed = transformModule(absPath, src);
  return `__define(${JSON.stringify(id)}, function(__require, __exports) {\n${transformed}\n});`;
});

// pdf.js (gzip + base64) so PDF receipts can be read inside the single file
import zlib from 'node:zlib';
const gz64 = (f) => zlib.gzipSync(fs.readFileSync(path.join(WEB_DIR, 'vendor', 'pdfjs', f)), { level: 9 }).toString('base64');
const pdfjsPayload = `(function(){
  const LIB = '${gz64('pdf.min.js')}';
  const WORKER = '${gz64('pdf.worker.min.js')}';
  async function toUrl(b64) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  }
  let libPromise = null;
  const api = {
    workerUrl: '',
    loadLib() {
      if (!libPromise) {
        libPromise = Promise.all([toUrl(LIB), toUrl(WORKER)]).then(([lib, worker]) => {
          api.workerUrl = worker;
          return import(lib);
        });
      }
      return libPromise;
    },
  };
  globalThis.__standalonePdfjs = api;
})();
`;

const runtimeScript = pdfjsPayload + `(function() {
  'use strict';
  const __factories = Object.create(null);
  const __cache = Object.create(null);

  function __define(id, factory) {
    __factories[id] = factory;
  }

  function __require(id) {
    if (__cache[id]) return __cache[id];
    const factory = __factories[id];
    if (!factory) {
      throw new Error('Module not found in standalone bundle: ' + id);
    }
    const exportsObj = {};
    __cache[id] = exportsObj;
    factory(__require, exportsObj);
    return exportsObj;
  }

${moduleDefs.join('\n\n')}

  __require('./src/app.js');
})();`
  .replace(/<\/script/gi, '<\\/script');

// 2b. Prepare inline data URIs for brand logo, favicon & bundled Vazirmatn fonts so standalone works 100% offline
const ASSET_MIME = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
const inlineAssets = new Map();
function collectInlineAssets(dir, relPrefix) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectInlineAssets(full, `${relPrefix}${entry.name}/`);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const mime = ASSET_MIME[ext];
    if (!mime) continue;
    const b64 = fs.readFileSync(full).toString('base64');
    const dataUri = `data:${mime};base64,${b64}`;
    // "../" first, otherwise "./" would match inside it and leave a stray "."
    inlineAssets.set(`../${relPrefix}${entry.name}`, dataUri);
    inlineAssets.set(`./${relPrefix}${entry.name}`, dataUri);
  }
}
collectInlineAssets(path.join(WEB_DIR, 'assets'), 'assets/');

function replaceInlineAssets(text) {
  let res = text;
  for (const [relPath, dataUri] of inlineAssets.entries()) {
    res = res.split(relPath).join(dataUri);
  }
  return res;
}

const finalBundledCss = replaceInlineAssets(bundledCss);
const finalRuntimeScript = replaceInlineAssets(runtimeScript);

// 3. Build strict SHA-256 CSP hashes for the single bundled <style> and <script>
const styleHash = crypto.createHash('sha256').update(finalBundledCss, 'utf8').digest('base64');
const scriptHash = crypto.createHash('sha256').update(finalRuntimeScript, 'utf8').digest('base64');

// 4. Assemble standalone HTML from web/index.html
let html = replaceInlineAssets(fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8'));

html = html.replace(
  /<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/,
  `<meta
    http-equiv="Content-Security-Policy"
    content="default-src 'self'; script-src 'sha256-${scriptHash}' blob:; worker-src blob:; style-src 'sha256-${styleHash}'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self';"
  />`
);

html = html.replace(
  /\s*<link rel="stylesheet" href="\.\/styles\/tokens\.css(?:\?[^"]*)?" \/>\s*<link rel="stylesheet" href="\.\/styles\/base\.css(?:\?[^"]*)?" \/>\s*<link rel="stylesheet" href="\.\/styles\/layout\.css(?:\?[^"]*)?" \/>\s*<link rel="stylesheet" href="\.\/styles\/components\.css(?:\?[^"]*)?" \/>/,
  () => `\n  <style>${finalBundledCss}</style>`
);

html = html.replace(
  /<script type="module" src="\.\/src\/app\.js(?:\?[^"]*)?"><\/script>/,
  () => `<script>${finalRuntimeScript}</script>`
);

fs.writeFileSync(OUT_FILE, html, 'utf8');

const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Built ${path.basename(OUT_FILE)} (${sizeKb} KB, ${jsFiles.length} JS modules, ${cssFiles.length} CSS files, ${inlineAssets.size} inline assets)`);
