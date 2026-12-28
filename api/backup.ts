// Back-up van alle recepten en foto's (Vercel). Elke week maakt Vercel hem automatisch (zie "crons" in vercel.json);
// een lid kan het ook meteen laten doen met de knop in de app. Terugzetten: npm run herstel (scripts/herstel.mjs).
//
// In de bucket kookboek-backup in Supabase (niet openbaar) komen:
//   kookboek.json   alle recepten, met de voedingswaarden en de fotokeuzes
//   fotos/…         de foto's van die recepten
// Er is er altijd maar één: de nieuwe back-up overschrijft de vorige (keuze van de eigenaar, 28 december 2026).
//
// Nodig in Vercel: SUPABASE_SECRET_KEY en CRON_SECRET (zie _lib/supabase.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { BACKUP_FILE, BUCKET_BACKUP, PHOTOS, photosIn, readBook } from "./_lib/backup.js";
import { adminClient, fromCron, inBatches, json, memberToken } from "./_lib/supabase.js";

const BUCKET_PHOTOS = "recipe-photos";
const MIN_MINUTES_BETWEEN = 10; // a member can ask for a backup at most this often

/** Vercel's weekly job: it sends CRON_SECRET along. */
export async function GET(request: Request): Promise<Response> {
  if (!fromCron(request)) return json(401, { error: "niet_toegestaan" });
  return run();
}

/** "Nu maken" in the app: only members, and not more often than every few minutes. */
export async function POST(request: Request): Promise<Response> {
  if (!(await memberToken(request))) return json(401, { error: "niet_ingelogd" });
  const admin = adminClient();
  if (!admin) return json(503, { error: "niet_ingesteld" });
  if (Date.now() - (await lastMade(admin).catch(() => 0)) < MIN_MINUTES_BETWEEN * 60_000) return json(200, { ok: true, missed: 0, fresh: false });
  return run();
}

async function run(): Promise<Response> {
  const admin = adminClient();
  if (!admin) {
    console.error("Back-up: SUPABASE_SECRET_KEY of VITE_SUPABASE_URL ontbreekt");
    return json(503, { error: "niet_ingesteld" });
  }
  const started = Date.now();
  try {
    // The recipes first: they matter most, and photos that don't make it in time follow next week.
    const book = await readBook(admin);
    // The only backup is never replaced by nothing: an empty cookbook is exactly when it is needed.
    if (!book.recepten.length) {
      console.error("Back-up overgeslagen: er staan geen recepten in het kookboek. De vorige back-up blijft staan.");
      return json(503, { error: "leeg" });
    }
    await save(admin, BACKUP_FILE, JSON.stringify(book), "application/json");

    const kept = new Set(await photosKept(admin));
    const wanted = photosIn(book);
    const added = await inBatches(wanted.filter((p) => !kept.has(p)), 6, (path) => copyPhoto(admin, path));
    const missed = added.filter((ok) => !ok).length;

    // What isn't in the cookbook any more goes from the backup too. If that fails, the backup itself is still good.
    const others = (await list(admin, "")).filter((f) => f.id && f.name !== BACKUP_FILE).map((f) => f.name);
    const unused = [...kept].filter((p) => !wanted.includes(p)).map((p) => PHOTOS + p);
    const removed = await remove(admin, [...others, ...unused]).catch((e) => {
      console.error("Back-up: opruimen mislukt:", String(e));
      return 0;
    });
    console.log(
      `Back-up klaar: ${book.recepten.length} recepten, ${added.length - missed} nieuwe foto's, ${missed} foto's mislukt, ` +
        `${removed} bestanden opgeruimd, ${Date.now() - started} ms`,
    );
    return json(200, { ok: true, missed, fresh: true });
  } catch (e) {
    console.error("Back-up mislukt (is schema.sql gedraaid?):", String(e));
    return json(503, { error: "mislukt" });
  }
}

async function save(admin: SupabaseClient, path: string, body: string | Buffer, contentType: string) {
  // No caching: kookboek.json keeps its name, and restoring must never get last week's.
  const { error } = await admin.storage.from(BUCKET_BACKUP).upload(path, body, { contentType, cacheControl: "0", upsert: true });
  if (error) throw new Error(`${path} opslaan: ${error.message}`);
}

async function copyPhoto(admin: SupabaseClient, path: string): Promise<boolean> {
  try {
    const { data, error } = await admin.storage.from(BUCKET_PHOTOS).download(path);
    if (error) throw error;
    await save(admin, PHOTOS + path, Buffer.from(await data.arrayBuffer()), data.type || "image/jpeg");
    return true;
  } catch (e) {
    console.error("Back-up: foto niet gelukt:", path, String(e));
    return false;
  }
}

/** When the backup was last made. */
async function lastMade(admin: SupabaseClient): Promise<number> {
  return Date.parse((await list(admin, "")).find((f) => f.name === BACKUP_FILE)?.updated_at ?? "") || 0;
}

/** The photos in the bucket, as paths in recipe-photos (every member has a folder there). */
async function photosKept(admin: SupabaseClient): Promise<string[]> {
  const folders = (await list(admin, PHOTOS)).filter((f) => !f.id);
  const files = await inBatches(folders, 6, async (dir) => (await list(admin, PHOTOS + dir.name)).map((f) => `${dir.name}/${f.name}`));
  return files.flat();
}

/** Everything in a folder; folders in it have no id. */
async function list(admin: SupabaseClient, folder: string) {
  const all = [];
  for (;;) {
    const { data, error } = await admin.storage
      .from(BUCKET_BACKUP)
      .list(folder.replace(/\/$/, ""), { limit: 1000, offset: all.length, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`map ${folder || "/"} bekijken: ${error.message}`);
    all.push(...data);
    if (data.length < 1000) return all;
  }
}

async function remove(admin: SupabaseClient, paths: string[]): Promise<number> {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage.from(BUCKET_BACKUP).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`verwijderen: ${error.message}`);
  }
  return paths.length;
}
