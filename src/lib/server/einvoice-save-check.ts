import type { Sql } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { moduleInLicence } from "@/lib/module-flags";
import { einvoiceAppliesTo } from "@/lib/einvoice-b2c";
import { uaeBooksProblem } from "@/lib/tax/uae-only";
import { writeAudit } from "@/lib/staff";
import { sha256Hex } from "@/lib/password";
import { nid } from "@/lib/ids";
import { saveWarningText, vatGroups, rateRule, filsText, vatRuleReasons, type VatLine } from "@/lib/tax/packs/ae/einvoice-vat";
import { einvoiceVatConfirmOf, einvoiceVatRefusal } from "@/lib/einvoice-save-warning";

/**
 * Fix 470b, step 2: the warning at Save. Runs when UAE e-invoicing is on AND the document is in scope under the same
 * applicability rule as the E-invoice panel (einvoiceAppliesTo, Fix 279). It runs the exact aligned-ibrp-s-09 check on the
 * figures about to be saved. A failing check refuses the save with a one-time confirmation bound to a fingerprint of those
 * figures; a confirmed save sends it back and is accepted only when the figures give the same fingerprint and the check still
 * fails the same way. The confirmation is used once when the save proceeds (the EINVOICE_SAVED_INVALID audit is written). It
 * is not consumed at the first accept, so a following Hi-Sec PIN resend for a filed VAT period can carry the same token
 * (Fix 470c). Changed figures still re-ask. Amounts, VAT and journals are never changed by this check.
 */

export type SaveFigures = {
  kind: "invoice" | "credit-note";
  /** The saved document's id, "" for a new one. */
  documentId: string;
  lines: Array<{ itemId: string; quantity: number; unitPrice: number; discount: number; ratePct: number; vatAmount: number; amount: number }>;
  headerDiscount: number;
  roundOff: unknown;
  totals: { subtotal: number; vat: number; total: number };
};

/** UAE books, the e-invoicing licence module and the company switch on, and the customer in scope (the panel's rule). */
export async function einvoiceSaveCheckOn(sql: Sql, customerId: string): Promise<boolean> {
  if (uaeBooksProblem("E-invoicing")) return false;
  if (!moduleInLicence("einvoiceAE")) return false;
  const on = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0]?.einvoice_enabled === true;
  if (!on) return false;
  const row = (await sql.query<{ trn: string | null; buyer_type: string | null }>("select trn, to_jsonb(c)->>'buyer_type' as buyer_type from customers c where id = $1", [customerId]).catch(() => []))[0];
  return einvoiceAppliesTo(row?.trn, row?.buyer_type); // Fix 629: a customer marked Business is in scope without a TRN
}

/** A stable text of the figures: every line's item, quantity, price, discount, VAT rate and VAT amount; header discount; round-off; totals; document id. */
export async function figuresFingerprint(f: SaveFigures): Promise<string> {
  const canon = JSON.stringify({
    k: f.kind,
    id: f.documentId || "new",
    l: f.lines.map((l) => [l.itemId || "", String(l.quantity), String(l.unitPrice), String(l.discount), String(l.ratePct), String(l.vatAmount), String(l.amount)]),
    d: String(f.headerDiscount),
    r: f.roundOff == null ? null : JSON.stringify(f.roundOff),
    t: [String(f.totals.subtotal), String(f.totals.vat), String(f.totals.total)],
  });
  return sha256Hex(canon);
}

type Pending = { fingerprint: string; userId: string; reasons: string; expires: number };
const pending = new Map<string, Pending>();
const ASK_TTL_MS = 15 * 60 * 1000;

function prune(now: number) {
  for (const [token, p] of pending) if (p.expires <= now) pending.delete(token);
}

/** Test hook: forget every open confirmation. */
export function resetEinvoiceSaveAsks(): void {
  pending.clear();
}

export type SaveCheckPass = {
  /** Set when the save may go on although the check fails (a valid confirmation). The token is consumed when the save proceeds. */
  confirmed: null | { fingerprint: string; reasons: string[]; vat: string; expected: string; token: string };
};

/**
 * The decision. `applies` comes from einvoiceSaveCheckOn. Throws the refusal (the window shows the warning) when the check fails
 * and no valid confirmation came with this save; returns when the save may go on.
 */
export async function einvoiceSaveGate(opts: { applies: boolean; userId: string; figures: SaveFigures; vatLines: VatLine[]; data: unknown; now?: number }): Promise<SaveCheckPass> {
  if (!opts.applies) return { confirmed: null };
  const reasons = vatRuleReasons(opts.vatLines);
  if (!reasons.length) return { confirmed: null };
  const now = opts.now ?? Date.now();
  prune(now);
  const fingerprint = await figuresFingerprint(opts.figures);
  const reasonsKey = reasons.join("\n");
  const confirm = einvoiceVatConfirmOf(opts.data);
  if (confirm) {
    const p = pending.get(confirm.token);
    const accepted = !!(p && p.userId === opts.userId && p.fingerprint === fingerprint && confirm.fingerprint === fingerprint && p.reasons === reasonsKey && p.expires > now);
    // Fix 470c: a valid confirmation is kept until the save proceeds, so the Hi-Sec PIN resend can reuse it.
    // A token presented with the wrong figures, user, or after expiry is consumed (it is not reused).
    if (!accepted) pending.delete(confirm.token);
    if (accepted) {
      const failing = vatGroups(opts.vatLines).filter((g) => g.category === "S").map((g) => ({ g, r: rateRule(g.vatFils, g.taxableFils, g.percent) })).filter((x) => !x.r.ok);
      return {
        confirmed: {
          fingerprint,
          reasons,
          vat: failing.map((x) => `${x.g.percent}% ${filsText(x.r.vatFils)}`).join(", "),
          expected: failing.map((x) => `${x.g.percent}% ${filsText(x.r.expectedFils)}`).join(", "),
          token: confirm.token,
        },
      };
    }
  }
  const token = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `${nid()}${nid()}`;
  pending.set(token, { fingerprint, userId: opts.userId, reasons: reasonsKey, expires: now + ASK_TTL_MS });
  throw new Error(einvoiceVatRefusal({ token, fingerprint, message: saveWarningText(opts.figures.kind, reasons) }));
}

/** Consumes a valid confirmation once the save is proceeding. Safe to call more than once. */
export function consumeEinvoiceSaveConfirm(pass: SaveCheckPass): void {
  if (pass.confirmed) pending.delete(pass.confirmed.token);
}

/** Writes EINVOICE_SAVED_INVALID (user, document, fingerprint, both VAT figures) for a confirmed save, in the save's transaction. */
export async function auditEinvoiceSavedInvalid(
  sql: Sql,
  staff: Staff,
  pass: SaveCheckPass,
  doc: { kind: "invoice" | "credit-note"; id: string; no: string; amount?: number },
): Promise<void> {
  if (!pass.confirmed) return;
  const c = pass.confirmed;
  await writeAudit(sql, staff, {
    action: "EINVOICE_SAVED_INVALID",
    entityType: doc.kind === "invoice" ? "Invoice" : "CreditNote",
    entityId: doc.id,
    entityNo: doc.no,
    amount: doc.amount,
    notes: `Saved without a valid e-invoice. VAT ${c.vat}; net amount x rate ${c.expected} (PINT rule aligned-ibrp-s-09). Fingerprint ${c.fingerprint}.`,
    newData: { fingerprint: c.fingerprint, vat: c.vat, expected: c.expected, reasons: c.reasons },
  });
  consumeEinvoiceSaveConfirm(pass);
}
