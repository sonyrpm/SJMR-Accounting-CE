// Full check of ACC main db0fc80 (2026-11-05): a restore or repair of a company that was interrupted between its two folder renames leaves the
// live folder missing. The recovery journal was recovered only for the company that was active when the program started; switching to the
// company ran the books-present check first, which refused it, so the recovery was never reached. It now runs before that check.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { booksQuery, closeBooks, initBooks, openCompany, readCompanyRegistry } from "./books-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("switching to a company whose restore stopped between the two renames recovers its books first", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-switch-recover-"));
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Main')");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    await openCompany("shop");
    await booksQuery("insert into settings (id, company_name) values ('company', 'Shop')");
    await booksQuery("insert into customers (id, customer_code, name) values ('s1', 'S1', 'Shop customer')");
    await openCompany("main");
    // the state a failed second rename leaves: the old books were renamed aside, the replacement was not put in place
    const dir = path.join(root, "books", "companies", "shop");
    const live = path.join(dir, "pgdata");
    const aside = path.join(dir, "pgdata-before-restore-2026-11-05-08-00-00");
    fs.renameSync(live, aside);
    fs.mkdirSync(path.join(dir, "pgdata.before-restore-new"));
    fs.writeFileSync(`${live}.restore-journal.json`, JSON.stringify({ version: 1, hadLive: true, tmp: "pgdata.before-restore-new", aside: path.basename(aside) }));
    assert.equal(fs.existsSync(live), false);
    await openCompany("shop");
    assert.equal((await booksQuery("select name from customers where id = 's1'"))[0].name, "Shop customer", "the original books of the company opened");
    assert.equal(fs.existsSync(`${live}.restore-journal.json`), false, "the recovery record was used up");
    assert.equal(readCompanyRegistry(root).active, "shop");
  } finally {
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the books server runs the folder recovery before the books-present check when a company is opened", () => {
  const src = fs.readFileSync(path.join(here, "books-server.mjs"), "utf8");
  const body = src.slice(src.indexOf("async function switchBooks("), src.indexOf("async function pgRows("));
  assert.ok(body.indexOf("recoverCopySwap(") > 0 && body.indexOf("recoverCopySwap(") < body.indexOf("assertBooksPresent("));
});
