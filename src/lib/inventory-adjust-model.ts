import { qtyOf, baseQuantity } from "@/lib/item-units";
import { money, money4, moneyHalfUnit } from "@/lib/money";
import { consumeFifo, issueAverage, type Layer } from "@/lib/stock-cost";
import { taxAccountCodes } from "@/lib/tax/accounts";

/** FTA VAT guides are the review source. This module does not decide that a free issue is taxable or exempt. */
export const FTA_VAT_NOTE =
  "Free and own-use issues need an explicit VAT review. See https://tax.gov.ae/en/legislation/vat.aspx and https://tax.gov.ae/en/taxes/vat/guides.references.aspx. Carrying cost is not automatically the tax base.";

export const INVENTORY_CODE = "3000";

/** Accounts that cannot be the counterpart of a stock adjustment; the tax accounts are the open company's. */
export function blockedCounterparts(): Set<string> {
  return new Set(["2000", "5000", ...taxAccountCodes(), "1001", "1002", "3000"]);
}

export const PURPOSES = [
  { id: "RO_WIP", label: "RO production, unfinished machine", direction: "out" },
  { id: "JOB_COST", label: "Job material consumed", direction: "out" },
  { id: "COMPANY_USE", label: "Company operating consumption", direction: "out" },
  { id: "FREE_SUPPLY", label: "Customer promotional / free supply", direction: "out" },
  { id: "WARRANTY", label: "Warranty replacement", direction: "out" },
  { id: "SHORTAGE", label: "Physical shortage, damage or loss", direction: "out" },
  { id: "SURPLUS", label: "Verified physical surplus", direction: "in" },
  { id: "WRITE_DOWN", label: "Value write-down", direction: "value" },
  { id: "VALUE_CORRECTION", label: "Supported value correction", direction: "value" },
] as const;

export type AdjustPurpose = (typeof PURPOSES)[number]["id"];
export type AdjustMode = "QUANTITY" | "VALUE" | "BOTH";
export type QtyEntry = "ISSUE" | "RECEIVE" | "COUNT";
export type TaxDecision = "" | "no_deemed_supply" | "vat_document_linked";

const TAX_PURPOSES = new Set<AdjustPurpose>(["FREE_SUPPLY", "WARRANTY", "COMPANY_USE"]);
const ISSUE_PURPOSES = new Set<AdjustPurpose>(["RO_WIP", "JOB_COST", "COMPANY_USE", "FREE_SUPPLY", "WARRANTY", "SHORTAGE"]);
const JOB_TAG = new Set<AdjustPurpose>(["RO_WIP", "JOB_COST"]);

export function purposeById(id: string) {
  return PURPOSES.find((row) => row.id === id);
}

export type PlanLineInput = {
  itemId: string;
  code: string;
  name: string;
  kind: string;
  isService: boolean;
  active: boolean;
  baseUnit: string;
  enteredUnit: string;
  factor: number;
  factorError: string;
  enteredQty: number;
  snapshotBase: number;
  onHand: number;
  carryingUnit: number;
  carryingValue: number;
  layers: Layer[];
  targetValue: number | null;
  receiveUnitCost: number | null;
  accountCode: string;
  jobId: string;
  hasLater: boolean;
};

export type PlanInput = {
  date: string;
  today: string;
  mode: AdjustMode;
  purpose: AdjustPurpose;
  qtyEntry: QtyEntry;
  inventoryCode: string;
  headerAccount: string;
  customerId: string;
  jobId: string;
  memo: string;
  taxDecision: TaxDecision;
  taxNote: string;
  taxRef: string;
  acknowledgeZero: boolean;
  blockNegative: boolean;
  method: "FIFO" | "MOVING_AVERAGE";
  lines: PlanLineInput[];
};

export type PlannedLine = {
  itemId: string;
  code: string;
  name: string;
  baseUnit: string;
  enteredUnit: string;
  factor: number;
  enteredQty: number;
  beforeQty: number;
  afterQty: number;
  beforeValue: number;
  afterValue: number;
  baseDelta: number;
  qtyCost: number;
  residual: number;
  valueChange: number;
  accountCode: string;
  jobId: string;
  receiveUnitCost: number;
  warning: string;
};

export type PlanResult =
  | { ok: false; error: string }
  | {
      ok: true;
      lines: PlannedLine[];
      journal: Array<{ code: string; debit: number; credit: number; narration: string; jobId: string }>;
      valueChange: number;
      warnings: string[];
    };

