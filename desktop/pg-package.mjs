// "Database engine" on the main PC (option B, Owner 2026-11-03): get the PostgreSQL package and set PostgreSQL up.
// A licence that has the postgresEngine permission may (1) download the package from the licence server (hash announced by the server,
// checked here and again by the elevated installer), or (2) pick a package file the developer sent (its SHA-256 must match what the
// licence server announces; offline, the administrator types the SHA-256 the developer gave). Then the elevated installer runs
// (one Windows administrator prompt). Never throws: every answer is { ok, ... } in plain words.
import { cliFailureReason, cliLogMark } from "./native-cli-log.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { elevatedNodeCommand } from "./elevate.mjs";
import { readInstallEngine } from "./install-engine.mjs";
import { postgresAllowed } from "./licence-modules.mjs";
import { installedPgVersion, isNewerPackage } from "./native-package-update.mjs";

const PACKAGE_NAME = /^SJMR-PostgreSQL-Package-[A-Za-z0-9._-]{1,60}\.zip$/;
const HEX64 = /^[0-9a-f]{64}$/;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (c) => hash.update(c));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function runElevated(command) {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true, timeout: 1_800_000 },
      (err) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0 }));
  });
}

/** The announced package, or null. The local file name is built here, never taken from the server. */
export function infoFrom(answer) {
  if (!answer || answer.ok !== true) return null;
  const size = Number(answer.size);
  const sha = String(answer.sha256 || "").toLowerCase();
  const version = String(answer.version || "");
  if (!HEX64.test(sha) || !Number.isInteger(size) || size < 1_000_000 || size > 2_000_000_000) return null;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(version)) return null;
  const name = `SJMR-PostgreSQL-Package-${version}.zip`;
  if (!PACKAGE_NAME.test(name)) return null;
  return { version, build: String(answer.build || "").slice(0, 40), size, sha256: sha, name };
}

