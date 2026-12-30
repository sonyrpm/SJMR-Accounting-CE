// Fix 177: remember sign-ins while the owner switches between companies.
//
// Opening another company closes the books of the first one and clears every network sign-in. With this switch On, the sign-ins
// of the company that is left are parked here, IN MEMORY ONLY (never written to a file, lost when the program stops), labelled
// with that company's id. When the owner comes back within the chosen hours, a parked sign-in is given back only if the same
// user still exists in that company's books, is still active, has the same role and the same password. Anything else is dropped,
// so a changed password, a disabled user or a changed role always means a new login. A sign-in is never accepted by a company
// other than the one that issued it: each company only ever gets its own parked sessions back.
import crypto from "node:crypto";

export const REMEMBER_MAX_HOURS = 12;

export function normalizeRemember(source) {
  const raw = source && typeof source === "object" ? source : {};
  const hours = Number(raw.hours);
  return {
    enabled: raw.enabled === true,
    hours: Number.isInteger(hours) && hours >= 1 && hours <= REMEMBER_MAX_HOURS ? hours : REMEMBER_MAX_HOURS,
  };
}

export function rememberUpdate(body, current) {
  const base = normalizeRemember(current);
  const hasEnabled = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "rememberSignInEnabled");
  const hasHours = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "rememberSignInHours");
  if (!hasEnabled && !hasHours) return { ok: true, changed: false, rememberSignIn: base };
  const next = { ...base };
  if (hasEnabled) {
    if (typeof body.rememberSignInEnabled !== "boolean") return { ok: false, error: "Remember sign-in must be on or off." };
    next.enabled = body.rememberSignInEnabled;
  }
  if (hasHours) {
    const hours = body.rememberSignInHours;
    if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > REMEMBER_MAX_HOURS) {
      return { ok: false, error: `Remember sign-in hours must be a whole number from 1 to ${REMEMBER_MAX_HOURS}.` };
    }
    next.hours = hours;
  }
  return { ok: true, changed: true, rememberSignIn: next };
}

function truthy(value) {
  return value === true || value === "t" || value === "true" || value === 1;
}

/** One value for "this is still the same person with the same rights and the same password". Kept in memory only. */
export function staffFingerprint(row) {
  const text = [String(row?.user_id || ""), String(row?.role || "").toUpperCase(), String(row?.password_hash || "")].join("|");
  return crypto.createHash("sha256").update(text).digest("hex");
}

function staffByUser(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = String(row?.user_id || "");
    if (id) map.set(id, row);
  }
  return map;
}

export function createParkStore() {
  /** companyId -> { at, items: { sessionId: { row, fp } } } */
  const parked = new Map();
  const expires = (item, at, limit, idleMs) => Math.min(at + limit,
    Number.isFinite(idleMs) ? (Date.parse(item.row.lastSeen || item.row.loginAt || "") || 0) + idleMs : Infinity);

  return {
    /** Park the live sessions of the company that is being left. `isLive(row)` decides which sessions still count. */
    park(companyId, sessions, staffRows, now, isLive) {
      const id = String(companyId || "");
      if (!id) return 0;
      const staff = staffByUser(staffRows);
      const items = {};
      for (const [sessionId, row] of Object.entries(sessions && typeof sessions === "object" ? sessions : {})) {
        if (!row || row.logoutAt) continue;
        if (typeof isLive === "function" && !isLive(row)) continue;
        const user = staff.get(String(row.userId || ""));
        if (!user || !truthy(user.is_active)) continue;
        // a session that still carries an old role is never parked: a changed role always means a new login
        if (String(user.role || "").toUpperCase() !== String(row.role || "").toUpperCase()) continue;
        items[sessionId] = { row: { ...row }, fp: staffFingerprint(user) };
      }
      if (!Object.keys(items).length) {
        parked.delete(id);
        return 0;
      }
      parked.set(id, { at: now, items });
      return Object.keys(items).length;
    },

    /** Take (and forget) the parked sessions of a company that is being opened again. */
    take(companyId, staffRows, hours, now, idleMs = Infinity) {
      const id = String(companyId || "");
      const entry = parked.get(id);
      parked.delete(id);
      if (!entry) return {};
      const limit = Number(hours) * 3600000;
      if (!Number.isFinite(limit) || limit <= 0 || now - entry.at > limit) return {};
      const staff = staffByUser(staffRows);
      const back = {};
      for (const [sessionId, item] of Object.entries(entry.items)) {
        if (!(expires(item, entry.at, limit, idleMs) > now)) continue;
        const user = staff.get(String(item.row.userId || ""));
        if (!user || !truthy(user.is_active)) continue;
        if (staffFingerprint(user) !== item.fp) continue;
        back[sessionId] = { ...item.row };
      }
      return back;
    },

    /** companyId -> { until, users } for the companies whose parked sign-ins are still inside the hours. No session id is given out. */
    summary(hours, now, idleMs = Infinity) {
      const limit = Number(hours) * 3600000;
      const out = {};
      for (const [id, entry] of parked) {
        if (!Number.isFinite(limit) || now - entry.at > limit) {
          parked.delete(id);
          continue;
        }
        const live = Object.values(entry.items).filter((item) => expires(item, entry.at, limit, idleMs) > now);
        if (!live.length) { parked.delete(id); continue; }
        const users = [...new Set(live.map((item) => String(item.row.name || item.row.username || "")).filter(Boolean))];
        out[id] = { until: new Date(Math.min(...live.map((item) => expires(item, entry.at, limit, idleMs)))).toISOString(), users };
      }
      return out;
    },

    forget(companyId) {
      parked.delete(String(companyId || ""));
    },

    clear() {
      parked.clear();
    },

    size() {
      return parked.size;
    },
  };
}
