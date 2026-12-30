import { useState } from "react";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { setHiSecPin } from "@/lib/server/hi-sec";

export function HiSecPinCard() {
  const [forgot, setForgot] = useState(false);
  const [proof, setProof] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  function clear() {
    setProof(""); setPin(""); setConfirm(""); setError(""); setDone(false);
  }
  async function save() {
    if (busy) return;
    setDone(false);
    if (pin !== confirm) return setError("The Hi-Sec PINs do not match.");
    setBusy(true);
    try {
      await setHiSecPin({ data: forgot ? { pin, password: proof } : { pin, current: proof } });
      clear(); setForgot(false); setDone(true);
      window.dispatchEvent(new Event("sjmr:hisec-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the PIN.");
    } finally { setBusy(false); }
  }
  return <Card>
    <form className="max-w-lg space-y-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h3 className="font-semibold">{forgot ? "Replace forgotten Hi-Sec PIN" : "Change Hi-Sec PIN"}</h3>
      <p className="text-sm text-muted">This PIN protects sensitive actions such as deleting records. Changes apply to everyone in this company.</p>
      <Field label={forgot ? "Your administrator sign-in password" : "Current Hi-Sec PIN"}>
        <Input required type="password" autoComplete="off" inputMode={forgot ? "text" : "numeric"} value={proof} onChange={e => setProof(e.target.value)} />
      </Field>
      <button type="button" disabled={busy} className="text-sm text-primary underline" onClick={() => { clear(); setForgot(!forgot); }}>{forgot ? "Use current PIN" : "Forgot Hi-Sec PIN?"}</button>
      <Field label="New Hi-Sec PIN (4 to 10 digits)"><Input type="password" required autoComplete="new-password" inputMode="numeric" maxLength={10} value={pin} onChange={e => setPin(e.target.value)} /></Field>
      <Field label="Confirm new PIN"><Input type="password" required autoComplete="new-password" inputMode="numeric" maxLength={10} value={confirm} onChange={e => setConfirm(e.target.value)} /></Field>
      {error && <Alert tone="danger">{error}</Alert>}
      {done && <p role="status">Hi-Sec PIN updated.</p>}
      <Button type="submit" disabled={busy}>{busy ? "Saving…" : forgot ? "Replace PIN" : "Change PIN"}</Button>
    </form>
  </Card>;
}
