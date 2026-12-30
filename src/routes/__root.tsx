import { IphoneFileSheet } from "@/components/iphone-file-sheet";
import { QueryClientProvider } from "@tanstack/react-query";
import { HeadContent, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { makeQueryClient, watchAndroidDashboard } from "@/lib/query";
import appCss from "../styles.css?url";

const APP_NAME = "SJMR Accounting";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: APP_NAME },
      { name: "theme-color", content: "#0c1f2e" },
      {
        name: "description",
        content:
          "Fully offline accounting — invoices, VAT, and double-entry books stored on this computer.",
      },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "SJMR" },
    ],
    links: [
      { rel: "icon", href: "/favicon.ico" },
      { rel: "icon", type: "image/png", href: "/sjmr-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/sjmr-icon-180.png" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: Root,
});

function Root() {
  const [qc] = useState(() => makeQueryClient());
  useEffect(() => watchAndroidDashboard(qc), [qc]);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (import.meta.env.DEV) {
      void navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const r of regs) void r.unregister();
      });
      return;
    }
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return (
    <html lang="en" className="antialiased" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{sessionStorage.removeItem("sjmr-child-window");var desk=window.sjmrOffice&&window.sjmrOffice.role==="child";var cv="";try{cv=(new URLSearchParams(location.search||"").get("child")||"").replace(/^"|"$/g,"")}catch(e){}var child=desk||cv==="1";if(child)document.documentElement.setAttribute("data-sjmr-child","1");else document.documentElement.removeAttribute("data-sjmr-child");if(/SJMRAndroid\\//.test(navigator.userAgent)&&localStorage.getItem("sjmr-client-dark")==="1")document.documentElement.setAttribute("data-sjmr-dark","1");}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <QueryClientProvider client={qc}>
          <Outlet />
          <IphoneFileSheet />
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}
