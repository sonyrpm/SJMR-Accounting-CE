import { useEffect, useState } from "react";
import { Button, Input } from "@/components/ui";
import { ImageUpload } from "@/components/image-upload";
import { getMySignature, removeMySignature, saveMySignature } from "@/lib/server/user-signature";
import { signatureNumber } from "@/lib/user-signature";

/** Fix 337: "My signature" — the signed-in user's own signature picture, size and position (the company values are the start). */
export function MySignatureDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof getMySignature>> | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [size, setSize] = useState("");
  const [ox, setOx] = useState("");
  const [oy, setOy] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const s = await getMySignature();
      setState(s);
      setPicture(s.data);
      setChanged(false);
      setSize(s.size == null ? "" : String(s.size));
      setOx(s.offsetX == null ? "" : String(s.offsetX));
      setOy(s.offsetY == null ? "" : String(s.offsetY));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not load your signature.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    setBusy(true);
    setMsg("");
    try {
      await saveMySignature({
        data: {
          ...(changed && picture ? { data: picture } : {}),
          size: signatureNumber(size),
          offsetX: signatureNumber(ox),
          offsetY: signatureNumber(oy),
        },
      });
      setMsg("Saved. Documents you create now carry this signature.");
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMsg("");
    try {
      await removeMySignature();
      setMsg("Removed. Your documents use the company signature again.");
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Could not remove.");
    } finally {
      setBusy(false);
    }
  }

  const d = state?.defaults;
  const previewPt = signatureNumber(size) ?? d?.size ?? 60;
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="presentation" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="my-signature-title" className="w-full max-w-lg rounded-xl border border-border bg-surface p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 id="my-signature-title" className="text-lg font-semibold">My signature</h2>
        <p className="mt-1 text-sm text-muted">Printed on the documents you create (invoices, quotations, receipts, vouchers). It is kept with the company books.</p>
        {state && !state.enabled ? <p className="mt-3 rounded-md bg-warn-bg p-3 text-sm text-warn">Personal signatures are switched off in Company Settings.</p> : null}
        {state?.enabled ? (
          <div className="mt-4 space-y-4">
            <ImageUpload
              label="Signature picture"
              preserveAlpha
              value={picture}
              onChange={(url) => {
                setPicture(url);
                setChanged(true);
              }}
            />
            <div className="grid grid-cols-3 gap-3 text-sm">
              <label className="space-y-1">
                <span className="text-muted">Size (pt)</span>
                <Input inputMode="numeric" value={size} placeholder={String(d?.size ?? "")} onChange={(e) => setSize(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Move right (pt)</span>
                <Input inputMode="numeric" value={ox} placeholder={String(d?.offsetX ?? 0)} onChange={(e) => setOx(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Move down (pt)</span>
                <Input inputMode="numeric" value={oy} placeholder={String(d?.offsetY ?? 0)} onChange={(e) => setOy(e.target.value)} />
              </label>
            </div>
            <p className="text-xs text-muted">Leave a box empty to use the company value shown in grey.</p>
            {picture ? (
              <div className="grid h-24 place-items-center overflow-hidden rounded-md border border-border bg-sunken">
                <img src={picture} alt="" style={{ height: `${Math.min(88, previewPt)}px` }} className="max-w-full object-contain" />
              </div>
            ) : null}
          </div>
        ) : null}
        {msg ? <p className="mt-3 text-sm" role="status">{msg}</p> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {state?.enabled && state.own ? (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>
              Remove my signature
            </Button>
          ) : null}
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
          {state?.enabled ? (
            <Button type="button" disabled={busy || (!picture && !state.own)} onClick={() => void save()}>
              Save
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
