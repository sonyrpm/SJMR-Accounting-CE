// Fix 926: Settings saves, on the real books server: India city and PIN code one by one, the employee prefix, the UAE TRN, the financial year
// start, and the folder check of the main PC.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { checkSavingFolder, handleFolderCheckRoute } from "./server-gate.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(regime, fn) {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix926-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix926-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    await booksQuery("update settings set tax_regime=$1,country_code=$1,currency=$2 where id='company'", [regime, regime === "IN" ? "INR" : "AED"]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const save = async (data) => {
      const body = { name: "masters.saveSettings", method: "POST", data, userId: "check-admin" };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    const row = async (cols) => (await booksQuery(`select ${cols} from settings where id='company'`))[0];
    await fn(save, row);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    fs.rmSync(root, { recursive: true, force: true });
    if (previous.token === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = previous.token;
    if (previous.bundle === undefined) delete process.env.SJMR_SERVER_FNS_DIR; else process.env.SJMR_SERVER_FNS_DIR = previous.bundle;
  }
}

test("India: saving the city keeps the PIN code, and the other way round", { timeout: 120000 }, () => withBooks("IN", async (save, row) => {
  assert.equal((await save({ city: "Pune", pincode: "411001" })).ok, true);
  assert.equal((await save({ city: "Mumbai" })).ok, true);
  assert.deepEqual(await row("city, pincode"), { city: "Mumbai", pincode: "411001" });
  assert.equal((await save({ pincode: "400001" })).ok, true);
  assert.deepEqual(await row("city, pincode"), { city: "Mumbai", pincode: "400001" });
  assert.equal((await save({ pincode: "12" })).ok, false, "a wrong PIN code is refused");
  assert.equal((await save({ city: "" })).ok, true);
  assert.deepEqual(await row("city, pincode"), { city: null, pincode: "400001" }, "a box that is emptied is emptied");
}));

test("UAE: employee prefix, TRN and financial year start are really saved", { timeout: 120000 }, () => withBooks("AE", async (save, row) => {
  assert.equal((await save({ employee_prefix: "STAFF-" })).ok, true);
  assert.equal((await row("employee_prefix")).employee_prefix, "STAFF-");

  const bad = await save({ vat_trn: "100000000000003Z" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /exactly 15 digits/);
  assert.equal((await row("vat_trn")).vat_trn || "", "", "nothing was stored");
  assert.equal((await save({ vat_trn: "TRN 100-0000-0000-0003" })).ok, true);
  assert.equal((await row("vat_trn")).vat_trn, "100000000000003");
  // an old wrong number does not block other saves
  await booksQuery("update settings set vat_trn='OLD-1'");
  assert.equal((await save({ vat_trn: "OLD-1", company_name: "New name" })).ok, true);
  assert.equal((await save({ vat_trn: "" })).ok, true, "a company that is not registered has no number");

  assert.equal((await save({ fy_start: "2026-04-01" })).ok, true);
  assert.equal((await row("fy_start")).fy_start, "2026-04-01");
  assert.equal((await save({ fy_start: "April" })).ok, false);
  assert.equal((await row("fy_start")).fy_start, "2026-04-01");
}));

test("the main PC says at once whether it can save in a folder", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix926-folder-"));
  try {
    const good = path.join(root, "My backups");
    assert.deepEqual(checkSavingFolder(root, "backup", good), { ok: true });
    assert.deepEqual(fs.readdirSync(good), [], "the folder is made and no test file is left");
    assert.deepEqual(checkSavingFolder(root, "backup", ""), { ok: true }, "empty = the standard folder");
    assert.equal(checkSavingFolder(root, "backup", "Z").ok, false, "a name without a drive is no backup folder");
    assert.equal(checkSavingFolder(root, "backup", "\\\\server\\share").ok, false);
    assert.equal(checkSavingFolder(root, "pdf", "PDFs").ok, true, "a PDF folder inside the program folder stays allowed");
    fs.writeFileSync(path.join(root, "file.txt"), "x");
    const under = checkSavingFolder(root, "backup", path.join(root, "file.txt", "sub"));
    assert.equal(under.ok, false);
    assert.match(under.error, /cannot save in/);
    const deep = path.join(root, "one", "two", "three");
    assert.equal(checkSavingFolder(root, "pdf", deep).ok, true);
    assert.equal(fs.statSync(deep).isDirectory(), true, "missing parents are made too");
    // Node's own mkdir with { recursive: true } never came back for this one, and the whole main PC program stood still
    if (process.platform === "linux") assert.equal(checkSavingFolder(root, "backup", "/proc/none/x").ok, false);
    assert.doesNotMatch(checkSavingFolder.toString(), /mkdirSync\([^)]*recursive/);

    const ask = async (body, gate = { ok: true }) => {
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      const req = { on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      let asked = "";
      await handleFolderCheckRoute(req, res, { method: "POST", dataRoot: root, authorize: async (_req, action) => { asked = action; return gate; } });
      return { status: res.statusCode, asked, ...JSON.parse(res.body) };
    };
    assert.equal((await ask({ kind: "backup", folder: good })).ok, true);
    assert.equal((await ask({ kind: "backup", folder: "Z" })).status, 400);
    assert.equal((await ask({ kind: "other", folder: good })).ok, false);
    const refused = await ask({ kind: "backup", folder: path.join(root, "not made") }, { ok: false, status: 403, error: "No" });
    assert.equal(refused.status, 403);
    assert.equal(refused.asked, "settings.folder");
    assert.equal(fs.existsSync(path.join(root, "not made")), false, "without the right nothing is made");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
