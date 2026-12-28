// Scanfunctie voor Ons Kookboek (Vercel). Leest één of meer foto's van een recept met Claude Haiku;
// handschrift wordt eerst door Claude Opus uitgeschreven.
// Alleen leden mogen scannen, maximaal 100 keer per dag (zie use_scan in supabase/schema.sql).
// De API-sleutel staat alleen in Vercel (ANTHROPIC_API_KEY) en komt nooit in de browser.
import Anthropic from "@anthropic-ai/sdk";
import { logged } from "./_lib/claude.js";

const MODEL = "claude-haiku-5-5"; // rechtzetten en foto's keuren
// Lezen van het recept. In Vercel te veranderen met SCAN_READ_MODEL (bijvoorbeeld claude-sonnet-5-5).
const READ_MODEL = process.env.SCAN_READ_MODEL?.trim() || MODEL;
// Alleen voor handschrift: dit model schrijft de tekst eerst uit (in Vercel te veranderen met SCAN_HANDWRITING_MODEL).
const TRANSCRIBE_MODEL = process.env.SCAN_HANDWRITING_MODEL?.trim() || "claude-opus-5-5";
const MAX_BYTES = 4.4 * 1024 * 1024; // Vercel accepteert tot 4,5 MB
const MAX_PHOTOS = 4;
const MAX_STOCK = 5; // passende foto's om uit te kiezen
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const SUPABASE_URL = (process.env.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";

// De vaste categorieën; gelijk houden met src/types.ts (de app negeert alles wat daar niet in staat).
const MEALS = ["Ontbijt", "Lunch", "Diner", "Snack", "Dessert", "Bijgerecht"];
const TASTES = ["Zoet", "Zout", "Hartig", "Pittig", "Zuur", "Fris"];
const KINDS = [
  "Soep", "Salade", "Pasta", "Rijst & noedels", "Ovenschotel", "Stamppot", "Stoofpot", "Wok", "Pizza",
  "Quiche & hartige taart", "Sandwich & wrap", "Saus & dip", "Brood", "Taart & cake", "Koekjes", "Gebak",
  "Toetje", "IJs", "Drankje", "Smoothie",
];
const MAINS = ["Vlees", "Kip", "Vis", "Schaaldieren", "Ei", "Vegetarisch", "Veganistisch"];
const pick = (list: string[]) => ({ type: "array", items: { type: "string", enum: list } });

const SCHEMA = {
  type: "object",
  properties: {
    handwritten: { type: "array", items: { type: "integer" } },
    meals: pick(MEALS),
    tastes: pick(TASTES),
    kinds: pick(KINDS),
    mains: pick(MAINS),
    title: { type: "string" },
    description: { type: "string" },
    servings: { type: "integer" },
    minutes: { type: "integer" },
    ingredients: {
      type: "array",
      items: {
        type: "object",
        properties: { qty: { type: "string" }, unit: { type: "string" }, name: { type: "string" } },
        required: ["qty", "unit", "name"],
        additionalProperties: false,
      },
    },
    steps: { type: "array", items: { type: "string" } },
    dish: {
      type: "object",
      properties: {
        name_en: { type: "string" },
        search_terms: { type: "array", items: { type: "string" } },
        names_local: { type: "array", items: { type: "string" } },
        looks: { type: "string" },
        main: { type: "string" },
        striking: { type: "string" },
        striking_terms: { type: "array", items: { type: "string" } },
      },
      required: ["name_en", "search_terms", "names_local", "looks", "main", "striking", "striking_terms"],
      additionalProperties: false,
    },
    dish_photo: {
      type: "object",
      properties: {
        photo: { type: "integer" },
        left: { type: "integer" },
        top: { type: "integer" },
        right: { type: "integer" },
        bottom: { type: "integer" },
      },
      required: ["photo", "left", "top", "right", "bottom"],
      additionalProperties: false,
    },
  },
  required: ["handwritten", "title", "description", "servings", "minutes", "ingredients", "steps", "meals", "tastes", "kinds", "mains", "dish", "dish_photo"],
  additionalProperties: false,
};

const PROMPT = `Je krijgt een foto van een recept, bijvoorbeeld een pagina uit een kookboek. Lees de tekst en geef het recept terug als JSON.

Regels:
- handwritten: de nummers van de foto's (1 voor de eerste) waarop het recept of een deel ervan met de hand geschreven is, ook als alleen een paar hoeveelheden met de hand zijn verbeterd. Is alles gedrukt of getypt, geef dan een lege lijst.
- Neem de tekst letterlijk over, in de taal van de foto. Verzin niets, vertaal niets en vul niets aan.
- De foto kan gedraaid of scheef zijn (de tekst staat bijvoorbeeld op zijn kant). Lees de tekst in de juiste leesrichting.
- Handgeschreven tekst: lees een onduidelijk woord als het woord dat in dit recept past, zoals een bestaand ingrediënt of een bestaande eenheid. Is een getal doorgestreept en verbeterd, neem dan het verbeterde getal. Is er later een andere hoeveelheid bijgeschreven zonder de eerste door te strepen, neem dan de bijgeschreven hoeveelheid en zet de eerste achter de naam: "knoflook (eerst 2)".
- De pagina kan meerdere kolommen hebben (bijvoorbeeld de bereiding links en de ingrediënten rechts). Lees elke kolom apart van boven naar beneden en meng geen regels uit verschillende kolommen.
- title: de naam van het recept. Is die naam handgeschreven of slecht leesbaar, kijk dan welk bekend gerecht dit is aan de hand van de ingrediënten en de bereiding, en neem de juiste, bekende naam van dat gerecht als die op de foto zo bedoeld kan zijn.
- description: de korte inleiding als die er staat, anders een lege tekst.
- servings: het aantal personen als getal, of 0 als het er niet staat.
- minutes: de totale bereidingstijd in minuten als getal, of 0 als het er niet staat.
- ingredients: elk ingrediënt apart. qty is de hoeveelheid zoals "200", "1,5" of "1/2" (leeg als er geen is). unit is de eenheid zoals g, kg, ml, dl, l, el, tl, snufje, stuks, teen, blik, bos, plak, kopje of naar smaak (leeg als er geen is). name is de rest van de regel. Zet elk woord in maar één veld. Voorbeelden: "200 g bloem" → qty "200", unit "g", name "bloem"; "2 kleine uien" → qty "2", unit "", name "kleine uien"; "zout" → qty "", unit "", name "zout".
- steps: de bereiding in de juiste volgorde. Elke alinea is één stap: neem de hele alinea over als één tekst en splits hem niet op in losse zinnen. Zijn de stappen in het recept genummerd, dan is elk nummer één stap. Laat de nummers zelf weg.
- meals, tastes, kinds, mains: kies zelf de passende categorieën voor dit recept, alleen uit de toegestane woorden. Kies alleen wat duidelijk klopt; een lege lijst mag.
  - meals (wanneer eet je het): ${MEALS.join(", ")}. Hooguit 2.
  - tastes (hoe smaakt het): ${TASTES.join(", ")}. Hooguit 2.
  - kinds (soort gerecht): ${KINDS.join(", ")}. Meestal 1.
  - mains (hoofdingrediënt): ${MAINS.join(", ")}. Kies Vlees, Kip, Vis of Schaaldieren als dat het hoofdbestanddeel is. Kies Vegetarisch als er geen vlees, kip, vis of schaaldieren in zit, en daarnaast Veganistisch als er ook geen ei, zuivel, honing of andere dierlijke producten in zitten. Kies Ei alleen als ei het hoofdbestanddeel is (zoals een omelet).
- dish_photo: staat er op een foto een afbeelding van het klaargemaakte gerecht (het eten zelf, bijvoorbeeld de foto naast de tekst in een kookboek, of een foto van het bord)? Geef dan photo = het nummer van die foto (1 voor de eerste) en de randen van alleen die afbeelding van het eten, in hele pixels van die foto: left en right gemeten vanaf de linkerrand, top en bottom vanaf de bovenrand. Neem geen tekst, kantlijn of tafel mee als dat kan. Kies bij meer afbeeldingen de grootste. Is er geen afbeelding van het gerecht, of is het eten maar half of als smal randje te zien (bijvoorbeeld de rand van de volgende pagina), geef dan photo 0 en alle randen 0.
- dish: zoek uit welk gerecht dit eigenlijk is, aan de hand van de naam, de ingrediënten en de bereiding. Bedenk ook onder welke namen hetzelfde of een vergelijkbaar gerecht in andere landen bekend is: veel gerechten hebben in Engeland, Australië, Amerika, Duitsland of Frankrijk een eigen, bekende naam, en een regionale of oudere naam in het eigen land. name_en: de naam waaronder Engelstaligen dit gerecht kennen (de echte, gangbare naam als die er is, niet een vertaling of omschrijving). search_terms: 4 korte zoektermen van 2 of hooguit 3 woorden om een foto van precies dit gerecht te vinden in een fotobank, de meest precieze eerst: eerst de bekende namen van het gerecht in andere landen (in die taal, bijvoorbeeld Engels of Duits), daarna een korte Engelse omschrijving van het eten zoals "potato gratin". Fotobanken vinden niets bij lange zoektermen. Geen merknamen. names_local: de gewone naam van ditzelfde gerecht in het Duits, Nederlands en Frans, in die volgorde, elk 1 of 2 woorden, zoals mensen het bij hun eigen foto zetten: bij kruidenboter "Kräuterbutter", "kruidenboter" en "beurre persillé". Is het een eigen variant, neem dan de naam van het gewone gerecht: bij een salade met gerookte kip en mango "Hähnchensalat", "kipsalade" en "salade de poulet". looks: in één Engelse zin hoe het klaargemaakte gerecht eruitziet (vorm, kleur, hoe het wordt opgediend), met de kleur die bij deze ingrediënten hoort: tapenade van vooral zongedroogde tomaten is rood, niet zwart. main: het hoofdingrediënt dat in de naam van het gerecht zit en dat je op een foto moet kunnen zien, in 1 Engels woord, zoals het los bekend is: bij een salade met gerookte kip "chicken". Leeg als de naam geen ingrediënt noemt dat je kunt herkennen, zoals bij goulashsoep, minestrone of tapenade. striking: het ene ingrediënt, in 1 of 2 Engelse woorden, dat je bij dit gerecht meteen ziet en dat je op een foto zou missen: bij een salade met gerookte kip en mango "mango". Neem alleen iets dat dit gerecht anders maakt dan het gewone gerecht; anders leeg, zoals bij kruidenboter of goulashsoep. striking_terms: is striking ingevuld, dan het soort gerecht met alleen dat ingrediënt erbij, zo kort mogelijk, eerst in het Engels en dan in het Nederlands: "mango salad" en "mangosalade". Anders een lege lijst.`;

const MORE_PAGES = `Er zijn meerdere foto's. Samen vormen ze één recept, bijvoorbeeld pagina 1 en 2, of een foto van de ingrediënten en een van de bereiding. Geef één recept terug:
- Neem elk ingrediënt maar één keer op, ook als het op meer foto's te zien is.
- Neem elke alinea van de bereiding maar één keer op, in de juiste volgorde. Loopt een alinea door op de volgende foto, maak er dan één stap van.
- Staat er op een foto iets dat niet bij dit recept hoort (bijvoorbeeld een ander recept op dezelfde pagina), laat dat weg.`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Calls one of our Supabase functions as the signed-in user. */
function rpc(name: string, token: string) {
  return fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
}

/** A photo from a photo bank to offer with the recipe. shows: what is on it, in a few words. */
type StockPhoto = { type: string; data: string; credit: string; link: string; source: string; shows: string };

/** What the reading step found out about the dish, used to find and check a photo. */
type Dish = { title: string; name_en: string; search_terms: string[]; names_local?: string[]; looks: string; main?: string; striking?: string; striking_terms?: string[] };

/**
 * A photo that might show the dish: a small preview for checking, and the bigger picture to keep. The id is only for
 * photo banks that give the same photo a different address in each search. maker: empty if unknown. tags: Pixabay's keywords.
 */
type Candidate = { id?: string; tags?: string; preview: string; full: string; maker: string; credit: string; link: string; source: string };

/**
 * A photo Claude looked at. fills: the dish itself is what you see; score: 0 (something else) to 3 (this dish).
 * main, striking: you can see that ingredient of the dish (Dish.main, Dish.striking). complete: nothing of those two is missing.
 * before: what a user did with this photo the last time it was offered for this dish.
 */
type Judged = {
  c: Candidate;
  img: { type: ImageType; data: string };
  shows: string;
  fills: boolean;
  score: number;
  main?: boolean;
  striking?: boolean;
  complete: boolean;
  before?: "gekozen" | "niet gekozen";
};

/** Good enough to use as the photo of this dish. A person who chose it knows better than Claude. */
const fits = (j: Judged) => j.before === "gekozen" || (j.fills && j.score >= 2);

/** One earlier choice: the photos that were offered for a dish, and which one was taken (null: none of them). Table photo_choices. */
type Choice = { dish: string; options: { link: string; shows: string }[]; chosen: number | null };

/** The latest choices, newest first. Empty if they can't be read: then the photos are judged without them. */
async function earlierChoices(token: string): Promise<Choice[]> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/photo_choices?select=dish,options,chosen&order=created_at.desc&limit=200`, {
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) throw new Error(`Supabase gaf ${res.status}`);
    return ((await res.json()) as Choice[]).filter((c) => Array.isArray(c.options) && c.options.length);
  } catch (e) {
    console.error("Eerdere fotokeuzes niet gelezen:", String(e));
    return [];
  }
}

/** What stays the same when Pixabay gives the same photo a Dutch address one time and an English one the next. */
const photoOf = (link: string) => /^https:\/\/pixabay\.com\/.*?(\d+)\/?$/.exec(link)?.[1] ?? link;

const sameDish = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What Claude gets to read about the earlier choices: this dish first, then the latest others, 20 at most. Empty if there are none. */
function choicesAsText(choices: Choice[], dish: Dish): string {
  const same = choices.filter((c) => sameDish(c.dish, dish.name_en));
  const lines = [...same, ...choices.filter((c) => !same.includes(c))].slice(0, 20).map((c) => {
    const quote = (o: Choice["options"][number]) => `"${String(o.shows).slice(0, 120)}"`;
    const taken = c.chosen === null ? undefined : c.options[c.chosen];
    const rest = c.options.filter((o) => o !== taken).map(quote).join(", ");
    return `- ${c.dish}: ${taken ? `gekozen ${quote(taken)}` : "geen van de foto's gekozen"}${rest ? `; niet gekozen ${rest}` : ""}`;
  });
  return lines.length
    ? "Zo kozen de gebruikers van dit kookboek eerder zelf een foto. De omschrijvingen zijn van foto's die ze toen te zien kregen:\n" +
        `${lines.join("\n")}\n` +
        "Kijk wat de gekozen foto's gemeen hebben, zoals hoe het gerecht erbij ligt, wat eromheen staat en de kleur. Laat dat meewegen als je twijfelt tussen twee scores, en bij choice. Een keuze bij hetzelfde gerecht weegt het zwaarst. Wat bij fills en score staat, blijft gelden.\n\n"
    : "";
}

/** For filter: lets every photo through once, and the photos in done not at all. */
function once(done: Candidate[] = []) {
  const seen = new Set(done.map((c) => c.id ?? c.full));
  return (c: Candidate) => {
    const id = c.id ?? c.full;
    return !seen.has(id) && !!seen.add(id);
  };
}

const UA = { "User-Agent": "OnsKookboek/1.0 (recepten-app)" };

/** Photos whose title starts with the search term first: "Kräuterbutter" shows the butter, "Steak mit Kräuterbutter" the steak. */
function namedFirst<T>(term: string, photos: T[], title: (p: T) => string | undefined): T[] {
  const named = (p: T) => (title(p) ?? "").toLowerCase().startsWith(term.toLowerCase());
  return [...photos.filter(named), ...photos.filter((p) => !named(p))];
}

/**
 * Openverse: free-to-use photos (Creative Commons) from all over the internet, mostly Flickr. No key needed.
 * Only licences that allow changing the photo (we resize it). The maker and licence must be named.
 */
async function openverse(term: string, ms: number, size = 6): Promise<Candidate[]> {
  const url =
    `https://api.openverse.org/v1/images/?q=${encodeURIComponent(term)}` +
    `&license_type=modification&category=photograph&mature=false&page_size=${size}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`Openverse gaf ${res.status}`);
  const found = (await res.json()) as {
    results?: { title?: string; url: string; thumbnail: string; creator?: string; license: string; license_version?: string; foreign_landing_url: string }[];
  };
  return namedFirst(term, found.results ?? [], (h) => h.title).map((h) => {
    const licence = `CC ${h.license.toUpperCase()}${h.license_version ? ` ${h.license_version}` : ""}`;
    return {
      preview: h.thumbnail,
      full: h.url,
      maker: h.creator ?? "",
      credit: h.creator ? `${h.creator} (${licence})` : licence,
      link: h.foreign_landing_url,
      source: "Openverse",
    };
  });
}

/**
 * Wikimedia Commons: free-to-use photos, no key needed. The search is often too busy; it then answers 200 with an
 * error in the text, so that is checked, and it gets one more try.
 */
async function commons(term: string, ms: number): Promise<Candidate[]> {
  const url =
    "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=12" +
    `&gsrsearch=${encodeURIComponent(`${term} filetype:bitmap`)}&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=640`;
  type Page = {
    index: number;
    title: string;
    imageinfo?: { thumburl?: string; url: string; descriptionurl: string; mime: string; extmetadata?: Record<string, { value?: unknown } | undefined> }[];
  };
  const until = Date.now() + ms;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(Math.max(1, until - Date.now())) });
    const found = res.ok ? ((await res.json()) as { error?: { code?: string }; query?: { pages?: Record<string, Page> } }) : null;
    if (!found || found.error) {
      if (attempt === 1 && until - Date.now() > 2_000) {
        await new Promise((r) => setTimeout(r, 1_000));
        continue;
      }
      throw new Error(`Wikimedia Commons gaf ${found?.error?.code ?? res.status}`);
    }
    const pages = Object.values(found.query?.pages ?? {}).sort((a, b) => a.index - b.index);
    return namedFirst(term, pages, (p) => p.title.replace(/^[^:]*:/, "")).flatMap((p) => {
      const info = p.imageinfo?.[0];
      if (!info || !IMAGE_TYPES.includes(info.mime as ImageType)) return [];
      const meta = (key: string) => String(info.extmetadata?.[key]?.value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
      const licence = meta("LicenseShortName");
      const preview = info.thumburl ?? info.url;
      // The thumbnail (640 to 960 pixels wide) is big enough to keep: the app stores at most 900 pixels.
      return [{ preview, full: preview, maker: meta("Artist"), credit: [meta("Artist"), licence && `(${licence})`].filter(Boolean).join(" "), link: info.descriptionurl, source: "Wikimedia Commons" }];
    });
  }
}

/** Pixabay's rules: the same search may only be asked once in 24 hours. Kept as long as this server runs. */
const pixabayCache = new Map<string, { at: number; photos: Candidate[] }>();

/**
 * Pixabay: free to use and to change; the picture must be downloaded, not linked to. Only used if PIXABAY_API_KEY is set.
 * Its keywords are in many languages, so it can be searched in Dutch.
 */
async function pixabay(key: string, term: string, lang: "nl" | "en", ms: number): Promise<Candidate[]> {
  const id = `${lang} ${term}`;
  const kept = pixabayCache.get(id);
  if (kept && Date.now() - kept.at < 24 * 3600_000) return kept.photos;
  const url =
    `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(term)}&lang=${lang}` +
    "&image_type=photo&safesearch=true&per_page=30";
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`Pixabay gaf ${res.status}`);
  const found = (await res.json()) as { hits?: { id: number; pageURL: string; tags?: string; user: string; webformatURL: string; largeImageURL: string }[] };
  const photos = namedFirst(term, found.hits ?? [], (h) => h.tags).map((h) => ({
    id: `pixabay ${h.id}`, tags: h.tags, preview: h.webformatURL, full: h.largeImageURL, maker: h.user, credit: h.user, link: h.pageURL, source: "Pixabay",
  }));
  pixabayCache.set(id, { at: Date.now(), photos });
  return photos;
}

/** Pexels (free to use and to change). Only used if PEXELS_API_KEY is set (Pexels gave out no new keys on 8 Nov 2026). */
async function pexels(key: string, term: string, ms: number): Promise<Candidate[]> {
  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(term)}&per_page=4`;
  const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`Pexels gaf ${res.status}`);
  const found = (await res.json()) as { photos?: { url: string; photographer: string; src: { medium: string; large: string } }[] };
  return (found.photos ?? []).map((p) => ({ preview: p.src.medium, full: p.src.large, maker: p.photographer, credit: p.photographer, link: p.url, source: "Pexels" }));
}

