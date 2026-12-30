// Fix 283: gzip for the answers of the main PC's web server. Over a VPN every byte costs time; JSON and JavaScript shrink 5 to 10 times.
// - Dynamic answers (books actions, pages): only a text type, only when nothing was written yet (a streamed answer is left alone),
//   only 1 KB to 64 MB (bigger is sent as it is: never hold a whole backup in memory twice), compressed off the main thread.
// - Program files (/assets, html, css, js, svg, wasm): compressed once per file and version, kept in memory.
// Nothing here changes what is sent, only how it travels; a client that does not say it accepts gzip gets the old answer.
import crypto from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";

export const MIN_BYTES = 1024;
export const MAX_BYTES = 64 * 1024 * 1024;
const TEXT = /^(application\/(json|javascript|x-javascript|xml|wasm)|text\/|image\/svg\+xml)/i;

export function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req?.headers?.["accept-encoding"] || ""));
}

export function compressibleType(type) {
  return TEXT.test(String(type || ""));
}

function addVary(res) {
  const current = String(res.getHeader("vary") || "");
  if (!/accept-encoding/i.test(current)) res.setHeader("vary", current ? `${current}, Accept-Encoding` : "Accept-Encoding");
}

/** Call at the top of the request handler. Wraps res.end for the simple "set headers, then end(body)" answers. */
export function enableCompression(req, res) {
  if (!acceptsGzip(req) || String(req.method || "GET").toUpperCase() === "HEAD") return;
  const originalEnd = res.end.bind(res);
  res.end = function end(chunk, encoding, callback) {
    if (typeof chunk === "function") {
      callback = chunk;
      chunk = undefined;
    } else if (typeof encoding === "function") {
      callback = encoding;
      encoding = undefined;
    }
    const pass = () => originalEnd(chunk, encoding, callback);
    try {
      if (chunk == null || res.headersSent || res.writableEnded || res.getHeader("content-encoding")) return pass();
      const status = res.statusCode || 200;
      if (status < 200 || status === 204 || status === 205 || status === 304) return pass();
      if (!compressibleType(res.getHeader("content-type"))) return pass();
      const body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === "string" ? encoding : "utf8");
      if (body.length < MIN_BYTES || body.length > MAX_BYTES) return pass();
      zlib.gzip(body, { level: 5 }, (err, packed) => {
        if (err || res.writableEnded || res.destroyed || packed.length >= body.length) {
          if (res.destroyed || res.writableEnded) return;
          return originalEnd(body, callback);
        }
        res.removeHeader("content-length");
        res.setHeader("content-encoding", "gzip");
        addVary(res);
        res.setHeader("content-length", String(packed.length));
        originalEnd(packed, callback);
      });
    } catch {
      return pass();
    }
  };
}

const staticCache = new Map(); // path -> { key, digest, checkedAt, packed }
const STATIC_LIMIT = 48;
const STATIC_EXT = new Set([".js", ".mjs", ".css", ".html", ".svg", ".json", ".wasm", ".txt", ".xml", ".webmanifest"]);
// Fix 479: file times are coarse (a few ms on Linux ext4, 2 s on FAT), so a file rewritten in place with the same size inside one
// clock tick keeps the same size and mtime. Like git's "racy clean" rule, a cache entry whose file time is not clearly older than
// the moment it was checked is confirmed by the content (a hash, no new gzip) before it is used.
const RACY_MS = 3000;

function staticKey(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
}

function digestOf(raw) {
  return crypto.createHash("sha1").update(raw).digest("hex");
}

/**
 * A program file for a client that accepts gzip: { packed, size } or null (send the file as it is).
 * Files under 1 KB or over 8 MB, other types, or a file that does not shrink are sent as they are.
 */
export function gzippedStatic(req, filePath, ext, now = Date.now()) {
  if (!acceptsGzip(req) || !STATIC_EXT.has(String(ext || "").toLowerCase())) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size < MIN_BYTES || stat.size > 8 * 1024 * 1024) return null;
  const key = staticKey(stat);
  const hit = staticCache.get(filePath);
  let raw = null;
  if (hit && hit.key === key) {
    const racy = Math.max(stat.mtimeMs, stat.ctimeMs) > hit.checkedAt - RACY_MS;
    if (!racy) return hit.packed ? { packed: hit.packed } : null;
    try {
      raw = fs.readFileSync(filePath);
    } catch {
      return null;
    }
    if (digestOf(raw) === hit.digest) {
      hit.checkedAt = now;
      return hit.packed ? { packed: hit.packed } : null;
    }
  }
  let packed;
  let digest = "";
  try {
    raw ??= fs.readFileSync(filePath);
    digest = digestOf(raw);
    const out = zlib.gzipSync(raw, { level: 6 });
    packed = out.length < raw.length ? out : null;
  } catch {
    packed = null;
  }
  staticCache.delete(filePath);
  if (staticCache.size >= STATIC_LIMIT) staticCache.delete(staticCache.keys().next().value);
  staticCache.set(filePath, { key, digest, checkedAt: now, packed });
  return packed ? { packed } : null;
}

export function sendGzippedStatic(res, packed, type, cacheControl) {
  res.statusCode = 200;
  res.setHeader("content-type", type);
  res.setHeader("cache-control", cacheControl);
  res.setHeader("content-encoding", "gzip");
  addVary(res);
  res.setHeader("content-length", String(packed.length));
  res.end(packed);
}
