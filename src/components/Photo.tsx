import { useState } from "react";
import { PHOTO_WIDTHS, SCALED_PHOTOS, photoUrl, scaledPhotoUrl } from "../supabase";

type Width = (typeof PHOTO_WIDTHS)[number];

type Props = {
  /** Path in the photo bucket. */
  path: string;
  alt: string;
  /** The widths to offer the browser, small to large; it picks the one that fits the screen. */
  widths: readonly Width[];
  /** How wide the photo is shown, in the notation of the `sizes` attribute. */
  sizes: string;
  /** Load at once instead of when it scrolls into view (for the photos at the top of the page). */
  eager?: boolean;
  /** Shown underneath until the photo itself has loaded (a smaller version that is already in memory). */
  placeholder?: string;
  /** Neither the scaled nor the uploaded photo could be loaded. */
  onBroken?: () => void;
};

/**
 * A recipe photo, scaled to the screen by Vercel's image optimizer (a card needs a few tens of kB instead of
 * the 250 kB to 4 MB that was uploaded). If the scaled version can't be made, the uploaded photo is shown.
 */
export function Photo({ path, alt, widths, sizes, eager, placeholder, onBroken }: Props) {
  const [original, setOriginal] = useState(!SCALED_PHOTOS);
  const common = {
    alt,
    loading: eager ? ("eager" as const) : ("lazy" as const),
    decoding: "async" as const,
    "data-photo": path,
    style: placeholder ? { backgroundImage: `url("${placeholder}")`, backgroundSize: "cover", backgroundPosition: "center" } : undefined,
  };
  if (original) return <img {...common} src={photoUrl(path)} onError={onBroken} />;
  return (
    <img
      {...common}
      src={scaledPhotoUrl(path, widths[widths.length - 1])}
      srcSet={widths.map((w) => `${scaledPhotoUrl(path, w)} ${w}w`).join(", ")}
      sizes={sizes}
      fetchPriority={eager ? "high" : undefined}
      onError={() => setOriginal(true)}
    />
  );
}

/** The version of this photo that is already on screen (in a card), to show at once while a sharper one loads. */
export function loadedPhoto(path: string): string | undefined {
  for (const img of document.querySelectorAll<HTMLImageElement>("img[data-photo]")) {
    if (img.dataset.photo === path && img.complete && img.naturalWidth > 0) return img.currentSrc || undefined;
  }
  return undefined;
}
