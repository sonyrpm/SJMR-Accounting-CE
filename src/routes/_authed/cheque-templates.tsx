import { createFileRoute } from "@tanstack/react-router";
import { ChequeWriter } from "@/components/cheque-writer";

export const Route = createFileRoute("/_authed/cheque-templates")({ component: ChequeWriter });