/** Fetches a picture as base64, or null if that doesn't work (in time). */
async function fetchImage(src: string, ms: number, maxBytes: number): Promise<{ type: ImageType; data: string } | null> {
  try {
    const res = await fetch(src, { headers: UA, signal: AbortSignal.timeout(ms) });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim().toLowerCase() as ImageType;
    if (!IMAGE_TYPES.includes(type) || Number(res.headers.get("content-length")) > maxBytes) {
      res.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length && bytes.length <= maxBytes ? { type, data: bytes.toString("base64") } : null;
  } catch {
    return null;
  }
}

/**
 * Finds photos of the dish for a recipe without one, best first, for the user to choose one from. Collects candidates
 * from Openverse (all over the internet, Creative Commons) and, if they have a key, Pixabay and Pexels; then Claude
 * looks at them. If none clearly shows this dish, there is one more round with the German, Dutch and French name, in
 * Openverse and Wikimedia Commons. At most about 35 seconds.
 * earlier: what users chose before, to put the photos first that they are likely to choose.
 * count: how many at most. With 1 nobody chooses, so then only a photo that clearly shows this dish: none is better than a wrong one.
 */
async function stockPhotos(client: Anthropic, dish: Dish, count: number, earlier: Promise<Choice[]>): Promise<StockPhoto[]> {
  const deadline = Date.now() + 35_000;
  const left = () => deadline - Date.now();
  // Photo banks find little with long search terms ("no-bake chocolate fridge cake": nothing, "biscuit cake": a lot),
  // so every pair of words next to each other is tried too ("chocolate biscuit", "biscuit cake", …), after the
  // full terms. Pairs with only general words would give random photos.
  // The common name goes first: it finds the most ("tapenade": 20, "tomato tapenade": 1), and Openverse allows few searches a day.
  const general = ["dish", "dishes", "food", "meal", "recipe", "plate", "bowl", "homemade", "slice", "slices", "cake", "dutch", "no-bake", "with"];
  const clean = (list: string[]) =>
    list.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean);
  // With its striking ingredient too: "chicken salad" gives no mango, and "mango chicken salad" mostly chicken.
  const special = dish.striking ? clean(dish.striking_terms ?? []).slice(0, 2) : [];
  const full = clean([dish.name_en, ...special.slice(0, 1), ...dish.search_terms]);
  const pairs = full.flatMap((t) => {
    const w = t.split(" ");
    return w.slice(0, -1).map((_, i) => `${w[i]} ${w[i + 1]}`);
  });
  const terms = [...new Set([...full, ...pairs])]
    .filter((t) => t.length >= 4 && t.split(" ").some((w) => !general.includes(w)))
    .slice(0, 12);

  // 1. Candidates. Openverse first, three search terms at a time (it gets stuck with more), until there are enough.
  //    Pixabay and Pexels (only with a key) search at the same time. Pixabay gets the ordinary Dutch and English name.
  //    From Vercel's servers Openverse sometimes doesn't answer at all: if a whole round gets no answer, stop asking it.
  const settle = async (jobs: Promise<Candidate[]>[]) => {
    const results = await Promise.allSettled(jobs);
    for (const r of results) if (r.status === "rejected") console.error("Fotobank:", String(r.reason));
    return { lists: results.map((r) => (r.status === "fulfilled" ? r.value : [])), answered: results.some((r) => r.status === "fulfilled") };
  };
  // The first photo of each search term, then the second of each, and so on: otherwise the first term takes all the
  // places ("smoked chicken salad" gave six photos of steak and snack boards, and those of "chicken salad" were never looked at).
  const inTurn = (lists: Candidate[][]) =>
    Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
  const pexKey = process.env.PEXELS_API_KEY;
  const pixKey = process.env.PIXABAY_API_KEY;
  const dutch = clean([dish.names_local?.[1] ?? "", dish.title])[0];
  const english = clean([dish.name_en])[0];
  // "chicken mango salad", if both are known: gives the chicken with mango salad that "mango salad" doesn't.
  const both = clean([dish.main ?? "", dish.striking ?? ""]);
  const together = both.length === 2 && special[0] ? `${both[0]} ${special[0]}` : undefined;
  const asks: [string | undefined, "nl" | "en"][] = [[together, "en"], [special[1], "nl"], [special[0], "en"], [dutch, "nl"], [english, "en"]];
  const pixabayFound = settle(pixKey ? asks.flatMap(([term, lang]) => (term ? [pixabay(pixKey, term, lang, 6_000)] : [])) : []);
  const reserves = settle(pexKey ? terms.slice(0, 8).map((t) => pexels(pexKey, t, 8_000)) : []);
  const lists: Candidate[][] = [];
  let answers = true;
  const asked = new Set<string>();
  for (let i = 0; i < terms.length && lists.flat().length < 6 && left() > 20_000; i += 3) {
    const now = terms.slice(i, i + 3);
    now.forEach((t) => asked.add(t));
    const round = await settle(now.map((t) => openverse(t, 6_000)));
    lists.push(...round.lists);
    if (!round.answered) {
      console.log("Openverse geeft geen antwoord");
      answers = false;
      break;
    }
  }
  const fromOpenverse = lists.flat().length;
  // The Dutch and the English search often find the same photo, each with its own address. Counted twice, eight places held four photos.
  // Photos with both the main and the striking ingredient as keywords go first: the only salad with chicken and mango was
  // number 11 for "mango salad", and just the first two of each search get a place.
  const fromPix = (await pixabayFound).lists;
  const hasBoth = (c: Candidate) => both.length === 2 && both.every((w) => c.tags?.toLowerCase().includes(w));
  const fromPixabay = [...inTurn(fromPix.map((l) => l.filter(hasBoth))).slice(0, 4), ...inTurn(fromPix)].filter(once());
  const fromPexels = inTurn((await reserves).lists);
  const places = together ? 10 : 8;
  const found = [...fromPixabay.slice(0, places), ...inTurn(lists), ...fromPexels];
  const unique = found.filter(once()).slice(0, fromPixabay.length ? places + 8 : 12);
  console.log(
    `Foto zoeken: ${fromPixabay.length} van Pixabay (${pixKey ? asks.flatMap(([term]) => term ?? []).join(" | ") : "geen sleutel"}), ` +
      `${fromOpenverse} van Openverse, ${fromPexels.length} van Pexels (${terms.join(" | ")})`,
  );
  const choices = await earlier;
  let judged = await judgePhotos(client, dish, unique, choices, left);

  // 2. Nothing suitable: once more with the names people elsewhere give their own photos. "herb butter" only gave
  //    shrimps and potatoes with it, "Kräuterbutter" the butter itself. Commons is asked one name at a time, as it wants.
  const local = [...new Set(clean(dish.names_local ?? []))].filter((t) => t.length >= 4).slice(0, 3);
  if (!judged.some(fits) && local.length && left() > 15_000) {
    const fresh = answers ? local.filter((t) => !asked.has(t)) : [];
    const fromCommons = async () => {
      const each: Candidate[][] = [];
      for (const t of local) if (left() > 12_000) each.push(...(await settle([commons(t, 4_000)])).lists);
      return each;
    };
    const more = (await Promise.all([settle(fresh.map((t) => openverse(t, 5_000, 12))).then((r) => r.lists), fromCommons()])).map(inTurn);
    // Not the photos Claude already turned down.
    const isNew = once(unique);
    const extra = more.flatMap((list) => list.filter(isNew).slice(0, 8));
    console.log(`Foto zoeken, tweede ronde: ${more[0].length} van Openverse, ${more[1].length} van Wikimedia Commons (${local.join(" | ")})`);
    judged = [...(await judgePhotos(client, dish, extra, choices, left)), ...judged];
  }

  // 3. The bigger version of the best photos; the preview will do if that fails.
  //    A photo that turns out to be unusable makes room for the next one.
  const best = count > 1 ? varied(judged) : judged.filter(fits);
  const photos: StockPhoto[] = [];
  while (photos.length < count && best.length) {
    const ready = await Promise.all(
      best.splice(0, count - photos.length).map(async (j) => {
        const big = j.c.full !== j.c.preview && left() > 2_000 ? await fetchImage(j.c.full, Math.min(8_000, left()), 2 * 1024 * 1024) : null;
        const img = (big && (await smaller(big))) ?? (await smaller(j.img));
        return img && { ...img, credit: j.c.credit, link: j.c.link, source: j.c.source, shows: j.shows };
      }),
    );
    photos.push(...ready.filter((p) => p !== null));
  }
  console.log(`Foto's om uit te kiezen: ${photos.length}${photos.map((p) => `\n${p.source}, ${p.credit}, ${p.link}`).join("")}`);
  return photos;
}

