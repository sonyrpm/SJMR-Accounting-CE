import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Keyboard, RotateCcw, X } from "lucide-react";
import { Alert, Button, Card } from "@/components/ui";
import { peekLocalUserId } from "@/lib/local-session";
import { getKeyboardShortcuts, resetKeyboardShortcuts, saveKeyboardShortcuts } from "@/lib/server/shortcuts";
import {
  BROWSER_RESERVED,
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  actionLabel,
  comboFromEvent,
  findConflict,
  formatCombo,
  mergeShortcuts,
  type ShortcutActionKey,
  type ShortcutMap,
  writeLocalShortcuts,
} from "@/lib/shortcuts";
import { confirmChoice } from "@/components/confirm-dialog";
import { confirmDialogOpen } from "@/lib/dialog-keys";
import { useApp } from "@/lib/use-app";

export const Route = createFileRoute("/_authed/shortcuts")({ component: Page });

function Page() {
  const { staff } = useApp();
  const uid = peekLocalUserId() || staff?.id || "anon";
  const [map, setMap] = useState<ShortcutMap>(() => ({ ...DEFAULT_SHORTCUTS }));
  const [listen, setListen] = useState<ShortcutActionKey | null>(null);
  const [msg, setMsg] = useState("");
  const [warn, setWarn] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void getKeyboardShortcuts()
      .then((rows) => {
        setMap(rows);
        writeLocalShortcuts(uid, rows);
      })
      .catch(() => undefined);
  }, [uid]);

  useEffect(() => {
    if (!listen) {
      document.body.classList.remove("sjmr-shortcut-listen");
      return;
    }
    document.body.classList.add("sjmr-shortcut-listen");
    const onKey = (e: KeyboardEvent) => {
      if (confirmDialogOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setListen(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        e.stopPropagation();
        apply(listen, "");
        setListen(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      e.preventDefault();
      e.stopPropagation();
      const clash = findConflict(map, listen, combo);
      if (clash) {
        e.preventDefault();
        e.stopPropagation();
        const action = listen;
        const chosen = combo;
        void confirmChoice(
          `This shortcut is already assigned to ${actionLabel(clash)}. Assign anyway and remove it from the other action?`,
          { title: "Shortcut already used", confirmLabel: "Assign", cancelLabel: "Cancel" },
        ).then((ok) => {
          if (!ok) return;
          const next = { ...map, [clash]: "", [action]: chosen };
          persist(next);
          setListen(null);
          setWarn("");
          setMsg(`Moved ${formatCombo(chosen)} to ${actionLabel(action)}.`);
        });
        return;
      }
      const allowedReserved =
        (listen === "printDocument" && combo === "ctrl+p") || (listen === "deleteDocument" && combo === "ctrl+d");
      if (BROWSER_RESERVED.has(combo) && !allowedReserved) {
        e.preventDefault();
        e.stopPropagation();
        const action = listen;
        const chosen = combo;
        void confirmChoice(
          `${formatCombo(chosen)} is reserved by the browser or Windows and may not fire reliably. Assign it anyway?`,
          { title: "Reserved shortcut", confirmLabel: "Assign", cancelLabel: "Cancel" },
        ).then((ok) => {
          if (!ok) return;
          apply(action, chosen);
          setListen(null);
        });
        return;
      }
      apply(listen, combo);
      setListen(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("sjmr-shortcut-listen");
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- listens again only when the key map or user changes
  }, [listen, map, uid]);

  const persist = (next: ShortcutMap) => {
    const merged = mergeShortcuts(next);
    setMap(merged);
    writeLocalShortcuts(uid, merged);
    setSaving(true);
    void saveKeyboardShortcuts({ data: { map: merged } })
      .then((saved) => {
        setMap(saved);
        writeLocalShortcuts(uid, saved);
      })
      .catch(() => setWarn("Saved on this PC. Could not sync to the company books."))
      .finally(() => setSaving(false));
  };

  const apply = (action: ShortcutActionKey, combo: string) => {
    persist({ ...map, [action]: combo });
    setMsg(combo ? `${actionLabel(action)} → ${formatCombo(combo)}` : `${actionLabel(action)} cleared`);
    setWarn("");
  };

  const resetAll = () => {
    void confirmChoice("Reset every shortcut for your login to the Tally-style defaults?", {
      title: "Reset shortcuts",
      confirmLabel: "Reset",
      cancelLabel: "Cancel",
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      const next = { ...DEFAULT_SHORTCUTS };
      setMap(next);
      writeLocalShortcuts(uid, next);
      setSaving(true);
      void resetKeyboardShortcuts()
        .then((saved) => {
          setMap(saved);
          writeLocalShortcuts(uid, saved);
          setMsg("Defaults restored.");
        })
        .catch(() => persist(next))
        .finally(() => setSaving(false));
    });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Keyboard shortcuts</h1>
          <p className="text-sm text-muted">
            These keys are yours alone — other staff keep their own. Print and Delete work only while a saved document
            that already has that button is open. On a list or settings page, Ctrl+P and Ctrl+D stay with the browser.
            If you already use those keys, the new actions stay blank until you choose another key.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={resetAll} disabled={saving}>
          <RotateCcw className="h-4 w-4" /> Reset to default
        </Button>
      </div>
      {msg ? <Alert tone="success">{msg}{saving ? " Saving…" : ""}</Alert> : null}
      {warn ? <Alert tone="danger">{warn}</Alert> : null}
      <Card className="overflow-hidden p-0">
        <ResizableListTable listId="shortcuts" className="w-full text-sm">
          <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Shortcut</th>
            </tr>
          </thead>
          <tbody>
            {SHORTCUT_ACTIONS.map((row) => {
              const combo = map[row.key];
              const active = listen === row.key;
              return (
                <tr key={row.key} className="border-t border-border">
                  <td className="px-4 py-3 font-medium">{row.label}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className={`min-h-11 min-w-[11rem] rounded-md border px-3 text-left font-mono text-sm ${
                          active ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface"
                        }`}
                        onClick={() => setListen(row.key)}
                      >
                        {active ? "Press a key…" : combo ? formatCombo(combo) : "Click to set shortcut"}
                      </button>
                      {combo ? (
                        <button
                          type="button"
                          className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-sunken hover:text-danger"
                          title="Clear"
                          onClick={() => apply(row.key, "")}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ResizableListTable>
      </Card>
      <p className="flex items-start gap-2 text-xs text-muted">
        <Keyboard className="mt-0.5 h-4 w-4 shrink-0" />
        Click a box, then press the combination (Ctrl, Alt, Shift, function keys). Backspace or Delete clears it. Esc
        cancels. Defaults: F8 invoice, F9 purchase, F6 receipt, F5 payment, Ctrl+A save.
      </p>
    </div>
  );
}
