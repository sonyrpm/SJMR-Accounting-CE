"use strict";
// Fix 321: a client PC keeps its sign-in when SJMR is closed and opened again.
// The window's saved sign-in (cookies, local / session storage) is cleared only when the user chose
// another main PC (new address, VPN join) or the address of the main PC changed. A normal start opens
// the program with the saved sign-in; the main PC still checks it and sends the sign-in page when it ended.
const fs = require("node:fs");
const path = require("node:path");

const FILE = "client-session.json";

function sameServer(a, b) {
  const norm = (u) => String(u || "").trim().replace(/\/+$/, "").toLowerCase();
  return Boolean(norm(a)) && norm(a) === norm(b);
}

/** Clear the saved sign-in? Only for a chosen new address or a changed one. */
function shouldClearClientStorage(lastUrl, url, force) {
  if (force) return true;
  return !sameServer(lastUrl, url);
}

function readLastClientUrl(userDataDir) {
  try {
    const text = fs.readFileSync(path.join(userDataDir, FILE), "utf8");
    const parsed = JSON.parse(text);
    return parsed && typeof parsed.url === "string" ? parsed.url : "";
  } catch {
    return "";
  }
}

function writeLastClientUrl(userDataDir, url) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, FILE), JSON.stringify({ url: String(url || "") }));
  } catch {
    /* a missing file only means the next start asks for sign-in once */
  }
}

module.exports = { shouldClearClientStorage, readLastClientUrl, writeLastClientUrl, sameServer, CLIENT_SESSION_FILE: FILE };
