export type ReportLink = {
  id: string;
  title: string;
  description: string;
  keywords: string;
};

export type ReportGroup = {
  id: string;
  title: string;
  reports: ReportLink[];
};

export type ReportOpts = { payroll: boolean; jobs?: boolean; /** The open company's tax: UAE VAT reports or India GST reports, never both. Default VAT. */ tax?: "vat" | "gst" | "gen" | "none" };

const VAT_GROUP: ReportGroup = {
  id: "vat",
  title: "VAT & Tax",
  reports: [
    { id: "vat", title: "VAT 201 detailed", description: "Output and input VAT lines for the period.", keywords: "vat tax" },
    { id: "vat201", title: "UAE VAT 201", description: "UAE VAT 201 return layout. This is a separate report from the detailed list.", keywords: "fta vat 201 uae" },
  ],
};
/** Fix 641: a General company (any country) with a tax: its own tax report. */
const GEN_GROUP: ReportGroup = {
  id: "gen",
  title: "Tax",
  reports: [
    { id: "gen-tax", title: "Tax summary and registers", description: "Output tax on sales and input tax on bills by rate, notes, reverse charge, tax not recoverable, the net tax payable, the split by part, and the sales and purchase registers.", keywords: "tax return summary register payable output input" },
    { id: "gen-return", title: "Tax return", description: "The return with your own boxes for each period: check it, mark it as sent, record the payment. A sent period is locked.", keywords: "tax return file submit boxes period payment refund filed vat gst" },
    { id: "withholding", title: "Tax kept back", description: "Withholding tax customers kept back from their payments and tax kept back from vendors, with certificate numbers and what is still to claim or to pay.", keywords: "withholding tax wht kept back certificate retained" },
  ],
};
const GST_GROUP: ReportGroup = {
  id: "gst",
  title: "GST & Tax",
  reports: [
    { id: "gst-sales", title: "GST sales register", description: "Every invoice, credit note and debit note with GSTIN, place of supply and CGST, SGST, IGST.", keywords: "gst sales register outward invoice" },
    { id: "gst-purchases", title: "GST purchase register", description: "Every bill and debit note with the tax by component and whether the credit can be claimed.", keywords: "gst purchase register inward bill" },
    { id: "gst-rate", title: "GST rate-wise summary", description: "Outward supplies by GST rate, credit notes taken off.", keywords: "gst rate slab summary 5 12 18 28" },
    { id: "gst-hsn", title: "HSN / SAC summary", description: "Quantity, taxable value and tax by HSN or SAC code, as filed in GSTR-1.", keywords: "hsn sac code summary" },
    { id: "gst-gstr1", title: "GSTR-1 summary", description: "Documents, taxable value and tax by GSTR-1 section (B2B, B2C, notes).", keywords: "gstr1 gstr-1 b2b b2cl b2cs outward" },
    { id: "gst-gstr3b", title: "GSTR-3B summary", description: "Tables 3.1 and 4 with the net input tax credit.", keywords: "gstr3b gstr-3b return summary" },
    { id: "gst-liability", title: "GST liability", description: "Output tax less input tax credit, by CGST, SGST and IGST.", keywords: "gst liability payable net set off" },
    { id: "gst-itc", title: "Input tax credit register", description: "Input tax on each bill and debit note, and the credit that can be claimed.", keywords: "gst itc input tax credit" },
  ],
};

