// Back-up: when the weekly one (api/backup.ts) was last made, having it made now, and a zip of the whole cookbook to keep yourself.
import { BUCKET_BACKUP, PHOTOS, photosIn, readBook } from "../api/_lib/backup";
import { saveFile } from "./pdf";
import { BUCKET, supabase } from "./supabase";

const README = `Back-up van Ons Kookboek

recepten.json   alle recepten, met de voedingswaarden en de fotokeuzes
fotos           de foto's van de recepten

Terugzetten: zet dit zip-bestand in de map OnsKookboek op de computer, open daar een venster met opdrachten en typ:

  npm run herstel naam-van-dit-bestand.zip

Je ziet dan eerst welke recepten er in het kookboek ontbreken, en kiest zelf wat er teruggezet wordt.
`;

/** When the last backup in Supabase was made, or null if there is none yet. */
export async function lastBackup(): Promise<Date | null> {
  const { data } =
    (await supabase?.storage
      .from(BUCKET_BACKUP)
      .list("", { search: "kookboek-", limit: 1, sortBy: { column: "created_at", order: "desc" } })) ?? {};
  const when = data?.[0]?.created_at;
  return when ? new Date(when) : null;
}

/** Makes a backup in Supabase now. Returns how many photos couldn't be kept, or null if it didn't work. */
export async function makeBackup(): Promise<number | null> {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!token) return null;
  const res = await fetch("/api/backup", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(290_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json().catch(() => ({}))) as { missed?: number }).missed ?? 0;
}

/**
 * Saves a zip with all recipes and photos as they are now. Calls `progress` for every photo.
 * Returns how many photos couldn't be fetched; throws if the recipes can't be read.
 */
export async function downloadBackup(progress: (done: number, total: number) => void): Promise<number> {
  const db = supabase!;
  const { strToU8, zipSync } = await import("fflate"); // only needed here
  const book = await readBook(db);
  const paths = photosIn(book);
  const files: Record<string, Uint8Array> = {
    "LEESMIJ.txt": strToU8(README),
    "recepten.json": strToU8(JSON.stringify(book, null, 1)),
  };
  let done = 0;
  let missed = 0;
  progress(0, paths.length);
  const next = paths.values();
  // Six at a time, all from the same list.
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (const path of next) {
        const { data } = await db.storage.from(BUCKET).download(path);
        if (data) files[PHOTOS + path] = new Uint8Array(await data.arrayBuffer());
        else missed++;
        progress(++done, paths.length);
      }
    }),
  );
  // Photos are compressed already, so they only go in.
  const zip = zipSync(files, { level: 0 });
  const day = new Date().toLocaleDateString("sv-SE"); // 2026-12-28
  saveFile(new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }), `Ons-Kookboek-backup-${day}.zip`);
  return missed;
}
