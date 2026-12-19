import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');

function checkKotlinBalance(code) {
  let i = 0;
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"') {
      if (code.slice(i, i + 3) === '"""') {
        i += 3;
        while (i < n && code.slice(i, i + 3) !== '"""') i++;
        i += 3;
      } else {
        i++;
        while (i < n && code[i] !== '"') {
          if (code[i] === '\\') i += 2;
          else i++;
        }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      i++;
      if (code[i] === '\\') i += 2;
      else i++;
      if (code[i] === "'") i++;
      continue;
    }
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
    i++;
  }
  return { braces, parens, brackets, ok: braces === 0 && parens === 0 && brackets === 0 };
}

const TOUCHED_KT = [
  'app/src/main/java/com/example/live/LiveModels.kt',
  'app/src/main/java/com/example/live/LiveApiClient.kt',
  'app/src/main/java/com/example/live/LiveNotifications.kt',
  'app/src/main/java/com/example/live/CallMonitorService.kt',
  'app/src/main/java/com/example/MainActivity.kt',
  'app/src/main/java/com/example/ui/EmperorApp.kt',
  'app/src/main/java/com/example/ui/EmperorWebView.kt',
];

test('All modified Android Kotlin files are structurally balanced with zero Log calls', () => {
  for (const rel of TOUCHED_KT) {
    const src = read(rel);
    const bal = checkKotlinBalance(src);
    assert.equal(bal.ok, true, `${rel} unbalanced: ${JSON.stringify(bal)}`);
    assert.equal(/\bLog\.[dvieaw]\s*\(/.test(src), false, `${rel} must not call Android Log.*`);
  }
});

test('LiveModels parses chat events, unreported calls, dedups reminders, and preserves outbound direction', () => {
  const models = read('app/src/main/java/com/example/live/LiveModels.kt');
  assert.ok(models.includes('data class LiveChatEvent'));
  assert.ok(models.includes('data class LiveUnreportedCall'));
  assert.ok(models.includes('if (type == "chat")'));
  assert.ok(models.includes('fun parseUnreportedJson(body: String)'));
  assert.ok(models.includes('fun shouldNotifyUnreported('));
  assert.ok(models.includes('if (payload.direction == "outbound") "outbound" else "inbound"'));
});

test('LiveApiClient fetches /api/v1/live/unreported over same-origin requestGet', () => {
  const api = read('app/src/main/java/com/example/live/LiveApiClient.kt');
  assert.ok(api.includes('suspend fun fetchUnreported()'));
  assert.ok(api.includes('/api/v1/live/unreported'));
  assert.ok(api.includes('LiveHelpers.parseUnreportedJson'));
});

test('LiveNotifications defines dedicated chat and unreported channels and builders', () => {
  const notif = read('app/src/main/java/com/example/live/LiveNotifications.kt');
  assert.ok(notif.includes('const val CHANNEL_CHAT = "live_chat_messages"'));
  assert.ok(notif.includes('const val CHANNEL_UNREPORTED = "live_unreported_calls"'));
  assert.ok(notif.includes('fun showChatNotification('));
  assert.ok(notif.includes('fun showUnreportedSummaryNotification('));
  assert.ok(notif.includes('پیام خصوصی از'));
  assert.ok(notif.includes('تماس بدون گزارش'));
});

test('CallMonitorService avoids cold-connect chat spam and stops unreported polling quietly on 403', () => {
  const svc = read('app/src/main/java/com/example/live/CallMonitorService.kt');
  assert.ok(svc.includes('prevAfter > 0L && data.chatItems.isNotEmpty()'));
  assert.ok(svc.includes('seenChatIds'));
  assert.ok(svc.includes('notifiedUnreportedIds'));
  assert.ok(svc.includes('rememberBoundedId'));
  assert.ok(svc.includes('is LiveApiResult.Forbidden ->'));
  assert.ok(svc.includes('unreportedJob?.cancel()'));
});

test('Notification tap deep links allowlist chat and unreported and route cleanly in web app.js', () => {
  assert.ok(read('app/src/main/java/com/example/MainActivity.kt').includes('ACTION_OPEN_CHAT'));
  assert.ok(read('app/src/main/java/com/example/MainActivity.kt').includes('ACTION_OPEN_UNREPORTED'));
  assert.ok(read('app/src/main/java/com/example/ui/EmperorWebView.kt').includes('act == "chat" || act == "unreported"'));

  const appSrc = read('web/src/app.js');
  assert.ok(appSrc.includes("if(raw==='chat')return ctx.actions.openTeamChat?.()"));
  assert.ok(appSrc.includes("if(raw==='unreported')return navigate('crm')"));
});
