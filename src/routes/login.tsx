import { FirstCompanySetup } from "@/components/first-company-setup";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { LoginForm } from "@/components/login-form";
import { DemoHint } from "@/components/demo-hint";
import { PhoneBrowserHint } from "@/components/phone-browser-hint";
import { clearDemoHint } from "@/lib/demo-companies";
import { FirstRunLicence } from "@/components/license-gate";
import { PendingCompanySetup } from "@/components/pending-company";
import { clearLocalUser, enterBooks, peekLocalUser } from "@/lib/local-session";
import { COMPANY_CHANGED_TEXT, restoreNote, restoreRememberedSignIn } from "@/lib/restore-signin";
import { booksAlreadyExist, officeLicense, shouldSeedVirginBooks, showFirstRunGate, type LicenseSnap } from "@/lib/license-status";

export const Route = createFileRoute("/login")({ component: Login });

function Login() {
  const [phase, setPhase] = useState<"check" | "gate" | "form" | "pending" | "setup">("check");
  const [booksExist, setBooksExist] = useState(false);
  const [pendingName, setPendingName] = useState("");
  const [pendingCountry, setPendingCountry] = useState("");
  const [companyChanged, setCompanyChanged] = useState(() => {
    try {
      if (sessionStorage.getItem("sjmr.forced-signout") === "1") {
        const why = sessionStorage.getItem("sjmr.forced-signout-why") || "";
        sessionStorage.removeItem("sjmr.forced-signout");
        sessionStorage.removeItem("sjmr.forced-signout-why");
        return why || "You were signed out by the administrator.";
      }
      if (sessionStorage.getItem("sjmr.company-changed") === "1") {
        sessionStorage.removeItem("sjmr.company-changed");
        return "The company was changed. Sign in again.";
      }
    } catch {
      /* ignore */
    }
    return "";
  });

  const [restoreWhy, setRestoreWhy] = useState("");
  const restoreTried = useRef(false);
  useEffect(() => {
    if (companyChanged) {
      if (restoreTried.current) return;
      restoreTried.current = true;
      clearLocalUser({ quiet: true });
      // Fix 177: the owner switched company from the Companies screen. If this window remembers a live sign-in for the company that
      // is open now (and the main PC confirms it), go straight in; otherwise the normal login form stays.
      if (companyChanged === COMPANY_CHANGED_TEXT) {
        void restoreRememberedSignIn().then((ok) => {
          if (ok) enterBooks();
          else setRestoreWhy(restoreNote());
        });
      }
      return;
    }
    try {
      if (sessionStorage.getItem("sjmr.forced-signout") === "1") {
        const why = sessionStorage.getItem("sjmr.forced-signout-why") || "";
        sessionStorage.removeItem("sjmr.forced-signout");
        sessionStorage.removeItem("sjmr.forced-signout-why");
        setCompanyChanged(why || "You were signed out by the administrator.");
        clearLocalUser();
        return;
      }
      if (sessionStorage.getItem("sjmr.company-changed") === "1") {
        sessionStorage.removeItem("sjmr.company-changed");
        setCompanyChanged("The company was changed. Sign in again.");
        clearLocalUser();
        return;
      }
    } catch {
      /* ignore */
    }
    if (phase === "form" && peekLocalUser()) enterBooks();
  }, [companyChanged, phase]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const office = officeLicense();
      if (!office) {
        if (live) setPhase("form");
        return;
      }
      try {
        const { booksStatus } = await import("@/lib/lan-sql");
        const books = await booksStatus();
        if (books?.firstSetupRequired) {
          if (live) setPhase("setup");
          return;
        }
        if (books?.pending) {
          if (!live) return;
          setPendingName(String(books.companyName || ""));
          setPendingCountry(String(books.country || ""));
          setPhase("pending");
          return;
        }
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
      } catch {
        /* the sign-in form still opens */
      }
      let status: LicenseSnap | null;
      try {
        status = await office.status();
      } catch {
        status = null;
      }
      if (!live) return;
      const state = String(status?.state || "none");
      if (showFirstRunGate({ mainPc: true, state })) {
        try {
          const { booksStatus } = await import("@/lib/lan-sql");
          const books = await booksStatus({ full: true });
          if (live) setBooksExist(booksAlreadyExist(books));
        } catch {
          if (live) setBooksExist(false);
        }
        if (live) setPhase("gate");
        return;
      }
      try {
        const { booksStatus } = await import("@/lib/lan-sql");
        const books = await booksStatus({ full: true });
        if (shouldSeedVirginBooks({ mainPc: true, canPost: status?.canPost === true, books })) {
          const { seedCompanyAfterLicence } = await import("@/lib/license-status");
          await seedCompanyAfterLicence();
        }
      } catch {
        /* the sign-in form still opens */
      }
      if (live) setPhase("form");
    })();
    return () => {
      live = false;
    };
  }, []);

  if (phase === "setup") return <FirstCompanySetup />;
  if (phase === "pending") {
    return (
      <main className="grid min-h-dvh place-items-center bg-bg px-4">
        <PendingCompanySetup name={pendingName} country={pendingCountry} />
      </main>
    );
  }
  if (phase === "gate") return <FirstRunLicence booksExist={booksExist} onSignIn={() => setPhase("form")} />;
  if (phase !== "form") {
    return <main className="grid min-h-dvh place-items-center bg-bg text-sm text-muted">Opening…</main>;
  }
  return <><LoginForm companyChanged={restoreWhy ? `${companyChanged} ${restoreWhy}` : companyChanged} onEntered={() => { clearDemoHint(); enterBooks(); }} /><DemoHint /><PhoneBrowserHint className="fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-md shadow-lg" /></>;
}
