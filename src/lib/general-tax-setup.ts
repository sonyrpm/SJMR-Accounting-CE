/**
 * Fix 639: writes the tax setup of a General company (any country) into its books. Used when the company is created (companies.ts,
 * window SQL of the new company) and by Settings (server/general-tax.ts). Never touches a UAE or India company.
 * Rules: saved documents are never changed. Switching the tax off only stops new documents from getting tax; switching it on (or a new
 * usual rate) adds a rate to the list and makes it the default, old rates stay so saved documents keep theirs.
 */
import type { Sql } from "./db.ts";
import { nid } from "./ids.ts";
import { generalRateName, parseGeneralTax, partAccountsOf, withholdingAccountsOf, type GeneralTax } from "./tax/packs/gen/profile.ts";
import type { CheckedRate } from "./general-tax-form.ts";

export const GENERAL_COUNTRY_LOCKED = "The country name and code of a General company are fixed when it is created.";

async function ensureRateTable(sql: Sql) {
  const { ensureTaxRates } = await import("./tax-schema.ts");
  await ensureTaxRates(sql);
}

/** The company's General setup as saved (default = tax off). */
export async function readGeneralSetup(sql: Sql): Promise<{ regime: string; value: GeneralTax; saved: boolean }> {
  const rows = await sql
    .query<{ r: string | null; g: string | null }>("select to_jsonb(s) ->> 'tax_regime' as r, to_jsonb(s) ->> 'general_tax' as g from settings s where id = 'company'")
    .catch(() => []);
  const regime = String(rows[0]?.r || "").trim().toUpperCase();
  return { regime, value: parseGeneralTax(rows[0]?.g), saved: Boolean(String(rows[0]?.g || "").trim()) };
}

/**
 * Fix 640 / 648: the accounts of the parts (2 and 3) and of the extra taxes (Fix 647), each the administrator's choice or the default.
 * A missing account is added (named after its part or tax). An existing account is used only when it already is a tax account of the
 * right kind (type and report group); anything else (a loan, a bank ...) is refused and never renamed or changed.
 */
async function ensureTaxAccounts(sql: Sql, value: GeneralTax) {
  const wanted: Array<{ code: string; type: "LIABILITY" | "ASSET"; group: string; name: string; what: string; keepName?: boolean }> = [];
  if (value.taxOn && value.parts.length >= 2) partAccountsOf(value).forEach((codes, i) => {
    const part = value.parts[i];
    wanted.push(
      { code: codes.output, type: "LIABILITY", group: "liability.current.tax", name: `Output ${value.taxName} - ${part.name}`, what: `the output account of part ${part.name}` },
      { code: codes.input, type: "ASSET", group: "asset.current.tax", name: `Input ${value.taxName} - ${part.name} (recoverable)`, what: `the input account of part ${part.name}` },
    );
  });
  for (const x of value.extras) {
    wanted.push(
      { code: x.output, type: "LIABILITY", group: "liability.current.tax", name: `Output ${x.name}`, what: `the output account of ${x.name}` },
      { code: x.input, type: "ASSET", group: "asset.current.tax", name: `Input ${x.name} (recoverable)`, what: `the input account of ${x.name}` },
    );
  }
  // Fix 957: taxes kept back from a payment, only the side they are used on
  for (const a of withholdingAccountsOf(value.withholding ?? [])) {
    wanted.push({ code: a.code, type: a.side === "input" ? "ASSET" : "LIABILITY", group: a.side === "input" ? "asset.current.tax" : "liability.current.tax", name: a.what, what: a.what });
  }
  // Fix 958: the account the tax of a sent return stays on until it is paid
  if (value.taxReturn) wanted.push({ code: value.taxReturn.account, type: "LIABILITY", group: "liability.current.tax", name: "Tax payable (net)", what: "the tax to pay", keepName: true });
  for (const w of wanted) {
    const found = await sql.query<{ type: string; name: string; report_group: string | null }>("select type, name, report_group from accounts where code = $1", [w.code]);
    // Fix 642 / 648: an account that is not already a tax account of this kind is never taken over (its name, group and postings stay)
    if (found[0] && (String(found[0].type).toUpperCase() !== w.type || String(found[0].report_group || "") !== w.group)) {
      throw new Error(
        `Account ${w.code} (${String(found[0].name || "").trim() || "no name"}) is already used for something else. ` +
          `Choose another account code for ${w.what} in the tax setup (a new code is added as a tax account), or give that account another code in the Chart of accounts.`,
      );
    }
    if (found[0]) {
      await sql.query("update accounts set name = $1, is_active = true where code = $2", [w.keepName ? found[0].name : w.name, w.code]);
    } else {
      await sql.query("insert into accounts (id, code, name, type, is_system, is_active, report_group) values ($1, $2, $3, $4, true, true, $5)", [nid(), w.code, w.name, w.type, w.group]);
    }
  }
}

/** Documents (heads and lines) that point to this rate. */
export async function rateDocuments(sql: Sql, id: string): Promise<number> {
  let n = 0;
  for (const [head, line, fk] of [["invoices", "invoice_items", "invoice_id"], ["proformas", "proforma_items", "proforma_id"], ["quotations", "quotation_items", "quotation_id"], ["purchases", "purchase_items", "purchase_id"], ["purchase_orders", "purchase_order_items", "po_id"]]) {
    const own = head === "purchase_orders" ? "" : `select id from ${head} where tax_rate_id = $1 union `;
    const rows = await sql.query<{ n: number }>(`select count(*)::int as n from (${own}select ${fk} from ${line} where tax_rate_id = $1) used`, [id]);
    n += Number(rows[0]?.n || 0);
  }
  return n;
}

