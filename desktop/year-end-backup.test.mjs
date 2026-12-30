import { decryptBooksJson, backupIsEncrypted } from "./backup-codec.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {persistYearEndBackup} from './year-end-backup.mjs';
import {assertYearEndBackup} from './year-end-validate.mjs';
test('year-end backup is flushed, read back, scoped to company and retained with SHA256 identity',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-year-backup-'));
 try{
 const file={app:'sjmr-accounting',version:1,tables:{vouchers:[],year_end_runs:[]}};
 const identity=await persistYearEndBackup(root,'company-a',file);assert.match(identity,/company-a\/year-end-.*SHA256 [a-f0-9]{64}$/);
 const files=fs.readdirSync(path.join(root,'books','year-end-backups','company-a'));assert.equal(files.length,1);
 const raw=fs.readFileSync(path.join(root,'books','year-end-backups','company-a',files[0]),'utf8');assert.equal(backupIsEncrypted(raw),true);const saved=JSON.parse(await decryptBooksJson(raw));assert.equal(saved.company_id,'company-a');assert.deepEqual(saved.tables,file.tables);
 await assert.rejects(()=>persistYearEndBackup(root,'../other',file),/Invalid backup company/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('restore refuses system closing vouchers without compatible history',()=>{
 assert.throws(()=>assertYearEndBackup({tables:{vouchers:[{id:'j',source_type:'YEAR_END_CLOSE',source_id:'r'}]}}),/Incomplete year-end/);
 assert.throws(()=>assertYearEndBackup({tables:{year_end_config:[{confirmed:true}],year_end_guard:[],year_end_runs:[{id:'r',action:'CLOSE',journal_id:'missing',backup_ref:'backup'}],year_end_periods:[],year_end_legacy:[],vouchers:[]}}),/does not match/);
});
