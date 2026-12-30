import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { officeBridge } from "./office-bridge.ts";

const bridge = { hostPdfToken: async () => "TOKEN" };

test("a window uses its own desktop bridge, else its parent's, else none", () => {
  assert.equal(officeBridge({ sjmrOffice: bridge }), bridge);
  const top = { sjmrOffice: bridge };
  assert.equal(officeBridge({ parent: top }), bridge, "a hidden frame of this program uses the parent's bridge");
  assert.equal(officeBridge({ parent: { parent: null } }), undefined);
  assert.equal(officeBridge(null), undefined);
  const self: { parent?: unknown; sjmrOffice?: unknown } = {};
  self.parent = self;
  assert.equal(officeBridge(self as never), undefined, "a top window is not its own parent");
  const foreign = {
    get parent() {
      throw new Error("Blocked a frame from another origin");
    },
  };
  assert.equal(officeBridge(foreign as never), undefined, "a parent from another site gives no bridge");
});

test("the books connection of the hidden PDF frame carries the main-PC token for the Developer", async () => {
  const seen: Record<string, string>[] = [];
  const store = (data: Record<string, string>) => ({ getItem: (k: string) => data[k] ?? null, setItem() {}, removeItem() {} });
  const g = globalThis as unknown as Record<string, unknown>;
  const before = { window: g.window, fetch: g.fetch };
  // The frame has no bridge of its own; its parent window does. Only the Developer session is present (no staff session).
  g.window = {
    parent: { sjmrOffice: bridge },
    sessionStorage: store({ "sjmr.superadmin-session": "SA1" }),
    localStorage: store({}),
    location: { hostname: "127.0.0.1" },
  };
  (g.window as { parent: unknown }).parent = { sjmrOffice: bridge };
  g.fetch = async (_url: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    return { ok: true, json: async () => ({ ok: true, rows: [] }) };
  };
  try {
    const { lanQuery } = await import("./lan-sql.ts");
    await lanQuery("select 1");
  } finally {
    g.window = before.window;
    g.fetch = before.fetch;
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0]["x-sjmr-host-token"], "TOKEN", "without it the main PC refuses the Developer's SQL and the PDF never builds");
  assert.equal(seen[0]["x-sjmr-superadmin-session"], "SA1");
});

test("lan-sql reads the bridge through officeBridge() in both places", () => {
  const src = readFileSync(new URL("./lan-sql.ts", import.meta.url), "utf8");
  assert.equal((src.match(/officeBridge\(\)/g) || []).length, 2);
  assert.doesNotMatch(src, /\(window as Window & \{ sjmrOffice/);
});

test("a PDF that cannot load its page says what the hidden page showed", () => {
  const src = readFileSync(new URL("./pdf-service.ts", import.meta.url), "utf8");
  assert.match(src, /Document preview timed out: \$\{shown\}/);
});
