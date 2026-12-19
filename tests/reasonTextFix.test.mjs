import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { formatJalaliDateTimeFa } from '../web/src/core/jalali.js';
import {
  REASON_LONG_THRESHOLD,
  formatReasonRichHtml,
  renderReasonBlockHtml,
} from '../web/src/ui/listCards.js';
import { renderOperatorCardHtml } from '../web/src/ui/operatorCard.js';

test('formatJalaliDateTimeFa outputs consistent Persian digits and fixed clock label', () => {
  assert.equal(formatJalaliDateTimeFa('1405/09/26', '14:24'), '۱۴۰۵/۰۹/۲۶ ساعت ۱۴:۲۴');
  assert.equal(formatJalaliDateTimeFa('1405-9-5', '9:5:12'), '۱۴۰۵/۰۹/۰۵ ساعت ۰۹:۰۵');
  assert.equal(formatJalaliDateTimeFa('۱۴۰۵/۰۹/۲۶', ''), '۱۴۰۵/۰۹/۲۶');
  assert.equal(formatJalaliDateTimeFa('', '08:15'), 'ساعت ۰۸:۱۵');
  assert.equal(formatJalaliDateTimeFa('', ''), '');
});

const unescSlash = (s) => s.replace(/&#x2F;/g, '/');

test('formatReasonRichHtml isolates dates, times, order codes, and phones in LTR bdi tags and escapes XSS', () => {
  const raw = 'تماس ورودی بی‌پاسخ خط (1405/09/26 14:24) سفارش #1,025 شماره 09123456789 <script>alert(1)</script>';
  const html = formatReasonRichHtml(raw);
  const norm = unescSlash(html);

  assert.ok(norm.includes('<bdi class="op-reason-bdi">'));
  assert.ok(norm.includes('<bdi dir="ltr" class="bidi-num">۱۴۰۵/۰۹/۲۶</bdi> ساعت <bdi dir="ltr" class="bidi-num">۱۴:۲۴</bdi>'));
  assert.ok(norm.includes('<bdi dir="ltr" class="bidi-code">#۱۰۲۵</bdi>'));
  assert.ok(norm.includes('<bdi dir="ltr" class="bidi-phone">۰۹۱۲ ۳۴۵ ۶۷۸۹</bdi>'));
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});

test('renderReasonBlockHtml keeps short text complete without button and adds in-place toggle for >110 chars', () => {
  const shortText = 'عقب‌افتاده (۱۹ روز): پیگیری تماس: قیمت و موجودی کیف دوشی مشکی';
  const shortHtml = renderReasonBlockHtml(shortText);
  assert.ok(shortHtml.includes('class="op-reason-line"'));
  assert.equal(shortHtml.includes('data-reason-toggle'), false);
  assert.equal(shortHtml.includes('…'), false);

  const longText = `عقب‌افتاده (۱۹ روز): پیگیری تماس برای سفارش #1234 مورخ 1405/09/26 14:24 — ${'توضیحات تکمیلی مشتری درباره رنگ، سایز و زمان ارسال محصول چرمی '.repeat(3)}`.slice(0, 220);
  assert.ok(longText.length > REASON_LONG_THRESHOLD);
  const longHtml = renderReasonBlockHtml(longText);
  const longNorm = unescSlash(longHtml);
  assert.ok(longHtml.includes('op-reason-box is-long'));
  assert.ok(longHtml.includes('data-reason-toggle'));
  assert.ok(longHtml.includes('بیشتر ▾'));
  assert.ok(longHtml.includes('کمتر ▴'));
  assert.equal(longHtml.includes('…'), false);
  assert.ok(longNorm.includes('<bdi dir="ltr" class="bidi-code">#۱۲۳۴</bdi>'));
  assert.ok(longNorm.includes('<bdi dir="ltr" class="bidi-num">۱۴۰۵/۰۹/۲۶</bdi> ساعت <bdi dir="ltr" class="bidi-num">۱۴:۲۴</bdi>'));
});

test('renderOperatorCardHtml shows reason once at top and never repeats it inside details accordion', () => {
  const uniqueReason = 'عقب‌افتاده (۱۹ روز): پیگیری تماس قیمت کیف چرم کد #2045 مورخ 1405/09/26 14:24';
  const item = {
    phone: '989123456789',
    displayPhone: '09123456789',
    name: 'صادق موسوی',
    primaryReason: {
      key: 'reminder',
      label: 'یادآوری',
      tone: 'warn',
      text: uniqueReason,
      suggestedTopic: 'پیگیری سفارش',
    },
    reasons: [],
    vias: [],
    profile: {
      phone: '989123456789',
      displayPhone: '09123456789',
      name: 'صادق موسوی',
      orderCount: 2,
      netSales: 4500000,
      totalRemaining: 500000,
      taste: { favProduct: 'کیف پول', color: 'عسلی', budget: '۳ میلیون' },
      birthday: { mmdd: '05/12' },
      daysToBirthday: 10,
      orders: [{ stableCode: '2045', product: 'کیف پول چرم', status: 'preparing' }],
      callsStats: { total: 1, lastCall: { date: '1405/09/20', result: 'پاسخ داده شد' } },
      openPromises: [],
    },
  };

  const html = renderOperatorCardHtml(item);
  const parts = html.split('<div class="op-details-body">');
  assert.equal(parts.length, 2, 'operator card should render details body');
  const topPart = unescSlash(parts[0]);
  const detailsPart = unescSlash(parts[1].split('</details>')[0]);

  assert.ok(topPart.includes('پیگیری تماس قیمت کیف چرم'));
  assert.ok(topPart.includes('<bdi dir="ltr" class="bidi-code">#۲۰۴۵</bdi>'));
  assert.ok(topPart.includes('<bdi dir="ltr" class="bidi-num">۱۴۰۵/۰۹/۲۶</bdi> ساعت <bdi dir="ltr" class="bidi-num">۱۴:۲۴</bdi>'));
  assert.equal(detailsPart.includes('پیگیری تماس قیمت کیف چرم'), false, 'reason must not be repeated inside details');
  assert.ok(detailsPart.includes('آخرین سفارش:'));
  assert.ok(detailsPart.includes('آخرین تماس:'));
  assert.ok(detailsPart.includes('مانده:'));
  assert.ok(detailsPart.includes('سلیقه:'));
  assert.ok(detailsPart.includes('تولد:'));
});

test('components.css enforces wrapping, bidi, 0.82rem font, and no ellipsis clipping on reason text', () => {
  const css = fs.readFileSync(path.resolve('web/styles/components.css'), 'utf8');
  const idx = css.indexOf('.op-reason-line {');
  assert.ok(idx !== -1);
  const block = css.slice(idx, idx + 450);
  assert.ok(block.includes('font-size: 0.82rem'));
  assert.ok(block.includes('white-space: normal'));
  assert.ok(block.includes('overflow-wrap: anywhere'));
  assert.ok(block.includes('unicode-bidi: plaintext'));
  assert.equal(block.includes('text-overflow: ellipsis'), false);
  assert.equal(block.includes('white-space: nowrap'), false);

  const listCards = fs.readFileSync(path.resolve('web/src/ui/listCards.js'), 'utf8');
  const opCard = fs.readFileSync(path.resolve('web/src/ui/operatorCard.js'), 'utf8');
  const contacts = fs.readFileSync(path.resolve('web/src/modules/contacts.js'), 'utf8');
  assert.equal(/style\s*=/.test(listCards), false);
  assert.equal(/style\s*=/.test(opCard), false);
  assert.equal(/style\s*=/.test(contacts), false);
});
