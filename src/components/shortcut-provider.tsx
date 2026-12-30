import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { peekLocalUserId, subscribeAuth } from "@/lib/local-session";
import {
  comboFromEvent,
  hasDocumentDelete,
  hasDocumentPrint,
  invokeDocumentDelete,
  invokeDocumentPrint,
  isFunctionCombo,
  isTypingTarget,
  readLocalShortcuts,
  shortcutBlocked,
  triggerCurrentSave,
  type ShortcutActionKey,
  type ShortcutMap,
} from "@/lib/shortcuts";
import { extraKeys } from "@/lib/extra-lines";
import { getKeyboardShortcuts } from "@/lib/server/shortcuts";
import { useApp } from "@/lib/use-app";
import { nid } from "@/lib/ids";
import { openAppPath } from "@/lib/doc-window";
import { docWindowKey } from "@/lib/doc-ref";
import { confirmDialogOpen } from "@/lib/dialog-keys";

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const nav = useNavigate();
  const { can } = useApp();
  const [map, setMap] = useState<ShortcutMap>(() => readLocalShortcuts(peekLocalUserId()));
  const mapRef = useRef(map);
  mapRef.current = map;

  useEffect(() => {
    const load = () => {
      const uid = peekLocalUserId();
      setMap(readLocalShortcuts(uid));
      if (!uid) return;
      void getKeyboardShortcuts()
        .then((rows) => {
          setMap(rows);
        })
        .catch(() => undefined);
    };
    load();
    const onCustom = () => setMap(readLocalShortcuts(peekLocalUserId()));
    window.addEventListener("sjmr-shortcuts-changed", onCustom);
    const unsub = subscribeAuth(load);
    return () => {
      window.removeEventListener("sjmr-shortcuts-changed", onCustom);
      unsub();
    };
  }, []);

  useEffect(() => {
    const run = (action: ShortcutActionKey) => {
      if (action === "save") {
        triggerCurrentSave();
        return;
      }
      if (action === "printDocument") {
        invokeDocumentPrint();
        return;
      }
      if (action === "deleteDocument") {
        invokeDocumentDelete();
        return;
      }
      if (action === "backupNow") {
        void import("@/lib/db-manage").then((m) => m.saveBackupToVault(`manual-${nid().slice(0, 8)}`)).catch(() => undefined);
        void nav({ to: "/backup" });
        return;
      }
      const href: Record<ShortcutActionKey, string> = {
        newInvoice: "/invoices/new",
        newPurchase: "/purchases/new",
        listInvoices: "/invoices",
        listPurchases: "/purchases",
        newProforma: "/proformas/new",
        newQuotation: "/quotations/new",
        newPurchaseOrder: "/purchase-orders/new",
        newReceipt: "/receipts/new",
        newPayment: "/vendor-payments/new",
        save: "",
        printDocument: "",
        deleteDocument: "",
        backupNow: "/backup",
        openSettings: "/settings",
        openUsers: "/users",
        openReports: "/reports",
      };
      const to = href[action];
      if (!to) return;
      if (action === "newInvoice" && !can("invoices", "add")) return;
      if (action === "newPurchase" && !can("purchases", "add")) return;
      if (action === "listInvoices" && !can("invoices", "view")) return;
      if (action === "listPurchases" && !can("purchases", "view")) return;
      if (action === "newProforma" && !can("proformas", "add")) return;
      if (action === "newQuotation" && !can("quotations", "add")) return;
      if (action === "newPurchaseOrder" && !can("purchaseOrders", "add")) return;
      if (action === "newReceipt" && !can("receipts", "add")) return;
      if (action === "newPayment" && !can("vendorPayments", "view")) return;
      if (action === "openSettings" && !can("settings", "view")) return;
      if (action === "openUsers" && !can("users", "view")) return;
      if (action.startsWith("new")) {
        const key = docWindowKey(action, "new");
        void openAppPath(to, key, action);
        return;
      }
      void nav({ to: to as "/" });
    };

    const onKey = (e: KeyboardEvent) => {
      if (confirmDialogOpen()) return;
      if (e.repeat) return;
      if (document.body.classList.contains("sjmr-shortcut-listen")) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const entries = Object.entries(mapRef.current) as Array<[ShortcutActionKey, string]>;
      const hit = entries.find(([, v]) => v === combo);
      if (!hit) return;
      const [action] = hit;
      const typing = isTypingTarget(e.target);
      if (typing && !isFunctionCombo(combo) && action !== "save") return;
      if (typing && action === "save" && !combo.includes("ctrl") && !combo.includes("alt") && !isFunctionCombo(combo)) return;
      if (action === "printDocument" || action === "deleteDocument") {
        if (shortcutBlocked(e.target)) return;
        const ready = action === "printDocument" ? hasDocumentPrint() : hasDocumentDelete();
        if (!ready) return;
      }
      e.preventDefault();
      e.stopPropagation();
      run(action);
    };

    const onLineEnter = (e: KeyboardEvent) => {
      if (confirmDialogOpen()) return;
      if (e.key !== "Enter" || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      // Fix 943: the Extra box of a purchase line has several lines; on a PC plain Enter still goes on, on a phone it is a new line
      const extra = t instanceof HTMLTextAreaElement && t.dataset.lineField === "extra" && !extraKeys().touch;
      if (!extra && !(t instanceof HTMLInputElement) && !(t instanceof HTMLSelectElement)) return;
      if (t.closest("[data-search-select]")) return;
      if (t.closest("[data-sales-entry]")) return;
      const row = t.closest("[data-line-id], .doc-lines tr, [data-line-table] .line-row");
      if (!row) return;
      e.preventDefault();
      const field = t.getAttribute("data-line-field") || "";
      if (field === "qty") {
        const price = row.querySelector<HTMLElement>('[data-line-field="price"]');
        price?.focus();
        if (price instanceof HTMLInputElement) price.select();
        return;
      }
      if (field === "price" || field === "unit") {
        const table = t.closest(".doc-lines, [data-line-table]");
        const rows = table ? [...table.querySelectorAll<HTMLElement>("[data-line-id], tbody tr, .line-row")] : [];
        const idx = rows.indexOf(row as HTMLElement);
        const next = rows[idx + 1];
        if (next) {
          const item = next.querySelector<HTMLElement>('[data-line-field="item"], input');
          item?.focus();
          return;
        }
        const add = document.querySelector<HTMLButtonElement>("[data-add-line]");
        add?.click();
        window.setTimeout(() => {
          const all = table ? [...table.querySelectorAll<HTMLElement>("[data-line-id], tbody tr, .line-row")] : [];
          const last = all.at(-1);
          last?.querySelector<HTMLElement>('[data-line-field="item"], input')?.focus();
        }, 30);
        return;
      }
      const focusables = [...(row as HTMLElement).querySelectorAll<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea[data-line-field='extra']")];
      const i = focusables.indexOf(t);
      const next = focusables[i + 1];
      if (next) {
        next.focus();
        if (next instanceof HTMLInputElement) next.select();
      } else {
        const add = document.querySelector<HTMLButtonElement>("[data-add-line]");
        add?.click();
      }
    };

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onLineEnter, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onLineEnter, true);
    };
  }, [nav, can]);

  return <>{children}</>;
}
