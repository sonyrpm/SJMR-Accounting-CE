import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(import.meta.dirname, '..');
const nativeRequire = createRequire(import.meta.url);
const noop = async () => {};
function loader(overrides = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const relative = path.relative(root, file);
    const old = process.env.SJMR_CREDIT_SOURCE_ROOT && path.join(process.env.SJMR_CREDIT_SOURCE_ROOT, relative);
    const source = fs.readFileSync(old && fs.existsSync(old) ? old : file, 'utf8');
    const compiled = ts.transpileModule(source, { fileName: file.endsWith('.mjs') ? file + '.ts' : file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const require = name => {
      if (name in overrides) return overrides[name];
      if (['node:fs', 'node:path', 'node:os'].includes(name)) return nativeRequire(name);
      if (name.endsWith('.css')) return {};
      if (['react', 'react/jsx-runtime', 'react-dom', 'clsx', 'tailwind-merge', 'lucide-react', 'qrcode'].includes(name)) return nativeRequire(name);
      if (name === '@noble/hashes/sha2.js') return { sha256: b => new Uint8Array(createHash('sha256').update(b).digest()), sha512: b => new Uint8Array(createHash('sha512').update(b).digest()) };
      if (name.startsWith('@noble/')) return {};
      const f = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : name.startsWith('.') ? path.resolve(path.dirname(file), name) : null;
      if (!f) throw Error('Unexpected test dependency ' + name);
      const target = path.extname(f) ? f : ['.ts', '.tsx', '.mjs'].map(ext => f + ext).find(fs.existsSync);
      return load(target);
    };
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require, console, Intl, Date, crypto: { randomUUID }, setTimeout, clearTimeout, URL, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer }, { filename: file });
    return mod.exports;
  }
  return file => load(path.join(root, file));
}

