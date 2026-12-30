import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Alert } from "@/components/ui";
import { resolveDocRef } from "@/lib/server/doc-ref";
import {
  docKindLabel,
  docRefHref,
  docRefPath,
  docWindowKey,
  isLinkableDocNo,
  missingDocMessage,
  resolveDocKind,
  type DocRefHref,
} from "@/lib/doc-ref";
import { onDocWindowClick, openAppPath, guardNewWindowClick } from "@/lib/doc-window";
import { useUiPrefs, wantsNewWindow } from "@/lib/ui-prefs";
import { cn } from "@/lib/utils";

const LINK_CLASS = "font-medium text-primary hover:underline cursor-pointer";

export function DocRefLink({
  kind,
  id,
  no,
  className,
}: {
  kind?: string | null;
  id?: string | null;
  no?: string | null;
  className?: string;
}) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const label = String(no || "").trim() || "—";
  if (!isLinkableDocNo(label)) return <span>{label}</span>;
  const kindResolved = resolveDocKind(kind, label);
  if (!kindResolved) return <span>{label}</span>;
  const href = docRefHref({ kind: kindResolved, id, no: label });
  const title = `Open ${docKindLabel(kindResolved)}`;

  if (href) {
    return (
      <span className="inline">
        <DocAnchor href={href} className={className} title={title} setMsg={setMsg}>
          {label}
        </DocAnchor>
        {msg ? <div className="text-[11px] text-danger">{msg}</div> : null}
      </span>
    );
  }

  return (
    <span className="inline">
      <button
        type="button"
        disabled={busy}
        title={title}
        data-doc-ref="lookup"
        className={cn(LINK_CLASS, "bg-transparent p-0 text-left", className)}
        onClick={() => {
          void (async () => {
            setBusy(true);
            setMsg("");
            try {
              const hit = await resolveDocRef({ data: { kind: kindResolved, id: id || undefined, no: label } });
              if (hit.missing || !hit.id) {
                setMsg(hit.message || missingDocMessage(kindResolved, label));
                return;
              }
              const next = docRefHref({ kind: hit.kind, id: hit.id, no: label });
              if (!next) {
                setMsg(missingDocMessage(kindResolved, label));
                return;
              }
              const blocked = await openResolved(next);
              if (blocked) setMsg(blocked);
            } catch (e) {
              setMsg(e instanceof Error ? e.message : missingDocMessage(kindResolved, label));
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        {label}
      </button>
      {msg ? <div className="text-[11px] text-danger">{msg}</div> : null}
    </span>
  );
}

async function openResolved(href: DocRefHref) {
  const path = docRefPath(href);
  return openAppPath(path, docWindowKey(href.kind, href.id), `Open ${docKindLabel(href.kind)}`);
}

function DocAnchor({
  href,
  className,
  title,
  setMsg,
  children,
}: {
  href: DocRefHref;
  className?: string;
  title: string;
  setMsg: (message: string) => void;
  children: ReactNode;
}) {
  const path = docRefPath(href);
  const key = docWindowKey(href.kind, href.id);
  const prefs = useUiPrefs();
  const fresh = wantsNewWindow(prefs);
  return (
    <a
      href={path}
      target={fresh ? key : undefined}
      title={title}
      data-doc-ref={href.kind}
      className={cn(LINK_CLASS, className)}
      onClick={(event) => {
        onDocWindowClick(event, path, key, title, setMsg);
      }}
    >
      {children}
    </a>
  );
}

/** Account, customer and supplier names on reports. Opens another window; this report stays. */
export function ReportDrill({
  path,
  windowKey,
  label,
  title,
  className,
}: {
  path: string;
  windowKey: string;
  label: string;
  title: string;
  className?: string;
}) {
  const [msg, setMsg] = useState("");
  const prefs = useUiPrefs();
  const fresh = wantsNewWindow(prefs);
  return (
    <span className="inline">
      <a
        href={path}
        target={fresh ? windowKey : undefined}
        title={title}
        data-doc-drill="1"
        className={cn(LINK_CLASS, className)}
        onClick={(event) => {
          onDocWindowClick(event, path, windowKey, title, setMsg);
        }}
      >
        {label}
      </a>
      {msg ? <div className="text-[11px] text-danger">{msg}</div> : null}
    </span>
  );
}

/** List and New buttons. New-window setting on opens a child; off keeps in-place navigation. */
export function TxnLink({
  to,
  params,
  href,
  windowKey,
  title,
  className,
  children,
}: {
  to: string;
  params?: Record<string, string>;
  href: string;
  windowKey: string;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to as never}
      params={params as never}
      title={title}
      className={className}
      onClick={(event) => guardNewWindowClick(event, href, windowKey, title)}
    >
      {children}
    </Link>
  );
}

export function DocMissingNotice({
  kind,
  no,
  message,
  backTo,
  backLabel,
}: {
  kind?: string | null;
  no?: string | null;
  message?: string;
  backTo: string;
  backLabel: string;
}) {
  const text = !message || /not found/i.test(message) ? missingDocMessage(kind, no) : message;
  return (
    <div className="space-y-3">
      <Alert tone="danger">{text}</Alert>
      <Link to={backTo as never} className="text-sm font-medium text-primary hover:underline">
        {backLabel}
      </Link>
    </div>
  );
}

export function docLoadFallback(
  query: { isError: boolean; error: unknown; data?: unknown },
  opts: { kind: string; backTo: string; backLabel: string; loading: string },
): ReactNode | null {
  if (query.isError) {
    const message = query.error instanceof Error ? query.error.message : "";
    return <DocMissingNotice kind={opts.kind} message={message} backTo={opts.backTo} backLabel={opts.backLabel} />;
  }
  if (!query.data) return <div className="text-muted">{opts.loading}</div>;
  return null;
}

export function pickDocLinkId(opts: {
  kind?: string | null;
  no?: string | null;
  id?: string | null;
  sourceId?: string | null;
  voucherId?: string | null;
}) {
  const kind = resolveDocKind(opts.kind, opts.no);
  if (kind === "Journal") return String(opts.voucherId || opts.id || "").trim();
  return String(opts.sourceId || opts.id || "").trim();
}
