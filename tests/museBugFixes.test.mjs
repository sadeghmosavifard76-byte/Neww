/**
 * تست‌های رگرسیون مصنوعی برای باگ‌های گزارش میوز (بدون داده واقعی)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { formatDurationHoursFa } from '../web/src/core/orderWorkflow.js';
import { formatAmadastTrackingNotification } from '../web/src/services/amadastApi.js';
import { buildActiveRoleDisplayInfo } from '../web/src/modules/settingsHub.js';
import { renderListTab } from '../web/src/modules/customers.js';

test('Item 1: supplierDeliveryModal guards zero count labels', () => {
  const src = fs.readFileSync('web/src/modules/supplierDeliveryModal.js', 'utf8');
  assert.ok(src.includes('Number(ln.qtyDelivered) > 0'), 'wizard review must guard qtyDelivered > 0');
  assert.ok(src.includes('Number(ln.deliveredQty) > 0'), 'statement list must guard deliveredQty > 0');
});

test('Item 2: customerProfileModal persists to state.customers and guards shared phones, CSS uses flex scroll', () => {
  const src = fs.readFileSync('web/src/modules/customerProfileModal.js', 'utf8');
  assert.ok(src.includes('p.customerId && typeof ctx.store?.update === \'function\''), 'must update state.customers by customerId');
  assert.ok(src.includes('if (canonPhone && !p.sharedPhone)'), 'must not overwrite shared-phone crmRepo entry');
  assert.ok(src.includes('if (p.sharedPhone && !p.customerId)'), 'must guard shared-phone without customerId');

  const css = fs.readFileSync('web/styles/components.css', 'utf8');
  assert.ok(css.includes('.profile-dialog[open]'), 'profile dialog open flex rule must exist');
  assert.ok(css.includes('overscroll-behavior: contain'), 'profile dialog body must contain overscroll');
});

test('Item 3 & 4: contacts queue header matches filtered rows, crm cards shows shown/total, customers shows registeredCount', () => {
  const contactsSrc = fs.readFileSync('web/src/modules/contacts.js', 'utf8');
  assert.ok(contactsSrc.includes('صف پیگیری: <span id="op-queue-total-count">${faNumber(activeRows.length)}</span>'), 'queue header must show activeRows length');
  assert.ok(contactsSrc.includes('{ registeredCount }'), 'contacts must pass registeredCount to renderListTab');

  const crmSrc = fs.readFileSync('web/src/modules/crm.js', 'utf8');
  assert.ok(crmSrc.includes('faNumber(pagedCards.length)} از ${faNumber(visible.length)'), 'CRM cards header must clarify shown vs total');

  const built = renderListTab([], false, false, false, { registeredCount: 12 });
  assert.ok(built.html.includes('مشتریان ثبت‌شده: ۱۲'), 'customers subtitle must display exact registeredCount');
});

test('Item 5: formatDurationHoursFa carries 24 rounded hours cleanly into days', () => {
  assert.equal(formatDurationHoursFa(24), '۱ روز');
  assert.equal(formatDurationHoursFa(47.8), '۲ روز');
  assert.equal(formatDurationHoursFa(114), '۴ روز و ۱۸ ساعت');
  const packingSrc = fs.readFileSync('web/src/modules/packing.js', 'utf8');
  assert.ok(packingSrc.includes('در این مرحله:'), 'packing duration must clarify stage-time meaning');
});

test('Item 6: order codes use formatCodeFa without thousands commas and products tabs wrap', () => {
  const msg = formatAmadastTrackingNotification({ orderCode: '12345' });
  assert.ok(msg.includes('۱۲۳۴۵'), `expected Persian digits without comma, got: ${msg}`);
  assert.ok(!msg.includes('٬'), `order code must not contain thousands comma: ${msg}`);

  const regSrc = fs.readFileSync('web/src/modules/orderRegisterPage.js', 'utf8');
  assert.ok(regSrc.includes('formatCodeFa(orderObj.code)'), 'orderRegisterPage must use formatCodeFa');

  const notifSrc = fs.readFileSync('web/src/ui/notifCenter.js', 'utf8');
  assert.ok(notifSrc.includes('formatCodeFa(o.oc || o.code || \'\')'), 'notifCenter must use formatCodeFa');

  const css = fs.readFileSync('web/styles/components.css', 'utf8');
  const prodBlock = css.slice(css.indexOf('.prod-top-chips'), css.indexOf('.prod-insight-box'));
  assert.ok(prodBlock.includes('flex-wrap: wrap'), 'products top tabs must wrap cleanly on narrow viewports');
});

test('Item 7: connStatus guards recent sync against stale health/navigator offline flicker', () => {
  const src = fs.readFileSync('web/src/ui/connStatus.js', 'utf8');
  assert.ok(src.includes('recentlySynced'), 'connStatus must check recent successful sync timestamp');
  assert.ok(src.includes('hcOk || (authed && recentlySynced)'), 'connStatus must not flip offline immediately after sync');
});

test('Item 8: active role display helper flags mismatch between invited role and active role', () => {
  const okInfo = buildActiveRoleDisplayInfo(
    { role: 'operator', label: 'اپراتور فروش' },
    { invitedRole: 'operator' }
  );
  assert.equal(okInfo.roleMismatch, false);
  assert.equal(okInfo.warningText, '');

  const mismatchInfo = buildActiveRoleDisplayInfo(
    { role: 'operator', label: 'اپراتور فروش' },
    { invitedRole: 'accountant' }
  );
  assert.equal(mismatchInfo.roleMismatch, true);
  assert.ok(mismatchInfo.warningText.includes('accountant'));
  assert.ok(mismatchInfo.warningText.includes('اپراتور فروش'));
});
