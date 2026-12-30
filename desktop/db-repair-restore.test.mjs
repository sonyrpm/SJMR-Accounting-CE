import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findListedCopy, swapInCopy } from "./db-repair-restore.mjs";

test("a failed open does not rename the live books", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-swap-"));
  const live = path.join(dir, "pgdata");
  fs.mkdirSync(live);
  fs.writeFileSync(path.join(live, "old.txt"), "keep");
  try {
    const failed = await swapInCopy({ pgdata: live, file: "copy.gz", restore: async () => { throw new Error("bad copy"); } });
    assert.equal(failed.ok, false);
    assert.equal(fs.readFileSync(path.join(live, "old.txt"), "utf8"), "keep");
    assert.equal(fs.readdirSync(dir).some((name) => name.includes("before-restore-")), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a chosen copy replaces the live folder only after it opens, and the old books are kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-swap-"));
  const live = path.join(dir, "pgdata");
  fs.mkdirSync(live);
  fs.writeFileSync(path.join(live, "old.txt"), "keep");
  try {
    const done = await swapInCopy({
      pgdata: live,
      file: path.join(dir, "books-main-copy.gz"),
      restore: async (_file, target) => { fs.mkdirSync(target, { recursive: true }); fs.writeFileSync(path.join(target, "new.txt"), "restored"); },
    });
    assert.equal(done.ok, true);
    assert.equal(fs.readFileSync(path.join(live, "new.txt"), "utf8"), "restored");
    assert.equal(fs.existsSync(path.join(live, "old.txt")), false);
    assert.equal(fs.readFileSync(path.join(done.aside, "old.txt"), "utf8"), "keep");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("only a listed copy name is accepted", () => {
  const copies = [{ name: "books-main-a.gz", file: "/safe/books-main-a.gz" }];
  assert.equal(findListedCopy(copies, "books-main-a.gz")?.file, "/safe/books-main-a.gz");
  assert.equal(findListedCopy(copies, "../other.gz"), null);
  assert.equal(findListedCopy(copies, "books-main-a.gz/../../x"), null);
});

test("promotion failure restores the previous live folder and restart recovers a persisted journal", async () => {
  const {recoverCopySwap}=await import('./db-repair-restore.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-swap-fault-')),live=path.join(dir,'pgdata');
  const rename=fs.renameSync;
  try {
    fs.mkdirSync(live);fs.writeFileSync(path.join(live,'old'),'original');
    fs.renameSync=(from,to)=>{if(from===live+'.before-restore-new'&&to===live)throw Object.assign(new Error('promotion refused'),{code:'EPERM'});return rename(from,to);};
    const result=await swapInCopy({pgdata:live,file:'copy',restore:async(_,tmp)=>{fs.mkdirSync(tmp);fs.writeFileSync(path.join(tmp,'new'),'replacement');}});
    assert.equal(result.ok,false);assert.equal(fs.readFileSync(path.join(live,'old'),'utf8'),'original');
    fs.renameSync=rename;
    const aside=live+'-before-restore-crash';fs.renameSync(live,aside);
    fs.writeFileSync(live+'.restore-journal.json',JSON.stringify({version:1,hadLive:true,tmp:'pgdata.before-restore-new',aside:path.basename(aside)}));
    assert.equal(recoverCopySwap(live),true);assert.equal(fs.readFileSync(path.join(live,'old'),'utf8'),'original');
    assert.equal(fs.existsSync(live+'.restore-journal.json'),false);
  } finally {fs.renameSync=rename;fs.rmSync(dir,{recursive:true,force:true});}
});

test("restore recovery rejects a record that points outside this company", async () => {
 const {recoverCopySwap}=await import('./db-repair-restore.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-swap-invalid-')),live=path.join(dir,'pgdata');
 try{fs.mkdirSync(live);fs.writeFileSync(live+'.restore-journal.json',JSON.stringify({version:1,hadLive:true,tmp:'../other',aside:'pgdata-before-restore-x'}));assert.throws(()=>recoverCopySwap(live),/invalid/);assert.ok(fs.existsSync(live));}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});
