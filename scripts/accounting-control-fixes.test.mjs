import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import test, { after } from 'node:test';
import { buildServerFns } from './build-server-fns.mjs';
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, createCompany, openCompany, recordLogin, networkSessionLive, writeLanSettings } from '../desktop/books-server.mjs';
import { handleSuperAdminSecurityHttp, hashSecret } from '../desktop/superadmin-security-store.mjs';
import { windowSessionHeaders } from './test-window-session.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-control-bundle-'));
after(() => fs.rmSync(bundle, { recursive: true, force: true }));
let built;
const token = 'controls-fixture-host';
async function call(body, headers, pathname = '/__desktop/first-company') {
  const req = { method:'POST', headers, socket:{remoteAddress:'127.0.0.1'}, on(e,f){if(e==='data')f(Buffer.from(JSON.stringify(body)));if(e==='end')f();} };
  const res = {statusCode:0,body:'',setHeader(){},end(s){this.body=String(s||'');}};
  await handleBooksRequest(req,res,new URL('http://127.0.0.1'+pathname),18765);
  return {status:res.statusCode,json:JSON.parse(res.body||'{}')};
}
async function profileWriter(profile, { method = 'finishFirstCompany', net = '' } = {}) {
  const { default: ts } = await import("typescript");
  const { default: vm } = await import("node:vm");
  const { webcrypto } = await import("node:crypto");
  const sql = { query: (text, params) => booksQuery(text, params) };
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = { sjmrOffice: { hostPdfToken: async () => token }, sessionStorage: store, localStorage: store };
  const overrides = {
    "../../desktop/backup-codec.mjs": await import("../desktop/backup-codec.mjs"),
    "@/lib/lan-sql": { lanSql: () => sql, isLanSql: () => true },
    "@/lib/local-auth": { netSessionId: () => net },
    "@/lib/local-db": {},
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/server/income-accounts": { ensureOperatingRevenue: async () => {} },
    "@/lib/app-db": { asNum: value => Number(value || 0), asStr: value => String(value ?? "") },
  };
  const cache = new Map();
  const load = file => {
    file = path.resolve(file); if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const text = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file.endsWith(".mjs") ? file + ".ts" : file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = name => {
      if (name in overrides) return overrides[name];
      let next = name.startsWith("@/") ? path.join(repo, "src", name.slice(2)) : path.resolve(path.dirname(file), name);
      if (!path.extname(next)) next += ".ts";
      return load(next);
    };
    const fetch = async (url, init) => {
      assert.ok(['/__desktop/first-company', '/__desktop/companies/confirm'].includes(url));
      const result = await call(JSON.parse(init.body), init.headers, url);
      return new Response(JSON.stringify(result.json), { status: result.status });
    };
    vm.runInNewContext(text, { module: mod, exports: mod.exports, require, console, window, fetch, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, Intl, URL, setTimeout, clearTimeout }, { filename: file });
    return mod.exports;
  };
  await load(path.join(repo, "src/lib/companies.ts"))[method](profile, { adminPassword: "controls-test-password", hiSecPin: "123456" });
  return { load, sql };
}

