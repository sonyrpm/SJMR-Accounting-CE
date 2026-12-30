export type JvPrefillLine = {
  code: string;
  debit: number;
  credit: number;
  narration?: string;
  partyType?: string;
  partyId?: string;
  partyName?: string;
  chequeNo?: string;
  chequeDate?: string;
};

export type JvPrefill = {
  date: string;
  refNo?: string;
  narration?: string;
  lines: JvPrefillLine[];
  pdc?: {
    kind: "receivable" | "payable";
    id: string;
    status: "PENDING" | "CLEARED" | "BOUNCED" | "CANCELLED";
  };
};

const KEY = "sjmr-jv-prefill";
/** Fix 789: a window opened from another window (Expense Entry opens Journals in its own window) does not share sessionStorage, so a short-lived copy also goes to localStorage. */
const SHARED_KEY = "sjmr-jv-prefill-shared";
const SHARED_MAX_MS = 2 * 60 * 1000;

export function stashJvPrefill(doc: JvPrefill) {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(KEY, JSON.stringify(doc));
  try { localStorage.setItem(SHARED_KEY, JSON.stringify({ at: Date.now(), doc })); } catch { /* browser storage may be blocked: the same-window copy still works */ }
}

export function takeJvPrefill(): JvPrefill | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    let raw = sessionStorage.getItem(KEY);
    let parsed: JvPrefill | null = null;
    if (raw) { sessionStorage.removeItem(KEY); parsed = JSON.parse(raw) as JvPrefill; }
    try {
      const shared = localStorage.getItem(SHARED_KEY);
      if (shared) {
        localStorage.removeItem(SHARED_KEY);
        if (!parsed) { const s = JSON.parse(shared) as { at?: number; doc?: JvPrefill }; if (s && typeof s.at === "number" && Date.now() - s.at <= SHARED_MAX_MS && s.doc) parsed = s.doc; }
      }
    } catch { /* browser storage may be blocked */ }
    raw = null;
    if (!parsed || !Array.isArray(parsed.lines)) return null;
    return parsed;
  } catch {
    return null;
  }
}
