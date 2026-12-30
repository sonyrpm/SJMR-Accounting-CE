"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const isClient = process.argv.includes("--sjmr-client");
// Role comes from the main-process window registry via additionalArguments.
// It survives navigation, refresh and the login screen. It does not grant access.
const role = process.argv.includes("--sjmr-child-window")
  ? "child"
  : process.argv.includes("--sjmr-main-window")
    ? "main"
    : "browser";

function markChildDocument() {
  try {
    if (role === "child" && document.documentElement) {
      document.documentElement.setAttribute("data-sjmr-child", "1");
    }
  } catch {
    /* the page script sets the same attribute from sjmrOffice.role */
  }
}

markChildDocument();
document.addEventListener("DOMContentLoaded", markChildDocument);

function invoke(channel, arg, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The desktop did not answer in time. Try again."));
    }, ms);
    const job = arg === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, arg);
    job.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function vpnInvoke(channel, arg, ms) {
  return invoke(channel, arg, ms).catch(error => ({ ok: false, error: error?.message || "The desktop action did not finish. Try again." }));
}

let windowHidden = false;
const windowVisibilityListeners = new Set();
ipcRenderer.on("sjmr-window-hidden", (_event, hidden) => {
  if (typeof hidden !== "boolean" || hidden === windowHidden) return;
  windowHidden = hidden;
  for (const notify of windowVisibilityListeners) notify();
});

