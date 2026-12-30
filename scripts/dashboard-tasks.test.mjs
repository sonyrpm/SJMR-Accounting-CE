import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function load(file, deps = {}) {
  const module = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root,file),"utf8"), { fileName: file + (file.endsWith(".mjs") ? ".ts" : ""), compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(compiled, { module, exports: module.exports, require: name => deps[name] || {}, Intl, Date, console, TextEncoder, TextDecoder, crypto: globalThis.crypto, btoa, atob, setTimeout, clearTimeout }, { filename: file });
  return module.exports;
}
const reminders = load("src/lib/dashboard-reminders.ts");
const periods = load("src/lib/vat-periods.ts", { "./dashboard-reminders.ts": reminders });
const schema = load("desktop/feature-schema.mjs");
const appDb = load("src/lib/app-db.ts");
const money = load("src/lib/money.ts");

test("calendar reminders retain the original day through month-end and leap years", () => {
  assert.equal(reminders.wallToIso("2026-10-15T09:00","Asia/Dubai"),"2026-10-15T05:00:00.000Z");
  assert.equal(reminders.nextReminder("2026-01-31T09:00","Asia/Dubai","monthly","2026-01-31T06:00:00Z"),"2026-02-28T05:00:00.000Z");
  assert.equal(reminders.nextReminder("2026-01-31T09:00","Asia/Dubai","monthly","2026-02-28T06:00:00Z"),"2026-03-31T05:00:00.000Z");
  assert.equal(reminders.nextReminder("2024-02-29T09:00","Asia/Dubai","yearly","2027-03-01T00:00:00Z"),"2028-02-29T05:00:00.000Z");
  assert.equal(reminders.nextReminder("2026-10-01T09:00","Asia/Dubai","daily","2026-10-15T06:00:00Z"),"2026-10-16T05:00:00.000Z");
  assert.equal(reminders.nextReminder("2026-10-01T09:00","Asia/Dubai","none","2026-10-15T06:00:00Z"),null);
});

test("invalid times and DST gaps are rejected; daily reminders keep local time", () => {
  assert.throws(() => reminders.wallToIso("2026-02-30T09:00","UTC"));
  assert.throws(() => reminders.wallToIso("2026-10-15T24:00","UTC"));
  assert.throws(() => reminders.wallToIso("2026-10-15T09:00","not/a-zone"));
  assert.throws(() => reminders.wallToIso("2026-03-08T02:30","America/New_York"));
  assert.equal(reminders.nextReminder("2026-03-07T09:00","America/New_York","daily","2026-03-07T15:00:00Z"),"2026-03-08T13:00:00.000Z");
  assert.equal(reminders.reminderPrefs("null").popup,true);
  assert.equal(reminders.reminderPrefs({rows:99,sound:false}).rows,12);
  assert.equal(reminders.reminderPrefs({sound:false}).sound,false);
});

test("quarter cycles roll over from the configured previous period, not necessarily January", () => {
  const config = periods.vatPeriodConfig({ ...periods.defaultVatPeriods("2026-10-15"), anchorFrom:"2026-02-01",months:3 });
  let p = periods.quarterPeriods(config,"2026-10-15");
  assert.equal(p.current.from,"2026-08-01"); assert.equal(p.current.to,"2026-10-31");
  assert.equal(p.previous.from,"2026-05-01"); assert.equal(p.previous.to,"2026-07-31");
  p = periods.quarterPeriods(config,"2026-11-01");
  assert.equal(p.current.from,"2026-11-01"); assert.equal(p.previous.to,"2026-10-31");
  assert.equal(p.previous.due,"2026-11-28");
  assert.equal(periods.pendingPeriods(config,"2026-11-01").length,4);
  config.months=1;
  assert.equal(periods.quarterPeriods(config,"2026-03-01").previous.to,"2026-02-28");
  config.months=12;
  assert.equal(periods.quarterPeriods(config,"2027-02-01").previous.to,"2027-01-31");
});

