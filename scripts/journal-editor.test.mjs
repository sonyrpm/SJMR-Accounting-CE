import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require = createRequire(import.meta.url), realReact = require('react');
const root = path.resolve(import.meta.dirname, '..');
const nodes = v => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === 'object' ? [v, ...nodes(v.props?.children)] : [];
const line = (i, extra = {}) => ({ id: `line-${i}`, code: i % 2 ? '1001' : '11005', debit: i % 2 ? 0 : 100, credit: i % 2 ? 100 : 0, narration: `Narration ${i}`, partyId:'',partyName:'',chequeNo:'',chequeDate:'',jobId:'', ...extra });
const accounts = [{code:'11005',name:'Rent Expense',balance:50},{code:'1001',name:'Bank',balance:200},{code:'2000',name:'Accounts Receivable'},{code:'5000',name:'Accounts Payable'},{code:'1005',name:'PDC Receivable'},{code:'6003',name:'PDC Payable'}];
function harness(overrides = {}, globals = {}) {
  let cursor = 0; const state = [], effects = [];
  const react = {...realReact,
    useState(initial) { const i=cursor++; if (!(i in state)) state[i]=typeof initial==='function'?initial():initial; return [state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v;}]; },
    useRef(initial) { const i=cursor++; return state[i] ||= {current:initial}; },
    useEffect(fn,deps=[]) { const i=cursor++; if (!state[i] || deps.some((v,j)=>v!==state[i][j])) {state[i]=deps;effects.push(fn);} },
  };
  const ui=Object.fromEntries(['Alert','Button','Card','Field','Input','Select'].map(n=>[n,n]));
  const modules={react,'@/components/ui':ui,'@/components/search-select':{SearchSelect:'SearchSelect'},'@/components/job-picker':{JobSelect:'JobSelect'},'@/components/row-menu':{RowMenu:'RowMenu'},'@/lib/utils':{formatCurrency:n=>Number(n).toFixed(2),formatDate:s=>s},'@/lib/ids':{nid:()=>crypto.randomUUID()},...overrides};
  function load(file) {
    const mod={exports:{}};
    const source=fs.readFileSync(path.join(root,file),'utf8');
    const js=ts.transpileModule(source,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
    vm.runInNewContext(js,{module:mod,exports:mod.exports,require:name=>{if(name in modules)return modules[name];if(['react/jsx-runtime','lucide-react'].includes(name))return require(name);throw Error('Unmocked dependency '+name);},console,crypto,setTimeout,clearTimeout,window:{matchMedia:()=>({matches:false})},...globals},{filename:file});
    return mod.exports;
  }
  return {load,render(fn,props){cursor=0;const tree=fn(props);while(effects.length)effects.shift()();return nodes(tree);}};
}

test('real journal grid keeps ten ledger lines, adds beyond ten, and never removes the last two',()=>{
  const h=harness(),Form=h.load('src/components/journal-lines.tsx').JournalLines;
  let lines=Array.from({length:10},(_,i)=>line(i));
  const props=()=>({lines,setLines:v=>{lines=typeof v==='function'?v(lines):v;},accounts,customers:[],suppliers:[],jobs:{enabled:false,jobs:[],loaded:true,error:''}});
  let tree=h.render(Form,props());
  assert.equal(tree.filter(n=>n.type==='tr'&&n.props['data-journal-line']).length,10);
  assert.equal(tree.filter(n=>n.type==='Input'&&String(n.props['aria-label']).startsWith('Debit line')).length,10);
  tree.find(n=>n.type==='Input'&&n.props['aria-label']==='Debit line 10').props.onChange({target:{value:'75.25'}});
  assert.equal(lines[9].debit,75.25);assert.equal(lines[9].credit,0);assert.equal(lines[9].narration,'Narration 9');
  tree.find(n=>n.type==='Button'&&Array.isArray(n.props.children)&&n.props.children.includes(' Add line')).props.onClick();
  assert.equal(lines.length,11);
  tree=h.render(Form,props());tree.find(n=>n.type==='RowMenu'&&n.props.label==='Options for line 11').props.items.find(i=>i.key==='remove').onSelect();
  assert.equal(lines.length,10);
  lines=lines.slice(0,2);tree=h.render(Form,props());const remove=tree.find(n=>n.type==='RowMenu').props.items.find(i=>i.key==='remove');assert.equal(remove.disabled,true);remove.onSelect();assert.equal(lines.length,2);
});