export function reportGroups(opts: ReportOpts): ReportGroup[] {
  const gst = opts.tax === "gst";
  const groups: ReportGroup[] = [
    {
      id: "financial",
      title: "Financial Statements",
      reports: [
        { id: "pl", title: "P&L", description: "Trading and profit and loss for the selected period.", keywords: "profit loss trading income" },
        { id: "bs", title: "Balance sheet", description: "Assets, liabilities and equity from the ledger.", keywords: "balance sheet assets" },
        { id: "comparative-pl", title: "Comparative profit and loss", description: "Two periods side by side with the change and the change in %: this year against last year, or the period just before.", keywords: "comparative compare period year trend profit loss" },
        { id: "comparative-bs", title: "Comparative balance sheet", description: "Assets, liabilities and equity at two dates side by side, with the change.", keywords: "comparative compare balance sheet year" },
        { id: "cash-flow", title: "Cash flow statement", description: "Where cash came from and went in the period: operating, investing and financing, with the cash at the start and end.", keywords: "cash flow statement operating investing financing" },
        { id: "ie", title: "Income & expense", description: "Income and expense accounts for the period.", keywords: "income expense" },
      ],
    },
    {
      id: "ledgers",
      title: "Accounts & Ledgers",
      reports: [
        { id: "day-book", title: "Day book", description: "Every posted voucher of the period in date order, with its narration and amount; optionally with its lines.", keywords: "day book daybook vouchers journal register all transactions" },
        { id: "cash-book", title: "Cash and bank book", description: "Receipts and payments of one cash or bank account, or all of them, with the running balance.", keywords: "cash book bank book receipts payments running balance" },
        { id: "bank-rec", title: "Bank reconciliation check", description: "The balance in the books at a date against the balance on the bank statement, with the difference to explain and the last 45 days of movements.", keywords: "bank reconciliation statement difference cheques not presented" },
        { id: "ledger", title: "Ledger Report", description: "One account, with opening balance and each posted line.", keywords: "ledger account" },
        { id: "tb", title: "Trial Balance", description: "Every account with its debit or credit balance as at the end date. Total debit must equal total credit.", keywords: "trial balance debit credit totals" },
        { id: "summary", title: "General account summary", description: "Account balances filtered by account or type.", keywords: "trial summary accounts" },
      ],
    },
    {
      id: "sales",
      title: "Sales & Customers",
      reports: [
        { id: "sales", title: "Sales invoices", description: gst ? "Tax invoices in the period with GST and balances." : "Tax invoices in the period with VAT and balances.", keywords: "sales invoice customer" },
        { id: "receipts-register", title: "Receipts register", description: "Every receipt of the period with method, account and cheque number, and the totals by method.", keywords: "receipts register collections customers received cheque cash" },
        { id: "due-invoices", title: "Due Invoices List", description: "Unpaid and partly paid invoices grouped by customer. Current outstanding only.", keywords: "due outstanding unpaid customer" },
        { id: "analysis-sales", title: "Sales analysis", description: "Sales without tax by customer, item, month or sales person, less credit notes, with the share of the total and an optional Top 5 / 10 / 20 / 50.", keywords: "sales analysis top customers items month trend share best selling" },
        { id: "ageing-customers", title: "Customer ageing", description: "Open invoices of each customer in age bands: current, 1-30, 31-60, 61-90 and over 90 days.", keywords: "ageing aging customer receivable overdue debtors age" },
        { id: "cust", title: "Customer statement", description: "One customer's invoices, receipts and balance.", keywords: "customer statement ageing" },
      ],
    },
    {
      id: "purchases",
      title: "Purchases & Vendors",
      reports: [
        { id: "purchases", title: "Purchase invoices", description: "Supplier bills in the period.", keywords: "purchase bill vendor" },
        { id: "payments-register", title: "Payments register", description: "Every vendor payment of the period with method, account and cheque number, and the totals by method.", keywords: "payments register vendors paid cheque cash" },
        { id: "due-bills", title: "Due Purchase Bills", description: "Unpaid and partly paid supplier bills grouped by vendor. Current outstanding only.", keywords: "due outstanding unpaid vendor bill" },
        { id: "analysis-purchases", title: "Purchase analysis", description: "Purchases without tax by vendor, item or month, less debit notes, with the share of the total and an optional Top 5 / 10 / 20 / 50.", keywords: "purchase analysis top vendors suppliers items month spend share" },
        { id: "ageing-vendors", title: "Vendor ageing", description: "Open bills of each vendor in age bands: current, 1-30, 31-60, 61-90 and over 90 days.", keywords: "ageing aging vendor supplier payable overdue creditors age" },
        { id: "supp", title: "Supplier statement", description: "One supplier's bills, payments and balance.", keywords: "supplier statement" },
      ],
    },
    {
      id: "stock",
      title: "Inventory & Stock",
      reports: [
        { id: "stk-summary", title: "Stock Summary", description: "Quantity and carrying value by item for the method in use.", keywords: "stock summary inventory" },
        { id: "stk-detail", title: "Stock Detail", description: "Per item: opening quantity, quantity in with purchase amount, quantity out with sale amount, closing quantity.", keywords: "stock detail opening closing in out" },
        { id: "stk-party", title: "Item Report by Party", description: "Quantity and amount of each item sold to each customer and bought from each vendor.", keywords: "item party customer vendor wise" },
        { id: "stk-valuation", title: "Stock Valuation as of Date", description: "Value at the To date from movements, not from today's cost alone.", keywords: "valuation fifo average" },
        { id: "stk-ledger", title: "Item Stock Ledger", description: "One item's receipts, issues and running quantity and value.", keywords: "stock ledger item" },
        { id: "stk-layers", title: "FIFO Layer / Cost Allocation", description: "Remaining receipt layers. Used when the company posts FIFO.", keywords: "fifo layer" },
        { id: "stk-avg", title: "Moving Average Cost History", description: "Average after each movement. Labelled as average even if FIFO is the posting method.", keywords: "average cost" },
        { id: "stk-profit", title: "Item Sales and Gross Profit", description: gst ? "Net sales excluding GST and the cost posted on issues." : "Net sales excluding VAT and the cost posted on issues.", keywords: "gross profit margin" },
        { id: "stk-moves", title: "Stock Movement / Adjustments", description: "Purchases, sales, returns and opening stock in the period.", keywords: "movement adjustment" },
        { id: "stk-age", title: "Stock Ageing and Slow Stock", description: "Age buckets. FIFO uses receipt age. Average cost is labelled as an approximation.", keywords: "ageing slow non moving" },
        { id: "stk-low", title: "Low Stock / Reorder", description: "Items at or below the minimum already stored on the item.", keywords: "reorder minimum low" },
        { id: "stk-gl", title: "Inventory-to-GL Reconciliation", description: "Stock subledger against inventory account 3000. No automatic journal.", keywords: "reconciliation general ledger" },
        { id: "stk-adj", title: "Adjustment Register", description: "Posted inventory adjustments. Quantity value and value residual stay in separate columns.", keywords: "adjustment consumption register" },
        { id: "stk-consume", title: "Material Consumption", description: "RO production, job material and company use.", keywords: "consumption wip job" },
        { id: "stk-free", title: "Free Supplies and Warranty", description: "Customer free issues and warranty replacements. Customer balance is not a receivable from the cost.", keywords: "free supply warranty" },
        { id: "stk-value", title: "Valuation Adjustments", description: "Write-downs and supported value corrections. Quantity is not changed by a value-only line.", keywords: "impairment write down" },
      ],
    },
    ...(opts.tax === "none" ? [] : [opts.tax === "gen" ? GEN_GROUP : gst ? GST_GROUP : VAT_GROUP]),
  ];
  if (opts.payroll) {
    groups.push({
      id: "payroll",
      title: "Employees & Payroll",
      reports: [
        { id: "payroll", title: "Payroll", description: "Summary, salary, payments, deductions and payroll accounts.", keywords: "payroll salary employee" },
      ],
    });
  }
  if (opts.jobs) {
    groups.push({
      id: "jobs",
      title: "Job Work",
      reports: [
        { id: "job-summary", title: "Job Summary & Status", description: "Revised contract, billed, unbilled, posted result and WIP.", keywords: "job summary status contract" },
        { id: "job-ledger", title: "Detailed Job Ledger", description: "Posted job lines with a bucket balance. Not an amount due.", keywords: "job ledger detail print" },
        { id: "job-profit", title: "Job Profitability", description: "Posted revenue less posted cost for the period.", keywords: "job profit margin" },
        { id: "job-billing", title: "Contract Billing & Unbilled", description: "Direct and percentage billing counted once, plus overbilling.", keywords: "unbilled contract billing percentage" },
        { id: "job-invoices", title: "Job Invoice & Credit Note Register", description: "Job shares of invoices. Not collections.", keywords: "job invoice credit note" },
        { id: "job-cost", title: "Job Cost Breakdown", description: "Posted cost, with inventory kept apart.", keywords: "job cost expense" },
        { id: "job-wip", title: "Job Materials & WIP", description: "Inventory carrying value tagged to the job as of the To date.", keywords: "wip material inventory" },
        { id: "job-hours", title: "Employee Hours & Memo Cost", description: "Unposted hours, separate from payroll journals.", keywords: "hours labour memo" },
        { id: "job-exceptions", title: "Job Billing Exceptions", description: "Review mismatches. Nothing is reposted.", keywords: "exception reconciliation" },
      ],
    });
  }
  return groups;
}

export function findReport(id: string, payrollOrOpts: boolean | ReportOpts) {
  const opts = typeof payrollOrOpts === "boolean" ? { payroll: payrollOrOpts } : payrollOrOpts;
  for (const group of reportGroups(opts)) {
    const report = group.reports.find((item) => item.id === id);
    if (report) return { group, report };
  }
  return null;
}
