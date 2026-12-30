// Fix 302: the speed-test routes of the main PC, run on a real http server.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import test from "node:test";
import { clampKb, handleSpeedRoute, MAX_DOWN_KB, MAX_UP_BYTES } from "./speed-test.mjs";

function serve(deps) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const handled = await handleSpeedRoute(req, res, url, req.method, deps);
    if (!handled) {
      res.statusCode = 404;
      res.end("no");
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

test("ping answers small, with a Server-Timing header and the books time when asked", async () => {
  const { server, base } = await serve({ booksQuery: async () => { await new Promise((r) => setTimeout(r, 30)); return [{ "?column?": 1 }]; } });
  try {
    const plain = await fetch(`${base}/__desktop/speed-ping`);
    assert.equal(plain.status, 200);
    assert.match(plain.headers.get("server-timing"), /app;dur=/);
    assert.equal((await plain.json()).dbMs, null);
    const withDb = await fetch(`${base}/__desktop/speed-ping?db=1`);
    const body = await withDb.json();
    assert.ok(body.dbMs >= 25, `db time ${body.dbMs}`);
    assert.match(withDb.headers.get("server-timing"), /db;dur=/);
  } finally {
    server.close();
  }
});

test("a books read that fails does not fail the ping", async () => {
  const { server, base } = await serve({ booksQuery: async () => { throw new Error("books closed"); } });
  try {
    const res = await fetch(`${base}/__desktop/speed-ping?db=1`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).dbMs, null);
  } finally {
    server.close();
  }
});

test("download sends exactly the asked size, capped, and does not compress", async () => {
  const { server, base } = await serve({});
  try {
    const res = await fetch(`${base}/__desktop/speed-down?kb=130`, { headers: { "accept-encoding": "gzip" } });
    assert.equal(res.headers.get("content-type"), "application/octet-stream");
    assert.equal((await res.arrayBuffer()).byteLength, 130 * 1024);
    const big = await fetch(`${base}/__desktop/speed-down?kb=999999`);
    assert.equal((await big.arrayBuffer()).byteLength, MAX_DOWN_KB * 1024);
    assert.equal(clampKb("abc"), 1);
    assert.equal(clampKb(0), 1);
  } finally {
    server.close();
  }
});

test("upload counts the bytes and refuses a body that is too big", async () => {
  const { server, base } = await serve({});
  try {
    const ok = await fetch(`${base}/__desktop/speed-up`, { method: "POST", body: new Uint8Array(256 * 1024) });
    const out = await ok.json();
    assert.equal(out.bytes, 256 * 1024);
    assert.equal(out.ok, true);
    const big = await fetch(`${base}/__desktop/speed-up`, { method: "POST", body: new Uint8Array(MAX_UP_BYTES + 1024 * 1024) }).catch((e) => e);
    if (big instanceof Response) assert.equal(big.status, 413);
  } finally {
    server.close();
  }
});

test("other paths are not taken, and the routes are wired after the sign-in check", () => {
  const run = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.ok(run.indexOf("handleSpeedRoute(req, res, url, method") > run.indexOf("const netUser = requireNetUser(req, res);"));
  assert.match(fs.readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8"), /"speed-test\.mjs"/);
});
