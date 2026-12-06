import test from 'node:test';
import assert from 'node:assert/strict';

import {
  commsRepo,
  resolveContactInfo,
  addCommsItem,
  classifyCommsItem,
  addWorkSection,
  removeWorkSection,
  parseVCardText,
  importContactsList,
  parseSmsBackupXml,
  suggestWorkSection,
  buildUnifiedCommsFeed,
} from '../web/src/core/commsOrganizer.js';

test('vCard parser reads Persian Quoted-Printable contact names and resolves them on calls/SMS', () => {
  commsRepo.reset();
  // "رضا محمدی" in UTF-8 Quoted-Printable
  const vcf = [
    'BEGIN:VCARD',
    'VERSION:2.1',
    'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=D8=B1=D8=B6=D8=A7 =D9=85=D8=AD=D9=85=D8=AF=DB=8C',
    'TEL;CELL:09123456789',
    'END:VCARD',
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:سارا کریمی',
    'TEL:+989351112233',
    'END:VCARD',
  ].join('\n');

  const parsed = parseVCardText(vcf);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'رضا محمدی');
  assert.equal(parsed[0].phone, '989123456789');
  assert.equal(parsed[1].name, 'سارا کریمی');

  const count = importContactsList(parsed);
  assert.equal(count, 2);

  const info = resolveContactInfo('09123456789', null, null, commsRepo.getData());
  assert.equal(info.name, 'رضا محمدی');
  assert.equal(info.hasContactName, true);
  assert.equal(info.scope, 'work');
});

test('1-click Personal classification remembers contact rule and moves all messages from same phone', () => {
  commsRepo.reset();
  const item1 = addCommsItem({
    kind: 'sms',
    direction: 'inbound',
    phone: '09120001122',
    contactName: 'برادرم علی',
    body: 'سلام شب خونه هستی؟',
  });
  const item2 = addCommsItem({
    kind: 'call',
    direction: 'outbound',
    phone: '09120001122',
    body: 'تماس کوتاه',
  });

  // Default stays in work
  assert.equal(item1.scope, 'work');
  assert.equal(item2.scope, 'work');

  // 1-click move to personal
  classifyCommsItem(item1.id, {
    scope: 'personal',
    rememberContact: true,
    phone: item1.phone,
    contactName: 'برادرم علی',
  });

  const data = commsRepo.getData();
  assert.equal(data.contactBook['989120001122'].scope, 'personal');
  assert.equal(data.items.every((x) => x.scope === 'personal'), true);

  // Future message from same contact automatically goes to personal
  const item3 = addCommsItem({
    kind: 'sms',
    direction: 'inbound',
    phone: '09120001122',
    body: 'رسیدم',
  });
  assert.equal(item3.scope, 'personal');
  assert.equal(item3.contactName, 'برادرم علی');
});

test('Work sub-sections support auto-suggestion, custom section creation, and safe deletion', () => {
  commsRepo.reset();
  assert.equal(suggestWorkSection('کد رهگیری پست پیشتاز ارسال شد'), 'shipping');
  assert.equal(suggestWorkSection('مبلغ بیعانه واریز شد فاکتور'), 'finance');
  assert.equal(suggestWorkSection('چرم گاوی کارگاه آماده دوخت است'), 'suppliers');
  assert.equal(suggestWorkSection('درخواست تعویض سایز دارم'), 'support');

  const custom = addWorkSection('سفارش عمده', '🏢');
  assert.ok(custom && custom.id);

  const item = addCommsItem({
    kind: 'sms',
    direction: 'inbound',
    phone: '09198887766',
    contactName: 'فروشگاه پارسیان',
    body: 'لیست قیمت عمده',
    scope: 'work',
    workSection: custom.id,
  });
  assert.equal(item.workSection, custom.id);

  const removed = removeWorkSection(custom.id);
  assert.equal(removed, true);
  const after = commsRepo.getData().items.find((x) => x.id === item.id);
  assert.equal(after.workSection, 'sales');
});

test('SMS Backup XML parser imports inbound/outbound SMS and missed calls into unified feed', () => {
  commsRepo.reset();
  const xml = `
    <smses>
      <sms address="09121234567" body="سفارش من کی ارسال میشه؟" type="1" date="1730000000000" contact_name="مریم احمدی" />
      <sms address="09121234567" body="فردا با پست ارسال می‌شود" type="2" date="1730000060000" contact_name="مریم احمدی" />
      <call number="09359998877" type="3" duration="0" date="1730000120000" contact_name="(Unknown)" />
    </smses>
  `;
  const entries = parseSmsBackupXml(xml);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, 'sms');
  assert.equal(entries[0].direction, 'inbound');
  assert.equal(entries[1].direction, 'outbound');
  assert.equal(entries[2].kind, 'call');
  assert.equal(entries[2].missed, true);

  for (const e of entries) addCommsItem(e);
  const feed = buildUnifiedCommsFeed({ calls: [], customers: [], orders: [] }, { pbxCalls: [], cx: {} });
  assert.equal(feed.length, 3);
  assert.equal(feed.find((x) => x.body.includes('ارسال میشه')).workSection, 'shipping');
});
