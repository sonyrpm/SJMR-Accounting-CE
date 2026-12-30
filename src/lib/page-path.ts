// Header bar (Owner 2026-11-03, design 1): the path of the open screen ("Sales › Tax Invoices") and the window title
// ("<Company> - SJMR Accounting", shown in the black Windows title bar, the taskbar and Alt+Tab). Pure rules.

export type PathItem = { name: string; href: string };
export type PathGroup = { title: string; single?: boolean; items: PathItem[] };

/** [group, screen] of the open path, or null when the path is not a menu screen (the header then shows nothing on the left). */
export function pagePath(groups: readonly PathGroup[], pathname: string): [string, string] | null {
  const path = String(pathname || "/");
  let best: { group: PathGroup; item: PathItem } | null = null;
  for (const group of groups) {
    for (const item of group.items) {
      const hit = item.href === "/" ? path === "/" : path === item.href || path.startsWith(`${item.href}/`);
      if (hit && (!best || item.href.length > best.item.href.length)) best = { group, item };
    }
  }
  if (!best) return null;
  return [best.group.single ? "Overview" : best.group.title, best.item.name];
}

/** The window title: the company first, so it is the part that stays visible when Windows cuts a long title. */
export function windowTitle(company: string, appName: string): string {
  const name = String(company || "").trim();
  const app = String(appName || "").trim() || "SJMR Accounting";
  return name ? `${name} - ${app}` : app;
}

/** Initials for the user chip: first letters of up to two words. */
export function initialsOf(name: string): string {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[words.length - 1][0];
  return letters.toUpperCase();
}
