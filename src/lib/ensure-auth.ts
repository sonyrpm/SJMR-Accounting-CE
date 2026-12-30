import type { Sql } from "@/lib/db";
import { COA, type CoaRow } from "@/lib/coa";
import { packSeed, type PackSeed } from "@/lib/tax/seed";
import { nid } from "@/lib/ids";
import { defaultsForRole, stringifyPermissions } from "@/lib/permissions";
import { hashPassword } from "@/lib/password";
import { allModulesOn } from "@/lib/module-flags";
import { isLanSql } from "@/lib/lan-sql";
import { newCompanyDashboard } from "@/lib/dashboard-defaults";

/** Bump when login-path maintenance (payroll tables, ledger columns) changes. */
export const BOOKS_READY_VERSION = 24;

/**
 * Fix 165: the program build that last prepared these books. The prepare steps (schema, repairs, chart) only change when the
 * program changes, so a start with the same build skips them. No build id known (development) = never skip.
 */
export function currentSchemaStamp(): string | null {
  const build = String((globalThis as { __SJMR_BUILD__?: string }).__SJMR_BUILD__ || "").trim();
  return build ? `${build}:${BOOKS_READY_VERSION}` : null;
}

export async function schemaStampMatches(sql: Sql): Promise<boolean> {
  const want = currentSchemaStamp();
  if (!want) return false;
  try {
    const rows = await sql.query<{ schema_stamp: string | null }>("select schema_stamp from settings where id = 'company'");
    return rows[0]?.schema_stamp === want;
  } catch {
    return false;
  }
}

export async function writeSchemaStamp(sql: Sql) {
  const want = currentSchemaStamp();
  if (!want) return;
  try {
    await sql.query("update settings set schema_stamp = $1 where id = 'company'", [want]);
  } catch {
    /* column missing in an old snapshot: the next start prepares again */
  }
}

export async function peekBooksReadyVersion(sql: Sql): Promise<number> {
  try {
    const rows = await sql.query<{ books_ready_version: number }>(
      "select books_ready_version from settings where id = 'company'",
    );
    return Number(rows[0]?.books_ready_version || 0);
  } catch {
    try {
      await sql.query(
        "alter table settings add column if not exists books_ready_version integer not null default 0",
      );
    } catch {
      /* older snapshot */
    }
    return 0;
  }
}

export async function markBooksReady(sql: Sql) {
  try {
    await sql.query("update settings set books_ready_version = $1 where id = 'company'", [BOOKS_READY_VERSION]);
  } catch {
    try {
      await sql.query(
        "alter table settings add column if not exists books_ready_version integer not null default 0",
      );
      await sql.query("update settings set books_ready_version = $1 where id = 'company'", [BOOKS_READY_VERSION]);
    } catch {
      /* ignore */
    }
  }
}

