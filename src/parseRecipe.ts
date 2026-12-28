import { KINDS, MAINS, MEALS, TASTES, type Ingredient } from "./types";

/** A photo from a free photo bank (Pixabay, Openverse, Wikimedia Commons or Pexels) that may go with the recipe. */
export type StockPhoto = { type: string; data: string; credit: string; link: string; source: string; shows: string };

/** What could be read from a recipe photo. Anything not found stays empty. */
export type ParsedRecipe = {
  title: string;
  description: string;
  servings: number | null;
  minutes: number | null;
  ingredients: Ingredient[];
  steps: string[];
  /** Instructions Claude made up because the photos had none; empty when there were. */
  suggestedSteps: string[];
  /** Categories the model suggests, only words from the app's own lists. */
  meals: string[];
  tastes: string[];
  kinds: string[];
  mains: string[];
  /** Where a picture of the finished dish is: which photo (0 = first) and its edges as fractions (0-1). */
  dishPhoto: { index: number; left: number; top: number; right: number; bottom: number } | null;
  /** Matching photos to choose one from, best first (base64), found when the recipe had no photo yet. */
  stockPhotos: StockPhoto[];
  /** The English name of the dish, used to remember which photo was chosen for it. */
  dish: string;
};

const UNITS: [RegExp, string][] = [
  [/^(g|gr|gram|grams)\.?$/i, "g"],
  [/^(kg|kilo|kilogram)\.?$/i, "kg"],
  [/^(ml|milliliter)\.?$/i, "ml"],
  [/^(cl|centiliter)\.?$/i, "cl"],
  [/^(dl|deciliter)\.?$/i, "dl"],
  [/^(l|ltr|liter)\.?$/i, "l"],
  [/^(el|eetl|eetlepel|eetlepels|lepel|lepels)\.?$/i, "el"],
  [/^(tl|thl|theel|theelepel|theelepels|lepeltje|lepeltjes)\.?$/i, "tl"],
  [/^(snufje|snuf|snufjes|mespunt|mespuntje)$/i, "snufje"],
  [/^(stuk|stuks|st|stuk\(s\))\.?$/i, "stuk(s)"],
  [/^(teen|teentje|teentjes|tenen)$/i, "teen"],
  [/^(blik|blikje|blikjes|blikken)$/i, "blik"],
  [/^(bos|bosje|bosjes)$/i, "bos"],
  [/^(plak|plakje|plakjes|plakken)$/i, "plak"],
  [/^(kop|kopje|kopjes)$/i, "kopje"],
];

const unitOf = (word: string) => UNITS.find(([re]) => re.test(word))?.[1] ?? null;

/** "1½" → "1,5", "½" → "1/2": the forms the servings counter can calculate with. */
function normalizeFractions(s: string): string {
  return s
    .replace(/(\d)\s*½/g, "$1,5")
    .replace(/(\d)\s*¼/g, "$1,25")
    .replace(/(\d)\s*¾/g, "$1,75")
    .replace(/½/g, "1/2")
    .replace(/¼/g, "1/4")
    .replace(/¾/g, "3/4")
    .replace(/⅓/g, "1/3")
    .replace(/⅔/g, "2/3");
}

const stripBullet = (s: string) => s.replace(/^[\s\-–—•·*»>]+(?=\S)/, "").trim();
const NUM = String.raw`(?:\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)`;
const QTY = new RegExp(String.raw`^(${NUM}(?:\s*[-–]\s*${NUM})?)\s*(.*)$`);
/** "± 15 g", "ca. 15 g": said behind the name instead, so the amount still counts along with the servings. */
const ABOUT = /^(?:±|\+\/-|ca\.?|circa|ongeveer)\s*(?=\d)/i;
/** "1 à 2" → "1-2". */
const RANGE = new RegExp(String.raw`^(${NUM})\s*(?:à|á|a|tot)\s*(?=\d)`, "i");

