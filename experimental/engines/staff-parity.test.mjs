// Native parity for the staff access rules merged from the private edition (9d87373, de63e71):
// the staff_bootstrap marker table, ensureStaff refusing unknown users (STAFF_NOT_INVITED)
// once books have had staff, and requireActiveStaff refusing a disabled account.
// Runs the real src/lib/staff.ts over each engine. Needs --import ./scripts/test-alias.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { createPgliteEngine } from './pglite-engine.mjs';
import { createNativeEngine } from './native-engine.mjs';
import { ensureStaff, requireActiveStaff, STAFF_NOT_INVITED } from '../../src/lib/staff.ts';

import pg from 'pg';
import { adminConnection, appConnection, appRoleAvailable } from './native-test-env.mjs';

const schema = fs.readFileSync(new URL('../../migrations/0002_schema.sql', import.meta.url), 'utf8');
const staffDdl = schema.slice(schema.indexOf('create table if not exists staff_users'), schema.indexOf(');', schema.indexOf('create table if not exists staff_users')) + 2);

const factories = [
  ['pglite', () => createPgliteEngine({ acquireTimeoutMs: 1000, statementTimeoutMs: 5000 })],
  ['native', () => createNativeEngine({ acquireTimeoutMs: 1000, statementTimeoutMs: 5000, connection: appConnection() })],
];
for (const [kind, create] of factories) {
  test(`${kind}: staff_bootstrap, ensureStaff and requireActiveStaff`, { skip: kind === 'native' && !process.env.PSQL_TEST_SOCKET }, async t => {
    const engine = await create();
    const schemaName = `staff_parity_${kind}_${process.pid}`;
    // The restricted runtime role has no CREATE on the database (Plan v3 6.6), so the
    // superuser fixture creates the scratch schema and hands it to sjmr_app.
    const restricted = kind === 'native' && appRoleAvailable;
    const asAdmin = async text => { const admin = new pg.Client(adminConnection()); await admin.connect(); try { await admin.query(text); } finally { await admin.end(); } };
    t.after(async () => { try { if (restricted) await asAdmin(`drop schema if exists ${schemaName} cascade`); else await engine.exec(`drop schema if exists ${schemaName} cascade`); } finally { await engine.close(); } });
    if (restricted) await asAdmin(`create schema ${schemaName} authorization sjmr_app`);
    else await engine.exec(`create schema ${schemaName}`);
    // Engines may pool connections, so every statement runs in a short transaction with its own search_path.
    const sql = {};
    sql.query = async (text, params) => engine.transaction(async s => { await s.exec(`set local search_path to ${schemaName}`); return (await s.query(text, params)).rows; });
    await sql.query(staffDdl);

    const first = await ensureStaff(sql, 'user-first');
    assert.equal(first.role, 'ADMIN', 'brand-new books: first signed-in user becomes ADMIN');
    assert.equal((await sql.query("select id from staff_bootstrap where id = 'first-admin'")).length, 1, 'marker written');
    assert.equal((await ensureStaff(sql, 'user-first')).id, first.id, 'existing staff row returned');
    await assert.rejects(ensureStaff(sql, 'user-stranger'), { message: STAFF_NOT_INVITED });
    assert.equal((await sql.query("select count(*)::int n from staff_users")).at(0).n, 1, 'unknown user not created');

    await sql.query('delete from staff_users');
    await assert.rejects(ensureStaff(sql, 'user-after-delete'), { message: STAFF_NOT_INVITED }, 'books that had staff never auto-create an ADMIN again');
    assert.equal((await sql.query("select count(*)::int n from staff_users")).at(0).n, 0);

    await sql.query("insert into staff_users (id, user_id, name, role, is_active) values ('s1','user-off','Off','VIEWER',false)");
    await assert.rejects(requireActiveStaff(sql, 'user-off'), { message: 'This account is disabled' });
    await sql.query("update staff_users set is_active = true where id = 's1'");
    assert.equal((await requireActiveStaff(sql, 'user-off')).user_id, 'user-off');
  });
}
