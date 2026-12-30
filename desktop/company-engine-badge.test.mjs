// Owner 2026-11-05: the Companies screen shows which database each company uses: PGL (PGlite) or PST (PostgreSQL).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closeBooks, companyEngineOf, initBooks, publicCompanyList } from "./books-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root0 = path.join(here, "..");

test("a company's engine comes from its storage file; anything unclear is PGlite", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-engine-badge-"));
  try {
    await initBooks(root);
    const mk = (id, content) => {
      const dir = path.join(root, "books", "companies", id);
      fs.mkdirSync(path.join(dir, "pgdata"), { recursive: true });
      if (content !== null) fs.writeFileSync(path.join(dir, "storage.json"), content);
      return { id, name: id, path: `books/companies/${id}/pgdata`, country: "AE", createdAt: "2026-11-05" };
    };
    const native = mk("nat", JSON.stringify({ companyId: "nat", engine: "native", state: "native-live", native: { database: "sjmr_c_nat_aaaaaa", clusterId: null }, migrationGeneration: 1 }));
    const pglite = mk("pgl", JSON.stringify({ companyId: "pgl", engine: "pglite", state: "ready", migrationGeneration: 0 }));
    const none = mk("old", null);
    const damaged = mk("bad", "{ not json");
    assert.equal(companyEngineOf(native), "native");
    assert.equal(companyEngineOf(pglite), "pglite");
    assert.equal(companyEngineOf(none), "pglite");
    assert.equal(companyEngineOf(damaged), "pglite");
    assert.equal(companyEngineOf({ id: "x" }), "pglite");
    const list = publicCompanyList({ active: "pgl", companies: [native, pglite, none, damaged] });
    assert.deepEqual(list.companies.map((c) => `${c.id}:${c.engine}`), ["nat:native", "pgl:pglite", "old:pglite", "bad:pglite"]);
  } finally {
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the Companies cards and the sign-out chooser show PGL / PST", () => {
  const cards = fs.readFileSync(path.join(root0, "src", "routes", "_authed", "companies.tsx"), "utf8");
  const chooser = fs.readFileSync(path.join(root0, "src", "components", "sign-out-chooser.tsx"), "utf8");
  const lib = fs.readFileSync(path.join(root0, "src", "lib", "companies.ts"), "utf8");
  for (const src of [cards, chooser]) assert.match(src, /data-company-engine=\{engineMark\(row\)\.code\}/);
  assert.match(lib, /row\.engine === "native" \? \{ code: "PST"/);
  assert.match(lib, /code: "PGL"/);
});
