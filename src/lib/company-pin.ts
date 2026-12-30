import { hashPassword, verifyPassword } from "@/lib/password";
import type { Sql } from "./db";

export type PinChange = { pin: string; current?: string; password?: string };
const attempts = new Map<string, { count: number; until: number }>();

export async function replaceCompanyPin(sql: Sql, userId: string, data: PinChange) {
  if (typeof data.pin !== "string" || !/^[0-9]{4,10}$/.test(data.pin) || data.pin === "0000")
    throw new Error("Choose a Hi-Sec PIN of 4 to 10 digits other than 0000.");
  const reset = data.password !== undefined;
  const proof = reset ? data.password : data.current;
  if (typeof proof !== "string" || !proof.trim() || proof.length > 128)
    throw new Error(reset ? "Enter your administrator password." : "Enter the current Hi-Sec PIN.");
  const [row] = await sql.query<{ password_hash: string; hi_sec_pin: string }>(
    "select u.password_hash, s.hi_sec_pin from staff_users u cross join settings s where u.user_id = $1 and u.role = 'ADMIN' and u.is_active = true and s.id = 'company'", [userId]);
  if (!row) throw new Error("Only an active administrator can change the Hi-Sec PIN.");
  const now = Date.now();
  let limit = attempts.get(userId);
  if (!limit || now >= limit.until) attempts.set(userId, limit = { count: 0, until: now + 60000 });
  if (limit.count >= 5) throw new Error("Too many attempts. Try again in one minute.");
  limit.count++;
  if (!(await verifyPassword(proof, reset ? row.password_hash : row.hi_sec_pin)))
    throw new Error(reset ? "Incorrect administrator password." : "Incorrect current PIN.");
  if (reset && proof === "admin") throw new Error("Change the default administrator password first.");
  if (await verifyPassword(data.pin, row.hi_sec_pin)) throw new Error("Choose a different PIN.");
  const saved = await sql.query(
    `update settings set hi_sec_pin = $1, updated_at = now() where id = 'company'
      and hi_sec_pin is not distinct from $2 and exists
      (select 1 from staff_users where user_id = $3 and role = 'ADMIN' and is_active = true and password_hash is not distinct from $4)
      returning id`, [await hashPassword(data.pin), row.hi_sec_pin, userId, row.password_hash]);
  if (!saved.length) throw new Error("Security details changed. Please try again.");
  attempts.delete(userId);
  return reset ? "RESET_HI_SEC_PIN" : "CHANGE_HI_SEC_PIN";
}
