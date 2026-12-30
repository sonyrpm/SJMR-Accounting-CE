/** What the Developer is told before changing or deleting a journal on behalf of a user (plain words; tested). */
export function journalChangePoints(opts: { action: "edit" | "delete"; madeByDocument: boolean }): string[] {
  const verb = opts.action === "delete" ? "deleted" : "replaced";
  const points = [
    `The journal is ${verb}: the original stays in the history as reversed, and ${opts.action === "delete" ? "nothing replaces it" : "a new journal with your lines is posted"}. Account balances, the Trial Balance and every report change at once.`,
  ];
  if (opts.madeByDocument) {
    points.push(
      "This journal was made by an invoice, bill, receipt or note. That document is NOT changed: it keeps its amounts, balance and status, so the document and the accounts will no longer agree. Customer and supplier balances are not moved.",
    );
  }
  points.push("VAT / GST returns, statements and ageing read the journals: check them afterwards. A closed financial year stays locked.");
  points.push("The change is recorded under the name of the user you choose, with the words \"on behalf of\". Choose the user who asked for it.");
  return points;
}