async function fixture(t, regime = 'AE', method = 'MOVING_AVERAGE') {
  const db = new PGlite(); t.after(() => db.close());
  for (const file of fs.readdirSync(path.join(root, 'migrations')).filter(f => f.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(root, 'migrations', file), 'utf8'));
  }
  const sql = { query: async (q, p = []) => (await db.query(q, p)).rows };
  const localFn = () => ({ middleware() { return this; }, validator(fn) { this.validate = fn; return this; }, handler(h) { return input => h({ ...input, data: this.validate(input.data) }); } });
  let role = 'ADMIN', failAudit = false;
  const staff = { ensureStaff: async () => ({ role, name: role, permissions: {}, is_active: true }), requireModule: async (s, u, m, action) => {
    if (role === 'DENIED') throw Error('Permission denied');
    if (role === 'VIEWER' && action !== 'view') throw Error('Permission denied');
    return { role, name: role, user_id: 'tester', permissions: {} };
  }, writeAudit: async (s, who, a) => {
    if (failAudit) throw Error('Audit failed');
    await sql.query('insert into audit_logs(id,user_id,action,entity_type,entity_id,amount) values ($1,$2,$3,$4,$5,$6)', [randomUUID(), 'tester', a.action, a.entityType, a.entityId, a.amount]);
  } };
  const overrides = {
    '@/lib/local-fn': { createLocalFn: localFn }, '@/lib/auth/middleware': { authMiddleware: {} },
    '@/lib/ensure-seed': { ensureSeeded: noop }, '@/lib/tax/active': { primeActiveRegime: noop },
    '@/lib/local-db': {}, '@/lib/auth/client': {}, '@/lib/multiplayer/p2p': {},
    '@/lib/lan-sql': { isLanSql: () => false },
    '@/lib/password': { verifyPassword: async (pin, saved) => pin === saved },
    '@/lib/staff': staff,
    '@/lib/year-open': { assertYearOpen: noop },
    '@/lib/server/filed-period': { guardFiledPeriod: noop },
    '@/lib/server/jobs': { jobAccess: async () => ({ active: false }), adjustJobBillingForCredit: noop, archiveJobBillingForCredit: async () => [] },
    '@/lib/server/pdc': {},
    '@/lib/stock-shortage': { cancelShortageByReturn: async () => 0, undoReturnsOfNote: async () => [], assertReceiptNotSettled: noop, returnedCost: async () => null, inClosedYear: async () => false, coverFromLayers: async () => 0, settleShortagesForReceipt: async () => 0 },
  };
  const app = loader(overrides)('src/lib/app-db.ts'); overrides['@/lib/app-db'] = { ...app, appSql: async () => sql };
  const load = loader(overrides);
  load('src/lib/tax/meta.ts').setActiveRegime(regime);
  const helpers = load('src/lib/server/helpers.ts');
  overrides['./helpers'] = { ...helpers, getSettings: async () => (await sql.query("select * from settings where id='company'"))[0], withDocSave: async (key, fn) => fn(), insertRetryingDocNo: async (s, opts, insert) => { const no = 'CN-' + randomUUID().slice(0, 8); await insert(no); return { no }; } };
  const rate = regime === 'AE' ? 5 : 18;
  await sql.query("insert into settings(id,company_name,vat_trn,currency,tax_regime,state_code,hi_sec_pin,stock_valuation_method) values ('company','Test Co','100000000000003',$1,$2,'32','test-pin',$3)", [regime === 'AE' ? 'AED' : 'INR', regime, method]);
  await sql.query("insert into places_of_supply(id,code,name,is_active) values ('place',$1,'Test place',true)", [regime === 'AE' ? 'DXB' : '32']);
  await sql.query("insert into customers(id,customer_code,name,balance,trn,address) values ('c','C1','Customer',1000,'100000000000004','Customer address')");
  for (const [code, type] of [['2000','ASSET'],['3000','ASSET'],['10000','REVENUE'],['10001','REVENUE'],['12000','EXPENSE'],['6014','LIABILITY'],['6016','LIABILITY'],['6017','LIABILITY'],['6018','LIABILITY'],['11046','EXPENSE']]) await sql.query('insert into accounts(id,code,name,type,is_active) values ($1,$1,$2,$3,true) on conflict(code) do nothing', [code, code, type]);
  await sql.query("insert into items(id,code,name,unit,stock_qty,cost_price,hsn_code) values ('A','A','Item A','NOS',0,4,'8517'),('B','B','Item B','NOS',0,7,'8518')");
  await sql.query("insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status,payment_method,vat_kind,vat_rate_pct,place_of_supply_id,place_of_supply_name) values ('i','INV-1','2026-10-20','c',200,$1,$2,$2,'UNPAID','CREDIT','STANDARD',$3,'place','Test place')", [2 * rate, 200 + 2 * rate, rate]);
  for (const [id, item, sort] of [['lA','A',0],['lB','B',1]]) {
    await sql.query('insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,vat_amount,sort_order,unit_factor,base_qty) values ($1,\'i\',$2,$2,10,10,100,$3,$4,1,10)', [id,item,rate,sort]);
    await sql.query("insert into stock_movements(id,item_id,type,quantity,reference,remarks,move_date,unit_cost,source_type,source_id,cost_amount) values ($1,$2,'OUT',10,'INV-1','Tax invoice','2026-10-20',$3,'Tax invoice','i',$4)", [randomUUID(),item,item === 'A' ? 4 : 7,item === 'A' ? 40 : 70]);
  }
  if (regime === 'IN') for (const id of ['lA','lB',null]) for (const component of ['CGST','SGST']) await sql.query("insert into document_tax(id,doc_type,doc_id,line_id,component,direction,rate,taxable,amount,kind,pack_version) values ($1,'invoice','i',$2,$3,'OUTPUT',9,$4,$5,'STANDARD','1')", [randomUUID(),id,component,id ? 100 : 200,id ? 9 : 18]);
  const api = load('src/lib/server/sales.ts');
  const call = (name, data) => api[name]({ data, context: { userId: 'tester' } });
  const line = (item = 'A', qty = 2) => ({ itemId:item, invoiceItemId:'l'+item, description:'Item '+item, quantity:qty, unitPrice:10, amount:qty*10, vatAmount:qty*rate/10 });
  const save = patch => call('saveCreditNote', { customerId:'c',invoiceId:'i',creditDate:'2026-10-21',amount:20+rate/5,vatAmount:rate/5,reason:'Goods returned',items:[line()],...patch });
  const quantities = async () => (await sql.query('select id,stock_qty from items order by id')).map(r => [r.id,Number(r.stock_qty)]);
  const balanced = async () => { const rows = await sql.query('select voucher_id,sum(debit)-sum(credit) as gap from voucher_lines group by voucher_id'); assert.ok(rows.length); assert.ok(rows.every(r => Math.abs(Number(r.gap)) < 0.000001)); };
  return {sql,load,call,save,line,quantities,balanced,setRole:r=>{role=r;},failAudit:v=>{failAudit=v;},rate};
}