export async function seedCoa(sql: Sql, chart: CoaRow[] = COA) {
  const chunk = 20;
  for (let i = 0; i < chart.length; i += chunk) {
    const part = chart.slice(i, i + chunk);
    const placeholders = part
      .map((_, j) => {
        const b = j * 5;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},true)`;
      })
      .join(",");
    const params: unknown[] = [];
    for (const a of part) params.push(nid(), a.code, a.name, a.type, Boolean(a.isSystem));
    await sql.query(
      `insert into accounts (id, code, name, type, is_system, is_active) values ${placeholders}
       on conflict (code) do nothing`,
      params,
    );
  }
}

export async function ensureLocalAdmin(sql: Sql, opts?: { desktopMain?: boolean }) {
  if (isLanSql(sql) && !opts?.desktopMain) return;
  const existing = await sql.query<{ id: string }>(
    "select id from staff_users where lower(coalesce(username,'')) = 'admin' limit 1",
  );
  if (existing[0]) return;
  const hash = await hashPassword("admin");
  try {
    await sql.query(
      `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active, password_hash, must_change_password)
       values ('staff-local-admin','local-admin','admin','Administrator',null,'ADMIN',$1,true,$2,false)`,
      [stringifyPermissions(defaultsForRole("ADMIN")), hash],
    );
  } catch {
    await sql.query(
      `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active, password_hash)
       values ('staff-local-admin','local-admin','admin','Administrator',null,'ADMIN',$1,true,$2)`,
      [stringifyPermissions(defaultsForRole("ADMIN")), hash],
    );
  }
}

/** A brand-new company of a country other than the default: its own tax rate list replaces the seeded UAE one (no document uses it yet). */
export async function replaceSeededTaxRates(sql: Sql, seed: PackSeed) {
  try {
    await sql.query("delete from tax_rates");
    for (const row of seed.taxRates) {
      await sql.query(
        "insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1,$2,$3,'Other',$4,$5)",
        [row.id, row.name, row.rate, row.isDefault, row.isActive],
      );
    }
  } catch {
    /* the table arrives with the schema; a company of the default country keeps the seed that came with it */
  }
}

/**
 * A company of another country starts with its own places of supply (India: the GST states), not the emirates that the
 * schema step seeds. Only a company row that was just created reaches this, so no document or customer uses a place yet.
 */
export async function replaceSeededPlaces(sql: Sql, seed: PackSeed) {
  try {
    await sql.query("delete from places_of_supply");
    for (const row of seed.places) {
      await sql.query(
        "insert into places_of_supply (id, name, code, is_active, sort_order) values ($1,$2,$3,$4,$5)",
        [row.id, row.name, row.code, row.active !== false, row.sort],
      );
    }
  } catch {
    /* the table arrives with the schema; ensurePlaces seeds an empty table from the company's own country */
  }
}

/**
 * Enough to sign in: company row, chart of accounts, admin user.
 * Does not post demo invoices or run payroll/ledger repair.
 * `regime` is the country of a new company (the Country step); empty is the default country. A regime this version has
 * no seed for is refused, so a company never starts with another country's chart of accounts.
 */
export async function ensureAuthReady(sql: Sql, opts?: { empty?: boolean; regime?: string }): Promise<{ brandNew: boolean }> {
  const existing = await sql.query<{ id: string }>("select id from settings where id = 'company'");
  if (existing[0]) {
    await ensureLocalAdmin(sql);
    return { brandNew: false };
  }

  const seed = packSeed(opts?.regime);
  if (!seed) throw new Error("This country has no chart of accounts in this version of the program.");
  const year = new Date().getFullYear();
  const dashboard = newCompanyDashboard(seed.regime);
  await sql.query(
    `insert into settings (
      id, company_name, company_name_ar, address, phone, email, vat_trn,
      invoice_prefix, proforma_prefix, next_invoice_no, next_proforma_no, next_receipt_no,
      vat_rate, logo_url, stamp_url, signature_url, cash_accounts, currency, software_name,
      software_logo_url, software_icon_url, dashboard_default_layout
    ) values (
      'company',
      'Company',
      '',
      '',
      '',
      '',
      '',
      $1, 'PRO/', 1, 1, 1,
      $2, '/logo-placeholder.png', '/stamp-placeholder.png', '/signature-placeholder.png',
      '', $3, 'SJMR Accounting',
      '/sjmr-icon.png', '/sjmr-icon.png', $4
    )`,
    [`${year}/`, seed.defaultRatePct, seed.currency, dashboard ? JSON.stringify(dashboard) : ""],
  );
  await seedCoa(sql, seed.chart);
  if (seed.regime !== "AE") {
    await replaceSeededTaxRates(sql, seed);
    await replaceSeededPlaces(sql, seed);
  }
  await ensureLocalAdmin(sql);
  return { brandNew: !opts?.empty };
}

/** Only a company row that was just created. Existing books are left alone. */
export async function applyNewCompanyDefaults(sql: Sql) {
  const flags = JSON.stringify(allModulesOn());
  const { freshHeaderPrintOpts } = await import("@/lib/invoice-header");
  const header = JSON.stringify(freshHeaderPrintOpts());
  const steps: { text: string; params?: unknown[] }[] = [
    { text: "update settings set cash_accounts = '' where id = 'company'" },
    { text: "update settings set vendor_payment_prefix = 'PV-' where id = 'company'" },
    { text: "update settings set lan_enabled = false where id = 'company'" },
    { text: "update settings set module_flags = $1 where id = 'company'", params: [flags] },
    { text: "alter table settings add column if not exists hi_sec_pin text" },
    { text: "update settings set coh_enabled = false, coh_xlsx_path = '', coh_cash_sheet = '', coh_pdc_sheet = '' where id = 'company'" },
    { text: "update settings set pdc_alert_days = null where id = 'company'" },
    { text: "update settings set ui_new_window_browser = false, ui_new_window_electron = false, ui_scroll_browser = false, ui_scroll_electron = false, ui_hscroll_browser = false, ui_hscroll_electron = false where id = 'company'" },
    { text: "update settings set price_memory_enabled = true, negative_stock_warn = true, negative_stock_block = false, allow_manual_item_code = false where id = 'company'" },
    // Fix 360: WhatsApp for users follows the licence. It used to start OFF in every new company, so the menu item and the send buttons were
    // hidden in a new (for example India) company although the licence includes the WhatsApp module.
    { text: "update settings set hide_delete_buttons = false, show_import_export = false, wa_user_enabled = true where id = 'company'" },
    // Fix 673: a new company starts with the PAID stamp hidden. Books made earlier keep NULL = the stamp they already show.
    { text: "alter table settings add column if not exists paid_stamp_on boolean" },
    { text: "update settings set paid_stamp_on = false where id = 'company'" },
    { text: "alter table settings add column if not exists stock_valuation_method text" },
    { text: "update settings set stock_valuation_method = 'FIFO' where id = 'company' and coalesce(stock_valuation_method, '') = ''" },
    { text: "update settings set invoice_header_override = true, invoice_header_pt = 10, invoice_header_pad = 2, invoice_table_header_color = '#ffffff', invoice_table_header_text = '#000000', invoice_print_opts = $1 where id = 'company'", params: [header] },
  ];
  for (const step of steps) {
    try {
      await sql.query(step.text, step.params);
    } catch {
      /* column arrives with schema repair; a later open still has the insert defaults */
    }
  }
}
