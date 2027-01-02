/**
 * Fix 679: Settings search (every screen size, by setting name, not only the tab name) and the read-only tax calculation
 * summary shown outside Developer.
 */

import { plainWords } from "./nav-menu.ts";

/** Words that find each Settings page: its label plus the settings inside it. */
export const SETTINGS_SEARCH_WORDS: Record<string, string> = {
  home: "home overview start checklist setup recent changes audit",
  company: "company profile name arabic address phone email website trn vat gstin tax number state legal city pin logo stamp signature user signatures",
  currency: "currency symbol decimals dirham rupee dollar amount in words financial year fy start month",
  tax: "tax sales vat gst rate place of supply small balance reverse charge rc debit note export sez hsn sac input tax credit itc tax rates places rounding round off line vat incl",
  einvoicing: "e-invoicing einvoice gst peppol azdan wafeq aigentrix whitebooks gsp irn e-way bill sandbox provider portal seller api key sender peppol id transmit supplier receiving registration trade licence iban exemption provider auto lock transport document fields",
  companies: "companies manage switch new company books",
  sales: "sales purchases customer vendor balance row credit limit overdue stock last price on lines discount invoice edited below received credit quotation conversion typed lines purchase bill protection lock vendor payment method pdc post-dated cheque due days alert",
  inventory: "inventory stock negative warning block smart item lists price memory history manual item code valuation fifo average catalog adjustment units item category categories below zero block warn off adj prefix",
  staff: "leave annual vacation sick unpaid holiday gratuity end of service benefits indemnity final settlement provision employee payroll",
  "petty-cash": "petty cash expense entry float receipts bills transfers monthly approval",
  jobs: "job work billing labour overhead accounts",
  modules: "manufacturing modules features",
  numbering: "document numbering prefix digits continuous yearly customer vendor code receipt payment voucher skip journal jv employee prefix quotation proforma purchase order advance payroll salary start number",
  "invoice-layout": "invoice designer layout template print layout paper margins logo columns elegant paid stamp received stamp stamp size signature position arabic language due date payment terms delivery note font footer hsn code discount",
  voucher: "voucher receipts payments rv pv print layout classic description arabic balance",
  design: "invoice designer document text invoice title arabic title bank details",
  "report-design": "report design print pdf excel statement ledger columns heading width format font colour accent margins paper a4 letter footer page numbers printed by decimals thousands negative zero date format landscape portrait",
  "cheque-templates": "cheque templates check print writer bank layout",
  pdf: "pdf storage folder pdf_sjmr",
  users: "users staff roles privileges permissions administrators password hi-sec pin sign in sign out auto sign out remember sign-in one login limit smart customer vendor name lists own signature admin settings journal edit locked hide delete buttons",
  backup: "backup restore cloud vault retention encryption safety copy safety copies automatic schedule hours protect books folder location directory google drive onedrive dropbox",
  network: "network lan main pc office pc server shared folder file sharing sign-in connection speed internet",
  system: "system administration installation audit trail free registration register e-mail email news install statistics office pc server address",
  ui: "ui interface display devices my preferences personal own new window scroll bar browser electron save confirmation delay navigation font form layout this pc side menu size font size line height start maximized full window classic form",
  "dashboard-settings": "dashboard layout quick actions kpi widgets alerts reminders tables calculator notes vat quarters cards",
  shortcuts: "keyboard shortcuts hotkeys keys commands key bindings",
};

/** Tabs whose label or settings match every typed word (blank = all). */
export function matchSettingsSections<T extends { id: string; label: string }>(sections: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...sections];
  return sections.filter((s) => {
    const text = plainWords(`${s.label} ${SETTINGS_SEARCH_WORDS[s.id] || ""}`);
    return words.every((w) => text.includes(w));
  });
}

