import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatDisplayPhone,
  formatCallPhoneDisplay,
  isMaskedPhoneValue,
} from '../web/src/core/crmEngine.js';
import { renderOperatorCardHtml } from '../web/src/ui/operatorCard.js';
import { renderRecentCallCardHtml } from '../web/src/modules/crm.js';
import { renderTelefonchyTabHtml } from '../web/src/modules/crmTelefonchyTab.js';

test('Stage 2: formatDisplayPhone and formatCallPhoneDisplay preserve masked server values and handle empty phone', () => {
  assert.equal(isMaskedPhoneValue('***'), true);
  assert.equal(isMaskedPhoneValue('0912***6789'), true);
  assert.equal(isMaskedPhoneValue('09121234567'), false);

  assert.equal(formatDisplayPhone('***'), '***');
  assert.equal(formatDisplayPhone('0912***6789'), '0912***6789');
  assert.equal(formatDisplayPhone('989123456789'), '09123456789');
  assert.equal(formatCallPhoneDisplay(''), 'شماره دریافت نشد');
  assert.equal(formatCallPhoneDisplay('989123456789'), '09123456789');
  assert.equal(formatCallPhoneDisplay('***'), '***');
});

test('Stage 2: operator call card visibly shows LTR caller phone for known, unknown, masked and empty callers', () => {
  const knownHtml = renderOperatorCardHtml({
    phone: '989123456789',
    displayPhone: '09123456789',
    name: 'سارا محمدی',
    primaryReason: { key: 'pbx_missed', bucket: 'pbx_missed', label: 'بی‌پاسخ', tone: 'bad', text: 'تماس ورودی بی‌پاسخ' },
    reasons: [],
    profile: null,
  });
  assert.match(knownHtml, /سارا محمدی/);
  assert.match(knownHtml, /<bdi dir="ltr" class="bidi-phone">09123456789<\/bdi>/);
  assert.match(knownHtml, /tel:09123456789/);

  const unknownHtml = renderOperatorCardHtml({
    phone: '989351112233',
    displayPhone: '09351112233',
    name: 'شماره ناشناس',
    primaryReason: { key: 'pbx_missed', bucket: 'pbx_missed', label: 'بی‌پاسخ', tone: 'bad', text: 'تماس ورودی بی‌پاسخ' },
    reasons: [],
    profile: null,
  });
  assert.match(unknownHtml, /ناشناس · <bdi dir="ltr" class="bidi-phone">09351112233<\/bdi>/);

  const maskedHtml = renderOperatorCardHtml({
    phone: '***',
    displayPhone: '***',
    name: 'مشتری',
    primaryReason: { key: 'pbx_missed', bucket: 'pbx_missed', label: 'بی‌پاسخ', tone: 'bad', text: 'تماس ورودی' },
    reasons: [],
    profile: null,
  });
  assert.match(maskedHtml, /<bdi dir="ltr" class="bidi-phone">\*\*\*<\/bdi>/);
  assert.doesNotMatch(maskedHtml, /href="tel:/);

  const emptyHtml = renderOperatorCardHtml({
    phone: '',
    displayPhone: '',
    name: 'شماره ناشناس',
    primaryReason: { key: 'pbx_missed', bucket: 'pbx_missed', label: 'بی‌پاسخ', tone: 'bad', text: 'تماس ورودی' },
    reasons: [],
    profile: null,
  });
  assert.match(emptyHtml, /ناشناس · <bdi dir="ltr" class="bidi-phone">شماره دریافت نشد<\/bdi>/);
  assert.doesNotMatch(emptyHtml, /href="tel:/);
});

test('Stage 2: recent call card and telefonchy tab show formatted LTR phone or fallbacks', () => {
  const recentHtml = renderRecentCallCardHtml({
    direction: 'inbound',
    customerName: 'ناشناس',
    phone: '989120001122',
    operator: 'مینا',
    date: '1405/09/10',
    time: '12:30',
    topic: 'پیگیری',
    result: 'بی‌پاسخ',
    summary: '',
  });
  assert.match(recentHtml, /ناشناس · <bdi dir="ltr" class="bidi-phone">09120001122<\/bdi>/);

  const tf = renderTelefonchyTabHtml([
    { id: 'c1', phone: '989121112222', direction: 'inbound', missed: true, date: '1405/09/10', time: '10:00' },
    { id: 'c2', phone: '', direction: 'inbound', missed: true, date: '1405/09/10', time: '10:05' },
  ], {}, []);
  assert.match(tf.html, /ناشناس · <bdi dir="ltr" class="bidi-phone">09121112222<\/bdi>/);
  assert.match(tf.html, /شماره دریافت نشد/);
});
