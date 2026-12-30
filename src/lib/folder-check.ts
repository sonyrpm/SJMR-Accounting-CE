import { lanAuthHeaders } from "@/lib/lan-sql";

/**
 * Fix 926: asks the main PC whether it can really save in this folder. Empty text = yes; otherwise the reason, in words for the user.
 * The main PC makes the folder when it is missing.
 */
export async function savingFolderProblem(kind: "backup" | "pdf", folder: unknown): Promise<string> {
  const text = String(folder ?? "").trim();
  if (!text) return "";
  const answer = await fetch("/__desktop/check-folder", { method: "POST", headers: await lanAuthHeaders(), body: JSON.stringify({ kind, folder: text }) }).catch(() => null);
  if (!answer) return "The main PC did not answer, so the folder could not be checked. Try again.";
  const body = (await answer.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  return body.ok === true ? "" : body.error || "The folder could not be checked. Nothing was changed.";
}