test("manual dates, due-date overrides, and zero-day offsets are kept; overlaps are rejected", () => {
  const cfg = periods.vatPeriodConfig({auto:false,currentFrom:"2026-10-15",currentTo:"2026-12-20",previousFrom:"2026-07-01",previousTo:"2026-10-14",dueDays:0,dueOverrides:{"2026-07-01_2026-10-14":"2026-11-16"}});
  const p=periods.quarterPeriods(cfg,"2026-10-15"); assert.equal(p.current.due,"2026-12-20"); assert.equal(p.previous.due,"2026-11-16");
  cfg.previousTo="2026-10-15"; assert.throws(() => periods.quarterPeriods(cfg,"2026-10-15"));
  assert.equal(periods.vatPeriodConfig("null").months,3);
  // Fix 913: the next pair keeps the pattern, also for manual dates and a due date of its own
  const m=periods.vatPeriodConfig({auto:false,currentFrom:"2026-11-01",currentTo:"2027-01-31",previousFrom:"2026-08-01",previousTo:"2026-10-31",dueOverrides:{"2027-02-01_2027-04-30":"2027-05-30"}});
  const n=periods.nextPeriods(m,periods.quarterPeriods(m,"2026-12-25"));assert.equal(n.previous.key,"2026-11-01_2027-01-31");assert.equal(n.current.key,"2027-02-01_2027-04-30");assert.equal(n.current.due,"2027-05-30");assert.equal(m.moveWhenPaid,true);assert.equal(periods.vatPeriodConfig({moveWhenPaid:false}).moveWhenPaid,false);
});

async function service(t) {
  const db=new PGlite(); t.after(() => db.close());
  const sql={query:async(q,p=[]) => (await db.query(q,p)).rows};
  await schema.ensureDashboardTaskTables(sql);
  const state={regime:"AE",amount:123.45, hidden:false, lan:false, audits:[]};
  await sql.query("create table settings (id text primary key, hi_sec_pin text, hide_delete_buttons boolean)");
  const password = load("src/lib/password.ts");
  await sql.query("insert into settings values ('company',$1,false)", [await password.hashPassword("test-pin")]);
  const permissions = { ADMIN:true, ACCOUNTANT:true, VIEWER:false, SALES:false, SUPERADMIN:true };
  const staff = userId => ({ user_id:userId,name:userId,role:userId.split(":")[0],permissions:{}, is_active:!userId.includes("disabled") });
  const hasPerm=(p,module,action,role) => role==="SUPERADMIN" || role==="ADMIN" || (role==="ACCOUNTANT" && module==="reports");
  const createLocalFn=() => ({middleware(){return this;},validator(fn){this.validate=fn;return this;},handler(fn){const validate=this.validate;return input=>fn({...input,data:validate?validate(input?.data):input?.data});}});
  const uae=()=>{if(state.regime!=="AE")throw Error("UAE only");};
  const staffDeps = {ensureStaff:async(s,u)=>{if(!u)throw Error("Sign in");return staff(u);},requireModule:async(s,u,m,a)=>{const who=staff(u);if(!permissions[who.role]||!hasPerm({},m,a,who.role))throw Error("Permission denied");return who;},writeAudit:async(s,who,event)=>state.audits.push(event)};
  const hiSec = load("src/lib/server/hi-sec.ts", {
    "@/lib/local-fn":{createLocalFn}, "@/lib/app-db":appDb, "@/lib/auth/middleware":{authMiddleware:{}},
    "@/lib/password":password, "@/lib/permissions":{hasPerm}, "@/lib/staff":staffDeps,
    "@/lib/hi-sec-pin":load("src/lib/hi-sec-pin.ts"),
    "@/lib/lan-sql":{isLanSql:()=>state.lan,verifyLanHiSec:async pin=>({ok:pin==="test-pin",error:"Wrong Hi-Sec PIN"})},
  });
  const api=load("src/lib/server/dashboard-tasks.ts",{
    "@/lib/local-fn":{createLocalFn},"@/lib/auth/middleware":{authMiddleware:{}},
    "@/lib/app-db":{...appDb,appSql:async()=>sql},"@/lib/ids":{nid:randomUUID},"@/lib/schema-ready":{sqlScope:s=>s},
    "@/lib/staff":staffDeps, "./hi-sec":hiSec,
    "@/lib/permissions":{hasPerm},"@/lib/tax/uae-only":{assertUaeBooks:uae,uaeBooksProblem:()=>state.regime==="AE"?"":"UAE only"},
    "../../../desktop/feature-schema.mjs":schema,"@/lib/dashboard-reminders":reminders,"@/lib/vat-periods":periods,"@/lib/money":money,
    "./vat201":{vat201Report:async()=>({a7:state.amount,review:[],company:{vat_trn:"100000000000001"}})},
  });
  const call=(name,data,user="ADMIN:one")=>api[name]({data,context:{userId:user}});
  return {db,sql,state,call};
}

