// Supabase voor de wekelijkse taken (alleen op de server: api/pdf.ts en api/backup.ts): wie ze mag starten,
// en toegang met de geheime sleutel.
//
// Nodig in Vercel: SUPABASE_SECRET_KEY (de geheime sleutel van Supabase; komt nooit in de browser) en CRON_SECRET
// (een zelfgekozen wachtwoord waarmee Vercel de wekelijkse taken start).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const SUPABASE_URL = (process.env.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "");
export const PUBLIC_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
const SECRET_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Is this Vercel's weekly job? It sends CRON_SECRET along. */
export function fromCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  return !!secret && request.headers.get("authorization") === `Bearer ${secret}`;
}

/** The token of the member who sent this request, or null if it isn't a member. */
export async function memberToken(request: Request): Promise<string | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !SUPABASE_URL || !PUBLIC_KEY) return null;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_member`, {
    method: "POST",
    headers: { apikey: PUBLIC_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  return res?.ok && (await res.json().catch(() => false)) === true ? token : null;
}

export function adminClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SECRET_KEY) return null;
  return createClient(SUPABASE_URL, SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Runs `fn` over the items, a few at a time. */
export async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}