/**
 * The photos to offer, best first: first the ones that clearly show this dish, then the ones that look like it, last
 * the ones where it lies small next to other food. Within each group:
 * - The ones passed over for this dish before go last: they make room for photos nobody has seen yet.
 * - Photos with everything you expect go first: a chicken salad without mango wasn't right, and a mango salad without
 *   chicken wasn't either. That also goes before the photo chosen last time, which may have been the best of a poor lot.
 * - Then the photo someone chose for this dish before, and then the ones with the striking ingredient.
 * - The makers take turns: photo banks have whole series of the same bowl of soup, and then there is nothing to choose.
 */
function varied(judged: Judged[]): Judged[] {
  const group = (j: Judged) => (fits(j) ? 0 : j.fills ? 1 : 2);
  const place = (a: Judged, b: Judged) =>
    group(a) - group(b) ||
    Number(a.before === "niet gekozen") - Number(b.before === "niet gekozen") ||
    Number(b.complete) - Number(a.complete) ||
    Number(b.before === "gekozen") - Number(a.before === "gekozen");
  const turns = new Map<string, number>();
  return judged
    .filter((j) => j.score >= 1 || fits(j))
    .sort((a, b) => place(a, b) || Number(!!b.striking) - Number(!!a.striking) || b.score - a.score)
    .map((j) => {
      const maker = `${j.c.source} ${j.c.maker}`;
      const turn = j.c.maker ? (turns.get(maker) ?? 0) : 0;
      turns.set(maker, turn + 1);
      return { j, turn };
    })
    .sort((a, b) => place(a.j, b.j) || a.turn - b.turn)
    .map(({ j }) => j);
}

