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

test('Stage 3: CSS unifies mobile .topbar and dims/shrinks idle .hc-dial', () => {
  const layoutCss = fs.readFileSync(path.resolve('web/styles/layout.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('web/styles/components.css'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');

  assert.ok(html.includes('id="conn-time"'), 'index.html should include #conn-time');
  assert.ok(layoutCss.includes('.topbar .conn-time'), 'layout.css should style .topbar .conn-time');
  assert.ok(layoutCss.includes('@media (max-width: 460px)'), 'layout.css should define clean 460px breakpoint');
  assert.ok(compCss.includes('opacity: 0.42;') && compCss.includes('transform: scale(0.84);'), '.hc-dial.is-idle should shrink & dim');
});

const executablePath = findChromiumExecutable();
const pwSkipReason = !chromium
  ? 'playwright-core is not installed (run: npm install && npx playwright-core install chromium)'
  : !executablePath
    ? 'Chromium binary not found (run: npx playwright-core install chromium)'
    : false;

test(
  'Stage 3: topbar at 360px with 6 visible buttons keeps "E Panel" uncut with no overlap',
  { skip: pwSkipReason, timeout: 90000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emperor-tb360-'));
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cred = { email: 'admin.tb@example.test', pass: 'AdmTop#2026!9' };

    const srv = spawn('node', ['server/server.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        JWT_SECRET: 'tb360-test-jwt-secret-key-0123456789abcdef',
        ADMIN_EMAIL: cred.email,
        ADMIN_PASSWORD: cred.pass,
      },
      stdio: 'ignore',
    });

    let browser = null;
    try {
      await waitForHealth(baseUrl);
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const context = await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate-email', { state: 'visible', timeout: 15000 });
      await page.fill('#gate-email', cred.email);
      await page.fill('#gate-pass', cred.pass);
      await page.click('#gate-btn');
      await page.waitForFunction(() => Boolean(document.querySelector('#view-root > *')), { timeout: 15000 });
      await page.waitForSelector('.hc-dial', { state: 'visible', timeout: 8000 });

      // Force 6 header controls visible simultaneously to stress-test 360px
      const report = await page.evaluate(() => {
        const ids = ['conn-status-btn', 'btn-global-search', 'btn-alerts-bell', 'btn-ai-supervisor', 'btn-chat-hub', 'btn-user-menu'];
        ids.forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.hidden = false;
        });
        const timeEl = document.getElementById('conn-time');
        if (timeEl) {
          timeEl.textContent = '۱۴:۲۵';
          timeEl.hidden = false;
        }
        const topbar = document.querySelector('header.topbar').getBoundingClientRect();
        const brandStart = document.querySelector('.topbar-start').getBoundingClientRect();
        const brandEnd = document.querySelector('.topbar-end').getBoundingClientRect();
        const h1 = document.querySelector('.brand-copy h1');
        const shortTitle = document.querySelector('.brand-title-short');
        const connLabel = document.getElementById('conn-label');
        const connTime = document.getElementById('conn-time');
        const shortVisible = getComputedStyle(shortTitle).display !== 'none';
        const labelHidden = getComputedStyle(connLabel).display === 'none';
        const timeVisible = getComputedStyle(connTime).display !== 'none';
        const hcDial = document.querySelector('.hc-dial');
        if (hcDial) {
          hcDial.style.transition = 'none';
          hcDial.classList.add('is-idle');
        }
        const dialStyle = hcDial ? getComputedStyle(hcDial) : null;
        return {
          topbarH: Math.round(topbar.height),
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          // RTL: brandStart is on the right, brandEnd is on the left
          overlap: brandEnd.right > brandStart.left + 1,
          h1Clipped: h1.scrollWidth > h1.clientWidth + 2,
          shortVisible,
          labelHidden,
          timeVisible,
          dialOpacity: dialStyle ? Number(dialStyle.opacity) : 0,
          dialTransform: dialStyle ? dialStyle.transform : '',
        };
      });

      assert.ok(report.topbarH <= 48, `Expected topbar <= 48px, got ${report.topbarH}`);
      assert.ok(report.docOverflow <= 1, `Horizontal overflow: ${report.docOverflow}px`);
      assert.equal(report.overlap, false, 'Topbar brand and buttons must not overlap at 360px');
      assert.equal(report.h1Clipped, false, '"E Panel" brand title must never be cut at 360px');
      assert.equal(report.shortVisible, true, 'Short "E Panel" title must be visible at 360px');
      assert.equal(report.labelHidden, true, 'Long #conn-label must be hidden at 360px');
      assert.equal(report.timeVisible, true, 'Compact #conn-time must be visible at 360px');
      assert.ok(report.dialOpacity > 0 && report.dialOpacity < 0.6, `Idle .hc-dial opacity should be semi-transparent, got ${report.dialOpacity}`);
      await context.close();
    } finally {
      if (browser) await browser.close().catch(() => {});
      srv.kill('SIGTERM');
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
);
