/** Additive company schema; manufacturing starts disabled and never seeds stock. */
export const MANUFACTURING_STATEMENTS = [
  "alter table settings add column if not exists manufacturing_enabled boolean not null default false",
  "alter table settings add column if not exists manufacturing_seq integer not null default 1",
  "alter table items add column if not exists is_assembly boolean not null default false",
  `create table if not exists manufacturing_boms (
    id text primary key, item_id text not null references items(id), name text not null,
    version integer not null, status text not null check(status in ('DRAFT','APPROVED','RETIRED')),
    created_by text not null, approved_by text, created_at timestamptz not null default now(),
    unique(item_id, version)
  )`,
  `create table if not exists manufacturing_bom_lines (
    id text primary key, bom_id text not null references manufacturing_boms(id),
    item_id text not null references items(id), quantity double precision not null check(quantity > 0),
    unit text not null, unique(bom_id,item_id)
  )`,
  `create table if not exists manufacturing_operations (
    id text primary key, request_id text not null unique, fingerprint text not null,
    number text unique, kind text not null check(kind in ('BUILD','UNBUILD')),
    status text not null check(status in ('DRAFT','POSTED','REVERSED')),
    version integer not null default 1, operation_date date not null,
    item_id text not null references items(id), quantity integer not null check(quantity > 0),
    bom_id text not null references manufacturing_boms(id), source_build_id text,
    quotation_id text, reference text not null default '', supervisor text not null default '',
    reason text not null default '', cost double precision not null default 0,
    recovered_cost double precision not null default 0, loss double precision not null default 0,
    loss_account text not null default '', journal_id text, snapshot jsonb not null default '{}',
    created_by text not null, created_at timestamptz not null default now(), posted_at timestamptz,
    reversed_by text, reversed_at timestamptz, reversal_reason text
  )`,
  `create table if not exists manufacturing_operation_lines (
    id text primary key, operation_id text not null references manufacturing_operations(id),
    item_id text not null references items(id), quantity double precision not null,
    unit text not null, cost double precision not null, unique(operation_id,item_id)
  )`,
];
/** @param {{query: (text:string, params?:unknown[]) => Promise<unknown>}} sql */
export async function ensureManufacturingTables(sql) {
  for (const statement of MANUFACTURING_STATEMENTS) await sql.query(statement);
}
