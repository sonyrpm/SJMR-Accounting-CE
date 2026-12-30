import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { FEATURE_TABLES } from "../../../desktop/feature-schema.mjs";
import { BACKUP_TABLES } from "../data-class.ts";
import { exportBooksFrom, restoreBooksTables, type BooksFile } from "../local-backup.ts";
import { BACKUP_COUNTRY_REFUSED, assertBackupCountry, backupCountryOf, backupHeaderFor } from "./backup-country.ts";
import { countryChoice } from "./meta.ts";
import { writeCountryOnce } from "./profile.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function asSql(db: PGlite) {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  };
}

/** A small company: every backup table exists, the settings row carries (or lacks) the country columns. */
async function company(opts: { country?: string | null; name?: string } = {}) {
  const db = new PGlite();
  const withCountry = opts.country !== null;
  for (const name of BACKUP_TABLES) {
    if ((FEATURE_TABLES as readonly string[]).includes(name)) continue;
    if (name === "settings") {
      await db.exec(
        `create table settings (id text primary key, company_name text not null default '', currency text not null default 'AED'${
          withCountry ? ", country_code text not null default '', tax_regime text not null default '', currency_decimals integer not null default 2" : ""
        })`,
      );
    } else if (name === "customers") {
      await db.exec(`create table customers (id text primary key, name text not null default '')`);
    } else {
      await db.exec(`create table ${name} (id text primary key)`);
    }
  }
  if (withCountry) {
    const c = opts.country ?? "";
    await db.exec(`insert into settings (id, company_name, country_code, tax_regime) values ('company', '${opts.name ?? "Acme"}', '${c}', '${c}')`);
  } else {
    await db.exec(`insert into settings (id, company_name) values ('company', '${opts.name ?? "Acme"}')`);
  }
  await db.exec(`insert into customers (id, name) values ('keep-1', 'Kept customer')`);
  return db;
}

const names = async (db: PGlite) => (await db.query<{ name: string }>("select name from customers order by id")).rows.map((r) => r.name);

test("a backup's country comes from its header, else its settings row, else the default country", () => {
  assert.deepEqual(backupCountryOf({ country_code: "ae", tax_regime: "AE" }), { code: "AE", regime: "AE", declared: true });
  assert.deepEqual(backupCountryOf({ country_code: "ZZ" }), { code: "ZZ", regime: "ZZ", declared: true });
  assert.equal(backupCountryOf({ country_code: "AE", tax_regime: "ZZ", tables: { settings: [{ id: "company", country_code: "AE" }] } }).regime, "ZZ");
  assert.deepEqual(backupCountryOf({ tables: { settings: [{ id: "company", country_code: "zz", tax_regime: "zz" }] } }), { code: "ZZ", regime: "ZZ", declared: true });
  for (const old of [{}, { tables: {} }, { tables: { settings: [] } }, { tables: { settings: [{ id: "company", company_name: "Old" }] } }, { tables: { settings: [{ id: "company", country_code: "", tax_regime: "" }] } }, null, undefined]) {
    assert.deepEqual(backupCountryOf(old), { code: "AE", regime: "AE", declared: false });
  }
});

test("a different country or tax rules is refused, the same or an old header-less backup is accepted", () => {
  const ae = { code: "AE", regime: "AE" };
  assertBackupCountry({ country_code: "AE", tax_regime: "AE" }, ae);
  assertBackupCountry({ country_code: "ae", tax_regime: "ae" }, { code: "AE", regime: "AE" });
  assertBackupCountry({}, ae);
  assertBackupCountry({ tables: { settings: [{ id: "company", company_name: "Old" }] } }, { code: "", regime: "" });
  assert.throws(() => assertBackupCountry({ country_code: "ZZ", tax_regime: "ZZ" }, ae), new RegExp(BACKUP_COUNTRY_REFUSED.slice(0, 40)));
  assert.throws(() => assertBackupCountry({ country_code: "AE", tax_regime: "ZZ" }, ae), /different country/);
  assert.throws(() => assertBackupCountry({}, { code: "ZZ", regime: "ZZ" }), /different country/);
  assert.throws(() => assertBackupCountry({ country_code: "AE" }, { code: "ZZ", regime: "ZZ" }), /Backup: AE \(AE\)\. This company: ZZ \(ZZ\)\./);
  assert.equal(BACKUP_COUNTRY_REFUSED.startsWith("This backup is for "), false, "must not trigger the different-company confirm dialog");
});