test('real grid retains customer, supplier, job, PDC and balance features on compact rows',()=>{
  const h=harness(),Form=h.load('src/components/journal-lines.tsx').JournalLines;
  let lines=[line(0,{code:'2000'}),line(1,{code:'5000'}),line(2,{code:'1005',chequeNo:'CH-1',chequeDate:'2026-11-01',jobId:'job-old'})];
  const props=()=>({lines,setLines:v=>{lines=typeof v==='function'?v(lines):v;},accounts,customers:[{id:'c',code:'C1',name:'Buyer'}],suppliers:[{id:'s',code:'S1',name:'Supplier'}],jobs:{enabled:true,jobs:[{id:'job-old',jobNo:'J1',name:'Existing job',status:'OPEN'}],loaded:true,error:''}});
  let tree=h.render(Form,props());
  tree.find(n=>n.type==='SearchSelect'&&n.props.placeholder==='Customer name *').props.onChange('c',{name:'Buyer'});
  tree.find(n=>n.type==='SearchSelect'&&n.props.placeholder==='Supplier name *').props.onChange('s',{name:'Supplier'});
  assert.equal(lines[0].partyId,'c');assert.equal(lines[1].partyName,'Supplier');
  tree.find(n=>n.type==='button'&&n.props['aria-pressed']===false).props.onClick();tree=h.render(Form,props());assert.equal(tree.filter(n=>n.type==='JobSelect').length,3);
  tree.find(n=>n.type==='JobSelect'&&n.props.value==='job-old').props.onChange('job-new');assert.equal(lines[2].jobId,'job-new');
  tree.find(n=>n.type==='button'&&n.props['aria-label']==='Cheque details for line 3').props.onClick();tree=h.render(Form,props());
  assert.equal(tree.find(n=>n.type==='Input'&&n.props['aria-label']==='Cheque Number').props.value,'CH-1');
  tree.find(n=>n.type==='Input'&&n.props['aria-label']==='Cheque Number').props.onChange({target:{value:'CH-2'}});
  assert.equal(lines[2].chequeNo,'CH-2');assert.equal(lines[2].chequeDate,'2026-11-01');
  tree=h.render(Form,props());const ledger=tree.filter(n=>n.type==='SearchSelect'&&n.props.placeholder==='Search ledger')[2];ledger.props.onChange('6003');assert.equal(lines[2].chequeNo,'CH-2');
  tree=h.render(Form,props());tree.filter(n=>n.type==='SearchSelect'&&n.props.placeholder==='Search ledger')[2].props.onChange('11005');assert.equal(lines[2].chequeNo,'');assert.equal(lines[2].chequeDate,'');
  assert.equal(lines[2].jobId,'job-new');assert.equal(lines[0].partyName,'Buyer');
});

function pageHarness({form, staffReady=true, desktop=false, rows=[], journal={}}={}) {
  const opened=[];
  const docRef=harness().load('src/lib/doc-ref.ts');
  const money={money:n=>Math.round(n*100)/100};
  const pettyCash=harness({'@/lib/money':money}).load('src/lib/petty-cash.ts');
  let saved, closes=0, preview=Array.from({length:10},(_,i)=>line(i)), allowed=staffReady;
  const search=form?{form,child:'1'}:{};
  const h=harness({
    '@tanstack/react-router':{createFileRoute:()=>c=>({...c,useSearch:()=>search})},
    '@tanstack/react-query':{useQuery:opts=>({data:opts.queryKey[0]==='journals'?rows:[],refetch(){}}),useQueryClient:()=>({invalidateQueries:async()=>{}})},
    '@/lib/use-paused':{usePausedValue:v=>v},
    '@/lib/use-app':{useApp:()=>({can:()=>allowed,staff:allowed?{role:'ADMIN'}:undefined,settings:{currency:'AED',company_name:'Test Co'}})},
    '@/lib/server/ledger':{listAccounts:async()=>accounts,listJournalParties:async()=>({customers:[],suppliers:[]}),saveJournal:async({data})=>{saved=data;return {id:'posted'};},getJournal:async()=>journal},
    '@/lib/doc-refresh-client':{storeCommittedDetail:async()=>{}},'@/lib/unsaved':{useDraftGuard:()=>{},askDiscard:async()=>false},
    '@/components/on-behalf-dialog':{OnBehalfDialog:'OnBehalfDialog'},'@/lib/on-behalf-text':{},'@/lib/hi-sec':{},
    '@/lib/print-preview':{},'@/lib/shortcuts':{registerDocumentActions:()=>()=>{}},'@/components/journal-lines':{JournalLines:'JournalLines'},
    '@/lib/money':money,'@/lib/petty-cash':pettyCash,'@/lib/jv-prefill':{takeJvPrefill:()=>form?null:{lines:preview,date:'2026-10-24',narration:'One multi-ledger transaction',refNo:'REF-10'}},
    '@/lib/cheque-desc':{requireChequeDetails:()=>null},'@/lib/confirm-transaction':{confirmTransactionSave:async()=>true},'@/lib/doc-ref':docRef,'@/lib/voucher-no':{},
    '@/components/job-picker':{useJobChoices:()=>({enabled:false,jobs:[]})},'@/components/data-list':{SortTh:'SortTh',useListSort:()=>({})},'@/components/list-column-resize':{ResizableListTable:'ResizableListTable'},'@/lib/delete-visibility':{rowDeleteAllowed:()=>false},'@/components/next-doc-hint':{NextDocHint:'NextDocHint'},
    '@/lib/ui-prefs':{childSearchFlag:()=>undefined,isChildWindow:()=>false},'@/lib/doc-window':{closeCurrentSurface:async()=>{closes++;},openAppPath:async(...args)=>{opened.push(args);if(!/^sjmr[A-Za-z0-9_-]*$/.test(args[1]))throw Error('This transaction is not available.');return '';}},
  },{window:{matchMedia:()=>({matches:desktop})}});
  const Page=h.load('src/routes/_authed/journals.tsx').Route.component;
  return {render:()=>h.render(Page),saved:()=>saved,closes:()=>closes,allow:()=>{allowed=true;},opened:()=>opened};
}

