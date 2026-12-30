// Free has no developer credentials, credential store, or developer sessions.
import crypto from "node:crypto";
import path from "node:path";

export function superAdminSessionProof() { return { ok: false, expired: false, reason: "disabled" }; }
export function installPwPending() { return false; }
export async function handleSuperAdminSecurityHttp() { return { status: 404, body: { ok: false } }; }

// Legacy test fixtures use these password helpers.
const ITERATIONS = 100_000;
export function licenceHiSecPath(root) {
  return path.join(root, "books", "hisec-licence.json");
}

function b64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function fromB64(text) {
  return Buffer.from(String(text || ""), "base64");
}

export function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(secret), salt, ITERATIONS, 32, "sha256");
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export function verifySecret(secret, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10000) return false;
  const salt = fromB64(parts[2]);
  const expected = fromB64(parts[3]);
  if (!salt.length || !expected.length) return false;
  const actual = crypto.pbkdf2Sync(String(secret || ""), salt, iterations, expected.length, "sha256");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}
