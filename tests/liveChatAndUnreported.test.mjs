import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pr-'));const port=4300+Math.floor(Math.random()*400);
const pw={admin:'AdminSecret!2026x',accountant:'AccountSecret!2026x',staff:'StaffSecret!2026xy',viewer:'ViewerSecret!2026xy'};
const em={admin:'admin@t.local',accountant:'acc@t.local',staff:'staff@t.local',viewer:'view@t.local'};
const c=spawn(process.execPath,['server/server.mjs'],{cwd:path.resolve(path.dirname(new URL(import.meta.url).pathname),'..'),env:{...process.env,DATA_DIR:dir,PORT:String(port),JWT_SECRET:'x'.repeat(40),ADMIN_EMAIL:em.admin,ADMIN_PASSWORD:pw.admin,ACCOUNTANT_EMAIL:em.accountant,ACCOUNTANT_PASSWORD:pw.accountant,STAFF_EMAIL:em.staff,STAFF_PASSWORD:pw.staff,VIEWER_EMAIL:em.viewer,VIEWER_PASSWORD:pw.viewer},stdio:'ignore'});
await new Promise(r=>setTimeout(r,2000));
process.on('exit',()=>c.kill());
const B=`http://127.0.0.1:${port}`;const tok={};
for(const r of Object.keys(pw)){const x=await fetch(B+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:em[r],password:pw[r]})});const j=await x.json();tok[r]=j.token||j.accessToken;console.log('login',r,x.status,Object.keys(j).join(','));}


const H=(r)=>({authorization:'Bearer '+tok[r],'content-type':'application/json'});
test('رویداد چت به کارمند می‌رسد و unreported برای بیننده ۴۰۳ است', async () => {
  const snap=await (await fetch(B+'/api/v1/sync/snapshot',{headers:H('admin')})).json();
  const pp=snap.privatePart||{};
  const tc=pp.teamChat||{channels:[],messages:[],dms:[]};
  tc.messages=[...(tc.messages||[]),{id:'msg_t1',channelId:'general',sender:'مدیر',body:'سلام تست پیام',createdAt:Date.now()}];
  const put=await fetch(B+'/api/v1/sync/snapshot',{method:'PUT',headers:H('admin'),body:JSON.stringify({publicPart:snap.publicPart||{},privatePart:{...pp,teamChat:tc},baseRev:snap.rev})});
  assert.equal(put.status,200);
  const ev=await (await fetch(B+'/api/v1/live/events?after=0',{headers:H('staff')})).json();
  assert.equal(ev.items.filter(e=>e.type==='chat').length,1);
  assert.equal(ev.items[0].chat.preview,'سلام تست پیام');
  const ua=await fetch(B+'/api/v1/live/unreported',{headers:H('staff')});
  assert.equal(ua.status,200);
  const ub=await fetch(B+'/api/v1/live/unreported',{headers:H('viewer')});
  assert.equal(ub.status,403);
  c.kill();
});