for (const regime of ['AE','IN']) for (const method of ['MOVING_AVERAGE','FIFO']) {
  test(`${regime} ${method}: protected edit/delete preserve items, stock, balances, tax and balanced journals`, async t => {
    const f=await fixture(t,regime,method), saved=await f.save();
    assert.deepEqual(await f.quantities(),[['A',2],['B',0]]);
    const initial=await f.call('getCreditNote',{id:saved.id});
    assert.equal((await f.call('listCreditNotes',{q:''}))[0].creditDate,'2026-10-21');
    await assert.rejects(f.save({id:saved.id,hiSecPin:'wrong'}),/Hi-Sec PIN/);
    await assert.rejects(f.call('deleteCreditNote',{id:saved.id,hiSecPin:'wrong'}),/Hi-Sec PIN/);
    await f.call('saveCreditNote',{...initial,id:saved.id,items:undefined,hiSecPin:'test-pin',reason:'Updated reason'}).catch(e=>{throw e;});
    // Omitted item payloads from older clients must keep their original rows.
    const {items:_items,...header}=initial;
    await f.call('saveCreditNote',{...header,id:saved.id,hiSecPin:'test-pin',reason:'Only reason changed'});
    assert.equal((await f.call('getCreditNote',{id:saved.id})).items[0].itemId,'A');
    await f.call('saveCreditNote',{...header,id:saved.id,hiSecPin:'test-pin',creditDate:'2026-10-22',reason:'Date corrected'});
    assert.deepEqual(await f.quantities(),[['A',2],['B',0]]);
    await f.save({id:saved.id,creditNoteNo:saved.creditNoteNo,hiSecPin:'test-pin',items:[f.line('B')]});
    assert.deepEqual(await f.quantities(),[['A',0],['B',2]]);
    await f.balanced();
    const print=await f.call('getPrintDoc',{kind:'credit-note',id:saved.id});
    assert.equal(print.doc.invoiceDate,'2026-10-20');
    assert.equal(print.doc.invoiceSupplyValue,200);
    assert.equal(print.doc.supplyDifference,20);
    if(regime==='IN') assert.equal(print.doc.items[0].taxParts.reduce((sum,p)=>sum+p.amount,0),f.rate/5);
    const value=20+f.rate/5;
    assert.equal(Number((await f.sql.query("select balance from customers where id='c'"))[0].balance),1000-value);
    assert.equal(Number((await f.sql.query("select credit_amount from invoices where id='i'"))[0].credit_amount),value);
    const ar=(await f.sql.query("select sum(vl.debit-vl.credit) as change from voucher_lines vl join accounts a on a.id=vl.account_id where a.code='2000'"))[0];
    assert.equal(Number(ar.change),-value);
    await assert.rejects(f.save({items:[f.line('B')],amount:10,vatAmount:null}),/credit amount must match/i);
    await assert.rejects(f.save({items:[f.line('B',11)],amount:110+f.rate*1.1,vatAmount:f.rate*1.1}),/quantity exceeds/i);
    assert.deepEqual(await f.quantities(),[['A',0],['B',2]]);
    f.failAudit(true);
    await assert.rejects(f.call('deleteCreditNote',{id:saved.id,hiSecPin:'test-pin'}),/Audit failed/);
    f.failAudit(false);
    assert.deepEqual(await f.quantities(),[['A',0],['B',2]]);
    f.setRole('VIEWER');
    await assert.rejects(f.save({id:saved.id,hiSecPin:'test-pin'}),/Permission denied|Delete Access/);
    f.setRole('SUPERADMIN');
    await f.call('deleteCreditNote',{id:saved.id});
    assert.deepEqual(await f.quantities(),[['A',0],['B',0]]);
    assert.equal(Number((await f.sql.query("select balance from customers where id='c'"))[0].balance),1000);
    assert.equal(Number((await f.sql.query("select credit_amount from invoices where id='i'"))[0].credit_amount),0);
    if(regime==='IN') assert.equal((await f.sql.query("select * from document_tax where doc_type='credit_note' and doc_id=$1",[saved.id])).length,0);
    await f.balanced();
  });
}

