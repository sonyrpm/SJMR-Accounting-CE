import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { docSavedEvent, editorReady, reduceFetchGate, type DocSavedEvent, type FetchGate } from "@/lib/doc-refresh";

const CHANNEL = "sjmr-doc-saved";

const DETAIL_KEY: Record<string, string> = {
  invoice: "invoice",
  quotation: "quotation",
  proforma: "proforma",
  purchase: "purchase",
  "purchase-order": "po",
  receipt: "receipt",
  "vendor-payment": "vp",
  "credit-note": "credit-note",
  "debit-note": "debit-note",
  journal: "journal",
};

const LIST_KEYS: Record<string, readonly (readonly unknown[])[]> = {
  invoice: [["invoices"], ["invoice-history"], ["unpaid-sales"]],
  quotation: [["quotations"]],
  proforma: [["proformas"]],
  purchase: [["purchases"], ["unpaid-purchases"]],
  "purchase-order": [["pos"]],
  receipt: [["receipts"], ["unpaid-sales"]],
  "vendor-payment": [["vp"], ["unpaid-purchases"]],
  "credit-note": [["credit-notes"], ["unpaid-sales"]],
  "debit-note": [["debit-notes"], ["unpaid-purchases"]],
  journal: [["journals"]],
};

export function detailQueryKey(kind: string, id: string): readonly unknown[] | null {
  const name = DETAIL_KEY[kind];
  return name && id ? [name, id] : null;
}

export function listQueryKeys(kind: string): readonly (readonly unknown[])[] {
  return LIST_KEYS[kind] || [];
}

export function publishDocSaved(event: DocSavedEvent) {
  const payload = docSavedEvent(event);
  if (!payload.kind || !payload.id) return;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(CHANNEL);
      channel.postMessage(payload);
      channel.close();
    } catch {
      /* the open window still reads from the server */
    }
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHANNEL, { detail: payload }));
}

export function subscribeDocSaved(client: QueryClient, company: string) {
  const apply = (payload: DocSavedEvent) => {
    const event = docSavedEvent(payload || { company: "", kind: "", id: "" });
    if (!event.kind || !event.id) return;
    if (event.company && company && event.company !== company) return;
    const detail = detailQueryKey(event.kind, event.id);
    if (detail) void client.invalidateQueries({ queryKey: detail });
    for (const key of listQueryKeys(event.kind)) void client.invalidateQueries({ queryKey: key });
  };
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (message) => apply(message.data as DocSavedEvent);
    } catch {
      channel = null;
    }
  }
  const onWindow = (event: Event) => apply((event as CustomEvent<DocSavedEvent>).detail);
  if (typeof window !== "undefined") window.addEventListener(CHANNEL, onWindow);
  return () => {
    channel?.close();
    if (typeof window !== "undefined") window.removeEventListener(CHANNEL, onWindow);
  };
}

export function useDocSavedRefresh(company: string) {
  const client = useQueryClient();
  useEffect(() => subscribeDocSaved(client, company), [client, company]);
}

export async function storeCommittedDetail(
  client: QueryClient,
  input: { company: string; kind: string; id: string; load: () => Promise<unknown> },
): Promise<boolean> {
  const detailKey = detailQueryKey(input.kind, input.id);
  try {
    const fresh = await input.load();
    if (detailKey) client.setQueryData(detailKey, fresh);
    for (const key of listQueryKeys(input.kind)) void client.invalidateQueries({ queryKey: key });
    publishDocSaved({ company: input.company, kind: input.kind, id: input.id });
    return true;
  } catch {
    if (detailKey) await client.invalidateQueries({ queryKey: detailKey });
    return false;
  }
}

export function useAuthoritativeQuery<T>(id: string, queryKey: readonly unknown[], queryFn: () => Promise<T>) {
  const q = useQuery({
    queryKey,
    queryFn,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const [gate, setGate] = useState<FetchGate>({ started: false, settled: false });
  const seenId = useRef(id);
  useEffect(() => {
    const changed = seenId.current !== id;
    seenId.current = id;
    setGate((prev) => reduceFetchGate(changed ? { started: false, settled: false } : prev, {
      fetching: q.isFetching,
      success: q.isSuccess && Boolean(q.data),
    }));
  }, [id, q.isFetching, q.isSuccess, q.data, q.dataUpdatedAt]);
  return { ...q, editorReady: editorReady(gate, Boolean(q.data)) };
}
