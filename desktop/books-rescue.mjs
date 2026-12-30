// Fix 218: damaged books after a crash (power loss, blue screen). The books database cannot open any more and aborts at start-up.
// This module checks the books of every company (each in its own process, on a copy, so a damaged folder is never touched by the test)
// and puts the newest GOOD safety copy back. Nothing is deleted: a damaged folder is only renamed (pgdata-damaged-<time>).
// It does not import books-server (that file imports this one): the restore function and the company list are passed in.
import fs from "node:fs";
import crypto from "node:crypto";
import { promoteCopyFolder, recoverCopySwap } from "./db-repair-restore.mjs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export class BooksDamagedError extends Error {
  constructor(problem) {
    super(problem.message);
    this.code = "BOOKS_DAMAGED";
    this.problem = problem;
  }
}

/** A start failure that is about the computer (busy file, no space, no memory), not about damaged books. */
export function looksTransient(err) {
  return /EBUSY|EPERM|EACCES|ENOSPC|EMFILE|ENOMEM|out of memory|address already in use/i.test(String(err && err.message ? err.message : err));
}

export function copyTime(copy) {
  const m = /(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z/.exec(String(copy?.name || ""));
  if (m) return `${m[1]} ${m[2]}:${m[3]} UTC`;
  return `${String(copy?.at || "").slice(0, 16).replace("T", " ")} UTC`;
}

/** The notice the window shows when the books of the company that should open cannot be opened. */
export function damagedProblem({ pgdata, copy, error }) {
  const lines = [
    "The books of this company could not be opened. This usually happens after a crash or a power cut while the program was saving.",
    "",
    path.resolve(pgdata),
    "",
    "Nothing was deleted and nothing new was created.",
    "",
  ];
  if (copy) {
    lines.push(
      `Repair puts back the newest good safety copy: ${copy.name} (made ${copyTime(copy)}).`,
      "Work done after that time is not in the copy. The damaged files are kept next to the books (pgdata-damaged-...).",
    );
  } else {
    lines.push("No safety copy of this company was found, so it cannot be repaired from here. Do not delete anything and send books-startup.log to the developer.");
  }
  if (error) lines.push("", `Technical reason: ${String(error).slice(0, 160)}`);
  return { kind: "damaged", message: lines.join("\n"), pgdata: path.resolve(pgdata), copyFile: copy ? copy.file : "", copyName: copy ? copy.name : "" };
}

const PROBE_CODE = `
const [dir, pgHref, fsHref] = process.argv.slice(1);
try {
  const { PGlite } = await import(pgHref);
  const { NodeFS } = await import(fsHref);
  const db = new PGlite({ fs: new NodeFS(dir) });
  await db.waitReady;
  const tables = Number((await db.query("select count(*)::int as c from information_schema.tables where table_schema = 'public'")).rows[0].c);
  let invoices = -1;
  try { invoices = Number((await db.query("select count(*)::int as c from invoices")).rows[0].c); } catch {}
  await db.close();
  console.log(JSON.stringify({ ok: tables > 0, tables, invoices }));
  process.exit(tables > 0 ? 0 : 3);
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err).slice(0, 300) }));
  process.exit(3);
}
`;

// Fix 449: runs the heal statements on a closed PGlite company in its own process (same way as the probe).
const HEAL_CODE = `
const [dir, pgHref, fsHref, list] = process.argv.slice(1);
try {
  const { PGlite } = await import(pgHref);
  const { NodeFS } = await import(fsHref);
  const db = new PGlite({ fs: new NodeFS(dir) });
  await db.waitReady;
  for (const text of JSON.parse(list)) { try { await db.query(text); } catch {} }
  await db.close();
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err).slice(0, 300) }));
  process.exit(3);
}
`;

export function healBooksFolder({ install, dir, statements, timeoutMs = 120000 }) {
  return runBooksChild({ install, dir, code: HEAL_CODE, extra: [JSON.stringify(statements)], timeoutMs });
}

/** Opens one books folder in its own process (a damaged folder can end the process) and answers { ok, tables, invoices } or { ok:false, error }. */
export function probeBooksFolder({ install, dir, timeoutMs = 120000 }) {
  return runBooksChild({ install, dir, code: PROBE_CODE, extra: [], timeoutMs });
}

function runBooksChild({ install, dir, code, extra, timeoutMs }) {
  const base = path.join(install, "node_modules", "@electric-sql", "pglite", "dist");
  const args = ["--input-type=module", "-e", code, dir, pathToFileURL(path.join(base, "index.js")).href, pathToFileURL(path.join(base, "fs", "nodefs.js")).href, ...extra];
  return new Promise((resolve) => {
    let text = "";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish({ ok: false, error: `No answer within ${Math.round(timeoutMs / 1000)} seconds.` });
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      text += d;
    });
    child.stderr.on("data", (d) => {
      text += d;
    });
    child.on("error", (err) => finish({ ok: false, error: String(err && err.message ? err.message : err) }));
    child.on("close", (code) => {
      const line = text.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
      if (line) {
        try {
          return finish(JSON.parse(line));
        } catch {
          /* fall through */
        }
      }
      finish({ ok: false, error: `${code === 0 ? "No answer." : `The books program stopped while opening these books (exit ${code}).`} ${text.replace(/\s+/g, " ").slice(0, 160)}` });
    });
  });
}