test("personal reminders persist, isolate owners, finish once and preserve an advanced recurrence on label edits", async t => {
  const {call,sql}=await service(t);
  const wall=reminders.wallTime(Date.now()-3600000,"Asia/Dubai");
  const r=await call("saveDashboardReminder",{id:"personal",title:"Bank transfer",anchorWall:wall,timeZone:"Asia/Dubai",repeat:"monthly"});
  assert.equal((await call("listDashboardReminders",undefined,"VIEWER:other")).reminders.length,0);
  await assert.rejects(call("removeDashboardReminder",{id:r.id,version:r.version},"VIEWER:other"));
  const alert=await call("pollDashboardAlerts"); assert.equal(alert.alerts.length,1);
  assert.equal((await call("pollDashboardAlerts")).alerts.length,0);
  const result=await call("finishDashboardReminder",{id:r.id,dueAt:r.dueAt,version:r.version}); assert.ok(Date.parse(result.next)>Date.now());
  await assert.rejects(call("finishDashboardReminder",{id:r.id,dueAt:r.dueAt,version:r.version}));
  let next=(await call("listDashboardReminders")).reminders[0];
  next=await call("saveDashboardReminder",{...next,title:"Bank transfer updated"});
  assert.equal(next.dueAt,result.next);
  assert.equal((await sql.query("select * from dashboard_reminder_events")).length,1);
  assert.equal((await call("listDashboardReminders")).history.length,1);
});

test("one-off finishing, alert preferences and more than 50 overdue reminders do not starve later alerts", async t => {
  const {call,sql}=await service(t);
  const wall=reminders.wallTime(Date.now()-3600000,"UTC");
  const r=await call("saveDashboardReminder",{id:"once",title:"Once",anchorWall:wall,timeZone:"UTC",repeat:"none"});
  await call("saveDashboardReminderPrefs",{popup:false,sound:false,rows:4,showFinished:true});
  assert.equal((await call("pollDashboardAlerts")).alerts.length,0);
  await call("saveDashboardReminderPrefs",{popup:true,sound:false,rows:4,showFinished:true});
  assert.equal((await call("pollDashboardAlerts")).alerts.length,1);
  await call("finishDashboardReminder",{id:r.id,dueAt:r.dueAt,version:r.version});
  assert.equal((await call("listDashboardReminders")).reminders[0].done,true);
  for(let n=0;n<55;n++) await sql.query("insert into dashboard_reminders (id,owner_id,title,anchor_wall,time_zone,due_at) values ($1,'ADMIN:one','Due',$2,'UTC',$3)",["bulk"+n,wall,reminders.wallToIso(wall,"UTC")]);
  let count=0;
  for(let n=0;n<8;n++)count+=(await call("pollDashboardAlerts")).alerts.length;
  assert.equal(count,55);
});