function isPurpose(value: string): value is AdjustPurpose {
  return PURPOSES.some((row) => row.id === value);
}

export function taxBlock(purpose: string, decision: string, note: string, ref: string): string {
  if (!TAX_PURPOSES.has(purpose as AdjustPurpose)) return "";
  const text = note.trim();
  if (decision === "no_deemed_supply" && text.length >= 8) return "";
  if (decision === "vat_document_linked" && text.length >= 8 && ref.trim()) return "";
  return "VAT treatment is not reviewed. Record no deemed supply with an explanation, or the reference of a separate approved tax document. Nothing was posted.";
}

function layersFor(line: PlanLineInput, method: PlanInput["method"]): Layer[] {
  if (method !== "FIFO") return line.layers;
  if (line.layers.some((layer) => layer.qty > 0.0000001)) return line.layers.map((layer) => ({ ...layer }));
  if (line.onHand <= 0.0000001) return [];
  return [{
    id: "aggregate-opening",
    qty: qtyOf(line.onHand),
    unitCost: money4(line.carryingUnit),
    value: money(line.carryingValue || line.onHand * line.carryingUnit),
    date: "2000-01-01",
    seq: 0,
  }];
}

function issueCost(method: PlanInput["method"], line: PlanLineInput, qty: number): { ok: true; cost: number; afterQty: number; afterValue: number } | { ok: false; error: string } {
  if (method === "FIFO") {
    const used = consumeFifo(layersFor(line, method), qty);
    if (used.short > 0.0000001) return { ok: false, error: `Not enough stock for ${line.name}. Not saved.` };
    const afterQty = qtyOf(line.onHand - qty);
    const afterValue = afterQty > 0.0000001 ? money(used.layers.reduce((sum, layer) => sum + layer.value, 0)) : 0;
    return { ok: true, cost: used.cost, afterQty, afterValue };
  }
  const used = issueAverage(line.onHand, line.carryingValue || line.onHand * line.carryingUnit, qty);
  if (used.provisional) return { ok: false, error: `Not enough stock for ${line.name}. Not saved.` };
  const afterQty = used.qty > 0.0000001 ? used.qty : 0;
  return { ok: true, cost: used.cost, afterQty, afterValue: afterQty > 0.0000001 ? used.value : 0 };
}