/**
 * At most 900 pixels, as the app stores it: five photos have to fit in one answer (Vercel sends at most 4.5 MB).
 * Null if it can't be used as a recipe photo: a narrow strip or a tiny picture (same limits as cropSmall in src/util.ts).
 */
async function smaller(img: { type: ImageType; data: string }): Promise<{ type: ImageType; data: string } | null> {
  try {
    const { default: sharp } = await import("sharp");
    const { data, info } = await sharp(Buffer.from(img.data, "base64"))
      .rotate()
      .resize(900, 900, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    const shape = info.width / info.height;
    if (shape < 0.4 || shape > 2.5 || Math.max(info.width, info.height) < 250) return null;
    return { type: "image/jpeg", data: data.toString("base64") };
  } catch (e) {
    console.error("Foto verkleinen mislukt:", e);
    return null;
  }
}

/** Lets Claude look at the candidates and give each a score, knowing what users chose before. Returns them best first. */
async function judgePhotos(client: Anthropic, dish: Dish, unique: Candidate[], choices: Choice[], left: () => number): Promise<Judged[]> {
  if (!unique.length) return [];
  if (left() < 8_000) {
    console.log("Foto zoeken: te weinig tijd over om de foto's te keuren");
    return [];
  }

  // Small previews, so Claude can look at them all at once.
  const previews = await Promise.all(unique.map((c) => fetchImage(c.preview, Math.min(6_000, left() - 6_000), 1.5 * 1024 * 1024)));
  const shown = unique.map((c, i) => ({ c, img: previews[i] })).filter((x) => x.img) as { c: Candidate; img: { type: ImageType; data: string } }[];
  if (!shown.length) {
    console.log(`Foto zoeken: geen van de ${unique.length} voorbeelden kon worden opgehaald`);
    return [];
  }
  if (left() < 4_000) {
    console.log("Foto zoeken: te weinig tijd over om de foto's te keuren");
    return [];
  }

  const main = dish.main?.trim();
  const striking = dish.striking?.trim();
  const expected = [main, striking].filter(Boolean).join(" of ");

  // Claude scores each photo and picks the best, or none. It first says of each photo what fills it:
  // without that it once took a dish of rolls with a small bowl of black tapenade for a red tapenade, and turned
  // down eight photos of minestrone at once although three were good.
  const check = await logged("foto kiezen", client.messages.create(
    {
      model: MODEL,
      max_tokens: 6000,
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: {
              photos: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    photo: { type: "integer" },
                    shows: { type: "string" },
                    ...(main && { main: { type: "boolean" } }),
                    ...(striking && { striking: { type: "boolean" } }),
                    fills: { type: "boolean" },
                    score: { type: "integer", enum: [0, 1, 2, 3] },
                  },
                  required: ["photo", "shows", ...(main ? ["main"] : []), ...(striking ? ["striking"] : []), "fills", "score"],
                  additionalProperties: false,
                },
              },
              choice: { type: "integer" },
            },
            required: ["photos", "choice"],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: "user",
          content: [
            ...shown.flatMap(({ img }, n): Anthropic.ContentBlockParam[] => [
              { type: "text", text: `Foto ${n + 1}:` },
              { type: "image", source: { type: "base64", media_type: img.type, data: img.data } },
            ]),
            {
              type: "text",
              text:
                `Gerecht: ${dish.title} (in het Engels: ${dish.name_en}). Zo ziet het eruit: ${dish.looks}\n\n` +
                "Welke foto is geschikt als foto bij dit recept? Beoordeel in photos eerst elke foto apart:\n" +
                "- photo: het nummer van de foto.\n" +
                "- shows: in hooguit 12 woorden wat het grootste deel van het beeld vult en welke kleur dat heeft.\n" +
                (main ? `- main: true als er duidelijk ${main} op de foto te zien is.\n` : "") +
                (striking ? `- striking: true als er duidelijk ${striking} op de foto te zien is.\n` : "") +
                "- fills: true als dit gerecht zelf is wat je bij shows noemt. Ligt het klein op of naast ander eten, dan false: een biefstuk met een klontje kruidenboter is een foto van biefstuk, niet van kruidenboter. Een smeersel op brood of toast telt wel als het gerecht zelf.\n" +
                "- score: hoe goed de foto bij dit recept past.\n" +
                `  3 = dit gerecht, in dezelfde kleur en met ongeveer dezelfde ingrediënten.${expected ? ` Zie je geen ${expected}, dan hooguit 2.` : ""}\n` +
                "  2 = hetzelfde soort gerecht, met andere groenten, ander fruit, een andere garnering of een iets andere kleur. Wie dit recept opent, vindt de foto logisch. Bijvoorbeeld een salade met kip zonder de mango uit het recept, of toast met een donkerder rode tapenade.\n" +
                "  1 = lijkt erop, maar het is een ander gerecht of een duidelijk andere variant, zoals zwarte olijventapenade bij een rode tapenade.\n" +
                "  0 = iets anders, of een foto met mensen, gebouwen, grote tekst, een logo of een verpakking, of een onscherpe of donkere foto.\n\n" +
                choicesAsText(choices, dish) +
                "Een foto met score 2 is goed genoeg: die is beter dan geen foto. " +
                "Geef daarna choice = het nummer van de mooiste foto met de hoogste score waarbij fills true is, of 0 als geen enkele foto met fills true score 2 of 3 heeft.",
            },
          ],
        },
      ],
    },
    { signal: AbortSignal.timeout(Math.max(3_000, left())) }, // over all tries together; timeout would start again for each try
  ));
  if (check.stop_reason !== "end_turn") throw new Error(`Fotocheck zonder bruikbaar antwoord (stop_reason ${check.stop_reason})`);
  const text = check.content.find((b) => b.type === "text")?.text ?? "";
  const { photos = [], choice = 0 } = JSON.parse(text || "{}") as {
    photos?: { photo: number; shows: string; main?: boolean; striking?: boolean; fills: boolean; score: number }[];
    choice?: number;
  };
  // The scores decide, not the choice: with a yes or no per photo the same photo of a red tapenade was taken one time and
  // turned down the next, and Claude sometimes chose a photo it had just judged unsuitable. The choice settles a tie.
  const before = (link: string): Judged["before"] => {
    const last = choices.find((c) => sameDish(c.dish, dish.name_en) && c.options.some((o) => photoOf(o.link) === photoOf(link)));
    return last && (photoOf(last.options[last.chosen ?? -1]?.link ?? "") === photoOf(link) ? "gekozen" : "niet gekozen");
  };
  const judged = photos
    .filter((j, i) => shown[j.photo - 1] && photos.findIndex((p) => p.photo === j.photo) === i)
    .map((j) => ({
      ...shown[j.photo - 1],
      ...j,
      complete: (!main || !!j.main) && (!striking || !!j.striking),
      before: before(shown[j.photo - 1].c.link),
    }))
    .sort((a, b) => b.score - a.score || Number(b.photo === choice) - Number(a.photo === choice));
  const chosen = judged.find(fits)?.photo ?? 0;
  // Best photos first: the log cuts off long lines.
  console.log(
    `Fotocheck "${dish.name_en}" (${dish.looks}), keuze ${chosen}${choice !== chosen ? ` (Claude noemde ${choice})` : ""}:\n` +
      judged.map((j) => `${j.photo}. ${j.shows} (vult het beeld: ${j.fills ? "ja" : "nee"}, score: ${j.score}${j.main ? `, met ${main}` : ""}${j.striking ? `, met ${striking}` : ""}${j.before ? `, eerder ${j.before}` : ""}) ${j.c.link}`).join("\n"),
  );
  return judged;
}