/** One ingredient line ("1½ el olijfolie") split into amount, unit and name. */
export function parseIngredient(line: string): Ingredient {
  let s = normalizeFractions(stripBullet(line)).replace(/\s+/g, " ").trim();
  let unit = "";
  if (/\bnaar smaak\b/i.test(s)) {
    unit = "naar smaak";
    s = s.replace(/[,(]?\s*naar smaak\s*\)?/i, " ").trim();
  }
  let qty = "";
  const about = ABOUT.test(s);
  const m = s.replace(ABOUT, "").replace(RANGE, "$1-").match(QTY);
  if (m) {
    qty = m[1].replace(/\s/g, "").replace(/\./g, ",");
    s = m[2];
  }
  if (!unit) {
    const [first, ...rest] = s.split(" ");
    const u = first ? unitOf(first) : null;
    if (u && (qty || u === "snufje")) {
      unit = u;
      s = rest.join(" ");
    }
  }
  // The app has no centiliter: 5 cl → 50 ml.
  if (unit === "cl") {
    const n = Number(qty.replace(",", "."));
    if (qty && !Number.isNaN(n)) {
      qty = String(Math.round(n * 10 * 100) / 100).replace(".", ",");
      unit = "ml";
    } else {
      unit = "";
      s = `cl ${s}`;
    }
  }
  const name = s.replace(/^(van de|van het|van)\s+/i, "").replace(/[;,.]+$/, "").trim();
  return { qty, unit, name: about && name ? `${name} (ongeveer)` : name };
}

const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const int = (v: unknown, max: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 1 && n <= max ? Math.round(n) : null;
};

/** The dish picture as the model gave it (photo number from 1, edges in percent), checked and as fractions. */
function dishPhotoOf(v: unknown): ParsedRecipe["dishPhoto"] {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : NaN);
  const photo = num(o.photo);
  if (!(photo >= 1)) return null;
  const clamp = (x: number) => Math.min(100, Math.max(0, x)) / 100;
  let [left, top, right, bottom] = [o.left, o.top, o.right, o.bottom].map((x) => clamp(num(x)));
  // No usable edges: take the whole photo (for example a photo of the plate itself).
  if ([left, top, right, bottom].some(Number.isNaN) || right - left < 0.1 || bottom - top < 0.1) {
    [left, top, right, bottom] = [0, 0, 1, 1];
  }
  return { index: Math.round(photo) - 1, left, top, right, bottom };
}

/** Only the words that are in the app's list, in the list's order. */
function fromList(v: unknown, list: readonly string[]): string[] {
  const got = new Set(Array.isArray(v) ? v.map((x) => str(x).toLowerCase()) : []);
  return list.filter((w) => got.has(w.toLowerCase()));
}

function stockPhotoOf(v: unknown): StockPhoto[] {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  if (typeof o.data !== "string" || !o.data || typeof o.type !== "string" || !o.type.startsWith("image/")) return [];
  const link = /^https:\/\//.test(str(o.link)) ? str(o.link) : "";
  const source = ["Pixabay", "Openverse", "Wikimedia Commons", "Pexels"].includes(str(o.source)) ? str(o.source) : "een fotobank";
  return [{ type: o.type, data: o.data, credit: str(o.credit), link, source, shows: str(o.shows) }];
}

/** The steps without numbers in front ("1.", "Stap 2:") and without empty ones. */
const stepsOf = (v: unknown) =>
  (Array.isArray(v) ? v : []).map((s) => str(s).replace(/^(stap\s*)?\d{1,2}\s*[.):]\s*/i, "")).filter((s) => s.length > 2);

