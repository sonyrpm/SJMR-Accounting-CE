// Fix 117: the shape that lets the main PC run the books actions (declaration names, registry, window side, shared schema scope).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeFnFactory, runRegisteredFn, serverFnRegistry } from "./server-fn-core.ts";
import { onceSchema, sqlScope } from "./schema-ready.ts";
import { firstDifference, stableJson } from "./server-fn-compare.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("every server function is declared with its own name: module.export, once, and the right method", () => {
  const dir = join(ROOT, "src/lib/server");
  const seen = new Map<string, string>();
  let count = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const text = readFileSync(join(dir, file), "utf8");
    const mod = file.replace(/\.ts$/, "");
    const re = /export const (\w+) = createServerFn\(\{([^}]*)\}\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      count += 1;
      const name = /name:\s*"([^"]+)"/.exec(m[2])?.[1];
      const legacyNames: Record<string,string> = {quickbooksPreview:"preview",quickbooksCommitMasters:"commitMasters",quickbooksCommitDocs:"commitDocs",quickbooksSettlePreview:"settlePreview",quickbooksSettleCommit:"settleCommit"};
      // Fix 442: vat-line-rounding (Fix 403) and incl-vat-rate (Fix 411) shipped with short names (.get / .set); the main PC
      // answers to them, so they stay as they are
      const shortNames: Record<string, Record<string, string>> = {
        "vat-line-rounding": { getVatLineRounding: "get", setVatLineRounding: "set" },
        "incl-vat-rate": { getInclVatRate: "get", setInclVatRate: "set" },
      };
      const exported = mod === "quickbooks-import" ? legacyNames[m[1]] || m[1] : shortNames[mod]?.[m[1]] || m[1];
      assert.equal(name, `${mod}.${exported}`, `${file}: ${m[1]} must be named ${mod}.${m[1]}`);
      assert.ok(/method:\s*"(GET|POST)"/.test(m[2]), `${name} needs a method`);
      assert.ok(!seen.has(name!), `${name} is declared twice`);
      seen.set(name!, file);
    }
    const all = (text.match(/createServerFn\(/g) || []).length;
    const named = (text.match(/createServerFn\(\{[^}]*name:\s*"/g) || []).length;
    assert.equal(named, all, `${file}: a createServerFn call has no name`);
  }
  // No hand-written total (two branches adding functions would collide on it): every declaration was checked above for its name,
  // method and a single use of that name; desktop/server-fns-host.test.mjs checks the manifest and the built bundle cover every function.
  assert.equal(seen.size, count, "every createServerFn declaration has its own name");
  assert.ok(count > 300, "the server function modules were found");
});

test("the registry runs a function by name: validator first, then the handler, for the named user", async () => {
  const make = makeFnFactory({});
  const hello = make({ method: "POST", name: "test117.hello" })
    .validator((d: { who: string }) => {
      if (!d || typeof d.who !== "string") throw new Error("who is needed");
      return d;
    })
    .handler(async ({ data, context }) => ({ greeting: `hi ${data.who}`, by: context.userId }));
  assert.ok(serverFnRegistry.has("test117.hello"));
  assert.deepEqual(await runRegisteredFn("test117.hello", { who: "Owner" }, "user-1"), { greeting: "hi Owner", by: "user-1" });
  await assert.rejects(() => runRegisteredFn("test117.hello", {}, "user-1"), /who is needed/);
  await assert.rejects(() => runRegisteredFn("test117.nothing", {}, "user-1"), (err: Error & { code?: string }) => err.code === "unknown-fn");
  // a direct call (the main PC's own code calling another action) goes through the same path
  assert.deepEqual(await hello({ data: { who: "Ada" }, userId: "user-2" } as never), { greeting: "hi Ada", by: "user-2" });
  const empty = make({ method: "GET", name: "test117.empty" }).handler(async () => undefined as never);
  await assert.rejects(() => runRegisteredFn("test117.empty", undefined, "u"), /returned no data/);
  void empty;
});

test("a window hook decides where a call runs (the browser side of the same function)", async () => {
  const seen: { name: string; method: string; serial: boolean; input: unknown }[] = [];
  const make = makeFnFactory({
    async run(info, input, exec) {
      seen.push({ ...info, input });
      return exec((input as { data?: unknown } | undefined)?.data, "window-user");
    },
  });
  const read = make({ method: "GET", name: "test117.read" }).handler(async ({ context }) => ({ me: context.userId }));
  const write = make({ method: "POST", name: "test117.write" }).handler(async ({ context }) => ({ me: context.userId }));
  assert.deepEqual(await read(), { me: "window-user" });
  assert.deepEqual(await write({ data: 1 } as never), { me: "window-user" });
  assert.deepEqual(seen.map((s) => [s.name, s.method, s.serial]), [["test117.read", "GET", false], ["test117.write", "POST", true]]);
});

test("two connections of the main PC for the same company share what was already checked", async () => {
  const scope = {};
  const a = { __scope: scope };
  const b = { __scope: scope };
  const alone = {};
  assert.equal(sqlScope(a), scope);
  assert.equal(sqlScope(alone), alone, "a window's own connection is its own scope");
  let runs = 0;
  const work = async () => {
    runs += 1;
  };
  await onceSchema(a, "t117-share", work);
  await onceSchema(b, "t117-share", work);
  assert.equal(runs, 1, "the table check ran once for both");
  await onceSchema(alone, "t117-share", work);
  assert.equal(runs, 2, "a different set of books checks again");
  const other = { __scope: {} };
  await onceSchema(other, "t117-share", work);
  assert.equal(runs, 3, "a switched company checks again");
});

test("the answers of two runs compare by content, and the first difference is shown", () => {
  assert.equal(stableJson({ b: 1, a: [{ y: 2, x: 1 }] }), stableJson({ a: [{ x: 1, y: 2 }], b: 1 }));
  assert.equal(stableJson(undefined), "null");
  assert.equal(firstDifference("abc", "abc"), "");
  assert.match(firstDifference('{"a":1}', '{"a":2}'), /window: .*main PC: /);
});

test("the window sends an action to the main PC only when the main PC listed it, and never falls back silently", async () => {
  const realFetch = globalThis.fetch;
  const hadWindow = "window" in globalThis;
  (globalThis as { window?: unknown }).window = { sessionStorage: { getItem: (key: string) => key === "sjmr.superadmin-session" ? "synthetic-developer-proof" : null } };
  const client = await import("./server-fn-client.ts");
  client.setServerBooksCheck(async () => true);
  const calls: { url: string; body?: string; headers?: Record<string, string> }[] = [];
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  let statusBody: unknown = { mode: "on", names: ["t.read"] };
  let fnResponse: () => Response | Promise<Response> = () => answer(200, { ok: true, value: { rows: [1] } });
  globalThis.fetch = (async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
    calls.push({ url: String(url), body: init?.body, headers: init?.headers });
    if (String(url).includes("fn-status")) return answer(200, statusBody);
    return fnResponse();
  }) as never;
  try {
    client.forgetFnStatus();
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", { q: 1 }, "u1"), { handled: true, value: { rows: [1] } });
    assert.equal(calls.find(c => c.url === "/__desktop/fn-status")?.headers?.["x-sjmr-superadmin-session"], "synthetic-developer-proof");
    const sent = JSON.parse(calls.find((c) => c.url === "/__desktop/fn")!.body!);
    assert.deepEqual(sent, { name: "t.read", method: "GET", data: { q: 1 }, userId: "u1" });
    // not listed: runs in the window
    assert.deepEqual(await client.callOnMainPc("t.other", "GET", null, "u1"), { handled: false });
    // the main PC answers that it no longer runs it
    fnResponse = () => answer(503, { ok: false, code: "off", error: "x" });
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: false });
    // an action failed on the main PC: the user sees its message, with its code
    client.forgetFnStatus();
    fnResponse = () => answer(400, { ok: false, error: "You do not have permission for this action", code: "denied" });
    await assert.rejects(() => client.callOnMainPc("t.read", "GET", null, "u1"), (err: Error & { code?: string }) => /permission/.test(err.message) && err.code === "denied");
    // the main PC cannot be reached while it is chosen: a clear message, no silent run in the window
    fnResponse = () => {
      throw new Error("network down");
    };
    await assert.rejects(() => client.callOnMainPc("t.read", "GET", null, "u1"), /Could not reach the books on the main PC/);
    // switch off: nothing is sent
    client.forgetFnStatus();
    statusBody = { mode: "off", names: [] };
    calls.length = 0;
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: false });
    assert.equal(calls.filter((c) => c.url === "/__desktop/fn").length, 0);
    // a status that is not the main PC's (a web host answering with a page) counts as off
    client.forgetFnStatus();
    statusBody = "<html>";
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: false });
    // a window whose books are its own (not the main PC's) never sends anything
    client.forgetFnStatus();
    statusBody = { mode: "on", names: ["t.read"] };
    fnResponse = () => answer(200, { ok: true, value: 1 });
    client.setServerBooksCheck(async () => false);
    calls.length = 0;
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: false });
    assert.equal(calls.filter((c) => c.url === "/__desktop/fn").length, 0);
    client.setServerBooksCheck(async () => true);
    // the Developer self-check can force the window's own run
    client.forgetFnStatus();
    statusBody = { mode: "on", names: ["t.read"] };
    fnResponse = () => answer(200, { ok: true, value: 1 });
    client.setFnRunLocal(true);
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: false });
    client.setFnRunLocal(false);
    // the main PC refuses raw SQL from this device: an unlisted action fails clearly instead of falling back to raw SQL
    client.forgetFnStatus();
    statusBody = { mode: "all", names: ["t.read"], closed: true };
    await assert.rejects(() => client.callOnMainPc("t.other", "GET", null, "u1"), /Could not reach the main PC/);
    // the action is gone once but the main PC answers on the retry
    client.forgetFnStatus();
    statusBody = { mode: "on", names: ["t.read"] };
    let tries = 0;
    fnResponse = () => (++tries === 1 ? answer(503, { ok: false, code: "off" }) : answer(200, { ok: true, value: 2 }));
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1"), { handled: true, value: 2 });
  } finally {
    globalThis.fetch = realFetch;
    if (!hadWindow) delete (globalThis as { window?: unknown }).window;
    client.forgetFnStatus();
    client.setFnRunLocal(false);
    client.setServerBooksCheck(null);
  }
});

