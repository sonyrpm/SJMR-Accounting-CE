import { useMemo, useState } from "react";
import { Input } from "@/components/ui";
import { findReport, reportGroups } from "@/lib/report-catalog";

export function ReportHome({
  payroll,
  jobs = false,
  tax = "vat",
  selected,
  onOpen,
}: {
  payroll: boolean;
  jobs?: boolean;
  tax?: "vat" | "gst" | "gen" | "none";
  selected: string;
  onOpen: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return reportGroups({ payroll, jobs, tax })
      .map((group) => ({
        ...group,
        reports: group.reports.filter((report) => {
          if (!words.length) return true;
          const hay = `${group.title} ${report.title} ${report.description} ${report.keywords}`.toLowerCase();
          return words.every((word) => hay.includes(word));
        }),
      }))
      .filter((group) => group.reports.length);
  }, [payroll, jobs, tax, q]);
  return (
    <div className="space-y-4">
      <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search reports" aria-label="Search reports" />
      {!groups.length ? <p className="text-sm text-muted">No reports match that search.</p> : null}
      {groups.map((group) => (
        <section key={group.id} className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{group.title}</h2>
          <div className="grid gap-2 md:grid-cols-2">
            {group.reports.map((report) => (
              <button
                key={report.id}
                type="button"
                className={`rounded-xl border px-3 py-3 text-left ${selected === report.id ? "border-primary bg-primary/5" : "border-border bg-surface"}`}
                aria-current={selected === report.id ? "page" : undefined}
                onClick={() => onOpen(report.id)}
              >
                <span className="block font-medium">{report.title}</span>
                <span className="mt-1 block text-sm text-muted">{report.description}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function ReportCrumb({ id, payroll, jobs = false, tax = "vat", onHome }: { id: string; payroll: boolean; jobs?: boolean; tax?: "vat" | "gst" | "gen" | "none"; onHome: () => void }) {
  const found = findReport(id, { payroll, jobs, tax });
  if (!found) return null;
  return (
    <p className="text-sm text-muted">
      <button type="button" className="text-primary" onClick={onHome}>All reports</button>
      <span> → {found.group.title} → {found.report.title}</span>
    </p>
  );
}
