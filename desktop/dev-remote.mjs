// Community Edition: the Developer never signs in remotely (there is no licence administrator to open a remote window).
/** @param {unknown} _root @param {unknown} [_now] @returns {{ip: string, until: number} | null} */
export function readDevRemote(_root, _now) {
  return null;
}

/** @param {unknown} _root @param {unknown} _ip @param {unknown} [_now] */
export function devRemoteAllows(_root, _ip, _now) {
  return false;
}

/** @param {unknown} ms */
export function devRemoteClock(ms) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime()) || !Number(ms)) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** @param {unknown} _root @param {unknown} _action @param {unknown} _ip @param {unknown} _why */
export function auditDevRemote(_root, _action, _ip, _why) {}
