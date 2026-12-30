let saveConfirmOpen = false;

export function transactionSaveMessage(documentName?: string) {
  const name = String(documentName || "").replace(/\s+/g, " ").trim();
  if (!name) return "Do you want to save this transaction?";
  return `Do you want to save this ${name}?`;
}

/** One Yes/No after validation and before the transaction write. No leaves the form unchanged. */
export async function confirmTransactionSave(documentName?: string): Promise<boolean> {
  if (saveConfirmOpen) return false;
  saveConfirmOpen = true;
  try {
    const { confirmChoice } = await import("@/components/confirm-dialog");
    return await confirmChoice(transactionSaveMessage(documentName), {
      title: "Save",
      confirmLabel: "Yes",
      cancelLabel: "No",
    });
  } finally {
    saveConfirmOpen = false;
  }
}

