import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as BS from './books-server.mjs';

test('temporary restore memory mode has bounded input and free-memory requirements',()=>{
 const MiB=1024*1024;
 assert.equal(BS.restoreCheckMemoryAllowed(8452786,2048*MiB),true);
 assert.equal(BS.restoreCheckMemoryAllowed(8452786,512*MiB),false);
 assert.equal(BS.restoreCheckMemoryAllowed(64*MiB+1,2048*MiB),false);
 assert.equal(BS.restoreCheckMemoryAllowed(NaN,2048*MiB),false);
 assert.equal(BS.restoreCheckMemoryAllowed(-1,2048*MiB),false);
});

test('the disposable restore engine stays in memory and cannot replace an open or existing company',async()=>{
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-memory-check-'));
 const live=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-live-check-'));
 const refused=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-refused-check-'));
 try{
  BS.pinLicense({state:'active',canPost:true,maxCompanies:5,maxClients:5,modules:null});
  await BS.initRestoreCheckBooks(scratch);
  await BS.booksQuery("insert into settings(id,company_name)values('company','Disposable check')");
  assert.equal((await BS.booksQuery("select company_name from settings where id='company'"))[0].company_name,'Disposable check');
  await BS.closeBooks();
  assert.equal(fs.existsSync(path.join(scratch,'books/pgdata/PG_VERSION')),false,'the throw-away restored books were not written to disk');
  await BS.initBooks(live);
  await BS.booksQuery("insert into settings(id,company_name)values('company','Kept books')");
  await assert.rejects(()=>BS.initRestoreCheckBooks(refused),/new empty temporary folder and no open company/);
  assert.equal((await BS.booksQuery("select company_name from settings where id='company'"))[0].company_name,'Kept books');
  await BS.closeBooks();
  await assert.rejects(()=>BS.initRestoreCheckBooks(live),/new empty temporary folder/);
  await BS.initBooks(live);
  assert.equal((await BS.booksQuery("select company_name from settings where id='company'"))[0].company_name,'Kept books','normal company books remain persistent');
 }finally{await BS.closeBooks();BS.pinLicense(null);for(const dir of[scratch,live,refused])fs.rmSync(dir,{recursive:true,force:true});}
});
