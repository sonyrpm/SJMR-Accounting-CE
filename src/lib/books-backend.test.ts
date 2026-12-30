import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { booksBackendFor, readDesktopState } from "./lan-sql.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const found = (data: Record<string, unknown>) => ({ kind: "found" as const, data });
const missing = { kind: "missing" as const };
const error = { kind: "error" as const };

function script(answers: Array<ReturnType<typeof found> | typeof missing | typeof error>) {
  let call = 0;
  const urls: string[] = [];
  const probe = async (url: string) => {
    urls.push(url);
    const row = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return row;
  };
  return { probe, urls };
}

test("an installed program is recognised", async () => {
  const s = script([found({ installed: true, name: "SJMR Accounting" })]);
  const r = await readDesktopState({ probe: s.probe, gapMs: 0 });
  assert.equal(r.state, "installed");
  assert.deepEqual(s.urls, ["/sjmr-desktop.json"]);
});

test("a plain web page (not installed, or no desktop file at all) is 'web'", async () => {
  assert.equal((await readDesktopState({ probe: script([found({ installed: false })]).probe, gapMs: 0 })).state, "web");
  assert.equal((await readDesktopState({ probe: script([missing]).probe, gapMs: 0 })).state, "web");
});

test("no answer, a server error or a timeout is 'unknown', never 'web'", async () => {
  assert.equal((await readDesktopState({ probe: script([error]).probe, gapMs: 0 })).state, "unknown");
});

test("a busy or starting server gets several tries before the answer is unknown", async () => {
  const s = script([error, error, found({ installed: true })]);
  assert.equal((await readDesktopState({ probe: s.probe, gapMs: 0 })).state, "installed");
  assert.equal(s.urls.length, 3, "two failed tries and one good answer");
  const never = script([error]);
  assert.equal((await readDesktopState({ probe: never.probe, gapMs: 0, attempts: 3 })).state, "unknown");
  assert.equal(never.urls.length, 3);
});

test("which books open: unknown never silently becomes browser books for an installed program", () => {
  const installed = { state: "installed", meta: { installed: true } } as const;
  assert.equal(booksBackendFor(installed, { bridge: false, remembered: false }), "server");
  assert.equal(booksBackendFor({ state: "web" }, { bridge: false, remembered: false }), "browser");
  // the program's own window, or a browser that has opened the server books before: refuse
  assert.equal(booksBackendFor({ state: "unknown" }, { bridge: true, remembered: false }), "blocked");
  assert.equal(booksBackendFor({ state: "unknown" }, { bridge: false, remembered: true }), "blocked");
  // a plain web user who never used the server keeps the existing offline books
  assert.equal(booksBackendFor({ state: "unknown" }, { bridge: false, remembered: false }), "browser");
});

test("local-db opens browser books only through the backend decision, and a blocked choice is not cached", () => {
  const src = read("src/lib/local-db.ts");
  const open = src.slice(src.indexOf("export async function getLocalSql"), src.indexOf("export function warmupBooks"));
  assert.match(open, /booksBackendFor\(/);
  assert.match(open, /backend === "blocked"\) throw new Error\(BOOKS_SERVICE_UNREACHABLE\)/);
  assert.doesNotMatch(open, /readDesktopMeta\(/);
  assert.match(open, /g\.__awLocalSql__ = undefined;\s*\n\s*throw err;/, "a failed open is retried, not remembered");
});

test("the invoice list never shows a failed load as an empty company", () => {
  const page = read("src/routes/_authed/invoices/index.tsx");
  assert.match(page, /list\.isError \|\| \(wideOn && wide\.isError\) \? "Invoices could not be loaded\. This is not an empty company/);
  assert.match(page, /const refresh = \(\) => \{\s+void list\.refetch\(\);/);
  assert.match(page, /onClick=\{refresh\}>Retry/);
});