/**
 * For each photo: how many degrees it must be turned clockwise so the text stands upright and level
 * (for example 90 for a page on its side, or -4 for a slightly crooked photo), and whether the recipe
 * text is handwritten. The app does the turning.
 */
async function inspectPhotos(
  client: Anthropic,
  images: { type: ImageType; data: string }[],
): Promise<{ turns: number[]; handwritten: boolean[] }> {
  const response = await logged("rechtzetten", client.messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: {
      effort: "low",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            photos: {
              type: "array",
              items: {
                type: "object",
                properties: { turn: { type: "integer" }, handwritten: { type: "boolean" } },
                required: ["turn", "handwritten"],
                additionalProperties: false,
              },
            },
          },
          required: ["photos"],
          additionalProperties: false,
        },
      },
    },
    messages: [
      {
        role: "user",
        content: [
          ...images.flatMap((img, n): Anthropic.ContentBlockParam[] => [
            { type: "text", text: `Foto ${n + 1}:` },
            { type: "image", source: { type: "base64", media_type: img.type, data: img.data } },
          ]),
          {
            type: "text",
            text:
              "Dit zijn foto's van een recept. Kijk per foto naar de tekst.\n" +
              "- turn: hoeveel graden moet de foto met de klok mee gedraaid worden zodat de tekst rechtop en recht staat, " +
              "zodat je hem gewoon van links naar rechts kunt lezen? Staat de tekst op zijn kant met de bovenkant van de regels naar links, " +
              "dan is dat 90; met de bovenkant naar rechts -90; op zijn kop 180. Staat de tekst al bijna recht, geef dan de kleine schuinte " +
              "(bijvoorbeeld 4 of -3), of 0 als hij recht staat.\n" +
              "- handwritten: true als het recept of een deel ervan met de hand geschreven is, ook als alleen een paar hoeveelheden met de hand zijn verbeterd. " +
              "Geef alleen false als je zeker weet dat alles gedrukt of getypt is.\n" +
              `Geef photos: een lijst met ${images.length} ${images.length === 1 ? "item" : "items"}, één per foto, in dezelfde volgorde.`,
          },
        ],
      },
    ],
  }));
  if (response.stop_reason !== "end_turn") throw new Error(`Geen bruikbaar antwoord (stop_reason ${response.stop_reason})`);
  const text = response.content.find((b) => b.type === "text")?.text ?? "";
  const photos = (JSON.parse(text || "{}") as { photos?: unknown }).photos;
  const at = (i: number) => (Array.isArray(photos) ? ((photos[i] ?? {}) as { turn?: unknown; handwritten?: unknown }) : {});
  return {
    turns: images.map((_, i) => {
      const t = Number(at(i).turn);
      if (!Number.isFinite(t)) return 0;
      const n = ((Math.round(t) % 360) + 540) % 360 - 180; // -180 … 179
      return Math.abs(n) < 2 ? 0 : n;
    }),
    handwritten: images.map((_, i) => at(i).handwritten === true),
  };
}

