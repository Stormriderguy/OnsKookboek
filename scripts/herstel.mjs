// Zet recepten en foto's terug uit een back-up. Draai met: npm run herstel
// - npm run herstel                  kijkt in alle wekelijkse back-ups in Supabase (gemaakt door api/backup.ts)
// - npm run herstel bestand.zip      kijkt in een zip uit de app (Filters → Back-up downloaden)
// Het toont welke recepten nu ontbreken en vraagt welke je terug wilt. Er verandert niets tot je kiest.
// Een recept dat er nog is, blijft zoals het is, ook als het sinds de back-up gewijzigd is.
// - Nodig in .env: VITE_SUPABASE_URL en SUPABASE_SECRET_KEY (de geheime sleutel, alleen op deze computer).
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { createClient } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";

const BUCKET_PHOTOS = "recipe-photos";
const BUCKET_BACKUP = "kookboek-backup";
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const must = ({ data, error }, what) => (error ? stop(`${what} is niet gelukt: ${error.message}`) : data);
const day = (iso) => new Date(iso).toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric" });

// .env lezen zonder extra pakket
const env = Object.fromEntries(
  (existsSync(".env") ? readFileSync(".env", "utf8") : "")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
);
const url = env.VITE_SUPABASE_URL;
const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  stop("Zet VITE_SUPABASE_URL en SUPABASE_SECRET_KEY in .env (de geheime sleutel uit Supabase → Project Settings → API Keys).");
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

// ---------------------------------------------------------------------------
// De back-ups lezen, de nieuwste eerst. `photo` geeft de bytes van een foto, of null als hij er niet in zit.
// ---------------------------------------------------------------------------

const file = process.argv.slice(2).join(" ");
let books;
let photo;
if (file) {
  if (!existsSync(file)) stop(`Het bestand ${file} is niet gevonden. Zet het in deze map, of geef de volledige plek mee.`);
  let zip;
  try {
    zip = unzipSync(readFileSync(file));
  } catch {
    stop(`${file} is geen goed zip-bestand.`);
  }
  if (!zip["recepten.json"]) stop(`In ${file} zit geen recepten.json. Is dit een back-up van Ons Kookboek?`);
  books = [JSON.parse(strFromU8(zip["recepten.json"]))];
  photo = async (path) => zip[`fotos/${path}`] ?? null;
} else {
  const files = must(
    await db.storage.from(BUCKET_BACKUP).list("", { search: "kookboek-", limit: 1000, sortBy: { column: "created_at", order: "desc" } }),
    "De back-ups zoeken",
  );
  if (!files.length) stop("Er staat nog geen back-up in Supabase. Heb je een zip uit de app? Typ dan: npm run herstel bestand.zip");
  books = [];
  for (const f of files) {
    books.push(JSON.parse(await must(await db.storage.from(BUCKET_BACKUP).download(f.name), `${f.name} lezen`).text()));
  }
  photo = async (path) => {
    const { data } = await db.storage.from(BUCKET_BACKUP).download(`fotos/${path}`);
    return data ? new Uint8Array(await data.arrayBuffer()) : null;
  };
}
if (books.some((b) => b.versie !== 1)) stop("Deze back-up is gemaakt met een nieuwere versie van de app. Werk eerst deze map bij (git pull).");

// ---------------------------------------------------------------------------
// Wat ontbreekt er nu?
// ---------------------------------------------------------------------------

