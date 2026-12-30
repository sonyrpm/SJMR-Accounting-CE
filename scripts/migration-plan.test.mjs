import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isMigrationFile, migrationName, pendingMigrations } from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  assert.deepEqual(pendingMigrations(["/migrations/0001_auth.sql"], ["0001_auth.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped ", () => {
  assert.equal(isMigrationFile("notes"), false);
  assert.deepEqual(pendingMigrations(["notes", "README.md"], []), []);
});

test("existing migrations apply in name order and do not run again", () => {
  const migrationsDir = join(projectRoot(), "migrations");
  const files = readdirSync(migrationsDir).filter((name) => isMigrationFile(name)).sort((a, b) => a.localeCompare(b));
  assert.ok(files.length >= 51, `expected the shipped migrations, found ${files.length}`);
  assert.equal(files[0], "0001_auth.sql");
  assert.ok(files.includes("0002_schema.sql"));
  assert.deepEqual(
    files,
    [...files].sort((a, b) => a.localeCompare(b)),
  );
  const pending = pendingMigrations(files.map((name) => join(migrationsDir, name)), []);
  assert.deepEqual(pending.map((row) => row.name), files);
  assert.deepEqual(pendingMigrations(files, files), []);
});
