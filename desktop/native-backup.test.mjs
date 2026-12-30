// Phase 5 slice 2 (Plan v3 11): native safety-copy names, keep/prune, codec, tool lookup and the test-mode guard (no server needed).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as NB from "./native-backup.mjs";
import { encodeSafetyBackup } from "./backup-codec.mjs";
import { testNativeActive } from "./native-test-mode.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nb-test-"));

test("native copies have their own names and folder, newest first, and keep/prune", () => {
  const folder = tmp();
  fs.mkdirSync(NB.copiesDir(folder), { recursive: true });
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(NB.copiesDir(folder), NB.nativeCopyName("main", new Date(Date.UTC(2026, 9, 30, 10, i)))), "x");
  fs.writeFileSync(path.join(NB.copiesDir(folder), NB.nativeCopyName("other")), "x");
  fs.writeFileSync(path.join(NB.copiesDir(folder), `${NB.nativeCopyName("main")}.part`), "x");
  const list = NB.listNativeCopies(folder, "main");
  assert.equal(list.length, 5);
  assert.ok(list[0].name > list[1].name);
  assert.equal(NB.pruneNativeCopies(folder, "main", 2).length, 3);
  assert.equal(NB.listNativeCopies(folder, "main").length, 2);
  assert.equal(NB.listNativeCopies(folder, "other").length, 1);
});

test("copy codec: plain and encrypted pg_dump archives decode; anything else is refused as damaged", async () => {
  const dump = Buffer.concat([Buffer.from("PGDMP"), Buffer.from([1, 14, 0, 4, 8, 1, 1])]);
  assert.deepEqual(await NB.decodeNativeCopy(dump), dump);
  const enc = await encodeSafetyBackup(new Uint8Array(dump), true);
  assert.notEqual(Buffer.from(enc).subarray(0, 5).toString(), "PGDMP");
  assert.deepEqual(Buffer.from(await NB.decodeNativeCopy(enc)), dump);
  await assert.rejects(() => NB.decodeNativeCopy(Buffer.from([0x1f, 0x8b, 1, 2])), (e) => e.code === "COPY_DAMAGED");
  await assert.rejects(() => NB.decodeNativeCopy(Buffer.from(enc).subarray(0, 40)), (e) => e.code === "COPY_DAMAGED");
});

test("pg tools come only from the configured folder", () => {
  const before = process.env.SJMR_PG_BIN;
  delete process.env.SJMR_PG_BIN;
  assert.throws(() => NB.pgTool("pg_dump", {}), (e) => e.code === "PG_TOOLS_MISSING");
  assert.match(NB.pgTool("pg_dump", { pgBin: "/opt/x" }), /pg_dump/);
  if (before !== undefined) process.env.SJMR_PG_BIN = before;
});

test("native test mode is never active outside a node:test temp folder or without both connections", () => {
  const env = { SJMR_TEST_NATIVE_ADMIN: "{}", SJMR_TEST_NATIVE_APP: "{}", NODE_TEST_CONTEXT: "child" };
  assert.equal(testNativeActive(path.join(os.tmpdir(), "x", "pgdata"), env), true);
  assert.equal(testNativeActive("/srv/books/pgdata", env), false);
  assert.equal(testNativeActive(path.join(os.tmpdir(), "x", "pgdata"), { ...env, NODE_TEST_CONTEXT: "" }), false);
  assert.equal(testNativeActive(path.join(os.tmpdir(), "x", "pgdata"), { ...env, SJMR_TEST_NATIVE_APP: "" }), false);
});