test("VAT tracking zeroes the card only, preserves the snapshot, detects changed books and can reopen", async t => {
  const {call,state,sql}=await service(t);
  const initial=await call("getDashboardVatQuarters");
  assert.equal(initial.previous.amount,123.45);
  await assert.rejects(call("markDashboardVatSubmitted",{periodKey:initial.current.key,confirmed:true}));
  await call("markDashboardVatSubmitted",{periodKey:initial.previous.key,confirmed:true,reference:"FTA-123"});
  // Fix 913: a finished period makes room for the next pair, with its record and warnings below
  const moved=await call("getDashboardVatQuarters");
  assert.equal(moved.finished.key,initial.previous.key);assert.equal(moved.finished.submitted.reference,"FTA-123");assert.equal(moved.previous.key,initial.current.key);assert.equal(moved.previous.amount,123.45);assert.equal(moved.previous.submitted,null);
  assert.equal(moved.current.from,reminders.shiftDays(initial.current.to,1));assert.equal(moved.current.to,reminders.shiftDays(reminders.shiftMonths(moved.current.from,3),-1));assert.equal(moved.current.due,reminders.shiftDays(moved.current.to,28));
  await assert.rejects(call("markDashboardVatSubmitted",{periodKey:moved.previous.key,confirmed:true}),/completed/);
  await call("saveDashboardVatPeriods",{...moved.config,moveWhenPaid:false});
  const filed=await call("getDashboardVatQuarters");assert.equal(filed.finished,null);assert.equal(filed.previous.key,initial.previous.key);assert.equal(filed.previous.amount,0);assert.equal(filed.previous.submitted.amount,123.45);assert.equal(filed.previous.submitted.reference,"FTA-123");
  state.amount=200;
  assert.equal((await call("getDashboardVatQuarters")).previous.changedAfterSubmission,true);
  await call("saveDashboardVatPeriods",{...moved.config,moveWhenPaid:true});assert.equal((await call("getDashboardVatQuarters")).finished.changedAfterSubmission,true);
  await call("markDashboardVatSubmitted",{periodKey:initial.previous.key,confirmed:true,reopen:true});
  const back=await call("getDashboardVatQuarters");assert.equal(back.finished,null);assert.equal(back.previous.key,initial.previous.key);assert.equal(back.previous.amount,200);
  assert.equal((await sql.query("select * from dashboard_vat_submissions")).length,1);
});

test("VAT operations reject other countries and roles; reminder privacy is independent of reporting access", async t => {
  const {call,state}=await service(t);
  for(const user of ["SALES:one","VIEWER:one"]){
    await assert.rejects(call("getDashboardVatQuarters",undefined,user),/Permission/);
    await assert.rejects(call("saveDashboardVatPeriods",periods.defaultVatPeriods(),user),/Permission/);
    await call("listDashboardReminders",undefined,user);
  }
  await call("getDashboardVatQuarters",undefined,"ACCOUNTANT:one");
  await assert.rejects(call("saveDashboardVatPeriods",periods.defaultVatPeriods(),"ACCOUNTANT:one"),/Permission/);
  await call("getDashboardVatQuarters",undefined,"SUPERADMIN:main");
  state.regime="IN";
  await assert.rejects(call("getDashboardVatQuarters"),/UAE only/);
  await assert.rejects(call("saveDashboardVatPeriods",periods.defaultVatPeriods()),/UAE only/);
  assert.equal((await call("pollDashboardAlerts")).alerts.length,0);
});

test("empty background alert polls do not schedule folder backups; real changes still do", async () => {
  let backups=0, remote=false, value={alerts:[]};
  const run=load("src/lib/local-fn.ts",{
    "@/lib/local-session":{peekLocalUserId:()=>"owner"},
    "@/lib/local-backup":{scheduleFolderBackup:()=>{backups++;}},
    "@/lib/super-admin-security":{assertSuperAdminSession:async()=>{}},
    "@/lib/save-queue":{saveQueue:{enqueue:fn=>fn(),isNestedNext:()=>false}},
    "@/lib/save-dedupe":{coalesceSave:(_key,start)=>start(),saveKey:()=>"",newSaveRequestId:()=>"test-request-0000000001"},
    "@/lib/server-fn-core":{makeFnFactory:config=>config.run},
    "@/lib/books-changed":{announceBooksChanged:()=>{}},
    "@/lib/server-fn-client":{callOnMainPc:async()=>({handled:remote,value})},
  }).createLocalFn;
  for(const handled of [false,true]) {
    remote=handled; value={alerts:[]};
    await run({name:"dashboard-tasks.pollDashboardAlerts",method:"POST",serial:true},undefined,async()=>value);
    assert.equal(backups,handled?2:0);
    value={alerts:[{key:"new"}]};
    await run({name:"dashboard-tasks.pollDashboardAlerts",method:"POST",serial:true},undefined,async()=>value);
    await run({name:"sales.saveInvoice",method:"POST",serial:true},undefined,async()=>({ok:true}));
    assert.equal(backups,handled?4:2);
  }
});