export function createPgPackage({ api, licence, dir, installDir, root, fetchImpl = fetch, run = runElevated, platform = process.platform, timeoutMs = 20000 }) {
  const base = String(api || "").replace(/\/+$/, "");
  let state = { status: "idle", info: null, done: 0, total: 0, error: "", file: "", source: "" };
  let job = null;
  const identity = () => { try { return typeof licence === "function" ? licence() : null; } catch { return null; } };
  const engine = () => { try { return readInstallEngine(installDir); } catch { return { chosen: "pglite", pgInstalled: false, preview: false }; } };
  const bundle = () => {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(installDir, "postgresql-bundle.json"), "utf8"));
      const file = path.join(installDir, "postgresql-bundle.zip");
      if (info.format !== 1 || !HEX64.test(info.sha256) || !/^[A-Za-z0-9._-]{1,40}$/.test(info.version) || !Number.isSafeInteger(info.size) || info.size < 1 || info.size > 2_000_000_000) return null;
      if (!fs.statSync(file).isFile() || fs.statSync(file).size !== info.size) return null;
      return { file, info: { ...info, name: "postgresql-bundle.zip", build: "" } };
    } catch { return null; }
  };
  const snapshot = () => {
    const e = engine();
    const installedVersion = e.pgInstalled ? installedPgVersion(installDir) : "";
    const updateAvailable = Boolean(e.pgInstalled && installedVersion && state.info && state.info.version && isNewerPackage(installedVersion, state.info.version).ok);
    return { ...state, info: state.info ? { ...state.info } : null, bundled: Boolean(bundle()), windows: platform === "win32", installed: e.pgInstalled && e.chosen === "native", filesPresent: e.pgInstalled, engine: e.chosen === "native" && e.pgInstalled ? "native" : "pglite", installedVersion, updateAvailable, leftover: Boolean(e.pgPartial) };
  };

  async function post(route, body, signal) {
    return fetchImpl(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json", ...(body && body.range ? { range: body.range } : {}) }, body: JSON.stringify({ installId: body.installId, licenseId: body.licenseId }), signal });
  }

  async function readyFile(info) {
    const file = path.join(dir, info.name);
    try {
      const st = fs.statSync(file);
      if (st.size === info.size && (await sha256File(file)) === info.sha256) return file;
    } catch { /* not there or not complete */ }
    return "";
  }

  async function check() {
    const id = identity();
    // Community Edition: there is no licence server to announce a package. PostgreSQL comes with setup, or from a package file.
    if (!id || !base) { state = { ...state, status: "idle", error: "The Community Edition has no package server. Install PostgreSQL from the package included with setup, or choose a package file.", info: null }; return { ok: false, error: state.error }; }
    try {
      const res = await post("/v1/pg/info", id, AbortSignal.timeout(timeoutMs));
      const answer = await res.json().catch(() => ({}));
      if (res.status === 403) { state = { ...state, status: "idle", info: null, error: typeof answer.error === "string" && answer.error.trim() ? answer.error.trim().slice(0, 500) : "The licence server refused the PostgreSQL package request. Refresh the licence on this PC and try again." }; return { ok: false, error: state.error }; }
      if (res.status === 404) { state = { ...state, status: "idle", info: null, error: typeof answer.error === "string" && answer.error.trim() ? answer.error.trim().slice(0, 500) : "The PostgreSQL package is not published yet. Ask the developer." }; return { ok: false, error: state.error }; }
      if (!res.ok) { state = { ...state, status: "idle", error: "The licence server did not accept the request." }; return { ok: false, error: state.error }; }
      const info = infoFrom(answer);
      if (!info) { state = { ...state, status: "idle", error: "The licence server sent a package description that could not be used." }; return { ok: false, error: state.error }; }
      if (state.status === "downloading" || state.status === "installing") return { ok: true, state: snapshot() };
      const file = await readyFile(info);
      state = { status: file ? "ready" : "available", info, done: file ? info.size : 0, total: info.size, error: "", file, source: file ? "download" : "" };
      return { ok: true, state: snapshot() };
    } catch {
      state = { ...state, status: state.status === "downloading" ? state.status : "idle", error: "The licence server could not be reached." };
      return { ok: false, error: state.error };
    }
  }

  async function downloadNow() {
    const id = identity();
    const info = state.info;
    if (!id || !info) return;
    const final = path.join(dir, info.name);
    const part = `${final}.part`;
    state = { ...state, status: "downloading", error: "", done: 0, total: info.size };
    try {
      fs.mkdirSync(dir, { recursive: true });
      let have = 0;
      try { have = fs.statSync(part).size; } catch { have = 0; }
      if (have >= info.size) { fs.rmSync(part, { force: true }); have = 0; }
      const res = await post("/v1/pg/download", { ...id, ...(have > 0 ? { range: `bytes=${have}-` } : {}) });
      if (!(res.status === 200 || (res.status === 206 && have > 0)) || !res.body) throw new Error("The licence server did not send the package.");
      if (res.status === 200) have = 0;
      let done = have;
      state = { ...state, done };
      await pipeline(
        Readable.fromWeb(res.body),
        new Transform({ transform(chunk, enc, cb) { done += chunk.length; if (done > info.size) return cb(new Error("The package is larger than announced.")); state = { ...state, done }; cb(null, chunk); } }),
        fs.createWriteStream(part, { flags: have > 0 ? "a" : "w" }),
      );
      if (done !== info.size) throw new Error("The download was cut short. Press Download again to continue.");
      if ((await sha256File(part)) !== info.sha256) { fs.rmSync(part, { force: true }); throw new Error("The downloaded package does not match its SHA-256. It was deleted."); }
      fs.renameSync(part, final);
      state = { ...state, status: "ready", done: info.size, error: "", file: final, source: "download" };
    } catch (err) {
      state = { ...state, status: "available", error: err instanceof Error ? err.message : "The download failed." };
    }
  }

  function download() {
    if (state.status === "downloading") return { ok: true, state: snapshot() };
    if (!state.info) return { ok: false, error: "Check for the package first." };
    job = downloadNow().finally(() => { job = null; });
    return { ok: true, state: snapshot() };
  }

  /** A package file the administrator picked. Its SHA-256 must match the server's (or the one typed from the developer's mail). */
  async function useFile(file, typedSha = "") {
    const f = String(file || "").trim();
    if (!f || !/\.zip$/i.test(f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return { ok: false, error: "Choose the PostgreSQL package file (a .zip file)." };
    let expected = state.info ? state.info.sha256 : "";
    if (!expected) {
      const hint = await check();
      if (hint.ok && state.info) expected = state.info.sha256;
    }
    const typed = String(typedSha || "").trim().toLowerCase();
    if (!expected && HEX64.test(typed)) expected = typed;
    if (!expected) return { ok: false, needHash: true, error: "Type the SHA-256 published with this package file." };
    const got = await sha256File(f);
    if (got !== expected) {
      // Only the first 12 characters of each hash are shown: enough to tell two packages apart, never the whole value.
      const wanted = state.info && state.info.version ? `${state.info.version}, ` : "";
      return { ok: false, error: `This file is not the package for this licence (its SHA-256 does not match). It was not used. This file: ${got.slice(0, 12)}... The licence is offered: ${wanted}${String(expected).slice(0, 12)}...` };
    }
    state = { ...state, status: "ready", file: f, source: "file", error: "", done: 0, total: 0, info: state.info || { version: "", build: "", size: fs.statSync(f).size, sha256: expected, name: path.basename(f) } };
    return { ok: true, state: snapshot() };
  }

  /** Runs the elevated installer on the ready file. The hash is given to it again: it checks the file before it unpacks anything. */
  async function install({ takeService = false } = {}) {
    if (platform !== "win32") return { ok: false, error: "PostgreSQL can be set up on the Windows main PC only." };
    if (engine().pgInstalled) return { ok: false, error: "PostgreSQL is already installed on this PC." };
    // Prefer a file explicitly selected/downloaded by the administrator; otherwise use this setup's local package.
    if (state.status !== "ready") {
      const local = bundle();
      if (local) {
        if ((await sha256File(local.file)) !== local.info.sha256) return { ok: false, error: "The PostgreSQL package included with setup is damaged. Run setup again." };
        state = { ...state, status: "ready", file: local.file, info: local.info, source: "bundle", error: "" };
      }
    }
    if (state.status !== "ready" || !state.file || !state.info || !HEX64.test(state.info.sha256)) return { ok: false, error: "No package is ready. Download it or choose the file first." };
    const keep = state;
    state = { ...state, status: "installing", error: "" };
    const flags = { zip: state.file, hash: state.info.sha256, root, install: installDir };
    if (takeService === true) flags["take-service"] = "yes"; // only after the administrator confirmed it on the screen
    const command = elevatedNodeCommand(installDir, "install-package", flags, { userArg: true });
    const mark = cliLogMark(root);
    const r = await run(command);
    if (r.code !== 0) {
      // The elevated window is hidden: the step's own plain reason is read from books\native\cli.log instead of showing a bare code.
      const reason = r.code === 1223 ? null : cliFailureReason(root, mark);
      const why = r.code === 1223 ? "Windows permission was not given." : reason ? `The PostgreSQL setup stopped at "${reason.step}": ${reason.text} Nothing was changed.` : `The PostgreSQL setup stopped (code ${r.code}). Nothing was changed.`;
      state = { ...keep, status: "ready", error: why };
      // The database service is held by another copy of the program: the screen may offer to make THIS install the owner (asks first).
      const held = reason && reason.step === "service" ? /already runs the books of another install \((.+?)\)/.exec(reason.text) : null;
      return { ok: false, error: `${why} Your books are not affected.`, ...(held ? { takeServiceOffer: { other: held[1] } } : {}) };
    }
    if (!engine().pgInstalled) { state = { ...keep, status: "ready", error: "The setup finished but PostgreSQL is not there." }; return { ok: false, error: state.error }; }
    state = { ...keep, status: "done", error: "" };
    return { ok: true, state: snapshot() };
  }

  /**
   * Update (Owner 2026-11-03): a newer package of the SAME major version replaces the installed program files. One Windows administrator prompt.
   * The elevated step puts the old files back on any failure; here success is judged by the exit code AND by the installed version having
   * changed (the result file only carries the plain-words reason of a failure).
   */
  async function update() {
    if (platform !== "win32") return { ok: false, error: "PostgreSQL can be updated on the Windows main PC only." };
    const e = engine();
    if (!e.pgInstalled) return { ok: false, error: "PostgreSQL is not set up on this PC." };
    if (state.status !== "ready" || !state.file || !state.info || !HEX64.test(state.info.sha256)) return { ok: false, error: "No package is ready. Download it or choose the file first." };
    const from = installedPgVersion(installDir);
    if (state.info.version) { const n = isNewerPackage(from, state.info.version); if (!n.ok) return { ok: false, error: n.reason }; }
    const keep = state;
    state = { ...state, status: "installing", error: "" };
    fs.mkdirSync(dir, { recursive: true });
    const resultFile = path.join(dir, `pg-update-result-${process.pid}.json`);
    try { fs.rmSync(resultFile, { force: true }); } catch { /* a stale file is overwritten */ }
    const command = elevatedNodeCommand(installDir, "update-package", { zip: state.file, hash: state.info.sha256, root, install: installDir, result: resultFile }, { userArg: true });
    const r = await run(command);
    let said;
    try { said = JSON.parse(fs.readFileSync(resultFile, "utf8")); } catch { said = null; }
    try { fs.rmSync(resultFile, { force: true }); } catch { /* ignore */ }
    const now = installedPgVersion(installDir);
    if (r.code !== 0 || !now || now === from) {
      const why = r.code === 1223 ? "Windows permission was not given."
        : (said && said.ok === false && said.error) ? String(said.error)
        : `The PostgreSQL update stopped (code ${r.code}). The previous version is kept.`;
      state = { ...keep, status: "ready", error: why };
      return { ok: false, error: /books/i.test(why) ? why : `${why} Your books are not affected.` };
    }
    state = { ...keep, status: "done", error: "" };
    return { ok: true, state: snapshot(), from, version: now };
  }

  return { check, download, useFile, install, update, status: snapshot, whenIdle: () => job || Promise.resolve() };
}

/**
 * One request from the screen: { status, body }. Only an administrator on the main PC itself, and only a licence that has the
 * PostgreSQL permission, may do anything but read the status.
 */
export async function pgPackageRequest(pg, { action, body = {}, role = "", hostTrusted = false, licenceState = null, beforeUpdate = null }) {
  const r = String(role || "").toUpperCase();
  if (!hostTrusted || (r !== "ADMIN" && r !== "SUPERADMIN")) return { status: 403, body: { ok: false, error: "Only an Administrator on the main PC can set up PostgreSQL." } };
  const allowed = licenceState?.canPost === true && postgresAllowed(licenceState);
  const act = String(action || "status");
  if (act === "status") return { status: 200, body: { ok: true, allowed, canPost: licenceState?.canPost === true, ...(!allowed ? { error: licenceState?.canPost !== true ? "The saved licence on the main PC does not currently allow saving. Refresh its licence before continuing." : "PostgreSQL is not enabled by the current licence on this PC." } : {}), state: pg.status() } };
  if (!allowed) return { status: 403, body: { ok: false, allowed: false, error: "This licence does not include PostgreSQL. Ask the developer to add it." } };
  if (act === "check") return { status: 200, body: { ...(await pg.check()), allowed } };
  if (act === "download") return { status: 200, body: pg.download() };
  if (act === "use-file") return { status: 200, body: await pg.useFile(body.file, body.sha256) };
  if (act === "install") return { status: 200, body: await pg.install({ takeService: body.takeService === true }) };
  if (act === "update") {
    // The program makes sure no save is running and a safety copy exists before the database service is stopped.
    // Pre-merge review finding 3: the hook may return { ok: true, release } - it then holds the books (no new save, no company change) until the
    // update, or its rollback, has finished; `release` runs in a finally, whatever happens.
    let release = null;
    if (typeof beforeUpdate === "function") {
      const ok = await beforeUpdate();
      if (!ok || ok.ok !== true) return { status: 200, body: { ok: false, error: (ok && ok.error) || "The books are busy. Try again in a minute." } };
      if (typeof ok.release === "function") release = ok.release;
    }
    try { return { status: 200, body: await pg.update() }; }
    finally { if (release) { try { await release(); } catch { /* the books server reports a failed release itself */ } } }
  }
  return { status: 400, body: { ok: false, error: "Not allowed" } };
}
