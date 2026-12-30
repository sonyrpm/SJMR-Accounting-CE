import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui";
import { listMoneyAccounts } from "@/lib/server/ledger";
import { isPdcHoldingAccount } from "@/lib/pdc-accounts";
import { isPdcMoneyMethod, moneyChoices, type MoneyChoice } from "@/lib/money-options";

export function useMoneyAccounts() {
  return useQuery({ queryKey: ["coa", "money"], queryFn: () => listMoneyAccounts() });
}

export function moneyOptions(
  rows: MoneyChoice[] | undefined,
  method: string,
) {
  return moneyChoices(rows, method);
}

export function MoneySelect({
  method,
  value,
  onChange,
}: {
  method: string;
  value: string;
  onChange: (code: string) => void;
}) {
  const money = useMoneyAccounts();
  const options = moneyOptions(money.data, method);
  const pdc = isPdcMoneyMethod(method);
  const holdings = pdc ? options.filter((row) => isPdcHoldingAccount(row)) : [];
  const rest = pdc ? options.filter((row) => !isPdcHoldingAccount(row)) : options;
  const option = (row: MoneyChoice) => (
    <option key={row.code} value={row.code}>{row.code} {row.name}</option>
  );
  return (
    <Select value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Choose an account</option>
      {value && !options.some((row) => row.code === value) ? <option value={value}>{value}</option> : null}
      {pdc ? (
        <>
          {holdings.length ? <optgroup label="PDC holding account">{holdings.map(option)}</optgroup> : null}
          {rest.length ? <optgroup label="Cash and bank (not posted until cleared)">{rest.map(option)}</optgroup> : null}
        </>
      ) : options.map(option)}
    </Select>
  );
}
