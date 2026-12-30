import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Segmented } from "@/components/setting-row";
import { ANDROID_APP, type PhoneKind, closeHint, hintClosed, phoneInBrowser } from "@/lib/iphone";
import { cn } from "@/lib/utils";

/** Fix 885: SJMR opened in the browser of a phone: the app for Android, the Home Screen icon for iPhone. Shown until it is closed, never in the app or from the icon. */
export function PhoneBrowserHint({ className }: { className?: string }) {
  const [kind, setKind] = useState<PhoneKind | "">("");
  useEffect(() => setKind(hintClosed() ? "" : phoneInBrowser()), []);
  if (!kind) return null;
  return (
    <aside aria-label="SJMR on this phone" className={cn("no-print space-y-3 rounded-xl border border-border bg-surface p-4 text-sm text-fg", className)}>
      <div className="flex items-center justify-between gap-3">
        <p className="font-medium">SJMR on this phone</p>
        <button type="button" aria-label="Close" className="-m-3 grid h-11 w-11 shrink-0 place-items-center text-muted" onClick={() => { closeHint(); setKind(""); }}><X aria-hidden="true" className="h-4 w-4" /></button>
      </div>
      <div className="[&>div]:flex [&_button]:min-h-11 [&_button]:flex-1">
        <Segmented name="Phone" value={kind} options={[{ value: "android", label: "Android" }, { value: "iphone", label: "iPhone" }]} onChange={setKind} />
      </div>
      {kind === "android" ? (
        <div className="space-y-3">
          <p className="text-muted">Install the SJMR app. Then open Connection settings in the app and enter this address.</p>
          <a href={ANDROID_APP} className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 font-medium text-primary-fg">Download the Android app</a>
        </div>
      ) : (
        <ol className="list-decimal space-y-1 pl-5 text-muted">
          <li>In Safari tap Share.</li>
          <li>Tap Add to Home Screen, then Add.</li>
          <li>Open SJMR from its new icon. The first time it asks you to sign in again.</li>
        </ol>
      )}
    </aside>
  );
}
