import { roPictureCall } from "@/lib/ro-pictures";
import type { Sql } from "@/lib/db";

/** The company's folder for stored pictures (user signatures). Created on first use. */
export async function companyROFolder(sql: Sql): Promise<string> {
  const rows = await sql.query<{ ro_picture_folder: string; company_name: string }>(
    "select ro_picture_folder,company_name from settings where id='company'",
  );
  if (rows[0]?.ro_picture_folder) return rows[0].ro_picture_folder;
  return String(await roPictureCall("folder", { companyName: rows[0]?.company_name }));
}
