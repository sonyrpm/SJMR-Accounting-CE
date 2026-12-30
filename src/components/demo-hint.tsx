import { useEffect, useState } from "react";
import { BRAND_CHANGE_HINT } from "@/lib/company-brand";
import { clearDemoHint, DEMO_PIN, readDemoHint, type DemoCompany } from "@/lib/demo-companies";

/** Fix 179: right after a demo company was created, the sign-in page shows who can sign in. Gone after a sign-in or Close. */
export function DemoHint() {
  const [demo, setDemo] = useState<DemoCompany | null>(null);
  useEffect(() => {
    setDemo(readDemoHint());
  }, []);
  if (!demo) return null;
  return (
    <aside
      role="status"
      data-demo-hint
      className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-md rounded-xl border border-border bg-surface p-4 text-sm shadow-lg"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="font-semibold">{demo.title} is ready</div>
        <button type="button" className="text-xs text-muted underline" onClick={() => { clearDemoHint(); setDemo(null); }}>Close</button>
      </div>
      <p className="mt-1 text-xs text-muted">Sign in with one of these users (username / password):</p>
      <ul className="mt-2 space-y-0.5 text-xs">
        {demo.users.map((u) => (
          <li key={u.username}><code>{u.username}</code> / <code>{u.password}</code> <span className="text-muted">· {u.role}: {u.about}</span></li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted">Hi-Sec PIN (asked before deletes): <code>{DEMO_PIN}</code></p>
      <p className="mt-1 text-xs text-muted">Logo, stamp and signature are placeholders. Change them in {BRAND_CHANGE_HINT}.</p>
    </aside>
  );
}
