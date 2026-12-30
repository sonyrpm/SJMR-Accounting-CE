import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { activeCurrency, formatAmount } from "@/lib/amount-format";
import { currencyDisplay, moneyText, type MoneyRole } from "@/lib/currency-display";
import { currencyMarkUrl } from "@/lib/invoice-theme";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number | string, currency = activeCurrency(), role: MoneyRole = "screen"): string {
  const display = currencyDisplay();
  const text = formatAmount(amount, currency || display.currency);
  return moneyText(text, currencyMarkUrl(display.symbol, currency || display.currency), role, display);
}

export function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "";
  const raw = typeof date === "string" ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  const [y, m, d] = raw.split("-");
  if (!y || !m || !d) return String(date);
  return `${d}/${m}/${y}`;
}

export function formatMonthYear(date: Date | string | null | undefined): string {
  if (!date) return "";
  const raw = typeof date === "string" ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  const d = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString("en-GB", { month: "long", year: "numeric" });
}

export function formatDateTime(date: Date | string | null | undefined): string {
  if (!date) return "";
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Calendar date on this computer, not UTC. Used when a new document must be "today" near midnight. */
export function localTodayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function printDescription(name: string, extra?: string | null): string {
  const extraTrim = (extra || "").trim();
  return extraTrim ? `${name} (${extraTrim})` : name;
}

export function downloadText(filename: string, content: string, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadBase64(filename: string, base64: string, mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function csvEscape(value: unknown): string {
  const s = value == null ? "" : String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) lines.push(row.map(csvEscape).join(","));
  return "\uFEFF" + lines.join("\n");
}
