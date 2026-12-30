import crypto from "node:crypto";

export const VPN_PROXY_HEADER = "x-sjmr-vpn-proxy";

export function headerValue(req, name) {
  const headers = req?.headers || {};
  const raw = headers[name] ?? headers[String(name || "").toLowerCase()];
  return String(Array.isArray(raw) ? raw[0] : raw || "");
}

export function viaVpnProxy(req, secret) {
  const expected = String(secret || "");
  const got = headerValue(req, VPN_PROXY_HEADER);
  if (!expected || !got || expected.length !== got.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(got));
  } catch {
    return false;
  }
}

export function clientAddress(req, secret) {
  if (viaVpnProxy(req, secret)) {
    return headerValue(req, "x-forwarded-for").split(",")[0].trim();
  }
  return String(req?.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

export function requestIsLoopback(req, secret) {
  if (viaVpnProxy(req, secret)) return false;
  const raw = String(req?.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  return raw === "127.0.0.1" || raw === "::1";
}

/** Host proxy header rules. Strips a presented host token and stamps the real peer. */
export function hostProxyHeaders(inbound, peerIp, secret) {
  const headers = { ...(inbound || {}) };
  delete headers["x-sjmr-host-token"];
  delete headers["X-Sjmr-Host-Token"];
  headers["x-forwarded-for"] = String(peerIp || "");
  headers[VPN_PROXY_HEADER] = String(secret || "");
  return headers;
}
