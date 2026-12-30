import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asDate, asNum, asStr, withTx } from "@/lib/app-db";
import { nextAccountCode } from "@/lib/account-kind";
import { ensureStaff, requireModule as requireStaffModule, requireTick, writeAudit } from "@/lib/staff";
import { requireLicenceScreen } from "@/lib/module-flags";
import { requireHiSec } from "@/lib/server/hi-sec";
import { saveAccount, saveJournal } from "@/lib/server/ledger";
import { insideSave } from "@/lib/save-queue";
import { withDocSave } from "@/lib/server/helpers";
import { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL } from "@/lib/journal";
import { isIsoDate } from "@/lib/fixed-asset";
import { money } from "@/lib/money";
import { nid } from "@/lib/ids";
import { balanceAt, checkEntry, duplicateKey, gatherMonth, monthEnd, monthLabel, monthOf, validMonth, buildSheet, type PettyEntry, type PettyLine, type PettyPerson, type PettyDateRange } from "@/lib/petty-cash";
import { pettyFeatures, type PettyOptions } from "@/lib/petty-cash";
import { eraseVouchers, withReversals } from "./expense-entry";
import { pettyAccounts, protectPettyJournal, readOptions, readControl, saveControl, approvalSnapshot, closedPettyRange, pettyApprovalKey, pettyRangeReference, validatePettyRange } from "./petty-controls";
import type { Sql } from "@/lib/db";

const NO_TICK = "You do not have the Petty cash permission. An administrator ticks it in Users.";

function mainPcOnly() {
  if (typeof window !== "undefined") throw new Error("Petty cash needs the main PC's current server commands. Update and start SJMR on the main PC, then reload this page.");
}
async function requirePettyStaff(sql: Sql, userId: string) {
  requireLicenceScreen("expenseEntry", "Expense Entry");
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  requireTick(staff, "pettyCash", NO_TICK);
  return staff;
}
/** The time of day on this PC (the main PC), HH:MM: used when a window sends no time. */
function nowHM() { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function text(value: unknown, max = 500) { return String(value ?? "").trim().slice(0, max); }

type Row = Record<string, unknown>;
function mapPerson(r: Row): PettyPerson & { limit: number; openingVoucher: string } {
  return { limit: asNum(r.float_limit), openingVoucher: asStr(r.opening_voucher), id: asStr(r.id), name: asStr(r.name), opening: asNum(r.opening), openingDate: asDate(r.opening_date).slice(0, 10), active: asBool(r.is_active) };
}
/** Fix 826: the supplier of a linked purchase bill: the name saved with a quick bill, else the supplier's current name. */
function supplierOf(r: Row) {
  if (!asStr(r.purchase_id)) return "";
  try { const snap = r.quick_snapshot ? JSON.parse(asStr(r.quick_snapshot)) : null; if (snap?.name) return asStr(snap.name); } catch { /* an old row without a saved name */ }
  return asStr(r.supplier_name);
}
function mapEntry(r: Row): PettyEntry {
  let lines: PettyLine[];
  try { lines = JSON.parse(asStr(r.lines) || "[]"); } catch { lines = []; }
  return {
    revision:asStr(r.revision),excluded:asStr(r.excluded_reason),id: asStr(r.id), personId: asStr(r.person_id), date: asDate(r.entry_date).slice(0, 10), time: asStr(r.entry_time), billPending: asBool(r.bill_pending), purchaseId: asStr(r.purchase_id), paymentId: asStr(r.payment_id), receiptFile: asStr(r.receipt_file), kind: r.kind === "RETURNED" ? "RETURNED" : asStr(r.kind) === "PAID" ? "PAID" : "RECEIVED",
    description: asStr(r.description), calc: asStr(r.calc), amount: asNum(r.amount), lines: Array.isArray(lines) ? lines : [], fromAccount: asStr(r.from_account), voucherId: asStr(r.voucher_id), jvNo: asStr(r.jv_no), cohSentAt: asStr(r.coh_exported_at), postId: asStr(r.post_id), purchaseBill: asBool(r.purchase_bill), billNumber: asStr(r.bill_number), supplierName: supplierOf(r),
  };
}
/**
 * A month is posted when its journal is live. Fix 789: the journal is made in the Journals screen (reference PETTY-YYYY-MM, filled in by the Petty cash page);
 * a month posted by the earlier automatic post (petty_cash_posts) still counts, and only that one can be undone from here.
 */
async function postedMonth(sql: Sql, month: string): Promise<{ id: string; jvNo: string; viaJournal: boolean } | null> {
  const r = await sql.query<Row>("select id, jv_no from petty_cash_posts where month = $1 and undone_at is null limit 1", [month]);
  if (r[0]) return { id: asStr(r[0].id), jvNo: asStr(r[0].jv_no), viaJournal: false };
  await ensureLiveVoucherColumns(sql);
  const v = await sql.query<Row>(`select v.id, v.jv_no from vouchers v where v.ref_no = $1 and ${LIVE_VOUCHER_SQL} order by v.entry_no desc limit 1`, [`PETTY-${month}`]);
  return v[0] ? { id: asStr(v[0].id), jvNo: asStr(v[0].jv_no), viaJournal: true } : null;
}
// Fix 825: both kinds of post are deleted fully from Petty cash (Delete post).
const POSTED_HOW = (_p: { viaJournal: boolean }) => "Use Delete post in Petty cash to change that month.";
/** The ledger account that holds the petty cash (chosen on the Petty cash page, saved in the company settings). */
async function pettyAccount(sql: Sql, cash: Array<{ code: string; name: string }>) {
  const r = await sql.query<{ petty_cash_account: string | null }>("select petty_cash_account from settings where id = 'company'").catch(() => []);
  const code = asStr(r[0]?.petty_cash_account);
  const hit = cash.find((a) => a.code === code);
  return hit ? { code: hit.code, name: hit.name } : null;
}
async function readPeople(sql: Sql) {
  return (await sql.query<Row>("select * from petty_cash_people order by sort_order, lower(name), id")).map(mapPerson);
}
async function peopleAndEntries(sql: Sql, month:string) {
  const people = await readPeople(sql);
  const entries = (await sql.query<Row>("select e.*,md5(e::text) as revision from petty_cash_entries e where entry_date between $1 and $2 order by entry_date, entry_time, created_at, id",[month+"-01",monthEnd(month)])).map(mapEntry);
  return { people, entries };
}

/** The people with their balances, the expense and cash accounts, the expense groups and the latest posted months. */
export const getPettyCash = createServerFn({ method: "GET", name: "petty-cash.getPettyCash" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requirePettyStaff(sql, context.userId);
    const people = await sql.query<Row>(`select p.*,coalesce(t.net,0) as net, mobile.value as mobile from petty_cash_people p
      left join petty_cash_controls mobile on mobile.id='mobile:'||p.id
      left join (select person_id,sum(case when kind='RECEIVED' then amount else -amount end) as net
        from petty_cash_entries group by person_id) t on t.person_id=p.id order by p.sort_order,lower(p.name),p.id`);
    const accounts = await pettyAccounts(sql);
    const groups = (await sql.query<Row>("select * from expense_entry_groups order by lower(name),id").catch(() => [])).map((g) => ({
      id: asStr(g.id), name: asStr(g.name), rememberAmounts: asBool(g.remember_amounts), items: (() => { try { return JSON.parse(asStr(g.items) || "[]"); } catch { return []; } })() as Array<{ code: string; amount: number; narration: string }>,
    }));
    const posts = (await sql.query<Row>("select * from petty_cash_posts order by month desc, posted_at desc limit 36")).map((p) => ({
      id: asStr(p.id), month: asStr(p.month), jvNo: asStr(p.jv_no), total: asNum(p.total), entries: asNum(p.entries), undone: !!p.undone_at, postedAt: asStr(p.posted_at),
    }));
    const preferred = await sql.query<{ cash_account: string }>("select cash_account from expense_entry_preferences where user_id = $1", [context.userId]).catch(() => []);
    const saved = asStr(preferred[0]?.cash_account);
    const onHand = accounts.cash.find((a) => /cash\s*on\s*hand/i.test(a.name))?.code || "";
    return {
      features: await readOptions(sql),
      people: people.map((p) => ({ ...mapPerson(p), mobile: /^"[1-9]\d{7,14}"$/.test(asStr(p.mobile)) ? asStr(p.mobile).slice(1,-1) : "", balance: money(asNum(p.opening)+asNum(p.net)) })),
      ...accounts, groups, posts, pettyAccount: await pettyAccount(sql, accounts.cash),
      defaultCashAccount: accounts.cash.some((a) => a.code === onHand) ? onHand : accounts.cash.some((a) => a.code === saved) ? saved : "",
    };
  });

/** One person's sheet for one month. */
function reportDates(month: string, range?: PettyDateRange) {
  if (!range) return { from: month + "-01", to: monthEnd(month) };
  if (typeof range.from !== "string" || typeof range.to !== "string" ||
      !isIsoDate(range.from) || !isIsoDate(range.to) || range.from > range.to) {
    throw new Error("Choose valid report dates in chronological order.");
  }
  return range;
}

export const getPettySheet = createServerFn({ method: "GET", name: "petty-cash.getPettySheet" })
  .middleware([authMiddleware])
  .validator((d: { personId: string; month: string; range?: PettyDateRange }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requirePettyStaff(sql, context.userId);
    const month = text(data.month, 7);
    if (!validMonth(month)) throw new Error("Choose a valid month.");
    const { from, to } = reportDates(month, data.range);
    const person = (await sql.query<Row>("select * from petty_cash_people where id = $1", [text(data.personId, 100)])).map(mapPerson)[0];
    if (!person) throw new Error("This person was not found.");
    const entries = (await sql.query<Row>(
      `select e.*, md5(e::text) as revision, coalesce(v.jv_no, posted.jv_no) as jv_no, sup.name as supplier_name, quick.value as quick_snapshot
       from petty_cash_entries e left join vouchers v on v.id = e.voucher_id
       left join vouchers posted on posted.id = e.post_id and posted.ref_no like 'PETTY-RANGE:%'
       left join purchases pb on pb.id = e.purchase_id left join suppliers sup on sup.id = pb.supplier_id
       left join petty_cash_controls quick on quick.id = 'quick:' || e.purchase_id
       where e.person_id = $1 and e.entry_date between $2 and $3
       order by e.entry_date, e.entry_time, e.created_at, e.id`,
      [person.id, from, to],
    )).map(mapEntry);
    const [net] = await sql.query<Row>(`select sum(case when entry_date<$2 then delta else 0 end) as prior,sum(delta) as total
      from (select entry_date,case when kind='RECEIVED' then amount else -amount end as delta from petty_cash_entries where person_id=$1) e`,[person.id,from]);
    const accounts = await pettyAccounts(sql);
    const names = new Map(accounts.spendAccounts.map((a) => [a.code, a.name]));
    const cashNames = new Map(accounts.cash.map((a) => [a.code, a.name]));
    const sheet = buildSheet({...person,opening:money(person.opening+asNum(net.prior))}, entries, month, (c) => names.get(c) || c, (c) => cashNames.get(c) || c, data.range);
    return { person, month, ...sheet, balance: money(person.opening+asNum(net.total)), posted: data.range ? null : await postedMonth(sql, month) };
  });

export const savePettyPerson = createServerFn({ method: "POST", name: "petty-cash.savePettyPerson" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; name: string; mobile?: string; opening?: number; openingDate?: string; active?: boolean }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const name = text(data.name, 80);
    if (!name) throw new Error("Enter the person's name.");
    const mobile = data.mobile;
    if (mobile !== undefined && (typeof mobile !== "string" || (mobile && !/^[1-9]\d{7,14}$/.test(mobile)))) {
      throw new Error("Enter a valid WhatsApp number including the country code.");
    }
    const opening = data.opening === undefined || data.opening === null || (data.opening as unknown) === "" ? 0 : Number(data.opening);
    if (!Number.isFinite(opening) || Math.abs(opening) > 1e12) throw new Error("Enter a valid opening balance.");
    const openingDate = text(data.openingDate, 10);
    if (openingDate && !isIsoDate(openingDate)) throw new Error("Choose a valid opening date.");
    return withTx(sql, async () => {
      const same = await sql.query<Row>("select id from petty_cash_people where lower(trim(name)) = lower($1) and id <> $2", [name, text(data.id, 100)]);
      if (same[0]) throw new Error("A person with this name already exists.");
      if (data.id) {
        const [before] = await sql.query<Row>("select * from petty_cash_people where id=$1 for update", [data.id]);
        if (before?.opening_voucher && (money(opening) !== asNum(before.opening) || openingDate !== asDate(before.opening_date).slice(0,10))) throw new Error("Opening already posted.");
        const r = await sql.query<Row>("update petty_cash_people set name=$2, opening=$3, opening_date=$4, is_active=$5 where id=$1 returning id", [text(data.id, 100), name, money(opening), openingDate || null, data.active !== false]);
        if (!r[0]) throw new Error("This person was not found.");
        if (mobile !== undefined) await saveControl(sql, "mobile:" + asStr(r[0].id), mobile);
        await writeAudit(sql, staff, { action: "PETTY_CASH_PERSON_EDIT", entityType: "PettyCashPerson", entityId: asStr(r[0].id), notes: `Petty cash person ${name} changed. Opening ${money(opening).toFixed(2)}.` });
        return { id: asStr(r[0].id) };
      }
      const id = nid();
      const order = await sql.query<{ n: number }>("select coalesce(max(sort_order),0)+1 as n from petty_cash_people");
      await sql.query("insert into petty_cash_people(id,name,opening,opening_date,is_active,sort_order,created_by) values($1,$2,$3,$4,true,$5,$6)", [id, name, money(opening), openingDate || null, asNum(order[0]?.n), context.userId]);
      if (mobile) await saveControl(sql, "mobile:" + id, mobile);
      await writeAudit(sql, staff, { action: "PETTY_CASH_PERSON_ADD", entityType: "PettyCashPerson", entityId: id, notes: `Petty cash person ${name} added. Opening ${money(opening).toFixed(2)}. Notes only: no company account was changed.` });
      return { id };
    });
  });

