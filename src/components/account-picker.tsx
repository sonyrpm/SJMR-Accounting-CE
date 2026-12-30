import { SearchSelect } from "@/components/search-select";

export type AccountChoice = { code: string; name: string };

export function AccountPicker({
  accounts,
  value,
  onChange,
  placeholder = "Search code or name",
}: {
  accounts: AccountChoice[];
  value: string;
  onChange: (code: string) => void;
  placeholder?: string;
}) {
  const items = accounts.map((account) => ({ id: account.code, ...account }));
  const selected = items.find((account) => account.id === value);
  const choices = selected ? items : value ? [{ id: value, code: value, name: "Saved account" }, ...items] : items;
  return (
    <SearchSelect
      items={choices}
      value={value}
      onChange={(id) => onChange(id)}
      getCode={(account) => account.code}
      getLabel={(account) => `${account.code} · ${account.name}`}
      placeholder={placeholder}
    />
  );
}