type SettingResult = { section: string; label: string; anchor?: string; words: string };
/** `href` = the setting is on another screen (Fix 928); it is shown to whoever sees the page `section`. */
const SETTING_RESULTS: readonly (SettingResult & { href?: string; desktop?: boolean; tax?: boolean })[] = [
  { section: "company", label: "Company name", anchor: "company-name", words: "company profile business organisation organization name" },
  { section: "company", label: "Tax registration number", anchor: "company-tax-number", words: "trn gstin tin vat tax registration id", tax: true },
  { section: "company", label: "Company logo, stamp and signature", anchor: "company-pictures", words: "company logo stamp signature picture" },
  { section: "tax", label: "Tax rates", anchor: "tax-rates", words: "tax vat gst rate rates rounding", tax: true },
  { section: "tax", label: "Round off policy", anchor: "round-off-policy", words: "roundoff round off rounding tax sales purchase" },
  { section: "numbering", label: "Start numbers", anchor: "start-numbers", words: "start number first number begin series invoice receipt voucher 501" },
  { section: "numbering", label: "Receipt and payment numbering", anchor: "voucher-numbering", words: "receipt payment pv rv voucher numbering series prefix skip" },
  { section: "currency", label: "Financial year start", anchor: "financial-year-start", words: "financial year fy start month begins accounting" },
  { section: "currency", label: "Company currency", anchor: "company-currency", words: "currency dirham rupee dollar amount in words" },
  { section: "design", label: "Bank details on invoices", anchor: "invoice-bank-details", words: "bank details account instructions beneficiary payment invoice" },
  { section: "voucher", label: "Voucher design", words: "receipt payment pv rv voucher print design template classic description allocations balance" },
  { section: "invoice-layout", label: "Invoice design", words: "invoice print design layout template elegant" },
  { section: "einvoicing", label: "E-invoicing", words: "e-invoicing einvoice gst peppol azdan wafeq whitebooks sandbox provider portal seller api key sender peppol id supplier receiving registration trade licence iban exemption provider auto lock e-way bill" },
  { section: "inventory", label: "Stock below zero", anchor: "stock-rules", words: "stock below zero negative warn block" },
  { section: "inventory", label: "Stock value method", anchor: "stock-value", words: "stock value valuation method fifo average" },
  { section: "inventory", label: "Item categories and units", anchor: "item-lists", words: "item categories category units unit conversion" },
  { section: "pdf", label: "PDF folder", anchor: "pdf-root-folder", words: "pdf folder storage download export root" },
  { section: "backup", label: "Backup folder", anchor: "backup-folder", words: "backup folder location copies directory google drive onedrive dropbox cloud", desktop: true },
  { section: "ui", label: "Side menu size", anchor: "display-pc", words: "side menu size width text font line height" },
  { section: "ui", label: "Memory limit for reports and PDF", anchor: "display-pc", words: "memory limit processor cpu ram report pdf excel busy computer 80 95 percent" },
  { section: "ui", label: "My windows, scroll bars and save delay", anchor: "display-mine", words: "own personal my preferences new window scroll bar confirmation save delay seconds" },
  { section: "users", label: "Hi-Sec PIN and sign-in rules", href: "/users?tab=signin", words: "hi-sec pin delete pin sign in sign out auto one login" },
  { section: "users", label: "Company switches", href: "/users?tab=switches", words: "admin settings company switches smart name lists own signature" },
];

export function setupSearchResults(
  sections: readonly { id: string; label: string }[],
  query: string,
  context: { desktop: boolean; noTax: boolean; admin?: boolean },
): (SettingResult & { href?: string })[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const allowed = new Set(sections.map(({ id }) => id));
  const results = SETTING_RESULTS.filter((result) => {
    if (!allowed.has(result.section) || (result.tax && context.noTax) || (result.desktop && !context.desktop)) return false;
    if (result.href && !context.admin) return false; // those tabs and the import are for administrators
    const text = plainWords(`${result.label} ${result.words}`);
    return terms.every((term) => text.includes(term));
  });
  return [...results, ...matchSettingsSections(sections, query).filter(({ id }) => !results.some((r) => r.section === id))
    .map(({ id, label }) => ({ section: id, label, words: "" }))];
}

export type TaxCalcRow = { title: string; value: "On" | "Off"; hint: string; warning?: string };

/**
 * The tax calculation switches kept in Developer, shown read-only on Settings > Tax (VAT companies).
 * vat_line_rounding: null = not set = Off. incl_vat_rate_2dp: null = not set = On.
 */
