import { partyContactHint } from "@/lib/party-contact";
import { useEffect, useRef, useState } from "react";
import { SearchSelect } from "@/components/search-select";
import { listCustomers, listSuppliers } from "@/lib/server/masters";
import { useApp } from "@/lib/use-app";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import type { Customer, Supplier } from "@/lib/types";

type Kind = "customer" | "vendor";


function codeOf(kind: Kind, row: Customer | Supplier) {
  return kind === "customer" ? (row as Customer).customer_code : (row as Supplier).supplier_code;
}

/**
 * Searchable customer or vendor. Typed text is not a party.
 * A preselected id stays visible even when it is outside the current result page.
 */
export function PartySearch({
  kind,
  value,
  fallbackLabel = "",
  disabled,
  emptyMode,
  onPick,
  onResolved,
}: {
  kind: Kind;
  value: string;
  fallbackLabel?: string;
  disabled?: boolean;
  /** Fix 122: what the list shows before anything is typed: parties with a recent bill, or parties that owe / are owed. */
  emptyMode?: "recent" | "owing";
  onPick: (id: string, row: Customer | Supplier | null) => void;
  onResolved?: (row: Customer | Supplier) => void;
}) {
  const { settings, can } = useApp();
  const smart = partyListsOn(settings, can("partyLists", "view"));
  const [items, setItems] = useState<Array<Customer | Supplier>>([]);
  const [known, setKnown] = useState<Customer | Supplier | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const seq = useRef(0);
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;

  const load = async (id: string, q: string, mode = "") => {
    if (kind === "customer") return listCustomers({ data: { q, limit: 40, id, mode } });
    return listSuppliers({ data: { q, limit: 40, id, mode } });
  };

  useEffect(() => {
    if (!value) return;
    if (known?.id === value) return;
    const token = ++seq.current;
    setSearching(true);
    setSearchError("");
    load(value, "")
      .then((rows) => {
        if (token !== seq.current) return;
        setItems(rows);
        const hit = rows.find((row) => row.id === value) || null;
        if (hit) {
          setKnown(hit);
          onResolvedRef.current?.(hit);
        }
      })
      .catch((err: unknown) => {
        if (token !== seq.current) return;
        setSearchError(err instanceof Error ? err.message : "Could not search");
      })
      .finally(() => {
        if (token === seq.current) setSearching(false);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads again only when the party or its kind changes
  }, [kind, value, known?.id]);

  const search = (q: string) => {
    const token = ++seq.current;
    setSearching(true);
    setSearchError("");
    load(value, q, !q.trim() && emptyMode ? emptyMode : "")
      .then((rows) => {
        if (token !== seq.current) return;
        setItems(rows);
        const hit = value ? rows.find((row) => row.id === value) : undefined;
        if (hit) setKnown(hit);
      })
      .catch((err: unknown) => {
        if (token !== seq.current) return;
        setSearchError(err instanceof Error ? err.message : "Could not search");
      })
      .finally(() => {
        if (token === seq.current) setSearching(false);
      });
  };

  const shown = known && known.id === value ? known.name : fallbackLabel;

  return (
    <SearchSelect
      items={items}
      value={value}
      disabled={disabled}
      displayValue={shown}
      placeholder="Search name, code, phone, city or address"
      getCode={(row) => codeOf(kind, row)}
      getLabel={(row) => row.name}
      getHint={(row) => partyContactHint(row)}
      getMeta={smart ? (row) => `Balance ${balanceText(row.balance)}` : undefined}
      searching={searching}
      searchError={searchError}
      onSearch={search}
      onChange={(id, row) => {
        if (!id) {
          setKnown(null);
          onPick("", null);
          return;
        }
        const picked = row || items.find((item) => item.id === id) || null;
        if (picked) setKnown(picked);
        onPick(id, picked);
      }}
    />
  );
}