test("reminder horizon partitions active rows once, retains overdue repeats, and sorts chronologically", () => {
  const now = Date.parse("2026-10-17T05:00:00Z");
  const row = (id, offset, repeat="none", done=false) => ({id,title:id,dueAt:new Date(now+offset).toISOString(),repeat,done});
  const day=86400000;
  const rows=[row("later",8*day),row("repeatLater",9*day,"monthly"),row("edge",7*day),row("overdue",-day,"daily"),row("soon",day),row("done",0,"none",true)];
  const groups=reminders.groupReminders(rows,7,now);
  assert.deepEqual(Array.from(groups.upcoming,r=>r.id),["overdue","soon","edge"]);
  assert.deepEqual(Array.from(groups.later,r=>r.id),["later"]);
  assert.deepEqual(Array.from(groups.recurring,r=>r.id),["repeatLater"]);
  assert.equal(Object.values(reminders.groupReminders(rows,30,now)).flat().length,5);
  assert.equal(reminders.groupReminders(rows,1,now).upcoming.length,2);
  assert.equal(rows[0].id,"later", "does not mutate query results");
  assert.equal(reminders.compactReminderTime("2026-10-17T05:00:00Z","Asia/Dubai"),"17 Oct 09:00");
});

test("upcoming preference defaults, validates, persists and remains personal without muting alerts", async t => {
  for(const raw of [undefined,null,"bad",{}, {upcomingDays:Infinity}]) assert.equal(reminders.reminderPrefs(raw).upcomingDays,7);
  assert.equal(reminders.reminderPrefs({upcomingDays:0}).upcomingDays,1);
  assert.equal(reminders.reminderPrefs({upcomingDays:999}).upcomingDays,365);
  assert.equal(reminders.reminderPrefs({upcomingDays:8.6}).upcomingDays,9);
  const {call}=await service(t);
  await call("saveDashboardReminderPrefs",{upcomingDays:2,showFinished:true});
  assert.equal((await call("listDashboardReminders")).prefs.upcomingDays,2);
  assert.equal((await call("listDashboardReminders",undefined,"ADMIN:other")).prefs.upcomingDays,7);
  const wall=reminders.wallTime(Date.now()-3600000,"UTC");
  await call("saveDashboardReminder",{id:"due",title:"Due",anchorWall:wall,timeZone:"UTC",repeat:"daily"});
  assert.equal((await call("pollDashboardAlerts")).alerts.length,1);
});

