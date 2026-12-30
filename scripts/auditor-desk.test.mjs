import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

const source = ts.transpileModule(fs.readFileSync(path.resolve(import.meta.dirname,"../src/components/auditor-desk.tsx"),"utf8"), { fileName:"auditor-desk.tsx", compilerOptions:{ module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX } }).outputText;
function nodes(v) { return Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" ? [v,...nodes(v.props?.children)] : []; }
function label(v) { return typeof v === "string" ? v : Array.isArray(v) ? v.map(label).join("") : v?.props ? label(v.props.children) : ""; }
function fixture() {
  const state=[],effects=[],events=new Map(); let cursor=0,initial=true,calls=0,resolve,reject,exported;
  const deps={
    react:{useState(value){const i=cursor++;if(!(i in state))state[i]=typeof value==="function"?value():value;return [state[i],value=>{state[i]=typeof value==="function"?value(state[i]):value;}];},useRef(value){const i=cursor++;return state[i]??={current:value};},useEffect(fn){if(initial)effects.push(fn);}},
    "@/components/list-column-resize":{ResizableListTable:"table"},
    "react/jsx-runtime":jsx,"@/components/ui":{Alert:"alert",Button:"button",Card:"section",Field:"label",Input:"input"},
    "@/components/report-home":{ReportHome:"reports"},"@/components/party-balance-fix-dialog":{PartyBalanceFixDialog:"party-fix"},"@/components/doc-ref-link":{DocRefLink:"doc-link",ReportDrill:"report-drill"},"@/lib/auditor-link":{auditFindingTarget:f=>f.type==="customer"?{mode:"drill",path:"/reports?tab=cust&customer="+f.id,windowKey:"k",title:"Open customer statement"}:{mode:"doc",kind:f.type}},
    "@/lib/use-app":{useApp:()=>({settings:{company_name:"Test",currency:"AED"},can:()=>true})},
    "@/lib/server/auditor":{runFullAudit:()=>{calls++;return new Promise((yes,no)=>{resolve=yes;reject=no;});}},
    "@/lib/report-export":{downloadExcel:async(name,sheets)=>{exported={name,sheets};},companyBlock:()=>"",reportShell:()=>"",printHtml:()=>{}},
    "@/lib/list-packs":{designSheet:(key,ids,grid,head)=>({name:head.name,headers:ids,rows:grid})},"@/lib/statement-layout":{escapeHtml:x=>x},"@/lib/resource-guard":{heavyJobBlocked:async()=>""},"@/lib/module-flags":{isModuleEnabled:()=>true},
    "@/lib/tax/party-tax":{packFeatures:()=>({partyState:false})},"@/lib/doc-window":{openAppPath:async()=>""},"@/lib/money":{money:n=>Math.round(n*100)/100},
  };
  const mod={exports:{}};
  vm.runInNewContext(source,{module:mod,exports:mod.exports,require:name=>{assert.ok(name in deps,name);return deps[name];},window:{addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)},URLSearchParams,Date,Error,console});
  const render=()=>{cursor=0;const tree=mod.exports.AuditorDesk({auditTrail:jsx.jsx("existing-trail",{})});if(initial){effects.forEach(fn=>fn());initial=false;}return tree;};
  const click=(tree,text)=>{const button=nodes(tree).find(n=>n.type==="button"&&label(n)===text);assert.ok(button,text);button.props.onClick();};
  return{render,click,get calls(){return calls;},resolve:value=>resolve(value),reject:error=>reject(error),get exported(){return exported;},changed:()=>events.get("sjmr-books-changed")()};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const result=(count=0)=>({generatedAt:"2026-10-16",scope:"All company transactions",status:"Review warnings",errors:0,warnings:count,incomplete:0,vouchers:1,lines:2,liveVouchers:1,debit:100,credit:100,difference:0,coverage:[],balances:[],journals:[],findings:Array.from({length:count},(_,i)=>({severity:"warning",check:"Check",type:"Invoice",id:String(i),reference:`INV-${i}`,detail:"Review"}))});
test("one click runs once, prevents overlapping runs and shows all findings through pagination/export",async()=>{
  const f=fixture();let tree=f.render();assert.equal(f.calls,0);f.click(tree,"Run Full Audit Check");f.click(tree,"Run Full Audit Check");await tick();assert.equal(f.calls,1);
  tree=f.render();assert.ok(nodes(tree).find(n=>n.type==="button"&&label(n)==="Checking transactions…").props.disabled);
  f.resolve(result(205));await tick();tree=f.render();
  assert.match(label(tree),/205 warnings/);assert.equal(nodes(tree).filter(n=>n.type==="doc-link").length,100);
  f.click(tree,"Export full report");await tick();assert.equal(f.exported.sheets.find(s=>s.name==="Findings").rows.length,205);
  f.click(tree,"Next");tree=f.render();assert.equal(nodes(tree).filter(n=>n.type==="doc-link").length,100);
  f.click(tree,"Audit Trail");assert.ok(nodes(f.render()).some(n=>n.type==="existing-trail"));
});
test("failed and invalidated requests never leave an old clean result on screen",async()=>{
  const f=fixture();f.click(f.render(),"Run Full Audit Check");await tick();f.reject(Error("Snapshot unavailable"));await tick();assert.match(label(f.render()),/Snapshot unavailable/);
  f.click(f.render(),"Run Full Audit Check");await tick();f.changed();f.resolve(result());await tick();assert.match(label(f.render()),/No check has been run/);
});

test("Party balance review rows open the customer statement in place from the Document column", async () => {
  const f = fixture(); let tree = f.render(); f.click(tree, "Run Full Audit Check"); await tick();
  const r = result(1); r.findings = [{ severity: "warning", check: "Party balance review", type: "customer", id: "c1", reference: "CL007", detail: "Stored balance 2525.02" }];
  f.resolve(r); await tick(); tree = f.render();
  const drill = nodes(tree).find(n => n.type === "report-drill");
  assert.ok(drill); assert.equal(drill.props.path, "/reports?tab=cust&customer=c1"); assert.equal(drill.props.label, "CL007");
});