async function books(t, country = 'AE') {
  built ??= buildServerFns({ outDir: path.join(bundle, 'server-fns') });
  await built;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-controls-'));
  fs.symlinkSync(path.join(repo, 'migrations'), path.join(root, 'migrations'), 'dir');
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  process.env.SJMR_HOST_OPEN_TOKEN = 'controls-fixture-host';
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  await initBooks(root);
  rememberLicense({ state: 'active', canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
  t.after(async () => {
    await closeBooks(); fs.rmSync(root, { recursive: true, force: true });
    for (const [key, value] of [['SJMR_HOST_OPEN_TOKEN', previous.token], ['SJMR_SERVER_FNS_DIR', previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  await profileWriter({name:'Controls fixture',country,stateCode:country==='IN'?'27':'',trn:country==='IN'?'27AAPFU0939F1ZV':'100000000000003'});
  await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active,password_hash) values('a','controls-admin','admin','Controls Admin','ADMIN','{}',true,'plain$fixture')");
  await booksQuery("insert into customers(id,customer_code,name) values('c','C1','Customer')");
  const request = async (name, data, method = 'POST', dev = '', options = {}) => {
    const body = { name, data, method, userId: options.userId || (dev ? 'superadmin-local' : 'controls-admin') };
    const windowUser = !dev && (options.ip || '127.0.0.1') === '127.0.0.1' ? await windowSessionHeaders(body.userId, root) : {};
    const req = { method: 'POST', headers: { 'x-sjmr-host-token': 'controls-fixture-host', ...windowUser, ...(dev ? { 'x-sjmr-superadmin-session': dev } : {}), ...(options.companyId ? { 'x-sjmr-company': options.companyId } : {}) }, socket: { remoteAddress: options.ip || '127.0.0.1' }, on(e, f) { if(e === 'data') f(Buffer.from(JSON.stringify(body))); if(e === 'end') f(); } };
    const res = { statusCode: 0, body: '', setHeader() {}, end(s) { this.body = String(s || ''); } };
    await handleBooksRequest(req, res, new URL('http://127.0.0.1/__desktop/fn'), 18765);
    const answer = JSON.parse(res.body || '{}');
    if (!answer.ok) throw new Error(answer.error || JSON.stringify(answer));
    return answer.value;
  };
  await request('masters.listCustomers', {}, 'GET');
  await request('places.setDefaultPlace', {id:country==='IN'?'place-in-27':'place-dxb'});
  await booksQuery('update customers set place_of_supply_id=$1 where id=$2',[country==='IN'?'place-in-27':'place-dxb','c']);
  if(country==='AE') await request('sales.saveInvoice',{customerId:'c',invoiceDate:'2026-09-01',items:[{description:'Fixture service',quantity:1,unitPrice:1000}],taxRateId:'tax-vat5',paymentMethod:'CREDIT'});
  const developer = async (ip = '') => {
    const ctx = { root, method: 'POST', loopback: true, strictLoopback: true };
    await handleSuperAdminSecurityHttp({ ...ctx, body: { action: 'ensure' } });
    const file = path.join(root, 'books', 'superadmin-security.json');
    const row = JSON.parse(fs.readFileSync(file, 'utf8'));
    row.passwordHash = hashSecret('controls-fixture-password'); row.installPwPending = false;
    fs.writeFileSync(file, JSON.stringify(row));
    if (ip) fs.writeFileSync(path.join(root, 'books', 'dev-remote.json'), JSON.stringify({ ip, until: new Date(Date.now() + 1800000).toISOString() }));
    const login = await handleSuperAdminSecurityHttp({ ...ctx, ...(ip ? { loopback: false, remoteIp: ip } : {}), body: { action: 'login', password: 'controls-fixture-password' } });
    assert.equal(login.status, 200); return login.body.sessionId;
  };
  return { request, developer, root };
}

async function cheque(request, amount, number) {
  return request('sales.saveReceipt', { customerId: 'c', amount, receiptDate: '2026-10-01', paymentMethod: 'PDC', cashAccount: '1005', chequeNo: number, chequeDate: '2026-11-01' });
}

test('two stale PDC drafts post only one clearing journal; retries return the original', async t => {
  const { request } = await books(t);
  const receipt = await cheque(request, 40, 'ONE');
  const input = { kind: 'receivable', id: receipt.id, action: 'CLEARED', clearAccount: '1001' };
  const a = await request('pdc.pdcDraftJournal', input);
  const b = await request('pdc.pdcDraftJournal', input);
  const first = await request('ledger.saveJournal', a);
  const second = await request('ledger.saveJournal', b);
  assert.equal(second.id, first.id, 'a stale second window must get the same completed transition');
  const receiptRow = (await booksQuery('select pdc_status,pdc_status_jv_id from receipts where id=$1', [receipt.id]))[0];
  assert.equal(receiptRow.pdc_status, 'CLEARED');
  assert.equal(receiptRow.pdc_status_jv_id, first.id);
  assert.equal(Number((await booksQuery("select sum(debit-credit) n from voucher_lines where account_code='1001'"))[0].n), 40);
  await request('pdc.markPdcStatus', { kind: 'receivable', id: receipt.id, status: 'CLEARED', jvId: first.id });
});

test('another cheque cannot reuse a consumed clearing journal', async t => {
  const { request } = await books(t);
  const first = await cheque(request, 25, 'FIRST');
  const second = await cheque(request, 25, 'SECOND');
  const draft = await request('pdc.pdcDraftJournal', { kind: 'receivable', id: first.id, action: 'CLEARED', clearAccount: '1001' });
  const jv = await request('ledger.saveJournal', draft);
  await request('pdc.markPdcStatus', { kind: 'receivable', id: first.id, status: 'CLEARED', jvId: jv.id });
  await assert.rejects(request('pdc.markPdcStatus', { kind: 'receivable', id: second.id, status: 'CLEARED', jvId: jv.id }), /another cheque/);
  assert.equal((await booksQuery('select pdc_status from receipts where id=$1', [second.id]))[0].pdc_status, 'PENDING');
  // A historical bad link remains visible to the Auditor; the fix never rewrites it.
  await booksQuery("update receipts set pdc_status='CLEARED',pdc_status_jv_id=$1 where id=$2", [jv.id, second.id]);
  const audit = await request('auditor.runFullAudit', {}, 'GET');
  assert.ok(audit.findings.some(f => f.check === 'Cheque status journal over-allocated'));
});

test('opening cheque allocations cannot exceed their journal; funded groups and retries remain valid', async t => {
  const { request } = await books(t);
  await booksQuery("insert into suppliers(id,supplier_code,name) values('opening-vendor','OPEN-V','Opening Vendor')");
  for (const kind of ['receivable', 'payable']) {
    const holding = kind === 'receivable' ? '1005' : '6003';
    const offset = kind === 'receivable' ? '2000' : '5000';
    const table = kind === 'receivable' ? 'receipts' : 'vendor_payments';
    const make = async number => (await request('pdc.createManualPdc', { kind, partyId: kind === 'receivable' ? 'c' : 'opening-vendor', amount: 100, chequeNo: `${kind}-${number}`, chequeDate: '2026-11-01', offsetCode: offset })).pdc;
    const a = await make('A'), b = await make('B');
    const seed = async (id, amount, no) => {
      await booksQuery("insert into vouchers(id,entry_no,voucher_date,voucher_type,source_type) values($1,$2,'2026-10-01','JOURNAL','Manual')", [id, no]);
      for (const [code, debit, credit] of kind === 'receivable' ? [[holding, amount, 0], [offset, 0, amount]] : [[offset, amount, 0], [holding, 0, amount]]) {
        await booksQuery('insert into voucher_lines(id,voucher_id,account_code,account_name,debit,credit) values($1,$2,$3,$3,$4,$5)', [`${id}-${code}`, id, code, debit, credit]);
      }
    };
    const single = `opening-single-${kind}`;
    await seed(single, 100, kind === 'receivable' ? 90001 : 90003);
    const mark = (id, jvId) => request('pdc.markPdcStatus', { kind, id, status: 'PENDING', jvId });
    const settled = await Promise.allSettled([mark(a.id, single), mark(b.id, single)]);
    assert.equal(settled.filter(r => r.status === 'fulfilled').length, 1, 'one journal must not fund two whole cheques');
    assert.match(String(settled.find(r => r.status === 'rejected')?.reason), /holding account|allocated/i);
    const linked = await booksQuery(`select id from ${table} where pdc_open_jv_id=$1`, [single]);
    assert.equal(linked.length, 1);
    await mark(linked[0].id, single);
    const waiting = linked[0].id === a.id ? b.id : a.id;
    const c = await make('C'), grouped = `opening-group-${kind}`;
    await seed(grouped, 200, kind === 'receivable' ? 90002 : 90004);
    await mark(waiting, grouped); await mark(c.id, grouped); await mark(c.id, grouped);
    assert.equal(Number((await booksQuery(`select sum(amount) n from ${table} where pdc_open_jv_id=$1`, [grouped]))[0].n), 200);
  }
});

test('invalid PDC clearing lines roll back the journal as well as status', async t => {
  const { request } = await books(t);
  const receipt = await cheque(request, 40, 'ROLLBACK');
  const draft = await request('pdc.pdcDraftJournal', { kind: 'receivable', id: receipt.id, action: 'CLEARED', clearAccount: '1001' });
  const before = Number((await booksQuery('select count(*)::int n from vouchers'))[0].n);
  draft.lines = [{ code: '1001', debit: 40 }, { code: '7000', credit: 40 }];
  await assert.rejects(request('ledger.saveJournal', draft), /holding account/);
  assert.equal(Number((await booksQuery('select count(*)::int n from vouchers'))[0].n), before);
  assert.equal((await booksQuery('select pdc_status from receipts where id=$1', [receipt.id]))[0].pdc_status, 'PENDING');
  await booksQuery("create function controls_fail_audit() returns trigger language plpgsql as $$ begin if NEW.action='PDC_CLEARED' then raise exception 'forced audit failure'; end if; return NEW; end $$");
  await booksQuery('create trigger controls_audit_stop before insert on audit_logs for each row execute function controls_fail_audit()');
  const correct = await request('pdc.pdcDraftJournal', { kind: 'receivable', id: receipt.id, action: 'CLEARED', clearAccount: '1001' });
  await assert.rejects(request('ledger.saveJournal', correct), /forced audit failure|transaction is aborted/);
  assert.equal(Number((await booksQuery('select count(*)::int n from vouchers'))[0].n), before);
  assert.equal((await booksQuery('select pdc_status from receipts where id=$1', [receipt.id]))[0].pdc_status, 'PENDING');
});

for (const status of ['CLEARED', 'BOUNCED', 'CANCELLED']) test(`payable cheque ${status} is atomic and repeatable`, async t => {
  const { request } = await books(t);
  const supplier = await request('masters.saveSupplier', { name: 'Fixture Supplier' });
  await request('purchases.savePurchase', { supplierId: supplier.id, supplierInvNo: 'FIXTURE', purchaseDate: '2026-09-01', items: [{ description: 'Expense', quantity: 1, unitPrice: 1000 }], chargeType: 'EXPENSE', taxRateId: 'tax-vat5', paymentMethod: 'CREDIT' });
  const payment = await request('purchases.saveVendorPayment', { supplierId: supplier.id, amount: 40, paymentDate: '2026-10-01', paymentMethod: 'PDC', cashAccount: '6003', chequeNo: 'PAYABLE', chequeDate: '2026-11-01' });
  const draft = await request('pdc.pdcDraftJournal', { kind: 'payable', id: payment.id, action: status, clearAccount: '1001' });
  const a = await request('ledger.saveJournal', draft);
  const b = await request('ledger.saveJournal', draft);
  assert.equal(a.id, b.id);
  assert.equal((await booksQuery('select pdc_status from vendor_payments where id=$1', [payment.id]))[0].pdc_status, status);
  assert.equal(Number((await booksQuery("select sum(debit-credit) n from voucher_lines where account_code='6003'"))[0].n), 0);
});

test('UAE and India round trips preserve every table, posted tax and stock; stale windows cannot post across companies', async t => {
  const { request } = await books(t);
  const activate = () => rememberLicense({ state: 'active', canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
  const switchTo = async (id, sessionId) => { await openCompany(id, { sessionId }); activate(); };
  writeLanSettings({ rememberSignIn: { enabled: true, hours: 12 } });
  const snapshot = async () => {
    const out = {};
    const tables = await booksQuery("select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name");
    for (const { table_name: name } of tables) {
      const row = (await booksQuery(`select count(*)::int n, coalesce(md5(string_agg(t::text,'' order by t::text)), '') h from "${name}" t`))[0];
      out[name] = `${row.n}:${row.h}`;
    }
    return out;
  };
  const transactions = async (country) => {
    await request('masters.listItems', {}, 'GET');
    const categoryId = (await booksQuery("select id from inventory_categories where prefix='FL'"))[0].id;
    const item = await request('masters.saveItem', { name: `${country} filter`, category_id: categoryId, unit: 'NOS', item_kind: 'INVENTORY', stock_qty: 0, cost_price: 0, sale_price: 100, ...(country === 'IN' ? { hsn_code: '8421' } : {}) });
    const supplier = await request('masters.saveSupplier', { name: `${country} supplier`, ...(country === 'IN' ? { place_of_supply_id: 'place-in-27' } : {}) });
    if (country === 'IN') await booksQuery("update suppliers set place_of_supply_id='place-in-27' where id=$1", [supplier.id]);
    const taxRateId = country === 'IN' ? 'tax-gst18' : 'tax-vat5';
    await request('purchases.savePurchase', { supplierId: supplier.id, supplierInvNo: `${country}-FIXTURE`, purchaseDate: '2026-09-02', items: [{ itemId: item.id, description: `${country} filter`, quantity: 10, unitPrice: 50 }], taxRateId, paymentMethod: 'CREDIT' });
    await request('sales.saveInvoice', { customerId: 'c', invoiceDate: '2026-09-03', items: [{ itemId: item.id, description: `${country} filter`, quantity: 2, unitPrice: 100 }], taxRateId, paymentMethod: 'CREDIT' });
    assert.equal(Number((await booksQuery('select stock_qty from items where id=$1', [item.id]))[0].stock_qty), 8);
    const tb = (await booksQuery('select sum(debit) dr,sum(credit) cr from voucher_lines'))[0];
    assert.equal(Number(tb.dr), Number(tb.cr));
    assert.equal((await request('auditor.runFullAudit', {}, 'GET')).errors, 0);
  };
  await transactions('AE');
  const admin = (await booksQuery("select * from staff_users where user_id='controls-admin'"))[0];
  const login = () => recordLogin({ username: 'admin', name: 'Controls Admin', role: 'ADMIN', user_id: 'controls-admin' }, '127.0.0.1', '');
  login();
  const ae = await snapshot();
  const created = await createCompany({ name: 'India fixture', country: 'IN' }, admin);
  activate();
  await profileWriter({ name: 'India fixture', country: 'IN', stateCode: '27', trn: '27AAPFU0939F1ZV' }, { method: 'finishNewCompany', net: login() });
  // As in the program: the last step sets the Administrator password and the window signs in again. A sign-in from before that step was ended by
  // the staff check (Fix 915) when it looked between the two, so this test failed on a fast computer.
  const sidIN = login();
  await booksQuery("insert into customers(id,customer_code,name,place_of_supply_id) values('c','C1','India Customer','place-in-27')");
  await transactions('IN');
  const india = await snapshot();
  // Creation intentionally signs the first company out. Establish fresh remembered sessions via normal switching.
  await switchTo('main', sidIN);
  const currentAE = login();
  assert.deepEqual(await snapshot(), ae);
  assert.equal(networkSessionLive(sidIN), null);
  await switchTo(created.id, currentAE);
  assert.ok(networkSessionLive(sidIN));
  assert.deepEqual(await snapshot(), india);
  await assert.rejects(request('sales.saveInvoice', { customerId: 'c', invoiceDate: '2026-09-04', items: [{ description: 'MUST NOT POST', quantity: 1, unitPrice: 1 }], taxRateId: 'tax-vat5', paymentMethod: 'CREDIT' }, 'POST', '', { companyId: 'main' }), /company was changed/i);
  assert.deepEqual(await snapshot(), india, 'refused stale UAE request must change no India table');
  await Promise.all([openCompany(created.id, { sessionId: sidIN }), openCompany(created.id, { sessionId: sidIN })]);
  assert.ok(networkSessionLive(sidIN));
  assert.deepEqual(await snapshot(), india);
  await switchTo('main', sidIN);
  assert.ok(networkSessionLive(currentAE));
  assert.deepEqual(await snapshot(), ae);
  await assert.rejects(request('masters.saveCustomer', { name: 'MUST NOT CROSS' }, 'POST', '', { companyId: created.id }), /company was changed/i);
  assert.deepEqual(await snapshot(), ae, 'refused stale India request must change no UAE table');
});