test('UAE and India credit notes use every selected invoice layout, source invoice date, reason and tax labels',()=>{
  const load=loader({ '@/lib/pc-time': { usePcTimeZone: () => 'UTC', formatPcClock: () => '' } });
  const toSheet=load('src/lib/print-doc.ts').toSheet;
  const doc=toSheet('credit-note',{creditNoteNo:'CN-1',creditDate:'2026-10-21',invoiceNo:'INV-1',invoiceDate:'2026-10-20',invoiceTotal:210,invoiceSupplyValue:180,supplyDifference:20,amount:21,vatAmount:1,reason:'Damaged goods returned',customerName:'Buyer',customerTrn:'100000000000004',customerAddress:'Buyer address',items:[{description:'Item A',quantity:2,unitPrice:10,amount:20,vatAmount:1,hsnCode:'8517',vatRate:5}]});
  assert.equal(doc.invoiceSupplyValue,180); assert.equal(doc.supplyDifference,20);
  const PrintSheet=load('src/components/print-sheet.tsx').PrintSheet;
  const printSheetCtx=load('src/components/print-sheet.tsx').printSheetCtx;
  for(const regime of ['AE','IN']) {
    load('src/lib/tax/meta.ts').setActiveRegime(regime);
    const layouts=regime==='AE'?['classic','tally','tally2','boxed','minimal','modern','zoho','newcw','newcw2','newcw3','newcw4']:['gst-tally','gst-zoho','gst-sample1','gst-sample2','gst-professional'];
    for(const invoice_design of layouts) {
      const settings={company_name:'Seller',vat_trn:'100000000000003',address:'Seller address',tax_regime:regime,currency:regime==='AE'?'AED':'INR',invoice_design,invoice_lang:'en',invoice_print_opts:'{}'};
      const html=renderToStaticMarkup(nativeRequire('react').createElement(PrintSheet,{kind:'credit-note',settings,doc:{...doc,taxLines:regime==='IN'?[{label:'CGST 2.5%',amount:.5},{label:'SGST 2.5%',amount:.5}]:undefined}}));
      assert.ok(html.includes('INV-1'),invoice_design+' source number');
      assert.ok(html.includes('20/10/2026'),invoice_design+' source date');
      assert.ok(html.includes('Damaged goods returned'),invoice_design+' reason');
      assert.ok(html.includes('CREDIT NOTE'),invoice_design+' title');
      assert.ok(html.includes('Seller')&&html.includes('Buyer'),invoice_design+' parties');
      if(regime==='IN') assert.ok(html.includes('CGST')&&html.includes('SGST'),invoice_design+' tax components');
      else assert.ok(html.includes('180.00')&&html.includes('160.00'),invoice_design+' supply correction');
      if(regime==='AE') assert.ok(printSheetCtx('credit-note',settings,doc).metaExtraMm > printSheetCtx('invoice',settings,doc).metaExtraMm,invoice_design+' reserves room for source and correction fields');
    }
  }
});