test("the bundle stands in for the browser-only modules and only those", () => {
  const build = read("scripts/build-server-fns.mjs");
  const listed = [...build.matchAll(/"(lib\/[a-z/-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(listed, ["lib/auth/middleware", "lib/db", "lib/db-manage", "lib/lan-sql", "lib/local-db", "lib/local-fn", "lib/local-session"]);
  const stubs = read("src/server-fns/stubs.ts");
  for (const name of ["createLocalFn", "authMiddleware", "localProfile", "isLanSql", "lanHiSecStatus", "verifyLanHiSec", "setLanLicenceHiSec", "getSql", "getLocalSql", "listVaultBackups", "saveBackupToVault"]) {
    assert.match(stubs, new RegExp(`export (async )?(function|const) ${name}\\b`), `stubs.ts provides ${name}`);
  }
});

test("an action that calls another action runs it for the same user (the POS bill saves an invoice and a receipt)", async () => {
  const make = makeFnFactory({});
  const inner = make({ method: "POST", name: "test118.inner" }).handler(async ({ context }) => ({ by: context.userId }));
  const outer = make({ method: "POST", name: "test118.outer" }).handler(async ({ context }) => ({ outer: context.userId, inner: await inner({ data: {} } as never) }));
  const holder = globalThis as { __sjmrRequestUser?: () => string | undefined };
  const before = holder.__sjmrRequestUser;
  holder.__sjmrRequestUser = () => "user-9";
  try {
    assert.deepEqual(await runRegisteredFn("test118.outer", {}, "user-9"), { outer: "user-9", inner: { by: "user-9" } });
  } finally {
    if (before) holder.__sjmrRequestUser = before;
    else delete holder.__sjmrRequestUser;
  }
  void outer;
});

test("an action is on the main PC only together with the actions it calls", async () => {
  const manifest = (await import("../../desktop/server-fns-manifest.mjs")) as { READ_NAMES: string[]; WRITE_NAMES: string[]; SERVER_SIDE_NAMES: string[] };
  const dir = join(ROOT, "src/lib/server");
  const declared = new Map<string, string>(); // export name -> action name
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(/export const (\w+) = createServerFn\(\{[^}]*name:\s*"([^"]+)"/g)) declared.set(m[1], m[2]!);
  }
  const listed = new Set(manifest.SERVER_SIDE_NAMES);
  const problems: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    // every action body: from its declaration to the next declaration
    const marks = [...text.matchAll(/export const (\w+) = createServerFn\(/g)];
    marks.forEach((mark, i) => {
      const body = text.slice(mark.index!, i + 1 < marks.length ? marks[i + 1]!.index! : text.length);
      const own = declared.get(mark[1]!);
      if (!own || !listed.has(own)) return;
      for (const [exportName, action] of declared) {
        if (exportName === mark[1]) continue;
        if (new RegExp(`(?<![\\w.])${exportName}\\(\\s*(\\{|\\))`).test(body.slice(body.indexOf(".handler(")) ) && !listed.has(action)) {
          problems.push(`${own} calls ${action}, which is not on the main PC`);
        }
      }
    });
  }
  assert.deepEqual(problems, []);
  // the POS bill really does call two actions: the rule above is not empty
  assert.match(readFileSync(join(dir, "pos.ts"), "utf8"), /insideSave\(\(\) => saveInvoice\(/);
  assert.ok(listed.has("pos.savePosSale") && listed.has("sales.saveInvoice") && listed.has("sales.saveReceipt") && listed.has("ledger.saveAccount"));
});

test("Fix 119 audit: every action checks who is asking (a permission, a role or the Developer), except a short reviewed list of reference data for any signed-in user", () => {
  const dir = join(ROOT, "src/lib/server");
  // completePdcTransition / lockPdcTransition run requirePdcAdd first (pinned below)
  const check = /\brequire[A-Z]\w*\(|canView\w*\(|ensureStaff\(|adminOnly\(|superAdminOnly\(|assertJobWork\(|isSuperAdmin|completePdcTransition\(|lockPdcTransition\(/;
  const pdcSrc = readFileSync(join(dir, "pdc.ts"), "utf8");
  assert.match(pdcSrc.slice(pdcSrc.indexOf("export async function lockPdcTransition")), /^[\s\S]{0,700}await requirePdcAdd\(sql, userId\)/);
  const without: string[] = [];
  let total = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const text = readFileSync(join(dir, file), "utf8");
    const marks = [...text.matchAll(/export const (\w+) = createServerFn\(\{[^}]*name:\s*"([^"]+)"/g)];
    marks.forEach((m, i) => {
      total += 1;
      const body = text.slice(m.index!, i + 1 < marks.length ? marks[i + 1]!.index! : text.length);
      const handler = body.slice(body.indexOf(".handler("));
      const ownPreferences = file === "user-prefs.ts" && ["user-prefs.getMyPreferences", "user-prefs.saveMyPreferences"].includes(m[2]!);
      if (ownPreferences) {
        assert.match(body, /\.middleware\(\[authMiddleware\]\)/);
        assert.match(handler, /const staff = await me\(sql, context.userId\);/);
        assert.match(text, /async function me\(sql: Sql, userId: string\) \{\s*const staff = await ensureStaff\(sql, userId\);\s*if \(!staff.is_active\) throw/);
        assert.match(handler, /readPrefs\(sql, staff.id\)/);
        if (m[2] === "user-prefs.saveMyPreferences") assert.match(handler, /\[staff.id, JSON.stringify\(next\)\]/);
      } else if (!check.test(handler)) without.push(m[2]!);
    });
  }
  assert.ok(total >= 273);
  // Reviewed 2026-10-30 (security fixes): every reference list, preview, document link and the developer log now need an active
  // staff member; a document link also needs View on the resolved document's module. Left: the books-ready step, which only the
  // main PC itself runs (it is not in the main-PC action list, so no window or remote session can call it) and is idempotent schema prep.
  assert.deepEqual(without.sort(), [
    "books-admin.booksReady",
  ]);
});

test("Fix 119 wiring: a staff PC does not prepare the books itself while the main PC runs every action, and the sign-in screen asks the books action for the product name", () => {
  const localDb = readFileSync(join(ROOT, "src/lib/local-db.ts"), "utf8");
  assert.match(localDb, /if \(!seedEmptyNext\) \{/);
  assert.ok(localDb.indexOf("if (!seedEmptyNext)") < localDb.indexOf("const { ensureAuthReady }"), "server-owned bootstrap also applies to main-PC staff");
  assert.match(localDb, /\(await fnStatus\(\)\)\.mode === "all"\) return sql/);
  const login = readFileSync(join(ROOT, "src/components/login-form.tsx"), "utf8");
  const desktopBranch = login.slice(login.indexOf("if (desktop) {"), login.indexOf("if (onEntered) onEntered()"));
  assert.ok(!/sql\.query/.test(desktopBranch), "the desktop branch sends no SQL");
  assert.match(desktopBranch, /getMe\(\)/);
  const books = readFileSync(join(ROOT, "desktop/books-server.mjs"), "utf8");
  assert.match(books, /if \(!localTrusted && !remoteDeveloper\(req\)\) \{/);
  assert.match(books, /code: RAW_SQL_CLOSED_CODE/);
});
