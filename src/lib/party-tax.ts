import type { Sql } from "@/lib/db";
import { activeRegime, packMeta } from "@/lib/tax/meta";
import { checkItemTaxCode, checkTaxId, sameStateOrProblem } from "@/lib/tax/party-tax";

type PlaceRow = { id: string; name: string; code: string | null; is_active: boolean | null };

/**
 * Tax number and state (place of supply) of a customer or supplier about to be saved.
 * A pack without party states (UAE) answers with exactly what was typed. India: the GSTIN is checked and normalised, a valid
 * GSTIN fills a missing state, and a state that disagrees with the GSTIN is refused. Needs ensurePlaces() to have run.
 */
export async function resolvePartyTax(sql: Sql, input: { taxId: unknown; placeId: string }): Promise<{ taxId: string; placeId: string }> {
  const regime = activeRegime();
  const id = checkTaxId(regime, input.taxId);
  if (!id.ok) throw new Error(id.error);
  if (!packMeta(regime).partyState) return { taxId: id.taxId, placeId: input.placeId };
  let placeId = input.placeId;
  if (placeId) {
    const rows = await sql.query<PlaceRow>("select id, name, code, is_active from places_of_supply where id = $1", [placeId]);
    const place = rows[0];
    if (place) {
      const problem = sameStateOrProblem(regime, id.taxId, String(place.code || ""), place.name);
      if (problem) throw new Error(problem);
    }
  } else if (id.stateCode) {
    const rows = await sql.query<PlaceRow>("select id, name, code, is_active from places_of_supply where code = $1 and is_active = true order by sort_order limit 1", [id.stateCode]);
    if (rows[0]) placeId = rows[0].id;
  }
  return { taxId: id.taxId, placeId };
}

/** Item HSN / SAC code about to be saved: "" for a pack without one. */
export function resolveItemTaxCode(raw: unknown): string {
  const r = checkItemTaxCode(activeRegime(), raw);
  if (!r.ok) throw new Error(r.error);
  return r.code;
}
