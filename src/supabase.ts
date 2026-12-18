import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
// Supabase's own "Connect" screen calls it PUBLISHABLE_KEY; both names work.
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined;

/** Null when the environment variables are missing; the app then shows a setup message. */
export const supabase = url && key ? createClient(url, key) : null;

export const BUCKET = "recipe-photos";

/** The photo as it was uploaded (up to 1600 px). */
export function photoUrl(path: string): string {
  if (!supabase) return "";
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

/**
 * Widths and quality Vercel's image optimizer may make. Keep them equal to `images` in vercel.json:
 * the optimizer refuses any other width or quality.
 */
export const PHOTO_WIDTHS = [320, 480, 640, 1080, 1600] as const;
const PHOTO_QUALITY = 75;

/** Scaled photos only exist on Vercel; `npm run dev` shows the uploaded photo. */
export const SCALED_PHOTOS = import.meta.env.PROD;

/** The photo scaled down to `width` pixels (as AVIF or WebP), made once by Vercel and then kept on its CDN. */
export function scaledPhotoUrl(path: string, width: (typeof PHOTO_WIDTHS)[number]): string {
  return `/_vercel/image?url=${encodeURIComponent(photoUrl(path))}&w=${width}&q=${PHOTO_QUALITY}`;
}
