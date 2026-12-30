// Fix 177: after the owner opened another company, give this window back the sign-in it remembered for the company that is now
// open - but only if the main PC still holds it and answers that it is alive. Any doubt means the normal login form.
import { persistLocalUser } from "@/lib/local-session";
import { restoreNetSession } from "@/lib/local-auth";
import { forgetRemembered, readRemembered } from "@/lib/remember-signin";

export const COMPANY_CHANGED_TEXT = "The company was changed. Sign in again.";

export type HeartbeatAnswer = { ok?: boolean; signedOut?: boolean; companyChanged?: boolean };
export type RestoreDeps = {
  companyId: () => Promise<string>;
  heartbeat: (sessionId: string) => Promise<HeartbeatAnswer & { httpOk?: boolean }>;
};

const realDeps: RestoreDeps = {
  companyId: async () => {
    const { booksStatus } = await import("@/lib/lan-sql");
    const status = await booksStatus();
    return String(status?.companyId || "");
  },
  heartbeat: async (sessionId) => {
    const res = await fetch("/__desktop/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
    const body = (await res.json().catch(() => ({}))) as HeartbeatAnswer;
    return { ...body, httpOk: res.ok };
  },
};

/** Why the last attempt did not sign in (shown on the login page, so a failure explains itself). */
let note = "";
export function restoreNote() {
  return note;
}

export async function restoreRememberedSignIn(deps: RestoreDeps = realDeps): Promise<boolean> {
  note = "";
  try {
    const id = await deps.companyId();
    if (!id) {
      note = "Remembered sign-in: the open company could not be read.";
      return false;
    }
    const entry = readRemembered(id);
    if (!entry) {
      note = "Remembered sign-in: this window had no saved sign-in for this company (first visit, time over, or it was already used).";
      return false;
    }
    const body = await deps.heartbeat(entry.net);
    // the entry is used once: whatever the answer, the next switch saves a fresh one
    forgetRemembered(id);
    if (body.httpOk === false || body.ok !== true || body.signedOut) {
      note = "Remembered sign-in: the main PC no longer holds it (password or role changed, user disabled, time over, or the program was restarted).";
      return false;
    }
    if (body.companyChanged) {
      note = "Remembered sign-in: the main PC listed it as ended by the company switch.";
      return false;
    }
    if (!restoreNetSession(entry.net)) {
      note = "Remembered sign-in: this window could not take the saved sign-in back.";
      return false;
    }
    persistLocalUser(entry.user);
    return true;
  } catch {
    note = "Remembered sign-in: the main PC did not answer.";
    return false;
  }
}
