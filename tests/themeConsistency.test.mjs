/**
 * Theme consistency tests for:
 *  1. Register Order (.wf-v2-overlay.ro-page and all .ro-*)
 *  2. Product Picker Bottom Sheet (.pp-*)
 *  3. Smart Supervisor (.aisup-*)
 *
 * Verifies:
 *  - No hardcoded hex background/color literals outside variable-definition blocks and --brand color-mix leather mixes
 *  - No separate [data-theme="dark"] overrides for .ro-* or .pp-*
 *  - No duplicate .pp-backdrop block
 *  - All themeEngine presets (burgundy, navy, emerald, espresso, charcoal, plum, custom) in light & dark modes
 *    render with readable contrast and zero horizontal overflow at 360px
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

let chromium = null;
try { ({ chromium } = await import('playwright-core')); } catch { chromium = null; }

const CHROMIUM_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter(Boolean);

function findChromiumExecutable() {
  for (const p of CHROMIUM_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy`);
}

function extractCssSection(css, startMarker, endMarker) {
  const s = css.indexOf(startMarker);
  assert.ok(s >= 0, `Could not find start marker: ${startMarker}`);
  const e = css.indexOf(endMarker, s);
  assert.ok(e > s, `Could not find end marker: ${endMarker}`);
  return css.slice(s, e);
}

test('Static CSS audit: .ro-*, .pp-*, and .aisup-* use only theme tokens with no hardcoded hex colors or dark overrides', () => {
  const css = fs.readFileSync('web/styles/components.css', 'utf8');

  const aisupCss = extractCssSection(css, '.aisup-root {', '/* Order Form Smart Pickers');
  const roPpStart = css.indexOf('.wf-v2-overlay.ro-page {');
  assert.ok(roPpStart >= 0, 'Could not find .wf-v2-overlay.ro-page {');
  const roPpCss = css.slice(roPpStart);

  // Verify no duplicate .pp-backdrop definitions
  const ppBackdropMatches = css.match(/^\.pp-backdrop\s*\{/gm) || [];
  assert.equal(ppBackdropMatches.length, 1, `Expected exactly 1 .pp-backdrop block, found ${ppBackdropMatches.length}`);

  // Verify no separate [data-theme="dark"] overrides for .ro-* or .pp-*
  assert.equal(/\[data-theme="dark"\]\s+(?:\.wf-v2-overlay\.ro-page|\.ro-[a-z0-9_-]+|\.pp-[a-z0-9_-]+)/i.test(css), false,
    'Found forbidden [data-theme="dark"] override for .ro-* or .pp-*');

  // Verify .ro-page maps --ro-* variables to themeEngine tokens
  const requiredMappings = [
    '--ro-bg: var(--bg);',
    '--ro-card: var(--surface);',
    '--ro-card-2: var(--surface-tint);',
    '--ro-input: var(--surface-elevated);',
    '--ro-border: var(--border-strong);',
    '--ro-border-soft: var(--border);',
    '--ro-ink: var(--ink);',
    '--ro-muted: var(--ink-secondary);',
    '--ro-danger: var(--bad);',
  ];
  for (const mapping of requiredMappings) {
    assert.ok(roPpCss.includes(mapping), `Missing required token mapping: ${mapping}`);
  }
  assert.ok(roPpCss.includes('--ro-leather-1: color-mix(in srgb, var(--brand)'), 'Leather tone should derive from --brand via color-mix');
  assert.ok(roPpCss.includes('--ro-danger-bg: color-mix(in srgb, var(--bad)'), 'Danger background should derive from --bad via color-mix');

  // Verify forbidden cream/white literals are absent in all three sections
  for (const [label, chunk] of [['.aisup-*', aisupCss], ['.ro-* / .pp-*', roPpCss]]) {
    for (const forbidden of ['#fff', '#f8eee0', '#fffaf0', '#fffdf8', '#f7f4f0', 'rgba(248, 238, 224', 'rgba(248,238,224']) {
      assert.equal(chunk.toLowerCase().includes(forbidden), false, `Found forbidden literal "${forbidden}" in ${label}`);
    }

    // Parse declarations and assert no background:/color:/border: uses raw hex outside var-definition lines and color-mix(--brand, #000)
    const stripped = chunk.replace(/\/\*[\s\S]*?\*\//g, '');
    const lines = stripped.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || line.startsWith('--')) continue;
      if (/^(background|background-color|background-image|color|border|border-color|border-top|border-bottom|border-inline-start|border-inline-start-color|accent-color)\s*:/.test(line)) {
        // Strip safe color-mix(..., #000 ...) mixes (leather/brand shading & neutral shadow)
        const withoutBrandMix = line.replace(/color-mix\([^)]*#000[^)]*\)/gi, '');
        assert.equal(/#[0-9a-f]{3,8}\b/i.test(withoutBrandMix), false,
          `Hardcoded hex color in ${label} at "${line}"`);
      }
    }
  }
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed'
  : !executablePath
    ? 'Chromium binary not found'
    : false;

test(
  'Playwright E2E (360px): all themeEngine presets (light & dark) follow active tokens with readable contrast and zero overflow',
  { skip: pwSkipReason, timeout: 180000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-theme-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const adminCred = { email: 'theme.admin@example.test', pass: 'ThemeAdmin#2026!9' };

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'theme-test-secret-0123456789abcdef',
        ADMIN_EMAIL: adminCred.email,
        ADMIN_PASSWORD: adminCred.pass,
      },
      stdio: 'ignore',
    });

    let browser = null;
    const pageErrors = [];
    try {
      await waitForHealth(baseUrl);
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const context = await browser.newContext({
        viewport: { width: 360, height: 780 },
        hasTouch: true,
        isMobile: true,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));

      // Stub Smart Supervisor APIs so all tabs render realistic cards/inputs/selects without needing external AI keys
      await page.route('**/admin/supervisor/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/overview')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              running: false,
              unread: 1,
              counts: { bad: 2, warn: 3, info: 1 },
              lastRun: { at: Date.now() - 60000, status: 'ok', narrative: { summary: 'وضعیت کلی مطلوب است.', priorities: [{ findingId: 'f1', action: 'بررسی سفارش‌های معوق', why: '۲ سفارش بیش از ۳ روز مانده' }], observations: ['نرخ تحویل عالی است.'], questions: ['آیا ارسال پست امروز انجام می‌شود؟'] } },
              settings: { enabled: true, baleEnabled: false, llmEnabled: true, geminiBaseUrl: 'https://generativelanguage.googleapis.com', geminiModel: 'gemini-2.5-flash', aiDataLevel: 'full', dailyHour: 9, quickEveryMin: 60, notifyMinSeverity: 'warn', thresholds: {}, trustedManagers: [] },
            }),
          });
        }
        if (url.includes('/findings')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              findings: [
                { id: 'f1', severity: 'bad', status: 'open', area: 'orders', category: 'delay', count: 2, title: 'سفارش معوق', detail: 'دو سفارش ارسال نشده‌اند.', cause: 'تأخیر بسته‌بندی', suggestion: 'هماهنگی با انبار' },
                { id: 'f2', severity: 'warn', status: 'open', area: 'orders', category: 'receipt', count: 1, title: 'فیش نامشخص', detail: 'یک فیش نیاز به بررسی دارد.' },
              ],
            }),
          });
        }
        if (url.includes('/settings')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              settings: { enabled: true, baleEnabled: false, llmEnabled: true, geminiBaseUrl: 'https://generativelanguage.googleapis.com', geminiModel: 'gemini-2.5-flash', aiDataLevel: 'full', dailyHour: 9, quickEveryMin: 60, notifyMinSeverity: 'warn', thresholds: { pendingOrderDays: 3 }, trustedManagers: [] },
            }),
          });
        }
        if (url.includes('/secrets')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              geminiKey: { set: false, hint: '' },
              baleToken: { set: false, hint: '' },
              baleChatIds: '',
              baleListen: false,
              monitorKey: { set: false, createdAt: 0 },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, grants: [], items: [], unread: 0, runs: [], usage: { buttons: [], routes: [] } }) });
      });

      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate-email', { state: 'visible', timeout: 15000 });
      await page.fill('#gate-email', adminCred.email);
      await page.fill('#gate-pass', adminCred.pass);
      await page.click('#gate-btn');
      await page.waitForFunction(
        () => {
          const g = document.querySelector('#login-gate');
          return (!g || g.hidden || getComputedStyle(g).display === 'none') && Boolean(document.querySelector('#view-root > *'));
        },
        { timeout: 15000 }
      );

      // Seed 2 catalog items for Product Picker
      await page.evaluate(async () => {
        const [{ accRepo }, catMod] = await Promise.all([
          import('/src/core/accountingEngine.js'),
          import('/src/modules/productsCatalog.js'),
        ]);
        const p1 = catMod.upsertCatalogItem({
          key: 'th_1', name: 'کیف چرم کلاسیک', code: 'TH-1', category: 'کیف', supplier: 'تأمین الف',
          priceHistory: [{ price: 1800000, from: '1404/01/01' }],
        });
        const p2 = catMod.upsertCatalogItem({
          key: 'th_2', name: 'کمربند چرم', code: 'TH-2', category: 'کمربند', supplier: 'تأمین ب',
          priceHistory: [{ price: 650000, from: '1404/01/01' }],
        });
        const d = accRepo.getData();
        const cat = catMod.loadCatalog(d);
        const byId = new Map(cat.map((x) => [x.id, x]));
        if (byId.get(p1.id)) byId.get(p1.id).variants = [{ id: 'v1', label: 'مشکی', stock: 4, active: true }];
        if (byId.get(p2.id)) byId.get(p2.id).variants = [{ id: 'v2', label: 'عسلی', stock: 0, active: true }];
        catMod.persistAccData(d);
      });

      const combos = [];
      for (const preset of ['burgundy', 'navy', 'emerald', 'espresso', 'charcoal', 'plum', 'custom']) {
        for (const themeMode of ['light', 'dark']) {
          combos.push({ preset, themeMode, customColor: preset === 'custom' ? '#1e4d6b' : undefined });
        }
      }

      const measureContrastHelper = () => {
        const parseRgba = (str) => {
          const m = String(str || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
          if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
          const srgb = String(str || '').match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/i);
          if (srgb) return { r: Number(srgb[1]) * 255, g: Number(srgb[2]) * 255, b: Number(srgb[3]) * 255, a: srgb[4] === undefined ? 1 : Number(srgb[4]) };
          return null;
        };
        const lum = ({ r, g, b }) => {
          const ch = [r, g, b].map((v) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        };
        const contrast = (fg, bg) => {
          const l1 = lum(fg);
          const l2 = lum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const extractEffectiveBg = (el) => {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const cs = getComputedStyle(cur);
            const c = parseRgba(cs.backgroundColor);
            if (c && c.a >= 0.85) return c;
            const bi = cs.backgroundImage;
            if (bi && bi !== 'none') {
              const colors = [...bi.matchAll(/(?:rgba?\([^)]+\)|color\(srgb[^)]+\))/gi)].map((x) => parseRgba(x[0])).filter((x) => x && x.a >= 0.85);
              if (colors.length) return colors[colors.length - 1];
            }
            cur = cur.parentElement;
          }
          return { r: 255, g: 255, b: 255, a: 1 };
        };
        const checkEl = (sel, minRatio = 4.0) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          const fg = parseRgba(cs.color);
          const bg = extractEffectiveBg(el);
          if (!fg || !bg) return null;
          const ratio = contrast(fg, bg);
          return { sel, ratio: Number(ratio.toFixed(2)), fg: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`, ok: ratio >= minRatio };
        };
        const hexToRgb = (hex) => {
          const h = String(hex || '').replace('#', '');
          const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
          return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
        };
        const closeRgb = (a, b, tol = 8) => a && b && Math.abs(a.r - b.r) <= tol && Math.abs(a.g - b.g) <= tol && Math.abs(a.b - b.b) <= tol;
        return { parseRgba, extractEffectiveBg, checkEl, hexToRgb, closeRgb };
      };

      // Open Register Order via real button
      await page.click('[data-today-act="new-order"]');
      await page.waitForSelector('.ro-page', { state: 'visible', timeout: 10000 });

      for (const combo of combos) {
        const roRes = await page.evaluate(async ({ combo, helperSrc }) => {
          const helper = eval(`(${helperSrc})`)();
          const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
          applyThemeAppearance(combo);
          const rootStyle = getComputedStyle(document.documentElement);
          const expectedBg = helper.hexToRgb(rootStyle.getPropertyValue('--bg').trim());
          const roPage = document.querySelector('.ro-page');
          const waitSettled = async (el, expected) => {
            const t0 = performance.now();
            while (performance.now() - t0 < 600) {
              if (helper.closeRgb(helper.parseRgba(getComputedStyle(el).backgroundColor), expected, 10)) return;
              await new Promise((r) => setTimeout(r, 25));
            }
          };
          await waitSettled(roPage, expectedBg);
          const actualRoBg = helper.parseRgba(getComputedStyle(roPage).backgroundColor);
          const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
          const checks = [
            helper.checkEl('.ro-header-title', 4.5),
            helper.checkEl('.ro-status-pill', 4.0),
            helper.checkEl('.ro-cust-card', 4.0),
            helper.checkEl('.ro-sec-head', 4.5),
            helper.checkEl('.ro-add-prod-btn', 4.0),
            helper.checkEl('.ro-foot-submit', 4.5),
            helper.checkEl('.ro-cust-avatar', 3.0),
          ].filter(Boolean);
          return {
            combo,
            overflow,
            bgMatches: helper.closeRgb(actualRoBg, expectedBg, 10),
            actualRoBg,
            expectedBg,
            checks,
          };
        }, { combo, helperSrc: measureContrastHelper.toString() });

        assert.equal(roRes.overflow, false, `Horizontal overflow on Register Order for ${combo.preset}/${combo.themeMode}`);
        assert.equal(roRes.bgMatches, true, `Register Order bg mismatch for ${combo.preset}/${combo.themeMode}: got ${JSON.stringify(roRes.actualRoBg)} expected ${JSON.stringify(roRes.expectedBg)}`);
        for (const c of roRes.checks) {
          assert.equal(c.ok, true, `Low contrast on ${c.sel} for ${combo.preset}/${combo.themeMode}: ${c.ratio}:1 (${c.fg} on ${c.bg})`);
        }
      }

      // Open Product Picker Sheet and verify all 14 theme combos
      await page.click('#reg-pick-products');
      await page.waitForSelector('.pp-backdrop:not([hidden]) .pp-sheet', { state: 'visible', timeout: 10000 });

      for (const combo of combos) {
        const ppRes = await page.evaluate(async ({ combo, helperSrc }) => {
          const helper = eval(`(${helperSrc})`)();
          const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
          applyThemeAppearance(combo);
          const rootStyle = getComputedStyle(document.documentElement);
          const expectedSurface = helper.hexToRgb(rootStyle.getPropertyValue('--surface').trim());
          const sheet = document.querySelector('.pp-sheet');
          const t0 = performance.now();
          while (performance.now() - t0 < 600) {
            if (helper.closeRgb(helper.parseRgba(getComputedStyle(sheet).backgroundColor), expectedSurface, 10)) break;
            await new Promise((r) => setTimeout(r, 25));
          }
          const actualBg = helper.parseRgba(getComputedStyle(sheet).backgroundColor);
          const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
          const checks = [
            helper.checkEl('.pp-title', 4.5),
            helper.checkEl('.pp-item-name', 4.5),
            helper.checkEl('.pp-item-meta', 3.5),
            helper.checkEl('.pp-stock-pill.is-ok', 3.5),
            helper.checkEl('.pp-stock-pill.is-out', 3.5),
            helper.checkEl('.pp-add-btn', 4.0),
          ].filter(Boolean);
          return {
            overflow,
            surfaceMatches: helper.closeRgb(actualBg, expectedSurface, 10),
            actualBg,
            expectedSurface,
            checks,
          };
        }, { combo, helperSrc: measureContrastHelper.toString() });

        assert.equal(ppRes.overflow, false, `Horizontal overflow on Product Picker for ${combo.preset}/${combo.themeMode}`);
        assert.equal(ppRes.surfaceMatches, true, `Product Picker surface mismatch for ${combo.preset}/${combo.themeMode}: got ${JSON.stringify(ppRes.actualBg)} expected ${JSON.stringify(ppRes.expectedSurface)}`);
        for (const c of ppRes.checks) {
          assert.equal(c.ok, true, `Low contrast on ${c.sel} for ${combo.preset}/${combo.themeMode}: ${c.ratio}:1 (${c.fg} on ${c.bg})`);
        }
      }

      // Close overlays & mount Smart Supervisor directly to test all 3 tabs across all 14 theme combos
      await page.evaluate(async () => {
        document.querySelectorAll('.pp-backdrop, .ro-page').forEach((el) => el.remove());
        let host = document.getElementById('theme-aisup-host');
        if (!host) {
          host = document.createElement('div');
          host.id = 'theme-aisup-host';
          host.style.padding = '10px';
          document.body.innerHTML = '';
          document.body.appendChild(host);
        }
        const m = await import('/src/modules/aiSupervisorPanel.js');
        await m.mountAiSupervisorSection({
          container: host,
          ctx: {
            store: { getState: () => ({ settings: { backendMode: 'rest' } }) },
            toast: () => {},
            navigate: () => {},
          },
        });
      });
      await page.waitForSelector('.aisup-root .aisup-kpi', { state: 'visible', timeout: 10000 });

      for (const tab of ['today', 'findings', 'settings']) {
        await page.click(`[data-aisup-tab="${tab}"]`);
        await page.waitForTimeout(120);
        for (const combo of combos) {
          const supRes = await page.evaluate(async ({ combo, helperSrc, tab }) => {
            const helper = eval(`(${helperSrc})`)();
            const { applyThemeAppearance } = await import('/src/core/themeEngine.js');
            applyThemeAppearance(combo);
            const rootStyle = getComputedStyle(document.documentElement);
            const expectedSurface = helper.hexToRgb(rootStyle.getPropertyValue('--surface').trim());
            const expectedElevated = helper.hexToRgb(rootStyle.getPropertyValue('--surface-elevated').trim());
            const surfaceEl = document.querySelector('.aisup-kpi, .aisup-card, .aisup-section');
            const inputEl = document.querySelector('.aisup-root input.input, .aisup-root select.select');
            const t0 = performance.now();
            while (performance.now() - t0 < 600) {
              const sOk = !surfaceEl || helper.closeRgb(helper.parseRgba(getComputedStyle(surfaceEl).backgroundColor), expectedSurface, 10);
              const iOk = !inputEl || helper.closeRgb(helper.parseRgba(getComputedStyle(inputEl).backgroundColor), expectedElevated, 10);
              if (sOk && iOk) break;
              await new Promise((r) => setTimeout(r, 25));
            }
            const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;

            const surfaceBg = surfaceEl ? helper.parseRgba(getComputedStyle(surfaceEl).backgroundColor) : null;
            const inputBg = inputEl ? helper.parseRgba(getComputedStyle(inputEl).backgroundColor) : null;

            const checks = [
              helper.checkEl('.aisup-tabs .chip.active', 4.5),
              helper.checkEl('.aisup-tabs .chip:not(.active)', 4.0),
              helper.checkEl('.aisup-kpi strong', 4.5),
              helper.checkEl('.aisup-card', 4.0),
              helper.checkEl('.aisup-sev-tag.is-bad', 3.5),
              helper.checkEl('.aisup-sev-tag.is-warn', 3.5),
              helper.checkEl('.aisup-section', 4.0),
              helper.checkEl('.aisup-root input.input', 4.0),
              helper.checkEl('.aisup-root select.select', 4.0),
            ].filter(Boolean);

            return {
              tab,
              overflow,
              surfaceOk: !surfaceBg || helper.closeRgb(surfaceBg, expectedSurface, 10),
              inputOk: !inputBg || helper.closeRgb(inputBg, expectedElevated, 10),
              surfaceBg,
              expectedSurface,
              inputBg,
              expectedElevated,
              checks,
            };
          }, { combo, helperSrc: measureContrastHelper.toString(), tab });

          assert.equal(supRes.overflow, false, `Horizontal overflow on Smart Supervisor (${tab}) for ${combo.preset}/${combo.themeMode}`);
          assert.equal(supRes.surfaceOk, true, `Smart Supervisor (${tab}) card surface mismatch for ${combo.preset}/${combo.themeMode}: got ${JSON.stringify(supRes.surfaceBg)} expected ${JSON.stringify(supRes.expectedSurface)}`);
          assert.equal(supRes.inputOk, true, `Smart Supervisor (${tab}) input bg mismatch for ${combo.preset}/${combo.themeMode}: got ${JSON.stringify(supRes.inputBg)} expected ${JSON.stringify(supRes.expectedElevated)}`);
          for (const c of supRes.checks) {
            assert.equal(c.ok, true, `Low contrast on ${c.sel} (${tab}) for ${combo.preset}/${combo.themeMode}: ${c.ratio}:1 (${c.fg} on ${c.bg})`);
          }
        }
      }

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    } finally {
      if (browser) await browser.close();
      srv.kill('SIGTERM');
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
);
