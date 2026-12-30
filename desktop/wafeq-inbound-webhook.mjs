import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MAX_BODY = 64 * 1024;
const INTERVAL = 15_000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const EVENT_ID = /^evt_[A-Za-z0-9_-]{1,124}$/;
const DOCUMENT_ID = /^inv_[A-Za-z0-9_-]{1,120}$/;

function signingKey(secret) {
  const encoded = typeof secret === "string" && secret.startsWith("whsec_") ? secret.slice(6) : secret;
  if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const key = Buffer.from(encoded, "base64");
  return key.length >= 16 ? key : null;
}

/** Verify Standard Webhooks over the original bytes, including the timestamp of this delivery attempt. */
export function verifyWafeqEvent(raw, headers, key, mode, now = Date.now()) {
  const id = headers["webhook-id"];
  const stamp = headers["webhook-timestamp"];
  const signatures = headers["webhook-signature"];
  if (!key || typeof id !== "string" || !EVENT_ID.test(id) || typeof stamp !== "string" ||
      !/^\d{1,12}$/.test(stamp) || Math.abs(now / 1000 - Number(stamp)) > 300 ||
      typeof signatures !== "string") return { status: 401 };
  const expected = createHmac("sha256", key).update(`${id}.${stamp}.`).update(raw).digest();
  const verified = signatures.split(/\s+/).some(signature => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
    const supplied = Buffer.from(signature.slice(3), "base64");
    return supplied.length === expected.length && timingSafeEqual(expected, supplied);
  });
  if (!verified) return { status: 401 };
  let event;
  try { event = JSON.parse(raw.toString("utf8")); } catch { return { status: 400 }; }
  if (event?.id !== id || event.version !== "1" || event.environment !== mode ||
      typeof event.test !== "boolean") return { status: 400 };
  if (event.test || event.type !== "document.received") return { status: 204 };
  const data = event.data;
  if (!data || data.status !== "received" || typeof data.document_id !== "string" || !DOCUMENT_ID.test(data.document_id) ||
      typeof data.taxpayer_id !== "string" || !ID.test(data.taxpayer_id) ||
      !Array.isArray(data.grant_ids) || !data.grant_ids.length ||
      !data.grant_ids.every(grant => typeof grant === "string" && ID.test(grant)) ||
      typeof event.participant_id !== "string" || !/^0235:[0-9]{10}$/.test(event.participant_id) ||
      typeof event.created_at !== "string" || !Number.isFinite(Date.parse(event.created_at))) return { status: 400 };
  // A self-billed document can be delivered to the seller. It does not belong in Purchases.
  if (data.buyer_id !== event.participant_id) return { status: 204 };
  return { status: 202, job: {
    id, documentId: data.document_id, taxpayerId: data.taxpayer_id, grantIds: data.grant_ids,
    buyerPeppolId: data.buyer_id, receivedAt: new Date(event.created_at).toISOString(),
  } };
}

/** One loopback-only receiver. An HTTPS proxy can forward these two paths without exposing the books server. */
export function startWafeqWebhook({ root, port, secrets, connection, receive }) {
  const keys = Object.fromEntries(["sandbox", "live"].map(mode => [mode, signingKey(secrets[mode])]));
  if (!keys.sandbox && !keys.live) return null;
  const folder = (mode, taxpayerId) => path.join(root, "books", "wafeq-receipts", mode, taxpayerId);
  let busy = false;
  let wake = false;
  let closed = false;

  async function poll() {
    if (closed) return;
    if (busy) { wake = true; return; }
    busy = true;
    try {
      const current = await connection();
      if (!current || !keys[current.mode] || !ID.test(current.taxpayerId)) return;
      const dir = folder(current.mode, current.taxpayerId);
      if (!fs.existsSync(dir)) return;
      const jobs = fs.readdirSync(dir).filter(name => name.endsWith(".json") && EVENT_ID.test(name.slice(0, -5)));
      const due = jobs.map(name => {
        const file = path.join(dir, name);
        return { file, at: fs.statSync(file).mtimeMs };
      }).filter(item => item.at <= Date.now()).sort((a, b) => a.at - b.at);
      await Promise.allSettled(due.slice(0, 4).map(async ({ file }) => {
        if (closed) return;
        try {
          const job = JSON.parse(fs.readFileSync(file, "utf8"));
          if (job.buyerPeppolId !== current.buyerPeppolId || !job.grantIds.includes(current.grantId)) throw new Error("The saved buyer grant changed.");
          await receive(current, job);
          // A marker makes a repeated webhook cheap, even after this program restarts.
          fs.renameSync(file, file.replace(/\.json$/, ".done"));
        } catch {
          // Keep the notification for retry without repeatedly calling the provider for an older failure.
          const age = Date.now() - fs.statSync(file).birthtimeMs;
          const delay = age < 5 * 60_000 ? 60_000 : age < 60 * 60_000 ? 5 * 60_000 : 15 * 60_000;
          const next = new Date(Date.now() + delay);
          fs.utimesSync(file, next, next);
        }
      }));
    } catch {
      // A company may be switching or opening. Leave queued events on disk for the next pass.
    } finally {
      busy = false;
      if (wake) { wake = false; void poll(); }
    }
  }

  const server = http.createServer({ requestTimeout: 10_000 }, async (req, res) => {
    const end = status => { res.writeHead(status, { "Cache-Control": "no-store" }); res.end(); };
    const mode = req.url === "/wafeq/sandbox" ? "sandbox" : req.url === "/wafeq/live" ? "live" : "";
    if (!mode || !keys[mode]) return end(404);
    if (req.method !== "POST") return end(405);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return end(413);
        chunks.push(chunk);
      }
      const { status, job } = verifyWafeqEvent(Buffer.concat(chunks), req.headers, keys[mode], mode);
      if (!job) return end(status);
      const dir = folder(mode, job.taxpayerId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${job.id}.json`);
      if (!fs.existsSync(file) && !fs.existsSync(path.join(dir, `${job.id}.done`))) {
        const temporary = path.join(dir, `.${randomUUID()}.tmp`);
        try {
          fs.writeFileSync(temporary, JSON.stringify(job), { flag: "wx", mode: 0o600, flush: true });
          fs.renameSync(temporary, file);
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      }
      end(status);
      void poll();
    } catch {
      if (!res.headersSent) end(503);
    }
  });
  const timer = setInterval(() => void poll(), INTERVAL);
  timer.unref();
  server.on("error", () => console.warn("[wafeq-receipts] Could not start the loopback receiver. Check its configured port."));
  server.on("close", () => { closed = true; clearInterval(timer); });
  server.listen({ port, host: "127.0.0.1" });
  server.unref();
  return server;
}
