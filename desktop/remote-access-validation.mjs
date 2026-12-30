// Community Edition: only the local gates remain (no remote access providers).

export function hostMayConfigure({ loopback, installRole, sessionLive, sessionRole, hostTrusted, sessionExpired }) {
  if (!loopback || !hostTrusted) {
    return { ok: false, reason: "not_trusted_window", error: "Remote setup is only available in the Server program on the main PC." };
  }
  if (installRole !== "server") {
    return { ok: false, reason: "client_role", error: "This installation is a Client. It cannot install or change remote access." };
  }
  if (sessionExpired) {
    return { ok: false, reason: "session_expired", error: "This sign-in has expired or was signed out. Sign in again." };
  }
  if (!sessionLive) {
    return { ok: false, reason: "session_missing", error: "Sign in as an administrator or SuperAdmin on the main PC first." };
  }
  if (sessionRole !== "ADMIN" && sessionRole !== "SUPERADMIN") {
    return { ok: false, reason: "insufficient_role", error: "An administrator or SuperAdmin on the main PC must do this. Viewing Network is not enough." };
  }
  return { ok: true, reason: "ok", error: "" };
}

export function booksSqlAllowed({ loopback, hostTrusted, sessionLive }) {
  if (sessionLive) return true;
  return Boolean(loopback && hostTrusted);
}

export function importBooksAllowed({ loopback, hostTrusted, sessionLive, sessionRole }) {
  if (loopback && hostTrusted) return true;
  return Boolean(sessionLive && (sessionRole === "ADMIN" || sessionRole === "SUPERADMIN"));
}