const TRANSCRIBE_PROMPT = `Dit is een foto van een handgeschreven recept. Schrijf alle tekst letterlijk over, regel voor regel, in de taal van het recept. Verzin niets en vertaal niets.
- De foto staat rechtop, maar het handschrift kan slordig zijn. Lees een onduidelijk woord als het woord dat in dit recept past: een bestaand ingrediënt, een eenheid, of de bekende naam van het gerecht.
- Is een getal of woord doorgestreept en verbeterd, schrijf dan alleen de verbetering.
- Staat er bij een ingrediënt later een andere hoeveelheid bijgeschreven, terwijl de eerste niet is doorgestreept, neem dan de bijgeschreven hoeveelheid en zet de eerste tussen haakjes erachter. Staat er "2 teentjes knoflook" met "1 grote" erbij, schrijf dan "1 grote teen knoflook (eerst 2)". Een bereik zoals "1-2 el" is geen wijziging.
- Laat een lege regel tussen alinea's staan.
- Geef alleen de tekst, zonder uitleg.`;

/**
 * Handwriting is hard to read: Opus writes it out first (only the text, so it stays cheap).
 * Returns the text, or null if that didn't work (then the reading step gets the photo itself).
 */
async function transcribe(client: Anthropic, img: { type: ImageType; data: string }): Promise<string | null> {
  try {
    const response = await logged("handschrift uitschrijven", client.messages.create({
      model: TRANSCRIBE_MODEL,
      max_tokens: 8000,
      output_config: { effort: "low" },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: img.type, data: img.data } },
            { type: "text", text: TRANSCRIBE_PROMPT },
          ],
        },
      ],
    }));
    const text = response.content.find((b) => b.type === "text")?.text?.trim();
    return response.stop_reason === "end_turn" && text ? text : null;
  } catch (e) {
    console.error("Uitschrijven mislukt:", e);
    return null;
  }
}

