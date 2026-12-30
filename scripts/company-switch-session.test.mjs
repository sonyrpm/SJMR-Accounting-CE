import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';

test('a login phase update cannot erase the restored company sign-in',async()=>{
const path = '../src/routes/login.tsx';
const source = ts.transpileModule(fs.readFileSync(new URL(path,import.meta.url),'utf8')+'\nexport { Login };',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const state=[], refs=[], deps=[];
let cursor=0, pending=[], clears=0, enters=0, signedIn=false, restoreResolve;
const data=new Map([['sjmr.company-changed','1']]);
const storage={getItem:k=>data.get(k)||null,removeItem:k=>data.delete(k),setItem:(k,v)=>data.set(k,v)};
const require = name => {
 if(name==='react')return {
  useState(initial){const i=cursor++;if(!(i in state)) state[i]=typeof initial==='function'?initial():initial;return [state[i],x=>state[i]=typeof x==='function'?x(state[i]):x];},
  useRef(initial){const i=cursor++;return refs[i]??={current:initial};},
  useEffect(fn,next){const i=cursor++;if(!deps[i]||next.some((x,j)=>x!==deps[i][j])){deps[i]=next;pending.push(fn);}},
 };
 if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
 if(name==='@tanstack/react-router')return {createFileRoute:()=>x=>x};
 if(name==='@/lib/local-session')return {clearLocalUser:()=>{clears++;signedIn=false;},peekLocalUser:()=>signedIn?{id:'admin'}:null,enterBooks:()=>enters++};
 if(name==='@/lib/restore-signin')return {COMPANY_CHANGED_TEXT:'The company was changed. Sign in again.',restoreNote:()=>'',restoreRememberedSignIn:()=>new Promise(r=>{restoreResolve=()=>{signedIn=true;r(true);};})};
 if(name==='@/lib/license-status')return {officeLicense:()=>null};
 return {};
};
const mod={exports:{}};vm.runInNewContext(source,{module:mod,exports:mod.exports,require,sessionStorage:storage,console});
function render(){cursor=0;mod.exports.Login();const fns=pending;pending=[];fns.forEach(fn=>fn());}
render(); // restoration begins; separate initialization schedules phase=form
restoreResolve();await Promise.resolve();await Promise.resolve();
assert.equal(signedIn,true);assert.equal(enters,1);
render(); // phase changed to form while the browser's replacement navigation is pending
assert.equal(signedIn,true,'phase update must retain the successfully restored user');
assert.equal(clears,1);
});

test('quiet company switching does not sign out the restored main window; explicit sign-out still works',()=>{
const files = ['local-session','child-session'];
const sources=Object.fromEntries(files.map(f=>[f,ts.transpileModule(fs.readFileSync(new URL(`../src/lib/${f}.ts`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText]));
const shared=new Map(),events=[],messages=[],frames=[];
function frame(name){
 const listeners=new Map(),session=new Map(),cache={};
 const win={location:{search:'',pathname:'/'},addEventListener:(k,f)=>{if(!listeners.has(k))listeners.set(k,[]);listeners.get(k).push(f);},dispatchEvent:e=>{(listeners.get(e.type)||[]).forEach(f=>f(e));return true;}};
 const storage=m=>({getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
 win.sessionStorage=storage(session);win.localStorage={...storage(shared),removeItem(k){if(!shared.has(k))return;shared.delete(k);for(const f of frames)if(f.name!==name)events.push(()=>f.storageEvent({key:k,newValue:null}));}};
 class Channel{constructor(channel){this.channel=channel;frames.find(f=>f.name===name)?.channels.push(this);}postMessage(data){messages.push({from:name,channel:this.channel,data});}close(){}}
 function load(file){if(cache[file])return cache[file];const mod={exports:{}};cache[file]=mod.exports;vm.runInNewContext(sources[file],{module:mod,exports:mod.exports,window:win,sessionStorage:win.sessionStorage,localStorage:win.localStorage,document:{cookie:''},Event,BroadcastChannel:Channel,URLSearchParams,console,setTimeout,clearTimeout,require:n=>{
 if(n==='@/lib/local-session')return load('local-session');if(n==='@/lib/local-auth')return {netSessionId:()=>'',adoptNetSession(){}};if(n==='@/lib/super-admin-security')return {currentSuperAdminSessionId:()=>'',clearSuperAdminAcceptance(){},adoptSuperAdminSession(){}};throw new Error(n);
 }});return mod.exports;}
 const f={name,load,channels:[],storageEvent:e=>(listeners.get('storage')||[]).forEach(fn=>fn(e))};frames.push(f);return f;
}
const main=frame('main'),child=frame('child');const user={id:'admin',displayName:'Administrator'};
for(const f of frames){f.load('local-session').persistLocalUser(user);f.load('child-session').installAuthBridge();}
main.load('local-session').clearLocalUser({quiet:true});
// The storage event from the quiet clear may reach a stale child after restoration in the main window.
main.load('local-session').persistLocalUser(user);
events.splice(0).forEach(f=>f());
assert.equal(messages.filter(m=>m.data.type==='bye').length,0,'a quiet company switch must not broadcast sign-out through a stale window');
assert.ok(main.load('local-session').peekLocalUser());
main.load('local-session').clearLocalUser();
const bye=messages.find(m=>m.from==='main'&&m.data.type==='bye');assert.ok(bye,'explicit sign-out must still reach sibling windows');
child.channels.find(c=>c.channel==='sjmr-auth-bridge').onmessage({data:bye.data});
assert.equal(child.load('local-session').peekLocalUser(),null);
});
