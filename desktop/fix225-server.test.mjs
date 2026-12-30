// Fix 225: the real books server opens its books through the worker engine with the disk flush ON,
// prepares the books in the worker while the main thread keeps answering, and the saved rows survive a restart.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { booksQuery, closeBooks, initBooks, protectionApi } from "./books-server.mjs";
import { baselineMarker } from "./books-flush.mjs";

test("real books server: worker engine, flush ON, baseline in the worker, rows survive a restart", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-f225-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  const keep = process.env.SJMR_TEST_FORCE_FLUSH;
  process.env.SJMR_TEST_FORCE_FLUSH = "1";
  const seen = [];
  const timer = setInterval(() => {
    void Promise.resolve(protectionApi(root).status()).then((s) => seen.push(s), () => {});
  }, 5);
  try {
    await initBooks(root);
    clearInterval(timer);
    const status = await protectionApi(root).status();
    assert.equal(status.engine, "worker");
    assert.equal(status.diskSafety, "on");
    assert.ok(seen.some((s) => s && s.diskSafety === "preparing"), "the status route answered 'preparing' while the worker flushed the files");
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    const pgdata = path.join(root, "books", "pgdata");
    assert.ok(fs.existsSync(baselineMarker(pgdata)), "the baseline marker is written once the worker finished");
    await initBooks(root);
    const rows = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(rows[0].name, "Kept");
  } finally {
    clearInterval(timer);
    await closeBooks();
    if (keep === undefined) delete process.env.SJMR_TEST_FORCE_FLUSH;
    else process.env.SJMR_TEST_FORCE_FLUSH = keep;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
