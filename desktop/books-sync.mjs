// Fix 386: pull the open company of ANOTHER SJMR main PC into this one (Developer tool, one way: the other PC is only read).
// Pairing: the pulling PC (laptop) asks, the source PC (Accounts) shows the laptop's installation id and name, an administrator approves once.
// The approval gives the laptop its own secret key (delivered through an X25519 exchange, never in the clear). Later requests are proved with
// an HMAC of that key and the data travels gzip + AES-256-GCM, so plain HTTP on the office network shows nothing readable.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual,
} from "node:crypto";

const PEERS_FILE = "sync-peers.json";
const SOURCE_FILE = "sync-source.json";
const PENDING_LIMIT = 5;
const PENDING_TTL_MS = 30 * 60 * 1000;
const SKEW_MS = 2 * 60 * 1000;
export const DEFAULT_SYNC_PORT = 18765;

const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (text) => Buffer.from(String(text || ""), "base64");
const sha256 = (...parts) => { const h = createHash("sha256"); for (const p of parts) h.update(p); return h.digest(); };

/** Six digits both people can compare: made from both public keys, so a man in the middle cannot show the same number on both screens. */
export function pairingCode(pubA, pubB) {
  const sorted = [unb64(pubA), unb64(pubB)].sort(Buffer.compare);
  const n = sha256(sorted[0], sorted[1]).readUInt32BE(0) % 1000000;
  return String(n).padStart(6, "0");
}

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { pub: b64(publicKey.export({ type: "spki", format: "der" })), priv: b64(privateKey.export({ type: "pkcs8", format: "der" })) };
}

