import type { ReactNode } from "react";
import { Building2, Monitor, User } from "lucide-react";
import { Card } from "@/components/ui";
import { cn } from "@/lib/utils";

const SCOPES = {
  company: { icon: Building2, text: "Whole company", look: "bg-primary/10 text-primary" },
  pc: { icon: Monitor, text: "This PC only", look: "bg-sunken text-fg" },
  me: { icon: User, text: "Only me", look: "border border-border text-fg" },
} as const;
export type Scope = keyof typeof SCOPES;

/** Fix 928: who a setting is for. */
export function ScopeLabel({ scope }: { scope: Scope }) {
  const { icon: Icon, text, look } = SCOPES[scope];
  return <span data-scope={scope} className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold", look)}><Icon aria-hidden="true" className="h-3.5 w-3.5" />{text}</span>;
}

/** One card of settings: a title, the label who it is for, and its lines (SettingRow) below each other. */
export function ScopeCard({ id, title, scope, note, children, ...rest }: { id?: string; title: string; scope: Scope; note?: ReactNode; children: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <Card id={id} tabIndex={id ? -1 : undefined} {...rest}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{title}</h2><ScopeLabel scope={scope} /></div>
      {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
      <div className="mt-1 divide-y divide-border/60">{children}</div>
    </Card>
  );
}