/** Cleans up what the scanner's AI model returned, so it fits the form's fields and units. */
export function normalizeParsed(raw: unknown): ParsedRecipe {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  let title = str(r.title).replace(/[:.]+$/, "");
  if (title && title === title.toUpperCase()) title = title.charAt(0) + title.slice(1).toLowerCase();

  const ingredients = (Array.isArray(r.ingredients) ? r.ingredients : [])
    .map((i) => {
      const o = (i && typeof i === "object" ? i : {}) as Record<string, unknown>;
      let qty = str(o.qty);
      let unit = str(o.unit);
      let name = str(o.name);
      // The model sometimes puts the whole line in one field and the name again in another
      // ("2 limoenen" + "limoenen"): keep each word once.
      const head = [qty, unit].filter(Boolean).join(" ").toLowerCase();
      const low = name.toLowerCase();
      if (name && (head === low || head.endsWith(` ${low}`))) name = "";
      else if (head && (low === head || low.startsWith(`${head} `))) qty = unit = "";
      else if (qty && low.startsWith(`${qty.toLowerCase()} `)) qty = "";
      // Run qty, unit and name together through the same parser as a typed line,
      // so units are mapped onto the app's list and unknown units stay in the name.
      return parseIngredient([qty, unit, name].filter(Boolean).join(" "));
    })
    .filter((i) => i.name || i.qty);

  const steps = stepsOf(r.steps);

  return {
    title,
    meals: fromList(r.meals, MEALS),
    tastes: fromList(r.tastes, TASTES),
    kinds: fromList(r.kinds, KINDS),
    mains: fromList(r.mains, MAINS),
    dishPhoto: dishPhotoOf(r.dish_photo),
    dish: str((r.dish as { name_en?: unknown } | null | undefined)?.name_en),
    stockPhotos: (Array.isArray(r.stock_photos) ? r.stock_photos : []).flatMap(stockPhotoOf),
    description: str(r.description).slice(0, 400),
    servings: int(r.servings, 99),
    minutes: int(r.minutes, 1440),
    ingredients,
    steps,
    suggestedSteps: steps.length ? [] : stepsOf(r.suggested_steps),
  };
}

/** Lowercase letters and digits only, without accents: "Avocado's," → "avocados". */
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Name of an ingredient for comparing: "Kleine rijpe avocado's" and "kleine rijpe avocado" match. */
const ingredientKey = (name: string) =>
  plain(name.replace(/ \(ongeveer\)$/, "").replace(/['’]s\b/gi, "s"))
    .split(" ")
    .map((w) => (w.length > 4 ? w.replace(/(en|s)$/, "") : w))
    .join(" ");

/**
 * Adds scanned ingredients to the rows already in the form, skipping ones that are already there
 * (same name, and the same amount or no amount on one of them). Returns how many were skipped.
 */
export function mergeIngredients<T extends Ingredient>(
  rows: T[],
  found: Ingredient[],
  make: (i: Ingredient) => T,
): { rows: T[]; skipped: number } {
  const out = [...rows];
  let skipped = 0;
  for (const i of found) {
    const key = ingredientKey(i.name);
    const same = (r: T) =>
      ingredientKey(r.name) === key &&
      (!r.qty.trim() || !i.qty || (plain(r.qty) === plain(i.qty) && r.unit === i.unit));
    const at = key ? out.findIndex(same) : -1;
    if (at < 0) {
      out.push(make(i));
      continue;
    }
    skipped++;
    // Already there without an amount: take the amount from the scan.
    if (!out[at].qty.trim() && i.qty) out[at] = { ...out[at], qty: i.qty, unit: i.unit };
  }
  return { rows: out, skipped };
}

/**
 * Adds scanned steps to the steps already in the form, skipping text that is already there.
 * A step that is part of a longer one counts as the same; the longer text is kept.
 */
export function mergeSteps<T extends { text: string }>(
  rows: T[],
  found: string[],
  make: (text: string) => T,
): { rows: T[]; skipped: number } {
  const out = [...rows];
  let skipped = 0;
  for (const text of found) {
    const key = plain(text);
    if (!key) continue;
    const at = out.findIndex((r) => {
      const k = plain(r.text);
      if (!k) return false;
      if (k === key) return true;
      // Part of a longer step only counts when it is a real piece of text, not one word.
      const [short, long] = k.length < key.length ? [k, key] : [key, k];
      return short.length >= 30 && long.includes(short);
    });
    if (at < 0) {
      out.push(make(text));
      continue;
    }
    skipped++;
    if (key.length > plain(out[at].text).length) out[at] = { ...out[at], text };
  }
  return { rows: out, skipped };
}

/** The result as readable text, for "Herkende tekst bekijken". */
export function parsedAsText(p: ParsedRecipe): string {
  const meta = [p.servings && `${p.servings} personen`, p.minutes && `${p.minutes} minuten`].filter(Boolean).join(" · ");
  const lines = [p.title, p.description, meta].filter(Boolean);
  if (p.ingredients.length) lines.push("", "Ingrediënten", ...p.ingredients.map((i) => `- ${[i.qty, i.unit, i.name].filter(Boolean).join(" ")}`));
  if (p.steps.length) lines.push("", "Bereiding", ...p.steps.map((s, n) => `${n + 1}. ${s}`));
  return lines.join("\n").trim();
}
