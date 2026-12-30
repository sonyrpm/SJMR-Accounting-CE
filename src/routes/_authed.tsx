import { Outlet, createFileRoute } from "@tanstack/react-router";
import { Guard } from "@/components/app-shell";

export const Route = createFileRoute("/_authed")({
  component: () => (
    <Guard>
      <Outlet />
    </Guard>
  ),
});
