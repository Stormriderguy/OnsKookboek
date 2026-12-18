// Voedingswaarden in de app: de koppeling van een recept ophalen, zo nodig aanvullen via api/nutrition.ts,
// en NEVO-producten zoeken. Het rekenwerk zelf staat in api/_lib/nutrition.ts (ook gebruikt door de PDF).
import { lineKey, type NevoFood, type NutritionItem } from "../api/_lib/nutrition";
import { supabase } from "./supabase";
import type { Recipe } from "./types";

export type Nutrition = { items: NutritionItem[]; foods: Map<number, NevoFood> };

const linesOf = (r: Recipe) =>
  (r.ingredients ?? [])
    .map((i) => ({ qty: (i.qty ?? "").trim(), unit: i.unit ?? "", name: (i.name ?? "").trim() }))
    .filter((i) => i.name);

// Kept while the app is open, so a recipe that was opened before shows its nutrition at once:
// the result per recipe (for the ingredients it had then), and every NEVO product fetched so far.
const worked = new Map<string, { lines: string; data: Nutrition }>();
const foodsKnown = new Map<number, NevoFood>();

const linesKey = (r: Recipe) => JSON.stringify(linesOf(r));

/** The nutrition worked out earlier for this recipe with these ingredients, if any. */
export function knownNutrition(r: Recipe): Nutrition | null {
  const w = worked.get(r.id);
  return w && w.lines === linesKey(r) ? w.data : null;
}

/** Keep a result (also after someone corrected a link) for the next time the recipe is opened. */
export function keepNutrition(r: Recipe, data: Nutrition) {
  worked.set(r.id, { lines: linesKey(r), data });
}

async function foodsFor(items: NutritionItem[]): Promise<Map<number, NevoFood>> {
  const codes = [...new Set(items.map((i) => i.nevo).filter(Boolean))];
  const missing = codes.filter((c) => !foodsKnown.has(c));
  if (missing.length && supabase) {
    const { data } = await supabase.from("nevo").select("*").in("code", missing);
    for (const f of (data as NevoFood[] | null) ?? []) foodsKnown.set(f.code, f);
  }
  return new Map(codes.filter((c) => foodsKnown.has(c)).map((c) => [c, foodsKnown.get(c)!]));
}

/**
 * The nutrition of a recipe. Lines that were linked before keep their link (also when someone corrected it);
 * new or changed lines are linked now by Claude and saved for everyone.
 */
export async function loadNutrition(r: Recipe): Promise<Nutrition> {
  const db = supabase!;
  const { data } = await db.from("recipe_nutrition").select("items").eq("recipe_id", r.id).maybeSingle();
  const known = new Map(((data?.items as NutritionItem[] | undefined) ?? []).map((it) => [lineKey(it), it]));
  const lines = linesOf(r);
  const missing = lines.filter((l) => !known.has(lineKey(l)));

  if (missing.length) {
    const token = (await db.auth.getSession()).data.session?.access_token;
    const res = token
      ? await fetch("/api/nutrition", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ lines: missing }),
          signal: AbortSignal.timeout(60_000),
        }).catch(() => null)
      : null;
    if (!res?.ok) throw new Error("koppelen");
    const { items } = (await res.json()) as { items: { nevo: number; g: number }[] };
    missing.forEach((l, i) => known.set(lineKey(l), { ...l, nevo: items[i]?.nevo ?? 0, g: items[i]?.g ?? 0 }));
  }

  const items = lines.map((l) => ({ ...known.get(lineKey(l))!, ...l }));
  // Save when something new was linked, or lines were removed from the recipe.
  if (missing.length || (data?.items as unknown[] | undefined)?.length !== items.length) await saveNutrition(r.id, items);
  const result = { items, foods: await foodsFor(items) };
  keepNutrition(r, result);
  return result;
}

/** Saves the links of a recipe (also after someone corrected one). */
export async function saveNutrition(recipeId: string, items: NutritionItem[]) {
  await supabase!.from("recipe_nutrition").upsert({ recipe_id: recipeId, items, updated_at: new Date().toISOString() });
}

/** NEVO products matching a search word, for correcting a link. */
export async function searchNevo(term: string): Promise<NevoFood[]> {
  if (!term.trim() || !supabase) return [];
  const { data } = await supabase.rpc("nevo_zoek", { term: term.trim(), aantal: 12 });
  return (data as NevoFood[] | null) ?? [];
}

export { foodsFor };
