"use strict";

/** A VPN office window is a client even when its page is http://127.0.0.1. */
function allowsServerPrivilege({ role, vpnClient }) {
  if (role === "client" || vpnClient) return false;
  return role === "server";
}

function isVpnForwarderUrl(raw, localPort) {
  try {
    const url = new URL(String(raw || ""));
    const host = url.hostname;
    const local = host === "127.0.0.1" || host === "localhost";
    return local && String(url.port || "") === String(localPort || "");
  } catch {
    return false;
  }
}

module.exports = { allowsServerPrivilege, isVpnForwarderUrl };