test("every new backup carries the country, tax rules and pack version of its company", async () => {
  const db = await company({ country: "AE" });
  const file = await exportBooksFrom(asSql(db));
  assert.equal(file.country_code, "AE");
  assert.equal(file.tax_regime, "AE");
  assert.equal(file.pack_version, "1");
  assert.deepEqual(backupHeaderFor({ code: "AE", regime: "AE" }), { country_code: "AE", tax_regime: "AE", pack_version: "1" });
  const never = await company({ country: "" });
  assert.equal((await exportBooksFrom(asSql(never))).country_code, "AE", "a company that never chose is the default country");
  const oldBooks = await company({ country: null });
  const oldFile = await exportBooksFrom(asSql(oldBooks));
  assert.equal(oldFile.country_code, "AE");
});

test("restoring a backup from another country changes nothing; same country and old backups restore", async () => {
  const source = await company({ country: "AE", name: "Source" });
  await source.exec(`insert into customers (id, name) values ('from-backup', 'From backup')`);
  const aeFile = await exportBooksFrom(asSql(source));

  const target = await company({ country: "AE", name: "Target" });
  await restoreBooksTables(asSql(target), aeFile);
  assert.deepEqual(await names(target), ["From backup", "Kept customer"]);

  const foreign: BooksFile = { ...aeFile, country_code: "ZZ", tax_regime: "ZZ", pack_version: "1" };
  const keep = await company({ country: "AE", name: "Keep" });
  await assert.rejects(() => restoreBooksTables(asSql(keep), foreign), /different country/);
  assert.deepEqual(await names(keep), ["Kept customer"], "refused before any table was touched");
  assert.equal((await keep.query<{ company_name: string }>("select company_name from settings")).rows[0].company_name, "Keep");

  const old: BooksFile = { ...aeFile };
  delete old.country_code;
  delete old.tax_regime;
  delete old.pack_version;
  const target2 = await company({ country: "AE", name: "Target 2" });
  await restoreBooksTables(asSql(target2), old);
  assert.ok((await names(target2)).includes("From backup"));

  const zz = await company({ country: "ZZ", name: "ZZ company" });
  await assert.rejects(() => restoreBooksTables(asSql(zz), aeFile), /different country/);
  await assert.rejects(() => restoreBooksTables(asSql(zz), old), /different country/);
  assert.deepEqual(await names(zz), ["Kept customer"]);
});

test("empty books take the country they are expected to have", async () => {
  const source = await company({ country: "AE" });
  const file = await exportBooksFrom(asSql(source));
  const virgin = await company({ country: "" });
  await virgin.exec("delete from settings");
  await assert.rejects(() => restoreBooksTables(asSql(virgin), file, { expect: { code: "ZZ", regime: "ZZ" } }), /different country/);
  await restoreBooksTables(asSql(virgin), file, { expect: { code: "AE", regime: "AE" } });
  assert.equal((await virgin.query<{ country_code: string }>("select country_code from settings")).rows[0].country_code, "AE");
});

test("after an old backup is restored the company keeps its country (written only while empty)", async () => {
  const source = await company({ country: null, name: "Old books" });
  const oldFile = await exportBooksFrom(asSql(source));
  const target = await company({ country: "AE", name: "Target" });
  await restoreBooksTables(asSql(target), oldFile);
  assert.equal((await target.query<{ country_code: string }>("select country_code from settings")).rows[0].country_code, "", "old backup has no country columns");
  assert.equal(await writeCountryOnce(asSql(target) as never, countryChoice("AE")!), true);
  const row = (await target.query<{ country_code: string; tax_regime: string }>("select country_code, tax_regime from settings")).rows[0];
  assert.deepEqual([row.country_code, row.tax_regime], ["AE", "AE"]);
});

