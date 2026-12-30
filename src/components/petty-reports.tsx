import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Field, FormDialog, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { useApp } from "@/lib/use-app";
import { activeCurrency } from "@/lib/amount-format";
import { money } from "@/lib/money";
import {
  monthEnd,
  monthLabel,
  validMonth,
  type PettyOptions,
  type PettyDateRange,
} from "@/lib/petty-cash";
import { isIsoDate } from "@/lib/fixed-asset-math";
import { getPettySheet, pettyLookup, pettyReview } from "@/lib/server/petty-cash";
import { htmlEscape, printHtml, reportFrame } from "@/lib/report-export";
import { lightPettyReport } from "@/lib/list-packs";

export type SelectedSheet = Awaited<ReturnType<typeof getPettySheet>>;
type Mode = "Statement" | "All holders" | "Reconciliation" | "Comparison";
type Line = [string, ...number[]];
type Grid = { headings: string[]; rows: Line[]; total: Line; note: string };
type Props = {
  people: { id: string; name: string; active: boolean }[];
  accounts: { code: string; name: string }[];
  personId: string;
  month: string;
  today: string;
  features: PettyOptions;
  num: (value: number) => string;
  date: (value: string) => string;
  close: () => void;
  fail: (message: string) => void;
  compact: boolean;
  setCompact: (v: boolean) => void;
  preview: (sheet: SelectedSheet, range?: PettyDateRange) => Promise<void>;
};

function total(rows: Line[], count: number): Line {
  return [
    "Total",
    ...Array.from({ length: count }, (_, i) =>
      money(rows.reduce((s, r) => s + Number(r[i + 1]), 0)),
    ),
  ];
}

