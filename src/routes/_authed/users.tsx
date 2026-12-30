import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { PeopleTab } from "@/components/users-access/people-tab";
import { RolesTab } from "@/components/users-access/roles-tab";
import { SignInPanel } from "@/components/users-access/signin-panel";
import { HiSecPinCard } from "@/components/users-access/hisec-pin-card";
import { SwitchesTab } from "@/components/users-access/switches-tab";

type AccessTab = "people" | "roles" | "signin" | "switches";
const TABS: { id: AccessTab; label: string }[] = [
  { id: "people", label: "People" },
  { id: "roles", label: "Roles" },
  { id: "signin", label: "Sign-in & PIN" },
  { id: "switches", label: "Company switches" },
];

export const Route = createFileRoute("/_authed/users")({
  // Fix 765: the tab is a search parameter, so Network, Settings and the Developer page can link straight to one of them.
  validateSearch: (s: Record<string, unknown>): { tab?: AccessTab } => ({
    tab: s.tab === "roles" || s.tab === "signin" || s.tab === "switches" || s.tab === "people" ? s.tab : undefined,
  }),
  component: Page,
});

/** Fix 765: Users & access. One area for people, roles, sign-in rules, the delete PIN and the company switches that give people extra powers. */
function Page() {
  const { staff } = useApp();
  const search = Route.useSearch();
  const isAdmin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const [tab, setTab] = useState<AccessTab>(search.tab || "people");
  useEffect(() => {
    if (search.tab) setTab(search.tab);
  }, [search.tab]);
  const visible = TABS.filter((t) => isAdmin || t.id === "people" || t.id === "roles");
  const current = visible.some((t) => t.id === tab) ? tab : "people";

  const select = (id: AccessTab) => {
    setTab(id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", id);
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    } catch {
      /* the address bar is left as it is */
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="font-display text-3xl font-semibold">Users &amp; access</h1>
      </div>
      <div className="flex flex-wrap border-b border-border" role="tablist" aria-label="Users and access">
        {visible.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`ua-tab-${t.id}`}
            aria-selected={current === t.id}
            className={`min-h-11 border-b-[3px] px-4 text-[15px] ${current === t.id ? "border-primary font-semibold text-primary" : "border-transparent text-muted"}`}
            onClick={() => select(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {current === "people" ? <PeopleTab /> : null}
      {current === "roles" ? <RolesTab /> : null}
      {current === "signin" && isAdmin ? (
        <div className="space-y-5">
          <SignInPanel />
          <HiSecPinCard />
        </div>
      ) : null}
      {current === "switches" && isAdmin ? <SwitchesTab /> : null}
      {!isAdmin && (tab === "signin" || tab === "switches") ? <Alert tone="warn">Only the administrator can open this tab.</Alert> : null}
    </div>
  );
}
