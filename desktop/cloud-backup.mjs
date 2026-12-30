// Community Edition: Google Drive cloud backup is part of the paid edition. Local backups work as usual.
const OFF = "Cloud backup is part of the paid edition.";
export function resumeFrom() { return 0; }
export function safeCloudMessage() { return OFF; }
export function backupFileInFolders() { return null; }
export function createCloudBackup() {
  const status = () => ({ ok: true, connected: false, enabled: false, available: false, error: OFF });
  return {
    publicStatus: status,
    connect: async () => ({ ok: false, error: OFF }),
    disconnect: () => ({ ok: false, error: OFF }),
    saveSettings: () => ({ ok: false, error: OFF }),
    listFiles: async () => ({ ok: false, error: OFF, files: [] }),
    afterLocal: async () => ({ ok: false, skipped: true, error: OFF }),
    download: async () => ({ ok: false, error: OFF }),
  };
}