/**
 * Reads the (upright) photos as one recipe. Handwritten photos are first written out by Opus;
 * Haiku then gets that text instead of the photo, and fills in the form (and reads printed photos itself).
 * If Haiku sees handwriting on a photo that was taken for printed, Opus still writes that one out and Haiku fills in
 * the form again: the first check (on a small photo) once missed a note, and the amounts were read wrong without a warning.
 */
async function readRecipe(
  client: Anthropic,
  images: { type: ImageType; data: string }[],
  handwritten: boolean[] = [],
  again = true,
): Promise<Anthropic.Message & { handwritingUnsure: boolean; dishPhoto?: DishPhoto }> {
  const start = Date.now();
  const texts = await Promise.all(images.map((img, i) => (handwritten[i] ? transcribe(client, img) : Promise.resolve(null))));
  const anyText = texts.some(Boolean);
  const label = images.length > 1 || anyText;
  const content = images.flatMap((img, n): Anthropic.ContentBlockParam[] => {
    const text = texts[n];
    if (text) return [{ type: "text", text: `Foto ${n + 1} is handgeschreven. Dit is de uitgeschreven tekst ervan:\n"""\n${text}\n"""` }];
    return [
      ...(label ? [{ type: "text" as const, text: `Foto ${n + 1}:` }] : []),
      { type: "image", source: { type: "base64", media_type: img.type, data: img.data } },
    ];
  });
  const extra = anyText
    ? "\n\nVan een handgeschreven foto krijg je de uitgeschreven tekst in plaats van de foto. Neem die tekst over zoals hij is uitgeschreven (ook de naam van het recept); verbeter hem niet. Op zo'n foto staat geen afbeelding van het gerecht."
    : "";
  const response = await logged("recept lezen", client.messages.create({
    model: READ_MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [
      {
        role: "user",
        content: [...content, { type: "text", text: (images.length > 1 ? `${PROMPT}\n\n${MORE_PAGES}` : PROMPT) + extra }],
      },
    ],
  }));
  // Handwriting that Opus didn't write out was read by the reading model itself, which makes more mistakes: the app says so.
  const result = Object.assign(response, { handwritingUnsure: images.some((_, i) => handwritten[i] && !texts[i]) });
  if (!again || response.stop_reason !== "end_turn") return result;

  const read = JSON.parse(response.content.find((b) => b.type === "text")?.text || "{}") as Read;
  const missed = images.map((_, i) => !handwritten[i] && !!read.handwritten?.includes(i + 1));
  if (!missed.some(Boolean)) return result;
  // The function may run for two minutes, and looking for a photo still has to follow.
  const time = Date.now() - start < 45_000;
  console.log(`Handschrift gemist bij het rechtzetten${time ? ": alsnog uitschrijven" : ", geen tijd meer om het uit te schrijven"}`);
  if (time) {
    try {
      const better = await readRecipe(client, images, images.map((_, i) => handwritten[i] || missed[i]), false);
      // A picture of the dish can only be found on the photo itself, so that comes from the first time.
      if (better.stop_reason === "end_turn") return Object.assign(better, { dishPhoto: read.dish_photo });
    } catch (e) {
      console.error("Opnieuw lezen mislukt:", e);
    }
  }
  return Object.assign(result, { handwritingUnsure: true });
}

type Read = { handwritten?: number[]; title?: string; servings?: number; ingredients?: { qty: string; unit: string; name: string }[]; steps?: string[]; dish?: Omit<Dish, "title">; dish_photo?: DishPhoto };

/**
 * A recipe without instructions (often a handwritten note with only the ingredients): Claude suggests how to make it.
 * Kept apart from the steps that were read, so the app can say that these were not on the photo. Empty if it can't tell.
 */
async function suggestSteps(client: Anthropic, r: Read): Promise<string[]> {
  const lines = (r.ingredients ?? []).map((i) => `- ${[i.qty, i.unit, i.name].filter(Boolean).join(" ")}`);
  if (!r.title || lines.length < 2) return [];
  const response = await logged("bereiding voorstellen", client.messages.create(
    {
      model: READ_MODEL,
      max_tokens: 4000,
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: { type: "object", properties: { steps: { type: "array", items: { type: "string" } } }, required: ["steps"], additionalProperties: false },
        },
      },
      messages: [
        {
          role: "user",
          content:
            `Van dit recept is alleen de ingrediëntenlijst bewaard. Schrijf er een bereiding bij, zoals dit gerecht gewoonlijk wordt gemaakt.\n\n` +
            `Gerecht: ${r.title}${r.dish?.name_en ? ` (in het Engels: ${r.dish.name_en})` : ""}\n` +
            (r.servings ? `Aantal personen: ${r.servings}\n` : "") +
            `Ingrediënten:\n${lines.join("\n")}\n\n` +
            "Geef steps: 2 tot 8 korte stappen in het Nederlands, in de gebiedende wijs en zonder nummers. " +
            "Gebruik alle ingrediënten uit de lijst en voeg er geen toe, behalve water. De lijst komt van een foto en kan een leesfout bevatten: past een hoeveelheid niet bij dit gerecht (zoals 2 liter water bij kruidenboter), laat dat ingrediënt dan weg uit de stappen en schrijf er niets over. Noem een oventemperatuur of tijd waar de kok die nodig heeft, en laat vlees, kip, vis en ei goed gaar worden. " +
            "Kun je uit de naam en de ingrediënten niet opmaken wat er gemaakt wordt, geef dan een lege lijst.",
        },
      ],
    },
    { signal: AbortSignal.timeout(25_000) },
  ));
  const text = response.content.find((b) => b.type === "text")?.text;
  if (response.stop_reason !== "end_turn" || !text) throw new Error(`Geen bruikbaar antwoord (stop_reason ${response.stop_reason})`);
  return (JSON.parse(text) as { steps: string[] }).steps;
}