test('a later UAE credit prints the remaining supply value and keeps the original issue order after editing',async t=>{
  const f=await fixture(t), first=await f.save();
  const second=await f.save({items:[f.line('B')]});
  const before=await f.call('getPrintDoc',{kind:'credit-note',id:second.id});
  assert.equal(before.doc.invoiceSupplyValue,180);
  assert.equal(before.doc.supplyDifference,20);
  const initial=(await f.sql.query('select created_at from credit_notes where id=$1',[first.id]))[0].created_at;
  await f.save({id:first.id,hiSecPin:'test-pin',creditDate:'2026-10-23'});
  const after=(await f.sql.query('select created_at from credit_notes where id=$1',[first.id]))[0].created_at;
  assert.equal(+after,+initial);
  assert.equal((await f.call('getPrintDoc',{kind:'credit-note',id:second.id})).doc.invoiceSupplyValue,180);
});

test('India returns select the exact invoice line when the same item has different GST rates',async t=>{
  const f=await fixture(t,'IN');
  await f.sql.query("update invoice_items set vat_amount=5 where id='lA'");
  await f.sql.query("update invoice_items set item_id='A' where id='lB'");
  await f.sql.query("update document_tax set rate=2.5,amount=2.5 where doc_type='invoice' and line_id='lA'");
  await f.sql.query("update document_tax set amount=11.5 where doc_type='invoice' and line_id is null");
  await f.sql.query("update invoices set vat_amount=23,total_amount=223,balance=223 where id='i'");
  const saved=await f.save({items:[{...f.line('A'),invoiceItemId:'lB'}]});
  const note=await f.call('getCreditNote',{id:saved.id});
  assert.equal(note.vatAmount,3.6);
  const print=await f.call('getPrintDoc',{kind:'credit-note',id:saved.id});
  assert.equal(print.doc.taxLines.reduce((sum,row)=>sum+row.amount,0),3.6);
  assert.ok(print.doc.taxLines.every(row=>row.label.includes('9%')));
  await f.balanced();
});

test('India interstate and text/service returns retain IGST and never return unrelated stock',async t=>{
  const f=await fixture(t,'IN');
  await f.sql.query("update places_of_supply set code='33' where id='place'");
  await f.sql.query("update invoice_items set item_id=null where id='lB'");
  await f.sql.query("delete from document_tax where doc_type='invoice'");
  for(const id of ['lA','lB',null]) await f.sql.query("insert into document_tax(id,doc_type,doc_id,line_id,component,direction,rate,taxable,amount,kind,pack_version) values ($1,'invoice','i',$2,'IGST','OUTPUT',18,$3,$4,'STANDARD','1')",[randomUUID(),id,id?100:200,id?18:36]);
  const saved=await f.save({items:[{...f.line('B'),itemId:'',description:'Service return'}]});
  assert.deepEqual(await f.quantities(),[['A',0],['B',0]]);
  const print=await f.call('getPrintDoc',{kind:'credit-note',id:saved.id});
  assert.equal(print.doc.taxLines.length,1);assert.equal(print.doc.taxLines[0].label,'IGST 18%');assert.equal(print.doc.taxLines[0].amount,3.6);
  await f.balanced();
});

test('packed returns keep their own invoice line conversion after earlier returns of the same item',async t=>{
  const f=await fixture(t);
  await f.sql.query("insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,vat_amount,sort_order,unit_factor,base_qty) values ('pack','i','A','Carton',1,100,100,5,2,10,10)");
  await f.sql.query("update invoices set subtotal=300,vat_amount=15,total_amount=315,balance=315 where id='i'");
  await f.save();
  const pack={...f.line('A',1),invoiceItemId:'pack',description:'Carton',quantity:1,unitPrice:100,amount:100,vatAmount:5};
  await f.save({items:[pack],amount:105,vatAmount:5});
  assert.deepEqual(await f.quantities(),[['A',12],['B',0]]);
  await assert.rejects(f.save({items:[pack],amount:105,vatAmount:5}),/quantity exceeds/);
  assert.deepEqual(await f.quantities(),[['A',12],['B',0]]);
  await f.balanced();
});