test('real journal form sends all ten lines through existing server save with unchanged document fields',async()=>{
  const h=pageHarness();h.render();await Promise.resolve();let tree=h.render();
  assert.equal(tree.find(n=>n.type==='JournalLines').props.lines.length,10);
  const post=tree.find(n=>n.type==='Button'&&n.props.children==='Post journal');assert.equal(post.props.disabled,false);await post.props.onClick();
  const saved=h.saved();assert.equal(saved.lines.length,10);assert.equal(saved.date,'2026-10-24');assert.equal(saved.refNo,'REF-10');assert.equal(saved.narration,'One multi-ledger transaction');assert.equal(saved.lines.reduce((n,l)=>n+l.debit-l.credit,0),0);
  assert.ok(saved.lines.every(l=>!('sql' in l)));assert.equal(saved.lines[9].narration,'Narration 9');
});

test('new child journal waits for permissions and maximize/restore keeps all draft lines',()=>{
  const child=pageHarness({form:'new',staffReady:false});child.render();assert.equal(child.render().some(n=>n.type==='JournalLines'),false);child.allow();child.render();assert.equal(child.render().find(n=>n.type==='JournalLines').props.lines.length,2);
  const h=pageHarness();h.render();let tree=h.render();tree.find(n=>n.type==='Button'&&n.props['aria-label']==='Maximize journal window').props.onClick();tree=h.render();assert.ok(tree.find(n=>n.type==='section'&&n.props.role==='dialog').props.className.includes('is-maximized'));assert.equal(tree.find(n=>n.type==='JournalLines').props.lines.length,10);
  tree.find(n=>n.type==='Button'&&n.props['aria-label']==='Restore journal window').props.onClick();assert.equal(h.render().find(n=>n.type==='JournalLines').props.lines.length,10);
});


test('declining discard keeps the open journal and never calls save',async()=>{
  const h=pageHarness();h.render();let tree=h.render();await tree.find(n=>n.type==='Button'&&n.props.children==='Cancel').props.onClick();await Promise.resolve();tree=h.render();assert.equal(tree.find(n=>n.type==='JournalLines').props.lines.length,10);assert.equal(h.saved(),undefined);assert.equal(h.closes(),0);
});


test('journal new/edit buttons send desktop-compatible window keys, including expense journals and original transactions',async()=>{
  const h=pageHarness({desktop:true,rows:[{id:'expense-jv',jvNo:'JV-0002',editable:true,debit:280,credit:280}],journal:{editable:true,lines:[]}});
  let tree=h.render();
  const button=tree.find(n=>n.type==='Button'&&Array.isArray(n.props.children)&&n.props.children.includes(' Manual JV'));
  await button.props.onClick();await Promise.resolve();
  assert.equal(h.opened()[0][0],'/journals?form=new');assert.equal(h.opened()[0][1],'sjmr_Journal-new');
  tree=h.render();await tree.find(n=>n.type==='RowMenu'&&n.props.label==='Actions for journal JV-0002').props.items.find(i=>i?.key==='edit').onSelect();
  assert.equal(h.opened()[1][0],'/journals?open=expense-jv&form=edit');assert.equal(h.opened()[1][1],'sjmr_Journal-expense-jv');
  const source=pageHarness({desktop:true,rows:[{id:'invoice-jv',editable:true}],journal:{editable:true,sourceEditPath:'/invoices/invoice-id'}});
  const s=source.render();await s.find(n=>n.type==='RowMenu').props.items.find(i=>i?.key==='edit').onSelect();
  assert.equal(source.opened()[0][0],'/invoices/invoice-id');assert.equal(source.opened()[0][1],'sjmr_Transaction-invoice-jv');
});
