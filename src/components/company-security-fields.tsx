import { useState } from "react";
import { Field, Input } from "@/components/ui";

export function useCompanySecurity() {
  const [adminPassword, password] = useState("");
  const [hiSecPin, pin] = useState("");
  const [repeat, confirm] = useState("");
  const problem = adminPassword.trim().length < 8 ? "Choose an administrator password of at least 8 characters."
    : !/^[0-9]{4,10}$/.test(hiSecPin) || hiSecPin === "0000" ? "Choose a Hi-Sec PIN of 4 to 10 digits other than 0000."
    : hiSecPin !== repeat ? "The Hi-Sec PINs do not match." : "";
  return {
    problem, credentials: { adminPassword, hiSecPin },
    reset() { password(""); pin(""); confirm(""); },
    fields: <fieldset className="space-y-3">
      <legend className="font-semibold">Company security</legend>
      <Field label="Administrator password"><Input type="password" autoComplete="new-password" maxLength={128} value={adminPassword} onChange={e => password(e.target.value)} /></Field>
      <p className="text-xs text-muted">Sign in as admin. Use at least 8 characters. This password also lets you replace a forgotten Hi-Sec PIN.</p>
      <Field label="Create Hi-Sec PIN"><Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={10} value={hiSecPin} onChange={e => pin(e.target.value)} /></Field>
      <Field label="Confirm Hi-Sec PIN"><Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={10} value={repeat} onChange={e => confirm(e.target.value)} /></Field>
      <p className="text-xs text-muted">Choose 4 to 10 digits to protect sensitive actions such as deleting records.</p>
    </fieldset>,
  };
}
