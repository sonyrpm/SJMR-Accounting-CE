/** App identifiers used in backups and browser storage. */
export const APP_ID = "sjmr-accounting";
export const BOOKS_IDB = "sjmr-books";

export function isKnownBackupApp(app: unknown) {
  return String(app || "") === APP_ID;
}
