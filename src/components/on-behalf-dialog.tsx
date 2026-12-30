import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Field, Select, Textarea } from "@/components/ui";
import { useConfirmDialog } from "@/components/confirm-dialog";

export type BehalfChoice = { userId: string; reason: string };

/** Asks the Developer for whom a change is made, after saying plainly what the change does. */
export function OnBehalfDialog({
  title,
  points,
  users,
  confirmLabel,
  danger,
  onCancel,
  onConfirm,
}: {
  title: string;
  points: string[];
  users: Array<{ userId: string; name: string; role: string }>;
  confirmLabel: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: (choice: BehalfChoice) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  useEffect(() => {
    if (!userId && users.length === 1) setUserId(users[0].userId);
  }, [users, userId]);
  const ready = Boolean(userId) && understood;
  useConfirmDialog(true, rootRef, {
    onConfirm: () => {
      if (ready) onConfirm({ userId, reason });
    },
    onCancel,
    confirmEnabled: ready,
  });
  return (
    <div ref={rootRef} className="fixed inset-0 z-[90] grid place-items-center overflow-y-auto bg-ink/50 p-4" data-sjmr-confirm="">
      <Card role="dialog" aria-modal="true" aria-labelledby="sjmr-behalf-title" className="w-full max-w-lg space-y-3">
        <h2 id="sjmr-behalf-title" className="font-semibold">{title}</h2>
        <Alert tone="warn">
          <ul className="list-disc space-y-1 pl-4">
            {points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
        <Field label="On behalf of which user?">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a user…</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reason (optional)">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1" />
          <span>I understand what this change does.</span>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-dialog-cancel="" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant={danger ? "danger" : "primary"} data-dialog-confirm="" disabled={!ready} onClick={() => onConfirm({ userId, reason })}>
            {confirmLabel}
          </Button>
        </div>
      </Card>
    </div>
  );
}
