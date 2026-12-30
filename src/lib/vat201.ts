import { money } from "./money.ts";

export const EMIRATE_BOXES = [
  { box: "1a", name: "Abu Dhabi", code: "AUH", label: "Standard rated supplies in Abu Dhabi" },
  { box: "1b", name: "Dubai", code: "DXB", label: "Standard rated supplies in Dubai" },
  { box: "1c", name: "Sharjah", code: "SHJ", label: "Standard rated supplies in Sharjah" },
  { box: "1d", name: "Ajman", code: "AJM", label: "Standard rated supplies in Ajman" },
  { box: "1e", name: "Umm Al Quwain", code: "UAQ", label: "Standard rated supplies in Umm Al Quwain" },
  { box: "1f", name: "Ras Al Khaimah", code: "RAK", label: "Standard rated supplies in Ras Al Khaimah" },
  { box: "1g", name: "Fujairah", code: "FUJ", label: "Standard rated supplies in Fujairah" },
] as const;

export const VAT201_UNAVAILABLE = "Not available / requires review";

export type Vat201Doc = {
  id: string;
  docNo: string;
  date: string;
  party: string;
  kind: "invoice" | "credit-note" | "purchase" | "debit-note";
  vatKind: string;
  taxable: number;
  vat: number;
  placeName?: string;
  placeCode?: string;
  /** Fix 405: the tax treatment chosen on the customer / supplier (empty when none was chosen). Used for checks only. */
  partyTreatment?: string;
};

export type Vat201Cell =
  | { kind: "amount"; value: number }
  | { kind: "blank" }
  | { kind: "unavailable" };

export type Vat201SourceRow = Vat201Doc & { box: string; reason: string };

export type Vat201Box = {
  box: string;
  label: string;
  amount: Vat201Cell;
  vat: Vat201Cell;
  adjustment: Vat201Cell;
  sources: Vat201SourceRow[];
};

export type Vat201Review = Vat201Doc & { reason: string };

export type Vat201Report = {
  status: "Draft / Review Required";
  basis: string;
  boxes: Vat201Box[];
  review: Vat201Review[];
  /** Fix 405: documents whose tax category does not fit the party's chosen tax treatment. They stay in their boxes; check them. */
  checks: Vat201Review[];
  a1: number;
  a2: number;
  a3: number;
  a4: number;
  a5: number;
  a6: number;
  a7: number;
  outputAmount: number;
  inputAmount: number;
};

function amount(value: number): Vat201Cell {
  return { kind: "amount", value: money(value) };
}

function emirateBox(doc: Vat201Doc): string {
  const code = String(doc.placeCode || "").trim().toUpperCase();
  const name = String(doc.placeName || "").trim().toLowerCase();
  const hit = EMIRATE_BOXES.find((row) => row.code === code || row.name.toLowerCase() === name);
  return hit?.box || "";
}

function saleClass(doc: Vat201Doc): "standard" | "zero" | "exempt" | "reverse" | "review" {
  const kind = String(doc.vatKind || "").trim().toUpperCase();
  if (kind === "ZERO") return "zero";
  if (kind === "EXEMPT") return "exempt";
  if (kind === "REVERSE") return "reverse";
  if (kind === "STANDARD") return "standard";
  if (doc.kind === "credit-note") return money(doc.vat) > 0.004 ? "standard" : "review";
  if (money(doc.vat) > 0.004) return "standard";
  return "review";
}

function purchaseClass(doc: Vat201Doc): "standard" | "reverse" | "skip" | "review" {
  const kind = String(doc.vatKind || "").trim().toUpperCase();
  if (kind === "ZERO" || kind === "EXEMPT") return "skip";
  if (kind === "REVERSE") return "reverse";
  if (kind === "STANDARD") return "standard";
  if (doc.kind === "debit-note") return money(doc.vat) > 0.004 ? "standard" : "review";
  if (money(doc.vat) > 0.004) return "standard";
  return "review";
}

function signFor(doc: Vat201Doc): number {
  return doc.kind === "credit-note" || doc.kind === "debit-note" ? -1 : 1;
}

export function vat201CellText(cell: Vat201Cell): string {
  if (cell.kind === "unavailable") return VAT201_UNAVAILABLE;
  if (cell.kind === "blank") return "---";
  return money(cell.value).toFixed(2);
}

/**
 * Fix 405: a hint when a document's tax category does not fit the tax treatment chosen on its party. Only a treatment the
 * user chose is checked (never a guessed one), and nothing moves between boxes.
 */
export function treatmentCheck(doc: Vat201Doc): string {
  const t = String(doc.partyTreatment || "");
  if (!t) return "";
  const kind = String(doc.vatKind || "STANDARD").toUpperCase() || "STANDARD";
  const taxed = Math.abs(money(doc.vat)) > 0.004;
  if (doc.kind === "invoice" && kind === "STANDARD" && taxed && t === "non_gcc") return "Customer is outside the GCC: check whether this supply is zero-rated (export)";
  if (doc.kind === "purchase" && kind === "STANDARD" && taxed && (t === "non_gcc" || t.startsWith("gcc_"))) return "Supplier is outside the UAE but charged VAT: check whether reverse charge applies";
  if (doc.kind === "purchase" && kind === "REVERSE" && t === "vat_registered") return "Reverse charge on a supplier marked VAT registered in the UAE: check the tax category";
  return "";
}

