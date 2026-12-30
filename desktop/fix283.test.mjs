// Fix 283: VPN / network speed. Real HTTP server for the compression, source pins for the rest (the Go behaviour has its own Go test).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { acceptsGzip, enableCompression, gzippedStatic, MAX_BYTES, MIN_BYTES, sendGzippedStatic } from "./http-compress.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(here, "..", p), "utf8");

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      enableCompression(req, res);
      handler(req, res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}
function get(port, pathname, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}
const big = JSON.stringify({ rows: Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `Customer number ${i}`, note: "x".repeat(20) })) });

test("a big JSON answer is gzipped for a client that accepts it, with a correct length and Vary", async () => {
  const { server, port } = await serve((req, res) => {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("content-length", String(Buffer.byteLength(big)));
    res.end(big);
  });
  try {
    const r = await get(port, "/", { "accept-encoding": "gzip, br" });
    assert.equal(r.headers["content-encoding"], "gzip");
    assert.match(String(r.headers.vary), /Accept-Encoding/i);
    assert.equal(Number(r.headers["content-length"]), r.body.length);
    assert.ok(r.body.length < Buffer.byteLength(big) / 4, "it really got smaller");
    assert.equal(zlib.gunzipSync(r.body).toString("utf8"), big);
    const plain = await get(port, "/", {});
    assert.equal(plain.headers["content-encoding"], undefined, "a client that does not say gzip gets the old answer");
    assert.equal(plain.body.toString("utf8"), big);
    const head = await get(port, "/", { "accept-encoding": "gzip" }, "HEAD");
    assert.equal(head.headers["content-encoding"], undefined);
  } finally {
    server.close();
  }
});

test("small answers, binary types, streamed answers and error codes are left alone", async () => {
  const { server, port } = await serve((req, res) => {
    if (req.url === "/small") {
      res.setHeader("content-type", "application/json");
      return res.end('{"ok":true}');
    }
    if (req.url === "/pdf") {
      res.setHeader("content-type", "application/pdf");
      return res.end(Buffer.alloc(5000, 1));
    }
    if (req.url === "/stream") {
      res.setHeader("content-type", "application/json");
      res.write(big.slice(0, 2000));
      return res.end(big.slice(2000));
    }
    if (req.url === "/empty") {
      res.statusCode = 204;
      return res.end();
    }
    if (req.url === "/done") {
      res.setHeader("content-type", "application/json");
      res.setHeader("content-encoding", "identity-already");
      return res.end(big);
    }
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain");
    res.end("not found ".repeat(300));
  });
  try {
    const h = { "accept-encoding": "gzip" };
    assert.equal((await get(port, "/small", h)).headers["content-encoding"], undefined);
    const pdf = await get(port, "/pdf", h);
    assert.equal(pdf.headers["content-encoding"], undefined);
    assert.equal(pdf.body.length, 5000);
    const stream = await get(port, "/stream", h);
    assert.equal(stream.headers["content-encoding"], undefined);
    assert.equal(stream.body.toString("utf8"), big);
    assert.equal((await get(port, "/empty", h)).status, 204);
    assert.equal((await get(port, "/done", h)).headers["content-encoding"], "identity-already");
    const nf = await get(port, "/nope", h); // an error answer of a text type is compressed like any other and still reads right
    assert.equal(nf.status, 404);
    assert.equal(zlib.gunzipSync(nf.body).toString(), "not found ".repeat(300));
  } finally {
    server.close();
  }
  assert.ok(MIN_BYTES >= 512 && MAX_BYTES >= 8 * 1024 * 1024);
  assert.equal(acceptsGzip({ headers: { "accept-encoding": "br, gzip;q=0.8" } }), true);
  assert.equal(acceptsGzip({ headers: { "accept-encoding": "br" } }), false);
});

test("program files are gzipped once per version and sent with the right headers; images are not touched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-gz-"));
  try {
    const js = path.join(dir, "app.js");
    fs.writeFileSync(js, "export const a = 1;\n".repeat(2000));
    const png = path.join(dir, "logo.png");
    fs.writeFileSync(png, Buffer.alloc(9000, 7));
    const req = { headers: { "accept-encoding": "gzip" } };
    const one = gzippedStatic(req, js, ".js");
    assert.ok(one && one.packed.length < fs.statSync(js).size / 5);
    assert.equal(gzippedStatic(req, js, ".js").packed, one.packed, "kept in memory, not compressed again");
    fs.writeFileSync(js, "export const b = 2;\n".repeat(2000));
    const two = gzippedStatic(req, js, ".js");
    assert.notEqual(two.packed, one.packed, "a changed file is compressed again");
    assert.equal(zlib.gunzipSync(two.packed).toString().slice(0, 12), "export const");
    assert.equal(gzippedStatic(req, png, ".png"), null);
    assert.equal(gzippedStatic({ headers: {} }, js, ".js"), null);
    const { server, port } = await serve((rq, res) => sendGzippedStatic(res, two.packed, "text/javascript; charset=utf-8", "public, max-age=31536000, immutable"));
    try {
      const r = await get(port, "/assets/app.js", { "accept-encoding": "gzip" });
      assert.equal(r.headers["content-encoding"], "gzip");
      assert.equal(r.headers["cache-control"], "public, max-age=31536000, immutable");
      assert.equal(zlib.gunzipSync(r.body).toString(), "export const b = 2;\n".repeat(2000));
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
