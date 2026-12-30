export type LabourCostMethod = "manual" | "hours" | "payroll";
export type JobBillingMethod = "item" | "percentage" | "both";

export type JobSettings = {
  prefix: string;
  defaultStatus: "Active" | "Planning";
  allowInternal: boolean;
  requireCustomer: boolean;
  billingMethod: JobBillingMethod;
  allowPercentage: boolean;
  allowItem: boolean;
  allowVariations: boolean;
  maxBillingPct: number;
  roundTo: number;
  labourMethod: LabourCostMethod;
  overheadRate: number;
  overheadPosts: boolean;
  enableHours: boolean;
  enableMaterial: boolean;
  enableDirectExpense: boolean;
  enableOverhead: boolean;
  expenseAccount: string;
  labourAccount: string;
  overheadAccount: string;
  incomeAccount: string;
};

export const DEFAULT_JOB_SETTINGS: JobSettings = {
  prefix: "JOB-",
  defaultStatus: "Active",
  allowInternal: false,
  requireCustomer: true,
  billingMethod: "both",
  allowPercentage: true,
  allowItem: true,
  allowVariations: true,
  maxBillingPct: 100,
  roundTo: 10,
  labourMethod: "manual",
  overheadRate: 0,
  overheadPosts: false,
  enableHours: true,
  enableMaterial: true,
  enableDirectExpense: true,
  enableOverhead: false,
  expenseAccount: "11019",
  labourAccount: "11003",
  overheadAccount: "11017",
  incomeAccount: "10000",
};

export const JOB_STATUSES = ["Planning", "Active", "On Hold", "Closed", "Cancelled"] as const;

export function parseJobSettings(raw: unknown): JobSettings {
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (raw && typeof raw === "object") {
    parsed = raw as Record<string, unknown>;
  }
  const rawBilling = parsed.billingMethod;
  let billing: JobBillingMethod = "both";
  if (rawBilling != null && String(rawBilling).trim() !== "") {
    const value = String(rawBilling);
    if (value !== "item" && value !== "percentage" && value !== "both") {
      throw new Error("Job billing method is not valid");
    }
    billing = value;
  }
  const rawLabour = parsed.labourMethod;
  let labour: LabourCostMethod = "manual";
  if (rawLabour != null && String(rawLabour).trim() !== "") {
    const value = String(rawLabour);
    if (value !== "manual" && value !== "hours" && value !== "payroll") {
      throw new Error("Job labour method is not valid");
    }
    labour = value;
  }
  const rawStatus = parsed.defaultStatus;
  let status: "Active" | "Planning" = "Active";
  if (rawStatus != null && String(rawStatus).trim() !== "") {
    const value = String(rawStatus);
    if (value !== "Planning" && value !== "Active") throw new Error("Job status is not valid");
    status = value;
  }
  const roundTo = Number(parsed.roundTo);
  return {
    ...DEFAULT_JOB_SETTINGS,
    prefix: String(parsed.prefix || DEFAULT_JOB_SETTINGS.prefix).slice(0, 12) || "JOB-",
    defaultStatus: status,
    allowInternal: parsed.allowInternal === true,
    requireCustomer: parsed.requireCustomer !== false,
    billingMethod: billing,
    allowPercentage: parsed.allowPercentage !== false,
    allowItem: parsed.allowItem !== false,
    allowVariations: parsed.allowVariations !== false,
    maxBillingPct: Math.min(100, Math.max(1, Number(parsed.maxBillingPct) || 100)),
    roundTo: Number.isFinite(roundTo) && roundTo > 0 ? roundTo : 10,
    labourMethod: labour,
    overheadRate: Math.max(0, Number(parsed.overheadRate) || 0),
    overheadPosts: parsed.overheadPosts === true,
    enableHours: parsed.enableHours !== false,
    enableMaterial: parsed.enableMaterial !== false,
    enableDirectExpense: parsed.enableDirectExpense !== false,
    enableOverhead: parsed.enableOverhead === true,
    expenseAccount: String(parsed.expenseAccount || DEFAULT_JOB_SETTINGS.expenseAccount),
    labourAccount: String(parsed.labourAccount || DEFAULT_JOB_SETTINGS.labourAccount),
    overheadAccount: String(parsed.overheadAccount || DEFAULT_JOB_SETTINGS.overheadAccount),
    incomeAccount: String(parsed.incomeAccount || DEFAULT_JOB_SETTINGS.incomeAccount),
  };
}

export function jobIsOpen(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "planning" || s === "active" || s === "on hold";
}

export function jobStatusLocks(status: string): boolean {
  const s = status.toLowerCase();
  return s === "closed" || s === "cancelled";
}