test("every restore path goes through the country check, and the check cannot be confirmed away", () => {
  const backup = read("src/lib/local-backup.ts");
  const lowest = backup.slice(backup.indexOf("export async function restoreBooksTables"));
  const countryCheck = lowest.indexOf("assertBackupCountry(file, opts?.expect ?? (await openBooksCountry(sql)))");
  assert.ok(countryCheck >= 0 && countryCheck < lowest.indexOf('await sql.query("begin")'), "country validation still precedes all restore mutations");
  const into = backup.slice(backup.indexOf("export async function importBooksInto"), backup.indexOf("export async function importBooks("));
  assert.match(into, /assertBackupCountry\(file, open\)/);
  assert.match(into, /restoreBooksTables\(sql, file, \{ expect: open \}\)/);
  assert.match(into, /writeCountryOnce\(/);
  assert.match(backup, /profileFromSettings\(tables\.settings\.find/);
  assert.match(backup, /backupHeaderFor\(\{ code: profile\.countryCode, regime: profile\.regime, jurisdiction: generalJurisdictionOf\(/);
  const manage = read("src/lib/db-manage.ts");
  const vault = manage.slice(manage.indexOf("export async function restoreFromVault"), manage.indexOf("export async function restoreFromUpload"));
  const upload = manage.slice(manage.indexOf("export async function restoreFromUpload"), manage.indexOf("const KEEP_SCHEMA"));
  for (const body of [vault, upload]) {
    assert.match(body, /await refuseOtherCountryBackup\(parsed, expect\);\s+await refuseOtherCompanyBackup\(parsed, opts\);/);
  }
  assert.ok(upload.indexOf("refuseOtherCountryBackup") < upload.indexOf("saveBackupToVault"), "refused before the pre-restore backup is made");
  const refuse = manage.slice(manage.indexOf("async function refuseOtherCountryBackup"), manage.indexOf("async function refuseOtherCompanyBackup"));
  assert.doesNotMatch(refuse, /confirmOther/);
  assert.match(read("src/routes/_authed/companies.tsx"), /restoreFromUpload\(file, password, undefined, expectedCountry\)/);
  assert.match(read("desktop/books-server.mjs"), /assertBackupCountry\(file, expectedCountry \|\| \{ code: openCode, regime: openCode \}\)/);
});

test("a backup file for a new company is checked before anything is restored, and a refusal leaves the company open", async () => {
  const { checkBackupCountry } = await import("../db-manage.ts");
  const file = (body: unknown) => new File([JSON.stringify(body)], "x.sjmr.bak");
  const ae = { code: "AE", regime: "AE" };
  await checkBackupCountry(file({ app: "sjmr-accounting", tables: {} }), "", ae);
  await checkBackupCountry(file({ app: "sjmr-accounting", country_code: "AE", tax_regime: "AE", tables: {} }), "", ae);
  await assert.rejects(() => checkBackupCountry(file({ app: "sjmr-accounting", country_code: "ZZ", tax_regime: "ZZ", tables: {} }), "", ae), /different country/);
  await assert.rejects(() => checkBackupCountry(file({ app: "sjmr-accounting", tables: {} }), "", { code: "ZZ", regime: "ZZ" }), /different country/);
  await assert.rejects(() => checkBackupCountry(file({ hello: 1 }), "", ae), /not a books backup/);
  const page = read("src/routes/_authed/companies.tsx");
  assert.match(page, /checkBackupCountry\(file, password, expectedCountry\)/);
  assert.match(page, /if \(\(err as \{ shown\?: boolean \}\)\?\.shown\) return;/);
});
