import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Building2, ChevronRight, FileText, HardDrive, Home, Search, ShoppingCart, User, Users } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { officeLicense } from "@/lib/license-status";
import { isModuleEnabled, moduleInLicence } from "@/lib/module-flags";
import { useIsPhone } from "@/components/phone-list";
import { groupOfSlug, groupSlug, visibleSettingsSections, type SettingsEntry, type SettingsGroup, type SettingsSectionId } from "@/lib/settings-navigation";
import { groupSettingsSections, setupSearchResults } from "@/lib/settings-view";
import { noTaxCompany, normalizeRegime } from "@/lib/tax/meta";
import type { useApp } from "@/lib/use-app";

export function settingsEntriesFor({ can, staff, settings }: Pick<ReturnType<typeof useApp>, "can" | "staff" | "settings">) {
  const regime = normalizeRegime(settings?.tax_regime);
  return visibleSettingsSections({
    canView: (module) => can(module, "view"),
    isEnabled: (module) => isModuleEnabled(settings?.module_flags, module),
    role: String(staff?.role || "").toUpperCase(),
    office: Boolean(officeLicense()),
    einvoicing: regime === "IN" || (regime === "AE" && moduleInLicence("einvoiceAE")),
  });
}

const AREA_ICONS: Record<SettingsGroup, typeof Home> = {
  Company: Building2, "Sales & stock": ShoppingCart, "Documents & print": FileText, People: Users, "PC & backup": HardDrive, "My settings": User,
};
/** The three columns of the overview, as in the accepted design. */
const COLUMNS: SettingsGroup[][] = [["Company", "Sales & stock"], ["Documents & print", "People"], ["PC & backup", "My settings"]];

type OpenSection = (id: SettingsSectionId, anchor?: string) => void;

function SettingDestination({ entry, openSection, anchor, children, className, active }: {
  entry: SettingsEntry;
  openSection?: OpenSection;
  anchor?: string;
  children: ReactNode;
  className?: string;
  active?: boolean;
}) {
  const current = active ? "page" : undefined;
  if (entry.path) return <Link to={entry.path} activeOptions={{ includeHash: true }} hash={anchor || entry.hash || ""} className={className} aria-current={current}>{children}</Link>;
  if (openSection) return <button type="button" className={className} aria-current={current} onClick={() => openSection(entry.id, anchor)}>{children}</button>;
  const section = entry.id === "home" ? "" : entry.id;
  return <Link to="/settings" hash={anchor ? `${section}/${anchor}` : section} className={className} aria-current={current}>{children}</Link>;
}