export function planAdjustment(input: PlanInput): PlanResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: "Enter the adjustment date." };
  if (input.date > input.today) return { ok: false, error: "The adjustment date cannot be after today." };
  if (!isPurpose(input.purpose)) return { ok: false, error: "Choose a purpose." };
  if (input.mode === "VALUE" && input.purpose !== "WRITE_DOWN" && input.purpose !== "VALUE_CORRECTION") {
    return { ok: false, error: "This purpose changes quantity. Value only is for a write-down or a supported value correction." };
  }
  if (!["QUANTITY", "VALUE", "BOTH"].includes(input.mode)) return { ok: false, error: "Choose an adjustment type." };
  if (input.memo.trim().length < 3) return { ok: false, error: "Enter a reason. Nothing was posted." };
  const tax = taxBlock(input.purpose, input.taxDecision, input.taxNote, input.taxRef);
  if (tax) return { ok: false, error: tax };
  if (!input.lines.length) return { ok: false, error: "Select at least one stock item." };
  const seen = new Set<string>();
  for (const line of input.lines) {
    if (seen.has(line.itemId)) return { ok: false, error: `${line.name || "An item"} is on this adjustment twice.` };
    seen.add(line.itemId);
  }
  const headerAccount = input.headerAccount.trim();
  if (!headerAccount) return { ok: false, error: "Choose the adjustment account." };
  if (blockedCounterparts().has(headerAccount) || headerAccount === input.inventoryCode) {
    return { ok: false, error: "That account cannot be the counterpart. Inventory, receivables, payables, VAT and cash or bank are not used for this adjustment." };
  }

  const planned: PlannedLine[] = [];
  const warnings: string[] = [];
  for (const line of input.lines) {
    const name = line.name || line.code || "Item";
    if (line.isService || String(line.kind || "").toUpperCase() !== "INVENTORY") {
      return { ok: false, error: `${name} is not a stock item. Service and non-stock items are not adjusted here.` };
    }
    if (line.factorError || !(line.factor > 0)) return { ok: false, error: line.factorError || `That unit is not set up for ${name}.` };
    if (line.hasLater) {
      return { ok: false, error: `Stock for ${name} moved after ${input.date}. A backdated adjustment is blocked until that later movement is reversed. Nothing was posted.` };
    }
    if (input.qtyEntry === "COUNT" && Math.abs(qtyOf(line.snapshotBase) - qtyOf(line.onHand)) > 0.000001 && input.mode !== "VALUE") {
      return { ok: false, error: `Stock for ${name} changed from ${qtyOf(line.snapshotBase)} to ${qtyOf(line.onHand)}. Refresh the count. The sale or receipt in between was not erased.` };
    }
    if (input.qtyEntry !== "COUNT" && input.mode !== "VALUE" && Math.abs(qtyOf(line.snapshotBase) - qtyOf(line.onHand)) > 0.000001) {
      warnings.push(`Stock for ${name} changed from ${qtyOf(line.snapshotBase)} to ${qtyOf(line.onHand)}. The issue uses the quantity on the books now.`);
    }
    const account = (line.accountCode || headerAccount).trim();
    if (blockedCounterparts().has(account) || account === input.inventoryCode) {
      return { ok: false, error: "That account cannot be the counterpart. Inventory, receivables, payables, VAT and cash or bank are not used for this adjustment." };
    }
    let baseDelta = 0;
    if (input.mode !== "VALUE") {
      const entered = qtyOf(line.enteredQty);
      if (!(entered > 0) && input.qtyEntry !== "COUNT") return { ok: false, error: `Enter the quantity for ${name}.` };
      if (entered < 0) return { ok: false, error: `Quantity for ${name} cannot be negative. Choose increase for stock coming in.` };
      const base = baseQuantity(entered, line.factor);
      if (input.qtyEntry === "COUNT") baseDelta = qtyOf(base - line.onHand);
      else if (input.qtyEntry === "RECEIVE") baseDelta = base;
      else baseDelta = qtyOf(-base);
    }
    if (ISSUE_PURPOSES.has(input.purpose) && baseDelta > 0.0000001) {
      return { ok: false, error: `${name} would increase stock. Use verified surplus for stock coming in.` };
    }
    if (input.purpose === "SURPLUS" && baseDelta < -0.0000001) {
      return { ok: false, error: `${name} would reduce stock. A surplus only receives stock.` };
    }
    if (input.purpose === "SURPLUS" && input.qtyEntry === "ISSUE") {
      return { ok: false, error: "A surplus receives stock. Choose increase or a physical count." };
    }
    if (input.purpose === "WRITE_DOWN" && Math.abs(baseDelta) > 0.0000001 && input.mode === "QUANTITY") {
      return { ok: false, error: "A write-down changes value, not quantity." };
    }
    let afterQty = qtyOf(line.onHand + baseDelta);
    let qtyCost = 0;
    let afterValue = money(line.carryingValue || line.onHand * line.carryingUnit);
    if (baseDelta < -0.0000001) {
      if (input.blockNegative && line.onHand + 0.0000001 < Math.abs(baseDelta)) {
        return { ok: false, error: `Not enough stock for ${name}. Not saved.` };
      }
      const issued = issueCost(input.method, line, Math.abs(baseDelta));
      if (!issued.ok) return issued;
      qtyCost = -issued.cost;
      afterQty = issued.afterQty;
      afterValue = issued.afterValue;
      if (Math.abs(issued.cost) < moneyHalfUnit() && !input.acknowledgeZero) {
        return { ok: false, error: `${name} has no carrying cost. Confirm the zero value, or correct the cost before issuing it.` };
      }
    } else if (baseDelta > 0.0000001) {
      const perEntered = line.receiveUnitCost == null ? NaN : Number(line.receiveUnitCost);
      if (!(perEntered > 0)) {
        if (!input.acknowledgeZero) return { ok: false, error: `Enter the carrying cost for ${name}. A surplus is not posted at selling price.` };
        qtyCost = 0;
      } else {
        qtyCost = money(line.enteredQty * perEntered);
      }
      afterValue = money(afterValue + qtyCost);
    }
    let residual = 0;
    if (input.mode !== "QUANTITY") {
      if (line.targetValue == null || !Number.isFinite(line.targetValue)) {
        return { ok: false, error: `Enter the carrying value for ${name}.` };
      }
      const target = money(line.targetValue);
      if (target < -moneyHalfUnit()) return { ok: false, error: `The value of ${name} cannot be negative.` };
      if (afterQty <= 0.0000001 && target > moneyHalfUnit()) {
        return { ok: false, error: `${name} would have a value with no quantity. That is not posted.` };
      }
      residual = money(target - afterValue);
      if (input.purpose === "WRITE_DOWN" && residual > moneyHalfUnit()) {
        return { ok: false, error: "A write-down cannot increase stock value. Use a supported value correction for an upward change." };
      }
      if (residual > moneyHalfUnit() && input.purpose !== "VALUE_CORRECTION" && input.purpose !== "SURPLUS") {
        return { ok: false, error: "An increase in carrying value needs the supported value correction purpose." };
      }
      afterValue = money(afterValue + residual);
    }
    if (afterQty <= 0.0000001) afterValue = 0;
    const valueChange = money(qtyCost + residual);
    if (Math.abs(baseDelta) < 0.0000001 && Math.abs(valueChange) < moneyHalfUnit()) {
      return { ok: false, error: `${name} has no quantity or value change.` };
    }
    planned.push({
      itemId: line.itemId,
      code: line.code,
      name,
      baseUnit: line.baseUnit,
      enteredUnit: line.enteredUnit || line.baseUnit,
      factor: line.factor,
      enteredQty: qtyOf(line.enteredQty),
      beforeQty: qtyOf(line.onHand),
      afterQty,
      beforeValue: money(line.carryingValue || line.onHand * line.carryingUnit),
      afterValue,
      baseDelta,
      qtyCost: money(qtyCost),
      residual: money(residual),
      valueChange,
      accountCode: account,
      jobId: JOB_TAG.has(input.purpose) ? (line.jobId || input.jobId || "") : "",
      receiveUnitCost: line.receiveUnitCost && line.receiveUnitCost > 0 ? money4(line.receiveUnitCost) : 0,
      warning: "",
    });
  }

  const journal: Array<{ code: string; debit: number; credit: number; narration: string; jobId: string }> = [];
  for (const line of planned) {
    const amount = money(Math.abs(line.valueChange));
    if (amount < moneyHalfUnit()) continue;
    const narration = `${input.purpose} ${line.code} ${line.name}`.trim();
    const jobId = line.jobId;
    if (line.valueChange < 0) {
      journal.push({ code: line.accountCode, debit: amount, credit: 0, narration, jobId });
      journal.push({ code: input.inventoryCode, debit: 0, credit: amount, narration: "Inventory", jobId: "" });
    } else {
      journal.push({ code: input.inventoryCode, debit: amount, credit: 0, narration: "Inventory", jobId: "" });
      journal.push({ code: line.accountCode, debit: 0, credit: amount, narration, jobId });
    }
  }
  const debit = money(journal.reduce((sum, line) => sum + line.debit, 0));
  const credit = money(journal.reduce((sum, line) => sum + line.credit, 0));
  if (Math.abs(money(debit - credit)) >= moneyHalfUnit()) return { ok: false, error: "The adjustment journal does not balance. Nothing was posted." };
  return {
    ok: true,
    lines: planned,
    journal,
    valueChange: money(planned.reduce((sum, line) => sum + line.valueChange, 0)),
    warnings,
  };
}

export function effectsKey(input: {
  mode: string;
  purpose: string;
  qtyEntry: string;
  date: string;
  account: string;
  customerId: string;
  jobId: string;
  lines: Array<{ itemId: string; enteredUnit: string; factor: number; enteredQty: number; baseDelta: number; residual: number; accountCode: string; afterValue: number; receiveUnitCost: number }>;
}) {
  return JSON.stringify({
    mode: input.mode,
    purpose: input.purpose,
    qtyEntry: input.qtyEntry,
    date: input.date,
    account: input.account,
    customerId: input.customerId,
    jobId: input.jobId,
    lines: [...input.lines]
      .map((line) => ({
        itemId: line.itemId,
        enteredUnit: line.enteredUnit,
        factor: line.factor,
        enteredQty: qtyOf(line.enteredQty),
        baseDelta: qtyOf(line.baseDelta),
        residual: money(line.residual),
        accountCode: line.accountCode,
        afterValue: money(line.afterValue),
        receiveUnitCost: money4(line.receiveUnitCost),
      }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId)),
  });
}