export function taxCalcSummary(s: { vat_line_rounding?: boolean | null; incl_vat_rate_2dp?: boolean | null; einvoice_enabled?: boolean } | null | undefined): TaxCalcRow[] {
  const lineOn = s?.vat_line_rounding === true;
  const inclOn = s?.incl_vat_rate_2dp !== false;
  return [
    {
      title: "VAT worked out on each item line",
      value: lineOn ? "On" : "Off",
      hint: lineOn
        ? "On: VAT is rounded on every line and the lines are added up."
        : "Off (recommended): VAT is worked out once per rate on the invoice total, as the e-invoicing rules expect.",
      warning: lineOn && s?.einvoice_enabled ? "E-invoicing is on: line rounding can differ from the total by more than the 0.02 the e-invoice checks allow. Ask your software provider to switch it off." : undefined,
    },
    {
      title: "Incl. VAT rate rounded to 2 decimals",
      value: inclOn ? "On" : "Off",
      hint: "Used where a price includes VAT on purchase orders. Invoices, proformas and quotations in VAT countries use the per-rate rule.",
    },
  ];
}

/** Fix 680: the left nav in its groups, in the order the tabs are listed (a group shows once, where it first appears). */
export function groupSettingsSections<T extends { group: string }>(sections: readonly T[]): { group: string; items: T[] }[] {
  const out: { group: string; items: T[] }[] = [];
  for (const s of sections) {
    const hit = out.find((g) => g.group === s.group);
    if (hit) hit.items.push(s);
    else out.push({ group: s.group, items: [s] });
  }
  return out;
}

export type ChecklistRow = { label: string; done: boolean; section: string; anchor?: string };

/** Fix 680: Settings home setup checklist. Only facts the books hold; each row names the tab that sets it. */
export function setupChecklist(
  s: Record<string, unknown> | null | undefined,
  ctx: { desktop: boolean; noTax: boolean; canEinvoice: boolean },
): ChecklistRow[] {
  const has = (key: string) => String(s?.[key] ?? "").trim() !== "";
  const rows: ChecklistRow[] = [
    { label: "Company name", done: has("company_name"), section: "company" },
    { label: "Address", done: has("address"), section: "company" },
    { label: "Phone or email", done: has("phone") || has("email"), section: "company" },
  ];
  if (!ctx.noTax) rows.push({ label: "Tax registration number", done: has("vat_trn"), section: "company" });
  rows.push(
    { label: "Company logo", done: has("logo_url"), section: "company" },
    { label: "Bank details for invoices", done: has("bank_details"), section: "design", anchor: "invoice-bank-details" },
  );
  if (ctx.desktop) {
    rows.push(
      { label: "Backup folder", done: has("backup_folder"), section: "backup", anchor: "backup-folder" },
      { label: "PDF folder", done: has("pdf_root_folder") || has("invoice_pdf_folder"), section: "pdf", anchor: "pdf-root-folder" },
    );
  }
  if (ctx.canEinvoice && s?.einvoice_enabled === true) {
    rows.push(
      { label: "E-invoicing: trade licence number", done: has("trade_license_no"), section: "einvoicing" },
      { label: "E-invoicing: registration type", done: has("trade_license_type"), section: "einvoicing" },
    );
  }
  return rows;
}

/**
 * Fix 685: short plain-language help for every Settings page, shown at the top of it. `keys` explains the settings that people
 * most often ask about, by the name they see on screen.
 */
