import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui";
import { STRAIGHT, canShareFile, closeReadyFile, getReadyFile, installIphone, shareFile, subscribeReadyFile } from "@/lib/iphone";

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Fix 885: a file SJMR made, on an iPhone or iPad. The iPhone's own Share needs a fresh tap, so the file waits here for it. */
export function IphoneFileSheet() {
  const ready = useSyncExternalStore(subscribeReadyFile, getReadyFile, () => null);
  const [note, setNote] = useState(""), [link, setLink] = useState(""), first = useRef<HTMLDivElement>(null);
  useEffect(() => installIphone(), []);
  const file = ready?.file || null, share = file ? canShareFile(file) : false;
  useEffect(() => { setNote(""); first.current?.focus(); }, [ready?.id]);
  useEffect(() => {
    if (!file || share) { setLink(""); return; }
    const url = URL.createObjectURL(file); setLink(url);
    return () => URL.revokeObjectURL(url);
  }, [file, share]);
  if (!ready) return null;
  const tap = async () => {
    if (!file) return;
    const end = await shareFile(file);
    if (end === "done") closeReadyFile(); else if (end === "again") setNote("Tap the button once more.");
  };
  const title = ready.error ? "File not ready" : !file ? "Getting the file" : ready.print ? "Ready to print" : "File ready";
  return (
    <div className="no-print fixed inset-0 z-[95] flex items-end justify-center bg-ink/40 sm:items-center" data-iphone-file="">
      <div ref={first} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="iphone-file-title" className="w-full max-w-md space-y-4 rounded-t-2xl border border-border bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-fg shadow-xl outline-none sm:rounded-2xl">
        <div className="space-y-1">
          <h2 id="iphone-file-title" className="text-base font-semibold">{title}</h2>
          <p className="break-words text-sm text-muted">{ready.name}{file ? ` · ${size(file.size)}` : ""}</p>
        </div>
        {ready.error ? <p role="alert" className="text-sm text-danger">{ready.error}</p> : !file ? (
          <p role="status" className="text-sm tabular-nums">{ready.total ? `${Math.round((ready.got / ready.total) * 100)} % · ` : ""}{size(ready.got)}{ready.total ? ` of ${size(ready.total)}` : ""}</p>
        ) : share ? <p className="text-sm">{ready.print ? "Tap Share, then choose Print." : "Tap Share, then choose Save to Files, WhatsApp, Mail or Print."}</p>
          : <p className="text-sm">On this address the iPhone cannot share a file. It is saved in Downloads; open it in the Files app.</p>}
        {note ? <p role="status" className="text-sm">{note}</p> : null}
        <div className="flex gap-3 [&>*]:min-h-11 [&>*]:flex-1">
          <Button type="button" variant="secondary" onClick={closeReadyFile}>{file || ready.error ? "Close" : "Cancel"}</Button>
          {file && share ? <Button type="button" onClick={() => void tap()}>Share</Button> : null}
          {file && !share && link ? <a href={link} download={ready.name} {...{ [STRAIGHT]: "" }} className="inline-flex items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-fg">Save</a> : null}
        </div>
      </div>
    </div>
  );
}
