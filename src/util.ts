/** Reads "250", "1,5", "0.5" or "1/2". Returns null for anything else ("snufje", "2-3"). */
export function parseQty(s: string | null | undefined): number | null {
  if (s == null) return null;
  const m = String(s).trim().replace(",", ".");
  if (/^\d+(\.\d+)?$/.test(m)) return parseFloat(m);
  const f = m.match(/^(\d+)\/(\d+)$/);
  if (f && +f[2] !== 0) return +f[1] / +f[2];
  return null;
}

/** Dutch notation with a decimal comma; rounds big numbers to whole ones. */
export function fmtQty(n: number): string {
  const r = n >= 10 ? Math.round(n) : Math.round(n * 100) / 100;
  return String(r).replace(".", ",");
}

export function fmtDate(ts: string | null | undefined): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return "";
  }
}

/**
 * Turns a photo clockwise by `degrees` (any angle, e.g. 90 or -4) so it stands upright.
 * The corners that become empty are filled with white. Returns the photo as JPEG.
 */
export async function turnImage(blob: Blob, degrees: number): Promise<Blob> {
  if (!degrees) return blob;
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
    const rad = (degrees * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * cos + bitmap.height * sin);
    canvas.height = Math.round(bitmap.width * sin + bitmap.height * cos);
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.translate(canvas.width / 2, canvas.height / 2);
    g.rotate(rad);
    g.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    bitmap.close();
    return (await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.9))) ?? blob;
  } catch {
    return blob;
  }
}

/**
 * Cuts the picture of the dish out of a scanned photo (edges as fractions 0-1) and makes it as small
 * as is still nice to look at: max 900 px, WebP 0.6 (JPEG 0.65 where the browser can't make WebP).
 */
export async function cropSmall(
  file: Blob,
  box: { left: number; top: number; right: number; bottom: number },
  MAX = 900,
): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const sx = Math.round(box.left * bitmap.width);
    const sy = Math.round(box.top * bitmap.height);
    const sw = Math.max(1, Math.round((box.right - box.left) * bitmap.width));
    const sh = Math.max(1, Math.round((box.bottom - box.top) * bitmap.height));
    // A narrow strip (the edge of the next page) or a tiny picture is no use as a recipe photo.
    if (sw / sh < 0.4 || sw / sh > 2.5 || Math.max(sw, sh) < 250) {
      bitmap.close();
      return null;
    }
    const scale = Math.min(1, MAX / Math.max(sw, sh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sw * scale);
    canvas.height = Math.round(sh * scale);
    canvas.getContext("2d")!.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const toBlob = (type: string, q: number) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, q));
    const webp = await toBlob("image/webp", 0.6);
    if (webp?.type === "image/webp") return webp;
    return await toBlob("image/jpeg", 0.65);
  } catch {
    return null;
  }
}

/**
 * Decodes a photo, upright. Tries the fast way first; older phones (iPhones before iOS 17) refuse its option
 * for the orientation, and then an ordinary image element does the job.
 */
async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; done: () => void }> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close() };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
  }
}

/** Scale a photo down to max 1600 px (or `MAX`) on the longest side, as JPEG 0.85. */
export async function shrink(file: File, MAX = 1600): Promise<Blob> {
  try {
    const photo = await decode(file);
    const scale = Math.min(1, MAX / Math.max(photo.width, photo.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    canvas.getContext("2d")!.drawImage(photo.source, 0, 0, canvas.width, canvas.height);
    photo.done();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (blob) return blob;
  } catch {
    // Fall through: upload the original if the browser can't decode it.
  }
  return file;
}