export type SectionHelp = { summary: string; scope: string; keys: { name: string; text: string }[] };
export const SECTION_HELP: Record<string, SectionHelp> = {
  home: { summary: "Start here: finish the setup steps, find any setting by name, and see the latest changes.", scope: "Shows this company.", keys: [] },
  company: {
    summary: "Who your company is on every document: name, address, tax number, logo, stamp and signature.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "Tax number", text: "Printed on invoices and checked against your country's format. Change it only if it was entered wrongly." },
      { name: "Logo, stamp, signature", text: "Used on printed documents. A chosen file is used at once." },
    ],
  },
  currency: {
    summary: "The currency of the company, how amounts are shown, and the month the financial year begins.",
    scope: "Applies to this company, on all PCs. Used by documents, the dashboard and reports.",
    keys: [
      { name: "Currency and decimals", text: "Decide how amounts are shown and rounded. Changing them does not change amounts already posted." },
      { name: "Financial year start", text: "The month the year begins. Used by yearly numbers, the dashboard and reports. Saved numbers never change." },
    ],
  },
  tax: {
    summary: "Tax rates and the rules that decide how sales and tax are worked out.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "Place of supply", text: "On: each sale records where it is supplied, which decides the tax type that applies." },
      { name: "Tax calculation card", text: "Shows the rounding rules in use. It is read-only here." },
    ],
  },
  einvoicing: { summary: "Manage e-invoice registration, provider access, receiving and document rules for this company.", scope: "Provider credentials are configured on the main PC.", keys: [] },
  sales: {
    summary: "Sales invoice, quotation, purchase bill and post-dated cheque settings.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "Sales discount", text: "On: invoices have a discount column." },
      { name: "Regular customers", text: "Price lists, repeating invoices and payment reminders each add a screen to the menu. Nothing is sent or posted by itself." },
      { name: "Bank reconciliation", text: "On: Banking has the screen Bank Reconciliation. Equal lines can be ticked by itself, and entries of a finished month can be protected with the Hi-Sec PIN." },
      { name: "Credit limit", text: "Only show, Warn or Stop when an invoice takes a customer above the credit limit. With Warn or Stop it can also check overdue invoices and count cheques that are not cleared yet." },
      { name: "Lock vendor and payment method", text: "On: a saved purchase bill cannot change its vendor or payment method. Off: they can change only while the bill has no payments or debit notes." },
      { name: "PDC due-soon days", text: "How many days ahead a post-dated cheque is shown as due soon. Empty uses 3." },
    ],
  },
  modules: { summary: "Settings for manufacturing. Only an administrator sees this tab.", scope: "Applies to this company.", keys: [] },
  inventory: {
    summary: "How stock is valued and how items behave when you sell or buy them.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "When stock would go below zero", text: "Warn asks first and lets you save. Block stops the save. Off saves without a question." },
      { name: "Offer the last price", text: "Offers the last price used for the same customer or vendor and item. Saved documents never change." },
      { name: "Allow typing an item code", text: "Lets a new item take a typed code instead of the next number. Codes already saved never change." },
    ],
  },
  numbering: {
    summary: "How invoice, receipt and other document numbers are built and continued.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "Prefix and next number", text: "A new prefix applies to documents made after the change. Numbers already used are never changed." },
      { name: "Start number", text: "The first number of a series, for example 501. It must be higher than the last number used with that prefix. Empty means the numbers go on by themselves." },
    ],
  },
  jobs: { summary: "Switch on Job Work and set how job billing and accounts work.", scope: "Applies to this company.", keys: [{ name: "Enable Job Work", text: "Turns on Job Work for this company." }] },
  staff: { summary: "Leave days and end-of-service gratuity of the employees.", scope: "Applies to this company, on all PCs.", keys: [{ name: "Month provision", text: "One journal brings the gratuity and leave payable accounts to what the company owes on that day." }, { name: "Final settlement", text: "Pays gratuity and unused leave, takes open advances back and switches the employee off." }] },
  "petty-cash":{summary:"Configure petty cash sheets, bill matching and monthly controls.",scope:"Applies to this company.",keys:[{name:"Float",text:"Set each person’s limit on the petty cash sheet."}]},
  pdf: {
    summary: "Where saved PDFs are kept.",
    scope: "The folder is shared by the company but only works on PCs that can reach it.",
    keys: [{ name: "PDF folder", text: "Documents are saved in sub-folders under it. Empty uses the program's own folder." }],
  },
  "report-design": {
    summary: "How every printed report, PDF and Excel file looks: page, colours, header and footer, number and date style, and the columns of each report.",
    scope: "Applies to this company, on all PCs. Administrators only. P&L, Balance Sheet, Trial Balance and invoices keep their own layouts.",
    keys: [
      { name: "Columns of one report", text: "Show, hide, reorder and rename the columns, and set width, alignment and format. A choice made on the statement screen of one PC wins on that PC." },
      { name: "Printed by", text: "Prints the name of the signed-in user in the header." },
    ],
  },
  design: {
    summary: "Document titles and bank details printed on invoices. The layout itself is in Invoice design.",
    scope: "Applies to this company, on all PCs.",
    keys: [
      { name: "Invoice title", text: "The heading printed on invoices, in English and in Arabic." },
      { name: "Bank details", text: "Printed on invoices. Check them carefully; customers pay to these details." },
    ],
  },
  ui: {
    summary: "How SJMR looks and opens windows. The label on each part shows who it is for.",
    scope: "This PC only: this computer. Only me: your user, wherever you sign in. Whole company: everybody without an own choice.",
    keys: [{ name: "Save button waits", text: "How long the program keeps the Save button off after a save, so a document is not saved twice." }],
  },
  system: { summary: "Installation, server address and administration tools.", scope: "Applies to this PC and this installation.", keys: [] },
};