contextBridge.exposeInMainWorld("sjmrOffice", {
  isClient,
  role,
  isWindowHidden: () => windowHidden,
  startMaximized: {
    read: () => invoke("sjmr-start-maximized", undefined, 5000),
    save: (enabled) => invoke("sjmr-start-maximized", enabled, 5000),
  },
  onWindowVisibility: (notify) => {
    windowVisibilityListeners.add(notify);
    return () => { windowVisibilityListeners.delete(notify); };
  },
  changeServer: () => invoke("sjmr-office-setup", undefined, 15000),
  // Fix 307: run this PC as a client and back (books on this PC stay as they are)
  mode: {
    status: () => vpnInvoke("sjmr-mode-status", undefined, 8000),
    switchTo: (input) => vpnInvoke("sjmr-mode-switch", input || {}, 120000),
    setSwitch: (on) => vpnInvoke("sjmr-mode-switch-set", on === true, 8000),
  },
  saveServer: (url) => invoke("sjmr-office-save", url, 15000),
  testServer: (url) => invoke("sjmr-office-test", url, 15000),
  hostPdfToken: () => invoke("sjmr-host-pdf-token", undefined, 5000).then((value) => (typeof value === "string" ? value : "")).catch(() => ""),
  printCheque: (opts) => invoke("sjmr-print-cheque", opts, 60000),
  listPrinters: () => invoke("sjmr-list-printers", undefined, 15000),
  openWindow: (payload) => invoke("sjmr-open-window", payload, 15000),
  confirmClose: () => invoke("sjmr-confirm-close", undefined, 5000),
  minimizeAll: () => invoke("sjmr-minimize-all", undefined, 5000),
  pickPackageFile: () => invoke("sjmr-pick-package-file", undefined, 600000),
  resourceStatus: () => invoke("sjmr-resource-status", undefined, 5000),
  vpn: {
    getStatus: () => invoke("sjmr-vpn-status", undefined, 10000),
    getSettings: () => invoke("sjmr-vpn-settings", undefined, 10000),
    saveSettings: (input) => vpnInvoke("sjmr-vpn-save-settings", input, 10000),
    getDevConfig: (pin) => invoke("sjmr-vpn-dev-config", pin, 15000),
    saveDevConfig: (cfg) => invoke("sjmr-vpn-save-dev", cfg, 15000),
    testCredentials: (pin) => invoke("sjmr-vpn-test", pin, 20000),
    clearCredentials: (pin) => invoke("sjmr-vpn-clear", pin, 15000),
    createInvite: (opts) => vpnInvoke("sjmr-vpn-invite", opts, 20000),
    revokeInvites: (pin, sessionId) => vpnInvoke("sjmr-vpn-revoke", typeof pin === "object" ? pin : { pin, sessionId }, 20000),
    joinWithInvite: (code) => invoke("sjmr-vpn-join", code, 70000),
    setEnabled: (input) => vpnInvoke("sjmr-vpn-set-enabled", input, 20000),
    connectSaved: () => invoke("sjmr-vpn-connect-saved", undefined, 70000),
    localOn: (sessionId) => vpnInvoke("sjmr-vpn-local-on", { sessionId }, 70000),
    localOff: (sessionId) => vpnInvoke("sjmr-vpn-local-off", { sessionId }, 20000),
    localSettings: (input) => vpnInvoke("sjmr-vpn-local-settings", input || {}, 10000),
    openFiles: () => {
      let sessionId;
      try {
        sessionId = sessionStorage.getItem("sjmr.net-session") || localStorage.getItem("sjmr.net-session") || "";
      } catch {
        sessionId = "";
      }
      return invoke("sjmr-open-files", { sessionId }, 15000);
    },
    filesAdmin: (input) => invoke("sjmr-files-admin", input || {}, 10000),
    saveShare: (input) => vpnInvoke("sjmr-files-share", input, 15000),
    saveAccount: (input) => vpnInvoke("sjmr-files-account", input, 15000),
    deleteShare: (input) => vpnInvoke("sjmr-files-delete-share", input, 15000),
    deleteAccount: (input) => vpnInvoke("sjmr-files-delete-account", input, 15000),
    pickFolder: (input) => vpnInvoke("sjmr-files-pick-folder", input, 60000),
    filesAudit: (input) => vpnInvoke("sjmr-files-audit", input, 15000),
    getSmb: () => invoke("sjmr-smb-status", undefined, 10000),
    applySmb: (input) => vpnInvoke("sjmr-smb-apply", input, 120000),
    disableSmb: (input) => vpnInvoke("sjmr-smb-disable", input, 120000),
    confirmSmb: (input) => vpnInvoke("sjmr-smb-confirm", input, 15000),
    cancelSmb: (input) => vpnInvoke("sjmr-smb-cancel", input, 15000),
    saveSmbUser: (input) => vpnInvoke("sjmr-smb-user-save", input, 15000),
    deleteSmbUser: (input) => vpnInvoke("sjmr-smb-user-delete", input, 15000),
    openSharedFolder: (sessionId) => vpnInvoke("sjmr-smb-open-folder", { sessionId }, 15000),
    openExplorer: (unc) => vpnInvoke("sjmr-smb-open-unc", { unc }, 15000),
    addDevice: (input) => vpnInvoke("sjmr-vpn-add-device", input, 20000),
    setSubnetRoutes: (input) => vpnInvoke("sjmr-vpn-subnet-routes", input, 15000),
    setForwarder: (input) => vpnInvoke("sjmr-vpn-forwarder", input, 15000),
    printerLane: (input) => vpnInvoke("sjmr-vpn-printer", input || {}, 15000),
    winLan: (input) => vpnInvoke("sjmr-winlan", input || {}, 90000),
    winNet: (input) => vpnInvoke("sjmr-winnet", input || {}, 300000),
    checkDevice: (input) => vpnInvoke("sjmr-vpn-check-device", input, 20000),
    lockStatus: (input) => invoke("sjmr-vpn-lock-status", input || {}, 35000),
    lockSign: (input) => vpnInvoke("sjmr-vpn-lock-sign", input, 35000),
    lockAdd: (input) => vpnInvoke("sjmr-vpn-lock-add", input, 35000),
    setAutoSign: (input) => vpnInvoke("sjmr-vpn-lock-autosign", input, 15000),
  },
  license: {
    status: () => invoke("sjmr-license-status", undefined, 10000),
    activate: (key) => invoke("sjmr-license-activate", { key }, 20000),
    startTrial: () => invoke("sjmr-license-trial", undefined, 20000),
    askActivation: (info) => invoke("sjmr-activation-ask", info || {}, 20000),
    activationStatus: () => invoke("sjmr-activation-status", undefined, 20000),
    refresh: () => invoke("sjmr-license-refresh", undefined, 20000),
    release: () => invoke("sjmr-license-release", undefined, 20000),
    importFile: () => invoke("sjmr-license-import-file", undefined, 60000),
  },
  onCloseRequested: (cb) => {
    const listener = () => cb();
    ipcRenderer.on("sjmr-request-close", listener);
    return () => ipcRenderer.removeListener("sjmr-request-close", listener);
  },
});
