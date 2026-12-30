import { createFileRoute } from "@tanstack/react-router";
import { PurchaseForm } from "@/components/purchase-form";

export const Route = createFileRoute("/_authed/purchase-orders/new")({ component: () => <PurchaseForm kind="po" /> });