/** Alle rijen van een tabel; Supabase geeft er hooguit 1000 per keer. */
async function allRows(table, columns, order) {
  const rows = [];
  for (;;) {
    const page = must(await db.from(table).select(columns).order(order).range(rows.length, rows.length + 999), `${table} lezen`);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

const present = new Set((await allRows("recipes", "id", "id")).map((r) => r.id));
const missing = new Map(); // id → { recipe, book }, uit de nieuwste back-up waar het in staat
for (const book of books) {
  for (const recipe of book.recepten) {
    if (!present.has(recipe.id) && !missing.has(recipe.id)) missing.set(recipe.id, { recipe, book });
  }
}

console.log(
  books.length > 1
    ? `${books.length} back-ups bekeken, van ${day(books.at(-1).gemaakt)} tot en met ${day(books[0].gemaakt)}.`
    : `Back-up van ${day(books[0].gemaakt)} bekeken: ${books[0].recepten.length} recepten.`,
);
console.log(present.size === 1 ? "In het kookboek staat nu 1 recept." : `In het kookboek staan nu ${present.size} recepten.`);
if (!missing.size) {
  console.log("Alle recepten uit de back-up staan nog in het kookboek. Er is niets terug te zetten.");
  process.exit(0);
}

const choices = [...missing.values()].sort((a, b) => a.recipe.title.localeCompare(b.recipe.title, "nl"));
console.log("\nDeze recepten staan wel in de back-up, maar niet meer in het kookboek:\n");
choices.forEach(({ recipe, book }, i) => {
  const who = recipe.created_by_name ? `, van ${recipe.created_by_name}` : "";
  console.log(`  ${String(i + 1).padStart(3)}. ${recipe.title}${who} (back-up van ${day(book.gemaakt)})`);
});

const ask = createInterface({ input: process.stdin, output: process.stdout });
const answer = (await ask.question('\nWelke wil je terugzetten? Typ de nummers (bijvoorbeeld 1 3), of "alles". Alleen Enter = niets doen.\n> ')).trim().toLowerCase();
ask.close();
const all = answer === "alles";
const numbers = answer.split(/[\s,]+/).filter(Boolean);
if (!all && numbers.some((n) => !/^\d+$/.test(n) || !choices[n - 1])) stop("Dat begrijp ik niet. Er is niets veranderd.");
const chosen = all ? choices : [...new Set(numbers)].map((n) => choices[n - 1]);
if (!chosen.length) {
  console.log("Er is niets veranderd.");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Terugzetten: eerst de foto's, dan het recept, dan de voedingswaarden
// ---------------------------------------------------------------------------

// Op een nieuw apparaat krijgt iemand een nieuw nummer; dan vinden we diegene terug op naam. Is die naam er (nog) niet,
// dan heeft het recept even geen eigenaar, tot iemand met die naam binnenkomt (zie join_cookbook in schema.sql).
const people = await allRows("profiles", "id, display_name", "id");
const byName = new Map(people.map((p) => [p.display_name.toLowerCase(), p.id]));
const owner = (r) =>
  people.some((p) => p.id === r.created_by) ? r.created_by : (byName.get((r.created_by_name ?? "").toLowerCase()) ?? null);

let failed = 0;
for (const { recipe, book } of chosen) {
  const photos = [];
  for (const path of recipe.photos ?? []) {
    const bytes = await photo(path);
    if (!bytes) {
      console.log(`  Een foto van ${recipe.title} zit niet in de back-up; het recept komt terug zonder die foto.`);
      continue;
    }
    const { error } = await db.storage.from(BUCKET_PHOTOS).upload(path, bytes, {
      contentType: TYPES[path.split(".").pop().toLowerCase()] ?? "image/jpeg",
      cacheControl: "31536000",
      upsert: true,
    });
    if (error) console.log(`  Een foto van ${recipe.title} is niet gelukt: ${error.message}`);
    else photos.push(path);
  }
  const id = owner(recipe);
  const { error } = await db.from("recipes").insert({ ...recipe, photos, created_by: id, updated_by: id });
  if (error) {
    failed++;
    console.log(`✗ ${recipe.title}: ${error.message}`);
    continue;
  }
  const nutrition = book.voeding.find((v) => v.recipe_id === recipe.id);
  if (nutrition) {
    const { error: e } = await db.from("recipe_nutrition").upsert(nutrition);
    if (e) console.log(`  De voedingswaarden van ${recipe.title} zijn niet gelukt (${e.message}). De app rekent ze opnieuw uit.`);
  }
  console.log(`✓ ${recipe.title}${photos.length ? `, met ${photos.length} ${photos.length === 1 ? "foto" : "foto's"}` : ""}`);
}

// Een nieuw, leeg kookboek krijgt ook het geheugen van de fotokeuzes terug.
if (all && !present.size && books[0].fotokeuzes.length) {
  const { count } = await db.from("photo_choices").select("id", { count: "exact", head: true });
  if (count === 0) {
    const { error } = await db.from("photo_choices").insert(books[0].fotokeuzes.map(({ id: _, ...rest }) => rest));
    console.log(error ? `De fotokeuzes zijn niet gelukt: ${error.message}` : `✓ ${books[0].fotokeuzes.length} fotokeuzes`);
  }
}

console.log(`\nKlaar: ${chosen.length - failed} van ${chosen.length} teruggezet. Je ziet ze meteen in de app.`);
process.exitCode = failed ? 1 : 0;