export function buildVat201(docs: Vat201Doc[]): Vat201Report {
  const buckets = new Map<string, { taxable: number; vat: number; sources: Vat201SourceRow[] }>();
  const touch = (box: string) => {
    const row = buckets.get(box) || { taxable: 0, vat: 0, sources: [] };
    buckets.set(box, row);
    return row;
  };
  const review: Vat201Review[] = [];
  const checks: Vat201Review[] = [];
  for (const doc of docs) {
    const hint = treatmentCheck(doc);
    if (hint) checks.push({ ...doc, reason: hint });
    const signedTaxable = money(signFor(doc) * money(doc.taxable));
    const signedVat = money(signFor(doc) * money(doc.vat));
    if (doc.kind === "invoice" || doc.kind === "credit-note") {
      const cls = saleClass(doc);
      if (cls === "review") {
        review.push({ ...doc, reason: doc.kind === "credit-note" ? "Credit note tax category is not classified" : "Output tax category is not classified" });
        continue;
      }
      if (cls === "zero") {
        const row = touch("4");
        row.taxable = money(row.taxable + signedTaxable);
        row.sources.push({ ...doc, box: "4", reason: "Zero-rated" });
        continue;
      }
      if (cls === "exempt") {
        const row = touch("5");
        row.taxable = money(row.taxable + signedTaxable);
        row.sources.push({ ...doc, box: "5", reason: "Exempt" });
        continue;
      }
      if (cls === "reverse") {
        const row = touch("3");
        row.taxable = money(row.taxable + signedTaxable);
        row.vat = money(row.vat + signedVat);
        row.sources.push({ ...doc, box: "3", reason: "Reverse charge" });
        continue;
      }
      const box = emirateBox(doc);
      if (!box) {
        review.push({ ...doc, reason: "No saved reporting emirate" });
        continue;
      }
      const row = touch(box);
      row.taxable = money(row.taxable + signedTaxable);
      row.vat = money(row.vat + signedVat);
      row.sources.push({ ...doc, box, reason: "Standard-rated" });
      continue;
    }
    const cls = purchaseClass(doc);
    if (cls === "skip") continue;
    if (cls === "review") {
      review.push({ ...doc, reason: doc.kind === "debit-note" ? "Debit note tax category is not classified" : "Input tax category is not classified" });
      continue;
    }
    const box = cls === "reverse" ? "10" : "9";
    const row = touch(box);
    row.taxable = money(row.taxable + signedTaxable);
    row.vat = money(row.vat + signedVat);
    row.sources.push({ ...doc, box, reason: cls === "reverse" ? "Input reverse charge" : "Standard-rated expense" });
    if (cls === "reverse") {
      const output = touch("3");
      output.taxable = money(output.taxable + signedTaxable);
      output.vat = money(output.vat + signedVat);
      output.sources.push({ ...doc, box: "3", reason: "Reverse charge" });
    }
  }

  const numeric = (box: string) => buckets.get(box) || { taxable: 0, vat: 0, sources: [] };
  const std = (box: string, label: string): Vat201Box => {
    const row = numeric(box);
    return {
      box,
      label,
      amount: amount(row.taxable),
      vat: amount(row.vat),
      adjustment: amount(0),
      sources: row.sources,
    };
  };
  const unavailable = (box: string, label: string): Vat201Box => ({
    box,
    label,
    amount: { kind: "unavailable" },
    vat: { kind: "unavailable" },
    adjustment: { kind: "unavailable" },
    sources: [],
  });
  const boxes: Vat201Box[] = [
    ...EMIRATE_BOXES.map((row) => std(row.box, row.label)),
    unavailable("2", "Tax refunds provided to tourists under the Tax Refunds for tourists scheme"),
    std("3", "Supplies subject to the reverse charge provisions"),
    {
      box: "4",
      label: "Zero rated supplies",
      amount: amount(numeric("4").taxable),
      vat: { kind: "blank" },
      adjustment: { kind: "blank" },
      sources: numeric("4").sources,
    },
    {
      box: "5",
      label: "Exempt supplies",
      amount: amount(numeric("5").taxable),
      vat: { kind: "blank" },
      adjustment: { kind: "blank" },
      sources: numeric("5").sources,
    },
    unavailable("6", "Goods imported into the UAE"),
    unavailable("7", "Adjustments and additions to goods imported into the UAE"),
    std("9", "Standard rated expenses"),
    std("10", "Supplies subject to the reverse charge provisions"),
  ];
  const outputAmount = money(
    boxes
      .filter((row) => ["1a", "1b", "1c", "1d", "1e", "1f", "1g", "3", "4", "5"].includes(row.box) && row.amount.kind === "amount")
      .reduce((sum, row) => sum + (row.amount.kind === "amount" ? row.amount.value : 0), 0),
  );
  const a1 = money(
    boxes
      .filter((row) => ["1a", "1b", "1c", "1d", "1e", "1f", "1g", "3"].includes(row.box) && row.vat.kind === "amount")
      .reduce((sum, row) => sum + (row.vat.kind === "amount" ? row.vat.value : 0), 0),
  );
  const a2 = 0;
  const inputAmount = money(
    ["9", "10"].reduce((sum, box) => sum + numeric(box).taxable, 0),
  );
  const a3 = money(["9", "10"].reduce((sum, box) => sum + numeric(box).vat, 0));
  const a4 = 0;
  return {
    status: "Draft / Review Required",
    basis: "Document date. Stored taxable amount and stored VAT only. Receipts are not sales.",
    boxes,
    review,
    checks,
    a1,
    a2,
    a3,
    a4,
    a5: money(a1 + a2),
    a6: money(a3 + a4),
    a7: money(a1 + a2 - (a3 + a4)),
    outputAmount,
    inputAmount,
  };
}
