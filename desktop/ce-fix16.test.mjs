import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { backupIsEncrypted, backupRequiresPassword, decryptBooksJson, encodeBooksBackup } from "./backup-codec.mjs";
import { hashSecret } from "./superadmin-security-store.mjs";
import { persistYearEndBackup } from "./year-end-backup.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ce-fix16-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ce-fix16-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    if (regime) await booksQuery("update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'", [regime]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const run = async (name, data, method = "POST", as = session) => {
      const body = { name, method, data };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": as }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // the chart of accounts, tax rates and places of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts"), sql = booksSql();
    await auth.seedCoa(sql); await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(sql); await auth.applyNewCompanyDefaults(sql);
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    // Prepare these temporary books through the same action path as the application.
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run, root);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [["SJMR_HOST_OPEN_TOKEN", previous.token], ["SJMR_SERVER_FNS_DIR", previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}


const booksSql = () => { const sql = (t, ...v) => booksQuery(Array.isArray(t) ? t.reduce((a, x, i) => a + x + (i < v.length ? `$${i + 1}` : ""), "") : t, v); sql.query = (t, p = []) => booksQuery(t, p); return sql; };

const PASSWORD = "My own backup password 7";
test("CE Fix 16: own backup password in real books: set with the PIN, used by every backup, needed to open, restored with the company, turned off", async () => {
  await withBooks(async (run, root) => {
    await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [hashSecret("2468")]);
    await booksQuery("insert into customers(id,customer_code,name) values('c1','C001','Harbour Works')");
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('acc','acc','acc','Acc','ACCOUNTANT','{\"backup\":{\"view\":true,\"add\":true,\"edit\":true,\"delete\":false}}',true)");
    const accountant = recordLogin({ user_id: "acc", username: "acc", name: "Acc", role: "ACCOUNTANT" }, "127.0.0.1", "");
    const good = async (name, data, method, as) => { const r = await run(name, data, method, as); assert.equal(r.ok, true, `${name}: ${JSON.stringify(r).slice(0, 300)}`); return r.value ?? r.result; };
    const refused = async (data, words, as) => { const r = await run("backup-settings.setBackupPassword", data, "POST", as); assert.equal(r.ok, false); assert.match(JSON.stringify(r), words); };
    const stored = async () => (await booksQuery("select backup_own_key from settings where id = 'company'"))[0].backup_own_key;
    const seal = async (as) => encodeBooksBackup(await good("books-admin.booksExport", {}, "GET", as));

    const open = await seal();
    assert.equal(backupIsEncrypted(open), true); assert.equal(backupRequiresPassword(open), false);

    await refused({ password: PASSWORD, pin: "1111" }, /Wrong Hi-Sec PIN/);
    await refused({ password: "short", pin: "2468" }, /at least 10/);
    await refused({ password: PASSWORD, pin: "2468" }, /administrator|Hi-Sec/, accountant);
    assert.ok(!(await stored()));

    const set = await run("backup-settings.setBackupPassword", { password: PASSWORD, pin: "2468" });
    assert.equal(set.ok, true, JSON.stringify(set));
    assert.ok(!JSON.stringify(set).includes(PASSWORD) && !JSON.stringify(set).includes(JSON.parse(await stored()).key));
    const audit = JSON.stringify(await booksQuery("select to_jsonb(a) as row from audit_logs a where action = 'BACKUP_PASSWORD'"));
    assert.ok(audit.includes("BACKUP_PASSWORD") && !audit.includes(PASSWORD) && !audit.includes(JSON.parse(await stored()).key));
    assert.ok(!(await stored()).includes(PASSWORD));

    // the screens only learn on / off
    const { mapSetting } = await import("../src/lib/server/helpers.ts");
    const shown = mapSetting((await booksQuery("select * from settings where id = 'company'"))[0]);
    assert.equal(shown.backup_password_on, true); assert.ok(!JSON.stringify(shown).includes(JSON.parse(await stored()).key));

    // every backup is locked now, also one made in the window of an accountant (automatic backup)
    for (const as of [undefined, accountant]) {
      const locked = await seal(as);
      assert.equal(backupRequiresPassword(locked), true);
      await assert.rejects(() => decryptBooksJson(locked), /Enter its backup password/);
      await assert.rejects(() => decryptBooksJson(locked, "My own backup password 8"), /Wrong backup password/);
      assert.equal(JSON.parse(await decryptBooksJson(locked, PASSWORD)).tables.customers[0].name, "Harbour Works");
    }
    const file = await good("books-admin.booksExport", {}, "GET"), locked = await encodeBooksBackup(file);
    if (process.env.SJMR_CE16_OUT) { fs.writeFileSync(path.join(process.env.SJMR_CE16_OUT, "open.sjmr.bak"), open); fs.writeFileSync(path.join(process.env.SJMR_CE16_OUT, "locked.sjmr.bak"), locked); }
    // the year-end copy is locked with it and still checked after writing
    const place = await persistYearEndBackup(root, "company-a", { ...file, app: file.app });
    const saved = fs.readFileSync(path.join(root, "books", "year-end-backups", place.split(" ")[0]), "utf8");
    assert.equal(backupRequiresPassword(saved), true);

    // restore: the password comes back with the company
    await booksQuery("delete from customers"); await booksQuery("update settings set backup_own_key = null where id = 'company'");
    await good("books-admin.booksRestore", { file: JSON.parse(await decryptBooksJson(locked, PASSWORD)), pin: "2468" });
    assert.equal((await booksQuery("select name from customers"))[0].name, "Harbour Works");
    assert.equal(backupRequiresPassword(await seal()), true);

    await good("backup-settings.setBackupPassword", { password: "", pin: "2468" });
    assert.equal(backupRequiresPassword(await seal()), false);
  });
});

test("CE Fix 16: the backup and company screens ask for the password of a locked file, and the pages say what is true", () => {
  const read = (file) => fs.readFileSync(path.join(repo, file), "utf8");
  const page = read("src/routes/_authed/backup.tsx"), companies = read("src/routes/_authed/companies.tsx"), first = read("src/components/first-company-setup.tsx");
  assert.match(page, /const password = await passwordForBackup\(f\);\s+if \(password === null\) return false;[\s\S]*if \(!pin\) return false;[\s\S]*restoreFromUpload\(f, password, opts\)/);
  assert.match(page, /<BackupPasswordCard admin=\{admin\} \/>/);
  assert.doesNotMatch(page, /encrypted by default/);
  assert.match(companies, /const password = await passwordForBackup\(file\)/);
  const rule = new RegExp(first.match(/!backup && \/(.+?)\/\.test\(error\)/)[1]);
  for (const words of ["This backup is locked. Enter its backup password.", "Wrong backup password, or the backup is damaged. Nothing was restored.", "This older backup needs its original backup password.", "Wrong restore password or backup is damaged."]) assert.match(words, rule);
});
