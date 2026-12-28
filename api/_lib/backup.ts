// De inhoud van een back-up: hetzelfde in de wekelijkse back-up (api/backup.ts) en in het zip-bestand dat de app
// maakt (src/backup.ts). scripts/herstel.mjs leest beide. Wijzigt de vorm, verhoog dan `versie` en pas dat script aan.
import type { SupabaseClient } from "@supabase/supabase-js";

export const BUCKET_BACKUP = "kookboek-backup";
/** The one backup in the bucket; each new one takes the place of the last. */
export const BACKUP_FILE = "kookboek.json";
/** Folder with the photos, in the bucket and in the zip. A photo keeps its path from the bucket recipe-photos. */
export const PHOTOS = "fotos/";

type Row = Record<string, unknown>;
export type Backup = {
  versie: 1;
  gemaakt: string;
  recepten: (Row & { photos: string[] | null })[];
  /** Links between ingredients and NEVO products, per recipe. */
  voeding: Row[];
  /** Which photo was chosen after a scan. */
  fotokeuzes: Row[];
};

/**
 * Everything that's in the cookbook now. Favourites aren't in it: they are private, and all members can open a backup.
 * Throws if something can't be read, so there never is a backup that quietly misses half.
 */
export async function readBook(db: SupabaseClient): Promise<Backup> {
  const [recepten, voeding, fotokeuzes] = await Promise.all([
    allRows(db, "recipes", "id"),
    allRows(db, "recipe_nutrition", "recipe_id"),
    allRows(db, "photo_choices", "id"),
  ]);
  return { versie: 1, gemaakt: new Date().toISOString(), recepten: recepten as Backup["recepten"], voeding, fotokeuzes };
}

/** Supabase gives at most 1000 rows at a time. */
async function allRows(db: SupabaseClient, table: string, key: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (;;) {
    const { data, error } = await db.from(table).select("*").order(key).range(rows.length, rows.length + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data as Row[]));
    if (data.length < 1000) return rows;
  }
}

/** The paths of all photos in this backup. */
export function photosIn(book: Backup): string[] {
  return [...new Set(book.recepten.flatMap((r) => r.photos ?? []))];
}