function shared(privB64, pubB64) {
  const privateKey = createPrivateKey({ key: unb64(privB64), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey({ key: unb64(pubB64), format: "der", type: "spki" });
  return diffieHellman({ privateKey, publicKey });
}

function boxKey(secret, info, salt = Buffer.alloc(0)) {
  return Buffer.from(hkdfSync("sha256", secret, salt, info, 32));
}

function seal(key, plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

function open(key, blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 29) throw new Error("The answer is damaged.");
  const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  decipher.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, file);
}

const clean = (text, max) => Array.from(String(text ?? "")).map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").trim().slice(0, max);

/** "192.168.1.20", "192.168.1.20:18765", "http://pc:18765/" -> "http://host:port". Only http(s). */
export function normalizeAddress(text) {
  let raw = String(text || "").trim();
  if (!raw) throw new Error("Enter the address of the other PC, for example 192.168.1.20:18765.");
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try { url = new URL(raw); } catch { throw new Error("That address is not valid."); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) throw new Error("That address is not valid.");
  if (url.username || url.password) throw new Error("Do not put a user name or password in the address.");
  const port = url.port || (url.protocol === "https:" ? "443" : String(DEFAULT_SYNC_PORT));
  return `${url.protocol}//${url.hostname.includes(":") ? `[${url.hostname}]` : url.hostname}:${port}`;
}

/** @param {{ root: () => string, installId: () => string, computerName?: () => string, now?: () => number, request?: Function }} deps */
export function createBooksSync(deps) {
  const now = deps.now || (() => Date.now());
  const rootDir = () => String(deps.root() || "");
  const peersFile = () => path.join(rootDir(), "books", PEERS_FILE);
  const sourceFile = () => path.join(rootDir(), "books", SOURCE_FILE);
  const name = () => clean(deps.computerName ? deps.computerName() : "", 60) || "This PC";
  const pending = new Map(); // installId -> request waiting for an administrator
  const seen = new Map(); // nonce -> expiry (a request is accepted once)
  const request = deps.request || httpRequest;

  const peersDoc = () => {
    const doc = readJson(peersFile(), {});
    return { enabled: doc.enabled === true, peers: Array.isArray(doc.peers) ? doc.peers : [] };
  };
  const savePeers = (doc) => writeJson(peersFile(), doc);
  const sweep = () => {
    const t = now();
    for (const [id, row] of pending) if (t - row.at > PENDING_TTL_MS) pending.delete(id);
    for (const [nonce, until] of seen) if (until < t) seen.delete(nonce);
  };

  // ---------------- source side (the Accounts PC) ----------------
  const refuse = (status, error, code) => Object.assign(new Error(error), { status, code });
  const requireEnabled = () => {
    if (!peersDoc().enabled) throw refuse(403, "This PC does not allow other PCs to pull its company data. Turn on the sharing switch in Developer first.", "sync-off");
  };

  const source = {
    settings() {
      const doc = peersDoc();
      return {
        enabled: doc.enabled,
        peers: doc.peers.map((p) => ({ installId: p.installId, name: p.name, since: p.since, lastPull: p.lastPull || "", lastIp: p.lastIp || "" })),
      };
    },
    setEnabled(on) {
      const doc = peersDoc();
      doc.enabled = on === true;
      savePeers(doc);
      if (!doc.enabled) pending.clear();
      return source.settings();
    },
    /** The laptop asks to be approved. Answers at once with this PC's public key (the code to compare). */
    hello(body, ip) {
      requireEnabled();
      sweep();
      const installId = clean(body?.installId, 80);
      const peerName = clean(body?.name, 60);
      const pub = String(body?.pub || "");
      const claimHash = String(body?.claimHash || "");
      if (!/^[A-Za-z0-9-]{8,80}$/.test(installId) || !peerName || !/^[A-Za-z0-9+/=]{20,200}$/.test(pub) || !/^[0-9a-f]{64}$/.test(claimHash)) throw refuse(400, "The request is not valid.", "bad-request");
      try { createPublicKey({ key: unb64(pub), format: "der", type: "spki" }); } catch { throw refuse(400, "The request is not valid.", "bad-request"); }
      const known = peersDoc().peers.find((p) => p.installId === installId);
      if (known) throw refuse(409, "This PC is already approved. Use Pull. To pair again, ask the other PC to remove it first.", "already-paired");
      const old = pending.get(installId);
      if (!old && pending.size >= PENDING_LIMIT) throw refuse(429, "Too many requests are waiting. Try again later.", "busy");
      if (old && now() - old.at < 3000) throw refuse(429, "Wait a few seconds before asking again.", "slow-down");
      const mine = keyPair();
      const row = { installId, name: peerName, pub, claimHash, ip: clean(ip, 60), at: now(), state: "pending", myPub: mine.pub, myPriv: mine.priv, code: pairingCode(pub, mine.pub) };
      pending.set(installId, row);
      return { state: "pending", pub: mine.pub };
    },
    /** For the administrator on the Accounts PC. */
    pending() {
      sweep();
      return [...pending.values()].filter((r) => r.state === "pending").map((r) => ({ installId: r.installId, name: r.name, ip: r.ip, at: r.at, code: r.code }));
    },
    approve(installId) {
      const row = pending.get(String(installId));
      if (!row || row.state !== "pending") throw refuse(404, "That request is no longer waiting.", "gone");
      const secret = randomBytes(32);
      const key = boxKey(shared(row.myPriv, row.pub), "sjmr-sync-pair", Buffer.from(row.claimHash, "hex"));
      row.reply = b64(seal(key, secret));
      row.state = "approved";
      const doc = peersDoc();
      doc.peers = doc.peers.filter((p) => p.installId !== row.installId);
      doc.peers.push({ installId: row.installId, name: row.name, secret: b64(secret), since: new Date(now()).toISOString(), lastPull: "", lastIp: row.ip });
      savePeers(doc);
      return { ok: true, name: row.name };
    },
    reject(installId) {
      const row = pending.get(String(installId));
      if (!row) throw refuse(404, "That request is no longer waiting.", "gone");
      row.state = "rejected";
      return { ok: true };
    },
    remove(installId) {
      const doc = peersDoc();
      const before = doc.peers.length;
      doc.peers = doc.peers.filter((p) => p.installId !== String(installId));
      if (doc.peers.length === before) throw refuse(404, "That PC is not in the list.", "gone");
      savePeers(doc);
      pending.delete(String(installId));
      return source.settings();
    },
    /** The laptop asks whether it was approved. The key arrives sealed with the exchange made at hello and is handed out once. */
    status(body) {
      requireEnabled();
      sweep();
      const installId = clean(body?.installId, 80);
      const row = pending.get(installId);
      if (!row) throw refuse(404, "There is no request from this PC. Ask again.", "none");
      const claim = String(body?.claim || "");
      if (!/^[0-9a-f]{64}$/.test(claim) || !timingSafeEqual(sha256(Buffer.from(claim, "hex")), Buffer.from(row.claimHash, "hex"))) throw refuse(403, "Not allowed.", "bad-claim");
      if (row.state === "pending") return { state: "pending" };
      if (row.state === "rejected") { pending.delete(installId); return { state: "rejected" }; }
      const reply = row.reply;
      pending.delete(installId); // handed out once
      return { state: "approved", sealed: reply, pub: row.myPub };
    },
    /** @returns {{ installId: string, name: string, secret: Buffer }} the approved PC that made a valid, fresh request */
    verifyExport(body, ip) {
      requireEnabled();
      sweep();
      const installId = clean(body?.installId, 80);
      const ts = Number(body?.ts);
      const nonce = String(body?.nonce || "");
      const mac = String(body?.mac || "");
      if (!installId || !Number.isFinite(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(mac)) throw refuse(400, "The request is not valid.", "bad-request");
      const doc = peersDoc();
      const peer = doc.peers.find((p) => p.installId === installId);
      if (!peer) throw refuse(403, "This PC is not approved. Pair it again.", "not-paired");
      if (Math.abs(now() - ts) > SKEW_MS) throw refuse(403, "The clocks of the two PCs differ by more than two minutes.", "clock");
      const want = createHmac("sha256", unb64(peer.secret)).update(`export|${installId}|${ts}|${nonce}`).digest();
      if (!timingSafeEqual(want, Buffer.from(mac, "hex"))) throw refuse(403, "Not allowed.", "bad-mac");
      if (seen.has(nonce)) throw refuse(403, "Not allowed.", "replay");
      seen.set(nonce, now() + 2 * SKEW_MS);
      peer.lastPull = new Date(now()).toISOString();
      peer.lastIp = clean(ip, 60);
      savePeers(doc);
      return { installId, name: peer.name, secret: unb64(peer.secret) };
    },
    /** gzip + AES-256-GCM with a key made from the pair secret and the request's nonce */
    encryptExport(peer, nonce, jsonText) {
      return seal(boxKey(peer.secret, "sjmr-sync-export", Buffer.from(nonce, "hex")), zlib.gzipSync(Buffer.from(jsonText, "utf8"), { level: 6 }));
    },
  };

  // ---------------- pulling side (the laptop) ----------------
  const target = {
    info() {
      const doc = readJson(sourceFile(), {});
      return { address: doc.address || "", paired: Boolean(doc.secret), waiting: Boolean(doc.pending), code: doc.pending?.code || "", lastPull: doc.lastPull || null };
    },
    forget() {
      try { fs.rmSync(sourceFile(), { force: true }); } catch { /* nothing to remove */ }
      return target.info();
    },
    async pairStart(addressText) {
      const base = normalizeAddress(addressText);
      const mine = keyPair();
      const claim = randomBytes(32);
      const reply = await post(base, "/__desktop/sync/hello", { installId: deps.installId(), name: name(), pub: mine.pub, claimHash: sha256(claim).toString("hex") });
      writeJson(sourceFile(), { address: base, secret: "", pending: { priv: mine.priv, pub: mine.pub, claim: claim.toString("hex"), accountsPub: reply.pub, code: pairingCode(mine.pub, reply.pub), at: now() } });
      return target.info();
    },
    async pairCheck() {
      const doc = readJson(sourceFile(), {});
      if (doc.secret) return { state: "paired", ...target.info() };
      const p = doc.pending;
      if (!doc.address || !p) return { state: "none", ...target.info() };
      const reply = await post(doc.address, "/__desktop/sync/status", { installId: deps.installId(), claim: p.claim });
      if (reply.state === "pending") return { state: "pending", ...target.info() };
      if (reply.state === "rejected") { target.forget(); return { state: "rejected", ...target.info() }; }
      if (reply.state !== "approved") throw new Error("The other PC gave an answer this program does not understand.");
      const secret = open(boxKey(shared(p.priv, reply.pub), "sjmr-sync-pair", sha256(Buffer.from(p.claim, "hex"))), unb64(reply.sealed));
      writeJson(sourceFile(), { address: doc.address, secret: b64(secret), lastPull: doc.lastPull || null });
      return { state: "paired", ...target.info() };
    },
    /** The other PC's open company as JSON text. */
    async fetchExport() {
      const doc = readJson(sourceFile(), {});
      if (!doc.address || !doc.secret) throw new Error("This PC is not paired with another PC yet.");
      const ts = now();
      const nonce = randomBytes(16).toString("hex");
      const installId = deps.installId();
      const mac = createHmac("sha256", unb64(doc.secret)).update(`export|${installId}|${ts}|${nonce}`).digest("hex");
      let answer;
      try {
        answer = await post(doc.address, "/__desktop/sync/export", { installId, ts, nonce, mac }, { binary: true });
      } catch (err) {
        if (err?.code === "not-paired") target.forget();
        throw err;
      }
      const plain = zlib.gunzipSync(open(boxKey(unb64(doc.secret), "sjmr-sync-export", Buffer.from(nonce, "hex")), answer));
      return plain.toString("utf8");
    },
    markPulled(stats) {
      const doc = readJson(sourceFile(), {});
      if (!doc.secret) return;
      writeJson(sourceFile(), { ...doc, lastPull: { at: new Date(now()).toISOString(), ...stats } });
    },
  };

  async function post(base, route, body, opts = {}) {
    const res = await request(base, route, body, opts);
    return res;
  }

  return { source, target };
}

/** One POST with an Origin that matches the address (the other PC's CSRF check wants it), a time limit and a plain error message. */
export function httpRequest(base, route, body, { binary = false, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request({
      method: "POST", hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port, path: url.pathname,
      headers: { "content-type": "application/json", "content-length": payload.length, origin: url.origin, accept: binary ? "application/octet-stream" : "application/json" },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode === 200) {
          if (binary) return resolve(buf);
          try { return resolve(JSON.parse(buf.toString("utf8"))); } catch { return reject(new Error("The other PC gave an answer this program does not understand.")); }
        }
        let info = {};
        try { info = JSON.parse(buf.toString("utf8")); } catch { /* not JSON */ }
        reject(Object.assign(new Error(info.error || `The other PC refused the request (${res.statusCode}).`), { status: res.statusCode, code: info.code || "" }));
      });
    });
    req.on("timeout", () => { req.destroy(Object.assign(new Error("The other PC did not answer in time."), { code: "timeout" })); });
    req.on("error", (err) => reject(err?.code === "timeout" || err?.status ? err : new Error(`Could not reach ${url.host}. Check the address, that the other PC is on, and that it allows other PCs to ask.`)));
    req.end(payload);
  });
}

/** The three routes the pulling PC calls. They have no sign-in: each one proves itself (hello needs the switch and an approval, export needs the key). */
export async function handleSyncRoute(req, res, url, method, { sync, readBody, exportFile, callerIp, sendJson }) {
  const p = url.pathname;
  if (p !== "/__desktop/sync/hello" && p !== "/__desktop/sync/status" && p !== "/__desktop/sync/export") return false;
  if (method !== "POST") { sendJson(res, 405, { ok: false, error: "Not allowed" }); return true; }
  try {
    const body = await readBody(req);
    if (p === "/__desktop/sync/hello") sendJson(res, 200, sync.source.hello(body, callerIp));
    else if (p === "/__desktop/sync/status") sendJson(res, 200, sync.source.status(body));
    else {
      const peer = sync.source.verifyExport(body, callerIp);
      const text = await exportFile(peer);
      const blob = sync.source.encryptExport(peer, String(body.nonce), text);
      res.statusCode = 200;
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("cache-control", "no-store");
      res.end(blob);
    }
  } catch (err) {
    sendJson(res, Number(err?.status) || 500, { ok: false, error: err instanceof Error ? err.message : "Failed", code: err?.code || "" });
  }
  return true;
}