for(const compact of [false,true])test(`the real credit note form opens read-only, unlocks with Hi-Sec, and saves the selected quantities with its PIN (${compact?'compact PC form':'Classic and phone form'})`,async()=>{
  const hooks=[],pending=[];let cursor=0,saved,verified=0,deleted=0;
  const doc={id:'note',creditNoteNo:'CN-1',creditDate:'2026-10-21',customerId:'c',customerName:'Buyer',customerCode:'C1',invoiceId:'i',invoiceNo:'INV-1',amount:21,vatAmount:1,roundOffAmount:0,reason:'Return',notes:'Keep this note',placeOfSupplyId:'',items:[{id:'return-line',invoiceItemId:'lA',itemId:'A',description:'Item A',extraDesc:'',quantity:2,unitPrice:10,amount:20,vatAmount:1}]};
  const react={...nativeRequire('react'),useState(initial){const i=cursor++;if(!(i in hooks))hooks[i]=initial;return [hooks[i],v=>{hooks[i]=typeof v==='function'?v(hooks[i]):v;}];},useRef(initial){const i=cursor++;return hooks[i]||=( {current:initial} );},useEffect(fn,deps){const i=cursor++;if(!hooks[i]||deps.some((v,j)=>v!==hooks[i][j])){hooks[i]=deps;pending.push(fn);}}};
  const ui=Object.fromEntries(['Alert','Button','Card','Field','Input','Select'].map(name=>[name,name]));
  const overrides={react,'@tanstack/react-router':{createFileRoute:()=>config=>({...config,useParams:()=>({id:'note'})}),useNavigate:()=>()=>{}},'@tanstack/react-query':{useQueryClient:()=>({})},
    '@/lib/server/sales':{creditNoteReturnSource:async()=>({availableCredit:105,lines:[{id:'lA',quantity:10,returnedQuantity:0,availableQuantity:10}]}),customerInvoices:async()=>[],saveCreditNote:async({data})=>{saved=data;return {id:'note',creditNoteNo:'CN-1'};},deleteCreditNote:async({data})=>{assert.equal(data.hiSecPin,'test-pin');deleted++;}},
    '@/lib/doc-refresh-client':{useAuthoritativeQuery:()=>({data:doc,editorReady:true}),storeCommittedDetail:async()=>true},
    '@/lib/doc-refresh':{draftKeepsLocalEdit:()=>false,saveNotice:s=>s},
    '@/lib/use-app':{useApp:()=>({can:()=>true,settings:{company_name:'Test company'}})},
    '@/components/compact-note':{useCompactForm:()=>compact,CompactNote:'CompactNote',NotePartyRow:'NotePartyRow',NoteTotals:'NoteTotals'},'@/components/ui':ui,'@/components/einvoice-button':{EInvoicePanel:()=>null,useEInvoiceOn:()=>false},'@/components/gst-portal-box':{GstPortalBox:()=>null},'@/components/row-actions':{RowActions:'RowActions'},'@/components/doc-ref-link':{DocMissingNotice:'Missing'},
    '@/lib/hi-sec':{askHiSecPin:async()=> 'test-pin',confirmHiSecDelete:async()=> 'test-pin'},
    '@/lib/server/hi-sec':{verifyHiSecPin:async()=>{verified++;return {ok:true};}},
    '@/lib/server/places':{listPlaces:async()=>[]},'@/lib/confirm-transaction':{confirmTransactionSave:async()=>true},
    '@/lib/whatsapp-client':{queuePostedWhatsApp:async()=>'',appendWhatsAppNote:s=>s},
  };
  const Page=loader(overrides)('src/routes/_authed/credit-notes/$id.tsx').Route.component;
  const nodes=v=>Array.isArray(v)?v.flatMap(nodes):v&&typeof v==='object'?[v,...nodes(v.props?.children),...nodes(v.props?.actions)]:[];
  const render=()=>{cursor=0;const tree=Page();while(pending.length)pending.shift()();return nodes(tree);};
  render();let tree=render();assert.equal(tree.find(n=>n.type==='fieldset').props.disabled,true);
  await tree.find(n=>n.type==='Button'&&n.props.children==='Edit').props.onClick();
  tree=render();assert.equal(verified,1);assert.equal(tree.find(n=>n.type==='fieldset').props.disabled,false);
  tree.find(n=>n.type==='Input'&&n.props['aria-label']==='Return quantity for Item A').props.onChange({target:{value:'1'}});
  tree=render();await tree.find(n=>n.type==='Button'&&n.props.children==='Save').props.onClick();
  assert.equal(saved.hiSecPin,'test-pin');assert.equal(saved.items[0].invoiceItemId,'lA');assert.equal(saved.items[0].quantity,1);assert.equal(saved.amount,10.5);assert.equal(saved.vatAmount,.5);assert.equal(saved.notes,'Keep this note');
  tree=render();assert.equal(tree.find(n=>n.type==='fieldset').props.disabled,true);
  await tree.find(n=>n.type==='RowActions').props.onDelete();assert.equal(deleted,1);
});

