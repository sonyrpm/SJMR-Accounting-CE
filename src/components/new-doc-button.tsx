import { FilePlus } from "lucide-react";
import { Button } from "@/components/ui";
import { openInside } from "@/lib/app-links";
import { guardNewWindowClick } from "@/lib/doc-window";
import { askDiscard, bypassNextNavigationGuard, skipNextUnloadPrompt } from "@/lib/unsaved";

/**
 * Start a fresh document of this screen (Fix 661). It asks before unsaved work is lost, then opens the blank
 * form. A full load of the address is used because the router does nothing when the form is already the
 * blank one, which is why the old "New" menu item seemed dead.
 */
export async function startNewDocument(to: string, key: string) {
  if (!(await askDiscard("leave"))) return;
  bypassNextNavigationGuard();
  skipNextUnloadPrompt();
  let handled = false;
  guardNewWindowClick(
    { preventDefault: () => { handled = true; }, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0 },
    to,
    key,
    "New",
  );
  if (!handled && !openInside(to)) window.location.assign(to);
}

export function NewDocButton({ to, label = "New", disabled }: { to: string; label?: string; disabled?: boolean }) {
  return (
    <Button
      type="button"
      variant="secondary"
      data-new-doc=""
      disabled={disabled}
      aria-label={label === "New" ? "New document" : label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void startNewDocument(to, `sjmr_new_${to.replace(/[^A-Za-z0-9]+/g, "_")}`)}
    >
      <FilePlus className="h-4 w-4" /> {label}
    </Button>
  );
}
