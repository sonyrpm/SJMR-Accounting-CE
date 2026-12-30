import { peekLocalUserId } from "@/lib/local-session";
import { scheduleFolderBackup } from "@/lib/local-backup";
import { assertSuperAdminSession } from "@/lib/super-admin-security";
import { saveQueue } from "@/lib/save-queue";
import { makeFnFactory, type ServerFnMethod } from "@/lib/server-fn-core";
import { callOnMainPc } from "@/lib/server-fn-client";
import { coalesceSave, newSaveRequestId, saveKey } from "@/lib/save-dedupe";
import { announceBooksChanged } from "@/lib/books-changed";
import { filedPeriodWarning } from "@/lib/filed-period";
import { bankDoneOf } from "@/lib/bank-recon";
import { creditAskOf, creditNotSaved } from "@/lib/credit-limit";
import { einvoiceVatAsk, EINVOICE_VAT_BACK, EINVOICE_VAT_NOT_SAVED, EINVOICE_VAT_SAVE, EINVOICE_VAT_TITLE } from "@/lib/einvoice-save-warning";

function needsFolderBackup(name: string, value: unknown): boolean {
  if (name.startsWith("cheque-writer.") && name !== "cheque-writer.saveChequeWriter") return false;
  if (name === "bill-scanning.scanBill" || name === "bill-scanning.saveBillScanning") return false;
  if (name !== "dashboard-tasks.pollDashboardAlerts") return true;
  const alerts = (value as { alerts?: unknown[] } | null)?.alerts;
  return Array.isArray(alerts) && alerts.length > 0;
}

/**
 * Same call shape as TanStack `createServerFn`. In this window a call either runs against this computer's database (the old way)
 * or, when the main PC runs that action itself (Fix 117, see `server-fn-client.ts`), is sent to the main PC and only the result comes back.
 */
export const createLocalFn = makeFnFactory({
  run(info: { name: string; method: ServerFnMethod; serial: boolean }, input, exec) {
    // Plan v3 section 7: a second click on Save while the same save (same action, user and input) is still running gets the first
    // save's answer instead of starting another one. A save that is part of a running save (insideSave) is never merged.
    if (info.method !== "POST" || saveQueue.isNestedNext()) return runLocalFn(info, input, exec);
    let key: string;
    try {
      key = saveKey(info.name, peekLocalUserId() || "", input && typeof input === "object" && "data" in input ? input.data : undefined);
    } catch {
      return runLocalFn(info, input, exec);
    }
    return coalesceSave(key, () => runLocalFn(info, input, exec));
  },
});

function runLocalFn<R>(info: { name: string; method: ServerFnMethod; serial: boolean }, input: { data?: unknown } | undefined, exec: (rawData: unknown, userId: string) => Promise<R>): Promise<R> {
    // Fix 934: a save inside another save (the invoice of a POS bill) hands the credit question to the outer one, which asks and sends all again.
    const nested = info.method === "POST" && saveQueue.isNestedNext();
    // Plan v3 section 7: one request id per press of Save; the filed-period PIN retry and lost-answer resends reuse it.
    const requestId = info.method === "POST" ? newSaveRequestId() : undefined;
    const run = async () => {
      const userId = peekLocalUserId();
      if (!userId) {
        throw new Error("Sign in once on this computer. After that the books stay here, even without internet.");
      }
      await assertSuperAdminSession(userId);
      const raw = input && typeof input === "object" && "data" in input ? input.data : undefined;
      const attempt = async (data: unknown) => {
        const remote = await callOnMainPc(info.name, info.method, data, userId, requestId);
        if (remote.handled) {
          if (info.method === "POST" && needsFolderBackup(info.name, remote.value)) scheduleFolderBackup();
          announceBooksChanged(info.name, info.method);
          return remote.value as never;
        }
        const result = await exec(data, userId);
        if (info.method === "POST" && needsFolderBackup(info.name, result)) scheduleFolderBackup();
        // Fix 694: every open list, balance and dashboard figure re-reads after a successful save (this window and the others).
        announceBooksChanged(info.name, info.method);
        return result;
      };
      let data: unknown = raw;
      // Each answer the user gives sends the same save again; a few rounds at most (PIN, e-invoice VAT, asked again).
      for (let round = 0; ; round += 1) {
        try {
          return await attempt(data);
        } catch (err) {
          if (info.method !== "POST" || !data || typeof data !== "object" || round >= 6) throw err;
          // A document dated in a filed VAT / GST period: show the warning, ask for the Hi-Sec PIN and send the same save again with it.
          const warning = filedPeriodWarning(err);
          if (warning !== null) {
            const { askHiSecPin } = await import("@/lib/hi-sec");
            const pin = await askHiSecPin(warning);
            if (!pin) throw new Error("Not saved. The return for this period was already filed.", { cause: err });
            data = { ...(data as Record<string, unknown>), filedPeriodPin: pin };
            continue;
          }
          // Fix 934: the invoice takes the customer above the credit limit (or has invoices that are too long overdue).
          const credit = creditAskOf(err);
          if (credit) {
            if (nested) throw err;
            const { askCreditLimit } = await import("@/components/credit-limit-dialog");
            const answer = await askCreditLimit(credit);
            if (!answer) throw new Error(creditNotSaved(credit), { cause: err });
            data = { ...(data as Record<string, unknown>), creditLimitOk: { key: credit.key, reason: answer.reason } };
            continue;
          }
          // Fix 935: an entry of a finished bank reconciliation. The PIN allows this one entry on the main PC, then the same save goes again.
          const bank = bankDoneOf(err);
          if (bank) {
            if (nested) throw err;
            const { askHiSecPin } = await import("@/lib/hi-sec");
            const pin = await askHiSecPin(`${bank.text} Changing or deleting it can make that month wrong. Enter the Hi-Sec PIN to go on.`);
            if (!pin) throw new Error(`Not saved. ${bank.text}`, { cause: err });
            const { allowBankChange } = await import("@/lib/server/bank-recon");
            await saveQueue.nested(() => allowBankChange({ data: { voucherId: bank.voucherId, hiSecPin: pin } }));
            continue;
          }
          // Fix 470b: an invoice / credit note that cannot currently generate a compliant e-invoice. Go back (the default) saves
          // nothing; Save without a valid e-invoice sends this exact version again with the one-time confirmation.
          const ask = einvoiceVatAsk(err);
          if (!ask) throw err;
          const { confirmChoice } = await import("@/components/confirm-dialog");
          const go = await confirmChoice(ask.message, { title: EINVOICE_VAT_TITLE, confirmLabel: EINVOICE_VAT_SAVE, cancelLabel: EINVOICE_VAT_BACK, danger: true, safeDefault: true });
          if (!go) throw new Error(EINVOICE_VAT_NOT_SAVED, { cause: err });
          data = { ...(data as Record<string, unknown>), einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } };
        }
      }
    };
    // Saves run one at a time in this window; a save inside another save is marked with insideSave().
    return info.serial ? saveQueue.enqueue(run) : run();
}