export function PettyReports({
  people,
  accounts,
  personId,
  month,
  today,
  features,
  num,
  date,
  close,
  fail,
  preview,
  compact,
  setCompact,
}: Props) {
  const { settings } = useApp();
  const [mode, setMode] = useState<Mode>("Statement");
  const [holder, setHolder] = useState(personId);
  const [period, setPeriod] = useState(month);
  const [from, setFrom] = useState(month + "-01");
  const [to, setTo] = useState(monthEnd(month));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const monthly = mode === "Comparison" || mode === "Reconciliation";
  const individual = mode === "Statement" || mode === "Comparison";
  const selected = people.find((p) => p.id === holder);
  const valid =
    (monthly ? validMonth(period) : isIsoDate(from) && isIsoDate(to) && from <= to) &&
    (!individual || !!selected);
  const currency = activeCurrency();
  const label = monthly && valid ? monthLabel(period) : date(from) + " – " + date(to);
  const title =
    "Petty cash · " + mode + (individual ? " · " + (selected?.name || "") : "") + " · " + label;
  const query = useQuery({
    queryKey: [
      "petty-review",
      "reports",
      mode,
      individual ? holder : "",
      monthly ? period : from,
      monthly ? "" : to,
      personId,
      today,
    ],
    enabled: valid && mode !== "Statement",
    retry: false,
    queryFn: async (): Promise<Grid> => {
      if (mode === "Reconciliation") {
        const { check } = await pettyReview({ data: { personId, month: period, today } });
        if (!check) throw new Error("Choose the petty cash ledger in Settings before reconciling.");
        return {
          headings: ["All holders", "Amount"],
          rows: [
            ["Ledger balance", check.ledger],
            ["Less sheet balances", -check.sheets],
            ["Add unposted openings", check.opening],
            ["Less unposted expenses", -check.unposted],
          ],
          total: ["Unexplained difference", check.difference],
          note:
            check.difference === 0
              ? "Ledger and sheets reconcile at month end."
              : "Check manually linked bills, direct ledger entries and payment dates.",
        };
      }
      if (mode === "Comparison") {
        const { comparison } = await pettyLookup({
          data: { mode: "summary", month: period, personId: holder },
        });
        const names = new Map(accounts.map((a) => [a.code, a.name]));
        const rows: Line[] = comparison.map((r) => [
          names.get(r.code) || r.code,
          r.previous,
          r.current,
          money(r.current - r.previous),
        ]);
        const [y, m] = period.split("-").map(Number);
        const previous = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
        return {
          headings: ["Account", monthLabel(previous), monthLabel(period), "Change"],
          rows,
          total: total(rows, 3),
          note: "Change is the selected month less the previous month. Cash returns are excluded.",
        };
      }
      const { summary } = await pettyLookup({
        data: { mode: "range", month: from.slice(0, 7), personId: "", range: { from, to } },
      });
      const rows: Line[] = summary.map((r) => [
        r.name,
        r.opening,
        r.received,
        r.spent,
        r.returned,
        r.balance,
      ]);
      return {
        headings: ["Cash holder", "Opening", "Received", "Spent", "Returned", "Closing"],
        rows,
        total: total(rows, 5),
        note: "Internal transfers appear on both sheets and cancel in the combined balance.",
      };
    },
  });
  const grid =
    valid && !query.isFetching && !query.error && mode !== "Statement" ? query.data : undefined;
  async function open() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "Statement") {
        const month = from.slice(0, 7);
        const range = from === month + "-01" && to === monthEnd(month) ? undefined : { from, to };
        const sheet = await getPettySheet({ data: { personId: holder, month, range } });
        await preview(sheet, range);
      } else if (grid) {
        const line = (r: Line) =>
          "<tr>" +
          r
            .map((v, i) =>
              i
                ? '<td class="num">' + htmlEscape(num(Number(v))) + "</td>"
                : "<td>" + htmlEscape(String(v)) + "</td>",
            )
            .join("") +
          "</tr>";
        const body =
          '<p class="note">' +
          htmlEscape(grid.note) +
          "</p><table><thead><tr>" +
          grid.headings
            .map((h, i) => '<th class="' + (i ? "num" : "") + '">' + htmlEscape(h) + "</th>")
            .join("") +
          "</tr></thead><tbody>" +
          grid.rows.map(line).join("") +
          "</tbody><tfoot>" +
          line(grid.total) +
          "</tfoot></table>";
        const html = reportFrame("Petty cash · " + mode, settings, body, {
          currency,
          period: individual ? selected?.name + " · " + label : label,
          landscape: mode === "All holders",
        });
        printHtml(title, lightPettyReport(html), { onError: fail });
      } else return;
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open report.");
    } finally {
      setBusy(false);
    }
  }
  const modes: Mode[] = ["Statement", "All holders"];
  if (features.check) modes.push("Reconciliation");
  if (features.compare) modes.push("Comparison");
  return (
    <FormDialog
      title="Petty cash reports"
      busy={busy}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            Close
          </Button>
          <Button
            disabled={busy || !valid || (mode !== "Statement" && !grid)}
            onClick={() => void open()}
          >
            {busy ? "Preparing…" : "Print preview"}
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {modes.map((m) => (
            <Button
              key={m}
              variant={m === mode ? "primary" : "secondary"}
              aria-pressed={m === mode}
              onClick={() => {
                setMode(m);
                setError("");
              }}
            >
              {m}
            </Button>
          ))}
        </div>
        {individual && (
          <Field label="Cash holder">
            <SearchSelect
              items={people}
              value={holder}
              getLabel={(p) => p.name + (p.active ? "" : " (inactive)")}
              placeholder="Find cash holder"
              onChange={setHolder}
            />
          </Field>
        )}
        {monthly ? (
          <Field label="Report month">
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From date">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To date">
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
        )}
        {!valid && (
          <Alert tone="danger">
            Choose a cash holder and a valid period. The end date cannot precede the start.
          </Alert>
        )}
        {mode === "Statement" && (
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={compact}
              onChange={(e) => setCompact(e.target.checked)}
            />
            Compact statement · One row per entry without split details
          </label>
        )}
        {mode === "Statement" && (
          <p className="text-sm text-muted">
            Includes both dates and the balance brought forward. Print or save a PDF in preview.
          </p>
        )}
        {mode !== "Statement" && valid && query.isFetching && <p role="status">Loading report…</p>}
        {mode !== "Statement" && valid && query.error && (
          <Alert tone="danger">{query.error.message}</Alert>
        )}
        {grid && (
          <>
            <div className="rounded-xl bg-sunken p-3">
              <span className="text-sm text-muted">
                {mode === "Comparison"
                  ? "Change"
                  : mode === "All holders"
                    ? "Combined closing balance"
                    : grid.total[0]}{" "}
                · {label}
              </span>
              <strong className="block text-xl tabular-nums">
                {currency} {num(Number(grid.total.at(-1)))}
              </strong>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-right text-sm tabular-nums">
                <thead>
                  <tr>
                    {grid.headings.map((h) => (
                      <th className="p-2 first:text-left" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...grid.rows, grid.total].map((r, i) => (
                    <tr key={i} className="border-t border-border last:font-bold">
                      {r.map((v, j) => (
                        <td key={j} className="p-2 first:text-left">
                          {typeof v === "number" ? num(v) : v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-muted">{grid.note}</p>
          </>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </fieldset>
    </FormDialog>
  );
}