test("native restore and repair keep the old pointer on publication failure and retain a valid new pointer after retirement failure", async () => {
  const pg=(await import('pg')).default, SD=await import('./storage-descriptor.mjs');
  const cp=(await import('node:child_process')).default;
  const {syncBuiltinESMExports}=await import('node:module');
  const {EventEmitter}=await import('node:events'), {PassThrough}=await import('node:stream');
  const RealClient=pg.Client,rename=fs.renameSync,spawn=cp.spawn,dir=tmp();
  try {
    cp.spawn=(_bin,args)=>{
      const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
      process.nextTick(()=>{if(args.includes('--list'))child.stdout.write('1; 0 1 TABLE DATA public fixture\n');child.stdout.end();child.stderr.end();child.emit('close',0);});
      return child;
    };syncBuiltinESMExports();
    for(const mode of ['restoreChosenNativeCopy','repairNativeCompany']){
      for(const fault of ['descriptor','retirement']){
        const companyDir=path.join(dir,mode+'-'+fault);fs.mkdirSync(companyDir);
        const folder=path.join(companyDir,'copies');fs.mkdirSync(NB.copiesDir(folder),{recursive:true});
        const name=NB.nativeCopyName('main',new Date('2026-11-04T10:00:00Z'));fs.writeFileSync(path.join(NB.copiesDir(folder),name),'PGDMP-fixture');
        const old='sjmr_c_fixture',databases=new Set([old]);let renamed=0;
        SD.writeDescriptor(companyDir,{engine:'native',state:'native-live',native:{database:old,clusterId:'fixture'},migrationGeneration:1});
        pg.Client=class{
          async connect(){}async end(){}
          async query(text,params){
            if(/^select 1 from pg_database/.test(text))return {rows:databases.has(params[0])?[{exists:1}]:[]};
            let m=/^create database "([^"]+)"/.exec(text);if(m)databases.add(m[1]);
            m=/^drop database if exists "([^"]+)"/.exec(text);if(m)databases.delete(m[1]);
            m=/^alter database "([^"]+)" rename to "([^"]+)"/.exec(text);if(m){
              assert.equal(SD.readDescriptor(companyDir).native.database,old+'_r2','new books must be published before retiring old books');
              if(fault==='retirement')throw new Error('retirement refused');
              renamed++;assert.ok(databases.delete(m[1]));databases.add(m[2]);
            }
            return {rows:[]};
          }
        };
        fs.renameSync=(from,to)=>{if(fault==='descriptor'&&to===SD.descriptorPath(companyDir))throw Object.assign(new Error('descriptor blocked'),{code:'EACCES'});return rename(from,to);};
        const action=()=>NB[mode]({admin:{user:'fixture'},connection:{pgBin:dir},companyDir,folder,companyId:'main',name});
        if(fault==='descriptor'){
          await assert.rejects(action,e=>e.code==='EACCES');
          assert.equal(databases.has(old),true);assert.equal(renamed,0);assert.equal(SD.readDescriptor(companyDir).native.database,old);
          assert.equal(databases.has(old+'_r2'),false,'unpublished scratch replacement is cleaned up');
        }else{
          const result=await action();assert.equal(result.ok,true);assert.equal(SD.readDescriptor(companyDir).native.database,old+'_r2');
          assert.equal(databases.has(old),true);assert.equal(databases.has(old+'_r2'),true);
        }
        fs.renameSync=rename;
      }
    }
  }finally{pg.Client=RealClient;fs.renameSync=rename;cp.spawn=spawn;syncBuiltinESMExports();fs.rmSync(dir,{recursive:true,force:true});}
});

test("saved native archive must match the dump before rotation, including encrypted copies",async()=>{
  const dir=tmp();
  try {
    const {writeSafetyCopyFile}=await import("./safety-copy-file.mjs");
    const dump=path.join(dir,"original"), file=path.join(dir,"copy");
    const bytes=Buffer.concat([Buffer.from("PGDMP"),Buffer.alloc(4*1024*1024+7,79)]);
    fs.writeFileSync(dump,bytes);
    for(const encrypted of [true,false]){
      await writeSafetyCopyFile(file,bytes,encrypted);
      await NB.verifySavedDump(file,dump,encrypted);
      const changed=fs.readFileSync(file);
      changed[1000]^=1;
      fs.writeFileSync(file,changed);
      await assert.rejects(NB.verifySavedDump(file,dump,encrypted));
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
