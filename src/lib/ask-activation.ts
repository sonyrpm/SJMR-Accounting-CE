/** Fix 308: "Ask for activation" rules (pure, so the screen and the tests share them). */
export const ASK_POLL_MS = 5000;

/** What is wrong with the form, or "" when the request may be sent. Name and e-mail are required (the e-mail is only a way for your provider to reach you). */
export function askProblem(input: { name?: string; email?: string; company?: string; phone?: string }): string {
  const name = String(input.name || "").trim();
  if (name.length < 2) return "Type your name.";
  if (name.length > 80) return "The name is too long.";
  const email = String(input.email || "").trim();
  if (!email) return "Type your e-mail address.";
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return "Write the e-mail address like name@example.com.";
  if (String(input.company || "").trim().length > 120) return "The company name is too long.";
  const phone = String(input.phone || "").trim();
  if (phone && !/^[0-9+()\-\s]{5,40}$/.test(phone)) return "Write the phone number with digits only.";
  return "";
}

/** The line shown while the PC waits. */
export function waitingLine(status: string): string {
  if (status === "approved") return "Approved. Activating this PC...";
  if (status === "rejected") return "";
  return "Request sent. Waiting for your provider to approve it. This PC activates by itself, you can leave this window open.";
}