/**
 * Fix 954: writes the one rate list of the tax setup screen (checked before: general-tax-form.ts checkRateList). The usual rate becomes
 * the default. A rate taken out of the list is deleted, or only switched off when a saved document uses it.
 */
async function writeRateList(sql: Sql, list: CheckedRate[], removed: string[]) {
  const names = new Map((await sql.query<{ id: string; name: string }>("select id, name from tax_rates")).map((r) => [String(r.id), String(r.name)]));
  const gone = new Set(removed.filter((id) => names.has(id)));
  // the same name typed again as a new rate: it is that rate, changed (its documents keep pointing to it)
  const rows = list.map((r) => {
    const old = r.id ? undefined : [...gone].find((id) => names.get(id)?.trim().toLowerCase() === r.name.toLowerCase());
    if (old) gone.delete(old);
    return { ...r, id: r.id || old || nid(), isNew: !r.id && !old };
  });
  const off = new Set<string>();
  for (const id of gone) {
    if (await rateDocuments(sql, id)) {
      off.add(names.get(id)!.trim().toLowerCase());
      await sql.query("update tax_rates set is_active = false, is_default = false, updated_at = now() where id = $1", [id]);
    } else await sql.query("delete from tax_rates where id = $1", [id]);
  }
  const taken = rows.find((r) => off.has(r.name.toLowerCase()));
  if (taken) throw new Error(`The rate ${taken.name} is switched off because saved documents use it. Give the other rate another name.`);
  // two rates may swap their names: names are unique in the table, so changed names leave first
  for (const r of rows) if (!r.isNew && names.get(r.id) !== r.name) await sql.query("update tax_rates set name = $1 where id = $2", [`~${r.id}`, r.id]);
  await sql.query("update tax_rates set is_default = false where is_default = true");
  for (const r of rows) {
    if (r.isNew) await sql.query("insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1, $2, $3, 'Other', false, true)", [r.id, r.name, r.rate]);
    await sql.query(
      `update tax_rates set name = $1, rate = $2, is_default = $3, is_active = $4, code = $5, label = $6, category = $7, scope = $8, authority = $9, exempt_reason = $10,
              valid_from = $11, valid_to = $12, updated_at = now() where id = $13`,
      [r.name, r.rate, r.usual, r.active, r.code, r.label || null, r.category, r.scope, r.authority || null, r.exemptReason || null, r.validFrom || null, r.validTo || null, r.id],
    );
  }
}

/**
 * Writes the setup. `rates` (Fix 954) = the whole rate list of the setup screen with the rates taken out of it; without it the usual
 * rate and the more rates of the setup join the list, as at company creation. `creating`: the company is new, so any rate already in
 * its list (a UAE seed written before its country was known) is removed first. Returns the setup that was saved.
 */
export async function writeGeneralSetup(sql: Sql, value: GeneralTax, opts: { creating: boolean; rates?: { list: CheckedRate[]; removed: string[] } }): Promise<GeneralTax> {
  const now = await readGeneralSetup(sql);
  if (now.regime !== "GEN") throw new Error("This is not a General company.");
  if (!opts.creating && now.saved && (now.value.countryName !== value.countryName || now.value.countryCode !== value.countryCode)) {
    throw new Error(GENERAL_COUNTRY_LOCKED);
  }
  await sql.query("alter table settings add column if not exists general_tax text").catch(() => undefined);
  await ensureRateTable(sql);
  if (opts.creating) {
    await sql.query("delete from tax_rates");
    // Fix 641: the UAE emirates written before the country was known are not places of a General company (it has no place of supply)
    await sql.query("delete from places_of_supply").catch(() => undefined);
    await sql.query("update settings set place_of_supply = false where id = 'company'").catch(() => undefined);
  }
  if (value.taxOn && opts.rates) {
    await writeRateList(sql, opts.rates.list, opts.rates.removed);
  } else if (value.taxOn) {
    const pct = value.defaultRatePct;
    const same = await sql.query<{ id: string }>("select id from tax_rates where abs(rate - $1) < 0.00001 and rate > 0 order by created_at limit 1", [pct]);
    const id = same[0]?.id || nid();
    if (!same[0]) {
      await sql.query("insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1, $2, $3, 'Other', false, true)", [id, generalRateName(value.taxName, pct), pct]);
    }
    await sql.query("update tax_rates set is_default = (id = $1), is_active = case when id = $1 then true else is_active end, updated_at = now()", [id]);
    const zero = await sql.query<{ n: number }>("select count(*)::int as n from tax_rates where rate = 0");
    if (!Number(zero[0]?.n || 0)) {
      await sql.query("insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1, 'Exempt', 0, 'Other', false, true), ($2, $3, 0, 'Other', false, true)", [nid(), nid(), `${value.taxName} 0%`]);
    }
    // Fix 643: the more rates of the setup join the rate list (a rate of that percentage already there is only switched on again)
    for (const r of value.rates) {
      const found = await sql.query<{ id: string }>("select id from tax_rates where abs(rate - $1) < 0.00001 order by is_active desc, created_at limit 1", [r.pct]);
      if (found[0]) {
        await sql.query("update tax_rates set is_active = true, updated_at = now() where id = $1", [found[0].id]);
      } else {
        await sql.query("insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1, $2, $3, 'Other', false, true)", [nid(), r.name || generalRateName(value.taxName, r.pct), r.pct]);
      }
    }
  } else {
    await sql.query("update tax_rates set is_default = false, updated_at = now() where is_default = true");
  }
  if (value.taxReturn || value.withholding?.length || (value.taxOn && (value.parts.length >= 2 || value.extras.length))) await ensureTaxAccounts(sql, value);
  await sql.query("update settings set general_tax = $1, vat_rate = $2 where id = 'company'", [JSON.stringify(value), value.taxOn ? value.defaultRatePct : 0]);
  return value;
}
