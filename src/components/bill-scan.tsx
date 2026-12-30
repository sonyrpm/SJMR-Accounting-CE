// Community Edition: bill scanning is part of the paid edition, so the scan button never shows.
import type { BillScanDraft } from "@/lib/bill-scan";

export function BillScanButton(_props: { target: "purchase" | "expense"; disabled?: boolean; onApply: (draft: BillScanDraft) => void | Promise<void> }) {
  return null;
}
