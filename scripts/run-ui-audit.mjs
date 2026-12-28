#!/usr/bin/env node
/**
 * Read-only staging browser audit for Emperor Panel.
 *
 * It inventories every visible button/link/form/input on each visible primary
 * route, checks link targets, exercises navigation/tabs/disclosures, records
 * browser errors and uploads a privacy-scrubbed report to AI Supervisor.
 *
 * Business mutations are NEVER clicked by this scanner. Those are exercised
 * by tests/e2eButtonsAndForms.test.mjs against an isolated temporary database.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PRODUCTION_ORIGIN, classifyAuditLink, sanitizeAuditPath, summarizeAuditElements, validateAuditTarget,
} from './uiAuditCore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const rawBaseUrl = String(process.env.QA_BASE_URL || 'https://emperor-test.weblines.ir').trim();
let baseUrl = '';
let siteOrigin = '';
const checkExternalLinks = process.env.QA_CHECK_EXTERNAL_LINKS === '1';
const productionOrigin = (() => { try { return new URL(process.env.QA_PRODUCTION_API_ORIGIN || DEFAULT_PRODUCTION_ORIGIN).origin; } catch { return DEFAULT_PRODUCTION_ORIGIN; } })();
const email = String(process.env.QA_EMAIL || '').trim();
const password = String(process.env.QA_PASSWORD || '');
const reportDir = path.resolve(process.env.QA_REPORT_DIR || path.join(root, 'artifacts', 'ui-audit'));
const timeoutMs = Math.max(5_000, Math.min(60_000, Number(process.env.QA_TIMEOUT_MS) || 15_000));
const maxElements = 1200;

function fail(message) {
  console.error(`UI AUDIT: ${message}`);
  process.exitCode = 1;
}
function scrub(value, max = 140) {
  return String(value || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[شماره]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[credential]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[token]')
    .replace(/\b(?:sk|pk|api|key)[-_][A-Za-z0-9_-]{24,}\b/gi, '[key]')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
function safePath(value) {
  return sanitizeAuditPath(value, siteOrigin || baseUrl);
}
function htmlEscape(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

if (!email || !password) {
  fail('QA_EMAIL و QA_PASSWORD باید در متغیرهای محیطی تنظیم شوند؛ رمز را داخل فایل یا چت قرار ندهید.');
  process.exit();
}
let target;
try {
  target = validateAuditTarget(rawBaseUrl, { allowNonTestHost: process.env.QA_ALLOW_NON_TEST_HOST === '1', productionOrigin });
  baseUrl = target.appUrl;
  siteOrigin = target.origin;
} catch (err) {
  fail(`آدرس QA نامعتبر یا ناامن است: ${err.message}`);
  process.exit();
}

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  fail('playwright-core نصب نیست. ابتدا npm install و سپس npx playwright-core install chromium را اجرا کنید.');
  process.exit();
}

const report = {
  id: `uiqa-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
  createdAt: Date.now(),
  baseUrl: siteOrigin,
  browser: 'Chromium',
  viewport: { width: 1440, height: 900 },
  viewports: [
    { label: 'desktop', width: 1440, height: 900 },
    { label: 'mobile', width: 390, height: 844 },
  ],
  summary: {
    pages: 0, buttons: 0, links: 0, forms: 0, clicked: 0, passed: 0,
    failed: 0, skipped: 0, inventoryOnly: 0, disabled: 0, brokenLinks: 0,
    consoleErrors: 0, pageErrors: 0, requestFailures: 0, productionOriginBlocked: 0,
  },
  elements: [],
  findings: [],
  truncated: false,
};
const seenElementKeys = new Map();
const seenLinks = new Set();
const errors = [];
let accessToken = '';
let browser;
let context;
let page;

function addElement(item) {
  if (report.elements.length >= maxElements) {
    report.truncated = true;
    return;
  }
  const normalized = {
    id: String(item.id || `el-${report.elements.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
    type: ['button','link','form','input','route','runtime'].includes(item.type) ? item.type : 'runtime',
    route: safePath(item.route || page?.url()),
    label: scrub(item.label, 100),
    status: ['tested','failed','skipped','disabled','inventory_only','blocked'].includes(item.status) ? item.status : 'inventory_only',
    reason: scrub(item.reason, 160),
    hrefType: ['internal','external','mailto','tel','hash','invalid','none'].includes(item.hrefType) ? item.hrefType : 'none',
    hrefPath: safePath(item.hrefPath),
    httpStatus: Number.isFinite(Number(item.httpStatus)) ? Math.max(0, Math.min(599, Number(item.httpStatus))) : 0,
  };
  const key = [normalized.type, normalized.route, normalized.id, normalized.label, normalized.hrefPath].join('|');
  if (seenElementKeys.has(key)) {
    const index = seenElementKeys.get(key);
    const previous = report.elements[index];
    if (previous && ['tested', 'failed'].includes(normalized.status) && ['inventory_only', 'skipped', 'blocked'].includes(previous.status)) {
      report.elements[index] = { ...previous, ...normalized };
    }
    return;
  }
  seenElementKeys.set(key, report.elements.length);
  report.elements.push(normalized);
}
function addFinding(severity, code, title, detail, route = '') {
  report.findings.push({
    severity: ['bad','warn','info'].includes(severity) ? severity : 'warn',
    code: scrub(code, 64).replace(/[^a-zA-Z0-9_-]/g, ''),
    title: scrub(title, 120),
    detail: scrub(detail, 220),
    route: safePath(route),
  });
}
function recordError(kind, detail, route = '') {
  errors.push({ kind, detail: scrub(detail, 220), route: safePath(route) });
  if (kind === 'console') report.summary.consoleErrors += 1;
  else if (kind === 'page') report.summary.pageErrors += 1;
  else if (kind === 'request') report.summary.requestFailures += 1;
}

async function visibleRoutes() {
  return page.locator('.nav-item[data-route]').evaluateAll((nodes) =>
    nodes.filter((el) => el.getClientRects().length && !el.disabled).map((el) => ({
      route: el.getAttribute('data-route') || '',
      label: (el.innerText || el.getAttribute('aria-label') || '').trim(),
    }))
  );
}

async function login() {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  if (new URL(page.url()).origin !== siteOrigin) throw new Error('صفحه ورود به دامنه‌ای غیر از سرور آزمایشی هدایت شد؛ ادامه برای جلوگیری از تماس با نسخه اصلی متوقف شد.');
  await page.waitForFunction(() => {
    const gate = document.querySelector('#login-gate');
    const gateOpen = gate && !gate.hidden && getComputedStyle(gate).display !== 'none' && document.querySelector('#gate-email');
    const appReady = document.querySelector('#view-root > *');
    return Boolean(gateOpen || appReady);
  }, { timeout: timeoutMs });
  const gate = page.locator('#login-gate');
  if (await gate.isVisible().catch(() => false)) {
    await page.locator('#gate-email').fill(email);
    await page.locator('#gate-pass').fill(password);
    await page.locator('#gate-btn').click();
    await page.waitForFunction(() => {
      const g = document.querySelector('#login-gate');
      return (!g || g.hidden || getComputedStyle(g).display === 'none') && Boolean(document.querySelector('#view-root > *'));
    }, { timeout: timeoutMs });
  }
  await page.waitForSelector('#view-root > *', { timeout: timeoutMs });
  if (new URL(page.url()).origin !== siteOrigin) throw new Error('پس از ورود از دامنه آزمایشی خارج شد؛ تست متوقف شد.');
}

async function closeTransientUi() {
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => { try { d.close(); } catch {} });
    document.querySelectorAll('.hc-dial-ov.on').forEach((e) => e.classList.remove('on'));
    const sheet = document.querySelector('#hcdsh.on');
    if (sheet) sheet.classList.remove('on');
  });
}
async function waitForView() {
  await page.waitForFunction(() => {
    const root = document.querySelector('#view-root');
    return Boolean(root && root.children.length);
  }, { timeout: timeoutMs });
  await page.waitForTimeout(250);
}

async function inspectLinks(routeName) {
  const links = await page.locator('a[href]').evaluateAll((nodes) => nodes.map((el, i) => ({
    index: i,
    label: (el.innerText || el.getAttribute('aria-label') || el.title || '').trim(),
    href: el.getAttribute('href') || '',
    visible: Boolean(el.getClientRects().length),
  })).filter((x) => x.visible));
  for (const link of links) {
    const raw = String(link.href || '').trim();
    const label = link.label || raw;
    const linkKey = `${routeName}|${label}|${raw}`;
    if (seenLinks.has(linkKey)) continue;
    seenLinks.add(linkKey);
    report.summary.links += 1;
    const classification = classifyAuditLink(raw, page.url(), siteOrigin, { checkExternal: checkExternalLinks, productionOrigin });
    if (classification.action === 'anchor') {
      let exists = false;
      try {
        exists = await page.evaluate((hash) => {
          let id = hash;
          try { id = decodeURIComponent(hash); } catch {}
          return Boolean(document.getElementById(id) || document.querySelector(`a[name="${CSS.escape(id)}"]`));
        }, classification.hash);
      } catch {}
      const status = exists ? 'tested' : 'failed';
      addElement({ type: 'link', label, route: routeName, status, hrefType: 'hash', hrefPath: page.url(), reason: exists ? 'مقصد لنگر در DOM وجود دارد.' : 'مقصد لنگر در DOM پیدا نشد.' });
      if (!exists) addFinding('warn', 'missing_anchor', 'مقصد لینک داخلی پیدا نشد', label, routeName);
      continue;
    }
    if (classification.action === 'skip') {
      addElement({ type: 'link', label, route: routeName, status: classification.status, hrefType: classification.hrefType, hrefPath: classification.hrefPath || '', reason: classification.reason });
      continue;
    }
    try {
      const response = classification.action === 'get'
        ? await context.request.get(classification.url, { timeout: 10_000, maxRedirects: 0 })
        : await context.request.fetch(classification.url, { method: 'HEAD', timeout: 8_000, maxRedirects: 0 });
      const status = response.status();
      const location = response.headers()?.location || '';
      if (location) {
        let redirectOrigin = '';
        try { redirectOrigin = new URL(location, classification.url).origin; } catch {}
        if (redirectOrigin === productionOrigin && productionOrigin !== siteOrigin) {
          addElement({ type: 'link', label, route: routeName, status: 'blocked', hrefType: classification.hrefType, hrefPath: classification.hrefPath, httpStatus: status, reason: 'تغییرمسیر به سرور اصلی شناسایی و مسدود شد.' });
          addFinding('bad', 'link_redirects_to_production', 'لینک به سرور اصلی تغییرمسیر می‌دهد', label, routeName);
          continue;
        }
        addElement({ type: 'link', label, route: routeName, status: 'inventory_only', hrefType: classification.hrefType, hrefPath: classification.hrefPath, httpStatus: status, reason: 'لینک تغییرمسیر دارد؛ مقصد بدون دنبال‌کردن تغییرمسیر ثبت شد.' });
        continue;
      }
      const ok = status >= 200 && status < 400;
      const headUnsupported = classification.action === 'head' && (status === 405 || status === 501);
      const resultStatus = ok ? 'tested' : headUnsupported ? 'inventory_only' : 'failed';
      addElement({ type: 'link', label, route: routeName, status: resultStatus, hrefType: classification.hrefType, hrefPath: classification.hrefPath, httpStatus: status, reason: ok ? `پاسخ HTTP ${status} دریافت شد.` : headUnsupported ? 'مقصد HEAD را پشتیبانی نمی‌کند؛ وضعیت نامشخص است.' : `پاسخ HTTP ${status} دریافت شد.` });
      if (!ok && !headUnsupported) addFinding('warn', 'link_http_error', `لینک با پاسخ HTTP ${status}`, label, routeName);
    } catch (err) {
      addElement({ type: 'link', label, route: routeName, status: 'failed', hrefType: classification.hrefType, hrefPath: classification.hrefPath, reason: `بررسی HTTP ناموفق: ${err.message}` });
      addFinding('warn', 'link_request_failed', 'بررسی لینک ناموفق', `${label}: ${err.message}`, routeName);
    }
  }
}

async function inventoryControls(routeName) {
  const buttonSeen = new Set();
  const formSeen = new Set();
  const inputSeen = new Set();
  const clickedSafe = new Set();

  async function snapshot() {
    return page.evaluate(() => {
      const visible = (el) => Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
      const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('name') || el.id || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      const buttons = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],details > summary'))
        .filter(visible)
        .filter((el) => !el.matches('.nav-item[data-route], .bnav-item[data-route], #bnav-more-btn'));
      const forms = Array.from(document.querySelectorAll('form')).filter(visible);
      const inputs = Array.from(document.querySelectorAll('input,select,textarea')).filter(visible);
      const safeSelector = [
        '[role="tab"]', '[data-aisup-tab]', '[data-acc-tab]', '[data-acc-inner-tab]',
        '[data-csub]', '[data-ksub]', '[aria-expanded]', 'details > summary',
      ].join(',');
      const buttonData = buttons.map((el) => {
        const text = label(el);
        const identity = el.id || el.getAttribute('data-route') || el.getAttribute('data-aisup-tab') ||
          el.getAttribute('data-acc-tab') || el.getAttribute('data-acc-inner-tab') ||
          el.getAttribute('data-csub') || el.getAttribute('data-ksub') ||
          el.getAttribute('aria-label') || text || el.tagName.toLowerCase();
        const safe = Boolean(el.matches(safeSelector));
        const destructive = /(حذف|پاک.?کردن|ثبت|ذخیره|ارسال|پرداخت|تسویه|لغو|بایگان|تأیید|اصلاح|ایمپورت|ورود اطلاعات|delete|remove|save|submit|send|pay|settle|cancel|archive|confirm|import)/i.test(text);
        const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
        return {
          identity: String(identity).slice(0, 100),
          label: text,
          disabled,
          safe: safe && !destructive,
          reason: disabled ? 'کنترل غیرفعال است.' : destructive ? 'عملیات تغییردهنده؛ فقط در سناریوی داده ساختگی اجرا می‌شود.' : safe ? 'ناوبری/تب/بازوبسته‌کردن امن.' : 'عملکرد ناشناخته یا تغییردهنده؛ برای جلوگیری از تغییر داده کلیک نشد.',
        };
      });
      const formData = forms.map((el, i) => ({
        identity: el.id || el.getAttribute('name') || `form-${i}`,
        label: label(el) || `form-${i}`,
        fields: Array.from(el.querySelectorAll('input,select,textarea')).map((f) => ({
          type: f.type || f.tagName.toLowerCase(), required: Boolean(f.required),
          disabled: Boolean(f.disabled), label: label(f),
        })),
      }));
      const inputData = inputs.map((el, i) => ({
        identity: el.id || el.getAttribute('name') || `${el.tagName.toLowerCase()}-${i}`,
        label: label(el), type: el.type || el.tagName.toLowerCase(),
        required: Boolean(el.required), disabled: Boolean(el.disabled),
      }));
      return { buttonData, formData, inputData };
    });
  }

  async function recordSnapshot() {
    const data = await snapshot();
    for (const b of data.buttonData) {
      const key = `${routeName}|${b.identity}|${b.label}`;
      if (buttonSeen.has(key)) continue;
      buttonSeen.add(key);
      report.summary.buttons += 1;
      const status = b.disabled ? 'disabled' : b.safe ? 'inventory_only' : 'skipped';
      addElement({ type: 'button', id: b.identity, label: b.label, route: routeName, status, reason: b.reason });

    }
    for (const f of data.formData) {
      const key = `${routeName}|${f.identity}|${f.label}`;
      if (formSeen.has(key)) continue;
      formSeen.add(key);
      report.summary.forms += 1;
      addElement({ type: 'form', id: f.identity, label: f.label, route: routeName, status: 'inventory_only', reason: `${f.fields.length} فیلد؛ ارسال فرم عمداً انجام نشد.` });
    }
    for (const i of data.inputData) {
      const key = `${routeName}|${i.identity}|${i.label}|${i.type}`;
      if (inputSeen.has(key)) continue;
      inputSeen.add(key);
      addElement({ type: 'input', id: i.identity, label: i.label || i.type, route: routeName, status: i.disabled ? 'disabled' : 'inventory_only', reason: `${i.type}${i.required ? ' · الزامی' : ''}${i.disabled ? ' · غیرفعال' : ''}` });
    }
  }

  await recordSnapshot();
  // Walk safe tabs/disclosures iteratively. Each unique control is clicked at most once.
  for (let step = 0; step < 60; step += 1) {
    const candidate = await page.evaluate((alreadyClicked) => {
      const visible = (el) => Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
      const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.title || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      const safeSelector = [
        '[role="tab"]', '[data-aisup-tab]', '[data-acc-tab]', '[data-acc-inner-tab]',
        '[data-csub]', '[data-ksub]', '[aria-expanded]', 'details > summary',
      ].join(',');
      const destructive = /(حذف|پاک.?کردن|ثبت|ذخیره|ارسال|پرداخت|تسویه|لغو|بایگان|تأیید|اصلاح|ایمپورت|delete|remove|save|submit|send|pay|settle|cancel|archive|confirm|import)/i;
      for (const el of Array.from(document.querySelectorAll('button,[role="button"],details > summary'))) {
        if (!visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true' || !el.matches(safeSelector)) continue;
        const text = label(el);
        if (destructive.test(text)) continue;
        const identity = el.id || el.getAttribute('data-route') || el.getAttribute('data-aisup-tab') ||
          el.getAttribute('data-acc-tab') || el.getAttribute('data-acc-inner-tab') ||
          el.getAttribute('data-csub') || el.getAttribute('data-ksub') ||
          el.getAttribute('aria-label') || text || el.tagName.toLowerCase();
        const key = `${identity}|${text}`;
        if (alreadyClicked.includes(key)) continue;
        el.setAttribute('data-ui-audit-clicked', '1');
        el.setAttribute('data-ui-audit-target', '1');
        return { identity, key, label: text };
      }
      return null;
    }, Array.from(clickedSafe));
    if (!candidate) break;
    clickedSafe.add(candidate.key);
    try {
      await page.locator('[data-ui-audit-target="1"]').first().click({ timeout: 2500 });
      await page.waitForTimeout(140);
      addElement({ type: 'button', id: candidate.identity, label: candidate.label, route: routeName, status: 'tested', reason: 'کنترل امن با کلیک واقعی آزمایش شد.' });
      report.summary.clicked += 1;
      report.summary.passed += 1;
      await recordSnapshot();
      await inspectLinks(routeName);
    } catch (err) {
      addElement({ type: 'button', id: candidate.identity, label: candidate.label, route: routeName, status: 'failed', reason: `کلیک امن ناموفق: ${err.message}` });
      report.summary.failed += 1;
      addFinding('warn', 'safe_button_click_failed', 'کلیک کنترل ناوبری ناموفق', `${candidate.label}: ${err.message}`, routeName);
    } finally {
      await page.evaluate(() => {
        document.querySelectorAll('[data-ui-audit-target]').forEach((el) => el.removeAttribute('data-ui-audit-target'));
      }).catch(() => {});
    }
  }
  await page.evaluate(() => {
    document.querySelectorAll('[data-ui-audit-clicked]').forEach((el) => el.removeAttribute('data-ui-audit-clicked'));
    document.querySelectorAll('[data-ui-audit-target]').forEach((el) => el.removeAttribute('data-ui-audit-target'));
  }).catch(() => {});
}

async function auditRoutes() {
  const routes = await visibleRoutes();
  if (!routes.length) throw new Error('هیچ مسیر ناوبری .nav-item[data-route] پس از ورود پیدا نشد.');
  for (const item of routes) {
    await closeTransientUi();
    try {
      const navItems = await page.locator('.nav-item[data-route]').all();
      let routeButton = null;
      for (const candidate of navItems) {
        if (await candidate.getAttribute('data-route') === item.route && await candidate.isVisible().catch(() => false)) { routeButton = candidate; break; }
      }
      if (!routeButton) throw new Error('مسیر در ناوبری قابل مشاهده نیست.');
      await routeButton.click({ timeout: timeoutMs });
      report.summary.clicked += 1;
      await page.waitForFunction((route) => document.querySelector(`.nav-item[data-route="${route}"]`)?.classList.contains('active'), item.route, { timeout: timeoutMs });
      await waitForView();
      report.summary.pages += 1;
      await page.screenshot({ path: path.join(reportDir, `route-${String(item.route).replace(/[^a-zA-Z0-9_-]/g, '_')}.png`), fullPage: true }).catch(() => {});
      await inspectLinks(item.route);
      await inventoryControls(item.route);
      addElement({ type: 'route', id: `route-${item.route}`, label: item.label || item.route, route: item.route, status: 'tested', reason: 'مسیر از ناوبری اصلی باز و محتوای آن بارگذاری شد.' });
      report.summary.passed += 1;
    } catch (err) {
      addElement({ type: 'route', id: `route-${item.route}`, label: item.label || item.route, route: item.route, status: 'failed', reason: err.message });
      report.summary.failed += 1;
      addFinding('bad', 'route_navigation_failed', 'بازشدن صفحه ناموفق', `${item.label}: ${err.message}`, item.route);
    }
  }
}

async function auditMobileNavigation() {
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForView();
  const more = page.locator('#bnav-more-btn');
  if (await more.isVisible().catch(() => false)) {
    try {
      await more.click({ timeout: 3000 });
      await page.waitForTimeout(200);
      const mobileNav = await page.locator('.bnav-item:visible').count();
      const mobileRoutes = await page.locator('.bnav-item[data-route]:visible').evaluateAll((nodes) => nodes.map((el) => ({ route: el.getAttribute('data-route'), label: (el.innerText || '').trim() })));
      for (const item of mobileRoutes) addElement({ type: 'button', id: `mobile-${item.route}`, label: item.label || item.route, route: item.route, status: 'inventory_only', reason: 'دکمه مسیر در منوی موبایل نمایش داده شد؛ مسیر اصلی در بررسی دسکتاپ آزمایش شده است.' });
      addElement({ type: 'button', id: 'mobile-more-menu', label: 'بیشتر و همه بخش‌ها', route: page.url(), status: 'tested', reason: `منوی موبایل باز شد؛ ${mobileNav} گزینه قابل مشاهده.` });
      report.summary.clicked += 1;
      report.summary.passed += 1;
    } catch (err) {
      addElement({ type: 'button', id: 'mobile-more-menu', label: 'بیشتر و همه بخش‌ها', route: page.url(), status: 'failed', reason: err.message });
      report.summary.failed += 1;
    }
  } else {
    addElement({ type: 'button', id: 'mobile-more-menu', label: 'منوی بیشتر', route: page.url(), status: 'skipped', reason: 'در این نقش/اندازه نمایش داده نشد.' });
    report.summary.skipped += 1;
  }
  await page.screenshot({ path: path.join(reportDir, 'mobile-navigation.png'), fullPage: true }).catch(() => {});
}

async function saveArtifacts() {
  fs.mkdirSync(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, 'ui-audit-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 });
  const rows = report.elements.map((x) => `<tr><td>${htmlEscape(x.type)}</td><td>${htmlEscape(x.route)}</td><td>${htmlEscape(x.label)}</td><td>${htmlEscape(x.status)}</td><td>${htmlEscape(x.reason)}</td></tr>`).join('');
  const html = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><title>گزارش تست UI امپراطور</title><style>body{font:14px sans-serif;margin:24px;color:#20242a}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:8px;text-align:right}th{background:#eee}code{direction:ltr;display:inline-block}</style><h1>گزارش تست رابط کاربری امپراطور</h1><p>${htmlEscape(report.baseUrl)} · ${new Date(report.createdAt).toISOString()}</p><pre>${htmlEscape(JSON.stringify(report.summary,null,2))}</pre><table><thead><tr><th>نوع</th><th>مسیر</th><th>عنوان</th><th>وضعیت</th><th>یادداشت</th></tr></thead><tbody>${rows}</tbody></table></html>`;
  fs.writeFileSync(path.join(reportDir, 'ui-audit-report.html'), html, { mode: 0o600 });
  return reportPath;
}

async function uploadToSupervisor() {
  if (!accessToken) return { uploaded: false, reason: 'توکن نشست برای ارسال گزارش به ناظر دریافت نشد.' };
  const response = await context.request.post(`${siteOrigin}/api/v1/admin/supervisor/ui-audit`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      Origin: siteOrigin,
    },
    data: { report },
    timeout: 15_000,
  });
  if (!response.ok()) {
    const body = await response.text().catch(() => '');
    return { uploaded: false, status: response.status(), reason: scrub(body || response.statusText(), 180) };
  }
  return { uploaded: true, status: response.status() };
}

try {
  fs.mkdirSync(reportDir, { recursive: true });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: false });
  page = await context.newPage();
  page.setDefaultTimeout(timeoutMs);
  const blockedProductionRequests = new Set();
  await page.route('**/*', async (route) => {
    let requestUrl;
    try { requestUrl = new URL(route.request().url()); } catch { return route.continue(); }
    if (requestUrl.origin === productionOrigin && requestUrl.origin !== siteOrigin) {
      blockedProductionRequests.add(route.request().url());
      report.summary.productionOriginBlocked += 1;
      addFinding('bad', 'production_origin_blocked', 'تلاش اتصال به دامنه نسخه اصلی مسدود شد', `${route.request().method()} ${requestUrl.pathname}`, page.url());
      addElement({ type: 'runtime', id: `prod-origin-${report.summary.productionOriginBlocked}`, label: 'درخواست به دامنه سرور اصلی', route: page.url(), status: 'blocked', reason: 'برای جلوگیری از هرگونه تماس با نسخه اصلی، درخواست مسدود شد.' });
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  page.on('console', (msg) => { if (msg.type() === 'error') recordError('console', msg.text(), page.url()); });
  page.on('pageerror', (err) => recordError('page', err.message, page.url()));
  page.on('requestfailed', (req) => {
    if (blockedProductionRequests.has(req.url())) return;
    if (req.url().startsWith(siteOrigin)) recordError('request', `${req.method()} ${safePath(req.url())}: ${req.failure()?.errorText || 'failed'}`, page.url());
  });
  page.on('request', (req) => {
    if (req.url().includes('/api/v1/admin/supervisor')) {
      const auth = req.headers()['authorization'] || '';
      if (auth.startsWith('Bearer ')) accessToken = auth.slice(7);
    }
  });
  page.on('response', async (res) => {
    if (res.url().includes('/api/v1/auth/login') && res.status() === 200) {
      try {
        const body = await res.json();
        if (body?.accessToken) accessToken = String(body.accessToken);
      } catch {}
    }
    if (res.url().startsWith(siteOrigin) && res.status() >= 500) {
      recordError('request', `HTTP ${res.status()} ${safePath(res.url())}`, page.url());
    }
  });

  await login();
  await auditRoutes();
  await auditMobileNavigation();

  for (const e of errors.slice(0, 80)) {
    addFinding('warn', `browser_${e.kind}_error`, `خطای ${e.kind} مرورگر`, e.detail, e.route);
  }
  Object.assign(report.summary, summarizeAuditElements(report.elements, report.summary.consoleErrors + report.summary.pageErrors + report.summary.requestFailures));
  report.summary.productionOriginBlocked = Math.max(0, Number(report.summary.productionOriginBlocked) || 0);
  const reportPath = await saveArtifacts();

  // Trigger one read-only supervisor fetch so the authenticated bearer token is captured.
  await page.setViewportSize({ width: 1440, height: 900 });
  const toolsRoute = page.locator('.nav-item[data-route="tools"]').first();
  if (await toolsRoute.isVisible().catch(() => false)) {
    await toolsRoute.click().catch(() => {});
    await page.waitForTimeout(600);
  }
  const upload = await uploadToSupervisor().catch((err) => ({ uploaded: false, reason: scrub(err.message, 180) }));
  report.upload = upload;
  await saveArtifacts();
  if (upload.uploaded) console.log('گزارش به ناظر هوشمند ارسال شد.');
  else console.warn(`گزارش محلی ذخیره شد؛ ارسال به ناظر ناموفق: ${upload.reason}`);
  console.log(JSON.stringify({ reportPath, summary: report.summary, upload }, null, 2));
  if (report.summary.failed > 0 || report.summary.productionOriginBlocked > 0) process.exitCode = 1;
} catch (err) {
  addElement({ type: 'runtime', id: 'runner-fatal', label: 'توقف اجرای تست مرورگر', route: page?.url() || '', status: 'failed', reason: err?.message || String(err) });
  addFinding('bad', 'ui_audit_runner_failed', 'اجرای تست مرورگر متوقف شد', err?.stack || err?.message || String(err), page?.url() || '');
  const reportPath = await saveArtifacts().catch(() => '');
  fail(`${err.message}${reportPath ? ` · گزارش: ${reportPath}` : ''}`);
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
}
