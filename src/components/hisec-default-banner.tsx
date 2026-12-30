import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useApp } from "@/lib/use-app";
import { hiSecDefaultWarning } from "@/lib/server/hi-sec";

/**
 * Community Edition: older companies may still have Hi-Sec PIN 0000. Until the administrator changes it, this banner asks them to.
 * Staff never see it (the server answers { show: false } for them).
 */
export function HiSecDefaultBanner({ onAdminTools = false }: { onAdminTools?: boolean }) {
  const { staff } = useApp();
  const role = String(staff?.role || "").toUpperCase();
  const admin = role === "ADMIN" || role === "SUPERADMIN";
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!admin) return;
    let live = true;
    const check = () => {
      void hiSecDefaultWarning().then((r) => { if (live) setShow(Boolean(r?.show)); }).catch(() => { if (live) setShow(false); });
    };
    check();
    window.addEventListener("sjmr:hisec-changed", check);
    return () => { live = false; window.removeEventListener("sjmr:hisec-changed", check); };
  }, [admin]);
  if (!admin || !show) return null;
  return (
    <div role="alert" data-hisec-default="" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/40 bg-warn-bg px-4 py-2 text-sm text-warn">
      <span>
        <strong>Change the Hi-Sec PIN.</strong> This company still uses the starting PIN 0000, so anyone who knows it can approve a delete.
      </span>
      {onAdminTools ? null : (
        <Link to="/users" search={{ tab: "signin" }} className="font-medium text-primary underline">Change PIN in Users & access</Link>
      )}
    </div>
  );
}