export const savePettyAccount = createServerFn({ method: "POST", name: "petty-cash.savePettyAccount" })
  .middleware([authMiddleware])
  .validator((d: { code: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const code = text(data.code, 50);
    const accounts = await pettyAccounts(sql);
    const hit = accounts.cash.find((a) => a.code === code);
    if (!hit) throw new Error("Choose an active cash or bank account for the petty cash.");
    return withTx(sql, async () => {
      await sql.query("update settings set petty_cash_account = $1 where id = 'company'", [code]);
      await writeAudit(sql, staff, { action: "PETTY_CASH_ACCOUNT", entityType: "Settings", entityId: "company", notes: `Petty cash account set to ${hit.code} ${hit.name}.` });
      return { code: hit.code, name: hit.name };
    });
  });

/** Makes the ledger account "Petty cash" (an asset, cash class) when the chart has none, and chooses it. Needs the Accounts add permission too. */
export const createPettyAccount = createServerFn({ method: "POST", name: "petty-cash.createPettyAccount" })
  .middleware([authMiddleware])
  .validator((d: { name?: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const name = text(data.name, 80) || "Petty Cash";
    const used = await sql.query<{ code: string }>("select code from accounts");
    const code = nextAccountCode("cash", used.map((r) => r.code));
    if (!code) throw new Error("No free account code is left in the cash range. Create the account in the chart of accounts and choose it here.");
    return withTx(sql, async () => {
      await insideSave(() => saveAccount({ data: { code, name, type: "ASSET", accountKind: "cash" } }));
      await sql.query("update settings set petty_cash_account = $1 where id = 'company'", [code]);
      await writeAudit(sql, staff, { action: "PETTY_CASH_ACCOUNT", entityType: "Settings", entityId: "company", notes: `Petty cash account ${code} ${name} created and chosen.` });
      return { code, name };
    });
  });

type EntryData = { hiSecPin?: string; revision?:string; confirmed?:boolean; excluded?:string; linkId?:string; createBill?: boolean; receipt?: string; purchaseBill?: boolean; billNumber?: string; id?: string; personId: string; date: string; time?: string; kind: string; description?: string; amount: number; calc?: string; from?: string; lines?: Array<{ code: string; amount: number; calc?: string }>; filedPeriodPin?: string };

/** Money handed to a person moves in the ledger at once: debit the petty cash account, credit the cash or bank account it came from. */
async function postHandover(sql: Sql, args: { returned?: boolean; petty: string; from: string; date: string; amount: number; person: string; entryId: string; filedPeriodPin?: unknown }) {
  const narration = args.returned ? `Cash returned by ${args.person}` : `Cash given to ${args.person}`;
  const saved = await insideSave(() => saveJournal({ data: {
    filedPeriodPin: args.filedPeriodPin,
    date: args.date, refNo: `PETTY-${args.entryId.slice(0, 8)}`, narration,
    lines: [
      { code: args.returned ? args.from : args.petty, debit: args.amount, credit: 0, narration },
      { code: args.returned ? args.petty : args.from, debit: 0, credit: args.amount, narration },
    ],
  } }));
  return { id: saved.id, jvNo: saved.jvNo || "" };
}

export const savePettyEntry = createServerFn({ method: "POST", name: "petty-cash.savePettyEntry" })
  .middleware([authMiddleware])
  .validator((d: EntryData) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const accounts = await pettyAccounts(sql);
    const checked = checkEntry({ personId: data.personId, date: data.date, time: data.time, kind: data.kind, description: data.description || "", amount: data.amount, calc: data.calc, lines: data.lines, from: data.from }, new Set(accounts.spendAccounts.map((a) => a.code)), new Set(accounts.cash.map((a) => a.code)));
    if (!checked.ok) throw new Error(checked.error);
    const v = checked.value;
    const id = text(data.id, 64);
    if (id && !/^[a-zA-Z0-9-]{8,64}$/.test(id)) throw new Error("Open the sheet again and retry.");
    // Fix 819 (owner's choice): editing money given or returned deletes its old journal fully (no reversal), so the Hi-Sec PIN is asked.
    const [prior] = id ? await sql.query<Row>("select voucher_id from petty_cash_entries where id = $1", [id]) : [];
    if (asStr(prior?.voucher_id)) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    return withTx(sql, async () => {
      const person = (await sql.query<Row>("select * from petty_cash_people where id = $1 for update", [text(data.personId, 100)])).map(mapPerson)[0];
      if (!person || !person.active) throw new Error("Choose a person.");
      const posted = await postedMonth(sql, monthOf(v.date));
      if (posted) throw new Error(`${monthLabel(monthOf(v.date))} is already posted (${posted.jvNo}). ${POSTED_HOW(posted)}`);
      const existing = id ? (await sql.query<Row>("select e.*,md5(e::text) as revision from petty_cash_entries e where id = $1 for update", [id])).map(mapEntry)[0] : undefined;
      if (data.revision && existing?.revision!==data.revision) throw new Error("Entry changed. Refresh and review the latest values.");
      const flags=await readOptions(sql);
      const excluded = v.kind==="PAID" ? text(data.excluded ?? existing?.excluded,200) : "";
      if(excluded && (!flags.exclude && excluded!==existing?.excluded || data.purchaseBill || data.createBill || data.linkId)) throw new Error("Check the exclusion and purchase bill options.");
      if(excluded!== (existing?.excluded||"")) await requireStaffModule(sql,context.userId,"journals","add");
      if(flags.duplicates && !data.confirmed && v.kind==="PAID"){
        // Fix 842: the expense accounts count too, so an empty description no longer matches every expense of the same amount.
        const same=(await sql.query<Row>("select id,amount,description,lines from petty_cash_entries where person_id=$1 and entry_date=$2 and amount=$3 and kind='PAID' and id<>$4",[person.id,v.date,v.amount,id])).map(mapEntry);
        const key=duplicateKey(v);
        if(same.some(e=>duplicateKey(e)===key))throw new Error("Possible duplicate. Check the existing expense and confirm if this is a separate payment.");
      }
      if(flags.negative && flags.block) await checkFunds(sql,person,v.date,v.kind==="RECEIVED"?v.amount:-v.amount,id,existing?.date);
      if (existing) {
        if (existing.personId !== person.id) throw new Error("This entry belongs to another person.");
        if (existing.purchaseId) throw new Error("This expense is linked to a purchase bill. Review the bill first.");
        if (existing.postId) throw new Error("This entry is already posted to the accounts. Reverse its posting journal or undo its monthly post first.");
        if (existing.cohSentAt) throw new Error("This entry was already sent to COH Excel, so it cannot be changed here. Correct the Excel row by hand and ask your administrator.");
        const oldPosted = await postedMonth(sql, monthOf(existing.date));
        if (oldPosted) throw new Error(`${monthLabel(monthOf(existing.date))} is already posted (${oldPosted.jvNo}). ${POSTED_HOW(oldPosted)}`);
      }
      const pending = data.createBill === true && v.kind==="PAID" && !existing?.purchaseBill;
      const purchaseBill = !pending && v.kind === "PAID" && (data.purchaseBill ?? existing?.purchaseBill ?? false) === true;
      if ((pending || purchaseBill || data.linkId) && v.kind === "PAID") {
        const expenseCodes = new Set(accounts.expenses.map(account => account.code));
        if (v.lines.some(line => !expenseCodes.has(line.code))) {
          throw new Error("Choose an expense account before creating or linking a purchase bill.");
        }
      }
      let billNumber = pending || purchaseBill ? text(data.billNumber ?? existing?.billNumber, 100) : "";
      let linked:PaidBill|undefined;
      if(data.linkId){
        if(!flags.link || !purchaseBill || data.createBill) throw new Error("Choose an existing paid bill.");
        await requireStaffModule(sql,context.userId,"purchases","view");
        linked=(await paidBills(sql,v.amount,data.linkId))[0];
        if(!linked)throw new Error("That bill is no longer available or does not match this amount.");
        billNumber=linked.number;
      }
      const billNote = purchaseBill ? ` Purchase bill ${billNumber || "(no number)"} excluded from monthly journal.` :
        existing?.purchaseBill ? " Purchase bill exclusion removed." : "";
      let petty: { code: string; name: string } | null = null;
      if (v.kind === "RETURNED" && !(await readOptions(sql)).returns) throw new Error("Enable cash returns first.");
      if (v.kind !== "PAID" || existing?.voucherId) {
        await requireStaffModule(sql, context.userId, "journals", "add");
      }
      if (v.kind !== "PAID") {
        petty = await pettyAccount(sql, accounts.cash);
        if (!petty) throw new Error("Choose the Petty cash account first (at the top of the Petty cash page).");
        if (petty.code === v.from) throw new Error("The money must come from a different account than the Petty cash account.");
      }
      // Fix 819: the earlier handover journal is deleted fully (no reversal kept) before the changed one is posted.
      if (existing?.voucherId) {
        await requireStaffModule(sql, context.userId, "journals", "delete");
        const old = (await sql.query<Row>("select voucher_date from vouchers where id = $1", [existing.voucherId]))[0];
        if (old) {
          await sql.query("update petty_cash_entries set voucher_id = null where id = $1", [existing.id]);
          await eraseVouchers(sql, staff, await withReversals(sql, [existing.voucherId]), `Petty cash entry of ${existing.date} changed: old journal removed.`);
        }
      }
      const entryId = existing?.id || id || nid();
      const handover = petty ? await postHandover(sql, { returned: v.kind === "RETURNED", petty: petty.code, from: v.from, date: v.date, amount: v.amount, person: person.name, entryId, filedPeriodPin: data.filedPeriodPin }) : null;
      let receipt = existing?.receiptFile || "";
      if (data.receipt && v.kind === "PAID") {
        if (!(await readOptions(sql)).receipts) throw new Error("Enable receipts first.");
        receipt = await receiptStore("write",data.receipt);
      }
      async function finishEntry(){
        if(linked || excluded || existing?.excluded){
          await sql.query("update petty_cash_entries set purchase_id=$2,payment_id=$3,excluded_reason=$4 where id=$1",[entryId,linked?.id||null,linked?.payment||null,excluded||null]);
        }
        const [after]=await sql.query<Row>("select * from petty_cash_entries where id=$1",[entryId]);
        return mapEntry(after);
      }
      if (existing) {
        await sql.query("update petty_cash_entries set entry_date=$2, kind=$3, description=$4, calc=$5, amount=$6, lines=$7, from_account=$8, voucher_id=$9, entry_time=coalesce(nullif($10, ''), entry_time), purchase_bill=$11, bill_number=$12, receipt_file=$13, bill_pending=$14, updated_at=now() where id=$1", [existing.id, v.date, v.kind, v.description, v.calc, v.amount, JSON.stringify(v.lines), v.from, handover?.id || null, v.time, purchaseBill, billNumber, receipt, pending]);
        await writeAudit(sql, staff, { action: "PETTY_CASH_ENTRY_EDIT", oldData:existing,newData:await finishEntry(), entityType: "PettyCashEntry", entityId: existing.id, amount: v.amount, notes: `${person.name}: ${v.kind.toLowerCase()} ${v.amount.toFixed(2)} on ${v.date} changed.${billNote}${existing.voucherId ? " The earlier handover journal was deleted fully and a new one posted." : ""}` });
        return { id: existing.id, jvNo: handover?.jvNo || "" };
      }
      await sql.query("insert into petty_cash_entries(id,person_id,entry_date,kind,description,calc,amount,lines,from_account,voucher_id,created_by,entry_time,purchase_bill,bill_number,receipt_file,bill_pending) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)", [entryId, person.id, v.date, v.kind, v.description, v.calc, v.amount, JSON.stringify(v.lines), v.from, handover?.id || null, context.userId, v.time || nowHM(), purchaseBill, billNumber, receipt, pending]);
      await writeAudit(sql, staff, { action: "PETTY_CASH_ENTRY_ADD", newData:await finishEntry(), entityType: "PettyCashEntry", entityId: entryId, amount: v.amount, notes: `${person.name}: ${v.kind.toLowerCase()} ${v.amount.toFixed(2)} on ${v.date}${v.calc ? ` (${v.calc})` : ""}.${v.kind === "RETURNED" ? " Cash returned to manager." : v.kind === "RECEIVED" ? " Journal posted: petty cash account debited, cash account credited." : billNote || " Expense note only: it reaches the accounts when the month is posted."}` });
      return { id: entryId, jvNo: handover?.jvNo || "" };
    });
  });

export const deletePettyEntry = createServerFn({ method: "POST", name: "petty-cash.deletePettyEntry" })
  .middleware([authMiddleware])
  .validator((d: { id: string;revision?:string; excelCorrected?:boolean; reason?:string; hiSecPin?:string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    // Fix 818 (owner's choice): an entry with a journal (money given or returned) is deleted with its journal fully, so the Hi-Sec PIN is always asked for it.
    const [withJournal] = await sql.query<Row>("select voucher_id from petty_cash_entries where id = $1", [text(data.id, 100)]);
    if (data.excelCorrected === true || asStr(withJournal?.voucher_id)) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    return withTx(sql, async () => {
      const row = (await sql.query<Row>("select e.*,md5(e::text) as revision from petty_cash_entries e where id = $1 for update", [text(data.id, 100)])).map(mapEntry)[0];
      if (!row) throw new Error("This entry was not found.");
      if(data.revision && data.revision!==row.revision)throw new Error("Entry changed. Refresh before deleting.");
      const flags=await readOptions(sql);
      if(flags.negative && flags.block && row.kind==="RECEIVED"){
        const [owner]=await sql.query<Row>("select * from petty_cash_people where id=$1 for update",[row.personId]);
        await checkFunds(sql,mapPerson(owner),row.date,0,row.id);
      }
      if (row.purchaseId) throw new Error("Delete the linked purchase bill first.");
      if (row.postId) throw new Error("This entry is already posted to the accounts. Reverse its posting journal or undo its monthly post first.");
      const correction = text(data.reason || "", 300);
      if (row.cohSentAt) {
        if (data.excelCorrected !== true || !data.revision || !row.voucherId || row.kind === "PAID")
          throw new Error("Confirm the matching COH Excel row has been corrected before deleting this entry.");
        if (!["ADMIN","SUPERADMIN"].includes(String(staff.role))) throw new Error("An administrator must correct exported petty cash entries.");
        if (correction.length < 3) throw new Error("Enter a reason for deleting the exported entry.");
      } else if (data.excelCorrected) throw new Error("Export status changed. Refresh before deleting.");
      const posted = await postedMonth(sql, monthOf(row.date));
      if (posted) throw new Error(`${monthLabel(monthOf(row.date))} is already posted (${posted.jvNo}). ${POSTED_HOW(posted)}`);
      let erased = false;
      if (row.voucherId) {
        await requireStaffModule(sql, context.userId, "journals", "delete");
        const old = (await sql.query<Row>("select voucher_date from vouchers where id = $1", [row.voucherId]))[0];
        if (!old && row.cohSentAt) throw new Error("The exported journal could not be found. Review the accounts first.");
        if (old) {
          // Fix 818: no reversal is kept. The entry goes first (the journal may not be erased while an entry still uses it), then the journal and any reversal of it.
          await sql.query("delete from petty_cash_entries where id = $1", [row.id]);
          await eraseVouchers(sql, staff, await withReversals(sql, [row.voucherId]), `Petty cash entry of ${row.date} deleted.`);
          erased = true;
        }
      }
      if (!erased) await sql.query("delete from petty_cash_entries where id = $1", [row.id]);
      await writeAudit(sql, staff, { action: "PETTY_CASH_ENTRY_DELETE",oldData:row, entityType: "PettyCashEntry", entityId: row.id, amount: row.amount, notes: row.cohSentAt ? `COH Excel correction confirmed. Journal ${row.voucherId} deleted fully. Reason: ${correction}` : `Petty cash entry of ${row.date} (${row.amount.toFixed(2)}) deleted.` });
      return { ok: true };
    });
  });

async function monthPlan(sql: Sql, month: string, range?: PettyDateRange) {
  const snapshot = range ? await approvalSnapshot(sql, month, range) : null;
  const { people, entries } = snapshot
    ? { people: await readPeople(sql), entries: snapshot.rows.map(mapEntry) }
    : await peopleAndEntries(sql, month);
  const accounts = await pettyAccounts(sql);
  const gathered = gatherMonth(people, entries, month, range);
  const names = new Map(accounts.spendAccounts.map((a) => [a.code, a.name]));
  const problems: string[] = [];
  for (const r of gathered.rows) if (!names.has(r.code)) problems.push(`Account ${r.code} cannot receive petty cash postings. Choose another account on those lines first.`);
  const spending = entries.filter(e => e.kind === "PAID" && !e.postId);
  return { people, gathered, names, accounts, problems, spending, snapshot };
}

/** What posting a month WOULD do. Nothing is saved. */
export const previewPettyPost = createServerFn({ method: "GET", name: "petty-cash.previewPettyPost" })
  .middleware([authMiddleware])
  .validator((d: { month: string; range?: PettyDateRange }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requirePettyStaff(sql, context.userId);
    const month = text(data.month, 7);
    if (!validMonth(month)) throw new Error("Choose a valid month.");
    const range = data.range ? validatePettyRange(data.range) : undefined;
    const plan = await monthPlan(sql, month, range);
    const posted = range ? null : await postedMonth(sql, month);
    const problems = [...plan.problems];
    const features = await readOptions(sql);
    const approval = features.approval ? await readControl(sql, pettyApprovalKey(month, range)) : null;
    const snapshot = features.approval ? plan.snapshot ?? await approvalSnapshot(sql, month) : null;
    const approved = approval && approval.signature === snapshot?.signature ? String(approval.name) : "";
    if (plan.spending.some(e=>e.purchaseId && !e.paymentId)) problems.push("A purchase payment was removed. Resolve the bill before posting.");
    if (!(await pettyAccount(sql, plan.accounts.cash))) problems.push("Choose the Petty cash account first (at the top of the Petty cash page).");
    const closed = range && await closedPettyRange(sql, range);
    if (closed) problems.unshift(`${monthLabel(closed)} is already posted. Choose dates in open months.`);
    else if (posted) problems.unshift(`${monthLabel(month)} is already posted (${posted.jvNo}).`);
    else if (!plan.gathered.rows.length) problems.unshift("There are no unposted petty cash expenses in this period.");
    const refNo = range && plan.snapshot ? await pettyRangeReference(range, plan.snapshot.signature) : undefined;
    return {
      month, label: monthLabel(month), date: range?.to ?? monthEnd(month), refNo, posted, problems, approved, signature: snapshot?.signature,
      spending: plan.spending.map(e => ({ ...e, personName: plan.people.find(person => person.id === e.personId)?.name,
        expense: e.lines.map(line => plan.names.get(line.code) || line.code).join(", ") })),
      excluded: money(plan.spending.reduce((sum, e) => sum + (e.purchaseBill || e.excluded ? e.amount : 0), 0)),
      entries: plan.gathered.entries, total: plan.gathered.total,
      people: plan.gathered.people.map((p) => ({ id: p.id, name: p.name, total: plan.gathered.personTotals[p.id] || 0 })),
      rows: plan.gathered.rows.map((r) => ({ code: r.code, name: plan.names.get(r.code) || r.code, total: r.total, perPerson: r.perPerson })),
      pettyAccount: await pettyAccount(sql, plan.accounts.cash),
    };
  });

/** Posts the month: ONE journal, a debit per expense and one credit to the chosen cash account. */
export const postPettyMonth = createServerFn({ method: "POST", name: "petty-cash.postPettyMonth" })
  .middleware([authMiddleware])
  .validator((d: { month: string; date?: string; requestId: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const month = text(data.month, 7);
    if (!validMonth(month)) throw new Error("Choose a valid month.");
    const requestId = text(data.requestId, 100);
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(requestId)) throw new Error("Open the page again to get a safe save reference.");
    const date = text(data.date, 10) || monthEnd(month);
    if (!isIsoDate(date) || monthOf(date) !== month) throw new Error(`The journal date must be inside ${monthLabel(month)}.`);
    return withDocSave(`petty-post:${month}`, () => withTx(sql, async () => {
      if (await postedMonth(sql, month)) throw new Error(`${monthLabel(month)} is already posted.`);
      const plan = await monthPlan(sql, month);
      if (plan.spending.some(e=>e.purchaseId && !e.paymentId)) throw new Error("Resolve the missing purchase payment first.");
      if (plan.problems.length) throw new Error(plan.problems[0]);
      if (!plan.gathered.rows.length) throw new Error(`There are no petty cash expenses in ${monthLabel(month)} to post.`);
      const petty = await pettyAccount(sql, plan.accounts.cash);
      if (!petty) throw new Error("Choose the Petty cash account first (at the top of the Petty cash page).");
      const cashCode = petty.code;
      const total = plan.gathered.total;
      const saved = await insideSave(() => saveJournal({ data: {
        filedPeriodPin: (data as { filedPeriodPin?: unknown }).filedPeriodPin,
        date, refNo: `PETTY-${month}`, narration: `Petty cash expenses ${monthLabel(month)}`,
        lines: [
          ...plan.gathered.rows.map((r) => ({ code: r.code, debit: r.total, credit: 0, narration: "Petty cash expenses" })),
          { code: cashCode, debit: 0, credit: total, narration: "Petty cash expenses" },
        ],
      } }));
      const postId = nid();
      await sql.query("insert into petty_cash_posts(id,month,voucher_id,jv_no,cash_account,total,entries,posted_by,posted_by_name) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [postId, month, saved.id, saved.jvNo, cashCode, total, plan.gathered.entries, context.userId, String(staff.name || staff.username || "")]);
      await sql.query(
        "update petty_cash_entries set post_id = $1 where kind = 'PAID' and not purchase_bill and nullif(excluded_reason,'') is null and post_id is null and to_char(entry_date,'YYYY-MM') = $2",
        [postId, month],
      );
      await writeAudit(sql, staff, { action: "PETTY_CASH_POSTED", entityType: "PettyCashPost", entityId: postId, entityNo: saved.jvNo, amount: total, notes: `Petty cash of ${monthLabel(month)} posted as ${saved.jvNo}: ${plan.gathered.entries} entries, ${total.toFixed(2)}.` });
      return { postId, id: saved.id, jvNo: saved.jvNo, total };
    }), { replay: false });
  });

/** Undoes a month post: the journal is reversed (kept in the books), the entries are free again. Needs the Hi-Sec PIN and a reason. */
/**
 * Fix 825 (owner's choice, 19 Dec 2026): Delete post erases the month's petty cash journal FULLY (no reversal kept), as Fix 817 does for
 * Expense Entry and Petty cash vouchers: Hi-Sec PIN, General Journal delete permission, a reason, open year, no filed tax period.
 * Logs keeps every line and the JV number is not used again. It covers the month journal made in Journals (reference PETTY-YYYY-MM,
 * found by month) and the earlier automatic post (petty_cash_posts, found by postId). The month opens again for changes.
 */
export const undoPettyPost = createServerFn({ method: "POST", name: "petty-cash.undoPettyPost" })
  .middleware([authMiddleware])
  .validator((d: { postId?: string; month?: string; reason: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const reason = text(data.reason, 300);
    if (reason.length < 5) throw new Error("Write the reason (at least 5 characters).");
    await requireStaffModule(sql, context.userId, "journals", "delete");
    return insideSave(() => withTx(sql, async () => {
      if (!data.postId) {
        const month = text(data.month, 7);
        if (!validMonth(month)) throw new Error("Choose a month.");
        const posted = await postedMonth(sql, month);
        if (!posted) throw new Error(`${monthLabel(month)} is not posted.`);
        if (!posted.viaJournal) throw new Error("Reload Petty cash and try again.");
        const [voucher] = await sql.query<Row>("select ref_no from vouchers where id = $1", [posted.id]);
        await protectPettyJournal(sql, posted.id, asStr(voucher?.ref_no), false);
        await eraseVouchers(sql, staff, await withReversals(sql, [posted.id]), `Petty cash journal of ${monthLabel(month)} deleted from Petty cash (Delete post). Reason: ${reason}`);
        await writeAudit(sql, staff, { action: "PETTY_MONTH_REOPEN", entityType: "PettyCashPost", entityId: posted.id, entityNo: posted.jvNo, notes: `PETTY-${month} · ${reason} · journal deleted fully` });
        return { ok: true };
      }
      const post = (await sql.query<Row>("select * from petty_cash_posts where id = $1 for update", [text(data.postId, 100)]))[0];
      if (!post) throw new Error("This post was not found.");
      if (post.undone_at) throw new Error("This post was already undone.");
      await sql.query("update petty_cash_entries set post_id = null where post_id = $1", [asStr(post.id)]);
      const [voucher] = await sql.query<Row>("select id from vouchers where id = $1", [asStr(post.voucher_id)]);
      if (voucher) await eraseVouchers(sql, staff, await withReversals(sql, [asStr(voucher.id)]), `Petty cash post ${asStr(post.jv_no)} (${monthLabel(asStr(post.month))}) deleted (Delete post). Reason: ${reason}`);
      await sql.query("update petty_cash_posts set undone_at = now(), undone_by = $2, undone_reason = $3 where id = $1", [asStr(post.id), context.userId, reason]);
      await writeAudit(sql, staff, { action: "PETTY_CASH_POST_UNDONE", entityType: "PettyCashPost", entityId: asStr(post.id), entityNo: asStr(post.jv_no), amount: asNum(post.total), notes: `Petty cash post ${asStr(post.jv_no)} (${monthLabel(asStr(post.month))}) deleted fully. Reason: ${reason}` });
      return { ok: true };
    }));
  });

type ControlRequest = {
  action: "transfer"|"restore"|"grid"| "options" | "approve" | "opening" | "count" | "limit";
  month: string; personId: string; range?: PettyDateRange; options?: PettyOptions; account?: string; amount?: number;
  date?:string;requestId?:string;to?:string;rows?:GridRow[];confirmed?:boolean;files?:{name:string;url:string}[];
  expected?: number; pin?: string; reason?: string;
};

export const pettyControl = createServerFn({method:"POST", name: "petty-cash.pettyControl"})
  .middleware([authMiddleware])
  .validator((data: ControlRequest) => data)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requirePettyStaff(sql, context.userId);
    const { action, month, personId } = data;
    if (!validMonth(month)) throw new Error("Choose a valid month.");
    if (["options","limit","opening","restore"].includes(action) && !["ADMIN","SUPERADMIN"].includes(String(staff.role))) throw new Error("Administrator required.");
    if(action==="approve")requireTick(staff,"pettyApprove","Ask the administrator for Approve petty cash permission.");
    if (action === "approve" || action === "opening" || (action === "count" && data.account)) await requireHiSec(sql, context.userId, data.pin || "");
    return withTx(sql, async () => {
      const options = await readOptions(sql);
      const audit = (notes: string) => writeAudit(sql,staff,{action:"PETTY_CONTROL",entityType:"PettyCash",entityId:personId || month,notes});
      if(action==="restore" && options.archive){
        if(!options.receipts || !data.files?.length || data.files.length>100 || data.files.reduce((n,f)=>n+f.url.length,0)>6000000)throw new Error("Select a valid receipt archive.");
        const rows=await sql.query<{receipt_file:string}>("select distinct receipt_file from petty_cash_entries where person_id=$1 and entry_date between $2 and $3 and receipt_file is not null",[personId,month+"-01",monthEnd(month)]);
        for(const file of data.files){
          if(!rows.some(r=>r.receipt_file===file.name))throw new Error("Archive does not match this sheet.");
          if(await receiptStore("write",file.url,file.name)!==file.name) throw new Error("Receipt checksum mismatch.");
        }
        await audit("Restored "+data.files.length+" receipt files for "+month);
        return {ok:true};
      }
      if(action==="transfer" && options.transfer){
        const amount=Number(data.amount);
        if(!data.date || !isIsoDate(data.date)||monthOf(data.date)!==month||!data.to||data.to===personId||!Number.isFinite(amount)||amount<=0||amount>1e12||money(amount)!==amount||!data.requestId||!/^[a-zA-Z0-9-]{8,64}$/.test(data.requestId))throw new Error("Check the date, recipient and amount.");
        const pair=(await sql.query<Row>("select * from petty_cash_people where id in ($1,$2) and is_active=true order by id for update",[personId,data.to])).map(mapPerson);
        const from=pair.find(p=>p.id===personId),to=pair.find(p=>p.id===data.to);
        if(!from||!to||await postedMonth(sql,month))throw new Error("Choose active people and an open month.");
        if(options.negative && options.block) await checkFunds(sql,from,data.date,-amount);
        const ref="transfer-"+data.requestId;
        const description="Transfer · "+from.name+" → "+to.name+" "+text(data.reason,120);
        await sql.query(`insert into petty_cash_entries(id,person_id,entry_date,entry_time,kind,amount,description,post_id,created_by) values
          ($1,$3,$5,$6,'RETURNED',$7,$8,$9,$10),($2,$4,$5,$6,'RECEIVED',$7,$8,$9,$10)`,[ref+"-out",ref+"-in",from.id,to.id,data.date,nowHM(),amount,description,ref,context.userId]);
        await audit(description+" · "+amount+" · "+data.date);
        return {ok:true};
      }
      if(action==="grid" && (options.bulk||options.repeat)){
        if(!data.rows?.length ||data.rows.length>50 || !data.date || !isIsoDate(data.date)||monthOf(data.date)!==month||!data.requestId||!/^[a-zA-Z0-9-]{8,64}$/.test(data.requestId))throw new Error("Choose a date in this month and 1–50 rows.");
        const [owner]=await sql.query<Row>("select * from petty_cash_people where id=$1 and is_active=true for update",[personId]);
        if(!owner||await postedMonth(sql,month))throw new Error("Choose an active person and an open month.");
        const codes=new Set((await pettyAccounts(sql)).spendAccounts.map(a=>a.code));
        let total=0;
        const values=data.rows.map((line,i)=>{
          const checked=checkEntry({personId,date:data.date!,kind:"PAID",description:line.description,amount:line.amount,lines:[line]},codes);
          if(!checked.ok)throw new Error("Row "+(i+1)+" · "+checked.error);
          const v=checked.value;total=money(total+v.amount);
          return {id:data.requestId+"-"+i,description:v.description,amount:v.amount,lines:JSON.stringify(v.lines)};
        });
        if(options.negative && options.block)await checkFunds(sql,mapPerson(owner),data.date,-total);
        if(options.duplicates&&!data.confirmed){
          const existing=(await sql.query<Row>("select id,amount,description,lines from petty_cash_entries where person_id=$1 and entry_date=$2 and kind='PAID'",[personId,data.date])).map(mapEntry);
          const seen=new Set(existing.map(duplicateKey));
          for(const r of values){const key=duplicateKey({amount:r.amount,description:r.description,lines:JSON.parse(r.lines)});if(seen.has(key))throw new Error("Possible duplicate. Check and confirm the payments.");seen.add(key)}
        }
        await sql.query(`insert into petty_cash_entries(id,person_id,entry_date,entry_time,kind,amount,description,lines,created_by)
          select id,$1,$2,$3,'PAID',amount,description,lines,$4 from jsonb_to_recordset($5::jsonb) as x(id text,amount numeric,description text,lines text)`,[personId,data.date,nowHM(),context.userId,JSON.stringify(values)]);
        await writeAudit(sql,staff,{action:"PETTY_GRID",entityType:"PettyCash",entityId:personId,amount:total,notes:data.date+" · "+values.length+" expenses",newData:values});
        return {ok:true};
      }
      if (action === "options") {
        const next:PettyOptions = Object.fromEntries(Object.keys(pettyFeatures).map(key => [key, data.options?.[key as keyof PettyOptions] === true]));
        next.billPrefix=String(data.options?.billPrefix??"PCPV-").trim().toUpperCase();
        next.billDigits=Number(data.options?.billDigits??4);
        next.billStart=Number(data.options?.billStart??1);
        next.billYear=data.options?.billYear===true;
        const expenseAccount = data.options?.billExpenseAccount;
        if (expenseAccount !== undefined &&
            (typeof expenseAccount !== "string" || (expenseAccount && !(await pettyAccounts(sql)).expenses.some(a => a.code === expenseAccount)))) {
          throw new Error("Choose an active expense account as the cash purchase bill default.");
        }
        next.billExpenseAccount = expenseAccount ?? options.billExpenseAccount;
        if(next.billAttachment&&!next.receipts)throw new Error("Enable receipt images and PDFs to require attachments.");
        if(!/^[A-Z][A-Z0-9/-]{0,11}$/.test(next.billPrefix)||!Number.isInteger(next.billDigits)||next.billDigits<2||next.billDigits>8||!Number.isInteger(next.billStart)||next.billStart<1||next.billStart>99999999)throw new Error("Check the payment prefix, digits and next number.");
        next.monthlyBudget=Number(data.options?.monthlyBudget??options.monthlyBudget??0);
        if(!Number.isFinite(next.monthlyBudget)||next.monthlyBudget<0||next.monthlyBudget>1e12||money(next.monthlyBudget)!==next.monthlyBudget||(next.budget&&!next.monthlyBudget))throw new Error("Enter a positive monthly budget in company currency.");
        next.threshold=Number(data.options?.threshold||0);
        if(!Number.isFinite(next.threshold)||next.threshold<0)throw new Error("Enter a valid receipt threshold.");
        next.block=!!next.negative && data.options?.block===true;
        const groupIds = data.options?.quickExpenseGroupIds;
        next.quickExpenseGroupIds = groupIds ?? options.quickExpenseGroupIds;
        if (groupIds !== undefined) {
          if (!Array.isArray(groupIds) || !groupIds.every(id => typeof id === "string" && id.length > 0) ||
              new Set(groupIds).size !== groupIds.length) {
            throw new Error("Choose different expense groups for the quick expense buttons.");
          }
          if (groupIds.length) {
            const groups = await sql.query<{ id: string }>("select id from expense_entry_groups where id = any($1::text[])", [groupIds]);
            if (groups.length !== groupIds.length) throw new Error("An expense group was removed. Reopen settings and select the groups again.");
          }
        }
        if (options.approval !== next.approval) await sql.query("delete from petty_cash_controls where id like 'approved:%'");
        await saveControl(sql,"options",next);
        await audit(JSON.stringify(next));
        return {ok:true};
      }
      if (action === "approve" && options.approval) {
        const range = data.range ? validatePettyRange(data.range) : undefined;
        if (range ? await closedPettyRange(sql, range) : await postedMonth(sql, month)) {
          throw new Error("This period includes a posted month.");
        }
        const snapshot = await approvalSnapshot(sql, month, range);
        if (!snapshot.account || !snapshot.total || snapshot.signature !== data.reason) {
          throw new Error("Expenses changed. Reopen the review.");
        }
        await saveControl(sql, pettyApprovalKey(month, range), {signature:snapshot.signature,userId:context.userId,name:staff.name || staff.username});
        await audit(`Approved ${range ? range.from + " to " + range.to : month} for ${snapshot.total}`);
        return {ok:true};
      }
      if (!personId) throw new Error("Choose a person.");
      const [row] = await sql.query<Row>("select * from petty_cash_people where id=$1 for update",[personId]);
      if (!row) throw new Error("Choose a person.");
      const person = mapPerson(row);
      const amount = Number(data.amount);
      if (action === "limit" || action === "count") {
        if (!Number.isFinite(amount) || amount < 0 || amount > 1e12 || amount !== money(amount)) throw new Error("Enter a valid amount.");
      }
      if (action === "limit" && (options.limits||options.replenish)) {
        await sql.query("update petty_cash_people set float_limit=$2 where id=$1",[personId,amount]);
        await audit(`${person.name} float limit ${amount}`);
        return {ok:true};
      }
      if (await postedMonth(sql,month)) throw new Error("This month is locked.");
      const accounts = await pettyAccounts(sql);
      const petty = await pettyAccount(sql,accounts.cash);
      if (!petty) throw new Error("Choose the Petty cash account first.");
      const opening = action === "opening" && options.opening;
      if (!opening && !(action === "count" && options.count)) throw new Error("Enable this feature first.");
      const date = opening ? person.openingDate : monthEnd(month);
      const entries = (await sql.query<Row>("select * from petty_cash_entries where person_id=$1",[personId])).map(mapEntry);
      const sheet = balanceAt(person,entries,date);
      const delta = opening ? person.opening : money(amount - sheet);
      if (opening) {
        if (person.openingVoucher || !delta || !date || monthOf(date)!==month || delta !== data.expected) throw new Error("Set an opening date and balance, then select that month. Each opening can post once.");
      } else {
        if (sheet !== data.expected) throw new Error("Sheet changed. Recheck the count.");
        await saveControl(sql,`count:${personId}:${month}`,{amount,sheet,delta,at:new Date().toISOString(),userId:context.userId});
        await audit(`${person.name} ${month} counted ${amount}, sheet ${sheet}, difference ${delta}`);
        if (!data.account) return {ok:true};
      }
      await requireStaffModule(sql, context.userId, "journals","add");
      if (!delta || !data.account || !text(data.reason,200)) throw new Error("Choose a balancing account and enter a reason for the adjustment.");
      const [offset] = await sql.query<Row>("select type,account_kind from accounts where code=$1 and is_active=true",[data.account]);
      if (!offset || offset.account_kind === "heading" || (opening ? offset.type !== "EQUITY" : offset.type !== (delta < 0 ? "EXPENSE" : "INCOME"))) throw new Error("Choose a valid balancing account.");
      const narration = `${opening ? "Petty cash opening" : "Cash count"} · ${person.name} · ${text(data.reason,200)}`;
      const value = Math.abs(delta);
      const saved = await insideSave(() => saveJournal({data:{date, refNo:"PC-"+nid(),narration,lines:[
        {code:delta>0 ? petty.code : data.account!, debit:value,credit:0,narration},
        {code:delta>0 ? data.account! : petty.code, debit:0,credit:value,narration},
      ]}}));
      if (opening) await sql.query("update petty_cash_people set opening_voucher=$2 where id=$1",[personId,saved.id]);
      else await sql.query("insert into petty_cash_entries(id,person_id,entry_date,entry_time,kind,amount,description,from_account,voucher_id,post_id,created_by) values($1,$2,$3,'23:59',$4,$5,$6,$7,$8,$8,$9)",
        [nid(),personId,date,delta>0?"RECEIVED":"RETURNED",value,narration,data.account,saved.id,context.userId]);
      await audit(`${narration} · ${delta} · ${saved.jvNo}`);
      return {ok:true};
    });
  });

export const pettyReview = createServerFn({method:"GET",name: "petty-cash.pettyReview"})
  .middleware([authMiddleware])
  .validator((data:{month:string;personId:string;today:string})=>data)
  .handler(async ({data,context})=>{
    mainPcOnly();
    const sql = await appSql();
    await requirePettyStaff(sql, context.userId);
    if (!validMonth(data.month) || !isIsoDate(data.today)) throw new Error("Invalid review date.");
    const features = await readOptions(sql);
    const warnings:string[] = [];
    if (!data.personId && !features.limits && !features.missing && !features.link && !features.negative) return {warnings};
    if (!features.closing && !features.budget && !features.negative && !features.missing && !features.link && !features.limits && !features.check && !features.count && !features.opening) return {warnings};
    // Review does not need line items, receipt paths or descriptions.
    const people=(await sql.query<Row>("select id,name,opening,opening_date,is_active,float_limit,opening_voucher from petty_cash_people")).map(mapPerson);
    const entries=(await sql.query<Row>("select person_id,entry_date,kind,amount,excluded_reason,purchase_bill,bill_number,purchase_id,payment_id,post_id,receipt_file,bill_pending from petty_cash_entries where entry_date <= $1",[data.personId ? (monthEnd(data.month)>data.today ? monthEnd(data.month) : data.today) : data.today])).map(mapEntry);
    const peopleNames=new Map(people.map(p=>[p.id,p.name]));
    const balances = new Map(people.map(p=>[p.id,p.opening]));
    for (const entry of entries) {
      if (entry.date<=data.today) balances.set(entry.personId,money((balances.get(entry.personId)||0)+(entry.kind==="RECEIVED"?entry.amount:-entry.amount)));
      if(data.personId && monthOf(entry.date)!==data.month)continue;
      if(features.missing && entry.kind==="PAID" && !entry.receiptFile && entry.amount>=(features.threshold||0))warnings.push((peopleNames.get(entry.personId)||"")+" · Missing receipt · "+entry.date+" · "+entry.amount);
      if(features.link && entry.billPending)warnings.push("Verify purchase bill · "+entry.billNumber+" · "+entry.date+" · "+entry.amount);
      if (entry.purchaseId && !entry.paymentId) warnings.push("Missing petty cash payment · "+entry.billNumber+" · "+entry.date);
    }
    const end = monthEnd(data.month);
    const months = new Set(entries.filter(e=>e.kind==="PAID" && !e.purchaseBill && !e.excluded && !e.postId).map(e=>monthOf(e.date)));
    const open = new Set<string>();
    await ensureLiveVoucherColumns(sql);
    const posted = await sql.query<{ref_no:string}>(`select v.ref_no from vouchers v where v.ref_no like 'PETTY-____-__' and ${LIVE_VOUCHER_SQL}`);
    const refs = new Set(posted.map(r=>r.ref_no));
    for (const month of months) if (!refs.has("PETTY-"+month)) open.add(month);
    if (features.limits || features.negative) {
      for (const person of people.filter(p=>p.active)) {
        const balance = balances.get(person.id)||0;
        if (balance<0 || (features.limits && person.limit>0 && balance>person.limit)) warnings.push(`${person.name} · ${balance<0?"negative balance":"above float limit"} · ${balance}`);
      }
      if(features.limits)for (const month of open) {
        const [y,m] = month.split("-").map(Number);
        if (data.today > new Date(Date.UTC(y,m,5)).toISOString().slice(0,10)) warnings.push(`${monthLabel(month)} expenses await posting.`);
      }
    }
    if (!data.personId) return {warnings};
    const count = await readControl(sql,`count:${data.personId}:${data.month}`);
    const offsets = await sql.query<{code:string;name:string;type:string}>("select code,name,type from accounts where is_active=true and coalesce(account_kind,'')<>'heading' and type in ('INCOME','EXPENSE','EQUITY') order by code");
    const paid=entries.filter(e=>e.kind==="PAID" && monthOf(e.date)===data.month);
    const spent=money(paid.reduce((sum,e)=>sum+e.amount,0));
    const review={spent,remaining:money((features.monthlyBudget||0)-spent),
      pending:paid.filter(e=>e.billPending || (e.purchaseId&&!e.paymentId)).length,
      missing:paid.filter(e=>!e.receiptFile && e.amount>=(features.threshold||0)).length,
      posting:open.has(data.month)?"Awaiting posting":refs.has("PETTY-"+data.month)?"Posted":"No journal needed"};
    if (!features.check && !features.closing) return {warnings,offsets,count,review};
    const account = await pettyAccount(sql,(await pettyAccounts(sql)).cash);
    if (!account) return {warnings,offsets,count,review};
    const [row] = await sql.query<Row>(`select coalesce(sum(l.debit-l.credit),0) as net from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_code=$1 and v.voucher_date<=$2 and ${LIVE_VOUCHER_SQL}`,[account.code,end]);
    const opening = money(people.reduce((s,p)=>s+(p.openingVoucher && p.openingDate<=end ? 0 : p.opening),0));
    const sheets = money(people.reduce((s,p)=>s+p.opening,0)+entries.reduce((s,e)=>s+(e.date>end?0:e.kind==="RECEIVED"?e.amount:-e.amount),0));
    const unposted = money(entries.reduce((s,e)=>s+(e.date<=end && e.kind==="PAID" && !e.purchaseBill && !e.excluded && !e.postId && open.has(monthOf(e.date))?e.amount:0),0));
    const ledger = money(asNum(row.net));
    return {warnings,count,offsets,review,check:{ledger,sheets,opening,unposted,difference:money(ledger-sheets+opening-unposted)}};
  });

async function receiptStore(action: "write"|"read", value:string, expectedName?:string) {
  type Host = {pettyReceipt:(action:string,value:string,expectedName?:string)=>Promise<string>};
  const host = (globalThis as {__sjmrFnHost?:()=>Host}).__sjmrFnHost?.();
  if (!host?.pettyReceipt) throw new Error("Receipt storage requires the updated main PC.");
  return host.pettyReceipt(action,value,expectedName);
}

export const pettyReceipt = createServerFn({method:"GET",name: "petty-cash.pettyReceipt"})
  .middleware([authMiddleware])
  .validator((data:{id:string;ids?:string[]})=>data)
  .handler(async ({data,context})=>{
    mainPcOnly();
    const sql = await appSql();
    await requirePettyStaff(sql,context.userId);
    const ids=data.ids||[data.id];
    if (!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=="string"||!id.length||id.length>64)) throw new Error("Select 1 to 100 receipt files.");
    const rows=await sql.query<{id:string;receipt_file:string}>("select id,receipt_file from petty_cash_entries where id=any($1::text[])",[ids]);
    const files=new Map(rows.map(row=>[row.id,row.receipt_file]));
    const images:string[]=[];
    let size=0;
    for (const id of ids) {
      const name=files.get(id);
      if (!name) throw new Error("Receipt missing. Refresh the sheet.");
      const url=await receiptStore("read",name);
      if(!data.ids)return url;
      size+=url.length;
      if(size>6000000)throw new Error("Report too large. Print the sheet without photos and download receipts separately.");
      images.push(url);
    }
    return JSON.stringify(images);
  });

type PaidBill={id:string;number:string;payment:string;supplier:string;date:string};
async function paidBills(sql:Sql,amount:number,id="",query=""):Promise<PaidBill[]>{
  if (!(amount>0))return [];
  return sql.query<PaidBill>(`select p.id,p.supplier_inv_no as number,v.id as payment,s.name as supplier, to_char(v.payment_date,'YYYY-MM-DD') as date
    from purchases p join suppliers s on s.id=p.supplier_id
    join vendor_payments v on v.purchase_id=p.id and v.supplier_id=p.supplier_id
    join settings t on t.id='company' and t.petty_cash_account=v.cash_account
    where p.total_amount=$1 and p.balance=0 and v.amount=$1 and coalesce(v.discount_amount,0)=0 and v.payment_method='CASH'
    and ($2='' or p.id=$2) and (p.supplier_inv_no ilike $3 or s.name ilike $3)
    and not exists(select 1 from vendor_payment_allocations a where a.payment_id=v.id and (a.purchase_id<>p.id or a.amount<>$1))
    and not exists(select 1 from petty_cash_entries e where e.purchase_id=p.id or e.payment_id=v.id)
    order by v.payment_date desc,p.id limit 40 ${id?"for update of v,p":""}`,[amount,id,"%"+text(query,80)+"%"]);
}
// Compare daily closing balances, including later days affected by a backdated edit.
// Allow corrections that improve an existing shortfall.
async function checkFunds(sql:Sql,person:PettyPerson,date:string,delta:number,ignore="",previous=date){
  const [short] = await sql.query<{day:string}>(`with changes as (
    select entry_date as d,case when kind='RECEIVED' then amount else -amount end as old,
      case when id=$3 then 0 when kind='RECEIVED' then amount else -amount end as proposed
    from petty_cash_entries where person_id=$1
    union all select $2::date,0,$4::numeric
  ), balances as (
    select d,sum(sum(old)) over(order by d) as prior,sum(sum(proposed)) over(order by d) as next
    from changes group by d
  ) select to_char(d,'YYYY-MM-DD') as day from balances
    where d>=least($2::date,$5::date) and next < prior and next+$6::numeric<0 order by d limit 1`,
    [person.id,date,ignore,delta,previous,person.opening]);
  if(short)throw new Error("Insufficient petty cash on "+short.day+". Record the cash received first.");
}

type GridRow={description:string;code:string;amount:number};
type Lookup={range?:PettyDateRange;mode:"range"|"cashReport"|"bills"|"search"|"history"|"summary"|"repeat";month:string;personId:string;query?:string;amount?:number};
export const pettyLookup=createServerFn({method:"GET",name: "petty-cash.pettyLookup"})
.middleware([authMiddleware]).validator((d:Lookup)=>d).handler(async({data,context})=>{
  mainPcOnly();
  const sql=await appSql();
  await requirePettyStaff(sql,context.userId);
  const f=await readOptions(sql);
  const {month,personId,mode}=data;
  if(!validMonth(month))throw new Error("Choose a month.");
  const [y,m]=month.split("-").map(Number);
  const prev=new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,7);
  const out={cashBills:[] as {number:string;vendor:string;trn:string;taxable:number;tax:number;total:number}[],bills:[] as PaidBill[],rows:[] as PettyEntry[],history:[] as {date:string;name:string;action:string;notes:string;before:string;after:string}[],
    summary:[] as {id:string;name:string;opening:number;received:number;spent:number;returned:number;balance:number;topUp:number;difference:number|null}[],comparison:[] as {code:string;current:number;previous:number}[]};
  if(mode==="cashReport"&&f.cashReport){
    await requireStaffModule(sql,context.userId,"purchases","view");
    await requireStaffModule(sql,context.userId,"vendors","view");
    const bills=await sql.query<Row>(`select p.supplier_inv_no,s.name,s.trn,p.subtotal,p.discount,p.vat_amount,c.value as snapshot
      from petty_cash_entries e join purchases p on p.id=e.purchase_id
      join vendor_payments v on v.id=e.payment_id and v.purchase_id=p.id and v.supplier_id=p.supplier_id
      join suppliers s on s.id=p.supplier_id left join petty_cash_controls c on c.id='quick:'||p.id
      where e.kind='PAID' and e.purchase_bill and v.payment_method='CASH' and p.purchase_date between $1 and $2
      and ($3='' or e.person_id=$3) order by p.purchase_date,p.supplier_inv_no,p.id`,[month+"-01",monthEnd(month),personId]);
    out.cashBills=bills.map(r=>{
      const snap=r.snapshot?JSON.parse(String(r.snapshot)):null;
      const taxable=money(asNum(r.subtotal)-asNum(r.discount)),tax=asNum(r.vat_amount);
      return {number:asStr(r.supplier_inv_no),vendor:snap?.name??asStr(r.name),trn:snap?.trn??asStr(r.trn),taxable,tax,total:money(taxable+tax)};
    });
  }else if(mode==="bills"&&f.link){
    await requireStaffModule(sql,context.userId,"purchases","view");
    out.bills=await paidBills(sql,Number(data.amount),"",data.query);
  }else if(mode==="history"&&f.history){
    await requireStaffModule(sql,context.userId,"logs","view");
    out.history=await sql.query<typeof out.history[number]>(`select to_char(created_at,'YYYY-MM-DD HH24:MI') as date,user_name as name,action,notes,old_data::text as before,new_data::text as after from audit_logs where entity_type in ('PettyCash','PettyCashEntry','PettyCashPerson','PettyCashPost') order by created_at desc limit 100`);
  }else if(mode==="search"&&f.search){
    out.rows=(await sql.query<Row>(`select e.*,md5(e::text) as revision from petty_cash_entries e join petty_cash_people p on e.person_id=p.id
      where concat_ws(' ',p.name,e.description,e.bill_number,e.amount::text,e.entry_date::text) ilike $1 order by entry_date desc,entry_time desc limit 100`,["%"+text(data.query,100)+"%"])).map(mapEntry);
  }else if(mode==="repeat"&&f.repeat){
    out.rows=(await sql.query<Row>(`select * from petty_cash_entries where person_id=$1 and entry_date between $2 and $3 and kind='PAID' and not purchase_bill and nullif(excluded_reason,'') is null and coalesce(bill_pending,false)=false order by entry_date desc limit 100`,[personId,prev+"-01",monthEnd(prev)])).map(mapEntry);
  }else if(mode==="range" || (mode==="summary"&&(f.overview||f.compare||f.carry||f.replenish))){
    if(mode==="range" && !data.range) throw new Error("Choose a report period.");
    const {from,to}=reportDates(month,mode==="range"?data.range:undefined);
    const people=(await sql.query<Row>("select * from petty_cash_people order by lower(name)")).map(mapPerson);
    const totals=new Map<string,{code:string;current:number;previous:number}>();
    const grouped=await sql.query<{person_id:string;carried:number;received:number;spent:number;returned:number}>(`select person_id,
      sum(case when entry_date<$1 then case when kind='RECEIVED' then amount else -amount end else 0 end) as carried,
      sum(case when entry_date>=$1 and kind='RECEIVED' then amount else 0 end) as received,
      sum(case when entry_date>=$1 and kind='PAID' then amount else 0 end) as spent,
      sum(case when entry_date>=$1 and kind='RETURNED' then amount else 0 end) as returned
      from petty_cash_entries where entry_date<=$2 group by person_id`,[from,to]);
    const counts=mode==="range"?[]:await sql.query<{id:string;value:string}>("select id,value from petty_cash_controls where id like $1",["count:%:"+prev]);
    for(const p of people){
      const r=grouped.find(r=>r.person_id===p.id);
      const opening=money(p.opening+Number(r?.carried||0)), received=Number(r?.received||0),spent=Number(r?.spent||0),returned=Number(r?.returned||0);
      const balance=money(opening+received-spent-returned);
      const count=counts.find(c=>c.id==="count:"+p.id+":"+prev);
      out.summary.push({id:p.id,name:p.name,opening,received,spent,returned,balance,topUp:p.active&&p.limit>0?Math.max(0,money(p.limit-balance)):0,difference:count?money(opening-JSON.parse(count.value).amount):null});
    }
    if(mode==="summary" && f.compare){
      const lines=await sql.query<Row>("select entry_date,lines from petty_cash_entries where person_id=$1 and kind='PAID' and entry_date between $2 and $3",[personId,prev+"-01",monthEnd(month)]);
      for(const row of lines){
        const e=mapEntry(row);
        for(const line of e.lines){
          const record=totals.get(line.code)||{code:line.code,current:0,previous:0};
          const key=monthOf(e.date)===month?"current":"previous";
          record[key]=money(record[key]+Number(line.amount));totals.set(line.code,record);
        }
      }
      out.comparison=[...totals.values()];
    }
  }else throw new Error("Enable this petty cash feature first.");
  return out;
});