export function SettingsWorkspace({ entries, section, openSection, desktop, homeExtra, children }: {
  entries: SettingsEntry[];
  section: SettingsSectionId;
  openSection?: OpenSection;
  desktop: boolean;
  /** Setup and last changes, on the overview only. */
  homeExtra?: ReactNode;
  children?: ReactNode;
}) {
  const [sectionQuery, setSectionQuery] = useState("");
  const link = useLocation({ select: (location) => location.hash || "" });
  const [area, setArea] = useState<SettingsEntry["group"]>("");
  const search = useRef<HTMLInputElement>(null);
  const phone = useIsPhone();
  const active = entries.find((entry) => entry.id === section);
  const groups = groupSettingsSections(entries).filter(({ group }) => group);
  const admin = entries.some(({ id }) => id === "modules" || id === "companies");
  const results = setupSearchResults(entries, sectionQuery, { desktop, noTax: noTaxCompany(), admin });
  const destinations = (group: string) => groups.find((row) => row.group === group)?.items ?? [];
  const home = section === "home";

  // the way back from a page to its group, also from a page with its own address (/settings#area/documents-print)
  useEffect(() => {
    setArea(link.startsWith("area/") ? groupOfSlug(link.slice(5)) : "");
  }, [link]);
  useEffect(() => {
    const openSearch = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key === "/") {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", openSearch);
    return () => window.removeEventListener("keydown", openSearch);
  }, []);

  const line = (entry: SettingsEntry) => (
    <SettingDestination key={entry.id} entry={entry} openSection={openSection} className="settings-workspace-link">
      <span className="min-w-0"><span className="block font-semibold">{entry.label}</span>{entry.hint ? <span className="block text-xs text-muted">{entry.hint}</span> : null}</span>
      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
    </SettingDestination>
  );
  const groupCard = (group: SettingsGroup) => {
    const items = destinations(group);
    if (!items.length) return null;
    const Icon = AREA_ICONS[group];
    return (
      <section key={group} aria-label={group} className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-1 flex items-center gap-2.5 border-b border-border pb-2.5 text-sm font-semibold"><Icon aria-hidden="true" className="h-4 w-4 text-primary" />{group}</h2>
        {items.map(line)}
      </section>
    );
  };

  return (
    <div className="settings-workspace mx-auto max-w-[1500px]" data-settings-workspace data-settings-overview={home ? "" : undefined}>
      {home ? null : (
        <aside className="no-print hidden min-w-0 self-start rounded-xl border border-border bg-surface p-2 lg:sticky lg:top-2 lg:block lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto">
          <nav aria-label="Settings sections" className="space-y-1" onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a, button")) setSectionQuery("");
          }}>
            {entries.filter(({ id }) => id === "home").map((entry) => (
              <SettingDestination key={entry.id} entry={entry} openSection={openSection} className="settings-workspace-nav">
                <Home aria-hidden="true" className="h-4 w-4 shrink-0" /> Overview
              </SettingDestination>
            ))}
            {groups.map(({ group, items }) => {
              const Icon = AREA_ICONS[group as SettingsGroup] ?? Home;
              const expanded = active?.group === group;
              return (
                <details key={`${group}:${expanded}`} open={expanded} className="settings-workspace-group">
                  <summary><Icon aria-hidden="true" className="h-4 w-4 shrink-0" /> <span>{group}</span><ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" /></summary>
                  <div className="mb-1 grid gap-0.5 border-s border-border ps-1" style={{ marginInlineStart: 15 }}>
                    {items.map((entry) => <SettingDestination key={entry.id} entry={entry} openSection={openSection} active={entry.id === section}
                      className="settings-workspace-nav settings-workspace-subnav">{entry.label}</SettingDestination>)}
                  </div>
                </details>
              );
            })}
          </nav>
        </aside>
      )}
      <div className="min-w-0 space-y-4">
        <header className="no-print space-y-4" data-settings-header>
          {home && !area ? <h1 className="font-display text-3xl font-semibold tracking-tight">Settings</h1> : (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted" aria-label="Settings path">
              {/* on a phone and a small window there is no list beside the page: this is the way back */}
              <Link to="/settings" hash={home ? "" : `area/${groupSlug(active?.group ?? "")}`} className="me-1 inline-flex min-h-10 items-center gap-2 text-base font-semibold text-fg lg:hidden" aria-label={`Back to ${home ? "Settings" : active?.group || "Settings"}`}>
                <ArrowLeft aria-hidden="true" className="h-5 w-5" />{home ? "Settings" : active?.group}
              </Link>
              <span className="hidden flex-wrap items-center gap-1.5 lg:inline-flex">
                <Link to="/settings" hash="" className="font-medium hover:underline">Settings</Link>
                {active?.group ? <><ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /><Link to="/settings" hash={`area/${groupSlug(active.group)}`} className="hover:underline">{active.group}</Link></> : null}
              </span>
            </div>
          )}
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
            <input ref={search} type="search" aria-label="Find a setting" aria-keyshortcuts="Control+/ Meta+/" placeholder={phone ? "Find a setting" : 'Find a setting, for example "menu size" or "employee prefix"'} className="min-h-12 w-full rounded-xl border border-border bg-surface py-2 pe-3 ps-9 text-sm focus-visible:outline-primary"
              value={sectionQuery} onChange={(event) => setSectionQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setSectionQuery(""); }} />
          </div>
          {sectionQuery.trim() ? (
            <section data-settings-search-results className="space-y-2 rounded-xl border border-border bg-surface p-3" aria-label="Settings search results">
              <h2 className="text-sm font-semibold" aria-live="polite">{results.length ? "Search results" : "No matching settings"}</h2>
              <div className="grid gap-1 sm:grid-cols-2" onClick={() => setSectionQuery("")}>
                {results.map((result) => {
                  const entry = entries.find(({ id }) => id === result.section);
                  if (!entry) return null;
                  const where = result.href ? "" : [entry.group, entry.label === result.label ? "" : entry.label].filter(Boolean).join(" › ");
                  const text = <><span><span className="block font-semibold">{result.label}</span>{where ? <span className="text-xs text-muted">{where}</span> : null}</span><ArrowRight aria-hidden="true" className="h-4 w-4 text-primary" /></>;
                  if (result.href) {
                    const [to, query] = result.href.split("?");
                    return <Link key={result.href} to={to} search={Object.fromEntries(new URLSearchParams(query))} className="settings-workspace-link">{text}</Link>;
                  }
                  return <SettingDestination key={`${entry.id}:${result.label}`} entry={entry} openSection={openSection} anchor={result.anchor} className="settings-workspace-link">{text}</SettingDestination>;
                })}
              </div>
            </section>
          ) : null}
        </header>
        {home && !sectionQuery.trim() ? (
          <div className="no-print space-y-4" data-settings-home>
            {area && destinations(area).length ? (
              <section aria-label={area} className="rounded-xl border border-border bg-surface p-4">
                <h1 className="mb-1 border-b border-border pb-2.5 font-display text-xl font-semibold">{area}</h1>
                {destinations(area).map(line)}
              </section>
            ) : phone ? (
              <>
                <nav aria-label="Settings groups" className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
                  {groups.map(({ group, items }) => {
                    const Icon = AREA_ICONS[group as SettingsGroup] ?? Home;
                    return (
                      <Link key={group} to="/settings" hash={`area/${groupSlug(group)}`} className="flex min-h-16 items-center gap-3 py-2.5">
                        <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{group}</span><span className="block truncate text-xs text-muted">{items.map(({ label }) => label).join(", ")}</span></span>
                        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
                      </Link>
                    );
                  })}
                </nav>
                {homeExtra}
              </>
            ) : (
              <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
                {COLUMNS.map((column, index) => (
                  <div key={column[0]} className="min-w-0 space-y-4">
                    {column.map(groupCard)}
                    {index === 1 ? homeExtra : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}