test('backup and restore retain credit-note items together with their stock and journals',async t=>{
  const f=await fixture(t),saved=await f.save();
  const backup=f.load('src/lib/local-backup.ts');
  const file=await backup.exportBooksFrom(f.sql);
  assert.equal(file.tables.credit_note_items.length,1);
  assert.equal(file.tables.credit_note_items[0].invoice_item_id,'lA');
  await f.call('deleteCreditNote',{id:saved.id,hiSecPin:'test-pin'});
  await backup.restoreBooksTables(f.sql,file);
  const note=await f.call('getCreditNote',{id:saved.id});
  assert.equal(note.items[0].invoiceItemId,'lA');assert.equal(note.items[0].quantity,2);
  assert.deepEqual(await f.quantities(),[['A',2],['B',0]]);
  await f.balanced();
});

test('credit-note items receive the same bulk-delete protection as invoice items',()=>{
  const {staffSqlGuard}=loader()('desktop/sql-guard.mjs');
  for(const role of ['SALES','ACCOUNTANT','VIEWER']) assert.equal(staffSqlGuard({role,text:'delete from credit_note_items'}).ok,false);
  for(const role of ['ADMIN','SUPERADMIN']) assert.equal(staffSqlGuard({role,text:'delete from credit_note_items'}).ok,true);
});

for (const regime of ['AE','IN']) test(`${regime}: four sold, two returned allows only the remaining two; stale saves cannot over-return`,async t=>{
  const f=await fixture(t,regime);
  await f.sql.query("update invoice_items set quantity=4,base_qty=4,amount=40,vat_amount=$1 where id='lA'",[f.rate*.4]);
  await f.sql.query("update invoices set subtotal=140,vat_amount=$1,total_amount=$2,balance=$2 where id='i'",[f.rate*1.4,140+f.rate*1.4]);
  if(regime==='IN') {
    await f.sql.query("update document_tax set taxable=40,amount=3.6 where doc_type='invoice' and line_id='lA'");
    await f.sql.query("update document_tax set taxable=140,amount=12.6 where doc_type='invoice' and line_id is null");
  }
  const first=await f.save();
  const read=()=>f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i'});
  const source=await read();
  const row=source.lines.find(l=>l.id==='lA');
  assert.equal(row.quantity,4);assert.equal(row.returnedQuantity,2);assert.equal(row.availableQuantity,2);
  const list=await f.call('creditNoteInvoices',{customerId:'c',q:'INV-1',page:0});
  assert.equal(list.rows.length,1);assert.equal(list.rows[0].credited,20+f.rate/5);assert.equal(list.rows[0].availableCredit,source.availableCredit);
  const calc=f.load('src/lib/credit-note-entry.ts').creditReturnAmounts;
  assert.equal(calc(source,{lA:2}).total,20+f.rate/5);
  assert.equal(calc(source,{lA:3}).invalidQuantity,true);
  assert.equal(calc(source,{lA:NaN}).invalidQuantity,true);
  await assert.rejects(f.save({items:[f.line('A',3)],amount:30+f.rate*.3,vatAmount:f.rate*.3}),/quantity exceeds/i);
  await f.save(); // another window returns the last two units after this window read its source
  await assert.rejects(f.save(),/quantity exceeds/i);
  assert.equal((await read()).lines.find(l=>l.id==='lA').availableQuantity,0);
  const edit=await f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i',editId:first.id});
  assert.equal(edit.lines.find(l=>l.id==='lA').availableQuantity,2,'editing excludes this note, but includes every other return');
  await assert.rejects(f.save({id:first.id,hiSecPin:'test-pin',items:[f.line('A',3)],amount:30+f.rate*.3,vatAmount:f.rate*.3}),/quantity exceeds/i);
  await f.save({items:[f.line('B',10)],amount:100+f.rate,vatAmount:f.rate});
  const exhausted=await read();assert.equal(exhausted.availableCredit,0);
  assert.equal(Number((await f.sql.query("select balance from invoices where id='i'"))[0].balance),0);
  assert.ok(exhausted.lines.every(l=>l.availableQuantity===0));
  await assert.rejects(f.save(),/more than the invoice|quantity exceeds/i);
  await f.balanced();
  assert.deepEqual(await f.quantities(),[['A',4],['B',10]]);
  await f.call('deleteCreditNote',{id:first.id,hiSecPin:'test-pin'});
  assert.equal((await read()).lines.find(l=>l.id==='lA').availableQuantity,2,'protected delete releases only its returned quantity');
});

