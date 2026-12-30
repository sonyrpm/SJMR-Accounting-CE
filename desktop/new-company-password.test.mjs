import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { booksQuery, closeBooks, createCompany, confirmCompany, handleBooksRequest, initBooks, openCompany, readCompanyRegistry, rememberLicense } from './books-server.mjs';
const token='company-password-test';
async function call(url, body, trusted=true) {
 const response={statusCode:0,body:'',setHeader(){},end(value){this.body=String(value)}};
 const request={method:'POST',headers:trusted?{'x-sjmr-host-token':token}:{},socket:{remoteAddress:'127.0.0.1'},on(event,fn){if(event==='data')fn(Buffer.from(JSON.stringify(body)));if(event==='end')fn()}};
 await handleBooksRequest(request,response,new URL('http://127.0.0.1'+url),18765);
 return {status:response.statusCode,body:JSON.parse(response.body)};
}
const permit=()=>rememberLicense({state:'active',canPost:true,maxClients:5,maxCompanies:5,modules:null});
async function seedAdmin() {await booksQuery("insert into staff_users(id,user_id,username,name,role,is_active,password_hash) values('admin-id','admin-user','admin','Administrator','ADMIN',true,'plain$previous')");}
test('first company requires both credentials and protects PIN replacement',async()=>{
 const password='new-company-pass';
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-password-'));const prev=process.env.SJMR_HOST_OPEN_TOKEN;process.env.SJMR_HOST_OPEN_TOKEN=token;
 try {
  await initBooks(root);permit();
  assert.equal((await call('/__desktop/first-company',{action:'start',profile:{name:'Fresh',country:'AE'}})).status,200);
  await booksQuery("insert into settings(id,company_name,country_code,tax_regime) values('company','Fresh','AE','AE')");await seedAdmin();
  assert.equal((await call('/__desktop/first-company',{action:'finish',adminPassword:password},false)).status,403);
  for(const hiSecPin of [undefined,'','0000','123','abcd']) assert.equal((await call('/__desktop/first-company',{action:'finish',adminPassword:password,hiSecPin})).status,400);
  assert.equal((await call('/__desktop/first-company',{action:'finish',adminPassword:password,hiSecPin:'02468'})).status,200);
  const {replaceCompanyPin}=await import('../src/lib/company-pin.ts');
  const {verifyPassword}=await import('../src/lib/password.ts');
  const readPin=async()=> (await booksQuery("select hi_sec_pin from settings where id='company'"))[0].hi_sec_pin;
  const initial=await readPin();
  assert.ok(initial.startsWith('pbkdf2$') && await verifyPassword('02468',initial));
  const update=(data,id='admin-user')=>replaceCompanyPin({query:booksQuery},id,{pin:'8654',...data});
  await assert.rejects(update({password},'other'),/active administrator/);
  await assert.rejects(update({password:'wrong'}),/Incorrect/);
  await assert.rejects(update({current:'0000'}),/Incorrect/);
  await assert.rejects(update({password,pin:'0000'}),/Choose/);
  assert.equal(await readPin(),initial);
  assert.equal(await update({password}),'RESET_HI_SEC_PIN');
  assert.ok(await verifyPassword('8654',await readPin()));
  await assert.rejects(update({current:'02468',pin:'7586'}),/Incorrect/);
  assert.equal(await update({current:'8654',pin:'7586'}),'CHANGE_HI_SEC_PIN');
  assert.ok(await verifyPassword('7586',await readPin()));
  const expected=password||'admin';
  assert.equal((await call('/__desktop/login',{username:'admin',password:expected})).status,200);
  const hash=(await booksQuery("select password_hash from staff_users where username='admin'"))[0].password_hash;
  assert.ok(hash.startsWith('pbkdf2$'));assert.notEqual(hash,expected);
  assert.equal(JSON.stringify(readCompanyRegistry(root)).includes('adminPassword'),false);
  assert.notEqual((await call('/__desktop/first-company',{action:'finish',adminPassword:'replace-existing'})).status,200);
  assert.equal((await call('/__desktop/login',{username:'admin',password:expected})).status,200);
 }finally{await closeBooks();if(prev===undefined)delete process.env.SJMR_HOST_OPEN_TOKEN;else process.env.SJMR_HOST_OPEN_TOKEN=prev;fs.rmSync(root,{recursive:true,force:true})}
});
test('new company custom/default passwords are isolated; restore confirmation preserves users',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-password-'));const prev=process.env.SJMR_HOST_OPEN_TOKEN;process.env.SJMR_HOST_OPEN_TOKEN=token;
 try{
  await initBooks(root);permit();await booksQuery("insert into settings(id,company_name) values('company','Original')");await seedAdmin();await closeBooks();await initBooks(root);permit();
  const original=readCompanyRegistry(root).active;
  const admin={id:'copy-admin',user_id:'copy-user',username:'admin',name:'Administrator',role:'ADMIN',password_hash:'plain$previous'};
  const made=await createCompany({name:'Second',country:'AE'},admin);permit();await booksQuery("insert into settings(id) values ('company') on conflict do nothing");await confirmCompany({name:'Second',adminPassword:'second-password',hiSecPin:'8765'});
  assert.equal((await call('/__desktop/login',{username:'admin',password:'second-password'})).status,200);
  await openCompany(original);permit();assert.equal((await call('/__desktop/login',{username:'admin',password:'previous'})).status,200);
  const blank=await createCompany({name:'Third',country:'AE'},admin);permit();await assert.rejects(confirmCompany({name:'Third',adminPassword:''}),/8 characters/);
  await booksQuery("insert into settings(id) values ('company') on conflict do nothing");
  await confirmCompany({name:'Third',adminPassword:'third-password',hiSecPin:'4567'});
  assert.equal((await call('/__desktop/login',{username:'admin',password:'third-password'})).status,200);
  await assert.rejects(confirmCompany({name:'Third',adminPassword:'overwrite'}),/No company/);
  const restored=await createCompany({name:'Restored',country:'AE'},admin);permit();await confirmCompany({name:'Restored'});
  assert.equal((await call('/__desktop/login',{username:'admin',password:'previous'})).status,200);
  assert.ok(made.id!==blank.id&&restored.id!==blank.id);
 }finally{await closeBooks();if(prev===undefined)delete process.env.SJMR_HOST_OPEN_TOKEN;else process.env.SJMR_HOST_OPEN_TOKEN=prev;fs.rmSync(root,{recursive:true,force:true})}
});
