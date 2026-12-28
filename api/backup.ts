// Back-up van alle recepten en foto's (Vercel). Elke week maakt Vercel hem automatisch (zie "crons" in vercel.json);
// een lid kan het ook meteen laten doen met de knop in de app. Terugzetten: npm run herstel (scripts/herstel.mjs).
//
// In de bucket kookboek-backup in Supabase (niet openbaar) komen:
//   kookboek-2026-12-28-0430.json   alle recepten van dat moment, met de voedingswaarden en de fotokeuzes
//   fotos/…                         elke foto één keer, ook als hij later uit het kookboek verdwijnt
// Na 12 weken gaat een back-up weg, en daarna ook de foto's die in geen enkele back-up meer staan.
//
// Nodig in Vercel: SUPABASE_SECRET_KEY en CRON_SECRET (zie _lib/supabase.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { BUCKET_BACKUP, PHOTOS, photosIn, readBook, type Backup } from "./_lib/backup.js";
import { adminClient, fromCron, inBatches, json, memberToken } from "./_lib/supabase.js";

const BUCKET_PHOTOS = "recipe-photos";
const MIN_MINUTES_BETWEEN = 10; // a member can ask for a backup at most this often
const KEEP_DAYS = 12 * 7;
const KEEP_AT_LEAST = 4; // also when they are older, e.g. after a long time without backups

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
  const last = (await backups(admin).catch(() => []))[0];
  if (last && Date.now() - last.made < MIN_MINUTES_BETWEEN * 60_000) return json(200, { ok: true, missed: 0, fresh: false });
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
    const name = `kookboek-${stamp(new Date())}.json`;
    await save(admin, name, JSON.stringify(book), "application/json");

    const kept = new Set(await photosKept(admin));
    const wanted = photosIn(book);
    const added = await inBatches(wanted.filter((p) => !kept.has(p)), 6, (path) => copyPhoto(admin, path));
    const missed = added.filter((ok) => !ok).length;

    // Cleaning up is no reason to call the backup failed.
    const removed = await cleanUp(admin, [...kept].filter((p) => !wanted.includes(p))).catch((e) => {
      console.error("Back-up: opruimen mislukt:", String(e));
      return 0;
    });
    console.log(
      `Back-up klaar: ${name}, ${book.recepten.length} recepten, ${added.length - missed} nieuwe foto's, ${missed} foto's mislukt, ` +
        `${removed} bestanden opgeruimd, ${Date.now() - started} ms`,
    );
    return json(200, { ok: true, missed, fresh: true });
  } catch (e) {
    console.error("Back-up mislukt (is schema.sql gedraaid?):", String(e));
    return json(503, { error: "mislukt" });
  }
}

/** "2026-12-28-0430", in Dutch time. */
function stamp(d: Date): string {
  return d.toLocaleString("sv-SE", { timeZone: "Europe/Amsterdam" }).slice(0, 16).replace(" ", "-").replace(":", "");
}

async function save(admin: SupabaseClient, path: string, body: string | Buffer, contentType: string) {
  const { error } = await admin.storage.from(BUCKET_BACKUP).upload(path, body, { contentType, upsert: true });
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

/** The backups in the bucket, newest first. */
async function backups(admin: SupabaseClient): Promise<{ name: string; made: number }[]> {
  const files = (await list(admin, "")).filter((f) => f.id && /^kookboek-.*\.json$/.test(f.name));
  return files.map((f) => ({ name: f.name, made: Date.parse(f.created_at ?? "") || 0 })).sort((a, b) => b.made - a.made);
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

/**
 * Removes backups older than 12 weeks and then, from `unused` (photos that are no longer in the cookbook),
 * the ones that aren't in any other backup either. Returns how many files went.
 */
async function cleanUp(admin: SupabaseClient, unused: string[]): Promise<number> {
  const all = await backups(admin);
  const old = all.filter((b, i) => i >= KEEP_AT_LEAST && b.made < Date.now() - KEEP_DAYS * 86_400_000);
  const gone = await remove(admin, old.map((b) => b.name));
  if (!unused.length) return gone;

  const needed = new Set<string>();
  for (const b of all.filter((x) => !old.includes(x))) {
    const { data, error } = await admin.storage.from(BUCKET_BACKUP).download(b.name);
    if (error) throw new Error(`${b.name} lezen: ${error.message}`);
    photosIn(JSON.parse(await data.text()) as Backup).forEach((p) => needed.add(p));
  }
  return gone + (await remove(admin, unused.filter((p) => !needed.has(p)).map((p) => PHOTOS + p)));
}

async function remove(admin: SupabaseClient, paths: string[]): Promise<number> {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage.from(BUCKET_BACKUP).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`verwijderen: ${error.message}`);
  }
  return paths.length;
}
