// Community Edition: there is no licence admin, so no settings arrive from a licence server. Only the local helpers remain.
// The customer's administrator may change the Hi-Sec PIN; VPN configuration and the update popup are paid-edition only.
import path from "node:path";

export const MODULE_NET_KEYS = {
  modYearEnd: "yearEnd",
  modGstReturns: "gstReturns",
  modInventoryAdjustments: "inventoryAdjustments",
  modCompanies: "companies",
  modCloudBackup: "cloudBackup",
  modAuditor: "logs",
  modAdminJournalEdit: "adminJournalEdit",
};

export function nextLan(enabled, wantOn) {
  const on = enabled !== false;
  if (on === wantOn) return { result: "already", enabled: on };
  return { result: "restart-needed", enabled: wantOn };
}

export function nextAutoSignout(current, wantOn, hours) {
  const source = current && typeof current === "object" ? current : {};
  const enabled = source.enabled !== false;
  const kept = Number.isInteger(source.hours) && source.hours >= 1 && source.hours <= 24 ? source.hours : 12;
  if (wantOn && enabled) return { result: "already", autoSignout: { enabled: true, hours: kept } };
  if (wantOn) {
    const next = Number.isInteger(hours) && hours >= 1 && hours <= 24 ? hours : 12;
    return { result: "done", autoSignout: { enabled: true, hours: next } };
  }
  if (!enabled) return { result: "already", autoSignout: { enabled: false, hours: kept } };
  return { result: "done", autoSignout: { enabled: false, hours: kept } };
}

export function uiResult(name, changed) {
  const label = String(name || "").trim();
  const word = changed ? "done" : "already";
  return label ? `${word} (${label})` : word;
}

export function hisecSelfPath(root) {
  return path.join(root, "books", "hisec-self.json");
}

export function readHisecSelfOn(_root) {
  return true;
}

export function vpnConfigSelfPath(root) {
  return path.join(root, "books", "vpn-config-self.json");
}

export function readVpnConfigSelfOn(_root) {
  return false;
}

export function updatePopupPath(root) {
  return path.join(root, "books", "update-popup.json");
}

export function readUpdatePopupOn(_root, _defaultOn = false) {
  return false;
}

export function devRemotePath(root) {
  return path.join(root, "books", "dev-remote.json");
}

export function validDevRemoteIp(_ip) {
  return false;
}

export function validDevRemoteMinutes(_minutes) {
  return false;
}

export function devRemoteStateLabel() {
  return "off";
}

export async function applyNetCmd() {
  return { ok: false, error: "The Community Edition has no licence administrator." };
}