function tag(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * Checks every company. `companies` = [{ id, name, dir }]. The open company is reported as 'open' (it works, it is the one running).
 * Others are tested on a copy: ok / lock (only a leftover lock file from the crash) / damaged / missing.
 */
export async function checkCompanies({ install, companies, openDir = "", workDir, probe = probeBooksFolder }) {
  const results = [];
  const key = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  for (const c of companies) {
    if (openDir && key(c.dir) === key(openDir)) {
      results.push({ ...c, state: "open" });
      continue;
    }
    if (!fs.existsSync(c.dir)) {
      results.push({ ...c, state: "missing" });
      continue;
    }
    const test = path.join(workDir, `test-${tag(c.id)}`);
    try {
      fs.mkdirSync(workDir, { recursive: true });
      fs.rmSync(test, { recursive: true, force: true });
      fs.cpSync(c.dir, test, { recursive: true });
      let r = await probe({ install, dir: test });
      let lockOnly = false;
      if (!r.ok && fs.existsSync(path.join(test, "postmaster.pid"))) {
        fs.rmSync(path.join(test, "postmaster.pid"), { force: true });
        const again = await probe({ install, dir: test });
        if (again.ok) {
          r = again;
          lockOnly = true;
        }
      }
      results.push({ ...c, state: r.ok ? (lockOnly ? "lock" : "ok") : "damaged", tables: r.tables, invoices: r.invoices, error: r.ok ? "" : r.error || "" });
    } catch (err) {
      // not being able to copy or test (no disk space) is not a verdict on the books
      results.push({ ...c, state: "unknown", error: String(err && err.message ? err.message : err).slice(0, 200) });
    } finally {
      fs.rmSync(test, { recursive: true, force: true });
    }
  }
  try {
    fs.rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* leftovers are harmless */
  }
  return results;
}

/**
 * Puts the newest good safety copy back as `pgdata`. `copies` newest first ({ name, file, at }); `restore(file, target)` must
 * open the copy and throw when it is not good (books-server's restoreSafetyCopyFile). The damaged folder is renamed, never deleted.
 */
export async function repairDamagedBooks({ pgdata, copies, restore, now = new Date() }) {
  recoverCopySwap(pgdata);
  if (!copies.length) return { ok: false, error: "No safety copy of this company was found. Nothing was changed." };
  const tried = [];
  for (const copy of copies) {
    const tmp = `${pgdata}.repair-new`;
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      await restore(copy.file, tmp);
    } catch (err) {
      tried.push(`${copy.name}: ${String(err && err.message ? err.message : err).slice(0, 120)}`);
      fs.rmSync(tmp, { recursive: true, force: true });
      continue;
    }
    const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
    let aside = `${pgdata}-damaged-${stamp}`;
    if (fs.existsSync(aside)) aside += `-${crypto.randomBytes(4).toString("hex")}`;
    try { promoteCopyFolder({ pgdata, tmp, aside }); }
    catch (err) { return { ok: false, error: `The repaired books were not put in place. ${err.message}`, tried }; }
    return { ok: true, copy, aside: fs.existsSync(aside) ? aside : "", tried };
  }
  return { ok: false, error: `No safety copy of this company opens. Nothing was changed. (${tried.join("; ")})`, tried };
}