type DishPhoto = { photo: number; left: number; top: number; right: number; bottom: number };

/**
 * The edges of the dish picture from pixels (Claude points those out best) to percent (what the app expects).
 * If the size is unknown, or so big that Claude saw a smaller version, the app gets the whole photo.
 */
async function inPercent(d: DishPhoto, images: { data: string }[]): Promise<DishPhoto> {
  const img = images[d.photo - 1];
  if (!img) return d;
  try {
    const { default: sharp } = await import("sharp");
    const { width = 0, height = 0 } = await sharp(Buffer.from(img.data, "base64")).metadata();
    const seenAsSent = width > 0 && height > 0 && Math.max(width, height) <= 2576 && Math.ceil(width / 28) * Math.ceil(height / 28) <= 4784;
    if (seenAsSent) {
      const pct = (px: number, size: number) => (px / size) * 100;
      return { photo: d.photo, left: pct(d.left, width), top: pct(d.top, height), right: pct(d.right, width), bottom: pct(d.bottom, height) };
    }
  } catch (e) {
    console.error("Afmetingen van de foto onbekend:", e);
  }
  return { photo: d.photo, left: 0, top: 0, right: 100, bottom: 100 };
}

export async function POST(request: Request): Promise<Response> {
  if (!SUPABASE_URL || !SUPABASE_KEY || !process.env.ANTHROPIC_API_KEY) {
    console.error("Scan: omgevingsvariabelen ontbreken");
    return json(503, { error: "niet_ingesteld" });
  }

  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return json(401, { error: "niet_ingelogd" });

  // Body: { images: [{ type: "image/jpeg", data: "<base64>" }, ...], wantStock?, wantSteps?, orient?, handwritten? }:
  // één of meer pagina's van hetzelfde recept. orient = eerst alleen kijken hoe ze rechtop moeten en of ze
  // handgeschreven zijn; wantStock = hoeveel foto's er hooguit gezocht mogen worden, want het recept heeft er nog geen (true = 1: app van vóór de fotokeuze); wantSteps = het recept heeft nog geen bereiding; handwritten = per foto, uit die eerste stap.
  const body = await request.text();
  if (body.length > MAX_BYTES) return json(413, { error: "te_groot" });
  let images: { type: ImageType; data: string }[];
  let wantStock = 0;
  let wantSteps = false;
  let orient = false;
  let handwritten: boolean[] = [];
  try {
    const parsed = JSON.parse(body) as { images?: unknown; wantStock?: unknown; wantSteps?: unknown; orient?: unknown; handwritten?: unknown };
    wantStock = Math.min(MAX_STOCK, Math.max(0, Math.floor(Number(parsed.wantStock)) || 0));
    wantSteps = parsed.wantSteps === true;
    orient = parsed.orient === true;
    handwritten = Array.isArray(parsed.handwritten) ? parsed.handwritten.map((h) => h === true) : [];
    const raw = parsed.images;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_PHOTOS) throw new Error("aantal");
    images = raw.map((i: { type?: unknown; data?: unknown }) => {
      const type = String(i?.type ?? "").toLowerCase() as ImageType;
      if (!IMAGE_TYPES.includes(type) || typeof i?.data !== "string" || !i.data) throw new Error("foto");
      return { type, data: i.data };
    });
  } catch {
    return json(415, { error: "geen_foto" });
  }

  // First step of a scan: how far must each photo be turned to stand upright? Doesn't count as a scan.
  if (orient) {
    let member: Response;
    try {
      member = await rpc("is_member", token);
    } catch {
      return json(503, { error: "supabase" });
    }
    if (member.status === 401 || member.status === 403) return json(401, { error: "niet_ingelogd" });
    if (!member.ok) return json(503, { error: "supabase" });
    if ((await member.json().catch(() => false)) !== true) return json(401, { error: "niet_ingelogd" });
    try {
      return json(200, await inspectPhotos(new Anthropic({ timeout: 30_000, maxRetries: 1 }), images));
    } catch (e) {
      // Not being able to check is no reason to stop: the app then has the photos read as they are, and says so.
      console.error("Rechtzetten mislukt:", e);
      return json(503, { error: "claude" });
    }
  }

  // Lid en onder de daglimiet? Dit telt meteen één scan.
  let allowed: Response;
  try {
    allowed = await rpc("use_scan", token);
  } catch {
    return json(503, { error: "supabase" });
  }
  if (allowed.status === 401 || allowed.status === 403) return json(401, { error: "niet_ingelogd" });
  if (!allowed.ok) return json(503, { error: "supabase" });
  if ((await allowed.json().catch(() => false)) !== true) return json(429, { error: "limiet" });

  const refund = () => rpc("refund_scan", token).catch(() => undefined);

  try {
    const client = new Anthropic({ timeout: 120_000, maxRetries: 1 });
    const response = await readRecipe(client, images, handwritten);
    const text = response.content.find((b) => b.type === "text")?.text;
    if (response.stop_reason !== "end_turn" || !text) {
      console.error("Scan: geen bruikbaar antwoord, stop_reason", response.stop_reason);
      await refund();
      return json(422, { error: "onleesbaar" });
    }
    const recipe = JSON.parse(text) as Read;
    if (response.dishPhoto) recipe.dish_photo = response.dishPhoto;
    if (recipe.dish_photo) recipe.dish_photo = await inPercent(recipe.dish_photo, images);
    // Only look on the internet when the scanned photos show no picture of the dish.
    const dishOnScan = (recipe.dish_photo?.photo ?? 0) >= 1;
    // Both are extras: if one fails, the recipe that was read still goes back.
    const [stock, suggested] = await Promise.all([
      wantStock && !dishOnScan && recipe.dish
        ? stockPhotos(client, { ...recipe.dish, title: recipe.title ?? "" }, wantStock, earlierChoices(token)).catch((e) => {
            console.error("Foto zoeken mislukt:", e);
            return [];
          })
        : [],
      wantSteps && !recipe.steps?.length
        ? suggestSteps(client, recipe).catch((e) => {
            console.error("Bereiding voorstellen mislukt:", e);
            return [];
          })
        : [],
    ]);
    return json(200, { ...recipe, ...(wantStock > 1 ? { stock_photos: stock } : { stock_photo: stock[0] ?? null }), suggested_steps: suggested, handwriting_unsure: response.handwritingUnsure });
  } catch (error) {
    await refund();
    if (error instanceof Anthropic.APIError) {
      console.error(`Scan: Claude gaf ${error.status}:`, error.message);
    } else {
      console.error("Scan mislukt:", error);
    }
    return json(503, { error: "claude" });
  }
}