test("clear completed requires real Hi-Sec, isolates owners and preserves active recurring schedules", async t => {
  const {call,sql,state}=await service(t);
  const wall=reminders.wallTime(Date.now()-3600000,"UTC");
  for(const [id,repeat,user] of [["once","none","ADMIN:one"],["repeat","daily","ADMIN:one"],["other","none","ADMIN:other"]]) {
    const r=await call("saveDashboardReminder",{id,title:id,anchorWall:wall,timeZone:"UTC",repeat},user);
    await call("finishDashboardReminder",{id:r.id,version:r.version,dueAt:r.dueAt},user);
  }
  for(let n=0;n<31;n++) await sql.query("insert into dashboard_reminder_events (id,reminder_id,owner_id,due_at) values ($1,'once','ADMIN:one',$2)",["old-event-"+n,new Date(Date.now()-(n+2)*86400000).toISOString()]);
  assert.equal((await call("listDashboardReminders")).historyCount,33);
  assert.equal((await call("listDashboardReminders")).history.length,30);
  const otherCompany=await service(t);
  const separate=await otherCompany.call("saveDashboardReminder",{id:"separate-company",title:"Keep in other company",anchorWall:wall,timeZone:"UTC",repeat:"none"});
  await otherCompany.call("finishDashboardReminder",{id:separate.id,version:separate.version,dueAt:separate.dueAt});
  const before=(await call("listDashboardReminders")).reminders.find(r=>r.id==="repeat");
  for(const pin of ["","wrong"]) await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:pin}),/Wrong Hi-Sec/);
  for(const user of ["VIEWER:one","SALES:one"]) await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"},user),/Delete Access/);
  await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"},"ADMIN:disabled"),/disabled/);
  await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"},""),/Sign in/);
  await sql.query("update settings set hide_delete_buttons=true");
  await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"}),/Delete is switched off/);
  await sql.query("update settings set hide_delete_buttons=false");
  state.lan=true;
  await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"wrong"}),/Wrong Hi-Sec/);
  assert.equal((await call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"})).cleared,33);
  const after=await call("listDashboardReminders");
  assert.equal(after.historyCount,0); assert.equal(after.history.length,0);
  assert.equal(after.reminders.some(r=>r.id==="once"),false);
  assert.equal(after.reminders.find(r=>r.id==="repeat").dueAt,before.dueAt);
  assert.equal(after.reminders.find(r=>r.id==="repeat").version,before.version);
  assert.equal((await call("listDashboardReminders",undefined,"ADMIN:other")).historyCount,1);
  assert.equal((await otherCompany.call("listDashboardReminders")).historyCount,1);
  assert.equal(state.audits.at(-1).action,"CLEAR_COMPLETED_REMINDERS");
  assert.equal((await call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"})).cleared,0);
  await sql.query("update settings set hide_delete_buttons=true");
  await call("clearCompletedDashboardReminders",{hiSecPin:""},"SUPERADMIN:main");
});

test("clear history rolls back when its audit cannot be saved", async t => {
  const {call,sql,state}=await service(t);
  const r=await call("saveDashboardReminder",{id:"rollback",title:"Keep",anchorWall:reminders.wallTime(Date.now(),"UTC"),timeZone:"UTC",repeat:"none"});
  await call("finishDashboardReminder",{id:r.id,version:r.version,dueAt:r.dueAt});
  state.audits.push=()=>{throw Error("Audit unavailable");};
  await assert.rejects(call("clearCompletedDashboardReminders",{hiSecPin:"test-pin"}),/Audit unavailable/);
  assert.equal((await call("listDashboardReminders")).historyCount,1);
  assert.equal((await sql.query("select deleted_at from dashboard_reminders where id='rollback'"))[0].deleted_at,null);
});


test("the real card renders four groups, compact due rows and completed clearing; preferences expose the horizon", () => {
  const ui=load("src/components/ui.tsx", {react:React,"react/jsx-runtime":jsx,"react-dom":{},"@/lib/utils":{cn:(...v)=>v.filter(Boolean).join(" ")}});
  const now=Date.now();
  const row=(id,days,repeat="none")=>({id,title:id,note:"Saved note",dueAt:new Date(now+days*86400000).toISOString(),timeZone:"Asia/Dubai",repeat,done:false,version:1});
  const data={now:new Date(now).toISOString(),reminders:[row("Upcoming title",1),row("Later title",15),row("Recurring title",20,"monthly")],history:[{id:"done",title:"Completed title",completedAt:new Date(now).toISOString()}],historyCount:42,prefs:{...reminders.DEFAULT_REMINDER_PREFS,showFinished:true}};
  const api=load("src/components/dashboard-reminders.tsx",{react:React,"react/jsx-runtime":jsx,"@tanstack/react-query":{useQuery:()=>({data,dataUpdatedAt:now}),useQueryClient:()=>({})},"@/lib/dashboard-reminders":reminders,"@/components/ui":ui});
  const html=renderToStaticMarkup(React.createElement(api.DashboardReminders));
  assert.ok(html.includes("Due &amp; Upcoming")); assert.ok(html.includes("Later · One-time (1)"));
  assert.ok(html.includes("Recurring · Later (1)")); assert.ok(html.includes("Completed (42)"));
  assert.ok(html.includes("Clear completed")); assert.ok(html.includes("Next 7 days"));
  const main=html.split("<details")[0];
  assert.ok(main.includes("Upcoming title")); assert.ok(!main.includes("Later title")); assert.ok(!main.includes("Recurring title"));
  assert.ok(!main.includes("<p class=\"mt-1"), "the old stacked metadata is gone");
  const settings=renderToStaticMarkup(React.createElement(api.ReminderPreferences,{prefs:data.prefs,onSave:()=>{},busy:false}));
  assert.ok(settings.includes("Upcoming window (days, 1–365)"));
  data.prefs.showFinished=false;
  assert.ok(!renderToStaticMarkup(React.createElement(api.DashboardReminders)).includes("Completed (42)"));
});