test('return source separates repeated item lines, includes legacy stock returns, stays read-only and checks access',async t=>{
  const f=await fixture(t);
  await f.sql.query("update invoice_items set item_id='A' where id='lB'");
  const saved=await f.save();
  let source=await f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i'});
  assert.equal(source.lines.find(l=>l.id==='lA').availableQuantity,8);
  assert.equal(source.lines.find(l=>l.id==='lB').availableQuantity,10);
  await f.sql.query('delete from credit_note_items where credit_note_id=$1',[saved.id]);
  source=await f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i'});
  assert.equal(source.lines.reduce((s,l)=>s+l.availableQuantity,0),18,'legacy returned base units are counted once');
  const before=await f.sql.query('select count(*) as n from voucher_lines');
  const original=f.sql.query;const writes=[];
  f.sql.query=async(q,p)=>{if(/^\s*(insert|update|delete|alter|create|drop|begin)/i.test(q))writes.push(q);return original(q,p);};
  await f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i'});
  await f.call('creditNoteInvoices',{customerId:'c',q:'INV 2026',page:0});
  assert.deepEqual(writes,[]);assert.deepEqual(await f.sql.query('select count(*) as n from voucher_lines'),before);
  await assert.rejects(f.call('creditNoteReturnSource',{customerId:'other',invoiceId:'i'}),/selected customer/);
  await assert.rejects(f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i',editId:'wrong'}),/does not belong/);
  f.setRole('DENIED');
  await assert.rejects(f.call('creditNoteReturnSource',{customerId:'c',invoiceId:'i'}),/Permission denied/);
  await assert.rejects(f.call('creditNoteInvoices',{customerId:'c',q:'',page:0}),/Permission denied/);
  f.setRole('ADMIN');
  await assert.rejects(f.save({invoiceId:'missing'}),/no longer available/);
  await assert.rejects(f.save({items:[f.line('A',-1),f.line('B')]}),/cannot be negative/);
});

test('three-decimal credit cannot exceed the invoice by a fractional currency unit',async t=>{
 const f=await fixture(t);const precision=f.load('src/lib/money.ts');precision.setMoneyDecimals(3);
 try{
  await assert.rejects(f.save({items:undefined,amount:210.001,vatAmount:10}),/more than the invoice/);
  assert.equal((await f.sql.query('select * from credit_notes')).length,0);
  assert.equal(Number((await f.sql.query("select balance from invoices where id='i'"))[0].balance),210);
 }finally{precision.setMoneyDecimals(2);}
});
